import { scheduleDrill, drillCommand, drillJob } from "./watch/drill.mjs";
import { custody } from "./watch/custody.mjs";
import { copyStatus } from "../core/picture.mjs";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import path from "node:path";
import { clock, span } from "../core/text.mjs";
import { duration } from "../core/value.mjs";
import { diskAdvice, fail } from "../core/answer.mjs";
import pkg from "../package.json" with { type: "json" };
import { cleanupBackupStaging, listBackups, propagateErasure, readRemoteBackup, recordWipe } from "../core/backup.mjs";
import { importItem } from "./watch/import.mjs";
import { decommission, exchange, exportBoard } from "../core/export.mjs";
import { atTerminal } from "../core/rights.mjs";
import { acknowledgeKeyPin, advertiseMove, assertNotFenced, getKeyRotationState, getMoveState,
  machineName, MOVE_SQL, moveServer, rotateServerKey, serveMove,
  stateDirOf } from "../core/move.mjs";
import { accessReviewAdvice, advanceGeneration, BOARD_SQL, fetchItem, generation, isAccessReviewPending } from "../core/restore.mjs";
import { blockedAdvice, classifyDiskLevel, DAY_MS, DEFAULT_DISK_MARKS, DEFAULT_WAL_MARKS, evaluatePeerDeadman, evaluateScalingAdvice, HOUR_MS, MINUTE_MS, validateDeadManUrl } from "../core/watch-policy.mjs";
import { cacheOf, checkDisk, checkWal, emit } from "./watch/monitor.mjs";
import { checkDatabase, due, isUpkeepPaused, makeBackup, runProbe, runUpkeep, seedHousekeeping } from "./watch/maintenance.mjs";

export { checkDisk, checkWal, checkMemory, checkHandles, checkNetworkAway } from "./watch/monitor.mjs";
export function checkPeerDeadman(hub, { now = hub.now(), peers } = {}) {
  const c = cacheOf(hub);
  const peerMap = peers ?? Object.fromEntries(
    hub.store.all("SELECT id FROM neighbor WHERE id>'' ORDER BY id LIMIT 1000").map(({ id }) => {
      const link = hub.peer?.links.get(id);
      return [id, { online: Boolean(link), since: link?.info.since ?? c.startedAt }];
    })
  );
  const res = evaluatePeerDeadman({ peers: peerMap, peerSeen: c.peerSeen ?? {}, now });
  c.peerSeen = res.nextSeen;
  if (!hub.modules?.human?.raise || hub.store.readOnly) return res;
  const zh = hub.settings?.has("userLanguage") && hub.setting("userLanguage") === "zh";
  for (const item of res.silent) {
    if (item.alreadyAlerted) continue;
    const source = "deadman/" + item.id;
    hub.tx(() => hub.modules.human.raise(hub, {
      type: "news", form: "read", source, cause: "peer-deadman:" + item.id, requiredRight: "own",
      title: zh
        ? `对等机器 ${item.id} 已超过 10 分钟未联系（上次联系：${clock(item.lastSeenAt)}）。`
        : `Peer ${item.id} has been silent for over 10 minutes (last contact: ${clock(item.lastSeenAt)}).`
    }));
  }
  for (const item of res.recovered) {
    hub.modules.human?.settle?.(hub, "deadman/" + item.id, "reconnected");
  }
  return res;
}
export { recordHousekeepingOk, runPrune, runProbe, runUpkeep, auditObjects } from "./watch/maintenance.mjs";

const sql = `${BOARD_SQL}
${MOVE_SQL}
CREATE TABLE IF NOT EXISTS drill_schedule (id INTEGER PRIMARY KEY, due INTEGER, month TEXT, report TEXT, failures INTEGER, cause TEXT);
CREATE TABLE IF NOT EXISTS housekeeping (
  job TEXT PRIMARY KEY, every_ms INTEGER NOT NULL, max_lag_ms INTEGER NOT NULL,
  last_ok INTEGER, last_err INTEGER, err_text TEXT, next_due INTEGER NOT NULL,
  runs INTEGER NOT NULL DEFAULT 0, check_at INTEGER, retry_at INTEGER, trouble INTEGER, escalated INTEGER NOT NULL DEFAULT 0,
  fails INTEGER NOT NULL DEFAULT 0, last_what TEXT, last_ok_state INTEGER, next_hint TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS housekeeping_next ON housekeeping(next_due);
`;

function diskPausedByReserve(hub) {
  return Boolean(hub.live.diskFull?.releasedSpare || (hub.live.diskFull && hub.store.spareNeeded && !hub.store.hasSpare));
}

function liveDisk(hub) {
  const c = cacheOf(hub);
  if (c.disk.synthetic || !hub.store.file || hub.store.file === ":memory:") return c.disk;
  try {
    const dir = stateDirOf(hub);
    const stat = fs.statfsSync(dir);
    const freeBytes = stat.bavail * stat.bsize;
    const freeGb = Number((freeBytes / (2 ** 30)).toFixed(2));
    const db = hub.store.file;
    const stateBytes = ["", "-wal", "-shm"].reduce((n, ext) => n + (fs.statSync(db + ext, { throwIfNoEntry: false })?.size ?? 0), 0);
    const stateGb = Number((stateBytes / (2 ** 30)).toFixed(3));
    const status = classifyDiskLevel(freeBytes / (2 ** 30), hub.setting("diskMarks"));
    const blockWrites = status.blockWrites || diskPausedByReserve(hub);
    return { ...c.disk, freeGb, stateGb, ...status, blockWrites, uploadsPaused: status.stopUploadsRuns || blockWrites };
  } catch {
    return c.disk;
  }
}

function operationStatus(hub) {
  const pause = hub.live.reviewHistory ? "history" : "rest";
  const disk = liveDisk(hub);
  const blockedBy = hub.live.copied ? null : hub.readOnly ? "read" : hub.rest ? pause : (disk.blockWrites || diskPausedByReserve(hub)) ? "full" : null;
  return { ...(blockedBy && { blockedBy }),
    ...(isAccessReviewPending(stateDirOf(hub)) && { accessReviewPending: true }) };
}

function health(hub) {
  if (hub.access) return hub.health();
  const now = hub.now(), c = cacheOf(hub);
  const diskLive = liveDisk(hub), { freeGb, stateGb, full, fullDays = null } = diskLive;
  const { lastAt, tried, second, encrypted, secondLastAt, secondError, lastSeconds = null } = c.backup;
  let { mb: dbMb, walMb, checkedAt, check } = c.database;
  if (hub.store.file && hub.store.file !== ":memory:") {
    const dbBytes = fs.statSync(hub.store.file, { throwIfNoEntry: false })?.size;
    if (dbBytes != null) {
      const walBytes = fs.statSync(hub.store.file + "-wal", { throwIfNoEntry: false })?.size ?? 0;
      dbMb = Number((dbBytes / (2 ** 20)).toFixed(2));
      walMb = Number((walBytes / (2 ** 20)).toFixed(2));
    }
  }
  const { seenAt, ok, certDays, keyDays } = c.public, at = hub.live.public?.at?.[0]?.url ?? null; // open is open, also before the first look from outside
  const rows = hub.tables.housekeeping.all("ORDER BY next_due LIMIT 200");
  const byJob = new Map(rows.map(r => [r.job, r]));
  const activeRows = rows.filter(r => {
    if (!r.job.startsWith("watch:")) return true;
    const name = r.job.slice(6), spec = hub.upkeep?.get(name);
    return spec && !isUpkeepPaused(hub, name, spec);
  });
  const next = activeRows.find(r => r.next_due > now) ?? activeRows[0];
  const overdue = activeRows.filter(r => now - r.next_due >= r.max_lag_ms).map(r => r.job);
  const watches = [...(hub.upkeep ?? []).entries()].map(([name, spec]) => {
    const r = byJob.get("watch:" + name);
    const paused = isUpkeepPaused(hub, name, spec);
    return {
      name, module: spec.module,
      ok: r?.last_ok_state == null ? null : Boolean(r.last_ok_state),
      what: r?.last_what ?? null,
      next: r?.next_hint ?? null,
      fails: r?.fails ?? 0,
      patience: spec.patience ?? 1,
      lastOk: r?.last_ok ?? null,
      lastErr: r?.last_err ?? null,
      nextDue: r?.next_due ?? null,
      trouble: r?.trouble ?? null,
      overdue: Boolean(r && !paused && now - r.next_due >= r.max_lag_ms),
      paused
    };
  });
  const peers = {};
  for (const { id } of hub.store.all("SELECT id FROM neighbor WHERE id>'' ORDER BY id LIMIT 1000")) {
    const link = hub.peer?.links.get(id);
    peers[id] = { online: Boolean(link), since: link?.info.since ?? c.startedAt };
  }
  const restarts24h = (c.restarts ?? []).filter(t => t <= now && now - t <= DAY_MS).length;
  const mem = process.memoryUsage(), mb = 2 ** 20;
  const realNow = hub.clock?.realNow?.() ?? now;
  const simulated = Boolean(hub.clock?.offset);
  const loop = (() => {
    const ld = hub.live.loopDelay;
    const lagP99Ms = ld ? ld.lagP99Ms() : c.loop.lagP99Ms;
    let slowSteps = c.loop.slowSteps;
    if (hub.timings?.size) {
      let total = 0;
      for (const entry of hub.timings.values()) total += entry.slow ?? 0;
      slowSteps = Math.max(slowSteps, total);
    }
    const slowdownMs = c.loop.slowdownSince != null ? Math.max(0, now - c.loop.slowdownSince) : (c.loop.slowdownMs ?? 0);
    return { lagP99Ms, slowSteps, ...(slowdownMs > 0 && { slowdownMs }) };
  })();
  const out = {
    name: machineName(hub), version: pkg.version, mode: hub.mode ?? (hub.rest ? "rest" : "normal"),
    ...copyStatus(hub.live.copied),
    ...operationStatus(hub),
    up: Math.max(0, Math.floor((realNow - (c.startedRealAt ?? c.startedAt)) / 1000)),
    ...(simulated && { simulatedNow: now }),
    life: hub.tables.board.first("WHERE life>0 ORDER BY life DESC")?.life ?? 1,
    memory: { rss: Math.round(mem.rss / mb), heap: Math.round(mem.heapUsed / mb), most: hub.setting("memoryMost"), restarts24h },
    loop, disk: { freeGb, stateGb, full, fullDays },
    database: { mb: dbMb, walMb, checkedAt, check },
    backup: { lastAt, tried, second, encrypted, secondLastAt, secondError, lastSeconds, ageHours: lastAt == null ? null : Number(((now - lastAt) / HOUR_MS).toFixed(1)) },
    public: { at, seenAt, ok, certDays, keyDays },
    housekeeping: { overdue, nextJob: next?.job ?? null, nextAt: next?.next_due ?? null, watches },
    line: { nodes: hub.live.memberLines?.size ?? 0, pages: hub.live.pages?.size ?? 0, peers },
    ...(hub.live.memberClient && { memberLine: hub.live.memberClient.lineStatus() }),
    clock: { ...c.clock }
  };
  out.scaling = evaluateScalingAdvice(out);
  return out;
}

function backups(hub, { limit = 30 } = {}) {
  const options = { limit: Math.max(1, Math.min(200, Number(limit) || 30)) };
  return hub.access ? hub.backups(options) : listBackups(stateDirOf(hub), options);
}

function rest(hub, { on, off }, caller) {
  if (on && off) fail("usage", "pass either --on or --off, not both");
  const file = path.join(stateDirOf(hub), "rest");
  if (on || off) {
    if (on) emit(hub, "hub.rest", { crashes: 0, windowSec: 0, lastStep: null }, {
      level: 3, class: "hub", code: "rest.manual", thing: "hub/" + machineName(hub),
      text: "Server entered rest mode by administrator request."
    });
    if (off) hub.modules.human?.settle?.(hub, "hub/rest", "recovered");
    hub.after(() => {
      if (on) {
        if (!hub.live.reviewHistory) fs.writeFileSync(file, new Date(hub.now()).toISOString() + "\n", { mode: 0o600 });
      } else fs.rmSync(file, { force: true });
      hub.rest = Boolean(on);
      hub.mode = on ? "rest" : "normal";
      if (on && hub.live.memberLines?.size) {
        for (const line of [...hub.live.memberLines.values()]) try { line.close(); } catch {}
      }
      const next = hub.mode, reviewed = off && hub.live.reviewHistory;
      if (reviewed) delete hub.live.reviewHistory;
      if (!process.send) return;
      const restart = () => {
        if (!process.connected) return;
        if (reviewed) hub.beat?.();
        process.send({ again: next });
      };
      // The request signal ends when the response closes, after the verdict has left the hub.
      if (caller?.signal && !caller.signal.aborted) caller.signal.addEventListener("abort", restart, { once: true });
      else restart();
    });
  }
  const active = Boolean(on || !off && (hub.rest || fs.existsSync(file)));
  const say = on ? "Server switched to rest mode." : off ? "Rest mode cleared; crash counter and skip list reset."
    : active ? "Server is in rest mode." : "Server is running normally.";
  return { ok: true, rest: active, say, next: active ? "swarm server rest --off" : "swarm server show" };
}

export const watch = {
  name: "watch", skill: "swarm-trouble", needs: ["guard", "zone", "machine", "trouble", "peer", "context", "task", "message", "member", "human"], sql,
  tables: {
    drill_schedule: { local: true, json: ["report"], sees: "0" },
    board: { key: "life", writer: "group" }, housekeeping: { key: "job" },
    server_move: { json: ["transferred_zones", "offline_devices"] }, zone_fence: { key: "zone" },
    server_key_state: { json: ["current_json", "next_json", "pins_json"] }, key_ack: { key: "device" }
  },
  health, operationStatus, backups, generation, advanceGeneration, fetchItem, importItem,
  propagateErasure, recordWipe, moveServer, getMoveState, assertNotFenced, rotateServerKey,
  getKeyRotationState, acknowledgeKeyPin, exportBoard, decommission,
  events: {
    "hub.stopped": { keep: "year" },
    "hub.rest": { keep: "year" },
    "hub.corrupt": { keep: "year" },
    "hub.wal": { keep: "year" },
    "hub.backup": { keep: "year" },
    "hub.front": { keep: "year" },
    "hub.overdue": { keep: "year" },
    "hub.key": { keep: "ever" },
    "drill.made": { keep: "year" },
    "hub.custody": { keep: "ever" },
    "hub.exported": { keep: "ever" },
    "backup.made": { keep: "year" },
    "data.missing": { keep: "year" },
    "data.writer": { keep: "ever" },
    "network.broken": { keep: "year" },
    "network.unsteady": { keep: "year" },
    "network.away": { keep: "year" },
    "network.cert": { keep: "year" },
    "network.version": { keep: "year" },
    "store.checked": { keep: "year" }, "audit.made": { keep: "year" }, "audit.repeated": { keep: "year" }
  },

  counters: [
    "backup.done",
    "backup.failed",
    "backup.restored",
    "backup.verified"
  ],

  settings: {
    diskMarks: { value: DEFAULT_DISK_MARKS, say: "free GiB thresholds: warn, stop uploads/runs, block member writes" },
    walMarks: { value: DEFAULT_WAL_MARKS, say: "WAL MiB thresholds: passive checkpoint + pinned readers, idle recycle + truncate" },
    memoryMost: { value: 1024, say: "hub RSS MiB ceiling triggering quiet restart" },
    backupAt: { value: 4, say: "local hour (0-23) for nightly clean, GC, backup and trial" },
    backupKeep: { value: [7, 4], say: "count of daily and Sunday weekly verified backups kept" },
    backupMaxAge: { value: 26, say: "hours without verified backup before hub.overdue warning" },
    backupTo: { value: "", say: "second backup destination path (requires backupEncrypt=true)" },
    backupEncrypt: { value: true, say: "require AES-256-GCM encryption for backupTo second copies" },
    keepRuns: { value: 90, say: "default days to keep check/run output objects" },
    keepCrash: { value: 90, say: "days to keep scrubbed crash reports in state/crash" },
    probeEvery: { value: 10, say: "minutes between external public-address self-probes" },
    certWarnDays: { value: 14, say: "days before outer TLS certificate expiry to warn" },
    keyWarnDays: { value: 90, say: "days before inner server certificate expiry to warn" },
    deadManUrl: { value: "", say: "optional zero-content dead-man ping URL (local owner only)" }
  },

  check(hub, verb, args, caller) {
    const name = typeof verb === "string" ? verb : verb.name;
    if (name === "set" && args.name === "deadManUrl") {
      validateDeadManUrl(args.value ?? "", caller);
    }
    if ((name === "demo.clock" || (name === "set" && args.name === "diskMarks")) && atTerminal(caller)) return;
    if (name.startsWith("server.") && name !== "server.backup") return;
    const disk = name === "server.backup" ? liveDisk(hub) : cacheOf(hub).disk;
    const bulk = ["run", "write", "vault.import"].includes(name);
    if (bulk && hub.ledger?.pinnedBytes?.()) {
      fail("full", caller?.lang === "zh" ? "服务器正在保留尚未同步的记录，请等副本追上后重试。" :
        "The server is retaining unsynced history. Retry when the copy catches up.");
    }
    if (disk.blockWrites || diskPausedByReserve(hub) || (disk.uploadsPaused && bulk)) {
      fail("full", diskAdvice(caller?.lang), { next: "swarm server show" });
    }
    assertNotFenced(hub, args.zone);
  },
  on: {
    "hub.clock"(hub, { data }) { cacheOf(hub).clock.jumpMs = data.by ?? data.jumpMs; },
    "backup.made"(hub, { at, data }) { Object.assign(cacheOf(hub).backup, { lastAt: at, tried: true, ...(data?.seconds != null && { lastSeconds: data.seconds }) }); },
    "store.checked"(hub, { at, data }) {
      Object.assign(cacheOf(hub).database, { checkedAt: at, check: data.ok ? "ok" : data.check });
    }
  },
  due: {
    "watch.drill": { table: "drill_schedule", at: "due", open: "due IS NOT NULL", run: scheduleDrill },
    "watch.housekeeping": { table: "housekeeping", at: "check_at", open: "check_at IS NOT NULL", run: due }
  },
  jobs: {
    "watch.drill": drillJob,
    "watch.backup": {
      died: "repeat", tries: [1], limit: 300000, most: 1,
      run(hub, { key, data }, signal) { return makeBackup(hub, data?.why ?? "night", { key, signal }); }
    },
    "watch.check": { died: "repeat", run: hub => checkDatabase(hub, true, { nightly: true }) },
    "watch.probe": { died: "repeat", limit: 25000, run: hub => runProbe(hub) },
    "watch.upkeep": { died: "repeat", limit: 20000, run: (hub, job, signal) => runUpkeep(hub, job.data.name, { signal }) }
  },
  join: serveMove,
  stop(hub) {
    hub.at("watch peer-deadman");
    hub.live.loopDelay?.stop();
    delete hub.live.loopDelay;
  },
  start(hub) {
    if (!hub.live.loopDelay) {
      const WINDOW_MS = 60_000;
      const hist = monitorEventLoopDelay({ resolution: 20 });
      hist.enable();
      let windowStart = hub.clock.steady();
      let prevP99 = 0, prevAt = 0;
      const roll = (force = false) => {
        const steady = hub.clock.steady();
        const elapsed = steady - windowStart;
        if (!force && elapsed < WINDOW_MS) return;
        if (!force && elapsed >= 2 * WINDOW_MS) {
          prevP99 = 0;
          prevAt = 0;
        } else {
          prevP99 = hist.count > 0 ? Number((hist.percentile(99) / 1e6).toFixed(1)) : 0;
          prevAt = steady;
        }
        hist.reset();
        windowStart = steady;
      };
      const timer = setInterval(() => roll(), WINDOW_MS);
      timer.unref?.();
      const lagP99Ms = () => {
        roll();
        const curr = hist.count > 0 ? Number((hist.percentile(99) / 1e6).toFixed(1)) : 0;
        if (hist.count >= 5) return curr;
        const steady = hub.clock.steady();
        return prevP99 > 0 && steady - prevAt < WINDOW_MS ? Math.max(curr, prevP99) : curr;
      };
      hub.live.loopDelay = {
        hist, roll, lagP99Ms,
        touch() {},
        stop() { clearInterval(timer); hist.disable(); }
      };
    }
    if (hub.store.readOnly || hub.rest) return;
    hub.answer("bye", async function* ({ why }, from) {
      if (why !== "retired") fail("usage", "Expected a retirement notice.");
      hub.log("The server at " + from.end + " has retired.");
      yield { ok: true };
    });
    const latestMove = getMoveState(hub);
    if (latestMove && !["init", "check"].includes(latestMove.step)) advertiseMove(hub, latestMove);
    const c = cacheOf(hub);
    hub.store.exec(`CREATE INDEX IF NOT EXISTS backup_report ON event(json_extract(data,'$.report'))
      WHERE kind='hub.started'`);
    hub.store.exec("CREATE INDEX IF NOT EXISTS backup_crash_pin ON trouble(report) WHERE solved IS NULL");
    hub.store.exec("CREATE INDEX IF NOT EXISTS backup_begun ON answer(body) WHERE state='begun'");
    hub.store.exec("CREATE INDEX IF NOT EXISTS backup_pending ON job(ref) WHERE ref IS NOT NULL");
    hub.store.exec("CREATE INDEX IF NOT EXISTS active_nodes ON device(id) WHERE kind='node' AND state='open'");
    cleanupBackupStaging(path.join(stateDirOf(hub), "backups"));
    hub.objects?.reclaimCopyPins?.();
    seedHousekeeping(hub);
    hub.modules.trouble?.audit(hub);
    const [latest] = backups(hub, { limit: 1 });
    const remote = readRemoteBackup(stateDirOf(hub));
    if (latest || remote) c.backup = {
      lastAt: latest?.at ?? null, tried: latest?.tried ?? false,
      second: latest ? latest.second : (remote ? Boolean(remote.ok) : null),
      encrypted: latest ? latest.encrypted : Boolean(remote?.encrypted),
      secondLastAt: remote?.lastOkAt ?? null,
      secondError: remote?.ok === false ? (remote.error ?? null) : null
    };
    c.offSetting?.();
    c.offSetting = hub.listen(({ events }) => {
      if (!hub.closing && events.some(e => e.kind === "setting.changed" && e.data?.name === "diskMarks")) {
        hub.after(() => checkDisk(hub));
      }
    });
    hub.after(() => checkDisk(hub));
    hub.after(() => checkWal(hub));
    const scheduleDeadman = () => {
      if (hub.closing || hub.store.readOnly) return;
      hub.at("watch peer-deadman", hub.now() + MINUTE_MS, () => {
        checkPeerDeadman(hub);
        scheduleDeadman();
      });
    };
    scheduleDeadman();
  },
  stop(hub) {
    const c = hub.live.watch;
    if (c?.offSetting) { c.offSetting(); delete c.offSetting; }
  },
  reads: {
    health: {
      command: "server.show", right: "admin", place: "*", args: "",
      say: "shows cached server health, memory, disk, WAL, backups and probes", eg: ["swarm server show"],
      words(h, lang) {
        const zh = lang === "zh";
        const sim = h.simulatedNow != null
          ? (zh ? ` · 演示时钟 ${clock(h.simulatedNow)}` : ` · demo clock ${clock(h.simulatedNow)}`)
          : "";
        const lines = [
          zh
            ? `${h.name} v${h.version}（${h.mode}，已运行 ${span((h.up ?? 0) * 1000)}）${sim}`
            : `${h.name} v${h.version} (${h.mode}, up ${span((h.up ?? 0) * 1000)})${sim}`,
          zh
            ? `内存：RSS ${h.memory?.rss ?? 0} MiB / 上限 ${h.memory?.most ?? 0} MiB · 数据库：${h.database?.mb ?? 0} MiB（WAL ${h.database?.walMb ?? 0} MiB）`
            : `Memory: ${h.memory?.rss ?? 0} MiB RSS (limit ${h.memory?.most ?? 0} MiB) · DB: ${h.database?.mb ?? 0} MiB (WAL ${h.database?.walMb ?? 0} MiB)`,
          zh
            ? `磁盘：剩余 ${h.disk?.freeGb ?? "?"} GiB（状态目录 ${h.disk?.stateGb ?? "?"} GiB）`
            : `Disk: ${h.disk?.freeGb ?? "?"} GiB free (state ${h.disk?.stateGb ?? "?"} GiB)`,
          h.backup?.lastAt != null
            ? (zh ? `备份：最近一次 ${clock(h.backup.lastAt)}（${h.backup.tried ? "已校验" : "未校验"}）`
              : `Backup: last at ${clock(h.backup.lastAt)} (${h.backup.tried ? "verified" : "unverified"})`)
            : (zh ? "备份：尚无记录" : "Backup: none yet"),
          h.public?.at
            ? (zh ? `公网入口：${h.public.at}` : `Public entrance: ${h.public.at}`)
            : (zh ? "公网入口：未开启" : "Public entrance: closed")
        ];
        if (h.copied) lines.push(zh ? h.copyAdviceZh : h.copyAdvice);
        if (h.blockedBy) lines.push(blockedAdvice(h.blockedBy, lang));
        if (h.accessReviewPending) lines.push(accessReviewAdvice(lang));
        if (h.memberLine) {
          const ml = h.memberLine;
          const st = zh
            ? (ml.state === "open" ? "已连接" : ml.state === "waits" ? "等待确认" : ml.state === "cut" ? "已断开" : "离线")
            : (ml.state === "open" ? "connected" : ml.state === "waits" ? "waiting for confirmation" : ml.state === "cut" ? "cut off" : "offline");
          const who = [ml.device, ml.board && (zh ? `看板 ${ml.board}` : `board ${ml.board}`)].filter(Boolean).join(zh ? "，" : " on ");
          const since = ml.since ? (zh ? `，自 ${clock(ml.since)} 起` : `, since ${clock(ml.since)}`) : "";
          const why = ml.why ? (zh ? `（${ml.why}）` : ` (${ml.why})`) : "";
          lines.push((zh ? "成员连接：" : "Member line: ") + st + (who ? " · " + who : "") + since + why);
        }
        if (h.housekeeping?.overdue?.length) {
          lines.push((zh ? "逾期维护任务：" : "Overdue housekeeping: ") + h.housekeeping.overdue.join(", "));
        }
        if (h.scaling?.needed) {
          lines.push((zh ? "扩容信号：" : "Scaling signals: ") + h.scaling.signals.map(s => zh ? s.zh : s.en).join(" "));
          lines.push((zh ? "建议顺序：" : "Recommended order: ") + h.scaling.advice.map(a => `${a.step}. ${zh ? a.zh : a.en}`).join(" "));
        }
        for (const w of h.housekeeping?.watches ?? []) {
          const stateText = w.paused ? (zh ? "已暂停" : "paused")
            : w.ok === true ? (zh ? "正常" : "ok")
            : w.ok === false ? (zh ? `失败（${w.fails}/${w.patience}）` : `failed (${w.fails}/${w.patience})`)
            : (zh ? "待运行" : "pending");
          lines.push(`${zh ? "维护" : "Watch"} ${w.name}: ${stateText}${w.what ? " — " + w.what : ""}`);
        }
        return lines.join("\n");
      },
      run: health
    },
    backups: {
      command: "server.backups", right: "admin", place: "*", args: "",
      say: "lists verified local backups with sizes, dates and sync status", eg: ["swarm server backups"],
      row: r => [r.id, r.bytes + " bytes", r.tried ? "verified" : "not verified", r.encrypted ? "encrypted copy" : ""],
      run: backups
    }
  },
  verbs: {
    ...custody,
    "server.drill": drillCommand,
    "demo.clock": { at: "here",
      right: "own", waits: true, args: "<by> --jump:flag", eg: ["swarm demo clock +26h", "swarm demo clock +7d --jump"],
      say: "advance or rewind a demo board's clock without tripping live idle alarms (SWARM_DEMO=1)",
      about: {
        by: "Span to advance or rewind, such as +26h, +7d, or -1h (up to 1 year)",
        jump: "Move only wall time without advancing elapsed timers and record a clock jump"
      },
      async run(hub, { by, jump }, caller) {
        const zh = caller.lang === "zh";
        if (process.env.SWARM_DEMO !== "1" && !hub.live.play) {
          fail("state", zh ? "演示时钟仅可在演示看板（SWARM_DEMO=1）中使用。" : "The demo clock is only available on a demo board (SWARM_DEMO=1).");
        }
        if (!atTerminal(caller)) fail("right", zh ? "请在本机演示终端里操作。" : "Use the local demo terminal.");
        const neg = by.startsWith("-");
        const ms = duration(by.replace(/^[+-]/, ""));
        if (!(ms > 0 && ms <= 365 * 86400000)) fail("usage", zh ? "请用 swarm demo clock +26h 指定不超过一年的时长。" :
          "Use swarm demo clock +26h with a span of up to one year.");
        const delta = neg ? -ms : ms;
        if (delta > 0 && hub.tables.housekeeping && hub.store.value("SELECT 1 FROM sqlite_schema WHERE name='expect_deadline'")) {
          const targetWall = hub.now() + delta;
          const row = hub.tables.housekeeping.get("backup");
          if (row && !row.trouble && (row.last_err == null || row.last_err < row.next_due) && row.next_due <= targetWall) {
            hub.store.run(
              "UPDATE expect_deadline SET due = max(due, ?) WHERE id = ? AND enabled = 1 AND trouble IS NULL AND due <= ?",
              targetWall + 60_000, `backup@${machineName(hub)}:nightly-backup`, targetWall
            );
          }
        }
        const time = hub.clock.advance(delta, jump || neg, { quiet: !jump && !neg });
        return caller.json ? time : zh ? "演示时钟现在是 " + clock(time.wall) + "。" : "The demo clock now reads " + clock(time.wall) + ".";
      }
    },
    "server.backup": { at: "here",
      right: "admin", place: "*", waits: true, args: "--why:text=hand", eg: ["swarm server backup"],
      say: "creates and trial-verifies a consistent backup right now",
      run(hub, { why }, caller) {
        if (["night", "update"].includes(why)) fail("usage", "only scheduled or update jobs may set --why night or update");
        if (hub.rest) fail("state", "a backup needs the running hub", { next: "swarm server rest --off" });
        const key = JSON.stringify([caller.name, caller.end, caller.key ?? randomUUID()]);
        return hub.order("watch.backup", { key, by: caller.name, data: { why } });
      }
    },
    "server.check": { at: "here",
      right: "admin", place: "*", waits: true, about: { full: "Run full SQLite integrity check instead of quick check" }, args: "--full?", eg: ["swarm server check --full"],
      say: "checks database integrity in a child process",
      async run(hub, { full }, caller) { return checkDatabase(hub, full, { caller }); }
    },
    "server.rest": { at: "here",
      right: "admin", place: "*", about: { on: "Put the server into read-only rest mode" }, args: "--on? --off?", eg: ["swarm server rest --off"],
      say: "switches rest mode on or off and resets crashes on --off", run: rest
    },
    "server.retire": { at: "here",
      right: "own", place: "*", final: true, waits: true, args: "--yes?", eg: ["swarm server retire --yes"],
      say: "notify connected machines and permanently retire this server after export",
      async run(hub, { yes }, caller) {
        if (!yes) fail("usage", "Verify the export first, then run swarm server retire --yes.");
        return decommission(hub, { confirm: true }, caller);
      }
    },
    "server.fetch": { at: "here",
      right: "own", final: true, waits: true, args: "<backup:local> <ref>",
      say: "imports one item from a verified backup as a new entry", eg: ["swarm server fetch state/backups/2026-12-31 T14"],
      async run(hub, { backup, ref }, caller) {
        if (!atTerminal(caller) || backup.text !== caller.key) fail("right", "use the local archive command");
        const folder = exchange(stateDirOf(hub), caller.key);
        return fetchItem(hub, fs.readFileSync(path.join(folder, "source"), "utf8"), ref, { caller });
      }
    },
    "server.key": { at: "here",
      right: "own", final: true, waits: true,
      about: { "next": "Stage the next TLS key before cutover", disconnect: "Cut unacknowledged devices and require re-invite during cutover" },
      args: "--next? --cutover? --now? --disconnect?",
      say: "rotates server TLS identity with confirmed dual-pin overlap",
      eg: ["swarm server key --next", "swarm server key --cutover", "swarm server key --cutover --disconnect"], run: rotateServerKey
    },
    "server.move": { at: "here",
      right: "admin", place: "*", final: true, waits: true, args: "<hub:end>",
      filterHandle(_window, name, id) { if (name === "hub") return { id, place: "*", row: { id } }; },
      say: "migrates zones and leadership step-by-step to a paired peer hub", eg: ["swarm server move peer-b"],
      async run(hub, { hub: target }, caller) { return moveServer(hub, target, caller, caller?.key ? { moveId: caller.key } : {}); }
    },
    "server.export": { at: "here",
      right: "own", final: true, waits: true, args: "<directory:local> --yes?",
      say: "exports an open-format archive to a fresh local directory", eg: ["swarm server export /path/to/archive --yes"],
      async run(hub, { yes }, caller) {
        if (!atTerminal(caller)) fail("right", "Use the local archive command.");
        if (!yes) fail("usage", "Future erasures cannot reach this archive. Confirm export with --yes.");
        const dir = path.join(exchange(stateDirOf(hub), caller.key), "archive");
        return exportBoard(hub, dir, caller);
      }
    }
  }
};
