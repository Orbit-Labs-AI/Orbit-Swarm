import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, postProjection } from "./kernel.mjs";
import { member } from "../modules/member.mjs";
import { access, may, need, zones, local, ticket, changed, onRevoke, through, closeWindows } from "../core/rights.mjs";

const alice = { person: "alice", name: "alice", trust: "member", end: "alice.laptop" };

const team = {
  name: "people", settings: { dispatch: { value: false }, sampling: { value: false } },
  sql: `CREATE TABLE zone(id TEXT PRIMARY KEY, parent TEXT, isolated INTEGER DEFAULT 0);
    CREATE TABLE session(name TEXT PRIMARY KEY, person TEXT, origin TEXT, state TEXT, before TEXT, after TEXT, ended INTEGER, root TEXT, since INTEGER);`,
  tables: { zone: { sees: "id IN (SELECT zone FROM reach)" }, session: { key: "name" } }
};

function grant(h, zone, level, person = "alice", until = null) {
  h.store.run("INSERT OR REPLACE INTO granted(person,zone,level,until,by,at) VALUES(?,?,?,?,'user',1)", person, zone, level, until);
}

function setup(t) {
  const h = kernel(t, ":memory:", [member, team, postProjection]);
  h.now = () => 10;
  for (const id of ["alice", "bob"]) h.tables.person.add({ id, at: 1, salt: id });
  h.tables.device.add({ id: alice.end, person: "alice", kind: "node", pin: "fixture", at: 1, state: "open" });
  for (const [id, parent, isolated] of [["docs"], ["api", "docs"], ["lab", "docs", 1], ["inside", "lab"], ["web"]])
    h.tables.zone.add({ id, parent, isolated });
  grant(h, "*", 2);
  grant(h, "docs", 5);
  return h;
}

test("M1 grants inherit up to the nearest isolated zone, including for global admins and guests", t => {
  const h = setup(t);
  assert.deepEqual(zones(h, alice), new Set(["docs", "api", "web"]));
  assert.equal(may(h, alice, "admin", { zone: "api" }), true);
  assert.throws(() => need(h, alice, "work", "web"), { status: 403 });
  assert.throws(() => need(h, alice, "see", "lab"), { status: 404 });
  grant(h, "*", 5);
  assert.equal(may(h, alice, "admin", "*"), true);
  assert.equal(may(h, alice, "see", "inside"), false);
  grant(h, "lab", 3, "alice", 13);
  assert.equal(may(h, alice, "work", "inside"), true);
  assert.equal(may(h, { ...alice, trust: "outside" }, "see", "inside"), false);
  assert.equal(may(h, { ...local, trust: "outside" }, "admin", "docs"), false);
  assert.equal(may(h, { ...local, trust: "outside" }, "lead", "docs"), true);
  assert.equal(may(h, local, "admin", "inside"), true);
  grant(h, "*", 5, "guest");
  grant(h, "lab", 5, "guest");
  const guest = { name: "guest", person: "guest", trust: "outside" };
  assert.equal(may(h, guest, "see", "docs"), true);
  assert.equal(may(h, guest, "say", "docs"), false);
  assert.equal(may(h, guest, "see", "inside"), false);
  assert.equal(may(h, guest, "own", "*"), false);
  h.now = () => 13;
  assert.equal(may(h, alice, "see", "inside"), false);
});

test("M1.5 a session has only the posts it holds and only inside their common boundary", t => {
  const h = setup(t), worker = { ...local, name: "worker", role: "lead" };
  h.tables.session.add({ name: "worker", person: "user" });
  h.tables.post.add({ session: "worker", state: "held", since: 1, zone: "docs", role: "reader" });
  h.tables.post.add({ session: "worker", state: "held", since: 1, zone: "web", role: "build", until: 12 });
  assert.equal(may(h, worker, "work", "web"), true);
  assert.equal(may(h, worker, "say", "api"), false);
  assert.equal(may(h, worker, "see", "inside"), false);
  assert.throws(() => need(h, worker, "admin", "docs"), /only a person/);
  h.now = () => 12;
  assert.equal(may(h, worker, "say", "web"), false);
  h.tables.post.add({ session: "worker", state: "held", since: 1, zone: "lab", role: "lead" });
  assert.deepEqual(zones(h, worker), new Set());
  h.store.run("DELETE FROM post WHERE zone != 'lab'");
  assert.deepEqual(zones(h, worker), new Set(["lab", "inside"]));
  h.store.run("DELETE FROM post");
  assert.deepEqual(zones(h, worker), new Set());
});

test("M1.5 delivery tickets expire before timers fire and fail closed on revocation", t => {
  const h = setup(t);
  grant(h, "docs", 5, "alice", 11);
  let resets = 0;
  const off = onRevoke(h, () => resets++);
  const current = ticket(h, alice);
  changed(h, new Set(["task"]));
  assert.ok(current());
  h.now = () => 11;
  assert.equal(current(), false);
  const next = ticket(h, alice);
  h.tables.device.set(alice.end, { state: "cut" });
  changed(h, new Set(["device"]));
  assert.equal(next(), false);
  assert.throws(() => access(h, alice), { status: 403 });
  assert.ok(resets > 0);
  off();
  const before = resets;
  changed(h, new Set(["person"]));
  assert.equal(resets, before);
});

test("M1 a window filters records and fields before counting and rejects all paths around views", t => {
  const h = setup(t);
  h.use({ name: "sample",
    sql: `CREATE TABLE draft(id TEXT PRIMARY KEY, zone TEXT, note TEXT, path TEXT, author TEXT);
      CREATE TABLE closed(id TEXT PRIMARY KEY);`,
    tables: { draft: { sees: "zone", hides: { note: "work", path: "never", author: "author IN (SELECT name FROM me)" } }, closed: {} } });
  for (const zone of ["lab", "docs", "web"]) h.tables.draft.add({ id: zone, zone, note: "detail", path: "private", author: "alice" });
  h.tables.closed.add({ id: "secret" });
  const w = through(h, alice);
  t.after(() => closeWindows(h));
  assert.equal(w.tables.closed.count(), 0);
  assert.deepEqual(w.tables.draft.keys, ["id"]);
  assert.ok(w.tables.draft.columns.includes("note"));
  assert.deepEqual(w.store.tableInfo("sqlite_schema"), []);
  assert.equal(w.tables.draft.count(), 2);
  assert.equal(w.tables.draft.get("lab"), undefined);
  assert.equal(w.tables.draft.get("web").note, null);
  assert.equal(w.tables.draft.get("docs").note, "detail");
  assert.equal(w.tables.draft.get("docs").path, null);
  assert.equal(w.tables.draft.get("docs").author, "alice");
  assert.equal(w.tables.person.get("alice").salt, null);
  assert.equal(w.tables.device.get(alice.end).pin, null);
  h.store.exec("CREATE TABLE late(id); INSERT INTO late VALUES(1)");
  for (const sql of ["SELECT * FROM main.draft", 'SELECT count(*) FROM "main" .draft', "SELECT * FROM temp.me",
    "SELECT * FROM late", "SELECT count(*) FROM late", "PRAGMA table_info(draft)", "DELETE FROM draft", "SELECT * FROM sqlite_schema"])
    assert.throws(() => w.store.all(sql), /authoriz|denied|prohibited|only|schema|cannot modify/i, sql);
  assert.throws(() => w.store.run("INSERT INTO me VALUES('user')"));
  assert.throws(() => w.store.exec("DROP TABLE draft"));
  assert.equal(h.tables.draft.count(), 3);
  grant(h, "lab", 1, "alice", 13);
  assert.equal(w.tables.draft.count(), 3);
  h.now = () => 13;
  assert.equal(w.tables.draft.count(), 2);
  h.store.run("DELETE FROM granted WHERE zone='docs'");
  assert.equal(w.tables.draft.get("docs").note, null);
  h.tables.device.set(alice.end, { state: "cut" });
  assert.throws(() => w.tables.draft.count(), { status: 403 });
});

test("M1.5 same reach does not share identity or global authority, even after eviction", t => {
  const h = setup(t), bob = { person: "bob", name: "bob", trust: "member" };
  grant(h, "*", 5);
  for (const zone of ["docs", "web"]) grant(h, zone, 5, "bob");
  const a = through(h, alice), b = through(h, bob);
  t.after(() => closeWindows(h));
  const identity = w => Object.values(w.store.get("SELECT name, admin_all FROM me,meta"));
  assert.deepEqual(identity(a), ["alice", 1]);
  assert.deepEqual(identity(b), ["bob", 0]);
  assert.deepEqual(identity(a), ["alice", 1]);
  for (let i = 0; i < 65; i++) {
    h.tables.zone.add({ id: "test" + i });
    assert.equal(a.tables.zone.count(), i + 4);
  }
  assert.deepEqual(identity(b), ["bob", 0]);
  assert.deepEqual(identity(a), ["alice", 1]);
  h.tables.person.set("bob", { state: "cut" });
  assert.throws(() => b.tables.zone.count(), { status: 403 });
});

test("M1.5 program authority belongs to a live session and only its named zones", t => {
  const h = setup(t);
  h.use({ name: "program", sql: "CREATE TABLE program(name TEXT PRIMARY KEY,zones TEXT,level INTEGER,until INTEGER,dropped INTEGER)",
    tables: { program: { key: "name", json: ["zones"] } } });
  h.tables.session.add({ name: "bot", person: "user", origin: "program" });
  h.tables.program.add({ name: "bot", zones: ["docs", "lab"], level: 5, until: 12 });
  const bot = { ...local, name: "bot" };
  assert.deepEqual(zones(h, bot), new Set(["docs"]));
  assert.equal(may(h, bot, "work", "docs"), true);
  assert.equal(may(h, bot, "lead", "docs"), false);
  assert.equal(may(h, bot, "own", "*"), false);
  h.now = () => 12;
  assert.throws(() => access(h, bot), { status: 403 });
});

test("M1 K7 only a visible digest or its parent permits a content read; pins do not", async t => {
  const h = setup(t);
  h.use({ name: "files", sql: "CREATE TABLE version(id TEXT PRIMARY KEY,zone TEXT,digest TEXT)",
    tables: { version: { sees: "zone", hides: { digest: "work" } } }, digests: ["version.digest"] });
  const digest = h.objects.now("inline data"), other = h.objects.now("held data", { holder: "upload/x" });
  h.tables.version.add({ id: "v", zone: "docs", digest });
  const w = through(h, alice);
  t.after(() => closeWindows(h));
  assert.equal(w.objects.inline(digest).toString(), "inline data");
  assert.equal(w.objects.info(other), undefined);
  await assert.rejects(w.objects.get(other), { code: "content.missing" });
  const pending = w.objects.get(digest);
  h.tables.version.set("v", { zone: "web" });
  await assert.rejects(pending, { code: "content.missing" });
  assert.throws(() => w.objects.inline(digest), { code: "content.missing" });
  const whole = await h.objects.put(Buffer.alloc(8 * 1024 * 1024 + 1, 7));
  const piece = h.objects.parts(whole)[1].digest;
  h.tables.version.set("v", { zone: "docs", digest: whole });
  assert.deepEqual(await w.objects.get(piece), Buffer.from([7]));
  h.tables.version.set("v", { zone: "lab" });
  assert.equal(w.objects.info(piece), undefined);
});

test("M1.4 preview intersects both windows, never borrows a private name, and blocks every write", async t => {
  const h = setup(t), as = { ...alice, as: "bob" };
  grant(h, "docs", 3, "bob", 12);
  grant(h, "lab", 5, "bob");
  const w = through(h, as);
  assert.deepEqual([...w.access.reach.keys()].sort(), ["api", "docs"]);
  assert.equal(w.access.reach.get("docs"), 3);
  assert.deepEqual(w.store.all("SELECT name FROM me"), []);
  assert.equal(w.tables.device.count(), 0);
  assert.equal(may(h, as, "own", { person: "alice" }), false);
  assert.equal(may(h, { ...local, as: "bob" }, "admin", "lab"), true);
  assert.equal(may(h, { ...local, as: "bob" }, "see", "web"), false);
  await assert.rejects(h.do("member.invite", { args: { name: "eve", zone: ["docs"] } }, { ...local, as: "bob" }), /read.only/);
  const current = ticket(h, as);
  h.now = () => 12;
  assert.equal(current(), false);
  assert.throws(() => w.tables.zone.count(), { status: 404 });
  assert.throws(() => through(h, { ...alice, trust: "outside", as: "bob" }), { status: 403 });
});
