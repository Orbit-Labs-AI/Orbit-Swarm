import { kernel, testOffers, person } from "./kernel.mjs";
import { hash } from "node:crypto";
import { assertion, summary } from "../modules/log.mjs";
import { countsIn } from "../modules/check/read.mjs";
import assert from "node:assert/strict";
import { local } from "../core/rights.mjs";
import { test } from "node:test";
import { addTask, handIn, judge, move, sendBack, startable } from "../modules/task.mjs";
import { dispatch } from "../modules/dispatch.mjs";
import { noted } from "../modules/allowance.mjs";

test("one private detail, the same translatable sentence in the live and stored lists", t => {
  const hub = kernel(t), detail = "a long response\n".repeat(200);
  const rows = [];
  hub.listen(({ events }) => rows.push(...events));
  const say = "{who} checked “{title}”.";
  const data = { who: "Astra", title: "Reading a PDF by pages", say };
  const { seq } = hub.emit("note", { data, detail });
  const row = hub.read("log")[0];
  assert.equal(row.text, "Astra checked “Reading a PDF by pages”.");
  assert.deepEqual(row.data, data);
  assert.equal(row.more, true);
  assert.equal(hub.store.value("SELECT detail FROM event WHERE seq = ?", seq), detail);
  assert.equal(hub.read("event", { seq }).detail, detail);
  assert.ok(!JSON.stringify([rows, row, hub.read("log", {}, { owner: false })]).includes("a long response"));
});

function syntheticRun(hub, { command, task: taskId, zone, session = "hub" }, { code, output = "" }) {
  const counts = countsIn(output);
  const state = code === undefined ? "lost" : code === 0 && !counts.failed ? "passed" : "failed";
  const id = hub.tables.run.add({ at: hub.now(), command, machine: "here", weight: 1, task: taskId, zone, session, state, code, seconds: 0.1, ...counts });
  const task = taskId && hub.tables.task.get(taskId);
  const title = task?.title ?? "the job", who = !session || session === "hub" ? "The hub" : session, managed = session === "hub";
  const retry = managed && state === "failed" && ["landing", "verify"].includes(task?.state) ? task.state : undefined;
  const line = /^(?:✖|×|not ok \d+\s*-|FAIL)\s+(.+)$/m.exec(output.replace(/\x1b\[[\d;]*m/g, ""))?.[1];
  const checkName = state === "failed" ? summary(line?.replace(/\s+\([\d.]+\s*m?s\)$/, ""), 80) || assertion(output) : undefined;
  const says = [counts.passed != null && `${counts.passed} passed`, counts.failed && `${counts.failed} failed`, counts.skipped && `${counts.skipped} skipped`].filter(Boolean).join(", ");
  const what = [says, checkName !== title && checkName].filter(Boolean).join("; ");
  const say = state === "passed" ? "{who} checked “{title}” in {time}; it passed."
    : !managed ? (what ? "{who} checked “{title}”: {what}." : "{who} found a failing check for “{title}” after {time}.")
    : retry ? "{who} checked “{title}”: {what}; the hub will retry."
    : what ? "{who} checked “{title}”: {what}; the hub will investigate." : "{who} found a failing check for “{title}” after {time}; the hub will investigate.";
  hub.emit("run." + state, {
    ref: "run/" + id, zone, by: session, level: state === "passed" ? 0 : managed ? 2 : 1,
    detail: output || undefined,
    data: { say, title, who, what, task: taskId, time: "0.1 s", ...counts, retry, checkName, check: hash("sha256", command, "hex") }
  });
}

function terminal(t) {
  const hub = kernel(t), dates = new Map(), sent = [];
  let now = 1_800_000_000_000;
  hub.now = () => now;
  hub.at = (key, at, run) => at == null ? dates.delete(key) : dates.set(key, { at, run });
  hub.dueAt = key => dates.get(key)?.at;
  hub.hand = async (agent, words) => { sent.push([agent.name, words]); return true; };
  const go = async key => {
    const due = dates.get(key);
    assert.ok(due, key);
    dates.delete(key);
    now = due.at;
    await due.run();
  };
  person(hub, "Lee", { role: "lead", zone: null });
  hub.emit("session.opened", { ref: "session/Lee", by: "user", data: { role: "lead" } });
  hub.modules.trouble.start(hub);
  return { hub, go, sent };
}

test("S84 a completed slow step is diagnostic, not a failed operation or a repair task", t => {
  const { hub } = terminal(t);
  hub.emit("hub.heavy", { by: "hub", level: 2, data: { step: "read/tasks", ms: 715 } });
  hub.reactions.settle();
  assert.equal(hub.events.count("kind='hub.heavy'"), 1);
  assert.equal(hub.tables.trouble.count(), 0);
  assert.equal(hub.tables.zone.get("swarm"), undefined);
  assert.match(hub.read("log").find(row => row.kind === "hub.heavy").text, /715 ms/);
});

test("G1 unrelated manual reports keep their own words even when they have the same class", async t => {
  const { hub } = terminal(t);
  const add = (what, key, thing) => hub.do("trouble.add", { key,
    args: { what, class: "machine", ...(thing && { thing }) } }, { ...local, json: true });
  const window = await add("The window does not close", "window");
  const lamp = await add("The lamp flickers", "lamp");
  assert.notEqual(window.id, lamp.id);
  assert.match(window.thing, /^report\//);
  assert.notEqual(window.thing, lamp.thing);
  assert.equal(hub.tables.trouble.get(window.id).what, "The window does not close");
  assert.equal(window.title, "The window does not close");
  assert.equal(hub.read("trouble", { id: lamp.id }).zh, "The lamp flickers");
  assert.equal((await add("The lamp flickers", "lamp")).id, lamp.id);
  const first = await add("Disk is full", "disk1", "machine/studio");
  assert.equal((await add("Disk remains full", "disk2", "machine/studio")).id, first.id);
});

test("G4 an expired or excessive maintenance window is a typed refusal, not a hub failure", async t => {
  const hub = kernel(t);
  for (const ends of ["3600", "8d"])
    await assert.rejects(hub.do("trouble.quiet", { words: ["provider/sample", "maintenance"], options: { ends } }),
      error => error.status === 400 && /--ends/.test(error.message));
  assert.equal(hub.store.value("SELECT count(*) FROM silence"), 0);
});

test("S107 only real faults start repairs, with a zone and board limit that release on completion", t => {
  const { hub } = terminal(t);
  const fault = (zone, step, code = "TypeError") => hub.emit("hub.fault", { zone, level: 3, by: "hub",
    text: "Cannot finish", data: { step, code } });
  const helpers = zone => hub.tables.task.all("WHERE zone=? AND kind='fix' AND state NOT IN ('done','dropped')", zone);
  fault("core", "task add", "usage");
  assert.equal(helpers("core").length, 0);
  for (const step of ["store charge", "read period", "write answer"]) fault("core", step);
  assert.equal(helpers("core").length, 2);
  assert.match(helpers("core")[0].title, /store charge/);
  for (const zone of ["docs", "ui", "extras"]) fault(zone, zone);
  assert.equal(helpers("extras").length, 0);
  const dropped = helpers("core")[0];
  move(hub, dropped.id, "dropped", "Lee", { why: "superseded" });
  const review = hub.tables.trouble.get(dropped.spec.trouble);
  assert.deepEqual([review.state, review.helper], ["human", null]);
  assert.ok(hub.tables.notice.get(Number(review.notice.slice(1))).state === "open");
  assert.ok(helpers("core").some(t => t.title.includes("write answer")));
  assert.equal(helpers("extras").length, 0);
});

test("a recurring hub fault has a single urgent fix ahead of verification, no helper of that helper, and a private trace", async t => {
  const { hub } = terminal(t);
  const fail = () => hub.emit("hub.fault", { zone: "core", level: 3, by: "hub", text: "Could not save the queue", detail: "stack at save()" });
  fail();
  fail();
  const [issue] = hub.read("troubles").rows;
  assert.equal(issue.state, "helped");
  assert.equal(issue.count, 2);
  assert.equal(issue.class, "hub");
  assert.equal(hub.read("troubles").rows.length, 1);
  assert.equal(hub.read("trouble", { id: issue.id }).steps[0].detail, "stack at save()");
  assert.equal(hub.read("trouble", { id: issue.id }, { owner: false }).steps[0].detail, undefined);
  assert.equal(hub.tables.message.count(), 1);
  const fix = hub.tables.task.get(issue.helper);
  assert.equal(fix.priority, 0);
  assert.equal(fix.kind, "fix");
  assert.match(hub.reads.get("task").words(hub.read("task", { id: fix.id }, local)), /stack at save\(\)/);
  const work = addTask(hub, { title: "Proof", zone: "core", proof: "agent", state: "verify" }, "Lee");
  await testOffers(hub);
  const offers = hub.tables.harness.get("pi").models;
  hub.tables.harness.set("pi", { models: offers.map(o => ({ ...o, hour: 0.1 })) });
  hub.setTo("dispatch", true);
  hub.after = () => {};
  dispatch(hub);
  assert.equal(hub.tables.task.get(work.id).verifier, null);
  const agent = hub.tables.task.get(fix.id).owner;
  assert.ok(agent);
  hub.emit("session.refused", { zone: "core", ref: "session/" + agent, level: 3, text: "The provider declined." });
  assert.equal(hub.tables.task.count("kind = 'fix'"), 1);
  assert.equal(hub.read("troubles").rows.length, 1);
  const updated = hub.read("trouble", { id: issue.id });
  assert.ok(updated.next && updated.state === "helped");
  assert.match(updated.steps.at(-1).text, /repair/i);
});

test("conflicting work waits for a landing, not a helper's claim; a full disk goes to an agent, not the owner", async t => {
  const { hub, go } = terminal(t);
  const task = addTask(hub, { title: "Read pages", zone: "core", state: "doing" }, "Lee"), ref = "task/" + task.id;
  hub.emit("repo.failed", { ref, zone: "core", level: 2, text: "Changes conflict.", detail: "conflict in parser" });
  const issue = hub.read("troubles", { class: "repository" }).rows[0];
  move(hub, issue.helper, "doing", "Lee", { owner: "Sam" });
  handIn(hub, issue.helper, "Sam", { note: "The edits overlapped. I joined them." });
  assert.equal(hub.read("trouble", { id: issue.id }).state, "helped");
  assert.match(JSON.stringify(hub.read("trouble", { id: issue.id }).steps), /overlapped/);
  hub.emit("repo.landed", { ref, zone: "core" });
  assert.equal(hub.read("trouble", { id: issue.id }).state, "watched");
  await go("trouble " + issue.id);
  assert.equal(hub.read("trouble", { id: issue.id }).state, "solved");
  assert.equal(hub.read("troubles").rows.length, 0);
  hub.emit("hub.fault", { level: 3, machine: "mini", text: "ENOSPC: no space left on device" });
  const disk = hub.read("troubles", { machine: "mini" }).rows[0];
  assert.equal(disk.class, "machine");
  assert.equal(disk.state, "helped");
  assert.equal(hub.tables.task.count("kind = 'decision'"), 0);
});

test("the one allowance deadline frees the account and wakes only the sessions that waited for it", async t => {
  const { hub, go, sent } = terminal(t);
  person(hub, "Pat", { state: "waiting", account: "openai-1/model" });
  person(hub, "Kim", { state: "waiting", account: "another/model" });
  const resets = hub.now() + 120_000;
  noted(hub, "openai-1", [{ window: "hour", used: 1, resets }]);
  const [issue] = hub.read("troubles").rows;
  assert.equal(issue.state, "retrying");
  assert.equal(issue.class, "allowance");
  assert.equal(hub.read("troubles").rows.length, 1);
  assert.ok(hub.dueAt("trouble " + issue.id) >= resets);
  await go("trouble " + issue.id);
  assert.equal(hub.read("trouble", { id: issue.id }).state, "solved");
  assert.deepEqual(sent.map(([who]) => who), ["Pat"]);
  assert.equal(hub.tables.task.count(), 0);
});

test("the provider is away for ten minutes: retries grow, survive restart, then stop on real progress", async t => {
  const { hub, go, sent } = terminal(t), at = hub.now();
  person(hub, "Astra", { state: "waiting" });
  const ref = "session/Astra";
  hub.emit("session.waiting", { level: 2, ref, detail: "Service unavailable" });
  const [issue] = hub.read("troubles").rows, key = "trouble " + issue.id;
  for (const minutes of [1, 3, 6, 10]) {
    assert.equal(hub.dueAt(key), at + minutes * 60_000);
    hub.at(key);
    hub.modules.trouble.start(hub);
    await go(key);
  }
  assert.equal(sent.length, 4);
  hub.emit("session.working", { ref });
  assert.equal(hub.read("trouble", { id: issue.id }).state, "watched");
  await go(key);
  assert.equal(hub.dueAt(key), undefined);
  assert.equal(hub.read("trouble", { id: issue.id }).state, "solved");
  assert.equal(hub.tables.task.count(), 0);
});

test("a pane in a crash loop and a hung agent use bounded attempts before escalation", async t => {
  const { hub, go, sent } = terminal(t);
  const attempts = t.mock.method(hub.modules.session, "recover", () => {});
  const interrupts = t.mock.method(hub.modules.session, "interrupt", () => true);
  const reopens = t.mock.method(hub.modules.session, "reopenConversation", () => true);

  // Max: session.lost retries [0, 10, 60, 300] then dispatches one urgent repair
  person(hub, "Max", { state: "lost" });
  const crash = () => hub.emit("session.lost", { level: 2, ref: "session/Max" });
  crash(); // try 1 immediately (0s)
  const [crashIssue] = hub.read("troubles", { class: "crash" }).rows, crashKey = "trouble " + crashIssue.id;
  for (let n = 0; n < 4; n++) {
    crash();
    if (hub.dueAt(crashKey)) await go(crashKey);
  }
  const crashEnd = hub.read("trouble", { id: crashIssue.id });
  assert.equal(crashEnd.state, "helped");
  assert.equal(crashEnd.tries, 4);
  assert.ok(crashEnd.steps.every(step => step.text && step.by));
  assert.equal(hub.dueAt(crashKey), undefined);
  assert.equal(hub.tables.task.count("id = ?", crashEnd.helper), 1);
  assert.equal(attempts.mock.callCount(), 4);

  // May: session.still follows ask -> 90s interrupt -> 90s reopen -> coordinator
  person(hub, "May", { state: "working" });
  hub.emit("session.still", { level: 2, ref: "session/May" });
  const [hangIssue] = hub.read("troubles", { class: "hang" }).rows, hangKey = "trouble " + hangIssue.id;
  assert.equal(sent.filter(([who]) => who === "May").length, 1);
  await go(hangKey); // +90s -> interrupt
  assert.equal(interrupts.mock.callCount(), 1);
  await go(hangKey); // +90s -> reopen
  assert.equal(reopens.mock.callCount(), 1);
  await go(hangKey); // +90s -> escalate to coordinator
  const hangEnd = hub.read("trouble", { id: hangIssue.id });
  assert.equal(hangEnd.state, "helped");
  assert.equal(hangEnd.tries, 3);
  assert.equal(hub.dueAt(hangKey), undefined);
});

test("only a human action reaches notices; its answer prompts a retry, not an unearned recovery", async t => {
  const { hub, go } = terminal(t);
  person(hub, "Pat", { state: "waiting" });
  const ref = "session/Pat";
  hub.emit("session.waiting", { level: 2, ref, detail: "Login required at /private/token" });
  const [issue] = hub.read("troubles").rows, [notice] = hub.read("notices").rows;
  assert.equal(issue.state, "human");
  assert.equal(notice.type, "repair");
  assert.equal(notice.source, "trouble/" + issue.id);
  assert.ok(hub.live.noticeSources?.get("repair").still(hub, notice));
  assert.match(notice.title, /登录/);
  assert.doesNotMatch(JSON.stringify(notice), /Pat|token|private/);
  hub.modules.human.settleNotice(hub, notice.id, { choice: "done", rev: notice.rev },
    { name: "user", role: "user", person: "user", trust: "own", proof: "device", final: true });
  assert.equal(hub.read("trouble", { id: issue.id }).state, "retrying");
  await go("trouble " + issue.id);
  hub.emit("session.working", { ref });
  assert.equal(hub.read("trouble", { id: issue.id }).state, "watched");
  await go("trouble " + issue.id);
  assert.equal(hub.read("trouble", { id: issue.id }).state, "solved");
});

test("only the same check passed by the hub on the same work proves recovery", async t => {
  const { hub, go } = terminal(t);
  const task = addTask(hub, { title: "Read a PDF by pages", zh: "逐页阅读文档", zone: "core", state: "doing" }, "Lee");
  const run = async (command, code, session = "hub") => {
    syntheticRun(hub, { command, task: task.id, zone: "core", session }, {
      code, output: code ? "✖ pages did not match (11.6ms)\n41 passed, 2 failed, 1 skipped" : "1 passed"
    });
  };
  await run("check pages", 1);
  await run("check pages", 1);
  const [issue] = hub.read("troubles").rows;
  assert.equal(issue.count, 2);
  for (const row of [issue, hub.read("trouble", { id: issue.id }), hub.row("trouble/" + issue.id)]) {
    assert.deepEqual([row.check, row.passed, row.failed, row.skipped], ["pages did not match", 41, 2, 1]);
    assert.match(row.what, /41 passed, 2 failed/);
    assert.equal(row.zh, "检查未通过：逐页阅读文档");
    assert.equal(hub.tables.task.get(row.helper).zh, row.zh);
  }
  assert.equal(issue.state, "helped");
  assert.equal(hub.dueAt("trouble " + issue.id), undefined);
  await run("check cover", 0);
  await run("check pages", 0, "Astra");
  assert.equal(hub.read("troubles").rows.length, 1);
  await run("check pages", 0);
  assert.equal(hub.read("trouble", { id: issue.id }).state, "watched");
  await go("trouble " + issue.id);
  const result = hub.read("trouble", { id: issue.id });
  assert.equal(result.state, "solved");
  const event = hub.read("event", { seq: result.log });
  assert.match(event.text, /The hub.*Read a PDF by pages/);
  assert.match(event.detail, /pages did not match/);
});

test("routine transitions fold, but the hand-in and failed verdict say what changed without paths, hashes or interface names", t => {
  const { hub } = terminal(t), title = "Read a PDF by pages";
  const work = addTask(hub, { title, zone: "core" }, "Lee");
  move(hub, work.id, "doing", "Lee", { owner: "Astra" });
  const said = "Readers can now jump to a page.\nFull notes in /private/test/report.md";
  handIn(hub, work.id, "Astra", { note: said, commit: "abcde123456789" });
  const verdict = "Jumping to the last page fails.\nError at reader.go() in /private/test.js abcde123456789";
  judge(hub, work.id, false, { name: "Lee", role: "lead" }, verdict);
  const events = hub.read("log", { ref: "task/" + work.id }).reverse();
  assert.ok(events.every(e => e.data?.say && e.data.title === title && !/T\d|reader\.go|abcde123|\/private/.test(e.text)));
  assert.ok(events.filter(e => e.data.routine).length >= 2);
  const [hand, back] = events.filter(e => e.kind !== "task.round").slice(-2);
  assert.match(hand.text, /Astra.*jump to a page/);
  assert.match(back.text, /Lee.*last page fails/);
  assert.equal(hub.read("event", { seq: hand.seq }).detail, said);
  assert.equal(hub.read("event", { seq: back.seq }).detail, verdict);
  assert.equal(hand.data.routine, undefined);
  assert.equal(back.data.routine, undefined);
});

test("a recurring hub fault across panes needs quiet proof, reopens with its evidence and costs at most two repairs", async t => {
  const { hub, go } = terminal(t);
  const logged = [];
  hub.log = (...args) => logged.push(args);
  const fail = name => {
    const error = new TypeError("Cannot read the session " + name);
    error.stack = error.message + "\n    at look (file:///swarm/modules/session.mjs:221:7)";
    hub.fault("session " + name + " look", error);
  };
  const fix = (issue, note) => {
    move(hub, issue.helper, "doing", "Lee", { owner: "helper" });
    handIn(hub, issue.helper, "helper", { note });
    judge(hub, issue.helper, true, { name: "Lee", role: "lead" }, "A second agent reproduced the check.");
  };
  fail("alpha");
  const [original] = hub.read("troubles").rows, key = "trouble " + original.id;
  fix(original, "Handled the first missing record.");
  assert.equal(hub.read("trouble", { id: original.id }).state, "watched");
  assert.ok(hub.dueAt(key) > hub.now());
  await go(key);
  assert.equal(hub.read("trouble", { id: original.id }).state, "solved");
  fail("beta");
  const [second] = hub.read("troubles").rows;
  assert.equal(second.id, original.id);
  assert.notEqual(second.helper, original.helper);
  assert.match(hub.reads.get("task").words(hub.read("task", { id: second.helper }, local)), /first missing record/);
  fix(second, "Corrected the notification order.");
  for (let i = 0; i < 6; i++) fail("helper-" + i);
  const [escalated] = hub.read("troubles").rows;
  assert.equal(escalated.id, original.id);
  assert.equal(escalated.count, logged.length);
  assert.match(escalated.next, /主管|lead/);
  assert.equal(hub.dueAt(key), undefined);
  assert.equal(hub.tables.task.count("kind='fix'"), 2);
  assert.equal(hub.tables.message.count("text LIKE '%automatic repairs%'"), 1);
  assert.equal(hub.read("notices").rows.length, 0);
});

test("a short-lived sign of progress cannot reset a pane's crash budget", async t => {
  const { hub, go } = terminal(t);
  const reopens = t.mock.method(hub.modules.session, "recover", () => {});
  const ref = "session/writer";
  person(hub, "writer", { state: "lost" });
  const crash = () => hub.emit("session.lost", { ref, zone: "core", level: 2 });
  crash(); // try 1 immediately (0s)
  const [first] = hub.read("troubles").rows, key = "trouble " + first.id;
  assert.equal(reopens.mock.callCount(), 1);
  for (let i = 0; i < 3; i++) {
    hub.emit("session.progress", { ref }); // enters watched (not solved!)
    assert.equal(hub.read("trouble", { id: first.id }).state, "watched");
    crash(); // relapses during watch window without resetting tries
    assert.equal(hub.read("troubles").rows[0].id, first.id);
    await go(key);
  }
  hub.emit("session.progress", { ref });
  crash(); // 5th crash after 4 retries [0,10,60,300] exhausts budget -> repair
  const [issue] = hub.read("troubles").rows;
  assert.equal(issue.state, "helped");
  assert.equal(issue.tries, 4);
  assert.equal(issue.count, 5);
  assert.equal(hub.dueAt(key), undefined);
  assert.equal(hub.tables.task.count("kind='fix'"), 1);
  assert.equal(hub.read("troubles", { state: "all" }).rows.length, 1);
});

test("the hub's own message cannot cure a hang; a tool result from the agent can", async t => {
  const { hub, go } = terminal(t);
  const name = "busy", ref = "session/" + name;
  person(hub, name, { state: "working", facts: { turns: 1, last: "toolUse" } });
  hub.emit("session.still", { ref, level: 2 });
  const [issue] = hub.read("troubles").rows;
  hub.emit("session.working", { ref, data: { progress: false, role: "user" } });
  assert.equal(hub.read("trouble", { id: issue.id }).state, "retrying");
  hub.emit("session.progress", { ref, data: { progress: true, role: "toolResult" } });
  assert.equal(hub.read("trouble", { id: issue.id }).state, "watched");
  await go("trouble " + issue.id);
  assert.equal(hub.read("troubles").rows.length, 0);
});

test("S107 a completed repair calls attention to an original task that is still held", t => {
  const { hub } = terminal(t);
  const task = addTask(hub, { title: "Check input", zone: "core", state: "held", back: "verify" }, "user");
  hub.emit("task.held", { ref: "task/" + task.id, zone: "core", by: "hub", level: 2, text: "Check failed." });
  const issue = hub.tables.trouble.first();
  move(hub, issue.helper, "doing", "Lee", { owner: "helper" });
  handIn(hub, issue.helper, "helper", { note: "Changed the check." });
  judge(hub, issue.helper, true, { name: "Lee", role: "lead" }, "The check passed independently.");
  const state = hub.read("state", {}, local);
  assert.equal(hub.tables.task.get(task.id).state, "held");
  assert.equal(state.counts.notices, 1);
  assert.equal(state.counts.questions, 0);
  assert.match(hub.reads.get("state").words(state), /1 notice for you/);
  assert.match(JSON.stringify(state.notices), new RegExp("swarm task free T" + task.number));
});

test("a verified refusal repair wakes the original agent once and tells the lead if the agent never replies", async t => {
  const { hub, go, sent } = terminal(t);
  person(hub, "worker", { state: "waiting" });
  hub.emit("session.waiting", { ref: "session/worker", level: 3, detail: "The model refused to complete this request" });
  const [issue] = hub.read("troubles").rows, key = "trouble " + issue.id;
  move(hub, issue.helper, "doing", "Lee", { owner: "helper" });
  handIn(hub, issue.helper, "helper", { note: "Clarified the legitimate task." });
  judge(hub, issue.helper, true, { name: "Lee", role: "lead" }, "Verified.");
  assert.equal(sent.filter(([name]) => name === "worker").length, 1);
  assert.ok(hub.dueAt(key) > hub.now());
  assert.equal(hub.read("trouble", { id: issue.id }).state, "watched");
  assert.equal(hub.dueAt(key), hub.now() + 86_400_000, "24h idle->owner verification window");
  hub.tables.trouble.set(issue.id, { what: "The model declined the work" }); // the name of a fault and what a person reports have no full stop
  await go(key);
  assert.ok(hub.tables.message.all().some(m => /^The model declined the work\. No progress followed the repair within 24 hours\./.test(m.text)),
    "lead notified with two sentences after 24h with no progress");
  const waiting = hub.read("trouble", { id: issue.id });
  assert.equal(waiting.state, "human", "24h idle without proof hands back to owner instead of closing solved");
  assert.equal(hub.dueAt(key), undefined);
  assert.equal(hub.tables.task.count("kind='fix'"), 1);
});

test("a landing goes back to its author without a second writer; only failure or departure creates an urgent repair", t => {
  const { hub } = terminal(t);
  for (const end of ["failed", "left"]) {
    const author = person(hub, "author-" + end);
    const t = addTask(hub, { title: "Join " + end, zone: "core", owner: author.name, state: "landing" }, "Lee");
    const fail = () => {
      hub.emit("repo.conflict", { level: 2, zone: "core", ref: "task/" + t.id, detail: "conflict in notes" });
      sendBack(hub, hub.tables.task.get(t.id), "hub", "Resolve the overlap.");
    };
    fail();
    const row = () => hub.read("troubles").rows.find(r => r.task === t.id);
    assert.equal(row().helper, t.id);
    assert.equal(hub.tables.task.get(t.id).state, "doing");
    assert.equal(hub.tables.task.count("json_extract(spec, '$.trouble')=?", row().id), 0);
    if (end === "failed") {
      hub.tables.task.set(t.id, { state: "landing" });
      fail();
    } else {
      hub.tables.session.set(author.name, { ended: hub.now() });
      move(hub, t.id, "ready", "hub", { owner: null });
    }
    const helper = hub.tables.task.get(row().helper);
    assert.equal(helper.kind, "fix");
    assert.equal(helper.priority, 0);
    assert.equal(hub.tables.task.get(t.id).state, "waiting");
    assert.ok(!startable(hub).some(r => r.id === t.id));
  }
});

test("paper sizes and numbered devices survive the log; generated agent handles do not", t => {
  const hub = kernel(t);
  addTask(hub, { zone: "print", title: "更正印刷纸型为 A4" }, "print-t6-deepseek");
  const [row] = hub.read("log", { kind: "task.added" });
  assert.equal(row.text, "DeepSeek added “更正印刷纸型为 A4”.");
  const e = hub.emit("artifact.kept", { by: "hub", data: { title: "Brief of print-t6-deepseek" } });
  assert.equal(e.data.title, "Brief of DeepSeek");
  // S5-07(5a): play sessions keep their distinct session handle instead of collapsing to "Play"
  addTask(hub, { zone: "print", title: "Demo note" }, "ledger-t8-play");
  const [playRow] = hub.read("log", { kind: "task.added", limit: 1 });
  assert.equal(playRow.text, "ledger-t8-play added “Demo note”.");
});

test("a plain assertion names the broken requirement in the log, issue and return, keeping the stack in detail", async t => {
  const { hub } = terminal(t), owner = person(hub, "author");
  const task = addTask(hub, { zone: "print", title: "张贴简报", owner: owner.name, state: "verify" }, "Lee");
  const trace = "node:internal/modules/run_main:111\nAssertionError [ERR_ASSERTION]: 需要印刷声明\n  at file:///private/check.mjs:12:10";
  syntheticRun(hub, { command: "node /private/check.mjs", task: task.id, zone: task.zone, session: "hub" }, { code: 1, output: trace });
  sendBack(hub, task, "hub", "Did not land on main: node /private/check.mjs: failed\n" + trace);
  const [issue] = hub.read("troubles").rows;
  assert.equal(issue.check, "需要印刷声明");
  const failed = hub.read("event", { seq: issue.log });
  const [returned] = hub.read("log", { kind: "task.doing" });
  for (const text of [issue.what, failed.text, returned.text]) {
    assert.match(text, /需要印刷声明/);
    assert.doesNotMatch(text, /check.mjs|ERR_ASSERTION|private/);
  }
  assert.equal(failed.detail, trace);
});

test("a missing lead whose automatic recovery failed needs the owner, not a repair that reports to the missing lead", async t => {
  const { hub, go } = terminal(t);
  const recover = t.mock.method(hub.modules.session, "recover", () => {});
  hub.tables.session.set("Lee", { state: "lost" });
  const lose = () => hub.emit("session.lost", { ref: "session/Lee", level: 2 });
  lose(); // try 1 immediately (0s)
  const [issue] = hub.read("troubles").rows, key = "trouble " + issue.id;
  for (let i = 0; i < 4; i++) {
    lose();
    if (hub.dueAt(key)) await go(key);
  }
  const [notice] = hub.read("notices").rows;
  assert.equal(hub.read("trouble", { id: issue.id }).state, "human");
  assert.equal(notice.type, "repair");
  assert.equal(notice.source, "trouble/" + issue.id);
  assert.ok(notice.urgent);
  assert.match(notice.title, /负责人/);
  assert.doesNotMatch(notice.title + notice.why, /Lee|session|swarm/);
  assert.equal(hub.tables.task.count("kind='fix'"), 0);
  assert.equal(hub.tables.message.count(), 0);
  hub.modules.human.settleNotice(hub, notice.id, { choice: "done", rev: notice.rev },
    { name: "user", role: "user", person: "user", trust: "own", proof: "device", final: true });
  await go(key);
  assert.equal(recover.mock.callCount(), 5);
  hub.emit("session.working", { ref: "session/Lee" });
  assert.equal(hub.read("trouble", { id: issue.id }).state, "watched");
  await go(key);
  assert.equal(hub.read("trouble", { id: issue.id }).state, "solved");
});

test("red manual checks and timed out commands stay in the log and never spend an agent", async t => {
  const { hub } = terminal(t);
  const task = addTask(hub, { title: "Red first", zone: "print", state: "doing", owner: "developer" }, "Lee");
  person(hub, "developer", { task: task.id, state: "working" });
  for (const [session, id] of [["Lee", undefined], ["developer", task.id]]) {
    syntheticRun(hub, { command: "test", task: id, session }, { code: 1, output: "not ok 1 - an expected red test\n# pass 0\n# fail 1" });
  }
  assert.equal(hub.read("troubles").rows.length, 0);
  assert.equal(hub.tables.task.count("kind='fix'"), 0);
  const logs = hub.read("log", { kind: "run.failed" });
  assert.equal(logs.length, 2);
  assert.ok(logs.every(row => row.more && row.class === "test" && !row.text.includes("will investigate")));
});

test("a pack that fails its landing sends one correction to its author, naming every part and the actual finding", t => {
  const { hub } = terminal(t), author = person(hub, "writer");
  const tasks = ["Report", "Poster"].map(title => addTask(hub, { title, zone: "print", state: "landing", pack: "print", owner: author.name }, "Lee"));
  hub.tx(() => sendBack(hub, tasks, "hub", "Did not land: node /private/check.mjs\nAssertionError [ERR_ASSERTION]: Missing caption"));
  assert.equal(hub.tables.message.count(), 1);
  const note = hub.tables.message.first();
  assert.match(note.text, /T1.*T2.*Missing caption/);
  assert.equal(hub.tables.task.count("state='doing' AND owner='writer'"), 2);
  assert.match(hub.read("log", { kind: "message.sent" })[0].text, /Missing caption/);
});

test("G1 a reader sees the unheld task title on an incident, never the held title", t => {
  const hub = kernel(t);
  hub.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  hub.tables.person.add({ id: "reader", salt: "test", at: 1 });
  hub.tables.granted.add({ person: "reader", zone: "core", level: 3, at: 1, by: "user" });
  const who = { name: "reader", person: "reader", trust: "member", proof: "terminal" };
  const task = addTask(hub, { zone: "core", title: "Core task title" }, "user");
  hub.tables.trouble.add({ class: "test", state: "open", cause: "check", title: "Failed", first: 1, last: 1,
    zone: "core", task: task.id, person: "user", scope: "zone", hub: "here" });
  const visible = () => hub.read("troubles", {}, who).rows[0].zh;
  assert.match(visible(), /Core task title/);
  hub.tables.task.set(task.id, { held: 1 });
  assert.doesNotMatch(visible(), /Core task title/);
});

test("S107 members see the gate of a visible trouble, without its control fields", t => {
  const hub = kernel(t);
  const now = hub.now();
  hub.tables.zone.add({ id: "core", title: "Core", opened: now });
  hub.tables.person.add({ id: "reader", salt: "test", at: now });
  hub.tables.granted.add({ person: "reader", zone: "core", level: 1, at: now, by: "user" });
  const who = { name: "reader", person: "reader", trust: "member", proof: "device" };
  const thing = "provider/service";
  const id = hub.tables.trouble.add({ class: "provider", state: "open", thing, cause: "service",
    title: "Outage", first: now, last: now, zone: "core", hub: "here" });
  hub.modules.trouble.gateResult(hub, thing, { ok: false, status: 503, until: now + 60000 });
  const gate = hub.read("trouble", { id }, who).gate;
  assert.equal(gate?.mode, "shut");
  assert.throws(() => hub.read("trouble", { id: String(id + 1), log: true }, who), { status: 404 });
  assert.equal(hub.read("trouble", { id: String(id), log: true }, who).evidence.unavailable, true);
  assert.deepEqual(Object.keys(gate).sort(), ["mode", "places", "until"]);
  assert.deepEqual(hub.read("troubles", {}, who).rows[0].gate, gate);
});

test("S107 a retry consumes its trace budget only on admission and sends attempt 31 to the lead", async t => {
  const { hub, go } = terminal(t);
  person(hub, "Astra", { state: "waiting" });
  const recover = t.mock.method(hub.modules.session, "recover", () => {});
  const day = new Date(hub.now()).toISOString().slice(0, 10);
  hub.store.run("INSERT INTO trace_budget(trace,day,used) VALUES('T9',?,29)", day);
  const { trouble } = hub.emit("session.waiting", { level: 2, ref: "session/Astra", trace: "T9", text: "Service unavailable" });
  const key = "trouble " + trouble;
  const used = () => hub.store.value("SELECT used FROM trace_budget WHERE trace='T9' AND day=?", day);
  assert.equal(used(), 29);
  await go(key);
  assert.equal(used(), 30);
  await go(key);
  assert.equal(used(), 30);
  assert.equal(recover.mock.callCount(), 1);
  assert.equal(hub.dueAt(key), undefined);
  assert.match(hub.tables.trouble.get(trouble).next, /协调员|coordinator/);
  assert.ok(hub.tables.message.count("text LIKE '%retry budget%'") > 0);
});

test("P11 an external effect with an unknown result is not replayed on the clock or by a retry click", async t => {
  const { hub } = terminal(t);
  person(hub, "Astra", { state: "waiting" });
  const recover = t.mock.method(hub.modules.session, "recover", () => {});
  const { trouble } = hub.emit("session.waiting", { level: 2, ref: "session/Astra",
    text: "The connection closed", class: "provider", code: "overloaded", data: { sent: "maybe" } });
  assert.equal(hub.dueAt("trouble " + trouble), undefined);
  await hub.do("trouble.retry", { words: [String(trouble)] });
  assert.equal(recover.mock.callCount(), 0);
  assert.match(hub.tables.trouble.get(trouble).next, /原操作|original job/);
});

test("S107 an abandoned probe backs off on the kernel clock and rejects the late result", t => {
  const hub = kernel(t), trouble = hub.modules.trouble;
  let now = 1_800_000_000_000;
  hub.now = () => now;
  hub.at = () => {};
  const target = "provider/sample@here";
  hub.live.waitingGates = new Set([target]);
  t.mock.method(hub.modules.dispatch, "wake", () => {});
  hub.tx(() => trouble.gateResult(hub, target, { ok: false, status: 503, until: now + 1000 }));
  now = trouble.gate(hub, target).until;
  hub.reactions.settle();
  const claim = hub.tx(() => trouble.claimProbe(hub, target, "probe"));
  assert.equal(claim.claimed, true);
  assert.equal(trouble.gate(hub, target).places, 0);
  now += 120_000;
  hub.reactions.settle();
  const shut = trouble.gate(hub, target);
  assert.equal(shut.mode, "shut");
  assert.ok(shut.until > now);
  const late = hub.tx(() => trouble.gateResult(hub, target, { ok: true, probeId: "probe", generation: claim.generation }));
  assert.equal(late.ignored, true);
  assert.deepEqual(trouble.gate(hub, target), shut);
});

test("S108 a human lead can silence maintenance only in a zone they lead", async t => {
  const hub = kernel(t);
  const now = hub.now();
  hub.tables.person.add({ id: "alice", salt: "test", at: now });
  for (const [zone, level] of [["core", 4], ["docs", 1]]) {
    hub.tables.zone.add({ id: zone, title: zone, opened: now });
    hub.tables.granted.add({ person: "alice", zone, level, at: now, by: "user" });
  }
  const who = { name: "alice", person: "alice", trust: "member", proof: "device" };
  const quiet = zone => hub.do("trouble.quiet", { words: ["machine/studio"],
    options: { ends: String(now + 60000), zone } }, who);
  await quiet("core");
  await assert.rejects(quiet("docs"), { status: 403 });
  assert.deepEqual(hub.store.all("SELECT zone FROM silence").map(r => r.zone), ["core"]);
});

test("G1 the public list and show commands resolve one visible trouble without scanning its history", t => {
  const hub = kernel(t);
  hub.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  hub.emit("hub.fault", { level: 2, text: "Unable to start a step", zone: "core", data: { step: "test" } });
  const read = (command, args) => {
    const op = [...hub.reads.values()].find(x => x.command === command);
    assert.ok(op && !op.legacy, command);
    return hub.read(op.name, args);
  };
  const [row] = read("trouble.list", { zone: "core" }).rows;
  const plans = [], get = hub.store.get.bind(hub.store), all = hub.store.all.bind(hub.store);
  const explain = fn => (sql, ...args) => {
    if (/FROM trouble WHERE/i.test(sql)) plans.push(...all("EXPLAIN QUERY PLAN " + sql, ...args).map(r => r.detail));
    return fn(sql, ...args);
  };
  t.mock.method(hub.store, "get", explain(get));
  t.mock.method(hub.store, "all", explain(all));
  assert.equal(read("trouble.show", { id: String(row.id) }).id, row.id);
  assert.ok(plans.some(p => p.includes("SEARCH trouble USING INTEGER PRIMARY KEY")), plans.join("\n"));
  const recent = all("EXPLAIN QUERY PLAN SELECT id FROM trouble WHERE solved IS NULL AND era IS NULL ORDER BY last DESC LIMIT 5");
  assert.match(recent.map(r => r.detail).join(" "), /trouble_open_time/);
  assert.throws(() => read("trouble.list", { class: "blarg" }), e => e.code === "missing" && /no class blarg:.*network/.test(e.message));
  assert.equal(read("trouble.list", { class: "hub,network" }).rows.length, 1);
});

test("clock jump opens a machine/clock.jump trouble without spawning a rogue repair task", async t => {
  let wall = 1_750_000_000_000, steady = 0;
  const hub = kernel(t);
  hub.now = () => wall;
  hub.clock.steady = () => steady;
  hub.clock.start();
  t.after(() => hub.clock.close());
  wall += 10 * 3_600_000;
  steady += 10_000;
  hub.clock.pulse();
  const rows = hub.read("troubles").rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].class, "machine");
  assert.equal(rows[0].code, "clock.jump");
  assert.equal(rows[0].title, "系统时钟跳变");
  assert.equal(rows[0].zh, "系统时钟跳变");
  assert.equal(rows[0].state, "open");
  assert.equal(rows[0].helper, null);
  assert.equal(hub.tables.task.count("zone = 'swarm'"), 0);
  assert.equal(hub.tables.task.count("kind = 'fix'"), 0);

  // English board writes English title while still providing zh read field.
  const enHub = kernel(t);
  enHub.setTo("userLanguage", "en");
  let enWall = 1_750_000_000_000, enSteady = 0;
  enHub.now = () => enWall;
  enHub.clock.steady = () => enSteady;
  enHub.clock.start();
  t.after(() => enHub.clock.close());
  enWall += 10 * 3_600_000;
  enSteady += 10_000;
  enHub.clock.pulse();
  const enRows = enHub.read("troubles").rows;
  assert.equal(enRows[0].title, "The system clock jumped");
  assert.equal(enRows[0].zh, "系统时钟跳变");
});

test("#36647 no signed-in agent skips repair tasks with a localized one-sentence notice, and healing closes repair tasks and notices", async t => {
  // 1. Live board with no signed-in agent program (zh): zero repair tasks, one Chinese notice, auto-closes on heal.
  const hubZh = kernel(t);
  hubZh.setTo("userLanguage", "zh");
  hubZh.setTo("dispatch", true);
  hubZh.after = () => {};
  await hubZh.modules.resource.report(hubZh, { cores: 4, cpu: 0, memory: 16, free: 12, disk: 80, totalDisk: 100, has: ["git"] });
  hubZh.emit("hub.fault", { level: 3, by: "hub", text: "Cannot reach upstream", data: { step: "sync" } });
  const [trZh] = hubZh.read("troubles").rows;
  assert.equal(trZh.state, "human");
  assert.equal(trZh.helper, null);
  assert.match(trZh.title, /^调度服务内部故障：sync$/);
  assert.equal(hubZh.tables.task.count("kind = 'fix'"), 0);
  const [nZh] = hubZh.read("notices").rows;
  assert.equal(nZh.type, "repair");
  assert.equal(nZh.source, "trouble/" + trZh.id);
  assert.equal(nZh.title, "调度服务内部故障：sync");
  assert.match(nZh.why, /未登录.*swarm connect/);
  // Also verify dispatch impossible/stranded notices follow userLanguage on zh and en boards.
  hubZh.tables.zone.add({ id: "core", title: "Core", opened: hubZh.now() });
  const tZh = addTask(hubZh, { zone: "core", title: "Check docs", state: "ready" }, "user");
  dispatch(hubZh);
  const impZh = hubZh.tables.notice.first("WHERE source = 'dispatch:signin:user'");
  assert.ok(impZh);
  assert.match(impZh.title, /尚未登录/);
  assert.match(impZh.why, /swarm connect/);
  // Stranded notice when a required machine goes away is also localized in zh.
  hubZh.tables.resource.put({ id: "spare", kind: "machine", node: "spare", person: "user", state: "away", have: { cores: 4, memory: 16, disk: 80, jobs: 4 }, free: { cores: 4, memory: 16, disk: 80, jobs: 4 }, seen: hubZh.now(), n: 1 });
  const tAwayZh = addTask(hubZh, { zone: "core", title: "Run on spare", state: "ready", spec: { limits: { on: "spare" } } }, "user");
  dispatch(hubZh);
  const awayZh = hubZh.tables.notice.first("WHERE source = 'dispatch:away:spare'");
  assert.ok(awayZh);
  assert.match(awayZh.title, /spare 已离线/);

  // Healing closes the trouble's repair notice without opening a cancelled-repair notice.
  hubZh.tx(() => hubZh.modules.trouble.solved(hubZh, hubZh.tables.trouble.get(trZh.id)));
  assert.equal(hubZh.tables.trouble.get(trZh.id).state, "solved");
  assert.equal(hubZh.tables.notice.get(nZh.id).state, "gone");
  assert.equal(hubZh.tables.notice.count("source = ? AND state = 'open'", "trouble/" + trZh.id), 0);

  // 2. English board with no signed-in agent: English title, one English sentence telling what is wrong and what to do.
  const hubEn = kernel(t);
  hubEn.setTo("userLanguage", "en");
  hubEn.setTo("dispatch", true);
  hubEn.after = () => {};
  await hubEn.modules.resource.report(hubEn, { cores: 4, cpu: 0, memory: 16, free: 12, disk: 80, totalDisk: 100, has: ["git"] });
  hubEn.emit("hub.fault", { level: 3, by: "hub", text: "Cannot reach upstream", data: { step: "sync" } });
  const [trEn] = hubEn.read("troubles").rows;
  assert.equal(trEn.state, "human");
  assert.equal(hubEn.tables.task.count("kind = 'fix'"), 0);
  const [nEn] = hubEn.read("notices").rows;
  assert.equal(nEn.title, "The hub could not finish an operation: sync");
  assert.match(nEn.why, /no agent program is signed in.*swarm connect/i);
  hubEn.tables.zone.add({ id: "core", title: "Core", opened: hubEn.now() });
  const tEn = addTask(hubEn, { zone: "core", title: "Check docs", state: "ready" }, "user");
  dispatch(hubEn);
  const impEn = hubEn.tables.notice.first("WHERE source = 'dispatch:signin:user'");
  assert.ok(impEn);
  assert.match(impEn.title, /no agent program is signed in/i);

  // 3. When an agent IS signed in, repair task is created in owner's language; when trouble heals (even while helper is held/doing with impossible notice), helper is dropped and notices are closed with NO "Review the cancelled repair" notice.
  const { hub } = terminal(t);
  hub.setTo("userLanguage", "zh");
  await testOffers(hub);
  hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
  hub.emit("hub.fault", { zone: "core", level: 3, by: "hub", text: "Queue stalled", data: { step: "drain" } });
  const [issue] = hub.read("troubles").rows;
  assert.equal(issue.state, "helped");
  const helper = hub.tables.task.get(issue.helper);
  assert.ok(helper);
  assert.match(helper.title, /^修复：调度服务内部故障：drain$/);
  // Move helper to doing + attach an impossible notice and a trouble notice to test full cleanup on heal.
  move(hub, helper.id, "doing", "Lee", { owner: "Sam" });
  const extraImp = hub.modules.human.raise(hub, {
    type: "news", source: "impossible/" + helper.id, cause: "impossible:" + helper.id,
    zone: "core", title: "T" + helper.number + " 无法运行：测试", why: "测试"
  });
  const extraTr = hub.modules.human.raise(hub, {
    type: "news", source: "trouble/" + issue.id, cause: "repair:" + issue.id,
    zone: "core", title: "故障提醒", why: "等待恢复"
  });
  const sharedSole = hub.modules.human.raise(hub, {
    type: "news", source: "dispatch:signin:user", cause: "dispatch:signin:user",
    zone: "core", about: ["task/" + helper.id], title: "工作已暂停：尚未登录任何 Agent 程序", why: "测试"
  });
  const otherTask = addTask(hub, { zone: "core", title: "Other task", state: "ready" }, "user");
  const sharedMulti = hub.modules.human.raise(hub, {
    type: "news", source: "dispatch:away:spare", cause: "dispatch:away:spare",
    zone: "core", about: ["task/" + helper.id, "task/" + otherTask.id], title: "工作已暂停：spare 已离线", why: "测试"
  });
  hub.tx(() => hub.modules.trouble.solved(hub, hub.tables.trouble.get(issue.id)));
  assert.equal(hub.tables.trouble.get(issue.id).state, "solved");
  assert.equal(hub.tables.task.get(helper.id).state, "dropped");
  assert.equal(hub.tables.notice.get(extraImp.id).state, "gone");
  assert.equal(hub.tables.notice.get(extraTr.id).state, "gone");
  assert.equal(hub.tables.notice.get(sharedSole.id).state, "gone");
  assert.equal(hub.tables.notice.get(sharedMulti.id).state, "open");
  assert.deepEqual(hub.tables.notice.get(sharedMulti.id).about, ["task/" + otherTask.id]);
  assert.equal(hub.tables.notice.count("source = ? AND state = 'open'", "trouble/" + issue.id), 0);
});

test("trouble.audit re-raises notice for state='human' even when future due is set, without audit.repeated", async t => {
  const hub = kernel(t);
  await hub.do("zone.open", { words: ["core"] });
  const now = hub.now();
  const ev = hub.emit("session.blocked", { ref: "session/ada", zone: "core", by: "hub", text: "needs permission" });
  const notice = hub.modules.human.raise(hub, {
    type: "repair", source: "trouble/1", data: { id: "1" }, zone: "core", title: "Old ask", why: "closed earlier", steps: ["act"]
  });
  hub.tables.notice.set(notice.id, { state: "settled" });
  const id = hub.tables.trouble.add({
    class: "access", code: "blocked", thing: "session/ada", hub: "here", zone: "core",
    title: "Blocked session", what: "Waiting for permission", state: "human",
    notice: "N" + notice.id, due: now + 600_000, log: ev.seq, first: now, last: now, seen: 1, fixes: 0
  });

  hub.modules.trouble.audit(hub);
  const after1 = hub.tables.trouble.get(id);
  assert.notEqual(after1.notice, "N" + notice.id, "audit must raise a fresh open notice");
  assert.equal(after1.due, null, "ask() must clear stale future due");
  assert.equal(hub.tables.notice.get(Number(after1.notice.slice(1)))?.state, "open");
  assert.equal(hub.events.count("kind='audit.repeated'"), 0);

  // Second audit finds nothing broken and emits no audit.repeated
  hub.modules.trouble.audit(hub);
  assert.equal(hub.events.count("kind='audit.repeated'"), 0);
});

test("non-exhausted limit.low warning with until does not shut the account gate", t => {
  const hub = kernel(t);
  const until = hub.now() + 5 * 24 * 3_600_000;
  hub.emit("limit.low", {
    ref: "account/claude", by: "hub", level: 1,
    data: { used: 0.96, window: "week", until }
  });
  const gate = hub.tables.gate.get("account/claude");
  assert.ok(!gate || gate.mode !== "shut", "limit.low warning must not shut account gate");
});

test("trouble.start() stays fast on hundreds of open troubles without signed-in agents and caps repairs when signed in", async t => {
  const hub = kernel(t);
  hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
  await hub.modules.resource.report(hub, { cores: 4, cpu: 0, memory: 16, free: 12, disk: 80, totalDisk: 100, has: ["git"] });
  const now = hub.now();
  hub.store.tx(() => {
    hub.store.run(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<=500)
      INSERT INTO trouble(id, class, code, thing, hub, zone, title, what, state, first, last, fixes)
      SELECT n, 'test', 'check.failed', 'check/'||n, 'here', 'core', 'Check '||n, 'Failed '||n, 'open', ?+n, ?+n, 0 FROM ids`, now, now);
  });
  const t0 = performance.now();
  hub.modules.trouble.start(hub);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 500, "trouble.start() without agents must stay fast, got " + elapsedMs.toFixed(1) + "ms");
  assert.equal(hub.tables.notice.count("state='open'"), 0, "must not flood human notices on boot without signed-in agents");
  assert.equal(hub.tables.task.count("state='ready'"), 0);

  // With a signed-in agent, repairs are capped at repairsAtOnce (zoneMax=2, totalMax=4) and stay bounded.
  await testOffers(hub);
  const t1 = performance.now();
  hub.modules.trouble.start(hub);
  const elapsedWithAgent = performance.now() - t1;
  assert.ok(elapsedWithAgent < 1000, "trouble.start() with signed-in agent must stay fast, got " + elapsedWithAgent.toFixed(1) + "ms");
  assert.equal(hub.tables.task.count("json_extract(spec,'$.trouble') IS NOT NULL"), 2, "must cap repair tasks to zoneMax=2");
});

test("#36951 repair notices normalize steps to objects, keep bilingual metadata, and translate row.what in ZH", async t => {
  const { showNotice } = await import("../modules/human/notice.mjs");
  const { validateQuestion } = await import("../modules/human/words.mjs");
  const { ask } = await import("../modules/trouble/response.mjs");

  const q = validateQuestion({ title: "Check host", why: "Needs manual check.", steps: ["Run swarm connect."] }, { form: "act" });
  assert.deepEqual(q.steps, [{ n: 1, do: "Run swarm connect." }]);

  const hub = kernel(t);
  hub.setTo("userLanguage", "zh");
  hub.setTo("dispatch", true);
  hub.after = () => {};
  await hub.modules.resource.report(hub, { cores: 4, cpu: 0, memory: 16, free: 12, disk: 80, totalDisk: 100, has: ["git"] });
  hub.tables.zone.add({ id: "core", title: "Kernel and store", opened: hub.now() });
  const work = addTask(hub, { zone: "core", title: "Keep the index right", state: "doing" }, "user");
  hub.emit("run.failed", {
    ref: "run/1", zone: "core", level: 2, by: "Kimi",
    data: {
      say: "{who} found a failing check for “{title}” after {time}; the hub will investigate.",
      who: "Kimi", title: "Keep the index right", time: "41 s", task: work.id
    }
  });
  const [summary] = hub.read("notices").rows;
  assert.equal(summary.type, "repair");
  assert.equal(summary.repair.action, "noAgent");
  assert.equal(summary.repair.titleEn, "A check failed: Keep the index right");
  assert.equal(summary.repair.titleZh, "检查未通过：Keep the index right");
  assert.match(summary.repair.what, /Kimi found a failing check/);
  assert.match(summary.why, /41 秒后发现“Keep the index right”未通过检查，正在排查/);
  assert.doesNotMatch(summary.why, /found a failing check|the hub will investigate/);

  const full = showNotice(hub, summary.id);
  assert.equal(full.steps.length, 1);
  assert.equal(typeof full.steps[0], "object");
  assert.equal(full.steps[0].n, 1);
  assert.match(full.steps[0].en, /Confirm Done once resolved/);
  assert.match(full.steps[0].zh, /处理完成后点击完成/);

  // CLI text rendering must never print [object Object] for structured steps
  const shown = hub.read("notice", { id: "N" + summary.id });
  const textZh = hub.modules.human.reads.notice.words(shown, "zh");
  const textEn = hub.modules.human.reads.notice.words(shown, "en");
  assert.doesNotMatch(textZh + textEn, /\[object Object\]/);
  assert.match(textZh, /1\. 处理完成后点击完成/);
  assert.match(textEn, /1\. Confirm Done once resolved/);

  // Request-based repair notice (lead) also keeps bilingual title/why/steps
  const leadId = hub.tables.trouble.add({
    class: "crash", code: "session.lost", thing: "session/lead-1", hub: "here", zone: null,
    title: "Lead lost", what: "Lead lost pane", state: "open", first: hub.now(), last: hub.now(), fixes: 0
  });
  ask(hub, hub.tables.trouble.get(leadId), "lead");
  const leadNotice = hub.tables.notice.first("WHERE source = ?", "trouble/" + leadId);
  const leadFull = showNotice(hub, leadNotice.id);
  assert.equal(leadFull.repair.titleEn, "Please appoint a new lead");
  assert.equal(leadFull.repair.titleZh, "请让新的助手接任负责人");
  assert.match(leadFull.repair.whyEn, /Open a new assistant/);
  assert.match(leadFull.repair.whyZh, /负责人无法重新上线/);
  assert.equal(leadFull.steps[0].en, "Unread messages will pass to the new lead.");
});

test("S107 manual trouble retry keeps the provider Retry-After floor", async t => {
  const { hub } = terminal(t);
  person(hub, "Astra", { state: "waiting", zone: "core" });
  const recover = t.mock.method(hub.modules.session, "recover", () => {});
  const until = hub.now() + 120000;
  const { trouble } = hub.emit("session.waiting", { level: 2, ref: "session/Astra", zone: "core", text: "Service is rate limiting", class: "provider", code: "overloaded", data: { until, sent: "no" } });
  hub.reactions.settle();
  assert.equal(hub.tables.trouble.get(trouble).state, "retrying");
  await hub.do("trouble.retry", { words: [String(trouble)] });
  const row = hub.tables.trouble.get(trouble);
  assert.equal(row.state, "retrying");
  assert.ok(row.due >= until, "manual retry must not move due before the provider floor");
  assert.equal(hub.dueAt("trouble " + trouble), row.due);
  assert.equal(recover.mock.callCount(), 0, "no early session recovery");
});

