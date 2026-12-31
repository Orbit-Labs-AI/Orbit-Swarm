/** Process-tree freezing, thawing and clean turn cutting for immediate halts and the red button (S131). */
import { execFileSync } from "node:child_process";
import { alive, UncertainIdentity } from "./identity.mjs";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Snapshot the host process table (portable across macOS and Linux). */
export function processTable() {
  const out = execFileSync("ps", ["-eo", "pid=,ppid=,pgid="], {
    encoding: "utf8",
    timeout: 2500,
    stdio: ["ignore", "pipe", "ignore"]
  });
  const rows = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)/.exec(line);
    if (!m) continue;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]) });
  }
  return rows;
}

/** Collect root PIDs and all descendants (plus process-group members of root group leaders), deepest-first. */
export function collectTree(rootPids, table = processTable()) {
  const byPid = new Map();
  const children = new Map();
  const byGroup = new Map();
  for (const row of table) {
    byPid.set(row.pid, row);
    if (!children.has(row.ppid)) children.set(row.ppid, []);
    children.get(row.ppid).push(row.pid);
    if (!byGroup.has(row.pgid)) byGroup.set(row.pgid, []);
    byGroup.get(row.pgid).push(row.pid);
  }

  const visited = new Set();
  const layers = [];
  const roots = [];
  for (const raw of rootPids) {
    const pid = Number(raw);
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) continue;
    if (!visited.has(pid)) {
      visited.add(pid);
      roots.push(pid);
    }
  }

  let frontier = [...roots];
  while (frontier.length) {
    layers.push(frontier);
    const next = [];
    for (const pid of frontier) {
      for (const child of children.get(pid) ?? []) {
        if (child > 1 && child !== process.pid && !visited.has(child)) {
          visited.add(child);
          next.push(child);
        }
      }
      const entry = byPid.get(pid);
      if (entry && entry.pgid === pid) {
        for (const member of byGroup.get(pid) ?? []) {
          if (member > 1 && member !== process.pid && !visited.has(member)) {
            visited.add(member);
            next.push(member);
          }
        }
      }
    }
    frontier = next;
  }

  const deepestFirst = [];
  for (let i = layers.length - 1; i >= 0; i--) deepestFirst.push(...layers[i]);
  return { all: [...visited], roots, layers, deepestFirst };
}

function verifyTargets(targets) {
  const pids = [];
  for (const item of targets ?? []) {
    if (typeof item === "number") {
      if (Number.isSafeInteger(item) && item > 1 && item !== process.pid) pids.push(item);
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const pid = Number(item.pid);
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) continue;
    if (item.born != null && item.boot != null && item.group != null) {
      try {
        if (!alive(item)) continue;
      } catch (err) {
        if (err instanceof UncertainIdentity) continue;
        throw err;
      }
    }
    pids.push(pid);
  }
  return [...new Set(pids)];
}

function tryKill(pid, sig, killFn) {
  try {
    killFn(pid, sig);
    return true;
  } catch (err) {
    if (err.code === "ESRCH" || err.code === "EPERM") return false;
    throw err;
  }
}

/**
 * Freeze whole process trees with SIGSTOP using double-scan (S/human.md §4.11):
 * reads the process table, sends SIGSTOP, reads again to catch any children born in between.
 */
export function freeze(targets, { maxPasses = 3, tableFn = processTable, killFn = process.kill } = {}) {
  const roots = verifyTargets(targets);
  if (!roots.length) return { frozen: [], bornBetween: [], roots: [], passes: 0 };

  const stopped = new Set();
  const bornBetween = [];
  let passes = 0;

  for (let pass = 0; pass < maxPasses; pass++) {
    passes++;
    const tree = collectTree(roots, tableFn());
    let newlyStopped = 0;
    for (const pid of tree.all) {
      if (stopped.has(pid)) continue;
      if (tryKill(pid, "SIGSTOP", killFn)) {
        stopped.add(pid);
        newlyStopped++;
        if (pass > 0) bornBetween.push(pid);
      }
    }
    // Always perform at least two scans so children spawned during pass 1 are caught.
    if (pass >= 1 && newlyStopped === 0) break;
  }

  return { frozen: [...stopped], bornBetween, roots, passes };
}

/** Resume frozen process trees with SIGCONT. */
export function thaw(targets, { tableFn = processTable, killFn = process.kill } = {}) {
  const roots = verifyTargets(targets);
  if (!roots.length) return { thawed: [] };
  const tree = collectTree(roots, tableFn());
  const thawed = [];
  for (const pid of tree.all) {
    if (tryKill(pid, "SIGCONT", killFn)) thawed.push(pid);
  }
  return { thawed };
}

/**
 * Cleanly cut frozen turns after freezeFor (S/human.md §4.11):
 * send SIGTERM + SIGCONT to child tool processes first, then roots; after graceMs send SIGKILL + SIGCONT.
 */
export async function cutFrozen(targets, {
  graceMs = 2000, pollMs = 40, tableFn = processTable, killFn = process.kill, sleepFn = sleep
} = {}) {
  const roots = verifyTargets(targets);
  if (!roots.length) return { signaled: [], killed: [], remaining: [] };

  const tree = collectTree(roots, tableFn());
  const signaled = [];
  for (const pid of tree.deepestFirst) {
    const sentTerm = tryKill(pid, "SIGTERM", killFn);
    tryKill(pid, "SIGCONT", killFn);
    if (sentTerm) signaled.push(pid);
  }

  const deadline = performance.now() + Math.max(0, graceMs);
  const isAlive = pid => tryKill(pid, 0, killFn);
  let remaining = signaled.filter(isAlive);
  while (remaining.length && performance.now() < deadline) {
    await sleepFn(Math.min(pollMs, Math.max(1, deadline - performance.now())));
    remaining = remaining.filter(isAlive);
  }

  const killed = [];
  for (const pid of remaining) {
    if (tryKill(pid, "SIGKILL", killFn)) {
      tryKill(pid, "SIGCONT", killFn);
      killed.push(pid);
    }
  }
  if (killed.length) await sleepFn(20);
  const still = remaining.filter(isAlive);
  return { signaled, killed, remaining: still };
}

/**
 * Verify a shift belongs to a hub-managed agent and is neither owner-initiated nor actively visited.
 */
export function isManagedShift(shift, session) {
  if (!shift || shift.ended != null) return false;
  if (!Number.isSafeInteger(shift.pid) || shift.pid <= 1 || shift.pid === process.pid) return false;
  if (shift.kind === "visit" || shift.state === "visiting") return false;
  if (!session) return false;
  if (session.origin !== "hub") return false;
  if (session.state === "visited" || session.ended != null) return false;
  if (shift.born != null && shift.boot != null && shift.group != null) {
    try {
      if (!alive(shift)) return false;
    } catch (err) {
      if (err instanceof UncertainIdentity) return false;
      throw err;
    }
  }
  return true;
}

/**
 * Freeze all managed local shift process trees matching optional filter,
 * skipping owner-initiated and actively visited sessions (S/human.md §4.11 & S131).
 */
export function freezeManagedShifts(hub, { filter, freezeFn = freeze } = {}) {
  const hasShift = hub.store?.value?.("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'shift'");
  const shifts = hasShift
    ? hub.store.all("SELECT * FROM shift WHERE ended IS NULL AND pid IS NOT NULL")
    : [];
  const targets = [];
  const skipped = [];
  let working = 0;

  for (const row of shifts) {
    const session = hub.tables.session?.get(row.session);
    if (!isManagedShift(row, session)) {
      skipped.push({ session: row.session, pid: row.pid, reason: session?.state === "visited" || row.kind === "visit" ? "visited" : "unmanaged" });
      continue;
    }
    if (filter && !filter(row, session)) {
      working++;
      continue;
    }
    targets.push(row.born != null && row.boot != null && row.group != null
      ? { pid: row.pid, born: row.born, boot: row.boot, group: row.group, session: row.session }
      : row.pid);
  }

  const res = targets.length ? freezeFn(targets) : { frozen: [], bornBetween: [], roots: [], passes: 0 };
  return {
    working,
    frozen: targets.length,
    pids: res.frozen,
    roots: res.roots,
    bornBetween: res.bornBetween,
    skipped
  };
}
