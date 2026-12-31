import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { boardActive } from "../core/keep-control.mjs";
import { pathsFor } from "../core/paths.mjs";
import { sweepShiftFolders } from "../host/shift-folder.mjs";
import { readJsonSafe, sha256File, writeJsonAtomic } from "../core/release.mjs";
import { canonicalPath, failure, installationLock, requireIdle } from "./installation.mjs";
import { entries, inspectBoardCredentials, releaseNames, removals, removeData, removeRelease, size, stat } from "./inventory.mjs";

function running(root) {
  return boardActive(root);
}

function listWorktrees(root) {
  const found = [];
  for (const [dir, bare] of [["wt", false], ["places", false], ["state/repos", true]]) {
    const parent = path.join(root, dir);
    for (const item of entries(parent)) {
      const cwd = path.join(parent, item.name);
      if (item.isDirectory() && (bare || stat(path.join(cwd, ".git")))) found.push({ cwd, bare });
    }
  }
  return found;
}

export function auditGit(root) {
  const problems = [];
  function check(cwd, bare) {
    const git = (...args) => execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000
    }).trim();
    const report = why => problems.push(`${cwd}: ${why}`);
    try {
      if (!bare && git("status", "--porcelain")) report("uncommitted or untracked files");
      const refs = git("for-each-ref", "--format=%(refname) %(upstream)", "refs/heads");
      if (!bare && refs && refs.split("\n").some(line => {
        const trimmed = line.trim();
        if (!trimmed) return false;
        const sp = trimmed.indexOf(" ");
        const upstream = sp >= 0 ? trimmed.slice(sp + 1).trim() : "";
        return !upstream.startsWith("refs/remotes/");
      })) report("branch has no upstream");
      const revisions = bare ? ["--branches"] : ["HEAD", "--branches"];
      if (git("rev-list", "--max-count=1", ...revisions, "--not", "--remotes")) report("commits without a remote copy");
    } catch (error) { report("could not verify git work: " + error.message); }
  }
  for (const { cwd, bare } of listWorktrees(root)) check(cwd, bare);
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

const linkTarget = link => path.resolve(path.dirname(link), fs.readlinkSync(link));

function isOwnedBinLink(paths, binLink) {
  const info = binLink && stat(binLink);
  if (!info?.isSymbolicLink()) return false;
  const launcher = path.join(paths.current, "bin", "swarm");
  return canonicalPath(linkTarget(binLink)) === canonicalPath(launcher);
}

function isOwnedCurrentLink(paths, versions) {
  const info = stat(paths.current);
  if (!info?.isSymbolicLink()) return false;
  return versions.some(v => linkTarget(paths.current) === path.join(paths.versions, v));
}

function removeInstallation(paths, inventory, out) {
  const { binLink, completions, versions, piVersions } = inventory;
  unlinkOwned(out, binLink, () => isOwnedBinLink(paths, binLink),
    "CLI link was replaced or does not point to this installation");
  for (const { path: file, sha256 } of completions) {
    unlinkOwned(out, file, s => s.isFile() && sha256 && sha256File(file) === sha256, "completion was modified by user");
  }
  unlinkOwned(out, paths.current, () => isOwnedCurrentLink(paths, versions),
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

function resolveBoards({ paths, home, userHome, roots, serviceInspect }) {
  const defaultRoot = canonicalPath(paths.root);
  const rawList = roots.length ? roots : [{ id: "work", path: defaultRoot, service_mode: "off" }];
  const boards = [];
  const seen = new Set();
  for (const entry of rawList) {
    const root = entry.path;
    if (canonicalPath(root) !== root) throw failure(`registered board moved: ${root}`, 4);
    if (seen.has(root)) continue;
    seen.add(root);
    boards.push({
      id: entry.id ?? (root === defaultRoot ? "work" : path.basename(root) || "board"),
      root,
      isExternal: root !== defaultRoot,
      paths: pathsFor({ home, userHome, root }),
      service: serviceInspect?.(root) ?? null
    });
  }
  return boards;
}

async function buildInventory({ paths, boards, binLink, completions, willRemoveData, keepData, listAgents, inspectKeychain }) {
  const versions = releaseNames(paths.versions);
  const piVersions = releaseNames(paths.piDir);
  const items = [];
  const addItem = (itemPath, kind, action, reason) => items.push({ path: itemPath, kind, action, reason });

  if (binLink && stat(binLink)) {
    const owned = isOwnedBinLink(paths, binLink);
    addItem(binLink, "bin_link", owned ? "remove" : "keep",
      owned ? "CLI link created by this installation" : "CLI link was replaced or does not point to this installation");
  }
  for (const { path: file, sha256 } of completions) {
    const info = file && stat(file);
    if (!info) continue;
    const owned = info.isFile() && sha256 && sha256File(file) === sha256;
    addItem(file, "completion", owned ? "remove" : "keep",
      owned ? "unmodified shell completion installed by Swarm" : "completion was modified by user");
  }
  if (stat(paths.current)) {
    const owned = isOwnedCurrentLink(paths, versions);
    addItem(paths.current, "current_link", owned ? "remove" : "keep",
      owned ? "active version symlink" : "current no longer points to this installation");
  }
  for (const version of versions) {
    addItem(path.join(paths.versions, version), "version", "remove", "installed Swarm version (unmodified files only)");
  }
  for (const entry of entries(paths.versions)) {
    if (!versions.includes(entry.name)) {
      addItem(path.join(paths.versions, entry.name), "user_file", "keep", "unlisted entry in versions directory preserved");
    }
  }
  for (const version of piVersions) {
    addItem(path.join(paths.piDir, version), "pi_version", "remove", "built-in Pi runtime (unmodified files only)");
  }
  if (stat(paths.piHome)) {
    addItem(paths.piHome, "pi_home", "keep", "built-in Pi configuration and conversations preserved");
  }
  for (const entry of entries(paths.piDir)) {
    if (!piVersions.includes(entry.name) && entry.name !== "home") {
      addItem(path.join(paths.piDir, entry.name), "user_file", "keep", "unlisted entry in pi directory preserved");
    }
  }
  for (const file of [paths.installFile, paths.updateFile, paths.updateLock]) {
    if (stat(file)?.isFile()) addItem(file, "install_state", "remove", "installation metadata file");
  }

  const managedHomeEntries = new Set(["versions", "current", "pi", "state", "doors"]);
  const boardRootSet = new Set(boards.map(b => b.root));
  for (const entry of entries(paths.home)) {
    const full = path.join(paths.home, entry.name);
    if (managedHomeEntries.has(entry.name) || boardRootSet.has(canonicalPath(full))) continue;
    addItem(full, "user_file", "keep", "user-added path preserved");
  }

  const allAgents = [];
  const allKeychain = [];
  const seenKeychain = new Set();
  for (const b of boards) {
    const boardAgents = await listAgents?.(b.root) ?? [];
    for (const agent of boardAgents) allAgents.push(typeof agent === "object" && agent ? { board: b.id, root: b.root, ...agent } : agent);

    if (userService(b.service) && b.service.userUnit) {
      addItem(b.service.userUnit, "service", "remove", `user startup service for board ${b.id}`);
    }
    if (stat(b.root)) {
      addItem(b.root, "board", willRemoveData ? "remove" : "keep",
        willRemoveData ? "--remove-data specified" : (keepData ? "--keep-data specified" : "board data kept by default"));
      for (const { cwd } of listWorktrees(b.root)) {
        addItem(cwd, "worktree", willRemoveData ? "remove" : "keep",
          willRemoveData ? "managed git checkout removed with --remove-data" : "worktree kept with board data");
      }
    }
    const creds = inspectBoardCredentials(b.root);
    const extraKeychain = await inspectKeychain?.(b.root) ?? [];
    for (const raw of [...creds.keychain, ...extraKeychain]) {
      const entryPath = raw.path ?? `keychain:${raw.service ?? "orbit-swarm"}/${raw.account ?? raw.name}`;
      if (seenKeychain.has(entryPath)) continue;
      seenKeychain.add(entryPath);
      const action = willRemoveData ? "remove" : "keep";
      const reason = willRemoveData ? "keychain entry removed with --remove-data" : "keychain entry kept with board data";
      const item = {
        path: entryPath,
        service: raw.service ?? "orbit-swarm",
        account: raw.account ?? raw.name ?? entryPath.split("/").at(-1),
        source: raw.source ?? "keychain",
        board: raw.board ?? b.root,
        kind: "keychain",
        action,
        reason
      };
      allKeychain.push(item);
      addItem(item.path, "keychain", action, reason);
    }
    if (creds.keyFile) {
      addItem(creds.keyFile, "key_file", willRemoveData ? "remove" : "keep",
        willRemoveData ? "board key file removed with --remove-data" : "board key file kept with board data");
    }
  }

  return {
    home: paths.home,
    root: boards[0].root,
    roots: boards.map(b => ({ id: b.id, path: b.root, isExternal: b.isExternal, userUnit: b.service?.userUnit ?? null })),
    isExternal: boards[0].isExternal,
    willRemoveData,
    binLink,
    completions,
    versions,
    piVersions,
    keychain: allKeychain,
    bytes: {
      versions: size(paths.versions),
      pi: size(paths.piDir),
      data: boards.reduce((total, b) => total + size(b.root), 0)
    },
    userUnit: boards.find(b => b.service?.userUnit)?.service?.userUnit ?? null,
    userUnits: boards.map(b => b.service?.userUnit).filter(Boolean),
    agents: allAgents,
    items
  };
}

export async function uninstallSwarm({
  home, userHome, keepData, removeData: external, yes, confirm,
  serviceInspect, serviceControl, stopBoard, removeCredentials, listAgents, inspectKeychain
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

  const boards = resolveBoards({ paths, home, userHome, roots, serviceInspect });
  for (const b of boards) checkOwnership(paths, b.root);

  const willRemoveData = !keepData && external === true;

  const bootBoards = boards.filter(b => bootService(b.service));
  if (bootBoards.length) {
    const units = bootBoards.map(b => b.service.bootUnit).join(", ");
    const commands = [...new Set(bootBoards.flatMap(b => b.service.stopCommands ?? []))].join("\n  ");
    throw failure(`system --boot service is active (${units}); run as administrator first:\n  ${commands}`, 4);
  }

  const inventory = await buildInventory({
    paths, boards, binLink, completions, willRemoveData, keepData, listAgents, inspectKeychain
  });

  function checkWork() {
    const problems = boards.flatMap(b => auditGit(b.root));
    if (problems.length) {
      throw failure("unpreserved git work found; save or push your work before uninstalling:\n" + problems.join("\n"), 4);
    }
  }

  // Always audit every registered root before prompting and before stopping.
  checkWork();
  const beforeSnapshots = new Map(boards.map(b => [b.root, snapshot(b.paths)]));

  if (!yes && !await confirm?.(inventory)) throw failure("uninstall cancelled");

  const validate = () => {
    for (const b of boards) {
      checkOwnership(paths, b.root);
      if (canonicalPath(b.root) !== b.root) {
        throw failure("installation inventory changed; review the new inventory before uninstalling", 5);
      }
    }
    if (JSON.stringify(install) !== JSON.stringify(readInstall())) {
      throw failure("installation inventory changed; review the new inventory before uninstalling", 5);
    }
  };
  validate();

  for (const b of boards) {
    if (userService(b.service)) {
      if (!stat(b.service.userUnit)?.isFile() || fs.readFileSync(b.service.userUnit, "utf8") !== b.service.content) {
        throw failure("service file changed; check the service before uninstalling", 5);
      }
    }
  }

  const out = removals();
  for (const b of boards) {
    if (userService(b.service)) await serviceControl?.("off", b.service);
  }
  for (const b of boards) {
    if (stat(b.root)) {
      fs.mkdirSync(b.paths.state, { recursive: true, mode: 0o700 });
      if (!stat(b.paths.hubDown)) fs.closeSync(fs.openSync(b.paths.hubDown, "wx", 0o600));
    }
    const stopped = stat(b.root) && await stopBoard?.(b.root, { agents: true, selfPid: process.pid });
    if (stopped?.surviving?.length) throw failure(`processes survived shutdown (${stopped.surviving.join(", ")}); uninstall aborted`, 5);
    if (running(b.root)) throw failure(`board at ${b.root} is still running; stop it with swarm down --agents first`, 5);
  }

  validate();
  for (const b of boards) {
    if (snapshot(b.paths) !== beforeSnapshots.get(b.root)) {
      throw failure("worktrees changed during shutdown; aborting uninstall so you can review the new inventory", 5);
    }
  }
  // Always audit every registered root a second time after stopping.
  checkWork();

  for (const b of boards) {
    if (userService(b.service)) {
      unlinkOwned(out, b.service.userUnit, s => s.isFile() && fs.readFileSync(b.service.userUnit, "utf8") === b.service.content);
    }
    const socketDir = path.dirname(b.paths.socket);
    const doors = path.join(paths.home, "doors");
    if (stat(socketDir)?.isDirectory() && !stat(doors)?.isSymbolicLink()) {
      unlinkOwned(out, b.paths.socket, s => s.isSocket());
      if (willRemoveData || path.dirname(socketDir) === doors) {
        out.prune(socketDir);
        if (path.dirname(socketDir) === doors) out.prune(doors);
      }
    }
    if (stat(b.root)) {
      const swept = await sweepShiftFolders({
        root: b.root, includeOpen: true, includeUnspawned: true, includeForeignDead: false, includeLegacy: false, graceMs: 0
      }).catch(() => ({ removed: [] }));
      for (const dir of swept.removed) out.removed.push(dir);
    }
    if (willRemoveData) await removeData(b.root, update, out, removeCredentials);
    else if (stat(b.root)) out.keep(b.root, keepData ? "--keep-data specified" : "board data kept by default");
  }

  removeInstallation(paths, inventory, out);
  lock.release();
  out.unlink(paths.updateLock);
  out.prune(paths.homeState);
  out.prune(paths.home);
  for (const item of entries(paths.home)) {
    const full = path.join(paths.home, item.name);
    if (!out.hasKept(full)) out.keep(full, "retained user or added path");
  }
  return { ok: !out.incomplete.length, inventory, ...out.result() };
}
