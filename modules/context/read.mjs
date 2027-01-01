import { fail } from "../../core/answer.mjs";
import { leaving } from "../../core/leaving.mjs";
import { guide, skills } from "../../core/guides.mjs";
import { language, words as guardWords } from "../../core/guard-words.mjs";
import { read as exposed } from "../../core/origin.mjs";
import { may as permitted, placeOf } from "../../core/rights.mjs";
import { changes, merge } from "./merge.mjs";
import { address, chapter, fold, outline } from "./version.mjs";
import { evaluateView } from "./view.mjs";
import { isKind, TEXT_LIMIT } from "./fields.mjs";

export const where = a => (a.zone ?? "swarm") + ":" + a.place;
export function absent() {
  throw Object.assign(new Error("there is no file here (swarm file list)"), { code: "missing", status: 404 });
}
export function may(hub, caller, right, zone) {
  return permitted(hub, caller, right, zone ?? "*");
}
export function boundary(hub, zone) { return hub.modules.zone.boundaryOf(hub, zone) ?? ""; }
export function atPlace(hub, { zone, fold }) {
  return hub.tables.artifact.first("WHERE coalesce(zone,'')=? AND fold=? AND era IS NULL AND gone IS NULL", zone ?? "", fold);
}

function hasGuardBeside(hub, caller, a) {
  if (!caller || !permitted(hub, caller, "see", placeOf(a))) return false;
  if (may(hub, caller, "lead", a.zone))
    return !!hub.store.value("SELECT 1 FROM version WHERE entry=? AND state='beside' AND cause='guard' AND erased IS NULL LIMIT 1", a.id);
  return !!hub.store.value('SELECT 1 FROM version WHERE entry=? AND state=\'beside\' AND cause=\'guard\' AND erased IS NULL AND "by"=? LIMIT 1', a.id, caller.name);
}
export const kindMatchSql = "(kind=? OR (instr(kind,':')>0 AND substr(kind,instr(kind,':')+1)=?))";

export function matchByKind(hub, key, defaultZone, period = null) {
  const type = key.type ?? key.name, qualifier = key.task ? "task" : key.session ? "session" : "zone";
  const value = key.task ? hub.store.value("SELECT id FROM task WHERE number=?", Number(key.task.slice(1)))
    : key.session ?? (Object.hasOwn(key, "zone") ? key.zone : defaultZone ?? null);
  if (key.task && !value) return [];
  return hub.tables.artifact.all(`WHERE era IS ? AND gone IS NULL AND version>0 AND
    (name=? OR (${kindMatchSql} AND ${qualifier} IS ?)) ORDER BY (name=?) DESC, at DESC,id DESC`,
    period ?? null, key.name ?? null, type, type, value, key.name ?? null);
}

export function visible(hub, caller, a, guard = false) {
  return a && !a.held && (a.version !== 0 || a.beside > 0 || guard && hasGuardBeside(hub, caller, a)) && permitted(hub, caller, "see", placeOf(a));
}
export function resolve(hub, caller, key, { dropped, period, guard } = {}) {
  const { artifact } = hub.tables;
  let entry;
  if (key.id) entry = artifact.get(key.id);
  else if (key.place) {
    if (!permitted(hub, caller, "see", placeOf(key))) return;
    entry = period ? artifact.first("WHERE zone IS ? AND fold=? AND era=?", key.zone, key.fold, period) : atPlace(hub, key);
    if (!entry && !period) {
      const id = hub.store.value("SELECT entry FROM moved WHERE zone=? AND fold=?", key.zone ?? "", key.fold);
      if (id) entry = artifact.get(id);
    }
  } else {
    entry = matchByKind(hub, key, caller.zone ?? null, period ?? null).find(a => visible(hub, caller, a));
  }
  if (visible(hub, caller, entry, guard) && (!entry.gone || dropped) && (!period || entry.era === period)) return entry;
}

export function recount(hub, id) {
  hub.store.run(`UPDATE artifact SET beside=(SELECT count(*) FROM version WHERE entry=? AND state='beside'
    AND cause IS NOT 'guard' AND erased IS NULL) WHERE id=?`, id, id);
  hub.touch("artifact/" + id);
}
export function version(hub, id, n) {
  if (!n) return;
  const v = hub.store.get("SELECT * FROM version WHERE entry=? AND n=?", id, n);
  if (!v || v.cause === "guard" || v.erased || v.thin || !v.digest) return;
  return { ...v, data: JSON.parse(v.data ?? "{}") };
}

export const isGuest = caller => caller?.person === "guest" || caller?.name === "guest";
export function scrubGuestText(hub, caller, text, zone) {
  if (typeof text !== "string" || !text) return { action: "pass", text };
  return "access" in hub ? hub.scrubGuest(text, { zone }) : leaving(hub, { text, to: "guest", by: caller, zone });
}
function scrubGuestData(hub, caller, value, zone) {
  if (Array.isArray(value)) return value.map(v => scrubGuestData(hub, caller, v, zone));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubGuestData(hub, caller, v, zone)]));
  if (typeof value !== "string" || !value) return value;
  const ans = scrubGuestText(hub, caller, value, zone);
  if (ans.action === "refuse") absent();
  return ans.text;
}
function selection(hub, caller, word, options = {}) {
  const key = address(word, caller.zone);
  if (isGuest(caller) && key.n != null) return;
  const entry = resolve(hub, caller, key, options);
  const v = entry && version(hub, entry.id, key.n ?? entry.version);
  const part = options.part ?? key.part;
  if (v) return { entry, v, part: part === "all" ? undefined : part };
}
/** As what a browser may show a file in its place, by the end of its name. Whatever isn't here is handed out as a download. */
const MEDIA = { txt: "text/plain", log: "text/plain", md: "text/markdown", json: "application/json", pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  svg: "image/svg+xml", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", mp4: "video/mp4", webm: "video/webm" };
export function file(hub, caller, ref, path) {
  if (isGuest(caller)) return;
  const selected = selection(hub, caller, ref);
  if (!selected) return;
  const { entry: a, v } = selected;
  if (path && path !== a.place.slice(1) && path !== a.place.split("/").at(-1)) return;
  const name = a.place.split("/").at(-1);
  return { ref: "A" + a.id + "@" + v.n, digest: v.digest, bytes: v.bytes, type: MEDIA[/\.(\w+)$/.exec(name)?.[1].toLowerCase()], name };
}

const hasMessageFileIndex = new WeakMap();
function useMessageFileIndex(hub) {
  if (hub.tables?.message_file) return true;
  let ok = hasMessageFileIndex.get(hub.store);
  if (ok === undefined) {
    ok = Boolean(hub.store.tableInfo ? hub.store.tableInfo("message_file").length : hub.store.value("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='message_file'"));
    hasMessageFileIndex.set(hub.store, ok);
  }
  return ok;
}

function remarksFor(hub, a, v, part, caller) {
  if (!hub.tables?.message) return [];
  const rows = useMessageFileIndex(hub)
    ? hub.store.all(
      "SELECT m.id FROM message_file mf CROSS JOIN message m ON m.id=mf.message " +
      "WHERE mf.entry=? AND m.state IN ('open','done') AND m.era IS ? " +
      "AND NOT EXISTS (SELECT 1 FROM message c WHERE c.replaces=m.id AND c.state IN ('open','done')) " +
      "ORDER BY m.at DESC, m.id DESC LIMIT 100",
      a.id, a.era ?? null
    )
    : hub.store.all(
      "SELECT DISTINCT m.id FROM message m, json_each(m.files) j " +
      "WHERE m.files IS NOT NULL AND m.state IN ('open','done') AND m.era IS ? " +
      "AND j.value LIKE ? " +
      "AND NOT EXISTS (SELECT 1 FROM message c WHERE c.replaces=m.id AND c.state IN ('open','done')) " +
      "ORDER BY m.at DESC, m.id DESC LIMIT 100",
      a.era ?? null, "A" + a.id + "@%"
    );
  if (!rows.length) return [];
  const wantPart = part ? fold(part) : null, out = [];
  for (const { id } of rows) {
    if (out.length >= 20) break;
    const raw = hub.tables.message.get(id);
    if (!raw) continue;
    const m = "access" in hub
      ? hub.screenMail(raw)
      : (hub.modules.message?.visible?.(hub, raw, caller) ? hub.modules.message.screened(hub, raw) : null);
    if (!m) continue;
    const seen = new Set();
    for (const ref of m.files ?? []) {
      const match = /^A(\d+)@(\d+)(?:#(.+))?$/.exec(ref);
      if (!match || Number(match[1]) !== a.id) continue;
      const ver = Number(match[2]);
      if (ver > v.n) continue;
      const refPart = match[3] || undefined;
      if (wantPart && (!refPart || fold(refPart) !== wantPart)) continue;
      const key = ver + "#" + (refPart ? fold(refPart) : "");
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id: m.id, by: m.sender, at: m.at, version: ver, ...(refPart ? { part: refPart } : {}), text: m.text });
      if (out.length >= 20) break;
    }
  }
  return out;
}

const MEDIA_EXT = /\.(?:png|jpe?g|gif|webp|avif|svg|mp3|m4a|ogg|mp4|webm)$/i;
function answer({ entry: a, v, part }, data, hub, caller, { raw } = {}) {
  let text = !v.binary && data?.toString("utf8");
  if (part && typeof text !== "string") fail("content", "this version has no text part");
  let title = a.title, fields = v.data, hidePath = false;
  if (isGuest(caller)) {
    if (typeof text === "string") {
      const checked = scrubGuestText(hub, caller, text, a.zone);
      if (checked.action === "refuse") absent();
      text = checked.text;
    }
    if (typeof title === "string") {
      const checked = scrubGuestText(hub, caller, title, a.zone);
      if (checked.action === "refuse") absent();
      title = checked.text;
      if (checked.action === "mask") hidePath = true;
    }
    const pathChecked = scrubGuestText(hub, caller, a.place, a.zone);
    if (pathChecked.action === "refuse") absent();
    if (pathChecked.action === "mask") hidePath = true;
    if (fields && typeof fields === "object") fields = scrubGuestData(hub, caller, fields, a.zone);
  }
  const picture = !!v.binary && isKind(hub, v, a.zone, "picture");
  const isMedia = picture || (v.binary && MEDIA_EXT.test(a.place));
  const remark = v.origin === 0 && isMedia ? guardWords(language(hub, caller?.lang), "picture")
    : v.judge === "guard" && v.said && /^(?:guard:|防护提醒：)/.test(v.said) ? v.said : undefined;
  const remarks = raw || isGuest(caller) ? [] : remarksFor(hub, a, v, part, caller);
  const rows = !raw && !part && typeof text === "string" && isKind(hub, v, a.zone, "view")
    ? evaluateView(hub, { ...a, data: fields, text }, caller) : undefined;
  return { id: a.id, path: hidePath ? undefined : where(a), version: v.n, head: a.version, type: v.kind, v: v.v, title, state: v.state,
    digest: v.digest, bytes: v.bytes, stale: a.stale ?? undefined, data: fields, by: isGuest(caller) ? undefined : v.by, at: v.at, origin: v.origin, part,
    ...(v.bytes > TEXT_LIMIT && !picture && { unchecked: true }),
    ...(remark ? { remark } : {}),
    ...(remarks.length ? { remarks } : {}),
    ...(rows ? { rows } : {}),
    text: typeof text !== "string" ? undefined : part ? chapter(text, part) : text,
    outline: typeof text === "string" ? outline(text) : undefined };
}
export function readRelay(hub, caller, entry, n, part) {
  if (!entry || !n) return;
  if ("access" in hub) return hub.relayBook(entry, n, part);
  if (!hub.modules.message.relayBook(hub, caller, entry, n)) return;
  const row = version(hub, entry, n);
  if (!row || row.binary || row.state !== "head") return;
  const body = hub.objects.review(row.digest)?.toString();
  if (body === undefined) return;
  return { id: entry, version: n, type: row.kind, part, text: part ? chapter(body, part) : body };
}
export function programFile(key) {
  if (key.zone !== "program" || key.n && key.n !== 1) return;
  const role = /^\/kit\/instruction\/([a-z-]+)\.md$/.exec(key.place)?.[1];
  const name = role ?? /^\/kit\/skill\/(swarm-[a-z0-9-]+)\/SKILL\.md$/.exec(key.place)?.[1];
  if (!name || (role ? role.startsWith("swarm-") : !skills().some(s => s.name === name))) return;
  const text = guide(name);
  return { path: "program:" + key.place, type: role ? "instruction" : "skill", version: 1, text: key.part ? chapter(text, key.part) : text, outline: outline(text) };
}
export function read(hub, word, caller, options) {
  if (word.startsWith("program:")) return programFile(address(word)) ?? absent();
  const selected = selection(hub, caller, word, options);
  if (!selected) {
    const key = address(word, caller.zone);
    return readRelay(hub, caller, key.id, key.n, options?.part ?? key.part) ?? absent();
  }
  const { v } = selected;
  return answer(selected, !v.binary && hub.objects.info(v.digest)?.form < 2 ? hub.objects.inline(v.digest) : undefined, hub, caller);
}
function directory(hub, caller, key) {
  if (!may(hub, caller, "see", key.zone)) absent();
  const entries = hub.tables.artifact.all(`WHERE zone IS ? AND era IS NULL AND gone IS NULL AND version>0
    AND substr(fold,1,length(?))=? ORDER BY fold LIMIT 2001`, key.zone, key.fold, key.fold);
  const files = [];
  for (const a of entries) {
    if (!visible(hub, caller, a)) continue;
    const v = version(hub, a.id, a.version);
    if (!v) continue;
    const path = a.place.split("/").slice(key.place.split("/").length - 1).join("/");
    files.push({ path, id: a.id, version: v.n, digest: v.digest, bytes: v.bytes });
  }
  if (!files.length) absent();
  if (files.length > 2000) fail("large", "select a smaller folder");
  return { path: where(key), files };
}
function compared(options, a, other, base) {
  if ([a, other].some(x => typeof x.text !== "string")) fail("content", "compare two text versions");
  const partAt = (sections, line) => sections.findLast(p => p.line <= line)?.name ?? "";
  if (options.diff) {
    const before = other.text.split(/\r?\n/), after = a.text.split(/\r?\n/);
    const delta = changes(before, after);
    if (!delta) fail("large", "these versions are too large to compare");
    let plus = 0, minus = 0;
    const hunks = delta.map((h, i) => {
      const line = h.from + 1, section = other.outline.findLast(p => p.line <= line);
      const start = Math.max(h.from - 2, section?.line ?? 0, delta[i - 1]?.to ?? 0);
      const end = Math.min(h.to + 2, section?.to ?? before.length, delta[i + 1]?.from ?? before.length);
      plus += h.put.length;
      minus += h.to - h.from;
      const rows = [...before.slice(start, h.from).map(l => [" ", l]), ...before.slice(h.from, h.to).map(l => ["-", l]),
        ...h.put.map(l => ["+", l]), ...before.slice(h.to, end).map(l => [" ", l])];
      return { part: section?.name ?? "", line, rows };
    });
    return { ...a, from: other.version, to: a.version, plus, minus, hunks, diff: options.diff,
      text: hunks.map(h => "@@ " + h.line + " @@\n" + h.rows.map(row => row.join("")).join("\n")).join("\n") };
  }
  if (typeof base?.text !== "string") fail("content", "this version has no text base");
  const merged = merge(base.text, a.text, other.text), sections = outline(merged.text);
  return { ...a, ...merged, base: base.version, merge: other.version,
    places: (merged.places ?? []).map(p => ({ ...p, part: partAt(sections, p.line) })) };
}
export async function open(hub, word, caller, options = {}) {
  const key = address(word, caller.zone);
  if (key.zone === "program") return programFile(key) ?? absent();
  if (key.place?.endsWith("/")) return directory(hub, caller, key);
  const selected = selection(hub, caller, word, options) ?? absent();
  if (options.diff || options.merge) {
    const id = "A" + selected.entry.id, n = options.diff ?? options.merge;
    const other = version(hub, selected.entry.id, n) ?? absent();
    const base = options.merge && other.base ? await open(hub, id + "@" + other.base, caller, { raw: true }) : undefined;
    const candidate = await open(hub, id + "@" + n, caller, { raw: true });
    const current = await open(hub, id + "@" + selected.v.n, caller, { raw: true });
    return compared(options, current, candidate, base);
  }
  const { entry, v } = selected;
  let data;
  try { data = await hub.objects.get(v.digest); }
  catch (error) {
    const home = (entry.zone && hub.tables.zone.get(entry.zone)?.home) ?? entry.machine;
    if (error.code !== "content.missing" || !hub.peer || !home || home === hub.ledger?.id) throw error;
    try {
      const sender = hub.peer.link(home);
      const source = await sender.stream("object", { digest: v.digest, from: 0 }, AbortSignal.timeout(30000));
      await hub.objects.put(source, { digest: v.digest, kept: false });
      data = await hub.objects.get(v.digest);
    } catch (fetchError) {
      if (fetchError?.code === "content" || /SHA-256/.test(fetchError?.message ?? "")) throw fetchError;
      throw error;
    }
  }
  const again = selection(hub, caller, word, options) ?? absent();
  if (again.entry.id !== selected.entry.id || again.v.digest !== selected.v.digest || again.v.n !== selected.v.n) absent();
  return answer(again, data, hub, caller, options);
}
export function mark(hub, result, caller) {
  if (result.files || isGuest(caller)) return;
  const selected = selection(hub, caller, "A" + result.id + "@" + result.version) ?? absent();
  if (selected.v.digest !== result.digest) absent();
  const partial = result.part || result.truncated || result.diff || result.merge;
  exposed(hub, caller, { via: "file:" + where(selected.entry), version: result.version, how: partial ? "part" : "whole", origin: selected.v.origin, zone: selected.entry.zone });
  if (partial || result.text === undefined) return;
  hub.store.run("INSERT OR REPLACE INTO reading VALUES (?,?,?,?)", caller.name, result.id, result.version, hub.now());
}
export function stale(hub, session) {
  return hub.store.all(`SELECT a.id, a.zone, a.place, r.n AS read, a.version FROM reading r JOIN artifact a ON a.id=r.entry
    WHERE r.reader=? AND a.version!=r.n AND a.era IS NULL AND a.gone IS NULL AND a.held IS NOT 1`, session.name)
    .filter(a => visible(hub, session, a)).map(a => ({ id: a.id, path: where(a), read: a.read, version: a.version }));
}
