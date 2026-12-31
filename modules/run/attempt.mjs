import fs from "node:fs";
import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import path from "node:path";
import { STATE } from "../../core/paths.mjs";
import { stopGroup } from "../../core/keep-control.mjs";
import { bootID, detachedGroups, identity as processIdentity, leaseGroups } from "../../host/identity.mjs";
import { sweep } from "../../host/process.mjs";
import { wallEnv } from "../env/walls.mjs";

export const places = path.join(STATE, "places");
const call = promisify(execFile);
const launcher = path.join(import.meta.dirname, "launch.mjs");
const limit = why => Object.assign(new Error(why), { why });

function location(root, { run, epoch }) {
  if (!Number.isSafeInteger(run) || run < 1 || epoch?.length !== 2 || !epoch.every(n => Number.isSafeInteger(n) && n >= 0)) throw Error("invalid attempt");
  return path.join(root, "R" + run, epoch.join("-"));
}

function publish(dir, record) {
  const file = path.join(dir, "place.json");
  fs.writeFileSync(file + ".new", JSON.stringify(record), { mode: 0o600, flush: true });
  fs.renameSync(file + ".new", file);
  const fd = fs.openSync(dir, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

async function identity(pid, token) {
  if (!Number.isSafeInteger(pid) || pid < 2 || !token) throw Error("invalid launcher");
  let answer;
  try {
    answer = await call("/bin/ps", ["-ww", "-p", String(pid), "-o", "uid=,command="],
      { env: { LC_ALL: "C" }, timeout: 1500 });
  } catch (error) {
    if (error.code === 1 && !error.stdout.trim()) return;
    throw error;
  }
  const [uid, ...fields] = answer.stdout.trim().split(/\s+/);
  const actual = processIdentity(pid);
  if (actual?.group !== pid || Number(uid) !== process.getuid() || fields.at(-1) !== token) return;
  return { pid, group: pid, uid: +uid, start: actual.born, boot: bootID(), token };
}

export function owns(saved, current) {
  return !!current && ["pid", "group", "uid", "start", "boot", "token"].every(k => saved[k] != null && saved[k] === current[k]);
}

async function removeResources(record, run = call) {
  for (const kind of ["container", "network"]) {
    for (const name of record[kind + "s"]) {
      if (!name.startsWith("swarm-" + record.token + "-")) throw Error("unowned " + kind);
      const inspect = kind === "container" ? ["inspect", "--type=container"] : ["network", "inspect"];
      let info;
      try {
        const { stdout } = await run("docker", [...inspect, name], { timeout: 5000 });
        [info] = JSON.parse(stdout);
      } catch (error) {
        if (error.code === 1 && /No such (?:container|object|network)|network .* not found/i.test(error.stderr)) continue;
        throw error;
      }
      const labels = kind === "container" ? info.Config?.Labels : info.Labels;
      if (labels?.["swarm.run"] !== name || !/^[0-9a-f]{64}$/.test(info.Id)) throw Error("unconfirmed " + kind + " ownership");
      const drop = kind === "container" ? ["rm", "-f"] : ["network", "rm"];
      await run("docker", [...drop, info.Id], { timeout: 10000 });
    }
  }
}

function addDetached(owner, lease, leaders, save) {
  owner.detached ??= [];
  let added = false;
  for (const leader of leaders) {
    if (owner.detached.some(r => r.pid === leader.pid && r.born === leader.born)) continue;
    owner.detached.push({ ...leader, lease });
    added = true;
  }
  if (added) save?.();
  return added;
}

async function sweepDetached(owner, lease, save) {
  if (!owner) return;
  for (let pass = 0; pass < 3; pass++) {
    if (owner.child) {
      addDetached(owner, lease, detachedGroups(owner.child), save);
      addDetached(owner, lease, leaseGroups({ lease, since: owner.child.born, token: owner.token }), save);
    }
    if (!owner.detached?.length) return;
    const { gone } = await sweep({ lease, claims: owner.detached });
    if (!gone) {
      if (pass < 2 && owner.child && addDetached(owner, lease, leaseGroups({ lease, since: owner.child.born, token: owner.token }), save)) continue;
      throw Error("cannot confirm cleanup of detached run processes");
    }
    if (!owner.child || !addDetached(owner, lease, leaseGroups({ lease, since: owner.child.born, token: owner.token }), save)) return;
  }
}

export async function recover(root, grant, run) {
  const dir = location(root, grant);
  if (!fs.existsSync(dir)) return;
  const file = path.join(dir, "place.json");
  if (!fs.existsSync(file)) {
    if (fs.readdirSync(dir).some(name => name !== "place.json.new")) throw Error("missing attempt manifest");
  } else {
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    if (grant.lease !== record.lease || dir !== location(root, record)) throw Error("lease or attempt mismatch");
    for (const p of record.processes) {
      if (p.boot !== bootID()) continue;
      if (owns(p, await identity(p.pid, p.token))) {
        if (p.child) addDetached(p, record.lease, detachedGroups(p.child));
        stopGroup(p.pid);
        if (owns(p, await identity(p.pid, p.token))) throw Error("launcher still stopping");
      }
      await sweepDetached(p, record.lease);
    }
    await removeResources(record, run);
    if (record.temp) {
      if (record.temp !== "/private/tmp/swarm-" + record.token || !/^[a-f0-9-]{36}$/.test(record.token)) throw Error("unowned temporary folder");
      await fs.promises.rm(record.temp, { recursive: true, force: true });
    }
  }
  await fs.promises.rm(dir, { recursive: true, force: true });
}

export function breached(usage, needs) {
  return ["memory", "processes", "disk"].find(k => usage[k] > (k === "processes" ? 512 : needs[k]));
}

async function diskUsed(folder) {
  const { stdout } = await call("/usr/bin/du", ["-sk", folder], { timeout: 5000 });
  return parseInt(stdout) / 2 ** 20;
}

async function measure(pids, folder) {
  const { stdout } = await call("/bin/ps", ["-axo", "pgid=,rss=,time="], { timeout: 1500, maxBuffer: 8 << 20 });
  const totals = { memory: 0, cpu: 0, processes: 0 };
  for (const line of stdout.trim().split("\n")) {
    const [group, rss, time] = line.trim().split(/\s+/);
    if (!pids.has(+group)) continue;
    totals.memory += +rss / 2 ** 20;
    totals.processes++;
    totals.cpu += time.split(":").reduce((sum, n) => sum * 60 + Number(n), 0);
  }
  if (folder) totals.disk = await diskUsed(folder);
  return totals;
}

export function startAttempt(hub, grant, { root = places, signal, chunk = () => {}, valid } = {}) {
  const { lease, epoch, run, needs, ports } = grant;
  const dir = location(root, grant), folder = path.join(dir, "place"), token = randomUUID();
  const record = { lease, epoch, run, ports, boot: bootID(), token, processes: [], containers: [], networks: [] };
  if (process.platform === "darwin") record.temp = "/private/tmp/swarm-" + token;
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  fs.mkdirSync(dir, { mode: 0o700 });
  const save = () => publish(dir, record);
  save();
  fs.mkdirSync(folder, { mode: 0o700 });
  if (record.temp) fs.mkdirSync(record.temp, { mode: 0o700 });

  const stop = new AbortController(), group = new Map(), usage = { peak: 0, cpu: 0, disk: 0 };
  const ending = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const timer = "run " + token;
  let nextDisk = 0, closed = false;
  hub.later(timer, Math.ceil(needs.minutes * 60000), () => stop.abort(limit("time")));
  const watch = async () => {
    try {
      const sample = await measure(group, hub.now() >= nextDisk && folder);
      if (sample.disk !== undefined) { usage.disk = Math.max(usage.disk, sample.disk); nextDisk = hub.now() + 10000; }
      usage.peak = Math.max(usage.peak, sample.memory);
      usage.cpu = Math.max(usage.cpu, sample.cpu);
      const why = breached(sample, needs);
      if (why) stop.abort(limit(why));
      if (!closed && !ending.aborted) hub.later(timer + " watch", 2000, watch);
    } catch (error) { if (!closed) stop.abort(error); }
  };
  hub.later(timer + " watch", 2000, watch);

  let produced = 0;
  async function exec(place, argv, { signal, output = chunk } = {}) {
    const abort = signal ? AbortSignal.any([signal, ending]) : ending;
    abort.throwIfAborted();
    if (closed) throw Error("attempt closed");
    const key = randomUUID();
    const child = fork(launcher, [key], { execArgv: [], env: {}, detached: true, silent: true });
    const { pid } = child;
    let result, failure, owner;
    const done = new Promise(resolve => child.once("close", resolve));
    const exited = Promise.race([done, new Promise(resolve => child.once("exit", resolve))]);
    const track = "run descendants/" + key;
    function collect() {
      if (!child.connected || !owner?.child) return;
      try {
        addDetached(owner, lease, detachedGroups(owner.child), save);
        hub.later(track, 20, collect);
      } catch (error) { fail(error); }
    }
    const disconnect = () => {
      if (child.connected && child.exitCode === null && !child.signalCode && pid) {
        try { stopGroup(pid); }
        catch (error) { if (error.code !== "EPERM") throw error; }
      }
    };
    const fail = error => { failure = error; disconnect(); };
    child.on("error", fail);
    child.on("message", reply => {
      if (reply.pid) {
        try {
          const actual = processIdentity(reply.pid);
          if (!actual || actual.group !== pid) throw Error("unconfirmed child identity");
          owner.child = actual;
          owner.detached = [];
          save();
          abort.throwIfAborted();
          valid?.();
          child.send("release");
          hub.later(track, 10, collect);
        } catch (error) { fail(error); }
      } else { result = reply; disconnect(); }
    });
    child.once("exit", () => {
      if (result || !owner?.child) return;
      const actual = processIdentity(owner.child.pid);
      if (actual?.group === pid && actual.born === owner.child.born) {
        try { stopGroup(pid); }
        catch (error) { if (error.code !== "EPERM") throw error; }
      }
      else {
        child.stdout.destroy();
        child.stderr.destroy();
      }
    });
    for (const stream of ["stdout", "stderr"]) child[stream].on("data", bytes => {
      try {
        produced += bytes.length;
        if (produced > 1_000_000_000) throw limit("log");
        const ready = output(stream, bytes);
        if (ready?.then) {
          child[stream].pause();
          ready.catch(error => stop.abort(error)).finally(() => child[stream].resume());
        }
      } catch (error) { stop.abort(error); }
    });
    if (pid) group.set(pid, done);
    abort.addEventListener("abort", disconnect, { once: true });
    try {
      if (!pid) { await done; throw failure ?? Error("launcher unavailable"); }
      owner = await identity(pid, key);
      if (!owner) throw Error("unconfirmed launcher identity");
      record.processes.push(owner);
      save();
      abort.throwIfAborted();
      valid?.();
      const env = { ...place.vars, SWARM_LEASE: lease, SWARM_ATTEMPT: key };
      const wrapped = place.wrap(argv, env);
      child.send({ argv: wrapped, env: wallEnv(wrapped, env), cwd: place.cwd });
      await exited;
      abort.throwIfAborted();
      if (failure) throw failure;
      if (result?.error) throw Error("command unavailable: " + result.error);
      if (!result) throw Object.assign(Error("launcher lost"), { why: "lost" });
      return result;
    } finally {
      abort.removeEventListener("abort", disconnect);
      disconnect();
      await exited;
      hub.later(track);
      try {
        await sweepDetached(owner, lease, () => { if (!closed) save(); });
        await done;
        if (owner?.child) {
          const deadline = Date.now() + 2000;
          while (Date.now() < deadline) {
            const actual = processIdentity(owner.child.pid);
            if (!actual || actual.group !== pid || actual.born !== owner.child.born) break;
            try { stopGroup(pid); }
            catch (error) { if (error.code !== "EPERM") throw error; }
            await new Promise(resolve => setTimeout(resolve, 10));
          }
        }
      } finally {
        group.delete(pid);
      }
      record.processes = record.processes.filter(p => p.token !== key);
      if (!closed) save();
    }
  }

  const teardown = [];
  async function quiet() {
    while (teardown.length) await teardown.pop()();
    if (!closed) {
      usage.disk = Math.max(usage.disk, await diskUsed(folder));
      if (usage.disk > needs.disk) throw limit("disk");
    }
  }

  function intent(kind) {
    if (closed || !["container", "network"].includes(kind)) throw Error("invalid resource intent");
    const list = record[kind + "s"];
    const name = "swarm-" + token + "-" + kind + list.length;
    list.push(name);
    save();
    return name;
  }

  async function network() {
    const name = intent("network");
    await call("docker", ["network", "create", "--internal", "--label", "swarm.run=" + name, name], { timeout: 10000 });
    return name;
  }

  async function drop(runtime) {
    closed = true;
    stop.abort();
    hub.later(timer);
    hub.later(timer + " watch");
    await quiet();
    await Promise.all(group.values());
    await recover(root, grant, runtime);
  }
  return { folder, temp: record.temp, signal: ending, usage, needs, exec, drop, quiet,
    fail: error => stop.abort(error), onClose: fn => teardown.push(fn), intent, network,
    async removeResources() {
      await removeResources(record);
      record.containers.length = record.networks.length = 0;
      save();
    } };
}
