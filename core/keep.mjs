import { fork, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pkg from "../package.json" with { type: "json" };
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { registerRoot } from "../surface/installation.mjs";
import * as host from "../host/process.mjs";
import { latestVerifiedBackup } from "./backup.mjs";
import { writeCrashFile } from "./crash.mjs";
import { acquireLock, checkIntegrityChild, startFallbackPage } from "./doctor.mjs";
import { boardActive, boardActiveState, canonicalRoot, checkFiles, ensurePrivateDir, FILE, hubOwner, isForeignRecord, keeperOwner, kept, lives, lockMark, MAIN, resolveCurrentMain, socketListening, STOPPED, startKeeper, stopBoard, stopGroup } from "./keep-control.mjs";
import { inspectCopyDb } from "./picture.mjs";
import { decideRecovery, detectWakeJump, resolveBootId } from "./keep-policy.mjs";
import { LOG_MAX_BYTES, LOG_MAX_FILES, openRotatingLog, rotateLogFile } from "./log-rotate.mjs";
import { DB, LOGS, PORT, ROOT, STATE, SWARM_HOME } from "./paths.mjs";
import { sweepShiftFolders, sweepShiftFoldersSync } from "../host/shift-folder.mjs";
import { bootID, identity, occupiedShiftFolders } from "../host/identity.mjs";
import { readJsonSafe, writeJsonAtomic } from "./release.mjs";
import { lastCompleteStep } from "./steps.mjs";
import { freeze, isManagedShift } from "../host/freeze.mjs";
import { reportHubReady, reportWatchFailure, reportWatchProgress } from "../surface/switch.mjs";
import { readEmergencyHalt, writeEmergencyHalt as writeEmergencyHaltFile } from "./halt-file.mjs";

export { acquireLock, checkIntegrityChild, processLock, startFallbackPage } from "./doctor.mjs";
export { applyMode, canSkipModule, canSkipStep, classifyMode, decideRecovery, resolveBootId } from "./keep-policy.mjs";
export { pruneReports, reportCrashes } from "./crash.mjs";
export { again, boardActive, boardActiveState, checkStop, hubOwner, keeperOwner, kept, knock, lives, quiesceOtherBoards, recover, replacement,
  resolveCurrentMain, resolveVersionLauncherForKeep, socketListening, startOtherBoards, status, stopGroup } from "./keep-control.mjs";
export const writeEmergencyHalt = (opts = {}) => writeEmergencyHaltFile({ freezeFn: freeze, isManagedShift, ...opts });
export { readEmergencyHalt };

export function handleEmergencyHalt({ stateDir = STATE, dbFile = DB, freezeFn } = {}) {
  const marker = readEmergencyHalt(stateDir);
  if (!marker) return null;
  return writeEmergencyHalt({
    stateDir, dbFile, key: marker.key, person: marker.person, why: marker.why,
    caller: { name: marker.person || "user", person: marker.person || "user", role: "user", proof: "terminal", final: true },
    freezeFn
  });
}

export function parseTestOwner(raw = process.env.SWARM_TEST_OWNER) {
  if (!raw || typeof raw !== "string") return null;
  const parts = raw.trim().split(":");
  const pid = Number(parts[0]);
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return null;
  if (parts.length >= 3) {
    const born = Number(parts[1]);
    const boot = parts.slice(2).join(":");
    if (Number.isSafeInteger(born) && born > 0 && boot) return { pid, born, boot };
  }
  return { pid, born: null, boot: null };
}

function ownerAlive(owner) {
  if (!owner) return true;
  if (owner.born != null && owner.boot) {
    try {
      const currentBoot = bootID();
      if (currentBoot && currentBoot.toLowerCase() !== owner.boot.toLowerCase()) return false;
      const actual = identity(owner.pid);
      return Boolean(actual && actual.born === owner.born);
    } catch {
      return lives(owner.pid);
    }
  }
  return lives(owner.pid);
}

const REST = path.join(STATE, "rest");
const CORRUPT = path.join(STATE, "corrupt.json");
const steady = () => Math.round(os.uptime() * 1000);
const modeOf = () => fs.existsSync(CORRUPT) ? "read" : fs.existsSync(REST) ? "rest" : "normal";

export function crash(end, upMs, options = {}) {
  // The restarting hub, not the keeper, can check which evidence is still in use.
  return writeCrashFile({ stateDir: STATE, dbFile: DB, ...options, end, upSeconds: upMs / 1000, deferPruning: true }).record;
}

export function runningAgents(root = ROOT) {
  const state = path.join(root, "state");
  try {
    if (isForeignRecord(root, kept(path.join(state, "keeper.json")))) return [];
  } catch {}
  const file = path.join(state, path.basename(DB));
  if (!fs.existsSync(file)) return [];
  const wal = file + "-wal";
  const walSize = fs.statSync(wal, { throwIfNoEntry: false })?.size ?? 0;
  let tmp = null, target = pathToFileURL(file).href + "?mode=ro&immutable=1";
  try {
    if (walSize > 0) {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-keep-"));
      target = path.join(tmp, path.basename(file));
      fs.copyFileSync(file, target);
      fs.copyFileSync(wal, target + "-wal");
    }
    using db = new DatabaseSync(target, { readOnly: true, timeout: 0 });
    if (inspectCopyDb(db, file)) return [];
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='shift'").get()) return [];
    const rows = db.prepare(`SELECT session,n,pid,born,boot,"group" FROM shift
      WHERE ended IS NULL AND kind='program' AND pid IS NOT NULL`);
    return Array.from(rows.iterate()).filter(host.alive);
  } finally {
    if (tmp) try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

export function cleanShiftFolders(root = ROOT) {
  try {
    let occupied, boot;
    try { occupied = occupiedShiftFolders(); } catch { occupied = new Set(); }
    try { boot = bootID(); } catch { boot = null; }
    return sweepShiftFoldersSync({
      root, occupied, bootId: boot,
      includeOpen: true, includeUnspawned: true, includeForeignDead: false, includeLegacy: false, graceMs: 0
    });
  } catch { return { removed: [], remaining: 0, active: 0, more: false }; }
}

export async function stopAgents(root = ROOT) {
  const active = runningAgents(root);
  const results = await Promise.allSettled(active.map(row =>
    host.stop(path.join(root, "state/live", row.session, String(row.n)), row)));
  const failed = results.find(r => r.status === "rejected");
  if (failed) throw failed.reason;
  await sweepShiftFolders({
    root, includeOpen: true, includeUnspawned: true, includeForeignDead: false, includeLegacy: false, graceMs: 0
  }).catch(() => cleanShiftFolders(root));
  return active.length;
}

export async function up({ explicit = false } = {}) {
  if (explicit) fs.rmSync(STOPPED, { force: true });
  const result = await startKeeper();
  if (explicit && fs.existsSync(path.join(SWARM_HOME, "state", "install.json"))) {
    registerRoot({ home: SWARM_HOME, root: ROOT, port: PORT });
  }
  return result;
}

export async function down({ root = ROOT, agents = false } = {}) {
  const running = await stopBoard(root);
  if (agents) await stopAgents(root);
  return running;
}

export function stopBoardSync(root = ROOT) {
  try {
    const owner = keeperOwner(root);
    const hub = hubOwner(root);
    for (const id of [owner?.pid, hub]) {
      if (id && id !== process.pid && lives(id)) {
        try { process.kill(id, "SIGKILL"); } catch {}
      }
    }
  } catch {}
  try {
    for (const row of runningAgents(root)) {
      try { host.signal(row, "SIGKILL"); } catch {}
    }
  } catch {}
  cleanShiftFolders(root);
}

function update(home, root) {
  const data = readJsonSafe(path.join(home, "state/update.json"));
  const board = data?.boards?.find(b => b.path && path.resolve(b.path) === path.resolve(root));
  return { data, board, options: { home, change: data?.change, boardId: board?.id } };
}

async function report(run, options) {
  for (let attempt = 0; attempt <= 15; attempt++) {
    const result = await run(options);
    if (!result.busy) return result;
    await delay(50);
  }
  throw Error("the installation update lock is busy");
}

export function executeGroupRollback({ swarmHome = SWARM_HOME, root = ROOT, reason, kind = "crash", monotonicMs = steady() }) {
  const { data, options } = update(swarmHome, root);
  if (data?.state !== "watching" || !options.change || !options.boardId) {
    return Promise.reject(Error("no registered update watch for this board"));
  }
  return report(reportWatchFailure, { ...options, monotonicMs, kind, reason });
}

const execArgv = ["--max-semi-space-size=4", "--report-uncaught-exception", "--report-on-fatalerror",
  "--report-exclude-env", "--report-exclude-network", "--report-filename=" + path.join(STATE, "diagnostic.json")];

export async function keep({ silence = 25000, pause = 1000, grace = 1200, downGrace = 5000, readyTimeout = 20000,
  output = "inherit", logFile = output === "inherit" ? path.join(LOGS, "hub.log") : null,
  logMaxBytes = Number(process.env.SWARM_LOG_MAX_BYTES) || LOG_MAX_BYTES,
  logMaxFiles = Number(process.env.SWARM_LOG_MAX_FILES) || LOG_MAX_FILES,
  mainPath = process.env.SWARM_MAIN || MAIN, swarmHome = SWARM_HOME } = {}) {
  if (fs.existsSync(STOPPED)) return;
  ensurePrivateDir(ROOT);
  ensurePrivateDir(STATE);
  const lockFile = path.join(STATE, "keeper.lock");
  const unlock = await acquireLock(lockFile, { waitMs: 200 });
  if (!unlock) return;
  const log = logFile ? openRotatingLog(logFile, { maxBytes: logMaxBytes, maxFiles: logMaxFiles }) : null;
  if (logFile) {
    const dir = path.dirname(logFile);
    for (const name of ["service.out.log", "service.err.log"]) {
      try { rotateLogFile(path.join(dir, name), { maxBytes: logMaxBytes, maxFiles: logMaxFiles }); } catch {}
    }
  }
  const rootPath = canonicalRoot(ROOT);
  const lock = lockMark(lockFile);
  const oldRaw = kept();
  const foreign = isForeignRecord(ROOT, oldRaw);
  const old = foreign ? {} : oldRaw;
  const boot = resolveBootId({ prevBoot: old.boot, prevUptimeSec: old.uptimeSec, currentUptimeSec: os.uptime(), pid: process.pid });
  const same = old.boot === boot && old.version === pkg.version;
  const state = {
    form: 1, pid: process.pid, root: rootPath, lock, port: PORT,
    hub: null, ready: false, boot, mode: modeOf(),
    board: old.board ?? null, seq: old.seq ?? 0, life: old.life ?? 1,
    falls: same ? old.falls ?? [] : [], skip: same ? old.skip ?? [] : [], version: pkg.version,
    startedAt: new Date().toISOString(),
    previous: null, updatedAt: null, recovery: old.recovery ?? null
  };
  let child, wake, watchdog, readiness, killTimer, checking, fallback;
  let leaving = false, restarting = false, ownerGone = false, ownerTimer = null, known = Boolean(old.at) || fs.existsSync(DB);
  const testOwner = parseTestOwner();
  let lastAliveAt = old.at ? Date.parse(old.at) || 0 : 0;
  const record = message => {
    state.recovery = new Date().toISOString() + " " + message;
    if (log) log.write(state.recovery + "\n");
    else console.error(state.recovery);
  };
  function note(ready = false) {
    Object.assign(state, { hub: child?.pid ?? null, ready,
      rest: state.mode === "rest", uptimeSec: os.uptime(), at: new Date().toISOString() });
    writeJsonAtomic(FILE, state);
  }
  note();
  const watch = () => update(swarmHome, ROOT);

  function switchBack(result) {
    const entry = resolveCurrentMain(swarmHome);
    if (!entry) throw Error("cannot start the previous version: no verified current launcher");
    mainPath = entry;
    const version = result.from ?? result.to;
    Object.assign(state, { version, previous: null, updatedAt: null, falls: [], skip: [] });
    record(result.notice ?? "following group rollback to " + version);
  }

  function isHistoryRest() {
    const info = fs.lstatSync(REST, { throwIfNoEntry: false });
    return Boolean(info?.isFile() && info.size === 8 && fs.readFileSync(REST, "utf8") === "history\n");
  }

  function rest(why) {
    state.mode = "rest";
    if (!isHistoryRest()) fs.writeFileSync(REST, new Date().toISOString() + "\n", { mode: 0o600 });
    record(why);
    note();
  }

  function readOnly(why, detail = {}) {
    state.mode = "read";
    if (!fs.existsSync(CORRUPT)) {
      const backupInfo = latestVerifiedBackup(STATE);
      writeJsonAtomic(CORRUPT, {
        at: new Date().toISOString(),
        check: detail.check ?? why,
        db: DB,
        newestBackup: detail.newestBackup ?? backupInfo?.name ?? null,
        newestBackupDir: backupInfo?.dir ?? null,
        newestPeer: detail.newestPeer ?? null
      });
    }
    record(why);
    note();
  }

  function stop(signal) {
    if (leaving) return;
    leaving = signal !== "SIGHUP";
    restarting = !leaving;
    clearTimeout(watchdog);
    clearTimeout(readiness);
    if (!child) return wake?.();
    const target = child;
    target.kill("SIGTERM");
    clearTimeout(killTimer);
    killTimer = setTimeout(() => target.kill("SIGKILL"), leaving ? (ownerGone ? Math.min(downGrace, 1500) : downGrace) : grace);
  }

  function checkIntegrity() {
    if (checking || !fs.existsSync(DB)) return;
    checking = checkIntegrityChild(DB, { full: true }).then(result => {
      if (leaving || result.ok) return;
      const backupInfo = latestVerifiedBackup(STATE);
      writeJsonAtomic(CORRUPT, {
        at: new Date().toISOString(),
        check: result.check,
        db: DB,
        newestBackup: backupInfo?.name ?? null,
        newestBackupDir: backupInfo?.dir ?? null,
        newestPeer: null
      });
      state.mode = "read";
      record("database damaged; switching to local read-only mode: " + result.check);
      note();
      if (child) stop("SIGHUP");
    }).catch(error => record("could not save the integrity diagnosis: " + error.message))
      .finally(() => { checking = null; });
  }

  async function run() {
    const { data, board, options } = watch();
    const watching = data?.state === "watching" && board?.run;
    if (data?.state === "blocked" && board) { rest(data.reason); return; }
    if (data?.state === "rolled_back" && board && data.from !== state.version) switchBack(data);
    state.mode = modeOf();
    state.previous = watching ? data.from : null;
    state.updatedAt = watching ? state.updatedAt ?? steady() : null;
    if (mainPath === MAIN) checkFiles(known);
    const began = steady(), jobs = new Set();
    let progress = began, ready = false, wakeGrace = false;
    const env = { ...process.env, SWARM_MODE: state.mode, SWARM_SKIP: state.skip.join(","),
      ...(lastAliveAt > 0 ? { SWARM_LAST_ALIVE: String(lastAliveAt) } : {}) };
    if (silence < 15000) env.SWARM_BEAT_MS = String(Math.max(100, Math.floor(silence / 3)));
    const stdio = log ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", output, output, "ipc"];
    const current = child = fork(mainPath, state.mode === "rest" ? ["--rest"] : [], { stdio, execArgv, env });
    if (log) {
      current.stdout?.on("data", chunk => log.write(chunk));
      current.stderr?.on("data", chunk => log.write(chunk));
    }
    const awake = process.platform === "darwin" && spawn("/usr/bin/caffeinate", ["-i", "-w", String(current.pid)],
      { stdio: "ignore" }).on("error", e => record(e.message));
    note();
    function arm() {
      clearTimeout(watchdog);
      const started = performance.now(), wait = ready ? silence : Math.max(silence, readyTimeout);
      watchdog = setTimeout(() => {
        const jump = detectWakeJump({ elapsedMs: performance.now() - started, expectedMs: wait, graceMs: Math.max(wait * .6, 5000) });
        if (!wakeGrace && jump) {
          wakeGrace = true;
          record("host wake detected; resetting heartbeat grace");
          return arm();
        }
        record("the hub fell silent");
        try { handleEmergencyHalt(); }
        catch (e) { record("emergency halt failed: " + e.message); }
        current.kill("SIGKILL");
      }, wait);
    }
    arm();
    if (watching) readiness = setTimeout(() => {
      record("candidate version missed its readiness deadline");
      current.kill("SIGKILL");
    }, readyTimeout);

    current.on("message", message => {
      if (message?.job) return message.active ? jobs.add(message.job) : jobs.delete(message.job);
      if (leaving || restarting) return;
      if (message?.again) {
        if (message.again === "rest") rest("planned rest");
        else if (message.again === "read") readOnly("database damaged; entering read-only mode", message);
        else if (message.again === "normal") Object.assign(state, { falls: [], skip: [] });
        record("planned restart requested (" + message.again + ")");
        return stop("SIGHUP");
      }
      if (message === "ready") {
        state.mode = modeOf();
        clearTimeout(readiness);
        ready = known = true;
        progress = steady();
        note(true);
        if (watching) report(reportHubReady, { ...options, pid: current.pid, born: Date.now() })
          .catch(error => record("readiness report failed: " + error.message));
      } else if (message?.alive != null) {
        if (!message.holdSeq) {
          state.seq = message.alive;
          state.life = message.life ?? state.life;
          state.board = message.board ?? state.board;
        }
        note(ready);
        if (state.previous && ready) {
          const change = watch().data;
          if (change?.state === "rolled_back" || change?.state === "blocked") return stop("SIGHUP");
          if (change?.state === "watching") {
            const now = steady();
            const result = reportWatchProgress({ ...options, deltaMonotonicMs: Math.max(0, now - progress) });
            if (!result.busy) progress = now;
          } else Object.assign(state, { previous: null, updatedAt: null });
        }
      } else return;
      wakeGrace = false;
      arm();
    });
    const end = await new Promise((resolve, reject) => {
      current.once("exit", (code, signal) => resolve({ code, signal }));
      current.once("error", reject);
    });
    clearTimeout(watchdog);
    clearTimeout(readiness);
    clearTimeout(killTimer);
    if (awake) awake.kill();
    child = null;
    for (const pid of jobs) stopGroup(pid);
    lastAliveAt = Date.now();
    note();
    if (leaving || restarting) return 0;

    const now = steady(), step = lastCompleteStep(path.join(STATE, "steps"));
    let saved;
    try { saved = crash(end, now - began, { times: state.falls.length + 1, version: state.version }); }
    catch (error) { record("could not save crash report: " + error.message); }
    if (watching && watch().data?.state === "watching") {
      let result;
      try {
        result = await executeGroupRollback({ swarmHome, monotonicMs: now, kind: ready ? "crash" : "readiness_timeout",
          reason: ready ? `hub exited (${end.signal ?? end.code})` : "readiness timeout" });
      } catch (error) {
        rest("update watch failed: " + error.message);
        return;
      }
      if (result.state === "blocked") { rest(result.reason); return; }
      if (result.state === "rolled_back") { switchBack(result); return 0; }
      checkIntegrity();
      return pause;
    }

    const decision = decideRecovery({ ...state, previous: null }, {
      at: Date.now(), steady: now, code: saved?.error?.name ?? end.code ?? end.signal,
      step: step?.step, stepTruncated: step?.truncated, readyReached: ready
    }, { backoffMs: [0, pause, 2 * pause, 4 * pause] });
    Object.assign(state, { falls: decision.falls, skip: decision.skip });
    if (decision.action === "fallback") {
      record(state.mode + " mode failed; stopping restarts and opening local diagnostic guidance");
      note();
      if (!PORT) return;
      fallback = await startFallbackPage(PORT);
      if (!leaving && !restarting) await new Promise(resolve => { wake = resolve; });
      await fallback.close();
      return 0;
    }
    if (decision.action === "rest") rest("five crashes in ten minutes; entering rest mode");
    else record(`the hub ended with ${end.signal ?? end.code}; starting again`);
    note();
    checkIntegrity();
    return decision.delayMs;
  }

  const checkOwner = () => {
    if (!ownerGone && !ownerAlive(testOwner)) {
      ownerGone = true;
      record("test owner exited; stopping board");
      stop("SIGTERM");
    }
  };
  const signals = ["SIGTERM", "SIGINT", "SIGHUP"];
  for (const name of signals) process.on(name, stop);
  try {
    if (old.pid && !lives(old.pid)) record("the keeper disappeared; starting the board again");
    if (testOwner) {
      checkOwner();
      if (!leaving) {
        ownerTimer = setInterval(checkOwner, 500);
        ownerTimer.unref?.();
      }
    }
    while (!leaving && !fs.existsSync(STOPPED)) {
      restarting = false;
      const wait = await run();
      if (wait == null || leaving) break;
      if (wait && !restarting) await new Promise(resolve => {
        const timer = setTimeout(resolve, wait);
        wake = () => { clearTimeout(timer); resolve(); };
      });
      wake = null;
    }
  } finally {
    clearInterval(ownerTimer);
    leaving = true;
    for (const name of signals) process.off(name, stop);
    if (ownerGone) {
      try { await stopAgents(ROOT); } catch {
        try { stopBoardSync(ROOT); } catch {}
      }
      cleanShiftFolders(ROOT);
    }
    state.pid = 0;
    try { note(); } finally { log?.close(); unlock(); }
  }
}

if (import.meta.main) await keep();
