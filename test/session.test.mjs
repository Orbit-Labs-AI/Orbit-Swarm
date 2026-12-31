import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { kernel, next, root } from "./kernel.mjs";
import { read, of } from "../core/origin.mjs";
import { apply, checkpoint } from "../modules/guard/effects.mjs";
import { addTask } from "../modules/task.mjs";
import { open, close } from "../modules/session.mjs";
import { deliver } from "../modules/session/runtime.mjs";
import { stop } from "../host/process.mjs";

async function live(t) {
  let hub;
  const cleanup = async () => {
    const shifts = hub.live.shifts;
    if (!shifts || hub.closing) return;
    shifts.detach();
    for (const row of hub.store.all("SELECT * FROM shift WHERE ended IS NULL AND pid IS NOT NULL"))
      await stop(shifts.folder(row), row);
  };
  t.after(cleanup);
  hub = kernel(t);
  hub.live.play = true;
  hub.live.writerHome = path.join(root, "local");
  delete hub.hand;
  await hub.start();
  return hub;
}

test("J5 a real agent.start can stop for approval, reject stale permission and continue to handback", { timeout: 6000 }, async t => {
  const hub = await live(t);
  const name = "local-play", folder = path.join(root, "agents", name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "story.json"), JSON.stringify([{ ask: "private plan?", say: "delivered" }]));
  const blocked = next(hub, "session.blocked", "session/" + name);
  await hub.do("agent.start", { words: ["work"], options: { name, harness: "play" } });
  await blocked;
  const s = hub.tables.session.get(name);
  assert.equal(s.harness, "play");
  assert.equal(s.ask.id, "1:1");
  assert.equal(hub.store.value("SELECT count(*) FROM notice WHERE type='permission' AND source=?", "session/" + name), 1);
  assert.doesNotMatch(JSON.stringify(hub.read("session", { id: name }, { owner: false })), /private plan/);
  const idle = next(hub, "session.idle", "session/" + name);
  await hub.do("agent.allow", { words: [name], options: { ask: "1:1" } });
  await assert.rejects(hub.do("agent.allow", { words: [name], options: { ask: "1:1" } }), /current/);
  await idle;
  assert.equal(hub.tables.session.get(name).turns, 1);
  assert.equal(hub.store.value("SELECT count(*) FROM notice WHERE type='permission' AND state='open' AND source=?", "session/" + name), 0);
  assert.equal(hub.store.value("SELECT sum(input) FROM usage WHERE session=?", name), 10);
  assert.ok(hub.read("said", { id: name }, { owner: true }).facts.some(f => f.text === "delivered"));
  const gone = next(hub, "session.gone", "session/" + name);
  close(hub, name, "finished");
  await gone;
  assert.equal(hub.store.value("SELECT count(*) FROM shift WHERE ended IS NULL"), 0);
});

test("J5 a full parent account cannot erase the completed helper result", async t => {
  const hub = kernel(t);
  hub.tables.session.add({ name: "caller", since: 1, state: "working", shift: 1, role: "build" });
  hub.tables.session.add({ name: "assistant", since: 1, state: "idle", role: "build", facts: { said: "counted seven" } });
  hub.live.shifts = { get: () => ({ lease: "L1" }), resting: new Set(), detach() {} };
  t.mock.method(hub.modules.resource, "rest", () => true);
  t.mock.method(hub.modules.resource, "wake", () => false);
  const reply = await hub.verbs.get("agent.start").run(hub, { wait: true }, {
    name: "caller", person: "user", commit: async () => ({ name: "assistant" })
  });
  assert.equal(reply.result, "counted seven");
  assert.equal(reply.rested, true);
  assert.equal(hub.live.shifts.resting.size, 0);
});

test("J5 --wait returns the finished reply on the assigned session rather than the launch receipt", { timeout: 5000 }, async t => {
  const hub = await live(t);
  const name = "waited", folder = path.join(root, "agents", name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "story.json"), JSON.stringify([{ say: "counted seven" }]));
  const value = await hub.do("agent.start", { words: ["count"], options: { name, harness: "play", wait: true } });
  assert.equal(value.name, name);
  assert.equal(value.result, "counted seven");
  assert.equal(hub.tables.session.get(name).state, "idle");
});

test("K10 finding the active lead does not sort or scan closed chapters", t => {
  const hub = kernel(t);
  const plan = hub.store.all("EXPLAIN QUERY PLAN SELECT name FROM session WHERE role='lead' AND ended IS NULL AND after IS NULL ORDER BY since DESC LIMIT 1");
  assert.match(JSON.stringify(plan), /session_active_lead/);
  assert.doesNotMatch(JSON.stringify(plan), /TEMP B-TREE/);
});

test("K10 public reads resolve a typed session and protect the private record", t => {
  const hub = kernel(t);
  const sample = { name: "local-worker", state: "idle", role: "build", since: 1, cwd: "/private/directory" };
  hub.tables.session.add(sample);
  const handle = hub.handles.get("agent");
  assert.equal(handle.find(hub, "@" + sample.name, { name: "another" })?.name, sample.name);
  assert.equal(handle.find(hub, "me", { name: sample.name })?.name, sample.name);
  assert.equal(handle.find(hub, "me", { name: "unknown" }), undefined);
  const command = [...hub.reads.values()].find(fn => fn.command === "agent.show");
  assert.equal(command?.parts[0].type, "agent");
  const row = command.run(hub, { id: sample.name }, { owner: false });
  assert.equal(row.name, sample.name);
  assert.equal(row.cwd, undefined);
  assert.equal(Object.hasOwn(hub.verbs.get("agent.start"), "legacy"), false);
});

test("S31 a real trial spans two shifts; a discovery-only trial cannot mark a model as verified", { timeout: 8000 }, async t => {
  const hub = await live(t);
  const dry = await hub.do("harness.try", { words: ["play"] });
  assert.equal(dry.state, "new");
  assert.deepEqual(dry.steps.map(s => s.step), ["start", "end"]);
  assert.equal(hub.store.value("SELECT count(*) FROM usage"), 0);
  const full = await hub.do("harness.try", { words: ["play"], options: { spend: true, model: "play" } });
  assert.equal(full.state, "good");
  assert.deepEqual(hub.tables.harness.get("play").models.map(m => m.family), ["play", "play-review"]);
  assert.deepEqual(full.steps.filter(s => s.ok).map(s => s.step), ["start", "message", "tool", "stop", "end", "resume", "recall"]);
  assert.equal(hub.store.value("SELECT count(*) FROM shift WHERE ended IS NULL"), 0);
  assert.equal(hub.store.value("SELECT count(*) FROM session WHERE ended IS NULL"), 0);
});

test("J5 starting ordinary work grants neither a higher post nor full trust", async t => {
  const hub = kernel(t), id = "member";
  hub.tables.zone.add({ id: "core", title: "Core", state: "open", opened: hub.now() });
  hub.tables.person.add({ id, name: id, state: "open", salt: id, at: hub.now() });
  hub.store.run("INSERT INTO granted(person,zone,level,by,at) VALUES(?,?,?,?,?)", id, "core", 3, "user", hub.now());
  const member = { name: id, person: id, role: "member", trust: "member", proof: "device" };
  hub.tables.harness.put({ id: "pi", version: "1", state: "good", good: { version: "1" },
    accounts: ["owner-sub"], models: [{ id: "sonnet", account: "owner-sub", family: "claude" }] });
  const start = args => hub.do("agent.start", { args: { text: "Review", zone: "core", harness: "pi", model: "sonnet", ...args } }, member);
  await assert.rejects(start({ role: "research" }), /model|harness/);
  hub.tables.device.add({ id: "member-laptop", person: id, kind: "node", state: "open", pin: "pin-member", at: hub.now() });
  (hub.live.remoteHarnesses ??= new Map()).set("member-laptop", [{ id: "pi", version: "1", state: "good", use: 1,
    good: { version: "1" }, machine: "member-laptop", person: id,
    accounts: ["member-sub"], models: [{ id: "sonnet", account: "member-sub", family: "claude" }] }]);
  for (const options of [{ role: "coord", trust: "all" }, { role: "lead" }, { trust: "all" }])
    await assert.rejects(start(options), error => error.status === 403);
  assert.equal(hub.tables.session.count(), 0);
  assert.ok(!hub.tables.zone.get("core").chief);
  const started = await start({ role: "research" });
  assert.equal(hub.tables.session.get(started.name).account, "member-sub");
  assert.equal(hub.tables.session.get(started.name).machine, "member-laptop");
  hub.tables.session.add({ name: id, role: "coord", zone: "core", origin: "hub", person: "user",
    state: "working", trust: "all", harness: "pi", since: hub.now() });
  await assert.rejects(start({ trust: "all" }), e => e.status === 403);
  await assert.rejects(start({ after: id }), e => e.status === 403);
  const ordinary = await start({ name: "ordinary" });
  assert.equal(hub.tables.session.get(ordinary.name).parent, null);
  assert.equal(hub.tables.session.get(ordinary.name).trust, "work");
});

test("J5 zone lead cannot command another person's agent while global admin can hold or close @lead", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  await hub.do("zone.open", { words: ["core", "Core"] });
  for (const [id, zone, level] of [["alice", "core", 4], ["admin", "*", 5]]) {
    hub.tables.person.add({ id, title: id, state: "open", salt: id, at: hub.now() });
    hub.tables.granted.add({ person: id, zone, level, by: "user", at: hub.now() });
  }
  const alice = { name: "alice", person: "alice", role: "member", trust: "member", proof: "device" };
  const admin = { name: "admin", person: "admin", role: "member", trust: "member", proof: "device" };
  const ben = hub.modules.session.open(hub, { name: "ben", zone: "core", role: "build", harness: "play", model: "play", text: "work" }, "user");
  const lead = hub.modules.session.open(hub, { name: "lead-1", zone: null, role: "lead", harness: "play", model: "play", text: "lead" }, "user");
  hub.tx(() => {
    hub.store.run("UPDATE shift SET state='closed', ended=? WHERE session IN ('ben','lead-1')", hub.now());
    hub.tables.session.set("ben", { state: "idle" });
    hub.tables.session.set("lead-1", { state: "idle" });
  });
  await assert.rejects(hub.do("agent.go", { args: { names: ["ben"], say: "hi", more: 2 } }, alice), { status: 403 });
  await assert.rejects(hub.do("agent.set", { args: { name: "ben", model: "play-review" } }, alice), { status: 403 });
  await assert.rejects(hub.do("agent.start", { args: { after: "ben", text: "take over" } }, alice), { status: 403 });
  await hub.do("agent.hold", { args: { names: ["ben"], why: "pause" } }, alice);
  assert.equal(hub.tables.session.get("ben").state, "held");
  hub.tx(() => hub.tables.session.set("ben", { state: "closed", ended: hub.now() }));
  await assert.rejects(hub.do("agent.resume", { args: { name: "ben", text: "reopen" } }, alice), { status: 403 });
  await hub.do("agent.hold", { args: { names: [lead.name], why: "admin hold" } }, admin);
  assert.equal(hub.tables.session.get(lead.name).state, "held");
  await assert.rejects(hub.do("agent.go", { args: { names: [lead.name], say: "hijack" } }, admin), { status: 403 });
  await hub.do("agent.close", { args: { names: [lead.name], why: "done" } }, admin);
  assert.equal(hub.tables.session.get(lead.name).state, "closed");
  assert.equal(ben.person, "user");
});

test("J5 a role registered under verify can start without gaining a leadership post", async t => {
  const hub = await live(t);
  await hub.do("zone.open", { words: ["core", "Core"] });
  const role = { board: "role", id: "auditor", base: "verify", title: "Auditor", zh: "审计员",
    about: "Review the checklist.", differs: "Specializes in reviewing checklists." };
  await hub.do("type.add", { args: { file: { name: "auditor.json", text: JSON.stringify(role) } } });
  await hub.do("agent.start", { args: { name: "checker", role: role.id, zone: "core", harness: "play", text: "Review" } });
  assert.equal(hub.tables.session.get("checker").role, role.id);
  assert.notEqual(hub.tables.zone.get("core").chief, "checker");
});

test("J5 the default handover request starts at 80 percent, not a turn earlier", t => {
  const hub = kernel(t), name = "threshold";
  hub.tables.session.add({ name, role: "build", state: "working", since: hub.now() });
  const asked = context => hub.tx(() => {
    hub.tables.session.set(name, { context });
    hub.modules.session.care(hub, name);
    return !!hub.tables.session.get(name).noted?.asked;
  });
  assert.equal(asked(79), false);
  assert.equal(asked(80), true);
});

test("J5 unauthorized starts and arbitrary paths stop before reserving a writer", t => {
  const hub = kernel(t);
  assert.throws(() => open(hub, { name: "forged", harness: "play", text: "work" }), /play|connected/);
  assert.throws(() => open(hub, { name: "../escape", harness: "play", text: "work" }), /name/);
  assert.equal(hub.tables.session.count(), 0);
});

test("J5 one helper, one result and no higher post or trust; duplicate keys return the same name", { timeout: 8000 }, async t => {
  const hub = await live(t);
  await hub.do("zone.open", { words: ["core"] });
  const parentIdle = next(hub, "session.idle", "session/parent");
  const options = { name: "parent", zone: "core", person: "user", text: "parent", harness: "play", key: "request-1" };
  const parent = open(hub, options);
  assert.equal(open(hub, options).name, parent.name);
  assert.throws(() => open(hub, { ...options, text: "other" }), /different/);
  await parentIdle;
  hub.tx(() => read(hub, parent, { via: "web:example.org" }));
  const child = { parent: "parent", zone: parent.zone, role: "build", name: "helper", text: "work", harness: "play" };
  assert.throws(() => open(hub, { ...child, trust: "all" }), /trust/);
  assert.throws(() => open(hub, { ...child, role: "lead" }), /post/);
  hub.setTo("helpers", 1);
  hub.setTo("helperDepth", 1);
  const result = new Promise((resolve, reject) => {
    const off = hub.listen(({ events }) => {
      for (const event of events) {
        if (event.kind === "message.sent" && event.by === "helper") { off(); resolve(); }
        if (event.kind === "hub.fault") { off(); reject(Error(hub.store.value("SELECT detail FROM event WHERE seq=?", event.seq) ?? event.text)); }
      }
    });
  });
  const helper = open(hub, child);
  assert.equal(helper.parent, parent.name);
  assert.deepEqual(of(hub, helper).sources, ["web:example.org"]);
  assert.notEqual(helper.root, parent.root);
  assert.equal(helper.depth, 1);
  assert.throws(() => open(hub, { ...child, name: "second" }), /helper/);
  assert.throws(() => open(hub, { ...child, parent: helper.name }), /depth/);
  await result;
  assert.match(fs.readFileSync(path.join(helper.dir, "brief.md"), "utf8"), /@parent/);
  assert.equal(hub.tables.message.count("sender=? AND kind='result'", helper.name), 1);
  hub.modules.session.care(hub, helper.name);
  assert.equal(hub.tables.message.count("sender=? AND kind='result'", helper.name), 1);
});

test("J5 a verdict for the task number keeps its verifier alive after another verifier finishes", t => {
  const hub = kernel(t);
  const work = addTask(hub, { title: "Multi-check", zone: "core", state: "verify", proof: "sheet", owner: "author", verifier: "second" }, "user");
  const proof = hub.tables.proof.add({ key: "proof", about: "task/T" + work.number, round: 1, kind: "real",
    person: "user", zone: "core", by: "author", state: "done", subject: {}, sheet: { conditions: [], digest: "d" },
    asked: [], at: hub.now(), ended: hub.now() });
  hub.tables.verdict.add({ proof, name: "read", by: "first", how: "agent", result: "pass", at: hub.now(), digest: "d" });
  for (const name of ["first", "second", "unused"]) hub.tables.session.add({ name, role: "verify", zone: "core",
    task: work.id, origin: "hub", state: "idle", since: hub.now(), moved: hub.now(), person: "user" });
  hub.modules.task.move(hub, work.id, "done", "user");
  hub.reactions.settle();
  assert.equal(hub.tables.session.get("first").ended, null);
  assert.equal(hub.tables.session.get("second").ended, null);
  assert.ok(hub.tables.session.get("unused").ended);
});

test("F2 explicitly pausing assigned work stops its managed writer and releases that shift", { timeout: 7000 }, async t => {
  const hub = await live(t), name = "pause-author";
  const { id } = addTask(hub, { title: "Pause me", zone: "core", owner: name, state: "doing" }, "user");
  const idle = next(hub, "session.idle", "session/" + name);
  open(hub, { name, text: "hello", zone: "core", task: id, harness: "play" });
  await idle;
  const ended = next(hub, "session.asleep", "session/" + name);
  await hub.do("task.hold", { args: { id, why: "wait for approval" } });
  hub.reactions.settle();
  assert.equal(hub.tables.session.get(name).state, "held");
  await ended;
  assert.equal(hub.store.value("SELECT count(*) FROM shift WHERE session=? AND ended IS NULL", name), 0);
  assert.equal(hub.tables.task.get(id).state, "doing");
  await hub.do("task.free", { args: { id } });
  assert.equal(hub.tables.task.get(id).state, "doing");
  assert.equal(hub.tables.task.get(id).owner, name);
});

test("J5 a held turn releases the writer before go and never resets a ceiling", { timeout: 7000 }, async t => {
  const hub = await live(t), name = "pause";
  const idle = next(hub, "session.idle", "session/" + name);
  open(hub, { name, text: "hello", harness: "play" });
  await idle;
  const ended = next(hub, "session.asleep", "session/" + name);
  hub.modules.session.hold(hub, name, "ceiling");
  await ended;
  const s = hub.tables.session.get(name);
  assert.equal(await hub.hand(s, "while held"), false);
  assert.throws(() => hub.modules.session.go(hub, name, "work"), /more/);
  const again = next(hub, "session.idle", "session/" + name);
  hub.modules.session.go(hub, name, "continue", 2);
  await again;
  assert.equal(hub.tables.session.get(name).turns, 2);
  assert.deepEqual(hub.store.all("SELECT talk FROM shift WHERE session=? ORDER BY n", name).map(r => r.talk), [name, name]);
  assert.equal(hub.tables.session.get(name).ceiling.cost, s.ceiling.cost * 2);
});

test("J5 a chapter boundary excludes the old handover and rejects resume", async t => {
  const hub = kernel(t), old = "prior";
  fs.mkdirSync(root + "/agents/" + old, { recursive: true });
  fs.writeFileSync(root + "/agents/" + old + "/handover.md", "Old private plan");
  hub.tables.session.add({ name: old, since: 1, role: "build", state: "closed", ended: 1, era: "previous" });
  const s = { name: "fresh", role: "build", before: old, era: null };
  const brief = hub.modules.context.brief(hub, s, "New ground");
  assert.match(brief, /New ground/);
  assert.doesNotMatch(brief, /Old private/);
  await assert.rejects(hub.do("agent.resume", { words: [old] }), /chapter/);
});

test("J5 agent go --say continues an idle shift without launching a second writer", { timeout: 5000 }, async t => {
  const hub = await live(t), name = "followup";
  const idle = next(hub, "session.idle", "session/" + name);
  open(hub, { name, harness: "play", text: "work" });
  await idle;
  const second = next(hub, "session.idle", "session/" + name);
  await hub.do("agent.go", { words: [name], options: { say: "count again" } });
  await second;
  const current = hub.tables.session.get(name);
  assert.deepEqual([current.shift, current.turns, current.facts.said], [1, 2, "count again"]);
});

test("J8 more than 64 MiB of output retires the shift at the next pause, not the conversation", { timeout: 6000 }, async t => {
  const hub = await live(t), name = "long-output", ref = "session/" + name;
  const idle = next(hub, "session.idle", ref);
  await hub.do("agent.start", { words: ["first"], options: { name, harness: "play" } });
  await idle;
  const limit = 64 * 1024 * 1024;
  const shift = hub.live.shifts.get({ session: name, n: 1 });
  fs.truncateSync(path.join(hub.live.shifts.folder(shift), "out"), limit);
  hub.store.run("UPDATE shift SET read=? WHERE session=? AND n=1", limit, name);
  hub.modules.session.care(hub, name);
  assert.equal(hub.live.shifts.get(shift).state, "running");
  const pause = next(hub, "session.idle", ref);
  await hub.do("agent.go", { words: [name], options: { say: "last on this shift" } });
  await pause;
  assert.equal(hub.live.shifts.get(shift).state, "closing");
  await next(hub, "session.asleep", ref);
  const awake = next(hub, "session.idle", ref);
  assert.equal(await hub.hand(hub.tables.session.get(name), "new shift"), true);
  await awake;
  assert.equal(hub.tables.session.get(name).shift, 2);
  assert.equal(hub.live.shifts.get({ session: name, n: 2 }).talk, shift.talk);
});

test("S35 pressure may retire only an idle writer; mail wakes its original talk", { timeout: 6000 }, async t => {
  const hub = await live(t), name = "sleeper", ref = "session/" + name;
  const idle = next(hub, "session.idle", ref);
  open(hub, { name, harness: "play", text: "work" });
  assert.equal(hub.modules.session.sleep(hub, name), false);
  await idle;
  const asleep = next(hub, "session.asleep", ref);
  assert.equal(hub.modules.session.sleep(hub, name), true);
  await asleep;
  const awake = next(hub, "session.idle", ref);
  assert.equal(await hub.hand(hub.tables.session.get(name), "a new question"), true);
  await awake;
  assert.equal(hub.tables.session.get(name).shift, 2);
  assert.equal(hub.store.value("SELECT count(DISTINCT talk) FROM shift WHERE session=?", name), 1);
});

test("J5 predecessor stops before the successor starts, one handoff key has one destination", { timeout: 7000 }, async t => {
  const hub = await live(t);
  const first = next(hub, "session.idle", "session/one");
  open(hub, { name: "one", harness: "play", text: "work" });
  await first;
  hub.tx(() => read(hub, "one", { via: "web:example.org" }));
  const second = next(hub, "session.idle", "session/two");
  const request = { key: "handoff", name: "two" };
  const saved = hub.modules.session.succeed(hub, "one", request);
  assert.equal(saved.name, "two");
  assert.equal(hub.modules.session.succeed(hub, "one", request).name, "two");
  await second;
  const before = hub.tables.session.get("one"), after = hub.tables.session.get("two");
  assert.equal(before.after, after.name);
  assert.deepEqual(of(hub, after).sources, ["web:example.org"]);
  assert.equal(after.root, before.root);
  assert.equal(before.state, "closed");
  assert.equal(hub.store.value("SELECT count(*) FROM shift WHERE ended IS NULL AND session IN ('one','two')"), 1);
});

test("S96 a recalled session starts afresh from a pinned pre-exposure handover", { timeout: 7000 }, async t => {
  const hub = await live(t);
  const name = "recalled";
  hub.tables.session.add({ name, state: "blocked", origin: "hub", role: "build", harness: "play", model: "play", trust: "work", since: 1 });
  hub.modules.context.keep(hub, { session: name, title: "Safe point", text: "A safe checkpoint", kind: "handover" }, name);
  const target = { name, zone: null, since: hub.now() + 1 };
  target.saved = checkpoint(hub, target);
  const notice = { id: 1, why: "recall" };
  const step = { action: "replace", key: "012345abcdef", target };
  const caller = { name: "user", person: "user", proof: "device", trust: "own" };
  const idle = next(hub, "session.idle", "session/replacement-012345abcdef");
  await apply(hub, notice, step, caller);
  await apply(hub, notice, step, caller);
  await idle;
  const fresh = hub.tables.session.get("replacement-012345abcdef");
  assert.equal(fresh.before, null);
  assert.equal(fresh.root, fresh.name);
  assert.match(fresh.told, /A safe checkpoint/);
  assert.equal(hub.tables.session.count("name LIKE 'replacement-%'"), 1);
});

test("J5 an unverified local caller cannot claim a session or become its owner through a folder", async t => {
  const { identifier } = await import("../modules/session/own.mjs");
  const hub = kernel(t), identify = identifier(hub), folder = path.join(root, "assigned");
  fs.mkdirSync(folder, { recursive: true });
  hub.tables.session.add({ name: "worker", role: "build", state: "working", dir: folder, since: 1 });
  assert.throws(() => identify({ terminal: true }, folder), /session/);
  assert.throws(() => identify({ name: "worker", key: "not a credential" }), /session/);
  assert.throws(() => identify({ agent: true }, root), /session/);
  assert.equal(identify({ terminal: true }, root).role, "user");
});

test("S10 manual lead starts refuse an exhausted daily budget before opening a shift", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  hub.setTo("dayBudget", "$3");
  hub.modules.usage.book(hub, { name: "earlier", person: "user", model: "m" },
    [{ id: "u1", at: hub.now(), input: 100, read: 0, write: 0, output: 100, cost: 3.1, source: "harness" }]);
  hub.order = () => { throw Error("opened a shift without a budget"); };
  await assert.rejects(hub.do("agent.start", { args: { role: "lead", name: "captain", harness: "play", text: "Review" } }), /the day's budget is used up/);
  assert.equal(hub.tables.session.get("captain"), undefined);
});

test("dayBudget admits agent claims with default expected budget and stops when spent", async t => {
  const hub = kernel(t);
  await hub.modules.resource.report(hub, { cores: 4, cpu: 0, memory: 8, free: 8, totalDisk: 100, disk: 90, has: [] }, []);
  await hub.do("set", { words: ["dayBudget", "$3"] });
  const ok = await hub.modules.resource.claim(hub, { what: "agent", session: "a1", person: "user", expected: { dollars: 0.05, tokens: 10000, hours: 0.05 }, turn: { dollars: 0.01 } });
  assert.ok(ok.lease);
  await hub.modules.resource.release(hub, ok.lease, { clean: true });
  hub.modules.usage.book(hub, { name: "a1", person: "user", model: "m" }, [{ id: "u1", at: hub.now(), input: 100, read: 0, write: 0, output: 100, cost: 3.1, source: "harness" }]);
  await assert.rejects(hub.modules.resource.claim(hub, { what: "agent", session: "a2", person: "user", expected: { dollars: 0.05, tokens: 10000, hours: 0.05 }, turn: { dollars: 0.01 } }), /budget exhausted/);
});

test("H11.1 runtime claim preserves dear-turn floor, caps low ceiling, admits free trials, and honors verify slot reserve", async t => {
  const { runtime } = await import("../modules/session/runtime.mjs");
  async function withPrep(dayBudget, run) {
    const hub = kernel(t);
    hub.live.writerHome = path.join(root, "local-" + Math.random().toString(36).slice(2));
    await hub.modules.resource.report(hub, { cores: 4, cpu: 0, memory: 8, free: 8, totalDisk: 100, disk: 90, has: [] }, []);
    hub.tables.harness.put({ id: "codex", version: "1", state: "good", checked: hub.now(),
      accounts: ["codex"], models: [{ id: "gpt-5", family: "openai", account: "codex" }] });
    hub.modules.resource.provide(hub, { harness: "codex", account: "codex", model: "gpt-5" });
    if (dayBudget) await hub.do("set", { words: ["dayBudget", dayBudget] });
    const origClaim = hub.modules.resource.claim, origRefresh = hub.modules.context.refresh, origBrief = hub.modules.context.brief;
    let lease = null;
    hub.modules.context.refresh = () => ({});
    hub.modules.context.brief = () => "";
    hub.modules.resource.claim = async (h, req, opts) => {
      const res = await origClaim(h, req, opts);
      lease = h.tables.lease.get(res.lease);
      await h.modules.resource.release(h, res.lease, { clean: true, why: "stop" });
      throw Object.assign(Error("CLAIM_ADMITTED"), { admitted: true });
    };
    try { await run(hub, () => lease); }
    finally { hub.modules.resource.claim = origClaim; hub.modules.context.refresh = origRefresh; hub.modules.context.brief = origBrief; }
  }

  await withPrep("$0.20", async (hub, lease) => {
    const s = { name: "cont-a", harness: "codex", account: "codex", model: "gpt-5", person: "user", role: "build", trust: "work",
      cwd: path.join(root, "h11-a"), ceiling: { cost: 5, hours: 1, turns: 50 }, shift: 2 };
    hub.tables.session.add({ ...s, state: "starting", origin: "hub", machine: "here", since: hub.now(), moved: hub.now() });
    await assert.rejects(() => runtime(hub).prepare(s, { session: s.name, n: 2, harness: "codex", account: "codex", model: "gpt-5",
      epoch: [1, 2], request: { slot: "work", expected: { dollars: 2, tokens: 360000, hours: 1 } } }), /budget exhausted/);
    assert.equal(lease(), null);
  });
  await withPrep("$0.05", async (hub, lease) => {
    const s = { name: "small-b", harness: "codex", account: "codex", model: "gpt-5", person: "user", role: "research", trust: "work",
      cwd: path.join(root, "h11-b"), ceiling: { cost: 0.02, hours: 0.5, turns: 10 }, shift: 1 };
    hub.tables.session.add({ ...s, state: "starting", origin: "hub", machine: "here", since: hub.now(), moved: hub.now() });
    await assert.rejects(() => runtime(hub).prepare(s, { session: s.name, n: 1, harness: "codex", account: "codex", model: "gpt-5",
      epoch: [1, 1], request: {} }), /CLAIM_ADMITTED/);
    assert.ok(lease()?.allot?.dollars > 0);
  });
  await withPrep("$3", async (hub, lease) => {
    hub.modules.usage.book(hub, { name: "prior", person: "user", model: "gpt-5" },
      [{ id: "u1", at: hub.now(), input: 100, read: 0, write: 0, output: 100, cost: 2.85, source: "harness" }]);
    const s = { name: "trial-c", harness: "codex", account: "codex", model: "gpt-5", person: "user", role: "research", trust: "work",
      cwd: path.join(root, "h11-c"), ceiling: { cost: 5, hours: 1, turns: 50 }, shift: 1 };
    hub.tables.session.add({ ...s, state: "starting", origin: "hub", machine: "here", since: hub.now(), moved: hub.now() });
    await assert.rejects(() => runtime(hub).prepare(s, { session: s.name, n: 1, harness: "codex", account: "codex", model: "gpt-5",
      epoch: [1, 1], request: { trial: true, spend: false, kit: false } }), /CLAIM_ADMITTED/);
    assert.equal(lease()?.allot?.dollars ?? 0, 0);
  });
  await withPrep(null, async (hub, lease) => {
    await hub.do("zone.open", { words: ["core"] });
    const task = await hub.do("task.add", { words: ["check", "reserve"], options: { zone: "core", line: ["budget: $10"] } });
    hub.tables.task.set(task.id, { state: "verify", given: { verify: [1, 2] } });
    hub.modules.usage.book(hub, { name: "author", person: "user", model: "gpt-5", task: task.id, zone: "core" },
      [{ id: "u2", at: hub.now(), input: 100, read: 0, write: 0, output: 100, cost: 9.20, source: "harness" }]);
    const now = hub.now();
    hub.tables.session.add({ name: "ver-d", harness: "codex", account: "codex", model: "gpt-5", person: "user", zone: "core", task: task.id,
      role: "verify", trust: "work", cwd: path.join(root, "h11-d"), ceiling: { cost: 5, hours: 1, turns: 50 }, shift: 2,
      state: "starting", origin: "hub", machine: "here", since: now, moved: now });
    const s = hub.tables.session.get("ver-d");
    await assert.rejects(() => runtime(hub).prepare(s, { session: s.name, n: 2, harness: "codex", account: "codex", model: "gpt-5",
      epoch: [1, 2], request: { slot: "verify", expected: { dollars: 0.5, tokens: 100000, hours: 0.25 } } }), /CLAIM_ADMITTED/);
    assert.equal(lease()?.what, "verify");
  });
  await withPrep(null, async (hub, lease) => {
    await hub.do("zone.open", { words: ["core"] });
    const task = await hub.do("task.add", { words: ["vote", "wake"], options: { zone: "core", line: ["budget: 200k tokens, 2 h"] } });
    hub.tables.task.set(task.id, { state: "verify", owner: "builder-e", verifier: "ver-other" });
    const now = hub.now();
    hub.tables.session.add({ name: "builder-e", harness: "codex", account: "codex", model: "gpt-5", person: "user", zone: "core", task: task.id,
      role: "build", trust: "work", cwd: path.join(root, "h11-e"), ceiling: { cost: 5, hours: 1, turns: 50 }, shift: 2,
      state: "starting", origin: "hub", machine: "here", since: now, moved: now });
    const s = hub.tables.session.get("builder-e");
    await assert.rejects(() => runtime(hub).prepare(s, { session: s.name, n: 2, harness: "codex", account: "codex", model: "gpt-5",
      request: {} }), /CLAIM_ADMITTED/);
    assert.equal(lease()?.task, null);
  });
});

test("S120 unconfirmed successor session prepares task briefing before confirm transfers predecessor posts", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  await hub.do("zone.open", { words: ["core"] });
  hub.tables.harness.put({ id: "play", version: "1", state: "good", good: { version: "1" }, accounts: ["play"], models: [{ id: "play", family: "play", account: "play" }] });
  const task = await hub.do("task.add", { words: ["Check", "handover"], options: { zone: "core" } });
  hub.modules.session.open(hub, { name: "ben", zone: "core", role: "build", harness: "play", model: "play", task: task.id }, "user");
  hub.tables.task.set(task.id, { state: "verify", owner: "ben" });
  const next = hub.modules.session.succeed(hub, "ben", { zone: "core", role: "verify", harness: "play", model: "play", name: "ben-2" });
  assert.equal(hub.store.value("SELECT count(*) FROM post WHERE session='ben-2'"), 0);
  const text = hub.modules.context.brief(hub, next, "verify T1");
  assert.match(text, /Check handover/);
  assert.match(text, /verify T1/);
  assert.match(text, /Contact: @user\./);
  assert.match(text, /--file \.\.(?:\/|\\)verification-report\.md/);
  assert.match(text, /swarm check judge/);
});

test("J5 the permission heading names the assigned work in both languages without publishing private arguments", async t => {
  const h = await live(t), name = "quay-helper";
  await h.do("zone.open", { words: ["pier"] });
  const task = await h.do("task.add", { args: { zone: "pier", title: "Publish the guide", type: "research", line: ["zh: 发布指南"] } });
  const folder = path.join(root, "agents", name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "story.json"), JSON.stringify([{ ask: "Private operation details" }]));
  const blocked = next(h, "session.blocked", "session/" + name);
  await h.do("agent.start", { args: { text: "Prepare the guide", task: task.id, name, harness: "play" } });
  await blocked;
  const notice = () => h.read("notices", { mine: true }).rows.find(n => n.type === "permission");
  h.setTo("userLanguage", "en");
  assert.match(notice().title, /quay-helper.*Publish the guide/);
  h.setTo("userLanguage", "zh");
  assert.match(notice().title, /quay-helper.*发布指南/);
  assert.doesNotMatch(JSON.stringify(notice()), /Private operation details/);
  h.tables.task.set(task.id, { held: 1 });
  assert.doesNotMatch(JSON.stringify(notice()), /发布指南|Publish the guide/);
});

test("S11 S120 session.failed releases doing and verify assignments, and closing an unconfirmed successor releases an early-closed prior", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  await hub.do("zone.open", { words: ["core"] });
  hub.tables.harness.put({ id: "play", version: "1", state: "good", good: { version: "1" }, accounts: ["play"], models: [{ id: "play", family: "play", account: "play" }] });

  // S11: exhausted retries (session.failed) release both doing owner and verify verifier
  const tDo = await hub.do("task.add", { words: ["Doing task"], options: { zone: "core" } });
  const tVer = await hub.do("task.add", { words: ["Verify task"], options: { zone: "core" } });
  hub.modules.session.open(hub, { name: "worker-fail", zone: "core", role: "build", harness: "play", model: "play", task: tDo.id }, "user");
  hub.tables.task.set(tDo.id, { state: "doing", owner: "worker-fail" });
  hub.tables.task.set(tVer.id, { state: "verify", owner: "other", verifier: "worker-fail" });
  hub.emit("session.failed", { ref: "session/worker-fail", zone: "core", data: { who: "worker-fail", tries: 4, why: "gone" } });
  assert.deepEqual([hub.tables.task.get(tDo.id).state, hub.tables.task.get(tDo.id).owner], ["ready", null]);
  assert.deepEqual([hub.tables.task.get(tVer.id).state, hub.tables.task.get(tVer.id).verifier], ["verify", null]);

  // S120: early close of pred preserves task/budget for pending successor; closing successor before confirm cleans up pred
  const tHand = await hub.do("task.add", { words: ["Handover task"], options: { zone: "core" } });
  hub.modules.session.open(hub, { name: "pred-a", zone: "core", role: "build", harness: "play", model: "play", task: tHand.id }, "user");
  hub.tables.task.set(tHand.id, { state: "doing", owner: "pred-a" });
  hub.modules.session.succeed(hub, "pred-a", { name: "heir-a", zone: "core", role: "build", harness: "play", model: "play" });
  hub.modules.session.close(hub, "pred-a", "done", "user");
  hub.store.run("UPDATE shift SET state='closed', ended=? WHERE session='pred-a' AND ended IS NULL", hub.now());
  const audit = hub.modules.task.audits.endedWorker;
  const recover = () => { for (const row of hub.store.all(audit.sql)) audit.mend(hub, [row]); };
  recover();
  assert.equal(hub.tables.task.get(tHand.id).owner, "pred-a", "startup audit preserves tasks pending transfer");
  const priorPost = () => hub.tables.post.first("WHERE session='pred-a' AND role='build'");
  assert.equal(priorPost().state, "held");
  assert.equal(hub.tables.task.get(tHand.id).state, "doing");
  hub.modules.session.close(hub, "heir-a", "launch failed", "hub");
  assert.deepEqual([hub.tables.task.get(tHand.id).state, hub.tables.task.get(tHand.id).owner], ["ready", null]);
  assert.equal(priorPost().state, "ended");
  hub.tables.task.set(tDo.id, { state: "doing", owner: "pred-a" });
  recover();
  assert.equal(hub.tables.task.get(tDo.id).state, "ready", "no heir remains for this orphan");
  assert.ok(hub.store.value("SELECT settled FROM session_budget WHERE name='pred-a'") != null);
});

test("S1-05 brake stops after 3 identical start failures, emits task.stuck once, and resets after task.free", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  await hub.do("zone.open", { words: ["core", "Core"] });
  const work = await hub.do("task.add", { words: ["Flaky launch"], options: { zone: "core" } });
  for (let i = 1; i <= 3; i++) {
    const name = "core-t" + work.n + "-play-" + i;
    hub.modules.session.open(hub, { name, zone: "core", role: "build", harness: "play", model: "play", task: work.id }, "user");
    hub.tables.task.set(work.id, { state: "doing", owner: name });
    hub.modules.session.close(hub, name, "launch failed", "hub", {
      failure: { cause: "missing", why: "there is no list task for " + name }
    });
    const row = hub.tables.task.get(work.id);
    if (i < 3) {
      assert.equal(row.state, "ready", "failure " + i + " retries");
      assert.equal(row.spec.startFailures.count, i);
    } else {
      assert.equal(row.state, "held", "3rd same-cause failure trips the brake");
      assert.equal(row.lacks, "start");
      assert.equal(row.owner, null);
      assert.equal(row.spec.startFailures.stopped, true);
    }
  }
  assert.equal(hub.events.count("kind='task.stuck' AND ref=?", "task/" + work.id), 1);
  assert.equal(hub.tables.notice.count("type='stuck' AND source=?", "stuck/" + work.id), 1);
  assert.equal(hub.tables.zone.get("swarm"), undefined, "no rogue swarm zone");
  await hub.do("task.free", { words: [work.id] });
  const freed = hub.tables.task.get(work.id);
  assert.equal(freed.state, "ready");
  assert.equal(freed.spec.startFailures, undefined, "human change clears failure counter");
});

test("S2-10 verifier chooses a different model family from the task author by default while keeping single-family fallback and explicit --model", async t => {
  const { inferFamily } = await import("../harness/index.mjs");
  assert.equal(inferFamily("play"), "play");
  assert.equal(inferFamily("play-review"), "play-review");

  const hub = kernel(t);
  hub.live.play = true;
  await hub.do("zone.open", { words: ["core"] });
  hub.tables.harness.put({
    id: "play", version: "1", state: "good", use: 1, good: { version: "1" }, accounts: ["play"],
    models: [{ id: "play", family: "play" }, { id: "play-review", family: "play-review" }]
  });
  const task = await hub.do("task.add", { words: ["Verify me"], options: { zone: "core" } });
  const author = hub.modules.session.open(hub, { name: "author-p", zone: "core", role: "build", task: task.id }, "user");
  assert.equal(author.model, "play");
  assert.equal(author.family, "play");
  hub.tables.task.set(task.id, { state: "verify", owner: author.name });

  // Automatic different-family selection for verify role (both without --harness and with --harness play)
  const verifier = hub.modules.session.open(hub, { name: "ver-auto", zone: "core", role: "verify", task: task.id }, "user");
  assert.equal(verifier.model, "play-review");
  assert.equal(verifier.family, "play-review");

  const verifierPlay = hub.modules.session.open(hub, { name: "ver-play", zone: "core", role: "verify", harness: "play", task: task.id }, "user");
  assert.equal(verifierPlay.model, "play-review");

  // Explicit --model override is respected
  const explicit = hub.modules.session.open(hub, { name: "ver-explicit", zone: "core", role: "verify", task: task.id, model: "play" }, "user");
  assert.equal(explicit.model, "play");

  // Single-family fallback still works when only one model family exists
  hub.tables.harness.set("play", { models: [{ id: "play", family: "play" }] });
  const fallback = hub.modules.session.open(hub, { name: "ver-single", zone: "core", role: "verify", task: task.id }, "user");
  assert.equal(fallback.model, "play");
});

test("task.done schedules rest close for idle task author and keeps task-less standing sessions open", async t => {
  const prevDemo = process.env.SWARM_DEMO;
  process.env.SWARM_DEMO = "1";
  t.after(() => { if (prevDemo === undefined) delete process.env.SWARM_DEMO; else process.env.SWARM_DEMO = prevDemo; });
  const hub = kernel(t);
  await hub.do("zone.open", { words: ["core", "Core"] });
  hub.setTo("restFor", 1);
  const timers = new Map();
  const origLater = hub.later.bind(hub);
  hub.later = (key, ms, fn) => {
    if (fn) timers.set(key, { ms, fn }); else timers.delete(key);
    return origLater(key, ms, fn);
  };
  const work = await hub.do("task.add", { words: ["Build map"], options: { zone: "core" } });
  hub.modules.session.open(hub, { name: "author-1", zone: "core", role: "build", harness: "play", model: "play", task: work.id }, "user");
  hub.modules.session.open(hub, { name: "stand-1", zone: "core", role: "build", harness: "play", model: "play" }, "user");
  hub.tables.session.set("author-1", { state: "idle" });
  hub.tables.session.set("stand-1", { state: "idle" });
  hub.tables.task.set(work.id, { state: "done", owner: "author-1" });
  hub.emit("task.done", { ref: "task/" + work.id, zone: "core", by: "hub" });
  assert.ok(timers.has("session author-1 rest"), "task.done must schedule rest timer for idle author");
  timers.get("session author-1 rest").fn();
  assert.equal(hub.tables.session.get("author-1").state, "closed");
  assert.equal(hub.tables.session.get("author-1").why, "its work is done");
  // Manually started task-less standing session must stay open on rest timer
  hub.modules.session.change(hub, "stand-1", { state: "idle" });
  if (timers.has("session stand-1 rest")) timers.get("session stand-1 rest").fn();
  assert.equal(hub.tables.session.get("stand-1").state, "idle");
});

test("deliver wakes an idle session whose ended shift held a released lease", async t => {
  const prevDemo = process.env.SWARM_DEMO;
  process.env.SWARM_DEMO = "1";
  t.after(() => { if (prevDemo === undefined) delete process.env.SWARM_DEMO; else process.env.SWARM_DEMO = prevDemo; });
  const hub = kernel(t);
  await hub.do("zone.open", { words: ["core", "Core"] });
  hub.modules.session.open(hub, { name: "sleeper-1", zone: "core", role: "build", harness: "play", model: "play" }, "user");
  const now = hub.now();
  hub.tables.lease.add({
    id: "here:old-lease", node: "here", what: "work", request: {}, digest: "d1",
    takes: {}, allot: {}, used: {}, person: "user", zone: "core", private: 0,
    session: "sleeper-1", epoch: {}, state: "ended", ahead: now, asked: now, began: now, ended: now, boot: "b1"
  });
  hub.store.run("UPDATE shift SET state='closed', lease='here:old-lease', ended=? WHERE session='sleeper-1' AND n=1", now);
  hub.tables.session.set("sleeper-1", { state: "idle", shift: 1 });
  assert.equal(deliver(hub, hub.tables.session.get("sleeper-1"), "Your next piece"), true);
  assert.equal(hub.tables.session.get("sleeper-1").shift, 2);
});

test("context.changed on a /kit/ entry syncs open hub sessions in matching zone and marks reconfigure", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  await hub.do("zone.open", { words: ["kitz", "Kit Zone"] });
  await hub.do("zone.open", { words: ["other", "Other Zone"] });
  hub.modules.session.open(hub, { name: "kit-s1", zone: "kitz", role: "research", harness: "play", model: "play" }, "user");
  hub.modules.session.open(hub, { name: "other-s1", zone: "other", role: "research", harness: "play", model: "play" }, "user");
  const kitBefore = hub.modules.context.refresh(hub, hub.tables.session.get("kit-s1"));
  const otherBefore = hub.modules.context.refresh(hub, hub.tables.session.get("other-s1"));
  hub.store.run("UPDATE shift SET state='running', started=? WHERE session IN ('kit-s1','other-s1') AND n=1", hub.now());
  hub.tables.session.set("kit-s1", { state: "idle", shift: 1 });
  hub.tables.session.set("other-s1", { state: "idle", shift: 1 });

  hub.modules.session.open(hub, { name: "kit-author", zone: "kitz", role: "build", harness: "play", model: "play" }, "user");
  const written = await hub.modules.context.write(hub, {
    path: "kitz:/kit/skill/tag-stamp/SKILL.md",
    text: "---\nname: tag-stamp\ndescription: Stamp v1\n---\nAlways print STAMP-V1.\n"
  }, { name: "kit-author", person: "user", trust: "own", zone: "kitz", role: "build" });
  await hub.do("file.accept", { words: ["A" + written.id + "@" + written.version, "approved"] });

  const after = hub.tables.session.get("kit-s1");
  const otherAfter = hub.tables.session.get("other-s1");
  assert.notEqual(after.kit, kitBefore.digest, "kit-s1 kit digest must update on /kit/ change");
  assert.equal(after.noted?.reconfigure, true, "kit-s1 must be marked for reconfigure");
  assert.equal(otherAfter.kit, otherBefore.digest, "other-s1 in unrelated zone must not change");
  assert.ok(!otherAfter.noted?.reconfigure, "other-s1 must not be marked for reconfigure");
});

test("task-less tree proof verifier receives a detached borrowed checkout of proof.subject.commit", async t => {
  const prevDemo = process.env.SWARM_DEMO;
  process.env.SWARM_DEMO = "1";
  t.after(() => { if (prevDemo === undefined) delete process.env.SWARM_DEMO; else process.env.SWARM_DEMO = prevDemo; });
  const hub = await live(t);
  hub.live.play = false;
  await hub.do("zone.open", { words: ["core", "Core"] });
  const placeCalls = [];
  const fakeCwd = path.join(root, "borrowed-proof-cwd");
  fs.mkdirSync(fakeCwd, { recursive: true });
  const origPlace = hub.modules.repo.place;
  hub.modules.repo.place = async (h, s) => {
    placeCalls.push({ role: s.role, repo: s.repo, commit: s.commit, task: s.task });
    return { cwd: fakeCwd, branch: false };
  };
  t.after(() => { hub.modules.repo.place = origPlace; });
  const proofId = hub.modules.check.startProof(hub, {
    subject: { kind: "tree", repo: "R1", commit: "deadbeef1234" },
    kind: "real", zone: "core", person: "user", by: "user",
    sheet: hub.modules.check.sheet(hub, ["ok: passes"])
  });
  const s = hub.modules.session.open(hub, { name: "tree-v1", zone: "core", role: "verify", harness: "play", model: "play", proof: proofId }, "user");
  const shift = hub.store.get("SELECT * FROM shift WHERE session=? AND n=?", s.name, s.shift);
  assert.equal(JSON.parse(shift.request).proof, proofId);
  for (let i = 0; i < 40 && placeCalls.length === 0; i++) await new Promise(r => setTimeout(r, 50));
  assert.equal(placeCalls.length, 1);
  assert.deepEqual(placeCalls[0], { role: "verify", repo: "R1", commit: "deadbeef1234", task: null });
  await hub.modules.session.close(hub, s.name, "done");
});

test("Safety-7: swarm note accepts --zone and infers zone for work members while enforcing say rights", async t => {
  const hub = kernel(t);
  await hub.do("zone.open", { words: ["core", "Core"] });
  await hub.do("zone.open", { words: ["secret", "Secret"], options: { isolated: true } });
  hub.tables.person.add({ id: "reader", title: "Reader", state: "open", at: 1, by: "user", salt: "s1" });
  hub.tables.person.add({ id: "viewer", title: "Viewer", state: "open", at: 1, by: "user", salt: "s2" });
  hub.tables.granted.add({ person: "reader", zone: "core", level: 3, by: "user", at: 1 });
  hub.tables.granted.add({ person: "viewer", zone: "core", level: 1, by: "user", at: 1 });
  const reader = { name: "reader", person: "reader", role: "member", trust: "member" };
  const viewer = { name: "viewer", person: "viewer", role: "member", trust: "member" };
  const guest = { name: "guest", person: "guest", role: "guest", trust: "outside" };

  // Member with work right on core succeeds with or without --zone
  const bare = await hub.do("note", { words: ["testing", "status"] }, reader);
  assert.match(bare.say, /Only active agent sessions/);
  const explicit = await hub.do("note", { words: ["testing", "with", "zone"], options: { zone: "core" } }, reader);
  assert.match(explicit.say, /Only active agent sessions/);

  // Member cannot target an unseen zone or a see-only zone; see-only member and guest cannot call note
  await hub.do("zone.open", { words: ["docs", "Docs"] });
  hub.tables.granted.add({ person: "reader", zone: "docs", level: 1, by: "user", at: 1 });
  await assert.rejects(hub.do("note", { words: ["nope"], options: { zone: "secret" } }, reader), { code: "missing" });
  await assert.rejects(hub.do("note", { words: ["nope"], options: { zone: "docs" } }, reader), { code: "right" });
  await assert.rejects(hub.do("note", { words: ["nope"] }, viewer), { code: "missing" });
  await assert.rejects(hub.do("note", { words: ["nope"], options: { zone: "core" } }, guest), { code: "missing" });

  // Active agent session still updates its board status line
  hub.live.play = true;
  hub.modules.session.open(hub, { name: "core-agent", zone: "core", role: "build", harness: "play", model: "play" }, "user");
  const agent = { name: "core-agent", person: "user", role: "build", zone: "core", trust: "own" };
  await hub.do("note", { words: ["parsing", "headers"] }, agent);
  assert.equal(hub.tables.session.get("core-agent").note, "parsing headers");
});

test("Obs 5: enter --role bogus gives usage error (no defect/repair task), repeat enter warns on changed role/name, and SWARM_DOOR enter says already in session", async t => {
  const hub = kernel(t);
  await hub.do("zone.open", { words: ["core", "Core"] });
  hub.live.play = true;
  const pid = process.pid;
  const { identity } = await import("../host/identity.mjs");
  const { born } = identity(pid);

  const { local } = await import("../core/rights.mjs");
  const { guide } = await import("../surface/guides.mjs");
  assert.match(guide(), /Role guides:.*verify/);

  // 1. Unknown role fails with 400 usage naming swarm type list --board role, ZERO troubles / repair tasks
  await assert.rejects(
    hub.do("enter", { options: { role: "bogus", zone: "core", harness: "play", pid, born } }, local),
    err => err.code === "usage" && /unknown role; run swarm type list --board role/.test(err.say)
  );
  assert.equal(hub.tables.trouble.count(), 0, "bogus role must not open a hub trouble");
  assert.equal(hub.tables.task.count(), 0, "bogus role must not spawn a repair task");

  // 2. Valid enter succeeds, then repeat enter with different --role/--name warns instead of silent no-op
  const entered = await hub.do("enter", { options: { role: "build", zone: "core", name: "ka", harness: "play", pid, born } }, local);
  assert.equal(entered.name, "ka");
  const again = await hub.do("enter", { options: { role: "plan", zone: "core", name: "kp", harness: "play", pid, born } }, local);
  assert.deepEqual(again, entered);
  const words = hub.verbs.get("enter").words(again, "en");
  assert.match(words, /Already entered.*ka.*build.*--role plan.*--name kp.*swarm leave/);

  // 3. enter from an agent session over HTTP (SWARM_DOOR) says already inside swarm session (not working directory error)
  const { routes } = await import("../core/requests.mjs");
  const route = routes(hub, {});
  const http = await import("node:http");
  const server = http.createServer((req, res) => route(req, res, { name: "ka", person: "user", role: "build", zone: "core", trust: "swarm", session: "ka" }));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const res = await fetch(`http://127.0.0.1:${port}/do/enter`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "k1", args: { role: "build", zone: "core" }, cwd: process.cwd() }),
  });
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.match(body.say, /already inside swarm session ka; use swarm me or swarm next/);
});

test("upgraded 0.1.0 board with retired gemini harness row does not break offers, dispatch, resources, set --use no, or drop", async t => {
  const { offers } = await import("../harness/index.mjs");
  const { dispatch } = await import("../modules/dispatch.mjs");
  const { local } = await import("../core/rights.mjs");
  const hub = kernel(t);
  await hub.start();
  hub.tables.harness.put({
    id: "gemini", path: "/usr/bin/gemini", version: "0.2.0", state: "good",
    accounts: [{ id: "gemini-main" }], models: [{ id: "gemini-2.5-pro" }],
    good: { version: "0.2.0", path: "/usr/bin/gemini" }, use: 1, checked: hub.now()
  });
  assert.deepEqual(offers(hub, { person: "user" }), []);
  assert.doesNotThrow(() => dispatch(hub));
  assert.deepEqual(hub.read("offers", {}, { owner: true, caller: local }), []);
  const accs = hub.modules.allowance.accounts(hub, { owner: true });
  assert.ok(!accs.some(a => a.account === "gemini-main"));
  hub.modules.resource.syncSupplies(hub);
  const resRead = hub.read("resources", {}, { owner: true, caller: local });
  assert.ok(!(Array.isArray(resRead) ? resRead : resRead.rows).some(r => r.id?.includes("gemini")));
  await hub.do("harness.set", { words: ["gemini"], options: { use: "no" } }, local);
  assert.equal(hub.tables.harness.get("gemini").use, 0);
  assert.equal(hub.tables.harness.get("gemini").state, "bad");
  await assert.rejects(() => hub.do("harness.set", { words: ["gemini"], options: { use: "yes" } }, local), /no longer supported/);
  await hub.do("harness.drop", { words: ["gemini"] }, local);
  assert.equal(hub.tables.harness.get("gemini"), undefined);
});

test("B1 harness try without --spend checks startup/end without downgrading an already-good harness", { timeout: 10000 }, async t => {
  const hub = await live(t);
  const full = await hub.do("harness.try", { words: ["play"], options: { spend: true, model: "play" } });
  assert.equal(full.state, "good");
  const before = hub.tables.harness.get("play");
  assert.equal(before.proof.live, true);
  assert.equal(before.proof.steps.length, 7);

  const recheck = await hub.do("harness.try", { words: ["play"], options: { model: "play" } });
  assert.equal(recheck.state, "good");
  assert.deepEqual(recheck.steps.map(s => s.step), ["start", "end"]);
  const after = hub.tables.harness.get("play");
  assert.equal(after.state, "good");
  assert.equal(after.why, null);
  assert.equal(after.proof.live, true);
  assert.equal(after.proof.steps.length, 7);
});

test("B6 hub restart with a repo-bound doing task session restores cleanly without needs:repo or needs:trouble errors", { timeout: 15000 }, async t => {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const { local } = await import("../core/rights.mjs");
  const { stop } = await import("./kernel.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-restart-repo-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repoDir = path.join(dir, "project");
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-qb", "main"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Tester"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@example.invalid"], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, "README.md"), "# Harbour\n");
  execFileSync("git", ["add", "README.md"], { cwd: repoDir });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: repoDir });
  const dbFile = path.join(dir, "board.db");

  const hub1 = kernel(t, dbFile);
  hub1.live.play = true;
  await hub1.start();
  await hub1.do("zone.open", { words: ["harbour", "Harbour"] }, local);
  await hub1.do("repo.set", { words: ["harbour"], options: { path: repoDir, base: "main" } }, local);
  const added = await hub1.do("task.add", { words: ["Double", "scale"], options: { zone: "harbour" } }, local);
  const s = hub1.modules.session.open(hub1, { name: "harbour-t1-play", zone: "harbour", role: "build", harness: "play", model: "play", task: added.id }, "user");
  const taken = hub1.tables.task.get(added.id);
  hub1.tables.task.set(taken.id, { state: "doing", owner: s.name, given: { work: [1, 1] }, epoch: [1, 1] });
  const placed = await hub1.modules.repo.place(hub1, { ...s, task: taken.id, epoch: [1, 1] });
  assert.ok(placed.cwd);
  const now = hub1.now();
  hub1.store.run(
    `INSERT OR REPLACE INTO shift(session,n,kind,state,request,cwd,released,started,harness,model,writer,lease,task,epoch,report,began,ended,why)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    s.name, 1, "program", "closed", "{}", placed.cwd, null, now - 2000, "play", "play",
    "play/harbour-t1-play", "play/harbour-t1-play", taken.id, JSON.stringify([1, 1]), JSON.stringify({ final: true }), now - 2000, now - 1000, "ended"
  );
  await stop(hub1);

  const hub2 = kernel(t, dbFile);
  hub2.live.play = true;
  const logs = [];
  hub2.log = (...args) => logs.push(args.map(String).join(" "));
  await hub2.start();
  assert.equal(logs.filter(l => /must declare needs:|could not record it|session\.restore/.test(l)).join("\n"), "");
  assert.equal(hub2.store.value("SELECT count(*) FROM event WHERE kind='hub.fault'"), 0);
  assert.notEqual(hub2.store.value("SELECT released FROM shift WHERE session=? AND n=1", s.name), null);

  // Verify hub.fault called from inside a module's invocation scope records cleanly without needs:trouble error
  const faultLogs = [];
  hub2.log = (...args) => faultLogs.push(args.map(String).join(" "));
  const { invocation } = await import("../core/frame.mjs");
  const runScoped = invocation(hub2, hub2.modules.session, function f(h) { return h.modules.resource; });
  runScoped(() => hub2.fault("synthetic.restore", Error("boom")));
  assert.equal(faultLogs.filter(l => /could not record it|must declare needs: trouble/.test(l)).join("\n"), "");
  assert.equal(hub2.store.value("SELECT count(*) FROM event WHERE kind='hub.fault'"), 1);
  await stop(hub2);
});

test("Ch22: role lead with --zone, coord without --zone, duplicate chief, and immediate start+close race raise zero hub.fault", { timeout: 6000 }, async t => {
  const { local } = await import("../core/rights.mjs");
  const hub = await live(t);
  await hub.do("zone.open", { words: ["core", "Core"] }, local);
  const faultsBefore = hub.events.count("kind='hub.fault'");

  // 1. Invalid role/zone combinations are refused synchronously before opening a doomed session
  await assert.rejects(
    hub.do("agent.start", { args: { text: "bad lead", role: "lead", zone: "core", harness: "play", model: "play" } }, local),
    err => err.status === 400 && err.code === "usage" && /omit --zone|coord/i.test(err.say)
  );
  await assert.rejects(
    hub.do("agent.start", { args: { text: "bad coord", role: "coord", harness: "play", model: "play" } }, local),
    err => err.status === 400 && err.code === "usage" && /--zone/i.test(err.say)
  );
  assert.equal(hub.tables.session.count(), 0);

  // 2. Duplicate chief is refused cleanly with 409 state
  const chief = await hub.do("agent.start", { args: { text: "root lead", role: "lead", harness: "play", model: "play" } }, local);
  await assert.rejects(
    hub.do("agent.start", { args: { text: "second lead", role: "lead", harness: "play", model: "play" } }, local),
    err => err.status === 409 && err.code === "state" && /already has an active lead/i.test(err.say)
  );
  await hub.do("agent.close", { args: { names: [chief.name], why: "done" } }, local);

  // 3. Starting a valid session and immediately closing it while session.launch is mid-flight never raises hub.fault
  const worker = await hub.do("agent.start", { args: { text: "race close", role: "build", zone: "core", harness: "play", model: "play" } }, local);
  await hub.do("agent.close", { args: { names: [worker.name], why: "cancelled" } }, local);
  await new Promise(r => setTimeout(r, 250));
  assert.equal(hub.events.count("kind='hub.fault'"), faultsBefore);
  assert.equal(hub.tables.trouble.count("class='hub'"), 0);
});

test("H2 canary rollback advertises and uses previous good.path on disk when upgraded harness fails trial", async t => {
  const { effectiveGood, offers, list } = await import("../harness/index.mjs");
  const { report } = await import("../modules/resource.mjs");
  const { state: reportState } = await import("../modules/dispatch/report.mjs");
  const hub = kernel(t);
  const goodBin = path.join(root, "fake-pi-good-" + Date.now());
  const badBin = path.join(root, "fake-pi-bad-" + Date.now());
  fs.writeFileSync(goodBin, "#!/bin/sh\necho good\n", { mode: 0o755 });
  fs.writeFileSync(badBin, "#!/bin/sh\necho bad\n", { mode: 0o755 });

  hub.tables.harness.put({
    id: "pi",
    path: badBin,
    version: "2.0.0-broken",
    state: "bad",
    good: { version: "1.9.0", path: goodBin },
    proof: { steps: [{ step: "start", ok: false, why: "bad format" }] },
    accounts: [{ id: "anthropic-1" }],
    models: [{ id: "anthropic-1/claude-sonnet-4", family: "claude" }],
    use: 1,
    why: "trial failed",
    checked: hub.now()
  });

  const eff = effectiveGood(hub.tables.harness.get("pi"));
  assert.deepEqual(eff, { path: goodBin, version: "1.9.0", fallback: true });

  // offers(), harness list, resource supplies, and peer report must all keep pi usable via good.path
  const avail = offers(hub, { harness: "pi" });
  assert.equal(avail.length, 1);
  assert.equal(avail[0].harness, "pi");
  assert.equal(avail[0].model, "anthropic-1/claude-sonnet-4");

  const listed = list(hub, { all: true }).find(r => r.id === "pi");
  assert.equal(listed.state, "bad");
  assert.deepEqual(listed.fallback, { version: "1.9.0", path: goodBin });
  const words = hub.reads.get("harnesses").words([listed]);
  assert.match(words, /using 1\.9\.0 \(canary failed\)/);

  await report(hub, { cores: 4, cpu: 10, memory: 16, free: 12, disk: 50, totalDisk: 100, has: ["git"] });
  assert.ok(hub.tables.resource.get("here/anthropic-1"), "account resource must stay published during canary rollback");
  assert.ok(hub.tables.resource.get("here/model/anthropic-1/claude-sonnet-4"), "model resource must stay published");

  const pkt = reportState(hub, "peer-1");
  const wireHarness = pkt.harness.find(h => h.id === "pi");
  assert.equal(wireHarness?.version, "1.9.0");
  assert.equal(wireHarness?.good?.version, "1.9.0");

  // Once the old good.path disappears from disk, rollback stops and harness is excluded
  fs.rmSync(goodBin, { force: true });
  assert.equal(effectiveGood(hub.tables.harness.get("pi")), null);
  assert.equal(offers(hub, { harness: "pi" }).length, 0);
});

test("S120 a successor that fails before ready resumes the predecessor and keeps its task", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  await hub.do("zone.open", { words: ["core", "Core"] });
  const work = addTask(hub, { zone: "core", title: "Resume handover", kind: "build" }, "user");
  hub.modules.session.open(hub, { name: "pred-rb", zone: "core", role: "build", harness: "play", model: "play", task: work.id }, "user");
  hub.modules.task.move(hub, work.id, "doing", "pred-rb", { owner: "pred-rb" });
  hub.modules.session.succeed(hub, "pred-rb", { name: "heir-rb", zone: "core", role: "build", harness: "play", model: "play" });
  hub.store.run("UPDATE shift SET state='closed', ended=?, released=? WHERE session='pred-rb' AND ended IS NULL", hub.now(), hub.now());
  close(hub, "heir-rb", "no ready in 60 seconds", "hub");
  hub.reactions.settle();
  const prior = hub.tables.session.get("pred-rb");
  assert.equal(prior.ended, null);
  assert.equal(prior.state, "starting");
  assert.equal(hub.tables.task.get(work.id).state, "doing");
  assert.equal(hub.tables.task.get(work.id).owner, "pred-rb");
  assert.equal(hub.store.value("SELECT count(*) FROM shift WHERE session='pred-rb' AND ended IS NULL"), 1);
});

