import { kernel, person, acting } from "./kernel.mjs";
import { readFigures } from "../modules/stats/figures.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { read } from "../core/access.mjs";
import { local } from "../core/rights.mjs";
import { keep } from "../modules/context.mjs";
import { post } from "../modules/message.mjs";
import { addTask } from "../modules/task.mjs";

test("declared columns arrive with their defaults before their indexes, without changing existing rows", () => {
  const store = new Store(":memory:");
  store.exec("CREATE TABLE trial (id INTEGER PRIMARY KEY, old TEXT); INSERT INTO trial VALUES (1, 'keep')");
  const module = { name: "trial", sql: `CREATE TABLE IF NOT EXISTS trial (id INTEGER PRIMARY KEY, machine TEXT NOT NULL DEFAULT 'here', score REAL);
    CREATE INDEX IF NOT EXISTS by_machine ON trial(machine)` };
  const hub = new Hub(store).use(module);
  assert.deepEqual({ ...store.get("SELECT * FROM trial") }, { id: 1, old: "keep", machine: "here", score: null });
  store.run("UPDATE trial SET machine = 'mini'");
  hub.use(module);
  assert.equal(store.value("SELECT machine FROM trial"), "mini");
  store.close();
});

test("request, pack and kind narrow the same work before totals, pages and public projection", t => {
  const hub = kernel(t);
  hub.now = () => 30;
  for (const [id, zone, parent, pack, kind] of [
    ["one", "core", "story", "edits", "fix"], ["two", "core", "story", "later", "build"],
    ["other", "other", "unrelated", "edits", "fix"]
  ]) {
    addTask(hub, { id, zone, title: "Work " + id, parent, pack, kind }, "user");
    const writer = person(hub, "author-" + id, { task: id, zone });
    hub.tables.message.add({ sender: writer.name, to: ["user"], task: id, zone, text: "Done", kind: "note", at: 30 });
    keep(hub, { url: "https://example.org/" + id, task: id }, writer.name);
  }
  hub.store.run("UPDATE zone SET isolated = 1 WHERE id = 'other'");
  for (const [cluster, n] of [["story", 2], ["pack:core/edits", 1], ["kind:fix", 2], ["missing", 0]]) {
    for (const owner of [true, false]) {
      const expected = owner || cluster !== "kind:fix" ? n : 1, args = { cluster, from: 20, to: 40 };
      const { totals } = readFigures(hub, { names: "window", ...args }, { owner });
      assert.deepEqual([totals.opened, totals.messages, totals.sessions], [expected, expected, expected], cluster);
      for (const of of ["tasks", "messages", "files", "sessions"]) {
        const result = hub.read(of === "files" ? "artifacts" : of, { ...args, limit: 1 }, { owner });
        const rows = result.rows;
        assert.equal(rows.length, Math.min(expected, 1));
        if (expected === 1) assert.equal(rows[0].task ?? rows[0].id, "one", of);
        const counts = hub.read("pyramid", { ...args, of }, { owner });
        assert.equal(counts.reduce((sum, row) => sum + row.n, 0), expected, of);
      }
    }
  }
  assert.deepEqual(hub.read("messages", { cluster: "story", zone: "other" }).rows, []);
  assert.deepEqual(hub.read("tasks", { cluster: "pack:other/edits", outside: true }).rows, []);
});

test("a negative page size cannot disable the SQLite limit", t => {
  const h = kernel(t);
  for (const id of ["one", "two"]) {
    person(h, id);
    addTask(h, { id, title: id, zone: "core" }, "user");
  }
  assert.equal(h.read("log", { limit: -1 }).length, 1, "log");
  for (const read of ["tasks", "sessions", "messages", "artifacts"]) assert.throws(() => h.read(read, { limit: -1 }), { status: 400 });
});

test("pyramid counts the same zone, machine, time and kind, with one query per slice", t => {
  const hub = kernel(t);
  const writer = person(hub, "writer", { machine: "mini", state: "waiting", since: 20 });
  person(hub, "reader", { zone: "other", since: 20 });
  hub.now = () => 30;
  addTask(hub, { id: "job", title: "Check", owner: writer.name, zone: "core", state: "held", kind: "build" }, "user");
  post(hub, { from: writer, to: ["reader"], kind: "question", text: "What now?" });
  keep(hub, { url: "https://example.org", task: "job" }, writer.name);
  hub.emit("sample.fault", { ref: "task/job", zone: "core", text: "Stop", level: 2, class: "test" });
  const severe = hub.read("pyramid", { of: "log", level: 2 });
  assert.ok(severe.some(r => r.kind === "sample.fault"));
  assert.ok(!severe.some(r => r.kind === "message.sent"));
  const all = t.mock.method(hub.store, "all");
  for (const [of, kind, bad] of [["messages", "question", 1], ["sessions", "build", 1], ["files", "link", 0], ["log", "sample.fault", 1], ["tasks", "build", 1]]) {
    const query = { of, machine: "mini", zone: "core", kind, from: 15, to: 35 };
    const n = all.mock.callCount();
    const rows = hub.read("pyramid", query);
    assert.deepEqual(rows.map(r => ({ ...r })), [{ machine: "mini", zone: "core", kind, ...({ tasks: { state: "held" }, messages: { state: "open" } })[of], n: 1, bad }], of);
    assert.equal(all.mock.callCount(), n + 1);
    assert.deepEqual(hub.read("pyramid", { ...query, to: 20 }), []);
    assert.deepEqual(hub.read("pyramid", { ...query, machine: "here" }), []);
  }
  assert.throws(() => hub.read("pyramid", { of: "other" }), /one of/);
});

test("a pyramid counts what stands in one state, or everything that is not over", t => {
  const hub = kernel(t), sizes = args => hub.read("pyramid", args).map(r => r.state ?? r.n);
  for (const [id, state] of [["a", "ready"], ["b", "doing"], ["c", "done"], ["d", "dropped"]]) addTask(hub, { id, title: id, zone: "core", kind: "build", state }, "user");
  assert.deepEqual([undefined, "all", "open", "done", "done,doing"].map(state => sizes({ of: "tasks", state })), [["doing", "done", "dropped", "ready"], ["doing", "done", "dropped", "ready"], ["doing", "ready"], ["done"], ["doing", "done"]]);
  person(hub, "here"), person(hub, "gone", { state: "closed", ended: hub.now() });
  assert.deepEqual([sizes({ of: "sessions" }), sizes({ of: "sessions", state: "open" })], [[2], [1]]);
});

test("the common filters shape each list and CLI, and an isolated agent can never widen its view", async t => {
  const h = kernel(t);
  h.now = () => 100000;
  const { zone: zones } = h.tables;
  for (const [machine, zone] of [["mini", "code"], ["here", "code"], ["mini", "other"]]) {
    const name = zone + "-" + machine, writer = person(h, name, { zone, machine });
    addTask(h, { title: name, owner: name, zone }, "user");
    h.emit("session.opened", { ref: "session/" + name, zone, by: "user", data: { role: "build" } });
    post(h, { from: writer, to: ["user"], text: name });
    keep(h, { url: "https://example.org/" + name, title: name }, name);
    h.tables.run.add({ at: h.now(), state: "passed", machine, zone, label: name });
    h.emit("note", { zone, machine, by: name, text: name });
  }
  const args = { zone: "code", machine: "mini", from: 99000, to: 101000, limit: 1 };
  for (const [list, kind] of [["tasks", "build"], ["messages", "note"], ["artifacts", "link"], ["sessions", "build"], ["log", "note"]]) {
    const pick = options => list === "log" ? h.read(list, options) : h.read(list, options).rows;
    const rows = pick({ ...args, kind });
    assert.equal(rows.length, 1, list);
    assert.equal(rows[0].machine, "mini", list);
    assert.equal(rows[0].zone, "code", list);
    assert.deepEqual(pick({ ...args, to: 99999 }), [], list);
    assert.deepEqual(pick({ ...args, kind: "missing" }), [], list);
  }
  const runs = { zone: "code", machine: "mini", since: 99000, until: 101000, limit: 1, state: "passed" };
  assert.deepEqual(h.read("runs", runs).rows.map(r => r.label), ["code-mini"]);
  assert.deepEqual(h.read("runs", { ...runs, until: 99999 }).rows, []);
  assert.deepEqual(h.read("runs", { ...runs, state: "failed" }).rows, []);
  assert.equal(h.reads.get("sessions").command, "agent.list");
  assert.deepEqual(h.read("sessions", args).rows.map(r => r.name), ["code-mini"]);
  for (const verb of ["task.list", "file.list"]) {
    const text = JSON.stringify(await h.do(verb, { args: { zone: args.zone, machine: args.machine, since: args.from, until: args.to, limit: args.limit } }));
    assert.match(text, /code-mini/, verb);
    assert.doesNotMatch(text, /code-here|other-mini/, verb);
  }
  zones.set("code", { isolated: 1 });
  const frozen = h.tables.session.get("code-mini");
  const text = JSON.stringify(await h.do("task.list", {}, acting(frozen)));
  assert.match(text, /code-mini/);
  assert.doesNotMatch(text, /other-mini/);
  assert.doesNotMatch(JSON.stringify(await h.do("task.list", {}, acting(h.tables.session.get("other-mini")))), /code-mini/);
});

test("a task is found by its name in either language, and a name only for the owner stays with him", t => {
  const h = kernel(t);
  h.owner = true;
  h.modules.search.start(h);
  h.tx(() => { addTask(h, { id: "pdf", title: "Read a PDF", zh: "读取扫描文件", zone: "core" }, "user"); addTask(h, { id: "own", title: "Move the index", zone: "core", spec: { zh: "迁移索引" } }, "user"); });
  assert.deepEqual(["扫描文件", "PDF"].map(q => h.read("search", { q })[0]).map(r => [r.ref, r.zh]), [["task/pdf", "读取扫描文件"], ["task/pdf", "读取扫描文件"]]);
  assert.equal(h.read("search", { q: "迁移索引" })[0].ref, "task/own");
  assert.deepEqual(h.read("search", { q: "迁移索引" }, { owner: false }), []);
  h.owner = false;
  h.tx(() => h.touch("task/own"));
  assert.deepEqual(h.read("search", { q: "迁移索引" }), []);
  assert.equal(h.read("search", { q: "Move the index" })[0].zh, undefined);
});

test("mistyped filters name the valid choices instead of disguising themselves as empty lists", async t => {
  const h = kernel(t);
  h.tables.zone.add({ id: "tidy", title: "Tidy", opened: 1 });
  addTask(h, { zone: "tidy", title: "work" }, "user");
  h.store.run("INSERT INTO period(name,start,end) VALUES('release-1',1,2)");
  assert.throws(() => read(h, "log", { zone: "tidi" }, local), /tidi.*tidy/);
  assert.deepEqual(read(h, "log", { zone: "tidy" }, local).map(e => e.zone), h.read("log").map(e => e.zone).filter(z => z === "tidy"));
  for (const verb of ["task.list", "state"]) await assert.rejects(h.do(verb, { options: { zone: "tidi" } }), /tidi.*tidy/);
  assert.throws(() => h.read("sessions", { machine: "moon" }), /moon.*here/);
  await assert.rejects(h.do("file.list", { options: { type: "picturs" } }, { name: "user", person: "user", trust: "own" }), /picturs/);
  await assert.rejects(h.do("task.list", { options: { period: "dev.25" } }), /dev.25.*release-1/);
  assert.deepEqual((await h.do("file.list", { options: { zone: "tidy", type: "picture" } })).rows, []);
});

test("the present and a named chapter share the lists, but never a search result", t => {
  const h = kernel(t);
  const { task } = h.tables;
  addTask(h, { title: "Cardamom", id: "old", zone: "core", state: "done", machine: "mini" }, "user");
  h.store.run("INSERT INTO period(name,start,end) VALUES('first',1,2)");
  task.set("old", { era: "first" });
  h.modules.search.start(h);
  h.tx(() => h.touch("task/old"));
  assert.deepEqual(h.read("tasks").rows, []);
  assert.deepEqual(h.read("pyramid", { of: "tasks" }), []);
  assert.deepEqual(h.read("search", { q: "Cardamom" }), []);
  assert.equal(h.read("search", { q: "Cardamom", machine: "mini", period: "first" })[0].ref, "task/old");
  assert.equal(h.read("tasks", { period: "first" }).rows[0].id, "old");
  assert.equal(h.read("search", { q: "T1" })[0].ref, "task/old");
});

test("event is the one place for private evidence; public rows never offer a hidden detail", t => {
  const hub = kernel(t);
  const { seq } = hub.emit("session.waiting", { level: 1, machine: "mini", class: "provider", text: "A provider is busy.", detail: "private response" });
  const brief = hub.read("log")[0], event = hub.read("event", { seq });
  assert.ok(brief.more);
  assert.equal(brief.detail, undefined);
  assert.equal(event.detail, "private response");
  assert.equal(event.class, "provider");
  assert.equal(event.machine, "mini");
  const [publicEvent] = hub.read("log", {}, { owner: false });
  assert.equal(hub.read("event", { seq: publicEvent.pos }, { owner: false }).detail, undefined);
  assert.equal(hub.read("event", { seq }, { owner: false }), undefined);
  assert.equal(hub.read("event", { seq: 8000 }), undefined);
  assert.deepEqual(hub.read("troubles", { state: "open" }).rows, []);
  assert.equal(hub.read("trouble", { id: 11 }), undefined);
});

test("P10 unassigned tasks have no worker machine across task list, counts, boot, parts and zone list", t => {
  const hub = kernel(t);
  const now = Math.floor(hub.now() / 3_600_000) * 3_600_000 + 60_000;
  hub.now = () => now;
  hub.tables.zone.add({ id: "alpha", title: "Alpha", home: "main", opened: 1 });
  hub.tables.zone.add({ id: "beta", title: "Beta", home: "spare", opened: 1 });
  addTask(hub, { id: "alpha-1", title: "Unclaimed alpha", zone: "alpha", kind: "build", state: "ready", machine: "main" }, "user");
  addTask(hub, { id: "beta-1", title: "Unclaimed beta", zone: "beta", kind: "build", state: "ready", machine: "spare" }, "user");

  // Unfiltered sees both unassigned tasks; machine-filtered lists, counts, boot, parts and zones all see 0.
  assert.equal(hub.read("tasks").rows.length, 2);
  assert.equal(hub.read("counts").tasks.open, 2);
  assert.equal(hub.read("boot").counts.tasks.open, 2);
  assert.deepEqual(hub.read("pyramid", { of: "tasks" }).map(r => [r.machine, r.zone, r.n]), [["", "alpha", 1], ["", "beta", 1]]);
  for (const m of ["main", "spare"]) {
    assert.equal(hub.read("tasks", { machine: m }).rows.length, 0, "tasks " + m);
    assert.equal(hub.read("counts", { machine: m }).tasks.open, 0, "counts " + m);
    assert.equal(hub.read("boot", { machine: m }).tasks.length, 0, "boot.tasks " + m);
    assert.equal(hub.read("boot", { machine: m }).counts.tasks.open, 0, "boot.counts " + m);
    assert.deepEqual(hub.read("pyramid", { of: "tasks", machine: m }), [], "pyramid " + m);
    assert.equal(hub.read("zones", { machine: m }).reduce((n, z) => n + z.own.open, 0), 0, "zones open " + m);
  }

  // Claiming alpha-1 with a worker on spare attributes it to spare (worker machine), not main (zone home).
  const wspare = person(hub, "wspare", { zone: "alpha", machine: "spare" });
  hub.tables.task.set("alpha-1", { owner: wspare.name, machine: "spare", state: "doing" });
  assert.equal(hub.read("tasks", { machine: "spare" }).rows.length, 1);
  assert.equal(hub.read("counts", { machine: "spare" }).tasks.open, 1);
  assert.equal(hub.read("boot", { machine: "spare" }).tasks.length, 1);
  assert.equal(hub.read("boot", { machine: "spare" }).counts.tasks.open, 1);
  assert.equal(hub.read("pyramid", { of: "tasks", machine: "spare" }).reduce((n, r) => n + r.n, 0), 1);
  assert.equal(hub.read("zones", { machine: "spare" }).find(z => z.id === "alpha")?.own.open, 1);
  assert.equal(hub.read("tasks", { machine: "main" }).rows.length, 0);
  assert.equal(hub.read("counts", { machine: "main" }).tasks.open, 0);
  assert.equal(hub.read("boot", { machine: "main" }).counts.tasks.open, 0);
  assert.deepEqual(hub.read("pyramid", { of: "tasks", machine: "main" }), []);

  // Finishing on spare records the hourly bucket under spare only; releasing owner drops it back out of machine counts.
  hub.tables.task.set("alpha-1", { state: "done", finished: now });
  assert.equal(hub.read("counts", { machine: "spare" }).hours.at(-1), 1);
  assert.equal(hub.read("counts", { machine: "main" }).hours.at(-1), 0);
  hub.tables.task.set("alpha-1", { owner: null, state: "ready", finished: null });
  assert.equal(hub.read("counts", { machine: "spare" }).tasks.open, 0);
  assert.equal(hub.read("counts", { machine: "spare" }).hours.at(-1), 0);
  assert.equal(hub.read("counts").tasks.open, 2);
});
