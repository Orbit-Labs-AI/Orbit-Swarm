/* Why a task stands still, in one sentence, and the one press that helps. What stands before it, a module that rests and a question that is open are at hand; the rest the scheduler has written down with a code
   (modules/dispatch/who.mjs, modules/task/budget.mjs). The page of a task, its card and the sky say it in the same words. */
import { openCompose } from "./compose.js";
import { DEEDS, does, press } from "./deeds.js";
import { h } from "./dom.js";
import { may } from "./act.js";
import { icon } from "./icons.js";
import { openNotices } from "./mine.js";
import { language, learn, t, translated, valuesIn } from "./say.js";
import { ask, state } from "./store.js";
import { go, nameOf, titleOf } from "./tell.js";
import { mayPause } from "./task-acts.js";
import { listing, machineName } from "./words.js";

learn({
  "this work is on hold": "这项工作已暂停", "this zone is on hold": "所在分区已暂停", "nobody can do it: {what}": "目前没有人能做：{what}", "it is private": "它是私有的，只能在提交者自己的机器上做", "no machine or account is connected or shared for it": "没有可用的个人机器或共享资源",
  "the zone is isolated": "分区是隔离的", "it needs the walls of {name}": "需要“{name}”这样的隔离环境", "it needs a larger context": "需要更大的上下文", "it needs a compatible harness": "需要合适的 Harness", "it needs an independent reviewer": "需要一位没有参与过的测试员", "it needs {what}": "需要{what}", "only {model} may": "只能由{model}来做",
  "it wants effort {level}": "要求思考强度为{level}", "no machine offers the requested amounts": "没有机器能提供它要的资源", "a placement rule excludes the other offers": "有一条分派规则排除了其他选择", "the account is not signed in": "账户没有登录", "the provider does not answer": "模型服务没有响应", "its account is used up": "账户的额度已用完",
  "the share is closed": "借来的资源现在不可用", "all its places are taken": "账户的名额已满", "the machine has no room": "机器没有余量", "the machine has {n} cores free, {more} are needed": "机器还剩{n}核，需要{more}核", "the machine has {n} memory free, {more} are needed": "机器还剩{n} GB 内存，需要{more} GB",
  "the machine has {n} disk free, {more} are needed": "机器还剩{n} GB 磁盘空间，需要{more} GB", "all {n} places are taken": "{n}个名额都在使用中", "one after the other": "会话依次开启，很快轮到它", "offered to a waiting agent": "已交给一个等待中的 Agent 考虑", "{zone} has its {n} places": "{zone}的{n}个名额都在使用中",
  "{zone} has its {n} place": "{zone}的{n}个名额正在使用中", "no independent place is free": "其余名额会改动同样的文件", "waiting for a compatible place": "等待合适的名额", "waiting for the first share from the lead": "等待主管分配资源", "the rest of its pack": "等待同组的其他任务", "no model has room for a test": "没有空闲的模型来测试",
  "the processor is {n}% busy": "处理器已使用{n}%", "only {n}% of the memory is free": "内存只剩{n}%",
  ", and ": "，", "{what} until {time}": "{what}，{time}恢复", "{what}; without that it would begin now": "{what}；没有这个限制，现在就能开始",
  "{machine} is offline": "{machine}已离线", "the machine is offline": "机器已离线", "the day's budget is used up": "当天的预算已用完",
  "No agent program is signed in. Run swarm connect.": "尚未登录任何 Harness。请运行 swarm connect 接入，或运行 swarm demo 体验示例。",
  "No agent program is signed in for {person}. Ask {other} to run swarm connect.": "尚未为 {person} 登录任何 Harness，请提醒 {other} 运行 swarm connect。",
  "the day's budget is $0; raise it with swarm set dayBudget '$20'": "每日预算为 $0，请运行 swarm set dayBudget '$20' 提高上限",
  "the day's budget is 0 tokens; raise it with swarm set dayBudget '5M tokens'": "每日预算为 0 Token，请运行 swarm set dayBudget '5M tokens' 提高上限",
  "the day's budget is $0; raise it with swarm member budget '$20'": "每日预算为 $0，请运行 swarm member budget '$20' 提高上限",
  "the day's budget is 0 tokens; raise it with swarm member budget '5M tokens'": "每日预算为 0 Token，请运行 swarm member budget '5M tokens' 提高上限",
  "this machine takes no new work": "这台机器暂不承接新工作",
  "battery is low": "电量较低",
  "only one core on battery": "电池供电时仅分配 1 核",
  "a person is using the machine": "有人正在使用这台机器",
  "No price is recorded for {model}. Set its rate with swarm price set {model}.": "未记录 {model} 的单价，请用 swarm price set {model} 补充单价。",
  "Earlier usage is unpriced. Set its rate with swarm price set {model}.": "先前的调用缺少价格，请用 swarm price set {model} 补充单价。",
  "Earlier usage is unpriced. Set its rate with swarm price set.": "先前的调用缺少价格，请用 swarm price set 补充单价。",
  "no priced offer fits the remaining budget": "剩余额度不足以安排已知价格的模型",
  "{who} reached its session ceiling ({limits}); run swarm agent go {who} --more 2 to continue": "会话 {who} 已达上限（{limits}）；可运行 swarm agent go {who} --more 2 提高上限并继续",
  "its session reached its ceiling": "所在会话已达上限",
  "An interactive agent needs its submitter’s own device. Use a shared machine for runs and checks.": "交互式代理需要使用提交者自己的设备，借用的机器可用于运行命令和检查。",
  "Waits for {tasks}": "等待前置任务：{tasks}", "Its module “{name}” is paused": "所属模块“{name}”已暂停", "Its module “{name}” waits for {tasks}": "所属模块“{name}”在等待：{tasks}", "It waits for your answer: {question}": "等你答复：{question}", "its budget is used up": "预算已用完",
  "Let it go on": "恢复", "Answer it": "去答复", "Raise the budget": "追加预算", "Raising the budget": "正在追加预算", "The budget of “{name}” is raised": "已为“{name}”追加预算", "For example $20, 2M tokens or 6 h": "例如 $20、2M tokens 或 6 h", "Raise the day's budget": "提高每日预算", "Raising the day's budget": "正在提高每日预算", "The day's budget is raised": "已提高每日预算", "For each person and day, for example $40 or 5M tokens": "每人每天的上限，例如 $40 或 5M tokens", "Do without it": "去掉这项限制", "Taking the limit away": "正在去掉限制", "“{name}” has one limit less": "“{name}”少了一项限制",
  "Connect a machine or an account": "接入机器或账户", "Connect another model": "接入其他模型", "Write to {who}": "联系{who}", "See who is at work": "查看正在工作的 Agent", "and {n} more": "另有{n}项",
  "Sign in": "登录", "See the allowances": "查看额度", "See the machines": "查看机器", "See the session": "查看会话",
});
/** Every sentence with which the scheduler says why something doesn't begin. Those that say most come first. */
const SENTENCES = [
  "{who} reached its session ceiling ({limits}); run swarm agent go {who} --more 2 to continue",
  "No price is recorded for {model}. Set its rate with swarm price set {model}.",
  "Earlier usage is unpriced. Set its rate with swarm price set {model}.",
  "Earlier usage is unpriced. Set its rate with swarm price set.",
  "no priced offer fits the remaining budget",
  "An interactive agent needs its submitter’s own device. Use a shared machine for runs and checks.",
  "No agent program is signed in for {person}. Ask {other} to run swarm connect.",
  "No agent program is signed in. Run swarm connect.",
  "the day's budget is $0; raise it with swarm set dayBudget '$20'",
  "the day's budget is 0 tokens; raise it with swarm set dayBudget '5M tokens'",
  "the day's budget is $0; raise it with swarm member budget '$20'",
  "the day's budget is 0 tokens; raise it with swarm member budget '5M tokens'",
  "this machine takes no new work",
  "only one core on battery",
  "battery is low",
  "a person is using the machine",
  "nobody can do it: {what}",
  "the machine has {n} cores free, {more} are needed",
  "the machine has {n} memory free, {more} are needed",
  "the machine has {n} disk free, {more} are needed",
  "{zone} has its {n} places",
  "{zone} has its {n} place",
  "all {n} places are taken",
  "the processor is {n}% busy",
  "only {n}% of the memory is free",
  "it needs the walls of {name}",
  "only {model} may",
  "it wants effort {level}",
  "the account is not signed in",
  "its account is used up",
  "all its places are taken",
  "no model has room for a test",
  "the day's budget is used up",
  "the machine is offline",
  "{machine} is offline",
  "the machine has no room",
  "no machine offers the requested amounts",
  "it needs a larger context",
  "it needs a compatible harness",
  "it needs an independent reviewer",
  "no machine or account is connected or shared for it",
  "it needs {what}",
  "the provider does not answer"
];
/** One clause in the language of the reader; what no list knows stays as it came. */
function clause(text) {
  const [, what, until] = /^(.*?)(?: until ((?:\d{4}-\d\d-\d\d )?\S+))?$/s.exec(text), known = SENTENCES.includes(what) ? what : SENTENCES.find((one) => one.includes("{") && valuesIn(one, what)), values = known?.includes("{") ? valuesIn(known, what) : undefined;
  if (values?.what) values.what = clause(values.what);
  if (values?.machine) values.machine = machineName(values.machine);
  if (values?.limits && language() === "zh") values.limits = values.limits.replace(/\bturns\b/g, "轮").replace(/\bh\b/g, "小时").replace(/, /g, "、");
  const said = t(known ?? what, values);
  return until ? t("{what} until {time}", { what: said, time: until }) : said;
}
/** What the scheduler wrote, in the language of the reader. */
export function reasonOf(text) {
  const [, main, isHinted] = /^(.*?)(; without that it would begin now)?$/s.exec(text), says = main.split(/(, (?:and )?)(?=[a-z])/).map((part, i) => (i % 2 ? t(part) : clause(part))).join("");
  return isHinted ? t("{what}; without that it would begin now", { what: says }) : says;
}
const leadingHandle = (text) => SENTENCES.some((one) => one.startsWith("{who}") && valuesIn(one, text)) || /^[a-z][\w.-]*[-_][\w.-]*\b/.test(text);
/** The same as a sentence of its own. The stop at its end is set by whoever shows it as one (stopped); a card shows it as a line. */
const opened = (text) => {
  const said = reasonOf(text).replace(/[.。]$/, "");
  return leadingHandle(text) ? said : said.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
};
export const stopped = (says) => [says, /[?!？！]”$/.test(says) ? "" : t(".")];

DEEDS["task.raise"] = { verb: "task.set", sign: "plus", name: "Raise the budget", doing: "Raising the budget", done: "The budget of “{name}” is raised", tells: true, needs: [{ name: "budget", kind: "text", must: true, zh: "新的预算", about: "For example $20, 2M tokens or 6 h" }] };
DEEDS["day.raise"] = { verb: "set", sign: "plus", name: "Raise the day's budget", doing: "Raising the day's budget", done: "The day's budget is raised", tells: true };
DEEDS["task.ease"] = { verb: "task.set", sign: "close", name: "Do without it", doing: "Taking the limit away", done: "“{name}” has one limit less", tells: true };
const no = ({ n }) => ({ id: "T" + n }), on = (task) => ({ ref: "task/" + task.id, name: titleOf(task), zone: task.zone, word: true }), way = (address, name) => () => h("a", { class: "button", href: location.search + "#/" + address }, t(name));
const signIn = way("operations?show=connect", "Sign in"), allowances = way("operations?show=limits", "See the allowances"), machines = way("operations?show=machines", "See the machines"), ease = (line) => (task) => does("task.ease", { ...no(task), remove: [line] }, on(task));
const writeTo = (who, task) => h("button", { type: "button", class: "button", onclick: () => openCompose({ type: "note", to: ["@" + who], task: "T" + task.n, zone: task.zone }) }, t("Write to {who}", { who: nameOf(who) }));
/** Somebody has to lend something: the submitter himself connects it, everybody else tells him. */
const lend = (task) => ((task.person ?? "user") === state.who?.person ? way("operations?show=connect", "Connect a machine or an account")() : writeTo(task.person, task));
/** What one person may spend in a day is a setting of the board. Whoever may change those begins with what holds now; everybody else tells the owner. */
const raiseDay = async () => { const { rows } = await ask("settings", { words: "dayBudget" }, { fresh: true }); await press("day.raise", ({ budget }) => ({ name: "dayBudget", value: budget }), { needs: [{ name: "budget", kind: "text", must: true, zh: "每日预算", starts: rows.find(({ name }) => name === "dayBudget")?.value, about: "For each person and day, for example $40 or 5M tokens" }] }); };
const day = (task) => (may("set", "*") ? h("button", { type: "button", class: "button", onclick: () => void raiseDay() }, icon("plus"), h("span", null, t("Raise the day's budget"))) : writeTo("user", task));
const session = (task) => { const who = task.owner ?? task.verifier; return who ? go("session/" + who, t("See the session"), "button") : way("team", "See who is at work")(); };
const MACHINE_WAIT = new Set(["this machine takes no new work", "battery is low", "only one core on battery", "a person is using the machine"]);
/** The one press for each code of the scheduler. */
const HELP = {
  budget: (task) => does("task.raise", ({ budget }) => ({ ...no(task), line: ["budget: " + budget] }), on(task)), day, price: allowances, ceiling: session, signin: signIn, harness: signIn, gate: signIn, allowance: allowances, width: allowances, lent: allowances, machine: machines, walls: machines, size: machines, room: machines, away: machines, battery: machines, there: machines,
  person: lend, isolation: lend, model: ease("model"), effort: ease("effort"), apart: way("operations?show=connect", "Connect another model"), place: way("team", "See who is at work")
};
/** Tasks by their names: as links on a page, within quotation marks where the whole is a link already. */
const told = (tasks, isLinked) => { const more = tasks.length > 2 && t("and {n} more", { n: tasks.length - 2 }), near = tasks.slice(0, 2); return isLinked ? near.flatMap((one, i) => [i ? t(", ") : "", go("task/" + one.id, titleOf(one))]).concat(more ? [t(", "), more] : []) : listing([...near.map((one) => "“" + titleOf(one) + "”"), more]); };
/**
 * What keeps TASK from being worked on, as {code, says, help, of}: a question to the reader, what stands before it or before its module, a module that rests, or what the scheduler has found. OF are the tasks that it
 * waits for. Nothing when nothing stands in the way.
 */
export function waitsOf(task, { isLinked } = {}) {
  if (!["waiting", "ready", "verify", "held"].includes(task.state)) return null;
  const asks = openNotices().find((one) => one.blocks?.tasks?.includes(task.id) || one.data?.task === task.id);
  if (asks) return { code: "person", says: t("It waits for your answer: {question}", { question: translated(asks.title) }), help: way("notices?item=" + asks.id, "Answer it")() };
  if (task.state === "waiting") for (let one = task; one; one = state.tasks.get(one.parent)) { // what isn't at hand is over
    const before = (one.needs ?? []).map((id) => state.tasks.get(id)).filter(Boolean), name = titleOf(one);
    if (before.length) return { code: "before", of: before, says: one === task ? t("Waits for {tasks}", { tasks: told(before, isLinked) }) : t("Its module “{name}” waits for {tasks}", { name, tasks: told(before, isLinked) }), help: null };
    if (one !== task && one.state === "held") return { code: "module", of: [one], says: t("Its module “{name}” is paused", { name }), help: mayPause(one) && does("task.free", no(one), { ...on(one), label: "Let it go on" }) };
  }
  const { why, code } = "waits" in task ? { why: task.waits, code: task.lacks } : state.queue.find((one) => one.task === task.id) ?? {}; // the page of a task brings its own, a card has that of the first answer
  if (task.state === "held" && code !== "budget" && code !== "ceiling") return null; // a person has stopped it, and his words stand there
  if (code === "budget") return { code, says: opened(why && why !== task.state ? why : "its budget is used up"), help: HELP.budget(task) };
  if (code === "ceiling" && !why) return { code, says: opened("its session reached its ceiling"), help: HELP.ceiling(task) };
  if (!why || why === task.state) return null;
  return { code, says: opened(why), help: (MACHINE_WAIT.has(why) && (!code || code === "place") ? machines : HELP[code])?.(task) ?? null };
}
/** On a board on which nobody could work, because no agent program is signed in. */
export const noAgent = () => ({ says: opened("No agent program is signed in. Run swarm connect."), help: signIn() });
