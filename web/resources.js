import { DEEDS, does } from "./deeds.js";
import { addressee } from "./said.js";
import { h } from "./dom.js";
import { icon, sign } from "./icons.js";
import { explain, signed } from "./legend.js";
import { empty, hrefOf, isResting, lack, time } from "./parts.js";
import { learn, t } from "./say.js";
import { lookup, titleOf } from "./tell.js";
import { present, scope, state, use } from "./store.js";
import { ago, clock, count, listing, machineName, percent, some, span, when } from "./words.js";

learn({
  "CPU {used} of {all} cores": "处理器 {used} / {all} 核", "# core": "{n} 核", "Memory {used} of {all} GB": "内存 {used} / {all} GB", Processor: "处理器", Memory: "内存", Disk: "磁盘", "Disk {n} GB free": "磁盘剩 {n} GB", "Nobody works here now (whole machine shown)": "当前无 Swarm 会话（下图为整机占用）", "Away for {span}": "失去联系 {span}", "Takes no new work": "不接新任务", "somebody is using it, so the swarm takes half": "有人在用，Swarm 只用一半", "it is hot and works more slowly": "温度过高，已放慢",
  Lent: "已借出", "A part of this machine works for somebody else, too": "这台机器的一部分也供他人使用", "lent to {whom}": "已借给{whom}", "Lent to {whom}": "已借给{whom}", "lent until {when}": "借到 {when}", "at most {what} for the swarm": "Swarm 最多用 {what}", "for {person}": "为{person}", "No machine has reported yet": "还没有机器报到",
  "the {n}-hour window": "{n} 小时窗口", "this week": "本周", "this month": "本月", "new at {when}": "{when} 重置", "At this pace it is used up {when}": "按现在的速度，{when}用完", "used up {when}": "{when} 用完", "It lasts until then": "够用到重置", "Used up": "已用完", "Not used by the swarm": "Swarm 不使用它",
  "{n} more accounts have not said how much is left": "另有 {n} 个账户还没有读数", "1 more account has not said how much is left": "另有 1 个账户还没有读数", Account: "账户", Window: "窗口", Usage: "用量", Resets: "重置", "At this pace": "按现在的速度", Seats: "名额", "{busy} of {all}": "{busy} / {all}", "Read at {when}": "{when}读取",
  "No allowance is known yet": "暂无额度数据", "It shows as soon as an agent has worked and its provider has said how much is left.": "Agent 工作后，服务商返回余量时即会显示。", "as soon as it was read": "读到后显示", Develops: "开发", Tests: "测试", Plans: "规划", Joins: "合入", Runs: "运行", Coordinates: "协调",
});

learn({
  "Set limits": "设定上限", "Setting the limits": "正在设定", "The limits of {name} are set": "已设定{name}的上限", "Cores for the swarm": "给 Swarm 的核数", "Memory for the swarm, GB": "给 Swarm 的内存（GB）", "Sessions at the same time": "同时进行的会话数", "The swarm takes no more than this, however much is free.": "即使还有余量，Swarm 也不会超过这个上限。",
  "Take it back": "收回", "Taking it back": "正在收回", "{name} is no longer lent": "{name}已收回", "Take back what is lent to {whom}?": "收回借给{whom}的部分？", "What already runs there is finished; nothing new begins.": "已在运行的会做完，不再开始新的。",
  "Only the keyboard of a machine can lend it: {command}": "只能在这台机器的终端里借出：{command}",
  "Take no new work": "不再接任务", "Taking no new work": "正在停止接任务", "{name} takes no new work; what runs there goes on": "{name}不再接新任务，正在做的会做完", "Take work again": "恢复接任务", "Taking work again": "正在恢复", "{name} takes work again": "{name}又接任务了", "Don't use it": "停用", "Use it again": "恢复使用",
});
Object.assign(DEEDS, {
  "resource.off": { sign: "pause", name: "Take no new work", doing: "Taking no new work", done: "{name} takes no new work; what runs there goes on" },
  "resource.on": { sign: "play", name: "Take work again", doing: "Taking work again", done: "{name} takes work again" },
  "resource.set": { sign: "tune", name: "Set limits", doing: "Setting the limits", done: "The limits of {name} are set", tells: true },
  "share.drop": { sign: "withdraw", name: "Take it back", doing: "Taking it back", done: "{name} is no longer lent", sure: "What already runs there is finished; nothing new begins." },
});
/** Whoever a machine or an account belongs to decides whether the swarm may use it, and only on the machine where it is. */
const isOff = (one) => Boolean(one.off) || one.state === "off", mine = (one) => state.owner || one.person === state.who?.person, isInHand = (one) => mine(one) && (one.node ?? "here") === (state.machine ?? "here");
const switching = (one, name, more) => (isInHand(one) ? does(isOff(one) ? "resource.on" : "resource.off", { id: one.id }, { ref: "resource/" + one.id, name, ...more }) : null);

/** What the swarm may take of a machine or an account at most, as its owner sets it. */
const LIMITED = { machine: [["cores", "Cores for the swarm"], ["memory", "Memory for the swarm, GB"]], account: [["jobs", "Sessions at the same time"]] };
const limiting = (one, name) => {
  const needs = LIMITED[one.kind].filter(([key]) => one.have?.[key] > 0).map(([key, title]) => ({ name: key, kind: "number", min: 0, max: Math.round(one.have[key]), value: Math.round(one.most?.[key] ?? one.have[key]), title: t(title) }));
  return isInHand(one) && needs.length ? does("resource.set", (given) => ({ id: one.id, most: Object.entries(given).map((pair) => pair.join("=")).join(",") }), { ref: "resource/" + one.id, name, word: true, quiet: true, needs, follows: "The swarm takes no more than this, however much is free." }) : null;
};
const amountOf = ({ cores, memory }) => listing([cores > 0 && some(cores, "core"), memory > 0 && count(memory) + " GB"]);

/** How much of something is taken: a bar, and below it the figure that it stands for. NEAR is where it begins to matter. */
export const gauge = (share, text, { near = 0.85, tip } = {}) => h("span", { class: "gauge" + (share >= near ? " near" : ""), tip }, h("i", { style: "--share: " + percent(Math.min(1, Math.max(0, share || 0))) }), h("small", null, text));
const HOUR = 3_600_000, LONG = 90_000;
/** What the hub knows of machines and accounts, as it lists them itself. */
export const resources = (type) => { const { data, error, status } = use(type ? "resources:" + type : "resources", "resources", { zone: scope().zone, ...(type && { type }), limit: 200 }, { every: 5000 }); return { rows: data?.rows, error, status }; };
export const machinesOf = (rows = []) => rows.filter((one) => one.kind === "machine");
export const accountsOf = (rows = []) => rows.filter((one) => one.kind === "account");

/** The machine of the server itself answers as long as the page does, so it is never away; and what the server says of its disk is newer than the last look at the machine. */
const isServer = (m) => m.id === "here" || m.id === state.machine;
function asServer(m) {
  const { data } = state.owner && isServer(m) ? use("health", "health", {}, { every: 15_000 }) : {};
  return data?.disk?.freeGb > 0 && m.free ? { ...m, free: { ...m.free, disk: data.disk.freeGb } } : m;
}
const crowd = (id) => state.sessions.values().filter((s) => !s.ended && !isResting(s) && ((s.machine ?? "here") === id || (!s.machine && id === state.machine))).toArray().length;
/** How a machine stands: who works there, or why nobody does. */
function standing(m) {
  if (m.off || m.state === "off") return [t("Takes no new work"), "warn"];
  if (!isServer(m) && m.seen && (state.machines.get(m.id)?.online === false || present() - m.seen > LONG)) return [t("Away for {span}", { span: span(present() - m.seen) }), "warn"];
  const n = crowd(m.id), most = amountOf(m.most ?? {});
  return [listing([n ? some(n, "session") : t("Nobody works here now (whole machine shown)"), m.load?.there && t("somebody is using it, so the swarm takes half"), m.load?.hot && t("it is hot and works more slowly"), most && t("at most {what} for the swarm", { what: most })]), m.load?.hot ? "warn" : ""];
}
/** Of a machine that somebody lends one knows only the part that is lent. */
const cores = ({ most = {}, have = most, free }) => have.cores > 0 && gauge(free ? 1 - free.cores / have.cores : 0, t("CPU {used} of {all} cores", { used: free ? count(have.cores - free.cores) : "–", all: count(have.cores) }), { tip: t("Processor") });
const memory = ({ most = {}, have = most, free }) => have.memory > 0 && gauge(free ? 1 - free.memory / have.memory : 0, t("Memory {used} of {all} GB", { used: free ? count(have.memory - free.memory) : "–", all: count(have.memory) }), { tip: t("Memory") });
const disk = ({ have = {}, free }) => have.disk > 0 && gauge(free ? 1 - free.disk / have.disk : 0, t("Disk {n} GB free", { n: count(free?.disk) }), { near: 0.9, tip: t("Disk") });
const named = (name, says, tone) => h("div", { class: "held-by" }, h("b", null, name), h("small", { class: tone || "soft" }, says));

const JOB = { work: "Develops", repair: "Develops", verify: "Tests", check: "Tests", plan: "Plans", land: "Joins", run: "Runs", coord: "Coordinates" };
/** What takes something of a machine: the task or what else runs, who works on it, and how much it has booked. */
function jobRow(one, m) {
  const task = lookup(one.task), who = one.person && one.person !== m.person && one.person !== "user" ? t("for {person}", { person: addressee("@" + one.person) }) : one.session ?? "";
  return h(task ? "a" : "div", { key: one.id, class: "row job", href: task ? hrefOf("task/" + task.id) : null }, sign(task?.state ?? "working"), h("span", { class: "title" }, task ? titleOf(task) : t(JOB[one.what] ?? "Runs")), h("span", { class: "soft who" }, who), h("span", { class: "soft" }, t(JOB[one.what] ?? "Runs")), h("span", { class: "soft" }, amountOf(one.takes?.[m.id] ?? one.takes ?? {})), one.start ? time(one.start, (at) => ago(at, present())) : null);
}
explain({ "mark/lent": { draw: () => icon("forward"), name: "Lent", says: "A part of this machine works for somebody else, too" } });
/** To whom a part of a machine is lent, how much of it, until when, and the way back. */
const loanRow = (one, m) => { const whom = one.whom === "*" ? t("Whole swarm") : addressee(one.whom), name = machineName(m.id); return h("div", { key: "loan " + one.whom, class: "row job loan" }, h("span", { ...signed("mark/lent"), class: "soft" }, icon("forward")), h("span", { class: "title soft" }, t("Lent to {whom}", { whom })), h("span", { class: "soft who" }, amountOf(one.most ?? {})), h("span", { class: "soft until" }, one.until ? t("lent until {when}", { when: soon(one.until) }) : ""), mine(m) ? does("share.drop", { id: one.resource, whom: one.whom }, { ref: "resource/" + m.id, name, word: true, quiet: true, title: t("Take back what is lent to {whom}?", { whom }) }) : null); };
/** Each machine with what it has left, what the swarm may take of it, whom it is lent to, and what it is doing at the moment. */
export function machines() {
  const { rows, ...wrong } = resources("machine"), { data } = use("leases", "leases", { state: "held", limit: 200 }, { every: 5000 }), list = machinesOf(rows).map(asServer), jobs = Map.groupBy((data?.rows ?? []).filter((one) => !one.ended), (one) => one.node ?? "here");
  if (!rows) return lack(wrong, "resources");
  if (!list.length) return empty("No machine has reported yet");
  return [list.map((m) => { const own = jobs.get(m.id) ?? [], name = machineName(m.id), loans = m.shares ?? []; return h("section", { key: m.id, class: "machine" },
    h("div", { class: "machine-line" }, named(name, ...standing(m)), cores(m), memory(m), disk(m), h("div", { class: "act" }, limiting(m, name), switching(m, name, { word: true, quiet: true }))),
    own.length || loans.length ? h("div", { class: "list" }, loans.map((one) => loanRow(one, m)), own.map((one) => jobRow(one, m))) : null); }),
  list.some(isInHand) ? h("p", { class: "soft hint", key: "lend" }, t("Only the keyboard of a machine can lend it: {command}", { command: "swarm share add here core --most cores=4,memory=8" })) : null];
}

const WEEK = 168;
export const windowName = ({ name, window, span: hours = { week: WEEK, "7d": WEEK, weekly: WEEK }[name ?? window] ?? parseInt(name ?? window) }) => hours >= 600 ? t("this month") : hours >= 100 ? t("this week") : t("the {n}-hour window", { n: hours });
/** When something is, in the words of a week: 17:00, Friday 20:00. */
const soon = (at) => (at - present() < 20 * HOUR ? clock(at) : when(at, present()));
/** The window of an account that ends first at the pace of now, or is fullest. */
export const tightest = ({ windows = [] }) => windows.toSorted((a, b) => b.used - a.used)[0];
/** At which time a window is used up if it goes on as since its beginning; nothing when it lasts, or when it has only begun. */
export function emptyAt({ used, resets, span: hours, name, emptyAt: known }, now = present()) {
  if (known) return known < resets ? known : undefined;
  const long = (hours ?? (name === "week" || name === "7d" ? WEEK : parseInt(name))) * HOUR, since = now - (resets - long);
  if (!resets || !(used > 0) || used >= 1 || since < 0.1 * long) return undefined;
  const at = now + (since * (1 - used)) / used;
  return at < resets ? at : undefined;
}
const accountName = ({ id, account }) => account ?? id.slice(id.lastIndexOf("/") + 1);
const silent = (n) => (n > 0 ? h("p", { class: "soft", key: "silent" }, n === 1 ? t("1 more account has not said how much is left") : t("{n} more accounts have not said how much is left", { n: count(n) })) : null);
const table = (heads, rows) => h("div", { class: "wide-table limits" }, h("table", null, h("thead", null, h("tr", null, heads.map((name) => h("th", { key: name, scope: "col" }, name && t(name))))), h("tbody", null, rows)));
/** Every window of every account: how much is used, when it begins anew, and whether it lasts until then. */
export function limits() {
  const { rows, ...wrong } = resources("account"), all = accountsOf(rows), list = all.filter((a) => a.windows?.length).sort((a, b) => tightest(b).used - tightest(a).used);
  if (!rows) return lack(wrong, "resources");
  if (!list.length) return h("div", { class: "empty large" }, h("b", null, t("No allowance is known yet")), h("p", null, t("It shows as soon as an agent has worked and its provider has said how much is left.")));
  const busy = Map.groupBy(state.sessions.values().filter((s) => !s.ended), (s) => s.account?.split("/")[0]);
  return [table(["Account", "Seats", "Window", "Usage", "Resets", "At this pace", ""], list.flatMap((a) => a.windows.map((w, i) => {
    const empty = emptyAt(w);
    return h("tr", { key: a.id + w.name, class: i ? "same-account" : null }, h("th", { scope: "row" }, i ? "" : accountName(a)), h("td", { "data-of": t("Seats") }, i ? "" : a.width?.places ? t("{busy} of {all}", { busy: count(busy.get(accountName(a))?.length), all: count(a.width.places) }) : ""), h("td", null, windowName(w)),
      h("td", null, gauge(w.used, percent(w.used), { near: 0.8, tip: w.at && t("Read at {when}", { when: when(w.at, present()) }) })), h("td", { "data-of": t("Resets") }, w.resets ? soon(w.resets) : ""), h("td", { class: w.used >= 1 ? "bad" : empty ? "warn" : "soft" }, w.used >= 1 ? t("Used up") : empty ? t("used up {when}", { when: soon(empty) }) : t("It lasts until then")), h("td", { class: "act" }, i ? null : limiting(a, accountName(a)), i ? null : switching(a, accountName(a), { word: true, quiet: true, label: isOff(a) ? "Use it again" : "Don't use it" })));
  }))), silent(all.length - list.length)];
}
