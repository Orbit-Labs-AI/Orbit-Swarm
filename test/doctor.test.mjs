import "./home.mjs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { runDoctor, formatDoctorText, prepareDoctorAgent, doctorHarnesses } from "../bin/doctor.mjs";
import { writeCrashFile } from "../core/crash.mjs";
import { processLock } from "../core/release.mjs";
import { dispatchProgram } from "../surface/program.mjs";

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeHealthyState(root) {
  const stateDir = path.join(root, "state");
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  const dbFile = path.join(stateDir, "board.db");
  const db = new DatabaseSync(dbFile);
  db.exec("CREATE TABLE event (seq INTEGER PRIMARY KEY); INSERT INTO event VALUES (10);");
  db.close();
  fs.writeFileSync(path.join(stateDir, "keeper.json"), JSON.stringify({ pid: process.pid, at: Date.now() }));
  const backupDir = path.join(stateDir, "backups");
  fs.mkdirSync(backupDir, { recursive: true });
  fs.writeFileSync(path.join(backupDir, "2026-12-31.db"), "ok");
  return { stateDir, dbFile, backupDir };
}

test("S109 doctor reports healthy installation with exit 0 and does not mutate files, locks or state", async t => {
  const root = tmpDir(t);
  const { stateDir, dbFile, backupDir } = makeHealthyState(root);
  const beforeFiles = fs.readdirSync(stateDir).sort();
  const res = await runDoctor({
    stateDir, dbFile, backupDir, offline: true, freeMemGb: 8,
    probeHub: async () => ({ ok: true, version: "0.1.0" }),
    inspectHarnesses: async () => ({ harnesses: [{ id: "claude", version: "2.1.4", found: true, signedIn: true }], keychainOk: true })
  });
  assert.equal(res.ok, true);
  assert.equal(res.exitCode, 0);
  assert.equal(res.cause, null);
  assert.equal(res.answers.length, 18);
  assert.deepEqual(fs.readdirSync(stateDir).sort(), beforeFiles, "v1 doctor must be strictly read-only");
  assert.match(formatDoctorText(res), /machine/);
});

test("S109 doctor reports a fresh install without backups ready and catches a corrupt latest backup", async t => {
  const state = makeHealthyState(tmpDir(t));
  fs.rmSync(state.backupDir, { recursive: true, force: true });
  const options = { ...state, offline: true, freeMemGb: 8,
    probeHub: async () => ({ ok: true, version: "0.1.0" }),
    inspectHarnesses: async () => ({ harnesses: [], keychainOk: true }) };
  const fresh = await runDoctor(options), freshBackup = fresh.answers.find(a => a.id === "backup");
  assert.equal(freshBackup.state, "ok");
  assert.match(freshBackup.say, /no backups yet/);
  assert.equal(fresh.ok, true);
  assert.equal(fresh.exitCode, 0);
  fs.mkdirSync(state.backupDir, { recursive: true });
  const empty = await runDoctor(options);
  assert.equal(empty.answers.find(a => a.id === "backup").state, "ok");
  const broken = path.join(state.backupDir, "2027-01-01");
  fs.mkdirSync(broken);
  fs.writeFileSync(path.join(broken, "manifest.json"), "{broken");
  const corrupt = await runDoctor(options), corruptBackup = corrupt.answers.find(a => a.id === "backup");
  assert.equal(corruptBackup.state, "broken");
  assert.match(corruptBackup.say, /corrupt/);
  assert.equal(corrupt.exitCode, 2);
  assert.equal(corrupt.cause, "backup");
});

test("M7.1 the canonical doctor reports both lock owners and a durable corruption marker without editing state", async t => {
  const { stateDir } = makeHealthyState(tmpDir(t));
  const release = processLock(path.join(stateDir, "keeper.lock"));
  t.after(release);
  processLock(path.join(stateDir, "hub.lock"))();
  fs.writeFileSync(path.join(stateDir, "corrupt.json"), JSON.stringify({ check: "damaged" }));
  const before = fs.readdirSync(stateDir);
  const report = await runDoctor({ stateDir, offline: true });
  const text = formatDoctorText(report);
  assert.match(text, /keeper.lock held/);
  assert.match(text, /hub.lock free/);
  assert.match(text, /corrupt.json/);
  assert.equal(report.answers.find(a => a.id === "board").state, "broken");
  assert.equal(processLock(path.join(stateDir, "keeper.lock")), null);
  assert.deepEqual(fs.readdirSync(stateDir), before);
});

test("S109/S144 doctor detects twelve broken installation scenarios within 10 s without changing state", async t => {
  const root = tmpDir(t);

  // 1. Modified file in release manifest (S144 install.manifest)
  const appDir = path.join(root, "app");
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, "core.mjs"), "tampered");
  const manifestFile = path.join(appDir, "manifest.json");
  fs.writeFileSync(manifestFile, JSON.stringify({ version: "0.1.0", files: { "core.mjs": "0".repeat(64) } }));
  const c1 = await runDoctor({ installOnly: true, installDir: appDir, manifestFile, stateDir: root });
  assert.equal(c1.answers.find(a => a.id === "program").state, "broken");
  assert.equal(c1.exitCode, 2);

  // 2. Version skew (install.skew) + leftover staging (install.staging)
  const validHash = crypto.createHash("sha256").update("tampered").digest("hex");
  fs.writeFileSync(manifestFile, JSON.stringify({ version: "0.0.9", files: { "core.mjs": validHash } }));
  const stagingDir = path.join(root, "staging");
  fs.mkdirSync(stagingDir); fs.writeFileSync(path.join(stagingDir, "partial.tar"), "x");
  const c2 = await runDoctor({ installOnly: true, installDir: appDir, manifestFile, stagingDir, version: "0.1.0", stateDir: root });
  assert.match(c2.answers.find(a => a.id === "program").say, /install\.skew.*install\.staging/);

  // 3. Overly broad folder permissions (install.perms) + socket path too long (install.socket)
  const wideDir = path.join(root, "wide");
  fs.mkdirSync(wideDir); fs.chmodSync(wideDir, 0o755);
  const c3 = await runDoctor({ installOnly: true, stateDir: wideDir, socketPath: "/" + "a".repeat(120) + ".sock" });
  const f3 = c3.answers.find(a => a.id === "folder");
  assert.equal(f3.state, "broken");
  assert.match(f3.say, /install\.perms/);
  assert.match(f3.say, /install\.socket/);

  // 4. Dead keeper + broken service unit (install.service)
  const deadState = path.join(root, "dead");
  fs.mkdirSync(deadState, { mode: 0o700 });
  fs.writeFileSync(path.join(deadState, "keeper.json"), JSON.stringify({ pid: 999999, at: Date.now() }));
  const c4 = await runDoctor({ installOnly: true, stateDir: deadState, serviceInspect: () => ({ ok: false, broken: true, reason: "unit missing" }) });
  assert.equal(c4.answers.find(a => a.id === "service").state, "broken");

  // 5. Port taken by another process (install.port)
  const c5 = await runDoctor({ installOnly: true, stateDir: deadState, port: 4444, hubAlive: false, portProbe: async () => ({ inUse: true }) });
  assert.equal(c5.answers.find(a => a.id === "port").state, "broken");

  // 6. Keychain failure & unsigned harness (install.harnesses, install.keychain)
  const c6 = await runDoctor({ installOnly: true, stateDir: deadState, inspectHarnesses: async () => ({ harnesses: [{ id: "codex", found: true, signedIn: false }], keychainOk: false }) });
  assert.equal(c6.answers.find(a => a.id === "harnesses").state, "broken");

  // 7. Hub in rest mode
  const restState = makeHealthyState(path.join(root, "r7"));
  fs.writeFileSync(path.join(restState.stateDir, "rest"), "");
  const c7 = await runDoctor({ ...restState, offline: true });
  assert.equal(c7.answers.find(a => a.id === "hub").state, "look");
  assert.equal(c7.exitCode, 1);

  // 8. Corrupt database file
  const corruptState = makeHealthyState(path.join(root, "r8"));
  fs.writeFileSync(corruptState.dbFile, "not a sqlite file at all");
  const c8 = await runDoctor({ ...corruptState, offline: true });
  assert.equal(c8.answers.find(a => a.id === "board").state, "broken");

  // 9. Board seq behind keeper heartbeat (disk.lies)
  const lagState = makeHealthyState(path.join(root, "r9"));
  const c9 = await runDoctor({ ...lagState, keeperLastSeq: 99, offline: true });
  assert.equal(c9.answers.find(a => a.id === "board").state, "broken");

  // 10. Corrupted content object hash
  const objState = makeHealthyState(path.join(root, "r10"));
  const objDir = path.join(objState.stateDir, "objects");
  fs.mkdirSync(objDir);
  fs.writeFileSync(path.join(objDir, "a".repeat(64)), "corrupted bytes");
  const c10 = await runDoctor({ ...objState, offline: true });
  assert.equal(c10.answers.find(a => a.id === "contents").state, "broken");

  // 11. Stale backup > 26 h + git index.lock left intact (never unlinked!)
  const repoDir = path.join(root, "repo11");
  fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
  const lockFile = path.join(repoDir, ".git", "index.lock");
  fs.writeFileSync(lockFile, "locked");
  const c11 = await runDoctor({ ...lagState, now: Date.now() + 30 * 3_600_000, repos: [repoDir], offline: true });
  assert.equal(c11.answers.find(a => a.id === "backup").state, "look");
  assert.equal(c11.answers.find(a => a.id === "repositories").state, "look");
  assert.equal(fs.existsSync(lockFile), true, "doctor must never unlink git index.lock");

  // 12. Crash files of last day + timed-out check marked unasked within overall deadline
  const crashState = makeHealthyState(path.join(root, "r12"));
  writeCrashFile({ stateDir: crashState.stateDir, end: { code: 1, signal: null, silent: false }, diagnostic: null });
  const c12 = await runDoctor({
    ...crashState,
    deadlineMs: 300,
    offline: true,
    probeHub: () => new Promise(() => {})
  });
  assert.equal(c12.answers.find(a => a.id === "crashes").state, "look");
  assert.equal(c12.answers.find(a => a.id === "hub").state, "unasked");
});

test("S109 a failed probe is unasked, masked and cannot suppress later checks", async t => {
  const root = tmpDir(t);
  const result = await runDoctor({ ...makeHealthyState(root), extraChecks: [
    { id: "probe", after: "work", ask() { throw Error("token=sk-ant-secret1234567890"); } },
    { id: "after", after: "probe", ask: () => ({ state: "ok", say: "finished" }) }
  ] });
  const work = result.answers.find(a => a.id === "probe");
  assert.equal(work.state, "unasked");
  assert.doesNotMatch(work.say, /secret1234567890/);
  assert.equal(result.answers.at(-1).say, "finished");
});

test("S109 doctor refuses an agent request without a containment provider", async t => {
  await assert.rejects(dispatchProgram(["doctor", "--agent", "claude"], { root: tmpDir(t), containmentAvailable: false }), /containment/);
  const root = tmpDir(t);
  const result = await dispatchProgram(["doctor", "--agent", "claude"], { root, containmentAvailable: true, scratchRoot: root });
  assert.equal(result.json.agent.credentialsMounted, false);
  assert.match(result.text, /case\.md/);
  assert.match(fs.readFileSync(result.json.agent.casePath, "utf8"), /No live database/);
});

test("S109 doctor --agent requires containment and produces only masked case.md in disposable scratch dir", t => {
  const root = tmpDir(t);
  const doctorResult = { at: Date.now(), ok: false, exitCode: 2, cause: "hub", answers: [{ id: "hub", state: "broken", say: "failed with sk-ant-secret1234567890" }], next: [] };
  assert.throws(() => prepareDoctorAgent({ harness: "claude", containmentAvailable: false, doctorResult }), /containment/);
  assert.throws(() => prepareDoctorAgent({ harness: "unknown", containmentAvailable: true, doctorResult }), /unregistered/);
  const prep = prepareDoctorAgent({ harness: "claude", containmentAvailable: true, scratchRoot: root, doctorResult });
  assert.equal(prep.liveDbMounted, false);
  assert.equal(prep.credentialsMounted, false);
  const text = fs.readFileSync(prep.casePath, "utf8");
  assert.ok(!text.includes("secret1234567890"));
  assert.ok(text.includes("<secret token>"));
});

test("S109 doctor --fix repairs safe items idempotently and never overrides hub.down, rest or user locks", async t => {
  const root = tmpDir(t);
  const { stateDir, dbFile, backupDir } = makeHealthyState(root);

  // 1. hub.down prevents --fix from starting the hub
  fs.writeFileSync(path.join(stateDir, "hub.down"), "stopped by hand\n");
  let started = 0;
  const stoppedRes = await runDoctor({
    stateDir, dbFile, backupDir, offline: true, freeMemGb: 8, fix: true,
    startHub: async () => { started++; return { ok: true }; }
  });
  assert.equal(started, 0, "doctor --fix must never override state/hub.down");
  assert.equal(stoppedRes.answers.find(a => a.id === "hub").fixed, false);
  fs.rmSync(path.join(stateDir, "hub.down"));

  // 2. Safe stale backup repair works once and is idempotent on second run
  let backupCount = 0;
  let backupNow = Date.now() + 30 * 3_600_000;
  const makeBackup = async () => {
    backupCount++;
    fs.writeFileSync(path.join(backupDir, "2027-01-01.db"), "fresh");
    fs.utimesSync(path.join(backupDir, "2027-01-01.db"), backupNow / 1000, backupNow / 1000);
    return { ok: true };
  };
  const firstFix = await runDoctor({ stateDir, dbFile, backupDir, offline: true, freeMemGb: 8, fix: true, now: backupNow, makeBackup });
  assert.equal(backupCount, 1);
  assert.equal(firstFix.answers.find(a => a.id === "backup").fixed, true);
  assert.equal(firstFix.answers.find(a => a.id === "backup").state, "ok");

  const secondFix = await runDoctor({ stateDir, dbFile, backupDir, offline: true, freeMemGb: 8, fix: true, now: backupNow, makeBackup });
  assert.equal(backupCount, 1, "second --fix run must be idempotent");
  assert.equal(secondFix.answers.find(a => a.id === "backup").fixed, false);
});

test("S1-03 & S2-09(4) doctor uses availableMemory, startedAt, strips install.* prefixes in plain text, localizes zh, and signed-out harnesses report zero accounts", async t => {
  const root = tmpDir(t);
  const { stateDir, dbFile, backupDir } = makeHealthyState(root);
  const started = new Date(2026, 11, 31, 9, 15).toISOString();
  const later = new Date(2026, 11, 31, 14, 40).toISOString();
  fs.writeFileSync(path.join(stateDir, "keeper.json"), JSON.stringify({ pid: process.pid, startedAt: started, at: later }));

  const res = await runDoctor({
    stateDir, dbFile, backupDir, offline: true, sourceCheckout: true,
    probeHub: async () => ({ ok: true, version: "0.1.0" }),
    inspectHarnesses: async () => ({ harnesses: [{ id: "codex", version: "0.180.0", found: true, signedIn: false }], keychainOk: true })
  });
  const machineRow = res.answers.find(a => a.id === "machine");
  assert.equal(machineRow.state, "ok", "healthy host availableMemory must not false-alarm: " + machineRow.say);
  assert.equal(res.answers.find(a => a.id === "program").state, "ok");
  assert.match(res.answers.find(a => a.id === "program").say, /source checkout/);
  assert.match(res.answers.find(a => a.id === "service").say, /2026-12-31 09:15/);
  assert.doesNotMatch(res.answers.find(a => a.id === "service").say, /14:40/);

  const plainEn = formatDoctorText(res);
  assert.doesNotMatch(plainEn, /install\.harnesses:/);
  assert.match(plainEn, /codex not signed in/);

  const plainZh = formatDoctorText(res, { lang: "zh" });
  assert.match(plainZh, /机器/);
  assert.match(plainZh, /从源码目录运行/);
  assert.match(plainZh, /未登录/);
  assert.doesNotMatch(plainZh, /install\./);

  // Signed-out claude & codex adapters report 0 accounts
  const { claude } = await import("../harness/claude.mjs");
  const { codex } = await import("../harness/codex.mjs");
  const claudeOut = await claude.probe(async ([cmd, sub]) => sub === "auth"
    ? { code: 1, out: JSON.stringify({ loggedIn: false }), err: "" }
    : { code: 0, out: JSON.stringify({ type: "control_response", response: { request_id: "init", response: { claude_code_version: "2.1.0", models: [] } } }) + "\n", err: "" });
  assert.equal(claudeOut.signed, "no");
  assert.deepEqual(claudeOut.accounts, []);

  const codexOut = await codex.probe(async ([cmd, sub]) => sub === "login"
    ? { code: 1, out: "Not logged in", err: "" }
    : { code: 0, out: JSON.stringify({ id: 1, result: { userAgent: "codex-cli/0.180.0" } }) + "\n" + JSON.stringify({ id: 2, result: { data: [] } }) + "\n" + JSON.stringify({ id: 3, result: {} }) + "\n", err: "" });
  assert.equal(codexOut.signed, "no");
  assert.deepEqual(codexOut.accounts, []);
});

test("#36715 doctor counts leftover shift folders in EN/ZH, stays read-only without --fix, and cleans only stale folders with --fix", async t => {
  const { writeShiftOwner } = await import("../host/shift-folder.mjs");
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const { trackProcess } = await import("./cleanup.mjs");

  const root = tmpDir(t);
  const { stateDir, dbFile, backupDir } = makeHealthyState(root);
  const shared = tmpDir(t);
  const staleA = path.join(root, "tmp", "swarm-shift-" + "a".repeat(32));
  const staleB = path.join(shared, "swarm-shift-" + "b".repeat(32));
  const liveC = path.join(shared, "swarm-shift-" + "c".repeat(32));
  for (const d of [staleA, staleB, liveC]) {
    fs.mkdirSync(path.join(d, "home"), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(d, "tmp"), { recursive: true, mode: 0o700 });
  }
  writeShiftOwner(staleA, { root, state: stateDir, session: "s1", n: 1, pid: 999999, boot: "dead-boot" });
  const old = new Date(Date.now() - 120_000);
  fs.utimesSync(staleB, old, old);
  fs.utimesSync(liveC, old, old);

  const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    env: { PATH: process.env.PATH, HOME: path.join(liveC, "home"), TMPDIR: path.join(liveC, "tmp") },
    stdio: "ignore"
  });
  trackProcess(holder, t, { group: false });
  await new Promise(r => setTimeout(r, 80));

  // Read-only doctor + runningAgents must leave WAL board.db-shm untouched
  const { runningAgents } = await import("../core/keep.mjs");
  const shmFile = dbFile + "-shm";
  const shmBefore = fs.existsSync(shmFile) ? Math.floor(fs.statSync(shmFile).mtimeMs) : null;
  runningAgents(root);

  // Read-only doctor counts 2 stale folders and leaves all 3 on disk
  const report = await runDoctor({
    stateDir, dbFile, backupDir, rootDir: root, offline: true, freeMemGb: 8,
    sharedShiftDirs: [shared], shiftGraceMs: 60_000,
    probeHub: async () => ({ ok: true, version: "0.1.0" })
  });
  const row = report.answers.find(a => a.id === "leftovers");
  assert.equal(report.answers.length, 18);
  assert.equal(row.state, "look");
  assert.match(row.say, /2 leftover shift folder\(s\)/);
  assert.match(formatDoctorText(report, { lang: "zh" }), /发现 2 个残留会话目录/);
  assert.ok(fs.existsSync(staleA) && fs.existsSync(staleB) && fs.existsSync(liveC), "doctor without --fix must not delete folders");
  if (shmBefore != null) assert.equal(Math.floor(fs.statSync(shmFile).mtimeMs), shmBefore, "read-only doctor must not mutate board.db-shm");

  // doctor --fix cleans the 2 stale folders even with hub.down present, leaving liveC untouched
  fs.writeFileSync(path.join(stateDir, "hub.down"), "stopped\n");
  const fixed = await runDoctor({
    stateDir, dbFile, backupDir, rootDir: root, offline: true, freeMemGb: 8, fix: true,
    sharedShiftDirs: [shared], shiftGraceMs: 60_000
  });
  const fixedRow = fixed.answers.find(a => a.id === "leftovers");
  assert.equal(fixedRow.state, "ok");
  assert.equal(fixedRow.fixed, true);
  assert.match(fixedRow.say, /cleaned 2 leftover shift folder\(s\)/);
  assert.match(formatDoctorText(fixed, { lang: "zh" }), /已清理 2 个残留会话目录/);
  assert.equal(fs.existsSync(staleA), false);
  assert.equal(fs.existsSync(staleB), false);
  assert.equal(fs.existsSync(liveC), true, "occupied shift folder must survive doctor --fix");

  holder.kill("SIGKILL");
  await once(holder, "exit");
});

test("B5 doctor excludes fake play accounts and never marks unsigned-in harnesses as signed in", async t => {
  const root = tmpDir(t);
  const { stateDir, dbFile, backupDir } = makeHealthyState(root);

  // Play enabled + unsigned-in codex (never tried -> state 'new', accounts 0) + signed-out claude
  const raw = [
    { id: "play", version: "1", state: "good", accounts: 1, why: null },
    { id: "codex", version: null, state: "new", accounts: 0, why: null },
    { id: "claude", version: "2.1.358", state: "bad", accounts: 0, why: "not signed in" }
  ];
  const mapped = doctorHarnesses(raw);
  assert.deepEqual(mapped.map(h => [h.id, h.found, h.signedIn, h.accounts]), [
    ["codex", true, false, 0],
    ["claude", true, false, 0]
  ]);

  const res = await runDoctor({
    stateDir, dbFile, backupDir, offline: false, hubAlive: true, freeMemGb: 8,
    probeHub: async () => ({ ok: true, version: "0.1.0" }),
    inspectHarnesses: async () => ({ harnesses: mapped }),
    checkAccounts: async () => ({ state: "ok", say: mapped.filter(h => h.signedIn).reduce((n, h) => n + h.accounts, 0) + " configured accounts" })
  });
  const hRow = res.answers.find(a => a.id === "harnesses");
  const aRow = res.answers.find(a => a.id === "accounts");
  assert.equal(hRow.state, "look");
  assert.match(hRow.say, /codex not signed in/);
  assert.match(hRow.say, /claude not signed in/);
  assert.doesNotMatch(hRow.say, /play|, signed in$/);
  assert.equal(aRow.say, "0 configured accounts");
  const zh = formatDoctorText(res, { lang: "zh" });
  assert.match(zh, /codex 未登录/);
  assert.match(zh, /已配置 0 个账户/);
  assert.doesNotMatch(zh, /play|已登录/);

  // Play-only board reports no harnesses configured and 0 configured accounts
  const playOnly = doctorHarnesses([{ id: "play", version: "1", state: "good", accounts: 1 }]);
  assert.deepEqual(playOnly, []);
  const resPlay = await runDoctor({
    stateDir, dbFile, backupDir, offline: false, hubAlive: true, freeMemGb: 8,
    probeHub: async () => ({ ok: true, version: "0.1.0" }),
    inspectHarnesses: async () => ({ harnesses: playOnly }),
    checkAccounts: async () => ({ state: "ok", say: "0 configured accounts" })
  });
  assert.equal(resPlay.answers.find(a => a.id === "harnesses").state, "ok");
  assert.equal(resPlay.answers.find(a => a.id === "harnesses").say, "no harnesses configured");

  // Real signed-in harnesses (both untried 'new' with account and tried 'good' with account) count accurately
  const realSigned = doctorHarnesses([
    { id: "play", version: "1", state: "good", accounts: 1 },
    { id: "codex", version: "0.180.0", state: "new", accounts: 1, why: "model trial needs consent" },
    { id: "claude", version: "2.1.358", state: "good", accounts: 2, why: null }
  ]);
  assert.deepEqual(realSigned.map(h => [h.id, h.signedIn, h.accounts]), [
    ["codex", true, 1],
    ["claude", true, 2]
  ]);
  assert.equal(realSigned.filter(h => h.signedIn).reduce((n, h) => n + h.accounts, 0), 3);
});

test("DELTA-07 active hub missing backups past 26h or with requireBackup reports look, while brand-new board reports ok", async t => {
  const state = makeHealthyState(tmpDir(t));
  fs.rmSync(state.backupDir, { recursive: true, force: true });

  // Brand-new running hub (<26h old, no prior backup) stays ok
  const freshActive = await runDoctor({
    ...state, offline: false, hubAlive: true, freeMemGb: 8,
    probeHub: async () => ({ ok: true, version: "0.1.0" }),
    inspectHarnesses: async () => ({ harnesses: [], keychainOk: true })
  });
  assert.equal(freshActive.answers.find(a => a.id === "backup").state, "ok");

  // Active running hub older than 26h without backups flags look
  const agedActive = await runDoctor({
    ...state, offline: false, hubAlive: true, freeMemGb: 8,
    now: Date.now() + 30 * 3_600_000,
    probeHub: async () => ({ ok: true, version: "0.1.0" }),
    inspectHarnesses: async () => ({ harnesses: [], keychainOk: true })
  });
  const agedBackup = agedActive.answers.find(a => a.id === "backup");
  assert.equal(agedBackup.state, "look");
  assert.equal(agedBackup.say, "no backups found");

  // Active hub with requireBackup=true (e.g. backup previously tried or watch overdue) flags look immediately
  const required = await runDoctor({
    ...state, offline: false, hubAlive: true, requireBackup: true, freeMemGb: 8,
    probeHub: async () => ({ ok: true, version: "0.1.0" }),
    inspectHarnesses: async () => ({ harnesses: [], keychainOk: true })
  });
  assert.equal(required.answers.find(a => a.id === "backup").state, "look");
});

test("quality-97 checkIntegrityChild emits concise SQLite error without raw [eval1] stack frames", async t => {
  const { checkIntegrityChild } = await import("../core/doctor.mjs");
  const dir = tmpDir(t);
  const corrupt = path.join(dir, "corrupt.db");
  fs.writeFileSync(corrupt, "definitely not a sqlite database header");
  const res = await checkIntegrityChild(corrupt);
  assert.equal(res.ok, false);
  assert.ok(res.check && res.check.length > 0);
  assert.doesNotMatch(res.check, /\[eval1\]|\n\s+at /);
});
