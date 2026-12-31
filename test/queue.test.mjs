import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { report, reserve, release } from "../modules/resource.mjs";
import { claim } from "../modules/dispatch.mjs";
import { next, estimate } from "../modules/dispatch/queue.mjs";

const machine = { cores: 8, memory: 16, cpu: 0, free: 16, disk: 50, totalDisk: 60 };
const run = { person: "user", what: "run", cores: 4, memory: 4, minutes: 10, ports: 1 };
const row = (id, cores, limit, more) => ({ id, ahead: id, request: { cores }, limit, ...more });

test("J1 released after cleanup exactly once, a promised waiter takes its turn and ports never overlap", async t => {
  const hub = kernel(t);
  hub.now = () => 100;
  await report(hub, machine);
  const [a, b] = await Promise.all([claim(hub, run), claim(hub, run)]);
  assert.notEqual(a.ports[0], b.ports[0]);
  const c = claim(hub, run);
  const pending = hub.read("resource", { id: "here" }).queue;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].start, 600100);
  const clean = Promise.withResolvers();
  hub.modules.resource = { ...hub.modules.resource, sweep: () => clean.promise };
  const end = a.release({ why: "done" });
  assert.equal(hub.tables.lease.get(a.lease).state, "held");
  clean.resolve({ gone: true });
  await end;
  const third = await c;
  assert.equal(third.ports[0], a.ports[0]);
  assert.equal(await a.release(), false);
  await b.release();
  await third.release();
  assert.equal(hub.tables.lease.count("ended IS NULL"), 0);
});

test("C10 exclusive jobs, expired but uncleared work and promises survive unordered ends", () => {
  const capacity = { cores: 8 };
  const head = row(1, 7, 10), short = row(2, 2, 5), long = row(3, 2, 12);
  const runs = [row(4, 2, 30, { latest: 20 }), row(5, 4, 20, { latest: 10 })];
  const first = next([head, short, long], capacity, runs, 1);
  assert.equal(first.start, 20);
  assert.equal(first.grant, short);
  const promised = { ...head, start: first.start };
  assert.equal(next([promised, long], capacity, runs, 9).grant, undefined);
  assert.equal(next([promised, short], capacity, runs, 20).blocked, true);
  assert.equal(next([{ ...short, alone: true }], capacity, runs, 1).grant, undefined);
  assert.equal(next([short], capacity, [{ ...runs[0], alone: true }], 1).grant, undefined);
  assert.equal(next([promised, long], capacity, [], 3).grant, promised);
});

test("J1 duplicate requests replay, changed terms fail, cancellation wakes a queue without leaking a place", async t => {
  const hub = kernel(t);
  await report(hub, machine);
  const request = { ...run, id: "here:99", epoch: [1, 1], alone: true };
  const first = reserve(hub, request);
  assert.ok(first.held);
  assert.deepEqual(reserve(hub, request), first);
  assert.throws(() => reserve(hub, { ...request, cores: 2 }), /different/);
  const abort = new AbortController();
  const waiting = claim(hub, run, { signal: abort.signal });
  abort.abort();
  await assert.rejects(waiting, /abort/i);
  assert.equal(hub.tables.lease.count("ended IS NULL"), 1);
  await assert.rejects(release(hub, request.id, { why: "done" }), /cleanup/);
  assert.equal(hub.tables.lease.get(request.id).state, "held");
  await release(hub, request.id, { why: "done", clean: true });
  assert.ok(reserve(hub, request).ended);
});

test("S102 sixth run predicts 2.4 GB without changing an 8 GB promise", () => {
  const peaks = Array(5).fill(2);
  assert.equal(estimate(8, peaks.slice(1)), 8);
  assert.equal(estimate(8, peaks), 2.4);
  assert.equal(estimate(8, [...peaks, 12]), 8);
  assert.equal(estimate(8, [40, ...Array(20).fill(2)]), 2.4);
  const capacity = { memory: 10 }, active = [{ request: { memory: 6 }, latest: 8 }];
  const head = { request: { memory: 8 }, ahead: 0, predicted: 2.4 };
  const other = { request: { memory: 4 }, ahead: 1, limit: 10 };
  const decision = next([head, other], capacity, active, 0);
  assert.equal(decision.start, 8);
  assert.equal(decision.grant, undefined);
  assert.equal(head.request.memory, 8);
});
