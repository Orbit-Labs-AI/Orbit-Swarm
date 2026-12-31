import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CLASSES, CODES, causeKey, groupOf, classOfThing, mapAdapterFault,
  validateFault, isNeverRetried, isHumanOnly, isNeverSilenced, registerCodes, titleOf
} from "../modules/trouble/codes.mjs";
import {
  MINUTE, HOUR, DAY, pause, nextGatePause, initPurse, canRetryPurse, debitPurse, rewardPurse,
  utcDay, admitTraceAttempt, watchWindow, checkRecurrence, checkFalseAlarms, shouldReopenLeft, decide
} from "../modules/trouble/retry.mjs";

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test("F1 taxonomy covers all 12 classes, bilingual titles, adapter words and custom code scoping", t => {
  assert.equal(CLASSES.length, 12);
  assert.ok(Object.keys(CODES).length >= 60);
  for (const info of Object.values(CODES)) {
    assert.ok(CLASSES.includes(info.class));
    assert.ok(info.en.length > 0 && info.zh.length > 0);
  }

  assert.deepEqual(mapAdapterFault("allowance", { account: "claude" }), { class: "allowance", code: "empty", thing: "account/claude" });
  assert.deepEqual(mapAdapterFault("pay", { account: "claude" }), { class: "allowance", code: "credit.empty", thing: "account/claude" });
  assert.deepEqual(mapAdapterFault("busy", { provider: "anthropic", machine: "studio" }), { class: "provider", code: "overloaded", thing: "provider/anthropic@studio" });
  assert.deepEqual(mapAdapterFault("login", { account: "codex" }), { class: "provider", code: "signed.out", thing: "account/codex" });
  assert.deepEqual(mapAdapterFault("protocol", { harness: "claude", machine: "studio" }), { class: "provider", code: "format.new", thing: "harness/claude@studio" });
  assert.deepEqual(mapAdapterFault("program", { session: "ben" }), { class: "crash", code: "ended", thing: "session/ben" });

  // Duplicate code names across classes never collide when keyed by class/code
  const unregister = registerCodes({
    "test/custom.slow": { en: "Slow check", zh: "慢检查" },
    "hub/custom.slow": { en: "Slow hub", zh: "慢枢纽" }
  });
  t.after(unregister);
  assert.equal(titleOf("test", "custom.slow", "en"), "Slow check");
  assert.equal(titleOf("hub", "custom.slow", "zh"), "慢枢纽");
  assert.equal(classOfThing("check/C4"), "test");
  assert.equal(classOfThing("machine/studio"), "machine");
});

test("F1 causeKey collapses only identical-recovery transient codes and keeps distinct causes apart", () => {
  const base = { person: "user", zone: "core", scope: "zone", class: "provider", thing: "provider/anthropic@studio" };
  assert.equal(causeKey({ ...base, code: "overloaded" }), causeKey({ ...base, code: "failing" }));
  assert.equal(causeKey({ ...base, code: "overloaded" }), causeKey({ ...base, code: "slow" }));
  assert.equal(groupOf("provider", "overloaded"), "transient");

  // Login, payment, quota, model.gone, forbidden, machine codes stay distinct
  assert.notEqual(causeKey({ ...base, code: "signed.out" }), causeKey({ ...base, code: "overloaded" }));
  assert.notEqual(causeKey({ ...base, code: "forbidden" }), causeKey({ ...base, code: "signed.out" }));
  assert.notEqual(causeKey({ ...base, code: "model.gone" }), causeKey({ ...base, code: "overloaded" }));
  assert.notEqual(
    causeKey({ person: "user", zone: "core", scope: "zone", class: "machine", thing: "machine/a", code: "cpu.short" }),
    causeKey({ person: "user", zone: "core", scope: "zone", class: "machine", thing: "machine/a", code: "disk.short" })
  );
  // Different visibility scopes never share a cause key
  assert.notEqual(
    causeKey({ ...base, scope: "zone", code: "overloaded" }),
    causeKey({ ...base, scope: "private:T9", code: "overloaded" })
  );
});

test("G4 validateFault names missing fields in strict mode and produces masked hub/unknown fallback in production", () => {
  assert.throws(
    () => validateFault({ kind: "session.waiting", level: 2, class: "provider", thing: "provider/x@m", by: "hub", text: "hi" }, { strict: true }),
    /code/
  );
  const prod = validateFault({ kind: "session.waiting", level: 2, class: "provider", by: "adapter", text: "tok sk-ant-1234567890" }, { strict: false });
  assert.equal(prod.ok, false);
  assert.equal(prod.fallback.class, "hub");
  assert.equal(prod.fallback.code, "unknown");
  assert.equal(prod.fallback.thing, "module/adapter");
  assert.equal(isNeverRetried(prod.fallback), true);

  // Omitted data.sent on external call defaults to maybe
  const valid = validateFault({
    kind: "session.waiting", level: 2, class: "provider", code: "overloaded",
    thing: "provider/a@m", by: "hub", text: "Bearer abcdef12345678 failed"
  }, { strict: true });
  assert.equal(valid.ok, true);
  assert.equal(valid.fault.data.sent, "maybe");
  assert.ok(!valid.fault.text.includes("abcdef12345678"));
});

test("F4 pause follows section 4.4 distribution, explicit schedule jitter, 0-immediate and provider until floor", () => {
  const next = rng(42);
  // Independent reference for exponential jitter formula
  for (let n = 0; n < 20; n++) {
    for (let k = 0; k < 10; k++) {
      const u = next();
      const first = 15, most = 300;
      const expected = Math.min(most, first * 2 ** n) * (1 + u) / 2;
      const actual = pause(n, { first, most, rand: () => u });
      assert.ok(Math.abs(actual - expected) < 1e-9);
      assert.ok(actual <= most && actual >= Math.min(most, first * 2 ** n) / 2);
    }
  }
  // Zero remains immediate
  assert.equal(pause(0, { schedule: [0, 10, 60, 300], rand: () => 0.99 }), 0);
  // Positive explicit schedule adds up to 20% jitter respecting cap
  assert.equal(pause(1, { schedule: [0, 10, 60, 300], most: 300, rand: () => 0 }), 10);
  assert.equal(pause(1, { schedule: [0, 10, 60, 300], most: 300, rand: () => 1 }), 12);
  assert.equal(pause(3, { schedule: [0, 10, 60, 300], most: 300, rand: () => 1 }), 300);

  // Provider Retry-After until is a strict lower bound + up to 10% remaining span
  const now = 1_000_000;
  const until = now + 120_000;
  const withFloor0 = pause(0, { schedule: [10], now, until, rand: () => 0 });
  const withFloor1 = pause(0, { schedule: [10], now, until, rand: () => 1 });
  assert.equal(withFloor0, 120);
  assert.equal(withFloor1, 132);

  // Gate pauses use exponential jitter b_n(1+u)/2 with first=15, most=300 (900 after an hour)
  assert.equal(nextGatePause(0, 0, { rand: () => 1 }), 15);
  assert.equal(nextGatePause(0, 0, { rand: () => 0 }), 7.5);
  assert.equal(nextGatePause(5, 0, { rand: () => 1 }), 300);
  assert.equal(nextGatePause(6, HOUR, { rand: () => 1 }), 900);
});

test("F4 purse and per-trace daily budget enforce limits while letting a single gate probe recover credit", () => {
  let purse = initPurse();
  assert.equal(purse.credit, 10);
  for (let i = 0; i < 10; i++) purse = debitPurse(purse);
  assert.equal(purse.credit, 0);
  assert.equal(canRetryPurse(purse), false);
  assert.equal(debitPurse(purse), null);
  // Single gate probe still allowed when credit is 0
  assert.equal(canRetryPurse(purse, { isGateProbe: true }), true);
  assert.deepEqual(debitPurse(purse, { isGateProbe: true }), { credit: 0, credit_rem: 0 });
  // 10 successes restore 1 credit, capped at 10
  purse = rewardPurse(purse, 9);
  assert.deepEqual(purse, { credit: 0, credit_rem: 9 });
  purse = rewardPurse(purse, 1);
  assert.deepEqual(purse, { credit: 1, credit_rem: 0 });
  purse = rewardPurse(purse, 500);
  assert.deepEqual(purse, { credit: 10, credit_rem: 0 });

  // Trace daily limit: 30 task attempts per UTC day; shared gate probes excluded; 31st routes to coordinator
  assert.equal(utcDay(Date.UTC(2026, 11, 31, 23, 59, 59)), "2026-12-31");
  assert.deepEqual(admitTraceAttempt(29), { allowed: true, used: 30, route: null });
  assert.deepEqual(admitTraceAttempt(30), { allowed: false, used: 30, route: "coordinator" });
  assert.deepEqual(admitTraceAttempt(30, { isGateProbe: true }), { allowed: true, used: 30, route: null });
});

test("F4 watchWindow, recurrence, false alarms and left-reopen follow exact bounds", () => {
  assert.deepEqual(watchWindow([]), { ms: 5 * MINUTE, needsStepProof: true, maxIdleMs: DAY, meanGap: null });
  assert.deepEqual(watchWindow([-100, NaN]), { ms: 5 * MINUTE, needsStepProof: true, maxIdleMs: DAY, meanGap: null });
  assert.equal(watchWindow([60_000, 120_000]).ms, 5 * MINUTE); // 3 * 90s = 4.5m -> clamped to 5m
  assert.equal(watchWindow([10 * MINUTE, 20 * MINUTE]).ms, 45 * MINUTE); // 3 * 15m = 45m
  assert.equal(watchWindow([5 * DAY]).ms, 7 * DAY); // capped at 7d

  const now = 100 * DAY;
  assert.deepEqual(checkRecurrence(now - 31 * DAY, now, 1), { reuse: false, back: 0, immediateRepair: false });
  assert.deepEqual(checkRecurrence(now - 10 * DAY, now, 1), { reuse: true, back: 2, immediateRepair: false });
  assert.deepEqual(checkRecurrence(now - 10 * DAY, now, 2), { reuse: true, back: 3, immediateRepair: true });

  assert.equal(checkFalseAlarms(["itself", "false", "false", "false", "repair"]).noisy, false);
  assert.equal(checkFalseAlarms(["itself", "false", "false", "false", "false"]).noisy, true);

  assert.equal(shouldReopenLeft({ state: "left", leftAtCount: 4, severity: 2 }, 7, 2), false);
  assert.equal(shouldReopenLeft({ state: "left", leftAtCount: 4, severity: 2 }, 8, 2), true);
  assert.equal(shouldReopenLeft({ state: "left", leftAtCount: 4, severity: 2 }, 5, 3), true);
});

test("F4 decide follows strict section 4.1 precedence: safety > silence > handler > behind > retry > escalate", () => {
  // Human-only overrides existing retrying handler and silence
  const loginFault = { class: "provider", code: "signed.out", level: 3, data: { sent: "no" } };
  assert.equal(decide(loginFault, { row: { state: "retrying" }, silenced: true }).action, "human");
  assert.equal(decide(loginFault, { row: { state: "retrying" } }).cancelRetry, true);

  // Uncertain external effect is never auto-retried
  const maybeFault = { class: "provider", code: "overloaded", level: 2, data: { sent: "maybe" } };
  assert.equal(decide(maybeFault, { policy: { after: [15], then: "coordinator" } }).action, "unsure");

  // Access and data integrity faults can never be silenced
  const secretFault = { class: "access", code: "secret.seen", level: 3, data: {} };
  assert.equal(isNeverSilenced(secretFault), true);
  assert.equal(decide(secretFault, { silenced: true }).action, "human");

  // Ordinary transient fault can be silenced, or put behind a root, or retried, or escalated
  const transient = { class: "provider", code: "overloaded", level: 2, data: { sent: "no" } };
  const policy = { after: [0, 10, 60], then: "repair" };
  assert.equal(decide(transient, { silenced: true, policy }).action, "quiet");
  assert.equal(decide(transient, { rootId: 5, policy }).action, "behind");
  assert.equal(decide(transient, { rootId: 5, row: { state: "open", apart: true }, policy }).action, "retry");
  assert.equal(decide(transient, { row: { state: "open", tries: 3 }, policy }).action, "repair");
  assert.equal(decide(transient, { row: { state: "open", back: 3, tries: 0 }, policy }).action, "repair");
  assert.equal(decide(transient, { policy, traceUsed: 30 }).action, "coordinator");
  assert.equal(decide(transient, { policy, purse: { credit: 0, credit_rem: 0 } }).action, "coordinator");
  assert.equal(decide(transient, { policy: { ...policy, isGateProbe: true }, purse: { credit: 0, credit_rem: 0 } }).action, "retry");
});
