// End-to-end agent first-hour journey test (M/views/view-kimi-agent.md, Obs 1-10)
// Runs the documented agent commands on a fresh isolated board with play.
import "../home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { playground } from "../../surface/harbour.mjs";
import { trackBoard } from "../cleanup.mjs";
import { SWARM_BIN } from "../session-way-help.mjs";

function runCli(env, cwd, args, { timeout = 15000 } = {}) {
  try {
    return {
      code: 0,
      stdout: execFileSync(process.execPath, [SWARM_BIN, ...args], {
        cwd, env, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"],
      }),
      stderr: "",
    };
  } catch (e) {
    return {
      code: e.status ?? -1,
      stdout: e.stdout?.toString() ?? "",
      stderr: e.stderr?.toString() ?? e.message,
    };
  }
}

function git(cwd, env, ...args) {
  return execFileSync("git", args, {
    cwd,
    env: {
      ...env,
      GIT_AUTHOR_NAME: "Agent",
      GIT_AUTHOR_EMAIL: "agent@example.invalid",
      GIT_COMMITTER_NAME: "Agent",
      GIT_COMMITTER_EMAIL: "agent@example.invalid",
    },
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
}

test("agent first-hour journey on a fresh board with play (Obs 1-10)", { timeout: 38000 }, async t => {
  const world = await playground();
  trackBoard(world, t);
  const { dir, repo, agents } = world;
  const env = { ...world.env, SWARM_LANG: "en" };
  const cli = (args, { cwd = dir, extraEnv = {} } = {}) => runCli({ ...env, ...extraEnv }, cwd, args);

  // Set up a git repository with src/convert.mjs and a unit test
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.writeFileSync(path.join(repo, "src/convert.mjs"), "export const toF = c => c * 9 / 5 + 32;\n");
  fs.writeFileSync(path.join(repo, "test.mjs"), 'import assert from "node:assert/strict";\nimport { toF } from "./src/convert.mjs";\nassert.equal(toF(0), 32);\n');
  git(repo, env, "init", "-qb", "main");
  git(repo, env, "add", ".");
  git(repo, env, "commit", "-qm", "Initial repo");

  assert.equal(cli(["set", "dispatch", "false"]).code, 0);
  assert.equal(cli(["zone", "open", "core", "Core"]).code, 0);
  assert.equal(cli(["repo", "set", "core", "--path", repo, "--base", "main"]).code, 0);

  // Obs 5: help enter & swarm guide list valid roles; bogus role returns exit 2 without opening a trouble/repair task
  const helpEnter = cli(["help", "enter"]);
  assert.equal(helpEnter.code, 0);
  assert.match(helpEnter.stdout, /plan, build, fix, verify/);
  const guideOut = cli(["guide"]);
  assert.equal(guideOut.code, 0);
  assert.match(guideOut.stdout, /Role guides:.*verify/);

  // Create an external play conversation for the author and verify bogus role fails cleanly
  const talkDir = path.join(agents, "author-talk");
  fs.mkdirSync(talkDir, { recursive: true });
  fs.writeFileSync(path.join(talkDir, "play.jsonl"), JSON.stringify({ who: "person", text: "ready" }) + "\n");

  const badRole = cli(["enter", "--role", "bogus", "--zone", "core", "--harness", "play", "--talk", "author-talk"]);
  assert.equal(badRole.code, 2);
  assert.match(badRole.stderr, /unknown role; run swarm type list --board role/);
  const troubles = JSON.parse(cli(["trouble", "list", "--json"]).stdout);
  assert.equal((troubles.rows ?? troubles).length, 0, "bogus role must not open a trouble");

  // Enter as author (build) and test repeat enter warning & SWARM_DOOR enter error
  const entered = JSON.parse(cli(["enter", "--role", "build", "--zone", "core", "--name", "ka", "--harness", "play", "--talk", "author-talk", "--json"]).stdout);
  assert.equal(entered.name, "ka");
  const repeatWords = cli(["enter", "--role", "plan", "--zone", "core", "--name", "kp", "--harness", "play", "--talk", "author-talk"]);
  assert.equal(repeatWords.code, 0);
  assert.match(repeatWords.stdout, /Already entered.*ka.*build.*--role plan/);

  const kaEnv = { SWARM_DOOR: entered.door };
  const doorEnter = cli(["enter", "--role", "build", "--zone", "core"], { extraEnv: kaEnv });
  assert.equal(doorEnter.code, 5);
  assert.match(doorEnter.stderr, /already inside swarm session ka; use swarm me or swarm next/);

  // Obs 6: plan check & plan load with why:, version output, and stale --base hint
  const orderCall = cli(["order", "Convert temperatures", "--zone", "core", "--json"]);
  assert.equal(orderCall.code, 0, orderCall.stderr + orderCall.stdout);
  const reqOut = JSON.parse(orderCall.stdout);
  const reqRef = "T" + (reqOut.n ?? reqOut.number ?? String(reqOut.id).replace(/^.*-/, ""));
  const bookFile = path.join(dir, "book.md");
  const bookText = [
    "# Convert temperatures",
    "> Add toKelvin and document it.",
    "## Points",
    "1. Add toKelvin conversion.",
    "## core: Core",
    "### impl: Add toKelvin",
    "why: Expose Kelvin conversion alongside Fahrenheit.",
    "areas: src/convert.mjs",
    "covers: 1",
    "done when:",
    "- unit: `node test.mjs` -> exit == 0",
    "- clear: Conversion formula is documented in comments",
    "",
  ].join("\n");
  fs.writeFileSync(bookFile, bookText);
  const planCheck = cli(["plan", "check", bookFile, "--request", reqRef]);
  assert.equal(planCheck.code, 0);
  const planLoad = cli(["plan", "load", bookFile, "--request", reqRef]);
  assert.equal(planLoad.code, 0);
  assert.match(planLoad.stdout, /Plan saved:.*@1.*--base 1/);

  // Obs 1 & Obs 4: take task -> checkout created synchronously; swarm me & task show show checkout; swarm run works for agent
  const tasks = JSON.parse(cli(["task", "list", "--zone", "core", "--json"]).stdout);
  const impl = (tasks.rows ?? tasks).find(x => x.title === "Add toKelvin");
  assert.ok(impl, "planned impl task exists");
  const implRef = "T" + impl.n;

  const took = cli(["task", "take", implRef], { extraEnv: kaEnv });
  assert.equal(took.code, 0, took.stderr);
  assert.match(took.stdout, /Checkout:/);
  const checkoutMatch = /Checkout:\s*(\S+)/.exec(took.stdout);
  assert.ok(checkoutMatch && fs.existsSync(checkoutMatch[1]), "checkout exists on disk");
  const workDir = checkoutMatch[1];

  const meOut = cli(["me"], { extraEnv: kaEnv });
  assert.equal(meOut.code, 0);
  assert.match(meOut.stdout, new RegExp(implRef));
  assert.match(meOut.stdout, /Checkout:/);

  const runRes = cli(["run", "--", process.execPath, "test.mjs"], { cwd: workDir, extraEnv: kaEnv });
  assert.equal(runRes.code, 0, runRes.stderr);

  // Obs 2: committing an out-of-area report.md says Changes/areas (not policy change) and leaves no guard case
  fs.writeFileSync(path.join(workDir, "report.md"), "scratch report\n");
  git(workDir, env, "add", "report.md");
  git(workDir, env, "commit", "-qm", "Accidental report");
  const badHand = cli(["task", "hand", implRef, "Done"], { cwd: workDir, extraEnv: kaEnv });
  assert.notEqual(badHand.code, 0);
  assert.match(badHand.stderr, /outside task Changes\/areas/i);
  assert.doesNotMatch(badHand.stderr, /policy change/i);
  const holdsAfterBad = JSON.parse(cli(["guard", "list", "--state", "all", "--json"]).stdout);
  assert.equal((holdsAfterBad.rows ?? holdsAfterBad).length, 0, "out-of-area refusal leaves no guard case");

  // Obs 9: guard holds names held senders/sources and points to swarm guard list
  const guardHolds = cli(["guard", "holds"]);
  assert.equal(guardHolds.code, 0);
  assert.match(guardHolds.stdout, /swarm guard list/);

  // Clean commit inside areas + external ../report.md -> hands in cleanly
  git(workDir, env, "reset", "--hard", "HEAD~1");
  fs.writeFileSync(path.join(workDir, "src/convert.mjs"), "export const toF = c => c * 9 / 5 + 32;\nexport const toK = c => c + 273.15;\n");
  git(workDir, env, "add", "src/convert.mjs");
  git(workDir, env, "commit", "-qm", "Add toK");
  const extReport = path.join(path.dirname(workDir), "report.md");
  fs.writeFileSync(extReport, "Added toK and ran test.mjs.\n");
  const goodHand = cli(["task", "hand", implRef, "Added toK", "--file", extReport], { cwd: workDir, extraEnv: kaEnv });
  assert.equal(goodHand.code, 0, goodHand.stderr);

  // Obs 3 & Obs 8: manual verify agent enters, gets invited to waiting proof, proof show prints exact check judge command
  const verifyTalk = path.join(agents, "verify-talk");
  fs.mkdirSync(verifyTalk, { recursive: true });
  fs.writeFileSync(path.join(verifyTalk, "play.jsonl"), JSON.stringify({ who: "person", text: "verify" }) + "\n");
  const kv = JSON.parse(cli(["enter", "--role", "verify", "--zone", "core", "--name", "kv", "--harness", "play", "--talk", "verify-talk", "--json"]).stdout);
  const kvEnv = { SWARM_DOOR: kv.door };
  // Wait briefly for the command check (unit) to complete and auto-invite manual verifier kv
  let proofOut;
  for (let i = 0; i < 20; i++) {
    proofOut = cli(["proof", "show", implRef], { extraEnv: kvEnv });
    if (/\basking\b/.test(proofOut.stdout)) break;
    await new Promise(r => setTimeout(r, 250));
  }
  assert.equal(proofOut.code, 0, proofOut.stderr);
  assert.match(proofOut.stdout, /Verdict: swarm check judge P\d+ clear pass/);
  // Verify manual tester can claim T2 in verify state (dispatch=false) and cannot take ready build tasks
  const takeVerify = cli(["task", "take", implRef], { extraEnv: kvEnv });
  assert.equal(takeVerify.code, 0, takeVerify.stderr);

  // Obs 7: brief() merges duplicate Skills: lists and includes closing instruction
  const { kernel } = await import("../kernel.mjs");
  const h7 = kernel(t);
  await h7.do("zone.open", { words: ["core", "Core"] });
  const b7 = h7.modules.context.brief(h7, { name: "ka", role: "build", zone: "core" }, "Check work", { skills: [{ name: "swarm-task", folder: "/tmp/kit/skills/swarm-task" }] });
  assert.equal((b7.match(/^Skills\b/gm) ?? []).length, 1, "brief must carry one unified Skills list");
  assert.match(b7, /Available skills:/);
  assert.match(b7, /For an unclear detail choose the sensible option/);

  // Obs 10: swarm leave while owning an unfinished task warns and names the released task
  const extraTask = JSON.parse(cli(["task", "add", "Extra work", "--zone", "core", "--json"]).stdout);
  assert.equal(cli(["task", "take", "T" + extraTask.n], { extraEnv: kaEnv }).code, 0);
  const leaveOut = cli(["leave"], { extraEnv: kaEnv });
  assert.equal(leaveOut.code, 0, leaveOut.stderr);
  assert.match(leaveOut.stdout, new RegExp(`released unfinished tasks.*T${extraTask.n}`));
  assert.equal(cli(["leave"], { extraEnv: kvEnv }).code, 0);
});
