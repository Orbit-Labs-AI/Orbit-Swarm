import { problemOf } from "../../core/answer.mjs";
import { priceTurn } from "../stats/money.mjs";

export const careSQL = `CREATE TABLE IF NOT EXISTS session_budget (
  name TEXT PRIMARY KEY, parent TEXT, original TEXT NOT NULL, ceiling TEXT NOT NULL,
  cost REAL NOT NULL DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0, hours REAL NOT NULL DEFAULT 0,
  warned INTEGER DEFAULT 0, settled INTEGER
);
CREATE INDEX IF NOT EXISTS budget_parent ON session_budget(parent) WHERE settled IS NULL;`;

const units = ["cost", "turns", "hours"];
const levelOf = share => share >= 1 ? 2 : share >= 0.8 ? 1 : 0;
const values = fn => Object.fromEntries(units.map(k => [k, fn(k)]));
const budget = (hub, name) => hub.store.get("SELECT * FROM session_budget WHERE name=?", name);
const open = (hub, name) => hub.store.all("SELECT * FROM session_budget WHERE parent=? AND settled IS NULL", name);

function limits(given) {
  if (!units.every(k => Number.isFinite(given?.[k]) && given[k] > 0) || !Number.isSafeInteger(given.turns))
    throw problemOf("usage", "give positive cost, turns and hours");
  return values(k => given[k]);
}

export function measure(hub, name) {
  const row = budget(hub, name);
  if (!row) throw Error("missing session budget");
  const ceiling = JSON.parse(row.ceiling), children = open(hub, name);
  const spent = values(k => row[k]);
  const reserved = values(k => children.reduce((n, child) => n + Math.max(0, JSON.parse(child.ceiling)[k] - child[k]), 0));
  const left = values(k => Math.max(0, ceiling[k] - spent[k] - reserved[k]));
  const share = Math.max(...units.map(k => spent[k] / ceiling[k]));
  return { ceiling, spent, reserved, left, share };
}

export function reserve(hub, name, given, parent = null) {
  return hub.tx(() => {
    const before = budget(hub, name);
    const request = JSON.stringify(limits(given));
    if (before) {
      if (before.parent !== parent || before.original !== request) throw Error("different budget reservation");
      return measure(hub, name);
    }
    if (parent) {
      if (hub.store.value("SELECT count(*) FROM session_budget WHERE parent=?", parent) >= hub.setting("helpersTotal"))
        throw problemOf("much", "the lifetime helper limit has been reached");
      if (budget(hub, parent)?.settled != null) throw problemOf("state", "parent settled");
      const { left } = measure(hub, parent);
      if (units.some(k => given[k] > left[k])) throw problemOf("much", "helper exceeds the remaining ceiling");
    }
    hub.store.run("INSERT INTO session_budget(name,parent,original,ceiling) VALUES(?,?,?,?)", name, parent, request, request);
    return measure(hub, name);
  });
}

export function settle(hub, name, final) {
  if (!final) throw Error("wait for the final report");
  if (open(hub, name).length) throw Error("outstanding helper reservations");
  hub.store.run("UPDATE session_budget SET settled=? WHERE name=? AND settled IS NULL", hub.now(), name);
}

export function finish(hub, name) {
  for (let id = name; id;) {
    const row = budget(hub, id);
    if (!row || row.settled != null || !hub.tables.session.get(id)?.ended || open(hub, id).length) break;
    const shift = hub.store.get("SELECT ended,pid,report,told FROM shift WHERE session=? ORDER BY n DESC LIMIT 1", id);
    if (shift && shift.ended == null) break;
    const report = shift?.report && JSON.parse(shift.report);
    if (shift?.pid && (!report?.final || report.n !== shift.told)) break;
    settle(hub, id, true);
    id = row.parent;
  }
}

export function reopen(hub, name) {
  const row = budget(hub, name);
  if (row?.settled == null) return;
  if (row.parent) {
    const available = measure(hub, row.parent).left, needed = measure(hub, name).left;
    if (budget(hub, row.parent).settled != null || units.some(k => needed[k] > available[k]))
      throw Error("the parent no longer has room for this helper");
  }
  hub.store.run("UPDATE session_budget SET settled=NULL WHERE name=?", name);
}

export function charge(hub, name, delta) {
  if (!units.every(k => Number.isFinite(delta[k]) && delta[k] >= 0)) throw Error("invalid charge");
  return hub.tx(() => {
    const events = [];
    for (let id = name; id;) {
      const row = budget(hub, id);
      if (!row || row.settled != null) throw Error("no open session budget");
      hub.store.run("UPDATE session_budget SET cost=cost+?,turns=turns+?,hours=hours+? WHERE name=?",
        delta.cost, delta.turns, delta.hours, id);
      const { share } = measure(hub, id);
      const level = levelOf(share);
      if (level > row.warned) {
        events.push({ name: id, action: level === 2 ? "hold" : "warn", share });
        hub.store.run("UPDATE session_budget SET warned=? WHERE name=?", level, id);
      }
      id = row.parent;
    }
    return { action: events.find(e => e.name === name)?.action, events };
  });
}

export function raise(hub, name, more) {
  return hub.tx(() => {
    if (!Number.isFinite(more) || more <= 1) throw Error("raise the ceiling with --more");
    const row = budget(hub, name);
    if (!row) throw Error("missing session budget");
    if (row.settled != null) throw Error("session budget has settled");
    const before = JSON.parse(row.ceiling);
    const ceiling = limits(values(k => k === "turns" ? Math.floor(before[k] * more) : before[k] * more));
    if (row.parent) {
      const { left } = measure(hub, row.parent);
      if (units.some(k => ceiling[k] - before[k] > left[k])) throw Error("helper exceeds the remaining ceiling");
    }
    const share = Math.max(...units.map(k => row[k] / ceiling[k]));
    hub.store.run("UPDATE session_budget SET ceiling=?,warned=? WHERE name=?", JSON.stringify(ceiling), levelOf(share), name);
    return measure(hub, name);
  });
}

// A conservative estimate applies to a ceiling only. It never enters the cost ledger.
export function pressure(answer, schedules) {
  if (answer.cost != null) return answer.cost;
  if (["input", "read", "write", "output"].some(k => answer[k] == null)) return null;
  const known = schedules.filter(Boolean).map(s => priceTurn(answer, s)).filter(v => v != null);
  return known.length ? Number(known.reduce((a, b) => a > b ? a : b)) / 1e9 : null;
}

export const retry = attempt => [0, 10000, 60000, 300000][attempt] ?? null;
export const pauses = ({ last, now, still, woke }) => now - last >= still && (woke == null || now - woke >= 120000);

export const STILL_MIN_SAMPLES = 3;

/** Stillness threshold: min(stillAfter, max(minMs, 3 * meanStepMs)) once enough steps exist. */
export function stillThreshold(stepDurations, baseMs, { minSamples = STILL_MIN_SAMPLES, minMs = Math.min(baseMs, 180_000) } = {}) {
  const valid = Array.isArray(stepDurations)
    ? stepDurations.filter(v => typeof v === "number" && Number.isFinite(v) && v > 0)
    : [];
  if (valid.length < minSamples) return baseMs;
  const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
  return Math.min(baseMs, Math.max(minMs, Math.round(3 * mean)));
}

export function recentStepDurations(hub, name, baseMs, limit = 20) {
  const rows = hub.store.all(
    "SELECT shift, at, ms FROM spoken WHERE session = ? AND kind = 'step' ORDER BY id DESC LIMIT ?",
    name, limit
  ).reverse();
  const durations = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (typeof r.ms === "number" && Number.isFinite(r.ms) && r.ms > 0) {
      durations.push(r.ms);
    } else if (i > 0 && rows[i - 1].shift === r.shift) {
      const gap = r.at - rows[i - 1].at;
      if (gap > 0 && gap <= baseMs) durations.push(gap);
    }
  }
  return durations;
}
