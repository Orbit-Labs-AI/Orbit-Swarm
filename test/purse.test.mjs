import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { report, reserve, release } from "../modules/resource.mjs";
import { daily } from "../modules/dispatch/day.mjs";
import { fits, allot, budgetWait, renew, settle } from "../modules/dispatch/purse.mjs";
import { start } from "../modules/dispatch/wire.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";

const level = { limit: { cost: 5, tokens: 1000 }, spent: { cost: 1, tokens: 100 }, reserved: { cost: 2, tokens: 100 } };

test("S10 malformed daily limits cannot reach the leader's capacity reports", async t => {
  const h = kernel(t);
  await assert.rejects(h.do("set", { words: ["dayBudget", "unlimited"] }), { status: 400 });
  assert.equal(h.setting("dayBudget"), "");
  await h.do("set", { words: ["dayBudget", '"$40"'] });
  assert.equal(h.setting("dayBudget"), "$40");
  await h.do("set", { words: ["dayBudget", '""'] });
  assert.equal(h.setting("dayBudget"), "");
});

test("S65 the line that has to be raised is named: that of the day, which ends by itself at midnight, or that of the work", t => {
  const h = kernel(t), line = (spent, more) => ({ limit: { cost: 5 }, spent: { cost: spent }, reserved: {}, unknown: {}, ...more }), need = { dollars: 1, tokens: 1000, hours: 1 };
  const work = line(0), spent = line(5), day = line(5, { daily: true }), why = levels => budgetWait(h, {}, levels, [need]);
  assert.deepEqual([[work, day], [day], [spent], [spent, day]].map(levels => why(levels).for), ["day", "day", "budget", "budget"]);
  assert.match(why([work, day]).say, /^the day's budget is used up until \d{4}-\d\d-\d\d 00:00$/);
});

test("S10 allotments intersect every unit and scope, including emergency and finishing reserves", () => {
  assert.ok(fits([level], { dollars: 1.5, tokens: 700 }));
  assert.ok(!fits([level], { dollars: 1.51, tokens: 700 }));
  assert.ok(!fits([level], { dollars: 1, tokens: 701 }));
  assert.ok(fits([level], { dollars: 2, tokens: 800 }, { what: "verify" }));
  assert.ok(!fits([level], { dollars: 2.01, tokens: 800 }, { what: "verify", priority: 0 }));
  const day = { daily: true, limit: { cost: 1 } };
  assert.ok(!fits([day], { dollars: .96 }));
  assert.ok(fits([day], { dollars: .96 }, { priority: 0 }));
  assert.ok(!fits([day], { dollars: 1.01 }, { what: "lead" }));
  assert.deepEqual(allot([level], { dollars: 1, tokens: 90 }), { dollars: 1.5, tokens: 135 });
  assert.equal(allot([level], { tokens: 50 }), null);
  assert.equal(allot([day], { dollars: 2 }, { turn: { dollars: 1 } }), null);
});

test("S10 older usage without a payer follows its task and otherwise charges the owner", async t => {
  const h = kernel(t);
  await report(h, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 70, totalDisk: 80 });
  h.setTo("dayBudget", "$1");
  h.modules.usage.book(h, "reviewer", [{ at: h.now(), input: 4, write: 0, output: 2, read: 0, cost: .8 }]);
  h.store.run("UPDATE usage SET person=NULL");
  const ask = { person: "user", what: "work", expected: { dollars: .4 } };
  assert.equal(reserve(h, ask).why, "budget exhausted");
  const task = addTask(h, { zone: "core", title: "Member work", person: "alice" }, "user");
  h.store.run("UPDATE usage SET task=?", task.id);
  assert.ok(reserve(h, ask).held);
});

test("S10 a priced small job fits the remaining cents, but a declared dear turn stays binding", () => {
  const tail = { daily: true, limit: { cost: 3 }, spent: { cost: 2.80 } };
  assert.deepEqual(allot([tail], { dollars: .02 }), { dollars: .03 });
  assert.equal(allot([tail], { dollars: .02 }, { turn: { dollars: .1 } }), null);
});

test("S10 a cash overrun blocks paid work, not a free local landing check", async t => {
  const h = kernel(t);
  await report(h, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 70, totalDisk: 80 });
  h.setTo("dayBudget", "$1");
  const task = addTask(h, { title: "Check", zone: "core", budget: { cost: 1 } }, "user");
  h.modules.usage.book(h, "prior", [{ at: h.now(), person: "user", task: task.id, cost: 1.25, input: 1, output: 0, read: 0, write: 0 }]);
  const args = { what: "land", task: task.id, zone: "core", person: "user", expected: { dollars: .01 } };
  assert.equal(reserve(h, { ...args, paid: true }).why, "budget exhausted");
  assert.ok(reserve(h, args).held);
});

test("S10 restarting releases the unstarted lease of a closed session, not an active one", async t => {
  const h = kernel(t);
  await report(h, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 70, totalDisk: 80 });
  const ids = ["finished", "running"].map((name, index) => {
    h.tables.session.add({ name, hub: "here", role: "build", state: index ? "working" : "closed",
      ended: index ? null : h.now(), since: h.now(), origin: "hub" });
    return reserve(h, { person: "user", what: "work", session: name }).id;
  });
  start(h);
  assert.equal(h.tables.lease.get(ids[0]).state, "ended");
  assert.equal(h.tables.lease.get(ids[1]).state, "held");
});

test("S107 repair leases share one first-day dollar or a tenth of the prior week's daily tokens", async t => {
  const h = kernel(t);
  h.setTo("tz", "UTC");
  h.now = () => Date.UTC(2026, 2, 1, 12);
  await report(h, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 70, totalDisk: 80 });
  const work = addTask(h, { zone: "core", title: "Repair", kind: "fix", spec: { trouble: 7 } }, "user");
  const ask = { what: "repair", task: work.id, zone: "core", person: "user", priority: 0,
    expected: { dollars: .8, tokens: 700 }, epoch: [1,1] };
  const grant = reserve(h, ask);
  assert.equal(h.tables.lease.get(grant.id).allot.dollars, 1);
  assert.equal(reserve(h, ask).why, "budget exhausted");
  await release(h, grant.id, { clean: true, used: { dollars: .2, tokens: 100 } });
  assert.equal(reserve(h, ask).why, "budget exhausted");
  h.modules.usage.book(h, { name: "history", person: "user" }, [
    { at: h.now() - 86_400_000, input: 70_000, output: 0, read: 0, write: 0, cost: 0.02 }
  ]);
  const second = reserve(h, ask);
  assert.equal(h.tables.lease.get(second.id).allot.tokens, 900);
  assert.equal(reserve(h, ask).why, "budget exhausted");
  await release(h, second.id, { clean: true, used: { dollars: .05, tokens: 900 } });
  assert.equal(reserve(h, ask).why, "budget exhausted");
});

for (const history of [0, 70_000]) test("S107 a zero-dollar subscription cannot bypass a spent allowance with history " + history, async t => {
  const h = kernel(t);
  await report(h, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 70, totalDisk: 80 });
  if (history) h.modules.usage.book(h, { name: "history", person: "user" },
    [{ at: h.now() - 86_400_000, input: history, output: 0, read: 0, write: 0, cost: 0 }]);
  const work = addTask(h, { zone: "core", title: "Repair", kind: "fix", spec: { trouble: 9 } }, "user");
  const ask = { what: "repair", task: work.id, zone: "core", person: "user", priority: 0,
    expected: { dollars: 0, tokens: 1000 }, epoch: [1,1] };
  const first = reserve(h, ask);
  assert.ok(first.held);
  await release(h, first.id, { clean: true, used: ask.expected });
  assert.equal(reserve(h, ask).why, "budget exhausted");
});

test("S107 queued repairs reserve the single attempt before execution", async t => {
  const h = kernel(t);
  await report(h, { cores: 1, cpu: 0, memory: 4, free: 4, disk: 70, totalDisk: 80 });
  const task = addTask(h, { zone: "core", title: "Repair", kind: "fix", spec: { trouble: 9 } }, "user");
  const work = { zone: "core", person: "user", cores: 1, memory: 2, epoch: [1,1] };
  assert.ok(reserve(h, { ...work, what: "work" }).held);
  const ask = { ...work, what: "repair", priority: 0, queue: true, task: task.id, expected: { dollars: .4, tokens: 700 } };
  assert.ok(reserve(h, ask).wait);
  assert.equal(reserve(h, ask).why, "budget exhausted");
});

test("S10 day limits split both UTC boundary buckets at local midnight", t => {
  const h = kernel(t), midnight = Date.parse("2026-06-01T18:30:00Z");
  h.setTo("tz", "Asia/Kolkata");
  h.now = () => midnight + 900_000;
  const row = { person: "user", zone: "core", request: {} };
  const item = (at, cost) => ({ at, ...row, cost, input: 10, output: 2, read: 7, write: 1 });
  h.modules.usage.book(h, "worker", [
    item(midnight - 1, 8), item(h.now(), 9.5), item(midnight + 86_400_000 - 1, .2), item(midnight + 86_400_000, 4)
  ]);
  h.setTo("dayBudget", "$10");
  assert.equal(daily(h, row)[0].spent.dollars, 9.7);
  assert.equal(fits(daily(h, row), { dollars: .1 }), false);
  h.setTo("dayBudget", "100 tokens");
  assert.equal(daily(h, row)[0].spent.tokens, 26);
});

test("S10 leases cross midnight and reserve their remainder against the new local day", async t => {
  const h = kernel(t);
  h.setTo("tz", "Asia/Shanghai");
  const midnight = Date.UTC(2026, 2, 1, 16);
  let now = midnight - 30_000;
  h.now = () => now;
  await report(h, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 70, totalDisk: 80 });
  const req = { person: "user", what: "work", expected: { dollars: 1 }, turn: { dollars: 1 }, epoch: [1,1] };
  const free = reserve(h, req);
  h.setTo("dayBudget", "$2");
  const held = reserve(h, req);
  now += 60_000;
  const update = { id: held.id, epoch: req.epoch, seq: 1, used: { dollars: .5 } };
  assert.deepEqual(renew(h, update).allot, { dollars: 1.5 });
  assert.equal(reserve(h, req).held, undefined);
  assert.deepEqual(renew(h, update).allot, { dollars: 1.5 });
  renew(h, { ...update, seq: 2, used: { dollars: .75 } });
  assert.equal(h.store.value("SELECT sum(cost) FROM usage WHERE hour>=?", midnight), .75);
  await release(h, held.id, { clean: true, used: { dollars: .85 } });
  assert.equal(daily(h, req)[0].spent.dollars, .85);
  h.setTo("dayBudget", "");
  now += 86_400_000;
  assert.deepEqual(renew(h, { ...update, id: free.id, used: {} }).allot, {});
});

test("S10 four simultaneous requests, duplicate renewals, stale epochs and silent spend stay within five dollars", async t => {
  const hub = kernel(t);
  hub.setTo("dayBudget", "$5");
  await report(hub, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 70, totalDisk: 80 });
  const request = { person: "user", what: "work", expected: { dollars: .75 }, epoch: [1,1] };
  const ids = Array.from({ length: 4 }, () => reserve(hub, request).id);
  const sum = () => hub.tables.lease.all("WHERE ended IS NULL").reduce((s, l) => s + l.allot.dollars, 0);
  assert.equal(sum(), 4.5);
  assert.ok(!reserve(hub, { ...request, what: "lead", expected: { dollars: 1 }, turn: { dollars: .6 } }).held);
  assert.equal(reserve(hub, { ...request, expected: {} }).held, undefined);
  hub.tables.lease.set(ids[3], { state: "silent" });
  const message = { id: ids[0], epoch: [1,1], seq: 1, used: { dollars: .9 } };
  assert.ok(renew(hub, { ...message, epoch: [1,2] }).stop);
  const first = renew(hub, message);
  assert.deepEqual(renew(hub, message), first);
  assert.equal(hub.tables.lease.get(ids[0]).used.dollars, .9);
  assert.equal(sum(), 4.5);
  assert.equal(hub.store.value("SELECT count(*) FROM usage_seen"), 1);
  await release(hub, ids[1], { clean: true, used: { dollars: .2 } });
  const next = renew(hub, { ...message, seq: 2 });
  assert.ok(next.allot.dollars > 1.125);
  assert.deepEqual(renew(hub, { ...message, seq: 2 }), next);
  assert.ok(sum() + .2 <= 4.75);
  assert.equal(hub.store.value("SELECT count(*) FROM usage_seen"), 2);
});

test("S10 daily token budget counts unbilled pendingTokens on active and ended leases", async t => {
  const h = kernel(t);
  openZone(h, "core", {});
  h.setTo("dayBudget", "1000 tokens");
  await report(h, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 70, totalDisk: 80 });
  const tk = h.tx(() => addTask(h, { zone: "core", title: "Budgeted", spec: { budget: { dollars: 10 } } }, "user"));
  const l1 = reserve(h, { person: "user", task: tk.id, zone: "core", what: "work", cores: 1, memory: 2, expected: { dollars: 1, tokens: 600 }, turn: { tokens: 600 } });
  h.tx(() => settle(h, h.tables.lease.get(l1.id), { tokens: 900 }));
  assert.equal(h.tables.lease.get(l1.id).used.pendingTokens, 900);
  const l2 = reserve(h, { person: "user", what: "work", cores: 1, memory: 2, expected: { dollars: 1, tokens: 500 }, turn: { tokens: 500 } });
  assert.equal(l2.held, undefined);
  assert.equal(l2.why, "budget exhausted");
  await release(h, l1.id, { clean: true });
  const l3 = reserve(h, { person: "user", what: "work", cores: 1, memory: 2, expected: { dollars: 1, tokens: 100 }, turn: { tokens: 100 } });
  assert.equal(l3.held, undefined);
  assert.equal(l3.why, "budget exhausted");
});

test("S5-03 queued claims wait for transient budget reservation instead of failing immediately, and fail on real exhaustion or queue=false", async t => {
  const h = kernel(t);
  openZone(h, "core", {});
  await report(h, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 70, totalDisk: 80 });
  const tk = h.tx(() => addTask(h, {
    zone: "core", title: "Coastline zoom",
    spec: { limits: { budget: { tokens: 200_000, hours: 2 } } }
  }, "user"));
  // Verify lease reserves 100% of remaining budget (0% finishing reserve)
  const verifier = reserve(h, {
    person: "user", task: tk.id, zone: "core", what: "verify", cores: 1, memory: 2,
    expected: { tokens: 200_000, hours: 2 }, turn: { tokens: 1000 }
  });
  assert.equal(verifier.held, true);

  // Without queue: still rejects immediately with budget exhausted
  const noQueue = reserve(h, {
    person: "user", task: tk.id, zone: "core", what: "agent", cores: 1, memory: 2,
    expected: { tokens: 100_000, hours: 0.5 }, queue: false
  });
  assert.equal(noQueue.held, undefined);
  assert.equal(noQueue.why, "budget exhausted");

  // With queue: waits cleanly while verifier holds reservation, then grants when verifier releases with low spent
  const queued = h.modules.resource.claim(h, {
    person: "user", task: tk.id, zone: "core", what: "agent", cores: 1, memory: 2,
    expected: { tokens: 100_000, hours: 0.5 }, queue: 30_000
  });
  const waitingRow = h.tables.lease.first("WHERE state='waits' AND task=?", tk.id);
  assert.ok(waitingRow);
  assert.equal(waitingRow.allot, null);
  assert.equal(waitingRow.why, "waiting for budget");

  await release(h, verifier.id, { clean: true, used: { tokens: 32 } });
  const granted = await queued;
  assert.ok(granted.lease);
  assert.ok(granted.allot.tokens > 0);
  await release(h, granted.lease, { clean: true, used: { tokens: 199_990 } });

  // Once truly spent, even queued claims reject immediately
  await assert.rejects(h.modules.resource.claim(h, {
    person: "user", task: tk.id, zone: "core", what: "agent", cores: 1, memory: 2,
    expected: { tokens: 100_000, hours: 0.5 }, queue: 30_000
  }), /budget exhausted/);
});

test("S10 ended lease with pendingTokens releases unused token allotment while keeping pending tokens counted", async t => {
  const h = kernel(t);
  openZone(h, "core", {});
  h.setTo("dayBudget", "1000 tokens");
  await report(h, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 70, totalDisk: 80 });
  const tk = h.tx(() => addTask(h, { zone: "core", title: "Budgeted", spec: { budget: { dollars: 10 } } }, "user"));
  const l1 = reserve(h, { person: "user", task: tk.id, zone: "core", what: "work", cores: 1, memory: 2, expected: { dollars: 1, tokens: 800 }, turn: { tokens: 800 } });
  assert.equal(l1.held, true);
  h.tx(() => settle(h, h.tables.lease.get(l1.id), { tokens: 100 }));
  await release(h, l1.id, { clean: true });
  const l2 = reserve(h, { person: "user", what: "work", cores: 1, memory: 2, expected: { dollars: 1, tokens: 500 }, turn: { tokens: 500 } });
  assert.equal(l2.held, true);
});
