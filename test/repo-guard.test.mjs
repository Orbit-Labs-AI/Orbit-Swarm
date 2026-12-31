import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { add, fixture, git } from "./repo-fixture.mjs";
import { health, refresh, splitChecks } from "../modules/repo/guard.mjs";
import { choose } from "../modules/repo/queue.mjs";

test("G2.4 a repeated source refresh detects a rewrite and names displaced work", async t => {
  const { user, store, base } = await fixture(t);
  add(user, "other", "v1");
  const first = await refresh(store, user, []);
  git(user, "reset", "--hard", base);
  add(user, "other", "v2");
  const next = await refresh(store, user, [{ task: "T1", landed_commit: first.tip }]);
  assert.deepEqual([next.forward, next.displaced], [false, ["T1"]]);
});

test("S115 two independent failures freeze all but repairs and raise one priority-zero task and one delayed human notice", () => {
  const at = 123, first = { trunk_tip: "A", trunk_state: "green" };
  const failed = { kind: "unmet", tip: "A", proof: 1, check: "lint" };
  const once = health(first, failed, at);
  assert.equal(once.repo.trunk_state, "green");
  assert.deepEqual(health(once.repo, failed, at).effects, []);
  assert.equal(health(once.repo, { ...failed, tip: "B", proof: 2 }, at).repo.trunk_state, "green");
  const second = health(once.repo, { ...failed, proof: 2 }, at);
  assert.equal(second.repo.trunk_state, "red");
  assert.equal(second.effects.find(e => e.kind === "fix").priority, 0);
  assert.equal(second.effects.filter(e => e.kind === "coordinator").length, 1);
  assert.deepEqual(health(second.repo, { ...failed, proof: 3 }, at).effects, []);
  const next = choose([{ task: "T1", before: true }, { task: "T2", before: true, repair: true }], second.repo);
  assert.deepEqual(next.groups.flat().map(r => r.task), ["T2"]);
  assert.deepEqual(health(second.repo, { kind: "due" }, at + 1_799_999).effects, []);
  const due = health(second.repo, { kind: "due" }, at + 1_800_000);
  assert.equal(due.effects[0].kind, "human");
  assert.deepEqual(health(due.repo, { kind: "due" }, at + 1_800_001).effects, []);
  assert.equal(health(due.repo, { kind: "met", tip: "A", check: "lint", proof: 5 }, at).repo.trunk_state, "green");
});

test("S115 no rewrite bypass, no clearing another check or held state and no mandatory test behind landing", () => {
  const start = { trunk_tip: "A", trunk_state: "green" };
  const red = health(start, { kind: "advance", tip: "B", forward: false, displaced: ["T4"] }, 0);
  assert.equal(red.repo.trunk_state, "diverged");
  assert.deepEqual(red.effects[0].displaced, ["T4"]);
  assert.equal(health(red.repo, { kind: "met", tip: "B", check: 1, proof: 2 }, 1).repo.trunk_state, "diverged");
  const sample = { digest: "v1", envd: "cpu", commit: "A" };
  const once = health(start, { tip: "A", kind: "unmet", proof: 1, check: 1, sample }, 1);
  const other = health({ ...once.repo, trunk_tip: "B" }, { tip: "B", kind: "unmet", proof: 2, check: 1, sample: { ...sample, commit: "B" } }, 2);
  assert.equal(other.repo.trunk_state, "green");
  const checks = [{ id: 1, mandatory: true, turn: "behind", minutes: 60 }, { id: 2, turn: "behind", minutes: 40 },
    { id: 3, turn: "land", minutes: 90 }];
  assert.deepEqual(splitChecks(checks, 10).land.map(c => c.id), [1,3]);
  assert.deepEqual(splitChecks(checks, 10).behind.map(c => c.id), [2]);
});
