import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { condition, sheet, assess, digest, diff, leaves } from "../modules/check/sheet.mjs";

const hub = { modules: { type: { get(h, board, name, version) {
  if (!["clean", "node", "json", "exit"].includes(name)) throw Error("unknown type");
  return { id: name, v: version ?? 2 };
} } } };

test("C8 parse commands, sentences, aliases, options and protected names", () => {
  assert.deepEqual(condition("speed: `node bench` -> n > 5 (read json result.json, 4 cores, 8 GB, 9 GB disk, 10 min, on linux, env node, keep report)"), {
    name: "speed", command: "node bench", by: "command", rule: "n > 5", must: true, weight: 1, read: "json", source: "result.json",
    needs: { cores: 4, memory: 8, disk: 9, minutes: 10, has: ["linux"], alone: false, things: {} }, env: "node", keep: ["report"], times: 1
  });
  assert.equal(condition("`echo yes` → code == 0").rule, "code == 0");
  assert.equal(condition("`node --test test/a.test.mjs` → failed == 0").read, "tests");
  assert.equal(condition("`node --test test/a.test.mjs` → failed == 0 (read junit)").read, "junit");
  assert.equal(condition("A task with four words (in brackets)").text, "A task with four words (in brackets)");
  assert.equal(condition("A task with four words").name, "a_task_with_four");
  assert.deepEqual(condition("clear: Easy to read (person, may, weight 3)"), { name: "clear", by: "person", text: "Easy to read", must: false, weight: 3 });
  assert.equal(condition("rubric: core:/rubrics/api.md@3").name, "api");
  assert.equal(condition("base: rubric: core:/rubrics/api.md@3").name, "base");
  assert.equal(condition("check: reload").check, "reload");
  for (const line of ["`echo` (500 rockets)", "`x` -> no(", "`foo", "", "hub: before", "score: done", "test (weight 0)",
    "a (judges 4)", "b (agent, bogey)", "x (scale 3, at least 4)", "y (self)", "z (read tests)", "`run` (reads ../bad)"])
    assert.throws(() => condition(line), undefined, line);
  assert.throws(() => sheet(hub, ["one: a", "one: b"]), /2.*one/);
  assert.throws(() => sheet(hub, ["one: a"], { pass: "met" }), /met/);
});

test("C8 pin rubric versions, list just changed conditions, refuse a cycle with its path", () => {
  const page = version => "# API\npass: must and score >= 80% and atleast(2, [names, short, stable])\n"
    + "good: core:/good.md\nbad: core:/bad.md → errors, names\n- errors: Says what to do (agent, weight 3, scale 4, at least 3)\n  4: next command\n  2: cause\n"
    + "- names: One name (may)\n- short: Short (may)\n- stable: Stable " + version + " (may)\n";
  const h = { modules: { context: { read: (_, path) => {
    const version = path.endsWith("@3") ? 3 : 4;
    return { id: 5, version, type: "rubric", text: page(version) };
  } } } };
  const s = sheet(h, ["rubric: core:/api.md@3"]);
  const latest = sheet(h, ["rubric: core:/api.md"]);
  assert.equal(s.conditions[0].version, 3);
  assert.notEqual(s.digest, latest.digest);
  assert.deepEqual(diff(s, latest), ["api.stable"]);
  assert.equal(s.conditions[0].sheet.conditions[0].grades[4], "next command");
  assert.deepEqual(s.conditions[0].sheet.bad[0].names, ["errors", "names"]);
  const known = { "api.errors": { is: true, value: 4 }, "api.names": { is: true }, "api.short": { is: true }, "api.stable": { is: false } };
  assert.equal(assess(s, known).met, true);
  assert.equal(assess(s, { ...known, "api.names": { is: false } }).met, false);
  h.modules.context.read = (_, path) => ({ type: "rubric", version: 1, text: "- rubric: core:/" + (path.includes("api") ? "base" : "api") + ".md" });
  assert.throws(() => sheet(h, ["rubric: core:/api.md"]), /api.*base.*api/);
});

test("S110 execution digest excludes label and weight, but pins limit, files, versions, grade meanings and validity at sheet level", () => {
  const make = (name, min, weight, valid = "5m") => sheet(hub, [name + ": `run` (reads src, keep log, valid " + valid + ", weight " + weight + ", " + min + " min)"], { type: "fix" });
  const s = make("unit", 10, 2), [first] = leaves(s);
  assert.equal(first.first, true);
  assert.equal(first.valid, 300000);
  assert.equal(first.read, "check/:exit@2");
  assert.equal(first.env, "env/:clean@2");
  for (const changed of [make("alias", 10, 2), make("unit", 10, 3), make("unit", 10, 2, "6m")]) {
    assert.equal(leaves(changed)[0].digest, first.digest);
    assert.notEqual(changed.digest, s.digest);
  }
  assert.notEqual(leaves(make("unit", 1, 2))[0].digest, first.digest);
  assert.equal(digest({ a: [1, { x: 1, y: 0 }], b: 4 }), digest({ b: 4, a: [1, { y: 0, x: 1 }] }));
  assert.notEqual(sheet(hub, ["A (scale 3)\n  2: good"]).conditions[0].digest, sheet(hub, ["A (scale 3)\n  2: bad"]).conditions[0].digest);
});

test("C8 weighted grades keep a reduced fraction and compare exactly; unknown may leaves score unknown", () => {
  const s = sheet(hub, ["a: Done (weight 4)", "b: Clear (may)"], { pass: "score >= 80%" });
  const yes = { is: true }, no = { is: false };
  const f = assess(s, { a: yes, b: no });
  assert.equal(f.met, true);
  assert.deepEqual(f.exact.score, ["4", "5"]);
  assert.equal(assess(s, { a: yes }).met, undefined);
  assert.equal(assess(sheet(hub, []), {}).score, undefined);
  assert.equal(assess(sheet(hub, ["a: Done (scale 100)"], { pass: "score >= 80%" }), { a: { is: false, value: 79 } }).met, false);
  let seed = 429;
  const roll = n => (seed = seed * 16807 % 2147483647) % n;
  for (let i = 0; i < 50; ++i) {
    const u = roll(100) + 1, v = roll(100) + 1, a = roll(u + 1), b = roll(v + 1), weight = roll(100) + 1;
    const pair = sheet(hub, ["a: first (scale " + u + ", weight " + weight + ")", "b: second (scale " + v + ")"], { pass: "score >= 80%" });
    const facts = assess(pair, { a: { is: true, value: a }, b: { is: false, value: b } });
    const numerator = a * weight * v + b * u, denominator = u * v * (1 + weight);
    assert.equal(facts.met, numerator * 5 >= denominator * 4);
    assert.equal(+facts.exact.score[0] * denominator, +facts.exact.score[1] * numerator);
  }
});

test("C8 bound each sheet before parsing and count at most 200 expanded conditions", () => {
  const full = Array.from({ length: 30 }, (_, i) => "c" + i + ": Check");
  assert.equal(sheet({}, full).conditions.length, 30);
  assert.throws(() => sheet({}, [...full, "another: More"]), /30/);
  const h = { modules: { context: { read: () => ({ version: 1, type: "rubric", text: full.map(c => "- " + c).join("\n") }) } } };
  assert.throws(() => sheet(h, full.slice(0, 7).map((_, i) => "rubric: core:/r" + i + ".md")), /200/);
});
