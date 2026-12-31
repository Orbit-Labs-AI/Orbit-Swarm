import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fail } from "../../core/answer.mjs";
import { atomic } from "../../core/access.mjs";
import { check as guardCheck } from "../../core/guard.mjs";
import { access, bindBoundedScope, levels } from "../../core/rights.mjs";
import { declare } from "../../core/usage.mjs";
import { wall } from "../env/walls.mjs";

const NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const VERB_RE = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;
const ALLOWED_RIGHTS = new Set(["see", "say", "work", "lead"]);
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_STDOUT_BYTES = 256 * 1024;
const MAX_DO_ACTIONS = 50;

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

function validateManifest(raw, hub, existingName = null) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("usage", "extension.json must be a JSON object");
  const { name, version, run, about = "", wants, events = [], verbs } = raw;
  if (typeof name !== "string" || !NAME_RE.test(name) || Object.hasOwn(Object.prototype, name)) {
    fail("usage", "extension name must be lowercase letters, digits or hyphens");
  }
  if (Object.hasOwn(hub.modules, name)) fail("clash", "extension name cannot replace built-in module " + name);
  if (typeof version !== "string" || !version.trim()) fail("usage", "extension version must be a non-empty string");
  if (!Array.isArray(run) || !run.length || run.some(arg => typeof arg !== "string" || !arg.length || /[\0\r\n]/.test(arg))) {
    fail("usage", "extension run must be a non-empty argv array of strings");
  }
  if (typeof about !== "string" || about.length > 200 || /[\r\n]/.test(about)) {
    fail("usage", "extension about must be a single line of at most 200 characters");
  }
  if (!wants || typeof wants !== "object" || Array.isArray(wants)) fail("usage", "extension must declare wants");
  if (wants.right === "admin" || wants.right === "own") fail("right", "an extension cannot request admin or own rights");
  if (!ALLOWED_RIGHTS.has(wants.right)) fail("usage", "extension wants.right must be one of see, say, work, lead");
  if (!Array.isArray(wants.zones) || !wants.zones.length || wants.zones.some(z => typeof z !== "string" || !z.trim() || z === "*")) {
    fail("usage", "extension wants.zones must list one or more named zones");
  }
  const hosts = wants.hosts ?? [];
  const secrets = wants.secrets ?? [];
  if (!Array.isArray(hosts) || hosts.some(h => typeof h !== "string" || !h.trim())) fail("usage", "extension wants.hosts must be strings");
  if (!Array.isArray(secrets) || secrets.some(s => typeof s !== "string" || !s.trim())) fail("usage", "extension wants.secrets must be strings");
  if (!Array.isArray(events) || events.some(e => typeof e !== "string" || !e.trim())) fail("usage", "extension events must be strings");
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
    if (!spec || typeof spec !== "object") fail("usage", "invalid verb spec for " + verbName);
    const right = spec.right ?? wants.right;
    if (right === "admin" || right === "own") fail("right", "an extension verb cannot require admin or own rights");
    if (!ALLOWED_RIGHTS.has(right) || levels.indexOf(right) > maxLevel) {
      fail("usage", `verb ${verbName} right must not exceed wants.right (${wants.right})`);
    }
    const say = spec.say;
    if (typeof say !== "string" || !say.trim() || say.length > 90 || /[\r\n]/.test(say)) {
      fail("usage", `verb ${verbName} say must be one line of at most 90 characters`);
    }
    const eg = Array.isArray(spec.eg) && spec.eg.length ? spec.eg : ["swarm " + verbName.replaceAll(".", " ")];
    if (eg.some(s => typeof s !== "string" || !s.startsWith("swarm "))) {
      fail("usage", `verb ${verbName} examples must start with swarm`);
    }
    const argsUsage = typeof spec.args === "string" ? spec.args : "";
    let parts;
    try { parts = declare(argsUsage, { extra }); }
    catch (error) { fail("usage", `verb ${verbName} args: ${error.message}`); }
    normalizedVerbs[verbName] = { say, args: argsUsage, right, eg, about: spec.about, parts };
  }
  return {
    name, version, run: [...run], about,
    wants: { right: wants.right, zones: [...new Set(wants.zones)], hosts: [...hosts], secrets: [...secrets] },
    events: [...events],
    verbs: Object.fromEntries(Object.entries(normalizedVerbs).map(([k, v]) => [k, { say: v.say, args: v.args, right: v.right, eg: v.eg, ...(v.about ? { about: v.about } : {}) }]))
  };
}

export function inspectExtensionFolder(hub, folder, existingName = null) {
  const { root, digest, files } = digestFolder(folder);
  const manifestPath = path.join(root, "extension.json");
  if (!files.includes("extension.json")) fail("usage", "extension folder is missing extension.json");
  let raw;
  try { raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")); }
  catch (error) { fail("usage", "invalid extension.json: " + error.message); }
  const manifest = validateManifest(raw, hub, existingName);
  return { root, digest, files, manifest };
}

function intersectExtensionScope(hub, caller, wants) {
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
    names: new Set([caller.name]),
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

async function runExternalProcess(hub, folder, manifest, payload, signal) {
  const timeoutMs = Math.max(50, Number(hub.live.extensionTimeoutMs ?? DEFAULT_TIMEOUT_MS));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-ext-"));
  const scratchHome = path.join(scratch, "home");
  const scratchTmp = path.join(scratch, "tmp");
  fs.mkdirSync(scratchHome, { recursive: true, mode: 0o700 });
  fs.mkdirSync(scratchTmp, { recursive: true, mode: 0o700 });

  try {
    const rawArgv = [manifest.run[0] === "node" ? process.execPath : manifest.run[0], ...manifest.run.slice(1)];
    let argv = rawArgv;
    if (hub.live.extensionSandbox !== false && (process.platform === "darwin" || process.platform === "linux")) {
      try {
        const walled = await wall({
          place: folder,
          cwd: folder,
          readOnly: true,
          home: scratchHome,
          temp: scratchTmp,
          net: manifest.wants.hosts?.length ? "all" : "none",
          cores: 1,
          memory: 256
        });
        argv = walled.wrap(rawArgv);
      } catch { /* fall back to stripped process env when native sandbox is unavailable */ }
    }
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: scratchHome,
      TMPDIR: scratchTmp,
      LANG: process.env.LANG ?? ""
    };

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
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

async function runProgramVerb(hub, extName, verbName, args, caller) {
  const row = hub.tables.program_extension.get(extName);
  if (!row) fail("missing", `extension ${extName} is no longer installed`);

  let current;
  try { current = digestFolder(row.folder); }
  catch (error) {
    fail("state", `extension ${extName} cannot be verified (${error.message}); an administrator must confirm it again`);
  }
  if (current.digest !== row.digest) {
    fail("state", `extension ${extName} changed on disk; confirm new digest ${current.digest} with swarm extension add`);
  }

  const manifest = row.manifest;
  const verbSpec = manifest.verbs?.[verbName];
  if (!verbSpec) fail("missing", `there is no ${verbName.replace(".", " ")} (swarm help)`);

  const preScope = intersectExtensionScope(hub, caller, manifest.wants);
  const reqLevel = levels.indexOf(verbSpec.right);
  if (![...preScope.reach.values()].some(lvl => lvl >= reqLevel)) {
    fail("right", `extension ${extName} has no granted zone with ${verbSpec.right} rights for this caller`);
  }

  const payload = {
    verb: verbName,
    args: sanitizeArgs(args),
    caller: { name: caller.name, person: caller.person, role: caller.role, zone: caller.zone ?? null }
  };
  const combined = caller.signal && hub.signal ? AbortSignal.any([caller.signal, hub.signal]) : (caller.signal ?? hub.signal);
  const response = await runExternalProcess(hub, row.folder, manifest, payload, combined);

  const actions = response.do ?? [];
  if (!Array.isArray(actions)) fail("usage", "extension response field do must be an array");
  if (actions.length > MAX_DO_ACTIONS) fail("large", "extension returned too many actions");

  const commitFn = typeof caller.commit === "function" ? caller.commit : (task => hub.commit(task));
  return commitFn(() => {
    const scope = intersectExtensionScope(hub, caller, manifest.wants);
    const boundedWho = bindBoundedScope(caller, scope);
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
  for (const [verbName, spec] of Object.entries(manifest.verbs ?? {})) {
    const parts = declare(spec.args ?? "", { extra });
    hub.verbs.set(verbName, {
      name: verbName,
      module: "extension",
      programExtension: row.name,
      at: "here",
      waits: true,
      async: true,
      right: spec.right ?? manifest.wants.right,
      say: spec.say,
      args: spec.args ?? "",
      eg: spec.eg,
      ...(spec.about ? { about: spec.about } : {}),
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
      registerProgramVerbs(hub, row);
    } catch (error) {
      hub.resting.set("ext:" + row.name, error.message);
    }
  }
}

export function addProgramExtension(hub, { folder, digest: givenDigest }, caller) {
  const { root, digest, files, manifest } = inspectExtensionFolder(hub, folder);
  const zh = caller?.lang === "zh";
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
  hub.resting.delete("ext:" + manifest.name);
  registerProgramVerbs(hub, record);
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
  const row = hub.tables.program_extension.get(name);
  if (!row) fail("missing", "there is no such program extension");
  hub.tables.program_extension.drop(name);
  hub.resting.delete("ext:" + name);
  unregisterProgramVerbs(hub, name);
  const zh = caller?.lang === "zh";
  return {
    name,
    dropped: true,
    say: zh ? `已移除扩展 ${name}。` : `Removed extension ${name}.`
  };
}
