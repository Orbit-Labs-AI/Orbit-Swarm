/** One full-text index covers tasks, messages, files and sessions. Exact references bypass ranking. */
import { pageSize, scope, zoneFilter } from "./view.mjs";
import { short } from "../core/text.mjs";
import { rendered } from "./message/send.mjs";
import { bodyOf, query } from "./context/views.mjs";
import { outline, address } from "./context/version.mjs";
import { resolve, version } from "./context/read.mjs";

const IDEOGRAPH = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;
/** SQLite splits at spaces. Chinese has none, so each character stands alone, and a word is a phrase of them. */
const spaced = text => text.replace(IDEOGRAPH, " $& ");

export function question(words) {
  const parts = words.toLowerCase().match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]+|[\p{L}\p{N}_]+/gu) ?? [];
  return parts.map((part, i) => `"${spaced(part).trim().replace(/\s+/g, " ")}"${i === parts.length - 1 && !IDEOGRAPH.test(part) ? "*" : ""}`).join(" AND ");
}

/** What is indexed of each kind. TITLE holds all by which somebody may look for it, NAME is what a person calls it. */
const sources = {
  task: ["id", t => ({ at: t.changed, title: `T${t.number} ${t.title ?? ""} ${t.id}`, name: t.title, zh: t.zh, privateName: !t.zh && t.spec?.zh,
    body: [t.why, t.spec?.note, t.spec?.words, ...(t.spec?.done ?? [])].filter(Boolean).join("\n") })],
  message: ["id", m => ({ at: m.at, title: `#${m.id} ${m.sender}`, body: rendered(m) ?? "" })],
  session: ["name", s => ({ at: s.since, title: `${s.name} ${s.title ?? ""}`, body: [s.role, s.model, s.task, s.note].filter(Boolean).join(" ") })],
  artifact: ["id", (a, hub) => ({ at: a.at, title: `A${a.id} ${a.title ?? ""} ${a.name ?? ""} ${a.place ?? ""}`, name: a.title ?? a.name ?? a.place?.split("/").at(-1),
    body: bodyOf(hub, a) ?? "", version: a.version, type: a.kind, stale: a.stale })]
};
const live = {
  task: "NOT coalesce(s.held,0)",
  session: "NOT coalesce(s.held,0)",
  message: "NOT coalesce(s.held,0) AND coalesce(s.state,'') NOT IN ('held','dropped','planned')",
  artifact: "NOT coalesce(s.held,0) AND s.gone IS NULL AND s.version IS NOT 0 AND s.version IS found.version"
};
const visible = "CASE found.kind " + Object.entries(sources).map(([kind, [key]]) =>
  `WHEN '${kind}' THEN EXISTS (SELECT 1 FROM ${kind} s WHERE s.${key}=substr(found.ref,${kind.length + 2}) AND ${live[kind]})`).join(" ") + " END";

function source(hub, ref) {
  const i = ref.indexOf("/"), kind = ref.slice(0, i), name = ref.slice(i + 1);
  const spec = sources[kind], table = hub.tables[kind];
  if (!spec || !table) return;
  const row = table.get(["message", "artifact"].includes(kind) ? +name : name);
  if (!row || row.held || kind === "message" && ["held","dropped","planned"].includes(row.state)
      || kind === "artifact" && (row.gone || row.version === 0)) return;
  for (const k of Object.keys(table.hides ?? {})) delete row[k];
  return { ...spec[1](row, hub), kind, zone: row.zone, machine: row.machine, era: row.era, digest: row.digest };
}
function sections(text) {
  const parts = outline(text), lines = text.split("\n");
  if (!parts.length || parts[0].line > 1) parts.unshift({ name: "", line: 1 });
  return parts.map(({ name: part, line }, i) => ({ part, line, text: lines.slice(line - 1, (parts[i + 1]?.line ?? lines.length + 1) - 1).join("\n") }));
}
export function invalidate(hub, ref) {
  hub.store.run("DELETE FROM words WHERE rowid IN (SELECT id FROM found WHERE ref=?)", ref);
  hub.store.run("DELETE FROM found WHERE ref=?", ref);
}
function insert(hub, ref, item) {
  const { zone, at, machine, era, kind, version, type } = item;
  const text = item.body.slice(0, type === "run" ? 2000 : kind === "artifact" ? 1024 ** 2 : 6000);
  const parts = kind === "artifact" ? sections(text) : [{ part: "", line: 1, text }];
  // Line zero is a separate posting for the private translated name, never part of a reader window.
  if (item.privateName) parts.push({ part: "", line: 0, text: item.privateName });
  for (const part of parts) {
    const row = hub.store.run(`INSERT INTO found(ref,kind,zone,at,machine,era,part,line,version,type) VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ref, kind, zone, at, machine, era, part.part, part.line, version ?? null, type ?? null).lastInsertRowid;
    hub.store.run("INSERT INTO words(rowid,title,body) VALUES(?,?,?)", row,
      part.line ? spaced([item.title, item.zh, part.part].filter(Boolean).join(" ")) : "", spaced(part.text));
  }
}
export function index(hub, ref) {
  if (!Object.hasOwn(sources, ref.split("/")[0])) return;
  invalidate(hub, ref);
  const item = source(hub, ref);
  if (!item) return;
  if (item.kind === "artifact" && item.version && item.digest && hub.objects.info(item.digest)?.form >= 2 &&
      !version(hub, Number(ref.slice(9)), item.version)?.binary) {
    return hub.objects.get(item.digest).then(data => {
      if (hub.closing) return;
      const current = source(hub, ref);
      if (current?.version !== item.version || current.digest !== item.digest) return;
      hub.store.tx(() => {
        invalidate(hub, ref);
        insert(hub, ref, { ...current, body: data.toString() });
      });
    });
  }
  insert(hub, ref, item);
}
function around(text, words, most = 170) {
  const line = text.replace(/\s+/g, " "), low = line.toLowerCase(), first = words.toLowerCase().split(/\s+/).map(w => low.indexOf(w)).filter(i => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  const from = Math.max(0, first - 50);
  return (from ? "…" : "") + short(line.slice(from), most);
}


const sql = `CREATE TABLE IF NOT EXISTS found (id INTEGER PRIMARY KEY, ref TEXT NOT NULL, kind TEXT NOT NULL, zone TEXT, at INTEGER,
  machine TEXT NOT NULL DEFAULT 'here', era TEXT, part TEXT NOT NULL DEFAULT '', line INTEGER NOT NULL DEFAULT 1, version INTEGER, type TEXT, UNIQUE(ref,line));
  CREATE INDEX IF NOT EXISTS found_era ON found(era,kind);
  CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(title,body,content='',contentless_delete=1,tokenize="unicode61 remove_diacritics 2");`;

function lookup(hub, args, view) {
  const { q = "", limit = 40, of } = args, words = String(q).trim().slice(0, 200);
  const exact = /^([T#A])(\d+)$/i.exec(words), found = [];
  if (exact) {
    const [, sign, n] = exact, id = sign.toUpperCase() === "T" ? hub.store.value("SELECT id FROM task WHERE number=?", +n) : n;
    if (id) found.push({ ref: { "#": "message", A: "artifact", T: "task" }[sign.toUpperCase()] + "/" + id });
  } else if (/^(?:[\w.-]+:)?\//.test(words) && (view.caller || hub.access || view.name)) {
    const caller = hub.access?.caller ?? view.caller ?? view;
    const a = resolve(hub, caller, address(words, caller.zone));
    if (a) found.push({ ref: "artifact/" + a.id });
  }
  const asked = question(words), max = pageSize(limit, 40, 100);
  const kind = ({ file: "artifact", agent: "session" })[of] ?? of ?? args.kind;
  if (asked) {
    const { where, values, and } = scope("search", { ...args, kind }, view);
    if (!hub.owner || !view.owner) and("line>0");
    if (args.before) and("at<?", +args.before);
    if (args.type) and("type=?", args.type);
    const rows = hub.store.all(`SELECT found.ref,found.line,found.part,found.version FROM words JOIN found ON found.id=words.rowid
      WHERE words MATCH ? AND ${where.join(" AND ")} AND ${visible}
      ORDER BY EXISTS(SELECT 1 FROM artifact a WHERE a.id=substr(found.ref,10) AND found.kind='artifact' AND a.stale IS NOT NULL),
        rank,found.at DESC,found.id LIMIT ?`, asked, ...values, max);
    for (const row of rows) if (!found[0] || found[0].line || found[0].ref !== row.ref) found.push(row);
  }
  const zone = zoneFilter(hub, args.zone);
  return found.flatMap(({ ref, part, line, version }) => {
    const item = source(hub, ref);
    if (!item || kind && item.kind !== kind || (args.current || view.name && view.name !== view.person) && item.era !== (args.period || null)) return [];
    if (!zone(item.zone) || args.outside && item.zone && hub.tables.zone.get(item.zone)?.isolated) return [];
    const text = line && item.kind === "artifact" ? sections(item.body).find(p => p.line === line)?.text : item.body;
    return [{ ref, kind: item.kind, machine: item.machine, at: item.at, zone: item.zone ?? undefined, title: item.title.trim(), name: item.name ?? undefined,
      zh: item.zh ?? (hub.owner && view.owner ? item.privateName || undefined : undefined), version: version ?? item.version, line, part, passage: around(text || part || "", words) }];
  }).slice(0, max);
}
export const search = {
  name: "search", skill: "swarm-context", needs: ["context"], sql,
  tables: { found: { sees: "line>0 AND " + visible }, words: { key: "rowid", sees: "rowid IN (SELECT id FROM found)" } },
  reads: { search: {
    command: "find", right: "see",
    words: rows => rows.map(r => [r.ref, r.part || r.title, r.passage].filter(Boolean).join("  ")).join("\n") || "No matching entries or messages.",
    say: "find tasks, messages, files and sessions by their words or number",
    args: "<words:text...> FILTERS --of:(file,task,message,agent)", eg: ["swarm find parser --of file"],
    query({ q, ...args }) {
      if (q != null && args.words != null) throw new Error("give one search phrase");
      return query({ ...args, words: q ?? args.words });
    },
    run: (hub, args, view) => lookup(hub, { ...args, q: args.words, from: args.since, to: args.until, before: args.page }, view)
  } },
  start(hub) {
    hub.listen(({ refs }) => {
      if (!refs.size) return;
      const jobs = [];
      hub.store.tx(() => { for (const ref of refs) {
        const job = index(hub, ref);
        if (job) jobs.push(job);
      } });
      if (jobs.length) return Promise.all(jobs);
    });
  }
};
