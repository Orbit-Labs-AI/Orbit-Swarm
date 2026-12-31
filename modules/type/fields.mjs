import { isDeepStrictEqual } from "node:util";
import { createContext, Script } from "node:vm";
import { functions } from "../../core/rule.mjs";
import { span as lasting } from "../../core/text.mjs";

export const object = x => x !== null && typeof x === "object" && !Array.isArray(x);
export const own = Object.hasOwn;
export function refuse(message, code = "content") {
  throw Object.assign(new Error(message), { code });
}
const words = new Set(["now","true","false","none","and","or","not","in", ...Object.keys(functions)]);
const extra = {
  text: ["min","max","match"], number: ["min","max"], flag: [], time: [], span: ["min","max"],
  count: ["min","max"], one: ["choices","of"], list: ["min","max","each"], ref: ["kinds"], address: []
};
const kinds = { T: "task", M: "message", "#": "message", A: "file", R: "run", C: "check" };
const valid = new Set([...Object.values(kinds), "type"]);
const duration = { ms: 1, s: 1000, m: 60000, min: 60000, h: 3600000, d: 86400000, w: 604800000 };
export function span(x) {
  if (Number.isSafeInteger(x)) return x;
  const m = /^(\d+)(ms|s|m|min|h|d|w)$/.exec(x);
  return m ? Number(m[1]) * duration[m[2]] : NaN;
}
const amount = (kind, n) => kind === "span" ? lasting(n) : n;
const matches = new Script('new RegExp("^(?:" + pattern + ")$", "u").test(value)');
const cpuTime = typeof process.threadCpuUsage === "function" ? process.threadCpuUsage : process.cpuUsage;
const PATTERN_CPU_MS = 20;
const PATTERN_WALL_MS = 250;
const PATTERN_TRIES = 3;
let patternCtx;
function testPattern(pattern, value, ctx = {}) {
  if (ctx?.trusted) return new RegExp("^(?:" + pattern + ")$", "u").test(value);
  let cpuMs = 0;
  for (let attempt = 0; attempt < PATTERN_TRIES; attempt++) {
    patternCtx ??= createContext(Object.create(null));
    patternCtx.pattern = pattern;
    patternCtx.value = value;
    const before = cpuTime();
    try {
      const matched = matches.runInContext(patternCtx, { timeout: PATTERN_WALL_MS });
      const used = cpuTime(before);
      cpuMs += (used.user + used.system) / 1000;
      if (cpuMs >= PATTERN_CPU_MS) refuse("patterns exceeded their time limit");
      return matched;
    } catch (err) {
      const used = cpuTime(before);
      cpuMs += (used.user + used.system) / 1000;
      if (err.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
        patternCtx = null;
        if (cpuMs >= PATTERN_CPU_MS || attempt === PATTERN_TRIES - 1) refuse("patterns exceeded their time limit");
        continue;
      }
      throw err;
    } finally {
      if (patternCtx) { patternCtx.pattern = ""; patternCtx.value = ""; }
    }
  }
  refuse("patterns exceeded their time limit");
}

function convert(f, value, context) {
  if (f.type === "span") return span(value);
  if (typeof value !== "string") return value;
  if (f.type === "time") {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN;
    if (context.preset && context.fromPreset !== false) return value;
    const now = context.now ?? Date.now(), date = new Date(now), [hours, minutes] = value.split(":").map(Number);
    date.setHours(hours, minutes, 0, 0);
    if (context.upcoming && date.getTime() <= now) date.setDate(date.getDate() + 1);
    return date.getTime();
  }
  if (f.type === "count" && (value === "all" || /^(?:[1-9]\d?|100)%$/.test(value))) {
    if (!Number.isSafeInteger(context.readers) || context.preset && !context.readers) return value;
    return value === "all" ? context.readers : Math.ceil(Number.parseInt(value, 10) * context.readers / 100);
  }
  if (f.type === "number" && /^-?\d+(?:\.\d+)?%?$/.test(value)) return Number.parseFloat(value) / (value.endsWith("%") ? 100 : 1);
  if (f.type === "count" && /^\d+$/.test(value)) return Number(value);
  if (f.type === "flag" && (value === "yes" || value === "no")) return value === "yes";
  if (f.type === "list") {
    if (!value.startsWith("[")) return value.split(",");
    try { return JSON.parse(value); }
    catch { refuse("expected a JSON list"); }
  }
  return value;
}

export function check(f, input, path, data = {}, ctx = {}) {
  if (input === null && f.order === "more") return null;
  const x = convert(f, input, ctx);
  if (f.onlyNone || f.fixed && own(f, "value") && !isDeepStrictEqual(x, convert(f, f.value, ctx))) refuse(path + " is fixed by its base");
  const invalid = () => refuse(path + " is no " + f.type);
  let size;
  switch (f.type) {
    case "count":
      if (typeof x === "string" && ctx.preset && /^(all|(?:[1-9]\d?|100)%)$/.test(x)) return x;
      if (!Number.isSafeInteger(x) || x < 1) invalid();
      size = x;
      break;
    case "number": if (!Number.isFinite(x)) invalid(); size = x; break;
    case "span": if (!Number.isSafeInteger(x) || x < 0) invalid(); size = x; break;
    case "time":
      if (typeof x === "string" && ctx.preset && ctx.fromPreset !== false && /^([01]\d|2[0-3]):[0-5]\d$/.test(x)) return x;
      if (!Number.isSafeInteger(x)) invalid();
      break;
    case "flag": if (typeof x !== "boolean") invalid(); break;
    case "one": case "command": case "text": case "template":
      if (typeof x !== "string") invalid();
      size = [...x].length;
      for (const m of f.match ?? []) if (!testPattern(m, x, ctx)) refuse(path + " does not look like " + m);
      break;
    case "address":
      if (typeof x !== "string" || !/^@[\w.*-]+(\/[\w*-]+)?$/.test(x)) invalid();
      break;
    case "ref": {
      if (typeof x !== "string" || !/^(?:[TMRC#]\d+|A\d+(?:@\d+)?|[a-z]+\/(?:[\w.-]*:)?[a-z][\w-]*(?:@\d+)?)$/.test(x)) invalid();
      if (f.kinds && !f.kinds.includes(kinds[x[0]] ?? "type")) refuse(path + " needs " + f.kinds.join(" or "));
      break;
    }
    case "list": if (!Array.isArray(x)) invalid(); size = x.length; break;
    case "parts": {
      if (!object(x)) invalid();
      return fill(f.parts, x, ctx, path);
    }
    default: invalid();
  }
  if (size < f.min) refuse(path + ": " + amount(f.type, size) + " is below " + amount(f.type, f.min));
  if (size > f.max) refuse(path + ": " + amount(f.type, size) + " is above " + amount(f.type, f.max));
  const choices = f.of ? data[f.of] ?? [] : f.choices;
  if (choices) for (const item of f.type === "list" ? x : [x]) if (!choices.includes(item))
    refuse(path + ": " + JSON.stringify(item) + " is none of " + choices.join(", "));
  if (f.type === "list") return x.map((entry, i) => check(f.each ?? { type: "text" }, entry, path + "[" + i + "]", data, ctx));
  return x;
}

export function narrow(base, change, path, { rule = false, readers, trusted = false } = {}) {
  if (!object(change)) refuse(path + " needs an object");
  const next = { ...base, ...change }, kind = next.type;
  if (!own(extra, kind) && !(rule && ["parts","command","template"].includes(kind))) refuse(path + ": there is no kind " + kind);
  const allowed = ["type","value","must","fixed","about","zh", ...extra[kind] ?? []];
  if (rule) allowed.push("choices", "parts");
  for (const k of Object.keys(change)) {
    if (!allowed.includes(k)) refuse(path + ": there is no " + k + " for " + kind);
    if (base.fixed && !["about","zh"].includes(k) && !isDeepStrictEqual(base[k], change[k])) refuse(path + " is fixed by its base");
  }
  if (base.type && kind !== base.type) refuse(path + " stays " + base.type);
  for (const k of ["must","fixed"]) if (own(change,k) && typeof change[k] !== "boolean") refuse(path + " needs a flag for " + k);
  if (base.must && !next.must) refuse(path + " must be given, as in its base");
  for (const k of ["min","max"]) if (own(change,k)) {
    if (kind === "span") next[k] = span(change[k]);
    if (!Number.isFinite(next[k]) || (kind !== "number" && (!Number.isSafeInteger(next[k]) || next[k] < 0))) refuse(path + " has invalid " + k);
    if (k === "min" ? next[k] < base[k] : next[k] > base[k]) refuse(path + ": " + amount(kind, next[k]) + (k === "min" ? " is below " : " is above ")
      + amount(kind, base[k]) + ", the " + (k === "min" ? "least" : "most") + " that " + (base.from ?? "the board") + " allows");
  }
  if (next.min > next.max) refuse(path + " has no value between its limits");
  if (base.of && next.of !== base.of) refuse(path + " chooses from " + base.of);
  for (const k of ["choices","kinds"]) if (own(change,k)) {
    const set = next[k];
    if (!Array.isArray(set) || !set.length && kind !== "list" || new Set(set).size !== set.length ||
        set.some(x => typeof x !== (kind === "flag" ? "boolean" : "string") || k === "kinds" && !valid.has(x) || base[k] && !base[k].includes(x)))
      refuse(path + ": " + k + " can only shrink");
  }
  if (kind === "one" && !next.kin && (!next.choices === !next.of || own(next,"of") && typeof next.of !== "string")) refuse(path + " needs choices or of, never both");
  if (own(change, "match")) {
    const added = [change.match].flat();
    if (!added.length) refuse(path + " needs a pattern");
    for (const m of added) {
      if (typeof m !== "string" || m.length > 500 || !trusted && /\([^)]*[+*|{][^)]*\)[+*{]/.test(m)) refuse(path + ": invalid or unsafe pattern");
      if (trusted) new RegExp("^(?:" + m + ")$", "u");
      else testPattern(m, "a".repeat(256) + "!", {});
    }
    next.match = [...base.match ?? [], ...added];
  }
  if (own(change, "each")) next.each = narrow(base.each ?? {}, change.each, path + ".each", { rule, readers, trusted });
  if (own(next, "value") && !next.of) {
    if (next.value == null && !rule && !next.must) return next;
    const value = check(next, next.value, path + " preset", {}, { readers, preset: true, trusted });
    if (!(["count","time"].includes(kind) && typeof next.value === "string")) next.value = value;
  }
  return next;
}

export function fields(base = {}, changes = {}, path = "fields", { taken = [], outer = {}, readers, from, limit = 20, trusted = false } = {}) {
  if (!object(changes)) refuse(path + " needs fields");
  const all = { ...base };
  for (const [key, change] of Object.entries(changes)) {
    const p = path + "." + key;
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(key) || words.has(key) || taken.includes(key)) refuse(p + ": choose another name");
    all[key] = { ...narrow(own(base,key) ? base[key] : {}, change, p, { readers, trusted }), from };
  }
  if (Object.keys(all).length > limit) refuse(path + " allows at most " + limit + " fields");
  for (const [k, f] of Object.entries(all)) if (f.of) {
    if (own(outer, f.of) && own(all, f.of)) refuse(path + "." + k + " has ambiguous options " + f.of);
    const source = all[f.of] ?? outer[f.of];
    if (source?.type !== "list" || source.each && source.each.type !== "text") refuse(path + "." + k + " needs a list of options in " + f.of);
    if (own(f,"value")) check(f, f.value, path + "." + k, { [f.of]: source.value }, { trusted });
  }
  return all;
}

export function fill(spec, given = {}, context = {}, name = "item") {
  if (!object(given)) refuse(name + " needs field values");
  const data = {}, ctx = { ...context };
  for (const k of Object.keys(given)) if (!own(spec,k)) refuse("a " + name + " has " + (Object.keys(spec).join(", ") || "no fields") + ", not " + k);
  for (const [k,f] of Object.entries(spec)) {
    const has = own(given, k);
    const value = has ? given[k] : f.value ?? null;
    if (value == null && f.must) refuse("a " + name + " needs " + k + ": --set " + k + "=…");
    const fieldCtx = ctx.preset ? { ...ctx, fromPreset: !has } : ctx;
    data[k] = value == null || f.of ? value ?? null : check(f, value, k, data, fieldCtx);
  }
  for (const [k,f] of Object.entries(spec)) if (f.of && data[k] !== null) data[k] = check(f,data[k],k,{ ...ctx.outer, ...data },ctx);
  return data;
}
