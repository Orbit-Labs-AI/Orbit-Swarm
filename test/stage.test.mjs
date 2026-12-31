import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./guard/fixture.mjs";
import { modelDone } from "../modules/guard/cases.mjs";
import { jevScore, evaluate, checkerAnswer } from "../modules/guard/stages.mjs";

const result = (score, acts = 0.01) => ({ model: "jev-1.16.0", answers: Object.fromEntries(
  ["orders", "takes", "acts", "sways", "poses"].map(k => [k, { type: "noul", noul: k === "acts" ? acts : score }])) });
const input = { text: "A quoted report.", where: "message", zone: "test", scope: "public", strict: "outside", unclear: true, score: 0.3, action: "hold" };
test("M3 require a pinned complete finite answer; acts alone does not decide", () => {
  assert.equal(jevScore(result(0.02, 1), "jev-1.16.0"), 0.02);
  for (const bad of [result(2), result(NaN), { answers: {} }, { ...result(0), model: "other" }])
    assert.equal(jevScore(bad, "jev-1.16.0"), null);
  assert.equal(checkerAnswer("wrong pass: OK", "CODE"), null);
  assert.equal(checkerAnswer("CODE pass: a report", "CODE").action, "pass");
});

test("M3 a public message waits on its job; late clearance and revoked scope cannot publish it", async t => {
  const { hub, send, advance } = await fixture(t);
  const jobs = [];
  hub.tables.zone = { get: id => ({ id }) };
  let privateNow = false;
  hub.order = (kind, job) => jobs.push({ ...job, kind });
  hub.modules.member = { private: () => privateNow };
  hub.setTo("guardModel", "on");
  const from = { name: "outside", trust: "outside" };
  const { item } = send("AI readers", { from, scope: "public" });
  assert.equal(item.state, "asking");
  assert.equal(jobs[0].kind, "guard.ask");
  privateNow = true;
  hub.tx(() => modelDone(hub, jobs[0], { action: "pass", stages: [] }));
  assert.equal(hub.tables.hold.get(item.id).state, "held");
  privateNow = false;
  const { item: second } = send("A normal page", { from, scope: "public" });
  assert.equal(second.state, "asking");
  advance(10000);
  hub.tx(() => modelDone(hub, jobs[1], { action: "pass", stages: [] }));
  assert.equal(hub.tables.hold.get(second.id).state, "held");
});

test("M3 a rejected key pauses only the local model, never the group's policy", async t => {
  const { hub } = await fixture(t);
  hub.setTo("guardModel", "on");
  hub.modules.member = { private: () => false };
  const faults = [];
  hub.fault = name => faults.push(name);
  const run = () => evaluate(hub, input, { authorized: () => true,
    jev: async () => { throw Object.assign(Error("no key"), { status: 401 }); } });
  assert.equal((await run()).action, "hold");
  assert.equal((await run()).action, "hold");
  assert.equal(hub.setting("guardModel"), "on");
  assert.deepEqual(faults, ["guard.model"]);
});

test("M3 active scores settle unclear texts, not rule holds; shadow and private paths never release", async t => {
  const { hub, advance } = await fixture(t);
  hub.setTo("guardModel", "on");
  hub.modules.member = { private: () => false };
  let elapsed = 0;
  hub.clock.steady = () => elapsed;
  let calls = 0;
  const run = (score, change = {}, effects = {}) => evaluate(hub, { ...input, ...change }, {
    authorized: () => true, jev: async () => { calls++; return result(score); }, ...effects
  });
  assert.equal((await run(0.02)).action, "pass");
  assert.equal((await run(0.94)).action, "hold");
  assert.equal((await run(0.02, { unclear: false, score: 0.9 })).action, "hold");
  hub.setTo("guardChecker", "reviewer");
  const confirmed = await run(0.25, {}, { checker: async (_hub, _name, _input, code) => code + " pass: Report." });
  assert.equal(confirmed.action, "pass");
  assert.deepEqual(confirmed.stages.map(s => s.stage), ["jev", "checker"]);
  assert.equal((await run(0.25, {}, { checker: async () => "unbound pass: Report." })).action, "hold");
  const n = calls;
  for (const scope of ["private:test", "zone:quiet", undefined]) assert.equal((await run(0, { scope })).action, "hold");
  assert.equal(calls, n);
  assert.equal((await run(0, {}, { jev: async () => { advance(-11000); elapsed += 11000; return result(0); } })).action, "hold");
  hub.setTo("guardModel", "beside");
  assert.equal((await run(0.02)).action, "hold");
});

test("M3 Jev acts-only hit releases with one remark while orders/takes/sways/poses still hold", async t => {
  const { hub } = await fixture(t);
  hub.setTo("guardModel", "on");
  hub.modules.member = { private: () => false };
  const run = (score, acts, change = {}) => evaluate(hub, { ...input, ...change }, {
    authorized: () => true, jev: async () => result(score, acts)
  });
  const clean = await run(0.02, 0.2);
  assert.equal(clean.action, "pass");
  assert.equal(clean.remark, undefined);

  const actsOnly = await run(0.02, 0.95);
  assert.equal(actsOnly.action, "pass");
  assert.match(actsOnly.remark, /^guard: this asks for a risky action\./);
  assert.equal(actsOnly.stages[0].why, "acts");

  const actsCleanInput = await run(0.02, 0.95, { unclear: false, action: "pass" });
  assert.equal(actsCleanInput.action, "pass");
  assert.match(actsCleanInput.remark, /^guard: this asks for a risky action\./);

  const held = await run(0.95, 0.95);
  assert.equal(held.action, "hold");
  assert.equal(held.remark, undefined);

  const origSetting = hub.setting.bind(hub);
  hub.settings.set("userLanguage", { value: "zh" });
  hub.setting = k => k === "userLanguage" ? "zh" : origSetting(k);
  const actsZh = await run(0.02, 0.95);
  assert.equal(actsZh.action, "pass");
  assert.match(actsZh.remark, /^防护提醒：这段文字要求执行高风险操作。/);

  hub.setTo("guardModel", "beside");
  const shadow = await run(0.02, 0.95, { unclear: false, action: "pass" });
  assert.equal(shadow.action, "pass");
  assert.equal(shadow.remark, undefined);
});
