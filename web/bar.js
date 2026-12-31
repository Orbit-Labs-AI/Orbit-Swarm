import { again, confirmTouch, forget, offer, takeBack, waiting, withdraw } from "./act.js";
import { doneWith, wishOf } from "./deeds.js";
import { h } from "./dom.js";
import { reload, shutSince } from "./gate.js";
import { isAtRisk, isLasting, leftOver } from "./keep.js";
import { LIMITS } from "./limits.js";
import { blank, hrefOf } from "./parts.js";
import { choose } from "./route.js";
import { learn, t } from "./say.js";
import { changed, connect, isPast, lastHeard, now, state } from "./store.js";
import { nameOf } from "./tell.js";
import { clock, listing, some, when } from "./words.js";

learn({
  "It was last there at {when}.": "上次连接：{when}。", "The page opens by itself as soon as it is back.": "恢复连接后页面会自动打开。",
  "Cut off. You see what was there at {clock}.": "连接已断开，当前显示{clock}的内容。", "Connect now": "立即重连", "# act waits": "{n}条等待发出", "# acts wait": "{n}条等待发出",
  "This browser can't keep what you write: closing the page loses what isn't sent yet.": "此浏览器无法保存你写的内容，关闭页面会丢失尚未发出的部分。", "Your sign-in has run out. Open the page with a new link; what you have written stays here.": "登录已过期。请用新的链接打开页面，已写的内容会保留。",
  "Waits to be sent: {what}": "等待发出：{what}", Undo: "撤销", "Not done: {what}": "未执行：{what}", "This may have happened: {what}": "可能已经执行：{what}", "Not sent for a day: {what}": "已超过一天没有发出：{what}",
  "Look first": "先查看", "It is settled": "已确认", "Do it again": "重新执行", "Send it": "仍然发出", "Leave it": "不再发出", "Good": "知道了", "Confirm with passkey to send": "使用通行密钥确认并发送", "Passkey confirmation needed: {what}": "需要通行密钥确认：{what}",
  "A new version is ready. It opens when you have finished writing.": "新版本已就绪，写完后自动载入。", "Open it now": "立即载入", "This page is older than the server, and loading it again has not helped.": "页面版本比服务器旧，重新载入后仍未更新。",
  "The server has too much to do just now. What is missing here comes by itself.": "服务器正忙，缺少的内容稍后会自动出现。",
  "There is no line to the server. The page opens by itself as soon as there is one.": "连不上服务器，恢复连接后页面会自动打开。", "There is no line to the server; the last one was at {when}. The page opens by itself as soon as there is one.": "连不上服务器，上次连接是{when}。恢复连接后页面会自动打开。",
  "You may not do this here.": "你在这里没有这项权限。", "This needs a person at a terminal.": "需要本人在终端确认。", "It has changed since you saw it.": "内容在你查看之后已经变化。", "It is no longer there.": "内容已不存在。",
  "It is too large to send.": "内容过大，无法发送。", "There is no space left.": "存储空间已满。", "The hub made a mistake.": "调度服务出错。", "It can't be done as it stands.": "当前状态下无法执行。", "Viewing as {who} (read-only).": "正在以{who}的视角预览（只读）。", "Exit preview": "退出预览"
});

/** What went well and is worth a word, with the way to it: "Sent to 9", Open. It goes by itself. */
let news;
export function tell(words, { name, href } = {}) {
  const own = (news = { words, name, href });
  setTimeout(() => { if (news === own) { news = undefined; changed(); } }, LIMITS.undo);
  changed();
}

learn({
  "The board does not answer": "看板没有响应", "Nothing is open to you here": "这里没有可以查看的内容", "No zone of this board is open to you now. Sign in with a link of your own, or ask whoever runs it.": "目前没有对你开放的分区。请用自己的链接登录，或联系看板管理者。", "Try again": "重试",
  "The server of {by} can't be reached": "暂时连不上{by}的服务器", "The server of {by} can't be reached. You see what was there at {clock}.": "暂时连不上{by}的服务器，当前显示{clock}的内容。",
  "{by} still has to let this device in": "等待{by}放行这台设备", "Tell {by} the six digits that stand in your terminal. The page opens by itself as soon as they have been compared.": "请把终端里显示的六位数告诉{by}。核对无误后，页面会自动打开。",
  "{by} has ended your access": "{by}已收回你的访问权限", "{by} has ended the access of this device": "{by}已收回这台设备的访问权限", "since {when}": "{when}起", "reason: {why}": "原因：{why}", "The agents, sign-ins and files on this computer are still there. To come back, ask {by} for a new invitation.": "这台电脑上的 Agent、登录和文件都还在。想再加入，请向{by}要一份新的邀请。",
});
/** A gap is no cut: a phone ends the line of every page that one leaves, and loses it in every tunnel. So long somebody has to look at the page without one, and see its tries fail, until that is worth a word; a page that is still empty has nothing else to say. What he has pressed himself is told of sooner. */
const EMPTY = 600, SLOW = 2500;
let waking = 0;
const wake = (at) => { clearTimeout(waking); waking = setTimeout(changed, Math.max(0, at - Date.now()) + 20); };
/** Since when there has been no line, by the clock of the hub, once that is worth a word. It is said then, also when nothing else happens. */
export function cutSince() {
  const { live, lost, trying, ready, skew } = state;
  if (live || isPast() || !lost || !trying?.failed || document.hidden) return undefined;
  const due = trying.since + (ready ? LIMITS.gap : EMPTY);
  return Date.now() < due ? void wake(due) : lost + skew;
}
/** Why something was refused, where the hub gave no words of its own: it does in the language of the reader, but not to an act of an earlier visit. */
const WHY = { right: "You may not do this here.", person: "This needs a person at a terminal.", clash: "It has changed since you saw it.", missing: "It is no longer there.", large: "It is too large to send.", full: "There is no space left.", broken: "The hub made a mistake." };
export const whyNot = ({ error, reply }) => (reply?.status >= 500 ? t(WHY.broken) : reply?.say) || t(WHY[error] ?? "It can't be done as it stands.");

const line = (key, words, ...deeds) => h("div", { key, class: "bar-line" }, h("p", null, words), deeds.map(([name, act, more]) => h("button", { key: name, type: "button", class: "button", onclick: act, ...more }, t(name))));
/** Whoever is writing isn't interrupted: words in a field, or an open window. */
export const isWriting = () => isAtRisk() || Boolean(document.querySelector("dialog[open]")) || Boolean(document.activeElement?.matches?.("input, textarea") && document.activeElement.value);
let ends = 0;

/** What has to be said although nobody asked: the line is cut, something waits or was refused, something can still be taken back. It lies over the page and moves nothing. */
export function bar() {
  if (!state.ready) return null;
  if (state.isOld && !isWriting() && reload()) return null;
  const all = waiting(), kept = all.filter((one) => one.state === "kept"), refused = all.findLast((one) => one.state === "refused"), unsure = all.find((one) => one.state === "unsure"), at = now();
  const cut = cutSince(), touchKept = kept.find((one) => one.needsTouch), plainKept = kept.filter((one) => !one.needsTouch), slow = plainKept.find((one) => at - one.at > SLOW);
  if (cut === undefined && !slow && plainKept.length) wake(plainKept[0].at - state.skew + SLOW);
  const lines = [];
  if (state.who?.as) lines.push(line("preview", t("Viewing as {who} (read-only).", { who: state.who.as }), ["Exit preview", () => choose({ as: undefined })]));
  if (state.isOut) lines.push(line("out", t("Your sign-in has run out. Open the page with a new link; what you have written stays here.")));
  else if (cut) lines.push(line("cut", [state.line ? t("The server of {by} can't be reached. You see what was there at {clock}.", { by: host(), clock: clock(cut) }) : t("Cut off. You see what was there at {clock}.", { clock: clock(cut) }), kept.length > 0 && " " + some(kept.length, "act waits", "acts wait")], ["Connect now", connect]));
  else if (shutSince()?.isBusy && Date.now() - shutSince().since > SLOW) lines.push(line("busy", t("The server has too much to do just now. What is missing here comes by itself.")));
  else if (touchKept) lines.push(line("touch " + touchKept.key, [t("Passkey confirmation needed: {what}", { what: wishOf(touchKept) }), touchKept.reply?.say ? " " + touchKept.reply.say : null], ["Confirm with passkey to send", () => void confirmTouch(touchKept.key)], ["Leave it", () => void forget(touchKept.key)]));
  else if (slow) lines.push(line("slow", plainKept.length > 1 ? some(plainKept.length, "act waits", "acts wait") : t("Waits to be sent: {what}", { what: wishOf(slow) })));
  if (isAtRisk() || (!isLasting() && kept.length)) lines.push(line("risk", t("This browser can't keep what you write: closing the page loses what isn't sent yet.")));
  if (unsure) {
    const isLate = unsure.error === "late", what = wishOf(unsure), see = !isLate && unsure.ref && h("a", { key: "see", class: "button", href: hrefOf(unsure.ref) }, t("Look first"));
    const own = line("unsure", t(isLate ? "Not sent for a day: {what}" : "This may have happened: {what}", { what }), [isLate ? "Leave it" : "It is settled", () => void forget(unsure.key)], [isLate ? "Send it" : "Do it again", () => void again(unsure.key)]);
    own.children.splice(1, 0, ...[see].filter(Boolean));
    lines.push(own);
  }
  if (refused) lines.push(line("refused", [h("b", null, t("Not done: {what}", { what: wishOf(refused) })), " ", whyNot(refused)], ["Good", () => void forget(refused.key)]));
  if (offer && offer.until > at && !document.querySelector(`[data-undo="${CSS.escape(offer.act.more.ref ?? "")}"]`)) { // where the thing itself still offers it, the bar needn't
    if (ends !== offer.until) { ends = offer.until; setTimeout(changed, offer.until - at + 20); }
    lines.push(line("undo " + offer.key, doneWith(offer), ["Undo", () => void takeBack(), { class: "button undo", style: "--left: " + Math.min(LIMITS.undo, offer.until - at) + "ms" }]));
  }
  if (news) lines.push(h("div", { key: "news", class: "bar-line" }, h("p", null, news.words), news.href ? h("a", { class: "button", href: news.href, onclick: () => { news = undefined; } }, t(news.name)) : null));
  if (state.isOld) lines.push(line("new", t(isWriting() ? "A new version is ready. It opens when you have finished writing." : "This page is older than the server, and loading it again has not helped."), ["Open it now", () => reload({ isWished: true })]));
  return lines.length ? h("div", { class: "toast", key: "toast", role: "status" }, lines.slice(0, 3)) : null;
}
/** Who runs the board that this one has joined. */
const host = () => nameOf(state.line.by ?? "user");
/** What stands in place of the board as long as the hub gives none: why, what follows from it, and what one can do. */
export function standstill() {
  const { line: joined, isShut } = state, by = joined && host(), again = h("button", { type: "button", class: "button strong", onclick: connect }, t("Try again"));
  if (joined?.state === "cut") return blank(t(joined.device ? "{by} has ended the access of this device" : "{by} has ended your access", { by }), [listing([joined.since && t("since {when}", { when: when(joined.since) }), joined.why && t("reason: {why}", { why: t(joined.why) })]), h("br"), t("The agents, sign-ins and files on this computer are still there. To come back, ask {by} for a new invitation.", { by })], again);
  if (joined?.state === "waits") return blank(t("{by} still has to let this device in", { by }), t("Tell {by} the six digits that stand in your terminal. The page opens by itself as soon as they have been compared.", { by }), again);
  if (isShut) return blank("Nothing is open to you here", t("No zone of this board is open to you now. Sign in with a link of your own, or ask whoever runs it."), again);
  return state.failed && cutSince() ? blank(joined ? t("The server of {by} can't be reached", { by }) : "The board does not answer", cutOff({ isNamed: Boolean(joined) }), again) : undefined;
}
/** What a page says that opened without a line, no more than its heading leaves open: ISNAMED is one that says already who can't be reached. What was sent before still goes out, once the hub knows again who looks. */
let left;
export function cutOff({ isNamed = false } = {}) {
  if (!state.isCut) return state.failed;
  if (left === undefined) { left = 0; void leftOver().then((n) => { left = n; changed(); }); }
  const heard = lastHeard();
  if (isNamed) return [heard && t("It was last there at {when}.", { when: when(heard) }) + " ", t("The page opens by itself as soon as it is back."), left > 0 && " " + some(left, "act waits", "acts wait")];
  return [heard ? t("There is no line to the server; the last one was at {when}. The page opens by itself as soon as there is one.", { when: when(heard) }) : t("There is no line to the server. The page opens by itself as soon as there is one."), left > 0 && " " + some(left, "act waits", "acts wait")];
}
/** Escape puts away what can still be taken back, once it was read. */
export const hush = () => { if (!offer) return false; withdraw(); return true; };
