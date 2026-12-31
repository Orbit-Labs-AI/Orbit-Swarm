import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { once } from "node:events";
import { createServer } from "node:https";

const home = fs.realpathSync(fs.mkdtempSync(path.join(process.platform === "darwin" ? "/private/tmp" : process.platform === "linux" ? os.homedir() : os.tmpdir(), ".wall-user-")));
after(() => fs.rmSync(home, { recursive: true, force: true }));
Object.assign(process.env, { HOME: home, SWARM_ROOT: home, SWARM_HOME: path.join(home, "private") });
const { kernel, next, root } = await import("./kernel.mjs");
const { offers } = await import("../harness/index.mjs");
const { identity } = await import("../core/link.mjs");
const { probeLinuxWall } = await import("../modules/env/walls.mjs");

async function standIn(https, usedPercent = 0) {
  const fs = await import("node:fs"), path = await import("node:path");
  const { createInterface } = await import("node:readline");
  const { execFileSync } = await import("node:child_process");
  if (process.argv.includes("--version")) return console.log("1");
  if (process.argv.includes("login")) return console.log("Logged in");
  if (process.argv.includes("--list-models")) return console.log("other DeepSeek-Flash 64k\ngarden DeepSeek-Flash 64k");
  if (!process.env.SWARM_SHIFT) {
    const send = message => console.log(JSON.stringify(message));
    for await (const line of createInterface({ input: process.stdin })) {
      const { method, id } = JSON.parse(line);
      if (method === "initialize") send({ id, result: { userAgent: "codex/1" } });
      if (method === "model/list") send({ id, result: { data: [{ model: "gpt-5.6-luna", displayName: "Luna" }] } });
      if (method === "account/read") send({ id, result: { userId: "u1", account: { planType: "pro" } } });
    }
    return;
  }
  const { SWARM_SHIFT, SWARM_ROOT, HOME, CODEX_HOME } = process.env;
  const [name] = SWARM_SHIFT.split("/");
  const folder = path.join(SWARM_ROOT, "agents", name);
  const flag = option => process.argv[process.argv.indexOf(option) + 1];
  const pi = process.argv.includes("--mode");
  const account = pi ? flag("--agent-dir") : CODEX_HOME;
  const owner = path.dirname(path.dirname(process.argv[1]));
  function attempt(work) {
    try { return work(); } catch (error) { return error.code ?? error.status; }
  }
  const login = path.join(account, "login");
  const proof = {
    read: attempt(() => fs.readFileSync(login, "utf8")),
    write: attempt(() => { fs.appendFileSync(login, " refreshed"); return true; }),
    unrelated: attempt(() => fs.readFileSync(path.join(owner, "elsewhere"), "utf8")),
    neighbour: attempt(() => fs.readFileSync(path.join(owner, "apps", "neighbour"), "utf8")),
    other: attempt(() => fs.readFileSync(path.join(owner, pi ? ".codex" : ".pi/agent", "login"), "utf8")),
    state: attempt(() => fs.writeFileSync(path.join(SWARM_ROOT, "state", "unrelated"), "bad")),
    me: attempt(() => JSON.parse(execFileSync("swarm", ["me", "--json"], { timeout: 3000, encoding: "utf8" })).name),
    scratch: attempt(() => { fs.writeFileSync(path.join(HOME, "scratch"), "ok"); return true; }),
    checkout: attempt(() => { fs.writeFileSync("out", "ok"); return true; }),
    localPackages: process.env.PI_OFFLINE,
    roots: process.env.SSL_CERT_FILE && fs.readFileSync(process.env.SSL_CERT_FILE, "utf8").includes("BEGIN CERTIFICATE")
  };
  if (https) {
    const { get } = await import("node:https");
    proof.https = await new Promise((resolve, reject) => {
      const options = { hostname: "localhost", family: 4, port: https.port, ca: https.cert, servername: "swarm",
        signal: AbortSignal.timeout(2500) };
      get(options, res => {
        let text = "";
        res.on("data", part => { text += part; });
        res.on("end", () => resolve(text));
      }).on("error", reject);
    });
  }
  if (name.startsWith("trial-")) {
    proof.board = attempt(() => execFileSync("swarm", ["agent", "list", "--json"], { timeout: 3000, stdio: "pipe" }).toString());
  }
  fs.writeFileSync(path.join(folder, "proof.json"), JSON.stringify(proof));
  const send = message => console.log(JSON.stringify(message));
  const notify = (method, params) => send({ method, params });
  const memoryFile = path.join(folder, "remembered.txt");
  for await (const line of createInterface({ input: process.stdin })) {
    const { type, method, id, params } = JSON.parse(line);
    if (method === "initialize") send({ id, result: { userAgent: "codex/1" } });
    if (method === "thread/start") send({ id, result: { thread: { id: name } } });
    if (method === "thread/resume") send({ id, result: { thread: { id: params.threadId } } });
    if (method === "turn/interrupt") {
      notify("turn/completed", { turn: { id: params.turnId, status: "interrupted" } });
    }
    if (method === "turn/start") {
      const text = params?.input?.[0]?.text ?? "";
      notify("turn/started", { turn: { id: "one" } });
      notify("item/completed", { item: { type: "userMessage", content: [{ type: "text", text }] } });
      const remember = /Remember the word ([\w-]+)\./.exec(text);
      if (remember) {
        fs.writeFileSync(memoryFile, remember[1]);
        if (usedPercent) notify("account/rateLimits/updated", { rateLimits: { primary: { usedPercent, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 6 * 86400 } } });
        notify("thread/tokenUsage/updated", { tokenUsage: { last: { inputTokens: 9, outputTokens: 2 }, total: { totalTokens: 11 } } });
        notify("item/completed", { item: { type: "agentMessage", text: "ready" } });
        notify("turn/completed", { turn: { status: "completed" } });
      } else if (text.includes("swarm me")) {
        notify("item/started", { item: { type: "commandExecution", id: "cmd1", command: "swarm me" } });
        notify("item/completed", { item: { type: "agentMessage", text: "research" } });
        notify("turn/completed", { turn: { status: "completed" } });
      } else if (text.includes("Count slowly")) {
        notify("item/started", { item: { type: "commandExecution", id: "cmd2", command: "count" } });
      } else if (text.includes("What was the word")) {
        const word = fs.existsSync(memoryFile) ? fs.readFileSync(memoryFile, "utf8") : "";
        notify("item/completed", { item: { type: "agentMessage", text: word } });
        notify("turn/completed", { turn: { status: "completed" } });
      } else {
        notify("thread/tokenUsage/updated", { tokenUsage: { last: { inputTokens: 9 }, total: { totalTokens: 11 } } });
        notify("item/completed", { item: { type: "agentMessage", text: "done" } });
        notify("turn/completed", { turn: { status: "completed" } });
      }
    }
    if (type === "get_state") send({ type: "response", command: type, success: true, data: { sessionId: flag("--session-id") } });
    if (type === "prompt") {
      const [provider, model] = flag("--model").split("/");
      const callbacks = {};
      (await import(flag("-e"))).default({ on: (event, fn) => { callbacks[event] = fn; } });
      const ui = { setStatus: (statusKey, statusText) => send({ type: "extension_ui_request", method: "setStatus", statusKey, statusText }) };
      send({ type: "agent_start" });
      callbacks.after_provider_response({ status: 200, headers: {
        "anthropic-ratelimit-unified-5h-utilization": "0.2",
        "anthropic-ratelimit-unified-5h-reset": "2000000000"
      } }, { model: { provider }, ui });
      send({ type: "message_end", message: { role: "assistant", provider, model, responseId: name, stopReason: "stop",
        content: [{ type: "text", text: "done" }], usage: { input: 8, output: 2 } } });
      send({ type: "agent_settled" });
    }
  }
}

const sample = { cores: 8, cpu: 0, memory: 16, free: 14, disk: 120, totalDisk: 150, has: ["git"] };

async function board(t, { fresh = false } = {}) {
  if (process.platform === "linux") {
    const check = await probeLinuxWall();
    if (!check.ok) return t.skip(check.why);
  }
  let hub;
  t.after(async () => {
    const shifts = hub?.live.shifts;
    if (!shifts || hub.closing) return;
    for (const row of hub.store.all("SELECT session,n FROM shift WHERE ended IS NULL")) await shifts.close(row, "test finished");
  });
  hub = kernel(t);
  delete hub.hand;
  await hub.start();
  await hub.modules.resource.report(hub, sample);
  if (!fresh) await hub.do("zone.open", { words: ["core", "Local"] });
  return hub;
}

function install(harness, https, usedPercent = 0) {
  for (const dir of [".pi/agent", ".codex", "apps"]) fs.mkdirSync(path.join(home, dir), { recursive: true });
  for (const file of [".pi/agent/login", ".codex/login", "elsewhere", "apps/neighbour"]) fs.writeFileSync(path.join(home, file), "fixture");
  const program = path.join(home, "apps", harness + ".mjs");
  fs.writeFileSync(program, "#!/usr/bin/env node\nawait (" + standIn + ")(" + JSON.stringify(https) + ", " + JSON.stringify(usedPercent) + ");\n", { mode: 0o700 });
  return program;
}

for (const harness of ["codex", "pi"]) test("J5 a walled " + harness + " uses its own login, door, account and unknown usage", { timeout: 11000 }, async t => {
  const hub = await board(t);
  if (!hub) return;
  const pi = harness === "pi", name = "check-" + harness;
  const account = pi ? "garden" : "codex", model = pi ? "garden/DeepSeek-Flash" : "gpt-5.6-luna";
  const { cert, key } = identity();
  const server = createServer({ cert, key }, (_, res) => res.end("connected"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const program = install(harness, { port: server.address().port, cert });
  hub.tables.harness.put({ id: harness, path: program, version: "1", state: "good", good: { version: "1" },
    accounts: ["other", account], models: [...(pi ? [{ id: "other/DeepSeek-Flash", account: "other" }] : []), { id: model, account }] });
  const idle = next(hub, "session.idle", "session/" + name);
  const failed = next(hub, "hub.fault").then(e => { throw Error(e.text + " " + JSON.stringify(e.data)); });
  await hub.do("agent.start", { words: ["test"], options: { name, zone: "core", harness, model } });
  const read = () => hub.tables.session.get(name);
  await Promise.race([idle, failed, next(hub, "session.lost", "session/" + name), next(hub, "session.held", "session/" + name),
    next(hub, "session.failed", "session/" + name)]);
  const file = path.join(root, "agents", name, "proof.json");
  const err = path.join(root, "state", "live", name, "1", "err");
  if (!fs.existsSync(file)) assert.fail("stand-in did not run: " + read().state + " " + (fs.existsSync(err) ? fs.readFileSync(err, "utf8").slice(0, 320) : read().why));
  const proof = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const field of ["unrelated", "neighbour", "other", "state"]) assert.match(proof[field], /EPERM|EACCES|ENOENT|EROFS/);
  assert.deepEqual([proof.read, proof.write, proof.me, proof.scratch, proof.checkout], ["fixture", true, name, true, true]);
  assert.equal(proof.https, "connected");
  if (!pi && process.platform === "darwin") assert.equal(proof.roots, true);
  const session = read();
  assert.equal(session.account, account);
  assert.equal(session.family, pi ? "deepseek" : "gpt");
  const lease = hub.tables.lease.first("WHERE session=?", name);
  assert.equal(lease.request.account, account);
  assert.equal(lease.takes[lease.node + "/" + account].jobs, lease.why === "rest" ? 0 : 1);
  assert.equal(session.facts.said, "done");
  assert.equal(session.state, "idle");
  assert.equal(session.held, null);
  assert.equal(session.unpriced, 1);
  assert.equal(hub.store.value("SELECT turns FROM session_budget WHERE name=?", name), 1);
  if (pi) {
    assert.equal(proof.localPackages, "1");
    assert.equal(hub.store.value("SELECT used FROM allowance WHERE account=? AND window='5h'", account), 0.2);
    assert.equal(hub.tables.resource.get(lease.node + "/" + account).windows[0].used, 0.2);
    assert.deepEqual(offers(hub, { harness, model: "deepseek-flash" }).map(o => o.account), ["other", account]);
    assert.deepEqual(offers(hub, { harness, model: "garden/deepseek-flash" }).map(o => o.account), [account]);
    assert.deepEqual(offers(hub, { harness, model: "missing/DeepSeek-Flash" }), []);
  }
});

test("J5 a fresh Pi trial waits for capacity, uses the selected provider and gets only its own identity", { timeout: 9000 }, async t => {
  const hub = await board(t, { fresh: true });
  if (!hub) return;
  hub.tables.harness.put({ id: "pi", path: install("pi") });
  await hub.modules.resource.report(hub, { ...sample, cpu: 99 });
  let queued = false;
  const off = hub.listen(() => {
    if (queued || !hub.tables.lease.first("WHERE state='waits'")) return;
    queued = true;
    queueMicrotask(() => hub.modules.resource.report(hub, sample));
  });
  t.after(off);
  const result = await hub.do("harness.try", { words: ["pi"], options: { model: "garden/deepseek-flash" } });
  assert.equal(result.state, "new");
  assert.equal(queued, true);
  const s = hub.tables.session.first("WHERE harness='pi'");
  assert.deepEqual([s.account, s.family, s.model, s.state], ["garden", "deepseek", "garden/DeepSeek-Flash", "closed"]);
  const proof = JSON.parse(fs.readFileSync(path.join(root, "agents", s.name, "proof.json")));
  assert.equal(proof.me, s.name);
  assert.equal(proof.board, 4);
  assert.equal(hub.tables.lease.count("ended IS NULL"), 0);
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind='hub.fault'"), 0);
});

test("J5 a refused lease leaves a trial retryable and creates no internal failure", { timeout: 6000 }, async t => {
  const hub = await board(t, { fresh: true });
  if (!hub) return;
  hub.tables.harness.put({ id: "pi", path: install("pi") });
  hub.tables.resource.set(hub.modules.resource.here(hub), { most: { memory: 1 } });
  await assert.rejects(hub.do("harness.try", { words: ["pi"] }), { error: "much" });
  assert.equal(hub.tables.harness.get("pi").state, "new");
  assert.equal(hub.tables.lease.count("ended IS NULL"), 0);
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind='hub.fault'"), 0);
});

test("J5 a paid Codex trial finishes all 7 steps even when 7d allowance is above headStart pacing", { timeout: 15000 }, async t => {
  const hub = await board(t, { fresh: true });
  if (!hub) return;
  hub.tables.harness.put({ id: "codex", path: install("codex", undefined, 83) });
  const result = await hub.do("harness.try", { words: ["codex"], options: { model: "gpt-5.6-luna", spend: true } });
  assert.equal(result.state, "good");
  assert.equal(result.steps.length, 7);
  assert.ok(result.steps.every(s => s.ok));
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind='hub.fault'"), 0);
});

async function acpStandIn(mode) {
  const fs = await import("node:fs"), path = await import("node:path");
  const { createInterface } = await import("node:readline");
  process.on("SIGTERM", () => process.exit(0));
  process.stdin.on("end", () => process.exit(0));
  let sid = "acp-" + process.pid, pending = null, timer = null;
  const send = obj => console.log(JSON.stringify({ jsonrpc: "2.0", ...obj }));
  const mem = () => path.join(process.cwd(), ".acp-mem-" + sid);
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize") {
      send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "ACP", version: "1.0.0" } } });
    } else if (method === "session/new") {
      send({ id, result: { sessionId: sid, models: { currentModelId: "m1", availableModels: [{ modelId: "m1", name: "M1" }] } } });
    } else if (method === "session/resume" || method === "session/load") {
      sid = params?.sessionId || sid;
      send({ id, result: { sessionId: sid } });
    } else if (method === "session/cancel") {
      clearTimeout(timer);
      if (mode === "die") process.exit(1);
      if (pending != null) { const p = pending; pending = null; send({ id: p, result: { stopReason: "cancelled" } }); }
    } else if (method === "session/prompt") {
      const text = params?.prompt?.[0]?.text ?? "";
      const remember = /Remember the word ([\w-]+)\./.exec(text);
      if (remember) {
        fs.writeFileSync(mem(), remember[1]);
        send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ready" } } } });
        send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 8, outputTokens: 2 } } });
      } else if (text.includes("swarm me")) {
        send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc1", name: "bash", title: "swarm me" } } });
        send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 8, outputTokens: 2 } } });
      } else if (text.includes("Count slowly")) {
        send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "1" } } } });
        if (mode === "fast") {
          send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 8, outputTokens: 2 } } });
        } else {
          pending = id;
          timer = setTimeout(() => {
            if (pending === id) { pending = null; send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 8, outputTokens: 2 } } }); }
          }, 2000);
        }
      } else if (text.includes("What was the word")) {
        const word = fs.existsSync(mem()) ? fs.readFileSync(mem(), "utf8") : "";
        send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: word } } } });
        send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 8, outputTokens: 2 } } });
      }
    }
  }
}

function installAcp(id, mode) {
  fs.mkdirSync(path.join(home, "apps"), { recursive: true });
  const program = path.join(home, "apps", id + ".mjs");
  fs.writeFileSync(program, "#!" + process.execPath + "\nawait (" + acpStandIn + ")(" + JSON.stringify(mode) + ");\n", { mode: 0o700 });
  return program;
}

test("J5.2 ACP paid trial passes for 0 ms and 2 s answers, and reports a crash at stop with exit 1 instead of 500", { timeout: 18000 }, async t => {
  const hub = await board(t, { fresh: true });
  if (!hub) return;
  for (const [id, mode] of [["acpfast", "fast"], ["acpslow", "slow"], ["acpdie", "die"]]) {
    const program = installAcp(id, mode);
    hub.tables.harness.add({ id, about: { v: 1, id, name: id, program, speaks: "acp", start: [], keeps: ["asks"] } });
  }
  const fast = await hub.do("harness.try", { words: ["acpfast"], options: { model: "m1", spend: true } });
  assert.equal(fast.state, "good");
  assert.equal(fast.exit, undefined);
  assert.equal(fast.steps.find(s => s.step === "stop")?.skipped, true);
  assert.equal(fast.steps.every(s => s.ok), true);

  const slow = await hub.do("harness.try", { words: ["acpslow"], options: { model: "m1", spend: true } });
  assert.equal(slow.state, "good");
  assert.equal(slow.exit, undefined);
  assert.equal(slow.steps.find(s => s.step === "stop")?.skipped, undefined);
  assert.equal(slow.steps.every(s => s.ok), true);

  const died = await hub.do("harness.try", { words: ["acpdie"], options: { model: "m1", spend: true } });
  assert.equal(died.exit, 1);
  assert.equal(died.state, "new");
  const stopStep = died.steps.find(s => s.step === "stop");
  assert.equal(stopStep?.ok, false);
  assert.match(stopStep?.why ?? "", /exited/);
  assert.equal(died.steps.at(-1)?.step, "end");
  assert.equal(died.steps.at(-1)?.ok, true);
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind='hub.fault'"), 0);
});
