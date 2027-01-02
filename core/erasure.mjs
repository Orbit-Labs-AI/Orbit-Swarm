import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { decode } from "./object.mjs";
import { digestReferences } from "./object-sweep.mjs";
import { HEX64 } from "./snapshot.mjs";
import { hash } from "node:crypto";

export const emptyDigest = hash("sha256", "", "hex");
const columns = {
  message: ["text", "result", "data", "plan", "files", "returned"],
  artifact: ["title", "body", "name", "data", "why", "url", "path"],
  task: ["title", "zh", "spec", "proof", "why", "back", "lacks"],
  session: ["title", "note", "step", "why", "facts", "noted", "told", "reported", "ask"],
  trouble: ["title", "cause", "what", "effect", "next", "how", "remedy", "patch", "fixed", "report", "log", "why"],
  notice: ["title", "why", "body", "detail", "data", "answers", "trail"],
  hold: ["words", "why", "say", "zh", "remark", "sources", "waiting", "wake", "state"],
  quarantine: ["why"], prefer: ["when", "why", "offer", "until"],
  alert: ["why", "rule", "tell", "armed", "gone"], standing: ["why", "match", "answer", "may", "deputy", "until"],
  repo_copy: ["digest"],
  zone: ["title", "zh", "about", "goal", "why"],
  post: ["asks", "request", "why"],
  run: ["command", "label", "log", "about", "input", "why", "facts", "kept", "holds"],
  proof: ["subject", "input", "sheet", "asked", "facts", "lacked", "planted"],
  verdict: ["input", "change", "why", "outcome", "facts", "text", "saw"],
  checks: ["command", "reader", "source", "rule", "needs", "covers", "reads", "code", "keep", "pending", "incidents", "faults", "history", "reason", "state", "next", "until"],
  branch: ["conflict"], landing_item: ["files", "why"],
  landing: ["journal", "files", "why", "bundle", "landed_bundle", "notes_digest", "compensation"],
  issue: ["title", "url", "body_digest"], pull: ["title", "url", "checks"], pull_review: ["body_digest"]
};
export const zoneContents = Object.keys(columns).filter(kind => kind !== "zone");
const compound = { quarantine: ["who", "hub", "at"], post: ["session", "zone", "role"], branch: ["repo", "name"], landing_item: ["landing", "seq"] };
const blanks = {
  hold: { state: "refused" }, quarantine: { why: "" }, prefer: { when: "false", why: "", offer: "", until: 0 },
  alert: { rule: "", tell: [], armed: 0, gone: 0 }, standing: { until: 0 },
  zone: { title: "" }, issue: { title: "", url: "" }, pull: { title: "", url: "" },
  checks: { command: "", state: "off", needs: [] }, proof: { subject: {}, sheet: { private: true } }
};
function keyOf(kind, field = name => name) {
  const keys = compound[kind];
  if (keys) return "json_array(" + keys.map(field).join(",") + ")";
  return field(kind === "session" ? "name" : "id");
}

export function targetOf(ref) {
  const canonical = ref.replace(/^A(\d+)$/, "artifact/$1").replace(/^(T\d+)$/, "task/$1").replace(/^file\//, "artifact/");
  const at = canonical.indexOf("/"), kind = canonical.slice(0, at), raw = canonical.slice(at + 1);
  if (!Object.hasOwn(columns, kind) || at < 1 || !raw) throw Error("invalid erasure reference");
  const version = kind === "artifact" && /@(\d+)$/.exec(raw);
  const id = kind === "artifact" ? Number(raw.split("@")[0].replace(/^A/, ""))
    : ["notice", "message", "trouble", "run", "proof", "verdict", "checks", "landing", "hold", "alert", "standing", "prefer"].includes(kind) ? Number(raw) : raw;
  if (!id || typeof id === "number" && !Number.isSafeInteger(id)) throw Error("invalid erasure identifier");
  return { kind, id, key: keyOf(kind), version: version ? Number(version[1]) : null,
    base: kind + "/" + id, ref: kind + "/" + id + (version ? version[0] : "") };
}

export function clearRow(db, { target: { kind, key, id }, row }, extra = {}, table = kind) {
  if (kind === "repo_copy") return db.run("DELETE FROM repo_copy WHERE id=?", id).changes;
  const values = columns[kind].filter(name => Object.hasOwn(row, name) && !Object.hasOwn(extra, name)).map(name => [name, blanks[kind]?.[name] ?? null]);
  const entries = [...values, ...Object.entries(extra).filter(([name]) => Object.hasOwn(row, name))];
  if (!entries.length) return 0;
  const assignments = entries.map(([name]) => '"' + name + '"=?').join(",");
  const args = entries.map(([, value]) => value && typeof value === "object" ? JSON.stringify(value) : value);
  return db.run("UPDATE " + table + " SET " + assignments + " WHERE " + key + "=?", ...args, id).changes;
}

function textValues(value, words) {
  if (typeof value === "string" && value) {
    if (/^["{[]/.test(value)) {
      if (value.startsWith('"')) words.add(value);
      try { return textValues(JSON.parse(value), words); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    }
    words.add(value);
  } else if (value && typeof value === "object") for (const item of Object.values(value)) textValues(item, words);
}

export function erasureScope(db, ref, tables) {
  const target = targetOf(ref);
  const { kind, key, id, base, version } = target;
  tables ??= new Set(db.all("SELECT name FROM sqlite_schema WHERE type='table'").map(row => row.name));
  const row = tables.has(kind) && db.get("SELECT * FROM " + kind + " WHERE " + key + "=?", id);
  const words = new Set();
  const privateRow = tables.has("local_" + kind) && db.get("SELECT * FROM local_" + kind + " WHERE " + key + "=?", id);
  if (privateRow) for (const name of columns[kind]) textValues(privateRow[name], words);
  if (row && (!version || row.version === version)) for (const name of columns[kind]) textValues(row[name], words);
  const match = version ? [base, version] : [base];
  const eventWhere = version ? "ref=? AND data->>'version'=?" : "ref=?";
  const indexWhere = version ? "ref=? AND version=?" : "ref=?";
  if (kind === "artifact" && tables.has("version")) {
    for (const v of db.all("SELECT why,said,data,digest,binary FROM version WHERE entry=? AND (? IS NULL OR n=?)", id, version, version)) {
      textValues([v.why, v.said, v.data], words);
      if (!v.digest || v.binary || !tables.has("object")) continue;
      const object = db.get("SELECT form,bytes,body FROM object WHERE digest=? AND form<2", v.digest);
      if (object) words.add(decode(object, v.digest).toString("utf8"));
    }
  }
  const events = tables.has("event") ? db.all("SELECT text,data,detail FROM event WHERE " + eventWhere, ...match) : [];
  for (const event of events) textValues(event, words);
  let translations = 0;
  if (tables.has("translation")) for (const s of words)
    translations += db.get("SELECT count(*) AS n FROM translation WHERE text=?", s).n;
  const indexed = tables.has("found") && db.get("SELECT 1 FROM found WHERE " + indexWhere, ...match);
  return { target, row, privateRow, tables, words, match, eventWhere, indexWhere, locations: { events: events.length, translations, indexed: !!indexed } };
}

export function scrubCopies(db, { target, row, privateRow, tables, words, match, eventWhere, indexWhere }, digests = []) {
  const { kind, id, key, base, version } = target;
  if (privateRow) clearRow(db, { target, row: privateRow }, {}, "local_" + kind);
  if (tables.has("event")) db.run("UPDATE event SET text=NULL, detail=NULL, data=NULL WHERE kind IS NOT 'member.erased' AND " + eventWhere, ...match);
  if (tables.has("history_entry")) {
    db.run("UPDATE history_entry SET payload=NULL,evidence=NULL WHERE " + indexWhere, ...match);
    if (kind === "session" || kind === "task") {
      const subject = kind === "session" ? "actor" : "task";
      db.run("UPDATE history_entry SET payload=NULL,evidence=NULL WHERE " + subject + "=?", id);
      if (kind === "session" && tables.has("history_outbox")) {
        db.run("DELETE FROM history_outbox WHERE actor=?", id);
        db.run("DELETE FROM history_remote WHERE actor=?", id);
      }
    }
  }
  if (tables.has("found")) {
    if (tables.has("words")) {
      const deleted = db.run("DELETE FROM words WHERE rowid IN (SELECT id FROM found WHERE " + indexWhere + ")", ...match);
      if (deleted.changes) db.run("INSERT INTO words(words) VALUES('optimize')");
    }
    db.run("DELETE FROM found WHERE " + indexWhere, ...match);
  }
  if (tables.has("aside")) {
    if (!version || row?.version === version) {
      const fields = compound[kind], ids = fields && JSON.parse(id);
      const identity = fields ? Object.fromEntries(fields.map((field, i) => [field, ids[i]])) : { [key]: id };
      db.run("DELETE FROM aside WHERE tbl=? AND key IN (?,?)", kind, String(id), JSON.stringify(identity));
    }
    if (kind === "artifact") db.run("DELETE FROM aside WHERE tbl='version' AND json_valid(key) AND json_extract(key,'$.entry')=? AND (? IS NULL OR json_extract(key,'$.n')=?)", id, version, version);
  }
  if (tables.has("translation")) for (const text of words) db.run("DELETE FROM translation WHERE text=?", text);
  const copies = { task: ["point"], session: ["spoken", "session_body", "ask"], trouble: ["report_preview", "report_delivery"] };
  const field = kind === "task" ? "request" : kind;
  for (const table of copies[kind] ?? []) if (tables.has(table)) db.run("DELETE FROM " + table + " WHERE " + field + "=?", id);
  if (kind === "session" && tables.has("shift"))
    db.run("UPDATE shift SET request=NULL,outbox=NULL,report=NULL,why=NULL,seen=NULL,wire=NULL,kit=NULL WHERE session=?", id);
  const needles = [...new Set([target.ref, ...digests, ...[...words].filter(s => s.length >= 8)])].map(s => JSON.stringify(s));
  const has = column => `EXISTS (SELECT 1 FROM json_each(?) WHERE instr(${column}, value)>0)`;
  const values = JSON.stringify(needles);
  if (tables.has("answer")) db.run("UPDATE answer SET body=NULL WHERE body IS NOT NULL AND " + has("body"), values);
  const addresses = JSON.stringify([JSON.stringify(target.ref)]);
  if (tables.has("outbox")) {
    db.run("DELETE FROM outbox WHERE " + has("args") + " OR " + has("answer"), addresses, addresses);
    if (kind === "session") db.run("DELETE FROM outbox WHERE who=? AND verb='history.publish'", id);
    if (kind === "task") db.run(`DELETE FROM outbox WHERE verb='history.publish'
      AND coalesce(args->>'$.args.args.task',args->>'$.args.words[0]')=?`, id);
  }
  if (tables.has("shelf") && (!version || row?.version === version)) db.run("DELETE FROM shelf WHERE ref=? OR " + has("row"), base, addresses);
  const identity = keyOf(kind, name => `json_extract(r.value,'$[2].${name}')`);
  const related = `EXISTS (SELECT 1 FROM json_each(body,'$.rows') r WHERE
    (r.value->>0=? AND ${identity}=? AND (? IS NULL OR json_extract(r.value,'$[3].version')=?))
    OR (r.value->>0='history_entry' AND (
      (r.value->>'$[3].ref'=? AND (? IS NULL OR r.value->>'$[3].version'=?))
      OR (?='session' AND r.value->>'$[3].actor'=?)
      OR (?='task' AND r.value->>'$[3].task'=?)))
    OR (?='task' AND r.value->>0='point' AND r.value->>'$[2].request'=?)
    OR (?='artifact' AND r.value->>0='version' AND json_extract(r.value,'$[2].entry')=? AND (? IS NULL OR json_extract(r.value,'$[2].n')=?)))
    OR EXISTS (SELECT 1 FROM json_each(body,'$.events') e WHERE e.value->>'ref'=? AND (? IS NULL OR e.value->>'$.data.version'=?))
    OR ${has("body")}`;
  const args = [kind, id, version, version, base, version, version, kind, id, kind, id,
    kind, id, kind, id, version, version, base, version, version, addresses];
  if (tables.has("ledger")) {
    const filter = " WHERE wiped IS NULL AND (" + related + ")";
    for (const call of db.all("SELECT body->>'$.call.answer.object' AS digest, name, n FROM ledger" + filter +
        " AND json_extract(body,'$.call.answer.object') IS NOT NULL", ...args)) {
      digests.push(call.digest);
      if (tables.has("answer")) db.run("UPDATE answer SET body=NULL WHERE place->>0=? AND place->>1=?", call.name, call.n);
    }
    db.run("UPDATE ledger SET body='{}', wiped=1" + filter, ...args);
  }
  if (tables.has("stray")) db.run("DELETE FROM stray WHERE " + related, ...args);
}


export function expectWipes(hub, frontier) {
  if (!hub.tables.wipe_need) return;
  for (const [writer, seq] of Object.entries(frontier ?? {})) {
    if (!Number.isSafeInteger(seq) || seq < 1) throw Error("invalid erasure position");
    hub.store.run(`INSERT INTO wipe_need VALUES(?,?) ON CONFLICT(hub) DO UPDATE SET seq=excluded.seq
      WHERE seq<excluded.seq`, writer, seq);
  }
  hub.live.pendingWipes = !!hub.store.value(`SELECT 1 FROM wipe_need n
    WHERE NOT EXISTS (SELECT 1 FROM wipe w WHERE w.hub=n.hub AND w.seq>=n.seq) LIMIT 1`);
}

export function incomingWipes(hub, line) {
  if (!hub.tables.wipe || !line.rows) return;
  let applied = false;
  for (const [name, op, key, fields] of line.rows) {
    if (name !== "wipe" || op !== "add" || hub.tables.wipe.get(key.id)) continue;
    const scope = erasureScope(hub.store, fields.ref);
    if (!line.snapshot && scope.row && hub.ledger.writer(scope.target.kind, scope.row, line.seen) !== line.from)
      throw Error("only the current writer can erase this item");
    scrubCopies(hub.store, scope, typeof fields.digests === "string" ? JSON.parse(fields.digests) : fields.digests);
    applied = true;
  }
  if (applied) {
    hub.live.erasure = (hub.live.erasure ?? 0) + 1;
    hub.after(() => hub.modules.human.resumeWipes(hub));
  }
}

export function readErasureJournal(file) {
  if (!file || !fs.existsSync(file)) return [];
  return parseErasureJournal(fs.readFileSync(file, "utf8"));
}

export function parseErasureJournal(text) {
  return text.split("\n").filter(s => s.trim()).map(line => JSON.parse(line));
}

export function formatErasureJournal(entries) {
  return entries.map(({ ref, digests = [], at = 0, seq = 0 }) =>
    JSON.stringify({ ref, digests, at, seq }) + "\n").join("");
}

// Only the private copy is changed. References to a shared digest outlive any one erased entry.
export function applyErasuresToCopy(dbFile, objectsDir, entries = []) {
  const result = { applied: 0, unlinked: 0, preservedShared: 0 };
  if (!entries.length) return result;
  using db = new DatabaseSync(dbFile);
  const removed = new Set();
  const store = Object.fromEntries(["run","get","all"].map(op => [op, (sql, ...args) => {
    using stmt = db.prepare(sql);
    return stmt[op](...args);
  }]));
  const tables = new Set(db.prepare("SELECT name FROM pragma_table_list WHERE schema='main'").all().map(r => r.name));
  db.exec("PRAGMA secure_delete=ON; BEGIN IMMEDIATE");
  for (const { ref, digests = [], at = 0 } of entries) {
    const scope = erasureScope(store, ref, tables);
    const { kind, id, version } = scope.target;
    scrubCopies(store, scope, digests);
    if (kind === "artifact" && tables.has("version"))
      store.run("DELETE FROM version WHERE entry=? AND (? IS NULL OR n=?)", id, version, version);
    if (tables.has(kind) && (!version || scope.row?.version === version)) {
      if (kind === "artifact" && version) {
        result.applied += clearRow(store, scope, { version: 0, gone: at, digest: null, bytes: null });
      } else if (kind === "message" && scope.row) {
        result.applied += clearRow(store, scope, { flag: null, wake: null, closed: at || 0, state: "dropped", plan: { why: "erased", erased: true } });
        if (tables.has("unread")) store.run("DELETE FROM unread WHERE message=?", id);
      } else if (["artifact", "task", "notice"].includes(kind)) {
        result.applied += store.run("DELETE FROM " + kind + " WHERE id=?", id).changes;
      } else if (scope.row) result.applied += clearRow(store, scope);
    }
    for (const digest of digests) if (HEX64.test(digest) && digest !== emptyDigest) removed.add(digest);
  }
  // The hub indexes each declared digest column, including those of installed extensions.
  const columns = store.all("SELECT substr(name,8) AS ref FROM sqlite_schema WHERE type='index' AND name GLOB 'digest *'").map(r => r.ref);
  if (tables.has("artifact")) columns.push("artifact.digest");
  const live = digestReferences(columns, tables.has("ledger"));
  const parts = tables.has("part") ? " UNION ALL SELECT whole FROM part WHERE digest=?" : "";
  using shared = db.prepare("SELECT 1 FROM (SELECT ? AS digest" + parts + ") o WHERE " + live + " LIMIT 1");
  for (const digest of removed) {
    if (parts ? shared.get(digest, digest) : shared.get(digest)) {
      result.preservedShared++;
      continue;
    }
    if (tables.has("object")) db.prepare("DELETE FROM object WHERE digest=?").run(digest);
    if (tables.has("part")) db.prepare("DELETE FROM part WHERE whole=? OR digest=?").run(digest, digest);
    if (tables.has("pin")) db.prepare("DELETE FROM pin WHERE digest=?").run(digest);
    if (!objectsDir) continue;
    const file = path.join(objectsDir, digest.slice(0, 2), digest);
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
      result.unlinked++;
    }
  }
  db.exec("COMMIT");
  return result;
}
