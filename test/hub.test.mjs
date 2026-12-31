import { kernel, root } from "./kernel.mjs";
import { readFigures } from "../modules/stats/figures.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { Store } from "../core/store.mjs";
import { errorBody, exitCode } from "../core/answer.mjs";
import { begin } from "../core/main.mjs";
import { book } from "../modules/usage.mjs";

test("an extension checks the parsed command and contributes to the one committed event", async t => {
  const h = kernel(t);
  h.use({
    name: "probe",
    sql: "CREATE TABLE probe (id TEXT PRIMARY KEY, machine TEXT)",
    tables: { probe: {} },
    events: { probe: { keep: "year" } },
    check(_hub, verb, args) {
      if (verb.name === "probe" && args.id === "denied") throw new Error("denied");
    },
    prepare(_hub, event) {
      if (event.kind === "probe") event.detail = "evidence";
    },
    verbs: { probe: { right: "work", at: "here", args: "<id>", say: "Record the probe", eg: ["swarm probe ok"],
      run: (hub, { id }) => hub.emit("probe", { ref: "probe/" + id }) } }
  });
  h.tables.probe.add({ id: "ok", machine: "mini" });
  await assert.rejects(h.do("probe", { words: ["denied"] }), /denied/);
  const event = await h.do("probe", { words: ["ok"] });
  assert.equal(event.machine, "mini");
  assert.equal(event.more, true);
  assert.equal("detail" in event, false);
  assert.equal(h.read("event", { seq: event.seq }).detail, "evidence");
  assert.equal(h.seq, 1);
});

test("rollback discards reactions, timers, rows and work; recursive events follow the transaction in order", t => {
  const hub = kernel(t), seen = [];
  hub.use({ name: "trial", events: { first: { keep: "year" }, third: { keep: "year" } }, on: { first: h => { if (!h.events.count("kind='third'")) h.emit("third"); } } });
  hub.listen(({ events }) => seen.push(...events.map(e => e.kind)));
  assert.throws(() => hub.tx(() => {
    hub.emit("first");
    hub.later("never", 5000, () => seen.push("bad"));
    hub.after(() => seen.push("bad"));
    throw new Error("rollback");
  }), /rollback/);
  assert.equal(hub.seq, 0);
  assert.equal(hub.dueAt("never"), undefined);
  hub.tx(() => { hub.emit("first"); hub.tx(() => hub.emit("second")); });
  assert.deepEqual(seen, ["first", "second", "third"]);
});

test("independent cursors survive nested reads and eviction of cached statements", t => {
  const db = new Store(":memory:");
  t.after(() => db.close());
  const sql = "SELECT 1 AS n UNION ALL SELECT 2";
  const scan = db.each(sql);
  assert.equal(scan.next().value.n, 1);
  assert.equal(db.get(sql).n, 1);
  for (let i = 0; i < 520; i++) db.get("SELECT " + i);
  assert.deepEqual([...scan].map(r => r.n), [2]);
});

test("a failed BEGIN cannot put later writes outside a transaction", () => {
  const store = new Store(":memory:");
  store.exec("CREATE TABLE trial(id); BEGIN");
  assert.throws(() => store.tx(() => 0), /transaction/);
  store.exec("ROLLBACK");
  assert.throws(() => store.tx(() => { store.run("INSERT INTO trial VALUES (1)"); throw new Error("undo"); }), /undo/);
  assert.equal(store.value("SELECT count(*) FROM trial"), 0);
  store.close();
});

test("SQLite may roll back a full disk itself; the original failure survives and is reported once on recovery", t => {
  const hub = kernel(t), db = hub.store;
  db.exec("CREATE TABLE space(body BLOB)");
  db.exec("PRAGMA max_page_count = " + db.value("PRAGMA page_count"));
  for (let i = 0; i < 2; i++) assert.throws(() => hub.tx(() => {
    hub.emit("lost");
    db.run("INSERT INTO space VALUES(zeroblob(2000000))");
  }), /disk is full.*nothing was written/i);
  db.exec("PRAGMA max_page_count = 100000");
  hub.emit("restored");
  hub.emit("ok");
  assert.equal(db.value("SELECT count(*) FROM space"), 0);
  assert.equal(hub.events.count("kind = 'lost'"), 0);
  assert.equal(hub.events.count("kind = 'hub.disk'"), 1);
  assert.equal(hub.tables.trouble.count("class = 'machine'"), 1);
});

test("S44 a full filesystem refuses the transaction, explains recovery and reports a single incident", t => {
  const hub = kernel(t);
  for (const code of ["ENOSPC", "SQLITE_FULL"]) {
    const cause = Object.assign(Error("disk allocation failed"), { code });
    const reply = errorBody(cause, "zh");
    assert.equal(reply.status, 507);
    assert.match(reply.say, /磁盘/);
    assert.equal(exitCode(reply), 6);
    assert.throws(() => hub.tx(() => {
      hub.emit("unsaved");
      throw cause;
    }), { code: "full", message: /[Ff]ree some space/ });
  }
  hub.emit("saved");
  assert.equal(hub.events.count("kind='unsaved'"), 0);
  assert.equal(hub.events.count("kind='saved'"), 1);
  assert.equal(hub.events.count("kind='hub.disk'"), 1);
});

test("a setting keeps its declared type even after a failed write", async t => {
  const h = kernel(t);
  await assert.rejects(h.do("set", { words: ["slots", "null"] }), /slots/);
  assert.throws(() => h.setTo("offAccounts", {}), /offAccounts/);
  assert.equal(h.seq, 0);
  assert.deepEqual(h.setting("offAccounts"), []);
  await h.do("set", { words: ["trust", "123"] });
  assert.equal(h.setting("trust"), "123");
});

test("a web startup error leaves neither a command socket nor a locked database", async () => {
  const socket = root + "/partial.sock", db = root + "/partial.db";
  await assert.rejects(begin({ db, socket, port: 0, web: root + "/missing" }), { code: "ENOENT" });
  assert.equal(fs.existsSync(socket), false);
  assert.equal(fs.existsSync(db + "-wal"), false);
});

test("S81 a second writer is refused until the first releases the board", t => {
  const file = root + "/locked.db";
  const first = new Store(file);
  try {
    first.exec("CREATE TABLE notes(id INTEGER)");
    assert.throws(() => new Store(file), { code: "away" });
    const reader = new Store(file, { readOnly: true });
    try { assert.equal(reader.value("SELECT count(*) FROM notes"), 0); }
    finally { reader.close(); }
  } finally { first.close(); }
  const next = new Store(file);
  t.after(() => next.close());
  next.run("INSERT INTO notes VALUES (1)");
  assert.equal(next.value("SELECT id FROM notes"), 1);
});

test("a damaged database names the bad file", () => {
  const file = root + "/damaged.db";
  fs.writeFileSync(file, "not a database");
  assert.throws(() => new Store(file), /damaged\.db.*database/);
});

test("a closed chapter keeps pagination and delivery receipts separate from other snapshots", t => {
  const h = kernel(t), period = "past";
  h.store.run("INSERT INTO period (name,start,end) VALUES (?,0,100)", period);
  for (const id of [1, 2, 3]) {
    h.tables.message.add({ id, at: 10, era: period, kind: "note", sender: "a", to: ["b"] });
    h.tables.receipt.add({ message: id, reader: "b", era: period, handed: 11 + id, read: 20 + id });
  }
  h.tables.receipt.add({ message: 1, reader: "c", era: period, read: 24 });
  const page = h.read("boot", { period });
  assert.deepEqual(page.talk, { sent: 3, open: 0, handed: { half: 3, most: 4 }, read: { half: 13, most: 14 } });
  assert.deepEqual(h.read("boot", { period, before: 2 }).messages.map(m => m.id), [1]);
  assert.equal(h.modules.message.talk(h, { period }, { owner: true }), page.talk);
  assert.notEqual(h.modules.message.talk(h, { period }, { owner: false }), page.talk);
});

test("closed periods reuse the snapshot but refresh the clock and isolate owner, zone, usage and hub", t => {
  const hub = kernel(t), hour = 3600000;
  hub.store.run("INSERT INTO period (name,start,end) VALUES ('past',?,?)", hour, 2 * hour);
  const at = n => ({ at: n * hour, account: "model/test", input: n, output: 1, read: 0, write: 0, cost: 1 });
  const writer = { name: "writer", zone: "core", role: "build", task: null };
  book(hub, { ...writer, era: "past" }, [at(1)]);
  book(hub, writer, [at(2)]);
  const query = { period: "past" }, old = hub.read("boot", query);
  hub.now = () => 10 * hour;
  const fresh = hub.read("boot", query);
  assert.equal(old.tasks, fresh.tasks);
  assert.equal(fresh.now, hub.now());
  assert.notEqual(fresh.tasks, hub.read("boot", query, { owner: false }).tasks);
  assert.notEqual(fresh.tasks, hub.read("boot", { ...query, zone: "core" }).tasks);
  assert.equal(readFigures(hub, { names: "usage", ...query }).total.input, 1);
  assert.equal(readFigures(hub, { names: "usage" }).total.input, 2);
  assert.throws(() => readFigures(hub, { names: "usage", period: "missing" }), /period/);
});
