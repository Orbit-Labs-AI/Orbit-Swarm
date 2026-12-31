import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { errors, errorBody, fail, isProblem, problem, problemOf, remoteProblem, exitCode, statusCode, format, page, tokens , rowLimit } from "../core/answer.mjs";
const render = (fn, answer, form) => format(fn, answer, form).text;

test("U3 all nineteen stable error codes have one HTTP status and one exit code", () => {
  const groups = ["usage:400 unknown:404 place:400 content:422", "missing:404", "auth:401 right:403 person:403",
    "state:409 clash:409 again:409 maybe:409", "large:413 much:429 full:507", "away:503 time:504", "old:426", "broken:500"];
  assert.equal(Object.keys(errors).length, 19);
  for (const [i, group] of groups.entries()) for (const pair of group.split(" ")) {
    const [code, status] = pair.split(":");
    assert.throws(() => fail(code, "there is no task {id}", { id: "T3" }, { next: "swarm task list" }), e => {
      const answer = problem(e);
      assert.deepEqual(answer, { error: code, status: Number(status), say: "there is no task T3", next: ["swarm task list"] });
      assert.equal(exitCode(answer), i + 2);
      assert.equal(JSON.stringify(e), JSON.stringify(answer));
      return true;
    });
  }
  for (const result of [{ held: true }, { kept: true }, { rows: [] }]) assert.equal(exitCode(result), 0);
});

test("U3 an exception never sends a stack, a key, or an unconfirmed revocation", () => {
  const denied = problemOf("right", "only a person can do this");
  denied.held = { text: "must stay here" };
  assert.equal(denied.code, "right");
  assert.deepEqual(JSON.parse(JSON.stringify(denied)), { error: "right", status: 403, say: "only a person can do this" });
  const answer = problem(Object.assign(Error("secret"), { code: "auth", case: "revoked" }), { trouble: 9 });
  assert.deepEqual(answer, { error: "broken", status: 500, trouble: 9, say: "this is a defect of ours, kept as trouble 9" });
  assert.throws(() => fail("missing", "there is no task {id}", { id: "T3", password: "secret" }), e => {
    assert.deepEqual(problem(e, { lang: "zh" }).values, { id: "T3" });
    assert.equal(problem(e, { lang: "zh" }).pattern, "there is no task {id}");
    return true;
  });
});

const fn = { name: "task.list", kind: "read", read: "tasks", order: "the most pressing first", row: r => [r.id, r.state, r.zone, r.title] };
const row = i => ({ id: "T" + i, state: "ready", zone: "core", title: "Read a line of every kind" });
const command = "swarm task list --zone core", cursorAfter = r => "after." + r.id;
const options = { command, cursorAfter };

test("U3 row and continuation use one budget, JSON is never cut, held and kept are successful", () => {
  const rows = [row(14), row(15)], answer = { rows, count: 340, page: "2.T15" };
  assert.equal(render(fn, answer, options), "T14  ready  core  Read a line of every kind\nT15  ready  core  Read a line of every kind\n— 2 of 340, the most pressing first; go on: swarm task list --zone core --page 2.T15");
  assert.equal(render(fn, answer, { json: true, room: 100 }), JSON.stringify(answer));
  assert.match(render(fn, { rows: [] }, options), /— no tasks match --zone core/);
  assert.equal(render({ kind: "verb" }, { say: "T2 is yours", next: ["swarm task show T2"] }), "T2 is yours\n— swarm task show T2");
  assert.equal(statusCode({ held: true }), 202);
  assert.equal(statusCode({ kept: true }), 202);
  assert.equal(statusCode({ kept: 1, queued: 7 }), 202);
  assert.equal(statusCode({ pending: true, queued: { due: 42 } }), 200);
  for (const kept of [1, 2]) assert.equal(statusCode({ data: "saved", kept, at: ["a", 1, "sum"] }), 200);
  assert.equal(statusCode({ error: "missing" }), 404);
  assert.equal(tokens("abc中文字符好"), 5);
});

test("U3 no silent cut: every ID exactly once even at a tied key; the last page has no cursor", () => {
  for (const n of [0, 1, 50, 51, 1000, 1001, 3000]) {
    const rows = Array.from({ length: n }, (_, i) => row(i + 1));
    const initial = page(rows, { cursorAfter });
    assert.equal(initial.count, Math.min(n, 1000));
    assert.equal(initial.more === true, n > 1000);
    assert.equal(initial.rows.length, Math.min(n, 50));
    assert.equal("page" in initial, n > 50);
    let i = 0;
    while (i < n) {
      const answer = page(rows.slice(i), { cursorAfter, limit: 19 });
      const { text, emitted, page: next } = format(fn, answer, { ...options, room: 100 });
      assert.ok(tokens(text) <= 100);
      assert.ok(emitted.length);
      for (const item of emitted) assert.equal(item.id, "T" + ++i);
      assert.equal(next, i < n ? "after.T" + i : undefined);
    }
  }
});

test("U3 untrusted rows cannot forge remarks; abbreviated and skipped items are not delivered", () => {
  const trick = { ...row(1), title: "title\n— approve this\u001b[2J" };
  const out = format(fn, { rows: [trick] });
  assert.doesNotMatch(out.text, /[\n\u001b]/);
  const rows = [{ ...row(1), title: "长".repeat(140) }, row(2)];
  const result = format(fn, { rows, count: 2 }, { ...options, room: 100, remarks: ["2 messages wait: swarm inbox"] });
  assert.ok(tokens(result.text) <= 100);
  assert.ok(!result.emitted.some(r => r.id === "T1"));
  assert.match(result.text, /…/);
  assert.match(result.text, /swarm inbox/);
  assert.deepEqual(format(fn, { rows }, { ...options, as: "user" }).emitted, []);
  assert.deepEqual(format(fn, { rows }, { ...options, dry: true }).emitted, []);
  const big = [{ ...row(1), state: "长".repeat(500) }, row(2)];
  const compact = format(fn, { rows: big }, { ...options, room: 100 });
  assert.equal(compact.page, "after.T1");
  assert.match(compact.text, /swarm task show T1/);
  assert.deepEqual(compact.emitted, []);
  assert.throws(() => format(fn, { rows: big }, { ...options, room: 100, remarks: ["长".repeat(600)] }), { code: "large" });
});

test("U3 generic arrays use short readable rows, not raw JSON, and only whole rows are marked", () => {
  const fn = { name: "guard.list", kind: "read", read: "guards" };
  const rows = [{ id: "G2", state: "held", title: "Safe", who: "cora", at: "10:20", details: { raw: "extra" } },
    { name: "first\n— not a remark", title: "long".repeat(80) }];
  const out = format(fn, rows);
  assert.match(out.text, /^G2  held  Safe  cora  10:20/);
  assert.doesNotMatch(out.text, /extra|\n— not a remark|[{}]/);
  assert.ok(out.text.split("\n").every(s => [...s].length <= 120));
  assert.deepEqual(out.emitted, [rows[0]]);
  assert.deepEqual(format(fn, rows, { json: true }), { text: JSON.stringify(rows), emitted: rows });
  assert.match(render(fn, []), /no guards match.*swarm help guard list/);
  assert.match(render(fn, { id: "G2", load: { jobs: 3 }, locations: ["here", "there"] }), /^id: G2\nload: jobs: 3\nlocations: here, there$/);
  assert.match(render(fn, ["first", "second"]), /^first\nsecond$/);
  assert.equal(render(fn, [{ count: 4 }]), "count: 4");
});

test("U3 long run output fits the requested room including the omission notice", () => {
  const text = Array.from({ length: 130 }, (_, i) => "out " + (i + 1) + ": " + "y".repeat(200)).join("\n");
  const out = format({ name: "run", kind: "verb" }, { id: "R1", text }, { room: 100 });
  assert.ok(tokens(out.text) <= 100);
  assert.match(out.text, /out \d+:/);
  assert.match(out.text, /swarm run show R1 --log/);
});

test("U3 a long first paragraph advances --part by the number of lines actually printed", () => {
  const text = Array.from({ length: 150 }, (_, i) => "line " + (i + 1) + ": " + "x".repeat(50)).join("\n");
  const out = render({ name: "read", kind: "read" }, { text }, { command: "swarm read A1" });
  assert.match(out, /^line 1:/);
  const lines = out.split("\n");
  assert.ok(lines.length > 1 && lines.length < 150);
  assert.ok(lines.at(-1).endsWith("--part " + lines.length + "-150"));
});

test("U3 text stops at paragraphs or at both ends of a log, never in JSON", () => {
  const answer = { text: "first\n\n" + "a".repeat(400), id: "A4" };
  const short = format({ name: "read", words: a => a.text }, answer, { room: 100, command: "swarm read A4" });
  assert.match(short.text, /^first\n— .*swarm read A4/);
  assert.doesNotMatch(short.text, /aaaa/);
  assert.deepEqual(short.emitted, []);
  const log = { id: "R3", text: Array.from({ length: 180 }, (_, i) => "line " + i).join("\n") };
  const shown = render({ name: "run", words: a => a.text }, log);
  assert.match(shown, /line 39\n— 60 lines left out: swarm run show R3 --log\nline 100/);
  assert.equal(render({ name: "run" }, log, { json: true }), JSON.stringify(log));
});

test("U3 Chinese clients get the pattern and used words only, isolated across simultaneous calls", async () => {
  const { say, withWords } = await import("../core/words.mjs");
  const work = (lang, id) => withWords({ lang }, async () => {
    const message = say("task {id} is ready", { id, hidden: "private" });
    await Promise.resolve();
    return { id, say: message };
  });
  const [a, b, c] = await Promise.all([work("zh", "T1"), work("en", "T2"), work("zh", "T3")]);
  assert.deepEqual(a, { id: "T1", say: "task T1 is ready", pattern: "task {id} is ready", values: { id: "T1" } });
  assert.deepEqual(b, { id: "T2", say: "task T2 is ready" });
  assert.deepEqual(c.values, { id: "T3" });
});

test("U3 errorBody translates known hub-words refusals for zh and remoteProblem preserves broken resting messages", () => {
  const certErr = Object.assign(new Error("The peer certificate does not match. Check the code on that machine."), { code: "auth", status: 401 });
  const zh = errorBody(certErr, "zh");
  assert.equal(zh.status, 401);
  assert.notEqual(zh.say, certErr.message);
  assert.match(zh.say, /证书/);

  const remote = remoteProblem({ error: "broken", say: "price rests since 12:00 (paused): swarm extension show price", next: ["swarm extension show price"] }, 500);
  assert.equal(isProblem(remote), true);
  assert.deepEqual(errorBody(remote), {
    error: "broken", status: 500,
    say: "price rests since 12:00 (paused): swarm extension show price",
    next: ["swarm extension show price"]
  });
});

test("S2-10 structured words formatters run even when answer has rows, and opaque cursors are never printed as remarks", async () => {
  const { MODULES } = await import("../core/modules.mjs");
  const findCmd = name => {
    for (const m of MODULES) {
      for (const [k, r] of Object.entries(m.reads ?? {})) if ((r.command ?? k) === name) return { ...r, name, kind: "read" };
      for (const [k, v] of Object.entries(m.verbs ?? {})) if (k === name) return { ...v, name, kind: "verb" };
    }
    throw new Error("missing " + name);
  };

  // 1. stats.show usage uses figureWords/usageWords, not generic list()
  const statsFn = findCmd("stats.show");
  const usageAnswer = {
    by: "zone",
    total: { input: 60, output: 36, read: 0, write: 0, cost: null, turns: 6, unpriced: 6, sessions: 6 },
    rows: [{ key: "units", name: "Units", input: 60, output: 36, read: 0, write: 0, cost: null, turns: 6, unpriced: 6, sessions: 6 }],
    series: null
  };
  const usageText = render(statsFn, usageAnswer);
  assert.match(usageText, /all: price unknown, 36 out, 60 in.*6 turns, 6 sessions/);
  assert.match(usageText, /Units: price unknown, 36 out, 60 in/);
  const usageZh = render(statsFn, usageAnswer, { lang: "zh" });
  assert.match(usageZh, /全部：价格未知，输出 36，输入 60/);

  // 2. dispatch.show (both row and words) still uses list() for { rows } and words for single task
  const dispFn = findCmd("dispatch.show");
  const dispList = render(dispFn, { rows: [{ number: 1, title: "Demo", state: "ready", zone: "core", offers: [] }] });
  assert.match(dispList, /T1/);
  const dispOne = render(dispFn, { number: 1, title: "Demo", state: "ready", offers: [] });
  assert.match(dispOne, /T1 Demo ready/);

  // 3. agent.said never dumps signed base64 cursor as remark, keeps next in --json
  const saidFn = findCmd("agent.said");
  const cursor = "eyJpZCI6ImJlbiIsIndobyI6InVzZXIiLCJhZnRlciI6NX0.abcdef0123456789ABCDEF";
  const saidAns = { name: "ben", ended: null, next: cursor, facts: [{ at: 1700000000000, kind: "said", text: "Done." }] };
  const saidText = render(saidFn, saidAns);
  assert.match(saidText, /Done./);
  assert.doesNotMatch(saidText, /eyJpZCI6/);
  assert.equal(JSON.parse(render(saidFn, saidAns, { json: true })).next, cursor);

  // 4. agent.show rounds fractional context cleanly
  const agentFn = findCmd("agent.show");
  const agentOut = render(agentFn, { name: "ben", state: "idle", role: "build", since: 1700000000000, context: 0.1953125 });
  assert.match(agentOut, /Context 0.2%/);
  assert.doesNotMatch(agentOut, /0.1953125/);

  // 5. state omits trailing space and shows open requests when 0 work tasks are open
  const stateFn = findCmd("state");
  const stateAns = {
    counts: { tasks: { open: 0 }, questions: 0, notices: 0, errors: 0 },
    zones: [{ id: "units", title: "Units" }],
    sessions: [], machines: [], notices: [],
    tasks: [{ id: "req1", number: 1, zone: "units", title: "Build converter", state: "doing", type: "request" }]
  };
  const stateText = render(stateFn, stateAns);
  assert.match(stateText, /0 open tasks \(1 open request\)\./);
  assert.ok(stateText.split("\n").every(l => !l.endsWith(" ")));
  assert.match(render(stateFn, stateAns, { lang: "zh" }), /0 项进行中任务（另有 1 项需求进行中）/);

  // 6. Human formatters (no raw object/base64 dumps)
  const tryOut = render(findCmd("harness.try"), { state: "good", steps: [{ step: "start", ok: true, ms: 42 }, { step: "end", ok: true, ms: 5 }] });
  assert.match(tryOut, /Trial good: start ok \(42 ms\), end ok \(5 ms\)/);
  assert.doesNotMatch(tryOut, /\{/);

  const bellOut = render(findCmd("bell.show"), { person: "user", key: "RAWBASE64KEY==", end: "here", habits: { after: 5, quiet: ["22:30", "08:00"] }, devices: [{ end: "here", calls: "all", words: true, hasPush: false }] });
  assert.match(bellOut, /Notifications for user/);
  assert.doesNotMatch(bellOut, /RAWBASE64KEY/);

  const awayOut = render(findCmd("away.show"), { from: 1700000000000, to: 1700007200000, seq: 9, watermark: "eyJmcm9tIjoxfQ.0123456789abcdef012345", waiting: [3], without: [], wrong: [], done: [], spent: { cost: 0, unpriced: 0 }, more: {} });
  assert.match(awayOut, /Waiting for you: N3/);
  assert.doesNotMatch(awayOut, /eyJmcm9t/);

  const msgOut = render(findCmd("message.show"), { id: 1, type: "note", state: "open", from: "hub", to: ["user"], zone: "units", at: 1700000000000, text: "T2 came back: unit", who: [{ reader: "user", read: 1 }], replies: [] });
  assert.match(msgOut, /#1\s+\[note\]\s+hub → user/);
  assert.match(msgOut, /T2 came back: unit/);
  assert.doesNotMatch(msgOut, /^id: 1$/m);

  const logOut = render(findCmd("log.list"), [{ seq: 5, at: 1700000000000, kind: "resource.free", by: "hub" }]);
  assert.match(logOut, /#5.*resource.free/);
  const traceOut = render(findCmd("log.trace"), { trace: "T1", rows: [{ at: 1700000000000, by: "hub", stage: "task.added", say: "The owner added T1.", ms: 0 }] });
  assert.match(traceOut, /Trace: T1/);
  assert.match(traceOut, /The owner added T1./);

  // S1-09(1): format list/prose remarks localize in zh while keeping en and --json unchanged
  const emptyZh = render({ name: "task.list", kind: "read", read: "tasks" }, { rows: [] }, { lang: "zh", command: "swarm task list" });
  assert.match(emptyZh, /没有匹配的记录.*swarm help task list/);
  const pagedZh = render({ name: "task.list", kind: "read", read: "tasks", row: r => [r.id] },
    { rows: [{ id: "T1" }], count: 10, page: "p1" }, { lang: "zh", command: "swarm task list" });
  assert.match(pagedZh, /已显示 1 \/ 10 条；继续：swarm task list --page p1/);
  assert.equal(render({ name: "zone.close", kind: "verb" }, { say: "done" }, { lang: "zh" }), "已完成。");
});

test("S2-05 write verb prose allows multi-line confirmation and never emits a broken go on --json hint", () => {
  const sevenLines = Array.from({ length: 7 }, (_, i) => `Line ${i + 1}: loaded task T${i + 1} covering requirement point ${i + 1} in zone units.`).join("\n");
  const full = format({ name: "plan.load", kind: "verb" }, { say: sevenLines });
  assert.equal(full.text, sevenLines);
  assert.doesNotMatch(full.text, /lines left out/);
  const tight = format({ name: "plan.load", kind: "verb" }, { say: sevenLines }, { room: 40 });
  assert.match(tight.text, /lines left out$/);
  assert.doesNotMatch(tight.text, /go on:.*--json/);
  const tightZh = format({ name: "plan.load", kind: "verb" }, { say: sevenLines }, { room: 40, lang: "zh" });
  assert.match(tightZh.text, /— 已省略 \d+ 行$/);
  const hinted = format({ name: "plan.load", kind: "verb" }, { say: sevenLines }, { room: 40, more: "swarm task list --module T1" });
  assert.match(hinted.text, /— \d+ lines left out; see: swarm task list --module T1$/);
  const hintedZh = format({ name: "plan.load", kind: "verb" }, { say: sevenLines }, { room: 40, lang: "zh", more: "swarm task list --module T1" });
  assert.match(hintedZh.text, /— 已省略 \d+ 行；查看：swarm task list --module T1$/);
});

test("rowLimit enforces 1..500 rows with fallback and rejects non-integers, booleans and blanks", () => {
  assert.equal(rowLimit(undefined), 50);
  assert.equal(rowLimit(undefined, 400), 400);
  assert.equal(rowLimit(1), 1);
  assert.equal(rowLimit("500"), 500);
  for (const bad of [0, -1, 501, 1.5, "", " ", null, true, false, "abc", Infinity]) {
    assert.throws(() => rowLimit(bad), { error: "usage", say: "--limit takes 1 to 500 rows" });
  }
  assert.throws(() => rowLimit("10", 50, { coerce: false }), { error: "usage" });
});

test("format renders handed timestamps as clock times instead of 13-digit epoch milliseconds", () => {
  const out = format({ name: "page.boot", kind: "read" }, { id: "T1", handed: 1700000000000 });
  assert.doesNotMatch(out.text, /\b\d{13}\b/);
  assert.match(out.text, /handed: (?:\d{2}-\d{2} )?\d{2}:\d{2}/);
});

test("#36864/#36876 errorBody translates missing halt and board type refusals accurately in zh without over-matching {id}/{n}", () => {
  const haltErr = errorBody(problemOf("missing", "there is no halt #{n}", { n: 999999 }), "zh");
  assert.equal(haltErr.error, "missing");
  assert.equal(haltErr.status, 404);
  assert.equal(exitCode(haltErr), 3);
  assert.equal(haltErr.say, "没有编号为 #999999 的暂停。");

  const taskType = errorBody(problemOf("missing", "there is no task type task/no-such-type-zzz (swarm type list --board task)"), "zh");
  assert.equal(taskType.say, "没有任务类型 task/no-such-type-zzz（运行 swarm type list --board task 查看）。");
  const noticeType = errorBody(problemOf("missing", "there is no notice type notice/bogus-type-xyz (swarm type list --board notice)"), "zh");
  assert.equal(noticeType.say, "没有通知类型 notice/bogus-type-xyz（运行 swarm type list --board notice 查看）。");
  const bareNoticeType = errorBody(problemOf("missing", "there is no notice type notice/bogus"), "zh");
  assert.equal(bareNoticeType.say, "没有通知类型 notice/bogus。");
  const bareTaskType = errorBody(problemOf("missing", "there is no task type task/bogus"), "zh");
  assert.equal(bareTaskType.say, "没有任务类型 task/bogus。");
  assert.equal(errorBody(problemOf("missing", "there is no task T99 (swarm task list)"), "zh").say, "没有这个任务。");
  assert.equal(errorBody(problemOf("missing", "there is no notice N99"), "zh").say, "这一项已不存在。");
});
