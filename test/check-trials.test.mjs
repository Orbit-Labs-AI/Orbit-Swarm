import test from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { faults, plant } from "../modules/check/plant.mjs";
import { run, tick, trial, show, list } from "../modules/check/turn.mjs";
import { add, allow, approval } from "../modules/check/registry.mjs";
import { local } from "../core/rights.mjs";
import { add as commitFile, fixture } from "./repo-fixture.mjs";
import { openZone } from "../modules/zone.mjs";

test("S112 ten separate planted faults identify missed locations; failures to run never count as found", async () => {
  const text = Array.from({ length: 12 }, (_, i) => "return item" + i + " >= 1;").join("\n");
  const changes = faults("src/a.js", text, [3, 5, 8], 10);
  assert.deepEqual(changes.map(c => c.line), [3, 5, 8]);
  const versions = [];
  const h = { now: () => 100, modules: {
    repo: { patched: async (_, { text }) => {
      versions.push(text);
      return "version" + versions.length;
    } },
    run: { job: async (_, { subject }) => {
      assert.equal(subject.commit, "version" + versions.length);
      const state = ["failed", "passed", "unknown"][versions.length % 3];
      return { state, facts: { passed: state === "passed" ? 1 : 0, failed: state === "failed" ? 1 : 0 } };
    } }
  } };
  const row = { id: 1, command: "node", needs: { minutes: 1 }, read: "check/:tests@1" };
  const result = await plant(h, { check: row, subject: { commit: "tip" }, changes: faults("src/a.js", text, null, 10) });
  assert.equal(result.found + result.dead + result.missed.length, 10);
  assert.equal(result.strength, 3 / 7);
  assert.equal(result.missed[0], "src/a.js:1");
  assert.equal(versions.length, 10);
  for (const version of versions) assert.equal(version.split("\n").filter(line => !line.includes(">=")).length, 1);
  await assert.rejects(plant(h, { check: { ...row, needs: { dollars: 0.01 } }, changes }), /paid/i);
});

test("C14 approved trials, scheduled occurrences, and a document proof do not require a task", async t => {
  const h = kernel(t);
  openZone(h, "core");
  await h.modules.context.write(h, { path: "core:/rubric.md", text: "- clear: Gives next step", type: "rubric" }, local);
  await h.modules.context.write(h, { path: "core:/plan.md", text: "To do" }, local);
  const { id } = add(h, { zone: "core", condition: "speed: `measure` (valid 5m)", every: 60000 }, local);
  assert.throws(() => run(h, { what: ["C" + id] }, local), /approv/i);
  allow(h, { id: [id] }, { ...local, intent: approval(h, { id: [id] }) });
  const check = h.tables.checks.get(id);
  const trials = trial(h, check);
  assert.equal(new Set(trials).size, 3);
  h.tables.checks.set(id, { state: "on" });
  const scheduled = h.tables.checks.get(id);
  tick(h, scheduled);
  const count = h.tables.proof.count();
  tick(h, scheduled);
  assert.equal(h.tables.proof.count(), count);
  assert.equal(h.tables.checks.get(id).next, scheduled.next + 60000);
  const result = run(h, { what: ["core:/plan.md"], with: "core:/rubric.md" }, local);
  const proof = show(h, { what: "P" + result.ids[0] });
  assert.equal(proof.subject.version, 1);
  assert.equal(proof.state, "asking");
  await h.modules.context.write(h, { path: "core:/plan.md", text: "New plan", base: 1 }, local);
  const old = show(h, { what: "P" + proof.id });
  assert.equal(old.old, true);
  assert.equal(old.state, "void");
  assert.equal(list(h, { zone: "other" }, "proof").rows.length, 0);
});


import { probeLinuxWall } from "../modules/env/walls.mjs";

const wallReady = process.platform === "darwin" ? true : process.platform === "linux" ? (await probeLinuxWall()).ok : false;

test("C9 S112 a real registry, dispatcher and repository activate and mutate an approved check without changing the tree",
  { skip: !wallReady }, async t => {
    const h = kernel(t), zone = "core";
    const { user, base } = await fixture(t, dir => commitFile(dir, "source", "true\n"));
    openZone(h, zone);
    await h.do("repo.set", { words: [zone], options: { path: user, base: "main" } });
    await h.modules.resource.report(h, { cores: 4, cpu: 0, memory: 8, free: 8, totalDisk: 100, disk: 90, has: [] }, []);
    const { id } = add(h, { zone, condition: "truth: `grep -q true source`", covers: ["source"] }, local);
    allow(h, { id }, { ...local, intent: approval(h, { id }) });
    const jobs = h.work.table.all("WHERE kind='check.sample'");
    assert.equal(jobs.length, 3);
    const results = await Promise.all(jobs.map(j => h.work.wait(j.id)));
    const check = h.tables.checks.get(id);
    assert.equal(check.state, "on", JSON.stringify(results));
    const runs = h.tables.run.all("WHERE [check]=?", id);
    assert.equal(new Set(runs.map(r => r.seed)).size, 3);
    const sheet = h.modules.check.sheet(h, ["check: truth"], { zone });
    assert.equal(sheet.conditions[0].digest, check.digest);
    const probe = h.modules.check.verbs["check.try"].run(h, { what: "C" + id, faults: 1 }, local);
    const tried = await h.work.wait(probe.id);
    assert.equal(tried.found, 1);
    assert.equal(h.modules.repo.subject(h, zone).commit, base);
    assert.equal(h.tables.place.count("state!='removed'"), 0);
    assert.equal(h.tables.lease.count("ended IS NULL"), 0);
  });

test("C8 two different tester families try the rubric examples; a changed rubric never edits the pinned sheet", async t => {
  const h = kernel(t), zone = "core", path = "core:/rubrics/sample.md";
  openZone(h, zone);
  const write = input => h.modules.context.write(h, input, local);
  const text = "good: core:/good.md\nbad: core:/bad.md -> explain\n- explain: Explains how to recover";
  await write({ path, type: "rubric", text });
  await write({ path: "core:/good.md", text: "Choose Undo" });
  await write({ path: "core:/bad.md", text: "Oops" });
  const { ids: [id] } = run(h, { what: "core:/good.md", with: path }, local);
  const inspect = () => show(h, { what: "P" + id });
  assert.equal(inspect().rubrics[0].tried, false);
  const { ids } = h.verbs.get("check.try").run(h, { what: path }, local);
  assert.equal(ids.length, 2);
  for (const i of ids) {
    const p = h.tables.proof.get(i);
    const [c] = p.sheet.conditions[0].sheet.conditions;
    for (const family of ["one", "two"]) {
      assert.equal(h.tables.proof.get(i).state, "asking");
      h.modules.check.record(h, p, { ...c, name: "sample.explain" }, { how: "agent", by: family, family,
        result: p.subject.place.includes("good") ? "pass" : "fail" });
      h.modules.check.decide(h, i);
    }
  }
  assert.equal(inspect().rubrics[0].tried, true);
  await write({ path, type: "rubric", text: text + "\n- detail: Gives an example", base: 1 });
  const pinned = inspect();
  assert.equal(pinned.sheet.conditions[0].version, 1);
  assert.deepEqual(pinned.rubrics[0].changed, ["detail"]);
  assert.equal(h.events.count("kind='proof.revised' AND ref=?", "proof/" + id), 1);
});

test("C8 divided wording reports three disagreements to its author from independent pairs only", async t => {
  const h = kernel(t), zone = "core";
  openZone(h, zone);
  await h.modules.context.write(h, { path: "core:/examples.md", type: "rubric", text: "- fair: The title is clear" }, local);
  const s = h.modules.check.sheet(h, ["rubric: core:/examples.md"], { zone, caller: local });
  const [c] = s.conditions[0].sheet.conditions;
  const notices = [];
  h.modules.message = { ...h.modules.message, tell: (_, name, body) => notices.push({ name, body }) };
  for (let round = 1; round <= 10; ++round) {
    const p = h.modules.check.startProof(h, { kind: "real", subject: { kind: "entry", place: "sample", version: round },
      sheet: s, zone, person: "user", round });
    for (const family of ["one", "two"]) h.modules.check.record(h, h.tables.proof.get(p), { ...c, name: "examples.fair" },
      { by: family, family, how: "agent", result: family === "two" && round % 2 ? "fail" : "pass" });
  }
  assert.equal(notices.length, 1);
  assert.equal(notices[0].name, "user");
  assert.equal(notices[0].body.match(/P\d+/g).length, 3);
});

test("S112 after approval only an unpaid landed check schedules a bounded fault trial on its own added lines", t => {
  const h = kernel(t), zone = "core", check = h.modules.check;
  openZone(h, zone);
  const subject = { kind: "tree", repo: "core/default", commit: "tip", base: "before" };
  h.tables.repo.add({ id: subject.repo, zone, name: "default", store_id: "store", trunk_tip: subject.commit, updated: h.now() });
  const sheet = check.sheet(h, ["unit: `test`"], { zone });
  const task = h.modules.task.add(h, { zone, title: "Add checks", person: "user", spec: { subject, sheet, areas: ["src/"] } }, "user");
  h.emit("repo.landed", { zone, ref: "task/" + task.id, data: { ...subject, files: ["src/a"] } });
  const { id } = h.tables.checks.first("WHERE made=?", "task/T" + task.number);
  assert.equal(h.work.table.count("kind='check.plant'"), 0);
  allow(h, { id }, { ...local, intent: approval(h, { id }) });
  for (const p of h.tables.proof.all("WHERE kind='trial'")) {
    const run = h.tables.run.add({ zone, at: 1, ended: 2, proof: p.id, seed: p.id, seconds: 2, state: "passed", envd: "one", commit: "tip" });
    check.record(h, p, p.sheet.conditions[0], { how: "command", result: "pass", envd: "one", run, seconds: 2 });
    check.decide(h, p.id);
  }
  assert.equal(h.tables.checks.get(id).state, "on");
  const work = h.work.table.all("WHERE kind='check.plant'");
  assert.equal(work.length, 1);
  assert.equal(work[0].data.budget, 10000);
  assert.equal(work[0].data.subject.base, "before");
});

test("S112 tester probes default off, use a detected mutation only, disclose it after judging and never close work", t => {
  const h = kernel(t), zone = "core", check = h.modules.check;
  openZone(h, zone);
  const notices = [];
  h.modules.message = { ...h.modules.message, tell: (_, name, body) => notices.push({ name, body }) };
  h.tables.session.add({ name: "reviewer", person: "user", state: "working", zone, role: "verify", since: 1 });
  const { id } = add(h, { zone, condition: "unit: `test`", covers: ["src/"] }, local);
  h.tables.checks.set(id, { state: "on", allowed: approval(h, { id })[0],
    faults: { found: 1, missed: [], dead: 0, probe: { repo: "core/default", commit: "mutant", file: "src/a", line: 3 } } });
  const caller = { name: "reviewer", person: "user" };
  const judge = (proof, name) => {
    const args = { what: "P" + proof, name, result: "fail", text: "The value should increase" };
    check.judge(h, args, { ...caller, intent: check.bind(h, "check.judge", args, caller) });
  };
  const attempt = round => {
    const proof = check.startProof(h, { zone, kind: "real", person: "user", round,
      subject: { kind: "entry", place: "core:/doc", version: round }, sheet: check.sheet(h, ["clear: Explain"]) });
    check.invite(h, proof, { agent: caller.name, person: "user", family: "other", class: "judge" });
    judge(proof, "clear");
    return proof;
  };
  attempt(1);
  assert.equal(h.tables.proof.count("kind='probe'"), 0);
  h.setTo("probe", 2);
  const real = attempt(2);
  const probe = h.tables.proof.first("WHERE kind='probe'");
  assert.equal(probe.subject.commit, "mutant");
  assert.equal(probe.asked[0].agent, caller.name);
  assert.equal(notices.length, 1);
  assert.doesNotMatch(notices[0].body, /plant|probe|src\/a/);
  judge(probe.id, probe.asked[0].names[0]);
  assert.equal(h.tables.proof.get(real).state, "unmet");
  assert.equal(h.tables.verdict.first("WHERE proof=?", probe.id).outcome, "found");
  assert.match(notices.at(-1).body, /src\/a:3/);
});

test("C9 check operations follow the canonical task handle and pinned repository check through real command descriptors", t => {
  const h = kernel(t), zone = "core";
  openZone(h, zone);
  h.tables.repo.add({ id: "core/library", name: "library", store_id: "store", zone, trunk_tip: "tip", updated: h.now() });
  const c = h.verbs.get("check.add").run(h, { zone, condition: "manual: `test`" }, local);
  h.tables.checks.set(c.id, { state: "on", allowed: approval(h, { id: c.id })[0] });
  const invoke = what => h.verbs.get("check.run").run(h, { what: [what] }, local).ids[0];
  const proof = invoke("C" + c.id);
  assert.deepEqual(h.tables.proof.get(proof).subject, { kind: "tree", repo: "core/library", commit: "tip" });
  const sheet = h.modules.check.sheet(h, ["explain: Plain language"]);
  const task = h.modules.task.add(h, { zone, id: "read", title: "Example", person: "user",
    spec: { sheet, subject: { kind: "entry", place: "core:/doc", version: 1 } } }, "user");
  const p = invoke(task.id);
  assert.equal(h.tables.proof.get(p).about, "task/T" + task.number);
  assert.equal(show(h, { what: task.id }).id, p);
  h.modules.check.invite(h, p, { agent: "tester", family: "other" });
  assert.equal(h.modules.check.bind(h, "check.judge", { what: task.id, name: "explain" }, { name: "tester" }).proof, p);
});

test("C8 an example on one side only never starts a rubric trial", async t => {
  const h = kernel(t);
  openZone(h, "core");
  await h.modules.context.write(h, { path: "core:/example.md", text: "An example" }, local);
  for (const [name, line] of [["positive", "good: core:/example.md"], ["negative", "bad: core:/example.md -> clear"]]) {
    const path = "core:/rubrics/" + name + ".md";
    await h.modules.context.write(h, { path, type: "rubric", text: line + "\n- clear: Names are distinct" }, local);
    assert.throws(() => h.verbs.get("check.try").run(h, { what: path }, local), /good and bad/);
  }
  assert.equal(h.tables.proof.count(), 0);
});

test("C8 the verifier skill's example swarm stores a passing judgement against the exact example version", async t => {
  const { guide } = await import("../surface/guides.mjs");
  const { split, take } = await import("../core/text.mjs");
  const h = kernel(t), zone = "core", source = guide("swarm-verify");
  openZone(h, zone);
  const text = /```markdown\n([\s\S]+?)\n```/.exec(source)[1];
  for (const [path, body, type] of [["example.md", "Choose Undo to recover the entry.", "doc"],
    ["bad.md", "It failed.", "doc"], ["rubrics/errors.md", text, "rubric"]])
    await h.modules.context.write(h, { path: "core:/" + path, text: body, type }, local);
  const step = command => {
    const verb = h.verbs.get(command);
    const line = source.split("\n").find(l => l.startsWith("swarm " + command.replace(".", " ") + " ") &&
      (command !== "check.judge" || l.includes("errors.clear")));
    const args = line.match(/"[^"]*"|\S+/g).slice(3).map(w => w.startsWith('"') ? JSON.parse(w) : w);
    return [verb, take(verb.parts, split(args))];
  };
  const [start, args] = step("check.run");
  const { ids: [proof] } = start.run(h, args, local);
  const caller = { name: "tester", person: "user", zone, role: "verify", trust: "swarm" };
  h.tables.session.add({ name: caller.name, role: caller.role, zone, state: "working", since: 1 });
  h.tables.post.add({ session: caller.name, role: caller.role, zone, state: "held", since: 1 });
  const a = h.modules.check.invite(h, proof, { agent: caller.name, family: "other" });
  h.tables.session.set(caller.name, { step: "Read the example", stepAt: a.at + 1 });
  const [judge, verdict] = step("check.judge");
  await judge.run(h, verdict, { ...caller, intent: judge.bind(h, verdict, caller), commit: fn => h.tx(fn) });
  assert.equal(h.tables.proof.get(proof).state, "met");
  assert.equal(h.tables.proof.get(proof).facts.errors.clear.is, true);
});

test("S54 re-approving a new check starts fresh trials while repeating trial() for one grant deduplicates", t => {
  const h = kernel(t);
  openZone(h, "core");
  const { id } = add(h, { zone: "core", condition: "speed: `measure` (valid 5m)", every: 60000 }, local);
  allow(h, { id: [id] }, { ...local, intent: approval(h, { id: [id] }) });
  const first = trial(h, h.tables.checks.get(id));
  assert.deepEqual(trial(h, h.tables.checks.get(id)), first);
  allow(h, { id: [id] }, { ...local, intent: approval(h, { id: [id] }) });
  const second = trial(h, h.tables.checks.get(id));
  assert.equal(new Set(second).size, 3);
  assert.ok(second.every(p => !first.includes(p)));
});

test("C8 P5 check.run/check.try through access keep rubric file stem names and return typed caller errors (never 500)", async t => {
  const h = kernel(t), zone = "core";
  openZone(h, zone);
  await h.modules.context.write(h, { path: "core:/example.md", text: "Choose Undo." }, local);
  await h.modules.context.write(h, { path: "core:/bad.md", text: "Error." }, local);
  await h.modules.context.write(h, { path: "core:/rubrics/errors.md", type: "rubric",
    text: "good: core:/example.md\nbad: core:/bad.md -> clear\n- clear: Explains recovery" }, local);
  await h.modules.context.write(h, { path: "core:/rubrics/exec.md", type: "rubric",
    text: "- build: `true`" }, local);
  const { format } = await import("../core/answer.mjs");
  const checkRunRes = await h.do("check.run", { words: ["core:/example.md"], options: { with: "core:/rubrics/errors.md" } }, local);
  const p = checkRunRes.ids[0];
  assert.equal(h.tables.proof.get(p).sheet.conditions[0].name, "errors");
  const formatted = format(h.verbs.get("check.run"), checkRunRes, { lang: "en" }).text;
  assert.match(formatted, new RegExp("Started proof P" + p + "\\. See: swarm proof show P" + p));
  const formattedZh = format(h.verbs.get("check.run"), checkRunRes, { lang: "zh" }).text;
  assert.match(formattedZh, new RegExp("P" + p + ".*swarm proof show P" + p));
  const tried = await h.do("check.try", { words: ["core:/rubrics/errors.md"] }, local);
  assert.equal(tried.ids.length, 2);
  assert.equal(h.tables.proof.get(tried.ids[0]).sheet.conditions[0].name, "errors");
  await assert.rejects(h.do("check.run", { words: ["core:/example.md"], options: { with: "core:/rubrics/exec.md" } }, local),
    { status: 400, error: "usage" });
  await assert.rejects(h.do("check.add", { words: ["bad-name: `true`"], options: { zone } }, local),
    { status: 400, error: "usage" });
  await assert.rejects(h.do("check.add", { words: ["plain text only"], options: { zone } }, local),
    { status: 400, error: "usage" });
  const { id } = await h.do("check.add", { words: ["unit: `true`"], options: { zone } }, local);
  await assert.rejects(h.do("check.add", { words: ["unit: `true`"], options: { zone } }, local),
    { status: 409, error: "clash" });
  await assert.rejects(h.do("check.run", { words: ["C" + id] }, local),
    { status: 409, error: "state" });
  await assert.rejects(h.do("check.judge", { words: ["P" + p, "errors.clear", "pass", "Checked"] }, local),
    { status: 409, error: "state", message: /No current invitation/ });
  h.tables.checks.set(id, { state: "on" });
  const staged = await h.do("check.set", { words: ["C" + id], options: { command: "false" } }, local);
  assert.equal(staged.version, 2);
  assert.equal(h.tables.checks.get(id).command, "true");
  assert.equal(h.tables.checks.get(id).pending.definition.command, "false");
  const worker = { name: "build-1", person: "user", role: "build", zone };
  await assert.rejects(h.do("check.set", { words: ["C" + id], options: { command: "echo hi" } }, worker),
    { status: 403, error: "right" });
});

test("S2-06 check.try validates covers synchronously with check set hint, and check.show --faults reports missing trials", async t => {
  const h = kernel(t), zone = "core";
  const { user } = await fixture(t, dir => commitFile(dir, "a.mjs", "export const ok = 1 >= 1;\n"));
  openZone(h, zone);
  await h.do("repo.set", { words: [zone], options: { path: user, base: "main" } });
  const { id } = add(h, { zone, condition: "unit: `true`" }, local);
  allow(h, { id }, { ...local, intent: approval(h, { id }) });
  h.tables.checks.set(id, { state: "on" });
  await assert.rejects(h.do("check.try", { words: ["C" + id] }, local),
    { status: 400, error: "usage", message: /swarm check set C1 --covers/i });
  assert.equal(h.work.table.count("kind='check.plant'"), 0);
  assert.equal(h.tables.trouble.count(), 0);
  const shown = h.read("check", { id: "C" + id, faults: true });
  assert.equal(shown.faults, null);
  const words = h.reads.get("check").words;
  assert.match(words(shown, "en"), /No planted-fault trial/i);
  assert.match(words(shown, "zh"), /尚未完成植入缺陷试验/);
  assert.doesNotMatch(words(h.read("check", { id: "C" + id }), "en"), /No planted-fault trial/i);
  const updated = await h.do("check.set", { words: ["C" + id], options: { covers: ["a.mjs"] } }, local);
  assert.equal(updated.version, 2);
  assert.equal(h.tables.checks.get(id).covers, null);
  assert.deepEqual(h.tables.checks.get(id).pending.definition.covers, ["a.mjs"]);
});
