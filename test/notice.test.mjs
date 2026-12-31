import "./home.mjs";
import { format } from "../core/answer.mjs";
import { keep } from "../modules/context.mjs";
import { kernel, person, root, stop } from "./kernel.mjs";
import assert from "node:assert/strict";
import { local } from "../core/rights.mjs";
import http from "node:http";
import path from "node:path";
import { once } from "node:events";
import test from "node:test";
import { pageServer, Program } from "../core/http.mjs";
import { WEB } from "../core/paths.mjs";
import { lineFor } from "../modules/board.mjs";
import { addTask, move } from "../modules/task.mjs";

const lead = { name: "head", role: "lead", zone: null }, coord = { name: "guide", role: "coord", zone: "core" };
const question = {
  form: "decide", title: "是否保留旧版目录？", why: "否则无法完成资料迁移。",
  recommend: "keep", because: "保留以后旧链接仍然有效。",
  option: ["keep|保留|旧链接仍可使用。", "remove|删除|释放存储空间。"]
};
const action = { form: "act", title: "请重新登录云端", why: "同步已暂停。" };
const need = (hub, what = question, who = lead) => hub.verbs.get("need").run(hub, { ...what }, who);
const settle = (hub, id, answer, who = local, rev = 1) =>
  hub.modules.human.settleNotice(hub, id, { answer, rev }, who);
const rows = (hub, state, period) => hub.read("notices", { state, period }).rows;
const show = (hub, id) => hub.read("notice", { id });

test("questions are human, actionable, unique and only from someone responsible", async t => {
  const hub = kernel(t);
  person(hub, "writer-7");
  for (const word of ["a012f7a9", "/Users/me/test", "src/items", "server.ts", "saveDraft()", "git pull", "npm run test",
    "TypeError: missing", "at load (file:4)", "字".repeat(91)]) {
    assert.throws(() => need(hub, { ...question, title: "请检查 " + word }), /detail|90/, word);
  }
  for (const extra of [{ title: "Choose" }, { why: "" }, { recommend: "" }, { recommend: "none" },
    { option: question.option.slice(0, 1) }, { option: [...question.option, ...question.option] },
    { why: "请修复 server.ts" }, { option: ["a|一|unclear", "b|二|更快"] }]) {
    assert.throws(() => need(hub, { ...question, ...extra }));
  }
  assert.throws(() => need(hub, { ...action, link: "javascript:alert(1)" }), /link/i);
  assert.throws(() => need(hub, action, { name: "worker", role: "build" }), /lead/i);
  hub.modules.task.types(hub);
  hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
  await assert.rejects(hub.do("task.add", { words: ["bypass"], options: { type: "decision", zone: "core" } }), /need/);
  assert.deepEqual(rows(hub), []);
  const item = need(hub);
  assert.equal(need(hub, { ...question, title: "  " + question.title }).joined, true);
  assert.equal(hub.tables.task.count(), 0);
  assert.throws(() => settle(hub, item.id, "keep", coord));
  assert.equal(rows(hub)[0].recommend, "keep");
  const named = need(hub, { ...action, title: "请检查 writer-7 的工作" });
  assert.doesNotMatch(show(hub, named.id).title, /writer-7/);
  hub.setTo("userLanguage", "en");
  need(hub, { form: "read", title: "Review the new index", why: "Publication is on hold.", link: "https://example.org/" });
  assert.equal(rows(hub).length, 3);
});

test("only a planner assigned the unplanned request can ask for its decision, with or without a lead", async t => {
  const hub = kernel(t);
  await hub.do("order", { words: ["A new index"] });
  const order = hub.tables.task.first();
  const planner = person(hub, "planner", { role: "plan", task: order.id, zone: null });
  hub.tx(() => move(hub, order.id, "doing", "hub", { owner: planner.name }));
  const first = need(hub, question, planner);
  assert.deepEqual(show(hub, first.id).about, ["task/" + order.id]);
  person(hub, lead.name, lead);
  const second = need(hub, { ...question, title: "请确认排序方式" }, planner);
  assert.equal(show(hub, second.id).lies, lead.name);
  assert.throws(() => need(hub, { ...question, zone: "another" }, planner), /order/);
  assert.throws(() => need(hub, { ...question, for: ["unrelated"] }, planner), /order/);
  hub.tables.task.set(order.id, { owner: null });
  assert.throws(() => need(hub, question, planner), /order/);
});

test("the lead gets a coordinator's decision first and can settle or refer it; actions go straight to the user", t => {
  const hub = kernel(t);
  person(hub, lead.name, lead);
  person(hub, coord.name, coord);
  const first = need(hub, question, coord);
  assert.deepEqual(rows(hub), []);
  assert.equal(hub.tables.message.first().to[0], lead.name);
  assert.match(hub.tables.message.first().text, /keep.*保留/);
  assert.match(hub.tables.message.first().text, /remove.*删除/);
  settle(hub, first.id, "keep", lead);
  assert.equal(hub.tables.message.first("ORDER BY id DESC").to[0], coord.name);
  assert.equal(rows(hub, "settled")[0].how, "below");
  const second = need(hub, { ...question, title: "要改变默认字号吗？" }, coord);
  hub.verbs.get("notice.pass").run(hub, { id: second.id }, lead);
  const act = need(hub, action, coord);
  assert.deepEqual(rows(hub).map(n => n.id), [second.id, act.id]);
  assert.equal(hub.row("notice/" + second.id).title, "要改变默认字号吗？");
});

test("the graph waits once, a double answer is idempotent, and the answer reaches the author in the same commit", async t => {
  const hub = kernel(t);
  person(hub, lead.name, lead);
  const work = addTask(hub, { title: "Build", zone: "core", state: "ready" }, "user");
  const { id } = need(hub, { ...question, for: [work.id] });
  assert.equal(hub.tables.task.get(work.id).state, "waiting");
  assert.equal(rows(hub)[0].blocks.now, 1);
  assert.equal(hub.read("boot").notices[0].id, id);
  const snapshots = [];
  hub.listen(({ refs }) => {
    if (refs.has("notice/" + id)) snapshots.push([hub.tables.message.count(), hub.row("notice/" + id).answers[0].choice]);
  });
  const args = { words: ["N" + id, "keep"], options: { rev: 1 } };
  await Promise.all([hub.do("settle", args), hub.do("settle", args)]);
  assert.throws(() => settle(hub, id, "remove"), /settled/);
  assert.equal(hub.tables.task.get(work.id).state, "ready");
  assert.deepEqual(rows(hub), []);
  assert.equal(rows(hub, "settled")[0].answers[0].choice, "keep");
  assert.deepEqual(snapshots, [[1, "keep"]]);
  assert.equal(hub.tables.message.count(), 1);
  assert.match(hub.tables.message.first().text, /保留/);
});

test("a finished request creates just one readable review linked to the result", t => {
  const hub = kernel(t);
  const project = addTask(hub, { title: "Run src/helper.ts", kind: "request", zone: "core", state: "doing" }, "user");
  hub.modules.human.seedPoints(hub, project.id, "1. Check the output", "user");
  const work = addTask(hub, { title: "Work", parent: project.id, zone: "core", spec: { covers: ["1@1"], result: "交付内容" } }, lead.name);
  const result = keep(hub, { kind: "report", task: work.id, text: "交付内容" }, "user");
  hub.tx(() => move(hub, work.id, "done", "hub"));
  const [review] = rows(hub);
  assert.equal(review.form, "review");
  assert.deepEqual(review.about, ["task/" + project.id]);
  assert.equal(review.pinnedPoints[0].result, "交付内容");
  assert.ok(review.pinnedPoints[0].see.includes("A" + result.id));
  assert.match(review.link, /open=task/);
  assert.match(review.title, /[\u3400-\u9fff]/);
  assert.doesNotMatch(review.title, /helper/);
  assert.equal(hub.tables.task.count("kind = 'decision'"), 0);
  const actor = { name: "user", role: "user", person: "user", trust: "own", proof: "device", end: "test-device", final: true };
  const reply = hub.modules.human.settleNotice(hub, review.id, { choice: "back", point: ["1=请修改搜索结果"], rev: review.rev }, actor);
  assert.equal(reply.state, "settled");
  assert.equal(hub.tables.task.get(project.id).state, "doing");
  const fix = hub.tables.task.first("WHERE parent=? AND kind=\'fix\'", project.id);
  hub.tx(() => move(hub, fix.id, "done", "hub"));
  const next = rows(hub);
  assert.equal(next.length, 1);
  assert.notEqual(next[0].id, review.id);
});

test("closing a chapter removes its notices from the live inbox, but preserves its private history", t => {
  const hub = kernel(t), item = need(hub);
  hub.store.run("INSERT INTO period(name, start, end) VALUES ('old', 1, 200)");
  settle(hub, item.id, "keep");
  hub.tables.notice.set(item.id, { era: "old" });
  assert.equal(rows(hub).length, 0);
  assert.equal(rows(hub, "settled", "old")[0].id, item.id);
  assert.equal(hub.read("boot", { period: "old" }).notices[0].id, item.id);
  assert.equal(hub.row("notice/" + item.id), null);
  assert.throws(() => settle(hub, item.id, "keep"), /closed/);
  assert.notEqual(need(hub).id, item.id);
});

async function server(t, hub, owner = true) {
  const { signIn } = await import("./login.mjs");
  const view = pageServer(hub, { owner, host: "board.test", program: new Program(WEB), line: lineFor });
  view.server.listen(0, "127.0.0.1");
  await once(view.server, "listening");
  let closed = false;
  const shut = async () => { if (!closed) await view.shut(); closed = true; };
  t.after(shut);
  const port = view.server.address().port, host = owner ? "localhost:" + port : "board.test";
  const cookie = owner ? await signIn(hub, "http://127.0.0.1:" + port) : undefined;
  const ask = (route, body, headers) => new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, method: body ? "POST" : "GET", path: "/" + route,
      headers: { host, ...(cookie && { cookie }), origin: (owner ? "http://" : "https://") + host, "content-type": "application/json", ...headers } }, response => {
      let text = "";
      response.setEncoding("utf8").on("data", chunk => text += chunk)
        .on("end", () => resolve({ code: response.statusCode, text })).on("error", reject);
    });
    request.on("error", reject).end(body && JSON.stringify(body));
  });
  const boot = owner ? JSON.parse((await ask("api/boot")).text) : {};
  const send = (body, extra, route = "settle") => ask("do/" + route, body, { "X-Swarm-Token": boot.answerToken ?? "", ...extra });
  return { ask, send, boot, shut };
}

const answer = (id, text, key = "reply") => ({ key, args: { id: "N" + id, answer: text, rev: 1 } });

test("the owner is a local same-origin JSON page with this server's token; headers cannot give the public that door", async t => {
  const hub = kernel(t);
  let now = 10_000_000;
  hub.now = () => now;
  const item = need(hub), body = answer(item.id, "keep"), home = await server(t, hub);
  assert.ok(home.boot.answerToken?.length >= 32);
  assert.ok((await home.ask("")).text.includes(home.boot.answerToken));
  for (const headers of [{ origin: "https://another.test" }, { origin: "null" }, { host: "board.test" },
    { "X-Swarm-Token": "no" }, { forwarded: "host=localhost" }, { "cf-ray": "99" },
    { "x-forwarded-for": "127.0.0.1" }, { "cf-connecting-ip": "127.0.0.1" }]) {
    assert.notEqual((await home.send(body, headers)).code, 200, JSON.stringify(headers));
  }
  assert.equal((await home.ask("do/settle", body)).code, 403);
  assert.equal((await home.send(body, { "content-type": "text/plain" })).code, 415);
  assert.ok([400, 413, 422].includes((await home.send(answer(item.id, "a".repeat(65536), "large"))).code));
  assert.equal((await home.send({}, { origin: "https://elsewhere.test" }, "chapter.close")).code, 403);
  const other = await server(t, hub, false);
  assert.equal((await other.ask("api/boot")).code, 404);
  assert.equal((await other.ask("api/notices")).code, 404);
  assert.notEqual((await other.send(body, { "X-Swarm-Token": home.boot.answerToken })).code, 200);
  assert.equal((await other.send({}, {}, "chapter.close")).code, 404);
  assert.equal(rows(hub).length, 1);
  const result = await home.send(body);
  assert.equal(result.code, 200, result.text);
  assert.equal(hub.tables.message.count(), 0);
  now += 8001;
  hub.reactions.settle();
  const history = JSON.parse((await home.ask("api/notices?state=settled")).text);
  assert.equal(history.rows[0].answers[0].choice, "keep");
});

test("an ordinary English noun is not a session reference just because an old session used it", t => {
  const hub = kernel(t);
  hub.setTo("userLanguage", "en");
  person(hub, "migration", { ended: hub.now() });
  const info = { form: "act", title: "Check the migration results", why: "The team is waiting." };
  const named = need(hub, { ...info, title: "Ask session migration for details" });
  assert.doesNotMatch(show(hub, named.id).title, /migration/);
  const ordinary = need(hub, info);
  assert.equal(show(hub, ordinary.id).title, info.title);
});

test("an action guide has numbered instructions, outcomes and fallbacks; its ticks, pictures and requests for help survive", async t => {
  const file = path.join(root, "guided.db"), first = kernel(t, file);
  const args = { ...action, title: "先登录，再确认设备", urgent: "同步已暂停" };
  person(first, lead.name, lead);
  assert.throws(() => need(first, args), /steps/);
  args.steps = { name: "guide.md", text: "## 1. 登录\n操作：打开账户设置。\n否则：打开帮助页面。" };
  assert.throws(() => need(first, args), /expect|see/);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5m0AAAAASUVORK5CYII=", "base64");
  const image = first.objects.now(png);
  first.tables.artifact.add({ id: 10, at: 1, kind: "picture", title: "账户设置", place: "/screen.png", version: 1 });
  first.store.run("INSERT INTO version(entry,n,digest,bytes,kind,at,binary,v,state,by) VALUES(10,1,?,?,'picture',1,1,1,'head','user')", image, png.length);
  args.steps.text = [
    "## 1. 登录", "操作：打开账户设置。", "应看到：账户列表。", "否则：打开帮助页面。", "图片：A10",
    "## 2. 确认设备", "操作：检查本机状态。", "```sh", "swarm server", "```", "应看到：服务已启动。", "否则：请联系管理员。"
  ].join("\n");
  const { id } = need(first, args);
  assert.equal(rows(first)[0].urgent, args.urgent);
  assert.equal(rows(first)[0].steps, undefined);
  const content = show(first, id);
  assert.equal(content.steps[1].command, "swarm server");
  assert.equal(content.steps[0].picture, "A10", "whoever shows it gets it at /file/A10");
  const mark = step => first.do("notice.step", { words: ["N" + id, String(step)], options: { checked: true } });
  await assert.rejects(mark(0), /step/);
  await mark(1);
  await first.do("notice.back", { words: ["N" + id, "第2步没有看到设备"] });
  assert.match(first.tables.message.first().text, /2.*没有看到设备/);
  assert.equal(first.tables.message.first().to[0], lead.name);
  await stop(first);
  const hub = kernel(t, file);
  assert.deepEqual(rows(hub)[0].checked, [1]);
  assert.equal(rows(hub)[0].settled, null);
  assert.equal(show(hub, id).steps[1].expect, "服务已启动。");
});

test("an option can carry a note; a further answer reaches the same person without changing the verdict", async t => {
  const hub = kernel(t);
  person(hub, lead.name, lead);
  const { id } = need(hub);
  const text = "再保留一个月。\n请发一份提醒。";
  settle(hub, id, "keep " + text);
  settle(hub, id, "keep " + text);
  await hub.do("notice.follow", { words: ["N" + id, "另外，告知财务。"] });
  const [past] = rows(hub, "settled");
  assert.equal(past.answers[0].choice, "keep");
  assert.equal(past.answers[0].text, text);
  assert.equal(hub.tables.message.count(), 2);
  assert.equal(hub.tables.message.all()[1].to[0], lead.name);
  assert.match(hub.tables.message.all()[1].text, /告知财务/);
  assert.equal(show(hub, id).notes.at(-1).text, "另外，告知财务。");
  const event = hub.events.first("WHERE kind='notice.settled'");
  assert.equal(event.data.choice, "keep");
  const figures = hub.read("asking", { by: "type" }, { owner: true });
  const fn = hub.reads.get("asking");
  assert.match(format(fn, figures, { lang: "en" }).text, /question.*1 raised.*1 answered/);
  assert.match(format(fn, figures, { lang: "zh" }).text, /提出 1.*已答 1/);
  assert.equal(hub.events.count("kind='notice.echoed'"), 0);
  assert.doesNotMatch(JSON.stringify(event.data), /保留一个月/);
});

test("reading does not block, it can be marked once, and the work itself is available only to the owner", async t => {
  const hub = kernel(t);
  const text = "本周完成了迁移。";
  hub.tables.artifact.add({ id: 11, at: 100, kind: "doc", title: "工作说明", place: "/notes.md", version: 1 });
  hub.store.run("INSERT INTO version(entry,n,digest,bytes,kind,at,v,state,by) VALUES(11,1,?,?,'doc',1,1,'head','user')",
    hub.objects.now(text), Buffer.byteLength(text));
  const input = { form: "read", title: "查看本周的迁移报告", why: "了解进度。", file: ["A11"] };
  assert.throws(() => need(hub, { ...input, for: ["core"] }), /read/);
  const { id } = need(hub, input);
  assert.equal(show(hub, id).preview.text, "本周完成了迁移。");
  assert.equal(hub.modules.human.raiseFinishedReview(hub, "missing"), null);
  assert.equal(hub.row("notice/" + id, { owner: false }), null);
  for (let i = 0; i < 2; i++) await hub.do("notice.seen", { words: ["N" + id] });
  assert.equal(hub.events.count("kind = 'notice.settled'"), 1);
  assert.equal(hub.tables.message.count(), 0);
  assert.equal(rows(hub).length, 0);
});

test("an automatic withdrawal reaches the open page, and automatic reviews use the language of the owner", t => {
  const hub = kernel(t), acted = need(hub, action), heard = [];
  hub.listen(({ refs }) => {
    if (refs.has("notice/" + acted.id)) heard.push(hub.row("notice/" + acted.id));
  });
  hub.modules.human.settle(hub, show(hub, acted.id).cause, "service recovered");
  assert.equal(heard[0]?.state, "gone");
  const work = addTask(hub, { title: "Calendar", zh: "共享日历", kind: "request", state: "doing" }, "user");
  hub.tx(() => move(hub, work.id, "done", "hub"));
  assert.match(rows(hub)[0].title, /共享日历/);
});

test("closing a page or the hub during Undo cannot lose an answer; another page can still cancel it", async t => {
  const file = path.join(root, "delayed.db"), hub = kernel(t, file);
  let now = Date.now();
  hub.now = () => now;
  const { id } = need(hub), page = await server(t, hub), phone = await server(t, hub);
  const choice = answer(id, "keep 下月再看。");
  assert.equal((await page.send(choice)).code, 200);
  const queued = rows(hub)[0]?.queued;
  assert.ok(queued?.due > now);
  assert.equal(hub.tables.message.count(), 0);
  assert.notEqual((await page.send(answer(id, "remove", "other"))).code, 200);
  const undo = { key: "undo", args: { id: "N" + id } };
  assert.equal((await phone.send(undo, {}, "notice.undo")).code, 200);
  assert.equal(rows(hub)[0].queued, null);
  now += 500;
  assert.equal((await page.send({ ...choice, key: "second" })).code, 200);
  await phone.send(undo, {}, "notice.undo");
  assert.ok(rows(hub)[0].queued.due > queued.due);
  await page.shut();
  await phone.shut();
  await stop(hub);
  const restarted = kernel(t, file);
  restarted.now = () => now + 10_000;
  await restarted.start();
  assert.equal(rows(restarted).length, 0);
  assert.equal(restarted.tables.message.count(), 1);
  assert.match(restarted.tables.message.first().text, /保留[\s\S]*下月再看/);
  restarted.reactions.settle();
  assert.equal(restarted.tables.message.count(), 1);
});

test("the asker can correct or withdraw a live question, without authorizing the work or changing someone else's request", t => {
  const hub = kernel(t), item = need(hub, action, coord), correction = { ...action, update: item.id, title: "请登录另一个工作区" };
  assert.throws(() => need(hub, correction, { role: "coord", name: "someone" }), { code: "missing" });
  const newer = need(hub, correction, coord);
  assert.equal(newer.id, item.id);
  assert.equal(rows(hub).length, 1);
  assert.equal(hub.row("notice/" + item.id).title, correction.title);
  assert.throws(() => settle(hub, item.id, "done"), /changed/);
  hub.verbs.get("notice.drop").run(hub, { id: item.id, why: "已经自行恢复。" }, coord);
  assert.equal(rows(hub).length, 0);
  assert.equal(hub.events.count("kind = 'notice.settled'"), 0);
  assert.equal(rows(hub, "gone")[0].state, "gone");
  assert.throws(() => settle(hub, item.id, "done", local, newer.rev), /state/);
});

test("only the local owner may place an order, and two sends return the same task", async t => {
  const hub = kernel(t), home = await server(t, hub), input = { key: "draft-1", args: { text: "Find the missing page." } };
  assert.equal((await home.send(input, { origin: "https://elsewhere.test" }, "order")).code, 403);
  assert.equal((await home.ask("do/order", input)).code, 403);
  assert.equal((await home.send(input, { "cf-ray": "12" }, "order")).code, 403);
  assert.equal((await home.send({ key: "blank", args: { text: "   " } }, {}, "order")).code, 422);
  const other = await server(t, hub, false);
  assert.equal((await other.send(input, { "X-Swarm-Token": home.boot.answerToken }, "order")).code, 404);
  assert.equal(hub.tables.task.count(), 0);
  const replies = await Promise.all([home.send(input, {}, "order"), home.send(input, {}, "order")]);
  assert.deepEqual(replies.map(r => r.code), [200, 200]);
  const answers = replies.map(r => JSON.parse(r.text));
  const original = answers.find(a => !a.again);
  assert.deepEqual(answers.find(a => a.again), { ...original, again: true });
  const { id, n, to } = original;
  assert.equal(to, "plan");
  assert.equal(n, 1);
  assert.equal(hub.tables.task.get(id).spec.words, input.args.text);
  assert.equal(hub.tables.task.count(), 1);
});

test("an owner can preview and then cut; history is not mixed back into the current inbox", async t => {
  const hub = kernel(t), item = need(hub);
  await settle(hub, item.id, "keep");
  const home = await server(t, hub);
  const before = await home.send({ key: "try", args: { name: "closed" }, dry: true }, {}, "chapter.close");
  assert.equal(before.code, 200);
  assert.equal(JSON.parse(before.text).tasks, 0);
  assert.equal(hub.tables.notice.get(item.id).era, null);
  assert.equal((await home.send({ key: "file", args: { name: "closed", base: "/etc/hosts" } }, {}, "chapter.close")).code, 400, "only a text, never a file, comes from the page");
  assert.equal((await home.send({ key: "close", args: { name: "closed", base: { name: "ground.md", text: "Begin with tea." } } }, {}, "chapter.close")).code, 200);
  assert.equal(hub.read("boot", {}, { owner: true }).periods[0].base, "Begin with tea.");
  assert.equal(rows(hub, "settled").length, 0);
  assert.equal(rows(hub, "settled", "closed")[0].answers[0].choice, "keep");
  assert.equal((await home.send({ key: "twice", args: { name: "closed" } }, {}, "chapter.close")).code, 409);
});

test("retrying a lost reply across a restart needs a new token and cannot deliver twice", async t => {
  const file = path.join(root, "notice.db");
  const old = kernel(t, file), item = need(old, action), first = await server(t, old), reply = answer(item.id, "done 已处理");
  assert.equal((await first.send(reply)).code, 200);
  await first.shut();
  await stop(old);
  const hub = kernel(t, file), next = await server(t, hub);
  assert.notEqual(next.boot.answerToken, first.boot.answerToken);
  assert.equal((await next.send(reply, { "X-Swarm-Token": first.boot.answerToken })).code, 403);
  assert.equal((await next.send(reply)).code, 200);
  const now = hub.now() + 10_000;
  hub.now = () => now;
  hub.reactions.settle();
  assert.equal(hub.tables.message.count(), 1);
  assert.equal(rows(hub).length, 0);
  assert.equal(rows(hub, "settled")[0].answers[0].text, "已处理");
});

test("five hundred open notices for one person name the most repeated cause in list and on raise", t => {
  const hub = kernel(t);
  const now = hub.now();
  hub.tx(() => {
    for (let i = 0; i < 499; i++) {
      const grp = i < 320 ? "signin" : "stuck";
      hub.tables.notice.add({
        type: "question", form: "decide", source: "s/" + i, data: {}, zone: "core", about: [], v: 1, rev: 1,
        state: "open", hub: "here", to: ["user"], lies: null, person: "user", by: "hub",
        cause: grp + ":" + i, group: grp, count: 1, title: "Item " + i, why: "Waiting",
        body: { options: [{ key: "ok", text: "OK", then: "Go" }], silence: "wait", files: [] },
        detail: null, urgent: null, due: null, at: now + i, changed: now + i, answers: [], trail: [], wake: null
      });
    }
  });
  const before = hub.read("notices", { state: "open", mine: true }, { owner: true });
  assert.equal(before.overload, undefined);
  const raised = hub.modules.human.raise(hub, {
    type: "question", zone: "core", title: "Final question", why: "Crosses 500.",
    options: [{ key: "a", text: "A", then: "Do A" }, { key: "b", text: "B", then: "Do B" }],
    recommend: "a", because: "Simpler", to: ["user"]
  }, { name: "hub", role: "hub" });
  assert.equal(raised.overload?.open, 500);
  assert.equal(raised.overload?.cause, "signin");
  assert.equal(raised.overload?.count, 320);
  const list = hub.read("notices", { state: "open", mine: true }, { owner: true });
  assert.equal(list.overload?.cause, "signin");
  assert.equal(list.overload?.count, 320);
  const wordsEn = format({ ...hub.reads.get("notices"), name: "notice.list", kind: "read" }, list, { lang: "en" }).text;
  assert.match(wordsEn, /501 open notices for user.*most repeated cause: signin \(320\)/);
  const wordsZh = format({ ...hub.reads.get("notices"), name: "notice.list", kind: "read" }, list, { lang: "zh" }).text;
  assert.match(wordsZh, /重复最多的原因：signin（320 件）/);
  const overloadRow = hub.tables.notice.first("WHERE cause='overload:user' AND state='open'");
  assert.ok(overloadRow && overloadRow.title.includes("signin"));
});
