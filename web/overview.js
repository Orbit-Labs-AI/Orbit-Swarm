import "./log-words.js";
import { h } from "./dom.js";
import { guarded } from "./guarded.js";
import { icon, sign } from "./icons.js";
import { asOf, empty, eventRow, group, hrefOf, sessionRow, taskName, titled, zoneName } from "./parts.js";
import { amounts, inTree, sum, zoneChoice } from "./parted.js";
import { scroller } from "./pane.js";
import { choose, cutTo } from "./route.js";
import { learn, moves, t, translated } from "./say.js";
import { progress } from "./names.js";
import { headingOf } from "./answer.js";
import { awaySummary } from "./away.js";
import { mayOrder, openCompose } from "./compose.js";
import { callLine } from "./device.js";
import { openNotices } from "./mine.js";
import { saidRow } from "./said.js";
import { starSign } from "./signs.js";
import { go, hereZone, isLive, isWhole, shownAt, theFeed, theStage, theView, wayOut } from "./stage.js";
import { isPast, isUnder, isWork, present, slice, state, taskAt, use } from "./store.js";
import { noAgent, stopped, waitsOf } from "./waiting.js";
import { OVER } from "./work.js";
import { ago, amount, clock, count, day, days, listing, money, nearly, percent, machineName, some, span, TASK } from "./words.js";

learn({
  "Nothing waits for you": "没有等你处理的事项", "{n} tokens": "{n} Token", "Nothing is open": "暂无未完成任务", "The swarm is ready for the next request.": "Swarm已就绪，可随时提交新需求。", "{name}, the last chapter: {tasks} done": "上一阶段{name}，完成{tasks}", "# open request": "{n}个未完成需求", "{sessions} at work": "{sessions}工作中", "Still open": "未完成", "Everything here is done.": "当前范围任务已全部完成。",
  "began {n}": "开始{n}", "to the test {n}": "送测{n}", "sessions opened {n}": "开启{n}", "closed {n}": "结束{n}", "since {clock}": "{clock}起",
  "For you": "待你处理", "{tasks} wait": "{tasks}在等", Activity: "动态", "At {clock}": "{clock}动态", Log: "日志", All: "全部", Messages: "消息", "Nothing yet.": "暂无内容。", Zones: "分区", Zone: "分区", Progress: "进度", Sessions: "会话", Tests: "测试", Done: "已完成", Ready: "可开始", "In progress": "进行中", "In test": "测试中",
  "{n} of {all}": "{n} / {all}", "No zone is open. The first task book opens the zones it names.": "当前无开放分区，导入首份任务书后将自动创建。", "{n} cores": "{n}核", Memory: "内存", Disk: "磁盘", "load {n}": "负载{n}", "{free} of {all} GB free": "可用{free}/{all} GB", free: "可用",
  "last hour": "最近一小时", "in all": "总计", sent: "已发送", "Arrive after": "送达用时", "Read after": "阅读用时", none: "无", "95% within {span}": "95%在{span}内", "no message yet": "暂无消息", "read after {span}": "{span}后已读", "never answered": "未获答复", "Open questions": "待回答", Allowances: "额度", "only you see them": "仅你可见", "{window}, new {when}": "{window}，{when}重置", "No provider has said anything yet.": "暂无模型服务额度信息。", "{sessions} open": "{sessions}未结束", "Nobody is here.": "暂无会话。",
  "{done} of {all} tasks done": "已完成{done}/{all}个任务", "and {n} more": "另有{n}项", Tokens: "Token", Processor: "处理器", Talk: "通信",
});
/** How much an event is worth telling: what broke or came back before what was finished; what only copies a message or counts steps isn't told. */
const TOLD = { "task.done": 6, "task.held": 6, "task.verify": 4, "repo.landed": 6, "board.cut": 9, "period.cut": 9, "limit.empty": 5, "limit.back": 3, "notice.raised": 8, "notice.settled": 7, "notice.opened": 8, "notice.answered": 7, "trouble.open": 7, "trouble.opened": 7, "trouble.human": 9, "trouble.helped": 4, "trouble.solved": 6, "run.failed": 5 };
const rateNews = (e) => (e.kind === "task.doing" && / came back/.test(e.text ?? "") ? 7 : e.kind.startsWith("task.") && !titled(taskAt(e.ref?.slice(5))) ? 0 : TOLD[e.kind] ?? 0);

/** What a message weighs by its type, where more goes by than anybody can read. */
const SAID = { decision: 8, question: 7, approval: 7, vote: 7, result: 5, answer: 5, announcement: 5, note: 3, notice: 1 };
const weigh = (row) => (row.id === undefined ? TOLD[row.kind] ?? 0 : SAID[row.kind] ?? 4);

/** The figures of the picture, each behind the sign that its tasks have there. */
const COUNTED = [["done"], ["doing"], ["verify", "landing"], ["ready"], ["waiting"], ["held"]];
const tally = (states, film, working) => h("p", { class: "tally" }, COUNTED.map((names) => { const n = names.reduce((sum, name) => sum + states[film.taskStates.indexOf(name)], 0); return n ? h("span", { key: names[0] }, starSign(names[0]), h("b", null, count(n)), TASK[names[0]]) : null; }), working ? h("span", { key: "working" }, t("{sessions} at work", { sessions: some(working, "session") })) : null);
/** What this board is about, where somebody has said so: its title and, over the whole of it, the one line on what is being made. */
export const purpose = ({ boardTitle, boardDescription }, isAll) => (boardTitle || (isAll && boardDescription) ? h("p", { class: "purpose", key: "purpose" }, boardTitle ? h("b", null, translated(boardTitle)) : null, isAll && boardDescription ? h("span", null, translated(boardDescription)) : null) : null);
/** Whether nobody is there who could work, because no agent program is signed in. Only the owner can change that. */
function isAlone() {
  if (!state.owner || isPast() || state.sessions.values().some((s) => !s.ended)) return false;
  const { data } = use("harnesses", "harnesses", {}, { every: 15_000 });
  return Boolean(data) && data.every(({ why, state: how }) => how === "gone" || ["not signed in", "not installed"].includes(why));
}
/** Why nothing goes on although something was asked for, or can't as soon as something is, with the press that helps. */
function halt(wishes) {
  const { says, help } = wishes.map((one) => waitsOf(one)).find(Boolean) ?? (isAlone() ? noAgent() : {});
  return says && h("p", { key: "halt" }, stopped(says), " ", help);
}
/** A board without a zone has no sky to show. A phone, which has no room for an empty one, shows in its place what one does next (stage.css). */
const next = () => mayOrder() && h("div", { class: "next", key: "next" }, h("p", null, t("Say what you need; the swarm plans it, does it and shows you the result")), h("button", { type: "button", class: "button strong", onclick: () => openCompose({ type: "order" }) }, icon("plus"), h("span", null, t("New request"))));
/** How things stand at the time that is shown, in the swarm or in the zone that one looks at from near. */
function head() {
  const { film, moment } = theView(), id = hereZone();
  if (!moment) return h("h1", null, id ? zoneName(id) : "Swarm");
  const zone = id && moment.zones.find((z) => z.id === id)?.whole, states = zone ? zone.states : id ? [] : moment.sum, { done, all } = progress(states, film), working = zone ? zone.sessions.filter((s) => s.state === "working").length : moment.working, period = isPast() && state.periods.find((one) => one.end === state.range.to), isNow = isLive() && !isPast();
  const isBare = !all && !id && isNow, wishes = isBare ? state.tasks.values().filter((one) => one.type === "request" && !OVER.includes(one.state)).toArray() : [], why = isNow && !working && !id ? halt(wishes) : null;
  const title = id ? zoneName(id) : period ? period.name : wishes.length ? some(wishes.length, "open request") : !all || (isNow && done === all) ? t("Nothing is open") : isNow ? some(all - done, "open task") : t("{done} of {all} tasks done", { done: count(done), all: count(all) });
  const last = isBare && !wishes.length ? state.periods.toSorted((a, b) => b.end - a.end)[0] : undefined; // all that was done lies in a chapter: the way there is what one looks for
  const more = last ? h("a", { class: "ref", href: cutTo({ period: last.name }, "overview"), onclick: (event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); choose({ period: last.name }); } }, t("{name}, the last chapter: {tasks} done", { name: last.name, tasks: some(last.tasks ?? 0, "task") })) : isBare ? !wishes.length && !why && t("The swarm is ready for the next request.") : period && !id && isLive() ? listing([days(period.start, period.end), some(period.sessions, "session"), some(period.messages, "message"), t("{n} tokens", { n: amount(period.tokens) })]) : "";
  const picker = zoneChoice(amounts("tasks").filter(isWork), id, (zone) => go("zone/" + zone));
  return [purpose(state, isWhole() && !period), h("h1", null, title), picker, all || working ? tally(states, film, working) : null, more ? h("p", null, more) : null, why, wayOut()];
}

/** Fit integral rows, reserving one activity when that doesn't displace the first message. */
export function rowRoom(room, messages, activity) {
  const fit = (rows, n) => rows.findLast(end => end <= n) ?? 0;
  const said = fit(messages, Math.max(messages[0] ?? 0, room - (activity[0] ?? 0))) || 0;
  return said <= room ? [said, fit(activity, room - said)] : [0, fit(activity, room)];
}

function fit(node) {
  const lists = [...node.querySelectorAll(".rows")];
  if (!lists.length || (!node.clientHeight && getComputedStyle(node).display !== "contents")) return;
  const key = [node.clientHeight, node.clientWidth, document.fonts?.status, node.textContent].join();
  if (key === node.fitted) return;
  node.fitted = key;
  const fixed = getComputedStyle(node).overflowY === "hidden", rows = lists.map(list => [...list.children].filter(row => !row.isLeaving));
  const ends = rows.map(lines => lines.map(row => row.offsetTop + row.offsetHeight - lines[0].offsetTop));
  const messages = lists.findIndex(list => list.parentElement.classList.contains("said-lately"));
  const activity = lists.findIndex(list => list.parentElement.classList.contains("lately"));
  const last = node.lastElementChild;
  const other = last.offsetTop + last.offsetHeight - node.firstElementChild.offsetTop - lists.reduce((n, list) => n + list.clientHeight, 0);
  const [said, news] = rowRoom(node.clientHeight - other, ends[messages] ?? [], ends[activity] ?? []);
  lists.forEach((list, i) => {
    const height = !fixed ? Infinity : i === messages ? said : i === activity ? news : list.clientHeight;
    list.style.height = height < Infinity ? height + "px" : "";
    rows[i].forEach((row, k) => row.classList.toggle("beyond", ends[i][k] > height));
  });
}
const rows = (list) => h("div", { class: "rows", key: "rows", flows: true }, list);

/** What waits for the reader: how much, and the two most pressing of them. Whoever comes back after hours reads first what happened meanwhile, and is asked nothing before he has put that away. */
export function needs() {
  if (!state.who?.person || isPast()) return null;
  const list = openNotices(), all = `${location.search}#/notices`, back = awaySummary();
  if (!list.length) return h("section", { class: "needs", key: "needs" }, back, h("p", { class: "soft" }, t("Nothing waits for you")));
  const facts = (one) => listing([one.blocks?.now ? t("{tasks} wait", { tasks: some(one.blocks.now, "task") }) : "", ago(one.at, present())]);
  return h("section", { class: "needs", key: "needs" }, back, group("For you", count(list.length), h("a", { class: "more", href: all }, t("All"))),
    h("ul", null, list.slice(0, 2).map((one) => h("li", { key: one.id }, h("a", { href: all + "?item=" + one.id }, headingOf(one)), h("small", null, facts(one))))), !back && callLine(list.some((one) => one.blocks?.now)));
}
const FIRST = ["held", "doing", "verify", "landing", "ready", "waiting"], MOST = 40;
/** The open tasks of the zone that one looks at from near: those first that stand still or are being worked on. */
function open() {
  const { film, scene } = theView(), here = hereZone(), nameOf = (body) => film.taskStates[body.state], at = shownAt();
  const list = scene ? film.zones.flatMap((id, i) => { const field = isUnder(id, here) && scene.fields[i]; return field ? field.order.slice(field.ends[0]) : []; }).sort((a, b) => FIRST.indexOf(nameOf(a)) - FIRST.indexOf(nameOf(b)) || a.since - b.since) : [], since = (body) => at - film.from - 1000 * body.since;
  return [group("Still open", list.length ? count(list.length) : null, h("a", { class: "more", href: `${location.search}#/tasks` }, t("All"))),
    list.length ? rows(list.slice(0, MOST).map((body) => h("a", { key: body.task.id, class: "row under-way", href: hrefOf("task/" + body.task.id) }, sign(nameOf(body)), h("span", { class: "title" }, taskName(body.task.id)), h("small", null, body.since >= 0 && since(body) > 60_000 ? span(since(body)) : "")))) : empty("Everything here is done.")];
}

/** What had just happened and been said at the time that is shown. */
function beside() {
  const at = shownAt(), zone = hereZone(), isNow = zone === state.zone && isLive() && !isPast(), feed = theFeed(), near = { now: at, tell: nearly };
  const news = isNow ? state.events.filter((e) => rateNews(e) > 0) : feed.news, said = isNow ? state.messages : feed.said;
  const list = (all, most, row) => (!all ? empty("Loading.") : all.length ? rows(all.slice(0, most).map((one) => row(one, near))) : empty("Nothing yet."));
  return [isWhole() ? needs() : null, isNow && !state.zones.size ? next() : null,
    h("section", { key: "said", class: "said-lately" }, group("Messages", null, h("a", { class: "more", href: `${location.search}#/messages` }, t("All"))), list(said, 16, saidRow)),
    h("section", { key: "lately", class: "lately" }, group(isLive() && !isPast() ? "Activity" : t("At {clock}", { clock: clock(at) }), null, h("a", { class: "more", href: `${location.search}#/operations` }, t("Log"))), list(news, 12, eventRow))];
}

const bar = (parts) => { const all = parts.reduce((n, [m]) => n + m, 0) || 1; return h("span", { class: "parts" }, parts.map(([n, kind]) => (n ? h("i", { class: kind, style: `width: ${(100 * n) / all}%` }) : null))); };
/** To a zone in the picture, which stands above the table that leads there. */
function goUp(zone) {
  go("zone/" + zone);
  scroller().scrollTo({ top: 0, behavior: moves() ? "smooth" : "instant" });
}
/** How far each zone is with all that lies in it, at the time that is shown. */
function modules() {
  const { film, moment } = theView(), isHere = state.range?.name === slice().period; // on the way into another chapter the address is ahead of what the page knows
  const answer = isHere ? use("zones-used", "figures", { names: state.owner ? "tokens,cost" : "tokens", by: "zone", ...slice(), since: state.range?.from, step: "day" }, { every: 20_000 }).data : undefined;
  if (!moment) return null;
  const [tokens, cost] = ["tokens", "cost"].map((name) => answer?.figures.find((one) => one.name === name)?.lines ?? []), used = (lines, id) => { const own = lines.filter(({ key }) => isUnder(key, id)); return own.length ? own.reduce((n, { value }) => n + Number(value), 0) : undefined; };
  const here = new Map(moment.zones.filter((z) => state.zones.has(z.id)).map((z) => [z.id, z.whole])), rows = inTree([...here.keys()], (id) => here.get(id).states.reduce((a, b) => a + b, 0));
  return h("section", { key: "modules" }, group("Zones", some(rows.length, "zone")), rows.length ? h("div", { class: "scroll" }, h("table", { class: "figures zones" },
    h("thead", null, h("tr", null, ["Zone", "Progress", "Waiting", "Ready", "In progress", "In test", "Done", "Sessions", "Tests", "Tokens", ...(state.owner ? ["API value"] : [])].map((name) => h("th", null, t(name))))),
    h("tbody", null, rows.map(({ id, deep }) => {
      const { states, sessions } = here.get(id), of = (name) => states[film.taskStates.indexOf(name)], { done, busy, all } = progress(states, film), runs = (state.tests ?? []).filter((one) => isUnder(one.zone, id)), [failed, passed] = ["failed", "passed"].map((how) => sum(runs.filter((r) => r.state === how))), working = sessions.filter((s) => s.state === "working").length;
      const cell = (n, kind) => h("td", { class: n ? kind : "none" }, n ? count(n) : "0");
      return h("tr", { key: id }, h("th", { scope: "row", style: "--deep: " + deep }, h("button", { type: "button", onclick: () => goUp(id) }, zoneName(id)), asOf(id)),
        h("td", { class: "wide" }, bar([[done, "good"], [busy, "ai"], [all - done - busy, "rest"]]), h("small", null, all ? percent(done / all) : "")),
        cell(of("waiting") + of("held")), cell(of("ready")), cell(of("doing"), "ai"), cell(of("verify") + of("landing"), "ai"), cell(done, "good"),
        h("td", null, working ? t("{n} of {all}", { n: working, all: sessions.length }) : count(sessions.length)), h("td", { class: failed ? "" : "none" }, passed + failed ? t("{n} of {all}", { n: passed, all: passed + failed }) : "0"), h("td", null, amount(used(tokens, id))), state.owner ? h("td", null, money(used(cost, id))) : null);
    })))) : empty("No zone is open. The first task book opens the zones it names."));
}

function meter(name, value, share, note, isHigh) { return h("div", { class: "meter" }, h("span", null, t(name)), h("b", null, value), h("i", { class: isHigh ? "high" : null, style: `--share: ${Math.min(100, Math.max(0, 100 * share))}%` }), h("small", null, note)); }
function machine(m) {
  const cpu = (m.cpu ?? 0) / 100, memory = 1 - m.free / m.memory;
  return h("section", { key: m.id }, group(machineName(m.id), t("{n} cores", { n: m.cores })), h("div", { class: "meters" }, meter("Processor", percent(cpu), cpu, t("load {n}", { n: m.load?.toFixed(1) }), cpu > 0.85), meter("Memory", percent(memory), memory, t("{free} of {all} GB free", { free: Math.round(m.free), all: Math.round(m.memory) }), memory > 0.82), meter("Disk", `${Math.round(m.disk)} GB`, 0, t("free"), m.disk < 30)));
}
function talk() {
  const { sent, handed, read, open } = state.talk ?? {}, isTimed = Boolean(handed?.half), lag = isTimed ? handed : read, questions = isPast() ? state.counts.questions : open;
  return h("section", { key: "talk" }, group("Talk", isPast() ? null : "last hour"), h("div", { class: "meters" }, meter("Messages", count(sent), 0, t(isPast() ? "in all" : "sent")),
    meter(isTimed ? "Arrive after" : "Read after", span(lag?.half) || t("none"), 0, lag?.most ? t("95% within {span}", { span: span(lag.most) }) : t("no message yet")), meter("Open questions", count(questions), 0, isTimed && read?.half ? t("read after {span}", { span: span(read.half) }) : isPast() ? t("never answered") : "", !isPast() && open > 0)));
}
function accounts() {
  if (!state.accounts) return null;
  const used = state.accounts.filter((a) => a.windows.length && !a.off);
  return h("section", { key: "accounts", class: "accounts" }, group("Allowances", "only you see them"), used.length ? h("div", { class: "meters" }, used.flatMap((a) => { const w = a.windows.reduce((x, y) => (y.used > x.used ? y : x)); return meter(a.account, percent(w.used), w.used, w.resets ? t("{window}, new {when}", { window: w.window, when: `${day(w.resets)} ${clock(w.resets)}` }) : w.window, w.used > 0.9); })) : empty("No provider has said anything yet."));
}

/** The state of the whole swarm: its picture over time, how far each zone is, who is at work, and what the machines still carry. */
export function overview() {
  const zone = hereZone(), atWork = state.sessions.values().filter((s) => !s.ended && isUnder(s.zone, zone)).toArray().sort((a, b) => (a.role !== "lead") - (b.role !== "lead") || (a.state !== "working") - (b.state !== "working") || b.moved - a.moved);
  return [guarded("sky", () => theStage({ head, beside: () => guarded("beside", beside), open, fit, rateNews, weigh })), guarded("zones", modules),
    isPast() ? null : h("section", { key: "crew" }, group("Sessions", t("{sessions} open", { sessions: some(atWork.length, "session") }), h("a", { class: "more", href: `${location.search}#/team` }, t("All"))), atWork.length ? atWork.slice(0, 12).map(sessionRow) : empty("Nobody is here.")),
    h("div", { class: "grid quarters", key: "facts" }, isPast() ? null : [...state.machines.values()].map((m) => guarded("machine " + m.id, () => machine(m))), guarded("talk", talk), guarded("accounts", accounts))];
}
