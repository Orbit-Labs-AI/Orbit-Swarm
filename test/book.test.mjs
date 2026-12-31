import "./home.mjs";
import assert from "node:assert/strict";
import { format } from "../core/answer.mjs";
import { test } from "node:test";
import { kernel, person } from "./kernel.mjs";
import { runtime } from "../modules/session/runtime.mjs";
import { openZone } from "../modules/zone.mjs";
import { read } from "../core/access.mjs";
import { closeWindows, through } from "../core/rights.mjs";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { BOOK_SQL, BUILTIN_BOOKS, foldHour, canonicalHour, checkBookHour, drainStale } from "../modules/stats/book.mjs";
import { installBookTriggers, safeThrough, pruneHours, measureHourlyBytes } from "../modules/stats/maintenance.mjs";
import { COURSE_SQL } from "../modules/stats/course.mjs";
import { price, priceOf, setPrice, listPrices } from "../modules/price.mjs";
import { book, usage, usageModule, usageWords } from "../modules/usage.mjs";
import { statsSpent } from "../modules/stats/figures.mjs";
import { closeMonth, autoCloseDueMonth, CLOSE_REPORT_SQL } from "../modules/stats/close.mjs";
import { decodeBins } from "../modules/stats/bins.mjs";
import { HOUR, DAY, utcHour } from "../modules/stats/time.mjs";

function makeHub(now = Date.UTC(2027, 0, 10, 12, 0)) {
  let clock = now;
  const store = new Store(":memory:");
  const hub = new Hub(store, { now: () => clock });
  store.exec(BOOK_SQL + COURSE_SQL + CLOSE_REPORT_SQL);
  store.exec(`
    CREATE TABLE IF NOT EXISTS zone (id TEXT PRIMARY KEY, title TEXT, isolated INTEGER DEFAULT 0, parent TEXT);
    CREATE TABLE IF NOT EXISTS session (name TEXT PRIMARY KEY, zone TEXT, machine TEXT DEFAULT 'here', model TEXT, role TEXT, account TEXT, person TEXT, harness TEXT, since INTEGER, ended INTEGER, state TEXT, input INTEGER DEFAULT 0, output INTEGER DEFAULT 0, cached INTEGER DEFAULT 0, read INTEGER DEFAULT 0, write INTEGER DEFAULT 0, unpriced INTEGER DEFAULT 0, cost REAL DEFAULT 0, offset INTEGER);
    CREATE TABLE IF NOT EXISTS message (id INTEGER PRIMARY KEY, at INTEGER, sender TEXT, "to" TEXT, zone TEXT, kind TEXT, text TEXT, answered INTEGER, state TEXT, closed INTEGER, machine TEXT DEFAULT 'here');
    CREATE TABLE IF NOT EXISTS receipt (message INTEGER, reader TEXT, sent INTEGER, handed INTEGER, read INTEGER, PRIMARY KEY (reader, message)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS seen (message INTEGER, reader TEXT, end TEXT, handed INTEGER, read INTEGER, PRIMARY KEY (message, reader, end)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS run (id INTEGER PRIMARY KEY, at INTEGER, zone TEXT, machine TEXT DEFAULT 'here', label TEXT, state TEXT, seconds REAL);
    CREATE TABLE IF NOT EXISTS task (id TEXT PRIMARY KEY, zone TEXT, kind TEXT, state TEXT, parent TEXT, owner TEXT, verifier TEXT, model TEXT, tries INTEGER, created INTEGER, started INTEGER, finished INTEGER);
  `);
  hub.use(usageModule, price);
  return { hub, store, setNow: t => { clock = t; } };
}

test("S55 starting the board trims only expired hours, and the live size follows writes", async t => {
  const h = kernel(t), now = utcHour(h.now());
  h.setTo("hourDays", 1);
  const line = h.tables.line.add({ book: "turns", name: "tokens" });
  const put = hour => h.store.run("INSERT INTO hour(line,hour,n,sum) VALUES (?,?,1,9)", line, hour);
  put(now - 26);
  put(now - 2);
  await h.start();
  assert.deepEqual(h.store.all("SELECT hour FROM hour WHERE line=?", line).map(r => r.hour), [now - 2]);
  const before = measureHourlyBytes(h.store);
  put(now - 1);
  assert.equal(measureHourlyBytes(h.store), before + 32);
  const result = pruneHours(h.store, { now: h.now(), hourRoom: before });
  assert.equal(result.removed, 1);
  assert.equal(result.bytes, before);
  assert.equal(h.store.value("SELECT min(hour) FROM hour WHERE line=?", line), now - 1);
});

test("S55: rebuilding hours in opposite orders on two hubs matches byte for byte on canonical dimensions", () => {
  const t0 = Date.UTC(2026, 11, 1, 10, 0);
  const h1 = makeHub(t0 + 5 * HOUR), h2 = makeHub(t0 + 5 * HOUR);
  const hours = [utcHour(t0), utcHour(t0 + HOUR), utcHour(t0 + 2 * HOUR)];

  const records = [
    { at: t0 + 1000, id: "a1", zone: "core", model: "opus", account: "acct-a", input: 100, read: 50, write: 10, output: 40, cost: "0.015", source: "harness", ms: 900, context: 700, window: 1000 },
    { at: t0 + 2000, id: "a2", zone: "ui", model: "luna", account: "acct-b", input: 200, read: 0, write: 0, output: 80, cost: null, source: "none", ms: 4200, context: 701, window: 1000 },
    { at: t0 + HOUR + 500, id: "a3", zone: "core", model: "opus", account: "acct-a", input: 50, read: 20, write: 5, output: 25, cost: "0.005", source: "harness", ms: 1000, context: 500, window: 1000 },
    { at: t0 + 2 * HOUR + 300, id: "a4", zone: "core.db", model: "luna", account: "acct-b", input: 300, read: 100, write: 0, output: 100, cost: "0.02", source: "harness", ms: 250, context: 200, window: 1000 }
  ];
  // Insert in opposite orders on the two hubs so local line.id assignment differs.
  book(h1.hub, { name: "s1", zone: "core" }, records);
  book(h2.hub, { name: "s1", zone: "core" }, [...records].reverse());

  for (const h of hours) foldHour(h1.store, BUILTIN_BOOKS.turns, h);
  for (const h of [...hours].reverse()) foldHour(h2.store, BUILTIN_BOOKS.turns, h);

  for (const h of hours) {
    assert.deepEqual(canonicalHour(h1.store, "turns", h), canonicalHour(h2.store, "turns", h));
  }

  // Corrupt one stored hour -> checkBookHour detects it, fires onWrong, and repairs it byte-for-byte.
  h1.store.run("UPDATE hour SET sum = sum + 999 WHERE hour = ?", hours[0]);
  const wrong = [];
  const res = checkBookHour(h1.store, BUILTIN_BOOKS.turns, hours[0], { repair: true, onWrong: m => wrong.push(m) });
  assert.equal(res.ok, false);
  assert.equal(res.repaired, true);
  assert.equal(wrong.length, 1);
  assert.deepEqual(canonicalHour(h1.store, "turns", hours[0]), canonicalHour(h2.store, "turns", hours[0]));
  h1.store.close(); h2.store.close();
});

test("S55: stale invalidation triggers, sealed hours never overwritten by expired raw rows, and 100k series cap", () => {
  const t0 = Date.UTC(2026, 11, 1, 10, 0);
  const { store } = makeHub(t0 + 4 * HOUR);
  const h = utcHour(t0);
  store.run("INSERT INTO event (seq, at, kind, zone, level, machine) VALUES (1, ?, 'task.done', 'core', 0, 'here')", t0 + 1000);
  foldHour(store, BUILTIN_BOOKS.log, h);
  installBookTriggers(store, [BUILTIN_BOOKS.log]);

  // Late insert inside folded range marks hour stale and rebuilds cleanly.
  store.run("INSERT INTO event (seq, at, kind, zone, level, machine) VALUES (2, ?, 'task.done', 'core', 2, 'here')", t0 + 2000);
  assert.equal(store.value("SELECT count(*) FROM stale WHERE book = 'log' AND hour = ?", h), 1);
  drainStale(store, [BUILTIN_BOOKS.log]);
  assert.equal(store.value("SELECT count(*) FROM stale"), 0);
  assert.equal(canonicalHour(store, "log", h).length, 2);

  // Advance fold.since past h (seal hour), then purge raw events: sealed hour stays intact, never zeroed!
  store.run("UPDATE fold SET since = ? WHERE book = 'log'", (h + 1) * HOUR);
  store.run("DELETE FROM event WHERE at < ?", (h + 1) * HOUR);
  assert.equal(store.value("SELECT count(*) FROM stale"), 0);
  assert.equal(foldHour(store, BUILTIN_BOOKS.log, h).skipped, "sealed");
  assert.equal(canonicalHour(store, "log", h).length, 2);

  // Capacity cap: when new dimensions exceed maxLines, hour is skipped (never partial or merged into other).
  const h2 = h + 1;
  for (let i = 0; i < 6; i++) {
    store.run("INSERT INTO event (seq, at, kind, zone, level, machine) VALUES (?, ?, ?, 'core', 0, 'here')", 10 + i, h2 * HOUR + i, "k" + i);
  }
  const capped = foldHour(store, BUILTIN_BOOKS.log, h2, { maxLines: 4 });
  assert.equal(capped.capped, true);
  assert.equal(canonicalHour(store, "log", h2).length, 0);
  assert.equal(store.value("SELECT reason FROM fold_skip WHERE book = 'log' AND hour = ?", h2), "capacity");

  // Retention: safeThrough respects stale hours and open tasks; pruneHours trims oldest derived hours only.
  assert.ok(safeThrough(store, "event", { log: BUILTIN_BOOKS.log }) > 0);
  store.run("INSERT INTO task (id, zone, kind, state, created) VALUES ('open1', 'core', 'build', 'doing', ?)", t0 - 5000);
  assert.equal(safeThrough(store, "event", { log: BUILTIN_BOOKS.log }), t0 - 5000);
  assert.ok(measureHourlyBytes(store) > 0);
  const pruned = pruneHours(store, { now: t0 + 405 * DAY, hourDays: 400 });
  assert.ok(pruned.removed > 0);
  store.close();
});

test("K5 & K7 books: delivery deduplicates multi-device endpoints with clock skew, and time excludes hub downtime", () => {
  const t0 = Date.UTC(2026, 11, 1, 10, 0), h = utcHour(t0);
  const { store } = makeHub(t0 + 2 * HOUR);
  store.run("INSERT INTO message (id, at, sender, \"to\", zone, kind, text, answered, machine) VALUES (1, ?, 'alice', '[\"bob\"]', 'core', 'question', 'hello world', ?, 'here')", t0 + 10_000, t0 + 40_000);
  store.run("INSERT INTO receipt (message, reader, sent) VALUES (1, 'bob', ?)", t0 + 10_000);
  // Two devices for bob arriving out of order, plus one skewed negative clock (-500ms)
  store.run("INSERT INTO seen (message, reader, end, handed, read) VALUES (1, 'bob', 'laptop', ?, ?)", t0 + 15_000, t0 + 25_000);
  store.run("INSERT INTO seen (message, reader, end, handed, read) VALUES (1, 'bob', 'phone', ?, ?)", t0 + 9_500, t0 + 20_000);

  foldHour(store, BUILTIN_BOOKS.letters, h);
  foldHour(store, BUILTIN_BOOKS.delivery, h);
  foldHour(store, BUILTIN_BOOKS.answers, h);
  const letters = canonicalHour(store, "letters", h);
  assert.equal(letters[0].sum, "1"); // 1 reader, not 2 devices
  const deliv = canonicalHour(store, "delivery", h);
  assert.equal(deliv.find(r => r.name === "handed.ms").n, "1");
  assert.equal(deliv.find(r => r.name === "handed.ms").sum, "0"); // clamped negative skew
  assert.equal(deliv.find(r => r.name === "clocks").sum, "1");
  assert.equal(deliv.find(r => r.name === "read.ms").sum, "10000"); // min(25k, 20k) - 10k = 10k

  // K7: 15 min working, 45 min idle, minus 10 min hub downtime during idle -> 15 min working, 35 min idle, 10 min away
  store.run("INSERT INTO session (name, zone, machine, model, role, since, ended, state) VALUES ('a1', 'core', 'here', 'opus', 'build', ?, NULL, 'idle')", t0);
  store.run("INSERT INTO event (seq, at, kind, ref, zone) VALUES (1, ?, 'session.working', 'session/a1', 'core')", t0);
  store.run("INSERT INTO event (seq, at, kind, ref, zone) VALUES (2, ?, 'session.idle', 'session/a1', 'core')", t0 + 15 * 60_000);
  store.run("INSERT INTO event (seq, at, kind, data) VALUES (3, ?, 'hub.started', ?)", t0 + 40 * 60_000, JSON.stringify({ away: 10 * 60_000 }));
  foldHour(store, BUILTIN_BOOKS.time, h);
  const times = canonicalHour(store, "time", h);
  assert.equal(times.find(r => r.name === "time.working").sum, String(15 * 60_000));
  assert.equal(times.find(r => r.name === "time.idle").sum, String(35 * 60_000));
  assert.equal(times.find(r => r.name === "time.away").sum, String(10 * 60_000));
  store.close();
});

test("K1 a verifier without an explicit payer charges the task submitter, never a blank account", t => {
  const hub = kernel(t);
  const work = hub.modules.task.add(hub, { zone: "core", title: "Test", person: "member" }, "user");
  const answer = { at: hub.now(), input: 100, read: 0, write: 0, output: 0, cost: .25 };
  book(hub, { name: "checker", role: "verify", task: work.id }, [answer]);
  book(hub, { name: "own" }, [answer]);
  assert.equal(hub.store.value("SELECT person FROM usage WHERE session='checker'"), "member");
  assert.equal(hub.store.value("SELECT person FROM usage WHERE session='own'"), "user");
  hub.store.run("UPDATE usage SET person=NULL WHERE session='checker'");
  book(hub, { name: "checker", role: "verify", task: work.id }, [answer]);
  assert.equal(hub.store.value("SELECT sum(cost) FROM usage WHERE person='member'"), .5);
});

test("K1 a peer books one answer once, including on replay or a new session attachment", t => {
  const a = kernel(t), b = kernel(t), at = Date.UTC(2026, 11, 9), name = "payer";
  for (const [hub, id] of [[a, "a"], [b, "b"]]) {
    hub.peer = { id, seed: "a", handle() {}, stop() {} };
    hub.live.helm = { term: () => 1, lead: () => "a", fence: () => 1 };
    hub.join(id);
  }
  b.ledger.apply(a.ledger.snapshot());
  b.tx(() => person(b, name, { hub: "b", turn: 1, machine: "node", person: "user" }));
  const turn = { id: "one", at, input: 80, output: 40, read: 0, write: 0, cost: 0.05 };
  assert.equal(book(b, name, [turn, turn]).length, 1);
  for (const line of b.ledger.follow("b", a.ledger.seq("b"))) assert.equal(a.ledger.offer(line), "done");
  const totals = hub => ({ ...hub.store.get("SELECT sum(turns) turns,sum(input+output) tokens,sum(nano) charge FROM usage") });
  assert.deepEqual(totals(a), { turns: 1, tokens: 120, charge: 50000000 });
  a.tx(() => a.store.run("UPDATE session SET hub='a',turn=turn+1 WHERE name=?", name));
  assert.equal(book(a, name, [turn]).length, 0);
  assert.equal(book(a, name, [{ ...turn, id: "two" }]).length, 1);
  for (const line of a.ledger.follow("a", b.ledger.seq("a"))) assert.equal(b.ledger.offer(line), "done");
  assert.deepEqual(totals(b), { turns: 2, tokens: 240, charge: 100000000 });
});

test("S56 a price entered on a peer rebooks only at the usage writer and returns to the lead", { timeout: 8000 }, async t => {
  const { paired } = await import("./paired.mjs");
  const { a, b, sync } = await paired(t);
  const worker = b.tx(() => person(b, "worker", { zone: "pzone", model: "meter", machine: "worker-laptop" }));
  book(b, worker, [{ id: "first", at: b.now(), input: 1000, read: 0, write: 0, output: 0 }]);
  await sync(b, a);
  assert.equal(a.store.value("SELECT unpriced FROM usage"), 1);
  await b.do("price.set", { args: { model: "meter", since: 0, input: 2, read: 0, write: 0, output: 0 } });
  await sync(b, a);
  for (const hub of [a,b]) {
    assert.equal(hub.store.value("SELECT sum(nano) FROM usage"), 2000000);
    assert.equal(hub.store.value("SELECT count(*) FROM usage_seen"), 1);
  }
});

test("S56 a dated price reaches the usage writer after the group decision", async t => {
  const hub = kernel(t);
  await hub.start();
  const at = hub.now(), since = Math.floor(at / DAY) * DAY;
  const s = person(hub, "billing", { model: "metered", machine: "worker" });
  book(hub, s, [{ id: "one", at, input: 1000, output: 0, read: 0, write: 0 }]);
  hub.later("dispatch");
  await hub.do("price.set", { args: { model: "metered", input: 2, read: 0, write: 0, output: 0, since } });
  assert.equal(hub.store.value("SELECT nano FROM usage"), 2000000);
  assert.ok(hub.dueAt("dispatch") != null, "a cleared pricing block must wake dispatch");
});

test("S58 month sealing and a late answer keep group decisions separate from the usage writer", async t => {
  const hub = kernel(t), at = Date.UTC(2026, 11, 9);
  hub.now = () => Date.UTC(2027, 1, 10);
  await hub.start();
  hub.setTo("tz", "UTC");
  const session = person(hub, "sealed", { model: "metered" });
  const turn = { id: "one", at, input: 1000, output: 0, read: 0, write: 0, cost: 0.05 };
  book(hub, session, [turn]);
  await hub.do("stats.close", { args: { month: "2026-12" } });
  assert.equal(hub.store.value("SELECT samples FROM usage"), null);
  book(hub, session, [{ ...turn, id: "two" }]);
  assert.equal(hub.store.value("SELECT sum(nano) FROM usage"), 100000000);
  assert.equal(hub.store.value("SELECT count(*) FROM stats_adjustment"), 1);
});

test("S56 & K1: dated prices rebook list/unpriced turns up to next boundary without touching harness charges; idempotent book()", () => {
  const d1 = Date.UTC(2026, 11, 1, 0, 0), d10 = Date.UTC(2026, 11, 10, 0, 0);
  const { hub, store } = makeHub(Date.UTC(2026, 11, 15, 0, 0));
  store.run("INSERT INTO zone (id, title, isolated) VALUES ('core', 'Core', 0), ('secret', 'Secret', 1)");

  // Book turns: one unpriced (source=none), one harness-charged (source=harness), one with n=3 aggregate turns, one in isolated zone.
  const batch = [
    { id: "u1", at: d1 + 1000, zone: "core", model: "luna", input: 1_000_000, read: 0, write: 0, output: 1_000_000, cost: null, source: "none", ms: 500 },
    { id: "u2", at: d1 + 2000, zone: "core", model: "luna", input: 1_000_000, read: 0, write: 0, output: 1_000_000, cost: "5.00", source: "harness", ms: 600 },
    { id: "u3", at: d10 + 1000, zone: "core", model: "luna", input: 1_000_000, read: 0, write: 0, output: 0, cost: null, source: "none", n: 3 },
    { id: "u4", at: d1 + 3000, zone: "secret", model: "hidden-model", input: 100, read: 0, write: 0, output: 100, cost: null, source: "none" }
  ];
  book(hub, { name: "s1", zone: "core" }, batch);
  // Retrying the exact same ids books nothing again.
  assert.equal(book(hub, { name: "s1", zone: "core" }, batch).length, 0);

  // n=3 carries aggregate tokens ONCE (1,000,000), not 3x, while turns = 3!
  const u3Row = store.get("SELECT input, turns, unpriced FROM usage WHERE hour = ?", d10);
  assert.deepEqual([u3Row.input, u3Row.turns, u3Row.unpriced], [1_000_000, 3, 3]);

  // Unknown-priced models stand first in price list; non-owner cannot see hidden-model from isolated zone.
  const pubPrices = listPrices(hub, {}, { owner: false });
  assert.equal(pubPrices.rows.some(r => r.model === "hidden-model"), false);
  assert.equal(pubPrices.rows[0].model, "luna");
  assert.equal(pubPrices.rows[0].known, false);

  // Set price at d10 first, then set an earlier price at d1: d1 price only rebooks [d1, d10), leaving d10 intact and harness u2 intact!
  setPrice(hub, { model: "luna", input: "1.0", read: "0.1", write: "1.0", output: "2.0", since: d10, why: "new tier" });
  assert.equal(store.value("SELECT CAST(nano AS TEXT) FROM usage WHERE hour = ?", d10), "1000000000"); // $1.00

  const res = setPrice(hub, { model: "luna", input: "0.2", read: "0.02", write: "0.25", output: "1.2", since: d1, why: "list" });
  const listed = format(price.reads.prices, listPrices(hub, { model: "luna" }, { owner: true })).text;
  assert.match(listed, /luna.*\d{4}-\d\d-\d\d.*USD per million.*0\.2.*0\.02.*0\.25.*1\.2/);
  assert.equal(res.turns, 1); // only u1 rebooked, NOT u2 (harness) and NOT u3 (at d10 >= next boundary)
  assert.equal(res.is, "1.400000000");
  // Row at d1 now has u1 ($1.40 list) + u2 ($5.00 harness) = $6.40 exact nanodollars!
  assert.equal(store.value("SELECT CAST(nano AS TEXT) FROM usage WHERE hour = ? AND zone = 'core'", d1), "6400000000");
  assert.equal(store.value("SELECT CAST(nano AS TEXT) FROM usage WHERE hour = ?", d10), "1000000000");
  assert.equal(priceOf(store, "luna", d1).input, 200n);
  store.close();
});

test("a chapter cut keeps the mid-hour sample origin, provenance, and unpriced count on replay", t => {
  const hub = kernel(t), { store } = hub;
  const midHour = Date.UTC(2026, 11, 1, 10, 17, 30);
  store.run("INSERT INTO period(name,start,end) VALUES('before',?,?)", midHour, midHour + HOUR);
  const turns = [500, 1500].map((offset, i) => ({
    id: i, at: midHour + offset, account: "acct/opus", input: 100, read: 25, write: 5, output: 50,
    cost: i ? null : 0.25, ms: i ? -1 : 800
  }));
  const session = { name: "s1", zone: "core", era: "before" };
  book(hub, session, turns);
  book(hub, session, turns);
  const row = store.get("SELECT hour,nano,unpriced,samples,turns FROM usage");
  assert.deepEqual([row.hour, row.turns, row.nano, row.unpriced], [midHour, 2, 250000000, 1]);
  assert.deepEqual(JSON.parse(row.samples), [
    [500, 100, 25, 5, 50, 800, "250000000", 2, null, null],
    [1500, 100, 25, 5, 50, null, null, 0, null, null]
  ]);
});

test("S58: closing a month is idempotent, refuses closed price edits, strips old samples while keeping sealed histograms, and logs late adjustments", () => {
  const dec1 = Date.UTC(2026, 11, 1, 10, 0), h = utcHour(dec1);
  const feb10 = Date.UTC(2027, 1, 10, 12, 0); // > 35 days after Dec 31
  const { hub, store, setNow } = makeHub(Date.UTC(2026, 10, 15, 0, 0));
  setPrice(hub, { model: "luna", input: "1.0", read: "0", write: "0", output: "2.0", since: Date.UTC(2026, 10, 1) });
  book(hub, { name: "s1", zone: "core" }, [
    { id: "d1", at: dec1 + 500, zone: "core", model: "luna", input: 1_000_000, read: 0, write: 0, output: 0, cost: null, source: "none", ms: 900, context: 800, window: 1000 }
  ]);
  setNow(feb10);
  assert.equal(autoCloseDueMonth(Date.UTC(2027, 0, 4, 12, 0), "UTC"), null);
  assert.equal(autoCloseDueMonth(Date.UTC(2027, 0, 5, 12, 0), "UTC"), "2026-12");

  const c1 = closeMonth(hub, { month: "2026-12", tz: "UTC", detailDays: 35, now: feb10 });
  assert.equal(c1.alreadyClosed, false);
  assert.equal(c1.strippedRows, 1);
  // Samples stripped, but sealed turn.ms histogram survives even after a scalar checkBookHour repair!
  assert.equal(store.value("SELECT samples FROM usage WHERE hour = ?", dec1), null);
  const binsBefore = canonicalHour(store, "turns", h).find(r => r.name === "turn.ms").bins;
  assert.ok(binsBefore && binsBefore.length > 0);
  checkBookHour(store, BUILTIN_BOOKS.turns, h, { repair: true });
  const binsAfter = canonicalHour(store, "turns", h).find(r => r.name === "turn.ms").bins;
  assert.equal(binsAfter, binsBefore);

  // Closing a second time is idempotent and does not duplicate reports.
  const c2 = closeMonth(hub, { month: "2026-12", tz: "UTC", detailDays: 35, now: feb10 });
  assert.equal(c2.alreadyClosed, true);
  assert.equal(store.value("SELECT count(*) FROM stats_report WHERE month = '2026-12' AND audience = 'shared'"), 1);

  // Price edit starting in closed month leaves December unchanged and saves from the first open boundary (2027-01-01).
  const openSaved = setPrice(hub, { model: "luna", input: "9.0", read: "0", write: "0", output: "9.0", since: dec1 });
  assert.equal(openSaved.since, Date.UTC(2027, 0, 1));
  assert.deepEqual(openSaved.skippedClosed, ["2026-12"]);
  assert.match(openSaved.say, /December is closed and was not changed.*USD 9\.0+ instead of USD 1\.0+.*2027-01-01/);
  assert.equal(priceOf(store, "luna", dec1).input, 1000n);
  // Once the open boundary is already priced, any edit targeting closed December fails with code 'clash'.
  assert.throws(
    () => setPrice(hub, { model: "luna", input: "9.0", read: "0", write: "0", output: "9.0", since: dec1 }),
    err => err.code === "clash" && /December is closed; this change was not booked.*USD 9\.0+ instead of USD 1\.0+/.test(err.message)
  );

  // Late turn arriving for closed month uses frozen price revision, merges histogram once, logs adjustment & revision 2 report.
  book(hub, { name: "s2", zone: "core" }, [
    { id: "d-late", at: dec1 + 900, zone: "core", model: "luna", input: 500_000, read: 0, write: 0, output: 0, cost: null, source: "none", ms: 4200 }
  ]);
  assert.equal(store.value("SELECT count(*) FROM stats_adjustment WHERE month = '2026-12'"), 1);
  assert.equal(store.value("SELECT CAST(nano AS TEXT) FROM stats_adjustment WHERE month = '2026-12'"), "500000000");
  assert.equal(store.value("SELECT count(*) FROM stats_report WHERE month = '2026-12' AND audience = 'shared'"), 2);
  // Sealed histogram now holds both 900ms and 4200ms!
  const merged = decodeBins(Buffer.from(canonicalHour(store, "turns", h).find(r => r.name === "turn.ms").bins, "hex"));
  assert.equal(merged.size, 2);
  store.close();
});

test("S58 regression: non-integral TZ close slices boundary hours by sample time and preserves adjacent months", () => {
  const { hub, store } = makeHub(Date.UTC(2027, 1, 10));
  const row = (id, at, input) => book(hub, { name: "s1", zone: "core" }, [{ id, at, input, model: "luna", read: 0, write: 0, output: 0, cost: 1, source: "harness", ms: 300 }]);
  row("nov", Date.UTC(2026, 10, 30, 18, 10), 7);
  row("dec", Date.UTC(2026, 10, 30, 18, 20), 11);
  row("jan", Date.UTC(2026, 11, 31, 18, 20), 13);
  closeMonth(hub, { month: "2026-12", tz: "Asia/Kathmandu", detailDays: 35, now: Date.UTC(2027, 1, 10) });
  const totals = JSON.parse(store.value("SELECT body FROM stats_report WHERE month='2026-12' AND audience='shared'")).totals;
  const janSamples = store.value("SELECT samples FROM usage WHERE hour=?", Date.UTC(2026, 11, 31, 18));
  assert.deepEqual([totals.turns, totals.tokens, janSamples != null], [1, 11, true]);

  // Late sample on a stripped row keeps samples=NULL so repair preserves both bookings.
  const at = Date.UTC(2026, 11, 1, 10), h = utcHour(at);
  const { hub: h2, store: s2 } = makeHub(Date.UTC(2027, 1, 10));
  book(h2, { name: "s1", zone: "core" }, [{ id: "f1", at, input: 7, model: "luna", read: 0, write: 0, output: 0, cost: 1, source: "harness", ms: 300 }]);
  closeMonth(h2, { month: "2026-12", tz: "UTC", detailDays: 35, now: Date.UTC(2027, 1, 10) });
  assert.equal(s2.value("SELECT samples FROM usage WHERE hour=?", at), null);
  book(h2, { name: "s1", zone: "core" }, [{ id: "f2", at: at + 5000, input: 11, model: "luna", read: 0, write: 0, output: 0, cost: 1, source: "harness", ms: 400 }]);
  assert.equal(s2.value("SELECT input FROM usage WHERE hour=?", at), 18);
  checkBookHour(s2, BUILTIN_BOOKS.turns, h, { repair: true });
  assert.equal(Number(canonicalHour(s2, "turns", h).find(r => r.name === "tokens.input").sum), 18);
  store.close(); s2.close();
});

test("Budget: EXPLAIN QUERY PLAN verifies indexed scans on line, hour, usage and course", () => {
  const { store } = makeHub();
  const plans = [
    store.all("EXPLAIN QUERY PLAN SELECT * FROM line WHERE book = 'turns' AND name = 'cost' AND zone >= 'core.' AND zone < 'core/'"),
    store.all("EXPLAIN QUERY PLAN SELECT * FROM hour WHERE line = 1 AND hour >= 100 AND hour < 200"),
    store.all("EXPLAIN QUERY PLAN SELECT * FROM course WHERE ended >= 100 AND ended < 200"),
    store.all("EXPLAIN QUERY PLAN SELECT * FROM usage WHERE task = 't1' AND hour >= 0")
  ];
  for (const plan of plans) {
    const text = plan.map(p => p.detail).join(" | ");
    assert.match(text, /SEARCH/, "expected indexed SEARCH, got: " + text);
    assert.doesNotMatch(text, /^SCAN /, "unexpected full table SCAN: " + text);
  }
  store.close();
});

const december = Date.UTC(2026, 11, 12, 10);
const closeDecember = hub => closeMonth(hub, { month: "2026-12", now: Date.UTC(2027, 1, 10) });

function report(store, audience) {
  return JSON.parse(store.value(
    "SELECT body FROM stats_report WHERE month='2026-12' AND audience=? ORDER BY revision DESC LIMIT 1", audience));
}

test("S58: a late turn revises only the isolated audience's report, once", t => {
  const hub = kernel(t), { store } = hub;
  openZone(hub, "private", { isolated: true }, "user");
  const turn = (id, input) => book(hub, { name: "worker", zone: "private" }, [
    { id, at: december, input, model: "luna", read: 0, write: 0, output: 0, cost: 1, ms: 300 }
  ]);
  turn("first", 7);
  closeDecember(hub);
  assert.equal(report(store, "zone:private").totals.tokens, 7);
  turn("late", 11);
  turn("late", 11);
  const own = report(store, "zone:private");
  assert.equal(own.totals.tokens, 18);
  assert.equal(own.adjustments.length, 1);
  assert.equal(report(store, "shared").totals.tokens, 0);
  assert.equal(store.value("SELECT count(*) FROM stats_report WHERE audience='shared'"), 1);
});

test("S58: the session reader and a retried cursor book a late answer exactly once", t => {
  const hub = kernel(t), { store } = hub;
  openZone(hub, "core", {}, "user");
  const { name } = person(hub, "reader", { harness: "play" });
  function turn(id, input) {
    const at = december + id * 1000;
    const used = [{ id: String(id), at, model: "luna", input, output: 0, read: 0, write: 0, cost: 1, ms: 300, n: null }];
    const report = { at, turns: 1, used, from: [], heard: [], faults: [], states: [] };
    hub.tx(() => runtime(hub).take(hub.tables.session.get(name), report, { n: 1, task: null }));
  }
  turn(1, 7);
  closeDecember(hub);
  assert.equal(report(store, "shared").totals.tokens, 7);
  turn(2, 11);
  turn(2, 11);
  assert.equal(store.value("SELECT sum(input) FROM usage"), 18);
  assert.deepEqual([report(store, "shared").totals.tokens, store.value("SELECT count(*) FROM stats_adjustment")], [18, 1]);
});

test("D4: a work window reads its own price and usage, not a hidden model or account", async t => {
  const hub = kernel(t);
  const who = { name: "member", person: "member", trust: "member", end: "member.page" };
  hub.tables.person.add({ id: who.name, salt: "salt", at: 1 });
  hub.tables.device.add({ id: who.end, kind: "page", person: who.name, state: "open", at: 1, pin: "page" });
  t.after(() => closeWindows(hub));
  const at = hub.now() - 500;
  for (const [zone, level] of [["shown", 3], ["other", 1], ["secret", 0]]) {
    openZone(hub, zone, {}, "user");
    if (level) hub.tables.granted.add({ person: who.name, zone, level, at: 1, by: "user" });
    book(hub, { name: zone, zone }, [{ at, input: 11, model: zone, account: "foreign/other",
      cost: 1, read: 0, write: 0, output: 3 }]);
  }
  const prices = read(hub, "prices", {}, who);
  assert.deepEqual(prices.rows.map(p => p.model), ["other", "shown"]);
  assert.equal(statsSpent(through(hub, who), { zone: "shown" }).tokens, 14);
  assert.equal(statsSpent(through(hub, who), { zone: "other" }).tokens, 0);
  hub.emit("setting.changed", { at, zone: "shown", by: "member", data: { name: "tz", what: "UTC" } });
  const result = await read(hub, "figures", { names: "cost,tokens", since: at - 100, until: at + 100 }, who);
  assert.deepEqual(result.figures.map(f => f.value), ["1.000000000", 14]);
  assert.doesNotMatch(JSON.stringify(result), /foreign|secret/);
  assert.ok(result.marks.some(m => m.kind === "setting.changed"));
  const overview = await read(hub, "figures", { since: at - 100, until: at + 100 }, who);
  assert.deepEqual(overview.figures.map(f => f.name), ["progress","accepted","flow","first","cost.task","allowance","agents","faults"]);
  await assert.rejects(read(hub, "figures", { names: "cost", zone: "other" }, who), { code: "right" });
});

test("S56: rebooking keeps unknowns and a dated schedule cannot be overwritten", () => {
  const { hub, store } = makeHub();
  const at = hub.now(), rates = { model: "luna", since: at, input: 1, read: 0, write: 0, output: 0 };
  book(hub, { name: "s" }, [{ at, model: rates.model, input: 2, read: 0, write: 0, output: 0, n: 4 }]);
  setPrice(hub, rates);
  assert.throws(() => setPrice(hub, { ...rates, input: 2 }), { code: "clash" });
  assert.equal(store.value("SELECT nano FROM usage"), 2000);
  closeMonth(hub, { month: "2026-12" });
  const backdated = { ...rates, model: "another", since: Date.UTC(2026, 10, 15) };
  const saved = setPrice(hub, backdated);
  assert.equal(saved.since, Date.UTC(2027, 0, 1));
  assert.equal(priceOf(store, backdated.model, Date.UTC(2026, 11, 15)), null);
  assert.equal(priceOf(store, backdated.model, at).input, 1000n);
  assert.throws(() => setPrice(hub, { ...backdated, input: 2 }), { code: "clash" });
  store.close();
});

test("S1: a global administrator can read all four fleet figures without a source identifier", async t => {
  const hub = kernel(t);
  t.after(() => closeWindows(hub));
  hub.setTo("collect", true);
  hub.tables.person.add({ id: "admin", state: "open", salt: "salt", at: 1 });
  hub.tables.granted.add({ person: "admin", zone: "*", level: 5, at: 1, by: "user" });
  const who = { name: "admin", person: "admin", trust: "member" };
  const day = Math.floor(hub.now()/DAY)-1;
  for (let i=0; i<5; i++) hub.store.run("INSERT INTO figure VALUES(?,?, 'reported',1,'1.0.0','mac',2)", day,"sample-source-"+i);
  const result = await read(hub, "figures", { names: "fleet.*" }, who);
  assert.equal(result.figures[0].value, 5);
  assert.doesNotMatch(JSON.stringify(result), /sample-source/);
  assert.equal(through(hub,who).store.value("SELECT count(*) FROM figure"), 0);
  assert.deepEqual(result.figures.map(f => f.name), ["fleet.installs", "fleet.use", "fleet.faults", "fleet.quality"]);
});

test("S5-01 priceOf, setPrice rebooking and listPrices match model names case-insensitively", t => {
  const hub = kernel(t), { store } = hub;
  const d1 = Date.UTC(2026, 11, 1, 0, 0);
  hub.tables.harness.put({ id: "play", use: 1, version: "1", state: "good", good: { version: "1" },
    accounts: ["play"], models: [{ id: "play" }, { id: "play-review" }] });
  book(hub, { name: "trial-1", zone: "core" }, [
    { id: "c1", at: d1 + 1000, zone: "core", model: "Play", input: 1_000_000, read: 0, write: 0, output: 0, cost: null, source: "none" }
  ]);
  assert.equal(listPrices(hub, {}, { owner: true }).rows.filter(r => !r.known).map(r => r.model).includes("play"), true);
  const res = setPrice(hub, { model: "play", input: "1.0", read: "0.1", write: "1.0", output: "2.0", since: d1 });
  assert.equal(res.turns, 1);
  assert.equal(store.value("SELECT unpriced FROM usage WHERE model='Play'"), 0);
  assert.equal(priceOf(store, "Play", d1 + 1000).input, 1000n);
  assert.equal(listPrices(hub, {}, { owner: true }).rows.filter(r => !r.known).length, 0);
  assert.throws(() => setPrice(hub, { model: "Play", input: "2.0", read: "0", write: "0", output: "2.0", since: d1 }), { code: "clash" });
});

test("Day-6: price set keeps usage, session, folded hours and closed report aligned, prices open months after close, and bounds usage --hours", async t => {
  let now = Date.UTC(2026, 11, 31, 14, 30);
  const hub = kernel(t);
  hub.now = () => now;
  await hub.start();
  const { store } = hub;
  openZone(hub, "harbour");
  hub.tables.session.add({ name: "s1", zone: "harbour", role: "build", model: "play", harness: "play", state: "idle", since: now, origin: "hub", hub: "here", machine: "here" });
  for (let i = 0; i < 6; i++) {
    book(hub, hub.tables.session.get("s1"), [{ id: "d" + i, at: now + i * 1000, zone: "harbour", model: "play", input: 10, read: 0, write: 0, output: 6, cost: null, source: "none" }]);
  }
  const decHour = utcHour(now);
  foldHour(store, BUILTIN_BOOKS.turns, decHour);
  now = Date.UTC(2027, 0, 1, 16, 30);
  book(hub, hub.tables.session.get("s1"), [
    { id: "j0", at: now, zone: "harbour", model: "play", input: 10, read: 0, write: 0, output: 6, cost: null, source: "none" },
    { id: "r0", at: Date.UTC(2026, 11, 31, 14, 35), zone: "harbour", model: "play-review", input: 10, read: 0, write: 0, output: 6, cost: null, source: "none" },
    { id: "r1", at: now + 1000, zone: "harbour", model: "play-review", input: 10, read: 0, write: 0, output: 6, cost: null, source: "none" }
  ]);
  // Also verify a stripped linear-rate unclosed hour updates SQLite usage when rebooked.
  const novHour = Date.UTC(2026, 10, 15, 10, 0);
  book(hub, hub.tables.session.get("s1"), [{ id: "n0", at: novHour + 500, zone: "harbour", model: "play", input: 10, read: 0, write: 0, output: 6, cost: null, source: "none" }]);
  store.run("UPDATE usage SET samples=NULL WHERE hour=?", novHour);

  const res = await hub.do("price.set", { words: ["play"], options: { input: "10", read: "1", write: "5", output: "30", since: "2026-11-01" } });
  assert.equal(res.turns, 8);
  assert.equal(res.is, "0.002240000");
  assert.equal(store.value("SELECT CAST(sum(nano) AS TEXT) FROM usage WHERE model='play'"), "2240000");
  assert.equal(store.value("SELECT unpriced FROM usage WHERE hour=?", novHour), 0);
  const sess = store.get("SELECT cost, unpriced FROM session WHERE name='s1'");
  assert.equal(Math.round(sess.cost * 1e9), 2240000);
  assert.equal(sess.unpriced, 2); // only the 2 unpriced play-review turns remain
  // Folded December hour agrees immediately after price.set without waiting for background drain.
  const decCostLine = canonicalHour(store, "turns", decHour).find(r => r.name === "cost");
  assert.equal(String(decCostLine.sum), "1680000");
  const allUsage = usage(hub, { by: "model" }, { owner: true });
  assert.match(usageWords(allUsage, "en"), /\$0\.00224/);

  // Close December 2026: report agrees with December usage (6 play priced + 1 play-review unpriced = 7 turns, $0.00168).
  closeMonth(hub, { month: "2026-12", tz: "UTC", now });
  const decRep = JSON.parse(store.value("SELECT body FROM stats_report WHERE month='2026-12' AND audience='shared'"));
  assert.deepEqual([decRep.totals.turns, decRep.totals.unpriced, decRep.totals.cost], [7, 1, "0.001680000"]);

  // Pricing play-review starting inside closed December leaves December untouched and prices open January.
  const rev = await hub.do("price.set", { words: ["play-review"], options: { input: "10", read: "1", write: "5", output: "30", since: "2026-12-01" } });
  assert.equal(rev.since, Date.UTC(2027, 0, 1));
  assert.equal(rev.turns, 1);
  assert.equal(rev.is, "0.000280000");
  assert.match(rev.say, /December is closed and was not changed.*2027-01-01/);
  assert.equal(store.value("SELECT unpriced FROM usage WHERE model='play-review' AND hour=?", Date.UTC(2026, 11, 31, 14)), 1);
  assert.equal(store.value("SELECT unpriced FROM usage WHERE model='play-review' AND hour=?", Date.UTC(2027, 0, 1, 16)), 0);
  assert.equal(listPrices(hub, { model: "play-review" }, { owner: true }).rows.some(r => r.known && r.since === Date.UTC(2027, 0, 1)), true);

  // --hours bounds the upper edge at hub.now() so future buckets after clock changes are excluded.
  now = Date.UTC(2026, 11, 31, 14, 45);
  const recent = usage(hub, { hours: 1, by: "zone" }, { owner: true });
  assert.equal(recent.total.turns, 7); // only Dec 31 14:00Z rows, excluding Jan 1 16:00Z future buckets
});
