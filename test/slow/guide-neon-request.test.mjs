// End-to-end tutorial journey test for docs/guide/request.md & docs/wiki/02-requests-and-tasks.md
// Runs the documented request commands word by word on a fresh isolated board with play.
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
      stdout: execFileSync(process.execPath, [SWARM_BIN, ...args], { cwd, env, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] }),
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

function ptyCli(env, cwd, args, { timeout = 15000 } = {}) {
  const isMac = process.platform === "darwin";
  const cmd = isMac ? "/usr/bin/script" : "script";
  const shellQuote = s => "'" + String(s).replaceAll("'", "'\\''") + "'";
  const argv = isMac
    ? ["-q", "/dev/null", process.execPath, SWARM_BIN, ...args]
    : ["-qec", [process.execPath, SWARM_BIN, ...args].map(shellQuote).join(" "), "/dev/null"];
  try {
    return {
      code: 0,
      stdout: execFileSync(cmd, argv, { cwd, env, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] }),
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
      GIT_AUTHOR_NAME: "Tutorial",
      GIT_AUTHOR_EMAIL: "tutorial@example.invalid",
      GIT_COMMITTER_NAME: "Tutorial",
      GIT_COMMITTER_EMAIL: "tutorial@example.invalid",
    },
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
}

test("tutorial journey: docs/guide/request.md & wiki/02 end-to-end on a fresh board with play", { timeout: 38000 }, async t => {
  const world = await playground();
  trackBoard(world, t);
  const { dir, repo, agents, client } = world;
  const env = { ...world.env, SWARM_LANG: "en" };
  const cli = (...args) => runCli(env, dir, args);

  // Prepare the project repository referenced in request.md §1 & §2
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, "map.mjs"), "export const scale = d => d * 2;\n");
  fs.writeFileSync(path.join(repo, "unit.mjs"), 'import assert from "node:assert/strict";\nimport { scale } from "./map.mjs";\nassert.equal(scale(3), 6);\n');
  git(repo, env, "init", "-qb", "main");
  git(repo, env, "add", ".");
  git(repo, env, "commit", "-qm", "Initial harbour map");

  assert.equal(cli("set", "dispatch", "false").code, 0);
  assert.equal(cli("set", "startGap", "0").code, 0);
  assert.equal(cli("set", "undoFor", "0").code, 0);
  assert.equal(cli("set", "userLanguage", "en").code, 0);
  assert.equal(cli("harness", "try", "play", "--model", "play", "--spend").code, 0);
  fs.writeFileSync(path.join(agents, "atlas.json"), JSON.stringify({ pace: 0, language: "en" }));

  // Wiki 02: swarm guide swarm-plan prints the task book format
  const guideOut = cli("guide", "swarm-plan");
  assert.equal(guideOut.code, 0, guideOut.stderr);
  assert.match(guideOut.stdout, /name: swarm-plan/);

  // §1 Give the project a place
  const zOpen = cli("zone", "open", "harbour", "Harbour map", "--goal", "A map from the ferry into town");
  assert.equal(zOpen.code, 0, zOpen.stderr);
  const rSet = cli("repo", "set", "harbour", "--path", repo, "--base", "main");
  assert.equal(rSet.code, 0, rSet.stderr);

  // §2 Say how the project is checked
  const cAdd = cli("check", "add", "unit: `node unit.mjs` → failed == 0", "--zone", "harbour");
  assert.equal(cAdd.code, 0, cAdd.stderr);
  const cAllow = cli("check", "allow", "C1");
  assert.equal(cAllow.code, 0, cAllow.stderr);
  const cList = cli("check", "list");
  assert.equal(cList.code, 0, cList.stderr);
  assert.match(cList.stdout, /C1/);

  // §3 Write what you want
  const ordered = cli("order", "1. Double the map scale.\n2. Label the markers.\n3. Explain the legend.", "--zone", "harbour");
  assert.equal(ordered.code, 0, ordered.stderr);
  assert.match(ordered.stdout, /T1/);

  // §4 + S2-05: pre-writing harbour:/plans/T1.md as a plain doc does not brick plan load; plan check exits 2 on errors
  const planBad = [
    "# Harbour map",
    "## harbour: Harbour map",
    "### scale: Double the scale",
    "why: Make nearby piers easier to tell apart.",
    "covers: 1",
    "done: clear: Distances scale by 2.",
    "### labels: Label the piers",
    "why: Give every marker a short label.",
    "covers: 2",
    "done: names: Each pier name appears in full."
  ].join("\n") + "\n";
  const planGood = [
    "# Harbour map",
    "## harbour: Harbour map",
    "### scale: Double the scale",
    "type: research",
    "why: Make nearby piers easier to tell apart.",
    "covers: 1",
    "done: clear: Distances scale by 2.",
    "### labels: Label the piers",
    "type: research",
    "why: Give every marker a short label.",
    "covers: 2",
    "done: names: Each pier name appears in full.",
    "### legend: Explain the legend",
    "type: research",
    "why: Describe what the two symbols mean.",
    "covers: 3",
    "done: meaning: A newcomer can tell a pier from a route.",
    "### pocket: Make a pocket index",
    "type: research",
    "why: Optional follow-up index.",
    "done: order: Piers are listed alphabetically."
  ].join("\n") + "\n";
  fs.writeFileSync(path.join(dir, "plan-bad.md"), planBad);
  fs.writeFileSync(path.join(dir, "plan-good.md"), planGood);

  assert.equal(cli("write", "harbour:/plans/T1.md", "plan-good.md").code, 0);
  const badCheck = cli("plan", "check", "plan-bad.md", "--request", "T1");
  assert.equal(badCheck.code, 2, "plan check exits 2 when a point is uncovered");
  assert.match(badCheck.stdout, /no task covers point 3/i);
  const badCheckJson = cli("plan", "check", "plan-bad.md", "--request", "T1", "--json");
  assert.equal(badCheckJson.code, 2, "plan check --json also exits 2 on errors");

  const loaded = cli("plan", "load", "plan-good.md", "--request", "T1");
  assert.equal(loaded.code, 0, loaded.stderr);
  assert.doesNotMatch(loaded.stdout, /go on:.*--json/, "write verb never prints broken --json re-run hint");

  // §4 Read the plan & inspect tasks
  assert.equal(cli("read", "harbour:/plans/T1.md").code, 0);
  assert.equal(cli("task", "list", "--all", "--chain", "T2").code, 0);
  assert.equal(cli("task", "graph").code, 0);

  // §6 + S2-03 + S2-02: modify, append, and drop points AFTER plan load; task show reflects live versions
  const pSet = cli("point", "set", "T1", "3", "Explain the legend and both symbols.", "--base", "1");
  assert.equal(pSet.code, 0, pSet.stderr);
  const showAfterSet = cli("task", "show", "T1");
  assert.equal(showAfterSet.code, 0, showAfterSet.stderr);
  assert.match(showAfterSet.stdout, /3@2\. Explain the legend and both symbols\./);

  const addedOrder = cli("order", "Say when the kiosk opens", "--request", "T1");
  assert.equal(addedOrder.code, 0, addedOrder.stderr);
  const pDrop = cli("point", "drop", "T1", "4", "Keep kiosk hours for later", "--base", "1");
  assert.equal(pDrop.code, 0, pDrop.stderr);

  // Hold the un-covering task (pocket) while letting real play agents complete scale, labels, legend!
  assert.equal(cli("task", "hold", "pocket", "Hold optional index to test immediate acceptance").code, 0);
  const planV2 = planGood.replace("covers: 3", "covers: 3@2");
  fs.writeFileSync(path.join(dir, "plan-v2.md"), planV2);
  assert.equal(cli("plan", "load", "plan-v2.md", "--request", "T1", "--base", "2").code, 0);

  // Start dispatch with real play agents to build & verify scale, labels, legend
  assert.equal(cli("set", "dispatch", "true").code, 0);
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(18000)]);
  let reviewNotice = null;
  for await (const e of client.follow({ since: 0 }, { signal })) {
    if (["session.failed", "hub.fault"].includes(e.kind)) {
      assert.fail(e.kind + " " + e.ref + ": " + e.text);
    }
    if (e.kind === "notice.raised" || e.kind === "task.done") {
      const listed = JSON.parse(cli("notice", "list", "--mine", "--json").stdout);
      reviewNotice = (listed.rows ?? []).find(n => n.type === "finished" && n.state === "open");
      if (reviewNotice) break;
    }
  }
  assert.ok(reviewNotice, "S1-06(2): acceptance notice appears as soon as all points finish, even while pocket is held");
  const pocketRow = JSON.parse(cli("task", "show", "pocket", "--json").stdout);
  assert.equal(pocketRow.state, "ready", "human task hold keeps subtask state unchanged while paused");
  assert.equal(pocketRow.paused, true, "unrelated subtask stayed paused while acceptance became available");
  assert.equal(pocketRow.owner, undefined, "paused unrelated subtask was never dispatched");

  // §8 Inspect and accept from an interactive terminal
  const shownNotice = ptyCli(env, dir, ["notice", "show", "N" + reviewNotice.id]);
  assert.equal(shownNotice.code, 0, shownNotice.stderr);
  const settled = ptyCli(env, dir, ["settle", "N" + reviewNotice.id, "accept"]);
  assert.equal(settled.code, 0, settled.stderr);
  const finalPoints = JSON.parse(cli("point", "list", "T1", "--json").stdout);
  assert.ok(finalPoints.filter(p => p.n !== "4").every(p => p.state === "accepted"), "points 1-3 accepted");

  // S5-04: accepted points refuse silent point set/drop/mark with reopen/order guidance
  const refusedSet = cli("point", "set", "T1", "3", "Silent edit after acceptance", "--base", "2");
  assert.equal(refusedSet.code, 5, "accepted point set refused with state error");
  assert.match(refusedSet.stderr + refusedSet.stdout, /swarm point reopen T1 3/);
  const refusedDrop = cli("point", "drop", "T1", "3", "Try dropping accepted", "--base", "2");
  assert.equal(refusedDrop.code, 5, "accepted point drop refused with state error");
  assert.match(refusedDrop.stderr + refusedDrop.stdout, /swarm point reopen T1 3/);

  // Reopening point 3 updates task show live
  const reopened = cli("point", "reopen", "T1", "3", "Include night ferry marker.", "--base", "2");
  assert.equal(reopened.code, 0, reopened.stderr);
  const showAfterReopen = cli("task", "show", "T1");
  assert.match(showAfterReopen.stdout, /3@3\./);
});
