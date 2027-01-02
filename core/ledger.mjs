import { createHash, randomUUID } from "node:crypto";
import { groupSQL } from "./group.mjs";
import { Numbers, numberSQL } from "./numbers.mjs";
import { Table } from "./store.mjs";
import { Picture, pictureSQL, recoveryTables } from "./picture.mjs";
import { authority, homeSQL, homeOf, writer as zoneWriter } from "./home.mjs";
import { LedgerRows, conflict } from "./ledger-rows.mjs";
import { Calls, callSQL, evidence, pendingReview, remember, targetOf } from "./call.mjs";

const SQL = `${groupSQL}
  ${homeSQL}
  CREATE TABLE IF NOT EXISTS event (seq INTEGER PRIMARY KEY, origin TEXT, sourceSeq INTEGER, ledgerSeq INTEGER);
  CREATE INDEX IF NOT EXISTS event_ticket ON event(origin,coalesce(sourceSeq,seq));
  ${numberSQL}
  ${callSQL}
  ${pictureSQL}
  CREATE TABLE IF NOT EXISTS ledger_local (id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS closed_at (ledger TEXT PRIMARY KEY, origin TEXT NOT NULL, n INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS bookmark (peer TEXT, name TEXT, n INTEGER NOT NULL, sum TEXT NOT NULL, PRIMARY KEY(peer,name)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS ledger (pos INTEGER PRIMARY KEY, name TEXT NOT NULL, n INTEGER NOT NULL,
    sum TEXT NOT NULL, at INTEGER NOT NULL, wiped INTEGER, body TEXT NOT NULL);
  CREATE UNIQUE INDEX IF NOT EXISTS ledger_n ON ledger(name,n);
  CREATE TABLE IF NOT EXISTS ledger_size (id INTEGER PRIMARY KEY CHECK(id=1), bytes INTEGER NOT NULL);
  INSERT INTO ledger_size SELECT 1, (SELECT coalesce(sum(octet_length(body)),0) FROM ledger)
    WHERE NOT EXISTS (SELECT 1 FROM ledger_size);
  CREATE TRIGGER IF NOT EXISTS ledger_grew AFTER INSERT ON ledger BEGIN
    UPDATE ledger_size SET bytes=bytes+octet_length(new.body);
  END;
  CREATE TRIGGER IF NOT EXISTS ledger_shrank AFTER DELETE ON ledger BEGIN
    UPDATE ledger_size SET bytes=bytes-octet_length(old.body);
  END;
  CREATE TRIGGER IF NOT EXISTS ledger_rewritten AFTER UPDATE OF body ON ledger BEGIN
    UPDATE ledger_size SET bytes=bytes+octet_length(new.body)-octet_length(old.body);
  END;
  CREATE INDEX IF NOT EXISTS ledger_wiped ON ledger(name,n) WHERE wiped IS NOT NULL;
  CREATE INDEX IF NOT EXISTS ledger_answer_object ON ledger(json_extract(body,'$.call.answer.object'))
    WHERE wiped IS NULL AND json_extract(body,'$.call.answer.object') IS NOT NULL;
  CREATE TABLE IF NOT EXISTS head (name TEXT PRIMARY KEY, n INTEGER NOT NULL, sum TEXT NOT NULL,
    base INTEGER NOT NULL DEFAULT 0, baseSum TEXT, at INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS stray (name TEXT NOT NULL, n INTEGER NOT NULL, sum TEXT NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY(name,n,sum)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS aside (tbl TEXT, key TEXT, col TEXT, value TEXT, PRIMARY KEY(tbl,key,col)) WITHOUT ROWID;
`;

const maxLine = 8 * 1024 * 1024;
const raw = new WeakMap();
const count = n => Number.isSafeInteger(n) && n >= 0;
const bytes = line => typeof line === "string" ? line : raw.get(line) ?? JSON.stringify(line);
export const sum = line => createHash("sha256").update(bytes(line)).digest().subarray(0, 16).toString("base64url");

function parse(body) {
  const line = JSON.parse(body);
  raw.set(line, body);
  return line;
}

export function alone(hub) {
  if (hub.ledger) return hub.ledger;
  const own = hub.tables && hub.store.value("SELECT 1 FROM sqlite_schema WHERE name='identity'")
    && hub.store.value("SELECT own FROM identity WHERE id=1");
  if (own) return;
  const prior = hub.store.value("SELECT 1 FROM sqlite_schema WHERE name='ledger_local'")
    && hub.store.value("SELECT name FROM ledger_local WHERE id=1");
  return new Ledger(hub, prior || "solo-" + randomUUID(), { alone: true });
}

export class Ledger {
  #clock;
  #confirmations = new Set();
  #objects = new Map();
  #pending = new Map();
  #waiting = 0;
  #resumeAt;
  #trimAt;
  #acks = new Map();
  #stage;

  constructor(hub, id, { alone = false } = {}) {
    const { store, modules, peer } = hub;
    Object.assign(this, { hub, store, id, name: id, seed: peer?.seed ?? id, alone });
    const installed = Object.values(modules).filter(m => !hub.resting?.has(m.name));
    this.references = installed.flatMap(m => m.digests ?? []).map(ref => ref.split("."));
    store.declare(SQL, { extend: true });
    this.calls = new Calls(this);
    store.tx(() => {
      if (alone) store.run("INSERT OR IGNORE INTO ledger_local VALUES(1,?)", id);
      this.solo = store.value("SELECT name FROM ledger_local WHERE id=1");
      if (!alone) this.#isolate();
      hub.events = new Table(store, "event", { key: "seq", json: ["data"] });
      this.rows = new LedgerRows(this, { ...recoveryTables, group_setting: { writer: "group" }, hub: { writer: "group" }, sealing: { writer: "group" }, block: { writer: "group" }, home: { writer: "group" }, ended: { writer: "here" } });
      this.rows.adoptAside();
      this.picture = new Picture(this, sum);
      if (!alone) this.picture.attach();
      this.#clock = store.value("SELECT max(at) FROM head") ?? 0;
      if (id === this.seed && !this.seq(id)) this.#record(this.#line(id));
    });
    if (!alone) this.numbers = new Numbers(this);
    store.write = task => hub.tx(task);
  }

  #isolate() {
    for (const table of Object.values(this.hub.tables))
      if (table.privateColumns?.length && table.writer !== "group") table.isolate(table.privateColumns, this.id);
  }

  provisional({ from, seen }) {
    return this.alone && from === this.name || /^solo-[0-9a-f-]{36}$/.test(from)
      && Object.keys(seen).every(name => name === from || name === this.group);
  }

  join(id) {
    if (!this.alone) throw Error("already linked");
    const seed = this.hub.peer?.seed ?? id;
    this.store.tx(() => {
      const rows = this.rows.enrollment(id);
      if (!rows.length) return;
      const line = { ...this.#line(this.name), enroll: id, rows };
      for (const change of rows) this.rows.apply(change, line);
      this.#record(line);
    });
    this.alone = false;
    this.id = this.name = id;
    this.seed = seed;
    this.picture.attach();
    this.#isolate();
    this.numbers = new Numbers(this);
    if (id === this.seed && !this.seq(id)) this.#record(this.#line(id));
    return this;
  }

  get group() { return "*" + (this.hub.peer?.own?.generation?.life ?? this.hub.live.helm?.life ?? 1); }
  observe(at) { this.#clock = Math.max(this.#clock, at); }
  stamp() {
    const at = Math.max(this.#clock + 1, Math.floor(this.hub.now() * 1000));
    if (!Number.isSafeInteger(at)) throw Error("logical clock out of range");
    return this.#clock = at;
  }
  bytes(line) { return bytes(line); }
  seq(name) { return this.store.value("SELECT n FROM head WHERE name=?", name) ?? 0; }
  vector() { return Object.fromEntries(this.store.all("SELECT name,n FROM head").map(h => [h.name, h.n])); }
  heads() { return Object.fromEntries(this.store.all("SELECT name,n,sum FROM head").map(h => [h.name, [h.n, h.sum]])); }
  last(name) {
    const head = this.store.get("SELECT n,sum FROM head WHERE name=?", name);
    return head ? [head.n, head.sum] : [0, ""];
  }
  sumAt(name, n) {
    if (!n) return "";
    return this.store.value("SELECT sum FROM ledger WHERE name=? AND n=?", name, n)
      ?? this.store.value("SELECT baseSum FROM head WHERE name=? AND base=?", name, n)
      ?? this.store.value("SELECT sum FROM bookmark WHERE name=? AND n=?", name, n);
  }

  closedAt(name, seen = this.vector()) {
    const decision = this.store.get("SELECT origin,n FROM closed_at WHERE ledger=?", name);
    if (decision && (seen[decision.origin] ?? 0) < decision.n) return;
    return this.store.get("SELECT * FROM closed WHERE ledger=?", name);
  }

  homeOf(zone, seen = this.vector()) {
    const home = this.hub.live.helm?.homeOf?.(zone, seen) ?? homeOf(this, zone, seen);
    return typeof home === "string" ? { hub: home } : home;
  }

  writer(table, row, seen = this.vector()) {
    const spec = this.rows.schemas.get(table);
    if (!spec) return;
    const { writer, zone, home } = spec;
    // A harness-free program and its device are issued and revoked in one group decision.
    if (this.rows.inGroup(table, row.origin)) return this.group;
    if (writer === "archive") return row.source;
    if (table === "ended") {
      const moving = this.homeOf(row.zone, seen);
      if (moving.epoch === row.epoch && moving.was === row.by && zoneWriter(this, row.zone, seen) === row.by) return row.by;
      return;
    }
    if (writer === "here") return row.hub === this.name ? row.hub
      : authority({ hub: row.hub }, seen, undefined, id => this.closedAt(id, seen)?.heir);
    if (writer === "agent" || writer === "end") return row.hub;
    if (writer !== "zone" && !zone) return;
    if (zone && table === "zone" && row.home && !this.hub.live.helm?.writer) return row.home;
    const id = home ? home(this.hub, row) : row[zone ?? "zone"];
    if (id == null && !zone) return;
    return zoneWriter(this, id ?? "", seen);
  }

  owns(table, row) {
    if (!row) return false;
    const writer = this.writer(table, row);
    return writer === this.name || this.alone && writer === "here";
  }

  mine(ref) {
    const [type, ...rest] = ref.split("/"), id = rest.join("/");
    if (type === "zone") return this.writer("zone", { id, zone: id }) === this.name;
    const row = this.hub.tables[type]?.get(id);
    return this.owns(type, row);
  }

  #line(from, term = this.hub.live.helm?.term?.() ?? 1) {
    const seen = this.vector(), n = (seen[from] ?? 0) + 1;
    return { v: 1, from, n, prev: this.sumAt(from, n - 1), at: this.stamp(), seen, term, rows: [], events: [], refs: [] };
  }

  #record(line, remote = false) {
    const { from, n, at } = line, body = bytes(line), digest = sum(body);
    if (Buffer.byteLength(body) > maxLine) throw Error("ledger line exceeds 8 MiB");
    remember(this.hub, line, digest, remote);
    for (const [name, op, key, fields] of line.rows) if (name === "closed") {
      if (op !== "add" || from !== this.group || !count(fields.last)) conflict("invalid closing decision");
      const known = this.sumAt(key.ledger, fields.last);
      if (known != null && known !== fields.sum) conflict("closing sum differs from the accepted prefix");
      this.store.run("INSERT INTO closed_at VALUES (?,?,?)", key.ledger, from, n);
    }
    this.store.run("INSERT INTO ledger(name,n,sum,at,body) VALUES(?,?,?,?,?)", from, n, digest, at, body);
    this.store.run(`INSERT INTO head(name,n,sum,at) VALUES(?,?,?,?)
      ON CONFLICT(name) DO UPDATE SET n=excluded.n,sum=excluded.sum,at=excluded.at`, from, n, digest, at);
  }

  stage(run, call, { term } = {}) {
    if (this.#stage) throw Error("proposal already being staged");
    const stage = this.#stage = { term };
    try { this.hub.tx(run, undefined, call); }
    catch (error) {
      if (error !== stage) throw error;
      return { line: stage.line, result: stage.result };
    } finally { this.#stage = undefined; }
    throw Error("a proposal must start its own transaction");
  }

  sharedEvent(kind) { return !this.hub.kinds.get(kind)?.local; }

  capture(run, news, call) {
    if (this.hub.live.successor) throw Error("This machine was superseded; use the successor");
    if (this.picture.dirty) throw Error("a rejected branch is waiting for a clean picture");
    const previous = call?.end && this.calls.prior(call);
    this.rows.start();
    const result = run(), stage = this.#stage;
    if (previous) {
      if (news.events.length || this.store.value("SELECT 1 FROM changed LIMIT 1")) conflict("a cached call cannot write again");
      this.store.exec("DELETE FROM recording");
      return result;
    }
    if (!stage && !call?.end && !news.contributions?.length && !news.events.some(e => this.sharedEvent(e.kind))
        && !this.store.value("SELECT 1 FROM changed LIMIT 1")) {
      this.store.exec("DELETE FROM recording");
      return result;
    }
    const group = stage || this.alone && this.rows.groupChange();
    const line = this.#line(group ? this.group : this.name, stage?.term);
    line.rows = this.rows.finish(line);
    const refs = new Set(news.refs);
    for (const e of news.events) {
      if (!this.sharedEvent(e.kind)) continue;
      const patch = { origin: line.from, sourceSeq: e.seq, ledgerSeq: line.n, at: Math.floor(line.at / 1000) };
      Object.assign(e, patch);
      this.hub.events.set(e.seq, patch);
      line.events.push(e.more ? this.hub.events.get(e.seq) : { ...e });
    }
    // The case is durable, but approval must still be able to execute the original key.
    const review = call?.end && result?.[pendingReview];
    if (call?.end && !review) line.call = evidence(this.hub, call, result, !!stage);
    this.hub.captureHistory?.(this, line, news.contributions, call);
    if (line.rows.length || line.events.length || line.call || stage) {
      if (line.rows.length && !line.seen[this.seed]) throw Error("wait for the first board snapshot before writing here");
      for (const e of line.events) if (e.ref) refs.add(e.ref);
      line.refs = [...refs];
      if (stage) throw Object.assign(stage, { line, result });
      this.#record(line);
      news.entry = line;
    }
    if (review) {
      const n = this.seq(line.from);
      call.reply = { result, data: result, pendingReview: true, origin: line.from, seq: n, at: [line.from, n, this.sumAt(line.from, n)] };
    } else if (line.call) this.receipt(call, line, result);
    return result;
  }

  receipt(call, line, result) {
    const at = [line.from, line.n, sum(line)];
    call.reply = { result, data: result, origin: line.from, seq: line.n, at };
    call.objects = this.digests(line);
  }

  *follow(name, after = 0, peer) {
    const end = this.seq(name);
    while (after < end) {
      after = Math.max(after, this.acked(peer, name));
      if (after >= end) break;
      const row = this.store.get("SELECT sum,body,wiped FROM ledger WHERE name=? AND n=?", name, ++after);
      if (!row || row.wiped || sum(row.body) !== row.sum)
        throw Object.assign(Error("missing or damaged history; request a checked picture"), { code: "SNAPSHOT" });
      yield parse(row.body);
    }
  }

  async *stream(have, peer, signal = this.hub.signal) {
    let cursor = { ...have }, dirty = true, restart = false, wake;
    const changed = () => { dirty = true; wake?.(); };
    const off = this.hub.listen(({ entry }) => {
      if (entry?.snapshot && entry.origin === peer) cursor = { ...entry.vector };
      if (entry) changed();
    });
    signal.addEventListener("abort", changed);
    try {
      send: while (!signal.aborted) {
        if (!dirty) { await new Promise(resolve => { wake = resolve; }); continue; }
        dirty = false;
        const ack = this.heads(), end = this.store.value("SELECT max(pos) FROM ledger") ?? 0;
        if (ack[this.seed]) {
          for (const name of Object.keys(ack)) cursor[name] = Math.max(cursor[name] ?? 0, this.acked(peer, name));
          const missing = this.store.all("SELECT name,base FROM head").some(h => (cursor[h.name] ?? 0) < h.base ||
            this.store.value("SELECT 1 FROM ledger WHERE name=? AND n>? AND wiped IS NOT NULL LIMIT 1", h.name, cursor[h.name] ?? 0));
          if (restart || missing || !cursor[this.seed]) {
            restart = false;
            const image = this.picture.snapshot(this.picture.anchors(cursor));
            cursor = { ...image.vector };
            await this.hub.flushed?.();
            yield JSON.stringify(image);
          } else {
            let pos = 0;
            for (const [name, [n]] of Object.entries(ack)) {
              const after = cursor[name] ?? 0;
              if (after >= n || name === peer) continue;
              const next = this.store.value("SELECT pos FROM ledger WHERE name=? AND n=?", name, after + 1);
              if (!next) throw Error("missing ledger prefix");
              pos = pos ? Math.min(pos, next) : next;
            }
            while (pos && pos <= end && !signal.aborted) {
              const rows = this.store.all("SELECT pos,name,n FROM ledger WHERE pos>=? AND pos<=? ORDER BY pos LIMIT 128", pos, end);
              if (!rows.length) { dirty = restart = true; continue send; }
              for (const { pos: at, name, n } of rows) {
                pos = at + 1;
                if (name === peer || n <= (cursor[name] ?? 0)) continue;
                await this.hub.flushed?.();
                let next;
                try { next = this.follow(name, n - 1).next().value; }
                catch (error) {
                  if (error.code !== "SNAPSHOT") throw error;
                  dirty = restart = true;
                  continue send;
                }
                cursor[name] = n;
                yield bytes(next);
              }
            }
          }
        }
        await this.hub.flushed?.();
        yield JSON.stringify({ ack });
      }
    } finally {
      signal.removeEventListener("abort", changed);
      off();
    }
  }

  snapshot() { return this.picture.snapshot(); }

  digests(input) {
    const line = typeof input === "string" ? parse(input) : input, digests = new Set();
    for (const [name, op, key, fields] of line.rows) {
      if (op === "drop" || op === "wipe") continue;
      for (const [table, column] of this.references) {
        const digest = fields?.[column] ?? key[column];
        if (name === table && digest) digests.add(digest);
      }
    }
    if (line.call?.answer?.object) digests.add(line.call.answer.object);
    return [...digests];
  }

  ready(input, options) {
    return this.offer(input, { ...options, decided: true, dry: true }) === "done";
  }

  #safeAt(line) {
    const stop = this.hub.settings.has("clockStop") ? this.hub.setting("clockStop") : 60;
    return Math.ceil(line.at / 1000) - stop * 1000;
  }

  future(line) {
    return this.#safeAt(line) > Math.max(this.hub.now(), Math.floor(this.#clock / 1000));
  }

  offer(input, { decided = false, source, dry = false, frames, commit, verifiedClock = false } = {}) {
    const body = bytes(input);
    if (Buffer.byteLength(body) > maxLine) return "fork";
    const line = parse(body), { from, n, prev, at, seen, rows, events } = line;
    if (line.snapshot || line.v !== 1 || !from || typeof from !== "string" || !count(n) || !n || !count(at)
        || !seen || Array.isArray(seen) || !Object.values(seen).every(count) || (seen[from] ?? 0) !== n - 1
        || !Array.isArray(rows) || !Array.isArray(events)) return "fork";
    const { hub, store } = this, head = this.seq(from);
    const strays = () => {
      if (!dry) store.tx(() => store.run("INSERT OR IGNORE INTO stray VALUES(?,?,?,?)", from, n, sum(body), body));
      return "stray";
    };
    const closed = name => store.get("SELECT * FROM closed WHERE ledger=?", name);
    const boundary = closed(from);
    if (n > boundary?.last) return strays();
    if (n === boundary?.last && sum(body) !== boundary.sum) return "fork";
    if (hub.live.successor || this.picture.dirty || this.picture.held(line, source) || hub.live.helm?.held?.(line, source)) return "wait";
    if (n <= head) {
      const expected = this.sumAt(from, n);
      return !expected ? "wait" : expected === sum(body) ? "known" : "fork";
    }
    if (from === this.name || from.startsWith("*") && from !== this.group) return "fork";
    if (line.enroll && (!this.provisional(line) || typeof line.enroll !== "string" || line.enroll.startsWith("*")
        || this.seq(line.enroll) || events.length || line.call)) return "fork";
    if (from === this.group && !decided) return "wait";
    if (n !== head + 1) return "gap";
    if (prev !== this.sumAt(from, head)) return "fork";
    for (const [id, position] of Object.entries(seen)) {
      if (position > closed(id)?.last) return strays();
      const reached = this.seq(id);
      if (reached < position) return "wait";
      if (position) {
        const prior = reached === position ? store.value("SELECT at FROM head WHERE name=?", id)
          : store.value("SELECT at FROM ledger WHERE name=? AND n=?", id, position);
        if (prior != null && at <= prior) return "fork";
      }
    }
    if (!verifiedClock && this.future(line)) return "wait";
    const bodies = this.digests(line);
    if (bodies.some(d => !frames?.has(d) && !hub.objects?.info(d))) return "wait";
    if (events.some(e => e.origin !== from || e.ledgerSeq !== n || !count(e.sourceSeq) || e.at !== Math.floor(at / 1000))) return "fork";
    try {
      hub.tx(() => {
        for (const digest of bodies) if (frames?.has(digest)) hub.objects.accept(frames.get(digest));
        if (!hub.live.helm?.writer)
          for (const e of events) if (e.zone && line.term < hub.live.helm?.fence?.(e.zone)) conflict("old term for zone");
        for (const change of rows) this.rows.apply(change, line);
        this.#record(line, true);
        commit?.();
        if (dry) throw line;
        for (const [name, op, key, fields] of rows) {
          if (name === "closed" && op === "add" && this.seq(key.ledger) > fields.last) this.picture.preserve(key.ledger, fields.last, fields.sum);
        }
        this.observe(at);
      }, line);
      return "done";
    } catch (error) {
      if (dry && error === line) return "done";
      if (error.code !== "LEDGER_CONFLICT") throw error;
      this.conflict = error.message;
      if (!dry && !hub.closing && !hub.store?.readOnly && /wrong home or writer|conflicting attachment turn/i.test(error.message)) {
        const tableMatch = /wrong home or writer for (\w+)/i.exec(error.message);
        const target = tableMatch ? "table/" + tableMatch[1] : "store/" + (this.id ?? "here");
        try {
          hub.emit("data.writer", {
            ref: target, by: "hub", level: 3, class: "data", code: "second.writer", thing: target,
            text: `Rejected unauthorized write from ${line.from}: ${error.message}`,
            data: { from: line.from, table: tableMatch?.[1] ?? null, reason: error.message, code: "second.writer" }
          });
        } catch {}
      }
      return "fork";
    }
  }

  apply(input, options) {
    if (input.snapshot) return this.picture.install(input, !!Object.keys(input.anchors ?? {}).length);
    const line = typeof input === "string" ? parse(input) : input;
    const { from, n } = line, queue = this.#pending.get(from) ?? [];
    const last = this.seq(from) + queue.length;
    if (n > last + 1) {
      this.hub.peer?.progress?.missing(from, last + 1);
      throw Error(`gap in ${from}: expected ${last + 1}, got ${n}`);
    }
    if (n > this.seq(from) && n <= last) {
      if (sum(queue[n - this.seq(from) - 1].line) !== sum(line)) conflict("fork in the waiting prefix");
      return false;
    }
    const outcome = queue.length && n > last ? "wait" : this.offer(line, options);
    if (outcome === "fork") conflict(this.conflict ?? "ledger fork");
    if (outcome === "wait") {
      const size = Buffer.byteLength(bytes(line)) + (options?.frames ? [...options.frames.values()].reduce((n, f) => n + f.body.length, 0) : 0);
      if (queue.length >= 10000 || this.#waiting + size > 16 * 1024 * 1024) throw Error("missing ledger prefix; pause data stream");
      this.#waiting += size;
      queue.push({ line, options, size });
      this.#pending.set(from, queue);
    }
    this.#drain();
    return outcome === "done";
  }

  #drain() {
    let progress;
    do {
      progress = false;
      for (const [id, waiting] of this.#pending) {
        const first = waiting[0], state = this.offer(first.line, first.options);
        if (state === "wait" || state === "gap") continue;
        if (state === "fork") conflict(this.conflict ?? "ledger fork");
        this.#waiting -= first.size;
        waiting.shift();
        if (!waiting.length) this.#pending.delete(id);
        progress = true;
      }
    } while (progress);
    let next;
    for (const queue of this.#pending.values()) {
      for (const [id, at] of Object.entries(queue[0].line.seen)) {
        const n = this.seq(id) + 1;
        if (at >= n) this.hub.peer?.progress?.missing(id, n, false);
      }
      if (!queue[0].options?.verifiedClock) {
        const safe = this.#safeAt(queue[0].line);
        if (safe > Math.max(this.hub.now(), Math.floor(this.#clock / 1000)) && (next == null || safe < next)) next = safe;
      }
    }
    if (this.#resumeAt !== next) {
      this.#resumeAt = next;
      this.hub.at("ledger clock", next, () => {
        this.#resumeAt = undefined;
        this.#drain();
      });
    }
  }

  acked(peer, name) { return this.#acks.get(peer)?.[name] ?? 0; }

  ack(peer, heads, copies, receipt = {}) {
    const generation = this.hub.peer?.own?.generation;
    const match = !generation || receipt.life === generation.life && receipt.incarnation === generation.incarnation
      && receipt.board === generation.board;
    if (!match || peer === this.name || !copies.includes(peer) || receipt.witness || receipt.excluded || receipt.restored || receipt.forwarded) {
      this.#acks.delete(peer);
      this.#objects.delete(peer);
      return;
    }
    const valid = Object.create(null), checkpoints = [];
    for (const [name, pair] of Object.entries(heads)) {
      if (!Array.isArray(pair)) continue;
      const [n, digest] = pair;
      if (!count(n) || !n || !digest || this.sumAt(name, n) !== digest) continue;
      valid[name] = n;
      if (this.acked(peer, name) !== n) checkpoints.push([peer, name, n, digest]);
    }
    // A returning copy needs its proven cut even if we restart before trimming. Only live ACKs count for durability.
    if (checkpoints.length) this.store.tx(() => {
      for (const row of checkpoints) this.store.run("INSERT OR REPLACE INTO bookmark VALUES(?,?,?,?)", ...row);
    });
    this.#acks.set(peer, valid);
    this.#objects.set(peer, new Set(receipt.objects ?? []));
    for (const check of this.#confirmations) check();
    this.hub.peer?.progress?.refresh(peer);
    this.#scheduleTrim(copies);
  }

  #limits(copies, { keep, most } = {}) {
    const others = copies.filter(id => id !== this.name);
    if (!others.length) return [];
    keep ??= (this.hub.settings.has("ledgerKeep") ? this.hub.setting("ledgerKeep") : 24) * 3600000;
    const [mb, days] = most ?? (this.hub.settings.has("ledgerMost") ? this.hub.setting("ledgerMost") : [1024, 14]);
    const cut = [];
    for (const { name, base, at } of this.store.all("SELECT h.name,h.base,l.at FROM head h JOIN ledger l ON h.name=l.name AND l.n=h.base+1")) {
      if (name === this.group && this.hub.live.helm?.state?.witnesses?.length) continue;
      const acks = others.map(id => this.acked(id, name)), all = Math.min(...acks);
      // A late replica may resnapshot. Never sacrifice the last confirmed history, including an absent author's suffix.
      const end = others.includes(name) ? this.acked(name, name) : Math.max(...acks);
      if (end > base) cut.push({ name, base, at, all, end });
    }
    const now = this.hub.now();
    let excess = this.store.value("SELECT bytes FROM ledger_size") - mb * 1024 * 1024;
    const due = (at, confirmed) => Math.ceil(at / 1000) + (confirmed || excess > 0 ? keep : Math.max(keep, days * 86400000));
    return cut.sort((a, b) => a.at - b.at).map(row => ({ ...row, due: due(row.at, row.base < row.all),
      ready(line) {
        if (due(line.at, line.n <= row.all) > now) return false;
        excess -= line.bytes;
        return true;
      } }));
  }

  scheduleTrim(copies = this.hub.peer?.copies?.()) {
    if (copies?.length) this.#scheduleTrim(copies);
  }

  #scheduleTrim(copies, delay = 0) {
    const due = Math.min(...this.#limits(copies).map(cut => cut.due));
    if (!Number.isFinite(due)) return;
    const next = delay ? Math.max(due, this.hub.now() + delay) : due;
    if (this.#trimAt <= next) return;
    this.#trimAt = next;
    this.hub.at("ledger trim", next, () => {
      this.#trimAt = undefined;
      const current = this.hub.peer?.copies?.() ?? copies;
      const trimmed = this.trim(current);
      if (trimmed) this.#scheduleTrim(current);
      else if (trimmed === undefined && this.#pinned()) this.#scheduleTrim(current, 60_000);
    });
  }

  async confirmed(line, copies = 1, { ms = 100, objects = line.rows ? this.digests(line) : [] } = {}) {
    const { from, n } = line;
    const matches = () => (line.sum ?? sum(line)) === this.sumAt(from, n) &&
      [...this.#acks.keys()].filter(peer => this.acked(peer, from) >= n && objects.every(d => this.#objects.get(peer)?.has(d))).length >= copies;
    if (matches()) return true;
    if (!ms || !this.hub.peer?.ids?.().length) return false;
    const { promise, resolve } = Promise.withResolvers();
    const signal = AbortSignal.any([AbortSignal.timeout(ms), this.hub.signal]);
    const check = () => { if (matches()) resolve(true); };
    const stop = () => resolve(false);
    this.#confirmations.add(check);
    signal.addEventListener("abort", stop);
    try { return signal.aborted ? false : await promise; }
    finally {
      this.#confirmations.delete(check);
      signal.removeEventListener("abort", stop);
    }
  }

  #pinned() {
    return this.picture.dirty || this.store.value("SELECT 1 FROM closing LIMIT 1")
      || this.hub.tables.period?.count("state IN ('closing','reopening')")
      || this.hub.peer?.comparing?.()
      || this.store.value("SELECT 1 FROM stray s WHERE NOT EXISTS (SELECT 1 FROM returned r WHERE r.ledger=s.name AND r.n=s.n AND r.sum=s.sum) LIMIT 1");
  }

  pinnedBytes() {
    if (!this.hub.peer?.progress?.delayed) return 0;
    const bytes = this.store.value("SELECT bytes FROM ledger_size");
    if (bytes <= this.hub.setting("ledgerMost")[0] * 1024 * 1024) return 0;
    const copies = this.hub.peer.copies();
    if (copies.length < 2 || !this.#pinned() && this.#limits(copies).some(cut => cut.due <= this.hub.now())) return 0;
    return bytes;
  }

  trim(copies, { pinned = () => false, ...limits } = {}) {
    if (this.#pinned()) return;
    return this.store.tx(() => {
      let changed = false;
      for (const { name, base, end, ready } of this.#limits(copies, limits)) {
        let n = base;
        for (const row of this.store.each("SELECT n,at,octet_length(body) AS bytes FROM ledger WHERE name=? AND n>? AND n<=? ORDER BY n LIMIT 500", name, base, end)) {
          if (row.n !== n + 1 || pinned(name, row.n) || !ready(row)) break;
          n = row.n;
        }
        if (n === base) continue;
        if (!base) this.store.run("INSERT OR REPLACE INTO bookmark VALUES('',?,1,?)", name, this.sumAt(name, 1));
        this.store.run("UPDATE head SET base=?,baseSum=? WHERE name=?", n, this.sumAt(name, n), name);
        this.store.run("DELETE FROM ledger WHERE name=? AND n<=?", name, n);
        changed = true;
      }
      return changed;
    });
  }

  reached(vector, { ms = 5000 } = {}) {
    const signal = AbortSignal.timeout(ms);
    return Promise.all(Object.entries(vector).map(([id, n]) => this.wait(id, n, signal)));
  }

  async wait(origin, seq, signal = AbortSignal.timeout(30000)) {
    if (this.seq(origin) >= seq) return;
    const stop = AbortSignal.any([signal, this.hub.signal]);
    stop.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers();
    const off = this.hub.listen(() => { if (this.seq(origin) >= seq) resolve(); });
    const abort = () => reject(stop.reason);
    stop.addEventListener("abort", abort);
    try { await promise; } finally { off(); stop.removeEventListener("abort", abort); }
  }

  target(verb, args, caller, call) {
    const target = targetOf(this.hub, verb, args, caller, !!call);
    if (call?.end) this.calls.check(call);
    return target;
  }

  send(target, verb, { words, options, stdin }, { name, role }) {
    if (!this.hub.peer?.call) throw new Error(`cannot reach ${target}; restore the link and try again`);
    return this.hub.peer.call(target, verb, { words, options, stdin }, { name, role }, randomUUID());
  }

  receive(...args) { return this.calls.receive(...args); }

}
