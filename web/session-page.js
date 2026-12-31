import { allowedFor } from "./ask.js";
import { steps } from "./axis.js";
import { h } from "./dom.js";
import { hours, shares, stretch } from "./hours.js";
import { wordsOfHub } from "./hub-words.js";
import { family, icon, MODELS, sign } from "./icons.js";
import { empty, postsOf, zoneName } from "./parts.js";
import { cutAt, gist, inWords, isHollow, plain, stepOf } from "./plain.js";
import { receivers, wordsOf } from "./said.js";
import { toolName } from "./kit-view.js";
import { cutTo } from "./route.js";
import { learn, t, translated } from "./say.js";
import { present, use } from "./store.js";
import { sessionDeeds } from "./session-acts.js";
import { answerTo, paper, paperTitle } from "./task-page.js";
import { actor, bare, columns, find, fold, go, href, lines, lookup, nameOf, runText, some, spent, sums, tells, titleOf, whoIs } from "./tell.js";
import { ago, amount, clock, count, day, effortName, exact, FILE, listing, ROLE, SESSION, span, TASK, when } from "./words.js";

learn({
  "Time spent": "用时", Tasks: "任务", Context: "上下文", "At work": "工作", "At rest": "空闲", "Waited for its model": "等待模型", "Waited for a person": "等待人工", "Held back": "未公开", "Working time out of total time": "工作时长，不含空闲", "To {who}": "发给 {who}", "From {who}": "来自 {who}", "{n} sent": "发出{n}条", "{n} received": "收到{n}条",
  "Tokens it wrote in each stretch of time": "每段时间写出的 Token", "How much it holds in mind; at {share} a fresh session takes over": "当前上下文占用；到{share}时由新会话接替", "How often its model answered, the calls of tools among them": "模型回答的次数，包含工具调用",
  "What it built": "开发任务", "What it tested": "测试", "What it settled": "协调事项", "Decided and asked": "决定与提问",
  "{who} asked {whom}": "{who}向{whom}提问", "{who} after {span}": "{who}，{span}后", "No answer came.": "暂无答复。", "asked {whom}": "问 {whom}",
  Model: "模型", "Took over from": "接手自", "Handed over to": "交接给", "Helped": "协助", Helpers: "协助者", "Spoke with": "通信最多", Files: "文件", "Runs without asking": "无需询问即可执行",
  Lately: "最近的步骤", "What it did last": "最后的步骤", "Its words": "说明", File: "文件", Command: "命令", "{n} times": "{n} 次",
  "What it was given": "它的配置", "also {role}, {zone}": "兼{zone}的{role}",
  "Confirmed as done": "确认完成", "Sent to the test": "提交测试", "Set free to begin": "设为可开始", "Handed out": "分派任务", "Put on hold": "暂停任务", "Taken off the list": "取消任务", "Sent to the main line": "提交合入", "Added or changed": "新增或修改", Everybody: "所有人"
});

const MOVES = { done: "Confirmed as done", verify: "Sent to the test", landing: "Sent to the main line", ready: "Set free to begin", doing: "Handed out", waiting: "Added or changed", held: "Put on hold", dropped: "Taken off the list" };

function piece(one) {
  const { part: role, at, end, note } = one;
  return h("li", { key: one.id, class: "piece-of-work" }, sign(one.state), h("div", null, h("p", { class: "step-head" }, go("task/" + one.id, titleOf(lookup(one.id) ?? one)), h("small", null, listing([role === "lead" ? "" : end - at > 60_000 && span(end - at), TASK[one.state]]))), note && h("div", { class: "quiet-text" }, tells(note, { room: 150 }))), h("time", { title: exact(at) }, when(at, present())));
}

/** Who coordinates touches many tasks for a moment: they stand together by what became of them. */
function settled(tasks) {
  const groups = Map.groupBy(tasks, one => MOVES[one.moves?.at(-1)?.kind?.slice(5)] ?? "Added or changed");
  return [...groups].sort((a, b) => b[1].length - a[1].length).map(([name, list]) => fold([t(name), h("small", null, count(list.length))],
    h("ul", { class: "work" }, list.map(piece)), { key: name, cls: "settled" }));
}

function talk(s) {
  const messages = s.messages ?? [], own = messages.filter(m => !m.contextOnly && m.from === s.name && m.text && ["question", "decision"].includes(m.type) && !isHollow(plain(m.text)));
  return own.map((m, i) => { const reply = m.type === "question" && answerTo(m, messages); return h("li", { key: m.id }, h("time", { title: exact(m.at) }, day(m.at) !== day(own[i - 1]?.at ?? s.since) && h("b", null, day(m.at)), clock(m.at)), h("div", null,
    h("p", { class: "step-note" }, t(m.type === "question" ? "asked {whom}" : "to {whom}", { whom: receivers(m) })), go("message/" + m.id, gist(m.text, { find, room: 160 })[0], "said"),
    reply?.text ? h("p", { class: "reply" }, h("small", null, t("{who} after {span}", { who: nameOf(reply.from), span: span(reply.at - m.at) })), gist(wordsOf(reply), { find, room: 150 })[0]) : m.type === "question" && !m.answered && h("p", { class: "reply" }, t("No answer came.")))); });
}

function partners(s) {
  const met = new Map();
  for (const m of s.messages ?? []) if (!m.contextOnly) for (const name of m.from === s.name ? m.to.map(bare) : [m.from]) if (name !== s.name && name !== "all" && !/:/.test(name)) met.set(name, (met.get(name) ?? 0) + 1);
  return [...met].sort((a, b) => b[1] - a[1]).slice(0, 6);
}

/** Its last steps and words, the newest first. The same step again and again is one with its number, and only what failed has a sign of its own. */
function lately(s, most) {
  const { data, error } = use("said by " + s.name, "said", { id: s.name, limit: 60 }, { every: 1200 }), rows = [];
  if (!data) return error ? null : empty("Loading.");
  for (const { at, kind, text, ok, ms } of data.facts) {
    const last = rows.at(-1);
    if (!text?.trim()) continue;
    if (kind !== "said" && last?.text === text) Object.assign(last, { n: last.n + 1, at, ok, ms });
    else rows.push({ key: "step " + at + " " + rows.length, kind, text, at, ok, ms, n: 1 });
  }
  return rows.length > 0 && h("div", { "data-rows": rows.length }, steps(rows.map(({ key, kind, text, at, ok, ms, n }, i) => {
    const isWord = kind === "said", isBad = ok === 0 || ok === false, isNow = i === rows.length - 1 && s.state === "working" && !isWord && ok == null, { what, of } = isWord ? { what: "Its words" } : stepOf(text);
    return { key, at, name: t(what), tone: isBad ? "bad" : isWord ? "" : "soft", knot: isBad ? sign("bad") : isNow ? sign("doing") : isWord ? icon("messages") : h("span", { class: "point" }),
      told: isWord ? tells(text, { room: 150 }) : h("p", { class: "typed" }, of && h("code", null, of), h("small", null, listing([n > 1 && t("{n} times", { n: count(n) }), ms >= 1000 && span(ms)]))) };
  }), { most, isLive: true }));
}
/** What it was given to work with: its briefs, and how much of each kind of its kit; the library shows them whole. */
function given(s, briefs) {
  const { data } = use("kit of " + s.name, "kit", { agent: s.name }, { every: 60_000 }), shelf = cutTo({ zone: s.zone }, "library", { show: "kit", role: s.role });
  const parts = data ? [["Instructions", data.instructions], ["Skills", data.skills], ["Tools", [...data.servers, ...data.plugins, ...data.tools.allow.map((id) => ({ name: toolName(id) }))]]].filter(([, list]) => list.length) : [];
  return [...briefs.map((a) => [go("artifact/" + a.id, FILE.brief), a.title && gist(translated(a.title), { find, room: 60 })[0]]), ...parts.map(([name, list]) => [h("a", { href: shelf }, t(name)), listing(list.map((one) => one.name)), count(list.length)])]
    .map(([name, what, n], i) => h("li", { key: i }, h("span", { class: "actor" }, name), h("small", { class: "tail" }, what), h("small", null, n)));
}

const STATE = { working: "ai", waiting: "pale", blocked: "warn", lost: "bad" };
/** What went on in a session, on one clock: its tasks, what it wrote, how full its context was, whom it heard and told. */
function clockOf(s, to, contexts, own) {
  const { tasks = [], since: from, limit = 70 } = s, isTester = ["test", "review", "verify"].includes(s.role), last = s.spans?.at(-1), spent = { ...s.durations };
  if (!s.ended && last) spent[last.state] = (spent[last.state] ?? 0) + Math.max(0, to - last.end);
  const states = Map.groupBy(Object.entries(spent).filter(([state]) => state !== "closed"), ([state]) => STATE[state] ? state : "idle"), stages = stagesOf(tasks), sent = own.filter(m => m.from === s.name).length;
  const toneAt = at => stages.findLast(one => one.at <= at)?.tone ?? (isTester ? "test" : "ai"), whole = tasks.length > 1 ? tasks.filter(one => one.part !== "lead") : [];
  const marks = [
    ...own.map(m => ({ key: "message " + m.id, at: m.at, tone: m.from === s.name ? "sent" : "received", href: href("message/" + m.id), told: listing([m.from === s.name ? t("To {who}", { who: receivers(m) }) : t("From {who}", { who: nameOf(m.from) }), m.text ? (m.from === "hub" || m.type === "notice" ? cutAt(wordsOfHub(m.text), 90)[0] : gist(m.text, { find, room: 90 })[0]) : t("Held back")]) })),
    ...(s.files ?? []).filter(a => ["report", "verdict", "handover"].includes(a.kind)).map(a => ({ key: "file " + a.id, at: a.at, tone: "good", sign: sign("done"), href: href("artifact/" + a.id), told: listing([FILE[a.kind], paperTitle(a)]) })),
    ...(s.runs ?? []).filter(r => r.state !== "running").map(r => ({ key: "run " + r.id, at: r.end ?? r.at, tone: r.state === "passed" ? "good" : "bad", sign: sign(r.state === "passed" ? "passed" : "bad"), href: href("run/" + r.id), told: runText(r) }))
  ].filter(one => one.at >= from && one.at <= to);
  return h("div", { class: "timing", key: "timing" }, shares("Time spent", [...states].map(([state, list]) => ({ name: { working: "At work", waiting: "Waited for its model", blocked: "Waited for a person", lost: "Interrupted" }[state] ?? "At rest", ms: list.reduce((n, [, ms]) => n + ms, 0), tone: STATE[state] ?? "soft" })).sort((a, b) => b.ms - a.ms), stretch(from, to)),
    hours({ id: "session/" + s.name, from, to, isOver: Boolean(s.ended), rows: [
      { key: "tasks", name: "Tasks", kind: "bars", list: whole.length > 12 ? [] : whole.map(one => ({ key: one.id, at: one.at, end: one.end > one.at ? one.end : to, tone: one.state === "done" ? "good" : one.part === "test" ? "test" : "ai", name: titleOf(lookup(one.id) ?? one), href: href("task/" + one.id), told: listing([titleOf(lookup(one.id) ?? one), TASK[one.state]]) })) },
      { key: "wrote", name: "Output", value: amount((s.usage ?? []).reduce((n, u) => n + (u.output ?? 0), 0) || s.output), kind: "columns", format: amount, tip: t("Tokens it wrote in each stretch of time"), list: (s.usage ?? []).map(u => ({ at: u.at, end: u.hourly ? Math.min(to, u.at + 3_600_000) : undefined, n: u.output ?? 0, tone: toneAt(u.at) })) },
      { key: "context", name: "Context", value: contexts.length > 0 && Math.round(s.context ?? contexts.at(-1).context) + "%", kind: "curve", limit, format: n => Math.round(n) + "%", tip: t("How much it holds in mind; at {share} a fresh session takes over", { share: limit + "%" }), list: contexts.map(c => ({ at: c.at, n: c.context })) },
      { key: "mail", name: "Messages", value: own.length > 0 && count(own.length), kind: "marks", tip: listing([t("{n} sent", { n: count(sent) }), t("{n} received", { n: count(own.length - sent) })]), list: marks }
    ] }));
}
/** From when on it wrote, repaired or waited for a test: what its tasks say of it. */
function stagesOf(tasks) {
  const stages = [];
  for (const task of tasks) {
    let isSent = false;
    stages.push({ at: task.at, tone: task.part === "test" ? "test" : "ai" });
    for (const { kind, at } of task.moves ?? []) {
      const isBack = isSent && ["doing", "ready", "held"].includes(kind.slice(5));
      if (isBack) stages.push({ at, tone: "warn" });
      isSent = kind === "task.verify";
    }
  }
  return stages.sort((a, b) => a.at - b.at);
}

export function sessionPage(s) {
  const { tasks = [], files = [], helpers = [], last } = s, to = s.ended ?? present(), made = tasks.filter(one => one.part === "build"), tested = tasks.filter(one => one.part === "test"), led = tasks.filter(one => one.part === "lead"), spoken = talk(s), near = partners(s), allowed = allowedFor(s);
  const now = !s.ended && (plain(s.note, find) || inWords(s.step, t)), at = lookup(s.task) ?? tasks.find(one => one.id === s.task);
  const others = [["Took over from", s.before], ["Handed over to", s.after], ["Helped", s.parent]].filter(([, name]) => name);
  const measured = (s.usage ?? []).filter(u => !u.hourly && (u.window || s.window)).map(u => ({ at: u.at, context: 100 * ((u.input ?? 0) + (u.read ?? 0) + (u.write ?? 0)) / (u.window || s.window) }));
  const contexts = (s.contexts?.length > 1 ? s.contexts : [...measured, ...(s.contexts ?? [])]).filter(c => c.at >= s.since && c.at <= to);
  if (contexts.length && s.context != null && contexts.at(-1).context !== s.context) contexts.push({ at: to, context: s.context });
  contexts.sort((a, b) => a.at - b.at);
  const work = list => h("ul", { class: "work" }, some(list, piece, 6)), weight = list => list.slice(0, 6).reduce((n, one) => n + 2 + lines(one.note), 0), groups = led.length ? settled(led) : [];
  const own = (s.messages ?? []).filter(m => !m.contextOnly && m.at >= s.since && m.at <= to).sort((a, b) => a.at - b.at), working = (s.durations?.working ?? 0) + (!s.ended && s.spans?.at(-1)?.state === "working" ? Math.max(0, to - s.spans.at(-1).end) : 0);
  const briefs = files.filter(a => a.kind === "brief"), papers = files.filter(a => a.kind !== "brief").sort((a, b) => b.at - a.at), kit = given(s, briefs), beside = 1.5 * (others.length + near.length + kit.length + Math.min(6, papers.length) + Math.min(7, helpers.length)), posts = postsOf(s).slice(1), hasCurve = contexts.length > 2;
  const room = Math.max(3, Math.min(6, Math.round((beside - 2 * groups.length - weight(made) - weight(tested)) / 4)));
  const errand = s.title && gist(translated(s.title), { find, room: 220 })[0], words = now || (last?.text && !isHollow(plain(last.text)) && tells(last.text, { room: 260 }));
  return {
    facts: [sign(s.state), listing([SESSION[s.state], ROLE[s.role], s.zone && zoneName(s.zone), ...posts.map(one => t("also {role}, {zone}", { role: ROLE[one.role] ?? one.role, zone: zoneName(one.zone) }))])], title: s.name, tools: sessionDeeds(s),
    body: [
      words && h("p", { class: "standing", key: "now" }, h("span", null, words), now ? h("small", { class: "soft" }, ago(s.moved ?? to, present())) : null),
      at ? h("p", { class: "errand", key: "errand" }, sign(at.state), go("task/" + at.id, titleOf(at))) : errand && !tasks.some(one => titleOf(one) === errand) && h("p", { class: "errand", key: "errand" }, errand),
      sums([MODELS[s.model] && ["Model", [family(s.model), MODELS[s.model].name, s.effort && h("small", null, effortName(s.effort))]], working > 0 && ["At work", span(working), listing([t("Working time out of total time"), stretch(s.since, to)]), "clock"], ...spent(s), s.turns > 0 && ["Answers", count(s.turns), t("How often its model answered, the calls of tools among them"), "rounds"], !hasCurve && s.context > 0 && ["Context", Math.round(s.context) + "%", t("How much it holds in mind; at {share} a fresh session takes over", { share: (s.limit ?? 70) + "%" }), "context"]]),
      clockOf(s, to, contexts, own),
      columns("session/" + s.name, [
        [s.ended ? "What it did last" : "Lately", (most) => lately(s, most), 13, undefined, 0, "steps"],
        ["What it built", made.length > 0 && work(made), weight(made), count(made.length), 0, "tasks"], ["What it tested", tested.length > 0 && work(tested), weight(tested), count(tested.length), 0, "tests"],
        ["What it settled", groups.length > 0 && groups, 1.5 * groups.length, count(led.length), 0, "graph"],
        ["Decided and asked", spoken.length > 0 && h("ul", { class: "talk" }, some(spoken, one => one, room)), 4.5 * Math.min(room, spoken.length), count(spoken.length), 0, "messages"],
        ["Spoke with", near.length > 0 && h("ul", { class: "crew" }, near.map(([name, n]) => h("li", { key: name }, h("span", { class: "actor" }, actor(name)), h("small", null, ROLE[whoIs(name)?.role]), h("span", { class: "exchange" }, h("i", { style: `width:${100 * n / near[0][1]}%` }), h("small", null, count(n)))))), 1.5 * near.length, undefined, 1, "people"],
        ["What it was given", kit.length > 0 && h("ul", { class: "crew kit-of" }, kit), 1.5 * kit.length, undefined, 1, "list"],
        ["Runs without asking", allowed.length > 0 && h("ul", { class: "crew allowed" }, allowed), 1.5 * allowed.length, count(allowed.length), 1, "lock"],
        ["Handover", others.length > 0 && h("ul", { class: "crew" }, others.map(([name, who]) => h("li", { key: name }, h("span", { class: "actor" }, actor(who)), h("small", null, t(name))))), 1.5 * others.length, undefined, 1, "after"],
        ["Files", papers.length > 0 && some(papers, paper, 6), 1.5 * Math.min(6, papers.length), count(papers.length), 1, "read"],
        ["Helpers", helpers.length > 0 && h("ul", { class: "crew" }, some(helpers, one => h("li", { key: one.name }, h("span", { class: "actor" }, actor(one.name)), h("small", null, one.title && gist(translated(one.title), { room: 60 })[0]), h("small", null, one.ended ? span(one.ended - one.since) : SESSION[one.state])))), 1.5 * Math.min(7, helpers.length), count(helpers.length), 1, "people"]
      ])
    ]
  };
}
