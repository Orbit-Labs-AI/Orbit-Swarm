import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, person, root, speaker, stop, testOffers } from "./kernel.mjs";
import "../modules/dispatch.mjs";
import { disconnected, receive, start } from "../modules/dispatch/wire.mjs";
import { start as startRepoLine } from "../modules/repo/line.mjs";
import { armLapsedLeases } from "../modules/dispatch/lapse.mjs";
import { through } from "../core/rights.mjs";

const look = { cores: 8, cpu: 0, memory: 32, free: 26, disk: 80, totalDisk: 100 };

function makeLinked(t) {
  const studio = kernel(t), laptop = kernel(t);
  let wall = Date.UTC(2026, 11, 31, 14, 40, 0), steady = 1000;
  for (const [hub, id] of [[studio, "studio"], [laptop, "laptop"]]) {
    hub.now = () => wall;
    hub.clock.steady = () => steady;
    const handlers = new Map(), listeners = new Map();
    hub.peer = {
      id, seed: id, handlers,
      handle: (op, fn) => handlers.set(op, fn),
      on: (ev, fn) => (listeners.get(ev) ?? listeners.set(ev, new Set()).get(ev)).add(fn),
      off: (ev, fn) => listeners.get(ev)?.delete(fn),
      emit: (ev, ...args) => { for (const fn of listeners.get(ev) ?? []) fn(...args); },
      voters: () => ["studio", "laptop"],
      ids: () => [id === "studio" ? "laptop" : "studio"]
    };
    hub.setTo("tz", "UTC");
    hub.join(id);
  }
  const timers = new Map();
  studio.later = (key, ms, fn) => fn ? timers.set(key, { ms, fn }) : timers.delete(key);
  const advance = ms => { wall += ms; steady += ms; };
  return { studio, laptop, timers, advance, now: () => wall };
}

function setupTask(hub, opts = {}) {
  const zone = opts.zone ?? "core";
  if (!hub.tables.zone.get(zone)) hub.tables.zone.add({ id: zone, title: zone, opened: hub.now(), state: "open" });
  const caller = { name: "user", person: "user", role: "user", trust: "own" };
  const line = [...(opts.line ?? [])];
  if (opts.priority != null) line.push("priority: " + opts.priority);
  if (opts.private) line.push("private: yes");
  const added = hub.verbs.get("task.add").run(hub, {
    title: opts.title ?? "Work on index",
    zone,
    ...(line.length && { line }),
  }, caller);
  const task = hub.tables.task.get(added.id);
  const worker = person(hub, opts.worker ?? "writer-1", { zone, machine: opts.node ?? "laptop", role: "build", state: "working" });
  const epoch = hub.modules.task.give(hub, { task: task.id, what: "work", person: "user" }, { session: worker.name });
  const leaseId = opts.leaseId ?? "studio:311";
  hub.tables.lease.add({
    id: leaseId, node: opts.node ?? "laptop", what: "work", trace: "studio",
    person: "user", zone, task: task.id, session: worker.name,
    private: opts.private ? 1 : 0,
    epoch, state: "held", asked: hub.now(), ahead: hub.now(), began: hub.now(),
    request: { what: "work", priority: opts.priority ?? 2 },
    takes: { [opts.node ?? "laptop"]: { cores: 1, memory: 2 } },
    allot: opts.allot ?? { dollars: 3.5 }, used: {}, digest: "work-" + task.id
  });
  return { task: () => hub.tables.task.get(task.id), id: task.id, worker, epoch, leaseId };
}

test("silent machine lapses at 90s with wait sentence, and restores cleanly if it returns before 15m", async t => {
  const { studio, laptop, timers, advance } = makeLinked(t);
  await testOffers(studio, look);
  await testOffers(laptop, look);
  const { task, id, epoch, leaseId } = setupTask(studio, { line: ["budget: $10"] });
  assert.equal(studio.setting("lapse"), 90_000);
  assert.equal(studio.setting("giveAway"), 15 * 60_000);

  disconnected(studio, "laptop");
  assert.equal(studio.tables.lease.get(leaseId).state, "silent");
  const missing = await receive(studio, "state", {
    full: true, n: 1, turn: 1, boot: "boot-1", leases: []
  }, "laptop");
  assert.deepEqual(missing.again, [leaseId]);
  const lapse = timers.get("lease.lapse/laptop");
  assert.equal(lapse.ms, 90_000);

  advance(90_000);
  lapse.fn();
  studio.reactions.settle();

  assert.equal(studio.tables.lease.get(leaseId).state, "lapsed");
  assert.equal(task().state, "doing");
  assert.equal(task().lacks, "away");
  assert.match(task().waits ?? "", /laptop.*14:40.*14:55/);
  // Allotment stays reserved while lapsed.
  assert.equal(studio.modules.task.budget(studio, id).limits[0].reserved.cost, 3.5);

  const giveAway = timers.get("lease.giveAway/" + leaseId);
  assert.ok(giveAway, "normal task must arm a giveAway timer after lapse");
  assert.equal(giveAway.ms, 15 * 60_000 - 90_000);

  // Laptop returns before 15 minutes: lease restores to held, giveAway cancelled, waits cleared.
  advance(60_000);
  const reply = await receive(studio, "state", {
    full: true, n: 2, turn: 1, boot: "boot-1",
    leases: [{ id: leaseId, epoch, state: "held" }]
  }, "laptop");
  assert.deepEqual(reply.end, []);
  assert.equal(studio.tables.lease.get(leaseId).state, "held");
  assert.equal(studio.tables.lease.get(leaseId).silentAt, null);
  assert.equal(timers.has("lease.giveAway/" + leaseId), false);
  assert.equal(task().state, "doing");
  assert.equal(task().lacks, null);
  assert.equal(task().waits, null);
  assert.deepEqual(task().given.work, epoch);
});

test("machine silent for 15 minutes gives task back with raised epoch while keeping old allotment until final settlement", async t => {
  const { studio, laptop, timers, advance } = makeLinked(t);
  await testOffers(studio, look);
  await testOffers(laptop, look);
  const { task, id, epoch, leaseId } = setupTask(studio, { line: ["budget: $10"] });

  disconnected(studio, "laptop");
  advance(90_000);
  timers.get("lease.lapse/laptop").fn();
  studio.reactions.settle();

  advance(15 * 60_000 - 90_000);
  timers.get("lease.giveAway/" + leaseId).fn();
  studio.reactions.settle();

  // Task is returned to ready with cleared owner/given; old lease stays open so allotment remains reserved.
  assert.equal(task().state, "ready");
  assert.equal(task().owner, null);
  assert.deepEqual(task().given, {});
  assert.equal(task().waits, null);
  assert.equal(studio.tables.lease.get(leaseId).state, "lapsed");
  assert.equal(studio.tables.lease.get(leaseId).ended, null);
  assert.equal(studio.modules.task.budget(studio, id).limits[0].reserved.cost, 3.5);

  // Another worker on studio takes the task and gets a raised epoch.
  const localWorker = person(studio, "writer-2", { zone: "core", machine: "studio", role: "build", state: "idle" });
  const newEpoch = studio.modules.task.give(studio, { task: id, what: "work", person: "user" }, { session: localWorker.name });
  assert.equal(newEpoch[0], epoch[0]);
  assert.ok(newEpoch[1] > epoch[1], "reassigned task must raise epoch count");

  // Next day laptop reconnects with old lease: studio asks it to end and settles final usage once.
  advance(3_600_000);
  const reconnect = await receive(studio, "state", {
    full: true, n: 1, turn: 1, boot: "boot-1",
    leases: [{ id: leaseId, epoch, state: "held" }]
  }, "laptop");
  assert.deepEqual(reconnect.end, [leaseId]);

  const settled = await receive(studio, "state", {
    full: true, n: 2, turn: 1, boot: "boot-1",
    leases: [{ id: leaseId, epoch, state: "ended", final: { why: "withdrawn", used: { dollars: 1.8 } } }]
  }, "laptop");
  assert.deepEqual(settled.ack, [leaseId]);
  assert.equal(studio.tables.lease.get(leaseId).state, "ended");
  assert.equal(studio.modules.task.budget(studio, id).limits[0].spent.cost, 1.8);
  assert.equal(studio.modules.task.budget(studio, id).limits[0].reserved.cost, 0);
});

test("urgent (priority 0) and due-soon tasks are given back immediately at 90s lapse", async t => {
  const { studio, timers, advance, now } = makeLinked(t);
  await testOffers(studio, look);
  const urgent = setupTask(studio, { title: "Urgent outage", priority: 0, worker: "w-urgent", leaseId: "studio:401" });
  const dueSoon = setupTask(studio, { title: "Due in 10m", priority: 2, worker: "w-due", leaseId: "studio:402" });
  studio.tables.task.set(dueSoon.id, { due: now() + 10 * 60_000 });
  const relaxed = setupTask(studio, { title: "Normal later", priority: 2, worker: "w-later", leaseId: "studio:403" });
  studio.tables.task.set(relaxed.id, { due: now() + 8 * 3_600_000 });

  disconnected(studio, "laptop");
  advance(90_000);
  timers.get("lease.lapse/laptop").fn();
  studio.reactions.settle();

  assert.equal(urgent.task().state, "ready", "priority 0 must return at 90s");
  assert.equal(dueSoon.task().state, "ready", "due-soon task must return at 90s");
  assert.equal(relaxed.task().state, "doing", "relaxed task waits for 15m");
  assert.ok(timers.has("lease.giveAway/studio:403"));
  assert.equal(timers.has("lease.giveAway/studio:401"), false);
  assert.equal(timers.has("lease.giveAway/studio:402"), false);
});

test("verifier lease cancels proof invite; unpaid run requeues at 90s while paid run does not", async t => {
  const { studio, timers, advance } = makeLinked(t);
  await testOffers(studio, look);
  studio.tables.zone.add({ id: "core", title: "core", opened: studio.now(), state: "open" });
  const caller = { name: "user", person: "user", role: "user", trust: "own" };
  const added = studio.verbs.get("task.add").run(studio, {
    title: "Verify me", zone: "core", line: ["priority: 0"], done: ["review: looks right (agent)"]
  }, caller);
  const author = person(studio, "author-1", { zone: "core", machine: "studio", role: "build", state: "working" });
  studio.modules.task.give(studio, { task: added.id, what: "work", person: "user" }, { session: author.name });
  await studio.do("task.hand", { words: [added.id, "done"] }, speaker(studio, author));
  studio.reactions.settle();
  const proofId = studio.tables.task.get(added.id).spec.proof;
  assert.ok(proofId, "hand-in creates a real proof");
  const vWorker = person(studio, "tester-1", { zone: "core", machine: "laptop", role: "verify", state: "working" });
  const vEpoch = studio.modules.task.give(studio, { task: added.id, what: "verify", person: "user" }, { session: vWorker.name });
  studio.modules.check.invite(studio, proofId, { agent: vWorker.name, person: "user", family: "openai", epoch: vEpoch });
  studio.tables.lease.add({
    id: "studio:501", node: "laptop", what: "verify", trace: "studio",
    person: "user", zone: "core", task: added.id, session: vWorker.name,
    epoch: vEpoch, state: "held", asked: studio.now(), ahead: studio.now(), began: studio.now(),
    request: { what: "verify", priority: 0 }, takes: {}, allot: {}, used: {}, digest: "v1"
  });

  // Unpaid repeatable run vs paid run.
  const freeRun = studio.tables.run.add({
    at: studio.now(), command: "npm test", person: "user", zone: "core",
    env: "clean", state: "running", machine: "laptop", home: "studio", lease: "studio:502", epoch: [1, 1], needs: { cores: 1, memory: 2, disk: 1, minutes: 5 }
  });
  studio.tables.lease.add({
    id: "studio:502", node: "laptop", what: "run", trace: "studio",
    person: "user", zone: "core", run: freeRun,
    epoch: [1, 1], state: "held", asked: studio.now(), ahead: studio.now(), began: studio.now(),
    request: { what: "run" }, takes: {}, allot: {}, used: {}, digest: "r1"
  });
  const paidRun = studio.tables.run.add({
    at: studio.now(), command: "paid check", person: "user", zone: "core",
    env: "clean", state: "running", machine: "laptop", home: "studio", lease: "studio:503", epoch: [1, 1], needs: { cores: 1, memory: 2, disk: 1, minutes: 5 }
  });
  studio.tables.lease.add({
    id: "studio:503", node: "laptop", what: "check", trace: "studio",
    person: "user", zone: "core", run: paidRun,
    epoch: [1, 1], state: "held", asked: studio.now(), ahead: studio.now(), began: studio.now(),
    request: { what: "check", paid: true }, takes: {}, allot: { dollars: 2 }, used: {}, digest: "r2"
  });

  disconnected(studio, "laptop");
  advance(90_000);
  timers.get("lease.lapse/laptop").fn();
  studio.reactions.settle();

  assert.equal(studio.tables.task.get(added.id).verifier, null);
  assert.equal(studio.tables.task.get(added.id).given.verify, undefined);
  assert.equal(studio.tables.proof.get(proofId).asked[0].void, "machine silent");
  assert.equal(studio.tables.run.get(freeRun).state, "waiting");
  assert.deepEqual(studio.tables.run.get(freeRun).epoch, [1, 2]);
  assert.equal(studio.tables.run.get(freeRun).lease, null);
  assert.equal(studio.tables.run.get(paidRun).state, "running", "paid run must never auto-restart");
  assert.deepEqual(studio.tables.run.get(paidRun).epoch, [1, 1]);
});

test("lapsed remote land lease clears given.land and emits task.landing so repo/line retries landing", async t => {
  const { studio, timers, advance } = makeLinked(t);
  await testOffers(studio, look);
  studio.tables.zone.add({ id: "core", title: "core", opened: studio.now(), state: "open" });
  const caller = { name: "user", person: "user", role: "user", trust: "own" };
  const added = studio.verbs.get("task.add").run(studio, { title: "Land remote piece", zone: "core", line: ["priority: 0"] }, caller);
  studio.tables.task.set(added.id, { state: "landing" });
  const epoch = studio.modules.task.give(studio, { task: added.id, what: "land", person: "user" }, {});
  const leaseId = "studio:land-1";
  studio.tables.lease.add({
    id: leaseId, node: "laptop", what: "land", trace: "studio",
    person: "user", zone: "core", task: added.id, epoch,
    state: "held", asked: studio.now(), ahead: studio.now(), began: studio.now(),
    request: { what: "land", priority: 0 }, takes: { laptop: { cores: 2, memory: 2 } },
    allot: {}, used: {}, digest: "land-" + added.id
  });
  let landingEvents = 0;
  studio.listen(({ events }) => {
    for (const e of events) if (e.kind === "task.landing" && e.ref === "task/" + added.id) landingEvents++;
  });
  // Start repo/line listener: without a bound repo or branch, retry(hub, task) finishes the task to done!
  startRepoLine(studio);

  disconnected(studio, "laptop");
  advance(90_000);
  timers.get("lease.lapse/laptop").fn();
  studio.reactions.settle();

  assert.equal(landingEvents, 1);
  assert.equal(studio.tables.task.get(added.id).given.land, undefined);
  assert.equal(studio.tables.task.get(added.id).state, "done");
});

for (const phase of ["held", "silent", "lapsed", "overdue"]) {
  test(`restart with remote lease ${phase} counts silence only once`, async t => {
    const { studio, timers, advance } = makeLinked(t);
    await testOffers(studio, look);
    const { task, leaseId } = setupTask(studio);
    if (phase !== "held") disconnected(studio, "laptop");
    if (phase === "silent") advance(40_000);
    if (phase === "lapsed" || phase === "overdue") {
      advance(90_000);
      timers.get("lease.lapse/laptop").fn();
      studio.reactions.settle();
      advance(phase === "lapsed" ? 120_000 : 900_000);
    }
    timers.clear();
    start(studio);
    studio.tx(() => armLapsedLeases(studio));
    if (phase === "held" || phase === "silent") {
      const lapse = timers.get("lease.lapse/laptop");
      assert.equal(lapse?.ms, phase === "held" ? 90_000 : 50_000);
      advance(lapse.ms);
      lapse.fn();
      studio.reactions.settle();
    }
    if (phase !== "overdue") {
      const giveAway = timers.get("lease.giveAway/" + leaseId);
      assert.equal(giveAway?.ms, phase === "lapsed" ? 690_000 : 810_000);
      assert.match(task().waits, /14:40.*14:55/);
      advance(giveAway.ms);
      giveAway.fn();
    }
    studio.reactions.settle();
    assert.equal(task().state, "ready");
    assert.equal(studio.tables.lease.get(leaseId).ended, null);
  });
}

test("hub reboot while peer is offline preserves remote lease silence deadline on real SQLite file", async t => {
  const file = path.join(root, "lease-reboot.sqlite");
  const boot = async now => {
    const hub = kernel(t, file);
    hub.now = () => now;
    hub.clock.steady = () => 0;
    await hub.start();
    return hub;
  };
  const at = Date.UTC(2026, 11, 31, 14, 40);
  const first = await boot(at), leaseId = "lease-remote-reboot";
  await first.do("zone.open", { words: ["core"] });
  const task = await first.do("task.add", { words: ["Urgent remote task"], options: { zone: "core" } });
  const epoch = [1, 1];
  first.tx(() => {
    first.tables.task.set(task.id, { priority: 0, state: "doing", owner: "remote-agent", epoch, given: { work: epoch } });
    first.tables.lease.add({ id: leaseId, node: "peer-b", what: "work", request: { what: "work" }, digest: "d1",
      takes: { "peer-b": { cores: 1 } }, person: "user", zone: "core", private: 0, task: task.id,
      session: "remote-agent", epoch, state: "held", ahead: at, asked: at, began: at });
  });
  first.modules.resource.disconnected(first, "peer-b");
  assert.equal(first.dueAt("lease.lapse/peer-b"), at + 90_000);
  await stop(first);
  const home = await boot(at + 30_000);
  assert.equal(home.dueAt("lease.lapse/peer-b"), at + 90_000);
  home.clock.advance(60_000);
  home.reactions.settle();
  assert.equal(home.tables.lease.get(leaseId).state, "lapsed");
  assert.equal(home.tables.task.get(task.id).state, "ready");
});

test("re-arming lapsed leases on restart restores giveAway timer", async t => {
  const { studio, timers, advance } = makeLinked(t);
  await testOffers(studio, look);
  const { task, leaseId } = setupTask(studio);
  studio.tables.lease.set(leaseId, { state: "lapsed" });
  assert.equal(timers.has("lease.giveAway/" + leaseId), false);
  studio.tx(() => armLapsedLeases(studio));
  assert.ok(timers.has("lease.giveAway/" + leaseId));
  advance(15 * 60_000);
  timers.get("lease.giveAway/" + leaseId).fn();
  studio.reactions.settle();
  assert.equal(task().state, "ready");
});

test("member without zone access cannot see away task wait message or private lease.lapsed event", async t => {
  const studio = kernel(t);
  let wall = Date.UTC(2026, 11, 31, 14, 40, 0), steady = 1000;
  studio.now = () => wall;
  studio.clock.steady = () => steady;
  studio.setTo("tz", "UTC");
  studio.tables.zone.add({ id: "docs", title: "docs", opened: studio.now(), state: "open" });
  studio.tables.person.add({ id: "bob", at: studio.now(), salt: "fixture", state: "open" });
  studio.tables.granted.add({ person: "bob", zone: "docs", level: 1, at: studio.now(), by: "user" });
  studio.join("studio");
  const timers = new Map();
  studio.later = (key, ms, fn) => fn ? timers.set(key, { ms, fn }) : timers.delete(key);
  await testOffers(studio, look);
  const { id } = setupTask(studio, { zone: "core", private: true });

  disconnected(studio, "laptop");
  wall += 90_000; steady += 90_000;
  timers.get("lease.lapse/laptop").fn();
  studio.reactions.settle();

  const bobView = through(studio, { name: "bob", person: "bob", trust: "member" });
  assert.equal(bobView.tables.task.get(id), undefined);
  const events = bobView.events.all("WHERE kind='lease.lapsed'");
  assert.equal(events.length, 0);
});
