import { may } from "./act.js";
import { DEEDS, does, WHY } from "./deeds.js";
import { deed } from "./deed.js";
import { h } from "./dom.js";
import { fromHub, wordsOfHub } from "./hub-words.js";
import { family } from "./icons.js";
import { openMissed } from "./missed.js";
import { zoneName } from "./parts.js";
import { cutAt, gist } from "./plain.js";
import { reply } from "./reply.js";
import { receivers } from "./said.js";
import { learn, t } from "./say.js";
import { isMine, watched } from "./seen.js";
import { ending, figure, reach, rootOf, standing } from "./shape.js";
import { state, use } from "./store.js";
import { actor, find, fold, go, lookup, nameOf, prose, sums, titleOf, whoIs } from "./tell.js";
import { typeName } from "./types.js";
import { clock, count, day, exact, listing, some, span } from "./words.js";

learn({
  "No such message": "未找到该消息", Message: "消息", People: "参与者", "First answer": "首次回答", "None yet": "尚无", "From first to last": "前后历时",
  "{who} asked {whom}": "{who}向{whom}提问", "{who} answered {whom} after {span}": "{who}在{span}后答复了{whom}", "{who} chose {choice}": "{who}选择了{choice}", "Read by {who} after {span}": "{who}于{span}后已读", "{n} have read it, the last after {span}": "{n}人已读，最后阅读于{span}后",
  "Not read yet by {who}": "{who}未读", "Not read yet by {n}": "{n}人未读", "# message more": "另有{n}条", "# message mores": "另有{n}条", "It belongs to {task}": "所属任务：{task}", "This text is not public.": "内容未公开。",
  Forward: "转发", Forwarding: "正在转发", "Forwarded “{name}”": "已转发“{name}”", "Take back": "撤回", "Taking back": "正在撤回", "Took back “{name}”": "已撤回“{name}”", Stop: "停止", "It doesn't go out any more.": "这条消息不会再发出。",
  "Whoever has read it knows it already; it is only closed, and everybody is told why.": "已经读过的人仍然知道内容；这条消息会结束，并告知所有收件人原因。", "handed {time}": "{time}送达", "read {time}": "{time}已读", "answered {time}": "{time}答复", "not there yet": "尚未送达"
});
DEEDS.forward = { sign: "forward", name: "Forward", doing: "Forwarding", done: "Forwarded “{name}”", tells: true, needs: [{ name: "to", kind: "address", must: true, zh: "转给谁" }, { ...WHY, must: false, about: undefined }] };
DEEDS.withdraw = { sign: "withdraw", name: "Take back", doing: "Taking back", done: "Took back “{name}”", needs: [{ ...WHY, about: undefined }], sure: "Whoever has read it knows it already; it is only closed, and everybody is told why." };

/** Who has read it and how soon, in one line however many they are. */
function readers(m, isChosen) {
  const all = (m.receipts ?? []).filter((r) => r.reader !== state.who?.person), read = all.filter(r => r.read).sort((a, b) => a.read - b.read), unread = all.filter(r => !r.read); // whoever looks knows of himself
  const said = [!isChosen ? "" : read.length === 1 ? t("Read by {who} after {span}", { who: nameOf(read[0].reader), span: span(read[0].read - m.at) }) : read.length > 1 && t("{n} have read it, the last after {span}", { n: read.length, span: span(read.at(-1).read - m.at) }),
    unread.length === 1 ? t("Not read yet by {who}", { who: nameOf(unread[0].reader) }) : unread.length > 1 && t("Not read yet by {n}", { n: unread.length })];
  return said.some(Boolean) && h("p", { class: "speech-read" }, listing(said));
}
/** Everybody who got the opened message with the moment of each step, behind the figure that says how many. */
function receipts(m, who) {
  if (!(who?.length > 1)) return readers(m, true);
  const when = (word, at) => at && h("span", { tip: exact(at) }, t(word, { time: clock(at) }));
  return fold(reach({ ...m, readers: who.length, handed: who.filter((one) => one.handed).length, read: who.filter((one) => one.read).length, replied: who.filter((one) => one.answered).length }), h("ul", { class: "receipts" }, who.toSorted((a, b) => (b.answered ?? b.read ?? b.handed ?? 0) - (a.answered ?? a.read ?? a.handed ?? 0)).map((one) =>
    h("li", { key: one.reader }, h("span", { class: "actor" }, actor(one.reader)), h("span", { class: "soft" }, one.answered ? when("answered {time}", one.answered) : one.read ? when("read {time}", one.read) : one.handed ? when("handed {time}", one.handed) : t("not there yet"))))), { key: "receipts", cls: "receipts-of" });
}

const kindOf = (m) => typeName("message", m.type);
/** What somebody chose, as its button says it: an approval asks for yes and no, a vote for words of its own. */
const chosen = (asked, choice) => (rootOf(asked.type) === "approval" ? t(choice === "yes" ? "Approve" : "Don't approve") : choice);
function speech(m, before, list, { isChosen = false, detail, isTitle } = {}) {
  const asked = m.re && list.find(one => one.id === m.re), root = rootOf(m.type), isReply = asked && !["question", "notice"].includes(root), who = actor(m.from, { isMarked: false }), picture = figure(m, detail ?? { replies: list.filter((one) => one.re === m.id) }), end = ending(m), stands = !picture && !(root === "approval" && m.state === "open") && standing(m), choice = isReply && m.data?.choice && chosen(asked, m.data.choice);
  return [day(m.at) !== day(before?.at ?? list[0].at) && h("li", { key: "day " + m.id, class: "step-day" }, day(m.at)), h("li", { key: m.id, class: `speech${isChosen && m !== list[0] ? " opened" : ""}`, id: "message-" + m.id, drawn: isMine({ ...m, who: detail?.who }) ? watched(m) : undefined },
    h("time", { tip: exact(m.at) }, clock(m.at)), h("span", { class: "knot" }, family(whoIs(m.from)?.model) ?? h("span", { class: "point" })),
    h("div", null, h("p", { class: "step-head" }, isReply ? (choice ? t("{who} chose {choice}", { who, choice: h("b", { class: "chosen" }, choice) }) : t("{who} answered {whom} after {span}", { who, whom: nameOf(asked.from), span: span(m.at - asked.at) })) : t(root === "question" ? "{who} asked {whom}" : "{who} to {whom}", { who, whom: receivers(m) }),
      !["note", "question", "answer"].includes(m.type) && h("small", { class: "kind " + root }, kindOf(m)), h("small", { class: "no" }, "#" + m.id)),
    isReply && asked !== before && asked !== list[0] && asked.text && h("p", { class: "quoted" }, gist(asked.text, { find, room: 90 })[0]),
    m.text == null ? h("p", { class: "soft" }, t("This text is not public.")) : !isTitle && h("div", { class: "speech-text" }, root === "notice" ? h("p", null, fromHub(m.text).map(({ text, ref }) => (ref ? go(ref, text) : text))) : prose(m.text, { room: isChosen ? 1600 : 420 })),
    picture, stands && h("p", { class: "stands" }, stands), end && h("p", { class: "ending" }, end), isChosen ? receipts(m, detail?.who) : readers(m, false)))];
}

/** A conversation from its beginning, with who answered whom after how long, how each vote, relay or round stands, and what one can say to it. Of a long one the middle folds, but never what was opened. */
export function messagePage(list, id) {
  const first = list[0];
  if (!first) return { facts: t("Message"), title: t("No such message") };
  const at = Math.max(0, list.findIndex(m => m.id === Number(id))), own = list[at], near = i => list.length <= 14 || i < 2 || i >= list.length - 3 || Math.abs(i - at) <= 3, rows = [];
  const detail = use("message in the sheet", "message", { n: own.id }).data, [head, rest] = rootOf(first.type) === "notice" ? cutAt(wordsOfHub(first.text), 100) : gist(first.text ?? "", { find, room: 100 }), title = head || t("{who} to {whom}", { who: nameOf(first.from), whom: receivers(first) });
  for (let i = 0; i < list.length; i++) {
    if (near(i)) { rows.push(speech(list[i], list[i - 1], list, { isChosen: i === at, detail: i === at && detail?.id === list[i].id ? detail : undefined, isTitle: i === 0 && !rest && Boolean(head) })); continue; }
    const from = i;
    while (!near(i + 1)) i++;
    rows.push(h("li", { key: "more " + list[from].id, class: "speech between" }, fold(some(i - from + 1, "message more"), h("ol", { class: "talking" }, list.slice(from, i + 1).map((m, k) => speech(m, list[from + k - 1], list))), { cls: "rest" })));
  }
  const said = list.filter((m) => rootOf(m.type) !== "notice"), answer = said.find(m => m.from !== first.from && (m.re === first.id || (rootOf(first.type) === "question" && !m.re))), people = new Set(said.map(m => m.from)).size, name = gist(own.text ?? "", { find, room: 60 })[0], on = { zone: own.zone, ref: "message/" + own.id, name };
  const canStop = ["open", "planned"].includes(own.state) && (own.from === state.who?.person || state.owner);
  return {
    facts: [listing([kindOf(first), first.zone && zoneName(first.zone), day(first.at)])], title,
    tools: [["open", "done"].includes(own.state) && rootOf(own.type) !== "vote" && does("forward", { n: own.id }, on), ["open", "done"].includes(own.state) && rootOf(own.type) !== "notice" && own.from !== state.who?.person && may("guard.miss", own.zone) && deed("lock", "It should have been stopped", () => void openMissed(own, name)), canStop && does("withdraw", { n: own.id }, { ...on, ...(own.state === "planned" && { label: "Stop", follows: "It doesn't go out any more." }) })],
    body: [
      (said.length > 2 || (rootOf(first.type) === "question" && !answer)) && sums([["Messages", count(said.length)], ["People", count(people)], answer ? ["First answer", span(answer.at - first.at), nameOf(answer.from)] : rootOf(first.type) === "question" && ["First answer", t("None yet")], said.length > 2 && ["From first to last", span(said.at(-1).at - first.at)]]),
      first.task && h("p", { class: "soft", key: "task" }, t("It belongs to {task}", { task: go("task/" + first.task, titleOf(lookup(first.task))) })), h("ol", { class: "talking", key: "talking" }, rows), reply(own, detail?.id === own.id ? detail : undefined)
    ]
  };
}
