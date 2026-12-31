import { mergeBins, summarizeFillBins } from "./bins.mjs";
import { BUILTIN_BOOKS } from "./book.mjs";
import { addNano, divideNano, formatNano, chargeBetween } from "./money.mjs";
import { bootstrapInterval, wilson } from "./quality.mjs";
import { buildMoreUrl, capSplitSeries, readBookSlots, shapeFigure } from "./read-slice.mjs";
import { HOUR } from "./time.mjs";
import { loadCourses } from "./fig-work.mjs";

import { seriesFor, splitKey } from "./series.mjs";

export function figureCost(hub, ctx) {
  const { slots, scope, zone, filters, by } = ctx;
  const numSlots = slots.length - 1;
  const read = readBookSlots(hub.store, BUILTIN_BOOKS.turns, slots, { figName: "cost", scope, zone, filters, ownFilter: ctx.ownFilter, ownFilterKey: ctx.ownFilterKey });
  let totalNano = 0n, pricedTurns = 0, unpricedTurns = 0;
  const bySeries = new Map();

  const addCostEntry = (e, slotIdx) => {
    const k = splitKey(ctx, e.dims);
    if (by && !k) return;
    if (e.name === "cost" && e.sum != null) {
      totalNano = addNano(totalNano, e.sum);
      pricedTurns += Number(e.n);
      const rec = bySeries.get(k) ?? { key: k, nano: 0n, n: 0, pts: Array(numSlots).fill(0n), any: Array(numSlots).fill(false) };
      rec.nano = addNano(rec.nano, e.sum);
      rec.n += Number(e.n);
      if (slotIdx >= 0) { rec.pts[slotIdx] = addNano(rec.pts[slotIdx], e.sum); rec.any[slotIdx] = true; }
      bySeries.set(k, rec);
    } else if (e.name === "unpriced") {
      unpricedTurns += Number(e.sum ?? e.n);
    }
  };
  for (let i = 0; i < numSlots; i++) {
    for (const e of read.perSlot[i].entries) addCostEntry(e, i);
  }
  for (const e of read.unslotted ?? []) addCostEntry(e, -1);

  const rawLines = [...bySeries.values()]
    .sort((a, b) => (b.nano > a.nano ? 1 : b.nano < a.nano ? -1 : a.key.localeCompare(b.key)))
    .map(r => ({
      key: r.key,
      value: formatNano(r.nano),
      low: null, high: null, n: r.n,
      points: r.pts.map((p, idx) => (read.perSlot[idx].incomplete ? null : formatNano(p))),
      _nano: r.nano, _ptsNano: r.pts
    }));
  const capped = capSplitSeries(rawLines, { adds: true, by, numSlots, isMoney: true });
  const lines = capped.lines.map(({ _nano, _ptsNano, ...l }) => ({
    ...l,
    value: typeof l.value === "bigint" ? formatNano(l.value) : l.value,
    points: l.points.map(p => (typeof p === "bigint" ? formatNano(p) : p))
  }));

  const gaps = { until: slots.at(-1) };
  if (unpricedTurns > 0) gaps.unpriced = unpricedTurns;
  if (read.detailGaps.length) gaps.detail = read.detailGaps;

  return {
    figure: shapeFigure({
      name: "cost", group: "cost", title: "Cost", zh: "花费", unit: "dollar", adds: true,
      value: pricedTurns > 0 ? formatNano(totalNano) : (unpricedTurns > 0 ? null : "0.000000000"),
      n: pricedTurns,
      all: pricedTurns + unpricedTurns,
      lines,
      gaps,
      more: buildMoreUrl("/usage", { zone, model: filters.model }, slots[0], slots.at(-1))
    }),
    splitMeta: by ? { by, keys: lines.map(l => l.key), titles: lines.map(l => l.key) } : null
  };
}

export function figureCostTask(hub, ctx) {
  const { slots, scope, zone, filters } = ctx;
  const store = hub.store, since = slots[0], until = slots.at(-1);
  // Gross acceptances in the span (NOT net accepted!).
  const courses = loadCourses(store, { since, until, scope, zone, filters, figName: "cost.task" }).filter(c => c.how === "done");
  const acceptances = courses.length;

  // Classify each usage turn ONCE into disjoint categories: none (no task), dropped, proof, author.
  const buckets = { none: 0n, dropped: 0n, proof: 0n, author: 0n };
  let totalNano = 0n, unpriced = 0, priced = 0;
  const rows = store.each(`SELECT u.hour,u.zone,u.task,u.role,u.model,u.samples,u.input,u.read,u.write,u.output,
      u.turns,u.unpriced,CAST(u.nano AS TEXT) nano,t.state
    FROM usage u LEFT JOIN task t ON t.id=u.task WHERE u.hour>=? AND u.hour<? AND u.era IS ?`,
    Math.floor(since / HOUR)*HOUR, until, filters.period ?? null);
  for (const r of rows) {
    if (!scope.rowVisible("cost.task", r.zone, zone)) continue;
    if ((filters.model && r.model !== filters.model) || (filters.role && r.role !== filters.role)) continue;
    const cat = !r.task ? "none" : r.state === "dropped" ? "dropped"
      : r.role === "verify" ? "proof" : "author";
    const sum = chargeBetween(r, since, until);
    unpriced += sum.unpriced;
    priced += sum.turns - sum.unpriced;
    totalNano = addNano(totalNano, sum.nano);
    buckets[cat] = addNano(buckets[cat], sum.nano);
  }
  const complete = acceptances > 0 && unpriced === 0;
  const unitNano = complete ? divideNano(totalNano, acceptances) : null;
  // Fixed-seed 400-draw bootstrap 95% CI over per-task costs from 8+ cases.
  const perTaskCosts = courses.filter(c => c.unpriced === 0 && c.nano != null).map(c => Number(c.nano));
  const ci = !ctx.comparison && complete && perTaskCosts.length >= 8
    ? bootstrapInterval(perTaskCosts, a => a.reduce((x, y) => x + y, 0) / a.length)
    : { low: null, high: null };

  const labels = [
    ["author", "Author", "开发"],
    ["proof", "Proof", "验证"],
    ["dropped", "Dropped work", "取消的任务"],
    ["none", "No task", "无任务"]
  ];
  const parts = labels.map(([key, title, zh]) => {
    const shareNano = complete ? divideNano(buckets[key], acceptances) : null;
    return {
      key, title, zh,
      value: shareNano != null ? formatNano(shareNano) : null,
      share: totalNano > 0n ? Number(buckets[key]) / Number(totalNano) : 0,
      n: acceptances
    };
  });

  const gaps = { until };
  if (unpriced > 0) gaps.unpriced = unpriced;

  return shapeFigure({
    name: "cost.task", group: "cost", title: "Cost per accepted task", zh: "每个通过的任务花费", unit: "dollar", adds: false,
    value: unitNano != null ? formatNano(unitNano) : null,
    low: ci.low != null ? formatNano(BigInt(Math.round(ci.low))) : null,
    high: ci.high != null ? formatNano(BigInt(Math.round(ci.high))) : null,
    n: acceptances,
    all: acceptances,
    beside: { name: "cost", title: "API value", zh: "等效 API 金额", unit: "dollar", value: priced > 0 || unpriced === 0 ? formatNano(totalNano) : null },
    parts,
    gaps,
    more: buildMoreUrl("/tasks", { state: "done", zone }, since, until)
  });
}

export function figureTokens(hub, ctx) {
  const { slots, scope, zone, filters } = ctx, groups = seriesFor(ctx);
  const numSlots = slots.length - 1;
  const read = readBookSlots(hub.store, BUILTIN_BOOKS.turns, slots, { figName: "tokens", scope, zone, filters, ownFilter: ctx.ownFilter, ownFilterKey: ctx.ownFilterKey });
  const keys = [
    ["tokens.input", "input", "Input", "输入"],
    ["tokens.read", "read", "Cache read", "读缓存"],
    ["tokens.write", "write", "Cache write", "写缓存"],
    ["tokens.output", "output", "Output", "输出"]
  ];
  const totals = Object.fromEntries(keys.map(([, k]) => [k, 0n]));
  const series = Object.fromEntries(keys.map(([, k]) => [k, Array(numSlots).fill(0)]));
  let totalTurns = 0;

  for (let i = 0; i < numSlots; i++) {
    for (const e of read.perSlot[i].entries) {
      if (e.name === "turns") totalTurns += Number(e.sum ?? e.n);
      const match = keys.find(([f]) => f === e.name);
      if (match && e.sum != null) {
        groups.add(e.dims, i, Number(e.sum));
        totals[match[1]] += e.sum;
        series[match[1]][i] += Number(e.sum);
      }
    }
    if (read.perSlot[i].incomplete) {
      for (const [, k] of keys) series[k][i] = null;
    }
  }
  for (const e of read.unslotted ?? []) {
    if (e.name === "turns") totalTurns += Number(e.sum ?? e.n);
    const match = keys.find(([f]) => f === e.name);
    if (match && e.sum != null) totals[match[1]] += e.sum;
  }
  const grand = totals.input + totals.read + totals.write + totals.output;
  return groups.finish(shapeFigure({
    name: "tokens", group: "cost", title: "Tokens", zh: "Token", unit: "tokens", adds: true,
    value: Number(grand), n: totalTurns, all: totalTurns,
    lines: keys.map(([, k]) => ({ key: k, value: Number(totals[k]), low: null, high: null, n: totalTurns, points: series[k] })),
    parts: keys.map(([, k, title, zh]) => ({
      key: k, title, zh, value: Number(totals[k]), share: grand > 0n ? Number(totals[k]) / Number(grand) : 0, n: totalTurns
    })),
    gaps: read.detailGaps.length ? { until: slots.at(-1), detail: read.detailGaps } : { until: slots.at(-1) }
  }));
}

export function figureHit(hub, ctx) {
  const { slots, scope, zone, filters } = ctx, groups = seriesFor(ctx);
  const numSlots = slots.length - 1;
  const read = readBookSlots(hub.store, BUILTIN_BOOKS.turns, slots, { figName: "hit", scope, zone, filters, ownFilter: ctx.ownFilter, ownFilterKey: ctx.ownFilterKey });
  let totRead = 0n, totDenom = 0n;
  const pts = [];
  for (let i = 0; i < numSlots; i++) {
    let r = 0n, d = 0n;
    for (const e of read.perSlot[i].entries) {
      if (e.sum == null) continue;
      if (["tokens.read","tokens.input","tokens.write"].includes(e.name)) {
        groups.add(e.dims, i, e.name === "tokens.read" ? Number(e.sum) : 0, Number(e.sum));
      }
      if (e.name === "tokens.read") { r += e.sum; d += e.sum; }
      else if (e.name === "tokens.input" || e.name === "tokens.write") d += e.sum;
    }
    totRead += r; totDenom += d;
    pts.push(read.perSlot[i].incomplete || d === 0n ? null : Number(r) / Number(d));
  }
  return groups.finish(shapeFigure({
    name: "hit", group: "cost", title: "Cache hit", zh: "缓存命中率", unit: "share", adds: false,
    value: totDenom > 0n ? Number(totRead) / Number(totDenom) : null,
    n: Number(totRead), all: Number(totDenom),
    lines: [{ key: "all", value: totDenom > 0n ? Number(totRead) / Number(totDenom) : null, low: null, high: null, n: Number(totDenom), points: pts }],
    gaps: read.detailGaps.length ? { until: slots.at(-1), detail: read.detailGaps } : { until: slots.at(-1) }
  }));
}

export function figureContext(hub, ctx) {
  const { slots, scope, zone, filters } = ctx;
  const handoverAt = hub.setting("handoverAt");
  const read = readBookSlots(hub.store, BUILTIN_BOOKS.turns, slots, { figName: "context", scope, zone, filters, needsBins: true, ownFilter: ctx.ownFilter, ownFilterKey: ctx.ownFilterKey });
  const binBufs = [];
  let allTurns = 0;
  for (const s of [...read.perSlot, { entries: read.unslotted ?? [] }]) {
    for (const e of s.entries) {
      if (e.name === "turns") allTurns += Number(e.sum ?? e.n);
      if (e.name === "fill" && e.bins) binBufs.push(e.bins);
    }
  }
  const merged = mergeBins(binBufs);
  const fill = summarizeFillBins(merged, handoverAt);
  const ci = wilson(fill.over, fill.n);
  return shapeFigure({
    name: "context", group: "cost", title: "Context fill", zh: "上下文占用", unit: "share", adds: false,
    value: ci.value, low: ci.low, high: ci.high, n: fill.n, all: allTurns,
    spread: { edges: fill.edges.map(p => p / 100), n: fill.counts, unit: "share" },
    gaps: read.detailGaps.length ? { until: slots.at(-1), detail: read.detailGaps } : { until: slots.at(-1) }
  });
}
