import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { local } from "../core/rights.mjs";
import { kernel } from "./kernel.mjs";
import { add, allow, change, approval, drop, report, advance, touched } from "../modules/check/registry.mjs";
import { registered } from "../modules/check/sheet.mjs";
import { observe, figures, fisher, compare, retry } from "../modules/check/steady.mjs";

const day = 86400000;
const run = (n, result = "pass", commit = "tip") => ({ run: n, seed: n, result, input: "x", commit, envd: "env", digest: "v1", at: day + n });
const row = { id: 4, zone: "core", name: "undo", version: 1, digest: "v1", state: "new", allowed: { version: 1 }, incidents: [], runs: 0, flips: 0 };

test("C9 three consecutive independent executions; reset on unknown, different input, seed reuse or a copy", () => {
  const after = samples => samples.reduce((r, sample) => ({ ...r, ...observe(r, sample) }), row);
  const first = [run(1), run(2)];
  for (const third of [run(2), run(3, "unknown"), run(3, "fail"), { ...run(3), took: 1 }, { ...run(3), seed: 2 },
    { ...run(3), input: "other" }, { ...run(3), digest: "old" }, { ...run(3), envd: "changed" }])
    assert.equal(after([...first, third]).state, "new");
  assert.equal(after([...first, run(3)]).state, "on");
  assert.equal(after([...first, run(3, "unknown"), run(4), run(5)]).state, "new");
});

test("S111 three incidents in a week set a check aside; twenty consecutive independent passes restore it", () => {
  let check = { ...row, state: "on" };
  const apply = sample => { check = { ...check, ...observe(check, sample) }; };
  for (let i = 1; i <= 3; ++i) apply({ ...run(i), flip: true });
  assert.equal(check.state, "aside");
  assert.equal(check.until, day * 31 + 3);
  for (let i = 4; i <= 22; ++i) apply(run(i));
  assert.equal(check.state, "aside");
  apply(run(23, "unknown"));
  for (let i = 24; i <= 42; ++i) apply(run(i));
  assert.equal(check.state, "aside");
  apply(run(43));
  assert.equal(check.state, "on");
  assert.equal(check.until, null);
});

test("S111 Fisher uses the greater tail, never credits an unresolved flip or a red trunk", async () => {
  assert.ok(Math.abs(fisher(1, 2, 0, 10) - 1 / 6) < 1e-10);
  assert.ok(Math.abs(fisher(3, 4, 1, 24) - 0.00474) < 0.0001);
  const green = Array.from({ length: 24 }, (_, i) => run(i + 5));
  const flip = [run(1, "fail", "branch"), run(2, "pass", "branch")];
  assert.equal(compare(flip, green.slice(0, 10)), "undecided");
  assert.equal(compare(flip, green, true), "shaky");
  assert.equal(compare([...flip, run(3, "fail", "branch"), run(4, "fail", "branch")], green), "made shaky");
  assert.equal(compare([...flip, ...flip, ...flip, ...flip], green), "undecided");
  const red = [run(1, "fail", "branch"), run(2, "fail", "branch")];
  assert.equal(compare(red, [run(3, "fail")]), "trunk red");
  assert.equal(compare(red, [run(3, "pass")]), "real");
  assert.equal(compare(red, [{ ...run(3), envd: "other" }]), "undecided");
  let retries = 0;
  const execute = async tip => { ++retries; return run(10 + retries, "fail", tip); };
  assert.equal(await retry({ ...row, needs: { dollars: 1 } }, [red[0]], [], "tip", execute), "undecided");
  assert.equal(retries, 0);
  assert.equal(await retry(row, [red[0]], [], "tip", execute), "trunk red");
  assert.equal(retries, 2);
});

test("C14 a figure uses a machine's last ten good trunk points, at least five; zero has no relative noise", () => {
  const samples = [10, 12, 16, 18, 100].map((p95, i) => ({ ...run(i), machineClass: "cpu", facts: { p95, zero: 0 } }));
  samples.push({ ...run(6), machineClass: "other", facts: { p95: 1000 } });
  assert.deepEqual(figures(samples.slice(1), "cpu"), { was: {}, noise: {} });
  const f = figures(samples, "cpu");
  assert.equal(f.was.p95, 16);
  assert.equal(f.noise.p95, 1.48 * 4 / 16);
  assert.equal(f.noise.zero, undefined);
});

test("C9 the first-failure control applies to the awaited change, not future trunk checks", t => {
  const h = kernel(t);
  const { id } = add(h, { zone: "core", condition: "unit: `run` (first fails)", awaits: "T12" }, local);
  const line = () => registered(h.tables.checks.get(id));
  const approvedDigest = line().digest;
  assert.ok(line().first);
  advance(h, "T12");
  assert.ok(!line().first);
  assert.equal(line().digest, approvedDigest);
});

test("S110 a changed proposal never disables the old approved check or reuses its consent", t => {
  const h = kernel(t);
  h.tables.repo.add({ id: "core/default", name: "default", store_id: "store", zone: "core", trunk_tip: "tip", updated: h.now() });
  const owner = { role: "user", name: "owner", person: "owner" }, other = local;
  const { id } = add(h, { zone: "core", condition: "unit: `run`", covers: ["src/"], code: ["tests/"], awaits: "T12" }, owner);
  const current = () => h.tables.checks.get(id);
  assert.equal(current().state, "ahead");
  assert.deepEqual(touched(h, "core", ["src/a"]), []);
  advance(h, "T12");
  assert.equal(current().state, "new");
  const accept = () => allow(h, { id: [id] }, { ...other, intent: approval(h, { id: [id] }) });
  accept();
  for (let i = 1; i <= 3; ++i) report(h, id, { ...run(i), digest: current().digest });
  assert.equal(touched(h, "core", ["src/a"])[0].turn, "land");
  assert.deepEqual(touched(h, "core", ["src2/a"]), []);
  assert.throws(() => change(h, { id, command: "self" }, owner));
  change(h, { id, command: "run other", covers: ["doc/"] }, other);
  const old = approval(h, { id: [id] });
  change(h, { id, command: "run again" }, other);
  assert.throws(() => allow(h, { id: [id] }, { ...owner, intent: old }), /changed/);
  assert.equal(current().command, "run");
  accept();
  assert.equal(current().version, 1);
  for (let i = 4; i <= 6; ++i) report(h, id, { ...run(i), digest: current().pending.definition.digest, version: 2 });
  assert.equal(current().command, "run again");
  assert.equal(current().version, 2);
  drop(h, { id, why: "replaced" }, owner);
  assert.equal(current().state, "off");
});

test("C9 C14 a landing releases approved trials and a foreign push runs covered guards only once", t => {
  const h = kernel(t), zone = "core", repo = "core/default";
  h.tables.repo.add({ id: repo, name: "default", store_id: "store", zone, trunk_tip: "tip", updated: h.now() });
  const register = (name, opts = {}, suffix = "") => {
    const { id } = add(h, { zone, condition: name + ": `test`" + suffix, covers: ["src/"], ...opts }, local);
    allow(h, { id }, { ...local, intent: approval(h, { id }) });
    if (!opts.awaits) for (let i = 1; i <= 3; ++i) report(h, id, { ...run(i), digest: h.tables.checks.get(id).digest });
    return id;
  };
  const guard = register("guard"), later = register("later", { when: "behind" });
  const clock = register("hourly", { every: 3600000 }), ahead = register("future", { awaits: "T12" });
  register("paid", {}, " (1 dollars)");
  register("manual", { when: "ask" });
  let mark = h.tables.proof.count();
  const send = (kind, commit, files = ["src/main"]) => h.emit(kind, { ref: "task/T12", zone, data: { repo, commit, files } });
  send("repo.landed", "tip");
  assert.equal(h.tables.checks.get(ahead).state, "new");
  assert.equal(h.tables.checks.get(clock).dirty, 1);
  const requests = () => h.work.table.all("WHERE kind='check.sample' ORDER BY id")
    .filter(j => j.data.proof > mark).map(j => h.tables.proof.get(j.data.proof)).map(p => [p.about, p.kind, p.subject.commit]);
  assert.deepEqual(requests().filter(r => r[1] === "trial"), Array(3).fill(["check/" + ahead, "trial", "tip"]));
  assert.deepEqual(requests().filter(r => r[1] === "behind"), [["check/" + later, "behind", "tip"]]);
  mark = h.tables.proof.count();
  send("repo.moved", "external", ["docs/page"]);
  send("repo.moved", "external");
  send("repo.moved", "external");
  assert.deepEqual(requests(), [guard, later].map(id => ["check/" + id, "behind", "external"]));
});

test("S111 retry once with a fresh seed, remember a flip, and never relaunch on repeat or for paid work", async t => {
  const h = kernel(t), zone = "core";
  const { id } = add(h, { zone, condition: "unit: `test`" }, local);
  h.tables.checks.set(id, { state: "on", allowed: approval(h, { id })[0] });
  const sheet = h.modules.check.sheet(h, ["check: unit"], { zone });
  const subject = { kind: "tree", repo: "core/default", commit: "joined" };
  const proof = h.modules.check.startProof(h, { kind: "land", zone, subject, person: "user", sheet, about: "landing/1" });
  const p = h.tables.proof.get(proof), [c] = sheet.conditions;
  const insert = (commit, seed, state, key) => h.tables.run.add({ proof, zone, person: p.person, at: 1, ended: 2,
    check: id, envd: "one", repo: subject.repo, commit, state, seed, key });
  const failed = insert("joined", 10, "failed");
  h.modules.check.record(h, p, c, { how: "command", result: "fail", run: failed, envd: "one" });
  h.modules.check.decide(h, proof);
  const calls = [];
  h.modules.run = { job: async (_, args) => {
    calls.push(args.subject.commit);
    assert.equal(args.times, 1);
    assert.equal(args.person, "user");
    assert.equal(args.needs.dollars ?? 0, 0);
    return h.tables.run.get(insert(args.subject.commit, 11, "passed", args.key));
  } };
  const retry = () => h.modules.check.again(h, proof, id, { joined: "joined", tip: "main" });
  assert.equal(await retry(), "undecided");
  assert.equal(await retry(), "undecided");
  assert.deepEqual(calls, ["joined"]);
  assert.deepEqual(h.tables.verdict.first("WHERE proof=? AND run=?", proof, failed).facts.comparison,
    { branch: { failed: 1, total: 2 }, trunk: { failed: 0, total: 0 } });
  assert.equal(h.tables.checks.get(id).incidents.length, 1);
  assert.equal(h.events.count("kind='check.shaky'"), 1);
  h.tables.checks.set(id, { needs: { dollars: 1 } });
  assert.equal(await retry(), "undecided");
  assert.deepEqual(calls, ["joined"]);
});

test("C14 only matching machine and approved trunk observations contribute live baseline facts", t => {
  const h = kernel(t), zone = "core", subject = { kind: "tree", repo: "core/default", commit: "tip" };
  const { id } = add(h, { zone, condition: "speed: `measure`" }, local);
  h.tables.checks.set(id, { state: "on", allowed: approval(h, { id })[0] });
  const sheet = h.modules.check.sheet(h, ["check: speed"], { zone });
  const record = (seed, machine, kind, p95) => {
    const proof = h.modules.check.startProof(h, { kind, zone, subject, person: "user", sheet, about: "check/" + id, trigger: String(seed) });
    const p = h.tables.proof.get(proof);
    const run = h.tables.run.add({ proof, zone, at: 1, ended: 2, state: "passed", seed, machine, envd: "one" });
    h.modules.check.record(h, p, sheet.conditions[0], { how: "command", result: "pass", run, envd: "one", facts: { p95 } });
    h.modules.check.decide(h, proof);
    return h.modules.check.facts(h, proof).speed;
  };
  for (let seed = 1; seed <= 5; seed++) record(seed, "bench", "scheduled", 2 * seed);
  record(6, "other", "behind", 1000);
  record(7, "bench", "look", 1000);
  const speed = record(8, "bench", "scheduled", 9);
  assert.equal(speed.was.p95, 6);
  assert.equal(speed.noise.p95, 1.48 * 2 / 6);
});

test("S110 landing records task-only commands as new, never as a zone-wide authorization", t => {
  const h = kernel(t), zone = "core";
  const sheet = h.modules.check.sheet(h, ["unit: `test`"], { zone });
  const task = h.modules.task.add(h, { zone, title: "Check this change", person: "user", spec: { sheet, areas: ["src/"] } }, "user");
  const land = () => h.emit("repo.landed", { zone, ref: "task/" + task.id, data: { commit: "tip", repo: "core/default", files: ["src/a"] } });
  land();
  land();
  const checks = h.tables.checks.all("WHERE made=?", "task/T" + task.number);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].state, "new");
  assert.equal(checks[0].allowed, null);
  assert.deepEqual(checks[0].covers, ["src/"]);
  assert.equal(h.work.table.count("kind='check.sample'"), 0);
});

test("C9 a pending edit cannot activate an ahead check; paths stay relative in every revision", t => {
  const h = kernel(t), zone = "core", args = { zone, condition: "future: `test`", awaits: "T12" };
  const { id } = add(h, args, local);
  change(h, { id, command: "test again" }, local);
  allow(h, { id }, { ...local, intent: approval(h, { id }) });
  const { digest } = h.tables.checks.get(id).pending.definition;
  for (let i = 1; i <= 3; i++) report(h, id, { ...run(i), digest, version: 2 });
  assert.equal(h.tables.checks.get(id).state, "ahead");
});

test("C9 check paths stay relative on creation and every revision", t => {
  const h = kernel(t), args = { zone: "core", condition: "future: `test`" };
  const { id } = add(h, args, local);
  for (const key of ["covers", "code"]) for (const path of ["../escape", "/absolute", "C:\\root", "src/../../escape"]) {
    assert.throws(() => change(h, { id, [key]: [path] }, local), /path/);
    assert.throws(() => add(h, { ...args, [key]: [path] }, local), /path/);
  }
});

test("C14 S111 a new red sends one notice, an aside check opens one dated fix and retirement explains lost coverage", t => {
  const h = kernel(t), zone = "core";
  h.tables.zone.add({ id: zone, title: zone, opened: 1 });
  const { id } = add(h, { zone, condition: "guard: `test`", covers: ["src/"] }, local);
  h.tables.checks.set(id, { state: "on", allowed: approval(h, { id })[0] });
  const check = () => h.tables.checks.get(id);
  let now = h.now();
  h.now = () => now;
  const apply = (run, result, flip = false) => report(h, id, { run, seed: run, result, flip, at: now, commit: "main", envd: "one",
    input: "tree", digest: check().digest });
  apply(1, "fail");
  apply(2, "fail");
  assert.equal(h.events.count("kind='check.turned'"), 1);
  assert.equal(h.tables.message.count(), 1);
  for (let i = 3; i <= 5; ++i) apply(i, "pass", true);
  assert.equal(check().state, "aside");
  const fixes = h.tables.task.all("WHERE kind='fix'");
  assert.equal(fixes.length, 1);
  assert.equal(fixes[0].due, now + 7 * day);
  now = check().until;
  h.tx(() => h.due.get("check.aside").run(h, check()));
  assert.equal(check().state, "off");
  assert.ok(h.tables.message.all().some(row => row.text?.includes("src/")));
});

test("S110 a changed awaiting task does not silently admit a pending revision", t => {
  const h = kernel(t), zone = "core";
  h.tables.repo.add({ id: "core/default", name: "default", zone, store_id: "store", trunk_tip: "tip", updated: h.now() });
  const { id } = add(h, { zone, condition: "awaiting: `test`" }, local);
  change(h, { id, command: "test changed", awaits: "T17" }, local);
  allow(h, { id }, { ...local, intent: approval(h, { id }) });
  const { digest } = h.tables.checks.get(id).pending.definition;
  for (let i = 1; i <= 3; i++) report(h, id, { ...run(i), digest, version: 2 });
  assert.equal(h.tables.checks.get(id).version, 1);
  assert.equal(h.work.table.count("kind='check.sample'"), 0);
  h.emit("repo.landed", { zone, ref: "task/T17", data: { commit: "tip", repo: "core/default", files: ["src"] } });
  assert.equal(h.work.table.count("kind='check.sample'"), 3);
});

test("C9 S110 an approved ahead command belongs only to its awaited task and a withdrawn grant cannot launch", async t => {
  const h = kernel(t), zone = "core";
  const task = h.modules.task.add(h, { id: "build", zone, title: "Build the feature", person: "user" }, "user");
  const check = h.modules.check;
  const { id } = add(h, { zone, condition: "guard: `test`", awaits: task.id }, local);
  allow(h, { id }, { ...local, intent: approval(h, { id }) });
  const proof = check.startProof(h, { kind: "real", person: "user", by: "author", about: "task/T" + task.number,
    zone, subject: { kind: "entry", place: "core:/doc", version: 1 }, sheet: check.sheet(h, ["clear: A choice"]) });
  assert.equal(h.tables.proof.get(proof).state, "running");
  assert.equal(touched(h, zone, ["file"]).length, 0);
  const job = h.work.table.first("WHERE kind='check.sample'");
  drop(h, { id, why: "withdrawn" }, local);
  const result = await h.work.wait(job.id);
  assert.equal(result.result, "unknown");
  assert.match(result.why, /approval/);
  assert.equal(h.tables.run.count(), 0);
});

test("C9 losing every declared test file retires that version only while its tip is current", async t => {
  const h = kernel(t), zone = "core", repo = "core/default";
  h.tables.zone.add({ id: zone, title: zone, opened: 1 });
  h.tables.repo.add({ id: repo, name: "default", zone, store_id: "store", trunk_tip: "new", updated: h.now() });
  const { id } = add(h, { zone, condition: "files: `test`", covers: ["src"], code: ["tests"] }, local);
  h.tables.checks.set(id, { state: "on", allowed: approval(h, { id })[0] });
  h.modules.repo = { ...h.modules.repo, input: (_, { commit, paths }) => paths.length && commit === "old" ? "tests" : "empty" };
  const moved = async commit => {
    h.emit("repo.moved", { zone, ref: "repo/" + repo, data: { repo, commit, files: ["tests/last"] } });
    const job = h.work.table.first("WHERE kind='check.code'");
    if (job) await h.work.wait(job.id);
    return h.tables.checks.get(id).state;
  };
  assert.equal(await moved("old"), "on");
  assert.equal(await moved("new"), "off");
});

test("S110 (#36912) author lead agent cannot edit its own active or aside check, while another lead or human owner can", async t => {
  const h = kernel(t), zone = "core";
  h.tables.zone.add({ id: zone, title: "Core", opened: 1 });
  h.tables.session.add({ name: "lead-agent-1", person: "user", role: "lead", zone, harness: "play", model: "play", state: "working", since: h.now() });
  h.tables.post.add({ session: "lead-agent-1", zone, role: "lead", state: "held", since: h.now(), person: "user" });
  h.tables.session.add({ name: "lead-agent-2", person: "user", role: "lead", zone, harness: "play", model: "play", state: "working", since: h.now() });
  h.tables.post.add({ session: "lead-agent-2", zone, role: "lead", state: "held", since: h.now(), person: "user" });
  h.tables.person.add({ id: "alice", salt: "test", at: h.now() });
  h.tables.granted.add({ person: "alice", zone, level: 4, by: "user", at: h.now() });
  const lead1 = { name: "lead-agent-1", person: "user", role: "lead", zone, trust: "swarm" };
  const lead2 = { name: "lead-agent-2", person: "user", role: "lead", zone, trust: "swarm" };
  const alice = { name: "alice", person: "alice", role: "member", trust: "member", proof: "device" };

  const { id } = add(h, { zone, condition: "guard: `node --test` (read tests)" }, lead1);
  // Draft check ("new") may still be edited by its author.
  const draftEdit = change(h, { id, command: "node --test --grep unit" }, lead1);
  assert.equal(draftEdit.version, 2);
  h.tables.checks.set(id, { pending: null });
  allow(h, { id }, { ...local, intent: approval(h, { id }) });
  h.tables.checks.set(id, { state: "on" });

  // Active ("on") and "aside" checks refuse edits from their own author lead agent (403).
  assert.throws(() => change(h, { id, command: "true" }, lead1), { status: 403, error: "right", message: /Ask another lead to edit this check/ });
  await assert.rejects(h.do("check.set", { words: ["C" + id], options: { command: "true" } }, lead1),
    { status: 403, error: "right", message: /Ask another lead to edit this check/ });
  assert.equal(h.tables.checks.get(id).pending, null);

  h.tables.checks.set(id, { state: "aside" });
  assert.throws(() => change(h, { id, command: "true" }, lead1), { status: 403, error: "right", message: /Ask another lead to edit this check/ });
  assert.equal(h.tables.checks.get(id).pending, null);

  // An independent lead agent may stage a pending revision, but still cannot approve its own proposal.
  h.tables.checks.set(id, { state: "on" });
  const staged = change(h, { id, command: "node --test --strict" }, lead2);
  assert.equal(staged.version, 2);
  assert.equal(h.tables.checks.get(id).command, "node --test");
  assert.equal(h.tables.checks.get(id).pending.definition.command, "node --test --strict");
  assert.throws(() => allow(h, { id }, { ...lead2, intent: approval(h, { id }) }), { status: 403, error: "right" });

  // Human owner and human zone lead may edit their own active and aside checks (staged in pending).
  for (const [human, name] of [[local, "human_owner"], [alice, "human_member"]]) {
    const { id: hid } = add(h, { zone, condition: name + ": `true`" }, human);
    allow(h, { id: hid }, { ...human, intent: approval(h, { id: hid }) });
    h.tables.checks.set(hid, { state: "on" });
    assert.equal(change(h, { id: hid, command: "false" }, human).version, 2);
    assert.equal(h.tables.checks.get(hid).pending.definition.command, "false");
    h.tables.checks.set(hid, { state: "aside", pending: null });
    assert.equal(change(h, { id: hid, command: "echo ok" }, human).version, 2);
    assert.equal(h.tables.checks.get(hid).pending.definition.command, "echo ok");
  }
});

test("S110 (#36940 M1) author lead agent cannot retire its own active or aside check via check.drop, while independent lead, human, or hub can", async t => {
  const { zhError } = await import("../surface/zh.mjs");
  const h = kernel(t), zone = "core";
  h.tables.zone.add({ id: zone, title: "Core", opened: 1 });
  h.tables.session.add({ name: "lead-agent-1", person: "user", role: "lead", zone, harness: "claude", model: "claude-opus-5-6", family: "claude", state: "working", since: h.now() });
  h.tables.post.add({ session: "lead-agent-1", zone, role: "lead", state: "held", since: h.now(), person: "user" });
  h.tables.session.add({ name: "lead-agent-2", person: "user", role: "lead", zone, harness: "gemini", model: "gemini-3-pro", family: "gemini", state: "working", since: h.now() });
  h.tables.post.add({ session: "lead-agent-2", zone, role: "lead", state: "held", since: h.now(), person: "user" });
  h.tables.person.add({ id: "alice", salt: "test", at: h.now() });
  h.tables.granted.add({ person: "alice", zone, level: 4, by: "user", at: h.now() });
  const lead1 = { name: "lead-agent-1", person: "user", role: "lead", zone, trust: "swarm" };
  const lead2 = { name: "lead-agent-2", person: "user", role: "lead", zone, trust: "swarm" };
  const alice = { name: "alice", person: "alice", role: "member", trust: "member", proof: "device" };

  // Draft check ("new") may still be retired by its author agent.
  const { id: draftId } = add(h, { zone, condition: "draft_guard: `true`", covers: ["src"] }, lead1);
  await h.do("check.drop", { args: { id: "C" + draftId, why: "discard draft" } }, lead1);
  assert.equal(h.tables.checks.get(draftId).state, "off");

  // Active ("on") and "aside" checks refuse check.drop from their author lead agent and remain in touched().
  const { id } = add(h, { zone, condition: "guard: `node --test` (read tests)", covers: ["src"] }, lead1);
  allow(h, { id }, { ...local, intent: approval(h, { id }) });
  h.tables.checks.set(id, { state: "on" });
  assert.deepEqual(touched(h, zone, ["src/a.mjs"]).map(c => c.id), [id]);
  await assert.rejects(
    h.do("check.drop", { args: { id: "C" + id, why: "author disabling own gate" } }, lead1),
    { status: 403, error: "right", message: /Ask another lead to retire this check/ }
  );
  assert.equal(h.tables.checks.get(id).state, "on");
  assert.deepEqual(touched(h, zone, ["src/a.mjs"]).map(c => c.id), [id]);

  h.tables.checks.set(id, { state: "aside" });
  assert.throws(
    () => drop(h, { id, why: "author dropping aside check" }, lead1),
    { status: 403, error: "right", message: /Ask another lead to retire this check/ }
  );
  assert.equal(h.tables.checks.get(id).state, "aside");

  // A lead agent who authored a pending revision on an active check also cannot drop it while pending.
  h.tables.checks.set(id, { state: "on" });
  change(h, { id, command: "node --test --strict" }, lead2);
  await assert.rejects(
    h.do("check.drop", { args: { id: "C" + id, why: "pending author drops check" } }, lead2),
    { status: 403, error: "right", message: /Ask another lead to retire this check/ }
  );
  h.tables.checks.set(id, { pending: null });

  // An independent lead agent can retire lead1's active check.
  await h.do("check.drop", { args: { id: "C" + id, why: "independent retirement" } }, lead2);
  assert.equal(h.tables.checks.get(id).state, "off");
  assert.deepEqual(touched(h, zone, ["src/a.mjs"]), []);

  // Human owner and human zone lead can retire their own active check; internal hub auto-retirement works.
  for (const [human, label] of [[local, "human_owner_drop"], [alice, "human_lead_drop"]]) {
    const { id: hid } = add(h, { zone, condition: label + ": `true`", covers: ["src"] }, human);
    allow(h, { id: hid }, { ...human, intent: approval(h, { id: hid }) });
    h.tables.checks.set(hid, { state: "on" });
    drop(h, { id: hid, why: "superseded" }, human);
    assert.equal(h.tables.checks.get(hid).state, "off");
  }
  const { id: hubId } = add(h, { zone, condition: "hub_drop: `true`" }, lead1);
  h.tables.checks.set(hubId, { state: "aside", by: "hub" });
  drop(h, { id: hubId, why: "aside for 30 days" }, { name: "hub" });
  assert.equal(h.tables.checks.get(hubId).state, "off");
  assert.notEqual(zhError({ message: "Ask another lead to retire this check" }), "Ask another lead to retire this check");
});
