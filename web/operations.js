import { connect } from "./connect-view.js";
import { h } from "./dom.js";
import { guarded } from "./guarded.js";
import { areaOf, AREAS, LEVELS, log, troubles } from "./log-view.js";
import { amounts, partChoice, sum, within, zoneChoice } from "./parted.js";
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
  Connections: "接入", "Test runs": "测试运行", Repositories: "代码库", Server: "服务器", Log: "日志", Troubles: "故障", View: "视图", Status: "状态", Level: "级别", Area: "范围", "Open only": "未解决", "Include solved": "包括已解决",
  "{view} isn't open to you": "{view}没有对你开放", "This server belongs to {who}, who looks after its backups, its entrance and its disk.": "这台服务器由{who}管理，备份、入口和磁盘都由对方负责。", "The connections are those of the computer on which the agents run. Open the page there.": "这里显示的是运行 Agent 的那台电脑的接入，请在那台电脑上打开页面。",
  "{sessions} on {machines}": "{sessions}在{machines}上", "# machine": "{n}台机器", "{n} troubles in 24 hours": "近 24 小时 {n} 个故障", "1 trouble in 24 hours": "近 24 小时 1 个故障", "{n} of them solved": "{n} 个已解决", "all solved": "已全部解决",
});
const HOUR = 3_600_000;

/**
 * What each view shows, what narrows it and how much it holds. What belongs to the whole installation is only for whoever may administer it, and whoever comes to it by a link reads why. A machine or an account of his own, or
 * one that is lent to him, everybody sees; and whoever has joined with a board of his own always finds there what he works with himself.
 */
const VIEWS = {
  connect: { name: "Connections", view: connect, isNow: true, isHis: true, why: "The connections are those of the computer on which the agents run. Open the page there.", size: () => use("harnesses", "harnesses", {}, { every: 15_000 }).data?.length || undefined },
  machines: { name: "Machines", view: machines, isNow: true, isHis: true, isShared: true, size: () => machinesOf(resources().rows).length || undefined },
  limits: { name: "Allowances", view: limits, isNow: true, isHis: true, isShared: true, size: () => accountsOf(resources().rows).filter((one) => one.windows?.length).length || undefined },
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
    isShut ? blank(t("{view} isn't open to you", { view: t(name) }), t(why, { who: nameOf(state.line?.by ?? "user") })) : guarded(chosen, () => view(own), h("div", { key: chosen, class: "shown " + chosen })),
  ];
}
