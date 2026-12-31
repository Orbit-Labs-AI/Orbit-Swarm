import { kernel, person, root, speaker } from "./kernel.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addTask, task } from "../modules/task.mjs";
import { add, git } from "./repo-fixture.mjs";

async function workspace(t) {
  const hub = kernel(t), source = mkdtempSync(join(root, "task-work-"));
  const agent = speaker(hub, person(hub, "writer"));
  const { id } = addTask(hub, { title: "Read", zone: "core", branch: "topic" }, "user");
  git(source, "init", "-qb", "main");
  add(source, "one", "base");
  await hub.do("repo.set", { words: ["core"], options: { path: source, base: "main" } });
  hub.modules.repo.start(hub);
  task.give(hub, { what: "work", task: id }, { session: agent.name });
  const place = await hub.modules.repo.place(hub, { task: id, zone: "core", session: agent.name, role: "work" });
  const caller = { ...agent, cwd: place.cwd };
  return { hub, id, place, caller, row: () => hub.tables.task.get(id) };
}

test("S11 verified handover preserves worktree and index; a late assignment cannot overwrite it", async t => {
  const { hub, id, place, caller, row } = await workspace(t);
  writeFileSync(join(place.cwd, "one"), "partial");
  git(place.cwd, "add", "one");
  writeFileSync(join(place.cwd, "one"), "further");
  const before = git(place.cwd, "status", "--porcelain");
  const saved = await task.save(hub, id, caller.name);
  assert.equal(saved.delivered, true);
  assert.equal(row().saved, saved.bundle);
  assert.equal(task.handover(hub, id).commit, saved.commit);
  assert.equal(git(place.cwd, "status", "--porcelain"), before);
  assert.equal(readFileSync(join(place.cwd, "one"), "utf8"), "further");
  const old = row().saved;
  hub.tables.task.set(id, { owner: "other" });
  await assert.rejects(task.save(hub, id, caller.name), /assignment|owner/);
  assert.equal(row().saved, old);
  await place.drop();
});

test("S11 interrupted transfers leave the local snapshot intact and are not presented as delivered", async t => {
  const { hub, id, place, caller, row } = await workspace(t);
  writeFileSync(join(place.cwd, "one"), "partial");
  const repo = hub.modules.repo;
  hub.modules.repo = { ...repo, receive: async () => { throw Error("line is down"); } };
  const answer = await task.save(hub, id, caller.name);
  assert.equal(answer.delivered, false);
  assert.equal(row().saved, null);
  assert.equal(task.handover(hub, id), undefined);
  assert.ok(git(place.cwd, "for-each-ref", "--format=%(refname)", "refs/swarm/save/").includes(id));
  await place.drop();
});

test("H2 hand-in checks the assigned checkout before the home accepts a verified subject", async t => {
  const { hub, id, place, caller, row } = await workspace(t);
  const hand = commit => hub.do("task.hand", { words: [id], options: commit ? { commit } : {}, cwd: place.cwd }, caller);
  writeFileSync(join(place.cwd, "one"), "uncommitted");
  await assert.rejects(hand(), /uncommitted/);
  assert.equal(row().state, "doing");
  const commit = add(place.cwd, "one", "committed");
  await assert.rejects(hand("not-a-commit"), { status: 400 });
  await assert.rejects(hand(commit.slice(0, 6)), { status: 400 });
  await hand(commit.slice(0, 7));
  assert.equal(row().spec.commit, commit);
  assert.ok(row().bundle);
  assert.equal(row().spec.subject.kind, "tree");
  assert.equal(row().state, "verify");
  await place.drop();
});

test("S5-06 zero-diff hand-in (no commits, empty commit, or self-cancelling diff) is refused with guidance without pinning the round ref", async t => {
  const { hub, id, place, caller, row } = await workspace(t);
  const ref = "T" + row().number;
  const hand = () => hub.do("task.hand", { words: [id], cwd: place.cwd }, caller);

  // 1. Zero commits on branch -> refused with actionable guidance
  await assert.rejects(hand(), err =>
    err.code === "state" &&
    err.message.includes(`${ref} has no committed changes to hand in`) &&
    err.message.includes(`swarm task hand ${ref}`) &&
    /tell your lead/i.test(err.message)
  );
  assert.equal(row().state, "doing");

  // Snapshots and preview runs with zero commits still work
  const snap = await task.save(hub, id, caller.name);
  assert.equal(snap.delivered, true);
  const previewHand = await hub.modules.repo.handNear(hub, { task: id, preview: true }, caller);
  const previewRes = await hub.modules.repo.receive(hub, { zone: row().zone, ...previewHand }, caller, { preview: true });
  assert.ok(previewRes.commit);

  // 2. Empty commit (--allow-empty) -> refused without pinning refs/swarm/hand
  git(place.cwd, "commit", "--allow-empty", "-m", "Empty commit");
  await assert.rejects(hand(), /no committed changes to hand in/);
  assert.equal(row().state, "doing");

  // 3. Self-cancelling edit + revert commits -> refused
  const orig = readFileSync(join(place.cwd, "one"), "utf8");
  add(place.cwd, "one", "temporary");
  add(place.cwd, "one", orig);
  await assert.rejects(hand(), /no committed changes to hand in/);
  assert.equal(row().state, "doing");

  // Chinese error localization
  const { zhError } = await import("../surface/zh.mjs");
  const zhMsg = zhError({ say: `${ref} has no committed changes to hand in. Commit your changes in the assigned checkout and run swarm task hand ${ref} again, or if no repository change is needed, tell your lead (or mark the point already / drop the task).` });
  assert.match(zhMsg, /没有可提交的代码改动.*swarm task hand/);

  // 4. Real committed change in the SAME round/epoch now succeeds cleanly
  const realCommit = add(place.cwd, "two", "real badge code\n");
  await hand();
  assert.equal(row().state, "verify");
  assert.equal(row().spec.commit, realCommit);
  await place.drop();
});
