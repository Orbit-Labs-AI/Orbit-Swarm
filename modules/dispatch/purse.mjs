import { calendar, daily, unpricedModel } from "./day.mjs";
import { ended, limits } from "./loan.mjs";
import { moment } from "./who.mjs";
import { dollarsToNano, NANO } from "../stats/money.mjs";

const keys = ["dollars", "tokens", "hours"];
const value = (v, k) => k === "dollars" ? v?.dollars ?? v?.cost : v?.[k];
const scale = (x, k) => k === "dollars" ? dollarsToNano(x) : x;
const unscale = (x, k) => k === "dollars" ? Number(x) / Number(NANO) : x;
const zero = k => k === "dollars" ? 0n : 0;

function amount(v, k) {
  const n = value(v, k) ?? 0;
  if (!Number.isFinite(n) || n < 0 || k === "tokens" && !Number.isSafeInteger(n)) throw Error("invalid " + k);
  return scale(n, k);
}

const unpaid = work => !work.paid && ["run", "check", "land"].includes(work.what);

function remaining(level, k, work) {
  if (value(level.limit, k) == null) return;
  if ((k !== "hours" && unpaid(work)) || value(level.unknown, k)) return zero(k);
  const reserve = level.daily ? (work.what === "lead" || work.priority === 0 ? 0 : 5) :
    level.share || ["verify", "repair", "land", "check"].includes(work.what) ? 0 : 10;
  const total = amount(level.limit, k);
  const kept = k === "dollars" ? total * BigInt(100 - reserve) / 100n : total * (100 - reserve) / 100;
  return kept - amount(level.spent, k) - amount(level.reserved, k);
}

export function fits(levels, extra, work = {}) {
  return levels.every(level => !level.denied && keys.every(k => {
    const left = remaining(level, k, work);
    return left == null || value(extra, k) != null && amount(extra, k) <= left;
  }));
}

export function allot(levels, expected, work = {}) {
  const out = {};
  for (const k of keys) {
    const rooms = levels.map(level => remaining(level, k, work)).filter(n => n != null);
    if (!rooms.length) continue;
    if (value(expected, k) == null) return null;
    const estimate = unscale(amount(expected, k), k);
    const taskCap = k === "dollars" && !work.renew && levels.some(l => l.id && !l.daily);
    const turn = value(work.turn, k) ?? (k === "dollars" ? (taskCap ? estimate : Math.min(.5, estimate)) : 0);
    const equal = Math.min(...rooms.map(n => unscale(n, k))) / Math.max(1, work.peers ?? 1);
    const proposal = Math.min(equal, Math.max(turn, 1.5 * estimate));
    if (proposal < turn || estimate > 0 && proposal <= 0) return null;
    out[k] = k === "tokens" ? Math.floor(proposal) : proposal;
  }
  return fits(levels, out, work) ? out : null;
}

export function scope(hub, row) {
  if (row.request?.remote) return limits(hub, row);
  const task = row.task && hub.modules.task.budget(hub, row.task);
  const repair = row.what === "repair" && row.task && hub.tables.task.get(row.task)?.spec?.trouble
    ? [hub.modules.trouble.repairLimit(hub, row)] : [];
  return [...(task?.limits ?? []), ...repair, ...daily(hub, row), ...limits(hub, row)];
}

const cleanModel = name => name && /^[a-z0-9][a-z0-9_.:/-]*$/i.test(name) ? name : null;

/** Why nothing fits. NEEDS is what each offer would cost: where one fits without the line of the day, that is the line to raise, and it ends by itself at midnight. */
export function budgetWait(hub, claim, levels, needs, offers = []) {
  const dayLevels = levels.filter(l => l.daily || l.slice);
  const zeroDay = dayLevels.find(l => value(l.limit, "dollars") === 0 || value(l.limit, "tokens") === 0);
  if (zeroDay) {
    const { until } = calendar(hub);
    const isTokens = value(zeroDay.limit, "tokens") === 0 && value(zeroDay.limit, "dollars") == null;
    const cmd = zeroDay.personal
      ? (isTokens ? "swarm member budget '5M tokens'" : "swarm member budget '$20'")
      : (isTokens ? "swarm set dayBudget '5M tokens'" : "swarm set dayBudget '$20'");
    return {
      for: "day", until, zero: true, personal: Boolean(zeroDay.personal), lasting: false,
      say: isTokens
        ? `the day's budget is 0 tokens; raise it with ${cmd}`
        : `the day's budget is $0; raise it with ${cmd}`
    };
  }
  if (levels.some(l => l.daily && l.unknown?.dollars)) {
    const model = cleanModel(unpricedModel(hub, claim));
    const name = model ? " " + model : "";
    return { for: "price", model, lasting: false, say: "Earlier usage is unpriced. Set its rate with swarm price set" + name + "." };
  }
  const own = levels.filter(l => !l.daily && !l.slice);
  const hasDailyDollarRoom = dayLevels.some(l => value(l.limit, "dollars") != null && remaining(l, "dollars", claim) > 0n);
  if (hasDailyDollarRoom && (!own.length || needs.some(need => allot(own, need, claim))) && needs.length && needs.every(n => value(n, "dollars") == null)) {
    const model = cleanModel(offers.find(o => o?.model)?.model);
    return {
      for: "price", model, lasting: false,
      say: model
        ? `No price is recorded for ${model}. Set its rate with swarm price set ${model}.`
        : "Earlier usage is unpriced. Set its rate with swarm price set."
    };
  }
  if (own.length < levels.length && needs.some(need => allot(own, need, claim))) {
    const { until } = calendar(hub);
    const boardDays = dayLevels.filter(l => !l.personal);
    const personal = dayLevels.some(l => l.personal) && (!boardDays.length || needs.some(need => allot([...own, ...boardDays], need, claim)));
    return { for: "day", until, ...(personal && { personal: true }), lasting: false, say: "the day's budget is used up until " + moment(until, hub.setting("tz")) };
  }
  return { for: "budget", lasting: false, say: "no priced offer fits the remaining budget" };
}

export function expected(estimate) {
  return { dollars: estimate.unpriced ? undefined : estimate.cost, hours: estimate.hours, tokens: Math.ceil(360_000 * estimate.hours) };
}

export function agentTerms(s, request) {
  const free = request.trial && request.spend === false;
  const expected = request.expected ?? (request.trial
    ? { dollars: free ? 0 : 0.05, tokens: free ? 0 : 10000, hours: 0.05 }
    : { dollars: Math.min(0.5, s.ceiling?.cost ?? 0.5), tokens: 100000, hours: Math.min(0.5, s.ceiling?.hours ?? 0.5) });
  const turn = request.turn ?? (request.expected ? undefined : { dollars: Math.min(request.trial ? 0.01 : 0.05, expected.dollars) });
  return { what: request.slot ?? (s.role === "lead" ? "lead" : "agent"), person: s.person ?? "user",
    priority: request.trial ? 0 : undefined, expected, turn };
}

export function agentBudget(hub, s, request) {
  const terms = agentTerms(s, request), levels = scope(hub, { ...terms, task: s.task, zone: s.zone });
  if (levels.length && !allot(levels, terms.expected, terms)) return budgetWait(hub, terms, levels, [terms.expected]).say;
}

export function transientBudgetWait(hub, row) {
  const levels = scope(hub, row);
  if (!levels.length) return false;
  const work = row.request, free = unpaid(work);
  const need = free ? { dollars: 0, tokens: 0, hours: work.limit / 3_600_000 } : work.expected;
  if (levels.some(l => l.denied || keys.some(k => value(l.limit, k) != null && value(l.unknown, k)))) return false;
  const hasReserved = levels.some(l => keys.some(k => value(l.limit, k) != null && amount(l.reserved, k) > zero(k)));
  if (!hasReserved) return false;
  const withoutReserved = levels.map(l => ({ ...l, reserved: {} }));
  return Boolean(allot(withoutReserved, need, work));
}

export function book(hub, row) {
  const levels = scope(hub, row);
  if (!levels.length) return {};
  const work = row.request, free = unpaid(work);
  const delta = allot(levels, free ? { dollars: 0, tokens: 0, hours: work.limit / 3_600_000 } : work.expected, work);
  if (!delta) return null;
  const next = { ...row.allot };
  for (const [k, n] of Object.entries(delta)) next[k] = unscale(amount(next, k) + amount(delta, k), k);
  if (!row.request.remote && row.task && !hub.modules.task.budget(hub, row.task, { lease: row.id, allot: next, free }).ok)
    return null;
  return next;
}

export function settle(hub, row, used) {
  if (!used) return row.used;
  const total = { ...row.used }, delta = {};
  const at = hub.now(), { since, until } = calendar(hub), previousDay = total.day?.at ?? row.asked;
  if (previousDay < since || previousDay >= until) total.day = { at, dollars: total.dollars, tokens: total.tokens };
  for (const k of keys) {
    if (value(used, k) == null) continue;
    const n = amount(used, k), previous = amount(row.used, k);
    if (n <= previous) continue;
    delta[k] = unscale(n - previous, k);
    total[k] = unscale(n, k);
  }
  // Tokens can arrive before the charge. Hold the allotment, do not invent a zero-price receipt.
  if (delta.tokens && row.allot?.dollars != null && value(used, "dollars") == null) {
    total.pendingTokens = (total.pendingTokens ?? 0) + delta.tokens;
    hub.tables.lease.set(row.id, { used: total });
    return total;
  }
  if (total.pendingTokens && value(used, "dollars") != null) {
    delta.tokens = (delta.tokens ?? 0) + total.pendingTokens;
    delta.dollars ??= 0;
    delete total.pendingTokens;
  }
  if (delta.dollars != null || delta.tokens != null) {
    const name = row.session || "lease:" + row.id;
    const item = { id: "lease:" + row.id + ":" + JSON.stringify(total), at, task: row.task,
      person: row.person, zone: row.zone, cost: delta.dollars, input: delta.tokens ?? 0, output: 0, read: 0, write: 0 };
    hub.modules.usage.book(hub, name, [item]);
  }
  hub.tables.lease.set(row.id, { used: total });
  return total;
}

export function stillAssigned(hub, row) {
  if (row.request?.remote) return true;
  const slot = row.what === "repair" ? "work" : row.what;
  const taskSlot = row.task && row.run == null && ["work", "verify", "plan", "land"].includes(slot);
  const current = taskSlot ? hub.tables.task.get(row.task)?.given?.[slot] :
    row.run != null ? hub.tables.run.get(row.run)?.epoch : null;
  if (current == null) return !taskSlot;
  return current.length === 2 && current.every((n, i) => n === row.epoch[i]);
}

function reauthorize(hub, row) {
  if (!row.used.day) return true;
  const levels = [...daily(hub, row), ...limits(hub, row)];
  return !levels.some(l => l.unknown?.dollars || l.unknown?.tokens) && fits(levels, { dollars: 0, tokens: 0 }, row.request);
}

export function renew(hub, { id, epoch, seq, used }, sender) {
  return hub.tx(() => {
    const row = hub.tables.lease.get(id);
    if (!row || sender && sender !== row.node || !Number.isSafeInteger(seq) || seq < 1 ||
        !Array.isArray(epoch) || epoch.length !== 2 || epoch.some((n,i) => n !== row.epoch[i]))
      return { stop: "stale renewal" };
    const last = hub.store.get("SELECT seq,answer FROM lease_renew WHERE id=?", id);
    if (last?.seq > seq || row.ended != null || row.state !== "held") return { stop: "inactive lease" };
    const inactive = !stillAssigned(hub, row) ||
      hub.modules.human?.halted?.(hub, row)?.length ||
      ended(hub, row);
    if (last?.seq === seq) return inactive ? { stop: "inactive lease" } : JSON.parse(last.answer);
    row.used = settle(hub, row, used ?? {});
    const due = keys.some(k => row.allot?.[k] != null && (row.used?.[k] ?? 0) >= .75 * row.allot[k]);
    const grant = inactive || !reauthorize(hub, row) ? null : due ? book(hub, { ...row, request: { ...row.request, renew: true } }) : row.allot;
    const answer = grant ? { allot: grant } : { stop: inactive ? "inactive lease" : "budget exhausted" };
    if (grant) hub.tables.lease.set(id, { allot: grant });
    hub.store.run("INSERT OR REPLACE INTO lease_renew(id,seq,answer) VALUES(?,?,?)", id, seq, JSON.stringify(answer));
    return answer;
  });
}
