import { h } from "./dom.js";
import { callOf } from "./form.js";
import { sign } from "./icons.js";
import { explain } from "./legend.js";
import { taskKnown, present } from "./store.js";
import { learn, t } from "./say.js";
import { titled } from "./parts.js";
import { nameOf } from "./tell.js";
import { typesOf } from "./types.js";
import { count, listing, some, span, when } from "./words.js";

learn({
  "{n} of {all} have voted": "{all} 人中 {n} 人已投票", "{n} of {all} have answered": "{all} 人中 {n} 人已答复", "nobody has voted yet": "还没有人投票", "no clear result": "没有明确结果", "Not voted yet": "还没投", Approved: "已批准", "Not approved": "未批准", "waits for {who}": "等待{who}", "{n} of {all} have approved": "{all} 人中 {n} 人已批准", "one no is enough to stop it": "一人不批准即停止",
  "at station {n} of {all}: {who}": "第 {n}/{all} 站：{who}", "all {n} stations have added their part": "{n} 站均已补充", "complete but for {who}": "已完成，缺{who}", "round {n} of {all} at most": "第 {n} 轮，最多 {all} 轮", "agreed after {rounds}": "{rounds}后达成一致", "ended without an agreement after {rounds}": "{rounds}后结束，未达成一致", "# round": "{n} 轮", "# rounds": "{n} 轮",
  "goes out {when}": "{when}发出", "goes out as soon as {what}": "{what}后发出", "asked {times}, again {when}": "已问 {times}，下一次 {when}", "every {span}": "每 {span}一次", "until {what}": "直到{what}", "{n} times at most": "最多 {n} 次", "“{task}” is done": "“{task}”完成",
  "until {when}, also for whoever joins": "{when}前有效，新加入的成员也会收到", "ended {when}": "已于{when}结束", "is held back until somebody decides": "已被拦下，等待判断", "was withdrawn": "已撤回", "was not let through": "未放行", "replaced by #{n}": "已由 #{n} 取代", "came back from a machine that was given up": "从已停用的机器取回",
  "Everybody has voted.": "全部投完。", "It ended early: {n} ahead, and the {missing} missing votes can't change that.": "提前结束：领先 {n} 票，剩余 {missing} 票改变不了结果。", "Its time was up.": "时间已到。", "Enough have voted.": "票数已足够。", "At {when} it closes, whoever has voted by then.": "{when}截止，以届时的投票为准。", "Without an answer by {when} it counts as not approved.": "{when}前没有答复，视为不批准。",
  "It closes {when} at the latest.": "最迟{when}结束。", "Each station has {span}; whoever is late is skipped and named in the result.": "每站最多 {span}，超时会被跳过，并在结果中注明。", "It ends when everybody says that he has nothing to add.": "所有人都表示谈完后结束。",
  "back to {who}": "返回{who}", "with everything": "包含全部内容", "not its turn yet": "尚未轮到", "is skipped": "已跳过", "needs {need}, has {n}": "需要 {need} 人，已有 {n} 人", "after {span}": "{span}后",
  "Read {n} / {all}": "已读 {n} / {all}", "Handed {n} / {all}": "送达 {n} / {all}", "Answered {n} / {all}": "答复 {n} / {all}", Read: "已读", Handed: "已送达", Answered: "已答复", "On its way": "待送达", "nobody gets it": "没有收件人",
  "How far a message has come": "消息的送达情况", "Dark: answered. Pale: read. Gray: handed over. Empty: not there yet.": "深色为已答复，浅色为已读，灰色为已送达，空白为尚未送达。"
});

/** The built-in type that a type is made from: one of one's own is shown like that. */
const BUILT_IN = new Set(["note", "question", "vote", "approval", "relay", "dialogue", "announcement", "decision", "answer", "result", "notice"]);
export function rootOf(kind) {
  const all = typesOf("message");
  for (let id = kind, n = 0; id && n < 8; n++) { if (BUILT_IN.has(id)) return id; id = all.find((one) => one.id === id)?.base?.replace(/^.*[/:]/, "").replace(/@.*$/, ""); }
  return "note";
}
/** The votes of an open or closed ballot, the most first: {option, n}, with every option that could be chosen. An answer that somebody has replaced by a later one doesn't count twice. */
export function votesOf(m, replies = []) {
  const tally = m.result?.votes ?? Object.fromEntries(Map.groupBy(new Map(replies.filter((r) => r.data?.choice).map((r) => [r.from, r.data.choice])).values(), (one) => one).entries().map(([option, list]) => [option, list.length]));
  return [...new Set([...(m.data?.options ?? []), ...Object.keys(tally)])].map((option) => ({ option, n: tally[option] ?? 0 })).sort((a, b) => b.n - a.n);
}
/** "T12.state == 'done'" as somebody reads it; another rule stays as it is written, because half a translation would be wrong. */
const ruleOf = (rule) => { const [, id] = /^\s*(T\d+)\.state\s*==\s*['"]done['"]\s*$/.exec(rule ?? "") ?? []; return id ? t("“{task}” is done", { task: titled(taskKnown(id), id) }) : rule; };
const at = (time) => when(time, present());
/** How often it comes back and when it stops: "every 30 min, until “Undo a deletion” is done, 8 times at most". */
export const planOf = ({ every, until, most } = {}) => listing([every && t("every {span}", { span: span(every) }), until && t("until {what}", { what: ruleOf(until) }), every && most && t("{n} times at most", { n: count(most) })]);

/** What has come of a message so far, in one line for a list; nothing for what is simply said. */
export function standing(m) {
  const { state, data = {}, result, round = 1, plan } = m, root = rootOf(m.type), isOpen = state === "open", rounds = (n) => some(n, "round");
  if (state === "held") return t("is held back until somebody decides");
  if (state === "dropped") return t(m.plan?.why === "guard" ? "was not let through" : "was withdrawn");
  if (m.replaced) return t("replaced by #{n}", { n: m.replaced });
  if (state === "planned") return plan?.every && round > 1 ? listing([t("asked {times}, again {when}", { times: some(round - 1, "time"), when: at(plan.next) }), plan.until && t("until {what}", { what: ruleOf(plan.until) })]) : plan?.when ? t("goes out as soon as {what}", { what: ruleOf(plan.when) }) : t("goes out {when}", { when: at(plan?.next ?? plan?.at ?? m.at) });
  if (root === "vote") { if (isOpen) return m.replied ? t("{n} of {all} have voted", { n: count(m.replied), all: count(m.readers) }) : t("nobody has voted yet"); const all = votesOf(m).filter(({ n }) => n); return listing([...all.map(({ option, n }) => option + " " + count(n)), result?.valid === false && t("no clear result")]); }
  if (root === "approval") return isOpen ? m.replied ? t("{n} of {all} have approved", { n: count(m.replied), all: count(m.readers) }) : t("waits for {who}", { who: listing(m.to.slice(0, 3).map(callOf)) }) : listing([t(result?.yes ? "Approved" : "Not approved"), result?.text]);
  if (root === "relay") return isOpen ? t("at station {n} of {all}: {who}", { n: count(round), all: count(m.to.length), who: callOf(m.to[round - 1] ?? m.to.at(-1)) }) : result?.missing?.length ? t("complete but for {who}", { who: listing(result.missing.map(callOf)) }) : t("all {n} stations have added their part", { n: count(m.to.length) });
  if (root === "dialogue") return isOpen ? t("round {n} of {all} at most", { n: count(round), all: count(data.rounds) }) : t(result?.agreed ? "agreed after {rounds}" : "ended without an agreement after {rounds}", { rounds: rounds(round) });
  if (root === "announcement") return isOpen ? t("until {when}, also for whoever joins", { when: at(m.due) }) : t("ended {when}", { when: at(m.closed ?? m.due) });
  if (root === "question") return isOpen ? (data.need > 1 ? t("{n} of {all} have answered", { n: count(m.replied), all: count(data.need) }) : undefined) : result?.text;
  return m.returned ? t("came back from a machine that was given up") : undefined;
}
/** Why it has ended, or when it will: the sentence below its picture. */
export function ending(m) {
  const { state, data = {}, due, closed, plan } = m, root = rootOf(m.type), when = due && at(due);
  if (state === "planned") return planOf(plan) || undefined;
  if (state === "open") {
    if (root === "approval" && due) return t("Without an answer by {when} it counts as not approved.", { when });
    if (root === "relay") return t("Each station has {span}; whoever is late is skipped and named in the result.", { span: span(m.plan?.wait ?? 1_800_000) });
    if (root === "dialogue") return t("It ends when everybody says that he has nothing to add.");
    return due && root !== "announcement" ? t(root === "vote" ? "At {when} it closes, whoever has voted by then." : "It closes {when} at the latest.", { when }) : undefined;
  }
  if (root !== "vote" || state !== "done") return undefined;
  const [first, second] = votesOf(m), ahead = (first?.n ?? 0) - (second?.n ?? 0), missing = m.readers - m.replied;
  if (missing <= 0) return t("Everybody has voted.");
  if (due && closed >= due) return t("Its time was up.");
  return data.need < m.readers ? t("Enough have voted.") : ahead > missing ? t("It ended early: {n} ahead, and the {missing} missing votes can't change that.", { n: count(ahead), missing: count(missing) }) : undefined;
}

/** How far it has come to its readers: a word for one, a bar with the most that was reached for several. */
export function reach(m) {
  const { readers = 0, handed = 0, read = 0, replied = 0, state } = m;
  if (["planned", "held", "dropped"].includes(state)) return null;
  if (readers <= 1) return !readers ? h("small", null, t("nobody gets it")) : h("small", { class: "reach" + (replied ? " answered" : "") }, t(replied ? "Answered" : read ? "Read" : handed ? "Handed" : "On its way"));
  const all = (n) => ({ n: count(n), all: count(readers) }), told = [t("Handed {n} / {all}", all(handed)), read > 0 && t("Read {n} / {all}", all(read)), replied > 0 && t("Answered {n} / {all}", all(replied))], part = (n) => (100 * Math.min(n, readers)) / readers + "%";
  return h("small", { class: "reach", tip: listing(told) }, h("i", { "data-sign": "bar/reach", style: `--answered: ${part(replied)}; --read: ${part(Math.max(read, replied))}; --handed: ${part(Math.max(handed, read))}` }), t(replied ? "Answered {n} / {all}" : read ? "Read {n} / {all}" : "Handed {n} / {all}", all(replied || read || handed)));
}
explain({ "bar/reach": { draw: () => h("span", { class: "reach" }, h("i", { style: "--answered: 35%; --read: 60%; --handed: 85%" })), name: "How far a message has come", says: "Dark: answered. Pale: read. Gray: handed over. Empty: not there yet." } });

const bar = (name, n, most, tone) => h("li", { key: name, class: "ballot" }, h("span", null, name), h("i", { class: tone, style: "--share: " + (most ? (100 * n) / most : 0) + "%" }), h("b", null, count(n)));
/** A station of a relay: who it is, what has come from there, and what is still wanted. */
function stations(m, who = []) {
  const need = Number(m.data?.need) || 1, isOver = m.state !== "open", now = isOver ? m.to.length + 1 : m.round ?? 1;
  return [...m.to.map((address, i) => {
    const own = who.filter((one) => one.via === address), parts = own.filter((one) => one.answered), last = Math.max(0, ...parts.map((one) => one.answered)), isMissing = m.result?.missing?.includes(address), state = isMissing ? "dropped" : i + 1 < now ? "done" : i + 1 === now ? "doing" : "waiting";
    const says = isMissing ? t("is skipped") : i + 1 < now ? listing([last > 0 && t("after {span}", { span: span(last - m.at) }), parts.length > 1 && some(parts.length, "part")]) : i + 1 === now ? (need > 1 ? t("needs {need}, has {n}", { need: count(need), n: count(parts.length) }) : t("waits for {who}", { who: "" }).trim()) : t("not its turn yet");
    return { address, name: callOf(address).slice(1), state, says };
  }), { address: "", name: t("back to {who}", { who: nameOf(m.from) }), state: isOver ? "done" : "waiting", says: isOver ? "" : t("with everything") }];
}
/** The picture of how a message stands, for its own page: votes as bars, stations below each other, rounds in a row. Nothing for what is simply said. */
export function figure(m, { replies = [], who = [] } = {}) {
  const root = rootOf(m.type), { data = {}, round = 1, plan, state } = m;
  if (root === "vote") { const all = votesOf(m, replies), voted = all.reduce((n, one) => n + one.n, 0), missing = Math.max(0, m.readers - voted); return h("ol", { class: "ballots" }, all.map(({ option, n }, i) => bar(option, n, m.readers, i || state === "open" ? "" : "won")), missing > 0 && h("li", { key: "missing", class: "ballot soft" }, h("span", null, t("Not voted yet")), h("i"), h("b", null, count(missing)))); }
  if (root === "relay") return h("ol", { class: "stations" }, stations(m, who).map((one, i) => h("li", { key: i }, sign(one.state), h("b", null, one.name), h("span", { class: "soft" }, one.says))));
  if (root === "dialogue") return h("div", { class: "rounds-run", role: "img", "aria-label": standing(m) }, Array.from({ length: Math.min(20, Number(data.rounds) || round) }, (_, i) => h("i", { key: i, class: i + 1 < round || (i + 1 === round && state === "done") ? "over" : i + 1 === round && state === "open" ? "now" : null })));
  if (plan?.every && ["planned", "open"].includes(state)) { const most = Math.min(24, plan.most ?? 24), done = Math.max(0, state === "planned" ? round - 1 : round); return h("div", { class: "times-run", role: "img", "aria-label": standing(m) }, Array.from({ length: Math.max(most, done) }, (_, i) => h("i", { key: i, class: i < done ? "over" : null }))); }
  return null;
}
