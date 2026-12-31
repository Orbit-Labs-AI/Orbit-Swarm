import { act, may } from "./act.js";
import { tell } from "./bar.js";
import { DEEDS, does, press, sure, WHY } from "./deeds.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { learn, t, translated } from "./say.js";
import { ask, now, use } from "./store.js";
import { go, nameOf } from "./tell.js";
import { count, listing, machineName, some, when } from "./words.js";

learn({
  "It should have been stopped": "应当拦下", "Marking it": "正在标记", "Marked “{name}”": "已标记“{name}”", "Mark it as missed": "标为漏拦", "The check learns from it. Whoever has read the text goes on knowing it.": "检查会据此改进。已经读过的人仍然知道内容。", "Take back what came of it": "连同影响一起收回",
  "Nobody has read it so far.": "目前还没有人读过。", "{who} have read it": "{who}读过", "{who} wrote something else afterwards": "{who}读后写过别的内容", "{who} did something beyond this machine afterwards": "{who}读后做过对外操作", "{who} passed words of it on": "{who}转述过其中的内容", "Not all of it could be followed.": "未能查到全部去向。", "{machine} was not reached": "联系不上{machine}",
  "Take back what came of “{name}”": "收回“{name}”及其影响", "Take it back": "收回", "Taking it back": "正在收回", "It is being taken back; a report follows in the library.": "正在收回，完成后资料库中会有报告。", "Each step is checked again before it is done, and what somebody has changed since is asked first.": "每一步执行前都会再次核对；之后又改动过的内容会先询问。",
  "The text itself is withdrawn; whoever hasn't got it never gets it.": "撤回原文，尚未收到的人不会再收到。", "{who} stop, and what they send waits": "停下{who}，它们发出的内容先拦下", "{who} are followed by new sessions that know nothing of it": "由不知情的新会话接替{who}", "# later text is taken back": "撤回之后写下的 {n} 份内容", "# later texts are taken back": "撤回之后写下的 {n} 份内容", "# commit becomes a task that reverts it": "{n} 个提交会成为一项撤销任务", "# commits become a task that reverts them": "{n} 个提交会成为一项撤销任务",
  "# key has to be replaced; you are asked for it": "{n} 个密钥需要更换，会逐一询问你", "# keys have to be replaced; you are asked for each": "{n} 个密钥需要更换，会逐一询问你", "# reader is told": "告知 {n} 名读者", "# readers are told": "告知 {n} 名读者",
  "Taking back #{n}: {done} of {all} steps": "正在收回 #{n}：{done} / {all} 步", "Took back #{n}": "已收回 #{n}", "Not done: {steps}": "未完成：{steps}", Report: "报告",
  "Hold back what it sends": "拦下它发出的内容", "Hold back what “{name}” sends": "拦下“{name}”发出的内容", "Let “{name}” send again": "恢复“{name}”的发送", "Somebody lets it send again": "手动恢复", "Holding it back": "正在设置", "What “{name}” sends waits from now on": "“{name}”发出的内容会先拦下", "Everything it writes waits for somebody to look at it, and its plans stand still. What has gone out stays.": "它写的内容都要先经人查看，定时消息也会暂停；已经发出的不受影响。", Until: "直到", "Let it send again": "不再拦下", "Letting it": "正在恢复", "“{name}” sends as before": "“{name}”已恢复正常发送", "New texts go out again. What waits already still needs a verdict.": "新的内容会照常发出；已经拦下的仍需判断。",
  "What {who} sends waits": "{who}发出的内容先拦下", "since {when}, by {who}": "{when}起，由{who}发起", "until {when}": "{when}自动恢复"
});
const REASON = { ...WHY, about: undefined };
DEEDS["guard.miss"] = { sign: "lock", name: "It should have been stopped", yes: "Mark it as missed", doing: "Marking it", done: "Marked “{name}”", needs: [REASON], sure: "The check learns from it. Whoever has read the text goes on knowing it.", tells: true };
DEEDS["guard.recall"] = { sign: "withdraw", name: "Take it back", doing: "Taking it back", done: "It is being taken back; a report follows in the library." };
DEEDS["guard.hold"] = { sign: "lock", name: "Hold back what it sends", wish: "Hold back what “{name}” sends", tells: true, doing: "Holding it back", done: "What “{name}” sends waits from now on", needs: [REASON, { name: "ends", kind: "span", zh: "直到", empty: "Somebody lets it send again", max: 30 * 86_400_000 }], sure: "Everything it writes waits for somebody to look at it, and its plans stand still. What has gone out stays." };
DEEDS["guard.free"] = { sign: "tick", name: "Let it send again", wish: "Let “{name}” send again", doing: "Letting it", done: "“{name}” sends as before", needs: [REASON], sure: "New texts go out again. What waits already still needs a verdict.", tells: true };

const names = (list) => listing(list.map(({ name }) => nameOf(name)));
/** Who has read a text and what came of it, the gravest first. A name stands only once, with the gravest that is known of it. */
function cameOf({ copied = [], far = [], wrote = [], read = [], missing = [], truncated }) {
  const facts = [[copied, "{who} passed words of it on"], [far, "{who} did something beyond this machine afterwards"], [wrote, "{who} wrote something else afterwards"], [read, "{who} have read it"]].filter(([list]) => list.length).map(([list, words]) => t(words, { who: names(list) }));
  return [...(facts.length ? facts : [t("Nobody has read it so far.")]), ...missing.map((id) => t("{machine} was not reached", { machine: machineName(id) })), ...(truncated ? [t("Not all of it could be followed.")] : [])];
}
/** What a recall would do, as the hub has worked it out: one sentence for each kind of step. */
function stepsOf({ copied = [], far = [], wrote = [], read = [], missing = [], truncated }) {
  const stopped = [...copied, ...far], writes = stopped.flatMap((one) => one.writes ?? []), commits = new Set(writes.flatMap((one) => one.commits ?? [])).size, keys = writes.filter((one) => one.secret).length, later = writes.filter((one) => !one.commits?.length && !one.secret && !one.far).length, readers = stopped.length + wrote.length + read.length;
  return [t("The text itself is withdrawn; whoever hasn't got it never gets it."), stopped.length > 0 && t("{who} stop, and what they send waits", { who: names(stopped) }), later > 0 && some(later, "later text is taken back", "later texts are taken back"), commits > 0 && some(commits, "commit becomes a task that reverts it", "commits become a task that reverts them"),
    keys > 0 && some(keys, "key has to be replaced; you are asked for it", "keys have to be replaced; you are asked for each"), stopped.length > 0 && t("{who} are followed by new sessions that know nothing of it", { who: names(stopped) }), readers > 0 && some(readers, "reader is told", "readers are told"), ...missing.map((id) => t("{machine} was not reached", { machine: machineName(id) })), truncated && t("Not all of it could be followed.")].filter(Boolean);
}
/** Says of a message that went out that it should have been stopped: with who has read it and what came of it, and the way to take all of that back. */
export async function openMissed({ id, zone }, name) {
  const args = { id: String(id) }, on = { ref: "message/" + id, name, zone }, reach = await ask("guard.trace", args, { fresh: true });
  await press("guard.miss", args, { ...on, facts: cameOf(reach), instead: { name: t("Take back what came of it"), act: () => void takeBack(args, on) } });
}
/** A recall begins with its preview, and only exactly what somebody has seen there is confirmed. */
async function takeBack(args, on) {
  const { reply } = await act("guard.recall", { ...args, why: "preview" }, on);
  if (!reply?.review) return;
  const given = await sure({ title: t("Take back what came of “{name}”", { name: on.name }), text: t("Each step is checked again before it is done, and what somebody has changed since is asked first."), facts: stepsOf(reply), needs: [REASON], yes: t("Take it back") });
  if (given && ["done", "sent", "given"].includes((await act("guard.recall", { ...args, ...given, yes: true, review: reply.review }, on)).state)) tell(t("It is being taken back; a report follows in the library."));
}

const sources = (zone) => (may("guard.hold", zone) ? use("held sources", "guard.holds").data ?? [] : []);
/** Holds back whatever a sender writes from now on, or lets it go again. */
export function holdDeed(name, zone, more) {
  const isHeld = sources(zone).some(({ who }) => who === name);
  return does(isHeld ? "guard.free" : "guard.hold", { who: name }, { ref: "source/" + name, name: nameOf(name), zone, ...more });
}
const line = (key, sign, title, facts, ...acts) => h("div", { key, class: "halt" }, icon(sign), h("p", null, h("b", null, title), h("span", null, facts)), acts);
/** What holds beyond single cases, above them: senders whose texts all wait, and recalls that are under way or ended within a day. */
export function standing(zone) {
  const recalls = (use("recalls", "guard.recalls", {}, { every: 5000 }).data ?? []).filter((one) => one.state === "open" || now() - one.closed < 86_400_000);
  const rows = [
    ...sources(zone).map((one) => line("source " + one.who, "lock", t("What {who} sends waits", { who: nameOf(one.who) }), listing([translated(one.why), t("since {when}, by {who}", { when: when(one.at, now()), who: nameOf(one.by) }), one.ends && t("until {when}", { when: when(one.ends, now()) })]), holdDeed(one.who, one.zone, { word: true }))),
    ...recalls.map((one) => { const n = one.thing.split(":")[1], failed = one.steps.filter((step) => step.state === "failed"), done = one.steps.filter((step) => ["done", "disposed"].includes(step.state)).length; return line("recall " + one.id, "withdraw", one.state === "open" ? t("Taking back #{n}: {done} of {all} steps", { n, done: count(done), all: count(one.steps.length) }) : t("Took back #{n}", { n }), listing([translated(one.why), failed.length > 0 && t("Not done: {steps}", { steps: listing(failed.map((step) => step.why ?? step.action)) })]), one.report && go("artifact/" + encodeURIComponent(one.report), t("Report"))); })
  ];
  return rows.length ? h("div", { class: "halts standing", key: "standing" }, rows) : null;
}
