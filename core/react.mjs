import { performance } from "node:perf_hooks";
import { upgraded } from "./thin.mjs";
import pkg from "../package.json" with { type: "json" };

const keyOf = (step, id) => JSON.stringify([step, id]);
const matches = (pattern, kind) => pattern.endsWith("*") ? kind.startsWith(pattern.slice(0, -1)) : kind === pattern;

export class Reactions {
  #on = [];
  #kinds = new Map();
  #due = [];
  #watch = [];
  #care = new Map();
  #refs = new Map();
  #pending = new Map();
  #overdue = new Map();
  #busy = false;
  #next;
  #steps = new Map();
  #followers = [];
  #failures = new Map();

  constructor(hub, { verifyIdempotent = false } = {}) {
    this.hub = hub;
    this.db = hub.store;
    this.verifyIdempotent = verifyIdempotent;
    if (!this.db.readOnly) this.db.run("INSERT OR IGNORE INTO reader(name,seq,at) VALUES ('on',?,?)", hub.seq, hub.now());
  }

  prepare(module) {
    const items = [];
    const add = (list, step, spec) => items.push([list, { ...spec, step, module: module.name }]);
    for (const [name, spec] of Object.entries(module.derived ?? {})) this.#derived(name, spec);
    for (const [name, spec] of Object.entries(module.follow ?? {})) {
      const step = "follow " + name;
      if (this.db.value("SELECT made FROM reader WHERE name=?", step) !== spec.made)
        this.db.run("INSERT OR REPLACE INTO reader(name,seq,made,state,at) VALUES (?,?,?,?,?)",
          step, spec.fill ? this.hub.seq : 0, spec.made, spec.fill ? "fills" : "runs", this.hub.now());
      add(this.#followers, step, spec);
    }
    for (const [name, d] of Object.entries(module.due ?? {})) {
      const table = this.hub.tables[d.table], step = "due " + name;
      const source = table.name, at = d.at;
      this.db.exec(`CREATE INDEX IF NOT EXISTS "${step}" ON ${source}(${at}) WHERE ${d.open}`);
      const columns = table.keys.map(key => source + "." + key);
      const id = columns.length > 1 ? "json_array(" + columns.join(",") + ")" : columns[0];
      const tail = `WHERE (${d.open}) AND NOT EXISTS (SELECT 1 FROM stuck WHERE step=? AND what=CAST(${id} AS TEXT)) ORDER BY ${at}`;
      let first = `SELECT * FROM ${source} ${tail}`;
      const indexed = `SELECT * FROM ${source} INDEXED BY "${step}" ${tail}`;
      try {
        this.db.all("EXPLAIN QUERY PLAN " + indexed, step);
        first = indexed;
      } catch {}
      add(this.#due, step, { ...d, table, first });
    }
    for (const [name, w] of Object.entries(module.watch ?? {})) {
      if (w?.every != null) continue;
      const source = w.table ?? w.open.match?.(/\bFROM\s+["`\[]?(\w+)/i)?.[1];
      add(this.#watch, "watch " + name, { ...w, source });
    }
    for (const [pattern, spec] of Object.entries(module.on ?? {})) {
      const { run, at } = typeof spec === "function" ? { run: spec } : spec;
      add(this.#on, module.name + " on " + pattern, { pattern, run, at, each: module.everywhere?.includes(pattern) });
    }
    return () => {
      for (const [list, item] of items) {
        list.push(item);
        this.#steps.set(item.step, item);
      }
      this.#kinds.clear();
    };
  }

  skip(step, why, by = "hub", since = this.hub.seq + 1) {
    const h = this.hub;
    this.db.run(`INSERT INTO rest(step,since,why,by,version,at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(step) DO UPDATE SET since=min(since,excluded.since),why=excluded.why,by=excluded.by,at=excluded.at`,
      step, since, why, by, pkg.version, h.now());
    h.emit("extension.rests", { level: 3, ref: "extension/" + (this.#steps.get(step)?.module ?? step), by, data: { step, why } });
  }

  resume(step) {
    const db = this.db, h = this.hub;
    const rest = db.get("SELECT * FROM rest WHERE step=?", step);
    db.run("DELETE FROM rest WHERE step=?", step);
    const stop = db.value("SELECT seq FROM reader WHERE name='on'");
    for (const r of this.#steps.values()) if (r.step === step || r.module === step) {
      if (r.pattern && rest && rest.since <= stop) {
        db.run("INSERT OR REPLACE INTO reader(name,seq,at) VALUES (?,?,?)", "replay " + r.step, rest.since - 1, h.now());
        db.run("DELETE FROM stuck WHERE step=? AND CAST(what AS INTEGER)>=?", r.step, rest.since);
      }
      db.run("UPDATE stuck SET next=? WHERE step=?", h.now(), r.step);
      if (r.look) h.after(() => this.#open(r));
      if (r.kinds) db.run("UPDATE reader SET state='runs' WHERE name=? AND state='broken'", r.step);
      this.#failures.delete(r.step);
    }
    h.after(() => h.work.kick());
    const missed = rest ? Math.max(0, stop - rest.since + 1) : 0;
    if (rest) h.emit("extension.back", { level: 1, ref: "extension/" + (this.#steps.get(step)?.module ?? step), data: { step, missed } });
    return { step, missed };
  }

  #replay(end) {
    const db = this.db, h = this.hub;
    const row = db.get("SELECT name,seq FROM reader WHERE name LIKE 'replay %' LIMIT 1");
    if (!row) return false;
    const r = this.#steps.get(row.name.slice(7));
    if (!r || !this.#active(r)) return false;
    const stop = db.value("SELECT seq FROM reader WHERE name='on'");
    const events = h.events.all("WHERE seq>? AND seq<=? ORDER BY seq LIMIT 100", row.seq, stop).map(e => upgraded(h, e));
    h.commit(() => {
      let seq = row.seq;
      for (const e of events) {
        if (matches(r.pattern, e.kind)) {
          this.#react(r, e);
          if (this.#failures.has(r.step)) {
            this.skip(r.step, this.#failures.get(r.step).why, "hub", e.seq);
            break;
          }
        }
        seq = e.seq;
        if (performance.now() >= end) break;
      }
      if (seq === stop || !events.length || !this.#active(r)) db.run("DELETE FROM reader WHERE name=?", row.name);
      else db.run("UPDATE reader SET seq=?,at=? WHERE name=?", seq, h.now(), row.name);
    });
    return true;
  }

  #derived(name, spec) {
    const db = this.db, key = "derived " + name;
    for (const [, trigger] of spec.triggers.matchAll(/CREATE\s+(?:TEMP\s+)?TRIGGER\s+(?:IF NOT EXISTS\s+)?("[^"]+"|\w+)/gi))
      db.exec("DROP TRIGGER IF EXISTS " + trigger);
    db.exec(spec.triggers);
    if (db.value("SELECT made FROM reader WHERE name=?", key) === spec.made) return;
    db.exec("DELETE FROM " + name);
    if (typeof spec.fill === "string") db.exec(spec.fill);
    else spec.fill(this.hub);
    db.run("INSERT OR REPLACE INTO reader(name,seq,made,at) VALUES(?,?,?,?)", key, this.hub.seq, spec.made, this.hub.now());
  }

  #follow(end) {
    const db = this.db, h = this.hub;
    for (const r of this.#followers) {
      if (!this.#active(r)) continue;
      const pos = db.get("SELECT * FROM reader WHERE name=?", r.step);
      if (pos.state === "broken" || pos.state === "runs" && pos.seq === h.seq) continue;
      try {
        h.commit(() => {
          if (pos.state === "fills") {
            const next = r.fill(h, pos.after == null ? undefined : JSON.parse(pos.after));
            if (typeof next?.then === "function") throw TypeError(r.step + " can't wait");
            db.run("UPDATE reader SET after=?,state=?,at=? WHERE name=?",
              JSON.stringify(next) ?? null, next == null ? "catchup" : "fills", h.now(), r.step);
            return;
          }
          const list = h.events.all("WHERE seq>? ORDER BY seq LIMIT 500", pos.seq).map(e => upgraded(h, e));
          let seq = pos.seq;
          for (const e of list) {
            if (r.kinds.some(pattern => matches(pattern, e.kind))) h.isolate(r.step, e, () => r.run(h, e));
            seq = e.seq;
            if (performance.now() >= end) break;
          }
          if (!list.length && pos.seq < h.seq) throw Error("missing events for " + r.step);
          db.run("UPDATE reader SET seq=?,state=?,at=? WHERE name=?", seq, seq === h.seq ? "runs" : pos.state, h.now(), r.step);
        });
        this.#failures.delete(r.step);
      } catch (error) {
        const count = (this.#failures.get(r.step)?.count ?? 0) + 1;
        this.#failures.set(r.step, { count });
        if (count === 3) h.commit(() => {
          db.run("UPDATE reader SET state='broken',at=? WHERE name=?", h.now(), r.step);
          h.fault(r.step, error);
        });
      }
      return true;
    }
    return false;
  }

  #active(r) {
    return !this.hub.resting?.has(r.module) && !this.db.value("SELECT 1 FROM rest WHERE step IN (?,?)", r.step, r.module);
  }

  care(key, refs, run) {
    for (const ref of this.#care.get(key) ?? []) {
      const list = this.#refs.get(ref);
      list.delete(key);
      if (!list.size) this.#refs.delete(ref);
    }
    this.#care.delete(key);
    if (!refs?.length) return;
    this.#care.set(key, refs);
    for (const ref of refs) {
      if (!this.#refs.has(ref)) this.#refs.set(ref, new Map());
      this.#refs.get(ref).set(key, run);
    }
  }

  changed({ refs, rows, events, cause }) {
    for (const e of events) if (!cause || cause.hop < e.hop) cause = e;
    for (const ref of refs) for (const [key, run] of this.#refs.get(ref) ?? []) this.#pending.set(key, () => this.hub.after(() => run(cause)));
    for (const d of this.#due) for (const id of rows.get(d.table.name) ?? []) {
      const key = keyOf(d.step, id);
      const row = cause && d.table.byIdentity(id, d.open);
      if (row && row[d.at] <= this.hub.now()) this.#overdue.set(key, cause);
      else this.#overdue.delete(key);
    }
    for (const w of this.#watch) {
      const ids = rows.get(w.source);
      if (!ids?.size) continue;
      if (typeof w.open === "function") {
        for (const row of w.open(this.hub)) {
          const id = row.id ?? row;
          if (ids.has(id)) this.#queue(w, id, cause);
        }
      } else for (const id of ids) {
        if (this.db.get("SELECT * FROM (" + w.open + ") WHERE id=?", id)) this.#queue(w, id, cause);
      }
    }
  }

  #queue(w, id, cause) { this.#pending.set(keyOf(w.step, id), () => this.#look(w, id, cause)); }

  #open(w) {
    const list = typeof w.open === "function" ? w.open(this.hub) : this.db.each(w.open);
    for (const row of list) this.#queue(w, row.id ?? row);
  }

  start() {
    for (const { step } of this.db.all("SELECT step FROM rest WHERE version<>?", pkg.version)) this.hub.resume(step);
    for (const w of this.#watch) if (this.#active(w)) this.#open(w);
    this.settle();
  }

  #look(w, id, cause) {
    if (!this.#active(w)) return;
    const key = keyOf(w.step, id), h = this.hub;
    h.commit(() => this.#try(w, id, cause, () => {
      const wait = w.look(h, id);
      h.after(() => {
        this.care(key, wait?.refs, next => this.#look(w, id, next));
        h.at(key, wait?.next, () => this.#look(w, id));
      });
      return wait;
    }, () => w.look(h, id)));
  }

  #try(r, id, cause, task, verify) {
    const h = this.hub, db = this.db, what = r.look ? JSON.stringify(id) : String(id);
    try {
      h.isolate(r.step, cause, task);
      if (this.verifyIdempotent && verify) h.checkIdempotent(r.step, cause, verify);
      this.#failures.delete(r.step);
      db.run("DELETE FROM stuck WHERE step=? AND what=?", r.step, what);
    } catch (error) {
      if (error?.idempotency || !db.inTransaction) throw error;
      const failures = this.#failures.get(r.step) ?? { count: 0, since: cause?.seq ?? h.seq };
      this.#failures.set(r.step, { count: failures.count + 1, since: failures.since, why: error.message });
      if (failures.count === 19) this.skip(r.step, error.message, "hub", failures.since);
      const tries = (db.value("SELECT tries FROM stuck WHERE step=? AND what=?", r.step, what) ?? 0) + 1;
      const next = error.code !== "loop" && tries < 3 ? h.now() + (tries === 1 ? 1000 : 10000) : null;
      db.run("INSERT OR REPLACE INTO stuck(step,what,tries,next,why,at) VALUES (?,?,?,?,?,?)",
        r.step, what, tries, next, error.message, h.now());
      if (error.code === "loop") h.emit("hub.loop", { ref: cause?.ref, level: 3, data: { step: r.step, kind: cause?.kind } });
      else if (!next) h.fault(r.step, error);
    }
  }

  #react(r, e) {
    const run = () => {
      const target = r.at?.(e) ?? e.ref;
      if (target !== "each" && !r.each && !this.hub.mine(target)) return;
      return r.run(this.hub, e);
    };
    this.#try(r, e.seq, e, run, run);
  }

  #events(end) {
    const db = this.db, h = this.hub;
    const last = db.value("SELECT seq FROM reader WHERE name='on'");
    if (last >= h.seq) return false;
    if (!this.#on.length) {
      db.tx(() => db.run("UPDATE reader SET seq=?,at=? WHERE name='on'", h.seq, h.now()));
      return false;
    }
    const events = h.events.all("WHERE seq>? ORDER BY seq LIMIT 100", last).map(e => upgraded(h, e));
    h.commit(() => {
      let seen = last;
      for (const e of events) {
        if (!this.#kinds.has(e.kind)) this.#kinds.set(e.kind, this.#on.filter(r => matches(r.pattern, e.kind)));
        for (const r of this.#kinds.get(e.kind)) if (this.#active(r)) this.#react(r, e);
        seen = e.seq;
        if (performance.now() >= end) break;
      }
      db.run("UPDATE reader SET seq=?,at=? WHERE name='on'", events.length ? seen : h.seq, h.now());
    });
    return true;
  }

  #fire(d, row, parsed = false) {
    const id = d.table.identity(row), h = this.hub;
    const cause = this.#overdue.get(keyOf(d.step, id));
    this.#try(d, id, cause, () => {
      const result = d.run(h, parsed ? row : d.table.read(row));
      const next = d.table.byIdentity(id, d.open);
      if (next && next[d.at] <= row[d.at]) throw Error(d.step + " left its row where it was");
      return result;
    });
  }

  #retry({ step, what }) {
    const r = this.#steps.get(step);
    if (!r || !this.#active(r)) return this.db.run("UPDATE stuck SET next=NULL WHERE step=? AND what=?", step, what);
    if (r.pattern) {
      const event = this.hub.events.get(what);
      if (!event) return this.db.run("DELETE FROM stuck WHERE step=? AND what=?", step, what);
      return this.#react(r, upgraded(this.hub, event));
    }
    if (r.look) return this.#look(r, JSON.parse(what));
    const row = r.table.byIdentity(what, r.open);
    if (row && row[r.at] <= this.hub.now()) this.#fire(r, row, true);
    else this.db.run("DELETE FROM stuck WHERE step=? AND what=?", step, what);
  }

  #deadline(end) {
    const h = this.hub, db = this.db, now = h.now();
    const DUE_BATCH = 100;
    const due = [];
    let nextAt;
    const noteNext = at => { if (at != null && (nextAt == null || at < nextAt)) nextAt = at; };
    for (const retry of db.all("SELECT step,what,next FROM stuck WHERE next IS NOT NULL AND next<=? ORDER BY next LIMIT ?", now, DUE_BATCH)) {
      due.push({ at: retry.next, kind: "retry", retry });
    }
    for (const d of this.#due) if (this.#active(d)) {
      let collected = 0;
      for (const row of db.each(d.first, d.step)) {
        const at = row[d.at];
        if (at > now) {
          if (!h.ledger || !d.table.writer || h.ledger.owns(d.table.name, d.table.read(row))) {
            noteNext(at);
            break;
          }
          continue;
        }
        const parsed = d.table.read(row);
        if (h.ledger && d.table.writer && !h.ledger.owns(d.table.name, parsed)) continue;
        due.push({ at, kind: "due", d, id: d.table.identity(row) });
        if (++collected >= DUE_BATCH) break;
      }
    }
    if (due.length) {
      due.sort((a, b) => a.at - b.at);
      const batch = due.slice(0, DUE_BATCH);
      h.commit(() => {
        let ran = 0;
        for (const item of batch) {
          if (ran > 0 && end != null && performance.now() >= end) break;
          if (item.kind === "retry") {
            const live = db.get("SELECT step,what,next FROM stuck WHERE step=? AND what=? AND next IS NOT NULL AND next<=?",
              item.retry.step, item.retry.what, now);
            if (!live) continue;
            this.#retry(live);
            ran++;
          } else {
            if (!this.#active(item.d)) continue;
            const row = item.d.table.byIdentity(item.id, item.d.open);
            if (!row || row[item.d.at] > now) continue;
            if (h.ledger && item.d.table.writer && !h.ledger.owns(item.d.table.name, row)) continue;
            this.#fire(item.d, row, true);
            ran++;
          }
        }
      });
      return true;
    }
    noteNext(db.value("SELECT min(next) FROM stuck WHERE next IS NOT NULL AND next>?", now));
    if (h.dueAt("deadlines") !== nextAt) h.at("deadlines", nextAt, () => this.settle());
    return false;
  }

  settle() {
    const h = this.hub;
    if (this.#busy || h.rest || h.closing) return;
    if (this.#next) {
      clearImmediate(this.#next);
      this.#next = undefined;
    }
    this.#busy = true;
    try {
      const end = performance.now() + 20;
      do {
        if (this.#replay(end) || this.#events(end)) continue;
        if (this.#pending.size) {
          const [key, run] = this.#pending.entries().next().value;
          this.#pending.delete(key);
          run();
          continue;
        }
        if (!this.#deadline(end) && !this.#follow(end)) return;
      } while (performance.now() < end);
      this.#next = setImmediate(() => { this.#next = null; this.settle(); });
    } finally { this.#busy = false; }
  }

  close() { clearImmediate(this.#next); }
}
