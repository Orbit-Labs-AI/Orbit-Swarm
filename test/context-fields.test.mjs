import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { fields, placement } from "../modules/context/fields.mjs";

test("E9 a document keeps the source and takes its fields anew; both skill description styles work", () => {
  const sample = "---\r\nname: small-test\r\ndescription: >\r\n  Try a task.\r\n  Compare it.\r\nfrom:\r\n  - T1\r\n  - T2\r\nfixed: true\r\n---\r\n# Try";
  assert.deepEqual(fields(sample, "/kit/skill/small-test/SKILL.md"), {
    name: "small-test", description: "Try a task. Compare it.", from: ["T1", "T2"], fixed: true
  });
  assert.deepEqual(fields("---\nowner: '@red'\ncovers: [src, 'a,b']\nmeaning: |\n  one\n  two\n---\n", "report.md"),
    { owner: "@red", covers: ["src", "a,b"], meaning: "one\ntwo" });
  assert.deepEqual(fields("---\nignored\ncount: 8\n---\n", "x.md"), { count: 8 });
  assert.throws(() => fields("---\nignored\n---\n", "/kit/prompt/a.md"), /line 2/);
  assert.throws(() => fields("---\nname: a\nname: b\n---\n", "/kit/skill/a/SKILL.md"), /line 3/);
  assert.throws(() => fields("---\nname: a\nmetadata:\n  license: restricted\n---\n", "/kit/skill/a/SKILL.md"), /line 4/);
  assert.deepEqual(fields('{"allow":["read"]}', "/kit/tools/x.json"), { allow: ["read"] });
  assert.throws(() => fields("[]", "/kit/tools/x.json"), /object/);
});

test("E9 choose the first usable place, never turn a title into another path", () => {
  const placed = (templates, values) => placement(templates, values).place;
  const places = ["/tasks/{task}/report.md", "/reports/{date}-{title}.md"];
  assert.equal(placed(places, { task: "T4" }), "/tasks/T4/report.md");
  assert.equal(placed(places, { date: "day", title: "Prove this" }), "/reports/day-Prove this.md");
  assert.equal(placed("/agents/{agent}/handover.md", { agent: "alice/writer" }), "/agents/alice/writer/handover.md");
  assert.throws(() => placed(places, { task: "../T2" }), /place/);
});
