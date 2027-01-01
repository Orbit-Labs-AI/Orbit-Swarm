import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { empty, fact } from "./shape.mjs";
import { lines, receipt, serverMap, words } from "./wire.mjs";
import { promptFiles, tools } from "./kit.mjs";
import { classifyFault, cutOpenSteps, isLengthError, readJsonlSlice, recorded, stepFrom, stepHash } from "./codec.mjs";

const IGNORED_TYPES = new Set([
  "turn_start",
  "turn_end",
  "message_start",
  "message_update",
  "tool_execution_update",
  "entry_appended",
  "extension_error",
  "auto_compaction_start",
  "agent_end"
]);

async function probe(run) {
  const [ver, listed] = await Promise.all([
    run(["pi", "--version"]),
    run(["pi", "--list-models", "--no-mcp"])
  ]);
  const models = [];
  for (const line of listed.out.split("\n")) {
    const [account, id, context] = line.trim().split(/\s+/);
    const m = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(context ?? "");
    if (m) {
      models.push({
        account,
        id: account + "/" + id,
        window: +m[1] * ({ k: 1000, m: 1_000_000 }[m[2].toLowerCase()] ?? 1)
      });
    }
  }
  return {
    version: ver.code ? null : ver.out.trim().split("\n")[0] || null,
    signed: listed.code ? "unknown" : models.length ? "yes" : "no",
    accounts: [...new Set(models.map(m => m.account))],
    models
  };
}

function screen(s, kit = {}) {
  const files = promptFiles(kit);
  // A walled process must not try to install missing packages during RPC startup.
  const env = s.walled ? { PI_OFFLINE: "1" } : {};
  const root = s.folder + "/kit";
  const program = s.piProgram ?? "pi";
  const trust = s.trust ?? "work";
  const argv = [program, "-e", path.join(import.meta.dirname, "pi/swarm.ts")];
  if (s.piHome) argv.push("--agent-dir", s.piHome);
  if (s.talk || s.fresh || s.id) argv.push("--session-id", s.talk || s.fresh || s.id);
  if (s.model) argv.push("--model", s.model);
  if (s.effort) argv.push("--thinking", s.effort);
  if (s.home === false || s.isolated || trust === "look") {
    argv.push("--no-extensions", "--no-skills", "--no-context-files");
  }
  if (files["prompt.md"]) argv.push("--system-prompt", root + "/prompt.md");
  if (files["instructions.md"]) argv.push("--append-system-prompt", root + "/instructions.md");
  if (kit.skills?.length) argv.push("--skill", root + "/skills");
  const { allow, deny, code } = tools("pi", kit.tools, trust);
  if (trust !== "look") {
    for (const p of kit.plugins ?? []) if (p.harness === "pi") argv.push("--extension", p.folder);
    if (code.length && !allow?.includes("codemode") && !deny.includes("codemode")) {
      if (allow) allow.push("codemode");
      else argv.push("--tools", "+codemode");
    }
    if (kit.servers?.length) {
      if (s.home === false || s.isolated) argv.push("-e", "builtin:mcp");
      files["mcp.json"] = JSON.stringify(serverMap(kit.servers));
      env.SWARM_MCP = root + "/mcp.json";
    } else if (s.home === false || s.isolated) {
      argv.push("--no-mcp");
    }
  } else {
    argv.push("--no-mcp");
  }
  if (allow?.length) argv.push("--tools", allow.join(","));
  else if (allow) argv.push("--no-tools");
  if (deny.length) argv.push("--exclude-tools", deny.join(","));
  return { argv, files, env };
}

function start(session, kit = {}) {
  const config = screen(session, kit);
  return {
    ...config,
    argv: [...config.argv, "--mode", "rpc"],
    lines: lines({ type: "get_state" }),
    wire: {
      v: 1,
      sent: [],
      openSteps: [],
      end: null,
      pendingFault: null,
      hadStep: false,
      until: null
    }
  };
}

/** Never sends Pi RPC commands that persist into the user's global settings.json. */
function write(act, state) {
  if (act.do === "stop") return { lines: lines({ type: "abort" }), wire: state };
  if (act.do !== "say") return;
  return {
    lines: lines({ type: "prompt", message: act.text, streamingBehavior: act.cut ? "steer" : "followUp" }),
    wire: { ...state, sent: [...state.sent, ...(act.ids ?? [])] }
  };
}

function read(line, prev) {
  const m = JSON.parse(line);
  const { type, data, message: a } = m;
  const wire = { ...prev };
  const facts = [], out = [];
  const emit = (kind, fields) => facts.push(fact(kind, fields));

  if (type === "response") {
    if (!m.success) {
      const f = classifyFault(m.error, wire.until, false, "account/pi");
      facts.push(f, fact("ended", { how: "fault", text: f.text }));
    } else if (m.command === "get_state") {
      emit("ready", {
        talk: data?.sessionId ?? null,
        model: data?.model ? data.model.provider + "/" + data.model.id : null,
        version: data?.version ?? null
      });
    } else if (data?.contextUsage) {
      emit("context", { used: data.contextUsage.tokens ?? null, window: data.contextUsage.contextWindow ?? null });
    }
  } else if (type === "agent_start") {
    wire.hadStep = false;
    emit("began");
  } else if (type === "message_end" && a?.role === "user") {
    receipt(wire, words(a.content), facts);
  } else if (type === "message_end" && a?.role === "assistant") {
    const text = words(a.content), u = a.usage;
    if (text) emit("said", { text });
    if (u) {
      emit("used", {
        id: a.responseId ?? (a.timestamp != null ? String(a.timestamp) : null),
        model: a.provider && a.model ? a.provider + "/" + a.model : a.model ?? null,
        input: u.input ?? null,
        read: u.cacheRead ?? null,
        write: u.cacheWrite ?? null,
        output: u.output ?? null,
        cost: u.cost?.total ?? null,
        ms: a.durationMs ?? null,
        n: 1
      });
    }
    if (a.stopReason === "error") {
      const errMsg = a.errorMessage ?? "provider error";
      if (isLengthError(errMsg)) {
        wire.pendingFault = null;
        wire.end = fact("ended", { how: "length", text: errMsg });
      } else {
        const f = classifyFault(errMsg, wire.until, Boolean(wire.hadStep), a.provider ? "account/" + a.provider : "account/pi");
        wire.pendingFault = f;
        wire.end = fact("ended", { how: "fault", text: f.text });
      }
    } else if (a.stopReason === "length") {
      wire.pendingFault = null;
      wire.end = fact("ended", { how: "length", text: text || null });
    } else if (a.stopReason === "aborted") {
      wire.pendingFault = null;
      wire.end = fact("ended", { how: "stopped", text: text || null });
    } else {
      wire.pendingFault = null;
      wire.end = fact("ended", { how: "done", text: text || null });
    }
  } else if (type === "message_end") {
    // system / toolResult message_end: benign
  } else if (type === "tool_execution_start") {
    wire.hadStep = true;
    wire.openSteps = [...(wire.openSteps ?? []), m.toolCallId];
    emit("step", {
      id: m.toolCallId,
      tool: m.toolName,
      text: m.args?.command ?? m.args?.path ?? m.args?.url ?? JSON.stringify(m.args ?? {}),
      from: stepFrom(m.toolName, m.args)
    });
  } else if (type === "tool_execution_end") {
    wire.openSteps = (wire.openSteps ?? []).filter(x => x !== m.toolCallId);
    emit("stepped", {
      id: m.toolCallId,
      ok: !m.isError,
      ms: m.durationMs ?? null,
      sum: stepHash(m.result),
      cut: null
    });
  } else if (type === "auto_compaction_end") {
    if (!m.aborted) emit("compacted");
  } else if (type === "agent_settled") {
    if (m.aborted) {
      facts.push(fact("ended", { how: "stopped", text: null }));
    } else {
      if (wire.pendingFault) facts.push(wire.pendingFault);
      facts.push(wire.end ?? fact("ended", { how: "fault", text: null }));
    }
    wire.end = null;
    wire.pendingFault = null;
    wire.hadStep = false;
    out.push({ type: "get_session_stats" });
  } else if (m.method === "setStatus" && m.statusKey === "swarm.limit" && m.statusText) {
    for (const { window, used, resetAt } of JSON.parse(m.statusText)) {
      const resets = resetAt == null ? null : Date.parse(resetAt);
      if (used >= 1 && Number.isFinite(resets)) wire.until = resets;
      emit("limit", { window, used, resets: Number.isFinite(resets) ? resets : null });
    }
  } else if (type === "extension_ui_request" || m.method === "setStatus") {
    // Other extension UI status messages are benign.
  } else if (!IGNORED_TYPES.has(type)) {
    return { facts, lines: lines(...out), wire, odd: 1 };
  }
  return { facts, lines: lines(...out), wire };
}

function end(_code, wire) {
  return { facts: cutOpenSteps(wire) };
}

function question({ model, system, input = "", piProgram = "pi", piHome, home = true } = {}) {
  const argv = [
    piProgram,
    "--no-session",
    "--no-tools",
    "--no-mcp",
    "--no-skills",
    "--no-context-files",
    ...(home === false ? ["--no-extensions"] : []),
    "--no-prompt-templates",
    "--no-themes",
    "--mode", "json",
    "--thinking", "off"
  ];
  if (piHome) argv.push("--agent-dir", piHome);
  if (model) argv.push("--model", model);
  if (system) argv.push("--system-prompt", system);
  argv.push("-p");
  return {
    argv,
    env: {},
    input,
    read(out, err, code) {
      if (code !== 0) throw new Error(err?.trim() || out?.trim() || `pi exited with code ${code}`);
      let last = null;
      for (const line of out.split("\n")) {
        if (!line.startsWith("{")) continue;
        try {
          const m = JSON.parse(line);
          if (m.type === "message_end" && m.message?.role === "assistant") last = m.message;
        } catch {}
      }
      if (!last) return { text: out.trim(), used: null };
      if (last.stopReason === "error") throw new Error(last.errorMessage || "pi question failed");
      const u = last.usage;
      const used = u ? {
        id: last.responseId ?? (last.timestamp != null ? String(last.timestamp) : "ask"),
        model: last.provider && last.model ? last.provider + "/" + last.model : last.model ?? null,
        input: u.input ?? null,
        read: u.cacheRead ?? null,
        write: u.cacheWrite ?? null,
        output: u.output ?? null,
        cost: u.cost?.total ?? null,
        ms: last.durationMs ?? null,
        n: 1
      } : null;
      return { text: words(last.content), used };
    }
  };
}

function piSessionFiles(dir = path.join(os.homedir(), ".pi", "agent", "sessions")) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const walk = d => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".jsonl")) out.push(full);
    }
  };
  walk(dir);
  return out;
}

function findPiFile(id, dir) {
  if (!id || /[/\\\0]/.test(id)) return null;
  return piSessionFiles(dir).find(f => f.includes(id)) ?? null;
}

function record(talk, from = 0, opts = {}) {
  const file = opts.file ?? findPiFile(talk, opts.dir);
  if (!file) return { facts: [], next: from };
  const { entries, next } = readJsonlSlice(file, from);
  const facts = [];
  for (const row of entries) {
    if (row.type !== "message" || row.message?.role !== "assistant") continue;
    const a = row.message;
    const text = words(a.content);
    if (text) facts.push(fact("said", { text }));
    const u = a.usage;
    if (u) {
      facts.push(fact("used", {
        id: a.responseId ?? (row.id ?? String(a.timestamp ?? next)),
        model: a.provider && a.model ? a.provider + "/" + a.model : a.model ?? null,
        input: u.input ?? null,
        read: u.cacheRead ?? null,
        write: u.cacheWrite ?? null,
        output: u.output ?? null,
        cost: u.cost?.total ?? null,
        ms: a.durationMs ?? null,
        n: 1
      }));
    }
  }
  return { facts, next };
}

async function talks({ since = 0, dir } = {}) {
  const result = [];
  for (const file of piSessionFiles(dir)) {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st || st.mtimeMs < since) continue;
    const { entries } = readJsonlSlice(file, 0, 64 * 1024);
    const header = entries.find(e => e.type === "session");
    const firstUser = entries.find(e => e.type === "message" && e.message?.role === "user");
    const id = header?.id ?? path.basename(file, ".jsonl");
    result.push({
      id,
      title: firstUser ? words(firstUser.message.content).slice(0, 120) : id,
      cwd: header?.cwd ?? null,
      at: st.mtimeMs,
      bytes: st.size
    });
  }
  return result.sort((a, b) => b.at - a.at);
}

async function* spoken(id, { from = 0, dir, file: explicit, damaged } = {}) {
  const file = explicit ?? findPiFile(id, dir);
  if (!file) return;
  let n = 0;
  for (const row of recorded(file, damaged)) {
    if (row.type !== "message" || !row.message) continue;
    const role = row.message.role;
    if (!["user", "assistant", "toolResult"].includes(role)) continue;
    const text = words(row.message.content);
    if (!text) continue;
    if (n++ < from) continue;
    yield {
      n,
      at: Date.parse(row.timestamp) || row.message.timestamp || null,
      who: role === "user" ? "person" : role === "assistant" ? "agent" : "tool",
      text
    };
  }
}

export const pi = {
  ...empty,
  id: "pi",
  name: "Pi",
  program: "pi",
  talk: "given",
  env: "PI_SESSION_ID",
  can: {
    ...empty.can,
    steer: true,
    ask: true,
    screen: true,
    move: true,
    live: [],
    usage: "answer",
    cost: true,
    context: true,
    limits: true,
    kit: ["prompt", "instructions", "skills", "tools.allow", "tools.deny", "tools.code", "servers", "plugins"],
    keeps: ["look", "tools.deny", "alone"],
    before: true,
    inner: false
  },
  probe,
  start,
  write,
  read,
  end,
  screen,
  record,
  talks,
  spoken,
  question
};
