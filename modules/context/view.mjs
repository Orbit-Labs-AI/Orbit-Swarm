import { fail } from "../../core/answer.mjs";
import { compile } from "../../core/rule.mjs";
import { duration } from "../../core/value.mjs";
import { list as typeList } from "../type.mjs";
import { register } from "./fields.mjs";
import { may, visible, where } from "./read.mjs";
import { address } from "./version.mjs";

const VIEW_LIMIT = 500;

function specOf(entry) {
  let raw = {};
  if (typeof entry.text === "string" && entry.text.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(entry.text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) raw = parsed;
    } catch {}
  }
  return { ...raw, ...(entry.data ?? {}) };
}

function typeKeys(hub, zone, wanted) {
  register(hub);
  const defs = typeList(hub, "context", { zone: zone ?? undefined });
  const keyOf = t => (t.scope ? t.scope + ":" + t.id : t.id);
  const names = new Set();
  for (const raw of wanted) {
    const clean = String(raw).replace(/^context\/:?/, "").split("@")[0];
    if (!clean) continue;
    names.add(clean);
    for (const t of defs) if (keyOf(t) === clean || t.is(clean)) names.add(keyOf(t));
  }
  return [...names];
}

function parseSince(hub, since) {
  if (since == null || since === "") return null;
  if (typeof since === "number" && Number.isFinite(since)) return since;
  const text = String(since).trim();
  if (/^\d+$/.test(text)) return Number(text);
  try { return hub.now() - duration(text); } catch {}
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

export function evaluateView(hub, entry, caller) {
  const spec = specOf(entry);
  const sources = [spec.from ?? []].flat().filter(Boolean);
  if (!sources.length) return [];
  const wantedTypes = [spec.type ?? []].flat().filter(Boolean);
  const since = parseSince(hub, spec.since);
  let rule = null;
  if (typeof spec.where === "string" && spec.where.trim()) {
    try { rule = compile(spec.where); }
    catch (error) { fail("content", "view where: " + error.message); }
  }
  const byId = new Map();
  for (const source of sources) {
    if (byId.size >= VIEW_LIMIT) break;
    let key;
    try { key = address(String(source), caller?.zone ?? null); } catch { continue; }
    if (!key.place) continue;
    if (caller && !may(hub, caller, "see", key.zone)) continue;
    const clauses = ["era IS NULL", "gone IS NULL", "held IS NOT 1", "version > 0", "zone IS ?"];
    const values = [key.zone ?? null];
    if (key.place !== "/") {
      if (key.place.endsWith("/")) {
        clauses.push("fold >= ? AND fold < ?");
        values.push(key.fold, key.fold.slice(0, -1) + "0");
      } else {
        clauses.push("fold = ?");
        values.push(key.fold);
      }
    }
    if (since != null) { clauses.push("at >= ?"); values.push(since); }
    if (wantedTypes.length) {
      const keys = typeKeys(hub, key.zone, wantedTypes);
      if (!keys.length) continue;
      clauses.push("kind IN (SELECT value FROM json_each(?))");
      values.push(JSON.stringify(keys));
    }
    const left = VIEW_LIMIT - byId.size;
    for (const a of hub.tables.artifact.all("WHERE " + clauses.join(" AND ") + " ORDER BY at DESC, id DESC LIMIT ?", ...values, left)) {
      if (byId.has(a.id)) continue;
      if (caller && !visible(hub, caller, a)) continue;
      byId.set(a.id, a);
    }
  }
  const rows = [];
  for (const a of [...byId.values()].sort((x, y) => y.at - x.at || y.id - x.id)) {
    const place = where(a);
    if (rule) {
      const facts = { ...a.data, id: a.id, path: place, title: a.title, type: a.kind, kind: a.kind,
        zone: a.zone, version: a.version, by: a.by, at: a.at, bytes: a.bytes, stale: Boolean(a.stale), owner: a.owner };
      if (rule.run(facts) !== true) continue;
    }
    rows.push({ id: a.id, path: place, place, version: a.version, type: a.kind, kind: a.kind, title: a.title,
      zone: a.zone ?? undefined, by: a.by, at: a.at, bytes: a.bytes ?? undefined, stale: a.stale ?? undefined, data: a.data });
  }
  return rows;
}
