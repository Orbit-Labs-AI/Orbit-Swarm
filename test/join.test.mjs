import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, renameSync } from "node:fs";
import { join } from "node:path";
import { kernel, root, stop } from "./kernel.mjs";
import { add as commitFile, fixture, git as localGit } from "./repo-fixture.mjs";
import { dispatch } from "../modules/dispatch.mjs";
import { stop as stopShift } from "../host/process.mjs";
import { local } from "../core/rights.mjs";
import { dispatchProgram } from "../surface/program.mjs";
import { joinServer, leaveServer } from "../surface/join.mjs";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { connect } from "orbit-swarm/client";
import http from "node:http";
import { commandServer, pageServer, Program } from "../core/http.mjs";
import { login } from "../core/door.mjs";
import { WEB } from "../core/paths.mjs";
import { snapshot } from "../core/requests.mjs";
import { command as invoke } from "../surface/command.mjs";

async function board(t) {
  const hub = kernel(t);
  hub.tables.zone.add({ id: "docs", title: "Documents", opened: 1 });
  const info = await hub.do("public.on", { args: { url: "tls://127.0.0.1:0", port: 0 } }, local);
  t.after(() => hub.live.closePublic?.());
  const invite = async (name, confirm) => {
    const { code } = await hub.do("member.invite", { args: { name, zone: ["docs"], confirm } }, local);
    return code;
  };
  return { hub, info, invite };
}

test("S60 a member page records the visit on its serving hub, not for the owner or a background shelf", { timeout: 6000 }, async t => {
  const { hub, invite } = await board(t);
  const folder = mkdtempSync(join(root, "away-"));
  await dispatchProgram(["join", await invite("reader", false), "--store", "file"], { root: folder });
  const member = kernel(t, join(folder, "state", "board.db"));
  await member.modules.node.start(member);
  t.after(() => member.modules.node.stop(member));
  let now = hub.now();
  hub.now = () => now;
  const caller = { name: "reader", person: "reader", csrf: "page" };
  await snapshot(member, { ...caller, csrf: null }, {});
  const seen = who => hub.store.value("SELECT page_active_at FROM bell_state WHERE person=?", who);
  assert.ok(seen("reader") == null);
  const from = now;
  assert.equal((await snapshot(member, caller, {})).away, null);
  assert.equal(seen("reader"), from);
  now += 3 * 3600000;
  assert.deepEqual((await snapshot(member, caller, {})).away, { from, to: now });
  assert.ok(seen("user") == null);
});

test("S89 M4.5 real streamed tasks and opened files survive a disconnect; queued messages replay once", { timeout: 7000 }, async t => {
  const { hub: server, invite } = await board(t);
  server.tables.zone.add({ id: "vault", title: "Vault", state: "open", isolated: 1, opened: server.now() });
  const folder = mkdtempSync(join(root, "shelf-"));
  await dispatchProgram(["join", await invite("reader", false), "--name", "desk", "--store", "file"], { root: folder });
  const member = kernel(t, join(folder, "state", "board.db"));
  const { node } = member.modules;
  await node.start(member);
  t.after(() => node.stop(member));
  const door = join(root, "shelf.sock"), commands = commandServer(member);
  commands.listen(door);
  await once(commands, "listening");
  t.after(() => { commands.closeAllConnections(); commands.close(); });
  const client = await connect({ door });
  t.after(() => client.close());
  const cached = Promise.withResolvers(), flush = member.flushed.bind(member);
  t.mock.method(member, "flushed", async () => {
    await flush();
    if (member.store.value("SELECT 1 FROM shelf WHERE who='reader' AND ref LIKE 'task/%'")) cached.resolve();
  });
  await server.do("task.add", { words: ["Read on the train"], options: { zone: "docs" } });
  await server.do("write", { args: { where: "docs:/read.md", text: "Saved text" } }, local);
  const task = server.tables.task.first("WHERE zone='docs'"), id = "T" + task.number;
  const what = ["A" + server.tables.artifact.first("WHERE zone='docs'").id];
  const path = ["docs:/read.md"];
  assert.equal((await client.do("read", { what: path })).text, "Saved text");
  assert.equal((await client.read("task", { id })).title, task.title);
  await cached.promise;
  const detail = node.record(server, "task/" + task.id, { id: task.id, n: task.number, title: task.title,
    related: [{ title: "Confidential", zone: "vault" }], edges: [{ why: "Private reason" }] });
  assert.doesNotMatch(JSON.stringify(detail.row), /Confidential|Private reason/);
  await node.stop(member);
  await client.refresh();
  const copy = await client.do("task.show", { id });
  assert.equal(copy.title, task.title);
  assert.match((await client.do("task.show", { id }, { form: { as: "words" } })).text, /Offline copy saved.*\n.*Read on the train/);
  assert.ok(copy.offline && copy.asOf > 0);
  const taskPage = await client.read("task", { id });
  assert.ok(taskPage.offline && taskPage.asOf === copy.asOf && taskPage.title === task.title);
  const filePage = await client.read("artifact", { what });
  assert.ok(filePage.offline && filePage.asOf > 0 && filePage.text === "Saved text");
  assert.equal((await client.read("artifact", { id: what[0] })).text, filePage.text);
  await assert.rejects(client.read("artifact", { id: what[0], version: 1 }), { status: 503 });
  assert.equal((await client.do("read", { what })).text, "Saved text");
  const byPath = await client.do("read", { what: path });
  assert.equal(byPath.text, filePage.text);
  assert.equal(byPath.asOf, filePage.asOf);
  assert.equal(byPath.offline, true);
  for (const word of ["docs:/never-opened.md", "docs:/read.md#missing", "docs:/read.md@1"]) {
    await assert.rejects(client.do("read", { what: [word] }), { status: 503 });
  }
  assert.equal(client.table.functions.some(fn => fn.name === "member.invite"), false);
  for (const text of ["first note", "second note"]) {
    const receipt = await client.do("say", { text, to: ["@user"], zone: "docs" }, { key: text.split(" ")[0] });
    assert.ok(receipt.queued);
  }
  assert.equal(server.tables.message.count("sender='reader'"), 0);
  await node.start(member);
  assert.deepEqual(server.tables.message.all("WHERE sender='reader' ORDER BY id").map(m => m.text), ["first note", "second note"]);
  assert.equal(member.store.value("SELECT count(*) FROM outbox WHERE state='done'"), 2);
});

test("M2 M7 a node joins offline, reconnects with its key after restart, and reports its own state", { timeout: 7000 }, async t => {
  const { hub: server, invite } = await board(t);
  const folder = mkdtempSync(join(root, "member-")), file = join(folder, "state", "board.db");
  const code = await invite("ana", false);
  const env = { ...process.env, SWARM_ROOT: folder, SWARM_HOME: root };
  const { stdout } = await promisify(execFile)(process.execPath, ["bin/swarm", "join", code, "--name", "desk", "--store", "file", "--json"], { env, timeout: 5000 });
  const result = JSON.parse(stdout);
  assert.equal(result.device, "ana.desk");
  assert.equal(result.person, "ana");
  assert.equal(stdout.includes(code), false);
  const member = kernel(t, file);
  t.after(() => member.modules.node.stop(member));
  await member.modules.node.start(member);
  assert.equal(member.live.node.device, "ana.desk");
  const first = await member.live.memberClient.request("read", { read: "people" });
  assert.deepEqual(first.rows.map(r => r.id), ["user", "ana"]);
  assert.equal(server.store.value("SELECT count(*) FROM lease_report WHERE node='ana.desk'"), 1);
  assert.equal(member.tables.person.count(), 0);
  const binding = member.store.get("SELECT * FROM node_identity");
  assert.equal(binding.turn, 1);
  assert.equal(server.tables.attached.get("ana.desk").turn, 1);
  member.modules.node.stop(member);
  await stop(member);
  server.tables.attached.set("ana.desk", { turn: 6 });
  const again = kernel(t, file);
  t.after(() => again.modules.node.stop(again));
  await again.modules.node.start(again);
  assert.equal(again.store.value("SELECT turn FROM node_identity"), 7);
  assert.equal(server.tables.attached.get("ana.desk").turn, 7);
  const door = join(root, "member.sock"), commands = commandServer(again);
  commands.listen(door);
  await once(commands, "listening");
  t.after(() => { commands.closeAllConnections(); commands.close(); });
  const cli = await connect({ door });
  t.after(() => cli.close());
  const roster = await cli.do("member.list", {});
  assert.deepEqual(roster.rows.map(r => r.id), ["user", "ana"]);
  assert.equal(roster.rows[0].role, "owner");
  assert.equal(roster.rows[0].deviceCount, 0);
  assert.equal(typeof roster.seq, "string");
  assert.equal(cli.table.functions.some(f => f.name === "public.on"), false);
  const boot = await cli.read("boot");
  assert.equal(typeof boot.seq, "string");
  assert.equal(boot.seen, undefined);
  const page = await cli.read("events", { through: boot.seq });
  assert.ok(Array.isArray(page.rows));
  assert.ok(page.rows.every(row => typeof row.seq === "string"));
  const issued = await cli.do("member.invite", { name: "ana" });
  assert.equal(issued.code.startsWith("swarm1-"), true);
  assert.equal(server.tables.invite.count("person='ana'"), 2);
  assert.equal(again.tables.invite.count(), 0);
  for (const command of ["harness.check", "harness.list", "key.list", "key.add", "secret.allow", "secret.list"])
    assert.equal(cli.table.functions.some(fn => fn.name === command), true, command);
  assert.equal(again.live.memberClient.remote(again.verbs.get("run"), { task: "T1" }), true);
  assert.equal(again.live.memberClient.remote(again.verbs.get("run"), { on: "bea.desk" }), true);
  assert.equal(again.live.memberClient.remote(again.verbs.get("run"), { on: "ana.desk" }), false);
  const lines = server.live.memberLines;
  assert.equal(lines.has("ana.desk"), true);
  again.answer("mail", async function* (body, from) {
    yield { text: body.text, origin: from.end, trust: from.trust };
    yield { done: true };
  });
  const rows = await Array.fromAsync(server.ask("ana.desk", "mail", { text: "hello", from: "other" }));
  assert.deepEqual(rows, [{ text: "hello", origin: "here", trust: "swarm" }, { done: true }]);
  again.answer("agent", async function* () { throw Object.assign(Error("not shared"), { status: 403 }); });
  await assert.rejects(Array.fromAsync(server.ask("ana.desk", "agent", {})), { status: 403, message: "not shared" });
});

test("M2 a confirmed node resumes without storing a raw invitation or assuming a new identity", { timeout: 6000 }, async t => {
  const { hub, invite } = await board(t), folder = mkdtempSync(join(root, "waiting-"));
  const code = await invite("bea", true);
  const command = () => dispatchProgram(["join", code, "--name", "desk", "--store", "file"], { root: folder });
  const waiting = await command();
  assert.match(waiting.json.waits, /^\d{3} \d{3}$/);
  assert.equal(hub.tables.person.get("bea"), undefined);
  await hub.do("member.allow", { args: { who: "bea", code: waiting.json.waits.replace(" ", "") } }, local);
  const open = await command();
  assert.equal(open.json.device, "bea.desk");
  assert.equal(hub.tables.device.count("person='bea'"), 1);
  assert.equal(JSON.stringify(open).includes("PRIVATE KEY"), false);
});

test("M2.1 a mismatched server certificate leaves the invitation usable; a running board cannot leave or join", async t => {
  const { hub, invite } = await board(t), folder = join(root, "wrong-pin"), file = join(folder, "state/board.db");
  const code = await invite("ana", false), store = "file";
  const body = Buffer.from(code.slice(7), "base64url");
  body[0] ^= 1;
  await assert.rejects(joinServer(file, { code: "swarm1-" + body.toString("base64url"), store }), { status: 401 });
  assert.equal(hub.tables.device.count(), 0);
  assert.equal((await joinServer(file, { code, store })).device, "ana.laptop");
  const active = kernel(t, file);
  await assert.rejects(leaveServer(file), { status: 409 });
  await assert.rejects(joinServer(file, { code, store }), { status: 409 });
  assert.equal(active.tables.node_line.get(1).state, "open");
  assert.equal(hub.tables.device.get("ana.laptop").state, "open");
});

test("M2 rejecting a spent invitation leaves a fresh installation ready for a new one", async t => {
  const { invite } = await board(t), first = await invite("ana", false);
  const joinAt = (code, folder) => dispatchProgram(["join", code, "--store", "file"], { root: join(root, folder) });
  await joinAt(first, "already");
  await assert.rejects(joinAt(first, "retry"), error => error.error === "right" && error.status === 403);
  const next = await joinAt(await invite("bea", false), "retry");
  assert.equal(next.json.person, "bea");
});

test("M2 enrollment and permission changes refresh the window without closing a healthy command line", async t => {
  const { hub: server, invite } = await board(t), folder = join(root, "active");
  const code = await invite("ana", false);
  await dispatchProgram(["join", code, "--name", "desk", "--store", "file"], { root: folder });
  const h = kernel(t, join(folder, "state", "board.db"));
  t.after(() => h.modules.node.stop(h));
  await h.modules.node.start(h);
  const client = h.live.memberClient, line = server.live.memberLines.get("ana.desk");
  const ask = (verb, args, key) => client.request("do", { verb, args, key });
  server.live.public.pages = true;
  server.live.public.url = "https://board.example.test";
  assert.equal(client.remote(h.verbs.get("open"), { phone: true }), true);
  assert.equal(client.remote(h.verbs.get("open"), { phone: false }), false);
  const link = await ask("open", { phone: true }, "phone-page");
  assert.match(link.data.url, /^https:\/\/board\.example\.test\/enter#/);
  await assert.rejects(ask("open", {}, "local-only"), { status: 403 });
  const inviteSelf = await ask("member.invite", { name: "ana", confirm: true }, "invite");
  const waiting = await dispatchProgram(["join", inviteSelf.data.code, "--name", "phone", "--store", "file"], { root: join(root, "phone") });
  const confirmed = await ask("member.allow", { who: "ana.phone", code: waiting.json.waits.replace(" ", "") }, "allow");
  assert.equal(confirmed.data.allowed, true);
  assert.equal(server.live.memberLines.get("ana.desk") === line, true);
  await server.do("member.grant", { args: { person: "ana", zone: ["docs"], right: "see" } }, local);
  const before = await client.commands();
  assert.equal(before.has("read"), true);
  assert.equal(before.has("write"), false);
  await server.do("member.grant", { args: { person: "ana", zone: ["docs"], right: "work" } }, local);
  assert.equal((await client.commands()).has("write"), true);
  const saved = await ask("write", { where: "docs:/example.md", text: "member body" }, "write");
  assert.ok(saved.data.id);
  const file = await client.request("read", { read: "artifact", args: { what: ["docs:/example.md"] } });
  assert.equal(file.text, "member body");
  await assert.rejects(ask("write", { where: "docs:/other.md", source: "/elsewhere" }, "path"), { status: 404 });
  assert.equal(server.live.memberLines.get("ana.desk") === line, true);
  client.stop();
  await assert.rejects(client.commands(), { status: 503 });
});

test("M2 server leave confirms the cut using the original key and affects no other device", { timeout: 6000 }, async t => {
  const { hub, invite } = await board(t), folder = join(root, "departing");
  const code = await invite("ana", false);
  await dispatchProgram(["join", code, "--name", "desk", "--store", "file"], { root: folder });
  const person = { person: "ana", name: "ana", trust: "member", proof: "device", end: "ana.desk" };
  const another = await hub.do("member.invite", { args: { name: "ana" } }, person);
  await dispatchProgram(["join", another.code, "--name", "other", "--store", "file"], { root: join(root, "other") });
  const env = { ...process.env, SWARM_ROOT: folder, SWARM_HOME: root };
  const { stdout } = await promisify(execFile)(process.execPath, ["bin/swarm", "server", "leave", "--json"], { env, timeout: 4000 });
  assert.equal(JSON.parse(stdout).device, "ana.desk");
  assert.equal(hub.tables.device.get("ana.desk").state, "cut");
  assert.equal(hub.tables.device.get("ana.other").state, "open");
  const left = kernel(t, join(folder, "state", "board.db"));
  assert.equal(left.tables.node_line.count(), 0);
  assert.equal(left.store.value("SELECT count(*) FROM node_window"), 0);
});

test("M2 cut before confirmation is terminal and local history remains available offline", async t => {
  const { hub, invite } = await board(t), folder = join(root, "cut-early");
  await dispatchProgram(["join", await invite("bea", true), "--name", "desk", "--store", "file"], { root: folder });
  await hub.do("member.cut", { args: { who: "bea.desk" } }, local);
  const member = kernel(t, join(folder, "state", "board.db"));
  t.after(() => member.modules.node.stop(member));
  await member.modules.node.start(member);
  assert.equal(member.tables.node_line.get(1).state, "cut");
  assert.equal(member.dueAt("member line"), undefined);
});

test("M2 an offline member installation retains its local command table", async t => {
  const { hub, invite } = await board(t), folder = join(root, "offline");
  await dispatchProgram(["join", await invite("ana", false), "--store", "file"], { root: folder });
  await hub.live.closePublic();
  const member = kernel(t, join(folder, "state", "board.db"));
  t.after(() => member.modules.node.stop(member));
  await member.modules.node.start(member);
  const socket = commandServer(member), door = join(root, "offline.sock");
  socket.listen(door);
  await once(socket, "listening");
  t.after(() => { socket.closeAllConnections(); socket.close(); });
  const cli = await connect({ door });
  t.after(() => cli.close());
  assert.ok(cli.table.functions.some(f => f.name === "log.list"));
  assert.ok(Array.isArray(await cli.do("log", { limit: 5 })));
  await assert.rejects(cli.do("member.list", {}), { status: 503 });
});

test("M2 leave tries the other authenticated address and can rejoin a clean node", async t => {
  const { hub, invite } = await board(t), folder = join(root, "failover"), file = join(folder, "state", "board.db");
  const enroll = async name => dispatchProgram(["join", await invite(name, false), "--name", "desk", "--store", "file"], { root: folder });
  await enroll("ana");
  const h = kernel(t, file), [at] = h.tables.node_line.get(1).at;
  h.tables.node_line.set(1, { at: [{ ...at, pin: "0".repeat(64) }, at] });
  await stop(h);
  assert.equal((await leaveServer(file)).device, "ana.desk");
  assert.equal(hub.tables.device.get("ana.desk").state, "cut");
  assert.equal((await enroll("bea")).json.device, "bea.desk");
});

test("M2 leaving while awaiting confirmation withdraws only this device and cannot activate the person", async t => {
  const { hub, invite } = await board(t), folder = join(root, "withdraw"), file = join(folder, "state", "board.db");
  const reply = await dispatchProgram(["join", await invite("ana", true), "--name", "desk", "--store", "file"], { root: folder });
  assert.equal((await leaveServer(file)).state, "cut");
  assert.equal(hub.tables.device.get("ana.desk").state, "cut");
  assert.equal(hub.tables.person.get("ana"), undefined);
  await assert.rejects(hub.do("member.allow", { args: { who: "ana.desk", code: reply.json.waits.replace(" ", "") } }, local));
});

test("M4.1 M4.2 M4.3 M4.4 member nodes publish resources/shares/harnesses, enforce local lending, privacy, remote leases and disconnect away", { timeout: 10000 }, async t => {
  const { hub: server } = await board(t);
  server.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  server.tables.zone.add({ id: "salaries", title: "Salaries", opened: 1, isolated: 1 });
  server.live.play = true;
  await server.modules.resource.report(server, { cores: 8, cpu: 0, memory: 32, free: 24, disk: 100, totalDisk: 120, has: ["git", "clean"] }, []);

  const inviteCore = async (name) => {
    const { code } = await server.do("member.invite", { args: { name, zone: ["core"], right: "work", confirm: false } }, local);
    return code;
  };
  async function startNode(person, deviceName, folderName, code) {
    const folder = join(root, folderName);
    await dispatchProgram(["join", code ?? await inviteCore(person), "--name", deviceName, "--store", "file"], { root: folder });
    const h = kernel(t, join(folder, "state", "board.db"));
    h.live.play = true;
    await h.modules.resource.report(h, { cores: 8, cpu: 0, memory: 16, free: 12, disk: 80, totalDisk: 100, has: ["git", "clean"] }, []);
    h.tables.harness.put({ id: "play", version: "1", state: "good", good: { version: "1" }, use: 1,
      accounts: ["play"], models: [{ id: "play", family: "play", account: "play" }] });
    t.after(() => h.modules.node.stop(h));
    await h.modules.node.start(h);
    const door = join(root, folderName + ".sock"), cmd = commandServer(h);
    cmd.listen(door);
    await once(cmd, "listening");
    t.after(() => { cmd.closeAllConnections(); cmd.close(); });
    const cli = await connect({ door });
    t.after(() => cli.close());
    return { h, cli };
  }

  const a1 = await startNode("alice", "laptop", "m4-a1");
  const b1 = await startNode("bob", "bobbox", "m4-b1");

  // M4.1 / M4.2: SRV sees here + both member machines; each member sees only their own machine before lending
  const srvRes = server.read("resources").rows;
  assert.deepEqual(srvRes.map(r => r.id).sort(), ["alice.laptop", "alice.laptop/play", "bob.bobbox", "bob.bobbox/play", "here"]);
  const aRes0 = (await a1.cli.do("resource.list", {})).rows;
  assert.deepEqual(aRes0.map(r => r.id).sort(), ["alice.laptop", "alice.laptop/play"]);
  assert.equal(aRes0[0].have.cores, 8);
  const bRes0 = (await b1.cli.do("resource.list", {})).rows;
  assert.deepEqual(bRes0.map(r => r.id).sort(), ["bob.bobbox", "bob.bobbox/play"]);

  // M4.3: Alice lends alice.laptop to core locally (using device name); Bob cannot lend Alice's machine
  await assert.rejects(b1.cli.do("share.add", { id: "alice.laptop", whom: "core", most: "cores=4" }), { status: 404 });
  await assert.rejects(a1.cli.do("share.add", { id: "alice.laptop", whom: "salaries", most: "cores=2" }), { status: 404 });
  const lent = await a1.cli.do("share.add", { id: "alice.laptop", whom: "core", most: "cores=2,memory=4" });
  assert.match(lent.say, /alice.laptop/);
  // Direct member-line share.add to server is refused (only local keyboard can lend)
  await assert.rejects(a1.h.live.memberClient.request("do", { verb: "share.add", key: "forged-share",
    args: { id: "alice.laptop", whom: "core", most: "cores=2" } }), { status: 403 });

  // Bob sees alice.laptop ONLY as a lent projection (no load, have, windows, shares)
  const bRes1 = (await b1.cli.do("resource.list", {})).rows;
  assert.deepEqual(bRes1.map(r => r.id).sort(), ["alice.laptop", "bob.bobbox", "bob.bobbox/play"]);
  const seenLent = bRes1.find(r => r.id === "alice.laptop");
  assert.deepEqual(seenLent.most, { cores: 2, memory: 4 });
  assert.equal(seenLent.state, "ready");
  assert.equal(seenLent.load, undefined);
  assert.equal(seenLent.have, undefined);
  assert.equal(seenLent.shares, undefined);
  assert.equal((await b1.cli.do("share.list", {})).rows.length, 1);
  assert.equal(server.read("shares").rows.length, 1);

  // Remote lease over member line: Alice gets own lease (even private); Bob gets shared lease within ceiling, refused over ceiling or private
  const ownLease = await server.modules.resource.claim(server, {
    person: "alice", zone: "core", on: "alice.laptop", cores: 3, memory: 4, private: true, what: "run", run: 1, queue: false
  });
  assert.equal(ownLease.machine, "alice.laptop");
  await a1.h.modules.resource.release(a1.h, ownLease.lease, { clean: true });
  await ownLease.release({ clean: true });

  const bobShared = await server.modules.resource.claim(server, {
    person: "bob", zone: "core", on: "alice.laptop", cores: 2, memory: 4, walls: "clean", what: "run", run: 2, queue: false
  });
  assert.equal(bobShared.machine, "alice.laptop");
  await a1.h.modules.resource.release(a1.h, bobShared.lease, { clean: true });
  await bobShared.release({ clean: true });

  await assert.rejects(server.modules.resource.claim(server, {
    person: "bob", zone: "core", on: "alice.laptop", cores: 2, memory: 4, walls: "clean", private: true, what: "run", run: 3, queue: false
  }), /not lent/);

  await assert.rejects(server.modules.resource.claim(server, {
    person: "bob", zone: "core", on: "alice.laptop", cores: 4, memory: 4, walls: "clean", what: "run", run: 4, queue: false
  }), /not lent/);

  // M4.1 / M4.4 dispatch choices: Alice's task sees alice.laptop; Bob's private task sees ONLY bob.bobbox (never alice.laptop or here)
  const aliceTask = await a1.cli.do("task.add", { title: "Alice work", zone: "core" });
  const aliceChoice = server.read("choice", { id: aliceTask.id });
  assert.equal(aliceChoice.waits, null);
  assert.ok(aliceChoice.offers.some(o => o.machine === "alice.laptop" && !o.blocked));

  const bobPrivate = await b1.cli.do("task.add", { title: "Bob secret", zone: "core", line: ["private: yes"] });
  const bobChoice = server.read("choice", { id: bobPrivate.id });
  assert.deepEqual(bobChoice.offers.map(o => o.machine), ["bob.bobbox"]);

  // Bob cannot drop Alice's share while online
  await assert.rejects(b1.cli.do("share.drop", { id: "alice.laptop", whom: "core" }), { status: 403 });

  // Disconnecting Bob's node marks bob.bobbox away; Bob's private task waits and does NOT fall back to shared alice.laptop or here
  b1.h.modules.node.stop(b1.h);
  for (let i = 0; i < 40 && server.tables.resource.get("bob.bobbox")?.state !== "away"; i++)
    await new Promise(r => setTimeout(r, 25));
  assert.equal(server.tables.resource.get("bob.bobbox").state, "away");
  const bobAwayChoice = server.read("choice", { id: bobPrivate.id });
  assert.ok(bobAwayChoice.waits);
  assert.equal(bobAwayChoice.offers.some(o => o.machine === "alice.laptop" || o.machine === "here"), false);

  // Alice drops from A2 (remote device)
  const selfInvite = await a1.cli.do("member.invite", { name: "alice" });
  const a2 = await startNode("alice", "desk", "m4-a2", selfInvite.code);
  const stoppedNow = hub => hub.store.value("SELECT json_extract(data,'$.now') FROM event WHERE kind='share.dropped' ORDER BY seq DESC LIMIT 1");
  await a2.cli.do("share.drop", { id: "alice.laptop", whom: "core", now: true });
  assert.equal(server.read("shares").rows.length, 0);
  // Syncing A1 cleans up the remotely revoked share locally and clears share_revoked on follow-up sync
  await a1.h.live.memberClient.syncState();
  assert.equal(a1.h.tables.share.count(), 0);
  assert.equal(stoppedNow(a1.h), 1);
  await a1.h.live.memberClient.syncState();
  assert.equal(server.store.value("SELECT count(*) FROM share_revoked"), 0);
  // Alice re-lends using "here" alias and drops from A1 directly
  await a1.cli.do("share.add", { id: "here", whom: "core", most: "cores=2,memory=4" });
  assert.equal(server.read("shares").rows.length, 1);
  await a1.cli.do("share.drop", { id: "here", whom: "core", now: true });
  assert.equal(server.read("shares").rows.length, 0);
  assert.equal(stoppedNow(server), 1);

  // Hostile member state reports cannot forge foreign resource IDs or over-capacity shares
  const aliceCaller = { end: "alice.laptop", person: "alice", trust: "member" };
  assert.throws(() => server.modules.resource.receiveState(server, {
    full: true, n: 999, turn: 99, boot: "x", leases: [],
    resources: [{ id: "bob.bobbox", kind: "machine", have: { cores: 8 }, state: "ready" }]
  }, aliceCaller), /report/);
  assert.throws(() => server.modules.resource.receiveState(server, {
    full: true, n: 1000, turn: 99, boot: "x", leases: [],
    resources: [{ id: "here", kind: "machine", have: { cores: 4 }, state: "ready" }],
    shares: [{ resource: "here", whom: "core", most: { cores: 8 } }]
  }, aliceCaller), /report/);
});

test("M2.2 copying a member database without its key will not open a line or damage local work", async t => {
  const { hub, invite } = await board(t), folder = join(root, "no-key"), file = join(folder, "state", "board.db");
  await dispatchProgram(["join", await invite("ana", false), "--store", "file"], { root: folder });
  const h = kernel(t, file);
  t.after(() => h.modules.node.stop(h));
  h.tables.zone.add({ id: "mine", title: "Local only", opened: 1 });
  assert.equal("key" in h.tables.node_line.get(1).own, false);
  const fileKey = join(folder, "state", "keys.json");
  renameSync(fileKey, fileKey + ".offline");
  await h.modules.node.start(h);
  await assert.rejects(h.live.memberClient.request("read", { read: "people" }), e => e.status === 401 && /join/i.test(e.message));
  assert.equal(h.live.memberClient.online, false);
  assert.equal(h.dueAt("member line"), undefined);
  assert.equal(h.tables.zone.get("mine").title, "Local only");
  assert.equal(hub.tables.device.count("person='ana'"), 1);
});

test("M1 invited human member granted admin/work on isolated zone can add tasks while non-isolated agents get 403", async t => {
  const { hub: server } = await board(t);
  server.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  server.tables.zone.add({ id: "salaries", title: "Salaries", opened: 1, isolated: 1 });
  const { code: codeA } = await server.do("member.invite", { args: { name: "alice", zone: ["salaries"], right: "admin", confirm: false } }, local);
  const { code: codeB } = await server.do("member.invite", { args: { name: "bob", zone: ["core"], right: "work", confirm: false } }, local);
  async function connectMember(code, person, name, folderName) {
    const folder = join(root, folderName);
    const joined = await dispatchProgram(["join", code, "--name", name, "--store", "file"], { root: folder });
    if (joined.json?.waits) await server.do("member.allow", { args: { who: person + "." + name, code: joined.json.waits.replace(" ", "") } }, local);
    const h = kernel(t, join(folder, "state", "board.db"));
    t.after(() => h.modules.node.stop(h));
    await h.modules.node.start(h);
    const door = join(root, folderName + ".sock"), cmd = commandServer(h);
    cmd.listen(door);
    await once(cmd, "listening");
    t.after(() => { cmd.closeAllConnections(); cmd.close(); });
    const cli = await connect({ door });
    t.after(() => cli.close());
    return { h, cli };
  }
  const alice = await connectMember(codeA, "alice", "desk", "iso-alice");
  const bob = await connectMember(codeB, "bob", "desk", "iso-bob");
  const added = await alice.cli.do("task.add", { title: "Payroll audit", zone: "salaries" });
  assert.equal(added.state, "ready");
  assert.equal(server.tables.task.get(added.id).zone, "salaries");
  await assert.rejects(bob.cli.do("task.add", { title: "Snooping", zone: "salaries" }), e => e.status === 403 || e.status === 404);
  const { within } = await import("../modules/zone.mjs");
  assert.throws(() => within(server, { name: "a1", person: "alice", role: "build", zone: "core" }, "salaries"), { status: 403, error: "right" });
  assert.throws(() => within(server, { name: "s1", person: "alice", role: "build", zone: "salaries", boundary: "salaries" }, "core"), { status: 403, error: "right" });
  assert.throws(() => within(server, { name: "isolead", person: "user", role: "lead", zone: "salaries", trust: "swarm" }, "core"), { status: 403, error: "right" });
  server.tables.session.put({ name: "rootlead", role: "lead", state: "idle", zone: null, boundary: null, since: server.now() });
  const tIso = await server.do("task.add", { args: { title: "Iso lead test", zone: "salaries" } }, local);
  await assert.rejects(server.do("task.give", { words: ["T" + server.tables.task.get(tIso.id).number, "rootlead"] }, local), { status: 403 });
});

test("M4.3 M4.4 shared member sync preserves borrower lease, skewed remote share.drop stays revoked, and restart marks remote resources away", { timeout: 10000 }, async t => {
  const file = join(root, "m4-r10.db");
  const server = kernel(t, file);
  await server.start();
  await server.do("public.on", { args: { url: "tls://127.0.0.1:0", port: 0 } }, local);
  t.after(() => server.live.closePublic?.());
  server.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  server.live.play = true;
  await server.modules.resource.report(server, { cores: 8, cpu: 0, memory: 32, free: 24, disk: 100, totalDisk: 120, has: ["git", "clean"] }, []);
  const { code: codeA } = await server.do("member.invite", { args: { name: "alice", zone: ["core"], right: "work", confirm: false } }, local);
  const { code: codeB } = await server.do("member.invite", { args: { name: "bob", zone: ["core"], right: "work", confirm: false } }, local);

  const folderA = join(root, "m4-r10-a1");
  await dispatchProgram(["join", codeA, "--name", "laptop", "--store", "file"], { root: folderA });
  const a1 = kernel(t, join(folderA, "state", "board.db"));
  a1.live.play = true;
  await a1.modules.resource.report(a1, { cores: 8, cpu: 0, memory: 16, free: 12, disk: 80, totalDisk: 100, has: ["git", "clean"] }, []);
  t.after(() => a1.modules.node.stop(a1));
  await a1.modules.node.start(a1);
  const door = join(root, "m4-r10-a1.sock"), cmd = commandServer(a1);
  cmd.listen(door);
  await once(cmd, "listening");
  t.after(() => { cmd.closeAllConnections(); cmd.close(); });
  const cliA = await connect({ door });
  t.after(() => cliA.close());

  const folderB = join(root, "m4-r10-b1");
  await dispatchProgram(["join", codeB, "--name", "bobbox", "--store", "file"], { root: folderB });
  await cliA.do("share.add", { id: "alice.laptop", whom: "core", most: "cores=2,memory=4" });

  // 1. syncState from alice.laptop preserves bob's active shared lease
  const bobLease = await server.modules.resource.claim(server, {
    person: "bob", zone: "core", on: "alice.laptop", cores: 2, memory: 4, walls: "clean", what: "run", run: 1, queue: false
  });
  const syncReply = await a1.live.memberClient.syncState();
  assert.deepEqual(syncReply.end, []);
  assert.equal(a1.tables.lease.get(bobLease.lease).state, "held");
  await a1.modules.resource.release(a1, bobLease.lease, { clean: true });
  await bobLease.release({ clean: true });

  // 2. remote share.drop stays revoked even when member node clock is ahead of server
  await a1.modules.node.stop(a1);
  const at = server.now(), skewedAt = at + 10_000;
  server.tx(() => server.tables.device.add({ id: "alice.phone", person: "alice", state: "open", kind: "node", pin: "p2", at }));
  const nodeCaller = { name: "alice", person: "alice", trust: "member", end: "alice.laptop", proof: "device" };
  const phoneCaller = { name: "alice", person: "alice", trust: "member", end: "alice.phone", proof: "device" };
  server.modules.resource.receiveState(server, {
    full: true, n: 100, turn: 10, boot: "b-skew", leases: [],
    resources: [{ id: "here", kind: "machine", have: { cores: 4, memory: 8 }, free: { cores: 4, memory: 8 }, state: "ready" }],
    shares: [{ resource: "here", whom: "core", most: { cores: 2, memory: 4 }, at: skewedAt }]
  }, nodeCaller);
  await server.do("share.drop", { args: { id: "alice.laptop", whom: "core" } }, phoneCaller);
  assert.equal(server.tables.share.count(), 0);
  const afterDrop = server.modules.resource.receiveState(server, {
    full: true, n: 101, turn: 10, boot: "b-skew", leases: [],
    resources: [{ id: "here", kind: "machine", have: { cores: 4, memory: 8 }, free: { cores: 4, memory: 8 }, state: "ready" }],
    shares: [{ resource: "here", whom: "core", most: { cores: 2, memory: 4 }, at: skewedAt }]
  }, nodeCaller);
  assert.equal(server.tables.share.count(), 0);
  assert.equal(afterDrop.dropShares?.length, 1);

  // 3. hub restart marks disconnected remote member resources away
  assert.equal(server.tables.resource.get("alice.laptop").state, "ready");
  await server.live.closePublic?.();
  await server.close();
  server.store.close();
  const restarted = kernel(t, file);
  await restarted.start();
  assert.equal(restarted.tables.resource.get("alice.laptop").state, "away");
});

test("M4.3 M1 state report hides isolated members, rejects hostile shapes, preserves re-lend after dropShares, routes zone resources remotely, and tolerates post-commit sync drop", { timeout: 12000 }, async t => {
  const { hub: server } = await board(t);
  server.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  server.tables.zone.add({ id: "salaries", title: "Salaries", opened: 1, isolated: 1 });
  server.live.play = true;
  await server.modules.resource.report(server, { cores: 8, cpu: 0, memory: 32, free: 24, disk: 100, totalDisk: 120, has: ["git", "clean"] }, []);
  server.tables.person.add({ id: "charlie", title: "Charlie", state: "open", by: "user", at: server.now(), salt: "salt-c" });
  server.store.run("INSERT INTO granted(person,zone,level,by,at) VALUES('charlie','salaries',3,'user',?)", server.now());

  const { code: codeA } = await server.do("member.invite", { args: { name: "alice", zone: ["core"], right: "lead", confirm: false } }, local);
  async function startNode(code, name, folderName) {
    const folder = join(root, folderName);
    await dispatchProgram(["join", code, "--name", name, "--store", "file"], { root: folder });
    const h = kernel(t, join(folder, "state", "board.db"));
    h.live.play = true;
    await h.modules.resource.report(h, { cores: 8, cpu: 0, memory: 16, free: 12, disk: 80, totalDisk: 100, has: ["git", "clean"] }, []);
    t.after(() => h.modules.node.stop(h));
    await h.modules.node.start(h);
    const door = join(root, folderName + ".sock"), cmd = commandServer(h);
    cmd.listen(door);
    await once(cmd, "listening");
    t.after(() => { cmd.closeAllConnections(); cmd.close(); });
    const cli = await connect({ door });
    t.after(() => cli.close());
    return { h, cli };
  }
  const a1 = await startNode(codeA, "laptop", "w2-a1");
  const selfInv = await a1.cli.do("member.invite", { name: "alice" });
  const a2 = await startNode(selfInv.code, "desk", "w2-a2");
  const aliceCaller = { end: "alice.laptop", person: "alice", trust: "member" };

  // W2.3: re-lend immediately after remote share.drop + single syncState sticks even when A1 clock is behind
  await a1.cli.do("share.add", { id: "here", whom: "core", most: "cores=2,memory=4" });
  const realNow = a1.h.now.bind(a1.h);
  a1.h.now = () => realNow() - 2000;
  await a2.cli.do("share.drop", { id: "alice.laptop", whom: "core" });
  await a1.h.live.memberClient.syncState();
  assert.equal(a1.h.tables.share.count(), 0);
  const relend = await a1.cli.do("share.add", { id: "here", whom: "core", most: "cores=2,memory=4" });
  assert.match(relend.say, /lent/);
  assert.equal(a1.h.tables.share.count(), 1);
  assert.equal(server.read("shares").rows.length, 1);

  // W2.4: zone custom resource routes remotely while local machine stays local
  await a1.cli.do("resource.add", { name: "staging", zone: "core", jobs: 1 });
  assert.ok(server.tables.resource.get("core/staging"));
  const mc = a1.h.live.memberClient;
  assert.equal(mc.remote(a1.h.verbs.get("resource.drop"), { id: "core/staging" }), true);
  assert.equal(mc.remote(a1.h.verbs.get("resource.off"), { id: "core/staging" }), true);
  assert.equal(mc.remote(a1.h.verbs.get("resource.off"), { id: "here" }), false);
  assert.equal(mc.remote(a1.h.verbs.get("resource.off"), { id: "alice.laptop" }), false);
  await a1.cli.do("resource.drop", { id: "core/staging" });
  assert.equal(server.tables.resource.get("core/staging"), undefined);

  // W2.5: post-commit syncState error does not fail committed local resource verb (even for work-only member)
  const { code: codeB } = await server.do("member.invite", { args: { name: "bob", zone: ["core"], right: "work", confirm: false } }, local);
  const b1 = await startNode(codeB, "bobbox", "w2-b1");
  const mcB = b1.h.live.memberClient, origSync = mcB.syncState.bind(mcB);
  mcB.syncState = async () => { throw Object.assign(Error("the member line is offline"), { status: 503 }); };
  t.after(() => { mcB.syncState = origSync; });
  const res = await b1.cli.do("resource.set", { id: "here", most: "cores=4" });
  assert.equal(res.id, "here");
  assert.equal(b1.h.tables.resource.get("here").most.cores, 4);

  // W2.1: M1 person oracle blocked in applyShares
  server.modules.resource.receiveState(server, {
    full: true, n: 500, turn: 10, boot: "w2-b", leases: [],
    resources: [{ id: "here", kind: "machine", have: { cores: 8, memory: 16 }, state: "ready" }],
    shares: [{ resource: "here", whom: "@charlie", most: { cores: 1 } }, { resource: "here", whom: "@nobody", most: { cores: 1 } }]
  }, aliceCaller);
  assert.deepEqual((await a1.cli.do("share.list", {})).rows.map(s => s.whom), []);

  // W2.2: hostile shapes rejected cleanly
  for (const [n, bad] of [
    [600, { resources: [{ id: "here", kind: "machine", have: { cores: 8, ports: null }, state: "ready" }] }],
    [601, { resources: [{ id: "here/play", kind: "account", have: { jobs: 2 }, windows: [null], state: "ready" }] }],
    [602, { resources: [{ id: "here", kind: "machine", have: { cores: 8 }, state: "ready" }],
      harness: [{ id: "play", version: "1", state: "good", good: { version: "1" }, accounts: [null], models: [{ id: "play", family: "play", account: "play" }] }] }],
    [603, { resources: [{ id: "here", kind: "machine", have: { cores: 8 }, state: "ready" }],
      harness: [{ id: "play", version: "1", state: "good", good: { version: "1" }, accounts: ["play"], models: [null] }] }],
    [604, { resources: [{ id: "here", kind: "machine", have: { cores: 8 }, state: "ready" }],
      harness: [{ id: "play", version: "1", state: "good", good: { version: "1" }, accounts: ["play"], models: ["play"], can: { keeps: [123] } }] }]
  ]) assert.throws(() => server.modules.resource.receiveState(server, { full: true, n, turn: 11, boot: "w2-h", leases: [], ...bad }, aliceCaller), /report/);
});

test("M4 a member task opens a single shift on its enrolled machine, not the hub", { timeout: 12000 }, async t => {
  const { hub: server, invite } = await board(t);
  server.live.play = true;
  const folder = join(root, "m4-agent");
  await dispatchProgram(["join", await invite("alice", false), "--name", "laptop", "--store", "file"], { root: folder });
  let h;
  t.after(async () => {
    const shifts = h.live.shifts;
    shifts?.detach();
    for (const row of h.store.all("SELECT * FROM shift WHERE ended IS NULL AND pid IS NOT NULL"))
      await stopShift(shifts.folder(row), row);
    await h.modules.node.stop(h);
  });
  h = kernel(t, join(folder, "state", "board.db"));
  h.live.play = true;
  h.live.writerHome = join(folder, "local");
  await h.modules.resource.report(h, { cores: 8, cpu: 0, memory: 16, free: 12, disk: 80, totalDisk: 100, has: ["clean"] }, []);
  const offer = { harness: "play", model: "play", account: "play", family: "play" };
  h.tables.harness.put({ id: "play", version: "1", state: "good", good: { version: "1" }, use: 1, accounts: ["play"], models: [{ id: "play", ...offer }] });
  h.modules.dispatch.start(h);
  await h.modules.node.start(h);
  const alice = { name: "alice", person: "alice", trust: "member", proof: "device", end: "alice.laptop" };
  assert.equal(server.tables.resource.get("alice.laptop/play")?.kind, "account");
  const task = await server.do("task.add", { args: { title: "Do the work on the laptop", zone: "docs", line: ["on: alice.laptop", "walls: clean"] } }, alice);
  server.setTo("dispatch", true);
  dispatch(server);
  server.setTo("dispatch", false);
  const name = server.tables.task.get(task.id).owner;
  assert.ok(name, server.live.queue.get(task.id));
  const session = server.tables.session.get(name);
  assert.equal(session.machine, "alice.laptop");
  assert.equal(session.end, "alice.laptop");
  const job = server.work.table.first("WHERE kind='dispatch.agent' AND ref=?", "session/" + name);
  await server.work.wait(job.id);
  const shift = h.store.get("SELECT * FROM shift WHERE session=?", name);
  assert.ok(shift.pid);
  assert.equal(h.tables.lease.get(shift.lease).session, name);
  assert.equal(h.tables.task.count(), 0);
  assert.equal(server.store.value("SELECT count(*) FROM shift"), 0);
  const agent = await connect({ door: h.door(name) });
  try {
    const work = await agent.read("task", { id: task.id });
    assert.equal(work.title, "Do the work on the laptop");
    await assert.rejects(agent.do("share.add", { id: "here", whom: "*", most: "cores=1" }));
    assert.equal(h.tables.share.count(), 0);
  } finally { agent.close(); }
  await assert.rejects(Array.fromAsync(server.ask("alice.laptop", "agent", {
    action: "end", name, id: shift.lease, epoch: [999, 1]
  })), { status: 403 });
  assert.equal(h.tables.lease.get(shift.lease).state, "held");
  server.modules.session.close(server, name, "done");
  const stop = server.work.table.first("WHERE kind='dispatch.end' AND ref=?", "session/" + name);
  await server.work.wait(stop.id);
  assert.equal(h.tables.lease.get(shift.lease).state, "ended");
  assert.ok(h.tables.session.get(name).ended);

  server.setTo("dispatch", true);
  const proof = server.modules.check.startProof(server, {
    subject: { kind: "entry", place: "docs:/plan.md", version: 1, digest: "abc" }, kind: "real",
    zone: "docs", person: "alice", by: "alice", sheet: server.modules.check.sheet(server, ["clear: Steps are clear"])
  });
  server.setTo("dispatch", false);
  const [invitee] = server.tables.proof.get(proof).asked;
  assert.ok(invitee, "the device owner should have a verifier");
  const review = "session/" + invitee.agent;
  await server.work.wait(server.work.table.first("WHERE kind='dispatch.agent' AND ref=?", review).id);
  const tester = h.tables.session.get(invitee.agent);
  assert.equal(tester.role, "verify");
  assert.match(tester.told, new RegExp("Check P" + proof));
  server.modules.session.close(server, invitee.agent, "done");
  await server.work.wait(server.work.table.first("WHERE kind='dispatch.end' AND ref=?", review).id);
  server.tables.zone.set("docs", { isolated: 1 });
  server.jobs.set("dispatch.agent", { ...server.jobs.get("dispatch.agent"), tries: [] });
  server.setTo("dispatch", true);
  dispatch(server);
  server.setTo("dispatch", false);
  const isolated = server.tables.task.get(task.id).owner;
  assert.ok(isolated && isolated !== name);
  assert.equal(server.tables.session.get(isolated).boundary, "docs");
  const next = server.work.table.first("WHERE kind='dispatch.agent' AND ref=?", "session/" + isolated);
  await assert.rejects(server.work.wait(next.id), /isolate|alone/);
  assert.equal(h.tables.session.get(isolated).boundary, "docs");
  assert.equal(h.store.value("SELECT count(*) FROM shift WHERE session=? AND pid IS NOT NULL", isolated), 0);
});

test("M4.2 M4.3 remote run enforces member node ownership against server owner, refuses unshared/non-clean/offline cleanly, and releases unstarted run leases", { timeout: 12000 }, async t => {
  const { hub: server } = await board(t);
  server.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  server.live.play = true;
  await server.modules.resource.report(server, { cores: 8, cpu: 0, memory: 32, free: 24, disk: 100, totalDisk: 120, has: ["git", "clean"] }, []);
  const { code } = await server.do("member.invite", { args: { name: "alice", zone: ["core"], right: "work", confirm: false } }, local);
  const folder = join(root, "m4-run-a1");
  await dispatchProgram(["join", code, "--name", "laptop", "--store", "file"], { root: folder });
  const a1 = kernel(t, join(folder, "state", "board.db"));
  await a1.modules.resource.report(a1, { cores: 8, cpu: 0, memory: 16, free: 12, disk: 80, totalDisk: 100, has: ["git", "clean"] }, []);
  t.after(() => a1.modules.node.stop(a1));
  await a1.modules.node.start(a1);
  const door = join(root, "m4-run-a1.sock"), cmd = commandServer(a1);
  cmd.listen(door);
  await once(cmd, "listening");
  t.after(() => { cmd.closeAllConnections(); cmd.close(); });
  const cliA = await connect({ door });
  t.after(() => cliA.close());

  // Server owner ('user') does NOT own alice.laptop and cannot claim it without a share
  await assert.rejects(server.modules.resource.claim(server, {
    person: "user", zone: "core", on: "alice.laptop", cores: 1, memory: 2, walls: "clean", what: "run", run: 1, queue: false
  }), /not lent/);

  // SRV run --on alice.laptop (unshared) refuses cleanly with typed 403/400 (never HTTP 500)
  await assert.rejects(server.do("run", { args: { command: "echo hi", on: "alice.laptop", env: "clean" } }, local),
    { status: 403, error: "right" });
  await assert.rejects(server.do("run", { args: { command: "echo hi", on: "alice.laptop" } }, local),
    { status: 400, error: "usage" });

  // After Alice lends alice.laptop to core: --env folder still refuses cleanly with 400 usage (not NGHTTP2_INTERNAL_ERROR),
  // and server owner CAN claim a clean shared lease and release it even without starting a run execution
  await cliA.do("share.add", { id: "here", whom: "core", most: "cores=4,memory=8" });
  const task = await server.do("task.add", { args: { title: "Remote check", zone: "core" } }, local);
  await assert.rejects(server.do("run", { args: { command: "echo hi", task: task.id, on: "alice.laptop", env: "folder" } }, local),
    { status: 400, error: "usage" });
  await assert.rejects(server.do("run", { args: { command: "echo hi", task: task.id, on: "alice.laptop", env: "clean" } }, local),
    { status: 409, error: "state" });

  const secret = await server.do("task.add", { args: { title: "Private work", zone: "core", line: ["private: yes"] } }, local);
  const before = a1.tables.lease.count();
  await assert.rejects(server.do("run", { args: { command: "echo hi", task: secret.id, on: "alice.laptop", env: "clean" } }, local),
    { status: 403, error: "right" });
  assert.equal(a1.tables.lease.count(), before);
  const shared = await server.modules.resource.claim(server, {
    person: "user", zone: "core", on: "alice.laptop", task: task.id, cores: 2, memory: 4, walls: "clean", what: "run", run: 2, queue: false
  });
  assert.equal(shared.machine, "alice.laptop");
  await shared.release({ why: "done" });
  assert.equal(a1.tables.lease.get(shared.lease).state, "ended");

  await a1.modules.run.start(a1);
  const { user, base } = await fixture(t, dir => {
    commitFile(dir, "other", "outside a check's reads");
    commitFile(dir, "tracked", "from a pinned commit\n");
  });
  await server.do("repo.set", { words: ["core"], options: { path: user, base: "main" } }, local);
  const alice = { name: "alice", person: "alice", trust: "member", proof: "device" };
  const destination = join(folder, "review");
  await invoke(cliA, ["repo", "get", task.id, destination]);
  assert.equal(localGit(destination, "rev-parse", "HEAD"), base);
  assert.equal(localGit(destination, "show", "HEAD:tracked"), "from a pinned commit");
  assert.equal(localGit(destination, "remote"), "");
  await assert.rejects(invoke(cliA, ["repo", "get", task.id, destination]));
  assert.equal(localGit(destination, "rev-parse", "HEAD"), base);
  const result = await server.do("run", { args: { command: "cat tracked", task: task.id, on: "alice.laptop", env: "clean", read: "exit" } }, alice);
  assert.equal(result.state, "passed", result.why);
  assert.equal(result.machine, "alice.laptop");
  assert.equal(result.output.trim(), "from a pinned commit");
  const checked = await server.modules.run.job(server, { task: task.id, check: 1, person: "alice", zone: "core",
    command: "test ! -e other && test ! -e .git && cp tracked receipt", read: "exit", keep: ["receipt"],
    subject: { repo: "core/default", commit: base }, reads: ["tracked"], needs: { on: "alice.laptop" } });
  assert.equal(checked.state, "passed", checked.why);
  assert.equal(checked.kept.receipt.toString().trim(), "from a pinned commit");
  const { id: check } = await server.do("check.add", { args: { zone: "core", condition: "on_device: `test -s tracked` (reads tracked)" } }, local);
  const { approval } = await import("../modules/check/registry.mjs");
  const record = server.tables.checks.get(check);
  server.tables.checks.set(check, { state: "on", allowed: approval(server, { id: check })[0] });
  const { ids: [proof] } = await cliA.do("check.run", { what: ["C" + check], on: "alice.laptop", again: true });
  assert.equal(server.tables.proof.get(proof).person, "alice");
  const sample = server.work.table.first("WHERE kind='check.sample' AND ref=?", "proof/" + proof);
  if (sample) await server.work.wait(sample.id);
  const checkedHere = server.tables.run.first("WHERE proof=?", proof);
  assert.equal(checkedHere.person, "alice");
  assert.equal(checkedHere.machine, "alice.laptop");
  assert.equal(checkedHere.state, "passed", checkedHere.why);
  const { ids: [localCheck] } = await cliA.do("check.run", { what: ["C" + check], again: true });
  const pending = server.work.table.first("WHERE kind='check.sample' AND ref=?", "proof/" + localCheck);
  if (pending) await server.work.wait(pending.id);
  const refused = server.tables.run.first("WHERE proof=?", localCheck);
  assert.equal(refused.person, "alice");
  assert.equal(refused.began, null);
  assert.notEqual(refused.state, "passed");
  assert.equal(server.tables.checks.get(check).runs, record.runs);

  if (process.platform === "darwin") {
    const transferred = a1.store.value("SELECT count(*) FROM brought");
    const lent = await server.do("run", { args: { command: "cat tracked", task: task.id, on: "alice.laptop", env: "clean", read: "exit" } }, local);
    assert.equal(lent.state, "unknown");
    assert.match(lent.why, /cannot enforce left/);
    assert.equal(a1.store.value("SELECT count(*) FROM brought"), transferred);
  }
  assert.equal(a1.tables.task.count(), 0);
  assert.equal(a1.tables.repo.count(), 0);
  assert.equal(a1.tables.lease.count("ended IS NULL"), 0);

  // Offline node refuses cleanly with 503 away naming the node
  await a1.modules.node.stop(a1);
  for (let i = 0; i < 40 && server.tables.resource.get("alice.laptop")?.state !== "away"; i++)
    await new Promise(r => setTimeout(r, 25));
  assert.equal(server.tables.resource.get("alice.laptop").state, "away");
  await assert.rejects(server.do("run", { args: { command: "echo hi", task: task.id, on: "alice.laptop", env: "clean" } }, local),
    e => e.status === 503 && e.error === "away" && /alice.laptop/.test(e.message));
});

test("M4.6 upload and download on the member line use the actual server's window and upload scope", { timeout: 7000 }, async t => {
  const { hub, invite } = await board(t), folder = join(root, "binary");
  await dispatchProgram(["join", await invite("ana", false), "--store", "file"], { root: folder });
  const member = kernel(t, join(folder, "state", "board.db"));
  t.after(() => member.modules.node.stop(member));
  await member.modules.node.start(member);
  const socket = commandServer(member), door = join(root, "binary.sock");
  socket.listen(door);
  await once(socket, "listening");
  t.after(() => { socket.closeAllConnections(); socket.close(); });
  const cli = await connect({ door });
  t.after(() => cli.close());
  const bytes = Buffer.alloc(1300000, 0xff);
  const digest = await cli.put(bytes);
  assert.equal(member.objects.info(digest.slice(7)), undefined);
  assert.equal(hub.objects.info(digest.slice(7)).bytes, bytes.length);
  assert.equal(hub.store.value("SELECT person FROM brought WHERE digest=?", digest.slice(7)), "ana");
  const source = { name: "image.bin", digest, bytes: bytes.length };
  const saved = await cli.do("write", { where: "docs:/image.bin", source });
  const file = "A" + saved.id;
  assert.equal((await cli.file(file)).equals(bytes), true);
  await assert.rejects(member.live.memberClient.request("object", { action: "stream", digest, ref: "A999", path: "" }), { status: 404 });
  await hub.do("member.deny", { args: { person: "ana", zone: ["docs"] } }, local);
  await assert.rejects(cli.file(file), e => [403, 404].includes(e.status));
});

test("M4 dispatch.agent retries with a fresh lease after a rejected attempt instead of failing inactive lease", { timeout: 12000 }, async t => {
  const { hub: server, invite } = await board(t);
  server.live.play = true;
  const folder = join(root, "m4-retry");
  await dispatchProgram(["join", await invite("alice", false), "--name", "laptop", "--store", "file"], { root: folder });
  let h;
  t.after(async () => {
    const shifts = h.live.shifts;
    shifts?.detach();
    for (const row of h.store.all("SELECT * FROM shift WHERE ended IS NULL AND pid IS NOT NULL"))
      await stopShift(shifts.folder(row), row);
    await h.modules.node.stop(h);
  });
  h = kernel(t, join(folder, "state", "board.db"));
  h.live.play = true;
  h.live.writerHome = join(folder, "local");
  await h.modules.resource.report(h, { cores: 8, cpu: 0, memory: 16, free: 12, disk: 80, totalDisk: 100, has: ["clean"] }, []);
  const offer = { harness: "play", model: "play", account: "play", family: "play" };
  h.tables.harness.put({ id: "play", version: "1", state: "good", good: { version: "1" }, use: 1, accounts: ["play"], models: [{ id: "play", ...offer }] });
  h.modules.dispatch.start(h);
  await h.modules.node.start(h);
  const alice = { name: "alice", person: "alice", trust: "member", proof: "device", end: "alice.laptop" };
  await server.do("task.add", { args: { title: "Held placeholder", zone: "docs" } }, local);
  await server.do("task.hold", { args: { id: "T1", why: "reserve T1" } }, local);
  const task = await server.do("task.add", { args: { title: "Retry lease cleanly", zone: "docs", line: ["on: alice.laptop", "walls: clean"] } }, alice);
  // Temporarily mark the member's play account shut so attempt 1 rejects the lease on the member machine.
  h.tables.resource.set("here/play", { state: "shut" });
  server.setTo("dispatch", true);
  dispatch(server);
  server.setTo("dispatch", false);
  const name = server.tables.task.get(task.id).owner;
  assert.ok(name);
  const job = server.work.table.first("WHERE kind='dispatch.agent' AND ref=?", "session/" + name);
  await assert.rejects(server.modules.dispatch.jobs["dispatch.agent"].run(server, job, server.signal), /shut/);
  h.tables.resource.set("here/play", { state: "ready" });
  await server.do("write", { args: { where: "docs:/kit/server/check.json", text: JSON.stringify({ command: "echo", args: ["test"] }) } }, local);
  const args = { part: "server/check", zone: "docs" };
  const shown = await server.do("kit.allow", { args }, alice);
  await server.do("kit.allow", { args: { ...args, ticket: shown.ticket, confirmed: shown.confirmed } }, alice);
  await assert.rejects(server.modules.dispatch.jobs["dispatch.agent"].run(server, job, server.signal), /kit|consent/);
  assert.equal(h.store.value("SELECT count(*) FROM shift WHERE session=?", name), 0);
  const request = { verb: "kit.allow", command: true, args, key: "show-local-kit" };
  const node = h.live.node, line = h.live.memberClient;
  await assert.rejects(node.command(line, "do", { ...request, name }), /person/);
  const { ticket, confirmed } = await node.command(line, "do", request);
  await node.command(line, "do", { ...request, key: "accept-local-kit", args: { ...args, ticket, confirmed } });
  await server.modules.dispatch.jobs["dispatch.agent"].run(server, job, server.signal);
  const shift = h.store.get("SELECT * FROM shift WHERE session=?", name);
  assert.ok(shift?.pid);
  assert.equal(server.tables.session.get(name).state, "working");
  assert.equal(server.store.value("SELECT count(*) FROM shift"), 0);
});

test("S89 offline shelf lookup matches file paths case-insensitively like online fold", { timeout: 8000 }, async t => {
  const { hub: server, invite } = await board(t);
  const folder = mkdtempSync(join(root, "shelf-fold-"));
  await dispatchProgram(["join", await invite("reader", false), "--name", "desk", "--store", "file"], { root: folder });
  const member = kernel(t, join(folder, "state", "board.db"));
  await member.modules.node.start(member);
  t.after(() => member.modules.node.stop(member));
  const door = join(root, "shelf-fold.sock"), commands = commandServer(member);
  commands.listen(door);
  await once(commands, "listening");
  t.after(() => { commands.closeAllConnections(); commands.close(); });
  const client = await connect({ door });
  t.after(() => client.close());
  await server.do("write", { args: { where: "docs:/ReadMe.md", text: "Case text" } }, local);
  assert.equal((await client.do("read", { what: ["docs:/readme.md"] })).text, "Case text");
  await server.live.closePublic();
  const offline = await client.do("read", { what: ["docs:/readme.md"] });
  assert.equal(offline.text, "Case text");
  assert.equal(offline.offline, true);
});

test("S22 laptop restart between kit.allow preview and confirm leaves server consent unchanged and revocation blocks next turn", { timeout: 12000 }, async t => {
  const { hub: server, invite } = await board(t);
  server.live.play = true;
  await server.do("write", { args: { where: "docs:/kit/server/other.json", text: JSON.stringify({ command: "echo", args: ["other"] }) } }, local);
  const folder = join(root, "s22-split-brain");
  await dispatchProgram(["join", await invite("alice", false), "--name", "laptop", "--store", "file"], { root: folder });
  const db = join(folder, "state", "board.db");
  const laptop1 = kernel(t, db);
  await laptop1.modules.node.start(laptop1);
  const args = { part: "server/other", zone: "docs" };
  const preview = await laptop1.live.node.command(laptop1.live.memberClient, "do", {
    verb: "kit.allow", command: true, args, key: "split-preview"
  });
  await laptop1.modules.node.stop(laptop1);
  await laptop1.close();
  laptop1.store.close();

  const laptop2 = kernel(t, db);
  t.after(() => laptop2.modules.node.stop(laptop2));
  await laptop2.modules.node.start(laptop2);
  await assert.rejects(
    laptop2.live.node.command(laptop2.live.memberClient, "do", {
      verb: "kit.allow", command: true, key: "split-confirm",
      args: { ...args, ticket: preview.ticket, confirmed: preview.confirmed }
    }),
    /changed|show it again/i
  );
  assert.equal(server.modules.context.allowed(server, "alice", preview.digest, []), false);
  assert.equal(laptop2.modules.context.allowed(laptop2, "alice", preview.digest, []), false);

  // Fresh preview + confirm succeeds on both; revoking locally closes a running shift on next turn
  const fresh = await laptop2.live.node.command(laptop2.live.memberClient, "do", {
    verb: "kit.allow", command: true, args, key: "fresh-preview"
  });
  await laptop2.live.node.command(laptop2.live.memberClient, "do", {
    verb: "kit.allow", command: true, key: "fresh-confirm",
    args: { ...args, ticket: fresh.ticket, confirmed: fresh.confirmed }
  });
  assert.equal(server.modules.context.allowed(server, "alice", fresh.digest, []), true);
  assert.equal(laptop2.modules.context.allowed(laptop2, "alice", fresh.digest, []), true);

  // Simulate a running remote shift bound to that kit approval, then revoke on laptop
  const rem = "rem-1";
  laptop2.tables.session.add({ name: rem, person: "alice", zone: "docs", role: "build", origin: "hub", machine: "here", state: "idle", shift: 1, since: laptop2.now() });
  laptop2.store.run("INSERT INTO shift(session,n,kind,state,harness,writer,request,outbox,began) VALUES(?,1,'program','running','play','w1',?,'[]',?)",
    rem, JSON.stringify({ kitApprovals: [{ digest: fresh.digest, secrets: [] }] }), laptop2.now());
  const rev = await laptop2.live.node.command(laptop2.live.memberClient, "do", {
    verb: "kit.allow", command: true, args: { ...args, no: true }, key: "rev-preview"
  });
  await laptop2.live.node.command(laptop2.live.memberClient, "do", {
    verb: "kit.allow", command: true, key: "rev-confirm",
    args: { ...args, no: true, ticket: rev.ticket, confirmed: rev.confirmed }
  });
  assert.equal(laptop2.modules.context.allowed(laptop2, "alice", fresh.digest, []), false);
  assert.equal(server.modules.context.allowed(server, "alice", fresh.digest, []), false);
  assert.equal(laptop2.tables.session.get(rem).noted?.reconfigure, true);
  assert.throws(() => laptop2.modules.session.go(laptop2, rem, "Next turn"), /Review the kit/);
  assert.equal(laptop2.store.value("SELECT why FROM shift WHERE session=? AND n=1", rem), "kit changed");
});

test("S3-01 joined member page stream sends full hello metadata, resumes zoned boot.seq without again, and brakes repeated resets", { timeout: 12000 }, async t => {
  const { hub: server, invite } = await board(t);
  await server.do("task.add", { args: { title: "Check pier", zone: "docs" } }, local);
  const folder = mkdtempSync(join(root, "s301-"));
  await dispatchProgram(["join", await invite("mara", false), "--name", "laptop", "--store", "file"], { root: folder });
  const mara = kernel(t, join(folder, "state", "board.db"));
  await mara.modules.node.start(mara);
  t.after(() => mara.modules.node.stop(mara));

  const program = new Program(WEB);
  const page = pageServer(mara, { program, owner: true });
  await once(page.server.listen(0, "127.0.0.1"), "listening");
  t.after(() => page.shut());
  const base = "http://127.0.0.1:" + page.server.address().port;

  const loginCode = login(mara, local, { external: false });
  const enter = await fetch(base + "/enter", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ code: loginCode }) });
  assert.equal(enter.status, 200);
  const cookie = enter.headers.get("set-cookie").split(";")[0];

  const tbl = await (await fetch(base + "/api/table", { headers: { cookie } })).json();
  const bootAll = await (await fetch(base + "/api/boot", { headers: { cookie } })).json();
  const bootZone = await (await fetch(base + "/api/boot?zone=docs", { headers: { cookie } })).json();
  assert.equal(typeof bootAll.seq, "string");
  assert.equal(bootZone.seq, bootAll.seq);

  const readSse = (path, stopAt) => new Promise((resolve, reject) => {
    const req = http.get(base + path, { headers: { cookie } }, res => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", chunk => {
        text += chunk;
        if (stopAt(text)) { req.destroy(); resolve({ status: res.statusCode, text }); }
      });
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", err => { if (err.code !== "ECONNRESET") reject(err); });
    setTimeout(() => { req.destroy(); resolve({ status: 0, text: "" }); }, 2000);
  });

  // 1. Zoned boot.seq resumes cleanly on /api/stream with full hello metadata and zero "again"
  const sse = readSse("/api/stream?since=" + encodeURIComponent(bootZone.seq), txt => txt.includes("task.added"));
  await new Promise(r => setTimeout(r, 120));
  await server.do("task.add", { args: { title: "Live update", zone: "docs" } }, local);
  const live = await sse;
  assert.equal(live.status, 200);
  assert.doesNotMatch(live.text, /event: again/);
  const helloMatch = /^event: hello\ndata: (.*)/m.exec(live.text);
  assert.ok(helloMatch, "missing hello event: " + live.text);
  const hello = JSON.parse(helloMatch[1]);
  assert.equal(hello.machine, "here");
  assert.equal(hello.version, program.version);
  assert.equal(hello.protocol, "1.1");
  assert.equal(hello.table, tbl.digest);
  assert.equal(hello.seq, bootZone.seq);

  // 1b. Proxy polling fallback once=1 on a member hub sends hello + any patch + beat and closes promptly
  const onceResp = await fetch(base + "/api/stream?since=" + encodeURIComponent(bootZone.seq) + "&once=1&tab=t1", {
    headers: { cookie }, signal: AbortSignal.timeout(3000)
  });
  assert.equal(onceResp.status, 200);
  const onceText = await onceResp.text();
  assert.match(onceText, /event: hello/);
  assert.match(onceText, /task\.added/);
  assert.match(onceText, /event: beat/);
  assert.doesNotMatch(onceText, /event: again/);

  // 2. Runaway brake on memberStream: 3 consecutive immediate again resets stop the 4th attempt and log once
  const logs = [];
  const origLog = mara.log.bind(mara);
  mara.log = (...a) => { const s = a.join(" "); logs.push(s); if (!s.includes("member stream paused")) return origLog(...a); };
  for (let i = 0; i < 3; i++) {
    const r = await readSse("/api/stream?since=stale-cursor-xyz", txt => txt.includes("event: again"));
    assert.equal(r.status, 200);
    assert.match(r.text, /event: again/);
  }
  const braked1 = await fetch(base + "/api/stream?since=stale-cursor-xyz", { headers: { cookie } });
  const braked2 = await fetch(base + "/api/stream?since=stale-cursor-xyz", { headers: { cookie } });
  assert.equal(braked1.status, 503);
  assert.equal(braked2.status, 503);
  assert.equal(logs.filter(l => l.includes("member stream paused")).length, 1);

  // Changing to a valid cursor bypasses the old cursor's brake immediately
  const freshBoot = await (await fetch(base + "/api/boot", { headers: { cookie } })).json();
  const recovered = await readSse("/api/stream?since=" + encodeURIComponent(freshBoot.seq), txt => txt.includes("event: hello"));
  assert.equal(recovered.status, 200);
  assert.match(recovered.text, /event: hello/);

  // 3. Runaway brake on MemberClient shelf refresh: 3 immediate failures of the same cause pause refresh and log once
  const origStream = mara.live.memberClient;
  assert.ok(origStream);
  const broken = await server.do("member.invite", { args: { name: "brakee", zone: ["docs"], confirm: false } }, local);
  const bDir = mkdtempSync(join(root, "s301-brake-"));
  await dispatchProgram(["join", broken.code, "--name", "desk", "--store", "file"], { root: bDir });
  const bh = kernel(t, join(bDir, "state", "board.db"));
  const bLogs = [];
  bh.log = (...a) => bLogs.push(a.join(" "));
  const origStart = bh.modules.node.attach.bind(bh.modules.node);
  bh.modules.node.attach = (h, info) => {
    const n = origStart(h, info);
    n.refresh = async (_link, _auth, cb) => { queueMicrotask(() => cb(new Error("boom-same"))); };
    const origConnect = n.connect.bind(n);
    n.connect = async (link, auth, st, cb) => {
      const r = await origConnect(link, auth, st, cb);
      queueMicrotask(() => cb(new Error("boom-same")));
      return r;
    };
    return n;
  };
  await bh.modules.node.start(bh);
  t.after(() => bh.modules.node.stop(bh));
  for (let i = 0; i < 40 && !bh.live.memberClient.refreshPaused; i++) await new Promise(r => setTimeout(r, 40));
  assert.equal(bh.live.memberClient.refreshPaused?.cause, "boom-same");
  assert.equal(bh.live.memberClient.refreshPaused?.count, 3);
  assert.equal(bLogs.filter(l => l.includes("member projection stopped after 3 failures")).length, 1);

});

test("06 time: offline or quorum-lost member laptop refuses remote commands with 503 away instead of 404 unknown", { timeout: 8000 }, async t => {
  const { hub: server, invite } = await board(t);
  const folder = mkdtempSync(join(root, "offline-503-"));
  await dispatchProgram(["join", await invite("reader", false), "--name", "lap", "--store", "file"], { root: folder });
  const member = kernel(t, join(folder, "state", "board.db"));
  await member.modules.node.start(member);
  t.after(() => member.modules.node.stop(member));
  for (let i = 0; i < 40 && !member.live.memberClient.online; i++) await new Promise(r => setTimeout(r, 30));
  assert.equal(member.live.memberClient.online, true);
  // Disconnect server and simulate a 503 quorum refusal from leader
  await server.live.closePublic?.();
  await member.live.memberClient.stop();
  member.live.memberClient.error = Object.assign(Error("the leader cannot confirm this result"), { status: 503, code: "away" });
  const httpServer = commandServer(member);
  await new Promise(r => httpServer.listen(0, "127.0.0.1", r));
  t.after(() => new Promise(r => httpServer.close(r)));
  const port = httpServer.address().port;
  const req = async (method, urlPath, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  const rState = await req("GET", "/api/state");
  assert.equal(rState.status, 503);
  assert.equal(rState.body.error, "away");
  assert.match(rState.body.say, /leader cannot confirm/);
  const rTask = await req("POST", "/do/task.add", { key: "k-off-1", args: { zone: "docs", title: "x" } });
  assert.equal(rTask.status, 503);
  assert.equal(rTask.body.error, "away");
  const rRejected = await req("POST", "/do/task.add", { key: "k-off-2", args: [], form: { rejected: "unknown" } });
  assert.equal(rRejected.status, 503);
  assert.equal(rRejected.body.error, "away");
  const rBogus = await req("POST", "/do/boguscmd", { key: "k-off-3", args: [], form: { rejected: "unknown" } });
  assert.equal(rBogus.status, 200);
});

test("S3-02 bare-started empty board can join after swarm down, while real boards name SWARM_ROOT; server leave resets local_page for rejoin", { timeout: 10000 }, async t => {
  const { hub, invite } = await board(t);
  // 1. Fresh board that booted (bootstrap events only) and stopped is reusable for swarm join
  const freshDir = mkdtempSync(join(root, "s302-fresh-"));
  const freshDb = join(freshDir, "state", "board.db");
  const bootHub = kernel(t, freshDb);
  bootHub.emit("resource.here", { by: "hub", ref: "resource/here" });
  bootHub.emit("hub.started", { by: "hub", ref: "machine/server" });
  await bootHub.flushed();
  await stop(bootHub);
  const res1 = await dispatchProgram(["join", await invite("nora", false), "--name", "laptop", "--store", "file"], { root: freshDir });
  assert.equal(res1.json.device, "nora.laptop");

  // 2. Real board with a zone refuses join and names SWARM_ROOT
  const realDir = mkdtempSync(join(root, "s302-real-"));
  const realDb = join(realDir, "state", "board.db");
  const realHub = kernel(t, realDb);
  realHub.tables.zone.add({ id: "own", title: "Own", opened: 1 });
  await realHub.flushed();
  await stop(realHub);
  await assert.rejects(
    dispatchProgram(["join", await invite("nora2", false), "--name", "laptop", "--store", "file"], { root: realDir }),
    err => err.status === 409 && /SWARM_ROOT/.test(err.message)
  );

  // 3. Joined board with local_page row can leave and re-join cleanly
  const mHub = kernel(t, freshDb);
  mHub.tables.local_page.add({ id: "nora.page-1", person: "nora", issuer: { name: "nora" }, pin: "p", until: mHub.now() + 60000 });
  await mHub.flushed();
  await stop(mHub);
  assert.equal((await leaveServer(freshDb)).device, "nora.laptop");
  const res2 = await dispatchProgram(["join", await invite("nora3", false), "--name", "desk", "--store", "file"], { root: freshDir });
  assert.equal(res2.json.device, "nora3.desk");
});

test("S3-04 --confirm join text names swarm member allow & swarm up, and member.allow accepts spaced digits and exits non-zero on wrong code", { timeout: 8000 }, async t => {
  const { hub, invite } = await board(t);
  const folder = mkdtempSync(join(root, "s304-"));
  const joined = await dispatchProgram(["join", await invite("theo", true), "--name", "desk", "--store", "file"], { root: folder });
  assert.match(joined.text, /swarm up/i);
  assert.match(joined.text, /swarm member allow/i);
  assert.match(joined.json.waits, /^\d{3} \d{3}$/);

  const wrong = joined.json.waits === "000 000" ? "111 111" : "000 000";
  const bad = await hub.do("member.allow", { args: { who: "theo.desk", code: wrong } }, local);
  assert.equal(bad.allowed, false);
  assert.equal(bad.exit, 4);
  assert.match(bad.say, /Wrong confirmation code/);

  // Exact space-formatted code as displayed works
  const ok = await hub.do("member.allow", { args: { who: "theo.desk", code: joined.json.waits } }, local);
  assert.equal(ok.allowed, true);
  assert.equal(ok.id, "theo.desk");
});

test("S3-08, S3-04(4) & S3-06(3) unified line contract covers open, waits, cut (with reason to proven key only) and keeps local reads alive", { timeout: 15000 }, async t => {
  const { hub: server, invite } = await board(t);
  server.setTo("boardTitle", "Harbour Ops");

  // 1. Waiting (--confirm) device returns 503 away case:"waits" + line, while local harnesses/resources/server stay 200
  const waitsDir = mkdtempSync(join(root, "s308-waits-"));
  const waitsCode = await invite("theo", true);
  await dispatchProgram(["join", waitsCode, "--name", "desk", "--store", "file"], { root: waitsDir });
  const theo = kernel(t, join(waitsDir, "state", "board.db"));
  await theo.modules.resource.report(theo, { cores: 4, cpu: 0, memory: 8, free: 6, disk: 40, totalDisk: 50 }, []);
  await theo.modules.node.start(theo);
  t.after(() => theo.modules.node.stop(theo));
  const waitsSrv = commandServer(theo);
  await new Promise(r => waitsSrv.listen(0, "127.0.0.1", r));
  t.after(() => new Promise(r => waitsSrv.close(r)));
  const wPort = waitsSrv.address().port;
  const getJson = async (port, p) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`);
    return { status: res.status, body: await res.json() };
  };
  const wBoot = await getJson(wPort, "/api/boot");
  assert.equal(wBoot.status, 503);
  assert.equal(wBoot.body.error, "away");
  assert.equal(wBoot.body.case, "waits");
  assert.equal(wBoot.body.line?.state, "waits");
  assert.equal(wBoot.body.line?.by, "user");
  assert.match(wBoot.body.say, /swarm member allow/);
  assert.equal((await getJson(wPort, "/api/harnesses")).status, 200);
  assert.equal((await getJson(wPort, "/api/resources")).status, 200);
  const wHealth = await getJson(wPort, "/api/server");
  assert.equal(wHealth.status, 200);
  assert.equal(wHealth.body.line?.state, "waits");

  // 2. Online joined device includes line: { state: "open", board, by, person, device } on /api/boot
  const maraDir = mkdtempSync(join(root, "s308-mara-"));
  await dispatchProgram(["join", await invite("mara", false), "--name", "laptop", "--store", "file"], { root: maraDir });
  const mara = kernel(t, join(maraDir, "state", "board.db"));
  await mara.modules.resource.report(mara, { cores: 4, cpu: 0, memory: 8, free: 6, disk: 40, totalDisk: 50 }, []);
  await mara.modules.node.start(mara);
  t.after(() => mara.modules.node.stop(mara));
  for (let i = 0; i < 40 && !mara.live.memberClient.online; i++) await new Promise(r => setTimeout(r, 30));
  assert.equal(mara.live.memberClient.online, true);
  const mSrv = commandServer(mara);
  await new Promise(r => mSrv.listen(0, "127.0.0.1", r));
  t.after(() => new Promise(r => mSrv.close(r)));
  const mPort = mSrv.address().port;
  const openBoot = await getJson(mPort, "/api/boot");
  assert.equal(openBoot.status, 200);
  assert.equal(openBoot.body.line?.state, "open");
  assert.equal(openBoot.body.line?.board, "Harbour Ops");
  assert.equal(openBoot.body.line?.by, "user");
  assert.equal(openBoot.body.line?.person, "mara");
  assert.equal(openBoot.body.line?.device, "mara.laptop");

  // 3. Cutting mara delivers { state:"cut", by, since, why } to proven device key only, returns 403 right case:"cut" + line, keeps local reads 200
  await server.do("member.cut", { args: { who: "mara", why: "The survey is over" } }, local);
  for (let i = 0; i < 50 && mara.tables.node_line.get(1)?.state !== "cut"; i++) await new Promise(r => setTimeout(r, 40));
  assert.equal(mara.tables.node_line.get(1)?.state, "cut");
  const cutBoot = await getJson(mPort, "/api/boot");
  assert.equal(cutBoot.status, 403);
  assert.equal(cutBoot.body.error, "right");
  assert.equal(cutBoot.body.case, "cut");
  assert.equal(cutBoot.body.line?.state, "cut");
  assert.equal(cutBoot.body.line?.by, "user");
  assert.equal(cutBoot.body.line?.why, "The survey is over");
  assert.equal(typeof cutBoot.body.line?.since, "number");
  assert.match(cutBoot.body.say, /The survey is over/);
  assert.match(cutBoot.body.say, /swarm server leave/);
  assert.equal((await getJson(mPort, "/api/harnesses")).status, 200);
  assert.equal((await getJson(mPort, "/api/resources")).status, 200);
  assert.equal((await getJson(mPort, "/api/me")).status, 200);
  const cutServer = await getJson(mPort, "/api/server");
  assert.equal(cutServer.status, 200);
  assert.equal(cutServer.body.line?.state, "cut");
  assert.equal(cutServer.body.line?.why, "The survey is over");

  // Unknown key still receives 403 closed, never cut details
  const { identity, secure, Link } = await import("../core/link.mjs");
  const front = server.live.public.at[0];
  const rogueSocket = await secure(identity(), front.url, front.pin);
  const rogue = new Link(rogueSocket, { dial: true, hello: "node" });
  t.after(() => rogue.close());
  await rogue.ready;
  await assert.rejects(rogue.request("hello", { protocol: [1, 1], version: "0.0.0", system: "darwin" }), err => err.status === 403 && !/survey/i.test(err.message));

  // Unlink cut board with leaveServer and rejoin with a new invite
  await mara.modules.node.stop(mara);
  await stop(mara);
  assert.equal((await leaveServer(join(maraDir, "state", "board.db"))).device, "mara.laptop");
  const rejoined = await dispatchProgram(["join", await invite("mara2", false), "--name", "laptop", "--store", "file"], { root: maraDir });
  assert.equal(rejoined.json.device, "mara2.laptop");
});

test("S3-07 denied commands report 403 right (not typo guesses), wildcard rights report 403 (not no zone *), and zone errors name actual held right", { timeout: 12000 }, async t => {
  const { hub: server } = await board(t);
  const { code } = await server.do("member.invite", { args: { name: "mara", zone: ["docs"], right: "work", confirm: false } }, local);
  const maraDir = mkdtempSync(join(root, "s307-"));
  await dispatchProgram(["join", code, "--name", "laptop", "--store", "file"], { root: maraDir });
  const mara = kernel(t, join(maraDir, "state", "board.db"));
  await mara.modules.node.start(mara);
  t.after(() => mara.modules.node.stop(mara));
  for (let i = 0; i < 40 && !mara.live.memberClient.online; i++) await new Promise(r => setTimeout(r, 30));
  const door = join(root, "s307.sock"), srv = commandServer(mara);
  srv.listen(door);
  await once(srv, "listening");
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const cli = await connect({ door });
  t.after(() => cli.close());

  // 1. Existing commands denied by right return 403 right naming whom to ask, never unknown/near guesses
  await assert.rejects(invoke(cli, ["set", "dayBudget", "$20"]), err => err.error === "right" && /admin/i.test(err.say) && /swarm member budget/i.test(err.say));
  await assert.rejects(invoke(cli, ["task", "give", "T1", "@bot"]), err => err.error === "right" && /lead/i.test(err.say));
  await assert.rejects(invoke(cli, ["member", "invite", "bob", "--zone", "docs"]), err => err.error === "right" && /admin/i.test(err.say));
  await assert.rejects(invoke(cli, ["zone", "open", "lab"]), err => err.error === "right" && /lead on the whole board/i.test(err.say) && /admin/i.test(err.say) && !/no zone \*/i.test(err.say));
  // Colleague can manage own personal daily budget over the member line
  assert.equal((await cli.do("member.budget", { amount: "$20" })).budget, "$20");
  assert.equal((await cli.do("member.budget", {})).budget, "$20");
  assert.equal((await cli.do("member.budget", { off: true })).budget, "");

  // Real typos still report unknown + near; confined agents still see unknown (no table leak)
  await assert.rejects(invoke(cli, ["task", "shwo", "T1"]), err => err.error === "unknown" && err.near?.includes("task.show"));
  await assert.rejects(invoke(cli, ["task", "give", "T1", "@bot"], { confined: true }), err => err.error === "unknown");

  // startVisit (swarm codex) on joined board reports clear 403 right, not unknown command
  const { startVisit } = await import("../surface/attach.mjs");
  await assert.rejects(startVisit(cli, "codex", []), err => err.error === "right" && /swarm agent start/i.test(err.say));

  // 2. Wildcard "*" right returns 403 whole-board message, never 404 "there is no zone *"
  const maraCaller = { name: "mara", person: "mara", trust: "member", end: "mara.laptop", proof: "device" };
  await assert.rejects(server.do("member.cut", { args: { who: "user" } }, maraCaller), err => err.status === 403 && /whole board/i.test(err.say) && !/no zone */i.test(err.say));

  // 3. Insufficient zone right names actual held right ("work", then "lead"), not hardcoded "see"
  await assert.rejects(server.do("member.invite", { args: { name: "bob", zone: ["docs"] } }, maraCaller), err => err.status === 403 && /you may work docs but not admin/i.test(err.say));
  await server.do("member.grant", { args: { person: "mara", right: "lead", zone: ["docs"] } }, local);
  await assert.rejects(server.do("member.invite", { args: { name: "bob", zone: ["docs"] } }, maraCaller), err => err.status === 403 && /you may lead docs but not admin/i.test(err.say));

  // 4. task.take as non-lead work colleague without session does not suggest task give
  await server.do("member.grant", { args: { person: "mara", right: "work", zone: ["docs"] } }, local);
  const t1 = await server.do("task.add", { args: { title: "Survey", zone: "docs" } }, maraCaller);
  await assert.rejects(server.do("task.take", { args: { id: t1.id } }, maraCaller), err => err.status === 404 && !/task give/i.test(err.say) && /zone lead/i.test(err.say));
});

test("S6-01 server leave allows rejoin in same SWARM_ROOT after connect/harness notices, help server lists leave, and member server show works locally", { timeout: 15000 }, async t => {
  const { hub: server, invite } = await board(t);
  const maraDir = mkdtempSync(join(root, "s601-"));
  const dbFile = join(maraDir, "state", "board.db");

  // 1. Join, boot local member hub, simulate connect --no-try (audit.made + harness/* signin notice + limit.* event)
  const first = await dispatchProgram(["join", await invite("mara", false), "--name", "laptop", "--store", "file"], { root: maraDir });
  assert.equal(first.json.device, "mara.laptop");
  const mara = kernel(t, dbFile);
  await mara.modules.node.start(mara);
  for (let i = 0; i < 40 && !mara.live.memberClient.online; i++) await new Promise(r => setTimeout(r, 30));

  // Verify non-admin work member can run server show locally (EN & ZH) and remote admin server backups returns 403 right (not exit 2)
  const door = join(root, "s601.sock"), srv = commandServer(mara);
  srv.listen(door);
  await once(srv, "listening");
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const cli = await connect({ door });
  t.after(() => cli.close());

  const showEn = await invoke(cli, ["server", "show"], { lang: "en" });
  assert.match(showEn, /Member line: connected · mara.laptop/);
  const showZh = await invoke(cli, ["server", "show"], { lang: "zh" });
  assert.match(showZh, /成员连接：已连接 · mara.laptop/);
  const showJson = JSON.parse(await invoke(cli, ["server", "show", "--json"]));
  assert.equal(showJson.memberLine?.state, "open");
  assert.equal(showJson.memberLine?.device, "mara.laptop");
  await assert.rejects(invoke(cli, ["server", "backups"]), err => err.error === "right" && /admin/i.test(err.say));

  // Simulate local connect --no-try artifacts (audit.made + harness/* notice + limit.observed)
  mara.tx(() => {
    mara.emit("audit.made", { check: "startup" });
    mara.emit("limit.observed", { harness: "codex" });
    mara.modules.human?.raiseNotice?.(mara, {
      type: "signin", zone: null, by: "hub", source: "harness/codex",
      data: { harness: "codex", machine: "here", why: "Sign in to codex" }
    });
  });
  await mara.flushed();
  await mara.modules.node.stop(mara);
  await stop(mara);

  // 2. server leave drops node_line, records node.left, and allows rejoin in the exact same SWARM_ROOT
  assert.equal((await leaveServer(dbFile)).device, "mara.laptop");
  const afterLeave = kernel(t, dbFile);
  assert.equal(afterLeave.tables.node_line.count(), 0);
  assert.equal(afterLeave.store.value("SELECT value FROM setting WHERE name='node.left'"), "true");
  await stop(afterLeave);

  const second = await dispatchProgram(["join", await invite("mara2", false), "--name", "desk", "--store", "file"], { root: maraDir });
  assert.equal(second.json.device, "mara2.desk");
  const afterJoin = kernel(t, dbFile);
  assert.equal(afterJoin.store.value("SELECT value FROM setting WHERE name='node.left'"), undefined);
  await stop(afterJoin);

  // 3. Real solo board with zone data is still protected (even if node.left were somehow set)
  const soloDir = mkdtempSync(join(root, "s601-solo-"));
  const soloDb = join(soloDir, "state", "board.db");
  const solo = kernel(t, soloDb);
  await solo.do("zone.open", { args: { id: "docs", title: "Docs" } }, local);
  await solo.flushed();
  await stop(solo);
  await assert.rejects(
    dispatchProgram(["join", await invite("nora", false), "--name", "mac", "--store", "file"], { root: soloDir }),
    err => err.status === 409 && /SWARM_ROOT/.test(err.message)
  );
});

test("S6-04 swarm me reports waits/cut/offline with since & reason, member cut purges cut machine resources, and public off ends live SSE stream with event: again", { timeout: 20000 }, async t => {
  const { hub: server, invite } = await board(t);

  // 1. Waiting (--confirm) device: swarm me reports waiting state, never "You are user (user)."
  const waitDir = mkdtempSync(join(root, "s604-wait-"));
  await dispatchProgram(["join", await invite("nora", true), "--name", "mac", "--store", "file"], { root: waitDir });
  const waitHub = kernel(t, join(waitDir, "state", "board.db"));
  await waitHub.modules.node.start(waitHub);
  t.after(() => waitHub.modules.node.stop(waitHub));
  const waitDoor = join(root, "s604-wait.sock"), waitSrv = commandServer(waitHub);
  waitSrv.listen(waitDoor);
  await once(waitSrv, "listening");
  t.after(() => { waitSrv.closeAllConnections(); waitSrv.close(); });
  const waitCli = await connect({ door: waitDoor });
  t.after(() => waitCli.close());

  const waitMeEn = await invoke(waitCli, ["me"], { lang: "en" });
  assert.match(waitMeEn, /Waiting for confirmation/i);
  assert.doesNotMatch(waitMeEn, /You are user/);
  const waitMeZh = await invoke(waitCli, ["me"], { lang: "zh" });
  assert.match(waitMeZh, /正在等待确认/);
  const waitMeJson = JSON.parse(await invoke(waitCli, ["me", "--json"]));
  assert.equal(waitMeJson.state, "waits");
  assert.equal(waitMeJson.role, "member");

  // 2. Joined colleague Mara: publishes machine resource, then Host cuts Mara -> resource purged and swarm me reports cut + reason + since
  const maraDir = mkdtempSync(join(root, "s604-mara-"));
  await dispatchProgram(["join", await invite("mara", false), "--name", "laptop", "--store", "file"], { root: maraDir });
  const mara = kernel(t, join(maraDir, "state", "board.db"));
  await mara.modules.resource.report(mara, { cores: 4, cpu: 0, memory: 8, free: 6, disk: 40, totalDisk: 50 }, []);
  await mara.modules.node.start(mara);
  t.after(() => mara.modules.node.stop(mara));
  for (let i = 0; i < 40 && !mara.live.memberClient.online; i++) await new Promise(r => setTimeout(r, 30));
  for (let i = 0; i < 40 && !server.tables.resource.get("mara.laptop"); i++) await new Promise(r => setTimeout(r, 30));
  assert.ok(server.tables.resource.get("mara.laptop"));

  const mDoor = join(root, "s604-mara.sock"), mSrv = commandServer(mara);
  mSrv.listen(mDoor);
  await once(mSrv, "listening");
  t.after(() => { mSrv.closeAllConnections(); mSrv.close(); });
  const mCli = await connect({ door: mDoor });
  t.after(() => mCli.close());

  await server.do("member.cut", { args: { who: "mara", why: "The survey is over" } }, local);
  for (let i = 0; i < 50 && mara.tables.node_line.get(1)?.state !== "cut"; i++) await new Promise(r => setTimeout(r, 30));

  // Cut machine resource is purged from server resource table, usable(), and Overview machines
  assert.equal(server.tables.resource.get("mara.laptop"), undefined);
  assert.equal(server.read("boot", {}, local).machines.some(m => m.id === "mara.laptop"), false);
  assert.equal(server.modules.resource.usable(server, { person: "mara", zone: "docs" }).some(r => r.resource.node === "mara.laptop"), false);

  // swarm me after cut reports cut state, reason, since, and swarm down && swarm server leave (EN & ZH)
  const cutMeEn = await invoke(mCli, ["me"], { lang: "en" });
  assert.match(cutMeEn, /Cut off/);
  assert.match(cutMeEn, /The survey is over/);
  assert.match(cutMeEn, /swarm down && swarm server leave/);
  assert.doesNotMatch(cutMeEn, /You are user/);
  const cutMeZh = await invoke(mCli, ["me"], { lang: "zh" });
  assert.match(cutMeZh, /已与.*断开/);
  assert.match(cutMeZh, /The survey is over/);
  assert.match(cutMeZh, /swarm down && swarm server leave/);
  const cutMeJson = JSON.parse(await invoke(mCli, ["me", "--json"]));
  assert.equal(cutMeJson.state, "cut");
  assert.equal(cutMeJson.why, "The survey is over");
  assert.equal(typeof cutMeJson.since, "number");

  // 3. Joined colleague Claire: opens live SSE /api/stream, then Host runs public off -> stream ends immediately with event: soon
  const claireDir = mkdtempSync(join(root, "s604-claire-"));
  await dispatchProgram(["join", await invite("claire", false), "--name", "laptop", "--store", "file"], { root: claireDir });
  const claire = kernel(t, join(claireDir, "state", "board.db"));
  await claire.modules.resource.report(claire, { cores: 4, cpu: 0, memory: 8, free: 6, disk: 40, totalDisk: 50 }, []);
  await claire.modules.node.start(claire);
  t.after(() => claire.modules.node.stop(claire));
  for (let i = 0; i < 40 && !claire.live.memberClient.online; i++) await new Promise(r => setTimeout(r, 30));
  assert.equal(claire.live.memberClient.online, true);

  const cSrv = commandServer(claire);
  await new Promise(r => cSrv.listen(0, "127.0.0.1", r));
  t.after(() => { cSrv.closeAllConnections(); return new Promise(r => cSrv.close(r)); });
  const cPort = cSrv.address().port;

  const sseBody = await new Promise((resolve, reject) => {
    let buf = "", triggered = false;
    const req = http.get({ host: "127.0.0.1", port: cPort, path: "/api/stream" }, res => {
      res.setEncoding("utf8");
      res.on("data", chunk => {
        buf += chunk;
        if (!triggered && buf.includes("event: hello")) {
          triggered = true;
          server.do("public.off", { args: {} }, local).catch(reject);
        }
      });
      res.on("end", () => resolve(buf));
      res.on("error", reject);
    });
    req.on("error", reject);
    setTimeout(() => { req.destroy(); reject(new Error("SSE stream did not close on public off: " + buf)); }, 4000).unref();
  });
  assert.match(sseBody, /event: hello/);
  assert.match(sseBody, /event: (?:soon|again)/);
});

test("S6-01 (#36879) member cut and server leave purge session/spoken/shift/words/ledger rows and allow rejoin; fresh trial-only board can join", { timeout: 20000 }, async t => {
  const { hub: server, invite } = await board(t);
  const { existsSync, mkdirSync, readFileSync, writeFileSync } = await import("node:fs");
  const { alone } = await import("../core/ledger.mjs");
  const maraDir = mkdtempSync(join(root, "s601-purge-"));
  const dbFile = join(maraDir, "state", "board.db");

  const joined = await dispatchProgram(["join", await invite("mara", false), "--name", "mini", "--store", "file"], { root: maraDir });
  assert.equal(joined.json.device, "mara.mini");
  const mara = kernel(t, dbFile);
  mara.localLedger = alone(mara);
  await mara.modules.resource.report(mara, { cores: 4, cpu: 0, memory: 8, free: 6, disk: 40, totalDisk: 50 }, []);
  await mara.modules.node.start(mara);
  t.after(() => mara.modules.node.stop(mara));
  for (let i = 0; i < 40 && !mara.live.memberClient.online; i++) await new Promise(r => setTimeout(r, 30));
  assert.equal(mara.live.memberClient.online, true);

  // Seed local harness trial + member agent rows (session, spoken, shift, words, ledger, post, agent dir)
  const agentDir = join(maraDir, "agents", "mwork");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "brief.md"), "Check cardamom buoy\n");
  mara.tx(() => {
    mara.tables.harness.put({ id: "play", name: "Play", version: "1", state: "good", use: 1, accounts: ["play"], models: [{ id: "play", account: "play", family: "play" }] });
    mara.tables.session.add({ name: "trial-abc", role: "research", state: "closed", since: 1, ended: 2, why: "trial finished", person: "user", harness: "play", model: "play" });
    mara.tables.session.add({ name: "mwork", role: "research", zone: "map", state: "idle", since: 3, told: "Check cardamom buoy", dir: agentDir, person: "mara", harness: "play", model: "play" });
    mara.store.run("INSERT INTO spoken(session,shift,zone,at,kind,text) VALUES('mwork',1,'map',4,'said','cardamom buoy checked')");
    mara.store.run("INSERT INTO shift(session,n,kind,state,harness,writer,began) VALUES('mwork',1,'agent','closed','play','w1',3)");
    mara.tables.post.add({ session: "mwork", zone: "map", role: "research", state: "held", since: 3 });
    const fid = mara.store.run("INSERT INTO found(ref,kind,zone,at) VALUES('session/mwork','session','map',3)").lastInsertRowid;
    mara.store.run("INSERT INTO words(rowid,title,body) VALUES(?,?,?)", fid, "mwork", "Check cardamom buoy");
    mara.emit("session.opened", { ref: "session/mwork", zone: "map", data: { who: "mwork" } });
  });
  await mara.flushed();
  assert.ok(mara.store.value("SELECT count(*) FROM ledger") > 0, "local ledger populated before cut");

  // Member cut immediately purges old board sessions/spoken/shift/words/ledger/agent dir while preserving cut line & local harness
  await server.do("member.cut", { args: { who: "mara", why: "The survey is over" } }, local);
  for (let i = 0; i < 50 && mara.tables.node_line.get(1)?.state !== "cut"; i++) await new Promise(r => setTimeout(r, 30));
  assert.equal(mara.tables.node_line.get(1)?.state, "cut");
  assert.equal(mara.tables.session.count(), 0);
  assert.equal(mara.store.value("SELECT count(*) FROM spoken"), 0);
  assert.equal(mara.store.value("SELECT count(*) FROM shift"), 0);
  assert.equal(mara.store.value("SELECT count(*) FROM post"), 0);
  assert.equal(mara.store.value("SELECT count(*) FROM found"), 0);
  assert.equal(mara.store.all("SELECT rowid FROM words WHERE words MATCH 'cardamom'").length, 0);
  assert.equal(mara.store.value("SELECT count(*) FROM ledger"), 0);
  assert.equal(existsSync(agentDir), false);
  assert.equal(mara.tables.harness.get("play")?.state, "good");

  // server leave clears node_line/node_identity/ledger_local, compacts DB with no old prompt bytes, and allows rejoin in same SWARM_ROOT
  await mara.modules.node.stop(mara);
  await stop(mara);
  assert.equal((await leaveServer(dbFile)).device, "mara.mini");
  assert.equal(readFileSync(dbFile).includes("cardamom"), false);
  const rejoined = await dispatchProgram(["join", await invite("mara2", false), "--name", "mini2", "--store", "file"], { root: maraDir });
  assert.equal(rejoined.json.device, "mara2.mini2");

  // Fresh never-joined board that only ran a closed harness trial is also reusable, while a non-trial session is still refused
  const trialDir = mkdtempSync(join(root, "s601-trial-"));
  const trialDb = join(trialDir, "state", "board.db");
  const trialHub = kernel(t, trialDb);
  trialHub.tx(() => {
    trialHub.tables.session.add({ name: "trial-123", role: "research", state: "closed", since: 1, ended: 2, why: "trial finished", person: "user" });
    trialHub.emit("session.opened", { ref: "session/trial-123", data: { who: "trial-123" } });
    trialHub.emit("session.closed", { ref: "session/trial-123", data: { who: "trial-123" } });
  });
  await trialHub.flushed();
  await stop(trialHub);
  const trialJoined = await dispatchProgram(["join", await invite("mara3", false), "--name", "desk", "--store", "file"], { root: trialDir });
  assert.equal(trialJoined.json.device, "mara3.desk");

  const busyDir = mkdtempSync(join(root, "s601-busy-"));
  const busyDb = join(busyDir, "state", "board.db");
  const busyHub = kernel(t, busyDb);
  busyHub.tables.session.add({ name: "worker-1", role: "build", state: "idle", since: 1, person: "user" });
  await busyHub.flushed();
  await stop(busyHub);
  await assert.rejects(
    dispatchProgram(["join", await invite("mara4", false), "--name", "desk", "--store", "file"], { root: busyDir }),
    err => err.status === 409 && /SWARM_ROOT/.test(err.message)
  );
});

test("S6-01 (#36879 residual) member agent start --task on an already-owned task starts cleanly without stealing ownership or sticking in starting", { timeout: 20000 }, async t => {
  const { hub: server, invite } = await board(t);
  server.live.play = true;
  const maraDir = mkdtempSync(join(root, "s601-mdup-"));
  await dispatchProgram(["join", await invite("mara", false), "--name", "mini", "--store", "file"], { root: maraDir });
  let mara;
  t.after(async () => {
    const shifts = mara?.live.shifts;
    if (shifts) for (const row of mara.store.all("SELECT * FROM shift WHERE ended IS NULL")) {
      shifts.unwatch(row);
      if (row.pid) await stopShift(shifts.folder(row), row).catch(() => {});
    }
    await mara?.modules.node.stop(mara);
  });
  mara = kernel(t, join(maraDir, "state", "board.db"));
  mara.live.play = true;
  await mara.modules.resource.report(mara, { cores: 8, cpu: 0, memory: 16, free: 12, disk: 80, totalDisk: 100, has: ["clean"] }, []);
  const offer = { harness: "play", model: "play", account: "play", family: "play" };
  mara.tables.harness.put({ id: "play", version: "1", state: "good", good: { version: "1" }, use: 1, accounts: ["play"], models: [{ id: "play", ...offer }] });
  mara.modules.dispatch.start(mara);
  await mara.modules.node.start(mara);
  for (let i = 0; i < 40 && !server.tables.resource.get("mara.mini/play"); i++) await new Promise(r => setTimeout(r, 30));
  assert.equal(server.tables.resource.get("mara.mini/play")?.kind, "account");

  // Create an already-owned doing task with non-default given.work epoch [1, 2]
  const owned = server.modules.task.add(server, { title: "Existing work", zone: "docs", state: "doing", owner: "other-agent", person: "mara", epoch: [1, 2], given: { work: [1, 2] } }, "user");
  const maraCaller = { name: "mara", person: "mara", role: "member", trust: "member", proof: "device", end: "mara.mini" };
  await server.do("agent.start", {
    args: { text: "Assist on existing work", zone: "docs", task: owned.id, harness: "play", model: "play", name: "mdup" }
  }, maraCaller);

  for (let i = 0; i < 80; i++) {
    const s = server.tables.session.get("mdup");
    if (s && s.shift >= 1 && s.state !== "starting") break;
    await new Promise(r => setTimeout(r, 50));
  }
  const mdup = server.tables.session.get("mdup");
  assert.ok(mdup, "mdup session created");
  assert.ok(mdup.shift >= 1, "mdup must launch a real shift instead of sticking at shift 0");
  assert.notEqual(mdup.state, "starting", "mdup must not stick in starting");
  assert.equal(server.tables.task.get(owned.id).owner, "other-agent", "must not steal task ownership");
});

test("S6-01 (#36930) member cut + down + leave + rejoin resets keeper.json high-water state so swarm up starts cleanly with exit 0", { timeout: 25000 }, async t => {
  const { hub: server, invite } = await board(t);
  const { existsSync, mkdirSync, writeFileSync } = await import("node:fs");
  const net = await import("node:net");
  const { kept, lives } = await import("../core/keep.mjs");
  const maraDir = mkdtempSync(join(root, "s601-rejoin-hw-"));
  const stateDir = join(maraDir, "state");
  const dbFile = join(stateDir, "board.db");
  const keeperFile = join(stateDir, "keeper.json");
  const restFile = join(stateDir, "rest");

  // Join once and simulate prior keeper run with board.id + hub.highWater=33 + keeper.json seq=33
  const joined = await dispatchProgram(["join", await invite("mara", false), "--name", "mini", "--store", "file"], { root: maraDir });
  assert.equal(joined.json.device, "mara.mini");
  const mara = kernel(t, dbFile);
  await mara.modules.node.start(mara);
  for (let i = 0; i < 40 && !mara.live.memberClient.online; i++) await new Promise(r => setTimeout(r, 30));
  assert.equal(mara.live.memberClient.online, true);

  const oldBoardId = "old-member-board-id-36930";
  mara.tx(() => {
    mara.store.run("INSERT OR REPLACE INTO setting(name,value) VALUES('board.id',?)", JSON.stringify(oldBoardId));
    mara.store.run("INSERT OR REPLACE INTO setting(name,value) VALUES('hub.highWater',?)", JSON.stringify(33));
    mara.store.run("INSERT OR REPLACE INTO setting(name,value) VALUES('hub.lastAlive',?)", JSON.stringify(Date.now()));
  });
  await mara.flushed();
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(keeperFile, JSON.stringify({
    form: 1, pid: 0, root: maraDir, port: 0, hub: null, ready: false,
    boot: "boot-old", mode: "normal", board: oldBoardId, seq: 33, life: 1,
    falls: [], skip: [], version: "0.1.1", at: new Date().toISOString()
  }));
  writeFileSync(restFile, "history\n");

  // Member cut + stop + server leave must purge stale keeper.json, rest marker, and old board.id/hub.highWater
  await server.do("member.cut", { args: { who: "mara", why: "trial 3 cut" } }, local);
  for (let i = 0; i < 50 && mara.tables.node_line.get(1)?.state !== "cut"; i++) await new Promise(r => setTimeout(r, 30));
  assert.equal(mara.tables.node_line.get(1)?.state, "cut");
  await mara.modules.node.stop(mara);
  await stop(mara);

  assert.equal((await leaveServer(dbFile)).device, "mara.mini");
  assert.equal(existsSync(keeperFile), false, "leaveServer must remove stale state/keeper.json");
  assert.equal(existsSync(restFile), false, "leaveServer must remove stale state/rest");

  // Rejoin in the exact same SWARM_ROOT and run real 'swarm up' -> must exit 0 in normal mode (no checkHighWater gap!)
  const inv2 = await invite("mara2", false);
  const portProbe = net.createServer().listen(0, "127.0.0.1");
  await once(portProbe, "listening");
  const port = portProbe.address().port;
  portProbe.close();
  await once(portProbe, "close");
  const env = { ...process.env, SWARM_ROOT: maraDir, SWARM_HOME: root, SWARM_PORT: String(port) };
  const cli = (...args) => promisify(execFile)(process.execPath, ["bin/swarm", ...args], { env, timeout: 15000 });
  t.after(async () => {
    try { await cli("down"); } catch {}
    const k = kept(keeperFile);
    if (lives(k?.pid)) { try { process.kill(k.pid, "SIGTERM"); } catch {} }
    if (lives(k?.hub)) { try { process.kill(k.hub, "SIGTERM"); } catch {} }
  });

  const rejoinOut = JSON.parse((await cli("join", inv2, "--name", "mini2", "--store", "file", "--json")).stdout);
  assert.equal(rejoinOut.device, "mara2.mini2");
  const upRes = await cli("up");
  assert.ok(upRes.stdout != null);
  const kAfter = kept(keeperFile);
  assert.equal(kAfter.ready, true, "rejoined hub must become ready");
  assert.equal(kAfter.mode, "normal", "rejoined hub must start in normal mode, not rest mode");
  assert.notEqual(kAfter.board, oldBoardId, "rejoined board gets fresh board.id");
  assert.equal(existsSync(restFile), false, "rejoined hub must not write state/rest history gap marker");
  await cli("down");
});
