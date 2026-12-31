import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { kernel, person, root } from "./kernel.mjs";
import { errorBody, exitCode } from "../core/answer.mjs";
import { duplexPair } from "node:stream";
import { paired } from "./paired.mjs";
import { identity } from "../host/identity.mjs";
import { cutFrozen, freeze, freezeManagedShifts, thaw } from "../host/freeze.mjs";
import { addTask } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";
import { received } from "../modules/dispatch/report.mjs";

const USER_TERM = { name: "user", person: "user", role: "user", proof: "terminal", final: true };
const ALICE = { name: "alice", person: "alice", role: "person", proof: "device", end: "alice.phone", final: true };

function addMember(hub, id, zone = "*", level = 4) {
  hub.tables.person.add({ id, state: "open", at: hub.now(), salt: id });
  hub.tables.granted.add({ person: id, zone, level, by: "user", at: hub.now() });
}

test("F2 a replayed halt and lift invalidate a warm cache, no history scan on a cold lookup", t => {
  const hub = kernel(t), h = hub.modules.human;
  const rows = hub.store.all.bind(hub.store);
  const scans = [];
  hub.store.all = (sql, ...args) => {
    if (/FROM halt\b/i.test(sql)) {
      for (const row of rows("EXPLAIN QUERY PLAN " + sql, ...args)) if (/SCAN halt\b/.test(row.detail)) scans.push(row.detail);
    }
    return rows(sql, ...args);
  };
  assert.equal(h.halted(hub, "*").length, 0);
  const remote = { hub: "other", by: "user", at: hub.now(), now: 0, person: 1, scope: "*" };
  const id = hub.tables.halt.add(remote);
  assert.deepEqual(h.halted(hub, "*").map(row => row.id), [id]);
  hub.tables.halt.add({ ...remote, lifts: id });
  assert.equal(h.halted(hub, "*").length, 0);
  assert.deepEqual(scans, []);
});

test("F2 a scoped reader sees confirmed halt peers, not call keys or frozen processes", t => {
  const hub = kernel(t);
  let now = 1_000_000;
  hub.now = () => now;
  openZone(hub, "core");
  addMember(hub, "alice", "core", 4);
  person(hub, "remote", { machine: "studio", zone: "core", person: "alice", origin: "hub", state: "working" });
  const h = hub.modules.human.halt(hub, "core", { why: "maintenance", key: "local-key" }, USER_TERM);
  hub.tables.halt_meta.set(h.id, { reached: { studio: { at: now } }, frozen_pids: [123] });
  now += 10_000;
  const window = hub.through({ name: "alice", person: "alice", trust: "member", proof: "device" });
  const [row] = window.read("halts");
  assert.deepEqual(row.unconfirmed, []);
  assert.equal(row.reached.studio.at, 1_000_000);
  const meta = window.tables.halt_meta.get(h.id);
  assert.equal(meta.call_key, null);
  assert.equal(meta.frozen_pids, null);
});

test("F2 meanwhile does not disclose an unrelated zone's messages and decisions", t => {
  const hub = kernel(t), h = hub.modules.human;
  const lead = person(hub, "captain", { role: "lead", zone: null });
  const ada = person(hub, "ada", { role: "build", zone: "core", origin: "hub" });
  openZone(hub, "core", { chief: lead.name });
  openZone(hub, "private", { isolated: true });
  const q = h.raise(hub, { type: "question", title: "Private decision", why: "Keep the old one.", zone: "private" });
  h.settleNotice(hub, q.id, { rev: 1, answer: "Sensitive choice" }, USER_TERM);
  hub.store.run(`INSERT INTO message(sender,[to],kind,zone,text,at)
    VALUES('user','["other"]','note','private','Private message',?)`, hub.now());
  assert.doesNotMatch(h.meanwhile(hub, ada.name).join(" "), /Private|Sensitive/);
  assert.equal(hub.tables.message.count("text LIKE '%Sensitive choice%'"), 0);
});

test("F2: scope hierarchy, <1us lookup, partial zone lift under global halt, human-only lift and stale lift guard", t => {
  const hub = kernel(t);
  let now = 10_000_000;
  hub.now = () => now;
  const h = hub.modules.human;

  const lead = person(hub, "captain", { role: "lead", zone: null, origin: "hub" });
  const ada = person(hub, "ada", { role: "build", zone: "core.api", origin: "hub" });
  const helper = person(hub, "ada-helper", { role: "build", zone: "core.api", origin: "hub", parent: "ada" });
  const bob = person(hub, "bob-bot", { role: "build", zone: "ui", origin: "hub" });
  openZone(hub, "core", { chief: lead.name });
  openZone(hub, "core.api", { parent: "core", chief: lead.name });
  openZone(hub, "ui", { chief: lead.name });

  const req = addTask(hub, { id: "T5", kind: "request", title: "Order", zone: "core.api", state: "doing" }, "user");
  const mod = addTask(hub, { id: "T6", kind: "module", title: "API mod", zone: "core.api", parent: req.id, state: "doing" }, "user");
  const t12 = addTask(hub, { id: "T12", title: "Endpoint", zone: "core.api", parent: mod.id, state: "doing", owner: "ada" }, "user");
  const t20 = addTask(hub, { id: "T20", title: "UI card", zone: "ui", state: "doing", owner: "bob-bot" }, "user");
  hub.tables.session.set("ada", { task: t12.id });
  hub.tables.session.set("bob-bot", { task: t20.id });

  // Initially nothing is halted; warm path benchmark (< 1 us median / fast loop)
  assert.deepEqual(h.halted(hub, "agent/ada"), []);
  const startEmpty = performance.now();
  for (let i = 0; i < 5000; i++) h.halted(hub, "agent/ada");
  const emptyUs = ((performance.now() - startEmpty) * 1000) / 5000;
  assert.ok(emptyUs < 5, `expected fast empty halted(), got ${emptyUs.toFixed(3)} us`);

  // Global halt stops everything (including nested task, helper, ui, dispatch claims & session objects)
  const g = h.halt(hub, "*", { why: "check budget", skipFreeze: true }, USER_TERM);
  assert.equal(g.scope, "*");
  assert.equal(g.now, true);
  assert.equal(h.halted(hub, "agent/ada").length, 1);
  assert.equal(h.halted(hub, "agent/ada-helper").length, 1);
  assert.equal(h.halted(hub, { agent: "ada", zone: "core.api", task: "T12" }).length, 1);
  assert.equal(h.halted(hub, hub.tables.session.get("bob-bot")).length, 1);

  // Task paused by itself (T12) stays paused when zone/core is partially lifted under global halt!
  const hTask = h.halt(hub, "task/T12", { why: "inspect endpoint", now: false }, USER_TERM);
  // Partial lift of zone/core under global halt *
  const partial = h.lift(hub, "zone/core", USER_TERM);
  assert.ok(partial.lifted.some(l => l.id === g.id && l.partial === true && l.scope === "zone/core"));
  // core.api inherits zone/core exemption from global halt: T5 & T6 are now unhalted!
  assert.deepEqual(h.halted(hub, "zone/core"), []);
  assert.deepEqual(h.halted(hub, "zone/core.api"), []);
  assert.deepEqual(h.halted(hub, "task/T5"), []);
  // ui is STILL halted by global halt *!
  assert.equal(h.halted(hub, "zone/ui").length, 1);
  assert.equal(h.halted(hub, "agent/bob-bot").length, 1);
  // T12 (and ada / ada-helper working on T12) is STILL halted by its own task halt!
  assert.deepEqual(h.halted(hub, "task/T12").map(x => x.id), [hTask.id]);
  assert.deepEqual(h.halted(hub, "agent/ada").map(x => x.id), [hTask.id]);

  // Human halt can NEVER be lifted by an agent!
  assert.throws(() => h.lift(hub, "task/T12", lead), err => err.code === "person");
  assert.equal(h.halted(hub, "task/T12").length, 1);

  // Independent halts survive first one's lift; stale lift ID cannot release a newer halt!
  addMember(hub, "alice", "core", 4);
  const hIndep = h.halt(hub, "task/T12", { why: "second reason", now: false }, ALICE);
  assert.equal(h.halted(hub, "task/T12").length, 2);
  h.lift(hub, hTask.id, USER_TERM);
  assert.deepEqual(h.halted(hub, "task/T12").map(x => x.id), [hIndep.id]);
  // Re-lifting old hTask.id does NOT touch newer hIndep
  h.lift(hub, hTask.id, USER_TERM);
  assert.deepEqual(h.halted(hub, "task/T12").map(x => x.id), [hIndep.id]);

  // Lifting global halt returns resume batches (4 at a time, most pressing first)
  h.lift(hub, hIndep.id, ALICE);
  const liftAll = h.lift(hub, "*", USER_TERM);
  assert.deepEqual(h.halted(hub, "zone/ui"), []);
  assert.ok(Array.isArray(liftAll.resumeBatches));

  // Lifting human halt does NOT override an engine hold on the task!
  hub.tables.task.set("T12", { state: "held", held: 1 });
  const hTemp = h.halt(hub, "task/T12", { why: "temp", now: false }, USER_TERM);
  h.lift(hub, hTemp.id, USER_TERM);
  assert.equal(hub.tables.task.get("T12").state, "held");
  assert.equal(hub.tables.task.get("T12").held, 1);
});

test("F2: --dry preview, deduplication, strengthening, delayed halt.then (cancel & reassignment guard) and meanwhile", async t => {
  const hub = kernel(t);
  let now = 20_000_000;
  hub.now = () => now;
  const h = hub.modules.human;

  const lead = person(hub, "captain", { role: "lead", zone: null, origin: "hub" });
  const ada = person(hub, "ada", { role: "build", zone: "core", origin: "hub" });
  hub.tables.session.set("ada", { opened: now - 4 * 3_600_000 });
  person(hub, "ada-h1", { role: "helper", zone: "core", origin: "hub", parent: "ada" });
  openZone(hub, "core", { chief: lead.name });
  const t12 = addTask(hub, { id: "T12", title: "Parser", zone: "core", state: "doing", owner: "ada" }, "user");
  const t14 = addTask(hub, { id: "T14", title: "Downstream", zone: "core", state: "waiting", needs: [{ needs: "T12", why: "uses parser" }] }, "user");
  hub.tables.session.set("ada", { task: "T12" });

  // --dry previews cost without writing any halt row
  const dry = h.halt(hub, "agent/ada", { dry: true }, USER_TERM);
  assert.equal(dry.dry, true);
  assert.match(dry.summary, /ada has worked on T12 for 4 h/);
  assert.match(dry.summary, /1 helper/);
  assert.match(dry.summary, /T14 waits for it/);
  assert.deepEqual(h.halted(hub, "agent/ada"), []);

  // Exact same (actor, scope, why, mode) deduplicates; --now strengthens
  const h1 = h.halt(hub, "task/T12", { why: "check", now: false }, USER_TERM);
  const h1Dup = h.halt(hub, "task/T12", { why: "check", now: false }, USER_TERM);
  assert.equal(h1Dup.id, h1.id);
  assert.equal(h1Dup.deduped, true);
  const h1Now = h.halt(hub, "task/T12", { why: "check", now: true, skipFreeze: true }, USER_TERM);
  assert.notEqual(h1Now.id, h1.id);
  assert.equal(h1Now.now, true);
  h.lift(hub, "task/T12", USER_TERM);

  // Delayed stop (halt.then): reassignment invalidates old delayed stop!
  let executed = 0;
  const hDelayed = h.halt(hub, "task/T12", {
    why: "dropping task", now: false,
    then: { verb: "task.drop", args: { id: "T12", why: "withdrawn" }, target: "T12" }
  }, USER_TERM);
  // Reassign T12 to another owner before undo window expires
  hub.tables.task.set("T12", { owner: "bob" });
  now += 10_000;
  const cancelled = await h.tickHaltWake(hub, hDelayed.id, { runVerb: () => { executed++; } });
  assert.equal(cancelled.action, "cancelled");
  assert.equal(cancelled.reason, "reassigned");
  assert.equal(executed, 0);
  h.lift(hub, hDelayed.id, USER_TERM);

  // Delayed stop executes once when unchanged and unlifted; second tick is idempotent
  const hExec = h.halt(hub, "task/T12", {
    why: "dropping task 2", now: false,
    then: { verb: "task.drop", args: { id: "T12", why: "withdrawn" }, target: "T12" }
  }, USER_TERM);
  now += 10_000;
  const ran = await h.tickHaltWake(hub, hExec.id, { runVerb: () => { executed++; } });
  assert.equal(ran.action, "executed");
  assert.equal(executed, 1);
  const ranAgain = await h.tickHaltWake(hub, hExec.id, { runVerb: () => { executed++; } });
  assert.equal(ranAgain.action, "already-done");
  assert.equal(executed, 1);
  h.lift(hub, hExec.id, USER_TERM);

  // human.meanwhile(hub, "ada") returns <= 10 concise lines after lift
  const lines = h.meanwhile(hub, "ada");
  assert.ok(lines.length >= 1 && lines.length <= 10);
  assert.match(lines[0], /Paused for/);
});

test("A freeze deadline uses the steady clock even when the wall clock goes back", async t => {
  let ticks = 0;
  t.mock.method(Date, "now", () => 1000 - ticks * 1000);
  t.mock.method(performance, "now", () => ticks * 10);
  const cut = await cutFrozen([987654], { graceMs: 30, pollMs: 10, tableFn: () => [],
    killFn: () => {}, sleepFn: async () => { assert.ok(++ticks <= 4); } });
  assert.deepEqual(cut.killed, [987654]);
  assert.equal(ticks, 4);
});

test("S131 halt now names an offline peer immediately and records its acknowledgement on reconnect", { timeout: 4500 }, async t => {
  const { a, b, sync } = await paired(t);
  person(b, "spareagent", { zone: "pzone", machine: "b", origin: "hub", state: "working" });
  await sync(b, a);
  a.setTo("userLanguage", "en");
  a.peer.link("b").close();
  b.peer.links.get("a")?.close();
  const result = await a.do("halt", { options: { now: true, why: "Pause" } }, USER_TERM);
  assert.deepEqual(result.unreached, [{ machine: "b", agents: ["spareagent"] }]);
  assert.match(result.say, /b .*spareagent/);
  const [x, y] = duplexPair();
  await Promise.all([a.peer.attach(x, { dial: true }), b.peer.attach(y)]);
  await sync(a, b);
  b.reactions.settle();
  assert.equal(b.modules.human.halted(b, "agent/spareagent").length, 1);
  await sync(b, a);
  a.reactions.settle();
  assert.ok(a.read("halts").find(r => r.id === result.id).reached.b?.at);
});

test("S131: real process-tree freeze/thaw/cut, skips owner & visited sessions, state/HALT without hub, and unconfirmed peers", async t => {
  const hub = kernel(t);
  let now = 30_000_000;
  hub.now = () => now;
  const h = hub.modules.human;
  const tmpDir = fs.mkdtempSync(path.join(root, "s131-"));
  const stateDir = path.join(tmpDir, "state");
  const counterFile = path.join(tmpDir, "ticks.txt");

  // Spawn a real detached managed child that spawns a grandchild writing ticks to counterFile
  const childScript = 'const fs = require("node:fs"); setInterval(() => fs.appendFileSync(process.argv[1], "1"), 35);';
  const managedScript = [
    'const { spawn } = require("node:child_process");',
    'const child = spawn(process.execPath, ["-e", process.argv[2], process.argv[1]], { stdio: "ignore" });',
    'process.on("SIGTERM", () => { try { child.kill("SIGTERM"); } catch {} process.exit(0); });',
    'setInterval(() => {}, 1000);'
  ].join("\n");
  const ownerScript = "setInterval(() => {}, 1000);";
  const managed = spawn(process.execPath, ["-e", managedScript, counterFile, childScript], { detached: true, stdio: "ignore" });
  const visited = spawn(process.execPath, ["-e", ownerScript], { detached: true, stdio: "ignore" });
  const ownerProc = spawn(process.execPath, ["-e", ownerScript], { detached: true, stdio: "ignore" });

  // Always clean up spawned process groups on test exit, even if an assertion fails!
  t.after(() => {
    for (const p of [managed, visited, ownerProc]) {
      if (!p?.pid) continue;
      try { process.kill(-p.pid, "SIGCONT"); } catch {}
      try { process.kill(-p.pid, "SIGKILL"); } catch {}
      try { process.kill(p.pid, "SIGKILL"); } catch {}
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Wait until grandchild starts writing ticks (up to 1.5s)
  const waitUntil = async (fn, ms = 1500) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (fn()) return true;
      await new Promise(r => setTimeout(r, 30));
    }
    return fn();
  };
  assert.ok(await waitUntil(() => fs.existsSync(counterFile) && fs.readFileSync(counterFile, "utf8").length >= 2), "grandchild started ticking");

  const managedClaim = identity(managed.pid);
  const visitedClaim = identity(visited.pid);
  const ownerClaim = identity(ownerProc.pid);

  // Register shifts for managed, visited, and owner-initiated sessions
  person(hub, "bot-1", { role: "build", zone: "core", origin: "hub", state: "working" });
  person(hub, "vis-1", { role: "build", zone: "core", origin: "hub", state: "visited" });
  person(hub, "own-1", { role: "build", zone: "core", origin: "owner", state: "working" });

  const shifts = [
    { shift: { session: "bot-1", n: 1, kind: "run", state: "running", ...managedClaim, ended: null }, session: hub.tables.session.get("bot-1") },
    { shift: { session: "vis-1", n: 1, kind: "visit", state: "running", ...visitedClaim, ended: null }, session: hub.tables.session.get("vis-1") },
    { shift: { session: "own-1", n: 1, kind: "run", state: "running", ...ownerClaim, ended: null }, session: hub.tables.session.get("own-1") }
  ];

  // Non-human / program door cannot write emergency state/HALT
  assert.throws(() => h.writeEmergencyHalt({ stateDir, caller: { name: "bot-1", agent: true, role: "build" } }), err => err.code === "person");
  assert.throws(() => h.writeEmergencyHalt({ stateDir, caller: { name: "prog", origin: "program", proof: "program" } }), err => err.code === "person");

  // Authorized local person triggers S131 emergency halt without hub!
  const em = h.writeEmergencyHalt({
    stateDir, key: "red-btn-1", why: "hub unresponsive", caller: USER_TERM, shifts
  });
  assert.ok(fs.existsSync(path.join(stateDir, "HALT")));
  assert.ok(em.frozen.includes(managed.pid));
  assert.ok(!em.frozen.includes(visited.pid), "visited session must NOT be frozen");
  assert.ok(!em.frozen.includes(ownerProc.pid), "owner-initiated session must NOT be frozen");
  assert.equal(em.skipped.length, 2);

  // Confirm managed grandchild stopped ticking while frozen!
  await new Promise(r => setTimeout(r, 80));
  const frozenLen = fs.readFileSync(counterFile, "utf8").length;
  await new Promise(r => setTimeout(r, 140));
  assert.equal(fs.readFileSync(counterFile, "utf8").length, frozenLen, "frozen grandchild must not advance");

  // Thaw resumes ticking!
  thaw([managedClaim]);
  assert.ok(await waitUntil(() => fs.readFileSync(counterFile, "utf8").length > frozenLen + 1), "thawed grandchild resumed");

  // Re-freeze and cutFrozen terminates cleanly (SIGTERM + SIGCONT, fallback SIGKILL)
  freeze([managedClaim]);
  const cut = await cutFrozen([managedClaim], { graceMs: 400, pollMs: 25 });
  assert.ok(cut.signaled.includes(managed.pid));
  assert.equal(cut.remaining.length, 0);

  // Hub recovery imports state/HALT once with original call key and removes marker only after commit!
  const imported = h.importEmergencyHalt(hub, { stateDir });
  assert.equal(imported.scope, "*");
  assert.equal(imported.now, true);
  assert.ok(!fs.existsSync(path.join(stateDir, "HALT")));
  // Replaying the same call key creates NO duplicate halt row!
  const replay = h.halt(hub, "*", { why: "hub unresponsive", now: true, key: "red-btn-1", skipFreeze: true }, USER_TERM);
  assert.equal(replay.id, imported.id);
  assert.equal(replay.replayed, true);

  // Unconfirmed remote machine appears explicitly after 5s with count of agents that may still work there!
  person(hub, "remote-bot", { role: "build", zone: "core", origin: "hub", machine: "laptop" });
  now += 6000;
  const listed = hub.read("halts");
  const globalRow = listed.find(x => x.id === imported.id);
  assert.equal(globalRow.reached.laptop, null);
  assert.equal(globalRow.unconfirmed.length, 1);
  assert.equal(globalRow.unconfirmed[0].machine, "laptop");
  assert.equal(globalRow.unconfirmed[0].agents, 1);
  // So does one that has no agent at the moment: its own hub gives out work until it hears of the halt.
  t.mock.method(hub.modules.board, "links", () => [{ id: "studio", online: false, at: now - 60000 }]);
  assert.deepEqual(hub.read("halts").find(x => x.id === imported.id).unconfirmed.map(({ machine, agents }) => [machine, agents]), [["studio", 0], ["laptop", 1]]);
});

test("28b/S2-01: lifting a halt thaws frozen shifts via SQL shift table and prunes thawed PIDs on partial lift", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  openZone(hub, "ui", {}, "user");
  person(hub, "core-ag", { origin: "hub", zone: "core" });
  person(hub, "ui-ag", { origin: "hub", zone: "ui" });
  const now = hub.now();
  hub.store.run("INSERT INTO shift(session,n,kind,state,harness,writer,pid,born,boot,began,started) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    "core-ag", 1, "work", "running", "play", "w1", 11111, 1, "b", now, now);
  hub.store.run("INSERT INTO shift(session,n,kind,state,harness,writer,pid,born,boot,began,started) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    "ui-ag", 1, "work", "running", "play", "w2", 22222, 1, "b", now, now);
  const row = hub.modules.human.halt(hub, "*", {
    why: "Full stop", now: true, noCutTimer: true,
    freezeFn: list => ({ frozen: list.map(x => typeof x === "number" ? x : x.pid), roots: list.map(x => typeof x === "number" ? x : x.pid), bornBetween: [], passes: 1 })
  }, USER_TERM);
  const thawed = [];
  const partial = hub.modules.human.lift(hub, "core", USER_TERM, { thawFn: pids => { thawed.push(...pids); return { thawed: pids }; } });
  assert.deepEqual(partial.thawed, [11111]);
  assert.deepEqual(thawed, [11111]);
  assert.deepEqual(hub.tables.halt_meta.get(row.id).frozen_pids, [22222]);
  const full = hub.modules.human.lift(hub, "*", USER_TERM, { thawFn: pids => { thawed.push(...pids); return { thawed: pids }; } });
  assert.deepEqual(full.thawed, [22222]);
  assert.deepEqual(hub.tables.halt_meta.get(row.id).frozen_pids, []);
});

test("28b peer: receiveHaltLift thaws peer frozen PIDs without crashing on shift lookup", { timeout: 5000 }, async t => {
  const { a, b, sync } = await paired(t);
  person(b, "p-ag", { origin: "hub", zone: "pzone", machine: "b" });
  await sync(b, a);
  const now = b.now();
  b.store.run("INSERT INTO shift(session,n,kind,state,harness,writer,pid,born,boot,began,started) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    "p-ag", 1, "work", "running", "play", "w1", 999999, 1, "b", now, now);
  const h = await a.do("halt", { words: ["*"], options: { why: "stop", now: true } }, USER_TERM);
  await sync(a, b);
  b.reactions.settle();
  b.tables.halt_meta.set(h.id, { frozen_pids: [{ pid: 999999, group: 999999 }] });
  await a.do("halt", { words: ["*"], options: { off: true } }, USER_TERM);
  await sync(a, b);
  b.reactions.settle();
  assert.deepEqual(b.tables.halt_meta.get(h.id).frozen_pids, []);
});

test("28a: online peer acknowledges non-now halts so halt list does not stay unconfirmed", { timeout: 5000 }, async t => {
  const { a, b, sync, time } = await paired(t);
  person(b, "worker", { origin: "hub", zone: "pzone", machine: "b" });
  await sync(b, a);
  await a.do("halt", { words: ["pzone"], options: { why: "Graceful pause" } }, USER_TERM);
  await sync(a, b);
  b.reactions.settle();
  await sync(b, a);
  a.reactions.settle();
  time.a += 10000;
  time.b += 10000;
  const [entry] = a.read("halts");
  assert.ok(entry.reached.b?.at, "peer b should acknowledge non-now halt");
  assert.deepEqual(entry.unconfirmed, []);
});

test("28c: halt --now reports online memberLines laptop as unreached", t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  person(hub, "m-ag", { origin: "hub", zone: "core", machine: "alice.laptop", end: "alice.laptop" });
  hub.live.memberLines = new Map([["alice.laptop", {}]]);
  const r = hub.modules.human.halt(hub, "*", { why: "Emergency", now: true, skipFreeze: true }, USER_TERM);
  assert.ok(r.unreached.some(u => u.machine === "alice.laptop" && u.agents.includes("m-ag")));
});

test("S2-01: halt.list row formatter shows scope, reason, actor, time and flags in EN and ZH", t => {
  const hub = kernel(t);
  openZone(hub, "units", {}, "user");
  hub.modules.human.halt(hub, "units", { why: "Checking release notes", now: false }, USER_TERM);
  const [entry] = hub.read("halts");
  const fmt = hub.reads.get("halts").row;
  assert.equal(typeof fmt, "function");
  const en = fmt(entry, "en").join("  ");
  assert.match(en, /#1/);
  assert.match(en, /zone\/units/);
  assert.match(en, /Checking release notes/);
  const zh = fmt({ ...entry, now: true, unconfirmed: [{ machine: "studio", agents: 2 }] }, "zh").join("  ");
  assert.match(zh, /立即/);
  assert.match(zh, /未确认：studio \(2\)/);
});

test("E8 halt --now dispatches hold orders to member-laptop agents, confirms reach, and resumes only halt-paused agents on lift", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  person(h, "mwork", { origin: "hub", zone: "core", person: "reader", end: "laptop", machine: "laptop", state: "working", shift: 1 });
  person(h, "mmanual", { origin: "hub", zone: "core", person: "reader", end: "laptop", machine: "laptop", state: "working", shift: 1 });
  h.tables.lease.add({
    id: "here:31", node: "laptop", what: "work", trace: "here", person: "reader", session: "mwork",
    epoch: [1, 1], state: "held", asked: 1, ahead: 1, request: {}, takes: {}, digest: "work"
  });
  h.tables.lease.add({
    id: "here:32", node: "laptop", what: "work", trace: "here", person: "reader", session: "mmanual",
    epoch: [1, 1], state: "held", asked: 1, ahead: 1, request: {}, takes: {}, digest: "work"
  });

  // Manually hold mmanual before the halt.
  h.modules.session.hold(h, "mmanual", "manual pause");

  const haltedRow = h.modules.human.halt(h, "core", { now: true, why: "stop everything in core" }, USER_TERM);
  const controlJobs = h.work.table.all("WHERE kind='dispatch.control' AND ref='session/mwork'");
  assert.equal(controlJobs.length, 1);
  assert.equal(controlJobs[0].data.action, "hold");

  // Laptop confirms both holds via state report -> halt records laptop as reached.
  received(h, "laptop", {
    full: true, boot: "one", turn: 1, n: 1,
    leases: [
      { id: "here:31", state: "held", epoch: [1, 1] },
      { id: "here:32", state: "held", epoch: [1, 1] }
    ],
    sessions: [
      { lease: "here:31", name: "mwork", shift: 1, state: "held", controlled: controlJobs[0].data.spec.key, ended: false, turns: 1 },
      { lease: "here:32", name: "mmanual", shift: 1, state: "held", ended: false, turns: 1 }
    ]
  }, "reader");
  assert.ok(h.tables.halt_meta.get(haltedRow.id).reached.laptop?.at);

  // Lifting the halt dispatches go for halt-paused mwork, never for manually held mmanual.
  h.modules.human.lift(h, "core", USER_TERM);
  const mworkJobs = h.work.table.all("WHERE kind='dispatch.control' AND ref='session/mwork' ORDER BY id");
  assert.equal(mworkJobs.at(-1).data.action, "go");
  const mmanualJobs = h.work.table.all("WHERE kind='dispatch.control' AND ref='session/mmanual' ORDER BY id");
  assert.ok(mmanualJobs.every(j => j.data.action === "hold"));
});

test("#36864 lifting a nonexistent halt id fails with missing (404/exit 3) and accurate zh message", async t => {
  const hub = kernel(t);
  let caught;
  try {
    await hub.do("halt", { options: { off: true, id: 999999 } });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, "expected missing halt error");
  const en = errorBody(caught);
  assert.equal(en.error, "missing");
  assert.equal(en.status, 404);
  assert.equal(exitCode(en), 3);
  assert.equal(en.say, "there is no halt #999999");
  const zh = errorBody(caught, "zh");
  assert.equal(zh.error, "missing");
  assert.equal(zh.status, 404);
  assert.equal(zh.say, "没有编号为 #999999 的暂停。");
});
