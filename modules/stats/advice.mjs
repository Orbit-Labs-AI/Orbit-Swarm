import { below } from "../zone/tree.mjs";
import { loadCourses } from "./fig-work.mjs";
import { addNano, chargeBetween, formatNano } from "./money.mjs";
import { standardizedRate, forgottenCounts } from "./quality.mjs";
import { resolveScope } from "./rights.mjs";
import { HOUR } from "./time.mjs";

export function statsSkill(hub, { type = null, class: cls = null, zone = null } = {}) {
  const scope = resolveScope(hub, { owner: true });
  const courses = loadCourses(hub.store, {
    since: 0, until: hub.now() + 1, scope, zone,
    filters: { type, class: cls }, figName: "models"
  }).filter(c => c.how === "done");

  const byModel = new Map();
  for (const c of courses) {
    const m = c.model || "unknown";
    if (!byModel.has(m)) byModel.set(m, []);
    byModel.get(m).push(c);
  }
  const out = [];
  for (const [model, list] of byModel) {
    list.sort((a, b) => a.ended - b.ended);
    const judgedList = list.filter(c => c.judged > 0).slice(-200);
    const outcomes = judgedList.map(c => c.rounds === 0);
    const fg = forgottenCounts(outcomes, 30);
    let accepted = 0, workMs = 0, nano = 0n, unpriced = 0;
    for (const c of list) {
      accepted++;
      workMs += (c.parts?.work ?? 0) + (c.parts?.repair ?? 0);
      unpriced += c.unpriced ?? 0;
      if (c.nano != null) nano = addNano(nano, c.nano);
    }
    out.push({
      model, judged: judgedList.length, passed: outcomes.filter(Boolean).length,
      good: fg.good, bad: fg.bad, last: fg.last,
      accepted, hours: workMs / HOUR,
      cost: unpriced === 0 ? formatNano(nano) : null,
      unpriced
    });
  }
  return out.sort((a, b) => b.judged - a.judged || a.model.localeCompare(b.model));
}

export function statsSpent(hub, { zone, person, task, since = 0 } = {}) {
  const { store } = hub, grouped = !task && !since;
  const where = [], args = [];
  if (zone) {
    const filter = below("zone", zone);
    where.push(filter.sql);
    args.push(...filter.values);
  }
  if (person) { where.push("person=?"); args.push(person); }
  if (task) { where.push("task=?"); args.push(task); }
  const match = where.length ? where.join(" AND ") : "1";
  const source = grouped ? "usage_scope" : "usage";
  const total = store.get(`SELECT sum(${grouped ? "tokens" : "input+read+write+output"}) tokens,
    CAST(sum(nano) AS TEXT) nano, sum(unpriced) unpriced FROM ${source}
    WHERE ${match}${grouped ? "" : " AND hour>=?"}`, ...args, ...(grouped ? [] : [since]));
  let nano = BigInt(total.nano ?? 0), tokens = total.tokens ?? 0, unpriced = total.unpriced ?? 0;
  if (since % HOUR) {
    for (const row of store.each(`SELECT hour,samples FROM usage WHERE ${match} AND hour>=? AND hour<?`,
      ...args, Math.floor(since / HOUR) * HOUR, since)) {
      const delta = chargeBetween(row, since, Infinity);
      nano = addNano(nano, delta.nano);
      tokens += delta.tokens;
      unpriced += delta.unpriced;
    }
  }
  return { cost: formatNano(nano), nano, tokens, unpriced };
}

export function detectModelRegression(hub, { now = hub.now(), openTrouble = true, splitAt } = {}) {
  if (!hub?.store || hub.closing || hub.store.readOnly || hub.rest) return [];
  const scope = resolveScope(hub, { owner: true });
  const courses = loadCourses(hub.store, { since: 0, until: now + 1, scope, figName: "models" })
    .filter(c => c.how === "done" && c.judged > 0 && c.model);
  const byModel = new Map();
  for (const c of courses) {
    if (!byModel.has(c.model)) byModel.set(c.model, []);
    byModel.get(c.model).push(c);
  }
  const alerts = [];
  for (const [model, list] of byModel) {
    list.sort((a, b) => a.ended - b.ended);
    const pivot = splitAt ?? (list.length >= 10 ? list[Math.floor(list.length / 2)].ended : null);
    if (pivot == null) continue;
    const beforeRows = list.filter(c => c.ended < pivot);
    const afterRows = list.filter(c => c.ended >= pivot);
    if (beforeRows.length < 5 || afterRows.length < 5) continue;
    const bucket = rows => {
      const map = {};
      for (const c of rows) {
        const key = (c.type ?? "work") + ":" + (c.class ?? "plain");
        const cell = map[key] ??= { good: 0, n: 0 };
        cell.n++;
        if (c.rounds === 0) cell.good++;
      }
      return map;
    };
    const mix = {};
    for (const c of list) {
      const key = (c.type ?? "work") + ":" + (c.class ?? "plain");
      mix[key] = (mix[key] ?? 0) + 1;
    }
    const beforeCI = standardizedRate(bucket(beforeRows), mix, { minTypeN: 5, minCoverage: 0.5 });
    const afterCI = standardizedRate(bucket(afterRows), mix, { minTypeN: 5, minCoverage: 0.5 });
    const drop = beforeCI.value != null && afterCI.value != null ? beforeCI.value - afterCI.value : 0;
    const disjoint = beforeCI.low != null && afterCI.high != null && beforeCI.low > afterCI.high;
    if (disjoint && drop >= 0.15) {
      const entry = { model, before: beforeCI, after: afterCI, drop: Number(drop.toFixed(3)) };
      alerts.push(entry);
      if (openTrouble && hub.modules.trouble?.take) {
        const machine = hub.ledger?.id ?? "here";
        const thing = `provider/${model}@${machine}`;
        hub.modules.trouble.take(hub, {
          kind: "trouble.reported", level: 2, class: "provider", code: "model.worse", thing,
          by: "hub", text: `Model ${model} first-pass rate dropped by ${Math.round(drop * 100)} percentage points with non-overlapping intervals.`,
          data: { model, drop: entry.drop, beforeRate: beforeCI.value, afterRate: afterCI.value, code: "model.worse" }
        });
      }
    }
  }
  return alerts;
}
