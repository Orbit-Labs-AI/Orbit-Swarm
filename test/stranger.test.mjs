import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { closeWindows, local, through } from "../core/rights.mjs";
import { resolveScope } from "../modules/stats/rights.mjs";

const reader = { person: "stranger", name: "stranger", trust: "member" };
const hidden = "undisclosedquarry";
const stringify = value => JSON.stringify(value, (_, item) => typeof item === "bigint" ? String(item) : item) ?? "";

function setup(t) {
  const h = kernel(t);
  t.after(() => closeWindows(h));
  h.tables.person.add({ id: reader.name, salt: "not for a read", at: 1 });
  for (const [zone, isolated, number, title] of [["docs", 0, 3, "pencil"], ["vault", 1, 7, hidden]]) {
    h.tables.zone.add({ id: zone, title, isolated, opened: 1 });
    h.tables.task.add({ id: "T" + number, number, zone, kind: "build", title, state: "ready", created: 1, changed: 1 });
    h.tables.session.add({ name: "worker" + number, role: "build", zone, title, state: "idle", since: 1 });
    h.tables.message.add({ id: number, kind: "note", at: 1, zone, text: title, sender: "user", to: [] });
  }
  h.tables.granted.add({ person: reader.name, zone: "docs", level: 1, by: "user", at: 1 });
  return h;
}

async function answer(w, name, args) {
  try { return stringify(await w.read(name, args)); }
  catch (error) {
    if (error instanceof TypeError || error instanceof ReferenceError || error.errcode) throw error;
    return stringify([error.status, error.code, error.message]);
  }
}

test("M1.2 adding a private row to every scoped table changes no stranger's projection", t => {
  const h = setup(t), w = through(h, reader);
  const scope = { zone: "vault", person: "other", task: "T7", session: "worker7" };
  const tables = h.store.all(`SELECT DISTINCT s.name FROM sqlite_schema s, pragma_table_info(s.name) c
    WHERE s.type='table' AND c.name IN ('zone','person','task','session') ORDER BY s.name`);
  const counts = () => Object.fromEntries(tables.map(({ name }) => [name, w.store.value('SELECT count(*) FROM "' + name + '"')]));
  const before = counts();
  for (const { name } of tables) {
    const info = h.store.tableInfo(name);
    if (info.some(c => c.name === "zone") && h.store.value('SELECT 1 FROM "' + name + '" WHERE zone=?', scope.zone)) {
      assert.equal(w.store.value('SELECT 1 FROM "' + name + '" WHERE zone=?', scope.zone), undefined, name);
      continue;
    }
    const row = name === "task_point" ? { ...scope, at: 1, kind: "build", era: hidden } : scope;
    const columns = info.filter(c => Object.hasOwn(row, c.name) || c.pk ||
      c.notnull && c.dflt_value == null || name === "device" && c.name === "pin");
    const values = columns.map(c => {
      if (Object.hasOwn(row, c.name)) return row[c.name];
      if (name === "node_line" && c.name === "id" || c.name === "level") return 1;
      if (c.name === "zones") return '["vault"]';
      if (h.tables[name]?.json.has(c.name)) return "[]";
      return c.type === "INTEGER" ? 91 : hidden + name;
    });
    const keys = columns.map(c => '"' + c.name + '"').join(",");
    h.store.run('INSERT INTO "' + name + '" (' + keys + ') VALUES(' + values.map(() => "?") + ')', ...values);
  }
  assert.deepEqual(counts(), before);
});

test("M1.2 expired zone grants hide own mail, receipts, held notes and private trouble in a held window", async t => {
  const h = setup(t);
  let now = 1000;
  h.now = () => now;
  h.tables.granted.add({ person: reader.name, zone: "vault", level: 3, by: "user", at: now, until: 2000 });
  h.tables.message.set(7, { sender: reader.name });
  h.tables.message.add({ id: 8, zone: "vault", sender: "user", to: ["@stranger"], text: hidden, kind: "note", at: 1 });
  h.tables.receipt.add({ message: 8, reader: reader.name, via: "@stranger", at: 1 });
  h.tables.message.add({ id: 9, zone: "vault", sender: reader.name, to: ["@vault"], text: hidden, kind: "note", state: "held", at: 1 });
  h.tables.trouble.add({ id: 1, zone: "vault", person: reader.name, scope: "private:T7", class: "crash",
    code: "crashed", state: "human", what: hidden, first: 1, last: 1, count: 1, hub: "here" });
  const w = through(h, reader);
  assert.equal(w.tables.trouble.get(1).what, hidden);
  assert.equal(w.tables.message.get(7).text, hidden);
  now = 2000;
  for (const id of [7, 8, 9]) assert.equal(w.tables.message.get(id), undefined, "message " + id);
  assert.equal(w.tables.trouble.get(1), undefined);
  assert.doesNotMatch(await answer(w, "troubles", {}), /undisclosedquarry|vault/);
  assert.doesNotMatch(await answer(w, "inbox", {}), /undisclosedquarry|vault/);
});

test("M1 every registered read and table hides the other isolated zone", async t => {
  const h = setup(t), w = through(h, reader);
  h.tables.task.add({ id: "hidden-order", number: 8, zone: "vault", kind: "request", state: "ready", title: hidden, created: 1, changed: 1 });
  h.tables.translation.add({ text: hidden, en: hidden, zh: hidden });
  h.tables.notice.add({ id: 9, type: "question", form: "decide", state: "open", hub: "here", zone: "vault", to: ["user"],
    person: "user", by: "hub", cause: hidden, title: hidden, why: hidden, body: {}, at: 1, changed: 1 });
  h.tables.notice.add({ id: 10, type: "question", form: "decide", state: "open", hub: "here", zone: null, to: ["user"],
    person: "user", by: "hub", cause: "root", title: hidden, why: hidden, body: {}, at: 1, changed: 1 });
  const guest = { name: "guest", person: "guest", trust: "outside" };
  h.tables.granted.add({ person: guest.person, zone: "vault", level: 1, by: "user", at: 2 });
  assert.equal(through(h, guest).tables.notice.count(), 0);
  const broken = [];
  for (const [name, table] of Object.entries(w.tables)) {
    try {
      if (table.sees) assert.doesNotMatch(stringify(table.all("LIMIT 8")), new RegExp(hidden), name);
      else assert.equal(table.count(), 0, name);
    } catch (error) { broken.push([name, error.message]); }
  }
  for (const name of h.reads.keys()) {
    for (const args of [{}, { id: "T7", zone: "vault", q: "T7", agent: "worker7", task: "T7" }]) {
      try { assert.doesNotMatch(await answer(w, name, args), new RegExp(hidden), name); }
      catch (error) { broken.push([name, error.message, error.stack.split("\n").find(line => line.includes("/modules/"))]); }
    }
  }
  assert.deepEqual(broken, []);
  assert.equal(w.tables.task.get("T3").title, "pencil");
  assert.equal(w.tables.task.get("T7"), undefined);
  assert.equal(w.tables.message.get(7), undefined);
  const before = await answer(w, "task", { id: "T7" });
  h.store.run("DELETE FROM task WHERE id='T7'");
  assert.equal(await answer(w, "task", { id: "T7" }), before);
});

test("M1 full-text search grants and revokes visibility without keeping an old window", async t => {
  const h = setup(t), w = through(h, reader);
  h.modules.search.start(h);
  h.tx(() => { for (const task of h.tables.task.all()) h.touch("task/" + task.id); });
  const hits = async q => (await w.read("search", { q })).map(row => row.ref);
  assert.deepEqual(await hits("pencil"), ["task/T3"]);
  assert.deepEqual(await hits(hidden), []);
  h.tables.granted.add({ person: reader.name, zone: "vault", level: 1, by: "user", at: 2 });
  assert.deepEqual(await hits(hidden), ["task/T7"]);
  h.store.run("DELETE FROM granted WHERE zone='vault'");
  assert.deepEqual(await hits(hidden), []);
});

test("M1 every registered verb rejects a stranger with no grants before interpreting a target", async t => {
  const h = setup(t), guest = { name: "guest", person: "guest", trust: "outside", proof: null };
  const before = h.store.generation;
  for (const name of h.verbs.keys()) {
    await assert.rejects(h.do(name, { args: { id: "T7", zone: "vault" } }, guest),
      error => [403, 404].includes(error.status) && !error.message.includes(hidden), name);
  }
  assert.equal(h.store.generation, before);
});

test("M1.4 preview exposes neither person's own identity, machine details or private mail", async t => {
  const h = setup(t), as = { ...local, as: reader.name };
  h.store.run("UPDATE granted SET level=3 WHERE person=?", reader.name);
  h.tables.resource.add({ id: "desk", kind: "machine", person: "user", node: "here",
    have: { cores: 8, jobs: 4 }, free: { cores: 8, jobs: 4 }, most: {}, has: [], state: "ready", seen: h.now() });
  await h.do("share.add", { args: { id: "desk", whom: "docs", most: "cores=2,jobs=1" } }, local);
  const machine = h.read("resources", {}, as).rows.find(r => r.id === "desk");
  assert.deepEqual(machine?.most, { cores: 2, jobs: 1 });
  assert.equal(machine.shares, undefined);
  assert.equal(h.read("resource", { id: "desk" }, as).day, undefined);
  assert.equal(resolveScope(h, as).canSeePerson("user", "docs"), false);
  await h.do("say", { args: { text: "for my eyes", zone: "docs", to: ["@user"] } }, local);
  assert.notEqual(h.read("me", {}, as).name, "user");
  assert.equal(h.read("inbox", {}, as).length, 0);
});

test("M1.4 authorized preview delegates may check reach without borrowing personal identity", async t => {
  const h = setup(t), as = { ...local, as: reader.name };
  h.store.run("UPDATE granted SET level=3 WHERE person=?", reader.name);
  for (const [name, args] of [["kit", { zone: "docs" }], ["talks", {}]]) {
    const result = await h.read(name, args, as);
    assert.doesNotMatch(stringify(result), new RegExp(hidden));
  }
});

test("M1.5 local logout and expiry invalidate held windows before a timer runs", t => {
  const h = setup(t);
  let now = 100;
  h.now = () => now;
  for (const page of ["expiry", "logout"]) {
    h.tables.local_page.add({ id: page, person: reader.person, issuer: reader, pin: page, until: now + 100 });
    const w = through(h, { ...reader, page, proof: "device" });
    assert.equal(w.tables.task.count(), 1);
    if (page === "expiry") now += 100;
    else h.tables.local_page.drop(page);
    assert.throws(() => w.tables.task.count(), { status: 403 });
  }
});

test("M1 a zone reader cannot see a root decision and a public guest sees no private notices", async t => {
  const h = setup(t);
  h.tables.granted.add({ person: "guest", zone: "docs", level: 1, by: "user", at: 1 });
  const ask = zone => h.modules.human.raise(h, { type: "question", zone, to: ["user"],
    title: hidden, why: hidden, options: [{ key: "a", label: "A", does: hidden }, { key: "b", label: "B", does: "other" }],
    recommend: "a", because: hidden, detail: hidden });
  const root = ask(null), guest = { name: "guest", person: "guest", trust: "outside" };
  for (const caller of [reader, guest]) {
    assert.equal(through(h, caller).tables.notice.get(root.id), undefined);
    assert.doesNotMatch(stringify(await h.read("notices", {}, caller)), new RegExp(hidden));
    assert.doesNotMatch(stringify(await h.read("boot", {}, caller)), new RegExp(hidden));
  }
  assert.equal(through(h, guest).tables.notice.get(ask("docs").id), undefined);
});

test("M1 prior authorship and delivery do not retain a revoked zone or revoke direct mail", t => {
  const h = setup(t), w = through(h, reader);
  for (const [id, sender, held, zone] of [[11, reader.name, 0, "docs"], [12, reader.name, 1, "docs"],
    [13, "user", 0, "docs"], [14, reader.name, 0, null]]) {
    h.tables.message.add({ id, at: 1, sender, held, zone, kind: "note", to: [], text: "restricted" });
    h.tables.receipt.add({ message: id, reader: reader.name });
    assert.ok(w.tables.message.get(id));
  }
  h.store.run("DELETE FROM granted WHERE person=?", reader.name);
  assert.deepEqual(w.tables.message.all().map(m => m.id), [14]);
});

test("P10 --machine accepts linked peer hubs for owner/admin while hiding peer and member devices from unauthorized callers", async t => {
  const { paired } = await import("./paired.mjs");
  const { read } = await import("../core/access.mjs");
  const { a, b, sync } = await paired(t);
  t.after(() => { closeWindows(a); closeWindows(b); });
  await a.do("zone.open", { words: ["core"], options: { home: "a" } });
  await sync(a, b);
  await a.live.helm.propose(() => a.tx(() => {
    a.tables.person.add({ id: "reader", title: "Reader", salt: "salt", at: a.now() });
    a.tables.granted.add({ person: "reader", zone: "core", level: 3, by: "user", at: a.now() });
    a.tables.device.add({ id: "reader.laptop", person: "reader", kind: "node", state: "open", pin: "a".repeat(64), at: a.now() });
  }));
  await sync(a, b);

  // Owner on hub a can filter by linked peer hub b even with zero rows on b; unknown machine still 404s.
  assert.deepEqual(read(a, "tasks", { machine: "b" }, local).rows, []);
  assert.deepEqual(read(a, "sessions", { machine: "b" }, local).rows, []);
  assert.throws(() => read(a, "tasks", { machine: "ghost" }, local), { status: 404 });

  // Peer hub b does not expose hub a's member device as a known machine.
  assert.throws(() => read(b, "tasks", { machine: "reader.laptop" }, local), { status: 404 });

  // Member granted only zone core (home a) sees machine a, but hidden peer b and ghost both 404 identically.
  const member = { name: "reader", person: "reader", trust: "member" };
  assert.deepEqual(read(a, "tasks", { machine: "a" }, member).rows, []);
  assert.throws(() => read(a, "tasks", { machine: "b" }, member), { status: 404 });
  assert.throws(() => read(a, "tasks", { machine: "ghost" }, member), { status: 404 });
});