/** Package E (S57): figure-driven alerts with armed hysteresis, unknown hold release, rights recheck, and boundary scheduling. */
import { chain } from "./zone/tree.mjs";
import { local } from "../core/rights.mjs";
import { compile } from "../core/rule.mjs";
import { nearest } from "./stats/read-slice.mjs";
import { resolveScope } from "./stats/rights.mjs";
import { allRegisteredBuilders, loadOwnFigures, statsFact, FIGURE_GROUPS } from "./stats/figures.mjs";
import { HOUR, localDayBounds, localWeekBounds } from "./stats/time.mjs";

export const MAX_ALERTS_PER_ZONE = 50;

export const ALERT_SQL = `
CREATE TABLE IF NOT EXISTS alert (
  id INTEGER PRIMARY KEY, zone TEXT, rule TEXT NOT NULL, tell TEXT NOT NULL, act TEXT NOT NULL,
  state TEXT NOT NULL, since INTEGER, told INTEGER, armed INTEGER NOT NULL DEFAULT 1,
  why TEXT, "by" TEXT NOT NULL, at INTEGER NOT NULL, gone INTEGER
);
CREATE INDEX IF NOT EXISTS alert_active ON alert(zone, state) WHERE gone IS NULL;
`;

const KNOWN_FIGURES = new Set(Object.values(FIGURE_GROUPS).flat());
const VALID_SUFFIXES = new Set(["hour", "today", "week"]);
const VALID_PARTS = {
  flow: new Set(["held", "person", "plan", "need", "model", "place", "repair", "work", "test", "land"]),
  faults: new Set(["open"]),
  answers: new Set(["open"]),
  tokens: new Set(["input", "read", "write", "output"]),
  "cost.task": new Set(["author", "proof", "dropped", "none"])
};

export function parseRuleFigureName(name, extra = null) {
  const segs = String(name).split(".");
  let suffix = null;
  if (segs.length > 1 && VALID_SUFFIXES.has(segs.at(-1))) suffix = segs.pop();
  const full = segs.join(".");
  const has = k => KNOWN_FIGURES.has(k) || Boolean(extra?.has(k));
  const baseOf = k => extra?.get(k) ?? k;
  if (has(full)) return { figure: full, base: baseOf(full), part: null, suffix };
  if (segs.length >= 2) {
    const base = segs.slice(0, -1).join("."), part = segs.at(-1);
    if (has(base) && VALID_PARTS[baseOf(base)]?.has(part)) return { figure: base, base: baseOf(base), part, suffix };
  }
  return null;
}

function extraFigures(hub, scope = null, zone = null) {
  if (!hub) return null;
  const map = new Map();
  for (const name of Object.keys(allRegisteredBuilders(hub))) map.set(name, name);
  for (const [name, own] of loadOwnFigures(hub, scope, zone)) map.set(name, own.rootBase);
  return map;
}

function validateRuleExpression(source, hub = null, scope = null, zone = null) {
  const compiled = compile(source);
  const extra = extraFigures(hub, scope, zone);
  const refs = [];
  const nameList = compiled.names instanceof Map ? [...compiled.names.keys()] : [...compiled.names].map(n => (Array.isArray(n) ? n[0] : n));
  for (const name of nameList) {
    if (name === "now") continue;
    const parsed = parseRuleFigureName(name, extra);
    if (!parsed) {
      const choices = [...KNOWN_FIGURES, ...(extra ? extra.keys() : []), "cost.today", "cost.hour", "cost.week", "first.week", "flow.place", "faults.open", "answers.open"];
      const near = nearest(name, choices);
      throw Object.assign(
        new Error(`a rule names no figure: ${name}${near.length ? "; near: " + near.join(", ") : ""}`),
        { code: "usage" }
      );
    }
    refs.push({ raw: name, ...parsed });
  }
  if (!refs.length) {
    throw Object.assign(new Error("an alert rule must reference at least one figure"), { code: "usage" });
  }
  return { compiled, refs };
}

export function nextRuleBoundary(refs, now, tz = "UTC") {
  let next = Infinity;
  for (const r of refs) {
    if (r.suffix === "hour") next = Math.min(next, (Math.floor(now / HOUR) + 1) * HOUR);
    else if (r.suffix === "today") next = Math.min(next, localDayBounds(now, tz).until);
    else if (r.suffix === "week") next = Math.min(next, localWeekBounds(now, tz).until);
    else next = Math.min(next, (Math.floor(now / HOUR) + 1) * HOUR);
  }
  return Number.isFinite(next) ? next : now + HOUR;
}

function makeFactTree(hub, zone, refs, caller) {
  const values = { now: hub.now() };
  for (const r of refs) {
    const val = statsFact(hub, zone, r.raw, caller);
    if (val === undefined) continue;
    const segs = r.raw.split(".");
    let cur = values;
    for (let i = 0; i < segs.length - 1; i++) {
      if (!cur[segs[i]] || typeof cur[segs[i]] !== "object") cur[segs[i]] = {};
      cur = cur[segs[i]];
    }
    // If a figure is both a scalar and has nested keys, core/rule.mjs reads .is for leaf scalar.
    const leaf = segs.at(-1);
    if (cur[leaf] && typeof cur[leaf] === "object") cur[leaf].is = val;
    else cur[leaf] = val;
  }
  return values;
}

export function evaluateAlert(hub, row, { callerFor = null } = {}) {
  const store = hub.store, now = hub.now();
  if (row.gone != null || hub.ledger && hub.ledger.writer("alert", row) !== hub.ledger.name) return row;

  const creator = callerFor ? callerFor(row.by, row) : row.by === "user" ? local
    : { name: row.by, person: hub.tables.session.get(row.by)?.person ?? row.by, trust: "member" };
  let outcome;
  let sampleVal = null;
  try {
    const scope = resolveScope(hub, creator);
    const { compiled, refs } = validateRuleExpression(row.rule, hub, scope, row.zone);
    const authorized = (!row.zone ? scope.admin : scope.canLeadZone(row.zone)) &&
      refs.every(r => scope.mayReadFigure(r.base ?? r.figure, row.zone).ok);
    if (!authorized) {
      outcome = undefined;
    } else {
      const facts = makeFactTree(hub, row.zone, refs, creator);
      outcome = compiled.run(facts);
      const first = refs[0].raw.split(".").reduce((o, k) => (o && typeof o === "object" ? (o[k]?.is ?? o[k]) : undefined), facts);
      sampleVal = first ?? null;
    }
  } catch (error) {
    if (error.status !== 403 && error.code !== "right") throw error;
    outcome = undefined;
  }

  let nextState = row.state, nextArmed = row.armed, nextSince = row.since, nextTold = row.told;
  let emitKind = null;

  if (outcome === true) {
    nextState = "true";
    if (row.state !== "true") nextSince = now;
    if (row.armed) {
      nextArmed = 0;
      nextTold = now;
      emitKind = row.act === "hold" ? "alert.held" : "alert.told";
    }
  } else if (outcome === false) {
    if (row.state === "true") emitKind = "alert.over";
    nextState = "quiet";
    nextArmed = 1;
    if (row.state !== "quiet") nextSince = now;
  } else {
    if (row.state !== "unknown") {
      nextState = "unknown";
      nextSince = now;
      emitKind = "alert.told";
      sampleVal = null;
    }
  }

  hub.tx(() => {
    store.run(
      "UPDATE alert SET state = ?, since = ?, told = ?, armed = ? WHERE id = ?",
      nextState, nextSince, nextTold, nextArmed, row.id
    );
    if (emitKind) {
      const level = emitKind === "alert.held" ? 2 : emitKind === "alert.told" ? 1 : 0;
      hub.emit(emitKind, {
        ref: "alert/" + row.id, zone: row.zone, by: "hub", level,
        data: { rule: row.rule, value: nextState === "unknown" ? null : sampleVal, zone: row.zone, state: nextState }
      });
      if (emitKind === "alert.told") hub.count("alert.told", 1, { zone: row.zone });
      if (emitKind === "alert.held") hub.count("alert.held", 1, { zone: row.zone });
    }
  });
  return store.get("SELECT * FROM alert WHERE id = ?", row.id);
}

export function evaluateAllAlerts(hub, opts = {}) {
  return hub.store.all("SELECT * FROM alert WHERE gone IS NULL ORDER BY id").map(r => evaluateAlert(hub, r, opts));
}

export function heldByAlerts(hub, zone = null) {
  const ancestors = chain(zone);
  const where = ancestors.length ? ` AND (zone IS NULL OR zone IN (${ancestors.map(() => "?")}))` : "";
  const matched = hub.store.all(`SELECT * FROM alert
    WHERE gone IS NULL AND state='true' AND act='hold'${where} ORDER BY id`,...ancestors);
  return matched.length ? matched : null;
}

export function addAlert(hub, args, caller = { name: "user", owner: true }) {
  const store = hub.store, now = hub.now();
  const scope = resolveScope(hub, caller);
  const zone = args.zone || null;
  const act = args.then ?? "tell";
  if (act !== "tell" && act !== "hold") throw Object.assign(new Error("then must be tell or hold"), { code: "usage" });

  if (!zone && !scope.admin) throw Object.assign(new Error("global alerts need the right admin"), { code: "right" });
  if (zone && !scope.canLeadZone(zone)) throw Object.assign(new Error(`alerts on ${zone} need the right lead`), { code: "right" });

  const { refs } = validateRuleExpression(args.rule, hub, scope, zone);
  for (const r of refs) {
    const perm = scope.mayReadFigure(r.base ?? r.figure, zone);
    if (!perm.ok) throw Object.assign(new Error(perm.message), { code: perm.code ?? "right" });
  }

  const count = store.value(
    zone ? "SELECT count(*) FROM alert WHERE zone = ? AND gone IS NULL" : "SELECT count(*) FROM alert WHERE zone IS NULL AND gone IS NULL",
    ...(zone ? [zone] : [])
  );
  if (count >= MAX_ALERTS_PER_ZONE) {
    throw Object.assign(new Error(`at most ${MAX_ALERTS_PER_ZONE} alerts per zone`), { code: "much" });
  }

  const tell = Array.isArray(args.tell) ? args.tell : (args.tell ? [args.tell] : [zone ? "@" + zone : "@lead"]);
  let id;
  hub.tx(() => {
    id = store.run(
      `INSERT INTO alert (zone, rule, tell, act, state, since, told, armed, why, "by", at, gone)
       VALUES (?,?,?,?, 'quiet', ?, NULL, 1, ?, ?, ?, NULL)`,
      zone, args.rule, JSON.stringify(tell), act, now, args.why ?? null, caller?.name ?? "user", now
    ).lastInsertRowid;
  });
  const updated = evaluateAlert(hub, store.get("SELECT * FROM alert WHERE id = ?", id), { callerFor: () => caller });
  const nowVal = statsFact(hub, zone, refs[0].raw, caller);
  return {
    ...updated, tell: JSON.parse(updated.tell), now: nowVal ?? null,
    say: `alert ${id}: when ${args.rule}${zone ? " in " + zone : ""}, ${act === "hold" ? "new work waits and " : ""}${tell.join(", ")} hears of it. Now: ${nowVal ?? "unknown"}`
  };
}

export function dropAlert(hub, { id, why }, caller = { name: "user", owner: true }) {
  const store = hub.store, scope = resolveScope(hub, caller);
  const row = store.get("SELECT * FROM alert WHERE id = ?", Number(id));
  if (!row || row.gone != null) throw Object.assign(new Error(`there is no active alert ${id}`), { code: "unknown" });
  if (!row.zone && !scope.admin) throw Object.assign(new Error("dropping a global alert needs the right admin"), { code: "right" });
  if (row.zone && !scope.canLeadZone(row.zone)) throw Object.assign(new Error(`dropping an alert on ${row.zone} needs the right lead`), { code: "right" });
  hub.tx(() => {
    store.run("UPDATE alert SET gone = ?, why = coalesce(?, why) WHERE id = ?", hub.now(), why ?? null, row.id);
    if (row.state === "true") {
      hub.emit("alert.over", { ref: "alert/" + row.id, zone: row.zone, by: caller?.name ?? "user", level: 0, data: { rule: row.rule, value: null, zone: row.zone } });
    }
  });
  return { id: row.id, gone: hub.now(), say: `alert ${row.id} dropped` };
}

export function listAlerts(hub, args = {}, caller = { owner: true }) {
  const scope = resolveScope(hub, caller);
  const rows = hub.store.all("SELECT * FROM alert WHERE gone IS NULL ORDER BY id");
  const visible = [];
  for (const r of rows) {
    if (args.zone && r.zone !== args.zone && !(r.zone && r.zone.startsWith(args.zone + "."))) continue;
    if (r.zone && !scope.canSeeZone(r.zone)) continue;
    if (!r.zone && !scope.admin) continue;
    try {
      const { refs } = validateRuleExpression(r.rule, hub, scope, r.zone);
      if (!refs.every(ref => scope.mayReadFigure(ref.base ?? ref.figure, r.zone).ok)) continue;
      const val = statsFact(hub, r.zone, refs[0].raw, caller);
      visible.push({ ...r, tell: JSON.parse(r.tell), armed: Boolean(r.armed), value: val ?? null });
    } catch {
      visible.push({ ...r, tell: JSON.parse(r.tell), armed: Boolean(r.armed), state: "unknown", value: null });
    }
  }
  return { rows: visible };
}

const alertListeners = new WeakMap();
const ALERT_COALESCE_MS = 60_000;

function scheduleNextBoundary(hub) {
  const active = hub.store.all("SELECT rule FROM alert WHERE gone IS NULL");
  if (!active.length) { hub.at("alert boundary"); return; }
  const tz = hub.setting("tz");
  const now = hub.now();
  let earliest = Infinity;
  for (const r of active) {
    try {
      const { refs } = validateRuleExpression(r.rule, hub);
      earliest = Math.min(earliest,nextRuleBoundary(refs,now,tz));
    } catch {}
  }
  if (Number.isFinite(earliest)) {
    hub.at("alert boundary", Math.max(now + 1000, earliest), () => {
      evaluateAllAlerts(hub);
      scheduleNextBoundary(hub);
    });
  }
}

export const alertModule = {
  name: "alert", skill: "swarm-trouble",
  sql: ALERT_SQL,
  tables: { alert: { key: "id", json: ["tell"], sees: "zone IN (SELECT zone FROM reach) OR (zone IS NULL AND (SELECT admin_all FROM meta))", writer: "zone", home: (_hub, row) => row.zone ?? "" } },
  events: {
    "alert.told": { keep: "ever", data: "rule:text" },
    "alert.held": { keep: "ever", data: "rule:text" },
    "alert.over": { keep: "year", data: "rule:text" }
  },
  counters: ["alert.told", "alert.held"],
  held: heldByAlerts,
  evaluateAll: evaluateAllAlerts,
  evaluateOne: evaluateAlert,
  start(hub) {
    const stop = hub.listen(({ events }) => {
      if (!events?.length) return;
      if (events.every(e => String(e.kind ?? "").startsWith("alert."))) return;
      if (!hub.store.value("SELECT 1 FROM alert WHERE gone IS NULL LIMIT 1")) return;
      if (hub.dueAt("alert eval") === undefined) {
        hub.later("alert eval", ALERT_COALESCE_MS, () => {
          evaluateAllAlerts(hub);
          scheduleNextBoundary(hub);
        });
      }
    });
    alertListeners.set(hub, stop);
    scheduleNextBoundary(hub);
  },
  stop(hub) {
    alertListeners.get(hub)?.();
    alertListeners.delete(hub);
    hub.later("alert eval");
    hub.at("alert boundary");
  },
  verbs: {
    "alert.add": {
      at: (hub, args) => hub.ledger.writer("alert", args),
      right: "lead",
      say: "adds a figure rule that notifies recipients or holds new work",
      args: "<rule:rule> --zone:zone --tell:address, --then:(tell,hold)=tell --why:text",
      eg: ["swarm alert add \"cost.today > 200\" --zone core --then hold --why \"a loop at night\""],
      run(hub, args, caller) { return addAlert(hub, args, caller); }
    },
    "alert.drop": {
      at: (hub, { id }) => hub.ledger.writer("alert", hub.tables.alert.get(id) ?? {}),
      right: "lead",
      say: "removes an alert and releases only its own hold",
      args: "<id:int> [why:text...]",
      eg: ["swarm alert drop 3 \"budget increased\""],
      run(hub, args, caller) { return dropAlert(hub, args, caller); }
    }
  },
  reads: {
    alerts: {
      command: "alert.list",
      right: "see",
      say: "active figure alerts visible to the caller",
      args: "FILTERS",
      eg: ["swarm alert list --zone core"],
      run(hub, args, caller) { return listAlerts(hub, args, caller); }
    }
  }
};
