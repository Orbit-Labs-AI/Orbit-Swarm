import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_FROM, pathsFor } from "../core/paths.mjs";
import {
  advanceTrust, MAKERS, negotiateProtocol, PROTOCOL, readJsonSafe, selectRelease, writeJsonAtomic, yankedInfo
} from "../core/release.mjs";
import { exportBundle, installArchive, releaseSource } from "./bundle.mjs";
import { currentVersion, failure, installation, installationLock } from "./installation.mjs";
import { reconcileUpdate, restore, save, switchGroup, verifyPrevious } from "./switch.mjs";

const validPort = value => Number.isInteger(value) && value >= 0 && value <= 65535 ? value : undefined;

async function boardPort(root, run, options) {
  const saved = validPort(readJsonSafe(path.join(root.path, "state", "keeper.json"))?.port);
  if (saved !== undefined) return saved;
  if (run) {
    try {
      const { knock } = await import("../core/keep-control.mjs");
      const socket = pathsFor({ home: options.home, root: root.path, userHome: options.userHome }).socket;
      const reply = await knock("/api/server", undefined, { socket, signal: AbortSignal.timeout(1000) });
      if (reply?.status === 200) {
        const live = validPort(JSON.parse(reply.text)?.port);
        if (live !== undefined) return live;
      }
    } catch {}
  }
  return validPort(root.port);
}

async function freeze(roots = [], options = {}, schema = null) {
  const { all, isBoardRunning = boardRunning } = options;
  if (roots.length > 1 && !all) {
    const ids = roots.map(r => r.id).join(", ");
    throw failure(`multiple boards share this installation (${ids}); pass --all to update all of them together`, 2);
  }
  const boards = [];
  for (const root of roots) {
    if (!fs.statSync(root.path, { throwIfNoEntry: false })?.isDirectory()) {
      throw failure(`registered board root is inaccessible: ${root.path}`);
    }
    const run = await isBoardRunning(root.path);
    const port = await boardPort(root, run, options);
    boards.push({ ...root, ...(port !== undefined && { port }), run: !!run, ready: null, schema_from: null, schema_to: schema, backup_path: null, crashes: [], watched_ms: 0 });
  }
  return boards;
}

async function boardRunning(root) {
  const { boardActive } = await import("../core/keep.mjs");
  return boardActive(root);
}

async function backupBoard(board, options) {
  const backup = options.backup ?? (await import("../core/backup.mjs")).backup;
  const result = await backup({ root: board.path, why: "update" });
  if (!result?.dir || result.ok === false || result.manifest?.tried?.ok === false ||
      !fs.statSync(result.dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw failure(`backup failed for board ${board.id}`);
  }
  board.backup_path = path.relative(board.path, result.dir);
  return result.dir;
}

async function runTrial(program, snapshot, board, phase, options, reverseProgram) {
  const trial = options.trial ?? (await import("../core/backup.mjs")).trial;
  using copy = fs.mkdtempDisposableSync(path.join(path.dirname(snapshot), ".trial-"));
  fs.cpSync(snapshot, copy.path, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
  const result = await trial(program, copy.path, { board, phase, readinessMs: 20_000, reverseProgram });
  if (!result?.ok) throw failure(result?.error ?? "unknown error");
  if (reverseProgram && !result.reverse?.ok) throw failure("irreversible migration: old program did not verify the upgraded copy");
}

async function trials(paths, change, staging, options) {
  save(paths, change, { state: "backing_up" });
  for (const board of change.boards) await backupBoard(board, options);
  save(paths, change, { state: "trialing" });
  const reverse = change.reversible ? path.join(paths.versions, change.from) : null;
  for (const board of change.boards) {
    try {
      await runTrial(staging, path.resolve(board.path, board.backup_path), board, "forward", options, reverse);
    } catch (error) {
      const why = `trial failed on ${board.id}: ${error.message}`;
      change.bad.push({ version: change.to, at: options.clock.now(), why });
      throw failure(why);
    }
  }
}

function sourceOptions(install, { from, channel, clock, ...options }) {
  return {
    ...options, trust: install, from: from ?? install.from ?? DEFAULT_FROM,
    channel: channel ?? install.channel ?? "stable", now: clock.now()
  };
}

export async function checkRelease(paths, options) {
  const install = installation(paths);
  const source = sourceOptions(install, options);
  if (options.bundle) return exportBundle({ ...source, destDir: options.bundle });
  const { index, warnings } = await releaseSource(source);
  const current = currentVersion(paths);
  const bad = readJsonSafe(paths.updateFile)?.bad;
  const { channel, to, target } = source;
  const picked = selectRelease(index, install, { channel, to, target, currentVersion: current, bad });
  return { ok: true, current, available: picked.version, upToDate: picked.same, channel, warnings, notes_url: picked.release.notes_url };
}

export async function updateSwarm({ clock = Date, ...args } = {}) {
  const options = { ...args, clock };
  const { back, check, bundle, changeId, to, target, startBoards, runningBridges } = options;
  if ([back, check, bundle].filter(Boolean).length > 1) throw failure("--back, --check, and --bundle are mutually exclusive", 2);
  if (back) return rollbackUpdate(options);
  const paths = pathsFor(options);
  if (check || bundle) return checkRelease(paths, options);
  using lock = installationLock(paths);
  const install = installation(paths);
  const previous = await reconcileUpdate(paths, { ...options, resumeBoards: startBoards, trust: install });
  if (changeId && previous?.change === changeId && (!to || previous.to === to)) {
    return { ok: true, idempotent: true, state: previous.state, from: previous.from, to: previous.to, change: changeId };
  }
  if (previous?.state === "watching") {
    throw failure(`an active update watch (${previous.from} -> ${previous.to}) is still in progress`, 5);
  }
  const from = currentVersion(paths);
  if (!from) throw failure("no active version found at current symlink");
  const { bad = [], prior: ignored, ...stable } = previous ?? {};
  const source = sourceOptions(install, options);
  const { channel } = source;
  const change = {
    form: 1, state: "checking", change: changeId ?? "up-" + randomBytes(4).toString("hex"),
    prior: previous ? stable : null, bad, from, to: to ?? null, channel
  };
  writeJsonAtomic(paths.updateFile, change);
  let warnings;
  try {
    const verified = await releaseSource(source);
    const trust = advanceTrust(install, verified);
    writeJsonAtomic(paths.installFile, trust);
    const picked = selectRelease(verified.index, trust, { channel, to, currentVersion: from, target, bad });
    warnings = verified.warnings;
    if (picked.same) {
      restore(paths, change);
      return { ok: true, unchanged: true, version: from, warnings };
    }
    const { version, release } = picked;
    if (release.reversible === false) throw failure(`refusing irreversible release ${version}`, 4);
    for (const bridge of await runningBridges?.() ?? []) {
      const result = negotiateProtocol(release.protocol ?? PROTOCOL, bridge.protocol);
      if (!result.ok) throw failure(`running bridge ${bridge.name}: ${result.error}`, result.exitCode);
    }
    const boards = await freeze(install.roots, options, release.schema);
    const reversible = !yankedInfo(trust.yanked, from)?.stop;
    save(paths, change, { state: "staging", to: version, boards, reversible });
    await installArchive(verified, paths.versions, version, picked.target, {
      ...options,
      stage: staging => save(paths, change, { state: "verifying", staging }),
      trial: dir => trials(paths, change, dir, options)
    });
    delete change.staging;
    change.switched_at = clock.now();
    change.healthy_at = null;
    await switchGroup(paths, change, options, lock);
  } catch (error) {
    if (["checking", "staging", "verifying", "backing_up", "trialing"].includes(change.state)) restore(paths, change);
    throw error;
  }
  return { ok: true, state: change.state, from, to: change.to, change: change.change, warnings };
}

export async function rollbackUpdate(options) {
  const paths = pathsFor(options);
  using lock = installationLock(paths);
  const install = installation(paths);
  const change = readJsonSafe(paths.updateFile);
  if (!change?.from) throw failure("no previous version recorded to roll back to", 3);
  if (change.state === "watching") throw failure("update watch is still active; wait for completion or automatic rollback", 5);
  const version = change.from;
  const withdrawn = yankedInfo(install.yanked, version);
  if (withdrawn?.stop) throw failure(`cannot roll back to stopped version ${version}: ${withdrawn.why}; running version stays untouched`, 4);
  if (change.state !== "committed" || currentVersion(paths) !== change.to) {
    throw failure("the current version and rollback journal disagree; check the installation", 5);
  }
  if (withdrawn && !await options.confirmWithdrawn?.({ version, why: withdrawn.why })) {
    throw failure(`rollback to withdrawn version ${version} (${withdrawn.why}) cancelled; running version stays untouched`, 4);
  }
  const dir = verifyPrevious(paths, install, version, options);
  change.boards = await freeze(install.roots, options);
  for (const board of change.boards) {
    const snapshot = await backupBoard(board, options);
    try {
      await runTrial(dir, snapshot, board, "rollback", options);
    } catch (error) {
      throw failure(`cannot roll back ${board.id} to ${version}: ${error.message}; restore pre-update backup into an empty directory to compare`);
    }
  }
  await switchGroup(paths, change, options, lock, true);
  return { ok: true, state: change.state, version, preservedPostSwitchWrites: true };
}

const DAY_MS = 86_400_000;

export async function maybeAutoCheckUpdates({
  clock = Date, env = process.env, makers = MAKERS, checkFn = checkRelease, ...options
} = {}) {
  if (String(env?.DO_NOT_TRACK ?? "").trim() === "1") return { skipped: true, reason: "do-not-track" };
  if (!makers) return { skipped: true, reason: "self-built" };
  const paths = pathsFor(options);
  const install = installation(paths);
  if (install.autoCheckUpdates !== true) return { skipped: true, reason: "disabled" };
  const now = clock.now();
  const state = readJsonSafe(paths.updateFile) ?? {};
  if (state.lastAutoCheckAt != null && now >= state.lastAutoCheckAt && now - state.lastAutoCheckAt < DAY_MS) {
    return { skipped: true, reason: "checked-recently", lastAutoCheckAt: state.lastAutoCheckAt };
  }
  try {
    const checked = await checkFn(paths, { ...options, clock });
    writeJsonAtomic(paths.updateFile, { ...state, lastAutoCheckAt: now, available: checked.available ?? null, upToDate: Boolean(checked.upToDate) });
    return { skipped: false, ...checked, checkedAt: now };
  } catch (error) {
    writeJsonAtomic(paths.updateFile, { ...state, lastAutoCheckAt: now, lastAutoCheckError: String(error?.message ?? error) });
    return { skipped: true, reason: "error", error: String(error?.message ?? error) };
  }
}
