import { act, forget, may, mayAct, pending } from "./act.js";
import { askOf } from "./ask.js";
import { choice } from "./choice.js";
import { deed, deeds } from "./deed.js";
import { DEEDS, press, sentences, sure } from "./deeds.js";
import { h } from "./dom.js";
import { field, isWrong, show } from "./form.js";
import "./log-words.js";
import { ofHub as hubSaid, refusal } from "./hub-words.js";
import { decide as settleDraft, draftAt, write } from "./keep.js";
import { zoneName } from "./parts.js";
import { ADDS, NAMES, RIGHTS } from "./rights.js";
import { heard, language, learn, t, translated, worded } from "./say.js";
import { changed, now, state, taskAt, use } from "./store.js";
import { nameOf, titleOf } from "./tell.js";
import { typesOf } from "./types.js";
import { clock, count, listing, money, some, when } from "./words.js";
import { endOf, stopped } from "./cases.js";

learn({
  Approve: "批准", "Don't approve": "不批准", Recommended: "推荐", "because {why}": "因为{why}", "{who} recommends the same.": "{who}也推荐这一项。", "{who} recommends “{choice}”: {why}": "{who}推荐“{choice}”：{why}", "Add a word, or write your own answer": "可补充说明，或直接写你的答复", "Your answer": "你的答复", "A reason, if you like": "可以附上理由", "What do you want to know first?": "你想先了解什么？",
  "Confirm with a passkey when you send. The first time, your browser will ask you to create one.": "发送时请用通行密钥确认。第一次使用时，浏览器会请你先创建通行密钥。",
  "Send answer": "发送答复", "You decide": "你来定", "Ask back": "反问", Later: "稍后", "Pass on": "转给别人", "Not for me": "不归我定", "All as recommended": "全部按推荐", "Ask {who}": "问{who}", "Sending…": "正在发送…", Back: "返回",
  "in an hour": "1 小时后", "this evening, {clock}": "今天 {clock}", "tomorrow, {clock}": "明天 {clock}", "in a week": "一周后",
  Accept: "通过", "Send back {points}": "退回 {points}", "# point": "{n} 条", "# points": "{n} 条", "Send this back": "退回这条", "What is missing?": "说明缺什么", "Send back": "退回",
  "Price unknown": "价格未知", "Difference: {what}": "与原需求差异：{what}", "judged by {who}": "由{who}检验", "Decided without you": "未等你就已决定",
  "nobody answered in time": "没有及时答复", "by a rule of yours": "按你的规则", "by your deputy": "由代你的人决定", "by whoever leads there": "由负责人决定",
  Done: "已完成", "It can't be done": "无法完成", "Stuck at step {n}": "第 {n} 步卡住了", "What happened instead?": "实际情况是什么？", "I'm stuck here": "这一步遇到问题", "Report it": "提交情况", "{done} of {all} steps": "已完成 {done} / {all} 步", "What you should see": "应看到", "If not": "否则", "Copy command": "复制命令", Copied: "已复制", "Select the command to copy it": "请选中命令后复制",
  "Say yes": "同意", "Say no": "不同意", "Allow once": "允许这一次", "Allow for this session": "本次会话内允许", "Allow it": "允许", "Don't allow it": "不允许", "Raise it": "追加预算", "That is enough": "到此为止，验收现有结果", "Stop the work": "停止这项工作", "Try again": "重试", "Skip it": "跳过", "Answer the same way from now on when it is exactly the same": "以后完全相同的请求都这样处理",
  "What it does": "执行内容", "On what": "对象", "What for": "目的", "Choose one, or write an answer.": "请选择一项，或写下答复。", "Write what you want to know.": "请写下你想了解的内容。",
  "Your answer could not take effect: {why}": "你的答复未能生效：{why}", "You have answered this before: {answer}.": "你之前答复过同样的问题：{answer}。", "{who} has answered this before: {answer}.": "{who}之前答复过同样的问题：{answer}。", "It is asked again because {why}": "再次提问的原因：{why}",
  "The question has changed since you began. Look at it again before you send.": "你开始填写之后，问题有改动，请再看一遍再发送。", "I have seen it": "已看过",
  "Put it right": "更正", "Send the new answer": "发送新答复", "{n} people must agree on the new answer before it takes effect.": "需要 {n} 个人同意后，新答复才会生效。",
  "What you say now replaces the first answer. Whoever has begun already hears of it before the next step.": "新的答复会取代之前的答复；已经开始的 Agent 会在下一步之前收到。",
  "What has already run is reported, and any permission kept from this decision ends.": "已经执行的内容会如实报告，这次决定留下的长期许可会立即失效。",
  "The released text is withdrawn, and everyone who read it is listed.": "已放行的文本会被撤回，并列出读过它的人。",
  "The request opens again to carry out the new answer.": "请求会重新打开，按新的答复继续。", "Tasks that could start: {tasks}": "因此可以开始的任务：{tasks}",
  "Without an answer by {when} the recommended choice is taken; it can still be turned round afterwards.": "{when}前没有答复，会按推荐执行；之后仍可以更正。", "Without an answer by {when} it counts as no.": "{when}前没有答复，视为不同意。", "Without an answer by {when} it is dropped.": "{when}前没有答复就不再继续。", "It waits for you, without a time.": "没有期限，会一直等你。",
  "Another window has other words here: “{text}”": "另一个窗口在这里写了不同的内容：“{text}”", "Take those": "使用那份", "Keep mine": "保留当前内容", "Pass it on": "转给别人", "Passing it on": "正在转交", "Passed “{name}” on": "已转交“{name}”", "To whom": "转给谁"
});
DEEDS.settle = { sign: "tick", name: "Send answer", doing: "Sending…", done: "Answered “{name}”" };
DEEDS["notice.later"] = { sign: "clock", name: "Later", doing: "Putting it off", done: "“{name}” comes back later" };
DEEDS["notice.back"] = { sign: "forward", name: "Ask back", doing: "Sending…", done: "Asked back about “{name}”" };
DEEDS["notice.pass"] = { sign: "forward", name: "Pass it on", doing: "Passing it on", done: "Passed “{name}” on", needs: [{ name: "to", kind: "person", must: true, zh: "转给谁" }, { name: "why", kind: "text", max: 200, zh: "原因" }] };
learn({ "Putting it off": "正在推迟", "“{name}” comes back later": "“{name}”已推迟", "Asked back about “{name}”": "已就“{name}”反问", "Answered “{name}”": "已答复“{name}”", "Undo the answer to “{name}”": "撤销对“{name}”的答复" });

learn({
  "Three more rounds": "再试三轮", "It goes on with what the last tests have shown.": "带着最近几次测试的结论继续。", "Take it as it is": "按现状接受", "It counts as done, and whatever waits for it can begin.": "视为完成，等它的任务可以开始。",
  "Change what it has to do": "修改要求", "Write below what holds from now on; the work goes on with that.": "在下面写明新的要求，工作按它继续。", "Give it up": "放弃这个任务", "Nobody works on it any more; what has landed stays.": "不再有人处理，已合入的内容保留。",
  "Write what is to change.": "请写明要改什么。", "Leave this account out": "暂不使用这个账户", "The program says no more about it.": "程序没有提供更多信息。", "What it wants to run can only be seen on its own machine.": "它要执行的内容只能在所在的机器上查看。", "What it asks for comes as soon as there is a line again.": "请求内容要等连接恢复后显示。"
});
/** The choices that the types of the hub bring along, with what follows from each; a question of an agent has its own. What needs words is done with them. */
const CHOICES = {
  stuck: { again: ["Three more rounds", "It goes on with what the last tests have shown."], accept: ["Take it as it is", "It counts as done, and whatever waits for it can begin."], change: ["Change what it has to do", "Write below what holds from now on; the work goes on with that."], drop: ["Give it up", "Nobody works on it any more; what has landed stays."] }
}, NEEDS_WORDS = { change: "Write what is to change." };
/** An option without words of its own is called by its key, and yes and no read like the buttons of an approval. */
const BY_KEY = { yes: "Approve", no: "Don't approve" };
export const choicesOf = (n) => (n.options?.length ? n.options.map((one) => (access(n)[one.key] ? { ...one, text: access(n)[one.key] } : one.text === one.key && BY_KEY[one.key] ? { ...one, text: t(BY_KEY[one.key]) } : one)) : Object.entries(CHOICES[n.type] ?? {}).filter(([key]) => wants(n, key)).map(([key, [text, then]]) => ({ key, text: t(text), then: t(then) })));
/** What the hub says stands in the language of the page, with the names of its zones; what an agent has written stays as it is. */
const said = (n, text) => (n.by === "hub" ? ofHub(text) : worded(text));
function ofHub(text) {
  const own = translated(text), { say, values } = (own === text && heard(text)) || {};
  return say ? t(say, { ...values, ...(values.zone && { zone: zoneName(values.zone) }) }) : own;
}
learn({
  "{who} asks for the right “{right}” in {zone}": "{who}申请{zone}的“{right}”权限", "With it {who} can {what}.": "获准后，{who}可以{what}。", "the whole swarm": "整个 Swarm", "Review the completed work": "请验收刚完成的工作", "Review {what}": "请验收{what}",
  "{label} ({what}); no agent program is signed in to repair it automatically, so check it yourself or run swarm connect.": "{label}（{what}），当前未登录任何 Agent 程序，无法自动修复，请自行排查或运行 swarm connect 接入。",
  "{label}; no agent program is signed in to repair it automatically, so check it yourself or run swarm connect.": "{label}，当前未登录任何 Agent 程序，无法自动修复，请自行排查或运行 swarm connect 接入。",
  "The public TLS certificate needs attention ({what}); inspect and renew the certificate.": "对外 TLS 证书需要处理（{what}），请检查并更新证书。",
  "The public TLS certificate needs attention; inspect and renew the certificate.": "对外 TLS 证书异常或即将到期，请检查并更新证书。",
  "Repeated external checks of the public address failed ({what}); check the server address, reverse proxy, or tunnel.": "公网地址连续外部检测失败（{what}），请检查服务器地址、反向代理或隧道连接。",
  "Repeated external checks of the public address failed; check the server address, reverse proxy, or tunnel.": "公网地址连续外部检测失败，请检查服务器地址、反向代理或隧道连接。",
  "{label} ({what}); please inspect and resolve this.": "{label}（{what}），请人工排查处理。",
  "{label}; please inspect and resolve this.": "{label}，请人工排查处理。",
  "Confirm Done once resolved, or run swarm connect to sign in an agent program.": "处理完成后点击完成，或运行 swarm connect 接入 Agent 后重试。",
  "Confirm Done after renewing the certificate, or wait for the next check to recover.": "更新证书后点击完成，或等待下次外部检测自动恢复。",
  "The trouble and notice close automatically once reachable, or confirm Done to recheck.": "恢复后故障与通知会自动关闭，也可点击完成立即重试。",
  "After your confirmation the paused work will be tried again.": "确认后会重试暂停的工作。",
  "Unread messages will pass to the new lead.": "接任后，未读消息会自动转交。"
});
/** Somebody asks for a right. The hub wrote that in the language which the board had just then, so it is said anew from what the notice knows, with what follows from a yes. */
function access({ type, zone, data: { who, right } = {} }) {
  const level = RIGHTS.indexOf(right);
  if (type !== "access" || !who || level < 1) return {};
  const values = { who: nameOf(who), right: t(NAMES[level]), zone: !zone || zone === "*" ? t("the whole swarm") : zoneName(zone), what: t(ADDS[level]) };
  return { title: t("{who} asks for the right “{right}” in {zone}", values), why: t("With it {who} can {what}.", values), allow: t("Allow it"), refuse: t("Don't allow it") };
}
/** What the hub wrote out of the words that the type of a notice has in both languages is written again in the language of the page. */
const filled = (text, { data = {} }) => text?.replace(/\{([\w.-]+)\}/g, (_, name) => data[name] ?? "");
function finishedTitle(n) {
  if (n.type !== "finished" || typeof n.title !== "string") return undefined;
  const lang = language(), req = n.data?.request && taskAt(n.data.request);
  if (lang === "zh" && n.title.startsWith("Review ")) {
    const rest = n.title.slice(7);
    if (rest === "the completed work") return t("Review the completed work");
    const subject = req?.zh || translated(rest);
    return t("Review {what}", { what: (/^[A-Za-z0-9]/.test(subject) ? " " : "") + subject });
  }
  if (lang === "en" && n.title.startsWith("请验收")) {
    const rest = n.title.slice(3).trim();
    if (rest === "刚完成的工作") return t("Review the completed work");
    const subject = (req?.title && !/\p{Script=Han}/u.test(req.title) ? req.title : translated(rest));
    return t("Review {what}", { what: subject });
  }
}
function repairWhat(raw) {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (language() !== "zh") return trimmed.replace(/[.。]+$/, "");
  let text = hubSaid(trimmed);
  if (text === trimmed && !/[.!?。！？]$/.test(trimmed)) {
    const dotted = hubSaid(trimmed + ".");
    if (dotted !== trimmed + ".") text = dotted;
  }
  return text.replace(/[.。]+$/, "");
}
function repairText(n, key) {
  if (n.type !== "repair") return undefined;
  const info = n.repair, lang = language();
  if (info) {
    if (key === "title") return lang === "zh" ? (info.titleZh || n.title) : (info.titleEn || n.title);
    if (key === "why") {
      if (info.whyEn || info.whyZh) return lang === "zh" ? (info.whyZh || n.why) : (info.whyEn || n.why);
      const label = lang === "zh" ? (info.titleZh || n.title) : (info.titleEn || n.title);
      const what = info.what ? repairWhat(info.what) : "";
      const detail = what && what !== label ? what : "";
      if (info.action === "noAgent") {
        return detail
          ? t("{label} ({what}); no agent program is signed in to repair it automatically, so check it yourself or run swarm connect.", { label, what: detail })
          : t("{label}; no agent program is signed in to repair it automatically, so check it yourself or run swarm connect.", { label });
      }
      if (info.code === "front.cert") {
        return detail
          ? t("The public TLS certificate needs attention ({what}); inspect and renew the certificate.", { what: detail })
          : t("The public TLS certificate needs attention; inspect and renew the certificate.");
      }
      if (info.code?.startsWith("front.")) {
        return detail
          ? t("Repeated external checks of the public address failed ({what}); check the server address, reverse proxy, or tunnel.", { what: detail })
          : t("Repeated external checks of the public address failed; check the server address, reverse proxy, or tunnel.");
      }
      return detail
        ? t("{label} ({what}); please inspect and resolve this.", { label, what: detail })
        : t("{label}; please inspect and resolve this.", { label });
    }
  }
  if (key === "why" && lang === "zh" && typeof n.why === "string") {
    return n.why.replace(/（([^（）]+)）/g, (all, inner) => {
      const local = repairWhat(inner);
      return local && local !== inner ? `（${local}）` : all;
    });
  }
}
export function saidIn(n, key) {
  const own = access(n)[key];
  if (own) return own;
  const rep = repairText(n, key);
  if (rep) return rep;
  const says = typesOf("notice").find(({ id }) => id === n.type)?.rules?.says;
  if (says?.[language()] && Object.values(says).some((one) => filled(one[key], n) === n[key])) return filled(says[language()][key], n);
  if (key === "title") { const fin = finishedTitle(n); if (fin) return fin; }
  return said(n, n[key]);
}
/** Who wants the answer: what the hub raises for an agent comes from that agent, and what it raises for itself from nobody. */
export const askerOf = (n) => (n.source?.startsWith("session/") ? n.source.slice(8) : n.by === "hub" ? undefined : n.by);
/** What a notice is called: a request for permission by what the agent wants to do. The hub writes the id of a task where it raises one itself; a person knows it by its name. */
export function headingOf(n) {
  const title = (n.type === "permission" && askOf(n)?.title) || saidIn(n, "title");
  for (const id of [n.data?.task, n.data?.request]) { const task = id && title.includes(id) ? taskAt(id) : undefined; if (task) return title.replace(id, "“" + titleOf(task) + "”"); }
  return title;
}

const idOf = (n) => "N" + n.id, refOf = (n) => "notice/" + n.id;
/** What he asks in place of an answer, and what went wrong with the last try, for the notice that is open. */
const mode = { of: undefined, since: 0, is: "", step: undefined, error: undefined };
const at = (n) => { if (mode.of !== n.id) Object.assign(mode, { of: n.id, since: performance.now(), is: "", step: undefined, error: undefined }); return mode; };
const turn = (n, is, more) => { Object.assign(at(n), { is, error: undefined, ...more }); changed(); if (is) show("notice/" + n.id, "text"); };

/** What somebody has begun to answer. The recommended choice stands there from the beginning, but never for something that gives a right or costs money. */
export function draftOf(n) {
  const draft = draftAt("notice/" + n.id + (n.isAgain ? "/again" : ""), { data: {} });
  if (!draft.at) {
    const { returned: own } = n.isAgain ? {} : n; // what could not take effect stands there as he had written it
    draft.on = { ref: refOf(n), rev: n.rev };
    if (!draft.text) draft.text = own?.text || n.propose || "";
    if (own?.choice) Object.assign(draft.data, { choice: own.choice, isOwn: true });
    else if (n.form === "decide") draft.data.choice ??= n.recommend;
  }
  return draft;
}
const put = (n, draft, change) => { Object.assign(draft, change); at(n).error = undefined; write(draft); changed(); };
const setData = (n, draft, more) => put(n, draft, { data: { ...draft.data, ...more } });

/** Nobody has read a question within this time: a press on it was meant for the one before, which had its button in the same place. */
const UNREAD = 500;
/** What turning the answer round does to the board, before he sends it. */
export function correctionFacts(n) {
  const facts = [], ready = n.did?.ready ?? [];
  if (n.voices > 1) facts.push(t("{n} people must agree on the new answer before it takes effect.", { n: count(n.voices) }));
  if (n.type === "permission") facts.push(t("What has already run is reported, and any permission kept from this decision ends."));
  if (n.type === "held") facts.push(t("The released text is withdrawn, and everyone who read it is listed."));
  if (n.type === "finished" && n.data?.request) facts.push(t("The request opens again to carry out the new answer."));
  if (ready.length) facts.push(t("Tasks that could start: {tasks}", { tasks: ready.map(id => titleOf(taskAt(id) ?? { id, title: id })).join(", ") }));
  return facts;
}
/** Sends an answer: with the revision that he has seen, so that the hub refuses when the question or somebody else was faster. */
async function send(n, draft, answer, more = {}) {
  if (performance.now() - at(n).since < UNREAD) return;
  if (n.isAgain && !more.notmine) {
    const confirmed = await sure({ title: t("Put it right"), text: t("What you say now replaces the first answer. Whoever has begun already hears of it before the next step."), facts: correctionFacts(n), yes: t("Send the new answer") });
    if (!confirmed) return;
  }
  const { state: how, reply, key } = await act("settle", { id: idOf(n), ...(answer && { answer }), rev: draft.on.rev, ...(n.isAgain && { instead: true }), ...more }, { ref: refOf(n), name: headingOf(n), draft, isTold: true, touch: n.proof === "touch" });
  if (how === "refused") { at(n).error = reply.say; if (key) void forget(key); changed(); } else n.sent?.();
}
const wants = (n, what) => !n.may || n.may.includes(what);

const words = (n, draft, { placeholder, rows = 1, isLast }) => h("div", { key: "text", "data-field": "text" }, h("textarea", { id: "notice/" + n.id + "-text", rows, value: draft.text, placeholder: t(placeholder), "aria-label": t(placeholder), oninput: (event) => put(n, draft, { text: event.target.value }),
  onkeydown: (event) => { if (isLast && event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); isLast(); } } }), isWrong(at(n).error, "notice/" + n.id + "-wrong"));

/** The choices with what follows from each. The recommended one says so and why; nobody has to read them all to see it. ISPRESET: it is marked because it is recommended, and a click on it means yes; what he has marked himself another click takes away. */
const options = (n, list, chosen, choose, { recommend, because, name = "choice", isPreset } = {}) => h("div", { class: "options-of", key: "options " + name, role: "radiogroup", "aria-label": headingOf(n) }, list.map((one) => {
  const isOn = one.key === chosen, isBest = one.key === recommend;
  return h("label", { key: one.key, class: "option" + (isOn ? " on" : "") }, h("input", { type: "radio", name: name + n.id, drawn: (node) => { node.checked = isOn; }, onchange: () => choose(one.key), onclick: (event) => { if (isOn && event.detail === 1) choose(isPreset ? one.key : undefined); } }),
    h("span", { class: "option-name" }, h("b", null, said(n, one.text ?? one.key)), isBest && list.length > 1 ? h("em", null, t("Recommended")) : null), one.then ? h("span", { class: "soft" }, said(n, one.then)) : null, isBest && because ? h("span", { class: "soft" }, t("because {why}", { why: said(n, because) })) : null);
}));
function second(n) {
  const { by, recommend, because } = n.second ?? {}, one = n.options?.find(({ key }) => key === recommend);
  return one && h("p", { class: "soft", key: "second" }, recommend === n.recommend ? t("{who} recommends the same.", { who: nameOf(by) }) : t("{who} recommends “{choice}”: {why}", { who: nameOf(by), choice: said(n, one.text), why: worded(because) }));
}
/** What happens if he says nothing. It stands below the buttons, because it decides how soon he has to press one. */
export function silence(n) {
  if (!n.due || n.silence === "wait" || n.form === "read") return n.form === "read" ? null : h("p", { class: "soft", key: "silence" }, t("It waits for you, without a time."));
  const time = { when: when(n.due, now()) };
  return h("p", { class: "soft", key: "silence" }, t(n.silence === "drop" ? "Without an answer by {when} it is dropped." : n.form === "allow" || n.silence === "no" ? "Without an answer by {when} it counts as no." : "Without an answer by {when} the recommended choice is taken; it can still be turned round afterwards.", time));
}

/** The one deed of a form, or yes and no; what else he may do stands behind it. On a phone the deed stays in reach of the thumb, and the others stay where they are. */
const foot = (deed, ...others) => h("footer", { key: "foot" }, h("span", { class: "deed-of" }, deed), h("span", { class: "ways-of" }, others));
const quiet = (name, act, more) => h("button", { key: name, type: "button", class: "button quiet-one", onclick: act, ...more }, t(name));
const others = () => (use("people", "people", {}, { every: 60_000 }).data?.rows ?? []).filter((one) => one.name !== state.who?.person);
/** The hour in the evening and in the morning at which most people look again. */
const atHour = (hour, days = 0) => { const day = new Date(now()); day.setDate(day.getDate() + days); day.setHours(hour, 0, 0, 0); return day; };
function later(n) {
  const evening = atHour(18), morning = atHour(9, 1), times = { hour: new Date(now() + 3_600_000), ...(evening > now() + 3_600_000 && { evening }), morning, week: atHour(9, 7) };
  const names = { hour: "in an hour", evening: t("this evening, {clock}", { clock: clock(evening) }), morning: t("tomorrow, {clock}", { clock: clock(morning) }), week: "in a week" };
  return choice("Later", { "": { name: "Later" }, ...Object.fromEntries(Object.keys(times).map((key) => [key, { name: names[key] }])) }, "", (key) => key && void act("notice.later", { id: idOf(n), when: times[key].getTime() }, { ref: refOf(n), name: headingOf(n) }));
}
/** What else he may do than answer: leave it to who asked, ask back, put it off, hand it on. */
const ways = (n, draft) => [
  n.form === "decide" && wants(n, "yours") && quiet("You decide", () => void send(n, draft, draft.text.trim(), { yours: true })), wants(n, "back") && may("notice.back", n.zone) && quiet("Ask back", () => turn(n, "back")),
  wants(n, "later") && may("notice.later", n.zone) && h("span", { key: "later", class: "later-of" }, later(n)), wants(n, "pass") && may("notice.pass", n.zone) && others().length > 0 && quiet("Pass on", () => void press("notice.pass", { id: idOf(n) }, { ref: refOf(n), name: headingOf(n) })),
  n.form === "decide" && n.type === "question" && quiet("Not for me", () => void send(n, draft, "", { notmine: true }))
];

function askBack(n, _, busy) { // words of their own: what he has begun to answer stays as it is
  const draft = draftAt("notice/" + n.id + "/back", { data: {} }), go = async () => {
    const question = draft.text.trim();
    if (!question) { at(n).error = t("Write what you want to know."); return changed(); }
    const { state: how, reply } = await act("notice.back", { id: idOf(n), question }, { ref: refOf(n), name: headingOf(n), draft, isTold: true });
    if (how === "refused") { at(n).error = reply.say; changed(); } else turn(n, "");
  };
  return [words(n, draft, { placeholder: "What do you want to know first?", isLast: go }), foot(h("button", { type: "button", class: "button strong", disabled: busy, onclick: go }, t("Ask {who}", { who: nameOf(n.by) })), quiet("Back", () => turn(n, "")))];
}

function decide(n, draft, busy) {
  const { data } = draft, parts = n.parts ?? [], picks = data.parts ?? {}, list = choicesOf(n), free = !list.length && !parts.length;
  const go = () => {
    const text = draft.text.trim();
    if (parts.length) { const all = Object.fromEntries(parts.map((one, i) => [one.key ?? i + 1, picks[one.key ?? i + 1] ?? one.recommend])); return Object.values(all).every(Boolean) ? void send(n, draft, text, { point: Object.entries(all).map(([key, value]) => key + "=" + value) }) : (at(n).error = t("Choose one, or write an answer."), changed()); }
    if (!text && (!data.choice || NEEDS_WORDS[data.choice])) { at(n).error = t(NEEDS_WORDS[data.choice] ?? "Choose one, or write an answer."); if (data.choice) show("notice/" + n.id, "text"); return changed(); }
    void send(n, draft, [data.choice, text].filter(Boolean).join(" "));
  };
  return [
    parts.length > 0 ? parts.map((one, i) => { const key = one.key ?? i + 1; return h("section", { key: "part " + key, class: "part-of" }, h("h3", null, said(n, one.title)), one.why && h("p", { class: "soft" }, said(n, one.why)), options(n, one.options ?? [], picks[key] ?? one.recommend, (value) => setData(n, draft, { parts: { ...picks, [key]: value } }), { recommend: one.recommend, because: one.because, name: "part " + key + " " })); })
      : list.length > 0 && options(n, list, data.choice, (value) => setData(n, draft, { choice: value, isOwn: true }), { recommend: n.recommend, because: n.because, isPreset: !data.isOwn }), second(n),
    words(n, draft, { placeholder: free ? "Your answer" : "Add a word, or write your own answer", rows: free ? 3 : 1, isLast: go }),
    foot(h("button", { type: "button", class: "button strong", disabled: busy, "aria-busy": busy ? "true" : null, onclick: go }, t(busy ? "Sending…" : parts.length > 0 && !Object.keys(picks).length ? "All as recommended" : "Send answer")), ways(n, draft)), silence(n)
  ];
}

/** The words for the choices that the types of the hub bring along. Yes and no have the same size, and neither is chosen beforehand: a slip costs most here. */
const ALLOWS = { yes: "Say yes", no: "Don't allow it", once: "Allow once", session: "Allow for this session", retry: "Try again", more: "Raise it", enough: "That is enough", stop: "Stop the work", pass: "Let it through", drop: "Keep it back" }, YES = new Set(["yes", "once", "session"]), OTHERS = { accept: "Accept", back: "Send back", done: "Done", cant: "It can't be done", skip: "Leave this account out", yours: "You decide", notmine: "Not for me" }, ASIDE = new Set(["yours", "later", "back", "pass", "keep", "seen", "below"]);
/** The answer KEY in the words of the button that gives it. */
export function saidAs(n, key) {
  const one = choicesOf(n).find((own) => own.key === key);
  return one ? said(n, one.text) : key && t(ALLOWS[key] ?? OTHERS[key] ?? key);
}
/** What he is asked to allow, told by the hub and never by who asks: what is done, to what, and what for. Of a held text he sees the text itself. */
function asked(n, operation) {
  if (n.type === "held") return stopped(n.data.case);
  if (n.type === "permission" && !operation) return h("p", { class: "soft", key: "fixed" }, t(operation === null ? "What it wants to run can only be seen on its own machine." : state.live ? "Loading." : "What it asks for comes as soon as there is a line again."));
  const { act: what, target, purpose } = n.fixed ?? {}, rows = (operation.rows ?? [["What it does", what], ["On what", typeof target === "object" ? listing(Object.values(target ?? {}).map(String)) : target, true], ["What for", purpose]]).filter(([, value]) => value);
  return [
    rows.length > 0 && h("dl", { class: "fixed-of", key: "fixed" }, rows.map(([name, value, isCode]) => [h("dt", { key: name }, t(name)), h("dd", { key: name + " is" }, isCode ? h("code", null, value) : value)])),
    operation.isBare && h("p", { class: "soft", key: "bare" }, t("The program says no more about it."))
  ];
}
function allow(n, draft, busy) { // nobody says yes to what he can't see
  const operation = n.type === "permission" ? askOf(n) : {}, isOffered = (key) => !YES.has(key) || Boolean(operation) && (operation.choices?.includes(key) ?? true);
  const own = (n.options?.length ? n.options.map(({ key, text }) => [key, said(n, text)]) : (n.may ?? ["yes", "no"]).filter((key) => !ASIDE.has(key) || (key === "pass" && n.type === "held")).map((key) => [key, t(ALLOWS[key] ?? key)])).filter(([key]) => isOffered(key));
  return [
    asked(n, operation),
    words(n, draft, { placeholder: "A reason, if you like" }), wants(n, "keep") && n.may && field({ name: "keep", kind: "flag", about: "Answer the same way from now on when it is exactly the same" }, draft.data, (_, value) => setData(n, draft, { keep: value }), { scope: "notice/" + n.id, name: "" }),
    foot(own.map(([key, name]) => h("button", { key, type: "button", class: "button even", disabled: busy, onclick: () => void send(n, draft, [key, draft.text.trim()].filter(Boolean).join(" "), draft.data.keep ? { keep: "exact" } : {}) }, name)), wants(n, "later") && h("span", { key: "later", class: "later-of" }, later(n))), silence(n.type === "held" ? { ...n, due: endOf(n.data.case), silence: "drop" } : n)
  ];
}

export const DECIDED_HOW = { silence: "nobody answered in time", standing: "by a rule of yours", deputy: "by your deputy", below: "by whoever leads there" };
/** A result to accept: each point with how it was shown to hold, cost, difference from original, and a place to say what is missing. */
function review(n, draft, busy) {
  const { data } = draft, points = n.pinnedPoints ?? n.points ?? [], without = n.decidedWithout ?? [], sent = data.back ?? {}, back = Object.entries(sent).filter(([, why]) => why !== undefined), go = () => {
    if (!back.length) return void send(n, draft, ["accept", draft.text.trim()].filter(Boolean).join(" "));
    const empty = back.find(([, why]) => !why.trim());
    if (empty) { at(n).error = t("What is missing?"); show("notice/" + n.id + "/" + empty[0], "text"); return changed(); }
    void send(n, draft, "back", { point: back.map(([key, why]) => key + "=" + why.trim()) });
  };
  return [
    points.length > 0 && h("ol", { class: "points-of", key: "points" }, points.map((one) => {
      const key = String(one.n), isBack = sent[key] !== undefined;
      const costText = one.cost != null ? money(one.cost) : t("Price unknown");
      const meta = listing([one.proof?.by && t("judged by {who}", { who: nameOf(one.proof.by) }), costText]);
      return h("li", { key, class: isBack ? "back" : null }, h("b", null, key), h("span", null, worded(one.words)), one.proof?.of ? h("small", null, count(one.proof.held) + " / " + count(one.proof.of)) : h("span"),
        deed(isBack ? "close" : "withdraw", isBack ? "Cancel" : "Send this back", () => setData(n, draft, { back: { ...sent, [key]: isBack ? undefined : "" } })),
        !isBack && h("p", { class: "soft point-meta" }, meta),
        !isBack && one.other && h("p", { class: "soft point-diff" }, t("Difference: {what}", { what: translated(one.other) })),
        one.result && !isBack ? h("p", { class: "soft" }, translated(one.result)) : null,
        isBack ? h("textarea", { id: "notice/" + n.id + "/" + key + "-text", rows: 1, value: sent[key], placeholder: t("What is missing?"), "aria-label": t("What is missing?"), drawn: (node) => { if (!node.wasHere) { node.wasHere = true; if (!sent[key]) node.focus(); } }, oninput: (event) => setData(n, draft, { back: { ...sent, [key]: event.target.value } }) }) : null);
    })),
    without.length > 0 && h("section", { class: "decided-without", key: "without" }, h("h3", null, t("Decided without you")), h("ul", { class: "without-of" }, without.map((item) => h("li", { key: item.id }, h("a", { class: "word", href: location.search + "#/notices?" + new URLSearchParams({ tab: "done", item: String(item.id) }) }, translated(item.title)), h("span", { class: "soft" }, listing([item.choice, t(DECIDED_HOW[item.how] ?? "")])))))),
    words(n, draft, { placeholder: "Add a word, or write your own answer" }), foot(h("button", { type: "button", class: "button strong", disabled: busy, onclick: go }, t(back.length ? "Send back {points}" : "Accept", { points: some(back.length, "point") })), !points.length && quiet("Send back", () => { if (!draft.text.trim()) { at(n).error = t("What is missing?"); return changed(); } void send(n, draft, "back " + draft.text.trim()); }), ways(n, draft)), silence(n)
  ];
}

async function copy(node, text) {
  const label = node.querySelector("span");
  try { await navigator.clipboard.writeText(text); label.textContent = t("Copied"); } catch { label.textContent = t("Select the command to copy it"); }
  node.dataset.result = "";
  setTimeout(() => { label.textContent = t("Copy command"); delete node.dataset.result; }, 1800);
}
/** What only he can do by hand, step by step: what to do, the command to copy, what he should see, and a way to say where he is stuck. The ticks are his own and stay on this device. */
function byHand(n, draft, busy) {
  const steps = n.steps ?? [], ticked = draft.data.ticked ?? [], stuck = at(n).step, go = () => void send(n, draft, ["done", draft.text.trim()].filter(Boolean).join(" ")), report = () => { const text = draft.text.trim(); if (!text) { at(n).error = t("What happened instead?"); return changed(); } void send(n, draft, (wants(n, "cant") ? "cant " : "skip ") + (stuck ? stuck + ": " : "") + text); };
  if (stuck || at(n).is === "cant") return [stuck && h("b", { key: "stuck" }, t("Stuck at step {n}", { n: stuck })), words(n, draft, { placeholder: "What happened instead?", rows: 2, isLast: report }), foot(h("button", { type: "button", class: "button strong", disabled: busy, onclick: report }, t("Report it")), quiet("Back", () => turn(n, "", { step: undefined })))];
  const sayStep = (value) => (n.by === "hub" ? ofHub(value) : translated(value));
  return [
    steps.length > 1 && h("p", { class: "soft", key: "count" }, t("{done} of {all} steps", { done: ticked.length, all: steps.length })),
    steps.length > 0 && h("ol", { class: "steps-of", key: "steps" }, steps.map((one, i) => {
      const item = typeof one === "string" ? { n: i + 1, do: one } : one ?? {}, no = item.n ?? i + 1, isOver = ticked.includes(no), lang = language();
      const head = item.title ? sayStep(item.title) : "";
      const todo = item[lang] ?? (item.do ? sayStep(item.do) : "");
      const titleText = head || todo, bodyText = head ? todo : "";
      return h("li", { key: no, class: isOver ? "over" : null },
        h("label", { class: "tick" }, h("input", { type: "checkbox", drawn: (node) => { node.checked = isOver; }, onchange: (event) => setData(n, draft, { ticked: event.target.checked ? [...ticked, no] : ticked.filter((other) => other !== no) }) }), h("b", null, no + (lang === "zh" ? "　" : ". ") + titleText)),
        bodyText && h("p", null, bodyText),
        item.command && h("div", { class: "command" }, h("pre", null, item.command), deeds(deed("copy", "Copy command", (event) => void copy(event.currentTarget, item.command), { "aria-live": "polite" }))),
        item.picture && h("img", { src: "/file/" + item.picture, alt: titleText, loading: "lazy" }),
        item.expect && h("p", null, h("span", { class: "soft" }, t("What you should see"), " "), sayStep(item.expect)),
        h("p", null, ...(item.otherwise ? [h("span", { class: "soft" }, t("If not"), " "), sayStep(item.otherwise), " "] : []), h("button", { type: "button", class: "word", onclick: () => turn(n, "cant", { step: no }) }, t("I'm stuck here"))));
    })),
    isWrong(at(n).error), foot(h("button", { type: "button", class: "button strong", disabled: busy, onclick: go }, t("Done")), wants(n, "cant") && quiet("It can't be done", () => turn(n, "cant")), n.may?.includes("skip") && quiet("Leave this account out", () => void send(n, draft, ["skip", draft.text.trim()].filter(Boolean).join(" "))), wants(n, "later") && h("span", { key: "later", class: "later-of" }, later(n))), silence(n)
  ];
}

/** Somebody else was faster while he was still writing: his words stay in their field, under his hands. DEED {name, run} is what they can still do, if anything. */
export const lateForm = (n, draft, deed) => h("form", { class: "compose answer", key: "answer " + n.id, onsubmit: (event) => event.preventDefault() }, words(n, draft, { placeholder: "Your answer", isLast: deed?.run }), deed && foot(h("button", { type: "button", class: "button strong", onclick: deed.run }, deed.name)));

/** What he should know before he answers: that his last answer had no effect and why, and that somebody has answered the same before. */
const beforehand = ({ returned, prior, isAgain }) => isAgain ? null : [
  returned && h("p", { class: "other", key: "returned", role: "status" }, t("Your answer could not take effect: {why}", { why: refusal(returned.why) })),
  prior && h("p", { class: "soft", key: "prior" }, sentences([t(prior.by === state.who?.person ? "You have answered this before: {answer}." : "{who} has answered this before: {answer}.", { who: nameOf(prior.by), answer: (prior.summary ?? "").replace(/[。.]$/, "") }), prior.again && t("It is asked again because {why}", { why: worded(prior.again) })]))
];

const FORMS = { decide, allow, review, act: byHand };
/** What he can answer to an open notice, made for its form. A question that has changed since he began has to be looked at again before anything goes out. */
export function answerForm(n) { // ISAGAIN: he puts an answer right that has taken effect; SENT is told when that has gone out
  if (!mayAct() || !may("settle", n.zone) || !Object.hasOwn(FORMS, n.form)) return null;
  const draft = draftOf(n), busy = Boolean(pending(refOf(n))), hasChanged = draft.at && draft.on && draft.on.rev !== n.rev, { is } = at(n);
  return h("form", { class: "compose answer", key: "answer " + n.id, onsubmit: (event) => event.preventDefault() }, beforehand(n),
    n.proof === "touch" && is !== "back" && h("p", { class: "soft", key: "passkey" }, t("Confirm with a passkey when you send. The first time, your browser will ask you to create one.")),
    draft.other && h("p", { class: "other", key: "other", role: "status" }, h("span", null, t("Another window has other words here: “{text}”", { text: draft.other.text.slice(0, 80) })), h("button", { type: "button", class: "button", onclick: () => { settleDraft(draft, false); changed(); } }, t("Take those")), h("button", { type: "button", class: "button", onclick: () => { settleDraft(draft, true); changed(); } }, t("Keep mine"))),
    hasChanged ? h("p", { class: "other", key: "changed", role: "status" }, h("span", null, t("The question has changed since you began. Look at it again before you send.")), h("button", { type: "button", class: "button", onclick: () => put(n, draft, { on: { ref: refOf(n), rev: n.rev } }) }, t("I have seen it"))) : is === "back" ? askBack(n, draft, busy) : FORMS[n.form](n, draft, busy));
}
