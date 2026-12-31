import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse, prepare, preflight } from "../surface/line.mjs";
import { argumentsOf } from "../core/usage.mjs";
import { sha256 } from "../core/release.mjs";

const table = { functions: [
  { name: "put", kind: "verb", usage: "<source:local> --file:local*", preview: true },
  { name: "read", usage: "<what:file> --to:local" },
  { name: "send", usage: "<source:file|local>" },
  { name: "key.add", usage: "<source:local>", secret: true }
] };

async function home(t) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "line-"));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  await fs.writeFile(path.join(cwd, "a"), "\uFEFFhello\r\n");
  await fs.writeFile(path.join(cwd, "b"), Buffer.from([255, 0]));
  await fs.symlink("a", path.join(cwd, "link"));
  return cwd;
}

test("U2 file or local dash prepares a real stdin value accepted by the server", async () => {
  const call = await prepare(table, parse(table, ["send", "-"]), { input: "hello world" });
  assert.deepEqual(argumentsOf(table.functions[2], call).source, { name: "stdin", text: "hello world" });
});

test("U2 an unconfined output may use the macOS temporary directory alias, not arbitrary symlinks",
  { skip: process.platform !== "darwin" }, async t => {
    const cwd = await home(t);
    const input = file => preflight(table, parse(table, ["read", "A1", "--to", file]), { cwd });
    const dest = "/tmp/nonexistent-export-" + path.basename(cwd);
    assert.equal((await input(dest))[0].dest, dest);
    await assert.rejects(input(path.join(cwd, "link")), { code: "usage" });
    await assert.rejects(preflight(table, parse(table, ["read", "A1", "--to", dest]), { cwd, confined: true }), { code: "right" });
  });

test("U2 preflight rejects the whole unsafe call before reading stdin or staging local bytes", async t => {
  const cwd = await home(t);
  let staged = 0;
  const options = { confined: true, cwd, input: () => staged++, upload: () => staged++ };
  for (const args of [["put", "b", "--file", "link"], ["put", "-", "--file", "../gone"], ["put", "a", "--file", "/etc"],
    ["put", "b", "--file", "missing"], ["key", "add", "a"], ["read", "A1", "--to", "link"]])
    await assert.rejects(prepare(table, parse(table, args), options), e => ["usage", "right", "missing"].includes(e.code));
  await assert.rejects(prepare(table, parse(table, ["put", "a"]), { confined: true }), { code: "right" });
  const dry = parse(table, ["put", "b", "--dry"]);
  await assert.rejects(prepare(table, dry, options), { code: "usage" });
  const call = parse(table, ["put", "b"]);
  await preflight(table, call, options);
  assert.equal(staged, 0);
  assert.equal((await prepare(table, parse(table, ["send", "A12@3"]), { confined: true })).args.source, "A12@3");
});

test("U2 folders are ordered digest manifests, no hidden dependency trees, paths or destination uploads", async t => {
  const cwd = await home(t), staged = [], notices = [], dest = [];
  const options = { cwd, confined: true, upload: bytes => { staged.push(bytes); return "sha256:" + sha256(bytes); },
    notice: s => notices.push(s), onOutput: p => dest.push(p) };
  const invoke = (...args) => prepare(table, parse(table, args), options);
  assert.deepEqual((await invoke("put", "a")).args.source, { name: "a", text: "hello\n" });
  assert.deepEqual((await invoke("read", "A1", "--to", "out")).args, { what: "A1" });
  assert.equal(dest[0], path.resolve(cwd, "out"));
  assert.equal(staged.length, 0);
  assert.equal((await invoke("put", "b")).args.source.bytes, 2);
  await fs.mkdir(path.join(cwd, "dir", ".git"), { recursive: true });
  await fs.mkdir(path.join(cwd, "dir", "node_modules"));
  await fs.writeFile(path.join(cwd, "dir", "file"), "text");
  const directory = (await invoke("put", "dir")).args.source;
  assert.deepEqual(directory, { name: "dir", files: [{ path: "file", digest: "sha256:" + sha256("text"), bytes: 4 }] });
  assert.equal(staged.length, 2);
  assert.match(notices.join(" "), /\.git/);
  assert.match(notices.join(" "), /node_modules/);
  await fs.writeFile(path.join(cwd, "quoted"), '"'.repeat(600000));
  const big = await invoke("put", "quoted");
  assert.equal(big.args.source.bytes, 600000);
  assert.ok(Buffer.byteLength(JSON.stringify(big)) < 1024 * 1024);
});

test("U2 upload receipts must attest the staged bytes; the wire digest is tagged", async t => {
  const cwd = await home(t), call = parse(table, ["put", "b"]);
  const options = { confined: true, cwd, upload: sha256 };
  const ready = await prepare(table, call, options);
  assert.equal(ready.args.source.digest, "sha256:" + sha256(Buffer.of(255, 0)));
  await assert.rejects(prepare(table, call, { ...options, upload: () => "f".repeat(64) }), { code: "clash" });
});

test("S29 vault export and repo checkout destinations stay on the originating machine", async t => {
  const cwd = await home(t), outputs = [];
  for (const [name, usage, words, expected, key] of [
    ["server.export", "<directory:local>", ["server", "export"], {}, "directory"],
    ["vault.export", "<zone:zone> <to:local>", ["vault", "export", "core"], { zone: "core" }, "to"],
    ["repo.get", "<id:task> <folder:local>", ["repo", "get", "T1"], { id: "T1" }, "folder"]
  ]) {
    const fn = { name, usage }, view = { functions: [fn] };
    assert.throws(() => parse(view, words), { code: "usage" });
    const call = parse(view, [...words, "out"]);
    const result = await prepare(view, call, { cwd, confined: true, onOutput: (p, key) => outputs.push([p, key]) });
    assert.deepEqual(outputs.at(-1), [path.resolve(cwd, "out"), key]);
    assert.deepEqual(result.args, expected);
    assert.deepEqual(argumentsOf(fn, result), expected);
    assert.throws(() => argumentsOf(fn, { args: { ...expected, [key]: { name: "ignored", text: "not an input" } } }), { code: "usage" });
    await assert.rejects(prepare(view, parse(view, [...words, "a"]), { cwd, confined: true }), { code: "usage" });
    await assert.rejects(prepare(view, parse(view, [...words, "../outside"]), { cwd, confined: true }), { code: "usage" });
  }
});
