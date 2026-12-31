import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { argumentsOf, declare, schema } from "../core/usage.mjs";
import { table } from "../core/table.mjs";

function fresh(t) {
  const h = new Hub(new Store(":memory:"));
  t.after(async () => { await h.close(); h.store.close(); });
  return h;
}

const take = { say: "takes a task", eg: ["swarm task take T1"], args: "<id:task> --file:file* --mine?", right: "work", run() {} };
const list = { command: "task.list", say: "current tasks", eg: ["swarm task list"], args: "FILTERS", right: "see", run() {} };
const ops = { name: "tasks", verbs: { "task.take": take }, reads: { tasks: list } };
const all = { visible: () => true };

test("U1 schema defaults match typed dispatch and comma lists contain no empty items", () => {
  const fields = schema(declare("--rate:num=80% --ok?=yes --off?=0")).properties;
  assert.equal(fields.rate.default, 0.8);
  assert.equal(fields.ok.default, true);
  assert.equal(fields.off.default, false);
  const fn = { name: "example", args: "--tags:text," };
  for (const tags of ["a,,b", "a,   ", ",b"]) assert.throws(() => argumentsOf(fn, { options: { tags } }), { code: "usage" });
  assert.throws(() => argumentsOf(fn, { args: { tags: ["a", ""] } }), { code: "usage" });
});

test("U1 word alternatives, handles, presets and filters give one closed schema", () => {
  const parts = declare("<id:task> [source:local|--text|--copy] [why:text...] --text:text --copy:file --file:file* --most:int=5 --yes? --state:(open,closed) FILTERS");
  assert.deepEqual(parts[1].instead, ["text", "copy"]);
  const { properties, required, additionalProperties, allOf } = schema(parts);
  assert.equal(additionalProperties, false);
  assert.deepEqual(required, ["id"]);
  assert.equal(properties.most.default, 5);
  assert.equal(properties.file.type, "array");
  assert.equal(properties.yes.type, "boolean");
  assert.deepEqual(properties.state.enum, ["open", "closed"]);
  assert.equal(properties.limit.type, "integer");
  assert.equal(allOf[0].oneOf.length, 4);
  assert.equal(declare("[action:(on,off)=on]")[0].preset, "on");
  for (const args of ["<id:typo>", "[one] [two]", "[one] <two>", "<body...> <id>", "--no-mine?", "--why:int",
    "--state --state", "--machine", "<word:local|--copy>", "<word=bad>", "<id]", "--one:(a,,b)"])
    assert.throws(() => declare(args), args);
});

test("U1 all declarations are validated before SQL, including schema projections", t => {
  const h = fresh(t);
  for (const [change, message] of [
    [{ eg: [] }, /example/], [{ say: "" }, /say/], [{ args: "--not-in-the-book" }, /sentence/],
    [{ args: "--room:int" }, /common/], [{ tool: ["mine"] }, /required/], [{ tool: ["id", "made-up"] }, /made-up/],
    [{ secret: true, later: true }, /later/], [{ aka: ["task.list"] }, /task.list/]
  ]) assert.throws(() => h.use({ ...ops, verbs: { "task.take": { ...take, ...change } } }), message);
  assert.throws(() => h.use({ ...ops, reads: { tasks: { ...list, command: undefined } } }), /command/);
  assert.deepEqual(Object.keys(h.modules), []);
});

test("U1 a caller's table, aliases, examples, schema and digest only depend on what they see", t => {
  const h = fresh(t).use(ops);
  const visible = fn => fn.right === "see";
  const before = table(h, { visible, schema: true });
  assert.throws(() => table(h), /visible/);
  assert.deepEqual(before.functions.map(f => f.name), ["task.list"]);
  assert.equal(before.functions[0].read, "tasks");
  assert.equal(before.functions[0].schema.properties.limit.type, "integer");
  assert.equal(before.words.mine, undefined);
  assert.ok(before.functions[0].aka.includes("task.ls"));
  assert.notEqual(before.digest, table(h, { visible }).digest);
  h.use({ name: "private", verbs: { "task.erase": { ...take, right: "own", final: true, aka: ["task.wipe"], was: { "task.purge": "0.6" } } } });
  assert.deepEqual(table(h, { visible, schema: true }), before);
  const view = table(h, all);
  assert.notEqual(view.digest, before.digest);
  const erase = view.functions.find(f => f.name === "task.erase");
  assert.deepEqual(erase.aka, []);
  assert.equal(erase.proof, "touch");
  assert.equal(view.functions.find(f => f.name === "task.take").args[1].list, true);
  assert.equal(view.digest, table(fresh(t).use(h.modules.private, ops), all).digest);
});

test("U1 an ambiguous generated name disappears, an explicit name never shadows a real one", t => {
  const h = fresh(t).use({ name: "many", verbs: { "task.add": take, "task.open": take, "task.new": take } });
  const aliases = table(h, all).functions.flatMap(f => f.aka);
  assert.ok(!aliases.includes("task.create"));
  assert.ok(!aliases.includes("task.new"));
  assert.throws(() => h.use({ name: "another", verbs: { "task.get": { ...take, aka: ["task.new"] } } }), /task.new/);
});

test("U1 invalid presets and an empty or ambiguous alternative fail before dispatch", () => {
  for (const usage of ["--limit:int=red", "--state:(open,closed)=unknown", "--all?=sometimes", "<id:--copy> --copy:file",
    "[source:local|--copy|--copy] --copy:file", "--title?", "--last:flag*"]) assert.throws(() => declare(usage), usage);
});

test("U1 the offline projection reads no SQL or hooks and mirrors eligible dry runs", async t => {
  const { declared } = await import("../core/frame.mjs");
  const verbs = Object.fromEntries(Object.entries({ plain: {}, waits: { waits: true }, opted: { preview: false },
    secret: { secret: true }, issues: { issues: true }, promised: { waits: true, preview: true } })
    .map(([name, flags]) => [name, { ...take, ...flags }]));
  const offline = { name: "offline", verbs, reads: { tasks: list }, get sql() { assert.fail("no store"); }, start() { assert.fail("no startup"); } };
  const view = declared([offline], { schema: true });
  const actual = table(fresh(t).use({ name: "offline", verbs, reads: { tasks: list } }), { ...all, schema: true });
  assert.deepEqual(view, actual);
  assert.deepEqual(view.functions.filter(fn => fn.preview).map(fn => fn.name), ["plain", "promised"]);
  assert.throws(() => declared([{ name: "task", verbs: {
    trial: { args: "[name] [value...]", right: "see", run() {} }
  } }]), /optional word/);
});
