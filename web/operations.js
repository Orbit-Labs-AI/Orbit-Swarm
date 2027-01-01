import { connect } from "./connect-view.js";
import { h } from "./dom.js";
import { guarded } from "./guarded.js";
import { areaOf, AREAS, LEVELS, log, troubles } from "./log-view.js";
import { amounts, partChoice, sum, within, zoneChoice } from "./parted.js";
import { sign } from "./icons.js";
import { blank, isResting, opening, pick, select } from "./parts.js";
import { refine } from "./route.js";
import { accountsOf, limits, machines, machinesOf, resources } from "./resources.js";
import { learn, t } from "./say.js";
import { server } from "./server-view.js";
import { isPast, slice, state, use } from "./store.js";
import { nameOf } from "./tell.js";
import { CLASS, reports } from "./trouble-page.js";
import { count, listing, some } from "./words.js";
import { repositories, runs, runsCuts } from "./work-view.js";

learn({
  Connections: "工具接入", "Test runs": "测试运行", Repositories: "代码库", Server: "服务器", Log: "日志", Troubles: "故障", View: "视图", Status: "状态", Level: "级别", Area: "范围", "Open only": "未解决", "Include solved": "包括已解决",
  "{view} isn't open to you": "{view}没有对你开放", "This server belongs to {who}, who looks after its backups, its entrance and its disk.": "这台服务器由{who}管理，备份、入口和磁盘都由对方负责。", "The connections are those of the computer on which the agents run. Open the page there.": "这里显示的是运行 Agent 的那台电脑的接入，请在那台电脑上打开页面。",
  "{sessions} on {machines}": "{sessions}在{machines}上", "# machine": "{n}台机器", "{n} troubles in 24 hours": "近 24 小时 {n} 个故障", "1 trouble in 24 hours": "近 24 小时 1 个故障", "{n} of them solved": "{n} 个已解决", "all solved": "已全部解决",
});
learn({
  "Other devices can't come in yet": "其他设备暂时无法接入", "The board has been restored. Look through its devices, invitations and rights under Team, then enter in a terminal: {command}": "看板刚从备份恢复。请在“团队”里核对设备、邀请和权限，然后在终端输入：{command}",
  "Nothing is written any more": "已停止写入", "The disk is full. Make room on it, and look in a terminal whether that is enough: {command}": "磁盘已满。请腾出空间，再在终端查看是否足够：{command}",
  "The board can only be read": "看板处于只读状态", "Its database is damaged. Leave its folder as it is, run swarm doctor, and put a checked backup into an empty folder: {command}": "数据库已损坏。请保留原目录，先运行 swarm doctor，再把已校验的备份恢复到空目录：{command}",
  "The work stands still": "工作已暂停", "The record on the disk is older than what the server has last seen. Compare the folder, the other devices and the receipts, restore a backup if something is missing, and only then enter: {command}": "磁盘上的记录比服务器上次看到的旧。请核对看板目录、其他设备和回执，有缺失就先恢复备份，确认完整后再输入：{command}",
  "The server rests": "服务器已暂停工作", "Somebody has paused it, or it failed several times in a row. Look for the reason with swarm doctor, and once it is gone enter: {command}": "可能是手动暂停，也可能是连续多次启动失败。请用 swarm doctor 查明原因，排除后输入：{command}"
});
const HOUR = 3_600_000;
/** What only somebody at the terminal of this machine can put right, by the word of the hub for it (modules/watch.mjs): what holds now, and the command. */
const ATTENTION = {
  full: ["Nothing is written any more", "The disk is full. Make room on it, and look in a terminal whether that is enough: {command}", "swarm server show"],
  read: ["The board can only be read", "Its database is damaged. Leave its folder as it is, run swarm doctor, and put a checked backup into an empty folder: {command}", "SWARM_ROOT=NEW_FOLDER swarm server restore BACKUP"],
  history: ["The work stands still", "The record on the disk is older than what the server has last seen. Compare the folder, the other devices and the receipts, restore a backup if something is missing, and only then enter: {command}", "swarm server rest --off"],
  rest: ["The server rests", "Somebody has paused it, or it failed several times in a row. Look for the reason with swarm doctor, and once it is gone enter: {command}", "swarm server rest --off"],
  review: ["Other devices can't come in yet", "The board has been restored. Look through its devices, invitations and rights under Team, then enter in a terminal: {command}", "swarm server access-review --approve"]
};
/** Above every view of this place, for the owner alone. It came with the page, and what the server says of itself afterwards takes its place. */
function attention() {
  if (!state.owner || isPast()) return null;
  const { blockedBy, accessReviewPending } = use("health", "health", {}, { every: 15_000 }).data ?? state, all = [blockedBy, accessReviewPending && "review"].filter((id) => Object.hasOwn(ATTENTION, id || ""));
  return all.length > 0 && h("div", { key: "attention", class: "halts standing", role: "status" }, all.map((id) => { const [title, says, command] = ATTENTION[id]; return h("div", { key: id, class: "halt" }, sign("warn"), h("p", null, h("b", null, t(title)), h("span", null, t(says, { command: h("code", null, command) })))); }));
}

/**
 * What each view shows, what narrows it and how much it holds. What belongs to the whole installation is only for whoever may administer it, and whoever comes to it by a link reads why. A machine or an account of his own, or
 * one that is lent to him, everybody sees; and whoever has joined with a board of his own always finds there what he works with himself.
 */
const VIEWS = {
  connect: { name: "Connections", view: connect, isNow: true, isHis: true, why: "The connections are those of the computer on which the agents run. Open the page there.", size: () => use("harnesses", "harnesses", {}, { every: 15_000 }).data?.length || undefined },
  machines: { name: "Machines", view: machines, isNow: true, isHis: true, isShared: true, size: () => machinesOf(resources("machine").rows).length || undefined },
  limits: { name: "Allowances", view: limits, isNow: true, isHis: true, isShared: true, size: () => accountsOf(resources("account").rows).filter((one) => one.windows?.length).length || undefined },
  tests: { name: "Test runs", view: runs, cuts: runsCuts, size: () => sum(within(amounts("runs"))) || undefined },
  repo: { name: "Repositories", view: repositories },
  troubles: { name: "Troubles", view: troubles, side: reports, size: () => sum(within(amounts("troubles", "open"))) || undefined, cuts: ({ state: which = "open", class: one }) => { const rows = amounts("troubles", which === "all" ? "all" : "open"); return [partChoice("Kind", within(rows), "kind", one, pick("class"), (kind) => CLASS[kind]), select("Status", { open: "Open only", all: "Include solved" }, which, pick("state")), zoneChoice(rows)]; } },
  log: { name: "Log", view: log, cuts: ({ level = "0", area }) => { const all = amounts("log", undefined, { level }), rows = within(all).map((r) => ({ ...r, kind: areaOf(r.kind) })); return [partChoice("Area", rows, "kind", area, pick("area"), (kind) => t(AREAS[kind].name)), select("Level", LEVELS, level, pick("level")), zoneChoice(all)]; } },
  server: { name: "Server", view: server, isNow: true, why: "This server belongs to {who}, who looks after its backups, its entrance and its disk." },
};
/** What failed lately, and how much of it is over. */
function lately() {
  const rows = within(amounts("troubles", "all", isPast() ? {} : { from: Math.floor(Date.now() / HOUR - 24) * HOUR })), n = sum(rows), left = sum(rows, "bad");
  return n > 0 && listing([t(n === 1 ? "1 trouble in 24 hours" : "{n} troubles in 24 hours", { n: count(n) }), left === 0 ? t("all solved") : left < n && t("{n} of them solved", { n: count(n - left) })]);
}

/** Where one comes in: at the connections; in a closed chapter at its troubles, and where it had none at the warnings of its log. */
function entrance({ state: which, class: one, level, area }) {
  if (which || one) return ["troubles"];
  if (level || area) return ["log"];
  if ((state.owner || state.line) && !isPast()) return ["connect"];
  return use("first trouble", "pyramid", { of: "troubles", ...slice(), state: "all" }, { every: 5000 }).data?.length === 0 ? ["log", { level: state.counts.warnings + state.counts.errors ? "2" : "0" }] : ["troubles", { state: "all" }];
}
/** What the swarm works with and how it runs: connections, machines, allowances, test runs, repositories, troubles, the log and the server itself. */
export function operations(params) {
  const mine = Object.entries(VIEWS).filter(([, one]) => !one.isNow || (!isPast() && (state.owner || (one.isHis && state.line) || (one.isShared && one.size() > 0)))), isShut = !isPast() && Boolean(VIEWS[params.show]?.why) && !mine.some(([id]) => id === params.show), [chosen, more] = isShut || mine.some(([id]) => id === params.show) ? [params.show] : entrance(params);
  const { view, cuts, side, name, why } = VIEWS[chosen], own = { ...more, ...params };
  const open = state.sessions.values().filter((s) => !s.ended && !isResting(s)).toArray().length;
  return [
    opening("Operations", [!isPast() && open > 0 && (state.machines.size > 1 ? t("{sessions} on {machines}", { sessions: some(open, "session"), machines: some(state.machines.size, "machine") }) : some(open, "session")), lately()],
      { views: ["View", Object.fromEntries(mine.map(([id, { name, size }]) => [id, { name, note: size && count(size()) !== "0" ? count(size()) : undefined }])), chosen, (show) => refine({ show, state: undefined, class: undefined, area: undefined, level: undefined, event: undefined })], side: side?.(), cuts: cuts?.(own) }),
    attention(),
    isShut ? blank(t("{view} isn't open to you", { view: t(name) }), t(why, { who: nameOf(state.line?.by ?? "user") })) : guarded(chosen, () => view(own), h("div", { key: chosen, class: "shown " + chosen })),
  ];
}
