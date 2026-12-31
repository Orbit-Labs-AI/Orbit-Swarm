import fs from "node:fs";
import path from "node:path";
import pkg from "../package.json" with { type: "json" };
import { writeJsonAtomic } from "./release.mjs";
import { extractSite, mask, reportSignature, sanitizeStack } from "./scrub.mjs";
import { recent } from "./steps.mjs";
import { STATE } from "./paths.mjs";

export { canSkipStep, decideRecovery } from "./keep-policy.mjs";
export const CRASH_MAX_FILES = 100;
export const CRASH_MAX_AGE_MS = 90 * 86_400_000;
const kinds = { tcp: "socket", udp: "socket", fs_event: "file", fs_poll: "file",
  timer: "timer", pipe: "pipe", tty: "pipe", process: "process" };
const mib = n => Math.round(n > 10_000 ? n / 1048576 : n ?? 0);

function readTailLines(file) {
  if (!fs.existsSync(file)) return [];
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    if (!size) return [];
    const bytes = Buffer.alloc(Math.min(size, 128 * 1024));
    const n = fs.readSync(fd, bytes, 0, bytes.length, size - bytes.length);
    const lines = bytes.toString("utf8", 0, n).trimEnd().split("\n");
    if (size > bytes.length) lines.shift();
    return lines.filter(Boolean);
  } finally { fs.closeSync(fd); }
}

function tail(file) {
  let lines = readTailLines(file);
  if (lines.length < 200) {
    const prior = readTailLines(file + ".1");
    if (prior.length) lines = [...prior, ...lines];
  }
  if (!lines.length) return [];
  return mask(lines.slice(-200).join("\n")).split("\n").filter(Boolean);
}

export function listCrashFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && e.name.endsWith(".json"))
    .map(e => e.name).sort();
}

export const readCrashFile = file => JSON.parse(fs.readFileSync(file, "utf8"));

export function* crashRecords(dir, since = 0) {
  for (const name of listCrashFiles(dir)) {
    const file = path.join(dir, name), id = name.slice(0, -5);
    const at = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    if (at == null || at < since) continue;
    try { yield { at, ...readCrashFile(file), id }; }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      yield { id, at, errorAbsent: "unreadable crash record", sign: "unknown" };
    }
  }
}

function diagnostics(report, end, absent) {
  if (!report) {
    const reason = end.signal === "SIGKILL" ? "SIGKILL" : end.silent ? "unresponsive hub killed" : "unavailable";
    return { error: null, errorAbsent: absent ?? `no diagnostic report (${reason})`, site: null,
      sign: reportSignature("UnknownError", end.signal, []), memory: null, handles: null };
  }
  const js = report.javascriptStack ?? report.error ?? {};
  const message = mask(js.message || `The hub ended with ${end.signal ?? end.code ?? "unknown"}`);
  const name = mask(report.error?.name ?? (/^([\w.]+):/.exec(message)?.[1] ?? "Error"));
  const code = mask(report.error?.code ?? end.signal ?? null);
  const stack = sanitizeStack(js.stack ?? report.error?.stack), frame = extractSite(stack);
  const rss = report.resourceUsage?.rss ?? report.memory?.rss, heap = report.javascriptHeap?.usedMemory ?? report.memory?.heap;
  const memory = rss == null && heap == null ? null : { rss: mib(rss), heap: mib(heap) };
  let handles = report.handles ?? null;
  if (!handles && Array.isArray(report.libuv)) {
    handles = {};
    for (const { type } of report.libuv) {
      const key = Object.hasOwn(kinds, type) ? kinds[type] : "other";
      handles[key] = (handles[key] ?? 0) + 1;
    }
  }
  return { error: { name, code, message, stack, site: frame ? `${frame.file}:${frame.line}` : null },
    site: frame?.site ?? null, sign: reportSignature(name, code, stack), memory, handles };
}

export function writeCrashFile({ stateDir, end = { code: 1 }, upSeconds = 0, now = Date.now(), version = pkg.version,
  system = (process.platform === "darwin" ? "macos" : process.platform) + "-" + process.arch,
  nodeVersion = process.versions.node, diagnostic, logFile, stepsFile, dbFile, database, times, since,
  changed = [], protectedIds = new Set(), deferPruning = false }) {
  const dir = path.join(stateDir, "crash"), file = path.join(stateDir, "diagnostic.json");
  const consume = diagnostic === undefined && fs.existsSync(file);
  let absent;
  if (consume) {
    try { diagnostic = readCrashFile(file); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      absent = "incomplete diagnostic report";
    }
  }
  const details = diagnostics(diagnostic, end, absent), history = [...crashRecords(dir)];
  const stamp = new Date(now).toISOString().replaceAll(":", "-").slice(0, -1);
  let next = 1, repeats = 1, start = since ?? now;
  for (const old of history) {
    if (old.id.startsWith(stamp + "-")) next = Math.max(next, 1 + (Number(old.id.slice(stamp.length + 1)) || 0));
    if (old.sign !== details.sign) continue;
    repeats++;
    start = Math.min(start, Date.parse(old.since) || old.at);
  }
  const id = stamp + "-" + String(next).padStart(6, "0"), output = path.join(dir, id + ".json");
  const steps = recent(stepsFile ?? path.join(stateDir, "steps")).map(({ at, step, trace, sum, truncated }) =>
    ({ at: new Date(at).toISOString().slice(11, 23), step, trace, sum, truncated: Boolean(truncated) }));
  const last = steps.at(-1), size = dbFile && fs.statSync(dbFile, { throwIfNoEntry: false })?.size;
  const record = {
    id, at: now, version, system, node: String(nodeVersion).replace(/^v/, ""), up: Math.max(0, +Number(upSeconds).toFixed(3)),
    end: { code: end.code ?? null, signal: end.signal ?? null, silent: Boolean(end.silent) }, ...details,
    step: last?.step ?? null, stepTruncated: last?.truncated ?? false, steps, trace: last?.trace ?? null,
    database: database ?? { megabytes: +((size || 0) / 1048576).toFixed(2), check: "unknown", last: null, heard: null },
    log: tail(logFile ?? path.join(stateDir, "logs/hub.log")), changed, times: Math.max(repeats, times ?? 0),
    since: new Date(start).toISOString()
  };
  writeJsonAtomic(output, record);
  if (consume) fs.rmSync(file);
  if (!deferPruning) pruneCrashFiles(dir, { now, protectedIds }, [...history, record]);
  return { file: output, record };
}

export function pruneCrashFiles(dir, { now = Date.now(), maxFiles = CRASH_MAX_FILES,
  maxAgeMs = CRASH_MAX_AGE_MS, protectedIds = new Set() } = {}, history = [...crashRecords(dir)]) {
  const removed = [];
  let kept = 0;
  for (const { id, at } of history.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id))) {
    if (protectedIds.has(id) || protectedIds.has(id + ".json")) continue;
    if (now - at <= maxAgeMs && kept++ < maxFiles) continue;
    fs.rmSync(path.join(dir, id + ".json"), { force: true });
    removed.push(id);
  }
  return removed;
}

export function crashToFault(record, { machine = "here" } = {}) {
  const { id, site, sign, end, error, errorAbsent, times, step, since, trace } = record;
  const text = end?.silent ? "The hub stopped responding and was restarted by the keeper."
    : `The hub ended unexpectedly (${end?.signal ?? end?.code ?? "unknown"}).`;
  return { kind: "hub.crash", level: 3, class: "hub", code: end?.silent ? "deaf" : "crash", by: "hub",
    thing: site ? "site/" + site : "module/hub", ref: "machine/" + machine, machine, trace: trace ?? undefined,
    text: mask(error?.message ?? errorAbsent ?? text).slice(0, 300),
    detail: mask(JSON.stringify({ id, sign, site, step, end, error, errorAbsent, times })),
    data: { report: id, sign, site, step, times, since } };
}

export function pruneReports(hub, dir, now = hub.now(), history = [...crashRecords(dir)], protectedIds = new Set()) {
  for (const { id } of history) {
    const name = id + ".json";
    if (hub.tables.trouble.first("WHERE solved IS NULL AND report IN (?,?,?)", id, name, path.join(dir, name))) {
      protectedIds.add(id);
    }
  }
  const maxAgeMs = Math.max(1, hub.setting("keepCrash")) * 86400000;
  return pruneCrashFiles(dir, { now, maxAgeMs, protectedIds }, history).length;
}

export function reportCrashes(hub, { stateDir = STATE, after = "start", awayMs = 0, skipped = [] } = {}) {
  if (hub.mode === "read" || hub.mode === "trial") return;
  const dir = path.join(stateDir, "crash");
  const base = { after, mode: hub.mode ?? "normal", skipped: skipped.length ? skipped : undefined };
  const history = [...crashRecords(dir)], protectedIds = new Set();
  const unreported = [];
  for (const record of history) {
    const event = hub.store.get(`SELECT trouble FROM event WHERE kind='hub.started'
      AND json_extract(data,'$.report')=? LIMIT 1`, record.id);
    if (!event) unreported.push(record);
    else if (event.trouble && hub.tables.trouble.get(event.trouble)?.solved === null) protectedIds.add(record.id);
  }
  for (let i = 0; i < unreported.length; i++) {
    const record = unreported[i];
    const fault = crashToFault(record);
    const event = hub.emit("hub.started", { ...fault, ref: "machine/server",
      data: { ...fault.data, ...base, awayMs: i === unreported.length - 1 ? awayMs : 0, code: fault.code, after: "crash" } });
    if (hub.modules.telemetry?.recordCrashReport && !hub.resting?.has("telemetry")) {
      try { hub.modules.telemetry.recordCrashReport(hub, record, { immediate: true, at: hub.now() }); }
      catch (error) { hub.fault("recording crash telemetry", error); }
    }
    if (event.trouble && hub.tables.trouble.get(event.trouble)?.solved === null) protectedIds.add(record.id);
  }
  pruneReports(hub, dir, hub.now(), history, protectedIds);
  if (!unreported.length) hub.emit("hub.started", { by: "hub", ref: "machine/server", data: { ...base, awayMs } });
  if (hub.mode === "rest" && hub.modules.human?.raise) {
    const zh = hub.setting?.("userLanguage") === "zh";
    hub.modules.human.raise(hub, {
      type: "step",
      source: "hub/rest",
      cause: "hub:rest",
      requiredRight: "admin",
      urgent: "rest",
      title: zh ? "调度服务已进入休眠模式" : "The hub entered rest mode after repeated crashes",
      why: zh
        ? "十分钟内连续崩溃五次，自动调度已暂停以保护数据。请先检查崩溃原因，再恢复服务。"
        : "Automatic dispatch is paused after five crashes in ten minutes to protect your data. Inspect the cause before resuming.",
      steps: zh
        ? ["运行 swarm doctor 检查故障原因和崩溃记录。", "确认安全后运行 swarm server rest --off 恢复运行。"]
        : ["Run swarm doctor to inspect the cause and crash reports.", "Run swarm server rest --off when ready to resume."]
    });
  }
}

export function groupCrashesBySignature(dir, { sinceMs = 0 } = {}) {
  const bySign = Map.groupBy(crashRecords(dir, sinceMs), row => row.sign ?? "unknown");
  return Array.from(bySign, ([sign, rows]) => ({ sign, site: rows.find(r => r.site)?.site ?? null,
    step: rows[0].step, count: rows.length, latest: rows.at(-1).id, error: rows[0].error?.name ?? null }))
    .sort((a, b) => b.count - a.count);
}
