import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { read as markRead } from "../core/origin.mjs";
import { applyMode } from "../core/keep.mjs";
import { atomic, read, row } from "../core/access.mjs";
import { attach } from "../core/guard.mjs";
import { builtIn } from "../core/guard-rules.mjs";
import { access, atTerminal, closeWindows, local, may, personCaller, through } from "../core/rights.mjs";

const reader = { name: "member", person: "member", trust: "member", end: "member.page" };
const look = (fn, args, run) => ({ ...fn, args, run, say: "show one article", eg: ["swarm article show A"] });
const article = {
  name: "articles", needs: [], events: {},
  sql: "CREATE TABLE article(id TEXT PRIMARY KEY, zone TEXT, body TEXT)",
  tables: { article: { sees: "zone" } },
  handles: { article: {
    find: (w, word) => w.tables.article.get(word.toUpperCase()), id: row => row.id, place: row => row.zone
  } },
  rows: { article: (w, id) => w.tables.article.get(id) },
  reads: {
    article: look({ right: "see", command: "article.show" }, "<id:article>", (w, { id }) => w.tables.article.get(id)),
    privateArticles: look({ right: "admin", command: "article.private" }, "", w => w.tables.article.count())
  },
  verbs: {
    "article.edit": look({ right: "work", also: { copy: "work" } }, "<id:article> <body:text> --copy:article,",
      (h, { id, body, copy = [] }, who) => {
        for (const key of [id, ...copy]) h.tables.article.set(key, { body });
        return { id, body, ...(who.stdin != null && { stdin: who.stdin }), checked: who.checked.body.action };
      }),
    "article.purge": look({ right: "admin" }, "", () => "purged"),
    "article.end": look({ right: "admin", final: true }, "<id:article>", () => "ended")
  }
};

function setup(t) {
  const h = kernel(t);
  h.use(article);
  h.tables.person.add({ id: reader.name, salt: "salt", at: 1 });
  h.tables.device.add({ id: reader.end, kind: "page", person: reader.name, state: "open", at: 1, pin: "page" });
  for (const [id, zone, level] of [["A", "docs", 3], ["B", "news", 1], ["C", "lab", 0]]) {
    h.tables.zone.add({ id: zone, title: zone, opened: 1 });
    h.tables.article.add({ id, zone, body: zone });
    if (level) h.tables.granted.add({ person: reader.name, zone, level, at: 1, by: "user" });
  }
  const stop = attach(h, { active: () => builtIn, signals() {}, plan() {} });
  t.after(() => { stop(); closeWindows(h); });
  return h;
}

test("J4 call planning rejects local preparation and external actions before any transaction", async t => {
  const h = setup(t);
  const { table } = await import("../core/table.mjs");
  const { plan } = await import("../core/calls.mjs");
  const name = "article.edit", command = h.verbs.get(name);
  for (const key of ["near", "far", "validate"]) {
    command[key] = () => assert.fail("a preparation callback ran during preflight");
    const { functions } = table(h, { visible: fn => fn.name === name });
    assert.throws(() => plan(functions, { key, calls: [{ do: name, args: { id: "A", body: "text" } }], together: true }), { code: "usage" });
    assert.throws(() => atomic(h, name, { args: { id: "A", body: "text" } }, local), { status: 400 });
    delete command[key];
  }
  assert.equal(h.tables.article.get("A").body, "docs");
});

test("M1 asynchronous validation is local to the executing hub and rechecks access before mutation", async t => {
  const h = setup(t);
  const resume = Promise.withResolvers();
  let calls = 0;
  h.use({ name: "checking", needs: ["articles"], verbs: {
    "article.check": { ...look({ right: "work" }, "<id:article>", (hub, { id }, _caller, verified) => {
      hub.tables.article.set(id, { body: verified });
      return verified;
    }), validate: async () => { calls++; return resume.promise; } },
  } });
  const args = { args: { id: "A" }, verified: "untrusted" };
  const waiting = h.do("article.check", args, reader);
  await Promise.resolve();
  h.store.run("DELETE FROM granted WHERE person=? AND zone='docs'", reader.name);
  resume.resolve("verified");
  await assert.rejects(waiting, { status: 403 });
  assert.equal(h.tables.article.get("A").body, "docs");
  assert.equal(await h.do("article.check", args, local), "verified");
  assert.equal(calls, 2);
  assert.throws(() => atomic(h, "article.check", args, local), { status: 400 });
});

test("M1 hidden and missing IDs have the same result for reads, rows and repeated handles", t => {
  const h = setup(t);
  assert.equal(read(h, "article", { id: "a" }, reader).id, "A");
  assert.equal(row(h, "article/C", reader), undefined);
  assert.equal(row(h, "article/D", reader), undefined);
  const missing = { status: 404, message: "there is no article C" };
  assert.throws(() => read(h, "article", { id: "C" }, reader), missing);
  assert.throws(() => read(h, "privateArticles", {}, reader), { status: 404 });
  const update = copy => h.tx(() => atomic(h, "article.edit", { args: { id: "a", body: "edited", copy } }, reader));
  assert.throws(() => update(["a", "b"]), { status: 403 });
  assert.throws(() => update(["a", "C"]), missing);
  h.store.run("DELETE FROM article WHERE id='C'");
  assert.throws(() => read(h, "article", { id: "C" }, reader), missing);
  assert.throws(() => update(["a", "C"]), missing);
  assert.equal(h.tables.article.get("A").body, "docs");
});

test("M3 text and stdin pass through the guard once before committing; a refusal writes nothing", t => {
  const h = setup(t);
  const edit = (body, stdin) => h.tx(() => atomic(h, "article.edit", { args: { id: "a", body }, stdin }, reader));
  assert.throws(() => edit("changed", " "), { status: 422 });
  assert.equal(h.tables.article.get("A").body, "docs");
  const result = edit("first\r\nsecond", "page\r\ntext");
  assert.deepEqual(result, { id: "A", body: "first\nsecond", stdin: "page\ntext", checked: "pass" });
  assert.equal(h.tables.article.get("A").body, result.body);
});

test("M1.4 a delegated preview covers only zones the viewer administers", t => {
  const h = setup(t);
  h.store.run("UPDATE granted SET level=5 WHERE person='member' AND zone='docs'");
  const preview = access(h, { ...reader, as: "user" });
  assert.deepEqual([...preview.reach], [["docs", 5]]);
  assert.equal(may(h, reader, "see", "news"), true);
  assert.throws(() => atomic(h, "article.purge", {}, { ...reader, zone: "docs" }), { status: 403 });
  assert.equal(atomic(h, "article.purge", {}, local), "purged");
});

test("M2.3 replay keeps the device boundary and rechecks revocation", t => {
  const h = setup(t);
  h.tables.device.add({ id: "phone", person: "user", kind: "page", state: "open", at: 1, pin: "p" });
  h.tables.zone.set("lab", { isolated: 1 });
  const page = personCaller(h, "user", "phone");
  assert.equal(may(h, page, "see", "lab"), false);
  assert.equal(atTerminal(page), false);
  assert.equal(atTerminal({ ...local, person: "other" }), false);
  assert.equal(atTerminal(local), true);
  assert.equal(atTerminal(personCaller(h, "user")), false);
  assert.equal(personCaller(h, "user").proof, null);
  h.tables.device.set("phone", { state: "cut" });
  assert.throws(() => personCaller(h, "user", "phone"), { status: 403 });
});

test("M7.1 rest, skipped and read-only gates cover atomic and single writes with the same rights", async t => {
  const h = setup(t);
  const request = { args: { id: "A", body: "changed" } };
  const as = actor => atomic(h, "article.edit", request, actor);
  applyMode(h, { mode: "rest" });
  assert.throws(() => as({ ...reader, role: "admin" }), { code: "state" });
  assert.equal(h.tables.article.get("A").body, "docs");
  h.tables.granted.add({ person: reader.name, zone: "*", level: 5, by: "user", at: 1 });
  assert.equal((await h.do("article.edit", request, { ...reader, role: "member" })).body, "changed");
  h.skipped.add("article.edit");
  assert.throws(() => as(local), /skipped/);
  await assert.rejects(h.do("article.edit", request, local), /skipped/);
  h.readOnly = true;
  assert.throws(() => as(local), /read-only/);
});

test("M2 only entrance proof counts; rate exhaustion precedes lookup", async t => {
  const h = setup(t);
  const end = who => h.tx(() => atomic(h, "article.end", { args: { id: "A" }, proof: "terminal" }, who));
  assert.throws(() => end({ ...local, proof: null }), { status: 403 });
  assert.throws(() => end(local), { status: 400 });
  assert.equal(await h.do("article.end", { args: { id: "A" } }, local), "ended");
  h.clock.steady = () => 0;
  h.setTo("callRate", 1);
  for (let i = 0; i < 5; i++) read(h, "article", { id: "a" }, reader);
  assert.throws(() => read(h, "doesNotExist", {}, reader), { status: 429 });
  h.now = () => 1_000_000;
  assert.throws(() => read(h, "article", { id: "a" }, reader), { status: 429 });
  h.clock.steady = () => 1000;
  assert.equal(read(h, "article", { id: "a" }, reader).body, "docs");
});

test("M1 retained reads recheck their own declared right; schema-like text is just text", t => {
  const h = setup(t), view = through(h, reader);
  assert.throws(() => view.read("privateArticles"), { status: 404 });
  assert.equal(view.store.value("SELECT 'main.js'"), "main.js");
  assert.equal(view.store.value("SELECT 'it''s temp.file'"), "it's temp.file");
  for (const q of ["SELECT count(*) FROM 'main'.article", "SELECT * FROM main /* scope */ . article"])
    assert.throws(() => view.store.all(q), /schema/);
  h.setTo("callRate", 13);
  assert.equal(view.setting("callRate"), 13);
  assert.equal(may(h, { ...local, trust: "outside" }, "own"), false);
});

test("M1 own defaults to the installation even when its row has no named person", t => {
  const h = setup(t);
  h.use({ name: "boxes", needs: [], events: {}, sql: "CREATE TABLE box(id TEXT PRIMARY KEY,person TEXT)", tables: { box: { sees: "1" } },
    handles: { box: { find: (w, id) => w.tables.box.get(id), id: r => r.id } },
    reads: { boxes: { right: "own", command: "box.list", say: "show boxes", eg: ["swarm box list"], run: () => "private" } },
    verbs: { "box.edit": { right: "own", args: "<id:box>", say: "edit a box", eg: ["swarm box edit ours"], run: () => "edited" } } });
  h.tables.box.add({ id: "ours", person: null });
  h.tables.box.add({ id: "mine", person: reader.person });
  const edit = (who, id) => h.tx(() => atomic(h, "box.edit", { args: { id } }, who));
  for (const who of [reader, { ...local, trust: "outside" }]) {
    assert.throws(() => read(h, "boxes", {}, who), { status: 403 });
    assert.throws(() => edit(who, "ours"), { status: 403 });
  }
  assert.equal(edit(reader, "mine"), "edited");
  assert.equal(edit(local, "ours"), "edited");
});

test("M2 a retained window and ordinary reads draw on the same device bucket", t => {
  const h = setup(t);
  h.clock.steady = () => 0;
  h.setTo("callRate", 1);
  const w = through(h, reader);
  for (let i = 0; i < 5; i++) w.read("article", { id: "a" });
  assert.throws(() => read(h, "article", { id: "a" }, reader), { status: 429 });
});

test("R3 a retry rechecks handles and current rights before retrieving an old answer", async t => {
  const h = setup(t);
  const given = { args: { id: "a", body: "edition one" }, key: "edition" };
  const first = await h.do("article.edit", given, reader);
  h.tables.article.set("A", { body: "edition two" });
  assert.deepEqual(await h.do("article.edit", given, reader), first);
  assert.equal(h.tables.article.get("A").body, "edition two");
  await assert.rejects(h.do("article.edit", { ...given, args: { ...given.args, body: "changed" } }, reader), { code: "again" });
  h.store.run("UPDATE granted SET level=1 WHERE zone='docs'");
  await assert.rejects(h.do("article.edit", given, reader), { status: 404 });
  assert.throws(() => h.read("privateArticles", {}, reader), { status: 404 });
  assert.equal(h.read("article", { id: "a" }, reader).body, "edition two");
  assert.equal(h.row("article/C", reader), undefined);
});

test("R3 an agent missing human proof cannot learn which target exists", async t => {
  const h = setup(t);
  h.tables.session.add({ name: "writer", role: "build", zone: "docs", state: "idle", since: 1 });
  h.tables.post.add({ session: "writer", zone: "docs", role: "build", state: "held", since: 1 });
  for (const id of ["A", "absent"])
    await assert.rejects(h.do("article.end", { args: { id }, proof: "terminal" }, { ...local, name: "writer" }),
      { status: 403, code: "person", error: "person", message: "only a person does this" });
});

test("M3 a batch holds the original guard answer for a separate record and never runs the line", t => {
  const h = setup(t);
  const stop = attach(h, { active: () => builtIn, signals: () => "previous", plan() {} });
  t.after(stop);
  assert.throws(() => h.tx(() => atomic(h, "article.edit", { args: { id: "a", body: "review copy" } }, reader)), error => {
    assert.equal(error.held.answer.action, "hold");
    assert.equal(error.held.details.zone, "docs");
    assert.doesNotMatch(JSON.stringify(error), /review copy/);
    return true;
  });
  assert.equal(h.tables.article.get("A").body, "docs");
});

test("R3 revocation during preparation prevents all business effects", async t => {
  const h = setup(t), ready = Promise.withResolvers(), started = Promise.withResolvers();
  h.verbs.get("article.edit").near = async (_h, args) => { started.resolve(); await ready.promise; return args; };
  const edit = h.do("article.edit", { args: { id: "a", body: "replaced" } }, reader);
  await started.promise;
  h.tables.device.set(reader.end, { state: "cut" });
  ready.resolve();
  await assert.rejects(edit, { status: 403 });
  assert.equal(h.tables.article.get("A").body, "docs");
});

test("R3 a local pre-start call and a batch bind the live intent before running, without relying on a key", async t => {
  const h = setup(t), fn = h.verbs.get("article.edit");
  fn.bind = (h, args) => h.tables.article.get(args.id).body;
  fn.run = (_h, _args, caller) => caller.intent;
  const given = { args: { id: "a", body: "new" } };
  assert.equal(await h.do("article.edit", given, reader), "docs");
  h.tables.article.set("A", { body: "current revision" });
  assert.equal(h.tx(() => atomic(h, "article.edit", given, reader)), "current revision");
  assert.throws(() => h.tx(() => atomic(h, "program.add", { args: {} }, { ...local, trust: "outside" })), { status: 404 });
});

test("R3 only the terminal owner supplies private input and no answer or digest records the input", async t => {
  const h = setup(t);
  h.use({ name: "settings", needs: [], events: {}, verbs: {
    "settings.enter": { right: "own", secret: true, say: "Store a setting", eg: ["swarm settings enter"],
      run(_hub, _args, caller) {
        assert.ok(caller.secret === "test-only-input");
        assert.ok(!JSON.stringify(caller).includes("test-only-input"));
        return { stored: true };
      } }
  } });
  const given = { key: "setting", secret: "test-only-input" };
  await assert.rejects(h.do("settings.enter", {}, local), { status: 400 });
  await assert.rejects(h.do("settings.enter", given, { ...local, proof: "device" }), { status: 403 });
  assert.deepEqual(await h.do("settings.enter", given, local), { stored: true });
  assert.ok(!JSON.stringify(h.store.all("SELECT * FROM answer")).includes(given.secret));
  await assert.rejects(h.do("article.edit", given, local), { status: 403 });
});

test("M2 one board request pays for its nested reads and rows, not each task dependency", t => {
  const h = setup(t);
  h.now = h.clock.steady = () => 1000;
  h.tables.device.add({ id: "user.page", kind: "page", person: "user", pin: "fixture", state: "open", at: 1 });
  const page = { ...local, proof: "device", end: "user.page" };
  for (let i = 1; i <= 60; i++) {
    h.tables.task.add({ id: "r" + i, number: i, zone: "docs", title: "item " + i, kind: "build", state: "ready", created: 1, changed: 1 });
    if (i > 2) for (const n of [i - 1, i - 2]) h.store.run("INSERT INTO edge(task,needs) VALUES(?,?)", "r" + i, "r" + n);
  }
  for (let i = 0; i < 10; i++) assert.ok(h.read("boot", {}, page).tasks.length > 0);
  assert.equal(h.live.calls.get("end/user.page").left, 90);
});

test("R3 creating a helper cannot revoke an otherwise valid reply to its parent", async t => {
  const h = setup(t), parent = { ...local, name: "parent", role: "build", proof: null, zone: "docs" };
  h.tables.session.add({ name: parent.name, role: parent.role, state: "working", zone: "docs", since: 1 });
  h.tables.post.add({ session: parent.name, zone: "docs", role: "build", state: "held", since: 1 });
  const edit = h.verbs.get("article.edit");
  edit.run = h => {
    h.tables.session.add({ name: "helper", role: "reader", parent: parent.name, zone: "docs", state: "starting", since: 2 });
    return { name: "helper" };
  };
  assert.deepEqual(await h.do("article.edit", { args: { id: "a", body: "note" } }, parent), { name: "helper" });
});

test("R3 an asynchronous external action must obtain guard approval before it starts", async t => {
  const h = kernel(t);
  h.tables.zone.add({ id: "docs", title: "Documents", opened: 1 });
  h.tables.session.add({ name: "bot", role: "build", zone: "docs", state: "working", since: 1 });
  h.tables.post.add({ session: "bot", zone: "docs", role: "build", state: "held", since: 1 });
  const bot = { name: "bot", person: "user", role: "build", zone: "docs", trust: "own" };
  let started = false;
  h.use({ name: "outgoing", verbs: {
    "outgoing.send": { right: "work", place: "docs", waits: true, far: true, args: "", say: "send an article",
      eg: ["swarm outgoing send"], async run() { started = true; } }
  } });
  markRead(h, bot, { via: "web:source.example/article", origin: 0, zone: "docs" });
  const result = await h.do("outgoing.send", { args: {}, key: "send-once" }, bot);
  assert.equal(started, false);
  assert.equal(result.state, "held");
  await h.do("guard.pass", { args: { id: "G" + result.case, why: "checked", one: true } });
  await h.do("outgoing.send", { args: {}, key: "send-once" }, bot);
  assert.equal(h.tables.hold.get(result.case).state, "used");
  started = false;
  assert.equal((await h.do("outgoing.send", { args: {}, key: "again" }, bot)).state, "held");
  assert.equal(started, false);
});

test("R3 a null-place handle checks rights on the whole board rather than skipping authorization", async t => {
  const h = kernel(t);
  await h.do("zone.open", { words: ["sandbox", "Sandbox"] });
  h.tables.person.add({ id: "alice", title: "Alice", state: "open", salt: "a", at: h.now() });
  h.tables.granted.add({ person: "alice", zone: "*", level: 1, by: "user", at: h.now() });
  h.tables.granted.add({ person: "alice", zone: "sandbox", level: 4, by: "user", at: h.now() });
  const alice = { name: "alice", person: "alice", role: "member", trust: "member", proof: "device" };
  const tid = h.tables.trouble.add({ zone: null, scope: "global", class: "provider", code: "rate.limit",
    state: "open", title: "Global trouble", first: h.now(), last: h.now(), count: 1, hub: "here", person: "alice" });
  await assert.rejects(h.do("trouble.close", { args: { id: String(tid), why: "dismiss" } }, alice), { status: 403 });
  assert.equal(h.tables.trouble.get(tid).state, "open");
});
