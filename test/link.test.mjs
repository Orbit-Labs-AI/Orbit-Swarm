import { kernel, root, stop, postProjection as post, zoneProjection as zone } from "./kernel.mjs";
import { keep } from "../modules/context.mjs";
import { spawn } from "node:child_process";
import { createPrivateKey, randomBytes, X509Certificate } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { commandServer } from "../core/http.mjs";
import { SOCKET, STATE } from "../core/paths.mjs";
import { Hub } from "../core/hub.mjs";
import { attach } from "../core/guard.mjs";
import { builtIn } from "../core/guard-rules.mjs";
import { Store } from "../core/store.mjs";
import { Peers, peer } from "../modules/peer.mjs";
import { lead } from "../modules/lead.mjs";
import { member as membership } from "../modules/member.mjs";
import { message } from "../modules/message.mjs";
import { guard as screening } from "../modules/guard.mjs";
import { types } from "../modules/type.mjs";
import { configuration } from "../core/group.mjs";
import { sum } from "../core/ledger.mjs";
import { through } from "../core/window.mjs";
import { local } from "../core/rights.mjs";
import { createServer } from "node:net";
import { TLSSocket } from "node:tls";
import { open as unseal } from "../core/witness.mjs";
import { join } from "node:path";

import assert from "node:assert/strict";
import { Duplex, duplexPair, Readable } from "node:stream";
import { test } from "node:test";
import { identity, Link, negotiate, secure } from "../core/link.mjs";

function guard(hub) {
  return attach(hub, { active: () => builtIn, signals() {}, plan() {} });
}

function machine(t, file = ":memory:", extra = []) {
  const hub = new Hub(new Store(file)).use(...extra, peer, lead);
  t.after(guard(hub));
  hub.later = () => {};
  t.after(async () => { if (!hub.closing) { await hub.close(); hub.store.close(); } });
  return hub;
}

test("P46 only global administrators see machine topology, and only the owner gets a pairing code", async t => {
  const hub = machine(t, ":memory:", [membership, zone]);
  for (const [name, level] of [["admin", 5], ["lead", 4]]) {
    hub.store.run("INSERT INTO person(id,title,state,salt,at) VALUES(?,?,'open','local',1)", name, name);
    hub.store.run("INSERT INTO device(id,person,kind,pin,state,at) VALUES(?,?,'cli',?,'open',1)", name, name, name);
    hub.store.run("INSERT INTO granted(person,zone,level,by,at) VALUES(?,'*',?,'owner',1)", name, level);
  }
  await hub.do("link.init", { words: ["studio"] });
  const view = name => through(hub, { name, person: name, role: "member", end: name, proof: "device" });
  const read = await view("admin").read("machines");
  assert.deepEqual(read.rows.map(r => r.id), ["studio"]);
  assert.equal(read.code, undefined);
  assert.equal(read.rows[0].pin, undefined);
  await assert.rejects(async () => view("lead").read("machines"));
  assert.ok(hub.read("machines").code);
});

test("S81 a decision and its ballot are flushed before subscribers see either", async t => {
  let flushed = 0;
  const store = new Store(":memory:", { sync: async () => { await new Promise(setImmediate); flushed++; } });
  const hub = new Hub(store).use(peer, lead);
  hub.later = () => {};
  t.after(async () => { await hub.close(); store.close(); });
  new Peers(hub, { id: "a" });
  await hub.live.helm.tick();
  const delivered = [];
  hub.listen(news => { if (news.events.some(e => e.kind === "test.chosen")) delivered.push(flushed); });
  await hub.live.helm.propose(() => hub.emit("test.chosen", { text: "durable" }));
  assert.deepEqual(delivered, [flushed]);
});

test("S88 a backward clock change does not postpone a pending election", async t => {
  const hub = machine(t);
  let wall = 1700000000000;
  hub.now = () => wall;
  hub.clock.steady = () => 0;
  delete hub.later;
  new Peers(hub, { id: "a" });
  wall -= 3600000;
  hub.rearm();
  assert.ok(hub.dueAt("helm") - wall <= 15000);
});

test("S85 pairing before first contact must not interrupt the initial writer", async t => {
  const hub = machine(t);
  hub.use({ name: "notes", shared: ["note"], sql: "CREATE TABLE note(id INTEGER PRIMARY KEY,text TEXT)", tables: { note: {} } });
  const peers = new Peers(hub, { id: "a" });
  await hub.live.helm.tick();
  assert.equal(hub.tables.note.add({ text: "before" }), 1);
  peers.remember("b", "1".repeat(64));
  assert.equal(hub.tables.note.add({ text: "after" }), 2);
});

test("I8 a non-voting witness never becomes a full copy after loading the group", t => {
  const hub = machine(t);
  new Peers(hub, { id: "a" });
  hub.store.tx(() => {
    hub.store.run("INSERT INTO hub(id,pin,ledger,copy,votes,always,at,config) VALUES('a','','a',1,1,1,'[]',3)");
    hub.store.run("INSERT INTO hub(id,pin,ledger,copy,votes,always,at,config) VALUES('w','','w',0,0,0,'[]',3)");
  });
  assert.deepEqual(configuration(hub.store).witnesses, ["w"]);
});

test("M7 S50 a takeover needs local confirmation and reopens under one durable new generation", { timeout: 5000 }, async t => {
  const file = join(root, "takeover.db");
  const full = [membership, zone, post, types, screening, message];
  const a = machine(t, ":memory:", full), b = machine(t, file, full);
  await a.do("link.init", { words: ["main"] });
  await b.do("link.init", { words: ["spare"], options: { lead: "main" } });
  await pair(a, b);
  await b.ledger.wait("main", 1);
  await a.live.helm.tick();
  await assert.rejects(b.do("lead.take", { options: { confirm: "main" } }), /majority/);
  await a.ledger.numbers.refill();
  await b.ledger.numbers.refill();
  await b.ledger.wait(b.ledger.group, a.ledger.seq(a.ledger.group));
  const high = b.store.value("SELECT max(first+size-1) FROM block WHERE kind='message'");
  assert.ok(high > 0);
  const original = b.peer.own.generation;
  a.peer.link("spare").close();
  b.peer.links.get("main")?.close();
  const preview = await b.do("lead.take");
  assert.match(preview.warning, /old hub is switched off/);
  assert.equal(preview.confirm, "main");
  await assert.rejects(b.do("lead.take", { options: { confirm: "main" } }, { role: "lead", name: "agent" }),
    { status: 403 });
  await assert.rejects(b.do("lead.take", { options: { confirm: "other" } }), /name/);
  const taken = await b.do("lead.take", { options: { confirm: "main" } });
  assert.equal(taken.life, original.life + 1);
  assert.notEqual(taken.incarnation, original.incarnation);
  assert.equal((await b.do("lead.take", { options: { confirm: "main" } })).incarnation, taken.incarnation);
  await b.close(); b.store.close();
  const restarted = machine(t, file, full);
  let startTimer, overlap;
  restarted.later = (key, delay, run) => { if (key === "helm" && delay === 0) startTimer = run; };
  restarted.store.sync = async () => {
    if (startTimer) {
      const run = startTimer;
      startTimer = undefined;
      overlap = run();
      await Promise.resolve();
    }
  };
  await peer.start(restarted);
  await overlap;
  assert.equal(restarted.peer.own.generation.incarnation, taken.incarnation);
  assert.equal(restarted.live.helm.lead(), restarted.peer.id);
  assert.deepEqual(restarted.live.helm.voters(), [restarted.peer.id]);
  assert.equal(restarted.ledger.closedAt("main").heir, restarted.peer.id);
  assert.ok(restarted.ledger.numbers.next("message") > high);
  assert.equal((await restarted.do("lead.take", { options: { confirm: "main" } })).receipt, taken.receipt);
  await assert.rejects(pair(a, restarted), /generation|closed|names|aborted|history|reset/i);
});

test("I2 three attempts at one missing prefix raise one fault and never fill the hole with a later row", t => {
  const a = member(t, "main"), b = member(t, "mini");
  b.ledger.apply(a.ledger.snapshot());
  a.tables.post.add({ id: "old", text: "original" });
  a.tables.post.set("old", { text: "today" });
  const [one, two] = [...a.ledger.follow("main", b.ledger.seq("main"))];
  for (let n = 0; n < 4; n++) assert.throws(() => b.ledger.apply(two), /gap/);
  assert.equal(b.events.count("kind='peer.gap' AND level=2"), 1);
  assert.equal(b.tables.post.count(), 0);
  assert.equal(b.ledger.apply(one), true);
  assert.equal(b.tables.post.get("old").text, "original");
  assert.equal(b.ledger.apply(two), true);
  assert.equal(b.events.count("kind='peer.filled'"), 1);
});

test("I2 a missing prefix that waits a minute while another writer advances raises one incident", t => {
  const a = member(t, "main"), b = member(t, "mini");
  b.ledger.apply(a.ledger.snapshot());
  let now = Date.now(), deadline;
  b.now = () => now;
  b.at = (key, at, run) => { if (key === "ledger gap/main") deadline = { at, run }; };
  a.tables.post.add({ id: "one", text: "missing" });
  a.tables.post.add({ id: "two", text: "later" });
  const [, two] = [...a.ledger.follow("main", b.ledger.seq("main"))];
  assert.throws(() => b.ledger.apply(two), /gap/);
  b.tables.post.add({ id: "independent", text: "still works" });
  assert.equal(deadline.at, now + 60000);
  now = deadline.at;
  deadline.run();
  assert.equal(b.events.count("kind='peer.gap'"), 1);
  assert.equal(b.tables.post.count(), 1);
});

test("M7 partial acknowledgements move lag to the oldest line still missing", t => {
  const a = machine(t);
  let now = Date.now();
  a.now = () => now;
  new Peers(a, { id: "main" });
  a.peer.remember("spare", "1".repeat(64));
  a.emit("hub.started");
  const first = a.ledger.heads();
  now += 240000;
  a.emit("hub.started");
  a.ledger.ack("spare", first, a.peer.copies(), a.peer.own.generation);
  now += 120000;
  a.peer.progress.refresh();
  assert.equal(a.read("machines").rows.find(r => r.id === "spare").behind.seconds, 120);
  assert.equal(a.events.count("kind='machine.behind'"), 0);
});

test("I6 a late sole copy pins the last history and pauses bulk writes, never the operation to reconnect it", async t => {
  const hub = kernel(t);
  hub.use({ name: "samples", shared: ["payload"], sql: "CREATE TABLE payload (id INTEGER PRIMARY KEY, body TEXT)", tables: { payload: {} } });
  let now = Date.now();
  hub.now = () => now;
  hub.setTo("ledgerMost", [1, 14]);
  await hub.do("link.init", { words: ["main"] });
  hub.peer.remember("spare", "1".repeat(64));
  hub.tables.payload.add({ body: "x".repeat(1024 * 1024) });
  now += 300000;
  hub.peer.progress.refresh();
  assert.ok(hub.read("machines").rows.find(r => r.id === "main").pinnedBytes > 1024 * 1024);
  assert.throws(() => hub.checkWrite({ name: "write" }, {}, local), { code: "full" });
  assert.doesNotThrow(() => hub.checkWrite({ name: "link.check" }, {}, local));
  hub.setTo("ledgerMost", [2, 14]);
  assert.doesNotThrow(() => hub.checkWrite({ name: "write" }, {}, local));
});

test("I6 CopyProgress preserves lag, delayed state and pinnedBytes backpressure across hub restart", async t => {
  const file = join(root, "copy-lag-restart.sqlite");
  const samples = { name: "samples", shared: ["payload"], sql: "CREATE TABLE payload (id INTEGER PRIMARY KEY, body TEXT)", tables: { payload: {} } };
  let now = Date.UTC(2026, 11, 31, 10, 0, 0);
  const first = kernel(t, file);
  first.use(samples);
  first.now = () => now;
  await first.start();
  first.setTo("ledgerMost", [1, 14]);
  await first.do("link.init", { words: ["main"] });
  first.peer.remember("spare", "1".repeat(64));
  first.tables.payload.add({ body: "x".repeat(1024 * 1024) });
  await stop(first);

  // Two hours later, restart the hub with spare still offline
  now += 2 * 3600 * 1000;
  const second = kernel(t, file);
  second.use(samples);
  second.now = () => now;
  await second.start();
  const behind = second.peer.progress.behind("spare");
  assert.equal(behind.seconds, 7200);
  assert.equal(second.peer.progress.delayed, true);
  assert.ok(second.ledger.pinnedBytes() > 1024 * 1024);
  assert.throws(() => second.checkWrite({ name: "write" }, {}, local), { code: "full" });
});

test("I6 CopyProgress uses persisted bookmark after restart so a caught-up offline replica stays at 0 lines behind", async t => {
  const file = join(root, "copy-caught-up-restart.sqlite");
  const samples = { name: "samples", shared: ["payload"], sql: "CREATE TABLE IF NOT EXISTS payload (id INTEGER PRIMARY KEY, body TEXT)", tables: { payload: {} } };
  let now = Date.UTC(2026, 11, 31, 10, 0, 0);
  const first = machine(t, file, [samples]);
  first.now = () => now;
  await first.start();
  first.setTo("ledgerMost", [1, 14]);
  await first.do("link.init", { words: ["main"] });
  first.peer.remember("spare", "1".repeat(64));
  first.tables.payload.add({ body: "x".repeat(1024 * 1024) });
  // spare ACKs every line before disconnect (bookmark.n === head.n)
  first.ledger.ack("spare", first.ledger.heads(), first.peer.copies(), first.peer.own.generation);
  assert.equal(first.peer.progress.behind("spare").lines, 0);
  assert.equal(first.peer.progress.delayed, false);
  await stop(first);

  // Restart primary while spare is offline with zero new user writes; advance 6m and 66m
  const timers = new Map();
  const second = machine(t, file, [samples]);
  second.now = () => now;
  second.at = (key, when, run) => when == null ? timers.delete(key) : timers.set(key, { when, run });
  const advance = ms => {
    now += ms;
    for (const [key, timer] of [...timers]) if (timer.when <= now && key.startsWith("copy lag")) {
      timers.delete(key);
      timer.run();
    }
    second.peer.progress.refresh();
  };
  await second.start();
  assert.equal(second.peer.progress.behind("spare").lines, 0);
  assert.equal(second.peer.progress.behind("spare").seconds, 0);
  assert.equal(second.peer.progress.delayed, false);
  assert.equal(second.ledger.pinnedBytes(), 0);
  assert.doesNotThrow(() => second.checkWrite({ name: "write" }, {}, local));

  advance(6 * 60_000);
  advance(60 * 60_000);
  assert.equal(second.peer.progress.behind("spare").lines, 0);
  assert.equal(second.peer.progress.behind("spare").seconds, 0);
  assert.equal(second.peer.progress.delayed, false);
  assert.equal(second.ledger.pinnedBytes(), 0);
  assert.equal(second.events.count("kind='machine.behind'"), 0);
  assert.doesNotThrow(() => second.checkWrite({ name: "write" }, {}, local));

  // Once a real new write happens while spare is offline, only that new line counts as behind
  second.tables.payload.add({ body: "after-restart" });
  assert.equal(second.peer.progress.behind("spare").lines, 1);
  advance(5 * 60_000);
  assert.equal(second.events.count("kind='machine.behind' AND level=1 AND ref='machine/spare'"), 1);
  assert.equal(second.peer.progress.delayed, true);
  assert.ok(second.ledger.pinnedBytes() > 1024 * 1024);
});

test("M7 a copy five minutes behind is named once, opens trouble at an hour and reports catching up", { timeout: 5000 }, async t => {
  const a = kernel(t), b = kernel(t);
  let now = Date.now();
  const timers = new Map();
  a.now = b.now = () => now;
  a.at = (key, when, run) => when == null ? timers.delete(key) : timers.set(key, { when, run });
  const advance = ms => {
    now += ms;
    for (const [key, timer] of [...timers]) if (timer.when <= now && key.startsWith("copy lag")) {
      timers.delete(key);
      timer.run();
    }
  };
  await a.do("link.init", { words: ["main"] });
  await b.do("link.init", { words: ["spare"], options: { lead: "main" } });
  const [line] = await pair(a, b);
  const cut = once(a.peer, "offline");
  line.destroy();
  await cut;
  a.emit("hub.started");
  advance(299999);
  assert.equal(a.events.count("kind='machine.behind'"), 0);
  advance(1);
  assert.equal(a.events.count("kind='machine.behind' AND level=1 AND ref='machine/spare'"), 1);
  advance(3300000);
  assert.equal(a.events.count("kind='machine.behind' AND level=2"), 1);
  assert.equal(a.tables.trouble.count("code='copy.behind' AND solved IS NULL"), 1);
  assert.equal(a.read("machines").rows.find(r => r.id === "spare").behind.seconds, 3600);
  const caught = Promise.withResolvers();
  t.after(a.listen(({ events }) => {
    const event = events.find(e => e.kind === "machine.level" && e.ref === "machine/spare");
    if (event) caught.resolve(event.data.lines);
  }));
  await pair(a, b);
  assert.equal(await caught.promise, 0);
  a.reactions.settle();
  assert.equal(a.tables.trouble.count("code='copy.behind' AND solved IS NULL"), 0);
  const [n, sum] = a.ledger.last("main");
  assert.equal(await a.ledger.confirmed({ from: "main", n, sum }, 1, { ms: 1500 }), true);
});

test("I1 fresh hubs exchange distinct solo ledgers over the line before any vote changes", { timeout: 5000 }, async t => {
  const a = machine(t, join(root, "leader.db")), b = machine(t, join(root, "follower.db"));
  for (const h of [a, b]) { await h.start(); h.emit("hub.started"); }
  await a.do("link.init", { words: ["main"] });
  await b.do("link.init", { words: ["spare"], options: { lead: "main" } });
  const la = a.ledger.solo, lb = b.ledger.solo;
  assert.notEqual(la, lb);
  const wait = async (h, name, n) => {
    const cut = once(h.peer, "offline").then(([, reason]) => { throw reason; });
    await Promise.race([cut, h.ledger.wait(name, n)]);
  };
  await pair(a, b);
  await Promise.all([wait(b, la, a.ledger.seq(la)), wait(a, lb, b.ledger.seq(lb))]);
  assert.equal(a.events.count("kind='hub.started'"), 2);
  assert.equal(b.events.count("kind='hub.started'"), 2);
});

test("I1 follower started before leader with an older clock pairs cleanly without forking", { timeout: 5000 }, async t => {
  const b = machine(t, join(root, "rev-follower.db"));
  await b.start();
  b.emit("hub.started");
  await new Promise(resolve => setTimeout(resolve, 60));
  const a = machine(t, join(root, "rev-leader.db"));
  await a.start();
  a.emit("hub.started");
  await a.do("link.init", { words: ["mini"] });
  await b.do("link.init", { words: ["mac"], options: { lead: "mini" } });
  const la = a.ledger.solo, lb = b.ledger.solo;
  const wait = async (h, name, n) => {
    const cut = once(h.peer, "offline").then(([, reason]) => { throw reason; });
    await Promise.race([cut, h.ledger.wait(name, n)]);
  };
  const beats = [];
  b.beat = () => beats.push(b.peer?.own?.generation?.board ?? b.tables.board.first("ORDER BY life DESC")?.id);
  await pair(a, b);
  await Promise.all([wait(b, la, a.ledger.seq(la)), wait(a, lb, b.ledger.seq(lb))]);
  assert.equal(a.events.count("kind='hub.started'"), 2);
  assert.equal(b.events.count("kind='hub.started'"), 2);
  assert.ok(beats.includes(a.peer.own.generation.board), "follower notifies keeper immediately with leader board id");
  await a.peer.compare("mac");
  assert.equal(a.peer.links.get("mac").compared.equal, true);
});

test("I1 TLS on a fixed port survives two premature dials and keeps each terminal's own command counts", { timeout: 6000 }, async t => {
  const a = kernel(t), b = kernel(t);
  await a.start();
  await b.start();
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const [ac, at] = (await a.do("link.init", { words: ["studio"], options: { port } })).split(" ");
  await assert.rejects(b.do("link.init", { words: ["laptop"], options: { port, lead: "studio" } }), { error: "clash", status: 409 });
  const [bc, other] = (await b.do("link.init", { words: ["laptop"], options: { lead: "studio", port: 0 } })).split(" ");
  assert.equal(at, "127.0.0.1:" + port);
  for (const [hub, host, address] of [[a, bc, other], [b, ac, at]]) {
    await assert.rejects(hub.do("link.add", { words: [host], options: { at: address } }), { status: 409 });
    assert.equal(hub.store.value("SELECT count(*) FROM neighbor"), 0);
  }
  await a.do("link.add", { words: [bc] });
  for (const [hub, calls] of [[a, 2], [b, 1]]) for (let i = 0; i < calls; i++)
    hub.modules.surface.observe(hub, local, { key: String(i), name: "link.add" });
  const offline = once(b.peer, "offline").then(([, error]) => { throw error; });
  await b.do("link.add", { words: [ac], options: { at } });
  await Promise.race([offline, b.ledger.wait("studio", 1)]);
  assert.deepEqual(a.peer.ids(), ["laptop"]);
  assert.deepEqual(b.peer.ids(), ["studio"]);
  assert.deepEqual([a, b].map(h => h.store.value("SELECT sum(n) FROM miss")), [2, 1]);
});

test("I1 I4 M7 two started kernels pair over pinned TLS without copying a root and resume after a loss", { timeout: 10000 }, async t => {
  const file = join(root, "paired-spare.db");
  const a = kernel(t), b = kernel(t, file);
  await a.start();
  await b.start();
  const ac = (await a.do("link.init", { words: ["main"], options: { port: 0 } })).split(" ")[0];
  const bc = await b.do("link.init", { words: ["mini"], options: { lead: "main" } });
  await a.do("link.add", { words: [bc] });
  const offline = once(b.peer, "offline").then(([, error]) => { throw error; });
  await b.do("link.add", { words: [ac], options: { at: "127.0.0.1:" + a.peer.listener.address().port } });
  await Promise.race([offline, b.ledger.wait("main", 1)]);
  assert.equal(b.peer.own.generation.incarnation, a.peer.own.generation.incarnation);
  await a.live.helm.tick();
  await a.ledger.numbers.refill();
  await b.ledger.numbers.refill();
  await a.ledger.reached(b.ledger.vector());
  await b.ledger.reached(a.ledger.vector());
  await a.do("lead.vote", { words: ["mini"] });
  await a.do("lead.pass", { words: ["mini"] });
  await b.do("lead.pass", { words: ["main"] });
  assert.equal(a.live.helm.lead(), "main");
  await a.do("lead.vote", { words: ["mini"], options: { off: true } });
  await a.do("zone.open", { words: ["core"] });
  await a.do("task.add", { words: ["before loss"], options: { zone: "core" } });
  await b.ledger.reached(a.ledger.vector());
  const number = b.tables.task.first("WHERE zone='core'").number;
  await stop(a);
  b.peer.links.get("main")?.close();
  const takeover = await b.do("lead.take", { options: { confirm: "main" } });
  await stop(b);
  const resumed = kernel(t, file);
  await resumed.start();
  assert.equal(resumed.live.helm.lead(), takeover.name);
  assert.ok(!resumed.resting.has("peer"));
  await resumed.do("task.add", { words: ["after loss"], options: { zone: "core" } });
  const tasks = resumed.tables.task.all("WHERE zone='core' ORDER BY number");
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].number, number);
  assert.ok(tasks[1].number > number);
});

test("I1 first enrollment refuses a divergent operator decision even when the keys match", async t => {
  const schema = { name: "authority", sql: "CREATE TABLE policy(id TEXT PRIMARY KEY, value TEXT)", tables: { policy: { writer: "group" } } };
  const a = machine(t, ":memory:", [schema]), b = machine(t, ":memory:", [schema]);
  for (const [h,id] of [[a,"a"],[b,"b"]]) {
    await h.start();
    h.tables.policy.add({ id: "one", value: id });
    new Peers(h, { id, seed: "a", generation: a.peer?.own.generation });
  }
  const before = b.ledger.last(b.ledger.group);
  assert.throws(() => b.ledger.apply(a.ledger.snapshot()), /would hide/);
  assert.deepEqual(b.ledger.last(b.ledger.group), before);
  assert.equal(b.tables.policy.get("one").value, "b");
});

test("S87 a status change during a local operation ends with a state refusal, not an internal defect", async t => {
  const hub = machine(t), { renameCopy } = await import("../core/succession.mjs");
  const check = () => hub.modules.peer.check(hub, { name: "link.add" });
  hub.live.copied = { kind: "solo" };
  assert.throws(check, { code: "state" });
  await assert.rejects(renameCopy(hub, "studio", { name: "user", role: "user" }), { code: "state" });
  delete hub.live.copied;
  hub.live.restarting = true;
  assert.throws(check, { code: "state" });
});

test("S87 a copied file cannot vote or write and rename creates a fresh unpaired identity", async t => {
  const source = join(root, "original.db"), copy = join(root, "copied.db");
  const a = machine(t, source);
  await a.do("link.init", { words: ["main"] });
  const pin = a.peer.own.pin;
  await a.close(); a.store.close();
  fs.copyFileSync(source, copy);
  const b = machine(t, copy);
  await peer.start(b);
  assert.ok(!b.live.helm);
  await assert.rejects(b.do("link.init", { words: ["other"] }), {
    status: 409, message: /copy of main.*swarm link rename NAME.*empty folder.*SWARM_ROOT=FOLDER swarm server restore BACKUP/
  });
  const result = await b.do("link.rename", { words: ["second"] });
  assert.equal(result.name, "second");
  assert.ok(!result.code.includes(pin));
  assert.equal(b.store.value("SELECT count(*) FROM neighbor"), 0);
  assert.equal(b.store.value("SELECT count(*) FROM ledger WHERE name='second'"), 0);
});

function fullMachine(t, id, file) {
  const hub = machine(t, file);
  new Peers(hub, { id, seed: "a", witness: id === "w" });
  if (!file) {
    let saved;
    hub.peer.keyStore = { read: () => saved, write: value => { saved = value; } };
  }
  return hub;
}

async function together(a, b) {
  const [x, y] = duplexPair();
  await Promise.all([a.peer.attach(x, { dial: true, expected: b.peer.id, witness: !!b.peer.own.witness }),
    b.peer.attach(y, { expected: a.peer.id })]);
  if (!b.peer.own.witness) await b.ledger.wait("a", 1);
}

test("I8 a copy checks the applied voter set before answering the next admission", { timeout: 4000 }, async t => {
  const [a,b,c] = ["a","b","c"].map(id => fullMachine(t, id));
  await together(a,b);
  await together(a,c);
  await a.live.helm.tick();
  await a.do("lead.vote", { words: ["b"] });
  await c.ledger.wait(c.ledger.group, 1);
  await a.do("lead.vote", { words: ["c"] });
  assert.deepEqual(a.live.helm.voters(), ["a", "b", "c"]);
});

test("P46 a successor can seed a witness and backfill keeps every membership transition", { timeout: 4000 }, async t => {
  const [a,b,w] = ["a","b","w"].map(id => fullMachine(t, id));
  await together(a,b);
  await a.live.helm.tick();
  await a.do("lead.vote", { words: ["b"] });
  await b.ledger.wait(b.ledger.group, 1);
  await a.do("lead.pass", { words: ["b"] });
  await together(b,w);
  await b.live.helm.seedWitness("w");
  const record = w.live.helm.tail.read(1);
  assert.deepEqual(unseal(record.scope, record.slot, b.peer.sealingKey()).next, ["a","b"]);
  await b.do("lead.vote", { words: ["w"] });
  assert.deepEqual(b.live.helm.voters(), ["a","b","w"]);
});

test("I8 a missing key cannot acknowledge a proposal or escape as an exception", { timeout: 4000 }, async t => {
  const a = fullMachine(t, "a"), b = fullMachine(t, "b");
  await together(a,b);
  await a.live.helm.tick();
  await a.do("lead.vote", { words: ["b"] });
  const live = a.live.helm;
  const { line } = a.ledger.stage(() => a.store.run("INSERT INTO sealing VALUES(1,'unavailable')"), null, { term: live.term() });
  const slot = { n: line.n, prev: line.prev, ballot: live.term(), line: a.ledger.bytes(line), sum: sum(line) };
  const reply = await b.live.helm.receive({ ...live.domain(), op: "append", safe: live.state.last, beat: 99, slot }, "a");
  assert.equal(reply.ok, undefined);
  assert.equal(reply.from, "b");
});

test("S50 witness key storage belongs to the board directory", t => {
  const dir = fs.mkdtempSync(join(root, "witness-"));
  const a = fullMachine(t, "a", join(dir, "board.db"));
  a.peer.sealingKey();
  assert.ok(fs.existsSync(join(dir, "witness-key.json")));
});

test("S50 a reconnecting copy accepts a replacement key from the successor, not the original seed", { timeout: 5000 }, async t => {
  const [a,b,c,w] = ["a","b","c","w"].map(id => fullMachine(t, id));
  await together(a,b);
  await together(a,c);
  await a.live.helm.tick();
  await a.do("lead.vote", { words: ["b"] });
  await together(a,w);
  await together(b,w);
  await a.do("lead.vote", { words: ["w"] });
  await c.ledger.wait(c.ledger.group, a.ledger.seq(a.ledger.group));
  const original = a.peer.sealingKey().kid;
  assert.equal(c.peer.sealingKey().kid, original);
  const drop = id => {
    a.peer.links.get(id)?.close();
    ({ b, c, w })[id].peer.links.get("a")?.close();
  };
  drop("c");
  await a.do("lead.pass", { words: ["b"] });
  drop("b"); drop("w");
  await b.do("link.cut", { words: ["a"], options: { lost: true, confirm: "a" } });
  const key = b.peer.sealingKey().kid;
  assert.notEqual(key, original);
  const shared = Promise.withResolvers();
  const send = b.peer.distributeKey.bind(b.peer);
  b.peer.distributeKey = async (...args) => {
    try { const result = await send(...args); shared.resolve(result); return result; }
    catch (error) { shared.reject(error); throw error; }
  };
  const received = shared.promise.then(value => ({ value }), error => ({ error }));
  await together(b,c);
  await c.ledger.wait(c.ledger.group, b.ledger.seq(b.ledger.group));
  assert.deepEqual(await received, { value: key });
  assert.equal(c.peer.sealingKey().kid, key);
});

test("S50 only authenticated full copies receive the witness key; a lost copy never receives its replacement", { timeout: 5000 }, async t => {
  const a = machine(t), b = machine(t), w = machine(t);
  for (const [h, id] of [[a,"a"], [b,"b"], [w,"w"]]) {
    new Peers(h, { id, seed: "a", witness: id === "w" });
    let saved;
    h.peer.keyStore = { read: () => saved, write: record => { saved = record; } };
  }
  await pair(a, b);
  await b.ledger.wait("a", 1);
  const [x, y] = duplexPair();
  await Promise.all([a.peer.attach(x, { dial: true, expected: "w", witness: true }), w.peer.attach(y, { expected: "a" })]);
  await a.live.helm.tick();
  await a.do("lead.vote", { words: ["w"] });
  const old = a.peer.sealingKey().kid;
  assert.equal(b.peer.sealingKey().kid, old);
  assert.throws(() => w.peer.sealingKey(), /witness/);
  b.peer.link("a").close();
  a.peer.links.get("b")?.close();
  await a.do("link.cut", { words: ["b"], options: { lost: true, confirm: "b" } });
  assert.notEqual(a.peer.sealingKey().kid, old);
  assert.equal(a.peer.sealingKey(old).kid, old);
  assert.equal(b.peer.sealingKey().kid, old);
});

test("P46 a link paired as a witness sees no ledger or object contents, even when voting", { timeout: 4000 }, async t => {
  const a = kernel(t), w = kernel(t);
  a.later = w.later = () => {};
  new Peers(a, { id: "a", seed: "a" });
  new Peers(w, { id: "w", seed: "a", witness: true });
  const key = { kid: "test", key: randomBytes(32) };
  a.peer.sealingKey = () => key;
  const [x, y] = duplexPair();
  await Promise.all([a.peer.attach(x, { dial: true, expected: "w", witness: true }), w.peer.attach(y, { expected: "a" })]);
  assert.deepEqual(a.peer.copies(), ["a"]);
  assert.deepEqual(a.peer.witnesses(), ["w"]);
  await a.live.helm.tick();
  await a.live.helm.propose(() => a.emit("earlier.decision", { text: "before the witness joined" }));
  await a.do("lead.vote", { words: ["w"] });
  await a.live.helm.propose(() => a.emit("new.decision", { text: "full copy only" }));
  assert.equal(w.seq, 0);
  assert.equal(w.ledger.seq("a"), 0);
  assert.equal(w.live.helm.state.last[0], a.live.helm.state.last[0]);
  assert.equal(w.peer.link("a").info.heads, undefined);
  await assert.rejects(w.peer.request("a", "ledger", { have: {} }), /witness/);
  await assert.rejects(w.peer.request("a", "object", { digest: "f".repeat(64) }), /witness/);
});

test("S48 S50 S88 a line agrees on capabilities, one generation and a four-point clock before any replay", () => {
  const sent = { board: "shared", life: 3, incarnation: "one", protocol: [1, 2], capabilities: ["object", "picture"], clock: [0] };
  const reply = { ...sent, protocol: [1, 1], capabilities: ["object", "other"], clock: [0, 2001, 2002] };
  const result = negotiate(sent, reply, 3);
  assert.deepEqual(result.protocol, [1, 1]);
  assert.deepEqual(result.capabilities, ["object"]);
  assert.equal(result.offset, 2000);
  assert.equal(result.uncertainty, 1);
  assert.ok(result.warn && !result.paused);
  const line = { id: "studio", clock: 259199998, paused: true, online: true, version: "0.0.9" };
  assert.match(peer.reads.machines.row(line, "en").join(" "), /online.*0\.0\.9.*different/);
  assert.match(peer.reads.machines.row(line, "en").join(" "), /studio.*3 days.*fast.*paused/);
  assert.match(peer.verbs["link.check"].row({ ...line, clock: -259199998 }, "zh").join(" "), /studio.*慢.*3.*天.*暂停/);
  assert.ok(negotiate(sent, { ...reply, clock: [0, 60001, 60002] }, 3).paused);
  for (const wrong of [{ board: "other" }, { life: 2 }, { life: 4 }, { incarnation: "sibling" }, { protocol: [2, 0] }, { clock: [1, 2, 3] }])
    assert.throws(() => negotiate(sent, { ...reply, ...wrong }, 3));
});

test("S88 clock limits are settings and recheck uses elapsed time after a backward jump", async t => {
  const a = member(t, "main"), b = member(t, "mini");
  const timers = new Map();
  a.later = (key, delay) => timers.set(key, delay);
  a.now = () => 1000000;
  b.now = () => 1100000;
  a.setTo("clockStop", 300);
  a.setTo("clockWarn", 101);
  b.setTo("clockStop", 300);
  await pair(a, b);
  const link = a.peer.link("mini");
  assert.equal(link.info.warn, false);
  assert.equal(link.info.paused, false);
  assert.equal(timers.get("clock:mini"), 600000);
});

test("S50 a peer from a different incarnation is refused before any line can travel", async t => {
  const a = member(t, "main"), b = member(t, "mini");
  await pair(a, b);
  await b.ledger.wait("main", 1);
  a.peer.link("mini").close();
  b.peer.links.get("main")?.close();
  b.peer.own.generation = { ...b.peer.own.generation, incarnation: "split" };
  await assert.rejects(pair(a, b), /incarnation|history|recover|generation|closed/);
  assert.equal(b.ledger.seq("main"), 1);
});

test("J3 an error with a known code crosses the link with its status and words", { timeout: 5000 }, async t => {
  const [x, y] = duplexPair();
  const a = new Link(x, { dial: true, hello: "main", handle() { return null; } });
  const b = new Link(y, {
    dial: false, hello: "mini",
    handle(kind) {
      if (kind === "coded") throw Object.assign(new Error("badrule closes: rule, line 3, character 7"), { code: "content" });
      if (kind === "status") throw Object.assign(new Error("already taken"), { status: 409 });
      if (kind === "plain") throw new Error("unexpected failure");
      return null;
    }
  });
  t.after(() => { a.close(); b.close(); });
  await Promise.all([a.ready, b.ready]);
  await assert.rejects(a.request("coded", {}), { status: 422, error: "content", code: "content", message: "badrule closes: rule, line 3, character 7" });
  await assert.rejects(a.request("status", {}), { status: 409, message: "already taken" });
  await assert.rejects(a.request("plain", {}), { status: 500, message: "unexpected failure" });
});

test("either end can call without waiting for the other's stalled file", { timeout: 5000 }, async t => {
  const pair = duplexPair(), links = pair.map((socket, i) => new Link(socket, {
    dial: !i, hello: i ? "mini" : "main",
    handle(kind, arg, id) {
      if (kind === "file") return Readable.from([Buffer.alloc(2 ** 21)]);
      if (kind === "refuse") throw new Error("not allowed");
      return { arg, from: id };
    }
  }));
  t.after(() => links.forEach(link => link.close()));
  const [main, mini] = links;
  assert.deepEqual(await Promise.all(links.map(link => link.ready)), ["mini", "main"]);
  const [up, down] = await Promise.all(links.map(link => link.stream("file", {})));
  for (const { session } of [up, down]) {
    assert.ok(session.localSettings.initialWindowSize >= 1024 ** 2);
    assert.ok(session.state.localWindowSize > 0);
  }
  const [one, two] = await Promise.all([main.request("ask", 1), mini.request("ask", 2)]);
  assert.deepEqual(one, { arg: 1, from: "main" });
  assert.deepEqual(two, { arg: 2, from: "mini" });
  await assert.rejects(mini.request("refuse", {}), { status: 500, message: "not allowed" });
  for (const stream of [up, down]) {
    let bytes = 0;
    for await (const data of stream) bytes += data.length;
    assert.equal(bytes, 2 ** 21);
  }
});

function member(t, id, join = true) {
  const hub = new Hub(new Store(":memory:")).use(peer, {
    name: "posts", shared: ["post"], sql: "CREATE TABLE post (id TEXT PRIMARY KEY, text TEXT)", tables: { post: {} }
  });
  t.after(guard(hub));
  if (join) new Peers(hub, { id, seed: "main" });
  t.after(async () => { await hub.close(); hub.store.close(); });
  return hub;
}

async function pair(a, b) {
  const [x, y] = duplexPair();
  await Promise.all([a.peer.attach(x, { dial: true }), b.peer.attach(y)]);
  return [x, y];
}

test("E8 object bytes precede the first referring row, and a bad body never advances the head", { timeout: 3000 }, async t => {
  const fresh = id => {
    const hub = new Hub(new Store(":memory:")).use(peer, {
      name: "files", shared: ["file"], digests: ["file.digest"],
      sql: "CREATE TABLE file(id TEXT PRIMARY KEY,digest TEXT)", tables: { file: {} }
    });
    new Peers(hub, { id, seed: "main" });
    t.after(async () => { await hub.close(); hub.store.close(); });
    return hub;
  };
  const a = fresh("main"), b = fresh("mini");
  const digest = a.objects.now("original");
  const unclaimed = a.objects.now("private", { holder: "upload/pending" });
  const send = a.objects.frame.bind(a.objects);
  a.objects.frame = key => ({ ...send(key), body: Buffer.from("rewritten").toString("base64") });
  await pair(a, b);
  await b.ledger.wait("main", 1);
  await assert.rejects(b.peer.link("main").stream("object", { digest: unclaimed }), /missing/);
  const ended = once(b.peer, "offline");
  a.tx(() => a.tables.file.add({ id: "one", digest }));
  await ended;
  assert.equal(b.ledger.seq("main"), 1);
  assert.equal(b.tables.file.count(), 0);
  a.peer.links.get("mini")?.close();
  a.objects.frame = send;
  await pair(a, b);
  await b.ledger.wait("main", 2);
  assert.equal(b.tables.file.get("one").digest, digest);
  assert.equal((await b.objects.get(digest)).toString(), "original");
});

test("one snapshot, then only missed transactions, including a write during a cut", { timeout: 5000 }, async t => {
  const a = member(t, "main"), b = member(t, "mini");
  const add = (hub, id) => hub.tx(() => hub.tables.post.add({ id, text: "你好 " + id }));
  add(a, "before");
  await pair(a, b);
  await b.ledger.wait("main", 2);
  assert.equal(b.tables.post.get("before").text, "你好 before");
  add(b, "reply");
  await a.ledger.wait("mini", 1);
  a.peer.links.get("mini").close();
  b.peer.links.get("main")?.close();
  add(a, "offline");
  assert.equal(b.tables.post.count(), 2);
  await pair(a, b);
  await b.ledger.wait("main", 3);
  assert.equal(b.tables.post.get("offline").text, "你好 offline");
  assert.equal(a.tables.post.count(), 3);
  assert.deepEqual(a.ledger.vector(), b.ledger.vector());
});


test("P46 a hub issues its own ten-year P-256 certificate without any external executable", () => {
  const original = process.env.PATH;
  let pair;
  try {
    process.env.PATH = "";
    pair = identity();
  } finally { process.env.PATH = original; }
  const cert = new X509Certificate(pair.cert);
  assert.equal(cert.subject, "CN=swarm");
  assert.equal(cert.issuer, cert.subject);
  assert.equal(cert.ca, false);
  assert.equal(cert.validToDate.getUTCFullYear() - cert.validFromDate.getUTCFullYear(), 10);
  assert.equal(cert.publicKey.asymmetricKeyDetails.namedCurve, "prime256v1");
  assert.ok(cert.verify(cert.publicKey));
  assert.ok(cert.checkPrivateKey(createPrivateKey(pair.key)));
  assert.equal(pair.pin, cert.fingerprint256.replaceAll(":", "").toLowerCase());
});

test("S86 a silent or closed listener is unavailable and a malformed address is a usage error", { timeout: 3000 }, async t => {
  const own = identity();
  const server = createServer(s => s.resume()).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const at = "127.0.0.1:" + server.address().port;
  const original = TLSSocket.prototype.setTimeout;
  t.mock.method(TLSSocket.prototype, "setTimeout", function (ms, fn) {
    return original.call(this, ms === 8000 ? 30 : ms, fn);
  });
  const offline = code => error => error.status === 503 && error.cause?.code === code &&
    error.message.includes(at) && error.message.includes(code);
  await assert.rejects(secure(own, at, own.pin), offline("ETIMEDOUT"));
  await new Promise(resolve => server.close(resolve));
  await assert.rejects(secure(own, at, own.pin), offline("ECONNREFUSED"));
  await assert.rejects(secure(own, "host:not-a-port", own.pin), { status: 400 });
  await assert.rejects(secure(own, at), { status: 400 });
});

test("S48 a protocol mismatch names the older machine and its version whichever side calls", () => {
  const old = { hub: "studio", version: "0.1.0", protocol: [1, 1] };
  const recent = { hub: "home", version: "0.2.0", protocol: [2, 0] };
  for (const [a, b] of [[old, recent], [recent, old]]) {
    assert.throws(() => negotiate(a, b, 0), { status: 409, message: /studio runs 0\.1\.0.*swarm update/ });
  }
});

test("mutual TLS requires both codes and refuses a substituted certificate", { timeout: 6000 }, async t => {
  const a = member(t, "main", false), b = member(t, "mini", false);
  const init = (hub, id) => hub.do("link.init", { words: [id], options: { lead: "main", port: 0 } });
  const code = async (hub, id) => (await init(hub, id)).split(" ")[0];
  const [aCode, bCode] = await Promise.all([code(a, "main"), code(b, "mini")]);
  const at = "127.0.0.1:" + a.peer.listener.address().port;
  await assert.rejects(b.do("link.add", { words: [aCode], options: { at } }, { name: "worker", role: "build" }), { status: 403 });
  await assert.rejects(b.do("link.add", { words: ["main=" + "0".repeat(64)], options: { at } }), { status: 401, message: /certificate/ });
  await assert.rejects(b.do("link.add", { words: [aCode], options: { at } }), error =>
    error.status === 409 && /swarm link add mini=CODE/.test(error.message) && /without --at/.test(error.message));
  assert.equal(a.store.value("SELECT count(*) FROM neighbor"), 0);
  assert.equal(b.store.value("SELECT count(*) FROM neighbor"), 0);
  await a.do("link.add", { words: [bCode] });
  const trusted = a.peer.own.pin;
  a.peer.own.pin = "0".repeat(64);
  await assert.rejects(b.do("link.add", { words: [aCode], options: { at } }), /certificate/);
  assert.equal(b.store.value("SELECT count(*) FROM neighbor"), 0);
  a.peer.own.pin = trusted;
  if (a.peer.links.has("mini")) await once(a.peer, "offline");
  await b.do("link.add", { words: [aCode], options: { at } });
  await b.ledger.wait("main", 1);
  assert.deepEqual(a.peer.ids(), ["mini"]);
  const socket = b.peer.link("main").socket;
  assert.equal(socket.getProtocol(), "TLSv1.3");
  assert.match(socket.getEphemeralKeyInfo().name, /X25519MLKEM768/i);
});

test("link serve relays the wire, not CLI output, on SSH stdin and stdout", { timeout: 6000 }, async t => {
  const a = member(t, "main"), b = member(t, "mini");
  const server = commandServer(a, { identify: () => assert.fail("not a verb") });
  fs.mkdirSync(STATE, { recursive: true });
  server.listen(SOCKET);
  await once(server, "listening");
  t.after(() => server.close());
  const child = spawn(process.execPath, ["bin/swarm", "link", "serve"], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  const wire = Duplex.from({ readable: child.stdout, writable: child.stdin });
  const id = await b.peer.attach(wire, { dial: true });
  assert.equal(id, "main");
  a.tx(() => a.tables.post.add({ id: "ssh", text: "the other end" }));
  await b.ledger.wait("main", 2);
  assert.equal(b.tables.post.get("ssh").text, "the other end");
  const exit = once(child, "exit");
  child.stdin.end();
  assert.equal((await exit)[0], 0);
  assert.equal(a.peer.links.has("mini"), false);
});

test("a reply lost after commit retries the same key, then returns a row already visible here", { timeout: 4000 }, async t => {
  const a = member(t, "main"), b = member(t, "mini");
  let runs = 0;
  for (const hub of [a, b]) hub.use({
    name: "writer", verbs: {
      write: { right: "work", args: "<text:text>", say: "Write a post", eg: ["swarm write note"], at: () => "main", run(hub, { text }) {
        const id = String(++runs);
        hub.tables.post.add({ id, text });
        return id;
      } }
    }
  });
  await pair(a, b);
  await b.ledger.wait("main", 1);
  const receive = a.peer.handlers.get("call"), reconnect = Promise.withResolvers();
  let cut = true;
  a.peer.handle("call", async (...args) => {
    const reply = await receive(...args);
    if (cut) {
      cut = false;
      b.peer.link("main").close();
      a.peer.links.get("mini")?.close();
      reconnect.resolve(pair(a, b));
    }
    return reply;
  });
  const id = await b.do("write", { words: ["once"] });
  await reconnect.promise;
  assert.equal(b.tables.post.get(id).text, "once");
  assert.equal(runs, 1);
});

test("E8 immutable versions survive deletion of their original path; a checked recovery survives a cut", { timeout: 5000 }, async t => {
  const a = kernel(t), b = kernel(t), file = root + "/private-location.md";
  fs.writeFileSync(file, "A first version");
  const { id } = a.tx(() => keep(a, { path: file, name: "shared" }, "user"));
  const missing = root + "/local-only.md";
  fs.writeFileSync(missing, "Not available");
  const lost = a.tx(() => keep(a, { path: missing }, "user"));
  fs.unlinkSync(missing);
  new Peers(a, { id: "home" });
  new Peers(b, { id: "away", seed: "home" });
  await pair(a, b);
  await b.ledger.wait("home", 1);
  assert.equal(b.tables.artifact.get(id)?.name, "shared");
  assert.ok(!b.tables.artifact.get(id).path);
  assert.equal(b.store.value("SELECT path FROM artifact WHERE id=?", id), null);
  assert.equal((await a.objects.get(lost.digest)).toString(), "Not available");
  assert.ok(!JSON.stringify(a.ledger.snapshot()).includes(missing));
  assert.notEqual(a.tables.artifact.get(id).path, file);
  assert.equal(a.store.value("SELECT path FROM capture_path WHERE entry=?", id), file);
  assert.equal(b.store.value("SELECT count(*) FROM capture_path"), 0);
  assert.ok(!JSON.stringify(a.ledger.snapshot()).includes(file));
  const show = async () => (await b.do("read", { words: ["shared"] })).text;
  assert.equal(await show(), "A first version");
  assert.equal((await b.read("artifact", { id })).text, "A first version");
  assert.match(a.tables.artifact.get(id).digest, /^[0-9a-f]{64}$/);
  const before = a.tables.artifact.get(id).digest;
  fs.writeFileSync(file, "A renewed version");
  a.tx(() => keep(a, { path: file }, "user"));
  const digest = a.tables.artifact.get(id).digest;
  assert.ok(digest && digest !== before, "a successful add has committed its new object");
  await b.ledger.wait("home", a.ledger.seq("home"));
  fs.unlinkSync(file);
  assert.equal((await a.read("artifact", { id })).text, "A renewed version");
  b.store.run("DELETE FROM object WHERE digest=?", digest);
  const original = a.peer.handlers.get("object");
  a.peer.handle("object", () => Readable.from([Buffer.from("wrong bytes")]));
  await assert.rejects(show(), /SHA-256/);
  a.peer.handle("object", original);
  assert.equal(await show(), "A renewed version");
  b.peer.link("home").close();
  assert.equal(await show(), "A renewed version");
});

test("TLS reconnects after SIGKILL between commit and reply, without losing or repeating a write", { timeout: 8500 }, async t => {
  const b = member(t, "mini", false);
  const code = await b.do("link.init", { words: ["mini"], options: { lead: "main" } });
  const child = async crash => {
    const source = `
      import { Hub } from "./core/hub.mjs";
      import { Store } from "./core/store.mjs";
      import { peer } from "./modules/peer.mjs";
      import { attach } from "./core/guard.mjs";
      import { builtIn } from "./core/guard-rules.mjs";
      const hub = new Hub(new Store(process.env.DB_FILE)).use(peer, {
        name: "posts", shared: ["post"], sql: "CREATE TABLE IF NOT EXISTS post (id TEXT PRIMARY KEY, text TEXT)", tables: { post: {} },
        verbs: { write: { right: "work", args: "<text:text>", say: "Write a post", eg: ["swarm write note"], at: () => "main", run(h, { text }) {
          const id = String(h.tables.post.count() + 1);
          h.tables.post.add({ id, text });
          return id;
        } } }
      });
      (${guard.toString()})(hub);
      await hub.start();
      if (!hub.peer) {
        await hub.do("link.init", { words: ["main"], options: { port: 0 } });
        await hub.do("link.add", { words: [process.env.CODE] });
      }
      const receive = hub.peer.handlers.get("call");
      if (process.env.CRASH) hub.peer.handle("call", async (...args) => {
        const result = await receive(...args);
        if (result.result === "2") process.kill(process.pid, "SIGKILL");
        return result;
      });
      process.send({ code: hub.read("machines").code, port: hub.peer.listener.address().port });
    `;
    const proc = spawn(process.execPath, ["--input-type=module", "-e", source], {
      env: { ...process.env, DB_FILE: root + "/killed.db", CODE: code, CRASH: crash ? "yes" : "" }, stdio: ["ignore", "ignore", "inherit", "ipc"]
    });
    t.after(async () => {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill();
        await once(proc, "exit", { signal: AbortSignal.timeout(1000) });
      }
    });
    const [state] = await once(proc, "message", { signal: t.signal });
    return { ...state, proc };
  };
  const before = await child(true);
  await b.do("link.add", { words: [before.code.split("\n")[0]], options: { at: "127.0.0.1:" + before.port } });
  await b.ledger.wait("main", 1);
  const write = text => b.peer.call("main", "write", { words: [text] }, { name: "user", role: "user" }, text);
  assert.equal(await write("first"), "1");
  const exit = once(before.proc, "exit");
  const second = write("second");
  assert.equal((await exit)[1], "SIGKILL");
  const after = await child(false);
  assert.equal(after.port, before.port);
  assert.equal(await second, "2");
  assert.equal(await write("first"), "1");
  assert.equal(await write("third"), "3");
  assert.deepEqual(b.tables.post.all("ORDER BY id").map(row => row.text), ["first", "second", "third"]);
});

test("a stalled sender skips the prefix already delivered by a different link, even after pruning", { timeout: 3000 }, async t => {
  const a = member(t, "main"), b = member(t, "mini");
  const journal = a.peer.handlers.get("ledger"), resume = Promise.withResolvers(), ack = Promise.withResolvers();
  const trim = a.ledger.ack.bind(a.ledger);
  a.ledger.ack = (from, vector, known, receipt) => {
    trim(from, vector, known, receipt);
    if (vector.main?.[0] === 2) {
      a.ledger.trim(known, { keep: -1 });
      ack.resolve();
    }
  };
  let snapshots = 0;
  a.peer.handle("ledger", async function* (...args) {
    for await (const line of journal(...args)) {
      if (JSON.parse(line).snapshot) snapshots++;
      yield line;
      await resume.promise;
    }
  });
  await pair(a, b);
  await b.ledger.wait("main", 1);
  a.tx(() => a.tables.post.add({ id: "relayed", text: "already delivered" }));
  b.ledger.apply([...a.ledger.follow("main", 1)][0]);
  await ack.promise;
  a.tx(() => a.tables.post.add({ id: "next", text: "only this is missing" }));
  resume.resolve();
  await Promise.race([b.ledger.wait("main", 3), once(b.peer, "offline")]);
  assert.equal(snapshots, 1);
  assert.equal(b.tables.post.get("next").text, "only this is missing");
});

test("joining an existing board requires an empty root and cannot isolate the wrong history", async t => {
  const hub = member(t, "mini", false);
  hub.tables.post.add({ id: "private", text: "not in this swarm" });
  await assert.rejects(hub.do("link.init", { words: ["mini"], options: { lead: "main" } }), /fresh|empty/);
  assert.ok(!hub.peer);
  assert.equal(hub.tables.post.get("private").text, "not in this swarm");
});

test("S50 rival takeover with a different life number is still recorded as a split", async t => {
  const a = kernel(t);
  await a.do("link.init", { words: ["spare~3"], options: { lead: "spare~3", port: 0 } }, local);
  t.after(() => a.peer?.stop());
  a.peer.own.generation = { board: "b1", life: 3, incarnation: "inc-a" };
  a.peer.own.recovery = { kind: "takeover", id: "rec-1" };
  const fakePin = "aa".repeat(32);
  a.store.run("INSERT INTO neighbor(id,pin,host,retired) VALUES('third',?,'127.0.0.1:9999','rec-1')", fakePin);
  const [s1, s2] = duplexPair();
  s1.encrypted = true;
  s1.getPeerX509Certificate = () => ({ fingerprint256: Array.from({ length: 32 }, () => "AA").join(":") });
  const remoteLink = new Link(s2, { dial: false, hello: ["third~2", "third~2", fakePin, "copy"].join(":"), handle: () => ({}) });
  t.after(() => remoteLink.close());
  await assert.rejects(
    a.peer.attach(s1, { dial: true, expected: "third", host: "127.0.0.1:9999" }),
    /took over the same board/
  );
  assert.equal(a.store.value("SELECT rival FROM neighbor WHERE id='third'"), "third~2");
  assert.equal(a.events.count("kind='peer.split'"), 1);
});

test("S52 a nightly comparison due while an earlier night is in flight runs on completion", async t => {
  let now = Date.UTC(2026, 5, 10, 2, 59, 0);
  const h = kernel(t);
  h.now = () => now;
  const scheduled = new Map(), origAt = h.at.bind(h);
  h.at = (key, at, fn) => {
    if (key === "compare copies") { if (fn) scheduled.set(key, { at, fn }); else scheduled.delete(key); return; }
    return origAt(key, at, fn);
  };
  await h.do("link.init", { words: ["a"], options: { lead: "a", port: 0 } }, local);
  t.after(() => h.peer?.stop());
  h.store.run("INSERT INTO neighbor(id,pin) VALUES('b','pinb')");
  h.peer.links.set("b", { sealed: false, done: false, info: { paused: false } });
  const gate = Promise.withResolvers();
  let calls = 0;
  h.peer.compare = async () => { calls++; if (calls === 1) await gate.promise; };
  now = Date.UTC(2026, 5, 10, 3, 0, 1);
  scheduled.get("compare copies").fn();
  assert.equal(calls, 1);
  now = Date.UTC(2026, 5, 11, 3, 0, 1);
  scheduled.get("compare copies").fn();
  gate.resolve();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(h.store.value("SELECT compared FROM neighbor WHERE id='b'"), "2026-06-11");
  assert.equal(calls, 2);
});

test("records() rejects immediately on a destroyed stream with buffered unread bytes", async () => {
  const { PassThrough } = await import("node:stream");
  const s = new PassThrough();
  s.write('{"k":1}\n');
  s.destroy();
  await new Promise(r => setTimeout(r, 20));
  const { records } = await import("../core/link.mjs");
  await assert.rejects(async () => {
    for await (const _ of records(s)) {}
  }, { code: "ERR_STREAM_PREMATURE_CLOSE" });
});

test("S88 paused links recheck at 2s and local hub.clock jumps auto-fence and auto-replicate on recovery", { timeout: 10000 }, async t => {
  // 1. Paused links schedule 2s clock rechecks while healthy links keep 600s.
  const m1 = member(t, "main"), m2 = member(t, "mini");
  const timers = new Map();
  m1.later = (key, delay) => timers.set(key, delay);
  m1.now = () => 1_000_000;
  m2.now = () => 1_000_000 + 3 * 86_400_000;
  await pair(m1, m2);
  assert.equal(m1.peer.links.get("mini").info.paused, true);
  assert.equal(timers.get("clock:mini"), 2000);

  // 2. Real loopback TLS pair: +3d/-3d clock jumps auto-fence via hub.clock and auto-replicate after clock fix without manual link.check.
  const a = member(t, "hubA", false), b = member(t, "hubB", false);
  const initA = await a.do("link.init", { words: ["hubA"], options: { port: 0 } }, local);
  const [codeA, addrA] = initA.split(/\s+/);
  const codeB = (await b.do("link.init", { words: ["hubB"], options: { lead: "hubA" } }, local)).split(/\s+/)[0];
  await a.do("link.add", { words: [codeB] }, local);
  await b.do("link.add", { words: [codeA], options: { at: addrA } }, local);
  await b.ledger.wait("hubA", 1);

  const waitUntil = async (fn, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (fn()) return true;
      await new Promise(r => setTimeout(r, 50));
    }
    return false;
  };

  // Skew hubB by -3d: hubB emits hub.clock -> recheckClocks() fences link to paused=true automatically.
  b.clock.advance(-3 * 86_400_000, true);
  assert.equal(await waitUntil(() => a.peer.links.get("hubB")?.info?.paused === true), true, "skewed peer must auto-fence");
  a.tx(() => a.tables.post.add({ id: "during-skew", text: "withheld while skewed" }));
  await new Promise(r => setTimeout(r, 150));
  assert.equal(b.tables.post.get("during-skew"), undefined, "write during skew must be withheld");

  // Fix hubB clock (+3d): hub.clock triggers recheckClocks(), reconnects unpaused, and replicates promptly.
  b.clock.advance(3 * 86_400_000, true);
  assert.equal(
    await waitUntil(() => a.peer.links.get("hubB")?.info?.paused === false && b.tables.post.get("during-skew")?.text === "withheld while skewed"),
    true,
    "recovered peer must auto-reconnect and replicate withheld writes promptly"
  );
});

test("S88: peer writing while +3d fast and then correcting clock -3d replicates promptly without buffering 72h", { timeout: 5000 }, async t => {
  let nowA = Date.now(), nowB = nowA;
  const a = member(t, "main", false), b = member(t, "spare", false);
  a.now = () => nowA;
  b.now = () => nowB;
  new Peers(a, { id: "main", seed: "main" });
  new Peers(b, { id: "spare", seed: "main" });
  await pair(a, b);
  await b.ledger.wait("main", 1);

  const reconnect = async () => {
    a.peer.links.get("spare")?.close();
    b.peer.links.get("main")?.close();
    await new Promise(r => setTimeout(r, 20));
    await pair(a, b);
  };

  // main jumps +3d fast -> spare detects skew and pauses link
  nowA += 3 * 86400000;
  await b.peer.check(b.peer.links.get("main"), "main");
  await reconnect();
  assert.equal(b.peer.links.get("main").info.paused, true);

  // main writes while +3d fast and paused
  a.tables.post.add({ id: "p-fast", text: "withheld-plus3d" });
  const fastSeq = a.ledger.seq("main");
  await new Promise(r => setTimeout(r, 30));
  assert.equal(b.tables.post.get("p-fast"), undefined);

  // main fixes clock -3d back to match spare -> check unpauses, reconnect replicates promptly
  nowA -= 3 * 86400000;
  await b.peer.check(b.peer.links.get("main"), "main");
  await reconnect();
  assert.equal(b.peer.links.get("main").info.paused, false);
  await b.ledger.wait("main", fastSeq);
  assert.equal(b.tables.post.get("p-fast")?.text, "withheld-plus3d");

  // Subsequent writes from both main and spare replicate promptly with causal monotonicity preserved
  a.tables.post.add({ id: "p-after", text: "after-fix" });
  await b.ledger.wait("main", a.ledger.seq("main"));
  assert.equal(b.tables.post.get("p-after")?.text, "after-fix");
  b.tables.post.add({ id: "p-spare", text: "from-spare" });
  await a.ledger.wait("spare", b.ledger.seq("spare"));
  assert.equal(a.tables.post.get("p-spare")?.text, "from-spare");

  // Adversarial mid-connection +3d jump (to T+6d) triggers live check, pauses link, and refuses unverified future line
  nowA += 6 * 86400000;
  a.tables.post.add({ id: "p-bad", text: "unverified-jump" });
  await new Promise(r => setTimeout(r, 80));
  assert.equal(b.tables.post.get("p-bad"), undefined);
});

test("S52: +25h jump across compareAt and ledgerKeep pins ledger on both peers until nightly repair completes, then trims", { timeout: 5000 }, async t => {
  let now = Date.UTC(2026, 5, 10, 1, 0, 0);
  const timersA = new Map(), timersB = new Map();
  const makeCopy = (id, timers) => {
    const h = member(t, id, false);
    h.now = () => now;
    h.settings.set("tz", { value: "UTC" });
    h.setTo("tz", "UTC");
    const origAt = h.at.bind(h);
    h.at = (key, at, fn) => {
      if (key === "compare copies" || key === "ledger trim") {
        if (fn) timers.set(key, { at, fn }); else timers.delete(key);
        return;
      }
      return origAt(key, at, fn);
    };
    h.dueAt = key => timers.get(key)?.at;
    new Peers(h, { id, seed: "main" });
    return h;
  };
  const a = makeCopy("main", timersA), b = makeCopy("spare", timersB);
  await pair(a, b);
  await b.ledger.wait("main", 1);
  a.tables.post.add({ id: "t1", text: "orig-good-title" });
  await b.ledger.wait("main", a.ledger.seq("main"));
  await new Promise(r => setTimeout(r, 30));
  a.ledger.ack("spare", b.ledger.heads(), a.peer.copies(), a.peer.own.generation);
  b.ledger.ack("main", a.ledger.heads(), b.peer.copies(), b.peer.own.generation);

  // Silently corrupt the replicated row on spare (responder: "spare" > "main") without creating a ledger line
  b.store.tx(() => b.store.run("UPDATE post SET text='CORRUPT-FOR-NIGHTLY' WHERE id='t1'"));
  assert.equal(b.tables.post.get("t1").text, "CORRUPT-FOR-NIGHTLY");

  // Jump +25h across BOTH compareAt (2026-06-10 03:00) and ledgerKeep (24h)
  now += 25 * 3600 * 1000;
  // Simulate synchronous clock advance firing compare copies then ledger trim immediately on both hubs
  timersA.get("compare copies").fn();
  timersB.get("compare copies").fn();
  // Both initiator and responder MUST stay pinned while nightly comparison is in-flight/owed
  assert.equal(a.ledger.trim(a.peer.copies()), undefined, "initiator must pin ledger during owed/in-flight compare");
  assert.equal(b.ledger.trim(b.peer.copies()), undefined, "responder must pin ledger while nightly compare is owed");

  // Wait for async nightly comparison and repair to finish
  for (let i = 0; i < 40 && b.tables.post.get("t1").text !== "orig-good-title"; i++)
    await new Promise(r => setTimeout(r, 25));
  assert.equal(b.tables.post.get("t1").text, "orig-good-title");
  assert.equal(a.peer.links.get("spare").compared?.repaired, true);
  assert.equal(a.store.value("SELECT compared FROM neighbor WHERE id='spare'"), "2026-06-10");
  assert.equal(b.store.value("SELECT compared FROM neighbor WHERE id='main'"), "2026-06-10");

  // Once comparison finishes, both initiator and responder unpin and trim cleanly
  assert.equal(a.peer.comparing(), false);
  assert.equal(b.peer.comparing(), false);
  assert.equal(a.ledger.trim(a.peer.copies()), true);
  assert.equal(b.ledger.trim(b.peer.copies()), true);
});
