import { isOddFault } from "./quality.mjs";
import { REPORTED_KEY, formatUtcDay, parseCrashKey, utcDayFromMs, weekStartDay } from "./telemetry-wire.mjs";

export const SUM_CALIBRATION = 1.36;
export const MIN_GENERAL_CELL = 5;
export const MIN_FAULT_CELL = 3;
export const MIN_FAULT_SPLIT = 10;
export const MIN_CROSS_CELL = 10;
export const DAILY_RETENTION_DAYS = 100;
export const MATERIALIZE_LAG_DAYS = 2;
export const NEW_SOURCE_SPIKE_RATIO = 3;

export const FLEET_SQL = `
CREATE TABLE IF NOT EXISTS figure (
  day INTEGER NOT NULL,
  source TEXT NOT NULL,
  name TEXT NOT NULL,
  step INTEGER NOT NULL,
  version TEXT NOT NULL,
  system TEXT NOT NULL,
  age INTEGER NOT NULL,
  PRIMARY KEY (day, source, name)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS figure_day_name ON figure(day, name);
CREATE INDEX IF NOT EXISTS figure_counter ON figure(name, day, source);
CREATE INDEX IF NOT EXISTS figure_active ON figure(source, name, day);
CREATE TABLE IF NOT EXISTS fleet (
  week INTEGER NOT NULL,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  system TEXT NOT NULL,
  sources INTEGER NOT NULL,
  low INTEGER NOT NULL,
  PRIMARY KEY (week, name, version, system)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS fleet_seal (
  week INTEGER PRIMARY KEY,
  sealed_at INTEGER NOT NULL,
  new_sources INTEGER NOT NULL DEFAULT 0,
  spike INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
`;

export function suppressPartition(cells, { minCell = MIN_GENERAL_CELL, total = null } = {}) {
  const list = cells.map(c => ({ ...c, suppressed: false, complementary: false }));
  if (total != null && total > 0 && total < minCell) {
    for (const c of list) c.suppressed = true;
    return {
      visible: [],
      suppressedCount: list.length,
      totalSuppressed: true,
      remainder: list.length ? { label: "fewer than " + minCell, categories: list.length } : null
    };
  }

  let suppressed = [];
  for (const c of list) {
    if (c.sources > 0 && c.sources < minCell) {
      c.suppressed = true;
      suppressed.push(c);
    }
  }

  let totalSuppressed = false;
  if (suppressed.length === 1 && total != null) {
    const candidates = list
      .filter(c => !c.suppressed && c.sources > 0)
      .sort((a, b) => a.sources - b.sources || String(a.key).localeCompare(String(b.key)));
    if (candidates.length >= 1) {
      candidates[0].suppressed = true;
      candidates[0].complementary = true;
      suppressed.push(candidates[0]);
    } else {
      totalSuppressed = true;
    }
  }

  const visible = list.filter(c => !c.suppressed && c.sources >= minCell);
  return {
    visible,
    suppressedCount: suppressed.length,
    totalSuppressed,
    remainder: suppressed.length > 0 ? { label: "fewer than " + minCell, categories: suppressed.length } : null
  };
}

/**
 * Server-side 2D suppression for version x system tables (never crossed below minCross = 10),
 * applying iterative row/column complementary suppression so marginals cannot recover a suppressed cell.
 */
export function suppressCrossTable(cells, { minCross = MIN_CROSS_CELL, hasMarginals = true } = {}) {
  const grid = cells.map(c => ({ ...c, suppressed: c.sources > 0 && c.sources < minCross, complementary: false }));
  if (hasMarginals) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const dim of ["version", "system"]) {
        const groups = new Map();
        for (const c of grid) {
          const k = c[dim];
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k).push(c);
        }
        for (const members of groups.values()) {
          const sup = members.filter(m => m.suppressed);
          if (sup.length === 1) {
            const vis = members
              .filter(m => !m.suppressed && m.sources > 0)
              .sort((a, b) => a.sources - b.sources || String(a.version + "|" + a.system).localeCompare(String(b.version + "|" + b.system)));
            if (vis.length >= 1) {
              vis[0].suppressed = true;
              vis[0].complementary = true;
              changed = true;
            }
          }
        }
      }
    }
  }
  const visible = grid.filter(c => !c.suppressed && c.sources >= minCross);
  const suppressedCount = grid.filter(c => c.suppressed).length;
  return {
    visible,
    suppressedCount,
    remainder: suppressedCount > 0 ? { label: "fewer than " + minCross, categories: suppressedCount } : null
  };
}

function newSources(store, first) {
  return store.value(`SELECT count(DISTINCT cur.source) FROM figure cur
    WHERE cur.day>=? AND cur.day<? AND cur.name=? AND NOT EXISTS (
      SELECT 1 FROM figure prev WHERE prev.source=cur.source AND prev.name=cur.name AND prev.day>=? AND prev.day<?
    )`, first, first + 7, REPORTED_KEY, first - 28, first);
}

function isSpike(n, prior) {
  const typical = prior.length && prior.reduce((s,v) => s+v,0) / prior.length;
  return typical > 0 && n >= 3 && n > NEW_SOURCE_SPIKE_RATIO * typical;
}

export function materializeFleetWeek(store, weekDay, { now = Date.now(), force = false } = {}) {
  const week = weekStartDay(weekDay);
  if (!force && utcDayFromMs(now) < week + 7 + MATERIALIZE_LAG_DAYS) {
    return { materialized: false, reason: "too-early", week };
  }
  return store.tx(() => {
    let inserted = 0;
    store.run("DELETE FROM fleet WHERE week=?", week);
    // One source can change versions within a week. Count each marginal independently.
    for (const version of ["version","''"]) for (const system of ["system","''"]) {
      inserted += store.run(`INSERT INTO fleet(week,name,version,system,sources,low)
        SELECT ?,name,${version},${system},count(DISTINCT source),sum(step)
        FROM figure WHERE day>=? AND day<? GROUP BY 2,3,4`, week,week,week+7).changes;
    }
    const n = newSources(store, week);
    const prior = store.all("SELECT new_sources FROM fleet_seal WHERE week<? AND NOT spike ORDER BY week DESC LIMIT 8",week);
    const spike = isSpike(n,prior.map(r => r.new_sources));
    store.run("INSERT OR REPLACE INTO fleet_seal(week,sealed_at,new_sources,spike) VALUES(?,?,?,?)",week,now,n,+spike);
    return { materialized: true, week, inserted, newSources: n, spike };
  });
}

export function pruneDailyFigures(store, { now = Date.now(), retentionDays = DAILY_RETENTION_DAYS } = {}) {
  const cutoff = utcDayFromMs(now) - retentionDays;
  return store.tx(() => {
    let removed = 0;
    for (const { day } of store.each("SELECT DISTINCT day FROM figure WHERE day<? ORDER BY day LIMIT 100", cutoff)) {
      if (store.value("SELECT 1 FROM fleet_seal WHERE week=?",weekStartDay(day))) {
        removed += store.run("DELETE FROM figure WHERE day=?",day).changes;
      }
    }
    return removed;
  });
}

function active(store, start) {
  return store.value("SELECT count(DISTINCT source) FROM figure WHERE name=? AND day>=? AND day<?",
    REPORTED_KEY,start,start+7);
}

export function detectOddFaults(hub, { day = utcDayFromMs(hub.now())-1, now = hub.now(), threshold, openTrouble = true } = {}) {
  const { store } = hub;
  const d = day ?? utcDayFromMs(now)-1, start = d-6;
  const n = active(store,start), prior = [4,3,2,1].map(w => start-7*w);
  const previous = prior.map(first => active(store,first));
  const b = previous.reduce((s,v) => s+v,0);
  const spike = !!store.value("SELECT 1 FROM fleet_seal WHERE week IN (?,?) AND spike=1",weekStartDay(start),weekStartDay(d)) ||
    isSpike(newSources(store,start), prior.filter((_,i) => previous[i]).map(first => newSources(store,first)));
  const faults = [], opened = [];
  const history = store.all(`SELECT name, CAST((?-day)/7 AS INTEGER) weeksAgo,
      count(DISTINCT source) sources, min(version) firstVersion
    FROM figure WHERE day>=? AND day<=? AND name LIKE 'crash|%' AND step>0 GROUP BY name,weeksAgo`,d,start-28,d);
  for (const [name, rows] of Map.groupBy(history,r => r.name)) {
    const parsed = parseCrashKey(name), current = rows.find(r => !r.weeksAgo);
    if (!parsed || !current) continue;
    const { site,code } = parsed, k = current.sources;
    const prev4 = [4,3,2,1].map(w => rows.find(r => r.weeksAgo === w)?.sources ?? 0);
    const a = prev4.reduce((s,v) => s+v,0);
    const affectedVersion = store.value(`SELECT version FROM figure WHERE name=? AND day>=? AND day<=? AND step>0
      GROUP BY version ORDER BY count(DISTINCT source) DESC, version LIMIT 1`,name,start,d);
    const sinceVersion = rows.map(r => r.firstVersion).sort()[0];
    const verdict = isOddFault(k,n,a,b,threshold ?? hub.setting("unusual"));
    faults.push({ site,code,k,n,a,b,prev4,sinceVersion,affectedVersion,
      odd: verdict.odd,p0: verdict.p0,pValue: verdict.pValue,spike,needsConfirmation: spike });
    if (verdict.odd && openTrouble) {
      const cause = "fleet:" + site + ":" + code + ":" + affectedVersion;
      const title = "Unusual fleet fault site " + site + " (" + code + ") in " + affectedVersion;
      const what = k + " of " + n + " reporting installations hit site " + site + " (" + code + "), vs " + a + " of " + b + " in the prior four weeks.";
      const next = spike ? "New-source spike (>3x) detected; require human confirmation before any action."
        : "Review release " + affectedVersion + " for site " + site + " (" + code + "); unsigned reports require human confirmation before release action.";
      hub.tx(() => {
        if (store.value("SELECT 1 FROM trouble WHERE cause=? AND solved IS NULL AND era IS NULL LIMIT 1",cause)) return;
        const id = hub.tables.trouble.add({ class: "fault", state: "open", cause, title, what, effect: "fleet fault spike",
          next, first: now, last: now, zone: "reports", machine: "here", hub: hub.ledger?.id ?? "here" });
        opened.push({ id, cause, site, code, version: affectedVersion, spike });
      });
    }
  }
  faults.sort((x,y) => Number(y.odd)-Number(x.odd) || y.k-x.k || x.site-y.site || x.code.localeCompare(y.code));
  return { day: formatUtcDay(d), n, b, spike, faults, opened };
}
