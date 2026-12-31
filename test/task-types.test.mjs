import { kernel } from "./kernel.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { addTask, task } from "../modules/task.mjs";
import { get, list } from "../modules/type.mjs";
import { build } from "../modules/type/registry.mjs";
import { local } from "../core/rights.mjs";
import { format } from "../core/answer.mjs";

test("C7 C13 task and tag boards pin inherited conditions and reject wider child bounds", t => {
  const hub = kernel(t);
  addTask(hub, { title: "First registration", zone: "core" }, "user");
  assert.equal(list(hub, "task").length, 12);
  assert.equal(list(hub, "tag").length, 8);
  assert.equal(get(hub, "task", "test").take("role"), "build");
  assert.equal(get(hub, "tag", "regression").is("bug"), true);
  assert.ok(get(hub, "task", "repair").take("done").length);
  const file = { board: "task", id: "benchmark", base: "test", title: "Benchmark", about: "Measures a figure.",
    differs: "Compares with a target.", fields: { target: { type: "number", must: true } },
    rules: { done: ["figure: measure the speed"], until: "figure.value >= target", most: 10, else: "accept" } };
  const base = get(hub, "task", "test");
  const measured = build(hub, file, base);
  assert.equal(measured.rule("until").run({ figure: { value: 12 }, target: 10 }), true);
  assert.deepEqual(measured.fill({ target: "10" }), { target: 10 });
  assert.throws(() => build(hub, { ...file, differs: "" }, base), /differs/);
  assert.throws(() => build(hub, { ...file, id: "longer", base: "benchmark", rules: { most: 11 } }, measured), /most/);
});

test("C7 C12 C13 pin task types, validate tags and filter them without counting unrelated rows", async t => {
  const hub = kernel(t);
  task.types(hub);
  hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
  await hub.do("task.add", { words: ["Repair"], options: { zone: "core", type: "fix", tags: "bug,security" } });
  addTask(hub, { title: "Other work", zone: "core" }, "user");
  const [bug] = hub.read("tasks", { tag: "bug" }).rows;
  assert.equal(bug.kind, "fix");
  assert.equal(bug.v, 1);
  assert.deepEqual(bug.tags, ["bug", "security"]);
  assert.equal(hub.read("tasks", { tag: "bug" }).rows.length, 1);
  assert.equal(hub.store.value("SELECT count(*) FROM tagged WHERE task = ?", bug.id), 2);
  await assert.rejects(hub.do("task.add", { words: ["Unknown"], options: { zone: "core", tags: "bgu" } }), /bgu.*bug.*type add/);
  assert.throws(() => addTask(hub, { title: "Unknown", zone: "core", tags: ["bgu"] }, "user"), /bug.*type add/);
  assert.equal(hub.tables.task.count(), 2);
});

test("C13 the scoped tag chosen at creation is also the tag on the list", async t => {
  const hub = kernel(t);
  await hub.start();
  await hub.do("zone.open", { words: ["core", "Core"] });
  const tag = { board: "tag", id: "flaky", base: "bug", title: "Intermittent failure",
    about: "A defect that occurs only sometimes", differs: "Failures require repeated checks" };
  await hub.do("type.add", { args: { zone: "core", file: { name: "flaky.json", text: JSON.stringify(tag) } } }, local);
  const type = { board: "task", id: "benchmark", base: "test", title: "Benchmark", about: "Checks a performance goal",
    differs: "Includes a threshold", fields: { threshold: { type: "number", must: true } } };
  await hub.do("type.add", { args: { zone: "core", file: { name: "benchmark.json", text: JSON.stringify(type) } } }, local);
  const added = await hub.do("task.add", { args: { title: "One", zone: "core", type: "core:benchmark", set: ["threshold=5"], tags: ["flaky"] } }, local);
  assert.equal(hub.tables.task.get(added.id).spec.data.threshold, 5);
  const list = await hub.do("task.list", { args: { tag: "flaky" } }, local);
  assert.deepEqual(list.rows.map(row => row.id), [added.id]);
  assert.deepEqual(hub.tables.task.get(added.id).spec.tags, ["core:flaky"]);
  assert.deepEqual((await hub.do("task.list", { args: { tag: "bug" } }, local)).rows.map(row => row.id), [added.id]);
  const figures = async tag => (await hub.do("stats.show", { args: { names: "progress", zone: "core", tag } }, local)).figures[0];
  await hub.do("task.add", { args: { title: "Unrelated", zone: "core" } }, local);
  assert.equal((await figures("bug")).all, 2);
  assert.equal((await figures("core:flaky")).all, 2);
  await hub.do("task.add", { args: { title: "Both", zone: "core", tags: ["bug", "flaky"] } }, local);
  assert.equal((await figures("bug")).all, 4);
  await hub.do("zone.open", { words: ["other", "Other"] });
  await assert.rejects(hub.do("task.add", { args: { title: "Two", zone: "other", tags: ["core:flaky"] } }, local));
});

test("J4 C12 task references, missing handles and continuation text use the shared answers", async t => {
  const hub = kernel(t);
  await hub.do("zone.open", { words: ["core", "Core"] });
  const add = title => hub.do("task.add", { args: { title, zone: "core" } }, local);
  const first = await add("First");
  assert.equal(first.id, hub.tables.task.first().id);
  const last = await add("Last");
  const result = await hub.do("task.list", { args: { limit: 1 } }, local);
  assert.equal(result.count, 2);
  const fn = hub.reads.get("tasks");
  assert.match(format({ ...fn, name: fn.command, read: fn.name }, result).text, /1 of 2.*go on: swarm task list --page/);
  const after = await hub.do("task.list", { args: { page: result.page } }, local);
  assert.deepEqual(after.rows.map(r => r.id), [last.id]);
  for (const [name, args] of [["task.show", { id: "T999" }], ["task.drop", { id: "T999", why: "not needed" }], ["task.list", { machine: "nonexistent" }]]) {
    await assert.rejects(hub.do(name, { args }, local), { status: 404 });
  }
});

test("S101 capability limits reach dispatch and malformed fields are caller errors", async t => {
  const hub = kernel(t);
  await hub.do("zone.open", { words: ["core", "Core"] });
  const add = line => hub.do("task.add", { args: { title: "Windows build", zone: "core", line: [line] } }, local);
  const added = await add("has: windows");
  assert.deepEqual(hub.tables.task.get(added.id).spec.limits.has, ["windows"]);
  await assert.rejects(add("strange: value"), { status: 400 });
  await assert.rejects(hub.do("task.list", { args: { state: ["finishing"] } }, local), { status: 400 });
  assert.equal(hub.tables.task.count(), 1);
});

test("C5 K2 module progress includes nested work and reflects a reopening", t => {
  const hub = kernel(t);
  const add = (id, kind, parent, state) => addTask(hub, { id, kind, title: id, parent, state, zone: "core" }, "user");
  add("root", "request", null, "doing");
  add("nested", "module", "root", "waiting");
  add("leaf", "build", "nested", "done");
  add("open", "build", "root", "doing");
  add("empty", "module", null, "waiting");
  const progress = id => hub.read("modules").find(t => t.id === id).progress;
  assert.deepEqual(progress("root"), { all: 4, done: 2, tasks: { done: 1, doing: 1 } });
  assert.deepEqual(progress("empty"), { all: 0, done: 0, tasks: {} });
  hub.tables.task.set("leaf", { state: "ready" });
  assert.equal(progress("root").done, 0);
  assert.deepEqual(hub.read("tasks", { module: "nested" }).rows.map(t => t.id), ["leaf"]);
});

test("C12 task handles return no match on a message or type and leave it to the next board", t => {
  const hub = kernel(t);
  const { id } = addTask(hub, { zone: "core", title: "Known" }, "user");
  assert.equal(task.handles.task.find(hub, "T1").id, id);
  for (const key of ["M58", "#58", "task/build", "T99"]) assert.equal(task.handles.task.find(hub, key), undefined);
});

test("C11 C12 task, graph and list share the type, tag, owner and dependency filters", async t => {
  const hub = kernel(t);
  hub.now = () => 100000;
  const make = (title, fields = {}) => addTask(hub, { title, zone: "core", ...fields }, "user");
  const first = make("First", { priority: 1, owner: "writer", tags: ["bug"], kind: "fix" });
  const other = make("Other", { priority: 2 });
  const second = make("Second", { owner: "writer", priority: 0, needs: [{ needs: first.id }] });
  const rows = hub.read("tasks", { owner: "writer" }).rows;
  assert.deepEqual(rows.map(t => t.id), [second.id, first.id]);
  assert.deepEqual(hub.read("tasks", { type: "fix", tag: "bug" }).rows.map(t => t.id), [first.id]);
  assert.deepEqual(hub.read("tasks", { chain: first.id }).rows.map(t => t.id), [second.id, first.id]);
  assert.deepEqual(hub.read("graph", { owner: "writer" }).critical, [first.id, second.id]);
  assert.deepEqual(hub.read("tasks", { page: "1." + first.number }).rows.map(t => t.id), [other.id]);
  const show = hub.read("task", { id: first.id });
  assert.deepEqual([show.type, show.priority, show.at, show.round], ["fix", 1, first.created, 1]);
  assert.throws(() => hub.read("tasks", { state: "finishing" }).rows, /state/);
  const list = await hub.do("task.list", { options: { tag: "bug" } });
  assert.deepEqual(list.rows.map(t => t.id), [first.id]);
  assert.deepEqual(await hub.do("task.show", { words: ["T" + first.number] }), show);
  assert.deepEqual(await hub.do("task.graph", { options: { zone: "core" } }), hub.read("graph", { zone: "core" }));
  assert.deepEqual((await hub.do("task.list", { options: { state: "ready,waiting" } })).rows.map(t => t.id), [second.id, first.id, other.id]);
  await assert.rejects(hub.do("task.show", { words: [first.id], options: { rounds: "earlier" } }), /rounds/);
});
