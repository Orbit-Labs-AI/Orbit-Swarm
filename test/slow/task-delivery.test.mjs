// A play agent hands real Git commits through its own door; inspect the branch the board publishes.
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
import { trackBoard } from "../cleanup.mjs";
import { add, git } from "../repo-fixture.mjs";

let world, client, bare, trunk, release, since = 0;
const ok = "ok: `test -f measure`";
const measure = "speed: `cat measure` -> failed == 0 (read json)";
const cli = async (...args) => JSON.parse(await world.swarm(...args, "--json"));
const show = id => client.read("task", { id, rounds: "all" });
const create = async (name, done, ...lines) => (await cli("task", "add", name, "--zone", "core",
  "--done", done, ...lines.flatMap(line => ["--line", line]))).id;
const landed = file => git(bare, "show", trunk + ":" + file);

before(async () => {
  world = await playground();
  release = trackBoard(world);
  client = world.client;
  await mkdir(world.repo);
  git(world.repo, "init", "-qb", "main");
  add(world.repo, "measure", '{"failed":0,"p95":2000}');
  await world.swarm("zone", "open", "core", "Core");
  await world.swarm("harness", "try", "play", "--model", "play", "--spend");
  await world.swarm("repo", "set", "core", "--path", world.repo, "--base", "main", "--into", "main");
  const [repo] = await cli("repo", "show", "--zone", "core");
  bare = join(world.root, "state/repos", repo.store_id + ".git");
  trunk = repo.trunk;
  await world.swarm("set", "startGap", "0");
  await world.swarm("set", "dispatch", "true");
});
after(async () => { release?.(); await world?.stop(); });

async function wait(id, accept) {
  const signal = AbortSignal.timeout(12000);
  let task;
  try {
    task = await show(id);
    const current = await accept(task);
    if (current) return current;
    for await (const event of client.follow({ since }, { signal })) {
      since = event.seq;
      if (["hub.fault", "repo.failed", "session.failed"].includes(event.kind)) assert.fail(event.kind + ": " + event.text);
      if (event.ref !== "task/" + id && !event.kind.startsWith("session.") && event.kind !== "repo.place") continue;
      task = await show(id);
      const result = await accept(task);
      if (result) return result;
      if (task.state === "held" || task.state === "dropped") break;
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
  assert.fail(id + " is " + task?.state + " in round " + task?.round + ": " + JSON.stringify(task?.rounds?.at(-1)?.lacked));
}
const done = id => wait(id, t => t.state === "done" && t);
const assigned = (id, round = 1) => wait(id, async t => {
  if (t.state !== "doing" || t.round !== round || !t.owner) return;
  const agent = await client.read("session", { id: t.owner });
  const door = join(world.agents, t.owner, ".door/socket");
  if (agent?.cwd && existsSync(door)) return { ...agent, door };
});
async function act(agent, ...args) {
  await promisify(execFile)(process.execPath, [join(CODE, "bin/swarm"), ...args], {
    cwd: agent.cwd, env: { ...world.env, SWARM_DOOR: agent.door }, timeout: 8000
  });
}
async function hand(id, file, text, round = 1) {
  const agent = await assigned(id, round);
  add(agent.cwd, file, text);
  await act(agent, "task", "hand", id, file);
  return agent;
}

test("C4.2 the stop round is not the winner", async () => {
  const id = await create("Improve", measure, "areas: measure", "most: 4", "best: -speed.p95",
    "until: speed.p95 < 1000 or (round > 1 and speed.p95 > last.speed.p95 * 0.98)");
  await hand(id, "measure", '{"failed":0,"p95":1900}');
  await hand(id, "measure", '{"failed":0,"p95":2500}', 2);
  assert.deepEqual((await done(id)).rounds.map(r => r.best), [-1900, -2500]);
  assert.equal(JSON.parse(landed("measure")).p95, 1900);
});

test("C4.2 a new threshold unmet on trunk still exhausts the task's two attempts", async () => {
  const id = await create("Qualify", "n: `cat measure` -> p95 >= 10000 (read json)", "areas: measure",
    "most: 2", "else: accept", "best: n.p95");
  const prior = landed("measure");
  await hand(id, "measure", '{"p95":1}');
  const retry = await wait(id, t => t.round === 2 && t);
  const proof = await client.read("proof", { what: "P" + retry.rounds[0].facts.proof });
  assert.deepEqual([proof.state, proof.verdicts[0].why], ["undecided", "trunk red"]);
  assert.equal((await client.read("troubles", { class: "test" })).rows.some(r => r.task === id), false);
  await hand(id, "measure", '{"p95":2}', 2);
  const held = await wait(id, t => t.state === "held" && t);
  assert.deepEqual(held.rounds.map(r => [r.n, r.met]), [[1, false], [2, false]]);
  assert.equal(landed("measure"), prior);
});

test("C4.1 JSON value survives; a missing metric is named", async () => {
  const id = await create("Count", "n: `cat count` -> value >= 0 (read json)", "areas: count",
    "until: n.value >= 3", "most: 3", "best: n.value");
  for (const value of [1, 2, 3]) await hand(id, "count", JSON.stringify({ value }), value);
  assert.deepEqual((await done(id)).rounds.map(r => r.facts.n.value), [1, 2, 3]);
  assert.equal(JSON.parse(landed("count")).value, 3);
  const missing = await create("Missing", "speed: `cat missing` -> failed == 0 (read json)", "until: speed.p95 < 1000");
  await hand(missing, "missing", '{"failed":0}');
  assert.deepEqual((await wait(missing, t => t.state === "held" && t)).rounds[0].lacked, ["speed.p95"]);
});

test("H4.1 a satisfied condition rechecks the delivered commit without another landing", async () => {
  const id = await create("Notes", ok, "areas: notes");
  await hand(id, "notes", "yes");
  await done(id);
  const tip = git(bare, "rev-parse", trunk);
  await world.swarm("condition", "add", id, "notes: `test -f notes`");
  assert.equal((await done(id)).round, 2);
  assert.equal(git(bare, "rev-parse", trunk), tip);
});

test("C5.1 a module repeats on its own branch, reusing once, then publishes one verified tree", async () => {
  const book = join(world.dir, "book.md");
  await writeFile(book, ["# Tune", "## core: Core", "### outer: Tune speed", "until: speed.p95 < 1000",
    "most: 3", "best: -speed.p95", "done when:", "- " + measure,
    "#### setup: Prepare", "once: yes", "areas: setup", "done when:", "- " + ok,
    "#### work: Tune", "areas: measure", "done when:", "- " + ok, ""].join("\n"));
  await world.swarm("plan", "load", book);
  const tip = git(bare, "rev-parse", trunk);
  await hand("outer/setup", "setup", "prepared");
  await hand("outer/work", "measure", '{"failed":0,"p95":1500}');
  await wait("outer", t => t.round === 2);
  assert.equal(git(bare, "rev-parse", trunk), tip);
  assert.equal((await show("outer/setup")).round, 1);
  await hand("outer/work", "measure", '{"failed":0,"p95":900}', 2);
  await done("outer");
  assert.equal(landed("setup"), "prepared");
  assert.equal(JSON.parse(landed("measure")).p95, 900);
});

test("C5.1 H4.1 ordinary modules check trunk; a new failing condition reopens the whole chain", async () => {
  const book = join(world.dir, "ordinary.md");
  await writeFile(book, ["# Deliver", "## core: Core", "### plain: Delivery", "done when:", "- top: `test -f leaf`",
    "#### inner: Contents", "done when:", "- inside: `test -f leaf`", "##### leaf: Write",
    "areas: leaf, followup", "done when:", "- " + ok, ""].join("\n"));
  const request = await cli("plan", "load", book);
  const leaf = "plain/inner/leaf";
  await hand(leaf, "leaf", "initial");
  await done(request.id);
  await world.swarm("condition", "add", leaf, "extra: `test -f followup`");
  await assigned(leaf, 3);
  for (const id of ["plain/inner", "plain", request.id]) assert.equal((await show(id)).state, "doing");
  await hand(leaf, "followup", "added", 3);
  await done(request.id);
  assert.equal(landed("followup"), "added");
});

test("C5.2 H4.1 a kept part rejoins its split task after a new unsatisfied condition", async () => {
  const id = await create("Write both", "whole: `test -f first && test -f second`", "areas: first, second, follow");
  const owner = await assigned(id);
  const book = join(world.dir, "pieces.md");
  await writeFile(book, ["# Split", "## core: Core", "### first: Write first", "areas: first, follow", "done when:", "- " + ok,
    "### second: Write second", "after: first (ordered)", "areas: second", "done when:", "- " + ok, ""].join("\n"));
  await act(owner, "task", "split", id, book, "--keep", "first");
  const tip = git(bare, "rev-parse", trunk);
  add(owner.cwd, "first", "one");
  await act(owner, "task", "hand", "first", "one");
  await done("first");
  assert.equal(git(bare, "rev-parse", trunk), tip);
  await hand("second", "second", "two");
  await done(id);
  assert.equal(landed("first"), "one");
  assert.equal(landed("second"), "two");
  const published = git(bare, "rev-parse", trunk);
  await world.swarm("condition", "add", "first", "kept: `test -f first`");
  await done("first");
  await done(id);
  assert.equal(git(bare, "rev-parse", trunk), published);
  await world.swarm("condition", "add", "first", "missing: `test -f follow`");
  await hand("first", "follow", "delivered", 4);
  await done(id);
  assert.equal(landed("follow"), "delivered");
});

test("C6.2 the rival module alone delivers the winning candidate", async () => {
  const id = await create("Race", "m: `cat score` -> failed == 0 (read json)", "areas: score", "hands: 3, best", "best: m.pts");
  for (const [i, pts] of [50, 95, 60].entries()) await hand(id + "-hand-" + (i + 1), "score", JSON.stringify({ failed: 0, pts }));
  await done(id);
  assert.equal(JSON.parse(landed("score")).pts, 95);
});

test("C6.2 three parts are checked together, not left waiting for individual judges", async () => {
  const id = await create("Parts", "parts: `test -f a && test -f b && test -f c`", "hands: 3");
  for (const [i, file] of ["a", "b", "c"].entries()) await hand(id + "-hand-" + (i + 1), file, file);
  await done(id);
  for (const file of ["a", "b", "c"]) assert.equal(landed(file), file);
});

test("C5.1 a later trunk change cannot invalidate the whole-task check silently", async () => {
  const book = join(world.dir, "changed.md");
  await writeFile(book, ["# Keep", "## core: Core", "### combined: Check together", "until: must", "most: 2",
    "done when:", "- whole: `test -f component && test ! -e marker`", "#### child: Add component",
    "areas: component", "done when:", "- " + ok, ""].join("\n"));
  await world.swarm("plan", "load", book);
  await assigned("combined/child");
  const other = await create("Other change", ok, "areas: marker");
  await hand(other, "marker", "other");
  await done(other);
  await hand("combined/child", "component", "mine");
  const final = await wait("combined", t => ["held", "done"].includes(t.state) && t);
  assert.equal(final.state, "held");
  assert.equal(landed("marker"), "other");
  assert.equal(git(bare, "ls-tree", "--name-only", trunk, "component"), "");
});

test("S12 different faults from the same command do not replace the author", async () => {
  const id = await create("Diagnose", "unit: `node diagnosis.mjs`", "areas: diagnosis.mjs", "most: 4");
  const first = await hand(id, "diagnosis.mjs", 'console.error("missing file");process.exit(1)');
  await hand(id, "diagnosis.mjs", 'console.error("bad argument");process.exit(1)', 2);
  const third = await assigned(id, 3);
  assert.equal(third.name, first.name);
  await hand(id, "diagnosis.mjs", "process.exit(0)", 3);
  await done(id);
});

test("S12 the same fault in two rounds sends the third to another family", async () => {
  const id = await create("Repair", "unit: `node fail.mjs`", "areas: fail.mjs", "most: 4");
  const first = await hand(id, "fail.mjs", 'console.error("line 42 /tmp/run-42");process.exit(1)');
  await hand(id, "fail.mjs", 'console.error("line 99 /tmp/run-99");process.exit(1)', 2);
  const third = await assigned(id, 3);
  assert.notEqual(third.model, first.model);
  await hand(id, "fail.mjs", "process.exit(0)", 3);
  await done(id);
});
