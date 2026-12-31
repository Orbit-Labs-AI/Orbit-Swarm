import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { alive as claimAlive, signal as signalClaim } from "../host/identity.mjs";
import { stop as stopHost } from "../host/process.mjs";

function lockHeld(file) {
  if (!fs.existsSync(file)) return false;
  try {
    using db = new DatabaseSync(file, { readOnly: true, timeout: 0 });
    db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get();
    return false;
  } catch (error) {
    return [5, 6].includes(error.errcode & 255);
  }
}

const cleanups = new Set();
let armed = false;

function runAll() {
  for (const fn of [...cleanups]) {
    cleanups.delete(fn);
    try { fn(); } catch {}
  }
}

function arm() {
  if (armed) return;
  armed = true;
  process.on("exit", runAll);
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    process.on(sig, () => {
      runAll();
      process.exit(code);
    });
  }
}

function killProcessSync(target, group = true) {
  if (!target) return;
  if (typeof target === "object" && target.born != null && target.boot) {
    try { signalClaim(target, "SIGCONT"); } catch {}
    try { signalClaim(target, "SIGKILL"); } catch {}
    return;
  }
  const pid = typeof target === "number" ? target : target.pid;
  const pgid = typeof target === "object" && target.group ? target.group : pid;
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  if (group && pgid > 1) {
    try { process.kill(-pgid, "SIGCONT"); } catch {}
    try { process.kill(-pgid, "SIGKILL"); } catch {}
  }
  try { process.kill(pid, "SIGCONT"); } catch {}
  try { process.kill(pid, "SIGKILL"); } catch {}
}

function stopBoardHere(root) {
  const state = path.join(root, "state");
  try {
    const info = JSON.parse(fs.readFileSync(path.join(state, "keeper.json"), "utf8"));
    const canonical = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
    const foreign = info?.root && canonical(info.root) !== canonical(root);
    if (foreign) return;
    const keeperOk = lockHeld(path.join(state, "keeper.lock"));
    const hubOk = keeperOk || lockHeld(path.join(state, "hub.lock"));
    for (const [id, ok] of [[info.pid, keeperOk], [info.hub, hubOk]]) {
      if (ok && Number.isSafeInteger(id) && id > 1 && id !== process.pid) {
        try { process.kill(id, "SIGKILL"); } catch {}
      }
    }
  } catch {}
  const dbPath = path.join(state, "board.db");
  if (!fs.existsSync(dbPath)) return;
  try {
    using db = new DatabaseSync(dbPath, { readOnly: true });
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='file_mark'").get()) {
      const saved = db.prepare("SELECT mark FROM file_mark WHERE id=1").get()?.mark;
      if (saved) {
        const mark = JSON.parse(saved);
        const st = fs.statSync(dbPath, { bigint: true });
        if (mark.volume !== String(st.dev) || mark.inode !== String(st.ino) || mark.birth !== String(st.birthtimeNs)) return;
      }
    }
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='shift'").get()) return;
    const rows = db.prepare('SELECT session,n,pid,born,boot,"group" FROM shift WHERE ended IS NULL AND kind=\'program\' AND pid IS NOT NULL').all();
    for (const row of rows) {
      if (claimAlive(row)) try { signalClaim(row, "SIGKILL"); } catch {}
    }
  } catch {}
}

export function onCleanup(syncFn, t, asyncFn) {
  arm();
  let done = false;
  const finishSync = () => {
    if (done) return;
    done = true;
    cleanups.delete(finishSync);
    syncFn();
  };
  cleanups.add(finishSync);
  if (t?.after) {
    t.after(async () => {
      if (done) return;
      done = true;
      cleanups.delete(finishSync);
      if (asyncFn) {
        try { await asyncFn(); return; } catch {}
      }
      syncFn();
    });
  }
  return () => {
    done = true;
    cleanups.delete(finishSync);
  };
}

export function trackFolder(dir, t) {
  return onCleanup(() => fs.rmSync(dir, { recursive: true, force: true }), t);
}

export function trackProcess(target, t, { folder, group = true } = {}) {
  const isClaim = target && typeof target === "object" && target.born != null && target.boot;
  return onCleanup(
    () => killProcessSync(target, group),
    t,
    isClaim ? () => stopHost(folder, target) : undefined
  );
}

export function trackBoard(board, t, { remove = true } = {}) {
  const syncStop = () => {
    if (board?.root) stopBoardHere(board.root);
    if (remove && board?.dir) fs.rmSync(board.dir, { recursive: true, force: true });
  };
  return onCleanup(syncStop, t, board?.stop ? () => board.stop() : undefined);
}
