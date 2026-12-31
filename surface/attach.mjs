import { execFileSync } from "node:child_process";
import path from "node:path";
import { clean } from "../core/guard-text.mjs";
import { identity as procIdentity } from "../host/identity.mjs";
import { window } from "../host/window.mjs";
import { fail } from "../core/answer.mjs";
import { parse } from "./line.mjs";
import acp from "../harness/acp.json" with { type: "json" };

export const native = new Set(["claude", "codex", "pi", "play", ...acp.filter(h => h.screen).map(h => h.id)]);

const ENV_HARNESS = [
  ["CODEX_THREAD_ID", "codex"],
  ["CLAUDE_CODE_SESSION_ID", "claude"],
  ["PI_SESSION_ID", "pi"]
];

const PROGRAM_HARNESS = new Map([
  ["claude", "claude"],
  ["codex", "codex"],
  ["pi", "pi"],
  ...acp.filter(h => h.program).map(h => [path.basename(h.program), h.id])
]);

export function nativeHelp(harness, lang = "en") {
  if (lang === "zh") {
    return [
      `swarm ${harness} [--zone 分区] [--role 角色] [--name 名称] [--title 标题]`,
      "",
      `在 ${harness} 原生交互界面中启动一个新的受控对话。`,
      "退出界面后控制权会交还给调度服务。",
      `若要接入已运行的对话，请执行：swarm enter --zone 分区 [--harness ${harness} --talk 会话ID]`
    ].join("\n");
  }
  return [
    `swarm ${harness} [--zone ZONE] [--role ROLE] [--name NAME] [--title TEXT]`,
    "",
    `Start a new managed conversation in ${harness}'s native interface.`,
    "Control returns to the hub when you exit the interface.",
    `To register an already-running conversation instead, run: swarm enter --zone ZONE [--harness ${harness} --talk ID]`
  ].join("\n");
}

export function detectConversation(env = process.env, ppid = process.ppid) {
  for (const [key, harness] of ENV_HARNESS) {
    const talk = env?.[key];
    if (typeof talk === "string" && talk.trim()) return { harness, talk: talk.trim() };
  }
  const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "env", "timeout"]);
  let cur = ppid;
  const seen = new Set();
  while (Number.isSafeInteger(cur) && cur > 1 && !seen.has(cur) && seen.size < 8) {
    seen.add(cur);
    let line;
    try {
      line = execFileSync("ps", ["-o", "ppid=,comm=", "-p", String(cur)], { encoding: "utf8", timeout: 1000 }).trim();
    } catch { break; }
    const match = /^(\d+)\s+(.+)$/.exec(line);
    if (!match) break;
    const parent = Number(match[1]);
    const comm = path.basename(match[2].trim()).replace(/^-/, "");
    const harness = PROGRAM_HARNESS.get(comm);
    if (harness) {
      const info = procIdentity(cur);
      if (info?.born) return { harness, pid: info.pid, born: info.born };
    }
    if (!SHELLS.has(comm)) break;
    cur = parent;
  }
  return null;
}

export async function startVisit(client, harness, rest, signal) {
  if (!client.table.functions.some(f => f.name === "enter")) {
    await client.rejected?.("enter", "unknown", signal);
    fail("right", `swarm ${harness} opens a native session on a local board; on a joined board, ask an administrator or use swarm agent start`);
  }
  const { args, form } = parse(client.table, ["enter", "--harness", harness, ...rest]);
  if (args.talk || Object.keys(form).length) fail("usage", "use swarm enter for an existing conversation");
  const plan = await client.do("enter", args, { cwd: process.cwd() });
  return runVisit(client, plan, signal);
}

export async function watch(client, name, { signal, json, write }) {
  let at = -1, seen = 0;
  async function read() {
    const page = await client.read("said", { id: name }, { signal });
    // The last step and words of a report can share one timestamp.
    const fresh = page.facts.filter(f => f.at >= at).slice(seen);
    for (const fact of fresh) {
      write(json ? JSON.stringify(fact) : fact.kind + "  " + clean(fact.text).text);
      seen = fact.at === at ? seen + 1 : 1;
      at = fact.at;
    }
    return page;
  }

  for (;;) {
    const page = await read();
    if (page.ended != null) return;
    const ref = "session/" + page.name;
    for await (const patch of client.follow({ since: page.seq, rows: true }, { signal })) {
      if (patch.reset) break;
      if (!Object.hasOwn(patch.rows, ref) && !patch.events.some(e => e.ref === ref)) continue;
      if ((await read()).ended != null) return;
    }
  }
}

export async function attach(client, { name, now = false }, signal) {
  const plan = await client.do("agent.visit", { name, now });
  return runVisit(client, plan, signal);
}

async function runVisit(client, plan, interruption) {
  const signal = interruption ? AbortSignal.any([client.signal, interruption]) : client.signal;
  const ref = { name: plan.name, shift: plan.shift };
  let child, cancellation;
  const hangup = () => { cancellation ??= child.cancel(); };
  const resize = () => child.resize();
  try {
    signal.throwIfAborted();
    const localeEnv = {};
    for (const k of ["SWARM_LANG", "LC_ALL", "LC_MESSAGES", "LANG"]) if (process.env[k]) localeEnv[k] = process.env[k];
    child = window(plan.env ? { ...plan, env: { ...localeEnv, ...plan.env } } : plan);
    const { pid, born, group } = child.claim;
    const permit = await client.do("agent.register", { ...ref, pid, born, pgid: group });
    if (!permit.go) throw Error("native interface launch refused");
    signal.throwIfAborted();
    process.on("SIGWINCH", resize);
    process.once("SIGHUP", hangup);
    process.once("SIGTERM", hangup);
    signal.addEventListener("abort", hangup, { once: true });
    child.release();
    return await child.done;
  } finally {
    process.off("SIGWINCH", resize);
    process.off("SIGHUP", hangup);
    process.off("SIGTERM", hangup);
    signal.removeEventListener("abort", hangup);
    await (cancellation ?? child?.cancel());
    if (!client.signal.aborted) await client.do("agent.back", ref);
  }
}
