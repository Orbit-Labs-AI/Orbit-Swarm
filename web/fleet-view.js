import { bars, curves, set, still, valid } from "./chart.js";
import { h } from "./dom.js";
import { inner } from "./pane.js";
import { empty, group, opening, pick, tabs } from "./parts.js";
import { refine } from "./route.js";
import { learn, t } from "./say.js";
import { present, use } from "./store.js";
import { clock, count, day, percent, span } from "./words.js";

learn({
  Fleet: "集群",
  "7 days": "7天",
  "30 days": "30天",
  All: "全部",
  "Time range": "时间范围",
  Statistics: "统计",
  "Statistics are unavailable.": "暂时无法读取统计数据。",
  "Reporting installations": "上报安装数",
  Installations: "安装数",
  Versions: "版本",
  Systems: "系统",
  "What fails most": "最常见故障",
  "Distinct installations sending anonymous daily counts.": "发送每日匿名统计的独立安装数。",
  "Distinct reporting installations by Orbit Swarm version.": "按 Orbit Swarm 版本分布的上报安装数。",
  "Distinct reporting installations by operating system and architecture.": "按操作系统和架构分布的上报安装数。",
  "Each point covers {span}; drag to zoom.": "每点代表{span}，拖动可放大。",
  "Shown once at least 5 installations report.": "达到 5 个上报安装后显示。",
  "No reports in this interval.": "该时段暂无上报。",
  "Unusual surge in new installations": "新安装数量异常激增",
  "{n} hidden below 5": "另有 {n} 项少于 5 个安装已隐藏",
  "Faults with fewer than 3 installations are hidden.": "影响少于 3 个安装的故障已隐藏。",
  "No faults reported in this interval.": "该时段暂无故障上报。",
  "Error site": "故障位置",
  Unusual: "异常",
  "Prior 4 weeks": "前 4 周",
  Breakdown: "分布",
  "Version quality": "各版本质量",
  Version: "版本",
  "Crash-free": "无崩溃率",
  "First pass": "一次通过率",
  "Guard false alarm": "守卫误报率",
  "Feature usage": "功能使用",
  Feature: "功能",
  Share: "占比",
  "Estimated total": "估算总量",
  "Site #{n}": "位置 #{n}",
});

const DAY = 86_400_000, FLEET_TIMES = { week: "7 days", month: "30 days", all: "All" }, FLEET_SPANS = { week: 7 * DAY, month: 30 * DAY };
const labelAt = (at) => day(at) + " " + clock(at), timeOf = ({ since, until }) => labelAt(since) + " – " + (day(since) === day(until) ? clock(until) : labelAt(until));
const num = (value) => (value === null || value === undefined ? null : Number(value));

function noteCard(key, title, tip, value, note) {
  return h("figure", { key, class: "sc-figure" },
    h("figcaption", null, h("div", { class: "sc-name" }, h("h3", { tip, tabindex: 0 }, title), value !== undefined && h("strong", null, set(value)))),
    h("p", { class: "soft" }, note));
}

function installsCard(figure, data) {
  const title = t("Reporting installations"), tip = t("Distinct installations sending anonymous daily counts.");
  if (!figure) return still("fleet-installs", title);
  const total = num(figure.value), spike = figure.gaps?.spike?.length ? t("Unusual surge in new installations") : undefined;
  const pts = (figure.lines?.[0]?.points ?? []).map(num);
  if (pts.filter(valid).length >= 3 && data.slots?.length >= 2) {
    const step = DAY, series = { step, start: data.slots.length > 2 ? data.slots[1] - step : data.slots[0], count: data.slots.length - 1, edges: data.slots.slice(0, -1) };
    const line = { key: "all", name: t("Installations"), tone: "var(--ai)", values: pts, isTitled: true, sign: "line/stats-fleet-installs" };
    return curves("fleet-installs", title, series, [line], count, {
      tip, axisTip: t("Each point covers {span}; drag to zoom.", { span: span(step) }),
      lead: { figure: total !== null ? count(total) : undefined, says: spike }, integral: true, shape: "ground",
    });
  }
  const note = figure.gaps?.suppressed ? t("Shown once at least 5 installations report.") : spike ?? t("No reports in this interval.");
  return noteCard("fleet-installs", title, tip, total !== null ? count(total) : undefined, note);
}

function partitionCard(id, title, tip, figure, field, total, tone) {
  if (!figure) return still(id, title);
  const rows = figure.rows ?? [];
  const visible = rows.filter((r) => !r.suppressed && num(r.sources) > 0).map((r) => ({
    key: String(r[field]), name: String(r[field]), value: num(r.sources),
    share: total > 0 ? num(r.sources) / total : undefined,
  }));
  const hidden = rows.find((r) => r.suppressed);
  const says = hidden ? t("{n} hidden below 5", { n: count(hidden.categories ?? 1) }) : undefined;
  if (visible.length > 0) {
    return bars(id, title, visible, count, { tone, tip, lead: { figure: count(visible.length), says } });
  }
  const note = figure.gaps?.suppressed || hidden ? t("Shown once at least 5 installations report.") : t("No reports in this interval.");
  return noteCard(id, title, tip, undefined, note);
}

function faultsTable(figure) {
  const title = t("What fails most"), rows = figure?.rows ?? [];
  const suppressed = figure?.gaps?.suppressed;
  if (!rows.length) {
    return h("section", { key: "table fleet-faults", class: "sc-table" },
      group(title),
      h("p", { class: "soft" }, suppressed ? t("Faults with fewer than 3 installations are hidden.") : t("No faults reported in this interval.")));
  }
  const most = Math.max(1, ...rows.map((r) => num(r.sources) ?? 0));
  const splitText = (row) => {
    const parts = [];
    if (row.byVersion?.length) parts.push(row.byVersion.map((v) => v.version + " (" + count(v.sources) + ")").join(", "));
    if (row.bySystem?.length) parts.push(row.bySystem.map((s) => s.system + " (" + count(s.sources) + ")").join(", "));
    return parts.join(" · ") || "—";
  };
  return h("section", { key: "table fleet-faults", class: "sc-table" },
    group(title, suppressed ? t("Faults with fewer than 3 installations are hidden.") : null),
    h("div", { class: "scroll", tabindex: 0 }, h("table", null,
      h("thead", null, h("tr", null,
        h("th", { scope: "col" }, t("Error site")),
        h("th", { scope: "col" }, t("Installations")),
        h("th", { scope: "col" }, t("Prior 4 weeks")),
        h("th", { scope: "col" }, t("Breakdown")))),
      h("tbody", null, rows.slice(0, 12).map((row, i) => h("tr", { key: i },
        h("th", { scope: "row" },
          h("span", null, (row.place || t("Site #{n}", { n: row.site })) + " · " + row.code),
          row.odd ? h("em", { class: "mark bad" }, t("Unusual")) : null),
        h("td", { class: "sc-bar", style: "--share:" + Math.min(1, (num(row.sources) ?? 0) / most).toFixed(3) + ";--tone:var(--bad)" }, set(count(row.sources))),
        h("td", null, Array.isArray(row.prev4) ? row.prev4.map(count).join(" · ") : "—"),
        h("td", null, splitText(row))))))));
}

function qualityTable(figure) {
  const rows = figure?.rows ?? [];
  if (!rows.length) return null;
  const pct = (ci) => (ci?.value == null ? "—" : set(percent(ci.value)));
  return h("section", { key: "table fleet-quality", class: "sc-table" },
    group(t("Version quality")),
    h("div", { class: "scroll", tabindex: 0 }, h("table", null,
      h("thead", null, h("tr", null,
        h("th", { scope: "col" }, t("Version")),
        h("th", { scope: "col" }, t("Installations")),
        h("th", { scope: "col" }, t("Crash-free")),
        h("th", { scope: "col" }, t("First pass")),
        h("th", { scope: "col" }, t("Guard false alarm")))),
      h("tbody", null, rows.slice(0, 8).map((row, i) => h("tr", { key: i },
        h("th", { scope: "row" }, row.version),
        h("td", null, set(count(row.sources))),
        h("td", null, pct(row.crashFree)),
        h("td", null, pct(row.firstPass)),
        h("td", null, pct(row.guardFalseAlarm))))))));
}

function usageTable(figure) {
  const rows = figure?.rows ?? [];
  if (!rows.length) return null;
  const most = Math.max(1, ...rows.map((r) => num(r.sources) ?? 0));
  return h("section", { key: "table fleet-use", class: "sc-table" },
    group(t("Feature usage")),
    h("div", { class: "scroll", tabindex: 0 }, h("table", null,
      h("thead", null, h("tr", null,
        h("th", { scope: "col" }, t("Feature")),
        h("th", { scope: "col" }, t("Installations")),
        h("th", { scope: "col" }, t("Share")),
        h("th", { scope: "col" }, t("Estimated total")))),
      h("tbody", null, rows.slice(0, 10).map((row, i) => h("tr", { key: i },
        h("th", { scope: "row" }, row.name),
        h("td", { class: "sc-bar", style: "--share:" + Math.min(1, (num(row.sources) ?? 0) / most).toFixed(3) + ";--tone:var(--ai)" }, set(count(row.sources))),
        h("td", null, row.share == null ? "—" : set(percent(row.share))),
        h("td", null, row.about == null ? "—" : "~" + set(count(row.about)))))))));
}

/** The four fleet figures on a telemetry receiver: reporting installations, versions, systems, and what fails most. */
export function fleetView(params, views, tab) {
  const time = Object.hasOwn(FLEET_TIMES, params.time) ? params.time : "month";
  const end = Math.floor(present() / 60_000) * 60_000;
  const since = FLEET_SPANS[time] ? end - FLEET_SPANS[time] : end - 90 * DAY;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const base = { since, until: end, step: "day", tz };
  const core = use("fleet core", "figures", { ...base, names: "fleet.installs,fleet.faults,fleet.use,fleet.quality" }, { every: 30_000 });
  const vers = use("fleet versions", "figures", { ...base, names: "fleet.installs", by: "version" }, { every: 30_000 });
  const syss = use("fleet systems", "figures", { ...base, names: "fleet.installs", by: "system" }, { every: 30_000 });
  const data = core.data;
  const of = (name) => data?.figures?.find((f) => f.name === name);
  const installs = of("fleet.installs"), faults = of("fleet.faults"), quality = of("fleet.quality"), usage = of("fleet.use");
  const total = num(installs?.value) ?? 0;
  const room = inner(), across = room >= 960 ? 3 : room >= 560 ? 2 : 1;
  const tables = [faultsTable(faults), qualityTable(quality), usageTable(usage)].filter(Boolean);
  return [
    opening("Statistics", [data && timeOf(data)], {
      cuts: [tabs("Time range", FLEET_TIMES, time, (choice) => refine({ time: choice, from: undefined, to: undefined }))],
      views: ["Statistics", Object.fromEntries(Object.entries(views).map(([id, { name }]) => [id, name])), tab, pick("tab")],
    }),
    core.error ? empty("Statistics are unavailable.") : h("div", { class: "sc-body", key: "fleet", "aria-busy": data ? null : "true" },
      h("div", { class: "sc-charts", key: "charts", style: "--across: " + across },
        installsCard(installs, data ?? {}),
        partitionCard("fleet-versions", t("Versions"), t("Distinct reporting installations by Orbit Swarm version."), vers.data?.figures?.[0], "version", total, "var(--ai)"),
        partitionCard("fleet-systems", t("Systems"), t("Distinct reporting installations by operating system and architecture."), syss.data?.figures?.[0], "system", total, "var(--good)")),
      h("div", { class: "sc-tables", key: "tables" }, tables)),
  ];
}
