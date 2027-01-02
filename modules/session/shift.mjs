import fs from "node:fs";
import path from "node:path";
import { hash, randomUUID } from "node:crypto";
import { fail } from "../../core/answer.mjs";
import { HOME_STATE, ROOT, STATE } from "../../core/paths.mjs";
import { adapter } from "../../harness/index.mjs";
import { leaseGroups, UncertainIdentity } from "../../host/identity.mjs";
import * as host from "../../host/process.mjs";
import { claim, relinquish, writerKey } from "../../host/writer.mjs";
import { wallEnv } from "../env/walls.mjs";
import { advance, flush, packet, recover } from "./agent.mjs";
import { augment, collectFacts, saveStage } from "../history/execution.mjs";
import { pack } from "./rescue.mjs";
import { acknowledge, receive } from "./report.mjs";
import { ask, answer, expire, pending } from "./ask.mjs";

const json = ["request", "wire", "outbox", "seen", "report", "epoch"];
const saved = ["state", "writer", "talk", "version", "model", "lease", "pid", "born", "boot", "group", "read", "told",
  "opened", "ended", "code", "why", "seq", "cwd", "released", "started", ...json];
const refOf = row => ({ session: row.session, n: row.n });
const keyOf = ({ session, n }) => session + "/" + n;
const encode = v => v == null ? null : JSON.stringify(v);

export function wake(hub, name, id) {
  const lease = id && hub.tables.lease.get(id);
  if (!lease || lease.why !== "rest") return true;
  return lease.state === "held" && lease.session === name && hub.modules.resource.wake(hub, id);
}
const same = (s, r) => s && s.shift === r.n && !s.ended && s.origin === "hub";

export class Shifts {
  watchers = new Map();
  #closing = new Map();
  #flushing = new Set();
  resting = new Set();
  scheduled = new Set();
  exited = new Set();
  detached = false;

  constructor(hub, { home = HOME_STATE, state = STATE, board = ROOT, prepare, allowed, take, release }) {
    Object.assign(this, { hub, home, state, board, prepare, allowed, take, release });
  }

  folder(ref) { return path.join(this.state, "live", keyOf(ref)); }
  owner(row) { return { ...refOf(row), board: this.board }; }

  get({ session, n }) {
    const row = this.hub.store.get("SELECT * FROM shift WHERE session=? AND n=?", session, n);
    if (!row) return;
    for (const field of json) if (row[field] != null) row[field] = JSON.parse(row[field]);
    return row;
  }

  save(row) {
    const values = saved.map(k => json.includes(k) ? encode(row[k]) : row[k] ?? null);
    this.hub.store.run(`UPDATE shift SET ${saved.map(k => '"' + k + '"=?').join(",")} WHERE session=? AND n=?`,
      ...values, row.session, row.n);
  }

  live(row) {
    if (this.detached || !row || row.ended != null) return false;
    const s = this.hub.tables.session.get(row.session);
    return same(s, row) && this.allowed(s, row);
  }

  order(kind, row) {
    const side = keyOf(row);
    this.hub.order("session." + kind, { ref: "session/" + row.session, side, key: side + ":" + ++row.seq, data: refOf(row) });
  }

  open(s, request) {
    const { hub } = this;
    const name = s.name;
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name) || !request.key || s.origin !== "hub") throw Error("invalid session order");
    const digest = hash("sha256", JSON.stringify(request));
    return hub.tx(() => {
      const prior = hub.store.get("SELECT n,digest FROM shift WHERE session=? AND key=?", name, request.key);
      if (prior) {
        if (digest !== prior.digest) throw Error("different order for this key");
        return { session: name, n: prior.n };
      }
      const current = hub.tables.session.get(name);
      if (current?.ended || !this.allowed(current)) throw Error("session is held");
      const n = (current.shift ?? 0) + 1, ref = { session: name, n };
      const a = adapter(hub, s.harness), last = n > 1 && this.get({ session: name, n: n - 1 });
      const talk = request.talk ?? (last && last.harness === a.id ? last.talk : null);
      const fresh = a.talk === "given" && !talk ? randomUUID() : null;
      const writer = this.writer(s, talk ?? fresh ?? randomUUID());
      hub.store.run(`INSERT INTO shift(session,n,kind,state,key,digest,request,harness,account,model,effort,trust,
        talk,writer,lease,task,slot,epoch,wire,outbox,began) VALUES(?,?,'program','opening',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'[]',?)`,
      name, n, request.key, digest, encode({ ...request, fresh }), s.harness, s.account ?? null, s.model ?? null,
      s.effort ?? null, s.trust ?? "work", talk, writer, request.lease ?? null, s.task ?? null, request.slot ?? null,
      encode(request.epoch), encode(talk && last?.talk === talk ? last.wire : null), hub.now());
      hub.tables.session.set(name, { shift: n });
      const row = this.get(ref);
      if (request.native) {
        hub.store.run("UPDATE shift SET kind='visit',via='terminal',[by]=? WHERE session=? AND n=?", s.person, name, n);
        row.talk = fresh ?? (s.harness === "play" ? name : null);
        row.seen = { cursor: 0 };
        hub.tables.session.set(name, { state: "visited" });
      } else this.order("launch", row);
      this.save(row);
      return ref;
    });
  }

  writer(s, talk) {
    const directory = path.join(this.home, "stores", s.harness === "play" ? hash("sha256", this.board) : adapter(this.hub, s.harness).program);
    fs.mkdirSync(directory, { mode: 0o700, recursive: true });
    return writerKey(directory, talk);
  }

  async launch(ref, signal) {
    const { hub } = this;
    let row = this.get(ref);
    if (!this.live(row) || row.state !== "opening" || row.pid) return false;
    const s = hub.tables.session.get(ref.session);
    const plan = await this.prepare(s, row, signal);
    row = this.get(ref);
    if (signal?.aborted || !this.live(row) || row.state !== "opening" || row.pid) {
      await this.release({ ...row, lease: plan.lease });
      return false;
    }
    if (row.lease !== plan.lease) {
      row.lease = plan.lease;
      this.save(row);
    }
    const a = adapter(hub, row.harness);
    const init = a.start({ ...s, ...plan.limits, cwd: plan.cwd, folder: plan.folder, boot: row.n, fresh: row.request.fresh, talk: row.talk, wire: row.wire }, plan.kit);
    const folder = this.folder(ref);
    if (Object.keys(init.files ?? {}).length) this.hub.modules.session.putKit(plan.folder, init.files);
    const env = { ...plan.env, ...init.env, SWARM_SHIFT: keyOf(row), SWARM_LEASE: plan.lease,
      SWARM_BOARD_ROOT: this.board, SWARM_BOARD_STATE: this.state, SWARM_SERVER_PID: String(process.pid) };
    if (plan.door) env.SWARM_DOOR = plan.door;
    if (!claim(this.home, row.writer, this.owner(row))) throw Error("conversation already in use");
    hub.tx(() => {
      row.wire = init.wire;
      row.outbox = init.lines?.length ? [packet(init.lines)] : [];
      row.cwd = plan.cwd;
      row.started = hub.now();
      this.save(row);
    });
    const argv = plan.program ? [plan.program, ...init.argv.slice(1)] : init.argv;
    const wrapped = plan.wrap ? plan.wrap(argv) : argv;
    await host.start({ folder, argv: wrapped, cwd: plan.cwd, env: wallEnv(wrapped, env), key: row.key, eof: init.eof,
      register: async process => {
        const registered = hub.tx(() => {
          const current = this.get(ref);
          if (!this.live(current) || current.pid || current.state !== "opening" || signal?.aborted) return false;
          this.save({ ...current, ...process });
          return true;
        });
        if (!registered) return false;
        await hub.flushed();
        const current = this.get(ref);
        return !signal?.aborted && this.live(current) && current.pid === process.pid && current.state === "opening";
      },
      exited: () => this.schedule(ref, true) });
    if (!row.request?.trial) hub.count("shift.started", 1, { zone: s?.zone });
    if (this.detached) return true;
    this.watch(ref);
    this.drain(ref);
    this.requestFlush(ref);
    return true;
  }

  watch(ref) {
    const { hub } = this, key = keyOf(ref);
    if (this.watchers.has(key)) return;
    const folder = this.folder(ref);
    // On macOS a directory watch sees the final rename, not appends to an open file.
    const files = [folder, path.join(folder, "out")];
    const watches = files.map(file => fs.watch(file, () => this.schedule(ref))
      .on("error", error => {
        if (error?.code === "ENOSPC" || error?.code === "EMFILE") {
          const machine = hub.ledger?.id ?? "here";
          try {
            hub.emit("machine.watch.short", {
              ref: "machine/" + machine, by: "hub", level: 2,
              class: "machine", code: "watch.short", thing: "machine/" + machine,
              text: `File watcher limit reached while watching session ${ref.session} (${error.code}).`,
              data: { session: ref.session, errno: error.code, code: "watch.short" }
            });
          } catch {}
          return;
        }
        hub.fault("session.watch", error);
      }));
    this.watchers.set(key, { close: () => watches.forEach(w => w.close()) });
    if (!this.get(ref).opened) {
      const timeoutMs = this.get(ref).request?.firstLaunch ? 300000 : 60000;
      hub.later("ready/" + key, Math.max(0, this.get(ref).started + timeoutMs - hub.now()), () => {
        const row = this.get(ref);
        if (row && !row.opened && !row.ended) {
          const s = hub.tables.session.get(ref.session);
          if (!row.request?.trial) {
            hub.count("shift.failed", 1, { zone: s?.zone });
            try {
              hub.emit("session.failed", {
                ref: "session/" + ref.session, zone: s?.zone, by: "hub", level: 2,
                class: "hang", code: "start.slow", thing: "session/" + ref.session,
                text: `Session ${ref.session} did not become ready within ${Math.round(timeoutMs / 1000)} seconds.`,
                data: { who: ref.session, timeoutMs, code: "start.slow" }
              });
            } catch {}
          }
          return this.close(ref, "no ready in 60 seconds");
        }
      });
    }
  }

  schedule(ref, gone = false) {
    const key = keyOf(ref);
    if (this.detached) return;
    if (gone) this.exited.add(key);
    if (this.scheduled.has(key)) return;
    this.scheduled.add(key);
    this.hub.later("read/" + key, 40, () => {
      this.scheduled.delete(key);
      const died = this.exited.delete(key);
      if (!this.detached) this.drain(ref, died);
    });
  }

  unwatch(ref) {
    const key = keyOf(ref);
    this.watchers.get(key)?.close();
    this.watchers.delete(key);
    this.scheduled.delete(key);
    this.exited.delete(key);
    this.hub.later("read/" + key);
    this.hub.later("ready/" + key);
  }

  detach() {
    this.detached = true;
    for (const watch of this.watchers.values()) watch.close();
    this.watchers.clear();
  }

  requestFlush(ref) {
    this.hub.tx(() => {
      const row = this.get(ref);
      if (!this.live(row) || row.state === "closing" || !row.outbox.some(entry => !entry.sent)) return;
      this.order("flush", row);
      this.save(row);
    });
  }

  async flush(ref) {
    const key = keyOf(ref);
    this.#flushing.add(key);
    try {
      const change = row => {
        if (row) return this.save(row);
        const latest = this.get(ref);
        return this.live(latest) && latest.state !== "closing" ? latest : null;
      };
      while (await flush(this.hub, change, lines => host.send(this.folder(ref), lines))) {
        if (this.detached) break;
      }
      return true;
    } finally {
      this.#flushing.delete(key);
    }
  }

  append(row, act) {
    act = augment(this.hub, this.hub.tables.session.get(row.session), row, act);
    const result = adapter(this.hub, row.harness).write(act, row.wire);
    if (!result) return false;
    if (act.do === "say" && !wake(this.hub, row.session, row.lease)) return false;
    row.wire = result.wire;
    if (act.manifest) {
      const { request, digest } = act.manifest;
      if (act.manifest.remote) row.seen = { ...row.seen, history: act.manifest };
      row.wire.history = [...row.wire.history ?? [], { request, digest, size: act.text.length }].slice(-128);
      saveStage(this.hub, act.manifest, "prepared");
    }
    row.outbox.push(packet(result.lines, act));
    return true;
  }

  say(name, text, ids = []) {
    return this.hub.tx(() => {
      const s = this.hub.tables.session.get(name);
      const row = s && this.get({ session: name, n: s.shift });
      if (!this.live(row) || row.state !== "running" || s.held || s.ask) return false;
      if (ids.length && ids.every(id => row.outbox.some(entry => entry.ids.includes(id)))) return true;
      if (!this.append(row, { do: "say", ids, text })) return false;
      this.order("flush", row);
      this.save(row);
      return true;
    });
  }

  answer(name, id, choice, caller, options) {
    return answer(this.hub, name, id, choice, caller, act => {
      const s = this.hub.tables.session.get(name), row = this.get({ session: name, n: s.shift });
      if (!this.append(row, act)) throw Error("permission is no longer current");
      this.order("flush", row);
      this.save(row);
    }, options);
  }

  drain(ref, gone = false, closing = false) {
    const { hub } = this, before = this.get(ref);
    if (this.detached || !before?.pid || before.report?.final || before.ended != null) return false;
    const batch = host.read(this.folder(ref), before.read, "jsonl", gone);
    if (batch.offset === before.read && batch.gone == null) return false;
    const a = adapter(hub, before.harness);
    let acquired;
    try {
      return hub.tx(() => {
        const current = this.get(ref);
        if (current.read !== before.read || current.ended != null || current.report?.final) return false;
        const s = hub.tables.session.get(ref.session), opening = !current.opened;
        const requests = [], effort = [], facts = [];
        const row = advance({ ...current, machine: s.machine, person: s.person }, a, batch, hub.now(), {
          reference: text => {
            hub.store.run("INSERT INTO session_body(session,n,body) VALUES(?,?,?)", ref.session, ref.n, text);
            return hub.store.value("SELECT last_insert_rowid()");
          },
          onFact: (shift, fact) => {
            facts.push(fact);
            if (fact.kind === "asks") requests.push(ask(hub, s, fact));
            const trial = hub.live.trials?.get(s.name);
            if (trial) hub.after(() => trial(fact));
            else if (["step","stepped","used","ended"].includes(fact.kind)) effort.push(fact);
          }
        });
        if (!row) return false;
        if (!hub.live.trials?.has(s.name)) collectFacts(hub, s, row, facts);
        row.seen = { ...row.seen, lines: (row.seen?.lines ?? 0) + batch.lines.length + batch.bad };
        if (opening && current.state === "opening" && row.opened && !row.report.final) {
          const key = this.writer(s, row.talk);
          if (row.writer !== key) {
            if (hub.store.value("SELECT 1 FROM shift WHERE writer=? AND ended IS NULL", key) ||
                !claim(this.home, key, this.owner(row))) {
              current.state = "closing";
              current.why = "conversation already in use";
              this.order("close", current);
              this.save(current);
              return false;
            }
            acquired = key;
            hub.after(() => relinquish(this.home, current.writer, this.owner(current)));
            row.writer = key;
          }
          if (row.request.predecessor) hub.modules.session.confirm(hub, s, row.request.handoff ?? row.key);
        if (row.request.text && this.live(row) && !this.append(row, { do: "say", text: row.request.text, ids: row.request.ids }))
            throw Error("cannot send the initial message");
        }
        const message = JSON.parse(row.report.flight);
        const body = message.said?.ref;
        if (message.heard.some(id => !current.outbox.some(entry => entry.ids.includes(id))))
          throw Error("unknown receipt");
        if (message.ask) message.ask = pending(hub, s.name, row.n)[0] ?? null;
        const cursor = { ...s, lease: row.lease, task: row.task, slot: row.slot, epoch: row.epoch };
        const { ack } = receive(cursor, message, s.machine, report => {
          if (body) report.said = hub.store.value("SELECT body FROM session_body WHERE session=? AND n=? AND id=?", ref.session, ref.n, body);
          this.take(s, report, row);
          if (body) hub.store.run("DELETE FROM session_body WHERE session=? AND n=? AND id=?", ref.session, ref.n, body);
        });
        if (!ack || !acknowledge(row, ack)) throw Error("session report gap");
        const ordered = this.get(ref);
        if (ordered.seq > current.seq) {
          row.seq = Math.max(ordered.seq, row.seq);
          row.state = ordered.state;
          row.why = ordered.why;
        }
        hub.tables.session.set(s.name, { reported: cursor.reported, reportedFinal: cursor.reportedFinal });
        if (row.report.final) {
          expire(hub, row.session, row.n);
          const trial = hub.live.trials?.get(s.name);
          if (trial) hub.after(() => trial({ kind: "gone", code: row.code }));
          hub.after(() => this.unwatch(ref));
          if (!closing) this.order("close", row);
        } else if (row.state !== "closing" && row.outbox.some(item => !item.sent && !item.begun)) this.order("flush", row);
        this.save(row);
        if (!row.report.final) for (const request of requests) hub.modules.session.notify(hub, s, request.id);
        if (effort.length && hub.live.sessionFacts) hub.after(() => hub.live.sessionFacts(s, effort));
        if (batch.more) hub.after(() => this.schedule(ref));
        return true;
      });
    } catch (error) {
      if (acquired) relinquish(this.home, acquired, this.owner(before));
      throw error;
    }
  }

  async resume(ref) {
    let row = this.get(ref);
    if (!row || row.ended != null) return true;
    if (!row.pid) return { absent: true, fenced: true };
    const hasOut = fs.existsSync(path.join(this.folder(ref), "out"));
    let running = false;
    try { running = host.alive(row); }
    catch (error) {
      if (!(error instanceof UncertainIdentity) || !fs.existsSync(path.join(this.folder(ref), "end"))) throw error;
    }
    if (!running || !hasOut) return this.close(ref, "program ended");
    if (!claim(this.home, row.writer, this.owner(row))) throw Error("another board owns this writer");
    this.watch(ref);
    this.drain(ref);
    row = this.get(ref);
    if (row.state === "closing" || !this.live(row)) return this.close(ref, row.why);
    if (this.#flushing.has(keyOf(ref))) return true;
    const saved = recover(row, []);
    if (saved.close) return this.close(ref, "unconfirmed pipe write");
    this.requestFlush(ref);
    return true;
  }

  async close(ref, why = "ended", transfer) {
    const key = keyOf(ref), pending = this.#closing.get(key);
    if (pending) {
      if (transfer) fail("state", "visit already reserved");
      return pending;
    }
    const done = this.#close(ref, why, transfer);
    this.#closing.set(key, done);
    try { return await done; }
    finally { this.#closing.delete(key); }
  }

  async #close(ref, why, transfer) {
    const { hub } = this;
    const row = this.get(ref);
    if (!row || row.released) return true;
    if (!row.ended) {
      this.save({ ...row, state: "closing", why: row.why ?? why });
      if (row.pid) await host.stop(this.folder(ref), row);
      if (row.pid && host.alive(row)) throw Error("session group has not exited");
      if (row.pid && row.lease && row.born) {
        const escaped = leaseGroups({ lease: row.lease, since: row.born, shift: keyOf(row) });
        if (escaped.length) {
          const machine = hub.ledger?.id ?? "here";
          try {
            hub.emit("machine.leftover", {
              ref: "session/" + row.session, by: "hub", level: 2,
              class: "machine", code: "leftover", thing: "machine/" + machine,
              text: `Found ${escaped.length} leftover process group(s) after shift ${keyOf(row)} closed.`,
              data: { session: row.session, lease: row.lease, count: escaped.length, code: "leftover" }
            });
          } catch {}
          const { gone } = await host.sweep({ lease: row.lease, claims: escaped.map(c => ({ ...c, lease: row.lease })) });
          if (!gone) throw Error("escaped session processes have not exited");
        }
      }
      const hasOut = fs.existsSync(path.join(this.folder(ref), "out"));
      if (hasOut) {
        while (this.drain(ref, true, true)) {
          if (this.get(ref).report.final) break;
        }
      }
      const latest = this.get(ref);
      if (row.pid && hasOut && !latest.report?.final) throw Error("output has not been acknowledged");
      this.unwatch(ref);
      hub.tx(() => {
        expire(hub, row.session, row.n);
        this.save({ ...latest, state: "closed", ended: hub.now(), released: transfer ? hub.now() : null });
        if (!latest.report?.final && (!latest.pid || !hasOut)) {
          const cur = hub.tables.session.get(row.session);
          if (cur && ((cur.reported?.[0] ?? 0) < row.n || cur.reported[0] === row.n && !cur.reportedFinal)) {
            const reported = cur.reported?.[0] === row.n ? cur.reported : [row.n, 0];
            hub.tables.session.set(row.session, { reported, reportedFinal: 1 });
          }
        }
        transfer?.(latest);
      });
      await hub.flushed();
      if (transfer) return true;
      if (row.started) relinquish(this.home, latest.writer, this.owner(latest));
    }
    const closed = this.get(ref);
    await this.release(closed);
    if (closed.pid && closed.kind === "program" && fs.existsSync(this.folder(ref))) await pack(this.folder(ref), closed);
    hub.store.run("UPDATE shift SET released=? WHERE session=? AND n=?", hub.now(), row.session, row.n);
    return true;
  }
}
