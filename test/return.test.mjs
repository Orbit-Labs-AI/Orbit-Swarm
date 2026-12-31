import "./home.mjs";
import { attach } from "../core/guard.mjs";
import { builtIn } from "../core/guard-rules.mjs";
import { PassThrough } from "node:stream";
import { mkdtempSync, writeFileSync, rmSync, renameSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { paired } from "./paired.mjs";
import { kernel, root } from "./kernel.mjs";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { fileMark, sameFile } from "../core/picture.mjs";

function board(t, id = "a", newer = false) {
  const hub = new Hub(new Store(":memory:"), { now: () => 100 });
  hub.peer = { seed: "a", own: { generation: { life: 1, incarnation: "original", board: "board" }, erased: {} },
    links: new Map(), handlers: new Map(), copies: () => ["a", "b"], handle(key, handler) { this.handlers.set(key, handler); } };
  hub.live.helm = { term: () => 1, lead: () => "a" };
  t.after(attach(hub, { active: () => builtIn, signals() {}, plan() {} }));
  hub.use({
    name: "notes", shared: ["note"],
    sql: `CREATE TABLE note(id TEXT PRIMARY KEY, ${newer ? "future TEXT," : ""} text TEXT); CREATE TABLE private_note(id TEXT PRIMARY KEY);`,
    tables: { note: {}, private_note: {} },
    events: { "note.sent": { keep: "year" } },
    verbs: { post: { right: "work", at: h => h.live.helm.lead(), args: "<text:text>", say: "Post a note", eg: ["swarm post ready"], run(h, { text }) {
      h.tables.note.add({ id: "one", text });
      h.emit("note.sent", { ref: "note/one" });
      return "one";
    } } }
  });
  t.after(async () => { await hub.close(); hub.store.close(); });
  hub.join(id);
  return hub;
}

async function copy(a, b) {
  const stream = new PassThrough();
  await Promise.all([b.ledger.picture.load(stream), a.ledger.picture.give(stream, b.ledger.heads())]);
}

test("I11 S52: only an authenticated current full copy may ask for a picture or table sums", async t => {
  const a = board(t), b = board(t, "b"), { links, handlers, own } = a.peer;
  a.tables.note.add({ id: "one", text: "shared" });
  const ask = async (kind, from = "b") => handlers.get(kind)({}, from);
  await assert.rejects(ask("digest"), /copy/);
  links.set("witness", { info: own.generation });
  await assert.rejects(ask("picture", "witness"), /copy/);
  links.set("b", { info: { ...own.generation, incarnation: "other" } });
  await assert.rejects(ask("picture"), /copy/);
  links.set("b", { info: own.generation });
  await b.ledger.picture.load(await ask("picture"));
  assert.equal(b.tables.note.get("one").text, "shared");
  assert.deepEqual(b.ledger.picture.compare(await ask("digest")), []);
});

test("I5 I7 S48: a checked picture carries retry evidence and optional fields, not local rows", async t => {
  const a = board(t, "a", true), b = board(t, "b"), c = board(t, "c", true);
  a.tables.private_note.add({ id: "only a" });
  await a.ledger.receive("post", { words: ["original"] }, { name: "user", role: "user" }, "once", "b");
  a.tables.note.set("one", { future: "new" });
  await copy(a, b);
  assert.equal(b.tables.private_note.count(), 0);
  assert.equal(b.tables.note.get("one").text, "original");
  assert.equal(b.events.get(1).sourceSeq, 1);
  assert.equal(b.store.value("SELECT state FROM answer WHERE key='once'"), "done");
  await copy(b, c);
  assert.equal(c.tables.note.get("one").future, "new");
  assert.equal(c.store.value("SELECT count(*) FROM aside"), 0);
  assert.deepEqual(a.ledger.picture.compare(c.ledger.picture.sums()), []);
});

test("I1 I2 S50: corruption, another incarnation and an old erasure frontier cannot replace a board", t => {
  const a = board(t), b = board(t, "b");
  a.tables.note.add({ id: "one", text: "safe" });
  const image = a.ledger.snapshot();
  image.rows[0][3].text = "changed";
  assert.throws(() => b.ledger.apply(image), /digest/);
  assert.equal(b.ledger.seq("a"), 0);
  b.peer.own.generation.incarnation = "other";
  assert.throws(() => b.ledger.apply(a.ledger.snapshot()), /generation/);
  b.peer.own.generation.incarnation = "original";
  b.peer.own.erased = { a: 2 };
  assert.throws(() => b.ledger.apply(a.ledger.snapshot()), /erasure/);
  assert.equal(b.tables.note.count(), 0);
});

test("S52 link check reconciles a damaged row against retained history at the common cut", async t => {
  const { a, b, sync } = await paired(t);
  await a.do("task.add", { args: { zone: "core", title: "Agreed" } });
  await sync(a, b);
  await sync(b, a);
  const task = b.tables.task.first("WHERE zone='core'");
  b.store.tx(() => b.store.run("UPDATE task SET title='damaged' WHERE id=?", task.id));
  const before = b.ledger.heads();
  await a.do("link.check", { args: { hub: "b" } });
  const seen = a.peer.links.get("b").compared;
  assert.ok(seen.differences.some(d => d.table === "task"));
  assert.equal(b.tables.task.get(task.id).title, "Agreed");
  assert.equal(seen.repaired, true);
  assert.deepEqual(b.ledger.last("a"), before.a);
  assert.equal(a.events.count("kind='peer.drift'"), 1);
  assert.equal(a.setting("compareAt"), 3);
  await assert.rejects(a.do("set", { words: ["compareAt", "24"] }), { code: "usage" });
  assert.ok(a.dueAt("compare copies") > a.now());
  const unconfirmed = b.ledger.picture.sums();
  unconfirmed.tables.task[seen.differences.find(d => d.table === "task").bucket] = "unverified";
  b.store.tx(() => b.store.run("UPDATE task SET title='needs review' WHERE id=?", task.id));
  assert.equal(b.ledger.picture.repair(unconfirmed), false);
  assert.equal(b.tables.task.get(task.id).title, "needs review");
  assert.throws(() => b.ledger.picture.repair({ ...unconfirmed, heads: {} }), /same cut/);
});

test("S52 I12: compare only the same progress; detect silent data damage and repair from a verified view", async t => {
  const a = board(t), b = board(t, "b");
  a.tables.note.add({ id: "one", text: "safe" });
  await copy(a, b);
  b.store.tx(() => b.store.run("UPDATE note SET text='bad'"));
  const differences = a.ledger.picture.compare(b.ledger.picture.sums());
  assert.deepEqual(differences.map(d => d.table), ["note"]);
  await copy(a, b);
  assert.equal(b.tables.note.get("one").text, "safe");
  a.tables.note.set("one", { text: "later" });
  assert.throws(() => a.ledger.picture.compare(b.ledger.picture.sums()), /cut/);
});

test("I6 I7 S51: a rejected suffix and dependants survive, but a returned task never runs automatically", t => {
  const a = board(t), b = board(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  a.tables.note.add({ id: "one", text: "recovery only" });
  const [line] = a.ledger.follow("a", 1);
  b.store.tx(() => b.store.run("INSERT INTO closed VALUES(?,?,?,?,?,?,?)", "a", 1, line.prev, "b", "gone", "owner", 100));
  const entry = { ...line, rows: [["task", "set", { id: "first" }, { state: "done" }]],
    call: { end: "c", who: "user", key: "write", of: "digest", state: "done", answer: '"old answer"', at: 100 } };
  assert.equal(b.ledger.offer(entry), "stray");
  assert.equal(b.ledger.offer({ ...entry, from: "c", n: 1, prev: "", seen: { a: 2 } }), "stray");
  assert.equal(b.store.value("SELECT count(*) FROM stray"), 2);
  const result = b.ledger.picture.return(entry);
  assert.equal(result.became, "listed");
  assert.equal(b.ledger.picture.return(entry).became, "listed");
  assert.equal(b.store.value("SELECT count(*) FROM returned"), 1);
  assert.equal(b.store.value("SELECT state FROM answer WHERE key='write'"), "returned");
  assert.doesNotMatch(JSON.stringify(b.ledger.snapshot()), /old answer|recovery only/);
});

test("S51: an erased return is neither redistributed nor retained in review", t => {
  const a = board(t), b = board(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  a.tables.note.add({ id: "one", text: "original" });
  const [line] = a.ledger.follow("a", 1);
  b.store.tx(() => b.store.run("INSERT INTO closed VALUES(?,?,?,?,?,?,?)", "a", 1, line.prev, "b", "gone", "owner", 100));
  const packet = { ...line, rows: [["message", "add", { id: 1 }, { text: "erased" }]] };
  assert.equal(b.ledger.offer(packet), "stray");
  const result = b.ledger.picture.return(packet, { visible: () => true, erased: () => true, resend: () => assert.fail("erased") });
  assert.notEqual(result.became, "listed");
  const version = { ...line, rows: [["version", "add", { id: 2 }, { text: "removed" }]] };
  assert.equal(b.ledger.offer(version), "stray");
  assert.equal(b.ledger.picture.return(version, { erased: table => table === "version" }).became, "known");
  assert.equal(b.store.value("SELECT count(*) FROM stray"), 0);
});

test("I10 S87: intentional installation burns grants even at an unchanged local head", async t => {
  const a = kernel(t);
  a.later = () => {};
  a.peer = { id: "a", seed: "a", own: { generation: { board: "team", life: 1, incarnation: "original" } },
    handle() {}, stop() {}, voters: () => ["a"], copies: () => ["a", "b"], async request() { throw Error("offline"); } };
  a.join("a");
  await a.live.helm.tick();
  await a.ledger.numbers.refill();
  assert.ok(a.store.value("SELECT count(*) FROM block") > 0);
  const image = a.ledger.snapshot();
  assert.equal(a.ledger.picture.install(image, true), true);
  assert.ok(a.store.value("SELECT count(*) FROM block") > 0);
  assert.throws(() => a.ledger.numbers.next("task"), /numbers/);
});

test("I3 S50 S51: reject the complete dependent branch, install a clean picture and retain both originals", async t => {
  const a = board(t), b = board(t, "b"), c = board(t, "c"), d = board(t, "d");
  for (const receiver of [b, c, d]) receiver.ledger.apply(a.ledger.snapshot());
  a.tables.note.add({ id: "lost", text: "outside the closed prefix" });
  const [extra] = a.ledger.follow("a", 1);
  b.ledger.apply(extra);
  d.ledger.apply(extra);
  b.emit("depends.on.extra");
  d.ledger.apply([...b.ledger.follow("b")][0]);
  const prefix = c.ledger.last("a");
  assert.deepEqual(d.ledger.picture.preserve("a", ...prefix), { a: 1, b: 0 });
  assert.throws(() => d.ledger.snapshot(), /picture/);
  assert.throws(() => d.emit("unsafe"), /branch/);
  c.store.tx(() => c.store.run("INSERT INTO closed VALUES(?,?,?,?,?,?,?)", "a", ...prefix, "c", "gone", "owner", 100));
  const stream = new PassThrough();
  await Promise.all([d.ledger.picture.load(stream), c.ledger.picture.give(stream, d.ledger.picture.checkpoints())]);
  assert.equal(d.ledger.picture.dirty, false);
  assert.equal(d.tables.note.get("lost"), undefined);
  assert.equal(d.events.count("kind='depends.on.extra'"), 0);
  assert.equal(d.store.value("SELECT count(*) FROM stray"), 2);
  assert.deepEqual(d.ledger.vector(), c.ledger.vector());
  assert.equal(d.ledger.offer(extra), "stray");
});

test("I4 S50: neither a queued line nor a picture bypasses a pending close", t => {
  const a = board(t), b = board(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  a.tables.note.add({ id: "after", text: "unconfirmed" });
  b.store.tx(() => b.store.run("INSERT INTO closing VALUES(?,?,?,?,?,?,?)", "a", "closing", "[]", '["c"]', "gone", "owner", 100));
  const [line] = a.ledger.follow("a", 1);
  assert.equal(b.ledger.offer(line, { source: "a" }), "wait");
  assert.equal(b.ledger.offer(line, { source: "relay" }), "wait");
  assert.throws(() => b.ledger.picture.install(a.ledger.picture.snapshot(b.ledger.heads()), true), /pending close/);
  assert.equal(b.tables.note.count(), 0);
  assert.equal(b.ledger.offer(line, { source: { fenced: { request: "closing", source: "c", n: 2, sum: a.ledger.last("a")[1] } } }), "done");
});

test("I5 S48: opening a new schema adopts unknown columns once without reviving deleted data", async t => {
  const dir = mkdtempSync(path.join(root, "upgrade-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "upgrade.db");
  const open = future => {
    const h = new Hub(new Store(file), { now: () => 100 });
    h.peer = { seed: "a" };
    h.use({ name: "notes", shared: ["note"], tables: { note: {} },
      sql: "CREATE TABLE IF NOT EXISTS note(id TEXT PRIMARY KEY, text TEXT" + (future ? ", future TEXT" : "") + ")" });
    h.join("b");
    return h;
  };
  const a = board(t, "a", true), old = open(false);
  try {
    old.ledger.apply(a.ledger.snapshot());
    for (const id of ["kept", "deleted"]) a.tables.note.add({ id, text: id, future: "preserved" });
    a.tables.note.drop("deleted");
    for (const line of a.ledger.follow("a", old.ledger.seq("a"))) old.ledger.apply(line);
  } finally { await old.close(); old.store.close(); }
  const next = open(true);
  try {
    assert.equal(next.tables.note.get("kept").future, "preserved");
    assert.equal(next.tables.note.get("deleted"), undefined);
    assert.equal(next.store.value("SELECT count(*) FROM aside"), 0);
  } finally { await next.close(); next.store.close(); }
});

test("S87: a file mark follows the new file through rename but detects a copy onto the same volume", t => {
  const dir = mkdtempSync(path.join(root, "file-mark-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stage = path.join(dir, "new"), live = path.join(dir, "live");
  writeFileSync(stage, "a");
  const mark = fileMark(stage, "original");
  renameSync(stage, live);
  assert.equal(sameFile(mark, fileMark(live, "original")), true);
  assert.equal(sameFile(mark, fileMark(live, "other")), false);
  writeFileSync(stage, "a");
  assert.equal(sameFile(mark, fileMark(stage, "original")), false);
});
