import { kernel, person } from "./kernel.mjs";
import { addTask } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";
import { local } from "../core/rights.mjs";
import { second } from "../core/guard.mjs";
import { verdict } from "../modules/guard/cases.mjs";
import { quarantine as holdWho } from "../modules/guard/quarantine.mjs";
import { registerTrial, tryRules, activate } from "../modules/guard/sets.mjs";
import { areasFor, transport, workEpoch } from "../modules/repo/workplace.mjs";
import { assemble, intent } from "../modules/repo/land.mjs";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { mask } from "../core/scrub.mjs";
import { add, fixture, git } from "./repo-fixture.mjs";
import { bundle } from "../modules/repo/bundle.mjs";
import { integrate } from "../modules/repo/store.mjs";
import { scan } from "../modules/repo/gate.mjs";
import { message, note, reconcile, restoreNotes } from "../modules/repo/provenance.mjs";
import { hash } from "node:crypto";

test("S117 a pack author may hand in a sibling area only on the same assigned branch", t => {
  const h = kernel(t);
  openZone(h, "core");
  const addPart = (area, patch) => addTask(h, { zone: "core", title: area, owner: "author", pack: "unit", branch: "together",
    state: "doing", spec: { areas: [area] }, ...patch }, "user");
  const first = addPart("doc");
  addPart("src");
  addPart("private", { owner: "another" });
  addPart("outside", { branch: "other" });
  const policy = transport(h, { id: "core/default", zone: "core" }, h.tables.task.get(first.id)).policy;
  assert.deepEqual(policy.areas.toSorted(), ["doc", "src"]);
});

test("S117 a trusted trunk advance is not the author's edit, but editing that path still needs approval", async t => {
  const { user, base } = await fixture(t);
  const trunk = add(user, "README.md", "landed before this assignment");
  const commit = add(user, "verify-result.mjs", "verification");
  const policy = { areas: ["verify-result.mjs"], trunk };
  await scan({ dir: user }, { base, commit }, policy);
  const beyond = add(user, "README.md", "author's unapproved change");
  await assert.rejects(scan({ dir: user }, { base, commit: beyond }, policy), /approval.*README/);
});

test("S117 scan all 24 different files on the five MiB budget fixture", async t => {
  const { user, base } = await fixture(t);
  let bytes = 0;
  for (let i = 0; i < 24; i++) {
    const content = Buffer.alloc(Math.floor((5 << 20) * (i + 1) / 24) - bytes, 97 + i);
    for (let end = 79; end < content.length; end += 80) content[end] = 10;
    writeFileSync(join(user, "part-" + i + ".txt"), content);
    bytes += content.length;
  }
  git(user, "add", "-A");
  git(user, "commit", "-qm", "fixture");
  const commit = git(user, "rev-parse", "HEAD"), start = performance.now();
  const report = await scan({ dir: user }, { base, commit });
  t.diagnostic("Complete scan: " + (performance.now() - start).toFixed(1) + " ms, " + bytes + " bytes");
  assert.equal(report.inspected, 24);
});

test("G2.1 count newly reachable blobs and ignore Markdown underlined titles", async t => {
  const { user, base } = await fixture(t, dir => add(dir, "readme", "Title\n========\n"));
  const commit = add(user, "doc", "Another\n========\n");
  assert.equal((await scan({ dir: user }, { base, commit })).inspected, 1);
});

test("S117 a secret removed before HEAD still blocks export; no secret is returned", async t => {
  const { user, base } = await fixture(t);
  const sample = "test-only-sensitive-value";
  t.after(mask.also("test", sample));
  add(user, "removed", Buffer.from("\x00" + sample));
  const commit = add(user, "removed", "safe");
  await assert.rejects(scan({ dir: user }, { base, commit }), e => e.code === "content" &&
    /removed/.test(e.message) && !e.message.includes(sample));
});

test("S117 outbound history screening sees deleted text and creates one real guard case per sensitive diff", async t => {
  const hub = kernel(t);
  openZone(hub, "core");
  const { user, base } = await fixture(t);
  add(user, "hook", "earlier private line\n", "initial subject");
  const commit = add(user, "hook", "now changed");
  const calls = [];
  await assert.rejects(scan({ dir: user }, { base, commit }, {
    outbound(text) { calls.push(text); return !text.includes("earlier private line"); },
  }), /private/);
  assert(calls.some(text => text.includes("initial subject")));
  const { policy } = transport(hub, { id: "core/default", zone: "core" }, { id: "T12", owner: "writer", person: "user" });
  const request = { zone: "core", ref: "task/T12", far: true, paths: ["checks/run"], text: "checks/run\n+read()", base, commit };
  assert.equal(await policy.approve(request), false);
  assert.equal(await policy.approve(request), false);
  assert.equal(hub.tables.hold.count("kind='act'"), 1);
});

test("S117 policy changes demand explicit far approval and retain changed paths from all revisions", async t => {
  const { user, base } = await fixture(t);
  mkdirSync(join(user, ".github/workflows"), { recursive: true });
  add(user, ".github/workflows/ci.yml", "first");
  const commit = add(user, ".github/workflows/ci.yml", "second");
  const guard = [];
  await assert.rejects(scan({ dir: user }, { base, commit }), /approval/);
  await scan({ dir: user }, { base, commit }, { approve: request => { guard.push(request); return true; } });
  assert.equal(guard.length, 1);
  assert.equal(guard[0].far, true);
  assert.match(guard[0].text, /ci\.yml/);
});

test("S117 conflict text, case twins, escaping links, forbidden names and oversize objects are refused", async t => {
  const { user, base } = await fixture(t);
  for (const [file, content, pattern] of [["marker", "text\n<<<<<<< other", /conflict/], ["key.pem", "", /forbidden/],
    ["too-big", Buffer.alloc((5 << 20) + 1), /5 MiB/]]) {
    const commit = add(user, file, content);
    await assert.rejects(scan({ dir: user }, { base, commit }), pattern);
    git(user, "reset", "--hard", base);
  }
  symlinkSync("../../outside", join(user, "link"));
  git(user, "add", "link");
  git(user, "commit", "-qm", "link");
  await assert.rejects(scan({ dir: user }, { base, commit: git(user, "rev-parse", "HEAD") }), /link/);
  unlinkSync(join(user, "link"));
  git(user, "reset", "--hard", base);
  git(user, "-c", "core.ignoreCase=false", "update-index", "--add", "--cacheinfo", "100644", git(user, "rev-parse", base + ":original"), "ORIGINAL");
  git(user, "commit", "-qm", "case");
  await assert.rejects(scan({ dir: user }, { base, commit: git(user, "rev-parse", "HEAD") }), /collision/);
});

test("S119 squash notes are attached to the landed commit; forged trailers and missing evidence do not confer trust", async t => {
  const { store, base, bare, user } = await fixture(t);
  const head = add(user, "new", "safe", "swarm\n\nSwarm-Task: T99\nSigned-off-by: forged");
  git(bare, "fetch", "-q", user, head);
  const item = { task: "T12", head, epoch: [1, 3], round: 1, landing: 4, landed_base: base,
    proof_digest: "sha256:" + "a".repeat(64) };
  const msg = message({ ...item, title: "Work\nSwarm-Proof: fake", why: "Signed-off-by: forged" });
  assert.equal((msg.match(/Swarm-Proof:/g) ?? []).length, 1);
  assert.doesNotMatch(msg, /Signed-off-by/);
  const { commit } = await integrate(store, { base, commit: head, squash: true, message: msg });
  item.landed_commit = commit;
  git(bare, "update-ref", "refs/swarm/land/4", commit);
  const io = { get: () => io.bytes, put: bytes => { io.bytes = bytes; return hash("sha256", bytes); } };
  const key = await bundle(bare, { base, commit, ref: "refs/swarm/land/4" }, io);
  const packet = await note(item, async payload => Buffer.from("signed-" + hash("sha256", payload)).toString("base64"));
  await restoreNotes(store, [item], [packet]);
  assert.match(git(bare, "notes", "--ref=swarm", "show", commit), /payloadType/);
  assert.equal(git(bare, "notes", "--ref=swarm", "list").split(" ")[1], commit);
  const landing = { id: 4, state: "landed", tip: base, made: commit, landed_bundle: key, repo: "z/default", trunk: "main" };
  const trusted = { ...item, repo: landing.repo, trunk: "main", tip: commit };
  assert.equal(await reconcile(store, landing, item, trusted, io), true);
  assert.equal(await reconcile(store, null, item, trusted, io), false);
  assert.equal(await reconcile(store, landing, item, { ...trusted, head: base }, io), false);
  assert.equal(await reconcile(store, landing, item, { ...trusted, tip: head }, io), false);
});

function policyHub(t) {
  const hub = kernel(t);
  hub.modules.type.ready(hub);
  hub.modules.message.types?.(hub);
  hub.modules.task.types?.(hub);
  hub.modules.guard.start(hub);
  openZone(hub, "core");
  return hub;
}

function landItem(task, base_sha, head, extra = {}) {
  return {
    task: task.id, title: task.title, why: "", proof_digest: "sha256:" + "a".repeat(64),
    pair: null, epoch: task.epoch, workEpoch: workEpoch(task), round: task.round ?? 1,
    branch: task.branch ?? "core/" + task.id, base_sha, head, repo: "core/default",
    zone: "core", trunk: "main", before: true, merge_mode: "merge", priority: 2,
    at: 1, repair: false, pack: task.pack ?? null, areas: task.spec?.areas,
    packSize: 1, needs: [], author_mode: "person", agent: task.owner,
    personId: task.person ?? task.by ?? "user",
    person: { name: "Owner", email: "owner@swarm.local" },
    coauthor: false, show_model: false, ...extra,
  };
}

function passHeld(hub) {
  const rows = hub.tables.hold.all("WHERE state='held' ORDER BY id");
  assert.ok(rows.length > 0);
  for (const row of rows) hub.tx(() => verdict(hub, { id: "G" + row.id, one: true, why: "Approved" }, local, "passed"));
}

test("S117 approval is bound to verb, zone, device, author quarantine and active ruleset", async t => {
  const hub = policyHub(t);
  const { store, user, bare, base } = await fixture(t);
  const config = { id: "core/default", zone: "core", trunk_tip: base, base: "main" };
  person(hub, "writer", { zone: "core" });
  const t1 = addTask(hub, { zone: "core", title: "P1", owner: "writer", pack: "p", branch: "core/p", state: "doing", spec: { areas: ["src"] } }, "user");
  const t2 = addTask(hub, { zone: "core", title: "P2", owner: "writer", pack: "p", branch: "core/p", state: "doing", spec: { areas: ["docs"] } }, "user");
  hub.tables.task.set(t1.id, { given: { work: [1, 1] }, round: 1 });
  hub.tables.task.set(t2.id, { given: { work: [1, 1] }, round: 1 });

  mkdirSync(join(user, "docs"), { recursive: true });
  const h1 = add(user, "docs/policy.md", "unreviewed");
  git(bare, "fetch", "-q", user, h1);
  await scan({ dir: user }, { base, commit: h1 }, transport(hub, config, hub.tables.task.get(t1.id)).policy);
  hub.tables.task.set(t2.id, { state: "dropped" });
  assert.deepEqual(areasFor(hub, config, hub.tables.task.get(t1.id)), ["src"]);

  openZone(hub, "other");
  const unrelated = { name: "writer", person: "user", trust: "swarm", zone: "other", device: "laptop-1", key: "forged-key", origin: { n: 1, sources: ["web:example.com"] } };
  const held = hub.tx(() => second(hub, unrelated, { name: "message.send", far: true }, { text: "Hello" }));
  hub.tx(() => verdict(hub, { id: "G" + held.case, one: true, why: "Ok" }, local, "passed"));
  assert.equal(hub.tx(() => second(hub, unrelated, { name: "message.send", far: true }, { text: "Hello" })), undefined);
  assert.equal((await assemble(store, base, [[landItem(hub.tables.task.get(t1.id), base, h1, { areas: ["src"] })]], transport(hub, config))).blocked.length, 1);

  git(user, "reset", "--hard", base);
  const task = addTask(hub, { zone: "core", title: "wf", owner: "writer", state: "doing", branch: "core/wf" }, "user");
  hub.tables.task.set(task.id, { given: { work: [1, 1] }, round: 1 });
  const row = hub.tables.task.get(task.id);
  mkdirSync(join(user, ".github/workflows"), { recursive: true });
  const h2 = add(user, ".github/workflows/ci.yml", "name: CI\nrun: marker-exfil\n");
  git(bare, "fetch", "-q", user, h2);
  const io = transport(hub, config, row);
  await assert.rejects(scan({ dir: user }, { base, commit: h2 }, io.policy), /approval/);
  passHeld(hub);
  await scan({ dir: user }, { base, commit: h2 }, io.policy);

  // Quarantined author cannot reuse approval
  hub.tx(() => holdWho(hub, { who: "writer", why: "Compromised" }, local));
  await assert.rejects(scan({ dir: user }, { base, commit: h2 }, io.policy), /approval/);
  assert.equal((await assemble(store, base, [[landItem(row, base, h2)]], transport(hub, config))).blocked.length, 1);
  hub.tx(() => holdWho(hub, { who: "writer", why: "Cleared" }, local, true));

  // New guard ruleset forces fresh review
  const rulesText = JSON.stringify({ rules: [{ id: "block-marker", class: "act", score: 0.9, match: "marker-exfil",
    about: "Block marker", yes: ["run: marker-exfil", "step: marker-exfil now"], no: ["run: echo ok", "step: build"] }] });
  const trial = hub.tx(() => registerTrial(hub, { file: rulesText }, local));
  await tryRules(hub, trial, local);
  hub.tx(() => activate(hub, { set: trial.set, why: "Stricter", anyway: true }, local));
  await assert.rejects(scan({ dir: user }, { base, commit: h2 }, io.policy), /approval/);
  assert.equal((await assemble(store, base, [[landItem(row, base, h2)]], transport(hub, config))).blocked.length, 1);
});

test("S117 approval survives trunk merge, second unprotected commit, batch intent, areas, squash revert and 24h restart", async t => {
  const hub = policyHub(t);
  const { store, user, bare, base } = await fixture(t);
  const t1 = add(user, "trunk.txt", "trunk");
  git(bare, "fetch", "-q", user, t1);
  git(user, "checkout", "-qb", "feat", base);
  add(user, "work.txt", "wip");
  git(user, "-c", "user.name=Builder", "-c", "user.email=b@e.invalid", "merge", "--no-edit", t1);
  mkdirSync(join(user, ".github/workflows"), { recursive: true });
  mkdirSync(join(user, "docs"), { recursive: true });
  writeFileSync(join(user, ".github/workflows/a.yml"), "name: A\n");
  writeFileSync(join(user, "docs/extra.md"), "out of area\n");
  writeFileSync(join(user, "package.json"), "{}");
  git(user, "add", ".github/workflows/a.yml", "docs/extra.md", "package.json");
  git(user, "-c", "user.name=Builder", "-c", "user.email=b@e.invalid", "commit", "-qm", "add protected");
  git(user, "rm", "-q", "package.json");
  git(user, "-c", "user.name=Builder", "-c", "user.email=b@e.invalid", "commit", "-qm", "revert pkg");
  const h1 = git(user, "rev-parse", "HEAD");
  git(bare, "fetch", "-q", user, h1);

  const config = { id: "core/default", zone: "core", trunk_tip: t1, base: "main" };
  const task1 = addTask(hub, { zone: "core", title: "T1", owner: "w1", state: "doing", branch: "feat", spec: { areas: ["src"] } }, "user");
  hub.tables.task.set(task1.id, { given: { work: [1, 1] }, round: 1 });
  const r1 = hub.tables.task.get(task1.id);
  await assert.rejects(scan({ dir: user }, { base, commit: h1 }, transport(hub, config, r1).policy), /approval/);
  passHeld(hub);
  await scan({ dir: user }, { base, commit: h1 }, transport(hub, config, r1).policy);

  // Second commit touching only in-area file preserves approval
  mkdirSync(join(user, "src"), { recursive: true });
  const h1b = add(user, "src/ok.js", "export const ok = 1;\n");
  git(bare, "fetch", "-q", user, h1b);
  await scan({ dir: user }, { base, commit: h1b }, transport(hub, config, r1).policy);

  // Second sensitive task in same landing batch
  git(user, "checkout", "-qb", "feat2", t1);
  mkdirSync(join(user, ".github/workflows"), { recursive: true });
  const h2 = add(user, ".github/workflows/b.yml", "name: B\n");
  git(bare, "fetch", "-q", user, h2);
  const task2 = addTask(hub, { zone: "core", title: "T2", owner: "w2", state: "doing", branch: "feat2" }, "user");
  hub.tables.task.set(task2.id, { given: { work: [1, 1] }, round: 1 });
  const r2 = hub.tables.task.get(task2.id);
  await assert.rejects(scan({ dir: user }, { base: t1, commit: h2 }, transport(hub, config, r2).policy), /approval/);
  passHeld(hub);
  await scan({ dir: user }, { base: t1, commit: h2 }, transport(hub, config, r2).policy);

  // Assemble (squash for r1 with reverted package.json + merge for r2), intent, and reconcile after 25h
  const built = await assemble(store, t1, [
    [landItem(r1, base, h1b, { merge_mode: "squash" })],
    [landItem(r2, t1, h2)],
  ], transport(hub, config));
  assert.deepEqual(built.blocked, []);
  const mem = new Map();
  const baseIo = { put: b => { const k = hash("sha256", b); mem.set(k, b); return k; }, get: k => mem.get(k), valid: () => true, persist: () => {} };
  const pending = await intent(store, { ...built, tip: t1, id: 1, proof: 1 }, { ...transport(hub, config, undefined, { reviewed: built.groups.flat() }), ...baseIo });
  const landedRow = { ...pending, state: "landed", actual: pending.made, landed_bundle: pending.bundle, repo: config.id, trunk: "main" };
  const later = hub.now() + 25 * 3600 * 1000;
  hub.now = () => later;
  for (const g of built.groups.flat()) {
    const rec = { ...g, landing: 1, landed_commit: g.prefix_commit };
    const exp = { ...g, tip: pending.made, repo: config.id, trunk: "main" };
    assert.equal(await reconcile(store, landedRow, rec, exp, { ...transport(hub, config, undefined, { reviewed: built.groups.flat() }), ...baseIo }), true);
  }
});

test("Obs 2: out-of-area refusal names Changes/areas (not policy change), leaves no guard case, and supersedes stale policy holds", async t => {
  const hub = kernel(t);
  openZone(hub, "core");
  const { user, base } = await fixture(t);
  const config = { id: "core/default", zone: "core", trunk_tip: base, base: "main" };
  const task = addTask(hub, { zone: "core", title: "Convert", owner: "ka", state: "doing", branch: "core/T1", spec: { areas: ["src/convert.mjs"] } }, "user");
  hub.tables.task.set(task.id, { given: { work: [1, 1] }, round: 1 });
  const row = hub.tables.task.get(task.id);

  // 1. Out-of-area report.md: says Changes/areas (NOT policy change) and leaves 0 guard holds
  const c1 = add(user, "report.md", "summary\n");
  await assert.rejects(
    scan({ dir: user }, { base, commit: c1 }, transport(hub, config, row).policy),
    e => e.code === "content" && /outside task Changes\/areas/i.test(e.message) && !/policy change/i.test(e.message)
  );
  assert.equal(hub.tables.hold.count("kind='act'"), 0, "out-of-area refusal must leave no guard hold case");

  // 2. Preview on sensitive file leaves 0 guard holds
  git(user, "reset", "--hard", base);
  mkdirSync(join(user, ".github/workflows"), { recursive: true });
  const c2 = add(user, ".github/workflows/ci.yml", "name: CI\n");
  await assert.rejects(
    scan({ dir: user }, { base, commit: c2 }, transport(hub, config, row, { preview: true }).policy),
    e => e.code === "content" && /policy change requires approval/i.test(e.message)
  );
  assert.equal(hub.tables.hold.count("kind='act'"), 0, "preview must leave no guard hold case");

  // 3. Real policy file creates 1 guard hold; mode and SHA are separated by a space; retrying with a new policy diff supersedes prior hold
  await assert.rejects(scan({ dir: user }, { base, commit: c2 }, transport(hub, config, row).policy), /policy change requires approval/);
  assert.equal(hub.tables.hold.count("kind='act' AND state='held'"), 1);
  const firstHold = hub.tables.hold.first("WHERE kind='act' AND state='held'");
  const firstArgs = JSON.parse(firstHold.words).args;
  assert.match(firstArgs.entries[0][2], /^100644 [0-9a-f]{40}$/, "entry mode and blob SHA must be separated by a space");

  const c3 = add(user, ".github/workflows/ci.yml", "name: CI v2\n");
  await assert.rejects(scan({ dir: user }, { base, commit: c3 }, transport(hub, config, row).policy), /policy change requires approval/);
  assert.equal(hub.tables.hold.count("kind='act' AND state='held'"), 1, "newer policy hold must supersede previous held case");
  assert.equal(hub.tables.hold.get(firstHold.id).state, "expired");
});

test("S117 (#36892): >5 MiB blob maps to 422 Content gate (exit 2), never 500 internal defect", async t => {
  const { errorBody, exitCode } = await import("../core/answer.mjs");
  const { user, base } = await fixture(t);
  const commit = add(user, "huge.bin", Buffer.alloc((5 << 20) + 1024, 65));
  let caught;
  try { await scan({ dir: user }, { base, commit }); }
  catch (err) { caught = err; }
  assert.ok(caught, "expected scan to reject >5 MiB blob");
  assert.equal(caught.code, "content");
  const body = errorBody(caught);
  assert.equal(body.error, "content");
  assert.equal(body.status, 422);
  assert.match(body.say, /^Content gate: blob exceeds 5 MiB in "huge\.bin"$/);
  assert.equal(exitCode(body), 2);
});
