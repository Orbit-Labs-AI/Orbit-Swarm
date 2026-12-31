import { kernel, testOffers, person, speaker } from "./kernel.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatch } from "../modules/dispatch.mjs";
import { addTask, move } from "../modules/task.mjs";
import { book } from "../modules/usage.mjs";
import { post } from "../modules/message.mjs";
import { noted } from "../modules/allowance.mjs";
import { MODELS } from "../modules/session/models.mjs";

function examples(hub, n, model, tries, duration, cost, fields = {}) {
  const account = "recorded-" + model;
  const author = person(hub, model + "-" + n, { model, account, ended: hub.now() });
  const finished = hub.now() - 1000 * (250 - n);
  const work = addTask(hub, { title: "A past task", zone: "core", state: "done", class: "hard", owner: author.name,
    proof: "agent", spec: { verdict: { passed: true } }, tries, started: finished - duration, finished, ...fields }, "user");
  book(hub, { ...author, task: work.id }, [{ at: finished, cost, account, input: 40, output: 20, read: 0, write: 0 }]);
}

test("dispatch chooses by first-pass success, cost and speed across chapters and explains the actual choice", async t => {
  const hub = kernel(t);
  hub.now = () => 1_800_000_000_000;
  hub.after = () => {};
  await testOffers(hub);
  hub.setTo("dispatch", true);
  for (let n = 0; n < 6; n++) {
    examples(hub, n, "astra", 1, 5000, 8);
    examples(hub, n, "opus", 0, 2000, 1, { era: "earlier" });
    examples(hub, n, "neon", 0, 1000, 0.1, { class: "plain" });
  }
  const work = addTask(hub, { title: "Read by pages", zone: "core", class: "hard" }, "user");
  dispatch(hub);
  assert.equal(hub.tables.session.get(hub.tables.task.get(work.id).owner).model, "opus");
  const choice = hub.read("log", { kind: "model.chosen" })[0];
  assert.match(choice.text, /Opus.*6 of 6.*first.*2 s.*1\.00/);
  const explicit = addTask(hub, { title: "Pinned choice", zone: "core", class: "hard", model: "astra" }, "user");
  dispatch(hub);
  assert.equal(hub.tables.session.get(hub.tables.task.get(explicit.id).owner).model, "astra");
});

test("only the latest 200 comparable tasks count; model trials are occasional and never bypass a limit", async t => {
  const hub = kernel(t);
  await testOffers(hub);
  hub.now = () => 1_800_000_000_000;
  for (let i = 0; i < 201; i++) examples(hub, i, i ? "astra" : "opus", i ? 0 : 1, 5000, 2);
  const task = { kind: "build", class: "hard", zone: "core", number: 209 };
  const rate = hub.modules.dispatch.rank(hub, task);
  assert.equal(rate.measured.get("astra").n, 200);
  assert.equal(rate.measured.has("opus"), false);
  const trial = hub.modules.dispatch.rank(hub, { ...task, number: 210 });
  assert.notEqual(trial.order[0], "astra");
  hub.setTo("mostOf", Object.fromEntries(Object.keys(MODELS).map(m => [m, m === "astra" ? 1 : 0])));
  assert.match(hub.modules.dispatch.account(hub, null, { order: trial.order }), /astra/);
});

test("a hand-in leaves a single-line lesson; only successful reuse confirms it; a cut carries only expressly kept lessons", async t => {
  const hub = kernel(t), writer = speaker(hub, person(hub, "writer"));
  const give = async (title, options) => {
    const t = addTask(hub, { title, zone: "core", owner: writer.name, state: "doing", proof: "none" }, writer.name);
    await hub.do("task.hand", { words: [t.id], options }, writer);
    return "T" + t.number;
  };
  const first = await give("One", { learned: "Check both\npage boundaries." });
  await give("Two", { learned: "Look at the cover." });
  await give("Three", { used: hub.tables.task.first("WHERE number = 1").spec.lesson });
  for (let i = 0; i < 12; i++) await give("Another " + i, { learned: "Try step " + i });
  const notes = () => hub.modules.learn.lessons(hub, "core");
  assert.equal(notes().length, 8);
  assert.match(notes()[0], /Check both page boundaries/);
  assert.deepEqual(hub.modules.learn.lessons(hub, "other"), []);
  await hub.do("chapter.close", { words: ["Earlier"], options: { keep: first } });
  assert.equal(notes().length, 1);
  assert.match(notes()[0], /Check both page boundaries/);
});

function clock(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date(2026, 0, 1, 21).getTime() });
  const hub = kernel(t);
  person(hub, "chief", { role: "lead" });
  return hub;
}

// Drain setImmediate continuations when Reactions.settle() hits its 20 ms real-time yield under CPU contention.
async function drain() {
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
}

test("the hub alerts once for a task taking three times the usual time, two sessions doing it and a zone waiting on one person", async t => {
  const hub = clock(t);
  for (let i = 1; i <= 3; i++) examples(hub, i, "opus", 0, 10_000, 1);
  const work = addTask(hub, { title: "Render pages", class: "hard", zone: "core" }, "chief");
  const first = person(hub, "writer", { state: "working", task: work.id });
  move(hub, work.id, "doing", "chief", { owner: first.name });
  const other = person(hub, "second", { state: "working", task: work.id });
  hub.emit("session.working", { ref: "session/" + other.name, zone: "core" });
  for (const title of ["One", "Two"]) addTask(hub, { title, zone: "core", needs: [{ needs: work.id }] }, "chief");
  await drain();
  t.mock.timers.tick(29_999);
  await drain();
  assert.equal(hub.events.count("kind = 'advice.slow'"), 0);
  t.mock.timers.tick(1);
  await drain();
  hub.modules.learn.start(hub);
  t.mock.timers.tick(100);
  await drain();
  for (const kind of ["slow", "overlap", "bottleneck"]) assert.equal(hub.events.count("kind = ?", "advice." + kind), 1, kind);
  const proposals = hub.tables.message.all("WHERE sender = 'hub'");
  assert.equal(proposals.length, 3);
  assert.ok(proposals.every(m => m.text.includes("swarm ")));
  assert.equal(hub.read("troubles").rows.length, 0);
});

test("an answer cancels the reminder and a projected overnight shortage proposes a pause without changing any account", async t => {
  const hub = clock(t), from = person(hub, "writer"), recipient = person(hub, "reader");
  const ask = text => post(hub, { from, to: [recipient.name], kind: "question", text });
  const open = ask("Which pages?"), answered = ask("How many?");
  post(hub, { from: recipient, to: [from.name], kind: "answer", text: "All", re: answered.id });
  const now = hub.now(), hour = 3_600_000, account = "example-model";
  for (const [at, used] of [[now - hour, 0.2], [now - 1000, 0.45], [now, 0.46]]) {
    noted(hub, account, [{ window: "weekly", used, resets: now + 48 * hour }], at);
  }
  await drain();
  t.mock.timers.tick(60_000 * hub.setting("askAgain") + 1);
  await drain();
  const events = hub.read("log", { kind: "advice" });
  assert.deepEqual(events.map(e => e.kind).sort(), ["advice.allowance", "advice.question"]);
  assert.doesNotMatch(events.find(e => e.kind === "advice.allowance").text, /the the/i);
  assert.equal(events.find(e => e.kind === "advice.question").ref, "message/" + open.id);
  assert.deepEqual(hub.setting("offAccounts"), []);
  assert.equal(hub.tables.message.count("sender='hub' AND text LIKE '%swarm set offAccounts%'"), 1);
});

test("a cheap-only budget still assigns unpinned builds and urgent fixes, and even a lead respects disabled models", async t => {
  const hub = kernel(t);
  await testOffers(hub);
  hub.setTo("mostOf", Object.fromEntries(Object.keys(MODELS).map(m => [m, ["deepseek", "kimi"].includes(m) ? 2 : 0])));
  for (const role of ["build", "fix", "lead", "plan"]) {
    assert.match(hub.modules.dispatch.account(hub, null, { role }) ?? "", /deepseek|kimi/);
    assert.equal(hub.modules.dispatch.account(hub, "astra", { role }), undefined);
  }
});

test("restarting during verification does not ask a finished author to split work", t => {
  const hub = clock(t);
  const checked = addTask(hub, { title: "Count visits", zone: "records", state: "verify", owner: "finished", verifier: "reviewer" }, "chief");
  for (const title of ["Report", "Poster"]) addTask(hub, { title, zone: "print", needs: [{ needs: checked.id }] }, "chief");
  hub.modules.learn.start(hub);
  assert.equal(hub.events.count("kind = 'advice.bottleneck'"), 0);
});
