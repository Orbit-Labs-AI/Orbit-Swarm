import { fail } from "../../core/answer.mjs";
import { board, get } from "../type.mjs";
import { defaultsOf, givenData, matchesOf } from "../type/try.mjs";

export const TEXT_LIMIT = 1024 ** 2;

function simulateContext(type, { a, v, itemType, defaults }) {
  const given = givenData(v.data ?? a.data ?? {}, itemType, type, defaults);
  let data;
  try { data = type.fill(given, { now: v.at ?? a.at }); }
  catch (error) {
    if (error.code === "content") return "refused: " + error.message;
    throw error;
  }
  const check = type.rule("check");
  if (check) {
    const path = a.zone ? a.zone + ":" + a.place : a.place;
    if (check.run({ ...data, title: a.title, path, bytes: v.bytes ?? a.bytes ?? 0 }) !== true)
      return "refused: the " + (type.scope ? type.scope + ":" : "") + type.id + " check failed: " + check.source;
  }
  const most = type.take("most");
  if (most != null && (v.bytes ?? a.bytes ?? 0) > most) return "refused: this version is too large for its type";
  return "kept";
}

function* replayContext(window, { of, since, limit = 1001 }) {
  if (!window.tables?.artifact || !window.tables?.version) return;
  let yielded = 0, beforeAt = null, beforeId = null;
  for (;;) {
    const batch = window.tables.artifact.all(
      `WHERE era IS NULL AND gone IS NULL AND held IS NOT 1 AND version > 0
        AND (? IS NULL OR at >= ?)
        AND (? IS NULL OR at < ? OR (at = ? AND id < ?))
        ORDER BY at DESC, id DESC LIMIT 200`,
      since ?? null, since ?? null, beforeAt, beforeAt, beforeAt, beforeId
    );
    if (!batch.length) return;
    for (const a of batch) {
      beforeAt = a.at;
      beforeId = a.id;
      let itemType;
      try { itemType = get(window, "context", a.kind, a.v ?? undefined, { zone: a.zone ?? undefined }); }
      catch { continue; }
      if (itemType.aside || !matchesOf("context", itemType, of)) continue;
      const v = window.tables.version.first("WHERE entry=? AND n=? AND erased IS NULL", a.id, a.version);
      if (!v) continue;
      const defaults = defaultsOf(itemType, { now: v.at ?? a.at });
      const row = { what: "file/A" + a.id, a, v, itemType, defaults };
      yield { ...row, before: simulateContext(itemType, row) };
      if (++yielded >= limit) return;
    }
    if (batch.length < 200) return;
  }
}
export function register(hub) {
  if (!board(hub, "context")) board(hub, "context", contextBoard);
}

export function isKind(hub, { kind, v }, zone, base) {
  if (kind === base) return true;
  if (!kind || !hub.tables?.type) return false;
  register(hub);
  try {
    const type = get(hub, "context", kind, v, { zone: zone ?? undefined, read: true });
    return !type.aside && type.is(base);
  } catch (error) {
    if (error.code === "missing" || error.code === "old") return false;
    throw error;
  }
}

const key = /^[a-z][a-z0-9_-]*$/;

function scalar(text) {
  if (/^(?:true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?)$/.test(text)) return JSON.parse(text);
  if (text.startsWith('"')) return JSON.parse(text);
  if (text.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(text)) fail("content", "unfinished quotation");
    return text.slice(1, -1).replaceAll("''", "'");
  }
  if (/^[\[\]{}|>&*!]/.test(text)) fail("content", "unsupported value");
  return text;
}

function list(text) {
  if (!text.endsWith("]")) fail("content", "unfinished list");
  const body = text.slice(1, -1), out = [];
  let q = "", start = 0;
  if (!body.trim()) return out;
  for (let i = 0; i <= body.length; i++) {
    const c = body[i];
    if (q) {
      if (c === q) q = "";
      else if (q === '"' && c === "\\") i++;
    } else if (c === "'" || c === '"') q = c;
    else if (c === "," || i === body.length) {
      out.push(scalar(body.slice(start, i).trim()));
      start = i + 1;
    }
  }
  if (q) fail("content", "unfinished quotation");
  return out;
}

export function fields(text, path) {
  if (/\.json$/i.test(path)) {
    let data;
    try { data = JSON.parse(text); } catch { fail("content", "expected a JSON object"); }
    if (!data || typeof data !== "object" || Array.isArray(data)) fail("content", "expected a JSON object");
    return data;
  }
  const strict = /^\/kit\//i.test(path), data = {};
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0] !== "---") return data;
  const end = lines.indexOf("---", 1);
  if (end < 0 && strict) fail("content", "line 1: unfinished fields");
  for (let i = 1; i < end; i++) {
    const line = lines[i], at = line.indexOf(":"), name = line.slice(0, at);
    if (!line.trim() || line.startsWith("#")) continue;
    const start = i;
    try {
      if (at < 1 || !key.test(name) || Object.hasOwn(data, name)) fail("content", "expected a unique field name");
      const value = line.slice(at + 1).trim(), more = [];
      while (i + 1 < end && /^\s+\S/.test(lines[i + 1])) {
        const item = lines[++i].trim();
        if (!value && !item.startsWith("- ")) fail("content", "expected a list item");
        more.push(item);
      }
      if (!value && more.length) data[name] = more.map(x => scalar(x.slice(2)));
      else if (value === "|" || value === ">") data[name] = more.join(value === "|" ? "\n" : " ");
      else if (!more.length && value.startsWith("[")) data[name] = list(value);
      else data[name] = scalar([value, ...more].join(" "));
    } catch (error) {
      if (strict) fail("content", "line " + (i + 1) + ": " + error.message);
      if (i > start) i = start;
    }
  }
  return data;
}

function safeTitle(value) {
  // What an address may hold (version.mjs:address), in any script; everything else becomes one dash.
  const cleaned = String(value).normalize().replace(/[^\p{L}\p{N} _.\-]+/gu, "-").replace(/\s+/g, " ").replace(/ ?-[- ]*/g, "-");
  return Array.from(cleaned).slice(0, 60).join("").replace(/^[ .\-]+|[ .\-]+$/g, "") || "untitled";
}

export function placement(templates, values) {
  for (const template of [templates].flat()) {
    let usable = true;
    const place = template.replace(/\{(\w+)\}/g, (_, name) => {
      const raw = values[name];
      if (raw == null || !String(raw).trim()) { usable = false; return raw; }
      const part = name === "title" ? safeTitle(raw) : raw;
      if (name === "agent" ? !/^[-\w.]+(?:\/[-\w.]+)?$/.test(part) || part.split("/").some(p => p.startsWith("."))
        : /[\\/\0]/.test(part) || part === "." || part === "..") fail("content", "invalid place: " + name);
      return part;
    });
    if (usable) return { place, template };
  }
  fail("content", "no place has all its fields");
}

const ARTIFACT_STATES = ["head", "beside", "stale", "dropped", "taken", "declined"];
const publicArtifact = {
  kind: { parts: { version: "number", state: { one: ARTIFACT_STATES }, type: "text" } },
  read(window, id, ver) {
    const a = window.tables.artifact.get(id);
    if (!a || a.era || a.held && !window.owner || a.version === 0 && !a.beside) return { ref: "artifact/" + id };
    if (ver != null) {
      const v = window.tables.version?.first("WHERE entry = ? AND n = ?", a.id, ver);
      if (!v || v.cause === "guard" || v.erased) return { ref: "artifact/" + a.id };
      return { ref: "artifact/" + a.id, values: { version: v.n, state: a.gone != null ? "dropped" : v.state, type: v.kind } };
    }
    const state = a.gone != null ? "dropped" : a.stale != null ? "stale" : a.version === 0 ? "beside" : "head";
    return { ref: "artifact/" + a.id, values: { version: a.version, state, type: a.kind } };
  }
};

export const contextBoard = {
  folder: new URL("../../types/context/", import.meta.url),
  public: { A: publicArtifact },
  facts: { file: "text", date: "text", task: "ref", agent: "address", version: "number", author: "text", at: "time", title: "text", path: "text", bytes: "number" },
  keys: {
    place: { type: "list", order: "free", about: "Where an entry of this type goes" },
    change: { type: "one", choices: ["work", "lead", "admin"], order: "up", value: "work", about: "Who may move the head" },
    review: { type: "flag", order: "on", value: false, about: "Another reader checks first" },
    runs: { type: "one", choices: ["no", "files", "command", "always"], order: "up", value: "no", about: "What can run" },
    lasts: { type: "flag", order: "free", value: false, about: "Stays after the chapter" },
    check: { type: "rule", order: "and", about: "What must hold between fields" },
    outline: { type: "list", order: "free", max: 20, about: "Headings to offer" },
    most: { type: "number", order: "less", min: 1, max: 1073741824, value: 1073741824, about: "Most bytes in a version" }
  },
  replay: replayContext,
  simulate: simulateContext
};
