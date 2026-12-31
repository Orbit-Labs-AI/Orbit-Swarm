import test from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { kernel } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { write, read, mark, file, context } from "../modules/context.mjs";
import { upload } from "../modules/context/upload.mjs";
import { exportVault, importVault } from "../modules/context/history.mjs";

function board(t) {
  const h = kernel(t);
  for (const id of ["core", "other"]) h.tables.zone.add({ id, title: id, opened: 1 });
  return h;
}

test("E8b S43 erasing a version preserves a hidden duplicate and the authorized exposure trail", async t => {
  const h = board(t);
  h.modules.search.start(h);
  const first = await write(h, { path: "core:/file.md", text: "duplicate prose" }, local);
  const other = await write(h, { path: "other:/file.md", text: "duplicate prose" }, local);
  const ref = "A" + first.id, saved = read(h, ref, local);
  mark(h, saved, local);
  h.store.run("DELETE FROM reading");
  h.tables.person.add({ id: "viewer", salt: "synthetic", at: 1 });
  h.store.run("INSERT INTO granted(person,zone,level,at,by) VALUES('viewer','core',4,1,'user')");
  const viewer = { name: "viewer", person: "viewer", trust: "member" };
  assert.equal((await context.places(h, first.id, viewer)).duplicates.length, 0);
  const result = await context.places(h, first.id, local);
  assert.equal(result.duplicates[0].entry, other.id);
  assert.equal(result.readers[0].reader, "user");
  assert.deepEqual(h.tx(() => context.erase(h, first.id, 1)), [saved.digest]);
  assert.equal(file(h, local, ref + "@1"), undefined);
  assert.equal(read(h, "A" + other.id, local).text, "duplicate prose");
  assert.equal(h.read("search", { q: "duplicate", zone: "core" }).length, 0);
  assert.deepEqual(h.tx(() => context.erase(h, first.id, 1)), []);
});

async function stage(h, path, data) {
  const digest = hash("sha256", data), bytes = Buffer.byteLength(data);
  await upload(h, { who: "user", device: "here", boundary: "" }, digest, data, { length: bytes, bytes });
  return { path, digest: "sha256:" + digest, bytes };
}
test("S29 an exported history round trips in order without erased bodies; bad hashes and quota refuse the whole import", async t => {
  const h = board(t), target = board(t), path = "core:/case.md";
  let now = 1234;
  h.now = () => ++now;
  const one = await write(h, { path, text: "first", why: "begin" }, local);
  await write(h, { path, text: "forget me", why: "erase", base: 1 }, local);
  await write(h, { path, text: "third", why: "restore", base: 2 }, local);
  h.tx(() => context.erase(h, one.id, 2));
  await write(h, { path: "other:/secret", text: "outside" }, local);
  const out = await exportVault(h, "core", local);
  assert.equal(out.files.length, 2);
  assert.doesNotMatch(out.manifest, /forget me|outside/);
  const files = [];
  for (const f of out.files) files.push(await stage(target, f.path, await h.objects.get(f.digest.slice(7))));
  const load = async (manifest, zone = "other") => importVault(target, zone,
    { name: "archive", files: [...files, await stage(target, "manifest.json", manifest)] }, local);
  await assert.rejects(load(out.manifest.replace(out.files[0].digest.slice(7), "0".repeat(64))), /digest|object/);
  assert.equal(target.store.value("SELECT count(*) FROM artifact"), 0);
  target.tables.zone.set("other", { room: 0 });
  await assert.rejects(load(out.manifest), /full/);
  assert.equal(target.store.value("SELECT count(*) FROM version"), 0);
  target.tables.zone.set("other", { room: 2 });
  await load(out.manifest);
  const versions = db => db.store.all('SELECT n,state,"by",why,at,digest,erased FROM version WHERE entry=? ORDER BY n', one.id);
  assert.deepEqual(versions(target), versions(h));
  assert.equal(read(target, "other:/case.md", local).text, "third");
  assert.equal(read(target, "other:/case.md@1", local).text, "first");
  assert.throws(() => read(target, "other:/case.md@2", local), /no file/);
  await assert.rejects(load(out.manifest), /already|occupied/);
});

test("E8b quota thins only replaced large versions, never a head, basis or pending proposal", async t => {
  const h = board(t), path = "core:/large.txt";
  h.tables.zone.set("core", { room: 1 });
  const data = n => { const bytes = Buffer.alloc(370000); bytes[0] = n; return bytes; };
  async function add(n, base, propose) {
    const { digest, bytes } = await stage(h, "large.txt", data(n));
    return write(h, { path, digest: digest.slice(7), bytes, base, propose }, { ...local, end: undefined });
  }
  await add(1);
  await add(2, 1);
  h.store.run("DELETE FROM pin WHERE holder LIKE 'brought/%'");
  await add(3, 2, true);
  assert.equal(h.store.value("SELECT count(*) FROM version WHERE thin IS NOT NULL AND n=1"), 1);
  await assert.rejects(add(4, 2), /full/);
  assert.equal(h.store.value("SELECT count(*) FROM version WHERE n>1 AND thin IS NULL"), 2);
});
