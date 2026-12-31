import "./home.mjs";
import { hash } from "node:crypto";
import { upload } from "../modules/context/upload.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { paired } from "./paired.mjs";
import { kernel, person, speaker } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { moveHome, finishMove } from "../core/home.mjs";
import { openZone } from "../modules/zone.mjs";
import { skills } from "../surface/guides.mjs";

async function board(t) {
  const h = kernel(t);
  await h.start();
  openZone(h, "core", {}, "user");
  speaker(h, person(h, "reader", { state: "blocked", zone: "core" }));
  return h;
}

test("B4 all packaged skills are in the kit and a program skill reads by its immutable address", async t => {
  const h = await board(t);
  const kit = await h.do("kit.show", { args: { zone: "core", role: "build" } }, local);
  assert.deepEqual(kit.skills.map(s => s.name).sort(), skills().map(s => s.name).sort());
  const file = await h.do("read", { args: { what: ["program:/kit/skill/swarm-context/SKILL.md"] } }, local);
  assert.match(file.text, /^---\nname: swarm-context/);
  const path = "program:/kit/instruction/common.md";
  assert.equal(kit.instructions.find(i => i.name === "common").from, path);
  assert.match((await h.do("read", { args: { what: [path] } }, local)).text, /\{NAME\}/);
  assert.equal((await h.read("artifact", { what: [path] }, local)).type, "instruction");
  await assert.rejects(h.do("read", { args: { what: ["program:/kit/instruction/no-such-role.md"] } }, local), { status: 404 });
  await assert.rejects(h.do("read", { args: { what: ["program:/kit/skill/unknown/SKILL.md"] } }, local), { status: 404 });
});

test("P3 file list filters by human authors across beside proposals, dropped entries and scope boundaries", async t => {
  const h = await board(t), at = h.now();
  openZone(h, "docs", {}, "user");
  h.tx(() => {
    h.tables.person.add({ id: "bob", title: "Bob", at, salt: "b" });
    h.tables.granted.add({ person: "bob", zone: "core", level: 2, by: "user", at });
    h.tables.person.add({ id: "alice", title: "Alice", at, salt: "a" });
    h.tables.granted.add({ person: "alice", zone: "docs", level: 2, by: "user", at });
  });
  const bob = { name: "bob", person: "bob", trust: "member", proof: "device" };
  const alice = { name: "alice", person: "alice", trust: "member", proof: "device" };
  const one = await h.do("write", { args: { where: "core:/one.md", text: "first" } }, local);
  const two = h.modules.context.keep(h, { kind: "report", text: "second", title: "Report", session: "reader", zone: "core" }, "reader");
  const prop = await h.do("write", { args: { where: "core:/prop.md", text: "draft" } }, bob);
  assert.equal(prop.state, "beside");
  const files = async (args, who = local) => (await h.do("file.list", { args }, who)).rows.map(a => a.id);
  assert.deepEqual(await files({ agent: "@user" }), [one.id]);
  assert.deepEqual(await files({ agent: "reader" }), [two.id]);
  assert.deepEqual(await files({ agent: "@bob", beside: true }), [prop.id]);
  const gone = await h.do("write", { args: { where: "core:/gone.md", text: "old" } }, local);
  await h.do("file.drop", { args: { what: "A" + gone.id, why: "cleanup" } }, local);
  h.tables.artifact.set(gone.id, { by: "bob" });
  assert.deepEqual(await files({ agent: "@bob", dropped: true }), [gone.id]);
  await assert.rejects(files({ agent: "@bob" }, alice), { status: 404 });
  await assert.rejects(files({ agent: "@nobody" }), { status: 404 });
});

test("P18 a closed chapter rejects writes, declines and canary promotions", async t => {
  const h = await board(t), at = h.now(), path = "core:/plan.md";
  h.tx(() => {
    h.tables.person.add({ id: "bob", title: "Bob", at, salt: "b" });
    h.tables.granted.add({ person: "bob", zone: "core", level: 2, by: "user", at });
  });
  const bob = { name: "bob", person: "bob", trust: "member", proof: "device" };
  const a = await h.do("write", { args: { where: path, text: "first" } }, local);
  await h.do("write", { args: { where: path, text: "second", base: [1] } }, bob);
  h.tables.artifact.set(a.id, { era: "earlier" });
  const closed = e => e.status === 409 || e.code === "content" || e.status === 404;
  await assert.rejects(h.do("write", { args: { where: "A" + a.id, text: "later", base: [1] } }, local), closed);
  await assert.rejects(h.do("file.decline", { args: { what: "A" + a.id + "@2", why: "late" } }, local), closed);
  assert.equal(h.tables.artifact.get(a.id).version, 1);
  const sk = await h.do("write", { args: { where: "core:/kit/skill/demo/SKILL.md", text: "---\nname: demo\ndescription: test\n---\n# Demo\n" } }, bob);
  const acc = await h.do("file.accept", { args: { what: "A" + sk.id + "@1", why: "tried", share: 50 } }, local);
  h.tables.artifact.set(sk.id, { era: "earlier" });
  await assert.rejects(h.do("file.accept", { args: { what: "A" + sk.id + "@" + acc.version, share: 100 } }, local), closed);
});

test("E6 decision makes a readable entry and a message preserves a pinned heading", async t => {
  const h = await board(t);
  const actor = { ...local, zone: "core" };
  await h.do("decide", { args: { text: "Choose the reader", to: ["@reader"] } }, actor);
  const row = await h.do("read", { args: { what: ["core:decision"] } }, local);
  assert.match(row.text, /Choose the reader/);
  const link = "A" + row.id + "@1#M2";
  await h.do("send", { args: { type: "message/note", text: "Look here", to: ["@reader"], file: [link] } }, actor);
  assert.deepEqual(h.tables.message.first("ORDER BY id DESC").files, [link]);
});

test("P3 S21 standalone link trims trailing newline and file.undo commits multi-entry edits and drops in one keyed call", async t => {
  const h = await board(t);
  const link = await h.do("write", { args: { where: "core:/ref.url", type: "link", text: "https://example.org/spec\n" } }, local);
  assert.equal((await h.do("read", { args: { what: ["A" + link.id] } }, local)).data.url, "https://example.org/spec");
  const ada = speaker(h, person(h, "ada", { state: "idle", zone: "core" }));
  const a = await h.do("write", { args: { where: "core:/doc.md", text: "one\ntwo\nthree" } }, local);
  await h.do("write", { args: { where: "A" + a.id, base: [1], text: "ONE\ntwo\nthree" } }, ada);
  const b = await h.do("write", { args: { where: "core:/created.md", text: "temp" } }, ada);
  const undone = await h.do("file.undo", { key: "undo-ada", args: { who: "ada", since: 0, zone: "core" } }, local);
  assert.equal(undone.entries.length, 2);
  assert.equal((await h.do("read", { args: { what: ["A" + a.id] } }, local)).text, "one\ntwo\nthree");
  assert.ok(h.tables.artifact.get(b.id).gone != null);
});

async function addMember(hub, id, deviceId, grants) {
  const at = hub.now();
  await hub.live.helm.propose(() => hub.tx(() => {
    hub.tables.person.add({ id, title: id, at, salt: id });
    hub.tables.device.add({ id: deviceId, person: id, kind: "node", state: "open", pin: "pin-" + id, at });
    for (const [zone, level] of grants) hub.tables.granted.add({ person: id, zone, level, by: "user", at });
  }));
  return { name: id, person: id, role: "member", end: deviceId, trust: "member", proof: "device", external: true };
}

test("E8 write pzone:report --task T1 carries local reading base via readBase on two-hub updates", async t => {
  const { a, b, sync } = await paired(t);
  const alice = await addMember(a, "alice", "alice.desk", [["pzone", 4]]);
  await sync(a, b);
  const added = await b.do("task.add", { args: { title: "Write report", zone: "pzone" } }, local);
  const task = b.tables.task.get(added.id);
  await sync(b, a);
  const tRef = "T" + task.number;
  const v1 = await a.do("write", { key: "pr1", args: { where: "pzone:report", task: tRef, text: "# Report\nv1" } }, alice);
  assert.equal(v1.version, 1);
  const read1 = await a.do("read", { args: { what: ["A" + v1.id] } }, alice);
  a.modules.context.mark(a, read1, alice);
  const v2 = await a.do("write", { key: "pr2", args: { where: "pzone:report", task: tRef, text: "# Report\nv2" } }, alice);
  assert.equal(v2.version, 2);
});

test("E8 targetOf does not leak hidden isolated zone writer home for write, file.release, file.undo, vault.import", async t => {
  const { a, b, sync } = await paired(t);
  await a.do("zone.open", { words: ["psecret"], options: { home: "b", isolated: true } }, local);
  const charlie = await addMember(a, "charlie", "charlie.desk", [["core", 3]]);
  await sync(a, b);
  const halt = await b.do("halt", { args: { what: "psecret", why: "pause" } }, local);
  await sync(b, a);
  assert.equal(a.ledger.target(a.verbs.get("halt"), { off: true, id: halt.id }, charlie), "a");
  assert.equal(a.ledger.target(a.verbs.get("order"), { zone: "psecret", text: "probe" }, charlie), "a");
  assert.equal(a.ledger.target(a.verbs.get("write"), { where: "psecret:/top.md", text: "probe" }, charlie), "a");
  assert.equal(a.ledger.target(a.verbs.get("write"), { where: "psecret:doc", text: "probe" }, charlie), "a");
  assert.equal(a.ledger.target(a.verbs.get("file.release"), { what: "core:/x.md", to: "psecret:/top.md", why: "x" }, charlie), "a");
  assert.equal(a.ledger.target(a.verbs.get("file.undo"), { who: "ada", since: 0, zone: "psecret" }, charlie), "a");
  assert.equal(a.ledger.target(a.verbs.get("vault.import"), { zone: "psecret", from: { name: "archive", files: [] } }, charlie), "a");
});

test("E8 coverage and references replicate from the writer of the source entry", async t => {
  const { a, b, sync } = await paired(t);
  const target = await a.do("write", { args: { where: "core:/rules.md", text: "Rules" } }, local);
  await sync(a, b);
  const entry = await b.do("write", { args: { where: "pzone:/about.md", text: "See A" + target.id } }, local);
  await b.do("file.set", { args: { what: "A" + entry.id, covers: ["src/**"] } }, local);
  await sync(b, a);
  assert.equal(a.store.value("SELECT pattern FROM covered WHERE entry=?", entry.id), "src/**");
  assert.equal(a.store.value("SELECT source FROM named WHERE entry=?", target.id), "artifact/" + entry.id);
});

test("E8 two-hub staged upload write works when bytes were staged on receiving hub a", async t => {
  const { a, b, sync } = await paired(t);
  const alice = await addMember(a, "alice", "alice.desk", [["pzone", 4]]);
  await sync(a, b);
  const payload = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]);
  const digest = hash("sha256", payload);
  await upload(a, { device: alice.end, who: alice.name, person: alice.person, boundary: "" }, digest, payload, { length: payload.length, bytes: payload.length });
  const bin = await a.do("write", { key: "bin1", args: { where: "pzone:/data.bin", source: { name: "data.bin", digest: "sha256:" + digest, bytes: payload.length } } }, alice);
  assert.equal(bin.version, 1);
});

test("E8 two-hub vault.import works when archive objects were staged on receiving hub a", async t => {
  const { a, b, sync } = await paired(t);
  await sync(a, b);
  const obj = Buffer.from("imported");
  const oDigest = hash("sha256", obj);
  const manifest = Buffer.from(JSON.stringify({
    format: 1,
    entries: [{ place: "/imp.txt", name: null, title: "Imp", version: 1, versions: [
      { n: 1, state: "head", cause: null, base: null, other: null, went: null, kind: "doc", v: 1, extension: "txt",
        by: "user", at: 100000, ended: null, judge: null, why: "init", erased: null, thin: null, binary: 0,
        digest: oDigest, bytes: obj.length, data: {} }
    ] }]
  }));
  const mDigest = hash("sha256", manifest);
  await upload(a, { device: "a", who: "user", person: "user", boundary: "" }, mDigest, manifest, { length: manifest.length, bytes: manifest.length });
  await upload(a, { device: "a", who: "user", person: "user", boundary: "" }, oDigest, obj, { length: obj.length, bytes: obj.length });
  const imported = await a.do("vault.import", { key: "imp1", args: { zone: "pzone", from: { name: "archive", files: [
    { path: "manifest.json", digest: "sha256:" + mDigest, bytes: manifest.length },
    { path: "objects/" + oDigest, digest: "sha256:" + oDigest, bytes: obj.length }
  ] } } }, local);
  assert.equal(imported.entries.length, 1);
  assert.equal(b.tables.artifact.get(imported.entries[0]).digest, oDigest);
  assert.ok((await b.objects.get(oDigest)).equals(obj));
});

test("M4.6 #35820 two-hub context verbs route to the zone writer for members and preserve local read base", { timeout: 10000 }, async t => {
  const { a, b, sync } = await paired(t);
  const alice = await addMember(a, "alice", "alice.desk", [["pzone", 4], ["core", 3]]);
  const bob = await addMember(a, "bob", "bob.desk", [["pzone", 2]]);
  await sync(a, b);

  const made = await a.do("write", { key: "w1", args: { where: "pzone:/f1.txt", text: "hello" } }, alice);
  assert.equal(made.path, "pzone:/f1.txt");
  assert.equal(made.version, 1);
  assert.equal((await a.do("read", { args: { what: ["pzone:/f1.txt"] } }, alice)).text, "hello");
  // Local reading on hub a must carry across to hub b when --base is omitted.
  a.modules.context.mark(a, await a.do("read", { args: { what: ["pzone:/f1.txt"] } }, alice), alice);
  const v2 = await a.do("write", { key: "w2", args: { where: "pzone:/f1.txt", text: "hello v2" } }, alice);
  assert.equal(v2.version, 2);
  assert.equal((await b.do("read", { args: { what: ["A" + made.id] } }, local)).text, "hello v2");

  const seqBeforeSet = b.ledger.seq("b");
  const moved = await a.do("file.set", { key: "s1", args: { what: "A" + made.id, title: "Renamed", to: "pzone:/f2.txt" } }, alice);
  assert.equal(moved[0].path, "pzone:/f2.txt");
  assert.equal(b.ledger.seq("b"), seqBeforeSet + 1);

  const followed = await a.do("file.follow", { key: "f1", args: { what: "pzone:/f2.txt" } }, alice);
  assert.equal(followed.following, true);
  assert.ok(b.store.get("SELECT * FROM follow WHERE reader=? AND what=?", "alice", "A" + made.id));

  await a.do("file.drop", { key: "d1", args: { what: "A" + made.id, why: "cleanup" } }, alice);
  assert.ok(a.tables.artifact.get(made.id).gone != null);
  const restored = await a.do("write", { key: "r1", args: { where: "A" + made.id, back: 2 } }, alice);
  assert.equal(restored.version, 3);
  assert.equal(a.tables.artifact.get(made.id).gone, null);

  const prop = await a.do("write", { key: "p1", args: { where: "pzone:/prop.md", text: "draft" } }, bob);
  assert.equal(prop.state, "beside");
  const accepted = await a.do("file.accept", { key: "a1", args: { what: "A" + prop.id + "@1", why: "good" } }, alice);
  assert.equal(accepted.state, "head");
  const prop2 = await a.do("write", { key: "p2", args: { where: "pzone:/prop.md", base: [1], text: "v2" } }, bob);
  assert.equal(prop2.state, "beside");
  const declined = await a.do("file.decline", { key: "dc1", args: { what: "A" + prop.id + "@2", why: "no" } }, alice);
  assert.equal(declined.state, "declined");

  const sk = await a.do("write", { key: "sk1", args: { where: "pzone:/kit/skill/demo/SKILL.md", text: "---\nname: demo\ndescription: test\n---\n# Demo\n" } }, bob);
  const half = await a.do("file.accept", { key: "sk2", args: { what: "A" + sk.id + "@1", why: "tried", share: 50 } }, alice);
  const seqBeforeProm = b.ledger.seq("b");
  const full = await a.do("file.accept", { key: "sk3", args: { what: "A" + sk.id + "@" + half.version, share: 100 } }, alice);
  assert.equal(full.share, 100);
  assert.equal(b.ledger.seq("b"), seqBeforeProm + 1);

  // Keyed retry across hubs returns cached reply without creating another ledger line or version.
  const seqBeforeReplay = b.ledger.seq("b");
  const replay = await a.do("write", { key: "w1", args: { where: "pzone:/f1.txt", text: "hello" } }, alice);
  assert.equal(replay.id, made.id);
  assert.equal(b.ledger.seq("b"), seqBeforeReplay);

  // file.set --type + --title commits atomically in one ledger line on the zone writer.
  const seqBeforeRetype = b.ledger.seq("b");
  await a.do("file.set", { key: "rt1", args: { what: "A" + prop.id, type: "plan", title: "Retyped" } }, alice);
  assert.equal(b.ledger.seq("b"), seqBeforeRetype + 1);
  assert.equal(a.tables.artifact.get(prop.id).kind, "plan");
  assert.equal(a.tables.artifact.get(prop.id).title, "Retyped");

  // Agent on hub a in pzone writes via relative path (callerZone fallback in #forward), then file.undo routes with and without --zone.
  const adaRow = person(a, "ada", { state: "idle", zone: "pzone", hub: "a", machine: "a" });
  await sync(a, b);
  const ada = { ...speaker(b, adaRow), person: "user", trust: "swarm", proof: null };
  await sync(b, a);
  const byAda = await a.do("write", { key: "ag1", args: { where: "/agent.md", text: "from agent" } }, ada);
  assert.equal(byAda.path, "pzone:/agent.md");
  const undoDoc = await a.do("write", { key: "u1", args: { where: "pzone:/undo.md", text: "by alice" } }, alice);
  await a.do("write", { key: "u2", args: { where: "A" + undoDoc.id, base: [1], text: "by ada" } }, ada);
  const undoArgs = { who: "ada", since: 0, zone: "pzone" };
  const beforePreview = b.ledger.seq("b");
  const preview = await a.do("file.undo", { key: "u4", args: undoArgs, dry: true }, local);
  assert.equal(preview.entries.length, 2);
  assert.equal(b.ledger.seq("b"), beforePreview);
  assert.equal((await b.do("read", { args: { what: ["A" + undoDoc.id] } }, local)).text, "by ada");
  const undoneExplicit = await a.do("file.undo", { key: "u4", args: undoArgs }, local);
  assert.deepEqual(undoneExplicit.entries, preview.entries);
  assert.equal(undoneExplicit.entries.length, 2);
  assert.equal((await a.do("read", { args: { what: ["A" + undoDoc.id] } }, local)).text, "by alice");
  assert.ok(a.tables.artifact.get(byAda.id).gone != null);

  await a.do("write", { key: "u5", args: { where: "A" + undoDoc.id, base: [3], text: "by ada again" } }, ada);
  const auto = { words: ["ada"], options: { since: "1m" } };
  const dryAuto = await a.do("file.undo", { ...auto, dry: true }, local);
  const undoneAuto = await a.do("file.undo", { key: "u6", ...auto }, local);
  assert.deepEqual(dryAuto.entries, undoneAuto.entries);
  assert.equal(undoneAuto.entries.length, 1);
  assert.equal((await a.do("read", { args: { what: ["A" + undoDoc.id] } }, local)).text, "by alice");
});

test("M4.6 #35820 two-hub file.release, vault.import routing, and non-leaking targetOf for hidden zones", { timeout: 10000 }, async t => {
  const { a, b, sync } = await paired(t);
  await a.do("zone.open", { words: ["secret"], options: { home: "a", isolated: true } }, local);
  await a.do("zone.open", { words: ["psecret"], options: { home: "b", isolated: true } }, local);
  const alice = await addMember(a, "alice", "alice.desk", [["secret", 4], ["pzone", 3]]);
  const charlie = await addMember(a, "charlie", "charlie.desk", [["core", 3]]);
  const agentRow = person(a, "leadbot", { role: "lead", state: "idle", zone: "secret", hub: "a", machine: "a" });
  const agent = { ...speaker(a, agentRow), person: "user", trust: "swarm", proof: null };
  await sync(a, b);

  const clean = await a.do("write", { key: "rel1", args: { where: "secret:/clean.md", text: "plain summary" } }, alice);
  await assert.rejects(a.do("file.release", { key: "rel-agent", args: { what: "A" + clean.id, to: "pzone:/nope.md", why: "agent" } }, agent), err => err.status === 403 || err.status === 404);
  const released = await a.do("file.release", { key: "rel2", args: { what: "A" + clean.id, to: "pzone:/released.md", why: "review" } }, alice);
  assert.equal(released.zone, "pzone");
  assert.equal((await b.do("read", { args: { what: ["pzone:/released.md"] } }, local)).text, "plain summary");
  await sync(b, a);
  const { rows: filesA } = a.read("artifacts", { machine: "a" });
  const { rows: filesB } = a.read("artifacts", { machine: "b" });
  assert.ok(filesA.length > 0 && filesB.length > 0);
  assert.equal(a.read("counts", { machine: "a" }).files, filesA.length);
  assert.equal(a.read("counts", { machine: "b" }).files, filesB.length);
  const parts = a.read("pyramid", { of: "files" });
  assert.ok(parts.some(p => p.machine === "a" && p.n > 0));
  assert.ok(parts.some(p => p.machine === "b" && p.n > 0));
  assert.ok(!parts.some(p => p.machine === "here"));

  assert.equal(a.ledger.target(a.verbs.get("vault.import"), { zone: "pzone" }, local), "b");
  const hidden = await b.do("write", { key: "hid1", args: { where: "psecret:/top.md", text: "private" } }, local);
  await sync(b, a);
  assert.equal(a.ledger.target(a.verbs.get("file.drop"), { what: "A" + hidden.id, why: "x" }, charlie), "a");

  // After moving core from a to b, writes on a route to the new zone writer b.
  const move = await moveHome(a, "core", "b", { lag: 0 });
  await finishMove(a, move);
  await sync(a, b);
  const movedWrite = await a.do("write", { key: "mv1", args: { where: "core:/after-move.md", text: "on b" } }, charlie);
  assert.equal(movedWrite.path, "core:/after-move.md");
  assert.equal((await b.do("read", { args: { what: ["core:/after-move.md"] } }, local)).text, "on b");

  // Swarm-level write on non-seed hub b routes to seed hub a; cross-home file.set --to rejects cleanly; forged given.base cannot bypass reading.
  const top = await b.do("write", { key: "top1", args: { where: "swarm:/notes.md", text: "top level" } }, local);
  assert.equal(top.path, "swarm:/notes.md");
  assert.equal((await a.do("read", { args: { what: ["swarm:/notes.md"] } }, local)).text, "top level");
  await assert.rejects(a.do("write", { key: "forged1", base: { entry: movedWrite.id, n: 1 }, args: { where: "core:/after-move.md", text: "forged" } }, charlie), /read the current version first/);
  await assert.rejects(b.do("file.set", { key: "xh1", args: { what: "A" + top.id, to: "pzone:/wrong-home.md" } }, local), /different home/);
});
