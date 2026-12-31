import { pageSize, scope } from "../view.mjs";
import { get as typeGet, list as typeList } from "../type.mjs";
import { register } from "./fields.mjs";
import { fail, page as paginate, rowLimit } from "../../core/answer.mjs";
import { short, span } from "../../core/text.mjs";
import { local, placeOf } from "../../core/rights.mjs";
import { absent, isGuest, kindMatchSql, may, resolve, scrubGuestText, version, where, open } from "./read.mjs";
import { mark, programFile, readRelay } from "./read.mjs";
import { address, fold, outline } from "./version.mjs";

const proseKinds = new Set(["report", "brief", "handover", "doc", "plan", "verdict"]);
export function leadOf(text, kind) {
  if (!text || !proseKinds.has(kind)) return;
  const start = text.slice(0, 12000);
  if (kind === "verdict") {
    const problem = /"problem"\s*:\s*("(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*")/.exec(start);
    if (problem) return short(JSON.parse(problem[1]), 400);
  }
  let body = start.replace(/^---\r?\n[^]*?\n---\r?\n/, "").replace(/```[^]*?(?:```|$)/g, "");
  if (kind === "plan") {
    const lines = body.split(/\r?\n/).map(l => l.trim());
    const h1 = lines.find(l => /^#\s+\S/.test(l))?.replace(/^#\s+/, "");
    const h3 = lines.find(l => /^#{3,4}\s+\S/.test(l))?.replace(/^#{3,4}\s+(?:[\w-]+\s*:\s*)?/, "");
    const why = lines.find(l => /^why\s*:\s*\S/i.test(l))?.replace(/^why\s*:\s*/i, "");
    const chosen = [h1, h3, why].find(s => s && !/^plan$/i.test(s));
    if (chosen) return short(chosen, 400);
  }
  if (kind === "brief") body = body.split(/(?:\*{0,2}Your piece[.:]?\*{0,2}|你的任务[：。]?)/i).at(-1);
  if (/^\s*[{[]/.test(body)) return;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(?:#|>|[|{[]|[-+*]\s|\d+[.)]\s|Read .*first:|Round dev\.|(?:git|swarm|node|npm) )/i.test(line)) continue;
    const words = line.trim().replace(/^\**(?:result|summary|outcome|结果|结论)\**(?:\s*[:：—.-]\**\s*|$)/i, "");
    if (/^(?:[\w-]+ )?(?:report|brief|handover|verdict)(?:,|:|$)/i.test(words)) continue;
    const sentences = words.split(/(?<=[.!?])\s+|(?<=[。！？])/);
    const first = sentences.findIndex(s => {
      const prose = s.replace(/`[^`]*`/g, "").trim();
      return !/^(?:branch|commit|sha|worktree)\b/i.test(prose) && (/\p{Script=Han}/u.test(prose) || prose.split(/\s+/).length >= 3);
    });
    if (first >= 0) return short(sentences.slice(first, first + 3).join(" ").replace(/([。！？]) /g, "$1"), 400);
  }
}

export function fileLead(a, view, taskTitle) {
  if ((!view.owner && a.held) || !proseKinds.has(a.kind)) return;
  const body = a.body;
  return leadOf(body, a.kind) || (a.kind === "brief" ? taskTitle : undefined) || leadOf(a.title, a.kind);
}


export function bodyOf(hub, a) {
  if (!a.version) return;
  const v = version(hub, a.id, a.version);
  if (v && !v.binary && hub.objects?.info(v.digest)?.form < 2) return hub.objects.inline(v.digest).toString();
}
export function rowOf(a, view, hub) {
  const { owner } = view;
  const caller = hub.access?.caller ?? view.caller ?? (view.name ? view : null);
  const held = !owner && !!a.held;
  const task = !held && a.kind === "brief" && a.task ? hub.store.get("SELECT title,held FROM task WHERE id=? AND era IS ?", a.task, a.era) : null;
  const body = held ? undefined : bodyOf(hub, a);
  let title = a.title, name = a.name, url = a.data?.url;
  let lead = fileLead({ ...a, body }, view, owner || !task?.held ? task?.title : undefined);
  let hidePlace = false;
  if (isGuest(caller)) {
    const t = scrubGuestText(hub, caller, title, a.zone);
    const l = scrubGuestText(hub, caller, lead, a.zone);
    const p = scrubGuestText(hub, caller, a.place, a.zone);
    const n = scrubGuestText(hub, caller, name, a.zone);
    const u = scrubGuestText(hub, caller, url, a.zone);
    if ([t, l, p, n, u].some(r => r.action === "refuse")) return null;
    title = t.text;
    lead = l.text;
    name = n.text;
    url = u.text;
    hidePlace = t.action === "mask" || p.action === "mask";
  }
  const zone = a.zone && hub.tables.zone.get(a.zone);
  const movedHome = a.zone != null && hub.store.tableInfo("home").length
    ? hub.store.value("SELECT hub FROM home WHERE zone=? ORDER BY epoch DESC LIMIT 1", a.zone) : null;
  return { id: a.id, kind: a.kind, type: a.kind, v: a.v, version: a.version, beside: a.beside, lead,
    machine: movedHome ?? (a.machine && a.machine !== "here" ? a.machine : zone?.home ?? a.machine), name: name ?? undefined, title: held ? null : title, zone: a.zone ?? undefined,
    task: a.task ?? undefined, session: a.session ?? undefined, at: a.at, bytes: a.bytes ?? undefined,
    held: held || undefined, open: !held && (owner || !!body) || undefined, ...(owner && { path: a.path ?? undefined }),
    place: a.place && !held && !hidePlace ? where(a) : undefined, url: held ? undefined : url ?? undefined };
}
function visible(hub, a, view) {
  return a && !a.gone && a.version !== 0 && (!view.caller || may(hub, view.caller, "see", a.zone));
}
export const rows = { artifact: (hub, id, view) => {
  const a = hub.tables.artifact.get(Number(id));
  return visible(hub, a, view) ? (rowOf(a, view, hub) ?? undefined) : undefined;
} };

export function query(input) {
  const args = Object.fromEntries(Object.entries(input).filter(([, value]) => value != null));
  for (const [key, name] of [["from","since"],["to","until"],["session","agent"],["before","page"],["kind","type"]]) {
    if (args[key] === undefined) continue;
    if (args[name] !== undefined) fail("usage", "use one " + name + " filter");
    args[name] = args[key];
    delete args[key];
  }
  for (const key of ["limit", "since", "until"]) if (typeof args[key] === "string" && /^\d+$/.test(args[key])) args[key] = +args[key];
  for (const key of ["dropped", "stale", "beside"]) if (typeof args[key] === "string" && /^(?:true|false|1|0)$/.test(args[key])) args[key] = ["true","1"].includes(args[key]);
  return args;
}

function queryEntry({ id, version, ...args }) {
  if (id != null) {
    if (args.what || !/^A?[1-9]\d*$/.test(id)) fail("usage", "give a single valid file id");
    args.what = ["A" + String(id).replace(/^A/, "")];
  }
  if (typeof args.what === "string") args.what = [args.what];
  if (version != null) {
    if (!/^[1-9]\d*$/.test(version) || args.what?.length !== 1 || args.what[0].includes("@")) fail("usage", "give a single valid version");
    args.what = [args.what[0] + "@" + version];
  }
  for (const key of ["diff", "merge"]) if (typeof args[key] === "string" && /^\d+$/.test(args[key])) args[key] = +args[key];
  return args;
}

export function list(hub, args, view) {
  const { task, agent, page: before, limit, machine, beside } = args;
  const size = rowLimit(limit, 50);
  args = { ...args, from: args.since, to: args.until, kind: args.kind ?? args.type?.replace(/^context\//, "").split("@")[0] };
  register(hub);
  const definitions = typeList(hub, "context", { zone: args.zone ?? view.zone });
  const keyOf = t => t.scope ? t.scope + ":" + t.id : t.id;
  const { where, values, and } = scope("files", { ...args, machine: undefined, kind: undefined }, view);
  if (args.kind) {
    try { args.kind = keyOf(typeGet(hub, "context", args.kind, undefined, { zone: args.zone ?? view.zone, read: true })); }
    catch (error) {
      if (error.code !== "missing") throw error;
      args.kind = args.kind.replace(/^:/, "");
    }
    const keys = definitions.filter(t => keyOf(t) === args.kind || t.is(args.kind)).map(keyOf);
    and("kind IN (SELECT value FROM json_each(?))", JSON.stringify(keys));
  }
  and(args.dropped ? "gone IS NOT NULL" : "gone IS NULL");
  if (args.stale) and("stale IS NOT NULL");
  if (args.where) {
    const key = address(args.where, view.zone);
    if (key.place) {
      and("zone IS ?", key.zone);
      if (key.fold.endsWith("/")) and("fold>=? AND fold<?", key.fold, key.fold.slice(0,-1) + "0");
      else and("fold=?", key.fold);
    } else if (key.id) and("id=?", key.id);
    else {
      const type = key.type ?? key.name;
      and(kindMatchSql, type, type);
      if (key.task) and("task IS ?", hub.store.value("SELECT id FROM task WHERE number=?", Number(key.task.slice(1))) ?? "");
      else if (key.session) and("session IS ?", key.session);
      else if (Object.hasOwn(key, "zone")) and("zone IS ?", key.zone);
    }
  }
  const caller = hub.access?.caller ?? view.caller ?? (view.name ? view : view.owner ? local : null);
  const guardCount = a => {
    if (!beside || !caller) return 0;
    if (view.owner || may(hub, caller, "lead", a.zone))
      return hub.store.value("SELECT count(*) FROM version WHERE entry=? AND state='beside' AND cause='guard' AND erased IS NULL", a.id);
    return hub.store.value('SELECT count(*) FROM version WHERE entry=? AND state=\'beside\' AND cause=\'guard\' AND erased IS NULL AND "by"=?', a.id, caller.name);
  };
  and(beside ? "(beside>0 OR EXISTS (SELECT 1 FROM version v WHERE v.entry=artifact.id AND v.state='beside' AND v.cause='guard' AND v.erased IS NULL))" : "version IS NOT 0");
  if (task) and("task=?", task);
  if (agent) and('(session=? OR "by"=?)', agent, agent);
  if (machine) and(hub.store.tableInfo("home").length
    ? "coalesce((SELECT hub FROM home h WHERE h.zone=artifact.zone ORDER BY epoch DESC LIMIT 1),(SELECT home FROM zone z WHERE z.id=artifact.zone),machine)=?"
    : "CASE WHEN machine != 'here' THEN machine ELSE coalesce((SELECT home FROM zone z WHERE z.id=artifact.zone),machine) END=?", machine);
  const allMatch = where.join(" AND "), allValues = [...values];
  if (before) { const [at, id] = String(before).split(".").map(Number); and("(at<? OR (at=? AND id<?))", at, at, id); }
  const index = hub.ledger || "access" in hub ? "" : task ? "INDEXED BY artifact_task " : "";
  const fetchLimit = beside ? 1001 : size + 1;
  const mapped = hub.tables.artifact.all(`${index}WHERE ${where.join(" AND ")} ORDER BY at DESC,id DESC LIMIT ?`,
    ...values, fetchLimit).flatMap(a => {
      const heldBeside = guardCount(a);
      if (beside && !a.beside && !heldBeside) return [];
      const result = rowOf(a, view, hub);
      if (!result) return [];
      if (heldBeside) result.beside = (result.beside ?? 0) + heldBeside;
      const type = definitions.find(t => keyOf(t) === a.kind);
      if (type?.line.length && !result.held) result.line = type.line.filter(k => a.data?.[k] != null)
        .map(k => type.fields[k]?.type === "span" ? span(a.data[k]).replace(/\s/g, "") : a.data[k]).join(", ");
      return [result];
    });
  const result = paginate(mapped, { limit: size, cursorAfter: a => a.at + "." + a.id });
  if (!beside && (result.page || before)) {
    const total = hub.store.value(`SELECT count(*) FROM (SELECT 1 FROM artifact ${index}WHERE ${allMatch} LIMIT 1001)`, ...allValues);
    result.count = Math.min(total, 1000);
    if (total > 1000) result.more = true;
  }
  return result;
}
function detail(hub, word, options, view) {
  const caller = hub.access?.caller ?? view.caller ?? (view.name ? view : view.owner ? local : null);
  const key = address(word, caller?.zone);
  if (key.zone === "program") return programFile({ ...key, part: options.part ?? key.part }) ?? absent();
  if (key.place?.endsWith("/")) return caller && open(hub, word, caller, options);
  const a = key.id ? hub.tables.artifact.get(key.id) : caller && resolve(hub, caller, key, options);
  if (!a && caller && !options.diff && !options.merge) return readRelay(hub, caller, key.id, key.n, options.part ?? key.part) ?? absent();
  if (!a || a.gone || a.version === 0 && !key.n || view.caller && !may(hub, view.caller, "see", a.zone)) absent();
  if (a.era && caller?.name !== caller?.person && a.era !== options.period) fail("state", "select the closed chapter with --period");
  if (isGuest(caller) && key.n != null) absent();
  const row = rowOf(a, view, hub);
  if (!row || row.held) absent();
  if (!a.version && !key.n) return { ...row, missing: true };
  if (!caller) absent();
  return open(hub, word, caller, options).then(body => {
    if (isGuest(caller)) return { ...row, ...body, era: a.era ?? undefined };
    const versions = reads.versions.run(hub, { what: "A" + a.id, period: options.period }, caller);
    const readers = hub.store.all("SELECT reader AS name,n FROM reading WHERE entry=? ORDER BY reader", a.id);
    const follows = Boolean(hub.store.value("SELECT 1 FROM follow WHERE reader=? AND what=?", caller.name, "A" + a.id));
    return { ...row, ...body, versions, readers, follows, era: a.era ?? undefined };
  });
}
function formatRemarks(text, remarks, part) {
  if (!remarks?.length) return text;
  const line = r => "  [#" + r.id + " " + r.by + " @" + r.version + "] " + r.text;
  if (part) return (text ? text + "\n\n" : "") + "Remarks:\n" + remarks.map(line).join("\n");
  const sections = typeof text === "string" ? outline(text) : [];
  const bySection = new Map(), rest = [];
  for (const r of remarks) {
    const sec = r.part && sections.find(h => fold(h.name) === fold(r.part));
    if (sec) (bySection.get(sec.to) ?? bySection.set(sec.to, []).get(sec.to)).push(r);
    else rest.push(r);
  }
  let out = text ?? "";
  if (bySection.size && typeof text === "string") {
    const lines = text.split("\n"), rebuilt = [];
    for (let i = 0; i < lines.length; i++) {
      rebuilt.push(lines[i]);
      const list = bySection.get(i + 1);
      if (list) rebuilt.push("", "Remarks:", ...list.map(line));
    }
    out = rebuilt.join("\n");
  }
  if (rest.length) out = (out ? out + "\n\n" : "") + "Remarks:\n" + rest.map(r =>
    "  [#" + r.id + " " + r.by + " @" + r.version + (r.part ? " #" + r.part : "") + "] " + r.text).join("\n");
  return out;
}

const guardWarning = (a, lang) => a.unchecked && (lang === "zh" ? "超过 1 MiB 的内容未检查。" : "Not checked by the guard beyond 1 MiB.");

function formatArtifact(a, lang) {
  const body = a.type === "view" && Array.isArray(a.rows)
    ? (a.rows.length ? a.rows.map(r => ["A" + r.id + "@" + r.version, r.path, r.title].filter(Boolean).join(" ")).join("\n") : "No entries match.")
    : (a.marked ?? a.text ?? a.data?.url ?? a.title ?? a.path);
  return [
    guardWarning(a, lang),
    a.stale && "Check this file: " + a.stale,
    a.remark,
    formatRemarks(body, a.remarks, a.part)
  ].filter(Boolean).join("\n");
}

export const reads = {
  artifacts: { command: "file.list",
    filterHandle(view, name, word, caller) {
      if (name !== "agent") return;
      const id = word === "me" ? caller.name : word.replace(/^@/, "");
      if (id === caller.name || view.store.value('SELECT 1 FROM artifact WHERE "by"=? AND held IS NOT 1 AND (version IS NOT 0 OR beside>0)', id) ||
          view.tables.person && view.store.value("SELECT 1 FROM person WHERE id=? AND state='open'", id)) return { id };
    },
    cursorAfter: a => a.at + "." + a.id,
    row: a => ["A" + a.id + "@" + a.version, a.place, a.title, a.line].filter(Boolean),
    say: "list the newest entries and waiting proposals", right: "see", boards: { type: Object.assign((window, word) => { register(window); return word.includes("/") ? word : "context/" + word; }, { board: "context" }) },
    about: { beside: "Only entries with competing side-by-side versions" },
    args: "[where:place] FILTERS --task:task --agent:agent --beside? --stale? --dropped?", eg: ["swarm file list --zone core"], query, run: list },
  artifact: { command: "read", words: formatArtifact,
    row: (a, lang) => [guardWarning(a, lang), a.id, a.state, a.title ?? a.path, a.by, a.at].filter(Boolean),
    say: "read a version, compare edits or select a section", right: "see",
    about: { merge: "Competing side-by-side version number to merge", to: "Local file path to write the entry to" },
    args: "<what:file...> --part:text --diff:int --merge:int --to:local --period:text", eg: ["swarm read A12"], query: queryEntry,
    filterHandle(view, name, word, caller, args) {
      if (name !== "what" || !args?.period) return;
      const key = address(word, caller.zone);
      if (programFile(key) || key.place?.endsWith("/")) return;
      const a = resolve(view, caller, key, { period: args.period });
      if (!a) return;
      const id = "A" + a.id + (key.n ? "@" + key.n : "") + (key.part ? "#" + key.part : "");
      return { kind: "file", id, place: placeOf(a), row: { ...a, word: id } };
    },
    run(hub, { what, ...options }, view) {
      if (what.length === 1) return detail(hub, what[0], options, view);
      return Promise.all(what.map(word => detail(hub, word, options, view))).then(rows => ({ rows }));
    },
    marks(hub, emitted, caller) { for (const row of emitted) if (row?.digest) mark(hub, row, caller); }
  },
  versions: { command: "file.log",
    filterHandle(view, name, word, caller, args) {
      if (name !== "what") return;
      const key = address(word, caller.zone);
      if (programFile(key) || key.place?.endsWith("/")) return;
      const a = resolve(view, caller, key, { guard: true, period: args?.period });
      if (!a) return;
      const id = "A" + a.id + (key.n ? "@" + key.n : "") + (key.part ? "#" + key.part : "");
      return { kind: "file", id, place: placeOf(a), row: { ...a, word: id } };
    },
    words: rows => rows.flatMap(v => [
      ...(v.checks ?? []).map(c => ["@" + v.n, "checked", c.by, c.why].filter(Boolean).join("  ")),
      ["@" + v.n, v.erased ? "erased" : v.cause === "guard" ? v.state + " (guard)" : v.state, v.by, v.why].filter(Boolean).join("  ")
    ]).join("\n") || "No versions match.",
    say: "show the versions of an entry", eg: ["swarm file log A12"], right: "see", args: "<what:file>", run(hub, { what, period }, caller) {
    if (isGuest(hub.access?.caller ?? caller)) absent();
    const a = resolve(hub, caller, address(what, caller.zone), { guard: true, period }) ?? absent();
    const rows = may(hub, caller, "lead", a.zone)
      ? hub.store.all(`SELECT n,state,cause,base,other,went,kind,v,"by",why,judge,said,at,ended,thin,erased
          FROM version WHERE entry=? ORDER BY n DESC`, a.id)
      : hub.store.all(`SELECT n,state,cause,base,other,went,kind,v,"by",why,judge,said,at,ended,thin,erased
          FROM version WHERE entry=? AND (cause IS NOT 'guard' OR "by"=?) ORDER BY n DESC`, a.id, caller.name);
    const checks = hub.store.all(`SELECT actor AS "by", why, at, after FROM file_action
      WHERE entry=? AND kind='checked' AND why IS NOT NULL ORDER BY at DESC, id DESC`, a.id);
    if (checks.length && rows.length) {
      const byNum = new Map(rows.map(v => [v.n, v]));
      for (const c of checks) {
        const pinned = /@(\d+)$/.exec(c.after ?? "");
        const target = (pinned && byNum.get(Number(pinned[1])))
          ?? rows.find(v => v.state === "head" && v.at <= c.at)
          ?? rows.find(v => v.state === "head")
          ?? rows[0];
        if (target) (target.checks ??= []).push({ by: c.by, why: c.why, at: c.at });
      }
    }
    return rows;
  } },
  shelves: { command: "vault.list",
    words: rows => rows.map(r => r.kind + "  " + r.n + " entries  " + r.bytes + " bytes").join("\n") || "No entries in this vault.",
    say: "list entries and bytes by type", args: "[zone:zone]", eg: ["swarm vault list core"], right: "see", run(hub, args, view) {
    const { where, values, and } = scope("files", args, view);
    and("gone IS NULL AND version IS NOT 0");
    return hub.store.all(`SELECT kind,count(*) AS n,sum(bytes) AS bytes,sum(beside) AS beside FROM artifact
      WHERE ${where.join(" AND ")} GROUP BY kind ORDER BY n DESC`, ...values);
  } }
};
