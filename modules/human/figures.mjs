import { fail } from "./types.mjs";
import { tell } from "../message.mjs";

const DAY = 86_400_000;
const keys = { type: "type", zone: "coalesce(zone,'swarm')", asker: "[by]", day: "date(at/1000,'unixepoch')" };
const answer = "state='settled' AND how NOT IN ('below','silence','standing')";
const latest = "answers->>'$[#-1].choice'";
const took = "answers->>'$[#-1].took'";
const timed = `${answer} AND typeof(${took}) IN ('integer','real') AND ${took}>=0`;
const back = "json_array_length(body,'$.talk')>0";
const needsGuide = "sum(raised)>=3 AND sum(askedBack)*3>sum(raised)";
const streak = "state='settled' AND json_array_length(answers)>0";
const dimensions = ["type", "zone", "form", "[by]", "person", "lies", "[to]"];
const metrics = {
  raised: "1", joined: "count-1", gone: "state='gone'", settledBelow: "how='below'",
  yours: "how='yours'", notmine: "mark='notmine'", askedBack: back, answered: answer,
  asRecommended: `${answer} AND ${latest}=body->>'$.recommend'`,
  corrected: "(SELECT count(*) FROM json_each(answers) WHERE value->>'instead')",
  samples: timed, underTwoSec: `${timed} AND ${took}<2000`, calls: "called IS NOT NULL",
  running: "settled IS NULL AND state!='gone'",
  waiting: "CASE WHEN settled IS NOT NULL THEN max(0,settled-at) WHEN state='gone' THEN max(0,changed-at) ELSE -at END"
};
const fields = Object.keys(metrics), sums = fields.map(k => `sum(${k}) AS ${k}`).join(", ");
const dimensionsSQL = dimensions.join(", ");
const day = `(at / ${DAY})`;
const key = `json_array(${day},${dimensionsSQL})`;
const fact = Object.entries(metrics).map(([k, v]) => `coalesce((${v}),0) AS ${k}`).join(", ");

// All columns that affect visibility are part of the group. A change subtracts the old
// contribution as well as adding the new one, including chapter moves and remote writes.
export const FIGURES_SQL = `
CREATE TABLE IF NOT EXISTS human_refusal (
  id INTEGER PRIMARY KEY, why TEXT NOT NULL, type TEXT, zone TEXT, asker TEXT, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS human_refusal_at ON human_refusal(at);
CREATE TABLE IF NOT EXISTS human_hint (key TEXT PRIMARY KEY, person TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS human_asking (
  id TEXT PRIMARY KEY, day INTEGER, at INTEGER, ${dimensions.map(k=>k+" TEXT").join(", ")},
  ${fields.map(k=>k+" INTEGER").join(", ")}
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS asking_day ON human_asking(day);
CREATE INDEX IF NOT EXISTS asking_author ON human_asking([by],raised,askedBack);
CREATE INDEX IF NOT EXISTS notice_at ON notice(at) WHERE era IS NULL;
CREATE INDEX IF NOT EXISTS notice_streaks ON notice(type,at DESC,id DESC) WHERE ${streak} AND era IS NULL;
CREATE INDEX IF NOT EXISTS notice_by_at ON notice([by],at) WHERE era IS NULL;
CREATE INDEX IF NOT EXISTS notice_backs ON notice([by],at) WHERE ${back} AND era IS NULL;
CREATE INDEX IF NOT EXISTS notice_refusals ON notice(changed,zone) WHERE mark='notmine' AND era IS NULL;
${Object.entries(keys).map(([mode, column]) => `
CREATE INDEX IF NOT EXISTS notice_time_${mode} ON notice(${column},${took},at,zone)
  WHERE ${timed} AND era IS NULL;`).join("")}
`;

function change(row, sign) {
  const input = ["at", ...dimensions, "state", "count", "how", "mark", "body", "answers", "called", "settled", "changed"];
  const columns = input.map(c => `${row}.${c} AS ${c}`).join(", ");
  const values = Object.values(metrics).map(v => `${sign}coalesce((${v}),0)`).join(", ");
  const merge = fields.map(k => `${k}=${k}+excluded.${k}`).join(", ");
  return `INSERT INTO human_asking SELECT ${key},${day},at,${dimensionsSQL},${values}
    FROM (SELECT ${columns}) WHERE ${row}.era IS NULL
    ON CONFLICT(id) DO UPDATE SET at=min(at,excluded.at),${merge};`;
}

const add = change("NEW", ""), remove = change("OLD", "-");
export const askingTotals = {
  made: 1,
  triggers: `
    CREATE TRIGGER asking_add AFTER INSERT ON notice BEGIN ${add} END;
    CREATE TRIGGER asking_remove AFTER DELETE ON notice BEGIN ${remove} END;
    CREATE TRIGGER asking_update AFTER UPDATE OF at,${dimensionsSQL},state,count,how,mark,body,answers,called,settled,changed,era
      ON notice BEGIN ${remove} ${add} END;`,
  fill: `INSERT INTO human_asking SELECT ${key},${day},min(at),${dimensionsSQL},${sums}
    FROM (SELECT at,${dimensionsSQL},${fact} FROM notice WHERE era IS NULL) GROUP BY ${key}`
};

function range({ since, until, zone }) {
  const lower = since ?? 0, upper = until ?? Number.MAX_SAFE_INTEGER;
  const firstDay = Math.ceil(lower / DAY), afterDay = Math.floor((upper + 1) / DAY);
  const where = zone ? " AND zone=?" : "", args = zone ? [zone] : [];
  const pieces = [`SELECT at,${dimensionsSQL},${fields} FROM human_asking WHERE day>=? AND day<? AND raised>0${where}`];
  const params = [firstDay, afterDay, ...args];
  // Only the two partial days need the original records.
  function edge(from, to) {
    if (to < from) return;
    pieces.push(`SELECT at,${dimensionsSQL},${fact} FROM notice WHERE era IS NULL AND at BETWEEN ? AND ?${where}`);
    params.push(from, to, ...args);
  }
  if (lower % DAY) edge(lower, Math.min(upper, firstDay * DAY - 1));
  if (until != null && afterDay >= firstDay) edge(afterDay * DAY, upper);
  const bounds = (since != null ? " AND at>=?" : "") + (until != null ? " AND at<=?" : "") + where;
  return { source: pieces.join(" UNION ALL "), params, bounds, args: [since, until, ...args].filter(x => x != null) };
}

function percentile(hub, mode, key, n, fraction, r) {
  if (!n) return null;
  const index = hub.access ? "" : "INDEXED BY notice_time_" + mode;
  return hub.store.value(`SELECT ${took} FROM notice ${index} WHERE era IS NULL AND ${timed}
    AND ${keys[mode]}=?${r.bounds} ORDER BY ${took} LIMIT 1 OFFSET ?`, key, ...r.args, Math.ceil(n * fraction) - 1);
}

const askerOf = event => event.kind === "notice.raised" ? event.by : event.data?.with;

export const returnedQuestion = {
  at: event => {
    const asker = askerOf(event);
    return asker ? "session/" + asker : "each";
  },
  run(hub, event) {
    const asker = askerOf(event);
    if (!asker || asker === "hub" || asker === "user") return;
    const session = hub.tables.session.get(asker);
    if (!session || session.ended != null) return;
    const hint = guideOnReturn(hub, asker, hub.now());
    if (hint) tell(hub, asker, hint, { zone: event.zone });
  }
};

function guideOnReturn(hub, asker, now) {
  const key = "reshow-skill:" + asker;
  const prior = hub.store.value("SELECT at FROM human_hint WHERE key=?", key);
  if (prior != null && prior > now - 7 * DAY) return;
  const row = prior == null
    ? hub.store.get(`SELECT sum(raised) AS raised, sum(askedBack) AS askedBack
        FROM human_asking WHERE [by]=? HAVING ${needsGuide}`, asker)
    : hub.store.get(`SELECT count(*) AS raised, sum(CASE WHEN ${back} THEN 1 ELSE 0 END) AS askedBack
        FROM notice WHERE era IS NULL AND [by]=? AND at>?
        HAVING count(*)>=3 AND sum(CASE WHEN ${back} THEN 1 ELSE 0 END)*3>count(*)`, asker, prior);
  if (!row) return;
  hub.store.run("INSERT OR REPLACE INTO human_hint VALUES (?,?,'reshow-skill',?)", key, asker, now);
  return hub.setting("userLanguage") === "zh"
    ? `你提的 ${row.raised} 个问题中有 ${row.askedBack} 个被退回。再次提问前请阅读 swarm guide swarm-person。`
    : `${row.askedBack} of your ${row.raised} questions came back. Read swarm guide swarm-person before the next one.`;
}

export function signalWords({ signals = [] }, lang) {
  const zh = lang === "zh";
  return signals.map(s => {
    switch (s.kind) {
      case "notmine-throttle": return zh ? `${s.zone}：${s.count} 次不归我决定，七天内仅由主管转交。`
        : `${s.zone}: ${s.count} not mine; only a leader can pass questions up for seven days.`;
      case "standing-offer": return zh ? `${s.type}：连续 ${s.count} 次选 ${s.choice}，可考虑设置常用答复。`
        : `${s.type}: ${s.choice} chosen ${s.count} times in a row. Consider a standing answer.`;
      case "quick-permissions-hint": return zh ? "连续五次在两秒内批准权限。可设置常用答复；系统未自动授权。" : s.message;
      case "reshow-skill": return zh ? `${s.asker}：${s.raised} 个问题中 ${s.askedBack} 个被退回，请阅读 swarm guide ${s.skill}。`
        : `${s.asker}: ${s.askedBack} of ${s.raised} questions sent back. Read swarm guide ${s.skill}.`;
    }
  });
}

function signals(hub, view, r, now) {
  const out = [], actor = view.person ?? view.name ?? (view.owner && "user");
  for (const { zone, count } of hub.store.all(`SELECT zone, count(*) AS count FROM notice
    WHERE era IS NULL AND zone IS NOT NULL AND mark='notmine' AND changed>=?${r.bounds}
    GROUP BY zone HAVING count(*)>=2`, now - 7 * DAY, ...r.args)) {
    out.push({ kind: "notmine-throttle", zone, count, effect: "questions from this zone climb only by a leader's hand for 7 days" });
  }
  const types = hub.store.all(`SELECT DISTINCT type FROM (${r.source}) WHERE answered+settledBelow>0`, ...r.params);
  for (const { type } of types) {
    const last = hub.store.all(`SELECT ${latest} AS choice, ${took} AS took FROM notice
      WHERE era IS NULL AND type=? AND ${streak}${r.bounds} ORDER BY at DESC,id DESC LIMIT 10`, type, ...r.args);
    const choice = last[0]?.choice;
    if (last.length === 10 && choice && last.every(a => a.choice === choice)) {
      out.push({ kind: "standing-offer", type, choice, count: 10 });
    }
    if (type !== "permission" || !actor || last.length < 5 || hub.store.readOnly || hub.access) continue;
    if (!last.slice(0, 5).every(a => ["once","session","yes"].includes(a.choice) && typeof a.took === "number" && a.took < 2000)) continue;
    const key = "quick-permissions:" + actor;
    if (hub.store.value("SELECT 1 FROM human_hint WHERE key=?", key)) continue;
    hub.store.run("INSERT INTO human_hint VALUES (?,?,'quick-permissions',?)", key, actor, now);
    out.push({ kind: "quick-permissions-hint", person: actor, count: 5, inferredConsent: false,
      message: "You approved five permissions in a row in under two seconds. You may configure standing answers where allowed; no consent was assumed." });
  }
  for (const row of hub.store.all(`SELECT [by] AS asker,sum(raised) AS raised,sum(askedBack) AS askedBack
    FROM (${r.source}) WHERE [by] NOT IN ('hub','user') GROUP BY [by]
    HAVING ${needsGuide}`, ...r.params)) {
    const examples = hub.store.all(`SELECT id,title FROM notice WHERE era IS NULL AND [by]=? AND ${back}${r.bounds}
      ORDER BY at LIMIT 3`, row.asker, ...r.args);
    out.push({ kind: "reshow-skill", ...row, skill: "swarm-person", examples });
  }
  return out;
}

export function askingFigures(hub, args, view) {
  const by = args.by ?? "type", r = range(args), now = hub.now();
  if (!Object.hasOwn(keys, by)) throw fail("usage", "group by type, zone, asker or day");
  const stats = hub.store.all(`SELECT ${keys[by]} AS key,${sums},(sum(waiting)+sum(running)*?)/3600000.0 AS hours
    FROM (${r.source}) GROUP BY ${keys[by]} ORDER BY min(at)`, now, ...r.params);
  const buckets = new Map();
  for (const { waiting, running, samples, hours, ...row } of stats) {
    const duration = p => percentile(hub, by, row.key, samples, p, r);
    buckets.set(row.key, { ...row, refused: 0, refusedByWhy: {}, waitingHours: Number(hours.toFixed(3)),
      medianTookMs: duration(.5), p90TookMs: duration(.9) });
  }
  const key = by === "asker" ? "coalesce(asker,'unknown')" : keys[by];
  const since = args.since ?? 0, until = args.until ?? now;
  for (const row of hub.store.all(`SELECT ${key} AS key,why,count(*) AS n FROM human_refusal
    WHERE at BETWEEN ? AND ?${args.zone ? " AND zone=?" : ""} GROUP BY ${key},why`,
    since, until, ...args.zone ? [args.zone] : [])) {
    if (!buckets.has(row.key)) {
      const { waiting, running, samples, ...zeros } = Object.fromEntries(fields.map(k => [k, 0]));
      buckets.set(row.key, { ...zeros, key: row.key, refused: 0, refusedByWhy: {}, medianTookMs: null, p90TookMs: null, waitingHours: 0 });
    }
    const bucket = buckets.get(row.key);
    bucket.refused += row.n;
    bucket.refusedByWhy[row.why] = row.n;
  }
  return { by, rows: [...buckets.values()], signals: signals(hub, view, r, now) };
}
