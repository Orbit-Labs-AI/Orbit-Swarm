import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { boardActive } from "../core/keep-control.mjs";
import { pathsFor } from "../core/paths.mjs";
import { sweepShiftFolders } from "../host/shift-folder.mjs";
import { readJsonSafe, sha256File, writeJsonAtomic } from "../core/release.mjs";
import { canonicalPath, failure, installationLock, requireIdle } from "./installation.mjs";
import { entries, releaseNames, removals, removeData, removeRelease, size, stat } from "./inventory.mjs";

function running(root) {
  return boardActive(root);
}

function auditGit(root) {
  const problems = [];
  function check(cwd, bare) {
    const git = (...args) => execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000
    }).trim();
    const report = why => problems.push(`${cwd}: ${why}`);
    try {
      if (!bare && git("status", "--porcelain")) report("uncommitted or untracked files");
      const refs = git("for-each-ref", "--format=%(refname) %(upstream)", "refs/heads");
      if (!bare && refs && refs.split("\n").some(line => !line.trim().includes(" "))) report("branch has no upstream");
      const revisions = bare ? ["--branches"] : ["HEAD", "--branches"];
      if (git("rev-list", "--max-count=1", ...revisions, "--not", "--remotes")) report("commits without a remote copy");
    } catch (error) { report("could not verify git work: " + error.message); }
  }
  for (const [dir, bare] of [["wt", false], ["places", false], ["state/repos", true]]) {
    const parent = path.join(root, dir);
    for (const item of entries(parent)) {
      const cwd = path.join(parent, item.name);
      if (item.isDirectory() && (bare || stat(path.join(cwd, ".git")))) check(cwd, bare);
    }
  }
  return problems;
}

const userService = svc => svc?.installed ?? !!svc?.userUnit;
const bootService = svc => svc?.bootInstalled ?? !!svc?.bootUnit;

export function detachRoot({ home, userHome, targetRoot, confirmPath, serviceInspect }) {
  const paths = pathsFor({ home, userHome });
  using lock = installationLock(paths);
  requireIdle(paths, "detach");
  const install = readJsonSafe(paths.installFile);
  const target = canonicalPath(targetRoot);
  const board = install?.roots?.find(r => r.path === target);
  if (!board) throw failure(`no such registered board: ${targetRoot}`, 3);
  if (!stat(board.path) && (!confirmPath || canonicalPath(confirmPath) !== board.path)) {
    throw failure(`registered directory is missing (${board.path}); type its exact registered path to confirm detach`, 4);
  }
  if (running(board.path)) throw failure(`board at ${board.path} is still running; run swarm down first`, 5);
  const svc = serviceInspect?.(board.path);
  if (board.service_mode !== "off" || userService(svc) || bootService(svc)) {
    throw failure(`board at ${board.path} has an active service; disable it with swarm service off first`, 5);
  }
  install.roots.splice(install.roots.indexOf(board), 1);
  writeJsonAtomic(paths.installFile, install);
  return { ok: true, detached: board.path, id: board.id, remaining: install.roots.length };
}

function snapshot(board) {
  const rows = [];
  function walk(dir) {
    for (const entry of entries(dir)) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else {
        const { ino, size, mtimeMs } = stat(file);
        rows.push([file, ino, size, mtimeMs]);
      }
    }
  }
  for (const folder of [board.worktrees, board.repos, path.join(board.root, "places")]) walk(folder);
  return JSON.stringify(rows);
}

function unlinkOwned(out, file, matches, why) {
  const info = file && stat(file);
  if (!info) return;
  if (matches(info)) out.unlink(file);
  else out.keep(file, why);
}

function removeInstallation(paths, inventory, out) {
  const { binLink, completions, versions, piVersions } = inventory;
  const target = link => path.resolve(path.dirname(link), fs.readlinkSync(link));
  const launcher = path.join(paths.current, "bin", "swarm");
  unlinkOwned(out, binLink, s => s.isSymbolicLink() && canonicalPath(target(binLink)) === canonicalPath(launcher),
    "CLI link was replaced or does not point to this installation");
  for (const { path: file, sha256 } of completions) {
    unlinkOwned(out, file, s => s.isFile() && sha256 && sha256File(file) === sha256, "completion was modified by user");
  }
  unlinkOwned(out, paths.current, s => s.isSymbolicLink() && versions.some(v => target(paths.current) === path.join(paths.versions, v)),
    "current no longer points to this installation");
  for (const [folder, names] of [[paths.versions, versions], [paths.piDir, piVersions]]) {
    for (const version of names) removeRelease(path.join(folder, version), out);
    for (const entry of entries(folder)) {
      if (!names.includes(entry.name)) out.keep(path.join(folder, entry.name));
    }
    out.prune(folder);
  }
  for (const file of [paths.installFile, paths.updateFile]) unlinkOwned(out, file, s => s.isFile());
}

function checkOwnership(paths, root) {
  for (const dir of [paths.home, paths.homeState, root, path.join(root, "state")]) {
    const info = stat(dir);
    if (info && (!info.isDirectory() || info.uid !== process.getuid())) {
      throw failure(`refusing uninstall: unclear ownership of ${dir}`, 4);
    }
  }
}

export async function uninstallSwarm({
  home, userHome, keepData, removeData: external, force, yes, confirm, serviceInspect, serviceControl, stopBoard, removeCredentials, listAgents
}) {
  if (keepData && external) throw failure("--keep-data and --remove-data are mutually exclusive", 2);
  const paths = pathsFor({ home, userHome });
  if (!stat(paths.home)) throw failure(`Orbit Swarm is not installed at ${paths.home}`, 3);
  checkOwnership(paths, paths.root);
  using lock = installationLock(paths);
  const update = requireIdle(paths, "uninstall");
  const readInstall = () => readJsonSafe(paths.installFile, {});
  const install = readInstall();
  const { roots = [], completions = [], bin_link: binLink } = install;
  if (roots.length > 1) {
    throw failure(`multiple boards registered (${roots.map(r => r.path).join(", ")}); detach extra boards with 'swarm uninstall --detach ROOT' first`, 4);
  }
  const root = roots[0]?.path ?? canonicalPath(paths.root);
  checkOwnership(paths, root);
  if (canonicalPath(root) !== root) throw failure(`registered board moved: ${root}`, 4);
  const isExternal = root !== canonicalPath(paths.root);
  const willRemoveData = !keepData && (!isExternal || !!external);
  const svc = serviceInspect?.(root);
  if (bootService(svc)) {
    const commands = svc.stopCommands.join("\n  ");
    throw failure(`system --boot service is active (${svc.bootUnit}); run as administrator first:\n  ${commands}`, 4);
  }
  const board = pathsFor({ home, userHome, root });
  const inventory = {
    home: paths.home, root, isExternal, willRemoveData, binLink, completions,
    versions: releaseNames(paths.versions), piVersions: releaseNames(paths.piDir),
    bytes: { versions: size(paths.versions), pi: size(paths.piDir), data: size(root) },
    userUnit: svc?.userUnit ?? null, agents: await listAgents?.(root) ?? []
  };
  function checkWork() {
    if (!willRemoveData || force) return;
    const problems = auditGit(root);
    if (problems.length) throw failure("unpreserved git work found (pass --force to override git check only):\n" + problems.join("\n"));
  }
  checkWork();
  const before = willRemoveData && snapshot(board);
  if (!yes && !await confirm?.(inventory)) throw failure("uninstall cancelled");
  const validate = () => {
    checkOwnership(paths, root);
    if (canonicalPath(root) !== root || JSON.stringify(install) !== JSON.stringify(readInstall())) {
      throw failure("installation inventory changed; review the new inventory before uninstalling", 5);
    }
  };
  validate();
  const out = removals();
  if (userService(svc)) {
    if (!stat(svc.userUnit)?.isFile() || fs.readFileSync(svc.userUnit, "utf8") !== svc.content) {
      throw failure("service file changed; check the service before uninstalling", 5);
    }
    await serviceControl?.("off", svc);
  }
  if (stat(root)) {
    fs.mkdirSync(board.state, { recursive: true, mode: 0o700 });
    if (!stat(board.hubDown)) fs.closeSync(fs.openSync(board.hubDown, "wx", 0o600));
  }
  const stopped = stat(root) && await stopBoard?.(root, { agents: true, selfPid: process.pid });
  if (stopped?.surviving?.length) throw failure(`processes survived shutdown (${stopped.surviving.join(", ")}); uninstall aborted`, 5);
  if (running(root)) throw failure(`board at ${root} is still running; stop it with swarm down --agents first`, 5);
  validate();
  if (willRemoveData && snapshot(board) !== before) {
    throw failure("worktrees changed during shutdown; aborting uninstall so you can review the new inventory", 5);
  }
  checkWork();
  if (userService(svc)) unlinkOwned(out, svc.userUnit, s => s.isFile() && fs.readFileSync(svc.userUnit, "utf8") === svc.content);
  const socketDir = path.dirname(board.socket);
  const doors = path.join(paths.home, "doors");
  if (stat(socketDir)?.isDirectory() && !stat(doors)?.isSymbolicLink()) {
    unlinkOwned(out, board.socket, s => s.isSocket());
    if (willRemoveData) {
      out.prune(socketDir);
      if (path.dirname(socketDir) === doors) out.prune(doors);
    }
  }
  if (stat(root)) {
    const swept = await sweepShiftFolders({
      root, includeOpen: true, includeUnspawned: true, includeForeignDead: false, includeLegacy: false, graceMs: 0
    }).catch(() => ({ removed: [] }));
    for (const dir of swept.removed) out.removed.push(dir);
  }
  if (willRemoveData) await removeData(root, update, out, removeCredentials);
  else if (stat(root)) out.keep(root, isExternal ? "external board data kept by default" : "--keep-data specified");
  removeInstallation(paths, inventory, out);
  lock.release();
  out.unlink(paths.updateLock);
  out.prune(paths.homeState);
  out.prune(paths.home);
  for (const item of entries(paths.home)) out.keep(path.join(paths.home, item.name), "retained user or added path");
  return { ok: !out.incomplete.length, inventory, ...out.result() };
}
