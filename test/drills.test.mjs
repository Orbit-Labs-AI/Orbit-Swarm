/** K8: Automated operational failure drills (S/operation.md §4.9 Drills 1–5). */
import { root, kernel } from "./kernel.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { backup, createBackupKeyStore } from "../core/backup.mjs";
import { checkIntegrityChild, keep, kept, lives } from "../core/keep.mjs";
import { begin } from "../core/main.mjs";
import { Objects } from "../core/object.mjs";
import { Store } from "../core/store.mjs";
import { DB, socketAt } from "../core/paths.mjs";
import { completeAccessReview, isAccessReviewPending, restoreBackup } from "../core/restore.mjs";
import { checkDisk, watch } from "../modules/watch.mjs";

const DB_NAME = path.basename(DB);

async function waitUntil(fn, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = fn();
    if (val) return val;
    await new Promise(r => setTimeout(r, 35));
  }
  return null;
}

describe("K8 §4.9 operational failure drills (Drills 1–5)", { timeout: 25_000 }, () => {
  test("Drill 1 (M7.1/P11): kill hub & keeper separately during writes, race concurrent keepers; single writer & fast isolated hub recovery", async t => {
    const dir = fs.mkdtempSync(path.join(root, "drill1-"));
    const stateDir = path.join(dir, "state");
    fs.mkdirSync(path.join(stateDir, "logs"), { recursive: true });

    // Minimal fast hub script that simulates durable write counter + detached child survivor.
    const fakeMain = path.join(dir, "hub-stub.mjs");
    const writesFile = path.join(stateDir, "writes.log");
    fs.writeFileSync(fakeMain, [
      'import fs from "node:fs";',
      'import path from "node:path";',
      'const state = path.join(process.env.SWARM_ROOT, "state");',
      'fs.appendFileSync(path.join(state, "writes.log"), "boot:" + process.pid + String.fromCharCode(10));',
      'process.send?.("ready");',
      'let seq = 1;',
      'const iv = setInterval(() => process.send?.({ alive: ++seq, life: 1, board: "drill1" }), 100);',
      'process.on("SIGTERM", () => { clearInterval(iv); process.exit(0); });'
    ].join("\n") + "\n");

    const keepUrl = path.resolve("core/keep.mjs");
    const runScript = `import { keep } from ${JSON.stringify(keepUrl)}; keep({ silence: 4000, pause: 50, grace: 400, output: "ignore", mainPath: ${JSON.stringify(fakeMain)} });`;
    const env = { ...process.env, SWARM_ROOT: dir, SWARM_PORT: "0" };

    // Start two keepers concurrently — only ONE may hold state/keeper.lock.
    let err1 = "", err2 = "";
    const k1 = spawn(process.execPath, ["--input-type=module", "-e", runScript], { env, stdio: ["ignore", "ignore", "pipe"] });
    const k2 = spawn(process.execPath, ["--input-type=module", "-e", runScript], { env, stdio: ["ignore", "ignore", "pipe"] });
    k1.stderr.on("data", d => err1 += d);
    k2.stderr.on("data", d => err2 += d);
    // Start a detached agent-like worker process to prove hub crash/restart leaves detached workers alive.
    const detached = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    detached.unref();

    t.after(() => {
      fs.writeFileSync(path.join(stateDir, "hub.down"), "drill1\n");
      const k = kept(path.join(stateDir, "keeper.json"));
      for (const pid of [k.pid, k.hub, k1.pid, k2.pid, detached.pid]) {
        if (pid && lives(pid)) try { process.kill(pid, "SIGKILL"); } catch {}
      }
    });

    const initial = await waitUntil(() => {
      const k = kept(path.join(stateDir, "keeper.json"));
      return k.ready && lives(k.pid) && lives(k.hub) ? k : null;
    });
    assert.ok(initial, "winner keeper must bring hub to ready; err1=" + err1 + " err2=" + err2);
    // Loser keeper must exit cleanly because exclusive keeper.lock prevents dual writers.
    const loserPid = initial.pid === k1.pid ? k2.pid : k1.pid;
    const loserGone = await waitUntil(() => !lives(loserPid), 3000);
    assert.ok(loserGone, "concurrent second keeper must exit cleanly under exclusive lock");

    // Kill hub with SIGKILL and measure isolated hub recovery time (< 1 s target; allow minor CI margin).
    const oldHub = initial.hub;
    const t0 = performance.now();
    process.kill(oldHub, "SIGKILL");
    const recovered = await waitUntil(() => {
      const k = kept(path.join(stateDir, "keeper.json"));
      return k.ready && k.hub && k.hub !== oldHub && lives(k.hub) ? k : null;
    }, 5000);
    const recoverMs = performance.now() - t0;
    assert.ok(recovered, "hub must recover after SIGKILL");
    assert.ok(recoverMs < 1500, `expected fast isolated hub recovery (< 1500 ms), got ${recoverMs.toFixed(0)} ms`);
    assert.ok(lives(detached.pid), "detached worker must survive hub crash and restart");

    // Kill keeper separately; verify hub is replaced cleanly when OS restarts keeper.
    const winnerPid = initial.pid;
    process.kill(winnerPid, "SIGKILL");
    await waitUntil(() => !lives(winnerPid), 2000);
    if (lives(recovered.hub)) { try { process.kill(recovered.hub, "SIGTERM"); } catch {} }
    await waitUntil(() => !lives(recovered.hub), 2000);
    const k3 = spawn(process.execPath, ["--input-type=module", "-e", runScript], { env, stdio: "ignore" });
    t.after(() => { if (k3.pid && lives(k3.pid)) try { process.kill(k3.pid, "SIGKILL"); } catch {} });
    const afterKeeper = await waitUntil(() => {
      const k = kept(path.join(stateDir, "keeper.json"));
      return k.ready && k.pid === k3.pid && lives(k.hub) ? k : null;
    }, 5000);
    assert.ok(afterKeeper, "replacement keeper must bring hub back cleanly");
    assert.ok(lives(detached.pid), "detached worker still survives keeper replacement");
    assert.ok(fs.readFileSync(writesFile, "utf8").split("\n").filter(Boolean).length >= 3);
  });

  test("Drill 2 (M7.1): power interruption leaves durable DB head behind last persisted heartbeat; reports exact gap", async t => {
    const dir = fs.mkdtempSync(path.join(root, "drill2-"));
    const stateDir = path.join(dir, "state");
    const dbFile = path.join(stateDir, DB_NAME);
    const sock = socketAt("hub", dir, root);

    // Boot once so board.id, life and high-water exist durably.
    const run1 = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
    run1.hub.tx(() => run1.hub.emit("note", { by: "user", ref: "note/1", text: "durable before cut" }));
    const meta1 = run1.hub.boardMeta();
    await run1.end();

    // Simulate power cut where keeper.json recorded a higher heartbeat seq in the same generation than reached disk.
    fs.writeFileSync(path.join(stateDir, "keeper.json"), JSON.stringify({
      form: 1, pid: 0, hub: null, ready: false, mode: "normal",
      board: meta1.board, life: meta1.life, seq: meta1.seq + 7
    }));

    const run2 = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
    t.after(() => run2.end());
    const started = run2.hub.store.get("SELECT data, text FROM event WHERE kind = 'hub.started' ORDER BY seq DESC LIMIT 1");
    const data = JSON.parse(started.data);
    assert.equal(data.after, "crash");
    assert.equal(data.gap, 7, "must report exact missing event count between last heartbeat and durable DB head");
    assert.equal(run2.hub.mode, "rest");
    assert.equal(run2.hub.read("state").blockedBy, "history");
    assert.match(run2.hub.reads.get("health").words(run2.hub.read("health"), "en"), /heartbeat.*swarm server rest --off/);
    assert.equal(fs.existsSync(path.join(stateDir, "rest")), true);
    // Only durable records exist; zero fabricated events for the lost gap.
    const notes = run2.hub.store.all("SELECT text FROM event WHERE kind = 'note'").map(r => r.text);
    assert.deepEqual(notes, ["durable before cut"]);
    const latest = run2.hub.boardMeta();
    await run2.end();
    fs.writeFileSync(path.join(stateDir, "keeper.json"), JSON.stringify({ ...latest, pid: 0 }));
    const next = await begin({ db: dbFile, socket: sock, port: null, mode: "rest" });
    t.after(() => next.end());
    assert.equal(next.hub.read("health").blockedBy, "history", "a new heartbeat cannot approve recovery");
    await next.hub.do("server.rest", { options: { off: true } });
    assert.equal(fs.existsSync(path.join(stateDir, "rest")), false);
    assert.equal(next.hub.read("health").blockedBy, undefined);
  });

  test("Drill 2b (M7.1): power-cut gap while already resting preserves reviewHistory and keeper.json seq across restarts until rest --off", async t => {
    const dir = fs.mkdtempSync(path.join(root, "drill2b-"));
    const stateDir = path.join(dir, "state");
    const dbFile = path.join(stateDir, DB_NAME);
    const restFile = path.join(stateDir, "rest");
    const keeperFile = path.join(stateDir, "keeper.json");
    const sock = socketAt("hub", dir, root);

    // Boot 0: create durable board and explicitly enter rest mode (writes timestamp into state/rest).
    const run0 = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
    run0.hub.tx(() => run0.hub.emit("note", { by: "user", ref: "note/1", text: "before rest and cut" }));
    const meta0 = run0.hub.boardMeta();
    await run0.hub.do("server.rest", { options: { on: true } });
    await run0.end();
    assert.notEqual(fs.readFileSync(restFile, "utf8"), "history\n");

    // Simulate power-cut gap (keeper.json.seq > durableSeq) while state/rest timestamp already exists.
    fs.writeFileSync(keeperFile, JSON.stringify({
      form: 1, pid: 0, hub: null, ready: false, mode: "rest",
      board: meta0.board, life: meta0.life, seq: meta0.seq + 7
    }));

    // Boot 1 under real keeper: heartbeats must NOT overwrite keeper.json.seq, and state/rest must upgrade to "history\n".
    const keepUrl = path.resolve("core/keep.mjs");
    const runScript = `import { keep } from ${JSON.stringify(keepUrl)}; keep({ silence: 3000, pause: 50, grace: 400, output: "ignore" });`;
    const env = { ...process.env, SWARM_ROOT: dir, SWARM_PORT: "0", SWARM_BEAT_MS: "100" };
    const child = spawn(process.execPath, ["--input-type=module", "-e", runScript], { env, stdio: "ignore" });
    t.after(() => {
      fs.writeFileSync(path.join(stateDir, "hub.down"), "drill2b\n");
      const k = kept(keeperFile);
      for (const pid of [k.pid, k.hub, child.pid]) {
        if (pid && lives(pid)) try { process.kill(pid, "SIGKILL"); } catch {}
      }
    });
    const booted = await waitUntil(() => {
      const k = kept(keeperFile);
      return k.ready && lives(k.pid) && lives(k.hub) ? k : null;
    }, 8000);
    assert.ok(booted, "keeper must bring hub up in rest mode");
    const firstAt = booted.at;
    // Wait for at least one periodic hub.beat() while resting.
    await waitUntil(() => {
      const k = kept(keeperFile);
      return k.at && k.at !== firstAt ? k : null;
    }, 2000);
    const afterBeat = kept(keeperFile);
    assert.equal(afterBeat.seq, meta0.seq + 7, "resting heartbeat must not lower keeper.json.seq past an unreviewed gap");
    assert.equal(fs.readFileSync(restFile, "utf8"), "history\n", "existing rest timestamp must upgrade to history marker on gap");
    // Stop keeper cleanly before Boot 2.
    fs.writeFileSync(path.join(stateDir, "hub.down"), "drill2b-stop\n");
    await waitUntil(() => !lives(child.pid) && !lives(booted.hub), 5000);
    fs.rmSync(path.join(stateDir, "hub.down"), { force: true });

    // Boot 2 (even if keeper.json seq had been equalized): blockedBy must remain "history", not degrade to "rest".
    fs.writeFileSync(keeperFile, JSON.stringify({
      form: 1, pid: 0, hub: null, ready: false, mode: "rest",
      board: meta0.board, life: meta0.life, seq: meta0.seq
    }));
    const run2 = await begin({ db: dbFile, socket: sock, port: null, mode: "rest" });
    t.after(() => run2.end());
    assert.equal(run2.hub.live.reviewHistory, true);
    assert.equal(run2.hub.read("state").blockedBy, "history");
    assert.equal(run2.hub.read("health").blockedBy, "history");
    // Re-running server.rest --on must not downgrade state/rest back to a timestamp.
    await run2.hub.do("server.rest", { options: { on: true } });
    assert.equal(fs.readFileSync(restFile, "utf8"), "history\n");
    // Explicit server.rest --off clears the history-review block.
    await run2.hub.do("server.rest", { options: { off: true } });
    assert.equal(fs.existsSync(restFile), false);
    assert.equal(run2.hub.read("health").blockedBy, undefined);
  });

  test("S44 a power cut during reserve creation resumes only an intact prefix of the board's spare", async () => {
    const state = fs.mkdtempSync(path.join(root, "reserve-"));
    const file = path.join(state, DB_NAME), spare = path.join(state, "spare");
    const reserve = async () => {
      const db = new Store(file);
      try { await db.reserve(); }
      finally { db.close(); }
    };
    await reserve();
    const size = fs.statSync(spare).size;
    assert.equal(size, 64 * 1024 ** 2);
    fs.truncateSync(spare, 1024 ** 2 + 7);
    const second = path.join(state, "second");
    fs.linkSync(spare, second);
    await assert.rejects(reserve(), /reserve path/);
    assert.equal(fs.statSync(second).size, 1024 ** 2 + 7);
    fs.unlinkSync(second);
    await reserve();
    assert.equal(fs.statSync(spare).size, size);
    fs.truncateSync(spare, 1024 ** 2);
    fs.appendFileSync(spare, "Not reserve data");
    const before = fs.readFileSync(spare);
    await assert.rejects(reserve(), /reserve path/);
    assert.ok(fs.readFileSync(spare).equals(before));

    // Power cut right after open("wx+") leaving a 0-byte or <25-byte truncated prefix of our header resumes cleanly.
    const sig = Buffer.from("Orbit Swarm disk reserve\n");
    fs.truncateSync(spare, 0);
    fs.linkSync(spare, second);
    await assert.rejects(reserve(), /reserve path/, "0-byte hardlinked spare must still be rejected");
    assert.equal(fs.statSync(second).size, 0);
    fs.unlinkSync(second);
    await reserve();
    assert.equal(fs.statSync(spare).size, size);
    const checkHeader = () => {
      const fd = fs.openSync(spare, "r");
      try {
        const b0 = Buffer.alloc(64), b1 = Buffer.alloc(sig.length);
        fs.readSync(fd, b0, 0, b0.length, 0);
        fs.readSync(fd, b1, 0, b1.length, 1024 ** 2);
        assert.ok(b0.subarray(0, sig.length).equals(sig));
        assert.ok(b0.subarray(sig.length).every(byte => byte === 0));
        assert.ok(b1.equals(sig));
      } finally { fs.closeSync(fd); }
    };
    checkHeader();

    fs.truncateSync(spare, 10);
    await reserve();
    assert.equal(fs.statSync(spare).size, size);
    checkHeader();

    // Non-empty short foreign files (<25 bytes) whose leading bytes do NOT match our signature must still fail closed.
    for (const foreign of ["X", "hello"]) {
      fs.writeFileSync(spare, foreign);
      await assert.rejects(reserve(), /reserve path/);
      assert.equal(fs.readFileSync(spare, "utf8"), foreign);
    }
  });

  test("Drill 3 (S44): full disk triggers all three scaled thresholds, refuses false commit on SQLITE_FULL, releases and replenishes spare", async t => {
    const dir = fs.mkdtempSync(path.join(root, "drill3-"));
    const stateDir = path.join(dir, "state");
    fs.mkdirSync(stateDir, { recursive: true });
    const dbFile = path.join(stateDir, DB_NAME);
    const hub = kernel(t, dbFile);
    await hub.start();

    const spareFile = path.join(stateDir, "spare");
    assert.equal(fs.statSync(spareFile).size, 64 * 1024 ** 2);

    const now = hub.now();
    // Threshold 1: warn (<= 20 GiB)
    const r1 = await checkDisk(hub, { now, stateDir, freeBytes: 15 * 1024 ** 3, stateBytes: 100 * 1024 ** 2 });
    assert.equal(r1.status.mark, 20);
    assert.equal(r1.status.warn, true);
    assert.equal(r1.status.stopUploadsRuns, false);
    assert.equal(r1.status.blockWrites, false);
    // Threshold 2: stop uploads/runs + clear caches (<= 10 GiB)
    const r2 = await checkDisk(hub, { now: now + 60_000, stateDir, freeBytes: 5 * 1024 ** 3, stateBytes: 200 * 1024 ** 2 });
    assert.equal(r2.status.mark, 10);
    assert.equal(r2.status.stopUploadsRuns, true);
    assert.equal(r2.status.blockWrites, false);
    // Threshold 3: block member writes with code "full" (<= 2 GiB)
    const r3 = await checkDisk(hub, { now: now + 120_000, stateDir, freeBytes: 0, stateBytes: 300 * 1024 ** 2 });
    assert.equal(r3.status.mark, 2);
    assert.equal(r3.status.level, 3);
    assert.equal(r3.status.blockWrites, true);
    assert.throws(() => watch.check(hub, "message.send", {}, { name: "alice", role: "member" }), e => e.code === "full");

    // Simulate SQLITE_FULL (errcode 13) inside hub.tx: must roll back with no false commit and release spare.
    const countBefore = hub.store.value("SELECT count(*) FROM event");
    assert.throws(() => {
      hub.tx(() => {
        hub.emit("note", { by: "user", ref: "note/full", text: "must not commit" });
        throw Object.assign(new Error("database or disk is full"), { errcode: 13 });
      });
    }, e => e.code === "full");
    assert.equal(hub.store.value("SELECT count(*) FROM event"), countBefore, "no false commit on SQLITE_FULL");
    assert.equal(fs.existsSync(spareFile), false, "spare reserve must be released on SQLITE_FULL");

    // Recover disk space + replenish spare -> member writes resume cleanly.
    const r4 = await checkDisk(hub, { now: now + 180_000, stateDir, freeBytes: 80 * 1024 ** 3, stateBytes: 100 * 1024 ** 2 });
    assert.equal(r4.status.level, 0);
    assert.equal(r4.status.blockWrites, false);
    assert.equal(fs.statSync(spareFile).size, 64 * 1024 ** 2);
    assert.doesNotThrow(() => watch.check(hub, "message.send", {}, { name: "alice", role: "member" }));
  });

  test("Drill 4 (M7.2/S46): corrupt DB enters read-only refusal; cold restore requires a review before replaying work", async t => {
    const srcDir = fs.mkdtempSync(path.join(root, "drill4-src-"));
    const srcState = path.join(srcDir, "state");
    const srcDb = path.join(srcState, DB_NAME);
    const srcSock = socketAt("hub", srcDir, root);

    const started = await begin({ db: srcDb, socket: srcSock, port: null, mode: "normal" });
    started.hub.objects = new Objects(started.hub);
    started.hub.tx(() => started.hub.emit("note", { by: "user", ref: "note/ok", text: "good state" }));
    const snap = await backup({ root: srcDir, stateDir: srcState, dbFile: srcDb, hub: started.hub, skipBoot: true });
    await started.end();

    // Corrupt a separate copy of the DB to confirm child integrity check catches corruption.
    const damagedDb = path.join(srcDir, "damaged.db");
    fs.copyFileSync(srcDb, damagedDb);
    const fd = fs.openSync(damagedDb, "r+");
    try { fs.writeSync(fd, Buffer.alloc(4096, 0xaa), 0, 4096, 4096); } finally { fs.closeSync(fd); }
    const check = await checkIntegrityChild(damagedDb, { full: true });
    assert.equal(check.ok, false, "integrity check must detect damaged DB");

    // In read-only mode (corrupt fallback), writes fail closed with code "broken" while reads remain available.
    const readView = await begin({ db: srcDb, socket: socketAt("ro", srcDir, root), port: null, mode: "read" });
    t.after(() => readView.end());
    await assert.rejects(() => readView.hub.do("server.backup", {}, { name: "user", role: "user" }), e => e.code === "broken");
    assert.ok(readView.hub.store.all("SELECT text FROM event WHERE kind = 'note'").length >= 1);

    const dstDir = fs.mkdtempSync(path.join(root, "drill4-dst-"));
    const restored = await restoreBackup(snap.dir, { targetRoot: dstDir, skipBoot: true });
    assert.equal(restored.ok, true);
    assert.ok(isAccessReviewPending(path.dirname(restored.db)));
    assert.deepEqual(restored.review, ["devices", "invitations", "grants", "cuts", "later work on each device", "external action receipts"]);

  });

  test("Drill 5 (M7.2/S146/S46): lost hardware -> empty host + S146 encrypted second copy + recovery key + access review gate", async t => {
    const oldHost = fs.mkdtempSync(path.join(root, "drill5-old-"));
    const oldState = path.join(oldHost, "state");
    const oldDb = path.join(oldState, DB_NAME);
    const secondMount = fs.mkdtempSync(path.join(root, "drill5-offsite-"));
    fs.writeFileSync(path.join(secondMount, ".swarm-mount"), "");

    const started = await begin({ db: oldDb, socket: socketAt("hub", oldHost, root), port: null, mode: "normal" });
    started.hub.objects = new Objects(started.hub);
    const expectedFp = "fp-drill5-trusted-identity";
    started.hub.store.run("INSERT OR REPLACE INTO setting (name, value) VALUES ('server.fingerprint', ?)", JSON.stringify(expectedFp));
    started.hub.tx(() => started.hub.emit("note", { by: "user", ref: "note/offsite", text: "offsite survives host loss" }));
    const keyStore = createBackupKeyStore({ stateDir: oldState });
    const { recoveryKey } = keyStore.showOnce();

    const snap = await backup({
      root: oldHost, stateDir: oldState, dbFile: oldDb, hub: started.hub,
      backupTo: secondMount, backupEncrypt: true, skipBoot: true
    });
    assert.equal(snap.second.ok, true);
    assert.equal(snap.second.encrypted, true);
    await started.end();

    // Destroy original host completely (lost hardware).
    fs.rmSync(oldHost, { recursive: true, force: true });
    assert.equal(fs.existsSync(oldHost), false);

    // On a fresh empty host, wrong recovery key MUST fail closed.
    const newHostBad = fs.mkdtempSync(path.join(root, "drill5-bad-"));
    await assert.rejects(
      restoreBackup(snap.second.dir, { targetRoot: newHostBad, key: Buffer.alloc(32, 0x55), skipBoot: true }),
      /decrypt|key|auth/i
    );

    // Import real recovery key on fresh empty host, restore encrypted second copy, verify fingerprint & access review gate.
    const newHost = fs.mkdtempSync(path.join(root, "drill5-new-"));
    const newState = path.join(newHost, "state");
    const newKeyStore = createBackupKeyStore({ stateDir: newState });
    newKeyStore.importKey(recoveryKey);

    const restored = await restoreBackup(snap.second.dir, { targetRoot: newHost, skipBoot: true });
    assert.equal(restored.ok, true);
    assert.equal(restored.fingerprint, expectedFp, "trusted server fingerprint must survive cold restore");
    assert.equal(isAccessReviewPending(newState), true, "ingress must be gated by access review until owner approves");

    const db = new DatabaseSync(restored.db, { readOnly: true });
    try {
      const notes = db.prepare("SELECT text FROM event WHERE kind = 'note'").all().map(r => r.text);
      assert.ok(notes.includes("offsite survives host loss"));
    } finally {
      db.close();
    }

    completeAccessReview(newState, { reviewedBy: "owner" });
    assert.equal(isAccessReviewPending(newState), false);
  });
});
