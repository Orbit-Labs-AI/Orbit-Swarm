import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { address, decide, chapter, cohort } from "../modules/context/version.mjs";

test("E6 addresses preserve spelling but fold case and NFC; unsafe and ambiguous paths never resolve", () => {
  const a = address("core:/Plans/Résumé.md@7#Changes"), b = address("core:/plans/Re\u0301sume\u0301.md");
  assert.deepEqual(a, { zone: "core", place: "/Plans/Résumé.md", fold: b.fold, n: 7, part: "Changes" });
  assert.equal(address("/a.md", "core").zone, "core");
  assert.equal(address("swarm:/a.md").zone, null);
  assert.deepEqual(address("@alice/writer:handover"), { session: "alice/writer", type: "handover" });
  assert.deepEqual(address("T14:report"), { task: "T14", type: "report" });
  assert.deepEqual(address("A10@3"), { id: 10, n: 3 });
  for (const bad of ["core:/../a", "core:/a//b", "/a/./b", "/.env", "/" + "a/".repeat(9), "/" + "a".repeat(81), "a:/a@-1", "/a\\b", "A3@0"]) {
    assert.throws(() => address(bad), /address/);
  }
});

test("E7 guard, unknown base, same, missing base and second review precede merging", () => {
  const head = { n: 2, digest: "current" }, base = { n: 1, text: "a\nb\nc" };
  const plan = options => decide({ head, base, digest: "new", text: "A\nb\nc", ...options });
  assert.equal(plan({ held: true, offline: true, base: null, digest: "current" }).cause, "guard");
  assert.equal(plan({ offline: true, base: null, digest: "current" }).cause, "unknown base");
  assert.equal(plan({ base: null, digest: "current" }).state, "same");
  assert.throws(() => plan({ base: null }), /read/);
  assert.equal(plan({ propose: true, digest: "current" }).cause, "review");
  assert.equal(plan({}).cause, "clash");
  assert.equal(plan({ head: { ...head, text: "a\nb\nC" } }).merged, "A\nb\nC");
  assert.equal(plan({ base: head }).state, "head");
});

test("E7 a duplicate heading needs a line range, and a partial read does not stand for the whole", () => {
  const value = "preface\n# Test\na\n## Check\ntext\n# Test\nb";
  assert.throws(() => chapter(value, "Test"), /2-5.*6-7/);
  assert.equal(chapter(value, "2-5"), "# Test\na\n## Check\ntext");
  assert.equal(chapter(value, "Check"), "## Check\ntext");
  assert.throws(() => chapter(value, "0-20"), /part/);
});

test("S28 a rollout is stable across successors and grows monotonically until explicit promotion", () => {
  const roots = Array.from({ length: 1000 }, (_, i) => "root-" + i);
  const canary = roots.filter(root => cohort(root, 10));
  assert.ok(canary.length > 50 && canary.length < 150);
  assert.ok(canary.every(root => cohort(root, 10) && cohort(root, 20)));
  assert.ok(roots.every(root => cohort(root, 100)));
  assert.throws(() => cohort("x", 0), /share/);
});
