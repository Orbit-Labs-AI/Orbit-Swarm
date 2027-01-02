// Opt-in integration test. Uses two authenticated, read-only Codex threads and synthetic data.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { hash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { codex } from "../../harness/codex.mjs";
import { connect } from "../../surface/client.mjs";
import { historyRequest } from "../../surface/history-client.mjs";
import { pair } from "../pair.mjs";

const data = value => value.data ?? value;
const resources = new AsyncDisposableStack();
async function ready(client, method, fields) {
  const end = Date.now() + 10000;
  do {
    const result = await historyRequest(client, method, fields);
    if (result.status !== "pending") return result;
    await delay(50);
  } while (Date.now() < end);
  throw Error("waiting for " + method);
}

async function openModel(actor, client, adapter, session_id) {
  const dir = mkdtempSync(join(tmpdir(), "orbit-model-"));
  resources.defer(() => rmSync(dir, { recursive: true, force: true }));
  const init = codex.start({ cwd: dir, trust: "look", model: process.env.ORBIT_LIVE_MODEL, effort: "low" },
    { instructions: [{ text: "Integration test. Answer using only the supplied data. Never use tools or files. Output only the requested single line." }] });
  const [command, ...args] = init.argv;
  const child = spawn(command, args, { cwd: dir, stdio: ["pipe", "pipe", "inherit"] });
  const done = new Promise(resolve => child.once("exit", resolve));
  resources.defer(async () => {
    child.stdin.end();
    const kill = setTimeout(() => child.kill("SIGKILL"), 3000);
    try { await done; } finally { clearTimeout(kill); }
  });
  const source = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let wire = init.wire;
  const send = lines => { for (const line of lines) child.stdin.write(line + "\n"); };
  async function receive(event) {
    const facts = [];
    const timer = setTimeout(() => child.kill("SIGKILL"), 120000);
    try {
      while (true) {
        const step = await source.next();
        if (step.done) throw Error("Codex disconnected awaiting " + event);
        const frame = codex.read(step.value, wire);
        wire = frame.wire;
        send(frame.lines ?? []);
        for (const fact of frame.facts) {
          if (fact.kind === "fault") throw Error("model error: " + fact.text);
          assert.notEqual(fact.kind, "step", "the test must not use tools");
          facts.push(fact);
        }
        if (facts.some(f => f.kind === event)) return facts;
      }
    } finally { clearTimeout(timer); }
  }
  send(init.lines);
  await receive("ready");
  const stream = hash("sha256", wire.talk, "hex");
  console.log(actor, "ready", stream.slice(0, 12));
  return {
    stream,
    async turn(prompt, task, after) {
      const context = task && await ready(client, "context", { session_id, task, stream, after });
      const text = context ? [prompt, context.text].join("\n\n") : prompt;
      const request = randomUUID(), digest = hash("sha256", text, "hex");
      const evidence = stage => ready(adapter, "input", { session_id, after: context.after, manifest: {
        request, actor, stage, items: context.items, digest, binding: { ...context.binding, stream }
      } });
      const frame = codex.write({ do: "say", text, ids: [] }, wire);
      wire = { ...frame.wire, history: [{ request, digest, size: text.length }] };
      if (context) await evidence("prepared");
      send(frame.lines);
      if (context) await evidence("sent");
      const facts = await receive("ended");
      assert.ok(facts.some(f => f.kind === "observed" && f.request === request), "missing exact user input echo");
      const observed = context && await evidence("observed");
      const output = facts.filter(f => f.kind === "said").at(-1)?.text.trim();
      assert.ok(output, "missing model answer");
      console.log(actor, "echo matched", context?.items.length ?? 0, "shared items", output);
      return { output, observed: observed?.entry.id, after: observed?.after, items: context?.items ?? [] };
    }
  };
}

try {
  const peers = await pair();
  resources.defer(() => peers.close());
  const hub = peers.a.client;
  await hub.do("set", { name: "dispatch", value: "false" });
  await hub.do("zone.move", { zone: "core", home: "spare" });
  const { session_id } = data(await hub.do("history.enable"));
  const task = data(await hub.do("task.add", { zone: "core", title: "Check a compatibility receipt" })).id;
  async function program(name, entrance) {
    const { door } = data(await entrance.client.do("program.add", { name, zone: ["core"], right: "work" }));
    assert.ok(door.startsWith(entrance.root + "/"));
    return resources.use(await connect({ door }));
  }
  const a = await program("fmtwriter", peers.a), b = await program("fmtreader", peers.laptop);
  const home = peers.b.client;
  async function submit(client, verb, args, refs = [], after) {
    if (after) await ready(home, "status", { session_id, after });
    const value = await ready(client, "submit", { session_id, once: randomUUID(), refs, after, command: { verb, args } });
    assert.equal(value.status, "confirmed", JSON.stringify(value));
    return value;
  }
  async function entry(receipt, kind, ref) {
    const { at } = await ready(home, "snapshot", { session_id, after: receipt.after, scope: { task, kind, ref } });
    const page = await ready(home, "list", { session_id, at });
    const item = page.rows.find(r => r.id === receipt.commit_id)?.entries[0];
    assert.ok(item, "missing " + kind);
    // The narrow page hides links to other objects. Resolve the exact ID in the owner's full view.
    return (await ready(home, "get", { session_id, ref: item.id, after: receipt.after })).entry;
  }
  await submit(a, "task.take", { id: task });
  const tester = await openModel("fmtreader", b, hub, session_id);
  assert.equal((await tester.turn("Respond exactly READY.")).output, "READY");
  const author = await openModel("fmtwriter", a, hub, session_id);
  assert.notEqual(author.stream, tester.stream);
  const nonce = randomBytes(10).toString("hex");
  const first = await author.turn("Output this exact new artifact label: artifact-v3-" + nonce);
  assert.equal(first.output, "artifact-v3-" + nonce);
  const published = await submit(a, "ask", { task, zone: "core", to: ["@fmtreader"], text: "Check " + first.output + "?" });
  const question = await entry(published, "message.sent", "message/" + published.result.id);
  const challenge = randomBytes(6).toString("hex");
  const checked = await tester.turn("Find fmtwriter's artifact label in the quoted records. Reply exactly CHECKED followed by one space, the label, one space, then " + challenge, task, published.after);
  assert.ok(checked.items.some(item => item.id === question.id && item.form === "full"));
  assert.equal(checked.output, "CHECKED " + first.output + " " + challenge);
  const response = await submit(b, "answer", { n: published.result.id, text: checked.output },
    [question.id, checked.observed], checked.after);
  const answer = await entry(response, "message.sent", "message/" + response.result.id);
  assert.ok(answer.links.some(link => link.kind === "replies_to" && link.target === question.id));
  const final = await author.turn("Find fmtreader's check. Output exactly ACCEPTED followed by one space then the last word of the check.", task, response.after);
  assert.equal(final.output, "ACCEPTED " + challenge);
  assert.ok(final.items.some(item => item.id === answer.id && item.form === "full"));
  const accepted = await submit(a, "history.publish", { task, text: final.output }, [answer.id, final.observed], final.after);
  const hand = await submit(a, "task.hand", { id: task, note: "Ready to verify" }, [accepted.result.id], accepted.after);
  const verify = await entry(hand, "task.verify", "task/" + task);
  const slice = await ready(home, "slice", { session_id, ref: verify.id, after: hand.after });
  for (const id of [question.id, answer.id, accepted.result.id, checked.observed, final.observed])
    assert.ok(slice.entries.some(e => e.id === id), "missing evidence " + id);
  assert.equal(slice.entries.filter(e => e.kind === "input.observed").length, 2);
  assert.equal(verify.data.state, "verify");
  console.log("PASS", { entries: slice.entries.length, echoes: 2, writer: "main", reader: "member", home: "spare", state: "verify" });
} finally { await resources.disposeAsync(); }
