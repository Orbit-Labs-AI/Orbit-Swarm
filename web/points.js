import { may, mayAct } from "./act.js";
import { DEEDS, does, WHY } from "./deeds.js";
import { h } from "./dom.js";
import { sign } from "./icons.js";
import { isMine, openNotices } from "./mine.js";
import { moreLine } from "./more.js";
import { blank, endless, hrefOf, worker } from "./parts.js";
import { isSame } from "./plain.js";
import { learn, t, translated } from "./say.js";
import { changed, isPast, present, state, taskAt, use } from "./store.js";
import { go, nameOf, titleOf } from "./tell.js";
import { waitsOf } from "./waiting.js";
import { BUSY, isOpen as isWorkOpen, OVER } from "./work.js";
import { ago, count, listing, span, TASK, when } from "./words.js";

learn({
  "Your words": "你的原话", Now: "现在", Tasks: "任务", "No.": "条", accepted: "已验收", done: "已完成", "being worked on": "正在进行", "in the plan": "已进入计划", "not planned yet": "等待规划", "{state} for {span}": "{state} {span}",
  "Everything is done, after {span}": "全部完成，用时 {span}", Accept: "通过", Accepting: "正在验收", "Accepted “{name}”": "已验收“{name}”", "Look at each point": "逐条查看", "waits for your acceptance": "等你验收", "Your acceptance takes effect in a moment.": "验收即将生效。", "Every point is done. You can accept them as soon as this has ended, too:": "每一条都已完成，下面的工作收尾后即可验收：", "your words changed, the plan follows": "内容已改，正在调整计划", "asked back": "问回", "waits for your answer": "等你答复",
  "for later": "以后再做", "is there already": "已经具备", "not wanted any more": "不再需要", "same as {n}": "与第 {n} 条相同", "holds for all of it": "适用于全部条目", "can't be done": "无法实现", "understood as: {words}": "理解为：{words}", "instead: {words}": "改为：{words}", "before: {words}": "原先：{words}",
  "Change it": "修改", Changing: "正在修改", "Changed “{name}”": "已修改“{name}”", "Strike it": "撤下", Striking: "正在撤下", "Struck “{name}”": "已撤下“{name}”", "Send it back": "退回", "Sending it back": "正在退回", "Sent “{name}” back": "已退回“{name}”", "The new words": "新的内容", "What is missing": "缺少什么",
  "Tasks that serve only this point are dropped; what has landed stays.": "只为这一条服务的任务会取消，已合入的内容保留。", "Whoever works on it hears of it before the next step.": "正在处理的 Agent 会在下一步之前收到。", "It is open again with your words, and a fix is made for it at once.": "这一条会带着你的说明重新打开，并立即安排修复。",
  "Add a point, or say what changes: “not number 5 for now”": "补充一条，或写明要改哪一条，例如“第 5 条先不做”", "Hand it in": "提交需求", "{done} of {all} points": "{done} / {all} 条", "Nothing asked for yet": "还没有提出需求", "Press N and say what the swarm should do. Each point of it gets its own line here.": "按 N 描述需要 Swarm 完成的事，每一条都会在这里显示进展。",
  "read {when}": "{when} 已读", "Not read yet": "未读", "not read yet": "未读", "delivered, not read yet": "已送达，未读", "{name} has taken it": "{name} 已接手", "nobody has taken it yet": "尚无人接手",
  "# point": "{n} 条", "# points": "{n} 条", Finished: "已完成", "{n} parts": "{n} 个部分", "All of it": "整条需求"
});
const WORDS = (label, zh) => ({ name: "words", kind: "text", max: 2000, must: true, zh, about: label });
DEEDS["point.set"] = { sign: "act", name: "Change it", doing: "Changing", done: "Changed “{name}”", sure: "Whoever works on it hears of it before the next step.", needs: [WORDS("The new words", "新的内容")] };
DEEDS["point.drop"] = { sign: "close", name: "Strike it", doing: "Striking", done: "Struck “{name}”", sure: "Tasks that serve only this point are dropped; what has landed stays.", needs: [{ ...WHY, about: undefined }] };
DEEDS["point.reopen"] = { sign: "withdraw", name: "Send it back", doing: "Sending it back", done: "Sent “{name}” back", sure: "It is open again with your words, and a fix is made for it at once.", needs: [WORDS("What is missing", "缺少什么")] };

DEEDS["request.accept"] = { verb: "settle", sign: "tick", name: "Accept", doing: "Accepting", done: "Accepted “{name}”" };

/** How a point stands: the sign of a task in the same state, and words that say what comes next. */
const STATES = {
  accepted: ["done", "accepted"], done: ["done", "done"], doing: ["doing", "being worked on"], planned: ["ready", "in the plan"], new: ["waiting", "not planned yet"], changed: ["waiting", "your words changed, the plan follows"], asked: ["held", "waits for your answer"],
  later: ["waiting", "for later"], already: ["done", "is there already"], no: ["dropped", "not wanted any more"], same: ["waiting", "same as {n}"], note: ["waiting", "holds for all of it"], impossible: ["held", "can't be done"]
};
const isOver = (one) => ["accepted", "done", "already"].includes(one.state), counts = (one) => !["no", "note", "same"].includes(one.state);
export const pointsOf = (task) => use("points of " + task.id, "points", { id: "T" + task.n }, { every: 4000 }).data;
const share = (done, all, isDone) => h("i", { class: "share-of" + (isDone ? " over" : ""), style: "--share: " + (all ? (100 * done) / all : isDone ? 100 : 0) + "%" });

const AHEAD = ["landing", "verify", "doing", "ready", "waiting", "held"];
const since = (says, at) => (at && present() - at > 60_000 ? t("{state} for {span}", { state: says, span: span(present() - at) }) : says);
const unfinished = (tasks) => tasks.filter((one) => one && !OVER.includes(one.state)).sort((a, b) => AHEAD.indexOf(a.state) - AHEAD.indexOf(b.state) || (a.changed ?? 0) - (b.changed ?? 0));
/** What is still waited for among TASKS: the one that is furthest, how it stands and since when, and what keeps it where nobody works on it. */
function awaited(tasks) {
  const [one, ...others] = unfinished(tasks);
  return one && [sign(one.state), h("span", null, since(TASK[one.state], one.changed)), h("small", null, (!BUSY.includes(one.state) && waitsOf(one)?.says) || go("task/" + one.id, titleOf(one)), others.length > 0 && " " + t("and {n} more", { n: count(others.length) }))];
}
/** The hub asks for his acceptance as soon as every point is done: the button for that stands below them. Until then it says what has to end first. */
function ending(task, list) {
  const all = list.filter(counts), isSettled = (one) => isOver(one) || ["later", "impossible"].includes(one.state), asks = (state.notices ?? []).find((one) => one.type === "finished" && one.state === "open" && one.data?.request === task.id && isMine(one));
  if (isPast() || !all.length || OVER.includes(task.state)) return null;
  if (asks) return h("div", { class: "to-accept", key: "accept", role: "status" }, asks.queued ? t("Your acceptance takes effect in a moment.") : [h("b", null, t("Everything is done, after {span}", { span: span(asks.at - task.created) })),
    does("request.accept", { id: "N" + asks.id, answer: "accept", rev: asks.rev }, { ref: "notice/" + asks.id, name: titleOf(task), word: true, strong: true }), h("a", { class: "button", href: location.search + "#/notices?item=" + asks.id }, t("Look at each point"))]);
  const rest = all.every(isSettled) && state.tasks.values().filter((one) => { for (let at = one; at; at = state.tasks.get(at.parent)) if (at.parent === task.id) return isWorkOpen(one); return false; }).toArray();
  return rest?.length > 0 && h("div", { class: "to-accept", key: "accept", role: "status" }, h("p", null, t("Every point is done. You can accept them as soon as this has ended, too:")), h("p", { class: "stands-as" }, awaited(rest)));
}

let opened;
/** What stands behind one point: how it was understood, what there is now, its tasks, and what he can still do to it. */
function behind(one, task) {
  const on = { zone: task.zone, ref: "point/" + task.id + "/" + one.n, name: one.words.slice(0, 40), word: true }, base = { request: "T" + task.n, n: one.n, base: one.v }, live = !isPast() && !["done", "dropped"].includes(task.state) && mayAct();
  return h("div", { class: "point-open", key: "open " + one.n }, one.was?.length > 0 && h("p", { class: "soft" }, t("before: {words}", { words: one.was.at(-1).words })), one.reading && h("p", { class: "soft" }, t("understood as: {words}", { words: translated(one.reading) })), one.why && one.mark && h("p", { class: "soft" }, translated(one.why)), one.other && h("p", null, t("instead: {words}", { words: translated(one.other) })), one.result && h("p", null, translated(one.result)),
    one.tasks?.length > 0 && h("ul", { class: "crew" }, one.tasks.map((id) => { const own = taskAt(id); return h("li", { key: id }, h("span", { class: "actor" }, sign(own?.state ?? "waiting"), go("task/" + (own?.id ?? id), titleOf(own))), h("small", null, TASK[own?.state])); })),
    live && h("div", { class: "point-deeds" }, does("point.set", base, on), isOver(one) ? does("point.reopen", base, on) : one.state !== "no" && does("point.drop", base, on)));
}
function row(one, task, isOnly) {
  const [state_, says] = STATES[one.state] ?? STATES.new, isOpen = opened === task.id + "/" + one.n, asks = one.state === "asked" && one.ask, waits = ["doing", "planned"].includes(one.state) && !isPast() && awaited((one.tasks ?? []).map(taskAt));
  return [h("tr", { key: one.n, class: (isOpen ? "open " : "") + (counts(one) ? "" : "aside"), onclick: (event) => { if (event.target.closest("a, button")) return; opened = isOpen ? undefined : task.id + "/" + one.n; changed(); } },
    h("th", { scope: "row" }, one.n), h("td", { style: "--deep: " + (String(one.n).split(".").length - 1) }, h("button", { type: "button", class: "word", "aria-expanded": String(isOpen), onclick: () => { opened = isOpen ? undefined : task.id + "/" + one.n; changed(); } }, isOnly && isSame(one.words, titleOf(task)) ? t("All of it") : one.words)),
    h("td", { class: "stands-as" + (one.state === "asked" || one.state === "impossible" ? " asks" : "") }, waits || [sign(state_), asks ? h("a", { href: `${location.search}#/notices?item=${asks}` }, t("waits for your answer")) : h("span", null, ["new", "changed"].includes(one.state) && !isPast() ? since(t(says), one.at) : t(says, { n: one.same }))]),
    h("td", { class: "num" }, one.all ? count(one.done) + " / " + count(one.all) : "")), isOpen && h("tr", { key: "behind " + one.n, class: "behind" }, h("td"), h("td", { colspan: 3 }, behind(one, task)))];
}

/** One more word to a request that is under way: a new point, or what changes. The planner reads it and says which tasks stop for it. */
const more = (task) => !isPast() && may("order", task.zone) && !["done", "dropped"].includes(task.state) && moreLine({ place: "request/" + task.id, ref: "task/" + task.id, name: titleOf(task), hint: "Add a point, or say what changes: “not number 5 for now”", label: "Hand it in", verb: "order", args: (text) => ({ text, request: "T" + task.n }) });
/** A request as he gave it: each point in his own words with what has become of it, and at their end the line to add one or to change his mind. What he said beside its points stands above them. */
export function requestPoints(task) {
  const list = pointsOf(task) ?? [], { words, points = [] } = task.spec ?? {}, table = list.length > 0 && h("table", { class: "request-points" }, h("thead", null, h("tr", null, ["No.", "Your words", "Now", "Tasks"].map((name) => h("th", { key: name, scope: "col" }, t(name))))), h("tbody", null, list.map((one) => row(one, task, list.length === 1))));
  const own = table || points.length > 0 && h("ol", { class: "points" }, points.map((one) => h("li", { key: one.n, value: one.n }, translated(one.text))));
  return h("div", { class: "request", key: "points" }, !own && words && !isSame(words, titleOf(task)) && h("p", { class: "prose-lead" }, words), own, ending(task, list), more(task));
}

/** How far a request has come to whoever is to do it: who has taken it, and whether it has been read. */
export const receivedBy = (task) => [task.owner ? t("{name} has taken it", { name: nameOf(task.owner) }) : t("nobody has taken it yet"), t(task.read ? "read {when}" : task.handed ? "delivered, not read yet" : "not read yet", { when: when(task.read, present()) })];

/** Everything he asked for: its number, who has taken it, how many of its points are done, and how far its tasks are. */
export function requestList(open) {
  const line = (task) => {
    const list = pointsOf(task) ?? [], all = list.filter(counts), done = all.filter(isOver).length, tasks = list.reduce((n, one) => n + (one.all ?? 0), 0), ready = list.reduce((n, one) => n + (one.done ?? 0), 0), asks = list.some((one) => one.state === "asked"), isFinished = openNotices().some((one) => one.type === "finished" && one.data?.request === task.id);
    return h("a", { key: task.id, class: "row request-row", href: hrefOf("task/" + task.id) }, sign(asks ? "held" : isFinished ? "done" : task.state), h("span", { class: "title" }, titleOf(task)), h("span", { class: "soft" }, asks ? t("waits for your answer") : isFinished ? t("waits for your acceptance") : ""), h("span", { class: "taken", tip: OVER.includes(task.state) ? null : listing(receivedBy(task)) }, task.owner && worker(task.owner), OVER.includes(task.state) ? null : h("small", null, t(task.read ? "Read" : "Not read yet"))), h("span", { class: "num" }, "T" + task.n), h("span", { class: "num" }, all.length ? t("{done} of {all} points", { done: count(done), all: count(all.length) }) : ""), tasks ? share(ready, tasks, done === all.length) : h("i"), h("time", null, ago(task.created, present())));
  };
  const over = endless("finished requests", "tasks", { type: "request", state: "done,dropped" }, { row: line, cursor: (one) => (one.finished ?? 0) + "." + one.n, nothing: " " });
  return open.length || state.counts.requests ? h("div", { class: "requests", key: "requests" }, h("div", { class: "list" }, open.sort((a, b) => b.created - a.created).map(line)), over) : [blank("Nothing asked for yet", "Press N and say what the swarm should do. Each point of it gets its own line here."), over];
}
