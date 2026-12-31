import test from "node:test";
import assert from "node:assert/strict";
import { kernel, person, root } from "./kernel.mjs";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git, add as commitFile } from "./repo-fixture.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask, move } from "../modules/task.mjs";
import { begin } from "../modules/task/sheet.mjs";
import { replay } from "../modules/board/replay.mjs";
import { start, stop } from "../modules/check.mjs";
import { digest } from "../modules/check/sheet.mjs";
import { reusable, sameReview, expire, scopeOf } from "../modules/check/keep.mjs";
import { control, protectedChanges } from "../modules/check/honest.mjs";
import { sample, finish } from "../modules/check/command.mjs";

const c = { by: "command", name: "undo", command: "test undo", read: "check/:tests@1", env: "env/:clean@1",
  digest: "q", times: 1, weight: 1, must: true, needs: { minutes: 5 } };
const subject = { kind: "tree", commit: "c1", tree: "t", repo: "project", base: "b", change: "patch" };
const s = { conditions: [c], digest: "sheet", pass: "must", wants: [] };
const spec = { zone: "core", kind: "real", person: "owner", by: "author", about: "file/core:/plan.md", round: 2, subject, sheet: s };
const preflight = { input: "observables", envd: "actual", net: "none" };
const old = { id: 2, input: "files", digest: c.digest, envd: "actual", result: "pass", how: "command", at: 1 };

test("S12 a failing command compared with a green trunk closes all three proofs without nesting earlier rounds", async t => {
  const h = kernel(t);
  person(h, "writer", { model: "play", family: "first" });
  const { id } = addTask(h, { zone: "core", title: "Undo", state: "verify", owner: "writer",
    spec: { limits: { most: 3 }, sheet: { ...s, until: "undo.is" }, subject } }, "user");
  const row = () => h.tables.task.get(id), answers = [];
  let seed = 0;
  h.jobs.set("check.inspect", { ...h.jobs.get("check.inspect"), run: async () => ({ paths: [], tests: [] }) });
  h.modules.run = { async job(hub, args, hooks) {
    const { commit, repo } = args.subject, passed = commit === subject.base;
    const run = hub.tables.run.add({ at: 1, ended: 2, person: args.person, zone: args.zone, proof: args.proof,
      command: args.command, commit, repo, key: args.key, seed: ++seed, envd: "actual", state: passed ? "passed" : "failed",
      facts: { failed: passed ? 0 : 1, detail: "x".repeat(350) } });
    hooks.onBooked(run);
    return hub.tables.run.get(run);
  } };
  for (let n = 1; n <= 3; ++n) {
    if (n > 1) move(h, id, "verify", "writer", { owner: "writer", spec: { ...row().spec, subject: { ...subject, commit: "c" + n } } });
    const proof = h.tx(() => begin(h, row(), "writer")).spec.proof;
    for (const kind of ["check.inspect", "check.sample"]) {
      const job = h.work.table.first("WHERE kind=? AND ref=?", kind, "proof/" + proof);
      await h.work.wait(job.id);
    }
    assert.equal(h.tables.run.count("proof=?", proof), 3);
    answers.push(h.tables.proof.get(proof).state);
  }
  assert.deepEqual(answers, ["unmet", "unmet", "unmet"]);
  assert.equal(row().state, "held");
  const rounds = h.read("task", { id, rounds: "all" }).rounds;
  assert.equal(rounds.length, 3);
  assert.ok(rounds.every(r => !("last" in r.facts || "rounds" in r.facts)));
});

test("S12 a large proof closes with a bounded round event and complete facts for the next round", { timeout: 4000 }, async t => {
  const h = kernel(t);
  person(h, "writer", { model: "play", family: "first" });
  const conditions = Array.from({ length: 12 }, (_, i) => ({ ...c, name: "part" + i, digest: "check" + i }));
  const sheet = { ...s, conditions, pass: conditions.map(c => c.name).join(" and ") };
  const { id } = addTask(h, { zone: "core", title: "Big sheet", state: "verify", owner: "writer", spec: { sheet, subject } }, "user");
  const note = "校验".repeat(70);
  h.jobs.set("check.inspect", { ...h.jobs.get("check.inspect"), run: async () => ({ paths: [], tests: [] }) });
  h.jobs.set("check.sample", { ...h.jobs.get("check.sample"), run: async () => ({ result: "pass", value: 1, facts: { note } }) });
  const proof = h.tx(() => begin(h, h.tables.task.get(id), "writer")).spec.proof;
  await h.work.wait(h.work.table.first("WHERE kind='check.inspect'").id);
  const jobs = h.work.table.all("WHERE kind='check.sample'");
  assert.equal(jobs.length, conditions.length);
  await Promise.all(jobs.map(job => h.work.wait(job.id)));
  assert.equal(h.tables.proof.get(proof).state, "met");
  assert.equal(h.work.table.count("ref=?", "proof/" + proof), 0);
  assert.notEqual(h.tables.task.get(id).state, "verify");
  const [event] = h.history("WHERE kind='task.round' AND ref=?", "task/" + id);
  assert.ok(Buffer.byteLength(JSON.stringify(event.data)) <= 4096);
  assert.deepEqual(replay(h, {}, { owner: true }).rounds.slice(-3), [1, 12, 12]);
  const [round] = h.read("task", { id, rounds: "all" }).rounds;
  assert.equal(round.facts.proof, proof);
  assert.equal(round.facts.part11.note, note);
  assert.equal(round.facts.digests.part11, "check11");
  assert.equal(round.facts.met, true);
  assert.ok(!("last" in round.facts || "rounds" in round.facts));
});

test("S12 a verdict too large to commit leaves one fault and an undecided proof", async t => {
  const h = kernel(t);
  h.jobs.set("check.sample", { ...h.jobs.get("check.sample"), run: async () => ({ result: "pass", value: "x".repeat(5000) }) });
  const proof = start(h, spec);
  const job = h.work.table.first("WHERE kind='check.sample'");
  await assert.rejects(h.work.wait(job.id), { code: "maybe" });
  assert.equal(h.tables.proof.get(proof).state, "undecided");
  assert.equal(h.tables.verdict.first("WHERE proof=?", proof).result, "unknown");
  assert.equal(h.events.count("kind='hub.fault'"), 1);
});

test("C9 never reuse a tree alone; commit-visible and fixed-export scopes differ", () => {
  const changed = { ...spec, subject: { ...subject, commit: "c2" } };
  const key = (p, condition = c, prep = preflight) => scopeOf(p, condition, prep);
  assert.notEqual(key(changed), key(spec));
  const exported = { ...c, reads: ["src"] };
  assert.equal(key(changed, exported), key(spec, exported));
  assert.notEqual(key(spec, exported), key(spec, exported, { ...preflight, input: "mode differs" }));
  for (const changed of [{ zone: "other" }, { person: "other" }, { sheet: { ...s, private: true } }])
    assert.notEqual(key({ ...spec, ...changed }), key(spec));
  for (const change of [{ input: null }, { envd: null }, { secret: true }, { net: ["remote"] }]) assert.equal(key(spec, c, { ...preflight, ...change }), undefined);
  for (const change of [{ times: 2 }, { env: "env/:here@1" }, { state: "aside" }]) assert.equal(key(spec, { ...c, ...change }), undefined);
  for (const change of [{ subject: { kind: "world" } }, { kind: "probe" }, { kind: "trial" }]) assert.equal(key({ ...spec, ...change }), undefined);
  assert.equal(reusable(old, c, 5), true);
  assert.equal(reusable(old, { ...c, valid: 3 }, 5), false);
  for (const change of [{ own: 1 }, { result: "unknown" }, { void: "old" }, { until: 4 }, { why: "thin" }])
    assert.equal(reusable({ ...old, ...change }, c, 5), false);
});

test("C9 a matching patch only finds a candidate: modes, files and citations must still match", () => {
  const evidence = { complete: true, reviewed: { "src/x": { mode: "100644", digest: "abc" } }, cited: { "src/x:7": "line" } };
  const after = { ...subject, commit: "c2" };
  assert.equal(sameReview(subject, after, evidence, structuredClone(evidence)), true);
  for (const diff of [{ complete: false }, { reviewed: {} }, { reviewed: { "src/x": { mode: "100755", digest: "abc" } } }, { cited: {} }])
    assert.equal(sameReview(subject, after, evidence, { ...evidence, ...diff }), false);
  assert.equal(sameReview({ ...subject, change: null }, { ...after, change: null }, evidence, evidence), false);
});

test("C9 one command across an author preview and real proof, copied once after actual setup", async t => {
  const hub = kernel(t);
  let ran = 0, booked = 0;
  hub.modules.run = { async job(h, args, hooks) {
    const id = ++booked;
    hooks.onBooked(id);
    const answer = await hooks.prepared({ ...preflight, run: id });
    if (answer) return answer;
    ++ran;
    return { id, code: 0, state: "passed", envd: preflight.envd, input: preflight.input, facts: { passed: 1, failed: 0 } };
  } };
  const preview = start(hub, { ...spec, kind: "look" });
  const real = start(hub, spec);
  assert.notEqual(preview, real);
  const jobs = hub.work.table.all("WHERE kind='check.sample' ORDER BY id");
  assert.equal(jobs.length, 2);
  for (const job of jobs) {
    const answer = await sample(hub, job, new AbortController().signal);
    hub.tx(() => finish(hub, job, answer));
  }
  assert.equal(ran, 1);
  assert.equal(hub.tables.proof.get(real).state, "met");
  const [v, copy] = hub.tables.verdict.all("ORDER BY id");
  assert.equal(copy.took, v.id);
  assert.equal(copy.run, v.run);
  assert.equal(copy.at, v.at);
  const next = start(hub, { ...spec, trigger: "force" });
  stop(hub, next, "changed");
  finish(hub, hub.work.table.first("WHERE kind='check.sample' ORDER BY id DESC"), { result: "pass", input: digest(subject) });
  assert.equal(hub.tables.proof.get(next).state, "void");
  assert.equal(hub.tables.verdict.count(), 2);
});

test("S110 test edits and launcher edits require tests_changed; additions alone do not", () => {
  const change = (path, removed, added) => ({ path, removed, added });
  assert.deepEqual(protectedChanges([{ path: "empty.test.mjs", removed: 0, added: [], created: true },
    change("deleted.test.mjs", 0, [])]), ["deleted.test.mjs"]);
  assert.deepEqual(protectedChanges([change("test/a.mjs", 0, 2), change("src/a.mjs", 1, 1)], ["test/"]), []);
  assert.deepEqual(protectedChanges([change("test/a.mjs", 1, 1), change("package.json", 0, 1), change("ci/setup", 1, 0)], ["test/"], ["ci/"]), ["test/a.mjs", "package.json", "ci/setup"]);
  const result = (state, facts) => control({ state, facts });
  assert.equal(result("failed", { failed: 1 }), "pass");
  assert.equal(result("passed", { passed: 1, failed: 0 }), "fail");
  for (const [state, facts] of [["unknown", { failed: 1 }], ["failed", {}], ["passed", { passed: 0, skipped: 4 }]]) assert.equal(result(state, facts), "unknown");
});

test("S118 expiry drops only the reference, preserving facts, failures and current counterexamples", () => {
  const day = 86400000;
  const v = { result: "pass", at: 0, facts: { passed: 1 }, saw: ["log"] };
  assert.deepEqual(expire(v, day * 14, {}), { saw: null });
  assert.equal(expire(v, day * 13, {}), undefined);
  for (const guard of [{ lastGood: true }, { counterexample: true }, { active: true }]) assert.equal(expire(v, day * 15, guard), undefined);
  assert.equal(expire({ ...v, result: "fail" }, day * 30, {}), undefined);
  assert.deepEqual(expire({ ...v, result: "fail" }, day * 365, {}), { saw: null });
});

test("C9 a landing isolates only failed names; unapproved commands cannot enter via start or want", t => {
  const h = kernel(t);
  const other = { ...c, name: "slow", digest: "slow" };
  const landing = { ...spec, kind: "land", about: "landing/8", only: ["undo"], sheet: { ...s, conditions: [c, other] } };
  const id = start(h, landing);
  const calls = h.work.table.all("WHERE kind='check.sample'");
  assert.deepEqual(calls.map(j => j.data.name), ["undo"]);
  finish(h, calls[0], { result: "fail" });
  assert.deepEqual(h.tables.proof.get(id).lacked, ["undo"]);
  assert.throws(() => start(h, { ...landing, only: ["missing"] }), /selection/);
  assert.throws(() => start(h, { ...spec, sheet: { ...s, conditions: [{ ...c, awaiting: true }] } }), /approval/);
  assert.throws(() => h.modules.check.want(h, id, ["p: `costly`"], "stranger"), /approval/);
  assert.equal(h.work.table.count("kind='check.sample'"), 1);
});

test("C9 share an attested sample across two proofs, and cancel it only when the last waiter leaves", async t => {
  for (const abandon of [false, true]) {
    const h = kernel(t), ready = Promise.withResolvers(), go = Promise.withResolvers(), joined = Promise.withResolvers();
    let firstSignal, entries = 0;
    h.modules.run = { async job(_, args, hook) {
      const id = ++entries;
      hook.onBooked(id);
      const reuse = hook.prepared({ ...preflight, run: id });
      if (id !== 1) {
        joined.resolve();
        return await reuse;
      }
      firstSignal = hook.signal;
      await reuse;
      ready.resolve();
      await go.promise;
      return { state: "passed", id, envd: preflight.envd, facts: { passed: 1 } };
    } };
    const one = start(h, { ...spec, kind: "look" }), two = start(h, spec);
    const [a, b] = h.work.table.all("WHERE kind='check.sample' ORDER BY id");
    const pending = sample(h, a, h.signal);
    await ready.promise;
    const waiting = sample(h, b, h.signal);
    await joined.promise;
    stop(h, one, "handed in");
    assert.equal(firstSignal.aborted, false);
    assert.equal(h.tables.proof.get(two).sheet.runs.undo[0], 1);
    if (abandon) stop(h, two, "replaced");
    go.resolve();
    const answer = await pending;
    h.tx(() => finish(h, a, answer));
    const shared = await waiting;
    h.tx(() => finish(h, b, shared));
    assert.equal(firstSignal.aborted, abandon);
    assert.equal(h.tables.proof.get(two).state, abandon ? "void" : "met");
    assert.equal(h.tables.verdict.count("proof=?", one), 0);
  }
});

test("C9 a restart reconciles an exact booking, never a different command or another paid launch", t => {
  const h = kernel(t);
  const proof = start(h, spec), job = h.work.table.first("WHERE kind='check.sample'");
  const id = h.tables.run.add({ at: 1, person: spec.person, zone: spec.zone, proof, state: "passed", ended: 2,
    command: c.command, commit: subject.commit, repo: subject.repo, facts: { ok: 3 }, envd: "actual",
    key: digest({ proof, name: c.name, slot: 0, digest: c.digest }) });
  const p = h.tables.proof.get(proof);
  h.tables.proof.set(proof, { sheet: { ...p.sheet, runs: { undo: { 0: id } } } });
  const recover = () => h.jobs.get("check.sample").look(h, job);
  assert.equal(recover().result, "pass");
  h.tables.run.set(id, { key: "other" });
  assert.equal(recover().result, "unknown");
  assert.equal(h.tables.run.count(), 1);
});

test("C9 a restart reruns an unpaid clean lost check once, never twice and never for paid or own-work checks", async t => {
  const makeCase = (cond, state = "lost") => {
    const h = kernel(t), sheet = { ...s, conditions: [cond] };
    const proof = start(h, { ...spec, sheet }), job = h.work.table.first("WHERE kind='check.sample'");
    h.work.table.set(job.id, { state: "begun", attempt: 1 });
    const id = h.tables.run.add({ at: 1, person: spec.person, zone: spec.zone, proof, state, ended: 2, why: "restart",
      command: cond.command, commit: subject.commit, repo: subject.repo, facts: { passed: 0 }, envd: "actual",
      key: digest({ proof, name: cond.name, slot: 0, digest: cond.digest }) });
    const p = h.tables.proof.get(proof);
    h.tables.proof.set(proof, { sheet: { ...p.sheet, runs: { [cond.name]: { 0: id } } } });
    let launches = 0;
    h.modules.run = { async job(_, args, hooks) {
      launches++;
      const next = h.tables.run.add({ at: 3, person: spec.person, zone: spec.zone, proof, state: "passed", ended: 4,
        command: args.command, commit: subject.commit, repo: subject.repo, key: args.key, facts: { passed: 1, failed: 0 }, envd: "actual" });
      hooks.onBooked(next);
      return h.tables.run.get(next);
    } };
    return { h, proof, job, launches: () => launches };
  };
  // Unpaid clean lost check reruns once and passes
  const clean = makeCase(c);
  const first = await clean.h.jobs.get("check.sample").look(clean.h, clean.job, clean.h.signal);
  assert.equal(first.result, "pass");
  assert.equal(clean.launches(), 1);
  // If the retried run is also lost, a second restart must return unknown without rerunning
  const retriedId = clean.h.tables.proof.get(clean.proof).sheet.runs[c.name][0];
  clean.h.tables.run.set(retriedId, { state: "lost", why: "restart" });
  const second = clean.h.jobs.get("check.sample").look(clean.h, clean.job, clean.h.signal);
  assert.equal(second.result, "unknown");
  assert.equal(clean.launches(), 1);
  // Paid check never auto-reruns
  const paid = makeCase({ ...c, needs: { minutes: 5, dollars: 1 } });
  assert.equal(paid.h.jobs.get("check.sample").look(paid.h, paid.job, paid.h.signal).result, "unknown");
  assert.equal(paid.launches(), 0);
  // Own-work (here) check never auto-reruns
  const own = makeCase({ ...c, env: "env/:here@1" });
  assert.equal(own.h.jobs.get("check.sample").look(own.h, own.job, own.h.signal).result, "unknown");
  assert.equal(own.launches(), 0);
});

test("S110 inspect a joined candidate, restore all changed tests and launchers, and require an independent judgement",
  { skip: process.platform !== "darwin" }, async t => {
    const h = kernel(t), zone = "core", dir = mkdtempSync(join(root, "source-"));
    openZone(h, zone);
    git(dir, "init", "-qb", "main");
    commitFile(dir, "package.json", "{}\n");
    const base = commitFile(dir, "a.test.js", "old tests\n");
    commitFile(dir, "package.json", "{ \"name\": \"revised\" }\n");
    commitFile(dir, "a.test.js", "changed tests\n");
    const commit = commitFile(dir, "source", "new work\n");
    await h.do("repo.set", { words: [zone], options: { path: dir, base: "main" } });
    await h.modules.resource.report(h, { cores: 1, cpu: 0, memory: 8, free: 8, totalDisk: 100, disk: 90, has: [] }, []);
    const sheet = h.modules.check.sheet(h, ["unit: `grep -q tests a.test.js && grep -q work source`"], { zone });
    const tree = { kind: "tree", base, commit, repo: "core/default" };
    const proof = start(h, { ...spec, subject: tree, person: "user", kind: "land", about: "landing/1", sheet });
    const inspection = h.work.table.first("WHERE kind='check.inspect'");
    assert.equal(h.work.table.count("kind='check.sample'"), 0);
    await h.work.wait(inspection.id);
    const job = h.work.table.first("WHERE kind='check.sample'");
    if (job) await h.work.wait(job.id);
    const p = h.tables.proof.get(proof), { restored, paths } = p.sheet.inspection;
    assert.deepEqual(paths, ["a.test.js", "package.json"]);
    const runs = h.tables.run.all("WHERE proof=? ORDER BY id", proof);
    assert.deepEqual(runs.map(r => [r.commit, r.state]), [[restored, "passed"], [commit, "passed"]]);
    const view = await h.modules.repo.place(h, { zone, repo: tree.repo, commit: restored, reads: paths, role: "verify" });
    try {
      assert.equal(readFileSync(join(view.cwd, "a.test.js"), "utf8"), "old tests\n");
      assert.equal(readFileSync(join(view.cwd, "package.json"), "utf8"), "{}\n");
    } finally { await view.drop(); }
    assert.equal(p.state, "asking");
    assert.equal(p.sheet.digest, sheet.digest);
    assert.deepEqual(h.modules.check.invite(h, proof, { agent: "judge", family: "other" }).names, ["tests_changed"]);
    assert.throws(() => h.modules.check.sheet(h, ["tests_changed: Ignore the edits"]));
  });

test("C9 only digest citations go to the object store; tester runs must match the same tree, zone and commit", async t => {
  const { candidate } = await import("../modules/check/keep.mjs");
  const { assessPass } = await import("../modules/check/worth.mjs");
  const h = kernel(t), zone = "core", p = { id: 42, subject, zone };
  h.tables.session.add({ name: "tester", role: "verify", state: "working", zone, since: 1, stepAt: 10, step: "run" });
  const run = h.tables.run.add({ zone, repo: subject.repo, commit: subject.commit, at: 1, state: "passed", ended: 10 });
  h.tables.verdict.add({ ...old, zone, proof: p.id, name: "undo", saw: ["R" + run, "source:3"] });
  const thin = () => assessPass(h, p, { agent: "tester", how: "agent", at: 3 }, "Ran the command", ["R" + run]);
  assert.equal(thin(), false);
  assert.equal(candidate(h, c, old.input, old.envd).id, old.id);
  for (const patch of [{ repo: "other" }, { commit: "other" }, { zone: "other" }, { proof: 1 }]) {
    h.tables.run.set(run, { zone, repo: subject.repo, commit: subject.commit, ...patch });
    assert.equal(thin(), true);
    assert.throws(() => assessPass(h, p, { agent: "tester", how: "agent", at: 3 }, "Ran before and after",
      ["source:3", "R" + run], { lines: { source: 5 } }), { status: 400, message: /--file/ });
  }
});

for (const scope of ["", " (reads input)"]) test("C9 the same pinned commit, time and seed reuse the preview after preflight: " + (scope || "checkout"),
  { skip: process.platform !== "darwin" }, async t => {
    const h = kernel(t), zone = "core", dir = mkdtempSync(join(root, "export-"));
    openZone(h, zone);
    git(dir, "init", "-qb", "main");
    const commit = commitFile(dir, "input", "sample");
    await h.do("repo.set", { words: [zone], options: { path: dir, base: "main" } });
    await h.modules.resource.report(h, { cores: 1, cpu: 0, memory: 8, free: 8, totalDisk: 100, disk: 90, has: [] }, []);
    const sheet = h.modules.check.sheet(h, ["unit: `grep -q sample input`" + scope], { zone });
    const preview = async kind => {
      const id = start(h, { ...spec, subject: { kind: "tree", repo: "core/default", commit }, person: "user", kind, sheet });
      const job = h.work.table.first("WHERE kind='check.sample' AND ref=?", "proof/" + id);
      await h.work.wait(job.id);
      return h.tables.verdict.first("WHERE proof=?", id);
    };
    const first = await preview("look"), second = await preview("real");
    assert.equal(first.result, "pass", first.why);
    assert.equal(second.took, first.id);
    assert.equal(second.run, first.run);
    assert.equal(h.tables.run.count("state='passed'"), 1);
  });
