import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel, person } from "./kernel.mjs";
import { addTask, handIn, judge, move } from "../modules/task.mjs";
import { stillThreshold, recentStepDurations } from "../modules/session/care.mjs";
import { watch, episodeIntervals } from "../modules/trouble/response.mjs";
import { take } from "../modules/trouble.mjs";
import { WATCH_IDLE_MAX, WATCH_LEAST, WATCH_MOST } from "../modules/trouble/retry.mjs";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

function harness(t) {
  const hub = kernel(t);
  let now = 1_800_000_000_000;
  const timers = new Map();
  const laterTimers = new Map();
  const sent = [];
  hub.now = () => now;
  hub.at = (key, at, run) => (at == null ? timers.delete(key) : timers.set(key, { at, run }));
  hub.dueAt = key => timers.get(key)?.at;
  hub.later = (key, ms, fn) => (fn == null ? laterTimers.delete(key) : laterTimers.set(key, { ms, at: now + ms, fn }));
  hub.hand = async (agent, text) => { sent.push([agent.name, text]); return true; };
  hub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: now });
  person(hub, "lead", { role: "lead", zone: null });
  hub.emit("session.opened", { ref: "session/lead", by: "user", data: { role: "lead" } });
  hub.modules.trouble.start(hub);
  const advanceTo = async key => {
    const entry = timers.get(key);
    assert.ok(entry, "missing timer: " + key);
    timers.delete(key);
    now = entry.at;
    await entry.run();
  };
  return {
    hub, timers, laterTimers, sent, advanceTo,
    getNow: () => now,
    setNow: v => { now = v; },
    stepTime: ms => { now += ms; }
  };
}

// OPS-04: isNeverRetried at top of respond() and retry(); unresolved() across provider/network/allowance/repository/hub/service
test("OPS-04 never-retried codes (repository/conflict, test/tries.used, provider/model.gone, data/damaged) never auto-retry on emit or trouble.retry", async t => {
  const { hub, timers } = harness(t);
  const task = addTask(hub, { zone: "core", title: "Merge parser", state: "landing" }, "user");
  const worker = person(hub, "ada", { zone: "core", task: task.id, state: "working" });
  const recovers = t.mock.method(hub.modules.session, "recover", () => {});

  // 1. repository/conflict even with data.retry="landing" must NEVER enter retrying or schedule a due timer
  const evConflict = hub.emit("repo.failed", {
    ref: "task/" + task.id, zone: "core", by: "hub", level: 2,
    class: "repository", code: "conflict", thing: "repo/core",
    text: "Merge conflict in parser.mjs",
    data: { task: task.id, retry: "landing", sent: "no", code: "conflict", thing: "repo/core" }
  });
  const trConflict = hub.tables.trouble.get(evConflict.trouble);
  assert.equal(trConflict.state, "helped");
  assert.equal(trConflict.due, null);
  assert.equal(timers.has("trouble " + trConflict.id), false);

  // Clicking trouble.retry must also enforce isNeverRetried and refuse to execute retry
  await hub.do("trouble.retry", { words: [String(trConflict.id)] });
  assert.equal(hub.tables.trouble.get(trConflict.id).state, "helped");
  assert.equal(hub.tables.trouble.get(trConflict.id).due, null);
  assert.equal(recovers.mock.callCount(), 0);

  // 2. test/tries.used with sent:"maybe" and data.retry="verify" must NEVER retry
  const task2 = addTask(hub, { zone: "core", title: "Exhausted check", state: "verify" }, "user");
  const evTries = hub.emit("task.held", {
    ref: "task/" + task2.id, zone: "core", by: "hub", level: 2,
    class: "test", code: "tries.used", thing: "task/" + task2.id,
    text: "Task used all verification tries.",
    data: { task: task2.id, retry: "verify", sent: "maybe", code: "tries.used", thing: "task/" + task2.id }
  });
  const trTries = hub.tables.trouble.get(evTries.trouble);
  assert.equal(trTries.state, "helped");
  assert.equal(trTries.due, null);
  assert.equal(timers.has("trouble " + trTries.id), false);

  // 3. provider/model.gone on a session.waiting event routes to coordinator (never retrying)
  const evGone = hub.emit("session.waiting", {
    ref: "session/" + worker.name, zone: "core", by: worker.name, level: 2,
    class: "provider", code: "model.gone", thing: "provider/old@here",
    text: "Model retired.",
    data: { who: worker.name, sent: "no", code: "model.gone", thing: "provider/old@here" }
  });
  const trGone = hub.tables.trouble.get(evGone.trouble);
  assert.equal(trGone.state, "helped");
  assert.equal(trGone.due, null);
  assert.equal(recovers.mock.callCount(), 0);

  // 4. data/damaged routes to human ask (per codeInfo.then = "person")
  const evDamaged = hub.emit("hub.fault", {
    ref: "store/main", zone: "core", by: "hub", level: 3,
    class: "data", code: "damaged", thing: "store/main",
    text: "Database integrity check failed.",
    data: { code: "damaged", thing: "store/main" }
  });
  const trDamaged = hub.tables.trouble.get(evDamaged.trouble);
  assert.equal(trDamaged.state, "human");
  assert.equal(trDamaged.due, null);
  assert.ok(trDamaged.notice, "human-only data/damaged must raise a human notice");
});

test("OPS-04 unresolved() holds data.sent yes/maybe across provider, network, allowance, repository, hub and service", async t => {
  const { hub, timers } = harness(t);
  const worker = person(hub, "ben", { zone: "core", state: "waiting" });
  const recovers = t.mock.method(hub.modules.session, "recover", () => {});

  const cases = [
    { kind: "session.waiting", cls: "provider", code: "overloaded", thing: "provider/anthropic@here", sent: "maybe", key: "req-1" },
    { kind: "session.waiting", cls: "network", code: "line.broken", thing: "line/peer-1", sent: "yes", key: "req-2" },
    { kind: "session.waiting", cls: "allowance", code: "empty", thing: "account/acct-1", sent: "maybe", key: "req-3" },
    { kind: "repo.failed", cls: "repository", code: "push.refused", thing: "repo/main", sent: "yes", key: "push-4" },
    { kind: "hub.fault", cls: "hub", code: "missing", thing: "module/sync", sent: "maybe", key: "job-5" },
    { kind: "session.waiting", cls: "provider", code: "service.away", thing: "service/deploy@here", sent: "yes", key: "dep-6" }
  ];

  for (const c of cases) {
    const ev = hub.emit(c.kind, {
      ref: c.kind === "session.waiting" ? "session/" + worker.name : c.thing,
      zone: "core", by: "hub", level: 2,
      class: c.cls, code: c.code, thing: c.thing,
      text: "Uncertain external call " + c.key,
      data: { who: worker.name, sent: c.sent, idempotencyKey: c.key, code: c.code, thing: c.thing }
    });
    const row = hub.tables.trouble.get(ev.trouble);
    assert.equal(row.state, "helped", c.cls + "/" + c.code + " sent=" + c.sent + " must defer for reconcile");
    assert.equal(row.due, null, c.cls + "/" + c.code + " sent=" + c.sent + " must not arm retry timer");
    assert.equal(timers.has("trouble " + row.id), false);
    assert.match(row.next, /reconcile|原操作|核查/i);
    assert.match(row.next, new RegExp(c.key));
  }
  assert.equal(recovers.mock.callCount(), 0);
});

test("OPS-04 isNeverRetried guards enforce zoneHeld, halted, and stepCrashes >= 2 at respond() and retry()", async t => {
  const { hub, timers, stepTime } = harness(t);
  const recovers = t.mock.method(hub.modules.session, "recover", () => {});

  // 1. zoneHeld blocks retries on a normally retryable event
  hub.tables.zone.put({ id: "heldzone", title: "Held", isolated: 0, opened: hub.now(), held: 1 });
  const w1 = person(hub, "w-held", { zone: "heldzone", state: "waiting" });
  const evHeld = hub.emit("session.waiting", {
    ref: "session/" + w1.name, zone: "heldzone", by: w1.name, level: 2,
    class: "provider", code: "overloaded", thing: "provider/p1@here",
    text: "Overloaded in held zone", data: { who: w1.name, sent: "no", code: "overloaded", thing: "provider/p1@here" }
  });
  assert.equal(hub.tables.trouble.get(evHeld.trouble).state, "helped");
  assert.equal(hub.tables.trouble.get(evHeld.trouble).due, null);

  // 2. halted blocks an already-scheduled retry when retry() fires
  const w2 = person(hub, "w-halt", { zone: "core", state: "waiting" });
  const evHalt = hub.emit("session.waiting", {
    ref: "session/" + w2.name, zone: "core", by: w2.name, level: 2,
    class: "provider", code: "overloaded", thing: "provider/p2@here",
    text: "Overloaded before halt", data: { who: w2.name, sent: "no", code: "overloaded", thing: "provider/p2@here" }
  });
  const trHalt = hub.tables.trouble.get(evHalt.trouble);
  assert.equal(trHalt.state, "retrying");
  assert.ok(timers.has("trouble " + trHalt.id));
  t.mock.method(hub.modules.human, "halted", () => [{ id: 1, scope: "*" }]);
  const tm = timers.get("trouble " + trHalt.id);
  timers.delete("trouble " + trHalt.id);
  await tm.run();
  assert.equal(hub.tables.trouble.get(trHalt.id).state, "helped");
  assert.equal(hub.tables.trouble.get(trHalt.id).due, null);
  assert.equal(recovers.mock.callCount(), 0);

  // 3. stepCrashes >= 2 prevents retries and routes directly to repair
  hub.modules.human.halted = () => [];
  hub.emit("hub.fault", {
    ref: "machine/here", zone: "core", by: "hub", level: 3,
    class: "hub", code: "crash", thing: "site/step-x",
    text: "Step crashed once", data: { step: "job sync.step", code: "crash", thing: "site/step-x" }
  });
  stepTime(10_000);
  const ev2 = hub.emit("hub.fault", {
    ref: "machine/here", zone: "core", by: "hub", level: 3,
    class: "hub", code: "crash", thing: "site/step-x",
    text: "Step crashed twice", data: { step: "job sync.step", code: "crash", thing: "site/step-x" }
  });
  const trCrash = hub.tables.trouble.get(ev2.trouble);
  assert.equal(trCrash.state, "helped");
  assert.equal(trCrash.due, null);
});

// OPS-05: Trouble single retry owner for session.lost/failed, no ?? 60 fallback, still/stuck codes, ask->90s interrupt->reopen, 3x step time
test("OPS-05 session.change({state:'lost'}) emits level:2 crash/ended, Trouble owns [0,10,60,300] retries and orders rescue + repair on exhaustion", async t => {
  const { hub, timers, laterTimers, advanceTo, getNow } = harness(t);
  const orders = [];
  const origOrder = hub.order.bind(hub);
  hub.order = (kind, opts) => { orders.push({ kind, ...opts }); return origOrder(kind, opts); };
  const recovers = t.mock.method(hub.modules.session, "recover", () => {});

  const s = person(hub, "worker-lost", { zone: "core", origin: "hub", state: "working", shift: 1 });
  const lose = () => hub.modules.session.change(hub, s.name, { state: "lost", why: "SIGSEGV" }, { repeat: true });

  // Crash 1 -> level 2 crash/ended, immediate 0s retry #1 via Trouble (zero retryLost timer)
  lose();
  const lostEv = hub.store.get("SELECT level, class, code, thing FROM event WHERE kind='session.lost' AND ref=? ORDER BY seq DESC LIMIT 1", "session/" + s.name);
  assert.equal(lostEv.level, 2);
  assert.equal(lostEv.class, "crash");
  assert.equal(lostEv.code, "ended");
  assert.equal(lostEv.thing, "session/" + s.name);
  assert.equal(laterTimers.has("retry/" + s.name), false, "parallel retryLost timer must not exist");
  assert.equal(recovers.mock.callCount(), 1, "try 0 fires immediately at 0s");

  const tr = hub.tables.trouble.first("WHERE session = ? AND class = 'crash'", s.name);
  assert.equal(tr.code, "ended");
  assert.equal(tr.tries, 1);
  const key = "trouble " + tr.id;

  // Crash 2 -> 10s; Crash 3 -> 60s; Crash 4 -> 300s (exact Design Book schedule)
  for (const expectedSec of [10, 60, 300]) {
    const before = getNow();
    lose();
    assert.equal(hub.dueAt(key), before + expectedSec * 1000, "expected " + expectedSec + "s backoff");
    await advanceTo(key);
  }
  assert.equal(recovers.mock.callCount(), 4);
  assert.equal(hub.tables.trouble.get(tr.id).tries, 4);
  assert.equal(timers.has(key), false, "no phantom ?? 60 timer after final retry");

  // Crash 5 -> exhausted: orders session.rescue AND creates repair helper task
  lose();
  const exhausted = hub.tables.trouble.get(tr.id);
  assert.equal(exhausted.state, "helped");
  assert.equal(exhausted.due, null);
  assert.ok(exhausted.helper, "exhausted session.lost must dispatch repair task");
  assert.ok(orders.some(o => o.kind === "session.rescue" && o.data?.session === s.name), "exhaustion must order session.rescue");
});

test("OPS-05 session.failed follows [10,30] retries, switches alternative harness/model up to 3 offers, then dispatches repair", async t => {
  const { hub, advanceTo, getNow } = harness(t);
  const recovers = t.mock.method(hub.modules.session, "recover", () => {});
  hub.tables.harness.put({
    id: "claude", version: "1", state: "good", use: 1, good: { version: "1" }, accounts: ["a1"],
    models: [{ id: "claude-opus-4", family: "claude", account: "a1" }]
  });
  hub.tables.harness.put({
    id: "codex", version: "1", state: "good", use: 1, good: { version: "1" }, accounts: ["b1"],
    models: [{ id: "gpt-5", family: "gpt", account: "b1" }]
  });
  hub.tables.harness.put({
    id: "pi", version: "1", state: "good", use: 1, good: { version: "1" }, accounts: ["g1"],
    models: [{ id: "gemini-3", family: "gemini", account: "g1" }]
  });

  const s = person(hub, "starter", { zone: "core", state: "starting", harness: "claude", model: "claude-opus-4", account: "a1" });
  const failStart = () => hub.emit("session.failed", {
    ref: "session/" + s.name, zone: "core", by: "hub", level: 2,
    class: "crash", code: "start.failed", thing: "session/" + s.name,
    text: "Process failed to start", data: { who: s.name, session: s.name, code: "start.failed", thing: "session/" + s.name }
  });

  // Offer 1 (alpha/alpha-1): 10s -> 30s -> switches to offer 2
  failStart();
  const tr = hub.tables.trouble.first("WHERE session = ? AND code = 'start.failed'", s.name);
  const key = "trouble " + tr.id;
  assert.equal(hub.dueAt(key), getNow() + 10_000, "try 0 waits 10s");
  await advanceTo(key);
  failStart();
  assert.equal(hub.dueAt(key), getNow() + 30_000, "try 1 waits 30s");
  await advanceTo(key);
  assert.equal(hub.dueAt(key), undefined, "no phantom ?? 60 timer after 30s retry");
  failStart();
  const switched1 = hub.tables.session.get(s.name);
  assert.notEqual(switched1.harness, "claude", "must switch harness after [10,30] exhausted");
  assert.equal(hub.tables.trouble.get(tr.id).state, "retrying");

  // Offer 2: 10s -> 30s -> switches to offer 3
  failStart();
  await advanceTo(key);
  failStart();
  await advanceTo(key);
  failStart();
  const switched2 = hub.tables.session.get(s.name);
  assert.notEqual(switched2.harness, switched1.harness);
  assert.equal(switched2.noted.triedOffers.length, 3);

  // Offer 3: 10s -> 30s -> 3 offers exhausted -> repair task
  failStart();
  await advanceTo(key);
  failStart();
  await advanceTo(key);
  failStart();
  const finalRow = hub.tables.trouble.get(tr.id);
  assert.equal(finalRow.state, "helped");
  assert.ok(finalRow.helper, "repair task dispatched after 3 offers fail to start");
  assert.ok(recovers.mock.callCount() >= 6);
});

test("OPS-05 fallback delays path uses exact schedule indices with zero ?? 60 phantom timer", async t => {
  const { hub, advanceTo, getNow } = harness(t);
  const recovers = t.mock.method(hub.modules.session, "recover", () => {});
  const s = person(hub, "waiter", { zone: "core", state: "waiting" });
  hub.emit("session.waiting", {
    ref: "session/" + s.name, zone: "core", by: "hub", level: 2,
    class: "provider", code: "overloaded", thing: "session/" + s.name,
    text: "Waiting on model", data: { who: s.name, sent: "no" }
  });
  const tr = hub.tables.trouble.first("WHERE session = ?", s.name);
  const key = "trouble " + tr.id;
  for (const expectedSec of [60, 120, 180, 240]) {
    assert.equal(hub.dueAt(key), getNow() + expectedSec * 1000, "exact delay " + expectedSec + "s");
    await advanceTo(key);
  }
  assert.equal(recovers.mock.callCount(), 4);
  assert.equal(hub.dueAt(key), undefined, "no ?? 60 fallback after final array delay");
});

test("OPS-05 session.still and session.stuck emit concrete codes (zero fault.unknown), 3x step-time trigger, and ask -> 90s interrupt -> reopen -> coordinator", async t => {
  const { hub, laterTimers, sent, advanceTo, getNow, stepTime } = harness(t);
  const interrupts = t.mock.method(hub.modules.session, "interrupt", () => true);
  const reopens = t.mock.method(hub.modules.session, "reopenConversation", () => true);

  // 1. Pure 3x mean step-time threshold calculation
  assert.equal(stillThreshold([60_000, 60_000], 15 * MINUTE), 15 * MINUTE, "fewer than 3 samples uses base stillAfter");
  assert.equal(stillThreshold([60_000, 60_000, 60_000], 15 * MINUTE), 3 * MINUTE, "3 * 60s = 3m < 15m");
  assert.equal(stillThreshold([400_000, 400_000, 400_000], 15 * MINUTE), 15 * MINUTE, "capped at base stillAfter (15m)");

  // 2. Live care() uses 3x mean step time from spoken table and emits concrete code:"still"
  const s = person(hub, "steady", { zone: "core", origin: "hub", state: "working", shift: 1, moved: getNow() });
  for (let i = 1; i <= 4; i++) {
    hub.store.run("INSERT INTO spoken(session,shift,zone,at,kind,text,ok,ms) VALUES(?,1,'core',?,'step',?,1,?)",
      s.name, getNow() - (5 - i) * 60_000, "step " + i, 60_000);
  }
  assert.deepEqual(recentStepDurations(hub, s.name, 15 * MINUTE), [60_000, 60_000, 60_000, 60_000]);
  hub.modules.session.care(hub, s.name);
  const stillTimer = laterTimers.get("session " + s.name + " still");
  assert.ok(stillTimer, "care() must arm still timer");
  assert.equal(stillTimer.ms, 3 * MINUTE, "still timer must use 3x mean step time (3 min)");

  stepTime(3 * MINUTE);
  stillTimer.fn();
  const stillEv = hub.store.get("SELECT level, class, code, thing FROM event WHERE kind='session.still' AND ref=?", "session/" + s.name);
  assert.equal(stillEv.level, 2);
  assert.equal(stillEv.class, "hang");
  assert.equal(stillEv.code, "still");
  assert.equal(stillEv.thing, "session/" + s.name);

  const tr = hub.tables.trouble.first("WHERE session = ? AND code = 'still'", s.name);
  assert.ok(tr);
  assert.equal(tr.code, "still");
  const key = "trouble " + tr.id;

  // Stage 1 (0s): ask sent immediately, 90s timer armed
  assert.equal(sent.filter(([who]) => who === s.name).length, 1);
  assert.equal(hub.dueAt(key), getNow() + 90_000, "90s after ask before interrupt");

  // Stage 2 (+90s): interrupt invoked, 90s timer armed
  await advanceTo(key);
  assert.equal(interrupts.mock.callCount(), 1);
  assert.equal(hub.dueAt(key), getNow() + 90_000, "90s after interrupt before reopen");

  // Stage 3 (+90s): reopenConversation invoked, 90s timer armed
  await advanceTo(key);
  assert.equal(reopens.mock.callCount(), 1);
  assert.equal(hub.dueAt(key), getNow() + 90_000);

  // Stage 4 (+90s): escalate to coordinator
  await advanceTo(key);
  assert.equal(hub.tables.trouble.get(tr.id).state, "helped");
  assert.equal(hub.dueAt(key), undefined);

  // 3. session.stuck from silent() emits concrete code:"empty.turns" (not "unknown")
  const idleTask = addTask(hub, { zone: "core", title: "Unfinished task", state: "doing", owner: "idler" }, "user");
  const idler = person(hub, "idler", { zone: "core", origin: "hub", state: "idle", task: idleTask.id, noted: { silent: 3 } });
  hub.modules.session.care(hub, idler.name);
  const silentTimer = laterTimers.get("session " + idler.name + " silent");
  assert.ok(silentTimer);
  silentTimer.fn();
  const stuckEv = hub.store.get("SELECT level, class, code, thing FROM event WHERE kind='session.stuck' AND ref=?", "session/" + idler.name);
  assert.equal(stuckEv.level, 2);
  assert.equal(stuckEv.class, "hang");
  assert.equal(stuckEv.code, "empty.turns");
  assert.equal(stuckEv.thing, "session/" + idler.name);
  assert.equal(hub.tables.trouble.count("code = 'unknown'"), 0, "still/stuck must never record code:'unknown'");
});

// OPS-06: watch() -> state:'watched', real 3g episode intervals (excluding prior healthy days),
//         verified helper repairs never falsely escalate, watched excluded from proof queries, and 24h idle->owner rule
test("OPS-06 watch() uses real current-episode 3g formula (6h mean gap -> 18h watch; healthy days excluded) and closes only on clean expiry", async t => {
  const { hub, advanceTo, getNow, stepTime } = harness(t);
  const worker = person(hub, "cora", { zone: "core", state: "waiting" });
  const ref = "session/" + worker.name;
  const emitBusy = () => hub.emit("session.waiting", {
    ref, zone: "core", by: worker.name, level: 2,
    class: "provider", code: "overloaded", thing: "provider/anthropic@here",
    text: "529 overloaded", data: { who: worker.name, sent: "no", code: "overloaded", thing: "provider/anthropic@here" }
  });

  // Episode 1: occurrences at t=0, t=6h, t=12h -> mean gap g = 6h -> 3g = 18h
  emitBusy();
  const tr = hub.tables.trouble.first("WHERE session = ?", worker.name);
  const key = "trouble " + tr.id;
  stepTime(6 * HOUR);
  emitBusy();
  stepTime(6 * HOUR);
  emitBusy();
  assert.deepEqual(episodeIntervals(hub, tr), [6 * HOUR, 6 * HOUR]);

  // Proof arrives -> enters state:"watched" with due = now + 18h (NOT instant solved)
  hub.emit("session.progress", { ref, zone: "core", by: worker.name, data: { who: worker.name, progress: true } });
  const watched1 = hub.tables.trouble.get(tr.id);
  assert.equal(watched1.state, "watched");
  assert.equal(watched1.due, getNow() + 18 * HOUR, "3 * 6h = 18h watch window");

  // Extra progress event while already watched must NOT reset or shorten the watch timer
  const savedDue = watched1.due;
  stepTime(10 * MINUTE);
  hub.emit("session.progress", { ref, zone: "core", by: worker.name, data: { who: worker.name, progress: true } });
  assert.equal(hub.tables.trouble.get(tr.id).state, "watched");
  assert.equal(hub.tables.trouble.get(tr.id).due, savedDue, "watched rows excluded from proof queries");

  // Relapse during watched reopens without solving
  stepTime(30 * MINUTE);
  emitBusy();
  assert.notEqual(hub.tables.trouble.get(tr.id).state, "watched");
  assert.equal(hub.tables.trouble.get(tr.id).solved, null);

  // Proof again -> clean expiry closes to solved
  hub.emit("session.progress", { ref, zone: "core", by: worker.name, data: { who: worker.name, progress: true } });
  assert.equal(hub.tables.trouble.get(tr.id).state, "watched");
  await advanceTo(key);
  assert.equal(hub.tables.trouble.get(tr.id).state, "solved");

  // Episode 2 after 10 healthy days: occurrences 20 min apart -> 3 * 20m = 60m (10 healthy days EXCLUDED)
  stepTime(10 * DAY);
  emitBusy();
  stepTime(20 * MINUTE);
  emitBusy();
  const trEp2 = hub.tables.trouble.get(tr.id);
  assert.deepEqual(episodeIntervals(hub, trEp2), [20 * MINUTE], "healthy days between solved episodes must not enter 3g");
  hub.emit("session.progress", { ref, zone: "core", by: worker.name, data: { who: worker.name, progress: true } });
  const watched2 = hub.tables.trouble.get(tr.id);
  assert.equal(watched2.state, "watched");
  assert.equal(watched2.due, getNow() + 60 * MINUTE, "3 * 20m = 60m");
  await advanceTo(key);
  assert.equal(hub.tables.trouble.get(tr.id).state, "solved");
});

test("OPS-06 verified helper repair on a test trouble enters watched and closes to solved on clean expiry without false escalation", async t => {
  const { hub, advanceTo, getNow } = harness(t);
  const origTask = addTask(hub, { zone: "core", title: "Parse header", state: "doing" }, "user");
  hub.emit("task.held", {
    ref: "task/" + origTask.id, zone: "core", by: "hub", level: 2,
    class: "test", code: "same.check", thing: "task/" + origTask.id,
    text: "Header test failed on trunk.", data: { task: origTask.id, code: "same.check", thing: "task/" + origTask.id }
  });
  const tr = hub.tables.trouble.first("WHERE task = ? AND class = 'test'", origTask.id);
  assert.ok(tr.helper, "repair task created");
  const key = "trouble " + tr.id;

  // Complete and independently verify helper repair
  move(hub, tr.helper, "doing", "lead", { owner: "fixer" });
  handIn(hub, tr.helper, "fixer", { note: "Fixed header parsing." });
  const msgsBefore = hub.tables.message.count();
  judge(hub, tr.helper, true, { name: "lead", role: "lead" }, "Independently verified fix.");

  const watched = hub.tables.trouble.get(tr.id);
  assert.equal(watched.state, "watched", "verified helper repair must enter watched, not helped");
  assert.equal(watched.due, getNow() + WATCH_LEAST);

  // On clean expiry, MUST close to solved (how="repair") and NEVER falsely escalate
  await advanceTo(key);
  const closed = hub.tables.trouble.get(tr.id);
  assert.equal(closed.state, "solved");
  assert.equal(closed.how, "repair");
  assert.equal(hub.tables.message.count(), msgsBefore, "zero false-escalation messages to coordinator");
});

test("OPS-06 24h idle->owner rule never auto-solves without verification proof, and advances to 3g watch if proof arrives before 24h", async t => {
  const { hub, advanceTo, getNow, stepTime } = harness(t);

  // Case A: 24h passes with no verification opportunity -> hands to owner (state:"human"), NOT solved
  const tA = take(hub, {
    kind: "trouble.reported", level: 2, class: "test", code: "shaky",
    thing: "check/idle-a", zone: "core", by: "hub", text: "Shaky check A"
  }).trouble;
  watch(hub, hub.tables.trouble.get(tA.id), null, "repair", { awaitProof: true });
  const rowA = hub.tables.trouble.get(tA.id);
  assert.equal(rowA.state, "watched");
  assert.equal(rowA.due, getNow() + WATCH_IDLE_MAX, "24h idle deadline");
  await advanceTo("trouble " + tA.id);
  const afterA = hub.tables.trouble.get(tA.id);
  assert.equal(afterA.state, "human", "must ask owner after 24h idle, never auto-solve");
  assert.equal(afterA.solved, null);
  assert.ok(afterA.notice, "owner decision notice raised");

  // Case B: proof arrives within 24h -> transitions to normal watch window, then closes solved
  const taskB = addTask(hub, { zone: "core", title: "Land B", state: "doing" }, "user");
  const evB = hub.emit("repo.failed", {
    ref: "task/" + taskB.id, zone: "core", by: "hub", level: 2,
    class: "repository", code: "locked", thing: "repo/core",
    text: "Index lock", data: { task: taskB.id, code: "locked", thing: "repo/core" }
  });
  const tB = hub.tables.trouble.get(evB.trouble);
  watch(hub, tB, null, "repair", { awaitProof: true });
  assert.equal(hub.tables.trouble.get(tB.id).due, getNow() + WATCH_IDLE_MAX);
  stepTime(2 * HOUR);
  hub.emit("repo.landed", { ref: "task/" + taskB.id, zone: "core", by: "hub", level: 0 });
  const afterProofB = hub.tables.trouble.get(tB.id);
  assert.equal(afterProofB.state, "watched");
  assert.equal(afterProofB.due, getNow() + WATCH_LEAST, "real proof switches from 24h idle wait to 3g watch window");
  await advanceTo("trouble " + tB.id);
  assert.equal(hub.tables.trouble.get(tB.id).state, "solved");
});

test("OPS-05 session.still excludes running own test / waiting for answer, and interrupt() appends stop to running shift", async t => {
  const { hub, laterTimers, getNow, stepTime } = harness(t);
  const s = person(hub, "tester", { zone: "core", origin: "hub", state: "working", shift: 1, harness: "play", moved: getNow() });
  // Own test currently running -> care() timer must NOT emit session.still
  hub.tables.run.add({ at: getNow(), command: "npm test", machine: "here", weight: 1, zone: "core", session: s.name, state: "running" });
  hub.modules.session.care(hub, s.name);
  const tm = laterTimers.get("session " + s.name + " still");
  assert.ok(tm);
  stepTime(20 * MINUTE);
  tm.fn();
  assert.equal(hub.events.count("kind = 'session.still' AND ref = ?", "session/" + s.name), 0, "running own test is not still");

  // interrupt() appends { do: "stop" } on a live running shift in prompt phase
  hub.store.run(
    "INSERT INTO shift(session,n,kind,state,request,harness,writer,pid,wire,outbox,began,opened) VALUES(?,1,'program','running','{}','play',?,99998,?,'[]',?,?)",
    s.name, s.name, JSON.stringify({ v: 1, phase: "prompt", id: 2, sessionId: "s-1" }), getNow(), getNow()
  );
  const ordered = [];
  const origOrder = hub.order.bind(hub);
  hub.order = (kind, opts) => { ordered.push(kind); return origOrder(kind, opts); };
  assert.equal(hub.modules.session.interrupt(hub, s.name), true);
  assert.ok(ordered.includes("session.flush"), "interrupt must queue flush of stop packet");
  const shiftRow = hub.store.get("SELECT outbox FROM shift WHERE session = ? AND n = 1", s.name);
  assert.ok(JSON.parse(shiftRow.outbox).some(p => p.do === "stop" || p.lines?.some(l => l.includes("cancel"))), "stop control written to outbox");
});

test("OPS-06 run.passed, task.done on original test trouble, and trouble.fix all use watch() with real 3g intervals", async t => {
  const { hub, advanceTo, getNow, stepTime } = harness(t);
  const admin = { name: "user", role: "user", zone: "core", proof: "terminal", person: "user", trust: "own", json: true };

  // 1. task.done on original task.held test trouble -> watched -> clean expiry -> solved
  const t1 = addTask(hub, { zone: "core", title: "Verify rule", state: "doing" }, "user");
  hub.emit("task.held", {
    ref: "task/" + t1.id, zone: "core", by: "hub", level: 2,
    class: "test", code: "shaky", thing: "task/" + t1.id, text: "Flaky check",
    data: { task: t1.id, code: "shaky", thing: "task/" + t1.id }
  });
  const tr1 = hub.tables.trouble.first("WHERE task = ? AND class = 'test'", t1.id);
  stepTime(2 * HOUR);
  hub.emit("task.held", {
    ref: "task/" + t1.id, zone: "core", by: "hub", level: 2,
    class: "test", code: "shaky", thing: "task/" + t1.id, text: "Flaky check again",
    data: { task: t1.id, code: "shaky", thing: "task/" + t1.id }
  });
  hub.emit("task.done", { ref: "task/" + t1.id, zone: "core", by: "hub", level: 0, data: { task: t1.id } });
  const w1 = hub.tables.trouble.get(tr1.id);
  assert.equal(w1.state, "watched");
  assert.equal(w1.due, getNow() + 6 * HOUR, "3 * 2h = 6h watch window");
  await advanceTo("trouble " + tr1.id);
  assert.equal(hub.tables.trouble.get(tr1.id).state, "solved");

  // 1b. run.passed (by hub) -> watched with 3g window -> clean expiry -> solved
  const tRun = addTask(hub, { zone: "core", title: "Check run", state: "doing" }, "user");
  hub.emit("run.failed", {
    ref: "run/101", zone: "core", by: "hub", level: 2, class: "test", code: "same.check",
    text: "Run failed", data: { task: tRun.id, check: "chk-1", code: "same.check" }
  });
  const trRun = hub.tables.trouble.first("WHERE task = ? AND class = 'test'", tRun.id);
  stepTime(30 * MINUTE);
  hub.emit("run.failed", {
    ref: "run/102", zone: "core", by: "hub", level: 2, class: "test", code: "same.check",
    text: "Run failed again", data: { task: tRun.id, check: "chk-1", code: "same.check" }
  });
  hub.emit("run.passed", {
    ref: "run/103", zone: "core", by: "hub", level: 0, data: { task: tRun.id, check: "chk-1" }
  });
  const wRun = hub.tables.trouble.get(trRun.id);
  assert.equal(wRun.state, "watched");
  assert.equal(wRun.due, getNow() + 90 * MINUTE, "3 * 30m = 90m watch window");
  await advanceTo("trouble " + trRun.id);
  assert.equal(hub.tables.trouble.get(trRun.id).state, "solved");

  // 2. trouble.fix uses real episodeIntervals (not []) -> 1h gap => 3h watch window
  const t2 = addTask(hub, { zone: "core", title: "Fix check", state: "doing" }, "user");
  const rFail = hub.tables.run.add({ at: getNow(), command: "node test.mjs", machine: "here", weight: 1, task: t2.id, zone: "core", session: "fixer2", state: "failed", code: 1, seconds: 0.1 });
  const fixTr = take(hub, {
    kind: "trouble.reported", level: 2, class: "test", code: "same.check",
    thing: "check/c2", ref: "task/" + t2.id, zone: "core", by: "hub", text: "Check failed once",
    data: { task: t2.id }
  }).trouble;
  stepTime(1 * HOUR);
  take(hub, {
    kind: "trouble.reported", level: 2, class: "test", code: "same.check",
    thing: "check/c2", ref: "task/" + t2.id, zone: "core", by: "hub", text: "Check failed twice",
    data: { task: t2.id }
  });
  const rPass = hub.tables.run.add({ at: getNow() + 1000, command: "node test.mjs", machine: "here", weight: 1, task: t2.id, zone: "core", session: "fixer2", state: "passed", code: 0, seconds: 0.1 });
  assert.ok(rFail && rPass);
  const fixed = await hub.do("trouble.fix", { args: { id: String(fixTr.id), how: "Patched check", run: "R" + rPass } }, admin);
  assert.equal(fixed.state, "watched");
  assert.equal(fixed.due, getNow() + 3 * HOUR, "trouble.fix must use real 3 * 1h = 3h watch window");
});

test("OPS-06 watchWindow upper cap 7d enforced on wide episode gaps", async t => {
  const { hub, getNow, stepTime } = harness(t);
  const w = person(hub, "wide", { zone: "core", state: "waiting" });
  const ref = "session/" + w.name;
  const emit = () => hub.emit("session.waiting", {
    ref, zone: "core", by: w.name, level: 2,
    class: "provider", code: "overloaded", thing: "provider/wide@here",
    text: "Overloaded", data: { who: w.name, sent: "no", code: "overloaded", thing: "provider/wide@here" }
  });
  emit();
  const tr = hub.tables.trouble.first("WHERE session = ?", w.name);
  stepTime(4 * DAY);
  emit();
  hub.emit("session.progress", { ref, zone: "core", by: w.name, data: { who: w.name, progress: true } });
  const watched = hub.tables.trouble.get(tr.id);
  assert.equal(watched.state, "watched");
  assert.equal(watched.due, getNow() + WATCH_MOST, "3 * 4d = 12d capped at 7d");
});

test("OPS-05 fast models keep a 3-minute stillness floor and active swarm wait never triggers session.still", async t => {
  const { hub, laterTimers, getNow, stepTime } = harness(t);
  assert.equal(stillThreshold([1500, 2000, 1200], 15 * MINUTE), 3 * MINUTE, "fast steps keep 3-minute floor");
  const c = person(hub, "coord-wait", { zone: "core", origin: "hub", state: "working", shift: 1, moved: getNow(), step: "swarm wait --timeout 60" });
  hub.live.waitingSessions = new Map([[c.name, 1]]);
  hub.modules.session.care(hub, c.name);
  const tm = laterTimers.get("session " + c.name + " still");
  assert.ok(tm);
  stepTime(20 * MINUTE);
  tm.fn();
  assert.equal(hub.events.count("kind = 'session.still' AND ref = ?", "session/" + c.name), 0, "swarm wait must not emit session.still");
});
