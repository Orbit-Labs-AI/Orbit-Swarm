import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { duplexPair } from "node:stream";
import { kernel, person, root } from "./kernel.mjs";
import { openZone } from "../modules/zone.mjs";
import { Peers } from "../modules/peer.mjs";
import { talks } from "../modules/context/talk.mjs";
import { index } from "../modules/search.mjs";

function seedTalk(t, h) {
  openZone(h, "core", h.ledger ? { home: h.ledger.id } : {});
  const at = h.now();
  h.tx(() => {
    h.tables.person.add({ id: "bob", title: "Bob", at, salt: "b" });
    h.tables.granted.add({ person: "bob", zone: "core", level: 3, by: "user", at });
    h.tables.person.add({ id: "admin", title: "Admin", at, salt: "a" });
    h.tables.granted.add({ person: "admin", zone: "*", level: 5, by: "user", at });
  });
  const dir = fs.mkdtempSync(path.join(root, "ctx-r5-"));
  const piDir = path.join(dir, "pi");
  fs.mkdirSync(piDir, { recursive: true });
  fs.writeFileSync(path.join(piDir, "t1.jsonl"),
    JSON.stringify({ type: "session", id: "t1", timestamp: new Date(at).toISOString(), cwd: dir }) + "\n" +
    JSON.stringify({ type: "message", timestamp: new Date(at + 1000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "alpha importer discussion" }] } }) + "\n");
  h.live.talkDirs = { pi: piDir };
  person(h, "w1", { zone: "core", state: "working", person: "bob", trust: "member", harness: "pi", pi: "t1" });
  h.tables.post.add({ session: "w1", zone: "core", role: "build", state: "held", since: at });
  h.tx(() => {
    h.store.run("INSERT INTO shift(session,n,kind,state,harness,talk,writer,read,told,began) VALUES(?,?,?,?,?,?,?,?,?,?)",
      "w1", 1, "work", "open", "pi", "t1", 1, 0, 0, at);
  });
  return {
    bob: { name: "bob", person: "bob", trust: "member", proof: "device" },
    w1: { name: "w1", person: "bob", trust: "member", zone: "core" },
    admin: { name: "admin", person: "admin", trust: "member", proof: "device" },
  };
}

test("E5 hub.read('talks'/'recentTalks'/'recording') work for authorized non-owner members, sessions and admins", async t => {
  const h = kernel(t);
  const { bob, w1, admin } = seedTalk(t, h);
  const bobFound = await h.read("talks", { words: "importer" }, bob);
  assert.equal(bobFound.rows.length, 1, "zone work human bob must find w1 talk through hub.read('talks')");
  const selfFound = await h.read("talks", { words: "importer" }, w1);
  assert.equal(selfFound.rows.length, 1, "session w1 must find its own talk through hub.read('talks')");
  const adminFound = await h.read("recentTalks", {}, admin);
  assert.ok(adminFound.rows.some(r => r.id === "t1"), "global admin must list swarm talks");
  const bobRead = await h.read("recording", { id: "here/pi/t1" }, bob);
  assert.equal(bobRead.rows.length, 1, "zone work human bob must read w1 recording");
});

test("E5 remote peer talks query allows authorized non-owner human members", { timeout: 5000 }, async t => {
  const a = kernel(t), b = kernel(t);
  new Peers(a, { id: "home" });
  new Peers(b, { id: "away", seed: "home" });
  const [x, y] = duplexPair();
  await Promise.all([a.peer.attach(x, { dial: true }), b.peer.attach(y)]);
  await b.ledger.wait("home", 1);
  const at = a.now();
  const dir = fs.mkdtempSync(path.join(root, "ctx-r5-peer-"));
  const piDir = path.join(dir, "pi");
  fs.mkdirSync(piDir, { recursive: true });
  fs.writeFileSync(path.join(piDir, "t1.jsonl"),
    JSON.stringify({ type: "session", id: "t1", timestamp: new Date(at).toISOString(), cwd: dir }) + "\n" +
    JSON.stringify({ type: "message", timestamp: new Date(at + 1000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "alpha importer discussion" }] } }) + "\n");
  a.live.talkDirs = { pi: piDir };
  openZone(a, "core", { home: "home" });
  await a.live.helm.propose(() => {
    a.tables.person.add({ id: "bob", title: "Bob", at, salt: "synthetic" });
    a.tables.granted.add({ person: "bob", zone: "core", level: 3, by: "user", at });
  });
  person(a, "w1", { zone: "core", state: "working", person: "bob", trust: "member", harness: "pi", pi: "t1", machine: "home" });
  await b.ledger.wait(a.ledger.group, a.ledger.seq(a.ledger.group));
  await b.ledger.wait("home", a.ledger.seq("home"));
  const bob = { name: "bob", person: "bob", trust: "member", proof: "device" };
  assert.equal((await talks(a, { words: "importer", machine: "home", harness: "pi" }, bob)).rows.length, 1, "source");
  assert.ok(b.tables.session.get("w1")?.zone === "core", "replica");
  const res = await talks(b, { words: "importer", machine: "home", harness: "pi" }, bob);
  assert.equal(res.missing.length, 0, "authorized human bob must not be rejected on remote peer");
  assert.equal(res.rows.length, 1, "bob should receive remote peer w1 talk");
  assert.equal((await b.read("talks", { words: "importer", machine: "home", harness: "pi" }, bob)).rows.length, 1);
  assert.equal((await b.read("recording", { id: "home/pi/t1" }, bob)).rows.length, 1);
  await a.live.helm.propose(() => a.store.run("DELETE FROM granted WHERE person='bob'"));
  await b.ledger.wait(a.ledger.group, a.ledger.seq(a.ledger.group));
  await assert.rejects(async () => b.read("recording", { id: "home/pi/t1" }, bob), /no conversation|there is no|permission/);
});

test("S26 hub.read('search') exact path lookup works for local owner (view.caller/hub.access both undefined)", async t => {
  const h = kernel(t);
  openZone(h, "core", {});
  const owner = { name: "user", person: "user", trust: "own", role: "user", proof: "terminal" };
  const d1 = await h.modules.context.write(h, { path: "core:/old.md", text: "Unique body text" }, owner);
  await h.do("file.set", { words: ["A" + d1.id], options: { to: "core:/new.md" } }, owner);
  h.tx(() => index(h, "artifact/" + d1.id));
  const ownerFound = h.read("search", { words: "core:/old.md" }, owner);
  assert.equal(ownerFound.length, 1, "owner exact path lookup must follow moved redirect just like scoped members");
  assert.equal(ownerFound[0].ref, "artifact/" + d1.id);
});
