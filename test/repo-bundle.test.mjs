import "./home.mjs";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { add, fixture, git } from "./repo-fixture.mjs";
import { borrow } from "../modules/repo/store.mjs";
import { mark } from "../modules/repo/forge.mjs";
import { message } from "../modules/repo/provenance.mjs";
import { handNear, intake, rescue, snapshot } from "../modules/repo/bundle.mjs";

async function setup(t) {
  const { store, bare, base } = await fixture(t);
  const { cwd } = await borrow(store, { id: "one", commit: base, branch: "topic" });
  const data = new Map();
  const io = {
    put: bytes => { const digest = hash("sha256", bytes); data.set(digest, bytes); return digest; },
    get: digest => data.get(digest), live: () => true,
  };
  return { store, bare, cwd, args: { cwd, task: "T12", round: 1, epoch: [2, 3], base }, io, data };
}

test("P6 clean hand-in requires one HEAD, intact objects, matching digest and a live assignment", async t => {
  const { store, bare, cwd, args, io, data } = await setup(t);
  assert.equal((await handNear(args, io)).bundle, null);
  writeFileSync(join(cwd, "a"), "untracked");
  await assert.rejects(handNear(args, io), /uncommitted.*a/);
  const head = add(cwd, "a", "committed");
  const hand = await handNear(args, io);
  const payload = data.get(hand.bundle);
  await assert.rejects(intake(store, { ...hand, bundle: "0".repeat(64) }, { ...io, get: () => payload }), /digest/);
  const corrupt = Buffer.from(payload);
  corrupt[corrupt.length - 1] ^= 1;
  await assert.rejects(intake(store, { ...hand, bundle: io.put(corrupt) }, io), /index-pack/);
  const extra = Buffer.concat([Buffer.from("# v2 git bundle\n" + head + " refs/heads/extra\n"), payload.subarray(16)]);
  await assert.rejects(intake(store, { ...hand, bundle: io.put(extra) }, io), /HEAD/);
  const stale = await intake(store, hand, { ...io, live: () => false });
  assert.equal(stale.stale, true);
  assert.equal(git(bare, "for-each-ref", "refs/swarm/hand"), "");
  const first = await intake(store, hand, io);
  assert.deepEqual(first.files, ["a"]);
  assert.equal(first.patch_id.length, 40);
  assert.equal(git(bare, "rev-parse", "refs/swarm/hand/T12/1/2-3"), head);
  assert.equal((await intake(store, hand, io)).commit, first.commit);
});

test("P6 nested book identities survive hand-in, provenance and forge markers without opening arbitrary ref paths", async t => {
  const { store, bare, cwd, args, io } = await setup(t), task = "coastline/zoom";
  const proof_digest = "sha256:" + "a".repeat(64);
  const head = add(cwd, "author", "committed");
  const hand = await handNear({ ...args, task }, io);
  assert.equal((await intake(store, hand, io)).commit, head);
  assert.equal(git(bare, "rev-parse", "refs/swarm/hand/coastline%2Fzoom/1/2-3"), head);
  assert.match(message({ task, proof_digest }), /Swarm-Task: coastline\/zoom/);
  assert.match(mark(task, "ok"), /swarm:begin coastline\/zoom/);
  for (const bad of ["a/../b", "/a", "a//b", "x%2Fy", "a/\nforged", "a/lock.lock", "a/>"]) {
    await assert.rejects(handNear({ ...args, task: bad }, io), /identity/);
    assert.throws(() => message({ task: bad, proof_digest }));
    assert.throws(() => mark(bad, "injection"));
  }
});

test("S32 allowlisted rescue pins both layers locally, excludes other edits and never reuses a rescue ref", async t => {
  const { cwd } = await setup(t);
  writeFileSync(join(cwd, "original"), "staged");
  writeFileSync(join(cwd, "outside"), "excluded");
  git(cwd, "add", "original", "outside");
  writeFileSync(join(cwd, "original"), "working");
  const bytes = readFileSync(join(cwd, ".git/index"));
  const args = { name: "worker", n: 1, cwd, paths: ["original"] };
  const { ref, staged } = await rescue(args);
  assert.equal(git(cwd, "show", ref + ":original"), "working");
  assert.equal(git(cwd, "show", staged + ":original"), "staged");
  assert.equal(git(cwd, "ls-tree", ref, "outside"), "");
  assert.equal(git(cwd, "ls-tree", staged, "outside"), "");
  assert.equal((await rescue(args)).ref, ref);
  writeFileSync(join(cwd, "original"), "changed again");
  await assert.rejects(rescue(args));
  await assert.rejects(rescue({ ...args, n: 2, paths: ["../other"] }));
  assert.deepEqual(readFileSync(join(cwd, ".git/index")), bytes);
});

test("S116 a private snapshot preserves staged, unstaged and new files without changing status or claiming ignored files", async t => {
  const { store, bare, cwd, args, io } = await setup(t);
  writeFileSync(join(cwd, "original"), "staged");
  git(cwd, "add", "original");
  writeFileSync(join(cwd, "original"), "working");
  writeFileSync(join(cwd, "new"), "new file");
  writeFileSync(join(cwd, ".gitignore"), "ignored\n");
  writeFileSync(join(cwd, "ignored"), "local only");
  const status = git(cwd, "status", "--porcelain"), index = readFileSync(join(cwd, ".git/index"));
  const saved = await snapshot({ ...args, round: undefined, sequence: 1 }, io);
  assert.equal(saved.complete, false);
  assert.equal(saved.acknowledged, false);
  assert.deepEqual(readFileSync(join(cwd, ".git/index")), index);
  assert.equal(git(cwd, "status", "--porcelain"), status);
  const received = await intake(store, saved, io);
  assert.equal(received.saved, saved.bundle);
  assert.equal(git(bare, "show", saved.commit + "^:original"), "staged");
  assert.equal(git(bare, "show", saved.commit + ":original"), "working");
  assert.equal(git(bare, "show", saved.commit + ":new"), "new file");
  assert.equal(git(bare, "ls-tree", saved.commit, "ignored"), "");
  await assert.rejects(snapshot({ ...args, sequence: 2 }, { ...io, put: () => { throw new Error("offline"); } }), /offline/);
  assert.equal(git(cwd, "status", "--porcelain"), status);
  assert.match(git(cwd, "rev-parse", "refs/swarm/save/T12/2-3/2"), /^[0-9a-f]{40}$/);
});

test("S2-06 preview hand-in captures uncommitted edits without touching HEAD, index or refs while keeping hand-in clean", async t => {
  const { store, bare, cwd, args, io } = await setup(t);
  const before = git(cwd, "rev-parse", "HEAD");
  writeFileSync(join(cwd, "draft.mjs"), "export const x = 42;\n");
  const status = git(cwd, "status", "--porcelain"), index = readFileSync(join(cwd, ".git/index"));
  await assert.rejects(handNear(args, io), /uncommitted.*draft\.mjs/);
  const preview = await handNear({ ...args, preview: true }, io);
  assert.ok(preview.bundle);
  assert.notEqual(preview.commit, before);
  assert.equal(git(cwd, "rev-parse", "HEAD"), before);
  assert.deepEqual(readFileSync(join(cwd, ".git/index")), index);
  assert.equal(git(cwd, "status", "--porcelain"), status);
  assert.equal(git(cwd, "for-each-ref", "refs/swarm/preview"), "");
  const received = await intake(store, preview, { ...io, preview: true });
  assert.deepEqual(received.files, ["draft.mjs"]);
  assert.equal(git(bare, "show", received.joined_commit + ":draft.mjs"), "export const x = 42;");
  assert.equal(git(bare, "for-each-ref", "refs/swarm/hand"), "");
  writeFileSync(join(cwd, ".env"), "SECRET=1\n");
  await assert.rejects(handNear({ ...args, preview: true }, io), /secret|forbidden|\.env/i);
  assert.equal(git(cwd, "for-each-ref", "refs/swarm/preview"), "");
});
