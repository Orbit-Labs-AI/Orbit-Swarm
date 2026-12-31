import fs from "node:fs";
import path from "node:path";
import { problemOf } from "./answer.mjs";
import { DEFAULT_FROM, pathsFor } from "./paths.mjs";
import {
  atomicSwapSymlink, currentTarget, effectiveTrustedKeys, processLock, readJsonSafe,
  verifyManifestTree, writeJsonAtomic, yankedInfo
} from "./release.mjs";
import { keeperOwner, quiesceOtherBoards, resolveVersionLauncherForKeep, startOtherBoards } from "./keep-control.mjs";

const CODE_BY_EXIT = { 2: "usage", 3: "missing", 4: "right", 5: "state", 6: "much", 7: "away", 8: "old", 9: "broken" };
export const failure = (message, exitCode = 1, code) =>
  Object.assign(problemOf(code ?? CODE_BY_EXIT[exitCode] ?? "usage", message), { exitCode });

export function installationLock(paths, { report = false } = {}) {
  const release = processLock(paths.updateLock);
  if (!release && !report) throw failure("another installation operation holds the lock", 5);
  return release && { release, [Symbol.dispose]: release };
}

export const currentVersion = paths => fs.lstatSync(paths.current, { throwIfNoEntry: false })?.isSymbolicLink()
  ? path.basename(fs.readlinkSync(paths.current)) : null;

export function installation(paths, now = Date.now()) {
  return readJsonSafe(paths.installFile) ?? {
    form: 1, installed_at: new Date(now).toISOString(), method: "local", channel: "stable",
    from: DEFAULT_FROM, pi_version: null, bin_link: null, completions: [], roots: [],
    key_epoch: 1, published_at: null, index_sha256: null, min_version: "0.1.0", yanked: []
  };
}

export function requireIdle(paths, action) {
  const update = readJsonSafe(paths.updateFile);
  if (update && !["idle", "committed", "rolled_back"].includes(update.state)) {
    throw failure(`cannot ${action} while update is in state ${update.state}`, 5);
  }
  return update;
}

export function canonicalPath(p) {
  let cur = path.resolve(p);
  const tail = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(p);
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  return path.join(fs.realpathSync(cur), ...tail);
}

export function registerRoot({ home, root, userHome, id, serviceMode = "off", port }) {
  const paths = pathsFor({ home, root, userHome });
  using lock = installationLock(paths);
  const install = installation(paths);
  const roots = install.roots ??= [];
  const canon = canonicalPath(paths.root);
  const validPort = Number.isInteger(port) && port >= 0 && port <= 65535 ? port : undefined;
  const existing = roots.find(r => canonicalPath(r.path) === canon);
  if (existing) {
    if (validPort !== undefined && existing.port !== validPort) {
      existing.port = validPort;
      writeJsonAtomic(paths.installFile, install);
    }
    return existing;
  }
  requireIdle(paths, "register a new board");
  const name = path.basename(canon);
  const base = id ?? (name === "data" ? "work" : name.replace(/[^a-z0-9_-]/gi, "-") || "board");
  let chosen = base;
  for (let n = 2; roots.some(r => r.id === chosen); n++) chosen = `${base}-${n}`;
  const record = { id: chosen, path: canon, service_mode: serviceMode, ...(validPort !== undefined && { port: validPort }) };
  roots.push(record);
  writeJsonAtomic(paths.installFile, install);
  return record;
}

const watchMs = 10 * 60_000;
const running = change => change.boards.filter(board => board.run);
const keeper = board => readJsonSafe(path.join(board.path, "state", "keeper.json"));

export function save(paths, change, patch) {
  Object.assign(change, patch);
  writeJsonAtomic(paths.updateFile, change);
  return change;
}

export function restore(paths, change) {
  const state = change.prior ? { ...change.prior, prior: null } : { form: 1, state: "idle" };
  return save(paths, state, { bad: change.bad ?? [] });
}

export function verifyPrevious(paths, install, version, { embeddedKeys, target = currentTarget() }) {
  const dir = path.join(paths.versions, version);
  if (!fs.existsSync(dir)) throw failure(`previous version tree ${version} is not installed locally`, 3);
  verifyManifestTree(dir, {
    trustedKeys: effectiveTrustedKeys(install, embeddedKeys), expectedVersion: version, expectedTarget: target
  });
  return dir;
}

async function controls(paths, change, version, { startBoards, quiesceBoards }) {
  const boards = running(change);
  if (!boards.length) return {};
  if (startBoards === null || quiesceBoards === null) {
    throw failure("refusing to switch running boards without quiesce/restart controls", 5);
  }
  if (!startBoards || !quiesceBoards) {
    const self = boards.find(board => keeperOwner(board.path)?.pid === process.pid)?.path;
    if (!startBoards && !resolveVersionLauncherForKeep(paths.home, version)) {
      throw failure(`cannot restart running boards on ${version}: missing launcher`, 5);
    }
    startBoards ??= (list, ver) => startOtherBoards(list, ver, paths.home, self);
    quiesceBoards ??= list => quiesceOtherBoards(list, self);
  }
  return {
    async stop() {
      const ack = await quiesceBoards(boards);
      if (!ack?.ok) throw failure(`quiesce failed before switch: ${ack?.error ?? "missing acknowledgement"}`, 5);
    },
    start: () => startBoards(boards, version)
  };
}

function switched(paths, change, { clock }, rollback) {
  const now = clock?.now() ?? Date.now();
  if (rollback) return save(paths, change, { state: "rolled_back", rolled_back_at: now });
  if (!running(change).length) return save(paths, change, { state: "committed", healthy_at: now, prior: null });
  return save(paths, change, {
    state: "watching", watch_started_monotonic: clock?.monotonicNow?.() ?? performance.now(), writes_open: false
  });
}

// Intent precedes both quiescence and rename. No keeper may have to wait on its own update lock.
export async function switchGroup(paths, change, options, lock, rollback = false) {
  const version = rollback ? change.from : change.to;
  const { stop, start } = await controls(paths, change, version, options);
  save(paths, change, { state: rollback ? "rolling_back" : "switching" });
  try {
    await stop?.();
  } catch (error) {
    if (!rollback && change.reversible) {
      const previous = await controls(paths, change, change.from, options);
      await previous.start?.();
      restore(paths, change);
    }
    throw error;
  }
  atomicSwapSymlink(paths.current, path.join("versions", version));
  switched(paths, change, options, rollback);
  lock.release();
  await start?.();
}

export async function reconcileUpdate(paths, {
  resumeBoards, currentVersion: current = currentVersion(paths), trust = installation(paths), ...options
} = {}) {
  const change = readJsonSafe(paths.updateFile);
  if (!change) return null;
  const { state, from, to, staging } = change;
  if (["checking", "staging", "verifying", "backing_up", "trialing"].includes(state)) {
    if (/^\.new-[a-zA-Z0-9]{6}$/.test(staging)) {
      fs.rmSync(path.join(paths.versions, staging), { recursive: true, force: true });
    }
    return restore(paths, change);
  }
  const rollback = state === "rolling_back";
  if (!rollback && state !== "switching") return change;
  if (current !== from && current !== to) {
    throw failure(`current symlink points to unexpected version ${current} during interrupted ${state}; diagnose manually`, 5);
  }
  const version = rollback ? from : current;
  const withdrawal = yankedInfo(trust.yanked, version);
  if (withdrawal?.stop) return save(paths, change, { state: "blocked", reason: withdrawal.why });
  if (rollback) verifyPrevious(paths, trust, version, options);
  const { start, stop } = await controls(paths, change, version, { ...options, startBoards: resumeBoards });
  if (rollback && current === to) {
    await stop?.();
    atomicSwapSymlink(paths.current, path.join("versions", from));
  }
  const result = !rollback && current === from ? restore(paths, change) : switched(paths, change, options, rollback);
  await start?.();
  return result;
}

function watching(paths, { change, boardId }) {
  const update = readJsonSafe(paths.updateFile);
  if (update?.state !== "watching" || update.change !== change) return {};
  const boards = running(update);
  return { update, boards, board: boards.find(item => item.id === boardId) };
}

function readyOnDisk(board) {
  const info = keeper(board);
  if (!info?.ready || info.hub !== board.ready.pid || !Number.isSafeInteger(info.hub) || info.hub < 2) return false;
  try { process.kill(info.hub, 0); return true; }
  catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

function report(options, ready) {
  const paths = pathsFor(options);
  using lock = installationLock(paths, { report: true });
  if (!lock) return { ok: false, busy: true };
  const { update, board, boards } = watching(paths, options);
  if (!board) return { ok: true, ignored: true };
  const { pid, born, deltaMonotonicMs, clock, isReady = readyOnDisk } = options;
  if (ready) {
    board.ready = { pid, born };
    update.writes_open = boards.every(item => item.ready?.pid && isReady(item));
  } else if (deltaMonotonicMs > 0 && board.ready?.pid) {
    board.watched_ms = (board.watched_ms ?? 0) + deltaMonotonicMs;
    if (update.writes_open && boards.every(item => item.ready && item.watched_ms >= watchMs)) {
      Object.assign(update, { state: "committed", healthy_at: clock?.now() ?? Date.now(), prior: null });
    }
  }
  writeJsonAtomic(paths.updateFile, update);
  return ready ? { ok: true, writesOpen: update.writes_open } :
    { ok: true, state: update.state, watched_ms: board.watched_ms };
}

export const reportHubReady = options => report(options, true);
export const reportWatchProgress = options => report(options, false);

export async function reportWatchFailure(options) {
  const paths = pathsFor(options);
  using lock = installationLock(paths, { report: true });
  if (!lock) return { ok: false, busy: true };
  const { update, board, boards } = watching(paths, options);
  if (!board) return { ok: true, ignored: true };
  const { monotonicMs, kind = "crash", reason = "hub crashed", clock } = options;
  board.ready = null;
  update.writes_open = false;
  if (kind === "crash") {
    board.crashes = [...(board.crashes ?? []), monotonicMs].filter(t => monotonicMs - t <= watchMs);
    if (board.crashes.length < 3) {
      writeJsonAtomic(paths.updateFile, update);
      return { ok: true, state: "watching", crashes: board.crashes.length };
    }
  }
  (update.bad ??= []).push({ version: update.to, at: clock?.now() ?? Date.now(), why: `${board.id}: ${reason}` });
  const install = installation(paths);
  const withdrawn = yankedInfo(install.yanked, update.from);
  if (withdrawn?.stop) {
    const reason = `cannot roll back to stopped version ${update.from}: ${withdrawn.why}`;
    save(paths, update, { state: "blocked", reason });
    const stop = options.quiesceBoards ?? quiesceOtherBoards;
    const ack = await stop(boards);
    if (!ack?.ok) throw failure(ack?.error ?? "missing quiesce acknowledgement", 5);
    return { ok: true, state: "blocked", reason };
  }
  verifyPrevious(paths, install, update.from, options);
  if (withdrawn) update.notice = `rolled back to withdrawn version ${update.from} (${withdrawn.why}); upgrade to a fixed release`;
  await switchGroup(paths, update, options, lock, true);
  return { ok: true, state: "rolled_back", to: update.from, notice: update.notice ?? null };
}
