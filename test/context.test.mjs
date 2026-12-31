import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Readable } from "node:stream";
import { root } from "./kernel.mjs";
import { Store } from "../core/store.mjs";
import { Objects } from "../core/object.mjs";

const day = 86400000, mb = 1024 ** 2;
function board(t) {
  const home = fs.mkdtempSync(root + "/objects-"), store = new Store(home + "/db");
  t.after(() => store.close());
  let at = day;
  const hub = { store, now: () => at, modules: {}, live: {} };
  const objects = new Objects(hub);
  return { objects, store, home, advance: () => at += day + 1 };
}

test("E8 finishing one upload cannot release the other writer of the same bytes", async t => {
  const { objects } = board(t), data = Buffer.alloc(70000, 7);
  const ready = Promise.withResolvers(), release = Promise.withResolvers();
  const write = fs.promises.writeFile;
  let calls = 0;
  t.mock.method(fs.promises, "writeFile", async (...args) => {
    if (!calls++) { ready.resolve(); await release.promise; }
    return write(...args);
  });
  const slow = objects.put(data);
  await ready.promise;
  try {
    const digest = await objects.put(data);
    assert.ok(objects.writing.has(digest));
  } finally { release.resolve(); await slow; }
  assert.equal(objects.writing.size, 0);
});

test("E8 inline content is part of the commit; every replica checks the frame before advancing", async t => {
  const { store, objects } = board(t), peer = board(t);
  const input = "First\n一\n", raw = Buffer.alloc(65536, 98);
  const digest = objects.now(input);
  assert.equal(await objects.put(Readable.from(["First\n", "一\n"])), digest);
  assert.equal((await objects.get(digest)).toString(), input);
  const packed = objects.now(raw), frame = objects.frame(packed);
  assert.equal(frame.form, 1);
  assert.equal(frame.bytes, raw.length);
  assert.throws(() => objects.now(Buffer.alloc(65537)), /64/);
  assert.equal(store.value("SELECT count(*) FROM object"), 2);
  const replicate = frame => peer.store.tx(() => {
    peer.objects.accept(frame, { holder: "line/1" });
    peer.store.exec("PRAGMA user_version = 1");
  });
  assert.throws(() => replicate({ ...frame, bytes: 2 }), /SHA-256/);
  assert.equal(peer.store.value("PRAGMA user_version"), 0);
  assert.equal(peer.store.value("SELECT count(*) FROM object"), 0);
  replicate(frame);
  replicate(frame);
  assert.equal(peer.store.value("SELECT count(*) FROM object"), 1);
  assert.ok((await peer.objects.get(packed)).equals(raw));
  store.run("UPDATE object SET body = ? WHERE digest = ?", Buffer.from("bad"), digest);
  await assert.rejects(objects.get(digest), /damaged/);
  assert.throws(() => store.exec("DELETE FROM object"), /readonly/);
});

test("E8 reopening a board keeps the same stored inline and file bodies", async t => {
  const home = fs.mkdtempSync(root + "/restart-"), store = new Store(home + "/db");
  const objects = new Objects({ store, now: () => day });
  const small = objects.now("saved");
  const large = await objects.put(Buffer.alloc(70000, 74));
  store.close();
  const reopened = new Store(home + "/db");
  t.after(() => reopened.close());
  const next = new Objects({ store: reopened, now: () => day });
  assert.equal(next.inline(small).toString(), "saved");
  assert.equal((await next.get(large))[69999], 74);
});

test("E8 the oldest unchecked file is verified once per night; only a matching verified backup repairs it", async t => {
  const { objects, store, home, advance } = board(t);
  const body = Buffer.alloc(70000, 87), id = await objects.put(body, { holder: "outbox/51" });
  const copy = home + "/backups/latest";
  fs.mkdirSync(copy + "/objects/" + id.slice(0, 2), { recursive: true });
  fs.writeFileSync(copy + "/manifest.json", JSON.stringify({ at: day, tried: { ok: true } }));
  fs.writeFileSync(copy + "/objects/" + id.slice(0, 2) + "/" + id, body);
  fs.writeFileSync(objects.path(id), "bad");
  const first = await objects.sweep({ verify: true });
  assert.equal(first.verified, 1);
  assert.equal(first.repaired, 1);
  assert.equal(store.value("SELECT seen FROM object WHERE digest=?", id), 1);
  assert.ok((await objects.get(id)).equals(body));
  assert.equal((await objects.sweep({ verify: true })).verified, 0);
  advance();
  fs.writeFileSync(copy + "/objects/" + id.slice(0, 2) + "/" + id, Buffer.alloc(body.length, 48));
  fs.unlinkSync(objects.path(id));
  const result = await objects.sweep({ verify: true });
  assert.equal(result.missing, 1);
  assert.ok(!fs.existsSync(objects.path(id)));
});

test("S84 a copy holds the old body until the last concurrent snapshot has its own pins", async t => {
  const { objects, advance } = board(t);
  const digest = objects.now("old head");
  const first = objects.hold(), second = objects.hold();
  advance();
  first();
  first();
  await objects.sweep();
  assert.equal(objects.inline(digest).toString(), "old head");
  second();
  await objects.sweep();
  assert.deepEqual(objects.missing([digest]), [digest]);
});

test("E8 a private file is verified even after a cache hit, and a bad copy is quarantined", async t => {
  const { objects, home } = board(t), bytes = Buffer.alloc(65537, 80);
  const digest = await objects.put(bytes), target = home + "/objects/" + digest.slice(0, 2) + "/" + digest;
  assert.equal(fs.statSync(target).mode & 0o077, 0);
  assert.ok((await objects.get(digest)).equals(bytes));
  fs.writeFileSync(target, "Other\n一\n");
  await assert.rejects(objects.get(digest), /missing/);
  assert.equal(fs.existsSync(target), false);
  assert.deepEqual(objects.missing([digest]), [digest]);
  assert.equal(fs.readdirSync(home + "/objects/bad").length, 1);
  await assert.rejects(objects.put(Readable.from(["wrong"]), { digest }), /SHA-256/);
  await assert.rejects(objects.get("../source"), /digest/);
  assert.equal(await objects.put(bytes, { digest }), digest);
  assert.ok((await objects.get(digest)).equals(bytes));
});

test("E8 one cache sweep frees chunks even when a chunk sorts before its parent", async t => {
  const { objects } = board(t);
  await objects.put([Buffer.alloc(8 * mb, 10), Buffer.alloc(2 * mb, 20)], { kept: false });
  await objects.sweep({ cacheRoom: 1024 });
  assert.ok(objects.room().copies <= 1024);
});

test("E8 only missing chunks are needed after a break; sweep preserves the outbox and follows parts", async t => {
  const { objects, store, advance } = board(t), peer = board(t), a = Buffer.alloc(8 * mb, 1), b = Buffer.alloc(2 * mb, 2);
  const digest = await objects.put([a, b], { holder: "outbox/51" });
  const parts = objects.parts(digest);
  assert.deepEqual(parts.map(x => x.bytes), [a.length, b.length]);
  await peer.objects.put(a, { holder: "upload/1" });
  assert.deepEqual(peer.objects.missing(parts.map(x => x.digest)), [parts[1].digest]);
  const read = await Array.fromAsync(objects.stream(digest, { from: a.length - 1, to: a.length + 1 }));
  assert.deepEqual([...Buffer.concat(read)], [1, 2]);
  advance();
  await objects.sweep();
  assert.equal((await objects.get(digest)).length, a.length + b.length);
  objects.free("outbox/51");
  await objects.sweep();
  await objects.sweep();
  assert.equal(store.value("SELECT count(*) FROM part"), 0);
  assert.equal(store.value("SELECT count(*) FROM object"), 0);
});

test("S84 sweep defers while the database copy fence is active and finishes once released", async t => {
  const { objects, store, advance } = board(t);
  const digest = objects.now("old");
  advance();
  const held = Promise.withResolvers();
  objects.hub.live.far = { fence: held };
  let finished = false;
  const run = objects.sweep().then(() => { finished = true; });
  for (let i = 0; i < 3; i++) await new Promise(setImmediate);
  assert.equal(finished, false);
  assert.equal(store.value("SELECT count(*) FROM object WHERE digest=?", digest), 1);
  objects.hub.live.far.fence = undefined;
  held.resolve();
  await run;
  assert.equal(finished, true);
  assert.equal(store.value("SELECT count(*) FROM object WHERE digest=?", digest), 0);
});

test("context.open() remarks lookup uses message_file PK and due queries use their partial indexes", async t => {
  const { kernel, person } = await import("./kernel.mjs");
  const { local, through } = await import("../core/rights.mjs");
  const { openZone } = await import("../modules/zone.mjs");
  const { write, open } = await import("../modules/context.mjs");
  const { send } = await import("../modules/message.mjs");
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  hub.store.run("INSERT INTO person(id, at, salt) VALUES ('alice', ?, 's')", hub.now());
  hub.store.run("INSERT INTO granted(person, zone, level, by, at) VALUES ('alice', 'core', 2, 'user', ?)", hub.now());
  const alice = { name: "alice", person: "alice", trust: "member" };

  const written = await write(hub, { path: "core:/spec.md", text: "hello world" }, local);
  const entryId = written.entry?.id ?? written.id;
  const verNum = written.version?.n ?? written.version ?? 1;
  const ref = `A${entryId}@${verNum}`;
  const msg = hub.tx(() => send(hub, { type: "note", from: local, to: ["@alice"], zone: "core", text: "See " + ref, files: [ref] }));

  // EXPLAIN QUERY PLAN for remarksFor must drive from message_file PK, never scanning message.
  const plan = hub.store.all(`EXPLAIN QUERY PLAN SELECT DISTINCT m.id FROM message_file mf
    CROSS JOIN message m ON m.id=mf.message
    WHERE mf.entry=? AND m.era IS NULL AND coalesce(m.state,'done') IN ('open','done')
    ORDER BY m.id DESC LIMIT 50`, entryId).map(r => r.detail).join(" | ");
  assert.match(plan, /SEARCH mf USING (COVERING )?PRIMARY KEY \(entry=\?\)/, "remarksFor must search message_file PK: " + plan);
  assert.doesNotMatch(plan, /SCAN (main\.)?message/, "remarksFor must never scan message table: " + plan);

  const ownerOpen = await open(hub, "core:/spec.md", local);
  assert.equal(ownerOpen.remarks.length, 1);
  assert.equal(ownerOpen.remarks[0].id, msg.id);

  const memberView = through(hub, alice);
  const memberOpen = await open(memberView, "core:/spec.md", alice);
  assert.equal(memberOpen.remarks.length, 1);
  assert.equal(memberOpen.remarks[0].id, msg.id);

  // Updating files removes old message_file entry via trigger.
  hub.store.run("UPDATE message SET files = NULL WHERE id = ?", msg.id);
  const afterClear = await open(hub, "core:/spec.md", local);
  assert.equal((afterClear.remarks ?? []).length, 0);

  // Verify due context.due and due notice.wake use their dedicated due partial indexes.
  for (const [modName, dueName] of [["context", "context.due"], ["human", "notice.wake"]]) {
    const def = hub.modules[modName].due[dueName];
    const step = "due " + dueName;
    const duePlan = hub.store.all(
      `EXPLAIN QUERY PLAN SELECT * FROM ${def.table} INDEXED BY "${step}" WHERE (${def.open}) AND NOT EXISTS (SELECT 1 FROM stuck WHERE step = ? AND what = id) ORDER BY ${def.at} LIMIT 1`,
      step
    ).map(r => r.detail).join(" | ");
    assert.match(duePlan, new RegExp(`USING INDEX ${step.replace(".", "\\.")}`), step + " must use its partial index: " + duePlan);
  }
});
