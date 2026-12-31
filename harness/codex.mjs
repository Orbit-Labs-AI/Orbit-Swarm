import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { empty, fact } from "./shape.mjs";
import { lines, modelId, parts, receipt, responses, serverMap, words } from "./wire.mjs";
import { accountHash, classifyFault, cutOpenSteps, isLengthError, readJsonlSlice, recorded, stepFrom, stepHash } from "./codec.mjs";

const initialize = {
  id: 1,
  method: "initialize",
  params: {
    clientInfo: { name: "orbit-swarm", title: "Orbit Swarm", version: "0.1.0" },
    capabilities: {
      optOutNotificationMethods: [
        "item/agentMessage/delta",
        "item/reasoning/textDelta",
        "item/reasoning/summaryTextDelta",
        "item/commandExecution/outputDelta"
      ]
    }
  }
};
const initialized = { method: "initialized" };
const argv = ["codex", "--disable", "memories", "app-server", "--stdio"];

const IGNORED_METHODS = new Set([
  "thread/started",
  "thread/status/changed",
  "mcpServer/startupStatus/updated",
  "hook/started",
  "hook/completed",
  "remoteControl/status/changed",
  "skills/changed",
  "account/updated",
  "warning",
  "deprecationNotice",
  "thread/goal/cleared",
  "item/agentMessage/delta",
  "item/reasoning/textDelta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/summaryPartAdded",
  "item/commandExecution/outputDelta"
]);

const TOOL_ITEMS = new Set([
  "commandExecution",
  "fileChange",
  "mcpToolCall",
  "webSearch",
  "dynamicToolCall",
  "collabAgentToolCall"
]);

function policy(trust = "work", walled = false) {
  if (trust === "look") return { approvalPolicy: "never", sandbox: "read-only" };
  if (trust === "all") return { approvalPolicy: "never", sandbox: "danger-full-access" };
  // Behind external walls, disable Codex's internal Seatbelt sandbox so macOS doesn't nest sandboxes.
  return { approvalPolicy: "on-request", sandbox: walled ? "danger-full-access" : "workspace-write" };
}

function sandboxPolicy(trust = "work", walled = false) {
  if (trust === "look") return { type: "readOnly" };
  if (trust === "all" || walled) return { type: "dangerFullAccess" };
  // Open network in workspaceWrite so SWARM_DOOR local socket remains reachable.
  return { type: "workspaceWrite", networkAccess: true };
}

const version = data => data?.userAgent?.split(" ")[0].split("/")[1] ?? null;

async function probe(run) {
  const status = await run(["codex", "login", "status"]);
  const input = lines(
    initialize,
    initialized,
    { id: 2, method: "model/list", params: {} },
    { id: 3, method: "account/read", params: {} }
  ).join("\n") + "\n";
  const seen = new Set();
  const { out } = await run(argv, {
    input,
    until: m => {
      if (m.id === 2 || m.id === 3) seen.add(m.id);
      return (seen.has(2) && seen.has(3)) || (m.id === 2 && Boolean(m.error));
    }
  });
  const replies = responses(out);
  const data = replies.find(m => m.id === 2)?.result?.data ?? [];
  const acct = replies.find(m => m.id === 3)?.result;
  const acctId = acct?.workspaceRouting?.chatgptAccountId ?? acct?.userId ?? null;
  const signed = status.code ? "no" : "yes";
  return {
    version: version(replies.find(m => m.id === 1)?.result),
    signed,
    accounts: signed === "yes" ? [{ id: "codex", same: accountHash(acctId), plan: acct?.account?.planType ?? null }] : [],
    models: data.filter(m => !m.hidden).map(m => ({
      id: m.model,
      name: m.displayName,
      levels: m.supportedReasoningEfforts?.map(e => e.reasoningEffort) ?? []
    }))
  };
}

function start(session, kit = {}) {
  const { talk, cwd, effort, trust = "work", walled = false } = session;
  const model = modelId(session);
  const thread = {
    threadId: talk || undefined,
    model,
    cwd,
    ...policy(trust, walled),
    baseInstructions: parts(kit.prompt),
    developerInstructions: parts(kit.instructions),
    config: kit.servers?.length ? { mcp_servers: serverMap(kit.servers) } : undefined
  };
  return {
    argv,
    // The wall denies Keychain access; use Darwin's public trust roots instead.
    env: walled && process.platform === "darwin" ? { SSL_CERT_FILE: "/etc/ssl/cert.pem" } : {},
    files: kit.files ?? {},
    lines: lines(initialize),
    wire: {
      v: 1,
      thread,
      talk: talk ?? null,
      model: model ?? null,
      effort: effort ?? null,
      trust,
      walled: Boolean(walled),
      skills: kit.skills?.length ? session.folder + "/kit/skills" : null,
      sent: [],
      requests: {},
      openSteps: [],
      total: session.wire?.total ?? null,
      until: null,
      n: 101
    }
  };
}

function write(act, state) {
  const wire = { ...state };
  const { talk: threadId, turn: turnId, effort, model, trust, walled } = wire;
  const call = (method, params) => ({ wire, lines: lines({ id: ++wire.n, method, params }) });
  if (act.do === "set") {
    for (const key of ["model", "effort", "trust"]) if (act[key]) wire[key] = act[key];
    return { wire, lines: [] };
  }
  if (act.do === "answer" && Object.hasOwn(wire.requests, String(act.id))) {
    const decision = act.choice === "once" ? "accept" : act.choice === "session" ? "acceptForSession" : "decline";
    const nativeId = wire.requests[String(act.id)];
    return { wire, lines: lines({ id: nativeId, result: { decision } }) };
  }
  if (act.do === "stop" && turnId) return call("turn/interrupt", { threadId, turnId });
  if (act.do !== "say" || !threadId || wire.starting) return;
  const input = [{ type: "text", text: act.text }];
  wire.sent = [...wire.sent, ...(act.ids ?? [])];
  if (turnId) return call("turn/steer", { threadId, expectedTurnId: turnId, input });
  wire.starting = true;
  return call("turn/start", {
    threadId,
    input,
    model,
    effort,
    approvalPolicy: policy(trust, walled).approvalPolicy,
    sandboxPolicy: sandboxPolicy(trust, walled)
  });
}

function usage(w, { last, modelContextWindow, total }, emit) {
  if (!last || !total || total.totalTokens === w.total) return;
  w.total = total.totalTokens;
  emit("context", { used: last.totalTokens, window: modelContextWindow });
  // Codex repeats previous thread totals on resume before a new turn starts.
  if (!w.turn) return;
  const read = last.cachedInputTokens ?? null;
  const write = last.cacheWriteInputTokens ?? (last.inputTokens != null ? 0 : null);
  const input = read == null || last.inputTokens == null ? null : Math.max(0, last.inputTokens - read - (write ?? 0));
  emit("used", {
    id: w.talk + ":" + w.total,
    model: w.model,
    input,
    read,
    write,
    output: last.outputTokens ?? null,
    cost: null,
    n: 1
  });
}

function emitError(error, wire, facts, sent = false) {
  if (isLengthError(error)) {
    facts.push(fact("ended", { how: "length", text: error?.message ?? null }));
    return;
  }
  const f = classifyFault(error, wire.until, sent, "account/codex");
  facts.push(f, fact("ended", { how: "fault", text: f.text }));
}

function read(line, state) {
  const { method, params: p = {}, result, error, id } = JSON.parse(line);
  const wire = { ...state };
  const facts = [], out = [];
  const emit = (kind, data) => facts.push(fact(kind, data));

  if (error) {
    emitError(error, wire, facts, Boolean(wire.turn));
  } else if (id === 1 && result) {
    wire.version = version(result);
    out.push(initialized);
    if (wire.skills) out.push({ method: "skills/extraRoots/set", id: 2, params: { extraRoots: [wire.skills] } });
    out.push({ method: wire.talk ? "thread/resume" : "thread/start", id: 101, params: wire.thread });
    delete wire.thread;
  } else if (result?.thread) {
    wire.talk = result.thread.id;
    wire.model = result.model ?? wire.model;
    emit("ready", wire);
  } else if (result !== undefined && !method) {
    // Known JSON-RPC acknowledgements (turn/start, turn/steer, skills/extraRoots/set, turn/interrupt).
  } else if (method && id === undefined && p.threadId && wire.talk && p.threadId !== wire.talk) {
    // Ignore notifications for child subagent threads so they never overwrite parent wire.turn or totals.
  } else if (method === "turn/started") {
    wire.turn = p.turn.id;
    wire.starting = false;
    wire.hadStep = false;
    emit("began");
  } else if (method === "item/started" || method === "item/completed") {
    const i = p.item, done = method === "item/completed";
    if (i.type === "userMessage" && done) receipt(wire, words(i.content), facts);
    else if (i.type === "agentMessage" && done) emit("said", { text: i.text });
    else if (i.type === "contextCompaction" && done) emit("compacted");
    else if (TOOL_ITEMS.has(i.type)) {
      if (done) {
        wire.openSteps = (wire.openSteps ?? []).filter(x => x !== i.id);
        const cut = i.status === "interrupted" ? true : null;
        const ok = cut ? null : i.status ? i.status === "completed" : null;
        const payload = i.output ?? i.aggregatedOutput ?? i.result ?? i.changes ?? i.exitCode;
        emit("stepped", { id: i.id, ok, ms: i.durationMs ?? null, sum: stepHash(payload), cut });
      } else {
        wire.hadStep = true;
        wire.openSteps = [...(wire.openSteps ?? []), i.id];
        const tool = i.tool ?? i.type;
        emit("step", {
          id: i.id,
          tool,
          text: i.command ?? i.query ?? i.changes?.[0]?.path ?? tool,
          from: stepFrom(i.type === "mcpToolCall" ? "mcpToolCall" : tool, i)
        });
      }
    }
  } else if (method?.endsWith("/requestApproval")) {
    const key = String(id);
    wire.requests = { ...wire.requests, [key]: id };
    const part = method.split("/")[1];
    const tool = part === "commandExecution" ? "shell" : part === "fileChange" ? "edit" : part;
    let detail = p.command ?? (p.grantRoot ? { grantRoot: p.grantRoot } : null);
    if (Array.isArray(p.command) && p.command.length && typeof p.command[0] === "string" && path.isAbsolute(p.command[0]) &&
        typeof p.cwd === "string" && path.isAbsolute(p.cwd)) {
      detail = JSON.stringify({ executable: p.command[0], workspace: p.cwd, argv: p.command.slice(1).map(String), options: {}, shell: false });
    }
    emit("asks", { id: key, what: p.reason ?? part, tool, detail, choices: ["once", "session", "no"] });
  } else if (method === "serverRequest/resolved") {
    wire.requests = { ...wire.requests };
    delete wire.requests[String(p.requestId)];
    emit("asked", { id: String(p.requestId) });
  } else if (method === "thread/tokenUsage/updated") {
    usage(wire, p.tokenUsage, emit);
  } else if (method === "account/rateLimits/updated") {
    for (const r of [p.rateLimits?.primary, p.rateLimits?.secondary]) {
      if (!r) continue;
      const minutes = r.windowDurationMins;
      const resets = r.resetsAt == null ? null : r.resetsAt * 1000;
      if (r.usedPercent >= 100) wire.until = resets;
      emit("limit", {
        window: minutes == null ? null : minutes % 1440 === 0 ? minutes / 1440 + "d" : minutes + "m",
        used: r.usedPercent == null ? null : r.usedPercent / 100,
        resets
      });
    }
  } else if (method === "turn/completed") {
    const hadStep = Boolean(wire.hadStep);
    wire.turn = null;
    wire.starting = false;
    wire.hadStep = false;
    if (p.turn.error) emitError(p.turn.error, wire, facts, hadStep);
    else emit("ended", {
      how: p.turn.status === "completed" ? "done" : p.turn.status === "interrupted" ? "stopped" : "fault"
    });
  } else if (method && !IGNORED_METHODS.has(method)) {
    return { facts, lines: lines(...out), wire, odd: 1 };
  }
  return { facts, lines: lines(...out), wire };
}

function end(_code, wire) {
  return { facts: cutOpenSteps(wire) };
}

function screen(s) {
  const { sandbox, approvalPolicy } = policy(s.trust ?? "work", s.walled);
  return {
    argv: [
      "codex", "--disable", "memories",
      "--sandbox", sandbox,
      "--ask-for-approval", approvalPolicy,
      ...(s.model ? ["--model", modelId(s)] : []),
      ...(s.talk ? ["resume", s.talk] : [])
    ],
    env: {}
  };
}

function codexSessionFiles(dir = path.join(os.homedir(), ".codex", "sessions")) {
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

function findCodexFile(id, dir) {
  if (!id || /[/\\\0]/.test(id)) return null;
  return codexSessionFiles(dir).find(f => f.includes(id)) ?? null;
}

function record(talk, from = 0, opts = {}) {
  const file = opts.file ?? findCodexFile(talk, opts.dir);
  if (!file) return { facts: [], next: from };
  const { entries, next } = readJsonlSlice(file, from);
  const facts = [];
  for (const row of entries) {
    const p = row.payload ?? row;
    if (row.type === "response_item" && p.type === "message" && p.role === "assistant") {
      const text = words(p.content);
      if (text) facts.push(fact("said", { text }));
    } else if (row.type === "event_msg" && p.type === "token_count" && p.info?.last_token_usage) {
      const u = p.info.last_token_usage;
      const read = u.cached_input_tokens ?? null;
      const input = read == null || u.input_tokens == null ? null : Math.max(0, u.input_tokens - read);
      facts.push(fact("used", { id: talk + ":" + next, model: null, input, read, write: 0, output: u.output_tokens ?? null, cost: null, n: 1 }));
    }
  }
  return { facts, next };
}

async function talks({ since = 0, dir } = {}) {
  const result = [];
  for (const file of codexSessionFiles(dir)) {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st || st.mtimeMs < since) continue;
    const { entries } = readJsonlSlice(file, 0, 64 * 1024);
    const meta = entries.find(e => e.type === "session_meta")?.payload;
    const id = meta?.id ?? path.basename(file, ".jsonl");
    const firstUser = entries.find(e => e.type === "response_item" && e.payload?.role === "user");
    result.push({
      id,
      title: firstUser ? words(firstUser.payload.content).slice(0, 120) : id,
      cwd: meta?.cwd ?? null,
      at: st.mtimeMs,
      bytes: st.size
    });
  }
  return result.sort((a, b) => b.at - a.at);
}

async function* spoken(id, { from = 0, dir, file: explicit, damaged } = {}) {
  const file = explicit ?? findCodexFile(id, dir);
  if (!file) return;
  let n = 0;
  for (const row of recorded(file, damaged)) {
    const p = row.payload ?? row;
    if (row.type !== "response_item" || p.type !== "message") continue;
    const who = p.role === "user" ? "person" : p.role === "assistant" ? "agent" : "tool";
    const text = words(p.content);
    if (!text) continue;
    if (n++ < from) continue;
    yield { n, at: Date.parse(row.timestamp) || null, who, text };
  }
}

export const codex = {
  ...empty,
  id: "codex",
  name: "Codex",
  program: "codex",
  talk: "told",
  env: "CODEX_THREAD_ID",
  can: {
    ...empty.can,
    steer: true,
    ask: false,
    screen: true,
    move: false,
    live: ["model", "effort", "trust"],
    usage: "answer",
    cost: false,
    context: true,
    limits: true,
    kit: ["prompt", "instructions", "skills", "servers"],
    keeps: ["look", "asks"],
    before: false,
    inner: true
  },
  probe,
  start,
  write,
  read,
  end,
  screen,
  record,
  talks,
  spoken
};
