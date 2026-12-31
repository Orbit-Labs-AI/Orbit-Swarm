import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { kernel } from "./kernel.mjs";
import { addTask } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";
import { cut, reopen } from "../modules/period.mjs";
import { log } from "../modules/log.mjs";
import { member } from "../modules/member.mjs";
import { local, closeWindows, changed } from "../core/rights.mjs";
import { channel, stream } from "../core/stream.mjs";
import { charge } from "../core/access.mjs";
import { delivery } from "../core/requests.mjs";

const reader = name => ({ name, person: name, trust: "member" });
function fixture(t) {
  const hub = kernel(t, ":memory:", [member, { name: "log", lineFor: log.lineFor }, {
    name: "people", settings: { dispatch: { value: false }, sampling: { value: false } },
    sql: "CREATE TABLE zone(id TEXT PRIMARY KEY, parent TEXT, isolated INTEGER DEFAULT 0);",
    tables: { zone: { sees: "id IN (SELECT zone FROM reach)" } }
  }]);
  t.after(() => closeWindows(hub));
  for (const id of ["core", "private"]) hub.tables.zone.add({ id });
  for (const id of ["alice", "bob"]) {
    hub.tables.person.add({ id, at: hub.now(), salt: id });
    hub.store.run("INSERT INTO granted(person,zone,level,by,at) VALUES(?,'core',2,'user',1)", id);
  }
  return hub;
}

test("J4 a stream excludes closed intervals and restores only the reopened one", t => {
  const hub = fixture(t);
  const c = channel(hub, local);
  hub.emit("sample", { zone: "core" });
  hub.cut("first", ["core"], { "": 1 });
  hub.emit("sample", { zone: "core" });
  hub.cut("second", ["core"], { "": 2 });
  hub.emit("sample", { zone: "core" });
  const seen = () => c.page(0, undefined, e => ({ kind: e.kind })).rows.map(e => e.seq);
  assert.deepEqual(seen(), [3]);
  hub.cut("first");
  assert.deepEqual(seen(), [1, 3]);
});

test("S83 cutting a real solo zone removes its earlier events from the current channel until reopen", t => {
  const h = kernel(t);
  openZone(h, "core", { title: "Core" }, "user");
  h.emit("sample.one", { zone: "core" });
  const c = channel(h, local, { zone: "core" });
  const current = () => c.page(0, undefined, e => ({ kind: e.kind })).rows;
  cut(h, { name: "Zone", zones: ["core"] }, local);
  assert.equal(current().length, 0);
  assert.equal(h.history({ zone: "core" }).events.length, 0);
  assert.ok(h.history({ chapter: "Zone", zone: "core" }).events.some(e => e.kind === "sample.one"));
  reopen(h, { name: "Zone" }, local);
  assert.ok(current().some(e => e.kind === "sample.one"));
});

test("S83 a request-only chapter also removes the request's events from a live channel", t => {
  const h = kernel(t);
  const row = addTask(h, { id: "req1", title: "Plan", kind: "request", state: "done" }, "user");
  const ref = "task/" + row.id;
  h.emit("task.done", { ref });
  cut(h, { name: "Plan", request: row.id }, local);
  assert.equal(channel(h, local, { of: ref }).page(0, undefined, e => e).rows.length, 0);
  assert.ok(h.history({ chapter: "Plan", refs: [ref] }).events.some(e => e.kind === "task.done"));
});

test("J4 mine and opaque positions bind the reader, device, filter and effective rights", t => {
  const hub = fixture(t);
  const alice = reader("alice"), a = channel(hub, alice, { mine: true });
  const b = channel(hub, reader("bob"), { mine: true });
  const base = a.position();
  assert.equal(typeof base, "string");
  hub.emit("changed", { zone: "private", by: "alice" });
  hub.emit("changed", { zone: "core", by: "bob" });
  assert.equal(a.position(), base);
  assert.equal(channel(hub, alice, { mine: true }).position(), base);
  assert.equal(a.resume(b.position()), undefined);
  assert.equal(channel(hub, alice, { kind: "task.*" }).resume(base), undefined);
  hub.emit("changed", { zone: "core", by: "alice" });
  assert.notEqual(a.position(), base);
  assert.deepEqual(a.page(base).rows.map(e => e.by), ["alice"]);
  const receipt = a.receipt();
  assert.deepEqual(a.applied(receipt), [receipt]);
  const filtered = channel(hub, alice, { zone: "core" });
  assert.deepEqual(filtered.applied(receipt), [receipt]);
  assert.deepEqual(filtered.confirmations(0, filtered.top()), [receipt]);
  assert.throws(() => b.applied(receipt), { status: 404 });
  hub.store.run("DELETE FROM granted WHERE person='alice'");
  changed(hub);
  assert.equal(channel(hub, alice, { mine: true }).resume(base), undefined);
});

test("S129 replay pages to a fixed cut while later visible activity stays live", t => {
  const hub = fixture(t), c = channel(hub, reader("alice"), { zone: "core", kind: "task.*" });
  const start = c.position();
  hub.tx(() => {
    for (let i = 0; i < 402; i++) hub.emit("task.done", { zone: "core", by: "bob", text: "record " + i });
  });
  const end = c.position();
  hub.emit("task.done", { zone: "core", by: "bob", text: "after" });
  const first = c.page(start, end);
  assert.equal(first.rows.length, 400);
  const last = c.page(first.page, end);
  assert.equal(last.rows.length, 2);
  assert.equal(last.page, undefined);
  assert.equal(c.page(end).rows.length, 1);
  assert.equal(new Set([...first.rows, ...last.rows].map(r => r.seq)).size, 402);
});

function sink() {
  const all = [];
  return Object.assign(new EventEmitter(), { all, writeHead() {}, write(data) { all.push(data); return true; },
    end(data) { if (data) all.push(data); this.destroy(); }, destroy() { this.destroyed = true; this.emit("close"); } });
}

test("M1 a revoked first delivery sends the reset as an SSE event even before headers", { timeout: 1500 }, async t => {
  const hub = fixture(t);
  for (const denied of [true, false]) {
    const out = sink(), gate = Promise.withResolvers(), done = Promise.withResolvers();
    out.writeHead = (status, headers) => { out.headersSent = true; out.type = headers["Content-Type"]; };
    out.once("close", done.resolve);
    stream(channel(hub, reader("alice")), out, { send: () => gate.promise });
    if (denied) gate.reject(Object.assign(Error("access changed"), { status: 403 }));
    else {
      hub.store.run("DELETE FROM granted WHERE person='alice'");
      changed(hub);
      gate.resolve();
    }
    await done.promise;
    assert.equal(out.type, "text/event-stream");
    assert.deepEqual(out.all, ["event: again\ndata: {}\n\n"]);
  }
});

test("J4 members receive visible touches and translations but no signal for hidden rows", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = fixture(t), out = sink();
  h.rows.set("note", (w, id) => w.tables.zone.get(id) && { id });
  h.rows.set("translation", (w, id) => w.tables.zone.get(id) && { id, text: "Bonjour" });
  stream(channel(h, reader("alice")), out, { send: fn => fn() });
  h.tx(() => h.touch("note/private"));
  t.mock.timers.tick(100);
  assert.equal(out.all.length, 1);
  h.tx(() => h.touch("note/core"));
  t.mock.timers.tick(100);
  assert.match(out.all.at(-1), /note\/core/);
  h.tx(() => h.touch("translation/core"));
  t.mock.timers.tick(100);
  assert.match(out.all.at(-1), /Bonjour/);
});

test("J4 a member sees only permitted zone settings and the actual pruning boundary", t => {
  const h = fixture(t), w = h.through(reader("alice"));
  h.setTo("callRate", 17, "private");
  h.setTo("callRate", 7, "core");
  assert.equal(w.setting("callRate", "core"), 7);
  assert.throws(() => w.setting("callRate", "private"), { status: 404 });
  h.store.run("INSERT INTO reader(name,seq,at) VALUES ('gap',17,1)");
  assert.equal(w.history({}).complete, 18);
});

test("J4 inactive device budgets are reclaimed without resetting live ones", t => {
  const h = fixture(t);
  let now = 100;
  h.now = h.clock.steady = () => now;
  for (let n = 0; n < 64; ++n) charge(h, { end: "old" + n });
  now += 6000;
  for (let n = 0; n < 10; ++n) charge(h, { end: "active" });
  assert.equal(h.live.calls.size, 1);
  assert.equal(h.live.calls.get("end/active").left, 90);
});

test("J4 losing permission between beats closes just this stream", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hub = fixture(t), who = reader("alice"), out = sink();
  let valid = true;
  const c = channel(hub, who);
  stream(c, out, { since: c.position(), send: delivery(hub, who, out, () => valid) });
  valid = false;
  t.mock.timers.tick(20000);
  await Promise.resolve();
  assert.equal(out.destroyed, true);
  assert.match(out.all[0], /event: hello/);
  assert.deepEqual(out.all.slice(1), ["event: again\ndata: {}\n\n"]);
});

test("J4 the first change is immediate, beats have no position, hidden activity emits nothing, revocation closes", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hub = fixture(t), who = reader("alice"), out = sink();
  const c = channel(hub, who);
  const since = c.position();
  stream(c, out, { since, send: f => f(), line: e => ({ kind: e.kind, seq: e.seq }), rows: false });
  assert.match(out.all[0], /event: hello/);
  hub.emit("changed", { zone: "private", text: "hidden" });
  assert.equal(out.all.length, 1);
  hub.emit("changed", { zone: "core" });
  assert.equal(out.all.length, 2);
  assert.doesNotMatch(out.all[1], /hidden|"seq":\d/);
  t.mock.timers.tick(20000);
  assert.equal(out.all.at(-1), "event: beat\ndata: {}\n\n");
  hub.store.run("DELETE FROM granted WHERE person='alice'");
  changed(hub);
  assert.equal(out.destroyed, true);
  assert.equal(out.all.at(-1), "event: again\ndata: {}\n\n");
});

test("a beat goes out every fifteen seconds, also while a change still waits for its leave; a hub that goes says that it comes back", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hub = fixture(t), held = sink(), c = channel(hub, local);
  let isHeld = false;
  stream(c, held, { send: act => (isHeld ? new Promise(() => {}) : act()) });
  isHeld = true;
  hub.emit("changed");
  for (let s = 0; s < 32; s++) t.mock.timers.tick(1000);
  assert.deepEqual(held.all.slice(1), ["event: beat\ndata: {}\n\n", "event: beat\ndata: {}\n\n"]);
  const stop = new AbortController(), other = sink();
  Object.defineProperty(hub, "signal", { value: stop.signal });
  stream(channel(hub, local), other, { send: act => act() });
  stop.abort();
  assert.equal(other.all.at(-1), "event: soon\ndata: {}\n\n");
  assert.equal(other.destroyed, true);
});

test("whoever only asks for what is new hears that, and then the end", t => {
  const hub = fixture(t), out = sink(), c = channel(hub, local), since = c.position();
  hub.emit("changed");
  stream(c, out, { since, once: true, send: act => act() });
  assert.deepEqual(out.all.map(one => /^event: (\w+)/.exec(one)?.[1] ?? "patch"), ["hello", "patch", "beat"]);
  assert.equal(out.destroyed, true);
});

test("J4 a delayed projection failure closes only that stream", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hub = fixture(t), out = sink();
  const c = channel(hub, local);
  stream(c, out, { send: f => f() });
  hub.emit("changed");
  hub.rows.set("broken", () => { throw Error("projection failed"); });
  hub.emit("changed", { ref: "broken/1" });
  const faults = [];
  hub.fault = (_where, error) => faults.push(error.message);
  t.mock.timers.tick(100);
  assert.deepEqual(faults, ["projection failed"]);
  assert.equal(out.destroyed, true);
  assert.ok(hub.emit("still.ready").seq);
});

test("S129 an owner cannot resume across pruned events even with a valid older position", t => {
  const hub = fixture(t);
  hub.emit("sample", { zone: "core" });
  hub.emit("sample", { zone: "core" });
  hub.store.run("INSERT OR REPLACE INTO reader(name,seq,at) VALUES ('gap',1,?)", hub.now());
  const c = channel(hub, local), out = sink();
  stream(c, out, { since: 0, send: f => f(), rows: false });
  assert.match(out.all.join(""), /event: again/);
  assert.equal(c.resume(1), 1);
});

test("J4 changed board or unknown cursor asks for a reset without an empty patch", t => {
  const hub = fixture(t);
  const c = channel(hub, local), out = sink();
  stream(c, out, { since: 999, send: f => f() });
  assert.match(out.all.join(""), /event: again/);
  assert.doesNotMatch(out.all.join(""), /"events":\[/);
});

test("J4 stream projections never spend the device budget, even for a timed batch", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = fixture(t), out = sink(), who = { ...reader("alice"), end: "alice.page" };
  h.now = () => 1;
  h.tables.device.add({ id: who.end, kind: "page", person: "alice", pin: "fixture", at: 1, state: "open" });
  h.setTo("callRate", 1);
  h.rows.set("note", (_w, id) => ({ id }));
  h.reads.set("peek", { right: "see", run: () => "ok" });
  for (let i = 0; i < 5; i++) assert.equal(h.read("peek", {}, who), "ok");
  const c = channel(h, who);
  stream(c, out, { send: fn => fn(), line: e => e });
  const batch = start => h.tx(() => {
    for (let n = start; n < start + 150; n++) h.emit("changed", { zone: "core", ref: "note/" + n });
  });
  batch(0);
  batch(150);
  t.mock.timers.tick(100);
  assert.match(out.all.at(-1), /note\/299/);
  assert.throws(() => h.read("peek", {}, who), { status: 429 });
  assert.ok(!out.destroyed);
  const faults = [];
  h.fault = (label, error) => faults.push([label, error.message]);
  h.rows.set("note", () => { throw Error("projection failed"); });
  h.emit("changed", { zone: "core", ref: "note/error" });
  t.mock.timers.tick(100);
  assert.equal(out.destroyed, true);
  assert.deepEqual(faults, [["publishing the stream", "projection failed"]]);
  assert.equal(h.read("peek", {}, local), "ok");
});

test("late heartbeat never writes after response.end() before close fires", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hub = fixture(t);
  let writesAfterEnd = 0;
  const out = Object.assign(new EventEmitter(), {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    all: [],
    writeHead() { this.headersSent = true; },
    write(data) {
      if (this.writableEnded) {
        writesAfterEnd++;
        throw Object.assign(new Error("write after end"), { code: "ERR_STREAM_WRITE_AFTER_END" });
      }
      this.all.push(data);
      return true;
    },
    // Mimic pageServer.shut(): res.end(SOON) sets writableEnded synchronously while close emits later.
    end(data) {
      if (data) this.all.push(data);
      this.writableEnded = true;
    },
    destroy() { this.destroyed = true; this.emit("close"); }
  });
  let releaseSend;
  const stalledSend = fn => new Promise(resolve => { releaseSend = () => { fn(); resolve(); }; });
  const c = channel(hub, local);
  stream(c, out, { send: fn => out.headersSent ? stalledSend(fn) : fn() });
  // Advance past BEAT (15s) so heartbeat schedules the 2s late timer while send() stalls.
  t.mock.timers.tick(15000);
  // Shut down response before close event fires.
  out.end("event: soon\ndata: {}\n\n");
  // Late timer fires 2s later: must not write after end or throw.
  t.mock.timers.tick(2000);
  releaseSend?.();
  await Promise.resolve();
  assert.equal(writesAfterEnd, 0);
  out.emit("close");
});

test("client.follow({ rows: true, after }) replays >400 missed events across chunked batches without 0-event reset", async t => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { join } = await import("node:path");
  const { unlinkSync } = await import("node:fs");
  const { root } = await import("./kernel.mjs");
  const { handler } = await import("../core/http.mjs");
  const { connect } = await import("../surface/client.mjs");
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const afterSeq = hub.seq;
  hub.tx(() => {
    for (let i = 1; i <= 500; i++) {
      hub.emit("note", { zone: "core", ref: "task/ghost-" + i, by: "user", data: { i } });
    }
  });
  const door = join(root, "stream-follow-" + process.pid + "-" + Date.now() + ".sock");
  const server = createServer((req, res) => handler(hub)(req, res, local));
  t.after(() => { server.closeAllConnections(); server.close(); try { unlinkSync(door); } catch {} });
  server.listen(door);
  await once(server, "listening");
  using client = await connect({ door });
  const ac = new AbortController();
  const received = [];
  let sawReset = false;
  for await (const batch of client.follow({ rows: true, after: String(afterSeq), signal: ac.signal })) {
    if (batch.reset) { sawReset = true; break; }
    for (const ev of batch.events ?? []) received.push(ev.seq);
    if (received.length >= 500) break;
  }
  ac.abort();
  assert.equal(sawReset, false, "must replay 500 missed events without emitting reset");
  assert.equal(received.length, 500, "must receive all 500 missed events");
  assert.equal(received[0], afterSeq + 1);
  assert.equal(received.at(-1), afterSeq + 500);
});
