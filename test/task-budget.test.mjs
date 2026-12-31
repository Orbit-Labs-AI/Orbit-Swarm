import { kernel } from "./kernel.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addTask, task } from "../modules/task.mjs";
import { book } from "../modules/usage.mjs";

function board(t) {
  const hub = kernel(t);
  function add(id, parent, cost, kind = "build") {
    return addTask(hub, { id, title: id, parent, kind, zone: "core", state: parent ? "ready" : "doing",
      spec: cost ? { limits: { budget: { cost } } } : {} }, "user");
  }
  add("request", null, 5, "request");
  add("first", "request", 4);
  add("second", "request");
  const reserve = (id, lease, dollars) => hub.tx(() => {
    const result = task.budget(hub, id, { lease, allot: { dollars } });
    if (!result.ok) return false;
    const row = hub.tables.lease.get(lease);
    if (row) hub.tables.lease.set(lease, { allot: { dollars } });
    else hub.tables.lease.add({ id: lease, node: "here", what: "work", request: {}, digest: lease, takes: {}, task: id,
      zone: "core", person: "user", epoch: [1, 1], state: "asked", ahead: 0, asked: hub.now(), allot: { dollars } });
    return true;
  });
  const spend = (task, cost, id = "one") => book(hub, { name: "worker", task, zone: "core" },
    [{ id, at: hub.now(), input: 5, write: 2, read: 20, output: 1, cost }]);
  return { hub, reserve, spend };
}

test("S10 request and leaf caps apply together to simultaneous starts, silent leases, renewals and bookings", async t => {
  const { hub, reserve, spend } = board(t);
  const accepted = await Promise.all(Array.from({ length: 10 }, (_, n) => Promise.resolve().then(() => reserve("first", "l" + n, 1))));
  assert.equal(accepted.filter(Boolean).length, 4);
  assert.equal(reserve("second", "helper", 1), true);
  assert.equal(reserve("second", "helper", 1), true);
  assert.equal(reserve("second", "helper", 1.01), false);
  hub.tables.lease.set("helper", { state: "silent", used: { dollars: .8 } });
  spend("second", .8);
  spend("second", .8);
  const { spent, reserved } = task.budget(hub, "request").limits[0];
  assert.equal(spent.cost, .8);
  assert.equal(spent.tokens, 8);
  assert.equal(reserved.cost, 4.2);
  assert.equal(reserve("second", "late", .2), false);
  hub.tables.lease.set("helper", { ended: hub.now() });
  assert.equal(reserve("second", "late", .2), true);
  assert.equal(reserve("second", "late", .200000001), false);
});

test("S10 unpriced work is not free; warn once, then hold when no ready task fits the remaining scope", t => {
  const { hub, spend } = board(t);
  assert.equal(task.budget(hub, "second", { allot: { tokens: 7 } }).ok, false);
  spend("second", 4.1);
  const estimates = new Map([["first", { dollars: 1.2 }], ["second", { dollars: 1.3 }]]);
  const check = () => hub.tx(() => task.settle(hub, "request", estimates));
  check();
  check();
  assert.equal(hub.tables.task.get("request").state, "held");
  const events = hub.history("WHERE ref = 'task/request' AND kind = 'task.spent'");
  assert.deepEqual(events.map(e => e.data.stage), ["near", "full"]);
  assert.equal(events[0].data.cost, 4.1);
  assert.equal(task.startable(hub).length, 0);
});

test("S10 an active reservation prevents premature closure and an affordable sibling can still start", t => {
  const { hub, reserve, spend } = board(t);
  spend("second", 4.1);
  const check = () => hub.tx(() => task.settle(hub, "request", new Map([["first", { dollars: .4 }], ["second", { dollars: 1.5 }]])));
  check();
  assert.equal(hub.tables.task.get("request").state, "doing");
  assert.equal(reserve("first", "first-1", .7), true);
  check();
  assert.equal(hub.tables.task.get("request").state, "doing");
});

test("S10 real usage bookings wake the budget once, freeze on exhaustion and release after a raise", async t => {
  const { hub, spend } = board(t);
  const state = () => hub.tables.task.get("request").state;
  const stages = () => hub.history("WHERE ref='task/request' AND kind='task.spent' ORDER BY seq").map(e => e.data.stage);
  spend("second", 4);
  spend("second", 4);
  assert.deepEqual(stages(), ["near"]);
  assert.equal(state(), "doing");
  spend("second", 1, "next");
  assert.equal(state(), "held");
  assert.deepEqual(stages(), ["near", "full"]);
  await hub.do("task.set", { words: ["request"], options: { line: ["budget: $8"] } });
  assert.equal(state(), "doing");
  assert.equal(task.budget(hub, "second", { allot: { dollars: 1 } }).ok, true);
});

test("resting leases release unspent allotment and cold-start priors do not emit forecast near 0% usage", t => {
  const { hub, reserve, spend } = board(t);
  assert.equal(reserve("first", "l-rest", 4), true);
  hub.tables.lease.set("l-rest", { why: "rest", used: { dollars: 0.01, pendingTokens: 120 } });
  const limits = task.budget(hub, "first").limits[0];
  assert.equal(limits.reserved.cost, 0);
  assert.equal(limits.reserved.tokens, 120);
  assert.equal(reserve("first", "l-next", 3.5), true);

  // Near 0% spend must not fire a cold-start forecast warning
  hub.tables.lease.set("l-next", { ended: hub.now() });
  spend("second", 0.01, "tiny");
  hub.tx(() => task.settle(hub, "request", new Map([["first", { dollars: 8 }]])));
  assert.equal(hub.history("WHERE ref='task/request' AND kind='task.spent'").length, 0);

  // Once real spend reaches >= 20% and remaining work still exceeds left, forecast fires
  spend("second", 1.2, "real");
  hub.tx(() => task.settle(hub, "request", new Map([["first", { dollars: 4 }]])));
  assert.deepEqual(hub.history("WHERE ref='task/request' AND kind='task.spent'").map(e => e.data.stage), ["forecast"]);
});
