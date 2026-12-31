import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fail } from "../../core/answer.mjs";
import { atomic } from "../../core/access.mjs";
import { check as guardCheck } from "../../core/guard.mjs";
import { access, atTerminal, bindBoundedScope, levels } from "../../core/rights.mjs";
import { declare, values } from "../../core/usage.mjs";
import { allowedHosts } from "../env/serve.mjs";
import { wall, wallEnv } from "../env/walls.mjs";

const NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const VERB_RE = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const IDENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CONTROL_OR_MARKUP_RE = /[\x00-\x1f\x7f<>\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const ALLOWED_RIGHTS = new Set(["see", "say", "work", "lead"]);
const INTERPRETERS = new Set(["node", "python3", "python", "ruby"]);
export const ALLOWED_DO_VERBS = Object.freeze(new Set([
  "say", "send", "ask", "answer", "log.note",
  "task.add", "task.hold", "task.free", "task.reopen",
  "trouble.add", "trouble.note",
  "stats.mark"
]));
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_STDOUT_BYTES = 256 * 1024;
const MAX_DO_ACTIONS = 50;
const MAX_EG = 5;
const MAX_HOSTS = 32;

export const PROGRAM_EXTENSION_SQL = `
CREATE TABLE IF NOT EXISTS program_extension (
  name TEXT PRIMARY KEY,
  folder TEXT NOT NULL,
  digest TEXT NOT NULL,
  manifest TEXT NOT NULL,
  confirmed_by TEXT NOT NULL,
  confirmed_at INTEGER NOT NULL
) WITHOUT ROWID;
`;

function validatePlainLine(value, label, maxLen, { allowEmpty = false } = {}) {
  if (typeof value !== "string") fail("usage", `${label} must be a single line of plain text`);
  if (!allowEmpty && !value.trim()) fail("usage", `${label} must be non-empty`);
  if (value.length > maxLen) fail("usage", `${label} must be at most ${maxLen} characters`);
  if (CONTROL_OR_MARKUP_RE.test(value)) {
    fail("usage", `${label} must be plain single-line text without control characters or markup`);
  }
  return value.trim();
}

function normalizeInsideFile(arg, files, label) {
  if (typeof arg !== "string" || !arg.length || CONTROL_OR_MARKUP_RE.test(arg)) {
    fail("usage", `${label} must be a relative file inside the extension folder`);
  }
  if (arg.startsWith("-") || arg.startsWith("/") || arg.startsWith("\\") || arg.startsWith("~") ||
      /^[A-Za-z]:/.test(arg) || /^file:/i.test(arg)) {
    fail("usage", `${label} must be a relative file inside the extension folder`);
  }
  const norm = path.posix.normalize(arg.replaceAll("\\", "/"));
  if (!norm || norm === "." || norm === ".." || norm.startsWith("../") || norm.startsWith("/")) {
    fail("usage", `${label} must stay inside the extension folder`);
  }
  if (Array.isArray(files) && !files.includes(norm)) {
    fail("usage", `${label} (${norm}) must be a regular file inside the extension folder`);
  }
  return norm;
}

function validateRun(run, files = null) {
  if (!Array.isArray(run) || !run.length || run.some(arg => typeof arg !== "string" || !arg.length || /[\x00-\x1f\x7f]/.test(arg))) {
    fail("usage", "extension run must be a non-empty argv array of strings");
  }
  const normalized = [...run];
  let restStart = 1;
  if (INTERPRETERS.has(normalized[0])) {
    if (normalized.length < 2) fail("usage", "extension run interpreter must specify a script inside the folder");
    normalized[1] = normalizeInsideFile(normalized[1], files, "extension run script");
    restStart = 2;
  } else {
    normalized[0] = normalizeInsideFile(normalized[0], files, "extension run executable");
  }
  for (let i = restStart; i < normalized.length; i++) {
    const arg = normalized[i];
    if (arg.startsWith("/") || arg.startsWith("\\") || arg.startsWith("~") || /^[A-Za-z]:/.test(arg) ||
        /^file:/i.test(arg) || /(?:^|=)(?:\/|\\|~|file:)/i.test(arg) || /(?:^|[\\/=:;])\.\.(?:$|[\\/])/.test(arg)) {
      fail("usage", "extension run arguments must not reference paths outside the extension folder");
    }
  }
  return normalized;
}

function validateHosts(hosts) {
  if (!Array.isArray(hosts) || hosts.length > MAX_HOSTS) {
    fail("usage", "extension wants.hosts must be a list of hostnames");
  }
  const out = [];
  const seen = new Set();
  for (const entry of hosts) {
    if (typeof entry !== "string") fail("usage", "extension wants.hosts must be hostnames");
    const host = entry.trim().toLowerCase();
    if (!host || CONTROL_OR_MARKUP_RE.test(host) || net.isIP(host) || !HOST_RE.test(host) ||
        host.endsWith(".localhost") || host.endsWith(".local")) {
      fail("usage", `extension host ${JSON.stringify(entry)} must be a public DNS hostname`);
    }
    if (!seen.has(host)) {
      seen.add(host);
      out.push(host);
    }
  }
  return out;
}

function validateVerbEg(eg, verbName) {
  const list = eg === undefined ? ["swarm " + verbName.replaceAll(".", " ")] : eg;
  if (!Array.isArray(list) || !list.length || list.length > MAX_EG) {
    fail("usage", `verb ${verbName} examples must be a non-empty list of at most ${MAX_EG} commands`);
  }
  return list.map(entry => {
    const clean = validatePlainLine(entry, `verb ${verbName} example`, 120);
    if (!clean.startsWith("swarm ")) fail("usage", `verb ${verbName} examples must start with swarm`);
    return clean;
  });
}

function validateVerbAbout(about, parts, verbName) {
  if (about === undefined) return undefined;
  if (!about || typeof about !== "object" || Array.isArray(about)) {
    fail("usage", `verb ${verbName} about must be an object mapping argument names to descriptions`);
  }
  const declared = new Set(parts.map(p => p.option ?? p.word));
  const clean = {};
  for (const [key, value] of Object.entries(about)) {
    if (!declared.has(key) || Object.hasOwn(Object.prototype, key)) {
      fail("usage", `verb ${verbName} about references undeclared argument ${key}`);
    }
    clean[key] = validatePlainLine(value, `verb ${verbName} about.${key}`, 140);
  }
  return Object.keys(clean).length ? clean : undefined;
}

export function digestFolder(folder) {
  if (typeof folder !== "string" || !folder.trim()) fail("usage", "supply a folder path containing extension.json");
  let root;
  try { root = fs.realpathSync(folder); } catch { fail("missing", "extension folder does not exist"); }
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory()) fail("usage", "extension path must be a directory");

  const files = [];
  const walk = (dir, prefix) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = prefix ? prefix + "/" + entry.name : entry.name;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        let target;
        try { target = fs.realpathSync(full); } catch { fail("usage", "extension folder contains a broken symbolic link"); }
        if (target !== root && !target.startsWith(root + path.sep)) {
          fail("usage", "extension folder must not link outside itself");
        }
        fail("usage", "extension folder must not contain symbolic links");
      }
      if (st.isDirectory()) walk(full, rel);
      else if (st.isFile()) files.push({ rel, full });
      else fail("usage", "extension folder must contain only regular files and directories");
    }
  };
  walk(root, "");

  const hash = createHash("sha256");
  for (const { rel, full } of files) {
    const bytes = fs.readFileSync(full);
    hash.update("file\0" + rel + "\0" + bytes.length + "\0");
    hash.update(bytes);
    hash.update("\0");
  }
  return { root, digest: hash.digest("hex"), files: files.map(f => f.rel) };
}

function validateManifest(raw, hub, existingName = null, files = null) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("usage", "extension.json must be a JSON object");
  const { name, version, run, about = "", wants, events = [], verbs } = raw;
  if (typeof name !== "string" || !NAME_RE.test(name) || Object.hasOwn(Object.prototype, name)) {
    fail("usage", "extension name must be lowercase letters, digits or hyphens");
  }
  if (Object.hasOwn(hub.modules, name)) fail("clash", "extension name cannot replace built-in module " + name);
  const cleanVersion = validatePlainLine(version, "extension version", 40);
  const cleanRun = validateRun(run, files);
  const cleanAbout = validatePlainLine(about, "extension about", 200, { allowEmpty: true });
  if (!wants || typeof wants !== "object" || Array.isArray(wants)) fail("usage", "extension must declare wants");
  if (wants.right === "admin" || wants.right === "own") fail("right", "an extension cannot request admin or own rights");
  if (!ALLOWED_RIGHTS.has(wants.right)) fail("usage", "extension wants.right must be one of see, say, work, lead");
  if (!Array.isArray(wants.zones) || !wants.zones.length || wants.zones.some(z => typeof z !== "string" || !z.trim() || z === "*" || CONTROL_OR_MARKUP_RE.test(z))) {
    fail("usage", "extension wants.zones must list one or more named zones");
  }
  const hosts = validateHosts(wants.hosts ?? []);
  const secrets = wants.secrets ?? [];
  if (!Array.isArray(secrets) || secrets.some(s => typeof s !== "string" || !IDENT_RE.test(s))) {
    fail("usage", "extension wants.secrets must be valid secret names");
  }
  if (!Array.isArray(events) || events.some(e => typeof e !== "string" || !IDENT_RE.test(e))) {
    fail("usage", "extension events must be valid event names");
  }
  if (!verbs || typeof verbs !== "object" || Array.isArray(verbs) || !Object.keys(verbs).length) {
    fail("usage", "extension must declare at least one verb");
  }

  const maxLevel = levels.indexOf(wants.right);
  const extra = new Set(hub.handles.keys());
  const readCommands = new Set([...hub.reads.values()].map(r => r.command).filter(Boolean));
  const normalizedVerbs = {};
  for (const [verbName, spec] of Object.entries(verbs)) {
    if (!VERB_RE.test(verbName) || !verbName.startsWith(name + ".")) {
      fail("usage", `extension verb ${verbName} must start with ${name}.`);
    }
    const existingVerb = hub.verbs.get(verbName);
    if (readCommands.has(verbName) || (existingVerb && existingVerb.programExtension !== (existingName ?? name))) {
      fail("clash", "extension verb collides with existing command " + verbName);
    }
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) fail("usage", "invalid verb spec for " + verbName);
    const right = spec.right ?? wants.right;
    if (right === "admin" || right === "own") fail("right", "an extension verb cannot require admin or own rights");
    if (!ALLOWED_RIGHTS.has(right) || levels.indexOf(right) > maxLevel) {
      fail("usage", `verb ${verbName} right must not exceed wants.right (${wants.right})`);
    }
    const say = validatePlainLine(spec.say, `verb ${verbName} say`, 90);
    const argsUsage = typeof spec.args === "string" ? spec.args : "";
    let parts;
    try { parts = declare(argsUsage, { extra }); }
    catch (error) { fail("usage", `verb ${verbName} args: ${error.message}`); }
    const eg = validateVerbEg(spec.eg, verbName);
    const cleanVerbAbout = validateVerbAbout(spec.about, parts, verbName);
    normalizedVerbs[verbName] = { say, args: argsUsage, right, eg, ...(cleanVerbAbout ? { about: cleanVerbAbout } : {}) };
  }
  return {
    name, version: cleanVersion, run: cleanRun, about: cleanAbout,
    wants: { right: wants.right, zones: [...new Set(wants.zones.map(z => z.trim()))], hosts, secrets: [...secrets] },
    events: [...events],
    verbs: normalizedVerbs
  };
}

export function inspectExtensionFolder(hub, folder, existingName = null) {
  const { root, digest, files } = digestFolder(folder);
  const manifestPath = path.join(root, "extension.json");
  if (!files.includes("extension.json")) fail("usage", "extension folder is missing extension.json");
  let raw;
  try { raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")); }
  catch (error) { fail("usage", "invalid extension.json: " + error.message); }
  const manifest = validateManifest(raw, hub, existingName, files);
  return { root, digest, files, manifest };
}

function intersectExtensionScope(hub, caller, wants, extName) {
  const callerScope = access(hub, caller);
  const extCap = Math.min(levels.indexOf(wants.right), 4);
  const reach = new Map();
  for (const zone of wants.zones) {
    const row = hub.tables.zone?.get(zone);
    if (!row || row.isolated) continue;
    const callerLevel = callerScope.all ? 5 : (callerScope.reach.get(zone) ?? 0);
    const level = Math.min(callerLevel, extCap);
    if (level > 0) reach.set(zone, level);
  }
  return {
    all: false,
    human: false,
    global: 0,
    shelf: false,
    reach,
    names: new Set(["ext:" + extName]),
    canFinish: () => false,
    rootPlan: null,
    rootLead: false
  };
}

function sanitizeArgs(args) {
  const out = {};
  for (const [key, value] of Object.entries(args ?? {})) {
    if (value === undefined || typeof value === "function") continue;
    out[key] = value;
  }
  return out;
}

function screenValue(hub, value, boundedWho, zone, verbName) {
  if (typeof value === "string") {
    const res = guardCheck(hub, { text: value, from: boundedWho, where: "message", zone, place: verbName, self: false });
    if (res.action === "refuse" || res.action === "hold") {
      fail("content", res.say ?? "extension output was blocked by guard");
    }
    return res.text;
  }
  if (Array.isArray(value)) return value.map(v => screenValue(hub, v, boundedWho, zone, verbName));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = screenValue(hub, v, boundedWho, zone, verbName);
    return out;
  }
  return value;
}

function activeRuns(hub) {
  return hub.live.programExtRuns ??= new Map();
}

function abortExtensionRuns(hub, extName) {
  const set = activeRuns(hub).get(extName);
  if (!set) return;
  for (const ctl of set) ctl.abort();
  set.clear();
  activeRuns(hub).delete(extName);
}

export async function runExternalProcess(hub, folder, manifest, payload, signal, { wallFn = wall, proxyFn = allowedHosts } = {}) {
  const timeoutMs = Math.max(50, Number(hub.live.extensionTimeoutMs ?? DEFAULT_TIMEOUT_MS));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-ext-"));
  const scratchHome = path.join(scratch, "home");
  const scratchTmp = path.join(scratch, "tmp");
  const proxyDir = path.join(scratch, "proxy");
  fs.mkdirSync(scratchHome, { recursive: true, mode: 0o700 });
  fs.mkdirSync(scratchTmp, { recursive: true, mode: 0o700 });
  fs.mkdirSync(proxyDir, { recursive: true, mode: 0o700 });

  let hostProxy = null;
  try {
    const hosts = validateHosts(manifest.wants?.hosts ?? []);
    const rawArgv = manifest.run[0] === "node"
      ? [process.execPath, ...manifest.run.slice(1)]
      : INTERPRETERS.has(manifest.run[0])
        ? [...manifest.run]
        : [path.join(folder, manifest.run[0]), ...manifest.run.slice(1)];

    let argv;
    let env = {
      PATH: process.env.PATH ?? "",
      HOME: scratchHome,
      TMPDIR: scratchTmp,
      LANG: process.env.LANG ?? ""
    };
    try {
      if (hosts.length) hostProxy = await proxyFn(hosts, proxyDir);
      const walled = await wallFn({
        place: folder,
        cwd: folder,
        readOnly: true,
        home: scratchHome,
        temp: scratchTmp,
        net: hosts.length ? hosts : "none",
        ...(hostProxy?.access ?? {}),
        cores: 1,
        memory: 0.25
      });
      const place = { wrap: walled.wrap, vars: env };
      hostProxy?.apply?.(place);
      argv = place.wrap(rawArgv);
      env = wallEnv(argv, place.vars);
    } catch (error) {
      fail("broken", "extension sandbox unavailable: " + (error?.message ?? String(error)));
    }

    return await new Promise((resolve, reject) => {
      const child = spawn(argv[0], argv.slice(1), {
        cwd: folder,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        env
      });
      let settled = false, out = "", stderr = "";
      const killHard = () => {
        try { if (child.pid) process.kill(child.pid, "SIGKILL"); } catch { /* gone */ }
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      };
      const done = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener?.("abort", onAbort);
        if (err) reject(err);
        else resolve(value);
      };
      const onAbort = () => {
        killHard();
        done(Object.assign(Error("extension call aborted"), { code: "away", status: 503 }));
      };
      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener?.("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        killHard();
        done(Object.assign(Error(`extension ${manifest.name} timed out after ${Math.max(1, Math.round(timeoutMs / 1000))} s`), { code: "time", status: 504 }));
      }, timeoutMs);
      timer.unref?.();

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", chunk => {
        out += chunk;
        if (Buffer.byteLength(out) > MAX_STDOUT_BYTES) {
          killHard();
          done(Object.assign(Error("extension output exceeded size limit"), { code: "large", status: 413 }));
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", chunk => {
        if (stderr.length < 4096) stderr += chunk.slice(0, 4096 - stderr.length);
      });
      child.on("error", err => done(Object.assign(Error("extension failed to start: " + err.message), { code: "broken", status: 500 })));
      child.on("close", code => {
        if (settled) return;
        if (code !== 0) {
          return done(Object.assign(Error(`extension ${manifest.name} exited with code ${code}${stderr.trim() ? ": " + stderr.trim().slice(0, 200) : ""}`), { code: "broken", status: 500 }));
        }
        try {
          const parsed = JSON.parse(out.trim() || "{}");
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return done(Object.assign(Error("extension must return a JSON object"), { code: "broken", status: 500 }));
          }
          done(null, parsed);
        } catch {
          done(Object.assign(Error("extension returned invalid JSON"), { code: "broken", status: 500 }));
        }
      });
      try { child.stdin.end(JSON.stringify(payload)); } catch { /* ignore */ }
    });
  } finally {
    if (hostProxy) {
      try { await hostProxy.close(); } catch { /* ignore */ }
    }
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

async function runProgramVerb(hub, extName, verbName, args, caller) {
  const row = hub.tables.program_extension.get(extName);
  if (!row) fail("missing", `extension ${extName} is no longer installed`);

  let current;
  try { current = digestFolder(row.folder); }
  catch (error) {
    fail("state", `extension ${extName} cannot be verified (${error.message}); the owner must confirm it again`);
  }
  if (current.digest !== row.digest) {
    fail("state", `extension ${extName} changed on disk; confirm new digest ${current.digest} with swarm extension add`);
  }

  const manifest = row.manifest;
  validateRun(manifest.run, current.files);
  const verbSpec = manifest.verbs?.[verbName];
  if (!verbSpec) fail("missing", `there is no ${verbName.replace(".", " ")} (swarm help)`);

  const preScope = intersectExtensionScope(hub, caller, manifest.wants, extName);
  const reqLevel = levels.indexOf(verbSpec.right);
  if (![...preScope.reach.values()].some(lvl => lvl >= reqLevel)) {
    fail("right", `extension ${extName} has no granted zone with ${verbSpec.right} rights for this caller`);
  }

  const payload = {
    verb: verbName,
    args: sanitizeArgs(args),
    caller: { name: caller.name, person: caller.person, role: caller.role, zone: caller.zone ?? null }
  };

  const runCtl = new AbortController();
  const runs = activeRuns(hub);
  let set = runs.get(extName);
  if (!set) { set = new Set(); runs.set(extName, set); }
  set.add(runCtl);

  const signals = [runCtl.signal, caller.signal, hub.signal].filter(Boolean);
  const combined = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  let response;
  try {
    response = await runExternalProcess(hub, row.folder, manifest, payload, combined);
  } finally {
    set.delete(runCtl);
    if (!set.size) runs.delete(extName);
  }

  const actions = response.do ?? [];
  if (!Array.isArray(actions)) fail("usage", "extension response field do must be an array");
  if (actions.length > MAX_DO_ACTIONS) fail("large", "extension returned too many actions");

  const commitFn = typeof caller.commit === "function" ? caller.commit : (task => hub.commit(task));
  return commitFn(() => {
    const liveRow = hub.tables.program_extension.get(extName);
    if (!liveRow) fail("missing", `extension ${extName} is no longer installed`);
    if (liveRow.digest !== row.digest || liveRow.folder !== row.folder || hub.resting.has("ext:" + extName)) {
      fail("state", `extension ${extName} changed while running; retry after confirming`);
    }
    let after;
    try { after = digestFolder(liveRow.folder); }
    catch { fail("state", `extension ${extName} cannot be verified`); }
    if (after.digest !== row.digest) {
      fail("state", `extension ${extName} changed on disk while running`);
    }

    const scope = intersectExtensionScope(hub, caller, liveRow.manifest.wants, extName);
    if (![...scope.reach.values()].some(lvl => lvl >= reqLevel)) {
      fail("right", `extension ${extName} no longer has granted ${verbSpec.right} rights for this caller`);
    }
    const boundedWho = bindBoundedScope(caller, scope, { name: "ext:" + extName, extension: extName });
    const firstZone = [...scope.reach.keys()][0] ?? null;
    const results = [];
    for (const action of actions) {
      if (!action || typeof action !== "object" || typeof action.verb !== "string" || !action.verb.trim()) {
        fail("usage", "each extension action must specify a verb name");
      }
      const targetVerb = hub.verbs.get(action.verb);
      if (targetVerb?.programExtension) {
        fail("right", "an extension cannot call another extension verb");
      }
      if (!ALLOWED_DO_VERBS.has(action.verb)) {
        fail("right", `extension cannot call ${action.verb}`);
      }
      const res = atomic(hub, action.verb, { args: action.args ?? {}, ...(caller.dry ? { dry: true } : {}) }, boundedWho);
      results.push({ verb: action.verb, result: res });
    }
    const answer = response.answer !== undefined ? screenValue(hub, response.answer, boundedWho, firstZone, verbName) : null;
    return { extension: extName, verb: verbName, answer, done: results };
  });
}

export function unregisterProgramVerbs(hub, extName) {
  for (const [name, fn] of [...hub.verbs.entries()]) {
    if (fn.programExtension === extName) hub.verbs.delete(name);
  }
}

export function registerProgramVerbs(hub, row) {
  unregisterProgramVerbs(hub, row.name);
  const manifest = row.manifest;
  const extra = new Set(hub.handles.keys());
  const wantsZones = manifest.wants?.zones ?? [];
  for (const [verbName, spec] of Object.entries(manifest.verbs ?? {})) {
    const parts = declare(spec.args ?? "", { extra });
    const verbRight = spec.right ?? manifest.wants.right;
    const reqLevel = levels.indexOf(verbRight);
    const say = validatePlainLine(spec.say, `verb ${verbName} say`, 90);
    const eg = validateVerbEg(spec.eg, verbName);
    const about = validateVerbAbout(spec.about, parts, verbName);
    const handleArgs = parts
      .filter(p => p.kinds.some(k => !values.has(k) && !k.startsWith("(")))
      .map(p => p.option ?? p.word);
    hub.verbs.set(verbName, {
      name: verbName,
      module: "extension",
      programExtension: row.name,
      at: "here",
      waits: true,
      async: true,
      right: verbRight,
      place(args, caller, window) {
        if (handleArgs.some(k => args[k] != null)) return undefined;
        if (args.zone) return args.zone;
        if (caller.zone && wantsZones.includes(caller.zone)) return caller.zone;
        const scope = window.access;
        const granted = wantsZones.filter(z => {
          const zr = window.tables.zone?.get(z);
          if (!zr || zr.isolated) return false;
          return scope ? (scope.all || (scope.reach.get(z) ?? 0) >= reqLevel) : true;
        });
        return granted.length ? granted : wantsZones[0];
      },
      say,
      args: spec.args ?? "",
      eg,
      ...(about ? { about } : {}),
      parts,
      async run(h, args, caller) {
        return runProgramVerb(h, row.name, verbName, args, caller);
      }
    });
  }
}

export function loadProgramExtensions(hub) {
  if (!hub.tables.program_extension) return;
  for (const row of hub.tables.program_extension.all()) {
    try {
      const current = digestFolder(row.folder);
      if (current.digest !== row.digest) {
        hub.resting.set("ext:" + row.name, "extension folder changed; confirm digest again");
        continue;
      }
      validateRun(row.manifest?.run, current.files);
      validateHosts(row.manifest?.wants?.hosts ?? []);
      registerProgramVerbs(hub, row);
    } catch (error) {
      hub.resting.set("ext:" + row.name, error.message);
    }
  }
}

export function addProgramExtension(hub, { folder, digest: givenDigest }, caller) {
  const zh = caller?.lang === "zh";
  if (!atTerminal(caller)) {
    fail("right", zh
      ? "只有本机所有者在终端中可以添加扩展。"
      : "only the local owner at the terminal can add an extension");
  }
  const { root, digest, files, manifest } = inspectExtensionFolder(hub, folder);
  const verbNames = Object.keys(manifest.verbs);
  if (!givenDigest) {
    return {
      confirmed: false,
      name: manifest.name,
      version: manifest.version,
      folder: root,
      digest,
      files: files.length,
      about: manifest.about,
      wants: manifest.wants,
      events: manifest.events,
      verbs: verbNames,
      say: zh
        ? `扩展 ${manifest.name} ${manifest.version}（摘要 ${digest}）尚未启用，请核对内容后带 --digest 确认。`
        : `Extension ${manifest.name} ${manifest.version} (digest ${digest}) is not active yet; confirm with --digest.`,
      next: `swarm extension add ${root} --digest ${digest}`
    };
  }
  if (givenDigest.trim().toLowerCase() !== digest) {
    fail("clash", zh
      ? `扩展目录内容与摘要不符，当前摘要为 ${digest}，请重新核对。`
      : `extension folder digest mismatch; current digest is ${digest}`);
  }
  const record = {
    name: manifest.name,
    folder: root,
    digest,
    manifest,
    confirmed_by: caller.person ?? caller.name,
    confirmed_at: hub.now()
  };
  hub.tables.program_extension.put(record);
  if (!caller?.dry) {
    hub.after(() => {
      abortExtensionRuns(hub, manifest.name);
      hub.resting.delete("ext:" + manifest.name);
      registerProgramVerbs(hub, record);
    });
  }
  return {
    confirmed: true,
    name: manifest.name,
    version: manifest.version,
    folder: root,
    digest,
    wants: manifest.wants,
    verbs: verbNames,
    say: zh
      ? `已确认并启用扩展 ${manifest.name}（${verbNames.join(", ")}）。`
      : `Confirmed and enabled extension ${manifest.name} (${verbNames.join(", ")}).`
  };
}

export function dropProgramExtension(hub, { name }, caller) {
  const zh = caller?.lang === "zh";
  if (!atTerminal(caller)) {
    fail("right", zh
      ? "只有本机所有者在终端中可以移除扩展。"
      : "only the local owner at the terminal can remove an extension");
  }
  const row = hub.tables.program_extension.get(name);
  if (!row) fail("missing", "there is no such program extension");
  hub.tables.program_extension.drop(name);
  if (!caller?.dry) {
    hub.after(() => {
      abortExtensionRuns(hub, name);
      hub.resting.delete("ext:" + name);
      unregisterProgramVerbs(hub, name);
    });
  }
  return {
    name,
    dropped: true,
    say: zh ? `已移除扩展 ${name}。` : `Removed extension ${name}.`
  };
}
