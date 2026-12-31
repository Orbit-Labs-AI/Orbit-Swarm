/** Three answers: a value, null for "there is nothing", undefined for "not known yet".
    What is decided stays decided when unknown facts become known. */
const units = { ms: 1, s: 1e3, min: 6e4, h: 36e5, d: 864e5 };
const token = /\s+|(?<number>\d+(?:\.\d+)?)(?<unit>%|ms\b|s\b|min\b|h\b|d\b)?|(?<text>"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(?<taskid>[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*-[1-9]\d*)(?=\.[\p{L}_])|(?<name>\.?[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*)|(?<sign>[=!<>]=|[-+*/%<>(),[\]])/uy;
const level = Object.assign(Object.create(null), { or: 1, and: 2, "==": 4, "!=": 4, "<": 4, "<=": 4, ">": 4, ">=": 4, in: 4, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6 });
const list = Array.isArray, number = Number.isFinite;
const finite = x => number(x) ? x : null;
function same(a, b) {
  if (a === undefined || b === undefined) return;
  if (a === null || b === null) return a === b;
  if (typeof a !== typeof b || list(a) !== list(b)) return;
  if (typeof a !== "object") return a === b;
  if (list(a) && a.length !== b.length) return false;
  const keys = list(a) ? a.keys() : new Set([...Object.keys(a), ...Object.keys(b)]);
  let open = false;
  for (const k of keys) {
    if (!Object.hasOwn(a, k) || !Object.hasOwn(b, k)) { open = true; continue; }
    const match = same(a[k], b[k]);
    if (match === false) return false;
    if (match === undefined) open = true;
  }
  return open ? undefined : true;
}
function matches(v, x, key) {
  if (!list(v) || x === undefined) return;
  const kept = [];
  for (const one of v) {
    if (key !== undefined && one === null) continue;
    const match = same(key === undefined ? one : look(one, [key]), x);
    if (match === undefined) return;
    if (match) kept.push(one);
  }
  return kept;
}
const near = (word, words) => words.map(w => [w, distance(word, w)]).filter(([w, d]) => d <= Math.max(1, w.length / 3)).sort((a, b) => a[1] - b[1]).slice(0, 3).map(p => p[0]);
function distance(a, b) {
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) row = row.reduce((next, up, j) => [...next, j ? Math.min(up + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1])) : i], []);
  return row.at(-1);
}

const whole = v => list(v) && !v.includes(undefined) ? v.filter(x => x !== null) : undefined;
function ranked(v, fn) {
  return over(v, a => {
    const counts = new Map();
    for (const x of a) {
      if (!["number", "string", "boolean"].includes(typeof x) || typeof x !== typeof a[0]) return;
      counts.set(x, (counts.get(x) ?? 0) + 1);
    }
    return fn([...counts].sort((a, b) => b[1] - a[1]));
  });
}
const over = (v, fn) => { const a = whole(v); return a && fn(a); };
const numbers = fn => (...args) => over(args.length === 1 && list(args[0]) ? args[0] : args, a => a.every(number) ? finite(fn(a)) : undefined);
function least(n, v) {
  if (!list(v) || !number(n)) return;
  let yes = 0, open = 0;
  for (const x of v) if (x === true) yes++; else if (x !== false && x !== null) open++;
  return yes >= n ? true : yes + open < n ? false : undefined;
}
const size = x => list(x) ? whole(x)?.length : x;
const F = "flag", N = "number", T = "text", L = k => ({ list: k }), any = "any";
/** name: [kinds of the arguments, what it gives, how] */
export const functions = {
  count: [[L(any), [any]], N, (v, ...args) => args.length ? matches(v, args[0])?.length : whole(v)?.length],
  all: [[L(F)], F, v => list(v) ? least(v.filter(x => x !== null).length, v) : undefined],
  any: [[L(F)], F, v => least(1, v)],
  atleast: [[N, L(F)], F, least],
  sum: [["numbers"], N, numbers(a => a.reduce((x, y) => x + y, 0))],
  avg: [["numbers"], N, numbers(a => a.reduce((x, y) => x + y, 0) / a.length)],
  min: [["numbers"], N, numbers(a => a.reduce((x, y) => Math.min(x, y), Infinity))],
  max: [["numbers"], N, numbers(a => a.reduce((x, y) => Math.max(x, y), -Infinity))],
  abs: [[N], N, x => number(x) ? Math.abs(x) : undefined],
  share: [["size", "size"], N, (a, b) => { a = size(a); b = size(b); return number(a) && number(b) ? finite(a / b) : undefined; }],
  first: [[L(any)], v => v[0].list ?? any, v => list(v) ? v.find(x => x !== null) === undefined && !v.includes(undefined) ? null : v.find(x => x !== null) : undefined],
  last: [[L(any)], v => v[0].list ?? any, v => list(v) ? v.findLast(x => x !== null) === undefined && !v.includes(undefined) ? null : v.findLast(x => x !== null) : undefined],
  tally: [[L(any)], { parts: any }, v => ranked(v, Object.fromEntries)],
  top: [[L(any)], v => v[0].list ?? any, v => ranked(v, t => t.length && t[0][1] !== t[1]?.[1] ? t[0][0] : null)],
  margin: [[L(any)], N, v => ranked(v, t => (t[0]?.[1] ?? 0) - (t[1]?.[1] ?? 0))],
  pick: [[L(any), T, any], v => v[0], (v, key, x) => typeof key === "string" ? matches(v, x, key) : undefined]
};
const how = Object.fromEntries(Object.entries(functions).map(([k, f]) => [k, f[2]]));

let activeSource = "";
function place(at) {
  if (at == null) return "at its end";
  const parts = activeSource.slice(0, at).split(/\r\n?|\n/);
  return "line " + parts.length + ", character " + (parts.at(-1).length + 1);
}
function fail(at, why) { throw new Error("rule, " + place(at) + ": " + why); }
function text(raw, at) {
  const inner = raw.slice(1, -1);
  try { return JSON.parse('"' + (raw[0] === "'" ? inner.replace(/\\(.)|"/gsu, (m, c) => c === "'" ? "'" : m === '"' ? '\\"' : m) : inner) + '"'); }
  catch { fail(at, "a text ends with the sign it begins with, and a backslash comes as in JSON"); }
}
function ratio(decimal, unit) {
  const [a, b = ""] = decimal.split(".");
  return [BigInt(a + b) * BigInt(units[unit] ?? 1), 10n ** BigInt(b.length) * (unit === "%" ? 100n : 1n)];
}
function read(source) {
  const tokens = [];
  token.lastIndex = 0;
  for (let at = 0; at < source.length; at = token.lastIndex) {
    const found = token.exec(source);
    if (!found) fail(at, source[at] === "=" ? "one = says nothing here, == compares" : "cannot read " + JSON.stringify(source[at]));
    const g = found.groups, end = token.lastIndex;
    if (g.number) {
      let value = g.unit === "%" ? g.number / 100 : Number(g.number);
      if (!number(value)) fail(at, "expected a finite number");
      if (g.unit && g.unit !== "%") {
        const [n, d] = ratio(g.number,g.unit);
        if (n % d || !Number.isSafeInteger(value = Number(n / d))) fail(at, "expected safe whole milliseconds");
      }
      tokens.push({ at, end, value, decimal: g.number, unit: g.unit });
    }
    else if (g.text) tokens.push({ at, end, value: text(g.text, at), text: true });
    else if (g.taskid) tokens.push({ at, end, word: g.taskid, name: g.taskid, taskid: true });
    else if (g.name || g.sign) tokens.push({ at, end, word: g.name ?? g.sign, name: g.name });
  }
  return tokens;
}
export const spell = path => path.map((w, i) => /^[\p{L}_][\p{L}\p{N}_]*$/u.test(w) ? (i ? "." : "") + w : "['" + w.replace(/['\\]/g, "\\$&") + "']").join("");

function parse(source) {
  const tokens = read(source), names = new Map(), compared = [];
  let i = 0, depth = 0;
  const is = word => tokens[i]?.word === word;
  const take = word => { if (!is(word)) fail(tokens[i]?.at, "expected " + word); i++; };
  function items(close) {
    const parts = [];
    if (!is(close)) do { parts.push(climb(0)); } while (is(",") && ++i);
    take(close);
    return parts;
  }
  function rest(path = []) {
    for (;;) {
      if (tokens[i]?.word?.startsWith(".")) path.push(...tokens[i++].word.slice(1).split("."));
      else if (is("[") && tokens[i + 1]?.text && tokens[i + 2]?.word === "]") { path.push(tokens[i + 1].value); i += 3; }
      else return path;
    }
  }
  function atom(floor) {
    const t = tokens[i++], word = t?.word;
    if (!t || ["and", "or", "in"].includes(word) || word?.startsWith(".")) fail(t?.at, "expected a value");
    if (++depth > 40) fail(t.at, "nested too deeply");
    if (word === "not" && floor > 3) fail(t.at, "put brackets around not");
    let node;
    if (!word) node = { op: "value", value: t.value, decimal: t.decimal, unit: t.unit };
    else if (word === "not" || word === "-") node = { op: word === "-" ? "neg" : word, parts: [climb(word === "-" ? 6 : 3)] };
    else if (word === "(") { node = climb(0); take(")"); }
    else if (word === "[") node = { op: "list", parts: items("]") };
    else if (!t.name) fail(t.at, "expected a value");
    else if (word === "true" || word === "false") node = { op: "value", value: word === "true" };
    else if (word === "none") node = { op: "value", value: null };
    else if (word === "now") node = { op: "now", slope: 1, clock: true };
    else if (is("(")) {
      if (!Object.hasOwn(functions, word)) fail(t.at, "there is no function " + word + "; there are " + Object.keys(functions).join(", "));
      i++;
      const parts = items(")"), takes = functions[word][0], free = takes[0] === "numbers";
      const least = takes.filter(k => !list(k)).length;
      if (free ? !parts.length : parts.length < least || parts.length > takes.length) fail(t.at, word + " takes " + (free ? "at least one value" : least === takes.length ? least + (least === 1 ? " value" : " values") : least + " or " + takes.length + " values"));
      node = { op: "call", name: word, fn: how[word], parts };

    } else {
      const path = rest(t.taskid ? [word] : word.split("."));
      names.set(spell(path), Object.freeze(path));
      node = { op: "name", path };
    }
    if (node.op === "neg") { node.slope = -(node.parts[0].slope ?? 0); node.clock = node.parts[0].clock; }
    else if (node.parts?.some(p => p.clock) && ["list", "call", "not"].includes(node.op)) fail(t.at, "now cannot stand inside " + word);
    if ([")", "]"].includes(tokens[i - 1].word)) {
      const path = rest();
      if (path.length && node.clock) fail(t.at, "now has no parts");
      if (path.length) node = { op: "dot", parts: [node], path };
    }
    depth--;
    return Object.assign(node, { from: t.at, to: tokens[i - 1].end });
  }
  function climb(floor) {
    let left = atom(floor);
    for (let op; (op = tokens[i]?.word) && level[op] > floor;) {
      const at = tokens[i++].at, right = climb(level[op]);
      const a = left.slope ?? 0, b = right.slope ?? 0;
      const clock = left.clock || right.clock;
      if (clock && (level[op] === 6 || level[op] < 4 || op === "in")) fail(at, "now can only be added, subtracted and compared");
      left = { op, at, parts: [left, right], from: left.from, to: right.to };
      if (level[op] === 4) {
        if (level[tokens[i]?.word] === 4) fail(tokens[i].at, "compare two values at a time and join them with and");
        if (clock) { left.timed = true; for (const side of left.parts) validateTime(side); }
        compared.push(left);
      } else { left.slope = op === "+" ? a + b : a - b; left.clock = clock; }
    }
    return left;
  }
  const tree = climb(0);
  if (i < tokens.length) fail(tokens[i].at, "expected the end");
  function checkDepth(n, d) {
    if (d > 40 || (n.path?.length ?? 1) + d > 41) fail(n.from, "nested too deeply");
    n.parts?.forEach(p => checkDepth(p, d + 1));
  }
  checkDepth(tree, 1);
  return { tree, names, compared };
}

/** Kinds, checked once when a rule is written. shape(path) gives the kind of a name, or fails in words. */
const plain = k => k?.is ? plain(k.is) : k?.one ? T : k?.list ? "list" : k?.parts ? "thing" : k;
const called = { flag: "true or false", number: "a number", text: "a text", list: "a list", thing: "a thing", none: "none" };
function fits(a, b) {
  if ([a, b].some(k => k === any || k === "none")) return true;
  if (a?.list && b?.list) return fits(a.list, b.list);
  return plain(a) === plain(b);
}
function kind(node, shape, label) {
  const { op, parts = [] } = node, k = parts.map(p => kind(p, shape, label));
  const want = (i, wanted) => { if (!fits(k[i], wanted)) fail(parts[i].from, label(parts[i]) + " is " + called[plain(k[i])] + ", expected " + called[plain(wanted)]); };
  if (op === "value") return node.value === null ? "none" : typeof node.value === "string" ? T : typeof node.value === "boolean" ? F : N;
  if (op === "now") return N;
  if (op === "name") {
    node.kind = shape(node.path, node.from);
    if (!node.kind) fail(node.from, "there is no " + label(node));
    return node.kind;
  }
  if (op === "dot") return node.path.reduce((at, word) => part(at, word, node.from), k[0]);
  if (op === "list") {
    const element = k.find(x => x !== "none" && x !== any) ?? any;
    k.forEach((_, i) => want(i, element));
    return L(element);
  }
  if (op === "neg") { want(0, N); return N; }
  if (["not", "and", "or"].includes(op)) { k.forEach((_, i) => want(i, F)); return F; }
  if (level[op] >= 5) { want(0, N); want(1, N); return N; }
  if (op === "call") {
    const [takes, gives] = functions[node.name];
    k.forEach((one, i) => {
      const wanted = takes[0] === "numbers" ? k.length === 1 && plain(one) === "list" ? L(N) : N : [takes[i]].flat()[0];
      if (wanted === "size") { if (plain(one) !== "list") want(i, N); }
      else { want(i, wanted); if (wanted.list && one?.list && !fits(one.list, wanted.list)) fail(parts[i].from, label(parts[i]) + " holds " + called[plain(one.list)] + ", expected " + called[plain(wanted.list)]); }
    });
    if (["top","tally","margin"].includes(node.name) && ["list","thing"].includes(plain(k[0].list))) fail(node.from, "expected scalar entries");
    if (node.name === "count" && k.length === 2) choice(k[0].list, k[1], parts[1], fail);
    if (node.name === "pick") {
      if (parts[1].op !== "value" || typeof parts[1].value !== "string") fail(parts[1].from, "pick wants the name of a part as a text");
      choice(part(k[0].list ?? any, parts[1].value, parts[1].from), k[2], parts[2], fail);
    }
    return typeof gives === "function" ? gives(k) : gives;
  }
  if (op === "in") {
    want(1, L(any));
    (parts[1].op === "list" ? parts[1].parts : []).forEach(p => choice(k[0], kind(p, shape, label), p, fail));
    if (k[1].list && !fits(k[0], k[1].list)) differ();
    return F;
  }
  function differ() { fail(node.at, label(parts[0]) + " is " + called[plain(k[0])] + " and " + label(parts[1]) + " " + called[plain(op === "in" ? k[1].list : k[1])] + ": they can never be compared"); }
  if (!fits(k[0], k[1])) differ();
  if (op !== "==" && op !== "!=") for (const i of [0, 1]) if (!["number", "text", "none", any].includes(plain(k[i]))) fail(parts[i].from, label(parts[i]) + " is " + called[plain(k[i])] + " and has no order");
  choice(k[0], k[1], parts[1], fail);
  choice(k[1], k[0], parts[0], fail);
  return F;
}
function choice(k, other, node, fail) {
  if (k?.list && node.op === "list") node.parts.forEach(p => choice(k.list, other?.list, p, fail));
  if (k?.one && node.op === "value" && typeof node.value === "string" && !k.one.includes(node.value)) fail(node.from, JSON.stringify(node.value) + " is none of " + k.one.join(", "));
  if (k !== undefined && !fits(k, other)) fail(node.from, "expected " + called[plain(k)]);
}
export function part(k, word, at) {
  if (k === any || k === "none") return any;
  if (k?.list) return L(part(k.list, word, at));
  if (!k?.parts) fail(at, "." + word + ": " + called[plain(k)] + " has no parts");
  if (k.parts === any) return any;
  if (Object.hasOwn(k.parts, word)) return k.parts[word];
  const like = near(word, Object.keys(k.parts));
  fail(at, "there is no " + word + (like.length ? "; near: " + like.join(", ") : "; there are " + Object.keys(k.parts).join(", ")));
}

function look(v, path, i = 0) {
  if (v === null || v === undefined) return v;
  if (i === path.length) return !list(v) && typeof v === "object" && Object.hasOwn(v, "is") ? v.is : v;
  if (list(v)) return v.map(x => look(x, path, i));
  return typeof v === "object" && Object.hasOwn(v, path[i]) ? look(v[path[i]], path, i + 1) : undefined;
}

function checked(v, kind) {
  if (v == null) return v;
  if (typeof v === "number" && !number(v)) return;
  if (!kind || kind === any) return v;
  if (kind.is) return checked(v, kind.is);
  if (kind.one) return kind.one.includes(v) ? v : undefined;
  if (kind.list) return list(v) ? Array.from(v, x => checked(x, kind.list)) : undefined;
  if (kind.parts) {
    if (typeof v !== "object" || list(v)) return;
    if (kind.parts === any) return v;
    return Object.fromEntries(Object.entries(kind.parts).map(([k, t]) => [k, Object.hasOwn(v, k) ? checked(v[k], t) : undefined]));
  }
  if (typeof v === ({ number: "number", text: "string", flag: "boolean" })[kind]) return v;
}
function validateTime(node) {
  if (node.op === "value" && number(node.value)) {
    const [n,d] = ratio(node.decimal,node.unit);
    if (n % d || !Number.isSafeInteger(node.value)) fail(node.from, "expected safe whole milliseconds");
  }
  node.parts?.forEach(validateTime);
}
function millis(node, ctx) {
  if (["neg", "+", "-"].includes(node.op)) ctx.step();
  if (node.op === "neg") {
    const a = millis(node.parts[0], ctx);
    if (a !== undefined) return -a;
    return;
  }
  if (node.op === "+" || node.op === "-") {
    const a = millis(node.parts[0], ctx), b = millis(node.parts[1], ctx);
    if (a === undefined || b === undefined) return;
    return node.op === "+" ? a + b : a - b;
  }
  const x = run(node, ctx);
  if (Number.isSafeInteger(x)) return BigInt(x);
}
function ordered(op, a, b) {
  if (op === "==" || op === "!=") return (a === b) === (op === "==");
  return op === "<" ? a < b : op === "<=" ? a <= b : op === ">" ? a > b : a >= b;
}
function fraction(node, value, exact) {
  const key = node.op === "name" && spell(node.path);
  if (key && Object.hasOwn(exact, key)) {
    const pair = exact[key];
    if (list(pair) && pair.length === 2 && pair.every(x => typeof x === "string" && /^-?\d{1,500}$/.test(x)) && BigInt(pair[1]) > 0n) return pair.map(BigInt);
    return;
  }
  if (node.op === "neg") {
    const x = fraction(node.parts[0], -value, exact);
    if (x) return [-x[0], x[1]];
    return;
  }
  if (node.decimal) return ratio(node.decimal, node.unit);
  if (Number.isSafeInteger(value)) return [BigInt(value), 1n];
}
function run(node, ctx) {
  ctx.step();
  const { op, parts } = node;
  if (op === "value") return node.value;
  if (op === "now") return Number.isSafeInteger(ctx.now) ? ctx.now : undefined;
  if (op === "name") return checked(look(ctx.facts, node.path), node.kind);
  if (node.timed) {
    const a = millis(parts[0], ctx), b = millis(parts[1], ctx);
    if (a !== undefined && b !== undefined) return ordered(op, a, b);
    return;
  }
  const args = parts.map(p => run(p, ctx)), [a, b] = args;
  if (op === "dot") return look(a, node.path);
  if (op === "list") return args;
  if (op === "call") return node.fn(...args);
  if (op === "neg") return number(a) ? -a : undefined;
  if (op === "not") return typeof a === "boolean" ? !a : undefined;
  if (op === "and") return a === false || b === false ? false : a === true && b === true ? true : undefined;
  if (op === "or") return a === true || b === true ? true : a === false && b === false ? false : undefined;
  if (a === undefined || b === undefined) return;
  if (op === "in") {
    if (!list(b)) return;
    let open = false;
    for (const x of b) {
      const match = same(a, x);
      if (match) return true;
      if (match === undefined) open = true;
    }
    return open ? undefined : false;
  }
  if (ctx.exact && level[op] === 4 && number(a) && number(b) && parts.some(p => p.path && Object.hasOwn(ctx.exact, spell(p.path)))) {
    const x = fraction(parts[0], a, ctx.exact), y = fraction(parts[1], b, ctx.exact);
    if (x && y) return ordered(op, x[0] * y[1], y[0] * x[1]);
    return;
  }
  if (op === "==" || op === "!=") {
    const match = same(a, b);
    return match === undefined ? undefined : match === (op === "==");
  }
  if (typeof a !== typeof b) return;
  if (level[op] === 4) return ["number", "string"].includes(typeof a) ? ordered(op, a, b) : undefined;
  if (number(a) && number(b)) return finite(op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : op === "/" ? a / b : a % b);
}

function deadline(compared, ctx) {
  if (!Number.isSafeInteger(ctx.now)) return;
  let next;
  for (const node of compared) {
    const [a, b] = node.parts, slope = BigInt((a.slope ?? 0) - (b.slope ?? 0));
    if (!slope) continue;
    const zero = { ...ctx, now: 0 }, left = millis(a, zero), right = millis(b, zero);
    if (left === undefined || right === undefined) continue;
    // Integer division truncates towards zero. A strict comparison can change one tick after equality.
    const diff = right - left, at = diff / slope + (diff % slope * slope > 0n ? 1n : 0n);
    for (const time of [at, at + 1n]) {
      const now = Number(time);
      if (Number.isSafeInteger(now) && now > ctx.now && (next == null || now < next) && run(node, { ...ctx, now }) !== run(node, ctx)) next = now;
    }
  }
  return next;
}

export function compile(source, { shape, gives } = {}) {
  if (typeof source !== "string" || !source.trim() || source.length > 2000) throw new Error("a rule is a text of 1 to 2000 characters");
  const priorSource = activeSource;
  const label = p => source.slice(p.from, p.to);
  activeSource = source;
  let tree, names, compared, result;
  try {
    ({ tree, names, compared } = parse(source));
    result = shape || gives ? kind(tree, shape ?? (() => any), label) : any;
    if (gives && !fits(result, gives)) fail(0, "it gives " + called[plain(result)] + ", expected " + called[plain(gives)]);
  } finally { activeSource = priorSource; }
  const evaluate = fn => (facts = {}, { exact, budget = 10000, includeTrue = false } = {}) => {
    const now = Object.hasOwn(facts, "now") ? facts.now : Date.now();
    const step = () => { if (--budget < 0) throw new Error("the rule exceeded its step budget"); };
    return fn({ facts, now, exact, includeTrue, step });
  };
  const say = v => v === undefined ? "unknown" : v === null ? "none" : JSON.stringify(v);
  return Object.freeze({
    source, get names() { return new Map(names); }, kind: result,
    run: evaluate(ctx => checked(run(tree, ctx), gives)),
    next: evaluate(ctx => deadline(compared, ctx)),
    why: evaluate(ctx => (compared.length ? compared : [tree]).flatMap(n => {
      const is = run(n, ctx);
      if (is != null && typeof is !== "boolean" || is === true && !ctx.includeTrue) return [];
      const values = (n.parts ?? [n]).filter(p => p.op !== "value").map(p => [label(p),say(run(p, ctx))]);
      return [{ says:label(n), is, values }];
    }))
  });
}

const watches = new WeakMap();
export function watch(hub, key, rule, facts, run) {
  if (!watches.has(hub)) watches.set(hub, new Map());
  const active = watches.get(hub), timer = "rule " + key;
  active.get(key)?.();
  if (!rule) return;
  const providers = Object.assign(Object.create(null), ...Object.values(hub.modules).map(m => m.facts));
  const refs = new Set();
  const forget = hub.listen(news => { if (news.refs && !news.refs.isDisjointFrom(refs)) return check(); });
  active.set(key, () => { forget(); hub.at(timer); active.delete(key); });
  function check() {
    const { who, ...values } = typeof facts === "function" ? facts() : facts;
    values.now = hub.now();
    refs.clear();
    if (who) for (const path of rule.names.values()) {
      const [root, id] = path, match = /^([A-Za-z])(\d+)$/.exec(root);
      const name = match?.[1] ?? root, arg = match ? Number(match[2]) : id;
      if (!providers[name] || arg == null) continue;
      const row = providers[name](hub, arg, who);
      if (!row) continue;
      refs.add(row.ref);
      if (match) values[root] = row.values;
      else values[root] = { ...values[root], [arg]: row.values };
    }
    if (rule.run(values) !== true) return hub.at(timer, rule.next(values), check);
    active.get(key)();
    return run(values);
  }
  return check();
}