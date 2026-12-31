import "./home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { probeLinuxWall, wall } from "../modules/env/walls.mjs";
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { add, fixture, git } from "./repo-fixture.mjs";
import * as files from "../modules/repo/store.mjs";
import { commitTree } from "../modules/repo/git.mjs";
import { borrow, change, deliver, input, integrate, only, patched, update } from "../modules/repo/store.mjs";

test("S110 S112 changed lines retain odd path names and count deleted lines, not headers or context", async t => {
  const { user, bare, store, base } = await fixture(t);
  add(user, "original", "old\ntwo\nthree\nfour\n");
  const from = git(user, "rev-parse", "HEAD");
  add(user, "original", "first\ntwo\nthree\nlast\nadded\n");
  add(user, "odd\nname", "diff --git\n@@ -0 +1 @@\n");
  add(user, "empty.test.mjs", "");
  const commit = add(user, "binary", Buffer.of(0, 1));
  git(bare, "fetch", "-q", user, commit);
  assert.deepEqual(await files.changes(store, { base: from, commit }), [
    { path: "binary", removed: 0, added: [], created: true },
    { path: "empty.test.mjs", removed: 0, added: [], created: true },
    { path: "odd\nname", removed: 0, added: [1, 2], created: true },
    { path: "original", removed: 2, added: [1, 4, 5] },
  ]);
  const text = await files.changes(store, { base: from, commit, lines: true });
  assert.deepEqual(text.at(-1), { path: "original", removed: ["old","four"], added: ["first","last","added"] });
  assert.deepEqual(text[2].added, ["diff --git","@@ -0 +1 @@"]);
  assert.deepEqual(await files.changes(store, { base, commit: base }), []);
});

test("P6 two pinned clones have private refs, config, hooks, index and stash", async t => {
  const { root, bare, base, store } = await fixture(t);
  git(bare, "branch", "hidden", base);
  const [a, b] = await Promise.all(["one", "two"].map(id => borrow(store, { id, branch: "topic", commit: base })));
  assert.equal(git(a.cwd, "show-ref"), base + " refs/heads/topic");
  assert.equal(git(bare, "rev-parse", "refs/swarm/base/two"), base);
  git(a.cwd, "config", "user.name", "Private");
  writeFileSync(join(a.cwd, "original"), "change");
  git(a.cwd, "stash");
  assert.equal(git(b.cwd, "stash", "list"), "");
  assert.equal(git(b.cwd, "config", "--get-regexp", "core.bare"), "core.bare false");
  assert(!git(b.cwd, "config", "--list").includes("Private"));
  git(bare, "branch", "-D", "hidden");
  assert.ok(existsSync(join(root, "places", "two")));
  await b.drop();
  assert.equal(existsSync(b.cwd), false);
  assert.equal(git(bare, "for-each-ref", "refs/swarm/base/two"), "");
  assert.equal(git(a.cwd, "rev-parse", "HEAD"), base);
});

test("P6 the author can commit inside the agent wall without access to unrelated store objects", async t => {
  const { store, bare, base } = await fixture(t);
  const privateHead = await patched(store, { commit: base, file: "original", text: "private" });
  const view = await borrow(store, { id: "writer", commit: base, branch: "topic" });
  try {
    const args = ["git", "-c", "user.name=Tester", "-c", "user.email=test@invalid", "commit", "-qm", "work", "--allow-empty"];
    const canWall = process.platform === "darwin" || (process.platform === "linux" && (await probeLinuxWall()).ok);
    const boundary = canWall && await wall({ place: view.cwd, agent: true, net: "none", memory: 1, cores: 1 });
    const [exe, ...rest] = boundary ? boundary.wrap(args) : args;
    const wallEnv = exe === "systemd-run"
      ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
      : {};
    execFileSync(exe, rest, { cwd: view.cwd, timeout: 5000, stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", ...wallEnv } });
    assert.equal(git(view.cwd, "rev-parse", "HEAD^"), base);
    assert.throws(() => git(view.cwd, "cat-file", "-e", privateHead));
    assert.equal(git(bare, "rev-parse", store.ref), base);
  } finally { await view.drop(); }
});

test("H3 limited check sees exactly its inputs, patch and join never move a branch", async t => {
  const { store, bare, base } = await fixture(t, dir => {
    mkdirSync(join(dir, "src"));
    add(dir, "src/a", "unchanged");
    add(dir, "src/b", "left");
  });
  const from = await patched(store, { commit: base, file: "src/b", text: "right\n" });
  const changed = await patched(store, { commit: from, file: "original", text: "original changed" });
  const partial = await only(store, { base, from: changed, paths: ["src/"] });
  const pick = { commit: partial, paths: ["src/a"] };
  assert.equal(git(bare, "show", partial + ":original"), "old");
  assert.equal(git(bare, "show", partial + ":src/b"), "right");
  assert.equal(await input(store, pick), await input(store, { ...pick, commit: base }));
  assert.notEqual(await input(store, { commit: base }), await input(store, { commit: partial }));
  assert.match(await change(store, { base, commit: changed }), /^[0-9a-f]{40}$/);
  const result = await integrate(store, { base, commit: changed });
  assert.deepEqual(result.files.sort(), ["original", "src/b"]);
  assert.equal(git(bare, "rev-parse", store.ref), base);
  const view = await borrow(store, { id: "read", commit: partial, reads: pick.paths });
  assert.equal(view.git, false);
  assert.deepEqual(readdirSync(view.cwd, { recursive: true }).sort(), ["src", "src/a"]);
  assert.equal(view.input, await input(store, pick));
  await assert.rejects(borrow(store, { id: "bad", commit: base, reads: ["../"] }));
  await assert.rejects(borrow(store, { id: "other", commit: base, reads: [":(glob)**"] }));
  await view.drop();
});

test("G1.1 sparse areas accept trailing directory slashes", async t => {
  const { store, base } = await fixture(t, dir => {
    mkdirSync(join(dir, "src/search"), { recursive: true });
    add(dir, "src/search/a", "yes");
  });
  const view = await borrow(store, { id: "search", commit: base, sparse: ["src/search/"] });
  assert.equal(readFileSync(join(view.cwd, "src/search/a"), "utf8"), "yes");
  await view.drop();
});

test("G1.2 delivery reports an advance once even when a receipt is replayed", async t => {
  const { user, base, store, bare } = await fixture(t);
  git(user, "checkout", "-qb", "work");
  const commit = await commitTree(bare, git(bare, "rev-parse", base + "^{tree}"), [base], "next");
  await update(store, store.ref, commit, base);
  assert.equal((await deliver(store, { user, commit, previous: null, into: "main" })).advanced, true);
  assert.equal((await deliver(store, { user, commit, previous: commit, into: "main" })).advanced, false);
});

test("S116 deliveries leave personal files, HEAD and index intact and run no hooks or fsmonitor", async t => {
  const { user, store, base, bare, root } = await fixture(t, (dir, root) => {
    const hook = join(dir, ".git/hooks/reference-transaction");
    writeFileSync(hook, "#!/bin/sh\ntouch '" + root + "/trap'\n", { mode: 0o700 });
    git(dir, "config", "core.fsmonitor", hook);
    git(dir, "config", "maintenance.auto", "true");
  });
  const index = join(user, ".git/index"), bytes = readFileSync(index);
  writeFileSync(join(user, "original"), "mine");
  const tree = git(bare, "rev-parse", base + "^{tree}");
  let tip = base;
  for (let i = 0; i < 10; i++) {
    const next = await commitTree(bare, tree, [tip], "v" + i);
    await update(store, store.ref, next, tip);
    await deliver(store, { user, commit: next, previous: i ? tip : null, into: "main" });
    tip = next;
  }
  assert.equal(git(user, "rev-parse", "refs/swarm/main"), tip);
  assert.equal(git(user, "rev-parse", "HEAD"), base);
  assert.deepEqual(readFileSync(index), bytes);
  assert.equal(readFileSync(join(user, "original"), "utf8"), "mine");
  assert(!existsSync(join(root, "trap")));
  assert.equal(git(bare, "config", "--get", "maintenance.auto"), "false");
  git(user, "-c", "core.hooksPath=/dev/null", "symbolic-ref", "refs/swarm/main", "refs/heads/main");
  await assert.rejects(deliver(store, { user, commit: tip, previous: base }), /symbolic/);
});

test("S2-07 deliver reports explicit reasons when --into cannot advance (checked_out, diverged, up_to_date)", async t => {
  const { user, base, store, bare } = await fixture(t);
  const tree = git(bare, "rev-parse", base + "^{tree}");
  const next = await commitTree(bare, tree, [base], "landed");
  await update(store, store.ref, next, base);
  const checked = await deliver(store, { user, commit: next, previous: null, into: "main" });
  assert.deepEqual(checked, { ref: "refs/swarm/main", advanced: false, reason: "checked_out" });
  assert.equal(git(user, "rev-parse", "refs/swarm/main"), next);
  assert.equal(git(user, "rev-parse", "refs/heads/main"), base);
  git(user, "checkout", "-qb", "side");
  const moved = await deliver(store, { user, commit: next, previous: next, into: "main" });
  assert.deepEqual(moved, { ref: "refs/swarm/main", advanced: true, reason: null });
  assert.equal(git(user, "rev-parse", "refs/heads/main"), next);
  const same = await deliver(store, { user, commit: next, previous: next, into: "main" });
  assert.deepEqual(same, { ref: "refs/swarm/main", advanced: false, reason: "up_to_date" });
});
