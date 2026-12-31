/** Partitioned hybrid reader (folded hours + raw edge slices), §3.2 shape helpers, S59 marks, and multi-machine points. */
import { mergeBins } from "./bins.mjs";
import { bookForm, computeSlice, DIMS } from "./book.mjs";
import { addNano } from "./money.mjs";
import { DAY, HOUR, MINUTE } from "./time.mjs";

export const MAX_FIGURES = 12;
export const MAX_SERIES = 8;
export const MAX_ROWS = 200;
export const MAX_MARKS = 40;


export function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[n];
}

export function nearest(word, choices, max = 3) {
  const w = String(word).toLowerCase();
  return [...choices]
    .map(c => ({ c, d: levenshtein(w, c.toLowerCase()) }))
    .filter(x => x.d <= Math.max(2, Math.floor(w.length / 2)))
    .sort((a, b) => a.d - b.d || a.c.localeCompare(b.c))
    .slice(0, max)
    .map(x => x.c);
}

export function parseTimeInput(raw, now) {
  if (raw == null || raw === "") return null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  const s = String(raw).trim();
  const rel = /^(\d+(?:\.\d+)?)(ms|s|m|h|d|w)$/.exec(s);
  if (rel) {
    const mult = { ms: 1, s: 1000, m: MINUTE, h: HOUR, d: DAY, w: 7 * DAY }[rel[2]];
    return Math.round(now - Number(rel[1]) * mult);
  }
  if (/^\d+$/.test(s)) return Number(s);
  const parsed = Date.parse(s);
  if (Number.isFinite(parsed)) return parsed;
  throw Object.assign(new Error(`invalid time value: ${raw}`), { code: "usage" });
}

/** Ensures every figure matches the exact §3.2 contract and never exposes min/max fields. */
export function shapeFigure(spec) {
  const out = {
    name: spec.name,
    group: spec.group,
    title: spec.title,
    zh: spec.zh,
    unit: spec.unit,
    adds: Boolean(spec.adds),
    value: spec.value ?? null,
    low: spec.low ?? null,
    high: spec.high ?? null,
    n: spec.n ?? 0,
    all: spec.all ?? (spec.n ?? 0),
    before: spec.before ?? null,
    goal: spec.goal ?? null,
    beside: spec.beside ?? null,
    over: spec.over ?? null,
    lines: spec.lines ?? [],
    parts: spec.parts ?? [],
    spread: spec.spread ?? null,
    grid: spec.grid ?? [],
    columns: spec.columns ?? [],
    rows: spec.rows ?? [],
    gaps: spec.gaps ?? {},
    more: spec.more ?? null
  };
  if (spec.split === false) out.split = false;
  if (spec.change !== undefined) out.change = spec.change;
  return out;
}

export function buildMoreUrl(base, filters = {}, since, until) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) {
    if (v != null && v !== "") params.set(k, String(v));
  }
  if (since != null) params.set("since", String(since));
  if (until != null) params.set("until", String(until));
  const q = params.toString();
  return q ? `${base}?${q}` : base;
}

/**
 * Enforces the 8-named-series cap (§3.2, §5):
 * Only when additive and disjoint (not overlapping tags!) may remaining series fold into 'other'.
 * Otherwise returns omitted count and never sums percentages or non-additive values.
 */
export function capSplitSeries(seriesList, { adds, by, numSlots, isMoney = false }) {
  if (by === "person") {
    // Rows by person are sorted alphabetically by name and never ranked (§3.11).
    seriesList.sort((a, b) => a.key.localeCompare(b.key));
  }
  if (seriesList.length <= MAX_SERIES) return { lines: seriesList, omitted: 0 };
  const kept = seriesList.slice(0, MAX_SERIES);
  const rest = seriesList.slice(MAX_SERIES);
  if (!adds || by === "tag") {
    return { lines: kept, omitted: rest.length };
  }
  // Fold disjoint additive remainders into 'other'.
  const pts = Array(numSlots).fill(isMoney ? 0n : 0);
  let total = isMoney ? 0n : 0;
  let totalN = 0;
  for (const s of rest) {
    totalN += s.n ?? 0;
    if (isMoney) total = addNano(total, s._nano ?? 0n);
    else total += Number(s.value ?? 0);
    for (let i = 0; i < numSlots; i++) {
      const p = isMoney ? (s._ptsNano?.[i] ?? 0n) : (s.points?.[i] ?? 0);
      if (isMoney) pts[i] = addNano(pts[i], p);
      else if (p != null) pts[i] += p;
    }
  }
  kept.push({
    key: "other",
    value: isMoney ? total : total,
    low: null,
    high: null,
    n: totalN,
    points: pts,
    ...(isMoney ? { _nano: total, _ptsNano: pts } : {})
  });
  return { lines: kept, omitted: 0 };
}

/**
 * Partitioned book reader (§4.2): for each half-open slot [slots[i], slots[i+1]), partitions at UTC hours.
 * Uses folded hour rows only for complete hours completely inside that slot with current form, not stale and not capped.
 * Uses raw source rows for edge/unfolded/stale/capped slices when source coverage exists; otherwise marks gaps.detail.
 */
export function readBookSlots(store, book, slots, {
  figName, scope, zone, by, filters = {}, needsBins = false, forceRaw = false, ownFilter = null, ownFilterKey = null
}) {
  const fold = store.get("SELECT * FROM fold WHERE book=?", book.name);
  const turns = book.name === "turns";
  // Member windows expose only valid turn hours through authorized lines, never the fold cursor.
  const current = fold ? fold.form === bookForm(book) : turns && !scope.owner;
  const useHours = !forceRaw && current && (turns || !filters.period &&
    !store.value("SELECT 1 FROM period WHERE start<? AND end>? LIMIT 1", slots.at(-1),slots[0]));
  const cache = scope.books ??= new Map();
  const key = JSON.stringify([book.name, by, slots, scope.requiredLevelForFigure(figName), zone, filters, needsBins, forceRaw, ownFilterKey ?? Boolean(ownFilter)]);
  if (cache.has(key)) return cache.get(key);
  const gaps = [], perSlot = [];
  const matches = dims => scope.rowVisible(figName, dims.zone, zone) &&
    ["model","role","machine","person","kind"].every(field => !filters[field] || dims[field] === filters[field]) &&
    (!ownFilter || ownFilter({ ...dims, type: dims.kind || dims.type || "" }) === true);
  const marked = new Set();
  // A partial chapter can include rows outside its nominal dates. A line is usable
  // only when all source rows matching this selection belong to the requested chapter.
  if (useHours && turns) {
    const from = Math.floor(slots[0]/HOUR)*HOUR;
    const other = filters.period ? "era IS NOT ?" : "era IS NOT NULL";
    for (const r of store.each(`SELECT DISTINCT CAST(hour/${HOUR} AS INTEGER) h,zone,model,role,machine,person FROM usage
        WHERE hour>=? AND hour<? AND ${other}`, from,slots.at(-1),...(filters.period ? [filters.period] : []))) {
      if (matches(r)) marked.add(r.h);
    }
  }
  if (useHours && fold) for (const table of ["stale", "fold_skip"]) {
    for (const { hour } of store.each(`SELECT hour FROM ${table} WHERE book=? AND hour>=? AND hour<?`,
        book.name, Math.floor(slots[0]/HOUR), Math.ceil(slots.at(-1)/HOUR))) marked.add(hour);
  }
  for (let i = 1; i < slots.length; i++) {
    const start = slots[i-1], end = slots[i], entries = [], before = gaps.length;
    function raw(a,b) {
      if (a >= b) return;
      if (fold && a < fold.since) {
        gaps.push([a,b]);
        return;
      }
      const slice = computeSlice(store, book, a, b, filters.period ?? null, { by, filters, matches });
      if (turns && !slice.rebuildable.has("fill") && (needsBins || a%HOUR || b%HOUR)) gaps.push([a,b]);
      for (const e of slice.entries) if (matches(e.dims)) entries.push(e);
    }
    let cursor = start;
    if (useHours) {
      const first = Math.ceil(Math.max(start,fold?.retained ?? start)/HOUR), last = Math.floor(Math.min(end,fold?.until ?? end)/HOUR);
      if (first < last) {
        const rows = store.each(`SELECT h.hour,l.name,l.zone,l.person,l.machine,l.harness,l.account,l.model,l.role,l.kind,l.word,
          CAST(h.n AS TEXT) n, CAST(h.sum AS TEXT) total,h.bins FROM hour h CROSS JOIN line l ON l.id=h.line
          WHERE h.hour>=? AND h.hour<? AND l.book=? ORDER BY h.hour`, first,last,book.name);
        for (const row of rows) {
          if (marked.has(row.hour)) continue;
          const at = row.hour * HOUR;
          raw(cursor,at);
          cursor = at + HOUR;
          if (!matches(row)) continue;
          const dims = Object.fromEntries(DIMS.map(k => [k,row[k]]));
          entries.push({ name: row.name, dims, n: BigInt(row.n), sum: row.total == null ? null : BigInt(row.total),
            bins: row.bins && Buffer.from(row.bins) });
        }
      }
    }
    raw(cursor,end);
    perSlot.push({ entries, incomplete: gaps.length !== before });
  }
  // §4.6: Whole UTC hours that lie completely inside [slots[0], slots.at(-1)) but crossed an internal
  // non-integral TZ slot boundary with stripped detail stay accessible for the headline total without
  // shifting them into either affected slot.
  const unslotted = [];
  if (turns && gaps.length && slots.length >= 2) {
    const spanStart = slots[0], spanEnd = slots.at(-1);
    const wholeHours = new Set();
    for (const [a, b] of gaps) {
      const h0 = Math.floor(a / HOUR), h1 = Math.floor((b - 1) / HOUR);
      for (let h = h0; h <= h1; h++) {
        if (h * HOUR >= spanStart && (h + 1) * HOUR <= spanEnd) wholeHours.add(h);
      }
    }
    for (const h of [...wholeHours].sort((a, b) => a - b)) {
      const hStart = h * HOUR, hEnd = (h + 1) * HOUR;
      if (useHours && !marked.has(h) && (!fold || (hStart >= fold.retained && hEnd <= fold.until))) {
        const rows = store.all(`SELECT h.hour,l.name,l.zone,l.person,l.machine,l.harness,l.account,l.model,l.role,l.kind,l.word,
          CAST(h.n AS TEXT) n, CAST(h.sum AS TEXT) total,h.bins FROM hour h CROSS JOIN line l ON l.id=h.line
          WHERE h.hour=? AND l.book=?`, h, book.name);
        if (rows.length) {
          for (const row of rows) {
            if (!matches(row)) continue;
            const dims = Object.fromEntries(DIMS.map(k => [k, row[k]]));
            unslotted.push({ name: row.name, dims, n: BigInt(row.n), sum: row.total == null ? null : BigInt(row.total),
              bins: row.bins && Buffer.from(row.bins) });
          }
          continue;
        }
      }
      const slice = computeSlice(store, book, hStart, hEnd, filters.period ?? null, { by, filters, matches });
      for (const e of slice.entries) if (matches(e.dims)) unslotted.push(e);
    }
  }
  const result = { perSlot, detailGaps: gaps, unslotted };
  cache.set(key,result);
  return result;
}

/** S59: Collects up to 40 visible change marks in [since, until), joining marks in the same slot with count n. */
const markKinds = ["stats.marked", "price.set", "guard.set", "update.installed", "program.updated", "ruleset.used", "setting.changed"];
export function canCompareMark(mark, scope, zone) {
  return markKinds.includes(mark.kind) && (mark.zone ? scope.rowVisible("progress", mark.zone, zone) : scope.canSeeZone(null));
}

export function visibleMarks(store, slots, scope, requestedZone = null) {
  if (slots.length < 2) return [];
  const since = slots[0], until = slots.at(-1);
  const marks = store.all(
    `SELECT seq, at, kind, zone, text, data FROM event
     WHERE kind IN (${markKinds.map(() => "?").join(",")}) AND NOT coalesce(held,0) AND at >= ? AND at < ?
     ORDER BY at, seq`,
    ...markKinds, since, until
  );
  const bySlot = new Map();
  for (const m of marks) {
    if (!canCompareMark(m, scope, requestedZone)) continue;
    // Find slot index.
    let slotIdx = 0;
    for (let i = 0; i < slots.length - 1; i++) {
      if (m.at >= slots[i] && m.at < slots[i + 1]) { slotIdx = i; break; }
    }
    let title = m.text;
    if (!title && m.data) {
      try { const d = JSON.parse(m.data); title = d.title ?? (m.kind === "price.set" ? `price: ${d.model}` : m.kind); }
      catch { title = m.kind; }
    }
    const existing = bySlot.get(slotIdx);
    if (!existing) {
      bySlot.set(slotIdx, { id: m.seq, at: m.at, slot: slotIdx, kind: m.kind, zone: m.zone ?? null, title: title ?? m.kind, n: 1 });
    } else {
      existing.n++;
    }
  }
  return [...bySlot.values()].sort((a, b) => a.at - b.at).slice(0, MAX_MARKS);
}
