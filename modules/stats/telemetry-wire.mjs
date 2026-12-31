/** Pure telemetry wire format: power-of-2 lower-step bucketing, strict duplicate-free JSON parser, manifest validation, and custom type shape resolution. */
import { isUtf8 } from "node:buffer";
import fs from "node:fs";
import path from "node:path";

export const MAX_TELEMETRY_BYTES = 32 * 1024;
export const MAX_COUNT_ENTRIES = 512;
export const MAX_OWN_ENTRIES = 128;
export const MAX_CRASH_ENTRIES = 128;
export const MAX_INTAKE_AGE_DAYS = 100;
export const REPORTED_KEY = "reported";
import { DAY as DAY_MS, utcDay as utcDayFromMs, formatUtcDay, parseUtcDay as parseUtcDayStrict } from "./time.mjs";
export { DAY_MS, utcDayFromMs, formatUtcDay, parseUtcDayStrict };

const TOP_KEYS = new Set([
  "v", "source", "day", "version", "system", "age", "people", "machines", "agents", "count", "own", "crash"
]);
const OWN_KEYS = new Set(["board", "base", "fields", "rules", "used"]);
const CRASH_KEYS = new Set(["site", "code", "n"]);
const SOURCE_RE = /^[0-9a-f]{8,16}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

let cachedManifest = null;

export function loadTelemetryManifest(customPath = null) {
  if (!customPath && cachedManifest) return cachedManifest;
  const filePath = customPath ?? path.resolve(import.meta.dirname, "../../telemetry.json");
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const compiled = compileManifest(raw);
  if (!customPath) cachedManifest = compiled;
  return compiled;
}

export function compileManifest(raw) {
  const activeCounters = new Set(raw.counters ?? []);
  const goneCounters = new Set(raw.gone ?? []);
  const allCounters = new Set([...activeCounters, ...goneCounters]);
  const boards = new Set(raw.boards ?? []);
  const roots = {};
  for (const [b, list] of Object.entries(raw.roots ?? {})) roots[b] = new Set(list);
  const fieldKinds = new Set(raw.fieldKinds ?? []);
  const ruleKeys = new Set(raw.ruleKeys ?? []);
  const systems = new Set(raw.systems ?? []);
  const errorCodes = new Set(raw.errorCodes ?? []);
  const releases = {};
  for (const [ver, info] of Object.entries(raw.releases ?? {})) {
    const sites = new Map();
    for (const [k, v] of Object.entries(info?.sites ?? {})) sites.set(Number(k), v);
    releases[ver] = { sites };
  }
  return { raw, v: raw.v ?? 1, activeCounters, goneCounters, allCounters, boards, roots, fieldKinds, ruleKeys, systems, errorCodes, releases };
}

/** Monday-aligned UTC week start day integer (1970-01-05 = day 4 is Monday). */
export function weekStartDay(dayInt) {
  return dayInt - (((dayInt % 7) + 10) % 7);
}

/** Power-of-2 lower-step bucketing (0, 1, 2, 4, 8, 16, ...) exact across safe integers. */
export function lowerStep(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 1) return 0;
  let v = BigInt(Math.floor(n));
  if (v <= 0n) return 0;
  let bit = 1n;
  while ((bit << 1n) <= v) bit <<= 1n;
  return Number(bit);
}

/** Returns true iff n is 0 or an exact nonnegative power of two within safe integer bounds. */
export function isValidStep(n) {
  if (!Number.isSafeInteger(n) || n < 0) return false;
  if (n === 0) return true;
  const b = BigInt(n);
  return (b & (b - 1n)) === 0n;
}

/** Canonical disjoint internal keys stored in local tally and collector figure.name (never accepted on wire). */
export function isInternalKey(name) {
  return name === REPORTED_KEY || String(name).startsWith("own|") || String(name).startsWith("crash|");
}

export function ownKey({ board, base, fields = "", rules = "" }) {
  return `own|${board}|${base}|${fields}|${rules}`;
}

export function parseOwnKey(key) {
  if (typeof key !== "string" || !key.startsWith("own|")) return null;
  const parts = key.split("|");
  if (parts.length !== 5) return null;
  return { board: parts[1], base: parts[2], fields: parts[3], rules: parts[4] };
}

export function crashKey(site, code) {
  return `crash|${site}|${code}`;
}

export function parseCrashKey(key) {
  if (typeof key !== "string" || !key.startsWith("crash|")) return null;
  const parts = key.split("|");
  if (parts.length !== 3) return null;
  const site = Number(parts[1]);
  if (!Number.isSafeInteger(site) || site < 1) return null;
  return { site, code: parts[2] };
}

/** Maps a counter name strictly to an allow-listed shipped name; unknown names map to 'other' or family fallback. */
export function normalizeCounterName(name, manifest = loadTelemetryManifest()) {
  if (typeof name !== "string" || !name || isInternalKey(name)) return "other";
  if (manifest.activeCounters.has(name)) return name;
  const parts = name.split(".");
  if (parts.length === 3) {
    const fallbackOther = `${parts[0]}.${parts[1]}.other`;
    if (manifest.activeCounters.has(fallbackOther)) return fallbackOther;
    const fallbackOwn = `${parts[0]}.${parts[1]}.own`;
    if (manifest.activeCounters.has(fallbackOwn)) return fallbackOwn;
  }
  if (parts.length === 2) {
    const fallbackOther = `${parts[0]}.other`;
    if (manifest.activeCounters.has(fallbackOther)) return fallbackOther;
  }
  return "other";
}

// JSON.parse handles syntax and escapes. A linear token pass checks the property
// names that parsing alone would collapse, separately for each object.
export function parseStrictJson(text) {
  if (typeof text !== "string") return { ok: false, error: "payload must be UTF-8 JSON" };
  let value;
  try { value = JSON.parse(text); }
  catch { return { ok: false, error: "invalid JSON" }; }
  const stack = [];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]/g)) {
    if (token === "{" || token === "[") {
      if (stack.length >= 12) return { ok: false, error: "nesting too deep" };
      stack.push(new Set());
    } else if (token === "}" || token === "]") stack.pop();
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0,-1));
      if (FORBIDDEN_KEYS.has(key)) return { ok: false, error: "forbidden key" };
      const keys = stack.at(-1);
      if (keys.has(key)) return { ok: false, error: "duplicate key" };
      keys.add(key);
    }
  }
  return { ok: true, value };
}

/**
 * Resolves a custom type's full ancestor chain locally to its built-in root on an allow-listed board.
 * Emits ONLY { board, base, fields, rules } (never a custom type ID or intermediate custom base name).
 */
export function resolveCustomTypeShape(typeDef, lookup, manifest = loadTelemetryManifest()) {
  if (!typeDef || typeof typeDef !== "object") return null;
  const board = typeDef.board;
  if (!manifest.boards.has(board)) return null;
  const builtinRoots = manifest.roots[board];
  if (!builtinRoots) return null;

  const fieldSet = new Set();
  const ruleSet = new Set();
  const visited = new Set();
  let cur = typeDef;
  let root = null;

  for (let hop = 0; hop < 10 && cur; hop++) {
    const cid = String(cur.id ?? "");
    if (cid && visited.has(cid)) return null; // cycle
    if (cid) visited.add(cid);

    const fields = cur.fields && typeof cur.fields === "object" ? cur.fields : {};
    for (const def of Object.values(fields)) {
      const kind = typeof def === "string" ? def : def?.type;
      if (kind && manifest.fieldKinds.has(kind)) fieldSet.add(kind);
    }
    const rules = cur.rules && typeof cur.rules === "object" ? cur.rules : {};
    for (const rk of Object.keys(rules)) {
      if (manifest.ruleKeys.has(rk)) ruleSet.add(rk);
    }

    const rawBase = typeof cur.base === "string" ? cur.base.replace(/^:/, "") : null;
    if (!rawBase) {
      if (cid && builtinRoots.has(cid)) root = cid;
      break;
    }
    if (builtinRoots.has(rawBase)) {
      root = rawBase;
      break;
    }
    cur = typeof lookup === "function" ? lookup(board, rawBase) : null;
  }

  if (!root || !builtinRoots.has(root)) return null;
  return {
    board,
    base: root,
    fields: [...fieldSet].sort().join(" "),
    rules: [...ruleSet].sort().join(" ")
  };
}

function validateSpaceList(str, allowSet, label) {
  if (typeof str !== "string") return `${label} must be a string`;
  if (str === "") return null;
  const items = str.split(" ");
  if (items.length > 32) return `${label} too many items`;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || !allowSet.has(item)) return `unlisted ${label} item: ${item}`;
    if (i > 0 && items[i - 1] >= item) return `${label} must be sorted and unique`;
  }
  return null;
}

/**
 * Validates a telemetry report (raw string/Buffer OR plain object) against the exact schema and release allow-list.
 * Used identically on sender before freezing/preview AND on receiver before any storage.
 */
export function validateTelemetryPayload(rawOrObj, {
  manifest = loadTelemetryManifest(),
  now = Date.now(),
  sealedWeeks = null,
  checkWindow = true
} = {}) {
  let rawText, payload;
  if (typeof rawOrObj === "string" || Buffer.isBuffer(rawOrObj)) {
    const buf = Buffer.isBuffer(rawOrObj) ? rawOrObj : Buffer.from(rawOrObj, "utf8");
    if (buf.length > MAX_TELEMETRY_BYTES) {
      return { ok: false, status: 413, code: "much", error: "payload exceeds 32 KiB limit" };
    }
    if (!isUtf8(buf)) return { ok:false, status:400, code:"bad", error:"payload must be UTF-8 JSON" };
    rawText = buf.toString("utf8");
    const parsed = parseStrictJson(rawText);
    if (!parsed.ok) return { ok: false, status: 400, code: "bad", error: parsed.error };
    payload = parsed.value;
  } else if (rawOrObj && typeof rawOrObj === "object" && !Array.isArray(rawOrObj)) {
    rawText = JSON.stringify(rawOrObj);
    if (Buffer.byteLength(rawText, "utf8") > MAX_TELEMETRY_BYTES) {
      return { ok: false, status: 413, code: "much", error: "payload exceeds 32 KiB limit" };
    }
    payload = rawOrObj;
  } else {
    return { ok: false, status: 400, code: "bad", error: "payload must be a JSON object" };
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, status: 400, code: "bad", error: "payload must be a JSON object" };
  }

  const keys = Object.keys(payload);
  for (const k of keys) {
    if (!TOP_KEYS.has(k)) return { ok: false, status: 400, code: "bad", error: `extra key: ${k}` };
  }
  for (const req of TOP_KEYS) {
    if (!Object.hasOwn(payload, req)) return { ok: false, status: 400, code: "bad", error: `missing key: ${req}` };
  }

  if (payload.v !== manifest.v) return { ok: false, status: 400, code: "bad", error: `unsupported format v: ${payload.v}` };
  if (typeof payload.source !== "string" || !SOURCE_RE.test(payload.source)) {
    return { ok: false, status: 400, code: "bad", error: "invalid source identifier" };
  }
  const dayInt = parseUtcDayStrict(payload.day);
  if (dayInt === null) return { ok: false, status: 400, code: "bad", error: "invalid UTC day" };

  if (checkWindow) {
    const today = utcDayFromMs(now);
    if (dayInt > today) return { ok: false, status: 400, code: "bad", error: "future UTC day rejected" };
    if (dayInt < today - MAX_INTAKE_AGE_DAYS) {
      return { ok: false, status: 400, code: "bad", error: "day outside intake retention window" };
    }
    if (sealedWeeks) {
      const wk = weekStartDay(dayInt);
      const isSealed = typeof sealedWeeks === "function" ? sealedWeeks(wk) : sealedWeeks.has(wk);
      if (isSealed) return { ok: false, status: 400, code: "bad", error: "week already sealed" };
    }
  }

  if (typeof payload.version !== "string" || !Object.hasOwn(manifest.releases, payload.version)) {
    return { ok: false, status: 400, code: "bad", error: "unlisted release version" };
  }
  const release = manifest.releases[payload.version];

  if (typeof payload.system !== "string" || !manifest.systems.has(payload.system)) {
    return { ok: false, status: 400, code: "bad", error: "unlisted system" };
  }

  for (const field of ["age", "people", "machines", "agents"]) {
    if (!isValidStep(payload[field])) {
      return { ok: false, status: 400, code: "bad", error: `${field} must be a power-of-2 lower step` };
    }
  }

  if (!payload.count || typeof payload.count !== "object" || Array.isArray(payload.count)) {
    return { ok: false, status: 400, code: "bad", error: "count must be an object" };
  }
  const countEntries = Object.entries(payload.count);
  if (countEntries.length > MAX_COUNT_ENTRIES) {
    return { ok: false, status: 400, code: "bad", error: "too many count entries" };
  }
  for (const [k, v] of countEntries) {
    if (isInternalKey(k)) return { ok: false, status: 400, code: "bad", error: `internal key rejected on wire: ${k}` };
    if (!manifest.allCounters.has(k)) return { ok: false, status: 400, code: "bad", error: `unknown name: ${k}` };
    if (!isValidStep(v)) return { ok: false, status: 400, code: "bad", error: `invalid step for ${k}` };
  }

  if (!Array.isArray(payload.own) || payload.own.length > MAX_OWN_ENTRIES) {
    return { ok: false, status: 400, code: "bad", error: "own must be a bounded array" };
  }
  const seenOwn = new Set();
  for (const item of payload.own) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, status: 400, code: "bad", error: "own entry must be an object" };
    }
    const ik = Object.keys(item);
    if (ik.length !== OWN_KEYS.size || !ik.every(k => OWN_KEYS.has(k))) {
      return { ok: false, status: 400, code: "bad", error: "own entry has invalid keys" };
    }
    if (!manifest.boards.has(item.board)) return { ok: false, status: 400, code: "bad", error: `unlisted board: ${item.board}` };
    if (!manifest.roots[item.board]?.has(item.base)) {
      return { ok: false, status: 400, code: "bad", error: `unlisted built-in base: ${item.base}` };
    }
    const fe = validateSpaceList(item.fields, manifest.fieldKinds, "fields");
    if (fe) return { ok: false, status: 400, code: "bad", error: fe };
    const re = validateSpaceList(item.rules, manifest.ruleKeys, "rules");
    if (re) return { ok: false, status: 400, code: "bad", error: re };
    if (!isValidStep(item.used) || item.used < 1) {
      return { ok: false, status: 400, code: "bad", error: "own.used must be a positive power-of-2 step" };
    }
    const ck = ownKey(item);
    if (seenOwn.has(ck)) return { ok: false, status: 400, code: "bad", error: "duplicate own shape" };
    seenOwn.add(ck);
  }

  if (!Array.isArray(payload.crash) || payload.crash.length > MAX_CRASH_ENTRIES) {
    return { ok: false, status: 400, code: "bad", error: "crash must be a bounded array" };
  }
  const seenCrash = new Set();
  for (const item of payload.crash) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, status: 400, code: "bad", error: "crash entry must be an object" };
    }
    const ck = Object.keys(item);
    if (ck.length !== CRASH_KEYS.size || !ck.every(k => CRASH_KEYS.has(k))) {
      return { ok: false, status: 400, code: "bad", error: "crash entry has invalid keys" };
    }
    if (typeof item.site !== "number" || !Number.isSafeInteger(item.site) || item.site < 1) {
      return { ok: false, status: 400, code: "bad", error: "crash.site must be a positive numeric site id" };
    }
    if (!release.sites.has(item.site)) {
      return { ok: false, status: 400, code: "bad", error: `unlisted numeric site: ${item.site}` };
    }
    if (typeof item.code !== "string" || !manifest.errorCodes.has(item.code)) {
      return { ok: false, status: 400, code: "bad", error: `unlisted error code: ${item.code}` };
    }
    if (!isValidStep(item.n) || item.n < 1) {
      return { ok: false, status: 400, code: "bad", error: "crash.n must be a positive power-of-2 step" };
    }
    const pair = crashKey(item.site, item.code);
    if (seenCrash.has(pair)) return { ok: false, status: 400, code: "bad", error: "duplicate crash site/code" };
    seenCrash.add(pair);
  }

  return { ok: true, payload, bytes: rawText, dayInt };
}
