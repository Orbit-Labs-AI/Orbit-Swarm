import fs from "node:fs";
import path from "node:path";
import { problemOf } from "../core/answer.mjs";
import { DEFAULT_FROM, pathsFor } from "../core/paths.mjs";
import { processLock, readJsonSafe, writeJsonAtomic } from "../core/release.mjs";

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
