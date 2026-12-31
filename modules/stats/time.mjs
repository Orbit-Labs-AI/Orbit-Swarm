import { addCalendarDays, localDateStartUtc, localDayBounds, localParts, validateTz } from "../../core/clock.mjs";
export { addCalendarDays, localDateStartUtc, localDayBounds, localParts, validateTz };

export const MINUTE = 60_000;
export const QUARTER = 15 * MINUTE;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const WEEK = 7 * DAY;

/** Exact UTC [since, until) bounds of a local calendar month YYYY-MM in tz. */
export function monthBoundsUtc(monthStr, tz = "UTC") {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(monthStr));
  if (!m) throw Object.assign(new Error(`month must be YYYY-MM, not ${monthStr}`), { code: "usage" });
  const year = Number(m[1]), month = Number(m[2]);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return {
    since: localDateStartUtc(year, month, 1, tz),
    until: localDateStartUtc(nextYear, nextMonth, 1, tz)
  };
}

export function localWeekBounds(at, tz = "UTC") {
  const p = localParts(at, tz);
  const mon = addCalendarDays(p.year, p.month, p.day, -(p.weekday - 1));
  const nextMon = addCalendarDays(mon.year, mon.month, mon.day, 7);
  return {
    since: localDateStartUtc(mon.year, mon.month, mon.day, tz),
    until: localDateStartUtc(nextMon.year, nextMon.month, nextMon.day, tz)
  };
}

function dayEdges(since, until, tz) {
  const edges = [since];
  const p = localParts(since, tz);
  let cur = addCalendarDays(p.year, p.month, p.day, 1);
  while (true) {
    const t = localDateStartUtc(cur.year, cur.month, cur.day, tz);
    if (t >= until) break;
    if (t > edges.at(-1)) edges.push(t);
    if (edges.length > 401) return null;
    cur = addCalendarDays(cur.year, cur.month, cur.day, 1);
  }
  edges.push(until);
  return edges;
}

function weekEdges(since, until, tz) {
  const edges = [since];
  const p = localParts(since, tz);
  let cur = addCalendarDays(p.year, p.month, p.day, 8 - p.weekday);
  while (true) {
    const t = localDateStartUtc(cur.year, cur.month, cur.day, tz);
    if (t >= until) break;
    if (t > edges.at(-1)) edges.push(t);
    if (edges.length > 401) return null;
    cur = addCalendarDays(cur.year, cur.month, cur.day, 7);
  }
  edges.push(until);
  return edges;
}

function fixedEdges(since, until, stepMs) {
  const edges = [since];
  let next = (Math.floor(since / stepMs) + 1) * stepMs;
  while (next < until) {
    edges.push(next);
    if (edges.length > 401) return null;
    next += stepMs;
  }
  edges.push(until);
  return edges;
}

/**
 * Builds half-open slot edges [since, ..., until] according to §3.1 and §4.6.
 * Never returns more than 400 slots. Throws code 'much' if requested step exceeds its permitted span.
 */
export function buildSlots(since, until, step = "auto", tz = "UTC") {
  validateTz(tz);
  if (!Number.isFinite(since) || !Number.isFinite(until) || since >= until) {
    throw Object.assign(new Error("invalid time range: since must be before until"), { code: "usage" });
  }
  const span = until - since;
  if (step === "quarter") {
    if (span > 2 * DAY) throw Object.assign(new Error("quarter hours go up to 2 days; use --step hour"), { code: "much" });
    return { step: "quarter", slots: fixedEdges(since, until, QUARTER) };
  }
  if (step === "hour") {
    if (span > 16 * DAY) throw Object.assign(new Error("hours go up to 16 days; use --step day"), { code: "much" });
    return { step: "hour", slots: fixedEdges(since, until, HOUR) };
  }
  if (step === "day") {
    const slots = dayEdges(since, until, tz);
    if (!slots || slots.length - 1 > 400) throw Object.assign(new Error("days go up to 400 slots; use --step week"), { code: "much" });
    return { step: "day", slots };
  }
  if (step === "week") {
    const slots = weekEdges(since, until, tz);
    if (!slots || slots.length - 1 > 400) throw Object.assign(new Error("span exceeds 400 weeks"), { code: "much" });
    return { step: "week", slots };
  }
  if (step !== "auto") {
    throw Object.assign(new Error(`step is one of auto, quarter, hour, day, week, not ${step}`), { code: "usage" });
  }
  // auto: first permitted step giving <= 60 slots; else coarsest permitted step up to 400 slots.
  const candidates = [
    span <= 2 * DAY ? { step: "quarter", slots: fixedEdges(since, until, QUARTER) } : null,
    span <= 16 * DAY ? { step: "hour", slots: fixedEdges(since, until, HOUR) } : null,
    { step: "day", slots: dayEdges(since, until, tz) },
    { step: "week", slots: weekEdges(since, until, tz) }
  ].filter(c => c && c.slots && c.slots.length - 1 <= 400);
  const preferred = candidates.find(c => c.slots.length - 1 <= 60);
  if (preferred) return preferred;
  const fallback = candidates.at(-1);
  if (!fallback) throw Object.assign(new Error("span exceeds 400 weeks"), { code: "much" });
  return fallback;
}

/**
 * Partitions a single half-open slot [start, end) into exact UTC hours completely inside it
 * and at most two partial raw edge slices [start, edge) and [edge, end).
 */
export function partitionSlot(start, end) {
  const firstFullHour = Math.ceil(start / HOUR);
  const lastFullHour = Math.floor(end / HOUR);
  if (firstFullHour >= lastFullHour) {
    return { raw: [[start, end]], hours: [] };
  }
  const raw = [];
  const firstMs = firstFullHour * HOUR;
  const lastMs = lastFullHour * HOUR;
  if (start < firstMs) raw.push([start, firstMs]);
  const hours = [];
  for (let h = firstFullHour; h < lastFullHour; h++) hours.push(h);
  if (lastMs < end) raw.push([lastMs, end]);
  return { raw, hours };
}

/** Returns UTC hour index floor(ms / HOUR). */
export const utcHour = ms => Math.floor(ms / HOUR);
/** Returns UTC day index floor(ms / DAY). */
export const utcDay = ms => Math.floor(ms / DAY);
/** Formats UTC day index as YYYY-MM-DD. */
export const formatUtcDay = dayIndex => new Date(dayIndex * DAY).toISOString().slice(0, 10);
/** Parses strict YYYY-MM-DD to UTC day index, or returns null. */
export function parseUtcDay(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() + 1 !== mo || check.getUTCDate() !== d) return null;
  return Math.floor(ms / DAY);
}
