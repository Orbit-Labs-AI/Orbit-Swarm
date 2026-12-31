// End-to-end tutorial journey test for checks, --into main delivery, local permissions and inbox,
// and terminal acceptance (docs/guide/request.md, docs/guide/answer.md, docs/wiki/03-checks-and-landing.md).
import "../home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cli, envOf, freePort, makeTemp, parse, SWARM_BIN, waitFor } from "../session-way-help.mjs";

function git(cwd, env, ...args) {
  return execFileSync("git", args, {
    cwd,
    env: {
      ...env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
}

function ptyCli(env, args, { timeout = 15000 } = {}) {
  const isMac = process.platform === "darwin";
  const cmd = isMac ? "/usr/bin/script" : "script";
  const shellQuote = s => "'" + String(s).replaceAll("'", "'\\''") + "'";
  const argv = isMac
    ? ["-q", "/dev/null", SWARM_BIN, ...args]
    : ["-qec", [SWARM_BIN, ...args].map(shellQuote).join(" "), "/dev/null"];
  try {
    return {
      code: 0,
      stdout: execFileSync(cmd, argv, { env, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] }),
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

test("tutorial journey: checks, --into main delivery, asks and inbox, and terminal acceptance", { timeout: 60000 }, async t => {
  const tmp = makeTemp(t, "sw-accept-");
  const root = path.join(tmp, "h");
  const repo = path.join(tmp, "units-kit");
  const port = await freePort();
  const env = envOf(root, port, { SWARM_LANG: "en" });

  // Prepare a real local repository with main checked out
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.writeFileSync(path.join(repo, "src", "convert.mjs"), "export const kmToM = km => km * 1000;\n");
  fs.writeFileSync(path.join(repo, "unit.mjs"),
    'import assert from "node:assert/strict";\nimport { kmToM } from "./src/convert.mjs";\nassert.equal(kmToM(2), 2000);\nconsole.log("ok");\n');
  git(repo, env, "init", "-b", "main");
  git(repo, env, "add", ".");
  git(repo, env, "commit", "-m", "Initial units kit");
  const initialSha = git(repo, env, "rev-parse", "HEAD");

  try {
    assert.equal(cli(env, ["up"]).code, 0);
    assert.equal(cli(env, ["set", "dispatch", "false"]).code, 0);
    assert.equal(cli(env, ["zone", "open", "units", "Units"]).code, 0);

    // --- S2-07: repo set --into main warns while main is checked out; repo show prints full details ---
    const repoSet = cli(env, ["repo", "set", "units", "--path", repo, "--base", "main", "--into", "main"]);
    assert.equal(repoSet.code, 0, repoSet.stderr);
    assert.ok(repoSet.stdout.includes("checked out") || repoSet.stdout.includes("refs/swarm/main"), repoSet.stdout);
    assert.ok(repoSet.stdout.includes("git merge --ff-only refs/swarm/main"), repoSet.stdout);

    const repoShow = cli(env, ["repo", "show", "--zone", "units"]);
    assert.equal(repoShow.code, 0, repoShow.stderr);
    assert.ok(repoShow.stdout.includes("units/default"), repoShow.stdout);
    assert.ok(repoShow.stdout.includes("refs/swarm/main"), repoShow.stdout);
    assert.ok(repoShow.stdout.includes(repo), repoShow.stdout);
    assert.ok(repoShow.stdout.includes("git merge --ff-only refs/swarm/main"), repoShow.stdout);

    // --- S2-06: check add without --covers -> check try fails synchronously without trouble; check set stages; check run previews dirty tree ---
    const chkAdd = cli(env, ["check", "add", "unit: `node unit.mjs`", "--zone", "units"]);
    assert.equal(chkAdd.code, 0, chkAdd.stderr);
    assert.equal(cli(env, ["check", "allow", "C1"]).code, 0);
    assert.ok(await waitFor(() => parse(cli(env, ["check", "show", "C1", "--json"]).stdout)?.state === "on", 15000),
      "C1 did not become active after 3 trial runs: " + cli(env, ["check", "show", "C1", "--json"]).stdout);

    const chkTry = cli(env, ["check", "try", "C1"]);
    assert.notEqual(chkTry.code, 0, "check try without --covers must fail synchronously");
    assert.match(chkTry.stdout + chkTry.stderr, /--covers|swarm check set C1 --covers/);
    assert.deepEqual(parse(cli(env, ["trouble", "list", "--json"]).stdout)?.rows, []);

    const chkFaults = cli(env, ["check", "show", "C1", "--faults"]);
    assert.equal(chkFaults.code, 0, chkFaults.stderr);
    assert.ok(chkFaults.stdout.trim().length > 0, "check show --faults should explain status");

    const chkSet = cli(env, ["check", "set", "C1", "--covers", "src/"]);
    assert.equal(chkSet.code, 0, chkSet.stderr);

    // --- S2-08: permission ask with play story.json -> agent asks & notice list show action/command/folder; inbox clears after answer ---
    const permDir = path.join(root, "agents", "perm-bot");
    fs.mkdirSync(permDir, { recursive: true });
    fs.writeFileSync(path.join(permDir, "story.json"), JSON.stringify([
      { ask: { title: "Run npm audit", tool: "exec", rawInput: "npm audit" }, say: "Audit complete." }
    ]));
    const startPerm = cli(env, ["agent", "start", "Audit packages", "--zone", "units", "--name", "perm-bot", "--harness", "play"]);
    assert.equal(startPerm.code, 0, startPerm.stderr);
    assert.ok(await waitFor(() => (parse(cli(env, ["agent", "asks", "--json"]).stdout) ?? []).length === 1, 10000));

    const asksOut = cli(env, ["agent", "asks"]);
    assert.equal(asksOut.code, 0, asksOut.stderr);
    assert.match(asksOut.stdout, /perm-bot\s+1:1/);
    assert.ok(asksOut.stdout.includes("Run npm audit"), asksOut.stdout);
    assert.ok(asksOut.stdout.includes("command: npm audit"), asksOut.stdout);
    assert.ok(asksOut.stdout.includes("folder:"), asksOut.stdout);
    assert.ok(asksOut.stdout.includes("swarm agent allow perm-bot --ask 1:1"), asksOut.stdout);
    assert.ok(asksOut.stdout.includes("swarm agent refuse perm-bot --ask 1:1"), asksOut.stdout);

    const { SWARM_LANG: _ignoredLang, ...envBoardLang } = env;
    assert.equal(cli(env, ["set", "userLanguage", "zh"]).code, 0);
    const asksZh = cli(envBoardLang, ["agent", "asks"]);
    assert.equal(cli(env, ["set", "userLanguage", "en"]).code, 0);
    assert.equal(asksZh.code, 0, asksZh.stderr);
    assert.ok(asksZh.stdout.includes("命令: npm audit"), asksZh.stdout);
    assert.ok(asksZh.stdout.includes("目录:"), asksZh.stdout);

    const noticesWithPerm = cli(env, ["notice", "list"]);
    assert.equal(noticesWithPerm.code, 0, noticesWithPerm.stderr);
    assert.ok(noticesWithPerm.stdout.includes("perm-bot requests permission: Run npm audit"), noticesWithPerm.stdout);

    // S2-08 + S2-04: local owner notice show includes command/folder; settling a device-proof notice from terminal
    // prints a plain browser hint (never 'device proof'), and swarm open N<id> targets that notice directly.
    const permNotice = (parse(cli(env, ["notice", "list", "--json"]).stdout)?.rows ?? []).find(n => n.type === "permission");
    assert.ok(permNotice?.id, "permission notice must exist");
    const permShow = cli(env, ["notice", "show", "N" + permNotice.id]);
    assert.equal(permShow.code, 0, permShow.stderr);
    assert.ok(permShow.stdout.includes("npm audit"), permShow.stdout);

    const ptyPerm = ptyCli(env, ["settle", "N" + permNotice.id, "once"]);
    assert.equal(ptyPerm.code, 4, ptyPerm.stdout + ptyPerm.stderr);
    const permOut = ptyPerm.stdout + ptyPerm.stderr;
    assert.ok(permOut.includes("This one is answered in the browser, where you are signed in: swarm open N" + permNotice.id), permOut);
    assert.doesNotMatch(permOut, /device proof/i);

    const openLink = cli(env, ["open", "N" + permNotice.id, "--no-browser"]);
    assert.equal(openLink.code, 0, openLink.stderr);
    assert.match(openLink.stdout.trim(), new RegExp("^http://(?:localhost|127\\.0\\.0\\.1):\\d+/enter#[^#]+#/notices\\?item=" + permNotice.id + "$"));

    const allowRes = cli(env, ["agent", "allow", "perm-bot", "--ask", "1:1"]);
    assert.equal(allowRes.code, 0, allowRes.stderr);
    assert.ok(allowRes.stdout.includes("perm-bot"), allowRes.stdout);
    assert.ok(await waitFor(() => parse(cli(env, ["agent", "show", "perm-bot", "--json"]).stdout)?.state === "idle", 10000));

    // Question from perm-bot to @user -> answer clears unread and stops showing (swarm answer N "…")
    const permEnv = envOf(root, port, { SWARM_LANG: "en", SWARM_DOOR: path.join(permDir, ".door", "socket") });
    const asked = cli(permEnv, ["ask", "@user Start at Bay or Cove?", "--propose", "Bay.", "--json"]);
    assert.equal(asked.code, 0, asked.stderr);
    const qMsgId = parse(asked.stdout)?.id;
    assert.ok(qMsgId, asked.stdout);

    const inboxBefore = cli(env, ["inbox"]);
    assert.equal(inboxBefore.code, 0, inboxBefore.stderr);
    assert.ok(inboxBefore.stdout.includes('(swarm answer ' + qMsgId + ' "…")'), inboxBefore.stdout);

    const answered = cli(env, ["answer", String(qMsgId), "Start at Bay"]);
    assert.equal(answered.code, 0, answered.stderr);

    const inboxAfter = cli(env, ["inbox"]);
    assert.equal(inboxAfter.code, 0, inboxAfter.stderr);
    assert.ok(inboxAfter.stdout.includes("question (answered)"), inboxAfter.stdout);
    assert.ok(!inboxAfter.stdout.includes("(swarm answer " + qMsgId), inboxAfter.stdout);
    const digestAfter = cli(env, ["inbox", "--digest"]);
    assert.equal(digestAfter.code, 0, digestAfter.stderr);
    assert.ok(!digestAfter.stdout.includes("Start at Bay or Cove?"), digestAfter.stdout);
    assert.equal(cli(env, ["agent", "close", "perm-bot"]).code, 0);

    // --- S2-04 + S2-06 dirty preview + S2-07 landing delivery: order -> plan -> task -> dirty check run -> hand in -> land -> finished notice -> PTY settle ---
    const ord = cli(env, ["order", "1. Add meters to km helper", "--zone", "units", "--json"]);
    assert.equal(ord.code, 0, ord.stderr);
    const req = parse(ord.stdout);
    assert.ok(req?.id, ord.stdout);

    const startPlanner = cli(env, [
      "agent", "start", "Plan units request", "--zone", "units",
      "--name", "planner", "--task", req.id, "--harness", "play"
    ]);
    assert.equal(startPlanner.code, 0, startPlanner.stderr);
    assert.ok(await waitFor(() => parse(cli(env, ["agent", "show", "planner", "--json"]).stdout)?.state === "idle", 10000));

    const taskAdd = cli(env, [
      "task", "add", "Add meters to km helper", "--zone", "units", "--parent", req.id,
      "--line", "branch: units/m-to-km", "--line", "covers: 1@1", "--line", "done: \x60node unit.mjs\x60", "--json"
    ]);
    assert.equal(taskAdd.code, 0, taskAdd.stderr);
    const workTask = parse(taskAdd.stdout);
    assert.ok(workTask?.n, taskAdd.stdout);
    assert.equal(workTask.state, "ready", taskAdd.stdout);

    const startWorker = cli(env, [
      "agent", "start", "Implement helper", "--zone", "units",
      "--name", "builder", "--task", "T" + workTask.n, "--harness", "play"
    ]);
    assert.equal(startWorker.code, 0, startWorker.stderr);
    assert.ok(await waitFor(() => parse(cli(env, ["agent", "show", "builder", "--json"]).stdout)?.state === "idle", 10000));
    const builderInfo = parse(cli(env, ["agent", "show", "builder", "--json"]).stdout);
    assert.ok(builderInfo?.cwd, "builder must have a worktree cwd");

    // S2-06: uncommitted edit in builder worktree -> swarm check run T<n> succeeds via preview without mutating tree
    const convertFile = path.join(builderInfo.cwd, "src", "convert.mjs");
    const unitFile = path.join(builderInfo.cwd, "unit.mjs");
    fs.writeFileSync(convertFile, "export const kmToM = km => km * 1000;\nexport const mToKm = m => m / 1000;\n");
    fs.writeFileSync(unitFile,
      'import assert from "node:assert/strict";\nimport { kmToM, mToKm } from "./src/convert.mjs";\nassert.equal(kmToM(2), 2000);\nassert.equal(mToKm(500), 0.5);\nconsole.log("ok");\n');

    const builderEnv = envOf(root, port, { SWARM_LANG: "en", SWARM_DOOR: path.join(root, "agents", "builder", ".door", "socket") });
    const dirtyRun = cli(builderEnv, ["check", "run", "T" + workTask.n]);
    assert.equal(dirtyRun.code, 0, dirtyRun.stdout + dirtyRun.stderr);
    assert.match(git(builderInfo.cwd, env, "status", "--short"), /convert\.mjs/, "preview must not touch working tree");

    // Commit and hand in -> command check passes -> lands to refs/swarm/main (leaving checked-out main untouched!) -> finished notice raised
    git(builderInfo.cwd, env, "add", ".");
    git(builderInfo.cwd, env, "commit", "-m", "Add mToKm helper");
    const handed = cli(builderEnv, ["task", "hand", "T" + workTask.n, "Added mToKm helper and unit test."]);
    assert.equal(handed.code, 0, handed.stdout + handed.stderr);
    assert.equal(cli(env, ["agent", "close", "builder"]).code, 0);

    // Wait for landing, local delivery, and finished review notice
    let finNotice = null, delivered = null;
    const landedOk = await waitFor(() => {
      const listed = parse(cli(env, ["notice", "list", "--json"]).stdout);
      finNotice = (listed?.rows ?? []).find(n => n.type === "finished");
      const reposRaw = parse(cli(env, ["repo", "show", "--zone", "units", "--json"]).stdout);
      const repos = Array.isArray(reposRaw) ? reposRaw : reposRaw?.rows ?? [];
      delivered = repos[0]?.delivered ?? null;
      return Boolean(finNotice && delivered);
    }, 20000);
    assert.ok(landedOk, "finished notice and local delivery did not complete: " + JSON.stringify({
      finNotice,
      delivered,
      repoShow: cli(env, ["repo", "show", "--zone", "units", "--json"]).stdout,
      task: cli(env, ["task", "show", "T" + workTask.n, "--json"]).stdout,
      landings: cli(env, ["landing", "list", "--json"]).stdout,
    }));

    // S2-07: refs/swarm/main advanced, checked-out main stayed at initialSha, and repo show + notice report checked_out
    const deliveredSha = git(repo, env, "rev-parse", "refs/swarm/main");
    assert.notEqual(deliveredSha, initialSha);
    assert.equal(git(repo, env, "rev-parse", "refs/heads/main"), initialSha);
    const repoAfter = cli(env, ["repo", "show", "--zone", "units"]);
    assert.ok(repoAfter.stdout.includes("checked out, not advanced"), repoAfter.stdout);
    assert.equal(cli(env, ["set", "userLanguage", "zh"]).code, 0);
    const repoAfterZh = cli(envBoardLang, ["repo", "show", "--zone", "units"]);
    assert.equal(cli(env, ["set", "userLanguage", "en"]).code, 0);
    assert.equal(repoAfterZh.code, 0, repoAfterZh.stderr);
    assert.ok(repoAfterZh.stdout.includes("当前已检出，未自动推进"), repoAfterZh.stdout);
    assert.ok(repoAfterZh.stdout.includes("目标引用: refs/swarm/main"), repoAfterZh.stdout);
    const noticesAfterLand = cli(env, ["notice", "list"]).stdout;
    assert.ok(noticesAfterLand.includes("Updated refs/swarm/main; main was not advanced"), noticesAfterLand);

    // S2-04: notice show prints structured points in EN/ZH with verifier (never author 'builder') and auto-marks notice_seen
    const shownFin = cli(env, ["notice", "show", "N" + finNotice.id]);
    assert.equal(shownFin.code, 0, shownFin.stderr);
    assert.ok(shownFin.stdout.includes("Points:"), shownFin.stdout);
    assert.ok(shownFin.stdout.includes("checks 1/1 by hub"), shownFin.stdout);
    assert.ok(!shownFin.stdout.includes("by builder"), shownFin.stdout);
    assert.ok(shownFin.stdout.includes("swarm settle N" + finNotice.id + " accept"), shownFin.stdout);
    assert.equal(cli(env, ["set", "userLanguage", "zh"]).code, 0);
    const shownFinZh = cli(envBoardLang, ["notice", "show", "N" + finNotice.id]);
    assert.equal(cli(env, ["set", "userLanguage", "en"]).code, 0);
    assert.equal(shownFinZh.code, 0, shownFinZh.stderr);
    assert.ok(shownFinZh.stdout.includes("条目："), shownFinZh.stdout);
    assert.ok(shownFinZh.stdout.includes("检查 1/1，hub"), shownFinZh.stdout);
    assert.ok(shownFinZh.stdout.includes("swarm settle N" + finNotice.id + " accept"), shownFinZh.stdout);

    // Non-TTY settle fails with clear terminal-or-board message
    const nonTty = cli(env, ["settle", "N" + finNotice.id, "accept", "Looks good"]);
    assert.equal(nonTty.code, 4, nonTty.stdout + nonTty.stderr);
    assert.match(nonTty.stdout + nonTty.stderr, /answer at the local terminal or on the board/);

    // Real PTY settle succeeds immediately WITHOUT separate notice seen or --rev!
    const ptyAccept = ptyCli(env, ["settle", "N" + finNotice.id, "accept", "Looks good"]);
    assert.equal(ptyAccept.code, 0, ptyAccept.stdout + ptyAccept.stderr);
    assert.ok(ptyAccept.stdout.includes("N" + finNotice.id + " settled"), ptyAccept.stdout);

    // S2-04: decide question -> notice show auto-marks seen -> PTY settle --yours works without notice seen!
    const qNeed = cli(env, [
      "need", "decide", "Which scale?", "--zone", "units", "--why", "Pick scale.",
      "--option", "a|Metric|Standard", "--option", "b|Imperial|Local",
      "--recommend", "a", "--because", "Standard.", "--json"
    ]);
    assert.equal(qNeed.code, 0, qNeed.stderr);
    const qNoticeId = parse(qNeed.stdout)?.id;
    assert.ok(qNoticeId, qNeed.stdout);

    const shownQ = cli(env, ["notice", "show", "N" + qNoticeId]);
    assert.equal(shownQ.code, 0, shownQ.stderr);
    assert.ok(shownQ.stdout.includes("Metric (recommended)"), shownQ.stdout);
    assert.ok(shownQ.stdout.includes("swarm settle N" + qNoticeId), shownQ.stdout);

    const ptyYours = ptyCli(env, ["settle", "N" + qNoticeId, "--yours"]);
    assert.equal(ptyYours.code, 0, ptyYours.stdout + ptyYours.stderr);
    assert.ok(ptyYours.stdout.includes("N" + qNoticeId + " settled"), ptyYours.stdout);

    // S2-04: help settle has accurate flag glosses
    const helpSettle = cli(env, ["help", "settle"]);
    assert.equal(helpSettle.code, 0, helpSettle.stderr);
    assert.match(helpSettle.stdout, /--yours\s+Let the agent decide/);
    assert.match(helpSettle.stdout, /--point\s+Send back a point/);

    // S2-06: approve staged C1 v2 (--covers src/) -> activates -> check try queues cleanly
    assert.equal(cli(env, ["check", "allow", "C1"]).code, 0);
    assert.ok(await waitFor(() => {
      const c = parse(cli(env, ["check", "show", "C1", "--json"]).stdout);
      return c?.state === "on" && c?.version === 2 && c?.covers?.includes("src/");
    }, 20000), "C1 v2 with --covers src/ did not activate");
    const chkTryOk = cli(env, ["check", "try", "C1", "--faults", "1"]);
    assert.equal(chkTryOk.code, 0, chkTryOk.stdout + chkTryOk.stderr);
    assert.match(chkTryOk.stdout, /Planted-fault trial queued for C1/);

    // No hub troubles opened anywhere along the entire journey
    assert.deepEqual(parse(cli(env, ["trouble", "list", "--json"]).stdout)?.rows, []);
  } finally {
    cli(env, ["down", "--agents"]);
  }
});
