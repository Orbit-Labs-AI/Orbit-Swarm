/** Retry pause calculation, credit purse, daily trace attempt budget, watch windows and pure decision order. */
import { codeInfo, isHumanOnly, isNeverRetried, isNeverSilenced } from "./codes.mjs";

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

export const WATCH_LEAST = 5 * MINUTE;
export const WATCH_MOST = 7 * DAY;
export const WATCH_IDLE_MAX = DAY;
export const RECURRENCE_WINDOW = 30 * DAY;
export const RECURRENCE_REPAIR_AT = 3;

export const CREDIT_INIT = 10;
export const CREDIT_CAP = 10;
export const CREDIT_RESTORE_EVERY = 10;
export const TRACE_DAILY_LIMIT = 30;

export const GATE_PAUSES = Object.freeze([15, 30, 60, 120, 300]);
export const GATE_LATE_PAUSE = 900;
export const UNCERTAIN_EFFECT_CLASSES = Object.freeze(["provider", "network", "allowance", "repository", "hub", "service"]);

export function isUncertainEffect(fault, thing = fault?.thing) {
  const sent = fault?.data?.sent;
  if (sent !== "yes" && sent !== "maybe") return false;
  if (fault?.data?.reconcileNeeded === false) return false;
  const target = String(thing ?? fault?.data?.thing ?? "");
  return UNCERTAIN_EFFECT_CLASSES.includes(fault?.class) || target.startsWith("service/");
}

function clampUnit(u) {
  return typeof u === "number" && Number.isFinite(u) ? Math.min(1, Math.max(0, u)) : 0.5;
}

/**
 * Seconds until try n (0-indexed).
 * No schedule: b_n = min(most, first * 2^n), p_n = b_n * (1 + u) / 2.
 * Explicit schedule: up to +20% jitter on positive waits (respecting most); 0 stays 0.
 * Provider until: lower bound + up to 10% of remaining span.
 */
export function pause(n, { first = 15, most = 900, schedule, until, now = Date.now(), rand = Math.random } = {}) {
  const attempt = Math.max(0, Math.floor(Number(n) || 0));
  const u = clampUnit(typeof rand === "function" ? rand() : rand);
  let seconds;

  if (Array.isArray(schedule) && schedule.length > 0) {
    const base = schedule[Math.min(attempt, schedule.length - 1)];
    if (base <= 0) {
      seconds = 0;
    } else {
      const cap = most != null ? Math.max(base, most) : Infinity;
      seconds = Math.min(cap, base * (1 + 0.2 * u));
    }
  } else {
    const cap = Math.max(0, Number(most));
    const init = Math.max(0, Number(first));
    const bound = Math.min(cap, init * 2 ** Math.min(attempt, 30));
    seconds = bound * (1 + u) / 2;
  }

  if (until != null && Number.isFinite(until)) {
    const remaining = Math.max(0, (until - now) / 1000);
    const uFloor = clampUnit(typeof rand === "function" ? rand() : rand);
    const providerFloor = remaining * (1 + 0.1 * uFloor);
    if (providerFloor > seconds) seconds = providerFloor;
  }

  return seconds;
}

export function nextGatePause(failStreak, outageMs = 0, { until, now = Date.now(), rand = Math.random } = {}) {
  const most = outageMs >= HOUR ? GATE_LATE_PAUSE : GATE_PAUSES[GATE_PAUSES.length - 1];
  return pause(failStreak, { first: GATE_PAUSES[0], most, until, now, rand });
}

export function initPurse() {
  return { credit: CREDIT_INIT, credit_rem: 0 };
}

export function canRetryPurse(purse, { isGateProbe = false } = {}) {
  const credit = purse?.credit ?? CREDIT_INIT;
  return credit > 0 || Boolean(isGateProbe);
}

export function debitPurse(purse, { isGateProbe = false } = {}) {
  const credit = Math.max(0, Math.floor(purse?.credit ?? CREDIT_INIT));
  const credit_rem = Math.max(0, Math.floor(purse?.credit_rem ?? 0));
  if (credit > 0) return { credit: credit - 1, credit_rem };
  if (isGateProbe) return { credit: 0, credit_rem };
  return null;
}

export function rewardPurse(purse, successes = 1) {
  let credit = Math.max(0, Math.min(CREDIT_CAP, Math.floor(purse?.credit ?? CREDIT_INIT)));
  let credit_rem = Math.max(0, Math.floor(purse?.credit_rem ?? 0));
  const count = Math.max(0, Math.floor(successes));
  if (credit >= CREDIT_CAP) return { credit: CREDIT_CAP, credit_rem: 0 };
  credit_rem += count;
  while (credit_rem >= CREDIT_RESTORE_EVERY && credit < CREDIT_CAP) {
    credit_rem -= CREDIT_RESTORE_EVERY;
    credit++;
  }
  if (credit >= CREDIT_CAP) credit_rem = 0;
  return { credit, credit_rem };
}

export function utcDay(atMs) {
  return new Date(atMs).toISOString().slice(0, 10);
}

export function admitTraceAttempt(usedToday, { isGateProbe = false, limit = TRACE_DAILY_LIMIT } = {}) {
  const used = Math.max(0, Math.floor(Number(usedToday) || 0));
  if (isGateProbe) return { allowed: true, used, route: null };
  if (used < limit) return { allowed: true, used: used + 1, route: null };
  return { allowed: false, used, route: "coordinator" };
}

/**
 * Watch duration: t = min(7d, max(5m, 3g)), using nonnegative observed intervals
 * within the current episode only. Without valid intervals, require 5m + step proof.
 */
export function watchWindow(intervals, { least = WATCH_LEAST, most = WATCH_MOST } = {}) {
  const valid = Array.isArray(intervals)
    ? intervals.filter(v => typeof v === "number" && Number.isFinite(v) && v >= 0)
    : [];
  if (!valid.length) {
    return { ms: least, needsStepProof: true, maxIdleMs: WATCH_IDLE_MAX, meanGap: null };
  }
  const sum = valid.reduce((a, b) => a + b, 0);
  const g = sum / valid.length;
  const ms = Math.round(Math.min(most, Math.max(least, 3 * g)));
  return { ms, needsStepProof: false, maxIdleMs: WATCH_IDLE_MAX, meanGap: g };
}

export function checkRecurrence(solvedAt, now, back = 0, { windowMs = RECURRENCE_WINDOW, repairAt = RECURRENCE_REPAIR_AT } = {}) {
  if (solvedAt == null || now - solvedAt > windowMs) {
    return { reuse: false, back: 0, immediateRepair: false };
  }
  const nextBack = Math.max(0, Math.floor(back)) + 1;
  return { reuse: true, back: nextBack, immediateRepair: nextBack >= repairAt };
}

export function checkFalseAlarms(outcomes) {
  const recent = Array.isArray(outcomes) ? outcomes.slice(-10) : [];
  const falseCount = recent.filter(how => how === "false").length;
  return { noisy: falseCount > 3, falseCount, total: recent.length };
}

export function shouldReopenLeft(row, nextCount, nextLevel = 2) {
  if (row?.state !== "left") return false;
  const base = Math.max(1, Number(row.leftAtCount ?? row.count ?? 1));
  const prevLevel = Number(row.severity ?? 2);
  return nextCount >= base * 2 || nextLevel > prevLevel;
}

/**
 * Pure fault decision order (section 4.1):
 * 1. Safety, uncertain external effect or human-only (cancels incompatible retries even with an existing handler)
 * 2. Eligible announced silence (never silences access/secret/data/halt/permission)
 * 3. Existing handler
 * 4. Explanatory root (behind)
 * 5. Sole retry owner (within policy, purse, trace budget and recurrence limit)
 * 6. Escalate (repair / coordinator / person / none)
 */
export function decide(fault, ctx = {}) {
  const {
    row = null,
    silenced = false,
    rootId = null,
    policy = null,
    purse = null,
    traceUsed = 0,
    zoneHeld = false,
    halted = false,
    stepCrashes = 0,
    now = Date.now(),
    rand = Math.random
  } = ctx;

  const info = codeInfo(fault.class, fault.code);
  const humanOnly = isHumanOnly(fault);

  // 1. Safety, uncertain external effects and human-only actions first.
  if (humanOnly) {
    return { action: "human", state: "human", cancelRetry: true, reason: "human-only" };
  }
  if (isUncertainEffect(fault, row?.thing ?? fault?.thing)) {
    return { action: "unsure", state: "helped", cancelRetry: true, reason: "uncertain-effect" };
  }
  if (fault.level === 3 && row?.state === "retrying" && isNeverRetried(fault, { zoneHeld, halted, stepCrashes })) {
    const then = policy?.then ?? info?.then ?? "coordinator";
    return { action: then, state: then === "person" ? "human" : "helped", cancelRetry: true, reason: "newly-severe" };
  }

  // 2. Eligible announced silence.
  if (silenced && !isNeverSilenced(fault)) {
    return { action: "quiet", state: "quiet", cancelRetry: false, reason: "silenced" };
  }

  // 3. Existing handler.
  if (row && (row.state === "helped" || row.state === "human" || row.state === "retrying" || row.state === "left")) {
    return { action: "keep", state: row.state, cancelRetry: false, reason: "existing-handler" };
  }

  // 4. Explanatory root.
  if (rootId != null && !row?.apart) {
    return { action: "behind", state: "behind", behind: rootId, cancelRetry: false, reason: "root-cause" };
  }

  // 5. Safe attempt by sole retry owner.
  const back = row?.back ?? 0;
  const tries = row?.tries ?? 0;
  const never = isNeverRetried(fault, { zoneHeld, halted, stepCrashes });
  if (back >= RECURRENCE_REPAIR_AT) {
    return { action: "repair", state: "helped", cancelRetry: false, reason: "recurring-three-times" };
  }

  if (policy && !never && tries < (policy.after?.length ?? 0)) {
    const isGateProbe = Boolean(policy.isGateProbe);
    const trace = admitTraceAttempt(traceUsed, { isGateProbe });
    if (!trace.allowed) {
      return { action: "coordinator", state: "helped", cancelRetry: false, reason: "trace-budget-exhausted" };
    }
    if (purse && !canRetryPurse(purse, { isGateProbe })) {
      return { action: "coordinator", state: "helped", cancelRetry: false, reason: "purse-exhausted" };
    }
    const delaySec = pause(tries, {
      schedule: policy.after,
      most: policy.most ?? 900,
      until: fault.data?.until,
      now,
      rand
    });
    return {
      action: "retry",
      state: "retrying",
      delayMs: Math.round(delaySec * 1000),
      due: now + Math.round(delaySec * 1000),
      cancelRetry: false,
      reason: "policy-retry"
    };
  }

  // 6. Escalate.
  const then = policy?.then ?? info?.then ?? "coordinator";
  if (then === "person") return { action: "human", state: "human", cancelRetry: false, reason: "escalate-person" };
  if (then === "repair") return { action: "repair", state: "helped", cancelRetry: false, reason: "escalate-repair" };
  if (then === "none") return { action: "open", state: "open", cancelRetry: false, reason: "no-escalation" };
  return { action: "coordinator", state: "helped", cancelRetry: false, reason: "escalate-coordinator" };
}
