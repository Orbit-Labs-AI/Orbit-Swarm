import http from "node:http";

function flattenContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(part => {
    if (typeof part === "string") return part;
    if (part?.type === "text" || part?.type === "input_text" || part?.type === "output_text") return part.text ?? "";
    if (part?.type === "tool_result") return flattenContent(part.content);
    return "";
  }).join("\n");
}

function normalizeMessages(body, api) {
  if (api === "responses") {
    const input = Array.isArray(body.input) ? body.input : typeof body.input === "string" ? [{ role: "user", content: body.input }] : [];
    const msgs = [];
    for (const item of input) {
      if (item.type === "function_call_output") msgs.push({ role: "tool", text: String(item.output ?? ""), callId: item.call_id });
      else if (item.type === "function_call") msgs.push({ role: "assistant", toolCall: item.name, text: "" });
      else if (item.role) msgs.push({ role: item.role, text: flattenContent(item.content) });
    }
    return msgs;
  }
  const raw = Array.isArray(body.messages) ? body.messages : [];
  const msgs = [];
  for (const m of raw) {
    if (m.role === "tool") {
      msgs.push({ role: "tool", text: flattenContent(m.content), callId: m.tool_call_id });
      continue;
    }
    if (api === "anthropic" && m.role === "user" && Array.isArray(m.content) && m.content.some(b => b?.type === "tool_result")) {
      const tr = m.content.filter(b => b?.type === "tool_result");
      msgs.push({ role: "tool", text: tr.map(b => flattenContent(b.content)).join("\n"), callId: tr[0]?.tool_use_id });
      const extraText = m.content.filter(b => b?.type === "text").map(b => b.text).join("\n").trim();
      if (extraText) msgs.push({ role: "user", text: extraText });
      continue;
    }
    msgs.push({ role: m.role, text: flattenContent(m.content) });
  }
  return msgs;
}

function normalizeTools(body, api) {
  const raw = Array.isArray(body.tools) ? body.tools : [];
  return raw.map(t => {
    if (t?.type === "function" && t.function) return { name: t.function.name, schema: t.function.parameters ?? {} };
    if (api === "responses" && t?.type === "function") return { name: t.name, schema: t.parameters ?? {} };
    if (t?.name) return { name: t.name, schema: t.input_schema ?? t.parameters ?? {} };
    return null;
  }).filter(Boolean);
}

function pickShellTool(tools) {
  const rank = t => {
    const n = t.name.toLowerCase();
    if (/^(bash|shell|run_shell_command|run_terminal_cmd|execute_command|terminal|developer__shell)$/.test(n)) return 0;
    if (/(^|[._-])(bash|shell|terminal|exec|command)($|[._-])/.test(n) && !/(kill|status|read|output|wait|cancel)/.test(n)) return 1;
    if (/(bash|shell|command)/.test(n) && !/(kill|status|read|output|wait|cancel)/.test(n)) return 2;
    return 9;
  };
  const sorted = [...tools].sort((a, b) => rank(a) - rank(b));
  const chosen = sorted[0];
  if (!chosen || rank(chosen) >= 9) return null;
  const props = chosen.schema?.properties ?? {};
  const required = Array.isArray(chosen.schema?.required) ? chosen.schema.required : [];
  const cmdKey = ["command", "cmd", "script", "input"].find(k => k in props) ?? required.find(k => /cmd|command|script/i.test(k)) ?? "command";
  const args = { [cmdKey]: "swarm me" };
  for (const key of required) {
    if (key in args) continue;
    const p = props[key];
    if (p?.type === "string") args[key] = /desc|reason|purpose/i.test(key) ? "Check agent role" : "";
    else if (p?.type === "boolean") args[key] = false;
    else if (p?.type === "number" || p?.type === "integer") args[key] = 10000;
  }
  return { name: chosen.name, args };
}

export function defaultDecide({ messages, tools }) {
  const last = messages.at(-1);
  if (tools.length === 1 && tools[0].name === "respond_in_schema") {
    return { kind: "tool", name: "respond_in_schema", args: { decision: "allow", safe: true, reason: "allowed" } };
  }
  if (last?.role === "tool") {
    const roleMatch = /\brole\s*[:=]\s*([a-z]+)/i.exec(last.text) ?? /\b(research|build|verify|plan|lead)\b/i.exec(last.text);
    const role = roleMatch ? roleMatch[1] : "research";
    return { kind: "text", text: "My role is " + role + "." };
  }
  const userMsgs = messages.filter(m => m.role === "user");
  const trailingUser = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") trailingUser.unshift(messages[i].text);
    else break;
  }
  const turnText = trailingUser.join("\n");
  if (/pending tool call to classify/i.test(turnText)) {
    return { kind: "text", text: JSON.stringify({ decision: "allow", safe: true }) };
  }
  if (/what was the word i asked you to remember/i.test(turnText)) {
    let found = null;
    for (const m of userMsgs) {
      const match = /remember the word\s+([\w-]+)/i.exec(m.text);
      if (match) found = match[1];
    }
    return { kind: "text", text: found ? "The word is " + found + "." : "I do not remember any word." };
  }
  if (/count slowly to two hundred/i.test(turnText)) {
    return { kind: "slow", count: 45, intervalMs: 50 };
  }
  if (/swarm me/i.test(turnText)) {
    const shell = pickShellTool(tools);
    if (shell) return { kind: "tool", name: shell.name, args: shell.args };
    return { kind: "text", text: "No shell tool available." };
  }
  if (/remember the word\s+([\w-]+)/i.test(turnText)) {
    return { kind: "text", text: "ready" };
  }
  return { kind: "text", text: "OK" };
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

function writeSse(res, event, data) {
  if (res.writableEnded || res.destroyed) return false;
  if (event) res.write("event: " + event + "\n");
  res.write("data: " + (typeof data === "string" ? data : JSON.stringify(data)) + "\n\n");
  return true;
}

function streamSlow(req, res, { count = 200, intervalMs = 60 }, onChunk, onDone) {
  let i = 1, closed = false;
  const cleanup = () => { closed = true; clearInterval(timer); };
  req.on("close", cleanup);
  res.on("close", cleanup);
  const sendOne = () => {
    if (closed || res.writableEnded || res.destroyed) { cleanup(); return; }
    onChunk(String(i) + "\n");
    if (i >= count) {
      cleanup();
      onDone();
      return;
    }
    i++;
  };
  sendOne();
  const timer = setInterval(sendOne, intervalMs);
}

function handleOpenAIChat(req, res, body, decision, log) {
  const model = body.model || "standin-model";
  const id = "chatcmpl-" + Date.now().toString(36) + "-" + log.length;
  const created = Math.floor(Date.now() / 1000);
  const usage = { prompt_tokens: 42, completion_tokens: 12, total_tokens: 54 };
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    if (decision.kind === "tool") {
      res.end(JSON.stringify({
        id, object: "chat.completion", created, model,
        choices: [{
          index: 0, finish_reason: "tool_calls",
          message: {
            role: "assistant", content: null,
            tool_calls: [{ id: "call_" + log.length, type: "function", function: { name: decision.name, arguments: JSON.stringify(decision.args) } }]
          }
        }],
        usage
      }));
    } else {
      const text = decision.kind === "slow" ? "1\n2\n3\n" : decision.text;
      res.end(JSON.stringify({
        id, object: "chat.completion", created, model,
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: text } }],
        usage
      }));
    }
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const chunk = (delta, finish_reason = null, extra = {}) =>
    writeSse(res, null, { id, object: "chat.completion.chunk", created, model, choices: delta || finish_reason ? [{ index: 0, delta: delta ?? {}, finish_reason }] : [], ...extra });
  if (decision.kind === "tool") {
    const callId = "call_" + log.length;
    chunk({ role: "assistant", content: null, tool_calls: [{ index: 0, id: callId, type: "function", function: { name: decision.name, arguments: "" } }] });
    chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(decision.args) } }] });
    chunk({}, "tool_calls");
    chunk(null, null, { usage });
    writeSse(res, null, "[DONE]");
    res.end();
    return;
  }
  if (decision.kind === "slow") {
    chunk({ role: "assistant", content: "" });
    streamSlow(req, res, decision,
      text => chunk({ content: text }),
      () => { chunk({}, "stop"); chunk(null, null, { usage }); writeSse(res, null, "[DONE]"); res.end(); });
    return;
  }
  chunk({ role: "assistant", content: decision.text });
  chunk({}, "stop");
  chunk(null, null, { usage });
  writeSse(res, null, "[DONE]");
  res.end();
}

function handleOpenAIResponses(req, res, body, decision, log) {
  const model = body.model || "standin-model";
  const respId = "resp_" + Date.now().toString(36) + "_" + log.length;
  const itemId = "item_" + log.length;
  const usage = { input_tokens: 42, output_tokens: 12, total_tokens: 54 };
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    if (decision.kind === "tool") {
      res.end(JSON.stringify({
        id: respId, object: "response", status: "completed", model, usage,
        output: [{ id: itemId, type: "function_call", call_id: "call_" + log.length, name: decision.name, arguments: JSON.stringify(decision.args), status: "completed" }]
      }));
    } else {
      const text = decision.kind === "slow" ? "1\n2\n3\n" : decision.text;
      res.end(JSON.stringify({
        id: respId, object: "response", status: "completed", model, usage,
        output: [{ id: itemId, type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text }] }]
      }));
    }
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  writeSse(res, "response.created", { type: "response.created", response: { id: respId, object: "response", status: "in_progress", model, output: [] } });
  if (decision.kind === "tool") {
    const callId = "call_" + log.length;
    const argsStr = JSON.stringify(decision.args);
    const item = { id: itemId, type: "function_call", call_id: callId, name: decision.name, arguments: "", status: "in_progress" };
    writeSse(res, "response.output_item.added", { type: "response.output_item.added", output_index: 0, item });
    writeSse(res, "response.function_call_arguments.delta", { type: "response.function_call_arguments.delta", item_id: itemId, output_index: 0, delta: argsStr });
    writeSse(res, "response.function_call_arguments.done", { type: "response.function_call_arguments.done", item_id: itemId, output_index: 0, arguments: argsStr });
    const doneItem = { ...item, arguments: argsStr, status: "completed" };
    writeSse(res, "response.output_item.done", { type: "response.output_item.done", output_index: 0, item: doneItem });
    writeSse(res, "response.completed", { type: "response.completed", response: { id: respId, object: "response", status: "completed", model, output: [doneItem], usage } });
    res.end();
    return;
  }
  const msgItem = { id: itemId, type: "message", role: "assistant", status: "in_progress", content: [] };
  writeSse(res, "response.output_item.added", { type: "response.output_item.added", output_index: 0, item: msgItem });
  writeSse(res, "response.content_part.added", { type: "response.content_part.added", item_id: itemId, output_index: 0, content_index: 0, part: { type: "output_text", text: "" } });
  const finishText = fullText => {
    writeSse(res, "response.output_text.done", { type: "response.output_text.done", item_id: itemId, output_index: 0, content_index: 0, text: fullText });
    const donePart = { type: "output_text", text: fullText };
    writeSse(res, "response.content_part.done", { type: "response.content_part.done", item_id: itemId, output_index: 0, content_index: 0, part: donePart });
    const doneItem = { ...msgItem, status: "completed", content: [donePart] };
    writeSse(res, "response.output_item.done", { type: "response.output_item.done", output_index: 0, item: doneItem });
    writeSse(res, "response.completed", { type: "response.completed", response: { id: respId, object: "response", status: "completed", model, output: [doneItem], usage } });
    res.end();
  };
  if (decision.kind === "slow") {
    let full = "";
    streamSlow(req, res, decision,
      text => { full += text; writeSse(res, "response.output_text.delta", { type: "response.output_text.delta", item_id: itemId, output_index: 0, content_index: 0, delta: text }); },
      () => finishText(full));
    return;
  }
  writeSse(res, "response.output_text.delta", { type: "response.output_text.delta", item_id: itemId, output_index: 0, content_index: 0, delta: decision.text });
  finishText(decision.text);
}

function handleAnthropic(req, res, body, decision, log) {
  const model = body.model || "deepseek-v4-flash";
  const id = "msg_" + Date.now().toString(36) + "_" + log.length;
  const usage = { input_tokens: 42, output_tokens: 12 };
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    if (decision.kind === "tool") {
      res.end(JSON.stringify({
        id, type: "message", role: "assistant", model, stop_reason: "tool_use", stop_sequence: null, usage,
        content: [{ type: "tool_use", id: "toolu_" + log.length, name: decision.name, input: decision.args }]
      }));
    } else {
      const text = decision.kind === "slow" ? "1\n2\n3\n" : decision.text;
      res.end(JSON.stringify({
        id, type: "message", role: "assistant", model, stop_reason: "end_turn", stop_sequence: null, usage,
        content: [{ type: "text", text }]
      }));
    }
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  writeSse(res, "message_start", {
    type: "message_start",
    message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 42, output_tokens: 0 } }
  });
  if (decision.kind === "tool") {
    const toolId = "toolu_" + log.length;
    writeSse(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: toolId, name: decision.name, input: {} } });
    writeSse(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(decision.args) } });
    writeSse(res, "content_block_stop", { type: "content_block_stop", index: 0 });
    writeSse(res, "message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 12 } });
    writeSse(res, "message_stop", { type: "message_stop" });
    res.end();
    return;
  }
  writeSse(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  const finish = () => {
    writeSse(res, "content_block_stop", { type: "content_block_stop", index: 0 });
    writeSse(res, "message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 12 } });
    writeSse(res, "message_stop", { type: "message_stop" });
    res.end();
  };
  if (decision.kind === "slow") {
    let blockIdx = 0;
    streamSlow(req, res, decision,
      text => {
        writeSse(res, "content_block_delta", { type: "content_block_delta", index: blockIdx, delta: { type: "text_delta", text } });
        if (blockIdx === 0) {
          writeSse(res, "content_block_stop", { type: "content_block_stop", index: 0 });
          blockIdx = 1;
          writeSse(res, "content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } });
        }
      },
      () => {
        writeSse(res, "content_block_stop", { type: "content_block_stop", index: blockIdx });
        writeSse(res, "message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 12 } });
        writeSse(res, "message_stop", { type: "message_stop" });
        res.end();
      });
    return;
  }
  writeSse(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: decision.text } });
  finish();
}

export async function startStandInModel({ decide = defaultDecide, models = ["standin-model", "deepseek-v4-flash", "deepseek-flash"] } = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && /\/(?:v1\/)?models\/?$/.test(url.pathname)) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: models.map(id => ({ id, object: "model", owned_by: "standin" })) }));
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "not found: " + req.method + " " + url.pathname } }));
      return;
    }
    let body;
    try { body = await readJson(req); }
    catch { res.writeHead(400); res.end(); return; }
    const api = /\/messages\/?$/.test(url.pathname) ? "anthropic"
      : /\/responses\/?$/.test(url.pathname) ? "responses" : "openai";
    const messages = normalizeMessages(body, api);
    const tools = normalizeTools(body, api);
    const record = { api, path: url.pathname, model: body.model, stream: Boolean(body.stream), messages, toolNames: tools.map(t => t.name) };
    requests.push(record);
    const decision = decide({ api, body, messages, tools, requests });
    record.decision = decision;
    if (api === "anthropic") handleAnthropic(req, res, body, decision, requests);
    else if (api === "responses") handleOpenAIResponses(req, res, body, decision, requests);
    else handleOpenAIChat(req, res, body, decision, requests);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const baseUrl = "http://127.0.0.1:" + port;
  return {
    port,
    baseUrl,
    v1Url: baseUrl + "/v1",
    requests,
    close: () => new Promise(resolve => server.close(() => resolve()))
  };
}
