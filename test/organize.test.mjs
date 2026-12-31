import { kernel, testOffers, person, acting, speaker } from "./kernel.mjs";
import { reserve } from "../modules/session/care.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatch } from "../modules/dispatch.mjs";
import { addTask, startable } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";

const add = (h, id, extra) => addTask(h, { id, zone: "core", title: id, ...extra }, "author");
const command = (h, who, verb, words, options) => h.do("task." + verb, { words, options }, who);

test("a take is atomic, preserves the whole pack and honors file claims; authors hear about transfers", async t => {
  const h = kernel(t), one = speaker(h, person(h, "author")), other = speaker(h, person(h, "peer"));
  add(h, "base", { pack: "one", spec: { areas: ["api"] } });
  add(h, "page", { pack: "one", needs: [{ needs: "base" }] });
  add(h, "blocked", { spec: { areas: ["api/file"] } });
  const race = await Promise.allSettled([one, other].map(who => command(h, who, "take", ["page"])));
  assert.deepEqual(race.map(r => r.status), ["fulfilled", "rejected"]);
  assert.equal(h.tables.task.count("owner = 'author' AND state = 'doing'"), 2);
  await assert.rejects(command(h, other, "take", ["blocked"]), /ready|files/);
  await assert.rejects(command(h, one, "give", ["base", "@peer"]), { status: 404 });
  await h.do("task.give", { words: ["base", "@peer"] });
  assert.equal(h.tables.task.count("owner = 'peer' AND state = 'doing'"), 2);
  assert.ok(h.tables.receipt.count("reader = 'peer'"));
  await command(h, one, "set", ["page"], { line: ["title: New name"] });
  assert.ok(h.tables.receipt.count("reader = 'peer'") >= 2);
});

test("matching pack labels in different zones do not merge authors or expose isolated work", async t => {
  const hub = kernel(t), writer = speaker(hub, person(hub, "writer"));
  openZone(hub, "quiet", { isolated: true });
  add(hub, "shared", { pack: "batch" });
  add(hub, "private", { zone: "quiet", pack: "batch" });
  await command(hub, writer, "take", ["shared"]);
  assert.equal(hub.tables.task.get("private").owner, null);
  assert.equal(hub.tables.task.get("private").state, "ready");
});

test("an edit cannot create a file collision between two existing authors", async t => {
  const hub = kernel(t), writer = speaker(hub, person(hub, "writer"));
  add(hub, "one", { owner: "other", state: "doing", spec: { areas: ["lib"] } });
  add(hub, "two", { owner: "writer", state: "doing", spec: { areas: ["docs"] } });
  for (const change of [{ line: ["areas: src"] }, { line: ["areas: docs/small"] }, { remove: ["areas"] }])
    await assert.rejects(command(hub, writer, "set", ["two"], change), /independent|submitter/);
  await assert.rejects(hub.do("task.set", { words: ["two"], options: { line: ["areas: lib/file"] } }), /already changing/);
  assert.deepEqual(hub.tables.task.get("two").spec.areas, ["docs"]);
});

test("agents reopen work, change a reasoned edge and join a pack without crossing isolated zones", async t => {
  const h = kernel(t), author = speaker(h, person(h, "author")), editor = speaker(h, person(h, "editor"));
  add(h, "old", { state: "done", owner: author.name });
  add(h, "new");
  await command(h, editor, "reopen", ["old", "needs work"]);
  await command(h, editor, "set", ["new"], { line: ["after: old (uses the schema)", "pack: both"] });
  assert.equal(h.read("task", { id: "new" }).edges[0].why, "uses the schema");
  assert.equal(h.tables.task.get("new").state, "waiting");
  await command(h, editor, "set", ["old"], { line: ["pack: both"] });
  assert.equal(startable(h)[0].members.length, 2);
  openZone(h, "quiet", { isolated: true });
  const outsider = speaker(h, person(h, "outsider", { zone: "quiet" }));
  await assert.rejects(command(h, outsider, "take", ["old"]), { status: 404 });
  await assert.rejects(command(h, outsider, "set", ["new"], { line: ["title: wrong"] }), { status: 404 });
  await assert.rejects(command(h, outsider, "add", ["wrong"], { zone: "core" }), { status: 404 });
});

test("splitting keeps one part with its author and completes the parent only after every child", async t => {
  const h = kernel(t), author = speaker(h, person(h, "author", { task: "whole" }));
  add(h, "whole", { owner: "author", state: "doing" });
  const text = "# Parts\n## core: Engine\n### read: Read\ndone: read\n### show: Show\nafter: read\ndone: shown";
  await h.do("task.split", { args: { id: "whole", book: { name: "parts.md", text } } }, author);
  const { task } = h.tables;
  assert.equal(task.get("read").parent, "whole");
  assert.equal(task.get("read").owner, author.name);
  assert.equal(task.get("whole").state, "doing");
  assert.equal(task.get("show").state, "waiting");
  await h.do("task.accept", { words: ["read", "ok"] });
  assert.equal(task.get("show").state, "ready");
  assert.equal(task.get("whole").state, "doing");
  await h.do("task.accept", { words: ["show", "ok"] });
  assert.equal(task.get("whole").state, "done");
});

test("next waits on events, explains at most three choices and releases the others on take or disconnect", async t => {
  const h = kernel(t), author = speaker(h, person(h, "author"));
  openZone(h, "core", {}, "user");
  const wait = h.do("next", {}, author);
  h.tx(() => { for (const name of ["one", "two", "three", "four"]) add(h, name); });
  const reply = await wait;
  assert.match(reply, /T1 .*priority/i);
  assert.match(reply, /T3 /);
  assert.doesNotMatch(reply, /T4 /);
  await testOffers(h);
  h.setTo("dispatch", true);
  h.after = () => {};
  dispatch(h);
  assert.equal(h.tables.task.get("four").state, "doing");
  assert.equal(h.tables.task.get("one").state, "ready");
  await command(h, author, "take", ["one"]);
  assert.equal(h.tables.task.get("one").owner, "author");
  dispatch(h);
  assert.equal(h.tables.task.get("two").state, "doing");
  openZone(h, "quiet", {}, "user");
  const outside = speaker(h, person(h, "elsewhere", { zone: "quiet" })), ctrl = new AbortController();
  const next = h.do("next", { signal: ctrl.signal }, outside);
  ctrl.abort();
  assert.match(await next, /nothing/i);
  assert.equal(h.live.offers.size, 0);
});

test("an unclaimed order gets one planner and that planner loads into the original request, not a second one", async t => {
  const h = kernel(t);
  h.after = () => {};
  const request = addTask(h, { title: "Order", kind: "request", state: "doing", spec: { words: "Unchanged order" } }, "user");
  assert.equal(h.modules.task.planOrder(h, request).state, "ready");
  await testOffers(h);
  h.setTo("dispatch", true);
  dispatch(h);
  dispatch(h);
  const planner = acting(h.tables.session.first());
  assert.equal(planner?.role, "plan");
  assert.equal(planner.task, request.id);
  assert.equal(h.tables.session.count(), 1);
  h.modules.task.start(h);
  assert.equal(h.tables.task.get(request.id).state, "doing");
  openZone(h, "demo", {}, "user");
  h.tables.post.add({ session: planner.name, zone: "demo", role: "plan", state: "held", since: h.now(), by: "user" });
  const stdin = "# Better title\nzh: 更好的标题\n## demo: Work\n### item: A piece\ndone: all good";
  await h.do("plan.load", { args: { book: { name: "plan.md", text: stdin } } }, planner);
  const task = h.tables.task.get(request.id);
  assert.equal(task.spec.words, "Unchanged order");
  assert.equal(task.title, request.title);
  assert.equal(task.zh, "更好的标题");
  assert.equal(h.tables.task.count("kind = 'request'"), 1);
  assert.equal(h.tables.task.get("item").parent, task.id);
  await h.do("task.accept", { words: ["item", "tested"] });
  assert.equal(h.tables.task.get(request.id).state, "done");
});

test("an agent loads work only in authorized open zones and notifies the lead", async t => {
  const h = kernel(t), writer = speaker(h, person(h, "writer", { zone: "desk" }));
  person(h, "lead-1", { role: "lead", zone: null });
  const book = zone => ({ args: { book: { name: "plan.md", text: "# Work\n## " + zone + ": New title\n### piece-" + zone + ": A piece\ndone: ready" } } });
  await h.do("zone.open", { words: ["desk", "Existing"] });
  await h.do("plan.load", book("desk"), writer);
  assert.equal(h.tables.zone.get("desk").title, "Existing");
  assert.equal(h.tables.receipt.count("reader = 'lead-1'"), 1);
  await assert.rejects(h.do("plan.load", book("fresh"), writer), { status: 404 });
  assert.equal(h.tables.zone.get("fresh"), undefined);
  openZone(h, "private", { isolated: true });
  await assert.rejects(h.do("plan.load", book("private"), writer), { status: 404 });
  openZone(h, "closed", { state: "closed" });
  await assert.rejects(h.do("plan.load", book("closed"), writer), { status: 403 });
});

test("ordinary agents hold, release and finish their own work, without bypassing verification or finishing a peer's task", async t => {
  const h = kernel(t), author = speaker(h, person(h, "author")), peer = speaker(h, person(h, "peer"));
  add(h, "one", { owner: "author", state: "doing", proof: "none" });
  add(h, "two", { owner: "peer", state: "doing" });
  await command(h, author, "hold", ["one", "waiting for a decision"]);
  await command(h, author, "free", ["one"]);
  assert.equal(h.tables.task.get("one").state, "doing");
  assert.equal(h.tables.task.get("one").owner, "author");
  await command(h, author, "hand", ["one", "checked"]);
  assert.equal(h.tables.task.get("one").state, "done");
  await assert.rejects(command(h, author, "hand", ["two", "wrong"]), /owner|author/);
  await command(h, peer, "hand", ["two", "ready"]);
  assert.equal(h.tables.task.get("two").state, "verify");
  await h.do("decide", { words: ["Use the new term"] }, speaker(h,author));
  assert.ok(h.tables.receipt.count("reader = 'peer'"));
  await assert.rejects(h.do("agent.resume", { words: ["peer"] }), /is open/);
});

test("a helper can own a new task; zone size follows independent work, model limits and the explicit cap", async t => {
  const h = kernel(t), author = speaker(h, person(h, "author"));
  await testOffers(h);
  reserve(h, author.name, h.setting("ceiling"));
  h.after = () => {};
  add(h, "one", { spec: { areas: ["src"] }, model: "astra" });
  add(h, "two", { spec: { areas: ["src/also"] }, model: "astra" });
  add(h, "three", { model: "astra" });
  assert.equal(h.modules.dispatch.width(h, "core"), 2);
  h.setTo("mostOf", { astra: 1 });
  assert.equal(h.modules.dispatch.width(h, "core"), 1);
  h.setTo("mostOf", { astra: 4 });
  await h.do("agent.start", { words: ["write one"], options: { task: "one", model: "astra", name: "helper" } },
    { ...author, person: "user", trust: "own" });
  assert.equal(h.tables.task.get("one").owner, "helper");
  assert.equal(h.tables.session.get("helper").role, "build");
  await h.do("zone.set", { words: ["core"], options: { most: 1 } });
  assert.equal(h.modules.dispatch.width(h, "core"), 1);
  await h.do("zone.set", { words: ["core"], options: { most: "auto" } });
  assert.equal(h.modules.dispatch.width(h, "core"), 2);
});
