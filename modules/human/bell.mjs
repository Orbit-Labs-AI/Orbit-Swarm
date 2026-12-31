import { publicKey } from "./calls.mjs";
import { local } from "../../core/rights.mjs";
import { isPerson } from "./point.mjs";
import { localHubId } from "./standing.mjs";
import { fail } from "./types.mjs";
import { effectiveUrgent, isDueSoonAuto } from "./notice.mjs";
import { canPersonAct } from "./who.mjs";

const MINUTE = 60_000, HOUR = 3_600_000, WEEK = 7 * 86_400_000;
const urgentReasons = new Set(["corrupt","access","budget-3x","rest","due-1h"]);

export const BELL_SQL = `
CREATE TABLE IF NOT EXISTS bell (
  person TEXT NOT NULL, end TEXT NOT NULL, hub TEXT NOT NULL DEFAULT 'here',
  calls TEXT NOT NULL DEFAULT 'all', words INTEGER NOT NULL DEFAULT 1,
  push TEXT, habits TEXT, digested TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (person, end)
);
CREATE TABLE IF NOT EXISTS bell_state (
  person TEXT PRIMARY KEY,
  last_look INTEGER,
  last_call INTEGER,
  ordinary_since_look INTEGER NOT NULL DEFAULT 0,
  lead_urgent_muted_until INTEGER,
  page_active_at INTEGER,
  dead_notice_sent TEXT, wake INTEGER,
  away_from INTEGER
);
CREATE TABLE IF NOT EXISTS bell_log (
  call_id TEXT PRIMARY KEY,
  person TEXT NOT NULL,
  local_day TEXT NOT NULL,
  urgent INTEGER NOT NULL DEFAULT 0,
  notice_ids TEXT NOT NULL,
  at INTEGER NOT NULL,
  acked INTEGER,
  alarm_sent INTEGER,
  escalated INTEGER, wake INTEGER
);
CREATE INDEX IF NOT EXISTS bell_unseen ON bell_log(person) WHERE acked IS NULL;
CREATE TABLE IF NOT EXISTS bell_urgent(person TEXT, notice INTEGER, rev INTEGER, PRIMARY KEY(person,notice)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS bell_log_day ON bell_log(person, local_day, urgent);
`;

const inZone = (ms, zone) => Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone);
const localDay = (at, zone) => inZone(at, zone).toPlainDate().toString();

function quietRange(value) {
  if (!value || value === "none" || value === "off") return null;
  const pair = Array.isArray(value) ? value : value.split(/\s*(?:-|–|to)\s*/i);
  if (pair.length !== 2 || !pair.every(s => /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(s))) {
    throw fail("usage", 'set quiet hours as "22:30-08:00" or "none"');
  }
  return pair.map(s => s.padStart(5,"0"));
}

function afterQuiet(at, { quiet, timezone }) {
  if (!quiet) return at;
  const [start, end] = quiet;
  const here = inZone(at, timezone);
  const clock = here.toPlainTime().toString({ smallestUnit: "minute" });
  const night = end < start;
  if (night ? clock >= end && clock < start : clock < start || clock >= end) return at;
  const day = night && clock >= start ? here.add({ days: 1 }) : here;
  return day.withPlainTime(end).epochMilliseconds;
}

export function habitsOf(hub, person) {
  const raw = hub.store.value(`SELECT habits FROM bell WHERE person=? AND habits IS NOT NULL ORDER BY at DESC,end LIMIT 1`, person);
  const boardTz = hub.settings?.has("tz") ? hub.setting("tz") : undefined;
  return { after: hub.setting("callAfter"), timezone: boardTz || "UTC", ...hub.setting("habits"), ...JSON.parse(raw ?? "{}") };
}

export function setBell(hub, opts, caller = local) {
  if (!isPerson(caller)) throw fail("person", "only a person can change notification settings");
  const person = caller.person ?? caller.name, end = String(opts.end ?? caller.end ?? localHubId(hub)).trim();
  if (!end) throw fail("usage", "device end is required");
  const old = hub.store.get("SELECT calls,words,push,habits FROM bell WHERE person=? AND end=?", person, end);
  const calls = opts.calls ?? old?.calls ?? "all";
  if (!["all","urgent","none"].includes(calls)) throw fail("usage", "calls must be all, urgent, or none");
  let words = old?.words ?? 1, push = old?.push ?? null;
  if (opts.words != null) {
    if (!["yes","no",true,false,0,1].includes(opts.words)) throw fail("usage", "words must be yes or no");
    words = Number(["yes",true,1].includes(opts.words));
  }
  if (opts.push !== undefined) {
    const sub = opts.push;
    if (sub && (!sub.keys?.p256dh || !sub.keys?.auth || !URL.canParse(sub.endpoint) || new URL(sub.endpoint).protocol !== "https:")) {
      throw fail("usage", "push subscription requires an HTTPS endpoint, keys.p256dh and keys.auth");
    }
    push = sub ? JSON.stringify(sub) : null;
  }
  const patch = {};
  if (opts.quiet !== undefined) patch.quiet = quietRange(opts.quiet);
  if (opts.language !== undefined) {
    if (!["en","zh"].includes(opts.language)) throw fail("usage", "language must be en or zh");
    patch.language = opts.language;
  }
  if (opts.timezone !== undefined) {
    try { inZone(hub.now(), opts.timezone); }
    catch { throw fail("usage", `unknown time zone "${opts.timezone}"`); }
    patch.timezone = opts.timezone;
  }
  if (opts.after !== undefined) {
    if (!Number.isInteger(opts.after) || opts.after < 1) throw fail("usage", "--after must be a positive number of minutes");
    patch.after = opts.after;
  }
  const savedRaw = hub.store.value(`SELECT habits FROM bell WHERE person=? AND habits IS NOT NULL ORDER BY at DESC,end LIMIT 1`, person);
  const habits = Object.keys(patch).length ? JSON.stringify({ ...JSON.parse(savedRaw ?? "{}"), ...patch }) : old?.habits ?? null;
  hub.store.run(`INSERT INTO bell(person,end,hub,calls,words,push,habits,at) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(person,end) DO UPDATE SET calls=excluded.calls,words=excluded.words,
    push=excluded.push,habits=excluded.habits,at=excluded.at`, person, end, localHubId(hub), calls, words, push, habits, hub.now());
  planBell(hub, person);
  return showBell(hub, person, { person });
}

export function showBell(hub, person, view) {
  if (!view.owner && (view.person ?? view.name) !== person) throw fail("right", "you may only read your own notification settings");
  const rows = hub.store.all(`SELECT end,calls,words,push IS NOT NULL AS hasPush,at
    FROM bell WHERE person=? ORDER BY at DESC,end`, person);
  return { person, key: publicKey(hub), end: view.end ?? localHubId(hub), habits: habitsOf(hub, person),
    devices: rows.map(d => ({ ...d, words: Boolean(d.words), hasPush: Boolean(d.hasPush) })) };
}

export function recordPersonLook(hub, person, { at = hub.now(), pageActive = false, returning = true } = {}) {
  const prev = hub.store.get("SELECT last_look, page_active_at, away_from FROM bell_state WHERE person=?", person);
  const digested = hub.store.value(`SELECT digested->>'to' FROM bell WHERE person=? AND digested IS NOT NULL
    ORDER BY digested->>'to' DESC, digested->>'seq' DESC LIMIT 1`, person);
  const digestedTo = digested == null ? 0 : Number(digested);
  const last = Math.max(prev?.last_look ?? 0, prev?.page_active_at ?? 0, digestedTo);
  const activeAway = prev?.away_from != null && digestedTo < prev.away_from + 2 * HOUR ? prev.away_from : null;
  const awayFrom = activeAway ?? (returning && last && at - last >= 2 * HOUR ? last : null);
  hub.store.run(`INSERT INTO bell_state(person,last_look,page_active_at,away_from) VALUES(?,?,?,?)
    ON CONFLICT(person) DO UPDATE SET last_look=max(coalesce(last_look,0),excluded.last_look),ordinary_since_look=0,
      page_active_at=CASE WHEN excluded.page_active_at IS NULL THEN page_active_at
        ELSE max(coalesce(page_active_at,0),excluded.page_active_at) END,
      away_from=excluded.away_from`, person, at, pageActive ? at : null, awayFrom);
  hub.store.run("UPDATE bell_log SET acked=?,wake=NULL WHERE person=? AND acked IS NULL AND at<=?", at, person, at);
  planBell(hub, person);
}

export function markNotUrgent(hub, id, caller) {
  if (!isPerson(caller)) throw fail("person", "only a person can mark a notice not urgent");
  const person = caller.person ?? caller.name, mutedUntil = hub.now() + WEEK;
  hub.store.run(`INSERT INTO bell_state(person,lead_urgent_muted_until) VALUES(?,?)
    ON CONFLICT(person) DO UPDATE SET lead_urgent_muted_until=excluded.lead_urgent_muted_until`, person, mutedUntil);
  if (id != null) hub.tables.notice.set(Number(id), { urgent: null, changed: hub.now() });
  planBell(hub, person);
  return { person, mutedUntil };
}

export function isUrgentNotice(hub, n, person, now = hub.now()) {
  const urgent = effectiveUrgent(n, now);
  if (urgentReasons.has(urgent) || n.body?.irreversible && n.due > now && n.due - now <= 60 * MINUTE) return true;
  return Boolean(urgent && !(hub.tables.bell_state.get(person)?.lead_urgent_muted_until > now));
}

export function eligible(hub, person, now, ids) {
  const filter = ids ? "AND id IN (SELECT value FROM json_each(?))" : "";
  const rows = hub.tables.notice.all(`WHERE state='open' AND queued IS NULL AND era IS NULL
    AND (rest IS NULL OR rest<=?) AND ? IN (SELECT value FROM json_each([to])) ${filter} ORDER BY at,id`,
    now, person, ...ids ? [JSON.stringify(ids)] : []);
  return rows.filter(n => canPersonAct(hub, person, { zone: n.zone, right: n.form === "allow" ? "lead" : "work" }));
}

function blocked(hub, notices) {
  const tasks = new Map(), sessions = new Set(), all = new Set(notices.map(n => "N" + n.id));
  for (const n of notices) {
    for (const { task } of hub.store.each(`SELECT e.task FROM edge e JOIN task t ON t.id=e.task
      WHERE e.needs=? AND e.state='valid' AND t.era IS NULL AND t.state NOT IN ('done','dropped')`, "N" + n.id)) {
      if (tasks.has(task)) continue;
      const unmet = hub.store.all(`SELECT e.needs FROM edge e LEFT JOIN task t ON t.id=e.needs
        WHERE e.task=? AND e.state='valid' AND t.state IS NOT 'done'`, task);
      if (unmet.some(({ needs }) => !all.has(needs) && (!/^N\d+$/.test(needs) ||
        ["below","open","back"].includes(hub.tables.notice.get(Number(needs.slice(1)))?.state)))) continue;
      tasks.set(task, { kind: "task", id: task, weight: 1, since: n.at, noticeId: n.id });
    }
  }
  const units = [...tasks.values()];
  for (const n of notices) {
    if (n.type === "permission") {
      const id = n.data.agent ?? n.source?.slice(8);
      if (!id || sessions.has(id)) continue;
      const s = hub.tables.session.get(id);
      if (!s || s.ended != null || s.state === "closed" || tasks.has(s.task)) continue;
      sessions.add(id);
      units.push({ kind: "session", id, weight: ["coord","lead"].includes(s.role) ? 2 : 1, since: n.at, noticeId: n.id });
    } else if (n.type === "device" || n.type === "plugin") {
      units.push({ kind: n.type, id: "N" + n.id, weight: 1, since: n.at, noticeId: n.id });
    }
  }
  return units;
}

export function hasCallAuthority(hub) {
  return hub.callAuthority !== false && (!hub.ledger || hub.live.helm?.lead() === hub.ledger.name);
}

export function callsTodayCount(hub, person, now = hub.now(), zone = habitsOf(hub, person).timezone) {
  return hub.store.value("SELECT count(*) FROM bell_log WHERE person=? AND local_day=? AND urgent=0", person, localDay(now, zone));
}

export function nextCallFor(hub, person, now = hub.now()) {
  const notices = eligible(hub, person, now), units = blocked(hub, notices);
  const urgent = notices.filter(n => isUrgentNotice(hub, n, person, now) &&
    !hub.store.value("SELECT 1 FROM bell_urgent WHERE person=? AND notice=? AND rev=?", person, n.id, n.rev));
  if (urgent.length) return { callAt: now, urgent: true, notices: urgent, units, capped: false };
  const soon = notices.filter(n => n.due > now + 60 * MINUTE &&
    (isDueSoonAuto(n, n.due - 60 * MINUTE) || n.body?.irreversible) &&
    !hub.store.value("SELECT 1 FROM bell_urgent WHERE person=? AND notice=? AND rev=?", person, n.id, n.rev));
  const soonAt = soon.length ? Math.min(...soon.map(n => n.due - 60 * MINUTE)) : null;
  const plan = { callAt: soonAt, urgent: false, notices, units, capped: false };
  if (!units.length) return plan;
  if (!hasCallAuthority(hub)) return { ...plan, deferred: true, reason: "no-lead-authority" };
  const habits = habitsOf(hub, person), state = hub.tables.bell_state.get(person);
  const m = Math.max(state?.last_look ?? 0, state?.last_call ?? 0);
  let weight = 0, starts = 0, first = now;
  for (const u of units) {
    first = Math.min(first,u.since);
    weight += u.weight;
    starts += u.weight * Math.max(m,u.since);
  }
  const threshold = habits.after * MINUTE * (2 ** (state?.ordinary_since_look ?? 0));
  const tStar = Math.ceil((threshold + starts) / weight);
  const capped = callsTodayCount(hub,person,now,habits.timezone) >= hub.setting("callsMost");
  const at = capped ? inZone(now, habits.timezone).add({ days: 1 }).startOfDay().epochMilliseconds
    : Math.max(tStar, now, first + 2 * MINUTE);
  const ordinaryAt = afterQuiet(at, habits);
  return { ...plan, callAt: soonAt != null ? Math.min(ordinaryAt, soonAt) : ordinaryAt, tStar, weight, blockedMs: weight * now - starts, capped };
}

export function planBell(hub, person) {
  if (!hub.live.bells) return;
  const now = hub.now();
  const { callAt } = nextCallFor(hub, person, now);
  const prev = hub.tables.bell_state.get(person);
  if (callAt == null ? (!prev || prev.wake == null) : (prev?.wake === callAt || (callAt <= now && prev?.wake != null && prev.wake <= now))) return;
  hub.store.run("INSERT INTO bell_state(person,wake) VALUES(?,?) ON CONFLICT(person) DO UPDATE SET wake=excluded.wake", person, callAt);
}

export { localDay };
