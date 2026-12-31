import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { countsIn, resultOf, fixtureOf } from "../modules/check/read.mjs";
import { coverage, junit, lastObject } from "../modules/check/reports.mjs";

test("C8 child reader cannot forge passed/failed when tests parser found no summary", async () => {
  const got = await resultOf(
    { read: "custom", reader: { base: "tests", find: { passed: "ok=(\\d+)", failed: "bad=(\\d+)" } } },
    { code: 0, seconds: 1, output: "ok=5 bad=0" }
  );
  assert.equal(got.result, "unknown");
});

test("C8 TLA+ uses the final state summary rather than an earlier Progress line", async () => {
  const log = [
    "Progress(1): 10 states generated, 5 distinct states found, 3 states left on queue.",
    "Model checking completed. No error has been found.",
    "20 states generated, 10 distinct states found, 0 states left on queue.",
    "The depth of the complete state graph search is 4."
  ].join("\n");
  const got = await resultOf({ read: "tla" }, { code: 0, seconds: 1, output: log, driver: { required: ["Safe"], configured: ["Safe"] } });
  assert.equal(got.result, "pass");
});

test("C8 real tests whose names end in .mjs must pass or fail, not become unknown", async () => {
  const passLog = "TAP version 13\n# Subtest: loads core/rule.mjs\nok 1 - loads core/rule.mjs\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n";
  const failLog = "TAP version 13\n# Subtest: loads core/rule.mjs\nnot ok 1 - loads core/rule.mjs\n1..1\n# tests 1\n# suites 0\n# pass 0\n# fail 1\n";
  assert.equal((await resultOf({ read: "tests" }, { code: 0, seconds: 1, output: passLog })).result, "pass");
  assert.equal((await resultOf({ read: "tests" }, { code: 1, seconds: 1, output: failLog })).result, "fail");
});

test("C8 junit requires real testcases, honors <skipped/> and '>' in attributes", () => {
  assert.equal(junit('<testsuite tests="3" failures="0"/>')?.passed ?? 0, 0);
  assert.equal(junit('<testsuite tests="1"><testcase name="a"><skipped/></testcase></testsuite>')?.passed ?? 0, 0);
  assert.equal(junit('<testsuite tests="1" failures="1"><testcase name="a"><failure message="x > y"/></testcase></testsuite>')?.failed, 1);
});

test("C8 coverage merges repeated classes for one file and lastObject survives stray '{'", () => {
  const cob = '<coverage><class filename="src/a.py" name="A"><line number="1" hits="1"/></class><class filename="src/a.py" name="B"><line number="2" hits="1"/></class></coverage>';
  assert.equal(coverage(cob, { "src/a.py": [1, 2] })?.changed, 1);
  assert.deepEqual(lastObject('starting {phase 1\n{"value": 42}\n'), { value: 42 });
});


const read = (read, output, extra, options) => resultOf({ read, ...options }, { code: 0, seconds: 1, output, ...extra });
const expect = async (expected, ...args) => assert.equal((await read(...args)).result, expected, args[1].slice(0, 120));

test("C8 only executed cases count, not Node files, failed loads, suites, skips or todos", async () => {
  for (const [name, passed, failed, result, directive = ""] of [
    ["test/empty.test.mjs", 1, 0, "unknown"], ["test/import.test.mjs", 0, 1, "unknown"],
    ["deferred", 0, 0, "unknown", " # SKIP"], ["later", 0, 0, "unknown", " # TODO"],
    ["works", 1, 0, "pass"], ["broken", 0, 1, "fail"]
  ]) {
    const log = "TAP version 13\n# Subtest: " + name + "\n" + (failed ? "not " : "") + "ok 1 - " + name + directive
      + "\n  ---\n  duration_ms: 1.2\n  type: 'test'\n  ...\n1..1\n# tests 1\n# suites 0\n# pass " + passed + "\n# fail " + failed;
    const got = await read("tests", log, { code: failed });
    assert.equal(got.result, result, name);
    assert.equal(!!got.facts?.failed, result === "fail");
  }
  await expect("unknown", "tests", "# pass 1\n# fail 0");
  await expect("unknown", "tests", "✔ suite (3ms)\nℹ tests 0\nℹ suites 1\nℹ pass 0\nℹ fail 0");
  await expect("fail", "tests", "✖ undo (1ms)\nℹ tests 1\nℹ pass 0\nℹ fail 1", {}, { rule: "code == 0" });
  assert.deepEqual(countsIn("not ok 1 - one\nok 2 - two\n1..2"), { passed: 1, failed: 1, skipped: 0, total: 2, names: ["one"] });
});

test("C8 reads the last summary from pytest, Jest, Vitest, Go, Cargo and JUnit console", () => {
  for (const log of [
    "2 passed, 1 failed\n=== 3 passed, 1 skipped in 0.22s ===", "Tests:       1 skipped, 3 passed, 4 total",
    " Tests  3 passed | 1 skipped (4)", "--- PASS: A\n--- PASS: B\n--- PASS: C\n--- SKIP: D\nPASS\nok\tpkg\t1s",
    "test result: ok. 3 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out",
    "[ 4 tests found ]\n[ 1 tests skipped ]\n[ 3 tests successful ]\n[ 0 tests failed ]"
  ]) assert.deepEqual(countsIn(log), { passed: 3, failed: 0, skipped: 1, total: 4, names: [] }, log);
  assert.deepEqual(countsIn("FAILED test_api.py::test_b - bad\n1 failed, 2 passed").names, ["test_api.py::test_b"]);
  assert.deepEqual(countsIn("Tests: 1 failed, 2 passed, 3 total\nTest Suites: 1 passed, 1 total").failed, 1);
});

test("C8 corrupt, missing, cut or interrupted results cannot certify a pass", async () => {
  await expect("fail", "exit", "", { code: 1 });
  for (const extra of [{ code: 127 }, { code: 126 }, { signal: "TERM" }, { cut: 1 }, { state: "lost" }]) await expect("unknown", "exit", "", extra);
  await expect("fail", "exit", "", { cut: 1, code: 1 });
  await expect("pass", "json", 'line\n{"value":3}\n{\n"value":4\n}', {}, { rule: "value == 4" });
  await expect("fail", "json", '{"code":0}', { code: 1 });
  await expect("unknown", "json", "none");
  await expect("unknown", "junit", '<testsuite tests="12">');
  await expect("unknown", "junit", '<testsuite tests="4" skipped="4"/>');
  const report = '<testsuites tests="2"><testsuite tests="2" failures="1"><testcase name="success"/><testcase name="undo"><failure/></testcase></testsuite></testsuites>';
  const got = await read("junit", "", { kept: { xml: Buffer.from(report) } }, { source: "xml" });
  assert.deepEqual(got.facts, { code: 0, seconds: 1, passed: 1, failed: 1, skipped: 0, total: 2, names: ["undo"] });
  const driver = { changed: { "src/a": [1, 2] } };
  await expect("fail", "cover", "SF:src/a\nDA:1,1\nDA:2,0\nend_of_record", { driver });
  await expect("pass", "cover", '<coverage><class filename="src/a"><line number="1" hits="1"/><line number="2" hits="3"/></class></coverage>', { driver });
});

test("C8 formal traps: protected manifest, missing properties, timeout and inconsistent premises", async () => {
  const lean = { driver: { required: ["lemma1", "lemma2"] } };
  const one = "'lemma1' depends on axioms: [propext,\n Classical.choice, Quot.sound]\n";
  const both = one + "'lemma2' does not depend on any axioms\n";
  await expect("pass", "lean", both, lean);
  await expect("unknown", "lean", "ok");
  await expect("unknown", "lean", one + one + "axioms=2", lean);
  await expect("fail", "lean", both.replace("propext", "ofReduceBool"), lean);
  await expect("fail", "lean", both + "declaration uses 'sorry'", lean);
  await expect("fail", "dafny", "4 verified, 0 errors\nassume x");
  await expect("unknown", "dafny", "4 verified, 0 errors, 1 time out");
  await expect("pass", "dafny", "Dafny program verifier finished with 4 verified, 0 errors");
  const tla = { driver: { required: ["Safe"], configured: ["Safe"] } };
  const log = "Model checking completed. No error has been found.\n12 states generated, 4 distinct states found, 0 states left on queue.\nThe depth of the complete state graph search is 3.";
  await expect("pass", "tla", log, tla);
  await expect("unknown", "tla", log, { driver: { required: ["Safe"], configured: [] } });
  await expect("fail", "tla", log.replace("4 distinct", "1 distinct"), tla);
  await expect("unknown", "tla", log, { ...tla, code: 75 });
  await expect("unknown", "smt", "unsat\nsat\n");
  await expect("fail", "smt", "unsat", { driver: { premises: "unsat" } });
  await expect("unknown", "smt", "unknown", { driver: { premises: "sat" } });
  await expect("pass", "smt", "unsat", { driver: { premises: "sat" } });
});

test("C8 fixture facts are available to preflight but cannot enter real runs", async () => {
  const condition = { read: "custom", reader: { base: "tests", find: { lines: "lines (\\d+)" } } };
  const row = { code: 0, output: "lines 12", facts: { passed: 1, failed: 0 } };
  assert.equal((await fixtureOf(condition, row)).facts.lines, 12);
  assert.equal((await resultOf(condition, row)).result, "unknown");
});

test("C8 inherited reader limits survive child rules, absent captures and invalid numbers", async () => {
  const reader = { base: "exit", find: { n: "item (\\S+)", hits: "item" }, holds: "hits > 0", unknown: "n < 0" };
  await expect("unknown", "mine", "item bad", {}, { reader });
  await expect("unknown", "mine", "x", {}, { reader });
  await expect("unknown", "mine", "item 1", {}, { reader: { ...reader, find: { code: "item" } } });
  await expect("pass", "mine", "item 1\nitem 2", {}, { reader, rule: "n == 2 and hits == 2" });
  await expect("fail", "mine", "item 1", { code: 1 }, { reader, rule: "hits > 0" });
});
