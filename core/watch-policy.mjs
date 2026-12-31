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
  certWarnDays = 14, keyWarnDays = 90, prevFailing, prevStage, fails, prevNotified, threshold = 3
} = {}) {
  const { ok, certDays = null, keyDays = null } = probe;
  const certExpiring = certDays != null && certDays <= certWarnDays;
  const keyExpiring = keyDays != null && keyDays <= keyWarnDays;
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
    notify = !(wasNotified && prevStage === "cert");
    notified = true;
    recovered = Boolean(wasNotified && prevStage && prevStage !== "cert");
  } else {
    recovered = Boolean(wasNotified || prevFailing);
  }
  return { ok, stage, notify, error, level: !ok && stage === "cert" ? 3 : error ? 2 : 0,
    certDays, keyDays, certExpiring, keyExpiring, fails: nextFails, notified, recovered, retrying };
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
