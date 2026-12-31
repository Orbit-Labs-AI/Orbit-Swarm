/** Local non-replicated admission-control gate (section 4.5, S107). Keyed by target only; never holds zone/person/trouble IDs. */
import { initPurse, debitPurse, GATE_LATE_PAUSE, nextGatePause, pause, rewardPurse } from "./retry.mjs";

export const PROBE_TIMEOUT_MS = 120_000;
export const BURST_WINDOW_MS = 60_000;
export const BURST_FAILURES = 3;
export const BURST_SESSIONS = 2;

export const GATE_SQL = `
CREATE TABLE IF NOT EXISTS gate (
  target TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'open',
  places INTEGER NOT NULL DEFAULT 0,
  good INTEGER NOT NULL DEFAULT 0,
  fail_streak INTEGER NOT NULL DEFAULT 0,
  ceiling INTEGER,
  clean_rounds INTEGER NOT NULL DEFAULT 0,
  wait INTEGER NOT NULL DEFAULT 0,
  due INTEGER,
  credit INTEGER NOT NULL DEFAULT 10,
  credit_rem INTEGER NOT NULL DEFAULT 0,
  generation INTEGER NOT NULL DEFAULT 0,
  probe TEXT,
  opened_at INTEGER,
  probe_at INTEGER,
  last_seq INTEGER
);
`;

export function freshGate(target) {
  return { target, mode: "open", places: 0, good: 0, fail_streak: 0, ceiling: null, clean_rounds: 0,
    wait: 0, due: null, ...initPurse(), generation: 0, probe: null, opened_at: null, probe_at: null, last_seq: null };
}

export function gateView(row) {
  if (!row || row.mode === "open") return null;
  return { mode: row.mode, places: row.places, until: row.due ?? null };
}

export function effectivePlaces(row, dispatchWidth) {
  const width = Math.max(0, Math.floor(Number(dispatchWidth) || 0));
  if (!row || row.mode === "open") return width;
  if (row.mode === "trying") return row.probe ? 0 : Math.min(1, width);
  return row.mode === "opening" ? Math.min(row.places, width) : 0;
}

export function classifyBurst(events, now, { windowMs = BURST_WINDOW_MS } = {}) {
  const recent = events.filter(e => now - e.at <= windowMs);
  if (recent.length < BURST_FAILURES) return { closeGate: false, pauseSession: null };
  const sessions = new Set(recent.map(e => e.session).filter(Boolean));
  const closeGate = sessions.size >= BURST_SESSIONS;
  return { closeGate, pauseSession: closeGate ? null : sessions.values().next().value ?? null };
}

function stale(row, { generation, probeId }) {
  if (generation != null && row.generation !== generation) return "stale-generation";
  if (row.mode === "trying" && probeId && row.probe && row.probe !== probeId) return "stale-probe";
}

function transition(row, change) {
  return { ...row, good: 0, clean_rounds: 0, due: null, probe: null, probe_at: null,
    generation: row.generation + 1, ...change };
}

export function gateFail(current, opts = {}) {
  const { now = Date.now(), status, code, until = null, refused, burstEvents, rand = Math.random, eventSeq } = opts;
  const row = current ?? freshGate(opts.target);
  if (eventSeq != null && row.last_seq === eventSeq) {
    return { row, effect: { ignored: true, reason: "duplicate-event", halveWidth: false } };
  }
  const reason = opts.historical ? "historical" : stale(row, opts);
  if (reason) return { row, effect: { ignored: true, reason, halveWidth: false } };
  const nextSeq = eventSeq ?? row.last_seq ?? null;
  const stop = status === 401 || status === 402 || ["signed.out", "credit.empty"].includes(code);
  if (stop || row.mode === "shut" && row.wait < 0) {
    const alreadyStopped = row.mode === "shut" && row.wait < 0;
    const stopped = stop && !alreadyStopped
      ? transition(row, { mode: "shut", places: 0, wait: -1, opened_at: row.opened_at ?? now, last_seq: nextSeq })
      : row;
    return { row: stopped, effect: { stopAccount: true, signal: "account-stopped", halveWidth: false } };
  }

  const clock = { now, until, rand };
  if (row.mode === "shut") {
    const due = until == null ? row.due : Math.max(row.due ?? 0,
      now + Math.round(1000 * pause(0, { ...clock, schedule: [0] })));
    return { row: { ...row, due, last_seq: nextSeq }, effect: { signal: "down", halveWidth: false, due } };
  }
  const immediate = refused || until != null;
  if (row.mode === "open" && !immediate && burstEvents) {
    const { closeGate, pauseSession } = classifyBurst(burstEvents, now);
    if (!closeGate) return { row, effect: { signal: pauseSession ? "session-pause" : "noted",
      sessionOnly: pauseSession, halveWidth: false } };
  }
  const opening = row.mode === "opening", streak = row.mode === "open" ? 0 : row.fail_streak + 1;
  if (opening && streak < 3 && !immediate) {
    const ceiling = Math.max(1, Math.floor(row.places / 2));
    return { row: transition(row, { places: ceiling, ceiling, fail_streak: streak, last_seq: nextSeq }),
      effect: { signal: "overload", halveWidth: true, ceiling } };
  }
  const wait = opening
    ? pause(0, { ...clock, schedule: [Math.min(GATE_LATE_PAUSE, Math.max(15, (row.wait || 15) * 2))], most: GATE_LATE_PAUSE })
    : nextGatePause(streak, Math.max(0, now - (row.opened_at ?? now)), clock);
  const due = now + Math.round(wait * 1000);
  const signal = opening ? "shut-from-opening" : row.mode === "trying" ? "down" : "shut";
  return { row: transition(row, { mode: "shut", places: 0, fail_streak: streak, wait: Math.round(wait),
    due, opened_at: row.opened_at ?? now, last_seq: nextSeq }), effect: { signal, halveWidth: opening, due } };
}

export function gateDue(row, { now = Date.now(), hasEligibleWaiter = true } = {}) {
  if (row.mode !== "shut" || row.wait < 0 || now < row.due) return { row, transitioned: false };
  if (!hasEligibleWaiter) return { row: { ...row, due: null }, transitioned: false, disarmed: true };
  return { row: transition(row, { mode: "trying", places: 1 }), transitioned: true, disarmed: false };
}

export function gateWake(row) {
  if (!row || row.due != null) return { row, woke: false };
  const result = gateDue(row);
  return { row: result.row, woke: result.transitioned };
}

export function gateClaimProbe(row, { probeId, now = Date.now() } = {}) {
  if (row?.mode !== "trying" || row.probe != null || !probeId) return { row, claimed: false };
  const claimed = transition(row, { ...debitPurse(row, { isGateProbe: true }), places: 0,
    probe: String(probeId), probe_at: now, due: now + PROBE_TIMEOUT_MS });
  return { row: claimed, claimed: true, generation: claimed.generation };
}

export function gateProbeTimeout(row, { now = Date.now(), timeoutMs = PROBE_TIMEOUT_MS, rand = Math.random } = {}) {
  if (row?.mode !== "trying" || !row.probe || row.probe_at == null || now - row.probe_at < timeoutMs)
    return { row, timedOut: false };
  return { ...gateFail(row, { now, generation: row.generation, probeId: row.probe, rand }),
    timedOut: true, probe: row.probe, reconcileEffect: true };
}

export function gateSucceed(current, opts = {}) {
  if (current && stale(current, opts)) return { row: current, cleared: false, ignored: true };
  if (current && opts.eventSeq != null && current.last_seq === opts.eventSeq) {
    return { row: current, cleared: false, ignored: true };
  }
  if (!current) return { row: current, cleared: false, ignored: false };
  const nextSeq = opts.eventSeq ?? current.last_seq ?? null;
  const row = { ...current, ...rewardPurse(current), last_seq: nextSeq };
  const keep = next => ({ row: next, cleared: false, ignored: false });
  const clear = () => ({
    row: { ...freshGate(row.target), credit: row.credit, credit_rem: row.credit_rem, generation: row.generation + 1, last_seq: nextSeq },
    cleared: true, ignored: false
  });
  const width = Math.max(1, Math.floor(Number(opts.dispatchWidth ?? 40) || 1));
  if (row.mode === "open") return keep(row);
  if (row.mode === "trying") return width <= 1 ? clear()
    : keep(transition(row, { mode: "opening", places: 2, fail_streak: 0, ceiling: null }));
  if (row.mode !== "opening") return clear();

  row.fail_streak = 0;
  if (++row.good < row.places) return keep(row);
  row.good = 0;
  if (row.ceiling != null && row.places >= row.ceiling) {
    if (++row.clean_rounds >= 2) return clear();
  } else row.places = Math.min(row.ceiling ?? Infinity, row.places * 2);
  return row.places >= width ? clear() : keep(row);
}

export function dueGate(hub, row) {
  const now = hub.now();
  if (row.mode === "trying") {
    const timeout = gateProbeTimeout(row, { now });
    if (!timeout.timedOut) throw Error("the probe deadline is inconsistent");
    hub.tables.gate.put(timeout.row);
    return;
  }
  const waiting = hub.tables.trouble.first("WHERE solved IS NULL AND era IS NULL AND thing=?", row.target)
    || hub.modules.dispatch.hasWaiters(hub, row.target);
  const result = gateDue(row, { now, hasEligibleWaiter: waiting });
  hub.tables.gate.put(result.row);
  if (result.transitioned) hub.after(() => hub.modules.dispatch.wake(hub, row.target));
}
