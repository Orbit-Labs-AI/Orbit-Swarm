import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { deprecation, renameState, negotiate, versionHeader } from "../core/wire.mjs";
import { promises, releases } from "./table/compare.mjs";

const history = { name: "task.done", since: "1.1", until: "1.3", at: "2026-01-01", sunset: "2026-04-01" };
const old = { version: "1.0.0", functions: [{ name: "task.done", args: [{ name: "size", kind: "(s,m)", must: false }] }] };
const current = { version: "1.1.0", functions: [{ ...old.functions[0], name: "task.hand", was: [history] }] };

test("S126 a rename lasts two minors AND ninety days; names direct to the replacement for two more", () => {
  const march = Date.parse("2026-03-31"), april = Date.parse("2026-04-01");
  assert.equal(renameState(history, "1.3.0", march), "works");
  assert.equal(renameState(history, "1.2.9", april), "works");
  assert.equal(renameState(history, "1.3.0", april), "suggest");
  assert.equal(renameState(history, "1.5.0", april), "gone");
  assert.equal(renameState({ ...history, until: "1.2" }, "1.2.0", april), "works");
  const notice = deprecation(current.functions[0], "task.done", current.version, march);
  assert.match(notice.say, /task done is called task hand/);
  assert.equal(notice.headers.Deprecation, "@" + Date.parse(history.at) / 1000);
  assert.equal(notice.headers.Sunset, new Date(history.sunset).toUTCString());
  assert.throws(() => deprecation(current.functions[0], "task.done", "1.3.0", april), { error: "unknown", next: ["swarm task hand"] });
  assert.throws(() => deprecation({ ...current.functions[0], final: true }, "task.done", "1.2.0", march), { error: "unknown" });
});

test("S126 a release cannot remove a command, value or field or require what was optional", async () => {
  assert.deepEqual(promises(old, current), []);
  assert.match(promises(old, { ...current, functions: [] }).join(), /task.done/);
  const changed = structuredClone(current);
  changed.functions[0].args[0] = { name: "size", kind: "(m,l)", must: true };
  changed.functions[0].args.push({ name: "reason", must: true });
  const problems = promises(old, changed).join();
  assert.match(problems, /size.*required/);
  assert.match(problems, /reason.*required/);
  assert.match(problems, /size.*lost s/);
  assert.match(promises(current, { version: "1.2.0", functions: [{ ...current.functions[0], was: [] }] }).join(), /task.done/);
  const versions = releases();
  assert.ok(versions.length >= 1, "test/table/ must contain release table snapshots");
  for (let i = 1; i < versions.length; i++) for (const prior of versions.slice(0, i)) {
    assert.deepEqual(promises(prior, versions[i]), []);
  }
  const [{ declared }, { MODULES }] = await Promise.all([import("../core/frame.mjs"), import("../core/modules.mjs")]);
  const live = { ...declared(MODULES), at: new Date().toISOString().slice(0, 10) };
  for (const prior of versions) assert.deepEqual(promises(prior, live), []);
  assert.ok(live.functions.some(f => f.was?.length), "live table must declare at least one real was rename");
});

test("S36 choose the highest shared minor and fail closed on a disjoint or malformed header", () => {
  assert.equal(negotiate(versionHeader("sha256:9f2c1d7e4b1a")), 1);
  assert.equal(negotiate('"0.2.0";protocol="1.3";min=1;max=3;table="abc"'), 1);
  for (const header of ['"0.2.0";protocol="1.3"', '"0.2.0";protocol="2.1"', '"0.2.0";protocol="1.3";min=2;max=3', "bad"]) {
    assert.throws(() => negotiate(header), { error: "old", status: 426 });
  }
  assert.throws(() => negotiate('"0.1.0";protocol="0.9";min=9;max=9'), e => e.error === "old" && e.status === 426 && /swarm update/.test(e.say));
});
