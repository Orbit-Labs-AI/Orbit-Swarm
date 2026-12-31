import { page } from "../../core/answer.mjs";
import { chain } from "../zone.mjs";
import { fail, getNoticeType, renderFixed, renderTemplate } from "./types.mjs";
import { canSeeNotice } from "./who.mjs";
import { isCompleteStructuredPermission, localHubId } from "./standing.mjs";
import { isStillCurrent } from "./notice-actions.mjs";

export const NOTICE_SQL = `
CREATE TABLE IF NOT EXISTS notice (
  id INTEGER PRIMARY KEY, v INTEGER NOT NULL DEFAULT 1, data TEXT NOT NULL DEFAULT '{}', rev INTEGER NOT NULL DEFAULT 1,
  type TEXT NOT NULL, form TEXT NOT NULL, state TEXT NOT NULL, hub TEXT NOT NULL,
  zone TEXT, "to" TEXT NOT NULL, lies TEXT, person TEXT, by TEXT NOT NULL, source TEXT,
  cause TEXT NOT NULL, "group" TEXT, about TEXT NOT NULL DEFAULT '[]', count INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL, why TEXT NOT NULL, body TEXT NOT NULL,
  detail TEXT, urgent TEXT, due INTEGER, rest INTEGER, queued TEXT, wake INTEGER,
  at INTEGER NOT NULL, changed INTEGER NOT NULL, seen INTEGER, called INTEGER, settled INTEGER,
  how TEXT, standing INTEGER, answers TEXT NOT NULL DEFAULT '[]', did TEXT, trail TEXT NOT NULL DEFAULT '[]', mark TEXT, era TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS notice_cause ON notice(hub, cause) WHERE era IS NULL AND state IN ('below', 'open', 'back');
CREATE INDEX IF NOT EXISTS notice_open ON notice(state) WHERE state IN ('below', 'open', 'back');
CREATE INDEX IF NOT EXISTS notice_source ON notice(source);
CREATE INDEX IF NOT EXISTS notice_settled ON notice(settled);
CREATE INDEX IF NOT EXISTS notice_standing ON notice(standing) WHERE standing IS NOT NULL;
CREATE INDEX IF NOT EXISTS notice_state ON notice(state, era, at);
CREATE INDEX IF NOT EXISTS notice_closed ON notice(era, coalesce(settled, changed) DESC, id DESC) WHERE state IN ('settled','gone');
CREATE INDEX IF NOT EXISTS notice_prior ON notice(cause, settled DESC) WHERE state='settled';
CREATE INDEX IF NOT EXISTS notice_streak ON notice(type, settled DESC) WHERE state='settled';
CREATE INDEX IF NOT EXISTS notice_asked ON notice(by, at) WHERE type='question' AND era IS NULL;
CREATE INDEX IF NOT EXISTS notice_notmine ON notice(zone, changed) WHERE mark='notmine';
CREATE INDEX IF NOT EXISTS notice_active_cause ON notice(cause) WHERE state IN ('below','open','back');
CREATE TABLE IF NOT EXISTS notice_seen (
  notice INTEGER NOT NULL, person TEXT NOT NULL, end TEXT NOT NULL, rev INTEGER NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (notice, person, end)
) WITHOUT ROWID;

`;

export function readRow(hub, ref) {
  const id = /^N?(\d+)$/i.exec(String(ref).trim())?.[1];
  if (!id) throw fail("usage", `invalid notice id: ${ref}`);
  return hub.tables.notice.get(Number(id));
}

export function currentNotice(hub, ref, actor) {
  const n = readRow(hub, ref);
  if (!n || !canSeeNotice(hub, n, actor)) throw fail("missing", `there is no notice ${ref}`);
  if (n.era) throw fail("state", "this chapter is closed");
  return n;
}

const HOUR = 3_600_000;
export const OPEN_NOTICE_LIMIT = 500;
const activeStates = ["below","open","back"];

export function openNoticeOverload(hub, person, limit = OPEN_NOTICE_LIMIT) {
  if (!person) return null;
  const rows = hub.store.all(
    'SELECT type, "group", cause FROM notice WHERE era IS NULL AND state IN (\'below\',\'open\',\'back\') AND EXISTS (SELECT 1 FROM json_each("to") WHERE value=?)',
    person
  );
  if (rows.length < limit) return null;
  const counts = new Map();
  for (const row of rows) {
    if (row.cause?.startsWith("overload:")) continue;
    const key = row.group || (row.cause ? row.cause.split(":")[0] : row.type) || row.type;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let cause = null, count = 0;
  for (const [k, n] of counts) {
    if (n > count || (n === count && (!cause || k < cause))) { cause = k; count = n; }
  }
  return { person, open: rows.length, limit, cause: cause ?? "notice", count };
}

export function isDueSoonAuto(n, now) {
  const silence = n.body?.silence ?? n.silence;
  return n.form === "decide" && n.due != null && n.due - now <= HOUR && Boolean(silence) && silence !== "wait";
}

export function effectiveUrgent(n, now) {
  if (n.urgent) return n.urgent;
  return activeStates.includes(n.state) && isDueSoonAuto(n, now) ? "due-1h" : null;
}

export function nextWake({ state, body, queued, due, rest }) {
  if (!activeStates.includes(state)) return null;
  const waiting = [queued, ...(body?.undo ?? [])].filter(Boolean).map(one => one.due);
  if (waiting.length) return Math.min(...waiting);
  const next = [rest, body.passReturnAt, state === "below" ? body.climbAt : null, state !== "back" ? due : null]
    .filter(time => time != null);
  return next.length ? Math.min(...next) : null;
}

export const undoOf = n => n.body?.undo ?? [];

export function withUndo(body, list) {
  const next = { ...body };
  if (list?.length) next.undo = list;
  else delete next.undo;
  return next;
}

export function save(hub, n, patch) {
  const changes = { changed: hub.now(), ...patch };
  if (!Object.hasOwn(changes, "wake")) changes.wake = nextWake({ ...n, ...changes });
  hub.tables.notice.set(n.id, changes);
  return { ...n, ...changes };
}

export function announce(hub, kind, n, by, withWhom = n.lies) {
  const { type, form, to, v, rev } = n;
  hub.emit("notice." + kind, {
    by, ref: "notice/" + n.id, zone: n.zone,
    ...(type === "access" && { class: "access" }),
    data: { type, form, to, with: withWhom, v, rev }
  });
}

export function announceRaised(hub, row, caller) {
  const { id, title, why, lies, zone, body } = row, options = body.options;
  if (lies) {
    const lines = options.map(o => `- ${o.key}: ${o.text}${o.key === body.recommend ? " (recommended)" : ""} — ${o.then}`);
    hub.modules.message.send(hub, { from: caller, to: [lies], zone, kind: "question", urgent: Boolean(row.urgent),
      text: [`N${id}: ${title} — ${why}`, ...lines,
        `Settle with: swarm settle N${id} KEY --rev 1  |  Pass up: swarm notice pass N${id} --why "…"`].join("\n") });
  }
  announce(hub, "raised", row, row.by);
}

export function expireOne(hub, n, why) {
  if (n.body.nextBatch) {
    const next = hub.tables.notice.get(n.body.nextBatch);
    if (next?.state === "queued") expireOne(hub, next, why);
  }
  save(hub, n, { state: "gone", queued: null, did: { gone: why }, ...(n.body?.undo ? { body: withUndo(n.body, []) } : {}) });
  const ref = "N" + n.id;
  for (const { task } of hub.store.all("SELECT task FROM edge WHERE needs=?", ref)) {
    hub.modules.task.wake(hub, ref, task);
  }
  hub.emit("notice.gone", {
    ref: "notice/" + n.id, zone: n.zone, by: "hub",
    ...(n.type === "access" && { class: "access" }),
    data: { type: n.type, to: n.to, why }
  });
  hub.count("human.gone", 1, { zone: n.zone ?? undefined });
  return { id: n.id, state: "gone", why };
}

export function expireNotices(hub, cause, why = "settled itself") {
  return hub.tx(() => hub.tables.notice.all(`WHERE state IN ('below','open','back') AND era IS NULL
    AND hub=? AND (cause=? OR source=?)`, localHubId(hub), cause, cause).map(n => expireOne(hub, n, why).id));
}

export function startNotices(hub) {
  for (const n of hub.tables.notice.all("WHERE state IN ('below','open','back') AND era IS NULL AND hub=?", localHubId(hub))) {
    if (!isStillCurrent(hub, n, getNoticeType(hub, n.type, n.v))) expireOne(hub, n, "source settled while offline");
  }
}

function computeBlocks(hub, n) {
  const rows = hub.store.all(`SELECT e.task, NOT EXISTS(
    SELECT 1 FROM edge dep LEFT JOIN task t ON dep.needs=t.id
    LEFT JOIN notice other ON dep.needs GLOB 'N[0-9]*' AND other.id=CAST(substr(dep.needs,2) AS INTEGER)
    WHERE dep.task=e.task AND dep.needs!=e.needs AND t.state IS NOT 'done'
    AND (other.id IS NULL OR other.state NOT IN ('settled','gone'))) AS ready
    FROM edge e JOIN task t ON t.id=e.task WHERE e.needs=? AND t.state NOT IN ('done','dropped')`, "N" + n.id);
  const tasks = rows.map(r => r.task), now = rows.filter(r => r.ready).length;
  if (!tasks.length) return { now, behind: 0, tasks };
  const all = hub.store.value(`WITH RECURSIVE dependents(task) AS (
    SELECT value FROM json_each(?) UNION
    SELECT edge.task FROM edge JOIN dependents ON edge.needs=dependents.task)
    SELECT count(*) FROM dependents`, JSON.stringify(tasks));
  return { now, behind: all - tasks.length, tasks };
}

export function computeMay(n, type, hub = null) {
  const rootId = type.rootType ?? type.id;
  if (!["below", "open", "back"].includes(n.state)) {
    if (n.state === "settled" && rootId === "held" && n.answers?.at(-1)?.choice === "pass") {
      const caseId = n.data?.case;
      const holdId = typeof caseId === "string" && /^G\d+$/.test(caseId) ? Number(caseId.slice(1)) : null;
      const hold = holdId != null ? hub?.tables?.hold?.get(holdId) : null;
      if (!hold || hold.state === "passed") return ["drop"];
    }
    return [];
  }
  if (n.form === "read") return ["seen"];
  const choices = [];
  if (n.body?.options?.length) choices.push(...n.body.options.map(o => o.key));
  else if (rootId === "permission") {
    if (n.body?.permitExpired) choices.push("retry", "no");
    else if (n.data.exact || isCompleteStructuredPermission(n.data)) choices.push("once", "session", "no");
    else choices.push("once", "no");
  } else if (type.rules?.choices?.length) {
    choices.push(...type.rules.choices);
  }
  if (n.form === "decide" && !n.body?.vote && rootId === "question" && type.take("proof") !== "touch") choices.push("yours");
  if (n.state === "open") choices.push("later", "back", "pass");
  if (n.state === "below") choices.push("pass");
  if (n.body?.suggestStanding) choices.push("keep");
  return [...new Set(choices)];
}

const details = ["options", "recommend", "because", "propose", "parts", "silence", "files", "link", "second",
  "ask", "prior", "pinnedPoints", "suggestStanding", "offlineNote", "checked", "repair"];
const viewer = ({ person, name, owner }) => person ?? name ?? (owner ? "user" : undefined);
const EMPTY_BLOCKS = Object.freeze({ now: 0, behind: 0, tasks: Object.freeze([]) });
function project(hub, row, view, full = false, cache = null) {
  let type;
  if (cache) {
    const key = row.type + "@" + (row.v ?? "");
    type = cache.types.get(key);
    if (!type) { type = getNoticeType(hub, row.type, row.v); cache.types.set(key, type); }
  } else {
    type = getNoticeType(hub, row.type, row.v);
  }
  const { body, detail, wake, hub: issuer, answers, did, trail, ...out } = row;
  out.urgent = effectiveUrgent(row, cache ? cache.now : hub.now());
  out.blocks = cache && !cache.blocked.has("N" + row.id) ? EMPTY_BLOCKS : computeBlocks(hub, row);
  out.may = computeMay(row, type, hub);
  if (type.take("proof") === "touch") out.proof = "touch";
  const voices = type.take("voices") ?? 1;
  if (voices > 1) out.voices = voices;
  const lang = view?.lang ?? hub.setting("userLanguage");
  let localPermission = null;
  if (row.type === "permission" && row.source === "session/" + row.data.agent) {
    // Derive the context from already visible work, never from private harness prompts or arguments.
    const ref = row.about?.find(word => word.startsWith("task/"));
    const task = ref && hub.tables.task.get(ref.slice(5));
    if (task && !task.held && task.zone === row.zone && task.owner === row.data.agent) {
      out.data = { ...row.data, work: ": " + task.title, work_zh: "：" + (task.zh || task.title) };
      const words = type.take("says");
      out.title = renderTemplate((words[lang] ?? words.en).title, out.data);
    }
    const isLocalOwner = Boolean(hub.owner && view?.owner && (!view.person || view.person === "user") &&
      !view.outside && !view.caller?.outside && row.hub === localHubId(hub));
    localPermission = isLocalOwner && row.data.ask ? hub.modules.session?.localAsk?.(hub, row.data.agent, row.data.ask) : null;
    if (localPermission && !out.data?.work && localPermission.action) {
      out.data = { ...out.data, work: ": " + localPermission.action, work_zh: "：" + localPermission.action };
      const words = type.take("says");
      out.title = renderTemplate((words[lang] ?? words.en).title, out.data);
    }
  }
  const fixedData = full && localPermission
    ? { ...row.data, ...(localPermission.command ? { command: localPermission.command } : {}), ...(localPermission.action ? { action: localPermission.action } : {}) }
    : row.data;
  out.fixed = renderFixed(type, fixedData, lang);
  for (const key of details) {
    const value = body[key];
    if (Array.isArray(value) ? value.length : value) out[key] = value;
  }
  if (body.returned && body.returned.by === viewer(view)) out.returned = body.returned; // his own words are nobody else's business before they hold
  if (answers?.length) out.answers = answers;
  if (did) out.did = did;
  if (trail?.length) out.trail = trail;
  if (full) {
    out.detail = detail;
    if (localPermission) {
      const extra = [];
      if (localPermission.command) extra.push((lang === "zh" ? "命令: " : "command: ") + localPermission.command);
      if (localPermission.folder) extra.push((lang === "zh" ? "目录: " : "folder: ") + localPermission.folder);
      if (extra.length) out.detail = out.detail ? out.detail + "\n" + extra.join("\n") : extra.join("\n");
    }
    for (const key of ["steps","talk","notes","decidedWithout"]) if (body[key]) out[key] = body[key];
  }
  return out;
}

const strings = value => Array.isArray(value) ? value : value.split(",");
const cursor = row => String(row.id);

export function listNotices(hub, filters = {}, view = { owner: hub.owner }) {
  if (view.owner === false && !view.name && !view.person) return;
  const { period, zone, type, form, since, until, limit = 100 } = filters;
  const where = ["era IS ?"], values = [period ?? null];
  function add(condition, ...params) {
    where.push(condition);
    values.push(...params);
  }
  if (zone) add("(zone=? OR (type='access-reply' AND json_extract(data,'$.place')=?))", zone, zone);
  if (type) {
    const exact = new Set(), bare = [];
    for (const raw of strings(type)) {
      const name = raw.trim();
      if (!name) continue;
      exact.add(name);
      let resolved = null;
      try { resolved = getNoticeType(hub, name, undefined, { zone: zone ?? undefined }); } catch {}
      if (resolved?.id) exact.add(resolved.id);
      if (!name.includes(":")) {
        if (zone) for (const z of chain(zone)) exact.add(z + ":" + name);
        else if (!resolved) bare.push(name);
      }
    }
    const parts = [], params = [];
    if (exact.size) {
      parts.push(`type IN (${[...exact].map(() => "?").join(",")})`);
      params.push(...exact);
    }
    for (const name of bare) {
      parts.push("type LIKE ?");
      params.push("%:" + name);
    }
    if (parts.length) add("(" + parts.join(" OR ") + ")", ...params);
  }
  if (since != null) add("at>=?", since);
  if (until != null) add("at<=?", until);
  if (form) add("form IN (SELECT value FROM json_each(?))", JSON.stringify(strings(form)));
  if (filters.mine) {
    const actor = view.person ?? view.name ?? "user";
    add('(lies=? OR ? IN (SELECT value FROM json_each("to")))', actor, actor);
  }
  const states = strings(filters.state ?? (period ? "settled,gone" : "open,back"));
  const history = states.every(state => !activeStates.includes(state));
  if (history) {
    add("state IN ('settled','gone')");
    if (filters.page) {
      const last = readRow(hub, filters.page);
      if (!last || last.era !== (period ?? null) || !canSeeNotice(hub, last, view)) throw fail("usage", "no such page");
      add("(coalesce(settled, changed), id) < (?, ?)", last.settled ?? last.changed, last.id);
    }
  }
  add(`state IN (${states.map(() => "?").join(",")})`, ...states);
  const order = history ? "ORDER BY coalesce(settled, changed) DESC, id DESC LIMIT ?" : "";
  if (history) values.push(limit + 1);
  const blocked = new Set();
  if (hub.tables.edge) {
    for (const r of hub.store.all("SELECT DISTINCT needs FROM edge WHERE needs GLOB 'N[0-9]*'")) blocked.add(r.needs);
  }
  const cache = { types: new Map(), blocked, now: hub.now() };
  const groups = { blocking: [], needs: [], reading: [], settled: [] };
  for (const row of hub.store.each(`SELECT * FROM notice WHERE ${where.join(" AND ")} ${order}`, ...values)) {
    const n = hub.tables.notice.read(row);
    if (!canSeeNotice(hub, n, view)) continue;
    const item = project(hub, n, view, false, cache);
    const group = !activeStates.includes(n.state) ? "settled" : n.form === "read" ? "reading"
      : item.urgent || item.blocks.now || n.form === "allow" ? "blocking" : "needs";
    groups[group].push(item);
  }
  const compare = (a, b) => Number(Boolean(b.urgent)) - Number(Boolean(a.urgent)) ||
    b.blocks.now - a.blocks.now || (a.due ?? Infinity) - (b.due ?? Infinity) || a.at - b.at || a.id - b.id;
  for (const group of [groups.blocking, groups.needs, groups.reading]) group.sort(compare);
  if (!history) groups.settled.sort((a, b) => (b.settled ?? b.changed) - (a.settled ?? a.changed) || b.id - a.id);
  const ordered = Object.values(groups).flat();
  const start = !history && filters.page ? ordered.findIndex(n => cursor(n) === filters.page) + 1 : 0;
  if (!history && filters.page && !start) throw fail("usage", "no such page");
  const result = page(ordered.slice(start), { limit, cursorAfter: cursor });
  const shown = new Set(result.rows);
  for (const key of Object.keys(groups)) groups[key] = groups[key].filter(n => shown.has(n));
  const actor = view?.person ?? view?.name ?? (view?.owner ? "user" : null);
  const overload = !history && actor ? openNoticeOverload(hub, actor) : null;
  return { ...result, groups, ...(!history && { total: ordered.length }), ...(overload && { overload }) };
}

export function showNotice(hub, id, view = { owner: hub.owner }) {
  const n = readRow(hub, id);
  return n && canSeeNotice(hub, n, view) ? project(hub, n, view, true) : null;
}

export function shortNotice(hub, id, view = { owner: hub.owner }) {
  const n = readRow(hub, id);
  return n && !n.era && canSeeNotice(hub, n, view) ? project(hub, n, view) : null;
}
