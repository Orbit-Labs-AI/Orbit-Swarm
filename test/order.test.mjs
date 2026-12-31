import { kernel, testOffers, person, speaker, root, stop, acting } from "./kernel.mjs";
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { dispatch } from "../modules/dispatch.mjs";
import { local } from "../core/rights.mjs";
import { addTask, briefing } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";
import { format } from "../core/answer.mjs";
import { titleOfOrder } from "../modules/human/order.mjs";

const give = (hub, text, options = {}) => hub.do("order", { words: [text], options }, local);
const settleAll = hub => {
  while (hub.store.value("SELECT seq FROM reader WHERE name='on'") < hub.seq) hub.reactions.settle();
};

test("B4 the person skill looks up decisions by type rather than treating the zone as a filename", async t => {
  const { guide } = await import("../surface/guides.mjs");
  const { table } = await import("../core/table.mjs");
  const { lex, parse } = await import("../surface/line.mjs");
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {}, "user");
  const line = /settled already: .swarm ([^\x60]+)/.exec(guide("swarm-person"))[1];
  const call = parse(table(hub, { visible: () => true }), lex(line));
  assert.deepEqual(await hub.do(call.name, { args: call.args }, local), { rows: [], count: 0 });
});

test("F3 the planner sees the order and only its author or a lead can change its points", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const members = ["alice", "bob"].map(id => {
    hub.tables.person.add({ id, title: id, at: hub.now(), salt: id });
    hub.tables.granted.add({ person: id, zone: "core", level: 3, by: "user", at: hub.now() });
    return { name: id, person: id, role: "member", trust: "member", proof: "device" };
  });
  const planner = speaker(hub, person(hub, "planner", { role: "plan" }));
  const text = "1. Export PDF\n2. Export CSV";
  const order = await hub.do("order", { args: { zone: "core", text } }, members[0]);
  const request = "T" + order.n;
  assert.equal(hub.read("task", { id: request }, planner).spec?.words, text);
  assert.equal(hub.read("task", { id: request }, members[1]).title, "Export PDF");
  const points = await hub.do("point.list", { words: [request] }, members[0]);
  const lines = format(hub.reads.get("points"), points, { lang: "en" }).text;
  assert.match(lines, /1@1.*Export PDF/);
  assert.match(lines, /2@1.*Export CSV/);
  const args = { request, n: "1", base: 1, words: "Export with headings" };
  await assert.rejects(hub.do("point.set", { args }, members[1]), /orderer/);
  await hub.do("point.set", { args }, members[0]);
  await hub.do("point.drop", { args: { request, n: "1", base: 2, why: "Later" } }, members[0]);
  const reopened = await hub.do("point.reopen", { args: { ...args, base: 3 } }, members[0]);
  assert.match(reopened, /point 1@4 reopened/);
  assert.deepEqual(hub.tables.task.first("WHERE kind='fix'").spec.covers, ["1@4"]);
});

test("two independent orders stay distinct, while a replay after restart makes no extra request or delivery", async t => {
  const file = path.join(root, "orders.db"), hub = kernel(t, file);
  const who = person(hub, "captain", { role: "lead", zone: null });
  const text = "  整理共享资料。\n保留旧目录和已有收藏。  ";
  const [a, b, repeat] = await Promise.all([give(hub, text), give(hub, "Review the index. Then mark what changed."), give(hub, text)]);
  assert.deepEqual(a, repeat);
  assert.notDeepEqual(a, b);
  assert.ok(a.id && a.say && Array.isArray(a.points));
  const tasks = hub.tables.task.all("ORDER BY number");
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].title, "整理共享资料。");
  assert.equal(tasks[1].title, "Review the index.");
  assert.equal(tasks[0].spec.words, text);
  assert.equal(tasks[0].owner, who.name);
  assert.equal(hub.tables.receipt.count("reader = ?", who.name), 2);
  assert.equal(hub.tables.message.count("urgent = 1"), 2);
  await stop(hub);
  const other = kernel(t, file);
  assert.deepEqual(await give(other, text), a);
  other.modules.task.start(other);
  assert.equal(other.tables.task.get(tasks[0].id).state, "doing");
  assert.equal(other.tables.message.count(), 2);
});

test("with no lead the dispatcher gives the exact request to a planner and its finished book becomes a review", async t => {
  const hub = kernel(t);
  hub.after = () => {};
  const text = "Replace the index without breaking any of the links.\nStart with the old pages.";
  await give(hub, text);
  const task = hub.tables.task.first();
  assert.equal(task.state, "ready");
  assert.equal(task.owner, null);
  await testOffers(hub);
  hub.setTo("dispatch", true);
  dispatch(hub);
  dispatch(hub);
  const planner = acting(hub.tables.session.first());
  assert.equal(planner.role, "plan");
  assert.equal(planner.task, task.id);
  openZone(hub, "secret", { isolated: true }, "user");
  await assert.rejects(hub.do("zone.open", { words: ["ui", "Interface"] }, planner), { status: 404 });
  await assert.rejects(hub.do("halt", { words: ["*"] }, planner), { status: 404 });
  await assert.rejects(hub.do("say", { words: ["hello"], options: { to: ["@all"] } }, planner), { status: 404 });
  await assert.rejects(hub.do("plan.load", { args: { book: { name: "plan.md", text: "# Work\n## secret: Secret\n### draft: Draft\ncovers: 1\ndone: ready" } } }, planner), { status: 404 });
  assert.equal(hub.read("task", { id: task.id }, planner).spec?.words, text);
  assert.equal(hub.read("points", { id: task.id }, planner).length, 1);
  const stdin = "# Improve navigation\nzh: 改进导航\n## ui: Pages\n### page: New page\ncovers: 1\ndone: searchable";
  const loaded = await hub.do("plan.load", { args: { book: { name: "plan.md", text: stdin } } }, planner);
  assert.match(loaded, /Opened zones: ui/);
  assert.equal(hub.tables.zone.get("ui")?.state, "open");
  await assert.rejects(hub.do("say", { words: ["hello"], options: { to: ["@all"] } }, planner), { status: 403 });
  await assert.rejects(hub.do("halt", { words: ["ui"] }, planner), /lead right/);
  assert.equal(hub.tables.task.count("kind = 'request'"), 1);
  assert.equal(hub.tables.task.get(task.id).spec.words, text);
  await hub.do("task.accept", { words: ["page", "verified"] });
  settleAll(hub);
  const [review] = hub.read("notices").rows;
  assert.equal(review.form, "review");
  assert.deepEqual(review.about, ["task/" + task.id]);
  assert.match(review.title, /改进导航/);
  assert.equal(hub.read("task", { id: task.id }).zh, "改进导航");
});

test("a note sent before assignment is retained for the planner and a retried page order does not multiply", async t => {
  const hub = kernel(t);
  const text = "Check progress on the new reader.";
  await give(hub, text, { key: "first-page" });
  await give(hub, text, { key: "other-page" });
  assert.equal(hub.tables.task.count(), 1);
  const task = hub.tables.task.first();
  await give(hub, "Keep the old shortcuts", { request: task.id });
  assert.match(hub.reads.get("task").words(await hub.do("task.show", { words: [task.id] })), /Keep the old shortcuts/);
});

test("a later note is not lost after the original lead has gone offline", async t => {
  const hub = kernel(t);
  const lead = person(hub, "captain", { role: "lead", zone: null });
  await give(hub, "Go over the archive.");
  const request = hub.tables.task.first();
  hub.tables.session.set(lead.name, { state: "closed", ended: hub.now() });
  hub.tables.task.set(request.id, { owner: null, state: "done" });
  await give(hub, "And check the phone page.", { request: request.id });
  const last = hub.tables.message.first("ORDER BY id DESC");
  assert.match(last.text, /phone page/);
  assert.equal(last.task, request.id);
  assert.deepEqual(last.to, [lead.name]);
  assert.equal(hub.tables.receipt.count("message = ? AND reader = '@lead'", last.id), 1);
});

test("a fault and the later correction go to the coordinator, linked to the right work", async t => {
  const hub = kernel(t);
  const lead = person(hub, "captain", { role: "lead", zone: null });
  const chief = person(hub, "editor", { role: "coord", zone: "core" });
  openZone(hub, "core", { chief: chief.name });
  hub.emit("session.opened", { ref: "session/" + chief.name, zone: "core", by: "user", data: { role: "coord" } });
  const task = addTask(hub, { title: "Index", zone: "core" }, lead.name);
  hub.tables.artifact.add({ at: 1, id: 7, kind: "doc", title: "Context" });
  await give(hub, "Private cormorant wording. Check the menu.", { task: task.id, file: "A7", key: "stable" });
  const request = hub.tables.task.first("WHERE kind = 'request'");
  assert.equal(request.owner, chief.name);
  assert.equal(request.spec.target, task.id);
  assert.equal(request.spec.file, 7);
  await assert.rejects(give(hub, "Different", { key: "stable" }), /different/);
  await assert.rejects(hub.do("order", { words: ["pretend"] }, chief), { status: 403 });
  await give(hub, "Private narwhal reply", { request: request.id, key: "again" });
  await give(hub, "Private narwhal reply", { request: request.id, key: "again" });
  assert.equal(hub.tables.message.count(), 2);
  assert.equal(hub.tables.receipt.count("reader = ?", chief.name), 2);
});

test("C1 orders and tagged work without a zone are owned by the root ledger on a real hub", async t => {
  const { begin } = await import("../core/main.mjs");
  const { pathsFor, socketAt } = await import("../core/paths.mjs");
  const { mkdtempSync, mkdirSync } = await import("node:fs");
  const dir = mkdtempSync(path.join(root, "order-"));
  mkdirSync(path.join(dir, "state/logs"), { recursive: true });
  const { hub, end } = await begin({ db: pathsFor({ root: dir }).boardDb, socket: socketAt("hub", dir), port: null });
  t.after(end);
  hub.setTo("dispatch", false);
  const receipt = await give(hub, "1. Save the report\n2. Keep the references");
  const request = hub.tables.task.first("WHERE kind='request'");
  assert.equal(request.zone, null);
  assert.equal(hub.tables.point.count("request=?", request.id), 2);
  assert.equal(hub.localLedger.writer("task", request), hub.localLedger.name);
  const h = hub.modules.human;
  const { id } = h.raise(hub, { type: "question", title: "Index?", why: "Ready.", propose: "Yes." });
  h.setBell(hub, { calls: "urgent" }, local);
  assert.equal(hub.read("notice", { id }).title, "Index?");
  assert.equal(hub.read("bell").devices[0].calls, "urgent");
  assert.ok(receipt.id);
  const part = hub.tx(() => addTask(hub, { title: "Report", tags: ["feature"], parent: request.id }, "user"));
  hub.tx(() => addTask(hub, { title: "Citations", parent: request.id, needs: [{ needs: part.id }] }, "user"));
  assert.equal(hub.localLedger.writer("tagged", { task: part.id, zone: null }), hub.localLedger.name);
  assert.equal(hub.localLedger.writer("edge_need", { needs: part.id, zone: null }), hub.localLedger.name);
});

test("C1 retries and new requests search only the matching live order or signature", t => {
  const hub = kernel(t);
  for (const [key, filter, args] of [
    ["order", "json_extract(spec, '$.order') = ?", ["key"]],
    ["signature", "state NOT IN ('done','dropped') AND created >= ? AND json_extract(spec, '$.signature') = ?", [1, "digest"]]
  ]) {
    const query = "SELECT * FROM task WHERE kind='request' AND era IS NULL AND " + filter + " LIMIT 1";
    const plan = hub.store.all("EXPLAIN QUERY PLAN " + query, ...args).map(row => row.detail);
    assert.ok(plan.some(row => row.includes("SEARCH task USING INDEX task_" + key + " (")), plan.join("; "));
  }
});

test("a request that is a list is called by its first point, never by the number before it", () => {
  for (const [text, title] of [["1. 一秒内找到一行\n2. 能置顶", "一秒内找到一行"], ["一、整理资料。\n二、测试", "整理资料。"], ["- Find a line. Then show it", "Find a line."], ["# Log library\n1. Find a line", "Log library"], ["(1) Undo works", "Undo works"],
    ["1.5 GB of logs open at once", "1.5 GB of logs open at once"], ["3 files are lost", "3 files are lost"]]) assert.equal(titleOfOrder(text), title);
});

test("S1-05 look-first unzoned order names new zones without opening them until approval", async t => {
  const hub = kernel(t);
  hub.after = () => {};
  hub.setTo("userLanguage", "en");
  await give(hub, "1. Add search\n2. Add filter", { look: true });
  const req = hub.tables.task.first();
  assert.equal(req.priority, 1);
  await testOffers(hub);
  hub.setTo("dispatch", true);
  dispatch(hub);
  const planner = acting(hub.tables.session.first());
  const book = "# Search\n## search: Search\n### idx: Index\ncovers: 1, 2\ndone: indexed";
  const loaded = await hub.do("plan.load", { args: { book: { name: "plan.md", text: book } } }, planner);
  assert.match(loaded, /Zones to open on approval: search/);
  assert.equal(hub.tables.zone.get("search"), undefined, "zone must not open before approval");
  assert.equal(hub.tables.task.get("idx").state, "held");
  const planNotice = hub.tables.notice.first("WHERE type='plan' AND state='open'");
  assert.ok(planNotice);
  assert.match(planNotice.detail ?? "", /Zones to open on approval: search/);
  hub.modules.human.noticeSeen(hub, planNotice.id, local);
  await hub.do("settle", { args: { id: "N" + planNotice.id, answer: "agree", rev: planNotice.rev } }, local);
  assert.equal(hub.tables.zone.get("search")?.state, "open", "zone opens upon approval");
  assert.equal(hub.tables.task.get("idx").state, "ready");
});

test("S1-05 member with work in one zone gets a planner restricted to that zone and its post ends with the request", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  hub.after = () => {};
  openZone(hub, "alpha", { title: "Alpha" }, "user");
  openZone(hub, "beta", { title: "Beta" }, "user");
  openZone(hub, "secret", { title: "Secret", isolated: true }, "user");
  openZone(hub, "closed", { title: "Closed", state: "closed" }, "user");
  hub.tables.person.add({ id: "alice", title: "Alice", at: hub.now(), salt: "a" });
  hub.tables.device.add({ id: "alice-mac", person: "alice", kind: "node", state: "open", pin: "123456", at: hub.now() });
  hub.tables.granted.add({ person: "alice", zone: "alpha", level: 3, by: "user", at: hub.now() });
  const alice = { name: "alice", person: "alice", role: "member", trust: "member", proof: "device" };
  const other = await give(hub, "Owner private request");
  const receipt = await hub.do("order", { args: { text: "1. Build alpha tool" } }, alice);
  const req = hub.tables.task.get(receipt.id);
  const plannerRow = hub.modules.session.open(hub, {
    name: "alice-plan", role: "plan", zone: null, task: req.id, person: "alice", machine: "alice-mac",
    harness: "play", model: "play", account: "play", family: "play"
  }, "hub");
  hub.tables.task.set(req.id, { state: "doing", owner: plannerRow.name });
  const planner = { ...plannerRow, person: "alice", trust: "swarm" };
  assert.equal(hub.read("task", { id: req.id }, planner).spec?.words, "1. Build alpha tool");
  assert.equal(hub.read("points", { id: req.id }, planner).length, 1);
  assert.deepEqual(hub.read("zones", {}, planner).map(z => z.id), ["alpha"]);
  assert.throws(() => hub.read("task", { id: other.id }, planner), { status: 404 });
  await assert.rejects(hub.do("plan.load", { args: { request: req.id, book: { name: "p.md", text: "# B\n## beta: Beta\n### b1: B1\ncovers: 1\ndone: ok" } } }, planner), { status: 404 });
  await assert.rejects(hub.do("plan.load", { args: { request: req.id, book: { name: "p.md", text: "# G\n## gamma: Gamma\n### g1: G1\ncovers: 1\ndone: ok" } } }, planner), { status: 404 });
  await assert.rejects(hub.do("plan.load", { args: { request: req.id, book: { name: "p.md", text: "# S\n## secret: Secret\n### s1: S1\ncovers: 1\ndone: ok" } } }, planner), { status: 404 });
  await assert.rejects(hub.do("zone.open", { words: ["gamma", "Gamma"] }, planner), { status: 403 });
  await assert.rejects(hub.do("halt", { words: ["alpha"] }, planner), /lead right/);
  await hub.do("plan.load", { args: { request: req.id, book: { name: "p.md", text: "# A\n## alpha: Alpha\n### a1: A1\ncovers: 1\ndone: ok" } } }, planner);
  assert.equal(hub.tables.task.get("a1").zone, "alpha");
  // Withdrawing alice's grant immediately drops planner's reach in alpha
  hub.store.run("DELETE FROM granted WHERE person='alice' AND zone='alpha'");
  assert.deepEqual(hub.read("zones", {}, planner), []);
  // Restoring grant then completing the request retires the root plan post permanently
  hub.tables.granted.add({ person: "alice", zone: "alpha", level: 3, by: "user", at: hub.now() });
  assert.deepEqual(hub.read("zones", {}, planner).map(z => z.id), ["alpha"]);
  await hub.do("task.accept", { words: ["a1", "ok"] });
  settleAll(hub);
  assert.equal(hub.tables.task.get(req.id).state, "done");
  assert.throws(() => hub.read("task", { id: req.id }, planner), { status: 404 });
  assert.equal(hub.store.value("SELECT state FROM post WHERE session=? AND zone='' AND role='plan'", planner.name), "ended");
});

test("A1 request rows and task show expose request number, recipient and read state", async t => {
  const hub = kernel(t);
  const chief = person(hub, "cora", { zone: "core", role: "coord" });
  openZone(hub, "core", { chief: chief.name });
  hub.emit("session.opened", { ref: "session/" + chief.name, zone: "core", by: "user", data: { role: "coord" } });
  const receipt = await give(hub, "1. Export PDF\n2. Export CSV", { zone: "core" });
  const beforeRow = hub.row("task/" + receipt.id, local);
  assert.equal(beforeRow.n, receipt.n);
  assert.equal(beforeRow.to, chief.name);
  assert.equal(beforeRow.read, null);
  assert.equal(beforeRow.readBy, null);
  const beforeShow = hub.read("task", { id: receipt.id }, local);
  assert.equal(beforeShow.n, receipt.n);
  assert.equal(beforeShow.read, null);
  const inbox = hub.read("inbox", {}, speaker(hub, chief));
  const msg = inbox.find(m => m.task === receipt.id);
  assert.ok(msg, "chief received the order notice");
  hub.modules.message.arrived(hub, chief.name, [msg.id]);
  const afterRow = hub.row("task/" + receipt.id, local);
  assert.equal(typeof afterRow.read, "number");
  assert.equal(afterRow.readBy, chief.name);
  const afterShow = hub.read("task", { id: receipt.id }, local);
  assert.equal(afterShow.read, afterRow.read);
  assert.equal(afterShow.readBy, chief.name);
});

test("S2-03 order --request succeeds after plan.load in a small zone without a chief or live planner and keeps children unblocked", async t => {
  const hub = kernel(t);
  openZone(hub, "units", { title: "Units" }, "user");
  const receipt = await give(hub, "1. Convert meters\n2. Convert liters", { zone: "units" });
  const reqId = receipt.id;
  const book = "# Units\n## units: Units\n### m: Meters\ncovers: 1\ndone: ok\n### l: Liters\ncovers: 2\ndone: ok";
  await hub.do("plan.load", { args: { request: reqId, book: { name: "plan.md", text: book } } }, local);
  assert.equal(hub.tables.task.get(reqId).state, "doing");
  assert.equal(hub.tables.task.get(reqId).owner, null);
  assert.equal(hub.tables.task.get("m").state, "ready");
  // No chief, no lead, no planner session: follow-up order still succeeds and appends point 3
  const follow = await give(hub, "Add a --version flag to bin/units.mjs", { request: reqId });
  assert.equal(follow.id, reqId);
  assert.equal(follow.points.length, 1);
  assert.equal(follow.points[0].n, "3");
  assert.equal(hub.tables.task.get(reqId).state, "doing", "parent stays doing so enclosed children remain runnable");
  assert.equal(hub.tables.task.get("m").state, "ready");
  const pts = hub.modules.human.points(hub, reqId);
  assert.equal(pts.length, 3);
  assert.equal(pts[2].words, "Add a --version flag to bin/units.mjs");
  // If a planner session is still alive for this request, follow-up notifies it even after user ran plan.load
  const livePlan = person(hub, "units-plan", { zone: "units", role: "plan", task: reqId });
  const follow2 = await give(hub, "Add --help examples", { request: reqId });
  assert.equal(follow2.points[0].n, "4");
  assert.ok(hub.tables.receipt.count("reader = ?", livePlan.name) >= 1, "live planner receives follow-up mail");
});

test("#36633 task show reports request as read by its planner even after plan load clears owner", async t => {
  const prevDemo = process.env.SWARM_DEMO;
  process.env.SWARM_DEMO = "1";
  t.after(() => { if (prevDemo === undefined) delete process.env.SWARM_DEMO; else process.env.SWARM_DEMO = prevDemo; });
  const hub = kernel(t);
  await hub.do("zone.open", { words: ["core", "地图"] });
  const ordered = await hub.do("order", { words: ["1. 核对班次\n2. 补充说明"], options: { zone: "core" } });
  const reqId = ordered.id;
  // Before planning: unread
  const before = hub.read("task", { id: reqId });
  assert.equal(before.read, null);
  assert.match(hub.reads.get("task").words(before, "zh"), /未读/);

  // Planner takes request and loads a plan (which clears owner on request task)
  const planner = hub.modules.session.open(hub, { name: "core-plan-1", role: "plan", zone: "core", task: reqId, harness: "play", model: "play" }, "hub");
  hub.tables.task.set(reqId, { state: "doing", owner: null, started: hub.now(), spec: { ...hub.tables.task.get(reqId).spec, participants: [planner.name] } });
  const child = await hub.do("task.add", { words: ["核对班次"], options: { zone: "core" } });
  hub.tables.task.set(child.id, { request: reqId });

  const after = hub.read("task", { id: reqId });
  assert.ok(after.read != null, "planned request must record read timestamp");
  assert.equal(after.readBy, planner.name);
  const zhText = hub.reads.get("task").words(after, "zh");
  assert.match(zhText, /core-plan-1 已读/);
  assert.doesNotMatch(zhText, /未读/);
});

test("S5-07 (#36868) order --request and point set on a done request without a live planner dispatch a new planner with review context", async t => {
  const hub = kernel(t);
  hub.after = () => {};
  await testOffers(hub);
  hub.setTo("dispatch", true);
  openZone(hub, "tally", { title: "Tally" }, "user");

  // 1. Place order -> dispatch starts planner 1 -> load plan -> finish children -> request done -> close planner 1
  const ord = await give(hub, "1. Add percent helper\n2. Document helper", { zone: "tally" });
  const reqId = ord.id;
  dispatch(hub);
  const planner1 = hub.tables.task.get(reqId).owner;
  assert.ok(planner1, "initial planner dispatched");
  const book1 = "# Tally\n## tally: Tally\n### pct: Add percent\ncovers: 1\ndone: ok\n### doc: Doc helper\ncovers: 2\ndone: ok";
  await hub.do("plan.load", { args: { request: reqId, book: { name: "plan.md", text: book1 } } }, local);
  hub.modules.task.move(hub, "pct", "done", "user");
  hub.modules.task.move(hub, "doc", "done", "user");
  settleAll(hub);
  assert.equal(hub.tables.task.get(reqId).state, "done");
  const rev1 = hub.tables.notice.first("WHERE type='finished' AND state='open' AND source=?", "task/" + reqId);
  assert.ok(rev1, "finished review notice opens");
  hub.modules.session.close(hub, planner1, "finished planning");

  // 2. Follow-up order --request on done request -> reopens to doing with needsPlan & dispatches planner 2
  const follow = await give(hub, "Add a --version flag", { request: reqId });
  assert.equal(follow.to, "plan");
  assert.equal(hub.tables.task.get(reqId).state, "doing");
  assert.equal(hub.tables.task.get(reqId).owner, null);
  assert.equal(hub.tables.task.get(reqId).spec.needsPlan, true);
  assert.equal(hub.tables.notice.get(rev1.id).state, "gone");

  dispatch(hub);
  const planner2 = hub.tables.task.get(reqId).owner;
  assert.ok(planner2 && planner2 !== planner1, "follow-up order dispatches a fresh planner");
  const p2Brief = briefing(hub, [hub.tables.task.get(reqId)], hub.tables.session.get(planner2));
  assert.match(p2Brief, /Add a --version flag/);
  assert.match(p2Brief, /3\. Add a --version flag \[new\]/);

  // Reload plan covering point 3 -> clears needsPlan, delivers task, completes request again -> close planner 2
  const book2 = book1 + "\n### ver: Version flag\ncovers: 3\ndone: ok";
  await hub.do("plan.load", { args: { request: reqId, base: 1, book: { name: "plan2.md", text: book2 } } }, local);
  assert.equal(hub.tables.task.get(reqId).spec.needsPlan, undefined);
  assert.equal(hub.tables.task.get("ver").state, "ready");
  hub.modules.task.move(hub, "ver", "done", "user");
  settleAll(hub);
  assert.equal(hub.tables.task.get(reqId).state, "done");
  hub.modules.session.close(hub, planner2, "finished replan");

  // 3. point set on done request without a live planner -> reopens with needsPlan & planNotes, dispatches planner 3
  await hub.do("point.set", { args: { request: reqId, n: "2", words: "Document helper with CLI examples", base: 1 } }, local);
  const afterSet = hub.tables.task.get(reqId);
  assert.equal(afterSet.state, "doing");
  assert.equal(afterSet.owner, null);
  assert.equal(afterSet.spec.needsPlan, true);
  assert.ok(afterSet.spec.planNotes?.some(n => n.includes("Finished tasks") && n.includes("2@2")));

  dispatch(hub);
  const planner3 = hub.tables.task.get(reqId).owner;
  assert.ok(planner3 && planner3 !== planner1 && planner3 !== planner2, "point set dispatches a fresh planner");
  const p3Brief = briefing(hub, [hub.tables.task.get(reqId)], hub.tables.session.get(planner3));
  assert.match(p3Brief, /Needs planner review:/);
  assert.match(p3Brief, /Finished tasks .* covered the earlier wording; review them against 2@2/);

  // Reload plan covering 2@2 -> clears needsPlan & planNotes and returns request to done
  const book3 = book2.replace("covers: 2", "covers: 2@2");
  await hub.do("plan.load", { args: { request: reqId, base: 2, book: { name: "plan3.md", text: book3 } } }, local);
  const finalReq = hub.tables.task.get(reqId);
  assert.equal(finalReq.state, "done");
  assert.equal(finalReq.spec.needsPlan, undefined);
  assert.equal(finalReq.spec.planNotes, undefined);
});
