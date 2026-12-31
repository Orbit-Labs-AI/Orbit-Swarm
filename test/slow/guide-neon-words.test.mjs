// End-to-end tutorial & language journey test for docs/guide/connect.md, docs/guide/request.md,
// Chinese terminal localization (S4-05/S1-09), and permission notice show (S5-05).
import "../home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CODE } from "../../core/paths.mjs";

import { testOwnerEnv, trackFolder } from "../cleanup.mjs";

const BIN = path.join(CODE, "bin", "swarm");
const INSTALL_SH = path.join(CODE, "install.sh");

function baseEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:PI_|SWARM_|ORBIT_|REX_)/.test(key)) delete env[key];
  }
  return { ...env, ...testOwnerEnv(), SWARM_DEMO: "1", ...extra };
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function runCmd(cmd, args, { env, cwd, timeout = 20000 } = {}) {
  try {
    return {
      code: 0,
      stdout: execFileSync(cmd, args, { cwd, env, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] }),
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

const swarm = (env, args, opts = {}) => runCmd(process.execPath, [BIN, ...args], { env, ...opts });

test("S4-05 & S1-09 install.sh and CLI terminal commands follow LANG=zh_CN.UTF-8", () => {
  const zhEnv = baseEnv({ LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8" });
  const enEnv = baseEnv({ LANG: "en_US.UTF-8", LC_ALL: "C" });

  const shZh = runCmd("/bin/sh", [INSTALL_SH, "--help"], { env: zhEnv });
  assert.equal(shZh.code, 0);
  assert.match(shZh.stdout, /用法：/);
  assert.doesNotMatch(shZh.stdout, /代理程序/);

  const shEn = runCmd("/bin/sh", [INSTALL_SH, "--help"], { env: enEnv });
  assert.equal(shEn.code, 0);
  assert.match(shEn.stdout, /Usage:/);

  const helpZh = swarm(zhEnv, ["help"]);
  assert.equal(helpZh.code, 0);
  assert.match(helpZh.stdout, /用法|常用命令|帮助/);
  assert.doesNotMatch(helpZh.stdout, /代理程序/);

  const unZh = swarm(zhEnv, ["uninstall", "--help"]);
  assert.equal(unZh.code, 0);
  assert.match(unZh.stdout, /卸载/);
});

test("connect.md & request.md commands walk word by word on a fresh board with play and ZH hints", { timeout: 55000 }, async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-gwords-"));
  trackFolder(base, t);
  const rootDir = path.join(base, "board"), home = path.join(base, "home"), repo = path.join(base, "harbour");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  const port = await freePort();
  const env = baseEnv({ HOME: home, SWARM_HOME: home, SWARM_ROOT: rootDir, SWARM_PORT: String(port), LANG: "en_US.UTF-8", SWARM_LANG: "en" });
  const zhEnv = { ...env, LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8", SWARM_LANG: "zh-CN" };

  t.after(() => {
    swarm(env, ["down", "--agents"], { timeout: 15000 });
    fs.rmSync(base, { recursive: true, force: true });
  });

  // Initialize sample Git repository for request.md §1-§2
  const gitEnv = { ...env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
  assert.equal(runCmd("git", ["init", "-b", "main"], { cwd: repo, env: gitEnv }).code, 0);
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "harbour", scripts: { test: "node -e 'process.exit(0)'" } }) + "\n");
  fs.writeFileSync(path.join(repo, "map.mjs"), "export const scale = 1;\n");
  assert.equal(runCmd("git", ["add", "."], { cwd: repo, env: gitEnv }).code, 0);
  assert.equal(runCmd("git", ["commit", "-m", "Start a map"], { cwd: repo, env: gitEnv }).code, 0);

  // Start board in ZH terminal and verify localized up + status alias hint
  const upZh = swarm(zhEnv, ["up"]);
  assert.equal(upZh.code, 0, upZh.stderr || upZh.stdout);
  assert.match(upZh.stdout, /看板|已启动|运行中|http:\/\//);

  const statusZh = swarm(zhEnv, ["status"]);
  assert.equal(statusZh.code, 0, statusZh.stderr || statusZh.stdout);
  assert.match(statusZh.stderr + statusZh.stdout, /status 的正式命令为 state/);

  // connect.md §§1-6 commands on fresh board with play
  const conn = swarm(env, ["connect", "--no-try"]);
  assert.equal(conn.code, 0, conn.stderr || conn.stdout);

  const modList = swarm(env, ["model", "list"]);
  assert.equal(modList.code, 0, modList.stderr || modList.stdout);

  const tryPlay = swarm(env, ["harness", "try", "play", "--model", "Play", "--spend"]);
  assert.equal(tryPlay.code, 0, tryPlay.stderr || tryPlay.stdout);

  const hList = swarm(env, ["harness", "list"]);
  assert.equal(hList.code, 0, hList.stderr || hList.stdout);
  assert.match(hList.stdout, /Play/i);

  const prefAdd = swarm(env, ["prefer", "add", "type == 'docs'", "--first", "play", "--why", "It writes well and costs little."]);
  assert.equal(prefAdd.code, 0, prefAdd.stderr || prefAdd.stdout);
  const prefList = swarm(env, ["prefer", "list"]);
  assert.equal(prefList.code, 0, prefList.stderr || prefList.stdout);
  assert.match(prefList.stdout, /type == 'docs'/);

  assert.equal(swarm(env, ["set", "dayBudget", "$20"]).code, 0);
  assert.equal(swarm(env, ["harness", "set", "play", "--most", "2"]).code, 0);
  assert.equal(swarm(env, ["zone", "open", "piers", "Names of the piers"]).code, 0);

  // request.md §§1-6 commands word by word
  const zOpen = swarm(env, ["zone", "open", "harbour", "Harbour map", "--goal", "A map from the ferry into town"]);
  assert.equal(zOpen.code, 0, zOpen.stderr || zOpen.stdout);
  assert.match(zOpen.stdout, /harbour is open: Harbour map/);

  const repoSet = swarm(env, ["repo", "set", "harbour", "--path", repo, "--base", "main"]);
  assert.equal(repoSet.code, 0, repoSet.stderr || repoSet.stdout);
  assert.match(repoSet.stdout, /harbour\/default tracks main/);

  const chkAdd = swarm(env, ["check", "add", "unit: `npm test` → failed == 0 (read tests)", "--zone", "harbour"]);
  assert.equal(chkAdd.code, 0, chkAdd.stderr || chkAdd.stdout);
  const chkAllow = swarm(env, ["check", "allow", "C1"]);
  assert.equal(chkAllow.code, 0, chkAllow.stderr || chkAllow.stdout);

  const ord = swarm(env, ["order", "1. Double the map scale.\n2. Label the markers.\n3. Explain the legend.", "--zone", "harbour"]);
  assert.equal(ord.code, 0, ord.stderr || ord.stdout);
  assert.match(ord.stdout, /T1 goes to the planner/);

  // Incomplete task book must exit 2
  const badPlan = path.join(base, "bad.md");
  fs.writeFileSync(badPlan, `## harbour: Harbour map
### coastline: Print the harbour map
#### zoom: Double the scale
covers: 1, 2
done when:
- clear: Scale doubled.
`);
  const badCheck = swarm(env, ["plan", "check", badPlan, "--request", "T1"]);
  assert.equal(badCheck.code, 2, badCheck.stderr || badCheck.stdout);
  assert.match(badCheck.stderr + badCheck.stdout, /point 3/);

  // Valid task book passes plan check and loads cleanly
  const goodPlan = path.join(base, "book.md");
  fs.writeFileSync(goodPlan, `# Harbour map
## harbour: Harbour map
### coastline: Print the harbour map
why: Keep map distances and labels in step.
done: chart: Both piers can be located without a key.
#### zoom: Double the scale
areas: map.mjs
covers: 1
done when:
- clear: Scale doubled.
#### pins: Label the piers
areas: pins.mjs
covers: 2, 3
done when:
- names: Piers and legend labelled.
`);
  const goodCheck = swarm(env, ["plan", "check", goodPlan, "--request", "T1"]);
  assert.equal(goodCheck.code, 0, goodCheck.stderr || goodCheck.stdout);
  const loaded = swarm(env, ["plan", "load", goodPlan, "--request", "T1"]);
  assert.equal(loaded.code, 0, loaded.stderr || loaded.stdout);

  const readPlan = swarm(env, ["read", "harbour:/plans/T1.md"]);
  assert.equal(readPlan.code, 0, readPlan.stderr || readPlan.stdout);
  assert.match(readPlan.stdout, /Double the scale/);

  // S5-08(2): plan artifact lead uses the human title, never raw "areas:" or "why:" lines
  const fList = swarm(env, ["file", "list", "--zone", "harbour", "--json"]);
  assert.equal(fList.code, 0, fList.stderr || fList.stdout);
  const planFile = JSON.parse(fList.stdout).rows?.find(r => r.kind === "plan");
  assert.ok(planFile, "plan artifact is listed in library");
  assert.equal(planFile.lead, "Harbour map");

  // request.md §6 point set / order --request / point drop & README halt / halt --off
  const pSet = swarm(env, ["point", "set", "T1", "3", "Explain the legend and both symbols.", "--base", "1"]);
  assert.equal(pSet.code, 0, pSet.stderr || pSet.stdout);
  const tShow = swarm(env, ["task", "show", "T1"]);
  assert.equal(tShow.code, 0, tShow.stderr || tShow.stdout);
  assert.match(tShow.stdout, /Explain the legend and both symbols\./);

  const pAdd = swarm(env, ["order", "Say when the kiosk opens", "--request", "T1"]);
  assert.equal(pAdd.code, 0, pAdd.stderr || pAdd.stdout);
  const pDrop = swarm(env, ["point", "drop", "T1", "2", "The labels stay as they are", "--base", "1"]);
  assert.equal(pDrop.code, 0, pDrop.stderr || pDrop.stdout);

  assert.equal(swarm(env, ["halt", "harbour"]).code, 0);
  assert.equal(swarm(env, ["halt", "--off"]).code, 0);

  // Clean ZH shutdown
  const downZh = swarm(zhEnv, ["down", "--agents"]);
  assert.equal(downZh.code, 0, downZh.stderr || downZh.stdout);
  assert.match(downZh.stdout, /已停止|停止|看板/);
});
