import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Hub } from "../core/hub.mjs";
import { dayOf } from "../core/clock.mjs";
import { DB, pathsFor } from "../core/paths.mjs";
import { Store, Table } from "../core/store.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("K4 day boundaries follow the board calendar through both clock changes", () => {
  const hub = { setting: key => { assert.equal(key, "tz"); return "America/New_York"; },
    now: () => Date.parse("2025-03-10T03:59:59.999Z") };
  assert.deepEqual(dayOf(hub), { since: Date.parse("2025-03-09T05:00Z"), until: Date.parse("2025-03-10T04:00Z") });
  for (const at of ["2025-11-02T05:30Z", "2025-11-02T06:30Z"])
    assert.deepEqual(dayOf(hub, Date.parse(at)), { since: Date.parse("2025-11-02T04:00Z"), until: Date.parse("2025-11-03T05:00Z") });
});

test("K1 the hub and explicit installation agree on the first-release board path", () => {
  const location = pathsFor({ root: path.resolve("example") });
  assert.equal(location.boardDb, path.resolve("example", "state", "board.db"));
  assert.equal(path.basename(DB), path.basename(location.boardDb));
  assert.deepEqual(Object.values(location).filter(value => value.endsWith(".db")), [location.boardDb]);
});

test("K1 insert notification uses the complete composite primary key instead of scanning earlier rows", t => {
  const h = board(t, {
    sql: "CREATE TABLE sample (parent TEXT, child INTEGER, n INTEGER DEFAULT 0, PRIMARY KEY(parent, child)) WITHOUT ROWID",
    tables: { sample: { ref: row => row.parent + "/" + row.child + ":" + row.n } },
  });
  const seen = [], plans = [], get = h.store.get.bind(h.store);
  h.listen(({ refs }) => seen.push(...refs));
  h.store.get = (sql, ...args) => {
    if (/FROM sample WHERE/.test(sql)) plans.push(get("EXPLAIN QUERY PLAN " + sql, ...args).detail);
    return get(sql, ...args);
  };
  h.tables.sample.add({ parent: "a", child: 1 });
  h.tables.sample.add({ parent: "a", child: 2 });
  assert.deepEqual(seen, ["a/1:0", "a/2:0"]);
  assert.equal(plans.length, 2);
  for (const detail of plans) assert.match(detail, /SEARCH sample USING PRIMARY KEY .*parent=.*child=/);
});

test("K2 the event machine follows its subject, then its author, without requiring the sampler", t => {
  const h = board(t, {
    sql: "CREATE TABLE probe(id INTEGER PRIMARY KEY, machine TEXT); CREATE TABLE session(name TEXT PRIMARY KEY, machine TEXT)",
    tables: { probe: {}, session: { key: "name" } }
  });
  h.tables.session.add({ name: "reader", machine: "side" });
  h.tables.probe.add({ id: 1, machine: "host" });
  assert.equal(h.emit("probe.sent", { by: "reader", ref: "probe/1" }).machine, "host");
  assert.equal(h.emit("probe.sent", { by: "reader" }).machine, "side");
  assert.equal(h.emit("probe.sent", { ref: "machine/another" }).machine, "another");
  assert.equal(h.emit("probe.sent", { ref: "machine/another", machine: "explicit" }).machine, "explicit");
});

test("K10 event locality is part of the declaration, not a second list", t => {
  const h = board(t, { events: { "probe.local": { keep: "day", local: true }, "probe.sent": { keep: "day" } } });
  const ledger = h.join("home"), start = ledger.seq("home");
  h.emit("probe.local", { detail: "only on this board" });
  assert.equal(h.events.count("kind='probe.local'"), 1);
  assert.equal(ledger.seq("home"), start);
  h.commit(() => { h.emit("probe.local", { ref: "local/private" }); h.emit("probe.sent"); });
  const [line] = [...ledger.follow("home", start)];
  assert.deepEqual(line.events.map(e => e.kind), ["probe.sent"]);
  assert.equal(line.refs.includes("local/private"), false);
  assert.equal(ledger.snapshot().events.some(e => e.kind === "probe.local"), false);
});

test("K10 a local-only event cannot hide a shared change to the same ref", t => {
  const h = board(t, {
    sql: "CREATE TABLE item(id TEXT PRIMARY KEY, hub TEXT NOT NULL)",
    tables: { item: { writer: "here" } }, events: { "probe.local": { keep: "day", local: true } },
  });
  const ledger = h.join("home"), start = ledger.seq("home");
  let local;
  h.listen(news => { if (news.entry) local = news.refs; });
  h.commit(() => {
    h.tables.item.add({ id: "x", hub: "home" });
    h.touch("item/y");
    for (const id of ["x", "y", "z"]) h.emit("probe.local", { ref: "item/" + id });
  });
  const [line] = [...ledger.follow("home", start)];
  assert.deepEqual(line.refs.sort(), ["item/x", "item/y"]);
  assert.deepEqual([...local].sort(), ["item/x", "item/y", "item/z"]);
});

test("K10 long silences are still spans; only at() accepts a wall deadline", t => {
  const h = board(t, {}, { now: () => 1000, steady: () => 42 });
  h.later("silence", 100000000001, () => {});
  h.at("deadline", 100000000001, () => {});
  assert.equal(h.dueAt("silence"), 100000001001);
  assert.equal(h.dueAt("deadline"), 100000000001);
});

test("K1 a generated key is used for change notifications even on a standalone store", t => {
  const db = new Store(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE item (id TEXT PRIMARY KEY, note TEXT)");
  const item = new Table(db, "item"), seen = [];
  item.changed = (_table, before, after) => seen.push([before, after]);
  item.add({ id: "a", note: "first" });
  item.number = () => "T1";
  item.add({ note: "second" });
  assert.deepEqual(seen, [[undefined, { id: "a", note: "first" }], [undefined, { id: "T1", note: "second" }]]);
});

test("K1 an unreadable advisory PID never masks a held lock", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-lock-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "board.db"), pid = path.join(dir, "hub.pid");
  const owner = new Store(file);
  t.after(() => owner.close());
  fs.unlinkSync(pid);
  fs.mkdirSync(pid);
  assert.throws(() => new Store(file), { code: "away", message: /another process/ });
});

const probe = {
  name: "probe",
  sql: "CREATE TABLE IF NOT EXISTS probe(id INTEGER PRIMARY KEY, wake INTEGER, n INTEGER DEFAULT 0)",
  tables: { probe: {} },
  events: { "probe.sent": { keep: "year" }, "probe.done": { keep: "ever" } },
};

function board(t, steps = {}, options = {}) {
  const store = new Store(":memory:", options);
  const hub = new Hub(store, options).use({ ...probe, ...steps });
  t.after(async () => { await hub.close(); store.close(); });
  return hub;
}

test("S82 an erased event leaves the retry queue without stopping later reactions", t => {
  const seen = [];
  const hub = board(t, { on: { "probe.sent": (_hub, event) => seen.push(event.seq) } });
  hub.store.run("INSERT INTO stuck(step,what,tries,at,next,why) VALUES ('probe on probe.sent',99,1,?,0,'transient')", hub.now());
  hub.emit("probe.sent");
  assert.equal(hub.store.value("SELECT count(*) FROM stuck"), 0);
  assert.deepEqual(seen, [1]);
});

test("S81 a key covers exactly one caller's rows, event and answer, dry leaves nothing", t => {
  const hub = board(t), first = { key: "k", device: "a", caller: "b", call: "post" };
  const post = () => {
    const id = hub.tables.probe.add({ wake: null });
    hub.emit("probe.sent", { ref: "probe/" + id });
    return { id };
  };
  assert.deepEqual(hub.commit(post, { ...first, dry: true }), { id: 1 });
  assert.equal(hub.tables.probe.count(), 0);
  assert.equal(hub.seq, 0);
  for (let i = 0; i < 2; i++) assert.deepEqual(hub.commit(post, first), { id: 1 });
  assert.throws(() => hub.commit(post, { ...first, call: "different" }), /another command/);
  assert.deepEqual(hub.commit(post, { ...first, caller: "c" }), { id: 2 });
  assert.equal(hub.store.value("SELECT count(*) FROM answer"), 2);
  assert.equal(hub.seq, 2);
});

test("S80 committed rows wake a watch, a deadline, a reaction and a durable job", async t => {
  let reached = 0;
  const h = board(t, {
    on: { "probe.sent": (hub, e) => hub.tables.probe.set(e.data.id, { n: 1 }) },
    due: { "probe.wake": { table: "probe", at: "wake", open: "wake IS NOT NULL",
      run: (hub, row) => hub.tables.probe.set(row.id, { wake: null, n: row.n + 1 }) } },
    watch: { "probe.open": { open: "SELECT id FROM probe", look(hub, id) {
      if (hub.tables.probe.get(id).n === 2) { reached++; return; }
      return { refs: ["probe/" + id] };
    } } },
    jobs: { "probe.send": { died: "repeat", async run(_hub, job) { return job.data.n; },
      done(hub, job, n) { hub.emit("probe.done", { ref: job.ref, data: { n } }); } } },
  });
  await h.start();
  const job = h.commit(() => {
    const id = h.tables.probe.add({ wake: h.now() });
    h.emit("probe.sent", { data: { id } });
    return h.order("probe.send", { key: "one", data: { n: 3 }, ref: "probe/1" });
  });
  assert.equal(await job.done, 3);
  assert.equal(h.tables.probe.get(1).n, 2);
  assert.equal(reached, 1);
  assert.equal(h.events.get(2).data.n, 3);
  assert.equal(h.store.value("SELECT count(*) FROM job"), 0);
});

test("S81 a read of B during the flush for A waits for the next covering flush", async t => {
  const started = [Promise.withResolvers(), Promise.withResolvers()];
  const sync = [Promise.withResolvers(), Promise.withResolvers()];
  let n = 0;
  const h = board(t, {}, { sync() {
    started[n].resolve();
    return sync[n++].promise;
  } });
  h.tables.probe.add({ n: 1 });
  const first = h.flushed();
  await started[0].promise;
  h.store.tx(() => h.store.run("UPDATE probe SET n=2"));
  let observed;
  const read = h.dispatch(() => h.tables.probe.get(1).n).then(value => { observed = value; });
  sync[0].resolve();
  await first;
  await started[1].promise;
  assert.equal(observed, undefined);
  sync[1].resolve();
  await read;
  assert.equal(observed, 2);
  assert.equal(n, 2);
});

test("S81 a repeated waiting call rejoins one attempt and reads its terminal result", async t => {
  let runs = 0;
  const h = board(t, { jobs: { "probe.send": { died: "repeat", run() { runs++; return 42; } } } });
  const submit = () => h.order("probe.send", { key: "unique" });
  const options = { key: "run", device: "a", caller: "b", call: "send", waits: true };
  const first = h.commit(submit, options);
  const second = h.commit(submit, options);
  assert.equal(await first, 42);
  assert.equal(await second, 42);
  assert.equal(h.commit(submit, options), 42);
  assert.equal(runs, 1);
});

test("S81 a stream covering B cannot leave on the flush for A", async t => {
  const queue = [Promise.withResolvers(), Promise.withResolvers()];
  const starts = [Promise.withResolvers(), Promise.withResolvers()];
  let n = 0;
  const h = board(t, {}, { sync: () => { starts[n].resolve(); return queue[n++].promise; } });
  const seen = [];
  h.listen(change => seen.push(...change.events.map(e => e.seq)));
  h.emit("probe.sent");
  await starts[0].promise;
  h.emit("probe.done");
  queue[0].resolve();
  await starts[1].promise;
  assert.deepEqual(seen, [1]);
  queue[1].resolve();
  await h.flushed();
  assert.deepEqual(seen, [1, 2]);
});

test("J8.4 the demo advances elapsed time but a wall jump cannot consume a silence", async t => {
  const hub = board(t, {}, { now: () => 5000, steady: () => 100 });
  await hub.start();
  const ran = [];
  hub.clock.at("deadline", hub.now() + 60000, () => ran.push("wall"));
  hub.clock.later("silence", 90000, () => ran.push("elapsed"));
  hub.clock.advance(120000, true);
  assert.deepEqual(ran, ["wall"]);
  assert.equal(hub.clock.dueAt("silence"), hub.now() + 90000);
  hub.clock.advance(60000);
  assert.deepEqual(ran, ["wall"]);
  hub.measure("demo.clock", () => hub.clock.advance(26 * 3600000));
  assert.equal(hub.events.count("kind='hub.heavy'"), 0);
  hub.clock.advance(60000);
  assert.deepEqual(ran, ["wall", "elapsed"]);
  assert.equal(hub.events.count("kind='hub.clock'"), 1);
  assert.equal(hub.events.count("kind='hub.away'"), 0);
});

test("time: wall jumps recheck deadlines, sleep restarts silence and never repeats an alarm", async t => {
  let wall = 10000, steady = 0, fired = 0, beat = 0;
  const due = [];
  const h = board(t, {
    due: { "probe.wake": { table: "probe", at: "wake", open: "wake IS NOT NULL",
      run(hub, row) { due.push(row.id); hub.tables.probe.set(row.id, { wake: null }); } } },
  }, { now: () => wall, steady: () => steady });
  h.beat = () => { beat++; };
  h.tables.probe.add({ wake: wall + 45000 });
  h.tables.probe.add({ wake: wall + 20000 });
  await h.start();
  h.later("silence", 90000, () => { fired++; });
  assert.equal(h.dueAt("silence"), wall + 90000);
  wall += 3 * 86400000;
  steady += 10000;
  h.clock.pulse();
  assert.deepEqual(due, [2, 1]);
  assert.equal(h.events.count("kind='hub.clock'"), 1);
  wall -= 3 * 86400000;
  steady += 10000;
  h.clock.pulse();
  const sleep = 8 * 3600000;
  wall += sleep;
  steady += sleep;
  h.clock.pulse();
  assert.equal(h.events.count("kind='hub.away'"), 1);
  assert.deepEqual(due, [2, 1]);
  assert.equal(h.dueAt("silence"), wall + 90000);
  assert.equal(fired, 0);
  assert.equal(beat, 3);
  wall += 10 * 3600000;
  h.clock.sync();
  wall += 10000;
  steady += 10000;
  h.clock.pulse();
  assert.equal(h.events.count("kind='hub.clock'"), 2);
});

test("S82 a resting reaction misses only its own rows, then replays in order once", t => {
  let broken = true;
  const good = [], fixed = [];
  const h = board(t, { on: {
    "probe.sent": (_hub, e) => { if (broken) throw Error("configuration"); fixed.push(e.data.n); },
    "probe.*": (_hub, e) => good.push(e.data.n),
  } });
  for (let n = 0; n < 25; n++) h.emit("probe.sent", { data: { n } });
  assert.equal(h.store.value("SELECT since FROM rest WHERE step='probe on probe.sent'"), 1);
  assert.equal(h.store.value("SELECT count(*) FROM stuck"), 20);
  broken = false;
  h.resume("probe on probe.sent");
  assert.deepEqual(fixed, Array.from({ length: 25 }, (_, n) => n));
  assert.deepEqual(good, fixed);
  assert.equal(h.store.value("SELECT count(*) FROM stuck"), 0);
  h.skip("probe", "maintenance");
  h.emit("probe.sent", { data: { n: 25 } });
  assert.equal(fixed.length, 25);
  h.resume("probe");
  assert.deepEqual(good, fixed);
  assert.equal(fixed.at(-1), 25);
});

test("S80 derived rows are immediately visible, followers fill then advance with their effects", async t => {
  const sql = probe.sql + "; CREATE TABLE total(n INTEGER); CREATE TABLE tally(id INTEGER PRIMARY KEY)";
  const h = board(t, {
    sql,
    derived: { total: { made: 1, fill: "INSERT INTO total SELECT count(*) FROM probe",
      triggers: "CREATE TRIGGER sum_probe AFTER INSERT ON probe BEGIN UPDATE total SET n=n+1; END" } },
    follow: { "probe.index": { made: 1, kinds: ["probe.sent"],
      fill(hub, after) {
        if (!after) { hub.store.run("INSERT INTO tally VALUES (0)"); return 1; }
        assert.equal(after, 1);
      },
      run(hub, e) { hub.store.run("INSERT INTO tally VALUES (?)", e.seq); } } },
  });
  await h.start();
  h.commit(() => {
    h.tables.probe.add({ n: 1 });
    assert.equal(h.store.value("SELECT n FROM total"), 1);
    h.emit("probe.sent");
    assert.equal(h.store.value("SELECT count(*) FROM tally"), 1);
  });
  assert.equal(h.store.value("SELECT count(*) FROM tally"), 2);
  assert.equal(h.store.value("SELECT seq FROM reader WHERE name='follow probe.index'"), 1);
});

test("S83 a thinning pass respects readers, open evidence and a monotonic high-water mark", async t => {
  const day = 86400000;
  let wall = 1;
  const h = board(t, { events: { "probe.live": { keep: "day" }, "probe.fixed": { keep: "ever" } },
    sql: probe.sql + "; CREATE TABLE trouble (id INTEGER PRIMARY KEY, log INTEGER, solved INTEGER)",
    tables: { ...probe.tables, trouble: {} } }, { now: () => wall });
  h.emit("probe.fixed", { detail: "old" });
  h.emit("probe.live", { detail: "expires" });
  h.emit("probe.live", { detail: "evidence" });
  h.store.run("INSERT INTO trouble(id,log) VALUES (1,3)");
  h.store.run("INSERT INTO reader(name,seq,at) VALUES ('follow audit',1,1)");
  wall += 500 * day;
  await h.thin();
  assert.equal(h.events.count(), 3);
  assert.equal(h.events.get(1).detail, null);
  h.store.run("UPDATE reader SET seq=3 WHERE name='follow audit'");
  await h.thin();
  assert.equal(h.events.get(2), undefined);
  assert.equal(h.events.get(3).detail, "evidence");
  h.store.run("UPDATE trouble SET solved=1");
  await h.thin();
  assert.equal(h.events.count(), 1);
  assert.equal(h.seq, 3);
  h.emit("probe.live", { trace: "x", zone: "n", by: "a", at: wall });
  h.emit("probe.live", { at: 2 });
  assert.equal(h.first(wall), 4);
  const { events, complete } = h.history({ kinds: ["probe.live"], after: 1, zone: "n", trace: "x", by: "a" });
  assert.deepEqual(events.map(e => e.seq), [4]);
  assert.equal(complete, 4);
});

test("S83 chapter filters compare ledger positions, not event numbers or wall time", t => {
  const h = board(t);
  const apply = (n, zones) => h.tx(() => {}, { origin: "peer", seq: n, events: zones.map((zone, i) => ({
    origin: "peer", seq: n * 100 + i, zone, kind: "probe.sent", at: 10 - n,
  })) });
  apply(1, ["n", "n", "s"]);
  apply(2, []);
  h.cut("alpha", ["n"], { peer: 2 });
  h.cut("beta", ["n"], { peer: 2 });
  apply(3, ["n"]);
  const events = chapter => h.history({ chapter }).events.map(e => e.seq);
  assert.deepEqual(events("alpha"), [1, 2]);
  assert.deepEqual(events("beta"), []);
  h.cut("gamma", ["n"], { peer: 3 });
  h.cut("alpha", ["n"], { peer: 2 });
  assert.deepEqual(events("gamma"), [4]);
  assert.deepEqual(events(), [3]);
  h.cut("alpha");
  assert.deepEqual(events("alpha"), []);
  assert.deepEqual(events("gamma"), [4]);
  assert.deepEqual(events(), [1, 2, 3]);
});

test("S83 local chapter cuts accept unzoned and task-specific events without inventing a ledger", t => {
  const h = board(t);
  h.emit("probe.sent");
  h.emit("probe.sent", { zone: "a", ref: "task/one" });
  h.emit("probe.sent", { zone: "a", ref: "task/two" });
  h.cut("local", [null, "task/one"], { "": h.seq });
  assert.deepEqual(h.history({ chapter: "local" }).events.map(e => e.seq), [1, 2]);
  assert.deepEqual(h.history().events.map(e => e.seq), [3]);
  h.cut("local");
  assert.equal(h.history().events.length, 3);
});

test("S81 a failed flush closes admission before a stream or a job can escape", async () => {
  const store = new Store(":memory:", { sync: async () => { throw Error("flush failed"); } });
  let calls = 0;
  const h = new Hub(store).use({ ...probe, jobs: { "probe.send": { died: "leave", run() { calls++; } } } });
  try {
    h.listen(() => { calls++; });
    h.commit(() => {
      h.emit("probe.sent");
      h.order("probe.send", { key: "no" });
    });
    await assert.rejects(h.flushed(), /flush failed/);
    assert.equal(h.closing, true);
    assert.equal(calls, 0);
    assert.throws(() => h.emit("probe.sent"), /flush failed/);
    await assert.rejects(h.close(), /flush failed/);
  } finally { store.close(); }
});

test("S80 an uncertain external outcome holds the side and never repeats on order", async t => {
  let launches = 0;
  const h = board(t, { jobs: { "probe.send": { died: "look",
    run() { launches++; throw Error("reply lost"); }, look() { throw Error("not reachable"); } } } });
  const args = { key: "held", side: "branch", data: { id: 1 } };
  const work = h.order("probe.send", args);
  assert.equal(work.done instanceof Promise, true);
  await assert.rejects(work.done, { code: "maybe" });
  assert.equal(h.store.value("SELECT state FROM job"), "unsure");
  assert.throws(() => h.order("probe.send", args), { code: "maybe" });
  h.order("probe.send", { ...args, key: "other" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(launches, 1);
  assert.equal(h.store.value("SELECT state FROM job WHERE key='other'"), "open");
});

test("K1 user_version refuses writes from an older program before registration", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "schema-floor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "future.db");
  const db = new Store(file);
  db.exec("PRAGMA user_version=999");
  db.close();
  let next;
  try { assert.throws(() => { next = new Store(file); }, /this board needs orbit-swarm/); }
  finally { next?.close(); }
});

test("S80 a shut gate spends no attempt budget, a refusal does and retry keeps the claim fence", async t => {
  let now = 100, calls = 0;
  const h = board(t, { jobs: { "probe.send": { died: "repeat", tries: [],
    run() {
      if (++calls === 1) throw Object.assign(Error("closed"), { gateUntil: 500 });
      if (calls === 2) throw Object.assign(Error("refused"), { retryAfter: 20 });
      return 3;
    },
  } } }, { now: () => now });
  const job = h.order("probe.send", { key: "gate" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.store.value("SELECT tries FROM job"), 0);
  now = 500;
  h.work.kick();
  await assert.rejects(job.done, /refused/);
  assert.equal(h.store.value("SELECT tries FROM job"), 1);
  assert.equal(h.store.value("SELECT attempt FROM job"), 2);
  const next = h.work.retry(job.id);
  assert.equal(await next.done, 3);
});

test("S80 queued coalescing promotes only the latest payload and does not replace the running one", async t => {
  const running = Promise.withResolvers(), release = Promise.withResolvers(), next = Promise.withResolvers(), seen = [];
  const h = board(t, { jobs: { "probe.send": { died: "repeat", coalesce: true, async run(_hub, job) {
    seen.push(job.data);
    if (job.data === 1) { running.resolve(); await release.promise; }
    else next.resolve();
    return job.data;
  } } } });
  const first = h.order("probe.send", { key: "feed", data: 1 });
  await running.promise;
  h.order("probe.send", { key: "feed", data: 2 });
  h.order("probe.send", { key: "feed", data: 3 });
  assert.equal(h.work.table.get(first.id).data, 1);
  assert.equal(h.work.table.get(first.id).more.data, 3);
  release.resolve();
  assert.equal(await first.done, 1);
  await next.promise;
  assert.deepEqual(seen, [1, 3]);
});

test("S82 a reaction chain stops at the hop budget, including counters of the rolled-back step", t => {
  let counts = 0;
  const h = board(t, { on: { "probe.sent"(hub) {
    hub.count("hop");
    hub.emit("probe.sent");
  } } });
  h.modules.telemetry = { count() { counts++; } };
  h.emit("probe.sent");
  assert.equal(h.events.count("kind='probe.sent'"), 32);
  assert.equal(h.events.count("kind='hub.loop'"), 1);
  assert.equal(counts, 31);
  assert.equal(h.store.value("SELECT next FROM stuck"), null);
});

test("K1 a full board releases its owned spare and restores it only after recovery", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spare-"));
  const file = path.join(dir, "board.db"), spare = path.join(dir, "spare");
  const db = new Store(file), h = new Hub(db).use(probe);
  t.after(async () => {
    try { await h.close(); }
    finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
  await db.reserve();
  assert.equal(fs.statSync(spare).size, 64 * 1024 * 1024);
  db.exec("CREATE TABLE scratch(body BLOB)");
  db.exec("PRAGMA max_page_count=" + db.value("PRAGMA page_count"));
  assert.throws(() => h.commit(() => db.run("INSERT INTO scratch VALUES(zeroblob(1000000))")), { code: "full" });
  assert.equal(fs.existsSync(spare), false);
  db.exec("PRAGMA max_page_count=1000000");
  h.emit("probe.sent");
  await h.maintain();
  assert.equal(fs.statSync(spare).size, 64 * 1024 * 1024);
  assert.equal(h.events.count("kind='hub.disk'"), 1);
});

test("K2 declared events have bounded evidence and data; old names read through the new declaration", t => {
  const h = board(t, { events: { "probe.sent": { keep: "day", was: { "probe.old": data => ({ n: data.value }) } } } });
  assert.throws(() => h.emit("probe.unknown"), /nobody declares/);
  assert.throws(() => h.emit("probe.sent", { data: { payload: "x".repeat(4096) } }), /4096/);
  h.emit("probe.sent", { text: "a".repeat(305), detail: "字".repeat(40000) });
  assert.equal(h.events.get(1).text.length, 300);
  assert.ok(Buffer.byteLength(h.events.get(1).detail) <= 65536);
  h.events.add({ kind: "probe.old", data: { value: 4 }, at: 10 });
  const events = h.history({ kinds: ["probe.sent"] }).events;
  assert.deepEqual(events.map(e => e.kind), ["probe.sent", "probe.sent"]);
  assert.deepEqual(events[1].data, { n: 4 });
});

test("K2 a fault still has a reserved number when admission itself emits a warning", t => {
  const h = board(t), seen = [];
  h.modules.trouble = { take(hub, draft) {
    assert.equal(draft.seq, 1);
    hub.emit("probe.done", { level: 2 });
    draft.trouble = 8;
  } };
  h.listen(change => seen.push(...change.events.map(e => e.seq)));
  h.emit("probe.sent", { level: 2 });
  assert.equal(h.events.get(1).trouble, 8);
  assert.deepEqual(seen, [1, 2]);
});

test("K2 a nested dry command rolls back its own rows, timers, counts and event number only", t => {
  const h = board(t);
  let count = 0;
  h.modules.telemetry = { count() { count++; } };
  h.commit(() => {
    h.tables.probe.add({ n: 1 });
    const answer = h.commit(() => {
      h.tables.probe.add({ n: 2 });
      h.later("discard", 1000, () => {});
      h.count("discard");
      return h.emit("probe.sent").seq;
    }, { dry: true });
    assert.equal(answer, 1);
    h.emit("probe.done");
  });
  assert.equal(h.events.get(1).kind, "probe.done");
  assert.equal(h.tables.probe.count(), 1);
  assert.equal(count, 0);
  assert.equal(h.dueAt("discard"), undefined);
});

test("S80 a failed completion cannot quietly rerun a successful effect", async t => {
  let launched = 0;
  const h = board(t, { jobs: { "probe.send": { died: "repeat", tries: [], run() {
    if (++launched > 1) throw Object.assign(Error("second launch"), { noEffect: true });
    return 1;
  },
    done(hub) { hub.tables.probe.add({ n: 1 }); throw Error("could not record success"); } } } });
  const job = h.order("probe.send", { key: "one" });
  await assert.rejects(job.done, { code: "maybe" });
  assert.equal(h.work.table.get(job.id).state, "unsure");
  assert.equal(h.work.table.get(job.id).attempt, 1);
  assert.equal(h.tables.probe.count(), 0);
});

test("S80 failing both completion hooks leaves a visible uncertainty and resolves the waiter", { timeout: 2000 }, async t => {
  const h = board(t, { jobs: { "probe.send": {
    died: "repeat", unsure: true, run: () => 1,
    done() { throw Error("could not record success"); },
    failed(hub) { hub.tables.probe.add({ n: 2 }); throw Error("could not record failure"); }
  } } });
  const job = h.order("probe.send", { key: "both" });
  await assert.rejects(job.done, { code: "maybe" });
  assert.equal(h.work.table.get(job.id).state, "unsure");
  assert.equal(h.work.table.get(job.id).attempt, 1);
  assert.match(h.work.table.get(job.id).why, /could not record failure/);
  assert.equal(h.tables.probe.count(), 0);
  assert.throws(() => h.order("probe.send", { key: "both" }), { code: "maybe" });
});

test("S84 a slow step is measured, a heavy one reports only once per hour", t => {
  let steady = 0;
  const h = board(t, { on: { "probe.sent": () => { steady += 300; } } }, { steady: () => steady });
  h.emit("probe.sent");
  h.emit("probe.sent");
  assert.equal(h.timings.get("probe on probe.sent").slow, 2);
  assert.equal(h.events.count("kind='hub.heavy'"), 1);
  assert.equal(h.events.first("WHERE kind='hub.heavy'").data.ms, 300);
});

test("S83 year of day, monthly, annual and permanent events keeps the exact horizon of each", async t => {
  const day = 86400000;
  const kinds = ["day", "month", "year", "ever"];
  const h = board(t, { events: Object.fromEntries(kinds.map(keep => ["probe." + keep, { keep }])) },
    { now: () => 365 * day });
  h.commit(() => {
    for (let d = 0; d < 365; d++) for (const kind of kinds) h.emit("probe." + kind, { at: d * day });
  });
  await h.thin();
  assert.deepEqual(kinds.map(kind => h.events.count("kind=?", "probe." + kind)), [2, 30, 365, 365]);
  assert.equal(h.seq, 1460);
});

test("S80 startup orders wait for run reconciliation before looking up a killed claim", async t => {
  let restored = false, fresh, launches = 0;
  const h = board(t, {
    jobs: { "probe.send": { died: "look",
      look() { return restored ? { absent: true, fenced: true } : { unsure: true }; },
      run(_h, job) { launches++; return job.key; },
    } },
    async start(hub) {
      fresh = hub.order("probe.send", { key: "new" });
      await new Promise(resolve => setImmediate(resolve));
      restored = true;
    },
  });
  const id = h.work.table.add({ kind: "probe.send", key: "old", state: "begun", attempt: 1, at: 1, next: 1 });
  const done = h.work.wait(id);
  await h.start();
  assert.deepEqual(await Promise.all([done, fresh.done]), ["old", "new"]);
  assert.equal(launches, 2);
  assert.equal(h.store.value("SELECT count(*) FROM event WHERE kind='hub.fault'"), 0);
});

for (const gate of ["full", "truncating"]) test(`S80 a job finishing behind the ${gate} checkpoint gate completes on release without another launch`, async t => {
  const started = Promise.withResolvers(), effect = Promise.withResolvers(), checkpoint = Promise.withResolvers();
  let launches = 0;
  const h = board(t, { jobs: { "probe.send": { died: "leave", run() {
    launches++;
    started.resolve();
    return effect.promise;
  } } } }, { log() {} });
  const job = h.order("probe.send", { key: "log" });
  await started.promise;
  h.live.far = { [gate]: true, checking: checkpoint.promise };
  effect.resolve(5);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.work.table.get(job.id).state, "begun");
  delete h.live.far;
  checkpoint.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.work.table.get(job.id), undefined);
  assert.equal(await job.done, 5);
  assert.equal(launches, 1);
});

test("S80 after a run times out its reconciliation has a fresh, bounded signal", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let steady = 0;
  const running = Promise.withResolvers();
  const h = board(t, { jobs: { "probe.send": {
    died: "look", limit: 20,
    run(_hub, _job, signal) {
      running.resolve();
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    },
    look(_hub, _job, signal) { signal.throwIfAborted(); return "confirmed"; },
  } } }, { steady: () => steady });
  const job = h.order("probe.send", { key: "timeout" });
  await running.promise;
  steady = 20;
  t.mock.timers.tick(20);
  assert.equal(await job.done, "confirmed");
});

test("S80 retry during the failed attempt's flush gets only the new outcome", async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const h = board(t, { jobs: { "probe.send": { died: "leave", tries: [], run(_hub, job) {
    if (job.attempt === 1) throw Object.assign(Error("first"), { noEffect: true });
    return job.attempt;
  } } } }, { sync() {
    if (h.work.table.get(1)?.state === "failed") { started.resolve(); return release.promise; }
  } });
  const first = h.order("probe.send", { key: "retry" });
  await started.promise;
  const second = h.work.retry(first.id);
  const failed = assert.rejects(first.done, /first/);
  const retried = second.done;
  release.resolve();
  await failed;
  assert.equal(await retried, 2);
});

test("S80 a function enumerating open watches also sees newly committed rows", async t => {
  const seen = [];
  const h = board(t, { watch: { "probe.open": {
    table: "probe", open: hub => hub.tables.probe.all("WHERE n=1"), look(_hub, id) { seen.push(id); },
  } } });
  await h.start();
  h.tables.probe.add({ n: 1 });
  h.tables.probe.add({ n: 2 });
  assert.deepEqual(seen, [1]);
});

test("S82 a retried watch keeps its typed key and only one subscription", t => {
  let now = 0;
  const seen = [];
  const h = board(t, { watch: { "probe.open": { open: "SELECT id FROM probe",
    look(_hub, id) {
      seen.push(id);
      if (seen.length === 2) throw Error("transient");
      return { refs: ["probe/" + id] };
    } } } }, { now: () => now });
  h.tables.probe.add({ n: 1 });
  h.tables.probe.set(1, { n: 2 });
  now += 1000;
  h.reactions.settle();
  h.tables.probe.set(1, { n: 3 });
  assert.deepEqual(seen, [1, 1, 1, 1]);
});

test("S83 prune all expired terminal answers in packets without unpinning unfinished work", async t => {
  const h = board(t);
  h.commit(() => {
    for (let i = 0; i < 253; i++) h.store.run(
      "INSERT INTO answer(device,caller,key,call,state,at) VALUES ('a','b',?,'x',?,0)",
      String(i), ["returned", "begun", "maybe"][i] ?? "done");
  });
  await h.thin();
  assert.deepEqual(h.store.all("SELECT state FROM answer ORDER BY state").map(r => r.state), ["begun", "maybe"]);
});

test("S83 old event names expire under the current declaration", async t => {
  const h = board(t, { events: { "probe.sent": { keep: "day", was: { "probe.old": data => data } } } });
  h.events.add({ at: 1, kind: "probe.old" });
  await h.thin();
  assert.equal(h.events.count(), 0);
});

test("K2 replicated maybe and returned answers keep their meaning with no body", t => {
  const h = board(t);
  for (const state of ["maybe", "returned"]) {
    h.store.run("INSERT INTO answer(device,caller,key,call,state,at) VALUES('a','b',?,'x',?,0)", state, state);
    assert.throws(() => h.commit(() => assert.fail("repeated"), { key: state, device: "a", caller: "b", call: "x" }), { code: state });
  }
});

test("K2 a fault names its step and the local machine", t => {
  const h = board(t, {}, { log() {} });
  h.fault("probe.step", Error("failed"));
  const event = h.events.first("WHERE kind='hub.fault'");
  assert.equal(event.ref, "machine/here");
  assert.equal(event.data.step, "probe.step");
});

test("K3 dispatch drains excess replay before admitting another write", async t => {
  const h = board(t);
  h.store.tx(() => {
    for (let i = 0; i < 1001; i++) h.events.add({ at: i, kind: "probe.sent" });
  });
  const seen = await h.dispatch(() => h.store.value("SELECT seq FROM reader WHERE name='on'"));
  assert.equal(seen, 1001);
});

test("S83 a restart does not reset the nightly deadline for old evidence", async t => {
  const day = 86400000;
  let now = day;
  const h = board(t, {}, { now: () => now, steady: () => 0 });
  h.emit("probe.sent", { detail: "discard", at: -32 * day });
  h.store.run("INSERT OR REPLACE INTO reader(name,seq,at) VALUES('thin night',0,1)");
  await h.start();
  now += 10_000;
  h.clock.pulse();
  assert.equal(h.events.get(1).detail, null);
});

test("S82 one failed step rolls back its rows, orders, timers and outgoing events alone", t => {
  const heard = [];
  const h = board(t, {
    on: {
      "probe.sent": hub => {
        hub.tables.probe.add({ wake: null });
        hub.emit("probe.done", { ref: "probe/1" });
        hub.later("wrong", 50, () => {});
        hub.order("probe.send", { key: "no" });
        throw Error("broken");
      },
      "probe.*": (_hub, event) => heard.push(event.kind),
    },
    jobs: { "probe.send": { died: "repeat", run() {} } },
  });
  h.emit("probe.sent");
  assert.equal(h.tables.probe.count(), 0);
  assert.equal(h.store.value("SELECT count(*) FROM job"), 0);
  assert.equal(h.events.count("kind='probe.done'"), 0);
  assert.equal(h.dueAt("wrong"), undefined);
  assert.deepEqual(heard, ["probe.sent"]);
  assert.equal(h.store.value("SELECT tries FROM stuck"), 1);
});

test("F-01 flush failure stops clock beats and invokes watchFlushFailure immediate non-zero exit with OS error", async () => {
  const { watchFlushFailure } = await import("../core/main.mjs");
  const store = new Store(":memory:", { sync: async () => { throw Error("EIO: disk flush failed"); } });
  const h = new Hub(store).use(probe);
  let beats = 0, shutCalled = 0, exitCode = null, stderr = "";
  h.beat = () => { beats++; };
  watchFlushFailure(h, {
    shut: () => { shutCalled++; },
    exit: code => { exitCode = code; },
    write: msg => { stderr += msg; }
  });
  try {
    h.clock.start();
    h.clock.pulse();
    assert.equal(beats, 1);
    h.emit("probe.sent");
    await assert.rejects(h.flushed(), /EIO: disk flush failed/);
    assert.equal(shutCalled, 1);
    assert.equal(exitCode, 1);
    assert.match(stderr, /EIO: disk flush failed/);
    h.clock.pulse();
    assert.equal(beats, 1, "idle hub must not emit heartbeats after flush failure");
  } finally {
    store.close();
  }
});

test("F-04 concurrently due rows batch up to 100 rows per commit", async t => {
  let wall = 10_000;
  const ran = [];
  const h = board(t, {
    due: {
      "probe.wake": {
        table: "probe", at: "wake", open: "wake IS NOT NULL",
        run(hub, row) {
          ran.push(row.id);
          hub.tables.probe.set(row.id, { wake: null, n: 1 });
        }
      }
    }
  }, { now: () => wall, steady: () => 0 });
  h.commit(() => {
    for (let i = 0; i < 2000; i++) h.tables.probe.add({ wake: wall + 1000 + i });
  });
  await h.start();
  let commits = 0, maxPerCommit = 0;
  const origCommit = h.commit.bind(h);
  h.commit = (task, opts) => {
    const before = ran.length;
    const out = origCommit(task, opts);
    const delta = ran.length - before;
    if (delta > 0) {
      commits++;
      if (delta > maxPerCommit) maxPerCommit = delta;
    }
    return out;
  };
  wall += 5000;
  h.reactions.settle();
  while (ran.length < 2000) await new Promise(resolve => setImmediate(resolve));
  assert.equal(ran.length, 2000);
  assert.ok(maxPerCommit <= 100, "at most 100 due rows per commit, got " + maxPerCommit);
  assert.ok(commits >= 20 && commits <= 30, "expected ~20 batched commits for 2000 due rows, got " + commits);
});

test("F-05 verifyIdempotent automatically runs on and watch steps twice and fails loudly on second-run side effects", async t => {
  // Idempotent on + watch pass
  const ok = board(t, {
    on: { "probe.sent": (hub, e) => hub.tables.probe.set(e.data.id, { n: 1 }) },
    watch: { "probe.watch": { open: "SELECT id FROM probe", look(hub, id) {
      if (hub.tables.probe.get(id)?.n === 1) return;
      return { refs: ["probe/" + id] };
    } } }
  }, { verifyIdempotent: true });
  await ok.start();
  const okId = ok.tables.probe.add({ wake: null, n: 0 });
  ok.emit("probe.sent", { data: { id: okId } });
  assert.equal(ok.tables.probe.get(okId).n, 1);

  // Non-idempotent on mutating table row on second run fails loudly
  const badRow = board(t, {
    on: { "probe.sent": (hub, e) => hub.tables.probe.set(e.data.id, { n: hub.tables.probe.get(e.data.id).n + 1 }) }
  }, { verifyIdempotent: true });
  const rId = badRow.tables.probe.add({ wake: null, n: 0 });
  assert.throws(() => badRow.emit("probe.sent", { data: { id: rId } }), /is not idempotent.*mutated table/);

  // Non-idempotent on emitting event on second run fails loudly
  const badEmit = board(t, {
    on: { "probe.sent": hub => { hub.emit("probe.done"); } }
  }, { verifyIdempotent: true });
  assert.throws(() => badEmit.emit("probe.sent"), /is not idempotent.*emitted 1 event/);

  // Non-idempotent on ordering a new non-coalescing job on second run fails loudly
  let jobSeq = 0;
  const badJob = board(t, {
    jobs: { "probe.send": { died: "repeat", run() {} } },
    on: { "probe.sent": hub => { hub.order("probe.send", { key: "k-" + (++jobSeq) }); } }
  }, { verifyIdempotent: true });
  assert.throws(() => badJob.emit("probe.sent"), /is not idempotent.*ordered non-coalescing job/);

  // Non-idempotent watch mutating a row on second run fails loudly
  const badWatch = board(t, {
    watch: { "probe.mut": { open: "SELECT id FROM probe", look(hub, id) {
      hub.tables.probe.set(id, { n: hub.tables.probe.get(id).n + 1 });
    } } }
  }, { verifyIdempotent: true });
  assert.throws(() => badWatch.tables.probe.add({ wake: null, n: 0 }), /is not idempotent.*mutated table/);
});

test("F-06 event retention preserves events for lagging registered external programs up to keepProgramEvents and resumes across restart", async t => {
  const { channel } = await import("../core/stream.mjs");
  const { MODULES } = await import("../core/modules.mjs");
  const { openZone } = await import("../modules/zone.mjs");
  const day = 86400000;
  let wall = 10 * day;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prog-ret-"));
  const dbFile = path.join(dir, "board.db");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const openHub = () => {
    const s = new Store(dbFile);
    const h = new Hub(s, { now: () => wall, steady: () => 0 }).use(...MODULES);
    return { s, h };
  };

  let { s, h } = openHub();
  t.after(async () => { try { await h.close(); } catch {} try { s.close(); } catch {} });

  h.tx(() => {
    openZone(h, "core", { title: "Core" }, "user");
    h.tables.program.add({ name: "bot1", person: "user", title: "Bot 1", zones: ["core"], level: 2, until: wall + 30 * day, token: 1 });
    h.tables.device.add({ id: "dev-bot1", person: "user", kind: "program", session: "bot1", pin: "a".repeat(64), state: "open", at: wall, until: wall + 30 * day });
    h.tables.session.add({ name: "bot1", hub: "here", person: "user", role: "program", origin: "program", zone: "core", end: "dev-bot1", state: "idle", since: wall });
    h.emit("task.changed", { zone: "core", ref: "task/T1", by: "user", at: wall });
  });
  const progCaller = { name: "bot1", session: "bot1", person: "user", role: "program", zone: "core", end: "dev-bot1", trust: "swarm", external: true };

  // Program polls /api/events channel -> cursor persisted in reader
  const c1 = channel(h, progCaller, { zone: "core" });
  const firstPage = c1.page(c1.position(0), undefined, e => ({ seq: e.seq, kind: e.kind }), 50);
  assert.ok(firstPage.rows.length >= 1);
  const savedCursor = firstPage.rows.at(-1).seq;
  const savedRow = h.store.get("SELECT seq, at FROM reader WHERE name='program dev-bot1'");
  assert.ok(savedRow && savedRow.seq >= 1);

  // Emit a short-lived (keep: day) event BEFORE and AFTER the program cursor
  const beforeCursor = h.emit("limit.observed", { zone: "core", ref: "zone/core", by: "hub", at: wall });
  const c1b = channel(h, progCaller, { zone: "core" });
  const p1b = c1b.page(savedCursor, undefined, e => ({ seq: e.seq, kind: e.kind }), 50);
  const cursorAfterFirst = p1b.rows.at(-1).seq;

  const retainedEvent = h.emit("limit.observed", { zone: "core", ref: "zone/core", by: "hub", at: wall + 1000 });
  h.reactions.settle();
  // Advance 5 days (< keepProgramEvents=7, > keep:day=2): beforeCursor is pruned, retainedEvent is kept!
  wall += 5 * day;
  await h.thin();
  assert.equal(h.events.get(beforeCursor.seq), undefined, "already-read keep:day event must be pruned after 2 days");
  assert.ok(h.events.get(retainedEvent.seq), "unread keep:day event must be retained within keepProgramEvents grace window");

  // Simulate hub restart on the same SQLite DB and verify persisted cursor resumption!
  await h.close();
  s.close();
  ({ s, h } = openHub());
  const c2 = channel(h, progCaller, { zone: "core" });
  const resumed = c2.page(cursorAfterFirst, undefined, e => ({ seq: e.seq, kind: e.kind }), 50);
  assert.equal(resumed.rows.length, 1, "program must resume from persisted cursor across restart");
  assert.equal(resumed.rows[0].kind, "limit.observed");

  // Emit another keep:day event, advance 8 days (> keepProgramEvents=7) without program polling -> pruned!
  const laterEvent = h.emit("limit.observed", { zone: "core", ref: "zone/core", by: "hub", at: wall + 1000 });
  h.reactions.settle();
  wall += 8 * day;
  await h.thin();
  assert.equal(h.events.get(laterEvent.seq), undefined, "day event must be pruned after keepProgramEvents grace expires");

  // Revoked program must not hold back retention
  const c3 = channel(h, progCaller, { zone: "core" });
  c3.page(c3.position(c3.top()), undefined, e => ({ seq: e.seq, kind: e.kind }), 50);
  const afterRevoke = h.emit("limit.observed", { zone: "core", ref: "zone/core", by: "hub", at: wall + 1000 });
  h.reactions.settle();
  h.tables.device.set("dev-bot1", { state: "cut", cut: wall + 1000 });
  wall += 3 * day;
  await h.thin();
  assert.equal(h.events.get(afterRevoke.seq), undefined, "revoked program must not retain expired day events");
});
