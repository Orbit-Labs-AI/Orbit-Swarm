import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel, person } from "./kernel.mjs";
import { take } from "../modules/trouble.mjs";
import {
  classifyCauseLocation, checkRepairCapacity, prioritizeRepairs, checkRepairAllowance,
  verifyRepairProof, verifySignedReleaseInstall, shouldEscalateRepair, filterRepairRows
} from "../modules/trouble/repair.mjs";

test("F9 repair capacity enforces <= 2 per zone, <= 4 overall, and prioritizes by blocked work", () => {
  const active = [
    { id: 1, zone: "core" },
    { id: 2, zone: "core" },
    { id: 3, zone: "ui" }
  ];
  assert.equal(checkRepairCapacity(active, "core").allowed, false);
  assert.equal(checkRepairCapacity(active, "repo").allowed, true);
  assert.equal(checkRepairCapacity([...active, { id: 4, zone: "repo" }], "other").allowed, false);

  const ordered = prioritizeRepairs([
    { id: 1, blockedCount: 2, first: 100 },
    { id: 2, blockedCount: 40, first: 200 },
    { id: 3, blockedCount: 40, first: 150 }
  ]);
  assert.deepEqual(ordered.map(r => r.id), [3, 2, 1]);
});

test("F9 repair allowance applies 10% 7-day token share OR 1 daily <= $1 attempt in separate units without stacking", () => {
  // First-day zero history: single attempt <= $1 works with zero prompt
  assert.deepEqual(
    checkRepairAllowance({ meanDailyTokens7d: 0, repairAttemptsToday: 0, estimatedTokens: 20000, estimatedUsd: 0.45 }),
    { allowed: true, mode: "single-attempt-usd", singleUsdCap: 1 }
  );
  // Over $1 with zero token share -> blocked
  assert.equal(
    checkRepairAllowance({ meanDailyTokens7d: 0, repairAttemptsToday: 0, estimatedTokens: 20000, estimatedUsd: 1.50 }).allowed,
    false
  );
  // Not an extra attempt after another repair when token share is exhausted!
  assert.equal(
    checkRepairAllowance({ meanDailyTokens7d: 100_000, repairTokensUsedToday: 10_000, repairAttemptsToday: 1, estimatedTokens: 500, estimatedUsd: 0.10 }).allowed,
    false
  );
  // Within 10% token share even after 1st attempt -> allowed
  assert.equal(
    checkRepairAllowance({ meanDailyTokens7d: 100_000, repairTokensUsedToday: 4_000, repairAttemptsToday: 1, estimatedTokens: 5_000, estimatedUsd: 2.50 }).mode,
    "token-share"
  );
  // Missing authorization or unknown price -> wait
  assert.equal(checkRepairAllowance({ payerAuthorized: false }).allowed, false);
  assert.equal(checkRepairAllowance({ priceKnown: false }).allowed, false);
});

test("F9/G3 verifyRepairProof enforces baseline fail, independent family, signed install for distributed hub, and exact error words", () => {
  const trouble = { id: 7, class: "hub", code: "TypeError", helper: "T14" };
  assert.equal(classifyCauseLocation(trouble), "program");

  // Missing run
  const noRun = verifyRepairProof({ trouble, prover: "ben", author: "cora" });
  assert.equal(noRun.code, "missing");
  assert.match(noRun.error, /--run R31/);

  // Baseline never failed
  const neverFailed = verifyRepairProof({
    trouble,
    fixRun: { id: "R31", passed: true, condition: "C1", environment: "e1", task: "T14" },
    baselineRun: { id: "R30", passed: true, condition: "C1", environment: "e1" },
    prover: "ben", author: "cora"
  });
  assert.equal(neverFailed.code, "state");
  assert.match(neverFailed.error, /R31 never failed/);

  // Same author or same model family rejected
  const selfProof = verifyRepairProof({
    trouble,
    fixRun: { id: "R31", passed: true, condition: "C1", environment: "e1", task: "T14" },
    baselineRun: { id: "R30", passed: false, condition: "C1", environment: "e1" },
    prover: "cora", author: "cora"
  });
  assert.equal(selfProof.code, "person");
  assert.match(selfProof.error, /nobody proves his own repair/);

  const sameFamily = verifyRepairProof({
    trouble,
    fixRun: { id: "R31", passed: true, condition: "C1", environment: "e1", task: "T14" },
    baselineRun: { id: "R30", passed: false, condition: "C1", environment: "e1" },
    prover: "ben", author: "cora", proverFamily: "claude", authorFamily: "claude"
  });
  assert.equal(sameFamily.code, "person");

  // Distributed installation cannot be locally patched
  const patchBlocked = verifyRepairProof({
    trouble,
    fixRun: { id: "R31", passed: true },
    baselineRun: { id: "R30", passed: false },
    prover: "ben", author: "cora", proverFamily: "gpt", authorFamily: "claude",
    distributedInstall: true, applyToInstall: true
  });
  assert.equal(patchBlocked.code, "right");
  assert.match(patchBlocked.error, /signed update/);

  // Valid distributed program repair waits for signed release install + production step before watching
  const validDist = verifyRepairProof({
    trouble,
    fixRun: { id: "R31", passed: true, condition: "C1", environment: "e1", task: "T14" },
    baselineRun: { id: "R30", passed: false, condition: "C1", environment: "e1" },
    prover: "ben", author: "cora", proverFamily: "gpt", authorFamily: "claude",
    distributedInstall: true
  });
  assert.equal(validDist.ok, true);
  assert.equal(validDist.needsSignedInstall, true);
  assert.equal(validDist.observeImmediately, false);

  assert.equal(verifySignedReleaseInstall({ signedRelease: { verified: false, version: "0.1.2" }, installedVersion: "0.1.2", stepSucceeded: true }).ok, false);
  assert.equal(verifySignedReleaseInstall({ signedRelease: { verified: true, version: "0.1.2" }, installedVersion: "0.1.2", stepSucceeded: false }).ok, false);
  assert.equal(verifySignedReleaseInstall({ signedRelease: { verified: true, version: "0.1.2" }, installedVersion: "0.1.2", stepSucceeded: true }).state, "watched");

  // No repair of a repair; 2 failed repairs -> lead
  assert.equal(shouldEscalateRepair({ fixes: 0 }, { isRepairTaskFault: true }).appendStepToOriginal, true);
  assert.equal(shouldEscalateRepair({ fixes: 2 }).escalate, true);

  // --rows filters row/column rights, masks secrets, caps at 200
  const rows = Array.from({ length: 250 }, (_, i) => ({ id: i, zone: i % 2 === 0 ? "core" : "secret", note: "tok sk-ant-1234567890", privateCol: "hidden" }));
  const visible = filterRepairRows(rows, {
    canReadRow: r => r.zone === "core",
    canReadCol: (_r, c) => c !== "privateCol"
  });
  assert.equal(visible.length, 125);
  assert.equal(visible[0].privateCol, undefined);
  assert.equal(visible[0].note, "tok <secret token>");
});

test("F9 distributed program repair stays helped until signed release is verified and production step succeeds", async t => {
  const hub = kernel(t);
  let now = 1_800_000_000_000;
  hub.now = () => now;
  hub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: now });
  person(hub, "lead", { role: "lead" });
  const admin = { name: "user", role: "user", zone: "core", proof: "terminal", person: "user", trust: "own", json: true };
  hub.live.distributedInstall = true;
  hub.live.signedRelease = { verified: false, version: "0.1.0" };
  hub.live.installedVersion = "0.1.0";

  const { trouble } = take(hub, {
    kind: "hub.fault", level: 2, class: "hub", code: "crash", thing: "site/core/store.mjs#open",
    zone: "core", by: "hub", text: "Null entry ended the step",
    data: { step: "verb task.add", sign: "9f2c11ab40de", version: "0.1.0" }
  });
  const helper = trouble.helper;
  hub.tables.run.add({ at: now, command: "node --test test/store.test.mjs", machine: "here", weight: 1, task: helper, zone: "core", session: "ada", state: "failed", code: 1, seconds: 0.1 });
  const rPass = hub.tables.run.add({ at: now + 1000, command: "node --test test/store.test.mjs", machine: "here", weight: 1, task: helper, zone: "core", session: "ada", state: "passed", code: 0, seconds: 0.1 });
  const fixed = await hub.do("trouble.fix", { args: { id: String(trouble.id), how: "Skip null entry", run: "R" + rPass } }, admin);
  assert.equal(fixed.state, "helped");
  assert.equal(fixed.due, null);

  // Unsigned release does not advance to watched even when step succeeds
  hub.emit("task.added", { ref: "task/T99", zone: "core", by: "user", level: 1, data: { step: "verb task.add" } });
  assert.equal(hub.tables.trouble.get(trouble.id).state, "helped");

  // Verified signed release without version upgrade still waits
  hub.live.signedRelease = { verified: true, version: "0.1.0" };
  hub.emit("task.added", { ref: "task/T100", zone: "core", by: "user", level: 1, data: { step: "verb task.add" } });
  assert.equal(hub.tables.trouble.get(trouble.id).state, "helped");

  // Verified signed release on new version advances to watched once production step succeeds
  hub.live.signedRelease = { verified: true, version: "0.1.2" };
  hub.live.installedVersion = "0.1.2";
  hub.emit("hub.started", { ref: "machine/server", by: "hub", level: 1, data: { after: "update" } });
  assert.equal(hub.tables.trouble.get(trouble.id).state, "helped");

  now += 5000;
  hub.emit("task.added", { ref: "task/T101", zone: "core", by: "user", level: 1, data: { step: "verb task.add" } });
  const watched = hub.tables.trouble.get(trouble.id);
  assert.equal(watched.state, "watched");
  assert.equal(watched.fixed, "0.1.2");
  assert.ok(watched.due > now);

  // showTrouble attaches verified known.json guidance (and omits it when unverified)
  hub.live.knownCauses = { v: 1, at: "2026-12-31", causes: { "9f2c11ab40de": { fixed: "0.1.2", say: "Null entry fixed in 0.1.2." } } };
  const shown = await hub.do("trouble.show", { args: { id: String(trouble.id) } }, admin);
  assert.equal(shown.known.fixed, "0.1.2");
  assert.equal(shown.known.dataOnly, true);
  hub.live.signedRelease = { verified: false, version: "0.1.2" };
  const unverifiedShow = await hub.do("trouble.show", { args: { id: String(trouble.id) } }, admin);
  assert.equal(unverifiedShow.known, null);
});

test("F5 trouble.show surfaces suspected common cause from detectSuspectedCause without suppressing troubles", async t => {
  const hub = kernel(t);
  const now = 1_800_000_000_000;
  hub.now = () => now;
  hub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: now });
  const admin = { name: "user", role: "user", zone: "core", proof: "terminal", person: "user", trust: "own", json: true };

  const a = take(hub, {
    kind: "network.broken", level: 2, class: "network", code: "line.broken",
    thing: "provider/anthropic@studio", machine: "studio", zone: "core", by: "watch", text: "Anthropic unreachable"
  }).trouble;
  const b = take(hub, {
    kind: "network.broken", level: 2, class: "network", code: "line.broken",
    thing: "provider/openai@studio", machine: "studio", zone: "core", by: "watch", text: "OpenAI unreachable"
  }).trouble;
  const shown = await hub.do("trouble.show", { args: { id: String(b.id) } }, admin);
  assert.ok(shown.suspected?.some(s => s.kind === "net.away" && s.thing === "net/studio"));
  assert.equal(hub.tables.trouble.get(a.id).behind, null);
  assert.equal(hub.tables.trouble.get(b.id).behind, null);
});
