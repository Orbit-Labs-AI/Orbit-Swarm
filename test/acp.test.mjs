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
