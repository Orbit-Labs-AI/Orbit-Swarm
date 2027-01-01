import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { report, reserve } from "../modules/resource.mjs";
import { local, through } from "../core/rights.mjs";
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

  // Isolated-zone owner resources must never leak to a zone-confined program door or an outside-zone agent
  await hub.do("zone.open", { args: { id: "docs", title: "Docs" } }, local);
  await hub.do("zone.open", { args: { id: "secret", title: "Secret", isolated: true } }, local);
  hub.tables.resource.put({
    id: "owner-secret-gpu", kind: "thing", person: "user", node: "here", zone: "secret",
    have: { jobs: 1 }, free: { jobs: 1 }, state: "ready", why: "private-reason", n: 1, seen: 1
  });
  hub.tables.resource.put({
    id: "owner-docs-box", kind: "thing", person: "user", node: "here", zone: "docs",
    have: { jobs: 1 }, free: { jobs: 1 }, state: "ready", why: "docs-only", n: 1, seen: 1
  });
  const prog = await hub.do("program.add", { args: { name: "docbot", right: "see", zone: ["docs"], token: true } }, local);
  const devRow = hub.tables.device.first("WHERE kind='program' AND session=?", prog.name ?? "docbot");
  const progCaller = { person: "user", name: devRow.session, session: devRow.session, role: "program", zone: "docs", end: devRow.id, trust: "swarm", proof: null };
  const progList = accessRead(hub, "resources", {}, progCaller).rows;
  assert.deepEqual(progList.map(r => r.id), ["owner-docs-box"], "docs-only program door must not see isolated secret or global owner resources");
  assert.throws(() => accessRead(hub, "resource", { id: "owner-secret-gpu" }, progCaller), { status: 404 });

  // Owner's agent in core still sees unzoned owner resources, but NOT owner's isolated secret zone resource
  const kaIds = accessRead(hub, "resources", {}, ka).rows.map(r => r.id).sort();
  assert.ok(kaIds.includes("here"), "agent still sees unzoned person resource");
  assert.equal(kaIds.includes("owner-secret-gpu"), false, "agent outside secret zone must not see isolated-zone resource");
  assert.throws(() => accessRead(hub, "resource", { id: "owner-secret-gpu" }, ka), { status: 404 });
});

test("S5-07(3) harness set --most lowers account width even when old width lacked base and preserves backoff", async t => {
  const hub = kernel(t);
  await report(hub, { ...sample, has: ["play", "git"] });
  hub.tables.harness.put({
    id: "play", version: "1", state: "good", good: { version: "1" }, use: 1,
    accounts: ["play"], models: [{ id: "play", family: "play", account: "play" }]
  });
  // Simulate a legacy/accountFor row with width.places=8 and no width.base
  hub.tables.resource.put({
    id: "here/play", node: "here", kind: "account", person: "user",
    have: { jobs: 8 }, width: { places: 8 }, most: {}, has: ["play"], state: "ready", seen: hub.now()
  });
  await hub.do("harness.set", { words: ["play"], options: { most: 2 } });
  const lowered = hub.tables.resource.get("here/play");
  assert.equal(lowered.have.jobs, 2);
  assert.equal(lowered.width.places, 2);
  assert.equal(lowered.width.base, 2);

  // Backoff stays clamped below target even when --most is raised
  hub.tables.resource.set("here/play", { width: { places: 1, base: 2, refused: hub.now() } });
  await hub.do("harness.set", { words: ["play"], options: { most: 5 } });
  const backed = hub.tables.resource.get("here/play");
  assert.equal(backed.width.places, 1);
  assert.equal(backed.width.base, 5);
});

test("S4-04 resource list/show projects live booked leases without double-counting measured or --most; demoLook reports measured", async t => {
  const { demoLook } = await import("../modules/machine.mjs");
  const { full, places } = await import("../modules/dispatch/choice.mjs");
  const hub = kernel(t);
  await report(hub, { cores: 12, cpu: 0, memory: 64, free: 60, disk: 80, totalDisk: 100, has: ["play"] });
  await hub.do("resource.set", { words: ["here"], options: { most: "cores=6" } });
  // Without live leases, --most cap does NOT appear as used cores
  assert.equal(hub.read("resource", { id: "here" }).free.cores, 12);

  // Add 14 active 1-core leases (like demo crew at t=0): list() and show() report 0 free (12 / 12 used), never 12 free (0 / 12 used)
  for (let i = 1; i <= 14; i++) {
    hub.tables.lease.add({
      id: "demo-" + i, node: "here", what: "work", person: "user", state: "held", digest: "dd-" + i,
      request: { cores: 1, memory: 2 }, takes: { here: { cores: 1, memory: 2 } }, epoch: [1, 1], ahead: i, asked: i
    });
  }
  const shown = hub.read("resource", { id: "here" });
  const listed = hub.read("resources", {}).rows.find(r => r.id === "here");
  assert.equal(shown.free.cores, 0);
  assert.equal(listed.free.cores, 0);
  assert.equal(shown.free.memory, 32);

  // demoLook reports measured so machineRow does not assign swarm CPU to load.others or drive places() to 0
  const prevDemo = process.env.SWARM_DEMO, prevCrew = process.env.SWARM_DEMO_CREW;
  process.env.SWARM_DEMO = "1";
  process.env.SWARM_DEMO_CREW = "1";
  try {
    const look = demoLook(hub);
    assert.ok(look.measured.cores > 0, "demoLook must report measured cores");
    await report(hub, look);
    const machineRow = hub.tables.resource.get("here");
    assert.ok((machineRow.load.others.cores ?? 0) < 0.1, "swarm CPU must not be charged to load.others");
    hub.tables.resource.set("here", { most: {} });
    assert.ok(places(hub) > 0, "places() must stay positive on healthy crew demo");
  } finally {
    if (prevDemo == null) delete process.env.SWARM_DEMO; else process.env.SWARM_DEMO = prevDemo;
    if (prevCrew == null) delete process.env.SWARM_DEMO_CREW; else process.env.SWARM_DEMO_CREW = prevCrew;
  }

  // full(hub) never prints "all 0 places are taken"
  hub.tables.resource.set("here", { state: "off" });
  assert.equal(full(hub), "this machine takes no new work");
  hub.tables.resource.set("here", { state: "away" });
  assert.equal(full(hub), "the machine is offline");
  hub.tables.resource.set("here", { state: "ready", load: { ...hub.tables.resource.get("here").load, battery: 0.1 } });
  assert.equal(full(hub), "battery is low");
  hub.tables.resource.set("here", { state: "ready", load: { ...hub.tables.resource.get("here").load, battery: 1 } });
  hub.setTo("most", 0);
  const zeroSay = full(hub);
  assert.equal(zeroSay, "the machine has no room");
  assert.doesNotMatch(zeroSay, /all 0 places/);
});

test("H4 custom resource probe executes with local-owner consent, upserts NDJSON supply, and shuts stale rows on failure", async t => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { root } = await import("./kernel.mjs");
  const { local } = await import("../core/rights.mjs");
  const { probeCustomResources } = await import("../modules/resource.mjs");
  const hub = kernel(t);
  await hub.start();

  const dir = fs.mkdtempSync(path.join(root, "probe-"));
  const modeFile = path.join(dir, "mode.txt");
  const scriptFile = path.join(dir, "phone.mjs");
  fs.writeFileSync(modeFile, "ok");
  fs.writeFileSync(scriptFile, [
    'import fs from "node:fs";',
    'const mode = fs.readFileSync(process.argv[2], "utf8").trim();',
    'if (mode === "fail") process.exit(1);',
    'if (mode === "bad") { console.log("not-json"); process.exit(0); }',
    'console.log(JSON.stringify({ id: "pixel-1", have: { jobs: 2 }, has: ["android", "usb"], state: "ready" }));'
  ].join("\n"));

  const cmd = JSON.stringify(process.execPath) + " " + JSON.stringify(scriptFile) + " " + JSON.stringify(modeFile);
  const typeDef = {
    board: "resource", id: "phone", base: "thing", title: "Phone", about: "Test phones", differs: "Probed over USB",
    rules: { probe: cmd }
  };

  // Remote member (alice) adds a resource type with probe: must NOT run until local owner consents via type.allow
  hub.tables.person.add({ id: "alice", at: 1, salt: "a" });
  hub.store.run("INSERT INTO granted(person,zone,level,by,at) VALUES('alice','*',4,'user',1)");
  const alice = { name: "alice", person: "alice", trust: "member", proof: "device" };
  await hub.do("type.add", { args: { file: { name: "phone.json", text: JSON.stringify(typeDef) } } }, alice);

  await probeCustomResources(hub);
  assert.equal(hub.tables.resource.get("here/pixel-1"), undefined, "unconsented remote probe must never execute");

  // Local owner previews and grants consent via type.allow
  const preview = await hub.do("type.allow", { args: { type: "resource/phone" } }, local);
  assert.ok(preview.ticket && preview.confirmed);
  await hub.do("type.allow", { args: { type: "resource/phone", ticket: preview.ticket, confirmed: preview.confirmed } }, local);

  await probeCustomResources(hub);
  const row = hub.tables.resource.get("here/pixel-1");
  assert.ok(row, "consented probe must upsert here/pixel-1");
  assert.equal(row.kind, "phone");
  assert.deepEqual(row.have, { jobs: 2 });
  assert.deepEqual(row.has, ["android", "usb"]);
  assert.equal(row.state, "ready");

  // When probe fails, previously probed rows are shut instead of reusing stale supply
  fs.writeFileSync(modeFile, "fail");
  await probeCustomResources(hub);
  const shutRow = hub.tables.resource.get("here/pixel-1");
  assert.equal(shutRow.state, "shut");
  assert.deepEqual(shutRow.free, { jobs: 0 });
  assert.match(shutRow.why, /probe failed/);
});

test("multi-machine cluster: resource.list --type, boot, SSE machine rows, and harnesses expose peer machines beyond 50 model rows", async t => {
  const hub = kernel(t);
  await hub.do("link.init", { words: ["macmini"] });
  hub.peer.remember("mbp", "a".repeat(64));
  hub.peer.ids = () => ["mbp"];
  const now = hub.now();
  const manyModels = Array.from({ length: 80 }, (_, i) => ({
    id: `macmini/model/p/m${String(i).padStart(3, "0")}`, kind: "model", have: { jobs: 4 }
  }));
  await report(hub, sample, [{ id: "macmini/acct1", kind: "account", have: { jobs: 4 } }, ...manyModels]);
  hub.tables.resource.put({
    id: "mbp", kind: "machine", node: "mbp", person: "user", state: "ready",
    have: { cores: 18, memory: 64, disk: 600 }, free: { cores: 16, memory: 40, disk: 500 }, seen: now
  });
  hub.tables.resource.put({
    id: "mbp/acct1", kind: "account", node: "mbp", person: "user", state: "ready",
    have: { jobs: 4 }, free: { jobs: 4 }, seen: now
  });
  hub.live.remoteHarnesses = new Map([["mbp", [{
    id: "pi", version: "1.12.0", state: "good", good: { version: "1.12.0" }, use: 1, machine: "mbp", person: "user",
    accounts: ["acct1"], models: ["acct1/m1"], tried: [{ step: "start", ok: true }], checked: hub.now()
  }]]]);

  const phone = { name: "user", person: "user", role: "member", trust: "outside", proof: "device", surface: "phone" };
  for (const who of [local, phone]) {
    const w = through(hub, who);
    assert.deepEqual(w.read("resources", { type: "machine", limit: 200 }, who).rows.map(r => r.id), ["macmini", "mbp"]);
    assert.deepEqual(w.read("resources", { type: "account", limit: 200 }, who).rows.map(r => r.id), ["macmini/acct1", "mbp/acct1"]);
    const boot = w.read("boot", {}, who);
    assert.deepEqual(boot.machines.map(m => [m.id, m.online, m.cores]), [["macmini", true, 8], ["mbp", true, 18]]);
    const mbpRow = w.row("machine/mbp");
    assert.equal(mbpRow.id, "mbp");
    assert.equal(mbpRow.cores, 18);
    assert.equal(mbpRow.online, true);
  }
  const harnesses = hub.read("harnesses", {}, local);
  assert.ok(harnesses.some(h => h.id === "pi" && h.machine === "mbp" && h.tried.length === 1));
});
