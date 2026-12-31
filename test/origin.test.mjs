import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { read, of, inherit, readers, clean, related } from "../core/origin.mjs";
import { check, second } from "../core/guard.mjs";
import { fixture, writer, owner } from "./guard/fixture.mjs";

test("S95 direct and partial outside reads mark only one step; helpers and handovers inherit durable incomplete marks", async t => {
  const { hub } = await fixture(t);
  const ref = "web:example.org";
  hub.tx(() => {
    read(hub, writer, { via: ref, how: "part", origin: 0 });
    read(hub, "forward", { via: "message:1", origin: 1 });
    inherit(hub, "writer", "child");
    inherit(hub, "child", "after");
  });
  assert.equal(of(hub, "forward").n, 0);
  assert.deepEqual(of(hub, "after").sources, [ref]);
  assert.equal(check(hub, { text: "A note.", from: { ...writer, origin: of(hub, "after") } }).origin, 1);
  assert.equal((await readers(hub, ref, {})).rows.length, 1);
  hub.tx(() => { for (let i = 1; i <= 64; i++) read(hub, "child", { via: "web:entry" + i, origin: 0 }); });
  assert.equal(of(hub, "child").incomplete, true);
  assert.equal(of(hub, "child").sources.length, 64);
  hub.store.run("DELETE FROM trail");
  assert.equal(of(hub, "child").incomplete, true);
  assert.equal(await clean(hub, owner, { by: "child", ref, zone: "test", version: 1, sources: [ref] }), true);
  assert.equal(of(hub, "child").incomplete, true);
  assert.equal(await clean(hub, owner, "child"), true);
  assert.equal(of(hub, "child").n, 0);
});

test("S95 only an exact known host exempts the outside mark; missing reports still require a person", async t => {
  const { hub } = await fixture(t);
  hub.setTo("guardKnown", ["docs.example.org"]);
  const input = { text: "Usage help", from: writer, where: "file" };
  assert.equal(check(hub, { ...input, source: "web:docs.example.org" }).origin, null);
  assert.equal(check(hub, { ...input, source: "web:docs.example.org.invalid" }).origin, 0);
  hub.tx(() => read(hub, writer, { via: "web:docs.example.org", origin: 0 }));
  assert.equal(of(hub, writer).n, 0);
  hub.tx(() => read(hub, writer, { incomplete: true }));
  assert.equal(of(hub, writer).incomplete, true);
  assert.equal(check(hub, { ...input, from: { ...writer, origin: of(hub, writer) } }).origin, 1);
});

test("M3 sender ancestry and handover are disqualifying, unrelated branches are not", async t => {
  const { hub } = await fixture(t);
  hub.store.exec("CREATE TABLE session(name TEXT PRIMARY KEY,parent TEXT,after TEXT);");
  hub.store.exec("INSERT INTO session VALUES('lead',NULL,NULL),('left','lead','later'),('later',NULL,NULL),('right','lead',NULL),('child','later',NULL)");
  hub.tables.session = { get: name => hub.store.get("SELECT * FROM session WHERE name=?", name) };
  assert.equal(related(hub, "left", "right"), false);
  assert.equal(related(hub, "left", "child"), true);
  assert.equal(related(hub, "lead", "later"), true);
});

test("S95 changed input cannot consume a second yes; rollback leaves the grant, use is once", async t => {
  const { hub, act, show } = await fixture(t);
  const caller = { ...writer, key: "submit", end: "device", origin: { n: 1, sources: ["web:example.org"] } };
  const run = (args, by = caller) => second(hub, by, { name: "issue.send", far: true }, args);
  const args = { target: "example/project", text: "Report" };
  const pending = hub.tx(() => run(args));
  assert.equal(hub.tx(() => run(args)).case, pending.case);
  assert.equal(hub.tables.hold.count(), 1);
  assert.throws(() => hub.tx(() => run({ ...args, text: "Changed" })), /changed/);
  assert.match(show(pending.case).text, /Report/);
  act("pass", { id: "G" + pending.case });
  assert.notEqual(hub.tx(() => run(args, { ...caller, end: "another" })).case, pending.case);
  assert.throws(() => hub.tx(() => { assert.equal(run(args), undefined); throw Error("rolled back"); }), /rolled back/);
  assert.equal(hub.tx(() => run(args)), undefined);
  assert.equal(hub.tx(() => run(args)).case, pending.case);
  assert.equal(hub.tables.hold.get(pending.case).state, "used");
});
