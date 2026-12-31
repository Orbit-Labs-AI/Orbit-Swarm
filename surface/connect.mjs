import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { failure } from "./installation.mjs";
import { native } from "./attach.mjs";

const run = promisify(execFile);
const harnesses = [
  { id: "claude", name: "Claude Code", model: "claude-sonnet", estCost: "~$0.002", hint: "Run 'claude login' to sign in.",
    probe: ["auth", "status"], trial: ["-p", "--output-format", "stream-json", "--no-session-persistence"] },
  { id: "codex", name: "Codex CLI", model: "gpt-5-codex", estCost: "~$0.002", hint: "Run 'codex login' to sign in.",
    probe: ["login", "status"], trial: ["exec", "--skip-git-repo-check"] },
  { id: "pi", name: "Pi", hint: "Configure a provider key with 'swarm key add'.",
    probe: ["--list-models", "--no-mcp"], trial: ["-p", "--no-mcp"] },
  { id: "gemini", name: "Gemini CLI", model: "gemini-2.5", hint: "Run 'gemini auth' to sign in." },
  { id: "opencode", name: "OpenCode", hint: "Run 'opencode auth' to sign in." },
  { id: "agy", name: "Antigravity", hint: "Sign in to Antigravity.", acp: ["acp"] },
  { id: "dsh", name: "DeepSeek Harness", model: "deepseek", hint: "Set your DeepSeek credentials in dsh." }
];

function signedIn(id, output) {
  if (id === "pi") return output.split("\n").some(line => /^\S+\s+\S+\s+\d+(?:\.\d+)?[km]?(?:\s|$)/i.test(line.trim()));
  if (id === "claude" && output.trim().startsWith("{")) {
    try { return JSON.parse(output).loggedIn === true; }
    catch { return /\bloggedIn\s*:\s*true\b/i.test(output); }
  }
  return /\b(?:logged\s*in|authenticated)\b/i.test(output) && !/\b(?:not\s+(?:logged\s*in|authenticated|signed\s*in)|logged\s*out|unauthenticated)\b/i.test(output);
}

function probeAcp(executable, args, timeout = 5000) {
  return new Promise(resolve => {
    const child = spawn(executable, args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", settled = false;
    const finish = ok => { if (settled) return; settled = true; clearTimeout(timer); try { child.stdin.end(); child.kill("SIGTERM"); } catch {} resolve(ok); };
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} finish(false); }, timeout);
    child.on("error", () => finish(false));
    child.on("close", () => finish(false));
    child.stdout.setEncoding("utf8").on("data", chunk => {
      out += chunk;
      for (const line of out.split("\n")) {
        if (!line.trim()) continue;
        try {
          const m = JSON.parse(line);
          if (m.id === 2) finish(Boolean(m.result?.sessionId));
        } catch {}
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.write([
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: process.cwd(), mcpServers: [] } })
    ].join("\n") + "\n");
  });
}

async function probe(harness, executable) {
  const options = { timeout: 5000, maxBuffer: 1024 * 1024 };
  let version = "unknown";
  try {
    const info = await run(executable, ["--version"], options);
    version = info.stdout.trim().split("\n")[0] || version;
    if (harness.acp) return { version, signedIn: await probeAcp(executable, harness.acp, 5000) };
    if (!harness.probe) return { version, signedIn: false };
    const result = await run(executable, harness.probe, options);
    const output = harness.id === "codex" ? result.stdout + "\n" + result.stderr : result.stdout;
    return { version, signedIn: signedIn(harness.id, output) };
  } catch (error) {
    return { version, signedIn: false, probeError: error.killed ? "probe timed out" : "probe failed" };
  }
}

async function trial(harness, { timeoutMs }) {
  const args = harnesses.find(h => h.id === harness.id).trial;
  if (!args) return { ok: false, unavailable: true, error: `live trial unavailable for ${harness.id}` };
  const start = performance.now();
  let error = null;
  try {
    const { stdout } = await run(harness.path, [...args, "Reply with OK"], { timeout: timeoutMs, maxBuffer: 1024 * 1024 });
    if (!stdout.trim()) error = `${harness.id} trial returned empty output`;
  } catch (cause) {
    error = cause.killed ? `${harness.id} trial exceeded ${timeoutMs / 1000} s limit` : `${harness.id} trial failed`;
  }
  return { ok: !error, latencyMs: Math.max(1, Math.round(performance.now() - start)), error };
}

export async function discoverHarnesses({ pathEnv = process.env.PATH ?? "", probeFn = probe } = {}) {
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const rows = await Promise.all(harnesses.map(async h => {
    const file = dirs.map(dir => path.join(dir, h.id)).find(file => {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      return stat?.isFile() && (stat.mode & 0o111);
    });
    if (!file) return;
    const { version = null, signedIn = false, model = h.model ?? "configured default", estCost = h.estCost ?? null, probeError } =
      await probeFn(h, file);
    return { id: h.id, name: h.name, path: file, version, signedIn, model, estCost, signInHint: signedIn ? null : h.hint,
      ...(probeError && { probeError }) };
  }));
  return rows.filter(Boolean);
}

export async function connectHarnesses({
  tryFlag, noTry, interactive, pathEnv, probeFn, askConsent, runTrial = trial, piInstalled, offerPiInstall, syncHub, lang = "en"
} = {}) {
  const zh = lang === "zh";
  if (tryFlag && noTry) throw failure(zh ? "--try 与 --no-try 不能同时使用" : "--try and --no-try are mutually exclusive", 2);
  const checked = harnesses.map(h => h.id);
  const found = await discoverHarnesses({ pathEnv, probeFn });
  if (!found.length) {
    const piOffer = !piInstalled && offerPiInstall ? await offerPiInstall() : null;
    const next = ["swarm pi install", "swarm key add anthropic", "swarm demo"];
    const say = zh ? [
      `已检查 PATH 中的 Agent 程序：${checked.join("、")}。`,
      "未找到已安装的编程 Agent。",
      "",
      "接下来可以：",
      "  安装内置 Pi 并添加 API Key：  swarm pi install && swarm key add anthropic",
      "  或不需要账户先体验示例：      swarm demo"
    ].join("\n") : [
      `Checked PATH for: ${checked.join(", ")}.`,
      "No coding agent was found.",
      "",
      "Next:",
      "  Install built-in Pi with an API key:  swarm pi install && swarm key add anthropic",
      "  Or try with zero accounts or keys:    swarm demo"
    ].join("\n");
    return { ok: true, checked, harnesses: [], trials: [], piOffer, next, say };
  }
  const trials = [];
  for (const harness of found) {
    const { id, name, signedIn, version, model, estCost, signInHint } = harness;
    if (!signedIn) {
      trials.push({ id, skipped: true, why: "not signed in", hint: signInHint });
      continue;
    }
    const costKnown = typeof estCost === "string" && !!estCost;
    const disclosure = zh
      ? `试用 ${name}（${version}），模型 ${model}（预计费用 ${costKnown ? estCost : "未知"}，限时 20 秒）？`
      : `Trial ${name} (${version}) with model ${model} (${costKnown ? estCost : "unknown cost"}, 20 s limit)?`;
    let why;
    if (noTry) why = "--no-try";
    else if (!interactive && !tryFlag) why = "non-interactive without --try";
    else if (!costKnown && !askConsent) why = "unknown cost requires explicit consent";
    else if (!(askConsent ? await askConsent({ harness, model, estCost, costKnown, timeoutSec: 20, disclosure }) : tryFlag)) why = "declined";
    if (why) trials.push({ id, skipped: true, why, disclosure });
    else {
      const { ok, unavailable = false, latencyMs = null, error = null } = await runTrial(harness, { timeoutMs: 20_000 });
      trials.push({ id, skipped: false, ok, unavailable, disclosure, latencyMs, error });
    }
  }
  const synced = syncHub ? Boolean(await syncHub(found)) : false;
  const signed = found.filter(h => h.signedIn);
  const primary = signed[0] ?? null;
  const next = primary
    ? ['swarm agent start "Inspect this repo"', ...(native.has(primary.id) ? [`swarm ${primary.id}`] : [])]
    : ["swarm connect", "swarm demo"];
  const lines = found.map(h => zh
    ? `  ${h.id}（${h.version}）—— ${h.signedIn ? "已登录" : "未登录：" + h.signInHint}`
    : `  ${h.id} (${h.version}) — ${h.signedIn ? "signed in" : "not signed in: " + h.signInHint}`);
  const ran = trials.filter(t => !t.skipped);
  if (ran.length) {
    lines.push("", zh ? "试用结果：" : "Trials:");
    for (const t of ran) lines.push(`  ${t.id}: ${t.ok ? (zh ? `通过（${t.latencyMs} ms）` : `ok (${t.latencyMs} ms)`) : (t.error || (zh ? "失败" : "failed"))}`);
  }
  if (!primary) {
    lines.push("", zh
      ? "找到的 Agent 均尚未登录。请按上面的提示先登录，再运行 swarm connect（或先运行 swarm demo 体验）。"
      : "No found agent is signed in yet. Sign in using the hint above, then run swarm connect again (or try swarm demo).");
  } else {
    lines.push("", zh ? "接下来：" : "Next:", ...next.map(cmd => "  " + cmd));
  }
  return { ok: true, checked, harnesses: found, trials, synced, next, say: lines.join("\n") };
}


export function firstRunGuidance({ url, signedLink = false, harnesses = [], headless = false, port = 4724, lang = "en" } = {}) {
  if (lang === "zh") {
    return [
      "Orbit Swarm 已在后台启动。",
      signedLink ? `打开看板（一次性登录链接）：${url}` : `看板地址：${url}（使用 swarm open 获取登录链接）`,
      "以后重新打开看板：swarm open   ·   停止服务器：swarm down",
      ...(headless ? [`检测到无桌面终端；可先在本地转发端口：ssh -L ${port}:127.0.0.1:${port} <host>`] : []),
      "",
      harnesses.length
        ? `检测到已安装的 Agent：${harnesses.map(h => h.id).join("、")}。运行：swarm connect`
        : "未找到已安装的编程 Agent；可以用 swarm pi install 安装内置 Pi 后执行 swarm key add，或先运行 swarm demo 体验。",
      "",
      "四种开始方式：",
      "  1. 接入已有的 Claude Code / Codex：  swarm connect",
      "  2. 安装内置 Pi 并使用 API Key：      swarm pi install && swarm key add anthropic",
      "  3. 不需要账户和密钥，先看示例：      swarm demo",
      "  4. 加入同事的服务器：                swarm join swarm1-..."
    ].join("\n");
  }
  const lines = [
    "Orbit Swarm is running in the background.",
    signedLink ? `Open the board (one-time link): ${url}` : `Board address: ${url} (sign in with: swarm open)`,
    "Open a fresh link anytime: swarm open   ·   Stop the server: swarm down",
    ...(headless ? [`Headless session detected; forward locally with: ssh -L ${port}:127.0.0.1:${port} <host>`] : []),
    "",
    harnesses.length
      ? `Detected harnesses: ${harnesses.map(h => h.id).join(", ")}. Run: swarm connect`
      : "No coding agent found; install built-in Pi with 'swarm pi install' and 'swarm key add', or try 'swarm demo'.",
    "",
    "Four ways to begin:",
    "  1. Connect existing Claude Code / Codex:  swarm connect",
    "  2. Install built-in Pi with an API key:   swarm pi install && swarm key add anthropic",
    "  3. Try with zero accounts or keys:        swarm demo",
    "  4. Join a teammate's server:              swarm join swarm1-..."
  ];
  return lines.join("\n");
}
