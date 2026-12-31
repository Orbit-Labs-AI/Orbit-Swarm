import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { argumentsOf } from "../core/usage.mjs";
import { lex, parse, prepare } from "../surface/line.mjs";

const table = {
  functions: [
    { name: "say", usage: "<text:text...> --to:address, --urgent? --file:file* --all:flag=true", aka: ["post"] },
    { name: "answer", usage: "<n:message> [text:text...]" },
    { name: "task.list", usage: "FILTERS --state:(open,closed)", aka: ["task.ls"], means: { state: { done: "closed" } } },
    { name: "task.show", usage: "<id:task>" },
    { name: "task.erase", usage: "<id:task>", final: true },
    { name: "write", usage: "<where:place> [source:local|--text|--copy] [why:text...] --text:text --copy:file --type:type" },
    { name: "set", usage: "[action:(on,off)=on] --at:time --since:time --wait:span --load:num --n:int --config:json" }
  ], shows: [{ form: "^T\\d+$", show: "task.show" }]
};
const read = (line, options) => parse(table, lex(line), options);

test("U2 flags leave the next word intact; literal options and scalar duplicates are unambiguous", () => {
  assert.deepEqual(read("say @ben --urgent it burns --to a,b --to c --file a,b --file d --no-all --json"), {
    name: "say", form: { json: true }, args: { text: "@ben it burns", urgent: true, to: ["a", "b", "c"], file: ["a,b", "d"], all: false }
  });
  assert.deepEqual(read("--json --room=400 say --file=--literal -- --urgent --file -"),
    { name: "say", args: { text: "--urgent --file -", file: ["--literal"], all: true }, form: { json: true, room: 400 } });
  assert.equal(read('say "--force is gone"').args.text, "--force is gone");
  for (const bad of ["say --to --missing why", "say text --file --", "say text --urgent --no-urgent", "say x --no-urgent=yes",
    "say --no-file x", "say 'a' '--force'", "task list --limit 8 --limit 9", "task list --state deleted", "say --to a,,b hi",
    "say x --room 10", "say --json x --json", "write where --text abc --copy A1", "task list extra"])
    assert.throws(() => read(bad), { code: "usage" }, bad);
  assert.deepEqual(read("write p --text x because of y").args, { where: "p", text: "x", why: "because of y" });
  assert.equal(read("task list --state done").args.state, "closed");
  assert.equal(read("answer 58 -h").form.help, true);
  assert.equal(read("task show --help").form.help, true);
  assert.throws(() => read("answer"), /without #/);
});

test("U2 names resolve only inside the caller table and never guess a final command", () => {
  for (const line of ["tasks", "issue list", "list tasks", "task:ls", "task-list", "show tasks"]) assert.equal(read(line).name, "task.list", line);
  assert.equal(read("post text").alias, "post");
  assert.equal(read("T12").args.id, "T12");
  assert.equal(read("show T12").args.id, "T12");
  assert.throws(() => read("task shwo T1"), e => e.code === "unknown" && e.near.includes("task.show"));
  assert.throws(() => read("erase task T1"), { code: "unknown" });
  assert.throws(() => read("task delete T1"), { code: "unknown" });
});

test("S126 historical options and values bind once; suggestions never execute final actions", () => {
  const fn = { name: "task.set", usage: "--recent:int --class:(plain,hard)", was: [
    { name: "--last", to: "--recent" }, { name: "lo", option: "class", to: "plain" }
  ] };
  const view = { functions: [fn] };
  assert.deepEqual(parse(view, ["task", "set", "--last=2", "--class", "lo"]), {
    name: "task.set", form: {}, args: { recent: 2, class: "plain" }, old: ["--last", "lo"]
  });
  assert.throws(() => parse(view, ["task", "set", "--recent", "1", "--last", "2"]), { code: "usage" });
  assert.throws(() => parse({ functions: [{ ...fn, final: true }] }, ["task", "set", "--last", "2"]), { code: "usage" });
});

test("U2 numeric, clock and span values have the caller's units and direction", () => {
  const now = new Date(2026, 1, 5, 12).getTime();
  assert.deepEqual(read("set --at 18:00 --since 2h --wait 1w --load 80% --n -3 --config '{\"a\":3}'", { now }).args, {
    action: "on", at: new Date(2026, 1, 5, 18).getTime(), since: now - 7200000, wait: 604800000, load: 0.8, n: -3, config: { a: 3 }
  });
  assert.equal(read("set --since 18:00", { now }).args.since, new Date(2026, 1, 4, 18).getTime());
  assert.equal(read("set --at 2026-02-05", { now }).args.at, new Date(2026, 1, 5).getTime());
  for (const tail of ["--wait 50", "--at 2026-02-30", "--at 25:00", "--n 1.2", "--load Infinity", "--config []"])
    assert.throws(() => read("set " + tail), { code: "usage" });
});

test("U2 a relative message deadline starts at dispatch, not at the caller's keyboard", () => {
  const view = { functions: ["ask", "send", "plan"].map(name => ({ name, usage: "--due:time" })) };
  for (const name of ["ask", "send"]) {
    const call = parse(view, [name, "--due", "2h"], { now: 100 });
    assert.equal(call.args.due, "2h");
    assert.equal(argumentsOf(view.functions.find(f => f.name === name), { args: call.args }).due, "2h");
  }
  assert.equal(parse(view, ["plan", "--due", "2h"], { now: 100 }).args.due, 7200100);
});

test("U2 batch quotations, comments and named results are not MCP shell expansion", () => {
  assert.deepEqual(lex("say '#58' a\"b\" '' # $id $$"), ["say", "#58", "ab", "", "#", "$id", "$$"]);
  assert.deepEqual(lex("fix = say 'literal $id' \"$fix $$\" a#b # gone", { batch: true }),
    { as: "fix", argv: ["say", "literal $$id", "$fix $$", "a#b"] });
  assert.throws(() => lex("say 'bad"), { code: "usage" });
  assert.throws(() => lex('say "bad'), { code: "usage" });
});

test("U2 one explicit stdin slot, valid UTF-8 and no implicit MCP stdin", async () => {
  const url = "https://example.org/path?from=here";
  const link = await prepare(table, read("write core:/links/x " + url + " --type link"), { confined: true });
  assert.deepEqual(link.args.source, { name: "link", text: url });
  assert.equal((await prepare(table, read("say Phase 1 - Parser"))).args.text, "Phase 1 - Parser");
  assert.equal((await prepare(table, read("say -"), { input: "\uFEFFa\r\nb\rc" })).args.text, "a\nb\nc");
  assert.deepEqual((await prepare(table, read("set --config -"), { input: '{"n":5}' })).args.config, { n: 5 });
  await assert.rejects(prepare(table, read("say -"), { confined: true }), { code: "usage" });
  await assert.rejects(prepare(table, read("say -"), { input: Buffer.of(255) }), { code: "usage" });
  let reads = 0;
  await assert.rejects(prepare(table, read("write p - -"), { input: () => { reads++; } }), { code: "usage" });
  assert.equal(reads, 0);
});

test("U2 100000 generated calls round trip; 100000 random lines lose no words", () => {
  let seed = 19;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let i = 0; i < 100000; i++) {
    const n = next(), text = "line " + n, file = n + ",part", urgent = !!(n & 1);
    const call = parse(table, ["say", "line", urgent ? "--urgent" : "--no-urgent", String(n), "--file", file]);
    if (call.args.text !== text || call.args.file[0] !== file || call.args.urgent !== urgent) assert.fail("seed " + n);
    const words = Array.from({ length: next() % 6 + 1 }, () => String(next()));
    const args = ["say", ...words], token = ["--urgent", "--bad", "--", "--no-urgent"][next() % 4];
    args.splice(1 + next() % words.length, 0, token);
    if (token === "--bad") assert.throws(() => parse(table, args), { code: "usage" });
    else assert.equal(parse(table, args).args.text, words.join(" "));
  }
});

test("U2 an empty or no-board-rights table reports right (exit 4) instead of unknown command", async () => {
  const { command } = await import("../surface/command.mjs");
  const { exitCode } = await import("../core/answer.mjs");
  const { preflight } = await import("../surface/local.mjs");
  const empty = { functions: [] };
  const denied = { functions: [
    { name: "help", offline: true, right: "see" },
    { name: "version", offline: true, right: "see" },
    { name: "key.list", offline: false, right: "own" },
    { name: "harness.list", offline: false, right: "see" },
    { name: "run", offline: false, right: "work" }
  ] };
  const check = err => err.error === "right" && err.status === 403 && exitCode(err) === 4 &&
    /You have no right on this board any more. Ask its owner./.test(err.say);
  for (const view of [empty, denied]) {
    assert.throws(() => parse(view, ["zone", "list"]), check);
    await assert.rejects(preflight(view, { name: "zone.list", args: {} }), check);
    await assert.rejects(command({ table: view }, ["zone", "list"]), check);
    await assert.rejects(command({ table: view }, { name: "zone.list", args: {} }), check);
  }
});

test("U2 visible custom handles do not depend on visibility of the handle's show command", () => {
  const view = { functions: [{ name: "shape.get", usage: "<id:shape>", args: [{ name: "id", kind: "shape", must: true }] }] };
  const call = parse(view, ["shape", "get", "S2"]);
  assert.deepEqual(call.args, { id: "S2" });
  assert.deepEqual(argumentsOf(view.functions[0], { args: call.args }), call.args);
});
