import { slotOf, splitFigure, splitKey } from "./series.mjs";
import { tree } from "./progress.mjs";
import { LIFE_PARTS } from "./life.mjs";
import { computeTaskCourses } from "./course.mjs";
import { addNano, divideNano, formatNano } from "./money.mjs";
import { wilson, sortedQuantile, standardizedRate, chooseOver } from "./quality.mjs";
import { buildMoreUrl, capSplitSeries, MAX_ROWS, shapeFigure } from "./read-slice.mjs";
import { HOUR } from "./time.mjs";

const details = `t.zone AS taskZone,t.kind AS type,t.size,t.class,t.owner,t.parent AS module,
  s.role,coalesce(s.machine,t.machine) AS machine`;

function courseRows(store, since, until, era) {
  const rows = store.all(`SELECT c.task,c.life,c.zone,c.begun,c.ended,c.how,c.parts,c.rounds,c.planned,c.judged,
      c.author,c.model,c.harness,c.judge,cast(c.nano AS TEXT) nano,c.unpriced,c.tokens,c.unknown,${details}
    FROM course c CROSS JOIN task t ON c.task=t.id LEFT JOIN session s ON s.name=t.owner
    WHERE c.ended>=? AND c.ended<? AND t.era IS ? ORDER BY c.ended,c.task,c.life`, since, until, era);
  // The reader may run just before the follower consumes a task's terminal event.
  const pending = store.all(`SELECT DISTINCT p.task,${details} FROM task_point p CROSS JOIN task t
    LEFT JOIN session s ON s.name=t.owner WHERE t.id=p.task AND p.era=? AND p.at>=? AND p.at<?
    AND (p.accepted OR p.dropped) AND NOT EXISTS(
      SELECT 1 FROM course c WHERE c.task=p.task AND c.ended=p.at)`, era ?? "", since, until);
  if (pending.length) {
    const missing = new Set(pending.map(r => r.task));
    for (let i = rows.length-1; i >= 0; i--) if (missing.has(rows[i].task)) rows.splice(i,1);
    for (const task of pending) {
      for (const c of computeTaskCourses(store, task.task)) if (c.ended >= since && c.ended < until) rows.push({ ...task, ...c });
    }
    rows.sort((a,b) => a.ended-b.ended || a.task.localeCompare(b.task) || a.life-b.life);
  }
  for (const c of rows) {
    c.zone ||= c.taskZone ?? "";
    c.person = c.author ?? c.owner ?? "";
    c.size ??= "M";
    c.class ??= "known";
    if (typeof c.parts === "string") c.parts = JSON.parse(c.parts);
    if (c.nano != null) c.nano = BigInt(c.nano);
  }
  return rows;
}

export function loadCourses(store, { since, until, scope, zone, filters = {}, figName = "flow", ownFilter, by }) {
  const key = [since, until, filters.period].join("/");
  const cache = scope.courses ??= new Map();
  if (!cache.has(key)) cache.set(key,courseRows(store, since, until, filters.period ?? null));
  const ids = filters.module
    ? new Set(store.all(`${tree([filters.module])} SELECT id FROM tree`, filters.module).map(t => t.id))
    : null;
  return cache.get(key).filter(c => {
    if (!scope.rowVisible(figName,c.zone,zone) || !scope.canSeeZone(c.taskZone) || ids && !ids.has(c.task)) return false;
    if (filters.person && !scope.canSeePerson(filters.person,c.zone)) return false;
    if (["type","size","class","model","person","role","machine"].some(k => filters[k] && c[k] !== filters[k])) return false;
    if (by === "tag" || filters.tag || ownFilter) {
      c.tags ??= store.all("SELECT tag FROM tagged WHERE task=?",c.task).map(t => t.tag);
      if (filters.tag && !c.tags.includes(filters.tag)) return false;
    }
    return !ownFilter || ownFilter(c) === true;
  });
}

export function figureFlow(hub, ctx) {
  const { slots, scope, zone, filters, ownFilter } = ctx;
  const since = slots[0], until = slots.at(-1), numSlots = slots.length - 1;
  const courses = loadCourses(hub.store, { since, until, scope, zone, filters, figName: "flow", ownFilter, by: ctx.by }).filter(c => c.how === "done");
  const durations = courses.map(c => Math.max(0, c.ended - c.begun)).sort((a, b) => a - b);
  const median = sortedQuantile(durations, 0.5);
  const meanTotal = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : 0;
  let totalUnknown = 0;
  for (const c of courses) totalUnknown += c.unknown ?? 0;

  const parts = LIFE_PARTS.map(p => {
    const vals = courses.map(c => c.parts?.[p.key] ?? 0);
    const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
    const sorted = [...vals].sort((a, b) => a - b);
    return {
      key: p.key, title: p.title, zh: p.zh,
      value: mean,
      share: meanTotal > 0 ? mean / meanTotal : 0,
      half: sortedQuantile(sorted, 0.5),
      p95: sortedQuantile(sorted, 0.95),
      n: vals.length
    };
  });
  const largest = [...parts].sort((a, b) => b.value - a.value)[0];

  const halfPts = [], p95Pts = [];
  const split = new Map();
  if (ctx.by) for (const c of courses) {
    for (const key of ctx.by === "tag" ? c.tags : [splitKey(ctx,c)]) {
      if (!key) continue;
      const values = split.get(key) ?? Array.from({ length: numSlots }, () => []);
      values[slotOf(slots,c.ended)].push(c.ended-c.begun);
      split.set(key,values);
    }
  }
  const half = a => sortedQuantile(a.sort((a,b) => a-b), .5);
  const series = [...split].map(([key, groups]) => {
    const all = groups.flat();
    return { key, value: half(all), n: all.length, low: null, high: null, points: groups.map(half) };
  });
  for (let i = 0; i < numSlots; i++) {
    const s0 = slots[i], s1 = slots[i + 1];
    const durs = courses.filter(c => c.ended >= s0 && c.ended < s1).map(c => Math.max(0, c.ended - c.begun)).sort((a, b) => a - b);
    halfPts.push(sortedQuantile(durs, 0.5));
    p95Pts.push(sortedQuantile(durs, 0.95));
  }

  return splitFigure(ctx, shapeFigure({
    name: "flow", group: "flow", title: "Lead time", zh: "从提出到合入", unit: "ms", adds: false,
    value: median,
    n: courses.length,
    all: courses.length,
    beside: largest && courses.length ? { name: largest.key, title: largest.title, zh: largest.zh, unit: "share", value: largest.share } : null,
    lines: [
      { key: "half", value: median, low: null, high: null, n: courses.length, points: halfPts },
      { key: "p95", value: sortedQuantile(durations, 0.95), low: null, high: null, n: courses.length, points: p95Pts }
    ],
    parts,
    gaps: totalUnknown > 0 ? { until, unknown: totalUnknown } : { until },
    more: buildMoreUrl("/tasks", { state: "done", zone }, since, until)
  }), series);
}

export function figureOpen(hub, ctx) {
  const { slots, scope, zone, filters, by } = ctx;
  const store = hub.store, now = hub.now();
  const rows = [];
  // Compute p85 dwell time per type from finished courses.
  const p85ByType = new Map();
  const finished = loadCourses(store, { since: 0, until: now + 1, scope, zone, filters, figName: "open" }).filter(c => c.how === "done");
  const byType = new Map();
  for (const c of finished) {
    if (!byType.has(c.type)) byType.set(c.type, []);
    byType.get(c.type).push(c.ended - c.begun);
  }
  for (const [type, arr] of byType) {
    if (arr.length < 5) continue;
    arr.sort((a, b) => a - b);
    p85ByType.set(type, sortedQuantile(arr, 0.85));
  }

  const counts = new Map();
  const openTasks = store.all("SELECT id, zone, kind, title, state, created, changed FROM task WHERE era IS NULL AND state NOT IN ('done','dropped')");
  for (const t of openTasks) {
    if (!scope.rowVisible("open", t.zone ?? "", zone)) continue;
    if (filters.type && t.kind !== filters.type) continue;
    const tags = (by === "tag" || filters.tag) ? store.all("SELECT tag FROM tagged WHERE task=?", t.id).map(r => r.tag) : null;
    if (filters.tag && !tags.includes(filters.tag)) continue;
    const age = Math.max(0, now - (t.changed ?? t.created));
    const p85 = p85ByType.get(t.kind) ?? null;
    const curPart = t.state === "held" ? "held"
      : t.state === "doing" ? "work"
      : t.state === "verify" ? "test"
      : t.state === "landing" ? "land"
      : "place";
    rows.push({
      task: t.id, title: t.title ?? t.id, zone: t.zone ?? "", type: t.kind,
      part: curPart, age, slow: t.state !== "waiting" && p85 != null && age > Math.max(p85, 5 * 60_000),
      more: buildMoreUrl("/tasks/" + encodeURIComponent(t.id), {}, slots[0], slots.at(-1))
    });
    if (by) {
      const keys = by === "tag" ? tags : [by === "type" ? t.kind : t.zone];
      for (const k of keys) if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  rows.sort((a, b) => b.age - a.age);
  const slowCount = rows.filter(r => r.slow).length;
  const parts = by ? [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, value]) => ({ key, title: key, value, n: value })) : [];
  const fig = shapeFigure({
    name: "open", group: "flow", title: "Open work", zh: "在办的工作", unit: "count", adds: false,
    value: rows.length, n: rows.length, all: rows.length,
    beside: { name: "slow", title: "past p85", zh: "超过 p85", unit: "count", value: slowCount },
    parts,
    columns: [
      { key: "title", title: "task", zh: "任务" },
      { key: "part", title: "part", zh: "阶段" },
      { key: "age", title: "age", zh: "已停留", unit: "ms" }
    ],
    rows: rows.slice(0, MAX_ROWS),
    more: buildMoreUrl("/tasks", { state: "open", zone }, slots[0], slots.at(-1)),
    ...(by && !parts.length && { split: false })
  });
  return by && parts.length ? { figure: fig, splitMeta: { by, keys: parts.map(p => p.key), titles: parts.map(p => p.key) } } : fig;
}

export function figureFirst(hub, ctx) {
  const { slots, scope, zone, filters, by, ownFilter } = ctx;
  const since = slots[0], until = slots.at(-1), numSlots = slots.length - 1;
  const doneCourses = loadCourses(hub.store, { since, until, scope, zone, filters, figName: "first", ownFilter, by }).filter(c => c.how === "done");
  const judged = doneCourses.filter(c => c.judged > 0);
  const unjudged = doneCourses.length - judged.length;
  const good = judged.filter(c => c.rounds === 0).length;
  const ci = wilson(good, judged.length);
  const meanRounds = judged.length ? judged.reduce((s, c) => s + 1 + c.rounds, 0) / judged.length : null;
  const over = chooseOver(slots, judged.map(c => c.ended));

  const seriesPoints = list => {
    const pts = [];
    for (let i = 0; i < numSlots; i++) {
      const end = slots[i + 1], start = end - over;
      const inWin = list.filter(c => c.ended >= start && c.ended < end);
      if (inWin.length < 5) pts.push(null);
      else pts.push(inWin.filter(c => c.rounds === 0).length / inWin.length);
    }
    return pts;
  };

  let lines = [];
  let splitMeta = null;
  if (by) {
    const buckets = new Map();
    for (const c of judged) {
      const keys = by === "tag" ? c.tags : [splitKey(ctx, c)];
      for (const k of keys) {
        if (!k) continue;
        if (by === "person" && !scope.canSeePerson(k, c.zone)) continue;
        if (!buckets.has(k)) buckets.set(k, []);
        buckets.get(k).push(c);
      }
    }
    const rawLines = [...buckets.entries()]
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
      .map(([key, list]) => {
        const g = list.filter(c => c.rounds === 0).length;
        const c = wilson(g, list.length);
        return { key, value: c.value, low: c.low, high: c.high, n: list.length, points: seriesPoints(list) };
      });
    const capped = capSplitSeries(rawLines, { adds: false, by, numSlots });
    lines = capped.lines;
    splitMeta = { by, keys: lines.map(l => l.key), titles: lines.map(l => l.key), ...(capped.omitted ? { omitted: capped.omitted } : {}) };
  } else {
    lines = [{ key: "all", value: ci.value, low: ci.low, high: ci.high, n: judged.length, points: seriesPoints(judged) }];
  }

  // Table by type
  const byType = new Map();
  for (const c of judged) {
    const rec = byType.get(c.type) ?? { type: c.type, good: 0, n: 0 };
    rec.n++;
    if (c.rounds === 0) rec.good++;
    byType.set(c.type, rec);
  }
  const rows = [...byType.values()].sort((a, b) => b.n - a.n).slice(0, MAX_ROWS).map(r => ({
    ...r,
    more: buildMoreUrl("/tasks", { type: r.type, state: "done", zone }, since, until)
  }));

  return {
    figure: shapeFigure({
      name: "first", group: "proof", title: "Passed at once", zh: "一次通过率", unit: "share", adds: false,
      value: ci.value, low: ci.low, high: ci.high, n: judged.length, all: doneCourses.length,
      beside: meanRounds != null ? { name: "rounds", title: "rounds", zh: "轮", unit: "rounds", value: meanRounds } : null,
      over, lines,
      columns: [
        { key: "type", title: "type", zh: "类型" },
        { key: "good", title: "at once", zh: "一次通过", unit: "count" },
        { key: "n", title: "judged", zh: "已验证", unit: "count" }
      ],
      rows,
      gaps: unjudged > 0 ? { until, unjudged } : { until },
      more: buildMoreUrl("/tasks", { state: "done", zone }, since, until)
    }),
    splitMeta
  };
}

export function figureRounds(hub, ctx) {
  const { slots, scope, zone, filters, ownFilter } = ctx;
  const since = slots[0], until = slots.at(-1);
  const judged = loadCourses(hub.store, { since, until, scope, zone, filters, figName: "rounds", ownFilter }).filter(c => c.how === "done" && c.judged > 0);
  const cols = [0, 0, 0, 0, 0]; // 1, 2, 3, 4, 5+ rounds (1 = 0 fault retries)
  let plannedTotal = 0;
  for (const c of judged) {
    const totalFaultRounds = 1 + (c.rounds ?? 0);
    cols[Math.min(4, totalFaultRounds - 1)]++;
    plannedTotal += c.planned ?? 0;
  }
  const mean = judged.length ? judged.reduce((s, c) => s + 1 + (c.rounds ?? 0), 0) / judged.length : null;
  return shapeFigure({
    name: "rounds", group: "proof", title: "Rounds", zh: "轮次", unit: "rounds", adds: false,
    value: mean, n: judged.length, all: judged.length,
    beside: { name: "planned", title: "planned rounds", zh: "计划轮次", unit: "count", value: plannedTotal },
    parts: ["1", "2", "3", "4", "5+"].map((k, i) => ({
      key: k, title: k, zh: k, value: cols[i], share: judged.length ? cols[i] / judged.length : 0, n: cols[i]
    })),
    more: buildMoreUrl("/tasks", { state: "done", zone }, since, until)
  });
}

export function figureModels(hub, ctx) {
  const { slots, scope, zone, filters, ownFilter } = ctx;
  const since = slots[0], until = slots.at(-1);
  const courses = loadCourses(hub.store, { since, until, scope, zone, filters, figName: "models", ownFilter }).filter(c => c.how === "done");
  const judged = courses.filter(c => c.judged > 0);
  const mixCounts = {};
  for (const c of judged) mixCounts[c.type] = (mixCounts[c.type] ?? 0) + 1;

  const byModel = new Map();
  for (const c of courses) {
    const model = c.model || "unknown";
    const rec = byModel.get(model) ?? {
      model, judged: 0, passed: 0, accepted: 0, workMs: 0,
      nano: 0n, unpriced: 0, tokens: 0, allZonesCanCost: true, byType: {}
    };
    rec.accepted++;
    rec.workMs += (c.parts?.work ?? 0) + (c.parts?.repair ?? 0);
    if (!scope.canWorkZone(c.zone)) rec.allZonesCanCost = false;
    else {
      if (c.nano != null) rec.nano = addNano(rec.nano, c.nano);
      rec.unpriced += c.unpriced ?? 0;
      rec.tokens += c.tokens ?? 0;
    }
    if (c.judged > 0) {
      rec.judged++;
      const ok = c.rounds === 0;
      if (ok) rec.passed++;
      const cell = rec.byType[c.type] ?? { good: 0, n: 0 };
      cell.n++;
      if (ok) cell.good++;
      rec.byType[c.type] = cell;
    }
    byModel.set(model, rec);
  }

  const rows = [...byModel.values()].sort((a, b) => b.judged - a.judged || a.model.localeCompare(b.model)).map(r => {
    const rawCi = wilson(r.passed, r.judged);
    const std = standardizedRate(r.byType, mixCounts);
    // Without a single recorded turn the cost isn't zero but unknown.
    const costPerTask = r.allZonesCanCost && r.accepted > 0 && r.unpriced === 0 && r.tokens > 0
      ? formatNano(divideNano(r.nano, r.accepted))
      : null;
    return {
      model: r.model,
      judged: r.judged,
      first: rawCi.value, low: rawCi.low, high: rawCi.high,
      standardized: std.value, standardizedLow: std.low, standardizedHigh: std.high, coverage: std.coverage,
      hours: r.workMs / HOUR,
      ...(r.allZonesCanCost ? { costPerTask } : {})
    };
  });

  const canAnyCost = scope.owner || scope.canWorkZone(zone ?? "");
  return shapeFigure({
    name: "models", group: "agents", title: "Models", zh: "模型", unit: "count", adds: false,
    value: rows.length, n: judged.length, all: courses.length,
    columns: [
      { key: "model", title: "model", zh: "模型" },
      { key: "judged", title: "judged", zh: "已验证", unit: "count" },
      { key: "first", title: "first pass", zh: "一次通过率", unit: "share" },
      { key: "standardized", title: "common mix", zh: "同口径", unit: "share" },
      { key: "hours", title: "hours", zh: "小时", unit: "count" },
      ...(canAnyCost ? [{ key: "costPerTask", title: "API value/task", zh: "每任务等效金额", unit: "dollar" }] : [])
    ],
    rows: rows.slice(0, MAX_ROWS)
  });
}
