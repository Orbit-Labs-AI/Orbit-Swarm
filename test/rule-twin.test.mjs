/** The second evaluator: works on the tree that was drawn, never on the text, and is written from the tables alone. */
import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "../core/rule.mjs";
import { snapshot, restore } from "../core/rule-facts.mjs";
let seed = 1;
const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const int = n => Math.floor(rnd() * n), one = a => a[int(a.length)];
const U = undefined;
const comparison = { budget: 500 };
const isU = x => x === U, isN = x => x === null;

// facts: names with a kind; some unknown, some none
const names = { a: "num", b: "num", c: "num", p: "flag", q: "flag", r: "flag", s: "text", t: "text", "o.n": "num", "o.f": "flag", "o.s": "text", ns: "nums", fs: "flags", ts: "texts", rows: "rows", "rows.n": "nums", "rows.f": "flags", "rows.s": "texts", "k['x-y']": "num" };
const words = ["yes", "no", "it's", 'a"b'];
const value = k => k === "num" ? int(7) - 2 : k === "flag" ? rnd() < .5 : k === "text" ? one(words) : U;
const hole = (k, u, n) => { const x = rnd(); return x < u ? U : x < u + n ? null : value(k); };
function facts(u, n) {
  const some = k => Array.from({ length: int(5) }, () => hole(k, u, n));
  const row = () => { const x = rnd(); return x < n / 3 ? null : x < (n + u) / 3 ? U : { n: hole("num", u, n), f: hole("flag", u, n), s: hole("text", u, n) }; };
  const f = { a: hole("num", u, n), b: hole("num", u, n), c: hole("num", u, n), p: hole("flag", u, n), q: hole("flag", u, n), r: hole("flag", u, n), s: hole("text", u, n), t: hole("text", u, n),
    o: rnd() < u / 2 ? U : rnd() < n / 2 ? null : { n: hole("num", u, n), f: hole("flag", u, n), s: hole("text", u, n) }, ns: some("num"), fs: some("flag"), ts: some("text"),
    rows: Array.from({ length: int(5) }, row), k: { "x-y": hole("num", u, n) }, now: int(40) };
  for (const key of ["ns", "fs", "ts", "rows"]) if (rnd() < u / 4) f[key] = U;
  return f;
}
const kinds = { num: "number", flag: "flag", text: "text", nums: { list: "number" }, flags: { list: "flag" }, texts: { list: "text" }, rows: { list: { parts: { n: "number", f: "flag", s: "text" } } } };

// trees
const N = (op, parts, x = {}) => ({ op, parts, ...x });
function tree(k, d) {
  const leaf = d <= 0 || rnd() < .2;
  const name = () => { const fit = Object.keys(names).filter(n => names[n] === k); return N("name", [], { name: one(fit) }); };
  if (leaf) return ["rows", "nums", "flags", "texts"].includes(k) && k !== "rows" && rnd() < .2 ? N("list", Array.from({ length: int(4) }, () => tree(k.slice(0, -1), 0))) : k !== "rows" && k !== "nums" && k !== "flags" && k !== "texts" && rnd() < .35 ? N("value", [], { value: rnd() < .08 ? null : value(k) }) : name();
  const t = kk => tree(kk, d - 1), lists = ["nums", "flags", "texts"];
  if (k === "flag") switch (int(9)) {
    case 0: case 1: return N("and", [t("flag"), t("flag")]);
    case 2: case 3: return N("or", [t("flag"), t("flag")]);
    case 4: return N("not", [t("flag")]);
    case 5: { const kk = one(["num", "text", "flag"]); return N(one(["==", "!="]), [t(kk), t(kk)]); }
    case 6: { const kk = one(["num", "num", "text"]); return N(one(["<", "<=", ">", ">="]), [t(kk), t(kk)]); }
    case 7: { const i = int(3); return N("in", [t(["num", "flag", "text"][i]), t(lists[i])]); }
    default: return one([() => N("call", [t("flags")], { fn: "all" }), () => N("call", [t("flags")], { fn: "any" }), () => N("call", [t("num"), t("flags")], { fn: "atleast" }), () => N("call", [t("flags")], { fn: one(["first", "last", "top"]) })])();
  }
  if (k === "num") switch (int(8)) {
    case 0: case 1: return N(one(["+", "-", "*", "/", "%"]), [t("num"), t("num")]);
    case 2: return N("neg", [t("num")]);
    case 3: return N("call", [t(one(lists))], { fn: one(["count", "margin"]) });
    case 4: { const i = int(3); return N("call", [t(lists[i]), t(["num", "flag", "text"][i])], { fn: "count" }); }
    case 5: return N("call", rnd() < .5 ? [t("nums")] : Array.from({ length: 1 + int(3) }, () => t("num")), { fn: one(["sum", "avg", "min", "max"]) });
    case 6: return N("call", [t(one(["num", "nums"])), t(one(["num", "nums"]))], { fn: "share" });
    default: return one([() => N("call", [t("num")], { fn: "abs" }), () => N("call", [t("nums")], { fn: one(["first", "last", "top"]) }), () => N("dot", [N("call", [t("rows")], { fn: one(["first", "last"]) })], { part: "n" })])();
  }
  if (k === "text") return rnd() < .6 ? N("call", [t("texts")], { fn: one(["first", "last", "top"]) }) : N("dot", [N("call", [t("rows")], { fn: "last" })], { part: "s" });
  if (k === "rows") return N("call", [t("rows"), N("value", [], { value: one(["n", "f", "s"]) })], { fn: "pick", late: true });
  return rnd() < .5 ? N("dot", [t("rows")], { part: { nums: "n", flags: "f", texts: "s" }[k] }) : name();
}
function finish(n) { // the third argument of pick has the kind of the part
  n.parts?.forEach(finish);
  if (n.late) { delete n.late; n.parts.push(tree({ n: "num", f: "flag", s: "text" }[n.parts[1].value], 1)); finish(n.parts[2]); }
  return n;
}

// as text, with as few brackets as the grammar allows, and sometimes more
const level = { or: 1, and: 2, not: 3, "==": 4, "!=": 4, "<": 4, "<=": 4, ">": 4, ">=": 4, in: 4, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6, neg: 7 };
const quote = s => rnd() < .5 && !s.includes("\\") ? "'" + s.replace(/'/g, "\\'") + "'" : JSON.stringify(s);
function show(n, floor = 0) {
  const wrap = s => "(" + s + ")";
  let s, l = level[n.op] ?? 9;
  if (n.op === "value") { s = isN(n.value) ? "none" : typeof n.value === "string" ? quote(n.value) : String(n.value); if (n.value < 0) l = 7; }
  else if (n.op === "name") s = n.name;
  else if (n.op === "list") s = "[" + n.parts.map(p => show(p)).join(", ") + "]";
  else if (n.op === "call") s = n.fn + "(" + n.parts.map(p => show(p)).join(",") + ")";
  else if (n.op === "dot") s = (n.parts[0].op === "call" ? show(n.parts[0]) : wrap(show(n.parts[0]))) + "." + n.part;
  else if (n.op === "not") s = "not " + show(n.parts[0], 3);
  else if (n.op === "neg") s = "- " + show(n.parts[0], 7);
  else s = show(n.parts[0], l === 4 ? 5 : l) + " " + n.op + " " + show(n.parts[1], l + 1);
  return l < floor || rnd() < .05 ? wrap(s) : s;
}

// the meaning, line by line as in the tables
const eq = (x, y) => x === y;
const sort = x => Array.isArray(x) ? "list" : isN(x) ? "none" : typeof x === "object" ? "thing" : typeof x;
const num = x => typeof x === "number" ? (Number.isFinite(x) ? x : null) : x;
function dot(x, p) { return isU(x) || isN(x) ? x : Array.isArray(x) ? x.map(y => dot(y, p)) : typeof x === "object" && p in x ? x[p] : U; }
const table = {
  and: (x, y) => { for (const v of [x, y]) if (v === false) return false; return x === true && y === true ? true : U; },
  or: (x, y) => { for (const v of [x, y]) if (v === true) return true; return x === false && y === false ? false : U; },
  not: x => x === true ? false : x === false ? true : U,
  neg: x => sort(x) === "number" ? -x : U,
  "==": (x, y) => isU(x) || isU(y) ? U : isN(x) || isN(y) ? isN(x) && isN(y) : sort(x) !== sort(y) ? U : eq(x, y),
  "!=": (x, y) => { const e = table["=="](x, y); return isU(e) ? U : !e; },
  in: (x, l) => { if (isU(x) || sort(l) !== "list") return U; let open = false; for (const y of l) { if (isU(y)) open = true; else if (isN(x) ? isN(y) : !isN(y) && sort(x) === sort(y) && eq(x, y)) return true; } return open ? U : false; }
};
for (const [op, f] of Object.entries({ "<": (x, y) => x < y, "<=": (x, y) => !(x > y), ">": (x, y) => x > y, ">=": (x, y) => !(x < y) })) table[op] = (x, y) => sort(x) === sort(y) && ["number", "string"].includes(sort(x)) ? f(x, y) : U;
for (const [op, f] of Object.entries({ "+": (x, y) => x + y, "-": (x, y) => x - y, "*": (x, y) => x * y, "/": (x, y) => x / y, "%": (x, y) => x % y })) table[op] = (x, y) => sort(x) === "number" && sort(y) === "number" ? num(f(x, y)) : U;
const full = f => l => { if (sort(l) !== "list") return U; const kept = []; for (const x of l) { if (isU(x)) return U; if (!isN(x)) kept.push(x); } return f(kept); };
const freq = l => { const seen = []; for (const x of l) { const s = seen.find(e => typeof x === "object" ? e.x === x : eq(e.x, x)); if (s) s.n++; else seen.push({ x, n: 1 }); } return seen; };
const nums = f => (...xs) => full(l => l.every(x => sort(x) === "number") ? num(f(l)) : U)(xs.length === 1 && sort(xs[0]) === "list" ? xs[0] : xs);
const long = x => sort(x) === "list" ? full(l => l.length)(x) : x;
const call = {
  count: (l, ...x) => !x.length ? full(k => k.length)(l) : isU(x[0]) || sort(l) !== "list" || l.some(isU) ? U : l.filter(y => isN(x[0]) ? isN(y) : !isN(y) && eq(y, x[0])).length,
  atleast: (n, l) => { if (sort(n) !== "number" || sort(l) !== "list") return U; const lo = l.filter(x => x === true).length, hi = l.filter(x => x !== false && !isN(x)).length; return lo >= n ? true : hi < n ? false : U; },
  all: l => { if (sort(l) !== "list") return U; return l.some(x => x === false) ? false : l.every(x => x === true || isN(x)) ? true : U; },
  any: l => { if (sort(l) !== "list") return U; return l.some(x => x === true) ? true : l.every(x => x === false || isN(x)) ? false : U; },
  sum: nums(l => { let s = 0; for (const x of l) s += x; return s; }), avg: nums(l => { let s = 0; for (const x of l) s += x; return s / l.length; }),
  min: nums(l => l.length ? [...l].sort((x, y) => x - y)[0] : NaN), max: nums(l => l.length ? [...l].sort((x, y) => y - x)[0] : NaN),
  abs: x => sort(x) === "number" ? (x < 0 ? -x : x) : U, share: (x, y) => { const [i, j] = [long(x), long(y)]; return sort(i) === "number" && sort(j) === "number" ? num(i / j) : U; },
  first: l => { if (sort(l) !== "list") return U; for (const x of l) if (!isN(x)) return x; return null; }, last: l => { if (sort(l) !== "list") return U; for (const x of [...l].reverse()) if (!isN(x)) return x; return null; },
  top: full(l => { const f = freq(l), m = Math.max(...f.map(e => e.n)), w = f.filter(e => e.n === m); return w.length === 1 ? w[0].x : null; }),
  margin: full(l => { const n = freq(l).map(e => e.n).sort((x, y) => y - x); return (n[0] ?? 0) - (n[1] ?? 0); }),
  pick: (l, p, x) => { if (sort(l) !== "list" || isU(x)) return U; const out = []; for (const y of l) { if (isN(y)) continue; const v = dot(y, p); if (isU(v)) return U; if (isN(x) ? isN(v) : !isN(v) && sort(v) === sort(x) && eq(v, x)) out.push(y); } return out; }
};
function mean(n, f) {
  if (n.op === "value") return n.value;
  if (n.op === "name") return n.name.replace("['x-y']", ".x-y").split(".").reduce(dot, f);
  const xs = n.parts.map(p => mean(p, f));
  return n.op === "list" ? xs : n.op === "dot" ? dot(xs[0], n.part) : n.op === "call" ? call[n.fn](...xs) : table[n.op](...xs);
}
const alike = (x, y) => Array.isArray(x) && Array.isArray(y) ? x.length === y.length && x.every((v, i) => alike(v, y[i])) : typeof x === "number" && typeof y === "number" ? x === y || Math.abs(x - y) < 1e-9 : x === y;
const below = (x, y) => isU(x) || (Array.isArray(x) && Array.isArray(y) ? x.length === y.length && x.every((v, i) => below(v, y[i])) : x && typeof x === "object" && y && typeof y === "object" && !Array.isArray(x) ? Object.keys(x).every(k => below(x[k], y[k])) : alike(x, y));
const fill = (x, k) => isU(x) ? ["num", "flag", "text"].includes(k) ? (rnd() < .3 ? null : value(k)) : k === "rows" ? [] : k === "row" ? (rnd() < .3 ? null : { n: 1, f: true, s: "no" }) : [] : Array.isArray(x) ? x.map(y => fill(y, k === "rows" ? "row" : k.slice(0, -1))) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([p, v]) => [p, fill(v, { n: "num", f: "flag", s: "text", "x-y": "num" }[p])])) : x;
const kindsOf = { a: "num", b: "num", c: "num", p: "flag", q: "flag", r: "flag", s: "text", t: "text", ns: "nums", fs: "flags", ts: "texts", rows: "rows" };
const shape = path => kinds[names[path.length === 2 && path[1] === "x-y" ? "k['x-y']" : path.join(".")]] ?? (path[0] === "o" ? { parts: { n: "number", f: "flag", s: "text" } } : "any");


for (let batch = 1; batch <= 20; batch++) test("B10 C4 C8 independent trees, decided stays decided, only its names wake it; seed " + batch, () => {
  seed = batch;
  for (let i = 0; i < 10000; i++) {
    const t = finish(tree(rnd() < .8 ? "flag" : one(["num", "text", "nums"]), 1 + int(4))), source = show(t);
    const f = facts(rnd() < .4 ? 0 : .25, rnd() < .4 ? 0 : .15), rule = compile(source, { shape });
    const x = rule.run(f,comparison), y = mean(t, f);
    if (!alike(x, y)) assert.deepEqual(x, y, source + " " + JSON.stringify(f));
    const g = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, k === "now" ? v : k === "o" ? (isU(v) ? { n: 1, f: true, s: "no" } : fill(v, "")) : k === "k" ? fill(v, "") : fill(v, kindsOf[k])]));
    assert.ok(below(x, rule.run(g,comparison)), source);
    const copy = restore(JSON.parse(JSON.stringify(snapshot(f))));
    assert.ok(alike(x, rule.run(copy,comparison)), source);
    const h = { ...facts(.2, .2), now: f.now };
    for (const p of rule.names.values()) h[p[0]] = f[p[0]];
    assert.ok(alike(rule.run(h,comparison), x), source);
  }
});

test("B10 snapshot separates unknown slots and rejects paths outside visible lists", () => {
  assert.deepEqual(snapshot([undefined,null]), { value: [null,null], missing: [[0]] });
  assert.deepEqual(restore(snapshot({ rows: [{ x: [undefined] }, null] })), { rows: [{ x: [undefined] }, null] });
  assert.throws(() => restore({ value: {}, missing: [["__proto__","x"]] }), /path/);
});

test("B10 C4 C8 the independent comparison distinguishes fourteen faulty semantics", () => {
  const input = N("name",[],{ name:"a" }), other = N("name",[],{ name:"b" });
  const binary = op => N(op,[input,other]);
  const unary = fn => N("call",[input],{ fn });
  const cases = [
    [binary("or"),{a:false,b:true}, table,"or",(x,y) => x && y],
    [binary("and"),{a:true},table,"and",(x,y) => !!(x && y)],
    [N("not",[input]),{},table,"not",x => !x],
    [binary("=="),{a:null},table,"==",(x,y) => x == y],
    [binary("in"),{a:1,b:[2,U]},table,"in",(x,y) => y.includes(x)],
    [binary("/"),{a:1,b:0},table,"/",(x,y) => x / y],
    [unary("count"),{a:[null,1]},call,"count",x => x.length],
    [unary("all"),{a:[true,U]},call,"all",x => x.every(Boolean)],
    [unary("any"),{a:[false,U]},call,"any",x => x.some(Boolean)],
    [unary("top"),{a:["a","b"]},call,"top",x => x[0]],
    [unary("margin"),{a:[1,1,2]},call,"margin",() => 2],
    [unary("first"),{a:[U,3]},call,"first",x => x.find(v => v != null)],
    [unary("avg"),{a:[]},call,"avg",() => 0]
  ];
  seed = 7;
  for (const [tree,facts,group,name,fault] of cases) {
    const original = group[name], source = show(tree), answer = compile(source).run(facts);
    assert.ok(alike(answer,mean(tree,facts)),source);
    try {
      group[name] = fault;
      assert.ok(!alike(answer,mean(tree,facts)),name);
    } finally { group[name] = original; }
  }
  const edge = compile("now == due"), values = { now:2, due:2 };
  const noTickAfterEquality = [values.due].find(now => now > values.now && edge.run({ ...values, now }) !== edge.run(values));
  assert.notEqual(edge.next(values), noTickAfterEquality);
  assert.equal(edge.next(values),3);
});

test("B10 first change against each millisecond of 20000 clock rules; seed 6", () => {
  seed = 6;
  for (let i = 0; i < 20000; i++) {
    const side = () => one(["now", "now + " + int(9), "now - " + int(9), "due", "due - " + int(9), "a", String(int(60)), "now + now", "due + a"]);
    const cmp = () => side() + " " + one(["<", "<=", ">", ">=", "==", "!="]) + " " + side();
    const parts = Array.from({ length: 1 + int(3) }, cmp), source = parts.join(one([" and ", " or "]));
    const f = { now: int(30), due: rnd() < .1 ? U : int(60), a: rnd() < .1 ? null : int(20) }, rule = compile(source), single = parts.map(p => compile(p));
    const at = n => single.map(r => r.run({ ...f, now: n },comparison)), before = at(f.now);
    let want;
    for (let n = f.now + 1; n < 100; n++) if (at(n).some((v, j) => v !== before[j])) { want = n; break; }
    assert.equal(rule.next(f,comparison), want, source + " " + JSON.stringify(f));
  }
});
