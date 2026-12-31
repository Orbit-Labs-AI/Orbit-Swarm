import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { rates, estimate, extra, thin, assessPass, agreement, tried, outcome } from "../modules/check/worth.mjs";

test("P5 uncalibrated estimates never decide; after twenty outcomes at most one additional tester", () => {
  const samples = Array.from({ length: 20 }, (_, id) => ({ id, by: "reviewer", proof: id, name: "undo", outcome: id % 2 ? "missed" : "good" }));
  const known = rates([...samples, samples[1], { ...samples[2], id: 50, proof: 51, took: 2 }]);
  assert.deepEqual(known, { n: 20, finds: 4 / 16, refuses: 1 / 20 });
  const tester = { family: "first", ...known };
  const sure = estimate(0.64, [tester]);
  assert.equal(estimate(0.64, [tester, tester]).chance, sure.chance);
  assert.ok(estimate(0.64, [tester, { ...tester, family: "other" }]).chance > sure.chance);
  assert.equal(extra("hard", 1, { ...sure, n: 19 }), 0);
  assert.equal(extra("hard", 1, sure), 1);
  assert.equal(extra("security", 2, sure), 1);
  assert.equal(extra("hard", 3, sure), 0);
  assert.equal(extra("hard", 1, { n: 30, chance: 0.99 }), 0);
  assert.equal(extra("plain", 1, sure), 0);
  const pass = { at: 1, result: "pass" }, fail = { ...pass, result: "fail" };
  assert.equal(outcome(pass, {}, 10), undefined);
  assert.equal(outcome(pass, {}, 14 * 86400000 + 1), "good");
  assert.equal(outcome(pass, { repaired: 20 }, 21), "missed");
  assert.equal(outcome(fail, { overturned: 20 }, 21), "refused");
  assert.equal(outcome(fail, { abandoned: 20 }, 21), "found");
});

test("S112 short passes count with real evidence, not copied words, a nonexistent line or no step", () => {
  const words = ["Looked at line 2", "Looked at line 4", "Looked at line 5"];
  const evidence = { lines: { "src/a": 10 }, runs: ["R8"], objects: ["sha256:full"], worked: true };
  assert.equal(thin("Ran R8", ["R8"], evidence, words), false);
  for (const ref of ["src/a:0", "src/a:11", "R9", "sha256:empty"]) assert.equal(thin("Tested", [ref], evidence, words), true);
  assert.equal(thin("Looked at line 8", ["src/a:8"], evidence, words), true);
  assert.equal(thin("R8", ["R8"], { ...evidence, worked: false }, []), true);
  assert.throws(() => thin("ok", [], evidence, []), /--saw/);
});

test("C8 tried rubrics need two families, all good examples and failures on the named conditions", () => {
  const page = { good: ["a"], bad: [{ path: "b", names: ["errors"] }] };
  const pair = f => [{ path: "a", family: f, met: true }, { path: "b", family: f, met: false, failed: ["errors"] }];
  assert.equal(tried(page, [...pair("a"), ...pair("b")]), true);
  assert.equal(tried(page, [...pair("a"), ...pair("a")]), false);
  const wrong = [...pair("a"), ...pair("b")];
  wrong.at(-1).failed = ["other"];
  assert.equal(tried(page, wrong), false);
  const same = Array.from({ length: 10 }, () => [true, true]);
  assert.equal(agreement(same).ac1, 1);
  const mixed = same.map((v, i) => i < 5 ? [true, false] : v);
  assert.deepEqual(agreement(mixed).send, [0, 1, 2]);
  assert.deepEqual(agreement(mixed.slice(1)).send, []);
});

test("P5 a refusal followed by a repair and a pass followed by a revert are distinct known outcomes", async t => {
  const { kernel } = await import("./kernel.mjs");
  const h = kernel(t), zone = "core", check = h.modules.check;
  const sheet = check.sheet(h, ["scope: Applies to every item"]);
  const task = h.modules.task.add(h, { zone, title: "Calibrate", spec: {} }, "user");
  const about = "task/T" + task.number;
  const attempt = (round, result) => {
    const id = check.startProof(h, { about, zone, person: "user", round, kind: "real", sheet,
      subject: { kind: "entry", place: about, version: round } });
    const v = check.record(h, h.tables.proof.get(id), sheet.conditions[0],
      { how: "agent", family: "one", by: "reviewer", class: "class", result });
    check.decide(h, id);
    return v;
  };
  const first = attempt(1, "fail"), second = attempt(2, "pass");
  assert.equal(h.tables.verdict.get(first).outcome, "found");
  h.emit("repo.reverted", { zone, ref: "task/" + task.id, data: { round: 2 } });
  assert.equal(h.tables.verdict.get(second).outcome, "missed");
  assert.equal(check.worth(h, "class", zone).n, 2);
});

test("S112 a fourth numbered copy is thin within one proof or across the same tester class", async t => {
  const { kernel } = await import("./kernel.mjs");
  const h = kernel(t), zone = "core";
  h.tables.session.add({ name: "reviewer", role: "verify", state: "working", zone, since: 1, moved: 2, step: "tested", stepAt: 10 });
  const invitation = { agent: "reviewer", how: "agent", class: "play:high", at: 1 };
  const check = text => assessPass(h, { id: 4, zone, subject: { kind: "tree" } }, invitation, text, ["file:1"], { lines: { file: 2 } });
  for (let i = 1; i <= 3; i++) {
    for (const [proof, by, text] of [[4, "reviewer", "Checked row " + i], [i, "other" + i, "Checked item " + i]]) {
      h.tables.verdict.add({ zone, proof, name: "line" + i, digest: "d", at: i, by, how: "agent", class: "play:high",
        text, result: "pass", saw: ["file:1"] });
    }
  }
  assert.equal(check("Checked row 4"), true);
  assert.equal(check("Checked item 4"), true);
  assert.equal(check("I ran the parser"), false);
});

test("S112 passing more than three conditions on one proof with one report does not trigger judge.thin", async t => {
  const { kernel } = await import("./kernel.mjs");
  const { local } = await import("../core/rights.mjs");
  const h = kernel(t), zone = "core", check = h.modules.check;
  await h.start();
  h.tables.zone.put({ id: zone, title: "Core", state: "open", opened: 1 });
  const task = h.modules.task.add(h, { zone, title: "Multi", spec: {} }, "user");
  const about = "task/T" + task.number;
  const lines = ["a: Cond A", "b: Cond B", "c: Cond C", "d: Cond D", "e: Cond E"];
  const sheet = check.sheet(h, lines);
  const id = check.startProof(h, { about, zone, person: "user", round: 1, kind: "real", sheet,
    subject: { kind: "entry", place: about, version: 1, digest: "sha256:" + "a".repeat(64) } });
  h.tables.session.add({ name: "user", role: "verify", state: "working", zone, since: 1, moved: 2, step: "node --test", stepAt: h.now() + 10 });
  check.invite(h, id, { names: ["a", "b", "c", "d", "e"], agent: "user", person: "user", family: "gpt", class: "gpt:high", epoch: [0, 1] });
  const caller = local;
  const ref = "sha256:" + await h.objects.put(Buffer.from("Verified all five conditions in report.")); 
  for (const name of ["a", "b", "c", "d", "e"]) {
    const args = { what: "P" + id, name, result: "pass", text: "All five conditions verified; see report.md", saw: [ref] };
    const intent = check.bind(h, "check.judge", args, caller);
    check.judge(h, args, { ...caller, intent }, { intent, checked: { refs: [ref], objects: [ref], lines: {} } });
  }
  const verdicts = h.tables.verdict.all("WHERE proof=?", id);
  assert.equal(verdicts.length, 5);
  assert.ok(verdicts.every(v => v.why == null));
});
