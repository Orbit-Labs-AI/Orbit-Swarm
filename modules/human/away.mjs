import { createHmac, timingSafeEqual } from "node:crypto";
import { selfPerson } from "../../core/rights.mjs";
import { localHubId } from "./standing.mjs";
import { isPerson } from "./point.mjs";
import { pointsOf } from "./progress.mjs";
import { fail, parseSpan } from "./types.mjs";

const HOUR = 3_600_000;
const LIMIT = 5;

export const AWAY_SQL = `
CREATE TABLE IF NOT EXISTS away_stamp (id INTEGER PRIMARY KEY, stamp BLOB NOT NULL);
INSERT OR IGNORE INTO away_stamp VALUES(1, randomblob(32));
CREATE INDEX IF NOT EXISTS notice_without ON notice(settled DESC)
  WHERE era IS NULL AND how IN ('below','silence','standing','deputy') AND state='settled';
CREATE INDEX IF NOT EXISTS notice_waiting ON notice(urgent DESC, due, at) WHERE state='open' AND era IS NULL;
`;

export function mergedDigested(hub, person) {
  const latest = hub.store.value(`SELECT digested FROM bell WHERE person=? AND digested IS NOT NULL
    ORDER BY digested->>'to' DESC, digested->>'seq' DESC LIMIT 1`, person);
  return latest ? JSON.parse(latest) : null;
}

export function awayBounds(hub, person) {
  const row = hub.store.get("SELECT last_look, page_active_at, away_from FROM bell_state WHERE person=?", person);
  const digested = mergedDigested(hub, person)?.to ?? null;
  const last = Math.max(row?.last_look ?? 0, row?.page_active_at ?? 0, digested ?? 0), to = hub.now();
  const pending = row?.away_from != null && (digested == null || digested < row.away_from + 2 * HOUR) ? row.away_from : null;
  if (!pending && (hub.live.pageStreams?.get(person) > 0 || !last || to - last < 2 * HOUR)) return null;
  const from = Math.max(digested ?? 0, pending ?? last);
  return to - from >= 2 * HOUR ? { from, to } : null;
}

function sinceTime(since, now) {
  if (/^\d+$/.test(since)) return Number(since);
  const date = Date.parse(since);
  return Number.isFinite(date) ? date : now - parseSpan(since);
}

function personOf(view) {
  const person = view.person ?? view.name ?? (view.owner && "user");
  if (!person) throw fail("right", "sign in to read your away summary");
  return person;
}

// A read-only page can open a summary. Only a position issued here for this person can be acknowledged.
function stamp(hub, data, person) {
  const key = hub.store.value("SELECT stamp FROM away_stamp WHERE id=1");
  return createHmac("sha256", key).update(person + ":" + data).digest();
}

function summaryOf(hub, watermark, person) {
  const [data, code] = String(watermark).split(".");
  const given = Buffer.from(code ?? "", "base64url");
  if (given.length !== 32 || !timingSafeEqual(given, stamp(hub, data, person))) {
    throw fail("usage", "unknown away watermark");
  }
  return JSON.parse(Buffer.from(data, "base64url"));
}

export function showAway(issuer, { since } = {}, view = { owner: true }) {
  if (issuer.access) return issuer.away({ since });
  const person = personOf(view);
  if (!view.owner && (view.name !== person || view.trust === "outside")) throw fail("right", "only a person can open an away summary");
  const hub = view.owner ? issuer : issuer.through(view);
  const to = hub.now(), prev = mergedDigested(hub, person);
  const from = since != null && since !== "" ? sinceTime(since, to) : awayBounds(hub, person)?.from ?? prev?.to ?? to - 2 * HOUR;
  const seq = hub.store.value("SELECT coalesce(max(seq), 0) FROM event");
  const data = Buffer.from(JSON.stringify({ from, to, seq })).toString("base64url");
  const watermark = data + "." + stamp(issuer, data, person).toString("base64url");
  const more = {};
  function group(key, columns, query, ...args) {
    const rows = hub.store.all(`SELECT ${columns}, count(*) OVER () AS total ${query} LIMIT ${LIMIT}`, ...args);
    if (rows[0]?.total > LIMIT) more[key] = rows[0].total - LIMIT;
    return rows.map(({ total, ...row }) => row);
  }

  const waiting = group("waiting", "id", `FROM notice WHERE state='open' AND era IS NULL AND at<=?
    AND (? OR ? IN (SELECT value FROM json_each(notice."to"))) ORDER BY urgent DESC, due, at`,
  to, Number(Boolean(view.owner)), person).map(row => row.id);
  const without = group("without", "id, title, how, answers->>'$[#-1].choice' AS choice", `FROM notice
    ${hub.access ? "" : "INDEXED BY notice_without"} WHERE era IS NULL AND how IN ('below','silence','standing','deputy') AND state='settled'
    AND settled>? AND settled<=? ORDER BY settled DESC`, from, to).map(row => ({ ...row, turn: true }));
  const wrong = group("wrong", "'trouble/'||id AS ref, coalesce(title,what,class) AS title, state", `FROM trouble
    WHERE era IS NULL AND solved IS NULL AND first<=? ORDER BY last DESC`, to);
  const done = [];
  for (const request of hub.store.each(`SELECT id FROM task ${hub.access ? "" : "INDEXED BY request_changed"}
    WHERE kind='request' AND era IS NULL AND changed>? AND changed<=? AND EXISTS
    (SELECT 1 FROM point WHERE request=task.id) ORDER BY changed DESC`, from, to)) {
    const all = pointsOf(hub, request.id, { details: false });
    const points = all.filter(p => p.state === "done" || p.state === "accepted").length;
    if (!points) continue;
    if (done.length < LIMIT) done.push({ request: request.id, points, of: all.length });
    else more.done = (more.done ?? 0) + 1;
  }
  const spent = hub.store.get(`SELECT round(total(cost),4) AS cost, coalesce(sum(unpriced),0) AS unpriced
    FROM usage WHERE era IS NULL AND hour BETWEEN ? AND ?`, Math.floor(from / HOUR) * HOUR, to);

  return { from, to, seq, watermark, waiting, without, wrong, done, spent, more };
}

export function ackAwaySeen(hub, watermark, caller) {
  if (!isPerson(caller)) throw fail("person", "only a person can acknowledge the away summary");
  const person = personOf(caller), end = caller.end ?? localHubId(hub);
  const { to, seq } = summaryOf(hub, watermark, person);
  return hub.tx(() => {
    const prev = mergedDigested(hub, person);
    const digested = prev && (prev.to > to || (prev.to === to && prev.seq >= seq)) ? prev : { to, seq, watermark };
    // The timestamp orders notification preferences, not summary acknowledgements.
    hub.store.run(`INSERT INTO bell(person,end,hub,digested,at) VALUES (?,?,?,?,?)
      ON CONFLICT(person,end) DO UPDATE SET digested=excluded.digested`,
    person, end, localHubId(hub), JSON.stringify(digested), hub.now());
    hub.store.run(`INSERT INTO bell_state(person,last_look,away_from) VALUES (?,?,NULL)
      ON CONFLICT(person) DO UPDATE SET last_look=max(coalesce(last_look,0),excluded.last_look),
        away_from=CASE WHEN away_from IS NOT NULL AND excluded.last_look >= away_from + ? THEN NULL ELSE away_from END`,
    person, digested.to, 2 * HOUR);
    hub.emit("away.seen", { by: person, ref: "person/" + person, data: { person, to: digested.to, seq: digested.seq } });
    return { ok: true, person, end, watermark, digested };
  });
}

export function awayReplayBounds(hub, watermark, view = { owner: true }) {
  const person = personOf(view);
  const { from: since, to: until, seq } = summaryOf(hub, watermark, person);
  const window = view.owner ? hub : hub.through(view);
  const self = selfPerson(view);
  const events = self
    ? window.store.all("SELECT * FROM event WHERE at BETWEEN ? AND ? AND seq<=? AND (kind != 'away.seen' OR [by]=?) ORDER BY seq", since, until, seq, self)
    : window.store.all("SELECT * FROM event WHERE at BETWEEN ? AND ? AND seq<=? AND kind != 'away.seen' ORDER BY seq", since, until, seq);
  return { watermark, since, until, seq, events };
}
