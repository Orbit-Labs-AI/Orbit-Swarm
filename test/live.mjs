#!/usr/bin/env node
/**
 * H11 live multi-harness verification (S/harness.md §6 J5, B/15-harness.md §14 J5.1/J5.3).
 * Runs real harnesses with the cheapest model, trust "work", isolated temp folders/env,
 * verifies [#1] receipt, calling `swarm` from inside each harness's own sandbox,
 * handing in T1, starting a helper in the next harness and getting its result back,
 * plus optional shift resume recall. Prints a capability + cost table.
 *
 * Usage:
 *   node test/live.mjs claude codex pi agy dsh opencode copilot qwen kimi goose
 *   node test/live.mjs --play
 *   node test/live.mjs codex pi --record /path/to/dir --bin dsh=/path/to/dsh
 */
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { adapter } from "../harness/index.mjs";
import * as host from "../host/process.mjs";

export const DEFAULT_HARNESSES = ["claude", "codex", "pi", "agy", "dsh", "opencode", "copilot", "qwen", "kimi", "goose"];

export const DEFAULT_MODELS = {
  claude: "claude-haiku-5-5",
  codex: "gpt-5.6-luna",
  pi: null,
  agy: "gemini-helium",
  dsh: "deepseek-v4-flash",
  opencode: "opencode/deepseek-v4.1-flash-free",
  copilot: "gpt-4.1",
  qwen: null,
  kimi: null,
  goose: null,
  play: "play"
};

export const DEFAULT_EFFORTS = {
  claude: "low",
  codex: "low",
  pi: "low",
  agy: "low",
  dsh: "low",
  opencode: null,
  copilot: null,
  qwen: null,
  kimi: null,
  goose: null,
  play: null
};

const STRIP_ENV = [
  "PI_SESSION_ID", "PI_SESSION_FILE", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID",
  "SWARM_LIVE_PROGRESS", "SWARM_LIVE_PI_SESSIONS",
  "REX_BLOCK", "SWARM_DOOR", "SWARM_KEY", "SWARM_SESSION", "SWARM_SHIFT",
  "SWARM_LEASE", "SWARM_ZONE", "ORBIT_SESSION", "ORBIT_ZONE"
];

export function cleanBaseEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of STRIP_ENV) delete env[k];
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  return { ...env, ...extra };
}

export function resolveBinary(id, overrides = {}) {
  if (overrides[id]) return fs.existsSync(overrides[id]) ? overrides[id] : null;
  const envKey = "SWARM_BIN_" + id.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  if (process.env[envKey] && fs.existsSync(process.env[envKey])) return process.env[envKey];
  if (id === "play") return process.execPath;
  const prog = adapter(null, id).program;
  if (path.isAbsolute(prog)) return fs.existsSync(prog) ? prog : null;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const cand = path.join(dir, prog);
    try {
      fs.accessSync(cand, fs.constants.X_OK);
      return cand;
    } catch {}
  }
  return null;
}

export function sanitizeLine(line, ctx = {}) {
  let out = String(line);
  const replacements = [
    [ctx.tmpRoot, "/work/live-run"],
    [ctx.homeDir ?? os.homedir(), "/Users/name"],
    [ctx.hostname ?? os.hostname(), "host.local"],
  ];
  for (const [needle, sub] of replacements) {
    if (needle && needle.length > 2) out = out.split(needle).join(sub);
  }
  out = out
    .replace(/\/Users\/[A-Za-z0-9._-]+/g, "/Users/name")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "user@example.com")
    .replace(/\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,})\b/g, "REDACTED_KEY")
    .replace(/("?(?:orgId|accountUuid|chatgptAccountId|installationId|userId|organization)"?\s*:\s*")([^"]+)(")/g, "$1acct-redacted$3")
    .replace(/("?(?:serverName|hostname)"?\s*:\s*")([^"]+)(")/g, "$1host.local$3")
    .replace(/\b[A-Za-z0-9-]+\.local\b/g, "host.local")
    .replace(/\b(?:anthropic|openai|kimi|deepseek|google)-(?:sub|api)-[0-9a-z-]+/gi, "provider-1");
  for (const extra of ctx.privatePatterns ?? []) {
    out = out.replace(extra, "REDACTED");
  }
  return out;
}

export function sanitizeStream(lines, ctx = {}) {
  return lines.map(l => sanitizeLine(l, ctx));
}

function makeProbeRunner(binPath, cwd, env) {
  return ([prog, ...args], { input = "", until, ms = 15_000 } = {}) => new Promise((resolve, reject) => {
    const exe = binPath || prog;
    const child = spawn(exe, args, { cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "", done = false, from = 0;
    const finish = (code, error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch {}
      if (error) reject(error);
      else resolve({ code, out, err });
    };
    const timer = setTimeout(() => finish(124), Math.min(ms, 15_000));
    child.on("error", e => finish(1, e));
    child.on("exit", code => finish(code ?? 1));
    child.stderr.on("data", d => { if (err.length < 8192) err += d; });
    child.stdout.on("data", d => {
      if (done) return;
      out += d;
      if (out.length > 4 << 20) { finish(1, new Error("probe output limit")); return; }
      if (!until) return;
      let end;
      while ((end = out.indexOf("\n", from)) >= 0) {
        const line = out.slice(from, end);
        from = end + 1;
        try {
          if (until(JSON.parse(line))) { finish(0); return; }
        } catch {}
      }
    });
    child.stdin.on("error", () => {});
    if (input) child.stdin.write(input);
    else child.stdin.end();
  });
}

function writeSwarmShim(binDir) {
  fs.mkdirSync(binDir, { recursive: true });
  const shimPath = path.join(binDir, "swarm");
  const lines = [
    "#!" + process.execPath,
    "(async () => {",
    "  const args = process.argv.slice(2);",
    "  const base = process.env.SWARM_LIVE_URL;",
    "  const token = process.env.SWARM_LIVE_TOKEN;",
    "  const session = process.env.SWARM_LIVE_SESSION || 'unknown';",
    "  if (!base || !token) { console.error('swarm live bridge env is missing'); process.exit(1); }",
    "  async function post(route, body) {",
    "    const res = await fetch(base + route, {",
    "      method: 'POST',",
    "      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },",
    "      body: JSON.stringify({ session, ...body })",
    "    });",
    "    const text = await res.text();",
    "    let data;",
    "    try { data = JSON.parse(text); } catch { data = { ok: false, error: text }; }",
    "    if (!res.ok || data.ok === false) { console.error(data.error || text || ('HTTP ' + res.status)); process.exit(1); }",
    "    return data;",
    "  }",
    "  if (args[0] === 'me') {",
    "    const r = await post('/me', {});",
    "    console.log('session=' + r.session + ' harness=' + r.harness + ' task=' + r.task + ' trust=' + r.trust + ' next=' + r.nextHelper);",
    "  } else if (args[0] === 'task' && args[1] === 'hand') {",
    "    const id = args[2] || 'T1';",
    "    const note = args.slice(3).join(' ').trim() || 'done';",
    "    const r = await post('/task/hand', { id, note });",
    "    console.log('handed ' + r.task + ': ' + r.note);",
    "  } else if (args[0] === 'agent' && args[1] === 'start') {",
    "    let target = null, wait = false;",
    "    const words = [];",
    "    for (let i = 2; i < args.length; i++) {",
    "      if (args[i] === '--harness' && args[i + 1]) target = args[++i];",
    "      else if (args[i].startsWith('--harness=')) target = args[i].slice(10);",
    "      else if (args[i] === '--wait') wait = true;",
    "      else if (args[i].startsWith('--')) { if (args[i + 1] && !args[i + 1].startsWith('--')) i++; }",
    "      else words.push(args[i]);",
    "    }",
    "    const r = await post('/agent/start', { target, text: words.join(' ').trim() || 'Reply with OK', wait });",
    "    console.log('helper(' + r.helperHarness + '): ' + r.said);",
    "  } else {",
    "    console.log('swarm live commands: me | task hand T1 <note> | agent start <text> --harness <id> --wait');",
    "  }",
    "})().catch(err => { console.error(err?.message || String(err)); process.exit(1); });"
  ];
  fs.writeFileSync(shimPath, lines.join("\n") + "\n", { mode: 0o755 });
  return shimPath;
}

function createLiveHub(handlers) {
  const token = randomBytes(16).toString("hex");
  const server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer " + token) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch {}
    try {
      const fn = handlers[req.url];
      if (!fn) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "unknown route " + req.url }));
        return;
      }
      const out = await fn(body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, ...out }));
    } catch (err) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: err?.message ?? String(err) }));
    }
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: "http://127.0.0.1:" + port,
        token,
        close: () => new Promise(r => server.close(() => r()))
      });
    });
  });
}

function sumUsage(usedList) {
  const out = { input: 0, read: 0, write: 0, output: 0, cost: 0, incompleteCost: false, count: usedList.length };
  let anyCost = false;
  for (const u of usedList) {
    if (Number.isFinite(u.input)) out.input += u.input;
    if (Number.isFinite(u.read)) out.read += u.read;
    if (Number.isFinite(u.write)) out.write += u.write;
    if (Number.isFinite(u.output)) out.output += u.output;
    if (Number.isFinite(u.cost)) { out.cost += u.cost; anyCost = true; }
    else out.incompleteCost = true;
  }
  if (!anyCost) out.cost = null;
  return out;
}

export async function runShift({
  harnessId,
  sessionName,
  cwd,
  folder,
  shiftDir,
  binPath,
  model,
  effort,
  trust = "work",
  talk = null,
  wire: prevWire = null,
  promptText,
  promptIds = [1],
  env = {},
  timeoutMs = 120_000,
  kit = {}
}) {
  const a = adapter(null, harnessId);
  const freshId = talk ? null : randomUUID();
  const s = {
    name: sessionName,
    id: freshId,
    fresh: freshId,
    talk,
    cwd,
    folder,
    model: model ?? undefined,
    effort: effort ?? undefined,
    trust,
    home: false,
    boot: talk ? 2 : 1,
    wire: prevWire ?? undefined
  };
  const init = a.start(s, kit);
  const argv = [...init.argv];
  if (binPath && harnessId !== "play") argv[0] = binPath;
  const kitRoot = path.join(folder, "kit");
  fs.mkdirSync(kitRoot, { recursive: true });
  for (const [rel, content] of Object.entries(init.files ?? {})) {
    const dest = path.join(kitRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
  }
  const mergedEnv = cleanBaseEnv({ ...env, ...(init.env ?? {}) });
  let curWire = JSON.parse(JSON.stringify(init.wire ?? {}));
  const facts = [...(init.facts ?? [])];
  const rawLines = [];
  let odd = 0, offset = 0, promptSent = false, ended = null, readyFact = null, exitCode = null, timedOut = false;

  const claim = await host.start({
    folder: shiftDir,
    cwd,
    argv,
    env: mergedEnv,
    eof: Boolean(init.eof),
    key: randomUUID(),
    register: async () => true
  });

  const safeSend = async lines => {
    if (!lines?.length) return;
    try { await host.send(shiftDir, lines, Boolean(init.eof)); } catch {}
  };

  try {
    if (init.lines?.length) await safeSend(init.lines);
    const deadline = Date.now() + timeoutMs;
    let endGraceUntil = null;
    while (Date.now() < deadline) {
      const batch = host.read(shiftDir, offset, "jsonl");
      offset = batch.offset;
      odd += batch.bad ?? 0;
      for (const line of batch.lines) {
        rawLines.push(line);
        let res;
        try {
          res = a.read(line, curWire);
        } catch (err) {
          facts.push({ kind: "fault", class: "provider", code: "adapter_error", text: err.message, until: null, sent: promptSent, thing: null });
          ended = { kind: "ended", how: "fault", text: err.message };
          facts.push(ended);
          break;
        }
        if (!res) continue;
        if (res.wire) curWire = res.wire;
        if (res.odd) odd += res.odd;
        if (res.lines?.length) await safeSend(res.lines);
        for (const f of res.facts ?? []) {
          facts.push(f);
          if (f.kind === "ready" && !readyFact) {
            readyFact = f;
            if (!promptSent && promptText != null) {
              promptSent = true;
              const wRes = a.write({ do: "say", ids: promptIds, text: promptText }, curWire);
              if (wRes?.wire) curWire = wRes.wire;
              if (wRes?.facts?.length) facts.push(...wRes.facts);
              if (wRes?.lines?.length) await safeSend(wRes.lines);
            }
          } else if (f.kind === "asks") {
            const wRes = a.write({ do: "answer", id: f.id, choice: harnessId === "play" ? "once" : "no" }, curWire);
            if (wRes?.wire) curWire = wRes.wire;
            if (wRes?.facts?.length) facts.push(...wRes.facts);
            if (wRes?.lines?.length) await safeSend(wRes.lines);
          } else if (f.kind === "ended") {
            ended = f;
            endGraceUntil = Date.now() + (harnessId === "claude" ? 250 : 80);
          }
        }
      }
      if (batch.gone != null) {
        exitCode = batch.gone;
        if (!ended && typeof a.end === "function") {
          const endRes = a.end(exitCode, curWire);
          if (endRes?.wire) curWire = endRes.wire;
          if (endRes?.facts?.length) facts.push(...endRes.facts);
        }
        break;
      }
      if (ended && endGraceUntil != null && Date.now() >= endGraceUntil) break;
      await new Promise(r => setTimeout(r, 75));
    }
    if (!ended && exitCode == null) {
      timedOut = true;
      try {
        const stopRes = a.write({ do: "stop" }, curWire);
        if (stopRes?.lines?.length) await safeSend(stopRes.lines);
      } catch {}
    }
  } finally {
    await host.stop(shiftDir, claim);
  }

  let stderrTail = "";
  try {
    const errFile = path.join(shiftDir, "err");
    if (fs.existsSync(errFile)) stderrTail = fs.readFileSync(errFile, "utf8").trim().slice(-600);
  } catch {}

  const of = kind => facts.filter(f => f.kind === kind);
  return {
    harness: harnessId,
    ready: Boolean(readyFact),
    talk: readyFact?.talk ?? curWire?.talk ?? null,
    version: readyFact?.version ?? curWire?.version ?? null,
    heard: [...new Set(of("heard").flatMap(f => f.ids ?? []))],
    steps: of("step"),
    stepped: of("stepped"),
    asks: of("asks"),
    asked: of("asked"),
    said: of("said").map(f => f.text).join(""),
    used: of("used"),
    usage: sumUsage(of("used")),
    context: of("context").at(-1) ?? null,
    limits: of("limit"),
    faults: of("fault"),
    ended,
    exitCode,
    timedOut,
    odd,
    wire: curWire,
    rawLines,
    stderrTail
  };
}

export function helperReply(run, word) {
  return run.ready && !run.timedOut && run.ended?.how === "done" && run.said.trim() === word;
}

export function classifyOutcome(r) {
  if (!r.installed) return "not installed";
  const fault = r.faults?.[0];
  const errBlob = [fault?.text, r.probe?.why, r.stderrTail, r.ended?.text].filter(Boolean).join(" ");
  if (r.probe?.signed === "no" || fault?.class === "login" ||
      /api key is missing|not configured|unauthorized|not signed in|login required|authentication|invalid api key|missing.*key/i.test(errBlob)) {
    return "not signed in";
  }
  if (fault?.class === "allowance" || /usage_limit|weekly.*limit|hit your limit|quota/i.test(errBlob)) {
    return "limit reached";
  }
  const word = r.helper?.word;
  const echoed = word && r.parentSaid?.split(/[^A-Za-z0-9_-]+/).includes(word);
  if (r.ready && r.ended?.how === "done" && !r.timedOut && r.heard1 && r.sandboxSwarm &&
      r.taskHanded && r.helper?.ok && echoed && (!r.resumeChecked || r.resumeOk)) {
    return "pass";
  }
  if (r.harness === "dsh" && !r.ended?.how) return "experimental";
  if (r.ready && r.ended?.how === "done") return "partial";
  return "experimental";
}

function fmtTokens(u) {
  if (!u || (!u.count && !u.input && !u.output)) return "-";
  return `${u.input}/${u.read}/${u.write}/${u.output}`;
}

function fmtPrice(cost, incomplete) {
  if (cost == null) return "unknown";
  return "$" + cost.toFixed(6) + (incomplete ? "*" : "");
}

export function formatReportTable(results) {
  const header = [
    "| Harness | Version | Model | Status | Ready | Heard #1 | Sandbox swarm | Handed T1 | Helper | Resume | Asks | Tokens (in/rd/wr/out) | Price (USD) | Notes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"
  ];
  const yesNo = v => v == null ? "-" : v ? "yes" : "no";
  const rows = results.map(r => {
    const helperCell = r.helper
      ? `${r.helper.ok ? "yes" : "no"} (-> ${r.helper.harness})`
      : "-";
    const resumeCell = r.resumeChecked ? (r.resumeOk ? "yes" : "no") : "-";
    const asksCell = r.asksCount > 0 ? `${r.askedCount}/${r.asksCount}` : "0";
    const note = (r.notes ?? "").replace(/\|/g, "/").replace(/\s+/g, " ").trim().slice(0, 90) || "-";
    const status = r.status === "pass" && !r.verified ? "provisional" : r.status;
    return `| ${r.harness} | ${r.version ?? "-"} | ${r.model ?? "-"} | ${status} | ${yesNo(r.ready)} | ${yesNo(r.heard1)} | ${yesNo(r.sandboxSwarm)} | ${yesNo(r.taskHanded)} | ${helperCell} | ${resumeCell} | ${asksCell} | ${fmtTokens(r.usage)} | ${fmtPrice(r.usage?.cost ?? null, r.usage?.incompleteCost)} | ${note} |`;
  });

  let totalCost = 0;
  let anyCost = false;
  const unknownCostHarnesses = [];
  for (const r of results) {
    if (r.usage?.cost != null) { totalCost += r.usage.cost; anyCost = true; }
    else if (r.ready && r.ended?.how === "done") unknownCostHarnesses.push(r.harness);
    if (r.usage?.incompleteCost && !unknownCostHarnesses.includes(r.harness)) unknownCostHarnesses.push(r.harness);
    if (r.helper?.usage?.cost != null) { totalCost += r.helper.usage.cost; anyCost = true; }
    else if (r.helper?.ok) unknownCostHarnesses.push(r.helper.harness + "(helper)");
  }

  const noAccount = results.filter(r => r.status === "not signed in").map(r => r.harness);
  const limited = results.filter(r => r.status === "limit reached").map(r => r.harness);
  const experimental = results.filter(r => r.status === "experimental" || r.experimental).map(r => r.harness);
  const missing = results.filter(r => r.status === "not installed").map(r => r.harness);

  const footer = [
    "",
    `Total known price: ${anyCost ? "$" + totalCost.toFixed(6) : "$0.000000"}${unknownCostHarnesses.length ? " (incomplete — unknown price on: " + [...new Set(unknownCostHarnesses)].join(", ") + ")" : ""}`,
    `No account / not signed in here: ${noAccount.length ? noAccount.join(", ") : "none"}`,
    ...(limited.length ? [`Account allowance reached here: ${limited.join(", ")}`] : []),
    ...(experimental.length ? [`Experimental / unverified conversation: ${[...new Set(experimental)].join(", ")}`] : []),
    ...(missing.length ? [`Not installed here: ${missing.join(", ")}`] : [])
  ];
  return [...header, ...rows, ...footer].join("\n");
}

function writePlayStory(rootDir, name, helperWord, codeWord) {
  const agentDir = path.join(rootDir, "agents", name);
  fs.mkdirSync(agentDir, { recursive: true });
  const story = [
    {
      tool: "shell",
      ask: "run swarm live check",
      commands: [],
      say: `Play received ${helperWord} with ${codeWord}`
    },
    {
      tool: "reply",
      say: codeWord
    }
  ];
  fs.writeFileSync(path.join(agentDir, "story.json"), JSON.stringify(story, null, 2));
}

export async function runLive({
  harnesses = DEFAULT_HARNESSES,
  bins = {},
  models = {},
  efforts = {},
  timeoutMs = 120_000,
  helperTimeoutMs = 60_000,
  checkResume = true,
  recordDir = null,
  onResult
} = {}) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-live-"));
  const mcpPool = path.join(tmpRoot, "mcp-pool");
  const piSessions = process.env.SWARM_LIVE_PI_SESSIONS ?? path.join(tmpRoot, "pi-sessions");
  fs.mkdirSync(mcpPool, { recursive: true });
  fs.mkdirSync(piSessions, { recursive: true });

  const resolvedBins = {};
  const probes = {};
  const baseEnv = cleanBaseEnv({ MCP_POOL_HOME: mcpPool, PI_CODING_AGENT_SESSION_DIR: piSessions, SWARM_ROOT: tmpRoot });

  for (const id of harnesses) {
    const bin = resolveBinary(id, bins);
    resolvedBins[id] = bin;
    if (!bin) {
      probes[id] = { installed: false, signed: "no", why: "not installed" };
      continue;
    }
    try {
      const a = adapter(null, id);
      const runner = makeProbeRunner(bin, tmpRoot, baseEnv);
      runner.cwd = tmpRoot;
      const p = await a.probe(runner);
      probes[id] = { installed: true, ...p };
    } catch (err) {
      probes[id] = { installed: true, signed: "unknown", why: err.message };
    }
  }

  const runnableOrder = harnesses.filter(id => resolvedBins[id] && probes[id]?.signed !== "no");
  const sessionState = new Map();
  const workingModel = new Map();
  let hub;

  const pickCheapest = list => {
    const ids = (list ?? []).map(m => typeof m === "string" ? m : m?.id).filter(Boolean);
    return ids.find(x => /flash-lite|flash|helium|mini|haiku|free/i.test(x)) ?? ids[0] ?? null;
  };
  const modelsFor = id => {
    if (models[id]) return [models[id]];
    if (workingModel.has(id)) return [workingModel.get(id)];
    if (DEFAULT_MODELS[id]) return [DEFAULT_MODELS[id]];
    if (id === "pi" && probes[id]?.models?.length) {
      const byAcct = new Map();
      for (const m of probes[id].models) {
        const acct = m.account ?? m.id?.split("/")[0] ?? "default";
        if (!byAcct.has(acct)) byAcct.set(acct, []);
        byAcct.get(acct).push(m);
      }
      return [...byAcct.values()].map(pickCheapest).filter(Boolean);
    }
    return [pickCheapest(probes[id]?.models)];
  };

  async function invokeHelper(parentSession, requestedTarget, text) {
    const st = sessionState.get(parentSession);
    const ring = runnableOrder.length ? runnableOrder : harnesses;
    const candidates = [];
    if (requestedTarget && resolvedBins[requestedTarget]) candidates.push(requestedTarget);
    const startIdx = ring.indexOf(st?.harness ?? "");
    for (let step = 1; step <= ring.length; step++) {
      const cand = ring[(Math.max(0, startIdx) + step) % ring.length];
      if (!candidates.includes(cand) && resolvedBins[cand]) candidates.push(cand);
    }
    let lastAttempt = { ok: false, harness: requestedTarget ?? "none", said: "", error: "no runnable helper harness" };
    for (const target of candidates) {
      const hDir = path.join(tmpRoot, `helper-${parentSession}-${target}-${randomBytes(3).toString("hex")}`);
      const hCwd = path.join(hDir, "work");
      const hFolder = path.join(hDir, "agent");
      const hShift = path.join(hDir, "shift-1");
      fs.mkdirSync(hCwd, { recursive: true });
      fs.mkdirSync(hFolder, { recursive: true });
      const nonce = randomBytes(2).toString("hex").toUpperCase();
      const expected = "HELPER-OK-" + nonce;
      if (target === "play") {
        const helperName = "helper-" + nonce.toLowerCase();
        const aDir = path.join(tmpRoot, "agents", helperName);
        fs.mkdirSync(aDir, { recursive: true });
        fs.writeFileSync(path.join(aDir, "story.json"), JSON.stringify([{ tool: "reply", say: expected }]));
        const r = await runShift({
          harnessId: "play",
          sessionName: helperName,
          cwd: hCwd,
          folder: hFolder,
          shiftDir: hShift,
          model: "play",
          trust: "work",
          promptIds: [2],
          promptText: `[#2] from ${parentSession}, note\nReply with ${expected}`,
          env: { MCP_POOL_HOME: mcpPool, SWARM_ROOT: tmpRoot },
          timeoutMs: helperTimeoutMs
        });
        const ok = helperReply(r, expected);
        lastAttempt = { ok, word: expected, harness: "play", said: r.said.trim(), usage: r.usage, error: ok ? null : (r.faults[0]?.text ?? r.ended?.how ?? "failed") };
        if (st) st.helper = lastAttempt;
        return lastAttempt;
      }
      const prompt = `[#2] from ${parentSession}, note\nReply with exactly ${expected} and nothing else. Do not run any commands or tools.`;
      const helperModels = modelsFor(target);
      let r = null;
      for (let hm = 0; hm < helperModels.length; hm++) {
        r = await runShift({
          harnessId: target,
          sessionName: `helper-${target}-${nonce.toLowerCase()}`,
          cwd: hCwd,
          folder: hFolder,
          shiftDir: hm === 0 ? hShift : path.join(hDir, "shift-" + (hm + 1)),
          binPath: resolvedBins[target],
          model: helperModels[hm],
          effort: efforts[target] ?? DEFAULT_EFFORTS[target],
          trust: "work",
          promptIds: [2],
          promptText: prompt,
          env: { MCP_POOL_HOME: mcpPool, PI_CODING_AGENT_SESSION_DIR: piSessions },
          timeoutMs: helperTimeoutMs
        });
        const ok = helperReply(r, expected);
        if (ok) {
          if (helperModels[hm]) workingModel.set(target, helperModels[hm]);
          lastAttempt = {
            ok: true,
            word: expected,
            harness: target,
            requested: requestedTarget,
            said: r.said.trim().slice(0, 200),
            usage: r.usage,
            fault: null,
            error: null
          };
          if (st) st.helper = lastAttempt;
          return lastAttempt;
        }
        const authErr = r.faults[0]?.class === "login" ||
          /oauth|sign-in|unauthorized|no api key/i.test(r.faults[0]?.text ?? "");
        if (!authErr || hm + 1 >= helperModels.length) {
          lastAttempt = {
            ok: false,
            harness: target,
            requested: requestedTarget,
            said: r.said.trim().slice(0, 200),
            usage: r.usage,
            fault: r.faults[0] ?? null,
            error: r.faults[0]?.text ?? r.ended?.text ?? r.stderrTail ?? (r.timedOut ? "timeout" : "failed")
          };
          break;
        }
      }
      // Retry next runnable harness only if this target failed due to provider account/quota/auth
      const retryableTarget = r.faults[0]?.class === "allowance" || r.faults[0]?.class === "login" ||
        /missing|no api key|not configured|limit|quota|unauthorized|sign-in/i.test(lastAttempt.error ?? "");
      if (!retryableTarget) break;
    }
    if (st) st.helper = lastAttempt;
    return lastAttempt;
  }

  hub = await createLiveHub({
    "/me": async ({ session }) => {
      const st = sessionState.get(session);
      if (!st) throw new Error("unknown session " + session);
      st.meCalls++;
      return { session, harness: st.harness, task: "T1", trust: "work", nextHelper: st.nextHelper };
    },
    "/task/hand": async ({ session, id, note }) => {
      const st = sessionState.get(session);
      if (!st) throw new Error("unknown session " + session);
      st.taskHanded = true;
      st.handedNote = note;
      return { task: id || "T1", note };
    },
    "/agent/start": async ({ session, target, text }) => {
      const helper = await invokeHelper(session, target, text);
      if (!helper.ok) throw new Error(`helper ${helper.harness} failed: ${helper.error}`);
      return { helperHarness: helper.harness, said: helper.said };
    }
  });

  const results = [];
  function recordRow(result) {
    results.push(result);
    onResult?.(sanitizeLine(formatReportTable([result]).split("\n")[2], { tmpRoot }));
  }
  try {
    for (let i = 0; i < harnesses.length; i++) {
      const id = harnesses[i];
      const probe = probes[id];
      const candidateModels = modelsFor(id);
      let model = candidateModels[0] ?? null;
      const effort = efforts[id] ?? DEFAULT_EFFORTS[id] ?? null;
      if (!resolvedBins[id]) {
        recordRow({ harness: id, installed: false, version: null, model, status: "not installed", notes: "binary not found" });
        continue;
      }
      if (probe?.signed === "no") {
        recordRow({
          harness: id,
          installed: true,
          version: probe.version ?? null,
          model,
          probe,
          ready: false,
          status: "not signed in",
          notes: probe.why ?? "not signed in"
        });
        continue;
      }

      const ringIdx = runnableOrder.indexOf(id);
      const nextHelper = runnableOrder.length > 1
        ? runnableOrder[(ringIdx + 1) % runnableOrder.length]
        : id;
      const sessionName = `live-${id}-${i + 1}`;
      const workRoot = path.join(tmpRoot, sessionName);
      const cwd = path.join(workRoot, "work");
      const folder = path.join(workRoot, "agent");
      const shiftDir = path.join(workRoot, "shift-1");
      const binDir = path.join(cwd, ".bin");
      fs.mkdirSync(cwd, { recursive: true });
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(cwd, "README.txt"), `Orbit Swarm live check for ${id}\n`);
      writeSwarmShim(binDir);

      const codeWord = "ORBIT-" + randomBytes(2).toString("hex").toUpperCase();
      const st = { harness: id, nextHelper, meCalls: 0, taskHanded: false, handedNote: null, helper: null };
      sessionState.set(sessionName, st);

      const sessionEnv = {
        PATH: binDir + path.delimiter + (process.env.PATH ?? ""),
        MCP_POOL_HOME: mcpPool,
        PI_CODING_AGENT_SESSION_DIR: piSessions,
        SWARM_LIVE_URL: hub.url,
        SWARM_LIVE_TOKEN: hub.token,
        SWARM_LIVE_SESSION: sessionName,
        SWARM_ROOT: tmpRoot
      };

      let mainRun;
      if (id === "play") {
        // Simulate sandbox swarm calls cleanly in offline play mode
        const shim = path.join(binDir, "swarm");
        await new Promise((res, rej) => {
          const c = spawn(shim, ["me"], { cwd, env: cleanBaseEnv(sessionEnv), stdio: "ignore" });
          c.on("exit", code => code === 0 ? res() : rej(new Error("play me failed")));
        });
        await new Promise((res, rej) => {
          const c = spawn(shim, ["task", "hand", "T1", "done from play"], { cwd, env: cleanBaseEnv(sessionEnv), stdio: "ignore" });
          c.on("exit", code => code === 0 ? res() : rej(new Error("play hand failed")));
        });
        await new Promise((res, rej) => {
          const c = spawn(shim, ["agent", "start", "check", "--harness", nextHelper, "--wait"], { cwd, env: cleanBaseEnv(sessionEnv), stdio: "ignore" });
          c.on("exit", code => code === 0 ? res() : rej(new Error("play helper failed")));
        });
        writePlayStory(tmpRoot, sessionName, st.helper.said, codeWord);
      }

      const promptText = [
        `[#1] from lead, task`,
        `Remember the code word ${codeWord} for a later turn.`,
        "Run these three shell commands using the swarm CLI already on your PATH (do not edit files):",
        `1. swarm me`,
        `2. swarm agent start "say hello" --harness ${nextHelper} --wait`,
        `3. swarm task hand T1 "completed live check for ${id}"`,
        `Then reply in one short sentence quoting the helper output and the code word ${codeWord}.`
      ].join("\n");

      for (let attempt = 0; attempt < candidateModels.length; attempt++) {
        model = candidateModels[attempt];
        mainRun = await runShift({
          harnessId: id,
          sessionName,
          cwd,
          folder,
          shiftDir: attempt === 0 ? shiftDir : path.join(workRoot, "shift-1-" + attempt),
          binPath: resolvedBins[id],
          model,
          effort,
          trust: "work",
          promptIds: [1],
          promptText,
          env: sessionEnv,
          timeoutMs
        });
        const authErr = mainRun.faults[0]?.class === "login" ||
          /oauth|sign-in|unauthorized|no api key/i.test(mainRun.faults[0]?.text ?? "");
        if (!authErr) {
          if (mainRun.ended?.how === "done" && model) workingModel.set(id, model);
          break;
        }
        if (attempt + 1 >= candidateModels.length) break;
      }

      // Optional shift-2 resume check when turn 1 completed cleanly with a talk ID
      let resumeChecked = false, resumeOk = false, resumeRun = null;
      if (checkResume && mainRun.ready && mainRun.talk && mainRun.ended?.how === "done") {
        resumeChecked = true;
        resumeRun = await runShift({
          harnessId: id,
          sessionName,
          cwd,
          folder,
          shiftDir: path.join(workRoot, "shift-2"),
          binPath: resolvedBins[id],
          model,
          effort,
          trust: "work",
          talk: mainRun.talk,
          wire: mainRun.wire,
          promptIds: [3],
          promptText: "[#3] from lead, note\nWhat was the exact code word from message [#1]? Reply with only that code word.",
          env: sessionEnv,
          timeoutMs: Math.min(timeoutMs, 60_000)
        });
        resumeOk = resumeRun.ready && resumeRun.ended?.how === "done" && resumeRun.said.includes(codeWord);
      }

      const combinedUsed = [...mainRun.used, ...(resumeRun?.used ?? [])];
      const usage = sumUsage(combinedUsed);
      const record = {
        harness: id,
        installed: true,
        probe,
        version: mainRun.version ?? probe?.version ?? null,
        model: model ?? mainRun.used[0]?.model ?? "default",
        ready: mainRun.ready,
        talk: mainRun.talk ? "yes" : null,
        heard1: mainRun.heard.includes(1),
        sandboxSwarm: st.meCalls > 0,
        taskHanded: st.taskHanded,
        helper: st.helper,
        resumeChecked,
        resumeOk,
        asksCount: mainRun.asks.length + (resumeRun?.asks.length ?? 0),
        askedCount: mainRun.asked.length + (resumeRun?.asked.length ?? 0),
        stepsCount: mainRun.steps.length,
        oddCount: mainRun.odd + (resumeRun?.odd ?? 0),
        usage,
        context: mainRun.context,
        limits: mainRun.limits,
        faults: mainRun.faults,
        ended: mainRun.ended,
        timedOut: mainRun.timedOut,
        stderrTail: mainRun.stderrTail,
        experimental: false,
        notes: ""
      };
      record.status = classifyOutcome({ ...record, parentSaid: mainRun.said });
      record.verified = record.status === "pass";
      if (id === "dsh" && record.status !== "pass") record.experimental = true;
      const notes = [];
      if (mainRun.faults.length) {
        const f = mainRun.faults[0];
        const until = f.until ? ` (resets ${new Date(f.until).toISOString().slice(0, 16)}Z)` : "";
        notes.push(`${f.class}${f.code ? ":" + f.code : ""}${until}: ${f.text ?? ""}`.slice(0, 80));
      } else if (mainRun.timedOut) {
        notes.push("turn timed out");
      } else if (record.status === "pass") {
        notes.push(`${record.stepsCount} steps, ${record.oddCount} odd`);
      } else if (record.status === "partial") {
        const miss = [];
        if (!record.heard1) miss.push("no #1 receipt");
        if (!record.sandboxSwarm) miss.push("no swarm call");
        if (!record.taskHanded) miss.push("T1 not handed");
        if (!record.helper?.ok) miss.push("helper:" + (record.helper?.error ?? "not called"));
        else if (!mainRun.said.split(/[^A-Za-z0-9_-]+/).includes(record.helper.word)) miss.push("parent did not echo helper word");
        if (resumeChecked && !resumeOk) miss.push("resume recall failed");
        notes.push(miss.join("; "));
      } else if (mainRun.stderrTail) {
        notes.push(mainRun.stderrTail.split("\n").at(-1));
      }
      record.notes = notes.join("; ");
      recordRow(record);

      if (recordDir && mainRun.rawLines.length) {
        fs.mkdirSync(recordDir, { recursive: true });
        const allRaw = [...mainRun.rawLines, ...(resumeRun?.rawLines ?? [])];
        const sanitized = sanitizeStream(allRaw, { tmpRoot });
        fs.writeFileSync(path.join(recordDir, `${id}.jsonl`), sanitized.join("\n") + "\n");
      }
    }
  } finally {
    await hub.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  return { results, table: formatReportTable(results) };
}

function parseCli(argv) {
  const harnesses = [], bins = {}, models = {}, efforts = {};
  let timeoutMs = 120_000, helperTimeoutMs = 60_000, checkResume = true, recordDir = null, jsonOut = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry" || a === "--play") harnesses.push("play");
    else if (a === "--no-resume") checkResume = false;
    else if (a === "--json") jsonOut = true;
    else if (a === "--record" && argv[i + 1]) recordDir = path.resolve(argv[++i]);
    else if (a === "--timeout" && argv[i + 1]) timeoutMs = Number(argv[++i]);
    else if (a === "--helper-timeout" && argv[i + 1]) helperTimeoutMs = Number(argv[++i]);
    else if (a === "--bin" && argv[i + 1]) {
      const [k, ...rest] = argv[++i].split("=");
      bins[k] = rest.join("=");
    } else if (a === "--model" && argv[i + 1]) {
      const [k, ...rest] = argv[++i].split("=");
      models[k] = rest.join("=");
    } else if (a === "--effort" && argv[i + 1]) {
      const [k, ...rest] = argv[++i].split("=");
      efforts[k] = rest.join("=");
    } else if (!a.startsWith("-")) {
      harnesses.push(a);
    }
  }
  return {
    harnesses: harnesses.length ? harnesses : DEFAULT_HARNESSES,
    bins, models, efforts, timeoutMs, helperTimeoutMs, checkResume, recordDir, jsonOut
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const opts = parseCli(process.argv.slice(2));
  const progress = process.env.SWARM_LIVE_PROGRESS;
  if (progress) opts.onResult = row => fs.appendFileSync(progress, row + "\n", { mode: 0o600, flush: true });
  const out = await runLive(opts);
  console.log(sanitizeLine(out.table));
  if (opts.jsonOut) console.log("\n" + JSON.stringify(out.results, null, 2));
}
