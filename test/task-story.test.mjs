import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { keep } from "../modules/context.mjs";
import { kernel } from "./kernel.mjs";
import { addTask, handIn, move } from "../modules/task.mjs";

test("a task brings the names and times of its neighbours across scopes, never hidden titles or notes", t => {
  const hub = kernel(t);
  const add = (id, extra) => addTask(hub, { id, title: id, ...extra }, "user");
  add("parent");
  add("base", { zone: "elsewhere", title: "Hidden title", held: 1 });
  add("main", { parent: "parent", needs: [{ needs: "base" }] });
  add("part", { parent: "main" });
  add("next", { needs: [{ needs: "main" }] });
  move(hub, "main", "doing", "writer");
  hub.emit("task.verify", { ref: "task/main", data: { state: "review", secret: "Private note" } });
  const visible = hub.read("task", { id: "main" }, { owner: false });
  assert.deepEqual(visible.related.map(r => r.id).sort(), ["base", "next", "parent", "part"]);
  assert.equal(visible.history.at(-2).from, "waiting");
  assert.equal(visible.history.at(-1).state, "review");
  assert.doesNotMatch(JSON.stringify(visible), /Hidden title|Private note/);
  const base = hub.read("task", { id: "main" }, { owner: true }).related.find(r => r.id === "base");
  assert.equal(base.title, "Hidden title");
  assert.equal(typeof base.created, "number");
});

test("a task cannot pull edges, parents or steps across a chapter cut, even when opened by number", t => {
  const hub = kernel(t);
  const add = (id, extra) => addTask(hub, { id, title: id, ...extra }, "user");
  add("old");
  add("before");
  const current = add("current", { parent: "old", needs: [{ needs: "before" }] });
  add("past", { parent: "current" });
  add("after", { needs: [{ needs: "current" }] });
  hub.store.run("UPDATE task SET era = 'earlier' WHERE id != 'current'");
  hub.store.run("UPDATE event SET era = 'earlier' WHERE ref != 'task/current'");
  hub.emit("task.changed", { ref: "task/old", text: "Do not mix chapters" });
  const row = hub.read("task", { id: "T" + current.number });
  assert.deepEqual([row.needs, row.after, row.children, row.related, row.parent], [[], [], [], [], undefined]);
  const old = hub.read("task", { id: "T1" });
  assert.equal(old.era, "earlier");
  assert.ok(old.history.length);
  assert.doesNotMatch(JSON.stringify(old), /Do not mix chapters/);
});

test("the newer event vocabulary leaves routine marks compact and keeps the original hand-in on each attempt", t => {
  const hub = kernel(t), { id } = addTask(hub, { title: "Pages", zone: "core" }, "lead");
  move(hub, id, "doing", "hub", { owner: "writer" });
  handIn(hub, id, "writer", { note: "Read a page" });
  move(hub, id, "doing", "reviewer", { story: "task.returned", text: "Page two is blank" });
  handIn(hub, id, "writer", { note: "Read all pages" });
  const { history, attempts } = hub.read("task", { id });
  assert.equal(history.find(r => r.kind === "task.doing").text, undefined);
  assert.deepEqual(attempts.map(r => r.note), ["Read a page", "Read all pages"]);
  assert.equal(attempts[0].reason, "Page two is blank");
});

test("a verdict without words of its own has none in the story, so that the page can name the tester instead", t => {
  const hub = kernel(t), { id } = addTask(hub, { title: "Pages", zone: "core" }, "lead");
  move(hub, id, "doing", "hub", { owner: "writer" });
  handIn(hub, id, "writer", { note: "Read all pages" });
  move(hub, id, "landing", "hub", { met: true, score: 1, story: "task.accepted" });
  assert.match(hub.store.value("SELECT text FROM event WHERE kind = 'task.landing'"), /see the details/);
  const { attempts } = hub.read("task", { id });
  assert.deepEqual([attempts.at(-1).review.passed, attempts.at(-1).review.text], [true, undefined]);
});

test("state intervals include returned work but not a reviewer’s wait in the build, even at equal times", t => {
  const hub = kernel(t);
  let at = 100;
  hub.now = () => at;
  const { id } = addTask(hub, { title: "Pages", zone: "core" }, "lead");
  at = 120;
  move(hub, id, "doing", "hub", { owner: "writer" });
  at = 160;
  handIn(hub, id, "writer", { note: "Read a page" });
  hub.events.add({ ref: "task/" + id, kind: "task.verify", text: "judges it", by: "reviewer", at: 170 });
  at = 180;
  move(hub, id, "doing", "reviewer", { story: "task.returned", text: "Page two is blank" });
  at = 190;
  handIn(hub, id, "writer", { note: "Read all pages" });
  hub.events.add({ ref: "task/" + id, kind: "task.verify", text: "judges it", by: "reviewer", at: 205 });
  at = 230;
  move(hub, id, "done", "reviewer", { story: "task.accepted", text: "Nine cases passed" });
  const r = hub.read("task", { id });
  assert.equal(r.duration, 130);
  assert.deepEqual(r.spans.map(s => [s.state, s.ms]), [
    ["ready", 20], ["doing", 40], ["handed", 10], ["verify", 10], ["doing", 10], ["handed", 15], ["verify", 25], ["done", 0]
  ]);
  assert.equal(r.durations.doing, 50);
  assert.equal(r.durations.verify, 35);
  assert.deepEqual(r.attempts.map(a => [a.by, a.ms, a.handed, a.note, a.review.passed, a.review.text]), [
    ["writer", 40, 160, "Read a page", false, "Page two is blank"],
    ["writer", 10, 190, "Read all pages", true, "Nine cases passed"]
  ]);
  assert.equal(r.attempts[0].returned, 180);
  assert.equal(r.attempts[0].review.ms, 10);
});

test("session and task stories use the same dated messages, helpers, files, decisions, tests, context and token evidence", t => {
  const hub = kernel(t), { message, receipt, artifact, run, session } = hub.tables;
  hub.now = () => 100;
  const base = addTask(hub, { title: "Paper", state: "done", spec: { said: "Parsed" } }, "user");
  const { id } = addTask(hub, { title: "Read", needs: [{ needs: base.id }], owner: "writer", state: "doing" }, "user");
  const add = (name, extra) => session.add({ name, model: "astra", since: 100, role: "build", state: "working", task: id, ...extra });
  add("writer", { context: 55, moved: 199, ended: 200, state: "closed" });
  add("assistant", { parent: "writer", ended: 185, note: "Checked the last page" });
  hub.events.add({ ref: "session/writer", at: 100, kind: "session.working", data: { context: 15 } });
  hub.events.add({ ref: "session/writer", at: 165, kind: "session.idle", data: { context: 41 } });
  const ask = message.add({ at: 135, kind: "question", sender: "writer", to: ["reviewer"], text: "All pages?", task: id, answered: 140 });
  message.add({ at: 140, kind: "answer", sender: "reviewer", to: ["writer"], text: "Yes", re: ask, thread: ask });
  const note = message.add({ at: 150, kind: "decision", sender: "reviewer", to: ["writer"], text: "Ship" });
  receipt.add({ message: note, reader: "writer" });
  message.add({ at: 154, kind: "result", sender: "writer", to: ["lead"], text: "Old words", task: id, era: "old" });
  addTask(hub, { title: "Publish?", kind: "decision", spec: { about: id, answer: "Yes" }, state: "done" }, "user");
  artifact.add({ at: 160, kind: "report", title: "All pages", task: id, session: "writer", path: "/private/no.txt" });
  run.add({ at: 155, session: "writer", state: "passed", seconds: .024, passed: 9, command: "private command", task: id });
  hub.store.run("INSERT INTO usage(hour,session,task,account,model,input,output,read,write,turns,cost,samples) VALUES(0,?,?,?,?,2,5,3,4,1,.25,?)",
    "writer", id, "private account", "astra", '[[130,2,3,4,5,15,"250000000",2,null,null]]');
  const task = hub.read("task", { id }), work = hub.read("session", { id: "writer" });
  assert.deepEqual(task.decisions.map(d => d.answer), ["Yes"]);
  assert.equal(task.related[0].note, "Parsed");
  assert.equal(work.tasks[0].title, "Read");
  assert.equal(work.messages[1].contextOnly, true);
  assert.ok(!work.messages[2].contextOnly);
  assert.equal(work.tasks[0].part, "build");
  assert.equal(work.people.writer.model, "astra");
  assert.equal(work.window, 1050000);
  assert.deepEqual(work.contexts.map(a => a.context), [15, 41, 55]);
  assert.deepEqual(work.spans.map(s => s.ms), [65, 35, 0]);
  for (const story of [task, work]) {
    assert.equal(story.helpers[0].name, "assistant");
    assert.equal(story.helpers[0].note, "Checked the last page");
    assert.equal(story.runs[0].end, 179);
    assert.equal(story.runs[0].passed, 9);
    assert.equal(story.files[0].title, "All pages");
    assert.deepEqual(story.messages.map(m => m.text), ["All pages?", "Yes", "Ship"]);
    assert.equal(story.messages[1].re, ask);
    assert.equal(story.tokens, 14);
    assert.equal(story.cost, .25);
    assert.equal(story.usage[0].at, 130);
    assert.equal(story.usage[0].durationMs, 15);
    assert.doesNotMatch(JSON.stringify(story), /private command|private account|private\/no|Old words/);
  }
  hub.store.run("UPDATE message SET held = 1");
  hub.store.run("UPDATE task SET held = 1 WHERE id = ?", base.id);
  hub.store.run("UPDATE artifact SET held = 1");
  const publicTask = hub.read("task", { id }, { owner: false });
  assert.doesNotMatch(JSON.stringify(publicTask), /All pages|Parsed|Publish|Ship|0\\.25|private/);
  assert.equal(publicTask.tokens, 14);
});

test("imported verdicts and hourly-only token records keep their true granularity", t => {
  const hub = kernel(t);
  hub.now = () => 5000;
  const verdicts = [{ at: new Date(3030).toISOString(), session: "reader", verdict: "changes", public: "Page two is blank", publicZh: "第二页为空" }];
  const { id } = addTask(hub, { title: "Pages", state: "doing", spec: { verdicts } }, "user");
  hub.tables.task.set(id, { created: 100, started: 100 });
  hub.store.run("DELETE FROM event WHERE ref = ?", "task/" + id);
  for (const [at, kind, by, text, state] of [
    [100, "doing", "writer"], [1500, "verify", "writer", "handed in"], [1900, "verify", "reader", "judges it"],
    [3035, "doing", "engine", "reader", "changes"], [3200, "doing", "writer"]
  ]) hub.events.add({ at, kind: "task." + kind, ref: "task/" + id, by, text, data: { state } });
  hub.store.run("INSERT INTO usage(hour,session,task,account,model,input,output,read,write,turns,cost) VALUES(0,'writer',?,'acct','astra',2,3,4,1,2,.2)", id);
  const r = hub.read("task", { id });
  assert.equal(r.usage[0].hourly, true);
  assert.equal(r.attempts.length, 2);
  assert.equal(r.attempts[0].review.by, "reader");
  assert.equal(r.attempts[0].review.zh, "第二页为空");
  assert.equal(r.attempts[0].review.ms, 1130);
  assert.equal(r.attempts[1].ms, 1800);
});

test("the file lead skips boilerplate and code, respects withheld files and stays short", async t => {
  const hub = kernel(t);
  const add = (kind, text) => keep(hub, { title: "Writer report", kind, text }, "user").id;
  const id = add("report", "# Writer report\n\n**Result**\n\n`npm test`\n\nReading now works page by page. Further details.");
  add("brief", "Read this first: it stands above everything else.\n\n**Your piece.** Keep every page in order. Check duplicates.");
  add("report", "# 结果\n\n已修复末页丢失的问题。请再验证一次。");
  const files = hub.read("artifacts").rows.reverse();
  assert.deepEqual(files.map(f => f.lead), [
    "Reading now works page by page. Further details.", "Keep every page in order. Check duplicates.", "已修复末页丢失的问题。请再验证一次。"
  ]);
  const raw = "All checks on `core/paper` passed at SHA `a70deff`. Only the preview remains.";
  assert.equal((await hub.read("artifact", { id: add("report", "# Result\n" + raw) })).lead, raw);
  const verdict = JSON.stringify({ objections: [{ severity: "blocker", problem: "A page is missing." }] });
  assert.equal((await hub.read("artifact", { id: add("verdict", verdict) })).lead, "A page is missing.");
  hub.tables.artifact.set(id, { held: 1 });
  assert.throws(() => hub.read("artifact", { id }, { owner: false }), { status: 404 });
});

test("handover and a repeated hand-in do not add attempts, holds are separate, and a failed landing can be retried", t => {
  const hub = kernel(t);
  hub.now = () => 900;
  const verdicts = [{ session: "tester", verdict: "changes", at: 255, public: "Two pages missing",
    objections: [{ severity: "blocker", problem: "Last two pages disappear", proposal: "Read through the end" }] }];
  const { id } = addTask(hub, { title: "Pages", state: "done", spec: { verdicts } }, "user");
  hub.tables.task.set(id, { created: 10, started: 10, finished: 800 });
  hub.store.run("DELETE FROM event WHERE ref = ?", "task/" + id);
  const event = (at, kind, by, text, data) => hub.events.add({ ref: "task/" + id, at, kind, by, text, data });
  event(10, "task.doing", "writer");
  event(30, "task.verify", "writer", "handed in");
  event(40, "task.verify", "writer", "handed in");
  event(50, "task.doing", "writer-2");
  event(55, "repo.conflict", "writer-2", "", { meets: ["a/reader.ts"] });
  event(100, "task.verify", "writer-2", "handed in");
  event(120, "task.doing", "coord", "HOLD for the owner", { state: "changes" });
  event(190, "task.verify", "coord", "Handed in at a checkpoint");
  event(200, "task.verify", "tester", "judges it");
  event(240, "task.doing", "writer-3");
  event(250, "task.doing", "coord", "", { state: "changes" });
  event(350, "task.verify", "writer-3", "handed in");
  event(400, "task.landing", "hub");
  event(410, "repo.failed", "hub", "", { red: ["test/ui.ts:1 ✖ last page (1.2ms)"] });
  event(500, "task.doing", "writer-4");
  event(600, "task.verify", "writer-4", "handed in");
  event(650, "task.landing", "hub");
  event(750, "repo.landed", "writer-4", "", { seconds: .1 });
  event(800, "task.done", "hub");
  const r = hub.read("task", { id });
  assert.deepEqual(r.attempts.map(a => [a.at, a.end]), [[10, 100], [255, 350], [500, 600]]);
  const [first, second, third] = r.attempts;
  assert.deepEqual(first.sessions.map(s => s.name), ["writer", "writer-2"]);
  assert.deepEqual(first.conflicts, { n: 1, files: ["reader.ts"] });
  assert.equal(first.review.points[0].remedy, "Read through the end");
  assert.deepEqual(r.holds.map(h => [h.at, h.end, h.ms]), [[120, 190, 70]]);
  assert.equal(r.durations.held, 70);
  assert.equal(second.landing.ok, false);
  assert.deepEqual(second.failed, ["last page"]);
  assert.equal(third.landing.ok, true);
  assert.deepEqual(r.landed, { at: 750, ms: 100, by: "writer-4" });
});

test("an incoming edge cannot be used before its source is ready, and unfinished work has no fabricated join", t => {
  const hub = kernel(t);
  hub.now = () => 600;
  const base = addTask(hub, { title: "Pages", state: "done", created: 100, finished: 300 }, "lead");
  const item = addTask(hub, { title: "Index", needs: [{ needs: base.id }], state: "doing", created: 110, started: 150 }, "lead");
  const next = addTask(hub, { title: "Search", needs: [{ needs: item.id }], created: 200 }, "lead");
  const step = at => hub.events.add({ at, kind: "task.doing", ref: "task/" + item.id, by: "author" });
  step(150);
  const read = () => hub.read("task", { id: item.id });
  assert.equal(read().edges[0].used, undefined);
  step(350);
  assert.equal(read().edges[0].used, 350);
  assert.equal(read().outgoing[0].id, next.id);
  assert.ok(read().outgoing[0].began == null);
});

test("parallel reviewers keep their own time and findings, and coordination is not another build", t => {
  const hub = kernel(t);
  hub.now = () => 400;
  const verdicts = [{ session: "a", at: 190, verdict: "changes", public: "A missing page" },
    { session: "b", at: 210, verdict: "changes", public: "Wrong type" }];
  const { id } = addTask(hub, { title: "Read", created: 10, started: 10, state: "done", finished: 400, spec: { verdicts } }, "lead");
  hub.tables.session.add({ name: "planner", since: 30, role: "coord", model: "astra", state: "closed", ended: 350 });
  const event = (at, kind, by, text) => hub.events.add({ ref: "task/" + id, kind: "task." + kind, at, by, text });
  event(10, "doing", "worker");
  event(90, "verify", "worker", "handed in");
  event(100, "verify", "a", "judges it");
  event(120, "verify", "b", "judges it");
  event(232, "doing", "worker-2");
  event(265, "verify", "worker-2", "handed in");
  event(275, "verify", "c", "judges it");
  event(300, "doing", "planner");
  event(400, "done", "lead");
  const r = hub.read("task", { id });
  assert.equal(r.attempts.length, 2);
  assert.deepEqual(r.attempts[0].reviews.map(v => [v.by, v.ms, v.text]), [["a", 90, "A missing page"], ["b", 90, "Wrong type"]]);
  assert.equal(r.attempts[1].review.passed, undefined);
  assert.equal(r.attempts[1].review.end, 300);
  assert.equal(r.spans.find(s => s.at === 300).part, "lead");
});

test("a step that the hub made for a session names the session itself, not the name made for reading it", t => {
  const hub = kernel(t), { id } = addTask(hub, { title: "Pages", zone: "core" }, "lead");
  hub.store.run("INSERT INTO session (name, model, role, task, since, state) VALUES ('core-t1-kimi', 'kimi', 'build', ?, ?, 'working')", id, hub.now());
  move(hub, id, "doing", "hub", { owner: "core-t1-kimi", data: { who: "core-t1-kimi" } });
  const { attempts, history } = hub.read("task", { id }, { owner: true });
  assert.equal(history.find(e => e.kind === "task.doing").by, "core-t1-kimi");
  assert.deepEqual(attempts.flatMap(a => a.sessions.map(s => s.name)), ["core-t1-kimi"]);
});
