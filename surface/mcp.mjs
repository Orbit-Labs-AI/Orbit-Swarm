import { randomUUID } from "node:crypto";
import { errorBody, tokens } from "../core/answer.mjs";
import { lex } from "./line.mjs";

const modern = "2026-07-28", legacy = ["2025-11-25", "2025-06-18", "2025-03-26"];
const namespace = "io.modelcontextprotocol/";
const instructions = "You are one of several agents. Check inbox for mail. Use swarm with line 'help' for commands, 'guide' for a page about each area.";
const capabilities = { tools: { listChanged: true }, prompts: {}, resources: { subscribe: true } };
const modernCapabilities = { ...capabilities, subscriptions: { notifications: { resourceSubscriptions: true, toolsListChanged: true } } };
const taskUriId = /^(?:T[1-9]\d*|[a-z][a-z0-9._-]*-[1-9]\d*)$/;
const columns = {
  say: "text to re task file", ask: "text to re task file due", answer: "n text choice file",
  inbox: "open", next: "timeout", "task.show": "id", "task.hand": "id note file learned used",
  find: "words zone of", read: "what part"
};
const generic = {
  name: "swarm", description: "One command without swarm. Start with help. Use input for -, or continuation alone to resume a wait.",
  inputSchema: { type: "object", additionalProperties: false,
    properties: { line: { type: "string" }, input: { type: "string" }, continuation: { type: "string" } },
    oneOf: [{ required: ["line"] }, { required: ["continuation"], not: { required: ["input"] } }] }
};
const templates = [
  ["task/{id}", "task.show"], ["message/{n}", "thread"], ["entry/{vault}/{+path}", "read"], ["guide/{name}", "guide"]
];
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const identifier = id => typeof id === "string" || Number.isSafeInteger(id);
const text = value => ({ type: "text", text: value });
const rpc = (code, message, data) => { throw { code, message, data }; };
const check = ok => { if (!ok) rpc(-32602, "Invalid params"); };
const eligible = fn => !fn.secret && !fn.issues && !fn.final && !fn.offline && !fn.quiet;

function tools({ functions }) {
  const list = [];
  for (const [name, keys] of Object.entries(columns)) {
    const fn = functions.find(f => f.name === name && eligible(f));
    if (!fn) continue;
    const schema = fn.schema, fields = keys.split(" ");
    const required = schema.required ?? [];
    if (!required.every(key => fields.includes(key))) continue;
    const properties = Object.fromEntries(Object.entries(schema.properties).filter(([key]) => fields.includes(key))
      .map(([key, spec]) => {
        const { description, ...shape } = spec;
        return [key, ["re", "of", "learned", "used", "timeout"].includes(key) ? spec : shape];
      }));
    const inputSchema = { type: "object", additionalProperties: false, properties };
    if (required.length) inputSchema.required = required;
    list.push({ name: name.replace(".", "_"), description: fn.say, inputSchema,
      ...(fn.kind === "read" && !fn.marks && { annotations: { readOnlyHint: true } }) });
  }
  const examples = (name, key) => functions.find(f => f.name === name && eligible(f))?.schema?.properties?.[key]?.examples ?? [];
  const types = examples("send", "type");
  if (!types?.length) return [...list, generic];
  const { inputSchema } = generic;
  const line = { type: "string", description: "Message types for send: " };
  list.push({ ...generic, inputSchema: { ...inputSchema, properties: { ...inputSchema.properties, line } } });
  const more = ". More: type list --board message.";
  const left = (1299 - tokens(JSON.stringify(list)) - tokens(more)) * 3;
  let names = "";
  for (const name of types) {
    const next = names ? names + ", " + name : name;
    if (next.length > left) { names += more; break; }
    names = next;
  }
  line.description += names;
  // What the board has made its own stands with the command that takes it, as far as there is room.
  const own = [["task.add", "type"], ["task.add", "tags"], ["write", "type"], ["check.add", "condition"], ["run", "env"], ["agent.start", "role"]].flatMap(([name, key]) =>
    examples(name, key).filter(type => type.includes(":")).map(type => name.replace(".", " ") + " " + type));
  for (const [i, entry] of own.entries()) {
    const next = (i ? ", " : ". Own types: ") + entry;
    if (tokens(JSON.stringify(list) + next) > 1299) break;
    line.description += next;
  }
  return list;
}

function resource(uri) {
  check(typeof uri === "string");
  if (uri === "swarm://inbox") return { name: "inbox", args: {} };
  const parts = /^swarm:\/\/(task|message|entry|guide)\/([^?#]+)$/.exec(uri);
  if (!parts) rpc(-32002, "No such resource");
  const [, type, path] = parts;
  if (type === "task" && taskUriId.test(path)) return { name: "task.show", args: { id: path } };
  if (type === "message" && /^\d+$/.test(path)) return { name: "thread", args: { n: path } };
  if (type === "guide" && /^[a-z][\w-]*$/.test(path)) return { name: "guide", args: { name: path } };
  if (type === "entry") {
    let names;
    try { names = path.split("/").map(decodeURIComponent); } catch { rpc(-32602, "Invalid resource URI"); }
    check(names.length > 1 && names.every(n => n && n !== "." && n !== ".." && !/[/\\:\x00-\x1f]/.test(n)));
    return { name: "read", args: { what: names.shift() + ":/" + names.join("/") } };
  }
  rpc(-32002, "No such resource");
}

function wantsJson(tool, args) {
  if (tool.name !== "swarm" || typeof args?.line !== "string") return false;
  try {
    const argv = lex(args.line);
    const end = argv.indexOf("--");
    return (end < 0 ? argv : argv.slice(0, end)).includes("--json");
  } catch {
    return /(?:^|\s)--json(?:\s|$)/.test(args.line.split(/(?:^|\s)--(?:\s|$)/, 1)[0]);
  }
}

function toolInput(tool, args) {
  const { properties, required = [] } = tool.inputSchema;
  if (!object(args) || Object.keys(args).some(k => !Object.hasOwn(properties, k)) || !required.every(k => Object.hasOwn(args, k))) {
    throw { error: "usage", say: "Check the arguments of " + tool.name };
  }
  if (tool.name !== "swarm") return { name: tool.name.replace("_", "."), args };
  if (Object.keys(args).every(k => typeof args[k] === "string") &&
      ((args.line?.trim() && !("continuation" in args)) || (args.continuation && Object.keys(args).length === 1))) return args;
  throw { error: "usage", say: "Supply a line or a continuation alone" };
}

export function bridge(client, send, disconnected) {
  const serverInfo = { name: "orbit-swarm", version: client.version };
  const pending = new Map(), subscriptions = new Map(), resources = new Set();
  let initialized = false, initializing = false, modernUsed = false, closed = false, stop, mailPending = false, mailCount = 0;
  const notify = (method, params) => send({ jsonrpc: "2.0", method: "notifications/" + method, params });
  const bound = id => ({ [namespace + "subscriptionId"]: id });

  function change({ uri, mail, unread, toolsListChanged, revoked, error }) {
    if (closed) return;
    if (revoked || error) {
      close();
      return disconnected?.(error);
    }
    if (uri === "swarm://inbox" && mail !== false) {
      mailPending = true;
      if (Number.isInteger(unread) && unread > 0) mailCount = unread;
    }
    if (toolsListChanged && initialized) notify("tools/list_changed", {});
    if (uri && resources.has(uri)) notify("resources/updated", { uri });
    for (const [id, filter] of subscriptions) {
      const _meta = bound(id);
      if (uri && filter.resourceSubscriptions?.includes(uri)) notify("resources/updated", { uri, _meta });
      if (toolsListChanged && filter.toolsListChanged) notify("tools/list_changed", { _meta });
    }
  }

  function watch() {
    if (!closed && (initialized || subscriptions.size || resources.size)) stop ??= client.watch(change);
    else if (stop) { stop(); stop = undefined; }
  }

  function cancel(id) {
    pending.get(id)?.abort();
    pending.delete(id);
    subscriptions.delete(id);
    watch();
  }

  function close() {
    if (closed) return;
    closed = true;
    for (const controller of pending.values()) controller.abort();
    pending.clear();
    subscriptions.clear();
    resources.clear();
    watch();
    client.close?.();
  }

  async function dispatch(method, params, id, signal) {
    if (method === "initialize") {
      check(!modernUsed && !initializing && !initialized && typeof params.protocolVersion === "string" && object(params.capabilities));
      initializing = true;
      const protocolVersion = legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0];
      return { protocolVersion, serverInfo, instructions, capabilities };
    }
    const meta = params._meta, current = !initialized;
    if (current) {
      check(!initializing && object(meta) && typeof meta[namespace + "protocolVersion"] === "string" && object(meta[namespace + "clientCapabilities"]));
      const requested = meta[namespace + "protocolVersion"];
      if (requested !== modern) rpc(-32022, "Unsupported protocol version", { requested, supported: [modern] });
      modernUsed = true;
    }
    const complete = (result, ttlMs) => current ? {
      resultType: "complete", ...result, ...(ttlMs === undefined ? {} : { ttlMs, cacheScope: "private" })
    } : result;
    const table = () => client.describe(signal);
    switch (method) {
      case "ping": return complete({});
      case "server/discover":
        check(current);
        return complete({ capabilities: modernCapabilities, instructions, supportedVersions: [modern, ...legacy], _meta: { [namespace + "serverInfo"]: serverInfo } }, 3600000);
      case "tools/list": return complete({ tools: tools(await table()) }, 3600000);
      case "tools/call": {
        const tool = tools(await table()).find(t => t.name === params.name);
        check(tool && (params.arguments === undefined || object(params.arguments)));
        const token = meta?.progressToken;
        check(token === undefined || identifier(token));
        let progress = 0;
        const options = { key: randomUUID(), signal, trace: meta?.traceparent };
        if (token !== undefined) options.progress = message => {
          if (!signal.aborted && pending.get(id)?.signal === signal) notify("progress", { progressToken: token, progress: ++progress, message });
        };
        signal.throwIfAborted();
        try {
          const input = toolInput(tool, params.arguments ?? {});
          const result = await client.invoke(input, options);
          const readingInbox = tool.name === "inbox" || (tool.name === "swarm" && /^\s*inbox(?:\s|$)/.test(input.line ?? ""));
          let body = typeof result === "string" ? result : String(result ?? "");
          if (readingInbox) {
            mailPending = false;
            mailCount = 0;
          } else if (!wantsJson(tool, params.arguments)) {
            const alreadyNoted = /— (?:\d+ messages? waits?: swarm inbox|\d+ 条新消息等待查看：swarm inbox)/m.test(body);
            if (alreadyNoted) {
              mailPending = false;
              mailCount = 0;
            } else if (mailPending) {
              const note = mailCount > 0
                ? `— ${mailCount} ${mailCount === 1 ? "message waits" : "messages wait"}: swarm inbox`
                : "— new mail waits: swarm inbox";
              body = body ? body + "\n" + note : note;
              mailPending = false;
              mailCount = 0;
            }
          }
          return complete({ content: [text(body)] });
        } catch (e) {
          if (current && e.requiredCapabilities) rpc(-32021, "Missing required client capability", { requiredCapabilities: e.requiredCapabilities });
          if (!e.error || !e.say) throw e;
          const body = wantsJson(tool, params.arguments) ? JSON.stringify(errorBody(e)) : e.say;
          return complete({ isError: true, content: [text(body)] });
        }
      }
      case "prompts/list": return complete({ prompts: await client.guides(signal) }, 0);
      case "prompts/get": {
        check((await client.guides(signal)).some(item => item.name === params.name));
        const content = text(await client.guide(params.name, signal));
        return complete({ messages: [{ role: "user", content }] });
      }
      case "resources/list": {
        const { task, functions } = await table();
        const list = [];
        if (functions.some(f => f.name === "inbox")) list.push({ name: "inbox", uri: "swarm://inbox" });
        if (taskUriId.test(task) && functions.some(f => f.name === "task.show")) list.push({ name: task, uri: "swarm://task/" + task });
        return complete({ resources: list }, 0);
      }
      case "resources/templates/list":
        return complete({ resourceTemplates: templates.map(([path, name]) => ({ uriTemplate: "swarm://" + path, name })) }, 0);
      case "resources/read": {
        const content = await client.resource(resource(params.uri), signal);
        return complete({ contents: [{ uri: params.uri, mimeType: "text/plain", text: content }] }, 0);
      }
      case "subscriptions/listen": {
        const filter = params.notifications, accepted = {};
        check(current && object(filter));
        if (filter.toolsListChanged === true) accepted.toolsListChanged = true;
        if (filter.resourceSubscriptions !== undefined) {
          check(Array.isArray(filter.resourceSubscriptions));
          accepted.resourceSubscriptions = filter.resourceSubscriptions.filter(uri => resource(uri));
        }
        subscriptions.set(id, accepted);
        notify("subscriptions/acknowledged", { notifications: accepted, _meta: bound(id) });
        return watch();
      }
      case "resources/subscribe":
      case "resources/unsubscribe":
        check(!current);
        resource(params.uri);
        if (method === "resources/subscribe") resources.add(params.uri);
        else resources.delete(params.uri);
        watch();
        return {};
      default: rpc(-32601, "Method not found");
    }
  }

  function failure(id, code, message, data) {
    send({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });
  }

  async function receive(frame) {
    if (closed) return;
    if (!object(frame) || frame.jsonrpc !== "2.0" || typeof frame.method !== "string") return failure(null, -32600, "Invalid request");
    const { id, method, params = {} } = frame;
    if (id === undefined) {
      if (method === "notifications/cancelled") cancel(params?.requestId);
      if (method === "notifications/initialized" && initializing) { initialized = true; watch(); }
      return;
    }
    if (!identifier(id) || pending.has(id) || subscriptions.has(id)) return failure(null, -32600, "Invalid request");
    const controller = new AbortController();
    pending.set(id, controller);
    try {
      check(object(params));
      const result = await dispatch(method, params, id, controller.signal);
      if (result && !controller.signal.aborted) send({ jsonrpc: "2.0", id, result });
    } catch (e) {
      if (controller.signal.aborted) return;
      if (Number.isInteger(e.code) && e.code < 0) failure(id, e.code, e.message, e.data);
      else if (e.error && e.say) failure(id, -32000, e.say);
      else failure(id, -32603, "Internal error");
    } finally {
      if (pending.get(id) === controller) pending.delete(id);
    }
  }
  return { receive, close, malformed: () => failure(null, -32700, "Parse error") };
}

export async function serve(client, input = process.stdin, output = process.stdout) {
  let revoked = false;
  const session = bridge(client, frame => output.write(JSON.stringify(frame) + "\n"), error => {
    revoked = !error;
    input.destroy(error);
  });
  const decoder = new TextDecoder("utf8", { fatal: true });
  const replies = new Set();
  let buffer = Buffer.alloc(0), discard = false, timer;
  try {
    for await (const chunk of input) {
      buffer = Buffer.concat([buffer, chunk]);
      let end;
      while ((end = buffer.indexOf(10)) !== -1) {
        if (discard || end > 1024 * 1024) session.malformed();
        else {
          let frame;
          try { frame = JSON.parse(decoder.decode(buffer.subarray(0, end))); }
          catch { session.malformed(); }
          if (frame !== undefined) {
            const reply = session.receive(frame);
            replies.add(reply);
            reply.then(() => replies.delete(reply), () => replies.delete(reply));
          }
        }
        discard = false;
        buffer = buffer.subarray(end + 1);
      }
      if (buffer.length > 1024 * 1024) { discard = true; buffer = Buffer.alloc(0); }
    }
    // A pipe can be half-closed after writing several requests. Allow ordinary
    // replies to drain, but detach a waiting tool if its client never returns.
    if (replies.size) await Promise.race([
      Promise.all(replies), new Promise(resolve => { timer = setTimeout(resolve, 500); })
    ]);
  } catch (error) {
    if (!revoked || error.code !== "ERR_STREAM_PREMATURE_CLOSE") throw error;
  } finally { clearTimeout(timer); session.close(); }
}
