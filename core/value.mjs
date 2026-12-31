import { fail } from "./answer.mjs";

const durations = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };

export function duration(text) {
  const match = /^(\d+(?:\.\d+)?)([smhdw])$/.exec(text);
  return match ? Number(match[1]) * durations[match[2]] : NaN;
}

function instant(text, now, since) {
  if (/^\d+$/.test(text)) return Number(text);
  const ms = duration(text);
  if (Number.isFinite(ms)) return since ? now - ms : now + ms;
  const clock = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (clock) {
    const d = new Date(now);
    d.setHours(+clock[1], +clock[2], 0, 0);
    if (since ? d > now : d < now) d.setDate(d.getDate() + (since ? -1 : 1));
    return d.getTime();
  }
  const date = /^(\d{4}-\d\d-\d\d)(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/.exec(text);
  if (!date || !Number.isFinite(Date.parse(date[1])) || new Date(date[1]).toISOString().slice(0, 10) !== date[1]) return NaN;
  return Date.parse(text.length === 10 ? text + "T00:00" : text);
}

export function json(text, label) {
  let value;
  try { value = JSON.parse(text); }
  catch { fail("usage", label + " takes a JSON object"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("usage", label + " takes a JSON object");
  return value;
}

export function convert(p, value, { now, means } = {}) {
  const key = p.word ?? p.option, label = p.word ? "<" + key + ">" : "--" + key;
  if (p.many === "?" || p.type === "flag") {
    if (!/^(yes|no|true|false|1|0)$/.test(value)) fail("usage", label + " is yes or no");
    return /^(yes|true|1)$/.test(value);
  }
  if (p.type === "int" || p.type === "num") {
    const percent = p.type === "num" && value.endsWith("%");
    const raw = percent ? value.slice(0, -1) : value;
    const number = Number(raw) / (percent ? 100 : 1);
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) || !Number.isFinite(number) || p.type === "int" && !Number.isSafeInteger(number))
      fail("usage", label + " takes a number");
    return number;
  }
  if (p.type === "time" || p.type === "span") {
    const n = p.type === "span" ? duration(value) : instant(value, now, key === "since");
    if (!Number.isSafeInteger(n)) fail("usage", label + " takes a " + (p.type === "time" ? "time" : "span such as 5m"));
    return n;
  }
  if (p.type === "json" && value !== "-") return json(value, label);
  if (p.type?.startsWith("(")) {
    const choices = p.type.slice(1, -1).split(",");
    const word = means && Object.hasOwn(means, value) ? means[value] : value;
    if (!choices.includes(word)) fail("usage", label + " is one of " + choices.join(", "), { option: key, choices });
    return word;
  }
  if (!p.type && (!value || value.length > 200 || /[\p{Cc}]/u.test(value))) fail("usage", label + " needs a name of up to 200 characters");
  return value;
}

function previous(type, value, label) {
  if (type === "json") {
    try { return JSON.parse(value); }
    catch { fail("usage", label + " takes JSON"); }
  }
  if (type === "time") {
    if ((label === "--at" || label === "--due" || label === "--ends") && (Number.isSafeInteger(duration(value)) || /^\d+ms$/.test(value))) return value;
    const at = instant(String(value), Date.now(), label === "--since");
    if (!Number.isSafeInteger(at)) fail("usage", label + " takes a time");
    return at;
  }
  if (type === "span") {
    const span = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)?$/.exec(value);
    const n = span && Number(span[1]) * ({ ms: 1, s: 1000, ...durations }[span[2] ?? "ms"]);
    if (!Number.isSafeInteger(n)) fail("usage", `${label} takes a span such as 5m`);
    return n;
  }
  if (type !== "int" && type !== "num") return value;
  const n = Number(value);
  if (!Number.isFinite(n) || type === "int" && !Number.isSafeInteger(n)) fail("usage", `${label} takes a number`);
  return n;
}

export function take(parts, { words = [], options = {} }) {
  const args = {}, left = [...words], known = new Set();
  for (const { word, option, type, rest, many, preset, must } of parts) {
    const name = word ?? option, label = word ? `<${word}>` : `--${option}`;
    if (option) known.add(option);
    let value = word ? rest ? left.splice(0).join(" ") : left.shift() : Object.hasOwn(options, option) ? options[option] : preset;
    if (value == null || word && value === "") {
      if (must) fail("usage", `${label} is missing`);
      continue;
    }
    if (many === "?") args[name] = value === true || value === "true" || value === "yes";
    else {
      const list = [value].flat();
      if (list.some(v => typeof v !== "string" && typeof v !== "number")) fail("usage", `${label} needs a value`);
      if (many === ",") value = list.flatMap(v => String(v).split(",")).map(s => s.trim()).filter(Boolean);
      else if (many === "*") value = list;
      else if (Array.isArray(value)) fail("usage", `${label} can stand there once`);
      args[name] = many ? value.map(v => previous(type, v, label)) : previous(type, value, label);
    }
  }
  if (left.length) fail("usage", `too many words: ${left.join(" ")}`);
  const strange = Object.keys(options).filter(name => !known.has(name));
  if (strange.length) fail("usage", `unknown: ${strange.map(name => "--" + name).join(", ")}`);
  return args;
}

export const entry = value => typeof value === "string" && /^(?:A\d+(?:@\d+)?|(?:file|entry)\/[^/]+|[a-z][\w-]*:\/.*)$/.test(value);
const object = v => v && typeof v === "object" && !Array.isArray(v);
const component = name => typeof name === "string" && name && !/[\\/\0]/.test(name) && ![".", "..", ".git", "node_modules"].includes(name);
const digest = v => typeof v.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(v.digest) && Number.isSafeInteger(v.bytes) && v.bytes >= 0;

function prepared(v) {
  if (!object(v) || !component(v.name)) return false;
  const n = Object.keys(v).length;
  if (typeof v.text === "string") return n === 2 && !v.text.includes("\r");
  if (!Array.isArray(v.files)) return n === 3 && digest(v);
  const seen = new Set();
  return n === 2 && v.files.length <= 2000 && v.files.every(f => {
    if (!object(f) || Object.keys(f).length !== 3 || !digest(f) || typeof f.path !== "string" || !f.path.split("/").every(component)) return false;
    const path = f.path.normalize("NFC");
    if (seen.has(path)) return false;
    seen.add(path);
    return true;
  });
}

export function valid(p, v) {
  if (p.many === "?") return typeof v === "boolean";
  if (!p.kinds.length) return typeof v === "string" && !!v && v.length <= 200 && !/[\p{Cc}]/u.test(v);
  if (p.kinds.includes("local")) return prepared(v) || p.kinds.includes("file") && entry(v);
  return p.kinds.some(k => {
    if (k === "flag") return typeof v === "boolean";
    if (k === "int" || k === "time" || k === "span") return Number.isSafeInteger(v) && (k !== "span" || v >= 0);
    if (k === "num") return Number.isFinite(v);
    if (k === "json") return !!object(v);
    if (k.startsWith("(")) return k.slice(1, -1).split(",").includes(v);
    if (k === "text" || k === "rule") return typeof v === "string";
    return typeof v === "string" && !!v && !/[\p{Cc}]/u.test(v) || Number.isSafeInteger(v) && v >= 0;
  });
}
