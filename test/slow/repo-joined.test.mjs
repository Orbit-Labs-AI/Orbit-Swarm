// Includes real isolated command runs on each joined tree, behind confirmation and the inverse.
import { kernel, next, person, root, speaker } from "../kernel.mjs";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { local } from "../../core/rights.mjs";
import { add, allow, approval } from "../../modules/check/registry.mjs";
import { addTask } from "../../modules/task.mjs";
import { openZone } from "../../modules/zone.mjs";
import { probeLinuxWall } from "../../modules/env/walls.mjs";

const wallReady = process.platform === "darwin" ? true : process.platform === "linux" ? (await probeLinuxWall()).ok : false;
import { add as commit, git, until } from "../repo-fixture.mjs";

async function project(t) {
  const h = kernel(t), zone = "core", user = mkdtempSync(join(root, "project-"));
  t.after(async () => {
    for (let i = 0; i < 8 && h.live?.repo?.lines?.size; i++) await Promise.allSettled(h.live.repo.lines.values());
  });
  openZone(h, zone);
  const author = speaker(h, person(h, "worker"));
  await h.modules.resource.report(h, { cores: 2, cpu: 0, memory: 8, free: 8, totalDisk: 100, disk: 90, has: [] }, []);
  git(user, "init", "-qb", "main");
  const base = commit(user, "original", "sound");
  const set = options => h.do("repo.set", { words: [zone], options: { path: user, base: "main", ...options } });
  await set({});
  h.modules.repo.start(h);
  const register = async (condition, when, covers) => {
    const { id } = add(h, { zone, condition, when, covers }, local);
    allow(h, { id }, { ...local, intent: approval(h, { id }) });
    await until(h, () => h.tables.checks.get(id).state === "on");
    return id;
  };
  const deliver = async (path, text) => {
    const sheet = h.modules.check.sheet(h, ["check: exists"], { zone });
    const branch = "task-" + h.tables.task.count();
    const task = addTask(h, { title: "Update " + path, zone, branch, state: "ready", spec: { sheet, done: ["check: exists"] } }, "user");
    h.modules.task.give(h, { task: task.id, what: "work" }, { session: author.name });
    const place = await h.modules.repo.place(h, { zone, task: task.id, session: author.name, role: "work" });
    commit(place.cwd, path, text);
    await h.do("task.hand", { words: [task.id, "Test this tree"], cwd: place.cwd }, author);
    await until(h, () => h.tables.task.get(task.id).state === "done");
    const row = h.tables.landing.first("WHERE state='landed' ORDER BY id DESC");
    const proof = h.tables.proof.get(row.proof);
    assert.equal(proof.kind, "land");
    assert.equal(proof.state, "met");
    assert.equal(proof.subject.commit, row.actual);
    assert.deepEqual(proof.sheet.conditions.map(c => c.name), ["exists"]);
    assert(h.tables.run.count("proof=? AND state='passed'", proof.id) > 0);
    return row;
  };
  return { h, author, register, deliver, set, user, base, current: () => h.tables.repo.get("core/default") };
}

test("C9 the author previews a clean assigned commit without handing it in or reserving its hand-in ref", { skip: !wallReady, timeout: 30000 }, async t => {
  const { h, author } = await project(t), zone = "core";
  const done = ["preview: `test -s original`", "clear: A reader understands the change"];
  const sheet = h.modules.check.sheet(h, done, { zone });
  const task = addTask(h, { title: "Preview", zone, branch: "preview", state: "ready", spec: { sheet, done } }, "user");
  h.modules.task.give(h, { task: task.id, what: "work" }, { session: author.name });
  const { cwd } = await h.modules.repo.place(h, { zone, task: task.id, session: author.name, role: "work" });
  const look = async caller => (await h.do("check.run", { args: { what: ["T" + task.number] } }, caller)).ids[0];
  const result = proof => h.tables.verdict.first("WHERE proof=? AND name='preview'", proof);
  commit(cwd, "original", "first candidate");
  await assert.rejects(look(local), { code: "state" });
  const first = await look(author);
  await until(h, () => result(first));
  assert.equal(h.tables.task.get(task.id).state, "doing");
  assert.equal(h.tables.branch.first("WHERE task=?", task.id).state, "open");
  commit(cwd, "original", "final candidate");
  const second = await look(author);
  assert.notEqual(first, second);
  await until(h, () => result(second));
  await h.do("task.hand", { words: [task.id, "Ready for review"], cwd }, author);
  const proof = h.tables.task.get(task.id).spec.proof;
  await until(h, () => result(proof));
  assert.equal(h.tables.proof.get(proof).subject.commit, h.tables.proof.get(second).subject.commit);
  assert.equal(result(proof).took, result(second).id);
  assert.notEqual(result(first).run, result(second).run);
});

test("C9 the current author can replace a pending tree, but an old invitation cannot judge its replacement", { skip: !wallReady, timeout: 30000 }, async t => {
  const { h, author } = await project(t), zone = "core";
  const done = ["sample: `test -s original` (1 min)", "clear: The change is understandable", "safe: A reader can undo it"];
  const sheet = h.modules.check.sheet(h, done, { zone });
  const task = addTask(h, { title: "Write", zone, branch: "revision", state: "ready", spec: { sheet, done } }, "user");
  h.modules.task.give(h, { task: task.id, what: "work" }, { session: author.name });
  const { cwd } = await h.modules.repo.place(h, { zone, task: task.id, session: author.name, role: "work" });
  const hand = () => h.do("task.hand", { words: [task.id, "Inspect my edits"], cwd }, author);
  const active = () => h.tables.task.get(task.id).spec.proof;
  commit(cwd, "original", "new content");
  await hand();
  const previous = active(), tester = person(h, "inspector", { role: "verify", model: "opus" });
  await until(h, () => h.tables.proof.get(previous).state === "asking");
  const { ids: [look] } = await h.do("check.run", { args: { what: ["T" + task.number] } }, author);
  const command = proof => h.tables.verdict.first("WHERE proof=? AND name='sample'", proof);
  await until(h, () => command(look));
  assert.notEqual(look, previous);
  assert.equal(command(look).took, command(previous).id);
  assert.equal(command(look).run, command(previous).run);
  await assert.rejects(hand(), { code: "state" });
  assert.equal(active(), previous);
  const epoch = h.modules.task.give(h, { task: task.id, what: "verify" }, { session: tester.name });
  h.modules.check.invite(h, previous, { agent: tester.name, family: "other", epoch });
  const args = { what: "P" + previous, name: "clear", result: "pass", text: "I inspected this version" };
  const intent = h.modules.check.bind(h, "check.judge", args, tester);
  git(cwd, "commit", "--amend", "-qm", "amended submission");
  await hand();
  assert.notEqual(active(), previous);
  assert.equal(h.tables.proof.get(previous).state, "void");
  assert.equal(h.tables.task.get(task.id).verifier, null);
  assert.throws(() => h.modules.check.judge(h, args, { ...tester, intent }), { code: "state" });
});

test("C9 reads-only command reuses across commit --amend and unrelated edits, while full-tree command reruns", { skip: !wallReady, timeout: 35000 }, async t => {
  const { h, author } = await project(t), zone = "core";
  const done = ["exp: " + "`test -s original`" + " (reads original, 1 min)", "hist: " + "`test -s original`" + " (1 min)", "clear: Readable"];
  const sheet = h.modules.check.sheet(h, done, { zone });
  const task = addTask(h, { title: "Reads reuse", zone, branch: "reads-reuse", state: "ready", spec: { sheet, done } }, "user");
  h.modules.task.give(h, { task: task.id, what: "work" }, { session: author.name });
  const { cwd } = await h.modules.repo.place(h, { zone, task: task.id, session: author.name, role: "work" });
  const hand = note => h.do("task.hand", { words: [task.id, note], cwd }, author);
  const verdict = (proof, name) => h.tables.verdict.first("WHERE proof=? AND name=?", proof, name);
  const waitProof = async () => {
    const id = h.tables.task.get(task.id).spec.proof;
    await until(h, () => verdict(id, "exp") && verdict(id, "hist"));
    return { id, exp: verdict(id, "exp"), hist: verdict(id, "hist") };
  };

  commit(cwd, "original", "v1");
  await hand("first");
  const p1 = await waitProof();
  assert.equal(p1.exp.took, null);
  assert.equal(p1.hist.took, null);

  git(cwd, "commit", "--amend", "-qm", "amended same tree");
  await hand("amended");
  const p2 = await waitProof();
  assert.equal(p2.exp.took, p1.exp.id, "reads-only check must reuse across commit --amend");
  assert.equal(p2.exp.run, p1.exp.run);
  assert.equal(p2.hist.took, null, "full-tree check must rerun on new commit SHA");
  assert.notEqual(p2.hist.run, p1.hist.run);

  commit(cwd, "other.txt", "unrelated change");
  await hand("unrelated");
  const p3 = await waitProof();
  assert.equal(p3.exp.took, p1.exp.id, "reads-only check must reuse across unrelated file change");
  assert.equal(p3.exp.run, p1.exp.run);
  assert.equal(p3.hist.took, null, "full-tree check must rerun on unrelated file change");

  commit(cwd, "original", "v2");
  await hand("changed-input");
  const p4 = await waitProof();
  assert.equal(p4.exp.took, null, "reads-only check must rerun when declared read file changes");
  assert.notEqual(p4.exp.run, p1.exp.run);
});

test("P6 a real task hand-in, command verdict and joined landing protect the same content", { skip: !wallReady, timeout: 30000 }, async t => {
  const { h, register, deliver } = await project(t);
  await register("exists: `test -s original` (1 min)", "land");
  const row = await deliver("original", "sound change");
  assert.equal(h.tables.proof.count("kind='real' AND state='met'"), 1);
  assert.equal(h.tables.run.count("state='passed' AND [commit]=?", row.actual), 1);
});

test("S111 fresh manual trunk results update both the active check and the repository", { skip: !wallReady, timeout: 20000 }, async t => {
  const { h, register, current } = await project(t);
  const id = await register("check_tip: `test -s original`", "behind");
  const before = h.tables.checks.get(id).runs;
  const { ids: [proof] } = await h.do("check.run", { args: { what: ["C" + id], again: true } });
  await until(h, () => h.tables.proof.get(proof).ended != null);
  const row = h.tables.checks.get(id);
  assert.equal(row.runs, before + 1);
  assert.equal(row.history.at(-1).result, "pass");
  assert.equal(current().health.good[id].run, row.history.at(-1).run);
  await h.do("repo.free", { words: ["core"] });
  assert.equal(current().trunk_state, "green");
});

test("S111 an unpaid inline failure gets one fresh repeat and a separate trunk control", { skip: !wallReady, timeout: 23000 }, async t => {
  const { h, author, base } = await project(t);
  const zone = "core", done = ["already_red: `false`"], sheet = h.modules.check.sheet(h, done, { zone });
  const task = addTask(h, { title: "No blame", zone, branch: "branch", state: "ready", spec: { sheet, done } }, "user");
  h.modules.task.give(h, { task: task.id, what: "work" }, { session: author.name });
  const { cwd } = await h.modules.repo.place(h, { task: task.id, zone, session: author.name, role: "work" });
  commit(cwd, "extra", "a change");
  const judged = next(h, "check.judged");
  await h.do("task.hand", { words: [task.id, "Check it"], cwd }, author);
  const proof = h.tables.task.get(task.id).spec.proof;
  await judged;
  const runs = h.tables.run.all("WHERE proof=? ORDER BY id", proof);
  assert.equal(runs.length, 3);
  assert.equal(runs[0].commit, runs[1].commit);
  assert.equal(runs[2].commit, base);
  assert.notEqual(runs[0].seed, runs[1].seed);
  const verdict = h.tables.verdict.first("WHERE proof=?", proof);
  assert.deepEqual([verdict.result, verdict.why], ["unknown", "trunk red"]);
});

test("S115 cheap real behind failures isolate a regression, undo it through a new proof and restore green", { skip: !wallReady, timeout: 60000 }, async t => {
  const { h, register, deliver, set, user, base, current } = await project(t);
  await register("exists: `test -s original` (1 min)", "land");
  const id = await register("regression: `grep -q sound original` (1 min)", "behind", ["trigger"]);
  await set({ bisect: "C" + id, detection: 1, probes: 6, "auto-revert": true });
  const green = await deliver("trigger", "on");
  await until(h, () => current().health?.good?.[id]?.commit === green.actual);
  await deliver("untouched", "keep");
  const bad = await deliver("original", "broken");
  const red = await deliver("trigger", "changed");
  await until(h, () => h.events.count("kind='repo.green'") === 1);
  assert.equal(h.events.count("kind='repo.red'"), 1);
  assert.equal(current().trunk_state, "green");
  const diagnosis = h.events.first("WHERE kind='repo.diagnosed'").data;
  assert.equal(diagnosis.action, "queued");
  assert.equal(diagnosis.landing, bad.id);
  assert.equal(h.tables.task.get(diagnosis.task).state, "done");
  const fix = h.tables.landing.first("WHERE state='landed' ORDER BY id DESC");
  assert.notEqual(fix.proof, bad.proof);
  assert.equal(fix.tip, red.actual);
  assert.equal(h.tables.proof.get(fix.proof).state, "met");
  assert.equal(h.tables.run.count("state='failed' AND [commit]=?", red.actual) >= 2, true);
  for (let i = 0; i < 8 && h.live.repo.lines.size; i++) await Promise.all(h.live.repo.lines.values());
  assert.equal(git(user, "show", "refs/swarm/main:original"), "sound");
  assert.equal(git(user, "show", "refs/swarm/main:untouched"), "keep");
  assert.equal(git(user, "rev-parse", "HEAD"), base);
  assert.equal(h.tables.lease.count("ended IS NULL"), 0);
});
