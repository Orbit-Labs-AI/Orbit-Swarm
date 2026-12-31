import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { isDiskFull } from "../../core/answer.mjs";
import { checkpoint } from "../../core/far.mjs";
import { machineName, stateDirOf } from "../../core/move.mjs";
import { DB, ROOT } from "../../core/paths.mjs";
import { DAY_MS, HOUR_MS, classifyDiskLevel, classifyWalState, decideMemoryAction,
  detectMemoryLeak, evaluateProbeResult, forecastDiskFull } from "../../core/watch-policy.mjs";

const GB = 2 ** 30, MB = 2 ** 20;
const size = file => fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
const round = (number, places) => Number(number.toFixed(places));
export const dbFileOf = hub => hub.store.file === ":memory:" ? DB : hub.store.file;

export function cacheOf(hub) {
  return hub.live.watch ??= {
    startedAt: hub.now(), startedRealAt: hub.clock?.realNow?.() ?? hub.now(), samples: [], disk: { freeGb: null, stateGb: 0, full: null },
    database: { mb: 0, walMb: 0, checkedAt: null, check: "ok" },
    backup: { lastAt: null, tried: false, second: null, encrypted: false, secondLastAt: null, secondError: null },
    public: { at: null, seenAt: null, ok: null, certDays: null, keyDays: null, fails: 0, notified: false, certTier: null },
    clock: { jumpMs: 0 }, loop: { lagP99Ms: 0, slowSteps: 0 }, hourlyMinRss: [], netFails: []
  };
}

export function emit(hub, kind, data, fields = {}) {
  return hub.emit(kind, { ref: "machine/" + machineName(hub), by: "hub", zone: null, data, ...fields });
}

export async function checkDisk(hub, options = {}) {
  const { now = hub.now(), stateDir = stateDirOf(hub), marks = hub.setting("diskMarks") } = options;
  let { freeBytes, stateBytes } = options;
  const liveStat = freeBytes == null;
  const readFree = () => {
    const stat = fs.statfsSync(fs.existsSync(stateDir) ? stateDir : ROOT);
    return stat.bavail * stat.bsize;
  };
  if (liveStat) freeBytes = readFree();
  const db = dbFileOf(hub);
  stateBytes ??= size(db) + size(db + "-wal") + size(db + "-shm");
  const stateGb = round(stateBytes / GB, 3);
  const c = cacheOf(hub), samples = options.samples ?? c.samples;
  if (!options.samples && (!samples.length || now - samples.at(-1).at >= 12 * HOUR_MS)) {
    samples.push({ at: now, bytes: stateBytes });
    if (samples.length > 65) samples.shift();
  }
  let status = classifyDiskLevel(freeBytes / GB, marks);
  const blockBytes = Math.max(0, (marks?.[2] ?? 2) * GB);
  const needsSpare = Boolean(hub.store.spareNeeded && !hub.store.hasSpare);
  if (!status.blockWrites && (needsSpare || c.disk.blockWrites || hub.live.diskFull)) {
    const minFree = Math.min(GB, Math.max(16 * MB, Math.ceil(blockBytes)));
    if (freeBytes >= 64 * MB + minFree) {
      try {
        await hub.store.reserve({ minFree });
        if (liveStat) {
          freeBytes = readFree();
          status = classifyDiskLevel(freeBytes / GB, marks);
        }
      } catch (error) {
        if (!isDiskFull(error)) throw error;
      }
    }
  }
  const spareReady = !hub.store.spareNeeded || hub.store.hasSpare;
  if (hub.live.diskFull && !status.blockWrites && spareReady) delete hub.live.diskFull;
  const freeGb = round(freeBytes / GB, 2);
  const forecast = forecastDiskFull(samples, freeBytes, now);
  const full = forecast?.fullMonth ?? null, fullDays = forecast?.daysLeft ?? null, changed = status.mark !== c.disk.mark;
  const diskPaused = Boolean(hub.live.diskFull?.releasedSpare || (hub.live.diskFull && !spareReady));
  const blockWrites = status.blockWrites || diskPaused;
  const effectiveStatus = { ...status, blockWrites };
  c.disk = { freeGb, stateGb, full, fullDays, ...effectiveStatus, uploadsPaused: status.stopUploadsRuns || blockWrites, synthetic: !liveStat };
  if (status.warn && (changed || options.forceEmit)) {
    emit(hub, "hub.disk", { freeGb, mark: status.mark, full, topDir: options.topDir ?? "state" }, {
      level: status.level, class: "machine", code: status.blockWrites ? "disk.full" : "disk.short",
      thing: "disk/" + machineName(hub), text: `Disk free space (${freeGb} GiB) crossed ${status.mark} GiB mark.`
    });
  }
  const cachesCleared = status.clearCaches && !hub.objects.held;
  if (cachesCleared) await (options.clearCaches ? options.clearCaches() : hub.objects.sweep());
  return { freeGb, stateGb, forecast, status: effectiveStatus, cachesCleared };
}

export async function checkWal(hub, options = {}) {
  const { now = hub.now(), dbFile = dbFileOf(hub), marks = hub.setting("walMarks") } = options;
  const wal = () => round((options.walBytes ?? size(dbFile + "-wal")) / MB, 2);
  const walMb = wal(), windows = hub.live.windows;
  let activeReaders = options.activeReaders ?? 0, recycled = 0;
  const pinnedBy = [], idle = [];
  for (const [id, entry] of windows ?? []) {
    const active = entry.active || entry.busy;
    if (active) activeReaders++;
    else if (now - entry.lastUsed >= 30000) idle.push([id, entry]);
    pinnedBy.push(active ? "window:active" : "window:idle");
  }
  if (hub.objects.held) {
    activeReaders++;
    pinnedBy.push("backup:copy");
  }
  const decision = classifyWalState({ walMb, marks, activeReaders });
  if (decision.recycleIdleWindows) {
    for (const [id, entry] of idle) {
      entry.close();
      windows.delete(id);
      recycled++;
    }
  }
  const mode = decision.checkpoint;
  if (mode === "TRUNCATE") await hub.flushed();
  const checkpointed = mode && !hub.store.readOnly && hub.store.file !== ":memory:"
    ? { mode, ...await checkpoint(hub, mode) } : null;
  const afterWalMb = wal();
  Object.assign(cacheOf(hub).database, { mb: round(size(dbFile) / MB, 2), walMb: afterWalMb });
  if (decision.emitFault) {
    emit(hub, "hub.wal", { walMb, checkpointed: checkpointed?.busy === 0, pinnedBy: pinnedBy.slice(0, 10), tier: decision.level === 3 ? "high" : "warn" }, {
      level: decision.level, class: "data", code: "wal.grows",
      thing: "store/" + machineName(hub), text: `WAL reached ${walMb} MiB (checkpoint ${mode}, recycled ${recycled} idle windows).`
    });
  }
  return { walMb, afterWalMb, decision, recycled, checkpointed, activeReaders, pinnedBy };
}

export function checkMemory(hub, { now = hub.now(), usage = process.memoryUsage(),
  mostMb = hub.setting("memoryMost"), idle = hub.live.idle !== false,
  requestRestart = message => process.send?.(message) } = {}) {
  const rssMb = round(usage.rss / MB, 1), heapMb = round(usage.heapUsed / MB, 1);
  const c = cacheOf(hub);
  c.restarts ??= JSON.parse(hub.store.value("SELECT value FROM setting WHERE name='watch.memoryRestarts'") ?? "[]");
  c.hourlyMinRss ??= [];
  const hour = Math.floor(now / HOUR_MS);
  const last = c.hourlyMinRss.at(-1);
  if (last?.hour === hour) last.minRssMb = Math.min(last.minRssMb, rssMb);
  else {
    c.hourlyMinRss.push({ hour, minRssMb: rssMb });
    if (c.hourlyMinRss.length > 24) c.hourlyMinRss.shift();
  }
  const leak = detectMemoryLeak(c.hourlyMinRss);
  const decision = decideMemoryAction({ rssMb, heapMb, mostMb, now, restartTimestamps: c.restarts });
  c.restarts = decision.restartTimestamps;
  if (decision.exceeded) {
    hub.store.run("INSERT OR REPLACE INTO setting(name,value) VALUES ('watch.memoryRestarts',?)", JSON.stringify(c.restarts));
    emit(hub, "hub.heavy", { ...decision.summary, action: decision.action }, {
      level: decision.openTrouble ? 3 : 1, class: "machine", code: decision.openTrouble ? "memory.repeated" : "memory.high",
      thing: "memory/" + machineName(hub), text: `Hub RSS ${rssMb} MiB exceeded ${mostMb} MiB; scheduling quiet restart.`
    });
    requestRestart({ again: "memory" });
  } else if (leak.leaking && c.lastLeakHour !== hour) {
    c.lastLeakHour = hour;
    emit(hub, "hub.heavy", { ...decision.summary, hours: leak.hours, growthMb: leak.growthMb, action: idle ? "restart" : "wait-idle" }, {
      level: 2, class: "hub", code: "leak",
      thing: "hub/" + machineName(hub), text: `Hub hourly minimum RSS grew by ${leak.growthMb} MiB across ${leak.hours} consecutive hours.`
    });
    if (idle) requestRestart({ again: "memory" });
  }
  return { rssMb, heapMb, mostMb, decision, leak };
}

function countOpenFds() {
  for (const dir of ["/dev/fd", "/proc/self/fd"]) {
    try { return fs.readdirSync(dir).length; } catch {}
  }
  return null;
}

export function checkHandles(hub, { now = hub.now(), openHandles = countOpenFds(), maxHandles = 1024 } = {}) {
  if (openHandles == null || !Number.isFinite(maxHandles) || maxHandles <= 0) return { ok: true, openHandles, maxHandles, closed: 0 };
  const ratio = openHandles / maxHandles;
  if (ratio < 0.8) return { ok: true, openHandles, maxHandles, closed: 0 };
  let closed = 0;
  for (const [id, entry] of hub.live.windows ?? []) {
    if (!entry.active && !entry.busy) {
      entry.close?.();
      hub.live.windows.delete(id);
      closed++;
    }
  }
  emit(hub, "machine.handles.short", { openHandles, maxHandles, closed, code: "handles.short" }, {
    level: 2, class: "machine", code: "handles.short", thing: "machine/" + machineName(hub),
    text: `Open file handles (${openHandles}/${maxHandles}) exceeded 80% of limit; closed ${closed} idle window(s).`
  });
  return { ok: false, openHandles, maxHandles, closed };
}

export function checkNetworkAway(hub, { host, now = hub.now() } = {}) {
  const c = cacheOf(hub);
  const fails = c.netFails ??= [];
  const cutoff = now - 30_000;
  while (fails.length && fails[0].at < cutoff) fails.shift();
  if (host) fails.push({ host: String(host), at: now });
  const distinctHosts = [...new Set(fails.map(f => f.host))];
  if (distinctHosts.length >= 2 && (c.netAwayAt == null || now - c.netAwayAt >= 30_000)) {
    c.netAwayAt = now;
    const machine = machineName(hub);
    emit(hub, "network.away", { hosts: distinctHosts, windowSec: 30, code: "net.away" }, {
      level: 2, class: "network", code: "net.away", thing: "net/" + machine,
      text: `Machine ${machine} could not reach two unrelated external addresses (${distinctHosts.slice(0, 2).join(", ")}) within 30 s.`
    });
    return { away: true, hosts: distinctHosts };
  }
  return { away: false, hosts: distinctHosts };
}

const probeFile = fileURLToPath(new URL("../../core/probe.mjs", import.meta.url));
async function probe(address, { collectOnly = false } = {}) {
  try {
    const args = [probeFile, new URL(address).origin, ...(collectOnly ? ["--collect"] : [])];
    const { stdout } = await promisify(execFile)(process.execPath, args,
      { timeout: 10000, maxBuffer: 16384, env: {} });
    return JSON.parse(stdout);
  } catch (error) {
    return { ok: false, stage: "tunnel", error: error.killed ? "Public check timed out." : "Public check failed." };
  }
}

async function ping(url, payload) {
  const res = await fetch(url, { method: "POST", body: JSON.stringify(payload), redirect: "error",
    headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10000) });
  await res.body?.cancel();
  if (!res.ok) throw Error("The external monitor did not accept the ping.");
}

function localizeProbeError(hub, result) {
  const zh = hub.settings?.has("userLanguage") && hub.setting("userLanguage") === "zh";
  if (!zh || !result.error) return result.error;
  if (result.certExpiring) return `外部 TLS 证书将在 ${result.certDays} 天后到期。`;
  if (result.keyExpiring) return `内部服务器证书将在 ${result.keyDays} 天后到期。`;
  if (result.error === "Public check timed out.") return "公网地址检查超时。";
  if (result.error === "Public check failed.") return "公网地址检查失败。";
  return result.error;
}

export async function probeFront(hub, { publicUrl = hub.live.public?.at?.[0]?.url, now = hub.now(),
  probeFn = probe, collectOnly, keyDays = null, threshold, deadManUrl = hub.setting("deadManUrl"), deadManFetch = ping } = {}) {
  const c = cacheOf(hub);
  const collector = collectOnly ?? (Boolean(hub.settings.has("collect") && hub.setting("collect")) &&
    !hub.live.public?.pages && !(hub.tables.device?.count("state='open' AND kind='node'") > 0));
  const raw = publicUrl ? await (probeFn === probe ? probe(publicUrl, { collectOnly: collector }) : probeFn(publicUrl)) : { ok: true };
  const result = evaluateProbeResult({ keyDays, ...raw }, {
    certWarnDays: hub.setting("certWarnDays"), keyWarnDays: hub.setting("keyWarnDays"),
    prevFailing: c.public.stage && c.public.stage !== "ok", prevStage: c.public.stage,
    prevCertBucket: c.public.certBucket ?? null,
    fails: c.public.fails ?? 0, prevNotified: Boolean(c.public.notified),
    ...(threshold != null && { threshold })
  });
  const { stage, ok, certDays, error, level } = result;
  const at = publicUrl || null;
  const FRONT_STAGE_CODES = {
    tunnel: "front.tunnel", dns: "front.dns", tls: "front.tls",
    cert: "front.cert", handshake: "front.handshake", away: "front.away"
  };
  const prevCertTier = c.public.certTier ?? null;
  c.public = { at, seenAt: now, ok, stage, certDays, certBucket: result.certBucket, keyDays: result.keyDays, fails: result.fails, notified: result.notified, certTier: prevCertTier };
  const machine = machineName(hub), thing = "front/" + machine, certThing = "front/" + machine + "/cert";
  if (ok && hub.tables.trouble && hub.modules.trouble?.solved) {
    const open = hub.tables.trouble.all("WHERE solved IS NULL AND era IS NULL AND hub = ? AND thing = ?", machine, thing);
    const toSolve = stage === "cert" ? open.filter(r => r.code !== "front.cert") : open;
    if (toSolve.length) hub.tx(() => {
      for (const row of toSolve) {
        const fresh = hub.tables.trouble.get(row.id);
        if (fresh && fresh.solved == null) hub.modules.trouble.solved(hub, fresh, null, { how: "itself" });
      }
    });
  }
  if (result.notify) {
    const frontCode = FRONT_STAGE_CODES[stage] ?? "front.away";
    emit(hub, "hub.front", { at, stage, certDays, error }, {
      level, class: "network", code: frontCode, thing, text: localizeProbeError(hub, result)
    });
  }
  if (certDays != null && certDays <= 14) {
    const tier = certDays <= 1 ? 1 : certDays <= 3 ? 3 : 14;
    if (prevCertTier == null || tier < prevCertTier) {
      c.public.certTier = tier;
      emit(hub, "network.cert", { at, certDays, tier, code: "certificate.ending" }, {
        level: tier <= 3 ? 3 : 2, class: "network", code: "certificate.ending", thing: certThing,
        text: `TLS certificate expires in ${certDays} day(s) (${tier}-day notice).`
      });
    }
  } else if (certDays != null && certDays > 14) {
    c.public.certTier = null;
    if (hub.tables.trouble && hub.modules.trouble?.solved) {
      const openCert = hub.tables.trouble.all("WHERE solved IS NULL AND era IS NULL AND hub = ? AND thing = ?", machine, certThing);
      if (openCert.length) hub.tx(() => {
        for (const row of openCert) {
          const fresh = hub.tables.trouble.get(row.id);
          if (fresh && fresh.solved == null) hub.modules.trouble.solved(hub, fresh, null, { how: "itself" });
        }
      });
    }
  }
  if (deadManUrl && ok) await deadManFetch(deadManUrl, { ok, at: now });
  return result;
}
