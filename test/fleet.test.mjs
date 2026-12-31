/** Package G & K9 verification: 200+ synthetic reports across all 4 fleet.* figures, distinct source counting, 1.36x calibration, odd-fault detection + single trouble in reports zone, small-cell & complementary suppression, weekly sealing, 100-day pruning, HTTP /api/figures ETag/304 & POST /telemetry, and alert live wiring. */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { kernel } from "./kernel.mjs";
import { Store } from "../core/store.mjs";
import { Hub } from "../core/hub.mjs";
import { Program, pageServer } from "../core/http.mjs";
import {
  DAY_MS, compileManifest, formatUtcDay, loadTelemetryManifest,
  lowerStep, utcDayFromMs, weekStartDay
} from "../modules/stats/telemetry-wire.mjs";
import { TelemetryReceiver } from "../modules/telemetry.mjs";
import { TELEMETRY_PER_SOURCE_DAY } from "../modules/stats/receiver.mjs";
import {
  FLEET_SQL, SUM_CALIBRATION, detectOddFaults, materializeFleetWeek,
  pruneDailyFigures, suppressCrossTable, suppressPartition
} from "../modules/stats/fleet.mjs";
import { readFigures } from "../modules/stats/figures.mjs";
import { addAlert } from "../modules/alert.mjs";
import { MODULES } from "../core/modules.mjs";
import { rng } from "../modules/stats/quality.mjs";

function makeCollectorHub(nowMs) {
  let clock = nowMs;
  const store = new Store(":memory:");
  const hub = new Hub(store, { owner: true, now: () => clock });
  hub.use(...MODULES);
  hub.setTo("collect", true);
  return { hub, store, get now() { return clock; }, setNow(ms) { clock = ms; } };
}

function makeTestManifest() {
  const base = JSON.parse(JSON.stringify(loadTelemetryManifest().raw));
  base.releases["0.1.1"] = base.releases["0.1.0"];
  base.releases["0.1.2"] = base.releases["0.1.0"];
  return compileManifest(base);
}

test("K9 fleet: 200+ synthetic reports verify all four fleet.* figures, distinct sources, 1.36x estimate, odd fault trouble dedup, sealing, pruning, and spike flag", () => {
  const manifest = makeTestManifest();
  // Monday 2026-12-28 (weekStart = 20815) -> end of week is Sun 2027-01-03 (day 20821).
  const week0 = weekStartDay(utcDayFromMs(Date.UTC(2026, 11, 28)));
  const nowMs = (week0 + 7) * DAY_MS + 3_600_000; // Monday after current week (day week0+7)
  const ctx = makeCollectorHub(nowMs);
  const { hub, store } = ctx;
  const receiver = new TelemetryReceiver(store, { manifest });
  const nextRand = rng(20261231);

  // Build 40 steady installations across 5 weeks (4 baseline weeks + current week = 200+ reports!).
  const sources = [];
  for (let i = 0; i < 40; i++) {
    sources.push({
      id: (0xaa000000 + i).toString(16),
      version: i < 24 ? "0.1.1" : (i < 38 ? "0.1.0" : "0.1.2"), // 0.1.2 has ONLY 2 sources -> triggers suppression + complementary suppression!
      system: i < 22 ? "macos-arm64" : (i < 36 ? "linux-x64" : "win32-arm64") // win32-arm64 has ONLY 4 sources -> suppressed!
    });
  }

  let totalReports = 0;
  for (let w = -4; w <= 0; w++) {
    const wStart = week0 + w * 7;
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      // Submit on 1 or 2 days of the week to verify distinct-source dedup across days!
      const days = (w === 0 && i < 10) ? [wStart + 1, wStart + 3] : [wStart + (i % 6)];
      for (const dayInt of days) {
        const crash = [];
        // Baseline fault site 101: 1 source in baseline, 2 sources in current week (< 3 -> suppressed!)
        if (i < (w === 0 ? 2 : 1)) crash.push({ site: 101, code: "ENOENT", n: 1 });
        // Mild fault site 102: 5 sources in baseline, 5 sources in current week (not odd, < 10 -> no version/system split!)
        if (i >= 5 && i < 10) crash.push({ site: 102, code: "ETIMEDOUT", n: 2 });
        // ODD FAULT SPIKE site 212 in current week: 14 of 40 sources (all on 0.1.1) vs 0 in prior 4 weeks!
        if (w === 0 && i < 14) crash.push({ site: 212, code: "TypeError", n: 1 });

        const payload = {
          v: 1,
          source: s.id,
          day: formatUtcDay(dayInt),
          version: (w === 0 && i === 0 && dayInt === wStart + 3) ? "0.1.0" : s.version, // source 0 switches version mid-week!
          system: s.system,
          age: lowerStep(30 + w * 7 + 30),
          people: 2,
          machines: 1,
          agents: 4,
          count: {
            "task.done.build": lowerStep(8 + Math.floor(nextRand() * 16)),
            "harness.claude": 4,
            "model.good.opus": 16,
            "model.bad.opus": s.version === "0.1.1" ? 4 : 2,
            "guard.right.secret": 8,
            "guard.wrong.secret": 1
          },
          own: [],
          crash
        };
        const r = receiver.accept({
          collect: true,
          rawBody: JSON.stringify(payload),
          remoteAddress: "198.51.100." + ((totalReports % 200) + 1),
          now: (dayInt + 1) * DAY_MS
        });
        assert.equal(r.status, 204, `report ${totalReports} accepted`);
        totalReports++;
      }
    }
  }
  assert.ok(totalReports >= 200, `submitted ${totalReports} synthetic reports`);

  // Non-admin and collect=false MUST be denied access to fleet.* figures!
  assert.throws(() => readFigures(hub, { names: ["fleet.installs"] }, { name: "bob", level: "lead" }), /admin/);
  hub.setTo("collect", false);
  assert.throws(() => readFigures(hub, { names: ["fleet.installs"] }, { owner: true }), /collect/);
  hub.setTo("collect", true);

  // Read all four fleet figures for the current week [week0, week0 + 7).
  const span = { since: week0 * DAY_MS, until: (week0 + 7) * DAY_MS };
  const res = readFigures(hub, { names: ["fleet.*"], ...span }, { owner: true });
  assert.equal(res.figures.length, 4);

  const byName = Object.fromEntries(res.figures.map(f => [f.name, f]));

  // 1. fleet.installs: exact 40 distinct sources (NOT 50 from multi-day submits, NOT 41 from version switch!)
  assert.equal(byName["fleet.installs"].value, 40);
  const split = readFigures(hub, { names: ["fleet.installs"], by: "version", ...span }, { owner: true });
  const byVer = split.figures[0];
  assert.deepEqual(split.split.keys, ["0.1.1"]);
  // 0.1.2 had 2 sources (< 5) -> suppressed, AND complementary suppression hides next-smallest version (0.1.0, 15 sources) so 0.1.2 cannot be recovered by subtraction!
  const visibleVers = byVer.rows.filter(r => !r.suppressed).map(r => r.version);
  assert.deepEqual(visibleVers, ["0.1.1"], "rare 0.1.2 and complementary 0.1.0 both suppressed so subtraction cannot recover 2");
  assert.ok(byVer.rows.some(r => r.suppressed && r.categories === 2));

  // 2. fleet.use: distinct sources = 40, share = 1, calibrated about = round(low * 1.36)
  const useBuild = byName["fleet.use"].rows.find(r => r.name === "task.done.build");
  assert.ok(useBuild);
  assert.equal(useBuild.sources, 40);
  assert.equal(useBuild.share, 1);
  assert.equal(useBuild.about, Math.round(useBuild.low * SUM_CALIBRATION));
  assert.equal(useBuild.aboutKind, "estimate");

  // 3. fleet.faults: odd fault 212 sorted first, site 101 (< 3) suppressed, site 102 (5, < 10) has NO version/system splits!
  const faultRows = byName["fleet.faults"].rows;
  assert.equal(faultRows[0].site, 212);
  assert.equal(faultRows[0].place, "modules/session.mjs");
  assert.equal(faultRows[0].code, "TypeError");
  assert.equal(faultRows[0].odd, true);
  assert.equal(faultRows[0].sources, 14);
  assert.deepEqual(faultRows[0].prev4, [0, 0, 0, 0]);
  assert.ok(faultRows[0].pValue < 1e-5);
  assert.ok(Array.isArray(faultRows[0].byVersion), "fault >= 10 includes version split");

  const mild = faultRows.find(r => r.site === 102);
  assert.ok(mild);
  assert.equal(mild.odd, false);
  assert.equal(mild.sources, 5);
  assert.equal(mild.byVersion, null, "fault < 10 never exposes version breakdown");
  assert.equal(mild.bySystem, null, "fault < 10 never exposes system breakdown");
  assert.equal(faultRows.find(r => r.site === 101), undefined, "fault < 3 suppressed completely");

  // Odd fault detector opens AT MOST ONE trouble in 'reports' zone per (site, code, version).
  const det1 = detectOddFaults(hub, { day: week0 + 6, now: nowMs, openTrouble: true });
  assert.equal(det1.opened.length, 1);
  assert.equal(det1.opened[0].site, 212);
  const tr = store.get("SELECT * FROM trouble WHERE id = ?", det1.opened[0].id);
  assert.equal(tr.zone, "reports");
  assert.equal(tr.cause, "fleet:212:TypeError:0.1.1");
  const det2 = detectOddFaults(hub, { day: week0 + 6, now: nowMs, openTrouble: true });
  assert.equal(det2.opened.length, 0, "idempotent: never opens a second trouble for same site/code/version");

  // 4. fleet.quality: Wilson 95% intervals for firstPass, guardFalseAlarm, crashFree (0.1.2 suppressed + complementary 0.1.0 suppressed).
  const qRows = byName["fleet.quality"].rows;
  assert.equal(qRows.length, 1);
  assert.equal(qRows[0].version, "0.1.1");
  assert.ok(qRows[0].firstPass.value > 0.7 && qRows[0].firstPass.low < qRows[0].firstPass.value && qRows[0].firstPass.high > qRows[0].firstPass.value);
  assert.ok(qRows[0].guardFalseAlarm.value > 0 && qRows[0].guardFalseAlarm.high < 0.3);
  assert.ok(qRows[0].crashFree.value > 0 && qRows[0].crashFree.value < 0.6);

  // Weekly materialization requires 2 days after week end; once sealed, late reports rejected (400); 100-day daily pruning preserves permanent fleet!
  const earlyMat = materializeFleetWeek(store, week0, { now: (week0 + 8) * DAY_MS });
  assert.equal(earlyMat.materialized, false);
  assert.equal(earlyMat.reason, "too-early");

  // Seal baseline weeks first to establish new-source baseline, then seal week0 at week0 + 9 days.
  for (let w = -4; w <= -1; w++) {
    const m = materializeFleetWeek(store, week0 + w * 7, { now: (week0 + 9) * DAY_MS });
    assert.equal(m.materialized, true);
  }
  const mat0 = materializeFleetWeek(store, week0, { now: (week0 + 9) * DAY_MS });
  assert.equal(mat0.materialized, true);
  // Sealed overall marginal matches exact 40 distinct sources (NOT sum of version subtotals!).
  const sealedOverall = store.get("SELECT sources FROM fleet WHERE week = ? AND name = 'reported' AND version = '' AND system = ''", week0);
  const sealedVerSum = store.value("SELECT SUM(sources) FROM fleet WHERE week = ? AND name = 'reported' AND version != '' AND system = ''", week0);
  assert.equal(sealedOverall.sources, 40);
  assert.equal(sealedVerSum, 41, "source 0 switched versions mid-week so version subtotals sum to 41 while independent distinct total is 40");

  // Late report targeting sealed week0 is rejected with 400!
  const lateReject = receiver.accept({
    collect: true,
    rawBody: JSON.stringify({
      v: 1, source: "ffffffff", day: formatUtcDay(week0 + 2),
      version: "0.1.1", system: "macos-arm64", age: 4, people: 1, machines: 1, agents: 1,
      count: { "task.done.build": 1 }, own: [], crash: []
    }),
    remoteAddress: "198.51.100.250",
    now: (week0 + 10) * DAY_MS
  });
  assert.equal(lateReject.status, 400);

  // Verify indexed scans on figure and fleet via EXPLAIN QUERY PLAN.
  const planFig = store.all("EXPLAIN QUERY PLAN SELECT COUNT(DISTINCT source) FROM figure WHERE day >= 20800 AND day <= 20820 AND name = 'reported'");
  const planFleet = store.all("EXPLAIN QUERY PLAN SELECT * FROM fleet WHERE week = 20815 AND name = 'reported' AND version = '' AND system = ''");
  assert.ok(planFig.some(r => /USING.*INDEX|SEARCH/i.test(r.detail)), "figure query uses index");
  assert.ok(planFleet.some(r => /PRIMARY KEY|SEARCH/i.test(r.detail)), "fleet query uses primary key index");

  // 100-day pruning removes daily figure rows older than 100 days for sealed weeks while keeping permanent weekly fleet rows!
  const pruned = pruneDailyFigures(store, { now: (week0 + 120) * DAY_MS });
  assert.ok(pruned > 0);
  assert.equal(store.value("SELECT count(*) FROM figure WHERE day < ?", week0 + 20), 0);
  assert.equal(store.value("SELECT sources FROM fleet WHERE week = ? AND name = 'reported' AND version = '' AND system = ''", week0), 40);
});

test("K9 suppression: 1D complementary suppression, single-cell total suppression, 2D version x system suppression, and >3x new-source spike", () => {
  // Single rare cell + 2 larger cells -> rare (2) AND smallest sibling (7) both hidden!
  const s1 = suppressPartition([
    { key: "v1", sources: 20 },
    { key: "v2", sources: 7 },
    { key: "v3", sources: 2 }
  ], { minCell: 5, total: 29 });
  assert.deepEqual(s1.visible.map(x => x.key), ["v1"]);
  assert.equal(s1.suppressedCount, 2);
  assert.equal(s1.totalSuppressed, false);

  // Only 1 cell total and < 5 -> total itself is suppressed!
  const s2 = suppressPartition([{ key: "only", sources: 3 }], { minCell: 5, total: 3 });
  assert.deepEqual(s2.visible, []);
  assert.equal(s2.totalSuppressed, true);

  // 2D version x system table: cells < 10 suppressed AND complementary row/col siblings suppressed!
  const s2d = suppressCrossTable([
    { version: "0.1.0", system: "macos-arm64", sources: 20 },
    { version: "0.1.0", system: "linux-x64", sources: 4 },   // < 10 -> suppressed, forces row 0.1.0 & col linux-x64 complementary suppression!
    { version: "0.1.1", system: "macos-arm64", sources: 15 },
    { version: "0.1.1", system: "linux-x64", sources: 12 }
  ], { minCross: 10, hasMarginals: true });
  assert.equal(s2d.visible.length, 0, "all 4 cells suppressed because revealing any 1 in a 2x2 with marginals recovers the hidden 4");

  // >3x new-source spike flagging on materializeFleetWeek
  const manifest = makeTestManifest();
  const wk = weekStartDay(utcDayFromMs(Date.UTC(2026, 11, 28)));
  const store = new Store(":memory:");
  store.declare(FLEET_SQL);
  const rec = new TelemetryReceiver(store, { manifest });
  // Week -2: 2 new sources; Week -1: 2 new sources; Week 0: 12 brand-new sources (> 3x ordinary 2) -> spike = true!
  const submit = (src, dayInt) => rec.accept({
    collect: true,
    rawBody: JSON.stringify({
      v: 1, source: src, day: formatUtcDay(dayInt),
      version: "0.1.0", system: "macos-arm64", age: 1, people: 1, machines: 1, agents: 1,
      count: {}, own: [], crash: []
    }),
    remoteAddress: "192.0.2." + (parseInt(src.slice(-2), 16) % 250 + 1),
    now: (dayInt + 1) * DAY_MS
  });
  submit("00000001", wk - 14); submit("00000002", wk - 14);
  materializeFleetWeek(store, wk - 14, { now: (wk + 20) * DAY_MS });
  submit("00000003", wk - 7); submit("00000004", wk - 7);
  materializeFleetWeek(store, wk - 7, { now: (wk + 20) * DAY_MS });
  for (let i = 10; i < 22; i++) submit("000000" + i.toString(16).padStart(2, "0"), wk);
  const res = materializeFleetWeek(store, wk, { now: (wk + 20) * DAY_MS });
  assert.equal(res.spike, true, ">3x new sources flagged as spike");
});

test("HTTP integration: GET /api/figures returns ETag & 304 on If-None-Match, POST /telemetry respects collect flag, alertModule.start wires live timer", async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stats-http-"));
  fs.writeFileSync(path.join(tmp, "index.html"), "<html>{{styles}}{{preload}}{{boot}}</html>");
  const nowMs = Date.UTC(2026, 11, 29, 12, 0, 0);
  const hub = kernel(t);
  hub.now = () => nowMs;
  const { signIn } = await import("./login.mjs");
  await hub.start();

  // Verify alertModule.start schedules coalesced evaluation on new events without throwing.
  addAlert(hub, { rule: "faults.open > 5", zone: null, then: "tell" }, { owner: true });
  hub.emit("stats.marked", { ref: "swarm", by: "user", level: 0, text: "deploy", data: { title: "deploy" } });
  assert.notEqual(hub.dueAt("alert eval"), undefined, "alertModule.start scheduled coalesced alert eval timer");

  const program = new Program(tmp);
  const { server, shut } = pageServer(hub, { program, owner: true, line: e => e });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const cookie = await signIn(hub, "http://127.0.0.1:" + port);

  const req = (method, urlPath, headers = {}, body = null) => new Promise((resolve, reject) => {
    const r = http.request({ hostname: "127.0.0.1", port, path: urlPath, method, headers: { host: `127.0.0.1:${port}`, cookie, ...headers } }, res => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", c => { data += c; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    r.on("error", reject);
    if (body) r.write(body);
    r.end();
  });

  try {
    const r1 = await req("GET", "/api/figures?names=progress,flow");
    assert.equal(r1.status, 200, r1.body);
    assert.ok(r1.headers.etag, "GET /api/figures returns ETag header");
    const r2 = await req("GET", "/api/figures?names=progress,flow", { "if-none-match": r1.headers.etag });
    assert.equal(r2.status, 304, "If-None-Match matching ETag returns 304 Not Modified");

    // POST /telemetry returns 404 when collect=false, 204 when collect=true!
    const validBody = JSON.stringify({
      v: 1, source: "5c0e9a71", day: formatUtcDay(utcDayFromMs(nowMs) - 1),
      version: "0.1.0", system: "macos-arm64", age: 8, people: 2, machines: 1, agents: 4,
      count: { "task.done.build": 8 }, own: [], crash: []
    });
    const t404 = await req("POST", "/telemetry", { "content-type": "application/json" }, validBody);
    assert.equal(t404.status, 404);
    hub.setTo("collect", true);
    const bootRes = await req("GET", "/api/boot");
    assert.equal(bootRes.status, 200);
    assert.equal(JSON.parse(bootRes.body).collect, true, "owner boot exposes collect=true when receiver is enabled");

    const t204 = await req("POST", "/telemetry", { "content-type": "application/json" }, validBody);
    assert.equal(t204.status, 204);

    // Low disk pauses public telemetry intake with 507 instead of filling the disk.
    hub.live.watch = { ...(hub.live.watch ?? {}), disk: { freeGb: 5, stopUploadsRuns: true, blockWrites: false } };
    const t507 = await req("POST", "/telemetry", { "content-type": "application/json" }, validBody);
    assert.equal(t507.status, 507);
    hub.live.watch.disk.stopUploadsRuns = false;
  } finally {
    await shut();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("TelemetryReceiver enforces per-source daily limit, disk ceiling (507), and keeps zero IP addresses on disk", () => {
  const manifest = makeTestManifest();
  const store = new Store(":memory:");
  store.declare(FLEET_SQL);
  const rec = new TelemetryReceiver(store, { manifest });
  const nowDay = utcDayFromMs(Date.UTC(2026, 11, 31, 12, 0, 0));
  const now = nowDay * DAY_MS + 12 * 3_600_000;
  const bodyFor = (source, dayOffset) => JSON.stringify({
    v: 1, source, day: formatUtcDay(nowDay - dayOffset),
    version: "0.1.0", system: "macos-arm64", age: 1, people: 1, machines: 1, agents: 1,
    count: { "task.done.build": 2 }, own: [], crash: []
  });

  // Same source across distinct IPs hits per-source daily cap on attempt TELEMETRY_PER_SOURCE_DAY + 1.
  for (let i = 0; i < TELEMETRY_PER_SOURCE_DAY; i++) {
    const r = rec.accept({ collect: true, rawBody: bodyFor("deadbeef", i + 1), remoteAddress: "198.51.100." + (i + 1), now });
    assert.equal(r.status, 204);
  }
  const limited = rec.accept({ collect: true, rawBody: bodyFor("deadbeef", TELEMETRY_PER_SOURCE_DAY + 2), remoteAddress: "198.51.100.99", now });
  assert.equal(limited.status, 429);
  assert.match(limited.error, /source/i);

  // Another source from a fresh IP still succeeds.
  const other = rec.accept({ collect: true, rawBody: bodyFor("cafebabe", 1), remoteAddress: "198.51.100.100", now });
  assert.equal(other.status, 204);

  // Disk limits reject with 507 (both diskFull flag and maxDbBytes ceiling).
  assert.equal(rec.accept({ collect: true, rawBody: bodyFor("11223344", 1), remoteAddress: "198.51.100.101", now, diskFull: true }).status, 507);
  assert.equal(rec.accept({ collect: true, rawBody: bodyFor("11223344", 1), remoteAddress: "198.51.100.101", now, maxDbBytes: 1024, dbBytes: 2048 }).status, 507);

  // Zero client IP addresses persisted anywhere in SQLite.
  const tables = store.all("SELECT name FROM sqlite_schema WHERE type='table'").map(r => r.name);
  for (const tbl of tables) {
    assert.doesNotMatch(JSON.stringify(store.all(`SELECT * FROM "${tbl}"`)), /198\.51\.100\./);
  }
  store.close();
});
