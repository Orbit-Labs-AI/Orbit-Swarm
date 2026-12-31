import { fail } from "../../core/answer.mjs";
import { allows } from "../../core/rights.mjs";
import { MAX_MODULE_DEPTH } from "./plan.mjs";

export const OPEN_TASK_LIMIT = 10_000;
const OVER = ["done", "dropped"];

/** Counts module/task nesting depth (excluding enclosing request containers). */
export function taskDepth(hub, id) {
  let depth = 0;
  const seen = new Set();
  for (let cur = id; cur && !seen.has(cur); ) {
    seen.add(cur);
    const row = hub.tables.task.get(cur);
    if (!row) break;
    if (row.kind !== "request") depth++;
    cur = row.parent;
  }
  return depth;
}

/** Max open/active-chapter descendant depth below a task (0 if leaf). */
export function subtreeHeight(hub, id) {
  const row = hub.store.get(
    `WITH RECURSIVE sub(id, depth) AS (
       SELECT id, 1 FROM task WHERE parent = ? AND era IS NULL
       UNION ALL
       SELECT t.id, s.depth + 1 FROM task t JOIN sub s ON t.parent = s.id WHERE t.era IS NULL AND s.depth <= ?
     ) SELECT coalesce(max(depth), 0) AS h FROM sub`,
    id, MAX_MODULE_DEPTH + 1
  );
  return row?.h ?? 0;
}

function readLimit(hub, zone) {
  if (typeof hub.setting !== "function") return OPEN_TASK_LIMIT;
  try { return hub.setting("openTasks", zone); }
  catch { return OPEN_TASK_LIMIT; }
}

/** Computes signed net open-task changes per zone for a book diff. */
export function openTaskDelta(target, old, next, diff, plan) {
  const delta = new Map();
  const bump = (zone, n) => {
    const key = zone ?? "";
    delta.set(key, (delta.get(key) ?? 0) + n);
  };
  if (!target && plan?.zones?.[0]?.id) bump(plan.zones[0].id, 1);
  else if (target && OVER.includes(target.state) && target.era == null) bump(target.zone, 1);
  for (const key of diff.dropped) {
    const prior = old.get(key);
    if (prior && !OVER.includes(prior.state) && prior.era == null) bump(prior.zone, -1);
  }
  for (const [, { t, prior }] of next) {
    if (!prior) {
      bump(t.zone, 1 + (t.hands?.count > 1 ? t.hands.count : 0));
    } else if (prior.spec?.bookDropped && OVER.includes(prior.state)) {
      bump(t.zone, 1);
    } else if (!OVER.includes(prior.state) && prior.zone !== t.zone) {
      bump(prior.zone, -1);
      bump(t.zone, 1);
    }
  }
  return delta;
}

/** Checks per-zone and board-wide per-person open task caps without leaking hidden counts. */
export function openTaskViolation(hub, person, additionsByZone, { zoneOnly = false, view } = {}) {
  const who = person || "user";
  const globalLimit = readLimit(hub);
  let totalAdding = 0;
  for (const [zone, adding] of additionsByZone) {
    totalAdding += adding;
    if (adding <= 0 || !zone) continue;
    if (view?.scope && !view.scope.all && !allows(view.scope, "see", zone)) continue;
    const zoneLimit = readLimit(hub, zone);
    if (zoneLimit !== globalLimit) {
      const inZone = hub.store.value(
        "SELECT count(*) FROM task WHERE era IS NULL AND state NOT IN ('done','dropped') AND coalesce(person,'user')=? AND zone=?",
        who, zone
      );
      if (inZone + adding > zoneLimit)
        return `zone ${zone} open task limit (${zoneLimit}) reached; close or drop finished work first`;
    }
  }
  if (!zoneOnly && totalAdding > 0) {
    const totalOpen = hub.store.value(
      "SELECT count(*) FROM task WHERE era IS NULL AND state NOT IN ('done','dropped') AND coalesce(person,'user')=?",
      who
    );
    if (totalOpen + totalAdding > globalLimit)
      return `open task limit (${globalLimit}) reached; close or drop finished work first`;
  }
  return null;
}

export function checkOpenLimit(hub, person, additionsByZone, options) {
  const message = openTaskViolation(hub, person, additionsByZone, options);
  if (message) fail("much", message);
}
