import "./home.mjs";
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { CODE } from "../core/paths.mjs";
import { kernel, person, root, stop } from "./kernel.mjs";
import { paired } from "./paired.mjs";
import { addTask, move } from "../modules/task.mjs";
import { openZone, reopenAutoZone, retentionOf } from "../modules/zone.mjs";
import { baseRole, chiefRoleOf, roleLevel } from "../modules/post.mjs";
import { board, build, get, list, ready } from "../modules/type/registry.mjs";

test("14.3 all ten built-in role JSON files register and compile through type registry with derived base ceiling", t => {
  const h = kernel(t);
  board(h, "role", { folder: path.join(CODE, "types", "role"), keys: {}, facts: {} });
  ready(h);
  const all = list(h, "role");
  assert.equal(all.length, 10);
  const verify = get(h, "role", "verify");
  assert.equal(verify.zh, "测试员");

  // Derive custom role from verify and from coord through the real type registry.
  const auditor = build(h, {
    board: "role", id: "auditor", base: "verify",
    title: "Auditor", zh: "审计员",
    about: "Audits security checklists independently.",
    differs: "Focuses on security checklists within verify ceiling."
  }, verify);
  const subCoord = build(h, {
    board: "role", id: "sub-coord", base: "coord",
    title: "Sub Coordinator", zh: "子协调员",
    about: "Coordinates a specialized subzone.",
    differs: "Derived from coord and subject to single chief uniqueness."
  }, get(h, "role", "coord"));

  const lookup = id => ({ auditor, "sub-coord": subCoord })[id] ?? get(h, "role", id);
  assert.equal(baseRole(h, "auditor", lookup), "verify");
  assert.equal(roleLevel(h, "auditor", lookup), 3);
  assert.equal(chiefRoleOf(h, "auditor", lookup), null);
  assert.equal(baseRole(h, "sub-coord", lookup), "coord");
  assert.equal(roleLevel(h, "sub-coord", lookup), 4);
  assert.equal(chiefRoleOf(h, "sub-coord", lookup), "coord");
});

test("P4 auto-close persists idleSince/wake, resumes remaining interval across restart, cancels on new work, and respects --keep", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  const file = root + "/auto-close.sqlite";
  const h = kernel(t, file);
  await h.do("zone.open", { words: ["core", "Core"] });
  await h.do("zone.open", { words: ["core.parser", "Parser"] });
  await h.do("zone.open", { words: ["core.kept", "Kept"], options: { keep: true } });

  // Finish one task in each child; core.parser starts idle countdown, core.kept never auto-closes.
  const t1 = addTask(h, { id: "p1", zone: "core.parser", title: "parse" }, "user");
  const t2 = addTask(h, { id: "k1", zone: "core.kept", title: "keep" }, "user");
  move(h, t1.id, "done", "user");
  move(h, t2.id, "done", "user");

  const mid = h.tables.zone.get("core.parser");
  assert.equal(mid.idleSince, 1_000_000);
  assert.equal(mid.wake, 1_600_000);
  assert.equal(h.tables.zone.get("core.kept").wake, null);

  // Advance 4 minutes, restart hub, and confirm remaining 6 minutes (not a fresh 10 minutes!) closes it.
  t.mock.timers.tick(4 * 60_000);
  await stop(h);
  const h2 = kernel(t, file);
  await h2.start();
  t.mock.timers.tick(5 * 60_000 + 59_000);
  assert.equal(h2.tables.zone.get("core.parser").state, "open");
  t.mock.timers.tick(1_000);
  assert.equal(h2.tables.zone.get("core.parser").state, "closed");
  assert.equal(h2.tables.zone.get("core.kept").state, "open");

  // Auto-closed zone can reopen via reopenAutoZone; manually closed zone cannot.
  reopenAutoZone(h2, "core.parser", "hub");
  assert.equal(h2.tables.zone.get("core.parser").state, "open");
  await h2.do("zone.close", { words: ["core.parser", "done by hand"] });
  assert.throws(() => reopenAutoZone(h2, "core.parser", "hub"), /manually/);
  await assert.rejects(h2.do("task.add", { args: { title: "Late task", zone: "core.parser" } }), /manually/);
  assert.equal(h2.tables.zone.get("core.parser").state, "closed");
});

test("P4 leaving worker or new task cancels persisted auto-close timer", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  const h = kernel(t);
  await h.do("zone.open", { words: ["core", "Core"] });
  await h.do("zone.open", { words: ["core.sub", "Sub"] });
  const t1 = addTask(h, { id: "s1", zone: "core.sub", title: "one" }, "user");
  move(h, t1.id, "done", "user");
  assert.equal(h.tables.zone.get("core.sub").wake, 2_600_000);

  // A new task arriving before 10m clears idleSince and wake.
  t.mock.timers.tick(5 * 60_000);
  const t2 = addTask(h, { id: "s2", zone: "core.sub", title: "two" }, "user");
  assert.equal(h.tables.zone.get("core.sub").idleSince, null);
  assert.equal(h.tables.zone.get("core.sub").wake, null);
  t.mock.timers.tick(10 * 60_000);
  assert.equal(h.tables.zone.get("core.sub").state, "open");

  // An active non-coordinator worker blocks auto-close even when all tasks are done; leaving drains and ends once its bound task finishes.
  person(h, "ada", { zone: "core.sub", role: "build" });
  h.store.run("INSERT INTO post(session,zone,role,state,since) VALUES ('ada','core.sub','build','held',1)");
  move(h, t2.id, "done", "user");
  assert.equal(h.tables.zone.get("core.sub").wake, null);
  h.store.run("UPDATE post SET state = 'ended', ended = ? WHERE session = 'ada'", h.now());
  h.emit("post.ended", { ref: "session/ada", zone: "core.sub", by: "hub", data: { who: "ada", zone: "core.sub", role: "build" } });
  assert.ok(h.tables.zone.get("core.sub").wake > h.now());
});

test("14.2 vault.open, vault.set, zone.set --retention/--chief/--most split-home and reserved names", async t => {
  const h = kernel(t);
  await h.do("zone.open", { words: ["core", "Core"] });
  h.modules.context.types(h);
  await h.do("vault.open", { words: ["core.archive", "Archive"], options: { types: "report,decision", quota: 512, old: 90 } });
  const v = h.tables.zone.get("core.archive");
  assert.equal(v.kind, "vault");
  assert.equal(v.room, 512);
  assert.equal(v.old, 90);
  assert.deepEqual(v.types, ["report", "decision"]);
  assert.equal(v.auto, 0);
  await assert.rejects(h.do("zone.open", { words: ["core.archive.sub"] }), /parent/);
  await h.do("vault.set", { words: ["core.archive"], options: { quota: 1024, old: 180 } });
  assert.equal(h.tables.zone.get("core.archive").room, 1024);

  // Reserved names refused cleanly.
  await assert.rejects(h.do("zone.open", { words: ["lead"] }), /unavailable/);
  await assert.rejects(h.do("zone.open", { words: ["guest"] }), /unavailable/);

  // Retention inheritance and human-only shortening.
  await h.do("zone.set", { words: ["core"], options: { retention: JSON.stringify({ events: 500, details: 60 }) } });
  await h.do("zone.open", { words: ["core.ui", "UI"] });
  assert.deepEqual(retentionOf(h, "core.ui"), { events: 500, details: 60, runs: 90, messages: null });
  assert.deepEqual(retentionOf(h, "core.ui", { events: 10, details: 20, runs: 30 }),
    { events: 500, details: 60, runs: 30, messages: null });
  const coord = person(h, "c-ui", { zone: "core.ui", role: "coord", person: "user", trust: "own" });
  h.emit("session.opened", { ref: "session/c-ui", zone: "core.ui", by: "user", data: { role: "coord" } });
  // Extending retention is allowed for coordinator; shortening requires human admin.
  await h.do("zone.set", { words: ["core.ui"], options: { retention: JSON.stringify({ details: 90 }) } }, coord);
  assert.equal(retentionOf(h, "core.ui").details, 90);
  await assert.rejects(
    h.do("zone.set", { words: ["core.ui"], options: { retention: JSON.stringify({ details: 15 }) } }, coord),
    /human administrator/
  );
  // Human owner can shorten retention.
  await h.do("zone.set", { words: ["core.ui"], options: { retention: JSON.stringify({ details: 15 }) } });
  assert.equal(retentionOf(h, "core.ui").details, 15);

  // --chief sets and clears coordinator post cleanly.
  await h.do("zone.set", { words: ["core.ui"], options: { chief: "@c-ui" } });
  assert.equal(h.tables.zone.get("core.ui").chief, "c-ui");
  await h.do("zone.set", { words: ["core.ui"], options: { chief: "none" } });
  assert.equal(h.tables.zone.get("core.ui").chief, null);
  assert.equal(h.store.value("SELECT state FROM post WHERE session = 'c-ui' AND zone = 'core.ui'"), "ended");

  // --most 0 removes local cap; split-home cap is rejected.
  await h.do("zone.set", { words: ["core"], options: { most: "4" } });
  assert.equal(h.tables.zone.get("core").most, 4);
  await h.do("zone.set", { words: ["core"], options: { most: "0" } });
  assert.equal(h.tables.zone.get("core").most, null);
  h.tables.zone.set("core", { home: "studio" });
  h.tables.zone.set("core.ui", { home: "laptop" });
  await assert.rejects(h.do("zone.set", { words: ["core"], options: { most: "6" } }), /multiple homes/);
});

test("D4 closing a distributed subtree resumes at the remaining children before closing the parent", async t => {
  const { a, b, sync } = await paired(t);
  await a.do("zone.open", { words: ["core.branch"], options: { home: "b" } });
  await a.do("zone.open", { words: ["core.spent"], options: { home: "b" } });
  await sync(b, a);
  const task = b.tx(() => addTask(b, { zone: "core.branch", title: "Remote work" }, "user"));
  await sync(b, a);
  const close = (anyway, dry) => a.do("zone.close", { words: ["core", "wrap up"], options: { anyway }, dry });
  await assert.rejects(close(false), /open child|open task/);
  await close(true, true);
  assert.equal(b.tables.zone.get("core.branch").state, "open");
  await b.do("zone.close", { words: ["core.spent", "finished earlier"] });
  await sync(b, a);
  const cut = t.mock.method(a.peer, "ids", () => []);
  await assert.rejects(close(true), /unreachable/);
  assert.equal(a.tables.zone.get("core").state, "open");
  cut.mock.restore();
  await close(true);
  await sync(a, b);
  assert.equal(b.tables.task.get(task.id).state, "dropped");
  for (const h of [a, b]) {
    for (const id of ["core", "core.branch", "core.spent"]) assert.equal(h.tables.zone.get(id).state, "closed");
    assert.equal(h.tables.zone.get("pzone").state, "open");
  }
  assert.equal(b.events.count("kind='zone.closed' AND zone='core.spent'"), 1);
});

test("14.2 zone.close refuses open children/tasks without --anyway and closes deepest-first with --anyway", async t => {
  const h = kernel(t);
  await h.do("zone.open", { words: ["core", "Core"] });
  await h.do("zone.open", { words: ["core.ui", "UI"] });
  await h.do("zone.open", { words: ["core.ui.forms", "Forms"] });
  addTask(h, { id: "f1", zone: "core.ui.forms", title: "form work" }, "user");

  await assert.rejects(h.do("zone.close", { words: ["core"] }), /1 open task and 2 open child zones/);
  await h.do("zone.close", { words: ["core", "sunset"], options: { anyway: true } });
  assert.equal(h.tables.zone.get("core.ui.forms").state, "closed");
  assert.equal(h.tables.zone.get("core.ui").state, "closed");
  assert.equal(h.tables.zone.get("core").state, "closed");
  assert.equal(h.tables.task.get("f1").state, "dropped");

  // Verify zone.closed events were emitted deepest-first.
  const closedOrder = h.events.all("WHERE kind = 'zone.closed' ORDER BY seq").map(e => e.zone);
  assert.deepEqual(closedOrder, ["core.ui.forms", "core.ui", "core"]);
});

test("D4 --machine includes secondary posts and visible ancestors so parent rolls up once", t => {
  const h = kernel(t);
  for (const z of ["core", "core.ui", "core.data"]) openZone(h, z, {}, "user");
  person(h, "bea", { zone: "core.ui", machine: "remote", role: "verify" });
  for (const z of ["core.ui", "core.data"]) h.store.run(
    'INSERT INTO post(session,zone,role,state,since,"by") VALUES (?,?,?,?,?,?)',
    "bea", z, "verify", "held", 1, "user"
  );
  const rows = h.read("zones", { machine: "remote" });
  const counts = Object.fromEntries(rows.map(z => [z.id, [z.own.agents, z.all.agents]]));
  assert.deepEqual(counts, { core: [0, 1], "core.ui": [1, 1], "core.data": [1, 1] });
});
