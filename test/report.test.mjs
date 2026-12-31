import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Store } from "../core/store.mjs";
import { buildReport } from "../core/scrub.mjs";
import { ReportSender, HOUR } from "../modules/trouble/report.mjs";
import { MakersIntake, INTAKE_PER_IP_DAY, INTAKE_MAX_BYTES, lookupKnown } from "../modules/trouble/makers.mjs";

const sampleCrash = {
  version: "0.1.0",
  system: "macos-arm64",
  node: "26.15.1",
  day: "2026-12-31",
  end: "error",
  error: { name: "TypeError", code: null, message: "Cannot read properties of undefined (reading 'zone')" },
  stack: ["core/ledger.mjs:212 apply", "core/ledger.mjs:88 receive"],
  step: "job repo.land",
  steps: ["task on task.done", "job repo.land"],
  times: 3,
  hours: 24,
  up: 24,
  memory: { rss: 412, heap: 180 },
  database: { megabytes: 640, check: "ok", lost: false },
  size: { agents: 16, tasks: 4096, hubs: 2, members: 0 },
  after: ["update 0.0.9", "setting repairShare"]
};

test("G3 report preview/confirm enforces consent receipt, immutable bytes, scope isolation and lost-reply idempotency", async () => {
  const store = new Store(":memory:");
  const sender = new ReportSender(store);
  const intake = new MakersIntake(store);
  const now = 1_800_000_000_000;
  const dest = "https://reports.orbit-swarm.example/report";

  // Private or isolated scope is rejected
  assert.throws(() => sender.preview({ trouble: { id: 1, scope: "private" }, crash: sampleCrash, person: "admin", destination: dest, now }), /private/);
  assert.throws(() => sender.preview({ trouble: { id: 1, scope: "zone", isolated: true }, crash: sampleCrash, person: "admin", destination: dest, now }), /isolated/);

  // Self-built distribution without receiver produces a local draft only (no send receipt)
  const draft = sender.preview({ trouble: { id: 7, scope: "zone" }, crash: sampleCrash, person: "admin", destination: null, now });
  assert.equal(draft.localDraftOnly, true);
  assert.equal(draft.receipt, null);

  // Preview binds person, evidenceRev, body, digest and destination
  const prev = sender.preview({ trouble: { id: 7, scope: "zone" }, crash: sampleCrash, person: "admin", destination: dest, evidenceRev: "e1", now });
  assert.equal(prev.localDraftOnly, false);
  assert.equal(prev.receipt, "P1");

  // Changed evidence, changed destination, erased evidence, wrong person or revoked access ALL refuse
  assert.equal(sender.confirm({ troubleId: 7, previewId: "P1", person: "admin", currentEvidenceRev: "e2", currentDestination: dest, now }).ok, false);
  assert.equal(sender.confirm({ troubleId: 7, previewId: "P1", person: "admin", currentEvidenceRev: "e1", currentDestination: "https://evil.example/report", now }).ok, false);
  assert.equal(sender.confirm({ troubleId: 7, previewId: "P1", person: "other", currentEvidenceRev: "e1", currentDestination: dest, now }).ok, false);
  assert.equal(sender.confirm({ troubleId: 7, previewId: "P1", person: "admin", currentEvidenceRev: "e1", currentDestination: dest, accessOk: false, now }).ok, false);
  assert.equal(sender.confirm({ troubleId: 7, previewId: "P1", person: "admin", currentEvidenceRev: "e1", currentDestination: dest, erased: true, now }).ok, false);

  // Exact match confirms and queues immutable payload
  const confirmed = sender.confirm({ troubleId: 7, previewId: "P1", person: "admin", currentEvidenceRev: "e1", currentDestination: dest, now });
  assert.equal(confirmed.ok, true);
  const subId = confirmed.delivery.submission_id;

  // Attempt 1: receiver accepts it, but reply is lost on the wire!
  let sentBodies = [];
  const attempt1 = await sender.attempt(subId, {
    now,
    sendHttp: async req => {
      sentBodies.push(req.body);
      assert.equal(req.redirect, "error");
      intake.accept({ collectEnabled: true, rawBody: req.body, remoteAddress: "203.0.113.10", now });
      throw new Error("socket closed before reply");
    }
  });
  assert.equal(attempt1.status, "queued");
  assert.equal(attempt1.nextAt, now + 1 * HOUR);

  // Attempt 2: exact immutable bytes and same submission ID -> receiver deduplicates without incrementing count twice!
  const attempt2 = await sender.attempt(subId, {
    now: now + 1 * HOUR,
    sendHttp: async req => {
      sentBodies.push(req.body);
      const res = intake.accept({
        collectEnabled: true,
        rawBody: req.body,
        remoteAddress: "203.0.113.10",
        knownCauses: { [prev.report.sign]: { fixed: "0.1.2" } },
        now: now + 1 * HOUR
      });
      return { status: res.status, body: res.body };
    }
  });
  assert.equal(attempt2.ok, true);
  assert.equal(attempt2.advisory.advisory, true);
  assert.equal(sentBodies[0], sentBodies[1]);
  assert.equal(store.value("SELECT count FROM intake_group WHERE sign = ?", prev.report.sign), 1, "lost reply must not double-count");
  store.close();
});

test("G3 makers intake enforces collect flag, 256 KiB cap, trusted-proxy IP limits, conflict on changed ID and verified known.json", () => {
  const store = new Store(":memory:");
  const intake = new MakersIntake(store);
  const now = 1_800_000_000_000;

  const rep = buildReport(sampleCrash);
  // Disabled collect -> 404
  assert.equal(intake.accept({ collectEnabled: false, rawBody: JSON.stringify(rep), now }).status, 404);
  // Oversized payload > 256 KiB -> 413
  assert.equal(intake.accept({ collectEnabled: true, rawBody: "x".repeat(INTAKE_MAX_BYTES + 1), now }).status, 413);
  // Unknown field / attachment -> 400
  assert.equal(intake.accept({ collectEnabled: true, rawBody: JSON.stringify({ ...rep, attachment: "abc" }), now }).status, 400);

  // Changed body under the same submission ID -> 409 conflict
  assert.equal(intake.accept({ collectEnabled: true, rawBody: JSON.stringify(rep), remoteAddress: "198.51.100.1", now }).status, 200);
  const altered = { ...rep, times: 5 };
  assert.equal(intake.accept({ collectEnabled: true, rawBody: JSON.stringify(altered), remoteAddress: "198.51.100.1", now }).status, 409);

  // Spoofed CF-Connecting-IP from an untrusted remoteAddress is ignored; per-IP limit (10/day) still stops it!
  for (let i = 0; i < INTAKE_PER_IP_DAY - 2; i++) {
    const fresh = buildReport(sampleCrash);
    const res = intake.accept({
      collectEnabled: true,
      rawBody: JSON.stringify(fresh),
      remoteAddress: "198.51.100.1",
      headers: { "cf-connecting-ip": `198.51.100.${20 + i}` },
      trustedProxies: ["10.0.0.1"],
      now
    });
    assert.equal(res.status, 200);
  }
  // 11th request from same untrusted IP hits 429 despite spoofed header
  const blocked = intake.accept({
    collectEnabled: true,
    rawBody: JSON.stringify(buildReport(sampleCrash)),
    remoteAddress: "198.51.100.1",
    headers: { "cf-connecting-ip": "198.51.100.99" },
    trustedProxies: ["10.0.0.1"],
    now
  });
  assert.equal(blocked.status, 429);

  // Group stored in isolated zone 'reports' with trust 'outside', sample capped at 5 for same (version, system)
  const group = store.get("SELECT * FROM intake_group WHERE sign = ?", rep.sign);
  assert.equal(group.zone, "reports");
  assert.equal(group.trust, "outside");
  assert.equal(group.triage, "pending");
  assert.equal(store.value("SELECT count(*) FROM intake_sample WHERE sign = ?", rep.sign), 5);
  // New system keeps 1 more sample
  const linuxRep = buildReport({ ...sampleCrash, system: "linux-x64" });
  assert.equal(intake.accept({ collectEnabled: true, rawBody: JSON.stringify(linuxRep), remoteAddress: "198.51.100.2", now }).status, 200);
  assert.equal(store.value("SELECT count(*) FROM intake_sample WHERE sign = ?", rep.sign), 6);

  // Repeated malformed JSON / invalid schema floods from one IP also hit per-IP 429
  let floodStatus = 0;
  for (let i = 0; i < INTAKE_PER_IP_DAY + 2; i++) {
    floodStatus = intake.accept({ collectEnabled: true, rawBody: "{not-json", remoteAddress: "198.51.100.3", now: now + i }).status;
  }
  assert.equal(floodStatus, 429);

  // Disk limit pauses report intake with 507 before writing to SQLite.
  const fullFlag = intake.accept({ collectEnabled: true, rawBody: JSON.stringify({ ...rep, id: "dddd1111eeee2222ffff3333aaaa4444" }), remoteAddress: "203.0.113.5", now, diskFull: true });
  assert.equal(fullFlag.status, 507);
  const fullBytes = intake.accept({ collectEnabled: true, rawBody: JSON.stringify({ ...rep, id: "dddd1111eeee2222ffff3333aaaa4445" }), remoteAddress: "203.0.113.6", now, maxDbBytes: 1024, dbBytes: 2048 });
  assert.equal(fullBytes.status, 507);

  // Client IP addresses used for rate limiting are never persisted in SQLite.
  const tables = store.all("SELECT name FROM sqlite_schema WHERE type='table'").map(r => r.name);
  assert.equal(tables.includes("intake_hit"), false);
  for (const tbl of tables) {
    const dump = JSON.stringify(store.all(`SELECT * FROM "${tbl}"`));
    assert.doesNotMatch(dump, /198\.51\.100\./, `IP leaked into table ${tbl}`);
  }

  // lookupKnown only trusts verified signed release data
  const known = { v: 1, at: "2026-12-31", causes: { [rep.sign]: { with: ["111122223333"], fixed: "0.1.2", say: "Fixed null entry." } } };
  assert.equal(lookupKnown(known, rep.sign, { verified: false }), null);
  assert.equal(lookupKnown(known, rep.sign, { verified: true }).fixed, "0.1.2");
  assert.equal(lookupKnown(known, "111122223333", { verified: true }).sign, rep.sign);
  store.close();
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeCrashFile } from "../core/crash.mjs";

test("G3 real F6 crash file projects cleanly into F11 draft with independent submission ID, enum end and hours up", t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "f6-f11-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const now = Date.UTC(2026, 11, 31, 12, 0, 0);
  const { record } = writeCrashFile({ stateDir, end: { signal: "SIGKILL" }, system: "linux-x64", upSeconds: 7200, now });
  const store = new Store(":memory:");
  t.after(() => store.close());
  const sender = new ReportSender(store);
  const draft = sender.preview({ trouble: { id: 7, scope: "zone" }, crash: record, person: "owner", now });
  assert.equal(draft.localDraftOnly, true);
  assert.notEqual(draft.report.id, record.id);
  assert.match(draft.report.id, /^[0-9a-f]{32}$/);
  assert.equal(draft.report.up, 2);
  assert.equal(draft.report.end, "signal");
  assert.equal(draft.report.error.code, "SIGKILL");
  assert.equal(draft.report.error.template, "signal.exit");
});

test("G3 duplicate wake before retry window, concurrent calls and interrupted send lease recovery never double-call", async t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const sender = new ReportSender(store);
  const now = Date.UTC(2026, 11, 31, 12, 0, 0);
  const dest = "https://reports.invalid/report";
  const prev = sender.preview({ trouble: { id: 7, scope: "zone" }, crash: sampleCrash, person: "owner", destination: dest, now, evidenceRev: "e1" });
  const { delivery } = sender.confirm({ troubleId: 7, previewId: prev.receipt, person: "owner", currentEvidenceRev: "e1", currentDestination: dest, now });

  // 1. Duplicate wake 1 s after 503 makes no second HTTP call
  let calls = 0;
  const send503 = async () => { calls++; return { status: 503 }; };
  const r1 = await sender.attempt(delivery.submission_id, { sendHttp: send503, now });
  assert.equal(r1.status, "queued");
  const rEarly = await sender.attempt(delivery.submission_id, { sendHttp: send503, now: now + 1000 });
  assert.equal(rEarly.notDue, true);
  assert.equal(calls, 1);

  // 2. Concurrent attempts when due: only one acquires the lease
  let release;
  const gate = new Promise(r => { release = r; });
  let concurrentCalls = 0;
  const slowHttp = async req => {
    concurrentCalls++;
    await gate;
    return { status: 200, body: JSON.stringify({ sign: prev.report.sign, known: false }) };
  };
  const p1 = sender.attempt(delivery.submission_id, { sendHttp: slowHttp, now: now + 1 * HOUR });
  const p2 = sender.attempt(delivery.submission_id, { sendHttp: slowHttp, now: now + 1 * HOUR });
  release();
  const [res1, res2] = await Promise.all([p1, p2]);
  assert.equal(concurrentCalls, 1);
  assert.equal(res1.status, "sent");
  assert.equal(res2.status, "sending");

  // 3. Interrupted in-flight lease recovers cleanly without doubling before backoff and preserves receipt bytes
  const prev2 = sender.preview({ trouble: { id: 8, scope: "zone" }, crash: sampleCrash, person: "owner", destination: dest, now, evidenceRev: "e2" });
  const { delivery: d2 } = sender.confirm({ troubleId: 8, previewId: prev2.receipt, person: "owner", currentEvidenceRev: "e2", currentDestination: dest, now });
  store.run(
    "UPDATE report_delivery SET status = 'sending', claimed_at = ?, attempts = 1, next_at = ? WHERE submission_id = ?",
    now, now + 1 * HOUR, d2.submission_id
  );
  // After lease expires (2 min) but before 1 h backoff: recovered to queued, NOT called immediately
  let recoveredCalls = 0;
  const sendOk = async req => { recoveredCalls++; return { status: 200, body: JSON.stringify({ sign: prev2.report.sign, known: true }) }; };
  const earlyRecover = await sender.attempt(d2.submission_id, { sendHttp: sendOk, now: now + 120_000 });
  assert.equal(earlyRecover.status, "queued");
  assert.equal(earlyRecover.notDue, true);
  assert.equal(recoveredCalls, 0);
  // Once 1 h backoff elapses: delivers exact original immutable receipt bytes
  const afterBackoff = await sender.attempt(d2.submission_id, { sendHttp: async req => {
    assert.equal(req.body, prev2.body);
    assert.equal(req.headers["idempotency-key"], prev2.report.id);
    return sendOk(req);
  }, now: now + 1 * HOUR });
  assert.equal(afterBackoff.ok, true);
  assert.equal(recoveredCalls, 1);
});
