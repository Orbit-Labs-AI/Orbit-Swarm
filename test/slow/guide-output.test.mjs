// End-to-end tutorial walk for CLI outputs and EN/ZH help on a fresh board with play.
import "../home.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { testOwnerEnv, trackFolder } from "../cleanup.mjs";

const exec = promisify(execFile);
const SWARM = path.resolve(import.meta.dirname, "../../bin/swarm");

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(err => err ? reject(err) : resolve(port));
    });
    s.on("error", reject);
  });
}

test("guide-output: CLI outputs and EN/ZH help hold on a fresh board with play", { timeout: 35000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-guide-output-"));
  trackFolder(dir, t);
  const root = path.join(dir, "root");
  const home = path.join(dir, "home");
  const work = path.join(dir, "work");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  const port = await freePort();
  const baseEnv = {
    ...testOwnerEnv(),
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: dir,
    SWARM_ROOT: root,
    SWARM_PORT: String(port),
    SWARM_DEMO: "1",
    LANG: "en_US.UTF-8",
    SWARM_LANG: "en"
  };
  const run = async (args, extraEnv = {}, cwd = work) => {
    const { stdout, stderr } = await exec(process.execPath, [SWARM, ...args], {
      cwd, env: { ...baseEnv, ...extraEnv }, timeout: 15000
    });
    return { stdout: stdout.trim(), stderr: stderr.trim() };
  };

  t.after(async () => {
    try { await run(["down", "--agents"]); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Offline EN and ZH help before hub starts
  const helpGuide = await run(["help", "guide"]);
  assert.equal(helpGuide.stdout.split("swarm guide swarm-start").length - 1, 1);
  const helpZh = await run(["help"], { LANG: "zh_CN.UTF-8", SWARM_LANG: "zh-CN" });
  assert.match(helpZh.stdout, /^swarm 命令 \[--json\]/);
  assert.match(helpZh.stdout, /交互进入\s+claude codex pi/);
  const helpDemoZh = await run(["help", "demo"], { LANG: "zh_CN.UTF-8", SWARM_LANG: "zh-CN" });
  assert.match(helpDemoZh.stdout, /权限：本机主人 \(own\)/);
  assert.match(helpDemoZh.stdout, /--keep\s+退出后保留示例临时目录/);
  const helpCodexZh = await run(["help", "codex"], { LANG: "zh_CN.UTF-8", SWARM_LANG: "zh-CN" });
  assert.match(helpCodexZh.stdout, /在 codex 原生交互界面中启动一个新的受控对话/);

  // Start a fresh board and open a zone
  await run(["up"]);
  await run(["zone", "open", "core"]);

  // Order a request mentioning a relative repo path
  await run(["order", "1. Write src/convert.mjs\n2. Add unit test", "--zone", "core"]);

  // state and task graph reflect the open request cleanly (no trailing space, no false "nothing is open")
  const stateOut = await run(["state"]);
  assert.match(stateOut.stdout, /0 open tasks \(1 open request\)\./);
  assert.doesNotMatch(stateOut.stdout, /0 open tasks\. $/m);
  const graphOut = await run(["task", "graph"]);
  assert.doesNotMatch(graphOut.stdout, /^nothing is open$/);
  assert.match(graphOut.stdout, /T1/);

  // Formatters never dump raw JSON objects or opaque watermarks
  const bellOut = await run(["bell", "show"]);
  assert.doesNotMatch(bellOut.stdout, /^\{/);
  const awayOut = await run(["away", "show"]);
  assert.doesNotMatch(awayOut.stdout, /^\{/);
  assert.doesNotMatch(awayOut.stdout, /watermark/i);

  // harness try play prints readable summary, not raw { state, steps }
  const tryOut = await run(["harness", "try", "play"]);
  assert.doesNotMatch(tryOut.stdout, /^\{/);
  assert.match(tryOut.stdout, /passed|ready|ok|play/i);

  // stats show usage --by zone uses figureWords prose instead of generic list ("none" / "units  Units")
  const usageOut = await run(["stats", "show", "usage", "--by", "zone"]);
  assert.doesNotMatch(usageOut.stdout, /units\s+Units/);
  assert.doesNotMatch(usageOut.stdout, /^none$/m);

  // Run a short scripted play agent and verify agent show, agent said, message show, log list/trace
  fs.writeFileSync(path.join(work, "story.json"), JSON.stringify({
    name: "output-check",
    turns: [{ text: "Prepared src/convert.mjs for review." }]
  }));
  const started = await run(["agent", "start", "Write src/convert.mjs", "--zone", "core", "--harness", "play", "--wait"]);
  const nameMatch = /\b([a-z][a-z0-9_-]*)\b/.exec(started.stdout);
  assert.ok(nameMatch, "started agent name: " + started.stdout);
  const agents = JSON.parse((await run(["agent", "list", "--all", "--json"])).stdout);
  const agentRow = (agents.rows ?? agents)[0];
  assert.ok(agentRow?.name, "expected at least one agent session");

  const showOut = await run(["agent", "show", agentRow.name]);
  assert.doesNotMatch(showOut.stdout, /Context \d+\.\d{2,}%/, "context percentage must be cleanly rounded");
  const saidOut = await run(["agent", "said", agentRow.name]);
  assert.doesNotMatch(saidOut.stdout, /—\s+[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/, "agent said must not print raw cursor");

  const sayRes = JSON.parse((await run(["say", "@core Check src/convert.mjs", "--zone", "core", "--json"])).stdout);
  const msgShow = await run(["message", "show", String(sayRes.id)]);
  assert.doesNotMatch(msgShow.stdout, /^\{/);
  assert.match(msgShow.stdout, /Check src\/convert\.mjs/);

  const logList = await run(["log", "list"]);
  assert.doesNotMatch(logList.stdout, /resource\.free/);
  for (const line of logList.stdout.split("\n").filter(Boolean)) {
    assert.ok(line.trim().length > 8, "log list row should not be blank: " + line);
  }
  const logTrace = await run(["log", "trace", "T1"]);
  assert.match(logTrace.stdout, /src\/convert\.mjs/, "relative repo paths must survive log summary");

  // Online ZH help with running hub
  const liveHelpZh = await run(["help", "bell", "set"], { LANG: "zh_CN.UTF-8", SWARM_LANG: "zh-CN" });
  assert.match(liveHelpZh.stdout, /--quiet\s+免打扰时段范围/);
  assert.match(liveHelpZh.stdout, /--words\s+推送通知中是否包含消息正文/);

  // Zero troubles filed
  const troubles = JSON.parse((await run(["trouble", "list", "--json"])).stdout);
  assert.equal((troubles.rows ?? troubles).length, 0, "fresh tutorial walk should file zero troubles");
});
