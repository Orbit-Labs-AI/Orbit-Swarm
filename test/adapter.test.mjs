import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { codex } from "../harness/codex.mjs";
import { claude } from "../harness/claude.mjs";
import { pi } from "../harness/pi.mjs";
import { adapter as lookupAdapter } from "../harness/index.mjs";

const session = { cwd: "/work", folder: "/agent", model: "small", effort: "low", trust: "work" };
const stream = id => fs.readFileSync(new URL(`streams/${id}.jsonl`, import.meta.url), "utf8").trim().split("\n");

function driver(adapter, s = session, kit = {}) {
  const launch = adapter.start(s, kit), facts = [...(launch.facts ?? [])];
  let wire = JSON.parse(JSON.stringify(launch.wire));
  let odds = 0;
  const consume = part => {
    assert.ok(part);
    facts.push(...(part.facts ?? []));
    if (part.odd) odds += part.odd;
    wire = JSON.parse(JSON.stringify(part.wire));
    return (part.lines ?? []).map(JSON.parse);
  };
  return {
    launch,
    facts,
    odds: () => odds,
    of: kind => facts.filter(f => f.kind === kind),
    read: line => consume(adapter.read(typeof line === "string" ? line : JSON.stringify(line), wire)),
    write: act => consume(adapter.write(act, wire)),
    end: (code = 1) => {
      const r = adapter.end(code, wire);
      facts.push(...(r.facts ?? []));
      if (r.wire) wire = JSON.parse(JSON.stringify(r.wire));
      return r;
    },
    wire: () => wire
  };
}

test("H3 builtIn registry exposes codex, claude and pi with §3.4 capabilities", () => {
  assert.equal(lookupAdapter(null, "codex"), codex);
  assert.equal(lookupAdapter(null, "claude"), claude);
  assert.equal(lookupAdapter(null, "pi"), pi);
  assert.equal(codex.can.ask, false);
  assert.deepEqual(codex.can.keeps, ["look", "asks"]);
  assert.equal(claude.can.ask, true);
  assert.deepEqual(claude.can.keeps, ["look", "asks", "tools.deny"]);
  assert.equal(pi.can.ask, true);
  assert.deepEqual(pi.can.keeps, ["look", "tools.deny", "alone"]);
});

test("J5 K1: Codex acknowledges a steer, settles approval zero, counts cache once, flags odd lines and cuts open steps on crash", () => {
  const c = driver(codex), lines = stream("codex");
  assert.equal(c.wire().v, 1);
  assert.ok(c.launch.argv.includes("--disable") && c.launch.argv.includes("memories"));
  assert.equal(JSON.parse(c.launch.lines[0]).method, "initialize");
  const start = c.read(lines.shift()).find(m => m.method === "thread/start");
  assert.equal(start.params.sandbox, "workspace-write");
  c.read(lines.shift());
  assert.equal(c.of("ready")[0].talk, "thread");
  const turnStart = c.write({ do: "say", ids: [1], text: "[#1] hello" })[0];
  assert.equal(turnStart.method, "turn/start");
  assert.deepEqual(turnStart.params.sandboxPolicy, { type: "workspaceWrite", networkAccess: true });

  for (const line of lines) {
    c.read(line);
    if (line.includes("requestApproval")) {
      assert.equal(c.of("asks")[0].id, "0");
      assert.equal(c.of("asks")[0].tool, "shell");
      assert.equal(c.write({ do: "say", ids: [2], text: "[#2] hello", cut: true })[0].params.expectedTurnId, "t");
      assert.deepEqual(c.write({ do: "answer", id: "0", choice: "once" })[0], { id: 0, result: { decision: "accept" } });
    }
  }
  assert.deepEqual(c.of("heard").flatMap(f => f.ids), [1, 2]);
  assert.equal(c.of("asked")[0].id, "0");
  assert.equal(c.of("step")[0].text, "touch file");
  assert.equal(c.of("stepped")[0].ok, true);
  assert.equal(c.of("ended")[0].how, "done");

  const total = lines.map(JSON.parse).findLast(m => m.params?.tokenUsage).params.tokenUsage.total;
  const sum = key => c.of("used").reduce((n, u) => n + u[key], 0);
  assert.deepEqual([sum("input") + sum("read"), sum("read"), sum("write"), sum("output")],
    [total.inputTokens, total.cachedInputTokens, total.cacheWriteInputTokens, total.outputTokens]);
  assert.equal(c.of("used")[0].cost, null);
  assert.equal(c.of("used")[0].n, 1);
  assert.equal(c.of("context").at(-1).used, 16);
  assert.equal(c.of("limit")[0].used, 0.5);

  // Repeated total and startup warning are ignored; unrecognized method increments odd counter.
  c.read({ method: "thread/tokenUsage/updated", params: { tokenUsage: { total } } });
  assert.equal(sum("output"), total.outputTokens);
  assert.deepEqual(c.read({ method: "warning", params: { threadId: "t", message: "hooks.json unreadable" } }), []);
  assert.deepEqual(c.read({ method: "item/reasoning/summaryPartAdded", params: { threadId: "t", summaryIndex: 1 } }), []);
  assert.equal(c.odds(), 0);
  assert.deepEqual(c.read({ method: "future/version" }), []);
  assert.equal(c.odds(), 1);

  // External provenance (web/mcp) and crash cutting open step.
  c.read({ method: "item/started", params: { item: { type: "mcpToolCall", id: "m1", server: "docs", tool: "search" } } });
  assert.equal(c.of("step").at(-1).from, "server:docs");
  c.end(137);
  assert.deepEqual(c.of("stepped").at(-1), { kind: "stepped", id: "m1", ok: null, ms: null, sum: null, cut: true });
});

test("J5: Codex resumes without charging old tokens, emits fault+ended(fault) on auth/limit, and disables inner sandbox when walled", () => {
  const c = driver(codex, { ...session, trust: "look", talk: "thread" });
  assert.equal(c.read(stream("codex")[0]).at(-1).method, "thread/resume");
  c.read(stream("codex")[1]);
  c.read({ method: "thread/tokenUsage/updated", params: { tokenUsage: { total: { totalTokens: 50 }, last: { inputTokens: 49 } } } });
  assert.equal(c.of("used").length, 0);
  assert.deepEqual(c.write({ do: "say", text: "hi" })[0].params.sandboxPolicy, { type: "readOnly" });
  c.read({ method: "turn/completed", params: { turn: { status: "failed", error: { codexErrorInfo: "unauthorized", message: "401" } } } });
  assert.equal(c.of("fault")[0].class, "login");
  assert.equal(c.of("ended")[0].how, "fault");

  c.read({ method: "turn/completed", params: { turn: { status: "failed", error: { codexErrorInfo: "contextWindowExceeded", message: "too long" } } } });
  assert.equal(c.of("ended")[1].how, "length");

  const walled = driver(codex, { ...session, trust: "work", walled: true, talk: "thread" });
  assert.equal(walled.read(stream("codex")[0]).at(-1).params.sandbox, "danger-full-access");
  walled.read(stream("codex")[1]);
  assert.deepEqual(walled.write({ do: "say", text: "hi" })[0].params.sandboxPolicy, { type: "dangerFullAccess" });
});

test("J5: Claude recorded rate refusal emits fault(allowance)+ended(fault), never done, and preserves S38/swarm flags", () => {
  const c = driver(claude, { ...session, fresh: "talk-1", home: false });
  assert.equal(c.wire().v, 1);
  assert.equal(c.launch.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
  assert.ok(c.launch.argv.includes("--strict-mcp-config"));
  assert.ok(c.launch.argv.includes("Bash(swarm *)"));
  c.read({ type: "control_response", response: { request_id: "init", subtype: "success", response: { claude_code_version: "2.1.358" } } });
  c.write({ do: "say", ids: [1], text: "[#1] hi" });
  stream("claude").forEach(c.read);
  assert.equal(c.of("ready").length, 1);
  assert.equal(c.of("ready")[0].version, "2.1.358");
  assert.equal(c.of("heard")[0].ids[0], 1);
  assert.equal(c.of("fault")[0].class, "allowance");
  assert.equal(c.of("fault")[0].code, "usage_limit_reached");
  assert.equal(c.of("fault")[0].until, 500000);
  assert.equal(c.of("ended")[0].how, "fault");
});

test("K1: Claude deduplicates split answers, reconciles cumulative totals across resume and mid-turn crash", () => {
  const c = driver(claude, { ...session, fresh: "t1" });
  const usage = { input_tokens: 3, cache_read_input_tokens: 15, cache_creation_input_tokens: 2, output_tokens: 1 };
  const assistant = (id, ...content) => c.read({ type: "assistant", message: { id, model: "small", usage, content } });
  const result = (uuid, mult, cost) => ({
    type: "result",
    subtype: "success",
    uuid,
    num_turns: 1,
    modelUsage: {
      small: {
        inputTokens: 3 * mult,
        cacheReadInputTokens: 15 * mult,
        cacheCreationInputTokens: 2 * mult,
        outputTokens: 5 * mult,
        costUSD: cost
      }
    }
  });

  assistant("a", { type: "text", text: "hello" });
  assistant("a", { type: "tool_use", name: "WebFetch", id: "run", input: { url: "https://docs.example.org/guide" } });
  assert.equal(c.of("step")[0].from, "web:docs.example.org");
  c.read({ type: "control_request", request_id: "req", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "pwd" } } });
  assert.equal(c.of("asks")[0].tool, "Bash");
  c.read({ type: "control_request", request_id: "file", request: { subtype: "can_use_tool", tool_name: "Write", input: { file_path: "/work/a.md", content: "" } } });
  assert.equal(c.of("asks")[1].detail, '{"file_path":"/work/a.md","content":""}', "the hub keeps the fields of a tool as text");
  const answer = c.write({ do: "answer", id: "req", choice: "once" })[0];
  assert.equal(answer.response.response.updatedInput.command, "pwd");
  c.read({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "run", content: "ok" }] } });
  assert.ok(c.of("stepped")[0].sum);
  c.read(result("r1", 1, 0.25));
  assistant("b", { type: "text", text: "done" });
  c.read(result("r2", 2, 1.0));
  assert.deepEqual(
    c.of("used").map(u => [u.id, u.input, u.read, u.write, u.output, u.cost]),
    [["r1:small", 3, 15, 2, 5, 0.25], ["r2:small", 3, 15, 2, 5, 0.75]]
  );

  // Mid-turn crash: end() books partial input/cache with output=null and cuts open step.
  assistant("crashed", { type: "tool_use", name: "Bash", id: "cut1", input: { command: "sleep 9" } });
  c.end(137);
  const partialBooked = c.of("used").at(-1);
  assert.deepEqual([partialBooked.input, partialBooked.read, partialBooked.write, partialBooked.output, partialBooked.cost], [3, 15, 2, null, null]);
  assert.equal(c.of("stepped").at(-1).cut, true);

  // Resumed shift carries wire.totals + wire.partialBooked; cumulative total includes crashed turn + new turn -> no double count!
  const resumed = driver(claude, { ...session, talk: "t1", wire: c.wire() });
  resumed.read(result("r3", 4, 2.0));
  const u3 = resumed.of("used")[0];
  // Total went from 2x to 4x (+6 input), minus 3 already booked in partial -> net +3 input!
  assert.deepEqual([u3.input, u3.read, u3.write, u3.output, u3.cost], [3, 15, 2, 10, 1.0]);

  // Uncertain reconciliation (subsequent total did NOT include the crashed partial -> delta would be negative) marks unknown (null).
  const uncertain = driver(claude, { ...session, talk: "t1", wire: c.wire() });
  uncertain.read({
    type: "result", subtype: "success", uuid: "r4",
    modelUsage: { small: { inputTokens: 7, cacheReadInputTokens: 35, cacheCreationInputTokens: 5, outputTokens: 12, costUSD: 1.1 } }
  });
  // raw delta input = 7 - 6 = 1, minus partialBooked 3 = -2 -> null (unknown)!
  assert.equal(uncertain.of("used")[0].input, null);
  assert.equal(uncertain.of("used")[0].output, 2);

  // Unknown line type increments odd counter.
  assert.deepEqual(c.read({ type: "future_event" }), []);
  assert.equal(c.odds(), 1);
});

test("K1: Claude reconciles first-turn crash without prior baseline and differences conversation total_cost_usd when unambiguous", () => {
  // First turn crashes before any result, then resumes with cumulative totals and total_cost_usd only.
  const first = driver(claude, { ...session, fresh: "t-first" });
  first.read({ type: "assistant", message: { id: "a1", model: "small", content: [], usage: { input_tokens: 3, cache_read_input_tokens: 15, cache_creation_input_tokens: 2, output_tokens: 1 } } });
  first.end(137);
  const resumed = driver(claude, { ...session, talk: "t-first", wire: first.wire() });
  resumed.read({
    type: "result", subtype: "success", uuid: "r1", total_cost_usd: 1.0,
    modelUsage: { small: { inputTokens: 6, cacheReadInputTokens: 30, cacheCreationInputTokens: 4, outputTokens: 9 } }
  });
  const usedAll = [...first.of("used"), ...resumed.of("used")];
  assert.deepEqual(["input", "read", "write"].map(k => usedAll.reduce((s, u) => s + u[k], 0)), [6, 30, 4]);
  assert.equal(resumed.of("used")[0].cost, 1.0);

  // Subsequent turn with total_cost_usd only differences against prior conversation total.
  resumed.read({
    type: "result", subtype: "success", uuid: "r2", total_cost_usd: 1.75,
    modelUsage: { small: { inputTokens: 10, cacheReadInputTokens: 40, cacheCreationInputTokens: 4, outputTokens: 15 } }
  });
  assert.equal(resumed.of("used")[1].cost, 0.75);

  // Multi-model result with only total_cost_usd leaves both costs null (ambiguous).
  const multi = driver(claude, { ...session, fresh: "t-multi" });
  multi.read({
    type: "result", subtype: "success", uuid: "rm1", total_cost_usd: 2.0,
    modelUsage: {
      small: { inputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 2 },
      big: { inputTokens: 7, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 3 }
    }
  });
  assert.deepEqual(multi.of("used").map(u => u.cost), [null, null]);
});

test("J5 K1: Pi preserves cache buckets, provenance, waits for agent_settled, never mutates global settings, and reports faults", () => {
  const c = driver(pi, { ...session, model: "p/fast", account: "p", piHome: "/isolated/pi-home" });
  assert.equal(c.wire().v, 1);
  assert.ok(c.launch.argv.includes("--agent-dir") && c.launch.argv.includes("/isolated/pi-home"));
  c.read({ type: "response", success: true, command: "get_state", data: { sessionId: "one", model: { id: "fast", provider: "p" } } });
  assert.equal(c.of("ready")[0].talk, "one");
  assert.equal(c.write({ do: "say", ids: [1], text: "[#1] hi", cut: true })[0].streamingBehavior, "steer");
  // Global-mutating live set is refused (returns undefined -> shift change required).
  assert.equal(pi.write({ do: "set", effort: "high" }, c.wire()), undefined);

  for (const line of stream("pi")) {
    c.read(line);
    if (JSON.parse(line).type === "agent_end") assert.equal(c.of("ended").length, 0);
  }
  assert.equal(c.of("heard")[0].ids[0], 1);
  assert.deepEqual(c.of("used").map(u => [u.input, u.read, u.write, u.output, u.cost, u.n]),
    [[5, 6, 1, 2, 0.001, 1], [5, 6, 1, 2, 0.001, 1]]);
  assert.equal(c.of("step")[1].from, "server:docs");
  assert.ok(c.of("stepped")[0].sum);
  assert.equal(c.of("limit")[0].window, "5h");
  assert.equal(c.of("limit")[0].used, 0.25);
  assert.equal(c.of("context").at(-1).window, 1000);
  assert.deepEqual(c.of("ended").map(f => f.how), ["done"]);
  assert.equal(c.write({ do: "stop" })[0].type, "abort");

  // Error turn emits fault + ended(fault) at agent_settled.
  c.read({ type: "message_end", message: { role: "assistant", provider: "p", model: "fast", stopReason: "error", errorMessage: "401 unauthorized" } });
  c.read({ type: "agent_settled", aborted: false });
  assert.equal(c.of("fault")[0].class, "login");
  assert.equal(c.of("ended").at(-1).how, "fault");

  assert.deepEqual(c.read({ type: "future_pi_event" }), []);
  assert.equal(c.odds(), 1);
});

test("H10/H3 claude.question and pi.question construct strictly tool-free commands and parse answers", () => {
  const cq = claude.question({ model: "claude-haiku-5-5", system: "Judge", input: "payload" });
  assert.equal(cq.argv[cq.argv.indexOf("--tools") + 1], "");
  assert.equal(cq.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
  const cParsed = cq.read(JSON.stringify({
    result: "SAFE",
    uuid: "u1",
    num_turns: 1,
    modelUsage: { "claude-haiku-5-5": { inputTokens: 12, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 2, costUSD: 0.0002 } }
  }), "", 0);
  assert.equal(cParsed.text, "SAFE");
  assert.equal(cParsed.used.output, 2);

  const pq = pi.question({ model: "p/fast", system: "Judge", input: "payload" });
  assert.ok(pq.argv.includes("--no-tools") && pq.argv.includes("--no-mcp") && pq.argv.includes("--no-session"));
  assert.ok(!pq.argv.includes("--no-extensions"), "default home=true keeps pi-models extensions available for ask()");
  const pqNoHome = pi.question({ model: "p/fast", system: "Judge", input: "payload", home: false });
  assert.ok(pqNoHome.argv.includes("--no-extensions"), "home=false disables extensions");
  const pParsed = pq.read(
    JSON.stringify({ type: "message_end", message: { role: "assistant", provider: "p", model: "fast", stopReason: "stop", content: [{ type: "text", text: "SAFE" }], usage: { input: 9, cacheRead: 1, cacheWrite: 0, output: 1, cost: { total: 0.0001 } } } }) + "\n",
    "",
    0
  );
  assert.equal(pParsed.text, "SAFE");
  assert.equal(pParsed.used.input, 9);
});

test("E5/H3 record, talks and spoken read incremental byte slices for codex, claude and pi", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-rec-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Codex rollout file
  const codexFile = path.join(dir, "rollout-2026-talk-c1.jsonl");
  fs.writeFileSync(codexFile, [
    JSON.stringify({ type: "session_meta", payload: { id: "talk-c1", cwd: "/proj" } }),
    JSON.stringify({ type: "response_item", timestamp: "2026-12-31T00:00:00Z", payload: { type: "message", role: "user", content: [{ type: "text", text: "hello codex" }] } }),
    JSON.stringify({ type: "response_item", timestamp: "2026-12-31T00:00:01Z", payload: { type: "message", role: "assistant", content: [{ type: "text", text: "hi human" }] } }),
    "damaged-line"
  ].join("\n") + "\n");
  const cRec = codex.record("talk-c1", 0, { dir });
  assert.equal(cRec.facts[0].text, "hi human");
  assert.equal(codex.record("talk-c1", cRec.next, { dir }).facts.length, 0);
  const cTalks = await codex.talks({ dir });
  assert.equal(cTalks[0].id, "talk-c1");
  const cSpoken = [];
  for await (const row of codex.spoken("talk-c1", { dir })) cSpoken.push(row);
  assert.deepEqual(cSpoken.map(r => [r.who, r.text]), [["person", "hello codex"], ["agent", "hi human"]]);

  // Claude project file
  const claudeProj = path.join(dir, "proj-a");
  fs.mkdirSync(claudeProj);
  fs.writeFileSync(path.join(claudeProj, "talk-cl1.jsonl"), [
    JSON.stringify({ type: "user", cwd: "/proj", timestamp: "2026-12-31T00:00:00Z", message: { role: "user", content: "hello claude" } }),
    JSON.stringify({ type: "assistant", timestamp: "2026-12-31T00:00:01Z", message: { id: "m1", model: "claude-haiku-5-5", role: "assistant", content: [{ type: "text", text: "hi from claude" }], usage: { input_tokens: 4, cache_read_input_tokens: 10, cache_creation_input_tokens: 0, output_tokens: 3 } } })
  ].join("\n") + "\n");
  const clRec = claude.record("talk-cl1", 0, { dir });
  assert.equal(clRec.facts.find(f => f.kind === "said").text, "hi from claude");
  assert.equal(clRec.facts.find(f => f.kind === "used").read, 10);
  assert.equal((await claude.talks({ dir }))[0].id, "talk-cl1");

  // Pi session file
  const piSub = path.join(dir, "pi-sessions");
  fs.mkdirSync(piSub);
  fs.writeFileSync(path.join(piSub, "2026_talk-p1.jsonl"), [
    JSON.stringify({ type: "session", id: "talk-p1", cwd: "/proj" }),
    JSON.stringify({ type: "message", timestamp: "2026-12-31T00:00:00Z", message: { role: "user", content: [{ type: "text", text: "hello pi" }] } }),
    JSON.stringify({ type: "message", timestamp: "2026-12-31T00:00:01Z", message: { role: "assistant", provider: "p", model: "fast", content: [{ type: "text", text: "hi from pi" }], usage: { input: 2, cacheRead: 8, cacheWrite: 1, output: 4, cost: { total: 0.002 } } } })
  ].join("\n") + "\n");
  const pRec = pi.record("talk-p1", 0, { dir: piSub });
  assert.equal(pRec.facts.find(f => f.kind === "said").text, "hi from pi");
  assert.equal(pRec.facts.find(f => f.kind === "used").cost, 0.002);
  assert.equal((await pi.talks({ dir: piSub }))[0].id, "talk-p1");
});

test("J5 H11: DeepSeek Harness recorded ACP stream negotiates reasoning_effort and surfaces missing key as fault+ended(fault)", () => {
  const dsh = lookupAdapter(null, "dsh");
  const c = driver(dsh, { ...session, model: undefined, effort: "low" });
  const raw = stream("dsh");
  const open = c.read(raw[0]);
  assert.equal(open[0].method, "session/new");
  const setEffort = c.read(raw[1]);
  assert.equal(setEffort[0].method, "session/set_config_option");
  assert.deepEqual(setEffort[0].params, { sessionId: "28ff7811-14f0-4561-9d03-278bb2eada23", configId: "reasoning_effort", value: "low" });
  c.read(raw[2]);
  assert.equal(c.of("ready").length, 1);
  assert.equal(c.of("ready")[0].talk, "28ff7811-14f0-4561-9d03-278bb2eada23");
  const prompt = c.write({ do: "say", ids: [1], text: "[#1] hi" });
  assert.equal(prompt[0].method, "session/prompt");
  c.read(raw[3]);
  assert.equal(c.of("fault").length, 1);
  assert.match(c.of("fault")[0].text, /no API key/i);
  assert.equal(c.of("ended")[0].how, "fault");
});

test("K1 seeded random test: Claude cumulative deltas and Codex cache subtraction match plain reference with zero negatives", () => {
  let seed = 0x5eed1234;
  const rand = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };

  // Claude cumulative turns + random resets
  let c = driver(claude, { ...session, fresh: "fuzz-c" });
  let refIn = 0, refRead = 0, refOut = 0, curIn = 0, curRead = 0, curOut = 0;
  for (let i = 0; i < 60; i++) {
    if (rand(8) === 0) { curIn = 0; curRead = 0; curOut = 0; }
    const dIn = rand(500) + 1, dRead = rand(2000), dOut = rand(200) + 1;
    curIn += dIn; curRead += dRead; curOut += dOut;
    refIn += dIn; refRead += dRead; refOut += dOut;
    c.read({
      type: "result", subtype: "success", uuid: "u" + i,
      modelUsage: { small: { inputTokens: curIn, cacheReadInputTokens: curRead, cacheCreationInputTokens: 0, outputTokens: curOut, costUSD: (curIn + curOut) * 0.0001 } }
    });
  }
  const booked = c.of("used");
  for (const u of booked) {
    assert.ok(u.input >= 0 && u.read >= 0 && u.output >= 0 && u.cost >= 0);
  }
  assert.equal(booked.reduce((s, u) => s + u.input, 0), refIn);
  assert.equal(booked.reduce((s, u) => s + u.read, 0), refRead);
  assert.equal(booked.reduce((s, u) => s + u.output, 0), refOut);

  // Codex cache subtraction across random active and idle updates
  const x = driver(codex, { ...session, talk: "fuzz-x" });
  x.read({ id: 1, result: { userAgent: "orbit-swarm/0.180.0" } });
  x.read({ id: 101, result: { thread: { id: "fuzz-x" }, model: "small" } });
  x.read({ method: "turn/started", params: { turn: { id: "t1" } } });
  let xTotal = 0, xRefIn = 0, xRefRead = 0, xRefOut = 0;
  for (let i = 0; i < 60; i++) {
    const uncached = rand(400), cached = rand(1000), out = rand(150) + 1;
    const totalIn = uncached + cached;
    xTotal += totalIn + out;
    xRefIn += uncached; xRefRead += cached; xRefOut += out;
    x.read({
      method: "thread/tokenUsage/updated",
      params: { tokenUsage: { total: { totalTokens: xTotal }, last: { inputTokens: totalIn, cachedInputTokens: cached, cacheWriteInputTokens: 0, outputTokens: out, totalTokens: totalIn + out }, modelContextWindow: 100000 } }
    });
  }
  const xUsed = x.of("used");
  assert.equal(xUsed.reduce((s, u) => s + u.input, 0), xRefIn);
  assert.equal(xUsed.reduce((s, u) => s + u.read, 0), xRefRead);
  assert.equal(xUsed.reduce((s, u) => s + u.output, 0), xRefOut);
  x.read({ method: "thread/tokenUsage/updated", params: { tokenUsage: { total: { totalTokens: xTotal + 50 }, last: { inputTokens: 40, cachedInputTokens: 10, outputTokens: 10, totalTokens: 50 }, modelContextWindow: 100000 } } });
  assert.equal(x.of("used").at(-1).write, 0);
});

test("inferFamily matches provider-prefixed and newer models for different-family separation", async () => {
  const { inferFamily } = await import("../harness/index.mjs");
  assert.equal(inferFamily("gpt-5.6-luna"), "gpt");
  assert.equal(inferFamily("provider-a/DeepSeek-Flash"), "deepseek");
  assert.equal(inferFamily("provider-b/deepseek-flash"), "deepseek");
  assert.equal(inferFamily("provider-c/gemini-3.5-flash-lite"), "gemini");
  assert.equal(inferFamily("provider-d/claude-haiku-5-5"), "claude");
});

test("codex ignores child subagent thread notifications so turn/interrupt targets the parent turn", () => {
  const x = driver(codex, { ...session, talk: "parent-thread" });
  x.read({ id: 1, result: { userAgent: "orbit-swarm/0.180.0" } });
  x.read({ id: 101, result: { thread: { id: "parent-thread" }, model: "gpt-5.6-luna" } });
  x.read({ method: "turn/started", params: { threadId: "parent-thread", turn: { id: "parent-turn" } } });
  x.read({ method: "turn/started", params: { threadId: "child-thread", turn: { id: "child-turn" } } });
  x.read({ method: "item/completed", params: { threadId: "child-thread", item: { type: "agentMessage", text: "child reply" } } });
  x.read({ method: "turn/completed", params: { threadId: "child-thread", turn: { id: "child-turn", status: "completed" } } });
  assert.equal(x.wire().turn, "parent-turn");
  assert.equal(x.of("said").length, 0);
  assert.equal(x.of("ended").length, 0);
  const stop = x.write({ do: "stop" });
  assert.equal(stop.length, 1);
  assert.deepEqual(stop[0].params, { threadId: "parent-thread", turnId: "parent-turn" });
});

test("wire fault classifies refused commands and unclassified script errors as program, not provider overloaded", async () => {
  const { fault } = await import("../harness/wire.mjs");
  const refused = fault({ code: -32603, message: 'Command failed: swarm task pass req-t3-p1 {"error":"usage","status":400,"say":"Cite a run or line"}' });
  assert.equal(refused.class, "program");
  const hinted = fault({ code: -32603, message: "play error", data: { class: "program" } });
  assert.equal(hinted.class, "program");
  const busy = fault({ code: -32603, message: "429 too many requests: provider overloaded" });
  assert.equal(busy.class, "busy");
});

test("claude recognizes 2.1 system subtypes with zero odd lines and emits stopped on interrupted result", () => {
  const x = driver(claude, { ...session, model: "claude-haiku-5-5" });
  x.read({ type: "system", subtype: "init", session_id: "sess-21", model: "claude-haiku-5-5" });
  for (const subtype of ["hook_started", "hook_progress", "hook_response", "task_started", "task_progress", "task_notification", "files_persisted", "api_retry", "thinking_tokens", "elicitation_complete", "local_command_output"]) {
    x.read({ type: "system", subtype });
  }
  assert.equal(x.odds(), 0);
  x.write({ do: "say", text: "hi" });
  const stop = x.write({ do: "stop" });
  assert.equal(stop.length, 1);
  assert.equal(stop[0].request.subtype, "interrupt");
  for (const type of ["tool_progress", "tool_use_summary", "auth_status", "prompt_suggestion", "stream_event"]) {
    x.read({ type, tool_name: "Bash", elapsed_time_seconds: 30, heartbeat: true });
  }
  assert.equal(x.odds(), 0);
  x.read({ type: "result", subtype: "error_during_execution", is_error: true, result: "interrupted" });
  assert.deepEqual(x.of("ended").at(-1), { kind: "ended", how: "stopped", text: "interrupted" });
});

test("harness/ask applies configEnv for row.dir and respects row.path", async () => {
  const { ask } = await import("../harness/ask.mjs");
  const seen = [];
  const fakeHub = {
    tables: {
      harness: {
        get: id => id === "claude" ? { id: "claude", path: "/custom/bin/claude", dir: "/tmp/claude-acc2" } : null
      }
    }
  };
  const res = await ask(fakeHub, {
    harness: "claude",
    model: "claude-haiku-5-5",
    input: "hello",
    baseEnv: { PATH: "/usr/bin" },
    run: async ({ argv, env }) => {
      seen.push({ argv, dir: env.CLAUDE_CONFIG_DIR });
      return { code: 0, out: JSON.stringify({ type: "result", result: "ok" }), err: "" };
    }
  });
  assert.equal(res.text, "ok");
  assert.equal(seen[0].argv[0], "/custom/bin/claude");
  assert.equal(seen[0].dir, "/tmp/claude-acc2");
});
