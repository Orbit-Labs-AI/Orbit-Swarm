import { wilson } from "./quality.mjs";
import { shapeFigure } from "./read-slice.mjs";
import { REPORTED_KEY, formatUtcDay, loadTelemetryManifest, utcDayFromMs, weekStartDay } from "./telemetry-wire.mjs";
import { MIN_GENERAL_CELL, MIN_FAULT_CELL, MIN_FAULT_SPLIT, MIN_CROSS_CELL, SUM_CALIBRATION,
  detectOddFaults, suppressPartition, suppressCrossTable } from "./fleet.mjs";

const readers = {
  "fleet.installs": figureFleetInstalls, "fleet.use": figureFleetUse,
  "fleet.faults": figureFleetFaults, "fleet.quality": figureFleetQuality
};

export function fleetSummary(hub, name, slots, by) {
  if (!Object.hasOwn(readers,name) || !Array.isArray(slots) || slots.length < 2 || slots.length > 401 ||
      !slots.every((v,i) => Number.isFinite(v) && (!i || v>slots[i-1])) ||
      (by && by !== "version" && by !== "system")) throw Error("invalid fleet request");
  if (!hub.setting("collect")) throw Error("fleet collection is off");
  return readers[name](hub,{ slots, by });
}

export const fleetFigures = Object.fromEntries(Object.keys(readers).map(name => [name, (hub,ctx) => {
  const { slots, by } = ctx;
  return "access" in hub ? hub.fleet(name, slots, by) : fleetSummary(hub, name, slots, by);
}]));

function spanDayRange(since, until) {
  const d0 = utcDayFromMs(since);
  const d1 = Math.max(d0, utcDayFromMs(Math.max(since, until - 1)));
  return { d0, d1 };
}

function queryFleetCounts(store, name, { d0, d1, version = "", system = "" }) {
  // Prefer raw daily figure rows when present for exact multi-day distinct source counts; fall back to materialized weekly fleet.
  const hasDaily = Boolean(store.value(
    "SELECT 1 FROM figure WHERE day >= ? AND day <= ? LIMIT 1", d0, d1
  ));
  if (hasDaily) {
    const conds = ["day >= ?", "day <= ?", "name = ?"], vals = [d0, d1, name];
    if (version) { conds.push("version = ?"); vals.push(version); }
    if (system) { conds.push("system = ?"); vals.push(system); }
    const row = store.get(
      "SELECT COUNT(DISTINCT source) AS sources, COALESCE(SUM(step), 0) AS low FROM figure WHERE " + conds.join(" AND "),
      ...vals
    );
    return { sources: Number(row?.sources ?? 0), low: Number(row?.low ?? 0), fromDaily: true };
  }
  const w0 = weekStartDay(d0), w1 = weekStartDay(d1);
  // Sealed weekly rows cannot be summed across weeks as distinct installations; use max weekly distinct or single-week exact.
  const rows = store.all(
    "SELECT week, sources, low FROM fleet WHERE week >= ? AND week <= ? AND name = ? AND version = ? AND system = ?",
    w0, w1, name, version, system
  );
  if (!rows.length) return { sources: 0, low: 0, fromDaily: false };
  const sources = rows.length === 1 ? rows[0].sources : Math.max(...rows.map(r => r.sources));
  const low = rows.reduce((s, r) => s + r.low, 0);
  return { sources, low, fromDaily: false };
}

/** Figure: fleet.installs — active reporting installations (distinct source IDs from 'reported'). */
function figureFleetInstalls(hub, ctx) {
  const store = hub.store;
  const { slots, by } = ctx;
  const since = ctx.since ?? slots[0], until = ctx.until ?? slots.at(-1);
  const baseMeta = {
    name: "fleet.installs", group: "fleet", title: "Reporting installations", zh: "上报安装数",
    unit: "count", adds: false
  };
  const { d0, d1 } = spanDayRange(since, until);
  const overall = queryFleetCounts(store, REPORTED_KEY, { d0, d1 });

  const totalShown = overall.sources >= MIN_GENERAL_CELL ? overall.sources : null;
  const gaps = {};
  if (overall.sources > 0 && overall.sources < MIN_GENERAL_CELL) gaps.suppressed = "fewer than 5";

  const spikeWeeks = store.all("SELECT week, new_sources FROM fleet_seal WHERE week >= ? AND week <= ? AND spike = 1", weekStartDay(d0), weekStartDay(d1))
        .map(r => ({ week: formatUtcDay(r.week), newSources: r.new_sources }));
  if (spikeWeeks.length) gaps.spike = spikeWeeks;

  // Per-slot distinct sources (suppressed below 5).
  const seriesValues = [];
  for (let i = 0; i < slots.length - 1; i++) {
    const r = spanDayRange(slots[i], slots[i + 1]);
    const c = queryFleetCounts(store, REPORTED_KEY, r);
    seriesValues.push(c.sources >= MIN_GENERAL_CELL ? c.sources : null);
  }

  let rows = null;
  let splitMeta = null;
  if (by === "version" || by === "system") {
    const col = by;
    const rawCells = overall.fromDaily
      ? store.all(
          `SELECT ${col} AS key, COUNT(DISTINCT source) AS sources, COALESCE(SUM(step), 0) AS low
           FROM figure WHERE day >= ? AND day <= ? AND name = ? GROUP BY ${col} ORDER BY sources DESC, key ASC`,
          d0, d1, REPORTED_KEY
        )
      : store.all(
            `SELECT ${col} AS key, MAX(sources) AS sources, SUM(low) AS low
             FROM fleet WHERE week >= ? AND week <= ? AND name = ? AND ${col} != '' AND ${col === "version" ? "system" : "version"} = ''
             GROUP BY ${col} ORDER BY sources DESC, key ASC`,
            weekStartDay(d0), weekStartDay(d1), REPORTED_KEY
          );
    const sup = suppressPartition(rawCells, { minCell: MIN_GENERAL_CELL, total: overall.sources });
    rows = sup.visible.map(c => ({ [col]: c.key, sources: c.sources }));
    if (sup.remainder) rows.push({ [col]: sup.remainder.label, sources: null, suppressed: true, categories: sup.remainder.categories });
    if (sup.totalSuppressed) gaps.suppressed = "fewer than 5";
    const keys = sup.visible.map(c => c.key);
    splitMeta = { by, groups: keys, keys, titles: keys };
  } else {
    // Also attach crossed version x system summary only for cells >= 10 with 2D complementary suppression.
    const crossRaw = overall.fromDaily
      ? store.all(
          `SELECT version, system, COUNT(DISTINCT source) AS sources
           FROM figure WHERE day >= ? AND day <= ? AND name = ? GROUP BY version, system`,
          d0, d1, REPORTED_KEY
        )
      : [];
    if (crossRaw.length) {
      const sup2d = suppressCrossTable(crossRaw, { minCross: MIN_CROSS_CELL, hasMarginals: true });
      rows = sup2d.visible.map(c => ({ version: c.version, system: c.system, sources: c.sources }));
      if (sup2d.remainder) rows.push({ version: sup2d.remainder.label, system: sup2d.remainder.label, sources: null, suppressed: true });
    }
  }

  return {
    figure: shapeFigure({
      ...baseMeta,
      value: gaps.suppressed ? null : totalShown,
      n: gaps.suppressed ? null : totalShown,
      lines: [{ key: "all", n: totalShown, value: totalShown, low: null, high: null, points: seriesValues }],
      rows,
      gaps: Object.keys(gaps).length ? gaps : null
    }),
    splitMeta
  };
}

/** Figure: fleet.use — features & harnesses used, distinct sources + calibrated 1.36x "about" sum estimate. */
function figureFleetUse(hub, ctx) {
  const store = hub.store;
  const { slots, by } = ctx;
  const since = ctx.since ?? slots[0], until = ctx.until ?? slots.at(-1);
  const baseMeta = {
    name: "fleet.use", group: "fleet", title: "Fleet feature usage", zh: "功能使用分布",
    unit: "count", adds: false
  };
  const { d0, d1 } = spanDayRange(since, until);
  const overall = queryFleetCounts(store, REPORTED_KEY, { d0, d1 });
  const active = overall.sources;

  const rawCounters = overall.fromDaily
    ? store.all(
        `SELECT name, COUNT(DISTINCT source) AS sources, COALESCE(SUM(step), 0) AS low
         FROM figure WHERE day >= ? AND day <= ? AND name != ? AND name NOT LIKE 'crash|%'
         GROUP BY name ORDER BY sources DESC, name ASC`,
        d0, d1, REPORTED_KEY
      )
    : store.all(
          `SELECT name, MAX(sources) AS sources, SUM(low) AS low
           FROM fleet WHERE week >= ? AND week <= ? AND version = '' AND system = '' AND name != ? AND name NOT LIKE 'crash|%'
           GROUP BY name ORDER BY sources DESC, name ASC`,
          weekStartDay(d0), weekStartDay(d1), REPORTED_KEY
        );

  const rows = [];
  let suppressedCells = 0;
  for (const r of rawCounters) {
    if (r.sources < MIN_GENERAL_CELL) {
      suppressedCells++;
      continue;
    }
    const row = {
      name: r.name,
      sources: r.sources,
      share: active >= MIN_GENERAL_CELL ? r.sources / active : null,
      about: Math.round(r.low * SUM_CALIBRATION),
      aboutKind: "estimate",
      low: r.low
    };
    if (by === "version" || by === "system") {
      const subRaw = overall.fromDaily
        ? store.all(
            `SELECT ${by} AS key, COUNT(DISTINCT source) AS sources, COALESCE(SUM(step), 0) AS low
             FROM figure WHERE day >= ? AND day <= ? AND name = ? GROUP BY ${by}`,
            d0, d1, r.name
          )
        : [];
      const sup = suppressPartition(subRaw, { minCell: MIN_GENERAL_CELL, total: r.sources });
      row.splits = sup.visible.map(s => ({ [by]: s.key, sources: s.sources, about: Math.round(s.low * SUM_CALIBRATION) }));
      if (sup.remainder) row.remainder = sup.remainder;
      if (sup.totalSuppressed) continue;
    }
    rows.push(row);
  }

  return {
    figure: shapeFigure({
      ...baseMeta,
      value: active >= MIN_GENERAL_CELL ? rows.length : null,
      n: active >= MIN_GENERAL_CELL ? active : null,
      rows,
      gaps: suppressedCells > 0 ? { suppressed: suppressedCells + " counters fewer than 5" } : null
    }),
    splitMeta: by === "version" || by === "system" ? { by, keys: [...new Set(rows.flatMap(r => r.splits.map(s => s[by])))] } : null
  };
}

/** Figure: fleet.faults — site/code faults table, odd ones first, 3-source min (no version/system until 10). */
function figureFleetFaults(hub, ctx) {
  const store = hub.store;
  const until = ctx.until ?? ctx.slots.at(-1);
  const baseMeta = {
    name: "fleet.faults", group: "fleet", title: "Fleet faults", zh: "集群故障",
    unit: "count", adds: false
  };
  const endDay = utcDayFromMs(Math.max(0, until - 1));
  const curStart = endDay - 6;
  const analysis = detectOddFaults(hub, { day: endDay, openTrouble: false });
  const manifest = loadTelemetryManifest();
  const sitePlace = (site, version) => {
    if (version && manifest.releases[version]?.sites?.has(site)) return manifest.releases[version].sites.get(site);
    for (const rel of Object.values(manifest.releases)) if (rel.sites?.has(site)) return rel.sites.get(site);
    return null;
  };

  const rows = [];
  let suppressedCount = 0;
  for (const f of analysis.faults) {
    if (f.k < MIN_FAULT_CELL) {
      suppressedCount++;
      continue;
    }
    const name = "crash|" + f.site + "|" + f.code;
    let byVersion = null;
    let bySystem = null;
    // Faults below 10 sources NEVER expose version or system breakdown (§4.13).
    if (f.k >= MIN_FAULT_SPLIT) {
      const vRaw = store.all(
        "SELECT version AS key, COUNT(DISTINCT source) AS sources FROM figure WHERE day >= ? AND day <= ? AND name = ? AND step > 0 GROUP BY version",
        curStart, endDay, name
      );
      const sRaw = store.all(
        "SELECT system AS key, COUNT(DISTINCT source) AS sources FROM figure WHERE day >= ? AND day <= ? AND name = ? AND step > 0 GROUP BY system",
        curStart, endDay, name
      );
      const vSup = suppressPartition(vRaw, { minCell: MIN_GENERAL_CELL, total: f.k });
      const sSup = suppressPartition(sRaw, { minCell: MIN_GENERAL_CELL, total: f.k });
      byVersion = vSup.visible.map(x => ({ version: x.key, sources: x.sources }));
      bySystem = sSup.visible.map(x => ({ system: x.key, sources: x.sources }));
    }

    rows.push({
      site: f.site,
      place: sitePlace(f.site, f.affectedVersion),
      code: f.code,
      sources: f.k,
      prev4: f.prev4,
      sinceVersion: f.k >= MIN_FAULT_SPLIT ? f.sinceVersion : null,
      odd: f.odd,
      p0: f.p0,
      pValue: f.pValue,
      spike: f.spike,
      needsConfirmation: f.needsConfirmation,
      byVersion,
      bySystem
    });
  }

  const oddCount = rows.filter(r => r.odd).length;
  return {
    figure: shapeFigure({
      ...baseMeta,
      value: rows.length,
      n: analysis.n >= MIN_GENERAL_CELL ? analysis.n : null,
      beside: { name: "odd", title: "unusual faults", zh: "异常故障", unit: "count", value: oddCount },
      rows,
      gaps: (suppressedCount > 0 || analysis.spike)
        ? {
            ...(suppressedCount > 0 ? { suppressed: suppressedCount + " faults fewer than 3" } : {}),
            ...(analysis.spike ? { spike: "new-source spike (>3x); human confirmation required" } : {})
          }
        : null
    })
  };
}

/** Figure: fleet.quality — by version: first-pass rate, guard false-alarm rate, and crash-free share with Wilson intervals. */
function figureFleetQuality(hub, ctx) {
  const store = hub.store;
  const since = ctx.since ?? ctx.slots[0], until = ctx.until ?? ctx.slots.at(-1);
  const baseMeta = {
    name: "fleet.quality", group: "fleet", title: "Fleet quality by version", zh: "各版本质量",
    unit: "share", adds: false
  };
  const { d0, d1 } = spanDayRange(since, until);
  const overall = queryFleetCounts(store, REPORTED_KEY, { d0, d1 });
  if (!overall.fromDaily) {
    return { figure: shapeFigure({ ...baseMeta, value: null, rows: [] }) };
  }

  const versionsRaw = store.all(
    `SELECT version AS key, COUNT(DISTINCT source) AS sources
     FROM figure WHERE day >= ? AND day <= ? AND name = ? GROUP BY version ORDER BY version ASC`,
    d0, d1, REPORTED_KEY
  );
  const sup = suppressPartition(versionsRaw, { minCell: MIN_GENERAL_CELL, total: overall.sources });

  const rows = [];
  let totalCrashFree = 0, totalActive = 0;

  for (const v of sup.visible) {
    const ver = v.key;
    const active = v.sources;
    const totals = store.get(`SELECT
        count(DISTINCT source) FILTER (WHERE name LIKE 'crash|%' AND step>0) crashed,
        sum(step) FILTER (WHERE name LIKE 'model.good.%') good,
        sum(step) FILTER (WHERE name LIKE 'model.bad.%') bad,
        sum(step) FILTER (WHERE name LIKE 'task.done.%') done,
        sum(step) FILTER (WHERE name='task.round.fault') faults,
        sum(step) FILTER (WHERE name LIKE 'guard.wrong.%') wrong,
        sum(step) FILTER (WHERE name LIKE 'guard.right.%') correct
      FROM figure WHERE day>=? AND day<=? AND version=?`,d0,d1,ver);
    const crashFreeCount = Math.max(0,active-totals.crashed);
    totalCrashFree += crashFreeCount;
    totalActive += active;
    const judged = totals.good + totals.bad;
    const fpGood = judged ? totals.good ?? 0 : Math.max(0,totals.done-totals.faults);
    const fpTotal = judged || totals.done || 0;
    const gWrong = totals.wrong ?? 0, gTotal = gWrong + totals.correct;
    rows.push({
      version: ver,
      sources: active,
      firstPass: wilson(fpGood, fpTotal, { minN: 5 }),
      guardFalseAlarm: wilson(gWrong, gTotal, { minN: 5 }),
      crashFree: wilson(crashFreeCount, active, { minN: 5 })
    });
  }

  const mainCi = !sup.totalSuppressed && totalActive >= MIN_GENERAL_CELL
    ? wilson(totalCrashFree, totalActive, { minN: 5 })
    : { value: null, low: null, high: null, n: null };

  return {
    figure: shapeFigure({
      ...baseMeta,
      value: mainCi.value,
      low: mainCi.low,
      high: mainCi.high,
      n: mainCi.n,
      rows,
      gaps: sup.remainder ? { suppressed: sup.remainder.label + " (" + sup.remainder.categories + " versions)" } : null
    })
  };
}
