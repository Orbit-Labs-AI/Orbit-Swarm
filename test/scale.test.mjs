import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import "./browser.mjs";
import { marks, progress } from "../web/scale.js";

const sum = ({ done, busy, rest }) => done + busy + rest;

test("every task has a mark of its own as long as there is room for it", () => {
  assert.deepEqual(marks(3, 2, 9), { done: 3, busy: 2, rest: 4, step: 8 });
  assert.deepEqual(marks(20, 1, 28), { done: 20, busy: 1, rest: 7, step: 4 });
  for (const all of [1, 14, 18, 28]) { const own = marks(0, 0, all); assert.equal(sum(own), all); assert.ok(own.step * all <= 112); }
});

test("with more tasks than marks what is little is still seen, and nothing looks finished that is not", () => {
  assert.deepEqual(marks(1953, 3, 1957), { done: 26, busy: 1, rest: 1, step: 4 });
  assert.deepEqual(marks(1, 0, 1957), { done: 1, busy: 0, rest: 27, step: 4 });
  assert.deepEqual(marks(1957, 0, 1957), { done: 28, busy: 0, rest: 0, step: 4 });
  for (let done = 0; done <= 87; done++) for (const busy of [0, 1, 9]) {
    if (done + busy > 87) continue;
    const own = marks(done, busy, 87);
    assert.equal(sum(own), 28);
    assert.equal(own.rest === 0, done + busy === 87);
    assert.equal(own.busy === 0, busy === 0);
  }
});

test("the scale ends with its last mark, so that the number stands beside it", () => {
  assert.deepEqual([progress(3, 2, 7), progress(59, 6, 78), progress(0, 0, 1)].map(({ props }) => props.width), [50, 110, 2]);
  assert.equal(progress(0, 0, 0), null);
});

test("more is never drawn as less", () => {
  let before = 0;
  for (let done = 0; done <= 1957; done++) { const { done: now } = marks(done, 0, 1957); assert.ok(now >= before); before = now; }
});
