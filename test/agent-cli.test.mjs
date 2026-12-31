import "./home.mjs";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { CODE } from "../core/paths.mjs";
import { playground } from "../surface/harbour.mjs";

let world, swarm;
const run = promisify(execFile);
async function cli(args, { input = "", door, program = "bin/swarm" } = {}) {
  const env = door ? { ...world.env, SWARM_DOOR: door } : world.env;
  const child = run(process.execPath, [join(CODE, program), ...args], { cwd: world.dir, env, timeout: 9000 });
  child.child.stdin.end(input);
  return (await child).stdout.trim();
}
const start = (name, ...options) => ["agent", "start", "Read the map", "--zone", "core", "--name", name, "--harness", "play", ...options];
const as = (name, ...args) => cli(args, { door: join(world.agents, name, ".door/socket") });

before(async () => {
  world = await playground();
  swarm = world.swarm;
  await swarm("zone", "open", "core", "Map");
  await swarm("set", "startGap", "0");
  await swarm("harness", "try", "play", "--model", "play", "--spend");
  await swarm(...start("alpha", "--role", "build", "--wait"));
});
after(() => world?.stop());

test("E2 kit show and the prompt received by play have the same expanded guide", async () => {
  for (const text of [await swarm("kit", "show", "alpha", "--json"), await swarm("agent", "said", "alpha", "--json")]) {
    assert.equal(text.match(/\{(?:NAME|ROLE|ZONE|GOAL|FOLDER|BRANCH|CHECKOUT|CHIEF)\}/)?.[0], undefined);
    assert.match(text, /You are build in core, Map/);
  }
});

test("J5.3 a helper reports through its own identity to the parent who launched it", async () => {
  await as("alpha", ...start("reader", "--wait"));
  const { rows: messages } = await world.client.read("messages");
  const reply = messages.find(m => m.type === "result" && m.from === "reader");
  assert.deepEqual(reply?.to, ["@alpha"]);
  assert.doesNotMatch(await readFile(join(world.root, "state/logs/hub.log"), "utf8"), /afterwards .*entrance is closed/);
});

test("J5.4 enter identifies an existing local conversation and leave ends just the role", async () => {
  const args = ["enter", "--zone", "core", "--role", "build"];
  await assert.rejects(swarm(...args), e => e.code === 2 && /harness.*talk/.test(e.stderr));
  await assert.rejects(swarm("leave"), e => e.code === 5 && /own session/.test(e.stderr));
  const talk = "personal";
  args.push("--harness", "play", "--talk", talk, "--json");
  await assert.rejects(swarm(...args), e => e.code === 3 && /conversation/.test(e.stderr));
  const folder = join(world.agents, talk);
  await mkdir(folder);
  await cli(["screen", talk], { program: "harness/play.mjs", input: "Existing words\n/exit\n" });
  const own = JSON.parse(await swarm(...args, "--name", "guest"));
  assert.equal(own.name, "guest");
  assert.deepEqual(JSON.parse(await swarm(...args, "--name", "other")), own);
  assert.equal(await cli(["leave"], { door: own.door }), "left");
  const ended = JSON.parse(await swarm("agent", "show", own.name, "--json"));
  assert.equal(ended.state, "closed");
  assert.match(await readFile(join(folder, "play.jsonl"), "utf8"), /Existing words/);

  // S2-09(3): swarm enter inside a registered repository infers its open zone automatically without --zone
  const repoDir = join(world.dir, "bound-repo");
  await mkdir(repoDir, { recursive: true });
  await run("git", ["init", "-qb", "main"], { cwd: repoDir });
  await run("git", ["config", "user.name", "Tester"], { cwd: repoDir });
  await run("git", ["config", "user.email", "test@example.invalid"], { cwd: repoDir });
  await run("git", ["commit", "--allow-empty", "-qm", "init"], { cwd: repoDir });
  await swarm("repo", "set", "core", "--path", repoDir, "--base", "main");
  const talk2 = "repo-inferred";
  await mkdir(join(world.agents, talk2), { recursive: true });
  await cli(["screen", talk2], { program: "harness/play.mjs", input: "In repo\n/exit\n" });
  const inferred = JSON.parse((await run(process.execPath, [join(CODE, "bin/swarm"), "enter", "--harness", "play", "--talk", talk2, "--name", "repo-guest", "--json"],
    { cwd: repoDir, env: world.env, timeout: 9000 })).stdout.trim());
  assert.equal(inferred.name, "repo-guest");
  const shown = JSON.parse(await swarm("agent", "show", "repo-guest", "--json"));
  assert.equal(shown.zone, "core");
  assert.equal(await cli(["leave"], { door: inferred.door }), "left");
});

test("J5.4 the harness shortcut starts in a visit and exits without a second writer", async () => {
  const name = "from-terminal";
  assert.match(await cli(["play", "--name", name, "--zone", "core"], { input: "Personal words\n/exit\n" }), /received/);
  const ended = JSON.parse(await swarm("agent", "show", name, "--json"));
  assert.deepEqual([ended.origin, ended.state, ended.shift], ["hub", "closed", 1]);
  assert.match(await readFile(join(world.agents, name, "play.jsonl"), "utf8"), /Personal words/);
  await assert.rejects(as("alpha", "play"), e => e.code === 4);
});

const refused = (promise, code, why) => assert.rejects(promise, e => {
  assert.equal(e.code, code, e.stderr);
  assert.match(e.stderr, why);
  return true;
});

test("J5.1 the terminal names the tested harness and gives human-readable session output", async t => {
  await t.test("harness list", async () => assert.match(await swarm("harness", "list"), /Play/));
  assert.doesNotMatch(await swarm("agent", "list", "--json"), /trial-[\da-f-]{36}/);
  for (const args of [["list"], ["show", "alpha"], ["said", "alpha"]]) {
    await t.test("agent " + args[0], async () => {
      const output = await swarm("agent", ...args);
      assert.equal(output.match(/^\s*(?:\[\s*\{|\{")|trial-[\da-f-]{36}/)?.[0], undefined);
      assert.match(output, /alpha/);
    });
  }
});

test("J5.2 malformed ACP descriptions identify the field; successful adds and drops still work", async t => {
  const file = join(world.dir, "sample.json");
  const good = { v: 1, id: "sample", name: "Sample", speaks: "acp", program: "node", start: ["acp"] };
  await writeFile(file, "{");
  await refused(swarm("harness", "add", file), 2, /JSON/);
  for (const [field, value] of [["program"], ["start"], ["start", "acp --flag"], ["program", "node -e foo"]]) {
    await t.test(field + ": " + (value ?? "missing"), async () => {
      await writeFile(file, JSON.stringify({ ...good, [field]: value }));
      await refused(swarm("harness", "add", file), 2, new RegExp(field));
    });
  }
  await writeFile(file, JSON.stringify(good));
  await swarm("harness", "add", file);
  await t.test("most", () => refused(swarm("harness", "set", "sample", "--most", "-1"), 2, /most/));
  await swarm("harness", "drop", "sample");
  await refused(swarm("harness", "drop", "sample"), 3, /harness/);
});

test("J5.3 a real session door enforces post, trust, depth and count with specific refusals", async t => {
  const request = (parent, ...options) => as(parent, ...start("denied", ...options));
  await t.test("trust", () => refused(request("alpha", "--trust", "all"), 4, /alpha.*trust work/));
  await t.test("role", () => refused(request("alpha", "--role", "lead"), 4, /higher post/));
  await swarm("set", "helperDepth", "1");
  await swarm("set", "helpers", "1");
  await swarm(...start("author", "--wait"));
  await as("author", ...start("first", "--wait"));
  await t.test("depth", () => refused(request("first"), 6, /helper depth limit of 1/));
  await t.test("count", () => refused(request("author"), 6, /1 helper place/));
});

test("J5.6 and J6 missing permission requests, permits and keys are not internal errors", async t => {
  for (const action of ["allow", "refuse"]) {
    await t.test(action, () => refused(swarm("agent", action, "alpha", "--ask", "99:1"), 3, /permission requests/));
  }
  await t.test("permit", () => refused(swarm("permit", "drop", "999"), 3, /permit/));
  await t.test("key", () => refused(swarm("key", "drop", "missing"), 3, /key/));
});

test("J5.5 --after transfers the root at ready and never returns a local session row", async () => {
  await swarm(...start("prior", "--wait"));
  const launched = JSON.parse(await swarm(...start("successor", "--after", "prior", "--once", "handoff", "--wait", "--json")));
  assert.deepEqual(Object.keys(launched).filter(k => !["name", "harness", "model", "effort", "result", "seq"].includes(k)), []);
  const successor = JSON.parse(await swarm("agent", "show", launched.name, "--json"));
  assert.deepEqual([successor.before, successor.root], ["prior", "prior"]);
});

test("J8.1 the local command table explains attach and watch", async t => {
  for (const name of ["attach", "watch"]) await t.test(name, async () => {
    assert.match(await swarm("help", name), new RegExp("swarm " + name + " .*(name|agent)", "i"));
  });
});

test("J8.1 watch shows existing words and follows a new turn without getting the writer", async t => {
  const name = "listener";
  await swarm(...start(name, "--wait"));
  const cli = spawn(process.execPath, [join(CODE, "bin/swarm"), "watch", name, "--json"], {
    env: world.env, cwd: world.dir, stdio: ["ignore", "pipe", "pipe"], timeout: 9000
  });
  const exit = once(cli, "close");
  t.after(async () => {
    if (cli.exitCode === null && !cli.signalCode) cli.kill();
    await exit;
  });
  const words = [], errors = [];
  cli.stderr.on("data", bytes => errors.push(bytes));
  for await (const line of createInterface({ input: cli.stdout })) {
    const fact = JSON.parse(line);
    if (fact.kind !== "said") continue;
    words.push(fact.text);
    if (words.length === 1) await swarm("agent", "go", name, "--say", "second reading");
    if (words.length === 2) await swarm("agent", "close", name);
  }
  assert.equal((await exit)[0], 0, errors.join(""));
  assert.equal(words.length, 2);
  assert.match(words[0], /You are research in core, Map/);
  assert.equal(words[1], "second reading");
  assert.equal(JSON.parse(await swarm("agent", "show", name, "--json")).shift, 1);
  assert.match(await swarm("watch", name), /said  second reading/);
  await refused(swarm("watch", "unknown-agent"), 3, /agent|session|such/);
  await refused(swarm("attach", name), 3, /no local agent/);
});

test("J8.1 attach grants a single writer, records the visit and hands back on exit", async () => {
  await swarm(...start("visitor", "--wait"));
  const text = await cli(["attach", "visitor"], { input: "From the terminal\n/exit\n" });
  assert.match(text, /received$/);
  const s = JSON.parse(await swarm("agent", "show", "visitor", "--json"));
  assert.equal(s.state, "idle");
  await swarm("restart");
  assert.match(await swarm("agent", "said", "visitor", "--json"), /From the terminal/);
  assert.doesNotMatch(await readFile(join(world.root, "state/logs/hub.log"), "utf8"), /not the writer owner/);
});
