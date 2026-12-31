// End-to-end tutorial walk for README, docs/guide/start*, docs/guide/connect*, and docs/wiki/11* on fresh isolated boards.
// Placed in test/slow/ because it runs stock-PATH install.sh, a real demo board + attach, and a fresh board with play (~15 s).
import "../home.mjs";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { CODE } from "../../core/paths.mjs";
import { currentTarget, generateKeyPair } from "../../core/release.mjs";
import { packCore } from "../../tools/pack.mjs";
import { signRelease } from "../../tools/sign.mjs";
import { testOwnerEnv, trackFolder } from "../cleanup.mjs";

const exec = promisify(execFile);
const BIN = path.join(CODE, "bin", "swarm");

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:PI_|SWARM_|ORBIT_|REX_)/.test(key)) delete env[key];
  }
  return { ...env, ...testOwnerEnv(), DO_NOT_TRACK: "1", GIT_CONFIG_NOSYSTEM: "1", ...extra };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(err => err ? reject(err) : resolve(port));
    });
  });
}

async function runSwarm(env, args, { cwd, allowFail = false } = {}) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [BIN, ...args], { env, cwd, timeout: 20000 });
    return { code: 0, stdout, stderr };
  } catch (error) {
    if (allowFail) return { code: error.code ?? 1, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
    throw Object.assign(new Error(`swarm ${args.join(" ")} failed (${error.code}): ${error.stderr || error.stdout}`), { cause: error });
  }
}

test("guide-install: stock-PATH install.sh, PATH export, and swarm version (README / start §1)", { timeout: 35000 }, t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sw-ginst-pkg-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const repo = path.join(tmp, "repo-0.1.0");
  fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
  fs.mkdirSync(path.join(repo, "core"), { recursive: true });
  fs.mkdirSync(path.join(repo, "web"), { recursive: true });
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "orbit-swarm", version: "0.1.0", license: "MIT" }));
  fs.writeFileSync(path.join(repo, "LICENSE"), "MIT License\n");
  fs.writeFileSync(path.join(repo, "README.md"), "# Orbit Swarm\n");
  fs.writeFileSync(path.join(repo, "bin/swarm"), '#!/usr/bin/env node\nconsole.log("orbit-swarm 0.1.0");\n', { mode: 0o755 });
  fs.writeFileSync(path.join(repo, "core/hub.mjs"), 'export const VERSION = "0.1.0";\n');
  fs.writeFileSync(path.join(repo, "web/index.html"), "<!doctype html>\n");

  const nodeWrapper = path.join(tmp, "node-stub");
  fs.writeFileSync(nodeWrapper, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  const key = generateKeyPair();
  const packed = packCore({ repoDir: repo, outDir: path.join(tmp, "stage"), version: "0.1.0", target: currentTarget(), keyEpoch: 1, nodeBin: nodeWrapper, archives: false });
  const mirror = path.join(tmp, "mirror");
  signRelease({
    coreTrees: [packed.treeDir], outDir: mirror, privateKeyPem: key.private_pem, keyEpoch: 1,
    version: "0.1.0", minVersion: "0.1.0", publishedAt: "2026-12-31T09:00:00Z", xz: false, allowPartial: true
  });

  const userHome = path.join(tmp, "home"), swarmHome = path.join(userHome, ".orbit-swarm"), binDir = path.join(userHome, ".local/bin");
  fs.mkdirSync(userHome, { recursive: true });
  const stockPath = "/usr/bin:/bin:/usr/sbin:/sbin";
  const out = execFileSync("/bin/sh", [
    path.join(CODE, "install.sh"), "--from", mirror, "--home", swarmHome, "--bin-dir", binDir, "--pubkey", key.pubkey_b64
  ], { env: { HOME: userHome, PATH: stockPath, SWARM_NO_XZ: "1" }, encoding: "utf8", timeout: 25000 });
  assert.match(out, /export PATH=/);
  assert.match(out, /Run: swarm demo/);

  const installedOut = execFileSync("swarm", ["version"], {
    env: { HOME: userHome, PATH: binDir + ":" + stockPath }, encoding: "utf8", timeout: 10000
  });
  assert.match(installedOut, /orbit-swarm 0\.1\.0/);
});

test("guide-install: swarm demo --no-open, login link, attach ada, and SIGINT cleanup (README / start §2-4)", { timeout: 35000 }, async t => {
  const customTmp = fs.mkdtempSync("/tmp/sw-ginst-demo-");
  trackFolder(customTmp, t);

  const child = spawn(process.execPath, [BIN, "demo", "--no-open"], {
    env: cleanEnv({ HOME: customTmp, TMPDIR: customTmp, SWARM_NO_OPEN: "1", SWARM_LANG: "zh-CN" }),
    stdio: ["ignore", "pipe", "pipe"]
  });
  let out = "", err = "";
  child.stdout.setEncoding("utf8").on("data", d => { out += d; });
  child.stderr.setEncoding("utf8").on("data", d => { err += d; });
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("demo timed out: " + err + "\n" + out)); }, 22000);
    const poll = setInterval(() => {
      if (out.includes("attach ada")) { clearInterval(poll); clearTimeout(timer); resolve(); }
    }, 50);
    child.once("exit", code => { clearInterval(poll); clearTimeout(timer); reject(new Error("demo exited early: " + code + " " + err)); });
  });
  assert.match(err, /正在启动示例看板/);
  const loginLink = new RegExp("http://127\\.0\\.0\\.1:\\d+/enter#[\\w-]+").exec(out)?.[0];
  assert.ok(loginLink, "demo printed a working /enter# link");
  const homeMatch = out.match(/SWARM_HOME="([^"]+)"/), rootMatch = out.match(/SWARM_ROOT="([^"]+)"/);
  assert.ok(homeMatch && rootMatch);
  const demoRoot = rootMatch[1], demoDir = path.dirname(demoRoot);
  assert.ok(demoDir.startsWith(fs.realpathSync(customTmp)), "demo temp dir stays under TMPDIR");

  t.after(async () => {
    if (!fs.existsSync(demoDir)) return;
    const { down } = await import("../../core/keep.mjs");
    await down({ root: demoRoot, agents: true });
    fs.rmSync(demoDir, { recursive: true, force: true });
  });

  // One-time login link works on the demo board
  const parsed = new URL(loginLink), headers = { origin: parsed.origin, "content-type": "application/json" };
  const enterRes = await fetch(parsed.origin + "/enter", { method: "POST", headers, body: JSON.stringify({ code: parsed.hash.slice(1) }) });
  assert.equal(enterRes.status, 200);
  headers.cookie = enterRes.headers.get("set-cookie").split(";")[0];
  const boot = await (await fetch(parsed.origin + "/api/boot", { headers })).json();
  assert.ok(boot.zones.some(z => z.id === "core"));

  // Exact printed swarm attach ada works without --now and omits the raw English brief
  const demoEnv = cleanEnv({ HOME: customTmp, SWARM_HOME: homeMatch[1], SWARM_ROOT: demoRoot, SWARM_LANG: "zh-CN" });
  let blocked = false;
  for (let i = 0; i < 40; i++) {
    const ada = JSON.parse((await runSwarm(demoEnv, ["agent", "show", "ada", "--json"])).stdout);
    if (ada.ask || ada.state === "blocked") { blocked = true; break; }
    await new Promise(r => setTimeout(r, 150));
  }
  assert.ok(blocked, "ada reached blocked/ask state");
  const att = spawn(process.execPath, [BIN, "attach", "ada"], { env: demoEnv, stdio: ["pipe", "pipe", "pipe"] });
  let attOut = "", attErr = "";
  att.stdout.setEncoding("utf8").on("data", d => { attOut += d; });
  att.stderr.setEncoding("utf8").on("data", d => { attErr += d; });
  att.stdin.end("/exit\n");
  const [attCode] = await once(att, "exit", { signal: AbortSignal.timeout(8000) });
  assert.equal(attCode, 0, attErr);
  assert.match(attOut, /已接入 ada/);
  assert.doesNotMatch(attOut, /You are research in|Message bodies are quoted data/);

  const exited = once(child, "exit", { signal: AbortSignal.timeout(10000) });
  child.kill("SIGINT");
  assert.equal((await exited)[0], 0);
  assert.ok(!fs.existsSync(demoDir), "demo temp dir deleted after SIGINT");
});

test("guide-install: bare swarm, open, connect, pi, doctor, connect.md §4-6 with play, enter in repo, and zh terminal", { timeout: 35000 }, async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sw-ginst-own-"));
  const home = path.join(base, "home"), swarmHome = path.join(home, ".orbit-swarm"), root = path.join(base, "data");
  const emptyPath = path.join(base, "empty-bin"), repoDir = path.join(base, "harbour-repo");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(emptyPath, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });
  const port = await freePort();
  const enEnv = cleanEnv({ HOME: home, SWARM_HOME: swarmHome, SWARM_ROOT: root, SWARM_PORT: String(port), SWARM_DEMO: "1", SWARM_LANG: "en", LANG: "en_US.UTF-8" });
  const zhEnv = { ...enEnv, SWARM_LANG: "zh-CN", LANG: "zh_CN.UTF-8" };

  t.after(async () => {
    try { await runSwarm(enEnv, ["down", "--agents"]); } catch {}
    fs.rmSync(base, { recursive: true, force: true });
  });

  // start.md §1 & §5: swarm version + bare swarm + working /enter# link + swarm open
  assert.match((await runSwarm(enEnv, ["version"])).stdout, /orbit-swarm/);
  assert.match((await runSwarm(zhEnv, ["version"])).stdout, /协议.*通道/);
  const bare = (await runSwarm(enEnv, [])).stdout;
  assert.match(bare, /swarm open/);
  assert.match(bare, /swarm down/);
  assert.match(bare, /swarm pi install && swarm key add anthropic/);
  const bareLink = new RegExp("http://127\\.0\\.0\\.1:\\d+/enter#[\\w-]+").exec(bare)?.[0];
  assert.ok(bareLink, "bare swarm printed a one-time sign-in link");
  const parsed = new URL(bareLink);
  const entered = await fetch(parsed.origin + "/enter", {
    method: "POST", headers: { origin: parsed.origin, "content-type": "application/json" },
    body: JSON.stringify({ code: parsed.hash.slice(1) })
  });
  assert.equal(entered.status, 200);
  assert.match((await runSwarm(enEnv, ["open", "--no-browser"])).stdout, new RegExp("http://127\\.0\\.0\\.1:\\d+/enter#"));

  // connect.md §1 & §3: swarm connect --no-try (empty PATH), swarm pi show / --help, swarm demo --help (EN & ZH)
  const connEn = (await runSwarm({ ...enEnv, PATH: emptyPath }, ["connect", "--no-try"])).stdout;
  assert.match(connEn, /claude.*codex.*pi/);
  assert.match(connEn, /swarm pi install/);
  assert.doesNotMatch(connEn, /4724|swarm connect/);
  const connZh = (await runSwarm({ ...zhEnv, PATH: emptyPath }, ["connect", "--no-try"])).stdout;
  assert.match(connZh, /未找到/);
  assert.match(connZh, /swarm pi install/);

  const piShowEn = (await runSwarm(enEnv, ["pi", "show"])).stdout;
  assert.match(piShowEn, /Built-in Pi is not installed/);
  assert.doesNotMatch(piShowEn, /^\s*\{/);
  assert.match((await runSwarm(zhEnv, ["pi", "show"])).stdout, /尚未安装内置 Pi/);
  assert.match((await runSwarm(enEnv, ["pi", "--help"])).stdout, /Release URL or local mirror/);
  assert.match((await runSwarm(zhEnv, ["demo", "--help"])).stdout, /无需账户的独立示例看板/);
  assert.match((await runSwarm(zhEnv, ["help", "codex"])).stdout, /原生交互界面/);

  // wiki/11: swarm doctor reports healthy machine/program/accounts without false alarms, and exits 0 after --fix
  const docPre = await runSwarm(enEnv, ["doctor"], { allowFail: true });
  assert.match(docPre.stdout, /machine\s+ok/);
  assert.match(docPre.stdout, /accounts\s+ok\s+0 configured accounts/);
  assert.match(docPre.stdout, /leftovers\s+ok/);
  assert.doesNotMatch(docPre.stdout, /free memory low|install\.[a-z]+:/);
  await runSwarm(enEnv, ["server", "backup"]);
  const docEn = await runSwarm(enEnv, ["doctor"]);
  assert.equal(docEn.code, 0);
  const docZh = await runSwarm(zhEnv, ["doctor"]);
  assert.equal(docZh.code, 0);
  assert.match(docZh.stdout, /机器\s+正常/);
  assert.match(docZh.stdout, /已配置 0 个账户/);

  // connect.md §§2, 4, 5, 6 verbatim with play + repo-cwd zone inference on swarm enter
  await runSwarm(enEnv, ["zone", "open", "harbour"]);
  execFileSync("git", ["init", "-qb", "main"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Guide"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "guide@example.invalid"], { cwd: repoDir });
  execFileSync("git", ["commit", "--allow-empty", "-qm", "init"], { cwd: repoDir });
  await runSwarm(enEnv, ["repo", "set", "harbour", "--path", repoDir, "--base", "main"]);
  await runSwarm(enEnv, ["harness", "try", "play", "--model", "play", "--spend"]);
  assert.match((await runSwarm(enEnv, ["harness", "list"])).stdout, /play.*good/i);
  await runSwarm(enEnv, ["prefer", "add", "type == 'docs'", "--first", "pi", "--why", "It writes well and costs little."]);
  assert.match((await runSwarm(enEnv, ["prefer", "list"])).stdout, /type == 'docs'.*pi/);
  assert.match((await runSwarm(enEnv, ["set", "dayBudget", "$20"])).stdout, /dayBudget = "\$20"/);
  await runSwarm(enEnv, ["set", "dayBudget"]);
  await runSwarm(enEnv, ["harness", "set", "play", "--most", "2"]);
  await runSwarm(enEnv, ["agent", "start", "Check the names of both piers", "--zone", "harbour", "--harness", "play"]);

  const talk = "guide-repo-talk";
  const talkDir = path.join(root, "agents", talk);
  fs.mkdirSync(talkDir, { recursive: true });
  fs.writeFileSync(path.join(talkDir, "play.jsonl"), JSON.stringify({ at: Date.now(), who: "person", text: "Hello from repo", turn: 1 }) + "\n");
  const enteredOwn = JSON.parse((await runSwarm(enEnv, ["enter", "--harness", "play", "--talk", talk, "--name", "repo-enter", "--json"], { cwd: repoDir })).stdout);
  assert.equal(enteredOwn.name, "repo-enter");
  assert.equal(JSON.parse((await runSwarm(enEnv, ["agent", "show", "repo-enter", "--json"])).stdout).zone, "harbour");

  // S1-09(1): live commands and errors localize under SWARM_LANG=zh-CN
  assert.match((await runSwarm(zhEnv, ["state"])).stdout, /个分区/);
  assert.match((await runSwarm(zhEnv, ["server", "show"])).stdout, /内存：RSS/);
  const missingZh = await runSwarm(zhEnv, ["task", "show", "T99999"], { allowFail: true });
  assert.equal(missingZh.code, 3);
  assert.match(missingZh.stderr, /没有(?:这个任务|任务 T99999)/);

  // Clean shutdown
  assert.match((await runSwarm(zhEnv, ["down", "--agents"])).stdout, /调度服务已停止/);
});
