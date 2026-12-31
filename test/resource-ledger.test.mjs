import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, person } from "./kernel.mjs";
import { Ledger } from "../core/ledger.mjs";
import { through } from "../core/window.mjs";
import { atomic } from "../core/access.mjs";
import { changed, report, reserve, rest, release } from "../modules/resource.mjs";
import { demoLook, machine } from "../modules/machine.mjs";
import { activate, withSlice, receive, remote } from "../modules/dispatch/wire.mjs";
import { move, resume } from "../modules/dispatch/care.mjs";
import { settle } from "../modules/dispatch/purse.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";

const look = { cores: 10, cpu: 0, memory: 32, free: 26, disk: 100, totalDisk: 160 };

function makeHub(t, id, { ledger = false } = {}) {
  const hub = kernel(t);
  if (ledger) hub.ledger = new Ledger(hub, id, { alone: true });
  return hub;
}

function seedMember(hub, id, zoneId, level) {
  hub.tx(() => {
    hub.tables.person.add({ id, title: id, at: hub.now(), salt: "s-" + id });
    if (zoneId) hub.tables.granted.add({ person: id, zone: zoneId, level, by: "user", at: hub.now() });
  });
}

test("M4 the task home validates identity without requiring a task replica on the worker", async t => {
  const h = kernel(t), w = makeHub(t, "worker", { ledger: true });
  await report(w, look);
  openZone(h, "core", {});
  const { id: task } = addTask(h, { title: "Public", zone: "core", state: "ready" }, "user");
  h.ledger = new Ledger(h, "origin", { alone: true });
  h.peer = { request: (_, op, body) => receive(w, op, body, "origin") };
  const input = { person: "user", zone: "core", task, what: "run", run: 1, walls: "clean", minutes: 5 };
  const got = await remote(h, "worker", input);
  assert.equal(w.tables.task.count(), 0);
  assert.equal(w.tables.lease.get(got.lease).state, "held");
  await got.release({ why: "done" });
  assert.equal(w.tables.lease.get(got.lease).state, "ended");
  await assert.rejects(remote(h, "worker", { ...input, task: "missing", run: 2 }), /no task/);
});

test("P46 the worker acknowledges release of an unused remote reservation", async t => {
  const home = makeHub(t, "origin", { ledger: true });
  const worker = makeHub(t, "worker", { ledger: true });
  await report(home, look);
  await report(worker, look);
  home.peer = {
    request: (node, op, body) => {
      assert.equal(node, "worker");
      return receive(worker, op, body, "origin");
    }
  };
  worker.peer = {
    request: (node, op, body) => {
      assert.equal(node, "origin");
      return receive(home, op, body, "worker");
    }
  };
  const lease = await remote(home, "worker", { person: "user", what: "run", cores: 1, memory: 2, minutes: 5 });
  assert.equal(worker.tables.lease.get(lease.lease).state, "held");

  await lease.release({ why: "done", clean: true });
  assert.equal(worker.tables.lease.get(lease.lease).state, "ended");
  assert.equal(home.tables.lease.get(lease.lease).state, "ended");
});

test("P2 session pauses coexist with the ledger extension columns", async t => {
  const hub = makeHub(t, "worker", { ledger: true });
  await report(hub, look, [{ id: "worker/claude", kind: "account", have: { jobs: 4 } }]);
  openZone(hub, "core", {}, "user");
  const s = person(hub, "writer", { person: "user", model: "opus" });
  hub.tables.session.set(s.name, { account: "claude/opus", origin: "hub", state: "working" });
  hub.tables.lease.add({
    id: "origin:1", node: "origin", what: "work",
    request: { cores: 1, memory: 2, what: "work", jobs: 1, queue: false },
    digest: "d1", takes: { origin: { cores: 1, memory: 2 } },
    person: "user", zone: "core", session: s.name, epoch: [1, 1],
    state: "held", ahead: hub.now(), asked: hub.now()
  });
  hub.modules.session = { ...hub.modules.session };
  hub.modules.session.hold = (h, name) => h.tables.session.set(name, { state: "held" });
  assert.equal(move(hub, "origin:1", "worker", "maintenance"), true);
});

test("S104 resume a moved conversation at the new machine, not the old one", async t => {
  const hub = makeHub(t, null);
  await report(hub, look, [{ id: "here/claude", kind: "account", have: { jobs: 4 } }]);
  openZone(hub, "core", {}, "user");
  const s = person(hub, "writer", { person: "user", model: "opus" });
  hub.tables.session.set(s.name, { account: "claude/opus", origin: "hub", state: "working" });
  hub.tables.lease.add({
    id: "origin:1", node: "origin", what: "work",
    request: { cores: 1, memory: 2, what: "work", jobs: 1, queue: false, on: "origin" },
    digest: "d1", takes: { origin: { cores: 1, memory: 2 } },
    person: "user", zone: "core", session: s.name, epoch: [1, 1],
    state: "held", ahead: hub.now(), asked: hub.now()
  });
  let resumedSession = null;
  hub.modules.session = { ...hub.modules.session };
  hub.modules.session.hold = (h, name) => h.tables.session.set(name, { state: "held" });
  hub.modules.session.go = (h, name) => { resumedSession = name; h.tables.session.set(name, { state: "working" }); };
  assert.equal(move(hub, "origin:1", "here", "maintenance"), true);
  hub.tables.lease.set("origin:1", { state: "ended", ended: hub.now() });
  const ok = resume(hub);
  assert.equal(ok, true, "moved session must resume on target machine here");
  assert.equal(resumedSession, s.name);
});

test("M4 lending returns account jobs on rest and physical capacity on release", async t => {
  const hub = makeHub(t, "origin", { ledger: true });
  await report(hub, look, [{ id: "origin/claude", kind: "account", have: { jobs: 2 } }]);
  seedMember(hub, "alice");
  const ownerCaller = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", end: "origin" };
  const sh = hub.verbs.get("share.add").run(hub, {
    id: "origin/claude", whom: "@alice", most: "jobs=1,tokens=100000", yes: true
  }, ownerCaller);
  const shMachine = hub.verbs.get("share.add").run(hub, {
    id: "origin", whom: "@alice", most: "cores=2,memory=4", yes: true
  }, ownerCaller);
  assert.equal(hub.tables.share.get(sh.id).available.jobs, 1);

  const l = reserve(hub, { person: "alice", what: "work", account: "claude", cores: 1, memory: 2, walls: "container",
    expected: { tokens: 1000 } });
  assert.ok(l.held);
  assert.equal(hub.tables.share.get(sh.id).available.jobs, 0);

  assert.equal(rest(hub, l.id), true);
  assert.equal(hub.tables.share.get(sh.id).available.jobs, 1, "rest() must return borrowed account job to share.available");

  await release(hub, l.id, { clean: true });
  assert.equal(hub.tables.share.get(sh.id).available.jobs, 1, "release() after rest() must not permanently leak share.available.jobs");
  assert.equal(hub.tables.share.get(shMachine.id).available.cores, 2);
});

test("S10 partially reported use holds the unpriced remainder, not the entire daily budget", async t => {
  const hub = makeHub(t, "origin", { ledger: true });
  await report(hub, look);
  hub.setTo("dayBudget", "$10");
  const l1 = reserve(hub, { person: "user", what: "work", cores: 1, memory: 2, expected: { dollars: 1, tokens: 1000 } });
  assert.ok(l1.held);
  settle(hub, hub.tables.lease.get(l1.id), { tokens: 500 });
  await release(hub, l1.id, { clean: true });

  const l2 = reserve(hub, { person: "user", what: "work", cores: 1, memory: 2, expected: { dollars: 1, tokens: 1000 } });
  assert.ok(l2.held);
  assert.equal(hub.tables.lease.get(l1.id).used.pendingTokens, 500);
  const pending = reserve(hub, { person: "user", what: "work", expected: { dollars: 8 }, turn: { dollars: 7 } });
  assert.ok(!pending.held, "the pending amount remains reserved");
  settle(hub, hub.tables.lease.get(l1.id), { tokens: 500, dollars: .5 });
  assert.equal(hub.store.value("SELECT sum(input) FROM usage"), 500);
  assert.equal(hub.store.value("SELECT sum(cost) FROM usage"), .5);
});

test("C6 global preferences have a valid writer on a linked board", async t => {
  const hub = makeHub(t, "origin", { ledger: true });
  const ownerCaller = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", end: "origin" };
  const res = hub.tx(() => hub.verbs.get("prefer.add").run(hub, {
    when: "priority == 1", only: "opus", why: "prefer opus for P1"
  }, ownerCaller));
  assert.ok(res.id);
});

test("C6 the queue exposes visible waiting work to a scoped reader", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  seedMember(hub, "alice", "core", 2);
  const t1 = addTask(hub, { id: "t1", title: "work", zone: "core", state: "ready" }, "user");
  hub.live.queue = new Map([[t1.id, "all 4 places are taken"]]);
  const w = through(hub, { name: "alice", person: "alice", role: "person", trust: "member" });
  hub.modules.task.waits(hub, t1, { for: "place", say: "all 4 places are taken" });
  const rows = w.modules.dispatch.queue(w);
  assert.equal(rows.length, 1, "scoped member with see on core must see queued task in core");
  assert.equal(rows[0].task, t1.id);
  assert.equal(rows[0].why, "all 4 places are taken");
});

test("M4 the state command cannot expose isolated work through a broad member grant", async t => {
  const hub = kernel(t);
  openZone(hub, "pub", {}, "user");
  openZone(hub, "secret", { isolated: true }, "user");
  seedMember(hub, "bob", "*", 2);
  addTask(hub, { title: "Restricted project", kind: "build", zone: "secret" });
  addTask(hub, { title: "Public task", kind: "build", zone: "pub" });
  const bob = { name: "bob", person: "bob", role: "person", trust: "member", proof: "device", json: true };
  const res = await hub.do("state", { args: {} }, bob);
  assert.equal(res.zones.some(z => z.id === "secret"), false, "verbs.state leaked isolated zone 'secret' to non-isolated member");
  assert.equal(res.tasks.some(x => x.zone === "secret"), false, "verbs.state leaked isolated task in 'secret' to non-isolated member");
});

test("P46 restarting the leader in the same term cannot undo a revoked slice", async t => {
  const hub = kernel(t);
  t.after(() => { delete hub.live.helm; });
  hub.live.helm = { lead: () => "h1", term: () => 5, state: { share: { pools: { "acct-pool": { jobs: 2, term: 5, cycle: 10 } } } } };
  hub.tx(() => activate(hub));
  const row = { id: "here/acc1", kind: "account", same: "acct-pool", node: "here", have: { jobs: 4 } };
  assert.equal(withSlice(hub, row).slice.jobs, 2);
  hub.live.helm = { lead: () => "h1", term: () => 5, state: { share: { pools: { "acct-pool": { jobs: 0, term: 5, cycle: 1 } } } } };
  hub.tx(() => activate(hub));
  assert.equal(withSlice(hub, row).slice.jobs, 0, "updated slice after leader restart must not be ignored when cycle resets");
  hub.live.helm.state.share.pools["acct-pool"] = { jobs: 1, term: 5, cycle: 2 };
  hub.tx(() => activate(hub));
  assert.equal(withSlice(hub, row).slice.jobs, 0, "stale grant cannot restore capacity");
});

test("idle machine refreshes seen before offline threshold and demo monitor reports live disk/load periodically", async t => {
  const hub = makeHub(t, null);
  let now = 1_750_000_000_000;
  hub.now = () => now;
  await report(hub, look, []);
  assert.equal(changed(hub, look, 0), false);
  now += 50_000;
  assert.equal(changed(hub, look, 0), true, "idle machine must refresh seen before 90s offline threshold");

  const prevDemo = process.env.SWARM_DEMO, prevCrew = process.env.SWARM_DEMO_CREW;
  process.env.SWARM_DEMO = "1";
  process.env.SWARM_DEMO_CREW = "1";
  t.after(() => {
    if (prevDemo === undefined) delete process.env.SWARM_DEMO; else process.env.SWARM_DEMO = prevDemo;
    if (prevCrew === undefined) delete process.env.SWARM_DEMO_CREW; else process.env.SWARM_DEMO_CREW = prevCrew;
  });
  openZone(hub, "core", {}, "user");
  person(hub, "ada", { state: "working", zone: "core" });
  person(hub, "ben", { state: "working", zone: "core" });
  const scheduled = [];
  hub.later = (key, ms, fn) => { if (key === "machine") scheduled.push({ ms, fn }); };
  const dl = demoLook(hub);
  assert.ok(dl.cpu > 0, "demoLook should reflect working sessions instead of static 0%");
  assert.ok(dl.totalDisk > 24 || dl.disk > 0, "demoLook should read real filesystem disk capacity");
  await machine.monitor(hub, { report });
  assert.equal(hub.store.value("SELECT count(*) FROM sample WHERE machine='here'"), 1);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 30_000);
});

test("account width honors raised demo/harness slot limits while preserving rate-limit backoff", async t => {
  const hub = makeHub(t, null);
  const prevCrew = process.env.SWARM_DEMO_CREW;
  process.env.SWARM_DEMO_CREW = "1";
  t.after(() => { if (prevCrew === undefined) delete process.env.SWARM_DEMO_CREW; else process.env.SWARM_DEMO_CREW = prevCrew; });
  await report(hub, { ...look, has: ["play", "git"] }, [{ id: "here/play", kind: "account", have: { jobs: 4 }, has: ["play"] }]);
  assert.equal(hub.tables.resource.get("here/play").width.places, 4);
  hub.tables.harness.put({ id: "play", version: "1", state: "good", use: 1, good: { version: "1" }, accounts: ["play"], models: ["play"] });
  hub.modules.resource.syncSupplies(hub);
  assert.equal(hub.tables.resource.get("here/play").have.jobs, 14);
  assert.equal(hub.tables.resource.get("here/play").width.places, 14);
  hub.modules.resource.observe(hub, "play", { busy: true });
  assert.equal(hub.tables.resource.get("here/play").width.places, 7);
  hub.modules.resource.syncSupplies(hub);
  assert.equal(hub.tables.resource.get("here/play").width.places, 7, "rate-limit backoff must not be overwritten");
});
