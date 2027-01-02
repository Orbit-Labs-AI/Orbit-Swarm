import assert from "node:assert/strict";
import { test } from "node:test";
import { hash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { kernel, next, root } from "../kernel.mjs";
import { local } from "../../core/rights.mjs";
import { stop } from "../../host/process.mjs";
import { choices, offersFor, workClaim } from "../../modules/dispatch/choice.mjs";
import { pair } from "../pair.mjs";
import { connect } from "../../surface/client.mjs";
import { historyRequest } from "../../surface/history-client.mjs";
import { dispatchProgram } from "../../surface/program.mjs";

const data = x => x?.data ?? x;
const entries = page => page.rows.flatMap(row => row.entries);

for (const person of ["alice", "user"]) test(person + " can offer two enrolled devices for the same board", async t => {
  const home = kernel(t);
  home.live.play = true;
  await home.start();
  const write = async (verb, args = {}, who = local) => data(await home.do(verb, { args }, who));
  await write("zone.open", { id: "docs", title: "Docs" });
  const { session_id } = await write("history.enable");
  await write("public.on", { url: "tls://127.0.0.1:0", bind: "127.0.0.1", port: 0 });
  t.after(() => home.live.closePublic?.());
  for (const name of ["first", "second"]) {
    const self = person !== "user" && name === "second";
    const issuer = self ? { name: person, person, proof: "device", end: person + ".first", trust: "member" } : local;
    const { code } = await write("member.invite", person === "user" || self
      ? { name: person } : { name: person, zone: ["docs"] }, issuer);
    const folder = join(root, person + "-" + name);
    await dispatchProgram(["join", code, "--name", name, "--store", "file"], { root: folder });
    const device = kernel(t, join(folder, "state", "board.db"));
    device.live.play = true;
    // Only the hardware and Play model offers are synthetic.
    await device.modules.resource.report(device, { cores: 8, cpu: 0, memory: 16, free: 12,
      disk: 80, totalDisk: 100, has: ["clean"] }, []);
    device.tables.harness.put({ id: "play", version: "1", state: "good", good: { version: "1" }, use: 1,
      accounts: ["play"], models: [{ id: "play", family: "play", account: "play" }] });
    device.modules.dispatch.start(device);
    t.after(() => device.modules.node.stop(device));
    await device.modules.node.start(device);
    assert.ok(device.live.memberClient.online, device.live.memberClient.error?.message);
    assert.equal(device.tables.node_line.get(1).state, "open");
    const info = await device.live.memberClient.request("read", { read: "history.status" });
    assert.equal(info.session_id, session_id);
    assert.equal(device.tables.history_control.count(), 0);
  }
  const { id } = await write("task.add", { title: "Read", zone: "docs" });
  const task = home.tables.task.get(id);
  const request = { ...workClaim(home, task), person };
  for (const offers of [offersFor(home, request), choices(home, task, request)]) {
    const ids = offers.filter(r => r.harness === "play" && !r.away && !r.denied).map(r => r.machine).sort();
    assert.deepEqual(ids, [person + ".first", person + ".second"]);
  }
});

test("a managed ACP shift gets current context and only acknowledged deltas on its next input", { timeout: 12000 }, async t => {
  let hub;
  t.after(async () => {
    const shifts = hub.live.shifts;
    shifts?.detach();
    for (const row of hub.store.all("SELECT * FROM shift WHERE ended IS NULL AND pid IS NOT NULL"))
      await stop(shifts.folder(row), row);
  });
  hub = kernel(t);
  hub.live.play = true;
  hub.live.writerHome = join(root, "local");
  delete hub.hand;
  await hub.start();
  await hub.do("zone.open", { args: { id: "core", title: "Core" } });
  const task = data(await hub.do("task.add", { args: { zone: "core", title: "Check format" } })).id;
  await hub.do("history.enable");
  const publish = text => hub.do("history.publish", { args: { task, text } });
  const initial = data(await publish("format-one"));
  const name = "agent-history";
  const ready = () => next(hub, "session.idle", "session/" + name);
  const idle = ready();
  await hub.do("agent.start", { args: { name, task, text: "Check", harness: "play" } });
  await idle;
  const read = () => entries(hub.read("history.list", { at: hub.read("history.snapshot").at }));
  const observed = () => read().filter(e => e.kind === "input.observed");
  assert.ok(observed().some(e => e.links.some(l => l.target === initial.id)), JSON.stringify(read()));
  const other = data(await publish("format-two"));
  const second = ready();
  await hub.do("agent.go", { words: [name], options: { say: "Next check" } });
  await second;
  const seen = observed();
  assert.equal(seen.length, 2);
  assert.ok(seen[1].links.some(l => l.target === other.id));
  assert.ok(!seen[1].links.some(l => l.target === initial.id));
  assert.equal(read().filter(e => e.kind === "input.sent").length, 2);
  assert.equal(read().filter(e => e.kind === "execution.tool").length, 2);
  const prompts = readFileSync(join(root, "agents", name, "play.jsonl"), "utf8").trim()
    .split("\n").map(line => JSON.parse(line)).filter(r => r.who === "person");
  assert.match(prompts[0].text, /format-one/);
  assert.match(prompts[1].text, /format-two/);
  assert.doesNotMatch(prompts[1].text, /format-one/);
  assert.doesNotMatch(JSON.stringify(read()), /Next check|brief\.md/);
});

test("authorized context, causal evidence, fixed versions, stale conditions and isolated zones", async t => {
  const { a, b, close } = await pair();
  t.after(close);
  await a.client.do("set", { name: "dispatch", value: "false" });
  await a.client.do("zone.open", { id: "second", title: "Second" });
  await b.visible("second");
  const { session_id } = data(await a.client.do("history.enable"));
  async function program(name, zone) {
    const { door } = data(await a.client.do("program.add", { name, zone: [zone], right: "work" }));
    return connect({ door });
  }
  using author = await program("authorp", "core");
  using tester = await program("testerp", "core");
  using outsider = await program("elsewhere", "second");
  const call = (client, method, args) => historyRequest(client, method, { session_id, ...args });
  const task = data(await author.do("task.add", { zone: "core", title: "Verify format" })).id;
  await author.do("task.take", { id: task });
  const start = await call(tester, "snapshot", { scope: { task } });
  const command = { verb: "history.publish", args: { task, text: "New format ABC" } };
  const pub = await call(author, "submit", { command, once: "v1", preconditions: { task, round: 1 } });
  assert.equal(pub.status, "confirmed", JSON.stringify(pub));
  assert.equal((await author.read("history.receipt", { key: "v1" })).commit_id, pub.commit_id);
  assert.equal((await tester.read("history.receipt", { key: "v1" })).status, "pending");
  const before = await call(tester, "context", { task, after: pub.after });
  assert.match(before.text, /New format ABC/);
  assert.equal(before.bytes, Buffer.byteLength(before.text));
  const context = stream => call(tester, "context", { task, stream });
  const selected = await context("native-a");
  const evidence = (stage, update = {}, client = a.client) => call(client, "input", { manifest: {
    actor: "testerp", request: "turn-1", binding: selected.binding, items: selected.items,
    digest: hash("sha256", selected.text, "hex"), stage, ...update
  } });
  await assert.rejects(evidence("prepared", {}, tester));
  await assert.rejects(evidence("sent"), /prepared/);
  await evidence("prepared");
  await evidence("sent");
  await evidence("unknown");
  assert.match((await context("native-a")).text, /New format ABC/);
  await assert.rejects(evidence("observed", { digest: "e".repeat(64) }));
  await assert.rejects(evidence("observed", { binding: { ...selected.binding, stream: "native-b" } }));
  const input = await evidence("observed");
  assert.equal(input.status, "confirmed");
  assert.equal((await evidence("observed")).entry.id, input.entry.id);
  assert.doesNotMatch((await context("native-a")).text, /New format ABC/);
  assert.match((await context("native-b")).text, /New format ABC/);
  await assert.rejects(call(author, "get", { ref: input.entry.id }));
  assert.ok((await call(tester, "slice", { ref: input.entry.id })).entries.some(e => e.id === pub.result.id));
  const hidden = await call(outsider, "snapshot");
  assert.ok(!hidden.objects.some(r => r.ref === "task/" + task));
  await assert.rejects(call(outsider, "get", { ref: pub.result.id }));
  const check = await call(tester, "submit", { command: { verb: "history.publish", args: { task, text: "Checked ABC" } },
    once: "verify", refs: [pub.result.id], after: pub.after });
  assert.equal(check.status, "confirmed", JSON.stringify(check));
  const slice = await call(author, "slice", { ref: check.result.id });
  assert.deepEqual(slice.entries.map(e => e.id), [pub.result.id, check.result.id]);
  const delta = await call(tester, "changes", { cursor: start.cursor, limit: 1 });
  assert.equal(delta.rows.length, 1);
  assert.ok(delta.more);
  const next = await call(tester, "changes", { cursor: delta.cursor });
  assert.equal(entries(next).filter(e => e.id === check.result.id).length, 1);
  const response = await call(author, "submit", { command, once: "late", preconditions: { task, round: 50 } });
  assert.equal(response.status, "conflict");
  for (const [key, value] of [["slot", ""], ["epoch", false], ["round", null], ["state", 0]]) {
    const bad = await call(author, "submit", { command, once: "bad-" + key, preconditions: { task, [key]: value } });
    assert.equal(bad.status, "rejected");
  }
  assert.equal((await call(author, "context", { task, after: ["missing"] })).status, "pending");
  await assert.rejects(call(tester, "context", { task, budget: 1 }));
  const remote = await until(async () => {
    const v = await call(b.client, "context", { task, after: check.after });
    return v.status !== "pending" && v;
  });
  assert.match(remote.text, /Checked ABC/);
});
async function until(check, ms = 8000) {
  const deadline = Date.now() + ms;
  do {
    const value = await check();
    if (value) return value;
    await delay(40);
  } while (Date.now() < deadline);
  throw Error("timed out: " + check);
}

test("two Hubs and a member project the same question, reply and independent closure", async t => {
  const peers = await pair(0, { line: "rough" });
  t.after(() => peers.close());
  const { a, b, laptop } = peers;
  const settings = data(await a.client.do("history.enable"));
  await until(async () => (await b.client.read("history.status")).active);
  const clients = [a.client, b.client, laptop.client];
  const snapshots = await Promise.all(clients.map(c => c.read("history.snapshot")));
  assert.ok(snapshots.every(s => s.session_id === settings.session_id));
  const q = data(await b.client.do("ask", { to: ["@reader"], zone: "core", text: "Which version?" }, { once: "question" }));
  await until(async () => (await laptop.client.read("messages", { zone: "core" })).rows.some(m => m.id === q.id));
  const reply = { n: q.id, text: "Use format 3." };
  const answer = data(await laptop.client.do("answer", reply, { once: "reply" }));
  assert.equal(data(await laptop.client.do("answer", reply, { once: "reply" })).id, answer.id);
  const pages = await Promise.all(clients.map((client,i) => until(async () => {
    const page = await client.read("history.changes", { cursor: snapshots[i].cursor });
    assert.notEqual(page.status, "reset");
    return entries(page).some(e => e.kind === "message.closed") && page;
  })));
  const mail = page => entries(page).filter(e => ["message.sent","message.closed"].includes(e.kind));
  const shared = mail(pages[0]);
  for (const page of pages) assert.deepEqual(mail(page), shared);
  const [ask, response, closed] = shared;
  const thread = await laptop.client.read("history.snapshot", { thread: q.id });
  const discussion = await laptop.client.read("history.list", { at: thread.at });
  assert.deepEqual(mail(discussion), shared);
  const answers = entries(await laptop.client.read("history.list", { at: thread.at, kind: "message.sent" }));
  assert.deepEqual(answers.map(e => e.id), [ask.id, response.id]);
  assert.equal(ask.ref, "message/" + q.id);
  assert.equal(response.ref, "message/" + answer.id);
  assert.deepEqual(response.links, [{ kind: "replies_to", target: ask.id }]);
  assert.equal(closed.ref, ask.ref);
  assert.ok(closed.links.some(l => l.kind === "reports" && l.target === response.id));
  assert.equal(response.summary, reply.text);
  assert.equal(pages[0].rows.filter(batch => batch.entries.some(e => shared.some(item => item.id === e.id))).length, 3);
  const { door } = data(await a.client.do("program.add", { name: "histreader", zone: ["core"], right: "see" }));
  using viewer = await connect({ door });
  assert.equal((await viewer.read("history.changes", { cursor: snapshots[0].cursor })).status, "reset");
  await assert.rejects(viewer.do("history.disable"));
});

test("two entrances race for one assignment, then a restarted Hub catches up once", async t => {
  const peers = await pair();
  t.after(() => peers.close());
  const { a, b, laptop } = peers;
  await a.client.do("set", { name: "dispatch", value: "false" });
  const { session_id } = data(await a.client.do("history.enable"));
  const call = (client, method, fields) => historyRequest(client, method, { session_id, ...fields });
  async function program(entrance, name) {
    const { door } = data(await entrance.client.do("program.add", { name, zone: ["core"], right: "work" }));
    return connect({ door });
  }
  using first = await program(a, "firstworker");
  using second = await program(laptop, "secondworker");
  const task = data(await a.client.do("task.add", { zone: "core", title: "One worker" })).id;
  const { state, round } = await a.client.read("task", { id: task });
  const before = await until(async () => {
    const snapshot = await b.client.read("history.snapshot", { task });
    return snapshot.objects.some(o => o.ref === "task/" + task) && snapshot;
  });
  const claim = { command: { verb: "task.take", args: { id: task } }, once: "take",
    preconditions: { task, round, state } };
  const workers = [first, second];
  const results = await Promise.all(workers.map(c => call(c, "submit", claim)));
  assert.deepEqual(results.map(r => r.status).sort(), ["confirmed", "conflict"], JSON.stringify(results));
  const winner = results.findIndex(r => r.status === "confirmed");
  const owner = ["firstworker", "secondworker"][winner];
  assert.equal((await a.client.read("task", { id: task })).owner, owner);
  const exit = once(b.child, "exit", { signal: AbortSignal.timeout(5000) });
  b.child.disconnect();
  await exit;
  const publication = { command: { verb: "history.publish", args: { task, text: "While the spare was offline" } },
    once: "offline", preconditions: { task, round, state: "doing" } };
  const saved = await call(workers[winner], "submit", publication);
  assert.equal(saved.status, "confirmed", JSON.stringify(saved));
  const { client: spare } = await b.restart();
  await until(async () => (await call(spare, "status", { after: saved.after })).status !== "pending");
  assert.equal((await call(spare, "changes", { cursor: before.cursor })).status, "reset");
  const retry = await call(workers[winner], "submit", publication);
  assert.equal(retry.commit_id, saved.commit_id);
  const snapshot = await call(spare, "snapshot", { task });
  const items = entries(await call(spare, "list", { at: snapshot.at }));
  assert.equal(items.filter(e => e.id === saved.result.id).length, 1);
  assert.equal(items.filter(e => e.kind.startsWith("contribution.")).length, 1);
  assert.equal((await spare.read("task", { id: task })).owner, owner);
});
