import { root, kernel } from "./kernel.mjs";
import { trackFolder } from "./cleanup.mjs";
import { local, through } from "../core/rights.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { describe, test } from "node:test";
import { upload } from "../modules/context/upload.mjs";
import { DB } from "../core/paths.mjs";
const DB_NAME = path.basename(DB);
import {
  classifyDiskLevel,
  classifyWalState,
  DAY_MS,
  decideMemoryAction,
  evaluateHousekeepingLag,
  evaluateProbeResult,
  forecastDiskFull,
  HOUR_MS,
  MINUTE_MS,
  nextLocalHourSchedule,
  planSampleThinning,
  validateDeadManUrl
} from "../core/watch-policy.mjs";
import {
  checkDisk,
  checkMemory,
  checkWal,
  recordHousekeepingOk,
  runProbe,
  runPrune
} from "../modules/watch.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";
import { evaluateHousekeepingRow } from "../modules/watch/maintenance.mjs";

function checkHousekeeping(hub, now) {
  const due = hub.tables.housekeeping.all("WHERE check_at<=? ORDER BY check_at LIMIT 6", now);
  return hub.tx(() => due.map(row => evaluateHousekeepingRow(hub, row, now)));
}

function seeded(seed = 20261231) {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(1664525, x) + 1013904223) >>> 0;
    return x / 0x100000000;
  };
}

describe("K5 pure watch policy (S44, S147, memory, DST, M7.3, S145/S108)", () => {
  test("S44 forecastDiskFull computes 30-day median daily growth and returns null when stable or insufficient (with seeded random)", () => {
    const now = Date.UTC(2026, 11, 31, 4, 0, 0);
    // Stable / shrinking -> null (never invents a fictitious date).
    assert.equal(forecastDiskFull([{ at: now - 5 * DAY_MS, bytes: 1000 }, { at: now, bytes: 1000 }], 10_000, now), null);
    assert.equal(forecastDiskFull([{ at: now - 5 * DAY_MS, bytes: 2000 }, { at: now, bytes: 1000 }], 10_000, now), null);
    assert.equal(forecastDiskFull([{ at: now, bytes: 1000 }], 10_000, now), null);

    // Steady 100 MB/day growth with 10 GB free -> ~100 days.
    const MB = 1024 ** 2;
    const samples = Array.from({ length: 10 }, (_, i) => ({
      at: now - (9 - i) * DAY_MS,
      bytes: 500 * MB + i * 100 * MB
    }));
    const f = forecastDiskFull(samples, 10_000 * MB, now);
    assert.ok(f);
    assert.equal(f.daysLeft, 100);
    assert.match(f.fullMonth, /^\d{4}-\d{2}$/);

    // Seeded random invariant check against a reference median implementation.
    const rand = seeded(1805);
    for (let t = 0; t < 100; t++) {
      const n = 2 + Math.floor(rand() * 20);
      let bytes = 1_000_000;
      const pts = [];
      for (let i = 0; i < n; i++) {
        bytes += Math.round((rand() - 0.35) * 500_000);
        pts.push({ at: now - (n - 1 - i) * DAY_MS, bytes: Math.max(0, bytes) });
      }
      const res = forecastDiskFull(pts, 5_000_000, now);
      const deltas = [];
      for (let i = 1; i < pts.length; i++) deltas.push(pts[i].bytes - pts[i - 1].bytes);
      deltas.sort((a, b) => a - b);
      const med = deltas.length % 2 ? deltas[(deltas.length - 1) / 2] : (deltas[deltas.length / 2 - 1] + deltas[deltas.length / 2]) / 2;
      if (med <= 0) assert.equal(res, null);
      else assert.equal(res.dailyGrowthBytes, Math.round(med));
    }
  });

  test("S44 disk marks, S147 WAL classification, memory restarts, sample thinning and crash retention", () => {
    assert.equal(classifyDiskLevel(50).level, 0);
    assert.equal(classifyDiskLevel(18).mark, 20);
    assert.equal(classifyDiskLevel(8).stopUploadsRuns, true);
    assert.equal(classifyDiskLevel(8).blockWrites, false);
    assert.equal(classifyDiskLevel(1.5).blockWrites, true);
    assert.equal(classifyDiskLevel(1.5).level, 3);

    assert.equal(classifyWalState({ walMb: 100 }).checkpoint, null);
    assert.equal(classifyWalState({ walMb: 300, pinnedBy: ["r1"] }).checkpoint, "PASSIVE");
    const hiActive = classifyWalState({ walMb: 600, activeReaders: 1 });
    assert.equal(hiActive.recycleIdleWindows, true);
    assert.equal(hiActive.checkpoint, "PASSIVE");
    assert.equal(hiActive.deferTruncate, true);
    const hiIdle = classifyWalState({ walMb: 600, activeReaders: 0 });
    assert.equal(hiIdle.checkpoint, "TRUNCATE");

    const now = Date.UTC(2026, 11, 31, 12, 0, 0);
    const m1 = decideMemoryAction({ rssMb: 1200, heapMb: 500, mostMb: 1024, restartTimestamps: [], now });
    assert.equal(m1.exceeded, true);
    assert.equal(m1.again, "memory");
    assert.equal(m1.openTrouble, false);
    const m3 = decideMemoryAction({ rssMb: 1200, heapMb: 500, mostMb: 1024, restartTimestamps: [now - 2 * HOUR_MS, now - HOUR_MS], now });
    assert.equal(m3.openTrouble, true);

    // Sample thinning: <2d raw, 2-30d 10-min, >=30d hourly.
    const rows = [
      { id: 1, at: now - 35 * DAY_MS + 1000, machine: "here" },
      { id: 2, at: now - 35 * DAY_MS + 5000, machine: "here" }, // same hour -> drop
      { id: 3, at: now - 5 * DAY_MS + 1000, machine: "here" },
      { id: 4, at: now - 5 * DAY_MS + 5000, machine: "here" }, // same 10m -> drop
      { id: 5, at: now - 1 * HOUR_MS, machine: "here" },
      { id: 6, at: now - 1 * HOUR_MS + 1000, machine: "here" } // < 2d -> keep both
    ];
    const thin = planSampleThinning(rows, { now });
    assert.deepEqual(thin.dropIds, [2, 4]);
    assert.equal(thin.keep.length, 4);

    // Open-trouble crash reports retained past 90 days.
  });

  test("DST-safe local calendar nightly scheduler handles spring-forward and fall-back without skipping or doubling", () => {
    // America/New_York spring forward: 2026-03-08 02:00 does not exist (jumps 01:59 -> 03:00 EDT).
    const beforeSpring = Date.parse("2026-03-08T06:30:00Z"); // 01:30 EST
    const springSched = nextLocalHourSchedule({ nowMs: beforeSpring, targetHour: 2, timeZone: "America/New_York" });
    assert.equal(springSched.localDate, "2026-03-08");
    // Must land at 03:00 EDT (07:00Z), first available time on 2026-03-08 >= 02:00.
    assert.equal(new Date(springSched.at).toISOString(), "2026-03-08T07:00:00.000Z");

    // America/New_York fall back: 2026-11-01 01:00..01:59 happens twice. Once 2026-11-01 ran, next must be 2026-11-02!
    const duringFallBack = Date.parse("2026-11-01T05:30:00Z"); // 01:30 EDT (first 01:30)
    const afterRan = nextLocalHourSchedule({
      nowMs: duringFallBack,
      targetHour: 1,
      lastRanLocalDate: "2026-11-01",
      timeZone: "America/New_York"
    });
    assert.equal(afterRan.localDate, "2026-11-02");
  });

  test("M7.3 probe streak dedup, S145/S108 lag evaluator and deadManUrl local-owner enforcement", () => {
    // Passing probe failures retry before notifying (threshold = 3).
    const f1 = evaluateProbeResult({ ok: false, stage: "tls", error: "handshake failed" }, { prevFailing: false, fails: 0 });
    assert.equal(f1.notify, false);
    assert.equal(f1.retrying, true);
    assert.equal(f1.fails, 1);
    assert.equal(f1.stage, "tls");
    const f2 = evaluateProbeResult({ ok: false, stage: "tls", error: "handshake failed" }, { prevFailing: true, prevStage: "tls", fails: f1.fails, prevNotified: f1.notified });
    assert.equal(f2.notify, false);
    assert.equal(f2.retrying, true);
    assert.equal(f2.fails, 2);
    const f3 = evaluateProbeResult({ ok: false, stage: "tls", error: "handshake failed" }, { prevFailing: true, prevStage: "tls", fails: f2.fails, prevNotified: f2.notified });
    assert.equal(f3.notify, true);
    assert.equal(f3.retrying, false);
    assert.equal(f3.notified, true);
    assert.equal(f3.fails, 3);
    // Same failing stage in same streak -> notify suppressed!
    const f4 = evaluateProbeResult({ ok: false, stage: "tls", error: "handshake failed" }, { prevFailing: true, prevStage: "tls", fails: f3.fails, prevNotified: f3.notified });
    assert.equal(f4.notify, false);
    // Stage change after notified -> notifies once for the new stage.
    const f5 = evaluateProbeResult({ ok: false, stage: "cert", error: "CERT_HAS_EXPIRED" }, { prevFailing: true, prevStage: "tls", fails: f4.fails, prevNotified: f4.notified });
    assert.equal(f5.notify, true);
    // Recovery resets fails and flags recovered.
    const rec = evaluateProbeResult({ ok: true, certDays: 60, keyDays: 200 }, { prevFailing: true, prevStage: "cert", fails: f5.fails, prevNotified: f5.notified });
    assert.equal(rec.ok, true);
    assert.equal(rec.fails, 0);
    assert.equal(rec.notified, false);
    assert.equal(rec.recovered, true);
    // Expiring cert warns immediately even on ok response.
    const certWarn = evaluateProbeResult({ ok: true, certDays: 7, keyDays: 200 }, { certWarnDays: 14, prevFailing: false });
    assert.equal(certWarn.certExpiring, true);
    assert.equal(certWarn.notify, true);

    assert.equal(evaluateHousekeepingLag({ next_due: 1000, max_lag_ms: 500 }, 1400).overdue, false);
    assert.equal(evaluateHousekeepingLag({ next_due: 1000, max_lag_ms: 500 }, 1600).level, 2);
    assert.equal(evaluateHousekeepingLag({ next_due: 1000, max_lag_ms: 500 }, 2100).escalate, true);
    assert.equal(evaluateHousekeepingLag({ next_due: 1000, max_lag_ms: 500 }, 2100).level, 3);

    assert.throws(() => validateDeadManUrl("http://hc.example.test/ping", local), { code: "usage" });
    assert.equal(validateDeadManUrl("https://hc.example.test/ping", local), "https://hc.example.test/ping");
    assert.throws(() => validateDeadManUrl("https://hc.example.test/ping", { role: "user", remote: true }), e => e.code === "right");
    assert.throws(() => validateDeadManUrl("https://hc.example.test/ping", { role: "admin" }), e => e.code === "right");
    assert.throws(() => validateDeadManUrl("https://hc.example.test/ping", { role: "user", agent: true }), e => e.code === "right");
  });
});

describe("K5 watch module integration (P4 health, S44 pruning/disk, S147 WAL, M7.3 probe, S145/S108 housekeeping)", () => {
  test("S44 one kernel pass keeps protected evidence and applies inherited horizons across a year", async t => {
    const hub = kernel(t);
    openZone(hub, "short", { keep: { events: 10, details: 5 } }, "user");
    openZone(hub, "long", { keep: { events: null, details: null } }, "user");
    const now = hub.now();
    hub.now = () => now;
    const kinds = ["task.added", "notice.settled", "edge.decided", "decision.made", "access.changed"];
    hub.tx(() => {
      for (let days = 1; days <= 365; days++) {
        for (const kind of kinds) hub.emit(kind, { zone: "short.child", at: now - days * DAY_MS, detail: "trace" });
        hub.emit("task.added", { zone: "long", at: now - days * DAY_MS, detail: "important" });
      }
      hub.store.run("UPDATE reader SET seq=? WHERE name='on' OR name LIKE 'follow %'", hub.seq);
    });
    const plans = hub.store.all("EXPLAIN QUERY PLAN SELECT seq FROM event WHERE seq>? AND seq<=? ORDER BY seq LIMIT 3000", 0, hub.seq);
    assert.match(plans[0].detail, /SEARCH event USING INTEGER PRIMARY KEY/);
    await hub.thin();
    assert.equal(hub.events.count("zone='short.child' AND kind='task.added'"), 10);
    assert.equal(hub.events.count("zone='short.child' AND kind='task.added' AND detail IS NOT NULL"), 5);
    assert.equal(hub.events.count("zone='long' AND detail IS NOT NULL"), 365);
    for (const kind of kinds.slice(1)) assert.equal(hub.events.count("kind=?", kind), 365);
    assert.ok(hub.history().complete > 1);
    const before = hub.events.count();
    await hub.thin();
    assert.equal(hub.events.count(), before);
  });

  test("S44 pending jobs pin their reference, unconfigured zones keep the hub's horizons", async t => {
    const hub = kernel(t), now = hub.now();
    hub.setTo("keepEvents", 7);
    hub.setTo("keepDetails", 2);
    openZone(hub, "quiet", {}, "user");
    const mark = (ref, days, kind = "task.added") => hub.emit(kind, {
      ref, zone: "quiet", at: now - days * DAY_MS, detail: "proof"
    }).seq;
    const pending = mark("task/T1", 600);
    const expired = mark("task/T2", 8);
    const small = mark("task/T3", 3);
    const decision = mark("notice/9", 600, "notice.settled");
    hub.store.run("UPDATE reader SET seq=? WHERE name='on' OR name LIKE 'follow %'", hub.seq);
    const wait = hub.commit(() => hub.order("watch.check", { key: "pending", ref: "task/T1", at: now + DAY_MS }),
      { device: "local", caller: "user", key: "pending", call: "check", waits: true });
    const stopped = assert.rejects(wait, /stopping/);
    await hub.thin();
    assert.equal(hub.events.get(pending)?.detail, "proof");
    assert.equal(hub.events.get(expired), undefined);
    assert.equal(hub.events.get(small).detail, null);
    assert.equal(hub.events.get(decision).detail, "proof");
    await hub.close();
    hub.store.close();
    await stopped;
  });

  test("P4 only a human global administrator gets the operational snapshot through a scoped window", t => {
    const dir = fs.mkdtempSync(path.join(root, "p4-"));
    const hub = kernel(t, path.join(dir, DB_NAME));
    for (const [name, zone] of [["local-admin", "docs"], ["global-admin", "*"]]) {
      hub.tables.person.add({ id: name, salt: "test", at: 1 });
      hub.tables.granted.add({ person: name, zone, level: 5, at: 1, by: "user" });
    }
    const read = (name, what) => hub.read(what, {}, { name, person: name, trust: "member" });
    assert.throws(() => read("local-admin", "health"), { status: 404 });
    assert.throws(() => read("local-admin", "backups"), { status: 404 });
    const window = through(hub, { name: "local-admin", person: "local-admin", trust: "member" });
    assert.throws(() => window.health(), { status: 403, code: "right" });
    assert.equal(read("global-admin", "health").life, 1);
    assert.deepEqual(read("global-admin", "backups"), []);
  });

  test("S44 permanent zone retains every class but drops unpinned detail", async t => {
    const hub = kernel(t);
    openZone(hub, "audit", { keep: { events: null, details: 1 } }, "user");
    const at = hub.now() - 60 * DAY_MS;
    const rows = ["member.changed", "hub.clock", "session.progress"].map(kind =>
      hub.emit(kind, { zone: "audit", ref: "task/T1", at, data: { by: 5 }, detail: "old detail" }).seq);
    hub.store.run("UPDATE reader SET seq=? WHERE name='on' OR name LIKE 'follow %'", hub.seq);
    await hub.thin();
    assert.deepEqual(rows.map(id => hub.events.get(id)?.detail), [null, null, null]);
  });

  test("M7.3 an external owner cannot configure the monitor and malformed JSON is a usage error", async t => {
    const hub = kernel(t);
    const set = (value, caller) => hub.do("set", { args: { name: "deadManUrl", value } }, caller);
    await assert.rejects(set("https://monitor.example.test", { ...local, proof: "device", external: true }),
      error => error.code === "right" || error.status === 403);
    await assert.rejects(set('"unterminated', local), { code: "usage" });
    assert.equal(hub.setting("deadManUrl"), "");
  });

  test("M7.3 the real child probes only /healthz and classifies an upstream failure", async t => {
    const hub = kernel(t);
    const seen = [];
    const server = http.createServer((req, res) => {
      seen.push(req.url);
      res.writeHead(seen.length === 1 ? 200 : 502).end();
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const publicUrl = "http://127.0.0.1:" + server.address().port + "/line";
    assert.equal((await runProbe(hub, { publicUrl })).ok, true);
    assert.equal((await runProbe(hub, { publicUrl })).stage, "tunnel");
    assert.deepEqual(seen, ["/healthz", "/healthz"]);
  });

  test("M7.3 collector-only hub probes /telemetry expecting 404 and flags 5xx as tunnel failure", async t => {
    const hub = kernel(t);
    hub.setTo("collect", true);
    const seen = [];
    const server = http.createServer((req, res) => {
      seen.push(req.url);
      res.writeHead(seen.length === 1 ? 404 : 502).end();
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const publicUrl = "http://127.0.0.1:" + server.address().port + "/line";
    assert.equal((await runProbe(hub, { publicUrl })).ok, true);
    assert.equal((await runProbe(hub, { publicUrl })).stage, "tunnel");
    assert.deepEqual(seen, ["/telemetry", "/telemetry"]);
  });

  test("P4 health read assembles in < 50 ms with 300 sessions, offline peers report { online: false, since } and backups is sanitized", async t => {
    const dir = fs.mkdtempSync(path.join(root, "watch-health-"));
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    const dbFile = path.join(dir, "state", DB_NAME);
    const hub = kernel(t, dbFile);
    await hub.start();

    // Seed 300 sessions and an offline neighbor peer.
    hub.tx(() => {
      for (let i = 0; i < 300; i++) {
        hub.tables.session.add({ name: `agent-${i}`, role: "build", state: i % 2 ? "working" : "idle", zone: "core", model: "astra", since: hub.now() - i * 1000 });
      }
      hub.store.run("INSERT OR REPLACE INTO neighbor (id, host, pin) VALUES ('laptop', '127.0.0.1:9999', 'pin-1')");
    });

    hub.live.watch.database.pinnedBy = ["owner-private"];
    const t0 = performance.now();
    const h = hub.read("health");
    assert.equal("pinnedBy" in h.database, false);
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 50, `health read took ${elapsedMs.toFixed(2)} ms`);
    assert.equal(h.mode, "normal");
    assert.equal(h.life, 1);
    assert.equal(typeof h.memory.rss, "number");
    assert.equal(h.line.peers.laptop.online, false);
    for (const [query, args] of [
      ["SELECT life FROM board WHERE life>0 ORDER BY life DESC LIMIT 1", []],
      ["SELECT id FROM neighbor WHERE id>'' ORDER BY id LIMIT 1000", []],
      ["SELECT job FROM housekeeping WHERE check_at<=? ORDER BY check_at LIMIT 6", [hub.now()]],
      ["SELECT at,machine FROM sample WHERE (at,machine)>(?,?) AND at<? ORDER BY at,machine LIMIT 200", [0, "", hub.now()]],
      ["SELECT 1 FROM job j JOIN answer a ON a.body=CAST(j.id AS TEXT) WHERE j.ref=? AND a.state='begun' LIMIT 1", ["task/T1"]]
    ]) {
      const plan = hub.store.all("EXPLAIN QUERY PLAN " + query, ...args).map(row => row.detail).join("\n");
      assert.match(plan, /SEARCH/);
      assert.doesNotMatch(plan, /SCAN|TEMP B-TREE/);
    }
    assert.equal(typeof h.line.peers.laptop.since, "number");

    // Re-exported generation & advanceGeneration work on hub.modules.watch (seam for make-helm).
    const g0 = hub.modules.watch.generation(hub);
    assert.equal(g0.life, 1);
    const g1 = hub.modules.watch.advanceGeneration(hub, { receiptId: "helm-seam-1", note: "takeover" });
    assert.equal(g1.life, 2);
    assert.equal(hub.read("health").life, 2);

    // Run server.backup + sanitized backups read.
    const request = { key: "manual", options: { why: "hand" } };
    const bRes = await hub.do("server.backup", request, local);
    assert.equal((await hub.do("server.backup", request, local)).id, bRes.id);
    assert.equal(hub.events.count("kind='backup.made'"), 1);
    assert.equal(bRes.ok, true);
    const list = hub.read("backups", { limit: 10 });
    assert.equal(list.length, 1);
    assert.equal(list[0].tried, true);
    // Must not leak local filesystem paths or digests.
    assert.doesNotMatch(JSON.stringify(list), /state\/backups|sha256|objects\//);

    // Manual caller cannot pass --why night or update.
    await assert.rejects(
      hub.do("server.backup", { options: { why: "night" } }, local),
      e => e.code === "usage"
    );
  });

  test("S44 a low disk stops a write and an upload before they reserve bytes", async t => {
    const hub = kernel(t);
    hub.tables.zone.add({ id: "docs", title: "Docs", opened: 1 });
    await checkDisk(hub, { freeBytes: 3 * 1024 ** 3, stateBytes: 100 * 1024 ** 2 });
    await assert.rejects(hub.do("write", { args: { where: "docs:/a", text: "hello" } }), { status: 507 });
    const scope = { device: "dev", who: "alice", person: "alice", boundary: "" };
    await assert.rejects(upload(hub, scope, "a".repeat(64), Buffer.from("x"), { length: 1, bytes: 1 }), { status: 507 });
    assert.equal(hub.tables.artifact.count(), 0);
    assert.equal(hub.live.uploads.size, 0);
  });

  test("S44 owner status explains a disk stop and clears it on the next successful probe", async t => {
    const hub = kernel(t);
    for (const freeBytes of [0, 40 * 1024 ** 3]) {
      await checkDisk(hub, { freeBytes, stateBytes: 1 });
      for (const name of ["health", "state"]) {
        const status = hub.read(name), words = hub.reads.get(name).words;
        assert.equal(status.blockedBy, freeBytes ? undefined : "full");
        if (freeBytes) assert.doesNotMatch(words(status, "en"), /[Ff]ree some space/);
        else {
          assert.match(words(status, "en"), /[Ff]ree some space/);
          assert.match(words(status, "zh"), /清理磁盘/);
        }
      }
    }
  });

  test("S44 disk reserve blocks member writes with full; batched pruning honors zone retention & protects audit/trouble/unread/crash", async t => {
    const dir = fs.mkdtempSync(path.join(root, "watch-s44-"));
    const stateDir = path.join(dir, "state");
    fs.mkdirSync(path.join(stateDir, "crash"), { recursive: true });
    const dbFile = path.join(stateDir, DB_NAME);
    const hub = kernel(t, dbFile);
    await hub.start();

    openZone(hub, "short", { keep: { events: 10, details: 5, runs: 10, messages: null } }, "user");
    openZone(hub, "forever", { keep: { events: null, details: null, runs: null, messages: null } }, "user");

    const now = hub.now();
    const oldAt = now - 30 * DAY_MS;

    // Insert old events across zones: ordinary, audit/decision, open-trouble pinned, and unread reaction.
    let ordinarySeq, auditSeq, pinnedSeq, foreverSeq;
    hub.tx(() => {
      ordinarySeq = hub.emit("task.added", { zone: "short", at: oldAt, text: "old normal", detail: "verbose detail" }).seq;
      auditSeq = hub.emit("access.changed", { zone: "short", at: oldAt, text: "audit row" }).seq;
      pinnedSeq = hub.emit("task.added", { zone: "short", at: oldAt, text: "trouble evidence", detail: "keep me", ref: "task/T-pinned" }).seq;
      foreverSeq = hub.emit("task.added", { zone: "forever", at: oldAt, text: "permanent zone" }).seq;
      // Open trouble referencing pinnedSeq and an old crash file.
      hub.store.run(
        `INSERT INTO trouble (cause, class, state, what, log, thing, task, first, last, report)
         VALUES ('c1', 'hub', 'open', 'open issue', ?, 'task/T-pinned', 'T-pinned', ?, ?, ?)`,
        pinnedSeq, now, now, "old-pinned.json"
      );
    });
    // Age committed events to 30 days ago and advance active readers past them.
    hub.store.run("UPDATE event SET at = ? WHERE seq IN (?, ?, ?, ?)", oldAt, ordinarySeq, auditSeq, pinnedSeq, foreverSeq);
    hub.store.run("UPDATE reader SET seq = ? WHERE name NOT IN ('head', 'gap')", foreverSeq + 10);

    // Write two 120-day-old crash files: one pinned by open trouble, one unreferenced.
    const oldTs = (now - 120 * DAY_MS) / 1000;
    const pinnedCrash = path.join(stateDir, "crash", "old-pinned.json");
    const staleCrash = path.join(stateDir, "crash", "old-stale.json");
    const recentCrash = path.join(stateDir, "crash", "recent.json");
    fs.writeFileSync(recentCrash, "{}");
    fs.writeFileSync(pinnedCrash, "{}");
    fs.writeFileSync(staleCrash, "{}");
    fs.utimesSync(pinnedCrash, oldTs, oldTs);
    fs.utimesSync(staleCrash, oldTs, oldTs);

    await runPrune(hub, { now, stateDir });
    assert.ok(hub.history().complete > ordinarySeq, "expiry advances the kernel history gap");
    assert.equal(hub.store.get("SELECT seq FROM event WHERE seq = ?", ordinarySeq), undefined, "ordinary expired event pruned");
    assert.ok(hub.store.get("SELECT seq FROM event WHERE seq = ?", auditSeq), "audit/access event retained");
    assert.ok(hub.store.get("SELECT seq FROM event WHERE seq = ?", pinnedSeq), "open-trouble evidence retained");
    assert.ok(hub.store.get("SELECT seq FROM event WHERE seq = ?", foreverSeq), "permanent zone event retained");
    assert.equal(fs.existsSync(pinnedCrash), true, "open-trouble crash file retained past 90d");
    assert.equal(fs.existsSync(staleCrash), false, "unreferenced old crash file pruned");
    assert.equal(fs.existsSync(recentCrash), true, "recent evidence is kept even when not pinned");

    // Module-declared keep:"ever" events (e.g. notice.settled) are NEVER pruned by S44.
    const everSeq = hub.emit("notice.settled", { zone: "short", ref: "notice/1", by: "user", data: { id: 1 } }).seq;
    hub.store.run("UPDATE event SET at = ? WHERE seq = ?", oldAt, everSeq);
    hub.store.run("UPDATE reader SET seq = ? WHERE name NOT IN ('head', 'gap')", everSeq + 5);
    await runPrune(hub, { now, stateDir });
    assert.ok(hub.store.get("SELECT seq FROM event WHERE seq = ?", everSeq), "keep:ever event must never be pruned");

    // Disk reserve check: crossing block mark (2 GiB) blocks member writes with code=full while permitting server.rest.
    await checkDisk(hub, { freeBytes: 1.5 * 1024 ** 3, stateBytes: 100 * 1024 ** 2, now });
    await assert.rejects(
      hub.do("zone.open", { words: ["blocked", "Blocked"] }, local),
      e => e.code === "full"
    );
    const restStatus = await hub.do("server.rest", {}, local);
    assert.equal(restStatus.ok, true);
  });

  test("S147 WAL monitor records pinned readers > 256 MiB, recycles idle windows > 512 MiB without interrupting active readers, and TRUNCATEs when clear", async t => {
    const dir = fs.mkdtempSync(path.join(root, "watch-wal-"));
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    const dbFile = path.join(dir, "state", DB_NAME);
    const hub = kernel(t, dbFile);
    await hub.start();

    const now = hub.now();
    let idleClosed = false;
    let activeClosed = false;
    hub.live.windows = new Map([
      ["idle-win", { lastUsed: now - 60_000, active: false, close: () => { idleClosed = true; } }],
      ["active-win", { lastUsed: now - 5_000, active: true, close: () => { activeClosed = true; } }]
    ]);

    // > 256 MiB: PASSIVE + record pinned readers, does not close windows.
    const w1 = await checkWal(hub, { walBytes: 300 * 1024 ** 2, now });
    assert.equal(w1.decision.checkpoint, "PASSIVE");
    assert.ok(w1.pinnedBy.length >= 2);
    assert.equal(idleClosed, false);
    assert.equal(activeClosed, false);

    // > 512 MiB with active reader: recycles idle window ONLY, NEVER interrupts active reader, defers TRUNCATE!
    const w2 = await checkWal(hub, { walBytes: 600 * 1024 ** 2, now });
    assert.equal(idleClosed, true);
    assert.equal(activeClosed, false);
    assert.equal(w2.decision.deferTruncate, true);
    assert.equal(w2.decision.checkpoint, "PASSIVE");

    // Once active reader finishes, TRUNCATE executes cleanly without stalling main thread!
    hub.live.windows.clear();
    const w3 = await checkWal(hub, { walBytes: 600 * 1024 ** 2, now });
    assert.equal(w3.decision.checkpoint, "TRUNCATE");
    assert.equal(w3.checkpointed.mode, "TRUNCATE");
    assert.equal(w3.checkpointed.busy, 0);
  });

  test("S108 startup and the nightly check mend only confirmed local orphans; a recurrence opens loose.end", { timeout: 6000 }, async t => {
    const hub = kernel(t), { task, trouble, session, lease, housekeeping } = hub.tables;
    const now = hub.now();
    session.add({ name: "done", role: "build", state: "closed", origin: "hub", since: now, ended: now });
    const work = addTask(hub, { title: "Finish work", zone: "core", state: "doing", owner: "done" }, "user");
    task.set(work.id, { branch: "work/preserve" });
    await hub.start();
    assert.equal(task.get(work.id).state, "ready");
    assert.equal(task.get(work.id).branch, "work/preserve");

    task.set(work.id, { state: "doing", owner: "done" });
    const repair = addTask(hub, { title: "Repair", zone: "core", state: "dropped" }, "user");
    trouble.add({ id: 42, class: "hub", state: "helped", helper: repair.id, first: now, last: now, title: "Interrupted repair" });
    for (const machine of ["here", "away"]) {
      session.add({ name: machine, role: "build", origin: "hub", machine, shift: 1, state: "working", since: now });
      hub.store.run(`INSERT INTO shift(session,n,kind,state,harness,writer,began,ended,released,why)
        VALUES(?,1,'program','closed','play',?,?,?,?,'program ended')`, machine, machine, now, now, now);
      lease.add({ id: machine, node: machine, session: "done", person: "user", what: "work", state: "held",
        epoch: [1, 1], request: {}, digest: machine, takes: {}, ahead: now, asked: now });
    }
    hub.tables.run.add({ id: 71, state: "running", at: now - HOUR_MS, began: now - HOUR_MS, epoch: [1, 1], needs: { minutes: 1 } });
    const checked = Promise.withResolvers();
    t.after(hub.listen(() => { if (housekeeping.get("check").last_ok) checked.resolve(); }));
    hub.tx(() => housekeeping.set("check", { next_due: now, check_at: now }));
    hub.reactions.settle();
    await checked.promise;
    assert.equal(session.get("here").state, "idle");
    assert.equal(session.get("away").state, "working");
    assert.equal(lease.get("here").state, "ended");
    assert.equal(lease.get("away").state, "held");
    assert.equal(trouble.get(42).state, "human");
    assert.equal(hub.tables.run.get(71).state, "lost");
    assert.equal(task.get(work.id).state, "ready");
    assert.equal(trouble.count("code='loose.end'"), 1);
  });

  test("S145 one hour asleep starts the three missed checks before raising any overdue trouble", { timeout: 6000 }, async t => {
    const hub = kernel(t);
    await hub.start();
    const now = hub.now() + HOUR_MS;
    hub.store.run("UPDATE housekeeping SET check_at=? WHERE job IN ('clean','backup','check')", now + DAY_MS);
    const tasks = ["memory", "wal", "public-probe"];
    const done = Promise.withResolvers();
    const unlisten = hub.listen(() => {
      if (tasks.every(job => hub.tables.housekeeping.get(job).last_ok === now)) done.resolve();
    });
    t.after(unlisten);
    hub.now = () => now;
    hub.reactions.settle();
    await done.promise;
    assert.equal(hub.events.count("kind='hub.overdue'"), 0);
    assert.equal(hub.tables.trouble.count("thing LIKE 'housekeeping/%' AND solved IS NULL"), 0);
    for (const job of tasks) assert.ok(hub.tables.housekeeping.get(job).check_at > now);
  });

  test("S145/S108 housekeeping preserves overdue across restart without duplicating trouble, escalates at 2x lag, and clears on success", async t => {
    const dir = fs.mkdtempSync(path.join(root, "watch-hk-"));
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    const dbFile = path.join(dir, "state", DB_NAME);
    const hub1 = kernel(t, dbFile);
    await hub1.start();

    const base = hub1.now();
    // Put backup row at 1.4x lag (between 1x and 2x max_lag_ms); kernel due fires automatically on commit!
    hub1.tx(() => {
      hub1.store.run(
        "UPDATE housekeeping SET next_due = ?, max_lag_ms = ?, check_at = ?, last_err = ?, err_text = ? WHERE job = 'backup'",
        base - 7_000, 5_000, base - 7_000, base - 6_000, "transient disk error"
      );
    });
    // Ensure due fires if not already fired synchronously by reactions.settle().
    const beforeCheck = hub1.store.get("SELECT * FROM housekeeping WHERE job = 'backup'");
    if (beforeCheck.trouble == null) checkHousekeeping(hub1, base);
    const openedRow = hub1.store.get("SELECT * FROM housekeeping WHERE job = 'backup'");
    assert.ok(openedRow.trouble != null, "overdue trouble opened once");
    assert.equal(openedRow.escalated, 0);
    assert.equal(hub1.store.all("SELECT seq FROM event WHERE kind = 'hub.overdue'").length, 1);

    // Simulate hub restart while STILL overdue!
    await hub1.close();
    hub1.store.close();

    const hub2 = kernel(t, dbFile);
    await hub2.start();
    const rowAfterRestart = hub2.store.get("SELECT * FROM housekeeping WHERE job = 'backup'");
    assert.equal(rowAfterRestart.next_due, base - 7_000, "restart must NOT reset overdue deadline");
    assert.ok(rowAfterRestart.trouble != null, "overdue trouble marker preserved across restart");
    assert.equal(hub2.store.all("SELECT seq FROM event WHERE kind = 'hub.overdue'").length, 1, "no duplicate overdue trouble on restart");

    // Re-checking before 2x lag (base + 2_000 -> lag 9_000 < 10_000) does NOT duplicate or escalate.
    const r2 = checkHousekeeping(hub2, base + 2_000);
    assert.equal(r2.filter(x => x.emitted).length, 0);

    // Crossing 2 * max_lag_ms (base + 4_000 -> lag 11_000 >= 10_000) escalates that SAME row to level 3!
    const r3 = checkHousekeeping(hub2, base + 4_000);
    const esc = r3.find(x => x.job === "backup");
    assert.ok(esc?.emitted);
    assert.equal(esc.emitted.kind, "escalated");
    assert.equal(esc.emitted.level, 3);

    // Reaching nightly backup due queues one durable watch.backup job per local date (deduped if fired again).
    const bRow = hub2.store.get("SELECT * FROM housekeeping WHERE job = 'backup'");
    const { watch: watchMod } = await import("../modules/watch.mjs");
    hub2.tx(() => watchMod.due["watch.housekeeping"].run(hub2, { ...bRow, next_due: base + 5000, check_at: base + 5000 }));
    hub2.tx(() => watchMod.due["watch.housekeeping"].run(hub2, { ...bRow, next_due: base + 5000, check_at: base + 5000 }));
    assert.equal(hub2.store.value("SELECT count(*) FROM job WHERE kind = 'watch.backup'"), 1);
    // Cancel the queued test job so it does not launch a background backup during hub2 teardown.
    hub2.store.run("UPDATE job SET state = 'done' WHERE kind = 'watch.backup'");

    // Actual success clears err_text, clears trouble and advances next_due!
    const cleared = recordHousekeepingOk(hub2, "backup", base + 5_000);
    assert.equal(cleared.err_text, null);
    assert.equal(cleared.trouble, null);
    assert.equal(hub2.tables.trouble.count("thing='housekeeping/backup' AND solved IS NULL"), 0);
    assert.equal(hub2.events.count("kind='trouble.solved' AND ref=?", "trouble/" + openedRow.trouble), 1);
    assert.equal(cleared.escalated, 0);
    assert.ok(cleared.next_due > base + 5_000);
  });

  test("M7.3 public probe reports failing stage once per streak, checks certDays, and deadManUrl sends zero board content; memory restart opens trouble on 3rd", async t => {
    const dir = fs.mkdtempSync(path.join(root, "watch-probe-"));
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    const dbFile = path.join(dir, "state", DB_NAME);
    const hub = kernel(t, dbFile);
    await hub.start();

    const baseNow = hub.now();
    // Passing 502 during an address changeover: attempts 1 & 2 retry quickly (1m, 2m) with zero troubles/tasks/notices.
    const t1 = await runProbe(hub, {
      now: baseNow,
      publicUrl: "https://swarm.example.test",
      probeFn: async () => ({ ok: false, stage: "tunnel", error: "HTTP 502" })
    });
    assert.equal(t1.notify, false);
    assert.equal(t1.retrying, true);
    assert.equal(t1.stage, "tunnel");
    assert.equal(hub.tables.housekeeping.get("public-probe").retry_at, baseNow + MINUTE_MS);
    assert.equal(hub.tables.trouble.count("thing = 'front/here'"), 0);
    assert.equal(hub.tables.task.count("kind = 'fix'"), 0);

    // Recovery after a passing 502 resets streak and opens zero troubles.
    const briefOk = await runProbe(hub, {
      now: baseNow + MINUTE_MS,
      publicUrl: "https://swarm.example.test",
      probeFn: async () => ({ ok: true, stage: "ok", certDays: 45, keyDays: 300 })
    });
    assert.equal(briefOk.ok, true);
    assert.equal(briefOk.fails, 0);
    assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind = 'hub.front'"), 0);

    // Persistent 502: 1st & 2nd schedule short retries (1m, 2m); 3rd opens localized front.tunnel trouble + notice, 0 repair tasks.
    const p1 = await runProbe(hub, {
      now: baseNow + 2 * MINUTE_MS,
      publicUrl: "https://swarm.example.test",
      probeFn: async () => ({ ok: false, stage: "tunnel", error: "HTTP 502" })
    });
    assert.equal(p1.notify, false);
    assert.equal(hub.tables.housekeeping.get("public-probe").retry_at, baseNow + 3 * MINUTE_MS);

    const p2 = await runProbe(hub, {
      now: baseNow + 3 * MINUTE_MS,
      publicUrl: "https://swarm.example.test",
      probeFn: async () => ({ ok: false, stage: "tunnel", error: "HTTP 502" })
    });
    assert.equal(p2.notify, false);
    assert.equal(hub.tables.housekeeping.get("public-probe").retry_at, baseNow + 5 * MINUTE_MS);
    assert.equal(hub.tables.trouble.count("thing = 'front/here'"), 0);

    const p3 = await runProbe(hub, {
      now: baseNow + 5 * MINUTE_MS,
      publicUrl: "https://swarm.example.test",
      probeFn: async () => ({ ok: false, stage: "tunnel", error: "HTTP 502" })
    });
    assert.equal(p3.notify, true);
    assert.equal(p3.stage, "tunnel");

    // 4th failure in same streak suppresses duplicate hub.front event.
    const p4 = await runProbe(hub, {
      now: baseNow + 15 * MINUTE_MS,
      publicUrl: "https://swarm.example.test",
      probeFn: async () => ({ ok: false, stage: "tunnel", error: "HTTP 502" })
    });
    assert.equal(p4.notify, false);
    const frontEvents = hub.store.all("SELECT seq, data FROM event WHERE kind = 'hub.front'");
    assert.equal(frontEvents.length, 1);

    // Trouble and notice are in the owner's language (default zh) with zero repair tasks in unopened "swarm".
    const frontTrouble = hub.tables.trouble.first("WHERE thing = 'front/here' AND solved IS NULL");
    assert.ok(frontTrouble);
    assert.equal(frontTrouble.code, "front.tunnel");
    assert.equal(frontTrouble.state, "human");
    assert.equal(frontTrouble.title, "对外公网地址无响应");
    assert.equal(hub.tables.task.count("kind = 'fix'"), 0);
    const frontNotice = hub.tables.notice.first("WHERE source = ? AND state = 'open'", "trouble/" + frontTrouble.id);
    assert.ok(frontNotice);
    assert.equal(frontNotice.title, "对外公网地址无响应");
    assert.match(frontNotice.why, /HTTP 502.*检查/);

    // Recovery auto-closes the front trouble AND its notice, and sends zero-content dead-man ping.
    let deadPayload = null;
    const p5 = await runProbe(hub, {
      now: baseNow + 25 * MINUTE_MS,
      publicUrl: "https://swarm.example.test",
      probeFn: async () => ({ ok: true, stage: "ok", certDays: 45, keyDays: 300 }),
      deadManUrl: "https://hc.example.test/abc",
      deadManFetch: async (_url, body) => { deadPayload = body; }
    });
    assert.equal(p5.ok, true);
    assert.deepEqual(Object.keys(deadPayload).sort(), ["at", "ok"]);
    assert.equal(hub.tables.trouble.get(frontTrouble.id).state, "solved");
    assert.equal(hub.tables.trouble.get(frontTrouble.id).how, "itself");
    assert.equal(hub.tables.notice.get(frontNotice.id).state, "gone");

    // Expiring cert warns immediately and closes once renewed.
    const certExp = await runProbe(hub, {
      now: baseNow + 35 * MINUTE_MS,
      publicUrl: "https://swarm.example.test",
      probeFn: async () => ({ ok: true, stage: "ok", certDays: 7, keyDays: 300 })
    });
    assert.equal(certExp.notify, true);
    assert.equal(certExp.stage, "cert");
    const certRow = hub.tables.trouble.first("WHERE thing = 'front/here' AND code = 'front.cert' AND solved IS NULL");
    assert.ok(certRow);
    assert.equal(hub.tables.task.count("kind = 'fix'"), 0);
    await runProbe(hub, {
      now: baseNow + 45 * MINUTE_MS,
      publicUrl: "https://swarm.example.test",
      probeFn: async () => ({ ok: true, stage: "ok", certDays: 7, keyDays: 300 })
    });
    assert.equal(hub.tables.trouble.get(certRow.id).solved, null);
    await runProbe(hub, {
      now: baseNow + 55 * MINUTE_MS,
      publicUrl: "https://swarm.example.test",
      probeFn: async () => ({ ok: true, stage: "ok", certDays: 90, keyDays: 300 })
    });
    assert.equal(hub.tables.trouble.get(certRow.id).state, "solved");

    // Memory monitor: 1st and 2nd restarts are quiet (level 1, no trouble); 3rd in 24 h triggers level-3 trouble.
    const sent = [];
    const now = hub.now();
    const memTroubles = () => hub.tables.trouble.count("code IN ('memory.high','memory.repeated')");
    checkMemory(hub, { usage: { rss: 1300 * 1024 ** 2, heapUsed: 600 * 1024 ** 2 }, now: now - 2000, requestRestart: m => sent.push(m) });
    assert.equal(memTroubles(), 0, "1st memory restart must stay quiet without opening trouble");
    checkMemory(hub, { usage: { rss: 1300 * 1024 ** 2, heapUsed: 600 * 1024 ** 2 }, now: now - 1000, requestRestart: m => sent.push(m) });
    assert.equal(memTroubles(), 0, "2nd memory restart must stay quiet without opening trouble");
    const m3 = checkMemory(hub, { usage: { rss: 1300 * 1024 ** 2, heapUsed: 600 * 1024 ** 2 }, now, requestRestart: m => sent.push(m) });
    assert.equal(sent.length, 3);
    assert.equal(sent[0].again, "memory");
    assert.equal(m3.decision.openTrouble, true);
    assert.equal(memTroubles(), 1, "3rd memory restart in 24 h opens trouble");

    // server.check runs integrity check and updates health database status.
    const chk = await hub.do("server.check", { options: { full: true } }, local);
    assert.equal(chk.ok, true);
    assert.equal(hub.read("health").database.check, "ok");

    // server.rest --on / --off toggles state/rest and resets keeper state.
    const on = await hub.do("server.rest", { options: { on: true } }, local);
    assert.equal(on.rest, true);
    assert.equal(fs.existsSync(path.join(dir, "state", "rest")), true);
    const off = await hub.do("server.rest", { options: { off: true } }, local);
    assert.equal(off.rest, false);
    assert.equal(fs.existsSync(path.join(dir, "state", "rest")), false);
  });

  test("O8 CLI server rest --on and --off reply cleanly before planned keeper restart", async t => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const execFileAsync = promisify(execFile);
    const tmp = fs.mkdtempSync("/tmp/sw-rest-");
    trackFolder(tmp, t);
    const env = { ...process.env };
    for (const k of ["PI_CODING_AGENT", "PI_SESSION_ID", "SWARM_SESSION", "SWARM_KEY", "ORBIT_SESSION", "ORBIT_ZONE", "SWARM_ZONE", "REX_AGENT_DEPTH", "REX_BLOCK"]) delete env[k];
    const cli = args => execFileAsync(process.execPath, ["bin/swarm", ...args], {
      env: { ...env, HOME: path.join(tmp, "h"), SWARM_HOME: path.join(tmp, "sh"), SWARM_ROOT: path.join(tmp, "r"), SWARM_PORT: "0" },
      timeout: 15000
    });
    try {
      await cli(["up"]);
      const on = JSON.parse((await cli(["server", "rest", "--on", "--json"])).stdout);
      assert.equal(on.ok, true);
      assert.equal(on.rest, true);
      assert.equal(JSON.parse((await cli(["server", "show", "--json"])).stdout).mode, "rest");
      const off = JSON.parse((await cli(["server", "rest", "--off", "--json"])).stdout);
      assert.equal(off.ok, true);
      assert.equal(off.rest, false);
      assert.equal(JSON.parse((await cli(["server", "show", "--json"])).stdout).mode, "normal");
    } finally {
      await cli(["down"]).catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("M7.2 S146 server backup warns, opens trouble, and reports offsite status and last success in server show", { timeout: 18000 }, async t => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const execFileAsync = promisify(execFile);
    const tmp = fs.mkdtempSync("/tmp/sw-offsite-");
    trackFolder(tmp, t);
    const offsite = path.join(tmp, "offsite"), saved = path.join(tmp, "offsite-saved");
    fs.mkdirSync(offsite, { recursive: true });
    fs.writeFileSync(path.join(offsite, ".swarm-mount"), "");
    const env = { ...process.env };
    for (const k of ["PI_CODING_AGENT", "PI_SESSION_ID", "SWARM_SESSION", "SWARM_KEY", "ORBIT_SESSION", "ORBIT_ZONE", "SWARM_ZONE", "REX_AGENT_DEPTH", "REX_BLOCK"]) delete env[k];
    const cli = args => execFileAsync(process.execPath, ["bin/swarm", ...args], {
      env: { ...env, HOME: path.join(tmp, "h"), SWARM_HOME: path.join(tmp, "sh"), SWARM_ROOT: path.join(tmp, "r"), SWARM_PORT: "0", TMPDIR: "/tmp", DO_NOT_TRACK: "1", NO_COLOR: "1" },
      timeout: 15000
    });
    try {
      await cli(["up"]);
      await cli(["set", "backupTo", offsite]);
      // Before backup-key show: warns, opens trouble, reports secondError in server show.
      const beforeKey = JSON.parse((await cli(["server", "backup", "--json"])).stdout);
      assert.equal(beforeKey.ok, true);
      assert.equal(beforeKey.second, false);
      assert.match(beforeKey.say, /warning:.*offsite copy failed/i);
      assert.match(beforeKey.secondError, /key unavailable/i);
      assert.equal(JSON.parse((await cli(["trouble", "list", "--json"])).stdout).rows.length, 1);

      // Initialize backup key and run good offsite backup -> clears error and solves trouble.
      await cli(["server", "backup-key", "show"]);
      const good = JSON.parse((await cli(["server", "backup", "--json"])).stdout);
      assert.equal(good.second, true);
      assert.equal(good.encrypted, true);
      const showGood = JSON.parse((await cli(["server", "show", "--json"])).stdout).backup;
      assert.equal(showGood.second, true);
      assert.equal(showGood.secondError, null);
      assert.ok(Number.isFinite(showGood.secondLastAt));
      assert.equal(JSON.parse((await cli(["trouble", "list", "--json"])).stdout).rows.length, 0);

      // Unmount offsite destination -> warns in text & JSON, opens trouble, preserves secondLastAt & exposes secondError.
      fs.renameSync(offsite, saved);
      const unmountedText = (await cli(["server", "backup"])).stdout;
      assert.match(unmountedText, /warning:.*not mounted/i);
      assert.equal(fs.existsSync(offsite), false);
      const showBad = JSON.parse((await cli(["server", "show", "--json"])).stdout).backup;
      assert.equal(showBad.second, false);
      assert.equal(showBad.secondLastAt, showGood.secondLastAt);
      assert.match(showBad.secondError, /not mounted/i);
      assert.equal(JSON.parse((await cli(["trouble", "list", "--json"])).stdout).rows.length, 1);

      // Restart preserves offsite timestamp and error in server show.
      await cli(["restart"]);
      const showRestart = JSON.parse((await cli(["server", "show", "--json"])).stdout).backup;
      assert.equal(showRestart.secondLastAt, showGood.secondLastAt);
      assert.match(showRestart.secondError, /not mounted/i);
    } finally {
      await cli(["down", "--agents"]).catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("health() reports live on-disk database and WAL sizes instead of stale cache", async t => {
    const dir = fs.mkdtempSync(path.join(root, "watch-live-db-"));
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    const dbFile = path.join(dir, "state", DB_NAME);
    const hub = kernel(t, dbFile);
    hub.read("health");
    hub.live.watch.database = { mb: 99, walMb: 42, checkedAt: null, check: "ok" };
    const actualDb = Number((fs.statSync(dbFile).size / (2 ** 20)).toFixed(2));
    const actualWal = Number(((fs.statSync(dbFile + "-wal", { throwIfNoEntry: false })?.size ?? 0) / (2 ** 20)).toFixed(2));
    const h = hub.read("health");
    assert.equal(h.database.mb, actualDb);
    assert.equal(h.database.walMb, actualWal);
    assert.notEqual(h.database.mb, 99);
  });

  test("nightly runPrune seals completed fleet weeks and prunes >100d daily figure rows when collect is enabled", async t => {
    const dir = fs.mkdtempSync(path.join(root, "watch-fleet-prune-"));
    const stateDir = path.join(dir, "state");
    fs.mkdirSync(stateDir, { recursive: true });
    const hub = kernel(t, path.join(stateDir, DB_NAME));
    hub.setTo("collect", true);
    const oldDay = 20600;
    const now = (oldDay + 125) * DAY_MS;
    hub.store.run(
      "INSERT INTO figure(day,source,name,step,version,system,age) VALUES (?,'aabbccdd','reported',1,'0.1.0','macos-arm64',1)",
      oldDay
    );
    const res = await runPrune(hub, { now, stateDir });
    assert.ok(res.fleetSealed >= 1, "completed unsealed week materialized into fleet");
    assert.ok(res.fleetPruned >= 1, "sealed daily rows older than 100 days pruned");
    assert.equal(hub.store.value("SELECT count(*) FROM figure WHERE day=?", oldDay), 0);
    assert.ok(hub.store.value("SELECT count(*) FROM fleet_seal") >= 1);
  });

  test("#36715 nightly runPrune sweeps stale shift folders and preserves open ones", async t => {
    const { shiftFolderPath, writeShiftOwner } = await import("../host/shift-folder.mjs");
    const dir = fs.mkdtempSync(path.join(root, "watch-shift-prune-"));
    const stateDir = path.join(dir, "state");
    fs.mkdirSync(stateDir, { recursive: true });
    fs.mkdirSync(path.join(dir, "tmp"), { recursive: true });
    const hub = kernel(t, path.join(stateDir, DB_NAME));
    hub.store.run("INSERT OR REPLACE INTO setting(name,value) VALUES('board.id', ?)", JSON.stringify("watch-b"));
    hub.store.run(
      "INSERT INTO shift(session,n,kind,state,key,harness,writer,pid,lease,began,ended,released) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      "alive-s", 1, "program", "running", "k1", "play", "w1", process.pid, "here:1", 100, null, null
    );
    const openPath = shiftFolderPath("watch-b", stateDir, { session: { name: "alive-s" }, shift: { session: "alive-s", n: 1, key: "k1", began: 100 }, lease: "here:1" });
    const openLocal = path.join(dir, "tmp", path.basename(openPath));
    const staleLocal = path.join(dir, "tmp", "swarm-shift-" + "9".repeat(32));
    for (const d of [openLocal, staleLocal]) {
      fs.mkdirSync(path.join(d, "home"), { recursive: true, mode: 0o700 });
      fs.mkdirSync(path.join(d, "tmp"), { recursive: true, mode: 0o700 });
    }
    writeShiftOwner(staleLocal, { board: "watch-b", root: dir, state: stateDir, session: "gone-s", n: 1, pid: 999999, boot: "dead" });
    const res = await runPrune(hub, { stateDir });
    assert.ok(res.shiftFoldersPruned >= 1, "nightly runPrune must prune stale shift folders");
    assert.equal(fs.existsSync(staleLocal), false);
    assert.equal(fs.existsSync(openLocal), true, "nightly runPrune must preserve open shift folders");
  });
});

test("S108 monthly drills exercise every fault class only on a disposable example, by local owner opt-in", async t => {
  const { CLASSES } = await import("../modules/trouble/codes.mjs");
  const hub = kernel(t);
  let at = Date.UTC(2031, 1, 1) - 500;
  hub.now = () => at;
  await hub.start();
  const runs = () => hub.store.value("SELECT count(*) FROM event WHERE kind='drill.made'");
  const drill = (on, who = local) => hub.do("server.drill", { args: { on } }, who);
  await assert.rejects(drill(true, { ...local, name: "reader", person: "reader", role: "member" }));
  assert.equal(runs(), 0);
  const first = await drill(true);
  assert.deepEqual(first.results.map(r => r.class), [...CLASSES]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.results.find(r => r.class === "provider").retried, true);
  assert.ok(first.results.every(r => r.closed));
  const table = hub.tables.drill_schedule;
  assert.equal(table.get(1).due, Date.UTC(2031, 1, 1));
  const fire = () => hub.tx(() => hub.modules.watch.due["watch.drill"].run(hub, table.get(1)));
  await drill(true);
  assert.equal(runs(), 1);
  at = Date.UTC(2031, 1, 1);
  fire();
  await drill(true);
  assert.equal(table.get(1).due, Date.UTC(2031, 2, 1));
  assert.equal(runs(), 2);
  assert.deepEqual(hub.store.all("SELECT class,code FROM trouble"), []);
  assert.equal(hub.store.value("SELECT count(*) FROM session"), 0);
  assert.equal(hub.store.value("SELECT count(*) FROM task"), 0);
  const { recordDrill } = await import("../modules/watch/drill.mjs");
  for (const month of ["2031-03", "2031-04", "2031-05"]) {
    table.set(1, { month });
    hub.tx(() => recordDrill(hub, month, [], "provider"));
  }
  assert.equal(table.get(1).due, null);
  assert.equal(table.get(1).failures, 3);
  assert.equal((await drill(true)).ok, false);
  await drill(false);
  assert.equal(table.get(1).due, null);
  assert.equal(table.get(1).failures, 0);
});

test("Day-7: demo clock refuses non-demo boards, keeps process uptime real, and advances wall time without tripping live silence/stall timers", async t => {
  const { activity } = await import("../modules/task/watch.mjs");
  const prevDemo = process.env.SWARM_DEMO;
  delete process.env.SWARM_DEMO;
  t.after(() => { if (prevDemo === undefined) delete process.env.SWARM_DEMO; else process.env.SWARM_DEMO = prevDemo; });

  const hub = kernel(t);
  await hub.start();
  await assert.rejects(
    hub.do("demo.clock", { words: ["+1h"] }, { ...local, proof: "terminal" }),
    err => err.code === "state" && /SWARM_DEMO=1/.test(err.message)
  );

  process.env.SWARM_DEMO = "1";
  hub.tables.zone.add({ id: "harbour", title: "Harbour", opened: hub.now() });
  hub.tables.session.add({ name: "worker-1", role: "build", zone: "harbour", model: "play", harness: "play", state: "working", since: hub.now(), origin: "hub", hub: "here", machine: "here" });
  const task = hub.tables.task.add({ id: "task-quiet", number: 1, zone: "harbour", kind: "task", title: "Live work", state: "doing", owner: "worker-1", given: { work: [1, 1] }, created: hub.now(), changed: hub.now() });
  activity(hub, task.id);

  const ran = [];
  const startNow = hub.now();
  hub.clock.at("calendar-deadline", startNow + 12 * HOUR_MS, () => ran.push("wall"));
  hub.clock.later("live-silence", 5 * 60_000, () => ran.push("silence"), true);

  const moved = await hub.do("demo.clock", { words: ["+26h"] }, { ...local, proof: "terminal" });
  assert.match(moved, /The demo clock now reads/);
  assert.ok(hub.now() >= startNow + 26 * HOUR_MS);
  assert.deepEqual(ran, ["wall"], "wall deadlines fire without tripping silence timers");

  // Re-checking task activity right after +26h must not emit a spurious stall warning.
  activity(hub, task.id);
  assert.equal(hub.events.count("kind='task.stuck'"), 0);
  assert.equal(hub.store.value("SELECT count(*) FROM message WHERE text LIKE '%has not moved%'"), 0);
  assert.equal(hub.tables.trouble.count("code='backup.old' AND solved IS NULL"), 0);

  // server.show uptime stays real process uptime, not 1.1 days of simulated time.
  const h = hub.read("health");
  assert.ok(h.up < 60, `expected real uptime < 60s, got ${h.up}s`);
  assert.ok(h.simulatedNow >= startNow + 26 * HOUR_MS);
  const wordsEn = hub.reads.get("health").words(h, "en");
  const wordsZh = hub.reads.get("health").words(h, "zh");
  assert.doesNotMatch(wordsEn, /up 1\.1 days/);
  assert.match(wordsEn, /demo clock/);
  assert.match(wordsZh, /演示时钟/);

  // --jump moves wall time, records hub.clock, and still keeps uptime real.
  await hub.do("demo.clock", { words: ["+2h"], options: { jump: true } }, { ...local, proof: "terminal" });
  assert.equal(hub.events.count("kind='hub.clock'"), 1);
  assert.ok(hub.read("health").up < 60);
});

test("S108: failed nightly backup past backupMaxAge emits hub.overdue and data/backup.old immediately after demo clock advance", async t => {
  const { makeBackup } = await import("../modules/watch/maintenance.mjs");
  const prevDemo = process.env.SWARM_DEMO;
  process.env.SWARM_DEMO = "1";
  t.after(() => { if (prevDemo === undefined) delete process.env.SWARM_DEMO; else process.env.SWARM_DEMO = prevDemo; });

  const dir = fs.mkdtempSync(path.join(root, "sw-s108-"));
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir, { recursive: true });
  const hub = kernel(t, path.join(stateDir, DB_NAME));
  await hub.start();
  fs.rmSync(path.join(stateDir, "backups"), { recursive: true, force: true });
  fs.writeFileSync(path.join(stateDir, "backups"), "not-a-dir");

  await hub.do("demo.clock", { words: ["+27h"] }, { ...local, proof: "terminal" });
  const res = await makeBackup(hub, "night");
  assert.equal(res.ok, false);
  assert.ok(hub.events.count("kind='hub.overdue'") >= 1, "overdue event emitted immediately on failed overdue backup");
  assert.ok(hub.tables.trouble.count("class='data' AND code='backup.old' AND solved IS NULL") >= 1, "data/backup.old trouble opened");
});

test("18 Full disk: ENOSPC releases spare, records disk.full without unknown trouble, blocks writes/backup until spare replenishes, and allows local owner diskMarks/demo.clock", async t => {
  const { checkDisk, cacheOf } = await import("../modules/watch/monitor.mjs");
  const prevDemo = process.env.SWARM_DEMO;
  process.env.SWARM_DEMO = "1";
  t.after(() => { if (prevDemo === undefined) delete process.env.SWARM_DEMO; else process.env.SWARM_DEMO = prevDemo; });

  const dir = fs.mkdtempSync(path.join(root, "watch-full-disk-"));
  trackFolder(dir, t);
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir, { recursive: true });
  const sparePath = path.join(stateDir, "spare");
  const hub = kernel(t, path.join(stateDir, DB_NAME));
  await hub.start();
  assert.equal(hub.store.hasSpare, true, "startup must reserve 64 MiB state/spare");
  assert.equal(fs.statSync(sparePath).size, 64 * 1024 * 1024);

  // Under default tier-3 (<2 GiB), writes fail with 507 full, while local terminal owner can still adjust diskMarks and demo.clock.
  await checkDisk(hub, { stateDir, freeBytes: 1.5 * 2 ** 30 });
  assert.equal(cacheOf(hub).disk.blockWrites, true);
  await assert.rejects(
    hub.do("zone.open", { args: { id: "blocked", title: "Blocked" } }, local),
    err => err.code === "full"
  );
  await hub.do("set", { args: { name: "diskMarks", value: "[0.10, 0.06, 0.02]" } }, { ...local, proof: "terminal" });
  // setting.changed listener triggers immediate checkDisk, lifting tier-3 block on the live volume.
  await new Promise(r => setTimeout(r, 30));
  assert.equal(cacheOf(hub).disk.blockWrites, false);
  await hub.do("demo.clock", { words: ["+1m"] }, { ...local, proof: "terminal" });

  // Simulate ENOSPC inside hub.tx: must release state/spare and record disk.full (not unknown).
  assert.throws(() => hub.tx(() => {
    throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  }), err => err.code === "full");
  assert.equal(fs.existsSync(sparePath), false, "ENOSPC must release state/spare");
  assert.equal(hub.store.hasSpare, false);
  assert.equal(hub.live.diskFull?.releasedSpare, true);

  // While spare is absent, both server.backup and normal writes stay refused (cannot consume released spare).
  await assert.rejects(
    hub.do("server.backup", { args: {} }, { ...local, proof: "terminal" }),
    err => err.code === "full"
  );
  await assert.rejects(
    hub.do("say", { words: ["@user blocked-while-no-spare"] }, local),
    err => err.code === "full"
  );

  // Free space too small for 64 MiB spare + floor keeps writes paused and does not clear diskFull.
  await checkDisk(hub, { stateDir, freeBytes: 50 * 2 ** 20 });
  assert.equal(hub.store.hasSpare, false);
  assert.equal(cacheOf(hub).disk.blockWrites, true);
  await assert.rejects(
    hub.do("say", { words: ["@user still-blocked"] }, local),
    err => err.code === "full"
  );

  // Live checkDisk sees real free space, replenishes 64 MiB spare BEFORE lifting write pause, and reports live freeGb.
  const recovered = await checkDisk(hub, { stateDir });
  assert.equal(hub.store.hasSpare, true, "checkDisk must replenish state/spare before resuming writes");
  assert.equal(fs.statSync(sparePath).size, 64 * 1024 * 1024);
  assert.equal(hub.live.diskFull, undefined);
  assert.equal(recovered.status.blockWrites, false);
  const h = hub.read("health");
  assert.equal(h.disk.blockedBy ?? null, null);
  assert.ok(h.disk.freeGb > 0);
  const msg = await hub.do("say", { words: ["@user resumed-after-spare"] }, { ...local, json: true });
  assert.ok(msg.id);
  const troubles = hub.tables.trouble.all();
  assert.ok(troubles.some(r => r.code === "disk.full"), "flushed ENOSPC hub.disk event must record disk.full trouble");
  assert.equal(troubles.some(r => r.code === "unknown"), false, "ENOSPC must not open an unknown trouble");
});

test("18 Full disk: partial 10 MiB state/spare resumes to 64 MiB under scaled minFree < 1 GiB", async t => {
  const { Store } = await import("../core/store.mjs");
  const dir = fs.mkdtempSync(path.join(root, "watch-partial-spare-"));
  trackFolder(dir, t);
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir, { recursive: true });
  const dbPath = path.join(stateDir, DB_NAME);
  const sparePath = path.join(stateDir, "spare");

  // Create a genuine 64 MiB reserve, then truncate to 10 MiB while stopped.
  const initial = new Store(dbPath);
  await initial.reserve();
  initial.close();
  fs.truncateSync(sparePath, 10 * 1024 * 1024);
  assert.equal(fs.statSync(sparePath).size, 10 * 1024 * 1024);

  const store = new Store(dbPath);
  t.after(() => store.close());
  const origStatfs = fs.promises.statfs;
  fs.promises.statfs = async () => ({ bsize: 4096, bavail: Math.floor((120 * 1024 * 1024) / 4096) });
  t.after(() => { fs.promises.statfs = origStatfs; });

  assert.equal(store.hasSpare, false);
  await store.reserve({ minFree: 16 * 1024 * 1024 });
  assert.equal(store.hasSpare, true);
  assert.equal(fs.statSync(sparePath).size, 64 * 1024 * 1024);
});

test("health().loop reports live event-loop lagP99Ms and slowSteps from hub.timings", async t => {
  const hub = kernel(t);
  await hub.start();
  hub.measure("slow.probe", () => {
    const end = performance.now() + 65;
    while (performance.now() < end) {}
  });
  await new Promise(r => setTimeout(r, 30));
  const h = hub.modules.watch.health(hub);
  assert.ok(h.loop.lagP99Ms > 0, "lagP99Ms must report non-zero loop delay after 65ms block, got " + h.loop.lagP99Ms);
  assert.ok(h.loop.slowSteps >= 1, "slowSteps must reflect measured slow steps, got " + h.loop.slowSteps);
});

test("S84 server.show health loop reports real lag and names main-thread steps over 250 ms", async t => {
  const hub = kernel(t);
  await hub.start();
  hub.measure("slow.heavy.probe", () => {
    const end = performance.now() + 300;
    while (performance.now() < end) {}
  });
  await new Promise(r => setTimeout(r, 30));
  const h = hub.read("health");
  assert.ok(h.loop.lagP99Ms > 0, "server.show health lagP99Ms must exceed zero after a stall, got " + h.loop.lagP99Ms);
  assert.ok(h.loop.slowSteps >= 1, "server.show health slowSteps must count the slow step, got " + h.loop.slowSteps);
  const heavy = hub.events.first("WHERE kind='hub.heavy' AND json_extract(data,'$.step')='slow.heavy.probe'");
  assert.ok(heavy, "a step over 250 ms is named in hub.heavy");
  assert.ok(heavy.data.ms >= 250, "named step records its duration, got " + heavy.data.ms);
});

test("DELTA-06 event-loop lag monitor detects quiet-period stalls and rolls/resets after spike", async t => {
  const hub = kernel(t);
  let steady = 1000;
  hub.clock.steady = () => steady;
  await hub.start();
  await new Promise(r => setTimeout(r, 40));

  // Simulate a quiet-period synchronous stall (120ms) with zero hub events emitted
  const end = performance.now() + 120;
  while (performance.now() < end) {}
  await new Promise(r => setTimeout(r, 70));
  const duringSpike = hub.modules.watch.health(hub).loop.lagP99Ms;
  assert.ok(duringSpike >= 60, "expected quiet-period stall to register in lagP99Ms, got " + duringSpike);

  // Advance steady clock by 2 windows (>120s) and allow healthy samples to collect -> lagP99Ms must decay
  steady += 130_000;
  hub.live.loopDelay.roll();
  await new Promise(r => setTimeout(r, 320));
  const afterRecovery = hub.modules.watch.health(hub).loop.lagP99Ms;
  assert.ok(afterRecovery < duringSpike, `expected lagP99Ms to decay after rolling window (was ${duringSpike}, still ${afterRecovery})`);
});

test("DELTA-10b EMPTY_BLOCKS.tasks is frozen on projected notices", async t => {
  const hub = kernel(t);
  await hub.start();
  const raised = hub.modules.human.raise(hub, { type: "question", zone: "core", title: "Check freeze", why: "verify", propose: "ok" });
  const list = hub.read("notices", { state: "open" });
  const row = list.rows.find(r => r.id === raised.id);
  assert.ok(row?.blocks);
  assert.equal(Object.isFrozen(row.blocks), true);
  assert.equal(Object.isFrozen(row.blocks.tasks), true);
});
