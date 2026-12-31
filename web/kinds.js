import { learn, translated } from "./say.js";
import { titled } from "./parts.js";
import { use } from "./store.js";
import { typesOf } from "./types.js";

learn({
  Request: "需求", Note: "留言", Question: "提问", Vote: "投票", Approval: "审批", Relay: "接力", Dialogue: "对话", Announcement: "公告", Decision: "决定", Result: "结果", Answer: "回答", Notice: "通知",
  "A wish of yours, or a whole list of them.": "一项需求，或一份需求清单。", "The lead reads it, plans the work and gives it out; you see here how far each point is.": "主管会阅读、规划并分派任务，每一条的进展都能在这里看到。",
  "Replies to a message.": "对一条消息的答复。", "It names the message it answers and carries the fields that message asks for.": "注明所答复的消息，并带上对方要求填写的内容。", "What came out of a piece of work, and how one knows.": "一项工作的结果，以及依据。", "A note mentions something in passing. A result goes to whoever leads the zone and stays with the task.": "留言只是顺带一提；结果会发给分区负责人，并保留在任务中。",
  "The hub reports something that concerns the reader's work.": "调度服务告知与收件人工作有关的事。", "Only the hub sends it, so nobody answers it.": "只由调度服务发出，不需要答复。",
  "Something worth knowing that can wait.": "值得知道、但不着急的事。", "It wakes nobody and expects nothing. What needs an answer is a question.": "不会唤醒收件人，也不要求答复；需要答复时请用提问。",
  "The sender can't go on well without an answer.": "没有答复就难以继续。", "It wakes its readers and stays open until enough of them have answered.": "会唤醒收件人，收到足够的答复后才结束。",
  "Several readers choose one of the options, and the hub counts.": "多人从选项中选择一项，由服务器计票。", "A question ends with its first answer. A vote ends when as many as needed have voted, or when its time is up. If everybody is to vote, it ends as soon as the missing votes can't change the outcome.": "提问收到第一个答复就结束；投票要等票数足够或时间到。要求全员投票时，剩余票数已无法改变结果就提前结束。",
  "Somebody allows a step or stops it.": "由指定的人批准或阻止一个步骤。", "In a vote all voices weigh alike. Here a single no stops it, and silence counts as no.": "投票时每一票权重相同；审批只要有一人不批准就停止，未答复视为不批准。",
  "Goes along a route. Each station reads everything before it and adds its part; the whole returns to the sender.": "按顺序传递，每一站读到前面的全部内容并补充自己的部分，最后完整返回给发起人。", "A question reaches all readers at once. A relay builds one text, in order.": "提问同时送达所有人；接力按顺序共同写成一份内容。",
  "Two or more talk in turns until all agree or the rounds are used up.": "两人或多人轮流讨论，直到达成一致或轮数用完。", "A question ends with the answer. Here each reply wakes the others, and the number of rounds is limited.": "提问得到答复就结束；对话中每次回复都会唤醒其他人，轮数有上限。",
  "Everybody in a zone has to know it for a while.": "在一段时间内，分区的所有人都需要知道。", "A note reaches those who are there. This also reaches whoever joins before it ends.": "留言只送达当前成员；公告在有效期内也会送达新加入的成员。",
  "Something is settled, and the readers act on it from now on.": "一件事已经确定，收件人今后照此执行。", "A result says what was done, a decision what holds. In a thread the latest decision holds.": "结果说明做了什么，决定说明以什么为准；同一讨论中以最新的决定为准。",
  "What came out of a piece of work, and how one knows.": "一项工作的结果及依据。", "A note mentions something in passing. A result goes to whoever leads the zone and stays with the task.": "留言只是顺带一提；结果会发给分区负责人，并保留在任务中。"
});

/** What a person writes himself, in the order in which he needs it. Answers come from the message that they belong to, notices from the hub, results from whoever did the work. */
const ORDER = ["note", "question", "vote", "approval", "relay", "dialogue", "announcement", "decision"], OTHERS = ["answer", "notice", "result"];
const TASK_BUILTINS = new Set(["build", "decision", "design", "docs", "fix", "module", "repair", "request", "research", "task", "test", "verify"]);
/** A request isn't a message, but it is written in the same place: one says what one wants, and to whom it goes is not one's concern. */
const REQUEST = { id: "order", title: "Request", about: "A wish of yours, or a whole list of them.", differs: "The lead reads it, plans the work and gives it out; you see here how far each point is.", verb: "order", form: { fields: [], options: [] } };
const VERBS = { decision: "decide" };

/** All types of messages (and non-abstract custom task types) that somebody may write, own ones after the built-in ones. */
export function kinds() {
  const rows = typesOf("message"), at = (id) => ORDER.indexOf(id);
  const known = rows.length ? rows : ORDER.map((id) => ({ id, name: "message/" + id, title: id.replace(/^./, (c) => c.toUpperCase()) }));
  const customTasks = typesOf("task").filter((one) => !one.abstract && !TASK_BUILTINS.has(one.id)).map((one) => ({ ...one, id: "task/" + one.id, taskType: one.id, isTask: true, isOwn: true, verb: "task.add" }));
  return [REQUEST, ...known.filter(({ id, aside }) => !aside && !OTHERS.includes(id)).map((one) => ({ ...one, isOwn: at(one.id) < 0 })).sort((a, b) => a.isOwn - b.isOwn || at(a.id) - at(b.id)), ...customTasks];
}
export const nameOfKind = (one) => titled(one, one.taskType ?? one.id);
export const saysOfKind = (one) => [one.about, one.differs].filter(Boolean).map(translated);
/** Everything about one of them: its fields, what may be given with a single message, and what an answer to it carries. It is asked for as soon as somebody chooses it. */
export function kindAt(id) {
  if (id === "order") return REQUEST;
  if (id.startsWith("task/")) {
    const { data, error } = use("kind " + id, "type", { type: id }, { every: 60_000 });
    return { id, taskType: id.slice(5), isTask: true, verb: "task.add", ...data, error };
  }
  const { data, error } = use("kind " + id, "type", { type: "message/" + id }, { every: 60_000 });
  return { id, verb: VERBS[id] ?? "send", ...data, error };
}
/** The fields of an answer, as the type of what is answered says them. */
export const replyFields = (kind) => Object.entries(kind.rules?.reply?.value ?? {}).map(([name, { type, ...one }]) => ({ name, kind: type, ...one }));
/** The fields that a form for this type shows. What the sender recommends is one of the choices that an answer has; where an answer has none, he may suggest one in words; and a reason needs a recommendation. */
export function writtenFields(kind, data) {
  const choice = replyFields(kind).find(({ name }) => name === "choice"), choices = choice?.of ? data[choice.of] ?? [] : choice?.choices;
  return (kind.form?.fields ?? []).flatMap((one) => {
    if (one.name === "recommend") return choices?.length ? [{ ...one, kind: "one", choices, of: undefined }] : [];
    if (one.name === "because") return choices?.length && data.recommend ? [one] : [];
    return one.name === "propose" && choices ? [] : [one];
  });
}
