import { kernel } from "./kernel.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { take } from "../core/text.mjs";
import { help } from "../surface/help.mjs";
import { declare, argumentsOf } from "../core/usage.mjs";

test("typed words, repeated handles and presets share one usage line", () => {
  const usage = "<id:task> <why:text...> --zone!:zone --after:task, --copy:agent* --most:int=3 --urgent?";
  const parts = declare(usage);
  assert.deepEqual(take(parts, { words: ["T12", "fix", "it"], options: { zone: "docs", after: ["a,b", "c"], copy: "writer", urgent: true } }),
    { id: "T12", why: "fix it", zone: "docs", after: ["a", "b", "c"], copy: ["writer"], most: 3, urgent: true });
  assert.match(help({ functions: [{ name: "open", usage, right: "work", say: "Open" }] }, ["open"]), /<id:task> <why:text\.\.\.> --zone!:zone/);
  assert.throws(() => take(declare("<n:int>"), { words: ["one"] }), /number/);
  assert.deepEqual(take(declare("--wait:span --at:time"), { options: { wait: "2m", at: "1970-01-01T00:00:05Z" } }), { wait: 120000, at: 5000 });
});

test("R1 usage cannot declare common options or turn a value into a flag", () => {
  for (const line of ["--json", "--dry?", "--as:person", "--room:int", "--once", "--help?", "--limit:int?"])
    assert.throws(() => declare(line), line);
});

test("an unprotected read, verb or handle refuses registration", t => {
  const hub = kernel(t);
  for (const list of ["verbs", "reads"]) assert.throws(() => hub.use({ name: "sample", [list]: { unsafe: { run() {} } } }), /right/);
  assert.throws(() => hub.use({ name: "sample", verbs: { unsafe: { right: "see", args: "--zone", run() {} } } }), /zone.*type/);
});

test("R1 typed calls validate every prepared slot before dispatch, without changing caller time", () => {
  const fn = { name: "upload", usage: "<at:time> [source:local|--text] --text:text --file:local* --state:(open,closed) --n:int=1 --urgent?" };
  const digest = "sha256:" + "f".repeat(64);
  const file = { name: "clip", bytes: 50, digest };
  const source = { name: "kit", files: [{ path: "a/note", bytes: 50, digest }] };
  const args = { at: 100, source, file: [file], urgent: false, state: "open" };
  assert.deepEqual(argumentsOf(fn, { args }), { ...args, n: 1 });
  assert.deepEqual(argumentsOf(fn, { args: { at: 101, text: "-" } }), { at: 101, text: "-", n: 1 });
  for (const change of [
    { at: "2h" }, { at: null }, { text: "duplicate" }, { source: "/path" }, { source: { name: "../outside", text: "x" } },
    { source: { name: "kit", files: [{ path: "a/../note", bytes: 50, digest }] } },
    { source: { ...source, files: [...source.files, ...source.files] } }, { source: { ...file, path: "/secret" } },
    { extra: "no" }, { file }, { file: ["/path"] }, { state: "idle" }, { urgent: 0 }, { n: 1.1 }
  ]) assert.throws(() => argumentsOf(fn, { args: { ...args, ...change } }), { code: "usage" });
  assert.throws(() => argumentsOf(fn, { args: {} }), { code: "usage" });
  assert.throws(() => argumentsOf(fn, { words: ["123", "/path"] }), { code: "usage" });
});

test("R1 words and typed arguments share declarations without mixing wire forms", () => {
  const fn = { name: "post", parts: declare("<text:text...> --to:agent, --every:span --yes?") };
  const args = { text: "some text", to: ["a", "b"], every: 2000, yes: true };
  assert.deepEqual(argumentsOf(fn, { args }), args);
  assert.deepEqual(argumentsOf(fn, { words: ["some", "text"], options: { to: "a,b", every: "2s", yes: true } }), args);
  assert.throws(() => argumentsOf(fn, { args, words: [] }), { code: "usage" });
  assert.throws(() => argumentsOf(fn, { args: { ...args, to: "a,b" } }), { code: "usage" });
  assert.throws(() => argumentsOf(fn, { words: ["x"], options: { to: ["a", "b"], every: "1" } }), { code: "usage" });
});

test("R1 old message declarations keep due spans for dispatch and resolve typed clock times locally", t => {
  const now = new Date(2026, 1, 5, 12).getTime();
  t.mock.timers.enable({ apis: ["Date"], now });
  const parts = declare("--due:time --at:time");
  assert.deepEqual(take(parts, { options: { at: "18:00", due: "30m" } }),
    { at: new Date(2026, 1, 5, 18).getTime(), due: "30m" });
});
