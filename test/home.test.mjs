import assert from "node:assert/strict";
import test from "node:test";
import { kernel } from "./kernel.mjs";
import { authority, moveHome, finishMove } from "../core/home.mjs";

const move = { zone: "core", epoch: 3, hub: "c", was: "b", since: ["a", 7] };
const end = { by: "b", n: 4 };

test("I4 S47 only the old writer can hand over, and only after reaching the previous end", () => {
  assert.equal(authority(move, { a: 6 }, end), undefined);
  assert.equal(authority(move, { a: 7, b: 3 }, end), "b");
  assert.equal(authority(move, { a: 7, b: 4 }, end), "c");
  assert.equal(authority(move, { a: 7, b: 40 }, undefined), "b");
  assert.equal(authority(move, {}, undefined, id => id === "b" ? "a" : undefined), "c");
  assert.equal(authority(move, { a: 7, b: 4 }, end, id => id === "c" ? "a" : undefined), "a");
  assert.throws(() => authority(move, { a: 7 }, end, id => id), /circular/);
});

test("I4 S47 handing off a zone is ordered by the group and the origin; an offline origin never times out", async t => {
  const hub = kernel(t);
  hub.later = () => {};
  hub.peer = { id: "a", seed: "a", own: { generation: { life: 1, incarnation: "move" } },
    handle() {}, stop() {}, async request() { throw Error("offline"); }, voters: () => ["a"], copies: () => ["a", "b", "c"] };
  hub.join("a");
  const helm = hub.live.helm;
  await helm.tick();
  await hub.do("zone.open", { words: ["core"], options: { home: "a" } });
  await hub.do("zone.open", { words: ["notes"], options: { home: "a" } });
  for (const id of ["core", "notes"]) hub.tables.zone.set(id, { project: { repo: "/workspace" } });
  const before = hub.ledger.vector();
  assert.equal(helm.writer("core.docs", before), "a");
  await assert.rejects(moveHome(hub, "core", "b", { lag: 1001 }), /behind/);
  const row = await moveHome(hub, "core", "b", { lag: 0 });
  assert.equal(row.epoch, 2);
  assert.equal(helm.writer("notes"), "a");
  assert.deepEqual(hub.ledger.homeOf("notes").line, row.line);
  assert.equal(helm.writer("core.docs", before), "a");
  assert.equal(helm.writer("core.docs"), "a");
  await assert.rejects(moveHome(hub, "core", "c", { lag: 0 }), /handover/);
  const n = await finishMove(hub, row);
  assert.equal(helm.writer("core.docs"), "b");
  assert.equal(helm.writer("notes"), "b");
  assert.equal(helm.writer("notes", { ...hub.ledger.vector(), a: n - 1 }), "a");
  assert.equal(helm.writer("core", { ...hub.ledger.vector(), a: n - 1 }), "a");
  assert.equal(await finishMove(hub, row), n);
  const second = await moveHome(hub, "core", "c", { lag: 0 });
  assert.deepEqual(second.since, ["a", n]);
  assert.equal(helm.writer("core", { ...hub.ledger.vector(), a: n - 1 }), undefined);
  assert.equal(helm.writer("core"), "b");
  await assert.rejects(finishMove(hub, second), /writer/);
  assert.equal(helm.writer("core"), "b");
});
