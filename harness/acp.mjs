import { createHash } from "node:crypto";
import { empty, fact } from "./shape.mjs";
import { fault, observed, responses } from "./wire.mjs";

const rpc = body => JSON.stringify({ jsonrpc: "2.0", ...body });
const request = (w, method, params) => rpc({ method, params, id: ++w.id });
const choice = { allow_once: "once", reject_once: "no" };
const stop = { end_turn: "done", cancelled: "stopped", refusal: "refused", max_tokens: "length", max_turn_requests: "length" };

export function acp(d) {
  const argv = (parts, s) => [d.program, ...parts.map(part => part.replaceAll("{talk}", () => s.talk ?? ""))];
  return {
    ...empty, id: d.id, name: d.name, program: d.program, env: d.env,
    can: { ...empty.can, keeps: d.keeps ?? [], screen: !!d.screen, usage: d.usage ?? "turn", cost: true, context: true,
      kit: ["instructions", "skills", "servers"] },
    async probe(run) {
      const input = [rpc({ id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } }),
        rpc({ id: 2, method: "session/new", params: { cwd: run.cwd ?? process.cwd(), mcpServers: [] } })].join("\n") + "\n";
      const { code, out } = await run(argv(d.start ?? [], {}), { input, ms: 15000, until: m => m.id === 2 });
      const messages = responses(out), r2 = messages.find(m => m.id === 2), result = r2?.result;
      let version = messages.find(m => m.id === 1)?.result?.agentInfo?.version;
      if (!version || version === "0.0.1") {
        try {
          const v = await run([d.program, "--version"], { ms: 5000 });
          const parsed = v.out?.trim().split("\n")[0]?.match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)?.[0];
          if (parsed) version = parsed;
        } catch {}
      }
      const option = result?.configOptions?.find(o => o.category === "model" || o.id === "model");
      const models = option?.options?.flatMap(o => o.options ?? [o]).map(o => ({ id: o.value, name: o.name })) ??
        result?.models?.availableModels?.map(o => ({ id: o.modelId, name: o.name })) ?? d.models ?? [];
      let ok = !code && !!result?.sessionId;
      const rawOptions = flatOptions(option);
      let signed = ok ? "unknown" : "no";
      if (ok && d.id === "dsh") {
        const placeholderOnly = rawOptions.length === 1
          && rawOptions[0].value === '["deepseek-official","deepseek-v4-flash"]'
          && !rawOptions[0].description;
        if (placeholderOnly) { ok = false; signed = "no"; }
      }
      if (ok && d.id === "opencode") {
        const hasConfigured = models.some(m => !m.id.startsWith("opencode/") || (!/-free$/.test(m.id) && m.id !== "opencode/big-pickle"));
        if (!hasConfigured) {
          try {
            let auth = await run([d.program, "auth", "list", "--standalone"], { ms: 5000 });
            if (auth.code) auth = await run([d.program, "auth", "list"], { ms: 5000 });
            if (/no authenticated integrations/i.test(auth.out ?? "")) { ok = false; signed = "no"; }
          } catch {}
        }
      }
      const errMsg = r2?.error?.message;
      const why = ok ? null : (signed === "no" || (errMsg && /auth|sign|login|credential|provider/i.test(errMsg)) ? "not signed in" : "could not open a conversation");
      return { version, signed, accounts: ok ? [d.id] : [], models, why };
    },
    ...(d.screen && { screen: s => ({ argv: argv(s.talk ? d.screen : [], s), env: {} }) }),
    start(s, kit = {}) {
      const mcpServers = (kit.servers ?? []).map(({ name, command, args = [], env = {} }) =>
        ({ name, command, args, env: Object.entries(env).map(([name, value]) => ({ name, value })) }));
      const intro = [...(kit.instructions ?? []).map(i => i.text), ...(kit.skills ?? []).map(i => i.name + ": " + i.folder)];
      const totals = s.talk && s.wire?.talk === s.talk ? s.wire.totals : undefined;
      const wire = { v: 1, id: 0, total: d.usage === "total", totals, cwd: s.cwd, talk: s.talk, model: s.model, trust: s.trust, effort: s.effort, boot: s.boot,
        mcpServers, intro: s.talk ? "" : intro.join("\n"), phase: "init" };
      const init = request(wire, "initialize", { protocolVersion: 1, clientCapabilities: {},
        clientInfo: { name: "orbit-swarm", version: "1" } });
      return { argv: argv(d.start ?? [], s), env: {}, files: kit.files ?? {}, lines: [init], wire };
    }, read, write,
    end(_code, wire) { return { facts: wire?.reply ? [fact("said", { text: wire.reply })] : [] }; }
  };
}

function write(act, wire) {
  const w = { ...wire }, sessionId = w.talk, facts = [];
  let line;
  if (act.do === "say" && w.phase === "ready") {
    const text = [w.intro, act.text].filter(Boolean).join("\n\n");
    w.intro = "";
    line = request(w, "session/prompt", { sessionId, prompt: [{ type: "text", text }] });
    Object.assign(w, { phase: "prompt", ids: act.ids ?? [], cost: null, asks: [] });
  } else if (act.do === "stop" && w.phase === "prompt") {
    line = rpc({ method: "session/cancel", params: { sessionId } });
  } else if (act.do === "answer") {
    const ask = w.asks?.find(a => a.id === act.id);
    if (!ask) return;
    if (!["once", "no"].includes(act.choice)) throw new Error("this permission choice is unavailable");
    const optionId = ask.choices[act.choice];
    if (optionId == null && act.choice !== "no") throw new Error("this permission choice is unavailable");
    const outcome = optionId == null ? { outcome: "cancelled" } : { outcome: "selected", optionId };
    line = rpc({ id: ask.id, result: { outcome } });
    facts.push(fact("asked", { id: ask.id }));
    w.asks = w.asks.filter(a => a.id !== ask.id);
  } else return;
  return { lines: [line], facts, wire: w };
}

function finishReply(w, add) {
  if (w.reply) add("said", { text: w.reply });
  delete w.reply;
}

function read(line, wire) {
  if (wire.v !== 1) throw new Error("unsupported ACP stream version");
  const w = { ...wire }, facts = [], lines = [], answer = { wire: w, facts, lines };
  const odd = () => ({ ...answer, odd: 1 });
  let m;
  try { m = JSON.parse(line); } catch { return odd(); }
  if (!m || typeof m !== "object") return odd();
  const { method, params, id, result, error } = m;
  const add = (kind, fields) => facts.push(fact(kind, fields));
  const call = (method, args) => lines.push(request(w, method, args));
  const same = (params?.sessionId == null || params.sessionId === w.talk) &&
    (params?.requestId == null || params.requestId === w.id);
  if (method) {
    if (method === "session/request_permission" && id != null && same && w.phase === "prompt" &&
        Array.isArray(params?.options) && params.toolCall) {
      finishReply(w, add);
      const choices = {};
      for (const opt of params.options) if (Object.hasOwn(choice, opt?.kind)) choices[choice[opt.kind]] ??= opt.optionId;
      w.asks = [...w.asks.filter(a => a.id !== id), { id, choices }];
      const { title, name, kind, rawInput } = params.toolCall;
      add("asks", { id, what: title, tool: name ?? kind ?? title ?? "tool", detail: JSON.stringify(rawInput), choices: Object.keys(choices) });
    } else if (method === "session/update") {
      // Loading replays old words, receipts and usage. Only the outstanding prompt can have new ones.
      if (same && w.phase === "prompt" && !update(params?.update, w, add)) return odd();
    } else {
      if (id == null && /^(?:_|(?:qwen|craft|opencode|kimi|goose|copilot|dsh|agy)\/)/.test(method)) return answer;
      if (id != null) lines.push(rpc({ id, error: { code: -32601, message: "Method not found" } }));
      return odd();
    }
    return answer;
  }
  if (id !== w.id || ["ready", "fault"].includes(w.phase)) return odd();
  if (error?.code === -32601 && w.phase === "resume" && w.load) {
    call("session/load", w.open);
    w.phase = "load";
    return answer;
  }
  if (error) {
    finishReply(w, add);
    const raw = fault(error, error.data?.resets);
    const sent = error.data?.sent !== undefined ? error.data.sent
      : w.phase === "prompt" && (!w.ids || raw.class === "network") ? "maybe" : false;
    const failure = fault(error, error.data?.resets, sent);
    facts.push(failure);
    add("ended", { how: "fault", text: failure.text });
    w.phase = w.phase === "prompt" ? "ready" : "fault";
    w.asks = [];
    delete w.ids;
    return answer;
  }
  if (!result || typeof result !== "object") return odd();
  if (w.phase === "init") {
    w.version = result.agentInfo?.version;
    const caps = result.agentCapabilities;
    w.load = caps?.loadSession !== false;
    w.open = { cwd: w.cwd, mcpServers: w.mcpServers, sessionId: w.talk || undefined };
    const resume = w.talk && caps?.sessionCapabilities?.resume;
    if (w.talk && !resume && !w.load) throw new Error("this harness cannot reopen a conversation");
    w.phase = resume ? "resume" : "load";
    call(resume ? "session/resume" : w.talk ? "session/load" : "session/new", w.open);
    delete w.mcpServers;
  } else if (w.phase === "prompt") {
    if (!Object.hasOwn(stop, result.stopReason)) return odd();
    finishReply(w, add);
    if (result.usage || w.cost != null) book(w, result.usage ?? {}, add);
    add("ended", { how: stop[result.stopReason] });
    w.phase = "ready";
    w.asks = [];
    delete w.ids;
  } else {
    if (w.phase !== "set") {
      if (w.talk && result.sessionId && w.talk !== result.sessionId) throw new Error("unexpected conversation");
      w.talk = result.sessionId ?? w.talk;
      if (!w.talk) throw new Error("the harness did not open a conversation");
      delete w.open;
      w.settings = settings(w, result.configOptions ?? []);
    }
    w.settings = [...w.settings];
    if (w.settings.length) {
      w.phase = "set";
      call("session/set_config_option", { sessionId: w.talk, ...w.settings.shift() });
    } else {
      w.phase = "ready";
      add("ready", w);
    }
  }
  return answer;
}

function flatOptions(option) {
  return (option?.options ?? []).flatMap(o => Array.isArray(o?.options) ? o.options : [o]).filter(Boolean);
}

function matchModelOption(option, wanted) {
  const items = flatOptions(option);
  if (!items.length) return wanted;
  const hit = items.find(o => o.value === wanted)
    ?? items.find(o => o.name === wanted)
    ?? items.find(o => typeof o.value === "string" && (o.value.endsWith("/" + wanted) || o.value.includes('"' + wanted + '"')));
  return hit ? hit.value : wanted;
}

function matchModeOption(option, names) {
  const items = flatOptions(option);
  for (const name of names) {
    const hit = items.find(o => o.value === name
      || (typeof o.value === "string" && o.value.endsWith("#" + name))
      || (typeof o.name === "string" && o.name.toLowerCase() === name));
    if (hit) return hit.value;
  }
  return undefined;
}

function settings(w, options) {
  const list = [];
  const model = options.find(o => o.category === "model" || o.id === "model");
  if (model && w.model) {
    const resolved = matchModelOption(model, w.model);
    if (resolved && model.currentValue !== resolved) list.push({ configId: model.id, value: resolved });
  }
  const effort = options.find(o => o.category === "thought_level" || o.id === "reasoning_effort");
  if (effort && w.effort && effort.currentValue !== w.effort) list.push({ configId: effort.id, value: w.effort });
  const mode = options.find(o => o.category === "mode" || o.id === "mode");
  const names = w.trust === "look" ? ["plan"] : ["auto", "accept-edits", "auto-edit", "yolo"];
  const value = matchModeOption(mode, names);
  if (w.trust === "look" && !value) throw new Error("this harness has no read-only mode");
  if (value && mode.currentValue !== value) list.push({ configId: mode.id, value });
  const perms = options.find(o => o.category === "permissions" || o.id === "allow_all");
  if (perms && w.trust !== "look") {
    const permValue = matchModeOption(perms, ["on", "auto"]);
    if (permValue && perms.currentValue !== permValue) list.push({ configId: perms.id, value: permValue });
  }
  return list;
}

function book(w, u, add) {
  const totals = { ...w.totals };
  const used = { id: [w.talk, w.boot, w.id].join(":"), model: w.model };
  for (const [field, amount] of Object.entries({ input: u.inputTokens, output: u.outputTokens,
    read: u.cachedReadTokens, write: u.cachedWriteTokens, cost: w.cost })) {
    if (!Number.isFinite(amount) || amount < 0) continue;
    const previous = totals[field];
    used[field] = previous == null || amount < previous ? amount : amount - previous;
    if (field === "cost" || w.total) totals[field] = amount;
  }
  w.totals = totals;
  add("used", used);
}

function update(u, w, add) {
  if (!u) return false;
  const id = u.toolCallId;
  const text = u.content?.type === "text" && u.content.text;
  if (u.sessionUpdate === "user_message_chunk" && text) {
    const request = observed(w, text);
    if (request) add("observed", { request });
  }
  if (w.ids && (["agent_message_chunk", "tool_call", "agent_thought_chunk"].includes(u.sessionUpdate) ||
      (u.sessionUpdate === "user_message_chunk" && text && w.ids.length && w.ids.every(i => text.includes("[#" + i + "]"))))) {
    add("began");
    if (w.ids.length) add("heard", { ids: w.ids });
    delete w.ids;
  }
  switch (u.sessionUpdate) {
    case "user_message_chunk": case "agent_thought_chunk": break;
    case "available_commands_update": case "config_option_update": case "current_mode_update": case "session_info_update": case "plan": case "mode_update": case "session_title_update": break;
    case "agent_message_chunk":
      if (text) w.reply = (w.reply ?? "") + text;
      if (w.reply?.length >= 65536) finishReply(w, add);
      break;
    case "tool_call":
      finishReply(w, add);
      add("step", { id, tool: u.name ?? u.kind ?? u.title ?? "tool", text: u.title });
      break;
    case "tool_call_update":
      if (["failed", "completed"].includes(u.status)) {
        const sum = u.content && createHash("sha256").update(JSON.stringify(u.content)).digest("hex");
        add("stepped", { id, ok: u.status === "completed", sum });
      }
      break;
    case "usage_update":
      if (u.used != null || u.size != null) add("context", { used: u.used, window: u.size });
      if (u.cost?.currency === "USD") w.cost = u.cost.amount;
      break;
    default: return false;
  }
  return true;
}
