import { kernel, person } from "./kernel.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { addTask, move, task } from "../modules/task.mjs";

function example(t, limits) {
  const hub = kernel(t);
  person(hub, "writer");
  const { id } = addTask(hub, { zone: "core", title: "Improve", owner: "writer", state: "verify", spec: { limits } }, "user");
  const finish = (how, facts, result = {}) => hub.tx(() => task.close(hub, id, how, facts, [], result));
  const row = () => hub.tables.task.get(id);
  const round = (how, n, met = true) => {
    const { round, spec } = row();
    move(hub, id, "verify", "writer", { spec: { ...spec, commit: "commit-" + round } });
    finish(how, { n: { value: n }, met, score: met ? 1 : 0 }, { round });
    return row();
  };
  return { hub, id, round, row, finish };
}

test("C4 records a lifetime round once, chooses only a qualifying result, and starts a new series on reopen", t => {
  const { hub, id, round, row, finish } = example(t, { most: 3, best: "n.value" });
  assert.equal(round("again", 8, false).state, "doing");
  assert.equal(round("again", 2).round, 3);
  finish("enough", { met: true }, { round: 1 });
  assert.equal(row().state, "doing");
  assert.equal(round("enough", 3).state, "done");
  assert.equal(row().spec.commit, "commit-3");
  finish("enough", { met: true }, { round: 3 });
  const all = () => hub.read("task", { id, rounds: "all" }).rounds;
  assert.deepEqual(all().map(r => [r.n, r.why]), [[1, "fault"], [2, "until"], [3, null]]);
  assert.equal(hub.read("task", { id }).rounds, undefined);
  task.reopen(hub, id, "user", "new series");
  assert.equal(row().round, 4);
  assert.equal(row().tries, 0);
  assert.equal(round("enough", 1).spec.commit, "commit-4");
  assert.equal(all().length, 4);
});

test("C4 at the limit accept needs a qualified round and hold or drop overrides ranking", t => {
  for (const action of ["hold", "drop", "accept"]) {
    const { round } = example(t, { most: 2, else: action, best: "-n.value" });
    round("again", 1900);
    const final = round("again", 2500);
    assert.equal(final.state, { hold: "held", drop: "dropped", accept: "done" }[action]);
    if (action === "accept") assert.equal(final.spec.commit, "commit-1");
  }
  const failed = example(t, { most: 1, else: "accept" });
  assert.equal(failed.round("again", 99, false).state, "held");
});

test("C4 missing rank data and undecidable results hold instead of offering a new round", t => {
  const { row, finish } = example(t, { best: "speed.p95" });
  finish("enough", { met: true });
  assert.equal(row().state, "held");
  const other = example(t, { most: 5 });
  other.finish("undecided", {});
  assert.equal(other.row().state, "held");
});

test("C6 epochs are independent active slots; a new home fences even a higher old count", t => {
  const hub = kernel(t);
  const { id } = addTask(hub, { zone: "core", title: "Test" }, "user");
  person(hub, "writer");
  person(hub, "tester", { role: "verify" });
  const give = (what, session) => hub.tx(() => task.give(hub, { what, task: id, person: "user" }, { session }));
  const work = give("work", "writer");
  move(hub, id, "verify", "writer");
  const verify = give("verify", "tester");
  assert.deepEqual(verify, [work[0], work[1] + 1]);
  const row = () => hub.tables.task.get(id);
  assert.deepEqual(row().given, { work, verify });
  hub.tx(() => task.close(hub, id, "enough", { met: true }, [], { round: 1, epoch: [verify[0] - 1, 10000] }));
  assert.equal(row().state, "verify");
  hub.tx(() => task.close(hub, id, "enough", { met: true }, [], { round: 1, epoch: verify }));
  assert.equal(row().state, "done");
  assert.deepEqual(row().given, {});
});

test("C5 a module with no remaining result is held instead of delivering nothing", t => {
  const hub = kernel(t);
  const root = addTask(hub, { zone: "core", title: "Whole", kind: "module", state: "doing" }, "user");
  const part = addTask(hub, { zone: "core", title: "Part", parent: root.id }, "user");
  move(hub, part.id, "dropped", "user");
  assert.equal(hub.tables.task.get(root.id).state, "held");
});

test("C5 waiting or held modules block every part; starting the module wakes its leaves", t => {
  const hub = kernel(t);
  const module = addTask(hub, { kind: "module", zone: "core", title: "Whole", state: "waiting" }, "user");
  const add = () => addTask(hub, { title: "Part", zone: "core", parent: module.id }, "user");
  const first = add();
  assert.equal(first.state, "waiting");
  move(hub, module.id, "held", "user");
  const second = add();
  assert.equal(second.state, "waiting");
  assert.equal(task.startable(hub).length, 0);
  move(hub, module.id, "doing", "user");
  assert.equal(task.startable(hub).length, 2);
  move(hub, module.id, "held", "user");
  assert.equal(task.startable(hub).length, 0);
});

test("S12 identical faults ignore paths, numbers and times but planned rounds do not count", t => {
  for (const model of ["opus", null]) {
    const { hub, id, row, finish } = example(t, { most: 5 });
    hub.tables.task.set(id, { model });
    const fail = n => finish("again", { met: false, output: "failed /src/v" + n + "/a.mjs at 10:0" + n }, { round: n });
    fail(1);
    assert.equal(row().state, "doing");
    move(hub, id, "verify", "writer");
    finish("again", { met: true, score: 1 }, { round: 2 });
    assert.equal(row().state, "doing");
    move(hub, id, "verify", "writer");
    fail(3);
    if (model) {
      assert.equal(row().state, "held");
      assert.equal(row().model, "opus");
    } else {
      assert.equal(row().state, "ready");
      assert.equal(row().owner, null);
      assert.ok(row().spec.apart.families.length);
      move(hub, id, "verify", "other");
      fail(4);
      assert.equal(row().state, "held");
    }
  }
});

test("C6 references wake a start guard in both directions, without a timer poll", async t => {
  const hub = kernel(t);
  const source = addTask(hub, { title: "Measure", zone: "core" }, "user");
  await hub.do("task.add", { words: ["Tune"], options: { zone: "core", line: ["when: T1.score < 80%"], done: ["Retest"] } });
  const state = () => hub.tables.task.first("WHERE number=2").state;
  assert.equal(state(), "waiting");
  move(hub, source.id, "doing", "user", { score: .5 });
  assert.equal(state(), "ready");
  move(hub, source.id, "verify", "user", { score: .95 });
  assert.equal(state(), "waiting");
});

test("S12 a quiet worker is asked once, pauses do not count and a new step cancels reassignment", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hub = kernel(t);
  let time = hub.now();
  hub.now = hub.clock.steady = () => time;
  const advance = minutes => { time += minutes * 60000; t.mock.timers.tick(minutes * 60000); };
  const actor = person(hub, "worker", { state: "working" });
  const { id } = addTask(hub, { zone: "core", title: "Work" }, "user");
  hub.tx(() => task.give(hub, { task: id, what: "work" }, { session: actor.name }));
  advance(10);
  task.waits(hub, id, { for: "person", say: "approval" });
  advance(90);
  assert.equal(hub.events.count("kind='task.stuck'"), 0);
  task.waits(hub, id, null);
  advance(10);
  assert.equal(hub.events.count("kind='task.stuck'"), 1);
  hub.tables.session.set(actor.name, { stepAt: hub.now() + 1 });
  advance(10);
  assert.equal(hub.tables.task.get(id).state, "doing");
  assert.equal(hub.events.count("kind='task.stuck'"), 1);
});

test("C4 C6 returning to the active author renews work after verification and fences the previous hand-in", async t => {
  const hub = kernel(t);
  const { checkReceipt } = await import("../modules/task/save.mjs");
  const owner = person(hub, "author"), tester = person(hub, "checker", { role: "verify" });
  const { id } = addTask(hub, { title: "Try again", zone: "core" }, "user");
  const original = hub.tx(() => task.give(hub, { task: id, what: "work" }, { session: owner.name }));
  move(hub, id, "verify", owner.name);
  const reviewed = hub.tx(() => task.give(hub, { task: id, what: "verify" }, { session: tester.name }));
  const row = hub.tx(() => task.close(hub, id, "again", { met: false, score: 0 }, ["unit failed"]));
  assert.equal(row.owner, owner.name);
  assert.equal(row.state, "doing");
  assert.deepEqual(row.given, { work: [reviewed[0], reviewed[1] + 1] });
  assert.deepEqual(row.epoch, row.given.work);
  assert.throws(() => checkReceipt(hub, id, owner.name, { hand: { round: 1, epoch: original } }), /stale/);
  assert.throws(() => checkReceipt(hub, id, owner.name, { hand: { round: 2, epoch: original } }), /stale/);
  checkReceipt(hub, id, owner.name, { hand: { round: 2, epoch: row.epoch } });
});
