import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { lockStatus, probePort } from "../core/doctor.mjs";
import { lives } from "../core/keep.mjs";
import { copiedMessage, inspectCopy } from "../core/picture.mjs";
import { pathsFor } from "../core/paths.mjs";
import { DEFAULT_TRUSTED_KEYS, readJsonSafe, sha256, sha256File, verifyManifestTree } from "../core/release.mjs";
import { service } from "../core/service.mjs";
import { currentVersion, installationLock } from "./installation.mjs";
import pkg from "../package.json" with { type: "json" };

export const answer = (state, say, ...next) => ({ state, say, next });
export const MAX_SOCKET_PATH = process.platform === "darwin" ? 104 : 108;
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const owned = info => info && (typeof process.getuid !== "function" || info.uid === process.getuid());
const socketFits = file => Buffer.byteLength(file) < MAX_SOCKET_PATH;
const result = (issues, summary, bad = false) => issues.length
  ? answer(bad ? "broken" : "look", issues.join("; ")) : answer("ok", summary);

function localMinute(value) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return "start";
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function program({ installDir, manifestFile, requireManifest, sourceCheckout, installedRelease, version = pkg.version, cliVersion, pathMissing, stagingDir }) {
  const issues = [];
  try {
    const manifest = manifestFile && readJsonSafe(manifestFile);
    if (manifest) {
      for (const [name, hash] of Object.entries(manifest.files)) {
        const root = path.resolve(installDir ?? path.dirname(manifestFile));
        const file = path.resolve(root, name);
        if (!file.startsWith(root + path.sep) || !stat(file)?.isFile() || sha256File(file) !== hash)
          return answer("broken", "install.manifest: missing or modified " + name, "reinstall with the signed installer");
      }
      if (manifest.version !== version) issues.push(`install.skew: manifest ${manifest.version} != runtime ${version}`);
    } else if (requireManifest) issues.push("install.manifest: missing release manifest");
  } catch (error) { return answer("broken", "install.manifest: " + error.message, "reinstall with the signed installer"); }
  if (cliVersion && cliVersion !== version) issues.push(`install.skew: cli ${cliVersion} != hub ${version}`);
  if (pathMissing) issues.push("install.path: swarm binary not found on PATH");
  if (stagingDir && stat(stagingDir) && fs.readdirSync(stagingDir).some(f => !f.startsWith(".")))
    issues.push("install.staging: incomplete staging");
  if (issues.length) return answer("look", issues.join("; "), "reinstall with the signed installer");
  if (manifestFile && stat(manifestFile)) return answer("ok", version + ", files as released");
  if (installedRelease) return answer("ok", installedRelease + ", installed release");
  if (sourceCheckout) return answer("ok", version + ", running from source checkout");
  return answer("unasked", version + ", no manifest supplied");
}

function folder({ stateDir, socketPath }) {
  const info = stat(stateDir), issues = [];
  if (!info) return answer("look", "install.perms: state folder does not exist yet");
  if (!info.isDirectory() || !owned(info) || (info.mode & 0o077))
    issues.push("install.perms: expected a private state folder owned by the current user");
  if (socketPath && !socketFits(socketPath))
    issues.push(`install.socket: path length ${Buffer.byteLength(socketPath)} must be below ${MAX_SOCKET_PATH} bytes`);
  return result(issues, "folder permissions and socket path are valid", true);
}

async function keeper({ stateDir, serviceInspect }) {
  const down = fs.existsSync(path.join(stateDir, "hub.down")), issues = [];
  let record;
  try { record = readJsonSafe(path.join(stateDir, "keeper.json")); }
  catch (error) { return answer("broken", "keeper.json unreadable: " + error.message); }
  const lockStates = {};
  for (const file of ["keeper.lock", "hub.lock"]) {
    try { lockStates[file] = lockStatus(path.join(stateDir, file)); }
    catch (error) { return answer("broken", file + " unreadable: " + error.message); }
  }
  const copied = inspectCopy(path.dirname(stateDir), { readOnly: true });
  if (copied) issues.push("copied board: " + copiedMessage(copied));
  else if (!down && lockStates["keeper.lock"] === "free") issues.push("keeper.lock is free (keeper pid does not own this board)");
  else if (!down && !lives(record?.pid)) issues.push(record ? "keeper pid is not running" : "keeper.json absent (service not started)");
  const svc = await serviceInspect?.();
  if (svc?.ok === false) issues.push("install.service: " + (svc.reason ?? "service unit misconfigured"));
  const since = (record?.startedAt ?? record?.at) ? localMinute(record?.startedAt ?? record?.at) : "start";
  const summary = result(issues, down ? "stopped by hand (hub.down)" : "runs since " + since, svc?.broken);
  for (const file of ["keeper.lock", "hub.lock"]) summary.say += "; " + file + " " + lockStates[file];
  return summary;
}

async function portCheck({ port, hubAlive, portProbe = probePort }) {
  if (!port) return answer("unasked", "no port configured");
  const { inUse, error, code } = await portProbe(port);
  if (!inUse && (error || code)) return answer("unasked", "port probe failed: " + (error ?? code));
  if (inUse && !hubAlive) return answer("broken", `install.port: port ${port} is held by another process`);
  return answer("ok", `port ${port} ${inUse ? "held by hub" : "is free"}`);
}

async function harnesses({ inspectHarnesses }) {
  if (!inspectHarnesses) return answer("unasked", "no harness probe configured");
  const { harnesses = [], keychainOk, keychainReason } = await inspectHarnesses();
  const issues = [], signed = [];
  for (const h of harnesses) {
    if (!h.found || h.signedIn === false) issues.push(`install.harnesses: ${h.id} ${h.found ? "not signed in" : "not found"}`);
    else signed.push(`${h.id} ${h.version ?? ""}`.trim());
  }
  if (keychainOk === false) issues.push("install.keychain: " + (keychainReason ?? "keychain inaccessible"));
  return result(issues, signed.length ? signed.join(", ") + ", signed in" : "no harnesses configured", keychainOk === false);
}

export const installChecks = [
  ["program", "hub", program], ["folder", "machine", folder], ["service", "hub", keeper],
  ["port", "machine", portCheck], ["harnesses", "provider", harnesses]
];

function permissions(paths, fixes) {
  const issues = [];
  const dirs = [paths.home, paths.homeState, paths.root, paths.state];
  const files = [paths.installFile, paths.updateFile, paths.boardDb, paths.keysFile];
  for (const file of [...dirs, ...files]) {
    const info = stat(file), dir = dirs.includes(file), mode = dir ? 0o700 : 0o600;
    if (!info) continue;
    if (!owned(info) || !(dir ? info.isDirectory() : info.isFile() && info.nlink === 1)) {
      issues.push(file + " wrong owner or type");
    } else if ((info.mode & 0o777) !== mode) {
      if (!fixes) issues.push(file + " mode must be " + mode.toString(8));
      else {
        fs.chmodSync(file, mode);
        fixes.push("fixed mode 0" + mode.toString(8) + " on " + file);
      }
    }
  }
  return issues;
}

export async function doctorInstall({ home, root, userHome, port = 4724, fix = false, pathEnv = process.env.PATH ?? "",
  platform = process.platform, embeddedKeys = DEFAULT_TRUSTED_KEYS, serviceInspect, checkKeychain, discoverHarnessesFn, lang = "en" } = {}) {
  const p = pathsFor({ home, root, userHome }), checks = [], fixed = [];
  const add = (id, ok, detail, remedy) => checks.push({ id: "install." + id, ok, detail, ...remedy && !ok && { remedy } });
  const safeDir = dir => owned(stat(dir)) && stat(dir).isDirectory();
  const lock = stat(p.updateLock);
  const hasHome = Boolean(stat(p.home));
  const mayFix = fix && safeDir(p.home) && safeDir(p.homeState) && (!lock || owned(lock) && lock.isFile() && lock.nlink === 1);
  const localOnlyFix = fix && !hasHome && safeDir(p.state) && (!stat(p.root) || safeDir(p.root));
  using guard = mayFix ? installationLock(p, { report: true }) : null;
  if (fix && !guard && !localOnlyFix) {
    add("lock", false, mayFix ? "another installation operation holds update.lock" : "cannot verify installation ownership");
    return { ok: false, fixed, checks, say: checks[0].detail };
  }
  const install = readJsonSafe(p.installFile), update = readJsonSafe(p.updateFile), running = readJsonSafe(p.keeperFile);
  const active = update && !["idle", "committed", "rolled_back"].includes(update.state);
  const version = currentVersion(p), dir = version && path.join(p.versions, version);
  const keys = [...embeddedKeys, ...install?.trusted_keys ?? []];
  let verified = false;
  try {
    if (!dir || !safeDir(p.versions) || !safeDir(dir) || path.resolve(p.home, fs.readlinkSync(p.current)) !== dir)
      throw Error("no verified active version at " + p.current);
    verifyManifestTree(dir, { trustedKeys: keys, expectedVersion: version });
    verified = true;
    add("manifest", true, "MANIFEST.sig and files verified for " + version);
  } catch (error) { add("manifest", false, error.message, "reinstall or run swarm update"); }

  const repair = guard && !active && verified && install;
  const bin = path.join(p.current, "bin", "swarm"), binDir = path.dirname(p.localBin);
  if (repair && !stat(p.localBin) && fs.existsSync(bin)) {
    fs.mkdirSync(binDir, { recursive: true, mode: 0o755 });
    if (safeDir(binDir)) { fs.symlinkSync(bin, p.localBin); fixed.push("recreated CLI link " + p.localBin); }
  }
  const link = stat(p.localBin)?.isSymbolicLink() && path.resolve(binDir, fs.readlinkSync(p.localBin)) === bin;
  const first = pathEnv.split(path.delimiter).filter(Boolean).map(d => path.resolve(d, "swarm")).find(f => fs.existsSync(f));
  add("path", Boolean(link && first === p.localBin), !link ? p.localBin + " does not point to " + bin
    : first === p.localBin ? p.localBin + " resolves to active version and is first on PATH" : "first on PATH: " + (first ?? "none"),
    `export PATH="${binDir}:$PATH" or run swarm doctor --install --fix`);
  const canFixPerms = (repair || (guard && !active) || localOnlyFix) && (!stat(p.root) || safeDir(p.root)) && !stat(p.state)?.isSymbolicLink();
  const issues = permissions(p, canFixPerms ? fixed : null);
  add("perms", !issues.length, issues.join("; ") || "owned dirs 0700 and sensitive files 0600", "swarm doctor --install --fix");
  const hubAlive = lives(running?.hub), stale = stat(p.socket) && !hubAlive;
  add("socket", socketFits(p.socket) && !stale, `${stale ? "stale " : ""}socket ${p.socket} (${Buffer.byteLength(p.socket)} bytes)`);
  const portStatus = await portCheck({ port, hubAlive });
  add("port", !port || portStatus.state === "ok", portStatus.say, `SWARM_PORT=${port + 1} swarm up`);

  const safeStagingTree = dir => {
    if (!safeDir(dir)) return false;
    const stack = [dir];
    while (stack.length) {
      const current = stack.pop();
      for (const item of fs.readdirSync(current)) {
        const entry = path.join(current, item), info = stat(entry);
        if (!info || !owned(info)) return false;
        if (info.isDirectory()) stack.push(entry);
        else if (!info.isFile()) return false;
      }
    }
    return true;
  };
  const abandoned = [];
  for (const name of safeDir(p.versions) ? fs.readdirSync(p.versions) : []) {
    if (!name.startsWith(".new-")) continue;
    const folder = path.join(p.versions, name);
    if (repair && safeStagingTree(folder)) {
      fs.rmSync(folder, { recursive: true });
      fixed.push("removed abandoned staging directory " + folder);
    } else abandoned.push(name);
  }
  add("staging", !abandoned.length && !active, active ? "incomplete update journal in state " + update.state :
    abandoned.length ? "unverified staging entries: " + abandoned.join(", ") : "no abandoned staging",
    active ? "swarm update --check" : "swarm doctor --install --fix");
  add("skew", !version || !running?.version || running.version === version,
    `current=${version ?? "none"}, running=${running?.version ?? "stopped"}`, "swarm restart");
  const options = { root: p.root, home: path.resolve(userHome ?? path.dirname(p.home)), swarmHome: p.home, platform };
  let svc;
  try {
    svc = serviceInspect ? await serviceInspect(p.root) : service.show(options);
    const hash = install?.service_unit_sha256;
    if (repair && svc.installed && hash && !serviceInspect && sha256File(svc.userUnit) === hash &&
        sha256(svc.content) !== hash && !stat(p.hubDown) && !stat(path.join(p.state, "rest"))) {
      service.on(options);
      fixed.push("refreshed generated user service unit " + svc.userUnit);
    }
    add("service", svc.ok !== false, svc.reason ?? `user=${svc.installed ? svc.userUnit : "off"}, boot=${svc.bootInstalled ? svc.bootUnit : "off"}`);
  } catch (error) { add("service", false, error.message); }
  const externalPaths = [...(install?.roots ?? []).map(r => r.path), p.socket, install?.bin_link,
    ...(install?.completions ?? []).map(c => c.path), svc?.installed && svc.userUnit].filter(Boolean);
  try {
    const quarantine = platform === "darwin" && verified ? ["bin/swarm", "node/bin/node"].filter(file =>
      execFileSync("xattr", [path.join(dir, file)], { encoding: "utf8", timeout: 1000 }).split("\n").includes("com.apple.quarantine")) : [];
    add("outside", !quarantine.length, quarantine.length ? "macOS quarantine set on " + quarantine.join(", ")
      : externalPaths.length + " declared managed external path(s), zero quarantine flags");
  } catch (error) { add("outside", false, error.message); }
  const unlocked = await checkKeychain?.(), found = await discoverHarnessesFn?.();
  add("keychain", unlocked !== false, unlocked == null ? "not probed" : unlocked ? "OS keychain accessible" : "OS keychain unavailable");
  add("harnesses", true, found ? "detected: " + (found.map(h => h.id).join(", ") || "none") : "not probed");
  const failed = checks.filter(c => !c.ok).length;
  const zh = lang === "zh";
  const say = [zh ? `安装检查：${failed ? `发现 ${failed} 项问题` : "正常"}` : `doctor --install: ${failed ? failed + " issue(s)" : "healthy"}`,
    ...checks.map(c => `  [${c.ok ? (zh ? "正常" : "ok") : "!!"}] ${c.id}: ${c.detail}${c.remedy ? " -> " + c.remedy : ""}`),
    ...fixed.map(f => (zh ? "  [已修复] " : "  [fixed] ") + f)].join("\n");
  return { ok: !failed, checks, externalPaths, fixed, say };
}
