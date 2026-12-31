#!/usr/bin/env node
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { groupCrashesBySignature } from "../core/crash.mjs";
import { checkIntegrityChild } from "../core/doctor.mjs";
import { runningAgents } from "../core/keep.mjs";
import { STATE } from "../core/paths.mjs";
import { inspectShiftFolders, sweepShiftFolders } from "../host/shift-folder.mjs";
import { mask } from "../core/scrub.mjs";
import { answer, installChecks } from "../surface/doctor-install.mjs";
import { currentVersion } from "../surface/installation.mjs";

export const DOCTOR_DEADLINE_MS = 10_000;
export const HUB_HEALTHZ_TIMEOUT_MS = 1600;
export const BOARD_CHECK_TIMEOUT_MS = 3000;
const missing = why => answer("unasked", why);
const hour = 3600_000;

function machine(env) {
  const info = fs.statfsSync(fs.existsSync(env.stateDir) ? env.stateDir : os.tmpdir());
  const disk = +(info.bavail * info.bsize / 1e9).toFixed(1);
  const availBytes = typeof process.availableMemory === "function" ? process.availableMemory() : os.freemem();
  const memory = env.freeMemGb ?? +(availBytes / (2 ** 30)).toFixed(1);
  const issues = [];
  if (disk < 10) issues.push(`disk ${disk < 2 ? "critically " : ""}low (${disk} GB free)`);
  if (memory < 0.5) issues.push(`free memory low (${memory} GB)`);
  if (env.nofileLimit < 4096) issues.push(`RLIMIT_NOFILE is low (${env.nofileLimit})`);
  if (env.batteryPct < 20 && !env.onAc) issues.push(`battery low (${env.batteryPct}%)`);
  if (Math.abs(env.clockSkewMs) > 2000) issues.push(`clock skew ${Math.round(env.clockSkewMs / 1000)} s`);
  return issues.length ? answer(disk < 2 ? "broken" : "look", issues.join("; "))
    : answer("ok", `${disk} GB of disk and ${memory} GB of memory are free`);
}

const marked = (env, file) => fs.existsSync(path.join(env.stateDir, file));
async function hub(env, ms) {
  if (marked(env, "rest")) return answer("look", "rest mode active (state/rest)", "swarm server rest --off");
  if (marked(env, "hub.down")) return answer("look", "hub stopped by hand (state/hub.down)", "swarm up");
  if (!env.probeHub) return missing("offline (no hub endpoint probed)");
  const res = await env.probeHub(ms);
  if (!res?.ok) return answer("broken", res?.reason ?? "hub did not answer /healthz within 1.6 s");
  const notes = [];
  if (res.version && env.version && res.version !== env.version) notes.push(`version skew ${res.version} != ${env.version}`);
  if (res.skipped?.length) notes.push("skipped steps: " + res.skipped.join(", "));
  if (res.rest) notes.push("rest mode active");
  return answer(notes.length ? "look" : "ok", notes.join("; ") || `answers /healthz (${res.version ?? env.version ?? "ok"})`);
}

function crashes({ stateDir, now }) {
  const groups = groupCrashesBySignature(path.join(stateDir, "crash"), { sinceMs: now - 24 * hour });
  const n = groups.reduce((sum, g) => sum + g.count, 0), first = groups[0];
  return n ? answer(n >= 5 ? "broken" : "look",
    `${n} crash(es) across ${groups.length} signature(s); top ${first.site ?? first.sign} (${first.count}x)`)
    : answer("ok", "no crash files in the last day");
}

async function board(env, ms) {
  if (marked(env, "corrupt.json")) return answer("broken", "corrupt.json: corruption marker active", "swarm server restore <backup>");
  const file = env.dbFile ?? path.join(env.stateDir, "board.db");
  const size = f => fs.statSync(f, { throwIfNoEntry: false })?.size;
  if (size(file) == null) return answer(env.requireBoard ? "broken" : "unasked", "database file not present");
  const result = await checkIntegrityChild(file, { timeoutMs: ms, sequence: env.keeperLastSeq != null });
  if (result.timedOut) return missing("quick_check timed out");
  if (!result.ok) return answer("broken", "quick_check failed: " + result.check, "swarm server restore <backup>");
  if (result.last < env.keeperLastSeq)
    return answer("broken", `board seq ${result.last} lags behind keeper heartbeat ${env.keeperLastSeq}`);
  const mb = Math.round(size(file) / 1048576), wal = Math.round((size(file + "-wal") ?? 0) / 1048576);
  return answer(wal > 256 ? "look" : "ok", `whole, ${mb} MB, WAL ${wal} MB`);
}

async function* objects(dir, root = true) {
  for await (const entry of await fs.promises.opendir(dir)) {
    if (entry.isFile() && /^[a-f\d]{64}$/.test(entry.name)) yield path.join(dir, entry.name);
    else if (root && entry.isDirectory() && /^[a-f\d]{2}$/.test(entry.name))
      yield* objects(path.join(dir, entry.name), false);
  }
}

async function contents({ objectsDir, stateDir }, ms) {
  const dir = objectsDir ?? path.join(stateDir, "objects"), bad = [], signal = AbortSignal.timeout(ms);
  let checked = 0;
  if (fs.existsSync(dir)) for await (const file of objects(dir)) {
    const digest = createHash("sha256"), name = path.basename(file);
    for await (const bytes of fs.createReadStream(file, { signal })) digest.update(bytes);
    if (digest.digest("hex") !== name) bad.push(name.slice(0, 12));
    if (++checked === 20) break;
  }
  return bad.length ? answer("broken", `${bad.length} object hash mismatch(es): ${bad.join(", ")}`)
    : answer("ok", checked ? `verified ${checked} object(s)` : "no stored objects to verify");
}

function boardAgeHours({ stateDir, dbFile, now, firstEventAt }) {
  const file = dbFile ?? path.join(stateDir, "board.db");
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return 0;
  let oldest = stat.birthtimeMs > 0 ? Math.min(stat.birthtimeMs, stat.mtimeMs) : stat.mtimeMs;
  if (Number.isFinite(firstEventAt) && firstEventAt > 0) oldest = Math.min(oldest, firstEventAt);
  return Math.max(0, (now - oldest) / hour);
}

function backup(env) {
  const { stateDir, backupDir, now, hubAlive, requireBackup } = env;
  const maxAge = Number(env.setting?.("backupMaxAge") ?? env.backupMaxAge) || 26;
  const dir = backupDir ?? path.join(stateDir, "backups");
  const entries = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => !f.startsWith(".")).sort() : [];
  if (!entries.length) {
    const overdue = Boolean(requireBackup) || (Boolean(hubAlive) && boardAgeHours(env) >= maxAge);
    return overdue
      ? answer("look", "no backups found", "swarm server backup")
      : answer("ok", "no backups yet");
  }
  const last = entries.at(-1), full = path.join(dir, last);
  let stat;
  try { stat = fs.statSync(full); }
  catch (error) { return answer("broken", `latest backup ${last} is unreadable: ${error.message}`); }
  if (stat.isDirectory()) {
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(path.join(full, "manifest.json"), "utf8")); }
    catch (error) { return answer("broken", `latest backup ${last} is corrupt: ${error.message}`); }
    if (!manifest?.tried?.ok) return answer("broken", `latest backup ${last} did not pass verification`);
  }
  const age = (now - stat.mtimeMs) / hour;
  return answer(age > maxAge ? "look" : "ok", `latest backup is ${Math.round(age)} h old${age > maxAge ? ` (> ${maxAge} h)` : ""}`);
}

function repositories({ repos = [], now }) {
  const issues = [];
  for (const repo of repos) {
    const lock = fs.statSync(path.join(repo, ".git", "index.lock"), { throwIfNoEntry: false });
    if (lock) issues.push(`${path.basename(repo)} index.lock (age ${Math.round((now - lock.mtimeMs) / 60000)}m; owner unknown — never unlinked automatically)`);
  }
  return answer(issues.length ? "look" : "ok", issues.join("; ") || (repos.length ? `${repos.length} repository(ies) clean` : "no repositories registered"));
}

const hook = (key, why, external = false) => env =>
  env[key] && !(external && env.offline) ? env[key](env) : missing(why);

function formatLeftovers(strayCount, folderCount, { offline = false } = {}) {
  const parts = [];
  if (strayCount > 0) parts.push(`${strayCount} stray agent process(es)`);
  if (folderCount > 0) parts.push(`${folderCount} leftover shift folder(s)`);
  if (parts.length) {
    return answer("look", parts.join(", "), folderCount > 0 ? "swarm doctor --fix" : "swarm down --agents");
  }
  return offline ? missing("offline (no process sweep)") : answer("ok", "no stray agent processes or leftover shift folders");
}

async function leftovers(env) {
  if (env.checkLeftovers) return env.checkLeftovers(env);
  const root = env.rootDir ?? path.dirname(env.stateDir);
  const report = await inspectShiftFolders({
    root, stateDir: env.stateDir,
    sharedDirs: env.sharedShiftDirs ?? [],
    now: env.now,
    ...(env.shiftGraceMs != null && { graceMs: env.shiftGraceMs })
  });
  return formatLeftovers(0, report.stale.length, { offline: true });
}

const checks = [
  ["machine", "machine", machine], ...installChecks.slice(0, 4), ["hub", "hub", hub, HUB_HEALTHZ_TIMEOUT_MS],
  ["crashes", "hub", crashes], ["board", "data", board, BOARD_CHECK_TIMEOUT_MS],
  ["contents", "data", contents], ["backup", "data", backup],
  ["leftovers", "machine", leftovers],
  ["loose.ends", "hub", hook("checkLooseEnds", "offline (hub not running)")],
  ["net", "network", hook("checkNet", "offline (external network not probed)", true)],
  ["way.in", "network", hook("checkWayIn", "public entry not configured or offline", true)],
  installChecks[4], ["accounts", "allowance", hook("checkAccounts", "hub unavailable")],
  ["repositories", "repository", repositories], ["work", "hub", hook("checkWork", "the hub rests or is stopped")]
].map(([id, runbook, ask, limit], i, all) => ({ id, runbook, ask, limit, after: all[i - 1]?.[0] ?? null }));

const repairs = {
  folder: ["fixFolder", "fixed folder permissions"],
  hub: ["startHub", "started hub"], board: ["checkpointBoard", "WAL checkpointed"],
  backup: ["makeBackup", "created fresh backup"], "loose.ends": ["mendLooseEnds", "mended loose ends"],
  leftovers: ["cleanLeftovers", "cleaned verified owner leftovers"]
};

function fixStateFolder({ stateDir, socketPath }) {
  const info = fs.lstatSync(stateDir, { throwIfNoEntry: false });
  if (!info || info.isSymbolicLink() || !info.isDirectory()) return { ok: false, say: "state folder is not a local directory" };
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) return { ok: false, say: "state folder is not owned by current user" };
  if (info.mode & 0o077) fs.chmodSync(stateDir, 0o700);
  if (socketPath && Buffer.byteLength(socketPath) >= (process.platform === "darwin" ? 104 : 108)) {
    return { ok: false, say: "socket path remains too long" };
  }
  return { ok: true };
}

async function within(ms, run) {
  if (ms <= 0) return missing("overall doctor deadline reached");
  let timer;
  try {
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(missing(`timed out after ${ms} ms`)), ms); });
    return await Promise.race([run(), timeout]);
  } catch (error) { return missing("check unavailable: " + error.message); }
  finally { clearTimeout(timer); }
}

const BUILTIN_CHECK_IDS = new Set(checks.map(c => c.id));
const registeredChecks = new Map();

function normalizeCheck(spec) {
  if (!spec || typeof spec !== "object" || typeof spec.id !== "string" || !spec.id.trim()) {
    throw Error("doctor check requires a non-empty string id");
  }
  const fn = typeof spec.ask === "function" ? spec.ask : typeof spec.run === "function" ? spec.run : null;
  if (!fn) throw Error(`doctor check "${spec.id}" requires an ask or run function`);
  if (spec.fix != null && typeof spec.fix !== "function") {
    throw Error(`doctor check "${spec.id}" fix must be a function`);
  }
  return {
    id: spec.id,
    group: typeof spec.group === "string" ? spec.group : null,
    runbook: spec.runbook ?? spec.group ?? "hub",
    after: typeof spec.after === "string" ? spec.after : null,
    offline: spec.offline !== false,
    ask: fn,
    fix: spec.fix ?? null,
    limit: spec.limit
  };
}

export function registerDoctorCheck(spec) {
  const normalized = normalizeCheck(spec);
  if (BUILTIN_CHECK_IDS.has(normalized.id)) {
    throw Error("cannot replace built-in doctor check " + normalized.id);
  }
  registeredChecks.set(normalized.id, normalized);
  return normalized.id;
}

export function unregisterDoctorCheck(id) {
  return registeredChecks.delete(id);
}

function collectModuleChecks(mod, out, defaults) {
  if (!mod || typeof mod !== "object") return;
  if (mod.settings && typeof mod.settings === "object") {
    for (const [k, v] of Object.entries(mod.settings)) {
      if (!defaults.has(k)) defaults.set(k, v?.value);
    }
  }
  if (Array.isArray(mod.doctor)) {
    for (const entry of mod.doctor) out.push(entry);
  }
}

async function discoverChecks(options) {
  const raw = [];
  const defaults = new Map();
  for (const check of registeredChecks.values()) raw.push(check);
  const mods = options.modules ? (Array.isArray(options.modules) ? options.modules : Object.values(options.modules)) : [];
  for (const mod of mods) collectModuleChecks(mod, raw, defaults);

  if (options.discover !== false) {
    const bases = [];
    const seen = new Set();
    const pushDir = dir => {
      if (!dir) return;
      const resolved = path.resolve(dir);
      if (seen.has(resolved)) return;
      seen.add(resolved);
      bases.push(resolved);
    };
    pushDir(options.homeDir);
    pushDir(options.rootDir);
    if (!options.rootDir && options.stateDir) pushDir(path.dirname(options.stateDir));

    const dirs = [];
    for (const base of bases) {
      for (const sub of ["modules", "doctor"]) {
        const dir = path.join(base, sub);
        if (fs.existsSync(dir)) dirs.push({ dir, sub });
      }
    }
    for (const { dir, sub } of dirs) {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      const files = entries.filter(e => e.isFile() && e.name.endsWith(".mjs")).map(e => e.name).sort();
      for (const file of files) {
        const full = path.join(dir, file);
        const beforeIds = new Set(registeredChecks.keys());
        try {
          const loaded = await import(pathToFileURL(full).href);
          const beforeLen = raw.length;
          const tryEntry = item => {
            if (!item || typeof item !== "object") return;
            if (Array.isArray(item)) { for (const c of item) tryEntry(c); return; }
            if (typeof item.id === "string" && (typeof item.ask === "function" || typeof item.run === "function")) {
              raw.push(item);
              return;
            }
            if (typeof item.name === "string" || Array.isArray(item.doctor) || item.settings) {
              collectModuleChecks(item, raw, defaults);
            }
          };
          if (loaded.default != null) tryEntry(loaded.default);
          if (loaded.doctor != null) tryEntry(loaded.doctor);
          if (loaded.checks != null) tryEntry(loaded.checks);
          if (loaded.check != null) tryEntry(loaded.check);
          if (raw.length === beforeLen) {
            for (const val of Object.values(loaded)) {
              if (val && typeof val === "object" && (Array.isArray(val.doctor) || val.settings || (sub === "doctor" && typeof val.id === "string"))) {
                tryEntry(val);
              }
            }
          }
          for (const [id, spec] of registeredChecks) {
            if (!beforeIds.has(id)) {
              raw.push(spec);
              registeredChecks.delete(id);
            }
          }
        } catch (error) {
          const id = file.slice(0, -4);
          if (!BUILTIN_CHECK_IDS.has(id)) {
            raw.push({ id, ask: () => answer("broken", "failed to load check: " + error.message) });
          }
        }
      }
    }
  }
  for (const extra of options.extraChecks ?? []) raw.push(extra);
  const normalized = [];
  const seenIds = new Set();
  for (const entry of raw) {
    try {
      const check = normalizeCheck(entry);
      if (BUILTIN_CHECK_IDS.has(check.id) || seenIds.has(check.id)) continue;
      seenIds.add(check.id);
      normalized.push(check);
    } catch { /* skip malformed check */ }
  }
  return { extra: normalized, defaults };
}

function mergeChecks(base, extra) {
  const merged = [...base];
  const afterAnchor = new Map();
  let pending = [...extra];
  while (pending.length) {
    const next = [];
    let progressed = false;
    for (const check of pending) {
      const anchor = check.after;
      if (anchor) {
        const tail = afterAnchor.get(anchor) ?? anchor;
        const idx = merged.findIndex(c => c.id === tail);
        if (idx >= 0) {
          merged.splice(idx + 1, 0, check);
          afterAnchor.set(anchor, check.id);
          progressed = true;
          continue;
        }
        next.push(check);
      } else {
        merged.push(check);
        progressed = true;
      }
    }
    if (!progressed) {
      merged.push(...next);
      break;
    }
    pending = next;
  }
  return merged;
}

function readOnlySetting(options, defaults) {
  let db = null, opened = false, tmp = null;
  const openDb = () => {
    if (opened) return db;
    opened = true;
    const file = options.dbFile ?? path.join(options.stateDir ?? STATE, "board.db");
    if (!fs.existsSync(file)) return null;
    try {
      const wal = file + "-wal";
      const walSize = fs.statSync(wal, { throwIfNoEntry: false })?.size ?? 0;
      let target = pathToFileURL(file).href + "?mode=ro&immutable=1";
      if (walSize > 0) {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-doc-"));
        target = path.join(tmp, path.basename(file));
        fs.copyFileSync(file, target);
        fs.copyFileSync(wal, target + "-wal");
      }
      db = new DatabaseSync(target, { readOnly: true, timeout: 0 });
    } catch { db = null; }
    return db;
  };
  const setting = name => {
    if (typeof options.setting === "function") return options.setting(name);
    if (options.settings instanceof Map && options.settings.has(name)) return options.settings.get(name);
    if (options.settings && typeof options.settings === "object" && Object.hasOwn(options.settings, name)) return options.settings[name];
    const conn = openDb();
    if (conn) {
      for (const tbl of ["setting", "group_setting"]) {
        try {
          const row = conn.prepare(`SELECT value FROM ${tbl} WHERE name = ?`).get(name);
          if (row !== undefined) {
            try { return JSON.parse(row.value); } catch { return row.value; }
          }
        } catch { /* table may not exist */ }
      }
    }
    return defaults.get(name);
  };
  const close = () => { try { db?.close(); } catch { /* ignore */ } db = null; if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} tmp = null; } };
  return { setting, close };
}

async function cleanShiftLeftoversFor(env) {
  const root = env.rootDir ?? path.dirname(env.stateDir);
  const swept = await sweepShiftFolders({
    root, stateDir: env.stateDir,
    sharedDirs: env.sharedShiftDirs ?? [],
    now: env.now,
    ...(env.shiftGraceMs != null && { graceMs: env.shiftGraceMs })
  });
  return { ok: true, say: swept.removed.length ? `cleaned ${swept.removed.length} leftover shift folder(s)` : "no leftover shift folders" };
}

export async function runDoctor(options = {}) {
  const env = { stateDir: STATE, now: Date.now(), ...options };
  if (env.fix && !env.fixFolder) env.fixFolder = () => fixStateFolder(env);
  if (env.fix && !env.cleanLeftovers) env.cleanLeftovers = () => cleanShiftLeftoversFor(env);
  if (env.agent && !env.containmentAvailable) throw Error("refusing doctor --agent: isolated containment is unavailable");
  const deadline = performance.now() + (env.deadlineMs ?? DOCTOR_DEADLINE_MS);
  const remaining = () => Math.ceil(deadline - performance.now());
  const { extra, defaults } = await discoverChecks(options);
  const reader = readOnlySetting({ ...options, stateDir: env.stateDir, dbFile: env.dbFile }, defaults);
  env.setting = reader.setting;
  if (typeof env.reach !== "function") {
    env.reach = async (url, { timeoutMs = 2000 } = {}) => {
      if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;
      const ms = Math.min(timeoutMs, Math.max(50, remaining()));
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(ms), redirect: "error" });
        await res.body?.cancel?.().catch(() => {});
        return Boolean(res.ok);
      } catch {
        return false;
      }
    };
  }
  const basePlan = env.installOnly ? checks.filter(c => installChecks.some(([id]) => id === c.id)) : checks;
  const filteredExtra = env.installOnly ? extra.filter(c => c.group === "install") : extra;
  const plan = mergeChecks(basePlan, filteredExtra);
  const answers = [], next = new Set();
  try {
    for (const check of plan) {
      const { id, runbook = "hub", group = null, after = null, offline = true, ask, fix: customFix, limit } = check;
      const left = remaining(), share = Math.ceil(left * 2 / (plan.length - answers.length));
      const ms = Math.min(left, limit ?? Infinity, Math.max(50, share));
      let result = offline === false && env.offline
        ? missing("offline (hub not running)")
        : await within(ms, () => ask(env, ms));
      const [action, message] = repairs[id] ?? [];
      const safeOffline = id === "folder" || id === "leftovers";
      const canMutateOnline = !["read", "trial", "rest"].includes(env.mode) && !marked(env, "hub.down") && !marked(env, "rest");
      if (env.fix && ["look", "broken"].includes(result.state)) {
        if (action && env[action] && !(id === "board" && result.state === "broken") && (safeOffline || canMutateOnline)) {
          const done = await within(remaining(), () => env[action]());
          if (done.ok) result = { state: "ok", fixed: true, say: done.say || message };
          else if (done.say) result.say += "; " + done.say;
        } else if (typeof customFix === "function" && (offline !== false || canMutateOnline)) {
          const done = await within(remaining(), () => customFix(env));
          if (done?.ok || done?.state === "ok") result = { state: "ok", fixed: true, say: done.say || "fixed" };
          else if (done?.say) result.say = [result.say, done.say].filter(Boolean).join("; ");
        }
      }
      for (const item of result.next ?? []) next.add(mask(item));
      const state = ["ok", "look", "broken"].includes(result.state) ? result.state : "unasked";
      answers.push({ id, state, say: mask(result.say ?? ""), after, fixed: !!result.fixed, runbook, ...(group ? { group } : {}) });
    }
  } finally {
    reader.close();
  }
  const cause = answers.find(a => a.state === "broken") ?? answers.find(a => a.state === "look");
  const result = { at: env.now, ok: !cause, exitCode: cause?.state === "broken" ? 2 : cause ? 1 : 0,
    cause: cause?.id ?? null, answers, next: [...next] };
  if (env.agent) result.agent = prepareDoctorAgent({ ...env, harness: env.agent, doctorResult: result });
  return result;
}

async function containment() {
  if (process.platform === "darwin") return fs.existsSync("/usr/bin/sandbox-exec");
  if (process.platform !== "linux") return false;
  const { probeLinuxWall } = await import("../modules/env/walls.mjs");
  return (await probeLinuxWall()).ok;
}

export async function diagnose(paths, { agent, fix, port, containmentAvailable, scratchRoot, sharedShiftDirs, shiftGraceMs }) {
  const { state, boardDb, socket } = paths;
  const installed = currentVersion(paths);
  const installedRelease = installed && fs.existsSync(path.join(paths.versions, installed, "MANIFEST")) ? installed : null;
  const sharedDirs = sharedShiftDirs ?? (process.platform === "darwin" ? ["/private/tmp"] : []);
  const cleanShiftLeftovers = async (checkStray) => {
    const swept = await sweepShiftFolders({
      root: paths.root, stateDir: state, sharedDirs,
      ...(shiftGraceMs != null && { graceMs: shiftGraceMs })
    });
    const stray = checkStray ? checkStray() : 0;
    const say = swept.removed.length ? `cleaned ${swept.removed.length} leftover shift folder(s)` : "no leftover shift folders";
    return stray > 0 ? { ok: false, say: swept.removed.length ? say : undefined } : { ok: true, say };
  };
  const options = { stateDir: state, dbFile: boardDb, socketPath: socket, homeDir: paths.home, rootDir: paths.root,
    port, fix, agent, scratchRoot, installedRelease, sourceCheckout: !installedRelease,
    sharedShiftDirs: sharedDirs, ...(shiftGraceMs != null && { shiftGraceMs }),
    cleanLeftovers: () => cleanShiftLeftovers(),
    containmentAvailable: agent && (containmentAvailable ?? await containment()), offline: true };
  if (!fs.existsSync(socket)) return runDoctor(options);
  const { connect } = await import("../surface/client.mjs");
  const deadline = performance.now() + DOCTOR_DEADLINE_MS;
  let client;
  try { client = await connect({ door: socket, signal: AbortSignal.timeout(DOCTOR_DEADLINE_MS), timeout: HUB_HEALTHZ_TIMEOUT_MS }); }
  catch (error) { return runDoctor({ ...options, probeHub: () => ({ ok: false, reason: error.message }) }); }
  using active = client;
  const health = active.read("health"), harnesses = active.read("harnesses"), repos = active.read("repos"), sessions = active.read("sessions", { limit: 400 });
  const summary = (n, phrase) => answer(n ? "look" : "ok", n + " " + phrase);
  const ready = await Promise.allSettled([health, harnesses, repos, sessions]);
  const current = ready[0].value;
  const boundRepos = Array.isArray(ready[2].value) ? ready[2].value.map(r => r.user_path).filter(Boolean) : [];
  const activeSessions = new Set((ready[3].value?.rows ?? []).filter(s => s.ended == null).map(s => s.name));
  const backupWatch = current?.housekeeping?.watches?.find(w => w.name === "backup");
  let firstEventAt = null;
  if (fs.existsSync(boardDb)) {
    try {
      const db = new DatabaseSync(boardDb, { readOnly: true, timeout: 0 });
      try {
        const row = db.prepare("SELECT min(at) AS at FROM event WHERE at > 0").get();
        if (Number.isFinite(row?.at) && row.at > 0) firstEventAt = row.at;
      } finally { db.close(); }
    } catch { /* ignore unreadable or minimal schema */ }
  }
  const requireBackup = Boolean(
    current?.backup?.tried || (current?.up ?? 0) >= 26 * 3600 || backupWatch?.overdue || (backupWatch?.fails ?? 0) > 0
  );
  return await runDoctor({ ...options, offline: false, hubAlive: true, requireBackup, firstEventAt, mode: current?.mode, repos: boundRepos,
    deadlineMs: Math.max(0, deadline - performance.now()),
    probeHub: async () => ({ ok: true, version: (await health).version, rest: current.mode === "rest" }),
    checkLeftovers: async () => {
      const stray = runningAgents(paths.root).filter(row => !activeSessions.has(row.session));
      const report = await inspectShiftFolders({
        root: paths.root, stateDir: state, sharedDirs,
        ...(shiftGraceMs != null && { graceMs: shiftGraceMs })
      });
      return formatLeftovers(stray.length, report.stale.length);
    },
    cleanLeftovers: () => cleanShiftLeftovers(() => runningAgents(paths.root).filter(row => !activeSessions.has(row.session)).length),
    checkLooseEnds: async () => summary((await health).housekeeping.overdue.length, "overdue maintenance jobs"),
    checkNet: async () => summary(Object.values((await health).line.peers).filter(p => !p.online).length, "offline peer links"),
    checkWayIn: async () => {
      const entry = (await health).public;
      return entry.at ? answer(entry.ok ? "ok" : "look", entry.ok ? "public entrance checked" : "public entrance not verified") :
        answer("ok", "no public entrance configured");
    },
    inspectHarnesses: async () => ({ harnesses: doctorHarnesses(await harnesses) }),
    checkAccounts: async () => answer("ok", doctorHarnesses(await harnesses).filter(row => row.signedIn).reduce((n, row) => n + row.accounts, 0) + " configured accounts"),
    checkWork: async () => summary((await active.read("troubles", { limit: 50 })).rows.length, "open troubles"),
    makeBackup: current?.mode === "normal" && (async () => { await active.do("server.backup"); return { ok: true }; })
  });
}

export async function runOfflineDrill({ signal, lang = "en", now = Date.now(), tmpBase } = {}) {
  const { runDrillExample } = await import("../modules/watch/drill.mjs");
  return runDrillExample({ signal, lang, now, ...(tmpBase && { tmpBase }) });
}

export function doctorHarnesses(rows = []) {
  return rows
    .filter(row => row && row.id !== "play")
    .map(row => {
      const found = row.state !== "gone";
      const accounts = Number(row.accounts) || 0;
      const signedIn = found && row.state !== "bad" && row.why !== "not signed in" && accounts > 0;
      return { id: row.id, version: row.version ?? null, found, signedIn, accounts };
    });
}

const stripInternal = say => String(say ?? "").replace(/(^|;\s*)install\.[a-z]+:\s*/gi, "$1");
const ZH_IDS = {
  machine: "机器", program: "程序", folder: "目录", service: "服务", port: "端口", hub: "调度服务",
  crashes: "崩溃记录", board: "看板数据库", contents: "对象内容", backup: "备份", leftovers: "残留进程",
  "loose.ends": "维护任务", net: "网络", "way.in": "公网入口", harnesses: "Agent 程序", accounts: "账户",
  repositories: "代码仓库", work: "故障"
};
const ZH_STATES = { ok: "正常", look: "需关注", broken: "故障", unasked: "未检查" };

function zhDoctorSay(raw) {
  let s = stripInternal(raw);
  const exact = [
    [/^([0-9.]+) GB of disk and ([0-9.]+) GB of memory are free$/, "磁盘可用 $1 GB，内存可用 $2 GB"],
    [/^(.+), running from source checkout$/, "$1，从源码目录运行"],
    [/^(.+), installed release$/, "$1，已安装发行版"],
    [/^(.+), files as released$/, "$1，文件校验与发行版一致"],
    [/^(.+), no manifest supplied$/, "$1，未提供发行清单"],
    [/^folder permissions and socket path are valid$/, "目录权限与套接字路径正常"],
    [/^state folder does not exist yet$/, "状态目录尚未创建"],
    [/^expected a private state folder owned by the current user$/, "状态目录应仅归当前用户私有"],
    [/^runs since (.+?); keeper\.lock (\w+); hub\.lock (\w+)$/, (_, t, k, h) => `自 ${t} 起运行；keeper.lock ${k === "held" ? "已锁定" : k === "free" ? "空闲" : "无"}，hub.lock ${h === "held" ? "已锁定" : h === "free" ? "空闲" : "无"}`],
    [/^stopped by hand \(hub\.down\); keeper\.lock (\w+); hub\.lock (\w+)$/, (_, k, h) => `已手动停止（hub.down）；keeper.lock ${k === "held" ? "已锁定" : k === "free" ? "空闲" : "无"}，hub.lock ${h === "held" ? "已锁定" : h === "free" ? "空闲" : "无"}`],
    [/^port (\d+) held by hub$/, "端口 $1 正由调度服务使用"],
    [/^port (\d+) is free$/, "端口 $1 空闲"],
    [/^port (\d+) is held by another process$/, "端口 $1 已被其他进程占用"],
    [/^answers \/healthz \((.+)\)$/, "健康检查 /healthz 正常（$1）"],
    [/^offline \(no hub endpoint probed\)$/, "离线（未探测调度服务）"],
    [/^hub stopped by hand \(state\/hub\.down\)$/, "调度服务已手动停止（state/hub.down）"],
    [/^rest mode active \(state\/rest\)$/, "已进入休眠模式（state/rest）"],
    [/^no crash files in the last day$/, "最近一天无崩溃记录"],
    [/^whole, (\d+) MB, WAL (\d+) MB$/, "完整，$1 MB，WAL $2 MB"],
    [/^database file not present$/, "尚未生成数据库文件"],
    [/^no stored objects to verify$/, "暂无已存对象需要校验"],
    [/^verified (\d+) object\(s\)$/, "已校验 $1 个对象"],
    [/^no backups yet$/, "尚未生成备份（可运行 swarm server backup）"],
    [/^no backups found$/, "尚未生成备份（可运行 swarm server backup）"],
    [/^latest backup (.+) is unreadable: (.+)$/, (_, name, why) => `最近一次备份 ${name} 无法读取：${why}`],
    [/^latest backup (.+) is corrupt: (.+)$/, (_, name, why) => `最近一次备份 ${name} 已损坏：${why}`],
    [/^latest backup (.+) did not pass verification$/, (_, name) => `最近一次备份 ${name} 未通过校验`],
    [/^latest backup is (\d+) h old( \(> 26 h\))?$/, (_, h, old) => `最近一次备份在 ${h} 小时前${old ? "（超过 26 小时）" : ""}`],
    [/^created fresh backup$/, "已创建新的备份"],
    [/^no stray agent processes or leftover shift folders$/, "无残留 Agent 进程或会话目录"],
    [/^no stray agent processes$/, "无残留 Agent 进程"],
    [/^(\d+) stray agent process\(es\), (\d+) leftover shift folder\(s\)$/, "发现 $1 个残留 Agent 进程、$2 个残留会话目录"],
    [/^(\d+) stray agent process\(es\)$/, "发现 $1 个残留 Agent 进程"],
    [/^(\d+) leftover shift folder\(s\)$/, "发现 $1 个残留会话目录"],
    [/^cleaned (\d+) leftover shift folder\(s\)$/, "已清理 $1 个残留会话目录"],
    [/^cleaned verified owner leftovers$/, "已清理残留项"],
    [/^offline \(no process sweep\)$/, "离线（未扫描进程）"],
    [/^(\d+) overdue maintenance jobs$/, "$1 项逾期维护任务"],
    [/^offline \(hub not running\)$/, "离线（调度服务未运行）"],
    [/^(\d+) offline peer links$/, "$1 个离线节点连接"],
    [/^offline \(external network not probed\)$/, "离线（未探测外部网络）"],
    [/^no public entrance configured$/, "未配置公网入口"],
    [/^public entrance checked$/, "公网入口检查通过"],
    [/^public entrance not verified$/, "公网入口尚未验证"],
    [/^public entry not configured or offline$/, "未配置公网入口或当前离线"],
    [/^no harnesses configured$/, "尚未配置 Agent 程序"],
    [/^no harness probe configured$/, "未探测 Agent 程序"],
    [/^(\d+) configured accounts$/, "已配置 $1 个账户"],
    [/^hub unavailable$/, "调度服务不可用"],
    [/^no repositories registered$/, "尚未登记代码仓库"],
    [/^(\d+) repository\(ies\) clean$/, "$1 个代码仓库状态正常"],
    [/^(\d+) open troubles$/, "$1 个未解决故障"],
    [/^the hub rests or is stopped$/, "调度服务处于休眠或停止状态"]
  ];
  for (const [re, rep] of exact) if (re.test(s)) return s.replace(re, rep);
  return s
    .replace(/free memory low \(([0-9.]+) GB\)/g, "可用内存偏低（$1 GB）")
    .replace(/disk critically low \(([0-9.]+) GB free\)/g, "磁盘空间严重不足（剩余 $1 GB）")
    .replace(/disk low \(([0-9.]+) GB free\)/g, "磁盘空间偏低（剩余 $1 GB）")
    .replace(/not signed in/g, "未登录")
    .replace(/not found/g, "未找到")
    .replace(/, signed in$/g, "，已登录")
    .replace(/keeper\.json absent \(service not started\)/g, "未找到 keeper.json（服务尚未启动）")
    .replace(/keeper pid is not running/g, "守护进程未运行");
}

export function formatDoctorText({ answers, cause, next, agent }, { lang = "en" } = {}) {
  const zh = lang === "zh";
  const formatSay = say => zh ? zhDoctorSay(say) : stripInternal(say);
  const lines = answers.map(a => zh
    ? `${(ZH_IDS[a.id] ?? a.id).padEnd(8)}  ${(ZH_STATES[a.state] ?? a.state).padEnd(4)}  ${formatSay(a.say)}`
    : (a.id.length >= 12 ? a.id + "  " : a.id.padEnd(13)) + a.state.padEnd(8) + formatSay(a.say));
  if (cause) {
    const row = answers.find(a => a.id === cause);
    lines.push("", zh ? `原因    ${ZH_IDS[cause] ?? cause}：${formatSay(row.say)}` : `Cause   ${cause}: ${formatSay(row.say)}`);
  }
  if (next.length) lines.push((zh ? "建议    " : "Next    ") + next.join("\n        "));
  if (agent) lines.push(zh
    ? `已为 ${agent.harness} 准备脱敏诊断文件：${agent.casePath}。未启动任何 Agent。`
    : "Prepared a masked case for " + agent.harness + " at " + agent.casePath + ". No agent was started.");
  return lines.join("\n");
}

export function prepareDoctorAgent({ harness, registeredHarnesses = ["claude", "codex", "pi"],
  containmentAvailable, scratchRoot = os.tmpdir(), doctorResult, crashSummary }) {
  if (!containmentAvailable) throw Error("refusing doctor --agent: isolated containment is unavailable");
  if (!registeredHarnesses.includes(harness)) throw Error("unregistered harness for doctor --agent: " + harness);
  const dir = fs.mkdtempSync(path.join(scratchRoot, "swarm-doctor-agent-")), casePath = path.join(dir, "case.md");
  const text = ["# Offline Diagnosis Case (Masked, Read-Only)", "No live database, credentials or automatic spend are attached.",
    "## Doctor Summary", formatDoctorText(doctorResult)];
  if (crashSummary) text.push("## Latest Crash (Masked)", JSON.stringify(crashSummary, null, 2));
  fs.writeFileSync(casePath, mask(text.join("\n\n") + "\n"), { mode: 0o600 });
  return { dir, casePath, harness, liveDbMounted: false, credentialsMounted: false };
}

async function main() {
  const { dispatchProgram } = await import("../surface/program.mjs");
  const args = process.argv.slice(2), result = await dispatchProgram(["doctor", ...args]);
  console.log(args.includes("--json") ? JSON.stringify(result.json) : result.text);
  process.exitCode = result.exitCode;
}

if (import.meta.main) main().catch(error => {
  console.error(mask(error.message));
  process.exitCode = error.exitCode ?? 2;
});
