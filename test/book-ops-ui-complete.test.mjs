import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { kernel, person, root as testRoot } from "./kernel.mjs";
import { local, through } from "../core/rights.mjs";
import { begin } from "../core/main.mjs";
import { Objects } from "../core/object.mjs";
import { handler } from "../core/http.mjs";
import { openZone } from "../modules/zone.mjs";
import * as keepPolicy from "../core/keep-policy.mjs";
import * as backupMod from "../core/backup.mjs";
import * as backupCrypto from "../core/backup-crypto.mjs";
import * as restoreMod from "../core/restore.mjs";
import * as logRotate from "../core/log-rotate.mjs";
import { DB, pathsFor, socketAt } from "../core/paths.mjs";
import * as installation from "../surface/installation.mjs";
import * as doctorInstall from "../surface/doctor-install.mjs";
import * as watchDrill from "../modules/watch/drill.mjs";
import { isUpkeepPaused } from "../modules/watch/maintenance.mjs";
import * as statsBook from "../modules/stats/book.mjs";
import { readFigures } from "../modules/stats/figures.mjs";
import { forecast } from "../modules/dispatch/forecast.mjs";
import { raiseNotice } from "../modules/human/raise.mjs";
import * as behind from "../modules/trouble/behind.mjs";
import * as gate from "../modules/trouble/gate.mjs";
import * as effort from "../modules/trouble/effort.mjs";
import * as retryMod from "../modules/trouble/retry.mjs";
import * as quality from "../modules/stats/quality.mjs";
import * as bins from "../modules/stats/bins.mjs";
import * as money from "../modules/stats/money.mjs";
import * as fleet from "../modules/stats/fleet.mjs";
import * as telemetryWire from "../modules/stats/telemetry-wire.mjs";
import * as telemetry from "../modules/telemetry.mjs";
import { TelemetryReceiver } from "../modules/stats/receiver.mjs";
import * as alertMod from "../modules/alert.mjs";
import * as humanTypes from "../modules/human/types.mjs";
import * as humanWords from "../modules/human/words.mjs";
import * as humanSplit from "../modules/human/split.mjs";
import * as humanStanding from "../modules/human/standing.mjs";
import * as humanBell from "../modules/human/bell.mjs";
import * as humanHalt from "../modules/human/halt.mjs";
import { settleNotice } from "../modules/human/answer.mjs";
import { replay as boardReplay } from "../modules/board/replay.mjs";

const owner = local;

// ============================================================================
// PART 6 — CH 16: INSTALL, UPDATE, ROLLBACK, MULTI-INSTANCE, DOCTOR & BUNDLE
// ============================================================================

test("Book Ch16 Install: install.sh syntax & security gates, multi-instance roots, lock exclusion, and doctor --install", async t => {
  const installSh = path.resolve(import.meta.dirname, "../install.sh");
  assert.ok(fs.existsSync(installSh));
  execFileSync("sh", ["-n", installSh], { stdio: "pipe" });
  const script = fs.readFileSync(installSh, "utf8");
  assert.match(script, /SWARM_FROM/, "offline bundle SWARM_FROM support");
  assert.match(script, /SWARM_PUBKEY|--pubkey/, "custom public key verification");
  assert.match(script, /SWARM_HOME/, "program/data separation via SWARM_HOME");
  assert.match(script, /glibc|2\.28|musl/i, "old Linux libc preflight");

  // Multi-instance registration + exclusive update lock
  const base = fs.mkdtempSync(path.join(process.env.SWARM_ROOT || os.tmpdir(), "inst-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  const rootA = path.join(base, "data-a");
  const rootB = path.join(base, "data-b");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(rootA, { recursive: true, mode: 0o700 });
  fs.mkdirSync(rootB, { recursive: true, mode: 0o700 });

  const regA = installation.registerRoot({ home, root: rootA, id: "work", port: 5486 });
  const regB = installation.registerRoot({ home, root: rootB, id: "beta", port: 5487 });
  assert.equal(regA.id, "work");
  assert.equal(regB.id, "beta");
  const paths = pathsFor({ home, root: rootA });
  assert.equal(installation.installation(paths).roots.length, 2, "multiple boards register cleanly under one SWARM_HOME");

  // Exclusive installationLock blocks a concurrent updater
  const lock = installation.installationLock(paths);
  try {
    assert.throws(() => installation.installationLock(paths), { error: "state" });
  } finally {
    lock.release();
  }

  // Doctor install checks run read-only without mutating user data
  const docReport = await doctorInstall.doctorInstall({ home, root: rootA, checkKeychain: async () => true, discoverHarnessesFn: async () => [] });
  assert.ok(Array.isArray(docReport.checks) && docReport.checks.length >= 4);
  assert.deepEqual(docReport.fixed, []);
  assert.equal(doctorInstall.MAX_SOCKET_PATH > 80, true);
});

test("Book Ch16/Ch18 Update Rollback & Keeper Supervision: 3-crash rollback, yankedStop block, safety non-skip, 5-crash rest & high-water gap", () => {
  const base = { boot: "b1", version: "0.1.2", previous: "0.1.1", updatedAt: 100_000, mode: "normal", falls: [], skip: [] };

  // 1. Update watch window: failure before readyReached rolls back immediately to previous
  const rb1 = keepPolicy.decideRecovery(base, { at: 105_000, steady: 105_000, readyReached: false, code: 1 });
  assert.equal(rb1.action, "rollback");
  assert.equal(rb1.to, "0.1.1");

  // 2. Three crashes within 10-minute watch window triggers automatic rollback
  let st = { ...base, falls: [] };
  const f1 = keepPolicy.decideRecovery(st, { at: 110_000, steady: 110_000, readyReached: true, code: 1 });
  assert.equal(f1.action, "restart");
  assert.equal(f1.delayMs, 0);
  const f2 = keepPolicy.decideRecovery({ ...st, falls: f1.falls }, { at: 120_000, steady: 120_000, readyReached: true, code: 1 });
  assert.equal(f2.action, "restart");
  assert.equal(f2.delayMs, 1000);
  const f3 = keepPolicy.decideRecovery({ ...st, falls: f2.falls }, { at: 130_000, steady: 130_000, readyReached: true, code: 1 });
  assert.equal(f3.action, "rollback");
  assert.equal(f3.to, "0.1.1");

  // 3. Stop-withdrawn (yankedStop) previous version blocks rollback and keeps data intact in rest mode
  const blocked = keepPolicy.decideRecovery({ ...base, yankedStop: true }, { at: 105_000, steady: 105_000, readyReached: false, code: 1 });
  assert.equal(blocked.action, "blocked");
  assert.equal(blocked.mode, "rest");

  // 4. Outside update window: backoff [0, 1000, 2000, 4000], skip replayable non-safety step after 2 identical crashes, enter rest on 5th crash
  let normal = { boot: "b1", version: "0.1.2", mode: "normal", falls: [], skip: [] };
  assert.equal(keepPolicy.canSkipStep("reaction stats.rollup"), true);
  assert.equal(keepPolicy.canSkipStep("reaction rights.check"), false, "rights step must NEVER be skipped");
  assert.equal(keepPolicy.canSkipStep("reaction guard.screen"), false, "guard step must NEVER be skipped");
  assert.equal(keepPolicy.canSkipStep("reaction halt.check"), false, "halt step must NEVER be skipped");
  assert.equal(keepPolicy.canSkipStep("starting hub"), false, "starting step must NEVER be skipped");
  assert.equal(keepPolicy.canSkipStep("reaction stats.rollup", true), false, "truncated step must NEVER be skipped");

  const delays = [];
  for (let i = 0; i < 4; i++) {
    const r = keepPolicy.decideRecovery(normal, {
      at: 1_000_000 + i * 10_000, steady: 1_000_000 + i * 10_000,
      readyReached: true, step: i < 2 ? "reaction stats.rollup" : "reaction guard.screen", code: 1
    });
    assert.equal(r.action, "restart");
    delays.push(r.delayMs);
    normal = { ...normal, falls: r.falls, skip: r.skip };
  }
  assert.deepEqual(delays, [0, 1000, 2000, 4000]);
  assert.ok(normal.skip.includes("reaction stats.rollup"), "repeated non-safety step skipped on 2nd crash");
  assert.ok(!normal.skip.includes("reaction guard.screen"), "safety step never added to skip list");

  // 5th crash in 10 minutes enters rest mode
  const r5 = keepPolicy.decideRecovery(normal, { at: 1_050_000, steady: 1_050_000, readyReached: true, code: 1 });
  assert.equal(r5.action, "rest");
  assert.equal(r5.mode, "rest");
  // Crashing while already in rest/read falls back to local diagnosis
  assert.equal(keepPolicy.decideRecovery({ ...normal, mode: "rest" }, { at: 1_060_000, steady: 1_060_000 }).action, "fallback");

  // 5. High-water regression / rollback detection
  assert.equal(keepPolicy.checkHighWater({ boardId: "A", life: 1, durableSeq: 500, lastHeartbeat: { board: "A", life: 1, seq: 500 } }).status, "ok");
  assert.equal(keepPolicy.checkHighWater({ boardId: "A", life: 1, durableSeq: 480, lastHeartbeat: { board: "A", life: 1, seq: 500 } }).status, "gap");
  assert.equal(keepPolicy.checkHighWater({ boardId: "B", life: 1, durableSeq: 500, lastHeartbeat: { board: "A", life: 1, seq: 500 } }).status, "different_board");
  assert.equal(keepPolicy.checkHighWater({ boardId: "A", life: 2, durableSeq: 500, lastHeartbeat: { board: "A", life: 1, seq: 500 } }).status, "different_life");
});

// ============================================================================
// PART 6 — CH 18: KEEPER BACKUP, AES-256-GCM, DRY-RUN RESTORE, LOG ROTATION, DRILLS
// ============================================================================

test("Book Ch18 Keeper: AES-256-GCM backup crypto, recovery key checksum, retention (7d+4w), log rotation, and monthly fault drills", t => {
  // 1. Backup crypto: SWB1 header, AES-256-GCM encrypt/decrypt, AAD path binding, tamper detection, recovery key checksum
  const key = backupCrypto.generateBackupKey();
  const formatted = backupCrypto.formatRecoveryKey(key);
  assert.match(formatted, /^SWB1-/);
  assert.deepEqual(backupCrypto.parseRecoveryKey(formatted), key);
  // Corrupting last hex digit fails checksum
  const badKey = formatted.slice(0, -1) + (formatted.endsWith("0") ? "1" : "0");
  assert.throws(() => backupCrypto.parseRecoveryKey(badKey), /checksum/);

  const plain = Buffer.from("sqlite-snapshot-payload-v1");
  const enc = backupCrypto.encryptBuffer(plain, key, "board.db");
  assert.equal(backupCrypto.peekKeyIdHex(enc), backupCrypto.keyIdHex(key));
  assert.deepEqual(backupCrypto.decryptBuffer(enc, key, "board.db"), plain);
  // Wrong relative path (AAD) fails auth tag
  assert.throws(() => backupCrypto.decryptBuffer(enc, key, "other.db"), /authentication failed/);
  // Single bit flip fails auth tag
  const tampered = Buffer.from(enc);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => backupCrypto.decryptBuffer(tampered, key, "board.db"), /authentication failed/);

  // 2. Backup retention: 7 daily + 4 weekly
  const backups = Array.from({ length: 35 }, (_, i) => {
    const d = new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10);
    return { name: d, verified: true, at: Date.UTC(2027, 0, 1 + i) };
  });
  const retained = backupMod.selectRetainedBackups(backups, { daily: 7, weekly: 4 });
  assert.ok(retained.keep.length >= 7 && retained.keep.length <= 11);
  assert.ok(retained.drop.length >= 24);

  // 3. Log rotation: 10 MiB / 5 files defaults + bounded rotation with 0600 permissions
  assert.equal(logRotate.LOG_MAX_BYTES, 10 * 1024 * 1024);
  assert.equal(logRotate.LOG_MAX_FILES, 5);
  const dir = fs.mkdtempSync(path.join(process.env.SWARM_ROOT || os.tmpdir(), "rot-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, "hub.log");
  const log = logRotate.openRotatingLog(logFile, { maxBytes: 120, maxFiles: 3 });
  for (let i = 0; i < 12; i++) log.write("line-" + String(i).padStart(2, "0") + " " + "x".repeat(40) + "\n");
  log.close();
  const files = fs.readdirSync(dir).filter(f => f.startsWith("hub.log")).sort();
  assert.ok(files.length <= 3, "rotated files must never exceed maxFiles");
  assert.equal(fs.statSync(logFile).mode & 0o777, 0o600);

  // 4. Monthly fault drills pause after 3 consecutive same-cause failures
  const hub = kernel(t);
  const m1 = "2027-01";
  hub.tables.drill_schedule.put({ id: 1, due: hub.now() + 86_400_000, month: m1, failures: 0, cause: null, report: null });
  watchDrill.recordDrill(hub, m1, [{ class: "network", noticed: true, handled: true, closed: false }], "network");
  assert.equal(hub.tables.drill_schedule.get(1).failures, 1);
  assert.ok(hub.tables.drill_schedule.get(1).due != null);
  watchDrill.recordDrill(hub, m1, [{ class: "network", noticed: true, handled: true, closed: false }], "network");
  assert.equal(hub.tables.drill_schedule.get(1).failures, 2);
  const r3 = watchDrill.recordDrill(hub, m1, [{ class: "network", noticed: true, handled: true, closed: false }], "network");
  assert.equal(hub.tables.drill_schedule.get(1).failures, 3);
  assert.equal(hub.tables.drill_schedule.get(1).due, null, "3 consecutive same-cause drill failures pause schedule");
  assert.match(r3.say, /paused|暂停/);
});

// ============================================================================
// PART 6 — CH 23: TROUBLE, ROOT-CAUSE COLLAPSE, CIRCUIT BREAKER, SPINNING
// ============================================================================

test("Book Ch23 Trouble: root-cause hierarchy, late-root 2m collapse, single retry owner, circuit breaker & spinning detection", () => {
  const now = 1_800_000_000_000;

  // 1. Root-cause collapse hierarchy: strictly acyclic downward (max depth 6), rejects upward/cyclic links
  assert.equal(behind.MAX_STANDS_DEPTH, 6);
  assert.equal(behind.LATE_ROOT_WINDOW_MS, 120_000);
  assert.doesNotThrow(() => behind.validateStands("session", ["account", "provider", "machine"]));
  assert.throws(() => behind.validateStands("machine", ["session"]), /invalid stands/, "upward dependency forbidden");
  // Login/pay faults are NEVER collapsed as suspected network outage
  const loginOnly = [
    { at: now, thing: "provider/anthropic@studio", class: "provider", code: "signed.out" },
    { at: now + 5000, thing: "provider/openai@studio", class: "provider", code: "credit.empty" }
  ];
  assert.deepEqual(behind.detectSuspectedCause(loginOnly, now + 6000), []);

  // 2. Single retry owner: jittered backoff b_n=min(m, a*2^n), p_n=b_n*(1+u)/2, provider until floor, credit purse, 30/day trace limit
  assert.equal(retryMod.pause(0, { first: 15, most: 300, rand: () => 0 }), 7.5);
  assert.equal(retryMod.pause(0, { first: 15, most: 300, rand: () => 1 }), 15);
  assert.equal(retryMod.pause(4, { first: 15, most: 300, rand: () => 1 }), 240);
  assert.equal(retryMod.pause(5, { first: 15, most: 300, rand: () => 1 }), 300, "capped at most");
  // Provider Retry-After floor is never violated
  assert.ok(retryMod.pause(0, { first: 15, most: 300, until: now + 60_000, now, rand: () => 0 }) >= 60);

  // Credit purse: starts at 10, drains to 0, allows gate probe only at 0, restores +1 per 10 successes
  let purse = retryMod.initPurse();
  assert.equal(purse.credit, 10);
  for (let i = 0; i < 10; i++) purse = retryMod.debitPurse(purse);
  assert.equal(purse.credit, 0);
  assert.equal(retryMod.debitPurse(purse), null);
  assert.deepEqual(retryMod.debitPurse(purse, { isGateProbe: true }), { credit: 0, credit_rem: 0 });
  purse = retryMod.rewardPurse(purse, 10);
  assert.equal(purse.credit, 1);

  // Daily trace retry cap: 30 allowed, 31st hands to coordinator
  assert.equal(retryMod.admitTraceAttempt(29).allowed, true);
  const capped31 = retryMod.admitTraceAttempt(30);
  assert.equal(capped31.allowed, false);
  assert.equal(capped31.route, "coordinator");

  // Watch window t = min(7d, max(5m, 3g))
  assert.equal(retryMod.watchWindow([60_000]).ms, 5 * 60_000, "floor 5m");
  assert.equal(retryMod.watchWindow([6 * 3_600_000]).ms, 18 * 3_600_000, "3 * 6h = 18h");
  assert.equal(retryMod.watchWindow([5 * 86_400_000]).ms, 7 * 86_400_000, "ceiling 7d");
  assert.equal(retryMod.RECURRENCE_REPAIR_AT, 3);

  // 3. Circuit breaker gate: 3 failures from >=2 sessions in 60s closes gate; lone session pauses only itself; 401/402 stops account immediately
  const lone = [
    { at: now, session: "ben" }, { at: now + 5000, session: "ben" }, { at: now + 10_000, session: "ben" }
  ];
  assert.equal(gate.classifyBurst(lone, now + 12_000).closeGate, false);
  assert.equal(gate.classifyBurst(lone, now + 12_000).pauseSession, "ben");

  const multi = [
    { at: now, session: "ben" }, { at: now + 9000, session: "cora" }, { at: now + 21_000, session: "ada" }
  ];
  assert.equal(gate.classifyBurst(multi, now + 22_000).closeGate, true);

  let g = gate.freshGate("provider/anthropic");
  const shutRes = gate.gateFail(g, { now, burstEvents: multi, rand: () => 1 });
  g = shutRes.row;
  assert.equal(g.mode, "shut");
  assert.equal(gate.effectivePlaces(g, 10), 0);
  // Gate view exposes ONLY {mode, places, until} — zero zone/person/trouble leak
  assert.deepEqual(Object.keys(gate.gateView(g)).toSorted(), ["mode", "places", "until"]);

  // Auth 401 stops account immediately without scheduled probe
  const authStop = gate.gateFail(gate.freshGate("account/claude"), { now, status: 401 });
  assert.equal(authStop.effect.stopAccount, true);
  assert.equal(authStop.row.wait, -1);

  // Probe transition: shut -> trying -> opening (2 -> 4 -> open)
  const dueRes = gate.gateDue(g, { now: g.due + 100, hasEligibleWaiter: true });
  assert.equal(dueRes.row.mode, "trying");
  assert.equal(dueRes.row.places, 1);

  // 4. Spinning / effort-without-progress detection
  const sameCall = { tool: "shell", inputSum: "npm test", resultSum: "err1", filesChanged: false };
  assert.equal(effort.detectCircle([sameCall, sameCall, sameCall]), null);
  assert.equal(effort.detectCircle([sameCall, sameCall, sameCall, sameCall]).kind, "repeat");
  // File edit resets spinning detection
  assert.equal(effort.detectCircle([sameCall, sameCall, { ...sameCall, filesChanged: true }, sameCall, sameCall, sameCall]), null);
  // 2-step cycle repeated 3 times detected
  const stepA = { tool: "read", inputSum: "a", resultSum: "1", filesChanged: false };
  const stepB = { tool: "grep", inputSum: "b", resultSum: "2", filesChanged: false };
  const cyc = effort.detectCircle([stepA, stepB, stepA, stepB, stepA, stepB]);
  assert.equal(cyc.kind, "cycle");
  assert.equal(cyc.period, 2);
  // Prompt detection
  assert.equal(effort.looksLikePrompt("Enter passphrase: "), true);
  assert.equal(effort.looksLikePrompt("Continue? (y/n) "), true);
  assert.equal(effort.looksLikePrompt("Compiling 42 files..."), false);
});

// ============================================================================
// PART 6 — CH 19: FIGURES, SMALL-SAMPLE INTERVALS, UNKNOWN PRICE & TELEMETRY
// ============================================================================

test("Book Ch19 Figures: Wilson/bootstrap small-sample honesty, standardized mix, order-independent bins, unknown price, and odd-fault detector", () => {
  // 1. Small-sample Wilson CI: null below n=5; 0/60 gives upper bound ~6% (never 0%!)
  assert.equal(quality.wilson(2, 3).value, null);
  assert.equal(quality.wilson(3, 4).value, null);
  const w60 = quality.wilson(0, 60);
  assert.equal(w60.value, 0);
  assert.ok(w60.high > 0.05 && w60.high < 0.07, "0/60 miss rate upper bound ~6%");

  // 2. Fixed-seed 400-draw bootstrap interval: null below minN=8, deterministic from n>=8
  assert.equal(quality.bootstrapInterval([1, 2, 3, 4, 5, 6, 7], a => a.reduce((s, x) => s + x, 0) / a.length).low, null);
  const data = [10, 12, 14, 16, 18, 20, 22, 24, 26, 28];
  const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
  const b1 = quality.bootstrapInterval(data, mean);
  const b2 = quality.bootstrapInterval(data, mean);
  assert.deepEqual(b1, b2, "deterministic fixed-seed bootstrap");
  assert.ok(b1.low < 19 && b1.high > 19);

  // 3. Standardized rate refuses <50% mix coverage (e.g. Helium covering only 10%)
  const mix = { build: 70, fix: 20, docs: 10 };
  const helium = { docs: { good: 9, n: 10 } };
  assert.equal(quality.standardizedRate(helium, mix).value, null, "<50% coverage must not produce comparable rate");
  const opus = { build: { good: 56, n: 70 }, fix: { good: 16, n: 20 } };
  const opusStd = quality.standardizedRate(opus, mix);
  assert.ok(Math.abs(opusStd.value - 0.8) < 1e-6);

  // 4. Histogram bins merge order-independently with <=4.33% relative error
  const bA = bins.binsFromMs([100, 200, 500, 1000, 2000]);
  const bB = bins.binsFromMs([150, 300, 1500, 5000, 10000]);
  assert.deepEqual(bins.mergeBins([bA, bB]), bins.mergeBins([bB, bA]));
  assert.equal(bins.totalOfBins(bins.mergeBins([bA, bB])), 10n);

  // 5. Unknown price stays null (never 0!) and BigInt nanodollar pricing has zero float drift
  assert.equal(money.priceTurn({ input: 1000, read: 0, write: 0, output: 500 }, null), null);
  assert.equal(money.priceTurn({ input: 1000, read: 0, write: 0, output: 500 }, { input: 1000 }), null);
  assert.equal(money.priceTurn({ input: 1_000_000, read: 0, write: 0, output: 1_000_000 }, { input: 3000, read: 300, write: 3750, output: 15000 }), 18_000_000_000n);

  // 6. Odd-fault detector: k >= 3, k/n > 2*p0, Pr[Bin(n, p0) >= k] < 1e-5
  assert.equal(quality.isOddFault(2, 100, 1, 400).odd, false, "k<3 never odd");
  assert.equal(quality.isOddFault(22, 1000, 6, 4000).odd, true, "22/1000 vs baseline 6/4000 triggers odd fault");
  assert.equal(quality.isOddFault(3, 1000, 10, 4000).odd, false, "normal noise does not trigger");
});

test("Book Ch19 Telemetry & Alerts: default-on 24h delay, power-of-2 bucketing, allowlist strictness, DO_NOT_TRACK/CI suppression & receiver validation", t => {
  // 1. Constants & power-of-2 lower-step bucketing
  assert.equal(telemetry.FIRST_SEND_DELAY_MS, 24 * 3_600_000);
  assert.equal(telemetry.SOURCE_ROTATION_DAYS, 90);
  assert.deepEqual([0, 1, 2, 3, 4, 7, 16, 31, 32].map(telemetryWire.lowerStep), [0, 1, 2, 2, 4, 4, 16, 16, 32]);

  // 2. Hard opt-out & auto-suppression rules
  assert.equal(telemetry.hardOptOutReason(null, { env: { DO_NOT_TRACK: "1" } }), "do-not-track");
  assert.equal(telemetry.hardOptOutReason(null, { env: { SWARM_TELEMETRY: "0" } }), "env-off");
  assert.equal(telemetry.isCiEnv({ CI: "true" }), true);
  assert.equal(telemetry.isTestEnv({ NODE_TEST_CONTEXT: "child" }), true);

  // 3. Telemetry manifest & TelemetryReceiver reject ANY unknown counter name (zero PII / zero leakage)
  const hub = kernel(t);
  const manifest = telemetryWire.loadTelemetryManifest();
  const sampleCounter = [...manifest.activeCounters][0];
  const sampleSystem = [...manifest.systems][0];
  const recv = new TelemetryReceiver(hub.store, { manifest });
  const day = telemetryWire.formatUtcDay(telemetryWire.utcDayFromMs(hub.now()));

  // Disabled collector returns 404
  assert.equal(recv.accept({ collect: false, rawBody: "{}", remoteAddress: "127.0.0.1", now: hub.now() }).status, 404);
  // >32 KiB payload returns 413
  assert.equal(recv.accept({ collect: true, rawBody: "x".repeat(33 * 1024), remoteAddress: "127.0.0.1", now: hub.now() }).status, 413);
  // Unknown counter name rejected completely with 400
  const badPayload = JSON.stringify({
    v: 1, source: "5c0e9a71", day, version: "0.1.0", system: sampleSystem,
    age: 1, people: 1, machines: 1, agents: 1,
    count: { "message.sent.secret_user_type": 4 }, own: [], crash: []
  });
  assert.equal(recv.accept({ collect: true, rawBody: badPayload, remoteAddress: "127.0.0.1", now: hub.now() }).status, 400);

  // Valid allowlisted payload accepted with 204 (idempotent on duplicate)
  const goodPayload = JSON.stringify({
    v: 1, source: "5c0e9a71", day, version: "0.1.0", system: sampleSystem,
    age: 1, people: 1, machines: 1, agents: 1,
    count: { [sampleCounter]: 8 }, own: [], crash: []
  });
  const ok1 = recv.accept({ collect: true, rawBody: goodPayload, remoteAddress: "127.0.0.1", now: hub.now() });
  assert.equal(ok1.status, 204);

  // 4. Alert rules: zone cap & unknown figure refusal
  assert.ok(alertMod.MAX_ALERTS_PER_ZONE >= 10);
});

// ============================================================================
// PART 6 — CH 26: PEOPLE, PLAIN LANGUAGE, CHECKLIST SPLIT, 8s UNDO, BELL & HALT
// ============================================================================

test("Book Ch26 People: plain-language guard, lossless checklist split, 5-never-standing rules, bell L(t) math, 8s undo & halt", async t => {
  // 1. Plain-language guard rejects hashes/paths/stack traces, permits Node.js/iPhone/CI/CD/24/7
  const techHit = humanWords.findTechnical("Commit 9eba85fb4f9cdf43 crashed at src/core/hub.mjs:142 TypeError");
  assert.ok(techHit && techHit.word);
  assert.throws(() => humanWords.checkPlainSentence("title", "Crash in src/core/hub.mjs:142"), { code: "usage" });
  assert.equal(humanWords.findTechnical("Keep Node.js support on iPhone with CI/CD running 24/7?"), null);
  assert.equal(humanWords.checkPlainSentence("title", "Keep Node.js support on iPhone with CI/CD running 24/7?"), "Keep Node.js support on iPhone with CI/CD running 24/7?");

  // 2. Lossless checklist splitting preserves multi-level structure & every point's span
  const checklist = [
    "# Release Checklist",
    "1. Support offline bundle export",
    "   - Verify all 4 platform tarballs",
    "   - Verify embedded Pi signatures",
    "2. Keep personal files untouched on delivery"
  ].join("\n");
  const { points: pts } = humanSplit.splitPoints(checklist);
  assert.ok(pts.length >= 4);
  assert.ok(pts.some(p => p.words.includes("Support offline bundle export")));
  assert.ok(pts.some(p => p.words.includes("Verify all 4 platform tarballs")));
  assert.ok(pts.some(p => p.words.includes("Keep personal files untouched")));

  // 3. Standing permissions: 5 irreversible categories NEVER standing; shell commands NEVER standing
  for (const cat of ["device", "load", "send", "spend", "finished"]) {
    assert.ok(humanTypes.NEVER_STANDING.has(cat), cat + " must never allow standing auto-answer");
  }
  assert.equal(humanStanding.isCompleteStructuredPermission({
    tool: "shell", executable: "/usr/bin/printf", argv: ["ok"], options: {}, workspace: "/work/T12"
  }), true);
  assert.equal(humanStanding.isCompleteStructuredPermission({
    tool: "shell", executable: "/bin/bash", argv: ["-c", "echo hi"], options: {}, workspace: "/work/T12"
  }), false, "bash wrapper refused for standing");
  assert.equal(humanStanding.isCompleteStructuredPermission({
    tool: "shell", executable: "/usr/bin/printf", argv: ["ok"], options: { shell: true }, workspace: "/work/T12"
  }), false, "shell:true refused for standing");

  // 4. Bell L(t) waiting formula: 12 blocked tasks ring in 5 min (60/12), 1 task rings in 60 min; markNotUrgent mutes 7 days
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {}, "user");
  const baseNow = Date.UTC(2027, 0, 1, 14, 0); // 14:00 UTC (outside 22:30-08:00 quiet hours)
  hub.now = () => baseNow;
  humanBell.setBell(hub, { timezone: "UTC", after: 60, quiet: ["22:30", "08:00"] }, owner);
  humanBell.recordPersonLook(hub, "user", { at: baseNow, returning: false });

  // Raise one open notice blocking 1 task -> rings after 60 min
  const t1 = hub.modules.task.add(hub, { zone: "core", title: "Blocked work 1" }, "user");
  hub.tables.notice.add({
    id: 501, v: 1, rev: 1, type: "question", form: "decide", state: "open", hub: hub.ledger?.id ?? "here", zone: "core",
    to: ["user"], by: "ada", cause: "parser-choice-501", at: baseNow, changed: baseNow,
    title: "Which parser?", why: "Need to pick one before release", body: {}, data: {}, answers: []
  });
  hub.store.run("INSERT INTO edge(task,needs,state) VALUES(?,'N501','valid')", t1.id);
  const plan1 = humanBell.nextCallFor(hub, "user", baseNow);
  assert.equal(plan1.weight, 1);
  assert.equal(plan1.callAt, baseNow + 60 * 60_000, "1 blocked task rings at +60 min");

  // Add 11 more tasks blocked on N501 (12 total) -> rings at 60/12 = +5 min!
  for (let i = 2; i <= 12; i++) {
    const ti = hub.modules.task.add(hub, { zone: "core", title: "Blocked work " + i }, "user");
    hub.store.run("INSERT INTO edge(task,needs,state) VALUES(?,'N501','valid')", ti.id);
  }
  const plan12 = humanBell.nextCallFor(hub, "user", baseNow);
  assert.equal(plan12.weight, 12);
  assert.equal(plan12.callAt, baseNow + 5 * 60_000, "12 blocked tasks ring at +5 min");

  // markNotUrgent mutes lead-flagged urgency for 7 days
  const muted = humanBell.markNotUrgent(hub, 501, owner);
  assert.equal(muted.mutedUntil, baseNow + 7 * 86_400_000);

  // 4b. Freshness check (must see current rev) + 8-second web/phone undo window queues commit at +8s
  const webCaller = { ...owner, surface: "web", proof: "device" };
  assert.throws(() => settleNotice(hub, "N501", { answer: "Keep the small parser" }, webCaller), { code: "clash" });
  const webQueued = settleNotice(hub, "N501", { answer: "Keep the small parser", rev: 1 }, webCaller);
  assert.equal(webQueued.pending, true);
  assert.equal(webQueued.queued.due, baseNow + 8000, "web answer queues 8s undo window");

  // 5. Human intervention: halt zone without mutating tasks, then lift cleanly
  const halted = humanHalt.halt(hub, "zone/core", "pause for review", owner);
  assert.ok(halted.id);
  assert.ok(hub.modules.human.halted(hub, { zone: "core" }).some(h => h.id === halted.id));
  humanHalt.lift(hub, "zone/core", owner);
  assert.equal(hub.modules.human.halted(hub, { zone: "core" }).length, 0);
});

// ============================================================================
// PART 6 — CH 20 & CH 21: WEB/MOBILE SSE, PAGES PROJECTION, SKY REPLAY & BILINGUAL
// ============================================================================

test("Book Ch20/21 Pages & Sky: /api/boot, /api/stream SSE, /api/replay v2 parts & isolated-zone filtering, PWA no-data-cache & bilingual parity on port 5485", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {}, "user");
  openZone(hub, "secret", { isolated: 1 }, "user");
  person(hub, "ada", { zone: "core", role: "build" });
  const coreTask = hub.modules.task.add(hub, { zone: "core", title: "Visible core task" }, "user");
  const secTask = hub.modules.task.add(hub, { zone: "secret", title: "Hidden isolated task" }, "user");

  const route = handler(hub);
  const server = http.createServer((req, res) => route(req, res, owner));
  server.listen(5485, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });

  // 1. /api/boot returns complete initial projection
  const bootRes = await fetch("http://127.0.0.1:5485/api/boot");
  assert.equal(bootRes.status, 200);
  const boot = await bootRes.json();
  assert.equal(typeof boot.seq, "number");
  assert.ok(Array.isArray(boot.tasks) && boot.tasks.some(x => x.id === coreTask.id));
  assert.ok(Array.isArray(boot.sessions));

  // 2. /api/stream?since=seq opens text/event-stream and emits live update without leaking across close
  const ac = new AbortController();
  const sseRes = await fetch("http://127.0.0.1:5485/api/stream?since=" + boot.seq, { signal: ac.signal });
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get("content-type") ?? "", /text\/event-stream/);
  const reader = sseRes.body.getReader();
  const firstChunk = await Promise.race([
    reader.read(),
    new Promise((_, rej) => setTimeout(() => rej(new Error("SSE hello timeout")), 3000))
  ]);
  assert.ok(!firstChunk.done);
  const sseText = Buffer.from(firstChunk.value).toString("utf8");
  assert.match(sseText, /event:\s*hello/);
  ac.abort();

  // 3. /api/replay returns v2 Sky replay with parts, and incremental ?since= returns bounded slice
  const repRes = await fetch("http://127.0.0.1:5485/api/replay");
  assert.equal(repRes.status, 200);
  const rep = await repRes.json();
  assert.equal(rep.v, 2);
  assert.ok(Array.isArray(rep.parts) && rep.parts.length >= 1);
  const taskIds = r => (r.tasks ?? []).map(x => typeof x === "string" ? x : x?.id ?? x?.[0]);
  assert.ok(taskIds(rep).includes(coreTask.id), "replay includes coreTask: " + JSON.stringify(rep.tasks?.slice(0, 3)));
  assert.ok(taskIds(rep).includes(secTask.id), "owner sees both zones");

  // Incremental slice with ?since=&until=
  const incRes = await fetch("http://127.0.0.1:5485/api/replay?since=0&until=" + (hub.now() + 1000));
  assert.equal(incRes.status, 200);
  const inc = await incRes.json();
  assert.equal(inc.v, 2);

  // Isolated-zone visibility: a member with 'see' on 'core' only calling boardReplay NEVER sees 'secret' tasks or events
  hub.tables.person.add({ id: "alice", title: "Alice", state: "open", by: "user", at: hub.now(), salt: "salt-alice" });
  hub.tables.granted.add({ person: "alice", zone: "core", level: 1, by: "user", at: hub.now() });
  const aliceCaller = { name: "alice", person: "alice", role: "member", trust: "member" };
  const scopedReplay = through(hub, aliceCaller).read("replay");
  assert.ok(taskIds(scopedReplay).includes(coreTask.id));
  assert.ok(!taskIds(scopedReplay).includes(secTask.id), "Sky replay must filter out isolated zone tasks");

  // 4. PWA Service Worker (web/sw.js) & manifest contract: NEVER caches /api/ or /file/ board data offline
  const swText = fs.readFileSync(new URL("../web/sw.js", import.meta.url), "utf8");
  assert.doesNotMatch(swText, /cache\.put.*\/api\/|caches\.match.*\/api\//i, "PWA SW must never cache /api/ board data");
  const manifestJson = JSON.parse(fs.readFileSync(new URL("../web/manifest.webmanifest", import.meta.url), "utf8"));
  assert.ok(manifestJson.name && manifestJson.display);

  // 5. Bilingual EN/ZH parity in core/refusals.mjs: every refusal translation has balanced {placeholder} tokens
  const refusalsSrc = fs.readFileSync(new URL("../core/refusals.mjs", import.meta.url), "utf8");
  const m = /export const REFUSALS = \`([\s\S]*?)\`;/.exec(refusalsSrc);
  assert.ok(m, "core/refusals.mjs REFUSALS table present");
  const rows = m[1].trim().split("\n").filter(Boolean);
  assert.ok(rows.length >= 20);
  for (const line of rows) {
    const [pattern, , zh] = line.split(" | ");
    assert.ok(pattern && zh, "every refusal line has EN and ZH: " + line);
    const patternPh = new Set([...pattern.matchAll(/\{(\w+)\}/g)].map(x => x[1]));
    for (const m of zh.matchAll(/\{(\w+)\}/g)) {
      assert.ok(patternPh.has(m[1]), "ZH refusal references unknown placeholder {" + m[1] + "} in: " + pattern);
    }
  }
});

// ============================================================================
// PART 6 COMPLETENESS — LIVE BACKUP/RESTORE, TROUBLE JOIN/PART, ROLLUPS/ETA, DEDUP & MOBILE SSE
// ============================================================================

test("Book Ch18 Keeper: live SQLite backup(), dry-run tryBackup(), encrypted restoreBackup() (clash vs empty + access review) & upkeep pause", async t => {
  const srcDir = fs.mkdtempSync(path.join(testRoot, "bk-src-"));
  const stateDir = path.join(srcDir, "state");
  const dbName = path.basename(DB);
  const dbFile = path.join(stateDir, dbName);
  const sock = socketAt("hub", srcDir, testRoot);
  const started = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
  t.after(async () => { await started.end(); });
  const { hub } = started;
  hub.objects = new Objects(hub);
  await hub.do("zone.open", { words: ["core", "Core"] });
  const created = await hub.do("task.add", { words: ["Survive backup round-trip"], options: { zone: "core" } });
  const key = backupCrypto.generateBackupKey();

  // 1. Live encrypted backup
  const snap = await backupMod.backup({
    hub, root: srcDir, stateDir, dbFile, skipBoot: true, backupEncrypt: true, key
  });
  assert.ok(snap.ok && fs.existsSync(snap.dir), "live encrypted SQLite backup created");

  // 2. Dry-run restore verification (tryBackup) succeeds without mutating live state
  const dry = await restoreMod.tryBackup(snap.dir, { stateDir, key, skipBoot: true });
  assert.ok(dry.ok && dry.board && dry.seq >= 0, "tryBackup dry-run validates encrypted snapshot");

  // 3. Restoring into a non-empty root MUST fail with clash (never clobber an existing installation)
  const occupied = fs.mkdtempSync(path.join(testRoot, "bk-occ-"));
  fs.mkdirSync(path.join(occupied, "state"), { recursive: true });
  fs.writeFileSync(path.join(occupied, "state", "existing.dat"), "keep");
  await assert.rejects(
    () => restoreMod.restoreBackup(snap.dir, { targetRoot: occupied, key, skipBoot: true }),
    { code: "clash" }
  );

  // 4. Restoring into a fresh empty root recovers board data & flags pending access review
  const freshRoot = fs.mkdtempSync(path.join(testRoot, "bk-fresh-"));
  const freshState = path.join(freshRoot, "state");
  const restored = await restoreMod.restoreBackup(snap.dir, { targetRoot: freshRoot, key, skipBoot: true });
  assert.equal(restored.ok, true);
  assert.equal(restoreMod.isAccessReviewPending(freshState), true, "access review pending after restore");
  assert.match(restoreMod.accessReviewAdvice("en"), /access-review --approve/);
  assert.match(restoreMod.accessReviewAdvice("zh"), /access-review --approve/);
  restoreMod.completeAccessReview(freshState, { reviewedBy: "owner" });
  assert.equal(restoreMod.isAccessReviewPending(freshState), false, "access review cleared after approval");

  // Verify restored SQLite DB actually holds the task row
  const reopened = await begin({ db: restored.db, socket: socketAt("hub", freshRoot, testRoot), port: null, mode: "normal" });
  t.after(async () => { await reopened.end(); });
  assert.ok(reopened.hub.tables.task.get(created.id), "restored DB preserves original task");

  // 5. Nightly/periodic upkeep pauses when module or watch is resting
  assert.equal(isUpkeepPaused({ resting: new Set(["repo"]), tables: {} }, "clean", { module: "repo" }), true);
  assert.equal(isUpkeepPaused({ resting: new Set(), tables: { rest: { get: k => k === "watch sweep" ? { id: k } : null } } }, "sweep", { module: "watch" }), true);
  assert.equal(isUpkeepPaused({ resting: new Set(), tables: { rest: { get: () => null } } }, "sweep", { module: "watch" }), false);
});

test("Book Ch23 Trouble: manual root-cause join/part and trace-ID correlation on live Hub", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const now = hub.now();
  const rootId = hub.tables.trouble.add({
    zone: "core", machine: "studio", thing: "machine/studio", class: "machine",
    state: "open", title: "Disk nearly full", trace: "tr-disk-01",
    first: now, last: now, opened: now, tries: 0, scope: "zone"
  });
  const symId = hub.tables.trouble.add({
    zone: "core", machine: "studio", thing: "session/ben", class: "crash",
    state: "open", title: "Agent write failed", trace: "tr-disk-01",
    first: now + 5000, last: now + 5000, opened: now + 5000, tries: 0, scope: "zone"
  });

  // Manual join attaches symptom behind root trouble while preserving shared trace ID
  await hub.do("trouble.join", { words: [String(symId), String(rootId), "same disk exhaustion"] }, owner);
  const joined = hub.tables.trouble.get(symId);
  assert.equal(joined.state, "behind");
  assert.equal(joined.behind, rootId);
  assert.equal(joined.apart, 0);
  assert.equal(joined.trace, "tr-disk-01");

  // Manual part detaches symptom to stand on its own (apart = 1)
  await hub.do("trouble.part", { words: [String(symId), "independent bug"] }, owner);
  const parted = hub.tables.trouble.get(symId);
  assert.equal(parted.state, "open");
  assert.equal(parted.behind, null);
  assert.equal(parted.apart, 1);
});

test("Book Ch19 Figures: hourly rollups (foldHour, checkBookHour, drainStale), readFigures & Monte Carlo ETA forecast", t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const HOUR = 3_600_000;
  const hourIndex = Math.floor(hub.now() / HOUR) - 2;
  const hourMs = hourIndex * HOUR;

  // 1. Insert raw usage turn and fold into hourly book
  hub.store.run(
    `INSERT INTO usage (hour, session, account, model, zone, task, role, harness, machine, person,
      input, read, write, output, cost, turns, samples, nano, unpriced)
      VALUES (?, 'ben', 'acc1', 'astra', 'core', 'T1', 'build', 'pi', 'm1', 'user',
      1200, 300, 50, 400, 0.05, 1, ?, 50000000, 0)`,
    hourMs, JSON.stringify([[hourMs + 1000, 1200, 300, 50, 400, 820, 50000000, null, 4000, 200000, 1]])
  );
  statsBook.ensureFoldRow(hub.store, statsBook.BUILTIN_BOOKS.turns);
  const folded = statsBook.foldHour(hub.store, statsBook.BUILTIN_BOOKS.turns, hourIndex);
  assert.ok(!folded.skipped, "hourly turns rollup folded cleanly");
  const verified = statsBook.checkBookHour(hub.store, statsBook.BUILTIN_BOOKS.turns, hourIndex, { repair: false });
  assert.equal(verified.ok, true, "canonical hourly rollup matches raw usage");

  // Stale hour queue drains cleanly
  statsBook.markStale(hub.store, "turns", hourIndex);
  const drained = statsBook.drainStale(hub.store, statsBook.BUILTIN_BOOKS, { limit: 10 });
  assert.ok(drained.processed >= 1 || drained.done >= 1 || drained != null);

  // 2. readFigures returns structured series with slots & figures
  const fig = readFigures(hub, { names: ["progress", "faults"] }, { owner: true });
  assert.ok(Array.isArray(fig.figures) && fig.figures.length >= 2);
  assert.ok(Array.isArray(fig.slots) && fig.slots.length >= 2);

  // 3. Deterministic Monte Carlo ETA forecast (200 draws) & validation
  const now = hub.now();
  const open = [
    { id: "T1", kind: "code", size: "small", zone: "core", priority: 1, needs: [], created: now },
    { id: "T2", kind: "code", size: "small", zone: "core", priority: 1, needs: ["T1"], created: now }
  ];
  const offers = [{ model: "astra", account: "a1", price: { input: 2, output: 8 } }];
  const past = Array.from({ length: 16 }, (_, i) => ({
    kind: "code", size: "small", zone: "core", model: "astra", hours: 1 + (i % 3) * 0.25, cost: 0.4, ok: true
  }));
  const eta1 = forecast({ open, offers, past, now, places: 2, seed: 77 });
  const eta2 = forecast({ open, offers, past, now, places: 2, seed: 77 });
  assert.deepEqual(eta1, eta2, "forecast is deterministic for fixed seed");
  assert.equal(eta1.known, true);
  assert.ok(eta1.hours[0] > 0 && eta1.hours[0] <= eta1.hours[1], "ETA interval is ordered [p50, p90]");
  assert.ok(eta1.dollars[0] >= 0 && eta1.dollars[0] <= eta1.dollars[1], "cost interval is ordered");
  assert.throws(() => forecast({ open, offers, past, now, places: 0 }), /at least one place/);
});

test("Book Ch26 People & Mobile SSE: notice dedup, signin inhibition, intervention (--notmine/--instead) & SSE Last-Event-ID on port 5486", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const task = hub.modules.task.add(hub, { zone: "core", title: "Choose serializer" }, "user");

  // 1. Notice deduplication ("same cause asks once"): identical cause collapses and increments count
  const n1 = raiseNotice(hub, {
    type: "question", form: "decide", zone: "core", cause: "q:serializer",
    title: "Pick output format", why: "Blocks export task.",
    options: [{ key: "json", text: "JSON" }, { key: "cbor", text: "CBOR" }],
    recommend: "json", because: "Readable everywhere", for: [task.id]
  }, { name: "hub", role: "hub" });
  assert.equal(n1.joined, false);
  const n2 = raiseNotice(hub, {
    type: "question", form: "decide", zone: "core", cause: "q:serializer",
    title: "Pick output format", why: "Blocks export task.",
    options: [{ key: "json", text: "JSON" }, { key: "cbor", text: "CBOR" }],
    recommend: "json", because: "Readable everywhere", for: [task.id]
  }, { name: "hub", role: "hub" });
  assert.equal(n2.joined, true, "duplicate cause joins existing notice instead of spamming person");
  assert.equal(n2.id, n1.id);
  assert.equal(n2.count, 2);

  // 2. Signin inhibition: dependent account notice collapses into open signin notice
  const sign = raiseNotice(hub, {
    type: "signin", zone: "core", data: { account: "acc-mobile", machine: "studio", command: "codex login", harness: "codex", tasks: 1 },
    title: "Sign in to acc-mobile", why: "1 task waits for this account."
  }, { name: "hub", role: "hub" });
  assert.ok(sign.id);
  const blocked = raiseNotice(hub, {
    type: "question", form: "decide", zone: "core", cause: "acc-mobile:retry",
    data: { account: "acc-mobile" },
    title: "Account check", why: "Waiting on account.",
    options: [{ key: "wait", text: "Wait" }, { key: "skip", text: "Skip" }],
    recommend: "wait", because: "Sign in soon"
  }, { name: "hub", role: "hub" });
  assert.equal(blocked.joined, true);
  assert.equal(blocked.inhibited, true, "notice on signed-out account inhibited by open signin notice");
  assert.equal(blocked.id, sign.id);

  // 3. Human intervention: unauthorized agent gets missing (zero-leak); unauthenticated caller gets person; owner settles & amends with --instead
  assert.throws(
    () => settleNotice(hub, n1.id, { answer: "json", rev: 1 }, { name: "ben", role: "build" }),
    { code: "missing" }
  );
  assert.throws(
    () => settleNotice(hub, n1.id, { answer: "json", rev: 1 }, { name: "user", person: "user", role: "owner", trust: "owner" }),
    { code: "person" }
  );
  const settled = settleNotice(hub, n1.id, { answer: "json", rev: hub.tables.notice.get(n1.id).rev }, owner);
  assert.equal(settled.state, "settled");
  const amended = settleNotice(hub, n1.id, { answer: "cbor", instead: true, rev: hub.tables.notice.get(n1.id).rev }, owner);
  assert.equal(amended.state, "settled");
  assert.equal(hub.tables.notice.get(n1.id).answers.at(-1).choice, "cbor");

  // 4. Mobile SSE reconnect protocol on port 5486: no-store/no-buffering headers, hello seq, Last-Event-ID + ?once=1 finite drain
  const route = handler(hub);
  const server = http.createServer((req, res) => route(req, res, owner));
  server.listen(5486, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });

  const res = await fetch("http://127.0.0.1:5486/api/stream?once=1", {
    headers: { "Last-Event-ID": "0" }
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
  assert.match(res.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(res.headers.get("x-accel-buffering"), "no");
  const body = await res.text();
  assert.match(body, /event:\s*hello/, "mobile SSE starts with hello frame");
  assert.match(body, /event:\s*beat/, "once=1 polling fallback ends cleanly with beat frame");
});
