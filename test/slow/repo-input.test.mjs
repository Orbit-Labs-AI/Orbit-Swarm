// Checks two authorized stores, large-file contents and resumed staged work with real Git.
import { kernel, person, root } from "../kernel.mjs";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addTask } from "../../modules/task.mjs";
import { openZone } from "../../modules/zone.mjs";
import { storeOf } from "../../modules/repo/workplace.mjs";
import { add, fixture, git } from "../repo-fixture.mjs";
import { borrow } from "../../modules/repo/store.mjs";

function project(t) {
  const h = kernel(t), zone = "core";
  openZone(h, zone);
  function checkout() {
    const user = mkdtempSync(join(root, "project-"));
    git(user, "init", "-qb", "main");
    add(user, "first", "base");
    return user;
  }
  const register = (path, options = {}) => h.do("repo.set", { words: [zone], options: { path, ...options } });
  return { h, zone, repo: h.modules.repo, checkout, register };
}

test("S117 verification needs both opt-ins; hydrate only a hash-checked LFS object and the exact registered gitlink", async t => {
  const { h, zone, repo, checkout, register } = project(t), lib = checkout(), user = checkout();
  const pinned = add(lib, "api", "pinned");
  add(lib, "api", "newer");
  await register(lib, { name: "lib", remote: "org/lib" });
  const bytes = Buffer.from("large contents"), sum = hash("sha256", bytes);
  const dir = join(user, ".git/lfs/objects", sum.slice(0, 2), sum.slice(2, 4));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, sum), bytes);
  add(user, "large", "version https://git-lfs.github.com/spec/v1\noid sha256:" + sum + "\nsize " + bytes.length + "\n");
  git(user, "update-index", "--add", "--cacheinfo", "160000", pinned, "lib");
  const commit = add(user, ".gitmodules", '[submodule "lib"]\n path = lib\n url = https://github.com/org/lib.git\n');
  await register(user);
  const run = extra => repo.place(h, { role: "run", zone, commit, ...extra });
  await assert.rejects(run({ lfs: true, submodules: true }), /not permitted/);
  await register(user, { lfs: true, submodules: true });
  const ordinary = await run();
  assert.match(readFileSync(join(ordinary.cwd, "large"), "utf8"), /oid sha256/);
  assert(!existsSync(join(ordinary.cwd, "lib/api")));
  await ordinary.drop();
  const hydrated = await run({ lfs: true, submodules: true });
  assert.equal(readFileSync(join(hydrated.cwd, "large"), "utf8"), bytes.toString());
  assert.equal(readFileSync(join(hydrated.cwd, "lib/api"), "utf8"), "pinned");
  assert(!existsSync(join(hydrated.cwd, "lib/.git")));
  await hydrated.drop();
  writeFileSync(join(dir, sum), "wrong contents");
  await assert.rejects(run({ lfs: true }), /LFS object/);
  assert.equal(h.tables.place.count("state='active' OR state='creating'"), 0);
  const unsafe = add(user, ".gitmodules", '[submodule "lib"]\n path = lib\n url = file:///outside\n branch = main\n');
  git(storeOf(h, h.tables.repo.get("core/default")).dir, "fetch", "-q", user, unsafe);
  await assert.rejects(run({ commit: unsafe, submodules: true }), /submodule/);
});

test("S117 sparse verification excludes out-of-cone LFS objects and unregistered submodules", async t => {
  const { h, zone, repo, checkout, register } = project(t), user = checkout();
  const hashValue = hash("sha256", "outside");
  mkdirSync(join(user, "keep"));
  mkdirSync(join(user, "skip"));
  const pinned = add(user, "keep/index", "inside");
  add(user, "skip/large", "version https://git-lfs.github.com/spec/v1\noid sha256:" + hashValue + "\nsize 7\n");
  git(user, "update-index", "--add", "--cacheinfo", "160000", pinned, "skip/lib");
  const commit = add(user, ".gitmodules", '[submodule "lib"]\n path = skip/lib\n url = https://github.com/org/lib.git\n');
  await register(user, { lfs: true, submodules: true, subpath: "keep" });
  const view = await repo.place(h, { zone, role: "run", commit, lfs: true, submodules: true });
  assert.equal(readFileSync(join(view.cwd, "keep/index"), "utf8"), "inside");
  assert(!existsSync(join(view.cwd, "skip/large")));
  assert(!existsSync(join(view.cwd, "skip/lib/first")));
  await view.drop();
});

test("S116 a resumed sparse index keeps skipped files out of the next commit", async t => {
  const { store, user, bare, base } = await fixture(t, dir => {
    mkdirSync(join(dir, "docs"));
    mkdirSync(join(dir, "src"));
    add(dir, "docs/keep.txt", "outside");
    add(dir, "src/first.txt", "base");
    add(dir, "src/removed.txt", "to remove");
  });
  add(user, "src/first.txt", "staged");
  writeFileSync(join(user, "src/first.txt"), "working");
  writeFileSync(join(user, "src/new.txt"), "untracked");
  git(user, "rm", "-q", "src/removed.txt");
  git(user, "add", "-A");
  git(user, "commit", "-qm", "working snapshot");
  const commit = git(user, "rev-parse", "HEAD");
  git(bare, "fetch", "-q", user, commit);
  const view = await borrow(store, { id: "resumed", branch: "topic", commit, sparse: ["src"], snapshot: { base, resumeIndex: true } });
  const { cwd } = view;
  assert.equal(git(cwd, "rev-parse", "HEAD"), base);
  assert.equal(git(cwd, "show", ":src/first.txt"), "staged");
  assert.equal(git(cwd, "ls-files", "-t", "docs/keep.txt"), "S docs/keep.txt");
  assert.equal(existsSync(join(cwd, "docs/keep.txt")), false);
  assert.equal(git(cwd, "status", "--porcelain"), "MM src/first.txt\n D src/removed.txt\n?? src/new.txt");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", "continue working");
  assert.equal(git(cwd, "show", "HEAD:docs/keep.txt"), "outside");
  assert.equal(git(cwd, "rev-parse", "HEAD^{tree}"), git(user, "rev-parse", "HEAD^{tree}"));
  await view.drop();
});

test("S116 a remote worker recovers staged, unstaged and new files from the acknowledged bundle with a pinned trunk", async t => {
  const { h, zone, repo, checkout, register } = project(t), user = checkout();
  await register(user);
  const by = person(h, "writer"), config = h.tables.repo.get("core/default");
  const task = addTask(h, { title: "Change", zone, branch: "topic", state: "ready" }, "user");
  h.modules.task.give(h, { task: task.id, what: "work" }, { session: by.name });
  const start = () => repo.place(h, { zone, task: task.id, session: by.name, role: "work" });
  const original = await start(), head = add(original.cwd, "saved", "committed");
  writeFileSync(join(original.cwd, "first"), "staged");
  git(original.cwd, "add", "first");
  writeFileSync(join(original.cwd, "first"), "working");
  writeFileSync(join(original.cwd, "new"), "untracked");
  const saved = await h.modules.task.save(h, task.id, by.name);
  assert(saved.delivered, saved.why);
  await original.drop();
  const receiver = checkout();
  git(receiver, "fetch", "-q", user, config.trunk_tip);
  git(receiver, "reset", "--hard", config.trunk_tip);
  const { openStore } = await import("../../modules/repo/store.mjs");
  const local = await openStore(root, receiver, "main");
  assert.notEqual(local.id, config.store_id);
  h.tables.repo.set(config.id, { store_id: local.id });
  const resumed = await start();
  assert.equal(git(resumed.cwd, "rev-parse", "HEAD"), head);
  assert.equal(git(resumed.cwd, "show", "HEAD:first"), "base");
  assert.equal(git(resumed.cwd, "show", ":first"), "staged");
  assert.equal(readFileSync(join(resumed.cwd, "first"), "utf8"), "working");
  assert.equal(git(resumed.cwd, "status", "--porcelain"), "MM first\n?? new");
  assert.equal(git(resumed.cwd, "rev-parse", "refs/swarm/trunk"), config.trunk_tip);
  assert.equal(git(original.cwd, "show", ":first"), "staged");
  assert.equal(git(original.cwd, "status", "--porcelain"), "MM first\n?? new");
  await resumed.drop();
});
