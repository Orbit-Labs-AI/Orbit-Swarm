import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { shiftFolderPath } from "../core/shift-folder.mjs";

export { shiftFolderPath };

export const SHIFT_DIR_RE = /^swarm-shift-[a-f0-9]{32}$/;
export const SHIFT_OWNER_FILE = ".owner.json";
export const DEFAULT_LEGACY_GRACE_MS = 60_000;


function canonical(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === "EPERM"; }
}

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

function readJsonSmall(file, maxBytes = 8192) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile() || st.size > maxBytes) return null;
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) return null;
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function withReadOnlyDb(dbFile, fn) {
  const wal = dbFile + "-wal";
  const walSize = fs.statSync(wal, { throwIfNoEntry: false })?.size ?? 0;
  let tmp = null;
  let target = pathToFileURL(dbFile).href + "?mode=ro&immutable=1";
  try {
    if (walSize > 0) {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-ro-"));
      target = path.join(tmp, path.basename(dbFile));
      fs.copyFileSync(dbFile, target);
      fs.copyFileSync(wal, target + "-wal");
    }
    using db = new DatabaseSync(target, { readOnly: true, timeout: 0 });
    return fn(db);
  } finally {
    if (tmp) try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

function isCopiedBoard(root, stateDir, dbFile) {
  const keeper = readJsonSmall(path.join(stateDir, "keeper.json"), 65536);
  if (keeper?.root && canonical(keeper.root) !== canonical(root)) return true;
  if (keeper?.lock) {
    const lockSt = fs.statSync(path.join(stateDir, "keeper.lock"), { throwIfNoEntry: false, bigint: true });
    if (lockSt && (String(lockSt.dev) !== keeper.lock.dev || String(lockSt.ino) !== keeper.lock.ino)) return true;
  }
  if (!dbFile || !fs.existsSync(dbFile)) return false;
  try {
    return withReadOnlyDb(dbFile, db => {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='file_mark'").get()) return false;
      const saved = db.prepare("SELECT mark FROM file_mark WHERE id=1").get()?.mark;
      if (!saved) return false;
      const mark = JSON.parse(saved);
      const st = fs.statSync(dbFile, { bigint: true });
      return mark.volume !== String(st.dev) || mark.inode !== String(st.ino) || mark.birth !== String(st.birthtimeNs);
    });
  } catch { return false; }
}

function isOtherBoardLive(meta, bootId) {
  if (!meta) return false;
  if (meta.pid && meta.boot && bootId && meta.boot === bootId && pidAlive(meta.pid)) return true;
  if (meta.root && fs.existsSync(meta.root)) {
    const state = path.join(meta.root, "state");
    if (lockHeld(path.join(state, "keeper.lock")) || lockHeld(path.join(state, "hub.lock"))) return true;
  }
  return false;
}

export function writeShiftOwner(folder, meta) {
  const payload = {
    form: 1,
    board: meta.board ?? null,
    root: meta.root ? canonical(meta.root) : null,
    state: meta.state ? canonical(meta.state) : null,
    session: meta.session,
    n: meta.n,
    lease: meta.lease ?? null,
    key: meta.key ?? null,
    began: meta.began ?? null,
    pid: meta.pid ?? process.pid,
    boot: meta.boot ?? null,
    at: meta.at ?? Date.now()
  };
  const file = path.join(folder, SHIFT_OWNER_FILE);
  const tmp = file + ".tmp." + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(payload) + "\n", { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, file);
  return payload;
}

export function readShiftOwner(folder) {
  const parsed = readJsonSmall(path.join(folder, SHIFT_OWNER_FILE));
  if (!parsed || parsed.form !== 1 || typeof parsed.session !== "string" || !Number.isSafeInteger(parsed.n)) return null;
  return parsed;
}

function parseBoardId(raw) {
  if (raw == null) return null;
  try { return JSON.parse(raw); } catch { return String(raw); }
}

function queryBoardShifts({ db, stateDir, board, includeUnspawned }) {
  const openNames = new Set(), endedNames = new Set();
  const openKeys = new Set(), endedKeys = new Set();
  const stateDirs = [...new Set([stateDir, canonical(stateDir)])];
  let boardId = board ?? null;

  const populate = (getSetting, listShifts) => {
    if (!boardId) boardId = parseBoardId(getSetting());
    for (const s of listShifts()) {
      const shiftKey = s.session + "/" + s.n;
      const isOpen = s.ended == null && !(includeUnspawned && s.pid == null);
      if (isOpen) openKeys.add(shiftKey);
      else if (s.ended != null) endedKeys.add(shiftKey);
      if (!boardId || !s.lease || String(s.lease).startsWith("play/")) continue;
      for (const sd of stateDirs) {
        try {
          const folder = shiftFolderPath(boardId, sd, { session: { name: s.session }, shift: s, lease: s.lease });
          const name = path.basename(folder);
          if (isOpen) openNames.add(name);
          else if (s.ended != null) endedNames.add(name);
        } catch {}
      }
    }
  };

  if (db) {
    try {
      const hasShift = typeof db.value === "function"
        ? db.value("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='shift'")
        : db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='shift'").get();
      if (hasShift) {
        populate(
          () => typeof db.value === "function"
            ? db.value("SELECT value FROM setting WHERE name='board.id'")
            : db.prepare("SELECT value FROM setting WHERE name='board.id'").get()?.value,
          () => typeof db.all === "function"
            ? db.all("SELECT session,n,key,began,lease,pid,ended FROM shift")
            : db.prepare("SELECT session,n,key,began,lease,pid,ended FROM shift").all()
        );
      }
    } catch {}
    return { boardId, openNames, endedNames, openKeys, endedKeys };
  }

  const dbFile = path.join(stateDir, "board.db");
  if (!fs.existsSync(dbFile)) return { boardId, openNames, endedNames, openKeys, endedKeys };
  try {
    withReadOnlyDb(dbFile, ro => {
      if (!ro.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='shift'").get()) return;
      populate(
        () => ro.prepare("SELECT value FROM setting WHERE name='board.id'").get()?.value,
        () => ro.prepare("SELECT session,n,key,began,lease,pid,ended FROM shift").all()
      );
    });
  } catch {}
  return { boardId, openNames, endedNames, openKeys, endedKeys };
}

function collectCandidates(root, stateDir, sharedDirs) {
  const dirs = [];
  const seenDirs = new Set();
  const addRoot = (dir, shared) => {
    if (!dir || !fs.existsSync(dir)) return;
    const real = canonical(dir);
    if (seenDirs.has(real)) return;
    seenDirs.add(real);
    dirs.push({ dir: real, shared });
  };
  if (root) addRoot(path.join(root, "tmp"), false);
  if (stateDir) addRoot(stateDir, false);
  const sharedList = sharedDirs ?? (process.platform === "darwin" ? ["/private/tmp"] : []);
  for (const dir of sharedList) addRoot(dir, true);

  const candidates = [];
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  for (const { dir, shared } of dirs) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { continue; }
    for (const entry of entries) {
      if (!SHIFT_DIR_RE.test(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const st = fs.lstatSync(full, { throwIfNoEntry: false });
      if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
      if (uid != null && st.uid !== uid) continue;
      candidates.push({ name: entry.name, path: full, shared, mtimeMs: st.mtimeMs });
    }
  }
  return candidates;
}

function normalizeActive(activeFolders) {
  const names = new Set(), paths = new Set();
  if (!activeFolders) return { names, paths };
  for (const item of activeFolders) {
    if (!item) continue;
    paths.add(item);
    paths.add(canonical(item));
    names.add(path.basename(item));
  }
  return { names, paths };
}

let identityModPromise = null;
async function loadIdentity() {
  return identityModPromise ??= import("./identity.mjs");
}

function classifyCandidates(candidates, {
  root, stateDir, db, board, activeFolders, occupied, bootId,
  now = Date.now(), graceMs = DEFAULT_LEGACY_GRACE_MS,
  includeOpen = false, includeUnspawned = false, includeForeignDead = true, includeLegacy = true
}) {
  const canonRoot = root ? canonical(root) : null;
  const canonState = stateDir ? canonical(stateDir) : null;
  const { boardId, openNames, endedNames, openKeys, endedKeys } = queryBoardShifts({ db, stateDir, board, includeUnspawned });
  const activeSet = normalizeActive(activeFolders);
  const occ = occupied instanceof Set ? occupied : new Set(occupied ?? []);

  const stale = [], active = [], skipped = [];
  for (const c of candidates) {
    if (occ.has(c.name)) {
      active.push({ ...c, reason: "occupied" });
      continue;
    }
    if (activeSet.names.has(c.name) || activeSet.paths.has(c.path)) {
      active.push({ ...c, reason: "in-flight" });
      continue;
    }
    if (!includeOpen && openNames.has(c.name)) {
      active.push({ ...c, reason: "open" });
      continue;
    }
    const meta = readShiftOwner(c.path);
    const matchesThisBoard = Boolean(
      endedNames.has(c.name)
      || openNames.has(c.name)
      || !c.shared
      || (meta && (
        (boardId && meta.board === boardId)
        || (canonState && meta.state === canonState)
        || (canonRoot && meta.root === canonRoot)
      ))
    );
    if (matchesThisBoard) {
      const shiftKey = meta ? meta.session + "/" + meta.n : null;
      if (!includeOpen && shiftKey && openKeys.has(shiftKey)) {
        active.push({ ...c, reason: "open", owned: true });
        continue;
      }
      if (endedNames.has(c.name) || (shiftKey && endedKeys.has(shiftKey))) {
        stale.push({ ...c, reason: "ended", owned: true });
        continue;
      }
      if (includeOpen && (openNames.has(c.name) || (shiftKey && openKeys.has(shiftKey)))) {
        stale.push({ ...c, reason: "stopped", owned: true });
        continue;
      }
      // Folder belongs to this board (private dir or matching .owner.json) but session/shift is not known as open.
      // If another live hub process created it seconds ago while offline doctor runs, respect graceMs.
      if (!includeOpen && meta && meta.pid && meta.pid !== process.pid && meta.boot && bootId &&
          meta.boot === bootId && pidAlive(meta.pid) && now - c.mtimeMs < graceMs) {
        skipped.push({ ...c, reason: "recent", owned: true });
        continue;
      }
      stale.push({ ...c, reason: "unknown", owned: true });
      continue;
    }

    // Shared folder not owned by this board.
    if (meta) {
      if (!includeForeignDead) {
        skipped.push({ ...c, reason: "other-board", owned: false });
        continue;
      }
      if (isOtherBoardLive(meta, bootId)) {
        active.push({ ...c, reason: "other-board-active", owned: false });
        continue;
      }
      if (meta.root && fs.existsSync(meta.root) && now - c.mtimeMs < graceMs) {
        skipped.push({ ...c, reason: "recent", owned: false });
        continue;
      }
      stale.push({ ...c, reason: "orphaned", owned: false });
      continue;
    }

    // Legacy shared folder without .owner.json and unknown to this board.
    if (!includeLegacy) {
      skipped.push({ ...c, reason: "legacy-excluded", owned: false });
      continue;
    }
    if (now - c.mtimeMs < graceMs) {
      skipped.push({ ...c, reason: "recent", owned: false });
      continue;
    }
    stale.push({ ...c, reason: "legacy", owned: false });
  }
  return { copied: false, stale, active, skipped };
}

function resolveOptions(options = {}) {
  const stateDir = options.stateDir ?? (options.root ? path.join(options.root, "state") : null);
  const root = options.root ?? (stateDir ? path.dirname(stateDir) : null);
  return { ...options, root, stateDir };
}

/** Read-only inspection of shift folders for a board (and optionally shared /private/tmp). */
export async function inspectShiftFolders(rawOptions = {}) {
  const opts = resolveOptions(rawOptions);
  const { root, stateDir, db, sharedDirs } = opts;
  if (!db && root && stateDir && isCopiedBoard(root, stateDir, path.join(stateDir, "board.db"))) {
    return { copied: true, stale: [], active: [], skipped: [] };
  }
  const candidates = collectCandidates(root, stateDir, sharedDirs);
  if (!candidates.length) return { copied: false, stale: [], active: [], skipped: [] };
  let { occupied, bootId } = opts;
  if (occupied === undefined || bootId === undefined) {
    try {
      const id = await loadIdentity();
      if (occupied === undefined) occupied = id.occupiedShiftFolders();
      if (bootId === undefined) bootId = id.bootID();
    } catch {
      if (occupied === undefined) occupied = new Set();
      if (bootId === undefined) bootId = null;
    }
  }
  return classifyCandidates(candidates, { ...opts, occupied, bootId });
}

function canDeleteShiftDir(folder) {
  const st = fs.lstatSync(folder, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return false;
  if (!SHIFT_DIR_RE.test(path.basename(folder))) return false;
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) return false;
  return true;
}

/** Async sweep of stale unoccupied shift folders, with optional maxRemove / budgetMs caps for fast startup. */
export async function sweepShiftFolders(rawOptions = {}) {
  const { maxRemove = Infinity, budgetMs = Infinity, yieldEvery = 50, shouldStop } = rawOptions;
  const inspected = await inspectShiftFolders(rawOptions);
  if (inspected.copied || !inspected.stale.length) {
    return { copied: inspected.copied, removed: [], remaining: 0, active: inspected.active.length, more: false };
  }
  const removed = [];
  const started = performance.now();
  let attempted = 0;
  for (const item of inspected.stale) {
    if (shouldStop?.()) break;
    if (attempted >= maxRemove || (Number.isFinite(budgetMs) && performance.now() - started >= budgetMs)) break;
    attempted++;
    if (!canDeleteShiftDir(item.path)) continue;
    try {
      await fs.promises.rm(item.path, { recursive: true, force: true });
      removed.push(item.path);
    } catch {}
    if (yieldEvery > 0 && attempted % yieldEvery === 0) {
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  const remaining = inspected.stale.length - attempted;
  return { copied: false, removed, remaining, active: inspected.active.length, more: remaining > 0 };
}

/** Synchronous sweep for down --agents, stopBoardSync, and uninstall. Caller may supply occupied/bootId to avoid FFI. */
export function sweepShiftFoldersSync(rawOptions = {}) {
  const opts = resolveOptions(rawOptions);
  const { root, stateDir, db, sharedDirs } = opts;
  if (!db && root && stateDir && isCopiedBoard(root, stateDir, path.join(stateDir, "board.db"))) {
    return { copied: true, removed: [], remaining: 0, active: 0, more: false };
  }
  const candidates = collectCandidates(root, stateDir, sharedDirs);
  if (!candidates.length) return { copied: false, removed: [], remaining: 0, active: 0, more: false };
  const inspected = classifyCandidates(candidates, opts);
  const removed = [];
  for (const item of inspected.stale) {
    if (!canDeleteShiftDir(item.path)) continue;
    try {
      fs.rmSync(item.path, { recursive: true, force: true });
      removed.push(item.path);
    } catch {}
  }
  return { copied: false, removed, remaining: 0, active: inspected.active.length, more: false };
}
