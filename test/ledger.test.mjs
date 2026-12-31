import "./home.mjs";
import { attach } from "../core/guard.mjs";
import { builtIn } from "../core/guard-rules.mjs";
import { root, speaker, stop } from "./kernel.mjs";
import { spawnSync } from "node:child_process";
import { setImmediate as yieldTurn } from "node:timers/promises";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../core/hub.mjs";
import { lead } from "../modules/lead.mjs";
import { Store } from "../core/store.mjs";
import { sum } from "../core/ledger.mjs";

function member(t, id, seed = "a", file = ":memory:") {
  const hub = new Hub(new Store(file), { now: () => id === seed ? 100 : 30 });
  hub.peer = { seed };
  hub.live.helm = { term: () => 1, lead: () => seed, fence: () => 1, homeOf: () => seed };
  t.after(attach(hub, { active: () => builtIn, signals() {}, plan() {} }));
  hub.use({
    name: "notes", everywhere: ["note.sent"],
    sql: "CREATE TABLE IF NOT EXISTS note (id INTEGER PRIMARY KEY, hub TEXT, text TEXT); CREATE TABLE IF NOT EXISTS local (name TEXT PRIMARY KEY);",
    tables: { note: { writer: "here" }, local: { key: "name" } },
    events: { "note.sent": { keep: "year" } },
    on: { "note.sent": () => hub.seen++, "note.*": () => hub.acted++ },
    verbs: {
      post: { right: "work", args: "<text:text>", at: h => h.live.helm.lead(), say: "Post a note", eg: ["swarm post ready"], run(h, { text }) {
        const id = h.tables.note.add({ text, hub: h.ledger.name });
        h.emit("note.sent", { ref: "note/" + id, zone: "core", text, detail: "longer" });
        return id;
      } }
    }
  });
  t.after(() => hub.closing ? undefined : stop(hub));
  hub.seen = hub.acted = 0;
  hub.join(id);
  return hub;
}

function board(t, id, extra = "") {
  const hub = new Hub(new Store(":memory:"), { now: () => 100 });
  hub.peer = { seed: "a" };
  hub.live.helm = { homeOf: zone => ({ hub: zone === "south" ? "b" : "a" }), term: () => 1 };
  hub.use({
    name: "zones",
    sql: `CREATE TABLE item(id TEXT PRIMARY KEY, ${extra}zone TEXT, text TEXT);
          CREATE TABLE plan(id TEXT PRIMARY KEY);
          CREATE TABLE revision(id TEXT PRIMARY KEY, zone TEXT, digest TEXT);
          CREATE TABLE attachment(id TEXT PRIMARY KEY, hub TEXT, turn INTEGER, note TEXT);`,
    tables: { item: { writer: "zone" }, plan: { writer: "group" }, attachment: { writer: "agent" }, revision: { writer: "zone" } },
    digests: ["revision.digest"]
  });
  t.after(async () => { await hub.close(); hub.store.close(); });
  hub.join(id);
  return hub;
}

test("K5 a program-only session change on a solo board belongs to the same group line as its identity", async t => {
  const { kernel } = await import("./kernel.mjs");
  const h = kernel(t);
  await h.start();
  const ledger = h.localLedger, before = ledger.seq(ledger.group);
  h.tables.session.add({ name: "helper", role: "program", origin: "program", state: "idle", person: "user", since: h.now(), hub: ledger.name });
  h.tables.session.set("helper", { note: "updated" });
  h.tables.session.drop("helper");
  assert.equal(ledger.seq(ledger.group), before + 3);
});

test("I9 upgraded solo usage can retire the provisional here writer without changing turns", async t => {
  const { kernel, person } = await import("./kernel.mjs");
  const { book } = await import("../modules/usage.mjs");
  const h = kernel(t);
  const before = person(h, "worker", { hub: "here", turn: 1 });
  const item = { at: 123, input: 2, output: 3, read: 0, write: 0, cost: 0 };
  book(h, before, [{ ...item, id: "first" }]);
  await h.start();
  const home = h.localLedger.name;
  const moved = { ...before, hub: home };
  book(h, moved, [{ ...item, id: "second" }]);
  const usage = h.tables.usage.first();
  assert.deepEqual([usage.hub, usage.turn, usage.turns], [home, 1, 2]);
  assert.throws(() => h.store.write(() => h.store.run("UPDATE usage SET hub='other'")), /conflicting attachment turn/);
});

test("K10 private columns stay on the owning board, including rows predating the first link", async t => {
  const h = new Hub(new Store(":memory:")).use({
    name: "brief", sql: "CREATE TABLE brief(id TEXT PRIMARY KEY,hub TEXT,machine TEXT,turn INTEGER DEFAULT 1,title TEXT,cwd TEXT)",
    tables: { brief: { writer: "agent", privateColumns: ["cwd"] } }
  });
  t.after(async () => { await h.close(); h.store.close(); });
  h.tables.brief.add({ id: "before", hub: "a", machine: "a", title: "before", cwd: "private-first" });
  const ledger = h.join("a");
  h.tables.brief.add({ id: "after", hub: "a", title: "after", cwd: "private-second" });
  assert.equal(h.tables.brief.get("before").cwd, "private-first");
  assert.equal(h.tables.brief.get("after").cwd, "private-second");
  assert.equal(h.store.value("SELECT count(*) FROM brief WHERE cwd IS NOT NULL"), 0);
  assert.doesNotMatch(JSON.stringify([...ledger.follow("a", 1)]), /private-/);
  assert.doesNotMatch(JSON.stringify(ledger.snapshot()), /private-/);
});

test("I1 I2 I3: ledger bytes, named columns, atomic events and the logical clock survive a relay", t => {
  const a = board(t, "a"), b = board(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  const start = a.ledger.seq("a");
  a.tx(() => {
    a.tables.item.add({ id: "i", zone: "north", text: "one" });
    a.emit("item.first"); a.emit("item.second");
  });
  a.tables.item.set("i", { text: "two" });
  const [one, two] = [...a.ledger.follow("a", start)];
  assert.deepEqual(one.rows, [["item", "add", { id: "i" }, { zone: "north", text: "one" }]]);
  assert.deepEqual(two.rows, [["item", "set", { id: "i" }, { text: "two" }]]);
  assert.ok(Number.isSafeInteger(one.at) && one.at >= 100000 && two.at === one.at + 1);
  assert.equal(two.prev, a.ledger.sumAt("a", one.n));
  assert.equal(b.ledger.offer(two), "gap");
  assert.equal(b.ledger.offer({ ...one, seen: { ...one.seen, missing: 5 } }), "wait");
  assert.equal(b.ledger.offer(one), "done");
  assert.equal(b.ledger.offer(one), "known");
  assert.equal(b.ledger.offer({ ...one, trace: "differing" }), "fork");
  assert.equal(b.ledger.offer({ ...two, prev: "" }), "fork");
  assert.equal(b.ledger.offer(two), "done");
  assert.equal(b.tables.item.get("i").text, "two");
  assert.deepEqual(b.events.all("ORDER BY seq").map(e => [e.at, e.origin, e.sourceSeq, e.ledgerSeq]),
    [[100, "a", 1, one.n], [100, "a", 2, one.n]]);
  assert.equal(b.ledger.stamp(), two.at + 1);
});

test("I4: a writer cannot move a row into another home, replace a foreign row or forge its deletion", t => {
  const a = board(t, "a"), b = board(t, "b");
  a.tables.item.add({ id: "i", zone: "north", text: "one" });
  b.ledger.apply(a.ledger.snapshot());
  assert.throws(() => b.tables.item.drop("i"), /home|writer/);
  assert.throws(() => a.tables.item.set("i", { zone: "south" }), /home|writer/);
  assert.throws(() => b.store.run("INSERT OR REPLACE INTO item VALUES ('i','south','other')"), /home|writer/);
  b.tables.item.add({ id: "j", zone: "south" });
  const [line] = b.ledger.follow("b");
  assert.equal(a.ledger.offer({ ...line, rows: [["item", "drop", { id: "i" }]] }), "fork");
  assert.equal(a.tables.item.get("i").text, "one");
  assert.equal(a.ledger.offer(line), "done");
});

test("I5 S48: an older copy preserves unknown columns on a patch and forgets them on delete", t => {
  const a = board(t, "a", "future TEXT, "), b = board(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  const deliver = () => { for (const line of a.ledger.follow("a", b.ledger.seq("a"))) assert.equal(b.ledger.offer(line), "done"); };
  a.tables.item.add({ id: "i", zone: "north", text: "one", future: "kept" });
  a.tables.item.set("i", { text: "two" });
  deliver();
  assert.equal(b.tables.item.get("i").text, "two");
  assert.equal(JSON.parse(b.store.value("SELECT value FROM aside WHERE col='future'")), "kept");
  a.tables.item.drop("i"); deliver();
  assert.equal(b.store.value("SELECT count(*) FROM aside"), 0);
});

test("I4 S50: use the author's cut for a closing and check the exact last sum", t => {
  const a = board(t, "a"), c = board(t, "c");
  c.ledger.apply(a.ledger.snapshot());
  a.tables.item.add({ id: "first", zone: "north" });
  const [last] = a.ledger.follow("a", 1);
  const close = { v: 1, from: "*1", n: 1, prev: "", at: 200000, seen: { a: 1 }, term: 1, events: [], refs: [],
    rows: [["closed", "add", { ledger: "a" }, { last: 2, sum: sum(last), heir: "b", why: "gone", by: "owner", at: 200 }]] };
  assert.equal(c.ledger.offer(close, { decided: true }), "done");
  assert.equal(c.ledger.offer({ ...last, rows: [] }), "fork");
  assert.equal(c.ledger.offer(last), "done");
  const next = { ...close, from: "b", at: 300000, seen: { a: 2 }, rows: [["item", "set", { id: "first" }, { text: "new" }]] };
  assert.equal(c.ledger.offer(next), "fork");
  assert.equal(c.ledger.offer({ ...next, seen: c.ledger.vector() }), "done");
  assert.equal(c.tables.item.get("first").text, "new");
});

test("I6 E8: do not advance until a declared body has arrived and passed its digest check", t => {
  const a = board(t, "a"), b = board(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  const digest = a.objects.now("contents"), body = a.objects.frame(digest);
  a.tables.revision.add({ id: "one", zone: "north", digest });
  const [line] = a.ledger.follow("a", 1);
  assert.equal(b.ledger.offer(line), "wait");
  assert.throws(() => b.objects.accept({ ...body, body: "AAAA" }));
  assert.equal(b.ledger.seq("a"), 1);
  b.objects.accept(body);
  assert.equal(b.ledger.offer(line), "done");
});

test("I2 a wipe during catch-up switches to a checked picture on the same stream", async t => {
  const a = board(t, "a"), b = board(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  a.tables.item.add({ id: "first", zone: "north", text: "one" });
  a.tables.item.set("first", { text: "two" });
  const stream = a.ledger.stream(b.ledger.vector(), "b");
  t.after(() => stream.return());
  const first = JSON.parse((await stream.next()).value);
  assert.equal(first.n, 2);
  b.ledger.apply(first);
  a.store.run("UPDATE ledger SET wiped=1,body='{}' WHERE name='a' AND n=3");
  const image = JSON.parse((await stream.next()).value);
  assert.ok(image.snapshot);
  assert.equal(b.ledger.apply(image), true);
  assert.equal(b.tables.item.get("first").text, "two");
});

test("I2: the stream repairs a lagging board after trimming, only at a proven common cut", async t => {
  const a = board(t, "a"), b = board(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  b.tables.item.add({ id: "other", zone: "south", text: "local" });
  a.tables.item.add({ id: "first", zone: "north", text: "one" });
  a.tables.item.set("first", { text: "two" });
  a.ledger.ack("c", a.ledger.heads(), ["a", "c"]);
  a.now = () => 90000000;
  a.ledger.trim(["a", "c"]);
  assert.equal(a.store.value("SELECT base FROM head WHERE name='a'"), 3);
  const stream = a.ledger.stream(b.ledger.vector(), "b"), image = JSON.parse((await stream.next()).value);
  await stream.return();
  assert.equal(b.ledger.apply(image), true);
  assert.equal(b.tables.item.get("first").text, "two");
  assert.equal(b.tables.item.get("other").text, "local");
  assert.equal(b.ledger.seq("b"), 1);
});

test("I2 a late copy takes a picture after the age or byte limit; no limit discards the sole acknowledged history", async t => {
  for (const most of [[1024, 14], [1, 30]]) {
    const a = board(t, "a"), b = board(t, "b"), c = board(t, "c"), copies = ["a", "b", "c"];
    b.ledger.apply(a.ledger.snapshot());
    a.ledger.ack("b", b.ledger.heads(), copies);
    a.tables.item.add({ id: "large", zone: "north", text: "x".repeat(1024 * 1024) });
    c.ledger.apply(a.ledger.snapshot());
    a.ledger.ack("c", c.ledger.heads(), copies);
    a.tables.item.set("large", { text: "latest" });
    a.now = () => 15 * 86400000;
    a.ledger.trim(copies, { most, pinned: (_, n) => n === 2 });
    assert.equal(a.store.value("SELECT base FROM head WHERE name='a'"), 1);
    a.ledger.trim(copies, { most });
    assert.equal(a.store.value("SELECT base FROM head WHERE name='a'"), 2);
    assert.equal([...a.ledger.follow("a", 2)].length, 1);
    const stream = a.ledger.stream(b.ledger.vector(), "b");
    const image = JSON.parse((await stream.next()).value);
    await stream.return();
    assert.ok(image.snapshot);
    b.ledger.apply(image);
    assert.equal(b.tables.item.get("large").text, "latest");
  }
});

test("I2 a restart keeps a late copy's checkpoint for catch-up, not its live confirmation", async t => {
  const file = path.join(root, "late-copy.sqlite"), copies = ["a", "b", "c"];
  const first = member(t, "a", "a", file), b = member(t, "b"), c = member(t, "c");
  await first.do("post", { words: ["one"] });
  b.ledger.apply(first.ledger.snapshot());
  first.ledger.ack("b", b.ledger.heads(), copies);
  const n = b.ledger.seq("a");
  assert.ok(n > 1);
  await stop(first);

  const a = member(t, "a", "a", file);
  assert.equal(a.ledger.acked("b", "a"), 0);
  await a.do("post", { words: ["two"] });
  a.now = () => 15 * 86400000;
  assert.equal(a.ledger.trim(copies), false);
  c.ledger.apply(a.ledger.snapshot());
  a.ledger.ack("c", c.ledger.heads(), copies);
  a.ledger.trim(copies);
  assert.ok(a.store.value("SELECT base FROM head WHERE name='a'") > n);
  const stream = a.ledger.stream(b.ledger.vector(), "b");
  const image = JSON.parse((await stream.next()).value);
  await stream.return();
  const fork = member(t, "a");
  await fork.do("post", { words: ["different"] });
  assert.equal(fork.ledger.seq("a"), n);
  assert.throws(() => fork.ledger.apply(image), /local branch/);
  assert.equal(b.ledger.apply(image), true);
  assert.deepEqual(b.tables.note.all().map(r => r.text), ["one", "two"]);
});

test("I2: a trim timer firing while pinned re-arms and trims after unpin without a new peer ACK", t => {
  const a = board(t, "a"), deadlines = new Map();
  a.at = (name, at, run) => deadlines.set(name, { at, run });
  a.tables.item.add({ id: "first", zone: "north" });
  a.ledger.ack("b", a.ledger.heads(), ["a", "b"]);
  const first = deadlines.get("ledger trim");
  assert.equal(first.at, 100 + 86400000);
  a.now = () => first.at + 100;
  a.store.tx(() => a.store.run("INSERT INTO closing VALUES('absent','r','[]','[]','gone','owner',100)"));
  first.run();
  assert.equal(a.store.value("SELECT base FROM head WHERE name='a'"), 0);
  const retry = deadlines.get("ledger trim");
  assert.ok(retry && retry !== first, "pinned trim must re-arm its timer");
  assert.equal(retry.at, first.at + 100 + 60_000);
  a.store.tx(() => a.store.run("DELETE FROM closing"));
  a.now = () => retry.at;
  retry.run();
  assert.equal(a.store.value("SELECT base FROM head WHERE name='a'"), 2);
});

test("I2: a verified ACK schedules retention once; a closing fence pins the prefix until another ACK", t => {
  const a = board(t, "a"), deadlines = new Map();
  a.at = (name, at, run) => deadlines.set(name, { at, run });
  a.tables.item.add({ id: "first", zone: "north" });
  const ack = () => a.ledger.ack("b", a.ledger.heads(), ["a", "b"]);
  ack();
  const next = deadlines.get("ledger trim");
  assert.equal(next.at, 100 + 86400000);
  a.now = () => next.at + 100;
  a.store.tx(() => a.store.run("INSERT INTO closing VALUES('absent','r','[]','[]','gone','owner',100)"));
  next.run();
  assert.equal(a.store.value("SELECT base FROM head WHERE name='a'"), 0);
  a.store.tx(() => a.store.run("DELETE FROM closing"));
  ack();
  deadlines.get("ledger trim").run();
  assert.equal(a.store.value("SELECT base FROM head WHERE name='a'"), 2);
});

test("I8: staging the group line does not publish rows or events; only the decision does", t => {
  const a = board(t, "a");
  const { line, result } = a.ledger.stage(() => {
    a.tables.plan.add({ id: "one" });
    a.emit("plan.added");
    a.after(() => assert.fail("staged effect"));
    return "one";
  }, undefined, { term: 2 });
  assert.equal(result, "one");
  assert.equal(a.tables.plan.count(), 0);
  assert.equal(a.seq, 0);
  assert.equal(a.ledger.offer(line), "wait");
  assert.equal(a.ledger.ready(line), true);
  assert.equal(a.tables.plan.count(), 0);
  assert.equal(a.ledger.offer(line, { decided: true }), "done");
  assert.equal(a.tables.plan.count(), 1);
  assert.equal(a.events.get(1).origin, a.ledger.group);
});

test("I4 I8: a lone hub journals group changes before pairing, not as ordinary local lines", async t => {
  const hub = new Hub(new Store(":memory:"), { now: () => 100 });
  hub.use({ name: "solo", sql: "CREATE TABLE singleton(id TEXT PRIMARY KEY)", tables: { singleton: { writer: "group" } } });
  t.after(async () => { await hub.close(); hub.store.close(); });
  await hub.start();
  hub.tx(() => { hub.tables.singleton.add({ id: "first" }); hub.emit("singleton.add"); });
  const ledger = hub.localLedger;
  assert.equal(ledger.seq(ledger.group), 1);
  assert.equal(hub.events.get(1).origin, ledger.group);
  assert.equal([...ledger.follow(ledger.group)][0].rows[0][0], "singleton");
});

test("I4: only a complete later attachment may displace a current writer", t => {
  const a = board(t, "a"), b = board(t, "b");
  a.tables.attachment.add({ id: "agent", hub: "a", turn: 1, note: "work" });
  b.ledger.apply(a.ledger.snapshot());
  b.tables.attachment.set("agent", { hub: "b", turn: 2 });
  const [line] = b.ledger.follow("b");
  assert.equal(a.ledger.offer({ ...line, rows: [["attachment", "set", { id: "agent" }, { hub: "b", turn: 2 }]] }), "fork");
  assert.equal(a.ledger.offer(line), "done");
  assert.equal(a.tables.attachment.get("agent").note, "work");
  assert.throws(() => a.tables.attachment.set("agent", { hub: "a" }), /turn/);
});

test("I1 I3: independent standalone starts keep distinct origins on the first pairing", async t => {
  const hubs = await Promise.all(["a", "b"].map(async (id, i) => {
    const hub = new Hub(new Store(":memory:"), { now: () => 100 + i });
    t.after(async () => { await hub.close(); hub.store.close(); });
    hub.use({ name: "mail", tables: { mail: { writer: "here" } }, sql: "CREATE TABLE mail(id TEXT PRIMARY KEY,hub TEXT DEFAULT 'here')" });
    await hub.start();
    hub.tables.mail.add({ id });
    const start = hub.emit("hub.started");
    hub.peer = { id, seed: "a" };
    hub.join(id);
    return { hub, start };
  }));
  const [{ hub: a, start: startA }, { hub: b, start: startB }] = hubs;
  assert.notEqual(startA.origin, startB.origin);
  b.ledger.apply(a.ledger.snapshot());
  for (const line of b.ledger.follow(startB.origin)) a.ledger.apply(line);
  assert.equal(a.events.count("kind='hub.started'"), 2);
  assert.equal(a.tables.mail.get("b").hub, "b");
  assert.deepEqual(a.tables.mail.all("ORDER BY id"), b.tables.mail.all("ORDER BY id"));
  assert.deepEqual(a.ledger.heads(), b.ledger.heads());
});

test("I4: first pairing binds only the solo writer's rows to the named machine", async t => {
  const h = new Hub(new Store(":memory:"), { now: () => 100 });
  t.after(async () => { await h.close(); h.store.close(); });
  h.use({ name: "mail", tables: { mail: { writer: "here" } },
    sql: "CREATE TABLE mail(id TEXT PRIMARY KEY, hub TEXT DEFAULT 'here', text TEXT)" });
  await h.start();
  h.tables.mail.add({ id: "old", text: "prior" });
  h.tables.mail.add({ id: "new", text: "current", hub: h.localLedger.name });
  h.peer = { seed: "a" };
  h.join("a");
  for (const id of ["old", "new"]) {
    assert.equal(h.tables.mail.get(id).hub, "a");
    h.tables.mail.set(id, { text: "kept" });
  }
  assert.throws(() => h.tables.mail.add({ id: "foreign", hub: "b" }), /writer/);
});

test("I5: replaying the solo prefix and enrollment reproduces named ownership and merges duplicate read times", async t => {
  const h = () => {
    const hub = new Hub(new Store(":memory:"), { now: () => 100 });
    t.after(async () => { await hub.close(); hub.store.close(); });
    hub.use({ name: "mail", sql: `
      CREATE TABLE mail(id TEXT PRIMARY KEY, hub TEXT DEFAULT 'here', text TEXT);
      CREATE TABLE seen(message TEXT, reader TEXT, [end] TEXT, hub TEXT, handed INTEGER, read INTEGER,
        PRIMARY KEY(message,reader,[end],hub)) WITHOUT ROWID`,
      tables: { mail: { writer: "here" }, seen: { key: "message", writer: "end" } } });
    return hub;
  };
  const a = h(), b = h();
  await a.start();
  const solo = a.localLedger.name;
  a.tables.mail.add({ id: "old", text: "before" });
  a.tables.mail.add({ id: "current", hub: solo, text: "before" });
  a.tables.seen.add({ message: "old", reader: "reader", end: "", hub: "here", handed: 20, read: 100 });
  a.tables.seen.add({ message: "old", reader: "reader", end: "", hub: solo, handed: 10, read: 200 });
  a.peer = { seed: "a" };
  a.join("a");
  a.tables.mail.set("old", { text: "changed" });
  a.tables.mail.set("current", { text: "after" });
  b.peer = { seed: "a" };
  b.join("b");
  for (const name of [solo, "a"]) for (const line of a.ledger.follow(name)) b.ledger.apply(line);
  assert.deepEqual(b.tables.mail.all(), a.tables.mail.all());
  assert.equal(b.tables.seen.count(), 1);
  const receipt = b.tables.seen.first();
  assert.equal(receipt.hub, "a");
  assert.equal(receipt.read, 100);
  assert.equal(receipt.handed, 10);
});

test("I3: an advanced position cannot contain an older logical timestamp", t => {
  const a = board(t, "a"), b = board(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  a.tables.item.add({ id: "first", zone: "north" });
  const [line] = a.ledger.follow("a", 1);
  assert.equal(b.ledger.offer({ ...line, at: 1 }), "fork");
  assert.equal(b.tables.item.count(), 0);
});

test("S88: a far future line cannot advance the local clock or the head", t => {
  const a = board(t, "a"), b = board(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  a.now = () => 3 * 86400000;
  a.emit("tomorrow");
  const [line] = a.ledger.follow("a", b.ledger.seq("a"));
  assert.equal(b.ledger.offer(line), "wait");
  assert.ok(b.ledger.stamp() < line.at);
  b.now = a.now;
  assert.equal(b.ledger.offer(line), "done");
});

test("S88 I12: buffered future lines resume on the kernel clock without another incoming packet", t => {
  const a = board(t, "a"), b = board(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  const deadlines = new Map();
  b.at = (name, at, run) => at == null ? deadlines.delete(name) : deadlines.set(name, { at, run });
  a.now = () => 3 * 86400000;
  a.emit("future");
  const [line] = a.ledger.follow("a", 1);
  assert.equal(b.ledger.apply(line), false);
  const deadline = deadlines.get("ledger clock");
  assert.equal(deadline.at, Math.ceil(line.at / 1000) - 60000);
  b.now = () => deadline.at;
  deadline.run();
  assert.equal(b.ledger.seq("a"), line.n);
  assert.equal(b.events.count("kind='future'"), 1);
});

test("one commit, one entry: rollback, fencing, ordered replay and local reactions", async t => {
  const a = member(t, "a"), b = member(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  const { a: start } = b.ledger.vector(), seen = [];
  a.listen(({ entry }) => { if (entry) seen.push(entry); });
  assert.throws(() => a.tx(() => { a.tables.note.add({ text: "lost" }); a.emit("note.sent"); throw Error("rollback"); }), /rollback/);
  a.tx(() => a.tables.local.add({ name: "not copied" }));
  await a.do("post", { words: ["one"] });
  await a.do("post", { words: ["two"] });
  assert.equal(seen.length, 2);
  const [one, two] = JSON.parse(JSON.stringify([...a.ledger.follow("a", start)]));
  assert.throws(() => b.ledger.apply(two), /gap/);
  b.live.helm.fence = () => 2;
  assert.throws(() => b.ledger.apply(one), /term/);
  b.live.helm.fence = () => 1;
  b.emit("other");
  const ready = b.ledger.wait("a", two.n);
  for (const e of [one, one, two]) b.ledger.apply(e);
  await ready;
  assert.equal(b.acted, 0);
  assert.equal(b.seen, 2);
  assert.equal(b.tables.local.count(), 0);
  assert.deepEqual(b.tables.note.all(), a.tables.note.all());
  assert.equal(b.events.get(2).detail, "longer");
  assert.equal(b.events.get(2).origin, "a");
  b.emit("answer");
  assert.ok(b.store.value("SELECT at FROM head WHERE name='b'") > two.at);
  a.ledger.ack("b", b.ledger.heads(), ["a", "b", "c"]);
  a.ledger.trim(["a", "b", "c"]);
  assert.equal([...a.ledger.follow("a", start)].length, 2);
  a.ledger.ack("c", b.ledger.heads(), ["a", "b", "c"]);
  a.ledger.trim(["a", "b", "c"]);
  assert.equal([...a.ledger.follow("a", start)].length, 2);
  a.now = () => 86401000;
  a.ledger.trim(["a", "b", "c"]);
  assert.throws(() => [...a.ledger.follow("a", start)], { code: "SNAPSHOT" });
  const c = member(t, "c");
  c.ledger.apply(a.ledger.snapshot());
  assert.equal(c.tables.local.count(), 0);
  assert.deepEqual(c.tables.note.all(), a.tables.note.all());
  assert.deepEqual(c.ledger.vector(), a.ledger.vector());
  assert.equal(c.ledger.apply(a.ledger.snapshot()), false);
  c.now = a.now;
  a.emit("later");
  assert.throws(() => c.ledger.apply(a.ledger.snapshot()), /empty/);
});

test("calls commit their reply with the mutation, never pass local authority or run twice", async t => {
  const a = member(t, "a"), b = member(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  b.peer.request = async (home, operation, request) => {
    assert.equal(home, "a");
    assert.equal(operation, "call");
    const { verb, args, caller, key } = request;
    assert.equal(args.cwd, undefined);
    assert.equal(caller.pane, undefined);
    const send = () => a.ledger.receive(verb, args, caller, key, "b", request);
    const [first, second] = await Promise.all([send(), send()]);
    assert.deepEqual(first, second);
    assert.deepEqual(await send(), first);
    for (const entry of a.ledger.follow("a", b.ledger.seq("a"))) b.ledger.apply(entry);
    await b.ledger.wait(first.origin, first.seq);
    return first;
  };
  const n = await b.do("post", { words: ["once"], cwd: "/local" }, { name: "user", person: "user", trust: "own", role: "user", pane: {} });
  assert.equal(b.tables.note.get(n).text, "once");
  assert.equal(a.tables.note.count(), 1);
  assert.equal(b.acted, 0);
  await assert.rejects(a.ledger.receive("post", { words: ["forged"] }, { name: "lead", role: "user" }, "x", "b"), /identity|session/);
  a.live.helm.lead = () => undefined;
  await assert.rejects(a.do("post", { words: ["no"] }), /lead/);
});

async function reserves(hubs) {
  const ids = hubs.map(h => h.ledger.id);
  const offline = new Set();
  for (const h of hubs) {
    if (h !== hubs[0]) h.ledger.apply(hubs[0].ledger.snapshot());
    h.later = () => {};
    Object.assign(h.peer, {
      own: { generation: { life: 1, incarnation: "blocks" } }, voters: () => ids, copies: () => ids,
      handle() {}, ids: () => ids.filter(id => id !== h.ledger.id && !offline.has(id)),
      async request(id, op, args) {
        if (offline.has(id) || offline.has(h.ledger.id)) throw Error("offline");
        const target = hubs[ids.indexOf(id)];
        if (op === "numbers") return target.ledger.numbers.grant(args, h.ledger.id);
        assert.equal(op, "helm");
        return target.live.helm.receive(structuredClone(args), h.ledger.id);
      }
    });
    delete h.live.helm;
    lead.join(h);
  }
  await hubs[0].live.helm.tick();
  for (const h of hubs) await h.ledger.numbers.refill();
  return offline;
}

test("I10 S85 grants are above old solo IDs and never reused after a handover or recovery", async t => {
  const hubs = ["a", "b", "c"].map(id => member(t, id)), [a, b, c] = hubs;
  a.tx(() => a.tables.note.add({ id: 4200, text: "old", hub: a.ledger.name }));
  const offline = await reserves(hubs);
  const issued = new Set();
  const take = (h, n) => {
    for (let i = 0; i < n; ++i) {
      const id = h.tx(() => h.ledger.numbers.next("note"));
      assert.ok(id > 4200 && !issued.has(id));
      issued.add(id);
    }
  };
  for (const h of hubs) take(h, 12);
  offline.add("b");
  await a.live.helm.elect("c");
  take(b, 40);
  const high = c.store.value("SELECT max(first+size-1) FROM block");
  c.ledger.numbers.burn("c");
  assert.throws(() => take(c, 1), /numbers/);
  await c.ledger.numbers.refill();
  take(c, 64);
  assert.ok(Math.max(...issued) > high);
  assert.equal(issued.size, 140);
});

test("a session keeps its local authority, including when a pre-existing hub becomes the seed", async t => {
  const { kernel, person } = await import("./kernel.mjs");
  const a = kernel(t), b = kernel(t);
  const hidden = { block: "private-block", key: "private-key", log: "/private-log", cwd: "/private-folder", pane: "private-pane" };
  person(a, "before", hidden);
  for (const [id, hub] of [["a", a], ["b", b]]) {
    hub.later = () => {};
    hub.peer = { id, seed: "a", handle() {}, stop() {} };
    hub.join(id);
  }
  a.emit("peer.drift", { detail: "private-setting" });
  const image = a.ledger.snapshot();
  assert.ok(!JSON.stringify(image.rows).includes("private-"));
  assert.ok(!JSON.stringify(image.events).includes("private-setting"));
  b.ledger.apply(image);
  assert.equal(b.tables.session.get("before")?.machine, "a");
  assert.equal(a.tables.session.first("WHERE block = ?", hidden.block).key, hidden.key);
  assert.equal(a.store.value("SELECT key FROM session WHERE name = 'before'"), null);
  a.emit("peer.drift", { detail: "private-setting" });
  assert.equal(a.ledger.seq("a"), image.vector.a);
  a.tx(() => person(a, "after", hidden));
  a.tx(() => a.tables.session.set("after", { note: "visible", key: "private-rotated", noted: { token: "private-secret" } }));
  for (const entry of a.ledger.follow("a", image.vector.a)) {
    assert.ok(!JSON.stringify(entry.rows).includes("private-"));
    b.ledger.apply(entry);
  }
  assert.equal(a.tables.session.get("after").key, "private-rotated");
  assert.equal(b.tables.session.get("after").note, "visible");
  for (const name of ["before", "after"]) for (const field of Object.keys(hidden)) assert.equal(b.tables.session.get(name)[field], null);
});

test("two real hubs route zone work, deliver locally once, and order an answer after its question", { timeout: 5000 }, async t => {
  const { kernel, person } = await import("./kernel.mjs");
  const { Peers } = await import("../modules/peer.mjs");
  const { duplexPair } = await import("node:stream");
  const a = kernel(t), b = kernel(t), [x, y] = duplexPair(), hands = [];
  for (const [id, hub] of [["a", a], ["b", b]]) {
    hub.now = () => id === "a" ? 100000 : 90000;
    hub.later = () => {};
    hub.hand = async s => { hands.push(id + ":" + s.name); return true; };
    new Peers(hub, { id, seed: "a" });
  }
  await Promise.all([a.peer.attach(x, { dial: true }), b.peer.attach(y)]);
  await b.ledger.wait("a", 1);
  await a.live.helm.tick();
  await Promise.all([a.ledger.numbers.refill(), b.ledger.numbers.refill()]);
  await a.do("zone.open", { words: ["core"], options: { home: "a" } });
  await b.ledger.wait("a", a.ledger.seq("a"));
  await a.do("zone.open", { words: ["core.mini"], options: { home: "b" } });
  await a.do("task.add", { words: ["on the other hub"], options: { zone: "core.mini" } });
  const task = b.tables.task.first();
  assert.equal(task?.zone, "core.mini");
  assert.equal(a.tables.task.get(task.id).title, "on the other hub");
  await assert.rejects(a.do("task.split", { words: [task.id, "./plan"] }), /stdin|book|local/);
  await a.do("task.set", { words: ["T" + task.number], options: { line: ["title: edited"] } });
  assert.equal(b.tables.task.get(task.id).title, "edited");
  const one = person(a, "one"), two = person(b, "two", { zone: "core.mini" });
  await Promise.all([a.ledger.wait("b", b.ledger.seq("b")), b.ledger.wait("a", a.ledger.seq("a"))]);
  await a.do("ask", { words: ["@two question"] }, speaker(a,one));
  await b.ledger.wait("a", a.ledger.seq("a"));
  assert.deepEqual(hands, ["b:two"]);
  const q = b.tables.message.first("WHERE kind = 'question'");
  await b.do("answer", { words: [String(q.id), "done"] }, speaker(b,two));
  await a.ledger.wait("b", b.ledger.seq("b"));
  const answer = a.tables.message.first("WHERE kind = 'answer'");
  assert.deepEqual(hands, ["b:two", "a:one"]);
  assert.equal(q.at, a.now());
  assert.equal(answer.at, q.at + 1);
  assert.ok(a.tables.message.get(q.id).answered);
  await b.ledger.wait("a", a.ledger.seq("a"));
  for (const hub of [a, b]) {
    assert.deepEqual(hub.read("messages", {}).rows.map(m => m.id), [answer.id, q.id]);
    assert.equal(hub.read("messages", { before: answer.id }).rows[0].id, q.id);
    assert.equal(hub.tables.message.get(q.id).answered, answer.at);
  }
  const queued = person(a, "waiting", { state: "starting" });
  let bundle;
  a.hand = async (_, text) => { bundle = text; return true; };
  a.tx(() => {
    for (const [id, at, text] of [[500, 110, "first note"], [400, 120, "second note"]]) {
      a.tables.message.add({ id, at, text, sender: "user", to: [queued.name], kind: "note", urgent: 1, hub: a.ledger.id });
      a.tables.receipt.add({ message: id, reader: queued.name, hub: a.ledger.id });
    }
    a.tables.session.set(queued.name, { state: "idle" });
    a.emit("session.idle", { ref: "session/" + queued.name });
  });
  assert.match(bundle, /first note[\s\S]*second note/);
});

test("a relay cannot deliver an answer before the question even across origins", t => {
  const a = member(t, "a"), b = member(t, "b"), c = member(t, "c");
  for (const h of [b, c]) h.ledger.apply(a.ledger.snapshot());
  a.emit("question");
  const [question] = a.ledger.follow("a", 1);
  b.ledger.apply(question);
  b.emit("answer");
  b.emit("after");
  for (const e of b.ledger.follow("b")) c.ledger.apply(e);
  assert.equal(c.seq, 0);
  c.ledger.apply(question);
  assert.deepEqual(c.events.all("ORDER BY seq").map(e => e.kind), ["question", "answer", "after"]);
});

test("three hubs converge after 3,000 seeded cuts, delays, retries and duplicate deliveries", async t => {
  const hubs = ["a", "b", "c"].map(id => member(t, id)), [a] = hubs;
  let seed = 9257, calls = 0;
  const pick = n => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) >>> 8) % n;
  for (const h of hubs) h.verbs.get("post").at = (hub, { text }) => text[0];
  const offline = await reserves(hubs);
  for (const h of hubs) offline.add(h.ledger.id);
  const delayed = [], ids = new Set();
  for (let i = 0; i < 3000; i++) {
    const { ledger: home } = hubs[pick(3)], { ledger: sender } = hubs[pick(3)];
    if (pick(3) === 0) {
      const send = () => home.receive("post", { words: [home.id + i] }, { name: "user", role: "user" }, String(i), sender.id);
      const reply = await send();
      if (pick(2)) assert.deepEqual(await send(), reply);
      ids.add(reply.result);
      calls++;
    } else if (sender !== home) {
      const entry = sender.follow(sender.id, home.seq(sender.id)).next().value;
      if (entry && pick(3)) {
        if (pick(3)) home.apply(entry);
        delayed.push(() => home.apply(entry));
      }
    }
    if (delayed.length && pick(3) === 0) delayed.splice(pick(delayed.length), 1)[0]();
  }
  for (const target of hubs) for (const { ledger } of hubs) {
    for (const e of ledger.follow(ledger.id, target.ledger.seq(ledger.id))) target.ledger.apply(e);
  }
  assert.equal(ids.size, calls);
  // The reactor yields between slices. Drain its actual persisted reader, not a wall-clock delay.
  const behind = h => h.store.value("SELECT seq FROM reader WHERE name='on'") < h.seq;
  for (let i = 0; i <= calls && hubs.some(behind); ++i) await yieldTurn();
  assert.ok(!hubs.some(behind));
  assert.equal(hubs.reduce((n, h) => n + h.acted, 0), calls);
  const ordered = h => h.store.all("SELECT text FROM event JOIN ledger ON name=origin AND n=ledgerSeq ORDER BY ledger.at,origin,sourceSeq").map(e => e.text).join();
  for (const h of hubs) {
    assert.equal(h.tables.note.count(), calls);
    assert.equal(h.seen, calls);
    assert.ok(ordered(a) === ordered(h));
  }
});

test("SIGKILL between SQLite writes loses neither an acknowledged call nor its reply and never consumes an uncommitted block", t => {
  const file = path.join(root, "crash.sqlite");
  const args = ["post", { words: ["once"] }, { name: "user", role: "user" }, "stable", "b"];
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { Hub } from "./core/hub.mjs";
    import { Store } from "./core/store.mjs";
    import { writeSync } from "node:fs";
    import { attach } from "./core/guard.mjs";
    import { builtIn } from "./core/guard-rules.mjs";
    const hub = (${member.toString()})({ after() {} }, "a", "a", process.argv[1]);
    writeSync(1, JSON.stringify(await hub.ledger.receive(...${JSON.stringify(args)})));
    const tx = hub.store.tx.bind(hub.store);
    hub.store.tx = run => tx(() => { run(); process.kill(process.pid, "SIGKILL"); });
    await hub.ledger.receive("post", { words: ["interrupted"] }, { name: "user", role: "user" }, "again", "b");
  `, file], { encoding: "utf8", timeout: 5000 });
  assert.equal(child.signal, "SIGKILL", child.stderr);
  const ack = JSON.parse(child.stdout), live = member(t, "a", "a", file);
  assert.equal(live.ledger.seq("a"), ack.seq);
  assert.equal(live.tables.note.count(), 1);
  return live.ledger.receive(...args).then(async reply => {
    assert.deepEqual(reply, ack);
    const next = await live.do("post", { words: ["replacement"] });
    assert.equal(next, ack.result + 1);
    assert.deepEqual(live.tables.note.all().map(r => r.text), ["once", "replacement"]);
    const b = member(t, "b");
    b.ledger.apply(live.ledger.snapshot());
    assert.deepEqual(b.tables.note.all(), live.tables.note.all());
  });
});

test("a third live hub joins during writes and relays the tail to both original writers", { timeout: 5000 }, async t => {
  const { Peers, peer } = await import("../modules/peer.mjs");
  const { duplexPair } = await import("node:stream");
  const hubs = ["a", "b", "c"].map(id => {
    const h = new Hub(new Store(":memory:")).use(peer, {
      name: "posts", shared: ["post"], sql: "CREATE TABLE post (id TEXT PRIMARY KEY, text TEXT)", tables: { post: {} }
    });
    new Peers(h, { id, seed: "a" });
    t.after(async () => { await h.close(); h.store.close(); });
    return h;
  });
  const [a, b, c] = hubs;
  const attach = async (one, two) => {
    const [x, y] = duplexPair();
    await Promise.all([one.peer.attach(x, { dial: true }), two.peer.attach(y)]);
  };
  const write = (h, id) => h.tx(() => { h.tables.post.add({ id, text: id }); h.emit("post.sent", { text: id }); });
  write(a, "start");
  await attach(a, b);
  await b.ledger.wait("a", 2);
  write(b, "reply");
  await a.ledger.wait("b", 1);
  const joining = attach(b, c);
  write(a, "during");
  await joining;
  write(b, "tail");
  await c.ledger.wait("a", 3);
  await c.ledger.wait("b", 2);
  write(c, "acknowledged");
  await a.ledger.wait("c", 1);
  for (const hub of hubs) {
    assert.deepEqual(hub.ledger.vector(), { a: 3, b: 2, c: 1 });
    assert.equal(hub.tables.post.count(), 5);
    assert.equal(hub.seq, 5);
  }
});

test("a paused stream skips a prefix acknowledged over a faster route before trimming", t => {
  const a = member(t, "a");
  for (let i = 0; i < 100; i++) a.emit("tick");
  const stream = a.ledger.follow("a", 1, "b");
  assert.equal(stream.next().value.n, 2);
  a.ledger.ack("b", { a: [71, a.ledger.sumAt("a", 71)] }, ["a", "b"]);
  assert.deepEqual([...stream].map(e => e.n), Array.from({ length: 30 }, (_, n) => 72 + n));
});

test("a restarted mini never adopts replicated sessions or file paths of a hub named here", async t => {
  const { kernel, person, stop } = await import("./kernel.mjs");
  const file = path.join(root, "mini.sqlite");
  const reopen = (id, path) => {
    const h = kernel(t, path);
    h.peer = { id, seed: "here", handle() {}, stop() {} };
    h.later = () => {};
    h.join(id);
    return h;
  };
  const a = reopen("here"), joining = reopen("mini", file);
  joining.emit("hub.started", { by: "hub" });
  assert.throws(() => person(joining, "before-copy"), /first board snapshot/);
  await stop(joining);
  const b = reopen("mini", file);
  b.emit("hub.started", { by: "hub" });
  person(a, "one", { key: "local-auth" });
  a.tables.artifact.add({ id: 5, at: 1, kind: "file", place: "/first" });
  a.store.run("INSERT INTO capture_path(entry,path) VALUES(?,?)", 5, "/private/first");
  b.ledger.apply(a.ledger.snapshot());
  assert.equal(b.tables.session.get("before-copy"), undefined);
  for (const entry of b.ledger.follow("mini")) a.ledger.apply(entry);
  assert.equal(a.events.count("kind = 'hub.started' AND origin = 'mini'"), 2);
  person(b, "two", { key: "other-auth" });
  await stop(b);
  const back = reopen("mini", file);
  assert.equal(back.tables.session.get("one").machine, "here");
  assert.equal(back.tables.session.get("one").key, null);
  assert.equal(back.tables.session.get("two").machine, "mini");
  assert.equal(back.tables.session.get("two").key, "other-auth");
  assert.equal(back.tables.artifact.get(5).machine, "here");
  assert.equal(back.store.value("SELECT count(*) FROM capture_path"), 0);
  assert.throws(() => back.tables.session.set("one", { role: "lead" }), /another hub/);
});

test("a silent update cannot use the wrong home or an old term; a run and its evidence stay with their source", async t => {
  const { kernel } = await import("./kernel.mjs");
  const [a, b] = ["a", "b"].map(id => {
    const hub = kernel(t);
    hub.later = () => {};
    hub.peer = { id, seed: "a", handle() {}, stop() {} };
    hub.join(id);
    hub.live.helm = { term: () => 1, lead: () => "a", fence: () => 1, homeOf: () => "a" };
    return hub;
  });
  a.tx(() => a.tables.zone.add({ id: "core", title: "Core", home: "a", epoch: 1, state: "open", opened: 1 }));
  b.ledger.apply(a.ledger.snapshot());
  const copy = () => { for (const entry of a.ledger.follow("a", b.ledger.seq("a"))) b.ledger.apply(entry); };
  assert.throws(() => b.tables.zone.set("core", { title: "not mine" }), /home/);
  a.tables.zone.set("core", { title: "valid" });
  b.live.helm.fence = () => 2;
  assert.throws(copy, /term/);
  assert.notEqual(b.tables.zone.get("core").title, "valid");
  b.live.helm.fence = () => 1;
  copy();
  const run = a.tables.run.add({ at: a.now(), command: "work", label: "shared check", state: "running", machine: "a", home: "a" });
  copy();
  assert.equal(b.tables.run.get(run).state, "running");
  await b.modules.run.start(b);
  assert.equal(b.tables.run.get(run).state, "running");
  a.tables.run.set(run, { state: "passed", code: 0 });
  b.emit("local", { detail: "unrelated local evidence" });
  const source = a.emit("test.report", { text: "the evidence", detail: "source detail" });
  const id = a.tx(() => {
    const id = a.tables.trouble.add({ class: "test", state: "open", first: 1, last: 1, log: source.seq, title: "Check failed", hub: "a", machine: "a" });
    a.emit("trouble.open", { ref: "trouble/" + id, data: { source: source.seq } });
    return id;
  });
  copy();
  assert.equal(b.tables.run.get(run).state, "passed");
  const trouble = b.read("trouble", { id });
  assert.equal(b.events.get(trouble.log).detail, "source detail");
  assert.equal(trouble.steps[0].detail, "source detail");
  assert.throws(() => b.tables.trouble.set(id, { title: "not mine" }), /wrong home or writer/);
  assert.equal(b.tables.trouble.get(id).title, "Check failed");
});

test("S88: verified clock-back-correction accepts future-stamped withheld lines while preserving monotonic causal order and unverified quarantine", t => {
  let nowA = 1_000_000, nowB = 1_000_000;
  const a = board(t, "a"), b = board(t, "b");
  a.now = () => nowA;
  b.now = () => nowB;
  b.ledger.apply(a.ledger.snapshot());
  // a jumps +3d fast and writes two withheld lines
  nowA += 3 * 86400000;
  a.tables.item.add({ id: "fast-1", zone: "north", text: "written-while-fast" });
  a.emit("fast.note");
  const [line1, line2] = [...a.ledger.follow("a", b.ledger.seq("a"))];
  // Without clock verification, b still quarantines the future line and refuses to advance its clock
  assert.equal(b.ledger.offer(line1), "wait");
  assert.ok(b.ledger.stamp() < line1.at);
  // a fixes its clock -3d back to match b and writes another line (monotonic logical clock stays > line2.at)
  nowA -= 3 * 86400000;
  a.tables.item.add({ id: "after-fix", zone: "north", text: "written-after-fix" });
  const [line3] = [...a.ledger.follow("a", line2.n)];
  assert.ok(line3.at > line2.at && line2.at > line1.at);
  // Once peer clock alignment is verified, b accepts withheld line1, and line2/line3 follow monotonically without 72h wait
  assert.equal(b.ledger.offer(line1, { source: "a", verifiedClock: true }), "done");
  assert.equal(b.ledger.offer(line2), "done");
  assert.equal(b.ledger.offer(line3), "done");
  assert.equal(b.tables.item.get("fast-1").text, "written-while-fast");
  assert.equal(b.tables.item.get("after-fix").text, "written-after-fix");
  assert.ok(b.ledger.stamp() > line3.at);
  // A fresh unverified +3d jump beyond the accepted logical clock is still quarantined
  nowA = 1_000_000 + 6 * 86400000;
  a.tables.item.add({ id: "fast-2", zone: "north", text: "second-jump" });
  const [line4] = [...a.ledger.follow("a", line3.n)];
  assert.equal(b.ledger.offer(line4), "wait");
});
