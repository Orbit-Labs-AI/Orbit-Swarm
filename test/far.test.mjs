import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { kernel, root } from "./kernel.mjs";
import { closeFar, far, checkpoint } from "../core/far.mjs";
import { delivery } from "../core/requests.mjs";
import { local, reading } from "../core/rights.mjs";

const caller = { name: "reader", person: "reader", trust: "member" };

test("S85 a large log is copied off-thread, reset by the sole writer and finished before shutdown", async t => {
  const h = kernel(t, path.join(root, "checkpoint.db"));
  t.mock.getter(h.store, "needsCheckpoint", () => true);
  h.tables.zone.add({ id: "docs", title: "Docs", opened: 1 });
  const reads = t.mock.method(h.store, "get");
  const pending = checkpoint(h);
  const closing = closeFar(h);
  const [result] = await Promise.all([pending, closing]);
  assert.equal(result.busy, 0);
  assert.equal(result.log, 0);
  assert.equal(reads.mock.calls.filter(c => c.arguments[0] === "PRAGMA wal_checkpoint(TRUNCATE)").length, 1);
  assert.equal(h.tables.zone.get("docs").title, "Docs");
});

test("K7 the long reader knows program types and custom types added after it starts", async t => {
  const h = kernel(t, path.join(root, "types.db"));
  await h.start();
  const list = () => far(h, "types", { board: "task", all: true }, local);
  assert.ok((await list()).rows.some(row => row.id === "build"));
  const { actions } = await import("../modules/type/approval.mjs");
  actions.add(h, { board: "task", id: "new-build", title: "Build again", base: "build",
    differs: "a new build", about: "Build again", fields: {} }, {}, local);
  assert.ok((await list()).rows.some(row => row.id === "new-build"));
});

test("M1.5 K7 a long read uses the caller's window and a revoked in-flight result is discarded", async t => {
  const h = kernel(t, path.join(root, "long.db"));
  t.after(() => closeFar(h));
  h.tables.person.add({ id: "reader", at: 1, salt: "test" });
  h.tables.granted.add({ person: "reader", zone: "docs", level: 1, by: "user", at: 1 });
  for (const zone of ["docs", "lab"]) {
    h.tables.zone.add({ id: zone, title: zone, opened: 1 });
    h.tables.session.add({ name: zone, zone, role: "reader", state: "idle", since: 1 });
    h.tables.post.add({ session: zone, zone, role: "reader", state: "held", since: 1 });
  }
  const places = who => far(h, "posts", {}, who).then(rows => rows.map(p => p.zone).sort());
  assert.deepEqual(await places(caller), ["docs"]);
  assert.deepEqual(await places(local), ["docs", "lab"]);
  const page = { ...caller, page: "local", surface: "web", proof: "device" };
  h.tables.local_page.add({ id: page.page, person: page.person, issuer: caller, pin: "test", until: h.now() + 60000 });
  assert.deepEqual(await places(page), ["docs"]);
  const signedOut = places(page);
  h.tables.local_page.drop(page.page);
  await assert.rejects(signedOut, { status: 403 });
  await assert.rejects(places(page), { status: 403 });
  const pending = places(caller);
  h.store.run("DELETE FROM granted WHERE person=?", caller.name);
  await assert.rejects(pending, { status: 403 });
  await assert.rejects(places(caller), { status: 404 });
  const c = await checkpoint(h);
  assert.equal(c.busy, 0);
  assert.equal(c.log, c.checkpointed);
});

test("K7 sessions that open, change and end while a long read runs take nothing away from who asked", async t => {
  const h = kernel(t, path.join(root, "busy.db"));
  t.after(() => closeFar(h));
  h.tables.person.add({ id: "reader", at: 1, salt: "test" });
  h.tables.granted.add({ person: "reader", zone: "docs", level: 1, by: "user", at: 1 });
  h.tables.zone.add({ id: "docs", title: "docs", opened: 1 });
  let n = 0;
  for (const who of [local, caller]) for (const meanwhile of [
    () => h.tables.session.add({ name: "one" + ++n, zone: "docs", role: "reader", state: "starting", since: 1 }),
    () => h.tables.session.set("one" + n, { state: "working" }),
    () => h.tables.granted.put({ person: "reader", zone: "docs", level: 2, by: "user", at: 1 }),
    () => h.tables.session.set("one" + n, { state: "closed", ended: 2 })
  ]) {
    const pending = far(h, "posts", {}, who);
    meanwhile();
    assert.deepEqual(await pending, []);
  }
});

test("K7 whoever previews a member gets a refusal, not a break, when that member is cut or loses his last zone meanwhile", async t => {
  const h = kernel(t, path.join(root, "preview.db")), ops = { name: "ops", person: "ops", trust: "member", proof: "device" };
  t.after(() => closeFar(h));
  h.tables.zone.add({ id: "docs", title: "Docs", opened: 1 });
  for (const [id, level] of [["alice", 1], ["ops", 5]]) {
    h.tables.person.add({ id, salt: "s", at: 1 });
    h.tables.granted.add({ person: id, zone: "docs", level, by: "user", at: 1 });
  }
  const valid = reading(h, { ...local, as: "alice" }), send = delivery(h, { ...local, as: "alice" }, { destroyed: false });
  assert.equal(send(() => valid()), true);
  const pending = far(h, "posts", {}, { ...ops, as: "alice" });
  h.store.run("DELETE FROM granted WHERE person = 'alice'");
  await assert.rejects(pending, { status: 403 });
  h.tables.person.set("alice", { state: "cut", cut: 2 });
  assert.equal(valid(), false);
  assert.throws(() => send(() => "ok"), { status: 403 });
});

test("K7 a cancelled read cannot answer or break the next run", async t => {
  const h = kernel(t, path.join(root, "abort.db"));
  t.after(() => closeFar(h));
  const controller = new AbortController();
  const next = far(h, "posts", {}, local, { signal: controller.signal });
  controller.abort();
  await assert.rejects(next, { name: "AbortError" });
  assert.deepEqual(await far(h, "posts", {}, local), []);
  await closeFar(h);
  assert.equal(h.live.far, undefined);
});
