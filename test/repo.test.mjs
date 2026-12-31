import { kernel, root, person, next } from "./kernel.mjs";
import { read as accessRead } from "../core/access.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { checkStuckIndexLocks } from "../modules/repo/maintenance.mjs";
import { join } from "node:path";
import { test } from "node:test";
import { addTask, move } from "../modules/task.mjs";
import { storeOf } from "../modules/repo/workplace.mjs";
import { openZone } from "../modules/zone.mjs";
import { add, git } from "./repo-fixture.mjs";

async function bound(t) {
  const hub = kernel(t), user = mkdtempSync(join(root, "personal-"));
  openZone(hub, "core");
  git(user, "init", "-qb", "main");
  const base = add(user, "one", "base");
  await hub.do("repo.set", { words: ["core"], options: { path: user, base: "main" } });
  return { hub, user, base };
}

async function setup(t) {
  const { hub, user, base } = await bound(t);
  const repo = hub.modules.repo;
  repo.start(hub);
  const task = addTask(hub, { title: "Change one", zone: "core", branch: "topic", owner: "owner", state: "doing" }, "user");
  const place = await repo.place(hub, { task: task.id, zone: task.zone, session: "owner", role: "work" });
  const caller = { name: "owner", cwd: place.cwd };
  const head = add(place.cwd, "one", "new");
  const hand = await repo.handNear(hub, { task: task.id }, caller);
  const send = attempt => repo.receive(hub, { zone: task.zone, ...attempt }, caller);
  return { hub, user, base, task, place, head, hand, send, repo };
}

async function drain(hub) {
  for (let n = 0; n < 10; n++) {
    const jobs = hub.work.table.all("WHERE kind='check.inspect' AND state IN ('open','begun')");
    if (!jobs.length && !hub.live.repo.lines.size) return;
    await Promise.all([...hub.live.repo.lines.values(), ...jobs.map(job => hub.work.wait(job.id))]);
  }
  assert.equal(hub.work.table.count("kind='check.inspect' AND state IN ('open','begun')"), 0);
  assert.equal(hub.live.repo.lines.size, 0);
}

test("G2 a newer Git process cannot own an already stale lock", async t => {
  const { hub, user } = await bound(t);
  const config = hub.tables.repo.first("WHERE zone='core'");
  const file = join(user, ".git", "index.lock");
  writeFileSync(file, "keep");
  const old = new Date(hub.now() - 15 * 60_000);
  utimesSync(file, old, old);
  const child = spawn("git", ["hash-object", "--stdin"], { cwd: user, timeout: 5000 });
  const done = once(child, "close", { signal: AbortSignal.timeout(7000) });
  try {
    await once(child, "spawn", { signal: AbortSignal.timeout(2000) });
    const found = await checkStuckIndexLocks(hub, config);
    assert.equal(child.exitCode, null);
    assert.equal(found.length, 1);
    assert.equal(readFileSync(file, "utf8"), "keep");
  } finally {
    child.stdin.end();
    await done;
  }
});

test("S115 a rewritten private trunk freezes before intake, preserving the unmerged work", async t => {
  const { hub, base, hand, task, send, place } = await setup(t);
  const row = hub.tables.repo.get("core/default"), store = storeOf(hub, row);
  const other = git(store.dir, "commit-tree", base + "^{tree}", "-m", "independent history");
  git(store.dir, "update-ref", store.ref, other, base);
  await assert.rejects(send(hand), { status: 409, error: "state" });
  assert.equal(hub.tables.repo.get(row.id).trunk_state, "diverged");
  assert.equal(hub.events.count("kind='repo.diverged'"), 1);
  assert.equal(hub.tables.task.get(task.id).state, "doing");
  assert.equal(git(place.cwd, "rev-parse", "HEAD"), hand.commit);
});

test("C14 the next checkout and hand-in see local commits before any landing", { timeout: 10000 }, async t => {
  const { hub, repo, user, hand, send } = await setup(t);
  const fresh = add(user, "other", "new work");
  const copy = await repo.place(hub, { zone: "core", role: "run", reads: ["other"] });
  assert.equal(copy.base, fresh);
  assert.equal(readFileSync(join(copy.cwd, "other"), "utf8"), "new work");
  await copy.drop();
  const later = add(user, "third", "next");
  assert.equal((await send(hand)).base, later);
  const moved = next(hub, "repo.moved");
  const newest = add(user, "final", "watch");
  assert.equal((await moved).data.commit, newest);
  await drain(hub);
  assert.equal(hub.tables.repo.get("core/default").trunk_tip, newest);
});

test("H2 a closed task releases its clean detached verifier, but keeps a dirty one", async t => {
  const { hub, task, repo, base } = await setup(t);
  const closed = async name => {
    const copy = await repo.place(hub, { task: task.id, zone: task.zone, session: name, role: "verify", commit: base });
    person(hub, name, { state: "closed", ended: hub.now() });
    hub.tables.place.set(copy.id, { state: "idle" });
    return copy;
  };
  const clean = await closed("reader"), dirty = await closed("review");
  writeFileSync(join(dirty.cwd, "one"), "unsaved");
  hub.tables.task.set(task.id, { state: "done" });
  await repo.cleanup(hub);
  assert.equal(existsSync(clean.cwd), false);
  await repo.cleanup(hub);
  assert.equal(hub.events.count("kind='repo.left' AND ref=?", "place/" + dirty.id), 1);
  assert.equal(readFileSync(join(dirty.cwd, "one"), "utf8"), "unsaved");
});

test("H2 a stale hand-in cannot replace an accepted head; reads use cached branch distances and respect isolation", async t => {
  const { hub, user, task, place, head, send, hand } = await setup(t);
  await assert.rejects(send({ ...hand, epoch: [99, 99] }), /Stale/);
  assert.equal((await send(hand)).repo, "core/default");
  const [project] = hub.read("repos", { zone: "core" });
  assert.deepEqual(project.branches.map(b => [b.head, b.ahead, b.behind]), [[head, 1, 0]]);
  openZone(hub, "other");
  const viewer = { name: "reader", person: "reader", role: "user", trust: "member" };
  hub.tables.person.add({ id: viewer.name, state: "open", salt: "s", at: hub.now() });
  hub.tables.granted.add({ person: viewer.name, zone: "other", level: 1, at: hub.now(), by: "user" });
  assert.deepEqual(accessRead(hub, "repos", {}, viewer), []);
  assert.equal(git(user, "branch", "--list", "topic"), "");
  await place.drop();
  assert(existsSync(place.cwd));
  assert.equal(hub.tables.task.get(task.id).state, "doing");
});

test("H2 a continuing author renews only their active place and branch, keeping the previous hand-in immutable", async t => {
  const { hub, task, send, hand, place, repo } = await setup(t);
  await send(hand);
  move(hub, task.id, "verify", "hub");
  const work = [0, 2];
  move(hub, task.id, "doing", "hub", { round: 2, given: { work }, epoch: work });
  assert.deepEqual(hub.tables.place.get(place.id).epoch, work);
  assert.equal(hub.tables.branch.get("core/default:topic").round, 2);
  await assert.rejects(send(hand), /Stale/);
  add(place.cwd, "one", "fixed");
  const current = await repo.handNear(hub, { task: task.id }, { name: task.owner, cwd: place.cwd });
  assert.equal(current.round, 2);
  assert.deepEqual(current.epoch, work);
  await send(current);
  const branch = hub.tables.branch.get("core/default:topic");
  assert.equal(branch.head, current.commit);
  assert.notEqual(hand.commit, current.commit);
});

test("P6 only a proven hand-in advances the private ref, never the user's checkout", async t => {
  const { hub, user, base, task, send, hand, head } = await setup(t);
  await send(hand);
  hub.tables.task.set(task.id, { given: { work: hand.epoch, verify: [0, 1] }, epoch: [0, 1] });
  writeFileSync(join(user, "one"), "my edits");
  move(hub, task.id, "landing", "hub");
  await drain(hub);
  assert.equal(hub.tables.task.get(task.id).state, "done", JSON.stringify(hub.events.all("WHERE kind='repo.failed'")));
  const landed = hub.read("landing", { id: 1 });
  assert.equal(landed.state, "landed");
  const proof = hub.tables.proof.get(landed.proof);
  assert.equal(proof.state, "met");
  assert.equal(proof.subject.commit, landed.made);
  assert.equal(proof.about, "landing/" + landed.id);
  assert.equal(git(user, "rev-parse", "refs/swarm/main^1"), base);
  assert.equal(git(user, "rev-parse", "refs/swarm/main^2"), head);
  assert.equal(git(user, "rev-parse", "HEAD"), base);
  assert.equal(readFileSync(join(user, "one"), "utf8"), "my edits");
  assert.equal(hub.events.count("kind='repo.landed'"), 1);
  assert.match(hub.read("log", { kind: "repo.landed" })[0].text, /Change one/);
  hub.tables.repo_local.set("core/default", { delivered: null });
  await hub.modules.repo.stop(hub);
  hub.modules.repo.start(hub);
  await drain(hub);
  assert.equal(hub.tables.repo_local.get("core/default").delivered, landed.made);
  assert.equal(hub.events.count("kind='repo.landed'"), 1);
});

test("H3 accepting a held submitted result keeps its receipt without reviving the old worker epoch", async t => {
  const { hub, task, hand, send } = await setup(t);
  const subject = { kind: "tree", ...await send(hand) };
  person(hub, "owner");
  hub.tables.task.set(task.id, { state: "held", epoch: [0, 2], given: {}, spec: { ...task.spec, subject, commit: hand.commit } });
  await hub.do("task.accept", { words: [task.id, "reviewed the submitted work"] });
  await drain(hub);
  const current = hub.tables.task.get(task.id);
  assert.equal(current.state, "done");
  assert.deepEqual(current.given, {});
});

test("H4 requiring an issue without a forge is a typed refusal and leaves the task unchanged", async t => {
  const hub = kernel(t);
  openZone(hub, "core");
  hub.tables.repo.add({ id: "core/default", name: "default", store_id: "store", zone: "core", trunk_tip: "tip", updated: hub.now() });
  const task = addTask(hub, { title: "Require issue", zone: "core", state: "done" }, "user");
  await assert.rejects(hub.do("task.set", { words: ["T" + task.number], options: { line: ["issue: 14"] } }),
    { status: 409, error: "state", message: /forge remote/ });
  assert.equal(hub.tables.task.get(task.id).state, "done");
  assert.equal(hub.tables.task.get(task.id).spec.git?.issue, undefined);
});

test("H3 two zones landing on the same trunk both advance after the first proof", async t => {
  const { hub, user, task, send, hand, repo } = await setup(t);
  openZone(hub, "docs");
  await hub.do("repo.set", { words: ["docs"], options: { path: user, base: "main" } });
  const other = addTask(hub, { title: "Add two", zone: "docs", branch: "second", owner: "writer", state: "doing" }, "user");
  const place = await repo.place(hub, { task: other.id, zone: other.zone, session: other.owner, role: "work" });
  add(place.cwd, "two", "second");
  const caller = { name: other.owner, cwd: place.cwd };
  await repo.receive(hub, { zone: other.zone, ...await repo.handNear(hub, { task: other.id }, caller) }, caller);
  await send(hand);
  hub.tx(() => {
    move(hub, task.id, "landing", "hub");
    move(hub, other.id, "landing", "hub");
  });
  await drain(hub);
  assert.equal(hub.tables.task.get(task.id).state, "done");
  assert.equal(hub.tables.task.get(other.id).state, "done");
  assert.equal(hub.tables.landing.count("state='landed'"), 2);
  assert.equal(git(user, "show", "refs/swarm/main:one"), "new");
  assert.equal(git(user, "show", "refs/swarm/main:two"), "second");
});

test("H3 a pack and a manual hold cannot be bypassed by a retry", async t => {
  const { hub, user, task, send, hand, repo } = await setup(t);
  await send(hand);
  hub.tables.task.set(task.id, { pack: "pair" });
  addTask(hub, { zone: "core", title: "Still testing", state: "verify", pack: "pair" }, "user");
  move(hub, task.id, "landing", "hub");
  await drain(hub);
  assert.equal(hub.tables.landing.count(), 0);
  await hub.do("repo.hold", { words: ["core", "release freeze"] });
  await repo.retry(hub, task);
  assert.equal(hub.tables.repo.get("core/default").trunk_state, "held");
  assert.equal(git(user, "for-each-ref", "refs/swarm"), "");
});
