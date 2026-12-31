import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { bridge, serve } from "../surface/mcp.mjs";
import { mcpClient } from "../surface/command.mjs";
import { waits } from "../surface/wait.mjs";
import { tokens } from "../core/answer.mjs";

test("J4.2 two fifty-second continuations keep one original invocation and refuse a foreign reader", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const done = Promise.withResolvers();
  let starts = 0, scope = "cora/laptop";
  const client = waits(async () => scope);
  const request = { key: "call", name: "agent.start", args: { wait: true }, form: { json: true } };
  const options = { signal: new AbortController().signal };
  const one = client.start(request, scope, options, signal => { starts++; assert.ok(!signal.aborted); return done.promise; });
  t.mock.timers.tick(50000);
  const a = JSON.parse(await one);
  assert.equal(a.done, false);
  assert.equal(typeof a.continuation, "string");
  scope = "ada/laptop";
  await assert.rejects(client.resume(a.continuation, options), { error: "missing" });
  scope = "cora/laptop";
  const two = client.resume(a.continuation, options);
  await Promise.resolve();
  t.mock.timers.tick(50000);
  const b = JSON.parse(await two);
  assert.equal(b.done, false);
  const abandoned = new AbortController();
  const waiter = client.resume(b.continuation, { signal: abandoned.signal });
  await Promise.resolve();
  abandoned.abort();
  await assert.rejects(waiter);
  done.resolve("started");
  assert.equal(await client.resume(b.continuation, options), "started");
  assert.equal(starts, 1);
  await assert.rejects(client.resume(b.continuation, options), { error: "missing" });
  client.close();
});

test("J4.2 expiry and EOF detach the waiter without starting anything new", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const client = waits(async () => "scope");
  const options = { signal: new AbortController().signal };
  const calls = [];
  const invoke = signal => { calls.push(signal); return new Promise(() => {}); };
  const first = client.start({ key: "first", name: "next", args: { timeout: 60 }, form: { json: true } }, "scope", options, invoke);
  t.mock.timers.tick(50000);
  const { continuation } = JSON.parse(await first);
  t.mock.timers.tick(10000);
  await assert.rejects(client.resume(continuation, options), { error: "missing" });
  assert.ok(calls[0].aborted);
  const second = client.start({ key: "second", args: {} }, "scope", options, invoke);
  client.close();
  await assert.rejects(second);
  assert.ok(calls[1].aborted);
});

const modern = "2026-07-28", legacy = ["2025-11-25", "2025-06-18", "2025-03-26"];
const mcp = "io.modelcontextprotocol/", version = mcp + "protocolVersion", caps = mcp + "clientCapabilities";
const meta = { [version]: modern, [caps]: {} };
const request = (method, id, params = {}) => ({ jsonrpc: "2.0", method, id, params: { _meta: meta, ...params } });
const call = (name, args, id = 0) => request("tools/call", id, { name, arguments: args });

function peer(extra = {}) {
  const sent = [], actions = [], changes = new Set();
  const functions = ["say", "ask", "answer", "inbox", "next", "task.show", "task.hand", "find", "read"].map(name => ({
    name, kind: name === "inbox" ? "read" : "verb", say: "Run " + name, schema: { type: "object",
      properties: { text: { type: "string" }, hidden: { type: "boolean" } }, required: name === "say" ? ["text"] : [] }
  }));
  const client = {
    version: "0.2.0", async describe() { return { functions, task: "T12" }; },
    invoke(tool, options) { actions.push({ tool, options }); return "done"; },
    guides: () => [{ name: "swarm-start", description: "Start here" }],
    guide: () => "First look at inbox", resource: ({ name }) => "Resource " + name,
    watch(fn) { changes.add(fn); return () => changes.delete(fn); }, ...extra
  };
  const session = bridge(client, message => sent.push(message));
  async function run(...args) {
    const before = sent.length;
    await session.receive(...args);
    return sent.length > before ? sent.at(-1) : undefined;
  }
  return { sent, actions, changes, client, functions, session, run, emit(data) { for (const change of changes) change(data); } };
}

test("J4.2 the stateless revision requires metadata, advertises identity and keeps responses private", async () => {
  const { run } = peer();
  assert.equal((await run(request("server/discover", 0, { _meta: {} }))).error.code, -32602);
  const old = await run(request("tools/list", 1, { _meta: { ...meta, [version]: "old" } }));
  assert.equal(old.error.code, -32022);
  assert.equal(old.error.data.requested, "old");
  assert.ok(old.error.data.supported.includes(modern));
  const { id, result } = await run(request("server/discover", 0));
  assert.equal(id, 0);
  assert.equal(result.resultType, "complete");
  assert.ok((await run(request("initialize", 2, { protocolVersion: legacy[0], capabilities: {} }))).error);
  assert.equal(result.cacheScope, "private");
  assert.equal(result._meta[mcp + "serverInfo"].name, "orbit-swarm");
  assert.ok(result.supportedVersions.includes(modern));
  assert.equal((await run(request("missing", "a"))).error.code, -32601);
  assert.equal((await run(request("notifications/other", undefined))), undefined);
});

test("J4.2 three legacy handshakes wait for initialized and support resource unsubscribe", async () => {
  for (const protocolVersion of [...legacy, "other"]) {
    const { run, sent, emit, session } = peer();
    const send = (method, id, params) => run({ jsonrpc: "2.0", method, id, params });
    const first = await send("initialize", 1, { protocolVersion, capabilities: {}, clientInfo: { name: "test", version: "1" } });
    assert.equal(first.result.protocolVersion, protocolVersion === "other" ? legacy[0] : protocolVersion);
    assert.ok((await send("tools/list", 2)).error);
    await send("notifications/initialized");
    emit({ toolsListChanged: true });
    assert.equal(sent.at(-1).method, "notifications/tools/list_changed");
    const list = (await send("tools/list", 3)).result;
    assert.equal(list.tools.length, 10);
    assert.ok(!("resultType" in list));
    const uri = "swarm://inbox";
    await send("resources/subscribe", 4, { uri });
    emit({ uri });
    assert.equal(sent.at(-1).method, "notifications/resources/updated");
    await send("resources/unsubscribe", 5, { uri });
    emit({ uri });
    assert.equal(sent.at(-1).id, 5);
    session.close();
  }
});

test("J4.2 the installed owner projection fits the ten-tool budget", async () => {
  const { declared } = await import("../core/frame.mjs");
  const { MODULES } = await import("../core/modules.mjs");
  const table = declared(MODULES, { schema: true });
  const { run } = peer({ describe: () => table });
  const list = (await run(request("tools/list", 1))).result.tools;
  assert.equal(list.length, 10);
  assert.ok(tokens(JSON.stringify(list)) < 1300);
});

test("J4.2 compact tools from the current window, no side effects through an old tool list", async () => {
  const { run, functions, actions } = peer();
  const list = (await run(request("tools/list", 1))).result;
  assert.deepEqual(list.tools.map(t => t.name), ["say", "ask", "answer", "inbox", "next", "task_show", "task_hand", "find", "read", "swarm"]);
  assert.ok(JSON.stringify(list.tools).length / 3 < 1300);
  assert.equal(list.ttlMs, 3600000);
  assert.deepEqual(Object.keys(list.tools[0].inputSchema.properties), ["text"]);
  assert.equal((await run(call("say", { hidden: true }))).result.isError, true);
  assert.ok((await run(call("say", { text: "Hi" }))).result.content[0].text === "done");
  await run(call("say", { text: "Hi" }));
  assert.notEqual(actions[0].options.key, actions[1].options.key);
  functions.shift();
  assert.equal((await run(call("say", { text: "Hi" }))).error.code, -32602);
  assert.equal((await run(call("swarm", { line: "next", continuation: "go" }))).result.isError, true);
  assert.equal(actions.length, 2);
  const text = "say @ben see #58";
  await run(call("swarm", { line: text }));
  assert.deepEqual(actions[2].tool, { line: text });
});

test("J4.2 two listens acknowledge a subset before events; cancelling 0 leaves string 0 live", async () => {
  const { run, sent, emit, changes, session } = peer();
  const uri = "swarm://inbox";
  const notifications = { resourceSubscriptions: [uri], toolsListChanged: true };
  for (const id of [0, "0"]) {
    const ack = await run(request("subscriptions/listen", id, { notifications: { ...notifications, logging: true } }));
    assert.equal(ack.method, "notifications/subscriptions/acknowledged");
    assert.equal(ack.params._meta[mcp + "subscriptionId"], id);
    assert.deepEqual(ack.params.notifications, notifications);
  }
  emit({ uri });
  assert.equal(sent.length, 4);
  await run(request("notifications/cancelled", undefined, { requestId: 0 }));
  emit({ toolsListChanged: true });
  assert.equal(sent.length, 5);
  assert.equal(sent.at(-1).params._meta[mcp + "subscriptionId"], "0");
  emit({ uri: "swarm://task/T99" });
  assert.equal(sent.length, 5);
  session.close();
  assert.equal(changes.size, 0);
});

test("J4.2 progress stops on cancellation; an independent request proceeds and errors are words", async () => {
  const entered = Promise.withResolvers(), done = Promise.withResolvers();
  const { run, sent } = peer({ invoke(_, options) { entered.resolve(options); return done.promise; } });
  const msg = call("next", {});
  msg.params._meta = { ...meta, progressToken: 0 };
  const active = run(msg);
  const options = await entered.promise;
  options.progress("started");
  options.progress("working");
  assert.deepEqual(sent.map(s => [s.params.progressToken, s.params.progress]), [[0, 1], [0, 2]]);
  assert.equal((await run(request("ping", "0"))).id, "0");
  await run(request("notifications/cancelled", undefined, { requestId: 0 }));
  assert.ok(options.signal.aborted);
  options.progress("late");
  done.resolve("done");
  await active;
  assert.equal(sent.length, 3);
  const failed = peer({ invoke() { throw { error: "usage", say: "wrong option" }; } });
  const { result } = await failed.run(call("next", {}));
  assert.equal(result.isError, true);
  assert.deepEqual(result.content, [{ type: "text", text: "wrong option" }]);
});

test("J4.2 resource reads never invoke tools and prompt names are checked before loading", async () => {
  const { run, actions } = peer();
  assert.deepEqual((await run(request("resources/list", 0))).result.resources.map(r => r.uri), ["swarm://inbox", "swarm://task/T12"]);
  assert.equal((await run(request("resources/templates/list", 1))).result.resourceTemplates.length, 4);
  assert.equal((await run(request("resources/read", 2, { uri: "swarm://inbox" }))).result.ttlMs, 0);
  assert.equal(actions.length, 0);
  assert.equal((await run(request("prompts/list", 3))).result.prompts[0].name, "swarm-start");
  assert.equal((await run(request("prompts/get", 4, { name: "swarm-start" }))).result.messages[0].content.text, "First look at inbox");
  for (const name of ["../no", "missing"]) assert.ok((await run(request("prompts/get", 5, { name }))).error);
});

test("J4.2 a revoked MCP session exits even while its input pipe stays open", async t => {
  const input = new PassThrough(), output = new PassThrough(), initialized = Promise.withResolvers();
  t.after(() => input.destroy());
  const { client } = peer({ watch(change) { initialized.resolve(change); return () => {}; } });
  const end = serve(client, input, output);
  input.write([request("initialize", 1, { protocolVersion: legacy[0], capabilities: {} }),
    { jsonrpc: "2.0", method: "notifications/initialized" }].map(f => JSON.stringify(f) + "\n").join(""));
  const change = await initialized.promise;
  change({ revoked: true });
  assert.equal(await Promise.race([end.then(() => "closed"), new Promise(r => setImmediate(() => r("blocked")))]), "closed");
});

test("J4.2 MCP resumes after a restart or EOF but stops on a denial", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const changes = [], tick = () => new Promise(resolve => setImmediate(resolve));
  let attempts = 0;
  const service = mcpClient({
    async *follow() {
      if (++attempts === 1) throw Object.assign(Error("restarting"), { status: 503 });
      if (attempts === 2) return;
      yield { kind: "type.added" };
      throw Object.assign(Error("cut"), { status: 403 });
    }, close() {}
  });
  const stop = service.watch(e => changes.push(e));
  t.after(() => { stop(); service.close(); });
  await tick();
  assert.deepEqual(changes, []);
  for (const ms of [4000, 4000, 4000]) { t.mock.timers.tick(ms); await tick(); }
  assert.equal(attempts, 3);
  assert.deepEqual(changes, [{ toolsListChanged: true }, { revoked: true }]);
});

test("J4.2 pipelined discovery, tools and prompts drain at EOF and keep private cache hints", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const { client, functions } = peer({ async describe() { await new Promise(resolve => setImmediate(resolve)); return { functions }; } });
  const serving = serve(client, input, output);
  input.end(["server/discover", "tools/list", "prompts/list"].map((method, i) => JSON.stringify(request(method, i))).join("\n") + "\n");
  await serving;
  const replies = output.read(output.readableLength).toString().trim().split("\n").map(line => JSON.parse(line)).sort((a, b) => a.id - b.id);
  assert.deepEqual(replies.map(r => r.id), [0, 1, 2]);
  assert.equal(replies[1].result.cacheScope, "private");
  assert.equal(replies[1].result.ttlMs, 3600000);
});

test("J4.2 stdio has one UTF-8 JSON reply per frame, EOF detaches pending transport", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const attached = Promise.withResolvers();
  const { client } = peer({ invoke(_, options) { attached.resolve(options.signal); return new Promise(() => {}); } });
  const serving = serve(client, input, output);
  input.write("{\n" + JSON.stringify(request("ping", "一")) + "\n" + JSON.stringify(call("next", {})) + "\n");
  const signal = await attached.promise;
  input.end();
  await serving;
  assert.ok(signal.aborted);
  const replies = output.read(output.readableLength).toString().trim().split("\n").map(line => JSON.parse(line));
  assert.equal(replies[0].error.code, -32700);
  assert.equal(replies[1].id, "一");
});

test("J4.2 new mail arriving over MCP watch is remarked once at the end of the next tool answer without marking mail read", async () => {
  const { run, emit, session } = peer();
  await run({ jsonrpc: "2.0", method: "initialize", id: 1, params: { protocolVersion: legacy[0], capabilities: {} } });
  await run({ jsonrpc: "2.0", method: "notifications/initialized" });
  emit({ uri: "swarm://inbox", mail: true, unread: 2 });
  const first = (await run({ jsonrpc: "2.0", method: "tools/call", id: 2, params: { name: "task_show", arguments: {} } })).result;
  assert.equal(first.content[0].text, "done\n— 2 messages wait: swarm inbox");
  const second = (await run({ jsonrpc: "2.0", method: "tools/call", id: 3, params: { name: "task_show", arguments: {} } })).result;
  assert.equal(second.content[0].text, "done");
  // If the hub already included the mail remark, MCP does not duplicate it.
  const { run: run2, emit: emit2, session: session2 } = peer({ invoke: () => "ok\n— 1 message waits: swarm inbox" });
  await run2({ jsonrpc: "2.0", method: "initialize", id: 1, params: { protocolVersion: legacy[0], capabilities: {} } });
  await run2({ jsonrpc: "2.0", method: "notifications/initialized" });
  emit2({ uri: "swarm://inbox", mail: true, unread: 1 });
  const dedup = (await run2({ jsonrpc: "2.0", method: "tools/call", id: 2, params: { name: "task_show", arguments: {} } })).result;
  assert.equal(dedup.content[0].text, "ok\n— 1 message waits: swarm inbox");
  // Calling inbox clears pending mail notice.
  emit({ uri: "swarm://inbox", mail: true, unread: 1 });
  const box = (await run({ jsonrpc: "2.0", method: "tools/call", id: 4, params: { name: "inbox", arguments: {} } })).result;
  assert.equal(box.content[0].text, "done");
  const after = (await run({ jsonrpc: "2.0", method: "tools/call", id: 5, params: { name: "task_show", arguments: {} } })).result;
  assert.equal(after.content[0].text, "done");
  session.close();
  session2.close();
});
