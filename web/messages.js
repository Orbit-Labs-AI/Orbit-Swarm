import { may, verbs } from "./act.js";
import { cases } from "./cases.js";
import { deed } from "./deed.js";
import { standing as beyond } from "./missed.js";
import { openRules } from "./rules.js";
import { openSample } from "./sample.js";
import { composeLine } from "./compose.js";
import { h } from "./dom.js";
import { family } from "./icons.js";
import { blank, byDay, endless, hrefOf, opening, pick, zoneName } from "./parts.js";
import { amounts, clusterChoice, partChoice, sum, within, zoneChoice } from "./parted.js";
import { mention, wordsOf } from "./said.js";
import { learn, t } from "./say.js";
import { isMine, watched } from "./seen.js";
import { reach, rootOf, standing } from "./shape.js";
import { nameOf, whoIs } from "./tell.js";
import { isPast, slice, state } from "./store.js";
import { typeName, typesOf } from "./types.js";
import { clock, count, exact, some } from "./words.js";

learn({
  "Waiting for an answer": "等待答复", "Votes and approvals": "投票与审批", Scheduled: "已安排", "Held back": "未公开", "Kept back": "被拦下", "All types": "全部类型", "All {n} types": "全部{n}种类型", Conversations: "往来消息", "What people and agents say to each other": "人和 Agent 之间的消息", "From the hub": "系统通知", "What the hub tells an agent or a person by itself: a reminder, a result, a warning": "调度服务自动发出的提醒、结果和警告", "Type of message": "消息类型", "Messages of {zone}": "{zone}的消息", "{questions} never answered": "{questions}未获答复",
  "Questions, votes, approvals, relays and dialogues that are still open": "尚未结束的提问、投票、审批、接力和对话", "What goes out later or comes back again and again": "定时发出或按间隔重复的消息", "What the check has stopped until somebody decides": "检查未通过、等待判断的内容",
  "Every question has its answer": "所有提问均已答复", "A question stands here until somebody answers it.": "未答复的提问会保留在此处，直至获答复。", "Nothing is planned": "没有已安排的消息", "A message with a time, or one that comes back, waits here until it goes out.": "定时或重复的消息在发出前会显示在这里。",
  "Nobody has voted here yet": "暂无投票与审批", "Votes and approvals stand here with what came of them.": "投票与审批及其结果会显示在这里。",
  "Nothing has been said yet": "暂无消息", "What the sessions say to each other comes here by itself: questions, answers, results and decisions.": "会话间的提问、回答、结果和决定将自动汇总于此。", "Held back, {n} letters": "未公开，{n} 字"
});

/** The ways to look at what is said: by what one can still do about it. Which type it is stands beside them, as one more way to cut it down. */
const isSaid = (kind) => rootOf(kind) !== "notice", isVoted = (kind) => ["vote", "approval"].includes(rootOf(kind));
const VIEWS = {
  "": { name: "Conversations", tip: "What people and agents say to each other", types: isSaid, isIn: (r) => isSaid(r.kind) },
  open: { name: "Waiting for an answer", tip: "Questions, votes, approvals, relays and dialogues that are still open", types: (kind) => isSaid(kind) && rootOf(kind) !== "announcement", args: { open: 1 }, isIn: (r) => r.state === "open" && isSaid(r.kind) && rootOf(r.kind) !== "announcement" },
  votes: { name: "Votes and approvals", types: isVoted, isIn: (r) => isVoted(r.kind) },
  planned: { name: "Scheduled", tip: "What goes out later or comes back again and again", args: { state: "planned" }, isIn: (r) => r.state === "planned" },
  held: { name: "Kept back", tip: "What the check has stopped until somebody decides", args: { state: "held" }, isIn: (r) => r.state === "held" },
  hub: { name: "From the hub", tip: "What the hub tells an agent or a person by itself: a reminder, a result, a warning", types: (kind) => !isSaid(kind), isIn: (r) => !isSaid(r.kind) }
};
const NOTHING = {
  "": ["Nothing has been said yet", "What the sessions say to each other comes here by itself: questions, answers, results and decisions."], open: ["Every question has its answer", "A question stands here until somebody answers it."],
  votes: ["Nobody has voted here yet", "Votes and approvals stand here with what came of them."], planned: ["Nothing is planned", "A message with a time, or one that comes back, waits here until it goes out."]
};

/** Who says what to whom, what came of it, and at the right how far it has come: a word for one reader, a bar for several. */
function row(m, asked) {
  const root = rootOf(m.type), stands = standing(m), isPlain = ["note", "notice"].includes(root), words = wordsOf(m);
  return h("a", { key: m.id, class: "row message" + (root === "notice" ? " told" : "") + (m.state === "open" && !["note", "announcement"].includes(root) ? " open" : ""), href: hrefOf("message/" + m.id), drawn: isMine(m) ? watched(m) : undefined },
    h("span", { class: "way" }, family(whoIs(m.from)?.model), m.from === "hub" ? null : h("b", null, nameOf(m.from)), mention(m), isPlain && m.type === root ? null : h("span", { class: "kind " + root }, typeName("message", m.type))),
    h("span", { class: "facts" }, reach(m), h("span", { class: "no" }, "#" + m.id), h("time", { tip: exact(m.at) }, clock(m.at))),
    asked?.text ? h("p", { class: "asked" }, "#" + asked.id + " ", wordsOf(asked)) : null, m.state !== "held" && h("p", null, words || h("i", null, t("Held back, {n} letters", { n: count(m.length) }))), stands ? h("p", { class: "stands" }, stands) : null);
}
/** What a type of message is for. */
const aboutOf = (id) => { const known = typesOf("message").find((one) => one.id === id)?.about; return known && t(known); };

/** What is said in the swarm, newest first, with the place to say something oneself above it. A message opens with the whole discussion it belongs to. */
export function messages({ show = "", kind = "", of }) {
  const rows = amounts("messages", undefined, { cluster: of }), here = within(rows), open = sum(here.filter(VIEWS.open.isIn)), view = Object.hasOwn(VIEWS, show) ? show : "", mayJudge = may("guard.pass", state.zone) || verbs.has("guard.pass");
  const choices = Object.fromEntries(Object.entries(VIEWS).map(([id, { name, tip, isIn }]) => { const n = id === "" && !of ? state.counts.messages ?? 0 : sum(here.filter(isIn)); return [id, { name, tip, note: count(n), n }]; }).filter(([id, { n }]) => id === "" || id === view || (n > 0 && !(id === "open" && isPast()))));
  const kinds = VIEWS[view].types && [...new Set([...typesOf("message").map(({ id }) => id), ...rows.map((r) => r.kind)])].filter(VIEWS[view].types).sort().join(",");
  const args = { ...slice(), cluster: of, ...VIEWS[view].args, ...((kind || kinds) && { type: kind || kinds }) }, nothing = NOTHING[view] ?? NOTHING[""];
  return [
    opening(state.zone ? t("Messages of {zone}", { zone: zoneName(state.zone) }) : "Messages", isPast() ? [open && t("{questions} never answered", { questions: some(open, "question") })] : composeLine(), {
      cuts: [view === "held" ? null : partChoice("Kind", here.filter(VIEWS[view].isIn), "kind", kind, pick("kind"), (id) => typeName("message", id), aboutOf), clusterChoice(of), zoneChoice(rows)], views: ["Messages", choices, view, pick("show")],
      side: view === "held" && [may("guard.fine", state.zone) && deed("review", "Check what went through", () => void openSample()), may("guard.try", state.zone) && deed("tune", "Rules of the check", () => void openRules())] }),
    view === "held" && beyond(state.zone), view === "held" && mayJudge ? cases() : endless("messages", "messages", args, { from: (m) => ({ page: m.id }), row: (m, i, all) => row(m, m.re ? all.find((one) => one.id === m.re) : undefined), cursor: (m) => m.id, wrap: byDay((m) => m.at), nothing: blank(...nothing) })
  ];
}
