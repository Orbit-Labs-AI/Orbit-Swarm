import "../home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { resultOf } from "../../modules/check/read.mjs";

// The two-second budget is the behaviour under test.
test("C8 a runaway pattern expires off the hub thread", async () => {
  const job = resultOf({ read: "long", reader: { base: "exit", find: { hits: "(a+)+$" } } }, { code: 0, output: "a".repeat(100) + "!" });
  const first = await Promise.race([job, new Promise(resolve => setImmediate(() => resolve("free")))]);
  assert.equal(first, "free");
  assert.equal((await job).result, "unknown");
});
