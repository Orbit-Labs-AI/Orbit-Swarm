import { keyOf } from "../session/models.mjs";
import { capSplitSeries } from "./read-slice.mjs";

export function slotOf(edges, at) {
  if (at < edges[0] || at >= edges.at(-1)) return -1;
  let lo = 0, hi = edges.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (edges[mid] > at) hi = mid;
    else lo = mid;
  }
  return lo;
}

export function splitKey({ scope, by }, dims) {
  if (!by) return "all";
  if (by === "model") return keyOf(dims.model) ?? dims.model;
  if (by === "account") return scope.accountLabel(dims.account);
  if (by === "person" && !scope.canSeePerson(dims.person, dims.zone)) return null;
  if (by === "machine" && !scope.canSeeMachine(dims.machine)) return null;
  return dims[by] || (by === "type" && dims.kind) || null;
}

export function splitFigure(ctx, figure, series) {
  if (!ctx.by) return figure;
  const { lines, omitted } = capSplitSeries(series.sort((a,b) => b.n-a.n || a.key.localeCompare(b.key)),
    { by: ctx.by, adds: figure.adds, numSlots: ctx.slots.length-1 });
  if (!lines.length) return { ...figure, split: false };
  const keys = lines.map(l => l.key);
  return { figure: { ...figure, lines }, splitMeta: { by: ctx.by, keys, titles: keys, ...(omitted && { omitted }) } };
}

// Never average a share. Add its numerator and denominator within each slot first.
export function seriesFor(ctx) {
  const rows = new Map(), size = ctx.slots.length - 1;
  function add(dims, index, value, denominator, n = 1) {
    if (!ctx.by || index < 0) return;
    const key = splitKey(ctx, dims);
    if (!key) return;
    let row = rows.get(key);
    if (!row) {
      row = { key, n: 0, points: Array(size).fill(0), base: denominator == null ? null : Array(size).fill(0) };
      rows.set(key, row);
    }
    row.n += n;
    row.points[index] += value;
    if (row.base) row.base[index] += denominator;
  }
  function finish(figure, times) {
    const sum = a => a.reduce((x,y) => x + y, 0);
    const ratio = (a, b) => b == null ? a : b ? a / b : null;
    const series = [...rows.values()].map(({ key, n, points, base }) => {
      const weights = times ?? base;
      return { key, n, low: null, high: null, value: ratio(sum(points), weights && sum(weights)),
        points: weights ? points.map((p,i) => ratio(p, weights[i])) : points };
    });
    return splitFigure(ctx, figure, series);
  }
  return { add, finish };
}
