import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { copyFileSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { paired } from "./paired.mjs";
import { kernel, person, root } from "./kernel.mjs";
import { local, reading } from "../core/rights.mjs";
import { applyErasuresToCopy, backup, readErasureJournal } from "../core/backup.mjs";
import { restoreBackup } from "../core/restore.mjs";
import { Ledger } from "../core/ledger.mjs";
import { forgetObjects } from "../core/object-sweep.mjs";
import { index } from "../modules/search.mjs";

const mark = "canarychestnut";
function setup(t, folder) {
  const hub = kernel(t, folder && join(root, folder, "state", "board.db"));
  for (const id of ["docs", "secret"]) hub.tables.zone.add({ id, title: id, opened: 1, isolated: +(id === "secret") });
  hub.tables.person.add({ id: "ana", salt: "synthetic", at: 1 });
  hub.tables.granted.add({ person: "ana", zone: "docs", level: 4, by: "user", at: 1 });
  return hub;
}
const ana = { name: "ana", person: "ana", trust: "member", proof: "device" };
const erase = (h, what, yes = false, caller = local, why = "pasted by mistake") =>
  h.do("erase", { args: { what, why, yes } }, caller);
function note(h, id, zone = "docs", text = mark) {
  h.tables.message.add({ id, at: 1, zone, kind: "note", sender: "user", to: [], text });
  h.emit("message.sent", { ref: "message/" + id, text, zone, by: "user", detail: text, data: { title: text } });
}

test("S43 the preview is personal, short-lived, bound to the current text and consumed once", async t => {
  const h = setup(t);
  let now = 1000;
  h.now = () => now;
  note(h, 58);
  note(h, 59, "secret");
  await assert.rejects(erase(h, "M58", true), { status: 409 });
  await assert.rejects(erase(h, "M59", false, ana), { status: 404 });
  await assert.rejects(erase(h, "docs", false, ana), { status: 403 });
  const preview = await erase(h, "M58", false, ana);
  assert.equal(preview.ref, "message/58");
  assert.equal(preview.preview, true);
  assert.doesNotMatch(JSON.stringify(preview), new RegExp(mark));
  await assert.rejects(erase(h, "M58", true, local), { status: 409 });
  await assert.rejects(erase(h, "M58", true, ana, "different"), { status: 409 });
  h.tables.message.set(58, { text: "different" });
  await assert.rejects(erase(h, "M58", true, ana), { status: 409 });
  await erase(h, "M58", false, ana);
  now += 360000;
  await assert.rejects(erase(h, "M58", true, ana), { status: 409 });
  await erase(h, "M58", false, ana);
  const before = reading(h, ana);
  const result = await erase(h, "M58", true, ana);
  assert.deepEqual(result.erased, ["message/58"]);
  assert.equal(before(), false);
  assert.equal(h.tables.message.get(58).text, null);
  await assert.rejects(erase(h, "M58", true, ana), e => [404, 409].includes(e.status));
  assert.equal(h.tables.message.get(59).text, mark);
});

test("S43 the writer removes events, translations, old ledgers, search, cached answers and records only references", async t => {
  const h = setup(t, "copies");
  await h.start();
  h.tx(() => {
    note(h, 58);
    return { ref: "message/58", text: mark.repeat(400) };
  }, undefined, { end: "a", who: "user", key: "large", of: "large" });
  const object = h.store.value("SELECT body->>'$.call.answer.object' FROM ledger WHERE instr(body,'message/58')>0");
  assert.ok(h.objects.info(object));
  h.tables.translation.add({ text: mark, zh: "synthetic translation" });
  h.store.run("INSERT INTO answer(device,caller,key,call,state,body,at) VALUES('a','user','old','call','done',?,1)", JSON.stringify({ text: mark }));
  h.store.run("INSERT INTO aside VALUES('message',?,'other',?)", JSON.stringify({ id: 58 }), JSON.stringify(mark));
  await index(h, "message/58");
  h.store.get("PRAGMA wal_checkpoint(FULL)");
  assert.equal(readFileSync(h.store.file).includes(mark), true);
  const preview = await erase(h, "M58");
  assert.equal(preview.locations.events > 0, true);
  assert.equal(preview.locations.translations, 1);
  await erase(h, "M58", true);
  for (const table of ["message", "event", "translation", "ledger", "answer", "aside", "wipe"])
    assert.equal(JSON.stringify(h.store.all("SELECT * FROM " + table)).includes(mark), false, table);
  assert.equal(h.store.value("SELECT count(*) FROM words WHERE words MATCH ?", mark), 0);
  assert.equal(h.objects.info(object), undefined);
  const list = readErasureJournal(join(root, "copies", "state", "erased.ndjson"));
  assert.deepEqual(list.map(v => v.ref), ["message/58"]);
  assert.deepEqual(Object.keys(list[0]).sort(), ["at", "digests", "ref", "seq"]);
  assert.equal(h.events.count("kind='member.erased' AND [by]='user'"), 1);
  assert.equal(readFileSync(h.store.file).includes(mark), false);
});

test("S43 local-only session notes disappear on a linked board and after restore", async t => {
  const h = setup(t, "private-session"), file = join(root, "session-copy.db");
  h.ledger = new Ledger(h, "site", { alone: false });
  h.tables.session.add({ name: "writer", hub: "site", turn: 1, zone: "docs", role: "build", state: "ended",
    since: 1, facts: [mark + " fact"], noted: mark, told: mark + " update" });
  h.tables.translation.add({ text: mark, zh: "test" });
  h.store.get("PRAGMA wal_checkpoint(TRUNCATE)");
  copyFileSync(h.store.file, file);
  await erase(h, "writer");
  await erase(h, "writer", true);
  assert.equal(h.tables.session.get("writer").noted, null);
  assert.equal(h.tables.translation.get(mark), undefined);
  applyErasuresToCopy(file, null, [{ ref: "session/writer" }]);
  using db = new DatabaseSync(file, { readOnly: true });
  assert.equal(db.prepare("SELECT count(*) n FROM local_session WHERE facts IS NOT NULL OR noted IS NOT NULL OR told IS NOT NULL").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM translation WHERE text=?").get(mark).n, 0);
});

test("S43 erasure does not wipe unrelated ledger rows with matching text", async t => {
  const h = setup(t);
  await h.start();
  for (const id of [11, 12]) h.tx(() => note(h, id, "docs", "approved"));
  const related = id => h.store.value("SELECT count(*) FROM ledger WHERE instr(body, ?) > 0", "message/" + id);
  assert.equal(related(12), 1);
  await erase(h, "M11");
  await erase(h, "M11", true);
  assert.equal(related(12), 1);
  assert.equal(h.store.value("SELECT count(*) FROM ledger WHERE instr(body,'approved') > 0 AND instr(body,'message/11') > 0"), 0);
});

test("S43 erasure of a past version keeps the current event, ledger and search result", async t => {
  const h = setup(t);
  await h.start();
  const where = "docs:/report.md";
  const a = await h.do("write", { args: { where, text: mark } }, local);
  await h.do("write", { args: { where, text: "evergreen", base: [1] } }, local);
  const ref = "artifact/" + a.id;
  await index(h, ref);
  const current = () => [
    h.store.value("SELECT count(*) FROM event WHERE ref=? AND data->>'version'=2", ref),
    h.store.value("SELECT count(*) FROM found WHERE ref=? AND version=2", ref),
    h.store.value("SELECT count(*) FROM ledger WHERE instr(body,?)>0", h.tables.artifact.get(a.id).digest)
  ];
  const before = current();
  assert.ok(before.every(Boolean), JSON.stringify(before));
  await erase(h, "A" + a.id + "@1");
  await erase(h, "A" + a.id + "@1", true);
  assert.deepEqual(current(), before);
  assert.equal(h.store.value("SELECT count(*) FROM event WHERE ref=? AND data->>'version'=1 AND kind='context.changed'", ref), 0);
});

test("S43 erasing only the head in a restored copy leaves older versions attached to their entry", async t => {
  const h = setup(t, "old-head"), where = "docs:/two.md";
  const { id } = await h.do("write", { args: { where, text: "preserved" } }, local);
  await h.do("write", { args: { where, text: mark, base: [1] } }, local);
  const file = h.store.file, digest = h.tables.artifact.get(id).digest;
  await h.close();
  applyErasuresToCopy(file, null, [{ ref: "artifact/" + id + "@2", at: 100, digests: [digest] }]);
  using db = new DatabaseSync(file, { readOnly: true });
  const entry = db.prepare("SELECT version, gone, digest FROM artifact WHERE id=?").get(id);
  assert.deepEqual({ ...entry }, { version: 0, gone: 100, digest: null });
  assert.deepEqual(db.prepare("SELECT n FROM version WHERE entry=?").all(id).map(row => row.n), [1]);
});

test("S43 erasure after restore retains files named only by a run", async t => {
  const h = setup(t, "run-log");
  const log = h.objects.now(Buffer.from(mark));
  h.tables.run.add({ id: 3, at: 1, state: "done", zone: "docs", log });
  const file = h.store.file;
  await h.close();
  const result = applyErasuresToCopy(file, null, [{ ref: "artifact/7", digests: [log] }]);
  assert.equal(result.preservedShared, 1);
  using db = new DatabaseSync(file, { readOnly: true });
  assert.equal(db.prepare("SELECT digest FROM object WHERE digest=?").get(log).digest, log);
});

test("S43 erasure revisits a chunk when its last whole is removed later in the same batch", async t => {
  const h = setup(t);
  const part = h.objects.now(Buffer.from(mark)), whole = "a".repeat(64);
  h.store.run("INSERT INTO object VALUES(?,?,?,?,?,?,?,NULL)", whole, mark.length, 3, null, 1, 1, 0);
  h.store.run("INSERT INTO part VALUES(?,?,?,?)", whole, 0, part, mark.length);
  assert.equal(forgetObjects(h.objects, [part, whole]), true);
  assert.equal(h.objects.info(part), undefined);
});

test("S43 erasure of a pinned object does not stall completion of the next item", async t => {
  const h = setup(t);
  const digest = h.objects.now(Buffer.from(mark));
  h.objects.pin(digest, "upload/test");
  for (const [id, digests] of [["slow", [digest]], ["fast", []]])
    h.tables.wipe.add({ id, ref: "message/5", hub: "here", at: digests.length ? 1 : 2, seq: 1, digests });
  assert.deepEqual(await h.modules.human.resumeWipes(h), ["objects"]);
  assert.deepEqual(h.tables.wipe_done.all().map(r => r.id), ["fast"]);
  assert.deepEqual(h.read("wipes", {}, local).rows.map(r => r.ref), ["message/5"]);
  assert.throws(() => h.read("wipes", {}, ana), { status: 403 });
});

test("S43 erased versions release only unshared content and never record the empty digest", async t => {
  const h = setup(t, "objects");
  const write = (where, text) => h.do("write", { args: { where, text } }, local);
  const a = await write("docs:/one.md", mark), b = await write("secret:/two.md", mark);
  h.tables.translation.add({ text: mark, zh: "test" });
  h.store.run("INSERT INTO answer(device,caller,key,call,state,body,at) VALUES('d','user','k','read','done',?,1)", JSON.stringify({ text: mark }));
  const digest = h.tables.artifact.get(a.id).digest;
  const preview = await erase(h, "A" + a.id, false, ana);
  assert.doesNotMatch(JSON.stringify(preview), /secret|two\.md/);
  await erase(h, "A" + a.id, true, ana);
  assert.equal(preview.locations.translations, 1);
  assert.equal(h.tables.translation.count("text=?", mark), 0);
  assert.equal(h.store.value("SELECT body FROM answer WHERE key='k'"), null);
  assert.ok(h.objects.info(digest));
  assert.equal((await h.objects.get(digest)).toString(), mark);
  await erase(h, "A" + b.id);
  await erase(h, "A" + b.id, true);
  assert.equal(h.objects.info(digest), undefined);
  const empty = await write("docs:/empty.md", "temporary");
  const blank = h.objects.now(Buffer.alloc(0));
  h.store.run("UPDATE version SET digest=?,bytes=0 WHERE entry=?", blank, empty.id);
  h.tables.artifact.set(empty.id, { digest: blank, bytes: 0 });
  await erase(h, "A" + empty.id);
  await erase(h, "A" + empty.id, true);
  const journal = readErasureJournal(join(root, "objects", "state", "erased.ndjson"));
  assert.equal(journal.flatMap(v => v.digests).includes(blank), false);
});

test("S43 restore obeys a newer managed wipe and refuses to guess when a journal is missing", { timeout: 10000 }, async t => {
  const h = setup(t, "backed"), stateDir = join(root, "backed", "state");
  h.tx(() => note(h, 58));
  const snap = await backup({ stateDir, hub: h, skipBoot: true });
  await erase(h, "M58");
  await erase(h, "M58", true);
  const file = join(snap.dir, "erased.ndjson"), body = readFileSync(file, "utf8");
  assert.equal(JSON.parse(body).ref, "message/58");
  assert.equal(body.includes(mark), false);
  const latest = await backup({ stateDir, hub: h, skipBoot: true, now: Date.now() + 1000 });
  writeFileSync(file, "");
  await assert.rejects(restoreBackup(snap.dir, { targetRoot: join(root, "stale"), skipBoot: true }), { status: 409, error: "state", gap: true });
  const again = await restoreBackup(snap.dir, { targetRoot: join(root, "supplied"), skipBoot: true, erasedFile: join(latest.dir, "erased.ndjson") });
  assert.equal(readFileSync(again.db).includes(mark), false);
  unlinkSync(file);
  await assert.rejects(restoreBackup(snap.dir, { targetRoot: join(root, "gap"), skipBoot: true }), /erasure|journal/);
  writeFileSync(file, body);
  const restored = await restoreBackup(snap.dir, { targetRoot: join(root, "restored"), skipBoot: true });
  using db = new DatabaseSync(restored.db);
  assert.equal(db.prepare("SELECT count(*) AS n FROM message WHERE text=?").get(mark).n, 0);
  assert.equal(readFileSync(restored.db).includes(mark), false);
  const tombstone = db.prepare("SELECT state, text, plan FROM message WHERE id=58").get();
  assert.equal(tombstone?.state, "dropped");
  assert.equal(tombstone?.text, null);
  assert.deepEqual(JSON.parse(tombstone?.plan ?? "{}"), { why: "erased", erased: true });
});

test("S43 an offline writer refuses confirmation before the first zone row is changed", async t => {
  const { a, b } = await paired(t);
  await a.do("task.add", { args: { title: mark, zone: "pzone" } }, local);
  await erase(a, "pzone");
  a.peer.ids = () => [];
  await assert.rejects(erase(a, "pzone", true), { code: "away" });
  for (const hub of [a, b]) {
    assert.equal(hub.tables.wipe.count(), 0);
    assert.equal(hub.tables.task.first("WHERE zone='pzone'").title, mark);
  }
});

test("S43 an erased request or session leaves no points or permission payloads behind", async t => {
  const h = setup(t);
  const request = h.modules.human.placeOrder(h, { text: mark, zone: "docs" }, local);
  const agent = person(h, "ben", { zone: "docs", state: "working" });
  h.store.run("INSERT INTO ask(session,shift,id,native,at,what,detail) VALUES(?,1,'a','n',1,'permission',?)", agent.name, JSON.stringify({ cmd: mark }));
  assert.equal(h.store.value("SELECT words FROM point WHERE request=?", request.id), mark);
  for (const ref of [request.id, "agent/ben"]) {
    await erase(h, ref);
    await erase(h, ref, true);
  }
  assert.equal(h.store.value("SELECT count(*) FROM point WHERE request=?", request.id), 0);
  assert.equal(h.store.value("SELECT count(*) FROM ask WHERE session=?", agent.name), 0);
});

test("S43 a zone wipe retires its local, group and repository records without deleting a live shift's identity", async t => {
  const h = setup(t);
  await h.start();
  const at = h.now(), zone = "docs", by = "user", why = mark;
  person(h, "writer", { zone, state: "working" });
  h.store.run("INSERT INTO shift(session,n,kind,state,harness,writer,began,request,outbox,report) VALUES('writer',1,'program','closed','play','w1',?,?,?,?)",
    at, JSON.stringify({ text: mark }), JSON.stringify([mark]), mark);
  h.tables.quarantine.add({ who: "ext:marked", hub: "here", zone, by, at, why });
  h.tables.hold.add({ at, hub: "here", first: at, ends: at+1, zone, kind: "message", thing: "message/1", by, trust: "own", class: "prompt", ruleset: 1, words: mark, why });
  h.tables.prefer.add({ zone, person: by, when: "priority == 1", mode: "first", offer: "m1", by, at, why });
  h.tables.alert.add({ zone, rule: "cost > 10", tell: [by], act: "tell", state: "on", by, at, why });
  h.tables.standing.add({ hub: "here", place: zone, person: by, type: "decide", answer: "yes", at, why });
  const bundle = Buffer.from(mark), digest = await h.objects.put(bundle);
  h.tables.repo_copy.add({ id: "copy", zone, task: "docs-1", person: by, digest, bytes: bundle.length, until: at + 1000 });
  await erase(h, zone);
  await erase(h, zone, true);
  assert.equal(h.store.value("SELECT writer FROM shift WHERE session='writer'"), "w1");
  for (const table of ["shift", "hold", "quarantine", "prefer", "alert", "standing", "ledger"])
    assert.equal(JSON.stringify(h.store.all("SELECT * FROM " + table)).includes(mark), false, table);
  assert.equal(h.tables.repo_copy.count(), 0);
  assert.equal(h.objects.info(digest), undefined);
});

test("S43 a zone preference is erased by the group even when confirmed on a follower", async t => {
  const { a, b } = await paired(t);
  await a.live.helm.propose(() => a.tables.prefer.add({ zone: "pzone", person: "user", when: "priority == 1",
    mode: "first", offer: "m1", by: "user", at: a.now(), why: mark }));
  await erase(b, "pzone");
  await erase(b, "pzone", true);
  for (const hub of [a, b]) assert.equal(hub.tables.prefer.first().why, "");
});

test("S43 a zone confirmation covers its own tasks and notices without erasing its neighbours", async t => {
  const h = setup(t);
  note(h, 14);
  note(h, 15, "secret");
  h.tables.task.add({ id: "task1", number: 6, state: "ready", title: mark, kind: "build", zone: "docs", created: 1, changed: 1 });
  h.tables.notice.add({ id: 9, type: "news", form: "read", state: "open", hub: "here", zone: "docs", to: ["user"],
    person: "user", by: "hub", cause: "erase", title: mark, why: mark, body: {}, at: 1, changed: 1 });
  await erase(h, "docs");
  await erase(h, "docs", true);
  assert.equal(h.tables.task.get("task1").title, null);
  assert.equal(h.tables.message.get(14).text, null);
  assert.equal(h.tables.notice.get(9).state, "gone");
  assert.equal(h.tables.message.get(15).text, mark);
});

test("S43 an administrator clears hidden rows, proof and run history in descendants without crossing isolation", async t => {
  const h = setup(t);
  h.store.run("UPDATE granted SET level=5 WHERE person='ana'");
  h.tables.zone.add({ id: "sub", parent: "docs", opened: 1, title: mark });
  h.tables.zone.set("secret", { parent: "docs" });
  note(h, 20, "sub");
  note(h, 21, "secret");
  const zone = "sub", at = 1, log = h.objects.now(Buffer.from(mark));
  h.tables.artifact.add({ id: 10, zone, place: "/held.md", fold: "/held.md", kind: "doc", title: mark, version: 1, held: 1, by: "user", at });
  h.tables.trouble.add({ id: 10, class: "crash", state: "human", zone, scope: "private:T1", person: "user", what: mark, first: at, last: at, count: 1, hub: "here" });
  h.tables.post.add({ session: "ben", zone, role: "build", state: "ended", since: at, why: mark });
  const file = h.objects.now(Buffer.from(mark + " attachment"));
  h.tables.run.add({ id: 1, zone, at, state: "done", command: mark, log, kept: { "out.txt": file } });
  h.store.run("INSERT INTO hold(at,hub,kind,first,[by],trust,zone,class,ruleset,words,ends) VALUES(1,'here','act',1,'user','own',?,'far',1,?,9)", zone, mark);
  h.tables.proof.add({ id: 1, zone, at, state: "done", key: "p1", kind: "run", subject: { title: mark }, sheet: { text: mark } });
  h.tables.verdict.add({ id: 1, proof: 1, zone, at, name: "review", digest: "a", how: "human", result: "pass", text: mark });
  h.tables.checks.add({ id: 1, zone, name: "unit", command: mark, read: "exit", env: "clean", needs: {}, turn: "commit", digest: "a", state: "on", created: at, changed: at });
  h.tables.landing.add({ id: 1, zone, at, repo: "r", store_id: "s", trunk: "main", tip: "a", state: "done", why: mark });
  h.tables.issue.add({ id: "issue", zone, at, repo: "r", number: 1, author: "user", url: "https://example.invalid", title: mark, state: "done", body_digest: log });
  h.tables.pull.add({ id: "pull", zone, at, repo: "r", number: 1, branch: "a", base: "b", head: "c", url: "https://example.invalid", title: mark, state: "done" });
  h.tables.pull_review.add({ id: "comment", pull: "pull", zone, at, repo: "r", reviewer: "user", association: "MEMBER", write_access: 1, head: "c", state: "done", body_digest: log });
  const preview = await erase(h, "docs", false, ana);
  assert.doesNotMatch(JSON.stringify(preview), /held.md|canarychestnut|private:T1/);
  const result = await erase(h, "docs", true, ana);
  assert.doesNotMatch(JSON.stringify(result), /trouble\/10|artifact\/10/);
  for (const name of ["message", "artifact", "trouble", "post", "run", "proof", "verdict", "checks", "landing", "issue", "pull", "pull_review"])
    assert.doesNotMatch(JSON.stringify(h.tables[name].all("WHERE zone=?", zone)), new RegExp(mark), name);
  assert.equal(h.tables.checks.get(1).state, "off");
  assert.equal(h.objects.info(file), undefined);
  assert.equal(h.store.value("SELECT words FROM hold WHERE zone=?", zone), null);
  assert.equal(h.tables.zone.get(zone).title, "");
  assert.equal(h.tables.message.get(21).text, mark);
  assert.equal(h.objects.info(log), undefined);
});

test("S43 the writer resumes interrupted backup cleanup and does not duplicate the erasure", async t => {
  const h = setup(t, "interrupted"), state = join(root, "interrupted", "state");
  note(h, 17);
  const file = join(state, "erased.ndjson");
  await erase(h, "M17");
  await erase(h, "M17", true);
  h.store.run("DELETE FROM wipe_done");
  unlinkSync(file);
  await h.modules.human.resumeWipes(h);
  await h.modules.human.resumeWipes(h);
  assert.deepEqual(readErasureJournal(file).map(row => row.ref), ["message/17"]);
  assert.equal(h.tables.wipe_done.count(), 1);
});
