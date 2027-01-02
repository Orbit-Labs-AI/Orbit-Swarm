import { kernel, testOffers, person, next, acting } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { account, dispatch, may, offersFor } from "../modules/dispatch.mjs";
import { report } from "../modules/resource.mjs";
import { familyOf } from "../modules/session/models.mjs";
import { addTask, move, startable } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";

async function scheduler(t) {
  const hub = kernel(t);
  await testOffers(hub);
  hub.setTo("dispatch", true);
  hub.setTo("mostOf", { astra: 0, opus: 0, opus55: 0, neon: 0, helium: 0, deepseek: 3, kimi: 1, minimax: 1 });
  hub.after = () => {}; // Book sessions, without opening a terminal.
  return hub;
}

test("S101 a new board explains sign-in, then lists the best available choices before any waits", async t => {
  const h = kernel(t);
  const task = addTask(h, { zone: "core", title: "First job", state: "ready" }, "user");
  const show = () => h.read("choice", { id: task.id });
  assert.match(show().waits.say, /signed in.*swarm connect/);
  await testOffers(h);
  h.setTo("offAccounts", ["openai-1"]);
  const answer = show();
  assert.ok(answer.offers.length > 5);
  assert.ok(!answer.offers.some(o => o.model === "astra"));
  const words = h.reads.get("choice").words(answer).split("\n");
  assert.ok(words.length <= 7);
  assert.match(words[1], /available/);
});

test("a pinned offline peer explains the wait without becoming an interactive agent host", async t => {
  const h = await scheduler(t);
  h.setTo("userLanguage", "en");
  openZone(h, "core", {});
  const capacity = { cores: 4, memory: 16, disk: 80, jobs: 4 };
  h.tables.resource.put({ id: "spare", kind: "machine", node: "spare", person: "user",
    state: "away", have: capacity, free: capacity, seen: h.now() });
  const task = addTask(h, { zone: "core", title: "Pinned", state: "ready", spec: { limits: { on: "spare" } } }, "user");
  const claim = { person: "user", zone: "core", agent: {}, on: "spare" };
  const show = () => h.read("choice", { id: task.id });
  const notice = () => h.tables.notice.first("WHERE source='dispatch:away:spare'");
  dispatch(h);
  assert.equal(show().waits.for, "away");
  assert.equal(show().waits.lasting, false);
  assert.match(notice().title, /spare is offline/);
  assert.deepEqual(notice().about, ["task/" + task.id]);
  assert.equal(may(h, claim).for, "away");
  assert.equal(may(h, { ...claim, on: ["spare"] }).for, "away");
  assert.equal(may(h, { ...claim, has: ["missing"] }).for, "machine");
  assert.equal(may(h, { ...claim, on: ["here", "spare"] }), null);
  assert.equal(may(h, { ...claim, person: "other" }).for, "machine");
  assert.equal(may(h, { ...claim, on: "unknown" }).for, "machine");
  assert.ok(!show().offers.some(o => o.machine === "spare"));
  assert.ok(!offersFor(h, claim).some(o => o.machine === "spare"));
  h.tables.resource.set("spare", { state: "ready" });
  dispatch(h);
  assert.equal(notice().state, "gone");
  assert.equal(show().waits.for, "machine");
  assert.ok(!h.tables.task.get(task.id).owner);
  assert.ok(!offersFor(h, claim).some(o => o.machine === "spare"));
  assert.ok(offersFor(h, { ...claim, agent: undefined }).some(o => o.machine === "spare"));
});

test("T4 dispatch uses the inherited role and branch of a test task", async t => {
  const h = await scheduler(t);
  openZone(h, "core", {});
  h.tables.repo.add({ id: "core/default", name: "default", store_id: "store", zone: "core", trunk_tip: "tip", updated: h.now() });
  const task = addTask(h, { zone: "core", title: "Write checks", kind: "test", state: "ready" }, "user");
  dispatch(h);
  const assigned = h.tables.task.get(task.id);
  assert.equal(h.tables.session.get(assigned.owner).role, "build");
  assert.equal(assigned.branch, "core/" + task.id);
});

test("C6 family ceilings also cover qualified offers and a task verifier must obey the reviewer's rule", async t => {
  const h = kernel(t);
  openZone(h, "core");
  await report(h, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 70, totalDisk: 80 });
  h.tables.harness.put({ id: "pi", version: "1", state: "good", good: { version: "1" }, use: 1,
    accounts: ["lab-a", "lab-b", "lab-c"], models: [
      { id: "lab-a/MiniMax-Small", account: "lab-a" },
      { id: "gemini-example", account: "lab-b" }, { id: "deepseek-flash", account: "lab-c" }
    ] });
  h.setTo("mostOf", { minimax: 0 });
  assert.equal(account(h, "lab-a/MiniMax-Small"), undefined);
  await h.do("prefer.add", { words: ["type == 'verify'"], options: { only: "deepseek", why: "review" } });
  person(h, "worker", { model: "astra" });
  const task = addTask(h, { owner: "worker", zone: "core", title: "Verify this", proof: "agent", state: "verify" }, "user");
  h.after = () => {};
  h.setTo("dispatch", true);
  dispatch(h);
  const session = h.tables.session.get(h.tables.task.get(task.id).verifier);
  assert.equal(session.family, "deepseek");
  assert.equal(session.person, "user");
});

test("a whole pack goes to one author, then one tester of a different family, even on a cheap-only budget", async t => {
  const hub = await scheduler(t), { task, session } = hub.tables;
  const common = { zone: "code", pack: "pair", title: "one part" };
  addTask(hub, { ...common, id: "first" }, "user");
  addTask(hub, { ...common, id: "second", needs: [{ needs: "first" }], model: "deepseek" }, "user");
  dispatch(hub);
  const owner = acting(session.get(task.get("first").owner));
  assert.equal(owner.model, "deepseek");
  assert.equal(task.get("second").owner, owner.name);
  await hub.do("task.hand", { words: ["first"] }, owner);
  dispatch(hub);
  assert.equal(session.count(), 1);
  await hub.do("task.hand", { words: ["second"] }, owner);
  dispatch(hub);
  const tester = acting(session.get(task.get("first").verifier));
  assert.equal(tester.role, "verify");
  assert.notEqual(familyOf(tester.model), familyOf(owner.model));
  assert.equal(task.get("second").verifier, tester.name);
  hub.setTo("mostOf", { ...hub.setting("mostOf"), kimi: 0, minimax: 0 });
  assert.equal(account(hub, null, { role: "verify", apart: "deepseek" }), undefined);
  for (const id of ["first", "second"]) await hub.do("task.pass", { words: [id, "tested"] }, tester);
  assert.equal(task.count("state = 'done'"), 2);
});

test("file exclusion spans zones sharing a repository and lasts through verification and landing", async t => {
  const hub = await scheduler(t);
  for (const zone of ["front", "back"]) {
    openZone(hub, zone, { project: { repo: "same" } }, "user");
    addTask(hub, { id: zone, zone, title: zone, model: "deepseek", spec: { areas: [zone === "front" ? "src/**" : "src/main"] } }, "user");
  }
  dispatch(hub);
  dispatch(hub);
  assert.equal(hub.tables.task.count("state = 'doing'"), 1);
  const writer = hub.tables.session.first();
  assert.equal(writer?.name, hub.tables.task.get("front").owner);
  assert.equal(writer?.branch, "front/front");
  for (const state of ["verify", "landing", "done"]) {
    hub.tables.task.set("front", { state });
    assert.equal(startable(hub).length, state === "done" ? 1 : 0);
  }
});

test("verification by command resumes on startup and cannot pass without a check", async t => {
  const hub = kernel(t);
  person(hub, "writer");
  const { id } = addTask(hub, { zone: "core", title: "fix", owner: "writer", state: "verify", proof: "checks" }, "user");
  await hub.modules.dispatch.start(hub);
  assert.equal(hub.tables.task.get(id).state, "doing");
  const checked = next(hub, "task.done");
  move(hub, id, "verify", "hub", { spec: { checks: ["true"] } });
  await checked;
  assert.equal(hub.tables.run.first().state, "passed");
});

test("J2 concurrent next calls never promise one task twice; take is checked again", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const worker = name => ({ ...person(hub, name), person: "user", trust: "own" });
  const a = worker("worker-a"), b = worker("worker-b");
  for (const id of ["one","two","three","four"]) addTask(hub, { id, zone: "core", title: id }, "user");
  for (const worker of [a, b]) {
    Object.assign(worker, { person: "user", trust: "swarm" });
    hub.tables.post.add({ session: worker.name, state: "held", since: 1, role: "build", zone: "core" });
  }
  const [one, two] = await Promise.all([hub.do("next", {}, a), hub.do("next", {}, b)]);
  const promised = text => [...new Set(text.match(/T\d+/g))];
  assert.equal(promised(one).length, 3);
  assert.equal(promised(two).length, 1);
  assert.equal(new Set([...promised(one), ...promised(two)]).size, 4);
  await assert.rejects(hub.do("task.take", { words: [promised(one)[0]] }, b), /offered/);
});

test("S101 a missing capability is reported once, and a new report permits exactly one lease", async t => {
  const hub = await scheduler(t), machine = { cores: 8, cpu: 0, memory: 32, free: 30, disk: 120, totalDisk: 150 };
  await report(hub, { ...machine, has: ["git"] });
  const task = addTask(hub, { id: "job", zone: "core", title: "job", model: "deepseek", spec: { limits: { has: ["docker"] } } }, "user");
  dispatch(hub);
  dispatch(hub);
  assert.equal(hub.tables.task.get(task.id).state, "ready");
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind='dispatch.impossible'"), 1);
  await report(hub, { ...machine, has: ["git","docker"] });
  dispatch(hub);
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind='dispatch.possible'"), 1);
  const active = hub.tables.lease.all("WHERE state='held' AND task=?", task.id);
  assert.equal(active.length, 1);
  assert.equal(active[0].session, hub.tables.task.get(task.id).owner);
});

test("D3 task.take and task.give assign an independent verifier on verify-state tasks and reject self-verification with 409", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const makeAgent = (name, role, model) => {
    const s = person(hub, name, { role, zone: "core", model });
    hub.tables.post.add({ session: name, state: "held", since: 1, role, zone: "core" });
    return { ...s, person: "user", trust: "swarm" };
  };
  const author = makeAgent("ben", "build", "astra");
  const reviewer = makeAgent("cora", "verify", "neon");
  const other = makeAgent("dan", "verify", "opus");
  const t1 = addTask(hub, { id: "v1", zone: "core", title: "Agent proof task", proof: "agent" }, "user");
  await hub.do("task.take", { words: [t1.id] }, author);
  await hub.do("task.hand", { words: [t1.id, "done"] }, author);
  assert.equal(hub.tables.task.get(t1.id).state, "verify");
  await assert.rejects(hub.do("task.take", { words: [t1.id] }, author), { status: 409, error: "state", message: /nobody proves his own work/ });
  await assert.rejects(hub.do("task.give", { words: [t1.id, "@ben"] }), { status: 409, error: "state", message: /nobody proves his own work/ });
  await hub.do("task.take", { words: [t1.id] }, reviewer);
  assert.equal(hub.tables.task.get(t1.id).verifier, "cora");
  await assert.rejects(hub.do("task.take", { words: [t1.id] }, other), { status: 409, error: "state" });
  await hub.do("task.pass", { words: [t1.id, "verified"] }, reviewer);
  assert.equal(hub.tables.task.get(t1.id).state, "done");

  const t2 = addTask(hub, { id: "v2", zone: "core", title: "Sheet proof task" }, "user");
  const s2 = hub.modules.check.sheet(hub, ["clear: Output is clear"], { zone: "core" });
  hub.tables.task.set(t2.id, { spec: { ...t2.spec, sheet: s2 } });
  await hub.do("task.take", { words: [t2.id] }, author);
  await hub.do("task.hand", { words: [t2.id, "done"] }, author);
  const proofId = hub.tables.task.get(t2.id).spec.proof;
  assert.ok(proofId);
  await hub.do("task.take", { words: [t2.id] }, reviewer);
  assert.equal(hub.tables.task.get(t2.id).verifier, "cora");
  assert.ok(hub.tables.proof.get(proofId).asked.some(a => a.agent === "cora" && !a.void));
  await hub.do("task.give", { words: [t2.id, "@dan"] });
  assert.equal(hub.tables.task.get(t2.id).verifier, "dan");
  assert.ok(hub.tables.proof.get(proofId).asked.some(a => a.agent === "cora" && a.void === "reassigned"));
  assert.ok(hub.tables.proof.get(proofId).asked.some(a => a.agent === "dan" && !a.void));
  await assert.rejects(hub.do("task.take", { words: [t1.id] }, reviewer), { status: 409, error: "state" });
  await assert.rejects(hub.do("task.give", { words: [t2.id, "@ghost"] }), { status: 404, error: "missing" });
});

test("D3 S120 verify rejects author successor, helper, and ineligible sheet family with 409 (never 500)", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const at = hub.now();
  const ben = person(hub, "ben", { role: "build", zone: "core", model: "astra", person: "user" });
  hub.tables.session.set("ben", { root: "ben" });
  hub.tables.post.add({ session: "ben", state: "held", since: at, role: "build", zone: "core" });
  const benCaller = { ...ben, person: "user", trust: "swarm" };

  const t1 = addTask(hub, { id: "lin-1", zone: "core", title: "Lineage task", proof: "agent" }, "user");
  await hub.do("task.take", { words: [t1.id] }, benCaller);
  await hub.do("task.hand", { words: [t1.id, "done"] }, benCaller);

  // Spawned helper (parent: ben) must be blocked on take, give, and pass
  const h1 = person(hub, "h1", { role: "verify", zone: "core", model: "neon", person: "user" });
  hub.tables.session.set("h1", { root: "h1", parent: "ben", depth: 1 });
  hub.tables.post.add({ session: "h1", state: "held", since: at + 1, role: "verify", zone: "core" });
  const h1Caller = { ...h1, person: "user", trust: "swarm" };
  await assert.rejects(hub.do("task.take", { words: [t1.id] }, h1Caller), { status: 409, error: "state" });
  await assert.rejects(hub.do("task.give", { words: [t1.id, "@h1"] }), { status: 409, error: "state" });
  hub.tables.task.set(t1.id, { verifier: "h1" });
  await assert.rejects(hub.do("task.pass", { words: [t1.id, "rubber stamp"] }, h1Caller), { status: 409, error: "state" });
  hub.tables.task.set(t1.id, { verifier: null });

  // Same-lineage successor (root: ben, before: ben) must be blocked on take, give, and pass
  const ben2 = person(hub, "ben-2", { role: "verify", zone: "core", model: "neon", person: "user" });
  hub.tables.session.set("ben-2", { root: "ben", before: "ben" });
  hub.tables.session.set("ben", { after: "ben-2", ended: at + 2, state: "closed" });
  hub.tables.post.add({ session: "ben-2", state: "held", since: at + 2, role: "verify", zone: "core" });
  const ben2Caller = { ...ben2, person: "user", trust: "swarm" };
  await assert.rejects(hub.do("task.take", { words: [t1.id] }, ben2Caller), { status: 409, error: "state" });
  await assert.rejects(hub.do("task.give", { words: [t1.id, "@ben-2"] }), { status: 409, error: "state" });
  await assert.rejects(hub.do("task.pass", { words: [t1.id, "rubber stamp"] }, ben2Caller), { status: 409, error: "state" });

  // Sheet verify task: same-family verifier on class=hard and helper must get 409, not 500
  const author2 = person(hub, "ali", { role: "build", zone: "core", model: "astra", person: "user" });
  hub.tables.session.set("ali", { root: "ali" });
  hub.tables.post.add({ session: "ali", state: "held", since: at, role: "build", zone: "core" });
  const sameFam = person(hub, "sam", { role: "verify", zone: "core", model: "gpt-5", person: "user" });
  hub.tables.session.set("sam", { root: "sam" });
  hub.tables.post.add({ session: "sam", state: "held", since: at, role: "verify", zone: "core" });
  const aliHelper = person(hub, "ali-h1", { role: "verify", zone: "core", model: "neon", person: "user" });
  hub.tables.session.set("ali-h1", { root: "ali-h1", parent: "ali", depth: 1 });
  hub.tables.post.add({ session: "ali-h1", state: "held", since: at, role: "verify", zone: "core" });
  const t2 = addTask(hub, { id: "fam-1", zone: "core", title: "Hard sheet task", class: "hard" }, "user");
  const sheet = hub.modules.check.sheet(hub, ["clear: Output is clear"], { zone: "core" });
  hub.tables.task.set(t2.id, { spec: { ...t2.spec, sheet } });
  await hub.do("task.take", { words: [t2.id] }, { ...author2, person: "user", trust: "swarm" });
  await hub.do("task.hand", { words: [t2.id, "done"] }, { ...author2, person: "user", trust: "swarm" });
  await assert.rejects(hub.do("task.take", { words: [t2.id] }, { ...sameFam, person: "user", trust: "swarm" }), { status: 409, error: "state" });
  await assert.rejects(hub.do("task.take", { words: [t2.id] }, { ...aliHelper, person: "user", trust: "swarm" }), { status: 409, error: "state" });
  assert.throws(() => hub.modules.check.invite(hub, hub.tables.task.get(t2.id).spec.proof, { agent: "ali-h1", family: "gemini" }), { status: 409, error: "state" });
});

test("S1-05 idle finished hub session holding a resting lease is reclaimed when ready work needs room", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  hub.after = () => {};
  openZone(hub, "core", {}, "user");
  await testOffers(hub);
  // Machine with tight memory (4 GB) where 1 finished idle session holds 3 GB resting memory
  hub.tables.resource.put({
    id: "here", node: "here", kind: "machine", person: "user", state: "ready",
    have: { cores: 4, memory: 4, disk: 100, ports: [48000, 48010] }, free: { cores: 4, memory: 4, disk: 100 },
    most: { cores: 4, memory: 4, disk: 100 }, has: ["play"],
    load: { others: {}, each: { memory: [2, 0.5], cores: [1, 0.2] } }, seen: hub.now()
  });
  const doneTask = addTask(hub, { id: "done-1", zone: "core", title: "Finished work", state: "done" }, "user");
  const idleWorker = hub.modules.session.open(hub, {
    name: "idle-done", role: "build", zone: "core", task: doneTask.id,
    harness: "play", model: "play", account: "play", family: "play"
  }, "hub");
  hub.tables.session.set(idleWorker.name, { state: "idle", moved: hub.now() - 10_000 });
  const lease = hub.modules.resource.reserve(hub, {
    what: "work", person: "user", zone: "core", task: doneTask.id, session: idleWorker.name, cores: 1, memory: 3
  });
  assert.ok(lease.held);
  assert.equal(hub.modules.resource.rest(hub, lease.id), true);
  // Ready user request needs 2 GB memory, blocked only by idle-done's resting lease
  const req = addTask(hub, { id: "req-new", zone: null, kind: "request", priority: 1, title: "User request", state: "ready" }, "user");
  hub.setTo("dispatch", true);
  dispatch(hub);
  assert.equal(hub.tables.session.get(idleWorker.name).state, "closed", "finished idle session closed to free room");
});

test("S5-07(3) harness --most caps running sessions across accounts and reclaims asleep finished idle sessions", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  hub.after = () => {};
  openZone(hub, "core", {}, "user");
  await report(hub, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 100, totalDisk: 120, has: ["play", "git"] });
  hub.tables.harness.put({
    id: "play", version: "1", state: "good", good: { version: "1" }, use: 1,
    accounts: ["play"], models: [{ id: "play", family: "play", account: "play" }]
  });
  hub.modules.resource.syncSupplies(hub);

  // Open 5 finished asleep idle sessions (no open shift, no lease) + 1 active working session
  const doneTask = addTask(hub, { id: "done-m", zone: "core", title: "Done", state: "done" }, "user");
  for (let i = 1; i <= 5; i++) {
    const s = hub.modules.session.open(hub, {
      name: "asleep-" + i, role: "build", zone: "core", task: doneTask.id,
      harness: "play", model: "play", account: "play", family: "play"
    }, "hub");
    hub.store.run("UPDATE shift SET state='closed', ended=?, released=? WHERE session=?", hub.now(), hub.now(), s.name);
    hub.tables.session.set(s.name, { state: "idle", moved: hub.now() - (10 - i) * 1000 });
  }
  const activeTask = addTask(hub, { id: "work-1", zone: "core", title: "Active 1", state: "doing" }, "user");
  const active1 = hub.modules.session.open(hub, {
    name: "active-1", role: "build", zone: "core", task: activeTask.id,
    harness: "play", model: "play", account: "play", family: "play"
  }, "hub");
  hub.tables.task.set(activeTask.id, { owner: active1.name });
  hub.tables.session.set(active1.name, { state: "working" });

  // Setting --most 2 immediately reclaims excess asleep finished idle sessions down to 2 open
  await hub.do("harness.set", { words: ["play"], options: { most: 2 } });
  const openPlay = () => hub.tables.session.all("WHERE ended IS NULL AND after IS NULL AND harness='play'");
  assert.equal(openPlay().length, 2);
  assert.equal(hub.tables.session.get("active-1").state, "working");

  // With 2 active working play sessions, a 3rd ready task must wait and select/offersFor must honor o.room
  const activeTask2 = addTask(hub, { id: "work-2", zone: "core", title: "Active 2", state: "doing" }, "user");
  const active2 = hub.modules.session.open(hub, {
    name: "active-2", role: "build", zone: "core", task: activeTask2.id,
    harness: "play", model: "play", account: "play", family: "play"
  }, "hub");
  hub.tables.task.set(activeTask2.id, { owner: active2.name });
  hub.tables.session.set(active2.name, { state: "working" });

  const waitingTask = addTask(hub, { id: "work-3", zone: "core", title: "Waiting 3", state: "ready" }, "user");
  hub.setTo("dispatch", true);
  dispatch(hub);
  assert.equal(hub.tables.task.get(waitingTask.id).state, "ready", "3rd task must not start while 2 play sessions run");
  assert.equal(hub.tables.task.get(waitingTask.id).lacks, "width");
  assert.equal(openPlay().length, 2, "remaining asleep idle session reclaimed so open count stays at --most 2");

  // Multi-account harness with --most 2 caps total running across both accounts
  hub.tables.harness.put({
    id: "pi", version: "1", state: "good", good: { version: "1" }, use: 1, most: 2,
    accounts: ["acc-a", "acc-b"],
    models: [
      { id: "acc-a/m1", family: "fam-a", account: "acc-a" },
      { id: "acc-b/m2", family: "fam-b", account: "acc-b" }
    ]
  });
  hub.modules.resource.syncSupplies(hub);
  for (const [name, acct, model, fam] of [["pi-1", "acc-a", "acc-a/m1", "fam-a"], ["pi-2", "acc-b", "acc-b/m2", "fam-b"]]) {
    hub.tables.session.add({
      name, role: "build", zone: "core", harness: "pi", account: acct, model, family: fam,
      origin: "hub", person: "user", machine: "here", state: "working", since: hub.now(), moved: hub.now()
    });
  }
  assert.equal(account(hub, "acc-a/m1", { zone: "core" }), undefined, "pi --most 2 blocks across multiple accounts");
  assert.equal(account(hub, "acc-b/m2", { zone: "core" }), undefined, "pi --most 2 blocks second account too");
});

test("Obs1 brief personalization, swarm me, synchronous task.take checkout, task.show checkout, workplace error, and missing-handle hints", async t => {
  const fs = await import("node:fs");
  const { read: accessRead } = await import("../core/access.mjs");
  const { closeWindows, local } = await import("../core/rights.mjs");
  const { format } = await import("../core/answer.mjs");
  const path = await import("node:path");
  const { fixture, add } = await import("./repo-fixture.mjs");
  const hub = kernel(t);
  t.after(() => closeWindows(hub));
  openZone(hub, "core", {}, "user");
  const { user } = await fixture(t, dir => { fs.mkdirSync(path.join(dir, "src"), { recursive: true }); add(dir, "src/a.mjs", "export const x = 1;\n"); });
  await hub.do("repo.set", { words: ["core"], options: { path: user, base: "main" } }, local);
  const req = addTask(hub, { zone: "core", kind: "request", title: "Add conversion", state: "ready" }, "user");
  const tImpl = addTask(hub, { zone: "core", title: "Implement convert", areas: ["src/a.mjs"], state: "ready" }, "user");

  // 1. Brief personalization: never T12/A12/58, real task numbers substituted
  hub.tables.session.add({ name: "kp", role: "plan", state: "working", zone: "core", task: req.id, since: 1, person: "user" });
  hub.tables.post.add({ session: "kp", state: "held", role: "plan", zone: "core", since: 1 });
  const planBrief = hub.modules.context.brief(hub, hub.tables.session.get("kp"));
  assert.match(planBrief, new RegExp("--request T" + req.number));
  assert.doesNotMatch(planBrief, /\bT12\b|\bT5\b|\bA12\b|thread 58|answer 58/);

  hub.tables.session.add({ name: "ka", role: "build", state: "idle", zone: "core", since: 1, person: "user" });
  hub.tables.post.add({ session: "ka", state: "held", role: "build", zone: "core", since: 1 });
  hub.tables.session.add({ name: "kb", role: "build", state: "idle", zone: "core", since: 1, person: "user" });
  hub.tables.post.add({ session: "kb", state: "held", role: "build", zone: "core", since: 1 });
  const ka = { name: "ka", person: "user", role: "build", zone: "core", trust: "swarm", session: "ka" };
  const kb = { name: "kb", person: "user", role: "build", zone: "core", trust: "swarm", session: "kb" };

  // Unassigned brief has no T12
  const idleBrief = hub.modules.context.brief(hub, hub.tables.session.get("ka"));
  assert.doesNotMatch(idleBrief, /\bT12\b|\bA12\b|thread 58/);

  // 2. Synchronous task.take checkout
  const taken = await hub.do("task.take", { words: ["T" + tImpl.number] }, ka);
  assert.equal(taken.id, "T" + tImpl.number);
  assert.ok(taken.checkout && fs.existsSync(taken.checkout), "checkout directory must exist synchronously on task.take return");
  assert.match(taken.say, /Checkout: /);
  assert.match(taken.say, new RegExp("T" + tImpl.number));

  // Build brief after taking task uses real task ID, never T12
  const buildBrief = hub.modules.context.brief(hub, hub.tables.session.get("ka"));
  assert.match(buildBrief, new RegExp("Task: T" + tImpl.number));
  assert.match(buildBrief, new RegExp("swarm task show T" + tImpl.number));
  assert.doesNotMatch(buildBrief, /\bT12\b|\bA12\b|thread 58/);

  // 3. swarm me shows real task ID, checkout, branch, waiting; another agent cannot see ka's cwd
  hub.modules.message.tell(hub, "ka", "Hello ka", { zone: "core" });
  const meKa = accessRead(hub, "me", {}, ka);
  assert.equal(meKa.taskId, "T" + tImpl.number);
  assert.equal(meKa.checkout, taken.checkout);
  assert.equal(meKa.unread, 1);
  assert.ok(meKa.waiting.some(w => w.kind === "unread"));
  const meWords = format(hub.reads.get("me"), meKa, { lang: "en" }).text;
  assert.match(meWords, new RegExp("T" + tImpl.number));
  assert.match(meWords, /Checkout: /);
  assert.match(meWords, /1 unread message/);

  // 4. task.show exposes checkout to task author & owner, hides from other agent
  const shownKa = accessRead(hub, "task", { id: "T" + tImpl.number }, ka);
  assert.equal(shownKa.checkout, taken.checkout);
  assert.match(format(hub.reads.get("task"), shownKa, { lang: "en" }).text, /Checkout: /);
  const shownKb = accessRead(hub, "task", { id: "T" + tImpl.number }, kb);
  assert.equal(shownKb.checkout, undefined, "other agent must not see ka's checkout path");

  // 5. Wrong workplace error names the assigned workplace
  await assert.rejects(
    hub.do("task.hand", { words: ["T" + tImpl.number, "done"], cwd: user }, ka),
    err => err.status === 403 && err.message.includes(taken.checkout)
  );

  // 6. Missing handle errors name the working list command
  assert.throws(() => accessRead(hub, "task", { id: "T999" }, ka), err => err.status === 404 && err.next?.[0] === "swarm task list");
  assert.throws(() => accessRead(hub, "thread", { n: "999" }, ka), err => err.status === 404 && err.next?.[0] === "swarm inbox");
});

test("unassignedReview audit does not log mended=1 or false audit.repeated when no verifier is available, and mends once when one is", async t => {
  const hub = kernel(t);
  hub.setTo("dispatch", true);
  await hub.do("zone.open", { words: ["core"] });
  const task = await hub.do("task.add", { words: ["Verify me"], options: { zone: "core" } });
  hub.tables.task.set(task.id, { state: "verify", proof: "agent", verifier: null, why: null, lacks: null });

  // No verifier offers available -> must return false, log zero mended rows, emit zero audit.repeated
  hub.modules.trouble.audit(hub);
  hub.modules.trouble.audit(hub);
  assert.equal(hub.tables.task.get(task.id).verifier, null);
  assert.equal(hub.store.value("SELECT count(*) FROM audit_history WHERE name='dispatch/unassignedReview'"), 0);
  assert.equal(hub.events.count("kind='audit.repeated'"), 0);

  // Once verifier offers exist, audit assigns a verifier synchronously and records one mend with no repeat
  await testOffers(hub);
  hub.modules.trouble.audit(hub);
  assert.ok(hub.tables.task.get(task.id).verifier, "audit must assign a verifier when capacity exists");
  assert.equal(hub.store.value("SELECT count(*) FROM audit_history WHERE name='dispatch/unassignedReview'"), 1);
  hub.modules.trouble.audit(hub);
  assert.equal(hub.events.count("kind='audit.repeated'"), 0);
});

test("Obs 2: swarm why and dispatch show report real landing blocker (pack sibling / queue) instead of stale signin", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const t1 = addTask(hub, { zone: "core", title: "Impl", state: "ready", pack: "core-pack" }, "user");
  const t2 = addTask(hub, { zone: "core", title: "Docs", state: "verify", pack: "core-pack" }, "user");
  // Simulate stale signin wait before moving into landing
  hub.modules.task.waits(hub, t1, { for: "signin", say: "No agent program is signed in. Run swarm connect." });
  hub.modules.task.move(hub, t1.id, "landing", "hub", {});

  const whyRes = hub.read("why", { what: "task/T" + t1.number }, local);
  assert.equal(whyRes.state, "landing");
  assert.equal(whyRes.for, "pack");
  assert.ok(whyRes.say.includes(`T${t2.number} (verify)`), whyRes.say);
  assert.doesNotMatch(whyRes.say, /signed in|swarm connect/i);

  const dispRes = hub.read("choice", { id: "T" + t1.number }, local);
  assert.equal(dispRes.waits?.for, "pack");
  assert.ok((dispRes.waits?.say ?? "").includes(`T${t2.number} (verify)`), dispRes.waits?.say);
});

test("07 E8 (#36794) syncBlockNotices and clearExplain only mutate notices owned by the local hub", async t => {
  const { syncBlockNotices, clearExplain } = await import("../modules/dispatch/plan.mjs");
  const hub = kernel(t);
  hub.tables.zone.add({ id: "beta", title: "Beta", opened: 1, state: "open" });
  const task = addTask(hub, { id: "beta-1", title: "Remote pair work", state: "ready", zone: "beta" }, "user");
  // Simulate a replicated notice owned by another hub ('main') while this hub's localHubId is 'here'.
  const remoteId = hub.tables.notice.add({
    v: 1, data: {}, rev: 1, type: "news", form: "read", state: "open", hub: "main", zone: "alpha",
    to: ["user"], person: "user", by: "hub", source: "dispatch:signin:user", cause: "dispatch:signin:user",
    about: ["task/alpha-1", "task/" + task.id], count: 1, title: "Remote signin", why: "Remote",
    at: hub.now(), changed: hub.now(), answers: [], trail: [], body: {}
  });
  const remoteBefore = { ...hub.tables.notice.get(remoteId) };

  // syncBlockNotices raises a local notice for 'here' without mutating 'main''s replicated row.
  syncBlockNotices(hub, [{ task, failure: { lasting: true, for: "signin", person: "user", say: "No agent program is signed in. Run swarm connect." } }]);
  assert.deepEqual(hub.tables.notice.get(remoteId).about, remoteBefore.about);
  assert.equal(hub.tables.notice.get(remoteId).title, remoteBefore.title);
  const localNotice = hub.tables.notice.first("WHERE hub = 'here' AND cause = 'dispatch:signin:user' AND state = 'open'");
  assert.ok(localNotice);
  assert.notEqual(localNotice.id, remoteId);

  // clearExplain settles the local notice without touching 'main''s replicated row.
  clearExplain(hub, task.id, "task closed");
  assert.equal(hub.tables.notice.get(localNotice.id).state, "gone");
  assert.equal(hub.tables.notice.get(remoteId).state, "open");
  assert.deepEqual(hub.tables.notice.get(remoteId).about, remoteBefore.about);

  // Scoped syncBlockNotices with empty entries also never settles 'main''s replicated row.
  syncBlockNotices(hub, [], { scoped: true });
  assert.equal(hub.tables.notice.get(remoteId).state, "open");
});

test("S57 (#36908) dropping or clearing the last hold alert schedules dispatch via alert.over without unrelated events", async t => {
  const { addAlert, dropAlert, evaluateAlert } = await import("../modules/alert.mjs");
  const { book } = await import("../modules/usage.mjs");
  const { DAY } = await import("../modules/stats/time.mjs");
  const h = await scheduler(t);
  let now = Date.UTC(2026, 11, 20, 12, 0);
  h.now = () => now;
  openZone(h, "core", {});
  openZone(h, "other", {});
  book(h, { name: "s0", zone: "core" }, [
    { id: "u1", at: now - 1000, zone: "core", model: "opus", input: 100, read: 0, write: 0, output: 100, cost: "2.00", source: "harness" }
  ]);
  const a1 = addAlert(h, { rule: "cost.today > 0.5", zone: "core", then: "hold", why: "cap1" });
  const a2 = addAlert(h, { rule: "cost.today > 1.0", zone: "core", then: "hold", why: "cap2" });
  assert.equal(a1.state, "true");
  assert.equal(a2.state, "true");

  const tCore = addTask(h, { zone: "core", title: "Core held", state: "ready" }, "user");
  const tOther = addTask(h, { zone: "other", title: "Other free", state: "ready" }, "user");
  dispatch(h);
  assert.equal(h.tables.task.get(tOther.id).state, "doing");
  assert.equal(h.tables.task.get(tCore.id).state, "ready");
  assert.equal(h.tables.task.get(tCore.id).waits, "this zone is on hold");

  let dispatchScheduled = 0;
  const origLater = h.later.bind(h);
  h.later = (key, ms, fn) => {
    if (key === "dispatch" && fn) dispatchScheduled++;
    return origLater(key, ms, fn);
  };

  // Dropping the first hold alert emits alert.over and schedules dispatch, but core stays held by a2.
  h.later("dispatch");
  dispatchScheduled = 0;
  dropAlert(h, { id: a1.id, why: "drop1" });
  assert.ok(dispatchScheduled >= 1, "alert.over must schedule dispatch");
  h.later("dispatch");
  dispatch(h);
  assert.equal(h.tables.task.get(tCore.id).state, "ready");
  assert.equal(h.tables.task.get(tCore.id).waits, "this zone is on hold");

  // Dropping the last hold alert emits alert.over and schedules dispatch -> core task dispatches.
  dispatchScheduled = 0;
  dropAlert(h, { id: a2.id, why: "drop2" });
  assert.ok(dispatchScheduled >= 1, "dropping last hold alert must schedule dispatch");
  h.later("dispatch");
  dispatch(h);
  assert.equal(h.tables.task.get(tCore.id).state, "doing");

  // Natural clearing (evaluateAlert -> quiet -> alert.over) and global hold alert drop also wake dispatch.
  const a3 = addAlert(h, { rule: "cost.today > 0.5", zone: "core", then: "hold", why: "auto-clear" });
  const tCore2 = addTask(h, { zone: "core", title: "Core auto-clear", state: "ready" }, "user");
  dispatch(h);
  assert.equal(h.tables.task.get(tCore2.id).state, "ready");
  assert.equal(h.tables.task.get(tCore2.id).waits, "this zone is on hold");
  h.later("dispatch");
  dispatchScheduled = 0;
  now += DAY;
  const cleared = evaluateAlert(h, h.store.get("SELECT * FROM alert WHERE id = ?", a3.id));
  assert.equal(cleared.state, "quiet");
  assert.ok(dispatchScheduled >= 1, "natural alert.over must schedule dispatch");
  h.later("dispatch");
  dispatch(h);
  assert.equal(h.tables.task.get(tCore2.id).state, "doing");

  // Global hold alert (zone: null) drop also wakes dispatch across zones.
  book(h, { name: "s1", zone: "core" }, [
    { id: "u2", at: now - 1000, zone: "core", model: "opus", input: 100, read: 0, write: 0, output: 100, cost: "2.00", source: "harness" }
  ]);
  const aGlobal = addAlert(h, { rule: "cost.today > 0.5", zone: null, then: "hold", why: "global cap" });
  const tGlobal = addTask(h, { zone: "other", title: "Global held", state: "ready" }, "user");
  dispatch(h);
  assert.equal(h.tables.task.get(tGlobal.id).state, "ready");
  h.later("dispatch");
  dispatchScheduled = 0;
  dropAlert(h, { id: aGlobal.id, why: "lift global" });
  assert.ok(dispatchScheduled >= 1, "global alert.over must schedule dispatch");
  h.later("dispatch");
  dispatch(h);
  assert.equal(h.tables.task.get(tGlobal.id).state, "doing");
});

test("dispatch caps queue(hub) and shared block notice about lists at scale and avoids redundant queue touches", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  await report(hub, { cores: 4, memory: 8, free: 4, disk: 20, has: ["git"] });
  hub.setTo("dispatch", true);
  const now = hub.now();
  hub.store.tx(() => {
    hub.store.run(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<=150)
      INSERT INTO task(id, number, kind, zone, title, state, priority, size, by, created, changed)
      SELECT 'cap-'||n, n, 'build', 'core', 'Task '||n, 'ready', 2, 'M', 'user', ?+n, ?+n FROM ids`, now, now);
  });
  dispatch(hub);
  const ownerQueue = hub.modules.dispatch.queue(hub);
  assert.equal(ownerQueue.length, 100, "owner queue(hub) must be capped at 100");
  const notices = hub.tables.notice.all("WHERE state='open' AND source LIKE 'dispatch:%'");
  assert.ok(notices.length >= 1, "must raise shared dispatch block notice");
  assert.ok((notices[0].about?.length ?? 0) <= 100, "shared dispatch notice about must be capped at 100");

  // Re-running dispatch with unchanged state must not touch queue/now or rewrite the notice.
  let queueTouches = 0;
  const off = hub.listen(({ refs }) => { if (refs.has("queue/now")) queueTouches++; });
  const revBefore = hub.tables.notice.get(notices[0].id).rev;
  dispatch(hub);
  off();
  assert.equal(queueTouches, 0, "unchanged dispatch pass must not re-touch queue/now");
  assert.equal(hub.tables.notice.get(notices[0].id).rev, revBefore, "unchanged dispatch pass must not rewrite notice");
});

test("H3 model degradation alarms are exposed from history(), deduplicated, emitted, and sent to lead", async t => {
  const { history } = await import("../modules/dispatch/plan.mjs");
  const h = kernel(t);
  h.now = () => 1_800_000_000_000;
  person(h, "chief", { role: "lead" });
  const baseAt = h.now() - 1_000_000;
  // 14 historical first-pass successes followed by 8 consecutive failures (retries > 0) for opus
  for (let i = 0; i < 22; i++) {
    const author = person(h, "opus-worker-" + i, { model: "opus", account: "anthropic-1", ended: baseAt + i * 10000 });
    const finished = baseAt + i * 10000;
    addTask(h, {
      title: "Task " + i, zone: "core", state: "done", class: "hard",
      owner: author.name, tries: i < 14 ? 0 : 1,
      spec: { verdict: { passed: true } },
      started: finished - 5000, finished
    }, "user");
  }
  const hist = history(h);
  assert.ok(hist.alarms.length >= 1, "history() must expose model degradation alarms");
  assert.equal(hist.alarms[0].model, "opus");
  assert.equal(hist.alarms[0].n, 8);

  h.modules.learn.modelAlarms(h, hist.alarms);
  // Second call must deduplicate by (model, at)
  h.modules.learn.modelAlarms(h, hist.alarms);

  const adviceEvents = h.events.all("WHERE kind='advice.model'");
  const degradedEvents = h.events.all("WHERE kind='model.degraded'");
  assert.equal(adviceEvents.length, 1);
  assert.equal(degradedEvents.length, 1);
  assert.match(adviceEvents[0].text, /opus passed first time in only \d+ of the last 8 tasks, down from \d+%/);

  const leadMessages = h.tables.message.all("WHERE sender='hub' AND text LIKE '%passed first time in only%'");
  assert.equal(leadMessages.length, 1);
  assert.ok(leadMessages[0].text.includes("opus passed first time in only"));
});
