import { problemOf } from "./answer.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { createConnection, createServer } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { latestVerifiedBackup } from "./backup.mjs";
import { lockStatus } from "./doctor.mjs";
import { rotateLogFile } from "./log-rotate.mjs";
import { checkStop, CODE, DB, LOGS, PORT, ROOT, SOCKET, STATE, STOPPED, SWARM_HOME, WEB } from "./paths.mjs";
import { copiedMessage, copyStatus, inspectCopy } from "./picture.mjs";
import { readJsonSafe } from "./release.mjs";
import { isAccessReviewPending } from "./restore.mjs";

const keep = path.join(CODE, "core", "keep.mjs");
export const MAIN = path.join(CODE, "core", "main.mjs");
export { checkStop, STOPPED };
export const FILE = path.join(STATE, "keeper.json");
const LOG = path.join(LOGS, "hub.log");

export function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

export function canonicalRoot(root) {
  try { return fs.realpathSync(root); } catch { return path.resolve(root); }
}

export function lockMark(file) {
  try {
    const st = fs.statSync(file, { bigint: true });
    return { dev: String(st.dev), ino: String(st.ino) };
  } catch { return null; }
}



export function isForeignRecord(root, record) {
  if (!record || typeof record !== "object") return false;
  if (record.root && canonicalRoot(record.root) !== canonicalRoot(root)) return true;
  if (record.lock) {
    const current = lockMark(path.join(root, "state", "keeper.lock"));
    if (current && (current.dev !== record.lock.dev || current.ino !== record.lock.ino)) return true;
  }
  return false;
}

export function keeperOwner(root = ROOT, saved) {
  const state = path.join(root, "state");
  const record = saved ?? kept(path.join(state, "keeper.json"));
  const pid = record?.pid;
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  const lockFile = path.join(state, "keeper.lock");
  if (lockStatus(lockFile) !== "held") return null;
  if (record.lock) {
    const current = lockMark(lockFile);
    if (!current || current.dev !== record.lock.dev || current.ino !== record.lock.ino) return null;
  }
  if (record.root && canonicalRoot(record.root) !== canonicalRoot(root)) return null;
  if (!lives(pid)) return null;
  return record;
}

export function hubOwner(root = ROOT, saved) {
  const state = path.join(root, "state");
  const record = saved ?? kept(path.join(state, "keeper.json"));
  const hub = record?.hub;
  if (!Number.isSafeInteger(hub) || hub <= 1 || !lives(hub)) return null;
  if (lockStatus(path.join(state, "hub.lock")) === "held") {
    if (record.root && canonicalRoot(record.root) !== canonicalRoot(root)) return null;
    return hub;
  }
  const owner = keeperOwner(root, record);
  return owner?.hub === hub ? hub : null;
}

export function boardActiveState(stateDir, root = path.dirname(stateDir)) {
  return Boolean(keeperOwner(root)) || lockStatus(path.join(stateDir, "hub.lock")) === "held";
}

export const boardActive = (root = ROOT) => boardActiveState(path.join(root, "state"), root);

export function socketListening(socket = SOCKET, timeoutMs = 400) {
  if (!socket || !fs.existsSync(socket)) return Promise.resolve(false);
  return new Promise(resolve => {
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      client.destroy();
      resolve(ok);
    };
    const client = createConnection(socket);
    client.setTimeout(timeoutMs, () => finish(false));
    client.once("connect", () => finish(true));
    client.once("error", () => finish(false));
  });
}

export async function status() {
  const saved = kept(), owner = keeperOwner(ROOT, saved), alive = Boolean(owner);
  const { pid = null, hub = null, recovery = null, mode = "normal" } = owner ?? {};
  const backupFile = latestVerifiedBackup(STATE)?.dir ?? null;
  const bytes = ["", "-wal"].reduce((n, ext) => n + (fs.statSync(DB + ext, { throwIfNoEntry: false })?.size ?? 0), 0);
  const accessReviewPending = isAccessReviewPending(STATE);
  const info = {
    keeper: alive ? pid : null,
    pid: alive ? hub : null,
    mode,
    rest: mode === "rest",
    accessReviewPending,
    recovery,
    db: DB,
    bytes,
    backup: backupFile,
    socket: SOCKET,
    log: LOG
  };
  if (!alive) {
    const copied = inspectCopy(ROOT, { readOnly: true });
    return {
      ...info, ...copyStatus(copied), ok: false,
      error: copied ? copiedMessage(copied) : "the hub does not run (swarm up)"
    };
  }
  const signal = AbortSignal.timeout(1600);
  try {
    const reply = await knock("/api/server", undefined, { signal });
    if (reply?.status !== 200) throw new Error("the command socket is not ready");
    const health = JSON.parse(reply.text);
    if (health.pid !== hub) throw new Error("the hub is changing; check again");
    if (health.root && canonicalRoot(health.root) !== canonicalRoot(ROOT)) {
      throw new Error("the command socket belongs to another board");
    }
    Object.assign(info, health);
    const actualPort = health.port ?? PORT;
    if (actualPort) {
      if (PORT && health.port && health.port !== PORT) {
        throw new Error(`the hub listens on port ${health.port}, not ${PORT}`);
      }
      const page = `http://127.0.0.1:${actualPort}/`;
      const response = await fetch(page + "healthz", { signal, redirect: "error" });
      const web = await response.json();
      if (!web.ok || (health.instance && web.instance !== health.instance)) {
        throw new Error("the local page did not answer for this board");
      }
      return { ...info, page, ok: Boolean(bytes) };
    }
    return { ...info, ok: Boolean(bytes) };
  } catch (error) {
    return { ...info, ok: false, error: `${error.message}; check ${LOG}` };
  }
}

export function kept(file = FILE) {
  const saved = readJsonSafe(file);
  if (!saved) return {};
  if (!Number.isSafeInteger(saved.pid) || saved.pid < 0) throw Error(file + ": invalid keeper pid");
  return saved;
}

export const lives = pid => {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
};

export function stopGroup(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  try { process.kill(-pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
}

export function checkFiles(known) {
  for (const file of [MAIN, path.join(WEB, "index.html"), ...(known ? [DB] : [])])
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`missing ${file}`);
}

export function knock(address, body, { socket = SOCKET, signal, heard, retry = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      socketPath: socket,
      path: address,
      headers: body ? { "content-type": "application/json" } : undefined,
      method: body ? "POST" : "GET",
      signal,
      agent: false
    }, response => {
      let text = "";
      response.setEncoding("utf8").on("data", part => {
        if (!heard || response.statusCode !== 200) text += part;
        else heard(part, request);
      }).on("end", () => resolve({ status: response.statusCode, text })).on("error", reject);
    });
    request.on("error", error => {
      if (retry < 6 && !signal?.aborted && (error.code === "ECONNREFUSED" || error.code === "EAGAIN")) {
        setTimeout(() => resolve(knock(address, body, { socket, signal, heard, retry: retry + 1 })), 20 * 2 ** retry);
      } else if (["ENOENT", "ECONNREFUSED"].includes(error.code)) resolve();
      else reject(error);
    });
    request.end(body && JSON.stringify(body));
  });
}

function waitFor(test, stateDir = STATE) {
  const file = path.join(stateDir, "keeper.json");
  return new Promise((resolve, reject) => {
    const watcher = fs.watch(stateDir, (_, name) => { if (!name || name === "keeper.json" || name === "hub.down") check(); });
    const poll = setInterval(check, 100);
    const timer = setTimeout(() => done(Error("the hub does not answer; its log: " + LOG)), 20000);
    function done(error) {
      clearTimeout(timer);
      clearInterval(poll);
      watcher.close();
      if (error) reject(error);
      else resolve(true);
    }
    function check() {
      try { if (test(kept(file))) done(); }
      catch (error) { done(error); }
    }
    watcher.on("error", done);
    check();
  });
}

async function launch({ cmd, args, extraEnv }, root, home, port) {
  const logs = path.join(root, "state", "logs");
  for (const dir of [root, path.dirname(logs), logs]) ensurePrivateDir(dir);
  const env = { ...process.env, ...extraEnv, SWARM_HOME: home, SWARM_ROOT: root };
  delete env.SWARM_PORT;
  if (port === null) env.SWARM_PORT = "0";
  else if (port !== undefined) env.SWARM_PORT = String(port);
  for (const key of ["SWARM_SESSION", "SWARM_KEY", "SWARM_ZONE", "ORBIT_SESSION", "ORBIT_ZONE",
    "REX_BLOCK", "PI_SESSION_ID", "PI_SESSION_FILE", "NODE_OPTIONS", "BASH_ENV"]) delete env[key];
  const logPath = path.join(logs, "hub.log");
  const maxBytes = Number(env.SWARM_LOG_MAX_BYTES), maxFiles = Number(env.SWARM_LOG_MAX_FILES);
  rotateLogFile(logPath, { ...(Number.isSafeInteger(maxBytes) && maxBytes > 0 && { maxBytes }), ...(Number.isSafeInteger(maxFiles) && maxFiles > 0 && { maxFiles }) });
  const log = fs.openSync(logPath, "a", 0o600);
  try {
    const child = spawn(cmd, args, { cwd: root, env, detached: true, stdio: ["ignore", "ignore", log] });
    await once(child, "spawn");
    child.unref();
  } finally { fs.closeSync(log); }
}

export async function startKeeper() {
  checkStop();
  const old = kept();
  if (!keeperOwner(ROOT, old)) {
    checkFiles(Boolean(old.at && !isForeignRecord(ROOT, old)));
    if (PORT) await new Promise((resolve, reject) => {
      const probe = createServer().once("error", error => {
        if (error.code !== "EADDRINUSE") return reject(error);
        if (keeperOwner(ROOT)) return resolve();
        reject(problemOf("clash", `Port ${PORT} is already in use. Stop the previous board or set SWARM_PORT.`));
      });
      probe.listen(PORT, "127.0.0.1", () => probe.close(resolve));
    });
    await launch({ cmd: process.execPath, args: [keep] }, ROOT, SWARM_HOME, PORT);
  }
  return waitFor(s => {
    checkStop();
    return Boolean(s.ready && keeperOwner(ROOT, s) && hubOwner(ROOT, s));
  });
}

export async function recover() {
  if (process.env.SWARM_SERVICE === "1") return;
  if (!fs.existsSync(STOPPED) && kept().hub === process.pid && !keeperOwner(ROOT)) await startKeeper();
}

export async function stopBoard(root) {
  const state = path.join(root, "state");
  ensurePrivateDir(root);
  ensurePrivateDir(state);
  fs.closeSync(fs.openSync(path.join(state, "hub.down"), "a"));
  const owner = keeperOwner(root);
  if (owner) {
    signal(owner.pid, "SIGTERM");
    await waitFor(s => !keeperOwner(root, s) && !lives(owner.pid), state);
    return true;
  }
  return false;
}

export function replacement(previous) {
  return waitFor(s => {
    if (!keeperOwner(ROOT, s)) throw new Error("the keeper stopped; the command was interrupted");
    return Boolean(s.ready && s.hub !== previous && hubOwner(ROOT, s));
  });
}

export async function again() {
  const owner = keeperOwner(ROOT);
  if (!owner) return startKeeper();
  checkFiles(true);
  signal(owner.pid, "SIGHUP");
  return replacement(owner.hub);
}

export function resolveCurrentMain(home = SWARM_HOME) {
  return ["app/core/main.mjs", "core/main.mjs"].map(p => path.join(home, "current", p)).find(fs.existsSync) ?? null;
}

export function resolveVersionLauncherForKeep(home, version) {
  const dir = path.join(home, "versions", version);
  const cmd = path.join(dir, "bin/swarm");
  if (fs.existsSync(cmd)) return { cmd, args: ["keep"] };
  const node = path.join(dir, "node/bin/node");
  for (const sub of ["app/core", "core"]) {
    const entry = path.join(dir, sub, "keep.mjs");
    if (fs.existsSync(entry)) return { cmd: fs.existsSync(node) ? node : process.execPath, args: [entry] };
    const main = path.join(dir, sub, "main.mjs");
    if (fs.existsSync(main)) return { cmd: process.execPath, args: [keep], extraEnv: { SWARM_MAIN: main } };
  }
  return null;
}

function others(boards, exclude) {
  return boards.filter(b => b.path && (!exclude || path.resolve(b.path) !== path.resolve(exclude)));
}

function signal(pid, name) {
  try { process.kill(pid, name); }
  catch (e) { if (e.code !== "ESRCH") throw e; }
}

export async function quiesceOtherBoards(boards, excludeRoot, timeoutMs = 6000) {
  for (const board of others(boards, excludeRoot)) {
    const owner = keeperOwner(board.path);
    const hub = hubOwner(board.path);
    for (const id of [owner?.pid, hub]) {
      if (!id || id === process.pid || !lives(id)) continue;
      signal(id, "SIGTERM");
      const deadline = performance.now() + timeoutMs;
      while (lives(id) && performance.now() < deadline) await delay(30);
      if (lives(id)) return { ok: false, error: `process ${id} for board ${board.id} did not exit in time` };
    }
  }
  return { ok: true };
}

export async function startOtherBoards(boards, version, home, excludeRoot) {
  const entry = resolveVersionLauncherForKeep(home, version);
  for (const board of others(boards, excludeRoot)) {
    if (fs.existsSync(path.join(board.path, "state/hub.down"))) continue;
    const owner = keeperOwner(board.path);
    if (owner && owner.pid !== process.pid) signal(owner.pid, "SIGHUP");
    else {
      if (!entry) throw Error("no launcher for version " + version);
      const savedPort = kept(path.join(board.path, "state", "keeper.json"))?.port;
      const port = (Number.isInteger(board.port) || board.port === null) ? board.port : (Number.isInteger(savedPort) || savedPort === null) ? savedPort : undefined;
      await launch(entry, board.path, home, port);
    }
  }
}
