import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "../modules/type/registry.mjs";
import { board, get, trial } from "../modules/type.mjs";
import { kernel, person } from "./kernel.mjs";
import { local } from "../core/rights.mjs";

function setup(source = "round > 1 and speed.ms > last.speed.ms", now = () => 0) {
  const hub = { now };
  const parent = { board: "job", id: "job", title: "Job", about: "Calculate a cost", differs: "Basic job" };
  const speed = { ...parent, id: "fast", base: "job", fields: { goal: { type: "number", must: true } },
    rules: { until: source }, cases: [
      { say: "first round", facts: { round: 1, speed: { ms: 2 }, last: null }, then: { until: false } },
      { say: "requires goal", set: {}, then: "refused" },
      { say: "absent", facts: { round: 2 }, then: { until: "?" } }
    ] };
  board(hub,"job",{ builtins: [parent, speed], keys: { until: { type: "rule", order: "free", gives: "flag", about: "stop" } },
    facts: { round: "number", speed: { parts: { ms: "number" } }, last: { parts: "any" } },
    replay(window) { return window.visible.map(id => ({ what: "job/" + id, before: "wait", moments: [{ round: 2, speed: { ms: 4 }, last: { speed: { ms: 3 } } }] })); },
    simulate(type, record) { return record.moments.some(f => type.rule("until").run(f)) ? "stop" : "wait"; }
  });
  return hub;
}

test("S90 C7 cases reject a changed sign, distinguish unknown from false and check refusal", () => {
  assert.equal(get(setup(),"job","fast").rule("until").run({ round: 1 }), false);
  assert.throws(() => get(setup("speed.ms > last.speed.ms"),"job","fast"), /first round.*until is undecided, not false/);
  assert.throws(() => get(setup("round < 2 or speed.ms > last.speed.ms"),"job","fast"), /first round.*true, not false/);
});

test("S90 protected driver measurements may not be replaced by patterns", () => {
  const h = {};
  board(h,"job",{ keys: { find: { type:"patterns", order:"adds", about:"figures" } },
    protected: () => ({ passed: "number" }),
    builtins: [{ board:"job", id:"root", title:"Root", about:"status", differs:"first", rules:{ find:{ passed:"fake" } } }]
  });
  assert.throws(() => get(h,"job","root"),/protected measurement passed/);
});

test("S90 cases without set honor sibling presets and defer audience-dependent counts", () => {
  const hub = {};
  const base = { board: "msg", id: "base", title: "Base", about: "Base", differs: "Base" };
  board(hub, "msg", {
    builtins: [base],
    keys: { closes: { type: "rule", order: "free", gives: "flag", about: "close" } },
    facts: { readers: "number", count: "number" },
  });
  const parent = get(hub, "msg", "base");
  const withOf = {
    board: "msg", id: "pick", base: "base", title: "Pick", about: "Pick", differs: "Has of preset",
    fields: {
      options: { type: "list", value: ["yes", "no"] },
      preferred: { type: "one", of: "options", value: "yes" },
    },
    rules: { closes: "preferred == 'yes'" },
    cases: [{ say: "default preferred closes", facts: {}, then: { closes: true } }],
  };
  assert.doesNotThrow(() => build(hub, withOf, parent), "play() should populate sibling fields before checking of-field presets");

  const withPct = {
    board: "msg", id: "quorum", base: "base", title: "Quorum", about: "Quorum", differs: "Has % preset",
    fields: { need: { type: "count", value: "60%" } },
    rules: { closes: "count > 0" },
    cases: [{ say: "unrelated rule case without readers", facts: { count: 1 }, then: { closes: true } }],
  };
  assert.doesNotThrow(() => build(hub, withPct, parent), "play() should not crash on % count preset when case omits readers");
});

test("S90 play() checks take bounds and accepted edges, rejects misspelled rule keys and vacuous filler", () => {
  const hub = {};
  const base = { board: "job", id: "job", title: "Job", about: "Base", differs: "Base" };
  board(hub, "job", {
    builtins: [base],
    keys: {
      most: { type: "number", order: "less", min: 1, max: 100, about: "max rounds" },
      judge: { type: "one", order: "up", choices: ["self", "agent", "person"], about: "who judges" }
    }
  });
  const parent = get(hub, "job", "job");
  const capped = {
    board: "job", id: "capped", base: "job", title: "Capped", about: "At most 3 rounds", differs: "Caps rounds",
    fields: { name: { type: "text", max: 4, must: true } },
    rules: { most: 3, judge: "person" },
    cases: [
      { say: "edge accepted", set: { name: "abcd" }, take: { most: 3, judge: "person" }, then: "accepted" },
      { say: "too long refused", set: { name: "abcde" }, then: "refused" },
      { say: "over round limit refused", take: { most: 4 }, then: "refused" },
      { say: "lower judge refused", take: { judge: "agent" }, then: "refused" }
    ]
  };
  assert.doesNotThrow(() => build(hub, capped, parent));
  // Widening or tightening a bound fails the matching case by name
  assert.throws(() => build(hub, { ...capped, rules: { ...capped.rules, most: 4 } }, parent), /over round limit refused.*expected a refusal/);
  assert.throws(() => build(hub, { ...capped, rules: { ...capped.rules, most: 2 } }, parent), /edge accepted.*above 2/);
  assert.throws(() => build(hub, { ...capped, rules: { ...capped.rules, judge: "agent" } }, parent), /lower judge refused.*expected a refusal/);
  assert.throws(() => build(hub, { ...capped, fields: { name: { type: "text", max: 3, must: true } } }, parent), /edge accepted.*above 3/);
  // Misspelled rule key in take never falsely satisfies then:"refused"
  assert.throws(() => build(hub, { ...capped, cases: [{ say: "typo", take: { msto: 4 }, then: "refused" }] }, parent), /there is no rule msto/);
  // Vacuous filler cases are rejected
  assert.throws(() => build(hub, { ...capped, cases: [{ say: "empty accept", then: "accepted" }] }, parent), /expected set or take/);
  assert.throws(() => build(hub, { ...capped, cases: [{ say: "empty refuse", then: "refused" }] }, parent), /expected set or take/);
  assert.throws(() => build(hub, { ...capped, cases: [{ say: "empty take", take: {}, then: "accepted" }] }, parent), /expected rule values/);
  assert.throws(() => build(hub, { ...capped, cases: [{ say: "facts with accept", set: { name: "a" }, facts: {}, then: "accepted" }] }, parent), /accepted checks set or take only/);
});

test("S91 trials always replay the current window; counts, examples and duration are bounded", async () => {
  const h = setup(), t = get(h,"job","fast"), viewer = { visible: Array.from({ length: 14 }, (_,i) => i) };
  const all = await trial(h, t, viewer, {});
  assert.equal(all.items,14);
  viewer.visible = viewer.visible.slice(5);
  const cut = await trial(h,t,viewer,{});
  assert.equal(cut.items,9);
  assert.equal(cut.examples[0].what,"job/5");
  viewer.visible = Array.from({ length: 1001 }, (_,i) => i);
  const limited = await trial(h,t,viewer,{});
  assert.equal(limited.items,1000);
  assert.equal(limited.examples.length,20);
  assert.equal(limited.limit,"items");
  let clock = 0;
  const short = await trial(h,t,viewer,{ now: () => clock += 1100 });
  assert.equal(short.limit,"time");
  assert.ok(short.items < 3);
});

const tryFile = (h, def, caller = local, extra = {}) =>
  h.do("type.try", { args: { file: { name: def.id + ".json", text: JSON.stringify(def) }, ...extra } }, caller);

test("S91 message replay respects caller visibility, detects need/due/fill changes, skips relays, and infers single zone", async t => {
  const h = kernel(t);
  await h.start();
  await h.do("zone.open", { args: { id: "core", title: "Core" } }, local);
  await h.do("zone.open", { args: { id: "secret", title: "Secret", isolated: true } }, local);
  h.tables.person.add({ id: "bob", salt: "bob", state: "open", at: h.now() });
  h.tables.granted.add({ person: "bob", zone: "core", level: 3, by: "user", at: h.now() });
  const bob = { name: "bob", person: "bob", trust: "member" };
  const a1 = person(h, "rev1", { zone: "core" });
  const a2 = person(h, "rev2", { zone: "core" });
  const s1 = person(h, "sec1", { zone: "secret" });

  // 9 closed approvals in core (6 one-yes, 2 two-yes, 1 no) + 5 in isolated secret = 14 total
  const sendApproval = (zone, to, text, need = 1) =>
    h.tx(() => h.modules.message.send(h, { type: "approval", zone, to, text, from: local, need })).id;
  const reply = (re, from, choice) =>
    h.tx(() => h.modules.message.send(h, { type: "answer", re, from, text: choice, choice }));

  const coreIds = [], secretIds = [];
  for (let i = 0; i < 6; i++) {
    const id = sendApproval("core", ["@rev1", "@rev2"], "Core one-yes " + i);
    reply(id, a1, "yes");
    coreIds.push(id);
  }
  for (let i = 0; i < 2; i++) {
    const id = sendApproval("core", ["@rev1", "@rev2"], "Core two-yes " + i, 2);
    reply(id, a1, "yes");
    reply(id, a2, "yes");
    coreIds.push(id);
  }
  {
    const id = sendApproval("core", ["@rev1", "@rev2"], "Core no");
    reply(id, a1, "no");
    coreIds.push(id);
  }
  for (let i = 0; i < 5; i++) {
    const id = sendApproval("secret", ["@sec1"], "Secret one-yes " + i);
    reply(id, s1, "yes");
    secretIds.push(id);
  }
  // One relay (way: "line") message in core -> counted as skipped when replaying question
  const relayId = h.tx(() => h.modules.message.send(h, { type: "relay", zone: "core", to: ["@rev1"], text: "Relay", from: local })).id;
  h.tx(() => h.modules.message.send(h, { type: "answer", re: relayId, from: a1, text: "passed" }));

  const twoParty = {
    board: "message", id: "twoparty", base: "approval",
    title: "Two-party approval", about: "Needs two yes votes", differs: "Raises need from 1 to 2",
    fields: { need: { value: 2 } }
  };

  // Member without --zone auto-picks their only zone (core) and sees exactly 9 items, zero secret items
  const memberRes = await tryFile(h, twoParty, bob);
  assert.equal(memberRes.items, 9);
  assert.equal(memberRes.changed, 6);
  assert.equal(memberRes.same, 3);
  for (const ex of memberRes.examples) {
    assert.ok(!secretIds.includes(Number(ex.what.split("/")[1])), "must not leak secret message");
    assert.deepEqual(ex.before, { state: "closed", why: "rule", result: { text: "yes", yes: true } });
    assert.deepEqual(ex.after, { state: "closed", why: "due", result: { text: "yes", yes: false } });
  }

  // Owner sees all 14 approvals
  const ownerRes = await tryFile(h, twoParty, local);
  assert.equal(ownerRes.items, 14);
  assert.equal(ownerRes.changed, 11);
  assert.equal(ownerRes.same, 3);

  // Member with two zones must name one when omitting --zone
  await h.do("zone.open", { args: { id: "other", title: "Other" } }, local);
  h.tables.granted.add({ person: "bob", zone: "other", level: 3, by: "user", at: h.now() });
  await assert.rejects(tryFile(h, twoParty, bob), /name a zone: --zone core/);
  const explicitZone = await tryFile(h, twoParty, bob, { zone: "core" });
  assert.equal(explicitZone.items, 9);

  // Candidate adding a required field reports refused with its sentence
  const needsVersion = {
    board: "message", id: "ver-approval", base: "approval",
    title: "Versioned approval", about: "Requires version", differs: "Requires version field",
    fields: { version: { type: "text", must: true } }
  };
  const refused = await tryFile(h, needsVersion, bob, { zone: "core" });
  assert.equal(refused.items, 9);
  assert.equal(refused.changed, 9);
  assert.equal(refused.examples[0].after.state, "refused");
  assert.match(refused.examples[0].after.why, /needs version/);

  // Tightening due makes a late-answered approval expire instead of closing by rule
  const baseTime = h.now();
  const slowId = sendApproval("core", ["@rev1"], "Slow approval");
  const prevNow = h.now;
  h.now = () => baseTime + 10 * 60_000;
  try { reply(slowId, a1, "yes"); } finally { h.now = prevNow; }
  const fastDue = {
    board: "message", id: "fast-approval", base: "approval",
    title: "Fast approval", about: "Closes within 2m", differs: "Short deadline",
    rules: { due: "2m" }
  };
  const dueRes = await tryFile(h, fastDue, bob, { zone: "core" });
  const slowHit = dueRes.examples.find(e => e.what === "message/" + slowId);
  assert.ok(slowHit);
  assert.equal(slowHit.before.why, "rule");
  assert.equal(slowHit.before.result.yes, true);
  assert.equal(slowHit.after.why, "due");
  assert.equal(slowHit.after.result.yes, false);

  // Relay messages are counted as skipped
  const qCand = {
    board: "message", id: "strict-q", base: "question",
    title: "Strict question", about: "Tighter question", differs: "Shorter due",
    rules: { due: "1h" }
  };
  const withRelay = await tryFile(h, qCand, bob, { zone: "core" });
  assert.equal(withRelay.skipped, 1);
  assert.equal(withRelay.items, 10);
});

test("S91 task, context, and check boards replay history through caller windows; notices keep no replay", async t => {
  const h = kernel(t);
  await h.start();
  await h.do("zone.open", { args: { id: "core", title: "Core" } }, local);
  await h.do("zone.open", { args: { id: "secret", title: "Secret", isolated: true } }, local);
  h.tables.person.add({ id: "bob", salt: "bob", state: "open", at: h.now() });
  h.tables.granted.add({ person: "bob", zone: "core", level: 3, by: "user", at: h.now() });
  const bob = { name: "bob", person: "bob", trust: "member" };

  // --- 38b Tasks ---
  const tCore = await h.do("task.add", { args: { title: "Tune parser", zone: "core" } }, local);
  const tSec = await h.do("task.add", { args: { title: "Secret tune", zone: "secret" } }, local);
  h.tx(() => {
    for (const [task, zone] of [[tCore, "core"], [tSec, "secret"]]) {
      h.emit("task.round", { ref: "task/" + task.id, zone, by: "hub", data: { n: 1, met: true, score: 60, facts: { met: true, score: 60 } } });
      h.emit("task.round", { ref: "task/" + task.id, zone, by: "hub", data: { n: 2, met: true, score: 90, facts: { met: true, score: 90 } } });
      h.tables.task.set(task.id, { state: "done", round: 2, changed: h.now() });
    }
  });
  const highBar = {
    board: "task", id: "high-score", base: "build",
    title: "High score", about: "Requires score >= 80", differs: "Repeats until score reaches 80",
    rules: { until: "score >= 80", most: 3, best: "score" },
    cases: [
      { say: "low score repeats", facts: { round: 1, score: 60 }, then: { until: false, best: 60 } },
      { say: "high score stops", facts: { round: 2, score: 90 }, then: { until: true, best: 90 } }
    ]
  };
  const bobTask = await tryFile(h, highBar, bob);
  assert.equal(bobTask.items, 1);
  assert.equal(bobTask.changed, 1);
  assert.deepEqual(bobTask.examples[0], {
    what: "task/" + tCore.id,
    before: { round: 1, next: "deliver", selected: 1 },
    after: { round: 2, next: "deliver", selected: 2 }
  });
  assert.equal((await tryFile(h, highBar, local)).items, 2);

  // --- 38c Files (context) ---
  await h.do("write", { args: { where: "core:/notes/ok.md", text: "---\n---\nBody", title: "Ok" } }, local);
  await h.do("write", { args: { where: "secret:/notes/hidden.md", text: "Secret", title: "Hidden" } }, local);
  const strictDoc = {
    board: "context", id: "tagged-doc", base: "doc",
    title: "Tagged doc", about: "Needs a reviewer tag", differs: "Requires reviewer field",
    fields: { reviewer: { type: "text", must: true } }
  };
  const bobFile = await tryFile(h, strictDoc, bob);
  assert.equal(bobFile.items, 1);
  assert.equal(bobFile.changed, 1);
  assert.equal(bobFile.examples[0].before, "kept");
  assert.match(bobFile.examples[0].after, /^refused: .*needs reviewer/);
  assert.equal((await tryFile(h, strictDoc, local)).items, 2);

  // --- 38c Checks ---
  const logSmall = await h.objects.put(Buffer.from("TAP version 13\nok 1 - a\nok 2 - b\n1..2\n"));
  const logBig = await h.objects.put(Buffer.from("TAP version 13\nok 1 - a\nok 2 - b\nok 3 - c\nok 4 - d\nok 5 - e\nok 6 - f\n1..6\n"));
  h.tx(() => {
    const now = h.now();
    const cCore = h.tables.checks.add({
      zone: "core", name: "unit", version: 1, command: "node --test", read: "tests", env: "clean", times: 1,
      needs: {}, turn: "land", digest: "d1", state: "on", created: now, changed: now
    });
    const cSec = h.tables.checks.add({
      zone: "secret", name: "sec-unit", version: 1, command: "node --test", read: "tests", env: "clean", times: 1,
      needs: {}, turn: "land", digest: "d2", state: "on", created: now, changed: now
    });
    h.tables.run.add({ at: now, ended: now, zone: "core", check: cCore, state: "passed", code: 0, seconds: 1, log: logSmall });
    h.tables.run.add({ at: now + 1, ended: now + 1, zone: "core", check: cCore, state: "passed", code: 0, seconds: 1, log: logBig });
    h.tables.run.add({ at: now + 2, ended: now + 2, zone: "secret", check: cSec, state: "passed", code: 0, seconds: 1, log: logSmall });
  });
  const fiveTests = {
    board: "check", id: "five-tests", base: "tests",
    title: "At least five tests", about: "Requires 5 passed tests", differs: "Fails runs with fewer than 5 tests",
    rules: { holds: "passed >= 5" },
    cases: [
      { say: "two fails", facts: { code: 0, seconds: 1, passed: 2, failed: 0, skipped: 0, total: 2 }, then: { holds: false } },
      { say: "six passes", facts: { code: 0, seconds: 1, passed: 6, failed: 0, skipped: 0, total: 6 }, then: { holds: true } }
    ]
  };
  const bobCheck = await tryFile(h, fiveTests, bob);
  assert.equal(bobCheck.items, 2);
  assert.equal(bobCheck.same, 1);
  assert.equal(bobCheck.changed, 1);
  assert.equal(bobCheck.examples[0].before.result, "pass");
  assert.equal(bobCheck.examples[0].after.result, "fail");
  assert.equal((await tryFile(h, fiveTests, local)).items, 3);

  // --- Notices keep "this board has no replay" ---
  const quietNotice = {
    board: "notice", id: "quiet-notice", base: "send",
    title: "Quiet notice", about: "Custom wording", differs: "Adds wording",
    rules: { says: { en: { title: "Send check", why: "Needs review." } } }
  };
  const noticeRes = await tryFile(h, quietNotice, bob);
  assert.equal(noticeRes.why, "this board has no replay");
  assert.equal(noticeRes.items, 0);
});
