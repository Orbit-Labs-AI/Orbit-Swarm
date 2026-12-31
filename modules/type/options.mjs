import { isDeepStrictEqual } from "node:util";
import { compile, part } from "../../core/rule.mjs";
import { check, fields, narrow, object, own, refuse } from "./fields.mjs";

const orders = new Set(["less","more","up","on","off","part","kin","adds","and","or","fixed","finer","free","fields"]);
const structural = new Set(["rule","rules","patterns","conditions","fields","words","names"]);
export function declaration(name, d) {
  if (!object(d) || !orders.has(d.order) || !d.type || !d.about?.trim()) refuse(name + " needs type, order and about");
  if (d.order === "kin" && !d.kin) refuse(name + " needs its related board");
  if (structural.has(d.type)) return { ...d };
  const { value, min, max, choices, each, ...base } = d;
  const change = Object.fromEntries(Object.entries({ value, min, max, choices, each }).filter(([,x]) => x !== undefined && x !== null));
  return narrow(base, change, name, { rule: true });
}

function template(text, names, path) {
  if (typeof text !== "string") refuse(path + " needs text");
  const parts = [...text.matchAll(/\{([^{}]+)\}/g)].map(m => m[1]);
  for (const key of parts) if (!own(names,key)) refuse(path + ": there is no " + key + " to fill in");
  return parts;
}
function validateWords(change, names, path) {
  if (!object(change)) refuse(path + " needs words by language");
  for (const [lang, words] of Object.entries(change)) {
    if (!["en","zh"].includes(lang) || !object(words)) refuse(path + " needs en or zh");
    for (const key of Object.keys(words)) if (!["title","why"].includes(key)) refuse(path + " has no " + key);
    template(words.title, names, path);
    template(words.why, names, path);
  }
}
function join(old, added, order) {
  return old === undefined || order === "free" ? added : "(" + old + ") " + order + " (" + added + ")";
}
function extend(previous = {}, change, type, path, facts) {
  if (!object(change)) refuse(path + " needs names");
  const next = { ...previous };
  for (const [key, value] of Object.entries(change)) {
    if (!/^[a-zA-Z_][\w-]*$/.test(key) || key === "__proto__") refuse(path + ": invalid name " + key);
    if (type === "patterns" && (own(facts,key) || typeof value !== "string" || value.length > 500)) refuse(path + ": invalid or protected measurement " + key);
    if (type === "rules" && typeof value !== "string") refuse(path + "." + key + " needs a rule");
    if (own(next,key)) {
      if (type !== "rules") refuse(path + "." + key + " is set by its base");
      next[key] = join(next[key], value, "and");
    } else next[key] = value;
  }
  return next;
}
function plain(d, v, path) {
  switch (d.order) {
    case "less": return { value: v, max: v };
    case "more": return v === null ? { value: null } : { value: v, min: v };
    case "up": {
      const rank = d.choices.indexOf(v);
      if (rank < 0) refuse(path + " needs one of " + d.choices.join(", "));
      return { value: v, choices: d.choices.slice(rank) };
    }
    case "on": case "off": return v === (d.order === "on") ? { value: v, choices: [v] } : { value: v };
    case "part": return { value: v, choices: d.type === "list" ? v : [v] };
    case "fixed": return { value: v, fixed: true };
    default: return { value: v };
  }
}

function network(old, change, path) {
  const explicit = object(change), v = explicit ? change.value ?? old.value : change;
  const choices = explicit && change.choices ? change.choices : old.choices;
  if (explicit && Object.keys(change).some(k => !["value","choices"].includes(k))) refuse(path + " needs value or choices");
  if (!Array.isArray(choices) || !choices.length || choices.some(x => !old.choices.includes(x))) refuse(path + " cannot widen net");
  const hosts = Array.isArray(v);
  if (hosts) {
    if (!v.length || v.some(x => typeof x !== "string" || !x.length || old.hosts && !old.hosts.includes(x)) ||
        !old.hosts && !old.choices.includes("all")) refuse(path + " cannot widen hosts");
  } else if (!choices.includes(v)) refuse(path + " cannot widen net");
  if (explicit) return { ...old, value: v, choices };
  const rank = hosts ? "local" : v;
  return { ...old, value: v, choices: choices.slice(choices.indexOf(rank)), hosts: hosts ? v : undefined };
}

function variables(old, change, path) {
  const value = object(change) ? change.value : change;
  if (!Array.isArray(value) || object(change) && Object.keys(change).some(k => k !== "value")) refuse(path + " needs variable names");
  const names = new Set(), pass = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !/^[A-Za-z_]\w*(?:=.*)?$/.test(entry)) refuse(path + " needs variable names");
    const name = entry.split("=")[0];
    if (names.has(name)) refuse(path + " has duplicate variable " + name);
    names.add(name);
    if (entry !== name) continue;
    if (old.choices && !old.choices.includes(name)) refuse(path + " cannot add " + name);
    pass.push(name);
  }
  return { ...old, value, choices: object(change) ? old.choices : pass };
}

export function merge(d, old, change, path, ctx) {
  const { file, conf, schema, lookup, readers, trusted = false } = ctx;
  const from = file.id, names = { ...conf.facts, ...schema };
  if (file.board === "env" && path.endsWith(" net") && d.choices?.includes("all")) return { ...network(old, change, path), from };
  if (file.board === "env" && path.endsWith(" vars")) return { ...variables(old, change, path), from };
  if (d.type === "fields") {
    const reply = fields(old?.value, change, path, { outer: schema, taken: conf.reserved, limit: 10, readers, from, trusted });
    for (const [k, kind] of [["choice","one"],["done","flag"]]) if (reply[k] && reply[k].type !== kind) refuse(path + "." + k + " stays " + kind);
    return { ...d, value: reply, from };
  }
  if (d.type === "rule") {
    if (typeof change !== "string") refuse(path + " needs a rule");
    return { ...d, rule: join(old?.rule, change, d.order), from };
  }
  if (["rules","patterns","names"].includes(d.type)) return { ...d, value: extend(old?.value, change, d.type, path, names), from };
  if (d.type === "words") { validateWords(change, names, path); return { ...d, value: change, from }; }
  if (d.type === "template") {
    const used = template(change, names, path);
    if (d.order === "finer") {
      if (/\}[^:@/]*\{/.test(change)) refuse(path + ": separate placeholders with :, @ or /");
      if (old?.value) {
        const prior = template(old.value, names, path);
        for (const name of prior) if (!used.includes(name)) refuse(path + " has to keep {" + name + "}");
        if (!change.startsWith(old.value.split("{")[0])) refuse(path + " has to keep its prefix");
      }
    }
  }
  if (d.order === "adds") {
    if (change == null || object(change)) refuse(path + " needs entries");
    const value = [...old?.value ?? [], ...[change].flat()];
    if (d.type === "conditions") {
      if (!value.every(x => typeof x === "string" && x.trim())) refuse(path + " needs conditions");
    } else check(d, value, path, {}, { trusted });
    return { ...d, value, from };
  }
  if (d.order === "kin") {
    const preset = object(change), value = preset ? change.value : change;
    if (preset && Object.keys(change).some(k => k !== "value")) refuse(path + " needs a type name");
    const parent = lookup(d.kin,value);
    if (old?.only && !parent.chain.includes(old.only)) refuse(path + ": " + value + " is not based on " + old.only);
    return { ...d, value, only: preset ? old?.only : parent.chain.at(-1), pin: parent.chain.at(-1), digest: parent.digest, startsDigest: parent.starts, launches: parent.launches, from };
  }
  if (d.type === "one" && typeof change === "boolean") change = change ? "yes" : "no";
  if (d.type === "list" && typeof change === "string") change = [change];
  const explicit = object(change) && d.type !== "parts";
  if (explicit) for (const key of Object.keys(change)) if (!["value","min","max","choices"].includes(key)) refuse(path + " has no " + key);
  const narrowed = narrow(old ?? d, explicit ? change : plain(d,change,path), path, { rule: true, readers, trusted });
  if (d.order === "fixed" && own(narrowed,"value")) narrowed.fixed = true;
  if (d.order === "more" && change === null) narrowed.onlyNone = true;
  return { ...narrowed, from };
}

export function take(d, given, path, lookup, now) {
  if (d.type === "time") {
    const value = given ?? d.value;
    return value == null ? undefined : check(d, value, path, {}, { now, upcoming: true });
  }
  if (given === undefined) return own(d, "value") ? d.value : d.rule;
  if (d.order === "kin") {
    const type = lookup(d.kin, given);
    if (d.only && !type.chain.includes(d.only)) refuse(path + " requires " + d.only);
    return given;
  }
  if (path.endsWith(" net") && d.choices?.includes("local")) return network(d, given, path).value;
  if (path.endsWith(" vars") && d.type === "list") return variables(d, given, path).value;
  if (d.order === "adds" || d.order === "finer" || structural.has(d.type) || d.starts) {
    if (!isDeepStrictEqual(given, d.value)) refuse(path + " is set by its type");
    return d.value;
  }
  return check(d, given, path);
}
function kind(f) {
  if (f.type === "one" && f.choices) return { one: f.choices };
  if (f.type === "list") return { list: f.each ? kind(f.each) : "text" };
  if (f.type === "ref") return { is: "text", parts: "any" };
  if (["number","span","time","count"].includes(f.type)) return "number";
  return f.type === "flag" ? "flag" : "text";
}
const kinds = fields => Object.fromEntries(Object.entries(fields).map(([k,f]) => [k,kind(f)]));

export function expressions(conf, type, external) {
  const { rules } = type;
  const names = { ...conf.facts, ...kinds(type.fields) };
  if (names.replies && rules.reply?.value) names.replies = { list: { parts: { ...names.replies.list.parts, ...kinds(rules.reply.value) } } };
  for (const k of Object.keys(rules.find?.value ?? {})) names[k] = "number";
  for (const line of rules.done?.value ?? []) {
    const k = line.split(":")[0];
    if (own(names,k)) refuse("a condition cannot shadow " + k);
    names[k] = { is: "flag", parts: "any" };
  }
  const taskId = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*-[1-9]\d*$/;
  const shape = (path, at) => {
    const [root, ...rest] = path;
    const letter = /^([A-Za-z])\d+$/.exec(root);
    const fullTask = !letter && taskId.test(root);
    const pub = external.get(letter?.[1] ?? (fullTask ? "T" : root));
    if (pub && !own(names,root)) return (letter || fullTask ? rest : rest.slice(-1)).reduce((k,w) => part(k,w,at), pub.kind);
    return path.reduce((k,w) => part(k,w,at), { parts: names });
  };
  const compiled = new Map();
  for (const [key,d] of Object.entries(rules)) {
    try {
      if (d.rule !== undefined) compiled.set(key, compile(d.rule, { shape, gives: d.gives }));
      if (d.type === "rules") for (const [k,source] of Object.entries(d.value ?? {})) compiled.set(key + "." + k, compile(source, { shape }));
    } catch (error) { refuse(type.id + " " + key + ": " + error.message); }
  }
  return { compiled, shape };
}
