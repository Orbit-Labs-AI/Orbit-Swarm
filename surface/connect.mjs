import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { failure } from "./installation.mjs";
import { native } from "./attach.mjs";

const run = promisify(execFile);
const harnesses = [
  { id: "claude", name: "Claude Code", model: "claude-sonnet", estCost: "~$0.002", hint: "Run 'claude login' to sign in.", configEnv: "CLAUDE_CONFIG_DIR",
    probe: ["auth", "status"], trial: ["-p", "--output-format", "stream-json", "--no-session-persistence"] },
  { id: "codex", name: "Codex CLI", model: "gpt-5-codex", estCost: "~$0.002", hint: "Run 'codex login' to sign in.", configEnv: "CODEX_HOME",
    probe: ["login", "status"], trial: ["exec", "--skip-git-repo-check"] },
  { id: "pi", name: "Pi", hint: "Configure a provider key with 'swarm key add'.", configEnv: "PI_CODING_AGENT_DIR",
    probe: ["--list-models", "--no-mcp"], trial: ["-p", "--no-mcp"] },
  { id: "agy", name: "Antigravity", hint: "Sign in to Antigravity.", acp: ["acp"] },
  { id: "dsh", name: "DeepSeek Harness", model: "deepseek-v4-flash", hint: "Set your DeepSeek credentials in dsh.", acp: ["acp"] },
  { id: "opencode", name: "OpenCode", hint: "Run 'opencode auth login' to sign in.", acp: ["acp"] },
  { id: "copilot", name: "GitHub Copilot CLI", model: "gpt-4.1", hint: "Run 'copilot login' to sign in.", acp: ["--acp"] },
  { id: "qwen", name: "Qwen Code", hint: "Configure a model or run 'qwen' to sign in.", acp: ["--acp"] },
  { id: "kimi", name: "Kimi", hint: "Run 'kimi login' to sign in.", acp: ["acp"] },
  { id: "goose", name: "goose", hint: "Run 'goose configure' to set up a provider.", acp: ["acp"] }
];

function signedIn(id, output) {
  if (id === "pi") return output.split("\n").some(line => /^\S+\s+\S+\s+\d+(?:\.\d+)?[km]?(?:\s|$)/i.test(line.trim()));
  if (id === "claude" && output.trim().startsWith("{")) {
    try { return JSON.parse(output).loggedIn === true; }
    catch { return /\bloggedIn\s*:\s*true\b/i.test(output); }
  }
  return /\b(?:logged\s*in|authenticated)\b/i.test(output) && !/\b(?:not\s+(?:logged\s*in|authenticated|signed\s*in)|logged\s*out|unauthenticated)\b/i.test(output);
}

function probeAcp(executable, args, timeout = 8000, env = process.env) {
  return new Promise(resolve => {
    const child = spawn(executable, args, { stdio: ["pipe", "pipe", "pipe"], env });
    let out = "", settled = false;
    const finish = res => { if (settled) return; settled = true; clearTimeout(timer); try { child.stdin.end(); child.kill("SIGTERM"); } catch {} resolve(res); };
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} finish(null); }, timeout);
    child.on("error", () => finish(null));
    child.on("close", () => finish(null));
    child.stdout.setEncoding("utf8").on("data", chunk => {
      out += chunk;
      for (const line of out.split("\n")) {
        if (!line.trim()) continue;
        try {
          const m = JSON.parse(line);
          if (m.id === 2) finish(m.result ?? null);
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

function parseDirSpecs(raw) {
  const map = {};
  for (const item of [raw].flat().filter(Boolean)) {
    const text = String(item);
    const eq = text.indexOf("=");
    const [id, dir] = eq > 0 ? [text.slice(0, eq).trim(), text.slice(eq + 1).trim()] : ["claude", text.trim()];
    if (!harnesses.some(h => h.id === id && h.configEnv)) throw failure(`--dir expects <harness>=<folder> for claude, codex, or pi`, 2);
    if (!path.isAbsolute(dir)) throw failure(`--dir requires an absolute folder path: ${dir}`, 2);
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw failure(`configuration folder does not exist: ${dir}`, 3);
    map[id] = fs.realpathSync(dir);
  }
  return map;
}

function findClaudeExtraDirs(homeDir) {
  if (!homeDir) return [];
  try {
    return fs.readdirSync(homeDir, { withFileTypes: true })
      .filter(e => e.isDirectory() && e.name.startsWith(".claude-"))
      .map(e => path.join(homeDir, e.name))
      .filter(d => fs.existsSync(path.join(d, ".claude.json")) || fs.existsSync(path.join(d, "settings.json")))
      .sort();
  } catch { return []; }
}

function acpModels(result) {
  const opt = result?.configOptions?.find(o => o.category === "model" || o.id === "model");
  const flat = (opt?.options ?? []).flatMap(o => Array.isArray(o?.options) ? o.options : [o]).filter(Boolean);
  return flat.length ? flat : (result?.models?.availableModels ?? []).map(m => ({ value: m.modelId, name: m.name }));
}

function isConfiguredOpencodeModel(value) {
  const id = String(value ?? "").trim();
  if (!id) return false;
  return !id.startsWith("opencode/") || (!/-free$/.test(id) && id !== "opencode/big-pickle");
}

async function probeOpencodeStandalone(executable, options) {
  try {
    const listed = await run(executable, ["models", "--standalone"], options);
    const models = (listed.stdout ?? "").split("\n").map(l => l.trim()).filter(l => /^\S+\/\S+$/.test(l));
    if (models.some(isConfiguredOpencodeModel)) return true;
    const auth = await run(executable, ["auth", "list", "--standalone"], options);
    const text = (auth.stdout ?? "").trim();
    return Boolean(text) && !/no authenticated integrations/i.test(text);
  } catch {
    return null;
  }
}

async function probe(harness, executable, { env = process.env } = {}) {
  const options = { timeout: 8000, maxBuffer: 1024 * 1024, env };
  let version;
  try {
    const info = await run(executable, ["--version"], options);
    version = info.stdout.trim().split("\n")[0] || null;
  } catch (error) {
    return { version: null, signedIn: false, unavailable: true, probeError: error.killed ? "probe timed out" : "probe failed" };
  }
  if (!version) {
    return { version: null, signedIn: false, unavailable: true, probeError: "probe failed" };
  }
  try {
    if (harness.acp) {
      if (harness.id === "opencode") {
        const standalone = await probeOpencodeStandalone(executable, options);
        if (standalone !== null) return { version, signedIn: standalone };
      }
      const result = await probeAcp(executable, harness.acp, 8000, env);
      let ok = Boolean(result?.sessionId);
      if (ok && harness.id === "dsh") {
        const opts = acpModels(result);
        if (opts.length === 1 && opts[0].value === '["deepseek-official","deepseek-v4-flash"]' && !opts[0].description) ok = false;
      }
      if (ok && harness.id === "opencode") {
        const opts = acpModels(result);
        const hasConfigured = opts.some(m => isConfiguredOpencodeModel(m.value));
        if (!hasConfigured) {
          try {
            const auth = await run(executable, ["auth", "list", "--standalone"], options)
              .catch(() => run(executable, ["auth", "list"], options));
            if (/no authenticated integrations/i.test(auth.stdout ?? "")) ok = false;
          } catch {}
        }
      }
      return { version, signedIn: ok };
    }
    if (!harness.probe) return { version, signedIn: false };
    const result = await run(executable, harness.probe, options);
    const output = harness.id === "codex" ? result.stdout + "\n" + result.stderr : result.stdout;
    return { version, signedIn: signedIn(harness.id, output) };
  } catch (error) {
    return { version, signedIn: false, probeError: error.killed ? "probe timed out" : "probe failed" };
  }
}

async function trial(harness, { timeoutMs, env = process.env }) {
  const spec = harnesses.find(h => h.id === harness.id);
  const args = spec.trial;
  if (!args) return { ok: false, unavailable: true, error: `live trial unavailable for ${harness.id}` };
  const runEnv = harness.configDir && spec.configEnv ? { ...env, [spec.configEnv]: harness.configDir } : env;
  const start = performance.now();
  let error = null;
  try {
    const { stdout } = await run(harness.path, [...args, "Reply with OK"], { timeout: timeoutMs, maxBuffer: 1024 * 1024, env: runEnv });
    if (!stdout.trim()) error = `${harness.id} trial returned empty output`;
  } catch (cause) {
    error = cause.killed ? `${harness.id} trial exceeded ${timeoutMs / 1000} s limit` : `${harness.id} trial failed`;
  }
  return { ok: !error, latencyMs: Math.max(1, Math.round(performance.now() - start)), error };
}

export function installedHarnesses({ pathEnv = process.env.PATH ?? "" } = {}) {
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  return harnesses.map(h => {
    const file = dirs.map(dir => path.join(dir, h.id)).find(file => {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      return stat?.isFile() && (stat.mode & 0o111);
    });
    return file ? { id: h.id, name: h.name, path: file } : null;
  }).filter(Boolean);
}

export async function discoverHarnesses({ pathEnv = process.env.PATH ?? "", env = process.env, dirs = {}, probeFn = probe } = {}) {
  const found = installedHarnesses({ pathEnv });
  const rows = await Promise.all(found.map(async item => {
    const h = harnesses.find(entry => entry.id === item.id);
    const rawDir = dirs[h.id] || (h.configEnv && env?.[h.configEnv]) || null;
    let configDir = rawDir && fs.statSync(rawDir, { throwIfNoEntry: false })?.isDirectory() ? fs.realpathSync(rawDir) : rawDir;
    const probeEnv = configDir && h.configEnv ? { ...env, [h.configEnv]: configDir } : env;
    let info = await probeFn(h, item.path, { env: probeEnv, configDir });
    let extraConfigDirs;
    if (h.id === "claude" && !configDir && env?.HOME) {
      const extras = findClaudeExtraDirs(env.HOME);
      if (extras.length) {
        extraConfigDirs = extras;
        if (!info.signedIn && !info.unavailable) {
          for (const cand of extras) {
            const alt = await probeFn(h, item.path, { env: { ...env, CLAUDE_CONFIG_DIR: cand }, configDir: cand });
            if (alt.signedIn) { info = alt; configDir = fs.realpathSync(cand); break; }
          }
        }
      }
    }
    const { version = null, signedIn = false, unavailable = false, model = h.model ?? "configured default", estCost = h.estCost ?? null, probeError } = info;
    return { id: h.id, name: h.name, path: item.path, version, signedIn, model, estCost,
      signInHint: signedIn || unavailable ? null : h.hint,
      ...(unavailable && { unavailable: true }),
      ...(configDir && { configDir }), ...(extraConfigDirs && { extraConfigDirs }),
      ...(probeError && { probeError }) };
  }));
  return rows.filter(Boolean);
}

export async function connectHarnesses({
  tryFlag, noTry, interactive, pathEnv, env = process.env, dir, probeFn, askConsent, runTrial = trial, piInstalled, offerPiInstall, syncHub, lang = "en"
} = {}) {
  const zh = lang === "zh";
  if (tryFlag && noTry) throw failure(zh ? "--try 与 --no-try 不能同时使用" : "--try and --no-try are mutually exclusive", 2);
  const dirs = parseDirSpecs(dir);
  const checked = harnesses.map(h => h.id);
  const found = await discoverHarnesses({ pathEnv, env, dirs, probeFn });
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
    const { id, name, signedIn, unavailable, probeError, version, model, estCost, signInHint } = harness;
    if (unavailable) {
      trials.push({ id, skipped: true, why: probeError ?? "unavailable" });
      continue;
    }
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
      const { ok, unavailable = false, latencyMs = null, error = null } = await runTrial(harness, { timeoutMs: 20_000, env });
      trials.push({ id, skipped: false, ok, unavailable, disclosure, latencyMs, error });
    }
  }
  const synced = syncHub ? Boolean(await syncHub(found)) : false;
  const signed = found.filter(h => h.signedIn);
  const primary = signed[0] ?? null;
  const next = primary
    ? ['swarm agent start "Inspect this repo"', ...(native.has(primary.id) ? [`swarm ${primary.id}`] : [])]
    : ["swarm connect", "swarm demo"];
  const lines = found.map(h => {
    if (h.unavailable) {
      const reason = h.probeError === "probe timed out"
        ? (zh ? "探测超时" : "probe timed out")
        : (zh ? "探测失败" : "probe failed");
      return zh ? `  ${h.id} —— 不可用（${reason}）` : `  ${h.id} — unavailable (${reason})`;
    }
    const dirTag = h.configDir ? (zh ? `，配置目录 ${h.configDir}` : `, config ${h.configDir}`) : "";
    return zh
      ? `  ${h.id}（${h.version ?? "未知"}${dirTag}）—— ${h.signedIn ? "已登录" : "未登录：" + h.signInHint}`
      : `  ${h.id} (${h.version ?? "unknown"}${dirTag}) — ${h.signedIn ? "signed in" : "not signed in: " + h.signInHint}`;
  });
  for (const h of found) {
    const others = (h.extraConfigDirs ?? []).filter(d => d !== h.configDir);
    if (others.length) lines.push(zh
      ? `  发现其他 ${h.id} 配置目录：${others.join("、")}（可用 swarm harness set ${h.id} --dir <目录> 切换）`
      : `  Other ${h.id} config folders found: ${others.join(", ")} (switch with: swarm harness set ${h.id} --dir <folder>)`);
  }
  const ran = trials.filter(t => !t.skipped);
  if (ran.length) {
    lines.push("", zh ? "试用结果：" : "Trials:");
    for (const t of ran) lines.push(`  ${t.id}: ${t.ok ? (zh ? `通过（${t.latencyMs} ms）` : `ok (${t.latencyMs} ms)`) : (t.error || (zh ? "失败" : "failed"))}`);
  }
  if (!primary) {
    const anyUsable = found.some(h => !h.unavailable);
    lines.push("", anyUsable
      ? (zh
        ? "找到的 Agent 均尚未登录。请按上面的提示先登录，再运行 swarm connect（或先运行 swarm demo 体验）。"
        : "No found agent is signed in yet. Sign in using the hint above, then run swarm connect again (or try swarm demo).")
      : (zh
        ? "找到的 Agent 均无法探测。请检查安装状态后重试 swarm connect（或先运行 swarm demo 体验）。"
        : "No found agent responded to its version check. Check the installation and run swarm connect again (or try swarm demo)."));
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
