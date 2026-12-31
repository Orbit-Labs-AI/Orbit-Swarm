import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { paired } from "./paired.mjs";
import { local } from "../core/rights.mjs";
import { kernel, person, speaker } from "./kernel.mjs";
import { openZone } from "../modules/zone.mjs";
import { uploadSQL, head, upload } from "../modules/context/upload.mjs";
import { memberUsed } from "../modules/context/room.mjs";
import { erase } from "../modules/context/history.mjs";

const alice = { device: "one", who: "a", boundary: "" };
const bytes = Buffer.from("use this"), digest = hash("sha256", bytes);
function staged(t) {
  const hub = kernel(t);
  hub.store.declare(uploadSQL);
  return hub;
}
test("E7b one upload grants only its authenticated sender, isolation boundary and device a day", async t => {
  const hub = staged(t), grant = { bytes: bytes.length, digest };
  let clock = 1000;
  hub.now = () => clock;
  assert.equal(head(hub, alice, digest), null);
  await assert.rejects(upload(hub, alice, digest, bytes, { length: 8, bytes: 8, quota: 7 }), { code: "full" });
  assert.deepEqual(await upload(hub, alice, digest, bytes, { length: 8, bytes: 8 }), grant);
  assert.deepEqual(head(hub, alice, digest), grant);
  for (const diff of [{ who: "b" }, { device: "two" }, { boundary: "other" }])
    assert.equal(head(hub, { ...alice, ...diff }, digest), null);
  clock += 86400000;
  assert.equal(head(hub, alice, digest), null);
  assert.deepEqual(head(hub, { ...alice, readable: () => 8 }, digest), grant);
});

test("E8 resumable offsets and reservations survive a pause; competing writes cannot both advance", async t => {
  const hub = staged(t);
  const send = (offset, text, length = 8) => upload(hub, alice, digest, Buffer.from(text), { offset, bytes: text.length, length, quota: 8 });
  const race = await Promise.allSettled([send(0, "use "), send(0, "use ")]);
  assert.deepEqual(race[0].value, { offset: 4 });
  assert.equal(race[1].reason?.code, "clash");
  assert.equal(race[1].reason?.offset, 4);
  assert.deepEqual(head(hub, alice, digest), { offset: 4 });
  assert.equal(head(hub, { ...alice, who: "b" }, digest), null);
  const other = hash("sha256", "more");
  await assert.rejects(upload(hub, alice, other, "more", { bytes: 4, length: 4, quota: 8 }), { code: "full" });
  async function* lost() { yield Buffer.from("th"); throw Error("disconnected"); }
  await assert.rejects(upload(hub, alice, digest, lost(), { offset: 4, bytes: 4, length: 8 }), /disconnected/);
  assert.deepEqual(head(hub, alice, digest), { offset: 4 });
  await assert.rejects(send(4, "this", 9), { code: "clash" });
  await assert.rejects(send(4, "that"), { code: "content" });
  assert.equal(head(hub, alice, digest), null);
  await send(0, "use ");
  assert.deepEqual(await send(4, "this"), { bytes: 8, digest });
  assert.ok((await hub.objects.get(digest)).equals(bytes));
  await upload(hub, alice, other, "more", { bytes: 4, length: 4, quota: 8 });
});

test("M4.6 the leader serializes competing zone writers and charges staged content once", async t => {
  const { a, b } = await paired(t);
  await a.live.helm.propose(() => a.setTo("memberDisk", 100 / 1024 ** 3));
  await b.ledger.reached(a.ledger.vector(), { ms: 1500 });
  const write = (hub, where, text) => hub.do("write", { args: { where, text } }, local);
  const race = await Promise.allSettled([write(a, "core:/one.txt", "a".repeat(60)), write(b, "pzone:/two.txt", "b".repeat(60))]);
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(race.find(r => r.status === "rejected").reason.code, "full");
  const data = Buffer.alloc(35, 0), digest = hash("sha256", data);
  const scope = { device: "a", who: "user", boundary: "" }, size = { bytes: data.length, length: data.length };
  await upload(a, scope, digest, data, size);
  await assert.rejects(upload(a, scope, digest, Buffer.alloc(data.length, 9), size), { code: "content" });
  assert.equal(head(a, scope, digest).bytes, data.length);
  await assert.rejects(write(b, "pzone:/over.txt", "extra text"), { code: "full" });
  await a.do("write", { args: { where: "pzone:/ok.bin", source: { name: "ok.bin", digest: "sha256:" + digest, bytes: data.length } } }, local);
  assert.equal(memberUsed(b, "user"), 95);

  // When follower b loses its link to leader a, owner can still write within local quota in b's homed zone,
  // while non-owner member writes still require the leader to reserve storage.
  await a.live.helm.propose(() => {
    a.setTo("memberDisk", 5);
    a.tables.person.add({ id: "alice", title: "Alice", state: "open", at: a.now(), salt: "a" });
    a.tables.granted.add({ person: "alice", zone: "pzone", level: 3, by: "user", at: a.now() });
  });
  await b.ledger.reached(a.ledger.vector(), { ms: 1500 });
  for (const link of [...b.peer.links.values()]) link.close();
  for (const link of [...a.peer.links.values()]) link.close();
  const offlineOwn = await b.do("write", { args: { where: "pzone:/offline-own.md", text: "written offline on b" } }, local);
  assert.equal(offlineOwn.path, "pzone:/offline-own.md");
  assert.equal((await b.do("read", { args: { what: ["pzone:/offline-own.md"] } }, local)).text, "written offline on b");
  const alice = { name: "alice", person: "alice", trust: "member", role: "member" };
  await assert.rejects(b.do("write", { args: { where: "pzone:/offline-alice.md", text: "blocked" } }, alice), { code: "away", status: 503 });
});

test("M4.6 withheld and proposed versions count toward storage and the editing rate", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const actor = speaker(hub, person(hub, "writer"));
  const path = "core:/one.txt";
  const entry = await hub.modules.context.write(hub, { path, text: "first" }, local);
  await hub.do("guard.hold", { args: { who: actor.name, why: "review" } }, local);
  const change = text => hub.modules.context.write(hub, { path, text, base: 1, propose: true }, actor);
  const held = await change("pending");
  assert.equal(held.cause, "guard");
  assert.equal(memberUsed(hub, actor.person), 12);
  await hub.do("guard.free", { args: { who: actor.name, why: "checked" } }, local);
  for (let i = 1; i < 30; i++) await change("version " + i);
  await assert.rejects(change("not yet"), /changes to others/);
  assert.equal(hub.tables.artifact.get(entry.id).version, 1);
});

test("M4.6 logical per-person storage charges duplicates, agents, concurrent upload races, retries and credits drop/erase once", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {});
  const at = hub.now();
  hub.tx(() => {
    hub.tables.person.add({ id: "alice", title: "Alice", at, salt: "a" });
    hub.tables.device.add({ id: "dev-a", person: "alice", state: "open", kind: "node", pin: "pin-a", at });
    hub.tables.granted.add({ person: "alice", zone: "core", level: 3, by: "user", at });
    hub.tables.person.add({ id: "bob", title: "Bob", at, salt: "b" });
    hub.tables.device.add({ id: "dev-b", person: "bob", state: "open", kind: "node", pin: "pin-b", at });
    hub.tables.granted.add({ person: "bob", zone: "core", level: 3, by: "user", at });
  });
  const aBot = person(hub, "alice-bot", { zone: "core", person: "alice", end: "dev-a", state: "blocked", trust: "member" });
  hub.tx(() => hub.tables.post.add({ session: aBot.name, zone: "core", role: "build", state: "held", since: at }));
  const aliceCaller = { name: "alice", person: "alice", trust: "member", proof: "device", end: "dev-a" };
  const aliceAgent = { name: aBot.name, person: "alice", trust: "member", zone: "core", end: "dev-a" };
  const bobCaller = { name: "bob", person: "bob", trust: "member", proof: "device", end: "dev-b" };
  const text = "x".repeat(40); // 40 bytes
  hub.setTo("memberDisk", 100 / 1024 ** 3); // 100 bytes per person

  // Two identical-digest versions count twice for the same person (including agent write); retry by call key does not double-count.
  const first = await hub.do("write", { key: "w1", args: { where: "core:/a1.md", text } }, aliceCaller);
  const retry = await hub.do("write", { key: "w1", args: { where: "core:/a1.md", text } }, aliceCaller);
  assert.equal(retry.id, first.id);
  assert.equal(memberUsed(hub, "alice"), 40);
  const second = await hub.do("write", { key: "w2", args: { where: "core:/a2.md", text } }, aliceAgent);
  assert.equal(memberUsed(hub, "alice"), 80);
  // Third identical write (total 120 > 100) fails 507 for Alice, upload > remaining 20 fails 507, while Bob's identical write counts independently.
  await assert.rejects(hub.do("write", { key: "w3", args: { where: "core:/a3.md", text } }, aliceCaller), { code: "full", status: 507 });
  const extra = Buffer.from("z".repeat(30)), extraDigest = hash("sha256", extra);
  await assert.rejects(upload(hub, { device: "dev-a", who: "alice", person: "alice", boundary: "" }, extraDigest, extra, { length: 30, bytes: 30 }), { code: "full", status: 507 });
  const bobWrite = await hub.do("write", { key: "b1", args: { where: "core:/b1.md", text } }, bobCaller);
  assert.equal(memberUsed(hub, "bob"), 40);
  assert.equal(memberUsed(hub, "alice"), 80);

  // Repeated erase credits one version once; drop credits the original author once.
  assert.deepEqual(hub.tx(() => erase(hub, "A" + first.id, 1)).length, 1);
  assert.equal(memberUsed(hub, "alice"), 40);
  assert.deepEqual(hub.tx(() => erase(hub, "A" + first.id, 1)), []);
  assert.equal(memberUsed(hub, "alice"), 40);
  await hub.do("file.drop", { key: "d1", args: { what: "A" + second.id, why: "done" } }, bobCaller);
  assert.equal(memberUsed(hub, "alice"), 0);
  assert.equal(memberUsed(hub, "bob"), 40);
  assert.deepEqual(hub.tx(() => erase(hub, "A" + second.id, 1)).length, 1);
  assert.equal(memberUsed(hub, "alice"), 0);

  // Race two concurrent uploads for Alice with room for only one (60 bytes each, limit 100).
  const p1 = Buffer.from("1".repeat(60)), d1 = hash("sha256", p1);
  const p2 = Buffer.from("2".repeat(60)), d2 = hash("sha256", p2);
  const scopeA = { device: "dev-a", who: "alice", person: "alice", boundary: "" };
  const race = await Promise.allSettled([
    upload(hub, scopeA, d1, p1, { length: 60, bytes: 60 }),
    upload(hub, scopeA, d2, p2, { length: 60, bytes: 60 })
  ]);
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
  const rejected = race.find(r => r.status === "rejected");
  assert.equal(rejected?.reason?.code, "full");
  assert.equal(rejected?.reason?.status, 507);
  // Sequential staged uploads in brought still count against memberDisk (60 + 60 > 100 -> 507), while committing the staged digest succeeds.
  const p3 = Buffer.from("3".repeat(60)), d3 = hash("sha256", p3);
  await assert.rejects(upload(hub, scopeA, d3, p3, { length: 60, bytes: 60 }), { code: "full", status: 507 });
  const winner = race.find(r => r.status === "fulfilled").value;
  const stagedWrite = await hub.do("write", { key: "w-staged", args: { where: "core:/staged.bin", source: { name: "staged.bin", digest: "sha256:" + winner.digest, bytes: 60 } } }, aliceCaller);
  assert.equal(memberUsed(hub, "alice"), 60);
  assert.ok(stagedWrite.id);
  // Bob still has 60 bytes remaining and can upload 60 bytes independently.
  const scopeB = { device: "dev-b", who: "bob", person: "bob", boundary: "" };
  assert.deepEqual(await upload(hub, scopeB, d2, p2, { length: 60, bytes: 60 }), { digest: d2, bytes: 60 });
  assert.ok(bobWrite.id);
});

test("M4.6 write --back restores a dropped A<id> through hub.do and enforces memberDisk for every restored author", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {});
  const at = hub.now();
  hub.tx(() => {
    hub.tables.person.add({ id: "alice", title: "Alice", at, salt: "a" });
    hub.tables.device.add({ id: "dev-a", person: "alice", state: "open", kind: "node", pin: "pin-a", at });
    hub.tables.granted.add({ person: "alice", zone: "core", level: 3, by: "user", at });
    hub.tables.person.add({ id: "bob", title: "Bob", at, salt: "b" });
    hub.tables.device.add({ id: "dev-b", person: "bob", state: "open", kind: "node", pin: "pin-b", at });
    hub.tables.granted.add({ person: "bob", zone: "core", level: 3, by: "user", at });
  });
  const alice = { name: "alice", person: "alice", trust: "member", proof: "device", end: "dev-a" };
  const bob = { name: "bob", person: "bob", trust: "member", proof: "device", end: "dev-b" };
  hub.setTo("memberDisk", 100 / 1024 ** 3);
  const a1 = await hub.do("write", { key: "r-a1", args: { where: "core:/a1.md", text: "a".repeat(40) } }, alice);
  await hub.do("file.drop", { key: "r-d1", args: { what: "A" + a1.id, why: "retire" } }, bob);
  const selfRestored = await hub.do("write", { key: "r-self", args: { where: "A" + a1.id, back: 1, why: "restore" } }, alice);
  assert.equal(selfRestored.id, a1.id);
  assert.equal(memberUsed(hub, "alice"), 80);
  // Drop again (80B restored for Alice), fill Alice's quota with 60B, and verify Bob's cross-person restore is rejected 507.
  await hub.do("file.drop", { key: "r-d2", args: { what: "A" + a1.id, why: "retire again" } }, bob);
  await hub.do("write", { key: "r-a2", args: { where: "core:/a2.md", text: "b".repeat(60) } }, alice);
  await assert.rejects(hub.do("write", { key: "r-cross", args: { where: "A" + a1.id, back: 1, why: "restore" } }, bob), { code: "full", status: 507 });
  assert.equal(memberUsed(hub, "alice"), 60);
});
