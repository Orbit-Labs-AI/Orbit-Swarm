import { DEEDS, does, sentences, WHY } from "./deeds.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { blank, empty, zoneName } from "./parts.js";
import { language, learn, t } from "./say.js";
import { changed, slice, state, use } from "./store.js";
import { nameOf } from "./tell.js";
import { callOf } from "./form.js";
import { holdDeed } from "./missed.js";
import { clock, count, listing, some, when } from "./words.js";

learn({
  "Let it through": "放行", "Letting it through": "正在放行", "Let through": "已放行", "Keep it back": "不放行", "Keeping it back": "正在处理", "Kept back for good": "已确认拦下", "Nothing is kept back": "没有被拦下的内容",
  "What the check stops waits here, with the words that made it do so, until somebody decides.": "检查拦下的内容会显示在这里，并标出原因，等待判断。", "from outside": "来自外部", "from a member": "来自成员", "from an own agent": "来自自己的 Agent", "from an agent of {who}": "来自{who}的 Agent", "for {who}": "发给{who}", "This text is no longer there.": "这段内容已不存在。", "{n} readers": "{n} 名收件人",
  "# alike": "另有 {n} 条相似", "# alikes": "另有 {n} 条相似", "{tasks} wait for it": "{tasks}在等它", "Without a verdict it is dropped {when}": "{when}前没有判断就不再发出", "The same text was not let through before.": "同样的内容之前未放行。", "The last ones of this kind were all let through.": "最近几条同类内容均已放行。",
  "All {n} at once": "{n} 条一并处理", "It was right to stop it": "拦得对", "What it says": "原文", "Whoever sent it is told, and the rule learns from it.": "发件人会得到通知，规则也会据此改进。", "The text goes out as it is. That marks the stop as wrong.": "内容将原样发出，并记为误拦。"
});
DEEDS["guard.pass"] = { sign: "tick", name: "Let it through", doing: "Letting it through", done: "Let through", needs: [{ ...WHY, about: undefined }], sure: "The text goes out as it is. That marks the stop as wrong." };
DEEDS["guard.drop"] = { sign: "close", name: "Keep it back", doing: "Keeping it back", done: "Kept back for good", needs: [{ ...WHY, about: undefined }], sure: "Whoever sent it is told, and the rule learns from it." };

let opened;
const TRUST = { outside: "from outside", member: "from a member" };
/** From how close a text comes. "Own" are the agents of the board's owner, and only he reads that word as his. */
const sourceOf = ({ trust } = {}) => (trust === "own" ? (state.who?.person === "user" ? t("from an own agent") : t("from an agent of {who}", { who: nameOf("user") })) : t(TRUST[trust] ?? ""));
/** The words of a case with the places marked that made the check stop it. MARKS are half-open and may overlap. */
export function marked(text, marks = []) {
  const edges = [...new Set([0, text.length, ...marks.flatMap(({ at, to }) => [at, to])])].filter((at) => at >= 0 && at <= text.length).sort((a, b) => a - b);
  return edges.slice(1).map((to, i) => { const from = edges[i], part = text.slice(from, to); return marks.some((one) => one.at <= from && one.to >= to) ? h("mark", { key: from }, part) : part; });
}
const reason = (one) => (language() === "zh" && one.zh) || one.say;

const caseIn = (id) => use("case " + id, "guard.case", { id }), caseOf = (id) => caseIn(id).data;
/** Until when a case waits for a verdict. */
export const endOf = (id) => caseOf(id)?.ends;
/** What a case holds back and whose it is, for whoever is asked to judge it without looking for it: why it was stopped, the title of that question has said. */
export function stopped(id) {
  const { data, error } = caseIn(id);
  return !data ? empty(error ? "This text is no longer there." : "Loading.") : h("div", { class: "stopped", key: "stopped" }, h("p", { class: "soft" }, listing([data.from?.name, sourceOf(data.from)])), h("blockquote", { class: "case-text" }, marked(data.text ?? "", data.marks)));
}
/** One case: why it was stopped, whose it is, what waits for it, and what was done with the same before. Whoever may judge sees the marked text and decides with one press and a reason. */
function detail(one) {
  const data = caseOf(one.id), text = data?.text, isGroup = one.n > 1, args = isGroup && data?.review ? { id: one.id, review: data.review } : { id: one.id, one: true }, on = { zone: one.zone, ref: "case/" + one.id, word: true };
  const advice = one.advice && t(one.advice.do === "drop" ? "The same text was not let through before." : "The last ones of this kind were all let through.");
  return h("div", { class: "case-open", key: "open " + one.id }, text === undefined ? empty("Loading.") : h("blockquote", { class: "case-text" }, marked(text, data.marks)),
    h("p", { class: "soft" }, sentences([advice, one.ends && t("Without a verdict it is dropped {when}", { when: when(one.ends) })])),
    h("div", { class: "case-deeds" }, does("guard.drop", args, { ...on, strong: true }), does("guard.pass", args, on), isGroup && h("span", { class: "soft" }, t("All {n} at once", { n: count(one.n) })), one.from?.name && one.from.trust === "own" && holdDeed(one.from.name, one.zone, { word: true, quiet: true })));
}
const row = (one) => {
  const isOpen = opened === one.id, waits = one.waits?.length > 0 && t("{tasks} wait for it", { tasks: some(one.waits.length, "task") });
  return h("section", { class: "case" + (isOpen ? " open" : ""), key: one.id }, h("button", { type: "button", class: "row case-row", "aria-expanded": String(isOpen), onclick: () => { opened = isOpen ? undefined : one.id; changed(); } },
    icon("lock"), h("span", { class: "title" }, h("b", null, reason(one))), h("span", { class: "soft" }, listing([one.from?.name, sourceOf(one.from), one.to?.name && t("for {who}", { who: callOf(one.to.name).slice(1) }), one.n > 1 && some(one.n - 1, "alike"), waits, one.zone && zoneName(one.zone)])), h("small", { class: "no" }, one.thing?.startsWith("message:") && "#" + one.thing.slice(8)), h("time", null, clock(one.at))),
  isOpen ? detail(one) : null);
};
/** Everything that the check has stopped, the most pressing first. */
export function cases() {
  const { data, error } = use("cases", "guard.cases", { ...slice(), limit: 60 }, { every: 5000 }), rows = data?.rows ?? data;
  if (error || !rows) return empty(error ? String(error) : "Loading.");
  return rows.length ? h("div", { class: "list cases", key: "cases", flows: true }, rows.map(row)) : blank("Nothing is kept back", "What the check stops waits here, with the words that made it do so, until somebody decides.");
}
