import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, person, speaker } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { addTask, handIn, load, move, task } from "../modules/task.mjs";

const book = "# Work\n## core: Core\n### read: Read\nwhy: scope\ndone: clear: Reader can undo the last change";
const worker = hub => speaker(hub, person(hub, "writer", { role: "build", model: "astra" }));

test("C3 C8 unknown facts, invalid condition names and repeated names report book line numbers", t => {
  const hub = kernel(t);
  for (const [line, reason] of [["until: absent.value > 1", /absent/], ["- clear: Another check", /uplicate/], ["- unit: `run` (bad option)", /option/i]]) {
    const result = hub.read("plan", { book: book + "\n" + line });
    assert.match(result.errors.join(" "), /line 6, read:/);
    assert.match(result.errors.join(" "), reason);
  }
});

test("C9 P5 task hand-in and assigned verdicts use one pinned proof and cannot judge a human condition", async t => {
  const hub = kernel(t), author = worker(hub), tester = speaker(hub, person(hub, "reviewer", { role: "verify", model: "opus" }));
  hub.tx(() => load(hub, book + "\n- approve: Sign off (person owner)", local));
  const row = () => hub.tables.task.get("read");
  move(hub, "read", "doing", "hub", { owner: author.name });
  const handed = hub.tx(() => handIn(hub, "read", author.name, { note: "Read this result" }));
  assert.equal(handed.state, "verify");
  const proof = handed.spec.proof;
  assert.equal(hub.tables.proof.get(proof).about, "task/T" + handed.number);
  assert.equal(hub.tables.proof.get(proof).sheet.digest, row().spec.sheet.digest);
  assert.throws(() => hub.modules.check.invite(hub, proof, { agent: author.name, family: "first" }));
  const assign = () => task.give(hub, { task: "read", what: "verify" }, { session: tester.name });
  const first = hub.modules.check.invite(hub, proof, { agent: tester.name, family: "second", epoch: assign() });
  await hub.do("task.hold", { args: { id: "read", why: "Need clarification" } }, local);
  await hub.do("task.free", { args: { id: "read" } }, local);
  assert.equal(row().verifier, null);
  assert.ok(hub.tables.proof.get(proof).asked.find(a => a.invite === first.invite).void);
  const invite = hub.modules.check.invite(hub, proof, { agent: tester.name, family: "second", epoch: assign() });
  hub.tables.session.set(tester.name, { stepAt: invite.at + 1, step: "I restored the entry" });
  await hub.do("task.pass", { words: ["read", "I removed one entry and restored it"], options: { saw: ["result:1"] } }, tester);
  assert.equal(row().state, "verify");
  assert.equal(hub.tables.proof.get(proof).state, "person");
  await assert.rejects(hub.do("task.pass", { words: ["read", "also approved"] }, tester));
  assert.equal(hub.tables.verdict.count("proof = ?", proof), 1);
  const args = { what: "P" + proof, name: "approve", result: "pass", text: "I approved this version", saw: ["result:1"] };
  const caller = { name: "owner", person: "owner", human: true };
  const intent = hub.modules.check.bind(hub, "check.judge", args, caller);
  hub.modules.check.judge(hub, args, { ...caller, intent });
  assert.equal(row().state, "done");
  assert.equal(hub.read("task", { id: "read", rounds: "all" }).rounds.length, 1);
});

test("H4 C9 a new condition reopens a closed series, is mandatory for an outsider and cannot be weakened", async t => {
  const hub = kernel(t), author = worker(hub);
  hub.tx(() => load(hub, book, local));
  move(hub, "read", "doing", "hub", { owner: author.name });
  move(hub, "read", "done", "user");
  await hub.do("condition.add", { words: ["read", "fit: Fits on a phone (agent, may, weight 10)"] }, author);
  const row = hub.tables.task.get("read"), added = row.spec.sheet.conditions.at(-1);
  assert.deepEqual([added.name, added.must, added.weight], ["fit", true, 0]);
  assert.equal(row.state, "verify");
  assert.equal(row.round, 2);
  assert.equal(hub.tables.task.get(row.parent).state, "doing");
  await assert.rejects(hub.do("condition.drop", { words: ["read", "fit", "hard"] }, author));
  await assert.rejects(hub.do("condition.add", { words: ["read", "easy: yes (self)"] }, author));
});

test("C6 contributors including past owners cannot loosen a sheet or assign themselves", async t => {
  const hub = kernel(t), author = worker(hub);
  const { id } = addTask(hub, { zone: "core", title: "Read", spec: { limits: { who: ["@other"] } } }, "user");
  assert.throws(() => task.give(hub, { what: "work", task: id }, { session: author.name }), /other/);
  assert.throws(() => move(hub, id, "doing", "hub", { owner: author.name }), /other/);
  await hub.do("task.set", { words: [id], options: { remove: "who" } });
  move(hub, id, "doing", "hub", { owner: author.name });
  move(hub, id, "doing", "hub", { owner: "other" });
  assert.ok(task.participants(hub, id).includes(author.name));
  await assert.rejects(hub.do("task.set", { words: [id], options: { line: ["most: 9"] } }, author), /submitter|lead/);
});

test("C6 S10 lines on task add and set use book values, reject repeated fields and cannot bypass who", async t => {
  const hub = kernel(t), writer = worker(hub);
  task.types(hub);
  await hub.do("task.add", { words: ["Speed"], options: {
    zone: "core", type: "build", done: ["speed: A measured result"], line: ["most: 4", "who: @other", "budget: $5, 20k tokens"]
  } });
  const row = () => hub.tables.task.first();
  assert.deepEqual(row().spec.limits.budget, { cost: 5, tokens: 20000 });
  assert.equal(row().spec.limits.most, 4);
  const id = row().id;
  await assert.rejects(hub.do("task.take", { words: [id] }, writer), /other/);
  await assert.rejects(hub.do("task.set", { words: [id], options: { line: ["most: 3", "most: 5"] } }), /line/);
  assert.equal(row().spec.limits.most, 4);
  await hub.do("task.set", { words: [id], options: { line: ["budget: $8", "most: 6"], remove: ["who"] } });
  assert.deepEqual(row().spec.limits.budget, { cost: 8 });
  assert.equal(row().spec.limits.most, 6);
  assert.equal(row().spec.limits.who, undefined);
  await assert.rejects(hub.do("task.take", { words: [id] }, writer), /priced|budget/);
  hub.modules.price.setPrice(hub, { model: "astra", since: 1, input: "1", read: "0", write: "0", output: "1" }, { name: "user" });
  await hub.do("task.take", { words: [id] }, writer);
  assert.equal(row().owner, writer.name);
  assert.equal(row().given.work[1], 1);
});

test("C6 a clock rule prevents early claims and makes work eligible once the boundary passes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hub = kernel(t), base = hub.now();
  let time = base;
  hub.now = () => time;
  hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
  await hub.do("task.add", { words: ["Wait"], options: { zone: "core", line: ["when: now >= " + (base + 1000)], done: ["Work begins after opening"] } });
  assert.equal(hub.tables.task.first().state, "waiting");
  assert.equal(task.startable(hub).length, 0);
  time += 1000;
  t.mock.timers.tick(1000);
  assert.equal(hub.tables.task.first().state, "ready");
});

test("C5 subtask areas stay inside a normalized relative parent path", async t => {
  const hub = kernel(t), author = worker(hub);
  const parent = () => addTask(hub, { title: "Docs", zone: "core", state: "doing", owner: author.name,
    spec: { areas: ["docs/"] } }, "user").id;
  const first = parent(), second = parent();
  const add = path => hub.do("task.add", { args: { title: "Change", zone: "core", parent: first, line: ["areas: " + path] } }, author);
  const split = path => hub.do("task.split", { args: { id: second, book: { name: "parts.md",
    text: "# Parts\n## core: Work\n### first: First\ndone: Read it\nareas: " + path } } }, author);
  for (const path of ["docs/../src/secret.js", "/docs", "../docs", "docs2"]) {
    await assert.rejects(add(path), /file scope|relative/);
    await assert.rejects(split(path), /file scope|relative/);
  }
  const child = await add("docs");
  move(hub, child.id, "done", "user");
  move(hub, first, "done", "user");
  await split("./docs");
  assert.equal(hub.tables.task.get("first").parent, second);
});

test("C5 splitting cannot widen identity, model or privacy; all parts retain the initial delivery gate", async t => {
  const hub = kernel(t), author = worker(hub);
  await hub.do("task.add", { words: ["Original"], options: { zone: "core", done: ["gate: The whole result works"],
    line: ["who: @writer", "private: yes", "model: astra", "before: ci"] } });
  const id = hub.tables.task.first().id;
  await hub.do("task.take", { words: [id] }, author);
  const split = extra => hub.do("task.split", { args: { id, book: { name: "parts.md", text:
    "# Parts\n## core: Work\n### first: First\ndone: A step\n" + extra } } }, author);
  for (const line of ["private: no", "who: @other", "model: opus", "before: true", "type: research"])
    await assert.rejects(split(line), /private|who|model|before|self/);
  assert.equal(hub.tables.task.count(), 1);
  await split("");
  const part = hub.tables.task.get("first");
  assert.equal(part.spec.private, true);
  assert.deepEqual(part.spec.limits.who, ["@writer"]);
  assert.equal(part.model, "astra");
  assert.equal(part.spec.git.before, "ci");
  move(hub, part.id, "done", "user");
  assert.equal(hub.tables.task.get(id).state, "verify");
});

test("H4 a settled question alone never releases a dependent; task.wake consumes the terminal reference", t => {
  const hub = kernel(t);
  const { id } = addTask(hub, { title: "Choose", zone: "core", needs: [{ needs: "N12" }] }, "user");
  assert.equal(hub.tables.task.get(id).state, "waiting");
  hub.tx(() => {
    task.want(hub, id, ["Only the chosen option"], "user");
    task.wake(hub, "N12");
  });
  assert.equal(hub.tables.task.get(id).state, "ready");
  assert.equal(hub.tables.task.get(id).spec.sheet.conditions.length, 1);
});

test("C9 an exception can name open checks, but never votes for a person", async t => {
  const hub = kernel(t), author = worker(hub);
  const start = text => {
    const { children: [id] } = hub.tx(() => load(hub, text, local));
    move(hub, id, "doing", "hub", { owner: author.name });
    hub.tx(() => handIn(hub, id, author.name, { note: "read" }));
    return id;
  };
  const human = start(book + "\n- final: A person signed (person owner)");
  await assert.rejects(hub.do("task.accept", { words: [human, "skip"] }), /person|human/);
  await assert.rejects(hub.do("task.accept", { words: [human, "skip"] }), /person|human/);
  assert.equal(hub.tables.task.get(human).state, "verify");
  const normal = start(book.replace("### read:", "### another:"));
  await hub.do("task.accept", { words: [normal, "documented trade-off"] });
  const row = hub.tables.task.get(normal);
  assert.equal(row.state, "done");
  assert.deepEqual(row.spec.exception.open, ["clear"]);
  assert.equal(row.spec.exception.why, "documented trade-off");
});

test("S18 hand-in refuses host paths and stores prepared evidence with its result in one commit", async t => {
  const hub = kernel(t);
  const row = addTask(hub, { title: "Document", zone: "core", owner: "user", state: "doing" }, "user");
  const run = file => hub.verbs.get("task.hand").run(hub, { id: row.id, file: [file] },
    { name: "user", role: "user", person: "user", trust: "own", proof: "terminal", commit: action => hub.tx(action) });
  await assert.rejects(run("local.md"), /prepared|upload/i);
  assert.equal(hub.tables.task.get(row.id).state, "doing");
  await run({ name: "example.md", text: "A synthetic result" });
  const evidence = hub.tables.artifact.first("WHERE task=? AND kind='evidence'", row.id);
  assert.equal(hub.tables.task.get(row.id).spec.files["example.md"], evidence.digest);
  const tester = speaker(hub, person(hub, "tester", { role: "verify" }));
  hub.tables.task.set(row.id, { verifier: tester.name });
  await hub.do("task.pass", { args: { id: row.id, text: "Checked", file: [{ name: "example.md", text: "Independently verified" }] } }, tester);
  const rows = hub.tables.artifact.all("WHERE task=? AND kind='evidence' ORDER BY id", row.id);
  assert.deepEqual(rows.map(a => a.place), ["work", "verify"].map(role => "/tasks/T" + row.number + "/evidence/1/" + role + "/example.md"));
  assert.equal(rows[0].digest, evidence.digest);
  assert.notEqual(rows[0].digest, rows[1].digest);
});

test("C3 editing structural book lines preserves the reason, rechecks cycles and cannot bypass protected fields", async t => {
  const hub = kernel(t);
  hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
  const make = (title, line) => hub.do("task.add", { words: [title], options: { zone: "core", done: ["passes"], line } });
  await make("One", ["makes: shared"]);
  await make("Two", ["after: T1 (the format is ready)"]);
  const show = () => hub.read("task", { id: "T2" });
  assert.equal(show().edges[0].why, "the format is ready");
  await assert.rejects(hub.do("task.set", { words: ["T1"], options: { line: ["after: T2 (cycle)"] } }), /wait for each other/);
  await hub.do("task.set", { words: ["T2"], options: { line: ["title: Updated", "priority: 0"], remove: ["after"] } });
  assert.equal(show().title, "Updated");
  assert.equal(show().priority, 0);
  assert.equal(show().state, "ready");
  assert.deepEqual(show().edges, []);
});

test("H4.1 (#36886): revising a child while parent module is verifying or landing stops parent proof and avoids waiting deadlock", async t => {
  const hub = kernel(t), author = worker(hub), tester = speaker(hub, person(hub, "reviewer", { role: "verify", model: "opus" }));
  const modBook = [
    "# Ship",
    "## core: Core",
    "### mod: Mod",
    "goal: deliver",
    "done when:",
    "- ready: Module check passes",
    "#### build-app: Build app",
    "done when:",
    "- ok: App check passes"
  ].join("\n");
  hub.tx(() => load(hub, modBook, local));
  const mod = hub.tables.task.first("WHERE key='mod'");
  const child = hub.tables.task.first("WHERE key='mod/build-app'");

  await hub.start();
  const wait = async fn => {
    for (let i = 0; i < 40; i++) {
      if (fn()) return;
      await new Promise(r => setTimeout(r, 15));
    }
  };
  // Complete child -> module enters verify with an active proof
  move(hub, child.id, "doing", "hub", { owner: author.name });
  hub.tx(() => handIn(hub, child.id, author.name, { note: "v1" }));
  const childProof = hub.tables.task.get(child.id).spec.proof;
  const inv1 = hub.modules.check.invite(hub, childProof, { agent: tester.name, family: "second", epoch: task.give(hub, { task: child.id, what: "verify" }, { session: tester.name }) });
  hub.tables.session.set(tester.name, { stepAt: inv1.at + 1, step: "Checked app output" });
  await hub.do("task.pass", { args: { id: child.id, text: "Verified child output meets the condition", saw: ["result:1"] } }, tester);
  await wait(() => hub.tables.task.get(mod.id).state === "verify");
  assert.equal(hub.tables.task.get(child.id).state, "done");
  assert.equal(hub.tables.task.get(mod.id).state, "verify");
  const modProofId = hub.tables.task.get(mod.id).spec.proof;
  assert.ok(modProofId, "parent module should have an active proof while in verify");
  assert.equal(hub.tables.proof.get(modProofId).ended, null);

  // Add a new condition on child while parent module is in verify
  await hub.do("condition.add", { args: { id: child.id, condition: "missing: Extra file exists" } }, local);

  // Parent module's stale proof must be stopped and parent reopened to doing
  assert.equal(hub.tables.task.get(mod.id).state, "doing");
  assert.equal(hub.tables.task.get(mod.id).spec.proof, undefined);
  assert.notEqual(hub.tables.proof.get(modProofId).ended, null);
  assert.equal(hub.tables.task.get(child.id).state, "verify");

  // Failing the child's new condition must return child to doing/ready, NOT deadlocked in waiting
  const childProof2 = hub.tables.task.get(child.id).spec.proof;
  const inv2 = hub.modules.check.invite(hub, childProof2, { agent: tester.name, family: "second", epoch: task.give(hub, { task: child.id, what: "verify" }, { session: tester.name }) });
  hub.tables.session.set(tester.name, { stepAt: inv2.at + 1, step: "Checked missing file" });
  await hub.do("task.fail", { args: { id: child.id, text: "missing file" } }, tester);
  assert.notEqual(hub.tables.task.get(child.id).state, "waiting");
  assert.equal(hub.tables.task.get(mod.id).state, "doing");

  // Also check parent module in landing: adding a condition on a done child reopens landing parent to doing
  move(hub, child.id, "done", "hub");
  await wait(() => hub.tables.task.get(mod.id).state === "verify");
  move(hub, mod.id, "landing", "hub");
  await hub.do("condition.add", { args: { id: child.id, condition: "notes: Release notes updated" } }, local);
  assert.equal(hub.tables.task.get(mod.id).state, "doing");

  // And reopening a done child while parent module is in verify stops parent proof and avoids waiting deadlock
  move(hub, child.id, "done", "hub");
  await wait(() => hub.tables.task.get(mod.id).state === "verify");
  const modProof2 = hub.tables.task.get(mod.id).spec.proof;
  await hub.do("task.reopen", { args: { id: child.id, why: "regression found" } }, local);
  assert.equal(hub.tables.task.get(mod.id).state, "doing");
  assert.notEqual(hub.tables.proof.get(modProof2).ended, null);
  assert.equal(hub.tables.task.get(child.id).state, "ready");
});
