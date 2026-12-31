import { below } from "../zone/tree.mjs";
import { loadCourses } from "./fig-work.mjs";
import { addNano, chargeBetween, formatNano } from "./money.mjs";
import { forgottenCounts } from "./quality.mjs";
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
