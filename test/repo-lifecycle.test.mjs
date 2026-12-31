import { kernel, person, root, speaker } from "./kernel.mjs";
import { files } from "../core/requests.mjs";
import { access } from "../core/rights.mjs";
import { read as accessRead } from "../core/access.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { add, git } from "./repo-fixture.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";
import { queue } from "../modules/repo/line.mjs";
import { conditions, revise } from "../modules/repo/conditions.mjs";
import { canDelete, reclaim } from "../modules/repo/clean.mjs";

test("H4 a late requirement uses exact evidence without inventing an empty pull or reopening a satisfied task", () => {
  const task = { id: "T12", zone: "z", state: "done", head: "head", before: "ci and approved >= 1", issue: 14 };
  const evidence = { branch: { head: "head", behind: 0 }, pull: { state: "open", head: "head", body_hash: "managed",
    approved: 1, refused: 0, checks: { ci: true, failed: 0 } }, issue: { number: 14, state: "closed", closed_commit: "made" },
    landed: { landed_commit: "made", head: "head", confirmed: true } };
  assert.throws(() => revise(task, { before: "bogus >= 1" }, evidence, { owner: true }), { code: "usage" });
  const changed = revise(task, { pull: "open" }, evidence, { owner: true });
  assert.equal(changed.reopen, false);
  assert.equal(conditions(changed.task, evidence).after, true);
  assert.equal(revise(task, { issue: 15 }, evidence, { owner: true }).reopen, true);
  assert.throws(() => revise(task, { before: "true" }, evidence, {}), e => e.code === "right");
  assert.equal(conditions(changed.task, { ...evidence, pull: { ...evidence.pull, head: "new" } }).before, false);
  assert.equal(conditions(changed.task, { ...evidence, pull: { ...evidence.pull, state: "draft" } }).before, false);
});

test("S7 the lists of a repository go on page by page, and a batch says when it was and why it did not join", async t => {
  const hub = kernel(t), at = hub.now();
  openZone(hub, "core");
  hub.tables.repo.add({ id: "core/default", zone: "core", name: "default", store_id: "a".repeat(64), updated: at });
  const made = [0, 1, 2, 3, 4].map(i => hub.tables.landing.add({ at: at - (i === 1 ? 0 : i) * 1000, zone: "core", repo: "core/default", store_id: "a".repeat(64), trunk: "swarm/main", tip: "1".repeat(40), ended: at + 500, ...(i === 4 ? { state: "failed", why: "conflict", culprit: "core-1" } : { state: "landed" }) }));
  const read = page => hub.read("landings", { limit: 2, page }, { owner: true }), first = await read(), second = await read(String(first.at(-1).id)), last = await read(String(second.at(-1).id));
  assert.deepEqual([first, second, last].map(rows => rows.map(row => row.id)), [[made[1], made[0]], [made[2], made[3]], [made[4]]], "two of the same moment stand on one page or the next, never on both");
  assert.deepEqual(last.map(({ state, why, culprit, at: began, ended, elapsed }) => ({ state, why, culprit, began, ended, elapsed })), [{ state: "failed", why: "conflict", culprit: "core-1", began: at - 4000, ended: at + 500, elapsed: 4500 }]);
});

test("H4 a late issue condition uses the retained interval and reopens the request only for a new missing issue", async t => {
  const hub = kernel(t), repo = hub.modules.repo;
  openZone(hub, "core");
  const at = hub.now(), zone = "core", id = "core/default", head = "1".repeat(40), commit = "2".repeat(40);
  const parent = addTask(hub, { title: "Request", kind: "request", state: "done", zone }, "user");
  const task = addTask(hub, { title: "Change", parent: parent.id, branch: "topic", state: "done", zone }, "user");
  hub.tables.repo.add({ id, zone, name: "default", remote: "org/project", remote_host: "here", store_id: "a".repeat(64), updated: at, trunk_tip: commit });
  hub.tables.branch.add({ id: id + ":topic", repo: id, name: "topic", task: task.id, zone, base: "main", base_sha: head, head, state: "landed", updated: at });
  const landing = hub.tables.landing.add({ at, zone, repo: id, store_id: "a".repeat(64), trunk: "main", tip: head, state: "landed", actual: commit });
  hub.tables.landing_item.add({ id: "item", landing, seq: 1, task: task.id, zone, branch: "topic", head, merge_mode: "merge", landed_commit: commit, state: "landed", at });
  hub.tables.issue.add({ id: id + "#14", number: 14, zone, repo: id, task: task.id, title: "closed", author: "writer",
    state: "closed", closed_commit: commit, url: "https://example.invalid/14", at });
  const add = issue => hub.tx(() => repo.want(hub, task.id, { issue }, { name: "user", role: "user" }));
  add(14);
  assert.equal(hub.tables.task.get(task.id).spec.git.issue, 14);
  assert.equal(hub.tables.task.get(task.id).spec.issue, undefined);
  assert.equal(hub.tables.task.get(task.id).state, "done");
  const request = async path => {
    const data = path.startsWith("collaborators/") ? { permission: "write" } : path.split("?")[0].endsWith("/comments")
      ? [{ user: { login: "alice" }, body: "Closed by landing " + commit }]
      : { number: Number(path.slice(7)), user: { login: "alice" }, title: "Reviewed", body: "", state: "closed", html_url: "https://example.invalid/" + path };
    return { status: 200, data };
  };
  t.after(repo.connect(hub, "here", { request }));
  for (const n of [16, 19]) {
    if (n === 19) await hub.do("repo.issue", { words: [String(n)], options: { zone, task: task.id } });
    await hub.do("task.set", { words: [task.id], options: { line: ["issue: " + n] } });
    assert.equal(hub.tables.task.get(task.id).state, "done");
    assert.equal(hub.tables.task.get(parent.id).state, "done");
    assert.equal(hub.tables.issue.get(id + "#" + n).closed_commit, commit);
  }
  add(15);
  assert.notEqual(hub.tables.task.get(task.id).state, "done");
  assert.notEqual(hub.tables.task.get(parent.id).state, "done");
});

test("S118 cleanup requires proof of recovery and exclusive ownership, not age alone", () => {
  const work = { role: "work", state: "idle", last_used: 0 };
  const safe = { closed: true, exclusive: true, inspected: true, recovered: true };
  assert.equal(reclaim(work, safe, 0), true);
  for (const field of ["busy", "ignored", "privateRefs", "dirty", "lease", "uncertain"]) {
    assert.equal(reclaim(work, { ...safe, [field]: true }, 8 * 86400000), false);
  }
  assert.equal(reclaim(work, { ...safe, recovered: false }, 8 * 86400000), false);
  const branch = { name: "topic", state: "landed", swarm_owned: 1, remote_head: "abc" };
  const remote = { head: "abc", conditional: true, default: "main" };
  assert.equal(canDelete(branch, remote), true);
  assert.equal(canDelete({ ...branch, swarm_owned: 0 }, remote), false);
  assert.equal(canDelete(branch, { ...remote, head: "other" }), false);
  assert.equal(canDelete(branch, { ...remote, conditional: false }), false);
});

test("H2 repo.set registers one private store; repo.get exports without alternates and run inputs have no .git", async t => {
  const hub = kernel(t);
  openZone(hub, "core");
  const path = mkdtempSync(join(root, "personal-"));
  git(path, "init", "-qb", "main");
  const base = add(path, "file", "contents");
  const args = { words: ["core"], options: { path, base: "main" } };
  await assert.rejects(hub.do("repo.set", args, { name: "worker", role: "build", zone: "core" }));
  await hub.do("repo.set", args);
  const [binding] = hub.read("repos", { zone: "core" });
  assert.equal(binding.trunk_tip, base);
  assert.equal(binding.user_path, realpathSync(path));
  const admin = { name: "visitor", person: "visitor", kind: "person", human: true, trust: "member" };
  hub.tables.person.add({ id: admin.name, title: "Visitor", state: "open", at: hub.now(), salt: "s1" });
  hub.tables.granted.add({ person: admin.name, zone: "core", level: 5, by: "user", at: hub.now() });
  hub.tables.landing.add({ at: hub.now(), zone: "core", repo: "core/default", store_id: binding.store_id, trunk: "main", tip: base, state: "landed" });
  assert.equal(accessRead(hub, "repos", { zone: "core" }, admin)[0].user_path, realpathSync(path));
  assert.equal(accessRead(hub, "landings", { repo: "default" }, admin).length, 1);
  assert.throws(() => accessRead(hub, "landing", { id: 999 }, admin), { code: "missing" });
  const reader = { ...admin, name: "reader", person: "reader" };
  hub.tables.person.add({ id: reader.name, title: "Reader", state: "open", at: hub.now(), salt: "s2" });
  hub.tables.granted.add({ person: reader.name, zone: "core", level: 1, by: "user", at: hub.now() });
  assert.equal(accessRead(hub, "repos", { zone: "core" }, reader)[0].user_path, undefined);
  const task = addTask(hub, { zone: "core", branch: "topic", title: "work" }, "user");
  assert.throws(() => hub.modules.repo.want(hub, task.id, { issue: 14 }, { name: "user", role: "user" }), /remote|forge/i);
  const run = await hub.modules.repo.place(hub, { zone: "core", commit: base, reads: ["file"], role: "run" });
  assert.equal(readFileSync(join(run.cwd, "file"), "utf8"), "contents");
  assert.equal(existsSync(join(run.cwd, ".git")), false);
  const seconds = Number(git(path, "show", "-s", "--format=%ct", base));
  assert.equal(run.sourceDate, 0);
  const full = await hub.modules.repo.place(hub, { zone: "core", commit: base, role: "run" });
  assert.equal(full.sourceDate, seconds);
  await full.drop();
  await run.drop();
  assert(!existsSync(run.cwd));
  const author = await hub.modules.repo.place(hub, { zone: "core", commit: base, task: task.id, branch: "topic", role: "work" });
  writeFileSync(join(author.cwd, "mine"), "untracked");
  await author.drop();
  assert(existsSync(join(author.cwd, "mine")));
  const reviewer = speaker(hub, person(hub, "reviewer", { role: "verify" }));
  await assert.rejects(hub.do("repo.get", { args: { id: task.id } }, reviewer), e => e.status === 403 || e.status === 404);
  const result = await hub.do("repo.get", { args: { id: task.id } }, reader);
  assert.equal(result.commit, base);
  const source = who => files(hub, who, access(hub, who));
  const item = source(reader).file(result.ref, "");
  assert.equal(item.digest, result.digest);
  assert.equal(source(admin).file(result.ref, ""), undefined);
  hub.store.run("DELETE FROM granted WHERE person='reader'");
  assert.equal(source(reader).file(result.ref, ""), undefined);
  const occupied = join(root, "occupied");
  mkdirSync(occupied);
  await assert.rejects(hub.do("repo.get", { args: { id: task.id, folder: occupied } }), { status: 400 });
});

test("H1 a configured webhook still needs its own authorization and refuses quietly until then", async t => {
  const h = kernel(t);
  openZone(h, "core");
  const path = mkdtempSync(join(root, "bell-"));
  git(path, "init", "-qb", "main");
  add(path, "entry", "first");
  await h.do("repo.set", { words: ["core"], options: { path, remote: "example/project", "hook-secret": "event-key" } });
  h.modules.repo.start(h);
  const route = h.modules.repo.routes["POST /hook/github"];
  for (let i = 0; i < 2; i++)
    assert.equal(await route.proof({ "x-hub-signature-256": "sha256=" + "0".repeat(64) }, Buffer.from("{}")), false);
  assert.equal(h.events.count("kind='hub.fault'"), 0);
  const notices = h.tables.notice.all("WHERE type='signin' AND state='open'");
  assert.equal(notices.length, 1);
  assert.match(notices[0].data.command, /secret allow event-key .*repo\/core\/default\/webhook/);
  await h.modules.repo.stop(h);
});

test("S119 restore without the local Git store requests confirmation and never replays a delivery", async t => {
  const h = kernel(t), id = "core/default";
  openZone(h, "core");
  h.tables.repo.add({ id, zone: "core", name: "default", store_id: "a".repeat(64), base: "main",
    trunk_tip: "b".repeat(40), updated: 1 });
  h.tables.repo_local.add({ id, user_path: join(root, "not-restored") });
  h.store.run("INSERT INTO board(id,life,incarnation,receipt,at,note) VALUES ('board',2,'new','from-backup',2,'restore')");
  h.modules.repo.start(h);
  assert.equal(h.tables.notice.count("source=? AND state='open'", "repo/" + id), 1);
  assert.equal(h.tables.repo.get(id).trunk_state, "held");
  assert.equal(h.tables.forge_outbox.count(), 0);
  await h.modules.repo.stop(h);
});

test("H1 missing GitHub authorization asks once without a fault or repair", async t => {
  const h = kernel(t);
  openZone(h, "core");
  const path = mkdtempSync(join(root, "forge-"));
  git(path, "init", "-qb", "main");
  add(path, "entry", "first");
  await h.do("repo.set", { words: ["core"], options: { path, remote: "example/project" } });
  const row = h.tables.repo.get("core/default");
  h.modules.repo.start(h);
  const failures = h.events.count("kind IN ('hub.fault','repo.failed')");
  await queue(h, row);
  await queue(h, row);
  const notices = h.tables.notice.all("WHERE type='signin' AND state='open'");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].source, "repo/core/default");
  assert.match(notices[0].data.command, /secret allow github .*repo\/core\/default\/github/);
  assert.equal(h.events.count("kind IN ('hub.fault','repo.failed')"), failures);
  assert.equal(h.tables.task.count(), 0);
  await h.modules.repo.stop(h);
});

test("ways-10 only the local owner at his terminal may bind a local repository path", async t => {
  const hub = kernel(t);
  openZone(hub, "core");
  openZone(hub, "secret", { isolated: true });
  const dir = mkdtempSync(join(root, "owner-private-"));
  git(dir, "init", "-qb", "main");
  add(dir, "key.txt", "TOP_SECRET_OWNER_DATA");
  const at = hub.now();
  hub.tables.person.add({ id: "alice", title: "Alice", state: "open", at, salt: "s1" });
  hub.tables.granted.add({ person: "alice", zone: "core", level: 5, by: "user", at });
  hub.tables.granted.add({ person: "alice", zone: "*", level: 5, by: "user", at });
  hub.tables.device.add({ id: "phone", person: "user", kind: "device", state: "open", pin: "pin-1", at });
  hub.tables.local_page.add({ id: "p1", person: "user", issuer: "local", pin: "pin-p1", until: at + 60_000 });

  const args = { args: { zone: "core", name: "stolen", path: dir, base: "main" } };
  const memberAdmin = { name: "alice", person: "alice", role: "member", trust: "member", proof: "device" };
  const ownerPage = { name: "user", person: "user", role: "user", trust: "own", page: "p1", proof: null };
  const ownerDevice = { name: "user", person: "user", role: "user", trust: "own", end: "phone", proof: "device" };
  const ownerRemote = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", remote: true };
  const ownerPreview = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", as: "alice" };
  for (const caller of [memberAdmin, ownerPage, ownerDevice, ownerRemote, ownerPreview]) {
    await assert.rejects(hub.do("repo.set", args, caller), err => err.error === "right" && err.status === 403);
  }
  await assert.rejects(
    hub.do("repo.set", { args: { zone: "secret", path: dir, base: "main" } }, memberAdmin),
    err => err.error === "missing" && err.status === 404
  );
  assert.equal(hub.tables.repo.all().length, 0);
  const ok = await hub.do("repo.set", { args: { zone: "core", name: "owned", path: dir, base: "main" } });
  assert.equal(ok.id, "core/owned");
});

test("S2-07 repo.set --into warns when main is checked out and repo.show prints path, base, ref and into status", async t => {
  const hub = kernel(t);
  openZone(hub, "units");
  const dir = mkdtempSync(join(root, "units-into-"));
  git(dir, "init", "-qb", "main");
  add(dir, "index.mjs", "export const ok = true;\n");
  const res = await hub.do("repo.set", { args: { zone: "units", path: dir, base: "main", into: "main" } });
  assert.equal(res.into_state, "checked_out");
  assert.match(res.say, /checked out.*git merge --ff-only refs\/swarm\/main/i);
  const rows = hub.read("repos", { zone: "units" });
  assert.equal(rows[0].local_into, "main");
  assert.equal(rows[0].into_state, "checked_out");
  const words = hub.reads.get("repos").words;
  const en = words(rows, "en");
  assert.match(en, /units\/default/);
  assert.match(en, /tracks main/);
  assert.match(en, /path: /);
  assert.match(en, /refs\/swarm\/main/);
  assert.match(en, /into: main.*checked out/i);
  const zh = words(rows, "zh");
  assert.match(zh, /跟踪 main/);
  assert.match(zh, /路径: /);
  assert.match(zh, /refs\/swarm\/main/);
  assert.match(zh, /本地合入: main.*已检出/);
  assert.match(words([], "en"), /No repository/);
  assert.match(words([], "zh"), /未配置代码库/);
});
