import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { copyFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { hash } from "node:crypto";
import { kernel, person, root, speaker } from "./kernel.mjs";
import { applyErasuresToCopy, backup } from "../core/backup.mjs";
import { restoreBackup } from "../core/restore.mjs";
import { order } from "../modules/history/projection.mjs";
import { augment, collectFacts, saveStage } from "../modules/history/execution.mjs";
import { flush, packet } from "../modules/session/agent.mjs";
import { acknowledgeHistory, pendingHistory, registerDelivery } from "../modules/history/member.mjs";
import { received } from "../modules/dispatch/report.mjs";
import { digest } from "../core/call.mjs";
import { task as tasks } from "../modules/task.mjs";
import { observed } from "../harness/wire.mjs";
import fixture from "./shared-v1.json" with { type: "json" };

const data = x => x?.data ?? x;
const entries = page => page.rows.flatMap(row => row.entries);

test("revocation invalidates a reader's cursors and independent review excludes prior contributions", async t => {
  const h = kernel(t);
  await h.start();
  const write = async (name, args = {}) => data(await h.do(name, { args }));
  await write("zone.open", { id: "core", title: "Core" });
  await write("zone.open", { id: "other", title: "Other" });
  const task = (await write("task.add", { zone: "core", title: "Inspect version" })).id;
  h.tx(() => {
    h.tables.person.add({ id: "ana", salt: "test", at: h.now() });
    h.tables.granted.add({ person: "ana", zone: "core", level: 3, by: "user", at: h.now() });
    h.tables.granted.add({ person: "ana", zone: "other", level: 1, by: "user", at: h.now() });
  });
  const verifier = h.tx(() => speaker(h, person(h, "sam", { role: "verify", task })));
  const member = { name: "ana", person: "ana", trust: "member", proof: "device" };
  await write("history.enable");
  const { id } = await write("history.publish", { task, text: "Worker recommendation 332" });
  const read = (method, args = {}, who = member) => h.read("history." + method, args, who);
  const snap = read("snapshot", { task });
  const full = read("context", { task: "T1" });
  assert.match(full.text, /Worker recommendation 332/);
  const limited = read("context", { task, budget: full.bytes - 1 });
  assert.deepEqual(limited.pending, [id]);
  assert.equal(limited.bytes, Buffer.byteLength(limited.text));
  assert.match(limited.text, /Inspect version/);
  assert.doesNotMatch(limited.text, /Worker recommendation 332/);
  assert.doesNotMatch(read("context", { task }, verifier).text, /Worker recommendation 332/);
  assert.throws(() => read("get", { ref: id }, verifier), { status: 404 });
  assert.ok(entries(read("list", { at: snap.at })).some(e => e.id === id));
  h.tx(() => h.store.run("DELETE FROM granted WHERE person='ana' AND zone='core'"));
  for (const [method, args] of [["changes", { cursor: snap.cursor }], ["list", { at: snap.at }]]) {
    assert.equal(read(method, args).status, "reset");
  }
  assert.throws(() => read("get", { ref: id }), { status: 404 });
  assert.throws(() => read("slice", { ref: id }), { status: 404 });
  assert.throws(() => read("context", { task }), { status: 404 });
  assert.equal(read("snapshot", { task }).objects.length, 0);
  h.tx(() => h.store.run("DELETE FROM granted WHERE person='ana' AND zone='other'"));
  assert.throws(() => read("changes", { cursor: snap.cursor }), { status: 404 });
  assert.equal(h.read("history.get", { ref: id }).entry.summary, "Worker recommendation 332");
});

test("an observed input requires an exact native echo and consumes only its own request", () => {
  const text = "Quoted input 你好\n[orbit-input expected]";
  const wire = { history: [{ request: "expected", digest: hash("sha256", text, "hex"), size: text.length }] };
  for (const other of ["[orbit-input expected]", text + "!", text.replace("你好", "在吗")])
    assert.equal(observed(wire, other), undefined);
  assert.equal(observed(wire, "native prefix\n" + text), "expected");
  assert.equal(observed(wire, text), undefined);
});

test("compaction only reopens the observed items of the affected stream, and an interrupted tool never reports success", async t => {
  const h = kernel(t);
  await h.start();
  const write = async (name, args = {}) => data(await h.do(name, { args }));
  await write("zone.open", { id: "core", title: "Core" });
  const task = (await write("task.add", { zone: "core", title: "Review format" })).id;
  await write("history.enable");
  const { id } = await write("history.publish", { task, text: "Version seven" });
  function participant(name) {
    const s = h.tx(() => speaker(h, person(h, name, { task, harness: "play", shift: 1 })));
    const row = { session: name, n: 1, task, talk: "native-history", read: 0 };
    const next = () => augment(h, s, row, { do: "say", ids: [], text: "next" }).manifest;
    const facts = events => h.tx(() => collectFacts(h, s, { ...row, read: ++row.read }, events));
    const m = next();
    assert.ok(m.items.some(item => item.id === id));
    h.tx(() => saveStage(h, m, "prepared"));
    facts([{ kind: "observed", request: m.request }]);
    return { next, row, facts };
  }
  const a = participant("a1"), b = participant("a2");
  const selected = actor => actor.next().items.some(item => item.id === id);
  assert.ok(!selected(a) && !selected(b));
  a.facts([{ kind: "step", id: "tool1", tool: "Read" }]);
  a.facts([{ kind: "stepped", id: "tool1", cut: true, ok: null }, { kind: "compacted" }]);
  assert.ok(selected(a) && !selected(b));
  b.row.talk = "replacement";
  assert.ok(selected(b));
  const rows = entries(h.read("history.list", { at: h.read("history.snapshot").at }));
  assert.ok(!rows.some(e => e.kind === "execution.result"));
  const interrupted = rows.find(e => e.kind === "execution.interrupted");
  assert.equal(interrupted.links[0].target, rows.find(e => e.kind === "execution.tool").id);
});

test("a prepared input cannot cross a retention or assignment change, and resumed mail is not duplicated", async t => {
  const h = kernel(t);
  await h.start();
  const write = async (name, args = {}) => data(await h.do(name, { args }));
  await write("zone.open", { id: "core", title: "Core" });
  const task = (await write("task.add", { zone: "core", title: "Check mail" })).id;
  const s = h.tx(() => speaker(h, person(h, "ada", { task, shift: 1, harness: "play" })));
  const other = h.tx(() => speaker(h, person(h, "ben", { task, shift: 1, harness: "play" })));
  await write("history.enable");
  await write("ask", { zone: "core", task, to: ["@ada"], text: "Which wire version?" });
  const input = () => {
    const act = augment(h, s, { session: s.name, n: 1, task }, { do: "say", ids: [], text: "next" });
    h.tx(() => saveStage(h, act.manifest, "prepared"));
    const row = { outbox: [packet(["outbound"], act)] };
    return () => flush(h, () => row, () => assert.fail("delivered stale input"));
  };
  const stale = input();
  await write("history.disable");
  await write("history.enable");
  await assert.rejects(stale(), /no longer active/);
  const context = who => h.read("history.context", { task }, who);
  assert.equal(context(s).items.filter(item => item.form === "full").length, 1);
  assert.match(context(s).text, /Which wire version/);
  assert.doesNotMatch(context(other).text, /Which wire version/);
  const previous = input();
  h.tx(() => h.tables.task.set(task, { given: { work: [0, 9] } }));
  await assert.rejects(previous(), /assignment changed/);
  const withdrawn = input();
  h.tx(() => h.tables.task.set(task, { given: {}, epoch: [0, 9] }));
  await assert.rejects(withdrawn(), /assignment changed/);
});

test("a completed task traces to an independent accepted verdict and the author's explicit evidence", async t => {
  const h = kernel(t);
  await h.start();
  const write = async (name, args = {}, caller) => data(await h.do(name, { args }, caller));
  await write("zone.open", { id: "core", title: "Core" });
  const writer = h.tx(() => speaker(h, person(h, "writer", { model: "astra" })));
  const tester = h.tx(() => speaker(h, person(h, "reviewer", { role: "verify", model: "opus" })));
  const { session_id } = await write("history.enable");
  const { id } = await write("task.add", { zone: "core", title: "Check format",
    done: ["clear: Reader can undo the last change"] });
  await write("task.give", { id, to: "@writer" });
  const report = await write("history.publish", { task: id, text: "Writer recommendation" }, writer);
  await write("task.hand", { id, note: "Ready", history: { session_id, refs: [report.id] } }, writer);
  await assert.rejects(write("task.pass", { id, text: "Self approval", saw: ["result:1"] }, writer));
  const proof = h.tables.task.get(id).spec.proof;
  const epoch = h.tx(() => tasks.give(h, { task: id, what: "verify" }, { session: tester.name }));
  const invite = h.tx(() => h.modules.check.invite(h, proof, { agent: tester.name, family: "second", epoch }));
  h.tx(() => h.tables.session.set(tester.name, { stepAt: invite.at + 1, step: "I restored the entry" }));
  const context = h.read("history.context", { task: id }, tester);
  assert.match(context.text, /Reader can undo the last change/);
  assert.doesNotMatch(context.text, /Writer recommendation/);
  await write("task.pass", { id, text: "I removed one entry and restored it", saw: ["result:1"] }, tester);
  const done = h.read("history.get", { ref: "task/" + id, version: "1" }).entry;
  assert.equal(done.kind, "task.done");
  const slice = h.read("history.slice", { ref: done.id });
  const verdict = slice.entries.find(e => e.kind === "verdict.changed");
  assert.equal(verdict.actor, tester.name);
  assert.equal(verdict.data.result, "pass");
  assert.equal(verdict.data.condition, "clear");
  const met = slice.entries.find(e => e.kind === "proof.met");
  assert.ok(met.links.some(l => l.kind === "reports" && l.target === verdict.id));
  const round = slice.entries.find(e => e.kind === "task.round");
  assert.ok(round.links.some(l => l.kind === "verifies" && l.target === met.id));
  assert.ok(slice.entries.some(e => e.id === report.id));
  assert.equal(slice.partial, false);
  assert.doesNotMatch(JSON.stringify(slice), /I removed one entry/);
  const review = h.read("history.slice", { ref: done.id }, tester);
  assert.equal(review.partial, true);
  assert.ok(!review.entries.some(e => e.id === report.id));
});

test("a late hand-in cites the former assignment and cannot enter the active acceptance context", async t => {
  const h = kernel(t);
  await h.start();
  const write = async (name, args = {}, caller) => data(await h.do(name, { args }, caller));
  await write("zone.open", { id: "core", title: "Core" });
  const old = h.tx(() => speaker(h, person(h, "former")));
  const replacement = h.tx(() => speaker(h, person(h, "current")));
  await write("history.enable");
  const task = (await write("task.add", { zone: "core", title: "Check the build" })).id;
  await write("task.give", { id: task, to: "@former" });
  const epoch = h.tables.task.get(task).given.work;
  await write("task.give", { id: task, to: "@current" });
  assert.notDeepEqual(epoch, h.tables.task.get(task).given.work);
  const late = await write("task.hand", { id: task, note: "Kept separately" }, old);
  assert.equal(late.late, true);
  const ref = "artifact/" + late.entry;
  const item = h.read("history.get", { ref, version: "1" }).entry;
  assert.equal(item.data.late, true, JSON.stringify(item));
  assert.deepEqual(item.data.epoch, epoch);
  const trace = h.read("history.slice", { ref: item.id });
  assert.ok(trace.entries.some(e => e.data.owner === "former" && e.kind.startsWith("task.")));
  assert.equal(h.tables.task.get(task).state, "doing");
  assert.equal(h.tables.task.get(task).owner, "current");
  assert.ok(!h.read("history.context", { task }, replacement).items.some(e => e.id === item.id));
});

test("erasing an actor also scrubs task-scoped contributions in ledger copies", async t => {
  const h = kernel(t, join(root, "erase-author", "state", "board.db"));
  await h.start();
  const write = async (name, args = {}, caller) => data(await h.do(name, { args }, caller));
  await write("zone.open", { id: "core", title: "Core" });
  const author = h.tx(() => speaker(h, person(h, "scribe", { zone: "core" })));
  await write("history.enable");
  const task = (await write("task.add", { zone: "core", title: "Report" })).id;
  const marker = "private-summary-canary";
  const result = await write("history.publish", { task, text: marker }, author);
  const other = await write("history.publish", { task, text: "Other result" });
  const copies = () => h.store.value("SELECT count(*) FROM ledger WHERE instr(body,?)>0", marker);
  assert.equal(copies(), 1);
  // Simulate the durable queue of a disconnected writer before restoring its copy.
  const queue = (key, who, args) => h.store.run(`INSERT INTO outbox
    (key,who,verb,args,of,life,incarnation,at,state,destination)
    VALUES(?,?,'history.publish',?,'test',1,'test',?,'waiting','peer')`, key, who,
    JSON.stringify({ args }), h.now());
  queue("actor", "scribe", { args: { task, text: marker } });
  queue("task", "user", { words: [task, "another summary"] });
  queue("keep", "user", { args: { task: "elsewhere", text: "unrelated" } });
  const file = join(root, "earlier-history.db");
  h.store.get("PRAGMA wal_checkpoint(TRUNCATE)");
  copyFileSync(h.store.file, file);
  const snapshot = h.read("history.snapshot", { task });
  for (const yes of [false, true]) await write("erase", { what: "scribe", why: "erase this agent", yes });
  assert.equal(h.tables.history_entry.get(result.id).payload, null);
  assert.equal(copies(), 0);
  assert.equal(h.store.value("SELECT count(*) FROM outbox WHERE key='actor'"), 0);
  assert.equal(h.store.value("SELECT count(*) FROM outbox WHERE key='task'"), 1);
  assert.equal(h.read("history.changes", { cursor: snapshot.cursor }).status, "reset");
  assert.throws(() => h.read("history.get", { ref: result.id }), { status: 404 });
  assert.equal(h.read("history.get", { ref: other.id }).entry.summary, "Other result");
  applyErasuresToCopy(file, null, [{ ref: "session/scribe" }, { ref: "task/" + task }]);
  using db = new DatabaseSync(file, { readOnly: true });
  assert.equal(db.prepare("SELECT count(*) n FROM ledger WHERE instr(body,?)>0").get(marker).n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM history_entry WHERE task=? AND payload IS NOT NULL").get(task).n, 0);
  assert.deepEqual(db.prepare("SELECT key FROM outbox").all().map(r => r.key), ["keep"]);
});

test("trim and restore preserve published context, apply subsequent erasures and invalidate positions", async t => {
  const stateDir = join(root, "history-backup", "state");
  const h = kernel(t, join(stateDir, "board.db"));
  await h.start();
  const write = async (name, args) => data(await h.do(name, { args }));
  await write("zone.open", { id: "core", title: "Core" });
  const { session_id } = await write("history.enable", {});
  const task = (await write("task.add", { zone: "core", title: "Version check" })).id;
  const where = "core:/report.md";
  const a = await write("write", { where, text: "canaryhistory1" });
  const ref = "artifact/" + a.id;
  const first = h.read("history.get", { ref, version: "1" }).entry;
  const item = await write("history.publish", { task, text: "release facts",
    history: { session_id, refs: [first.id] } });
  await write("write", { where, text: "current-report", base: [1] });
  const second = h.read("history.get", { ref, version: "2" }).entry;
  assert.equal(second.version, 2);
  assert.ok(second.links.some(l => l.target === first.id));
  const ledger = h.localLedger;
  const copies = [ledger.name, "spare"];
  ledger.ack("spare", ledger.heads(), copies);
  const now = h.now;
  h.now = () => now() + 60000;
  assert.ok(ledger.trim(copies, { keep: 0 }));
  h.now = now;
  assert.ok(!h.store.value("SELECT count(*) FROM ledger WHERE instr(body,?)>0", item.id));
  assert.equal(h.read("history.get", { ref: item.id }).entry.summary, "release facts");
  const before = h.read("history.snapshot");
  const saved = await backup({ stateDir, hub: h, skipBoot: true });
  const erase = yes => write("erase", { what: "A" + a.id + "@1", why: "sensitive", yes });
  await erase(false);
  await erase(true);
  assert.equal(h.read("history.changes", { cursor: before.cursor }).status, "reset");
  const restored = await restoreBackup(saved.dir, { targetRoot: join(root, "history-recovered"), skipBoot: true });
  const fresh = kernel(t, restored.db);
  await fresh.start();
  for (const hub of [h, fresh]) {
    assert.equal(hub.read("history.status").session_id, session_id);
    assert.equal(hub.tables.history_entry.get(first.id).payload, null);
    assert.throws(() => hub.read("history.get", { ref: first.id }), { status: 404 });
    assert.equal(hub.read("history.get", { ref, version: "2" }).entry.id, second.id);
    const trace = hub.read("history.slice", { ref: item.id });
    assert.equal(trace.partial, true);
    assert.deepEqual(trace.entries.map(e => e.id), [item.id]);
    assert.ok(!JSON.stringify(trace).includes(first.id));
  }
});

test("a change to projected text invalidates the old cursor even if entry IDs stay the same", async t => {
  const hub = kernel(t);
  await hub.start();
  await hub.do("zone.open", { args: { id: "core", title: "Core" } });
  await hub.do("history.enable");
  hub.tx(() => person(hub, "ada"));
  await hub.do("ask", { args: { zone: "core", to: ["@ada"], text: "Original notice" } });
  const { id } = hub.tables.message.first("WHERE sender='user'");
  const snapshot = hub.read("history.snapshot");
  const notices = entries(hub.read("history.list", { at: snapshot.at }));
  const message = notices.find(e => e.kind === "message.sent" && e.ref === "message/" + id);
  assert.ok(message, JSON.stringify({ id, notices }));
  assert.equal(message.summary, "Original notice");
  // Model a change in the text returned by the underlying authorized object.
  hub.tx(() => hub.tables.message.set(id, { text: "Revised notice" }));
  assert.equal(hub.read("history.get", { ref: message.id }).entry.summary, "Revised notice");
  assert.equal(hub.read("history.list", { at: snapshot.at }).status, "reset");
  assert.equal(hub.read("history.changes", { cursor: snapshot.cursor }).status, "reset");
});

test("opt-in, snapshot, fixed pages, receipts, replay and pause", async t => {
  const hub = kernel(t);
  await hub.start();
  const write = async (name, args = {}, once) => data(await hub.do(name, { args, once }));
  await write("zone.open", { id: "core", title: "Core" });
  const task = await write("task.add", { zone: "core", title: "Format" });
  assert.equal(hub.read("history.status").active, false);
  const enabled = await write("history.enable");
  assert.equal(enabled.active, true);
  const first = hub.read("history.snapshot");
  const initial = hub.read("history.list", { at: first.at });
  assert.ok(entries(initial).some(e => e.kind === "baseline.task" && e.task === task.id));
  const args = { task: task.id, text: "Use format 3", history: { session_id: first.session_id } };
  const result = await write("history.publish", args, "format-3");
  assert.equal((await write("history.publish", args, "format-3")).id, result.id);
  const page = hub.read("history.changes", { cursor: first.cursor });
  assert.equal(entries(page).filter(e => e.id === result.id).length, 1);
  assert.deepEqual(hub.read("history.list", { at: first.at }), initial);
  assert.equal(hub.read("history.get", { ref: result.id }).entry.summary, args.text);
  assert.equal(hub.read("history.receipt", { key: "format-3" }).status, "confirmed");
  assert.equal(hub.read("history.changes", { cursor: page.cursor }).rows.length, 0);
  await write("history.disable");
  assert.equal(hub.read("history.changes", { cursor: page.cursor }).status, "reset");
  await assert.rejects(write("history.publish", args), /inactive/);
  await write("history.enable");
  assert.equal(hub.read("history.status").gaps.length, 1);
});

function* orders(rows) {
  if (!rows.length) yield [];
  for (const row of rows) for (const rest of orders(rows.filter(r => r !== row))) yield [row, ...rest];
}

test("the six-commit protocol fixture has the same causal rendering in all 720 arrival orders", () => {
  const batches = fixture.rows.map(({ id, parents, entries }) => ({
    id, source: id, n: 1, seen: Object.fromEntries(parents.map(p => [p,1])), entries
  }));
  let n = 0;
  for (const input of orders(batches)) {
    const result = order(input).map(({ id, parents, entries }) => ({ id, parents, entries }));
    assert.deepEqual(result, fixture.rows);
    n++;
  }
  assert.equal(n, 720);
  assert.throws(() => order([{ id: "c", n: 1, source: "x", seen: { x: 1 } }]), /inconsistent/);
});

test("member reports survive retries, omit raw output and are fenced by lease, shift, actor and epoch", async t => {
  const home = kernel(t), member = kernel(t);
  await home.start();
  await home.do("zone.open", { args: { id: "core", title: "Core" } });
  const task = data(await home.do("task.add", { args: { zone: "core", title: "Check remote work" } })).id;
  await home.do("history.enable");
  const actor = "writer", node = "laptop", request = digest([actor, task, "message"]);
  const lease = { id: "here:28", epoch: [0, 2], state: "held", session: actor };
  const remote = { request, remote: true, actor, lease: lease.id, shift: 2 };
  const binding = { shift: actor + "/2", task, lease: digest(lease.id), epoch: lease.epoch, slot: "work", round: 1, stream: "stream" };
  home.tx(() => {
    person(home, actor, { person: "user", end: node, machine: node, state: "working", task, shift: 2 });
    home.tables.task.set(task, { given: { work: lease.epoch } });
    home.tables.lease.add({ ...lease, node, task, what: "work", trace: "here", person: "user",
      asked: 1, ahead: 1, request: {}, takes: {}, digest: "work" });
    saveStage(home, { actor, request, binding, items: [], digest: "a".repeat(64) }, "prepared");
  });
  const row = { session: actor, n: 2, read: 10, seen: { history: remote } };
  member.tx(() => {
    registerDelivery(member, lease, request, "Task context\n[orbit-input " + request + "]");
    saveStage(member, remote, "sent");
    collectFacts(member, { name: actor }, row, [
      { kind: "observed", request },
      { kind: "step", tool: "Read", id: "x", text: "PRIVATE_ARGUMENTS" },
      { kind: "stepped", id: "x", ok: false, text: "PRIVATE_OUTPUT" },
      { kind: "said", text: "PRIVATE_WORDS" },
      ...Array.from({ length: 62 }, () => ({ kind: "used", input: 1 }))
    ]);
  });
  const packet = pendingHistory(member, lease);
  assert.equal(packet.more, true);
  assert.equal(packet.history.length, 64);
  assert.doesNotMatch(JSON.stringify(packet), /PRIVATE/);
  const submit = (n, changes = {}, slot = lease) => received(home, node, {
    n, full: true, turn: 1, boot: "one", leases: [slot], sessions: [
      { name: actor, shift: 2, state: "working", lease: lease.id, ...packet, ...changes }
    ]
  }, "user");
  const count = kind => home.tables.history_entry.count("kind=?", kind);
  submit(1, {}, { ...lease, epoch: [0,1] });
  submit(2, { name: "other" });
  submit(3, { shift: 1 });
  assert.equal(count("input.sent"), 0);
  assert.throws(() => submit(4, { history: [packet.history[0], packet.history[0]] }), /invalid member/);
  assert.equal(count("input.sent"), 0);
  const a = submit(4);
  assert.equal(count("input.observed"), 1);
  assert.equal(count("execution.failed"), 1);
  assert.equal(count("execution.tool"), 1);
  const fail = home.tables.history_entry.first("WHERE kind='execution.failed'");
  const tool = home.tables.history_entry.first("WHERE kind='execution.tool'");
  assert.deepEqual(JSON.parse(fail.payload).links, [{ kind: "reports", target: tool.id }]);
  assert.equal(count("execution.usage"), 60);
  assert.deepEqual(submit(5).sessions[0].history, a.sessions[0].history);
  assert.equal(count("execution.usage"), 60);
  assert.equal(acknowledgeHistory(member, actor, "different", a.sessions[0].history), false);
  assert.equal(acknowledgeHistory(member, actor, lease.id, a.sessions[0].history), true);
  const rest = pendingHistory(member, lease);
  assert.equal(rest.history.length, 2);
  home.tx(() => home.tables.task.set(task, { given: { work: [0,3] } }));
  assert.deepEqual(submit(6, rest).end, [lease.id]);
  assert.equal(count("execution.usage"), 60);
  assert.doesNotMatch(JSON.stringify(home.tables.history_entry.all()), /PRIVATE/);
});
