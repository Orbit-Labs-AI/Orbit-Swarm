import { fail } from "../../core/answer.mjs";
import { dayOf, localParts } from "../../core/clock.mjs";
import { dollarsToNano, NANO } from "../stats/money.mjs";
import { HOUR, utcHour } from "../stats/time.mjs";
import { inDay } from "./loan.mjs";

const clustered = h => h.live.helm?.copies?.().length > 1;
const units = (k, value) => k === "tokens" ? value : Number(dollarsToNano(value));
const value = (k, n) => k === "tokens" ? n : n / Number(NANO);

export function budget(text) {
  if (!text) return;
  const m = /^(?:\$?(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)([KMB]?)\s*tokens)$/.exec(text.trim());
  if (!m || !Number.isFinite(Number(m[1] ?? m[2]))) fail("usage", "Give a daily limit such as $40 or 5M tokens.");
  const key = m[1] ? "dollars" : "tokens";
  const limit = m[1] ? units(key, Number(m[1])) : Number(m[2]) * ({ "": 1, K: 1e3, M: 1e6, B: 1e9 })[m[3]];
  if (!Number.isSafeInteger(limit)) fail("usage", "Give a smaller daily limit in dollars or whole tokens.");
  return { key, limit };
}

export function calendar(hub) {
  const helm = hub.live.helm, day = helm?.state?.share?.day;
  if (day && !helm.state.leader && day.since <= hub.now() && hub.now() < day.until)
    return { since: day.since, until: day.until, date: day.date };
  const range = dayOf(hub);
  const { year, month, day: d } = localParts(range.since, hub.setting("tz"));
  return { ...range, date: [year, month, d].map(n => String(n).padStart(2, "0")).join("-") };
}

// Expand samples only in UTC hours split by local midnight. Pruned partial buckets cannot authorize spend.
const billed = `WITH bounds(first,since,last,until) AS (VALUES(?,?,?,?)), billed AS (
  SELECT coalesce(u.person, (SELECT person FROM task WHERE id=u.task), 'user') AS person, u.hub,u.zone,u.model,u.hour,
    CASE WHEN s.key IS NULL THEN u.nano ELSE CAST(coalesce(s.value->>6,0) AS INTEGER) END AS dollars,
    CASE WHEN s.key IS NULL THEN u.input+u.write+u.output ELSE
      coalesce(s.value->>1,0)+coalesce(s.value->>3,0)+coalesce(s.value->>4,0) END AS tokens,
    CASE WHEN s.key IS NULL THEN u.unpriced OR u.hour<since OR u.hour>=last ELSE s.value->>6 IS NULL END AS missingCost,
    CASE WHEN s.key IS NULL THEN u.uncounted OR u.hour<since OR u.hour>=last ELSE
      s.value->>1 IS NULL OR s.value->>2 IS NULL OR s.value->>3 IS NULL OR s.value->>4 IS NULL END AS missingTokens
  FROM bounds CROSS JOIN usage u LEFT JOIN json_each(CASE WHEN u.hour<since OR u.hour>=last THEN u.samples END) s
  WHERE u.hour>=first AND u.hour<until AND (s.key IS NULL OR (u.hour+(s.value->>0)>=since AND u.hour+(s.value->>0)<until)))`;

function bounds({ since, until }) {
  return [utcHour(since) * HOUR, since, utcHour(until) * HOUR, until];
}

export function unpricedModel(hub, claim) {
  return hub.store.value(billed + " SELECT model FROM billed WHERE person=? AND missingCost ORDER BY (zone=?) DESC, hour DESC LIMIT 1",
    ...bounds(calendar(hub)), claim.person ?? "user", claim.zone ?? "");
}

function balances(hub, { since, until, key }, person) {
  const rows = new Map(), own = hub.ledger?.name ?? "here";
  const get = who => {
    if (!rows.has(who)) rows.set(who, { spent: 0, local: 0, reserved: 0, unknown: false, byWriter: Object.create(null) });
    return rows.get(who);
  };
  const filter = person ? " AND person=?" : "";
  const args = person ? [person] : [];
  for (const r of hub.store.all(billed + ` SELECT person,hub,sum(dollars) AS dollars,sum(tokens) AS tokens,
      max(missingCost) AS missingCost,max(missingTokens) AS missingTokens FROM billed WHERE 1${filter} GROUP BY person,hub`,
    ...bounds({ since, until }), ...args)) {
    const b = get(r.person);
    b.byWriter[r.hub] = r[key];
    b.spent += r[key];
    if (r.hub === own) b.local += r[key];
    b.unknown ||= !!(key === "dollars" ? r.missingCost : r.missingTokens);
  }
  for (const lease of hub.tables.lease.all(`WHERE (ended IS NULL OR (${inDay} AND json_extract(used,'$.pendingTokens')>0))${filter}`, since, until, ...args)) {
    if (lease.request.remote) continue;
    const b = get(lease.person);
    if (key === "tokens") {
      const pending = lease.used?.pendingTokens ?? 0;
      b.byWriter[own] = (b.byWriter[own] ?? 0) + pending;
      b.spent += pending;
      b.local += pending;
      if (lease.ended != null) continue;
    }
    b.reserved += Math.max(0, units(key, lease.allot?.[key] ?? 0) - units(key, lease.used?.[key] ?? 0));
  }
  if (person) return get(person);
  get("user");
  for (const row of hub.tables.person.all("WHERE state='open'")) get(row.id);
  return Object.fromEntries(rows);
}

const label = (person, date) => "day:" + person + ":" + date;

export function dayReport(hub) {
  const cap = budget(hub.setting("dayBudget"));
  if (!cap || !clustered(hub)) return;
  const day = { ...calendar(hub), ...cap };
  return { ...day, balances: balances(hub, day) };
}

// Grants are cumulative caps, not increments. A reduced cap stays charged until the holder reports the reduction.
export function divideDays(hub, offers, plan) {
  const cap = budget(hub.setting("dayBudget"));
  if (!cap || !clustered(hub)) return;
  const { key, limit } = cap, day = { ...calendar(hub), ...cap, term: hub.live.helm.term(),
    cycle: hub.store.value("UPDATE lease_counter SET n=n+1 RETURNING n") };
  for (const o of offers) plan[o.id].day = { ...day, grants: {} };
  if (offers.some(o => o.day?.since !== day.since || o.day.until !== day.until || o.day.key !== key || o.day.limit !== limit)) return;
  const people = new Set(offers.flatMap(o => Object.keys(o.day.balances)));
  const turn = key === "dollars" ? Number(NANO) / 2 : 1;
  for (const person of people) {
    const id = label(person, day.date);
    const rows = offers.map(o => {
      const b = Object.hasOwn(o.day.balances, person) ? o.day.balances[person] : { spent: 0, local: 0, reserved: 0 };
      const old = o.share?.day?.key === key ? o.share.day.grants[id] : null;
      return { ...b, base: b.local + b.reserved, old, o };
    });
    if (rows.some(r => r.unknown || r.spent && !r.byWriter)) continue;
    const sum = f => rows.reduce((v, r) => v + f(r), 0);
    // Two partial copies can share old receipts but each hold new ones. Merge per writer before summing.
    const observed = new Map();
    for (const row of rows) for (const [writer, spent] of Object.entries(row.byWriter ?? {}))
      observed.set(writer, Math.max(observed.get(writer) ?? 0, spent));
    const unclaimed = [...observed.values()].reduce((a, b) => a + b, 0) - sum(r => r.local);
    const total = Math.max(0, limit - Math.max(0, unclaimed));
    const regular = Math.max(0, total - Math.ceil(limit / 20));
    const active = rows.filter(r => plan[r.o.id].slots > 0);
    const receivers = active.some(r => r.o.n) ? active.filter(r => r.o.n) : active;
    const used = sum(r => r.base), spare = Math.max(0, regular - used);
    const part = Math.floor(spare / Math.max(1, receivers.length) / turn) * turn;
    for (const r of rows) r.target = r.base + (receivers.includes(r) ? part : 0);
    if (receivers.length) receivers[0].target += spare - receivers.length * part;
    for (const [field, amount] of [["normal", regular], ["maximum", total]]) {
      const held = r => Math.max(r.base, r.old?.[field] ?? 0);
      let free = Math.max(0, amount - sum(held));
      for (const r of rows) {
        const want = r.target + (field === "maximum" && r === receivers[0] ? Math.max(0, total - used - spare) : 0);
        const grant = Math.min(want, held(r) + free);
        free -= Math.max(0, grant - held(r));
        (plan[r.o.id].day.grants[id] ??= {})[field] = grant;
      }
    }
  }
}

export function daily(hub, row) {
  if (row.request?.remote) return [];
  const boardCap = budget(hub.setting("dayBudget"));
  const ownRow = row.person ? hub.tables.person_budget?.get(row.person) : null;
  const ownCap = ownRow?.budget ? budget(ownRow.budget) : null;
  if (!boardCap && !ownCap) return [];
  const range = calendar(hub), levels = [], cache = new Map();
  const balanceFor = key => {
    if (!cache.has(key)) cache.set(key, balances(hub, { key, ...range }, row.person));
    return cache.get(key);
  };
  if (boardCap) {
    const { key, limit } = boardCap, b = balanceFor(key);
    const reserved = { [key]: value(key, b.reserved) };
    levels.push({ daily: true, limit: { [key]: value(key, limit) }, spent: { [key]: value(key, b.spent) }, reserved, unknown: { [key]: b.unknown } });
    if (clustered(hub)) {
      const helm = hub.live.helm, id = label(row.person, range.date);
      const slice = hub.store.get("SELECT * FROM slice WHERE [of]=? AND hub=?", id, helm.id);
      const grant = slice && slice.term === helm.term() && helm.lead() && slice.until > hub.clock.steady() && JSON.parse(slice.amount);
      const day = helm.state.share?.day, reported = day?.grants[id];
      const current = grant && reported && grant.since === range.since && grant.until === range.until &&
        grant.key === key && grant.limit === limit && grant.cycle === day.cycle;
      const work = row.request ?? row, urgent = work.what === "lead" || work.priority === 0;
      const room = !current ? 0 : Math.min(grant.maximum, reported.maximum,
        ...(urgent ? [] : [grant.normal, reported.normal]));
      levels.push({ slice: true, share: true, limit: { [key]: value(key, room) }, spent: { [key]: value(key, b.local) }, reserved });
    }
  }
  if (ownCap) {
    const { key, limit } = ownCap, b = balanceFor(key);
    const reserved = { [key]: value(key, b.reserved) };
    levels.push({ daily: true, personal: true, limit: { [key]: value(key, limit) }, spent: { [key]: value(key, b.spent) }, reserved, unknown: { [key]: b.unknown } });
  }
  return levels;
}
