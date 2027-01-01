import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TMP } from "../core/paths.mjs";
import { claude } from "./claude.mjs";
import { pi } from "./pi.mjs";
import { configEnv } from "./index.mjs";

const STRIP_ENV = [
  "SWARM_DOOR", "SWARM_KEY", "SWARM_SESSION", "SWARM_SHIFT", "SWARM_LEASE", "SWARM_ZONE",
  "ORBIT_SESSION", "ORBIT_ZONE", "PI_SESSION_ID", "PI_SESSION_FILE",
  "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "REX_BLOCK", "REX_AGENT_DEPTH",
  "NODE_OPTIONS", "BASH_ENV", "ENV"
];

export function selectAskAdapter(adapters, { harness, model } = {}) {
  const list = Array.isArray(adapters) ? adapters : Object.values(adapters ?? {});
  if (harness) {
    const found = list.find(a => a?.id === harness);
    if (!found) throw new Error(`unknown harness: ${harness}`);
    if (!found.can?.ask || typeof found.question !== "function") {
      throw new Error(`harness ${found.id} cannot answer a tool-free question (can.ask is false)`);
    }
    return found;
  }
  const eligible = list.filter(a => a?.can?.ask === true && typeof a.question === "function");
  if (!eligible.length) {
    throw new Error("no harness here supports tool-free questions (can.ask)");
  }
  if (model && model.includes("/")) {
    const pi = eligible.find(a => a.id === "pi");
    if (pi) return pi;
  }
  return eligible[0];
}

export function cleanAskEnv(baseEnv = process.env, extra = {}, tempDir) {
  const env = { ...baseEnv };
  for (const name of STRIP_ENV) delete env[name];
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  if (tempDir) env.MCP_POOL_HOME = tempDir;
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (v == null) delete env[k];
    else env[k] = String(v);
  }
  return env;
}

function defaultRun({ argv, env, input, cwd, signal, timeoutMs, maxBuffer }) {
  return new Promise((resolve, reject) => {
    const [program, ...args] = argv;
    const child = execFile(program, args, { env, cwd, signal, timeout: timeoutMs, maxBuffer }, (error, stdout, stderr) => {
      if (error) {
        if (error.name === "AbortError" || signal?.aborted) {
          const aborted = new Error("question aborted");
          aborted.code = "ABORT_ERR";
          return reject(aborted);
        }
        if (typeof error.code === "number") {
          return resolve({ code: error.code, out: stdout, err: stderr });
        }
        return reject(error);
      }
      resolve({ code: 0, out: stdout, err: stderr });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

/**
 * Single tool-free question for guard screening and translation.
 * Only adapters declaring can.ask === true and question() are permitted.
 */
export async function ask(hub, {
  harness,
  model,
  system = "",
  input = "",
  most,
  signal,
  timeoutMs = 45_000,
  adapters,
  run = defaultRun,
  baseEnv = process.env,
  tmpRoot
} = {}) {
  const pool = adapters ?? hub?.live?.adapters ?? hub?.adapters ?? [claude, pi];
  const adapter = selectAskAdapter(pool, { harness, model });
  const row = hub?.tables?.harness?.get?.(adapter.id);
  const spec = adapter.question({ model, system, input, most, home: row?.home !== 0 });
  if (!spec || !Array.isArray(spec.argv) || !spec.argv.length || typeof spec.read !== "function") {
    throw new Error(`adapter ${adapter.id} returned an invalid question spec`);
  }
  const baseTmp = tmpRoot ?? (fs.existsSync(TMP) ? TMP : os.tmpdir());
  fs.mkdirSync(baseTmp, { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(baseTmp, "ask-"));
  fs.chmodSync(dir, 0o700);
  const env = cleanAskEnv(configEnv(adapter.id, row?.dir, baseEnv), spec.env, dir);
  const argv = row?.path && spec.argv[0] === (adapter.program ?? adapter.id)
    ? [row.path, ...spec.argv.slice(1)]
    : spec.argv;
  const maxBuffer = Math.max(64 * 1024, Number.isFinite(most) ? most * 8 : 512 * 1024);
  try {
    const { code, out, err } = await run({
      argv,
      env,
      input: spec.input ?? input,
      cwd: dir,
      signal,
      timeoutMs,
      maxBuffer
    });
    const parsed = spec.read(out, err, code);
    if (!parsed || typeof parsed.text !== "string") {
      throw new Error(`${adapter.id} did not return a text answer`);
    }
    const text = Number.isFinite(most) && most > 0 ? parsed.text.slice(0, most) : parsed.text;
    return { text, used: parsed.used ?? null, harness: adapter.id };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
