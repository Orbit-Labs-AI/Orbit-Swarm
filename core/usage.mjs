import { isAbsolute } from "node:path";
import { fail } from "./answer.mjs";
import { convert, duration, valid } from "./value.mjs";

export const sets = { FILTERS: "--zone:zone --machine:machine --period --type:type --since:time --until:time --limit:int --page --cluster:text --outside?" };
export const common = "--json? --dry? --room:int --as:person --once --help?";
const reserved = new Set(common.split(" ").map(t => t.slice(2).split(/[?:]/)[0]));
export const values = new Set("int num text time span flag json rule local".split(" "));
export const handles = new Set("zone task agent file place post message run check trouble notice person end resource address type machine case thing proof source".split(" "));
const typed = new Set("title why note goal text zh".split(" "));
const name = "[a-z][a-z0-9-]*";
const kind = "(?:" + name + "|\\(" + name + "(?:," + name + ")*\\)|--" + name + ")";
const kinds = "(?::(" + kind + "(?:\\|" + kind + ")*))?";
const word = new RegExp("^([<[])(" + name + ")" + kinds + "(\\.\\.\\.)?(?:=([^\\]\\s]+))?([>\\]])$");
const option = new RegExp("^--(" + name + ")(!)?" + kinds + "([?,*])?(?:=(\\S+))?$");

export const commonParts = parse(common, { system: true });
export function declare(usage = "", { extra = new Set() } = {}) {
  return parse(usage, { extra });
}

function parse(usage, { extra = new Set(), system }) {
  const parts = [], seen = new Set();
  let previous;
  for (const token of usage.trim().split(/\s+/).filter(Boolean).flatMap(t => Object.hasOwn(sets, t) ? sets[t].split(" ") : t)) {
    const o = option.exec(token), w = !o && word.exec(token);
    if (!o && (!w || (w[1] === "<") !== (w[6] === ">") || w[1] === "<" && w[5])) throw Error("cannot read " + token);
    const choices = ((o || w)[3] ?? "").split("|").filter(Boolean);
    const kinds = choices.filter(k => !k.startsWith("--")), instead = choices.filter(k => k.startsWith("--")).map(k => k.slice(2));
    const key = o ? o[1] : w[2], must = o ? !!o[2] : w[1] === "<", preset = (o || w)[5];
    const many = o ? o[4] ?? (kinds[0] === "flag" ? "?" : undefined) : undefined;
    if (!system && reserved.has(key)) throw Error("--" + key + " is a common option");
    if (seen.has(key)) throw Error(key + " stands twice");
    seen.add(key);
    if (Object.hasOwn(Object.prototype, key) || many === "?" && kinds.length && kinds[0] !== "flag") throw Error("cannot declare " + token);
    if (o && (instead.length || key.startsWith("no-"))) throw Error("cannot declare " + token);
    if (must && preset !== undefined) throw Error(token + " cannot require a preset");
    if (many !== "?" && !kinds.length && (handles.has(key) || extra.has(key))) throw Error(token + " needs a type");
    if (many !== "?" && typed.has(key) && (kinds.length !== 1 || kinds[0] !== "text")) throw Error(key + " must be text");
    for (const type of kinds) if (!type.startsWith("(") && !values.has(type) && !handles.has(type) && !extra.has(type))
      throw Error("unknown kind " + type + " in " + token);
    const part = { kinds, instead, type: kinds[0], must, preset };
    if (instead.length && (!kinds.length || new Set(instead).size !== instead.length)) throw Error("ambiguous alternatives in " + token);
    if (many && many !== "?" && kinds.includes("flag") || many === "?" && typed.has(key) && key !== "why")
      throw Error("invalid flag " + token);
    if (preset !== undefined) convert({ ...part, many, [o ? "option" : "word"]: key }, preset, { now: 0 });
    if (o) parts.push({ ...part, option: key, many });
    else {
      if (previous?.rest) throw Error(token + " stands behind a word that takes the rest");
      if (previous && !previous.must && (must || !previous.instead.length)) throw Error(token + " stands behind an optional word");
      previous = { ...part, word: key, rest: !!w[4] };
      parts.push(previous);
    }
  }
  for (const part of parts) for (const name of part.instead)
    if (!parts.some(p => p.option === name)) throw Error("missing alternative --" + name);
  return parts;
}

export const isList = p => p.many === "," || p.many === "*" || !!(p.rest && p.kinds.some(k => !values.has(k) && !k.startsWith("(")));

const commandWords = part => part.word === "command" && part.rest && part.type === "text";

function shape(kind) {
  if (kind?.startsWith("(")) return { type: "string", enum: kind.slice(1, -1).split(",") };
  if (kind === "int") return { type: "integer" };
  if (kind === "num") return { type: "number" };
  if (kind === "flag") return { type: "boolean" };
  if (kind === "json") return { type: "object" };
  return { type: "string" };
}

export function schema(parts, about = {}) {
  const properties = {}, required = [], allOf = [];
  for (const p of parts) {
    const key = p.word ?? p.option;
    const single = p.many === "?" ? shape("flag") : p.kinds.length > 1 ? { anyOf: p.kinds.map(shape) } : shape(p.type);
    const field = commandWords(p) ? { anyOf: [single, { type: "array", items: single, minItems: 2 }] } :
      isList(p) ? { type: "array", items: single, minItems: 1 } : single;
    if (p.preset !== undefined) {
      const value = single.type === "string" ? p.preset : convert(p, p.preset, { now: 0 });
      field.default = isList(p) ? [value] : value;
    }
    if (Object.hasOwn(about, key)) field.description = about[key];
    properties[key] = field;
    if (p.instead.length) {
      const choices = [key, ...p.instead].map(name => ({ required: [name] }));
      allOf.push({ oneOf: p.must ? choices : [...choices, { not: { anyOf: choices } }] });
    } else if (p.must) required.push(key);
  }
  return { type: "object", additionalProperties: false, properties,
    ...(required.length && { required }), ...(allOf.length && { allOf }) };
}

const startsAtDispatch = (fn, key, value) =>
  (key === "due" && (fn.name === "ask" || fn.name === "send") ||
   key === "at" && (fn.name === "say" || fn.name === "ask" || fn.name === "send")) &&
  typeof value === "string" && Number.isSafeInteger(duration(value));
const relativeEnd = (p, key, value) => p.type === "time" && key === "ends" &&
  typeof value === "string" && Number.isSafeInteger(duration(value));

// A relative expiry belongs to the issuer. Resolving an omitted one at the
// keyboard would change the call digest on every retry of a lost credential.
const defaultOf = (fn, p) => fn.issues && p.type === "time" && Number.isFinite(duration(p.preset)) ? undefined : p.preset;

export function bind(fn, parts, words, raw, { now = Date.now(), help = false } = {}) {
  const args = {};
  let cursor = 0;
  for (const p of parts) {
    const key = p.word ?? p.option;
    const alternatives = p.instead.filter(n => Object.hasOwn(raw, n));
    if (alternatives.length > 1) fail("usage", "give only one of " + p.instead.map(n => "--" + n).join(", "));
    if (alternatives.length) continue;
    let value = raw[key];
    if (p.word && cursor < words.length) {
      if (p.rest) {
        const left = words.slice(cursor);
        value = isList(p) || commandWords(p) && left.length > 1 ? left : left.join(" ");
        cursor = words.length;
      } else value = words[cursor++];
    }
    value ??= defaultOf(fn, p);
    if (value === undefined) {
      if (p.must && !help) {
        const label = p.word ? "<" + key + ">" : "--" + key;
        fail("usage", label + " is missing" + (fn.name === "answer" && key === "n" ? '; write the number without #: swarm answer 58 "…"' : ""));
      }
      continue;
    }
    const typed = v => startsAtDispatch(fn, key, v) || relativeEnd(p, key, v) ? v : convert(p, v, { now, means: fn.means?.[key] });
    args[key] = Array.isArray(value) ? value.map(typed) : typed(value);
  }
  if (cursor < words.length) fail("usage", "too many words for " + fn.name);
  return args;
}

export function partsOf(fn) {
  if (fn.parts) return fn.parts;
  const declared = Array.isArray(fn.args) ? fn.args.flatMap(a => a.kind?.split("|") ?? []) : [];
  const extra = new Set(declared.filter(k => k !== "name" && !values.has(k)));
  return declare(fn.usage ?? fn.args, { extra });
}

export const bindsCheckout = (fn, part) => fn.name === "repo.set" && (!part || part.option === "path" && part.type === "local");
const destinations = new Map([["read", "to"], ["repo.get", "folder"], ["vault.export", "to"], ["server.export", "directory"], ["server.handoff", "directory"], ["server.inherit", "directory"]]);
export const isDestination = (fn, part) => part.type === "local" && destinations.get(fn.command ?? fn.name) === (part.word ?? part.option);

export function argumentsOf(fn, given = {}, now = Date.now(), { resolveRelative = true } = {}) {
  const parts = partsOf(fn);
  let { args, words = [], options = {} } = given;
  if (Object.hasOwn(given, "args")) {
    if (Object.hasOwn(given, "words") || Object.hasOwn(given, "options") || !args || Array.isArray(args) || typeof args !== "object")
      fail("usage", "supply one argument object");
  } else {
    if (!Array.isArray(words) || words.some(v => typeof v !== "string") || !options || Array.isArray(options) || typeof options !== "object")
      fail("usage", "supply words and options");
    const raw = {};
    for (const [key, value] of Object.entries(options)) {
      const p = parts.find(p => p.option === key);
      if (!p) fail("usage", "unknown option --" + key);
      const list = [value].flat();
      if (list.some(v => typeof v !== "string" && !(p.many === "?" && typeof v === "boolean") && !Number.isFinite(v)))
        fail("usage", "--" + key + " needs a value");
      if (!isList(p) && Array.isArray(value)) fail("usage", "--" + key + " can stand there once");
      if (p.many === ",") raw[key] = list.flatMap(v => String(v).split(",").map(s => s.trim()));
      else if (p.many === "*") raw[key] = list.map(String);
      else raw[key] = String(value);
    }
    args = bind(fn, parts, words, raw, { now });
  }
  const result = {};
  for (const key of Object.keys(args)) if (!parts.some(p => (p.word ?? p.option) === key)) fail("usage", "unknown argument " + key);
  for (const p of parts) {
    const key = p.word ?? p.option, present = Object.hasOwn(args, key);
    if (bindsCheckout(fn, p)) {
      if (typeof args[key] !== "string" || !isAbsolute(args[key]) || args[key].includes("\0")) fail("usage", "give an absolute local repository path");
      result[key] = args[key];
      continue;
    }
    if (isDestination(fn, p)) {
      if (present) fail("usage", key + " belongs only on the calling machine");
      continue;
    }
    const choices = +present + p.instead.filter(name => Object.hasOwn(args, name)).length;
    if (choices > 1) fail("usage", key + " takes one alternative");
    if (!choices && p.must) fail("usage", key + " is missing");
    if (!present && (defaultOf(fn, p) === undefined || choices)) continue;
    const raw = present ? args[key] : convert(p, p.preset, { now });
    const value = resolveRelative && relativeEnd(p, key, raw) ? convert(p, raw, { now }) : raw;
    if (p.many === "," && Array.isArray(value) && value.some(v => typeof v === "string" && !v.trim()))
      fail("usage", "--" + key + " has an empty item");
    if (commandWords(p) && Array.isArray(value)) {
      if (value.length < 2 || !value[0] || !value.every(v => typeof v === "string" && !v.includes("\0")))
        fail("usage", "give an executable and its arguments");
      result[key] = value;
      continue;
    }
    if (isList(p) ? !Array.isArray(value) || !value.length || !value.every(v => valid(p, v)) : !valid(p, value) && !startsAtDispatch(fn, key, value) && !relativeEnd(p, key, value))
      fail("usage", key + " has the wrong kind");
    result[key] = value;
  }
  return result;
}
