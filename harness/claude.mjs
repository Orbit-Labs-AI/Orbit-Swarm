import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { empty, fact } from "./shape.mjs";
import { lines, modelId, receipt, responses, serverMap, words } from "./wire.mjs";
import { promptFiles, tools } from "./kit.mjs";
import { accountHash, classifyFault, cutOpenSteps, isLengthError, readJsonlSlice, recorded, stepFrom, stepHash } from "./codec.mjs";

const control = (subtype, request_id, params) => ({ type: "control_request", request_id, request: { subtype, ...params } });
const init = control("initialize", "init");
const stream = [
  "-p",
  "--input-format", "stream-json",
  "--output-format", "stream-json",
  "--verbose",
  "--replay-user-messages",
  "--permission-prompt-tool", "stdio"
];

async function probe(run) {
  const status = await run(["claude", "auth", "status"]);
  const { out } = await run(["claude", ...stream, "--no-session-persistence"], {
    input: JSON.stringify(init) + "\n",
    until: m => m.response?.request_id === "init"
  });
  const data = responses(out).find(m => m.response?.request_id === "init")?.response?.response;
  const auth = responses(status.out)[0];
  const signed = !status.code && auth?.loggedIn !== false ? "yes" : "no";
  const same = accountHash(data?.account?.organization ?? auth?.orgId ?? auth?.accountUuid ?? null);
  return {
    version: data?.claude_code_version ?? null,
    signed,
    accounts: signed === "yes" ? [{ id: "claude", same, plan: data?.account?.subscriptionType ?? auth?.subscriptionType ?? null }] : [],
    models: (data?.models ?? []).map(m => ({
      id: m.resolvedModel || m.value,
      name: m.displayName,
      levels: m.supportedEffortLevels ?? [],
      auto: Boolean(m.supportsAutoMode)
    }))
  };
}

function screen(s, kit = {}) {
  const root = s.folder + "/kit";
  const files = promptFiles(kit);
  const argv = ["claude"];
  const trust = s.trust ?? "work";
  const mode = trust === "look" ? "dontAsk" : trust === "all" ? "bypassPermissions" : s.auto ? "auto" : "acceptEdits";
  argv.push("--permission-mode", mode);
  if (s.talk) argv.push("--resume", s.talk);
  else if (s.fresh ?? s.id) argv.push("--session-id", s.fresh ?? s.id);
  if (s.model) argv.push("--model", modelId(s));
  if (s.effort) argv.push("--effort", s.effort);
  if (s.home === false || s.isolated) argv.push("--setting-sources", "project", "--strict-mcp-config");
  if (files["prompt.md"]) argv.push("--system-prompt-file", root + "/prompt.md");
  if (files["instructions.md"]) argv.push("--append-system-prompt-file", root + "/instructions.md");
  if (kit.skills?.length) argv.push("--plugin-dir", root);
  for (const p of kit.plugins ?? []) if (p.harness === "claude") argv.push("--plugin-dir", p.folder);
  if (kit.servers?.length) {
    files["mcp.json"] = JSON.stringify({ mcpServers: serverMap(kit.servers) });
    argv.push("--mcp-config", root + "/mcp.json");
  }
  const { allow, deny, extraAllow } = tools("claude", kit.tools, trust);
  if (allow) {
    const allowed = [...new Set([...allow, ...extraAllow])];
    argv.push("--tools", allow.join(","), "--allowedTools", allowed.join(","));
  } else if (extraAllow.length) {
    argv.push("--allowedTools", extraAllow.join(","));
  }
  if (deny.length) argv.push("--disallowedTools", deny.join(","));
  return { argv, files, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } };
}

function start(s, kit = {}) {
  const config = screen(s, kit);
  return {
    ...config,
    argv: [...config.argv, ...stream],
    lines: lines(init),
    wire: {
      v: 1,
      talk: s.talk ?? s.fresh ?? s.id ?? null,
      model: modelId(s) ?? null,
      version: null,
      totals: s.wire?.totals ?? {},
      totalCost: s.wire?.totalCost ?? null,
      partialBooked: s.wire?.partialBooked ?? {},
      partial: {},
      openSteps: [],
      sent: [],
      requests: {},
      until: null,
      error: null,
      busy: false,
      stopping: false,
      hadStep: false,
      n: 0
    }
  };
}

function write(act, state) {
  const wire = { ...state, n: state.n + 1 };
  let message;
  if (act.do === "say") {
    wire.stopping = false;
    wire.sent = [...wire.sent, ...(act.ids ?? [])];
    message = { type: "user", message: { role: "user", content: act.text }, ...(act.cut && { priority: "next" }) };
  } else if (act.do === "stop") {
    wire.stopping = true;
    message = control("interrupt", String(wire.n));
  } else if (act.do === "answer" && Object.hasOwn(wire.requests, act.id)) {
    const req = wire.requests[act.id];
    const response = act.choice === "once" || act.choice === "session"
      ? {
          behavior: "allow",
          updatedInput: req.input,
          updatedPermissions: act.choice === "session"
            ? req.permission_suggestions?.filter(p => p.destination === "session")
            : undefined
        }
      : { behavior: "deny", message: act.why || "Not approved" };
    message = { type: "control_response", response: { subtype: "success", request_id: act.id, response } };
    wire.requests = { ...wire.requests };
    delete wire.requests[act.id];
    return { wire, lines: lines(message), facts: [fact("asked", { id: act.id })] };
  } else {
    return;
  }
  return { wire, lines: lines(message) };
}

/**
 * Reconciles Claude's cumulative per-model counters across turns, --resume, and prior partial
 * crash bookings. Marks uncertain differences null rather than guessing or emitting negative tokens.
 */
function bookResult(w, result, emit) {
  const totals = result?.modelUsage;
  const entries = totals ? Object.entries(totals) : [];
  const answerCount = Object.keys(w.partial ?? {}).length || result?.num_turns || 1;
  if (entries.length) {
    const tokenKeys = ["inputTokens", "cacheReadInputTokens", "cacheCreationInputTokens", "outputTokens"];
    const hasTotalCost = Number.isFinite(result?.total_cost_usd) && result.total_cost_usd >= 0;
    const anyDecreased = entries.some(([model, now]) => {
      const old = w.totals?.[model];
      return Boolean(old && tokenKeys.some(k => now[k] != null && old[k] != null && now[k] < old[k]));
    });
    let totalCostDelta = null;
    if (hasTotalCost) {
      if (w.totalCost == null || anyDecreased) totalCostDelta = result.total_cost_usd;
      else {
        const diff = result.total_cost_usd - w.totalCost;
        totalCostDelta = diff < 0 ? null : diff;
      }
    }
    const rows = [];
    for (const [model, now] of entries) {
      const old = w.totals?.[model];
      const pb = w.partialBooked?.[model];
      const decreased = Boolean(old && tokenKeys.some(k => now[k] != null && old[k] != null && now[k] < old[k]));
      const delta = (k, partialKey) => {
        if (now[k] == null) return null;
        if (decreased) return partialKey && pb ? null : now[k];
        const raw = old ? now[k] - (old[k] ?? 0) : now[k];
        if (partialKey && pb) {
          if (pb[partialKey] == null) return null;
          const adj = raw - pb[partialKey];
          return adj < 0 ? null : adj;
        }
        return raw < 0 ? null : raw;
      };
      const input = delta("inputTokens", "input");
      const read = delta("cacheReadInputTokens", "read");
      const writeTok = delta("cacheCreationInputTokens", "write");
      const output = delta("outputTokens");
      const cost = delta("costUSD");
      const unchanged = Boolean(old && !decreased && [input, read, writeTok, output].every(v => v === 0) && (cost === 0 || cost == null));
      rows.push({ model, input, read, write: writeTok, output, cost, unchanged });
    }
    const active = rows.filter(r => !r.unchanged);
    if (!active.length && rows.length === 1 && totalCostDelta != null && totalCostDelta > 0) active.push(rows[0]);
    if (totalCostDelta != null && active.length === 1 && active[0].cost == null) active[0].cost = totalCostDelta;
    for (const row of active) {
      emit("used", {
        id: result.uuid ? result.uuid + ":" + row.model : row.model + ":" + w.n,
        model: row.model,
        input: row.input,
        read: row.read,
        write: row.write,
        output: row.output,
        cost: row.cost,
        ms: result.duration_api_ms ?? null,
        n: answerCount
      });
    }
    w.totals = { ...totals };
    if (hasTotalCost) w.totalCost = result.total_cost_usd;
    else if (entries.every(([, now]) => Number.isFinite(now?.costUSD))) {
      w.totalCost = entries.reduce((sum, [, now]) => sum + now.costUSD, 0);
    }
    const nextPb = { ...(w.partialBooked ?? {}) };
    for (const [model] of entries) delete nextPb[model];
    w.partialBooked = nextPb;
  } else {
    bookPartial(w, emit);
  }
  w.partial = {};
}

function bookPartial(w, emit) {
  const booked = { ...(w.partialBooked ?? {}) };
  for (const entry of Object.values(w.partial ?? {})) {
    emit("used", { ...entry, output: null, cost: null, ms: null, n: 1 });
    const prev = booked[entry.model] ?? { input: 0, read: 0, write: 0 };
    booked[entry.model] = {
      input: entry.input == null || prev.input == null ? null : prev.input + entry.input,
      read: entry.read == null || prev.read == null ? null : prev.read + entry.read,
      write: entry.write == null || prev.write == null ? null : prev.write + entry.write
    };
  }
  w.partialBooked = booked;
  w.partial = {};
}

function read(line, prev) {
  const m = JSON.parse(line);
  const { message: a, response: r } = m;
  const wire = { ...prev };
  const facts = [], out = [];
  const emit = (kind, data) => facts.push(fact(kind, data));

  if (m.swarm === "end") {
    bookPartial(wire, emit);
    facts.push(...cutOpenSteps(wire));
    wire.openSteps = [];
    return { facts, lines: [], wire };
  }
  if (m.type === "control_response") {
    if (r?.subtype === "error") {
      const f = classifyFault(r.error, wire.until, false, "account/claude");
      facts.push(f, fact("ended", { how: "fault", text: f.text }));
    } else if (r?.request_id === "init") {
      if (r.response?.claude_code_version) wire.version = r.response.claude_code_version;
      emit("ready", wire);
    } else if (r?.request_id === "context") {
      emit("context", { used: r.response?.totalTokens ?? null, window: r.response?.maxTokens ?? null });
    }
  } else if (m.type === "control_request" && m.request?.subtype === "can_use_tool") {
    const req = m.request;
    wire.requests = { ...wire.requests, [m.request_id]: req };
    const detail = req.tool_name === "Bash" && typeof req.input?.command === "string"
      ? req.input.command
      : req.input && typeof req.input === "object" ? JSON.stringify(req.input) : (req.input ?? null);
    emit("asks", {
      id: m.request_id,
      what: req.tool_name,
      tool: req.tool_name,
      detail,
      choices: ["once", "session", "no"]
    });
  } else if (m.type === "system") {
    if (m.subtype === "compact_boundary") emit("compacted");
    else if (m.subtype === "init") {
      if (m.session_id) wire.talk = m.session_id;
      if (m.model) wire.model = m.model;
      if (m.claude_code_version) wire.version = m.claude_code_version;
    } else if (!["status", "hook_started", "hook_progress", "hook_response", "task_started", "task_progress", "task_notification", "files_persisted", "api_retry", "thinking_tokens", "elicitation_complete", "local_command_output"].includes(m.subtype)) {
      return { facts, lines: lines(...out), wire, odd: 1 };
    }
  } else if (m.type === "user" && a) {
    const text = words(a.content);
    if (text && !wire.busy) {
      emit("began");
      wire.busy = true;
      wire.stopping = false;
      wire.hadStep = false;
    }
    receipt(wire, text, facts);
    if (Array.isArray(a.content)) {
      for (const b of a.content) {
        if (b.type === "tool_result") {
          wire.openSteps = (wire.openSteps ?? []).filter(x => x !== b.tool_use_id);
          emit("stepped", { id: b.tool_use_id, ok: !b.is_error, ms: null, sum: stepHash(b.content), cut: null });
        }
      }
    }
  } else if (m.type === "assistant" && a) {
    if (m.error || m.is_api_error_message) {
      wire.error = {
        code: m.api_error ?? m.error ?? null,
        api_error: m.api_error ?? null,
        api_error_type: m.api_error_type ?? null,
        rateLimitInfo: m.api_error_params?.rate_limit_info ?? null,
        message: words(a.content) || m.error
      };
      const resetsAt = m.api_error_params?.rate_limit_info?.resetsAt;
      if (resetsAt != null) wire.until = resetsAt * 1000;
    } else {
      const u = a.usage;
      if (u && a.id && !Object.hasOwn(wire.partial ?? {}, a.id)) {
        const used = {
          id: a.id,
          model: a.model ?? wire.model,
          input: u.input_tokens ?? null,
          read: u.cache_read_input_tokens ?? null,
          write: u.cache_creation_input_tokens ?? null
        };
        wire.partial = { ...wire.partial, [a.id]: used };
        if ([used.input, used.read, used.write].every(Number.isFinite)) {
          emit("context", { used: used.input + used.read + used.write });
        }
      }
      for (const b of a.content ?? []) {
        if (b.type === "text" && b.text) emit("said", { text: b.text });
        if (b.type === "tool_use") {
          wire.hadStep = true;
          wire.openSteps = [...(wire.openSteps ?? []), b.id];
          emit("step", {
            id: b.id,
            tool: b.name,
            text: b.input?.command ?? b.input?.file_path ?? b.input?.url ?? b.input?.query ?? JSON.stringify(b.input ?? {}),
            from: stepFrom(b.name, b.input)
          });
        }
      }
    }
  } else if (["tool_progress", "tool_use_summary", "auth_status", "prompt_suggestion", "stream_event"].includes(m.type)) {
    // Heartbeat, summary, and auxiliary status events emitted by Claude Code 2.1+
  } else if (["tool_progress", "tool_use_summary", "auth_status", "prompt_suggestion", "stream_event"].includes(m.type)) {
    // Heartbeat, summary, and auxiliary status events emitted by Claude Code 2.1+
  } else if (m.type === "rate_limit_event") {
    const info = m.rate_limit_info ?? {};
    const windows = Object.entries(info.unifiedWindows ?? {});
    if (windows.length) {
      for (const [window, win] of windows) {
        const resets = win.resetsAt == null ? null : win.resetsAt * 1000;
        if (win.status === "rejected") wire.until = resets;
        emit("limit", { window, used: win.utilization ?? null, resets });
      }
    } else if (info.rateLimitType) {
      const resets = info.resetsAt == null ? null : info.resetsAt * 1000;
      if (info.status === "rejected") wire.until = resets;
      emit("limit", { window: info.rateLimitType, used: info.status === "rejected" ? 1 : null, resets });
    }
  } else if (m.type === "result") {
    bookResult(wire, m, emit);
    if (m.subagent_stats?.spawned != null) wire.inner = m.subagent_stats.spawned;
    const interrupted = Boolean(
      wire.stopping && !wire.error &&
      !isLengthError({ code: m.subtype, message: m.result ?? m.errors?.[0] }) ||
      m.stop_reason === "interrupted" || m.subtype === "interrupted" || m.subtype === "error_interrupted" ||
      (m.is_error && /interrupt/i.test(String(m.result ?? m.errors?.[0] ?? "")))
    );
    if (interrupted) {
      emit("ended", { how: "stopped", text: m.result ?? null });
    } else if (m.is_error || wire.error) {
      const errObj = wire.error ?? { code: m.subtype, message: m.result ?? m.errors?.[0] ?? m.subtype };
      if (isLengthError(errObj)) {
        emit("ended", { how: "length", text: errObj.message ?? m.result ?? null });
      } else {
        const f = classifyFault(errObj, wire.until, Boolean(wire.hadStep), "account/claude");
        facts.push(f, fact("ended", { how: "fault", text: f.text }));
      }
    } else if (m.stop_reason === "max_tokens") {
      emit("ended", { how: "length", text: m.result ?? null });
    } else if (m.stop_reason === "refusal") {
      emit("ended", { how: "refused", text: m.result ?? null });
    } else {
      emit("ended", { how: "done", text: m.result ?? null });
    }
    wire.error = null;
    wire.busy = false;
    wire.stopping = false;
    wire.hadStep = false;
    out.push(control("get_context_usage", "context"));
  } else {
    return { facts, lines: lines(...out), wire, odd: 1 };
  }
  return { facts, lines: lines(...out), wire };
}

function end(_code, prev) {
  const wire = { ...prev };
  const facts = [];
  bookPartial(wire, (kind, data) => facts.push(fact(kind, data)));
  facts.push(...cutOpenSteps(wire));
  wire.openSteps = [];
  return { facts, wire };
}

function question({ model, system, input = "", configDir } = {}) {
  const argv = [
    "claude", "-p",
    "--tools", "",
    "--no-session-persistence",
    "--setting-sources", "project",
    "--strict-mcp-config",
    "--output-format", "json"
  ];
  if (model) argv.push("--model", model);
  if (system) argv.push("--system-prompt", system);
  const dir = configDir || process.env.CLAUDE_CONFIG_DIR;
  return {
    argv,
    env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", ...(dir && { CLAUDE_CONFIG_DIR: dir }) },
    input,
    read(out, err, code) {
      if (code !== 0) throw new Error(err?.trim() || out?.trim() || `claude exited with code ${code}`);
      const data = JSON.parse(out.trim());
      if (data.is_error) throw new Error(data.result || "claude question failed");
      const entry = Object.entries(data.modelUsage ?? {})[0];
      const u = entry?.[1];
      const used = u ? {
        id: data.uuid ?? "ask",
        model: entry[0],
        input: u.inputTokens ?? null,
        read: u.cacheReadInputTokens ?? null,
        write: u.cacheCreationInputTokens ?? null,
        output: u.outputTokens ?? null,
        cost: u.costUSD ?? data.total_cost_usd ?? null,
        ms: data.duration_api_ms ?? null,
        n: data.num_turns ?? 1
      } : null;
      return { text: String(data.result ?? ""), used };
    }
  };
}

function claudeSessionFiles(dir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects")) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const proj of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!proj.isDirectory()) continue;
    const sub = path.join(dir, proj.name);
    for (const f of fs.readdirSync(sub)) {
      if (f.endsWith(".jsonl")) out.push(path.join(sub, f));
    }
  }
  return out;
}

function findClaudeFile(id, dir) {
  if (!id || /[/\\\0]/.test(id)) return null;
  return claudeSessionFiles(dir).find(f => path.basename(f, ".jsonl") === id) ?? null;
}

function record(talk, from = 0, opts = {}) {
  const file = opts.file ?? findClaudeFile(talk, opts.dir);
  if (!file) return { facts: [], next: from };
  const { entries, next } = readJsonlSlice(file, from);
  const facts = [];
  const seen = new Set();
  for (const m of entries) {
    if (m.type === "assistant" && m.message) {
      for (const b of m.message.content ?? []) if (b.type === "text" && b.text) facts.push(fact("said", { text: b.text }));
      const u = m.message.usage;
      if (u && m.message.id && !seen.has(m.message.id)) {
        seen.add(m.message.id);
        facts.push(fact("used", {
          id: m.message.id,
          model: m.message.model ?? null,
          input: u.input_tokens ?? null,
          read: u.cache_read_input_tokens ?? null,
          write: u.cache_creation_input_tokens ?? null,
          output: u.output_tokens ?? null,
          cost: null,
          n: 1
        }));
      }
    }
  }
  return { facts, next };
}

async function talks({ since = 0, dir } = {}) {
  const result = [];
  for (const file of claudeSessionFiles(dir)) {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st || st.mtimeMs < since) continue;
    const { entries } = readJsonlSlice(file, 0, 64 * 1024);
    const id = path.basename(file, ".jsonl");
    const firstUser = entries.find(e => e.type === "user" && e.message);
    result.push({
      id,
      title: firstUser ? words(firstUser.message.content).slice(0, 120) : id,
      cwd: firstUser?.cwd ?? null,
      at: st.mtimeMs,
      bytes: st.size
    });
  }
  return result.sort((a, b) => b.at - a.at);
}

async function* spoken(id, { from = 0, dir, file: explicit, damaged } = {}) {
  const file = explicit ?? findClaudeFile(id, dir);
  if (!file) return;
  let n = 0;
  for (const row of recorded(file, damaged)) {
    if (!row.message || !["user", "assistant"].includes(row.type)) continue;
    const text = words(row.message.content);
    if (!text) continue;
    if (n++ < from) continue;
    yield { n, at: Date.parse(row.timestamp) || null, who: row.type === "user" ? "person" : "agent", text };
  }
}

export const claude = {
  ...empty,
  id: "claude",
  name: "Claude Code",
  program: "claude",
  talk: "given",
  env: "CLAUDE_CODE_SESSION_ID",
  can: {
    ...empty.can,
    steer: true,
    ask: true,
    screen: true,
    move: false,
    live: [],
    usage: "turn",
    cost: true,
    context: true,
    limits: true,
    kit: ["prompt", "instructions", "skills", "tools.allow", "tools.deny", "servers", "plugins"],
    keeps: ["look", "asks", "tools.deny"],
    before: true,
    inner: true
  },
  probe,
  start,
  read,
  write,
  end,
  screen,
  record,
  talks,
  spoken,
  question
};
