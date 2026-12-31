import "./home.mjs";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { test } from "node:test";
import { add, fixture, git } from "./repo-fixture.mjs";
import { choose, decide } from "../modules/repo/queue.mjs";
import { assemble, intent, move, undo } from "../modules/repo/land.mjs";

function replay(n, fails) {
  const answers = {};
  for (let step = 0; step < 20; step++) {
    const next = decide(n, answers);
    if (next.action !== "check") return { ...next, answers };
    answers[next.key] = fails(next.indices, next.key)
      ? { result: "unmet", failed: ["unit"], causes: { unit: "real" } } : { result: "met" };
  }
  assert.fail("probe sequence did not converge");
}

test("H3 a whole pack waits for every member and its dependencies, without blocking other zones", () => {
  const q = Array.from({ length: 12 }, (_, i) => ({ task: i, zone: "z", trunk: "main", repo: "z/default", before: true, priority: i, at: i }));
  const target = { zone: "z", trunk: "main", repo: "z/default" };
  assert.equal(choose(q, target).groups.length, 8);
  q[0].pack = q[1].pack = "pair";
  q[1].before = false;
  q[2].needs = [0];
  q[3].zone = "private";
  assert.deepEqual(choose(q, target).groups.map(g => g[0].task), [4,5,6,7,8,9,10,11]);
  assert.equal(choose(q, { ...target, batch: 1 }).held[0].why, "oversize");
  q[0].packSize = q[1].packSize = 2;
  q[1].before = true;
  q[1].needs = [0];
  assert.deepEqual(choose(q.slice(0, 1), target).groups, []);
  assert.deepEqual(choose(q.slice(0, 2), target).groups.map(group => group.map(i => i.task)), [[0, 1]]);
});

test("H3 eight clean tasks run once; pair needs two green solos; no blame for baseline, uncertainty or a necessary triple", () => {
  const result = replay(8, () => false);
  assert.equal(result.action, "move");
  assert.deepEqual(Object.keys(result.answers), ["full"]);
  const pair = replay(8, indices => indices.includes(2) && indices.includes(6));
  assert.equal(pair.action, "split");
  assert.equal(pair.culprit, 6);
  assert.equal(pair.partner, 2);
  assert.equal(replay(8, a => [2,4,6].every(x => a.includes(x))).action, "hold");
  assert.equal(replay(8, () => true).action, "baseline");
  assert.equal(decide(2, { full: { result: "undecided" } }).action, "hold");
  assert.equal(replay(8, a => a.includes(6) || a.includes(0) && !a.includes(1)).culprit, 6);
  let seed = 1234;
  for (let i = 0; i < 300; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const bad = Array.from({ length: 8 }, (_, j) => seed & (1 << j)).findIndex(Boolean);
    const r = replay(8, a => a.some(j => seed & (1 << j)));
    assert.equal(r.culprit ?? -1, bad);
  }
});

const item = (head, base_sha, mode) => ({ task: "T12", title: "Add work", proof_digest: "sha256:" + "1".repeat(64),
  person: { name: "Tester", email: "test@invalid" }, head, base_sha, merge_mode: mode, epoch: [1, 1], round: 1 });

function memory() {
  const objects = new Map();
  return { valid: () => true, put(bytes) { const id = hash("sha256", bytes); objects.set(id, bytes); return id; },
    get: id => objects.get(id), persist(row) { this.row = row; },
    finish(row) { ++this.finished; this.row = row; }, finished: 0 };
}

for (const mode of ["merge", "squash", "rebase"]) {
  test("P6 " + mode + " resumes before and after CAS, never over an advanced tip", async t => {
    const { store, bare, user, base } = await fixture(t);
    add(user, "a", "first", "First\n\nImportant rationale body\n\nSwarm-Proof: fake");
    const head = add(user, "b", "second");
    git(bare, "fetch", "-q", user, head);
    const built = await assemble(store, base, [[{ ...item(head, base, mode), author_mode: "person",
      person: { name: "Author", email: "author@invalid" } }]]);
    if (mode === "rebase") {
      const body = git(bare, "show", "-s", "--format=%B", built.made + "^1");
      assert.match(body, /Important rationale body/);
      assert.doesNotMatch(body, /Swarm-Proof/);
      assert.equal(git(bare, "show", "-s", "--format=%an", built.made), "Author");
    }
    const io = memory();
    const row = await intent(store, { ...built, tip: base, id: 2, proof: 7 }, io);
    const { made } = row;
    assert.equal(io.row.state, "moving");
    assert.equal(git(bare, "rev-parse", store.ref), base);
    assert.equal(git(bare, "rev-list", "--count", "--first-parent", base + ".." + made), mode === "rebase" ? "2" : "1");
    assert.equal(git(bare, "show", made + ":b"), "second");
    const blocked = await move(store, row, { ...io, valid: () => false });
    assert.equal(blocked.state, "superseded");
    assert.equal(git(bare, "rev-parse", store.ref), base);
    await assert.rejects(move(store, row, { ...io, finish() { throw new Error("power loss"); } }), /power loss/);
    assert.equal(git(bare, "rev-parse", store.ref), made);
    assert.equal((await move(store, row, io)).state, "landed");
    assert.equal(io.finished, 1);
    assert.equal(await move(store, io.row, io), io.row);
    assert.equal(io.finished, 1);
    const inverse = await undo(store, made, [{ landed_base: base, landed_commit: made }]);
    assert.equal(git(bare, "rev-parse", inverse.commit + "^{tree}"), git(bare, "rev-parse", base + "^{tree}"));
    const restore = await undo(store, inverse.commit, [{ landed_base: made, landed_commit: inverse.commit }]);
    assert.equal(git(bare, "show", restore.commit + ":a"), "first");
  });
}

test("H3 a conflicting member discards its whole pack and keeps dependents waiting", async t => {
  const { store, bare, user, base } = await fixture(t);
  const first = add(user, "original", "one");
  git(bare, "fetch", "-q", user, first);
  git(user, "reset", "--hard", base);
  const second = add(user, "original", "two");
  git(bare, "fetch", "-q", user, second);
  const groups = [[item(first, base, "merge"), { ...item(second, base, "merge"), task: "T13" }],
    [{ ...item(first, base, "merge"), task: "T14", needs: ["T12"] }]];
  const built = await assemble(store, base, groups);
  assert.equal(built.made, base);
  assert.equal(built.groups.length, 0);
  assert.deepEqual(built.blocked[0].files, ["original"]);
  assert.equal(built.blocked[1].why, "dependency");
});

test("P6 remote competition, ambiguous pushes and inadequate branch protection cannot produce local success", async t => {
  const { store, bare, user, base } = await fixture(t);
  const head = add(user, "a", "new");
  git(bare, "fetch", "-q", user, head);
  const built = await assemble(store, base, [[item(head, base, "squash")]]);
  const io = memory();
  const row = await intent(store, { ...built, tip: base, id: 1, proof: 7, remote: "org/project" }, io);
  assert.equal(row.state, "pushing");
  io.remote = async () => ({ tip: base, status: "unknown" });
  assert.equal((await move(store, row, io)).state, "pushing");
  io.remote = async () => ({ tip: base, status: "absent" });
  assert.equal((await move(store, { ...row, protected: true }, io)).state, "held");
  io.remote = async () => ({ tip: head, status: "refused" });
  assert.equal((await move(store, row, io)).state, "superseded");
  assert.equal(git(bare, "rev-parse", store.ref), base);
  assert.equal(io.finished, 0);
});

test("P6 S117 each author is accountable for its own history, not files absent from its sibling branch", async t => {
  const { store, bare, user, base } = await fixture(t);
  const first = add(user, "scale", "metric");
  git(bare, "fetch", "-q", user, first);
  git(user, "checkout", "-qb", "labels", base);
  const other = add(user, "markers", "piers");
  git(bare, "fetch", "-q", user, other);
  const build = head => assemble(store, base, [
    [{ ...item(first, base, "merge"), areas: ["scale"] }],
    [{ ...item(head, base, "merge"), task: "T13", areas: ["markers"] }]
  ]);
  const pair = await build(other);
  assert.deepEqual(pair.blocked, []);
  assert.equal(git(bare, "show", pair.made + ":scale"), "metric");
  assert.equal(git(bare, "show", pair.made + ":markers"), "piers");

  add(user, "unexpected", "temporary");
  git(user, "rm", "-q", "unexpected");
  git(user, "commit", "-qm", "Remove an out-of-scope file");
  const amended = git(user, "rev-parse", "HEAD");
  git(bare, "fetch", "-q", user, amended);
  const pending = await build(amended);
  assert.equal(pending.groups.length, 1);
  assert.match(pending.blocked[0].detail, /approval.*unexpected/);
});

test("P6 rebase and undo succeed through the Git <2.40 fallback when merge-tree --merge-base is unavailable", async t => {
  const { store, bare, user, base } = await fixture(t);
  const legacy = { ...store, replay: false };
  const first = add(user, "a", "one\n");
  const second = add(user, "b", "two\n");
  git(bare, "fetch", "-q", user, second);
  const built = await assemble(legacy, base, [[item(second, base, "rebase")]]);
  assert.deepEqual(built.blocked, []);
  assert.equal(git(bare, "rev-list", "--count", "--first-parent", base + ".." + built.made), "2");
  assert.equal(git(bare, "show", built.made + ":a"), "one");
  assert.equal(git(bare, "show", built.made + ":b"), "two");

  const reverted = await undo(legacy, built.made, [{ landed_base: base, landed_commit: built.made }]);
  assert.equal(git(bare, "rev-parse", reverted.commit + "^{tree}"), git(bare, "rev-parse", base + "^{tree}"));
  const restored = await undo(legacy, reverted.commit, [{ landed_base: built.made, landed_commit: reverted.commit }]);
  assert.equal(git(bare, "show", restored.commit + ":a"), "one");
  assert.equal(git(bare, "show", restored.commit + ":b"), "two");

  // Conflicting revert reports the conflicting file without throwing.
  const later = add(user, "a", "overwritten\n");
  git(bare, "fetch", "-q", user, later);
  const clash = await undo(legacy, later, [{ landed_base: base, landed_commit: first }]);
  assert.deepEqual(clash, { conflict: ["a"] });
});
