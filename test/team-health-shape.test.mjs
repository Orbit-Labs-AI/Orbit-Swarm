import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { paired } from "./paired.mjs";
import { kernel, person } from "./kernel.mjs";
import { health, openZone, watchHealth } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";
import { book } from "../modules/usage.mjs";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const user = { name: "user", role: "user", person: "user", trust: "own", proof: "terminal" };

test("S121 zone.health detects coord-heavy (ratio & 2h tokens), hollow, thrashing, overloaded and keeps 0 timers/alerts on quiet zones", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000_000 });
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core" }, "user");
  openZone(hub, "core.tmp", { title: "Temp" }, "user");
  openZone(hub, "quiet", { title: "Quiet" }, "user");
  openZone(hub, "core.secret", { title: "Secret", isolated: true }, "user");

  // Quiet zone with 0 active sessions -> 0 timers, 0 zone.unhealthy alerts
  watchHealth(hub, "quiet");
  assert.equal(hub.dueAt("health quiet"), undefined, "quiet idle zone schedules zero timers");
  assert.equal(hub.events.all("WHERE kind = 'zone.unhealthy' AND zone = 'quiet'").length, 0);

  // 1. coord-heavy by ratio: 5 coord/plan/design + 5 build => ratio = 0.50 > 0.40
  const roles = ["coord", "plan", "plan", "design", "design", "build", "build", "build", "build", "build"];
  for (let i = 0; i < roles.length; i++) {
    const name = "a" + i;
    person(hub, name, { zone: "core", role: roles[i] });
    await hub.do("agent.join", { words: ["@" + name, "core/" + roles[i]], options: {} }, user);
  }
  const rep1 = await hub.do("zone.health", { words: ["core"], options: {} }, { ...user, json: true });
  assert.equal(rep1.healthy, false);
  assert.equal(rep1.agents.total, 10);
  assert.equal(rep1.agents.coordPlanDesign, 5);
  assert.equal(rep1.agents.ratio, 0.5);
  assert.ok(rep1.signals.some(s => s.kind === "coord-heavy"));
  assert.ok(hub.events.all("WHERE kind = 'zone.unhealthy' AND zone = 'core'").length >= 1);

  // 2. hollow subzone: core.tmp open 45m with 1 task (and hidden core.secret never leaks to outsider!)
  addTask(hub, { id: "t-one", zone: "core.tmp", title: "Only task", kind: "build" }, "user");
  t.mock.timers.tick(45 * MINUTE);
  const repHollow = health(hub, "core", user);
  const hollowSig = repHollow.signals.find(s => s.kind === "hollow");
  assert.ok(hollowSig);
  assert.ok(hollowSig.zones.includes("core.tmp"));

  // M1: non-isolated worker in core does not see hidden isolated core.secret in hollow zones
  const worker = hub.tables.session.get("a5");
  const repWorker = health(hub, "core", worker);
  const workerHollow = repWorker.signals.find(s => s.kind === "hollow");
  assert.ok(workerHollow?.zones.includes("core.tmp"));
  assert.ok(!workerHollow?.zones.includes("core.secret"));

  // 3. thrashing: agent changes posts >= 3 times in 30m with 0 hand-ins
  for (let k = 0; k < 3; k++) {
    hub.emit("post.held", { ref: "session/a5", zone: "core", by: "user", data: { who: "a5", zone: "core", role: "build" } });
  }
  const repThrash = health(hub, "core", user);
  const thrashSig = repThrash.signals.find(s => s.kind === "thrashing");
  assert.ok(thrashSig && thrashSig.agents.includes("a5"));

  // 4. overloaded: > 10 pending @core questions or oldest > 15m
  hub.tables.message.add({ at: hub.now() - 20 * MINUTE, sender: "a5", to: ["@core"], zone: "core", kind: "question", state: "open", text: "Old q" });
  const repOver = health(hub, "core", user);
  assert.ok(repOver.signals.some(s => s.kind === "overloaded"));
  assert.ok(repOver.backlog.oldestMin >= 20);

  // 5. coord-heavy by 2h token share (>50% non-build/verify tokens, 0 landings) even with <4 agents
  openZone(hub, "tok", { title: "TokenZone" }, "user");
  const p = person(hub, "tok-plan", { zone: "tok", role: "plan" });
  const b = person(hub, "tok-build", { zone: "tok", role: "build" });
  book(hub, p, [{ at: hub.now() - 10 * MINUTE, account: "a/1", input: 8000, output: 2000, read: 0, write: 0, cost: 0 }]);
  book(hub, b, [{ at: hub.now() - 10 * MINUTE, account: "a/1", input: 1000, output: 500, read: 0, write: 0, cost: 0 }]);
  const repTok = health(hub, "tok", user);
  assert.ok(repTok.signals.some(s => s.kind === "coord-heavy"));
});

test("S124 a large export writes one data entry and its preview writes neither a file nor an object", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  h.tx(() => {
    for (let i = 0; i < 10; i++) openZone(h, "core.child" + i, { goal: "A useful goal. ".repeat(480) }, "user");
  });
  const save = dry => h.do("zone.shape", { words: ["core"], options: { to: "core:/large.json" }, dry }, user);
  const before = h.store.value("SELECT count(*) FROM object");
  const shown = await save(true);
  assert.ok(JSON.stringify(shown.shape).length > 65536);
  assert.equal(h.store.value("SELECT count(*) FROM object"), before);
  assert.equal(h.tables.artifact.count(), 0);
  const saved = await save(false);
  const entry = await h.modules.context.open(h, saved.entry, user);
  assert.deepEqual(JSON.parse(entry.text), shown.shape);
  assert.equal(h.tables.artifact.count(), 1);
});

test("S124 applying a non-inline shape by library path previews and commits it once", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  openZone(h, "target", {}, "user");
  const shape = { schema: "swarm.shape.v1", root: "sample", nodes: [{ rel: "", title: "Sample" }, { rel: "worker" }] };
  const to = "core:/shapes/setup.json";
  const entry = await h.modules.context.write(h, { type: "data", path: to, text: JSON.stringify(shape) + " ".repeat(70000) }, user);
  assert.ok(h.objects.info(h.tables.artifact.get(entry.id).digest).bytes > 65536);
  const apply = dry => h.do("zone.shape", { words: ["core"], options: { to, apply: true, under: "target" }, dry });
  assert.deepEqual((await apply(true)).plan.map(p => p.id), ["target.sample", "target.sample.worker"]);
  assert.equal(h.tables.zone.get("target.sample"), undefined);
  assert.deepEqual((await apply(false)).created, ["target.sample", "target.sample.worker"]);
  assert.equal(h.events.count("kind='zone.opened' AND zone='target.sample'"), 1);
});

test("S124 a hidden destination reveals neither its home nor whether it exists", async t => {
  const { a, b, sync } = await paired(t);
  await a.do("zone.open", { words: ["secret"], options: { home: "b", isolated: true } });
  await a.live.helm.propose(() => a.tx(() => {
    a.tables.person.add({ id: "reader", title: "Reader", at: a.now(), salt: "sample" });
    a.tables.granted.add({ zone: "core", person: "reader", level: 3, by: "user", at: a.now() });
  }));
  await sync(a, b);
  const caller = { name: "reader", person: "reader", role: "person", trust: "member", proof: "device" };
  for (const zone of ["secret", "absent"]) {
    const args = { id: "core", to: zone + ":/shape.json" };
    assert.equal(a.ledger.target(a.verbs.get("zone.shape"), args, caller), "a");
    await assert.rejects(a.do("zone.shape", { args }, caller), { status: 404 });
  }
});

test("S124 linked shapes save at the library writer and apply at the new parent's writer", async t => {
  const { a, b, sync } = await paired(t);
  const to = "core:/shapes/new.json";
  await b.do("zone.shape", { words: ["core"], options: { to } });
  await sync(a, b);
  await a.do("zone.shape", { words: ["core"], options: { to, apply: true, under: "pzone" } });
  await sync(b, a);
  assert.equal(b.tables.zone.get("pzone.core").state, "open");
  assert.equal(a.live.helm.homeOf("zone/pzone.core"), "b");
});

test("S124 a member with only a zone lead grant may preview the visible tree", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  hub.tables.person.add({ id: "alice", at: 1, salt: "a" });
  hub.tables.granted.add({ person: "alice", zone: "core", level: 4, by: "user", at: 1 });
  const alice = { name: "alice", person: "alice", trust: "member", proof: "device" };
  const result = await hub.do("zone.shape", { args: { id: "core" }, dry: true }, alice);
  assert.equal(result.shape.root, "core");
  assert.equal(hub.tables.artifact.count(), 0);
});

test("P23 a build agent can open a child, then save and read its tree by vault address", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  openZone(h, "core.ui", {}, "user");
  const writer = person(h, "ada", { zone: "core.ui", role: "build", person: "user", trust: "own" });
  h.emit("session.opened", { ref: "session/ada", zone: writer.zone, by: "user", data: { role: writer.role } });
  await h.do("zone.open", { words: ["core.ui.btn"] }, writer);
  const to = "core.ui:/tpl-shape.json";
  const result = await h.do("zone.shape", { words: ["core.ui"], options: { to } }, writer);
  const entry = h.modules.context.resolve(h, to, writer);
  assert.equal("A" + entry.id, result.entry);
  assert.equal(JSON.parse(h.objects.inline(entry.digest)).nodes[1].rel, "btn");
  await assert.rejects(h.do("zone.shape", { words: ["core.ui"], options: { to } }, writer), /occupied/);
  assert.equal(h.tables.artifact.get(entry.id).version, 1);
});

test("S124 + M1 zone.shape exports without sessions/secrets/hidden zones, previews with --dry, and rechecks rights/caps on apply", async t => {
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core", goal: "Main", most: 12 }, "user");
  openZone(hub, "core.parser", { title: "Parser", most: 6, joins: "near" }, "user");
  openZone(hub, "core.index", { title: "Index", most: 6, joins: "free" }, "user");
  openZone(hub, "core.secret", { title: "Secret", isolated: true }, "user");
  person(hub, "ada", { zone: "core", role: "build" });
  openZone(hub, "core", { chief: "ada", project: { repo: "git@private:secret", token: "ghp_123" } }, "user");

  // Non-isolated agent exports core -> hidden core.secret, sessions, chief, project/secrets are ALL stripped!
  hub.emit("session.opened", { ref: "session/ada", zone: "core", by: "user", data: { who: "ada", role: "build" } });
  const ada = { ...hub.tables.session.get("ada"), person: "user", trust: "own" };
  const exp = await hub.do("zone.shape", { words: ["core"], options: { to: "core:team-shape.json" } }, ada);
  const saved = hub.tables.artifact.get(Number(exp.entry.slice(1)));
  assert.equal(saved.version, 1);
  assert.deepEqual(JSON.parse(hub.objects.inline(saved.digest).toString()), exp.shape);
  const ids = exp.shape.nodes.map(n => n.rel);
  assert.deepEqual(ids, ["", "index", "parser"]);
  const jsonText = JSON.stringify(exp.shape);
  assert.ok(!jsonText.includes("secret"), "hidden isolated zone excluded");
  assert.ok(!jsonText.includes("ada"), "sessions/chief excluded");
  assert.ok(!jsonText.includes("ghp_123"), "project/secrets excluded");

  // Dry apply under v2 checks everything without creating any rows
  openZone(hub, "v2", { title: "V2" }, "user");
  const dryRes = await hub.do("zone.shape", { words: ["core"], options: { to: "core:team-shape.json", apply: true, under: "v2" }, dry: true }, user);
  assert.equal(dryRes.dry, true);
  assert.deepEqual(dryRes.plan.map(p => p.id), ["v2.core", "v2.core.index", "v2.core.parser"]);
  assert.equal(hub.tables.zone.get("v2.core"), undefined, "--dry makes zero DB writes");

  // Apply creates the whole topology cleanly
  const applied = await hub.do("zone.shape", { words: ["core"], options: { to: "core:team-shape.json", apply: true, under: "v2" } }, user);
  assert.deepEqual(applied.created, ["v2.core", "v2.core.index", "v2.core.parser"]);
  assert.equal(hub.tables.zone.get("v2.core.parser").most, 6);
  assert.equal(hub.tables.zone.get("v2.core.index").joins, "free");

  // Recheck creation rights: non-admin agent cannot apply a shape containing an isolated zone
  const isoExp = await hub.do("zone.shape", { words: ["core.secret"], options: { to: "core:iso-shape.json" } }, user);
  assert.equal(isoExp.shape.nodes[0].isolated, true);
  await assert.rejects(
    hub.do("zone.shape", { words: ["core"], options: { to: "core:iso-shape.json", apply: true, under: "v2" }, dry: true }, ada),
    e => e.code === "person" || e.code === "right"
  );
  assert.equal(hub.tables.zone.get("v2.secret"), undefined);
});
