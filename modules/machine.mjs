/** Machine samples supply load history and decide when dispatch must pause or resume. */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { machineNames } from "./view.mjs";
import { promisify } from "node:util";
import { ROOT } from "../core/paths.mjs";
import { activity, faultEvents } from "./dispatch/care.mjs";
import { alive } from "../host/identity.mjs";

const SECOND = 1000, MINUTE = 60 * SECOND, GB = 2 ** 30;
const BUSY = 15 * SECOND, CALM = 60 * SECOND, WINDOW = 3 * MINUTE;
/** A hold begins below the first number and ends above the second, so that it doesn't flicker. */
const IDLE = [15, 20], FREE = [18, 21];
const execute = promisify(execFile);

let before;
function processor() {
  const times = os.cpus().map(({ times: t }) => ({ busy: t.user + t.nice + t.sys + t.irq, all: t.user + t.nice + t.sys + t.irq + t.idle }));
  const now = times.reduce((sum, t) => ({ busy: sum.busy + t.busy, all: sum.all + t.all }), { busy: 0, all: 0 }), last = before;
  before = now;
  return last && now.all > last.all ? 100 * (now.busy - last.busy) / (now.all - last.all) : undefined;
}

/** What programs can still have. Whether the system is short of it already is asked only when little is left. */
async function memory() {
  const free = process.availableMemory();
  if (process.platform !== "darwin" || free > 0.35 * os.totalmem()) return { free: free / GB, pressure: 1 };
  const { stdout } = await execute("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]);
  return { free: free / GB, pressure: Number(stdout) };
}

const capabilities = [process.platform === "darwin" ? "macos" : process.platform, process.arch];
for (const tool of ["git", "docker"]) if ((process.env.PATH ?? "").split(path.delimiter)
  .some(dir => dir && fs.existsSync(path.join(dir, tool)))) capabilities.push(tool);

let hasBattery = null;
/** One look at this machine. The first one can't say how busy it is: that takes two. */
async function activityOf(policy) {
  if (process.platform !== "darwin" || policy === "never") return {};
  const command = async (exe, args) => (await execute(exe, args, { timeout: 1500, maxBuffer: 512 * 1024 })).stdout;
  if (policy === "laptops" && hasBattery === false) {
    const heat = await command("/usr/bin/pmset", ["-g", "therm"]);
    return activity({ idle: Infinity, charging: true, battery: undefined, hot: /CPU_Speed_Limit\s*=\s*\d{1,2}\b/.test(heat) }, policy);
  }
  const [battery, hid, heat] = await Promise.all([
    command("/usr/bin/pmset", ["-g", "batt"]), command("/usr/sbin/ioreg", ["-r", "-c", "IOHIDSystem", "-d", "1"]),
    command("/usr/bin/pmset", ["-g", "therm"])
  ]);
  const percent = /(\d+)%/.exec(battery)?.[1];
  if (hasBattery === null) hasBattery = Boolean(percent);
  return activity({ idle: Number(/"HIDIdleTime"\s*=\s*(\d+)/.exec(hid)?.[1]) / 1e9,
    charging: !battery.includes("Battery Power"), battery: percent ? Number(percent) / 100 : undefined,
    hot: /CPU_Speed_Limit\s*=\s*\d{1,2}\b/.test(heat) }, policy);
}

export async function sample(folder = ROOT, policy = "laptops") {
  let probe = folder;
  while (probe && !fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const { free, pressure } = await memory(), disk = fs.statfsSync(probe), activity = await activityOf(policy);
  return { cpu: processor(), cores: os.cpus().length, load: os.loadavg()[0], free, memory: os.totalmem() / GB, pressure, disk: disk.bavail * disk.bsize / GB,
    totalDisk: disk.blocks * disk.bsize / GB, has: capabilities, ...activity };
}

export function record(hub, machine, look) {
  const open = hub.store.value("SELECT count(*) FROM session WHERE ended IS NULL"), working = hub.store.value("SELECT count(*) FROM session WHERE ended IS NULL AND state IN ('working', 'starting')");
  hub.store.run(`INSERT INTO sample (at, machine, cpu, cores, load, free, memory, pressure, disk, sessions, working)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(machine, at) DO UPDATE SET
    cpu=excluded.cpu, cores=excluded.cores, load=excluded.load, free=excluded.free, memory=excluded.memory,
    pressure=excluded.pressure, disk=excluded.disk, sessions=excluded.sessions, working=excluded.working WHERE sample.era IS NULL`,
    hub.now(), machine, look.cpu ?? null, look.cores, look.load, look.free, look.memory, look.pressure ?? null, look.disk, machine === "here" ? open : null, machine === "here" ? working : null);
  const refId = machine === "here" ? (hub.ledger?.id ?? "here") : machine;
  hub.touch("machine/" + refId);
}

export function room(hub) {
  if (!hub.setting("sampling")) return "";
  const held = hub.live.machine ??= { cpu: false, memory: false };
  const rows = hub.store.all("SELECT cpu, free, memory, pressure, at FROM sample WHERE machine = 'here' AND era IS NULL AND at > ? ORDER BY at", hub.now() - WINDOW - CALM);
  const last = rows.at(-1), busy = rows.map(r => r.cpu).filter(c => c !== null);
  if (!last) return "";
  const idle = busy.length ? 100 - busy.reduce((a, b) => a + b, 0) / busy.length : 100, free = 100 * last.free / last.memory;
  held.cpu = idle < IDLE[held.cpu ? 1 : 0];
  held.memory = free < FREE[held.memory ? 1 : 0] || last.pressure > 1;
  return [held.cpu && `the processor is ${Math.round(100 - idle)}% busy`, held.memory && `only ${Math.round(free)}% of the memory is free`].filter(Boolean).join(", ");
}

export function loads(output, groups) {
  const samples = new Map();
  for (const line of output.split("\n")) {
    const [group, rss, cpu] = line.trim().split(/\s+/).map(Number);
    if (!groups.has(group) || !Number.isFinite(cpu) || !Number.isFinite(rss)) continue;
    const row = samples.get(group) ?? { memory: 0, cores: 0 };
    row.memory += rss / 2 ** 20;
    row.cores += cpu / 100;
    samples.set(group, row);
  }
  return [...samples.values()];
}

async function agents(hub, look) {
  const claims = hub.store.all(`SELECT pid, born, boot, [group] FROM shift
    WHERE ended IS NULL AND pid>1 AND [group]=pid AND born>0 AND boot IS NOT NULL`);
  const recent = hub.live.agentLoads ??= [];
  if (claims.length) {
    const { stdout } = await execute("ps", ["-axo", "pgid=,rss=,%cpu="], { env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, timeout: 1500, maxBuffer: 8 << 20 });
    const rows = loads(stdout, new Set(claims.filter(alive).map(c => c.group)));
    recent.push(...rows);
    if (recent.length > 500) recent.splice(0, recent.length - 500);
    look.measured = { cores: rows.reduce((sum, r) => sum + r.cores, 0), memory: rows.reduce((sum, r) => sum + r.memory, 0) };
  }
  look.agents = recent;
}

export function checkMachineFaults(hub, look, now = hub.now()) {
  if (!look || hub.closing || hub.rest || hub.store?.readOnly) return [];
  const state = hub.live.machineFaults ??= { cpuSince: null, memSince: null, cpuOpen: false, memOpen: false, powerOpen: false };
  const node = hub.ledger?.id ?? "here";
  const thing = "machine/" + node;
  const emitted = [];
  const cores = Math.max(1, Number(look.cores) || 1);
  const loadPerCore = Number.isFinite(look.load) ? look.load / cores : 0;
  if (loadPerCore > 1.5) {
    state.cpuSince ??= now;
    if (!state.cpuOpen && now - state.cpuSince >= 2 * MINUTE) {
      state.cpuOpen = true;
      emitted.push(hub.emit("machine.cpu.short", {
        ref: thing, by: "hub", level: 2, class: "machine", code: "cpu.short", thing,
        text: `Processor load is ${loadPerCore.toFixed(2)} per core for 2 minutes.`,
        data: { load: look.load, cores, loadPerCore: Number(loadPerCore.toFixed(2)), code: "cpu.short" }
      }));
    }
  } else {
    state.cpuSince = null;
    state.cpuOpen = false;
  }
  const memPressure = (look.pressure ?? 1) > 1;
  if (memPressure) {
    state.memSince ??= now;
    if (!state.memOpen && now - state.memSince >= 30 * SECOND) {
      state.memOpen = true;
      emitted.push(hub.emit("machine.memory.short", {
        ref: thing, by: "hub", level: 2, class: "machine", code: "memory.short", thing,
        text: `System memory pressure stayed elevated for 30 seconds.`,
        data: { pressure: look.pressure, freeGb: look.free, code: "memory.short" }
      }));
    }
  } else {
    state.memSince = null;
    state.memOpen = false;
  }
  const lowPower = look.charging === false && typeof look.battery === "number" && look.battery < 0.20;
  if (lowPower && !state.powerOpen) {
    state.powerOpen = true;
    const pct = Math.round(look.battery * 100);
    emitted.push(hub.emit("machine.power.low", {
      ref: thing, by: "hub", level: 2, class: "machine", code: "power.low", thing,
      text: `Battery charge dropped to ${pct}% on battery power.`,
      data: { percent: pct, charging: false, code: "power.low" }
    }));
  } else if (!lowPower) {
    state.powerOpen = false;
  }
  return emitted;
}

async function round(hub, resource) {
  if (hub.closing) return;
  const was = Boolean(hub.live.room);
  const look = await sample(ROOT, hub.setting("giveWay"));
  if (hub.closing) return;
  await agents(hub, look);
  if (hub.closing) return;
  record(hub, "here", look);
  checkMachineFaults(hub, look);
  hub.live.room = room(hub);
  if (was !== Boolean(hub.live.room)) hub.emit("machine." + (hub.live.room ? "full" : "free"), {
    ref: "machine/" + (hub.ledger?.id ?? "here"), by: "hub", level: hub.live.room ? 1 : 0, data: { what: hub.live.room }
  });
  const works = hub.store.value("SELECT count(*) FROM session WHERE ended IS NULL AND state = 'working' AND role != 'lead'");
  if (resource.changed(hub, look, works)) await resource.report(hub, look);
  hub.later("machine", works ? BUSY : CALM, () => round(hub, resource));
}

const rowOf = (hub, machine, period) => {
  const localId = hub.ledger?.id ?? "here";
  const sampleKey = machine === localId ? "here" : machine;
  const now = hub.store.get(`SELECT at, machine, cpu, cores, load, free, memory, pressure, disk, sessions, working, era
    FROM sample WHERE machine = ? AND era IS ? ORDER BY at DESC LIMIT 1`, sampleKey, period ?? null);
  if (now) return { id: machine === "here" ? localId : machine, ...now, ...(period == null && sampleKey === "here" && { online: true }) };
  if (period != null) return undefined;
  const r = hub.tables.resource?.get(machine);
  if (!r || r.kind !== "machine" || !r.have?.cores) return undefined;
  const taken = r.have.cores - (r.free?.cores ?? r.have.cores);
  const online = hub.peer ? (machine === localId || hub.peer.ids().includes(machine)) : r.state !== "away";
  return { id: r.id, online, at: r.seen, cores: r.have.cores, cpu: 100 * taken / r.have.cores, load: taken,
    memory: r.have.memory, free: r.free?.memory ?? r.have.memory, disk: r.free?.disk };
};

export function demoLook(hub) {
  if (process.env.SWARM_DEMO !== "1" || hub.tables.harness?.count("id!='play' AND state='good' AND use=1")) return null;
  const crew = process.env.SWARM_DEMO_CREW === "1", cores = crew ? 12 : 8, memory = crew ? 64 : 32;
  let disk = 16, totalDisk = 24;
  try {
    const st = fs.statfsSync(ROOT);
    disk = st.bavail * st.bsize / GB;
    totalDisk = st.blocks * st.bsize / GB;
  } catch {}
  const working = hub.store?.value?.("SELECT count(*) FROM session WHERE ended IS NULL AND state IN ('working', 'starting')") ?? 0;
  const node = hub.ledger?.id ?? "here";
  let leaseCores = 0, leaseMemory = 0;
  for (const l of hub.tables.lease?.all?.("WHERE ended IS NULL AND state = 'held' AND (why IS NULL OR why != 'rest') AND node = ?", node) ?? []) {
    const takes = l.takes?.[l.node] ?? {};
    leaseCores += takes.cores ?? 0;
    leaseMemory += takes.memory ?? 0;
  }
  const activeCores = Math.min(cores * 0.8, Math.max(working * 0.5, leaseCores * 0.5));
  const activeMemory = Math.min(memory - 8, Math.max(working * 0.5, leaseMemory * 0.25));
  const cpu = Math.min(80, Math.round(100 * activeCores / cores));
  const measuredCores = Number((cores * cpu / 100).toFixed(2));
  const measuredMemory = Number(activeMemory.toFixed(2));
  const free = Math.max(4, Number((memory - 4 - activeMemory).toFixed(2)));
  return { cores, cpu, load: Number((working * 0.5).toFixed(2)), memory, free, disk, totalDisk,
    measured: { cores: measuredCores, memory: measuredMemory },
    has: ["play", "git", process.platform === "darwin" ? "macos" : process.platform, process.arch] };
}

async function demoRound(hub, resource) {
  if (hub.closing) return;
  const demo = demoLook(hub);
  if (!demo) return round(hub, resource);
  record(hub, "here", demo);
  await resource.report(hub, demo);
  if (hub.closing) return;
  hub.later("machine", 30 * SECOND, () => demoRound(hub, resource));
}

export const machine = {
  name: "machine", needs: [],
  handles: { machine: (hub, id) => machineNames(hub).includes(id) ? id : undefined },
  events: { ...faultEvents("machine"), "machine.full": { keep: "month" }, "machine.free": { keep: "month" }, "machine.closed": { keep: "ever" } },
  sql: `CREATE TABLE IF NOT EXISTS sample (
    at INTEGER NOT NULL, machine TEXT NOT NULL, cpu REAL, cores INTEGER, load REAL, free REAL, memory REAL, pressure INTEGER, disk REAL, sessions INTEGER, working INTEGER, era TEXT, allowances TEXT,
    PRIMARY KEY (machine, at)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS sample_time ON sample(at,machine);`,
  rows: { machine: (hub, id) => rowOf(hub, id) },
  samples(hub, { period, machine }) {
    const names = machine ? [machine] : hub.store.all("SELECT DISTINCT machine FROM sample WHERE era IS ?", period ?? null).map(r => r.machine);
    return names.map(m => rowOf(hub, m, period)).filter(Boolean);
  },
  async monitor(hub, resource) {
    const demo = demoLook(hub);
    if (demo) {
      record(hub, "here", demo);
      await resource.report(hub, demo);
      if (!hub.closing) hub.later("machine", 30 * SECOND, () => demoRound(hub, resource));
      return;
    }
    const sampling = hub.setting("sampling");
    const look = await sample(ROOT, sampling ? hub.setting("giveWay") : "never");
    await resource.report(hub, look);
    if (!sampling) return;
    hub.later("machine", 2 * SECOND, () => round(hub, resource));
  },
  settings: { giveWay: { value: "laptops", say: "give way to keyboard activity on laptops, always or never" },
    sampling: { value: true, say: "whether the load of this Mac is measured" } }
};
