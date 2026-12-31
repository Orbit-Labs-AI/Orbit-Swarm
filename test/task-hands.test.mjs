import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, person } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { load, move, startable, task } from "../modules/task.mjs";

const book = "# Search\n## core: Kernel\n### index: Build the index\nareas: src/index\nhands: 3, best\nbest: speed.value\ndone: speed: how fast";

function race(t, source = book) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hub = kernel(t);
  let now = hub.now();
  hub.now = () => now;
  const advance = ms => { now += ms; t.mock.timers.tick(ms); };
  const agents = ["first", "second", "third"];
  for (const name of agents) person(hub, name);
  hub.tx(() => load(hub, source, local));
  const parent = () => hub.tables.task.get("index");
  const parts = () => hub.tables.task.all("WHERE parent='index' ORDER BY number");
  const start = i => hub.tx(() => task.give(hub, { what: "work", task: parts()[i].id }, { session: agents[i] }));
  const pass = (i, score) => hub.tx(() => {
    const part = parts()[i];
    move(hub, part.id, "verify", agents[i], { spec: { ...part.spec, commit: "revision-" + i } });
    task.close(hub, part.id, "enough", { met: true, score: 1, speed: { value: score } }, []);
  });
  return { hub, advance, parent, parts, start, pass };
}

test("C6 three rival hands have distinct branches; ties use pass order and only the module delivers", t => {
  const { parent, parts, start, pass, hub } = race(t);
  assert.equal(parts().length, 3);
  assert.equal(new Set(parts().map(p => p.branch)).size, 3);
  start(0);
  assert.equal(startable(hub).length, 2);
  start(1);
  start(2);
  pass(1, 5);
  pass(0, 5);
  pass(2, 3);
  assert.equal(parent().state, "done");
  assert.equal(parent().spec.commit, "revision-1");
  assert.deepEqual(parts().map(t => t.state), ["dropped", "done", "dropped"]);
  assert.equal(hub.events.count("kind='task.landing'"), 0);
  assert.equal(hub.events.count("kind='task.round'"), 3);
});

test("C6 a late rival has its own quarter hour and restart does not extend it", t => {
  const { hub, parent, parts, start, pass, advance } = race(t);
  start(0);
  advance(120000);
  pass(0, 9);
  assert.equal(parent().spec.rivalDue[parts()[1].id], null);
  advance(180000);
  start(1);
  const expires = hub.now() + 900000;
  move(hub, parts()[2].id, "dropped", "user");
  assert.equal(parent().spec.rivalDue[parts()[1].id], expires);
  advance(600000);
  task.start(hub);
  assert.equal(parent().spec.rivalDue[parts()[1].id], expires);
  advance(299999);
  assert.equal(parent().state, "doing");
  advance(1);
  assert.equal(parent().state, "done");
  assert.equal(parts()[1].state, "dropped");
  assert.deepEqual(parts()[1].given, {});
  task.close(hub, parts()[1].id, "enough", { met: true, score: 1, speed: { value: 12 } }, []);
  assert.equal(parent().spec.commit, "revision-0");
});

test("C6 a race without a pass resolves immediately when every hand withdraws", t => {
  const { hub, parent, parts } = race(t, book + "\nelse: drop");
  assert.equal(parts().length, 3);
  for (const part of parts()) move(hub, part.id, "held", "user");
  assert.equal(parent().state, "dropped");
});
