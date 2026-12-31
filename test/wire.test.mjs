import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { kernel, next, person, root, speaker } from "./kernel.mjs";
import { stop as stopProcess } from "../host/process.mjs";
import { deliver } from "../modules/session/runtime.mjs";
import { agentJobs, agentWords } from "../modules/dispatch/agent.mjs";
import { paired } from "./paired.mjs";
import { local } from "../core/rights.mjs";
import { claim } from "../modules/dispatch.mjs";
import { report, reserve } from "../modules/resource.mjs";
import { receive, disconnected } from "../modules/dispatch/wire.mjs";
import { reconcile, state, received } from "../modules/dispatch/report.mjs";

const look = { cores: 8, cpu: 0, memory: 32, free: 26, disk: 80, totalDisk: 100 };
const input = { id: "home:311", node: "here", run: 3, what: "run", person: "user", epoch: [1,1], queue: false, digest: "packet" };
const home = { trust: "swarm", end: "home", person: "user" };

test("P46 a verified remote claim has one origin, immutable terms and a per-slot epoch fence", async t => {
  const hub = kernel(t);
  await report(hub, look);
  const r = await receive(hub, "lease", input, home);
  assert.ok(r.held);
  assert.deepEqual(await receive(hub, "lease", input, home), r);
  assert.equal(hub.tables.lease.get(input.id).trace, "home");
  await assert.rejects(receive(hub, "lease", { ...input, memory: 10 }, home), /different/);
  await assert.rejects(receive(hub, "lease", input, { ...home, end: "elsewhere" }), /authority/);
  await assert.rejects(receive(hub, "lease", input, { ...home, trust: "member", person: "other" }), /authority/);
  const high = { ...input, id: "home:312", epoch: [1,3] };
  assert.ok((await receive(hub, "lease", high, home)).held);
  assert.deepEqual((await receive(hub, "lease", { ...input, id: "home:313", epoch: [1,2] }, home)).old, [1,3]);
  const early = { ...input, id: "home:314", epoch: [2,1] };
  await receive(hub, "release", early, home);
  assert.ok((await receive(hub, "lease", early, home)).ended);
  assert.equal(hub.tables.lease.count("ended IS NULL"), 2);
});

test("P46 report 312 cannot settle 311, only full reports query missing IDs, stale and repeated finals cannot charge twice", () => {
  const leases = [{ ...input, state: "asked" }, { ...input, id: "home:312", state: "asked" }];
  const packet = { full: true, n: 1, boot: "b", turn: 1, seen: { home: 312 },
    leases: [{ id: "home:312", epoch: [1,1], state: "held" }] };
  const first = reconcile(leases, packet);
  assert.deepEqual(first.again, ["home:311"]);
  assert.deepEqual(reconcile(leases, { ...packet, full: false }, { n: 0, boot: "b", turn: 1 }).again, []);
  assert.ok(reconcile(leases, packet, packet).stale);
  assert.ok(reconcile(leases, { ...packet, n: 2, boot: "old" }, packet).stale);
  assert.ok(reconcile(leases, { ...packet, n: 3, full: false }, packet).full);
  const final = { id: "home:312", state: "ended", epoch: [1,1], final: { used: { dollars: 1 } } };
  const settled = reconcile(leases, { ...packet, n: 2, leases: [final] }, packet);
  assert.equal(settled.settle.length, 1);
  const replay = reconcile([{ ...leases[1], ended: 12 }], { ...packet, n: 3, leases: [final] }, { ...packet, n: 2 });
  assert.equal(replay.settle.length, 0);
  assert.deepEqual(replay.ack, ["home:312"]);
});

test("P46 two hubs reserve on the owner, replay a dropped answer and settle a confirmed release", async t => {
  const a = kernel(t), b = kernel(t);
  for (const [hub, id] of [[a, "a"], [b, "b"]]) {
    const handlers = new Map();
    hub.peer = { id, seed: id, handlers, handle: (op, fn) => handlers.set(op, fn), voters: () => [id], ids: () => [] };
    hub.join(id);
  }
  await report(a, look); await report(b, look);
  let calls = 0;
  a.peer.request = async (node, op, body) => {
    assert.equal(node, "b");
    const reply = await b.peer.handlers.get(op)(body, "a");
    if (op === "lease" && !calls++) assert.deepEqual(await b.peer.handlers.get(op)(body, "a"), reply);
    return reply;
  };
  const lease = await claim(a, { ...input, id: undefined, node: undefined, on: "b", run: 9 });
  assert.equal(lease.machine, "b");
  assert.equal(b.tables.lease.count("state='held'"), 1);
  assert.equal(a.tables.lease.get(lease.lease).state, "held");
  await b.modules.resource.release(b, lease.lease, { clean: true });
  await lease.release({ clean: true });
  assert.ok(a.tables.lease.get(lease.lease).ended);
  assert.ok(state(b, "a").leases.every(l => l.id.startsWith("a:")));

  const busy = reserve(b, { person: "user", what: "run", alone: true });
  let waiting;
  const observed = new Promise(resolve => { waiting = resolve; });
  const request = a.peer.request;
  a.peer.request = async (...args) => {
    const result = await request(...args);
    if (result.wait) waiting();
    return result;
  };
  b.peer.request = (node, op, body) => a.peer.handlers.get(op)(body, "b");
  const grant = claim(a, { person: "user", what: "run", on: "b", queue: true, run: 10, epoch: [1, 4] });
  await observed;
  await b.modules.resource.release(b, busy.id, { clean: true });
  const resumed = await grant;
  assert.equal(b.tables.lease.get(resumed.lease).state, "held");
  await b.modules.resource.release(b, resumed.lease, { clean: true });
  await resumed.release();
});

test("P46 shared account slices use reported demand and expire on the local clock without moving a busy place", async t => {
  const h = kernel(t);
  await report(h, look, [{ id: "here/sub", kind: "account", same: "pool", have: { jobs: 1 } }]);
  const offer = id => ({ id, priority: 1, n: 1, max: 4, busy: {}, rate: {}, accounts: {}, strain: 0,
    pools: { pool: { jobs: 1, busy: 0 } } });
  const first = h.modules.dispatch.divide(h, [offer("here"), offer("other")]);
  assert.equal(first.here.pools.pool.jobs, 1);
  assert.equal(first.other.pools.pool.jobs, 0);
  const old = { ...offer("here"), share: first.here, n: 0, pools: { pool: { jobs: 1, busy: 1 } } };
  h.live.helm = { term: () => 2 };
  const moved = h.modules.dispatch.divide(h, [{ ...offer("other"), priority: 0 }, old]);
  assert.equal(moved.other.pools.pool.jobs, 0);
  assert.equal(moved.other.pools.pool.term, 2);
  delete h.live.helm;
  const ask = { what: "ask", account: "sub", queue: false, person: "user" };
  assert.ok(!reserve(h, ask).held);
  let now = 1;
  h.clock.steady = () => now;
  h.live.helm = { id: "here", state: { share: first.here }, term: () => 0, lead: () => "here" };
  h.modules.dispatch.soon(h);
  const held = reserve(h, ask);
  assert.ok(held.held);
  await h.modules.resource.release(h, held.id, { clean: true });
  now += 60_000;
  assert.ok(!reserve(h, ask).held);
  delete h.live.helm;
});

test("E8 only the assigned device and epoch can advance a member agent, usage is counted once across reconnects", t => {
  const h = kernel(t), timers = new Map();
  h.later = (key, ms, fn) => fn ? timers.set(key, fn) : timers.delete(key);
  person(h, "writer", { person: "reader", end: "laptop", machine: "laptop", state: "working", shift: 2 });
  const lease = { id: "here:28", epoch: [1, 2], state: "held" };
  h.tables.lease.add({ ...lease, node: "laptop", what: "work", trace: "here", person: "reader", session: "writer",
    asked: 1, ahead: 1, request: {}, takes: {}, digest: "work" });
  const agent = { name: "writer", shift: 2, lease: lease.id, state: "idle", turns: 1, zone: "other", task: "private",
    usage: [{ key: "a".repeat(43), offset: 0, hour: 0, samples: [[10, 7, 0, 0, 3, 5, null, 0, null, null]] }] };
  const apply = (n, changes = {}, who = "reader", slot = lease) => received(h, "laptop", {
    full: true, boot: "one", turn: 1, n, leases: [slot], sessions: [{ ...agent, ...changes }]
  }, who);
  const row = () => h.tables.session.get("writer");
  apply(1, {}, "other");
  apply(2, {}, "reader", { ...lease, epoch: [1, 1] });
  apply(3, { shift: 1 });
  apply(4, { name: "someone" });
  assert.equal(row().state, "working");
  assert.equal(row().input, 0);
  apply(5);
  assert.equal(row().state, "idle");
  assert.equal(row().input, 7);
  assert.equal(row().zone, "core");
  assert.equal(row().task, null);
  apply(4, { state: "working" });
  assert.equal(row().state, "idle");
  disconnected(h, "laptop");
  timers.get("lease.lapse/laptop")();
  assert.equal(row().state, "waiting");
  assert.match(row().why, /away/);
  apply(6);
  assert.equal(row().state, "idle");
  assert.equal(row().input, 7);
  assert.equal(row().output, 3);
  assert.equal(h.store.value("SELECT sum(turns) FROM usage WHERE session='writer'"), 1);
  apply(7, { state: "closed", ended: true });
  assert.equal(row().state, "closed");
  apply(8);
  assert.equal(row().state, "closed");
});

test("E8 home hands mail over only on a matching receipt and never asks a member for another person's agent", async t => {
  const h = kernel(t), id = "here:29", epoch = [1, 2], name = "worker";
  person(h, name, { person: "reader", end: "laptop", machine: "laptop" });
  h.tables.lease.add({ id, node: "laptop", what: "work", trace: "here", person: "reader", session: name, epoch,
    asked: 1, ahead: 1, state: "held", request: {}, takes: {}, digest: "work" });
  const row = h.tables.session.get(name);
  const hand = () => h.modules.resource.handAgent(h, row, "next", { ids: [3] });
  const calls = [];
  h.ask = async function* (node, op, packet) {
    calls.push([node, op, packet.action, packet.epoch, packet.batch.ids]);
    if (calls.length === 1) throw Object.assign(Error("offline"), { status: 503 });
    yield { id, name, taken: calls.length > 2 };
  };
  assert.equal(await hand(), false);
  assert.equal(await hand(), false);
  assert.equal(await hand(), true);
  assert.deepEqual(calls[2], ["laptop", "agent", "hand", epoch, [3]]);
  h.tables.lease.set(id, { person: "another" });
  assert.equal(await hand(), false);
  assert.equal(calls.length, 3);
});

test("P46 a link outage never refunds a paid seat, stale work cannot be revived, late finals settle once", async t => {
  const hub = kernel(t);
  // Advance the clock on every call so any duplicate hub.now() inside disconnected() would drift below 90_000.
  let wall = 1_700_000_000_000;
  hub.now = () => wall++;
  const timers = new Map();
  hub.later = (key, ms, fn) => fn ? timers.set(key, { ms, fn }) : timers.delete(key);
  hub.tables.lease.add({ id: "here:17", node: "peer", what: "check", trace: "here", person: "user", epoch: [1,1],
    state: "held", asked: 1, ahead: 1, request: { paid: true }, takes: {}, digest: "fixture", allot: { dollars: 1 } });
  disconnected(hub, "peer");
  const row = () => hub.tables.lease.get("here:17");
  assert.equal(row().state, "silent");
  const lapse = timers.get("lease.lapse/peer");
  assert.equal(lapse.ms, 90_000);
  lapse.fn();
  assert.equal(row().state, "lapsed");
  assert.equal(row().ended, null);
  assert.equal(row().allot.dollars, 1);
  const one = { id: "here:17", epoch: [1,1], state: "held" };
  const packet = { full: true, n: 1, boot: "verified", turn: 1, leases: [one] };
  await receive(hub, "state", packet, "peer");
  assert.equal(row().state, "held");
  const final = { ...one, state: "ended", final: { why: "done", used: { dollars: .7 } } };
  const done = await receive(hub, "state", { ...packet, n: 2, leases: [final] }, "peer");
  assert.deepEqual(done.ack, [one.id]);
  await receive(hub, "state", { ...packet, n: 3, leases: [final] }, "peer");
  assert.equal(row().state, "ended");
  assert.equal(hub.store.value("SELECT count(*) FROM usage_seen"), 1);
  const stale = await receive(hub, "state", { ...packet, n: 4 }, "peer");
  assert.deepEqual(stale.end, [one.id]);
  assert.equal(row().state, "ended");
});

test("P46 a member reports only its own node and never queries, acknowledges or settles someone else's lease", async t => {
  const hub = kernel(t);
  const caller = { end: "worker", person: "alice", trust: "member" };
  hub.tables.person.add({ id: caller.person, at: hub.now(), salt: "fixture" });
  hub.tables.device.add({ id: caller.end, person: caller.person, kind: "node", pin: "fixture", state: "open", at: hub.now() });
  for (const person of ["alice", "other"]) hub.tables.lease.add({ id: "here:" + person, node: caller.end,
    what: "run", person, trace: "here", epoch: [1,1], state: "asked", asked: 1, ahead: 1, request: {}, takes: {}, digest: "fixture" });
  const packet = { full: true, n: 1, boot: "boot", turn: 1, leases: [] };
  const accept = (data, who = caller) => hub.modules.resource.receiveState(hub, data, who);
  assert.deepEqual(accept(packet).again, ["here:alice"]);
  for (const extra of [{ query: true }, { ack: ["here:other"] }, { full: false }])
    assert.throws(() => accept({ ...packet, n: 2, ...extra }), /report/);
  assert.throws(() => accept(packet, { ...caller, person: "other" }), /report/);
  const foreign = { id: "here:other", epoch: [1,1], state: "ended", final: { why: "done" } };
  assert.deepEqual(accept({ ...packet, n: 2, leases: [foreign] }).ack, []);
  assert.equal(hub.tables.lease.get(foreign.id).state, "asked");
  hub.tables.device.set(caller.end, { state: "cut" });
  assert.throws(() => accept({ ...packet, n: 3 }), /report/);
});

async function liveMemberLaptop(t, { cores = 4, memory = 16 } = {}) {
  let hub;
  t.after(async () => {
    const shifts = hub?.live?.shifts;
    if (!shifts || hub.closing) return;
    shifts.detach();
    for (const row of hub.store.all("SELECT * FROM shift WHERE ended IS NULL AND pid IS NOT NULL"))
      await stopProcess(shifts.folder(row), row);
  });
  hub = kernel(t);
  hub.live.play = true;
  hub.live.writerHome = path.join(root, "local");
  hub.live.node = { device: "reader.laptop" };
  hub.tables.node_line.add({
    id: 1, own: {}, at: [], name: "laptop", issued: "2026-01-01", state: "open",
    device: "reader.laptop", person: "reader", server: "main", board: "test"
  });
  delete hub.hand;
  await hub.start();
  await hub.modules.resource.report(hub, { cores, cpu: 0, memory, free: memory - 2, disk: 80, totalDisk: 100 });
  return hub;
}

test("E8 idle sleep on member laptop rests the remote lease and post-sleep mail keeps the lease", { timeout: 15000 }, async t => {
  const laptop = await liveMemberLaptop(t);
  const name = "mwork-sleep-" + Math.random().toString(36).slice(2, 7);
  const folder = path.join(root, "agents", name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "story.json"), JSON.stringify([
    { say: "turn one done" },
    { say: "turn two after sleep" }
  ]));

  const leaseId = "main:101";
  const grant = reserve(laptop, {
    id: leaseId, person: "reader", trace: "main", remote: true, session: name,
    what: "work", zone: "core", epoch: [1, 1], cores: 1, memory: 2
  });
  assert.equal(grant.held, true);

  const idle1 = next(laptop, "session.idle", "session/" + name);
  laptop.modules.session.open(laptop, {
    name, key: leaseId, person: "reader", zone: "core", lease: leaseId, epoch: [1, 1],
    slot: "work", role: "build", trust: "work", harness: "play", model: "play", text: "do turn 1"
  });
  await idle1;

  const asleep = next(laptop, "session.asleep", "session/" + name);
  assert.equal(laptop.modules.session.sleep(laptop, name), true);
  await asleep;

  const afterSleep = laptop.tables.lease.get(leaseId);
  assert.equal(afterSleep.ended, null);
  assert.equal(afterSleep.state, "held");
  assert.equal(afterSleep.why, "rest");

  const idle2 = next(laptop, "session.idle", "session/" + name);
  assert.equal(deliver(laptop, laptop.tables.session.get(name), "wake up for turn 2", { ids: [7] }), true);
  await idle2;
  const shift2 = laptop.store.get("SELECT n,lease,epoch,slot FROM shift WHERE session=? ORDER BY n DESC LIMIT 1", name);
  assert.equal(shift2.n, 2);
  assert.equal(shift2.lease, leaseId);
  assert.deepEqual(JSON.parse(shift2.epoch), [1, 1]);
  assert.equal(shift2.slot, "work");

  // Sleep again, then close session: rested remote lease must release cleanly.
  const asleep2 = next(laptop, "session.asleep", "session/" + name);
  assert.equal(laptop.modules.session.sleep(laptop, name), true);
  await asleep2;
  laptop.modules.session.close(laptop, name, "done");
  await new Promise(r => setTimeout(r, 50));
  assert.ok(laptop.tables.lease.get(leaseId).ended != null);
});

test("E8 transient wake refusal keeps member session and rested remote lease alive and resumes when room frees", { timeout: 15000 }, async t => {
  const laptop = await liveMemberLaptop(t, { cores: 2, memory: 8 });
  const name = "mwork-wake-" + Math.random().toString(36).slice(2, 7);
  const folder = path.join(root, "agents", name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "story.json"), JSON.stringify([{ say: "turn one" }, { say: "turn two" }]));

  const leaseId = "main:202";
  assert.equal(reserve(laptop, {
    id: leaseId, person: "reader", trace: "main", remote: true, session: name,
    what: "work", zone: "core", epoch: [1, 1], cores: 1, memory: 2
  }).held, true);

  const idle1 = next(laptop, "session.idle", "session/" + name);
  laptop.modules.session.open(laptop, {
    name, key: leaseId, person: "reader", zone: "core", lease: leaseId, epoch: [1, 1],
    slot: "work", role: "build", trust: "work", harness: "play", model: "play", text: "turn 1"
  });
  await idle1;

  const asleep = next(laptop, "session.asleep", "session/" + name);
  laptop.modules.session.hold(laptop, name, "pause");
  await asleep;
  assert.equal(laptop.tables.lease.get(leaseId).why, "rest");

  const hog = reserve(laptop, { person: "reader", what: "run", cores: 2, memory: 2 });
  assert.equal(hog.held, true);

  laptop.modules.session.go(laptop, name, "continue");
  const launchJob = laptop.work.table.first("WHERE ref=? AND kind='session.launch' ORDER BY id DESC", "session/" + name);
  assert.ok(launchJob);
  await laptop.work.wait(launchJob.id).catch(() => {});

  const sessionAfter = laptop.tables.session.get(name);
  const leaseAfter = laptop.tables.lease.get(leaseId);
  assert.equal(sessionAfter.ended, null);
  assert.equal(sessionAfter.state, "waiting");
  assert.equal(leaseAfter.ended, null);
  assert.equal(leaseAfter.state, "held");
  assert.equal(leaseAfter.why, "rest");

  // Releasing the busy job frees room and automatically wakes the waiting member session.
  const idle2 = next(laptop, "session.idle", "session/" + name);
  await laptop.modules.resource.release(laptop, hog.id, { clean: true, why: "done" });
  await idle2;
  assert.equal(laptop.tables.session.get(name).turns, 2);
});

test("E8 offline finish and close settles final usage once across silent and lapsed leases", t => {
  for (const lapsed of [false, true]) {
    const h = kernel(t), timers = new Map();
    h.later = (key, ms, fn) => fn ? timers.set(key, fn) : timers.delete(key);
    person(h, "mwork", { origin: "hub", person: "reader", end: "laptop", machine: "laptop", state: "working", shift: 1 });
    h.tables.lease.add({
      id: "here:28", node: "laptop", what: "work", trace: "here", person: "reader", session: "mwork",
      epoch: [1, 2], state: "held", asked: 1, ahead: 1, request: {}, takes: {}, digest: "work"
    });
    disconnected(h, "laptop");
    if (lapsed) timers.get("lease.lapse/laptop")();
    assert.equal(h.tables.lease.get("here:28").state, lapsed ? "lapsed" : "silent");

    const finalPacket = {
      full: true, boot: "one", turn: 2, n: 1,
      leases: [{ id: "here:28", state: "ended", epoch: [1, 2], final: { ended: true, why: "done" } }],
      sessions: [{
        lease: "here:28", name: "mwork", shift: 1, state: "closed", ended: true, turns: 1, why: "done",
        usage: [{ key: "b".repeat(43), hour: 0, offset: 0, samples: [[10, 42, 0, 0, 18, 5, null, 0, null, null]] }]
      }]
    };
    const reply = received(h, "laptop", finalPacket, "reader");
    const row = h.tables.session.get("mwork");
    assert.equal(row.input, 42);
    assert.equal(row.output, 18);
    assert.equal(row.state, "closed");
    assert.ok(row.ended != null);
    assert.equal(reply.sessions?.length, 1);

    // Replaying the same final report after settlement acks cleanly without double-counting usage.
    const replay = received(h, "laptop", { ...finalPacket, n: 2 }, "reader");
    assert.deepEqual(replay.ack, ["here:28"]);
    assert.equal(h.tables.session.get("mwork").input, 42);
  }
});

test("E8 offline hold keeps held truth and redelivers hold on reconnect until laptop confirms", t => {
  const h = kernel(t);
  person(h, "mwork", { origin: "hub", person: "reader", end: "laptop", machine: "laptop", state: "idle", shift: 1 });
  h.tables.lease.add({
    id: "here:30", node: "laptop", what: "work", trace: "here", person: "reader", session: "mwork",
    epoch: [1, 1], state: "held", asked: 1, ahead: 1, request: {}, takes: {}, digest: "work"
  });

  h.modules.session.hold(h, "mwork", "pause while offline");
  const firstJob = h.work.table.first("WHERE kind='dispatch.control' ORDER BY id DESC");
  assert.ok(firstJob);

  agentJobs["dispatch.control"].failed(h, firstJob, Object.assign(Error("the machine is offline"), { status: 503 }));
  const afterFail = h.tables.session.get("mwork");
  assert.equal(afterFail.state, "held");
  assert.equal(afterFail.held, 1);
  assert.equal(afterFail.noted?.control?.owed, true);

  const jobsBefore = h.work.table.all("WHERE kind='dispatch.control'").length;
  received(h, "laptop", {
    full: true, boot: "one", turn: 2, n: 1,
    leases: [{ id: "here:30", state: "held", epoch: [1, 1] }],
    sessions: [{ lease: "here:30", name: "mwork", shift: 1, state: "working", ended: false, turns: 1 }]
  }, "reader");
  const jobsAfter = h.work.table.all("WHERE kind='dispatch.control'").length;
  assert.ok(jobsAfter > jobsBefore);
  assert.equal(h.tables.session.get("mwork").state, "held");
  assert.equal(h.tables.session.get("mwork").held, 1);

  const redelivered = h.work.table.first("WHERE kind='dispatch.control' ORDER BY id DESC");
  received(h, "laptop", {
    full: true, boot: "one", turn: 2, n: 2,
    leases: [{ id: "here:30", state: "held", epoch: [1, 1] }],
    sessions: [{ lease: "here:30", name: "mwork", shift: 1, state: "held", controlled: redelivered.data.spec.key, ended: false, turns: 1 }]
  }, "reader");
  assert.equal(h.tables.session.get("mwork").noted?.control, null);
  assert.equal(h.work.table.all("WHERE kind='dispatch.control'").length, jobsAfter);
});

test("E8 agentWords validates facts shape, enforces 200-item default cap, and masks laptop secrets", async t => {
  const h = kernel(t);
  person(h, "mwork", { origin: "hub", zone: "core", person: "reader", end: "laptop", machine: "laptop", state: "idle", shift: 1 });
  h.tables.lease.add({
    id: "here:32", node: "laptop", what: "work", trace: "here", person: "reader", session: "mwork",
    epoch: [1, 1], state: "held", asked: 1, ahead: 1, request: {}, takes: {}, digest: "work"
  });

  // Malformed facts (non-string text, invalid kind, negative timestamp) are rejected.
  for (const bad of [
    { at: 1, kind: "said", text: null },
    { at: 1, kind: "other", text: "ok" },
    { at: -1, kind: "said", text: "ok" },
    "not-an-object"
  ]) {
    h.ask = async function* () {
      yield { id: "here:32", name: "mwork", page: { last: 1, facts: [bad] } };
    };
    await assert.rejects(agentWords(h, "mwork", { size: 10 }), /Invalid agent receipt/);
  }

  // Default 200-item cap is enforced when query.size is omitted or exceeds 200.
  const huge = Array.from({ length: 205 }, (_, i) => ({ at: i, kind: "said", text: "line " + i }));
  h.ask = async function* () {
    yield { id: "here:32", name: "mwork", page: { last: 205, facts: huge } };
  };
  await assert.rejects(agentWords(h, "mwork", {}), /Invalid agent receipt/);
  await assert.rejects(agentWords(h, "mwork", { size: 500 }), /Invalid agent receipt/);

  // Untrusted member laptop secrets are masked and unexpected fields stripped.
  const secret = "sk-ant-api03-1234567890abcdefghijklmnopqrstuvwxyz1234567890";
  h.ask = async function* () {
    yield { id: "here:32", name: "mwork", page: { last: 2, facts: [{ at: 2, kind: "said", text: "key=" + secret, extra: "drop" }] } };
  };
  const page = await agentWords(h, "mwork", { size: 10 });
  assert.doesNotMatch(page.facts[0].text, /sk-ant-api03/);
  assert.equal("extra" in page.facts[0], false);
});

test("E8 agent.said on a second full-copy hub forwards across peers with full permission boundaries and secret masking", { timeout: 10000 }, async t => {
  const { a, b, sync } = await paired(t);
  await a.do("zone.open", { words: ["other"], options: { home: "a" } });
  await a.do("zone.open", { words: ["secret"], options: { home: "a", isolated: true } });
  await a.live.helm.propose(() => a.tx(() => {
    a.tables.person.add({ id: "reader", state: "open", at: a.now(), salt: "reader" });
    a.tables.granted.add({ person: "reader", zone: "core", level: 3, by: "user", at: a.now() });
    a.tables.person.add({ id: "viewer", state: "open", at: a.now(), salt: "viewer" });
    a.tables.granted.add({ person: "viewer", zone: "core", level: 1, by: "user", at: a.now() });
    a.tables.person.add({ id: "outsider", state: "open", at: a.now(), salt: "outsider" });
    a.tables.granted.add({ person: "outsider", zone: "other", level: 3, by: "user", at: a.now() });
  }));

  person(a, "mwork", { origin: "hub", zone: "core", person: "reader", end: "reader.laptop", machine: "reader.laptop", state: "idle", shift: 1 });
  a.tables.attached.put({ device: "reader.laptop", hub: "a", turn: 1, since: a.now() });
  a.tables.lease.add({
    id: "a:40", node: "reader.laptop", what: "work", trace: "a", person: "reader", session: "mwork",
    epoch: [1, 1], state: "held", asked: 1, ahead: 1, request: {}, takes: {}, digest: "work"
  });

  // Agent on spare in core (has work right) and agent on spare in isolated secret (no work right in core).
  person(b, "spare-core", { origin: "hub", zone: "core", person: "user", machine: "b", state: "working", shift: 1 });
  person(b, "spare-secret", { origin: "hub", zone: "secret", person: "user", machine: "b", state: "working", shift: 1 });
  await sync(b, a);
  speaker(a, a.tables.session.get("spare-core"));
  speaker(a, a.tables.session.get("spare-secret"));
  await sync(a, b);

  const secret = "sk-ant-api03-9999999999abcdefghijklmnopqrstuvwxyz9999999999";
  a.ask = async function* (_node, op, body) {
    assert.equal(op, "agent");
    assert.equal(body.action, "said");
    yield { id: "a:40", name: "mwork", page: { last: 5, facts: [{ at: 100, kind: "said", text: "from laptop " + secret }] } };
  };

  // 1. Owner on second hub b succeeds and secrets are masked.
  const asOwner = await b.read("said", { id: "mwork" }, local);
  assert.equal(asOwner.facts.length, 1);
  assert.match(asOwner.facts[0].text, /from laptop/);
  assert.doesNotMatch(asOwner.facts[0].text, /sk-ant-api03/);

  // 2. Member himself (work in core) on second hub b succeeds.
  const asReader = await b.read("said", { id: "mwork" }, { name: "reader", person: "reader", trust: "member" });
  assert.equal(asReader.facts.length, 1);
  assert.doesNotMatch(asReader.facts[0].text, /sk-ant-api03/);

  // 3. Agent on second hub b in core succeeds.
  const asAgent = await b.read("said", { id: "mwork" }, { name: "spare-core", person: "user", trust: "swarm" });
  assert.equal(asAgent.facts.length, 1);

  // 4. Member with only 'see' in core is refused both at b.read and directly on peer handler.
  await assert.rejects(
    async () => b.read("said", { id: "mwork" }, { name: "viewer", person: "viewer", trust: "member" }),
    err => err.status === 403 || err.status === 404 || err.code === "right" || err.code === "missing"
  );
  await assert.rejects(
    b.peer.request("a", "agent.said", { name: "mwork", query: { size: 10 }, who: { name: "viewer", person: "viewer", trust: "member" } }, 5000),
    err => err.status === 403 || err.code === "right"
  );
  await assert.rejects(
    b.peer.request("a", "agent.said", { name: "mwork", query: { size: 10 }, who: { name: "guest", person: "guest", trust: "outside" } }, 5000),
    err => err.status === 403 || err.code === "right"
  );

  // 5. Member in another zone is refused.
  await assert.rejects(
    async () => b.read("said", { id: "mwork" }, { name: "outsider", person: "outsider", trust: "member" }),
    err => err.status === 403 || err.status === 404 || err.code === "right" || err.code === "missing"
  );

  // 6. Guest is refused.
  await assert.rejects(
    async () => b.read("said", { id: "mwork" }, { name: "guest", person: "guest", trust: "outside" }),
    err => err.status === 403 || err.status === 404 || err.code === "right" || err.code === "missing"
  );

  // 7. Agent in isolated zone secret is refused.
  await assert.rejects(
    async () => b.read("said", { id: "mwork" }, { name: "spare-secret", person: "user", trust: "swarm" }),
    err => err.status === 403 || err.status === 404 || err.code === "right" || err.code === "missing"
  );

  // 8. Revoked member device (state='cut') is rejected on cross-hub agent.said peer handler and via b.read.
  await a.live.helm.propose(() => a.tx(() => {
    a.tables.device.put({ id: "reader.laptop", person: "reader", kind: "node", pin: "pin-reader-laptop", state: "open", at: a.now(), seen: a.now() });
  }));
  await sync(a, b);
  const activeDev = await b.peer.request("a", "agent.said", {
    name: "mwork", query: { size: 10 },
    who: { name: "reader", person: "reader", trust: "member", end: "reader.laptop" }
  }, 5000);
  assert.equal(activeDev.facts.length, 1);

  await a.live.helm.propose(() => a.tx(() => {
    a.tables.device.set("reader.laptop", { state: "cut", cut: a.now() });
  }));
  await sync(a, b);
  await assert.rejects(
    b.peer.request("a", "agent.said", {
      name: "mwork", query: { size: 10 },
      who: { name: "reader", person: "reader", trust: "member", end: "reader.laptop" }
    }, 5000),
    err => err.status === 403 || err.code === "right"
  );
  await assert.rejects(
    async () => b.read("said", { id: "mwork" }, { name: "reader", person: "reader", trust: "member", end: "reader.laptop" }),
    err => err.status === 403 || err.code === "right"
  );
});
