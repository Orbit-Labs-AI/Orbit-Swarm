import "./log-words.js";
import { steps } from "./axis.js";
import { asked as askedFor, conditions, judged } from "./conditions.js";
import { deed } from "./deed.js";
import { h } from "./dom.js";
import { family, MODELS, sign } from "./icons.js";
import { hours, shares, stretch } from "./hours.js";
import { receivedBy, requestPoints } from "./points.js";
import { goesOn, oneMore, taskDeeds } from "./task-acts.js";
import { asOf, group, zoneName } from "./parts.js";
import { gist, isHollow, isSame, localTitle, plain } from "./plain.js";
import { hasRounds, limitsOf, loopOf, roundsChart } from "./rounds.js";
import { heard, language, learn, moves, t, translated } from "./say.js";
import { present, state, use } from "./store.js";
import { actor, bare, columns, find, fold, go, headed, href, lines, lookup, nameOf, prose, some, spent, sums, tells, testCounts, titleOf, whoIs } from "./tell.js";
import { track } from "./track.js";
import { pullRow } from "./work-view.js";
import { ofHub } from "./hub-words.js";
import { receivers, wordsOf } from "./said.js";
import { stopped, waitsOf } from "./waiting.js";
import { clock, count, FILE, KIND, listing, money, ROLE, some as counted, span, TASK } from "./words.js";

learn({
  Waited: "等待", "Waited to be taken": "待分配", "Waited for a tester": "待测", "With its coordinator": "协调员处理", Built: "开发", Repaired: "修复", Designed: "设计", Wrote: "撰写", Researched: "调研", Planned: "规划", Worked: "处理", Reworked: "返工",
  Tested: "测试", "Test: sent back": "测试退回", "Test: passed": "测试通过", Joined: "合入", "Joined the main line": "合入主线", "Joining the main line": "正在合入", "Could not join the main line": "未能合入", "Not joined": "未合入",
  Took: "用时", "So far": "已进行", "Waited before": "此前等待", "Waits for": "已等待", "Parts done": "子任务完成", "From the first work to the end": "从开工到结束", "From the order to the first work": "从提出到开工", "Sent back by a test or by a failed landing": "被测试退回或未能合入的次数",
  "Passed the {n} test": "第 {n} 次测试通过", "What everybody who worked on it used": "所有参与者用量之和", "At the prices of the API": "按 API 价格折算",
  "{who}, then {other}": "{who}，之后 {other}", "{who} and {n} who took over one after the other": "{who}及先后接手的{n}个会话", "Sent back": "退回", "No result": "无结论", "ended without a recorded result": "已结束，未记录结论",
  "Clashed {n} with the work of others: {files}": "与他人更改冲突{n}：{files}", "Clashed {n} with the work of others": "与他人更改冲突{n}", "Failed: {what}": "未通过：{what}", "Failed: {what}, and {n} more": "未通过：{what}，另有{n}项",
  "What was wrong": "问题", "ready {span} before": "提前{span}就绪", "ready {span} after the start": "开始后{span}就绪", "still missing": "尚未完成", "began {span} later": "{span}后开始", "had begun already": "已提前开始", "has not begun": "尚未开始",
  "{who} asked {whom}": "{who}向{whom}提问", "{who} after {span}": "{who}，{span}后", "The user decided": "用户决定", Asked: "提问", Decided: "决定", Said: "对话", Trouble: "故障", "solved after {span}": "{span}后解决", "not solved": "尚未解决",
  "Main line": "主线", "Round {n}": "第{n}轮", Rounds: "轮次", Checks: "检查", Model: "模型", "In all": "全程", "How it stood": "记录", "What it used": "消耗", Discussions: "讨论", "Pull requests": "合并请求", "From the order to the end, by what it did": "从提出到完成，按做的事划分", "What was used in each stretch of time, in the color of what was going on": "每段时间的消耗，颜色表示当时的阶段",
  "Tests, questions and troubles on the way": "途中的测试、提问和故障", "Attempts until it passed": "通过之前尝试的次数", "{passed} of {all}": "{passed}/{all}",
  "Nothing stands in its way. It waits for a free session.": "前置条件已满足，等待空闲会话接手。", "{who} is at it: {what}": "{who}正在处理：{what}", "{who} is at it.": "{who}正在处理。", "{who} is done; it waits for a tester.": "{who}已提交，等待测试员接手。", "{who} tests it.": "{who}正在测试。",
  "It passed and is being joined to the main line.": "测试已通过，正在合入主线。", "Show its chain": "查看前后关联", "Stopped until somebody decides.": "已暂停，等待决定。", "Since {clock}, {span}": "{clock}开始，已{span}", "Needed first": "前置任务", "Waited for it": "后续任务",
  "Asked for": "需求", "Done when": "完成条件", "What happened": "实际情况", "Suggested fix": "建议修复方式", "How it went": "经过", Parts: "子任务", Words: "沟通", People: "参与者", Files: "文件", "Before others": "优先", "When there is time": "稍后", Everybody: "所有人", Helper: "协助"
});

const VERB = { build: "Built", fix: "Repaired", design: "Designed", docs: "Wrote", research: "Researched", survey: "Researched", plan: "Planned" };
const OVER = ["done", "dropped"];
const ordinal = n => language() === "zh" ? n : n + (["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? "th");
const times = n => language() === "zh" ? n + " 次" : String(n);
const stageOf = (task, again) => again ? "Reworked" : VERB[task.type] ?? "Worked";

/** The course of a task as people would tell it: how long it waited, was worked on, tested and worked on again. */
export function course(task) {
  const pieces = [], { attempts = [], spans = [] } = task;
  let back = false;
  for (const { state, at, end, ms, by, part } of spans) {
    const attempt = attempts.findLast(a => (a.review?.at ?? Infinity) <= at + 5000), passed = state === "verify" ? attempt?.review?.passed : undefined, landing = state === "landing" && attempts.findLast(a => a.landing && a.landing.at <= at + 5000)?.landing;
    const work = stageOf(task), [name, tone, stage = "Waited"] = {
      waiting: ["Waited", "wait"], ready: ["Waited to be taken", "wait"], handed: ["Waited for a tester", "wait"], held: ["On hold", "hold"], doing: part === "lead" ? ["With its coordinator", "wait"] : [stageOf(task, back), "work", work], changes: ["Reworked", "work", work],
      verify: passed === false ? ["Test: sent back", "back", "Tested"] : passed ? ["Test: passed", "pass", "Tested"] : ["Tested", "test", "Tested"],
      landing: landing?.ok === false ? ["Could not join the main line", "bad", "Joined"] : task.landed || OVER.includes(task.state) ? ["Joined the main line", "pass", "Joined"] : ["Joining the main line", "test", "Joined"]
    }[state] ?? [];
    if (passed === false || state === "changes" || landing?.ok === false) back = true;
    if (!name || !ms) continue;
    const last = pieces.at(-1), who = by && ["work", "test", "pass", "back"].includes(tone) && state !== "landing" ? [by] : [];
    if (last?.name === name && last.tone === tone) { last.end = end; last.ms += ms; last.who = [...new Set([...last.who, ...who])]; }
    else pieces.push({ name, tone, stage, at, end, ms, who });
  }
  return pieces.map(p => ({ ...p, name: t(p.name), told: listing([t(p.name), stretch(p.at, p.end), span(p.ms), p.who.map(nameOf).join(", ")]) }));
}

/** What a task may cost stands behind what it has cost. */
const withBudget = (figures, budget) => figures.map(one => one[0] === "Cost" && budget?.cost ? ["Cost", one[1] + " / " + money(budget.cost), ...one.slice(2)] : one);
/** The few figures that count, worked out from what was recorded. */
export function figuresOf(task) {
  const { attempts = [], runs = [] } = task, tests = attempts.filter(a => a.review?.end != null), isOver = OVER.includes(task.state), end = task.finished ?? present(), parts = (task.related ?? []).filter(one => task.children?.includes(one.id));
  const began = task.type === "request" ? task.at : attempts[0]?.at ?? task.started, returns = attempts.filter(a => a.returned != null || a.landing?.ok === false).length;
  const done = parts.filter(one => one.state === "done").length, waited = began - task.at, last = runs.findLast(r => r.passed != null), model = MODELS[whoIs(attempts.at(-1)?.by ?? task.owner)?.model];
  const time = listing([t("From the first work to the end"), waited > 0 && t("Waited before") + " " + span(waited)]);
  return [
    parts.length > 0 && ["Parts done", count(done) + " / " + count(parts.length), undefined, "checks"],
    model && ["Model", [family(whoIs(attempts.at(-1)?.by ?? task.owner).model), model.name], listing([...new Set(attempts.flatMap(a => a.sessions ?? []).map(s => s.name))])],
    began != null ? [isOver ? "Took" : "So far", span(end - began), time, "clock"] : !isOver && ["Waits for", span(end - task.at), undefined, "clock"],
    ...withBudget(spent(task), limitsOf(task).budget),
    returns > 0 && ["Reworked", times(returns), t("Sent back by a test or by a failed landing"), "rounds"],
    last ? ["Checks", t("{passed} of {all}", { passed: count(last.passed), all: count(last.passed + (last.failed ?? 0)) }), listing([plain(last.label), testCounts(last)]), "tests"]
      : tests.length > 0 && ["Tested", times(tests.length), tests.at(-1).review.passed ? t("Passed the {n} test", { n: ordinal(tests.length) }) : null, "tests"]
  ].filter(Boolean);
}

const TONE = { work: "ai", test: "test", back: "warn", pass: "good", bad: "bad", wait: "soft", hold: "warn" };
/** The steps of a task between the main line, its work and its tests. Waits that follow each other are one, and work that came back is the next round. */
export function wayOf(task) {
  const steps = [], isAgain = (task.attempts ?? []).length > 1 || (task.spans ?? []).some(s => s.state === "changes");
  let round = 1, wasBack = false, wasHanded = false, begun = false;
  course(task).forEach((p, i) => {
    const tone = TONE[p.tone], last = steps.at(-1), key = "step " + i;
    if (["wait", "hold"].includes(p.tone)) {
      wasHanded ||= p.name === t("Waited for a tester");
      if (last?.kind === "wait" && last.tone === tone) { last.ms += p.ms; last.says = span(last.ms); last.told += "\n" + p.told; } else steps.push({ ...p, key, kind: "wait", lane: begun ? 1 : 0, tone, says: span(p.ms) });
    } else if (p.stage === "Tested") {
      wasBack = p.tone === "back";
      steps.push({ ...p, key, kind: "test", lane: 2, tone, name: t(wasBack ? "Sent back" : p.tone === "pass" ? "Passed" : "In test"), says: span(p.ms), knot: p.tone === "test" ? family(whoIs(p.who[0])?.model) : sign(wasBack ? "bad" : "passed") });
    } else if (p.stage === "Joined") { wasBack = p.tone === "bad"; steps.push({ ...p, key, kind: "join", lane: 0, tone, name: t(wasBack ? "Not joined" : "Joined"), says: span(p.ms), knot: wasBack ? sign("bad") : null }); }
    else {
      if (wasBack || wasHanded || p.name === t("Reworked")) { if (begun) round++; wasBack = wasHanded = false; } // whoever goes on after he has handed in begins the next one
      begun = true;
      steps.push({ ...p, key, kind: "work", lane: 1, tone, name: isAgain ? t("Round {n}", { n: round }) : p.name, says: span(p.ms), knot: family(whoIs(p.who[0])?.model) });
    }
  });
  const now = steps.at(-1), done = { waiting: 0, ready: 0, held: begun ? 1 : 0, doing: 1, verify: now?.kind === "test" ? 2 : 1, landing: 3 }[task.state] ?? 3;
  if (task.state === "done" && now?.lane > 0) steps.push({ key: "end", kind: "join", lane: 0, tone: "good", at: now.end, end: now.end, ms: 0, told: t("Finished") });
  return { steps, ahead: [{ lane: 1, name: t(stageOf(task)) }, { lane: 2, name: t("Tested") }, { lane: 0, name: t("Joined") }].slice(done) };
}

/** How it stands and what it waits for, in one sentence. */
function standing(task) {
  const { attempts = [], spans = [] } = task, last = spans.at(-1), author = attempts.at(-1)?.by ?? task.owner, own = state.sessions.get(task.owner), tester = attempts.at(-1)?.review?.by;
  const stops = waitsOf(task, { isLinked: true }), why = stops && stopped(stops.says);
  const said = {
    waiting: why, ready: why || t("Nothing stands in its way. It waits for a free session."), held: why || tells(task.holds?.at(-1)?.text, { room: 160, fallback: t("Stopped until somebody decides.") }), landing: t("It passed and is being joined to the main line."),
    doing: author && (own?.note ? t("{who} is at it: {what}", { who: actor(author, { isMarked: false }), what: plain(own.note, find) }) : t("{who} is at it.", { who: actor(author, { isMarked: false }) })),
    verify: tester && attempts.at(-1).review.end == null && whoIs(tester) ? t("{who} tests it.", { who: actor(tester, { isMarked: false }) }) : author && t("{who} is done; it waits for a tester.", { who: actor(author, { isMarked: false }) })
  }[task.state];
  return said && h("p", { class: "standing", key: "standing" }, h("span", null, said, task.state === "verify" && why ? [" ", why] : null), stops ? stops.help : task.state === "held" ? goesOn(task) : null, last && h("small", { class: "soft" }, t("Since {clock}, {span}", { clock: clock(last.at), span: span(present() - last.at) })));
}

const direct = (m, names, id) => m.task === id || (m.to.length <= 2 && [m.from, ...m.to.map(bare)].some(name => names.has(name) || name === "task:" + id || name === "item:" + id || find(name)?.id === id));
/** Whoever else wrote into the thread of a question has answered it. */
export const answerTo = (m, messages) => messages.find(one => one.id !== m.id && one.from !== m.from && one.at >= m.at && (one.re === m.id || (m.answered && one.thread === (m.thread ?? m.id) && one.type !== "question")));

/** Everything one learns something from, in the order in which it happened. What only says that a state changed is in the picture above. */
export function storyOf(task) {
  const { attempts = [], holds = [], troubles = [], helpers = [], messages = [], runs = [], decisions = [], id } = task, rows = [], add = row => { rows.push({ key: `${row.kind}-${row.id ?? Math.round(row.at)}`, ...row }); };
  const names = new Set(attempts.flatMap(a => [a.by, ...(a.sessions ?? []).map(s => s.name)]));
  attempts.forEach((a, i) => {
    add({ kind: "attempt", id: i, at: a.at, by: a.by, attempt: a, again: i > 0, isOpen: a.handed == null && a.returned == null && !OVER.includes(task.state) });
    for (const [k, r] of (a.reviews ?? [a.review]).entries()) if (r) add({ kind: "test", id: i + "-" + k, at: r.at, by: r.by, review: r });
    if (!a.review && a.returned != null) add({ kind: "back", at: a.returned, reason: a.reason, sign: "warn" });
    if (a.landing?.ok === false) add({ kind: "missed", at: a.landing.end ?? a.landing.at, landing: a.landing, sign: "bad" });
  });
  for (const one of holds) add({ kind: "hold", at: one.at, by: one.by, hold: one, sign: "held" });
  for (const r of runs) if (r.state !== "running") add({ kind: "run", id: r.id, at: r.at, run: r, sign: r.state === "passed" ? "passed" : "bad" });
  for (const one of helpers) add({ kind: "helper", id: one.name, at: one.since, by: one.name, helper: one });
  for (const one of troubles) add({ kind: "trouble", id: one.id, at: one.first, trouble: one, sign: "bad" });
  for (const one of decisions) add({ kind: "choice", id: one.id, at: one.finished ?? one.at, decision: one, sign: one.finished ? "done" : "held" });
  for (const m of messages) {
    if (!m.text || m.contextOnly || !direct(m, names, id) || isHollow(plain(m.text))) continue;
    if (m.type === "question" && names.has(m.from)) add({ kind: "ask", id: m.id, at: m.at, by: m.from, message: m, answer: answerTo(m, messages) });
    else if (m.type === "decision" && !names.has(m.from) && whoIs(m.from)) add({ kind: "word", id: m.id, at: m.at, by: m.from, message: m });
  }
  return gathered(rows.sort((a, b) => a.at - b.at));
}
/** Of many words on the way the first ones stand for all. */
function gathered(rows, most = 3) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    let end = i;
    while (["word", "ask"].includes(rows[end]?.kind)) end++;
    if (end - i > most) { out.push(...rows.slice(i, i + most - 1), { ...rows[i + most - 1], kind: "words", by: undefined, key: "words-" + rows[i].key, rows: rows.slice(i + most - 1, end) }); i = end - 1; } else out.push(rows[i]);
  }
  return out;
}

const small = (...parts) => h("p", { class: "step-note" }, listing(parts.flat()));
function hands({ by, sessions = [] }) {
  const names = [...new Set(sessions.map(s => s.name))];
  if (names.length < 2) return nameOf(by ?? names[0]);
  return names.length === 2 ? t("{who}, then {other}", { who: nameOf(names[0]), other: nameOf(names[1]) }) : t("{who} and {n} who took over one after the other", { who: nameOf(names[0]), n: names.length - 1 });
}
const failure = failed => failed?.length ? h("p", { class: "step-note bad" }, failed.length > 1 ? t("Failed: {what}, and {n} more", { what: plain(failed[0]), n: failed.length - 1 }) : t("Failed: {what}", { what: plain(failed[0]) })) : null;
const word = m => go("message/" + m.id, gist(m.text, { find, room: 150 })[0], "said");
const reply = (m, answer) => answer?.text ? h("p", { class: "reply" }, h("small", null, t("{who} after {span}", { who: nameOf(answer.from), span: span(answer.at - m.at) })), gist(wordsOf(answer), { find, room: 150 })[0]) : null;

/** What stands in a row: its name, the tone of it, and what one learns from it. */
const hubNote = (text) => (text && heard(text) ? ofHub(text) : text);
const TOLD = {
  attempt({ attempt: a, again, task }) {
    const files = (a.conflicts?.files ?? []).map(file => plain(file)).filter(Boolean).slice(0, 3).join(", "), n = a.conflicts && times(a.conflicts.n);
    const note = hubNote(a.note);
    return [t(stageOf(task, again)), "", [note && !isHollow(plain(note)) ? tells(note, { room: 200 }) : h("p", { class: "soft" }, hands(a)), a.conflicts && small(files ? t("Clashed {n} with the work of others: {files}", { n, files }) : t("Clashed {n} with the work of others", { n })), !a.landing && failure(a.failed)]];
  },
  test({ review: r }) {
    const said = (language() === "zh" && r.zh) || translated(r.text), points = (r.points ?? []).filter(p => p.text);
    return [t(r.end == null ? "In test" : r.passed ? "Passed" : r.passed === false ? "Sent back" : "No result"), r.passed ? "good" : r.passed === false ? "warn" : "", [said ? prose(said.replace(/^(?:需要修改|Changes requested|PASS|CHANGES)[：:.]\s*/, "").replace(/^\p{Ll}/u, c => c.toUpperCase()), { room: 200 }) : h("p", { class: "soft" }, nameOf(r.by)),
      !r.passed && points.length > 0 && fold([t("What was wrong"), " ", h("small", null, count(points.length))], h("ol", { class: "points" }, points.map((p, i) => h("li", { key: i }, tells(p.text, { room: 200 })))), { key: "points", cls: "rest" })]];
  },
  back: ({ reason }) => [t("Sent back"), "warn", tells(reason)],
  missed: ({ landing }) => [t("Not joined"), "bad", failure(landing.failed) ?? h("p", { class: "soft" }, t("Could not join the main line"))],
  hold: ({ hold }) => [t("On hold"), "warn", tells(hold.text, { room: 200 })],
  run: ({ run }) => [t("Tested"), run.state === "passed" ? "good" : "bad", [go("run/" + run.id, plain(run.label) || t("Test log")), small(testCounts(run), run.seconds != null && span(1000 * run.seconds))]],
  helper: ({ helper: s }) => [t("Helper"), "", tells(s.note ?? s.title, { room: 200 })],
  trouble: ({ trouble: r }) => [t("Trouble"), "bad", [prose(ofHub(r.what || r.title), { room: 200 }), small(r.solved ? t("solved after {span}", { span: span(r.solved - r.first) }) : t("not solved"))]],
  choice: ({ decision: d }) => [t("The user decided"), "good", prose(d.answer || titleOf(d))],
  ask: ({ message: m, answer }) => [t("Asked"), "", [word(m), reply(m, answer)]],
  word: ({ message: m }) => [t("Decided"), "", word(m)],
  words: ({ rows }) => [t("Said"), "", fold(counted(rows.length, "message"), h("ul", { class: "talk" }, rows.map(({ message: m, answer }) => h("li", { key: m.id }, h("div", null, h("p", { class: "step-note" }, nameOf(m.from)), word(m), reply(m, answer))))), { cls: "rest" })]
};
const refOf = ({ by, target, message, run, trouble }) => target ? "task/" + target.id : message ? "message/" + message.id : trouble ? "trouble/" + trouble.id : run ? "run/" + run.id : by && "session/" + by;
const told = row => { const [name, tone, content] = TOLD[row.kind](row), ref = row.kind !== "words" && refOf(row); return { ...row, name, tone, told: content, href: ref && href(ref), who: row.kind === "ask" ? t("{who} asked {whom}", { who: nameOf(row.by), whom: receivers(row.message) }) : row.by ? nameOf(row.by) : name, knot: row.sign ? sign(row.sign) : family(whoIs(row.by)?.model) ?? h("span", { class: "point" }) }; };

/** The tasks before and after this one, and what ran beside it: what the picture shows around the stages. */
function around(task) {
  const { edges = [], outgoing = [], related = [], helpers = [], troubles = [], attempts = [] } = task, by = new Map(related.map(one => [one.id, one])), start = attempts[0]?.at ?? task.started, end = task.finished ?? present();
  const node = (one, fact) => ({ key: one.id, one, fact });
  const came = edges.flatMap(e => { const one = by.get(e.needs), ready = e.ready ?? (one?.state === "done" ? one.finished : undefined);
    return one ? [node(one, ready == null ? t("still missing") : start && (ready <= start ? t("ready {span} before", { span: span(start - ready) }) : t("ready {span} after the start", { span: span(ready - start) })))] : []; });
  const goes = outgoing.flatMap(({ id, began }) => { const one = by.get(id); return one ? [node(one, began == null ? t("has not begun") : began >= end ? t("began {span} later", { span: span(began - end) }) : t("had begun already"))] : []; });
  const bar = (key, at, end, tone, title, ref) => ({ key, at, end, tone, name: title, href: href(ref), told: listing([title, stretch(at, end ?? present()), span((end ?? present()) - at)]) });
  const parts = (task.children ?? []).flatMap(id => { const one = by.get(id), at = one?.started ?? one?.finished; return at ? [bar(id, at, one.finished, one.state === "done" ? "good" : one.state === "verify" ? "test" : one.state === "held" ? "warn" : "ai", titleOf(one), "task/" + id)] : []; });
  return { came, goes, parts, helped: helpers.map(one => bar(one.name, one.since, one.ended, "ai", one.name, "session/" + one.name)) };
}

/** What was used when, in the colors of what was going on, and what happened on the way. A long wait before the first work is told by the shares, not by an empty clock. */
function clockOf(task, pieces, { parts, helped }) {
  const to = task.finished ?? present(), began = task.attempts?.[0]?.at ?? task.started, isRequest = task.type === "request", from = isRequest || !began || began - task.at < .3 * (to - task.at) ? task.at : began;
  const usage = task.usage ?? [], isPriced = usage.some(u => u.cost > 0), amountOf = u => isPriced ? u.cost ?? 0 : (u.input ?? 0) + (u.output ?? 0) + (u.write ?? 0), toneAt = at => TONE[pieces.findLast(p => p.at <= at)?.tone] ?? "ai";
  const names = new Set((task.attempts ?? []).flatMap(a => (a.sessions ?? []).map(s => s.name))), marks = [
    ...(task.runs ?? []).filter(r => r.state !== "running").map(r => ({ key: "run " + r.id, at: r.end ?? r.at, tone: r.state === "passed" ? "good" : "bad", sign: sign(r.state === "passed" ? "passed" : "bad"), href: href("run/" + r.id), told: listing([plain(r.label) || t("Tested"), testCounts(r)]) })),
    ...(task.troubles ?? []).map(r => ({ key: "trouble " + r.id, at: r.first, tone: "bad", sign: sign("warn"), href: href("trouble/" + r.id), told: plain(ofHub(r.what || r.title), find) })),
    ...(task.messages ?? []).filter(m => m.text && !m.contextOnly && ["question", "decision", "answer"].includes(m.type) && direct(m, names, task.id)).map(m => ({ key: "message " + m.id, at: m.at, tone: names.has(m.from) ? "sent" : "received", href: href("message/" + m.id), told: nameOf(m.from) + ": " + gist(m.text, { find, room: 90 })[0] }))
  ];
  const waits = pieces.reduce((sums, p) => sums.set(TONE[p.tone] === "warn" && p.tone === "back" ? "Tested" : p.stage, (sums.get(p.stage) ?? 0) + p.ms), new Map()), STAGE = { Waited: "soft", Tested: "test", Joined: "good" };
  return h("div", { class: "timing", key: "timing" }, !isRequest && shares("In all", [...waits].map(([name, ms]) => ({ name, ms, tone: STAGE[name] ?? "ai" })), t("From the order to the end, by what it did")),
    hours({ id: "task/" + task.id, from, to, isOver: task.finished != null, rows: [
      { key: "parts", name: "Parts", kind: "bars", list: parts }, { key: "helped", name: "Helper", kind: "bars", list: helped },
      { key: "used", name: "What it used", kind: "columns", tip: t("What was used in each stretch of time, in the color of what was going on"), format: isPriced ? money : undefined, list: usage.map(u => ({ at: u.at, end: u.hourly ? u.at + 3_600_000 : undefined, n: amountOf(u), tone: toneAt(u.at) })) },
      { key: "marks", name: "How it stood", kind: "marks", tip: t("Tests, questions and troubles on the way"), list: marks }
    ] }));
}

/** Who took part, with what they cost. */
function people(task) {
  const seen = new Map();
  for (const a of task.attempts ?? []) for (const { name } of a.sessions ?? []) seen.set(name, "build");
  for (const a of task.attempts ?? []) if (a.review?.by && !seen.has(a.review.by)) seen.set(a.review.by, "verify");
  return [...seen].filter(([name]) => name).map(([name, role]) => ({ name, role, cost: whoIs(name)?.cost }));
}
const crew = rows => h("ul", { class: "crew" }, some(rows, ({ name, role, cost }) => h("li", { key: name }, h("span", { class: "actor" }, actor(name)), h("small", null, ROLE[role]), h("small", null, cost > 0 ? money(cost) : "")), 6));

/** Reports first, then what was handed over and found; a brief only says again what the task says. */
const RANK = { report: 0, verdict: 1, handover: 2, plan: 3, doc: 4, evidence: 5, picture: 5, data: 6, link: 6, run: 7 };
const LABELS = /^(?:(?:session |final |independent )?(?:report|review|result|handover|verdict|brief|status|summary|changes|pass)\b|verdict\.json|[\w.-]+$)/i;
/** A file by its own title when that says something, a report otherwise by the first thing it says. */
export function paperTitle(a) {
  const own = plain(a.title, find), says = own && !isHollow(own) && !LABELS.test(own) && !(a.session && own.includes(a.session));
  const raw = gist(translated(says || !a.lead ? a.title : a.lead), { find, room: 110 })[0].replace(/[.。]$/, "");
  return (raw && localTitle(raw, t)) || t(a.held ? "Held back" : "File");
}
export const paper = a => go("artifact/" + a.id, [h("span", null, paperTitle(a)), h("small", null, FILE[a.kind])], "paper-link");

const TALKS = /^(?:Queued|Handing over|Handover|Exact|Clean|PASS\b|Landed|Merged)/i;
/** The tasks before or after this one, each by its sign and its name. */
export const near = list => h("ul", { class: "crew names-only" }, some(list, ({ key, one, fact }) => h("li", { key, tip: fact && listing([titleOf(one), fact]) }, h("span", { class: "actor" }, sign(one.state), go("task/" + one.id, titleOf(one)))), 6));
/** The tasks that something larger is made of, each with who is at it and how long it took. */
export const partsOf = (list, most = 12) => h("ul", { class: "crew parts-of" }, some(list, one => h("li", { key: one.id }, sign(one.state), go("task/" + one.id, titleOf(one), "name"), h("small", { class: "tail" }, one.owner && nameOf(one.owner)), h("small", null, one.started ? span((one.finished ?? present()) - one.started) : "")), most));
/** There is a proof from the first time on that somebody handed in. */
const wasJudged = ({ state, spec, rounds }) => spec?.sheet && (state === "verify" || (rounds ? rounds.some(one => one.facts?.proof) : ["landing", "done"].includes(state)));
/** The conditions of a task as they stand now, by its proof where it has one. */
export const proven = task => judged(task, wasJudged(task) && use("proof of " + task.id, "proof", { what: "T" + task.n }).data);
/** The way from the page of a task to where it stands among the others. */
export const toChain = task => deed("graph", "Show its chain", undefined, { href: `${location.search}#/tasks?chain=${encodeURIComponent(task.id)}` });

export function taskPage(task) {
  const { spec = {}, attempts = [] } = task, list = proven(task), rows = storyOf(task).map(row => told({ ...row, task })), pieces = course(task), isRequest = task.type === "request", asked = [spec.words, spec.note, spec.scenario].filter(one => one && !isSame(one, titleOf(task))), isOver = OVER.includes(task.state), crowd = people(task), beside = around(task), { came, goes } = beside;
  const priority = { 0: "At once", 1: "Before others", 3: "When there is time" }[task.priority], files = (task.files ?? []).filter(a => a.kind !== "brief").sort((a, b) => RANK[a.kind] - RANK[b.kind] || b.at - a.at);
  const reveal = piece => { const row = rows.findLast(row => row.at <= piece.at + 5000) ?? rows[0], node = document.getElementById(row?.key); node?.scrollIntoView({ block: "center", behavior: moves() ? "smooth" : "instant" }); node?.classList.add("found"); setTimeout(() => node?.classList.remove("found"), 1200); };
  const wish = ["Asked for", isRequest ? requestPoints(task) : (asked.length || spec.points?.length) && [asked.map(value => prose(value, { room: 240 })), spec.points?.length ? h("ol", null, some(spec.points, p => h("li", { value: p.n }, prose(p.text)), 8)) : null], asked.reduce((n, text) => n + lines(text), 0) + Math.min(9, spec.points?.length ?? 0) + (isRequest ? 6 : 0), undefined, 0, "messages"];
  const rawResult = isOver && (spec.said || attempts.findLast(a => a.note && !TALKS.test(plain(a.note)))?.note), result = spec.answer || (rawResult && (heard(rawResult) ? ofHub(rawResult) : translated(rawResult))), parts = (task.children ?? []).map(id => task.related?.find(one => one.id === id)).filter(Boolean);
  const { steps: way, ahead } = wayOf(task), held = list.filter(one => one.is).length;
  const discussions = (task.messages ?? []).filter(m => m.text && !m.contextOnly && !isHollow(plain(m.text))).toSorted((a, b) => b.at - a.at).slice(0, 6);
  const pulls = (task.pulls ?? []).slice(0, 6);
  const section = (one) => { if (!one?.[1]) return null; const [name, content, , note, , iconName] = one; return h("section", { key: name }, headed(group(name, note), iconName), content); };
  const proofSections = [
    ["Rounds", hasRounds(task) && roundsChart(task), 9, loopOf(task), 0, "rounds"],
    ["Done when", (list.length > 0 || oneMore(task)) && [list.length > 0 && conditions(list, { isJudging: task.state === "verify" }), oneMore(task)], 1.6 * list.length + 2, held ? count(held) + " / " + count(list.length) : askedFor(list), 0, "checks"],
    ["How it went", rows.length > 0 && steps(rows), 0, undefined, 0, "steps"],
    !isRequest && wish,
    ["What happened", spec.actual && tells(spec.actual)],
    ["Suggested fix", spec.fix && tells(spec.fix)],
  ].map(section).filter(Boolean);
  const relatedSections = [
    ["Parts", parts.length > 0 && partsOf(parts), 0, count(parts.length), 1, "graph"],
    ["Why", task.why && tells(task.by === "hub" ? ofHub(task.why) : task.why), 0, undefined, 1, "goal"],
    ["Needed first", came.length > 0 && near(came), 0, count(came.length), 1, "needs"],
    ["Waited for it", goes.length > 0 && near(goes), 0, count(goes.length), 1, "after"],
    ["People", crowd.length > 0 && crew(crowd), 0, undefined, 1, "people"],
    ["Files", files.length > 0 && some(files, paper, 5), 0, count(files.length), 1, "read"],
    ["Discussions", discussions.length > 0 && h("ul", { class: "talk" }, discussions.map(m => h("li", { key: m.id }, h("p", { class: "step-note" }, listing([nameOf(m.from), clock(m.at)])), word(m)))), 0, count(discussions.length), 1, "messages"],
    ["Pull requests", pulls.length > 0 && h("div", { class: "list" }, pulls.map(pullRow)), 0, count(pulls.length), 1, "read"],
  ].map(section).filter(Boolean);
  return {
    facts: [sign(task.state), listing([TASK[task.state], isRequest ? KIND.request + " T" + task.n : KIND[task.type], task.zone && zoneName(task.zone), priority && !isOver && t(priority), ...(isRequest && !isOver ? receivedBy(task) : [])]), asOf(task.zone)], title: titleOf(task), tools: [taskDeeds(task), came.length + goes.length ? toChain(task) : null],
    body: [
      result && !isHollow(plain(result)) ? h("div", { class: "result", key: "result" }, prose(result, { room: 220 })) : isRequest ? null : standing(task),
      sums(figuresOf(task)),
      !isRequest && (way.length > 0 || ahead.length > 0) && track({ id: "task/" + task.id, lanes: ["Main line", stageOf(task), "Tested"], pieces: way, ahead, end: isOver ? sign(task.state) : undefined, open: reveal }),
      clockOf(task, pieces, beside),
      isRequest && h("div", { key: "wish" }, columns("wish/" + task.id, [wish])), // his own words with what has become of them come before all else, however long the rest is
      (proofSections.length > 0 || relatedSections.length > 0) && h("div", { class: "sides task-sides" + (proofSections.length && relatedSections.length ? "" : " single"), key: "sides" },
        proofSections.length > 0 && h("div", { class: "proof-col" }, proofSections),
        relatedSections.length > 0 && h("div", { class: "related-col" }, relatedSections))
    ]
  };
}
