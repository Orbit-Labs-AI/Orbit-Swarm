import { kernel, root, person, stop } from "./kernel.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { claim, relinquish } from "../host/writer.mjs";
import { Shifts } from "../modules/session/shift.mjs";
import { alive, stop as terminate } from "../host/process.mjs";
import { trackProcess } from "./cleanup.mjs";

function runner(t, file, reports) {
  const hub = kernel(t, file), jobs = [], timers = new Map();
  hub.order = (kind, options) => jobs.push({ kind, ...options });
  hub.later = (key, ms, task) => task ? timers.set(key, task) : timers.delete(key);
  const shifts = new Shifts(hub, { home: root, state: path.join(root, "state"), board: root,
    allowed: s => !s.ended && !s.held, prepare: async s => ({
      cwd: root, env: { SWARM_ROOT: root, PATH: process.env.PATH }, lease: "local", kit: {}, folder: path.join(root, "agents", s.name)
    }), take: (s, report) => reports.push(report), release: async () => {} });
  t.after(() => shifts.detach());
  const execute = async kind => {
    const i = jobs.findIndex(job => job.kind === kind);
    assert.ok(i !== -1, "missing " + kind);
    await shifts[kind.split(".")[1]](jobs.splice(i, 1)[0].data);
  };
  return { hub, shifts, execute, jobs, timers };
}

async function output(folder, action, marker = "") {
  const file = path.join(folder, "out");
  const watch = fs.watch(file);
  const old = fs.statSync(file).size;
  const { promise, resolve, reject } = Promise.withResolvers();
  const ready = () => { if (fs.statSync(file).size > old && fs.readFileSync(file, "utf8").includes(marker)) resolve(); };
  watch.on("change", ready).on("error", reject);
  const timer = setTimeout(() => {
    ready();
    reject(Error("missing agent output at byte " + old + ": " + fs.readFileSync(path.join(folder, "err"), "utf8")));
  }, 1200);
  try { await action(); ready(); await promise; }
  finally { clearTimeout(timer); watch.close(); }
}

test("Survives: restart between an actual play turn and drain adopts one writer, books once and closes", { timeout: 8000 }, async t => {
  const file = path.join(root, "life.db"), reports = [], first = runner(t, file, reports);
  const s = person(first.hub, "worker", { harness: "play", state: "starting", machine: "here", origin: "hub" });
  fs.mkdirSync(path.join(root, "agents", s.name), { recursive: true });
  const work = { key: "one", text: "[#13] hello", ids: [13], lease: "local", slot: "work", epoch: [1, 4] };
  const ref = first.shifts.open(s, work);
  assert.deepEqual(first.shifts.open(s, work), ref);
  assert.throws(() => first.shifts.open(s, { ...work, text: "changed" }), /different/);
  assert.equal(first.jobs.length, 1);
  await first.execute("session.launch");
  const folder = first.shifts.folder(ref);
  const claim = first.shifts.get(ref);
  assert.equal(claim.outbox[0].begun, false);
  trackProcess(claim, t, { folder });
  for (let i = 0; i < 2; i++) {
    await output(folder, () => first.execute("session.flush"));
    assert.equal(first.shifts.drain(ref), true);
    const current = first.shifts.get(ref);
    assert.equal(current.wire.phase, i ? "prompt" : "load");
    assert.equal(current.outbox.some(item => !item.sent), true);
  }
  await output(folder, () => first.execute("session.flush"), "stopReason");
  first.shifts.detach();
  await stop(first.hub);
  assert.equal(alive(claim), true);
  const second = runner(t, file, reports);
  await second.shifts.resume(ref);
  assert.equal(second.shifts.get(ref).pid, claim.pid);
  assert.equal(second.jobs.some(j => j.kind === "session.launch"), false);
  await second.shifts.close(ref);
  assert.equal(alive(claim), false);
  assert.equal(second.shifts.get(ref).state, "closed");
  assert.deepEqual(reports.flatMap(r => r.heard), [13]);
  assert.deepEqual(reports.flatMap(r => r.used.map(u => u.input)), [10]);
  assert.equal(reports.filter(r => r.final).length, 1);
  assert.equal(second.shifts.drain(ref), false);
});

test("J8 collision on a newly assigned talk retires the new writer before any prompt", { timeout: 4000 }, async t => {
  const { hub, shifts, execute, jobs } = runner(t, ":memory:", []);
  const s = person(hub, "taken", { harness: "play", origin: "hub", state: "starting" });
  const other = { board: "second", session: s.name, n: 1 };
  const key = shifts.writer(s, s.name);
  assert.equal(claim(root, key, other), true);
  t.after(() => relinquish(root, key, other));
  const ref = shifts.open(s, { key: "take", text: "must not be sent", lease: "local" });
  await execute("session.launch");
  const folder = shifts.folder(ref), process = shifts.get(ref);
  t.after(() => terminate(folder, process));
  for (let i = 0; i < 2; i++) {
    await output(folder, () => execute("session.flush"));
    shifts.drain(ref);
  }
  assert.ok(jobs.some(j => j.kind === "session.close"));
  assert.ok(!jobs.some(j => j.kind === "session.flush"));
  await execute("session.close");
  assert.equal(alive(process), false);
  assert.ok(!fs.existsSync(path.join(root, "agents", s.name, "play.jsonl")));
});

test("J8 trial teardown and exit notification share one release", async t => {
  const { hub, shifts } = runner(t, ":memory:", []);
  const s = person(hub, "teardown", { harness: "play", origin: "hub", state: "starting" });
  const ref = shifts.open(s, { key: "two", lease: "local" });
  let releases = 0;
  shifts.release = async () => { releases++; };
  await Promise.all([shifts.close(ref, "trial"), shifts.close(ref, "program ended")]);
  assert.equal(releases, 1);
  assert.ok(shifts.get(ref).released);
});

test("J8 launch rechecks a halt after preparing the environment and creates no listener", async t => {
  const { hub, shifts, execute } = runner(t, ":memory:", []);
  const s = person(hub, "halted", { harness: "play", origin: "hub", state: "starting" });
  const ref = shifts.open(s, { key: "two", lease: "local" });
  const launch = execute("session.launch");
  hub.tables.session.set(s.name, { held: 1 });
  await launch;
  assert.equal(shifts.get(ref).pid, null);
  assert.ok(!fs.existsSync(path.join(shifts.folder(ref), "pid")));
});

test("S106 a committed ACP report counts each finished call, never load replays or changing output", async t => {
  const { hub, shifts } = runner(t, ":memory:", []);
  hub.modules.trouble.start(hub);
  const nudges = [];
  hub.hand = async (s, text) => nudges.push([s.name, text]);
  hub.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  for (const name of ["watcher", "looper", "writer"]) {
    person(hub, name, { origin: "hub", state: "working", shift: 1, harness: "play" });
    const ref = { session: name, n: 1 }, folder = shifts.folder(ref);
    fs.mkdirSync(folder, { recursive: true });
    hub.store.run(`INSERT INTO shift(session,n,kind,state,request,harness,writer,pid,wire,outbox,began,opened)
      VALUES(?,1,'program','running','{}','play',?,99999,?,'[]',1,1)`, name, name, JSON.stringify({ v: 1, phase: "prompt", id: 3 }));
    const updates = [];
    for (let i = 0; i < 7; i++) {
      const toolCallId = String(i);
      updates.push({ sessionUpdate: "tool_call", toolCallId, name: name === "writer" ? "write" : "bash", title: "private detail" },
        { sessionUpdate: "tool_call_update", toolCallId, status: "completed", content: [name === "watcher" ? i : "same"] });
    }
    for (const part of [updates.slice(0, 3), updates.slice(3)]) {
      fs.appendFileSync(path.join(folder, "out"), part.map(update => JSON.stringify({ method: "session/update", params: { update } }) + "\n").join(""));
      assert.ok(shifts.drain(ref));
    }
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(nudges.map(([name]) => name), ["looper"]);
  assert.doesNotMatch(nudges[0][1], /private detail/);
  const events = hub.store.all("SELECT text,data FROM event WHERE kind='session.stuck'");
  assert.equal(events.length, 1);
  assert.doesNotMatch(JSON.stringify(events), /private detail/);
  assert.equal(hub.tables.task.count("kind='fix'"), 0);
  hub.emit("session.closed", { ref: "session/looper", by: "hub" });
  assert.equal(hub.modules.trouble.effort(hub).state("looper").totalSteps, 0);
});

test("M4 a completed task retires redundant verifiers but leaves one assigned to another task running", async t => {
  const { hub, shifts, jobs } = runner(t, ":memory:", []);
  hub.live.shifts = shifts;
  const work = hub.modules.task.add(hub, { zone: "core", title: "Primary", state: "verify" }, "user");
  hub.modules.task.add(hub, { zone: "core", title: "Other", state: "verify", verifier: "busy" }, "user");
  hub.tables.task.set(work.id, { verifier: "reporting" });
  for (const name of ["redundant","busy","reporting"]) {
    const s = person(hub, name, { task: work.id, origin: "hub", role: "verify", harness: "play", state: "working" });
    shifts.open(s, { key: name, slot: "verify", lease: name });
  }
  hub.modules.task.move(hub, work.id, "done", "user");
  assert.ok(hub.tables.session.get("redundant").ended);
  assert.ok(!hub.tables.session.get("busy").ended);
  assert.ok(!hub.tables.session.get("reporting").ended, "a verifier must finish its own report and usage record");
  assert.deepEqual(jobs.filter(j => j.kind === "session.close").map(j => j.data.session), ["redundant"]);
});

test("S31 a failed pre-launch setup releases its reserved lease and returns unfinished work", async t => {
  const { hub, shifts } = runner(t, ":memory:", []);
  hub.live.shifts = shifts;
  const s = person(hub, "setup", { harness: "play", origin: "hub", state: "starting", task: "one" });
  const task = hub.modules.task.add(hub, { id: "one", title: "Waiting work", zone: "core", state: "doing", owner: s.name }, "user");
  const ref = shifts.open(s, { key: "setup", lease: "reserved" });
  const released = [];
  shifts.prepare = async () => { throw Object.assign(Error("workspace unavailable"), { code: "EEXIST" }); };
  shifts.release = async row => released.push(row.lease);
  await assert.rejects(hub.jobs.get("session.launch").run(hub, { data: ref }), e => e.code === "EEXIST" && e.noEffect);
  assert.deepEqual(released, ["reserved"]);
  assert.equal(hub.tables.session.get(s.name).state, "closed");
  assert.equal(hub.tables.task.get(task.id).state, "ready");
  assert.ok(!hub.tables.task.get(task.id).owner);
});

test("S120 restart binds a staged heir before its first flush and transfers work on confirmation", { timeout: 7000 }, async t => {
  const { restore } = await import("../modules/session/runtime.mjs");
  const file = path.join(root, "staged.db"), first = runner(t, file, []);
  const { hub } = first, request = { predecessor: "prior", key: "retry", handoff: "original", text: "continue" };
  hub.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  const task = hub.modules.task.add(hub, { id: "piece", title: "Finish", zone: "core", state: "doing", owner: "prior" }, "user");
  const fields = { harness: "play", origin: "hub", machine: "here", task: task.id };
  person(hub, "prior", { ...fields, state: "closed", ended: 2, noted: { target: "heir", handoff: request.handoff } });
  const heir = person(hub, "heir", { ...fields, state: "starting", before: "prior" });
  fs.mkdirSync(path.join(root, "agents", heir.name), { recursive: true });
  const ref = first.shifts.open(heir, request);
  await first.execute("session.launch");
  const folder = first.shifts.folder(ref), claim = first.shifts.get(ref);
  trackProcess(claim, t, { folder });
  first.shifts.detach();
  await stop(hub);

  const second = runner(t, file, []);
  second.hub.live.shifts = second.shifts;
  second.hub.door = name => path.join(root, name);
  await restore(second.hub);
  assert.equal(second.jobs.filter(j => j.kind === "session.flush").length, 1);
  assert.ok(fs.statSync(second.hub.door("heir")).isSocket());
  for (let i = 0; i < 2; i++) {
    await output(folder, () => second.execute("session.flush"));
    second.shifts.drain(ref);
  }
  assert.equal(second.hub.tables.session.get("prior").after, "heir");
  assert.equal(second.hub.tables.task.get(task.id).owner, "heir");
  await second.shifts.close(ref);
});

test("S31 restart reconciles stopped local work, without restarting a completed or remote assignment", async t => {
  const { restore } = await import("../modules/session/runtime.mjs");
  const { hub, shifts, timers, jobs } = runner(t, ":memory:", []);
  hub.live.shifts = shifts;
  for (const name of ["current", "finished", "remote", "paused"]) {
    const task = hub.modules.task.add(hub, { id: name, title: "Work", zone: "core", owner: name,
      state: name === "finished" ? "done" : "doing" }, "user");
    person(hub, name, { harness: "play", origin: "hub", machine: name === "remote" ? "elsewhere" : "here",
      state: name === "paused" ? "held" : "working", task: task.id, shift: 1 });
    hub.store.run(`INSERT INTO shift(session,n,kind,state,request,harness,writer,began,ended,released,why)
      VALUES(?,1,'program','closed','{}','play',?,1,2,2,'program ended')`, name, name);
  }
  for (const parent of ["current", "finished"]) {
    const name = "helper-" + parent;
    person(hub, name, { harness: "play", origin: "hub", machine: "here", state: "starting", task: parent, parent, shift: 1 });
    hub.store.run(`INSERT INTO shift(session,n,kind,state,request,harness,writer,began,ended,released,why)
      VALUES(?,1,'program','closed','{}','play',?,1,2,2,'unconfirmed pipe write')`, name, name);
  }
  await restore(hub);
  // Trouble owns session.lost retries with [0, 10, 60, 300]: active stopped sessions immediately reopen shift 2 via Trouble.
  assert.equal(timers.has("retry/current"), false, "no parallel retryLost timer");
  assert.equal(hub.tables.session.get("helper-finished").state, "idle");
  assert.equal(hub.tables.session.get("finished").state, "idle");
  assert.equal(hub.tables.session.get("remote").state, "working");
  assert.equal(hub.tables.session.get("paused").state, "held");
  assert.equal(hub.tables.session.get("current").state, "starting");
  assert.equal(hub.tables.session.get("current").shift, 2);
  assert.equal(hub.tables.session.get("helper-current").state, "starting");
  assert.equal(hub.tables.session.get("helper-current").shift, 2);
  assert.equal(jobs.filter(job => job.kind === "session.launch").length, 2);
  assert.equal(hub.tables.trouble.count("class='crash' AND code='ended' AND tries=1"), 2);
});

test("S31 recovery after a lost shift rechecks the current halt before retrying", t => {
  const hub = kernel(t);
  person(hub, "stopped", { harness: "play", origin: "hub", state: "lost", shift: 1 });
  t.mock.method(hub.modules.human, "halted", () => ["*"]);
  hub.modules.session.recover(hub, "stopped");
  assert.equal(hub.store.value("SELECT count(*) FROM shift"), 0);
  assert.equal(hub.tables.session.get("stopped").state, "lost");
});

test("S30 applying a report cannot overwrite the close ordered by its own ceiling check", async t => {
  const { hub, shifts, jobs } = runner(t, ":memory:", []);
  const s = person(hub, "ceiling", { harness: "play", origin: "hub", state: "working", shift: 1 });
  const ref = { session: s.name, n: 1 }, folder = shifts.folder(ref);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "out"), '{"id":3,"result":{"stopReason":"end_turn"}}\n');
  hub.store.run(`INSERT INTO shift(session,n,kind,state,request,harness,writer,pid,wire,outbox,began,opened)
    VALUES(?,1,'program','running','{}','play','w',99999,?,'[]',1,1)`, s.name, JSON.stringify({ v:1, phase:"prompt", id:3 }));
  shifts.take = () => {
    const row = shifts.get(ref);
    row.state = "closing"; row.why = "ceiling";
    shifts.order("close", row);
    shifts.save(row);
  };
  assert.ok(shifts.drain(ref));
  const row = shifts.get(ref);
  assert.equal(jobs.at(-1).kind, "session.close");
  assert.deepEqual([row.state, row.why, row.seq], ["closing", "ceiling", 1]);
});

test("P2 a resting shift must reacquire its own seat before accepting another letter", t => {
  const { hub, shifts, jobs } = runner(t, ":memory:", []);
  const s = person(hub, "resting", { harness: "play", origin: "hub", shift: 1 });
  const ref = { session: s.name, n: 1 };
  const wire = { v: 1, id: 2, phase: "ready", talk: "same" };
  hub.store.run(`INSERT INTO shift(session,n,kind,state,harness,writer,lease,wire,outbox,began,opened)
    VALUES(?,1,'program','running','play','owner','seat',?,'[]',1,1)`, s.name, JSON.stringify(wire));
  t.mock.method(hub.tables.lease, "get", id => id === "seat" && { id, session: s.name, state: "held", why: "rest" });
  let available = false;
  const waking = t.mock.method(hub.modules.resource, "wake", (_, id) => id === "seat" && available);
  assert.equal(shifts.say(s.name, "[#2] next", [2]), false);
  assert.deepEqual(shifts.get(ref).wire, wire);
  assert.equal(jobs.length, 0);
  available = true;
  assert.equal(shifts.say(s.name, "[#2] next", [2]), true);
  assert.equal(waking.mock.callCount(), 2);
  assert.equal(jobs[0].kind, "session.flush");
});

test("S3 S43 resuming a restored shift whose live directory does not exist closes cleanly without ENOENT", async t => {
  const { hub, shifts } = runner(t, ":memory:", []);
  const s = person(hub, "restored", { harness: "play", origin: "hub", state: "working", shift: 1 });
  const ref = { session: s.name, n: 1 };
  hub.store.run(`INSERT INTO shift(session,n,kind,state,request,harness,writer,pid,born,boot,"group",wire,outbox,began,opened)
    VALUES(?,1,'program','running','{}','play','w-restored',99999,1,'00000000-0000-0000-0000-000000000001',99999,?,'[]',1,1)`, s.name, JSON.stringify({ v: 1, phase: "ready" }));
  assert.equal(await shifts.resume(ref), true);
  const row = shifts.get(ref);
  assert.equal(row.state, "closed");
  assert.ok(row.ended != null);
  assert.ok(row.released != null);
});

test("Day-2: closing a shift without output after a non-final report finalizes reportedFinal so shift n+1 has no report gap", async t => {
  const { receive } = await import("../modules/session/report.mjs");
  const { hub, shifts } = runner(t, ":memory:", []);
  const s = person(hub, "partial", { harness: "play", origin: "hub", state: "working", shift: 1, reported: [1, 2], reportedFinal: 0 });
  const ref = { session: s.name, n: 1 };
  hub.store.run(`INSERT INTO shift(session,n,kind,state,request,harness,writer,pid,born,boot,"group",wire,outbox,began,opened)
    VALUES(?,1,'program','running','{}','play','w-partial',99998,1,'00000000-0000-0000-0000-000000000001',99998,?,'[]',1,1)`, s.name, JSON.stringify({ v: 1, phase: "ready" }));
  assert.equal(await shifts.resume(ref), true);
  const updated = hub.tables.session.get(s.name);
  assert.deepEqual(updated.reported, [1, 2]);
  assert.equal(updated.reportedFinal, 1);
  // Shift 2's first report [2, 1] is now accepted cleanly instead of returning a gap.
  const cursor = { ...updated, shift: 2, lease: "L2", slot: "work", task: "T1", epoch: [1, 1] };
  const got = receive(cursor, { v: 1, session: s.name, lease: "L2", slot: "work", task: "T1", epoch: [1, 1], shift: 2, lo: 1, n: 1, final: false }, "here", () => {});
  assert.deepEqual(got.ack, [2, 1]);
});

test("S31 (#36908) hub.start() restore closes stopped working/blocked shifts cleanly under frame needs scope and recovers active work", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  const now = hub.now();
  hub.tables.zone.add({ id: "core", title: "Core", opened: now });
  const tActive = hub.modules.task.add(hub, { id: "core-active", title: "Active work", zone: "core", owner: "w-active", state: "doing" }, "user");
  const tBlocked = hub.modules.task.add(hub, { id: "core-blocked", title: "Blocked work", zone: "core", owner: "w-blocked", state: "doing" }, "user");
  person(hub, "w-active", { harness: "play", origin: "hub", machine: "here", state: "working", task: tActive.id, shift: 1, told: "continue active" });
  person(hub, "w-notask", { harness: "play", origin: "hub", machine: "here", state: "working", task: null, shift: 1, told: "standalone" });
  person(hub, "w-blocked", { harness: "play", origin: "hub", machine: "here", state: "blocked", ask: "1:1", task: tBlocked.id, shift: 1, told: "blocked work" });
  hub.tables.lease.add({
    id: "here:1", node: "here", what: "agent", request: { byHand: true }, digest: "d1", takes: {},
    person: "user", zone: "core", session: "w-active", epoch: [1, 1], state: "held", ahead: now, asked: now, began: now
  });
  for (const [name, lease, req] of [
    ["w-active", "here:1", JSON.stringify({ key: "k1", byHand: true })],
    ["w-notask", null, JSON.stringify({ key: "k2" })],
    ["w-blocked", null, JSON.stringify({ key: "k3" })]
  ]) {
    hub.store.run(`INSERT INTO shift(session,n,kind,state,request,harness,writer,lease,pid,born,boot,"group",wire,outbox,began,opened)
      VALUES(?,1,'program','running',?,'play',?,?,99997,1,'00000000-0000-0000-0000-000000000001',99997,?,'[]',?,?)`,
      name, req, "w-" + name, lease, JSON.stringify({ v: 1, phase: "ready" }), now, now);
  }
  const retryTimers = new Map();
  const origLater = hub.later.bind(hub);
  hub.later = (key, ms, fn) => {
    if (key.startsWith("retry/") && fn) { retryTimers.set(key, fn); return; }
    return origLater(key, ms, fn);
  };
  hub.work.kick = () => {};

  // Real hub.start() runs session.start() inside core/frame.mjs needs-scoped AsyncLocalStorage.
  await hub.start();

  assert.equal(hub.events.count("kind='hub.fault'"), 0, "restore must not throw session must declare needs: repo");
  for (const name of ["w-active", "w-notask", "w-blocked"]) {
    const row = hub.store.get("SELECT state, ended, released, why FROM shift WHERE session=? AND n=1", name);
    assert.equal(row.state, "closed", name + " shift closed");
    assert.ok(row.ended != null && row.released != null, name + " shift ended and released");
    assert.equal(row.why, "program ended");
  }
  assert.equal(hub.tables.lease.get("here:1").state, "ended", "previous shift lease released");
  // Trouble owns session.lost immediate 0s retry — no parallel retryLost timer; shift 2 opens with byHand preserved.
  assert.equal(retryTimers.size, 0, "no parallel retryLost timer loop");
  assert.equal(hub.tables.session.get("w-notask").state, "idle");
  assert.equal(hub.tables.session.get("w-blocked").ask, null);
  assert.equal(hub.tables.session.get("w-active").shift, 2);
  assert.equal(hub.tables.session.get("w-active").state, "starting");
  assert.equal(hub.tables.session.get("w-blocked").shift, 2);
  assert.equal(hub.tables.session.get("w-blocked").state, "starting");
  const shift2Req = JSON.parse(hub.store.value("SELECT request FROM shift WHERE session='w-active' AND n=2"));
  assert.equal(shift2Req.byHand, true);
});
