import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { kernel, root } from "./kernel.mjs";
import { copy } from "../core/copy.mjs";
import { writable } from "../core/far.mjs";

test("S84 a snapshot contains the promised event and vector; a second copy cannot replace it", async t => {
  const h = kernel(t, path.join(root, "writing.db"));
  h.emit("test.change", { by: "user" });
  const vector = h.localLedger?.vector() ?? {};
  for (const clone of [false, true]) {
    const folder = path.join(root, "save-" + clone);
    mkdirSync(folder);
    const saved = await copy(h, folder, { clone });
    try {
      using reader = new DatabaseSync(saved.file, { readOnly: true });
      using head = reader.prepare("SELECT max(seq) AS seq FROM event");
      assert.equal(head.get().seq, saved.head);
      assert.equal(saved.head, h.seq);
      for (const [name, n] of Object.entries(vector)) assert.ok(saved.vector[name] >= n);
      assert.deepEqual(saved.objects, []);
      await assert.rejects(copy(h, folder, { clone }), { code: "EEXIST" });
      assert.equal(head.get().seq, saved.head);
    } finally { saved.release(); }
    writable(h);
  }
});

test("S84 a live snapshot accepts a session step during its covering flush", async t => {
  const h = kernel(t, path.join(root, "active.db")), folder = path.join(root, "active-copy");
  mkdirSync(folder);
  await h.start();
  h.tables.session.add({ name: "writer", role: "build", state: "working", since: 1, hub: "here" });
  await h.flushed();
  const original = h.store.flushed.bind(h.store);
  h.store.flushed = () => {
    h.store.flushed = original;
    h.tables.session.set("writer", { step: "delivered during backup" });
    return original();
  };
  const saved = await h.copy(folder);
  try {
    if (process.platform === "darwin") assert.equal(saved.method, "clone");
    assert.equal(h.tables.session.get("writer").step, "delivered during backup");
    using copy = new DatabaseSync(saved.file, { readOnly: true });
    assert.equal(copy.prepare("SELECT step FROM session WHERE name='writer'").get().step, "delivered during backup");
  } finally { saved.release(); }
});

test("S84 cancellation leaves no partial database or writer fence", async t => {
  const h = kernel(t, path.join(root, "cancel.db"));
  const folder = path.join(root, "cancel");
  mkdirSync(folder);
  const controller = new AbortController();
  const pending = copy(h, folder, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  writable(h);
  h.emit("test.change", { by: "user" });
  assert.ok(h.seq > 0);
  assert.equal(existsSync(path.join(folder, "board.db")), false);
});

test("S84 a sweep cannot reclaim an unreferenced file still listed by a snapshot", async t => {
  const h = kernel(t, path.join(root, "detached.db")), folder = path.join(root, "detached");
  mkdirSync(folder);
  const digest = await h.objects.put(Buffer.alloc(70000, 7));
  h.store.run("UPDATE object SET at=0 WHERE digest=?", digest);
  const saved = await copy(h, folder);
  try {
    await h.objects.sweep();
    assert.equal(existsSync(h.objects.path(digest)), true);
  } finally { saved.release(); }
  await h.objects.sweep();
  assert.equal(existsSync(h.objects.path(digest)), false);
});

test("S84 snapshot pins both the referenced value and its parts; missing bytes prevent handoff", async t => {
  const h = kernel(t, path.join(root, "objects.db"));
  const folder = path.join(root, "with-files");
  mkdirSync(folder);
  h.use({ name: "documents", sql: "CREATE TABLE document(id TEXT PRIMARY KEY,digest TEXT)", tables: { document: {} }, digests: ["document.digest"] });
  const digest = await h.objects.put(Buffer.alloc(8 * 1024 * 1024 + 19, 3));
  h.tables.document.add({ id: "first", digest });
  const parts = h.objects.parts(digest), held = () => h.store.value("SELECT count(*) FROM pin WHERE holder='save'");
  const saved = await copy(h, folder, { holder: "save", clone: false });
  try {
    assert.deepEqual(saved.objects, [parts[0].digest]);
    assert.equal(held(), 1 + parts.length);
    assert.equal(h.objects.held, false);
  } finally { saved.release(); }
  assert.equal(held(), 0);
  h.tables.document.set("first", { digest: "0".repeat(64) });
  await assert.rejects(copy(h, folder, { clone: false }), /missing content/);
  assert.equal(h.objects.held, false);
  assert.equal(held(), 0);
});
