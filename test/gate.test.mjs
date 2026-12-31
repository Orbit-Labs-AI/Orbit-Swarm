import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Store, Table } from "../core/store.mjs";
import {
  freshGate, gateView, effectivePlaces, gateFail, gateDue, gateWake,
  gateClaimProbe, gateProbeTimeout, gateSucceed, GATE_SQL, PROBE_TIMEOUT_MS
} from "../modules/trouble/gate.mjs";

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test("S107 gate closes on 3 failures from 2+ sessions in 60s, pauses lone session only, and exposes no private metadata", () => {
  const now = 100_000;
  const target = "provider/anthropic@studio";
  // 3 failures from ONE session -> pause session only, gate stays open
  const loneBurst = [
    { at: now - 20_000, session: "ben" },
    { at: now - 10_000, session: "ben" },
    { at: now, session: "ben" }
  ];
  const r1 = gateFail(freshGate(target), { now, code: "overloaded", burstEvents: loneBurst, rand: () => 0 });
  assert.equal(r1.row.mode, "open");
  assert.equal(r1.effect.sessionOnly, "ben");
  assert.equal(gateView(r1.row), null);

  // 3 failures from TWO sessions -> closes common gate
  const multiBurst = [
    { at: now - 20_000, session: "ben" },
    { at: now - 10_000, session: "ada" },
    { at: now, session: "ben" }
  ];
  const r2 = gateFail(freshGate(target), { now, code: "overloaded", burstEvents: multiBurst, rand: () => 0 });
  assert.equal(r2.row.mode, "shut");
  assert.equal(r2.row.places, 0);
  const proj = gateView(r2.row);
  assert.deepEqual(Object.keys(proj).sort(), ["mode", "places", "until"]);
  assert.equal(effectivePlaces(r2.row, 40), 0);
});

test("S107 Retry-After floor, failed probe never halves dispatch width, single probe allowed at 0 credit, stale completions ignored", () => {
  const target = "provider/anthropic@studio";
  const now = 1_000_000;
  const retryAfter = now + 90_000;
  let { row } = gateFail(freshGate(target), { now, code: "overloaded", until: retryAfter, rand: () => 0 });
  assert.equal(row.mode, "shut");
  assert.ok(row.due >= retryAfter, "never before Retry-After");

  // Historical offline symptom cannot shut an open gate
  const hist = gateFail(freshGate(target), { now, code: "overloaded", refused: true, historical: true });
  assert.equal(hist.row.mode, "open");
  assert.equal(hist.effect.ignored, true);

  // At due with no waiter -> disarms deadline; wakes when eligible work arrives
  const disarmed = gateDue(row, { now: row.due, hasEligibleWaiter: false });
  assert.equal(disarmed.disarmed, true);
  assert.equal(disarmed.row.due, null);
  const woke = gateWake(disarmed.row, { now: row.due + 5000 });
  assert.equal(woke.woke, true);
  assert.equal(woke.row.mode, "trying");

  // Exhaust credit to 0: one eligible probe MUST still be claimable
  let zeroCredit = { ...woke.row, credit: 0, credit_rem: 0 };
  const claim1 = gateClaimProbe(zeroCredit, { probeId: "job-1", now: row.due + 5000 });
  assert.equal(claim1.claimed, true);
  assert.equal(claim1.row.credit, 0);
  // Concurrent click/claim cannot duplicate the probe
  const claim2 = gateClaimProbe(claim1.row, { probeId: "job-2", now: row.due + 5001 });
  assert.equal(claim2.claimed, false);
  assert.equal(effectivePlaces(claim1.row, 40), 0);

  // Stale generation completion is ignored
  const staleOk = gateSucceed(claim1.row, { now: row.due + 6000, generation: claim1.generation - 1, probeId: "job-1" });
  assert.equal(staleOk.ignored, true);
  assert.equal(staleOk.row.mode, "trying");

  // Probe failure signals down and NEVER halves dispatch.width
  const failedProbe = gateFail(claim1.row, { now: row.due + 10_000, generation: claim1.generation, probeId: "job-1", rand: () => 0 });
  assert.equal(failedProbe.row.mode, "shut");
  assert.equal(failedProbe.effect.halveWidth, false);
  assert.equal(failedProbe.effect.signal, "down");

  // Probe timeout at 120 s triggers reconcileEffect and does not halve width
  const trying2 = gateDue(failedProbe.row, { now: failedProbe.row.due, hasEligibleWaiter: true }).row;
  const claimed2 = gateClaimProbe(trying2, { probeId: "job-3", now: failedProbe.row.due }).row;
  const timed = gateProbeTimeout(claimed2, { now: failedProbe.row.due + PROBE_TIMEOUT_MS, rand: () => 0 });
  assert.equal(timed.timedOut, true);
  assert.equal(timed.reconcileEffect, true);
  assert.equal(timed.effect.halveWidth, false);
});

test("S107 opening overload sets ceiling and settles after two clean rounds without oscillating; width 1 clears on probe", () => {
  const target = "provider/anthropic@studio";
  // Width 1: a single successful probe suffices
  let g1 = gateFail(freshGate(target), { now: 0, refused: true, rand: () => 0 }).row;
  g1 = gateDue(g1, { now: g1.due, hasEligibleWaiter: true }).row;
  g1 = gateClaimProbe(g1, { probeId: "p1", now: 15_000 }).row;
  const ok1 = gateSucceed(g1, { now: 20_000, generation: g1.generation, probeId: "p1", dispatchWidth: 1 });
  assert.equal(ok1.cleared, true);
  assert.equal(ok1.row.mode, "open");

  // Opening grows 2 -> 4 -> 8; overload at 8 sets ceiling=4, two clean rounds of 4 settle cleanly
  let g = gateFail(freshGate(target), { now: 0, refused: true, rand: () => 0 }).row;
  g = gateDue(g, { now: g.due, hasEligibleWaiter: true }).row;
  g = gateClaimProbe(g, { probeId: "p1", now: 15_000 }).row;
  g = gateSucceed(g, { now: 20_000, generation: g.generation, probeId: "p1", dispatchWidth: 40 }).row;
  assert.equal(g.mode, "opening");
  assert.equal(g.places, 2);
  for (let i = 0; i < 2; i++) g = gateSucceed(g, { dispatchWidth: 40 }).row;
  assert.equal(g.places, 4);
  for (let i = 0; i < 4; i++) g = gateSucceed(g, { dispatchWidth: 40 }).row;
  assert.equal(g.places, 8);

  // Overload at 8 -> halves to ceiling 4
  const over = gateFail(g, { now: 50_000, code: "overloaded", rand: () => 0 });
  assert.equal(over.effect.halveWidth, true);
  assert.equal(over.row.places, 4);
  assert.equal(over.row.ceiling, 4);
  g = over.row;

  // Clean round 1 at ceiling 4 -> stays at 4 (does NOT oscillate back to 8)
  for (let i = 0; i < 4; i++) g = gateSucceed(g, { dispatchWidth: 40 }).row;
  assert.equal(g.mode, "opening");
  assert.equal(g.places, 4);
  assert.equal(g.clean_rounds, 1);

  // Clean round 2 at ceiling 4 -> clears cleanly
  let res;
  for (let i = 0; i < 4; i++) { res = gateSucceed(g, { dispatchWidth: 40 }); g = res.row; }
  assert.equal(res.cleared, true);
  assert.equal(g.mode, "open");
});

test("S107 401/402 stops account immediately without scheduling a paid probe and work arriving alone cannot wake it", () => {
  const { row, effect } = gateFail(freshGate("account/claude"), { now: 1000, status: 402 });
  assert.equal(row.mode, "shut");
  assert.equal(row.due, null);
  assert.equal(effect.stopAccount, true);
  assert.equal(effect.halveWidth, false);
  const wake = gateWake(row, { now: 2000 });
  assert.equal(wake.woke, false);
  assert.equal(wake.row.mode, "shut");
  assert.equal(gateDue(row, { now: 3000 }).transitioned, false);
  assert.equal(gateFail(row, { now: 3000, until: 5000 }).row.due, null);

  // Re-delivered probe completion after gate starts opening is ignored without crediting good or purse
  const shut = gateFail(freshGate("provider/a@board"), { refused: true, now: 1000, rand: () => 0 }).row;
  const due = gateDue(shut, { now: shut.due }).row;
  const probe = gateClaimProbe(due, { now: shut.due, probeId: "job-1" });
  const result = { generation: probe.generation, probeId: "job-1", now: shut.due + 1, dispatchWidth: 8 };
  const opening = gateSucceed(probe.row, result).row;
  assert.equal(opening.mode, "opening");
  const replay = gateSucceed(opening, result);
  assert.equal(replay.ignored, true);
  assert.equal(replay.row.good, opening.good);
  assert.equal(replay.row.credit_rem, opening.credit_rem);
});

test("S107 simulation: 300 waiting, 10-minute outage, width 40, 20s calls (40-run median <= 330 calls, 160..480s recovery)", () => {
  const OUTAGE_END = 600_000;
  const CALL_MS = 20_000;
  const WIDTH = 40;
  const callsList = [], refusedList = [], recoveryList = [];

  for (let trial = 0; trial < 40; trial++) {
    const rand = rng(1000 + trial);
    const store = new Store(":memory:");
    store.declare(GATE_SQL);
    const gates = new Table(store, "gate", { key: "target" });
    const persist = row => gates.get(gates.put(row));
    const target = "provider/anthropic@studio";
    let waiting = 300, totalCalls = 3, refusedCalls = 3;
    const burst = [{ at: 0, session: "a1" }, { at: 0, session: "a2" }, { at: 0, session: "a3" }];
    let row = persist(gateFail(freshGate(target), { now: 0, code: "overloaded", burstEvents: burst, rand }).row);

    let inFlight = [], seq = 0, now = 0, allServedAt = null;
    while (waiting > 0 || inFlight.length > 0) {
      let nextTime = Infinity;
      if (row.mode === "shut" && row.due != null) nextTime = Math.min(nextTime, row.due);
      for (const f of inFlight) nextTime = Math.min(nextTime, f.endAt);
      if (nextTime === Infinity) break;
      now = Math.max(now, nextTime);

      const done = inFlight.filter(f => f.endAt <= now);
      inFlight = inFlight.filter(f => f.endAt > now);
      for (const call of done) {
        if (call.ok) {
          row = persist(gateSucceed(row, { now, generation: call.generation, probeId: call.id, dispatchWidth: WIDTH }).row);
        } else {
          refusedCalls++;
          waiting++;
          row = persist(gateFail(row, { now, generation: call.generation, probeId: call.id, code: "overloaded", rand }).row);
        }
      }
      if (row.mode === "shut" && row.due != null && now >= row.due) {
        row = persist(gateDue(row, { now, hasEligibleWaiter: waiting > 0 }).row);
      }
      const cap = effectivePlaces(row, WIDTH);
      if (row.mode === "trying" && cap >= 1 && waiting > 0) {
        const id = "p" + ++seq;
        const claimed = gateClaimProbe(row, { probeId: id, now });
        if (claimed.claimed) {
          row = persist(claimed.row);
          waiting--;
          totalCalls++;
          inFlight.push({ endAt: now + (now >= OUTAGE_END ? CALL_MS : 1000), id, generation: claimed.generation, ok: now >= OUTAGE_END });
        }
      } else if (row.mode !== "shut" && row.mode !== "trying") {
        while (inFlight.length < cap && waiting > 0) {
          waiting--;
          totalCalls++;
          inFlight.push({ endAt: now + CALL_MS, id: "c" + ++seq, generation: row.generation, ok: now >= OUTAGE_END });
        }
      }
      if (waiting === 0 && inFlight.length === 0) allServedAt = now;
    }
    assert.equal(gateView(gates.get(target)), null);
    store.close();
    callsList.push(totalCalls);
    refusedList.push(refusedCalls);
    recoveryList.push((allServedAt - OUTAGE_END) / 1000);
  }
  const median = arr => arr.slice().sort((a, b) => a - b)[Math.floor(arr.length / 2)];
  const medCalls = median(callsList);
  const medRefused = median(refusedList);
  const medRecovery = median(recoveryList);
  assert.ok(medCalls <= 330, `expected median <= 330 calls, got ${medCalls}`);
  assert.ok(medRefused <= 30, `expected median <= 30 refused calls, got ${medRefused}`);
  assert.ok(medRecovery >= 160 && medRecovery <= 480, `expected median 160..480s after recovery, got ${medRecovery}s`);
});

test("S107 gateFail and gateSucceed ignore duplicate eventSeq replays without mutating gate state", () => {
  const target = "provider/claude@here";
  const f1 = gateFail(freshGate(target), { now: 1000, refused: true, rand: () => 0, eventSeq: 10 });
  assert.equal(f1.row.mode, "shut");
  assert.equal(f1.row.last_seq, 10);
  const fDup = gateFail(f1.row, { now: 1000, refused: true, rand: () => 0, eventSeq: 10 });
  assert.equal(fDup.effect.ignored, true);
  assert.equal(fDup.row, f1.row);

  const trying = gateDue(f1.row, { now: f1.row.due }).row;
  const s1 = gateSucceed(trying, { dispatchWidth: 8, eventSeq: 11 });
  assert.equal(s1.ignored, false);
  assert.equal(s1.row.mode, "opening");
  assert.equal(s1.row.last_seq, 11);
  const sDup = gateSucceed(s1.row, { dispatchWidth: 8, eventSeq: 11 });
  assert.equal(sDup.ignored, true);
  assert.equal(sDup.row, s1.row);
  assert.equal(sDup.row.good, s1.row.good);
  assert.equal(sDup.row.credit_rem, s1.row.credit_rem);

  const s2 = gateSucceed(s1.row, { dispatchWidth: 8, eventSeq: 12 });
  assert.equal(s2.ignored, false);
  assert.equal(s2.row.good, 1);
  assert.equal(s2.row.last_seq, 12);
});
