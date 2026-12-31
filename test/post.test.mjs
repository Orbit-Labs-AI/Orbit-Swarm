import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel, person, root, stop } from "./kernel.mjs";
import { paired } from "./paired.mjs";
import { addTask, move } from "../modules/task.mjs";
import { post as sendMsg } from "../modules/message.mjs";
import { voice } from "../core/mail.mjs";
import { openZone } from "../modules/zone.mjs";
import {
  end, expireSuccession, lineage, members, postRight, posts,
  readySuccession, reserveSuccession
} from "../modules/post.mjs";
import { decideApprovals } from "../modules/post/lifecycle.mjs";

function openSession(hub, name, fields = {}) {
  const s = person(hub, name, { person: "user", trust: "own", ...fields });
  hub.emit("session.opened", { ref: "session/" + name, zone: s.zone, by: "user", data: { who: name, role: s.role } });
  return hub.tables.session.get(name);
}

test("D1 each zone writer seats and retires a session even when its machine is elsewhere", async t => {
  const { a, b, sync } = await paired(t);
  const name = "visitor", ref = "session/" + name;
  a.tx(() => {
    person(a, name, { zone: "pzone", state: "idle", role: "build", root: name });
    a.emit("session.opened", { ref, zone: "pzone", by: "user", data: { who: name } });
  });
  const project = async () => {
    a.reactions.settle();
    await sync(a, b);
    b.reactions.settle();
    await sync(b, a);
  };
  await project();
  const seat = () => b.tables.post.first("WHERE session=? AND zone='pzone'", name);
  assert.equal(seat()?.state, "held");
  a.tx(() => {
    a.tables.session.set(name, { state: "closed", ended: a.now() });
    a.emit("session.closed", { ref, zone: "pzone", by: "user", data: { who: name } });
  });
  await project();
  assert.equal(seat().state, "ended");
  assert.equal(a.tables.post.count("session=? AND ended IS NULL", name), 0);
  a.tx(() => {
    a.tables.session.set(name, { state: "starting", ended: null });
    a.emit("session.starting", { ref, zone: "pzone", by: "user", data: { who: name, from: "closed" } });
  });
  await project();
  assert.equal(seat().state, "held");
});

test("D1 a root lead visiting a follower holds and releases its seat on the group writer", async t => {
  const { a, b, sync } = await paired(t);
  const name = "visitor", ref = "session/" + name;
  b.tx(() => {
    person(b, name, { zone: null, role: "lead", root: name });
    b.emit("session.opened", { ref, by: "user", data: { who: name } });
  });
  for (const state of ["held", "ended"]) {
    b.reactions.settle();
    await sync(b, a);
    a.reactions.settle();
    await sync(a, b);
    assert.equal(a.tables.post.first("WHERE session=? AND zone=''", name)?.state, state);
    if (state === "held") b.tx(() => {
      b.tables.session.set(name, { state: "closed", ended: b.now() });
      b.emit("session.closed", { ref, by: "user", data: { who: name } });
    });
  }
});

test("B5 changes of post refresh the session in the stream and in the first page", t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  person(h, "visitor", { zone: "core" });
  const refs = [];
  h.listen(change => refs.push(...change.refs));
  h.tx(() => h.tables.post.add({ session: "visitor", zone: "core", role: "build", state: "held", since: h.now() }));
  assert.ok(refs.includes("session/visitor"));
  const seat = h.row("session/visitor").posts[0];
  assert.deepEqual([seat.zone, seat.role, seat.state], ["core", "build", "held"]);
  assert.deepEqual(h.read("boot").sessions.find(s => s.name === "visitor").posts, [seat]);
  h.tx(() => h.store.run("UPDATE post SET state='ended',ended=? WHERE session='visitor'", h.now()));
  assert.deepEqual(h.read("session", { id: "visitor" }).posts, []);
});

test("D1 a draining author can hand in only the live slot, not take another task or write to the old zone", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  openZone(h, "docs", { joins: "free" }, "user");
  const author = openSession(h, "writer", { zone: "core", role: "build" });
  const held = addTask(h, { id: "held", zone: "core", title: "Held", owner: author.name, state: "doing" }, "user");
  const other = addTask(h, { id: "next", zone: "core", title: "Next" }, "user");
  await h.do("agent.move", { words: [author.name, "docs/docs"] });
  const actor = { ...author, zone: "docs", role: "docs" };
  await assert.rejects(h.do("task.take", { words: [other.id] }, actor), { status: 403 });
  await assert.rejects(h.do("task.hand", { words: [other.id] }, actor), { status: 403 });
  await h.do("task.hand", { words: [held.id, "Ready"] }, actor);
  assert.equal(h.tables.task.get(held.id).state, "verify");
  assert.equal(h.tables.post.first("WHERE session='writer' AND zone='core'").state, "ended");
  await assert.rejects(h.do("task.hand", { words: [held.id] }, actor), { status: 403 });
});

test("D2 an approval cannot survive replacement of the requesting agent's original post", async t => {
  const h = kernel(t);
  for (const id of ["core", "docs", "askz"]) openZone(h, id, { joins: id === "askz" ? "ask" : "free" }, "user");
  const who = openSession(h, "writer", { zone: "core", role: "build" });
  const ask = await h.do("agent.join", { words: ["me", "askz/build"] }, who);
  await h.do("agent.move", { words: ["writer", "docs/build"], options: { now: true } });
  await assert.rejects(h.do("agent.join", { words: ["writer", "askz/build"], options: { approve: ask.requestId } }),
    { status: 409, message: /source post/ });
  assert.deepEqual(members(h, "askz"), []);
});

test("D1b starting a successor outside isolation is a caller error, not a hub failure", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  openZone(h, "staff", { isolated: true }, "user");
  openSession(h, "private-worker", { zone: "staff", origin: "hub", boundary: "staff" });
  const before = h.tables.trouble.count();
  await assert.rejects(h.do("agent.start", { options: { after: "private-worker", zone: "core" } }),
    { status: 409, message: /fresh session/ });
  assert.equal(h.tables.trouble.count(), before);
});

test("D1.1 move drains bound work in leaving, stops old broadcasts, and ends old post on hand-in", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  openZone(h, "docs", { joins: "free" }, "user");
  const ada = openSession(h, "ada", { zone: "core", role: "build" });
  const t14 = addTask(h, { id: "t14", title: "parser", zone: "core", state: "doing", owner: "ada", branch: "feat/t14" }, "user");

  const res = await h.do("agent.move", { words: ["@ada", "docs/docs", "parser done"], options: { from: "core/build" } });
  assert.equal(res.state, "held");
  assert.equal(h.tables.session.get("ada").zone, "docs");
  assert.deepEqual(posts(h, "ada").map(p => [p.zone, p.role, p.state]), [
    ["docs", "docs", "held"],
    ["core", "build", "leaving"]
  ]);
  assert.deepEqual(members(h, "core"), [], "leaving post excluded from role broadcasts");
  assert.deepEqual(members(h, "docs"), ["ada"]);
  assert.equal(postRight(h, "ada", "core").right, "say", "leaving gives no ordinary work right");
  assert.equal(h.tables.task.get(t14.id).owner, "ada", "bound task stays with author while draining");

  // Hand-in finishes the draining post atomically in the same transaction.
  move(h, t14.id, "verify", "ada");
  assert.deepEqual(posts(h, "ada").map(p => [p.zone, p.role, p.state]), [["docs", "docs", "held"]]);
});

test("D1.2 --now releases doing task with branch + handover, releases only verify slot on verify task, reroutes role mail", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  openZone(h, "docs", {}, "user");
  const ada = openSession(h, "ada", { zone: "core", role: "build" });
  const ben = openSession(h, "ben", { zone: "core", role: "build" });
  await h.do("agent.join", { words: ["@ada", "core/verify"] });

  const doingTask = addTask(h, { id: "t1", title: "build", zone: "core", state: "doing", owner: "ada", branch: "b/t1" }, "user");
  const verifyTask = addTask(h, { id: "t2", title: "check", zone: "core", state: "verify", owner: "ben", verifier: "ada", branch: "b/t2" }, "user");

  // Unread role-addressed mail to @core/build.
  h.tables.message.add({ sender: "user", at: h.now(), to: ["@core/build"], zone: "core", kind: "note", text: "build alert" });
  const msgId = h.store.value("SELECT max(id) FROM message");
  h.tables.receipt.add({ message: msgId, reader: "ada", via: "@core/build" });

  // Leave core/verify --now: only verifier clears, ben's author ownership and branch stay intact.
  await h.do("agent.leave", { words: ["@ada", "core/verify", "urgent"], options: { now: true } });
  assert.equal(h.tables.task.get(verifyTask.id).verifier, null);
  assert.equal(h.tables.task.get(verifyTask.id).owner, "ben");
  assert.equal(h.tables.task.get(verifyTask.id).state, "verify");

  // Move core/build --now: doing task returns to ready with branch preserved, handover requested, role mail rerouted to ben.
  await h.do("agent.move", { words: ["@ada", "docs/docs", "switch"], options: { from: "core/build", now: true } });
  const released = h.tables.task.get(doingTask.id);
  assert.deepEqual([released.state, released.owner, released.branch], ["ready", null, "b/t1"]);
  assert.match(h.tables.message.first("ORDER BY id DESC").text, /handover/i);
  assert.ok(h.store.value("SELECT 1 FROM receipt WHERE message = ? AND reader = 'ben'", msgId), "unread @core/build mail rerouted to remaining builder");
});

test("D1.3 --with enforces all six rules and leaves source intact on refusal", async t => {
  const h = kernel(t);
  openZone(h, "core", { project: { repo: "repo-a" } }, "user");
  openZone(h, "docs", { project: { repo: "repo-a" } }, "user");
  openZone(h, "other", { project: { repo: "repo-b" } }, "user");
  openZone(h, "sec", { isolated: true }, "user");
  openSession(h, "ada", { zone: "core", role: "build" });

  const solo = addTask(h, { id: "solo", title: "solo", zone: "core", state: "doing", owner: "ada", branch: "b/solo" }, "user");
  const packed = addTask(h, { id: "packed", title: "packed", zone: "core", state: "doing", owner: "ada", pack: "p1" }, "user");
  const mod = addTask(h, { id: "mod", title: "mod", zone: "core", kind: "module", state: "doing", owner: "ada" }, "user");
  const child = addTask(h, { id: "child", title: "child", zone: "core", parent: mod.id, state: "doing", owner: "ada" }, "user");

  // Reject --with + --now.
  await assert.rejects(h.do("agent.move", { words: ["@ada", "docs/docs"], options: { with: "T" + solo.number, now: true } }), /combine/);
  // Rule 2: packed / module / module child rejected.
  await assert.rejects(h.do("agent.move", { words: ["@ada", "docs/docs"], options: { with: "T" + packed.number } }), /pack|module/);
  await assert.rejects(h.do("agent.move", { words: ["@ada", "docs/docs"], options: { with: "T" + mod.number } }), /module/);
  await assert.rejects(h.do("agent.move", { words: ["@ada", "docs/docs"], options: { with: "T" + child.number } }), /module/);
  // Rule 4: different repository rejected.
  await assert.rejects(h.do("agent.move", { words: ["@ada", "other/build"], options: { with: "T" + solo.number } }), /repository/);
  // Rule 5: isolated target rejected.
  await assert.rejects(h.do("agent.move", { words: ["@ada", "sec/build"], options: { with: "T" + solo.number } }), /isolated/);
  // Rule 6: verify role cannot own doing work moved with --with.
  await assert.rejects(h.do("agent.move", { words: ["@ada", "docs/verify"], options: { with: "T" + solo.number } }), /cannot own/);

  // Source remained completely untouched after all refusals.
  assert.deepEqual(posts(h, "ada").map(p => [p.zone, p.role, p.state]), [["core", "build", "held"]]);
  assert.equal(h.tables.task.get(solo.id).zone, "core");

  h.store.run("INSERT INTO tagged(task, tag, zone) VALUES (?, ?, ?)", solo.id, "feature", "core");
  // Clear other doing tasks so old post ends cleanly.
  for (const id of [packed.id, mod.id, child.id]) move(h, id, "done", "user");
  await h.do("agent.move", { words: ["@ada", "docs/build"], options: { with: "T" + solo.number } });
  const moved = h.tables.task.get(solo.id);
  assert.equal(h.store.value("SELECT zone FROM tagged WHERE task=?", solo.id), "docs");
  assert.deepEqual([moved.zone, moved.owner, moved.branch], ["docs", "ada", "b/solo"]);
  assert.deepEqual(posts(h, "ada").map(p => [p.zone, p.role, p.state]), [["docs", "build", "held"]]);
});

test("D1.4 cross-home move returns place error; succession reservation races keys, ready and expiry safely", async t => {
  const h = kernel(t);
  h.now = () => 10_000;
  openZone(h, "core", { home: "studio" }, "user");
  openZone(h, "docs", { home: "laptop" }, "user");
  openSession(h, "ada", { zone: "core", role: "build" });

  // Simulate helm with two homes.
  h.live.helm = { homeOf: ref => ref === "zone/docs" ? "laptop" : "studio", lead: () => "studio" };
  await assert.rejects(
    h.do("agent.move", { words: ["@ada", "docs/docs"] }),
    err => err.code === "place" && /laptop/.test(err.message) && /agent start/.test(err.next?.[0] ?? "")
  );
  delete h.live.helm;

  // Reservation race: second key blocked, same key with different args blocked, same key idempotent.
  const r1 = reserveSuccession(h, { key: "k-1", predecessor: "ada", targetHome: "laptop", targetZone: "docs", targetRole: "docs", ttlMs: 5000 });
  assert.equal(r1.state, "reserved");
  assert.throws(() => reserveSuccession(h, { key: "k-2", predecessor: "ada", targetHome: "laptop", targetZone: "docs", targetRole: "docs" }), /already reserved/);
  assert.throws(() => reserveSuccession(h, { key: "k-1", predecessor: "ada", targetHome: "laptop", targetZone: "core", targetRole: "docs" }), /different/);
  assert.equal(reserveSuccession(h, { key: "k-1", predecessor: "ada", targetHome: "laptop", targetZone: "docs", targetRole: "docs" }).req_key, "k-1");

  // Ready wins before expiry -> confirms once, closes predecessor, replay returns confirmed, late expire never reactivates predecessor.
  h.now = () => 12_000;
  const conf = readySuccession(h, { key: "k-1", predecessor: "ada", targetSession: "ada-2" });
  assert.equal(conf.state, "confirmed");
  assert.equal(conf.root, "ada");
  assert.equal(h.tables.session.get("ada").state, "closed");
  assert.equal(readySuccession(h, { key: "k-1", predecessor: "ada", targetSession: "ada-2" }).replay, true);
  h.now = () => 20_000;
  assert.equal(expireSuccession(h, { predecessor: "ada", key: "k-1" }).state, "confirmed");
  assert.equal(h.tables.session.get("ada").state, "closed");

  // Replay reserve after confirmation returns confirmed idempotently (look-neon #33468).
  assert.equal(reserveSuccession(h, { key: "k-1", predecessor: "ada", targetHome: "laptop", targetZone: "docs", targetRole: "docs" }).state, "confirmed");

  // Expiry wins: restores predecessor, rejects late ready, and allows a second handover key while old key stays replayable (#33468).
  openSession(h, "ben", { zone: "core", role: "build" });
  h.now = () => 30_000;
  reserveSuccession(h, { key: "k-3", predecessor: "ben", targetHome: "laptop", targetZone: "docs", targetRole: "docs", ttlMs: 5000 });
  h.now = () => 36_000;
  assert.equal(expireSuccession(h, { predecessor: "ben", key: "k-3" }).state, "expired");
  assert.equal(h.tables.session.get("ben").state, "idle");
  assert.throws(() => readySuccession(h, { key: "k-3", predecessor: "ben", targetSession: "ben-2" }), /expired/);
  assert.equal(reserveSuccession(h, { key: "k-4", predecessor: "ben", targetHome: "laptop", targetZone: "docs", targetRole: "docs", ttlMs: 5000 }).state, "reserved");
  assert.equal(reserveSuccession(h, { key: "k-3", predecessor: "ben", targetHome: "laptop", targetZone: "docs", targetRole: "docs" }).state, "expired");
});

test("D2 + P23 approvals by request ID, 4th post approval, 60m lineage cooldown, withdraw vs decline, stale move refusal", async t => {
  const h = kernel(t);
  let clock = 1_000_000;
  h.now = () => clock;
  openZone(h, "core", { joins: "near" }, "user");
  openZone(h, "core.parser", { joins: "near" }, "user");
  openZone(h, "core.index", { joins: "near" }, "user");
  openZone(h, "docs", { joins: "ask" }, "user");

  const ada = openSession(h, "ada", { zone: "core", role: "build" });
  const peer = openSession(h, "peer", { zone: "core", role: "build" });

  // Self-join near working roles works without approval (P23).
  await h.do("agent.join", { words: ["me", "core.parser/verify"] }, ada);
  await h.do("agent.join", { words: ["me", "core.index/verify"] }, ada);
  // Unknown role fails.
  await assert.rejects(h.do("agent.join", { words: ["me", "core/tester"] }, ada), err => err.code === "unknown");
  // Third party without zone leadership refused.
  await assert.rejects(h.do("agent.join", { words: ["@peer", "core.parser/verify"] }, ada), err => err.code === "right");

  // 4th post in ask zone -> asked with unique requestId; requester cannot approve own request; owner approves exact ID (NOT a 5th post!).
  const asked = await h.do("agent.join", { words: ["me", "docs/docs", "need docs"], options: { ends: "2h" } }, ada);
  assert.equal(asked.state, "asked");
  assert.equal(asked.asks, "zone");
  await assert.rejects(h.do("agent.join", { words: ["@ada", "docs/docs"], options: { approve: asked.requestId } }, ada), /cannot approve/);
  const approved = await h.do("agent.join", { words: ["@ada", "docs/docs"], options: { approve: asked.requestId } });
  assert.equal(approved.state, "held");
  assert.equal(posts(h, "ada").length, 4);

  // 5th post fails with much (429).
  await assert.rejects(h.do("agent.join", { words: ["@ada", "core/docs"] }), err => err.code === "much" && err.status === 429);

  // Self-promotion to coord asks; declining triggers 60m cooldown across the lineage!
  await h.do("agent.leave", { words: ["@ada", "core.index/verify"], options: { now: true } });
  const cAsk = await h.do("agent.join", { words: ["me", "core/coord"] }, ada);
  assert.equal(cAsk.state, "asked");
  assert.equal(h.tables.zone.get("core").chief, null);
  await h.do("agent.leave", { words: ["@ada", "core/coord", "not ready"], options: { decline: cAsk.requestId } });

  // Cooldown blocks immediate re-request from ada AND from her successor ada-2!
  clock += 14 * 60_000;
  await assert.rejects(h.do("agent.join", { words: ["me", "core/coord"] }, ada), err => err.code === "again" && /14m ago/.test(err.message));
  person(h, "ada-2", { zone: "core", role: "build", before: "ada", since: clock, person: "user", trust: "own" });
  h.tables.session.set("ada", { after: "ada-2", ended: clock });
  h.emit("session.opened", { ref: "session/ada-2", zone: "core", by: "hub", data: { who: "ada-2", role: "build" } });
  assert.equal(lineage(h, "ada-2").root, "ada");
  await assert.rejects(h.do("agent.join", { words: ["me", "core/coord"] }, h.tables.session.get("ada-2")), err => err.code === "again");

  // After 60m cooldown passes, request succeeds; withdrawing does NOT start cooldown.
  clock += 47 * 60_000;
  const cAsk2 = await h.do("agent.join", { words: ["me", "core/coord"] }, h.tables.session.get("ada-2"));
  assert.equal(cAsk2.state, "asked");
  await h.do("agent.leave", { words: ["me", "core/coord"], options: { decline: cAsk2.requestId } }, h.tables.session.get("ada-2"));
  const cAsk3 = await h.do("agent.join", { words: ["me", "core/coord"] }, h.tables.session.get("ada-2"));
  assert.equal(cAsk3.state, "asked");
});

test("D3 --ends expires across hub restart; capacity cap serializes last slot and lowers without killing", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 5_000_000 });
  const file = root + "/timed-posts.sqlite";
  const h = kernel(t, file);
  openZone(h, "core", { most: 2 }, "user");
  openZone(h, "core.parser", {}, "user");
  openSession(h, "a1", { zone: "core", role: "build" });
  openSession(h, "a2", { zone: "core", role: "build" });
  // Third agent hits parent cap of 2!
  openSession(h, "a3", { zone: "docs", role: "build" });
  openZone(h, "docs", {}, "user");
  await assert.rejects(h.do("agent.join", { words: ["@a3", "core.parser/verify"] }), err => err.code === "much" && /2 of 2/.test(err.message));

  // Existing member a1 joining child core.parser does NOT increase distinct headcount in core (still 2 of 2)!
  await h.do("agent.join", { words: ["@a1", "core.parser/verify"], options: { ends: "2h" } });
  assert.deepEqual(members(h, "core.parser", { role: "verify" }), ["a1"]);

  // Lowering --most below current headcount never kills a1 or a2.
  await h.do("zone.set", { words: ["core"], options: { most: "1" } });
  assert.deepEqual(members(h, "core", { below: true }), ["a1", "a2"]);

  // Restart hub and verify --ends still fires on time!
  await stop(h);
  const h2 = kernel(t, file);
  await h2.start();
  t.mock.timers.tick(2 * 3600_000 - 1);
  assert.deepEqual(members(h2, "core.parser", { role: "verify" }), ["a1"]);
  t.mock.timers.tick(1);
  assert.deepEqual(members(h2, "core.parser", { role: "verify" }), []);
  assert.deepEqual(members(h2, "core"), ["a1", "a2"]);
});

test("D1b isolated post blocks cross-boundary join/move and closes session when last isolated post ends", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  openZone(h, "core.staff", { isolated: true }, "user");
  openSession(h, "ada", { zone: "core", role: "build" });
  await assert.rejects(h.do("agent.join", { words: ["@ada", "core.staff/verify"] }), err => err.code === "clash");

  const sec = openSession(h, "sec-agent", { zone: "core.staff", role: "build" });
  await assert.rejects(h.do("agent.move", { words: ["@sec-agent", "core/build"] }), err => err.code === "clash");
  await h.do("agent.leave", { words: ["@sec-agent", "core.staff/build"], options: { now: true } });
  assert.equal(h.tables.session.get("sec-agent").state, "closed");

  // Non-isolated session leaving its last post becomes display reader with 0 post rights.
  await h.do("agent.leave", { words: ["@ada", "core/build"], options: { now: true } });
  assert.equal(h.tables.session.get("ada").role, "reader");
  assert.equal(h.tables.session.get("ada").zone, null);
  assert.equal(h.tables.session.get("ada").ended, null);
  assert.equal(postRight(h, "ada", "core").level, 0);
});

test("pure decideApprovals matches specification truth table across all 192 combinations", () => {
  const bools = [false, true];
  for (const isRoot of bools)
  for (const callerIsSelf of bools)
  for (const callerIsOwnerPerson of bools)
  for (const callerIsZoneLead of bools)
  for (const foreign of bools)
  for (const isolated of bools)
  for (const isChief of bools)
  for (const sameTopLevel of bools)
  for (const joins of ["near", "free", "ask"]) {
    const out = decideApprovals({ isRoot, callerIsSelf, callerIsOwnerPerson, callerIsZoneLead, foreign, isolated, isChief, joins, sameTopLevel });
    if (isRoot) {
      assert.equal(out.ok, callerIsOwnerPerson && callerIsZoneLead && !foreign);
    } else if (callerIsSelf) {
      assert.equal(out.ok, true);
      const immediate = !isChief && !isolated && (joins === "free" || (joins === "near" && sameTopLevel));
      assert.deepEqual(out.needs, immediate ? [] : ["zone"]);
    } else if (callerIsZoneLead) {
      assert.equal(out.ok, true);
      assert.deepEqual(out.needs, foreign ? ["person"] : []);
    } else if (callerIsOwnerPerson && !foreign) {
      assert.equal(out.ok, true);
      assert.deepEqual(out.needs, ["zone"]);
    } else {
      assert.equal(out.ok, false);
      assert.equal(out.code, "right");
    }
  }
});

test("post.ended transfers only the ended post's unread role mail and never to its sender", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  openZone(hub, "docs", {}, "user");
  const sender = openSession(hub, "ada", { zone: "core", role: "build" });
  const ben = openSession(hub, "ben", { zone: "core", role: "build" });
  hub.tables.post.add({ session: "ben", zone: "docs", role: "build", state: "held", since: hub.now() });
  const from = { name: sender.name, person: "user", trust: "swarm", zone: "core" };
  const personal = hub.tx(() => sendMsg(hub, { type: "question", from, to: ["@ben"], zone: "core", text: "Personal for ben" })).id;
  const coreMail = hub.tx(() => sendMsg(hub, { type: "question", from, to: ["@core/build"], zone: "core", text: "Core build mail" })).id;
  const docsMail = hub.tx(() => sendMsg(hub, { type: "question", from, to: ["@docs/build"], zone: "docs", text: "Docs build mail" })).id;
  hub.reactions.settle();
  // Cora joins the docs role after the message, so she is an eligible substitute who does not have it yet.
  openSession(hub, "cora", { zone: "docs", role: "build" });
  hub.tx(() => hub.modules.post.end(hub, "ben", { post: "docs/build", now: true, why: "moved on" }));
  hub.reactions.settle();
  const receipts = id => hub.store.all("SELECT reader, via, instead FROM receipt WHERE message=? ORDER BY reader, instead", id);
  assert.deepEqual(receipts(personal).map(x => [x.reader, x.instead]), [["ben", null]], "personal mail stays with ben");
  assert.deepEqual(receipts(coreMail).map(x => [x.reader, x.instead]), [["ben", null]], "mail for a kept post stays with ben");
  assert.deepEqual(hub.store.all("SELECT reader, via, instead FROM receipt WHERE message=? AND instead IS NOT NULL", docsMail)
    .map(x => [x.reader, x.via, x.instead]), [["cora", "@docs/build", "ben"]], "only ended-post mail passes to its substitute");
  assert.ok(!receipts(personal).some(x => x.reader === "ada") && !receipts(coreMail).some(x => x.reader === "ada") && !receipts(docsMail).some(x => x.reader === "ada"),
    "the sender never receives its own message");
  const unread = hub.store.all("SELECT message FROM unread WHERE reader='ben'").map(x => x.message);
  assert.ok(unread.includes(personal) && unread.includes(coreMail) && !unread.includes(docsMail));
  assert.equal(voice(hub, coreMail, "ben"), "ben", "voice on the kept post remains");
  assert.equal(voice(hub, docsMail, "ben"), undefined, "voice leaves with the substituted receipt");
  assert.equal(voice(hub, docsMail, "cora"), "ben", "the substitute carries the original reader's voice");
});

test("#36997 agent.leave --now and post expiry succeed on a sole draining or expired post without 403", async t => {
  const h = kernel(t);
  let now = 2_000_000;
  h.now = () => now;
  openZone(h, "core", {}, "user");
  openZone(h, "secret", { isolated: true }, "user");

  openSession(h, "drainer", { zone: "core", role: "build" });
  const t1 = addTask(h, { id: "t-drain-1", zone: "core", title: "Bound work", state: "doing", owner: "drainer" }, "user");
  const drain = await h.do("agent.leave", { words: ["@drainer", "core/build", "start drain"] });
  assert.equal(drain.state, "leaving");
  const forced = await h.do("agent.leave", { words: ["@drainer", "core/build", "force now"], options: { now: true } });
  assert.equal(forced.state, "ended");
  assert.equal(h.tables.task.get(t1.id).state, "ready");
  assert.equal(h.tables.task.get(t1.id).owner, null);
  const handover = h.tables.message.first("ORDER BY id DESC");
  assert.match(handover.text, /handover/i);
  assert.equal(handover.zone, null);

  openSession(h, "exp-held", { zone: "core", role: "build" });
  h.store.run("UPDATE post SET until=?, wake=? WHERE session='exp-held' AND zone='core'", now + 1000, now + 1000);
  const t2 = addTask(h, { id: "t-exp-held", zone: "core", title: "Expiring held", state: "doing", owner: "exp-held" }, "user");

  openSession(h, "exp-leaving", { zone: "core", role: "build" });
  h.store.run("UPDATE post SET until=?, wake=? WHERE session='exp-leaving' AND zone='core'", now + 1000, now + 1000);
  const t3 = addTask(h, { id: "t-exp-leaving", zone: "core", title: "Expiring leaving", state: "doing", owner: "exp-leaving" }, "user");
  await h.do("agent.leave", { words: ["@exp-leaving", "core/build", "drain before expiry"] });

  now += 2000;
  for (const who of ["exp-held", "exp-leaving"]) {
    const row = h.tables.post.first("WHERE session=? AND zone='core'", who);
    h.tx(() => h.modules.post.due["post.expire"].run(h, row));
    assert.equal(h.tables.post.first("WHERE session=? AND zone='core'", who).state, "ended");
  }
  assert.equal(h.tables.task.get(t2.id).state, "ready");
  assert.equal(h.tables.task.get(t3.id).state, "ready");

  openSession(h, "iso-drainer", { zone: "secret", role: "build", boundary: "secret" });
  const tIso = addTask(h, { id: "t-iso-drain", zone: "secret", title: "Secret work", state: "doing", owner: "iso-drainer" }, "user");
  const msgCountBefore = h.store.value("SELECT count(*) FROM message WHERE zone IS NULL");
  await h.do("agent.leave", { words: ["@iso-drainer", "secret/build", "drain"] });
  await h.do("agent.leave", { words: ["@iso-drainer", "secret/build", "force now"], options: { now: true } });
  assert.equal(h.tables.task.get(tIso.id).state, "ready");
  assert.equal(h.tables.session.get("iso-drainer").state, "closed");
  assert.equal(h.store.value("SELECT count(*) FROM message WHERE zone IS NULL"), msgCountBefore, "isolated handover must never leak into a zone-less message");
});
