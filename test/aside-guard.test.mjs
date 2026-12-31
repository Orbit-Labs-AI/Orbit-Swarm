import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel } from "./kernel.mjs";
import { errorBody } from "../core/answer.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";

async function setupBoard(t) {
  const hub = kernel(t);
  hub.tx(() => {
    openZone(hub, "core", { title: "Core" }, "user");
    openZone(hub, "core.sub", { title: "Core Sub" }, "user");
    openZone(hub, "other", { title: "Other" }, "user");
    hub.tables.person.add({ id: "ada", title: "Ada", state: "open", at: hub.now(), salt: "salt1" });
    hub.tables.granted.add({ person: "ada", zone: "core", level: 3, by: "user", at: hub.now() });
    hub.tables.granted.add({ person: "ada", zone: "other", level: 3, by: "user", at: hub.now() });
    addTask(hub, { id: "T1", zone: "core", title: "Core work" }, "user");
    addTask(hub, { id: "T2", zone: "other", title: "Other work" }, "user");
  });
  await hub.start();
  return hub;
}

const ada = { name: "ada", person: "ada", role: "member", trust: "member" };

test("F-02 harmless unknown columns on task/message stay in aside without disrupting reads or writes", async t => {
  const hub = await setupBoard(t);
  hub.store.run("INSERT INTO aside VALUES ('task', ?, 'future_note', ?)", JSON.stringify({ id: "T1" }), JSON.stringify("harmless"));
  hub.store.run("INSERT INTO aside VALUES ('message', ?, 'future_tag', ?)", JSON.stringify({ id: 1 }), JSON.stringify("harmless"));

  const rows = hub.read("tasks", { zone: "core" }, ada);
  assert.ok(rows.rows.some(r => r.id === "T1"));
  const created = await hub.do("task.add", { args: { zone: "core", title: "Still works" } }, ada);
  assert.ok(created.id);
});

test("F-02 unknown security-critical column on zone blocks affected zone and descendants with HTTP 426 old while unrelated zones continue", async t => {
  const hub = await setupBoard(t);
  hub.store.run("INSERT INTO aside VALUES ('zone', ?, 'strict_isolation', ?)", JSON.stringify({ id: "core" }), JSON.stringify(true));

  // Affected zone and descendant zone fail closed with HTTP 426 old (even for local owner)
  for (const who of [undefined, ada]) {
    assert.throws(() => hub.read("tasks", { zone: "core" }, who), err => {
      assert.equal(err.error, "old");
      assert.equal(err.status, 426);
      assert.equal(errorBody(err, "zh").status, 426);
      assert.match(errorBody(err, "zh").say, /升级 Swarm/);
      return true;
    });
    assert.throws(() => hub.read("tasks", { zone: "core.sub" }, who), { error: "old", status: 426 });
    await assert.rejects(() => hub.do("task.add", { args: { zone: "core", title: "Blocked" } }, who), { error: "old", status: 426 });
  }

  // Direct local ledger update on the critical row itself also fails closed with 426 old
  assert.throws(() => hub.tx(() => hub.tables.zone.set("core", { title: "Edited" })), { error: "old", status: 426 });

  // Unrelated zone continues operating normally
  const otherRows = hub.read("tasks", { zone: "other" }, ada);
  assert.ok(otherRows.rows.some(r => r.id === "T2"));
  const added = await hub.do("task.add", { args: { zone: "other", title: "Other still works" } }, ada);
  assert.ok(added.id);

  // Upgrade-safe ops stay available
  assert.ok(hub.read("me"));

  // Adopting aside after upgrade clears the block
  hub.store.run("DELETE FROM aside WHERE tbl='zone'");
  assert.ok(hub.read("tasks", { zone: "core" }, ada).rows.some(r => r.id === "T1"));
});

test("F-02 unknown column on granted fails closed with HTTP 426 old for affected member+zone while other zones continue", async t => {
  const hub = await setupBoard(t);
  hub.store.run("INSERT INTO aside VALUES ('granted', ?, 'max_scope', ?)",
    JSON.stringify({ person: "ada", zone: "core" }), JSON.stringify("read-only"));

  assert.throws(() => hub.read("tasks", { zone: "core" }, ada), { error: "old", status: 426 });
  await assert.rejects(() => hub.do("task.add", { args: { zone: "core", title: "Blocked grant" } }, ada), { error: "old", status: 426 });

  // Unrelated zone for ada still works
  assert.ok(hub.read("tasks", { zone: "other" }, ada).rows.some(r => r.id === "T2"));

  // Mutating the affected granted row fails closed with 426 old
  assert.throws(() => hub.tx(() => hub.store.run("UPDATE granted SET level=4 WHERE person='ada' AND zone='core'")),
    { error: "old", status: 426 });
});

test("F-02 unknown column on wipe and unknown critical tables fail closed with HTTP 426 old while upgrade ops remain open", async t => {
  const hub = await setupBoard(t);
  hub.tx(() => hub.tables.wipe.add({ id: "w1", ref: "message/1", zone: null, hub: "here", seq: 1, at: hub.now(), digests: [] }));
  hub.store.run("INSERT INTO aside VALUES ('wipe', ?, 'cascade_mode', ?)", JSON.stringify({ id: "w1" }), JSON.stringify("strict"));

  assert.throws(() => hub.read("tasks", { zone: "other" }, ada), { error: "old", status: 426 });
  await assert.rejects(() => hub.do("task.add", { args: { zone: "other", title: "Blocked by wipe" } }), { error: "old", status: 426 });
  assert.ok(hub.read("me"));

  // Clear wipe aside; test zone-scoped unknown critical table
  hub.store.run("DELETE FROM aside WHERE tbl='wipe'");
  hub.store.run("INSERT INTO aside VALUES ('access_policy', ?, 'zone', ?)", JSON.stringify({ id: "p1" }), JSON.stringify("core"));
  hub.store.run("INSERT INTO aside VALUES ('access_policy', ?, 'rule', ?)", JSON.stringify({ id: "p1" }), JSON.stringify("deny"));

  assert.throws(() => hub.read("tasks", { zone: "core" }, ada), { error: "old", status: 426 });
  assert.ok(hub.read("tasks", { zone: "other" }, ada).rows.some(r => r.id === "T2"));
});
