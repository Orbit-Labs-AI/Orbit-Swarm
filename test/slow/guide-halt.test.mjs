// End-to-end tutorial walk for docs/guide/answer.md §6 and answer.zh-CN.md §6 on a fresh board.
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

test("guide-halt: answer.md §6 and answer.zh-CN.md §6 halt/list/--off commands hold on a fresh board with zero troubles", { timeout: 35000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-guide-halt-"));
  trackFolder(dir, t);
  const root = path.join(dir, "root");
  const home = path.join(dir, "home");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const port = await freePort();
  const baseEnv = {
    ...testOwnerEnv(),
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: dir,
    SWARM_ROOT: root,
    SWARM_PORT: String(port),
    SWARM_DEMO: "1",
    LANG: "en_US.UTF-8"
  };
  const run = async (args, extraEnv = {}, cwd = dir) => {
    const { stdout, stderr } = await exec(process.execPath, [SWARM, ...args], {
      cwd, env: { ...baseEnv, ...extraEnv }, timeout: 15000
    });
    return { stdout: stdout.trim(), stderr: stderr.trim() };
  };

  t.after(async () => {
    try { await run(["down", "--agents"]); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await run(["up"]);
  await run(["zone", "open", "quay"]);

  // docs/guide/answer.md §6 verbatim
  const h1 = await run(["halt", "quay", "--why", "The ferry office changes its times"]);
  assert.match(h1.stdout, /halt #1 on zone\/quay/);
  const list1 = await run(["halt", "list"]);
  assert.match(list1.stdout, /zone\/quay/);
  assert.match(list1.stdout, /The ferry office changes its times/);
  const off1 = await run(["halt", "quay", "--off"]);
  assert.match(off1.stdout, /lifted 1 halt\(s\)/);

  // Global immediate halt + lift with a live managed play agent (exact S2-01 crash path)
  const playDir = path.join(dir, "work");
  fs.mkdirSync(playDir, { recursive: true });
  fs.writeFileSync(path.join(playDir, "story.json"), JSON.stringify({
    name: "halt-check",
    turns: [{ wait: 15000, text: "Working on ferry schedule." }]
  }));
  await run(["harness", "try", "play"]);
  await run(["agent", "start", "Check ferry schedule", "--zone", "quay", "--harness", "play"], {}, playDir);
  const hAll = await run(["halt", "--why", "Full stop test"]);
  assert.match(hAll.stdout, /halt #\d+ on \* \(now\)/);
  const listAll = await run(["halt", "list"]);
  assert.match(listAll.stdout, /\*/);
  assert.match(listAll.stdout, /Full stop test/);
  assert.match(listAll.stdout, /\bnow\b/);
  const offAll = await run(["halt", "--off"]);
  assert.match(offAll.stdout, /lifted 1 halt\(s\)/);

  // docs/guide/answer.zh-CN.md §6 verbatim
  const hZh = await run(["halt", "quay", "--why", "渡轮办公室改了时刻"], { LANG: "zh_CN.UTF-8", SWARM_LANG: "zh-CN" });
  assert.match(hZh.stdout, /halt #\d+ on zone\/quay/);
  const listZh = await run(["halt", "list"], { LANG: "zh_CN.UTF-8", SWARM_LANG: "zh-CN" });
  assert.match(listZh.stdout, /zone\/quay/);
  assert.match(listZh.stdout, /渡轮办公室改了时刻/);
  const offZh = await run(["halt", "quay", "--off"], { LANG: "zh_CN.UTF-8", SWARM_LANG: "zh-CN" });
  assert.match(offZh.stdout, /lifted 1 halt\(s\)/);

  // Zero hub troubles filed by any halt or lift
  const troubles = JSON.parse((await run(["trouble", "list", "--json"])).stdout);
  assert.equal((troubles.rows ?? troubles).length, 0, "halt/lift must not file any hub trouble");
});
