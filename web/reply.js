import { act, may, mayAct, pending } from "./act.js";
import { h } from "./dom.js";
import { control, field, filled, firstWrong, isWrong, show } from "./form.js";
import { decide, draftAt, write } from "./keep.js";
import { kindAt, replyFields } from "./kinds.js";
import { nameOf } from "./tell.js";
import { learn, t } from "./say.js";
import { rootOf } from "./shape.js";
import { changed, state } from "./store.js";

learn({
  "Answer {who}": "答复{who}", "Reply to {who}": "回复{who}", "A reason, if you like": "可以附上理由", "What you add": "写下你补充的部分", "What do you say?": "写下你的看法", Approve: "批准", "Don't approve": "不批准", Vote: "投票", "Vote again": "改投", "Add your part": "提交补充", "Send answer": "发送答复",
  "Choose one of them.": "请选择一项。", "Write something first.": "请先填写内容。", "{key} to send, Shift+Enter for a new line": "{key}发送，Shift+Enter 换行", "It is over; your answer goes along as a remark.": "已经结束，你的答复会作为补充记录。", "Sending…": "正在发送…",
  "Another window has other words here: “{text}”": "另一个窗口在这里写了不同的内容：“{text}”", "Take those": "使用那份", "Keep mine": "保留当前内容"
});

let error = {};
const hasVoice = (m, who) => who?.some((one) => one.reader === state.who?.person);

/**
 * What a person can say to message M, made from what its type asks of an answer: words for a question, the options for a vote, yes and no for an approval, a tick for "I have nothing to add".
 * To a type that expects no answer one writes a note that refers to it. Whoever has no voice in a vote or an approval sees nothing to press.
 */
export function reply(m, { who, replies = [] } = {}) {
  if (!mayAct() || !m || ["held", "planned", "dropped"].includes(m.state) || [state.who?.person, "hub"].includes(m.from)) return null;
  const kind = kindAt(m.type), root = rootOf(m.type), back = kind.rules?.back?.value ?? "none", isNote = back === "none" || ["answer", "result", "note"].includes(root), verb = isNote ? "send" : "answer";
  if (!kind.form || !may(verb, m.zone) || (!isNote && !kind.rules?.anyone?.value && who && !hasVoice(m, who))) return null;
  const fields = isNote ? [] : replyFields(kind), choice = fields.find(({ name }) => name === "choice"), done = fields.find(({ name }) => name === "done"), others = fields.filter((one) => one !== choice && one !== done), of = choice?.of ? m.data?.[choice.of] ?? [] : choice?.choices, isYesNo = root === "approval" && of?.length === 2;
  const place = "reply/" + m.id, draft = draftAt(place), { data } = draft, own = replies.findLast((one) => one.from === state.who?.person), isOver = m.state === "done" && !isNote, isBusy = Boolean(pending("message/" + m.id)), wrong = error.place === place ? error : {};
  if (isOver && own) return null; // he has said it, and it was counted
  const put = (change) => { Object.assign(draft, change); error = {}; write(draft); changed(); }, set = (name, value) => put({ data: { ...data, [name]: value } });
  const send = async (event, picked = data.choice) => {
    event?.preventDefault();
    if (isBusy) return;
    const text = draft.text.trim(), lack = choice?.must && !picked ? { name: "choice", say: t("Choose one of them.") } : !text && !picked && !data.done ? { name: "text", say: t("Write something first.") } : firstWrong(others, data);
    if (lack) { error = { place, ...lack }; show(place, lack.name); return changed(); }
    const more = filled(others, data), args = isNote ? { type: "note", text, to: ["@" + m.from], re: m.id } : { n: m.id, ...(text && { text }), ...(picked && { choice: picked }), ...(data.done && { done: true }), ...(Object.keys(more).length && { set: Object.entries(more).map(([name, value]) => name + "=" + value) }) };
    const { state: how, reply: said } = await act(verb, args, { ref: "message/" + m.id, draft, isTold: true });
    if (how === "refused") { error = { place, name: "text", say: said.say }; show(place, "text"); changed(); }
  };
  const key = (event) => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229 && !isYesNo) void send(event); };
  const name = isBusy ? "Sending…" : isYesNo ? "" : choice ? (own ? "Vote again" : "Vote") : root === "relay" ? "Add your part" : isNote ? "Reply" : "Send answer";
  return h("form", { class: "compose reply", key: "reply", onsubmit: send }, h("h3", null, t(isNote ? "Reply to {who}" : "Answer {who}", { who: nameOf(m.from) })), isOver ? h("p", { class: "soft" }, t("It is over; your answer goes along as a remark.")) : null,
    draft.other && h("p", { class: "other", key: "other", role: "status" }, h("span", null, t("Another window has other words here: “{text}”", { text: draft.other.text.slice(0, 80) })), h("button", { type: "button", class: "button", onclick: () => { decide(draft, false); changed(); } }, t("Take those")), h("button", { type: "button", class: "button", onclick: () => { decide(draft, true); changed(); } }, t("Keep mine"))),
    choice && !isYesNo && h("div", { key: "choice", "data-field": "choice" }, control({ ...choice, choices: of, of: undefined }, data, set, { scope: place, name: t("Vote") }), isWrong(wrong.name === "choice" && wrong.say, place + "-choice-wrong")),
    h("div", { key: "text", "data-field": "text" }, h("textarea", { id: place + "-text", rows: 1, value: draft.text, disabled: isBusy, placeholder: t(choice ? "A reason, if you like" : root === "relay" ? "What you add" : "What do you say?"), "aria-label": t(isNote ? "Reply to {who}" : "Answer {who}", { who: nameOf(m.from) }), oninput: (event) => put({ text: event.target.value }), onkeydown: key }), isWrong(wrong.name === "text" && wrong.say, place + "-text-wrong")),
    others.map((one) => field(one, data, set, { scope: place, error: wrong.name === one.name ? wrong.say : undefined })),
    done && control({ ...done, about: undefined }, data, set, { scope: place }),
    h("footer", { key: "foot" }, isYesNo ? of.map((one, i) => h("button", { key: one, type: "button", class: "button even", disabled: isBusy, onclick: (event) => void send(event, one) }, t(one === "yes" || i === 0 ? "Approve" : "Don't approve"))) : h("button", { type: "submit", class: "button strong", disabled: isBusy, "aria-busy": isBusy ? "true" : null, tip: t("{key} to send, Shift+Enter for a new line", { key: "Enter" }) }, t(name))));
}
