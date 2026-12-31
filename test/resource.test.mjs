import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { report, reserve } from "../modules/resource.mjs";
import { noted } from "../modules/allowance.mjs";

const sample = { cores: 8, cpu: 25, memory: 32, free: 25, disk: 80, totalDisk: 120, has: ["git"] };

test("J1 the measured machine and all supplies keep their owner's limits across reports", async t => {
  const hub = kernel(t);
  const items = ["account", "model", "sandbox", "storage", "thing"].map(kind => ({
    id: "here/" + kind, kind, have: kind === "storage" ? { disk: 80 } : { jobs: 2 }
  }));
  await report(hub, sample, items);
  const { rows } = hub.read("resources");
  assert.equal(rows.length, 6);
  assert.deepEqual(rows.find(r => r.kind === "machine").free, { cores: 6, memory: 25, disk: 80 });
  assert.ok(rows.every(r => r.node === "here" && r.person === "user" && r.state === "ready"));
  await hub.do("resource.set", { words: ["here"], options: { most: "cores=5.5", keep: "memory=8" } });
  await hub.do("resource.set", { words: ["here/account"], options: { most: "week=80%" } });
  await report(hub, { ...sample, free: 17 }, items);
  const machine = hub.read("resource", { id: "here" });
  assert.deepEqual(machine.most, { cores: 5.5, memory: 24 });
  assert.equal(machine.free.memory, 17);
  assert.equal(machine.n, 2);
  assert.equal(hub.tables.resource.get("here/account").most.week, .8);
  assert.throws(() => hub.read("resource", { id: "here" }, { owner: false }), /resource/);
  assert.deepEqual(hub.read("resources", {}, { owner: false }).rows, []);
});

test("J1 only a person can set real amounts, and a bad amount rolls back the whole change", async t => {
  const hub = kernel(t);
  await report(hub, sample);
  const set = (most, caller) => hub.do("resource.set", { words: ["here"], options: { most } }, caller);
  await assert.rejects(set("cores=1", { role: "build", name: "writer" }), { status: 403 });
  for (const amount of ["cores=4,jobs=1", "memory=-1", "memory=NaN", "cores=7,cores=9", "disk=2%"]) {
    await assert.rejects(set(amount));
  }
  assert.deepEqual(hub.tables.resource.get("here").most, {});
});

test("J1 a member controls personal resources, not the zone's or a colleague's", async t => {
  const h = kernel(t);
  h.person = "alice";
  const at = h.now();
  for (const id of ["alice", "bob"]) h.tables.person.add({ id, at, salt: id });
  await report(h, sample);
  const call = (verb, id, options, person = "alice") => h.do("resource." + verb, { words: [id], options },
    { name: person, person, role: "person", trust: "member", proof: "device" });
  await call("set", "here", { most: "cores=3" });
  assert.equal(h.tables.resource.get("here").most.cores, 3);
  await call("off", "here");
  await assert.rejects(call("on", "here", {}, "bob"), { status: 404 });
  await call("on", "here");
  await call("add", "pool", { jobs: 2 });
  assert.equal(h.tables.resource.get("pool").person, "alice");
  await call("drop", "pool");
  assert.equal(h.tables.resource.get("pool"), undefined);
});

test("J1 supply() must not over-allocate beyond free memory when non-swarm load exists", async t => {
  const hub = kernel(t);
  await report(hub, { cores: 8, cpu: 0, memory: 32, free: 8, disk: 80, totalDisk: 120, has: ["git"] });
  const held = [];
  for (let i = 0; i < 5; i++) {
    const r = reserve(hub, { person: "user", what: "run", cores: 1, memory: 6, minutes: 10, queue: false });
    if (r.held) held.push(r.id);
  }
  assert.equal(held.length, 1, "only one 6 GB job fits in 8 GB free, got " + held.length);
});

test("J1 reserve() must refuse resources in state 'shut'", async t => {
  const hub = kernel(t);
  await report(hub, { cores: 8, cpu: 0, memory: 32, free: 32, disk: 80, totalDisk: 120, has: ["git"] });
  hub.tables.resource.put({ id: "here/model", kind: "account", person: "user", node: "here", have: { jobs: 2 }, has: ["model"], state: "shut", why: "rate limit", n: 1, seen: 1 });
  const res = reserve(hub, { person: "user", what: "ask", account: "model", queue: false });
  assert.equal(res.held, undefined, "shut account should not grant a lease");
});

test("J1 providers() maps 7d and weekly allowance windows to 168h span", async t => {
  const hub = kernel(t);
  noted(hub, "anthropic-1", [
    { window: "7d", used: 0.4, resets: hub.now() + 864e5 },
    { window: "weekly", used: 0.5, resets: hub.now() + 864e5 },
  ]);
  await report(hub, { cores: 8, cpu: 0, memory: 32, free: 32, disk: 80, totalDisk: 120, has: ["git"] });
  const acc = hub.tables.resource.get("here/anthropic-1");
  assert.deepEqual(acc.windows.map(w => [w.name, w.span]), [["7d", 168], ["weekly", 168]]);
});

test("J1 resource.set --same links across owner machines; ports rejected as scalar --most; --keep does not loosen --most; ask takes 0 cores/memory", async t => {
  const hub = kernel(t);
  await report(hub, { cores: 8, cpu: 0, memory: 32, free: 32, disk: 80, totalDisk: 120, has: ["git"] });
  hub.tables.resource.put({ id: "here/model", kind: "account", person: "user", node: "here", have: { jobs: 1 }, has: ["model"], state: "ready", n: 1, seen: 1 });
  hub.tables.resource.put({ id: "studio/model", kind: "account", person: "user", node: "studio", have: { jobs: 1 }, has: ["model"], state: "ready", n: 1, seen: 1 });
  await assert.doesNotReject(() => hub.do("resource.set", { words: ["here/model"], options: { same: "studio/model" } }));
  await assert.rejects(() => hub.do("resource.set", { words: ["here"], options: { most: "ports=42000" } }));
  await hub.do("resource.set", { words: ["here"], options: { most: "cores=2", keep: "cores=2" } });
  assert.equal(hub.tables.resource.get("here").most.cores, 2);
  assert.ok(reserve(hub, { person: "user", what: "run", cores: 2, memory: 32, minutes: 10, queue: false }).held);
  assert.equal(hub.tables.resource.get("here/model").same, "studio/model");
  hub.tables.resource.put({ id: "here/local", kind: "account", person: "user", node: "here", have: { jobs: 1 }, state: "ready" });
  assert.ok(reserve(hub, { person: "user", what: "ask", account: "local", queue: false }).held);
});

test("Obs4 agents see their person's resources without private load/windows/shares; member/guest/preview stay isolated", async t => {
  const { read: accessRead } = await import("../core/access.mjs");
  const { closeWindows, local } = await import("../core/rights.mjs");
  const hub = kernel(t);
  t.after(() => closeWindows(hub));
  hub.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  await report(hub, sample, [{ id: "here/sandbox/clean", kind: "sandbox", have: { jobs: 2 } }]);
  hub.tables.resource.put({ id: "alice.laptop", kind: "machine", person: "alice", node: "alice.laptop",
    have: { cores: 4 }, free: { cores: 4 }, most: {}, load: { cpu: 12 }, state: "ready", n: 1, seen: 1 });
  hub.tables.person.add({ id: "alice", salt: "a", state: "open", at: 1 });
  hub.tables.granted.add({ person: "alice", zone: "core", level: 3, by: "user", at: 1 });
  hub.tables.session.add({ name: "ka", role: "build", state: "working", zone: "core", since: 1, person: "user" });
  hub.tables.post.add({ session: "ka", state: "held", role: "build", zone: "core", since: 1 });
  hub.tables.session.add({ name: "alice-bot", role: "build", state: "working", zone: "core", since: 1, person: "alice" });
  hub.tables.post.add({ session: "alice-bot", state: "held", role: "build", zone: "core", since: 1 });

  const ka = { name: "ka", person: "user", role: "build", zone: "core", trust: "swarm" };
  const kaList = accessRead(hub, "resources", { free: true }, ka).rows;
  assert.deepEqual(kaList.map(r => r.id).sort(), ["here", "here/sandbox/clean"]);
  const kaHere = kaList.find(r => r.id === "here");
  assert.equal(kaHere.have.cores, 8);
  assert.equal(kaHere.load, null);
  assert.equal(kaHere.windows, null);
  assert.equal(kaHere.shares, undefined);
  const kaShow = accessRead(hub, "resource", { id: "here" }, ka);
  assert.equal(kaShow.id, "here");
  assert.deepEqual(kaShow.day, []);
  assert.equal(kaShow.windows, undefined);

  const aliceBot = { name: "alice-bot", person: "alice", role: "build", zone: "core", trust: "member" };
  assert.deepEqual(accessRead(hub, "resources", {}, aliceBot).rows.map(r => r.id), ["alice.laptop"]);
  const guest = { name: "guest", person: "guest", trust: "outside" };
  assert.throws(() => accessRead(hub, "resources", {}, guest), { status: 404 });
  hub.tables.granted.add({ person: "guest", zone: "core", level: 1, by: "user", at: 1 });
  assert.deepEqual(accessRead(hub, "resources", {}, guest).rows, []);
  const preview = { ...local, as: "alice" };
  assert.deepEqual(accessRead(hub, "resources", {}, preview).rows, []);
});
