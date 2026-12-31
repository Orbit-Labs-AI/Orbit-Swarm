import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { testSwarmRoot } from "./home.mjs";
import { bootTrial } from "../core/trial.mjs";

test("a SWARM_ROOT reached through a symlink resolves to its real path for places and sockets", t => {
  const base = fs.mkdtempSync(path.join(testSwarmRoot, "symlink-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const backing = path.join(base, "backing"), linked = path.join(base, "linked"), root = path.join(linked, "root");
  fs.mkdirSync(backing);
  fs.symlinkSync(backing, linked, "dir");
  const url = pathToFileURL(path.join(import.meta.dirname, "../core/paths.mjs")).href;
  const script = `import fs from "node:fs";
    import { ROOT, pathsFor } from ${JSON.stringify(url)};
    fs.mkdirSync(ROOT + "/places/p", { recursive: true });
    const paths = pathsFor({ root: process.env.SWARM_ROOT, home: process.env.SWARM_HOME });
    console.log(JSON.stringify({ root: ROOT, pathRoot: paths.root, place: fs.realpathSync(ROOT + "/places/p") }));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, SWARM_ROOT: root, SWARM_HOME: base }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const seen = JSON.parse(run.stdout), expected = path.join(fs.realpathSync(backing), "root");
  assert.equal(seen.root, expected);
  assert.equal(seen.pathRoot, expected);
  assert.equal(seen.place, path.join(expected, "places", "p"));
});

test("a trial hub and its parent agree on the fallback socket under a 69-80 byte TMPDIR", async t => {
  const base = fs.realpathSync(testSwarmRoot);
  let long = base;
  while (long.length < 76) long += "/" + "t".repeat(Math.min(20, 76 - long.length - 1));
  assert.ok(long.length >= 69 && long.length <= 80, "TMPDIR length " + long.length);
  fs.mkdirSync(long, { recursive: true });
  const root = fs.mkdtempSync(path.join(long, "trial-"));
  const dir = fs.mkdtempSync(path.join(base, "program-"));
  fs.mkdirSync(path.join(dir, "core"));
  const url = pathToFileURL(path.join(import.meta.dirname, "../core/paths.mjs")).href;
  fs.writeFileSync(path.join(dir, "core", "main.mjs"), `import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { socketAt } from ${JSON.stringify(url)};
const socket = socketAt("hub", process.env.SWARM_ROOT, process.env.SWARM_HOME);
fs.mkdirSync(path.dirname(socket), { recursive: true });
const server = http.createServer((req, res) => {
  res.writeHead(req.url === "/healthz" ? 200 : 404, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true }));
});
server.listen(socket, () => process.send("ready"));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`);
  const old = process.env.TMPDIR;
  process.env.TMPDIR = long;
  t.after(() => {
    if (old === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = old;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const result = await bootTrial(dir, root, 5000);
  assert.equal(result.ok, true);
});

test("the play planner replans uncovered follow-up points and leaves a covered plan alone", async () => {
  const cwd = fs.mkdtempSync(path.join(testSwarmRoot, "atlas-"));
  const old = process.cwd();
  process.chdir(cwd);
  try {
    const { act, story } = await import("../surface/atlas.mjs");
    const words = await story("en"), calls = [];
    const points = [{ n: 1, v: 1, words: "First point", accepted: 1, state: "accepted", tasks: ["T2"] },
      { n: 2, v: 1, words: "Add a north marker", accepted: null, state: "new", tasks: [] }];
    const swarm = (...args) => {
      calls.push(args);
      if (args[0] === "me") return { name: "core-t1-play", role: "plan", task: "T1", zone: "core" };
      if (args[0] === "task" && args[1] === "show")
        return { id: "T1", n: 1, title: "Harbour map", state: "doing", kind: "request", spec: { words: "Custom order" } };
      if (args[0] === "point" && args[1] === "list") return points;
      if (args[0] === "zone" && args[1] === "list") return [{ id: "core", title: "Map" }];
      if (args[0] === "plan" && args[1] === "load") return { say: "loaded" };
      return {};
    };
    assert.equal(act(swarm, "", 2, words, {}), words.plan.whole);
    const book = fs.readFileSync(path.join(cwd, "plan.md"), "utf8");
    assert.match(book, /### req-t1-p2: Add a north marker/);
    assert.match(book, /covers: 2@1/);
    assert.doesNotMatch(book, /covers: 1@1/);
    assert.ok(calls.some(a => a[0] === "plan" && a[1] === "load" && a.includes("--request") && a.includes("T1")));
    points[1].tasks = ["T3"];
    calls.length = 0;
    assert.equal(act(swarm, "", 2, words, {}), words.plan.same);
    assert.equal(calls.some(a => a[0] === "plan"), false);
  } finally {
    process.chdir(old);
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("node --test test/hub-words.test.mjs exits promptly once its assertions pass", () => {
  const began = Date.now();
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const run = spawnSync(process.execPath, ["--test", "test/hub-words.test.mjs"], {
    cwd: path.join(import.meta.dirname, ".."), encoding: "utf8", timeout: 4000,
    env: { ...env, SWARM_TEST_HOME_BASE: "" },
  });
  const elapsed = Date.now() - began;
  assert.equal(run.status, 0, (run.stderr || "") + (run.stdout || ""));
  assert.ok(elapsed < 2000, "hub-words test took " + elapsed + " ms to exit");
  assert.match(run.stdout, /pass 4/);
});
