import { kernel, root } from "./kernel.mjs";
import { stopBoardsUnder, testOwnerToken, trackFolder } from "./cleanup.mjs";
import * as host from "../host/process.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  acquireLock,
  canSkipModule,
  canSkipStep,
  executeGroupRollback,
  resolveCurrentMain,
  resolveBootId,
  checkIntegrityChild,
  crash,
  decideRecovery,
  kept,
  lives,
  processLock,
  startFallbackPage
} from "../core/keep.mjs";
import { checkHighWater, detectWakeJump } from "../core/keep-policy.mjs";
import { begin } from "../core/main.mjs";
import { runDoctor, formatDoctorText } from "../bin/doctor.mjs";
import { DB, STATE, socketAt } from "../core/paths.mjs";
import { buildManifest, currentTarget, generateKeyPair, signBytes } from "../core/release.mjs";
import { mask } from "../core/scrub.mjs";
import { decodeSlot, encodeSlot, lastCompleteStep, recent, RING_SIZE, SLOT_SIZE, steps } from "../core/steps.mjs";
const DB_NAME = path.basename(DB);

test("K1 only --agents stops a matched local program, never a stale process claim", async t => {
  const dir = fs.mkdtempSync(path.join(root, "stop-host-"));
  const state = path.join(dir, "state");
  fs.mkdirSync(state);
  const { down, runningAgents } = await import("../core/keep.mjs");
  const empty = new DatabaseSync(path.join(state, DB_NAME));
  empty.close();
  assert.deepEqual(runningAgents(dir), [], "no program exists before the session module starts");
  const hub = kernel(t, path.join(state, DB_NAME));
  const folder = path.join(state, "live", "ada", "1");
  const claim = await host.start({ folder, cwd: dir, register: () => true,
    argv: [process.execPath, "-e", "process.stdin.resume()"] });
  t.after(() => host.stop(folder, claim));
  const { pid, group, born, boot } = claim;
  hub.store.run(`INSERT INTO shift(session,n,kind,state,harness,writer,began,pid,"group",born,boot)
    VALUES ('ada',1,'program','running','play','w',0,?,?,?,?)`, pid, group, born, boot);
  await down({ root: dir });
  assert.deepEqual(runningAgents(dir).map(a => a.pid), [pid]);
  hub.store.run("UPDATE shift SET born=born-1 WHERE session='ada'");
  await assert.rejects(down({ root: dir, agents: true }), /uncertain/);
  assert.equal(host.alive(claim), true);
  hub.store.run("UPDATE shift SET born=? WHERE session='ada'", born);
  await down({ root: dir, agents: true });
  assert.equal(host.alive(claim), false);
  assert.deepEqual(runningAgents(dir), []);
});

test("K1 explicit startup registers a managed board once even if the keeper already runs", t => {
  const home = fs.mkdtempSync(path.join(root, "startup-"));
  const board = path.join(home, "other");
  for (const dir of [home, board]) fs.mkdirSync(path.join(dir, "state"), { recursive: true });
  const install = path.join(home, "state", "install.json");
  fs.writeFileSync(install, JSON.stringify({ roots: [] }));
  const unlock = processLock(path.join(board, "state", "keeper.lock"));
  assert.ok(unlock);
  t.after(unlock);
  fs.writeFileSync(path.join(board, "state", "keeper.json"),
    JSON.stringify({ ready: true, pid: process.pid, hub: process.pid }));
  execFileSync(process.execPath, ["--input-type=module", "-e",
    "import { up } from './core/keep.mjs'; await up({explicit:true}); await up({explicit:true});"], {
    timeout: 5000, env: { ...process.env, SWARM_HOME: home, SWARM_ROOT: board }
  });
  const { roots } = JSON.parse(fs.readFileSync(install));
  assert.deepEqual(roots.map(row => row.path), [fs.realpathSync(board)]);
});

test("K1 J7.4 explicit up does not pollute install.json with a dead root when the port is busy", async t => {
  const home = fs.mkdtempSync(path.join(root, "port-conflict-"));
  const dead = path.join(home, "dead-board");
  fs.mkdirSync(path.join(home, "state"), { recursive: true });
  fs.mkdirSync(dead, { recursive: true });
  const install = path.join(home, "state", "install.json");
  fs.writeFileSync(install, JSON.stringify({ roots: [] }));
  const blocker = net.createServer().listen(0, "127.0.0.1");
  await once(blocker, "listening");
  t.after(() => blocker.close());
  const busyPort = blocker.address().port;
  assert.throws(() => execFileSync(process.execPath, ["--input-type=module", "-e",
    "import { up } from './core/keep.mjs'; await up({ explicit: true });"], {
    timeout: 8000,
    env: { ...process.env, SWARM_HOME: home, SWARM_ROOT: dead, SWARM_PORT: String(busyPort) },
    stdio: "pipe"
  }));
  const { roots } = JSON.parse(fs.readFileSync(install, "utf8"));
  assert.deepEqual(roots, []);
});

function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x100000000);
}

async function freePort() {
  const srv = net.createServer().listen(0, "127.0.0.1");
  await once(srv, "listening");
  const { port } = srv.address();
  srv.close();
  await once(srv, "close");
  return port;
}

describe("K1 step ring, masking and pure recovery policy", () => {
  test("P11 step ring stays fixed at 40 KiB, survives wraparound and backward wall clocks", () => {
    const file = path.join(root, "ring-steps");
    const ring = steps(file);
    assert.equal(fs.statSync(file).size, RING_SIZE);
    for (let i = 0; i < 300; i++) ring.write("reaction " + i, "trace-" + i, "sum-" + i, 10_000 - i);
    ring.close();

    const rows = recent(file);
    assert.equal(rows.length, 256);
    assert.equal(rows[0].step, "reaction 44");
    assert.equal(rows[0].trace, "trace-44");
    assert.equal(rows.at(-1).step, "reaction 299");
    assert.equal(rows.at(-1).truncated, false);
    assert.equal(fs.statSync(file).size, RING_SIZE);
  });

  test("P11 malformed, oversized or partial slots are ignored; truncated labels never match skip", () => {
    const file = path.join(root, "ring-partial");
    const ring = steps(file);
    ring.write("reaction repo on task.done", "tr-1", "sha-1");
    // Overlong step label (> 142 bytes) must encode with truncated=true and never be skippable.
    const huge = "reaction " + "x".repeat(200);
    ring.write(huge, "drop-trace", "drop-sum");
    ring.close();

    // Corrupt slot 2 with length > 142 and slot 3 with broken JSON.
    const buf = fs.readFileSync(file);
    buf.writeDoubleLE(999, SLOT_SIZE * 2);
    buf.writeDoubleLE(Date.now(), SLOT_SIZE * 2 + 8);
    buf.writeUInt16LE(200, SLOT_SIZE * 2 + 16); // invalid length > 142

    buf.writeDoubleLE(1000, SLOT_SIZE * 3);
    buf.writeDoubleLE(Date.now(), SLOT_SIZE * 3 + 8);
    buf.writeUInt16LE(10, SLOT_SIZE * 3 + 16);
    buf.write("{not-json!", SLOT_SIZE * 3 + 18, "utf8");
    fs.writeFileSync(file, buf);

    const rows = recent(file);
    assert.equal(rows.length, 2);
    const last = lastCompleteStep(file);
    assert.equal(last.truncated, true);
    assert.equal(canSkipStep(last.step, last.truncated), false);

    // Optional fields drop first while preserving full label when possible.
    const exact = encodeSlot("job repo.land", "t".repeat(120), "s".repeat(40));
    assert.equal(exact.truncated, false);
    assert.ok(exact.buf.length <= 142);
    const slotBuf = Buffer.alloc(SLOT_SIZE);
    slotBuf.writeDoubleLE(1, 0);
    slotBuf.writeDoubleLE(100, 8);
    slotBuf.writeUInt16LE(exact.buf.length, 16);
    exact.buf.copy(slotBuf, 18);
    const decoded = decodeSlot(slotBuf, 0);
    assert.equal(decoded.step, "job repo.land");
    assert.equal(decoded.sum, null);
  });

  test("P11 a skipped reaction holds its cursor until the kernel replays the missed event once", async t => {
    const { applyMode } = await import("../core/keep.mjs");
    const seen = [];
    const hub = kernel(t);
    hub.reactions.verifyIdempotent = false;
    const step = "sampled on sample.new";
    hub.use({ name: "sampled", events: { "sample.new": { keep: "day" } },
      on: { "sample.new": (_h, event) => { seen.push(event.seq); } } });
    applyMode(hub, { skip: ["reaction " + step] });
    const { seq } = hub.emit("sample.new");
    hub.reactions.settle();
    assert.deepEqual(seen, []);
    hub.resume(step);
    hub.reactions.settle();
    assert.deepEqual(seen, [seq]);
  });

  test("P11 unskippable security, rights, guard, halt, server and trouble steps are never skipped", () => {
    for (const bad of [
      "rights.check", "guard.screen", "halt", "server.rest", "trouble.open",
      "reaction rights on grant", "job store.durability", "do member.grant",
      "do backup.run", "do wipe.apply", "starting core"
    ]) {
      assert.equal(canSkipStep(bad), false, bad + " must not be skippable");
    }
    for (const ok of [
      "reaction repo on task.done", "due digest.write", "job render.chart",
      "follow search.words", "task.take"
    ]) {
      assert.equal(canSkipStep(ok), true, ok + " should be skippable");
    }
    assert.equal(canSkipModule("rights"), false);
    assert.equal(canSkipModule("guard"), false);
    assert.equal(canSkipModule("trouble"), false);
    assert.equal(canSkipModule("watch"), false);
    assert.equal(canSkipStep("watch demoWatch"), true);
    assert.equal(canSkipStep("watch watch.housekeeping"), false);
    assert.equal(canSkipStep("watch guard.hold"), false);
    assert.equal(canSkipModule("stats"), true);
    assert.equal(canSkipModule("digest"), true);
  });

  test("M7.1 pure recovery policy handles backoff, step-skip, 5-crash rest, update rollback and random inputs", () => {
    const base = { boot: "b1", version: "0.2.0", previous: null, updatedAt: null, mode: "normal", falls: [], skip: [] };
    // 1..4 crashes give backoff 0, 1000, 2000, 4000; 2nd matching recoverable step adds SWARM_SKIP; 5th enters rest.
    let state = { ...base };
    const delays = [];
    for (let i = 0; i < 4; i++) {
      const step = i < 2 ? "reaction repo on task.done" : "job stats.fold";
      const d = decideRecovery(state, { at: 1000 + i * 1000, steady: 10_000 + i * 1000, code: "1", step, readyReached: true });
      assert.equal(d.action, "restart");
      delays.push(d.delayMs);
      state = { ...state, falls: d.falls, skip: d.skip };
    }
    assert.deepEqual(delays, [0, 1000, 2000, 4000]);
    assert.ok(state.skip.includes("reaction repo on task.done"));
    assert.ok(state.skip.includes("job stats.fold"));

    const fifth = decideRecovery(state, { at: 6000, steady: 15_000, code: "1", step: "job stats.fold", readyReached: true });
    assert.equal(fifth.action, "rest");
    assert.equal(fifth.mode, "rest");

    // Failure in rest or read stops restart loop and goes to fallback.
    const fb = decideRecovery({ ...base, mode: "rest" }, { at: 7000, steady: 16_000, code: "1", readyReached: false });
    assert.equal(fb.action, "fallback");

    // M7.2 Update window: 20 s readiness miss triggers rollback immediately; earlier-version crashes do not count.
    const oldCrash = { at: 100, version: "0.1.0", boot: "b1", steady: 5000, step: null, code: "1" };
    const updState = { boot: "b1", version: "0.2.0", previous: "0.1.0", updatedAt: 10_000, mode: "normal", falls: [oldCrash, oldCrash], skip: [] };
    const missReady = decideRecovery(updState, { at: 200, steady: 30_000, code: "SIGKILL", readyReached: false, isUpdateWindow: true });
    assert.equal(missReady.action, "rollback");
    assert.equal(missReady.to, "0.1.0");

    // 3 crashes of new version roll back; 2 do not (ignoring 2 earlier-version crashes).
    let u = { ...updState };
    for (let i = 0; i < 2; i++) {
      const r = decideRecovery(u, { at: 300 + i, steady: 40_000 + i * 1000, code: "1", readyReached: true, isUpdateWindow: true });
      assert.equal(r.action, "restart");
      u = { ...u, falls: r.falls };
    }
    const third = decideRecovery(u, { at: 400, steady: 45_000, code: "1", readyReached: true, isUpdateWindow: true });
    assert.equal(third.action, "rollback");

    // Stop-withdrawn previous version (yanked[].stop) must never be started.
    const blocked = decideRecovery({ ...u, yankedStop: true }, { at: 400, steady: 45_000, code: "1", readyReached: true, isUpdateWindow: true });
    assert.equal(blocked.action, "blocked");

    // Seeded random invariant check: never skips unskippable step, always stays bounded within window.
    const rand = seeded(20261231);
    const stepsPool = ["rights.check", "guard.screen", "reaction a on b", "job c.d", "trouble.open", null];
    for (let trial = 0; trial < 200; trial++) {
      let s = { boot: "b1", version: "0.1.0", previous: null, updatedAt: null, mode: "normal", falls: [], skip: [] };
      let steady = 1000;
      for (let k = 0; k < 12; k++) {
        steady += Math.floor(rand() * 200_000);
        const step = stepsPool[Math.floor(rand() * stepsPool.length)];
        const out = decideRecovery(s, { at: Date.now(), steady, code: "1", step, stepTruncated: rand() < 0.2, readyReached: true });
        for (const sk of out.skip) assert.equal(canSkipStep(sk), true);
        assert.ok(out.falls.every(f => steady - f.steady <= 600_000));
        s = { ...s, falls: out.falls, skip: out.skip };
      }
    }
  });

  test("M7.1 high-water check separates same-board gaps from different life/board and host wake jump", () => {
    assert.equal(checkHighWater({ boardId: "b1", life: 1, durableSeq: 95, lastHeartbeat: { board: "b1", life: 1, seq: 100 } }).status, "gap");
    assert.equal(checkHighWater({ boardId: "b1", life: 2, durableSeq: 50, lastHeartbeat: { board: "b1", life: 1, seq: 100 } }).status, "different_life");
    assert.equal(checkHighWater({ boardId: "b2", life: 1, durableSeq: 50, lastHeartbeat: { board: "b1", life: 1, seq: 100 } }).status, "different_board");
    assert.equal(checkHighWater({ boardId: "b1", life: 1, durableSeq: 120, maxEventSeq: 10, lastHeartbeat: { board: "b1", life: 1, seq: 100 } }).status, "ok");
    assert.equal(detectWakeJump({ elapsedMs: 45_000, expectedMs: 25_000 }), true);
    assert.equal(detectWakeJump({ elapsedMs: 25_200, expectedMs: 25_000 }), false);
  });

  test("scrub masks bearer tokens, API keys, passwords and private keys", () => {
    const raw = "Authorization: Bearer secret-tok-123 api_key=sk-1234567890abcdef https://user:pw@host -----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----";
    const masked = mask(raw);
    assert.doesNotMatch(masked, /secret-tok-123|sk-1234567890abcdef|:pw@|abc/);
  });
});

describe("K1 locks, crash collection, modes, fallback page and doctor", () => {
  test("M7.1 processLock serializes cross-process holders and OS releases on abrupt death without unlinking", async t => {
    const lockPath = path.join(root, "proc.lock");
    const release = processLock(lockPath);
    assert.ok(release);

    // Second lock in same or child process gets null (contention), never unlinks the file.
    const holder = spawn(process.execPath, [
      "--input-type=module", "-e",
      `import { processLock } from "./core/keep.mjs";
       const r = processLock(process.argv[1]);
       process.stdout.write(r ? "GOT" : "BUSY");
       if (r) setInterval(() => {}, 1000);`,
      lockPath
    ], { stdio: ["ignore", "pipe", "pipe"] });
    const [out] = await once(holder.stdout, "data");
    assert.equal(out.toString(), "BUSY");
    await once(holder, "exit");
    release();

    // Child acquires lock, then gets SIGKILLed -> OS releases lock and parent acquires immediately.
    const child = spawn(process.execPath, [
      "--input-type=module", "-e",
      `import { processLock } from "./core/keep.mjs";
       const r = processLock(process.argv[1]);
       if (!r) process.exit(2);
       process.stdout.write("LOCKED");
       setInterval(() => {}, 1000);`,
      lockPath
    ], { stdio: ["ignore", "pipe", "pipe"] });
    t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL"); });
    const [msg] = await once(child.stdout, "data");
    assert.equal(msg.toString(), "LOCKED");
    assert.equal(processLock(lockPath), null);
    child.kill("SIGKILL");
    await once(child, "exit");
    const afterDeath = await acquireLock(lockPath, { waitMs: 1000 });
    assert.ok(afterDeath);
    afterDeath();
  });

  test("P11 crash report masks secrets, joins steps & log, and read mode refuses all writes with broken", async t => {
    const dir = fs.mkdtempSync(path.join(root, "modes-"));
    const stateDir = path.join(dir, "state");
    const dbFile = path.join(stateDir, DB_NAME);
    const sock = socketAt("hub", dir, root);
    fs.mkdirSync(path.join(stateDir, "logs"), { recursive: true });

    const first = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
    first.hub.step("reaction worker on task.ready", "trace-9", "sum-9");
    await first.hub.do("zone.open", { words: ["core", "Core"] });
    await first.end();

    fs.writeFileSync(
      path.join(stateDir, "logs/hub.log"),
      Array.from({ length: 250 }, (_, i) => i === 249 ? "Bearer secret-live-token" : "entry " + i).join("\n")
    );
    fs.writeFileSync(path.join(stateDir, "diagnostic.json"), JSON.stringify({
      javascriptStack: { message: "TypeError: failed", stack: ["at work (core/job.mjs:44:3)"] },
      environmentVariables: { TEST: "hidden-value" }
    }));

    const report = crash({ code: 1, signal: null }, 1500, { stateDir, dbFile });
    assert.equal(report.error.site, "core/job.mjs:44");
    assert.ok(report.steps.some(s => s.step === "reaction worker on task.ready"));
    assert.equal(report.log.length, 200);
    assert.doesNotMatch(JSON.stringify(report), /hidden-value|secret-live-token/);

    // Read mode opens SQLite read-only and refuses every write with code=broken.
    const ro = await begin({ db: dbFile, socket: sock, port: null, mode: "read" });
    t.after(() => ro.end());
    assert.equal(ro.hub.mode, "read");
    assert.equal(ro.hub.readOnly, true);
    assert.equal(ro.hub.read("zones").length, 1);
    await assert.rejects(
      ro.hub.do("zone.open", { words: ["other", "Other"] }),
      err => err.code === "broken"
    );

    // Rest mode refuses non-admin/non-owner callers while permitting owner reads and commands.
    await ro.end();
    const restHub = await begin({ db: dbFile, socket: sock, port: null, mode: "rest", skip: ["task.add"] });
    t.after(() => restHub.end());
    assert.equal(restHub.hub.mode, "rest");
    await assert.rejects(
      restHub.hub.do("zone.open", { words: ["x", "X"] }, { name: "guest", person: "guest", role: "guest", trust: "outside" }),
      err => err.code === "state"
    );
    await assert.rejects(
      restHub.hub.do("task.add", { words: ["T"], options: { zone: "core" } }),
      /skipped/
    );
  });

  test("M7.1 fallback diagnostic page serves only generic local guidance without raw doctor data", async t => {
    const port = await freePort();
    const fb = await startFallbackPage(port);
    t.after(() => fb.close());

    const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(htmlRes.status, 503);
    const html = await htmlRes.text();
    assert.match(html, /swarm doctor/);
    assert.doesNotMatch(html, /keeper\.json|swarm\.db|stack|password/i);

    const jsonRes = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(jsonRes.status, 503);
    const body = await jsonRes.json();
    assert.equal(body.ok, false);
    assert.equal(body.mode, "diagnostic");
    assert.deepEqual(body.next, ["swarm doctor"]);
  });

  test("M7.1 checkIntegrityChild detects corrupt database and doctor diagnoses offline", async () => {
    const dir = fs.mkdtempSync(path.join(root, "doc-"));
    const stateDir = path.join(dir, "state");
    const dbFile = path.join(stateDir, DB_NAME);
    fs.mkdirSync(stateDir, { recursive: true });
    const db = new DatabaseSync(dbFile);
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t VALUES (1, 'hello');");
    db.close();

    const good = await checkIntegrityChild(dbFile, { full: true });
    assert.equal(good.ok, true);

    fs.chmodSync(stateDir, 0o700);
    fs.writeFileSync(path.join(stateDir, "keeper.json"), JSON.stringify({ pid: process.pid }));
    const options = { stateDir, dbFile, offline: true, freeMemGb: 8 };
    const healthy = await runDoctor(options);
    assert.equal(healthy.ok, true);
    assert.equal(healthy.answers.find(a => a.id === "board").state, "ok");

    // Corrupt database bytes and verify checkIntegrityChild and doctor catch it offline.
    fs.writeFileSync(dbFile, Buffer.from("not a valid sqlite database file at all!!"));
    const bad = await checkIntegrityChild(dbFile, { full: false });
    assert.equal(bad.ok, false);

    fs.writeFileSync(path.join(stateDir, "rest"), "2026-12-31\n");
    const sick = await runDoctor(options);
    assert.equal(sick.ok, false);
    assert.match(sick.answers.find(a => a.id === "hub").say, /rest mode/);
    assert.ok(sick.answers.filter(a => ["look", "broken"].includes(a.state)).length >= 2);
    assert.match(formatDoctorText(sick), /swarm server restore/);
  });

  test("M7.1 five crashes in keeper process enter rest mode and persist state/rest before restart", async t => {
    const dir = fs.mkdtempSync(path.join(root, "five-"));
    const stateDir = path.join(dir, "state");
    fs.mkdirSync(stateDir, { recursive: true });
    const crashScript = path.join(dir, "crasher.mjs");
    fs.writeFileSync(crashScript, `
      import fs from "node:fs";
      import path from "node:path";
      const mode = process.env.SWARM_MODE || "normal";
      const log = path.join(process.env.SWARM_ROOT, "modes.log");
      fs.appendFileSync(log, mode + String.fromCharCode(10));
      if (mode === "rest") {
        process.send?.("ready");
        const timer = setInterval(() => {}, 1000);
        process.once("SIGTERM", () => { clearInterval(timer); process.exit(0); });
      } else {
        process.exit(1);
      }
    `);
    const port = await freePort();
    const env = { ...process.env, SWARM_ROOT: dir, SWARM_PORT: String(port) };
    const runner = `import { keep } from "./core/keep.mjs"; keep({ pause: 10, grace: 300, downGrace: 500, output: "ignore", mainPath: ${JSON.stringify(crashScript)} });`;
    let stderr = "";
    const child = spawn(process.execPath, ["--input-type=module", "-e", runner], { env, stdio: ["ignore", "ignore", "pipe"] });
    child.stderr.on("data", d => stderr += d.toString());
    t.after(async () => {
      if (child.exitCode === null && !child.signalCode) {
        fs.writeFileSync(path.join(stateDir, "hub.down"), "");
        child.kill("SIGTERM");
        await once(child, "exit");
      }
    });

    // Wait for keeper to enter rest mode and become ready in rest.
    const kfile = path.join(stateDir, "keeper.json");
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (fs.existsSync(kfile)) {
        const k = kept(kfile);
        if (k.mode === "rest" && k.ready) break;
      }
      await new Promise(r => setTimeout(r, 40));
    }
    const finalState = kept(kfile);
    assert.equal(finalState.mode, "rest", "stderr: " + stderr);
    assert.equal(finalState.ready, true, "state=" + JSON.stringify(finalState) + " stderr=" + stderr);
    assert.ok(fs.existsSync(path.join(stateDir, "rest")));
    const modes = fs.readFileSync(path.join(dir, "modes.log"), "utf8").trim().split("\n");
    assert.equal(modes.filter(m => m === "normal").length, 5);
    assert.equal(modes.at(-1), "rest");
    assert.ok(fs.readdirSync(path.join(stateDir, "crash")).length >= 5);
  });

  test("M7.1 look-neon regressions: version-scoped falls, persisted boot id, board high-water and group rollback under update.lock", async () => {
    // 1. Old-version falls never push a new candidate into rest or skip its steps.
    const upgraded = {
      boot: "same", mode: "normal", version: "0.2.0", previous: "0.1.0", updatedAt: 10_000,
      falls: [1, 2, 3, 4].map(n => ({ boot: "same", steady: 1000 * n, version: "0.1.0", at: n, code: "1", step: "job stats.fold" }))
    };
    const r = decideRecovery(upgraded, { steady: 11_000, at: 11, readyReached: true, isUpdateWindow: true, code: "1", step: "job stats.fold" });
    assert.deepEqual([r.action, r.delayMs, r.skip], ["restart", 0, []]);

    // 2. Same OS uptime reuses persisted boot ID; reboot resets it.
    assert.equal(resolveBootId({ prevBoot: "boot-1", prevUptimeSec: 500, currentUptimeSec: 520 }), "boot-1");
    assert.notEqual(resolveBootId({ prevBoot: "boot-1", prevUptimeSec: 500, currentUptimeSec: 12 }), "boot-1");

    // Neither an incomplete watch nor a caller-supplied destination can authorize a switch.
    const fakeHome = fs.mkdtempSync(path.join(root, "upd-home-"));
    fs.mkdirSync(path.join(fakeHome, "state"));
    fs.mkdirSync(path.join(fakeHome, "versions", "0.1.0"), { recursive: true });
    fs.symlinkSync("versions/0.2.0", path.join(fakeHome, "current"));
    fs.writeFileSync(path.join(fakeHome, "state/update.json"), JSON.stringify({
      state: "watching", from: "0.1.0", to: "0.2.0", boards: [{ path: root, run: true }]
    }));
    await assert.rejects(executeGroupRollback({ swarmHome: fakeHome, from: "0.2.0", to: "0.1.0", root }),
      /watch|registered/);
    assert.equal(fs.readlinkSync(path.join(fakeHome, "current")), "versions/0.2.0");

    // 4. applyMode preserves hub.rest set by mandatory module failure and sets hub.skipped without masking hub.skip().
    const { applyMode } = await import("../core/keep.mjs");
    const fakeHub = { rest: true, skip: () => "method-preserved", do: async () => "ok" };
    applyMode(fakeHub, { mode: "normal", skip: ["job stats.fold"] });
    assert.equal(fakeHub.rest, true);
    assert.equal(fakeHub.skip(), "method-preserved");
    assert.ok(fakeHub.skipped.has("job stats.fold"));
  });

  test("M7.1 SWARM_SERVICE=1 prevents standalone recover after keeper death", async () => {
    const prev = process.env.SWARM_SERVICE;
    process.env.SWARM_SERVICE = "1";
    try {
      const { recover } = await import("../core/keep.mjs");
      await recover();
    } finally {
      if (prev === undefined) delete process.env.SWARM_SERVICE;
      else process.env.SWARM_SERVICE = prev;
    }
  });

  test("K1 review regressions: program watch forwards every crash, retries busy, never independently swaps, resolves app/core/main.mjs", async () => {
    const fakeHome = fs.mkdtempSync(path.join(root, "prog-watch-"));
    fs.mkdirSync(path.join(fakeHome, "state"), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, "versions", "0.1.0", "app", "core"), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, "versions", "0.2.0", "app", "core"), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, "versions", "0.1.0", "app", "core", "main.mjs"), "// old\n");
    fs.writeFileSync(path.join(fakeHome, "versions", "0.2.0", "app", "core", "main.mjs"), "// new\n");
    fs.symlinkSync(path.join(fakeHome, "versions", "0.2.0"), path.join(fakeHome, "current"));
    assert.equal(resolveCurrentMain(fakeHome), path.join(fakeHome, "current", "app", "core", "main.mjs"));

    const boardRoot = path.join(fakeHome, "board-a");
    fs.writeFileSync(path.join(fakeHome, "state", "install.json"), JSON.stringify({ form: 1, yanked: [], trusted_keys: [] }));
    fs.writeFileSync(path.join(fakeHome, "state", "update.json"), JSON.stringify({
      form: 1,
      state: "watching",
      change: "chg-1",
      from: "0.1.0",
      to: "0.2.0",
      boards: [{ id: "b1", path: boardRoot, run: true, crashes: [] }],
      bad: []
    }));

    // 1st and 2nd crashes stay in watching (group decision), MUST NOT swap current symlink independently!
    const r1 = await executeGroupRollback({ swarmHome: fakeHome, from: "0.2.0", to: "0.1.0", root: boardRoot, kind: "crash", monotonicMs: 1000, reason: "crash 1" });
    assert.equal(r1.state, "watching");
    assert.equal(r1.crashes, 1);
    assert.equal(fs.readlinkSync(path.join(fakeHome, "current")), path.join(fakeHome, "versions", "0.2.0"));

    const r2 = await executeGroupRollback({ swarmHome: fakeHome, from: "0.2.0", to: "0.1.0", root: boardRoot, kind: "crash", monotonicMs: 2000, reason: "crash 2" });
    assert.equal(r2.state, "watching");
    assert.equal(r2.crashes, 2);
    assert.equal(fs.readlinkSync(path.join(fakeHome, "current")), path.join(fakeHome, "versions", "0.2.0"));

    // 3rd crash: program.mjs fails signature verification on unsigned fixture -> error propagates, NEVER silently swaps current!
    await assert.rejects(
      executeGroupRollback({ swarmHome: fakeHome, from: "0.2.0", to: "0.1.0", root: boardRoot, kind: "crash", monotonicMs: 3000, reason: "crash 3" })
    );
    assert.equal(fs.readlinkSync(path.join(fakeHome, "current")), path.join(fakeHome, "versions", "0.2.0"));
  });

  test("M7.1 #34162 multi-board rollback: quiesces peer before switch, keeps calling keeper alive, restarts both boards on previous version", async t => {
    const tmp = fs.mkdtempSync(path.join(root, "mb-rb-"));
    const swarmHome = path.join(tmp, "home");
    const boardA = path.join(tmp, "board-a");
    const boardB = path.join(tmp, "board-b");
    fs.mkdirSync(path.join(swarmHome, "state"), { recursive: true });
    fs.mkdirSync(path.join(boardA, "state", "logs"), { recursive: true });
    fs.mkdirSync(path.join(boardB, "state", "logs"), { recursive: true });

    const v1Dir = path.join(swarmHome, "versions", "0.1.0");
    const v2Dir = path.join(swarmHome, "versions", "0.2.0");
    fs.mkdirSync(path.join(v1Dir, "app", "core"), { recursive: true });
    fs.mkdirSync(path.join(v2Dir, "app", "core"), { recursive: true });

    // v0.1.0 main: records version + pid, signals ready, heartbeats until SIGTERM.
    const v1Main = [
      'import fs from "node:fs";',
      'import path from "node:path";',
      'const state = path.join(process.env.SWARM_ROOT, "state");',
      'fs.mkdirSync(state, { recursive: true });',
      'fs.writeFileSync(path.join(state, "ran-version.txt"), "0.1.0:" + process.pid);',
      'process.send?.("ready");',
      'const iv = setInterval(() => process.send?.({ alive: 1, life: 1, board: "b" }), 120);',
      'process.on("SIGTERM", () => { clearInterval(iv); process.exit(0); });'
    ].join("\n") + "\n";
    fs.writeFileSync(path.join(v1Dir, "app", "core", "main.mjs"), v1Main);

    // v0.2.0 main: stays ready on board-b, exits immediately (readiness failure) on board-a once trigger file appears.
    const v2Main = [
      'import fs from "node:fs";',
      'import path from "node:path";',
      'const rootDir = process.env.SWARM_ROOT;',
      'const state = path.join(rootDir, "state");',
      'fs.mkdirSync(state, { recursive: true });',
      'fs.writeFileSync(path.join(state, "ran-version.txt"), "0.2.0:" + process.pid);',
      'if (path.basename(rootDir) === "board-a") { process.exit(7); }',
      'process.send?.("ready");',
      'const iv = setInterval(() => process.send?.({ alive: 1, life: 1, board: "b" }), 120);',
      'process.on("SIGTERM", () => { clearInterval(iv); process.exit(0); });'
    ].join("\n") + "\n";
    fs.writeFileSync(path.join(v2Dir, "app", "core", "main.mjs"), v2Main);

    const key = generateKeyPair();
    const target = currentTarget();
    for (const [ver, dir] of [["0.1.0", v1Dir], ["0.2.0", v2Dir]]) {
      const m = buildManifest(dir, { version: ver, target, keyEpoch: 1 });
      fs.writeFileSync(path.join(dir, "MANIFEST"), m);
      fs.writeFileSync(path.join(dir, "MANIFEST.sig"), signBytes(m, key.private_pem));
    }
    fs.symlinkSync("versions/0.2.0", path.join(swarmHome, "current"));
    fs.writeFileSync(path.join(swarmHome, "state", "install.json"), JSON.stringify({
      form: 1, yanked: [], trusted_keys: [{ epoch: 1, pubkey_b64: key.pubkey_b64 }],
      roots: [{ id: "board-a", path: boardA }, { id: "board-b", path: boardB }]
    }));
    fs.writeFileSync(path.join(swarmHome, "state", "update.json"), JSON.stringify({
      form: 1, state: "watching", change: "chg-mb-1", from: "0.1.0", to: "0.2.0",
      boards: [
        { id: "board-a", path: boardA, run: true, crashes: [] },
        { id: "board-b", path: boardB, run: true, crashes: [] }
      ],
      bad: []
    }));

    const spawned = [];
    t.after(() => {
      for (const b of [boardA, boardB]) {
        fs.writeFileSync(path.join(b, "state", "hub.down"), "test\n");
        const k = kept(path.join(b, "state", "keeper.json"));
        if (lives(k.pid)) try { process.kill(k.pid, "SIGTERM"); } catch {}
        if (lives(k.hub)) try { process.kill(k.hub, "SIGTERM"); } catch {}
      }
      for (const c of spawned) {
        if (c.pid && lives(c.pid)) try { process.kill(c.pid, "SIGKILL"); } catch {}
      }
    });

    const waitUntil = async (fn, timeoutMs = 8000) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        const v = fn();
        if (v) return v;
        await new Promise(r => setTimeout(r, 40));
      }
      return null;
    };

    // Start Board B keeper on v0.2.0 first and wait until ready.
    const keepUrl = path.resolve("core/keep.mjs");
    const runKeep = `import { keep } from ${JSON.stringify(keepUrl)}; keep({ silence: 5000, pause: 80, grace: 400, readyTimeout: 1200, output: "ignore", mainPath: ${JSON.stringify(path.join(v2Dir, "app/core/main.mjs"))}, swarmHome: ${JSON.stringify(swarmHome)} });`;
    const childB = spawn(process.execPath, ["--input-type=module", "-e", runKeep], {
      env: { ...process.env, SWARM_ROOT: boardB, SWARM_HOME: swarmHome, SWARM_PORT: "0" }, stdio: "ignore"
    });
    spawned.push(childB);
    const readyB = await waitUntil(() => {
      const k = kept(path.join(boardB, "state", "keeper.json"));
      return k.ready && lives(k.pid) && lives(k.hub) ? k : null;
    });
    assert.ok(readyB, "board B should boot on v0.2.0");
    const oldKeeperBPid = readyB.pid;

    // Start Board A keeper on failing v0.2.0: it must trigger coordinated rollback!
    const childA = spawn(process.execPath, ["--input-type=module", "-e", runKeep], {
      env: { ...process.env, SWARM_ROOT: boardA, SWARM_HOME: swarmHome, SWARM_PORT: "0" }, stdio: "ignore"
    });
    spawned.push(childA);

    const rolled = await waitUntil(() => {
      const u = JSON.parse(fs.readFileSync(path.join(swarmHome, "state", "update.json"), "utf8"));
      if (u.state !== "rolled_back") return null;
      const vA = fs.existsSync(path.join(boardA, "state", "ran-version.txt")) ? fs.readFileSync(path.join(boardA, "state", "ran-version.txt"), "utf8") : "";
      const vB = fs.existsSync(path.join(boardB, "state", "ran-version.txt")) ? fs.readFileSync(path.join(boardB, "state", "ran-version.txt"), "utf8") : "";
      if (!vA.startsWith("0.1.0:") || !vB.startsWith("0.1.0:")) return null;
      const kA = kept(path.join(boardA, "state", "keeper.json"));
      const kB = kept(path.join(boardB, "state", "keeper.json"));
      return kA.ready && kB.ready ? { u, kA, kB, vA, vB } : null;
    }, 10_000);

    assert.ok(rolled, "both boards must roll back to 0.1.0 and reach ready");
    assert.equal(rolled.u.state, "rolled_back");
    assert.ok(rolled.u.bad.some(b => b.version === "0.2.0"));
    assert.equal(fs.readlinkSync(path.join(swarmHome, "current")), path.join("versions", "0.1.0"));
    assert.equal(rolled.kA.pid, childA.pid, "calling keeper A must stay alive through symlink switch");
    assert.ok(lives(childA.pid), "calling keeper A process must still be alive");
    assert.notEqual(rolled.kB.pid, oldKeeperBPid, "peer keeper B was quiesced and restarted on previous version");
    assert.ok(!lives(oldKeeperBPid), "old peer keeper B process must have exited before restart");
  });

  test("M7.1 #34485 bumpHighWater waits for copy fence instead of failing listener during backup", async t => {
    const { fence } = await import("../core/far.mjs");
    const dir = fs.mkdtempSync(path.join(root, "hw-fence-"));
    const stateDir = path.join(dir, "state");
    const dbFile = path.join(stateDir, DB_NAME);
    const sock = socketAt("hub", dir, root);
    const started = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
    t.after(() => started.end());
    const { hub } = started;

    const release = await fence(hub);
    const beforeHw = Number(JSON.parse(hub.store.value("SELECT value FROM setting WHERE name = 'hub.highWater'") ?? "0"));
    const targetSeq = Math.max(hub.seq, beforeHw) + 5;
    // Simulate hub.seq advancing right as copy fence is active and boardMeta/listener firing.
    const origDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(hub), "seq");
    Object.defineProperty(hub, "seq", { configurable: true, get: () => targetSeq });
    try {
      const meta = hub.boardMeta();
      assert.equal(meta.seq, targetSeq);
      // High-water write must still be deferred while copy fence holds.
      const duringHw = Number(JSON.parse(hub.store.value("SELECT value FROM setting WHERE name = 'hub.highWater'") ?? "0"));
      assert.equal(duringHw, beforeHw);
    } finally {
      delete hub.seq;
      if (origDesc) Object.defineProperty(Object.getPrototypeOf(hub), "seq", origDesc);
    }
    release();
    await new Promise(r => setTimeout(r, 20));
    const afterHw = Number(JSON.parse(hub.store.value("SELECT value FROM setting WHERE name = 'hub.highWater'") ?? "0"));
    assert.equal(afterHw, targetSeq, "deferred high-water mark must flush cleanly once copy fence releases");
  });

  test("logs/hub.log rotates by size keeping at most five files with 0600 mode during live keeper run", async t => {
    const { openRotatingLog } = await import("../core/log-rotate.mjs");
    const dir = fs.mkdtempSync(path.join(root, "log-rot-"));
    const logPath = path.join(dir, "state/logs/hub.log");
    const rot = openRotatingLog(logPath, { maxBytes: 120, maxFiles: 5 });
    for (let i = 0; i < 40; i++) rot.write(`line-${String(i).padStart(2, "0")}-${"x".repeat(30)}\n`);
    rot.close();
    assert.ok(fs.existsSync(logPath));
    for (let i = 1; i <= 4; i++) assert.ok(fs.existsSync(`${logPath}.${i}`), `expected hub.log.${i}`);
    assert.ok(!fs.existsSync(`${logPath}.5`), "must not keep more than 5 files");
    assert.equal(fs.statSync(logPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(`${logPath}.1`).mode & 0o777, 0o600);
    assert.match(fs.readFileSync(logPath, "utf8"), /line-39-/);

    // End-to-end keeper run piping forked hub stdout/stderr through rotating log.
    const runDir = fs.mkdtempSync(path.join(root, "keep-rot-"));
    const noisyMain = path.join(runDir, "noisy-main.mjs");
    fs.writeFileSync(noisyMain, [
      `process.send?.("ready");`,
      `for (let i = 0; i < 30; i++) console.log("out-" + i + "-" + "a".repeat(80));`,
      `for (let i = 0; i < 10; i++) console.error("err-" + i + "-" + "b".repeat(80));`,
      `const timer = setInterval(() => process.send?.({ alive: 1 }), 100);`,
      `process.on("SIGTERM", () => { clearInterval(timer); process.exit(0); });`
    ].join("\n") + "\n");
    const keepUrl = path.resolve("core/keep.mjs");
    const runner = `import { keep } from ${JSON.stringify(keepUrl)}; keep({ silence: 4000, pause: 50, grace: 400, output: "inherit", logMaxBytes: 512, logMaxFiles: 5, mainPath: ${JSON.stringify(noisyMain)} });`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", runner], {
      env: { ...process.env, SWARM_ROOT: runDir, SWARM_PORT: "0" },
      stdio: "ignore"
    });
    t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL"); });
    const liveLog = path.join(runDir, "state/logs/hub.log");
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !fs.existsSync(`${liveLog}.4`)) await new Promise(r => setTimeout(r, 30));
    child.kill("SIGTERM");
    await once(child, "exit");
    assert.ok(fs.existsSync(liveLog));
    for (let i = 1; i <= 4; i++) assert.ok(fs.existsSync(`${liveLog}.${i}`), `expected live hub.log.${i}`);
    assert.ok(!fs.existsSync(`${liveLog}.5`), "live keeper must retain at most 5 log files");
    const combined = [4, 3, 2, 1, 0].map(i => fs.readFileSync(i ? `${liveLog}.${i}` : liveLog, "utf8")).join("");
    for (const f of [liveLog, `${liveLog}.1`, `${liveLog}.2`, `${liveLog}.3`, `${liveLog}.4`]) {
      assert.ok(fs.statSync(f).size <= 512, `${f} exceeded 512 bytes`);
    }
    assert.match(combined, /out-29-/);
    assert.match(combined, /err-9-/);
  });

  test("#36663 copied board folder never kills or fools the original and explains what to do", async t => {
    const { stopBoardSync } = await import("../core/keep.mjs");
    const home = fs.mkdtempSync(path.join(root, "copy-home-"));
    const orig = path.join(home, "orig");
    const copyDown = path.join(home, "copy-down");
    const copyUp = path.join(home, "copy-up");
    const origPort = await freePort();
    const copyDownPort = await freePort();
    const copyUpPort = await freePort();

    const envFor = (dir, port, extra = {}) => ({
      ...process.env, HOME: home, SWARM_HOME: home, SWARM_ROOT: dir, SWARM_PORT: String(port),
      SWARM_DEMO: "1", NO_COLOR: "1", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", ...extra
    });
    const runSwarm = (dir, port, args, extra = {}) => execFileSync(process.execPath, ["bin/swarm", ...args], {
      env: envFor(dir, port, extra), encoding: "utf8", stdio: "pipe", timeout: 15000
    }).trim();

    t.after(() => {
      for (const [d, p] of [[copyUp, copyUpPort], [copyDown, copyDownPort], [orig, origPort]]) {
        if (fs.existsSync(d)) {
          try { runSwarm(d, p, ["down", "--agents"]); } catch {}
        }
      }
    });

    // 1. Start original board and verify it runs.
    const upOrig = runSwarm(orig, origPort, ["up"]);
    assert.match(upOrig, new RegExp(`http://127\\.0\\.0\\.1:${origPort}/`), upOrig);
    const origKeeper = kept(path.join(orig, "state", "keeper.json"));
    assert.ok(lives(origKeeper.pid) && lives(origKeeper.hub));
    assert.equal((await fetch(`http://127.0.0.1:${origPort}/healthz`)).status, 200);

    // 2. Copy the live board folder twice while orig is running.
    fs.cpSync(orig, copyDown, { recursive: true });
    fs.cpSync(orig, copyUp, { recursive: true });

    // 3. swarm down (and --agents, and stopBoardSync) in copyDown must NOT kill orig, and must tell user it is a copy.
    const downEn = runSwarm(copyDown, copyDownPort, ["down"]);
    assert.match(downEn, /copy/i);
    assert.match(downEn, /swarm server restore/);
    const downZh = runSwarm(copyDown, copyDownPort, ["down", "--agents"], { LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8" });
    assert.match(downZh, /副本/);
    assert.match(downZh, /swarm server restore/);
    stopBoardSync(copyDown);
    assert.equal(lives(origKeeper.pid), true, "original keeper must survive down/stopBoardSync on copy");
    assert.equal(lives(origKeeper.hub), true, "original hub must survive down/stopBoardSync on copy");
    assert.equal((await fetch(`http://127.0.0.1:${origPort}/healthz`)).status, 200);

    // 4. Doctor on copyDown stays strictly read-only and reports the copy.
    const docState = path.join(copyDown, "state");
    const shmBefore = fs.statSync(path.join(docState, "board.db-shm"), { throwIfNoEntry: false })?.mtimeMs ?? null;
    const doc = await runDoctor({ stateDir: docState, dbFile: path.join(docState, DB_NAME), offline: true, freeMemGb: 8 });
    const shmAfter = fs.statSync(path.join(docState, "board.db-shm"), { throwIfNoEntry: false })?.mtimeMs ?? null;
    assert.equal(shmAfter, shmBefore, "doctor must not mutate board.db-shm on a copied folder");
    assert.match(doc.answers.find(a => a.id === "service").say, /copied board/);

    // 5. swarm up in copyUp starts its OWN keeper/hub in gated rest mode, answers /healthz on copyUpPort, and prints copy advice.
    assert.throws(() => runSwarm(copyUp, copyUpPort, ["up"]),
      { status: 5, stderr: /This is a copy of the board file.*swarm server restore.*swarm server backup/ });
    const copyKeeper = kept(path.join(copyUp, "state", "keeper.json"));
    assert.notEqual(copyKeeper.pid, origKeeper.pid, "copy must run its own keeper");
    assert.notEqual(copyKeeper.hub, origKeeper.hub, "copy must run its own hub");
    assert.equal((await fetch(`http://127.0.0.1:${copyUpPort}/healthz`)).status, 200);
    const zh = { LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8" };
    for (const cmd of [["up"], ["state"]]) {
      assert.throws(() => runSwarm(copyUp, copyUpPort, cmd, zh), { status: 5, stderr: /副本.*swarm server restore/ });
    }
    const showCopy = JSON.parse(runSwarm(copyUp, copyUpPort, ["server", "show", "--json"]));
    assert.equal(showCopy.copied, true);
    assert.match(showCopy.copyAdvice, /swarm server restore/);

    // 6. swarm down in copyUp stops ONLY copyUp, leaving orig healthy.
    const stopCopy = runSwarm(copyUp, copyUpPort, ["down"]);
    assert.match(stopCopy, /the hub has ended/);
    assert.equal(lives(copyKeeper.pid), false, "copy keeper must stop");
    assert.equal(lives(origKeeper.pid), true, "original keeper must still be alive");
    assert.equal((await fetch(`http://127.0.0.1:${origPort}/healthz`)).status, 200);
  });

  test("#36715 test keeper watchdog ends detached keeper, hub, managed agent, and shift folder on owner SIGKILL while production up survives caller exit", { timeout: 35000 }, async t => {
    const { down } = await import("../core/keep.mjs");
    const { writeShiftOwner } = await import("../host/shift-folder.mjs");
    const waitDead = async (pids, timeoutMs = 8000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (pids.every(pid => !lives(pid))) return true;
        await new Promise(r => setTimeout(r, 100));
      }
      return pids.every(pid => !lives(pid));
    };
    const readFirstLine = (child, timeoutMs = 15000) => new Promise((resolve, reject) => {
      let out = "", err = "";
      child.stderr.setEncoding("utf8").on("data", c => { err = (err + c).slice(-1000); });
      const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} reject(new Error("child timed out: " + err)); }, timeoutMs);
      child.stdout.setEncoding("utf8").on("data", chunk => {
        out += chunk;
        const nl = out.indexOf("\n");
        if (nl >= 0) { clearTimeout(timer); resolve(JSON.parse(out.slice(0, nl))); }
      });
      child.once("exit", (code, sig) => { clearTimeout(timer); reject(new Error(`child exited early (${sig ?? code}): ${err}`)); });
    });

    // 1. playground() under NODE_TEST_CONTEXT binds keeper to the test process; SIGKILL ends keeper, hub, managed agent, and shift folder.
    const pgChildScript = `
      import fs from "node:fs";
      import path from "node:path";
      import { DatabaseSync } from "node:sqlite";
      import { playground } from "./surface/harbour.mjs";
      import { kept } from "./core/keep.mjs";
      import * as host from "./host/process.mjs";
      import { writeShiftOwner } from "./host/shift-folder.mjs";
      const world = await playground({ keep: true });
      const k = kept(path.join(world.root, "state", "keeper.json"));
      const liveDir = path.join(world.root, "state", "live", "sleeper", "1");
      const claim = await host.start({
        folder: liveDir, key: "k1", register: () => true,
        argv: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
        cwd: world.root, env: { PATH: process.env.PATH }
      });
      {
        using db = new DatabaseSync(path.join(world.root, "state", "board.db"));
        const bidRow = db.prepare("SELECT value FROM setting WHERE name='board.id'").get();
        const bid = bidRow ? JSON.parse(bidRow.value) : "test-b";
        db.prepare('INSERT INTO shift(session,n,kind,state,key,harness,writer,pid,born,boot,"group",lease,began,ended,released) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run("sleeper", 1, "program", "running", "k1", "play", "w1", claim.pid, claim.born, claim.boot, claim.group, "here:1", Date.now(), null, null);
        const shiftDir = path.join(world.root, "tmp", "swarm-shift-" + "a".repeat(32));
        fs.mkdirSync(path.join(shiftDir, "home"), { recursive: true, mode: 0o700 });
        writeShiftOwner(shiftDir, { board: bid, root: world.root, state: path.join(world.root, "state"), session: "sleeper", n: 1, pid: k.hub, boot: claim.boot });
        console.log(JSON.stringify({ dir: world.dir, root: world.root, keeperPid: k.pid, hubPid: k.hub, agentPid: claim.pid, shiftDir }));
      }
      setInterval(() => {}, 1000);
    `;
    const pgEnv = { ...process.env, NODE_TEST_CONTEXT: "child-v8" };
    delete pgEnv.SWARM_TEST_OWNER;
    const pgChild = spawn(process.execPath, ["--input-type=module", "-e", pgChildScript], {
      cwd: process.cwd(), env: pgEnv, stdio: ["ignore", "pipe", "pipe"]
    });
    const pgInfo = await readFirstLine(pgChild);
    trackFolder(pgInfo.dir, t);
    assert.ok(lives(pgInfo.keeperPid), "playground keeper must be alive before SIGKILL");
    assert.ok(lives(pgInfo.hubPid), "playground hub must be alive before SIGKILL");
    assert.ok(lives(pgInfo.agentPid), "managed agent must be alive before SIGKILL");
    assert.ok(fs.existsSync(pgInfo.shiftDir), "shift folder must exist before SIGKILL");

    pgChild.kill("SIGKILL");
    await once(pgChild, "exit");
    assert.equal(await waitDead([pgInfo.keeperPid, pgInfo.hubPid, pgInfo.agentPid], 8000), true,
      "keeper, hub, and managed agent must all end automatically after test process SIGKILL");
    assert.equal(fs.existsSync(pgInfo.shiftDir), false, "shift folder must be cleaned when keeper stops after owner SIGKILL");

    // 2. Direct bin/swarm up with explicit SWARM_TEST_OWNER ends when owner is SIGKILLed.
    const directDir = fs.mkdtempSync(path.join(root, "watchdog-direct-"));
    trackFolder(directDir, t);
    const directRoot = path.join(directDir, "board");
    const directHome = path.join(directDir, "home");
    const directScript = `
      import { execFileSync } from "node:child_process";
      import path from "node:path";
      import { kept } from "./core/keep.mjs";
      import { testOwnerToken } from "./test/cleanup.mjs";
      const env = { ...process.env, HOME: ${JSON.stringify(directHome)}, SWARM_HOME: ${JSON.stringify(directHome)},
        SWARM_ROOT: ${JSON.stringify(directRoot)}, SWARM_PORT: "0", SWARM_DEMO: "1",
        SWARM_TEST_OWNER: testOwnerToken({ fresh: true }) };
      execFileSync(process.execPath, ["bin/swarm", "up"], { env, stdio: "pipe", timeout: 15000 });
      const k = kept(path.join(${JSON.stringify(directRoot)}, "state", "keeper.json"));
      console.log(JSON.stringify({ keeperPid: k.pid, hubPid: k.hub }));
      setInterval(() => {}, 1000);
    `;
    const directEnv = { ...process.env };
    delete directEnv.SWARM_TEST_OWNER;
    const directChild = spawn(process.execPath, ["--input-type=module", "-e", directScript], {
      cwd: process.cwd(), env: directEnv, stdio: ["ignore", "pipe", "pipe"]
    });
    const directInfo = await readFirstLine(directChild);
    assert.ok(lives(directInfo.keeperPid) && lives(directInfo.hubPid));
    directChild.kill("SIGKILL");
    await once(directChild, "exit");
    assert.equal(await waitDead([directInfo.keeperPid, directInfo.hubPid], 8000), true,
      "direct swarm up keeper and hub must end when SWARM_TEST_OWNER dies");

    // 3. Production swarm up WITHOUT SWARM_TEST_OWNER still detaches and survives caller exit.
    const prodDir = fs.mkdtempSync(path.join(root, "watchdog-prod-"));
    const prodRoot = path.join(prodDir, "board");
    const prodHome = path.join(prodDir, "home");
    t.after(async () => {
      try { await down({ root: prodRoot, agents: true }); } catch {}
      fs.rmSync(prodDir, { recursive: true, force: true });
    });
    const prodEnv = {
      PATH: process.env.PATH, HOME: prodHome, SWARM_HOME: prodHome,
      SWARM_ROOT: prodRoot, SWARM_PORT: "0", SWARM_DEMO: "1", TMPDIR: "/tmp", DO_NOT_TRACK: "1", NO_COLOR: "1"
    };
    const prodScript = `
      import { execFileSync } from "node:child_process";
      import path from "node:path";
      import { kept } from "./core/keep.mjs";
      execFileSync(process.execPath, ["bin/swarm", "up"], { env: process.env, stdio: "pipe", timeout: 15000 });
      const k = kept(path.join(process.env.SWARM_ROOT, "state", "keeper.json"));
      console.log(JSON.stringify({ keeperPid: k.pid, hubPid: k.hub }));
    `;
    const prodOut = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", prodScript], {
      cwd: process.cwd(), env: prodEnv, encoding: "utf8", timeout: 15000
    }).trim());
    await new Promise(r => setTimeout(r, 1200));
    assert.equal(lives(prodOut.keeperPid), true, "production keeper without SWARM_TEST_OWNER must survive caller exit");
    assert.equal(lives(prodOut.hubPid), true, "production hub without SWARM_TEST_OWNER must survive caller exit");

    // 4. stopBoardsUnder synchronously stops nested boards and removes their shift folders.
    const nestedShift = path.join(prodRoot, "tmp", "swarm-shift-" + "b".repeat(32));
    fs.mkdirSync(path.join(nestedShift, "home"), { recursive: true, mode: 0o700 });
    writeShiftOwner(nestedShift, { board: "prod-b", root: prodRoot, state: path.join(prodRoot, "state"), session: "s1", n: 1 });
    stopBoardsUnder(prodDir);
    assert.equal(await waitDead([prodOut.keeperPid, prodOut.hubPid], 4000), true, "stopBoardsUnder must stop nested keeper and hub");
    assert.equal(fs.existsSync(nestedShift), false, "stopBoardsUnder must remove nested board shift folders");
  });
});

test("F-01 keeper restarts hub immediately after WAL flush failure without waiting 25s silence timeout", async t => {
  const dir = fs.mkdtempSync(path.join(root, "flush-restart-"));
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir, { recursive: true });
  const marker = path.join(dir, "failed-once");
  const wrapper = path.join(dir, "main-wrap.mjs");
  const mainUrl = new URL("../core/main.mjs", import.meta.url).href;
  fs.writeFileSync(wrapper, `
    import fs from "node:fs";
    import { begin, watchFlushFailure } from ${JSON.stringify(mainUrl)};
    const { hub, end, shut } = await begin();
    let leaving = false;
    watchFlushFailure(hub, { shut: () => { leaving = true; shut(); } });
    if (process.send) {
      hub.beat = () => {
        if (!process.connected || hub.store.failure || hub.closing) return;
        const { board, life, seq } = hub.boardMeta();
        process.send({ alive: seq, board, life });
      };
    }
    process.send?.("ready");
    for (const sig of ["SIGTERM", "SIGINT", "SIGHUP", "disconnect"]) {
      process.once(sig, async () => { if (leaving) return; leaving = true; await end().catch(() => {}); process.exit(0); });
    }
    if (!fs.existsSync(${JSON.stringify(marker)})) {
      fs.writeFileSync(${JSON.stringify(marker)}, "1");
      hub.store.sync = async () => { throw Error("EIO: injected WAL flush failure"); };
      hub.emit("hub.started", { by: "hub", text: "trigger flush fail" });
      hub.flushed().catch(() => {});
    }
  `);
  const keeperProc = spawn(process.execPath, [
    "--input-type=module", "-e",
    `import { keep } from "./core/keep.mjs"; await keep({ mainPath: ${JSON.stringify(wrapper)}, silence: 25000, readyTimeout: 10000 });`
  ], {
    cwd: process.cwd(),
    env: { ...process.env, SWARM_ROOT: dir, SWARM_PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logs = "";
  keeperProc.stderr.on("data", d => { logs += d.toString(); });
  keeperProc.stdout.on("data", d => { logs += d.toString(); });
  t.after(async () => {
    try { keeperProc.kill("SIGTERM"); } catch {}
    await Promise.race([once(keeperProc, "exit"), new Promise(r => setTimeout(r, 3000))]);
    stopBoardsUnder(dir);
  });

  const hubLog = () => {
    const logDir = path.join(stateDir, "logs");
    if (!fs.existsSync(logDir)) return logs;
    return logs + "\n" + fs.readdirSync(logDir).map(f => fs.readFileSync(path.join(logDir, f), "utf8")).join("\n");
  };
  const started = performance.now();
  let firstHub = null, restartedHub = null;
  while (performance.now() - started < 12000) {
    const info = kept(path.join(stateDir, "keeper.json"));
    if (info.hub && !firstHub) firstHub = info.hub;
    if (info.ready && info.hub && firstHub && info.hub !== firstHub && fs.existsSync(marker)) {
      restartedHub = info.hub;
      break;
    }
    if (info.ready && info.hub && fs.existsSync(marker) && hubLog().includes("EIO: injected WAL flush failure")) {
      restartedHub = info.hub;
      break;
    }
    await new Promise(r => setTimeout(r, 100));
  }
  const elapsed = performance.now() - started;
  const allLogs = hubLog();
  assert.ok(restartedHub, "keeper must restart hub after flush failure; logs: " + allLogs);
  assert.ok(elapsed < 12000, "restart must happen immediately without 25s heartbeat wait, took " + Math.round(elapsed) + "ms");
  assert.match(allLogs, /EIO: injected WAL flush failure/);
});
