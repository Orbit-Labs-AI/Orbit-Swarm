import { kernel } from "./kernel.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { compile, watch } from "../core/rule.mjs";
import { snapshot, restore } from "../core/rule-facts.mjs";

test("Y1 exact comparison respects time units and unary negative decimals", () => {
  assert.equal(compile("latency == 1s").run({ latency: 1000 }, { exact: { latency: ["1000", "1"] } }), true);
  assert.equal(compile("latency <= 1.5s").run({ latency: 1500 }, { exact: { latency: ["1500", "1"] } }), true);
  assert.equal(compile("delta >= -0.5").run({ delta: -0.5 }, { exact: { delta: ["-1", "2"] } }), true);
});

test("Y1 omitted unknown object field is not proof of inequality across snapshot/restore", () => {
  const f = { a: { x: undefined }, b: { x: 2 } };
  const round = restore(JSON.parse(JSON.stringify(snapshot(f))));
  assert.equal(compile("a != b").run(f), undefined);
  assert.equal(compile("a != b").run(round), undefined);
  assert.equal(compile("a == b").run({ a: { x: undefined }, b: {} }), undefined);
});

test("a rule tells its dependencies, undecided comparisons and result", () => {
  const rule = compile("tests.failed == 0 and coverage >= 80% or round >= 3");
  assert.deepEqual(rule.names, new Map([["tests.failed", ["tests", "failed"]], ["coverage", ["coverage"]], ["round", ["round"]]]));
  const facts = { tests: { failed: 0 }, round: 2 };
  assert.equal(rule.run(facts), undefined);
  assert.deepEqual(rule.why(facts), [{ says: "coverage >= 80%", is: undefined, values: [["coverage", "unknown"]] }, { says: "round >= 3", is: false, values: [["round", "2"]] }]);
  assert.equal(rule.run({ ...facts, coverage: 0.8 }), true);
  assert.equal(rule.run({ ...facts, coverage: 0.7 }), false);
  assert.equal(rule.run({ round: 3 }), true);
});

test("expressions have no implicit conversions or inherited properties", () => {
  const f = { unit: { is: true, failed: 0 }, 票: { is: null }, rows: [{ is: true }, { is: false }] };
  for (const [source, result] of [
    ["unit and unit.failed == 0", true], ["not 票", undefined], ["false and 票", false], ["true or 票", true],
    ['"1" == 1', undefined], ["1 / 0 > 1", undefined], ["not unit.failed > 0", true], ["rows.missing", [undefined, undefined]],
    ["constructor", undefined], ["__proto__.x", undefined], ["unit.toString", undefined], ["票 == none", true],
    ["10 - 4 - 3", 3], ["-2 * (3 + 1) % 5", -3], ["1d + 1h + 2min + 1s + 3ms", 90121003],
    ["2 in [1, 票]", false], ["2 in [1, missing]", undefined], ["2 in [2, 票]", true], ["[1, 2] == [1, 2]", true], ["abs(-6)", 6],
    ["min(2, 1)", 1], ["max([2, 3])", 3], ["avg([])", null], ["sum([])", 0], ["avg([1,2,3])", 2]
  ]) assert.deepEqual(compile(source).run(f), result, source);
});

test("vote decisions account for missing replies and ties", () => {
  const f = { replies: [{ choice: "a", text: "yes" }, { choice: "b" }, { choice: "a" }], readers: 5 };
  for (const [source, result] of [
    ["share(replies, readers) >= 60%", true], ["top(replies.choice)", "a"], ["top([1,2])", null],
    ["first(replies).text", "yes"], ["(last(replies)).choice", "a"], ['count(replies.choice, "a")', 2],
    ["tally(replies.choice)", { a: 2, b: 1 }], ["margin(replies.choice) > readers - count(replies)", false],
    ["margin([])", 0], ["margin(missing)", undefined], ["all([true, missing])", undefined], ["any([])", false],
    ["atleast(2, [true, missing, true])", true], ["atleast(2, [false, missing])", false]
  ]) assert.deepEqual(compile(source).run(f), result, source);
});

test("only the next actual change of a clock comparison sets a deadline", () => {
  for (const [source, now, answer] of [
    ["now >= due", 10, 100], ["now > due", 100, 101], ["now == due", 100, 101], ["now == due", 101, undefined],
    ["now - 2h > 0", 0, 7200001], ["due - now <= 5", 0, 95], ["now >= due or now >= 1s", 105, 1000],
    ["now < due", 100, undefined], ["now < unknown", 0, undefined], ["now > now", 0, undefined]
  ]) assert.equal(compile(source).next({ now, due: 100 }), answer, source);
});

test("bounded grammar rejects bad calls, chained comparisons and nonlinear time", () => {
  for (const [source, error] of [
    ["known(x)", /no function/], ["a and", /end: expected a value/], ["a ; b", /character 3: cannot read/], ["avrg(1)", /character 1: there is no function avrg/],
    ["constructor(x)", /no function/], ["atleast(1)", /takes 2/], ["1 < a < 3", /character 7: compare two/],
    ["now * 2", /added/], ["count(now)", /now/], ["(", /expected a value/], ["a".repeat(2001), /2000/],
    ["(".repeat(41) + "a" + ")".repeat(41), /deep/], ["not ".repeat(41) + "a", /deep/]
  ]) assert.throws(() => compile(source), error, source);
});

test("a watch listens only to referenced rows, checks current rights and fires once", t => {
  const h = kernel(t), who = { name: "reader" }, calls = [];
  let allowed = false, visits = 0;
  h.use({ name: "source", facts: {
    T(_hub, id, caller) {
      visits++;
      return { ref: "task/" + id, values: caller === who && allowed ? { met: true } : {} };
    },
    zone: (_hub, id) => ({ ref: "zone/" + id, values: { open: 0 } })
  } });
  watch(h, "vote", compile("T12.met and zone.core.open == 0"), { who }, f => calls.push(f.T12.met));
  h.emit("sample", { ref: "task/13" });
  assert.equal(visits, 1);
  h.emit("sample", { ref: "zone/core" });
  assert.equal(visits, 2);
  assert.deepEqual(calls, []);
  allowed = true;
  h.emit("sample", { ref: "task/12" });
  h.emit("sample", { ref: "task/12" });
  assert.deepEqual(calls, [true]);
  assert.equal(visits, 3);
});

test("replacing and cancelling watches removes their timers", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 20 });
  const h = kernel(t), calls = [];
  watch(h, "end", compile("now >= 50"), {}, () => calls.push(50));
  watch(h, "end", compile("now >= 60"), {}, () => calls.push(60));
  watch(h, "stop", compile("now >= 70"), {}, () => calls.push(70));
  watch(h, "stop");
  t.mock.timers.tick(31);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(40);
  assert.deepEqual(calls, [60]);
});

test("B10 typed list equality validates the element kind and respects unknown members", () => {
  const shape = () => ({ list: "number" });
  for (const source of ["x == [1]", "[x] != [[2]]", "x in [[1],[2]]"]) {
    const rule = compile(source, { shape, gives: "flag" });
    assert.equal(rule.run({ x: [1] }), true);
    assert.equal(rule.run({ x: [undefined] }), undefined);
  }
  assert.throws(() => compile("x != [1]", { shape: () => ({ list: "text" }) }), /never be compared/);
});

test("B10 decided stays decided inside objects, lists, matching and selection", () => {
  const f = { rows: [{ a: [undefined] }], x: { a: [1] }, y: { a: [undefined] } };
  for (const s of ["x == y", "x != y", "[z] != [1]", "x in rows", "count(rows,x)", "pick(rows,'a',[1])", "count([z],false)", "first([none,z,3])", "last([3,z,none])", "z != none", "not (none < 0)", "tally([1,'1'])"])
    assert.equal(compile(s).run(f), undefined, s);
  for (const [s, value] of [["[z,1] != [2,2]", true], ["[z] in [[1],[2]]", undefined], ["count([none,1],none)", 1], ["count([none])", 0],
    ["top([1,2]) == none", true], ["1 / 0 == none", true], ["all([none])", true], ["none == 'a'", false], ["first([none,3,z])", 3], ["false and z", false]])
    assert.equal(compile(s).run(f), value, s);
});

test("C4 nested and dynamic operands cannot prove a wrong result", () => {
  const shape = ([n]) => ({ rows: { list: { parts: { status: { one: ["yes","no"] } } } }, score: "number", a: { parts: { x: "number" } }, b: { parts: { x: "number" } } })[n];
  for (const source of ["sum(['bad',1])", "score == 'two'", "count(rows,1)", "pick(rows,'status','never')", "top(rows)", "score + 1", "missing", "all([true,1])", "1 in ['1']"])
    assert.throws(() => compile(source, { shape, gives: "flag" }), /rule/, source);
  assert.equal(compile("a != b", { shape }).run({ a: {}, b: { x: 2 } }), undefined);
  assert.equal(compile("score > 0", { shape }).run({ score: Infinity }), undefined);
  assert.equal(compile("count(pick(rows,'status','yes')) == 0", { shape }).run({ rows: [{ status: "never" }] }), undefined);
  const pass = compile("score >= 80%", { shape, gives: "flag" });
  assert.equal(pass.run({ score: .8 }, { exact: { score: ["79999999999999999","100000000000000000"] } }), false);
  assert.equal(pass.run({ score: .8 }, { exact: { score: ["4","5"] } }), true);
});

test("B10 C8 units convert exactly; list holes and fact paths cannot turn into decided answers", () => {
  assert.equal(compile("now >= 1.001s").next({ now: 0 }),1001);
  assert.throws(() => compile("now > 1.0001s"),/safe/);
  assert.equal(compile("a == b").run({ a:Array(1), b:Array(1) }),undefined);
  const rule = compile("row.x == 1");
  const names = rule.names;
  names.clear();
  assert.deepEqual([...rule.names.keys()],["row.x"]);
  assert.throws(() => { rule.names.get("row.x")[1] = "y"; },TypeError);
  assert.equal(rule.run({row:{x:1,y:2}}),true);
  const expression = compile("1 + 2");
  assert.throws(() => expression.run({}, { budget: 2 }), /budget/);
  assert.equal(expression.run({}, { budget: 3 }), 3);
  assert.throws(() => rule.run({row:{x:1}},{budget:-1}),/budget/);
});

test("C8 integer time is exact even when intermediate sides exceed safe integers", () => {
  const d = Number.MAX_SAFE_INTEGER;
  for (const s of ["now + 9007199254740992 > 0", "now - 0.3ms == 0", "9".repeat(310), "now > 0.1", "now + now * 0 > 0", "1 + ".repeat(41) + "1"])
    assert.throws(() => compile(s), /safe|finite|added|deep/, s);
  for (const due of [null, undefined, 0.1, d + 1]) {
    assert.equal(compile("now < due").run({ now: 0, due }), undefined);
    assert.equal(compile("now >= due").next({ now: -2, due }), undefined);
  }
  assert.equal(compile("now + a > b").next({ now: 0, a: -d, b: -d + 2 }), 3);
  assert.equal(compile("now + a > b + a").next({ now: 0, a: d, b: 2 }), 3);
  assert.equal(compile("now + a == b + a").run({ now: 1, a: d, b: 2 }), false);
});
