import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { CODE } from "../core/paths.mjs";
import { testOwnerEnv, trackFolder } from "./cleanup.mjs";

export const SWARM_BIN = path.join(CODE, "bin", "swarm");
const BASE_PATH = [path.join(CODE, "bin"), path.dirname(process.execPath), "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export function makeTemp(t, prefix = "sw-way-") {
  const base = process.platform === "darwin" ? "/private/tmp" : os.tmpdir();
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, prefix)));
  trackFolder(dir, t);
  return dir;
}

export function envOf(root, port, extra = {}) {
  const pathExtra = extra.PATH_EXTRA ? extra.PATH_EXTRA + ":" : "";
  const { PATH_EXTRA: _, ...rest } = extra;
  return {
    ...testOwnerEnv(),
    PATH: pathExtra + BASE_PATH,
    HOME: root,
    SWARM_HOME: root,
    SWARM_ROOT: root,
    SWARM_PORT: String(port),
    SWARM_DEMO: "1",
    NO_COLOR: "1",
    TERM: "xterm",
    TMPDIR: process.platform === "darwin" ? "/private/tmp" : os.tmpdir(),
    ...rest
  };
}

export function cli(env, args, { input, timeout = 15000 } = {}) {
  try {
    return { code: 0, stdout: execFileSync(SWARM_BIN, args, { env, input, encoding: "utf8", timeout, stdio: "pipe" }), stderr: "" };
  } catch (e) {
    return { code: e.status ?? -1, stdout: e.stdout?.toString() ?? "", stderr: e.stderr?.toString() ?? e.message };
  }
}

export function cliAsync(env, args, { input, timeout = 15000 } = {}) {
  return new Promise(resolve => {
    const child = execFile(SWARM_BIN, args, { env, encoding: "utf8", timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === "number" ? err.code : -1) : 0, stdout: stdout ?? "", stderr: stderr ?? (err?.message ?? "") });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

export function httpReq(opts, method, reqPath, payload = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = payload == null ? null : (typeof payload === "string" ? payload : JSON.stringify(payload));
    const req = http.request({
      ...opts, path: reqPath, method,
      headers: { ...(raw != null ? { "content-type": "application/json", "content-length": Buffer.byteLength(raw) } : {}), ...headers }
    }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", c => { body += c; });
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(body); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body, json });
      });
    });
    req.on("error", reject);
    req.setTimeout(8000, () => req.destroy(new Error("timeout")));
    if (raw != null) req.end(raw); else req.end();
  });
}

export const parse = s => { try { return JSON.parse(s); } catch { return null; } };
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function waitFor(fn, ms = 7000, step = 40) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(step);
  }
  return last;
}

export function writeMockAcp(filePath, version = "1.0.0") {
  const src = `#!${process.execPath}
import { createInterface } from "node:readline";
import fs from "node:fs";
import path from "node:path";
process.on("SIGTERM", () => process.exit(0));
process.stdin.on("end", () => process.exit(0));
if (process.argv.includes("--version")) { console.log("mock-acp ${version}"); process.exit(0); }
const rl = createInterface({ input: process.stdin });
let sid = "acp-talk-" + process.pid;
let pendingId = null;
const send = obj => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
const memFile = () => path.join(process.cwd(), ".mock-acp-mem-" + sid);
rl.on("line", line => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "MockACP", version: "${version}" } } });
  } else if (method === "session/new") {
    send({ id, result: { sessionId: sid, models: { currentModelId: "mock-m1", availableModels: [{ modelId: "mock-m1", name: "Mock M1" }] }, configOptions: [{ id: "model", category: "model", currentValue: "mock-m1", options: [{ value: "mock-m1", name: "Mock M1" }] }] } });
  } else if (method === "session/resume" || method === "session/load") {
    sid = params?.sessionId || sid;
    send({ id, result: { sessionId: sid } });
  } else if (method === "session/cancel") {
    if (pendingId != null) { const pid = pendingId; pendingId = null; send({ id: pid, result: { stopReason: "cancelled" } }); }
  } else if (method === "session/prompt") {
    const text = params?.prompt?.[0]?.text ?? "";
    const remember = /Remember the word ([\\w-]+)\\./.exec(text);
    if (remember) {
      try { fs.writeFileSync(memFile(), remember[1]); } catch {}
      send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ready" } } } });
      send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 } } });
    } else if (text.includes("Run the shell command") && text.includes("swarm me")) {
      send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc1", name: "bash", title: "swarm me" } } });
      send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 } } });
    } else if (text.includes("Count slowly")) {
      pendingId = id;
      send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "1" } } } });
    } else if (text.includes("What was the word")) {
      let word = ""; try { word = fs.readFileSync(memFile(), "utf8"); } catch {}
      send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: word } } } });
      send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 } } });
    } else {
      send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello from MockACP!" } } } });
      send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 50 } } });
    }
  } else if (id !== undefined) send({ id, result: {} });
});
`;
  fs.writeFileSync(filePath, src, { mode: 0o755 });
}
