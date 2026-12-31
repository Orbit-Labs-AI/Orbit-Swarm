// A live keeper assigns work, opens the agent door, verifies the exact commit and lands it in a real Git store.
import "../home.mjs";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { playground } from "../../surface/harbour.mjs";
import { connect } from "../../surface/client.mjs";
import { trackBoard } from "../cleanup.mjs";

async function project(t) {
  const board = await playground();
  trackBoard(board, t);
  const { swarm, git, repo, client } = board;
  const author = ["-c", "user.name=Builder", "-c", "user.email=builder@example.invalid"];
  async function commit(cwd, file, text) {
    await writeFile(join(cwd, file), text);
    await git("-C", cwd, "add", file);
    await git("-C", cwd, ...author, "commit", "-qm", file);
  }
  await mkdir(repo);
  await git("init", "-q", "-b", "main");
  await commit(repo, "base", "original");
  await swarm("harness", "set", "play", "--use", "yes");
  await swarm("harness", "try", "play", "--model", "play", "--spend");
  await swarm("zone", "open", "core", "Core");
  await swarm("repo", "set", "core", "--path", repo, "--base", "main", "--merge", "merge");
  let since = (await client.read("boot")).seq;
  async function event(kind, ref) {
    for await (const e of client.follow({ since }, { signal: AbortSignal.timeout(12000) })) {
      since = e.seq;
      if (e.kind === kind && (!ref || e.ref === ref)) return e;
      if (kind === "task.saved" && e.kind === "session.gone") assert.fail("closed without saving");
      if (["task.held", "session.failed", "repo.failed", "hub.fault"].includes(e.kind))
        assert.fail(e.kind + " " + e.ref + " " + e.text);
    }
    assert.fail("Waiting for " + kind + " " + ref);
  }
  const add = (title, line) => client.do("task.add", { title, zone: "core", done: ["ok: `true`"], line });
  async function worker(id) {
    await event("task.doing", "task/" + id);
    const { owner, branch } = await client.read("task", { id });
    await event("session.idle", "session/" + owner);
    const { cwd } = await client.read("session", { id: owner });
    const agent = await connect({ door: join(board.agents, owner, ".door/socket") });
    t.after(() => agent.close());
    return { agent, owner, branch, cwd, hand: id => agent.do("task.hand", { id, note: "Please review" }) };
  }
  const [config] = await client.read("repos", { zone: "core" });
  const store = join(board.root, "state/repos", config.store_id + ".git");
  const landed = file => git("-C", store, "show", "refs/heads/swarm/main:" + file);
  return { ...board, add, commit, event, worker, landed, store };
}

test("H2 automatic reassignment after a merge revert lands the restored work and the correction", { timeout: 50000 }, async t => {
  const { client, git, add, event, worker, commit, landed } = await project(t);
  const { id } = await add("Restore after review", ["merge: merge"]);
  const first = await worker(id);
  await commit(first.cwd, "feature", "first version");
  await first.hand(id);
  await event("task.done", "task/" + id);
  await client.do("agent.close", { names: [first.owner] });
  await client.do("repo.revert", { id, why: "Needs correction" });
  const second = await worker(id);
  assert.equal(second.branch, first.branch + "-r2");
  assert.equal(await git("-C", second.cwd, "show", "HEAD:feature"), "first version");
  await commit(second.cwd, "fix", "correction");
  await second.hand(id);
  await event("task.done", "task/" + id);
  assert.equal(await landed("feature"), "first version");
  assert.equal(await landed("fix"), "correction");
});

test("H3 one author hands in both members from the same pack branch and they land together", { timeout: 45000 }, async t => {
  const { swarm, client, add, event, worker, commit, landed } = await project(t);
  await swarm("harness", "set", "play", "--use", "no");
  const one = await add("First", ["pack: atom"]), two = await add("Second", ["pack: atom"]);
  await swarm("harness", "set", "play", "--use", "yes");
  const work = await worker(one.id);
  assert.equal((await client.read("task", { id: two.id })).owner, work.owner);
  await commit(work.cwd, "one", "A");
  await work.hand(one.id);
  await commit(work.cwd, "two", "B");
  await work.hand(two.id);
  await event("task.done", "task/" + two.id);
  assert.equal((await client.read("task", { id: one.id })).state, "done");
  assert.equal(await landed("one"), "A");
  assert.equal(await landed("two"), "B");
});

test("H3 a pack expanded during work starts the next assignment at the handed head", { timeout: 45000 }, async t => {
  const { client, add, event, worker, commit, landed } = await project(t);
  const one = await add("First", ["pack: pair"]), first = await worker(one.id);
  const two = await add("Second", ["pack: pair"]);
  await commit(first.cwd, "first", "initial");
  await first.hand(one.id);
  const second = await worker(two.id);
  await commit(second.cwd, "second", "next");
  await second.hand(two.id);
  await event("task.done", "task/" + two.id);
  assert.equal((await client.read("task", { id: one.id })).state, "done");
  assert.equal(await landed("first"), "initial");
  assert.equal(await landed("second"), "next");
});

test("S116 closing an author saves staged, unstaged and new files, or reports the incomplete snapshot", { timeout: 45000 }, async t => {
  const { client, add, worker, event, git, store } = await project(t);
  for (const ignored of [false, true]) {
    const { id } = await add(ignored ? "Incomplete copy" : "Preserve work");
    const { cwd, owner } = await worker(id);
    await writeFile(join(cwd, "base"), "staged");
    await git("-C", cwd, "add", "base");
    await writeFile(join(cwd, "base"), "working");
    await writeFile(join(cwd, "extra"), "untracked");
    if (ignored) {
      await writeFile(join(cwd, ".gitignore"), "ignored.tmp\n");
      await writeFile(join(cwd, "ignored.tmp"), "local");
    }
    await client.do("agent.close", { names: [owner] });
    const saved = await event("task.saved", "task/" + id);
    if (ignored) {
      assert.doesNotMatch(saved.text, /was saved/);
      assert.match(saved.text, /incomplete|not saved/);
    } else {
      const ref = await git("-C", store, "for-each-ref", "--format=%(refname)", "refs/swarm/save/" + id);
      assert.ok(ref.startsWith("refs/swarm/save/"));
      assert.equal(await git("-C", store, "show", ref + "^:base"), "staged");
      assert.equal(await git("-C", store, "show", ref + ":base"), "working");
      assert.equal(await git("-C", store, "show", ref + ":extra"), "untracked");
      await client.do("task.drop", { id, why: "Checked the saved copy" });
    }
  }
});

test("S117 an approved workflow edit survives intake and the generated landing commit", { timeout: 38000 }, async t => {
  const { client, add, worker, event, commit, landed, agents } = await project(t);
  const { id } = await add("Review the workflow");
  const work = await worker(id);
  await mkdir(join(work.cwd, ".github/workflows"), { recursive: true });
  const file = ".github/workflows/ci.yml", text = "name: CI\non: [push]\njobs: {}";
  await commit(work.cwd, file, text);
  await assert.rejects(work.hand(id), /approval/);
  const [review] = await client.read("guard.cases", { state: "held" });
  assert.equal(review.class, "far");
  const pass = row => client.do("guard.pass", { id: row.id, review: row.review, why: "Approved this workflow only" });
  await pass(review);
  const revised = text + "\n# Changed";
  await commit(work.cwd, file, revised);
  await assert.rejects(work.hand(id), /approval/);
  const [next] = await client.read("guard.cases", { state: "held" });
  assert.notEqual(next.id, review.id);
  await pass(next);
  await work.hand(id);
  async function reviewChecks() {
    const proof = (await event("proof.needed")).ref.slice(6);
    const { ref } = await event("session.opened");
    await event("session.idle", ref);
    using reader = await connect({ door: join(agents, ref.slice(8), ".door/socket") });
    await reader.do("check.judge", { what: "P" + proof, name: "tests_changed", result: "pass",
      text: "Inspected the workflow triggers", saw: [file + ":1"] });
  }
  await reviewChecks();
  await reviewChecks();
  await event("task.done", "task/" + id);
  assert.equal(await landed(file), revised);
});

test("H3 a conflict reopens every member of the shared branch and both can submit the resolution", { timeout: 50000 }, async t => {
  const { swarm, client, git, repo, store, add, event, worker, commit, landed } = await project(t);
  await swarm("harness", "set", "play", "--use", "no");
  const one = await add("First", ["pack: atomic"]), two = await add("Second", ["pack: atomic"]);
  await swarm("harness", "set", "play", "--use", "yes");
  const work = await worker(one.id);
  await swarm("repo", "hold", "core", "Review trunk");
  await commit(work.cwd, "one", "first");
  await work.hand(one.id);
  await event("task.landing", "task/" + one.id);
  await commit(work.cwd, "two", "proposed");
  await work.hand(two.id);
  await event("task.landing", "task/" + two.id);
  await commit(repo, "two", "human");
  await swarm("repo", "free", "core");
  await event("repo.conflict");
  for (const { id } of [one, two]) {
    const row = await client.read("task", { id });
    assert.deepEqual([row.state, row.round, row.owner], ["doing", 2, work.owner]);
  }
  await git("-C", work.cwd, "fetch", store, "refs/heads/swarm/main");
  await assert.rejects(git("-C", work.cwd, "-c", "user.name=Builder", "-c", "user.email=builder@example.invalid",
    "merge", "--no-commit", "FETCH_HEAD"), { code: 1 });
  await commit(work.cwd, "two", "resolved");
  await work.hand(one.id);
  await work.hand(two.id);
  await event("task.done", "task/" + two.id);
  assert.equal(await landed("one"), "first");
  assert.equal(await landed("two"), "resolved");
});
