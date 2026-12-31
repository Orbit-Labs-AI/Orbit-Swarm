import { diskAdvice, fail } from "./answer.mjs";
import { atTerminal } from "./rights.mjs";

export const DAY_MS = 86400000;
export const HOUR_MS = 3600000;
export const MINUTE_MS = 60000;
export const DEFAULT_DISK_MARKS = [20, 10, 2];
export const DEFAULT_WAL_MARKS = [256, 512];

export function forecastDiskFull(samples, freeBytes, now = Date.now()) {
  if (!Number.isFinite(freeBytes) || freeBytes < 0) return null;
  const ordered = samples.filter(s => s.at >= now - 30 * DAY_MS && s.at <= now).sort((a, b) => a.at - b.at);
  const rates = [];
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1], next = ordered[i], days = (next.at - prev.at) / DAY_MS;
    if (days >= .25) rates.push((next.bytes - prev.bytes) / days);
  }
  rates.sort((a, b) => a - b);
  const n = rates.length;
  const rate = (rates[Math.floor((n - 1) / 2)] + rates[Math.floor(n / 2)]) / 2;
  if (!(rate > 0) || freeBytes / rate > 365 * 50) return null;
  const fullAt = Math.round(now + freeBytes / rate * DAY_MS);
  return { fullAt, fullMonth: new Date(fullAt).toISOString().slice(0, 7),
    daysLeft: Number((freeBytes / rate).toFixed(1)), dailyGrowthBytes: Math.round(rate) };
}

export function blockedAdvice(reason, lang) {
  if (reason === "full") return diskAdvice(lang);
  if (reason === "read") return lang === "zh"
    ? "数据库已进入只读诊断模式。请运行 swarm doctor，保留原目录，将已校验的备份恢复到空目录：SWARM_ROOT=新目录 swarm server restore 备份目录。"
    : "The database is in read-only diagnostic mode. Run swarm doctor, preserve the old folder and restore a verified backup: SWARM_ROOT=EMPTY_FOLDER swarm server restore BACKUP.";
  if (reason === "history") return lang === "zh"
    ? "磁盘上的记录落后于上次心跳，已暂停工作。请核对看板目录、其他设备的记录和操作回执。若有缺失，请恢复已校验的备份；确认记录完整后再运行 swarm server rest --off。"
    : "Saved history is behind the last heartbeat. Work is paused. Check the board folder, other devices and receipts. Restore a verified backup if needed. Only when reconciled, run swarm server rest --off.";
  if (reason === "rest") return lang === "zh"
    ? "服务器已暂停工作，可能是手动暂停或多次启动失败。请运行 swarm doctor 检查，排除故障后再运行 swarm server rest --off。"
    : "The server is resting after a manual pause or repeated failures. Run swarm doctor, then swarm server rest --off once it is safe to resume.";
}

export function classifyDiskLevel(freeGb, [warn, pause, block] = DEFAULT_DISK_MARKS) {
  const blockWrites = freeGb <= block;
  const stopUploadsRuns = freeGb <= pause;
  const mark = blockWrites ? block : stopUploadsRuns ? pause : freeGb <= warn ? warn : null;
  return { level: blockWrites ? 3 : mark == null ? 0 : 2, mark, warn: mark != null,
    stopUploadsRuns, clearCaches: stopUploadsRuns, blockWrites };
}

export function classifyWalState({ walMb, marks: [warn, high] = DEFAULT_WAL_MARKS, activeReaders = 0 }) {
  const recordPinned = walMb >= warn, recycleIdleWindows = walMb >= high;
  return { level: recycleIdleWindows ? 3 : recordPinned ? 2 : 0,
    mark: recycleIdleWindows ? high : recordPinned ? warn : null,
    checkpoint: !recordPinned ? null : recycleIdleWindows && !activeReaders ? "TRUNCATE" : "PASSIVE",
    recycleIdleWindows, deferTruncate: recycleIdleWindows && activeReaders > 0, recordPinned, emitFault: recordPinned };
}

export function decideMemoryAction({ rssMb, heapMb = 0, mostMb = 1024, restartTimestamps = [], now }) {
  const recent = restartTimestamps.filter(t => t <= now && now - t <= DAY_MS);
  const exceeded = mostMb > 0 && rssMb >= mostMb;
  if (exceeded) recent.push(now);
  return { exceeded, action: exceeded ? "restart" : "none", again: exceeded ? "memory" : null,
    openTrouble: exceeded && recent.length >= 3, restartsIn24h: recent.length, restartTimestamps: recent,
    summary: { rssMb: Math.round(rssMb), heapMb: Math.round(heapMb), mostMb: Math.round(mostMb) } };
}

export function detectMemoryLeak(hourlyMins = [], { minHours = 12 } = {}) {
  const ordered = hourlyMins
    .filter(p => Number.isFinite(p?.hour) && Number.isFinite(p?.minRssMb))
    .sort((a, b) => a.hour - b.hour);
  if (ordered.length < minHours) return { leaking: false, hours: ordered.length, growthMb: 0 };
  const window = ordered.slice(-minHours);
  for (let i = 1; i < window.length; i++) {
    if (window[i].hour !== window[i - 1].hour + 1 || !(window[i].minRssMb > window[i - 1].minRssMb)) {
      return { leaking: false, hours: i, growthMb: 0 };
    }
  }
  return {
    leaking: true,
    hours: minHours,
    fromMb: window[0].minRssMb,
    toMb: window.at(-1).minRssMb,
    growthMb: Number((window.at(-1).minRssMb - window[0].minRssMb).toFixed(1))
  };
}

export function certReminderBucket(certDays, certWarnDays = 14) {
  if (certDays == null || certDays > certWarnDays) return null;
  if (certDays <= 1) return 1;
  if (certDays <= 3) return 3;
  return 14;
}

export function nextLocalHourSchedule({ nowMs, targetHour, lastRanLocalDate, timeZone = Temporal.Now.timeZoneId() }) {
  const day = Temporal.Instant.fromEpochMilliseconds(nowMs).toZonedDateTimeISO(timeZone).toPlainDate();
  const date = lastRanLocalDate && lastRanLocalDate >= day.toString()
    ? Temporal.PlainDate.from(lastRanLocalDate).add({ days: 1 }) : day;
  const when = date.toZonedDateTime({ timeZone, plainTime: { hour: targetHour } });
  return { at: Math.max(nowMs, when.epochMilliseconds), localDate: date.toString() };
}

export function planSampleThinning(rows, { now, buckets = new Map() }) {
  const keep = [], dropIds = [];
  for (const row of rows) {
    const age = now - row.at;
    const span = age < 30 * DAY_MS ? 10 * MINUTE_MS : HOUR_MS;
    const bucket = [span, Math.floor(row.at / span)].join(":");
    if (age > 2 * DAY_MS && buckets.get(row.machine) === bucket) dropIds.push(row.id ?? row);
    else keep.push(row);
    buckets.set(row.machine, bucket);
  }
  return { keep, dropIds };
}

export function evaluateProbeResult(probe, {
  certWarnDays = 14, keyWarnDays = 90, prevFailing, prevStage, prevCertBucket = null, fails, prevNotified, threshold = 3
} = {}) {
  const { ok, certDays = null, keyDays = null } = probe;
  const certExpiring = certDays != null && certDays <= certWarnDays;
  const keyExpiring = keyDays != null && keyDays <= keyWarnDays;
  const certBucket = certExpiring ? certReminderBucket(certDays, certWarnDays) : (keyExpiring ? "key" : null);
  const stage = !ok ? probe.stage : certExpiring || keyExpiring ? "cert" : "ok";
  const error = !ok ? probe.error ?? "public probe failed at " + stage
    : certExpiring ? `outer TLS certificate expires in ${certDays} days`
    : keyExpiring ? `inner server certificate expires in ${keyDays} days` : null;
  const needed = Math.max(1, Number(threshold) || 3);
  const wasNotified = prevNotified ?? Boolean(prevFailing && fails == null);
  const prevFails = fails ?? (wasNotified ? needed : 0);
  const nextFails = ok ? 0 : prevFails + 1;
  let notify = false, notified = false, recovered = false, retrying = false;
  if (!ok) {
    retrying = nextFails < needed;
    notify = nextFails >= needed && (!wasNotified || prevStage !== stage);
    notified = wasNotified || notify;
  } else if (stage === "cert") {
    notify = !(wasNotified && prevStage === "cert" && (prevCertBucket == null || prevCertBucket === certBucket));
    notified = true;
    recovered = Boolean(wasNotified && prevStage && prevStage !== "cert");
  } else {
    recovered = Boolean(wasNotified || prevFailing);
  }
  return { ok, stage, notify, error, level: !ok && stage === "cert" ? 3 : error ? 2 : 0,
    certDays, keyDays, certExpiring, keyExpiring, certBucket, fails: nextFails, notified, recovered, retrying };
}

export function evaluateHousekeepingLag(row, now) {
  const overdueMs = Math.max(0, now - row.next_due);
  const overdue = overdueMs >= row.max_lag_ms, escalate = overdueMs >= 2 * row.max_lag_ms;
  return { due: now >= row.next_due, overdue, escalate, overdueMs, level: escalate ? 3 : overdue ? 2 : 0 };
}

export function validateDeadManUrl(value, caller) {
  if (!atTerminal(caller)) fail("right", "deadManUrl is for the local installation owner");
  if (value.startsWith('"')) {
    try { value = JSON.parse(value); }
    catch { fail("usage", "invalid deadManUrl"); }
  }
  if (value === "") return value;
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.username || url.password)
    fail("usage", "deadManUrl must use HTTPS without login details");
  return url.href;
}

export const SCALING_STEPS = [
  { step: 1, key: "offload-agents", en: "Stop running agents and tests on the server.", zh: "先不在服务器上跑 Agent 和测试。" },
  { step: 2, key: "trim-retention", en: "Shorten retention days and move large files off the server.", zh: "缩短保留的天数，把大文件移走。" },
  { step: 3, key: "add-peer", en: "Add a peer machine to share some zones.", zh: "加一台对等机器分担几个分区。" },
  { step: 4, key: "migrate-host", en: "Migrate the whole server to a larger machine.", zh: "最后才整机搬迁到更大的机器。" }
];

export function evaluateScalingAdvice(health = {}) {
  const signals = [];
  if (health.loop?.sustainedSlow || (health.loop?.slowdownMs ?? 0) >= 10 * MINUTE_MS) {
    signals.push({ key: "slowdown10m", value: health.loop?.slowdownMs ?? null,
      en: "Response slowdown has lasted at least 10 minutes.", zh: "反应变慢持续了十分钟以上。" });
  }
  if (health.disk?.fullDays != null && health.disk.fullDays < 60) {
    signals.push({ key: "diskUnder60d", value: health.disk.fullDays,
      en: `Disk is projected to fill in ${health.disk.fullDays} days (< 60 days).`,
      zh: `硬盘预计 ${health.disk.fullDays} 天后写满（不足 60 天）。` });
  }
  if ((health.memory?.restarts24h ?? 0) > 1) {
    signals.push({ key: "memoryRestarts", value: health.memory.restarts24h,
      en: `Memory limit triggered ${health.memory.restarts24h} restarts in 24 hours.`,
      zh: `过去 24 小时因内存重启了 ${health.memory.restarts24h} 次。` });
  }
  if (health.backup?.lastSeconds != null && health.backup.lastSeconds > 120) {
    signals.push({ key: "backupOver120s", value: health.backup.lastSeconds,
      en: `Last backup took ${health.backup.lastSeconds}s (> 120s).`,
      zh: `最近一次备份耗时 ${health.backup.lastSeconds} 秒（超过 120 秒）。` });
  }
  const connections = (health.line?.nodes ?? 0) + (health.line?.pages ?? 0);
  if (connections > 300) {
    signals.push({ key: "connectionsOver300", value: connections,
      en: `Active connections reached ${connections} (> 300).`,
      zh: `当前同时在线连接数达到 ${connections}（超过 300）。` });
  }
  return { needed: signals.length > 0, signals, advice: signals.length ? SCALING_STEPS : [] };
}

export const PEER_DEADMAN_MS = 10 * MINUTE_MS;

export function evaluatePeerDeadman({ peers = {}, peerSeen = {}, now, thresholdMs = PEER_DEADMAN_MS }) {
  const nextSeen = { ...peerSeen };
  const silent = [], recovered = [];
  for (const [id, info] of Object.entries(peers)) {
    if (info?.online) {
      if (nextSeen[id]?.alerted) recovered.push({ id, lastSeenAt: nextSeen[id].at });
      nextSeen[id] = { at: now, alerted: false };
      continue;
    }
    const prev = nextSeen[id];
    const lastAt = prev?.at ?? info?.since ?? null;
    if (lastAt == null) continue;
    if (now - lastAt >= thresholdMs) {
      silent.push({ id, lastSeenAt: lastAt, silentMs: now - lastAt, alreadyAlerted: Boolean(prev?.alerted) });
      nextSeen[id] = { at: lastAt, alerted: true };
    } else if (!prev) {
      nextSeen[id] = { at: lastAt, alerted: false };
    }
  }
  return { silent, recovered, nextSeen };
}
