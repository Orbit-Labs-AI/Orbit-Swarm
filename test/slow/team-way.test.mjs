import "../home.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { CODE } from "../../core/paths.mjs";
import { playground } from "../../surface/harbour.mjs";
import { kernel } from "../kernel.mjs";
import { local } from "../../core/rights.mjs";

const run = promisify(execFile);

let world, swarm;
async function cli(args, { door } = {}) {
  const env = door ? { ...world.env, SWARM_DOOR: door } : world.env;
  return (await run(process.execPath, [join(CODE, "bin/swarm"), ...args], { cwd: world.dir, env, timeout: 9000 })).stdout.trim();
}
const as = (name, ...args) => cli(args, { door: join(world.agents, name, ".door/socket") });
async function waitFor(fn, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 60));
  }
  assert.fail("timed out waiting for condition");
}
async function story(name, steps) {
  const dir = join(world.agents, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "story.json"), JSON.stringify(steps));
}

before(async () => {
  world = await playground();
  swarm = world.swarm;
  await swarm("set", "startGap", "0");
});
after(() => world?.stop());

test("D1b M1: agent adopt synchronously refuses an isolated external conversation without creating a public session", async () => {
  await swarm("zone", "open", "iso", "Public Root");
  await swarm("zone", "open", "iso.staff", "Staff Secret", "--isolated");
  const dir = join(world.agents, "iso-sec");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "play.jsonl"), JSON.stringify({ at: Date.now(), who: "agent", text: "SECRET_42", turn: 1 }) + "\n");
  await swarm("enter", "--zone", "iso.staff", "--role", "build", "--name", "iso-sec", "--harness", "play", "--talk", "iso-sec");
  await swarm("agent", "leave", "@iso-sec", "iso.staff/build", "done", "--now");
  await assert.rejects(
    swarm("agent", "adopt", "play", "iso-sec", "--zone", "iso"),
    e => e.code !== 0 && /isolation|another session/i.test(e.stderr + e.stdout)
  );
  const { rows: sessions } = JSON.parse(await swarm("agent", "list", "--zone", "iso", "--all", "--json"));
  assert.equal(sessions.filter(s => s.zone === "iso").length, 0);
});

test("D4 P23 M1: agent start enforces narrowed zone --most for both helpers and owner starts, and hides private cap details", async () => {
  await swarm("zone", "open", "cap", "Cap", "--most", "1");
  await swarm("zone", "open", "cap.ui", "UI", "--most", "9");
  await swarm("zone", "open", "cap.ui.forms", "Forms");
  await story("w1", [{ wait: true }]);
  await story("h1", [{ wait: true }]);
  await story("w2", [{ wait: true }]);
  await swarm("agent", "start", "Work 1", "--zone", "cap.ui", "--role", "build", "--harness", "play", "--model", "play", "--name", "w1");
  await waitFor(() => existsSync(join(world.agents, "w1", ".door", "socket")));
  await assert.rejects(
    as("w1", "agent", "start", "Helper over cap", "--zone", "cap.ui", "--role", "research", "--harness", "play", "--model", "play", "--name", "h1"),
    e => e.code !== 0 && /No additional member/i.test(e.stderr + e.stdout)
  );
  await assert.rejects(
    swarm("agent", "start", "Owner over cap", "--zone", "cap.ui.forms", "--role", "build", "--harness", "play", "--model", "play", "--name", "w2"),
    e => e.code !== 0 && /cap has 1 of 1 agents/i.test(e.stderr + e.stdout)
  );
  const zones = JSON.parse(await swarm("zone", "list", "cap", "--json"));
  assert.equal(zones.find(z => z.id === "cap").all.agents, 1);

  // Hidden isolated subzone fills cap: member with work cannot tell cap is filled by hidden zone
  await swarm("zone", "open", "hid", "Hid", "--most", "2");
  await swarm("zone", "open", "hid.secret", "Hidden", "--isolated");
  const hdir = join(world.agents, "sec1");
  await mkdir(hdir, { recursive: true });
  await writeFile(join(hdir, "play.jsonl"), JSON.stringify({ at: Date.now(), who: "agent", text: "sec", turn: 1 }) + "\n");
  await swarm("enter", "--zone", "hid.secret", "--role", "build", "--name", "sec1", "--harness", "play", "--talk", "sec1");
  await story("vis1", [{ wait: true }]);
  await swarm("agent", "start", "Vis 1", "--zone", "hid", "--role", "build", "--harness", "play", "--model", "play", "--name", "vis1");
  await waitFor(() => existsSync(join(world.agents, "vis1", ".door", "socket")));
  await assert.rejects(
    as("vis1", "agent", "start", "Vis 2", "--zone", "hid", "--role", "research", "--harness", "play", "--model", "play", "--name", "vis2"),
    e => e.code !== 0 && /No additional member/i.test(e.stderr + e.stdout) && !/2 of 2|hid\.secret/i.test(e.stderr + e.stdout)
  );
});

test("M1: reserved child zone names return the exact same error as hidden occupied subzones, and human member cap refusal hides secret zones", async t => {
  const h = kernel(t);
  await h.do("zone.open", { words: ["core", "Core"], options: { most: 1 } }, local);
  await h.do("zone.open", { words: ["core.secret", "Hidden"], options: { isolated: true } }, local);
  const at = h.now();
  h.tables.person.add({ id: "reader", salt: "s", at });
  h.tables.granted.add({ person: "reader", zone: "core", level: 3, by: "user", at });
  const reader = { name: "reader", person: "reader", trust: "member", proof: "device" };
  let hiddenErr, reservedErr;
  try { await h.do("zone.open", { words: ["core.secret", "Try"] }, reader); } catch (e) { hiddenErr = e; }
  try { await h.do("zone.open", { words: ["core.all", "Try"] }, reader); } catch (e) { reservedErr = e; }
  assert.ok(hiddenErr && reservedErr);
  assert.equal(reservedErr.code, hiddenErr.code);
  assert.equal(reservedErr.message, hiddenErr.message);
  assert.deepEqual(reservedErr.next, hiddenErr.next);
  for (const w of ["admin", "root", "me", "here", "lead", "user"]) {
    await assert.rejects(h.do("zone.open", { words: ["core." + w, "Try"] }, reader),
      e => e.code === hiddenErr.code && e.message === hiddenErr.message);
  }
  // Fill core cap via hidden core.secret; human member reader must get generic cap message without leaking count
  h.tables.session.add({ name: "sec-w", role: "build", zone: "core.secret", state: "idle", since: at, boundary: "core.secret" });
  h.store.run("INSERT INTO post(session,zone,role,state,since,\"by\") VALUES ('sec-w','core.secret','build','held',?,'user')", at);
  await assert.rejects(
    h.do("agent.start", { words: ["Task"], options: { zone: "core", role: "build" } }, reader),
    e => e.code === "much" && /No additional member/.test(e.message) && !/1 of 1|core\.secret/.test(e.message)
  );
});


test("D1#3 D1#4: --with refuses distinct Git repos and non-isolated last-post leave reopens door on rejoin/go", async () => {
  await swarm("zone", "open", "mv1", "Move 1");
  await swarm("zone", "open", "mv2", "Move 2");
  await swarm("zone", "open", "mv3", "Move 3");
  const r1 = join(world.dir, "repo-a"), r2 = join(world.dir, "repo-b");
  for (const r of [r1, r2]) {
    await mkdir(r, { recursive: true });
    await run("git", ["-C", r, "init", "-qb", "main"]);
    await run("git", ["-C", r, "config", "user.name", "T"]);
    await run("git", ["-C", r, "config", "user.email", "t@example.invalid"]);
    await writeFile(join(r, "f.txt"), r + "\n");
    await run("git", ["-C", r, "add", "."]);
    await run("git", ["-C", r, "commit", "-qm", "init"]);
  }
  await swarm("repo", "set", "mv1", "--path", r1, "--base", "main");
  await swarm("repo", "set", "mv2", "--path", r1, "--base", "main");
  await swarm("repo", "set", "mv3", "--path", r2, "--base", "main");

  await story("b1a", [{ say: "turn 1" }, { say: "turn 2" }, { wait: true }]);
  await swarm("agent", "start", "Work mv1", "--zone", "mv1", "--role", "build", "--harness", "play", "--model", "play", "--name", "b1a");
  await waitFor(() => existsSync(join(world.agents, "b1a", ".door", "socket")));

  // D1#3: --with across distinct Git repos (different store_id) must fail; same repo succeeds
  const tDiff = JSON.parse(await swarm("task", "add", "Diff repo task", "--zone", "mv1", "--type", "build", "--json")).id;
  await as("b1a", "task", "take", tDiff);
  await assert.rejects(
    swarm("agent", "move", "@b1a", "mv3/build", "diff repo", "--from", "mv1/build", "--with", tDiff),
    e => e.code !== 0 && /same repository/i.test(e.stderr + e.stdout)
  );
  await swarm("agent", "move", "@b1a", "mv2/build", "same repo", "--from", "mv1/build", "--with", tDiff);
  assert.equal(JSON.parse(await swarm("task", "show", tDiff, "--json")).zone, "mv2");

  // D1#4: leave last non-isolated post -> rejoin + go -> door works (never 503 away forever)
  await story("b1d", [{ say: "turn 1" }, { say: "turn 2" }, { wait: true }]);
  await swarm("agent", "start", "Idle mv2", "--zone", "mv2", "--role", "build", "--harness", "play", "--model", "play", "--name", "b1d");
  await waitFor(async () => JSON.parse(await swarm("agent", "show", "b1d", "--json")).state === "idle");
  await swarm("agent", "leave", "@b1d", "mv2/build", "done", "--now");
  await waitFor(() => !existsSync(join(world.agents, "b1d", ".door", "socket")));
  await swarm("agent", "join", "@b1d", "mv2/build", "reassigned");
  await waitFor(() => existsSync(join(world.agents, "b1d", ".door", "socket")));
  assert.equal(JSON.parse(await as("b1d", "me", "--json")).name, "b1d");
  await swarm("agent", "go", "b1d", "--say", "after rejoin");
  await waitFor(async () => JSON.parse(await swarm("agent", "show", "b1d", "--json")).turns >= 2);
  await waitFor(() => existsSync(join(world.agents, "b1d", ".door", "socket")));
  assert.equal(JSON.parse(await as("b1d", "me", "--json")).name, "b1d");
});

test("D2#1 D3#1 D3#2: role move refreshes kit and brief before next turn; multi-post verify kit denies edit without phantom post; multi-post task take works in second subzone", async () => {
  const { readFile } = await import("node:fs/promises");
  await swarm("zone", "open", "mp", "MP");
  await swarm("zone", "open", "mp.parser", "Parser");
  await swarm("zone", "open", "mp.auto1", "Auto1");
  await swarm("write", "mp:/kit/instruction/vinst.md", "--text", "---\nwhen: role == \"verify\"\n---\nVERIFY-ONLY-RULE", "vinst");
  await swarm("write", "mp.parser:/kit/tools/pvdeny.json", "--text", JSON.stringify({ name: "pvdeny", when: 'role == "verify"', deny: ["edit"], must: true }), "pvdeny");

  // D2#1a: same-home role change emits kit.changed, updates brief.md, and runs turn 2 in a new shift with updated instructions
  await story("a4", [{ say: "t1" }, { say: "t2" }, { wait: true }]);
  await swarm("agent", "start", "Work a4", "--zone", "mp", "--role", "build", "--harness", "play", "--model", "play", "--name", "a4");
  await waitFor(async () => JSON.parse(await swarm("agent", "show", "a4", "--json")).state === "idle");
  const brief1 = await readFile(join(world.agents, "a4", "brief.md"), "utf8");
  assert.match(brief1, /You are build/);
  assert.doesNotMatch(brief1, /VERIFY-ONLY-RULE/);
  await swarm("agent", "move", "@a4", "mp/verify", "switch to verify", "--from", "mp/build");
  const histAfterMove = JSON.parse(await swarm("agent", "show", "a4", "--json")).history;
  assert.ok(histAfterMove.filter(e => e.kind === "kit.changed").length >= 2);
  const brief2 = await readFile(join(world.agents, "a4", "brief.md"), "utf8");
  assert.match(brief2, /You are verify/);
  assert.match(brief2, /VERIFY-ONLY-RULE/);
  await swarm("agent", "go", "a4", "--say", "turn 2");
  await waitFor(async () => JSON.parse(await swarm("agent", "show", "a4", "--json")).shift >= 2);
  await waitFor(async () => JSON.parse(await swarm("agent", "show", "a4", "--json")).turns >= 2);

  // D2#1b: tool restrictions are enforced before turn 2 (play rejects unenforceable deny:[edit] instead of reusing shift 1)
  await story("a5", [{ say: "t1" }, { say: "t2" }]);
  await swarm("agent", "start", "Work a5", "--zone", "mp.parser", "--role", "build", "--harness", "play", "--model", "play", "--name", "a5");
  await waitFor(async () => JSON.parse(await swarm("agent", "show", "a5", "--json")).state === "idle");
  await swarm("agent", "move", "@a5", "mp.parser/verify", "switch to verify", "--from", "mp.parser/build");
  await swarm("agent", "go", "a5", "--say", "turn 2");
  await waitFor(async () => JSON.parse(await swarm("agent", "show", "a5", "--json")).shift >= 2);
  await waitFor(async () => JSON.parse(await swarm("agent", "show", "a5", "--json")).history.some(h => h.kind === "hub.fault" && /deny tools \(edit\)/.test(h.text)));

  // D3#1 + D3#2: multi-post ada (mp/build + mp.parser/verify + mp.auto1/build)
  await story("ada3", [{ wait: true }]);
  await story("ben3", [{ wait: true }]);
  await swarm("agent", "start", "Ada 3", "--zone", "mp", "--role", "build", "--harness", "play", "--model", "play", "--name", "ada3");
  await swarm("agent", "start", "Ben 3", "--zone", "mp.parser", "--role", "build", "--harness", "play", "--model", "play", "--name", "ben3");
  await waitFor(() => existsSync(join(world.agents, "ada3", ".door", "socket")) && existsSync(join(world.agents, "ben3", ".door", "socket")));
  await swarm("agent", "join", "@ada3", "mp.parser/verify", "verify parser", "--ends", "2h");
  await swarm("agent", "join", "@ada3", "mp.auto1/build", "build auto1");

  // Explicit --zone/--role override denies edit and has no phantom mp.parser/build post
  const kitOverride = JSON.parse(await swarm("kit", "show", "ada3", "--zone", "mp.parser", "--role", "verify", "--json"));
  assert.ok(kitOverride.tools.deny.includes("edit") && !kitOverride.tools.allow.includes("edit"));
  assert.ok(!kitOverride.posts.includes("mp.parser/build"));

  // D3#2: multi-post ada3 takes ready build task in second held subzone mp.auto1
  const tAuto = JSON.parse(await swarm("task", "add", "Auto1 build", "--zone", "mp.auto1", "--type", "build", "--json")).id;
  await as("ada3", "task", "take", tAuto);
  const kitDoing = JSON.parse(await swarm("kit", "show", "ada3", "--json"));
  assert.ok(kitDoing.tools.allow.includes("edit") && !kitDoing.tools.deny.includes("edit"));
  await as("ada3", "task", "hand", tAuto, "done auto1");

  // Live verification in mp.parser denies edit without phantom post
  const tP = JSON.parse(await swarm("task", "add", "Parser task", "--zone", "mp.parser", "--type", "build", "--json")).id;
  await as("ben3", "task", "take", tP);
  await as("ben3", "task", "hand", tP, "parser done");
  await as("ada3", "task", "take", tP);
  const kitVerify = JSON.parse(await swarm("kit", "show", "ada3", "--json"));
  assert.ok(kitVerify.tools.deny.includes("edit") && !kitVerify.tools.allow.includes("edit"));
  assert.ok(!kitVerify.posts.includes("mp.parser/build"));
});

test("D1#1 D1#2 S120#1: cross-home move returns place+next, cross-home start --after @ada races two keys cleanly and sets root immediately", async t => {
  const { paired } = await import("../paired.mjs");
  const { a, b, sync } = await paired(t);
  a.live.play = true;
  b.live.play = true;
  const pred = "ada-x-" + process.pid;
  await a.do("agent.start", { args: { text: "Work core", zone: "core", role: "build", harness: "play", model: "play", name: pred } }, local);
  await sync(a, b);
  a.reactions.settle();
  b.reactions.settle();
  await sync(a, b);
  await sync(b, a);

  // D1#2: cross-home move from A (source) preserves error code 'place' and next command
  await assert.rejects(
    a.do("agent.move", { words: ["@" + pred, "pzone/docs", "cross home"] }, local),
    e => (e.code === "place" || e.error === "place") && new RegExp("agent start.*--after @" + pred).test(e.next?.[0] ?? "")
  );

  // D1#1 + S120#1: cross-home start --after @pred racing two keys from B -> exactly one wins, root=pred immediately, repeat key w/ diff args fails
  const [r1, r2] = await Promise.allSettled([
    b.do("agent.start", { words: ["Heir 1"], options: { zone: "pzone", role: "docs", harness: "play", model: "play", name: pred + "-2", after: "@" + pred }, key: "succ-k1" }, local),
    b.do("agent.start", { words: ["Heir 2"], options: { zone: "pzone", role: "docs", harness: "play", model: "play", name: pred + "-3", after: "@" + pred }, key: "succ-k2" }, local)
  ]);
  assert.notEqual(r1.status === "fulfilled", r2.status === "fulfilled", `expected 1 winner: r1=${r1.status}(${r1.reason?.message}) r2=${r2.status}(${r2.reason?.message})`);
  const winner = r1.status === "fulfilled" ? r1.value.name : r2.value.name;
  const winKey = r1.status === "fulfilled" ? "succ-k1" : "succ-k2";
  await sync(b, a);
  await sync(a, b);
  a.reactions.settle();
  b.reactions.settle();
  await sync(b, a);
  await sync(a, b);
  assert.equal(b.tables.session.get(winner).root, pred);
  assert.equal(a.tables.session.get(pred).state, "closed");
  assert.equal(a.tables.session.get(pred).after, winner);
  const heldA = a.read("posts", { agent: pred, lineage: true }, local).filter(p => p.state === "held");
  const heldB = b.read("posts", { agent: pred, lineage: true }, local).filter(p => p.state === "held");
  assert.deepEqual([...new Set([...heldA, ...heldB].map(p => p.session))], [winner]);
  await assert.rejects(
    b.do("agent.start", { words: ["Different text"], options: { zone: "pzone", role: "build", harness: "play", model: "play", name: pred + "-diff", after: pred }, key: winKey }, local),
    e => e.code === "again" || e.code === "clash" || /another call|different/i.test(e.message)
  );
  // Ensure spawned play shifts on paired hubs stop before test exits
  await Promise.all([a.close(), b.close()]);
});

test("D4#2 S124#1 P18#1: parent --goal inherits to zone list and kit show; zone shape --apply --dry previews over HTTP; chapter close --base writes ground instruction", async () => {
  await swarm("zone", "open", "g1", "G1", "--goal", "Core Goal Alpha");
  await swarm("zone", "open", "g1.ui", "UI");
  await swarm("zone", "open", "g1.ui.forms", "Forms");

  // D4#2: parent --goal inherited by descendants in zone list (full & scoped) and kit show
  const zl1 = JSON.parse(await swarm("zone", "list", "--json"));
  for (const id of ["g1", "g1.ui", "g1.ui.forms"]) {
    assert.equal(zl1.find(z => z.id === id)?.goal, "Core Goal Alpha", id + " inherits goal in zone list");
  }
  const zlScoped = JSON.parse(await swarm("zone", "list", "g1.ui.forms", "--json"));
  assert.equal(zlScoped.find(z => z.id === "g1.ui.forms")?.goal, "Core Goal Alpha");
  const kitForms = JSON.parse(await swarm("kit", "show", "--zone", "g1.ui.forms", "--role", "build", "--json"));
  assert.ok(JSON.stringify(kitForms).includes("Core Goal Alpha"), "kit show inherits parent goal");

  await swarm("zone", "set", "g1.ui", "--goal", "UI Goal Beta");
  const zl2 = JSON.parse(await swarm("zone", "list", "--json"));
  assert.equal(zl2.find(z => z.id === "g1")?.goal, "Core Goal Alpha");
  assert.equal(zl2.find(z => z.id === "g1.ui")?.goal, "UI Goal Beta");
  assert.equal(zl2.find(z => z.id === "g1.ui.forms")?.goal, "UI Goal Beta");

  // S124#1: zone shape --apply --under target --dry succeeds via real CLI/HTTP and writes nothing
  await swarm("zone", "shape", "g1", "--to", "g1:shape.json");
  await swarm("zone", "open", "gtarget", "Target");
  const dryApply = JSON.parse(await swarm("zone", "shape", "g1", "--to", "g1:shape.json", "--apply", "--under", "gtarget", "--dry", "--json"));
  assert.equal(dryApply.dry, true);
  assert.equal(dryApply.ok, true);
  assert.deepEqual(dryApply.plan.map(p => p.id), ["gtarget.g1", "gtarget.g1.ui", "gtarget.g1.ui.forms"]);
  const beforeApply = JSON.parse(await swarm("zone", "list", "gtarget", "--json"));
  assert.deepEqual(beforeApply.map(z => z.id), ["gtarget"], "--dry creates no zones");
  const realApply = JSON.parse(await swarm("zone", "shape", "g1", "--to", "g1:shape.json", "--apply", "--under", "gtarget", "--json"));
  assert.deepEqual(realApply.created, ["gtarget.g1", "gtarget.g1.ui", "gtarget.g1.ui.forms"]);

  // P18#1: chapter close --base writes /kit/instruction/ground.md (never on --dry) and updates cleanly on next chapter
  const ground1 = join(world.dir, "ground-alpha.md");
  const ground2 = join(world.dir, "ground-beta.md");
  await writeFile(ground1, "# Ground rules\nRule alpha.\n");
  await writeFile(ground2, "# Ground rules\nRule beta.\n");
  const dryClose = JSON.parse(await swarm("chapter", "close", "Alpha", "--zone", "g1", "--base", ground1, "--dry", "--json"));
  assert.equal(dryClose.dry, true);
  const kitDry = JSON.parse(await swarm("kit", "show", "--zone", "g1", "--role", "build", "--json"));
  assert.ok(!JSON.stringify(kitDry).includes("Rule alpha."), "--dry must not write ground instruction");

  await swarm("chapter", "close", "Alpha", "--zone", "g1", "--base", ground1);
  await waitFor(async () => {
    const ch = JSON.parse(await swarm("chapter", "list", "--json")).find(c => c.name === "Alpha");
    return ch?.state === "closed";
  });
  const kitAlpha = JSON.parse(await swarm("kit", "show", "--zone", "g1", "--role", "build", "--json"));
  assert.ok(kitAlpha.instructions.some(i => i.slot === "instruction/ground" && i.text.includes("Rule alpha.")),
    "chapter close --base writes ground instruction into kit");

  await swarm("chapter", "close", "Beta", "--zone", "g1", "--base", ground2);
  await waitFor(async () => {
    const ch = JSON.parse(await swarm("chapter", "list", "--json")).find(c => c.name === "Beta");
    return ch?.state === "closed";
  });
  const kitBeta = JSON.parse(await swarm("kit", "show", "--zone", "g1", "--role", "build", "--json"));
  assert.ok(kitBeta.instructions.some(i => i.slot === "instruction/ground" && i.text.includes("Rule beta.")),
    "subsequent chapter close --base updates ground instruction cleanly to head");
});

test("S122#1 S123#1 S25#1 S25#2: enter --role coord sets chief; leaderless ask coalesces non-isolated & isolated notices; silent coord clears acting while working at +15m and auto-replaces at +40m", async () => {
  // S122#1: swarm enter --zone ent --role coord sets zone.chief immediately
  await swarm("zone", "open", "ent", "EnterCoord");
  const entDir = join(world.agents, "ent-c");
  await mkdir(entDir, { recursive: true });
  await writeFile(join(entDir, "play.jsonl"), JSON.stringify({ at: Date.now(), who: "agent", text: "coord ready", turn: 1 }) + "\n");
  await swarm("enter", "--zone", "ent", "--role", "coord", "--name", "ent-c", "--harness", "play", "--talk", "ent-c");
  const entRow = JSON.parse(await swarm("zone", "list", "ent", "--json")).find(z => z.id === "ent");
  assert.equal(entRow?.chief, "ent-c");

  // S123#1: leaderless non-isolated ask @ll creates coalesced human notice (separate from isolated ll.staff) and delivers worker questions to owner
  await swarm("zone", "open", "ll", "Leaderless");
  await swarm("zone", "open", "ll.staff", "StaffIso", "--isolated");
  await story("llw1", [{ wait: true }]);
  await swarm("agent", "start", "Worker LL", "--zone", "ll", "--role", "build", "--harness", "play", "--model", "play", "--name", "llw1");
  await waitFor(() => existsSync(join(world.agents, "llw1", ".door", "socket")));
  const isoDir = join(world.agents, "lliw1");
  await mkdir(isoDir, { recursive: true });
  await writeFile(join(isoDir, "play.jsonl"), JSON.stringify({ at: Date.now(), who: "agent", text: "iso ready", turn: 1 }) + "\n");
  await swarm("enter", "--zone", "ll.staff", "--role", "build", "--name", "lliw1", "--harness", "play", "--talk", "lliw1");

  // Before any @lead has ever existed, non-isolated leaderless mail skips the gone-lead notice while isolated boundary still notifies
  await as("lliw1", "ask", "@ll.staff Iso escalation", "--zone", "ll.staff");
  const beforeLeadRaw = JSON.parse(await swarm("notice", "list", "--json"));
  const beforeLead = Array.isArray(beforeLeadRaw) ? beforeLeadRaw : beforeLeadRaw.rows ?? [];
  assert.equal(beforeLead.filter(n => n.source === "leaderless/*").length, 0);
  assert.equal(beforeLead.filter(n => n.source === "leaderless/ll.staff").length, 1, "isolated boundary gets its own separate human notice");

  // Once a @lead has existed and departed, non-isolated escalations coalesce into one leaderless/* notice
  await story("ll-lead-0", [{ wait: true }]);
  await swarm("agent", "start", "Prior Lead", "--role", "lead", "--harness", "play", "--model", "play", "--name", "ll-lead-0");
  await swarm("agent", "close", "ll-lead-0", "--why", "departed");
  await waitFor(async () => JSON.parse(await swarm("agent", "show", "ll-lead-0", "--json")).state === "closed");

  await swarm("ask", "@ll Leaderless Q from owner", "--zone", "ll");
  const a1 = JSON.parse(await as("llw1", "ask", "@ll Agent escalation 1", "--zone", "ll", "--json"));
  const a2 = JSON.parse(await as("llw1", "ask", "@ll Agent escalation 2", "--zone", "ll", "--json"));
  assert.equal(a1.readers, 1);
  assert.equal(a2.readers, 1);

  const rawNotices = JSON.parse(await swarm("notice", "list", "--json"));
  const notices = Array.isArray(rawNotices) ? rawNotices : rawNotices.rows ?? [];
  const pubNotices = notices.filter(n => n.source === "leaderless/*");
  const isoNotices = notices.filter(n => n.source === "leaderless/ll.staff");
  assert.equal(pubNotices.length, 1, "non-isolated escalations coalesce into one notice");
  assert.ok(pubNotices[0].count >= 3, "coalesced count tracks all non-isolated escalations");
  assert.equal(isoNotices.length, 1, "isolated boundary gets its own separate human notice");
  assert.equal(isoNotices[0].zone, "ll.staff");

  // Starting @lead settles the non-isolated leaderless notice while keeping isolated notice open
  await story("ll-lead", [{ wait: true }]);
  await swarm("agent", "start", "Swarm Lead", "--role", "lead", "--harness", "play", "--model", "play", "--name", "ll-lead");
  const rawAfterLead = JSON.parse(await swarm("notice", "list", "--json"));
  const afterLead = Array.isArray(rawAfterLead) ? rawAfterLead : rawAfterLead.rows ?? [];
  assert.equal(afterLead.filter(n => n.source === "leaderless/*").length, 0, "@lead return settles non-isolated leaderless notice");
  assert.equal(afterLead.filter(n => n.source === "leaderless/ll.staff").length, 1, "isolated notice stays open until isolated coord joins");

  // Free up earlier play sessions and wait for their doors/shifts to finish releasing
  const toClose = JSON.parse(await swarm("agent", "list", "--json")).rows
    .filter(a => a.harness === "play" && a.origin === "hub" && a.state !== "closed")
    .map(a => a.name);
  for (const name of toClose) await swarm("agent", "close", name, "--why", "test cleanup");
  await waitFor(async () => JSON.parse(await swarm("agent", "list", "--json")).rows.every(a => a.origin !== "hub" || a.state === "closed"));

  // S25#2 & S25#1: silent coord -> +11m parent stands in -> +15m return clears acting while working -> +40m auto-replaces coord
  await swarm("zone", "open", "s25", "S25");
  await swarm("zone", "open", "s25.sub", "S25 Sub");
  await swarm("task", "add", "Open sub task 1", "--zone", "s25.sub");
  await swarm("task", "add", "Open sub task 2", "--zone", "s25.sub");
  for (const n of ["s25-p", "s25-c"]) await story(n, [{ wait: true }, { wait: true }, { wait: true }]);
  await swarm("agent", "start", "S25 Parent", "--zone", "s25", "--role", "coord", "--harness", "play", "--model", "play", "--name", "s25-p");
  await swarm("agent", "start", "S25 Sub", "--zone", "s25.sub", "--role", "coord", "--harness", "play", "--model", "play", "--name", "s25-c");
  await waitFor(() => existsSync(join(world.agents, "s25-c", ".door", "socket")));

  await swarm("agent", "hold", "s25-c");
  await swarm("demo", "clock", "+11m");
  await waitFor(async () => JSON.parse(await swarm("zone", "list", "s25.sub", "--json")).find(z => z.id === "s25.sub")?.acting?.kind === "silent");

  await swarm("demo", "clock", "+4m");
  await swarm("agent", "go", "s25-c", "--say", "back at 15m");
  const z15Now = JSON.parse(await swarm("zone", "list", "s25.sub", "--json")).find(z => z.id === "s25.sub");
  assert.equal(z15Now?.acting, undefined, "zone.acting clears immediately on return (even before idle)");
  assert.equal(z15Now?.chief, "s25-c");
  await waitFor(async () => JSON.parse(await swarm("agent", "show", "s25-c", "--json")).state === "working");
  const z15Working = JSON.parse(await swarm("zone", "list", "s25.sub", "--json")).find(z => z.id === "s25.sub");
  assert.equal(z15Working?.acting, undefined, "zone.acting stays cleared while returning coord is working");
  assert.equal(z15Working?.chief, "s25-c");

  await swarm("agent", "hold", "s25-c");
  await swarm("demo", "clock", "+40m");
  await waitFor(async () => {
    const z = JSON.parse(await swarm("zone", "list", "s25.sub", "--json")).find(x => x.id === "s25.sub");
    return Boolean(z?.chief && z.chief !== "s25-c" && !z.acting);
  }, 8000);
  const z40 = JSON.parse(await swarm("zone", "list", "s25.sub", "--json")).find(z => z.id === "s25.sub");
  const posts40 = JSON.parse(await swarm("agent", "posts", "--zone", "s25.sub", "--role", "coord", "--ended", "--json"));
  assert.ok(z40.chief && z40.chief !== "s25-c", "replacement coordinator appointed as chief");
  assert.ok(posts40.some(p => p.session === "s25-c" && p.state === "ended"), "old silent coord post ended");
  assert.ok(posts40.some(p => p.session === z40.chief && p.state === "held"), "replacement coord post is held");
  await waitFor(async () => ["working", "idle"].includes(JSON.parse(await swarm("agent", "show", z40.chief, "--json")).state), 6000);
});

test("S120-S123: starting heir --after a working predecessor then closing predecessor completes handover and survives restart", async () => {
  await swarm("zone", "open", "hand", "Handover");
  await story("pred1", [{ wait: true }]);
  await story("heir1", [{ say: "ready" }]);
  await swarm("agent", "start", "P1", "--zone", "hand", "--role", "build", "--harness", "play", "--model", "play", "--name", "pred1");
  await waitFor(() => existsSync(join(world.agents, "pred1", ".door", "socket")));
  await swarm("agent", "start", "H1", "--zone", "hand", "--role", "build", "--harness", "play", "--model", "play", "--name", "heir1", "--after", "pred1");
  await swarm("agent", "close", "pred1", "--why", "done");

  await waitFor(async () => {
    const h = JSON.parse(await swarm("agent", "show", "heir1", "--json"));
    return h.state === "idle" && existsSync(join(world.agents, "heir1", ".door", "socket"));
  }, 8000);
  const predBefore = JSON.parse(await swarm("agent", "show", "pred1", "--json"));
  const heirBefore = JSON.parse(await swarm("agent", "show", "heir1", "--json"));
  assert.equal(predBefore.state, "closed");
  assert.equal(predBefore.after, "heir1");
  assert.equal(heirBefore.state, "idle");
  assert.equal(heirBefore.root, "pred1");
  assert.equal(existsSync(join(world.agents, "heir1", ".door", "socket")), true);

  await swarm("down");
  await swarm("up");
  await waitFor(async () => existsSync(join(world.agents, "heir1", ".door", "socket")), 8000);
  const heirAfter = JSON.parse(await swarm("agent", "show", "heir1", "--json"));
  assert.equal(heirAfter.state, "idle");
  assert.equal(heirAfter.root, "pred1");
  assert.equal(existsSync(join(world.agents, "heir1", ".door", "socket")), true);
});
