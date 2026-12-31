import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { join } from "node:path";
import { kernel, root } from "./kernel.mjs";
import { connect } from "orbit-swarm/client";
import { table } from "../core/table.mjs";
import { parse } from "../surface/line.mjs";
import { alone } from "../core/ledger.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";
import { access, local, may, ticket } from "../core/rights.mjs";
import { surface, observe } from "../modules/surface.mjs";

function fixture(t) {
  const hub = kernel(t).use(surface);
  hub.now = () => 1000;
  hub.door = name => "fixture/" + name;
  openZone(hub, "core", {}, "user");
  openZone(hub, "docs", {}, "user");
  openZone(hub, "lab", { isolated: true }, "user");
  openZone(hub, "lab.child", {}, "user");
  return hub;
}

function invoke(hub, cmd, args, caller = local) {
  return hub.tx(() => hub.verbs.get("program." + cmd).run(hub, args, caller));
}

test("J4 state is always composed in the reader's own window, including counts and titles", async t => {
  const hub = fixture(t);
  addTask(hub, { title: "visible work", zone: "core" }, "user");
  addTask(hub, { title: "restricted work", zone: "lab" }, "user");
  hub.tables.person.add({ id: "alice", at: 1, salt: "a" });
  hub.tables.granted.add({ person: "alice", zone: "*", level: 2, by: "user", at: 1 });
  const member = await hub.do("state", { args: {} }, { name: "alice", person: "alice", trust: "member", json: true });
  assert.doesNotMatch(JSON.stringify(member), /restricted work|"lab"/);
  assert.ok(member.tasks.some(t => t.title === "visible work"));
  assert.equal(member.counts.tasks.open, 1);
});

test("M1.3 the state summary adds only the isolated name and open state to a granted root lead", async t => {
  const hub = fixture(t);
  hub.tables.session.add({ name: "chief", role: "lead", state: "working", since: 1 });
  hub.tables.post.add({ session: "chief", zone: "", role: "lead", chiefRole: "lead", state: "held", since: 1 });
  hub.tables.zone.set("lab", { title: "hidden title" });
  addTask(hub, { title: "hidden work", zone: "lab" }, "user");
  const chief = { name: "chief", person: "user", trust: "own", role: "lead" };
  const read = args => hub.do("state", { args }, chief);
  const before = await read({});
  hub.tables.granted.add({ person: "lead", zone: "lab", level: 4, by: "user", at: 1, until: 1005 });
  const state = await read({});
  assert.deepEqual(state.zones.filter(z => z.id === "lab"), [{ id: "lab", state: "open" }]);
  assert.deepEqual(state.counts, before.counts);
  assert.doesNotMatch(JSON.stringify(state), /hidden title|hidden work|lab\.child/);
  assert.match(surface.reads.state.words(state), /lab.*open/);
  assert.ok(!(await read({ zone: "core" })).zones.some(z => z.id === "lab"));
  hub.now = () => 1005;
  assert.ok(!(await read({})).zones.some(z => z.id === "lab"));
});

test("J4 settings list shows the declaration, board-wide settings reject --zone, omission resets", async t => {
  const hub = fixture(t);
  const before = hub.setting("programDays");
  hub.tables.person.add({ id: "alice", title: "Alice", state: "open", salt: "a", at: hub.now() });
  hub.tables.granted.add({ person: "alice", zone: "core", level: 5, by: "user", at: hub.now() });
  const alice = { name: "alice", person: "alice", role: "member", trust: "member", proof: "device" };
  await assert.rejects(hub.do("set", { args: { name: "programDays", value: "10", zone: "core" } }, local), { code: "usage" });
  await assert.rejects(hub.do("set", { args: { name: "dayBudget", value: "$999999", zone: "core" } }, alice), { code: "usage" });
  await hub.do("set", { args: { name: "programDays", value: "10" } }, local);
  assert.equal(hub.setting("programDays"), 10);
  await hub.do("set", { args: { name: "programDays" } }, local);
  assert.equal(hub.setting("programDays"), before);
  const result = await hub.do("setting.list", { args: { words: "programDays" } }, local);
  assert.deepEqual(result.rows.map(s => [s.name, s.value, s.preset]), [["programDays", before, before]]);
  await assert.rejects(hub.do("set", { args: { name: "programDays", value: "500" } }, local), /90/);
});

test("S127 the local owner issues a program through the checked call path; retry never discloses a second credential", async t => {
  const hub = fixture(t);
  hub.localLedger = alone(hub);
  const request = { args: { name: "triage", zone: ["core"], right: "say", ends: 86400000 }, key: "issue-1" };
  const bot = await hub.do("program.add", request, local);
  assert.equal(bot.door, "fixture/triage");
  const commands = table(hub, { visible: () => true });
  assert.match(commands.functions.find(f => f.name === "program.add").usage, /--ends:time=90d/);
  const token = now => ({ key: "issue-2", args: parse(commands, [
    "program", "add", "scribe", "--zone", "core", "--token", "--once", "issue-2"
  ], { now }).args });
  assert.deepEqual(token(1000), token(4000));
  const receipt = await hub.do("program.add", token(1000), local);
  assert.ok(receipt.token);
  assert.equal(receipt.ends, 1000 + 90 * 86400000);
  hub.now = () => 4000;
  await assert.rejects(hub.do("program.add", token(4000), local), e => e.code === "again" && e.message.includes("already issued"));
  assert.equal(hub.tables.device.count("kind='program' AND session='scribe'"), 1);
  const ledger = hub.localLedger;
  assert.equal(ledger.writer("session", hub.tables.session.get("triage")), ledger.group);
  assert.equal(ledger.writer("session", { origin: "hub", hub: ledger.name }), ledger.name);
  await hub.do("program.set", { key: "change", args: { name: "triage", right: "work" } }, local);
  await hub.do("program.drop", { key: "drop", args: { name: "scribe" } }, local);
  assert.equal(hub.tables.device.first("WHERE session='scribe'").state, "cut");
});

test("S127 a bot receives only its own questions and answers through its assigned door", async t => {
  const hub = fixture(t);
  hub.door = name => join(root, name);
  const task = addTask(hub, { id: "parser", title: "Read the file", zone: "core" }, "user");
  await hub.start();
  const add = name => hub.do("program.add", { args: { name, zone: ["core"], right: "say" } }, local);
  const { door } = await add("triage");
  await add("sibling");
  await hub.live.programDoors.settled();
  using bot = await connect({ door });
  const ask = to => hub.do("ask", { args: { zone: "core", text: "@" + to + " Is T" + task.number + " ready?" } }, { ...local, json: true });
  await ask("sibling");
  const target = await ask("triage");
  const messages = bot.follow({ mine: true, kind: ["message.sent"], from: 0, limit: 1 },
    { signal: AbortSignal.timeout(1400) });
  const [event] = await Array.fromAsync(messages);
  assert.equal(event.ref, "message/" + target.id);
  const mail = await bot.read("message", { n: event.ref.split("/")[1] });
  assert.equal(mail.type, "question");
  assert.equal(mail.zone, "core");
  const id = /\bT\d+\b/.exec(mail.text)[0];
  const current = await bot.read("task", { id });
  assert.equal(current.zone, mail.zone);
  const reply = await bot.do("answer", { n: mail.id, text: id + ": " + current.state }, { once: "answer-" + mail.id });
  assert.equal(hub.tables.message.get(reply.id).sender, "triage");
  assert.equal(hub.tables.message.get(target.id).state, "done");
  await assert.rejects(bot.do("task.take", { id }), { status: 404 });
  await assert.rejects(bot.read("tasks", { zone: "docs" }), { status: 404 });
});

test("S127 a program cannot reserve rights that its creator may acquire later", t => {
  const hub = fixture(t);
  hub.tables.person.add({ id: "alice", at: 1, salt: "a" });
  hub.tables.granted.add({ person: "alice", zone: "core", level: 1, by: "user", at: 1 });
  const who = { name: "alice", person: "alice", trust: "member" };
  const save = (cmd, right) => invoke(hub, cmd, { name: "reader", zone: ["core"], right }, who);
  assert.throws(() => save("add", "work"), { status: 404 });
  save("add", "see");
  assert.throws(() => save("set", "say"), { status: 404 });
  assert.equal(hub.tables.program.get("reader").level, 1);
});

test("S127 each program has its own named zones, a fixed cap and an expiry, never a person's authority", t => {
  const hub = fixture(t);
  const add = (name, zone, more) => invoke(hub, "add", { name, zone: [zone], ...more });
  assert.throws(() => add("docs", "core"), /name/);
  assert.throws(() => add("triage", "lab.child"), /zone/);
  assert.throws(() => add("triage", "core", { ends: 91 * 86400000 }), /90/);
  const bot = add("triage", "core", { ends: 2000 });
  assert.equal(bot.door, "fixture/triage");
  const identity = { name: "triage", person: "user", trust: "swarm" };
  assert.equal(may(hub, identity, "say", "core"), true);
  assert.equal(may(hub, identity, "work", "core"), false);
  assert.equal(may(hub, identity, "see", "docs"), false);
  assert.throws(() => invoke(hub, "set", { name: "triage", right: "work" }, identity), /person/);
  assert.throws(() => invoke(hub, "set", { name: "triage", zone: ["lab"] }), /zone/);
  hub.now = () => 2000;
  assert.throws(() => access(hub, identity), { status: 403 });
});

test("S127 a rotated bearer word is shown once, never kept in device or program rows, and a drop cuts existing readers", t => {
  const hub = fixture(t);
  const first = invoke(hub, "add", { name: "bot", zone: ["core"], token: true });
  const lookup = token => hub.tables.device.first("WHERE pin=?", hash("sha256", token, "hex"));
  const device = lookup(first.token);
  assert.ok(device);
  const entries = JSON.stringify([hub.tables.device.all(), hub.tables.program.all(), hub.tables.session.all()]);
  assert.equal(entries.includes(first.token), false);
  const bot = { person: "user", name: "bot", trust: "swarm", end: device.id };
  const valid = ticket(hub, bot);
  const second = invoke(hub, "set", { name: "bot", token: true });
  assert.notEqual(first.token, second.token);
  assert.equal(lookup(first.token), undefined);
  assert.equal(valid(), false);
  assert.throws(() => access(hub, bot), { status: 403 });
  const active = { ...bot, end: lookup(second.token).id };
  assert.ok(may(hub, active, "say", "core"));
  invoke(hub, "drop", { name: "bot" });
  assert.throws(() => access(hub, active), { status: 403 });
  assert.equal(lookup(second.token), undefined);
});

test("S125 guesses pair only with success by the same principal, filter out private words and count retries once", t => {
  const hub = fixture(t);
  const bots = ["one", "two"].map(name => {
    invoke(hub, "add", { name, zone: ["core"] });
    return { name, person: "user", trust: "swarm", zone: "core" };
  });
  for (const bot of bots) observe(hub, bot, { key: "a", name: "task.finish", code: "unknown" });
  for (const bot of bots) {
    observe(hub, bot, { key: "b", name: "task.hand" });
    observe(hub, bot, { key: "b", name: "task.hand" });
  }
  observe(hub, bots[0], { name: "privatevalue", key: "privatekey", code: "unknown" });
  observe(hub, bots[1], { name: "say", dry: true, code: "usage" });
  observe(hub, bots[1], { name: "say", code: "right" });
  observe(hub, bots[1], { name: "program.add", code: "usage" });
  const rows = hub.reads.get("misses").run(hub, {}, local);
  assert.equal(rows.rows.find(r => r.said === "task finish" && r.meant === "task hand").n, 2);
  assert.equal(rows.total, 5);
  assert.doesNotMatch(JSON.stringify(hub.store.all("SELECT * FROM miss")), /privatevalue|privatekey|program add|"(one|two)"/);
});
