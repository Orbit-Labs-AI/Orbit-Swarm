import path from "node:path";
import { address } from "../context/version.mjs";
import { boundaryOf, fail } from "../zone.mjs";

const sources = [
  ["task", "id", "zone, number, created", "tasks", "state IN ('done','dropped')"],
  ["session", "name", "zone, task, hub, machine, since", "sessions", "ended IS NOT NULL"],
  ["message", "id", "zone, task, sender, hub, at, thread", "messages"],
  ["artifact", "id", "zone, task, session, place, fold, kind, v, gone", "files"],
  ["run", "id", "zone, task, session", null, "state != 'running'"],
  ["trouble", "id", "zone, task, session, hub", null, "state = 'solved'"],
  ["pull", "id", "zone, task"],
  ["notice", "id", "zone, hub, at", null, "state NOT IN ('below','open','back')"],
  ["usage", "hour,session,account,model,zone,task,role", "input+output+read+write AS tokens", "tokens"],
  ["sample", "machine,at", "at"]
];

export const indexes = `
  CREATE INDEX IF NOT EXISTS chapter_open_thread ON message(coalesce(thread,id))
    WHERE era IS NULL AND state IN ('open','held','planned');
  CREATE INDEX IF NOT EXISTS chapter_about ON task(json_extract(spec,'$.about')) WHERE kind='decision';
  CREATE INDEX IF NOT EXISTS chapter_session ON session(era,name);
  CREATE INDEX IF NOT EXISTS chapter_task ON task(era,id);
  CREATE INDEX IF NOT EXISTS chapter_file ON artifact(era,id);
  CREATE INDEX IF NOT EXISTS chapter_usage ON usage(era,hour,session,account,model,zone,task,role);
  CREATE INDEX IF NOT EXISTS chapter_sample ON sample(era,machine,at);
  CREATE INDEX IF NOT EXISTS chapter_pull ON pull(era,id);
  CREATE INDEX IF NOT EXISTS chapter_notice ON notice(era,id);
  CREATE INDEX IF NOT EXISTS chapter_trouble ON trouble(era,id);`;

export const empty = () => ({ tasks: 0, sessions: 0, messages: 0, files: 0, tokens: 0 });

export function family(db, request, name) {
  return db.all(`WITH RECURSIVE tree(id) AS (
    SELECT id FROM task WHERE number=?
    UNION SELECT t.id FROM task t JOIN tree ON t.parent=tree.id WHERE t.era IS NULL OR t.era=?
  ) SELECT id,zone FROM task WHERE id IN tree
    UNION SELECT id,zone FROM task WHERE kind='decision' AND (era IS NULL OR era=?)
      AND json_extract(spec,'$.about') IN tree`, Number(request.slice(1)), name, name);
}

function identity(key) {
  if (!key || typeof key !== "object") return String(key);
  const names = Object.keys(key).sort();
  return names.length === 1 ? String(key[names[0]]) : JSON.stringify(names.map(k => key[k]));
}

// A delete and reinsert after the order excludes the key just like an update.
function advance(db, order, writer, cursor) {
  const start = cursor.through ?? order.cut[writer];
  if (start == null) return true;
  const end = db.value("SELECT last FROM closed WHERE ledger=?", writer)
    ?? db.value("SELECT n FROM head WHERE name=?", writer) ?? start;
  const lines = db.all("SELECT n,body FROM ledger WHERE name=? AND n>? AND n<=? ORDER BY n LIMIT 128",
    writer, start, end);
  cursor.through = start;
  for (const { n, body } of lines) {
    if (n !== cursor.through + 1 || !body) throw fail("away", "restore the missing ledger before closing this chapter");
    for (const [table, , key, fields] of JSON.parse(body).rows) {
      if (fields?.era === order.name) continue;
      db.run("INSERT OR IGNORE INTO period_skip VALUES (?,?,?,?)", order.op, writer, table, identity(key));
    }
    cursor.through = n;
  }
  if (!lines.length && start < end) throw fail("away", "restore the missing ledger before closing this chapter");
  return cursor.through >= end;
}

function restoredPath(db, row, name, collisions) {
  if (!row.place || row.gone != null) return {};
  const occupied = fold => db.value(`SELECT 1 FROM artifact WHERE era IS NULL AND gone IS NULL
      AND coalesce(zone,'')=? AND fold=?`, row.zone ?? "", fold);
  if (!occupied(row.fold)) return {};
  const { dir, name: stem, ext } = path.posix.parse(row.place);
  const label = name.normalize().replace(/[^\p{L}\p{N} _.\-]/gu, "-").trim().slice(0, 32) || "chapter";
  for (let n = 1; n <= 10000; ++n) {
    const suffix = " - " + label + (n === 1 ? "" : " " + n);
    const tail = suffix + ext.slice(0, 78 - suffix.length);
    const { place, fold } = address(path.posix.join(dir, stem.slice(0, 80 - tail.length) + tail));
    if (occupied(fold)) continue;
    collisions.push({ id: row.id, from: row.place, to: place });
    return { place, fold };
  }
  throw fail("clash", "there is no free chapter path beside this entry");
}

function selection(hub, order, writer, preview) {
  const { store: db } = hub, { part, name, writers, zones, keep } = order;
  const tasks = typeof part === "string" && part !== "all"
    ? new Set(family(db, part, name).map(t => t.id)) : null;
  const selected = new Set(zones), kept = new Set(keep), ended = new Set();
  const inZone = zone => part === "all" ? !boundaryOf(hub, zone) : !tasks && selected.has(zone);
  const match = id => tasks ? tasks.has(id) : inZone(db.value("SELECT zone FROM task WHERE id=?", id));
  const archived = who => who && (preview ? ended.has(who)
    : db.value("SELECT 1 FROM session WHERE name=? AND era=?", who, name));
  function owns(table, row) {
    if (preview || writers.length === 1) return true;
    const owner = hub.ledger?.writer(table, row);
    if (owner) return owner === writer;
    if (writers.includes(row.hub)) return row.hub === writer;
    if (table === "session" && writers.includes(row.machine)) return row.machine === writer;
    return (row.zone && hub.tables.zone.get(row.zone)?.home || writers[0]) === writer;
  }
  hub.modules.context.types(hub);
  const retention = new Map();
  const skillChild = fold => /^\/kit\/skill\/[^/]+\/(?!skill\.md$).+/.test(fold ?? "");
  function enduring({ kind, v, fold }) {
    if (skillChild(fold)) return enduring({ kind: "skill", v: null });
    const key = kind + "@" + v;
    if (!retention.has(key)) {
      try {
        const type = hub.modules.type.get(hub, "context", kind, v ?? undefined);
        retention.set(key, !!type.aside || type.take("lasts"));
      } catch (error) {
        if (!["missing", "old"].includes(error.code)) throw error;
        retention.set(key, true);
      }
    }
    return retention.get(key);
  }
  function eligible(table, r) {
    if (table === "sample") return part === "all";
    if (table === "task") return (tasks ? tasks.has(r.id) : inZone(r.zone)) && !kept.has("T" + r.number);
    if (!inZone(r.zone) && !(r.task && match(r.task)) && !archived(r.sender ?? r.session)) return false;
    if (table === "message") return !db.value(`SELECT 1 FROM message WHERE era IS NULL
      AND state IN ('open','held','planned') AND coalesce(thread,id)=? LIMIT 1`, r.thread ?? r.id);
    if (table === "artifact") return !kept.has("A" + r.id) && !enduring(r);
    if (preview && table === "session") ended.add(r.name);
    return true;
  }
  return { owns, eligible };
}

function page(db, source, era, last, limit) {
  const [table, keys, fields, , condition] = source;
  const after = last ? `AND (${keys}) > (${last.map(() => "?")})` : "";
  const filter = !era && condition ? "AND " + condition : "";
  return db.all(`SELECT ${keys}, ${fields} FROM ${table} WHERE era IS ? ${filter} ${after}
    ORDER BY ${keys} LIMIT ?`, era, ...last ?? [], limit);
}

function walk(hub, order, writer, cursor, counts, budget, preview = false) {
  const db = hub.store, closing = order.state === "closing", era = closing ? null : order.name;
  const { eligible, owns } = selection(hub, order, writer, preview);
  let marked = 0;
  while (budget && cursor.index < sources.length) {
    const source = sources[cursor.index], [table, keys, , count] = source;
    if (preview && !count || table === "sample" && order.part !== "all") {
      cursor.index++;
      continue;
    }
    const columns = keys.split(","), limit = Math.min(budget, 256);
    const rows = page(db, source, era, cursor.last, limit);
    for (const r of rows) {
      cursor.last = columns.map(k => r[k]);
      if (!owns(table, r)) continue;
      if (closing) {
        if (!eligible(table, r)) continue;
        if (!preview && cursor.through != null && db.value(`SELECT 1 FROM period_skip
            WHERE op=? AND writer=? AND kind=? AND id=?`, order.op, writer, table,
          identity(Object.fromEntries(columns.map(k => [k, r[k]]))))) continue;
        if (count) counts[count] += r.tokens ?? 1;
        cursor.start = Math.min(cursor.start, r.created ?? r.since ?? r.at ?? cursor.start);
        if (preview) continue;
      }
      const extra = !closing && table === "artifact" ? restoredPath(db, r, order.name, counts.collisions) : {};
      const patch = { era: closing ? order.name : null, ...extra };
      const sets = Object.keys(patch).map(k => k + "=?").join(", ");
      db.run(`UPDATE ${table} SET ${sets} WHERE ${columns.map(k => k + "=?").join(" AND ")}`,
        ...Object.values(patch), ...cursor.last);
      if (count && table !== "usage") db.run("UPDATE found SET era=? WHERE ref=?", patch.era, table + "/" + cursor.last[0]);
      marked++;
    }
    budget -= rows.length;
    if (rows.length < limit) {
      cursor.index++;
      cursor.last = null;
    }
  }
  return { done: cursor.index === sources.length, marked, counts };
}

export function preview(hub, order) {
  const counts = empty();
  walk(hub, order, null, { index: 0, start: order.start }, counts, Infinity, true);
  return counts;
}

export function slice(hub, order, writer, sliceSize = 200) {
  const { op, cutId, state } = order, key = [cutId, op, writer], db = hub.store;
  if (!order.writers.includes(writer)) return { ignored: true };
  return hub.tx(() => {
    const job = hub.tables.period_job.first("WHERE cutId=? AND op=? AND writer=?", ...key);
    const closing = state === "closing";
    const cursor = job?.cursor ?? { index: 0, start: order.start };
    const counts = job?.counts ?? (closing ? empty() : { collisions: [] });
    if (job?.state === "done") return { done: true, counts, marked: 0, replay: true };
    const origin = writer === "here" && hub.localLedger ? hub.localLedger.name : writer;
    const ready = !closing || advance(db, order, origin, cursor);
    const result = ready ? walk(hub, order, origin, cursor, counts, sliceSize) : { done: false, counts, marked: 0 };
    db.run(`INSERT INTO period_job VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(cutId,op,writer) DO UPDATE SET state=excluded.state,cursor=excluded.cursor,counts=excluded.counts`,
      ...key, closing ? "close" : "reopen", result.done ? "done" : "running", JSON.stringify(cursor), JSON.stringify(counts));
    if (result.done) db.run("DELETE FROM period_skip WHERE op=? AND writer=?", op, origin);
    return result;
  });
}
