import "./home.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { kernel, person } from "./kernel.mjs";
import { fixture, git, add } from "./repo-fixture.mjs";
import { local } from "../core/rights.mjs";
import { errors, exitCode, statusCode, problemOf, tokens, format, rowLimit } from "../core/answer.mjs";
import { plan, repeatInfo, waitForRead } from "../core/calls.mjs";
import { handler } from "../core/http.mjs";
import { openZone } from "../modules/zone.mjs";
import * as harness from "../harness/index.mjs";
import * as care from "../modules/session/care.mjs";
import * as askMod from "../modules/session/ask.mjs";
import * as visitMod from "../modules/session/visit.mjs";
import { runtime as sessionRuntime } from "../modules/session/runtime.mjs";
import { writerKey } from "../host/writer.mjs";
import { windowOf, effortOf, MODELS } from "../modules/session/models.mjs";
import * as aim from "../modules/dispatch/aim.mjs";
import * as who from "../modules/dispatch/who.mjs";
import * as pace from "../modules/dispatch/pace.mjs";
import * as purse from "../modules/dispatch/purse.mjs";
import * as loanMod from "../modules/dispatch/loan.mjs";
import * as lapseMod from "../modules/dispatch/lapse.mjs";
import * as worth from "../modules/check/worth.mjs";
import * as steady from "../modules/check/steady.mjs";
import * as honest from "../modules/check/honest.mjs";
import * as keep from "../modules/check/keep.mjs";
import * as decideMod from "../modules/check/decide.mjs";
import * as checkRegistry from "../modules/check/registry.mjs";
import { resultOf } from "../modules/check/read.mjs";
import { wall as buildWall, guarantees as wallGuarantees } from "../modules/env/walls.mjs";
import * as repoGate from "../modules/repo/gate.mjs";
import * as repoLand from "../modules/repo/land.mjs";
import * as repoQueue from "../modules/repo/queue.mjs";
import * as repoDiagnosis from "../modules/repo/diagnosis.mjs";
import * as repoStore from "../modules/repo/store.mjs";
import * as repoProvenance from "../modules/repo/provenance.mjs";
import * as repoGit from "../modules/repo/git.mjs";
import * as cohorts from "../modules/surface/cohorts.mjs";
import { guide, skills } from "../surface/guides.mjs";
import { bridge } from "../surface/mcp.mjs";

const owner = local;

// ============================================================================
// PART 4 — CH 15: HARNESS (harness.md)
// ============================================================================

test("Book Ch15 Harness: 10-harness built-in catalog, zero Gemini CLI, and model fallback window", t => {
  const hub = kernel(t);
  const acpCatalog = JSON.parse(fs.readFileSync(new URL("../harness/acp.json", import.meta.url), "utf8"));
  const nativeIds = ["codex", "claude", "pi"];
  const acpIds = acpCatalog.map(d => d.id);
  assert.equal(nativeIds.length + acpIds.length, 10, "3 native + 7 ACP = 10 built-in harnesses");
  assert.deepEqual(acpIds.toSorted(), ["agy", "copilot", "dsh", "goose", "kimi", "opencode", "qwen"]);
  assert.ok(!acpIds.includes("gemini"), "Gemini CLI must be absent from built-in ACP catalog");

  for (const id of [...nativeIds, ...acpIds]) {
    const a = harness.adapter(hub, id);
    assert.equal(a.id, id);
  }
  assert.ok(harness.deprecatedWhy("gemini"));
  assert.match(harness.deprecatedWhy("gemini"), /Antigravity|agy/i);
  assert.throws(() => harness.adapter(hub, "gemini"), { error: "state" });
  assert.throws(() => harness.add(hub, {
    v: 1, id: "gemini", name: "Gemini CLI", speaks: "acp", program: "gemini", start: ["acp"]
  }, owner), { error: "state" });

  // Custom ACP description validation & built-in drop refusal
  assert.throws(() => harness.drop(hub, "codex", owner), { error: "state" });
  assert.throws(() => harness.add(hub, { v: 2, id: "bad1", name: "Bad", speaks: "acp", program: "bad", start: [] }, owner), { error: "content" });
  assert.throws(() => harness.add(hub, { v: 1, id: "bad2", name: "Bad", speaks: "stdio", program: "bad", start: [] }, owner), { error: "content" });
  assert.throws(() => harness.add(hub, { v: 1, id: "bad3", name: "Bad", speaks: "acp", program: "/bin/sh;rm", start: [] }, owner), { error: "content" });
  assert.throws(() => harness.add(hub, { v: 1, id: "bad4", name: "Bad", speaks: "acp", program: "ok", start: [], keeps: ["bogus"] }, owner), { error: "content" });
  assert.throws(() => harness.add(hub, { v: 1, id: "bad5", name: "Bad", speaks: "acp", program: "ok", start: [], usage: "per-sec" }, owner), { error: "content" });

  // Valid custom ACP add -> adapter -> drop
  assert.deepEqual(harness.add(hub, {
    v: 1, id: "custom-acp", name: "Custom ACP", speaks: "acp", program: "custom-acp",
    start: ["acp"], keeps: ["asks"], usage: "turn"
  }, owner), { id: "custom-acp" });
  assert.equal(harness.adapter(hub, "custom-acp").id, "custom-acp");
  harness.drop(hub, "custom-acp", owner);
  assert.throws(() => harness.adapter(hub, "custom-acp"), { error: "missing" });

  // Model metadata: catalog + unknown model fallback 200k window, retry effort escalation & family inference
  assert.ok(MODELS.opus && MODELS.astra && MODELS.neon);
  assert.equal(windowOf("brand-new-unknown-model"), 200_000);
  assert.equal(effortOf("opus", { class: "plain", tries: 0 }), MODELS.opus.levels[0]);
  assert.equal(effortOf("opus", { class: "plain", tries: 1 }), MODELS.opus.levels[1]);
  assert.equal(harness.inferFamily("claude-opus-5-6"), "claude");
  assert.equal(harness.inferFamily("gpt-5.6-luna"), "gpt");
  assert.equal(harness.inferFamily("gemini-4-neon"), "gemini");
});

test("Book Ch15 Harness: ceiling formula x=max(c/C,k/K,h/H), 80%/100% triggers, --more raise, helper caps, and retry backoff", t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  person(hub, "ben", { zone: "core", state: "working" });

  // Default session ceiling: $20, 300 turns, 8 hours
  const def = { cost: 20, turns: 300, hours: 8 };
  const m0 = care.reserve(hub, "ben", def);
  assert.equal(m0.share, 0);
  assert.deepEqual(m0.left, def);

  // Warn at x >= 0.8 (via turns 240/300 = 0.8), hold at x >= 1.0 (via hours 8/8 = 1.0)
  const w1 = care.charge(hub, "ben", { cost: 2, turns: 240, hours: 1 });
  assert.equal(w1.action, "warn");
  // Second charge below 1.0 does not warn twice
  const w2 = care.charge(hub, "ben", { cost: 1, turns: 10, hours: 1 });
  assert.equal(w2.action, undefined);
  // Crossing 1.0 via hours triggers hold
  const h1 = care.charge(hub, "ben", { cost: 0, turns: 0, hours: 6 });
  assert.equal(h1.action, "hold");
  assert.equal(care.measure(hub, "ben").share, 1);

  // Raising ceiling requires --more > 1; --more 2 doubles all three limits
  assert.throws(() => care.raise(hub, "ben", 1), /--more/);
  assert.throws(() => care.raise(hub, "ben", 0.5), /--more/);
  const raised = care.raise(hub, "ben", 2);
  assert.deepEqual(raised.ceiling, { cost: 40, turns: 600, hours: 16 });
  assert.equal(raised.share, 0.5);

  // Helper reservation draws atomically from parent ceiling and enforces lifetime cap (24)
  const hA = care.reserve(hub, "helper-a", { cost: 10, turns: 50, hours: 2 }, "ben");
  assert.equal(hA.left.cost, 10);
  assert.throws(() => care.reserve(hub, "helper-over", { cost: 35, turns: 10, hours: 1 }, "ben"), { error: "much" });
  // Settling helper returns unused portion to parent
  care.charge(hub, "helper-a", { cost: 4, turns: 10, hours: 0.5 });
  assert.throws(() => care.settle(hub, "helper-a", false), /final report/);
  care.settle(hub, "helper-a", true);
  assert.equal(care.measure(hub, "ben").reserved.cost, 0);
  // Parent spent 3 + 4 = 7 of 40, so 33 left
  assert.equal(care.measure(hub, "ben").left.cost, 33);

  // Lifetime helper cap: 24 helpers max
  for (let i = 2; i <= 24; i++) {
    care.reserve(hub, "h-" + i, { cost: 0.5, turns: 2, hours: 0.1 }, "ben");
    care.settle(hub, "h-" + i, true);
  }
  assert.throws(() => care.reserve(hub, "h-25", { cost: 0.5, turns: 2, hours: 0.1 }, "ben"), { error: "much" });

  // Unknown cost pressure uses dearest known schedule in family (ceiling only, nanodollars/token)
  const p = care.pressure({ input: 1_000_000, read: 0, write: 0, output: 1_000_000 }, [
    { input: 1000, output: 5000, read: 100, write: 1250 },
    { input: 15000, output: 75000, read: 1500, write: 18750 }
  ]);
  assert.equal(p, 90);

  // Crash retry backoff schedule: immediate, 10s, 1m, 5m, then null (4th failure -> stop)
  assert.deepEqual([0, 1, 2, 3, 4].map(care.retry), [0, 10_000, 60_000, 300_000, null]);
  // Sleep wake grace: 2 minutes (120,000 ms)
  assert.equal(care.pauses({ last: 0, now: 200_000, still: 60_000, woke: 100_000 }), false);
  assert.equal(care.pauses({ last: 0, now: 220_000, still: 60_000, woke: 100_000 }), true);
});

test("Book Ch15 Harness: auto-approval structured matching, shell refusal, isolation boundary, and canary >1% odd demotion", t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  openZone(hub, "core.sub", {}, "user");
  openZone(hub, "secret", { isolated: 1 }, "user");
  person(hub, "ben", { zone: "core", state: "blocked", shift: 7, cwd: "/work/T12" });
  hub.store.run("INSERT INTO shift(session,n,kind,state,harness,writer,began,outbox) VALUES('ben',7,'program','running','codex','codex-local:ask-7',?,'[]')", hub.now());
  const ben = hub.tables.session.get("ben");

  // 1. Structured non-shell command offers once/session/zone/no
  const goodDetail = JSON.stringify({
    executable: "/usr/bin/printf", workspace: "/work/T12",
    argv: ["%s", "ready"], options: {}, shell: false
  });
  const a1 = askMod.ask(hub, ben, { id: "n1", tool: "shell", detail: goodDetail, choices: ["once", "no"] });
  assert.equal(a1.id, "7:1");
  assert.deepEqual(a1.choices, ["once", "session", "zone", "no"]);

  // 2. Shell executable (/bin/bash) or shell:true NEVER offers session/zone standing grants
  const bashDetail = JSON.stringify({
    executable: "/bin/bash", workspace: "/work/T12",
    argv: ["-c", "echo hi"], options: {}, shell: false
  });
  const a2 = askMod.ask(hub, ben, { id: "n2", tool: "shell", detail: bashDetail, choices: ["once", "no"] });
  assert.equal(a2.id, "7:2");
  assert.deepEqual(a2.choices, ["once", "no"]);

  // 3. Approve a1 for zone -> matches exact operation in core & core.sub, NEVER in isolated zone or changed argv/workspace
  const frames = [];
  askMod.answer(hub, "ben", "7:1", "zone", owner, f => frames.push(f));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].choice, "once");
  const askFact = detail => ({ tool: "shell", detail, choices: ["once", "no"] });
  assert.ok(askMod.permitted(hub, { name: "ben", zone: "core" }, askFact(goodDetail)));
  assert.ok(askMod.permitted(hub, { name: "other", zone: "core.sub" }, askFact(goodDetail)));
  assert.equal(askMod.permitted(hub, { name: "sec", zone: "secret", boundary: "secret" }, askFact(goodDetail)), null);
  assert.equal(askMod.permitted(hub, { name: "ben", zone: "core" }, askFact(JSON.stringify({ executable: "/usr/bin/printf", workspace: "/work/T12", argv: ["%s", "DIFF"], options: {}, shell: false }))), null);
  assert.equal(askMod.permitted(hub, { name: "ben", zone: "core" }, askFact(JSON.stringify({ executable: "/usr/bin/printf", workspace: "/work/OTHER", argv: ["%s", "ready"], options: {}, shell: false }))), null);

  // Stale answer on already answered ask fails cleanly
  assert.throws(() => askMod.answer(hub, "ben", "7:1", "once", owner, () => {}), { error: "missing" });
  // Expire cancels remaining pending asks
  askMod.expire(hub, "ben", 7);
  assert.deepEqual(askMod.pending(hub, "ben", 7), []);

  // 4. Canary unrecognized-line demotion (>1% odd lines demotes good harness)
  hub.tables.harness.put({ id: "codex", version: "0.180.0", path: "/usr/local/bin/codex", state: "good", good: { version: "0.180.0" } });
  harness.unrecognized(hub, "codex", 1, 200); // 0.5% -> stays good
  assert.equal(hub.tables.harness.get("codex").state, "good");
  harness.unrecognized(hub, "codex", 3, 200); // 1.5% -> demoted
  assert.notEqual(hub.tables.harness.get("codex").state, "good");
});

test("Book Ch15 Harness: two-half exclusive visit/register/back writer lock", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  sessionRuntime(hub);
  person(hub, "ben", { zone: "core", origin: "hub", machine: hub.ledger?.id ?? "here", person: "user", state: "idle", harness: "codex", model: "astra", talk: "talk-1", shift: 1, reported: 1, reportedFinal: 1, cwd: process.cwd() });
  const wKey = writerKey(process.cwd(), "talk-1");
  hub.store.run(`INSERT INTO shift(session,n,kind,state,harness,account,model,talk,cwd,writer,began,ended,outbox)
    VALUES('ben',1,'program','closed','codex','codex','astra','talk-1',?,?,?,?,'[]')`,
    process.cwd(), wKey, hub.now() - 2000, hub.now() - 1000);

  // Owner visits idle session -> creates visit shift n=2 and holds exclusive writer
  const v = await visitMod.visit(hub, { name: "ben", via: "terminal" }, owner);
  assert.equal(v.shift, 2);
  assert.equal(hub.tables.session.get("ben").state, "visited");

  // Second concurrent visit is blocked without revealing command/env
  await assert.rejects(() => visitMod.visit(hub, { name: "ben", via: "web" }, owner), { error: "state" });

  // Remote/non-owner caller cannot visit
  await assert.rejects(() => visitMod.visit(hub, { name: "ben", via: "terminal" }, { name: "alice", person: "alice", trust: "member" }), { error: "right" });

  // Leaving via back() releases writer and transitions session out of visited
  await visitMod.back(hub, { name: "ben", shift: 2 }, owner);
  assert.notEqual(hub.tables.session.get("ben").state, "visited");
  const shift2 = hub.store.get("SELECT state FROM shift WHERE session='ben' AND n=2");
  assert.equal(shift2.state, "closed");
});

// ============================================================================
// PART 4 — CH 22: DISPATCH (dispatch.md)
// ============================================================================

test("Book Ch22 Dispatch: objective function pull q_t (diamond once), cost tradeoff, 72h floor, priority-0, and zone floor", () => {
  const now = 1_800_000_000_000;
  // 1. Cost-vs-pull tradeoff from dispatch.md: T12 cheap vs fast expensive model
  const cheap = { model: "luna", price: 0.4, hour: 0.4 };
  const fast = { model: "opus", price: 5.0, hour: 5.0 };
  const past = [
    ...Array.from({ length: 12 }, (_, i) => ({ model: "opus", kind: "build", zone: "core", size: "M", hours: 1.0, first: true, cost: 5.0, at: now - i * 1000 })),
    ...Array.from({ length: 12 }, (_, i) => ({ model: "luna", kind: "build", zone: "core", size: "M", hours: 2.0, first: true, cost: 0.8, at: now - i * 1000 }))
  ];

  // Low pull (priority 3, no dependents): cheap luna wins
  const leafTask = { id: "T1", number: 1, priority: 3, size: "M", kind: "build", zone: "core", needs: [], created: now };
  const pickLeaf = aim.next({ open: [leafTask], ready: [leafTask], offers: [cheap, fast], past, now });
  assert.equal(pickLeaf.offer.model, "luna");

  // High pull (blocks many downstream urgent tasks): fast opus wins
  const blocker = { id: "T2", number: 2, priority: 1, size: "M", kind: "build", zone: "core", needs: [], created: now };
  const downstream = Array.from({ length: 6 }, (_, i) => ({
    id: "D" + i, number: 10 + i, priority: 0, size: "M", kind: "build", zone: "core", needs: ["T2"], created: now
  }));
  const pickBlocker = aim.next({ open: [blocker, ...downstream], ready: [blocker], offers: [cheap, fast], past, now });
  assert.equal(pickBlocker.offer.model, "opus");

  // 2. Diamond DAG counts shared descendant ONCE, not twice
  const rootA = { id: "A", number: 100, priority: 2, size: "M", kind: "build", zone: "core", needs: [], created: now };
  const mid1 = { id: "M1", number: 101, priority: 3, size: "M", kind: "build", zone: "core", needs: ["A"], created: now };
  const mid2 = { id: "M2", number: 102, priority: 3, size: "M", kind: "build", zone: "core", needs: ["A"], created: now };
  const sink = { id: "S", number: 103, priority: 0, size: "M", kind: "build", zone: "core", needs: ["M1", "M2"], created: now };
  const g = aim.graph([rootA, mid1, mid2, sink]);
  // following(A) = w(M1) + w(M2) + w(S) = 1 + 1 + 8 = 10 (NOT 1 + 1 + 8 + 8 = 18)
  assert.equal(g.following.get("A"), 10);

  // 3. 72-hour starvation floor beats newer priority-1 task, while priority-0 beats 72h floor
  const starved = { id: "OLD", number: 200, priority: 3, size: "L", kind: "build", zone: "core", needs: [], created: now - 73 * aim.HOUR, since: now - 73 * aim.HOUR };
  const freshP1 = { id: "NEW", number: 201, priority: 1, size: "S", kind: "build", zone: "core", needs: [], created: now, since: now };
  const pick72 = aim.next({ open: [starved, freshP1], ready: [starved, freshP1], offers: [cheap], now });
  assert.equal(pick72.task.id, "OLD");

  const urgentP0 = { id: "URG", number: 202, priority: 0, size: "M", kind: "build", zone: "core", needs: [], created: now, since: now };
  const pickP0 = aim.next({ open: [starved, urgentP0], ready: [starved, urgentP0], offers: [cheap], now });
  assert.equal(pickP0.task.id, "URG");

  // 4. Small-zone fair-share floor gives empty zone priority when other zone holds seats
  const zA = { id: "ZA", number: 300, priority: 1, size: "S", kind: "build", zone: "alpha", needs: [], created: now };
  const zB = { id: "ZB", number: 301, priority: 3, size: "M", kind: "build", zone: "beta", needs: [], created: now };
  const pickZone = aim.next({ open: [zA, zB], ready: [zA, zB], offers: [cheap], now, held: { alpha: 3, beta: 0 }, places: 4 });
  assert.equal(pickZone.task.id, "ZB");
});

test("Book Ch22 Dispatch: 16-question eligibility mask, permanent vs transient priority, and EN/ZH reasons", () => {
  assert.equal(who.ASK.length, 16);
  const baseOffer = {
    person: "user", machine: "studio", has: ["docker"], walls: ["clean"], harness: "codex",
    can: ["steer"], model: "opus", family: "claude", window: 500_000, levels: ["medium", "high", "max"],
    most: { cores: 8, memory: 32, disk: 100 }, free: { cores: 4, memory: 16, disk: 50 }
  };

  // Every permanent & transient bit flips cleanly
  assert.equal(who.ask({ person: "user", model: "opus" }, baseOffer), 0);
  assert.ok(who.ask({ person: "alice", private: true }, baseOffer) & (1 << 0)); // person
  assert.ok(who.ask({ person: "user", isolated: "sec" }, { ...baseOffer, session: "ben", boundary: "core" }) & (1 << 1)); // isolation
  assert.ok(who.ask({ person: "user", has: ["gpu"] }, baseOffer) & (1 << 2)); // machine
  assert.ok(who.ask({ person: "user", walls: "container" }, baseOffer) & (1 << 3)); // walls
  assert.ok(who.ask({ person: "user", harness: "pi" }, baseOffer) & (1 << 4)); // harness
  assert.ok(who.ask({ person: "user", model: "neon" }, baseOffer) & (1 << 5)); // model
  assert.ok(who.ask({ person: "user", effort: "xhigh" }, baseOffer) & (1 << 6)); // effort
  assert.ok(who.ask({ person: "user", memory: 64 }, baseOffer) & (1 << 7)); // size
  assert.ok(who.ask({ person: "user", never: ["opus"] }, baseOffer) & (1 << 8)); // rule
  assert.ok(who.ask({ person: "user", apart: { must: true, families: ["claude"] } }, baseOffer) & (1 << 9)); // apart
  assert.ok(who.ask({ person: "user" }, { ...baseOffer, signed: false }) & (1 << 10)); // signin
  assert.ok(who.ask({ person: "user" }, { ...baseOffer, gate: true }) & (1 << 11)); // gate
  assert.ok(who.ask({ person: "user" }, { ...baseOffer, rests: true }) & (1 << 12)); // allowance
  assert.ok(who.ask({ person: "user" }, { ...baseOffer, lentOut: true }) & (1 << 13)); // lent
  assert.ok(who.ask({ person: "user" }, { ...baseOffer, taken: true }) & (1 << 14)); // width
  assert.ok(who.ask({ person: "user", memory: 24 }, baseOffer) & (1 << 15)); // room

  // Permanent vs transient: if one candidate passes permanent 10 and waits transiently, report earliest transient recovery!
  const t1 = Date.UTC(2027, 0, 1, 15, 0);
  const t2 = Date.UTC(2027, 0, 1, 17, 0);
  const r = who.reason({ person: "user", has: ["docker"], model: "opus" }, [
    { ...baseOffer, has: [], model: "luna" }, // fails permanent machine + model
    { ...baseOffer, rests: true, until: t2 },
    { ...baseOffer, rests: true, until: t1 }
  ], "UTC");
  assert.equal(r.lasting, false);
  assert.equal(r.for, "allowance");
  assert.equal(r.until, t1);
  assert.match(who.sayReason(r, "zh"), /账户额度已用完/);

  // Permanent failure with single removable wish adds "without that it would begin now"
  const rPerm = who.reason({ person: "user", model: "neon" }, [baseOffer], "UTC");
  assert.equal(rPerm.lasting, true);
  assert.equal(rPerm.without, "model");
  assert.match(rPerm.say, /without that it would begin now/);
  assert.match(who.sayReason(rPerm, "zh"), /没有这个限制，现在就能开始/);

  // Never suggest removing security/isolation/apart constraints
  const rApart = who.reason({ person: "user", apart: { must: true, families: ["claude"] } }, [baseOffer], "UTC");
  assert.equal(rApart.without, null);
});

test("Book Ch22 Dispatch: Beta learning decay, p<0.003 degradation detection, square-root machine & account pacing", () => {
  const now = 1_800_000_000_000;
  // 1. Sudden degradation detector: 14 passes then 7 failures in last 8 -> p < 0.003 alarm!
  const rows = [
    ...Array.from({ length: 14 }, (_, i) => ({ model: "opus", kind: "build", zone: "core", size: "M", hours: 1, first: true, cost: 3, at: now + i * 1000 })),
    ...Array.from({ length: 8 }, (_, i) => ({ model: "opus", kind: "build", zone: "core", size: "M", hours: 1, first: i === 0, cost: 3, at: now + (14 + i) * 1000 }))
  ];
  const learned = aim.learn(rows);
  assert.ok(learned.alarms.length >= 1, "degradation alarm must fire when recent 8 drop below p<0.003");
  assert.equal(learned.alarms[0].model, "opus");
  assert.equal(learned.alarms[0].n, 8);

  // Deterministic replay by task + epoch + model
  const task = { id: "T9", number: 9, epoch: [1, 2], kind: "build", zone: "core", size: "M" };
  const e1 = learned.estimate(task, { model: "opus", price: 5 });
  const e2 = learned.estimate(task, { model: "opus", price: 5 });
  assert.equal(e1.pass, e2.pass);
  assert.equal(e1.estimated, false, "5+ priced outcomes use observed hourly cost");

  // Unpriced offers excluded under budget.dollars
  const unpriced = { model: "mystery" };
  const pricedOffer = { model: "opus", price: 5 };
  assert.deepEqual(aim.priced({ ...task, budget: { dollars: 10 } }, [unpriced, pricedOffer], learned.estimate), [pricedOffer]);

  // 2. Machine square-root pacing: active user doubles reserve, low memory/battery/hot throttle
  const res = {
    have: { memory: 32, cores: 8 },
    free: { memory: 24, cores: 6 },
    load: { there: false, hot: false, battery: 1, others: { memory: 4, cores: 1 }, each: { memory: [1, 0.5], cores: [0.5, 0.25] } }
  };
  const capIdle = pace.machine(res);
  const capUser = pace.machine({ ...res, load: { ...res.load, there: true } });
  const capHot = pace.machine({ ...res, load: { ...res.load, hot: true } });
  assert.ok(capIdle >= capUser);
  assert.equal(capHot, Math.floor(capIdle / 2));
  assert.equal(pace.machine({ ...res, free: { memory: 5, cores: 6 } }, { running: 2 }), 2, "<18% free memory stops new starts");
  assert.equal(pace.machine({ ...res, load: { ...res.load, battery: 0.35 } }, { running: 2 }), 2, "<40% battery stops new starts");
  assert.equal(pace.machine({ ...res, load: { ...res.load, battery: 0.15 } }, { running: 2 }), 0, "<20% battery saves & stops");

  // 3. Account width & weekly pacing formula u <= min(1-eps, b+(1-b)e)
  let w = pace.width(undefined, now, {});
  assert.equal(w.places, 4, "account width starts at 4");
  w = pace.width(w, now + 1000, { busy: true });
  assert.equal(w.places, 2, "busy halves width");
  // Second busy within 1 minute does not halve again
  w = pace.width(w, now + 10_000, { busy: true });
  assert.equal(w.places, 2);
  // After 10 minutes running full without busy -> +1
  w = pace.width(w, now + 70_000, { running: 2 });
  w = pace.width(w, now + 70_000 + 10 * 60_000, { running: 2 });
  assert.equal(w.places, 3);
  // Empty backoff starts at 30m, doubles, caps at 5h
  const e30 = pace.width({}, now, { empty: true });
  assert.equal(e30.pause, 30 * 60_000);
  const e60 = pace.width(e30, now, { empty: true });
  assert.equal(e60.pause, 60 * 60_000);
  const eCap = pace.width({ pause: 4 * 3_600_000 }, now, { empty: true });
  assert.equal(eCap.pause, 5 * 3_600_000);

  // Weekly window head-start b=0.2, reserve eps=0.05
  const weekMs = 168 * 3_600_000;
  // Halfway through week (e=0.5): line = 0.2 + 0.8*0.5 = 0.6; u=0.65 blocks normal, allows urgent
  const acctRes = {
    state: "ready", width: { places: 4 },
    windows: [{ name: "week", span: 168, used: 0.65, resets: now + weekMs / 2 }]
  };
  const normalPace = pace.account(acctRes, now, { priority: 2 });
  const urgentPace = pace.account(acctRes, now, { priority: 0 });
  assert.equal(normalPace.places, 0);
  assert.ok(normalPace.scarcity > 0 && normalPace.scarcity <= 1);
  assert.equal(urgentPace.places, 4, "urgent work skips head-start ramp & 5% reserve");
  // At 97% used: blocked for normal (1-0.05=0.95), still allowed for urgent (reserve=0)
  const nearFull = { ...acctRes, windows: [{ name: "week", span: 168, used: 0.97, resets: now + 3_600_000 }] };
  assert.equal(pace.account(nearFull, now, { priority: 2 }).places, 0);
  assert.equal(pace.account(nearFull, now, { priority: 0 }).places, 4);
});

// ============================================================================
// PART 4 — CH 12: PROOF & SANDBOX (proof.md)
// ============================================================================

test("Book Ch12 Proof: Bayesian worth odds, same-family dedup, thin-pass guards, rubrics, and formal traps", async () => {
  // 1. Exact Bayesian odds formula from proof.md: prior=0.64, h=0.80, a=0.05 -> 1 judge ~0.894, 2 families ~0.976
  const j1 = { family: "claude", finds: 0.8, refuses: 0.05, n: 25 };
  const j1Same = { family: "claude", finds: 0.8, refuses: 0.05, n: 25 };
  const j2Other = { family: "gemini", finds: 0.8, refuses: 0.05, n: 25 };

  const one = worth.estimate(0.64, [j1]);
  assert.ok(Math.abs(one.chance - 0.8941) < 0.002);
  // Same family twice counts ONLY ONCE
  const sameTwo = worth.estimate(0.64, [j1, j1Same]);
  assert.equal(sameTwo.chance, one.chance);
  // Second independent family raises confidence to ~97.6%
  const diffTwo = worth.estimate(0.64, [j1, j2Other]);
  assert.ok(diffTwo.chance > 0.97 && diffTwo.chance < 0.985);

  // Rubber-stamp judge (finds=0, refuses=0) adds zero information: posterior == prior
  const rubber = worth.estimate(0.64, [{ family: "gpt", finds: 0, refuses: 0, n: 30 }]);
  assert.ok(Math.abs(rubber.chance - 0.64) < 1e-9);

  // Extra judge rule: uncalibrated (n<20) -> 0; calibrated below threshold (0.85/0.90/0.95) -> +1 capped at 3
  assert.equal(worth.extra("hard", 1, { chance: 0.70, n: 19 }), 0);
  assert.equal(worth.extra("open", 1, { chance: 0.84, n: 20 }), 1);
  assert.equal(worth.extra("hard", 1, { chance: 0.89, n: 20 }), 1);
  assert.equal(worth.extra("security", 2, { chance: 0.94, n: 20 }), 1);
  assert.equal(worth.extra("security", 3, { chance: 0.50, n: 40 }), 0, "total judges capped at 3");
  assert.equal(worth.extra("hard", 1, { chance: 0.95, n: 40 }), 0);

  // Thin-pass rejection: missing --saw throws usage; nonexistent line / no work / 4th identical wording returns true
  assert.throws(() => worth.thin("looks good", [], { worked: true, runs: [], objects: [], lines: {} }, []), { error: "usage" });
  const ev = { worked: true, runs: ["R31"], objects: ["sha256:abc"], lines: { "src/log.mjs": 80 } };
  assert.equal(worth.thin("checked error hint", ["R31", "src/log.mjs:40"], ev, []), false);
  assert.equal(worth.thin("checked error hint", ["src/log.mjs:999"], ev, []), true, "out-of-range line is thin");
  assert.equal(worth.thin("checked error hint", ["R99"], ev, []), true, "nonexistent run is thin");
  assert.equal(worth.thin("checked error hint", ["R31"], { ...ev, worked: false }, []), true, "zero work done is thin");
  assert.equal(worth.thin("all 42 checks look great", ["R31"], ev, [
    "all 1 checks look great", "all 2 checks look great", "all 3 checks look great"
  ]), true, "4th copy ignoring digits is thin");

  // 2. Protected standards (honest.mjs): edits/deletions to tests, package.json, CI, hooks, env, rubrics flagged; pure new test allowed
  const protectedHits = honest.protectedChanges([
    { path: "test/new-only.test.mjs", created: true, added: [1, 2], removed: 0 },
    { path: "test/existing.test.mjs", created: false, added: [1], removed: 1 },
    { path: "package.json", created: false, added: [1], removed: 0 },
    { path: ".github/workflows/ci.yml", created: false, added: [1], removed: 0 },
    { path: "rubrics/api.md", created: false, added: [1], removed: 0 },
    { path: "src/app.mjs", created: false, added: [1], removed: 1 }
  ]);
  assert.deepEqual(protectedHits, ["test/existing.test.mjs", "package.json", ".github/workflows/ci.yml", "rubrics/api.md"]);
  assert.equal(honest.control({ state: "failed", facts: { failed: 1, passed: 5 } }), "pass");
  assert.equal(honest.control({ state: "passed", facts: { failed: 0, passed: 5 } }), "fail");
  assert.equal(honest.control({ state: "failed", facts: { failed: 0, passed: 0 } }), "unknown", "load crash without executed test is unknown");

  // 3. Formal-tool trap detection (proof.md table: Lean sorry, Dafny assume, TLA+ 0 states, SMT unsat premises)
  const leanSorry = await resultOf({ read: "lean" }, { code: 0, state: "passed", output: "'thm' depends on axioms: [propext, sorryAx]\n", driver: { theorems: ["thm"] } });
  assert.notEqual(leanSorry.result, "pass", "Lean sorryAx must never pass");
  const dafnyAssume = await resultOf({ read: "dafny" }, { code: 0, state: "passed", output: "Dafny program verifier finished with 2 verified, 0 errors\nassume false;\n" });
  assert.notEqual(dafnyAssume.result, "pass");
  const tlaEmpty = await resultOf({ read: "tla" }, { code: 0, state: "passed", output: "Model checking completed. No error has been found.\n1 states generated, 1 distinct states found\n", driver: { invariants: ["Safety"] } });
  assert.notEqual(tlaEmpty.result, "pass", "TLA+ with <=1 state must not pass");
  const smtTrap = await resultOf({ read: "smt" }, { code: 0, state: "passed", output: "unsat\nunsat\n" });
  assert.notEqual(smtTrap.result, "pass", "SMT with unsatisfiable premises must not pass");
});

test("Book Ch12 Proof: flaky handling (Fisher 5%, 3-in-7d aside, 20-pass restore), dedup rules, and sandbox walls", async () => {
  const day = 86_400_000;
  const t0 = 1_800_000_000_000;
  const baseCheck = { digest: "d1", allowed: 1, state: "new", runs: 0, history: [], incidents: [], flips: 0 };

  // 1. new -> on requires 3 consecutive independent passes with distinct run & seed
  let c = { ...baseCheck };
  for (let i = 1; i <= 3; i++) {
    const patch = steady.observe(c, { digest: "d1", at: t0 + i * 1000, run: i, seed: 100 + i, input: "in1", envd: "env1", result: "pass", flip: false });
    c = { ...c, ...patch };
  }
  assert.equal(c.state, "on");
  // Duplicate seed or reused conclusion (took) is ignored
  assert.deepEqual(steady.observe(c, { digest: "d1", at: t0 + 9000, run: 99, seed: 101, input: "in1", envd: "env1", result: "fail", flip: true, took: 1 }), {});

  // 2. Three flips in 7 days moves check on -> aside with 30-day deadline
  for (let i = 1; i <= 3; i++) {
    const patch = steady.observe(c, { digest: "d1", at: t0 + i * day, run: 10 + i, seed: 200 + i, input: "in" + i, envd: "env1", result: "pass", flip: true });
    c = { ...c, ...patch };
  }
  assert.equal(c.state, "aside");
  assert.equal(c.until, t0 + 3 * day + 30 * day);

  // 3. Twenty consecutive independent passes on trunk restore aside -> on
  for (let i = 1; i <= 19; i++) {
    c = { ...c, ...steady.observe(c, { digest: "d1", at: t0 + 4 * day + i * 1000, run: 100 + i, seed: 500 + i, input: "t" + i, envd: "env1", result: "pass", flip: false }) };
    assert.equal(c.state, "aside");
  }
  c = { ...c, ...steady.observe(c, { digest: "d1", at: t0 + 4 * day + 20_000, run: 120, seed: 520, input: "t20", envd: "env1", result: "pass", flip: false }) };
  assert.equal(c.state, "on");

  // 4. Fisher exact test numbers from proof.md: (1/2 vs 0/10 -> ~16.7% undecided; 3/4 vs 1/24 -> ~0.47% made shaky)
  assert.ok(Math.abs(steady.fisher(1, 2, 0, 10) - 1 / 6) < 0.002);
  assert.ok(steady.fisher(3, 4, 1, 24) < 0.006);

  // 5. Paid checks are NEVER auto-retried on failure
  let executed = 0;
  const paidRes = await steady.retry({ digest: "d1", needs: { dollars: 0.5 } }, [{ digest: "d1", envd: "e1", commit: "c1", run: 1, seed: 1, result: "fail" }], [], "tip", async () => { executed++; });
  assert.equal(paidRes, "undecided");
  assert.equal(executed, 0);

  // 6. Deduplication scope & retention (14d pass vs 365d fail/lastGood/counterexample)
  const proofStub = { zone: "core", person: "user", about: "task/T12", kind: "real", subject: { kind: "tree", repo: "main", commit: "abc" }, sheet: {} };
  const condStub = { digest: "cd", env: "node", times: 1, state: "on" };
  assert.ok(keep.scopeOf(proofStub, condStub, { envd: "e1", input: "i1", secret: false, net: "none", reusable: true }));
  assert.equal(keep.scopeOf(proofStub, condStub, { envd: "e1", input: "i1", secret: true, net: "none", reusable: true }), undefined, "secret check never reused");
  assert.equal(keep.scopeOf(proofStub, condStub, { envd: "e1", input: "i1", secret: false, net: "all", reusable: true }), undefined, "external-net check never reused");
  assert.equal(keep.scopeOf(proofStub, { ...condStub, state: "aside" }, { envd: "e1", input: "i1", secret: false, net: "none", reusable: true }), undefined, "aside check never reused");
  assert.equal(keep.scopeOf(proofStub, { ...condStub, env: "here" }, { envd: "e1", input: "i1", secret: false, net: "none", reusable: true }), undefined, "here env never reused");
  assert.equal(keep.reusable({ digest: "cd", own: 1, result: "pass", at: t0 }, condStub, t0 + 1000), false, "self-check verdict never reused");
  assert.equal(keep.reusable({ digest: "cd", own: 0, result: "unknown", at: t0 }, condStub, t0 + 1000), false, "unknown verdict never reused");
  // Retention: pass expires after 14d, fail & lastGood & counterexample retained for 365d
  assert.ok(keep.expire({ result: "pass", saw: ["sha256:a"], at: t0 }, t0 + 15 * day, { active: false, counterexample: false, lastGood: false }));
  assert.equal(keep.expire({ result: "fail", saw: ["sha256:a"], at: t0 }, t0 + 15 * day, { active: false, counterexample: false, lastGood: false }), undefined);
  assert.equal(keep.expire({ result: "pass", saw: ["sha256:a"], at: t0 }, t0 + 15 * day, { active: false, counterexample: false, lastGood: true }), undefined);
  assert.ok(keep.expire({ result: "fail", saw: ["sha256:a"], at: t0 }, t0 + 366 * day, { active: false, counterexample: false, lastGood: false }));

  // 7. Sandbox walls refuse weak/unpinned/shared-on-native walls before launching project code
  assert.throws(() => wallGuarantees({ platform: "darwin", shared: true, net: "none" }), { why: "wall" });
  assert.throws(() => wallGuarantees({ platform: "darwin", secrets: ["API_KEY"], net: "none" }), { why: "wall" });
  await assert.rejects(() => buildWall({ platform: "plan9", place: process.cwd(), memory: 1, cores: 1 }), { why: "wall" });
  await assert.rejects(() => buildWall({ platform: "linux", image: "node:latest", place: process.cwd(), memory: 1, cores: 1 }), { why: "wall" });
  const wMac = await buildWall({ platform: "darwin", place: process.cwd(), net: "none", memory: 1, cores: 1 });
  assert.equal(wMac.holds.time, "kept");
  assert.equal(wMac.holds.net, "kept");
  assert.equal(wMac.holds.memory, "watched");
  const cmd = wMac.wrap(["node", "-v"]);
  assert.ok(cmd.includes("/usr/bin/sandbox-exec"));
  const profile = cmd[cmd.indexOf("-p") + 1];
  assert.match(profile, /\(deny network\*\)/);
  assert.match(profile, /\(deny file-read\* \(subpath "\/Users"\)/);
  assert.match(profile, /\(deny mach-lookup\)/);
  assert.match(profile, /\(deny appleevent-send\)/);
});

// ============================================================================
// PART 4 — CH 24: REPO & LANDING (repo.md)
// ============================================================================

test("Book Ch24 Repo: batch stacking, content gate (deleted secret, conflict marker, >5MiB), atomic CAS landing & revert", async t => {
  const { root, user, store, base } = await fixture(t);
  const w1 = (await repoStore.borrow(store, { id: "w1", commit: base })).cwd;
  const w2 = (await repoStore.borrow(store, { id: "w2", commit: base })).cwd;
  const wBad = (await repoStore.borrow(store, { id: "wbad", commit: base })).cwd;

  // Clean tasks T1 & T2 on independent files
  const h1 = add(w1, "a.txt", "alpha\n", "T1 alpha");
  const h2 = add(w2, "b.txt", "beta\n", "T2 beta");
  await repoGit.git(store.dir, ["fetch", "-q", w1, "HEAD:refs/test/h1"], { file: true });
  await repoGit.git(store.dir, ["fetch", "-q", w2, "HEAD:refs/test/h2"], { file: true });

  // Bad task T3: commits a secret key in commit 1, then DELETES it in commit 2 (still in history!)
  add(wBad, ".env", "ANTHROPIC_API_KEY=sk-ant-api03-1234567890abcdefghijklmnopqrstuvwxyz1234567890\n", "accidental env");
  git(wBad, "rm", "-q", ".env");
  const hSecretDeleted = add(wBad, "c.txt", "clean now\n", "remove env");
  await repoGit.git(store.dir, ["fetch", "-q", wBad, "HEAD:refs/test/hbad"], { file: true });

  // Gate MUST block deleted secret in history with code 'content' (422)
  await assert.rejects(() => repoGate.scan(store, { base, commit: hSecretDeleted }), { code: "content" });

  // Gate blocks unresolved conflict markers and >5MiB non-LFS file
  const wConflict = (await repoStore.borrow(store, { id: "wconflict", commit: base })).cwd;
  const hConflict = add(wConflict, "m.txt", "<<<<<<< HEAD\na\n=======\nb\n>>>>>>> main\n", "conflict");
  await repoGit.git(store.dir, ["fetch", "-q", wConflict, "HEAD:refs/test/hconflict"], { file: true });
  await assert.rejects(() => repoGate.scan(store, { base, commit: hConflict }), { code: "content" });

  const wBig = (await repoStore.borrow(store, { id: "wbig", commit: base })).cwd;
  const hBig = add(wBig, "huge.bin", Buffer.alloc((5 << 20) + 64, 65), "too big");
  await repoGit.git(store.dir, ["fetch", "-q", wBig, "HEAD:refs/test/hbig"], { file: true });
  await assert.rejects(() => repoGate.scan(store, { base, commit: hBig }), { code: "content" });

  // Provenance: commit message strips forged trailers and omits model name by default
  const pd = "sha256:" + "a".repeat(64);
  const authorPerson = { name: "Tester", email: "test@invalid" };
  const msgDefault = repoProvenance.message({
    task: "T1", title: "Alpha\nSigned-off-by: Fake <f@e>", proof_digest: pd,
    agent: "ben", coauthor: true, model: "opus", show_model: false
  });
  assert.doesNotMatch(msgDefault, /Signed-off-by:/);
  assert.doesNotMatch(msgDefault, /opus/);
  assert.match(msgDefault, /Swarm-Task: T1/);

  // Assemble batch [T1, T2, T3(merge with deleted secret in history)] -> T1 & T2 stack cleanly, T3 gate_blocked
  const units = [
    [{ task: "T1", head: h1, base_sha: base, merge_mode: "squash", title: "Alpha", proof_digest: pd, person: authorPerson }],
    [{ task: "T2", head: h2, base_sha: base, merge_mode: "squash", title: "Beta", proof_digest: pd, person: authorPerson }],
    [{ task: "T3", head: hSecretDeleted, base_sha: base, merge_mode: "merge", title: "Secret", proof_digest: pd, person: authorPerson }]
  ];
  const batchRes = await repoLand.assemble(store, base, units);
  assert.equal(batchRes.groups.length, 2);
  assert.equal(batchRes.blocked.length, 1);
  assert.equal(batchRes.blocked[0].why, "gate_blocked");

  // Atomic two-phase intent -> move advances trunk; user working copy stays untouched while dirty!
  fs.writeFileSync(path.join(user, "local-uncommitted.txt"), "hands off\n");
  const objects = new Map();
  let persisted = null, finished = null;
  const io = {
    valid: async () => true,
    put: async buf => { const k = createHash("sha256").update(buf).digest("hex"); objects.set(k, buf); return k; },
    get: async k => objects.get(k),
    persist: async row => { persisted = row; },
    finish: async row => { finished = row; }
  };
  const pending = await repoLand.intent(store, { id: 1, tip: base, made: batchRes.made, tree: batchRes.tree, groups: batchRes.groups, proof: "P1" }, io);
  assert.equal(pending.state, "moving");
  assert.ok(persisted);
  const landed = await repoLand.move(store, pending, io);
  assert.equal(landed.state, "landed");
  assert.equal(finished.actual, batchRes.made);

  // Delivery updates refs/swarm/main ONLY, never touching user HEAD or local-uncommitted.txt (even with into:'main')
  const delivered = await repoStore.deliver(store, { user, commit: landed.actual, previous: null, into: "main" });
  assert.equal(delivered.ref, "refs/swarm/main");
  assert.equal(delivered.advanced, false);
  assert.equal(delivered.reason, "checked_out");
  assert.equal(git(user, "rev-parse", "refs/swarm/main"), landed.actual);
  assert.equal(git(user, "rev-parse", "HEAD"), base, "user main HEAD must never move automatically");
  assert.equal(fs.readFileSync(path.join(user, "local-uncommitted.txt"), "utf8"), "hands off\n");

  // Revert T1 cleanly using its landed interval without touching T2
  const item1 = landed.groups[0][0];
  const reverted = await repoLand.undo(store, landed.actual, [{ landed_base: item1.landed_base, landed_commit: item1.landed_commit }]);
  assert.ok(reverted.commit);
  assert.ok(reverted.files.includes("a.txt"));
  assert.ok(!reverted.files.includes("b.txt"));

  // Crash recovery: re-running move() when made is already on trunk confirms 'landed' without re-moving
  const crashReplay = await repoLand.move(store, pending, io);
  assert.equal(crashReplay.state, "landed");
  // Competing trunk move makes a different unlanded candidate 'superseded' (never force-pushed)
  const staleMove = await repoLand.move(store, { ...pending, tip: base, made: h1, state: "moving" }, io);
  assert.equal(staleMove.state, "superseded");

  // Provenance: forged trailer without real landing interval is rejected by inLine()
  assert.equal(await repoProvenance.inLine(store.dir, landed.actual, base, hSecretDeleted), false);
});

// ============================================================================
// PART 4 — CH 25: COMMANDS, HTTP, MCP & SKILLS (commands.md)
// ============================================================================

test("Book Ch25 Commands: exact 19 error codes (HTTP status + CLI exit code) and single-definition registry invariants", () => {
  const expected = {
    usage: [400, 2], unknown: [404, 2], place: [400, 2], content: [422, 2],
    missing: [404, 3],
    auth: [401, 4], right: [403, 4], person: [403, 4],
    state: [409, 5], clash: [409, 5], again: [409, 5], maybe: [409, 5],
    large: [413, 6], much: [429, 6], full: [507, 6],
    away: [503, 7], time: [504, 7],
    old: [426, 8],
    broken: [500, 9]
  };
  assert.equal(Object.keys(errors).length, 19);
  for (const [code, [status, exit]] of Object.entries(expected)) {
    const p = problemOf(code, "test");
    assert.equal(statusCode(p), status, code + " HTTP status");
    assert.equal(exitCode(p), exit, code + " CLI exit code");
  }
  // Pagination & row limit bounds
  assert.equal(rowLimit(undefined), 50);
  assert.equal(rowLimit(500), 500);
  assert.throws(() => rowLimit(501), { error: "usage" });
});

test("Book Ch25 HTTP/CLI Parity: /healthz, /api/table, dry-run, idempotency (--once), batch (--together & $var), and GET read-only on port 5480", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {}, "user");
  person(hub, "ada", { zone: "core", role: "build" });
  const route = handler(hub);
  const server = http.createServer((req, res) => route(req, res, owner));
  server.listen(5480, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });

  const req = async (method, p, body) => {
    const res = await fetch("http://127.0.0.1:5480" + p, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, text, json };
  };

  // 1. /healthz leaks zero private metadata
  const hz = await req("GET", "/healthz");
  assert.equal(hz.status, 200);
  assert.doesNotMatch(hz.text, /core|ada|user|token/i);

  // 2. /api/table exposes every verb & read with valid right, say <= 90 chars, and examples
  const tbl = await req("GET", "/api/table");
  assert.equal(tbl.status, 200);
  const validRights = new Set(["see", "say", "work", "lead", "admin", "own"]);
  assert.ok(tbl.json.functions.length >= 100);
  for (const fn of tbl.json.functions) {
    assert.ok(validRights.has(fn.right), fn.name + " must have valid right: " + fn.right);
    assert.ok(typeof fn.say === "string" && fn.say.length <= 90, fn.name + " say > 90 chars");
    assert.ok(Array.isArray(fn.eg) && fn.eg.length >= 1, fn.name + " missing example");
  }

  // 3. Dry-run previews task.add without creating a task
  const beforeCount = hub.tables.task.all().length;
  const dryRes = await req("POST", "/do/task.add", {
    key: "dry-1", dry: true, args: { zone: "core", title: "Preview only", type: "build" }
  });
  assert.equal(dryRes.status, 200);
  assert.equal(hub.tables.task.all().length, beforeCount, "--dry must not persist writes");

  // 4. Idempotent --once key returns same result on replay, rejects changed args with 409 'again'
  const create1 = await req("POST", "/do/task.add", {
    key: "once-k1", args: { zone: "core", title: "Real task", type: "build" }
  });
  assert.equal(create1.status, 200);
  const createReplay = await req("POST", "/do/task.add", {
    key: "once-k1", args: { zone: "core", title: "Real task", type: "build" }
  });
  assert.equal(createReplay.status, 200);
  assert.equal(createReplay.json.id, create1.json.id);
  const createClash = await req("POST", "/do/task.add", {
    key: "once-k1", args: { zone: "core", title: "DIFFERENT task", type: "build" }
  });
  assert.equal(createClash.status, 409);
  assert.equal(createClash.json.error, "again");

  // 5. Batch POST /do with --together & $var substitution (no shell re-parsing!)
  const batchOk = await req("POST", "/do", {
    key: "batch-1", together: true, calls: [
      { as: "fix", do: "task.add", args: { zone: "core", title: "Handle --flag; rm -rf / safely", type: "fix" } },
      { do: "say", args: { zone: "core", text: "@ada look at $fix now", task: "$fix" } }
    ]
  });
  assert.equal(batchOk.status, 200);
  assert.equal(batchOk.json.rows.length, 2);
  const createdId = batchOk.json.rows[0].id;
  assert.match(createdId, /^(?:T\d+|core-\d+)$/);

  // Batch --together rolls back ALL commands when step 2 fails
  const countBeforeFail = hub.tables.task.all().length;
  const batchFail = await req("POST", "/do", {
    key: "batch-rollback", together: true, calls: [
      { as: "t", do: "task.add", args: { zone: "core", title: "Must rollback", type: "build" } },
      { do: "task.take", args: { id: "T999999" } }
    ]
  });
  assert.ok(batchFail.status >= 400);
  assert.equal(hub.tables.task.all().length, countBeforeFail, "--together must roll back earlier steps on failure");

  // Batch plan limits: >100 commands rejected; nested batch rejected
  const fns = tbl.json.functions;
  assert.throws(() => plan(fns, {
    key: "too-many", calls: Array.from({ length: 101 }, () => ({ do: "task.list", args: {} }))
  }), { error: "usage" });
  assert.throws(() => plan(fns, {
    key: "nested", calls: [{ do: "batch", args: {} }]
  }), { error: "usage" });

  // 6. GET never mutates state or marks unread mail as read
  const unreadBefore = hub.store.value("SELECT count(*) FROM unread WHERE reader='ada'");
  const getInbox = await req("GET", "/api/inbox");
  assert.equal(getInbox.status, 200);
  assert.equal(hub.store.value("SELECT count(*) FROM unread WHERE reader='ada'"), unreadBefore);

  // 7. Token budget formatter honors --room limit
  const bigRows = Array.from({ length: 120 }, (_, i) => ({
    id: "T" + (i + 1), type: "build", state: "ready", zone: "core",
    title: "Long descriptive task title number " + i + " explaining work details", at: hub.now()
  }));
  const listFn = { name: "task.list", kind: "read", row: r => [r.id, r.state, r.title] };
  const trimmed = format(listFn, { rows: bigRows, count: 120 }, { room: 200 });
  assert.ok(tokens(trimmed.text) <= 200, "response formatter must enforce --room token budget");
});

test("Book Ch25 MCP, Poll Detection, and Skills/Cohorts contracts", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  person(hub, "ben", { zone: "core", role: "build" });

  // 1. All 13 bundled Skills exist, <=90 lines, <=1200 tokens; all 11 role guides <=25 lines
  const bundled = skills();
  assert.equal(bundled.length, 13);
  const expectedSkills = [
    "swarm-context", "swarm-git", "swarm-message", "swarm-person", "swarm-plan",
    "swarm-resource", "swarm-script", "swarm-start", "swarm-task", "swarm-team",
    "swarm-trouble", "swarm-type", "swarm-verify"
  ];
  assert.deepEqual(bundled.map(s => s.name).toSorted(), expectedSkills);
  for (const { name } of bundled) {
    const text = guide(name);
    assert.ok(text.split("\n").length <= 90, name + " exceeds 90 lines");
    assert.ok(tokens(text) <= 1200, name + " exceeds 1200 tokens");
  }
  for (const roleFile of ["build.md", "common.md", "coord.md", "design.md", "docs.md", "fix.md", "lead.md", "plan.md", "reader.md", "research.md", "verify.md"]) {
    const text = fs.readFileSync(new URL("../guide/" + roleFile, import.meta.url), "utf8");
    assert.ok(text.split("\n").length <= 25, roleFile + " exceeds 25 lines");
  }

  // 2. Skill miss cohort formula q = 1 - rejected/total requires >=30 calls in BOTH opened and unopened groups
  const day = "2027-01-01";
  const sOpen = hub.tables.session.get("ben");
  person(hub, "cora", { zone: "core", role: "build" });
  const sClosed = hub.tables.session.get("cora");
  cohorts.openedSkills(hub, sOpen, ["swarm-task"]);
  for (let i = 0; i < 29; i++) {
    cohorts.skillCall(hub, sOpen, "task.show", day, null);
    cohorts.skillCall(hub, sClosed, "task.show", day, i < 5 ? "usage" : null);
  }
  const c29 = cohorts.comparison(hub, { skill: "swarm-task" }, ["zone=?"], ["core"]);
  assert.equal(c29.rows[0].ready, false, "below 30 calls per cohort must not display intervals");
  assert.equal(c29.rows[0].opened.value, null);

  // 30th call activates both Wilson intervals
  cohorts.skillCall(hub, sOpen, "task.show", day, null);
  cohorts.skillCall(hub, sClosed, "task.show", day, "usage");
  const c30 = cohorts.comparison(hub, { skill: "swarm-task" }, ["zone=?"], ["core"]);
  assert.equal(c30.rows[0].ready, true);
  assert.equal(c30.rows[0].opened.value, 1);
  assert.ok(Math.abs(c30.rows[0].unopened.value - 24 / 30) < 1e-6);

  // 3. Repeat poll detection triggers on 4th identical read within 10 minutes & suggests swarm wait
  const hist = new Map();
  const ans = { id: "T12", state: "doing", seq: 1 };
  assert.equal(repeatInfo(hist, "ben", "task.show", { id: "T12" }, ans, 1000), null);
  assert.equal(repeatInfo(hist, "ben", "task.show", { id: "T12" }, { ...ans, seq: 2 }, 2000), null);
  assert.equal(repeatInfo(hist, "ben", "task.show", { id: "T12" }, { ...ans, seq: 3 }, 3000), null);
  const rep = repeatInfo(hist, "ben", "task.show", { id: "T12" }, { ...ans, seq: 4 }, 4000);
  assert.equal(rep.count, 4);
  assert.equal(waitForRead("task.show", { id: "T12" }, ans), "swarm wait --for 'T12.state != \"doing\"'");

  // 4. MCP 10-tool budget check via real bridge (stateless 2026-07-28 revision)
  const sent = [];
  const functions = ["say", "ask", "answer", "inbox", "next", "task.show", "task.hand", "find", "read"].map(name => ({
    name, kind: name === "inbox" ? "read" : "verb", say: "Run " + name,
    schema: { type: "object", properties: { text: { type: "string" } } }
  }));
  const mcpSession = bridge({
    version: "0.2.0",
    async describe() { return { functions, task: "T12" }; },
    invoke: async () => "done",
    guides: () => [{ name: "swarm-start", description: "Start" }],
    guide: () => "guide",
    resource: () => "unread",
    watch: () => () => {}
  }, msg => sent.push(msg));
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
  await mcpSession.receive({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta } });
  const toolResp = sent.find(m => m.id === 1);
  assert.ok(toolResp?.result?.tools);
  assert.equal(toolResp.result.tools.length, 10, "MCP exposes exactly 9 common tools + swarm");
  assert.ok(tokens(JSON.stringify(toolResp.result.tools)) <= 1300, "MCP 10-tool schema <= 1300 tokens");
});

// ============================================================================
// PART 4 COMPLETENESS — BUDGETS, LEASE LAPSES, BORROWING, 2-FAMILY PROOF, BLAME
// ============================================================================

test("Book Ch22 Dispatch: budgets (10%/5% reserves & unknown price), lease-lapse giveBackLease, and resource borrowing", t => {
  // 1. Purse reserves: 10% kept for regular work, 0% for verify/repair/land/check or share; 5% daily reserve waived for lead & priority 0
  const taskCap = [{ id: "T1", limit: { dollars: 10, tokens: 1000, hours: 10 }, spent: { dollars: 0, tokens: 0, hours: 0 }, reserved: { dollars: 0, tokens: 0, hours: 0 } }];
  assert.equal(purse.fits(taskCap, { dollars: 9, tokens: 900, hours: 9 }, { what: "work" }), true);
  assert.equal(purse.fits(taskCap, { dollars: 9.01, tokens: 0, hours: 0 }, { what: "work" }), false, "10% reserve held for regular work");
  for (const exempt of ["verify", "repair", "land", "check"]) {
    assert.equal(purse.fits(taskCap, { dollars: 10, tokens: 1000, hours: 10 }, { what: exempt, paid: true }), true, exempt + " draws into 10% reserve");
  }
  const sharedCap = [{ share: true, limit: { dollars: 10 }, spent: { dollars: 0 }, reserved: { dollars: 0 } }];
  assert.equal(purse.fits(sharedCap, { dollars: 10 }, { what: "work" }), true, "shared budget has 0% reserve");

  const dailyCap = [{ daily: true, limit: { dollars: 20 }, spent: { dollars: 0 }, reserved: { dollars: 0 } }];
  assert.equal(purse.fits(dailyCap, { dollars: 19 }, { what: "work" }), true);
  assert.equal(purse.fits(dailyCap, { dollars: 19.01 }, { what: "work" }), false, "5% daily reserve held for normal work");
  assert.equal(purse.fits(dailyCap, { dollars: 20 }, { what: "lead" }), true, "lead bypasses 5% daily reserve");
  assert.equal(purse.fits(dailyCap, { dollars: 20 }, { what: "work", priority: 0 }), true, "priority-0 bypasses 5% daily reserve");

  // Unknown dollar price blocks paid work; unpaid check/run cannot spend dollars/tokens
  const unknownCap = [{ limit: { dollars: 50 }, unknown: { dollars: true }, spent: {}, reserved: {} }];
  assert.equal(purse.fits(unknownCap, { dollars: 0.01 }, { what: "work" }), false, "unknown price denies paid spend");
  assert.equal(purse.fits(taskCap, { dollars: 0.01, hours: 0.5 }, { what: "run", paid: false }), false, "unpaid run cannot spend dollars");
  assert.equal(purse.fits(taskCap, { dollars: 0, tokens: 0, hours: 1 }, { what: "run", paid: false }), true, "unpaid run still uses hours");

  // allot splits remaining room evenly across peers and clamps to [turn, 1.5*estimate]
  const split2 = purse.allot(dailyCap, { dollars: 10 }, { what: "work", peers: 2, turn: { dollars: 1 } });
  assert.ok(split2 && split2.dollars <= 9.5 + 1e-9 && split2.dollars >= 1);
  assert.equal(purse.allot(dailyCap, { dollars: 10 }, { what: "work", peers: 25, turn: { dollars: 1 } }), null, "returns null when peer share < turn");

  // 2. Resource borrowing (loan.mjs): closing hours, specificity @person > zone > *, private never borrows
  const at10 = new Date(2027, 0, 1, 10, 0, 0).getTime();
  const at22 = new Date(2027, 0, 1, 22, 0, 0).getTime();
  assert.ok(loanMod.closing("09:00-17:00", at10) > at10);
  assert.equal(loanMod.closing("09:00-17:00", at22), 0, "outside daytime share window");
  assert.ok(loanMod.closing("20:00-08:00", at22) > at22, "overnight share window wraps past midnight");
  assert.throws(() => loanMod.closing("bad-hours", at10), { code: "usage" });

  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const now = hub.now();
  const res = { id: "acc/shared-1", node: "remote-box", person: "bob" };
  hub.tables.share.add({ resource: res.id, whom: "*", most: { dollars: 10 }, by: "bob", at: now, until: now + 3_600_000 });
  hub.tables.share.add({ resource: res.id, whom: "core", most: { dollars: 20 }, by: "bob", at: now, until: now + 3_600_000 });
  hub.tables.share.add({ resource: res.id, whom: "@alice", most: { dollars: 30 }, by: "bob", at: now, until: now + 3_600_000 });
  assert.equal(loanMod.loan(hub, res, { person: "alice", zone: "core" })?.whom, "@alice", "@person wins over zone and *");
  assert.equal(loanMod.loan(hub, res, { person: "carol", zone: "core" })?.whom, "core", "zone wins over *");
  assert.equal(loanMod.loan(hub, res, { person: "carol", zone: "other" })?.whom, "*", "fallback to *");
  assert.equal(loanMod.loan(hub, res, { person: "alice", zone: "core", private: true }), undefined, "private work never borrows");
  assert.equal(loanMod.loan(hub, res, { person: "bob", zone: "core" }), undefined, "owner uses own resource directly");

  // 3. Lease lapse: giveBackLease returns a silenced remote node's doing task (+ pack sibling) to ready while keeping lease open
  const packId = "pack-lapse-1";
  const t1 = hub.modules.task.add(hub, { zone: "core", title: "Lapsed primary", pack: packId }, "user");
  const t2 = hub.modules.task.add(hub, { zone: "core", title: "Lapsed sibling", pack: packId }, "user");
  person(hub, "ben", { zone: "core", task: t1.id, state: "working", origin: "hub" });
  const epoch = [1, 1];
  hub.tables.task.set(t1.id, { state: "doing", owner: "ben", given: { work: epoch } });
  hub.tables.task.set(t2.id, { state: "doing", owner: "ben", given: { work: epoch } });
  const leaseId = "L-lapse-1";
  hub.tables.lease.add({
    id: leaseId, node: "remote-mac", what: "work", request: {}, digest: "d-lapse", takes: {},
    used: {}, person: "user", zone: "core", task: t1.id, session: "ben", epoch,
    state: "lapsed", ahead: 0, asked: now - 120_000, until: now - 60_000, ended: null
  });
  assert.equal(lapseMod.giveBackLease(hub, leaseId), true);
  assert.equal(hub.tables.task.get(t1.id).state, "ready", "lapsed primary task returned to ready");
  assert.equal(hub.tables.task.get(t1.id).owner, null);
  assert.equal(hub.tables.task.get(t2.id).state, "ready", "pack sibling returned together with primary");
  assert.equal(hub.tables.session.get("ben").task, null, "session task cleared after lease lapse");
  assert.equal(hub.tables.lease.get(leaseId).ended, null, "lease remains open until final settlement");
});

test("Book Ch12 Proof: 2-family verification (security/trial/open), conflict-of-interest, lead dispute & check.drop S110 guard", t => {
  const cond = { name: "review", by: "agent", must: true, digest: "d-sec" };
  const sheet = { conditions: [cond], pass: "must", wants: [] };
  const proof = { id: 1, round: 1, person: "owner", sheet, asked: [] };

  // 1. Security changes require 2 independent families excluding authorFamilies
  const secPolicy = { security: true, level: "open", authorFamilies: ["openai"], participants: ["coder"], lead: "owner", prior: 0.7 };
  assert.deepEqual(decideMod.requirements(cond, secPolicy), { agents: 2, families: 2 });
  assert.equal(decideMod.eligible({ by: "coder", how: "agent", family: "anthropic" }, secPolicy), false, "participant excluded");
  assert.equal(decideMod.eligible({ by: "v1", how: "agent", family: "openai" }, secPolicy), false, "author family excluded for security");
  assert.equal(decideMod.eligible({ by: "v1", how: "agent", family: "" }, secPolicy), false, "unknown family excluded for security");
  assert.equal(decideMod.eligible({ by: "v1", how: "agent", family: "anthropic" }, secPolicy), true);

  // One family passes -> still waiting for a 2nd independent family
  const vA = { name: "review", digest: "d-sec", by: "v1", how: "agent", family: "anthropic", result: "pass" };
  const vA2 = { name: "review", digest: "d-sec", by: "v2", how: "agent", family: "anthropic", result: "pass" };
  const vB = { name: "review", digest: "d-sec", by: "v3", how: "agent", family: "google", result: "pass" };
  const oneFam = decideMod.evaluate(proof, [vA, vA2], 1000, secPolicy);
  assert.equal(oneFam.state, "asking", "two agents from the same family cannot satisfy 2-family security rule");
  const twoFam = decideMod.evaluate(proof, [vA, vB], 1000, secPolicy);
  assert.equal(twoFam.state, "met", "two distinct non-author families satisfy security verification");

  // Single-family installation escalates security proof to a person
  const singleSec = { single: true, security: true, person: "owner", authorFamilies: ["openai"] };
  assert.deepEqual(decideMod.requirements(cond, singleSec), { agents: 0, families: 0, person: "owner" });
  assert.equal(decideMod.eligible({ by: "v1", how: "agent", family: "anthropic" }, singleSec), false);
  assert.equal(decideMod.evaluate(proof, [vA], 1000, singleSec).state, "person");
  assert.equal(decideMod.evaluate(proof, [{ name: "review", digest: "d-sec", by: "owner", how: "person", result: "pass" }], 1000, singleSec).state, "met");

  // Trial changes with 2-family disagreement remain undecided
  const trialPolicy = { trial: true, authorFamilies: ["openai"], prior: 0.7 };
  assert.deepEqual(decideMod.requirements(cond, trialPolicy), { agents: 2, families: 2 });
  const trialSplit = decideMod.evaluate(proof, [
    vA, { name: "review", digest: "d-sec", by: "v3", how: "agent", family: "google", result: "fail" }
  ], 1000, trialPolicy);
  assert.equal(trialSplit.state, "undecided");

  // Dispute with >=3 judges and passes > failures waits for lead arbitration
  const openPolicy = { level: "open", authorFamilies: ["openai"], lead: "owner", prior: 0.7 };
  const disputeVotes = [
    vA, vB, { name: "review", digest: "d-sec", by: "v4", how: "agent", family: "moonshot", result: "fail" }
  ];
  const waitLead = decideMod.evaluate(proof, disputeVotes, 1000, openPolicy);
  assert.equal(waitLead.state, "person", "dispute with passes > failures waits for lead");
  assert.equal(waitLead.answers.review.dispute, true);
  const resolved = decideMod.evaluate(proof, [...disputeVotes, { name: "review", digest: "d-sec", by: "owner", how: "person", result: "pass" }], 1000, openPolicy);
  assert.equal(resolved.state, "met");

  // 2. check.drop S110 guard: active check creator cannot retire their own check; another lead can with a reason
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const now = hub.now();
  const cid = hub.tables.checks.add({
    zone: "core", name: "unit", command: "npm test", read: "pass", env: "default", needs: { minutes: 1 },
    digest: "chk-1", state: "on", turn: "land", by: "ben", person: "user", created: now, changed: now
  });
  assert.throws(() => checkRegistry.drop(hub, { id: cid, why: "   " }, { name: "carol", person: "user" }), { code: "usage" });
  assert.throws(() => checkRegistry.drop(hub, { id: cid, why: "too noisy" }, { name: "ben", person: "user" }), { code: "right" }, "S110: author agent cannot drop active check");
  const dropped = checkRegistry.drop(hub, { id: cid, why: "replaced by faster suite" }, { name: "carol", person: "user" });
  assert.equal(dropped.id, cid);
  assert.equal(hub.tables.checks.get(cid).state, "off");
});

test("Book Ch24 Repo: batch-testing binary-search blame, post-landing diagnosis & auto-revert, and multi-interval undo", async t => {
  // 1. Batch selection (queue.choose): pack atomicity, oversize/protected holds, and red-trunk repair-only gate
  const items = [
    { task: "T1", zone: "core", repo: "main", trunk: "main", priority: 2, at: 1, before: true },
    { task: "T2", zone: "core", repo: "main", trunk: "main", priority: 1, at: 2, before: true, repair: true },
    { task: "T3", zone: "core", repo: "main", trunk: "main", priority: 2, at: 3, before: true, pack: "P1", packSize: 2 },
    { task: "T4", zone: "core", repo: "main", trunk: "main", priority: 2, at: 4, before: true, pack: "P1", packSize: 2 }
  ];
  const greenPick = repoQueue.choose(items, { repo: "main", zone: "core", trunk: "main", batch: 4, trunk_state: "green" });
  assert.equal(greenPick.groups.flat().map(i => i.task)[0], "T2", "higher priority selected first");
  assert.equal(greenPick.groups.flat().length, 4);
  const redPick = repoQueue.choose(items, { repo: "main", zone: "core", trunk: "main", batch: 4, trunk_state: "red" });
  assert.deepEqual(redPick.groups.flat().map(i => i.task), ["T2"], "red trunk admits only repair items");
  const protPick = repoQueue.choose(items, { repo: "main", zone: "core", trunk: "main", batch: 4, protected: true });
  assert.equal(protPick.held.length, 1);
  assert.equal(protPick.held[0].why, "protected", "protected trunk holds multi-item pack");

  // 2. Batch binary-search blame (queue.decide): single culprit, pair interaction conflict, and broken baseline
  const runBlame = (count, evalIndices) => {
    const answers = {};
    for (let guard = 0; guard < 20; guard++) {
      const step = repoQueue.decide(count, answers);
      if (step.action !== "check") return step;
      answers[step.key] = evalIndices(step.indices);
    }
    throw new Error("blame loop did not converge");
  };
  const single = runBlame(4, idx => idx.includes(2) ? { result: "unmet", failed: ["c1"], causes: { c1: "real" } } : { result: "met" });
  assert.deepEqual(single, { action: "split", culprit: 2 });
  const pair = runBlame(4, idx => idx.includes(1) && idx.includes(3) ? { result: "unmet", failed: ["c1"], causes: { c1: "real" } } : { result: "met" });
  assert.deepEqual(pair, { action: "split", culprit: 3, partner: 1 });
  const baseBroken = runBlame(3, () => ({ result: "unmet", failed: ["c1"], causes: { c1: "real" } }));
  assert.deepEqual(baseBroken, { action: "baseline" });

  // 3. Post-landing diagnosis & auto-revert (diagnosis.mjs): repeats(g), cheap-check policy, bisection & inverse check
  assert.equal(repoDiagnosis.repeats(1), 1);
  assert.equal(repoDiagnosis.repeats(0.5), 5, "ceil(ln(0.05)/ln(0.5)) = 5");
  assert.throws(() => repoDiagnosis.repeats(0));
  const check = { id: 7, state: "on", turn: "behind", digest: "chk-d", allowed: { digest: "app-d" }, needs: { minutes: 1, dollars: 0 }, paid: false };
  assert.throws(() => repoDiagnosis.policy({ ...check, paid: true }, { detection: 1, probes: 10 }), /approved, free behind check/);
  assert.throws(() => repoDiagnosis.policy(check, { detection: 0.5, probes: 4 }), /probe budget/);
  const cfg = repoDiagnosis.policy(check, { detection: 1, probes: 20, "auto-revert": true });
  const history = [
    { id: "L1", base: "c0", commit: "c1", verified: true },
    { id: "L2", base: "c1", commit: "c2", verified: true },
    { id: "L3", base: "c2", commit: "c3", verified: true },
    { id: "L4", base: "c3", commit: "c4", verified: true }
  ];
  let seqRun = 10;
  const runProbe = async commit => ({
    run: "R" + (++seqRun), commit, digest: check.digest, envd: "env-1",
    result: ["c3", "c4"].includes(commit) ? "fail" : "pass"
  });
  const good = { run: "R1", commit: "c0", digest: check.digest, envd: "env-1", result: "pass" };
  const bad = { run: "R2", commit: "c4", digest: check.digest, envd: "env-1", result: "fail" };
  const queued = await repoDiagnosis.diagnose({ check, history, good, bad, config: cfg }, {
    run: runProbe,
    inverse: async cand => ({ commit: "inv-" + cand.id }),
    queue: async cand => "T-REV-" + cand.id
  });
  assert.deepEqual(queued, { action: "queued", landing: "L3", task: "T-REV-L3" });
  const blockedUndo = await repoDiagnosis.diagnose({ check, history, good, bad, config: cfg }, {
    run: runProbe,
    inverse: async () => ({ conflict: ["a.js"] }),
    queue: async () => "never"
  });
  assert.equal(blockedUndo.action, "repair");

  // 4. Multi-interval undo on real Git repository: reverts two independent landed intervals cleanly in one commit
  const { user, store, base } = await fixture(t);
  const c1 = add(user, "f1.txt", "one\n", "add f1");
  const c2 = add(user, "f2.txt", "two\n", "add f2");
  const c3 = add(user, "f3.txt", "three\n", "add f3");
  await repoGit.git(store.dir, ["fetch", "-q", user, "HEAD:refs/heads/main"], { file: true });
  const rev = await repoLand.undo(store, c3, [
    { landed_base: base, landed_commit: c1, task: "T1" },
    { landed_base: c2, landed_commit: c3, task: "T3" }
  ]);
  assert.ok(rev.commit && !rev.conflict, "multi-interval undo succeeds cleanly");
  const treeFiles = git(store.dir, "ls-tree", "--name-only", rev.commit).split("\n");
  assert.ok(!treeFiles.includes("f1.txt") && treeFiles.includes("f2.txt") && !treeFiles.includes("f3.txt"),
    "reverted T1 and T3 while keeping untouched T2");
});
