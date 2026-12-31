import { openQuestion } from "../message/types.mjs";
import { mergeBins, quantileOfBins } from "./bins.mjs";
import { BUILTIN_BOOKS } from "./book.mjs";
import { wilson } from "./quality.mjs";
import { buildMoreUrl, MAX_ROWS, readBookSlots, shapeFigure } from "./read-slice.mjs";
import { seriesFor } from "./series.mjs";
import { DAY } from "./time.mjs";

export function figureMessages(hub, ctx) {
  const { slots, scope, zone, filters } = ctx, groups = seriesFor(ctx);
  const numSlots = slots.length - 1;
  const sentRead = readBookSlots(hub.store, BUILTIN_BOOKS.sent, slots, { figName: "messages", scope, zone, filters, by: ctx.by, ownFilter: ctx.ownFilter, ownFilterKey: ctx.ownFilterKey });
  const letRead = readBookSlots(hub.store, BUILTIN_BOOKS.letters, slots, { figName: "messages", scope, zone, filters, ownFilter: ctx.ownFilter, ownFilterKey: ctx.ownFilterKey });
  let totalSent = 0, totalLetters = 0;
  const byKind = new Map();
  for (let i = 0; i < numSlots; i++) {
    for (const e of sentRead.perSlot[i].entries) {
      const k = e.dims.kind || "note";
      const rec = byKind.get(k) ?? { type: k, sent: 0, letters: 0, tokens: 0, pts: Array(numSlots).fill(0) };
      if (e.name === "sent") {
        const c = Number(e.sum ?? e.n);
        groups.add(e.dims,i,c,null,c);
        totalSent += c; rec.sent += c; rec.pts[i] += c;
      } else if (e.name === "read.tokens") rec.tokens += Number(e.sum ?? 0);
      byKind.set(k, rec);
    }
    for (const e of letRead.perSlot[i].entries) {
      if (e.name !== "letters") continue;
      const k = e.dims.kind || "note";
      const rec = byKind.get(k) ?? { type: k, sent: 0, letters: 0, tokens: 0, pts: Array(numSlots).fill(0) };
      const c = Number(e.sum ?? e.n);
      totalLetters += c; rec.letters += c;
      byKind.set(k, rec);
    }
  }
  const rows = [...byKind.values()].sort((a, b) => b.sent - a.sent).slice(0, MAX_ROWS).map(({ pts, ...r }) => ({
    ...r, more: buildMoreUrl("/messages", { kind: r.type, zone }, slots[0], slots.at(-1))
  }));
  const lines = [...byKind.values()].sort((a, b) => b.sent - a.sent).slice(0, 8).map(r => ({
    key: r.type, value: r.sent, low: null, high: null, n: r.sent, points: r.pts
  }));
  return groups.finish(shapeFigure({
    name: "messages", group: "messages", title: "Messages", zh: "消息", unit: "count", adds: true,
    value: totalSent, n: totalSent, all: totalSent,
    beside: { name: "letters", title: "letters", zh: "份", unit: "count", value: totalLetters },
    lines,
    columns: [
      { key: "type", title: "type", zh: "类型" },
      { key: "sent", title: "sent", zh: "发出", unit: "count" },
      { key: "letters", title: "letters", zh: "收件份数", unit: "count" },
      { key: "tokens", title: "tokens", zh: "阅读 Token", unit: "tokens" }
    ],
    rows,
    more: buildMoreUrl("/messages", { zone }, slots[0], slots.at(-1))
  }));
}

export function figureDelivery(hub, ctx) {
  const { slots, scope, zone, filters } = ctx;
  const numSlots = slots.length - 1;
  const read = readBookSlots(hub.store, BUILTIN_BOOKS.delivery, slots, { figName: "delivery", scope, zone, filters, needsBins: true, ownFilter: ctx.ownFilter, ownFilterKey: ctx.ownFilterKey });
  const allHanded = [], allRead = [];
  const halfPts = [], p95Pts = [];
  let handedN = 0, readN = 0, clocks = 0;

  for (let i = 0; i < numSlots; i++) {
    const slotRead = [];
    for (const e of read.perSlot[i].entries) {
      if (e.name === "clocks") clocks += Number(e.sum ?? e.n);
      if (e.name === "handed.ms" && e.bins) { allHanded.push(e.bins); handedN += Number(e.n); }
      if (e.name === "read.ms" && e.bins) { allRead.push(e.bins); slotRead.push(e.bins); readN += Number(e.n); }
    }
    const mergedSlot = mergeBins(slotRead);
    halfPts.push(quantileOfBins(mergedSlot, 0.5));
    p95Pts.push(quantileOfBins(mergedSlot, 0.95));
  }
  const mHanded = mergeBins(allHanded), mRead = mergeBins(allRead);
  const readHalf = quantileOfBins(mRead, 0.5), readP95 = quantileOfBins(mRead, 0.95);
  const handedHalf = quantileOfBins(mHanded, 0.5), handedP95 = quantileOfBins(mHanded, 0.95);
  const gaps = { until: slots.at(-1) };
  if (clocks > 0) gaps.clocks = clocks;

  return shapeFigure({
    name: "delivery", group: "messages", title: "Delivery", zh: "送达", unit: "ms", adds: false,
    value: readHalf ?? handedHalf,
    n: readN + handedN, all: readN + handedN,
    beside: handedHalf != null ? { name: "handed", title: "handed", zh: "送达中位", unit: "ms", value: handedHalf } : null,
    lines: [
      { key: "half", value: readHalf, low: null, high: null, n: readN, points: halfPts },
      { key: "p95", value: readP95, low: null, high: null, n: readN, points: p95Pts }
    ],
    parts: [
      { key: "handed", title: "Handed", zh: "送达", value: handedHalf, half: handedHalf, p95: handedP95, n: handedN },
      { key: "read", title: "Read", zh: "已读", value: readHalf, half: readHalf, p95: readP95, n: readN }
    ],
    gaps
  });
}

export function figureAnswers(hub, ctx) {
  const { slots, scope, zone, filters } = ctx;
  const read = readBookSlots(hub.store, BUILTIN_BOOKS.answers, slots, { figName: "answers", scope, zone, filters, needsBins: true, ownFilter: ctx.ownFilter, ownFilterKey: ctx.ownFilterKey });
  let good = 0, closed = 0, clocks = 0;
  const msBins = [];
  for (const s of read.perSlot) {
    for (const e of s.entries) {
      if (e.name === "answers.good") good += Number(e.sum ?? e.n);
      else if (e.name === "answers.closed") closed += Number(e.sum ?? e.n);
      else if (e.name === "clocks") clocks += Number(e.sum ?? e.n);
      else if (e.name === "answers.ms" && e.bins) msBins.push(e.bins);
    }
  }
  let openNow = 0;
  for (const m of hub.store.all(`SELECT zone FROM message WHERE ${openQuestion}`)) {
    if (scope.rowVisible("answers", m.zone ?? "", zone)) openNow++;
  }
  const ci = wilson(good, closed);
  const medianMs = quantileOfBins(mergeBins(msBins), 0.5);
  return shapeFigure({
    name: "answers", group: "messages", title: "Answers", zh: "答复", unit: "share", adds: false,
    value: ci.value, low: ci.low, high: ci.high, n: closed, all: closed + openNow,
    beside: medianMs != null ? { name: "reply", title: "half answer time", zh: "答复中位", unit: "ms", value: medianMs } : null,
    gaps: clocks > 0 ? { until: slots.at(-1), clocks } : { until: slots.at(-1) },
    more: buildMoreUrl("/messages", { kind: "question", zone }, slots[0], slots.at(-1))
  });
}

export function figureGuard(hub, ctx) {
  const { slots, scope, zone } = ctx;
  const store = hub.store, since = slots[0], until = slots.at(-1);
  let screened = 0, held = 0, passed = 0, dropped = 0;
  const byRule = new Map(), seen = new Set();
  for (const r of store.each(`SELECT zone,action,good,hits,hold FROM screening
    WHERE at>=? AND at<? AND stage='rules'`, since, until)) {
    if (!scope.rowVisible("guard", r.zone, zone)) continue;
    if (r.hold && seen.has(r.hold)) continue;
    if (r.hold) seen.add(r.hold);
    screened++;
    const hold = r.hold != null;
    const falseAlarm = hold && r.good === 0, correct = hold && r.good === 1;
    held += Number(hold);
    passed += Number(falseAlarm);
    dropped += Number(correct);
    const matched = new Map(JSON.parse(r.hits ?? "[]").map(hit => [hit.rule, hit.class]));
    for (const [rule, cls] of matched) {
      if (!rule) continue;
      const rec = byRule.get(rule) ?? { rule, class: cls ?? "", hits: 0, passed: 0, dropped: 0 };
      rec.hits++;
      rec.passed += Number(falseAlarm);
      rec.dropped += Number(correct);
      byRule.set(rule, rec);
    }
  }
  // Clean passes skip screening rows (F-17) but still replicate via guard_print with exact timestamps.
  let printScreened = 0;
  for (const row of store.each(`SELECT zone,count(*) n FROM guard_print
      WHERE at>=? AND at<? GROUP BY zone`, since, until)) {
    if (scope.rowVisible("guard", row.zone, zone)) printScreened += row.n;
  }
  if (printScreened > screened) screened = printScreened;
  if (!store.value("SELECT 1 FROM screening WHERE stage='rules' AND hold IS NULL LIMIT 1")) {
    let dayScreened = 0;
    for (const row of store.each(`SELECT zone,sum(n) n FROM guard_count
        WHERE name='screened' AND day>=? AND day<? GROUP BY zone`, Math.floor(since / DAY), Math.ceil(until / DAY))) {
      if (scope.rowVisible("guard", row.zone === "*" ? "" : row.zone, zone)) dayScreened += row.n;
    }
    if (dayScreened > screened) screened = dayScreened;
  }
  const decided = passed + dropped;
  const falseAlarm = wilson(passed, decided);
  const perThousand = screened > 0 ? (held * 1000) / screened : null;
  const rows = [...byRule.values()].sort((a, b) => b.hits - a.hits).slice(0, MAX_ROWS).map(r => {
    const d = r.passed + r.dropped, ci = wilson(r.passed, d);
    return { ...r, decided: d, falseAlarm: ci.value, low: ci.low, high: ci.high };
  });
  return shapeFigure({
    name: "guard", group: "guard", title: "Guard holds", zh: "拦截", unit: "count", adds: false,
    value: perThousand, n: held, all: screened,
    beside: {
      name: "falseAlarm",
      title: decided === 0 && held > 0 ? `0 of ${held} decided` : "false alarms",
      zh: decided === 0 && held > 0 ? `${held} 件中已裁定 0 件` : "误判率",
      unit: "share",
      value: falseAlarm.value,
      low: falseAlarm.low,
      high: falseAlarm.high,
      good: passed,
      n: decided
    },
    columns: [
      { key: "rule", title: "rule", zh: "规则" },
      { key: "hits", title: "hits", zh: "命中", unit: "count" },
      { key: "decided", title: "decided", zh: "已裁定", unit: "count" },
      { key: "falseAlarm", title: "false alarms", zh: "误判率", unit: "share" }
    ],
    rows
  });
}

export function figureMissed(hub, ctx) {
  const { slots, scope, zone } = ctx;
  const store = hub.store, since = slots[0], until = slots.at(-1);
  // Keep the guard's two sampling populations strictly separate; never pool them or count skipped as clean.
  const pops = new Map();
  for (const r of store.each(`SELECT zone, stage, good FROM screening
    WHERE stage IN ('near','elsewhere') AND good IS NOT NULL AND at>=? AND at<?`, since, until)) {
    if (!scope.rowVisible("missed", r.zone, zone)) continue;
    const rec = pops.get(r.stage) ?? { population: r.stage, missed: 0, reviewed: 0 };
    rec.reviewed++;
    if (!r.good) rec.missed++;
    pops.set(r.stage, rec);
  }
  const rows = [...pops.values()].sort((a, b) => a.population.localeCompare(b.population)).map(r => {
    const ci = wilson(r.missed, r.reviewed);
    return { ...r, share: ci.value, low: ci.low, high: ci.high };
  });
  return shapeFigure({
    name: "missed", group: "guard", title: "Missed by guard", zh: "漏拦", unit: "share", adds: false,
    value: null, // Never pool the two distinct sampling populations into one headline rate.
    n: rows.reduce((s, r) => s + r.reviewed, 0),
    all: rows.reduce((s, r) => s + r.reviewed, 0),
    columns: [
      { key: "population", title: "population", zh: "样本组" },
      { key: "missed", title: "missed", zh: "漏拦", unit: "count" },
      { key: "reviewed", title: "reviewed", zh: "已审", unit: "count" },
      { key: "share", title: "rate", zh: "比例", unit: "share" },
      { key: "high", title: "at most", zh: "至多", unit: "share" }
    ],
    rows
  });
}
