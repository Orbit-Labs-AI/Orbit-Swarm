import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { kernel } from "./kernel.mjs";
import { backup, createBackupKeyStore } from "../core/backup.mjs";
import { portFromEnv } from "../core/paths.mjs";
import { begin } from "../core/main.mjs";
import { rotateServerKey } from "../core/move.mjs";
import { local } from "../core/rights.mjs";
import {
  detectMemoryLeak,
  evaluatePeerDeadman,
  evaluateProbeResult,
  evaluateScalingAdvice
} from "../core/watch-policy.mjs";
import { writeJsonAtomic } from "../core/release.mjs";
import { checkMemory, probeFront } from "../modules/watch/monitor.mjs";
import { checkPeerDeadman } from "../modules/watch.mjs";
import { scheduleDrill, recordDrill } from "../modules/watch/drill.mjs";
import { readFigures, allRegisteredBuilders } from "../modules/stats/figures.mjs";
import { buildLoadPointsFrames, readLoadWithPeers } from "../modules/stats/capacity.mjs";
import { reconcileNextBook, statsModule } from "../modules/stats/module.mjs";
import { foldHour, BUILTIN_BOOKS } from "../modules/stats/book.mjs";
import { HOUR, utcHour } from "../modules/stats/time.mjs";
import {
  deliverPendingReport,
  freezePendingReport,
  telemetryOn
} from "../modules/telemetry.mjs";
import { MAX_TELEMETRY_BYTES, compileManifest, loadTelemetryManifest, utcDayFromMs } from "../modules/stats/telemetry-wire.mjs";
import { maybeAutoCheckUpdates } from "../surface/update.mjs";
import { runOfflineDrill } from "../bin/doctor.mjs";
import { Objects } from "../core/object.mjs";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

test("OPS-10: SWARM_PORT=0 maps to null and disables web listener", async t => {
  assert.equal(portFromEnv({ SWARM_PORT: "0" }), null);
  assert.equal(portFromEnv({ SWARM_PORT: "4724" }), 4724);
  assert.equal(portFromEnv({}), 4724);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ops10-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir, { recursive: true });
  const started = await begin({
    db: path.join(stateDir, "board.db"),
    socket: path.join(dir, "hub.sock"),
    port: portFromEnv({ SWARM_PORT: "0" }),
    mode: "normal"
  });
  assert.equal(started.hub.live.port, undefined);
  await started.end();

  // Regression: launch() in keep-control.mjs must preserve SWARM_PORT="0" when port === null (never falling back to 4724)
  const keepControlSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../core/keep-control.mjs"), "utf8");
  assert.match(keepControlSrc, /if \(port === null\) env\.SWARM_PORT = "0"/);
});

test("OPS-11: maybeAutoCheckUpdates is default-off, skips DNT/self-built, deduplicates daily, and bin/swarm honors SWARM_NO_OPEN", async t => {
  const swarmBin = fs.readFileSync(path.resolve(import.meta.dirname, "../bin/swarm"), "utf8");
  assert.match(swarmBin, /SWARM_NO_OPEN !== "1"/);

  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ops11-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, "state"), { recursive: true });
  const installFile = path.join(home, "state", "install.json");
  writeJsonAtomic(installFile, { form: 1, roots: [], autoCheckUpdates: false });
  let calls = 0;
  const checkFn = async () => { calls++; return { ok: true, available: "0.2.0", upToDate: false }; };
  const t0 = Date.UTC(2026, 11, 1, 10, 0, 0);

  assert.equal((await maybeAutoCheckUpdates({ home, env: {}, makers: "https://example.test", checkFn, clock: { now: () => t0 } })).reason, "disabled");
  writeJsonAtomic(installFile, { form: 1, roots: [], autoCheckUpdates: true });
  assert.equal((await maybeAutoCheckUpdates({ home, env: { DO_NOT_TRACK: "1" }, makers: "https://example.test", checkFn, clock: { now: () => t0 } })).reason, "do-not-track");
  assert.equal((await maybeAutoCheckUpdates({ home, env: {}, makers: null, checkFn, clock: { now: () => t0 } })).reason, "self-built");
  assert.equal(calls, 0);

  const ok = await maybeAutoCheckUpdates({ home, env: {}, makers: "https://example.test", checkFn, clock: { now: () => t0 } });
  assert.equal(ok.skipped, false);
  assert.equal(ok.available, "0.2.0");
  assert.equal(calls, 1);

  const dedup = await maybeAutoCheckUpdates({ home, env: {}, makers: "https://example.test", checkFn, clock: { now: () => t0 + HOUR_MS } });
  assert.equal(dedup.reason, "checked-recently");
  assert.equal(calls, 1);

  const nextDay = await maybeAutoCheckUpdates({ home, env: {}, makers: "https://example.test", checkFn, clock: { now: () => t0 + DAY_MS + 1 } });
  assert.equal(nextDay.skipped, false);
  assert.equal(calls, 2);
});

test("OPS-20: external backupTo defaults requireMount=true and refuses unmounted directory without breaking local backup", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ops20-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const boardDir = path.join(root, "board");
  const stateDir = path.join(boardDir, "state");
  const dbFile = path.join(stateDir, "board.db");
  const unmounted = path.join(root, "Volumes-Fake");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(unmounted, { recursive: true });
  const started = await begin({ db: dbFile, socket: path.join(root, "hub.sock"), port: null, mode: "normal" });
  started.hub.objects = new Objects(started.hub);
  const { key } = createBackupKeyStore({ stateDir }).ensureKey();
  const res = await backup({
    why: "hand", hub: started.hub, root: boardDir, stateDir, dbFile,
    backupTo: unmounted, backupEncrypt: true, key, skipBoot: true
  });
  await started.end();
  assert.equal(res.ok, true);
  assert.equal(res.second.ok, false);
  assert.match(res.second.error, /not mounted/);
  assert.deepEqual(fs.readdirSync(unmounted), []);
});

test("OPS-22: scheduleDrill force runs fresh drill in same month and runOfflineDrill works without a hub", async t => {
  const hub = kernel(t);
  await hub.start();
  const month = new Date(hub.now()).toISOString().slice(0, 7);
  hub.tx(() => {
    hub.tables.drill_schedule.put({ id: 1, due: hub.now() + DAY_MS, month, failures: 0, cause: null, report: { month, ok: true, results: [], say: "cached" } });
  });
  const cached = hub.commit(() => scheduleDrill(hub, hub.tables.drill_schedule.get(1)));
  assert.equal(cached.say, "cached");
  const forced = hub.commit(() => scheduleDrill(hub, hub.tables.drill_schedule.get(1), { force: true }));
  assert.ok(forced.id != null);
  const jobRow = hub.store.get("SELECT kind, key FROM job WHERE id=?", forced.id);
  assert.equal(jobRow.kind, "watch.drill");
  assert.ok(String(jobRow.key).startsWith(month + ":"));
  hub.tx(() => {
    const rep = recordDrill(hub, jobRow.key, [{ class: "network", noticed: true, handled: true, closed: true }], "");
    assert.equal(rep.ok, true);
  });
  assert.equal(hub.tables.drill_schedule.get(1).report.ok, true);

  assert.equal(typeof runOfflineDrill, "function");
  const offline = await runOfflineDrill({ lang: "en", signal: AbortSignal.timeout(30_000) });
  assert.equal(offline.offline, true);
  assert.equal(typeof offline.ok, "boolean");
});

test("OPS-17 & OPS-18: 12h rising minimum RSS emits hub/leak and cert warns once each at 14/3/1 days", async t => {
  const mins = Array.from({ length: 12 }, (_, i) => ({ hour: 100 + i, minRssMb: 200 + i * 5 }));
  assert.equal(detectMemoryLeak(mins).leaking, true);
  assert.equal(detectMemoryLeak(mins.slice(0, 11)).leaking, false);
  assert.equal(detectMemoryLeak([...mins.slice(0, 11), { hour: 111, minRssMb: 199 }]).leaking, false);

  const hub = kernel(t);
  await hub.start();
  const restarted = [];
  const t0 = Date.UTC(2026, 11, 10, 0, 0, 0);
  for (let i = 0; i < 12; i++) {
    checkMemory(hub, {
      now: t0 + i * HOUR_MS,
      usage: { rss: (100 + i * 4) * 2 ** 20, heapUsed: 50 * 2 ** 20 },
      mostMb: 1024,
      idle: true,
      requestRestart: msg => restarted.push(msg)
    });
  }
  const leakEv = hub.store.get("SELECT code, class, level FROM event WHERE kind='hub.heavy' AND code='leak'");
  assert.deepEqual({ ...leakEv }, { code: "leak", class: "hub", level: 2 });
  assert.equal(restarted.length, 1);

  const p14 = evaluateProbeResult({ ok: true, certDays: 14 }, { certWarnDays: 14, prevFailing: false });
  assert.equal(p14.notify, true);
  assert.equal(p14.certBucket, 14);
  const p10 = evaluateProbeResult({ ok: true, certDays: 10 }, { certWarnDays: 14, prevStage: "cert", prevCertBucket: 14, prevNotified: true });
  assert.equal(p10.notify, false);
  const p3 = evaluateProbeResult({ ok: true, certDays: 3 }, { certWarnDays: 14, prevStage: "cert", prevCertBucket: 14, prevNotified: true });
  assert.equal(p3.notify, true);
  assert.equal(p3.certBucket, 3);
  const p1 = evaluateProbeResult({ ok: true, certDays: 1 }, { certWarnDays: 14, prevStage: "cert", prevCertBucket: 3, prevNotified: true });
  assert.equal(p1.notify, true);
  assert.equal(p1.certBucket, 1);
  const p1Repeat = evaluateProbeResult({ ok: true, certDays: 1 }, { certWarnDays: 14, prevStage: "cert", prevCertBucket: 1, prevNotified: true });
  assert.equal(p1Repeat.notify, false);
});

test("OPS-23: reconcileNextBook rotates across books, repairs mismatches, and emits sum.wrong with old/new", async t => {
  const hub = kernel(t);
  await hub.start();
  const baseHour = utcHour(hub.now()) - 3;
  const at = baseHour * HOUR + 1000;
  hub.store.run(
    "INSERT INTO usage(hour,session,account,model,zone,task,role,harness,machine,person,input,read,write,output,cost,turns,nano,unpriced,uncounted,listed) VALUES(?,'s1','a1','m1','core','','build','pi','here','u1',10,0,0,5,0,1,1000,0,0,1)",
    baseHour * HOUR
  );
  foldHour(hub.store, BUILTIN_BOOKS.turns, baseHour);
  const line = hub.store.get("SELECT id FROM line WHERE book='turns' LIMIT 1");
  assert.ok(line);
  hub.store.run("UPDATE hour SET n=999 WHERE line=? AND hour=?", line.id, baseHour);

  let found;
  for (let i = 0; i < 20; i++) {
    const r = reconcileNextBook(hub);
    if (r.book === "turns") { found = r; break; }
  }
  assert.ok(found);
  assert.equal(found.repaired, 1);
  const ev = hub.store.get("SELECT code, class, data FROM event WHERE kind='stats.wrong' ORDER BY seq DESC LIMIT 1");
  assert.equal(ev.code, "sum.wrong");
  assert.equal(ev.class, "data");
  const data = JSON.parse(ev.data);
  assert.equal(data.book, "turns");
  assert.equal(typeof data.old?.lines, "number");
  assert.equal(typeof data.old?.n, "number");
  assert.equal(typeof data.new?.lines, "number");
  assert.equal(typeof data.new?.n, "number");
});

test("OPS-24: module-declared figures get auto Wilson/bootstrap intervals and per-slot lines", async t => {
  const hub = kernel(t);
  await hub.start();
  hub.figures.set("custom.share", {
    group: "proof", title: "Custom share", zh: "自定义占比", unit: "share",
    run(_h, { since, until }) {
      return { value: 0.5, good: 10, n: 20, all: 20, slotMarker: since < until };
    }
  });
  hub.figures.set("custom.ms", {
    group: "flow", title: "Custom time", zh: "自定义耗时", unit: "ms",
    run() {
      return { value: 150, n: 10, all: 10, values: [100, 120, 130, 140, 150, 160, 170, 180, 190, 200] };
    }
  });
  hub.figures.set("custom.explicit", {
    group: "flow", title: "Explicit", zh: "显式", unit: "share",
    run() {
      return { value: 0.25, low: 0.1, high: 0.4, n: 20, all: 20, lines: [{ key: "k", value: 0.25, low: 0.1, high: 0.4, n: 20, points: [0.2, 0.3] }] };
    }
  });
  const now = hub.now();
  const ans = readFigures(hub, { names: ["custom.share", "custom.ms", "custom.explicit"], since: now - 3 * HOUR, until: now, step: "hour" });
  const fShare = ans.figures.find(f => f.name === "custom.share");
  assert.ok(fShare.low != null && fShare.high != null && fShare.low < 0.5 && fShare.high > 0.5);
  assert.equal(fShare.lines.length, 1);
  assert.equal(fShare.lines[0].points.length, ans.slots.length - 1);
  assert.ok(fShare.lines[0].points.length >= 3);

  const fMs = ans.figures.find(f => f.name === "custom.ms");
  assert.ok(fMs.low != null && fMs.high != null && fMs.low <= fMs.high);

  const fExp = ans.figures.find(f => f.name === "custom.explicit");
  assert.equal(fExp.low, 0.1);
  assert.equal(fExp.high, 0.4);
  assert.deepEqual(fExp.lines[0].points, [0.2, 0.3]);
});

test("OPS-25: points framing, 2s whole-peer discard, missing label, completeUntil, and clock skew counter", async t => {
  const hub = kernel(t);
  await hub.start();
  hub.live.statsClockSkew = 2;
  const h = utcHour(hub.now()) - 1;
  const t0 = h * HOUR;
  hub.store.run("INSERT INTO sample(machine,at,cpu,free,memory,era) VALUES('local',?,40,512,1024,NULL)", t0 + 1000);
  const frames = buildLoadPointsFrames(hub, { op: "points", v: 1, names: ["load.cpu"], since: h, until: h + 1 });
  assert.equal(frames.end, true);
  assert.equal(frames.frames[0].name, "load.cpu");
  assert.equal(frames.frames[0].by.machine, "local");

  const loaded = await readLoadWithPeers(hub, {
    slots: [t0, t0 + HOUR],
    scope: { canSeeMachine: () => true },
    filters: { period: null }
  }, {
    timeoutMs: 40,
    peerIds: ["peer-ok", "peer-slow"],
    requestPeer: async id => {
      if (id === "peer-slow") return new Promise(r => setTimeout(() => r({ frames: [{ name: "load.cpu", hour: h, by: { machine: "peer-slow" }, n: 1, sum: 0.9 }], end: true }), 200));
      return { frames: [{ name: "load.cpu", hour: h, by: { machine: "peer-ok" }, n: 1, sum: 0.6 }], end: true, until: t0 + HOUR, skipped: [] };
    }
  });
  assert.deepEqual(loaded.gaps.missing, ["peer-slow"]);
  assert.equal(loaded.gaps.skew, 2);
  assert.ok(loaded.gaps.completeUntil != null);
  assert.ok(loaded.grid.some(g => g.key === "peer-ok"));
  assert.ok(!loaded.grid.some(g => g.key === "peer-slow"));

  const zh = statsModule.reads.figures.words({ figures: [loaded] }, "zh");
  assert.match(zh, /完整到 \d{2}:\d{2}/);
  assert.match(zh, /缺少 peer-slow/);
  assert.match(zh, /时钟偏差 2 次/);
});

test("OPS-26: missed 0 of 60 exposes high column and renders upper bound instead of 0.0%", async t => {
  const hub = kernel(t);
  await hub.start();
  const now = hub.now();
  for (let i = 0; i < 60; i++) {
    hub.store.run(
      "INSERT INTO screening(at,hub,place,by,trust,zone,stage,action,ruleset,good) VALUES(?,'here','send','a1','agent','core','near','pass',1,1)",
      now - 1000
    );
  }
  const ans = readFigures(hub, { names: ["missed"], since: now - HOUR, until: now });
  const f = ans.figures[0];
  assert.ok(f.columns.some(c => c.key === "high"));
  const zh = statsModule.reads.figures.words(ans, "zh");
  const en = statsModule.reads.figures.words(ans, "en");
  assert.match(zh, /漏拦率至多 6% \(0 of 60\)/);
  assert.match(en, /miss rate at most 6% \(0 of 60\)/);
});

test("OPS-27: telemetry retries 429/408 honoring Retry-After and deterministically caps oversized day without throwing", async t => {
  const hub = kernel(t);
  hub.live.telemetryEnv = {};
  await hub.start();
  const base = hub.now();
  hub.store.run("INSERT OR REPLACE INTO telemetry_meta(key,value) VALUES('consent',?)", JSON.stringify({ on: true, generation: 1, at: base - 2 * DAY_MS }));
  hub.store.run("INSERT OR REPLACE INTO telemetry_local(key,value) VALUES('generation',?)", JSON.stringify(1));

  const day = utcDayFromMs(base) - 1;
  const baseRaw = loadTelemetryManifest().raw;
  const extraCounters = Array.from({ length: 600 }, (_, i) => `c.item.${String(i).padStart(4, "0")}`);
  const extraFields = Array.from({ length: 160 }, (_, i) => `f${String(i).padStart(3, "0")}`);
  const manifest = compileManifest({ ...baseRaw, counters: [...baseRaw.counters, ...extraCounters], fieldKinds: [...baseRaw.fieldKinds, ...extraFields] });
  hub.tx(() => {
    for (let i = 0; i < extraCounters.length; i++) {
      hub.store.run("INSERT OR REPLACE INTO tally(day,name,n) VALUES(?,?,?)", day, extraCounters[i], 1000 - i);
    }
    for (let i = 0; i < extraFields.length; i++) {
      hub.store.run("INSERT OR REPLACE INTO tally(day,name,n) VALUES(?,?,?)", day, `own|task|task|${extraFields[i]}|`, i + 1);
    }
  });
  const frozen = freezePendingReport(hub, { day, now: base, manifest, randomMinute: 0, env: {}, makers: "https://example.test", endpoint: "https://example.test/telemetry" });
  assert.ok(frozen);
  assert.ok(Buffer.byteLength(frozen.body, "utf8") <= MAX_TELEMETRY_BYTES);
  const parsed = JSON.parse(frozen.body);
  assert.ok(Object.keys(parsed.count).length <= 512);
  assert.ok(parsed.own.length <= 128);

  // Now verify 429 retry + Retry-After persistence on a real-manifest report.
  const day2 = day - 1;
  const realCounter = baseRaw.counters[0];
  hub.store.run("DELETE FROM telemetry_pending");
  hub.store.run("DELETE FROM tally");
  hub.store.run("INSERT INTO tally(day,name,n) VALUES(?,?,?)", day2, realCounter, 8);
  const frozen2 = freezePendingReport(hub, { day: day2, now: base, randomMinute: 0, env: {}, makers: "https://example.test", endpoint: "https://example.test/telemetry" });
  assert.ok(frozen2);
  const retry = await deliverPendingReport(hub, {
    endpoint: "https://telemetry.invalid/report",
    now: base,
    env: {},
    respectSchedule: false,
    transport: async () => ({ status: 429, retryAfterMs: 120_000 })
  });
  assert.equal(retry.reason, "retry");
  assert.equal(retry.retryAfterMs, 120_000);
  const row = hub.store.get("SELECT send_at FROM telemetry_pending WHERE day=?", day2);
  assert.ok(row.send_at >= base + 120_000);
  const retry408 = await deliverPendingReport(hub, {
    endpoint: "https://telemetry.invalid/report",
    now: base + 120_000,
    env: {},
    respectSchedule: false,
    transport: async () => ({ status: 408 })
  });
  assert.equal(retry408.reason, "retry");
});

test("OPS-29 & OPS-30: scaling advice thresholds and 10-minute peer deadman single owner notice", async t => {
  const adv = evaluateScalingAdvice({
    loop: { slowdownMs: 11 * 60_000 },
    disk: { fullDays: 45 },
    memory: { restarts24h: 2 },
    backup: { lastSeconds: 150 },
    line: { nodes: 200, pages: 120 }
  });
  assert.equal(adv.needed, true);
  assert.equal(adv.signals.length, 5);
  assert.equal(adv.advice.length, 4);
  assert.equal(adv.advice[0].key, "offload-agents");
  assert.equal(adv.advice[3].key, "migrate-host");

  const hub = kernel(t);
  await hub.start();
  const t0 = hub.now();
  checkPeerDeadman(hub, { now: t0, peers: { "peer-a": { online: true, since: t0 } } });
  checkPeerDeadman(hub, { now: t0 + 11 * 60_000, peers: { "peer-a": { online: false, since: t0 } } });
  checkPeerDeadman(hub, { now: t0 + 15 * 60_000, peers: { "peer-a": { online: false, since: t0 } } });
  const notices = hub.tables.notice.all("WHERE source='deadman/peer-a' AND state IN ('below','open','back')");
  assert.equal(notices.length, 1);
  assert.match(notices[0].title, /peer-a/);

  checkPeerDeadman(hub, { now: t0 + 16 * 60_000, peers: { "peer-a": { online: true, since: t0 + 16 * 60_000 } } });
  assert.equal(hub.tables.notice.all("WHERE source='deadman/peer-a' AND state IN ('below','open','back')").length, 0);
});

test("OPS-31: server key --cutover --disconnect cuts unacknowledged devices and completes rotation", async t => {
  const hub = kernel(t);
  await hub.start();
  const t0 = hub.now();
  hub.tx(() => {
    hub.store.run("INSERT INTO device(id,person,kind,state,pin,at) VALUES('node-a','user','node','open','pin-a',?)", t0);
    hub.store.run("INSERT INTO device(id,person,kind,state,pin,at) VALUES('node-b','user','node','open','pin-b',?)", t0);
  });
  await rotateServerKey(hub, { next: true }, local, { now: t0, distribute: async () => {} });
  const afterOverlap = t0 + 30 * DAY_MS;

  await assert.rejects(
    rotateServerKey(hub, { cutover: true }, local, { now: afterOverlap }),
    e => e.code === "state" && e.unacknowledged.includes("node-a") && e.unacknowledged.includes("node-b")
  );
  const cut = await rotateServerKey(hub, { cutover: true, disconnect: true }, local, { now: afterOverlap });
  assert.equal(cut.action, "cutover");
  assert.deepEqual(cut.disconnectedDevices, ["node-a", "node-b"]);
  assert.equal(cut.reinviteRequired, true);
  assert.equal(hub.tables.device.get("node-a").state, "cut");
  assert.equal(hub.tables.device.get("node-b").state, "cut");
});
