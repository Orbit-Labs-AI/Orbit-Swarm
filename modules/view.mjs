/** Shared filters, grouping and snapshots keep the CLI and page on the same slice of the board. */
import { fail } from "../core/answer.mjs";
import { openQuestion } from "./message/types.mjs";
import { below } from "./zone/tree.mjs";
import { eventScope } from "../core/thin.mjs";
import { selfPerson } from "../core/rights.mjs";

/** Only closed chapters are immutable. A cut, a join or a public correction clears the hub's snapshots. */
export function remember(read) {
  return (hub, args, view) => {
    if (!args.period) return read(hub, args, view);
    const kept = hub.live.board ??= new Map(), key = JSON.stringify([read.name, args, view.owner]);
    if (!kept.has(key)) {
      kept.set(key, read(hub, args, view));
      if (kept.size > 12) kept.delete(kept.keys().next().value);
    }
    return kept.get(key);
  };
}

// A negative LIMIT means every row in SQLite.
export function pageSize(limit, fallback = 60, maximum = 300) {
  const n = Number(limit ?? fallback);
  if (!Number.isSafeInteger(n)) fail("usage", "the page size must be an integer");
  return Math.max(1, Math.min(maximum, n));
}

export const FILTERS = "--zone:zone --machine --period --kind --from:int --to:int --before --limit:int";

export function machineNames(hub) {
  const parts = ["SELECT 'here' AS id"];
  for (const [table, sql] of [
    ["sample", "SELECT DISTINCT machine FROM sample"],
    ["session", "SELECT DISTINCT machine FROM session"],
    ["task", "SELECT DISTINCT machine FROM task WHERE owner IS NOT NULL"],
    ["message", "SELECT DISTINCT machine FROM message WHERE machine IS NOT NULL"],
    ["artifact", "SELECT DISTINCT machine FROM artifact WHERE machine IS NOT NULL"],
    ["resource", "SELECT id FROM resource WHERE kind = 'machine'"],
    ["zone", "SELECT DISTINCT home FROM zone WHERE home IS NOT NULL"]
  ]) if (hub.tables?.[table]) parts.push(sql);
  if (hub.store.tableInfo("home").length) parts.push("SELECT DISTINCT hub FROM home WHERE hub IS NOT NULL");
  const names = new Set(hub.store.all(parts.join(" UNION ")).map(m => m.id).filter(Boolean));
  if (hub.owner && hub.ledger?.id) names.add(hub.ledger.id);
  for (const id of hub.peer?.copies?.() ?? []) names.add(id);
  for (const row of hub.machines?.rows ?? []) names.add(row.id);
  return [...names];
}

/** A valid filter can match nothing. A misspelling must not look like that. */
export function checkFilters(hub, verb, { zone, machine, period, kind, role, outside }) {
  if (verb.command !== "state" && !verb.parts.some(p => p.option === "period")) return;
  const check = (key, value, choices) => {
    if (value && !choices.includes(value)) fail("missing", `no ${key} ${value}: ${choices.join(", ") || "none yet"}`);
  };
  if (machine) check("machine", machine, machineNames(hub));
  if (period && !hub.store.get("SELECT 1 FROM period WHERE name = ?", period))
    check("chapter", period, hub.store.all("SELECT name FROM period ORDER BY end DESC").map(p => p.name));
  if (zone && !hub.tables.zone.get(zone))
    check("zone", zone, hub.tables.zone.all(outside ? "WHERE NOT isolated" : "").map(z => z.id));
  if (verb.kinds) check("kind", kind ?? role, verb.kinds);
}

/** The table of each list, when a row begins and ends, its kind, what is bad about it and what is open. */
export const lists = {
  tasks: ["task", "created", "finished", "kind", "state = 'held'", "state NOT IN ('done','dropped')"],
  messages: ["message", "at", null, "kind", openQuestion],
  files: ["artifact", "at", null, "kind", "0"],
  sessions: ["session", "since", "ended", "role", "state IN ('blocked','lost','waiting')", "ended IS NULL"],
  log: ["event", "at", null, "kind", "level >= 2"],
  troubles: ["trouble", "last", null, "class", "state != 'solved'"],
  runs: ["run", "at", null, "state", "state = 'failed'"]
};

export function zoneFilter(_hub, id) {
  return zone => !id || zone === id || Boolean(zone?.startsWith(id + "."));
}

/**
 * The present begins where the last chapter of the whole swarm ended, however old a question is that stayed open; before the first such chapter, with the oldest row.
 * The plus keeps SQLite on the index of the times, where that row stands first, instead of reading every message of the present.
 */
function beginning(hub) {
  const closed = hub.store.value("SELECT max(end) FROM period WHERE part = '\"all\"' AND state != 'reopening'");
  if (closed != null) return closed;
  const log = scope("log", {}), first = [hub.store.value(`SELECT at FROM event WHERE ${log.where.join(" AND ")} ORDER BY at LIMIT 1`, ...log.values),
    hub.store.value("SELECT at FROM message WHERE +era IS NULL ORDER BY at LIMIT 1")].filter(at => at != null);
  return first.length ? Math.min(...first) : hub.now() - 86_400_000;
}

/** Time sets the scale of the charts, never membership of a chapter. */
export function rangeOf(hub, { period, from, to } = {}) {
  const named = period && hub.store.get("SELECT start, end FROM period WHERE name = ?", period);
  if (period && !named) fail("missing", `there is no period ${period}`);
  const start = named?.start ?? beginning(hub);
  return { from: Number(from) || start, to: Number(to) || named?.end, name: period || undefined };
}

const visibleZone = "(zone IS NULL OR zone NOT IN (SELECT id FROM zone WHERE isolated))";

/** What somebody does. What was asked for, what only holds tasks together and what waits for a person's word are counted apart. */
export const WORK = "kind NOT IN ('request', 'module', 'decision')";
/** A task belongs to a machine only while somebody owns it; an unassigned task has no worker machine. */
export const TASK_MACHINE = "CASE WHEN owner IS NOT NULL THEN coalesce(machine,'') ELSE '' END";
export const TASK_AT_MACHINE = "owner IS NOT NULL AND machine = ?";
const BELOW = "id IN (WITH RECURSIVE below(id) AS (SELECT id FROM task WHERE parent = ? UNION SELECT task.id FROM task JOIN below ON task.parent = below.id) SELECT id FROM below)";
/** A pack belongs to one zone. A request or a module holds everything below it, however deep, and keeps its old, unprefixed address. */
export function clusterTasks({ cluster, period, outside }, { owner = true } = {}) {
  const { where, values, and } = scope("tasks", { period, outside: outside || !owner });
  and(WORK);
  if (cluster.startsWith("kind:")) and("kind = ?", cluster.slice(5));
  else if (cluster.startsWith("pack:")) {
    const slash = cluster.indexOf("/", 5);
    if (slash < 0) and("0");
    else and("zone = ? AND pack = ?", cluster.slice(5, slash), cluster.slice(slash + 1));
  } else and(BELOW, cluster);
  return { sql: "SELECT id FROM task WHERE " + where.join(" AND "), values };
}

const taskKey = {
  tasks: "id", sessions: "task",
  files: "coalesce(task, (SELECT task FROM session WHERE name = artifact.session AND era IS artifact.era))",
  messages: "coalesce(task, (SELECT task FROM session WHERE name = message.sender AND era IS message.era))"
};

/** Points fall in the time window; work and sessions count while any part overlaps it. */
export function scope(of, args, view) {
  const { zone, machine, kind, from, to, outside, period, cluster } = args;
  const [, start, end, category, , open] = lists[of] ?? [null, "at", null, of === "search" ? "kind" : "state"];
  const { where, values } = of === "log" ? eventScope(period) : { where: ["era IS ?"], values: [period || null] };
  const and = (sql, ...more) => { where.push(sql); values.push(...more); };
  if (of === "log") {
    const self = selfPerson(view);
    if (self) and("(kind != 'away.seen' OR [by] = ?)", self);
    else and("kind != 'away.seen'");
  }
  if (outside || (cluster && view?.owner === false)) and(visibleZone);
  if (cluster && Object.hasOwn(taskKey, of)) {
    const group = clusterTasks(args, view);
    and(`${taskKey[of]} IN (${group.sql})`, ...group.values);
  }
  if (zone) {
    const { sql, values } = below("zone", zone);
    and(sql, ...values);
  }
  if (machine) and(of === "tasks" ? TASK_AT_MACHINE : "machine = ?", machine);
  if (args.tag && of === "tasks") {
    and("id IN (SELECT task FROM tagged WHERE tag = ?)", args.tag);
    if (view?.owner === false) and("NOT coalesce(held, 0)");
  }
  if (of === "tasks" && args.state && args.state !== "all") {
    if (args.state === "open") and(open);
    else and(`state IN (SELECT value FROM json_each(?))`, JSON.stringify(args.state.split(",")));
  }
  if (kind && of === "log") {
    const several = kind.split(",");
    and("(" + several.map(() => "kind = ? OR kind LIKE ? || '.%'").join(" OR ") + ")", ...several.flatMap((one) => [one, one]));
  } else if (kind) and(`${category} IN (SELECT value FROM json_each(?))`, JSON.stringify(String(kind).split(",")));
  if (from != null) and(end ? `(${end} IS NULL OR ${end} >= ?)` : `${start} >= ?`, Number(from));
  if (to != null) and(`${start} < ?`, Number(to));
  return { where, values, and };
}
