import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { acp } from "../harness/acp.mjs";
import fs from "node:fs";
import path from "node:path";
import { root } from "./kernel.mjs";
import { start, send, read, stop } from "../host/process.mjs";

const client = acp({ id: "test", program: "tester", start: ["acp"], screen: ["--resume", "{talk}"] });

function open(talk) {
  let { wire, lines } = client.start({ talk, model: "one", cwd: "/project", boot: "a" }, {});
  const run = response => {
    ({ wire, lines } = response);
    return { facts: response.facts ?? [], sent: lines.map(JSON.parse) };
  };
  const read = message => run(client.read(JSON.stringify(message), wire));
  const update = (sessionUpdate, more) => read({ method: "session/update", params: { update: { sessionUpdate, ...more } } });
  assert.equal(JSON.parse(lines[0]).method, "initialize");
  const [request] = read({ id: 1, result: { protocolVersion: 1, agentInfo: { version: "2" } } }).sent;
  assert.equal(request.method, talk ? "session/load" : "session/new");
  assert.equal(request.params.sessionId, talk);
  return { read, update, write: act => run(client.write(act, wire)), ready: () =>
    read({ id: request.id, result: talk ? {} : { sessionId: "thread" } }) };
}

test("ACP drops load replays, counts cache separately and hears mail only after acceptance", () => {
  const a = open("thread");
  for (const kind of ["user_message_chunk", "agent_message_chunk", "tool_call", "usage_update"])
    assert.deepEqual(a.update(kind, { content: { type: "text", text: "old" } }).facts, []);
  assert.equal(a.ready().facts[0].talk, "thread");
  const p = a.write({ do: "say", ids: [33], text: "[#33] from tester" }).sent[0];
  assert.equal(p.method, "session/prompt");
  assert.deepEqual(a.update("agent_message_chunk", { content: { type: "text", text: "hello" } }).facts,
    [{ kind: "began" }, { kind: "heard", ids: [33] }]);
  assert.deepEqual(a.update("agent_message_chunk", { content: { type: "text", text: " there" } }).facts, []);
  assert.deepEqual(a.update("usage_update", { used: 0, size: 8192 }).facts,
    [{ kind: "context", used: 0, window: 8192 }]);
  const result = { stopReason: "end_turn", usage: { inputTokens: 12, outputTokens: 3, cachedReadTokens: 4, cachedWriteTokens: 0 } };
  const { facts } = a.read({ id: p.id, result });
  assert.deepEqual(facts.map(f => f.kind), ["said", "used", "ended"]);
  assert.equal(facts[0].text, "hello there");
  assert.deepEqual([facts[1].input, facts[1].read, facts[1].write, facts[1].output, facts[1].cost], [12, 4, 0, 3, null]);
  assert.deepEqual(a.read({ id: p.id, result }).facts, []);
});

test("ACP permission IDs are opaque, and refusals and errors do not become successful answers", () => {
  const a = open();
  a.ready();
  const { id } = a.write({ do: "say", text: "run" }).sent[0];
  const opts = [{ kind: "allow_once", optionId: "1" }, { kind: "reject_once", optionId: "0" }];
  const ask = a.read({ method: "session/request_permission", id: 0, params: { toolCall: { title: "write" }, options: opts } });
  assert.deepEqual(ask.facts.at(-1).choices, ["once", "no"]);
  const reply = a.write({ do: "answer", id: 0, choice: "no" });
  assert.equal(reply.sent[0].id, 0);
  assert.equal(reply.sent[0].result.outcome.optionId, "0");
  assert.equal(reply.facts[0].kind, "asked");
  assert.equal(a.read({ id, result: { stopReason: "refusal" } }).facts.at(-1).how, "refused");
  const again = a.write({ do: "say", ids: [23], text: "retry" }).sent[0];
  const failed = a.read({ id: again.id, error: { code: -32000, message: "Authentication required" } });
  assert.deepEqual(failed.facts.map(f => f.kind), ["fault", "ended"]);
  assert.equal(failed.facts[0].class, "login");
  assert.equal(failed.facts[1].how, "fault");
  assert.deepEqual(a.read({ method: "unrecognized" }).facts, []);
});

test("J5 prefer resume, never count load replay, foreign updates, or cancellation as a receipt", () => {
  const init = client.start({ talk: "thread" });
  const opened = client.read(JSON.stringify({ id: 1, result: { agentCapabilities: {
    loadSession: true, sessionCapabilities: { resume: {} }
  } } }), init.wire);
  assert.equal(JSON.parse(opened.lines[0]).method, "session/resume");
  assert.equal(opened.wire.v, 1);
  const a = open("thread");
  a.ready();
  const { id } = a.write({ do: "say", text: "[#17] question", ids: [17] }).sent[0];
  for (const params of [{ sessionId: "other" }, { sessionId: "thread", requestId: id - 1 }]) {
    const update = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old" } };
    assert.deepEqual(a.read({ method: "session/update", params: { ...params, update } }).facts, []);
  }
  assert.deepEqual(a.update("user_message_chunk", { content: { type: "text", text: "other" } }).facts, []);
  const cancelled = a.read({ id, result: { stopReason: "cancelled" } });
  assert.deepEqual(cancelled.facts.map(f => f.kind), ["ended"]);
  assert.equal(client.read("broken", opened.wire).odd, 1);
  assert.equal(client.read('{"method":"newthing"}', opened.wire).odd, 1);
});

test("K1 session totals survive a new ACP process; missing values stay unknown", () => {
  const adapter = acp({ program: "sample", usage: "total" });
  function turn(previous, amount, count) {
    const { wire } = adapter.start({ boot: amount, model: "one", talk: previous?.talk, wire: previous });
    const init = adapter.read('{"id":1,"result":{}}', wire);
    const open = adapter.read('{"id":2,"result":{"sessionId":"t"}}', init.wire);
    const sent = adapter.write({ do: "say", text: "next" }, open.wire);
    const report = adapter.read(JSON.stringify({ method: "session/update", params: { sessionId: "t",
      update: { sessionUpdate: "usage_update", cost: { amount, currency: "USD" } } } }), sent.wire);
    const usage = { inputTokens: count, outputTokens: count, cachedReadTokens: 0 };
    const end = adapter.read(JSON.stringify({ id: 3, result: { stopReason: "end_turn", usage } }), report.wire);
    return { wire: JSON.parse(JSON.stringify(end.wire)), used: end.facts.find(f => f.kind === "used") };
  }
  const one = turn(null, 3, 10), two = turn(one.wire, 5, 15);
  assert.deepEqual([one.used.cost, two.used.cost, two.used.input, two.used.output, two.used.read, two.used.write], [3, 2, 5, 5, 0, null]);
  assert.equal(client.end(1, two.wire).facts.length, 0);
});

test("J5 permission replies keep native ID types separate and never grant a persistent harness permission", () => {
  const a = open();
  a.ready();
  a.write({ do: "say", text: "do two things" });
  const ask = id => a.read({ method: "session/request_permission", id, params: { toolCall: { title: "write" },
    options: ["allow_once", "allow_always", "reject_once"].map(kind => ({ kind, optionId: kind })) } }).facts.at(-1);
  assert.deepEqual(ask(0).choices, ["once", "no"]);
  assert.equal(ask("0").id, "0");
  assert.equal(a.write({ do: "answer", id: 0, choice: "once" }).sent[0].id, 0);
  assert.equal(a.write({ do: "answer", id: "0", choice: "no" }).sent[0].id, "0");
});

test("play runs a real ACP conversation, pauses for permission, then persists the answer", { timeout: 6000 }, async t => {
  const { play } = await import("../harness/play.mjs");
  const folder = path.join(root, "agents", "drawing");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "story.json"), JSON.stringify([{ ask: "draw?", say: "done" }]));
  const init = play.start({ name: "drawing", folder, cwd: root });
  const pid = await start({ folder, register: () => true, cwd: root, ...init, env: { ...process.env, ...init.env } });
  let offset = 0, wire = init.wire;
  const watch = fs.watch(path.join(folder, "out"));
  t.after(async () => {
    watch.close();
    clearTimeout(pending);
    await stop(folder, pid);
  });
  const facts = [], end = Promise.withResolvers();
  const step = x => {
    wire = x.wire;
    if (x.lines.length) send(folder, x.lines).catch(end.reject);
    for (const f of x.facts ?? []) {
      facts.push(f);
      if (f.kind === "ready") step(play.write({ do: "say", text: "draw", ids: [5] }, wire));
      if (f.kind === "asks") step(play.write({ do: "answer", id: f.id, choice: "once" }, wire));
      if (f.kind === "ended") end.resolve();
    }
  };
  let pending;
  watch.on("change", () => { pending ??= setTimeout(drain, 25); });
  function drain() {
    pending = undefined;
    const batch = read(folder, offset);
    offset = batch.offset;
    for (const line of batch.lines) step(play.read(line, wire));
    if (batch.gone != null) end.reject(new Error(fs.readFileSync(path.join(folder, "err"), "utf8")));
  }
  step(init);
  await end.promise;
  assert.deepEqual(facts.filter(f => ["heard", "asks", "asked", "said"].includes(f.kind)).map(f => f.kind),
    ["heard", "asks", "asked", "said"]);
  assert.equal(play.record(wire.talk, 0).facts.at(-1).text, "done");
});

test("P11 ACP prompt errors preserve explicit data.sent and mark network/post-begin prompt faults as maybe", () => {
  const a = open("thread");
  a.ready();

  // Explicit data.sent: "maybe" must survive even before any session/update arrives
  const p1 = a.write({ do: "say", text: "do side effect" }).sent[0];
  const r1 = a.read({ id: p1.id, error: { code: -32001, message: "HTTP 503 uncertain", data: { sent: "maybe" } } });
  assert.equal(r1.facts.find(f => f.kind === "fault").sent, "maybe");

  // Network/timeout error during prompt is uncertain -> sent: "maybe"
  const p2 = a.write({ do: "say", ids: [1], text: "[#1] side effect" }).sent[0];
  const r2 = a.read({ id: p2.id, error: { code: -32003, message: "ECONNRESET network timed out", data: {} } });
  assert.equal(r2.facts.find(f => f.kind === "fault").sent, "maybe");

  // Pre-begin provider 503 without data.sent stays sent: false so transient auto-retry works
  const p3 = a.write({ do: "say", text: "transient 503" }).sent[0];
  const r3 = a.read({ id: p3.id, error: { code: -32001, message: "HTTP 503 provider transient error", data: {} } });
  assert.equal(r3.facts.find(f => f.kind === "fault").sent, false);

  // Post-begin error (after tool_call/update cleared w.ids) -> sent: "maybe"
  const p4 = a.write({ do: "say", text: "mid-turn error" }).sent[0];
  a.update("tool_call", { toolCallId: "tc1", title: "write", kind: "execute" });
  const r4 = a.read({ id: p4.id, error: { code: -32001, message: "HTTP 503 provider error", data: {} } });
  assert.equal(r4.facts.find(f => f.kind === "fault").sent, "maybe");
});

test("Recorded streams: Copilot URI modes & allow_all, Qwen vendor notifications & primary allow_once, Goose title fallback, DSH/OpenCode probe truth", async () => {
  const cop = acp({ id: "copilot", name: "GitHub Copilot CLI", program: "copilot", start: ["--acp"], models: [{ id: "gpt-4.1", name: "GPT-4.1" }] });
  const cProbeFail = await cop.probe(async () => ({ code: 0, out: [
    JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1, agentInfo: { name: "Copilot", version: "1.0.129" } } }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, error: { code: -32000, message: "Authentication required" } })
  ].join("\n") + "\n" }));
  assert.equal(cProbeFail.version, "1.0.129");
  assert.equal(cProbeFail.signed, "no");
  assert.equal(cProbeFail.why, "not signed in");

  const cStart = cop.start({ cwd: "/p", model: "gpt-4.1", trust: "work", boot: "b1" }, {});
  const c1 = cop.read(JSON.stringify({ id: 1, result: { protocolVersion: 1, agentInfo: { version: "1.0.129" }, agentCapabilities: { loadSession: true } } }), cStart.wire);
  const c2 = cop.read(JSON.stringify({ id: 2, result: {
    sessionId: "cop-s1",
    configOptions: [
      { id: "mode", category: "mode", currentValue: "https://agentclientprotocol.com/protocol/session-modes#agent",
        options: [{ value: "https://agentclientprotocol.com/protocol/session-modes#agent", name: "Agent" }, { value: "https://agentclientprotocol.com/protocol/session-modes#plan", name: "Plan" }] },
      { id: "allow_all", category: "permissions", currentValue: "off", options: [{ value: "off", name: "Manual" }, { value: "on", name: "Allow All" }] }
    ]
  } }), c1.wire);
  assert.equal(JSON.parse(c2.lines[0]).params.configId, "allow_all");
  assert.equal(JSON.parse(c2.lines[0]).params.value, "on");
  const cLook = cop.start({ cwd: "/p", model: "gpt-4.1", trust: "look", boot: "b2" }, {});
  const cL1 = cop.read(JSON.stringify({ id: 1, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }), cLook.wire);
  const cL2 = cop.read(JSON.stringify({ id: 2, result: {
    sessionId: "cop-s2",
    configOptions: [{ id: "mode", category: "mode", currentValue: "https://agentclientprotocol.com/protocol/session-modes#agent",
      options: [{ value: "https://agentclientprotocol.com/protocol/session-modes#plan", name: "Plan" }] }]
  } }), cL1.wire);
  assert.equal(JSON.parse(cL2.lines[0]).params.value, "https://agentclientprotocol.com/protocol/session-modes#plan");

  const qwen = acp({ id: "qwen", name: "Qwen Code", program: "qwen", start: ["--acp"] });
  const q0 = qwen.start({ cwd: "/p", model: "standin-model", trust: "work", boot: "b1" }, {});
  const q1 = qwen.read(JSON.stringify({ id: 1, result: { protocolVersion: 1, agentInfo: { version: "0.35.1" } } }), q0.wire);
  const q2 = qwen.read(JSON.stringify({ id: 2, result: { sessionId: "q-1", configOptions: [{ id: "model", category: "model", currentValue: "standin-model(openai)", options: [{ value: "standin-model(openai)", name: "standin-model" }] }] } }), q1.wire);
  assert.equal(q2.facts[0].kind, "ready");
  const qSay = qwen.write({ do: "say", text: "Run swarm me" }, q2.wire);
  const qNote = qwen.read(JSON.stringify({ jsonrpc: "2.0", method: "qwen/notify/session/recency", params: {} }), qSay.wire);
  assert.equal(qNote.odd, undefined);
  const qCraft = qwen.read(JSON.stringify({ jsonrpc: "2.0", method: "craft/drainMidTurnQueue", params: {} }), qNote.wire);
  assert.equal(qCraft.odd, undefined);
  const qPerm = qwen.read(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "session/request_permission", params: {
    sessionId: "q-1",
    options: [
      { optionId: "proceed_once", kind: "allow_once" },
      { optionId: "proceed_once_and_switch_to_default", kind: "allow_once" },
      { optionId: "cancel", kind: "reject_once" }
    ],
    toolCall: { title: "swarm me", kind: "execute", rawInput: { command: "swarm me" } }
  } }), qCraft.wire);
  const qAns = qwen.write({ do: "answer", id: 0, choice: "once" }, qPerm.wire);
  assert.equal(JSON.parse(qAns.lines[0]).result.outcome.optionId, "proceed_once");

  const goose = acp({ id: "goose", name: "goose", program: "goose", start: ["acp"] });
  const g0 = goose.start({ cwd: "/p", model: "standin-model", trust: "work", boot: "b1" }, {});
  const g1 = goose.read(JSON.stringify({ id: 1, result: { protocolVersion: 1, agentInfo: { version: "1.64.0" } } }), g0.wire);
  const g2 = goose.read(JSON.stringify({ id: 2, result: { sessionId: "20261231_1" } }), g1.wire);
  const gSay = goose.write({ do: "say", text: "Run swarm me" }, g2.wire);
  const gTool = goose.read(JSON.stringify({ method: "session/update", params: { sessionId: "20261231_1", update: { sessionUpdate: "tool_call", toolCallId: "call_1", title: "shell · swarm me" } } }), gSay.wire);
  assert.equal(gTool.facts.find(f => f.kind === "step").tool, "shell · swarm me");

  const dsh = acp({ id: "dsh", name: "DeepSeek Harness", program: "dsh", start: ["acp"] });
  const dshUnsigned = await dsh.probe(async argv => argv.includes("--version") ? { code: 0, out: "0.4.0-rc.2\n" } : { code: 0, out: [
    JSON.stringify({ id: 1, result: { agentInfo: { name: "deepseek-harness-acp", version: "0.0.1" } } }),
    JSON.stringify({ id: 2, result: { sessionId: "s1", configOptions: [{ id: "model", category: "model", currentValue: '["deepseek-official","deepseek-v4-flash"]', options: [{ group: "deepseek-official", options: [{ value: '["deepseek-official","deepseek-v4-flash"]', name: "deepseek-v4-flash" }] }] }] } })
  ].join("\n") + "\n" });
  assert.equal(dshUnsigned.version, "0.4.0-rc.2");
  assert.equal(dshUnsigned.signed, "no");
  assert.equal(dshUnsigned.why, "not signed in");

  const dshSigned = await dsh.probe(async argv => argv.includes("--version") ? { code: 0, out: "0.4.0-rc.2\n" } : { code: 0, out: [
    JSON.stringify({ id: 1, result: { agentInfo: { name: "deepseek-harness-acp", version: "0.0.1" } } }),
    JSON.stringify({ id: 2, result: { sessionId: "s2", configOptions: [{ id: "model", category: "model", currentValue: '["deepseek-official","deepseek-v4-flash"]', options: [{ group: "deepseek-official", options: [{ value: '["deepseek-official","deepseek-v4-flash"]', name: "deepseek-v4-flash" }, { value: '["deepseek-official","deepseek-v4-pro"]', name: "DeepSeek-V4-Pro", description: "Pro" }] }] }] } })
  ].join("\n") + "\n" });
  assert.equal(dshSigned.version, "0.4.0-rc.2");
  assert.equal(dshSigned.signed, "unknown");
  assert.deepEqual(dshSigned.accounts, ["dsh"]);

  const oc = acp({ id: "opencode", name: "OpenCode", program: "opencode", start: ["acp"] });
  const ocUnsigned = await oc.probe(async argv => argv[1] === "auth" ? { code: 0, out: "No authenticated integrations\n" } : { code: 0, out: [
    JSON.stringify({ id: 1, result: { agentInfo: { name: "OpenCode", version: "2.7.0" } } }),
    JSON.stringify({ id: 2, result: { sessionId: "ses_1", configOptions: [{ id: "model", category: "model", options: [{ value: "opencode/big-pickle", name: "Big Pickle" }, { value: "opencode/deepseek-v4.1-flash-free", name: "Free" }] }] } })
  ].join("\n") + "\n" });
  assert.equal(ocUnsigned.signed, "no");
  const ocSigned = await oc.probe(async () => ({ code: 0, out: [
    JSON.stringify({ id: 1, result: { agentInfo: { name: "OpenCode", version: "2.7.0" } } }),
    JSON.stringify({ id: 2, result: { sessionId: "ses_2", configOptions: [{ id: "model", category: "model", options: [{ value: "standin/standin-model", name: "Stand-in" }] }] } })
  ].join("\n") + "\n" }));
  assert.equal(ocSigned.signed, "unknown");
  assert.deepEqual(ocSigned.accounts, ["opencode"]);
});

test("Retired Gemini CLI: removed from built-in ACP list and boards with gemini set explain replacement in one sentence", async t => {
  const harness = await import("../harness/index.mjs");
  const { local } = await import("../core/rights.mjs");
  const { kernel } = await import("./kernel.mjs");
  const hub = kernel(t);
  assert.throws(() => harness.adapter(hub, "gemini"), err => /no longer supported.*Antigravity/i.test(err.say ?? err.message));
  assert.throws(() => harness.add(hub, { v: 1, id: "gemini", name: "Gemini CLI", program: "gemini", speaks: "acp", start: ["--acp"] }, local),
    err => /no longer supported.*Antigravity/i.test(err.say ?? err.message));
  hub.tables.harness.put({ id: "gemini", version: "0.74.1", state: "new", use: 1, accounts: [], models: [] });
  const rows = harness.list(hub, { all: true });
  const row = rows.find(r => r.id === "gemini");
  assert.ok(row);
  assert.equal(row.state, "bad");
  assert.equal(row.use, false);
  assert.match(row.why, /no longer supported.*Antigravity/i);
  const checked = await harness.check(hub, "gemini");
  assert.equal(checked.state, "bad");
  assert.match(checked.why, /no longer supported.*Antigravity/i);
});
