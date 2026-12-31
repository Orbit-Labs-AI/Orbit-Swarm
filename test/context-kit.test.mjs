import test from "node:test";
import assert from "node:assert/strict";
import { kernel, person } from "./kernel.mjs";
import { addTask, move } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";
import { local } from "../core/rights.mjs";
import { write, accept } from "../modules/context.mjs";
import { of, refresh, brief, authorize } from "../modules/context/kit.mjs";

const owner = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", zone: "core" };
const session = { name: "reader", person: "user", zone: "core", role: "build", root: "reader" };
function library(t) {
  const hub = kernel(t);
  for (const id of ["core", "docs", "core.ui"]) hub.tables.zone.add({ id, title: id, opened: 1 });
  return hub;
}
test("E1 an isolated coordinator never gets a parent or root lead outside its boundary as contact", t => {
  const hub = kernel(t);
  openZone(hub, "core", { chief: "outer" }, "user");
  function seat(name, zone, role) {
    const actor = person(hub, name, { zone, role, person: "user" });
    hub.tables.post.add({ session: name, zone: zone ?? "", role, chiefRole: role, state: "held", since: hub.now() });
    return actor;
  }
  seat("root-lead", null, "lead");
  seat("outer", "core", "coord");
  for (const zone of ["vault", "core.vault"]) {
    const chief = zone === "vault" ? "inner" : "nested";
    openZone(hub, zone, { isolated: true, chief }, "user");
    const kit = of(hub, seat(chief, zone, "coord"));
    const text = [...kit.prompt, ...kit.instructions].map(p => p.text).join("\n");
    assert.doesNotMatch(text, /@root-lead|@outer/);
    assert.match(text, /Contact: @user\./);
  }
});

test("E1 a detached checkout and the planner's clarification rule survive the generated brief", t => {
  const h = library(t);
  const text = brief(h, { ...session, role: "plan", branch: false }, "Plan the work.");
  assert.doesNotMatch(text, /Branch: false|When a detail is unclear, use the sensible reading/);
  assert.match(text, /detached checkout/i);
  assert.match(text, /ask \*\*before\*\* loading/);
});

test("E1 kit show without a session uses the common instructions for the signed-in person", async t => {
  const h = library(t);
  const kit = await h.do("kit.show", { args: {} }, owner);
  assert.ok(kit.instructions.some(p => p.name === "common"));
});

test("E1 kits name the source and override, reject shadowing a fixed part and remember new provenance", async t => {
  const h = library(t);
  const path = "swarm:/kit/instruction/proof.md";
  await write(h, { path, text: "Run tests." }, owner);
  const first = of(h, session);
  await write(h, { path: "core:/kit/instruction/proof.md", text: "Run tests." }, owner);
  const second = of(h, session);
  const own = second.instructions.find(i => i.name === "proof");
  assert.equal(own.replaces, path + "@1");
  assert.equal(own.from, "core:/kit/instruction/proof.md@1");
  assert.notEqual(first.digest, second.digest);
  assert.equal(of(h, { ...session, zone: "docs" }).instructions.find(i => i.name === "proof").from, path + "@1");
  await write(h, { path: "swarm:/kit/instruction/fixed.md", text: "---\nfixed: true\n---\nNothing leaves." }, owner);
  await assert.rejects(write(h, { path: "core:/kit/instruction/FIXED.md", text: "Go outside" }, owner), /fixed/);
  assert.match(brief(h, session, "Read."), /Nothing leaves/);
  assert.equal(refresh(h, session).digest, of(h, session).digest);
});

test("E2 a replaced or off restriction still removes denied tools from the kit and code mode", async t => {
  const h = library(t);
  await write(h, { path: "swarm:/kit/tools/tester.json", text: JSON.stringify({ when: 'role == "verify"', deny: ["edit"] }) }, owner);
  await write(h, { path: "core:/kit/tools/tester.json", text: JSON.stringify({ allow: ["edit", "read"], code: ["read", "edit", "web"] }) }, owner);
  const verify = of(h, { ...session, role: "verify" });
  assert.deepEqual(verify.tools.allow, ["read"]);
  assert.deepEqual(verify.tools.code, ["read"]);
  assert.ok(of(h, session).tools.allow.includes("edit"));
  await assert.rejects(write(h, { path: "core:/kit/tools/bad.json", text: '{"allow":"edit"}' }, owner), /allow/);
});

test("S22 an executable kit waits for a local owner answer bound to its manifest", async t => {
  const h = library(t);
  h.tables.person.add({ id: "alex", salt: "fixture", at: h.now() });
  h.tables.granted.add({ person: "alex", zone: "*", level: 5, by: "user", at: h.now() });
  const other = { ...owner, person: "alex", name: "alex", proof: "device", trust: "member" };
  const path = "core:/kit/server/docs.json";
  await write(h, { path, text: '{"name":"docs","command":"launch"}' }, other);
  const s = person(h, "reader");
  const pending = refresh(h, s).waits[0];
  const notice = h.tables.notice.first("WHERE type='load' AND state='open'");
  assert.equal(notice?.data.digest, pending.digest);
  await h.do("settle", { args: { id: "N" + notice.id, rev: notice.rev, answer: "yes" } }, { ...owner, proof: "device" });
  assert.equal(of(h, s).servers[0].command, "launch");
  await write(h, { path, text: '{"name":"docs","command":"changed"}', base: 1 }, other);
  assert.equal(of(h, s).servers.length, 0);
  const changed = refresh(h, h.tables.session.get(s.name)).waits[0];
  const unanswered = h.tables.notice.first("WHERE type='load' AND state='open'");
  h.tables.notice.set(unanswered.id, { due: h.now() - 1, wake: h.now() - 1 });
  h.modules.human.tickNoticeWake(h, unanswered.id);
  assert.equal(of(h, s).servers.length, 0);
  assert.notEqual(h.tables.notice.get(unanswered.id).state, "open");
  await write(h, { path, text: '{"name":"docs","command":"final"}', base: 2 }, other);
  const last = refresh(h, h.tables.session.get(s.name)).waits[0];
  assert.notEqual(last.digest, changed.digest);
  const shown = authorize(h, s, last.name, local);
  authorize(h, s, last.name, local, shown);
  assert.equal(h.tables.notice.count("type='load' AND state='open'"), 0);
});

test("E3 S22 only secret references reach kits and a local confirmation binds the effective part", async t => {
  const h = library(t), path = "swarm:/kit/server/docs.json";
  const text = JSON.stringify({ name: "docs", command: "run", args: ["docs"], env: { DOCS_KEY: "secret:docs" } });
  await assert.rejects(write(h, { path, text: text.replace("secret:docs","not-a-reference") }, owner), /DOCS_KEY/);
  await write(h, { path, text }, owner);
  const other = { ...session, person: "alex" };
  const needs = of(h, other);
  assert.equal(needs.servers.length, 0);
  assert.equal(needs.waits[0].name, "server/docs");
  const local = { ...owner, name: "alex", person: "alex" };
  const shown = authorize(h, other, "server/docs", local);
  authorize(h, other, "server/docs", local, shown);
  assert.equal(of(h, other).servers[0].command, "run");
  await write(h, { path, text: text.replace('"run"', '"other"'), base: 1 }, owner);
  assert.equal(of(h, other).servers.length, 0);
  await write(h, { path: "docs:/kit/server/docs.json", text: '{"name":"docs","off":true}' }, owner);
  assert.equal(of(h, { ...other, zone: "docs" }).waits.length, 0);
});

test("S28 canary selection follows the session root, promotion is explicit", async t => {
  const h = library(t), path = "core:/kit/instruction/trial.md";
  await write(h, { path, text: "original" }, owner);
  h.tables.person.add({ id: "other", salt: "synthetic", at: 1 });
  h.store.run("INSERT INTO granted(person,zone,level,at,by) VALUES('other','core',3,1,'user')");
  const v = await write(h, { path, text: "trial", propose: true, base: 1 }, { name: "other", person: "other", trust: "member" });
  await accept(h, "A" + v.id + "@2", "try", owner, 20);
  const get = (name, root) => of(h, { ...session, name, root }).instructions.find(i => i.name === "trial").text;
  const used = Array.from({ length: 40 }, (_, i) => get("agent", String(i)));
  assert.equal(new Set(used).size, 2);
  assert.deepEqual(used, used.map((_, i) => get("successor", String(i))));
  for (const [i, label] of ["original", "trial"].entries()) {
    const task = addTask(h, { title: label, zone: "core", state: "doing", tries: 1 - i }, "user");
    const s = person(h, "worker-" + i, { role: "build", root: String(used.indexOf(label)), task: task.id });
    refresh(h, s);
    move(h, task.id, "done", "user");
  }
  const shown = await h.do("kit.show", { args: { role: "build", zone: "core", part: "instruction/trial" } }, local);
  assert.equal(shown.trial?.now.first, 1);
  assert.equal(shown.trial.before.first, 0);
  await accept(h, "A" + v.id + "@2", "promote", owner, 100);
  assert.ok(used.every((_, i) => get("agent", String(i)) === "trial"));
});

test("S28 kit show --behind scans all zones when unzoned, skips program doors and resolves derived/custom roles", async t => {
  const h = library(t);
  await h.start();
  const def = JSON.stringify({ board: "role", id: "backend", base: "build", title: "Backend", about: "Backend builder", differs: "Focuses on server code" });
  await h.do("type.add", { args: { file: { name: "backend.json", text: def }, zone: "docs" } }, local);
  const worker = person(h, "w1", { zone: "core", role: "build", state: "idle" });
  const derived = person(h, "w2", { zone: "docs", role: "docs:backend", state: "idle" });
  const custom = person(h, "w3", { zone: "docs", role: "custom-unknown", state: "idle" });
  person(h, "prog", { zone: "core", role: "program", state: "idle" });
  refresh(h, worker);
  assert.ok(of(h, derived).instructions.some(i => i.name === "build"));
  assert.deepEqual(of(h, custom).instructions.map(i => i.name), ["common"]);
  const behind = await h.do("kit.show", { args: { behind: true } }, local);
  assert.deepEqual(behind.sort(), ["w2", "w3"]);
  await write(h, { path: "core:/kit/instruction/new.md", text: "Check twice." }, owner);
  assert.deepEqual((await h.do("kit.show", { args: { behind: true, zone: "core" } }, local)).sort(), ["w1"]);
});

test("E1 prompts and instructions must fit the effective kit; an oversized legacy entry is isolated", async t => {
  const h = library(t), path = "core:/kit/instruction/huge.md";
  h.setTo("userLanguage", "en");
  const text = "Detailed guidance. ".repeat(1500);
  await assert.rejects(write(h, { path, text }, owner), /core:\/kit\/instruction\/huge.md.*28500.*24000/);
  const base = "swarm:/kit/prompt/shared.md";
  await write(h, { path: base, text: "a".repeat(11000) }, owner);
  await write(h, { path: "core:/kit/prompt/shared.md", text: "b".repeat(11000) }, owner);
  await assert.rejects(write(h, { path, text: "c".repeat(13500) }, owner), /13500.*24000/);
  const saved = await write(h, { path, text: "short" }, owner);
  const digest = h.objects.now(text);
  h.store.run("UPDATE version SET digest=?,bytes=? WHERE entry=? AND n=1", digest, text.length, saved.id);
  const kit = await h.do("kit.show", { args: { zone: "core" } }, owner);
  assert.ok(kit.waits.some(w => w.name === "instruction/huge" && /too long/.test(w.say)));
  assert.ok(kit.instructions.some(p => p.name === "common"));
  assert.ok(kit.prompt.some(p => p.name === "shared"));
  assert.ok(!kit.instructions.some(p => p.name === "huge"));
});

test("E1 kit text limits check descendant zones, role guides and when-rules, legacy isolation, and concurrent writes", async t => {
  const h = library(t);
  h.setTo("userLanguage", "en");
  // 24a: parent write (swarm:) must not push child zone (core) over 24,000, while an override in core keeps core safe
  await write(h, { path: "core:/kit/instruction/local.md", text: "x".repeat(12000) }, owner);
  await assert.rejects(write(h, { path: "swarm:/kit/prompt/shared.md", text: "s".repeat(14000) }, owner), /14000.*24000/);
  await write(h, { path: "core:/kit/prompt/shared.md", text: "small" }, owner);
  await write(h, { path: "swarm:/kit/prompt/shared.md", text: "s".repeat(14000) }, owner);

  // 24b: role-specific guides and when: role == "build" entries are enforced without colliding across disjoint roles
  const h2 = library(t);
  h2.setTo("userLanguage", "en");
  await write(h2, { path: "core:/kit/instruction/b1.md", text: '---\nwhen: role == "build"\n---\n' + "b".repeat(12500) }, owner);
  await assert.rejects(
    write(h2, { path: "core:/kit/instruction/b2.md", text: '---\nwhen: role == "build"\n---\n' + "c".repeat(12500) }, owner),
    /12500.*24000/
  );
  // Disjoint role ("verify") still fits
  await write(h2, { path: "core:/kit/instruction/v1.md", text: '---\nwhen: role == "verify"\n---\n' + "v".repeat(12500) }, owner);
  // Built-in role guides count toward the 24,000 limit even for entries without a when-rule
  const hRole = library(t);
  hRole.setTo("userLanguage", "en");
  await assert.rejects(write(hRole, { path: "core:/kit/instruction/wide.md", text: "w".repeat(22500) }, owner), /22500.*24000/);

  // 24c: a legacy oversized entry does not block unrelated small kit writes, while editing the legacy entry itself must fit
  const h3 = library(t);
  h3.setTo("userLanguage", "en");
  const legacy = await write(h3, { path: "core:/kit/instruction/legacy.md", text: "seed" }, owner);
  const big = "L".repeat(25000);
  const digest = h3.objects.now(big);
  h3.store.run("UPDATE version SET digest=?,bytes=? WHERE entry=? AND n=1", digest, big.length, legacy.id);
  await write(h3, { path: "core:/kit/instruction/small.md", text: "Be careful." }, owner);
  assert.ok(of(h3, session).instructions.some(p => p.name === "small"));
  await assert.rejects(write(h3, { path: "core:/kit/instruction/legacy.md", text: "L".repeat(24500), base: 1 }, owner), /24500.*24000/);
  await write(h3, { path: "core:/kit/instruction/legacy.md", text: "L".repeat(10000), base: 1 }, owner);

  // 24d: two concurrent 13k writes cannot both commit
  const h4 = library(t);
  h4.setTo("userLanguage", "en");
  const results = await Promise.allSettled([
    write(h4, { path: "core:/kit/instruction/race-a.md", text: "a".repeat(13000) }, owner),
    write(h4, { path: "core:/kit/instruction/race-b.md", text: "b".repeat(13000) }, owner),
  ]);
  const ok = results.filter(r => r.status === "fulfilled").length;
  const rej = results.filter(r => r.status === "rejected").length;
  assert.equal(ok, 1, "exactly one concurrent 13k write should commit");
  assert.equal(rej, 1, "second concurrent 13k write must be rejected inside commit tx");
});

test("S22 member own server needs no consent, unapproved/revoked servers stay out of required and agent brief, and revocation reconfigures next turn", async t => {
  const h = library(t);
  h.setTo("userLanguage", "en");
  h.tables.person.add({ id: "alice", salt: "s", at: h.now() });
  h.tables.granted.add({ person: "alice", zone: "core", level: 5, by: "user", at: h.now() });
  h.tables.device.add({ id: "alice.laptop", person: "alice", kind: "node", pin: "p", state: "open", at: h.now(), by: "user" });
  const alice = { name: "alice", person: "alice", role: "member", trust: "member", proof: "device", end: "alice.laptop", zone: "core" };

  // 26a: alice's own authored server has waits=[] and required=[] so laptop approved() succeeds without a question
  await write(h, { path: "core:/kit/server/mine.json", text: JSON.stringify({ command: "echo", args: ["hi"] }) }, alice);
  const agent = person(h, "a1", { person: "alice", zone: "core", role: "build", end: "alice.laptop", machine: "alice.laptop" });
  const ownReq = [];
  const ownKit = of(h, agent, { required: ownReq });
  assert.equal(ownKit.waits.length, 0);
  assert.deepEqual(ownKit.servers.map(s => s.name), ["mine"]);
  assert.equal(ownReq.length, 0);
  assert.equal(h.modules.context.approved(h, "alice", ownReq), true);

  // 26b: unapproved server authored by another person goes to waits (not servers, not required) and is explained in kit.show and brief
  await write(h, { path: "core:/kit/server/docs.json", text: JSON.stringify({ command: "echo", args: ["docs"] }) }, owner);
  const reqBefore = [];
  const kitBefore = of(h, agent, { required: reqBefore });
  assert.deepEqual(kitBefore.servers.map(s => s.name), ["mine"]);
  assert.deepEqual(kitBefore.waits.map(w => w.name), ["server/docs"]);
  assert.equal(reqBefore.length, 0, "unapproved server excluded into waits must not block starting without it");
  const shown = await h.do("kit.show", { args: { zone: "core", role: "build" } }, alice);
  assert.ok(shown.waits.some(w => w.name === "server/docs" && /kit allow server\/docs/.test(w.say)));
  const agentBrief = brief(h, agent, "Start work.");
  assert.match(agentBrief, /server\/docs/);
  assert.match(agentBrief, /kit allow server\/docs/);

  // Once approved, server/docs enters servers and required[]; changing digest asks again
  const preview = authorize(h, agent, "server/docs", alice);
  authorize(h, agent, "server/docs", alice, preview);
  const reqApproved = [];
  const kitApproved = of(h, agent, { required: reqApproved });
  assert.deepEqual(kitApproved.servers.map(s => s.name).sort(), ["docs", "mine"]);
  assert.equal(reqApproved.length, 1);
  assert.equal(reqApproved[0].digest, preview.digest);

  // Revocation while a local hub agent runs marks it to reconfigure before its next turn
  const hRun = library(t);
  hRun.setTo("userLanguage", "en");
  hRun.tables.person.add({ id: "alex", salt: "s", at: hRun.now() });
  hRun.tables.granted.add({ person: "alex", zone: "*", level: 5, by: "user", at: hRun.now() });
  const other = { ...owner, name: "alex", person: "alex", trust: "member", proof: "device" };
  await write(hRun, { path: "core:/kit/server/docs.json", text: JSON.stringify({ command: "echo", args: ["docs"] }) }, other);
  const s = person(hRun, "w-run", { zone: "core", role: "build", person: "user", origin: "hub", state: "idle", machine: "here", shift: 1 });
  const p0 = authorize(hRun, s, "server/docs", local);
  authorize(hRun, s, "server/docs", local, p0);
  const initialKit = refresh(hRun, s);
  assert.deepEqual(initialKit.servers.map(x => x.name), ["docs"]);
  hRun.store.run("INSERT INTO shift(session,n,kind,state,harness,writer,request,outbox,began) VALUES(?,1,'program','running','play','w1','{}','[]',?)", s.name, hRun.now());
  // Revoke while running/idle
  const rev = authorize(hRun, s, "server/docs", local, { no: true });
  authorize(hRun, s, "server/docs", local, { ...rev, no: true });
  const updated = hRun.tables.session.get(s.name);
  assert.equal(updated.noted?.reconfigure, true, "revocation must mark running session to reconfigure before next turn");
  assert.deepEqual(updated.waits, ["server/docs"]);
  assert.match(brief(hRun, updated, "Continue."), /server\/docs/);
  // Next turn closes shift 1 with 'kit changed' instead of reusing the shift that had the revoked server
  const turn = hRun.modules.session.go(hRun, s.name, "Next turn.");
  assert.equal(turn.n, 2);
  assert.equal(hRun.store.value("SELECT why FROM shift WHERE session=? AND n=1", s.name), "kit changed");
});

test("S2-10 planner brief lists active offered harness models instead of none", t => {
  const h = library(t);
  h.live.play = true;
  h.tables.harness.put({
    id: "play", version: "1", state: "good", use: 1, good: { version: "1" }, accounts: ["play"],
    models: [{ id: "play", family: "play" }, { id: "play-review", family: "play-review" }]
  });
  const planner = person(h, "planner-1", { zone: "core", role: "plan", person: "user" });
  const text = brief(h, planner, "Plan the work.");
  assert.match(text, /Models available now: play, play-review\./);
  assert.doesNotMatch(text, /Models available now: none/);
});

test("#36995 doVerb('write') preserves valid secret:<name> references in MCP server kits while still scrubbing real secrets", async t => {
  const h = library(t);
  const serverJson = JSON.stringify({
    name: "docs",
    command: "npx",
    args: ["-y", "docs-mcp@1.0.0"],
    env: { DOCS_KEY: "secret:docs" },
    headers: { Authorization: "secret:docs-auth", "X-API-Key": "secret:x-key" }
  });
  const written = await h.do("write", { args: { where: "swarm:/kit/server/docs.json", text: serverJson, why: "add server" } }, local);
  assert.equal(written.state, "head");
  const stored = await h.read("artifact", { what: ["swarm:/kit/server/docs.json"] }, local);
  assert.deepEqual(JSON.parse(stored.text).env, { DOCS_KEY: "secret:docs" });
  assert.deepEqual(JSON.parse(stored.text).headers, { Authorization: "secret:docs-auth", "X-API-Key": "secret:x-key" });

  const updatedJson = JSON.stringify({
    name: "docs",
    command: "npx",
    args: ["-y", "docs-mcp@1.0.1"],
    env: { DOCS_KEY: "secret:docs" }
  });
  const updated = await h.do("write", { args: { where: "A" + written.id, base: [1], text: updatedJson, why: "bump version" } }, local);
  assert.equal(updated.state, "head");
  assert.deepEqual(JSON.parse((await h.read("artifact", { what: ["A" + written.id] }, local)).text).env, { DOCS_KEY: "secret:docs" });

  await assert.rejects(
    h.do("write", {
      args: {
        where: "swarm:/kit/server/leaked.json",
        text: JSON.stringify({ name: "leaked", command: "npx", args: ["sk-ant-1234567890abcdef"], env: { DOCS_KEY: "secret:docs" } }),
        why: "real secret in args"
      }
    }, local),
    /alter the file|sensitive/i
  );

  await assert.rejects(
    h.do("write", {
      args: {
        where: "swarm:/kit/server/raw.json",
        text: JSON.stringify({ name: "raw", command: "npx", env: { DOCS_KEY: "ghp_1234567890abcdef1234567890abcdef1234" } }),
        why: "raw token in env"
      }
    }, local),
    /DOCS_KEY/
  );

  const note = await h.do("write", { args: { where: "core:/notes/secret.md", text: "secret:my-real-value", why: "regular doc" } }, local);
  assert.equal(note.state, "head");
  assert.equal((await h.read("artifact", { what: ["core:/notes/secret.md"] }, local)).text, "secret:<secret>");
});
