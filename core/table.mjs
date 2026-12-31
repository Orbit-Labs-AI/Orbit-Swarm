import { PROTOCOL, sha256 } from "./release.mjs";
import pkg from "../package.json" with { type: "json" };
import { commonParts, isList, schema as describe } from "./usage.mjs";
import { words } from "./words.mjs";
import { errors } from "./answer.mjs";

const ACTS = [["add", "create new make open start begin launch spawn invite register insert"], ["open", "create new make add start begin"], ["start", "create new make add open begin launch spawn run"], ["invite", "add create new"],
  ["drop", "delete remove rm del discard cancel forget"], ["close", "end finish stop kill quit terminate shut delete remove rm"], ["cut", "remove delete rm kick ban revoke"], ["stop", "cancel kill abort end"],
  ["show", "get view info cat describe status state inspect display details open"], ["list", "ls all index ps"], ["find", "search grep query lookup"], ["log", "history versions changes logs"],
  ["set", "edit update change modify configure config rename patch"], ["take", "claim grab pick"], ["give", "assign delegate reassign handoff transfer"], ["hand", "submit finish complete done deliver"],
  ["pass", "approve ok accept"], ["fail", "reject decline refuse"], ["accept", "approve merge"], ["decline", "reject refuse deny"], ["allow", "approve grant accept permit"], ["refuse", "reject deny decline"], ["deny", "revoke refuse"],
  ["hold", "pause suspend wait"], ["go", "resume continue unpause free unhold"], ["free", "resume continue unpause release go"], ["reopen", "back restore undo open"], ["retry", "again rerun repeat"], ["note", "comment"], ["resume", "reopen continue restart"], ["split", "divide decompose"], ["move", "transfer"], ["follow", "watch subscribe"]];
export const NOUNS = { issue: "task", ticket: "task", bug: "task", todo: "task", job: "run", container: "agent", session: "agent", worker: "agent", msg: "message", mail: "message", doc: "file", document: "file", artifact: "file", entry: "file", team: "zone", area: "zone", project: "zone", group: "zone", user: "member", person: "member", people: "member", error: "trouble", incident: "trouble", fault: "trouble", problem: "trouble", conversation: "talk", test: "check", pr: "repo", library: "vault" };
const AKA = { say: "post tell msg notify message.send message.post message.add send.message", ask: "question message.ask", answer: "reply respond vote message.reply message.answer", find: "search grep query lookup file.search file.find", read: "cat open file.read file.get file.cat file.show file.open", write: "save upload file.add file.write file.create file.new file.put file.edit file.upload", me: "whoami", "stats.show": "usage", "log.list": "log", "address.list": "who", state: "status", "task.take": "task.start task.begin", "task.pass": "task.approve", "agent.go": "agent.continue", "member.cut": "member.revoke", inbox: "mail" };

const commonNames = new Set(commonParts.map(p => p.option));
const command = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)?$/;
const fields = ["right", "say", "eg", "skill", "undo", "fresh", "final", "later", "waits", "holds", "secret",
  "issues", "tool", "quiet", "offline", "order", "means", "about"];

function check(fn, read) {
  if (!command.test(fn.name) || Object.hasOwn(Object.prototype, fn.name)) throw Error("reserved name " + fn.name);
  if (read && !fn.command) throw Error("a read needs a command");
  if (typeof fn.say !== "string" || !fn.say.trim() || fn.say.length > 90 || /[\r\n]/.test(fn.say)) throw Error("say needs one line of at most 90 characters");
  if (!Array.isArray(fn.eg) || !fn.eg.length || fn.eg.some(s => typeof s !== "string" || !s.startsWith("swarm "))) throw Error("give a working example in eg");
  if (fn.later && (fn.secret || fn.issues || fn.waits)) throw Error("a secret, one-time answer or waiting call cannot say later");
  for (const { option } of fn.parts) {
    if (!option) continue;
    if (!Object.hasOwn(words, option) && !fn.about?.[option]) throw Error("--" + option + " needs a sentence");
  }
  if (fn.tool && fn.tool !== true) {
    const keys = new Set(fn.parts.map(p => p.option ?? p.word));
    for (const key of fn.tool) if (!keys.has(key)) throw Error("unknown tool parameter " + key);
    for (const p of fn.parts) if (p.must && !fn.tool.includes(p.option ?? p.word)) throw Error("tool omits a required argument");
  }
}

function oldNames(was) {
  return Array.isArray(was) ? was : Object.entries(was ?? {}).map(([name, value]) => typeof value === "object" ? { ...value, name } : { name, until: value });
}

export function aliases(functions) {
  const real = new Set(functions.map(f => f.name)), explicit = new Map(), other = new Map();
  for (const fn of functions) {
    for (const alias of fn.aka ?? []) {
      if (!command.test(alias) || real.has(alias) || explicit.has(alias)) throw Error(fn.name + " cannot use alias " + alias);
      if (!fn.final) explicit.set(alias, fn.name);
    }
    if (fn.final) continue;
    const offer = name => {
      if (real.has(name)) return;
      other.set(name, other.has(name) && other.get(name) !== fn.name ? null : fn.name);
    };
    for (const alias of AKA[fn.name]?.split(" ") ?? []) offer(alias);
    for (const { name, option } of oldNames(fn.was)) if (!option && !name.startsWith("--")) offer(name);
    const [noun, action] = fn.name.split(".");
    for (const [act, others] of ACTS) if (act === action) for (const word of others.split(" ")) offer(noun + "." + word);
  }
  for (const [name, target] of other) if (target && !explicit.has(name)) explicit.set(name, target);
  return explicit;
}

function functionOf(fn, kind) {
  return { ...fn, kind, ...(kind === "read" && { name: fn.command, read: fn.name }) };
}

function functions(hub) {
  return [...Array.from(hub.verbs.values(), f => functionOf(f, "verb")),
    ...Array.from(hub.reads.values(), f => functionOf(f, "read"))].filter(f => f.name);
}

export function validate(hub, order) {
  const commands = functions(hub), keys = new Set(commands.map(fn => fn.name));
  for (const { m, verbs, reads } of order) {
    for (const [kind, entries] of [["verb", verbs], ["read", reads]]) for (const [key, op] of entries) {
      const fn = functionOf(op, kind);
      try {
        check(fn, kind === "read");
        if (keys.has(fn.name)) throw Error("command " + fn.name + " is declared twice");
      } catch (error) { throw Error(m.name + " " + key + ": " + error.message, { cause: error }); }
      keys.add(fn.name);
      commands.push(fn);
    }
  }
  if (commands.filter(f => f.tool).length > 9) throw Error("there can be only nine dedicated tools");
  aliases(commands);
}

function argument(p) {
  return { name: p.option ?? p.word, kind: p.many === "?" ? "flag" : p.kinds.join("|") || "name", must: p.must,
    option: !!p.option, list: isList(p), rest: !!p.rest, ...(p.preset !== undefined && { value: p.preset }) };
}

function stable(_, value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value;
}

export const canTransact = fn => !fn.waits && !fn.validate && !fn.near && !fn.far;
export const canPreview = fn => fn.kind === "verb" && !fn.secret && !fn.issues && (fn.waits ? fn.preview === true : fn.preview !== false);

export function table(hub, { visible, window, schema = false, version = pkg.version, protocol = PROTOCOL } = {}) {
  if (typeof visible !== "function") throw Error("table requires a visible function for this caller");
  const items = functions(hub).filter(fn => visible(fn) === true).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const cache = !schema && hub.live ? (hub.live.tableCache ??= new Map()) : null;
  const cacheKey = cache
    ? `${hub.verbs.size}:${hub.reads.size}:${hub.handles.size}|${version}|${protocol.min}:${protocol.max}|${items.map(f => f.name).join(",")}`
    : null;
  if (cacheKey && cache.has(cacheKey)) return cache.get(cacheKey);
  const names = new Map(items.map(fn => [fn.name, []]));
  for (const [alias, target] of aliases(items)) names.get(target).push(alias);
  const used = new Set(commonNames);
  const projected = items.map(fn => {
    const { name, kind, read, parts, args: usage = "" } = fn;
    const result = { name, kind, ...(read && { read }), usage, args: parts.map(argument), proof: fn.final ? "touch" : null };
    for (const key of fields) if (fn[key] !== undefined && typeof fn[key] !== "function") result[key] = fn[key];
    if (kind === "verb") {
      result.preview = canPreview(fn);
      for (const hook of ["near", "far", "validate"]) if (fn[hook]) result[hook] = true;
    }
    if (!result.skill && hub.modules[fn.module]?.skill) result.skill = hub.modules[fn.module].skill;
    if (result.undo && !names.has(result.undo)) delete result.undo;
    if (fn.was) result.was = oldNames(fn.was);
    result.aka = names.get(name).sort();
    for (const { option } of parts) if (option && Object.hasOwn(words, option)) used.add(option);
    if (schema) {
      result.schema = describe(parts, { ...words, ...fn.about });
      for (const arg of result.args) {
        const given = fn.boards?.[arg.name] ?? fn.offers?.[arg.name], board = typeof given === "string" ? given : given?.board;
        if (!window || !board || !result.schema.properties[arg.name] || !hub.modules.type.board(window, board)) continue;
        const types = hub.modules.type.list(window, board).filter(t => !t.abstract)
          .sort((a, b) => Number(a === a.program) - Number(b === b.program));
        result.schema.properties[arg.name].examples = types.map(t => t.scope ? t.scope + ":" + t.id : t.id);
      }
    }
    return result;
  });
  const shows = [];
  for (const [kind, { form, show }] of hub.handles) if (form instanceof RegExp && names.has(show))
    shows.push({ kind, form: form.source, show });
  const view = { version, protocol, functions: projected, words: Object.fromEntries([...used].sort().map(k => [k, words[k]])),
    errors, shows: shows.sort((a, b) => a.kind.localeCompare(b.kind)) };
  const result = { ...view, digest: sha256(JSON.stringify({ ...view, schema }, stable)) };
  if (cacheKey) {
    if (cache.size >= 32) cache.delete(cache.keys().next().value);
    cache.set(cacheKey, result);
  }
  return result;
}
