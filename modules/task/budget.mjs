import { localZone } from "../zone.mjs";
import { dollarsToNano, NANO } from "../stats/money.mjs";

const tree = `WITH RECURSIVE scope(id) AS (
  SELECT ? UNION SELECT t.id FROM task t JOIN scope s ON t.parent = s.id WHERE t.era IS NULL
)`;
const keys = ["cost", "tokens", "hours"];
const empty = () => ({ cost: 0n, tokens: 0, hours: 0 });
const display = amounts => ({ ...amounts, cost: Number(amounts.cost) / Number(NANO) });
const read = (vector, key) => key === "cost" ? vector?.dollars ?? vector?.cost : vector?.[key];
function amount(vector, key) {
  const n = read(vector, key) ?? 0;
  if (!Number.isFinite(n) || n < 0 || key === "tokens" && !Number.isSafeInteger(n)) throw Error("invalid allotment for " + key);
  return key === "cost" ? dollarsToNano(n) : n;
}

function totals(hub, id, renewal) {
  const bookings = hub.store.get(tree + `
    SELECT CAST(coalesce(sum(nano),0) AS TEXT) AS nano, sum(unpriced) AS unpriced,
      sum(input + write + output) AS tokens, sum(uncounted) AS uncounted
    FROM usage WHERE task IN scope AND era IS NULL`, id);
  const spent = { cost: BigInt(bookings.nano), tokens: bookings.tokens ?? 0, hours: 0 };
  const reserved = empty(), additional = empty();
  const leases = hub.tables.lease.all("WHERE task IN (" + tree + " SELECT id FROM scope)", id);
  let live = false, previous;
  for (const row of leases) {
    spent.hours += amount(row.used, "hours");
    if (row.ended != null && !row.used?.pendingTokens) continue;
    if (row.why === "rest") {
      if (row.used?.pendingTokens) reserved.tokens += row.used.pendingTokens;
      continue;
    }
    live = true;
    if (row.id === renewal?.lease) previous = row;
    for (const k of keys) {
      let rest = amount(row.allot, k) - amount(row.used, k);
      if (k === "tokens") rest += row.used?.pendingTokens ?? 0;
      if (rest > 0) reserved[k] += rest;
    }
  }
  if (renewal) for (const k of keys) {
    const more = amount(renewal.allot, k) - amount(previous?.allot, k);
    if (more < 0) throw Error("a lease cannot shrink its allotment");
    additional[k] = more;
  }
  const unknown = { cost: Boolean(bookings.unpriced), tokens: Boolean(bookings.uncounted) };
  return { spent, reserved, additional, live, unknown };
}

function checkLevel(hub, t, renewal) {
  const limit = t.spec.limits.budget;
  const { spent, reserved, additional, live, unknown } = totals(hub, t.id, renewal);
  const left = {}, exhausted = [], refused = [];
  for (const k of keys) if (limit[k] != null) {
    const cap = amount(limit, k);
    left[k] = cap - spent[k] - reserved[k];
    if (renewal?.free && k !== "hours" && !additional[k]) continue;
    if (spent[k] >= cap) exhausted.push(k);
    if (unknown[k] || renewal && read(renewal.allot, k) == null || left[k] < additional[k]) refused.push(k);
  }
  return { id: t.id, spent: display(spent), reserved: display(reserved), limit, live, unknown, exhausted, refused, left };
}

// The dispatcher checks the proposed cumulative allotment and writes its lease in the same home transaction.
export function budget(hub, id, renewal) {
  const t = hub.tables.task.get(id);
  if (!t) throw Error("there is no task " + id);
  const old = renewal?.lease && hub.tables.lease.get(renewal.lease);
  if (old && (old.task !== id || old.ended != null)) throw Error("not a live lease for this task");
  const limits = [];
  for (let node = t; node; node = node.parent && hub.tables.task.get(node.parent)) {
    if (!node.spec?.limits?.budget) continue;
    const { left, ...entry } = checkLevel(hub, node, renewal);
    limits.push(entry);
  }
  const denied = limits.find(l => l.refused.length || l.exhausted.length);
  if (!denied) return { ok: true, limits };
  const key = denied.refused[0] ?? denied.exhausted[0];
  return { ok: false, for: "budget", say: denied.id + ": " + key + " is unknown or exceeds the remaining budget", limits };
}

function blocked(level, all, estimates) {
  if (level.live) return false;
  const ready = all.filter(t => t.state === "ready");
  if (!ready.length || all.some(t => ["doing", "verify", "landing"].includes(t.state) && !["module", "request"].includes(t.kind))) return false;
  return ready.every(t => estimates.has(t.id) && Object.keys(level.left).some(k => {
    const estimate = estimates.get(t.id);
    return read(estimate, k) == null || amount(estimate, k) > level.left[k];
  }));
}

export function settle(hub, id, estimates = new Map()) {
  const t = hub.tables.task.get(id);
  if (!t?.spec?.limits?.budget || ["done", "dropped"].includes(t.state)) return;
  const level = checkLevel(hub, t);
  const rows = hub.store.all(tree + " SELECT id, state, kind FROM task WHERE id IN scope", id);
  const { spent, limit, live, left } = level;
  let share = 0, projected = false, estimate;
  for (const k of Object.keys(left)) {
    share = Math.max(share, spent[k] / limit[k]);
    const remaining = rows.reduce((sum, r) => r.state === "ready" ? sum + amount(estimates.get(r.id), k) : sum, k === "cost" ? 0n : 0);
    if (remaining > left[k]) projected = true;
    if (k === "cost" && remaining > 0n) estimate = Number(remaining) / Number(NANO);
  }
  const empty = !live && (level.exhausted.length > 0 || blocked(level, rows, estimates));
  const stage = empty || share >= 1 ? "full" : share >= .8 ? "near" : projected && share >= .2 ? "forecast" : null;
  const stages = [null, "forecast", "near", "full"];
  if (stage && stages.indexOf(t.spec.budgetNotice ?? null) < stages.indexOf(stage)) {
    hub.tables.task.set(id, { spec: { ...t.spec, budgetNotice: stage } });
    hub.emit("task.spent", { ref: "task/" + id, by: "hub", zone: t.zone, level: 1,
      data: { share, ...spent, stage, limit, estimate, person: t.person, title: t.title } });
  }
  if (empty && t.state !== "held") {
    const next = t.spec.limits.else === "drop" ? "dropped" : "held";
    hub.modules.task.move(hub, id, next, "hub", { text: "no work fits the remaining budget", lacks: "budget" });
  }
}

export function booked(hub, id) {
  const task = hub.tables.task.get(id);
  if (!task || task.era || !localZone(hub, task.zone)) return;
  hub.tx(() => {
    const active = hub.live.taskActivity?.get(id);
    if (active?.usual?.tokens && !active.costly) {
      const tokens = hub.store.value("SELECT sum(input + write + output) FROM usage WHERE task=? AND era IS NULL", id);
      if (tokens >= 3 * active.usual.tokens) {
        active.costly = true;
        hub.emit("task.stuck", { ref: "task/" + id, zone: task.zone, by: "hub", level: 1,
          data: { how: "costly", tokens, title: task.title } });
      }
    }
    for (let t = task; t; t = t.parent && hub.tables.task.get(t.parent)) {
      if (t.spec?.limits?.budget) settle(hub, t.id);
    }
  });
}
