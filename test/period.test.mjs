import "./home.mjs";
import { replay } from "../modules/board/replay.mjs";
import { prepare } from "../surface/local.mjs";
import { kernel, person, root, speaker } from "./kernel.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { read as readCommand } from "../core/access.mjs";
import { keep } from "../modules/context.mjs";
import { post } from "../modules/message.mjs";
import { addTask, move, startable } from "../modules/task.mjs";
import { book } from "../modules/usage.mjs";

async function cut(hub, name, options = {}) {
  if (!options.dry && !options.base) return hub.do("chapter.close", { words: [name], options });
  const fn = hub.verbs.get("chapter.close");
  const { args } = await prepare({ functions: [fn] }, { name: fn.name, args: { name, ...options } }, { cwd: root });
  return hub.commit(() => fn.run(hub, args, { name: "user", role: "user" }), { dry: options.dry });
}
const page = (hub, period) => hub.read("boot", { period });
function seed(t) {
  const hub = kernel(t);
  hub.modules.search.start(hub);
  hub.now = () => 3600100;
  const s = person(hub, "author", { title: "Cardamom session", task: "story", since: 3600000, ended: 3600090, state: "closed" });
  const receiver = person(hub, "inbox", { state: "blocked", zone: "work" });
  hub.tx(() => {
    const work = addTask(hub, { id: "story", zone: "core", title: "Cardamom task", owner: s.name, state: "done" }, "user");
    hub.touch("session/" + s.name);
    const asked = post(hub, { from: s, to: [receiver.name], text: "Cardamom message", kind: "question" });
    hub.tables.message.set(asked.id, { state: "done", closed: hub.now(), wake: null, plan: { why: "due" } });
    keep(hub, { title: "Cardamom file", url: "https://example.org", task: work.id, name: "spice" }, s.name);
    hub.tables.run.add({ zone: s.zone, at: hub.now(), state: "passed", label: "Cardamom run", task: work.id, session: s.name });
    hub.emit("note", { text: "Cardamom log", ref: "task/" + work.id, zone: s.zone, by: s.name });
    hub.tables.trouble.add({ id: 101, class: "test", state: "solved", title: "Cardamom trouble", zone: s.zone,
      first: hub.now(), last: hub.now(), solved: hub.now(), task: work.id });
    book(hub, s, [{ at: hub.now(), account: "trial/cheapest", input: 42, output: 1, read: 0, write: 0, cost: 0 }]);
  });
  return hub;
}

test("chapter close and reopen log lines name the chapter instead of the work", async t => {
  const hub = kernel(t);
  addTask(hub, { zone: "core", kind: "request", title: "Release", state: "done" }, "user");
  await cut(hub, "Atlas work", { zone: "core" });
  const closed = hub.events.first("WHERE kind='board.cut'");
  assert.match(closed.text, /“Atlas work”/);
  assert.doesNotMatch(closed.text, /the work/);
  await hub.do("chapter.reopen", { words: ["Atlas work"] });
  const joined = hub.events.first("WHERE kind='board.join'");
  assert.match(joined.text, /“Atlas work”/);
});

test("a chapter leaves active discussions and their entire threads current without tagging receipts", async t => {
  const h = kernel(t);
  const from = person(h, "author", { state:"blocked" }), reader = person(h, "recipient", { state:"blocked" });
  const first = post(h, { from, to:[reader.name], text:"Context" });
  const question = post(h, { from, to:[reader.name], text:"Still open?", kind:"question", re:first.id });
  const done = post(h, { from, to:[reader.name], text:"Closed thread" });
  const receipts = h.tables.receipt.all();
  await cut(h,"closed");
  assert.equal(h.tables.message.get(done.id).era,"closed");
  assert.equal(h.tables.message.get(first.id).era,null);
  assert.equal(h.tables.message.get(question.id).era,null);
  assert.deepEqual(h.tables.receipt.all(),receipts);
  assert.equal(h.tables.unread.count(),2);
});

test("a replay keeps all the addressed seats but counts the message just once", t => {
  const hub = kernel(t), people = ["ann", "ben", "cam"].map(name => person(hub, name)), now = hub.now();
  hub.now = () => now;
  hub.tx(() => {
    for (const s of people) hub.emit("session.idle", { ref: "session/" + s.name, by: s.name, zone: s.zone });
    post(hub, { from: people[0], to: ["ben", "cam"], text: "Please check the labels" });
  });
  hub.now = () => now + 1000;
  const { messages, audiences, deliveries, seats } = replay(hub, {}, { owner: true }), [, id, , , n, ...readers] = deliveries;
  assert.equal(messages.length, 7);
  assert.deepEqual([id, n, readers.map(i => seats[i])], [messages[3], 2, ["session/ben", "session/cam"]]);
  assert.deepEqual(audiences.map(([message, to]) => [message, to.map(a => a.replace("@", ""))]), [[id, ["ben", "cam"]]]);
});

test("a dry run writes nothing, cut keeps numbers and separates all history, join restores every row", async t => {
  const hub = seed(t), db = hub.store;
  const tables = ["task", "session", "message", "receipt", "artifact", "event", "run", "trouble", "usage", "found"];
  const before = () => tables.map(table => db.all("SELECT * FROM " + table + (table === "event" ? " WHERE kind NOT LIKE 'board.%'" : "")));
  const original = before();
  const preview = await cut(hub, "old", { dry: true });
  assert.equal(preview.tasks, 1);
  assert.equal(preview.tokens, 43);
  assert.deepEqual(before(), original);
  assert.equal(page(hub).periods.length, 0);
  await cut(hub, "old");
  const period = { period: "old" };
  assert.equal(page(hub).periods[0].files, 1);
  assert.equal(page(hub).periods[0].part, "all");
  assert.equal(page(hub).counts.messages, 0);
  assert.equal(page(hub, "old").counts.messages, 1);
  assert.equal(page(hub, "old").talk.open, 0);
  assert.equal(page(hub).talk.open, 0);
  for (const list of ["tasks", "messages", "sessions", "artifacts", "runs", "troubles", "log"]) {
    const args = list === "troubles" ? { state: "all" } : {};
    assert.doesNotMatch(JSON.stringify(hub.read(list, args)), /Cardamom/, list);
    assert.match(JSON.stringify(hub.read(list, { ...args, ...period })), /Cardamom/, list);
  }
  assert.equal(db.value("SELECT era FROM receipt"), null);
  assert.equal(hub.read("search", { q: "Cardamom", ...period }).length, 4);
  assert.equal(hub.read("search", { q: "Cardamom" }).length, 0);
  const log = [...hub.reads.values()].find(read => read.command === "log.list");
  assert.doesNotMatch(JSON.stringify(hub.read(log.name)), /Cardamom/);
  assert.match(JSON.stringify(hub.read(log.name, period)), /Cardamom/);
  assert.deepEqual(await hub.do("find", { words: ["Cardamom"] }), []);
  assert.match((await hub.do("task.show", { words: ["T1"] })).title, /Cardamom/);
  assert.match(hub.read("thread", { n:1 })[0].text, /Cardamom/);
  assert.match((await hub.do("read", { words: ["A1"] })).title, /Cardamom/);
  await assert.rejects(hub.do("task.free", { words: ["T1"] }), /chapter/);
  assert.deepEqual(startable(hub), []);
  await hub.do("chapter.reopen", { words: ["old"] });
  assert.deepEqual(before(), original);
  assert.equal(page(hub).periods.length, 0);
  assert.equal(hub.read("search", { q: "Cardamom" }).length, 4);
});

test("one zone leaves another alone; open tasks keep working without their old mail, explicit keep survives", async t => {
  const hub = seed(t);
  const next = addTask(hub, { id: "next", zone: "core", title: "Continue" }, "user");
  const other = addTask(hub, { id: "other", zone: "other", title: "Unrelated", state: "done" }, "user");
  post(hub, { from: { name: "user", role: "user", zone: "core" }, task: next.id, to: ["inbox"], text: "old talk" });
  fs.writeFileSync(root + "/ground.md", "New baseline");
  const { open } = await cut(hub, "one", { zone: "core", keep: "A1", base: "ground.md" });
  assert.equal(open, 1, "the page says how many open tasks stay");
  assert.deepEqual(hub.read("tasks", { all: true }).rows.map(t => t.id), [next.id, other.id]);
  assert.equal(hub.read("artifacts").rows[0].name, "spice");
  assert.deepEqual(hub.read("messages").rows, []);
  assert.equal(hub.read("messages", { period: "one" }).rows.length, 2);
  assert.deepEqual(page(hub).periods[0].part, ["core"]);
  assert.equal(page(hub).periods[0].base, "New baseline");
  assert.equal(hub.read("boot", {}, { owner: false }).periods[0].base, undefined);
  await cut(hub, "two", { zone: "other" });
  assert.deepEqual(hub.read("tasks", { all: true }).rows.map(t => t.id), ["next"]);
  await hub.do("chapter.reopen", { words: ["one"] });
  assert.deepEqual(hub.read("tasks", { all: true }).rows.map(t => t.id), ["story", "next"]);
  assert.equal(hub.tables.task.get("other").era, "two");
});

test("the dispatcher, dependencies, named files, waiting mail and replies never pull an old chapter into the present", async t => {
  const h = seed(t);
  await cut(h, "old");
  assert.equal(await h.do("wait", { options: { timeout: 0 } }, speaker(h,h.tables.session.get("inbox"))), "nothing new");
  await assert.rejects(h.do("answer", { words: ["1", "not now"] }), /chapter/);
  await assert.rejects(h.do("read", { words: ["spice"] }), /no file/);
  await assert.rejects(h.do("task.add", { words: ["new"], options: { zone: "core", line: ["needs: spice"] } }), /nobody makes/);
  await assert.rejects(h.do("task.add", { words: ["new"], options: { zone: "core", line: ["after: T1"] } }), /chapter/);
  const current = keep(h, { title: "Fresh", url: "https://example.org", name: "spice" }, "user");
  assert.equal(current.id, 2);
  assert.equal(h.tables.artifact.get(1).title, "Cardamom file");
  assert.equal(replay(h, {}, { owner: true }).messages.length, 0);
  const film = replay(h, { period: "old" }, { owner: true });
  assert.ok(film.messages.length);
  assert.equal((await h.do("state")).counts.tasks.done ?? 0, 0);
});

test("an agent names the old chapter before opening a direct number; an owner can follow the original link", async t => {
  const h = seed(t), caller = { ...h.tables.session.get("inbox"), person: "user", trust: "own" };
  for (const id of ["core", "work"]) if (!h.tables.zone.get(id)) h.tables.zone.add({ id, title: id, opened: 1 });
  h.tables.post.add({ session: caller.name, zone: "work", role: "build", state: "held", since: 1, by: "user" });
  await cut(h, "old");
  assert.throws(() => h.read("thread", { n:"1" }, caller), /chapter/);
  assert.match(h.read("thread", { n:"1", period:"old" }, caller)[0].text, /Cardamom/);
  assert.match(h.read("thread", { n:"1" })[0].text, /Cardamom/);
  assert.throws(() => readCommand(h, "session", { id: "author" }, caller), /chapter/);
  assert.match(readCommand(h, "session", { id: "author", period: "old" }, caller).title, /Cardamom/);
  assert.match(readCommand(h, "session", { id: "author" }).title, /Cardamom/);
  for (const [verb, words] of [["read", ["A1"]], ["task.show", ["T1"]]]) {
    await assert.rejects(h.do(verb, { words }, caller), /chapter/, verb);
    assert.match(JSON.stringify(await h.do(verb, { words, options: { period: "old" } }, caller)), /Cardamom/, verb);
    assert.match(JSON.stringify(await h.do(verb, { words })), /Cardamom/, verb);
  }
  assert.deepEqual(await h.do("find", { words: ["T1"] }, caller), []);
  assert.match(JSON.stringify(await h.do("find", { words: ["T1"], options: { period: "old" } }, caller)), /Cardamom/);
});

test("request closure includes descendants across zones and unzoned evidence, not other tasks at the same time", async t => {
  const h = kernel(t);
  const add = (id, fields) => addTask(h, { id, title: id, zone: "core", state: "done", ...fields }, "user");
  const request = add("work", { kind: "request" });
  add("parent", { parent: request.id, zone: "edge" });
  add("child", { parent: "parent" });
  add("other");
  h.emit("note", { ref: "task/child", text: "family" });
  await assert.rejects(h.do("chapter.close", { words: ["no"] }, { name: "agent", role: "coord" }), { status: 403 });
  await assert.rejects(cut(h, "no", { request: "T1", zone: "core" }), /either/);
  await assert.rejects(cut(h, "no", { keep: "A99" }), /A99/);
  assert.equal(page(h).periods.length, 0);
  await cut(h, "part", { request: "T1", keep: "T2" });
  assert.deepEqual(h.read("tasks", { period: "part" }).rows.map(t => t.id), ["work", "child"]);
  assert.deepEqual(h.read("tasks", { all: true }).rows.map(t => t.id), ["parent", "other"]);
  assert.match(JSON.stringify(h.read("log", { period: "part" })), /family/);
  assert.doesNotMatch(JSON.stringify(h.read("log")), /family/);
  assert.equal(add("later").number, 5);
  await assert.rejects(cut(h, "part"), /already/);
});

test("an open task that outlives a chapter keeps its whole course, and what was said about it stays behind", async t => {
  const hub = kernel(t);
  let now = 3600000;
  hub.now = () => now;
  person(hub, "ada");
  const step = (ms, run) => { now += ms; return hub.tx(run); }, work = step(0, () => addTask(hub, { id: "long", zone: "core", title: "Long", state: "waiting" }, "user"));
  step(1000, () => move(hub, work.id, "ready", "hub"));
  step(2000, () => move(hub, work.id, "doing", "ada", { owner: "ada", text: "Cardamom said so" }));
  now += 500;
  await cut(hub, "one", {});
  step(4000, () => move(hub, work.id, "verify", "ada"));
  step(8000, () => move(hub, work.id, "done", "tester"));
  const { spans, history, duration } = hub.read("task", { id: work.id }, { owner: true });
  assert.deepEqual(spans.filter(s => s.ms).map(s => [s.state, s.ms]), [["waiting", 1000], ["ready", 2000], ["doing", 4500], ["handed", 8000]]);
  assert.equal(duration, 15500);
  assert.doesNotMatch(JSON.stringify(history), /Cardamom/);
});
