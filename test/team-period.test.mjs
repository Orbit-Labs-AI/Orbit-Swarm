import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, person, root, stop } from "./kernel.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";
import { acknowledge, cut, periods, reopen, resumePendingChapters } from "../modules/period.mjs";
import { slice } from "../modules/period/mark.mjs";

const user = { name: "user", role: "user", person: "user", trust: "own", proof: "terminal" };

test("P18 the lead of a request can close its chapter with a basis read from stdin", async t => {
  const hub = kernel(t);
  const { number, id } = addTask(hub, { zone: "core", kind: "request", title: "Release", state: "done" }, "user");
  hub.tables.person.add({ id: "leadcore", title: "Lead", at: 1, salt: "sample" });
  hub.tables.granted.add({ person: "leadcore", zone: "core", level: 4, by: "user", at: 1 });
  const caller = { name: "leadcore", person: "leadcore", role: "person", trust: "member", proof: "device" };
  const name = "First", base = { name: "-", text: "Keep this." };
  await assert.rejects(hub.do("chapter.close", { args: { name } }, caller), /lead|right|zone/);
  await hub.do("chapter.close", { args: { name, request: "T" + number, base } }, caller);
  assert.equal(hub.tables.task.get(id).era, name);
  assert.equal(hub.tables.period.get(name).base, base.text);
});

test("P18 a restart completes committed close and reopen orders without duplicating acknowledgements", async t => {
  const file = root + "/chapter.db";
  const first = kernel(t, file);
  const task = addTask(first, { id: "story", zone: "core", title: "Done", state: "done" }, "user");
  cut(first, { name: "Early", defer: true }, user);
  await stop(first);

  const second = kernel(t, file);
  await second.start();
  assert.equal(second.read("periods")[0].state, "closed");
  assert.equal(second.tables.task.get(task.id).era, "Early");
  assert.equal(second.events.count("kind='board.cut.hub'"), 1);
  reopen(second, { name: "Early", defer: true }, user);
  await stop(second);

  const third = kernel(t, file);
  await third.start();
  assert.equal(third.tables.task.get(task.id).era, null);
  assert.deepEqual(third.read("periods"), []);
  assert.equal(third.events.count("kind='board.join.hub'"), 1);
  assert.equal(cut(third, { name: "Next" }, user).state, "closed");
});

test("P18 conflicting subtree orders are symmetric and a writer cannot acknowledge another order", t => {
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core" }, "user");
  openZone(hub, "core.ui", { title: "UI" }, "user");
  const { op } = cut(hub, { name: "Whole", zones: ["core"], defer: true }, user);
  assert.throws(() => cut(hub, { name: "Nested", zones: ["core.ui"] }, user), /overlapping/);
  assert.equal(acknowledge(hub, "Whole", op, "here", "reopen").ignored, true);
  assert.equal(slice(hub, hub.tables.period.get("Whole"), "other").ignored, true);
});

test("P18 a marking cursor advances even across ineligible rows, including a large open thread", t => {
  const hub = kernel(t);
  for (let i = 0; i < 12; ++i) hub.tables.message.add({
    id: 100 + i, at: i, sender: "author", to: ["@core"], kind: i ? "note" : "question", text: "Note", zone: "core",
    state: i === 0 ? "open" : "done", thread: i === 11 ? 111 : 100
  });
  cut(hub, { name: "Notes", defer: true }, user);
  const first = slice(hub, hub.tables.period.get("Notes"), "here", 3);
  assert.equal(first.done, false);
  assert.equal(first.marked, 0);
  assert.equal(hub.tables.message.get(111).era, null);
  resumePendingChapters(hub);
  assert.equal(hub.tables.message.get(111).era, "Notes");
  assert.equal(hub.read("periods")[0].messages, 1);
});

test("P18 settled notices follow the chapter, but an unanswered notice stays current", async t => {
  const h = kernel(t);
  openZone(h, "core", { title: "Core" }, "user");
  for (const state of ["open", "settled"]) h.tables.notice.add({
    type: "question", form: "decide", state, hub: "here", zone: "core", to: ["user"], by: "hub",
    cause: state, title: "Read", why: "Review", body: {}, at: 1, changed: 1
  });
  await h.do("chapter.close", { words: ["News"] });
  assert.deepEqual(h.tables.notice.all("WHERE era='News'").map(n => n.state), ["settled"]);
  await h.do("chapter.reopen", { words: ["News"] });
  assert.equal(h.tables.notice.count("era IS NULL"), 2);
});

test("M1 chapter pages project scope and counts before pagination through a reader window", t => {
  const h = kernel(t, root + "/chapter-window.db");
  const reader = { name: "reader", person: "reader" };
  h.tables.person.add({ id: reader.name, salt: "salt", at: 1 });
  h.tables.granted.add({ person: reader.name, zone: "core", level: 2, at: 1, by: "user" });
  for (const zone of ["core", "private"]) {
    openZone(h, zone, { title: zone, isolated: zone === "private" }, "user");
    addTask(h, { id: zone + "-done", zone, title: zone, state: "done" }, "user");
  }
  cut(h, { name: "Both", zones: ["core", "private"], words: "New ground" }, user);
  cut(h, { name: "Alone", zones: ["private"] }, user);
  const window = h.through(reader);
  const rows = window.read("zones", { period: "Both" });
  assert.deepEqual(rows.map(z => [z.id, z.all.done]), [["core", 1]]);
  const [visible] = window.read("periods", { limit: 1 });
  assert.equal(visible.name, "Both");
  assert.deepEqual(visible.part, ["core"]);
  assert.equal(visible.tasks, 1);
  assert.doesNotMatch(JSON.stringify(visible), /private|ground|writers|pending|cutId/);
  assert.deepEqual(window.read("periods", { limit: 1, page: "2" }), []);
});

test("P18 the ledger position determines history, reopening an earlier chapter leaves the next range intact", async t => {
  const h = kernel(t);
  openZone(h, "core", { title: "Core" }, "user");
  await h.start();
  const marks = () => h.read("log").map(e => e.ref).filter(ref => ref?.startsWith("mark/"));
  const old = chapter => h.read("log", { period: chapter }).map(e => e.ref).filter(ref => ref?.startsWith("mark/"));
  h.tx(() => {
    for (const ref of ["mark/1", "mark/2"]) h.emit("note", { zone: "core", ref, text: "First commit" });
  });
  const before = h.events.all("WHERE ref LIKE 'mark/%'");
  cut(h, { name: "First", zones: ["core"] });
  assert.deepEqual(h.events.all("WHERE ref LIKE 'mark/%'"), before);
  const first = h.modules.board.eventSpans(h, "First", "core");
  assert.deepEqual(first.find(r => r.origin === before[0].origin),
    { origin: before[0].origin, zone: "core", after: 0, through: before[0].ledgerSeq });
  h.emit("note", { zone: "core", ref: "mark/3", text: "Second commit" });
  cut(h, { name: "Second", zones: ["core"] });
  assert.deepEqual(old("First"), ["mark/2", "mark/1"]);
  assert.deepEqual(old("Second"), ["mark/3"]);
  assert.deepEqual(marks(), []);
  reopen(h, { name: "First" });
  assert.deepEqual(old("Second"), ["mark/3"]);
  assert.deepEqual(marks(), ["mark/2", "mark/1"]);
});

test("P18 reopening a library entry keeps its original version beside a new occupant", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const path = "core:/notes/plan.md";
  const write = text => hub.modules.context.write(hub, { path, type: "doc", title: "Plan", text }, user);
  const first = await write("first");
  cut(hub, { name: "Draft", zones: ["core"] }, user);
  const second = await write("second");
  await hub.do("chapter.reopen", { words: ["Draft"] }, user);
  const a = hub.tables.artifact.get(first.id), b = hub.tables.artifact.get(second.id);
  assert.equal(a.era, null);
  assert.equal(a.place, "/notes/plan - Draft.md");
  assert.equal(a.fold, "/notes/plan - draft.md");
  assert.equal(b.place, "/notes/plan.md");
  assert.equal(hub.objects.inline(a.digest).toString(), "first");
  assert.equal(hub.objects.inline(b.digest).toString(), "second");
});

test("P18.1 preview (--dry) writes nothing; multi-hub causal cut excludes post-cut ledger rows, skips open threads/enduring/--keep, resumes crashes/offline writers without double counts, and disambiguates reopen collisions", async t => {
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core", home: "studio" }, "user");
  openZone(hub, "web", { title: "Web", home: "laptop" }, "user");
  openZone(hub, "secret", { title: "Secret", isolated: true, home: "studio" }, "user");

  // Seed finished & live tasks, ended & live sessions, closed & open threads, enduring & archivable files
  const tDone = addTask(hub, { id: "t-done", zone: "core", title: "Finished", kind: "build" }, "user");
  hub.tables.task.set(tDone.id, { state: "done", finished: 100 });
  const tPostCut = addTask(hub, { id: "t-postcut", zone: "core", title: "Touched after cut", kind: "build" }, "user");
  hub.tables.task.set(tPostCut.id, { state: "done", finished: 100 });
  const tLive = addTask(hub, { id: "t-live", zone: "core", title: "Still doing", kind: "build", state: "doing" }, "user");
  const tKeep = addTask(hub, { id: "t-keep", zone: "core", title: "Keep me", kind: "build" }, "user");
  hub.tables.task.set(tKeep.id, { state: "done", finished: 100 });
  const tWeb = addTask(hub, { id: "t-web", zone: "web", title: "Web done", kind: "build" }, "user");
  hub.tables.task.set(tWeb.id, { state: "done", finished: 100 });

  person(hub, "ended-s", { zone: "core", role: "build", state: "closed", ended: 100 });
  person(hub, "live-s", { zone: "core", role: "build", state: "idle" });

  // Open thread (root + reply -> BOTH must be skipped!) vs closed thread (archived)
  const mOpen1 = hub.tables.message.add({ at: 10, sender: "live-s", to: ["@core"], zone: "core", kind: "question", text: "Open?", state: "open" });
  hub.tables.message.set(mOpen1, { thread: mOpen1 });
  const mOpen2 = hub.tables.message.add({ at: 15, sender: "ended-s", to: ["@live-s"], zone: "core", kind: "note", text: "Reply on open thread", thread: mOpen1, state: "done" });
  const mClosed = hub.tables.message.add({ at: 20, sender: "ended-s", to: ["@core"], zone: "core", kind: "note", text: "Closed note", state: "done" });
  hub.tables.message.set(mClosed, { thread: mClosed });

  // Artifacts: enduring lesson/decision/kit preserved, --keep preserved, regular report archived
  const aLesson = hub.tables.artifact.add({ zone: "core", kind: "lesson", title: "Lesson", place: "/core/lesson.md", fold: "/core/lesson.md", at: 10 });
  const aDecision = hub.tables.artifact.add({ zone: "core", kind: "decision", title: "Decision", place: "/core/dec.md", fold: "/core/dec.md", at: 10 });
  const aKeep = hub.tables.artifact.add({ zone: "core", kind: "report", title: "Kept", place: "/core/kept.md", fold: "/core/kept.md", at: 10 });
  const aRep1 = hub.tables.artifact.add({ zone: "core", kind: "report", title: "Report 1", place: "/core/report.md", fold: "/core/report.md", at: 10 });
  const aRep2 = hub.tables.artifact.add({ zone: "core", kind: "report", title: "Report 2", place: "/core/notes.md", fold: "/core/notes.md", at: 11 });

  // Simulate ledger table with commits strictly after cut['studio'] = 5 touching t-postcut (including update/reinsert)
  hub.store.exec(`
    CREATE TABLE IF NOT EXISTS ledger (pos INTEGER PRIMARY KEY, name TEXT NOT NULL, n INTEGER NOT NULL, sum TEXT NOT NULL, at INTEGER NOT NULL, wiped INTEGER, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS head (name TEXT PRIMARY KEY, n INTEGER NOT NULL, sum TEXT NOT NULL, base INTEGER NOT NULL DEFAULT 0, baseSum TEXT, at INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS closed (ledger TEXT PRIMARY KEY, last INTEGER NOT NULL, sum TEXT NOT NULL) WITHOUT ROWID;
  `);
  // Commit 5 (at cut): zero events; Commit 6 (after cut): updates t-postcut with multiple events
  hub.store.run("INSERT INTO ledger(pos,name,n,sum,at,body) VALUES (1,'studio',5,'s5',100,?)", JSON.stringify({ rows: [["task", "set", "t-done", { state: "done" }]], events: [] }));
  hub.store.run("INSERT INTO ledger(pos,name,n,sum,at,body) VALUES (2,'studio',6,'s6',200,?)", JSON.stringify({ rows: [["task", "set", "t-postcut", { title: "Updated after cut" }]], events: [{ kind: "a" }, { kind: "b" }] }));
  hub.store.run("INSERT INTO head(name,n,sum,at) VALUES ('studio',6,'s6',200),('laptop',3,'l3',100)");

  // 1. --dry creates ZERO rows, jobs, or events
  const evBefore = hub.events.count();
  const preview = cut(hub, { name: "Release 1", zones: ["core", "web"], keep: ["T" + tKeep.number, "A" + aKeep], dry: true }, user);
  assert.equal(preview.dry, true);
  assert.equal(hub.store.get("SELECT 1 FROM period WHERE name = 'Release 1'"), undefined);
  assert.equal(hub.events.count(), evBefore, "--dry emitted zero events");

  // 2. Start multi-hub close with studio + laptop (defer local execution to test slice crash & offline writer)
  const order = cut(hub, {
    name: "Release 1", zones: ["core", "web"], keep: ["T" + tKeep.number, "A" + aKeep],
    writers: ["studio", "laptop"], cut: { studio: 5, laptop: 3 }, defer: true
  }, user);
  assert.equal(order.state, "closing");
  assert.deepEqual(order.pending, ["laptop", "studio"]);

  // Public board.cut event MUST NOT contain cut vector, selected zones or file names
  const cutEv = hub.events.first("WHERE kind = 'board.cut'");
  assert.equal(cutEv.data.cut, undefined);
  assert.equal(cutEv.data.zones, undefined);

  // Studio runs resumable slices (sliceSize = 2 simulates crash between slices!)
  let s1 = slice(hub, hub.tables.period.get("Release 1"), "studio", 2);
  assert.equal(s1.done, false, "partial slice persisted before crash");
  while (!s1.done) s1 = slice(hub, hub.tables.period.get("Release 1"), "studio", 2);
  const a1 = acknowledge(hub, "Release 1", order.op, "studio", "close", s1.counts);
  assert.equal(a1.state, "closing", "still closing until offline laptop confirms");
  // Replay studio ack must NOT double count!
  const a1Replay = acknowledge(hub, "Release 1", order.op, "studio", "close", s1.counts);
  assert.equal(a1Replay.replay, true);
  // Stale/wrong op ack must be ignored!
  assert.equal(acknowledge(hub, "Release 1", "wrong-op", "laptop", "close", { tasks: 99 }).ignored, true);

  // Verify studio's exclusions & preservations!
  assert.equal(hub.tables.task.get("t-done").era, "Release 1");
  assert.equal(hub.tables.task.get("t-postcut").era, null, "post-cut touched row NEVER archived");
  assert.equal(hub.tables.task.get("t-live").era, null, "live task skipped");
  assert.equal(hub.tables.task.get("t-keep").era, null, "--keep task preserved");
  assert.equal(hub.tables.session.get("ended-s").era, "Release 1");
  assert.equal(hub.tables.session.get("live-s").era, null);
  assert.equal(hub.tables.message.get(mOpen1).era, null, "open question skipped");
  assert.equal(hub.tables.message.get(mOpen2).era, null, "reply in open thread skipped");
  assert.equal(hub.tables.message.get(mClosed).era, "Release 1");
  assert.equal(hub.tables.artifact.get(aLesson).era, null, "enduring lesson preserved");
  assert.equal(hub.tables.artifact.get(aDecision).era, null, "enduring decision preserved");
  assert.equal(hub.tables.artifact.get(aKeep).era, null, "--keep file preserved");
  assert.equal(hub.tables.artifact.get(aRep1).era, "Release 1");
  assert.equal(hub.tables.artifact.get(aRep2).era, "Release 1");

  // Offline writer 'laptop' wakes up and resumes pending order!
  const resumed = resumePendingChapters(hub, "laptop");
  assert.equal(resumed.length, 1);
  assert.equal(resumed[0].state, "closed");
  const closedRow = hub.store.get("SELECT * FROM period WHERE name = 'Release 1'");
  assert.equal(closedRow.state, "closed");
  assert.equal(closedRow.tasks, 2, "t-done (studio) + t-web (laptop), zero double counts");

  // 3. Create live colliding files at /core/report.md AND /core/report (Release 1).md before reopening!
  const aLiveCollide1 = hub.tables.artifact.add({ zone: "core", kind: "report", title: "Live Report", place: "/core/REPORT.md", fold: "/core/report.md", at: 300 });
  const aLiveCollide2 = hub.tables.artifact.add({ zone: "core", kind: "report", title: "Live Suffixed", place: "/core/report - Release 1.md", fold: "/core/report - release 1.md", at: 301 });

  hub.tables.artifact.add({ zone: "core", kind: "report", title: "Notes", place: "/core/NOTES.md", fold: "/core/notes.md", at: 302 });

  // Reopen via new durable group order (deferred for multi-hub ack check)
  const reop = reopen(hub, { name: "Release 1", defer: true }, user);
  assert.equal(reop.state, "reopening");
  assert.notEqual(reop.op, order.op);

  // Studio restores & disambiguates both case-insensitive collisions while keeping live entries untouched!
  const rStudio = slice(hub, hub.tables.period.get("Release 1"), "studio");
  assert.equal(rStudio.counts.collisions.length, 2);
  assert.equal(hub.tables.artifact.get(aLiveCollide1).place, "/core/REPORT.md", "live entry untouched");
  assert.equal(hub.tables.artifact.get(aLiveCollide2).place, "/core/report - Release 1.md", "live entry 2 untouched");
  const p1 = hub.tables.artifact.get(aRep1).place;
  const p2 = hub.tables.artifact.get(aRep2).place;
  assert.equal(hub.tables.artifact.get(aRep1).era, null, "id preserved");
  assert.equal(hub.tables.artifact.get(aRep2).era, null, "id preserved");
  assert.notEqual(p1.toLowerCase(), "/core/report.md");
  assert.notEqual(p1.toLowerCase(), "/core/report - release 1.md");
  assert.equal(p1, "/core/report - Release 1 2.md");
  assert.equal(p2, "/core/notes - Release 1.md");
  assert.notEqual(p1.toLowerCase(), p2.toLowerCase(), "two restored colliding paths remain case-insensitively distinct");

  // Period is NOT retired until BOTH writers acknowledge the reopen op!
  assert.equal(acknowledge(hub, "Release 1", reop.op, "studio", "reopen").state, "reopening");
  assert.ok(hub.store.get("SELECT 1 FROM period WHERE name = 'Release 1'"), "still present before final ack");
  assert.equal(acknowledge(hub, "Release 1", order.op, "laptop", "reopen").ignored, true, "stale close op ignored");
  slice(hub, hub.tables.period.get("Release 1"), "laptop");
  assert.equal(acknowledge(hub, "Release 1", reop.op, "laptop", "reopen").state, "retired");
  assert.equal(hub.store.get("SELECT 1 FROM period WHERE name = 'Release 1'"), undefined, "retired after last ack");
  assert.equal(hub.tables.task.get("t-web").era, null);

  // 4. M1 window projection: chapter scoped only to isolated 'secret' is invisible to non-isolated agent!
  const tSec = addTask(hub, { id: "t-sec", zone: "secret", title: "Secret task", kind: "build" }, "user");
  hub.tables.task.set(tSec.id, { state: "done", finished: 400 });
  cut(hub, { name: "Secret Chapter", zones: ["secret"], writers: ["studio"], cut: { studio: 6 } }, user);
  const allChapters = periods(hub, true);
  assert.ok(allChapters.some(p => p.name === "Secret Chapter"));
  const outsider = hub.tables.session.get("live-s");
  const visibleChapters = periods(hub, outsider);
  assert.ok(!visibleChapters.some(p => p.name === "Secret Chapter"), "hidden isolated chapter omitted from window projection");
});
