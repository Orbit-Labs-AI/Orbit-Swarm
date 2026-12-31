import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { changes, merge, units } from "../modules/context/merge.mjs";

test("E7 non-touching edits merge once, touching edits clash, repeated lines delete once", () => {
  assert.equal(merge("a\nb\nc", "A\nb\nc", "a\nb\nC").text, "A\nb\nC");
  assert.ok(merge("a\nb\nc", "A\nb\nc", "a\nB\nc").places.length);
  assert.equal(merge("a\na\na\n", "a\na\n", "a\na\n").text, "a\na\n");
  const long = "a".repeat(201) + "。";
  assert.equal(merge(long + "middle. end", "A".repeat(201) + "。middle. end", long + "middle. End").text, "A".repeat(201) + "。middle. End");
  assert.ok(merge("a\n", "b\n".repeat(2001), "a\n").places);
});

test("E7 1,500 deterministic pairs of separated edits agree with the two substitutions", () => {
  let state = 3817;
  const pick = n => (state = state * 16807 % 2147483647) % n;
  for (let i = 0; i < 1500; i++) {
    const base = Array.from({ length: 6 + pick(12) }, (_, j) => j + "\n");
    const a = pick(base.length - 2), b = a + 2 + pick(base.length - a - 2);
    const mine = base.with(a, "one\n"), theirs = base.with(b, "two\n");
    const result = merge(base.join(""), mine.join(""), theirs.join(""));
    assert.equal(result.text, mine.with(b, "two\n").join(""));
    assert.equal(changes(base, units(result.text)).length, 2);
  }
});
