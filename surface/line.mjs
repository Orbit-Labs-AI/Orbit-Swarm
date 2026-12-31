import { displayPage, fail } from "../core/answer.mjs";
import { bind, commonParts, partsOf, isList } from "../core/usage.mjs";
import { canPreview, NOUNS } from "../core/table.mjs";
import { convert } from "../core/value.mjs";
import { missingCommand } from "./local.mjs";
export { missingCommand, preflight, prepare } from "./local.mjs";

const commonOptions = new Map(commonParts.map(p => [p.option, p]));
const looks = /^--([a-z][a-z0-9-]*)(?:=([\s\S]*))?$/;
const formOf = arg => arg === "-h" ? "--help" : arg;
const normalize = word => word?.toLowerCase().replaceAll("_", "-");
const one = w => w?.endsWith("ies") ? w.slice(0, -3) + "y" : /(?:ss|us|is)$/.test(w) ? w : w?.replace(/s$/, "");

function distance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return Infinity;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] !== b[j - 1]));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
      d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

export function near([a, b], names, group) {
  const said = b ? a + "." + b : a, most = Math.min(2, Math.max(1, Math.floor(said.length / 4)));
  const scores = names.map(n => [distance(n.includes(".") ? said : a, n), n]).filter(([d]) => d <= most);
  if (!scores.length) return group ? names.filter(n => n.startsWith(group + ".")).slice(0, 12) : [];
  const best = Math.min(...scores.map(([d]) => d));
  return scores.filter(([d]) => d === best).map(([, n]) => n);
}

const indexes = new WeakMap();
function index(table) {
  if (indexes.has(table)) return indexes.get(table);
  const real = new Map(), aliases = new Map(), nouns = new Set();
  for (const fn of table.functions) {
    real.set(fn.name, fn);
    if (fn.name.includes(".")) nouns.add(fn.name.split(".")[0]);
    if (!fn.final) for (const name of fn.aka ?? []) aliases.set(name, fn);
  }
  const result = { real, aliases, nouns, shows: table.shows?.map(({ form, show }) => [new RegExp(form), real.get(show)]) ?? [] };
  indexes.set(table, result);
  return result;
}

function resolve(table, first, second) {
  const { real, aliases, nouns, shows } = index(table);
  const a = normalize(first), b = normalize(second);
  if (!a) fail("usage", "give a command: swarm help");
  const noun = s => nouns.has(s) ? s : nouns.has(one(s)) ? one(s) : Object.hasOwn(NOUNS, one(s)) ? NOUNS[one(s)] : undefined;
  const left = noun(a), right = noun(b);
  const tries = [
    [b && a + "." + b, 2, true], [a, 1, true],
    [a.includes(":") && a.replace(":", "."), 1], [a.includes("-") && a.replace("-", "."), 1],
    [left && b && left + "." + b, 2],
    [right && right + "." + (a === "show" && one(b) !== b ? "list" : a), 2],
    [left && (!b || b.startsWith("-")) && (real.has(left + ".list") ? left + ".list" : left + ".show"), 1],
    [one(a), 1]
  ];
  for (const [key, used, direct] of tries) {
    if (!key) continue;
    const fn = real.get(key) ?? aliases.get(key);
    if (!fn || fn.final && !direct) continue;
    return { fn, used, ...(direct && real.has(key) ? {} : { alias: used === 2 ? a + " " + b : a }) };
  }
  const id = a === "show" ? second : first;
  const matches = shows.filter(([form, fn]) => fn && !fn.final && id && form.test(id));
  if (matches.length === 1) return { fn: matches[0][1], used: a === "show" ? 1 : 0 };
  const closest = near([a, b], [...real.keys()], left ?? right);
  missingCommand(table, closest.length ? "unknown command; near: " + closest.join(", ") : "unknown command: swarm help", { near: closest });
}

export function matchCommand(table, argv) {
  let i = 0;
  while (i < argv.length && looks.test(formOf(argv[i]))) {
    const [, key, joined] = looks.exec(formOf(argv[i]));
    const no = key.startsWith("no-"), p = commonOptions.get(no ? key.slice(3) : key);
    i += p && p.many !== "?" && joined === undefined ? 2 : 1;
  }
  const first = argv[i], second = argv[i + 1];
  const { real, aliases, nouns, shows } = index(table);
  const a = normalize(first), b = normalize(second);
  if (!a) return null;
  const noun = s => nouns.has(s) ? s : nouns.has(one(s)) ? one(s) : Object.hasOwn(NOUNS, one(s)) ? NOUNS[one(s)] : undefined;
  const left = noun(a), right = noun(b);
  const tries = [
    [b && a + "." + b, 2, true], [a, 1, true],
    [a.includes(":") && a.replace(":", "."), 1], [a.includes("-") && a.replace("-", "."), 1],
    [left && b && left + "." + b, 2],
    [right && right + "." + (a === "show" && one(b) !== b ? "list" : a), 2],
    [left && (!b || b.startsWith("-")) && (real.has(left + ".list") ? left + ".list" : left + ".show"), 1],
    [one(a), 1]
  ];
  for (const [key, , direct] of tries) {
    if (!key) continue;
    const fn = real.get(key) ?? aliases.get(key);
    if (!fn || fn.final && !direct) continue;
    return fn;
  }
  const id = a === "show" ? second : first;
  const matches = shows.filter(([form, fn]) => fn && !fn.final && id && form.test(id));
  return matches.length === 1 ? matches[0][1] : null;
}

function option(argv, i, options, values, name, old) {
  const [, key, joined] = looks.exec(formOf(argv[i]));
  const no = key.startsWith("no-"), original = no ? key.slice(3) : key, p = options.get(original);
  if (!p || no && p.many !== "?") fail("usage", name + " has no option --" + key + "; to include it in the text put -- before it", { option: key });
  const target = p.option;
  if (target !== original) old.push("--" + original);
  if (Object.hasOwn(values, target) && !isList(p)) fail("usage", "--" + target + " can stand there once");
  if (p.many === "?") {
    if (no && joined !== undefined) fail("usage", "--" + key + " takes no value");
    values[target] = no ? false : joined ?? true;
  } else {
    if (joined === undefined && (i + 1 === argv.length || looks.test(formOf(argv[i + 1])) || argv[i + 1] === "--")) {
      if (name === "trouble.send" && key === "preview") return i;
      fail("usage", "--" + key + " needs a value");
    }
    const value = joined ?? argv[++i];
    if (p.many === ",") {
      const list = value.split(",").map(v => v.trim());
      if (list.includes("")) fail("usage", "--" + key + " has an empty item");
      (values[target] ??= []).push(...list);
    } else if (p.many === "*") (values[target] ??= []).push(value);
    else values[target] = value;
  }
  return i;
}

const declarations = new WeakMap();
function definition(fn) {
  if (declarations.has(fn)) return declarations.get(fn);
  const parts = partsOf(fn);
  const options = new Map(commonOptions);
  if (fn.kind === "read") options.set("page", { option: "page" });
  for (const p of parts) if (p.option) options.set(p.option, p);
  const changes = fn.final || !Array.isArray(fn.was) ? [] : fn.was;
  for (const { name, to } of changes) if (name.startsWith("--") && to?.startsWith("--") && options.has(to.slice(2)) && !options.has(name.slice(2)))
    options.set(name.slice(2), options.get(to.slice(2)));
  const result = { parts, options, changes };
  declarations.set(fn, result);
  return result;
}

export function parse(table, argv, { now = Date.now() } = {}) {
  const raw = {}, form = {}, args = {}, words = [];
  let i = 0;
  while (i < argv.length && looks.test(formOf(argv[i]))) i = option(argv, i, commonOptions, raw, "swarm") + 1;
  if (i === argv.length && raw.help === true) return { name: "help", args, form: { help: true } };
  const { fn, used, alias } = resolve(table, argv[i], argv[i + 1]);
  const { parts, options, changes } = definition(fn), old = [];
  for (i += used; i < argv.length; i++) {
    if (argv[i] === "--") { words.push(...argv.slice(i + 1)); break; }
    if (!looks.test(formOf(argv[i]))) words.push(argv[i]);
    else i = option(argv, i, options, raw, fn.name, old);
  }
  for (const p of commonParts) if (Object.hasOwn(raw, p.option)) form[p.option] = convert(p, raw[p.option], { now });
  if (form.room !== undefined && (form.room < 100 || form.room > 20000)) fail("usage", "--room takes 100 to 20000 tokens");
  if (fn.kind === "read" && raw.page !== undefined) {
    const display = displayPage.exec(raw.page);
    if (display) {
      if (form.json) fail("usage", "a text page needs a text answer");
      form.page = raw.page;
      if (display[1]) raw.page = display[1];
      else delete raw.page;
    }
    if (raw.page !== undefined && !parts.some(p => p.option === "page")) fail("usage", "invalid page");
  }
  if (form.as && fn.kind === "verb") fail("usage", "--as is only for reads");
  if (form.dry && !canPreview(fn)) fail("usage", fn.name + " has no preview");
  for (const { name, option, to } of changes) if (option && to) {
    const key = option.replace(/^--/, "");
    const change = value => {
      if (value !== name) return value;
      old.push(name);
      return to;
    };
    if (Object.hasOwn(raw, key)) raw[key] = Array.isArray(raw[key]) ? raw[key].map(change) : change(raw[key]);
  }
  if (alias === "usage" && fn.name === "stats.show" && !words.length) words.push("usage");
  Object.assign(args, bind(fn, parts, words, raw, { now, help: form.help }));
  return { name: fn.name, args, form, ...(alias && { alias }), ...(old.length && { old }) };
}

export function lex(line, { batch = false } = {}) {
  const argv = [];
  let word, as;
  function push() {
    if (word !== undefined) argv.push(word);
    word = undefined;
  }
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (/\s/.test(c)) { push(); continue; }
    if (batch && c === "#" && word === undefined) break;
    word ??= "";
    if (c !== "'" && c !== '"') { word += c; continue; }
    while (line[++i] !== c) {
      if (i >= line.length) fail("usage", "a " + c + " is never closed");
      if (c === '"' && line[i] === "\\" && /["\\]/.test(line[i + 1])) i++;
      word += batch && c === "'" && line[i] === "$" ? "$$" : line[i];
    }
  }
  push();
  if (!batch) return argv;
  if (argv[1] === "=") {
    if (!/^[a-z][a-z0-9-]*$/.test(argv[0]) || argv.length < 3) fail("usage", "an assignment needs a name and a command");
    as = argv[0];
    argv.splice(0, 2);
  }
  return { ...(as && { as }), argv };
}
