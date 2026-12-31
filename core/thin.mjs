import { scheduler } from "node:timers/promises";

const DAY = 86400000;
const retention = {
  "hub.started": "year", "hub.fault": "year", "hub.disk": "year", "hub.clock": "month",
  "hub.away": "month", "hub.heavy": "month", "hub.loop": "year", "extension.rests": "year",
  "extension.back": "year", "log.short": "year", "content.missing": "year",
};

export const limits = {
  keepEvents: { value: 400, say: "days to keep annual events" },
  keepDetails: { value: 30, say: "days to keep diagnostics and monthly events" },
  keepProgramEvents: { value: 7, say: "extra days to keep events for lagging external programs" },
  logMost: { value: 8, say: "gigabytes for the event log" },
};

export function upgraded(hub, event) {
  const alias = hub.aliases?.get(event.kind);
  return alias ? { ...event, kind: alias.kind, data: alias.data(event.data) } : event;
}

export function eventScope(chapter) {
  const line = "CASE WHEN event.origin IS NULL THEN event.seq ELSE event.ledgerSeq END";
  return {
    where: [`${chapter == null ? "NOT " : ""}EXISTS (SELECT 1 FROM span s
      WHERE ${chapter == null ? "" : "s.chapter=? AND "}s.zone IN (coalesce(event.zone,''),event.ref)
      AND s.origin=coalesce(event.origin,'') AND s.after<${line} AND s.last>=${line})`],
    values: chapter == null ? [] : [chapter]
  };
}

export function history(hub, { after, before, refs, zone, kinds, by, level, trace, chapter, limit = 1000 }) {
  if (kinds && hub.aliases?.size) {
    const names = new Set(kinds);
    for (const [old, alias] of hub.aliases) if (names.has(alias.kind)) names.add(old);
    kinds = [...names];
  }
  const { where, values } = eventScope(chapter);
  function add(clause, value) {
    if (value == null) return;
    where.push(clause);
    values.push(value);
  }
  add("seq>?", after);
  add("seq<?", before);
  add("ref IN (SELECT value FROM json_each(?))", refs && JSON.stringify(refs));
  add("kind IN (SELECT value FROM json_each(?))", kinds && JSON.stringify(kinds));
  add("zone=?", zone);
  add("by=?", by);
  add("level>=?", level);
  add("trace=?", trace);
  const sql = "WHERE " + where.join(" AND ") + " ORDER BY seq LIMIT ?";
  const events = hub.history(sql, ...values, Math.max(0, Math.min(1000, Math.trunc(limit))));
  return { events, complete: hub.complete };
}

export function cut(hub, chapter, zones, numbers) {
  const db = hub.store;
  hub.commit(() => {
    if (zones == null) return db.run("DELETE FROM span WHERE chapter=?", chapter);
    for (const zone of zones) for (const [origin, last] of Object.entries(numbers)) {
      if (!Number.isSafeInteger(last) || last < 0) throw Error("a cut needs ledger positions");
      const key = [chapter, zone ?? "", origin];
      const known = db.value("SELECT last FROM span WHERE chapter=? AND zone=? AND origin=?", ...key);
      if (known === last) continue;
      if (known != null) throw Error("a chapter already has a different cut");
      const after = db.value("SELECT max(last) FROM span WHERE zone=? AND origin=?", zone ?? "", origin) ?? 0;
      if (last < after) throw Error("a chapter cannot move a ledger backwards");
      db.run("INSERT INTO span(chapter,zone,origin,after,last) VALUES (?,?,?,?,?)", ...key, after, last);
    }
  });
}

function activeProgramReader(h, id, now) {
  const hasDevice = Boolean(h.tables?.device), hasProgram = Boolean(h.tables?.program);
  if (!hasDevice && !hasProgram) return true;
  if (hasDevice) {
    const dev = h.tables.device.get(id);
    if (dev) return dev.kind === "program" && dev.state === "open" && dev.cut == null && (dev.until == null || dev.until > now);
  }
  if (hasProgram) {
    const prog = h.tables.program.get(id);
    if (prog) return prog.dropped == null && (prog.until == null || prog.until > now);
  }
  return false;
}

function programSafeSeq(h, now, { ignorePrograms = false } = {}) {
  if (ignorePrograms) return null;
  const graceDays = h.settings?.has("keepProgramEvents") ? h.setting("keepProgramEvents") : limits.keepProgramEvents.value;
  if (!(graceDays > 0)) return null;
  const graceMs = graceDays * DAY;
  let min = null;
  for (const row of h.store.all("SELECT name, seq, at FROM reader WHERE name GLOB 'program *'")) {
    const id = row.name.slice("program ".length);
    if (!activeProgramReader(h, id, now)) continue;
    if (now - row.at > graceMs) continue;
    if (min == null || row.seq < min) min = row.seq;
  }
  return min;
}

// Each boundary comes from a consumer, never the head allocator or the thinning cursor.
function safeThrough(h, now = h.now(), options = {}) {
  const db = h.store;
  const positions = db.value("SELECT min(seq) FROM reader WHERE name='on' OR name GLOB 'follow *' OR name GLOB 'replay *'");
  const stuck = db.value("SELECT min(CAST(what AS INTEGER))-1 FROM stuck WHERE step LIKE '% on %'");
  const rest = db.value("SELECT min(since)-1 FROM rest");
  const programs = programSafeSeq(h, now, options);
  return Math.min(...[h.seq, positions, stuck, rest, programs].filter(n => n != null));
}

const permanent = /^(access|member|grant|vote|decision)\.|\.(decided|erased)$/;
const evidence = new Set(["guard.held", "guard.set", "guard.recalled", "hub.key", "hub.corrupt", "hub.rest",
  "task.settled", "task.done", "notice.settled", "policy.changed", "board.restored"]);

const isOpenTrouble = row => Boolean(row && row.solved == null && row.state !== "solved" && row.state !== "left");

function pinned(h, row, flags) {
  if (row.held || row.kind === "notice.settled") return true;
  const { trouble } = h.tables;
  if (trouble && flags.hasOpenTrouble) {
    const open = flags.troubleOpen;
    if (row.trouble != null && isOpenTrouble(trouble.get(row.trouble))) return true;
    if (flags.hasLog) {
      const seq = h.ledger && flags.hasHub ? (row.sourceSeq ?? row.seq) : row.seq;
      const hubFilter = h.ledger && flags.hasHub ? "hub=? AND " : "";
      const hubArgs = h.ledger && flags.hasHub ? [row.origin ?? h.ledger.id] : [];
      const logMatch = flags.hasOpened ? "(log=? OR opened=?)" : "log=?";
      const logArgs = flags.hasOpened ? [seq, seq] : [seq];
      if (trouble.first(`WHERE ${open} AND ${hubFilter}${logMatch}`, ...hubArgs, ...logArgs)) return true;
    }
  }
  if (!row.ref || !h.modules.watch) return false;
  if (flags.hasBegunJob && h.store.value(`SELECT 1 FROM job j JOIN answer a ON a.body=CAST(j.id AS TEXT)
    WHERE j.ref=? AND a.state='begun' LIMIT 1`, row.ref)) return true;
  if (!trouble || !flags.hasOpenTrouble) return false;
  const open = flags.troubleOpen;
  if (flags.hasThing && trouble.first(`WHERE ${open} AND thing=?`, row.ref)) return true;
  const [type, id] = row.ref.split("/");
  return (type === "task" || type === "session") && (type === "task" ? flags.hasTask : flags.hasSession) && trouble.first(`WHERE ${open} AND ${type}=?`, id);
}

// One ordered packet covers all four horizons. A permanent row may still shed unpinned diagnostics.
function packet(h, now, end, days, options = {}) {
  const db = h.store, zones = new Map(), drop = [], clear = [];
  const pos = db.value("SELECT seq FROM reader WHERE name='thin events'") ?? 0;
  const safe = Math.min(end, safeThrough(h, now, options));
  if (pos >= safe) return false;
  const { trouble } = h.tables;
  const cols = trouble ? new Set(trouble.columns) : null;
  const troubleOpen = cols?.has("state") ? "solved IS NULL AND (state IS NULL OR state NOT IN ('solved','left'))" : "solved IS NULL";
  const flags = {
    troubleOpen,
    hasOpenTrouble: Boolean(trouble && db.value(`SELECT 1 FROM ${trouble.source} WHERE ${troubleOpen} LIMIT 1`)),
    hasLog: Boolean(cols?.has("log")),
    hasHub: Boolean(cols?.has("hub")),
    hasOpened: Boolean(cols?.has("opened")),
    hasThing: Boolean(cols?.has("thing")),
    hasTask: Boolean(cols?.has("task")),
    hasSession: Boolean(cols?.has("session")),
    hasBegunJob: Boolean(h.modules.watch && db.value("SELECT 1 FROM answer WHERE state='begun' LIMIT 1")),
  };
  const PACKET_LIMIT = 500;
  const rows = db.each(`SELECT seq,at,kind,zone,ref,held,trouble,origin,sourceSeq,detail IS NOT NULL AS evidence FROM event
    WHERE seq>? AND seq<=? ORDER BY seq LIMIT ${PACKET_LIMIT}`, pos, safe);
  let seq = pos, seen = 0;
  for (const e of rows) {
    seq = e.seq;
    seen++;
    if (e.at >= now - DAY) continue;
    const kind = h.aliases.get(e.kind)?.kind ?? e.kind;
    const keep = h.kinds.get(kind)?.keep ?? retention[kind];
    if (!zones.has(e.zone)) {
      const defaults = { events: days.year, details: days.month };
      const rule = e.zone && h.modules.zone ? h.modules.zone.retentionOf(h, e.zone, defaults) : defaults;
      const duration = rule.events ?? Infinity;
      zones.set(e.zone, {
        year: duration, month: rule.events === null ? Infinity : Math.min(days.month, duration),
        day: rule.events === null ? Infinity : Math.min(2, duration),
        detail: rule.details ?? Infinity
      });
    }
    const span = zones.get(e.zone);
    const expired = Object.hasOwn(span, keep) && e.at < now - span[keep] * DAY &&
      !permanent.test(kind) && !evidence.has(kind);
    if (!expired && !(e.evidence && e.at < now - span.detail * DAY)) continue;
    if (pinned(h, e, flags)) continue;
    (expired ? drop : clear).push(seq);
    if (drop.length + clear.length === 200) break;
  }
  const done = seq >= safe || seen < PACKET_LIMIT && drop.length + clear.length < 200;
  h.commit(() => {
    if (clear.length) db.run("UPDATE event SET detail=NULL WHERE seq IN (SELECT value FROM json_each(?))", JSON.stringify(clear));
    if (drop.length) {
      db.run("DELETE FROM event WHERE seq IN (SELECT value FROM json_each(?))", JSON.stringify(drop));
      db.run(`INSERT INTO reader(name,seq,at) VALUES('gap',?,?)
        ON CONFLICT(name) DO UPDATE SET seq=max(seq,excluded.seq),at=excluded.at`, drop.at(-1), now);
    }
    db.run("INSERT OR REPLACE INTO reader(name,seq,at) VALUES ('thin events',?,?)", done ? 0 : seq, now);
  });
  return !done;
}

export async function thin(h) {
  const db = h.store, now = h.now(), end = h.seq;
  for (const row of db.all("SELECT name FROM reader WHERE name GLOB 'program *'")) {
    if (!activeProgramReader(h, row.name.slice("program ".length), now)) db.run("DELETE FROM reader WHERE name=?", row.name);
  }
  const month = h.setting("keepDetails"), configured = h.setting("keepEvents");
  const year = Math.min(configured, db.value("SELECT made FROM reader WHERE name='thin budget'") ?? configured);
  while (!h.closing && !h.rest && packet(h, now, end, { month, year })) await scheduler.yield();
  if (h.closing || h.rest) return;
  for (const [sql, older] of [
    [`DELETE FROM answer WHERE (device,caller,key) IN (SELECT device,caller,key FROM answer
      WHERE state IN ('done','failed','issued','returned') AND at<? LIMIT 200)`, now - 7 * DAY],
    ["DELETE FROM job WHERE id IN (SELECT id FROM job WHERE state='failed' AND began<? LIMIT 200)", now - 30 * DAY],
  ]) {
    while (db.run(sql, older).changes === 200) {
      await scheduler.yield();
      if (h.closing || h.rest) return;
    }
  }
  const budget = h.setting("logMost") * 1024 ** 3;
  if ((db.value("PRAGMA page_count") - db.value("PRAGMA freelist_count")) * db.value("PRAGMA page_size") <= budget) return;
  const measureBytes = async () => {
    let total = 0, pos = 0;
    while (pos < end && total <= budget) {
      const part = db.get(`SELECT max(seq) AS last,sum(32 + octet_length(kind) + coalesce(octet_length(text),0)
        + coalesce(octet_length(data),0) + coalesce(octet_length(detail),0)) AS bytes
        FROM (SELECT seq,kind,text,data,detail FROM event WHERE seq>? AND seq<=? ORDER BY seq LIMIT 3000)`, pos, end);
      if (!part.last) break;
      total += part.bytes;
      pos = part.last;
      await scheduler.yield();
      if (h.closing || h.rest) return null;
    }
    return total;
  };
  let bytes = await measureBytes();
  if (bytes == null || bytes <= budget) return;
  const pinnedByProgram = programSafeSeq(h, now) != null && programSafeSeq(h, now) < safeThrough(h, now, { ignorePrograms: true });
  if (pinnedByProgram) {
    while (!h.closing && !h.rest && packet(h, now, end, { month, year }, { ignorePrograms: true })) await scheduler.yield();
    if (h.closing || h.rest) return;
    bytes = await measureBytes();
    if (bytes == null || bytes <= budget) return;
  }
  const days = Math.max(90, Math.floor(year * .9));
  if (days >= year) return h.emit("hub.disk", { level: 2, data: { bytes, budget } });
  h.commit(() => {
    db.run("INSERT OR REPLACE INTO reader(name,seq,made,at) VALUES ('thin budget',0,?,?)", days, now);
    h.emit("log.short", { level: 1, data: { n: days, days } });
  });
}
