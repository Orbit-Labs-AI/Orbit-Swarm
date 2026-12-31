import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, person } from "./kernel.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask, handIn, judge } from "../modules/task.mjs";
import { independent, lineage } from "../modules/post.mjs";
import { readers } from "../core/address.mjs";
import { through } from "../core/rights.mjs";

const user = { name: "user", role: "user", person: "user", trust: "own", proof: "terminal" };

test("S120 lineage tip resolution excludes closed tails, staged successors, frozen predecessors and flags dual tips", async t => {
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core" }, "user");
  person(hub, "ada", { zone: "core", role: "build", state: "closed", ended: 10, after: "ada-2" });
  person(hub, "ada-2", { zone: "core", role: "build", before: "ada", state: "idle" });
  hub.store.run("UPDATE session SET root = 'ada' WHERE name IN ('ada', 'ada-2')");

  const lin = lineage(hub, "ada");
  assert.equal(lin.root, "ada");
  assert.equal(lin.current, "ada-2");
  assert.equal(lin.conflict, false);
  assert.deepEqual(readers(hub, "@ada", user).map(r => r.name), ["ada-2"]);

  // Staged successor must not be resolved as live tip; frozen predecessor excluded too.
  person(hub, "ada-3", { zone: "core", role: "build", state: "staged" });
  hub.store.run("UPDATE session SET root = 'ada' WHERE name = 'ada-3'");
  assert.equal(lineage(hub, "ada").current, "ada-2", "staged successor ignored");

  // Two active tips -> conflict, never pick by timestamp, address routing refuses.
  hub.tables.session.set("ada-3", { state: "idle" });
  const clash = lineage(hub, "ada");
  assert.equal(clash.conflict, true);
  assert.equal(clash.current, null);
  assert.throws(() => readers(hub, "@ada", user), /multiple active sessions/);

  // Closed tail -> no live tip; falls back to zone coordinator rather than routing to closed session.
  hub.tables.session.set("ada-2", { state: "closed", ended: 20 });
  hub.tables.session.set("ada-3", { state: "closed", ended: 25 });
  const chief = person(hub, "core-lead", { zone: "core", role: "coord" });
  await hub.do("agent.join", { words: [chief.name, "core/coord"] }, user);
  assert.equal(lineage(hub, "ada").current, null);
  assert.deepEqual(readers(hub, "@ada", user).map(r => r.name), ["core-lead"]);
});

test("S120 + D3 independent() checks author, whole-lineage root, helper ancestry <=3 across roots, apart actual family and fails closed", async t => {
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core" }, "user");
  person(hub, "ada", { zone: "core", role: "build", model: "openai/gpt-5.4", state: "closed", ended: 100, after: "ada-2" });
  person(hub, "ada-2", { zone: "core", role: "build", model: "openai/gpt-5.4", before: "ada" });
  hub.store.run("UPDATE session SET root = 'ada' WHERE name IN ('ada','ada-2')");

  // Helper chain depth 2 across handover: ada -> h1 -> h1-2 (same root h1) -> h2
  person(hub, "h1", { zone: "core", role: "research", parent: "ada", state: "closed", ended: 120, after: "h1-2", model: "google/gemini-2.5-pro" });
  person(hub, "h1-2", { zone: "core", role: "research", before: "h1", model: "google/gemini-2.5-pro" });
  hub.store.run("UPDATE session SET root = 'h1' WHERE name IN ('h1','h1-2')");
  person(hub, "h2", { zone: "core", role: "verify", parent: "h1-2", model: "google/gemini-2.5-pro" });

  // Unrelated verifiers (same family vs different family)
  person(hub, "same-fam", { zone: "core", role: "verify", model: "openai/gpt-5.4" });
  person(hub, "ben", { zone: "core", role: "verify", model: "anthropic/claude-opus-4-6" });

  const task = addTask(hub, {
    id: "t14", zone: "core", title: "Parser fix", kind: "build", owner: "ada",
    spec: { apart: true, authorModel: "openai/gpt-5.4" }
  }, "user");

  // Direct author rejected
  assert.equal(independent(hub, task, "ada").ok, false);
  // Successor in same lineage rejected
  assert.equal(independent(hub, task, "ada-2").ok, false);
  // Helper across handover chain rejected (depth 2 <= 3)
  assert.equal(independent(hub, task, "h1-2").ok, false);
  assert.equal(independent(hub, task, "h2").ok, false);

  // Author switching model later must NOT fool apart check (submission recorded openai)
  hub.tables.session.set("ada", { model: "deepseek/deepseek-r1" });
  assert.equal(independent(hub, task, "same-fam").ok, false);
  assert.equal(independent(hub, task, "ben").ok, true);

  // Fail closed when authorship is missing/unknown
  const orphan = addTask(hub, { id: "t-orphan", zone: "core", title: "No author", kind: "build" }, "user");
  assert.equal(independent(hub, orphan, "ben").ok, false);
});

test("S120 + M1 agent.record aggregates across lineage by assignment role, uses real verdict history (not tries) and hides invisible zones", async t => {
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core" }, "user");
  openZone(hub, "core.parser", { title: "Parser" }, "user");
  openZone(hub, "secret", { title: "Secret", isolated: true }, "user");

  person(hub, "ada", { zone: "core", role: "build", state: "closed", ended: 1000, after: "ada-2" });
  person(hub, "ada-2", { zone: "core", role: "build", before: "ada" });
  hub.store.run("UPDATE session SET root = 'ada' WHERE name IN ('ada', 'ada-2')");
  await hub.do("agent.join", { words: ["@ada-2", "core.parser/verify", "test"], options: {} }, user);

  // Task 1 by ada: first-pass verified (even though tries was bumped to 3 by reopen, real verdict has 0 fails!)
  const t1 = addTask(hub, { id: "t1", zone: "core", title: "A", kind: "build", owner: "ada", spec: { postRole: "build", verdicts: [{ id: 101, by: "ben", passed: true, at: 2000 }] } }, "user");
  hub.tables.task.set(t1.id, { state: "done", started: 1000, finished: 2000, tries: 3 });

  // Task 2 by ada-2: failed once, then passed (rework = 1, not first-pass)
  const t2 = addTask(hub, { id: "t2", zone: "core", title: "B", kind: "build", owner: "ada-2", spec: { postRole: "build", verdicts: [
    { id: 102, by: "ben", passed: false, at: 3000 },
    { id: 102, by: "ben", passed: false, at: 3000 }, // duplicate ID must count once
    { id: 103, by: "ben", passed: true, at: 4000 }
  ] } }, "user");
  hub.tables.task.set(t2.id, { state: "done", started: 2000, finished: 4000, tries: 0 });

  // Task 3 by ada-2: no verdict history -> excluded from first-pass denominator
  const t3 = addTask(hub, { id: "t3", zone: "core", title: "C", kind: "build", owner: "ada-2", spec: { postRole: "build" } }, "user");
  hub.tables.task.set(t3.id, { state: "done", started: 4000, finished: 5000 });

  // Verdict performed by ada-2 in core.parser (caught 1 defect)
  const t4 = addTask(hub, { id: "t4", zone: "core.parser", title: "D", kind: "build", owner: "cora", spec: {
    verdicts: [{ id: 201, by: "ada-2", passed: false, at: 5500 }, { id: 201, by: "ada-2", passed: false, at: 5500 }]
  } }, "user");

  // Lesson authored by ada, rated useful once (deduplicated)
  const lessonId = hub.tables.artifact.add({ zone: "core", kind: "lesson", title: "L1", session: "ada", at: 1500 });
  hub.emit("lesson.used", { ref: "artifact/" + lessonId, zone: "core", by: "ben", data: { lesson: lessonId, ratingId: "r1" } });
  hub.emit("lesson.used", { ref: "artifact/" + lessonId, zone: "core", by: "ben", data: { lesson: lessonId, ratingId: "r1" } });

  const rec = await hub.do("agent.record", { words: ["@ada"], options: {} }, { ...user, json: true });
  assert.equal(rec.root, "ada");
  assert.equal(rec.current, "ada-2");
  assert.deepEqual(rec.sessions, ["ada", "ada-2"]);
  assert.equal(rec.totals.done, 3);
  assert.equal(rec.totals.firstPass, 1);
  assert.equal(rec.totals.firstRate, 0.5, "1 first-pass out of 2 with known history (t3 excluded, t1 tries ignored)");
  assert.equal(rec.totals.rework, 1, "duplicate verdict id 102 counted once");
  assert.equal(rec.totals.verdicts, 1, "duplicate verdict id 201 counted once");
  assert.equal(rec.totals.lessonsUsed, 1, "duplicate rating r1 counted once");

  const buildBucket = rec.byRole.find(b => b.zone === "core" && b.role === "build");
  const verifyBucket = rec.byRole.find(b => b.zone === "core.parser" && b.role === "verify");
  assert.equal(buildBucket.done, 3);
  assert.equal(buildBucket.firstRate, 0.5);
  assert.equal(verifyBucket.verdicts, 1);
  assert.equal(verifyBucket.caught, 1);

  // Zero-denominator task returns null firstRate
  person(hub, "solo", { zone: "core", role: "build" });
  const tSolo = addTask(hub, { id: "tsolo", zone: "core", title: "No verdict", kind: "build", owner: "solo" }, "user");
  hub.tables.task.set(tSolo.id, { state: "done", started: 100, finished: 200 });
  const soloRec = await hub.do("agent.record", { words: ["@solo"], options: {} }, { ...user, json: true });
  assert.equal(soloRec.totals.firstRate, null);

  // M1: outsider cannot see isolated agent's record (identical missing error)
  person(hub, "spy", { zone: "secret", role: "build" });
  const outsider = person(hub, "out", { zone: "core", role: "build", person: "user", trust: "own" });
  hub.emit("session.opened", { ref: "session/out", zone: "core", by: "user", data: { role: "build" } });
  await assert.rejects(() => hub.do("agent.record", { words: ["@spy"], options: {} }, { ...outsider, json: true }), /there is no agent/);
});
