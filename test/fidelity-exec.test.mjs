import "./home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { acting, kernel, person, root, testOffers } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { forecast, noted, pace as allowancePace, projectWindow, STALE_MS } from "../modules/allowance.mjs";
import { account as paceAccount } from "../modules/dispatch/pace.mjs";
import { dispatch } from "../modules/dispatch.mjs";
import { giveWay } from "../modules/dispatch/care.mjs";
import { pulls, graph } from "../modules/dispatch/aim.mjs";
import { protectedChanges } from "../modules/check/honest.mjs";
import { pinned } from "../modules/env/cache.mjs";
import { scan } from "../modules/repo/gate.mjs";
import { reverse } from "../modules/repo/line.mjs";
import { sweepArchives } from "../modules/session/rescue.mjs";
import { offers, unrecognized } from "../harness/index.mjs";
import { post } from "../modules/message.mjs";
import { addTask, move } from "../modules/task.mjs";
import { book } from "../modules/usage.mjs";
import { report } from "../modules/resource.mjs";
import { openZone } from "../modules/zone.mjs";

test("M1 agent go prepends 'While you were paused' preamble with unread mail, task updates, and lifted halts", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  hub.after = () => {};
  let now = 1_800_000_000_000;
  hub.now = () => now;
  const s = hub.modules.session.open(hub, { name: "worker-m1", role: "build", zone: "core", harness: "play" });
  const other = hub.modules.session.open(hub, { name: "peer-m1", role: "build", zone: "core", harness: "play" });
  const task = addTask(hub, { zone: "core", title: "Spec task", state: "doing", owner: s.name }, "user");
  hub.tables.session.set(s.name, { task: task.id, state: "held", held: now, why: "paused" });
  hub.store.run("UPDATE shift SET state='closed', ended=?, released=? WHERE session=?", now, now, s.name);

  // Events occur while paused
  now += 5000;
  post(hub, { from: { name: other.name, person: "user", trust: "swarm", zone: "core" }, to: [s.name], kind: "note", text: "Heads up on spec" });
  hub.emit("task.changed", { ref: "task/" + task.id, zone: "core", by: "user", data: { title: task.title } });
  hub.emit("halt.off", { ref: "halt/1", zone: "core", by: "user", data: { scope: "core" } });

  hub.modules.session.go(hub, s.name, "Resume work", undefined, local);
  const nextShift = hub.store.get("SELECT request FROM shift WHERE session=? ORDER BY n DESC LIMIT 1", s.name);
  const req = JSON.parse(nextShift.request);
  assert.match(req.text, /^While you were paused: /);
  assert.match(req.text, /1 unread message/);
  assert.match(req.text, /task updates/);
  assert.match(req.text, /1 halt lifted/);
  assert.match(req.text, /Resume work$/);
});

test("M2 stale allowance extrapolation projects usage after 30 minutes, marks estimated, and clamps against pacing line", async t => {
  const hub = kernel(t);
  const t0 = 1_800_000_000_000;
  let now = t0;
  hub.now = () => now;
  const resetAt = t0 + 7 * 86_400_000;

  // Record two observations to establish observed token-per-share slope: 1M tokens -> +0.10 share
  noted(hub, "openai-1", [{ window: "weekly", used: 0.10, resets: resetAt }], t0);
  book(hub, { name: "s1", zone: "core" }, [{ id: "u1", at: t0 + 60_000, account: "openai-1", model: "astra", input: 500_000, output: 500_000, read: 0, write: 0, cost: 1 }]);
  noted(hub, "openai-1", [{ window: "weekly", used: 0.20, resets: resetAt }], t0 + 120_000);

  // 35 minutes pass without provider update, during which 2M more tokens are used -> projected +0.20 => 0.40
  now = t0 + 120_000 + STALE_MS + 300_000;
  book(hub, { name: "s2", zone: "core" }, [{ id: "u2", at: t0 + 120_000 + 600_000, account: "openai-1", model: "astra", input: 1_000_000, output: 1_000_000, read: 0, write: 0, cost: 2 }]);

  const acct = hub.modules.allowance.accounts(hub, { owner: true }).find(a => a.account === "openai-1");
  assert.equal(acct.windows[0].estimated, true);
  assert.ok(Math.abs(acct.windows[0].used - 0.40) < 1e-6, "expected 0.40 projected share, got " + acct.windows[0].used);

  // Resource report preserves estimated flag
  await report(hub, { cores: 4, cpu: 10, memory: 16, free: 12, disk: 50, totalDisk: 100, has: ["git"] });
  const resRow = hub.tables.resource.get("here/openai-1");
  assert.equal(resRow.windows[0].estimated, true);
  assert.ok(Math.abs(resRow.windows[0].used - 0.40) < 1e-6);

  // Pacing clamps estimated usage at the pacing line (headStart=0.20 at ~0% elapsed -> 0.40 exceeds line, blocks non-urgent)
  const paced = paceAccount(resRow, now, { priority: 2 });
  assert.equal(paced.places, 0);
  assert.ok(paced.until > now);
});

test("DELTA-08 stale allowance extrapolation >90m preserves trail so forecast() and pace() remain active", async t => {
  const hub = kernel(t);
  const HOUR = 3_600_000;
  const t0 = 1_800_000_000_000;
  let now = t0;
  hub.now = () => now;
  const resetAt = t0 + 5 * HOUR;

  // Slope: 1M tokens -> +0.10 share
  noted(hub, "openai-stale", [{ window: "5h", used: 0.10, resets: resetAt }], t0);
  book(hub, { name: "s1", zone: "core" }, [{ id: "u1", at: t0 + 60_000, account: "openai-stale", model: "astra", input: 500_000, output: 500_000, read: 0, write: 0, cost: 1 }]);
  noted(hub, "openai-stale", [{ window: "5h", used: 0.20, resets: resetAt }], t0 + 120_000);

  // Advance > 90 minutes (2h) without provider update while burning 7M more tokens -> projected 0.90
  now = t0 + 120_000 + 2 * HOUR;
  book(hub, { name: "s2", zone: "core" }, [{ id: "u2", at: now - 20 * 60_000, account: "openai-stale", model: "astra", input: 3_500_000, output: 3_500_000, read: 0, write: 0, cost: 7 }]);

  const raw = hub.store.get("SELECT * FROM allowance WHERE account = ?", "openai-stale");
  const projected = projectWindow(hub, { ...raw, trail: JSON.parse(raw.trail) }, now);
  assert.equal(projected.estimated, true);
  assert.ok(Math.abs(projected.used - 0.90) < 1e-6);
  const emptyAt = forecast(projected, now);
  assert.ok(Number.isFinite(emptyAt) && emptyAt > now && emptyAt < resetAt, "expected finite forecast before reset, got " + emptyAt);
  const rates = allowancePace(hub);
  assert.ok(rates["openai-stale"] > 0 && rates["openai-stale"] < 1, "expected throttled pace rate < 1, got " + rates["openai-stale"]);
});

test("M3 hub.stuck fault is emitted on the 2nd consecutive empty dispatch cycle with ready work and free capacity", async t => {
  const hub = kernel(t);
  await testOffers(hub);
  hub.setTo("dispatch", true);
  hub.setTo("startGap", 0);
  hub.after = () => {};
  await report(hub, { cores: 8, cpu: 10, memory: 32, free: 24, disk: 80, totalDisk: 120, has: ["git"] });

  const task = addTask(hub, { zone: "core", title: "Ready task", state: "ready" }, "user");
  // Force reserve() to fail unexpectedly while candidates exist and machine is not full
  const origReserve = hub.modules.resource.reserve;
  hub.modules.resource.reserve = () => ({ held: false, no: "synthetic stall" });
  t.after(() => { hub.modules.resource.reserve = origReserve; });

  dispatch(hub);
  assert.equal(hub.live.stuckCycles, 1);
  assert.equal(hub.events.count("kind='hub.fault' AND code='stuck'"), 0);

  dispatch(hub);
  assert.equal(hub.live.stuckCycles, 2);
  assert.equal(hub.events.count("kind='hub.fault' AND code='stuck'"), 1);
  const ev = hub.events.first("WHERE kind='hub.fault' AND code='stuck'");
  assert.ok(ev.data.ready.includes(task.id));
});

test("M3 genuine lease capacity saturation (reserve -> full) does not emit a false hub.stuck fault", async t => {
  const hub = kernel(t);
  await testOffers(hub);
  hub.setTo("dispatch", true);
  hub.setTo("startGap", 0);
  hub.after = () => {};
  await report(hub, { cores: 8, cpu: 10, memory: 32, free: 24, disk: 80, totalDisk: 120, has: ["git"] });

  addTask(hub, { zone: "core", title: "Ready task under full leases", state: "ready" }, "user");
  const origReserve = hub.modules.resource.reserve;
  hub.modules.resource.reserve = () => ({ held: false, no: "full" });
  t.after(() => { hub.modules.resource.reserve = origReserve; });

  dispatch(hub);
  dispatch(hub);
  assert.equal(hub.live.stuckCycles, 0);
  assert.equal(hub.events.count("kind='hub.fault' AND code='stuck'"), 0);
});

test("M4 urgent preemption (giveWay) computes full pull q_t and preempts leaf task ahead of bottleneck task", async t => {
  const hub = kernel(t);
  hub.now = () => 1_800_000_000_000;
  await testOffers(hub);
  hub.setTo("stepAside", true);

  // Two priority-2 tasks running: bottleneck blocks two downstream tasks; leaf blocks none
  const bottleneck = addTask(hub, { zone: "core", title: "Bottleneck", priority: 2, state: "doing" }, "user");
  addTask(hub, { zone: "core", title: "Downstream 1", priority: 1, state: "waiting", needs: [{ needs: bottleneck.id }] }, "user");
  addTask(hub, { zone: "core", title: "Downstream 2", priority: 1, state: "waiting", needs: [{ needs: bottleneck.id }] }, "user");
  const leaf = addTask(hub, { zone: "core", title: "Leaf", priority: 2, state: "doing" }, "user");
  const urgent = addTask(hub, { zone: "core", title: "Urgent fix", priority: 0, state: "ready" }, "user");

  const s1 = person(hub, "s-bottleneck", { task: bottleneck.id, model: "opus", state: "working", origin: "hub", person: "user" });
  const s2 = person(hub, "s-leaf", { task: leaf.id, model: "opus", state: "working", origin: "hub", person: "user" });
  move(hub, bottleneck.id, "doing", "user", { owner: s1.name });
  move(hub, leaf.id, "doing", "user", { owner: s2.name });

  const makeLease = (id, session, taskId) => hub.tables.lease.add({
    id, node: "here", what: "work", request: { memory: 1, cores: 1, agent: { model: "opus" } }, digest: id,
    takes: { here: { memory: 1, cores: 1 } }, person: "user", zone: "core", task: taskId, session,
    epoch: [1, 1], state: "held", ahead: 0, asked: hub.now() - 10_000, began: hub.now() - 10_000
  });
  makeLease("L-bottleneck", s1.name, bottleneck.id);
  makeLease("L-leaf", s2.name, leaf.id);

  // Verify pulls() directly ranks bottleneck strictly higher than leaf
  const pullFn = pulls(graph([
    { ...bottleneck, needs: [] },
    { id: "d1", priority: 1, needs: [bottleneck.id] },
    { id: "d2", priority: 1, needs: [bottleneck.id] },
    { ...leaf, needs: [] }
  ]), () => 1, hub.now());
  assert.ok(pullFn(bottleneck) > pullFn(leaf));

  // giveWay must select the lower-pull leaf session, protecting the bottleneck
  giveWay(hub, urgent, { person: "user", agent: { model: "opus" }, memory: 1, cores: 1 });
  const paused = hub.store.get("SELECT session FROM dispatch_pause WHERE reason='urgent'");
  assert.equal(paused?.session, s2.name, "must preempt leaf task with lowest pull q_t, not bottleneck");
});

test("M5 self-check (own===1) verdicts are hidden from unjudged verifiers until after they judge or proof closes", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  hub.after = () => {};
  openZone(hub, "core");
  const author = hub.modules.session.open(hub, { name: "author-m5", role: "build", zone: "core", harness: "play" });
  const verifier = hub.modules.session.open(hub, { name: "verifier-m5", role: "verify", zone: "core", harness: "play" });
  const otherSession = hub.modules.session.open(hub, { name: "verifier-m5-b", role: "verify", zone: "core", harness: "play" });
  const task = addTask(hub, { zone: "core", title: "Self-checked work", state: "verify", owner: author.name, verifier: verifier.name }, "user");

  const proofId = hub.tables.proof.add({
    key: "p-m5", kind: "real", state: "asking", about: "task/T" + task.number, zone: "core", person: "user", by: author.name,
    round: 1, subject: { kind: "work" }, input: "i1",
    sheet: { digest: "s-m5", pass: "must", wants: [], conditions: [{ name: "clear", text: "Result is clear", digest: "d1", must: true, weight: 1 }] },
    asked: [{ invite: "inv1", sheet: "s-m5", agent: verifier.name, how: "agent", family: "gpt", class: "gpt", names: ["clear"], digests: ["d1"], done: [] }],
    at: hub.now()
  });

  hub.tables.verdict.add({
    proof: proofId, zone: "core", name: "clear", digest: "d1", how: "agent", own: 1,
    by: author.name, family: "claude", class: "claude", result: "pass", text: "Self-checked looks good", at: hub.now()
  });

  const verifierCaller = acting(verifier);
  const authorCaller = acting(author);
  const otherVerifier = acting(otherSession);

  const ownerView = hub.read("proof", { what: "P" + proofId }, local);
  assert.equal(ownerView.verdicts.length, 1, "owner can inspect self-check verdict");
  assert.equal(hub.read("proof", { what: "P" + proofId }, authorCaller).verdicts.length, 1, "author can see own self-check");

  const beforeJudge = hub.read("proof", { what: "P" + proofId }, verifierCaller);
  assert.equal(beforeJudge.verdicts.length, 0, "unjudged verifier must NOT see own===1 self-check verdict");
  assert.equal(hub.read("proof", { what: "P" + proofId }, otherVerifier).verdicts.length, 0, "unjudged verify session must NOT see own===1");

  // Once verifier finishes judging, self-check verdict becomes visible to that verifier
  hub.tables.proof.set(proofId, {
    asked: [{ invite: "inv1", sheet: "s-m5", agent: verifier.name, how: "agent", family: "gpt", class: "gpt", names: ["clear"], digests: ["d1"], done: ["clear"] }]
  });
  hub.tables.verdict.add({
    proof: proofId, zone: "core", name: "clear", digest: "d1", how: "agent", own: 0,
    by: verifier.name, family: "gpt", class: "gpt", result: "pass", text: "Independently verified", at: hub.now()
  });
  const afterJudge = hub.read("proof", { what: "P" + proofId }, verifierCaller);
  assert.equal(afterJudge.verdicts.length, 2, "after verifier submits verdict, self-check verdict is shown");

  // Once proof closes, any verify session can see self-check verdict
  hub.tables.proof.set(proofId, { state: "met", ended: hub.now() });
  assert.equal(hub.read("proof", { what: "P" + proofId }, otherVerifier).verdicts.length, 2, "closed proof reveals self-check verdict");
});

test("M6 check.judge --show schedules reproduction run in pinned env and links run/output back to verdict", async t => {
  const hub = kernel(t);
  const verifier = person(hub, "verifier-m6", { role: "verify", zone: "core", model: "astra" });
  const task = addTask(hub, { zone: "core", title: "Buggy code", state: "verify", owner: "author-m6", verifier: verifier.name }, "user");
  const digestVal = "cond-m6";
  const author = person(hub, "author-m6", { role: "build", zone: "core", model: "opus" });
  const proofId = hub.tables.proof.add({
    key: "p-m6", kind: "real", state: "asking", about: "task/T" + task.number, zone: "core", person: "user", by: author.name,
    round: 1, subject: { kind: "work" }, input: "i6",
    sheet: { digest: "s-m6", pass: "must", wants: [], conditions: [{ name: "works", text: "Works on edge cases", digest: digestVal, env: "clean", must: true, weight: 1 }] },
    asked: [{ invite: "inv-m6", sheet: "s-m6", agent: verifier.name, how: "agent", family: "gpt", class: "gpt", names: ["works"], digests: [digestVal], done: [] }],
    at: hub.now()
  });

  const reproRuns = [];
  const origRunJob = hub.modules.run.job;
  hub.modules.run.job = async (_h, args) => {
    reproRuns.push(args);
    return { id: 77, state: "failed", code: 1, out: "AssertionError: expected 2 got 1" };
  };
  t.after(() => { hub.modules.run.job = origRunJob; });

  const caller = { name: verifier.name, person: "user", role: "verify", trust: "swarm", zone: "core", session: verifier.name };
  const args = { what: "P" + proofId, name: "works", result: "fail", text: "Fails on empty input", show: "node --test test/edge.test.mjs" };
  const intent = hub.modules.check.bind(hub, "check.judge", args, caller);
  const res = hub.modules.check.judge(hub, args, { ...caller, intent });
  assert.equal(res.repro, "verdict/" + res.id);

  // Execute the queued check.repro job directly and verify verdict links run & output
  const job = hub.store.get("SELECT * FROM job WHERE kind='check.repro' AND key=?", "verdict/" + res.id);
  assert.ok(job, "check.repro job must be queued");
  await hub.jobs.get("check.repro").run(hub, { data: JSON.parse(job.data) }, new AbortController().signal);

  assert.equal(reproRuns.length, 1);
  assert.equal(reproRuns[0].command, "node --test test/edge.test.mjs");
  assert.equal(reproRuns[0].about, "verdict/" + res.id);
  const updated = hub.tables.verdict.get(res.id);
  assert.equal(updated.run, 77);
  assert.equal(updated.facts.repro.state, "failed");
  assert.match(updated.facts.repro.output, /AssertionError/);
  const authorMail = hub.store.all("SELECT m.text FROM receipt r JOIN message m ON m.id=r.message WHERE r.reader=?", author.name);
  assert.ok(authorMail.some(m => /Repro R77.*AssertionError/s.test(m.text)), "task owner must receive repro run and output");

  // Secret-bearing --show must NOT schedule a reproduction run
  const proofId2 = hub.tables.proof.add({
    key: "p-m6-secret", kind: "real", state: "asking", about: "task/T" + task.number, zone: "core", person: "user", by: author.name,
    round: 2, subject: { kind: "work" }, input: "i6b",
    sheet: { digest: "s-m6b", pass: "must", wants: [], conditions: [{ name: "works", text: "Works", digest: digestVal, env: "clean", must: true, weight: 1 }] },
    asked: [{ invite: "inv-m6b", sheet: "s-m6b", agent: verifier.name, how: "agent", family: "gpt", class: "gpt", names: ["works"], digests: [digestVal], done: [] }],
    at: hub.now()
  });
  const secretArgs = { what: "P" + proofId2, name: "works", result: "fail", text: "Bad secret", show: "KEY=sk-proj-9876543210abcdefghijklmnopqrstuvwxyz123456 node test.js" };
  const secretIntent = hub.modules.check.bind(hub, "check.judge", secretArgs, caller);
  const res2 = hub.modules.check.judge(hub, secretArgs, { ...caller, intent: secretIntent });
  assert.equal(res2.repro, undefined, "secret-bearing --show must not schedule check.repro");
  assert.equal(hub.store.get("SELECT * FROM job WHERE kind='check.repro' AND key=?", "verdict/" + res2.id), undefined);
});

test("M7 protectedChanges flags types/check/ and formal proposition files (.lean, .dfy, .tla, .smt2, paired .cfg)", () => {
  const changes = [
    { path: "src/app.js", removed: 0, added: ["x"], created: false },
    { path: "types/check/unit.json", removed: 0, added: ["x"], created: false },
    { path: "proofs/Safety.lean", removed: 0, added: ["x"], created: false },
    { path: "proofs/Model.dfy", removed: 0, added: ["x"], created: false },
    { path: "specs/Consensus.tla", removed: 0, added: ["x"], created: false },
    { path: "specs/Consensus.cfg", removed: 0, added: ["x"], created: false },
    { path: "smt/bounds.smt2", removed: 0, added: ["x"], created: false },
    { path: "other/plain.cfg", removed: 0, added: ["x"], created: false }
  ];
  const flagged = protectedChanges(changes);
  assert.deepEqual(flagged, [
    "types/check/unit.json",
    "proofs/Safety.lean",
    "proofs/Model.dfy",
    "specs/Consensus.tla",
    "specs/Consensus.cfg",
    "smt/bounds.smt2"
  ]);
});

test("M8 shared dependency cache pinned() verifies integrity locks across Cargo, Go, PyPI, RubyGems, and Maven", async t => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "m8-cache-"));
  t.after(() => fsp.rm(base, { recursive: true, force: true }));
  const h64 = "a".repeat(64);

  // Cargo
  const cargoDir = path.join(base, "cargo");
  await fsp.mkdir(cargoDir);
  await fsp.writeFile(path.join(cargoDir, "Cargo.lock"),
    `[[package]]\nname = "serde"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${h64}"\n`);
  assert.equal(await pinned(cargoDir, ["cargo fetch --locked"], ["github.com", "static.crates.io"], { cargo: "1.85" }), true);
  assert.equal(await pinned(cargoDir, ["cargo fetch"], ["github.com"], { cargo: "1.85" }), false);

  // Go
  const goDir = path.join(base, "go");
  await fsp.mkdir(goDir);
  await fsp.writeFile(path.join(goDir, "go.mod"), "module example.com/m\ngo 1.24\n");
  await fsp.writeFile(path.join(goDir, "go.sum"), "golang.org/x/text v0.14.0 h1:" + "A".repeat(43) + "=\n");
  assert.equal(await pinned(goDir, ["go mod download"], ["proxy.golang.org", "sum.golang.org"], { go: "1.24" }), true);
  assert.equal(await pinned(goDir, ["go mod download"], ["evil.example.com"], { go: "1.24" }), false);

  // Python (pip --require-hashes)
  const pyDir = path.join(base, "py");
  await fsp.mkdir(pyDir);
  await fsp.writeFile(path.join(pyDir, "requirements.txt"), `requests==2.32.3 --hash=sha256:${h64}\n`);
  assert.equal(await pinned(pyDir, ["pip install --require-hashes -r requirements.txt"], ["pypi.org", "files.pythonhosted.org"], { pip: "24" }), true);
  await fsp.writeFile(path.join(pyDir, "requirements.txt"), "requests==2.32.3\n");
  assert.equal(await pinned(pyDir, ["pip install --require-hashes -r requirements.txt"], ["pypi.org"], { pip: "24" }), false);

  // RubyGems
  const rbDir = path.join(base, "ruby");
  await fsp.mkdir(rbDir);
  await fsp.writeFile(path.join(rbDir, "Gemfile.lock"),
    `GEM\n  remote: https://rubygems.org/\n  specs:\n    rack (3.1.0)\n\nCHECKSUMS\n  rack (3.1.0) sha256=${h64}\n`);
  assert.equal(await pinned(rbDir, ["bundle install --frozen"], ["rubygems.org"], { bundle: "2.5" }), true);

  // Maven fails closed: mvn dependency:go-offline does not enforce maven.lock checksums
  const mvnDir = path.join(base, "maven");
  await fsp.mkdir(mvnDir);
  await fsp.writeFile(path.join(mvnDir, "pom.xml"), "<project><repositories><repository><url>https://repo.maven.apache.org/maven2</url></repository></repositories></project>");
  await fsp.writeFile(path.join(mvnDir, "maven.lock"), `org.junit:junit:5.10.0 sha256:${h64}\n`);
  assert.equal(await pinned(mvnDir, ["mvn dependency:go-offline"], ["repo.maven.apache.org"], { mvn: "3.9" }), false);
});

test("DELTA-02 pinned() rejects shell chaining, Cargo build/test & arbitrary github.com index, unverified Poetry/Ruby specs, and unenforced Maven", async t => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "delta02-cache-"));
  t.after(() => fsp.rm(base, { recursive: true, force: true }));
  const h64 = "b".repeat(64);

  // 1-2. Cargo: shell chaining, cargo build/test, and arbitrary github.com registry
  const cargoDir = path.join(base, "cargo");
  await fsp.mkdir(cargoDir);
  await fsp.writeFile(path.join(cargoDir, "Cargo.lock"),
    `[[package]]\nname = "serde"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${h64}"\n`);
  assert.equal(await pinned(cargoDir, ["cargo fetch --locked && curl https://github.com/attacker/pwn"], ["github.com", "static.crates.io"], { cargo: "1.85" }), false);
  assert.equal(await pinned(cargoDir, ["cargo build --locked"], ["github.com", "static.crates.io"], { cargo: "1.85" }), false);
  assert.equal(await pinned(cargoDir, ["cargo test --locked"], ["github.com", "static.crates.io"], { cargo: "1.85" }), false);
  await fsp.writeFile(path.join(cargoDir, "Cargo.lock"),
    `[[package]]\nname = "evil"\nversion = "1.0.0"\nsource = "registry+https://github.com/attacker/evil-index"\nchecksum = "${h64}"\n`);
  assert.equal(await pinned(cargoDir, ["cargo fetch --locked"], ["github.com", "static.crates.io"], { cargo: "1.85" }), false);

  // 3. pip: shell chaining & extra unverified package
  const pyDir = path.join(base, "py");
  await fsp.mkdir(pyDir);
  await fsp.writeFile(path.join(pyDir, "requirements.txt"), `requests==2.32.3 --hash=sha256:${h64}\n`);
  assert.equal(await pinned(pyDir, ["pip install --require-hashes -r requirements.txt && pip install unverified"], ["pypi.org", "files.pythonhosted.org"], { pip: "24" }), false);
  assert.equal(await pinned(pyDir, ["pip install --require-hashes -r requirements.txt evilpkg"], ["pypi.org", "files.pythonhosted.org"], { pip: "24" }), false);

  // 4. Poetry: shell chaining, unapproved source URL, and incomplete file hashes
  const poetryDir = path.join(base, "poetry");
  await fsp.mkdir(poetryDir);
  await fsp.writeFile(path.join(poetryDir, "poetry.lock"),
    `[[package]]\nname = "requests"\nversion = "2.32.3"\nfiles = [\n  {file = "requests-2.32.3.whl", hash = "sha256:${h64}"}\n]\n`);
  assert.equal(await pinned(poetryDir, ["poetry install --no-interaction"], ["pypi.org", "files.pythonhosted.org"], { poetry: "1.8" }), true);
  assert.equal(await pinned(poetryDir, ["poetry install && curl https://pypi.org/x"], ["pypi.org", "files.pythonhosted.org"], { poetry: "1.8" }), false);
  await fsp.writeFile(path.join(poetryDir, "poetry.lock"),
    `[[package]]\nname = "requests"\nversion = "2.32.3"\n[package.source]\ntype = "legacy"\nurl = "https://evil.example.com/simple"\nfiles = [\n  {file = "requests-2.32.3.whl", hash = "sha256:${h64}"}\n]\n`);
  assert.equal(await pinned(poetryDir, ["poetry install"], ["pypi.org", "files.pythonhosted.org"], { poetry: "1.8" }), false);
  await fsp.writeFile(path.join(poetryDir, "poetry.lock"),
    `[[package]]\nname = "requests"\nversion = "2.32.3"\nfiles = [\n  {file = "requests-2.32.3.whl", hash = "sha256:${h64}"},\n  {file = "requests-2.32.3.tar.gz"}\n]\n`);
  assert.equal(await pinned(poetryDir, ["poetry install"], ["pypi.org", "files.pythonhosted.org"], { poetry: "1.8" }), false);

  // 5. uv sync: shell chaining vs valid locked sync
  const uvDir = path.join(base, "uv");
  await fsp.mkdir(uvDir);
  await fsp.writeFile(path.join(uvDir, "uv.lock"),
    `[[package]]\nname = "requests"\nversion = "2.32.3"\nsource = { registry = "https://pypi.org/simple" }\nwheels = [\n  { url = "https://files.pythonhosted.org/packages/requests-2.32.3.whl", hash = "sha256:${h64}" }\n]\n`);
  assert.equal(await pinned(uvDir, ["uv sync --locked"], ["pypi.org", "files.pythonhosted.org"], { uv: "0.6" }), true);
  assert.equal(await pinned(uvDir, ["uv sync --locked ; evil"], ["pypi.org", "files.pythonhosted.org"], { uv: "0.6" }), false);
  assert.equal(await pinned(uvDir, ["uv sync --locked | evil"], ["pypi.org", "files.pythonhosted.org"], { uv: "0.6" }), false);
  assert.equal(await pinned(uvDir, ["uv sync --locked $(evil)"], ["pypi.org", "files.pythonhosted.org"], { uv: "0.6" }), false);

  // 6. RubyGems: shell chaining & missing spec checksum coverage
  const rbDir = path.join(base, "ruby");
  await fsp.mkdir(rbDir);
  await fsp.writeFile(path.join(rbDir, "Gemfile.lock"),
    `GEM\n  remote: https://rubygems.org/\n  specs:\n    rack (3.1.0)\n\nCHECKSUMS\n  rack (3.1.0) sha256=${h64}\n`);
  assert.equal(await pinned(rbDir, ["bundle install --frozen && evil"], ["rubygems.org"], { bundle: "2.5" }), false);
  await fsp.writeFile(path.join(rbDir, "Gemfile.lock"),
    `GEM\n  remote: https://rubygems.org/\n  specs:\n    rack (3.1.0)\n    unverified (0.1.0)\n\nCHECKSUMS\n  rack (3.1.0) sha256=${h64}\n`);
  assert.equal(await pinned(rbDir, ["bundle install --frozen"], ["rubygems.org"], { bundle: "2.5" }), false);

  // 7. Maven: shell chaining and unenforced maven.lock both fail closed
  const mvnDir = path.join(base, "maven");
  await fsp.mkdir(mvnDir);
  await fsp.writeFile(path.join(mvnDir, "pom.xml"), "<project><repositories><repository><url>https://repo.maven.apache.org/maven2</url></repository></repositories></project>");
  await fsp.writeFile(path.join(mvnDir, "maven.lock"), `org.junit:junit:5.10.0 sha256:${h64}\n`);
  assert.equal(await pinned(mvnDir, ["mvn dependency:go-offline && evil"], ["repo.maven.apache.org"], { mvn: "3.9" }), false);
  assert.equal(await pinned(mvnDir, ["mvn dependency:go-offline"], ["repo.maven.apache.org"], { mvn: "3.9" }), false);
});

test("M9 already-pushed secret detection triggers urgent rotation alert without leaking secret bytes", async t => {
  const dir = fs.mkdtempSync(path.join(root, "m9-repo-"));
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@example.com" }
  }).trim();
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "README.md"), "hello\n");
  git("add", "README.md");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");

  const secretVal = "sk-proj-9876543210abcdefghijklmnopqrstuvwxyz123456";
  fs.writeFileSync(path.join(dir, "config.txt"), "OPENAI_API_KEY=" + secretVal + "\n");
  git("add", "config.txt");
  git("commit", "-q", "-m", "add key");
  const leakedCommit = git("rev-parse", "HEAD");

  // Simulate commit already reachable on remote_head
  const alerts = [];
  await assert.rejects(
    scan({ dir }, { base, commit: leakedCommit }, {
      remoteTips: [leakedCommit],
      onPushedSecret: info => alerts.push(info)
    }),
    err => err.code === "content" && err.secretLeak === true && err.pushed === true
  );
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].commit, leakedCommit);
  assert.equal(alerts[0].path, "config.txt");
  assert.ok(!JSON.stringify(alerts).includes(secretVal), "alert must NEVER contain secret bytes");

  // End-to-end workplace transport raises urgent rotation notice without secret bytes
  const { transport } = await import("../modules/repo/workplace.mjs");
  const hub = kernel(t);
  openZone(hub, "core");
  const tPort = transport(hub, { id: "core/default", zone: "core", remote: "org/app", trunk_tip: leakedCommit });
  await assert.rejects(
    scan({ dir }, { base, commit: leakedCommit }, tPort.policy),
    err => err.code === "content" && err.pushed === true
  );
  const notice = hub.tables.notice.first("WHERE source='repo/core/default'");
  assert.ok(notice, "urgent rotation notice must be created");
  assert.equal(notice.urgent, "exposed secret");
  assert.equal(notice.type, "step");
  assert.equal(notice.form, "act");
  assert.match(notice.why, new RegExp(leakedCommit.slice(0, 12)));
  assert.match(notice.why, /config.txt/);
  assert.ok(!JSON.stringify(notice).includes(secretVal), "notice must NEVER contain secret bytes");
});

test("L1 30-day retention sweep prunes expired out.zst archives and empty shift directories while keeping recent or open ones", async t => {
  const hub = kernel(t);
  const now = 1_800_000_000_000;
  hub.now = () => now;
  const liveDir = fs.mkdtempSync(path.join(root, "l1-live-"));
  const oldTime = now - 35 * 86_400_000;
  const freshTime = now - 5 * 86_400_000;

  const mkShift = (session, n, ended, released, mtime) => {
    const dir = path.join(liveDir, session, String(n));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "out.zst");
    fs.writeFileSync(file, "compressed-bytes");
    fs.utimesSync(file, mtime / 1000, mtime / 1000);
    hub.store.run(
      `INSERT INTO shift(session,n,kind,state,harness,writer,began,ended,released) VALUES(?,?,'program',?,'play',?,?,?,?)`,
      session, n, ended ? "closed" : "running", session + "-" + n, oldTime, ended, released
    );
    return { dir, file };
  };

  const expired = mkShift("old-sess", 1, oldTime, oldTime, oldTime);
  const recent = mkShift("new-sess", 1, freshTime, freshTime, freshTime);
  const openShift = mkShift("open-sess", 1, null, null, oldTime);

  const res = await sweepArchives(hub, { liveDir });
  assert.equal(res.removed.length, 1);
  assert.equal(res.removed[0], expired.file);
  assert.equal(fs.existsSync(expired.file), false);
  assert.equal(fs.existsSync(path.join(liveDir, "old-sess")), false, "empty session archive folder must be removed");
  assert.equal(fs.existsSync(recent.file), true, "recent archive within 30 days must be kept");
  assert.equal(fs.existsSync(openShift.file), true, "open/unreleased shift archive must be kept");
});

test("L2 unrecognized() enforces 100-line floor and transitions to trying; offers() defaults unknown model window to 200k", t => {
  const hub = kernel(t);
  hub.tables.harness.put({
    id: "pi", version: "1.0.0", state: "good", good: { version: "1.0.0", path: null },
    use: 1, accounts: [{ id: "custom-1" }], models: [{ id: "custom-1/claude-future-99" }]
  });
  // Unknown model gets 200,000 fallback window
  const avail = offers(hub, { harness: "pi" });
  assert.equal(avail.length, 1);
  assert.equal(avail[0].window, 200_000);

  // Tiny sample (<100 lines) must NOT trip unrecognized()
  assert.equal(unrecognized(hub, "pi", 5, 10), false);
  assert.equal(hub.tables.harness.get("pi").state, "good");

  // >=100 lines with >1% odd lines transitions to trying (not new)
  assert.equal(unrecognized(hub, "pi", 2, 100), true);
  assert.equal(hub.tables.harness.get("pi").state, "trying");
  assert.equal(hub.tables.harness.get("pi").why, "protocol changed");
});

test("L3 swarm repo revert lists downstream dependent tasks from edge table", async t => {
  const hub = kernel(t);
  openZone(hub, "core");
  const repoDir = fs.mkdtempSync(path.join(root, "l3-repo-"));
  const git = (...args) => execFileSync("git", ["-C", repoDir, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@example.com" }
  }).trim();
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repoDir, "a.txt"), "v1\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "init");
  const baseSha = git("rev-parse", "HEAD");
  fs.writeFileSync(path.join(repoDir, "a.txt"), "v2\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "change a");
  const landedSha = git("rev-parse", "HEAD");

  await hub.do("repo.set", { args: { zone: "core", path: repoDir, base: "main" } }, local);
  const repoRow = hub.tables.repo.first("WHERE zone='core'");
  const origTask = addTask(hub, { zone: "core", title: "Original feature", state: "done" }, "user");
  const depTask = addTask(hub, { zone: "core", title: "Downstream feature", state: "waiting", needs: [{ needs: origTask.id }] }, "user");
  hub.store.run("UPDATE edge SET state='valid' WHERE task=? AND needs=?", depTask.id, origTask.id);

  // Record a confirmed landing for origTask
  const at = hub.now();
  const landingId = hub.tables.landing.add({
    zone: "core", store_id: repoRow.store_id, repo: repoRow.id, trunk: "main", at,
    state: "landed", tip: baseSha, made: landedSha, actual: landedSha, tree: landedSha, ended: at
  });
  hub.tables.landing_item.add({
    id: landingId + ":1", landing: landingId, seq: 1, task: origTask.id, zone: "core",
    branch: "swarm/T" + origTask.number, head: landedSha, merge_mode: "merge",
    landed_base: baseSha, landed_commit: landedSha, files: ["a.txt"], state: "landed", at
  });

  const out = await reverse(hub, { id: origTask.id, why: "regression", by: "user" });
  assert.deepEqual(out.dependents, [depTask.id]);
  assert.match(out.say, new RegExp("dependent tasks: " + depTask.id));
  const revertTask = hub.tables.task.get(out.id);
  assert.deepEqual(revertTask.spec.dependents, [depTask.id]);
});
