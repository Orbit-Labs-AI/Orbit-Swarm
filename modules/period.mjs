import { scheduler } from "node:timers/promises";
import { check } from "../core/guard.mjs";
import { access, allows, local } from "../core/rights.mjs";
import { taskOf } from "./task.mjs";
import { below, boundaryOf, fail, zoneOf } from "./zone.mjs";
import { eventSpans, recordSpans } from "./period/spans.mjs";
import { empty, family, indexes, preview, slice } from "./period/mark.mjs";
import { fields as kitFrontmatter } from "./context/fields.mjs";
import { fixed as checkKitFixed, kitFields } from "./context/kit.mjs";
import { typeOf as contextTypeOf } from "./context/write.mjs";

const sql = `
CREATE TABLE IF NOT EXISTS period (
  name TEXT PRIMARY KEY, state TEXT NOT NULL DEFAULT 'closed', start INTEGER NOT NULL, end INTEGER NOT NULL,
  part TEXT NOT NULL DEFAULT '"all"', zones TEXT, cut TEXT, cutId TEXT, op TEXT, writers TEXT, pending TEXT,
  keep TEXT, tasks INTEGER NOT NULL DEFAULT 0, sessions INTEGER NOT NULL DEFAULT 0, messages INTEGER NOT NULL DEFAULT 0,
  files INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0, base TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS period_pending ON period(state) WHERE state IN ('closing','reopening');
CREATE INDEX IF NOT EXISTS period_page ON period(end DESC,name);
CREATE TABLE IF NOT EXISTS period_job (
  cutId TEXT NOT NULL, op TEXT NOT NULL, writer TEXT NOT NULL, action TEXT NOT NULL, state TEXT NOT NULL,
  cursor TEXT, counts TEXT, PRIMARY KEY (cutId,op,writer)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS period_skip (
  op TEXT, writer TEXT, kind TEXT, id TEXT, PRIMARY KEY (op,writer,kind,id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS period_ack (
  cutId TEXT NOT NULL, op TEXT NOT NULL, writer TEXT NOT NULL, counts TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (cutId,op,writer)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS period_zone (
  name TEXT, zone TEXT, picked INTEGER, PRIMARY KEY (name,zone)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS chapter_scope AFTER INSERT ON period BEGIN
  INSERT INTO period_zone SELECT NEW.name,value,value IN (SELECT value FROM json_each(NEW.part))
    FROM json_each(NEW.zones);
END;
CREATE TRIGGER IF NOT EXISTS chapter_retire AFTER DELETE ON period BEGIN
  DELETE FROM span WHERE chapter=OLD.name;
  DELETE FROM period_zone WHERE name=OLD.name;
  DELETE FROM period_job WHERE cutId=OLD.cutId;
  DELETE FROM period_ack WHERE cutId=OLD.cutId;
END;`;

const privateFields = ["cut", "op", "cutId", "writers", "pending", "keep", "base", "zones", ...Object.keys(empty())];
const pending = "WHERE state IN ('closing','reopening')";
const here = hub => hub.ledger?.id ?? "here";
const list = x => [x ?? []].flat().flatMap(v => String(v).split(",")).map(v => v.trim()).filter(Boolean);
const group = hub => hub.ledger ?? hub.localLedger;
const number = hub => group(hub) ? group(hub).group + ":" + (group(hub).seq(group(hub).group) + 1) : "group:" + (hub.seq + 1);

export function periods(hub, view, { limit = 100, page = 1 } = {}) {
  const owner = view === true || view?.owner === true;
  if (!Number.isSafeInteger(Number(page)) || Number(page) < 1) throw fail("usage", "Choose a chapter page starting at 1.");
  const size = Math.min(200, Math.max(1, limit)), offset = (page - 1) * size;
  if (!Number.isSafeInteger(offset)) throw fail("usage", "Choose a smaller chapter page.");
  const rows = hub.tables.period.all("ORDER BY end DESC,name LIMIT ? OFFSET ?", size, offset);
  return rows.flatMap(({ zones, ...row }) => {
    if (owner) return [{ ...row, base: row.base ?? undefined }];
    const { name, state, start, end } = row;
    const parts = hub.tables.period_zone.all("WHERE name=?", name).filter(p =>
      "access" in hub || boundaryOf(hub, p.zone) === boundaryOf(hub, view?.zone));
    if (!parts.length) return [];
    const part = Array.isArray(row.part) || row.part == null ? parts.filter(p => p.picked).map(p => p.zone) : row.part;
    const visible = parts.map(p => p.zone);
    const counts = {};
    for (const [key, table] of Object.entries({ tasks: "task", sessions: "session", messages: "message", files: "artifact", tokens: "usage" })) {
      const total = key === "tokens" ? "coalesce(sum(input+output+read+write),0)" : "count(*)";
      counts[key] = hub.store.value(`SELECT ${total} FROM ${table}
        WHERE era=? AND zone IN (${visible.map(() => "?")})`, name, ...visible);
    }
    return [{ name, state, start, end, part, ...counts }];
  });
}

function groundZones(hub, row) {
  if (!row?.base) return [];
  if (row.part === "all") return [null];
  if (Array.isArray(row.part)) return row.part;
  const top = /^T\d+$/.test(row.part) && hub.tables.task.first("WHERE number = ?", Number(row.part.slice(1)));
  return [top?.zone ?? (row.zones?.length === 1 ? row.zones[0] : null)];
}

const groundPath = z => (z ?? "swarm") + ":/kit/instruction/ground.md";
const groundWhy = row => "chapter:" + row.cutId;
const ownsGround = (hub, z, writer) => !hub.ledger || (
  hub.ledger.writer("artifact", { zone: z ?? null }) ?? (z == null ? hub.live.helm?.lead() : hub.live.helm?.homeOf("zone/" + z) ?? hub.tables.zone.get(z)?.home)
) === writer;

function ground(hub, { words, base }, caller, scope) {
  if (base && (base.name !== "-" && !/\.(md|txt)$/i.test(base.name) || typeof base.text !== "string"))
    throw fail("usage", "the new ground must be a Markdown or text file");
  const text = words?.trim() || base?.text;
  if (!text) return null;
  if (/^(?:<{7}|>{7})(?: |$)/m.test(text))
    throw fail("content", "the text still holds a merge marker");
  const targets = groundZones(hub, { ...scope, base: text });
  const place = "/kit/instruction/ground.md";
  for (const z of targets) {
    const result = check(hub, { where: "kit", place: z ?? "*", zone: z, scope: boundaryOf(hub, z), from: caller, text });
    if (["refuse", "hold", "mask"].includes(result.action) || result.text !== text)
      throw fail("clash", `guard blocked --base ground input: ${result.say ?? "restricted content"}`);
    if (hub.modules.context) {
      const type = contextTypeOf(hub, "instruction", undefined, z ?? undefined);
      const parsed = kitFrontmatter(text, place);
      kitFields(type, { place }, parsed);
      checkKitFixed(hub, { zone: z, fold: place });
    }
  }
  return text;
}

async function writeGround(hub, row, writer, caller = local) {
  if (!row?.base || hub.closing || !hub.modules.context?.write) return;
  const actor = caller?.trust ? caller : { ...local, name: caller?.name ?? "user" };
  const why = groundWhy(row);
  for (const z of groundZones(hub, row)) {
    if (hub.closing || !ownsGround(hub, z, writer)) continue;
    const existing = hub.tables.artifact.first(
      "WHERE zone IS ? AND fold = '/kit/instruction/ground.md' AND era IS NULL AND gone IS NULL", z
    );
    if (existing && hub.store.value("SELECT 1 FROM version WHERE entry = ? AND why = ?", existing.id, why)) continue;
    try {
      await hub.modules.context.write(hub, {
        path: groundPath(z), type: "instruction", title: "Ground",
        text: row.base, base: existing?.version, why
      }, actor);
    } catch (err) {
      if (hub.closing && err?.code === "broken") return;
      throw err;
    }
  }
}

function authorize(hub, caller, order, reopening = false) {
  if (caller.role === "hub" || caller.role === "user" && caller.name === "user") return;
  const scope = access(hub, caller);
  const zones = reopening || order.part === "all" ? ["*", ...order.zones] : order.zones;
  if (!zones.every(z => allows(scope, "lead", z))) throw fail("right", "only a lead on the whole chapter can change it");
}

function selection(hub, args, caller) {
  const roots = [...new Set(list(args.zones ?? args.zone))], keep = list(args.keep), { request } = args;
  const ids = new Set();
  let part = roots.length ? roots : "all";
  if (request) {
    if (roots.length) throw fail("usage", "choose either zones or one request");
    const top = taskOf(hub, request);
    if (top.kind !== "request" || top.era) throw fail("state", `${request} is not a current request`);
    part = "T" + top.number;
    for (const row of family(hub.store, part, null)) if (row.zone) ids.add(row.zone);
  } else if (roots.length) {
    for (const id of roots) {
      zoneOf(hub, id);
      const boundary = boundaryOf(hub, id), { sql, values } = below("id", id);
      for (const z of hub.tables.zone.all("WHERE " + sql, ...values))
        if (boundaryOf(hub, z.id) === boundary) ids.add(z.id);
    }
  } else {
    for (const z of hub.tables.zone.all()) if (!boundaryOf(hub, z.id)) ids.add(z.id);
  }
  const zones = [...ids].sort();
  authorize(hub, caller, { zones, part });
  for (const id of keep) {
    if (/^T\d+$/.test(id) && !taskOf(hub, id).era) continue;
    if (/^A\d+$/.test(id) && hub.tables.artifact.get(Number(id.slice(1)))?.era === null) continue;
    throw fail("missing", `there is no current task or file ${id}`);
  }
  for (const active of hub.tables.period.all(pending)) {
    if (part === "all" || active.part === "all" || active.zones.some(z => ids.has(z)))
      throw fail("state", `chapter ${active.name} is already ${active.state} on an overlapping scope`);
  }
  return { part, zones, keep };
}

function openCount(hub, { part, zones, name }) {
  const condition = "era IS NULL AND state NOT IN ('done','dropped') AND kind NOT IN ('request','decision')";
  if (part === "all" || Array.isArray(part))
    return hub.store.value("SELECT coalesce(sum(work),0) FROM zone_total WHERE era='' AND zone IN (SELECT value FROM json_each(?))", JSON.stringify(zones));
  const ids = family(hub.store, part, name).map(t => t.id);
  return hub.tables.task.count(condition + " AND id IN (SELECT value FROM json_each(?))", JSON.stringify(ids));
}

function announce(hub, order, by, writer, counts = {}) {
  const { name, op, cutId, state } = order;
  const kind = state === "closing" ? "board.cut" : "board.join";
  hub.emit(writer ? kind + ".hub" : kind, { ref: "period/" + name, by, level: 1,
    data: { title: name, cutId, op, hub: writer ?? here(hub), counts } });
}

export function acknowledge(hub, name, op, writer, action, counts = {}) {
  return hub.tx(() => {
    const { period, period_job, period_ack } = hub.tables, row = period.get(name);
    if (!row || row.op !== op || !row.writers.includes(writer) || (row.state === "reopening") !== (action === "reopen"))
      return { ignored: true, state: row?.state ?? "missing" };
    if (!row.pending.includes(writer)) return { replay: true, state: row.state, pending: row.pending };
    const pending = row.pending.filter(w => w !== writer), done = !pending.length;
    if (!hub.ledger) period_ack.add({ cutId: row.cutId, op, writer, counts, at: hub.now() });
    const totals = empty();
    for (const k of Object.keys(totals)) totals[k] = row[k] + (counts[k] ?? 0);
    const state = !done ? row.state : action === "close" ? "closed" : "retired";
    if (state === "retired") {
      period.drop(name);
    } else {
      const job = period_job.first("WHERE cutId=? AND op=? AND writer=?", row.cutId, op, writer);
      const start = Math.min(row.start, job?.cursor.start ?? row.start);
      period.set(name, { state, pending, ...totals, start });
    }
    if (!hub.ledger) announce(hub, row, writer, writer, counts);
    if (done) {
      hub.count(state === "closed" ? "chapter.closed" : "chapter.reopened");
      hub.after(() => { hub.live.board?.clear(); hub.ledger?.scheduleTrim?.(); });
    }
    return { replay: false, state, pending, totals };
  });
}

function schedule(hub, row, writer) {
  hub.order("board.chapter", { key: JSON.stringify([row.cutId, row.op, writer]),
    data: { name: row.name, op: row.op, writer }, ref: "period/" + row.name });
}

function progress(hub, row, writer, enqueue = true) {
  const step = slice(hub, row, writer);
  if (!step.done) {
    if (enqueue) schedule(hub, row, writer);
    return step;
  }
  const action = row.state === "closing" ? "close" : "reopen";
  const counts = action === "close" ? step.counts : {};
  if (hub.ledger) {
    announce(hub, row, writer, writer, counts);
    return step;
  }
  const result = acknowledge(hub, row.name, row.op, writer, action, counts);
  return { done: true, name: row.name, action, collisions: step.counts.collisions, ...result };
}

export function resumePendingChapters(hub, writer = here(hub)) {
  return hub.tables.period.all(pending).filter(row => row.pending.includes(writer))
    .map(row => progress(hub, row, writer));
}

function submit(hub, row, caller, defer) {
  const closing = row.state === "closing";
  hub.tx(() => {
    if (closing) {
      hub.tables.period.add(row);
      if (!hub.ledger) recordSpans(hub, row);
    } else hub.tables.period.set(row.name, { state: row.state, op: row.op, pending: row.pending });
    announce(hub, row, caller.name);
  });
  if (defer || hub.ledger || !row.pending.includes(here(hub))) return;
  if (group(hub) && hub.store.inTransaction) schedule(hub, row, here(hub));
  else {
    if (closing && row.base) hub.after(() => writeGround(hub, row, here(hub), caller));
    return progress(hub, row, here(hub));
  }
}

export function cut(hub, args = {}, caller = local) {
  const name = args.name?.trim(), dry = args.dry ?? caller.dry ?? false;
  if (!name || typeof dry !== "boolean") throw fail("usage", "a chapter needs a name and a boolean dry flag");
  if (hub.tables.period.get(name)) throw fail("clash", `there is already a chapter ${name}`);
  const scope = selection(hub, args, caller), base = ground(hub, args, caller, scope);
  const localWriter = here(hub), start = hub.now(), cutId = number(hub);
  const writers = [...new Set(args.writers ?? hub.live.helm?.copies() ?? [localWriter])].sort();
  const cut = args.cut ?? group(hub)?.vector() ?? {};
  const row = { name, ...scope, start, end: start + 1, cutId, op: cutId, state: "closing", cut, writers, pending: writers, base };
  const open = openCount(hub, row), part = row.part;
  if (dry) {
    const counts = preview(hub, row);
    return { name, part, open, ...counts, dry,
      say: `preview chapter ${name}: ${counts.tasks} tasks, ${counts.sessions} sessions, ${counts.messages} messages, ${counts.files} files` };
  }
  submit(hub, row, caller, args.defer);
  const { state, pending, tasks, sessions, messages, files, tokens } = hub.tables.period.get(name);
  return { name, state, cutId, op: cutId, part, writers, pending, tasks, open, sessions, messages, files, tokens, dry };
}

export function reopen(hub, { name, defer }, caller = local) {
  name = name?.trim();
  const row = name && hub.tables.period.get(name);
  if (!row) throw fail("missing", `there is no chapter ${name}`);
  authorize(hub, caller, row, true);
  if (row.state === "closing") throw fail("state", `chapter ${name} is still closing`);
  const op = row.state === "reopening" ? row.op : "reopen:" + number(hub);
  const result = row.state === "reopening" ? null :
    submit(hub, { ...row, state: "reopening", op, pending: row.writers }, caller, defer);
  const after = hub.tables.period.get(name);
  return { name, op, state: after?.state ?? "retired", pending: after?.pending ?? [], collisions: result?.collisions ?? [],
    say: after ? `${name} is reopening (waiting on ${after.pending.join(", ")})` : `${name} is back in the present` };
}

const receiveOrder = {
  at: () => "each",
  run(hub, { ref, origin, data }) {
    if (!hub.ledger || origin !== hub.ledger.group) return;
    const row = hub.tables.period.get(ref.slice(7));
    if (row?.op !== data.op) return;
    if (row.state === "closing") recordSpans(hub, row);
    if (row.pending.includes(here(hub))) schedule(hub, row, here(hub));
  }
};

const receiveAck = {
  at: () => "each",
  run(hub, { ref, origin, data: { op, cutId, hub: writer, counts } }) {
    if (!hub.ledger || origin !== writer) return;
    const row = hub.tables.period.get(ref.slice(7));
    if (row?.op !== op || row.cutId !== cutId || !row.pending.includes(writer)) return;
    hub.store.run("INSERT OR IGNORE INTO period_ack VALUES(?,?,?,?,?)", cutId, op, writer, JSON.stringify(counts), hub.now());
    confirm(hub, row, writer);
  }
};

function confirm(hub, { name, op }, writer) {
  if (hub.live.helm.lead() === here(hub))
    hub.order("board.confirm", { key: JSON.stringify([op, writer]), data: { name, op, writer } });
}

function onStart(hub) {
  hub.store.exec(indexes);
  if (!hub.ledger) return resumePendingChapters(hub);
  for (const row of hub.tables.period.all(pending)) {
    for (const writer of row.pending) {
      if (hub.tables.period_ack.first("WHERE cutId=? AND op=? AND writer=?", row.cutId, row.op, writer))
        confirm(hub, row, writer);
      else if (writer === here(hub)) schedule(hub, row, writer);
    }
  }
}

export const chapterBoard = {
  sql, cut, reopen, eventSpans,
  tables: {
    period: {
      key: "name", writer: "group", json: ["zones", "part", "cut", "keep", "pending", "writers"],
      sees: "EXISTS (SELECT 1 FROM period_zone p WHERE p.name=period.name)",
      hides: { ...Object.fromEntries(privateFields.map(k => [k, "never"])),
        part: "json_type(part)='text' AND (json_extract(part,'$')='all' OR EXISTS (SELECT 1 FROM task WHERE number=substr(json_extract(part,'$'),2)))" }
    },
    period_zone: { key: "name", sees: "zone" },
    span: { key: "chapter", sees: `zone IN (SELECT zone FROM reach)
      OR (zone='' AND chapter IN (SELECT name FROM period_zone))
      OR (zone LIKE 'task/%' AND substr(zone,6) IN (SELECT id FROM task))` },
    period_job: { key: "cutId", json: ["cursor", "counts"] },
    period_ack: { key: "cutId", json: ["counts"] }
  },
  events: Object.fromEntries(["board.cut", "board.cut.hub", "board.join", "board.join.hub"].map(k => [k, { keep: "ever" }])),
  start: onStart,
  on: { "board.cut": receiveOrder, "board.join": receiveOrder, "board.cut.hub": receiveAck, "board.join.hub": receiveAck },
  jobs: {
    "board.confirm": {
      died: "repeat",
      async run(hub, { data: { name, op, writer } }) {
        const row = hub.tables.period.get(name);
        if (row?.op !== op || !row.pending.includes(writer) || hub.live.helm.lead() !== here(hub)) return;
        const { counts } = hub.tables.period_ack.first("WHERE cutId=? AND op=? AND writer=?", row.cutId, op, writer);
        const action = row.state === "closing" ? "close" : "reopen";
        await hub.live.helm.propose(() => acknowledge(hub, name, op, writer, action, counts));
      }
    },
    "board.chapter": {
      died: "repeat", most: 1,
      async run(hub, { data: { name, op, writer } }, signal) {
        const first = hub.tables.period.get(name);
        if (first?.op === op && first.state === "closing" && first.base) await writeGround(hub, first, writer);
        while (!signal.aborted) {
          const row = hub.tables.period.get(name);
          if (row?.op !== op || !row.pending.includes(writer) || progress(hub, row, writer, false).done) return;
          await scheduler.yield();
        }
        signal.throwIfAborted();
      }
    }
  }
};

export const chapters = {
  "chapter.close": {
    right: "lead", at: "lead", may: "lead", undo: "chapter.reopen", place: ({ zone, request }) => zone ?? (request ? undefined : "*"),
    say: "close finished work and its history; preview with --dry, carry entries with --keep",
    about: { request: "Close this request and its tasks into the chapter", keep: "Entries or tasks to carry into the new chapter", base: "Local Markdown summary file for the new chapter" },
    args: "<name:text...> --zone:zone, --request:task --keep, --base:local",
    eg: ["swarm chapter close \"First release\" --zone core --keep A31"],
    run: cut
  },
  "chapter.reopen": {
    right: "lead", at: "lead", may: "lead", place: "*",
    say: "restore a chapter without overwriting entries created since it closed",
    args: "<name:text...>",
    eg: ["swarm chapter reopen \"First release\""],
    run: reopen
  }
};
