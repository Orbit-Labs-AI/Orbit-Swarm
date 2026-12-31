import { spawn } from "node:child_process";
import fs from "node:fs";
import { pruneReports } from "../../core/crash.mjs";
import { sweepShiftFolders } from "../../host/shift-folder.mjs";
import path from "node:path";
import { scheduler } from "node:timers/promises";
import { mask } from "../../core/scrub.mjs";

const WATCH_WORKER = path.resolve(import.meta.dirname, "../../core/watch-worker.mjs");
const DEFAULT_UPKEEP_TIMEOUT_MS = 10_000;
const MAX_WORKER_STDOUT = 64 * 1024;
const VALID_CLASSES = new Set(["machine", "network", "allowance", "provider", "refusal", "hang", "crash", "test", "repository", "hub", "data", "access"]);

export function isUpkeepPaused(hub, name, spec) {
  return Boolean(
    hub.resting?.has(spec?.module)
    || (spec?.module && hub.tables.rest?.get(spec.module))
    || hub.tables.rest?.get("watch " + name)
  );
}

function settingsSnapshot(hub) {
  const out = {};
  for (const key of hub.settings?.keys?.() ?? []) {
    const val = hub.setting(key);
    if (val === undefined || typeof val === "function" || typeof val === "symbol") continue;
    out[key] = val;
  }
  return out;
}

function runWorkerProcess(file, moduleName, watchName, settings, { timeoutMs, signal }) {
  return new Promise(resolve => {
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      TMPDIR: process.env.TMPDIR ?? "",
      LANG: process.env.LANG ?? ""
    };
    const child = spawn(process.execPath, [WATCH_WORKER, file, moduleName, watchName], {
      stdio: ["pipe", "pipe", "pipe"],
      env
    });
    const pid = child.pid ?? null;
    let settled = false, timedOut = false, out = "";
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      resolve(value);
    };
    const killHard = () => {
      try { if (child.pid) process.kill(child.pid, "SIGKILL"); } catch { /* already gone */ }
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
    };
    const onAbort = () => {
      killHard();
      finish({ ok: false, timedOut: false, aborted: true, class: "machine", what: "check aborted", pid });
    };
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener?.("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      killHard();
      finish({ ok: false, timedOut: true, class: "machine", what: `check timed out after ${Math.max(1, Math.round(timeoutMs / 1000))} s`, pid });
    }, timeoutMs);
    timer.unref?.();

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      if (out.length < MAX_WORKER_STDOUT) out += chunk.slice(0, MAX_WORKER_STDOUT - out.length);
    });
    child.stderr.on("data", () => {});
    child.on("error", err => finish({ ok: false, timedOut: false, class: "machine", what: err.message, pid }));
    child.on("close", () => {
      if (settled || timedOut) return;
      const line = out.trim().split("\n").at(-1) ?? "";
      try {
        const parsed = JSON.parse(line);
        finish({
          ok: Boolean(parsed.ok),
          what: parsed.what ?? null,
          class: typeof parsed.class === "string" ? parsed.class : null,
          next: parsed.next ?? null,
          pid: parsed.pid ?? pid,
          timedOut: false
        });
      } catch {
        finish({ ok: false, timedOut: false, class: "machine", what: "check worker exited without a result", pid });
      }
    });
    try {
      child.stdin.end(JSON.stringify(settings));
    } catch { /* child may exit early */ }
  });
}

async function executeUpkeep(hub, name, spec, { timeoutMs, signal } = {}) {
  const limitMs = Math.max(50, Number(timeoutMs ?? spec.timeoutMs ?? DEFAULT_UPKEEP_TIMEOUT_MS));
  const settings = settingsSnapshot(hub);
  const combined = signal && hub.signal ? AbortSignal.any([signal, hub.signal]) : (signal ?? hub.signal);
  if (spec.file && fs.existsSync(spec.file)) {
    return runWorkerProcess(spec.file, spec.module, name, settings, { timeoutMs: limitMs, signal: combined });
  }
  let timer;
  try {
    const res = await Promise.race([
      Promise.resolve().then(() => spec.look(structuredClone(settings))),
      new Promise(resolve => {
        timer = setTimeout(() => resolve({ ok: false, timedOut: true, class: "machine", what: `check timed out after ${Math.max(1, Math.round(limitMs / 1000))} s` }), limitMs);
        timer.unref?.();
      })
    ]);
    return {
      ok: Boolean(res?.ok),
      what: res?.what != null ? String(res.what) : null,
      class: typeof res?.class === "string" ? res.class : null,
      next: res?.next != null ? String(res.next) : null,
      timedOut: Boolean(res?.timedOut),
      pid: process.pid
    };
  } catch (err) {
    return { ok: false, what: String(err?.message ?? err), class: "machine", next: null, timedOut: false, pid: process.pid };
  } finally {
    clearTimeout(timer);
  }
}
import { backup, latestVerifiedBackup } from "../../core/backup.mjs";
import { checkIntegrityChild } from "../../core/doctor.mjs";
import { applyMode } from "../../core/keep-policy.mjs";
import { machineName, stateDirOf } from "../../core/move.mjs";
import { writeJsonAtomic } from "../../core/release.mjs";
import { DAY_MS, HOUR_MS, MINUTE_MS, evaluateHousekeepingLag, nextLocalHourSchedule,
  planSampleThinning } from "../../core/watch-policy.mjs";
import { cacheOf, dbFileOf, checkDisk, checkWal, checkMemory, checkHandles, emit, probeFront } from "./monitor.mjs";
import { hash } from "node:crypto";
import { utcDayFromMs, weekStartDay } from "../stats/telemetry-wire.mjs";

const schedule = (hub, nowMs, lastRanLocalDate) =>
  nextLocalHourSchedule({ nowMs, targetHour: hub.setting("backupAt"), lastRanLocalDate });

export function seedHousekeeping(hub) {
  const table = hub.tables.housekeeping, now = hub.now();
  const first = schedule(hub, now);
  const night = first.at > now ? first.at : schedule(hub, now, first.localDate).at;
  const probe = Math.max(1, hub.setting("probeEvery")) * MINUTE_MS;
  const backupEvery = Math.max(1, hub.setting("backupMaxAge")) * HOUR_MS;
  for (const [job, every_ms, max_lag_ms, next_due] of [
    ["backup", DAY_MS, backupEvery, night],
    ["clean", DAY_MS, 26 * HOUR_MS, night],
    ["check", DAY_MS, 26 * HOUR_MS, night],
    ["public-probe", probe, 2 * probe, now + probe],
    ["wal", MINUTE_MS, 5 * MINUTE_MS, now + MINUTE_MS],
    ["memory", MINUTE_MS, 5 * MINUTE_MS, now + MINUTE_MS]
  ]) {
    if (!table.get(job)) table.add({ job, every_ms, max_lag_ms, next_due, check_at: next_due });
  }
  for (const [name, spec] of hub.upkeep ?? []) {
    const job = "watch:" + name;
    const every_ms = Math.max(1000, Math.round(spec.every));
    const max_lag_ms = Math.max(every_ms, Math.round(spec.maxLag ?? Math.max(every_ms * 2, MINUTE_MS)));
    const existing = table.get(job);
    if (!existing) table.add({ job, every_ms, max_lag_ms, next_due: now + every_ms, check_at: now + every_ms });
    else if (existing.every_ms !== every_ms || existing.max_lag_ms !== max_lag_ms) {
      table.set(job, { every_ms, max_lag_ms });
    }
  }
  hub.modules.trouble?.expects?.(hub)?.register({
    kind: "backup", machine: machineName(hub), subject: "nightly-backup",
    every: backupEvery, class: "data", code: "backup.old", thing: "store/backup", now
  });
}

export function recordHousekeepingOk(hub, job, now = hub.now()) {
  const table = hub.tables.housekeeping, row = table.get(job);
  if (!row) return;
  const next = nextRun(hub, row, Math.max(now, row.last_ok ?? now));
  hub.tx(() => {
    table.set(job, { last_ok: now, err_text: null, next_due: next, check_at: next, retry_at: null,
      runs: row.runs + 1, trouble: null, escalated: 0 });
    if (job === "backup") {
      const exp = hub.modules.trouble?.expects?.(hub);
      const prev = hub.store.get("SELECT trouble FROM expect_deadline WHERE id = ?", `backup@${machineName(hub)}:nightly-backup`);
      exp?.succeeded({ kind: "backup", machine: machineName(hub), subject: "nightly-backup", now });
      if (prev?.trouble != null && prev.trouble !== row.trouble) {
        const expIncident = hub.tables.trouble.get(prev.trouble);
        if (expIncident && expIncident.solved == null) hub.modules.trouble.solved(hub, expIncident);
      }
    }
    if (row.trouble == null) return;
    const incident = hub.tables.trouble.get(row.trouble);
    if (incident?.thing === "housekeeping/" + job && incident.hub === machineName(hub)) {
      hub.modules.trouble.solved(hub, incident);
    }
  });
  return table.get(job);
}

function nextRun(hub, row, now) {
  return row.every_ms === DAY_MS ? schedule(hub, now, schedule(hub, now).localDate).at : now + row.every_ms;
}

const PROBE_RETRY_MS = [MINUTE_MS, 2 * MINUTE_MS];

function failure(hub, job, message, now = hub.now(), delayMs = null) {
  const table = hub.tables.housekeeping, row = table.get(job);
  if (!row) return;
  const retry_at = delayMs != null ? now + Math.min(delayMs, row.every_ms) : nextRun(hub, row, now);
  table.set(job, { last_err: now, err_text: message, retry_at, check_at: Math.min(row.check_at ?? Infinity, retry_at) });
}

export function evaluateHousekeepingRow(hub, row, now = hub.now()) {
  const lag = evaluateHousekeepingLag(row, now);
  const { job, max_lag_ms, next_due, last_ok, err_text } = row;
  let { trouble, escalated } = row, emitted;
  if (lag.overdue && (!trouble || lag.escalate && !escalated)) {
    const event = emit(hub, "hub.overdue", { job, overdueMs: lag.overdueMs, lastOk: last_ok, errText: err_text,
      ...(trouble && { escalated: true }) }, {
      level: lag.level, class: "hub", code: "overdue", thing: "housekeeping/" + job, trouble,
      text: `Housekeeping job ${job} is overdue by ${Math.round(lag.overdueMs / MINUTE_MS)} minutes.`
    });
    const troubleId = trouble ?? event.trouble ?? event.seq;
    emitted = { kind: trouble ? "escalated" : "opened", level: lag.level, troubleId };
    trouble = troubleId;
    escalated = Number(lag.escalate);
  }
  const retry_at = row.retry_at > now ? row.retry_at : null;
  const alarm = next_due + (trouble ? 2 : 1) * max_lag_ms;
  const check_at = escalated ? retry_at : Math.min(retry_at ?? Infinity, alarm);
  hub.tables.housekeeping.set(job, { trouble, escalated, check_at, retry_at });
  return { job, lag, nextCheck: check_at, emitted };
}

export async function runProbe(hub, options = {}) {
  try {
    const result = await probeFront(hub, options);
    if (result.ok) recordHousekeepingOk(hub, "public-probe", options.now);
    else {
      const retryMs = result.retrying ? (PROBE_RETRY_MS[(result.fails ?? 1) - 1] ?? PROBE_RETRY_MS.at(-1)) : null;
      failure(hub, "public-probe", result.error, options.now, retryMs);
    }
    return result;
  } catch (error) {
    failure(hub, "public-probe", "Public check failed.");
    throw error;
  }
}

export async function runUpkeep(hub, name, { timeoutMs, now, signal } = {}) {
  const spec = hub.upkeep?.get(name);
  const job = "watch:" + name;
  const table = hub.tables.housekeeping;
  const row = table.get(job);
  if (!spec || !row || isUpkeepPaused(hub, name, spec)) return { ok: true, skipped: true, name };
  const result = await executeUpkeep(hub, name, spec, { timeoutMs, signal });
  if (result.aborted || hub.closing) return { ...result, name };
  const at = now ?? hub.now();
  const what = result.what ? mask(result.what) : null;
  const nextHint = result.next ? mask(result.next) : null;
  const patience = Math.max(1, spec.patience ?? 1);
  const machine = machineName(hub);
  let fails = 0;
  let troubleId = null;
  hub.tx(() => {
    const cur = table.get(job);
    if (!cur) return;
    const nextDue = at + cur.every_ms;
    if (result.ok) {
      fails = 0;
      table.set(job, {
        last_ok: at, err_text: null, fails: 0, last_what: what, last_ok_state: 1, next_hint: null,
        next_due: nextDue, check_at: nextDue, retry_at: null, runs: cur.runs + 1, trouble: null, escalated: 0
      });
      const seen = new Set();
      const solveRow = inc => {
        if (!inc || inc.solved != null || seen.has(inc.id)) return;
        seen.add(inc.id);
        hub.modules.trouble?.solved(hub, inc, null, { how: "itself" });
      };
      if (cur.trouble != null) solveRow(hub.tables.trouble.get(cur.trouble));
      for (const thing of ["watch/" + name, "housekeeping/" + job]) {
        for (const inc of hub.tables.trouble.all("WHERE solved IS NULL AND era IS NULL AND thing = ? AND hub = ?", thing, machine)) {
          solveRow(inc);
        }
      }
      return;
    }
    fails = (cur.fails ?? 0) + 1;
    troubleId = cur.trouble;
    const openExisting = troubleId != null ? hub.tables.trouble.get(troubleId) : null;
    if (!openExisting || openExisting.solved != null) troubleId = null;
    if (fails >= patience && troubleId == null) {
      const cls = VALID_CLASSES.has(result.class) ? result.class : "machine";
      const opened = hub.modules.trouble?.take(hub, {
        kind: "trouble.reported",
        level: 2,
        class: cls,
        code: result.timedOut ? "watch.timeout" : "watch.failed",
        thing: "watch/" + name,
        by: "hub",
        text: what || `upkeep check ${name} failed`,
        data: { watch: name, module: spec.module, fails, patience, next: nextHint, timedOut: Boolean(result.timedOut) }
      });
      troubleId = opened?.trouble?.id ?? null;
    }
    table.set(job, {
      last_err: at, err_text: what || "check failed", fails, last_what: what, last_ok_state: 0, next_hint: nextHint,
      next_due: nextDue, check_at: nextDue, retry_at: null, runs: cur.runs + 1, trouble: troubleId
    });
  });
  return { ...result, name, fails, patience, trouble: troubleId };
}

export function due(hub, row) {
  const now = hub.now(), { job, next_due, max_lag_ms } = row;
  if (job.startsWith("watch:")) {
    const name = job.slice(6), spec = hub.upkeep?.get(name);
    if (!spec) {
      hub.tables.housekeeping.set(job, { check_at: null, retry_at: null });
      return;
    }
    if (isUpkeepPaused(hub, name, spec)) {
      const next = now + row.every_ms;
      hub.tables.housekeeping.set(job, { next_due: next, check_at: next, retry_at: null });
      return;
    }
  }
  // The first delivery may be hours late after sleep. Run it before judging a missed success;
  // the persisted target still governs escalation if the job fails or hangs.
  if (row.check_at === next_due && !row.trouble && (row.last_err == null || row.last_err < next_due)) {
    const check_at = Math.max(next_due + max_lag_ms, now + Math.min(max_lag_ms, MINUTE_MS));
    hub.tables.housekeeping.set(job, { check_at });
  } else {
    evaluateHousekeepingRow(hub, row, now);
    if (row.check_at !== next_due && (!row.retry_at || row.retry_at > now)) return;
  }
  if (job.startsWith("watch:")) {
    const name = job.slice(6);
    hub.order("watch.upkeep", { key: `upkeep-${name}-${row.check_at}`, ref: "watch/" + name, by: "hub", data: { name } });
  } else if (job === "backup" || job === "check") {
    const key = job + "-" + schedule(hub, row.check_at).localDate;
    hub.order("watch." + job, { key, by: "hub" });
  } else if (job === "public-probe") {
    hub.order("watch.probe", { key: "probe-" + row.check_at, by: "hub" });
  } else if (job === "memory") {
    hub.after(() => {
      checkMemory(hub);
      try { checkHandles(hub); } catch {}
      recordHousekeepingOk(hub, job);
    });
  } else if (job === "wal") {
    hub.after(async () => {
      try {
        await checkWal(hub);
        await checkDisk(hub);
        recordHousekeepingOk(hub, job);
      } catch (error) {
        failure(hub, job, "The disk or write-ahead log check failed.");
        throw error;
      }
    });
  }
}

export async function runPrune(hub, { now = hub.now(), stateDir = stateDirOf(hub) } = {}) {
  await hub.maintain();
  const buckets = new Map(), cutoff = now - 2 * DAY_MS, db = hub.store;
  let at = -1, machine = "", samplesThinned = 0;
  while (!hub.closing) {
    const rows = db.all(`SELECT at,machine FROM sample WHERE (at,machine)>(?,?) AND at<?
      ORDER BY at,machine LIMIT 200`, at, machine, cutoff);
    if (!rows.length) break;
    ({ at, machine } = rows.at(-1));
    const { dropIds } = planSampleThinning(rows, { now, buckets });
    hub.tx(() => {
      for (const sample of dropIds) db.run("DELETE FROM sample WHERE machine=? AND at=?", sample.machine, sample.at);
    });
    samplesThinned += dropIds.length;
    await scheduler.yield();
  }
  const crashPruned = pruneReports(hub, path.join(stateDir, "crash"), now);
  let fleetSealed = 0, fleetPruned = 0;
  if (hub.settings?.has("collect") && hub.setting("collect") && hub.modules.stats) {
    const today = utcDayFromMs(now);
    const oldestDay = db.value("SELECT min(day) FROM figure");
    if (oldestDay != null) {
      for (let wk = weekStartDay(oldestDay); wk + 9 <= today && !hub.closing; wk += 7) {
        if (db.value("SELECT 1 FROM fleet_seal WHERE week=?", wk)) continue;
        if (hub.modules.stats.materializeFleetWeek(db, wk, { now }).materialized) fleetSealed++;
      }
    }
    fleetPruned = hub.modules.stats.pruneDailyFigures(db, { now });
    hub.modules.stats.detectOddFaults(hub, { now, openTrouble: true });
    if (db.value("SELECT 1 FROM sqlite_master WHERE type='table' AND name='intake_receipt'")) {
      db.run("DELETE FROM intake_receipt WHERE at < ?", now - 400 * DAY_MS);
    }
  }
  const guardPruned = hub.modules.guard?.prune ? hub.modules.guard.prune(hub, { now }) : { screening: 0, trail: 0 };
  let shiftFoldersPruned = 0;
  try {
    const swept = await sweepShiftFolders({
      root: path.dirname(stateDir), stateDir, db: hub.store, now,
      activeFolders: hub.modules.env?.active?.(hub),
      sharedDirs: hub.store.file === ":memory:" ? [] : undefined,
      shouldStop: () => hub.closing
    });
    shiftFoldersPruned = swept.removed.length;
  } catch {}
  let objectIssues = 0;
  try {
    objectIssues = auditObjects(hub, { sampleRate: 0.01, now }).missing.length;
  } catch {}
  return { samplesThinned, crashPruned, fleetSealed, fleetPruned, guardPruned, shiftFoldersPruned, objectIssues };
}

export function auditObjects(hub, { sampleRate = 0.01, now = hub.now() } = {}) {
  if (!hub.store || hub.closing) return { checked: 0, missing: [] };
  const total = hub.store.value("SELECT count(*) FROM object") ?? 0;
  if (!total) return { checked: 0, missing: [] };
  const want = Math.max(1, Math.min(total, Math.ceil(total * sampleRate)));
  const rows = hub.store.all("SELECT digest, form, bytes, body FROM object ORDER BY digest LIMIT ?", want);
  const missing = [];
  for (const row of rows) {
    let reason = null;
    if (row.form < 2) {
      try {
        const data = hub.objects?.inline?.(row.digest);
        if (!data || hash("sha256", data) !== row.digest) reason = "hash mismatch";
      } catch (err) {
        reason = err?.message || "corrupt inline object";
      }
    } else if (row.form === 2) {
      const file = hub.objects?.path?.(row.digest);
      if (!file || !fs.existsSync(file)) reason = "missing object file";
      else {
        try {
          const data = fs.readFileSync(file);
          if (data.length !== row.bytes || hash("sha256", data) !== row.digest) reason = "hash mismatch";
        } catch (err) {
          reason = err?.message || "unreadable object file";
        }
      }
    }
    if (reason) {
      missing.push({ digest: row.digest, reason });
      emit(hub, "data.missing", { digest: row.digest, reason, at: now, code: "object.missing" }, {
        level: 3, class: "data", code: "object.missing", thing: "store/" + machineName(hub),
        text: `Stored object ${row.digest.slice(0, 12)} failed verification (${reason}).`
      });
    }
  }
  return { checked: rows.length, missing };
}

export async function makeBackup(hub, why, { key, skipBoot, signal } = {}) {
  const stateDir = stateDirOf(hub);
  let result;
  try {
    if (why === "night") {
      await runPrune(hub);
      recordHousekeepingOk(hub, "clean");
    }
    result = await backup({ why, hub, stateDir, dbFile: dbFileOf(hub), callKey: key, skipBoot, signal,
      now: hub.now(), backupTo: hub.setting("backupTo"), backupEncrypt: hub.setting("backupEncrypt"),
      backupKeep: hub.setting("backupKeep") });
  } catch (error) {
    const message = "Backup failed; run swarm doctor.";
    emit(hub, "hub.backup", { why, seconds: 0, bytes: 0, objects: 0, tried: false,
      second: false, encrypted: false, error: message }, {
      level: 3, class: "data", code: "backup.failed", thing: "backup/" + machineName(hub), text: message
    });
    hub.count("backup.failed");
    failure(hub, "backup", message);
    if (why === "night") {
      const now = hub.now(), machine = machineName(hub);
      const exp = hub.modules.trouble?.expects?.(hub);
      const expId = `backup@${machine}:nightly-backup`;
      const rec = exp && hub.store.get("SELECT * FROM expect_deadline WHERE id = ? AND enabled = 1 AND trouble IS NULL", expId);
      if (rec && now - rec.last_ok >= rec.every) {
        hub.store.run("UPDATE expect_deadline SET due = min(due, ?) WHERE id = ?", now, expId);
        exp.checkDue({
          machine, now,
          openIncident: (fault, row) => hub.modules.trouble.take(hub, {
            ...fault,
            kind: row.kind === "backup" ? "hub.overdue" : fault.kind,
            data: { ...fault.data, job: row.kind }
          })?.trouble?.id ?? null
        });
      }
      return { ok: false, why, error: message };
    }
    throw error;
  }
  const { name, manifest, second } = result, { bytes, objects, tried } = manifest;
  const prevBackup = cacheOf(hub).backup;
  const secondOk = second.skipped ? null : Boolean(second.ok);
  const secondError = !second.skipped && !second.ok ? (second.error ?? "offsite backup failed") : null;
  const secondLastAt = second.skipped ? (prevBackup.secondLastAt ?? null)
    : (second.lastOkAt ?? (second.ok ? manifest.at : prevBackup.secondLastAt ?? null));
  const status = { why, seconds: tried.seconds, bytes, objects, tried: tried.ok,
    second: secondOk, encrypted: Boolean(second.encrypted),
    ...(secondLastAt != null && { secondLastAt }),
    ...(secondError && { secondError }) };
  const say = secondError
    ? `warning: Local backup ${name} verified in ${tried.seconds} s, but offsite copy failed: ${secondError}.`
    : `ok: Backup ${name} verified in ${tried.seconds} s.`;
  cacheOf(hub).backup = { lastAt: manifest.at, tried: true, second: status.second, encrypted: status.encrypted, secondLastAt, secondError };
  const offsiteThing = "backup-offsite/" + machineName(hub);
  if (secondError) {
    emit(hub, "hub.backup", status, {
      level: 2, class: "data", code: "backup.offsite", thing: offsiteThing, text: say
    });
  } else {
    emit(hub, "hub.backup", status, { class: "data", text: say });
    if (secondOk === true || !hub.setting("backupTo")) {
      const open = hub.tables.trouble.first("WHERE thing=? AND hub=? AND solved IS NULL", offsiteThing, machineName(hub));
      if (open) hub.tx(() => hub.modules.trouble.solved(hub, open));
    }
  }
  emit(hub, "backup.made", { why, bytes, objects });
  hub.count("backup.done");
  hub.count("backup.verified");
  recordHousekeepingOk(hub, "backup");
  const next = secondError
    ? (/key unavailable/i.test(secondError) ? "swarm server backup-key show" : "swarm server show")
    : "swarm server backups";
  return { ok: true, id: name, ...status, ...(secondError && { warning: secondError }), say, next };
}

function newestHealthyPeer(hub) {
  const peer = hub.peer;
  if (!peer?.links?.size) return null;
  const selfId = peer.id ?? machineName(hub);
  let witnesses = new Set();
  try { witnesses = new Set(peer.witnesses?.() ?? []); } catch {}
  let copies = null;
  try { if (typeof peer.copies === "function") copies = new Set(peer.copies()); } catch {}
  let origins = [];
  try { origins = Object.keys(hub.ledger?.vector?.() ?? {}); } catch {}
  let best = null;
  for (const [id, link] of peer.links) {
    if (!id || id === selfId) continue;
    if (!link || link.done || link.sealed || link.info?.paused) continue;
    if (witnesses.has(id)) continue;
    if (copies && !copies.has(id)) continue;
    if (typeof peer.syncError === "function" && peer.syncError(id)) continue;
    try { if (hub.ledger?.closedAt?.(id)) continue; } catch {}
    let ackSelf = 0, ackTotal = 0;
    if (typeof hub.ledger?.acked === "function") {
      try {
        ackSelf = hub.ledger.acked(id, selfId) ?? 0;
        for (const origin of new Set([...origins, selfId, id])) ackTotal += hub.ledger.acked(id, origin) ?? 0;
      } catch {}
    }
    if (link.info?.heads && typeof link.info.heads === "object") {
      let headSum = 0;
      for (const h of Object.values(link.info.heads)) headSum += Array.isArray(h) ? (Number(h[0]) || 0) : (Number(h) || 0);
      if (headSum > ackTotal) ackTotal = headSum;
    }
    const since = Number(link.info?.since ?? 0);
    if (!best || ackSelf > best.ackSelf || (ackSelf === best.ackSelf && ackTotal > best.ackTotal) ||
        (ackSelf === best.ackSelf && ackTotal === best.ackTotal && since > best.since) ||
        (ackSelf === best.ackSelf && ackTotal === best.ackTotal && since === best.since && id < best.id)) {
      best = { id, ackSelf, ackTotal, since };
    }
  }
  return best?.id ?? null;
}

export async function checkDatabase(hub, full = false, { nightly = false, caller, requestRestart, checkFn } = {}) {
  const dbFile = dbFileOf(hub);
  const result = checkFn ? await checkFn(dbFile, { full, objects: full })
    : hub.store.file === ":memory:" ? { ok: true, dbOk: true, check: "ok" }
    : await checkIntegrityChild(dbFile, { full, objects: full });
  const { ok, check, badObjects } = result;
  const dbOk = result.dbOk ?? ok;
  Object.assign(cacheOf(hub).database, { checkedAt: hub.now(), check });
  if (ok) {
    emit(hub, "store.checked", { ok, full, check });
    if (nightly) {
      hub.modules.trouble?.audit(hub);
      recordHousekeepingOk(hub, "check");
    }
    return { ok, check, full, say: "ok: Database integrity check passed.", next: "swarm server show" };
  }
  if (dbOk) {
    // SQLite and inline rows passed integrity_check; only external content-addressed object file(s) failed verification.
    const say = `Stored object verification failed (${check}); database is intact.`;
    emit(hub, "data.missing", { check, full, digests: badObjects ?? [], code: "object.missing" }, {
      level: 3, class: "data", code: "object.missing", thing: "store/" + machineName(hub), text: say
    });
    if (nightly) failure(hub, "check", say);
    return { ok: false, dbOk: true, check, full, ...(badObjects?.length && { badObjects }), say, next: "swarm doctor" };
  }
  const stateDir = stateDirOf(hub);
  const backupInfo = latestVerifiedBackup(stateDir);
  const newestBackup = backupInfo?.name ?? null;
  const newestBackupDir = backupInfo?.dir ?? null;
  const newestPeer = newestHealthyPeer(hub);
  const next = newestBackupDir ? "swarm server restore " + newestBackupDir : newestPeer ? "swarm server show" : "swarm doctor";
  const sourceHint = newestBackup ? " Latest verified backup: " + newestBackup + "."
    : newestPeer ? " Newest healthy peer: " + newestPeer + "." : "";
  const say = "Database integrity check failed; switching to local read-only mode." + sourceHint;
  const corruptFile = path.join(stateDir, "corrupt.json");
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  writeJsonAtomic(corruptFile, {
    at: new Date(hub.now()).toISOString(),
    check,
    db: dbFile,
    newestBackup,
    newestBackupDir,
    newestBackupAt: backupInfo?.manifest?.at ?? null,
    newestBackupSeq: backupInfo?.manifest?.seq ?? null,
    newestPeer,
    next
  });
  try {
    emit(hub, "hub.corrupt", { check, newestBackup, newestPeer }, {
      level: 3, class: "data", code: "damaged", thing: "store/" + machineName(hub), text: say
    });
    failure(hub, "check", say);
  } catch { /* Never rely on a damaged database to persist its own corruption alert. */ }
  applyMode(hub, { mode: "read", skip: [...(hub.skipped ?? [])] });
  if (hub.live.memberLines?.size) {
    for (const line of [...hub.live.memberLines.values()]) {
      try { line.close(); } catch {}
    }
  }
  void hub.live.closePublic?.().catch(() => {});
  const sendAgain = () => {
    const msg = { again: "read", check, newestBackup, newestPeer };
    if (requestRestart) requestRestart(msg);
    else if (process.connected && process.send) process.send(msg);
  };
  if (caller?.signal && !caller.signal.aborted) {
    let sent = false;
    const fire = () => { if (sent) return; sent = true; clearTimeout(timer); sendAgain(); };
    const timer = setTimeout(fire, 500);
    timer.unref?.();
    caller.signal.addEventListener("abort", fire, { once: true });
  } else {
    sendAgain();
  }
  return { ok, check, mode: "read", corruptFile, newestBackup, newestBackupDir, newestPeer, say, next };
}
