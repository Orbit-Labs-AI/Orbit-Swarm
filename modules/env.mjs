import { hash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { AGENTS, CODE, STATE, shiftFolderPath } from "../core/paths.mjs";
import { readShiftOwner, writeShiftOwner } from "../host/shift-folder.mjs";
import { bootID, occupiedShiftFolders } from "../host/identity.mjs";
import { extractArchiveSafe } from "../core/tar.mjs";
import { stateDirOf } from "../core/move.mjs";
import { environment, types } from "./env/types.mjs";
import { evidence, manifest, prepare, sweep } from "./env/cache.mjs";
import { allowedHosts, services, servicePlans } from "./env/serve.mjs";
import { wall } from "./env/walls.mjs";
import { secretsFor, variable } from "./env/secret.mjs";

const digest = object => "sha256:" + hash("sha256", JSON.stringify(object), "hex");
export const cache = path.join(STATE, "packages");
const toolsPath = [...new Set([path.dirname(process.execPath), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"])].join(":");

function variables(env, spec) {
  const { needs, ports, run, seed, sourceDate } = spec;
  const vars = { PATH: env.image ? "/usr/local/bin:/usr/bin:/bin" : toolsPath, LANG: "C.UTF-8", TZ: "UTC" };
  const entries = Array.isArray(env.vars) ? env.vars.map(entry => {
    const at = entry.indexOf("=");
    return at < 0 ? [entry, vars[entry]] : [entry.slice(0, at), entry.slice(at + 1)];
  }) : Object.entries(env.vars);
  for (const [key, val] of entries) {
    if (!Object.hasOwn(vars, key)) variable(key);
    if (typeof val !== "string" || key === "PATH" && val !== vars.PATH) throw Error("unavailable environment variable " + key);
    vars[key] = val;
  }
  return { ...vars, SWARM_RUN: String(run), SWARM_CORES: String(needs.cores), SWARM_MEMORY: String(needs.memory),
    SWARM_SEED: String(seed), SWARM_PORT: String(ports?.[0] ?? 0), SOURCE_DATE_EPOCH: String(sourceDate ?? 0) };
}

async function inspect(launch, place, argv) {
  let text = "";
  const { code } = await launch.exec(place, argv, { output: (_, chunk) => {
    if (text.length > 8192) throw Error("tool version output too long");
    text += chunk.toString();
  } });
  const detail = text.trim().split("\n")[0]?.slice(0, 160);
  if (code !== 0) throw Object.assign(Error("wall or tool unavailable: " + argv[0] + (detail ? " (" + detail + ")" : "")), { code: "tool.missing", tool: argv[0] });
  return text.trim();
}

async function toolsOf(launch, place, env) {
  const wanted = { ...env.tools };
  for (const cmd of env.setup ?? []) {
    const name = cmd.trim().split(/\s+/)[0];
    if (name === "npm" || name === "node") wanted.node ??= "*";
    if (/^(npm|pip3?|python3?|uv|cargo|go|gem|mvn)$/.test(name)) wanted[name] ??= "*";
  }
  const versions = {};
  await inspect(launch, place, ["/bin/sh", "-c", ":"]);
  for (const [name, need] of Object.entries(wanted)) {
    if (!/^[a-zA-Z][\w.-]*$/.test(name)) throw Error("invalid tool name");
    const version = await inspect(launch, place, [name, "--version"]);
    if (!version) throw Error("no version for " + name);
    const actual = version.match(/\d+(?:\.\d+)*/)?.[0];
    const expected = /^(>=|=)?(\d+(?:\.\d+)*)$/.exec(need);
    if (need !== "*" && (!expected || !actual || (expected[1] === ">="
      ? actual.localeCompare(expected[2], "en", { numeric: true }) < 0 : actual !== expected[2]))) throw Error(name + " needs " + need);
    versions[name] = version;
  }
  return versions;
}

async function source(hub, spec, env, cwd) {
  if (env.base === "folder") {
    await fs.mkdir(cwd);
    for (const [name, data] of Object.entries(await evidence(spec.cwd, spec.files))) {
      const file = path.join(cwd, name);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, data, { flag: "wx" });
    }
    return;
  }
  const { repo, zone, commit, reads, task, session } = spec;
  if (!commit) throw Error("a clean check needs a pinned commit");
  if (spec.bundle) {
    extractArchiveSafe(await hub.objects.get(spec.bundle), "gz", cwd);
    return { input: spec.bundle, sourceDate: spec.sourceDate };
  }
  const copy = await hub.modules.repo.place(hub, { repo, zone, commit, reads, task, session, role: "run", epoch: spec.epoch,
    lfs: env.lfs, submodules: env.submodules });
  if (!copy?.drop) throw Error("a clean checkout is unavailable");
  const pinned = !reads && !!copy.objects;
  if (pinned) spec.launch.onClose(() => copy.drop());
  try {
    if (reads && (copy.git !== false || await fs.stat(path.join(copy.cwd, ".git")).then(() => true, e => {
      if (e.code !== "ENOENT") throw e;
      return false;
    }))) throw Error("reads must export files without a repository");
    await fs.cp(copy.cwd, cwd, { recursive: true, verbatimSymlinks: true });
    return { input: copy.input, sourceDate: copy.sourceDate, store: pinned ? copy.objects : undefined };
  } finally { if (!pinned) await copy.drop(); }
}

function parseId(value) {
  try { return JSON.parse(value); } catch { return String(value); }
}

function boardId(hub) {
  if (hub.live.boardId) return hub.live.boardId;
  const saved = hub.store?.value("SELECT value FROM setting WHERE name = 'board.id'");
  if (saved) return hub.live.boardId = parseId(saved);
  const id = hub.ledger?.solo ?? hub.localLedger?.name ?? hub.ledger?.name ?? randomUUID();
  if (hub.store && !hub.store.readOnly) {
    hub.store.run("INSERT OR IGNORE INTO setting (name, value) VALUES ('board.id', ?)", JSON.stringify(id));
    const stored = hub.store.value("SELECT value FROM setting WHERE name = 'board.id'");
    if (stored) return hub.live.boardId = parseId(stored);
  }
  return hub.live.boardId = id;
}

function shiftFolder(hub, ref) {
  return shiftFolderPath(boardId(hub), stateDirOf(hub), ref);
}

function shiftTrackKey(ref) {
  const name = ref?.session?.name ?? ref?.shift?.session;
  const n = ref?.shift?.n;
  return name && Number.isSafeInteger(n) ? name + "/" + n : null;
}

function trackShiftFolder(hub, key, folder) {
  if (!key || !folder) return;
  const map = hub.live.shiftFolders ??= new Map();
  let set = map.get(key);
  if (!set) { set = new Set(); map.set(key, set); }
  set.add(folder);
}

export function active(hub) {
  const out = new Set();
  for (const set of hub.live?.shiftFolders?.values() ?? []) {
    for (const folder of set) out.add(folder);
  }
  return out;
}

async function drop(hub, ref) {
  const targets = new Set();
  const key = shiftTrackKey(ref);
  if (key && hub.live?.shiftFolders?.has(key)) {
    for (const folder of hub.live.shiftFolders.get(key)) targets.add(folder);
    hub.live.shiftFolders.delete(key);
  }
  if (ref?.session?.name && ref?.lease && Number.isSafeInteger(ref?.shift?.n)) {
    const sd = stateDirOf(hub);
    const dirs = new Set([sd]);
    try { dirs.add(realpathSync(sd)); } catch {}
    const bid = boardId(hub);
    for (const dir of dirs) {
      try { targets.add(shiftFolderPath(bid, dir, ref)); } catch {}
    }
  }
  for (const folder of targets) {
    await fs.rm(folder, { recursive: true, force: true });
  }
}

async function dropSession(hub, sessionName) {
  if (!sessionName) return;
  const targets = new Set();
  const prefix = sessionName + "/";
  if (hub.live?.shiftFolders) {
    for (const [k, set] of [...hub.live.shiftFolders.entries()]) {
      if (!k.startsWith(prefix)) continue;
      for (const folder of set) targets.add(folder);
      hub.live.shiftFolders.delete(k);
    }
  }
  if (hub.store) {
    try {
      const sd = stateDirOf(hub);
      const dirs = new Set([sd]);
      try { dirs.add(realpathSync(sd)); } catch {}
      const bid = boardId(hub);
      const rows = hub.store.all("SELECT session,n,key,began,lease FROM shift WHERE session=? AND lease IS NOT NULL", sessionName);
      for (const s of rows) {
        if (String(s.lease).startsWith("play/")) continue;
        for (const dir of dirs) {
          try { targets.add(shiftFolderPath(bid, dir, { session: { name: s.session }, shift: s, lease: s.lease })); } catch {}
        }
      }
    } catch {}
  }
  if (!targets.size) return;
  const occupied = occupiedShiftFolders();
  for (const folder of targets) {
    if (occupied.has(path.basename(folder))) continue;
    await fs.rm(folder, { recursive: true, force: true });
  }
}

async function interactive(hub, spec, signal) {
  signal?.throwIfAborted();
  const { session, shift, lease, door, kit } = spec;
  const folder = shiftFolder(hub, spec), home = path.join(folder, "home"), tmp = path.join(folder, "tmp");
  const trackKey = shiftTrackKey(spec);
  const row = hub.tables.lease.get(lease);
  const node = hub.modules.resource.here(hub), person = session.person ?? hub.person ?? "user";
  const owned = hub.modules.resource.isOwner(hub, person, !!row?.request?.remote);
  if (!row || row.node !== node || row.person !== person || row.state !== "held" || row.ended != null ||
    row.session && row.session !== session.name || row.zone && row.zone !== session.zone ||
    shift.epoch && JSON.stringify(row.epoch) !== JSON.stringify(shift.epoch)) throw Error("invalid shift lease");
  if (!door || !(await fs.lstat(door)).isSocket()) throw Error("missing shift door");
  const cwd = await fs.realpath(spec.cwd);
  let agentFolder;
  if (session.dir) {
    const base = await fs.realpath(AGENTS);
    agentFolder = await fs.realpath(session.dir);
    if (path.dirname(agentFolder) !== base || path.basename(agentFolder) !== session.name ||
        !(await fs.lstat(session.dir)).isDirectory()) throw Error("invalid session folder");
  }
  const { cores, memory } = row.takes[node];
  trackShiftFolder(hub, trackKey, folder);
  await fs.mkdir(path.dirname(folder), { recursive: true, mode: 0o700 });
  try {
    await fs.mkdir(folder, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST" || shift.pid) throw error;
    const st = await fs.lstat(folder);
    const uidOk = typeof process.getuid !== "function" || st.uid === process.getuid();
    if (!st.isDirectory() || st.isSymbolicLink() || !uidOk || (st.mode & 0o077) || occupiedShiftFolders().has(path.basename(folder))) throw error;
    const owner = readShiftOwner(folder);
    const empty = !owner && (await fs.readdir(folder)).length === 0;
    const sameUnspawned = owner && owner.board === boardId(hub) && owner.session === session.name && owner.n === shift.n && owner.lease === lease;
    if (!empty && !sameUnspawned) throw error;
    await fs.rm(folder, { recursive: true, force: true });
    await fs.mkdir(folder, { mode: 0o700 });
  }
  try {
    const stateDir = stateDirOf(hub);
    let boot = null;
    try { boot = bootID(); } catch {}
    writeShiftOwner(folder, {
      board: boardId(hub), root: path.dirname(stateDir), state: stateDir,
      session: session.name, n: shift.n, lease, key: shift.key ?? null, began: shift.began ?? null,
      pid: process.pid, boot, at: Date.now()
    });
    await fs.mkdir(home);
    await fs.mkdir(tmp);
    const access = await wall({ place: cwd, home, temp: tmp, denyRead: [folder], door, store: spec.store, agent: true, agentFolder, readOnly: session.trust === "look",
      read: kit?.read ?? [], write: owned && !session.boundary ? spec.write : [],
      net: kit?.net ?? "all", hard: kit?.hard ?? [], shared: !owned, cores, memory });
    signal?.throwIfAborted();
    const vars = { PATH: path.join(CODE, "bin") + ":" + toolsPath, LANG: "C.UTF-8", TZ: "UTC", HOME: home, TMPDIR: tmp, TMP: tmp, TMPPREFIX: path.join(tmp, "zsh"),
      CLAUDE_CODE_TMPDIR: tmp, GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"), MCP_POOL_HOME: path.join(tmp, "pool"), SWARM_DOOR: door,
      SWARM_SHIFT: session.name + "/" + shift.n, SWARM_LEASE: lease, SWARM_CORES: String(cores), SWARM_MEMORY: String(memory) };
    const envd = digest([session.boundary, session.trust, session.kit, access.holds, process.platform, process.arch]);
    return { ...access, envd, cwd, vars, drop: () => drop(hub, spec) };
  } catch (error) { await drop(hub, spec); throw error; }
}

export async function make(hub, spec, signal) {
  if (spec.shift) return interactive(hub, spec, signal);
  const { launch, agent, door, needs, zone, person, reads, shared, ports } = spec;
  const env = environment(hub, spec.env ?? "clean", zone);
  const vars = variables(env, spec);
  if (door && !agent) throw Error("checks have no door");
  if (env.base === "container" && !env.image) throw Error("a pinned image is required");
  if (env.base === "here") {
    if (shared || person !== (hub.person ?? "user") || spec.proof || spec.check || reads || env.id !== "env/:here@1") throw Error("here requires the local owner and cannot prove a check");
    return { cwd: await fs.realpath(spec.cwd ?? process.cwd()), vars, wrap: argv => argv, drop: launch.drop,
      holds: { files: "open", left: "watched", memory: "watched", cores: "asked", time: "kept", net: "open", inbound: "open" } };
  }
  if (env.base === "work" && !agent) throw Error("work is for agents");
  const allowed = () => !env.starts || env.by === "program" || env.by === (hub.person ?? "user")
    || hub.modules.context?.allowed(hub, hub.person ?? "user", env.starts, env.secrets ?? []);
  if (!await allowed()) throw Error("local permission required for " + env.id);
  const folder = launch.folder, cacheDir = path.join(stateDirOf(hub), "packages");
  const free = await fs.statfs(folder);
  if (free.bavail * free.bsize < 10_000_000_000) {
    if (!env.secrets?.length) await sweep(cacheDir, { limit: 0 });
    const space = await fs.statfs(folder);
    if (space.bavail * space.bsize < 10_000_000_000) throw Error("at least 10 GB of free disk is required");
  }
  const staged = env.base !== "work";
  const work = staged ? path.join(folder, "work") : await fs.realpath(spec.cwd);
  const count = Object.keys(env.services ?? {}).length;
  if (count > 20 || ports.length < 10 + count && count) throw Error("not enough ports for services");
  if (count && env.net !== "local") throw Error("services require local networking");
  if (count && !env.image && process.platform !== "darwin") throw Error("local services need a shared private container network");
  const slots = env.image ? count + 1 : 1;
  const limits = { memory: needs.memory / slots, cores: needs.cores / slots, processes: Math.floor(512 / slots),
    hard: needs.hard, agent, shared, ports, image: env.image, secrets: env.secrets };
  const home = path.join(folder, "home"), temp = launch.temp ?? path.join(folder, "tmp");
  await fs.mkdir(home);
  if (!launch.temp) await fs.mkdir(temp);
  const denyRead = [path.dirname(folder)];
  const here = { ...vars, HOME: home, TMPDIR: temp, TMP: temp };
  const build = async (place, cwd, extra = {}) => wall({ ...limits, place, cwd, home, temp, denyRead,
    name: env.image ? launch.intent("container") : undefined, ...extra });
  const needsRelay = hosts => Array.isArray(hosts) && hosts.length > 0 && !(process.platform === "darwin" && !env.image);
  const proxyDir = needsRelay(env.net) ? path.join(folder, "proxy") : temp;
  if (proxyDir !== temp) await fs.mkdir(proxyDir, { mode: 0o700 });
  const online = await allowedHosts(env.net, proxyDir, env.image);
  if (online) launch.onClose(online.close);
  const test = await build(home, home, { net: env.net, read: env.read, reads, door, ...online?.access });
  const secrets = await secretsFor(hub, spec, env);
  const tools = await toolsOf(launch, { ...test, cwd: home, vars: here }, env);
  const { input, store, sourceDate } = staged ? await source(hub, spec, env, work) ?? {} : {};
  if (sourceDate != null) here.SOURCE_DATE_EPOCH = String(sourceDate);
  const observations = { type: env.digest, arch: process.arch, platform: process.platform, tools, vars: env.vars, image: env.image };
  const network = count && env.image ? await launch.network() : undefined;
  const preflight = await servicePlans(spec, env, limits, network);
  const command = await build(work, work, { net: env.net, read: env.read, reads, store, door, network, ...online?.access });
  const place = { ...command, cwd: work, vars: here, input, sourceDate, net: env.net, secret: !!env.secrets?.length, drop: launch.drop };
  if (env.setup?.length) {
    const installed = () => hub.setting("packageSources");
    const sources = env.id === "env/:clean@1" ? installed() : env.sources ?? [];
    const permit = async () => await allowed() && sources.every(name => installed().includes(name));
    const dir = path.join(folder, "setup");
    const result = await prepare({ root: cacheDir, dir, work, dest: work, ...env, sources, tools, envd: digest(observations),
      trial: spec.trial, scope: { zone, person, access: spec.access ?? reads ?? "full" }, authorize: permit }, async cwd => {
      const home = path.join(cwd, ".home");
      await fs.mkdir(home);
      const tmp = path.join(cwd, ".tmp");
      await fs.mkdir(tmp);
      const setupProxy = needsRelay(sources) ? path.join(folder, "setup-proxy") : tmp;
      if (setupProxy !== tmp) await fs.mkdir(setupProxy, { recursive: true, mode: 0o700 });
      const access = await allowedHosts(sources, setupProxy, env.image);
      try {
        const setup = { ...await build(cwd, cwd, { net: sources.length ? sources : "none", home: undefined, temp: undefined, ...access?.access }),
          cwd, vars: { ...vars, HOME: home, TMPDIR: tmp, TMP: tmp } };
        access?.apply(setup);
        for (const command of env.setup) {
          const reply = await launch.exec(setup, ["/bin/sh", "-c", command]);
          if (reply.code !== 0) throw Error("setup failed");
        }
        return { offline: !access?.used };
      } finally {
        await access?.close();
        if (setupProxy !== tmp) await fs.rm(setupProxy, { recursive: true, force: true });
      }
    });
    await fs.rm(dir, { recursive: true, force: true });
    if (!place.secret && !spec.trial) await sweep(cacheDir);
    observations.inputs = result.key;
    place.setup = result.setup;
  }
  if (spec.trial) {
    const kept = [];
    for (const name of env.keeps ?? []) kept.push([name, await manifest(path.join(work, name))]);
    place.manifest = digest(kept);
  }
  online?.apply(place);
  await services(hub, spec, env, place, preflight);
  place.envd = digest(observations);
  if (input && Number.isSafeInteger(sourceDate)) {
    const { SOURCE_DATE_EPOCH, SWARM_SEED, SWARM_PORT, SWARM_CORES, SWARM_MEMORY, PATH, LANG, TZ } = here;
    const fileOnly = Boolean(reads?.length);
    place.input = digest({ input, ...(fileOnly ? {} : { commit: spec.commit }),
      reads: fileOnly ? [...reads].sort() : reads, sourceDate, SOURCE_DATE_EPOCH, controlledTime: spec.controlledTime,
      SWARM_SEED, SWARM_PORT, SWARM_CORES, SWARM_MEMORY, PATH, LANG, TZ, envd: place.envd, net: env.net });
    place.reusable = !!(fileOnly || store) && !count && !online && !env.read?.length && !place.secret;
  }
  if (place.secret) Object.defineProperty(place, "secrets", { value: secrets });
  return place;
}

export const env = { name: "env", types, make, drop, dropSession, active, environment };

