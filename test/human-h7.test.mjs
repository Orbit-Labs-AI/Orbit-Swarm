import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { kernel, person, speaker } from "./kernel.mjs";
import { paired } from "./paired.mjs";
import { split, take } from "../core/text.mjs";
import { format } from "../core/answer.mjs";
import { addTask } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";
import { noticePass } from "../modules/human/followup.mjs";
import { read } from "../core/access.mjs";
import { local } from "../core/rights.mjs";
import { channel } from "../core/stream.mjs";

const USER_TERM = { name: "user", person: "user", role: "user", proof: "terminal", end: "studio", machine: "studio", final: true };
const USER_PHONE = { name: "user", person: "user", role: "user", proof: "device", end: "iphone", surface: "phone", final: true };
const USER_WEB = { name: "user", person: "user", role: "user", proof: "device", end: "browser", surface: "web", final: true };
const ALICE = { name: "alice", person: "alice", role: "person", proof: "terminal", end: "alice.mac", final: true };

function addMember(hub, id, zone = "*", level = 4) {
  hub.tables.person.add({ id, state: "open", at: hub.now(), salt: id });
  hub.tables.granted.add({ person: id, zone, level, by: "user", at: hub.now() });
}

test("H5 order module: guard-first secret masking, --dry, >64KiB artifact, --look leaves the planner free, 24h per-submitter dedup and P22 replay", async t => {
  const hub = kernel(t);
  let now = 1_000_000;
  hub.now = () => now;
  const h = hub.modules.human;
  const lead = person(hub, "captain", { role: "lead", zone: null });
  openZone(hub, "core", { chief: lead.name });
  addMember(hub, "alice", "core", 4);

  // Guard-first: secret is masked and requires confirmation; raw secret is NEVER stored!
  const withSecret = h.placeOrder(hub, { text: "1. Deploy API using token ghp_1234567890abcdefghij1234567890abcdef" }, USER_TERM);
  assert.equal(withSecret.confirm, true);
  assert.equal(withSecret.masked, true);
  assert.doesNotMatch(withSecret.sanitized, /ghp_1234567890/);
  assert.equal(hub.tables.task.count("kind = 'request'"), 0);

  // --dry previews points without DB writes
  const dry = h.placeOrder(hub, { text: "1. Export PDF\n2. Export CSV", dry: true }, USER_TERM);
  assert.equal(dry.dry, true);
  assert.equal(dry.points.length, 2);
  assert.equal(hub.tables.task.count("kind = 'request'"), 0);

  // Identical words from DIFFERENT submitters stay distinct (never merged by words alone!)
  const ordUser = h.placeOrder(hub, { text: "1. Export PDF\n2. Export CSV", zone: "core", look: true, budget: "$20", key: "k-user" }, USER_TERM);
  const ordAlice = h.placeOrder(hub, { text: "1. Export PDF\n2. Export CSV", zone: "core", look: true, budget: "$20", key: "k-alice" }, ALICE);
  assert.notEqual(ordUser.id, ordAlice.id);
  assert.equal(h.halted(hub, "task/" + ordUser.id).length, 0);
  assert.equal(hub.tables.task.get(ordUser.id).spec.look, true);

  // P22: another person retrying with user's key CANNOT claim user's request!
  assert.throws(() => h.placeOrder(hub, { text: "1. Export PDF\n2. Export CSV", zone: "core", look: true, budget: "$20", key: "k-user" }, ALICE), err => err.code === "right");

  // Same submitter within 24h with identical params deduplicates; same key replays even after completion!
  const dup = h.placeOrder(hub, { text: "1. Export PDF\n2. Export CSV", zone: "core", look: true, budget: "$20" }, USER_TERM);
  assert.equal(dup.id, ordUser.id);
  hub.tables.task.set(ordUser.id, { state: "done" });
  const replayAfterDone = h.placeOrder(hub, { text: "1. Export PDF\n2. Export CSV", zone: "core", look: true, budget: "$20", key: "k-user" }, USER_TERM);
  assert.equal(replayAfterDone.id, ordUser.id);
  assert.equal(replayAfterDone.replayed, true);

  // >64 KiB order stored as linked artifact under same rights
  const huge = Array.from({ length: 1200 }, (_, i) => `${i + 1}. Keep requirement line number ${i + 1} with sufficient descriptive text for testing size.`).join("\n");
  assert.ok(Buffer.byteLength(huge, "utf8") > 64 * 1024);
  const args = { text: huge, zone: "core" };
  const member = { name: "alice", person: "alice", role: "member", proof: "device", trust: "member" };
  const bigOrd = await hub.do("order", { args }, member);
  assert.equal(bigOrd.points.length, 1200);
  const { wordsArtifact } = hub.tables.task.get(bigOrd.id).spec;
  const file = await hub.modules.context.open(hub, "A" + wordsArtifact, member);
  assert.ok(file.text === huge);
  assert.equal((await hub.do("order", { args }, member)).id, bigOrd.id);
  assert.equal(hub.tables.artifact.count("zone='core' AND kind='doc'"), 1);
});

test("S60 and S67: away summary freezes bounds, replay uses exact bounds under rights, only away.seen advances bell.digested", async t => {
  const hub = kernel(t);
  let now = 10_000_000;
  hub.now = () => now;
  const h = hub.modules.human;
  hub.setTo("userLanguage", "en");
  const lead = person(hub, "captain", { role: "lead", zone: null });
  openZone(hub, "core", { chief: lead.name });

  // Raise 7 notices settled below (to verify 5-line cap + 'more' count)
  for (let i = 1; i <= 7; i++) {
    const q = h.raise(hub, {
      type: "question", zone: "core",
      title: `Style choice number ${i}?`, why: "Formatting choice.",
      options: ["a|Choice A|Simpler", "b|Choice B|Compact"],
      recommend: "a", because: "Consistent."
    }, person(hub, "ada-" + i, { role: "build", zone: "core" }));
    h.settleNotice(hub, q.id, { answer: "a", rev: 1 }, lead);
    now += 1000;
  }

  // Open away summary -> freezes (from, to, watermark)
  const summary = hub.read("away", {}, { owner: true, person: "user" });
  assert.ok(summary.watermark);
  assert.equal(summary.without.length, 5);
  assert.equal(summary.more.without, 2);
  // Opening summary does NOT advance bell.digested!
  assert.equal(h.mergedDigested(hub, "user"), null);

  // A later message/notice arrives AFTER summary opened
  now += 5000;
  const late = h.raise(hub, {
    type: "question", zone: "core",
    title: "Late arrival after summary?", why: "Arrived later.",
    options: ["yes|Yes|Do it", "no|No|Skip"], recommend: "yes", because: "Important."
  }, lead);

  // S67 Replay uses exact frozen [from, to] bounds and NEVER acknowledges summary!
  const replay = h.awayReplayBounds(hub, summary.watermark, { owner: true, person: "user" });
  assert.equal(replay.since, summary.from);
  assert.equal(replay.until, summary.to);
  assert.equal(h.mergedDigested(hub, "user"), null);

  // Quick answer on phone does NOT advance away summary position!
  h.settleNotice(hub, late.id, { answer: "yes", rev: 1 }, USER_PHONE);
  assert.equal(h.mergedDigested(hub, "user"), null);

  // Explicit away.seen advances bell.digested to frozen summary.to across devices (max-merge), NOT skipping late arrival!
  hub.tables.device.add({ id: USER_WEB.end, person: "user", kind: "page", state: "open", pin: USER_WEB.end, at: hub.now() });
  await hub.do("away.seen", { words: [summary.watermark] }, { ...USER_WEB, trust: "own" });
  const merged = h.mergedDigested(hub, "user");
  const lateRow = hub.store.get("SELECT at FROM notice WHERE id = ?", late.id);
  assert.equal(merged.to, summary.to);
  assert.ok(merged.to < lateRow.at, "late arrival after summary.to must NOT be marked seen!");

  // Next away summary starts at merged.to and catches the later event!
  now += 1000;
  const summary2 = hub.read("away", {}, { owner: true, person: "user" });
  assert.equal(summary2.from, summary.to);
});

test("S60 member summaries and direct callers never see an isolated decision or trouble", async t => {
  const hub = kernel(t), h = hub.modules.human;
  const alice = { name: "alice", person: "alice", role: "member", trust: "member", proof: "terminal" };
  openZone(hub, "core");
  openZone(hub, "secret", { isolated: true });
  addMember(hub, alice.person, "core", 3);
  for (const zone of ["core", "secret"]) {
    const n = h.raise(hub, { type: "question", title: zone + " decision", why: "Pending.", zone });
    h.settleNotice(hub, n.id, { text: "Approved", rev: 1 }, USER_TERM);
    hub.tables.notice.set(n.id, { how: "standing" });
    hub.tables.trouble.add({ class: "network", cause: zone, state: "open", first: hub.now(), last: hub.now(),
      title: zone + " outage", zone, person: "user", scope: "zone", hub: "here" });
  }
  const window = hub.through(alice);
  assert.deepEqual(hub.read("standing", {}, alice), []);
  await hub.do("bell.set", { args: { calls: "urgent" } }, alice);
  assert.equal(hub.read("bell", {}, alice).devices[0].calls, "urgent");
  for (const summary of [hub.read("away", {}, alice), h.showAway(window, {}, alice), h.showAway(hub, {}, alice)]) {
    assert.deepEqual(summary.without.map(n => n.title), ["core decision"]);
    assert.doesNotMatch(JSON.stringify(summary), /secret/);
    assert.equal(window.store.value("SELECT stamp FROM away_stamp"), undefined);
    assert.throws(() => h.ackAwaySeen(hub, summary.watermark, USER_TERM), /watermark/);
    await hub.do("away.seen", { words: [summary.watermark] }, alice);
  }
  assert.ok(h.mergedDigested(hub, "alice"));
  assert.equal(h.mergedDigested(hub, "user"), null);
});

test("S60 boot offers only bounds after a two-hour absence and does not acknowledge", t => {
  const hub = kernel(t);
  let now = 1_000_000;
  hub.now = () => now;
  const from = now;
  hub.modules.human.recordPersonLook(hub, "user", { at: now });
  now += 7_199_999;
  assert.equal(hub.read("boot").away, null);
  now++;
  assert.deepEqual(hub.read("boot").away, { from, to: now });
  assert.equal(hub.modules.human.mergedDigested(hub, "user"), null);
});

test("S60 viewing or settling one notice without away.seen keeps boot.away until away.seen", async t => {
  const hub = kernel(t);
  let now = 10_000_000;
  hub.now = () => now;
  const h = hub.modules.human;
  openZone(hub, "core");
  addMember(hub, "alice", "core", 3);
  const n1 = h.raise(hub, { type: "question", title: "Pick A or B?", why: "Need a choice.", zone: "core",
    options: ["a|Option A|Fast", "b|Option B|Safe"], recommend: "a", because: "Faster." });
  const n2 = h.raise(hub, { type: "question", title: "Pick C or D?", why: "Second choice.", zone: "core",
    options: ["c|Option C|Small", "d|Option D|Large"], recommend: "c", because: "Smaller." });
  h.recordPersonLook(hub, "user", { at: now });
  h.recordPersonLook(hub, "alice", { at: now });
  const beforeAbsence = now;
  const HOUR = 3_600_000;
  now += 3 * HOUR;

  // After 3h away, boot.away offers bounds for both owner and authenticated human member
  assert.deepEqual(hub.read("boot").away, { from: beforeAbsence, to: now });
  assert.deepEqual(hub.read("boot", {}, { name: "alice", person: "alice", role: "member", trust: "member", proof: "terminal" }).away, { from: beforeAbsence, to: now });
  const initialSummary = hub.read("away");

  hub.tables.device.add({ id: "browser", person: "user", kind: "page", pin: "pin-browser", state: "open", at: now });
  hub.tables.device.add({ id: "iphone", person: "user", kind: "page", pin: "pin-iphone", state: "open", at: now });
  const web = { ...USER_WEB, trust: "own", owner: true };
  const phone = { ...USER_PHONE, trust: "own", owner: true };

  // Viewing and settling ONE notice calls recordPersonLook, yet boot.away must persist until away.seen
  now += 10_000;
  await hub.do("notice.seen", { words: [String(n1.id)] }, web);
  h.settleNotice(hub, n1.id, { answer: "a", rev: 1 }, web);
  now += 5_000;
  assert.deepEqual(hub.read("boot").away, { from: beforeAbsence, to: now });
  assert.equal(h.mergedDigested(hub, "user"), null);

  // Viewing a second notice still keeps boot.away alive
  now += 10_000;
  await hub.do("notice.seen", { words: [String(n2.id)] }, phone);
  assert.deepEqual(hub.read("boot").away, { from: beforeAbsence, to: now });

  // Dismissing with the initial watermark (even captured before viewing n1) clears boot.away across devices
  await hub.do("away.seen", { words: [initialSummary.watermark] }, phone);
  assert.equal(hub.read("boot").away, null);
});

test("S60 away.seen is emitted once and visible only to that person across log, stream, parts, replay, traces and paired hubs", async t => {
  const hub = kernel(t);
  let now = 20_000_000;
  hub.now = () => now;
  openZone(hub, "core");
  addMember(hub, "alice", "core", 3);
  addMember(hub, "bob", "*", 5);
  const ada = person(hub, "ada", { role: "build", zone: "core" });
  hub.tables.device.add({ id: "iphone", person: "user", kind: "page", pin: "pin-iphone", state: "open", at: now });
  hub.tables.granted.add({ person: "guest", zone: "core", level: 1, by: "user", at: now });

  const userLocal = local;
  const userPhone = { name: "user", person: "user", role: "member", trust: "outside", proof: "device", surface: "phone", end: "iphone" };
  const alice = { name: "alice", person: "alice", role: "member", trust: "member", proof: "terminal" };
  const bob = { name: "bob", person: "bob", role: "member", trust: "member", proof: "terminal" };
  const agent = { name: ada.name, person: "user", role: "build", trust: "own", zone: "core", session: ada.name };
  const guest = { name: "guest", person: "guest", role: "guest", trust: "outside", proof: null };
  const asAlice = { ...local, as: "alice" };
  const asUser = { ...local, as: "user" };

  const userSummary = hub.read("away", {}, userLocal);
  const aliceSummary = hub.read("away", {}, alice);
  await hub.do("away.seen", { words: [userSummary.watermark] }, userLocal);
  await hub.do("away.seen", { words: [aliceSummary.watermark] }, alice);

  const raw = hub.events.all("WHERE kind='away.seen' ORDER BY seq");
  assert.equal(raw.length, 2);
  const userEv = raw.find(e => e.by === "user");
  const aliceEv = raw.find(e => e.by === "alice");
  assert.equal(userEv.ref, "person/user");
  assert.equal(aliceEv.ref, "person/alice");
  assert.equal(userEv.data?.person, "user");
  assert.equal(userEv.data?.routine, true);
  assert.equal(aliceEv.data?.person, "alice");

  const tryRead = async (name, args, who) => { try { return await read(hub, name, args, who); } catch (e) { if (e.status === 404 || e.status === 403) return null; throw e; } };
  const seenBy = async who => {
    const log = ((await tryRead("log", { kind: "away.seen" }, who)) ?? []).map(e => e.by);
    const chan = channel(hub, who, { kind: "away.seen" });
    const streamEvents = chan.page(chan.position(0), chan.position()).rows.map(e => e.by);
    const parts = ((await tryRead("pyramid", { of: "log", kind: "away.seen" }, who)) ?? []).reduce((n, r) => n + r.n, 0);
    const rep = await tryRead("replay", { since: now - 1000, until: now + 1000 }, who);
    const replayHas = Boolean(rep?.kinds?.includes("away.seen"));
    const repWords = ((await tryRead("replay", { part: "event", since: now - 1000, until: now + 1000 }, who)) ?? []).map(r => r[0]);
    return { log, streamEvents, parts, replayHas, repWords };
  };

  const uSeen = await seenBy(userLocal);
  assert.deepEqual(uSeen.log, ["user"]);
  assert.deepEqual(uSeen.streamEvents, ["user"]);
  assert.equal(uSeen.parts, 1);
  assert.equal(uSeen.replayHas, true);
  assert.ok(uSeen.repWords.every(w => !/alice/i.test(w)));
  assert.equal(read(hub, "event", { seq: String(userEv.seq) }, userLocal)?.by, "user");
  assert.equal(read(hub, "event", { seq: String(aliceEv.seq) }, userLocal), undefined);
  assert.deepEqual(read(hub, "trace", { ref: "person/alice" }, userLocal).rows, []);
  const userAfter = hub.read("away", {}, userLocal);
  assert.deepEqual(hub.modules.human.awayReplayBounds(hub, userAfter.watermark, userLocal).events.filter(e => e.kind === "away.seen").map(e => e.by), ["user"]);

  // Owner's external phone receives owner's own away.seen, never alice's
  const pSeen = await seenBy(userPhone);
  assert.deepEqual(pSeen.log, ["user"]);
  assert.deepEqual(pSeen.streamEvents, ["user"]);

  // Member alice sees only her own away.seen, never user's
  const aSeen = await seenBy(alice);
  assert.deepEqual(aSeen.log, ["alice"]);
  assert.deepEqual(aSeen.streamEvents, ["alice"]);
  assert.equal(aSeen.parts, 1);
  assert.equal(aSeen.replayHas, true);
  assert.ok(aSeen.repWords.every(w => !/owner/i.test(w)));
  const aliceAfter = hub.read("away", {}, alice);
  assert.deepEqual(hub.modules.human.awayReplayBounds(hub, aliceAfter.watermark, alice).events.filter(e => e.kind === "away.seen").map(e => e.by), ["alice"]);

  // Global admin bob, agent ada, guest, and --as previews see NOBODY's away.seen
  for (const [label, who] of [["global-admin", bob], ["agent", agent], ["guest", guest], ["as-alice", asAlice], ["as-user", asUser]]) {
    const s = await seenBy(who);
    assert.deepEqual(s.log, [], label + " log");
    assert.deepEqual(s.streamEvents, [], label + " stream");
    assert.equal(s.parts, 0, label + " parts");
    assert.equal(s.replayHas, false, label + " replay");
  }

  // Paired hubs replicate away.seen with the same per-person boundary
  const { a, b, sync } = await paired(t);
  const adaB = speaker(b, person(b, "ada-b", { role: "build", zone: "pzone" }));
  await sync(b, a);
  const aSum = a.read("away", {}, userLocal);
  await a.do("away.seen", { words: [aSum.watermark] }, userLocal);
  await sync(a, b);
  assert.deepEqual(read(b, "log", { kind: "away.seen" }, userLocal).map(e => e.by), ["user"]);
  assert.deepEqual(read(b, "log", { kind: "away.seen" }, asUser), []);
  assert.deepEqual(read(b, "log", { kind: "away.seen" }, adaB), []);
  const bChan = channel(b, adaB, { kind: "away.seen" });
  assert.deepEqual(bChan.page(bChan.position(0), bChan.position()).rows, []);
});

test("S60/S67: the opening sequence freezes a same-clock replay; dismissal is not a habits change", t => {
  const hub = kernel(t);
  let now = 10_000_000;
  hub.now = () => now;
  const h = hub.modules.human;
  h.setBell(hub, { language: "en" }, USER_WEB);
  now++;
  h.setBell(hub, { language: "zh" }, USER_PHONE);
  const summary = hub.read("away");
  hub.emit("notice.changed", { ref: "notice/99", by: "user" });
  assert.throws(() => h.ackAwaySeen(hub, summary.watermark, ALICE), /watermark/);
  assert.throws(() => h.ackAwaySeen(hub, "summary-9000-1-900000000", USER_WEB), /watermark/);
  const replay = h.awayReplayBounds(hub, summary.watermark);
  assert.ok(replay.events.every(event => event.seq <= summary.seq));
  now++;
  h.ackAwaySeen(hub, summary.watermark, USER_WEB);
  assert.equal(hub.read("bell").habits.language, "zh");
  assert.equal(h.mergedDigested(hub, "user").seq, summary.seq);
});

test("S132 proof of the person: refuses non-humans/program/unauth web/touch, echoes terminal answers, Not you? halts & opens access trouble", async t => {
  const hub = kernel(t);
  let now = 20_000_000;
  hub.now = () => now;
  const h = hub.modules.human;
  hub.setTo("userLanguage", "en");
  const lead = person(hub, "captain", { role: "lead", zone: null });
  const ada = person(hub, "ada", { role: "build", zone: "core", origin: "hub" });
  openZone(hub, "core", { chief: lead.name });
  addTask(hub, { id: "T12", title: "Work", zone: "core", state: "ready", owner: "ada" }, "user");

  // Register a second device so terminal answer echoes to it
  h.setBell(hub, { end: "iphone", calls: "all" }, USER_PHONE);

  const q = h.raise(hub, {
    type: "question", zone: "core", for: ["T12"],
    title: "Ship release now?", why: "Tests are green.",
    options: ["yes|Ship|Release today", "no|Wait|Release tomorrow"],
    recommend: "yes", because: "Ready."
  }, lead);

  // Non-human, program door, isolated child, unauthenticated local page all REFUSED!
  assert.throws(() => h.settleNotice(hub, q.id, { answer: "yes", rev: 1 }, { name: "ada", agent: true, role: "build" }), err => err.code === "person" || err.code === "missing");
  assert.throws(() => h.assertHumanProof({ name: "ada", agent: true, role: "build" }), err => err.code === "person");
  assert.throws(() => h.settleNotice(hub, q.id, { answer: "yes", rev: 1 }, { name: "prog", origin: "program", proof: "program" }), err => err.code === "person" || err.code === "missing");
  assert.throws(() => h.assertHumanProof({ name: "prog", origin: "program", proof: "program" }), err => err.code === "person");
  assert.throws(() => h.settleNotice(hub, q.id, { answer: "yes", rev: 1 }, { name: "user", person: "user", role: "user", isolatedChild: true }), err => err.code === "person");
  assert.throws(() => h.settleNotice(hub, q.id, { answer: "yes", rev: 1 }, { name: "user", person: "user", role: "user", surface: "web", authenticated: false }), err => err.code === "person");
  assert.throws(() => h.assertHumanProof(USER_TERM, { take: k => k === "proof" ? "touch" : null }), /touch|passkey/i);
  assert.equal(hub.read("notice", { id: q.id }, { owner: true }).state, "open");

  // Terminal settle succeeds and ECHOES to user's other device (iphone)!
  const settled = h.settleNotice(hub, q.id, { answer: "yes", rev: 1 }, USER_TERM);
  assert.equal(settled.state, "settled");
  const echoes = hub.store.all("SELECT * FROM human_echo WHERE notice_id = ?", q.id);
  assert.equal(echoes.length, 1);
  assert.equal(echoes[0].target_end, "iphone");
  assert.match(echoes[0].message, /Not you?/);

  // One-press "Not you?" halts gaining agent(s) with --now, opens access trouble and reports what happened!
  assert.throws(() => h.claimNotYou(hub, q.id, ALICE), { code: "missing" });
  assert.equal(hub.tables.trouble.count("class='access'"), 0);
  const dispute = h.claimNotYou(hub, q.id, USER_PHONE);
  hub.reactions.settle();
  assert.equal(hub.tables.trouble.count("class='access'"), 1);
  assert.equal(dispute.troubleOpened, true);
  assert.ok(dispute.haltedAgents.includes("ada") || dispute.haltedAgents.includes("captain"));
  assert.ok(dispute.alreadyHappened.length >= 1);

  // No-walls warning shown when running without OS walls, null when walls present
  assert.match(h.noWallsWarning({ hasWalls: false }), /without OS walls/i);
  assert.equal(h.noWallsWarning({ hasWalls: true }), null);
});

test("S134 the asker receives one weekly guide even when returns cross hubs", { timeout: 5000 }, async t => {
  const { a, b, sync, time } = await paired(t);
  a.setTo("userLanguage", "en");
  b.setTo("userLanguage", "en");
  const lead = speaker(a, person(a, "chatty", { role: "lead" }));
  await sync(a, b);
  const ask = (hub, zone, title) => hub.modules.human.raise(hub, { type: "question", zone,
    title, why: "Need input.", propose: "Proceed." }, lead);
  const items = [ask(a, "core", "First?"), ask(a, "core", "Second?"), ask(b, "pzone", "Third?"), ask(b, "pzone", "Fourth?")];
  await sync(a, b);
  await sync(b, a);
  const back = i => a.do("notice.back", { args: { id: items[i].id, question: "Explain this?" } });
  await back(0);
  await back(2);
  await sync(b, a);
  const hints = () => a.tables.message.count("text LIKE '%swarm guide swarm-person%'");
  assert.equal(hints(), 1);
  time.a += 60000;
  time.b += 60000;
  await sync(a, b);
  await back(1);
  await sync(a, b);
  await back(3);
  await sync(b, a);
  assert.equal(hints(), 1);
});

test("S134 a denied report can be explained without any signals", t => {
  const h = kernel(t);
  assert.equal(format(h.reads.get("asking"), { error: "right", say: "denied" }, { lang: "en" }).text, "denied");
});

test("S134 asking figures & consequences: 2 notmine -> manual climb, 5 fast permissions -> one hint with no inferred consent, >1/3 back -> reshow skill", async t => {
  const hub = kernel(t);
  let now = 30_000_000;
  const counters = {};
  t.mock.method(hub, "count", (key, n = 1) => { counters[key] = (counters[key] ?? 0) + n; });
  hub.now = () => now;
  const h = hub.modules.human;
  hub.setTo("userLanguage", "en");
  const lead = person(hub, "captain", { role: "lead", zone: null });
  const ada = person(hub, "ada", { role: "build", zone: "core" });
  openZone(hub, "core", { chief: lead.name });

  // Two "not for me" from zone core -> third question stays below (manual climb only)!
  for (let i = 1; i <= 2; i++) {
    const q = h.raise(hub, {
      type: "question", zone: "core",
      title: `Internal detail number ${i}?`, why: "Engineering choice.",
      options: ["a|Choice A|Fast", "b|Choice B|Clean"], recommend: "a", because: "Simpler."
    }, lead);
    h.settleNotice(hub, q.id, { notmine: true, rev: 1 }, USER_TERM);
  }
  const q3 = h.raise(hub, {
    type: "question", zone: "core",
    title: "Another engineering detail?", why: "Testing throttle.",
    options: ["a|Choice A|Fast", "b|Choice B|Clean"], recommend: "a", because: "Simpler."
  }, ada);
  assert.equal(q3.state, "below");
  const q3Row = hub.store.get("SELECT wake, body FROM notice WHERE id = ?", q3.id);
  assert.equal(q3Row.wake, null, "auto-climb timer must not be armed for 7 days after 2 notmine");
  assert.equal(JSON.parse(q3Row.body).climbAt ?? null, null, "auto-climb must be disabled for 7 days after 2 notmine");

  // Five permissions in a row answered in < 2s -> ONE hint, NO standing rule created!
  for (let i = 1; i <= 5; i++) {
    const p = h.raise(hub, {
      type: "permission", zone: "core",
      data: {
        agent: "ada", ask: "fast-" + i, tool: "exec", executable: "/usr/bin/git",
        argv: ["status", String(i)], options: {}, workspace: "core-ws"
      }
    });
    h.noticeSeen(hub, [p.id], USER_PHONE);
    now += 800; // < 2 seconds!
    const qPerm = h.settleNotice(hub, p.id, { choice: "once", rev: 1 }, USER_PHONE);
    if (qPerm.pending) {
      now = qPerm.queued.due + 1;
      h.tickNoticeWake(hub, p.id);
    }
  }
  const fig1 = hub.read("asking", { by: "type" }, { owner: true, person: "user" });
  const hint1 = fig1.signals.find(s => s.kind === "quick-permissions-hint");
  assert.ok(hint1, "expected one quick-permissions hint");
  assert.equal(hint1.inferredConsent, false);
  assert.equal(h.listStanding(hub, "user").length, 0, "must never infer consent or create standing rule");
  // Second read does NOT emit the hint again (once only!)
  const fig2 = hub.read("asking", { by: "type" }, { owner: true, person: "user" });
  assert.equal(fig2.signals.find(s => s.kind === "quick-permissions-hint"), undefined);
  assert.ok(fig1.signals.some(s => s.kind === "notmine-throttle" && s.zone === "core"));

  // >1/3 asked back for one asker -> reshow-skill signal!
  const chatty = person(hub, "chatty", { role: "build", zone: "core" });
  const questions = [];
  for (let i = 1; i <= 4; i++) {
    const q = h.raise(hub, {
      type: "question", zone: "core",
      title: `Vague question number ${i}?`, why: "Unclear context.",
      options: ["a|Yes|Do it", "b|No|Skip it"], recommend: "a", because: "Guessing."
    }, lead);
    // Attribute to chatty for asker metric
    hub.store.run("UPDATE notice SET by = ? WHERE id = ?", chatty.name, q.id);
    questions.push(q.id);
  }
  const hints = () => hub.tables.message.all("WHERE text LIKE '%swarm guide swarm-person%' AND \"to\" LIKE '%chatty%'");
  const back = id => h.noticeBack(hub, id, "Please explain what this affects?", USER_TERM);
  back(questions[0]);
  assert.equal(hints().length, 0);
  back(questions[1]);
  assert.match(hints()[0]?.text ?? "", /2 of your 4 questions/);
  back(questions[2]);
  assert.equal(hints().length, 1);
  now += 7 * 86400000;
  // Stale pre-hint questions do not re-trigger the hint after 7 days.
  back(questions[3]);
  assert.equal(hints().length, 1);
  // Clean post-hint questions do not re-trigger either.
  const askAs = (asker, title) => h.raise(hub, {
    type: "question", zone: "core", title, why: "Need input.",
    options: ["a|Yes|Do it", "b|No|Skip it"], recommend: "a", because: "Best."
  }, { name: asker.name, person: "user", role: "build", zone: "core" });
  for (let i = 1; i <= 3; i++) {
    const clean = askAs(chatty, `Clean follow-up ${i}?`);
    noticePass(hub, clean.id, { why: "escalate" }, lead);
    h.settleNotice(hub, clean.id, { choice: "a", rev: 1 }, USER_TERM);
  }
  assert.equal(hints().length, 1);
  // Back #1-#2 then settle #3-#4 for a fresh asker MUST still send the reminder regardless of order.
  const orderly = person(hub, "orderly", { role: "build", zone: "core" });
  const orderlyHints = () => hub.tables.message.all("WHERE text LIKE '%swarm guide swarm-person%' AND \"to\" LIKE '%orderly%'");
  for (let i = 1; i <= 4; i++) {
    const q = askAs(orderly, `Orderly question ${i}?`);
    noticePass(hub, q.id, { why: "escalate" }, lead);
    if (i <= 2) h.noticeBack(hub, q.id, "More context " + i, USER_TERM);
    else h.settleNotice(hub, q.id, { choice: "a", rev: 1 }, USER_TERM);
  }
  assert.equal(orderlyHints().length, 1);
  assert.match(orderlyHints()[0].text, /2 of your 3 questions/);
  // After 7 more days, 3+ new post-hint questions with >1/3 backed trigger hint #2 for chatty.
  now += 7 * 86400000;
  const fresh3 = [1, 2, 3].map(i => {
    const q = askAs(chatty, `Post-hint vague ${i}?`);
    noticePass(hub, q.id, { why: "escalate" }, lead);
    return q.id;
  });
  back(fresh3[0]);
  back(fresh3[1]);
  assert.equal(hints().length, 1, "2 of 6 post-hint questions is not > 1/3");
  back(fresh3[2]);
  assert.equal(hints().length, 2, "3 of 6 post-hint questions is > 1/3 and triggers hint #2");
  const figAsker = hub.read("asking", { by: "asker" }, { owner: true, person: "user" });
  assert.ok(figAsker.signals.some(s => s.kind === "reshow-skill" && s.asker === "chatty" && s.skill === "swarm-person"));

  const words = (answer, lang) => format(hub.reads.get("asking"), answer, { lang }).text;
  assert.match(words(fig1, "en"), /2 not mine.*sent back.*under 2 s[\s\S]*core[\s\S]*permissions/);
  assert.match(words(figAsker, "zh"), /退回[\s\S]*chatty.*swarm-person/);
  assert.equal(hints().length, 2);
  assert.ok(counters["human.raised.decide"] >= 3);
  assert.ok(counters["human.notmine"] >= 2);
});

test("F1 asking totals track corrections, dates, live waits and chapter movement without reading history", t => {
  const hub = kernel(t), h = hub.modules.human;
  let now = 86_400_000;
  hub.now = () => now;
  const at = now;
  const q = h.raise(hub, { type: "question", title: "Choice?", why: "Ready.", propose: "Yes." });
  h.noticeSeen(hub, [q.id], USER_WEB);
  now += 3600;
  h.settleNotice(hub, q.id, { answer: "ok", rev: 1 }, USER_TERM);
  const other = h.raise(hub, { type: "question", title: "More?", why: "Ready.", propose: "Yes." });
  const read = args => hub.read("asking", args).rows[0];
  assert.equal(read({}).raised, 2);
  assert.equal(read({ since: at, until: at }).medianTookMs, 3600);
  assert.equal(read({ since: at + 1 }).raised, 1);
  h.settleNotice(hub, q.id, { answer: "no", rev: 1, instead: true }, USER_TERM);
  assert.equal(read({}).corrected, 1);
  now += 3_600_000;
  assert.equal(read({ since: at + 1 }).waitingHours, 1);
  hub.tables.notice.set(q.id, { era: "closed" });
  assert.equal(read({}).corrected, 0);
  assert.equal(read({}).raised, 1);
  hub.tables.notice.set(q.id, { era: null });
  hub.tables.notice.drop(other.id);
  assert.equal(read({}).answered, 1);
  const all = hub.store.all.bind(hub.store);
  hub.store.all = (query, ...args) => {
    assert.doesNotMatch(query, /SELECT \* FROM notice WHERE era IS NULL/i);
    return all(query, ...args);
  };
  assert.equal(read({}).corrected, 1);
});

test("F1 asking aggregates follow the same window as notices, including after an audience change", t => {
  const hub = kernel(t), h = hub.modules.human;
  openZone(hub, "core");
  openZone(hub, "design");
  addMember(hub, "alice", "core", 1);
  const alice = { name: "alice", person: "alice", role: "member", trust: "member" };
  for (const zone of ["core", "design"]) {
    h.raise(hub, { type: "question", zone, title: "Style in " + zone, why: "Prepare.", propose: "A." });
  }
  const privateItem = h.raise(hub, { type: "step", zone: "core", title: "Sign in", why: "Waiting." });
  const window = hub.through(alice);
  const count = () => window.read("asking").rows.reduce((n, r) => n + r.raised, 0);
  assert.equal(hub.read("asking").rows.reduce((n, r) => n + r.raised, 0), 3);
  assert.equal(count(), 1);
  assert.equal(window.read("notices").rows.length, 1);
  hub.tables.notice.set(privateItem.id, { person: "alice", to: ["alice"] });
  assert.equal(count(), 2);
  assert.equal(window.read("notices").rows.length, 2);
});

test("H7 skills/swarm-person/SKILL.md: exists and every swarm command in the skill parses cleanly against installed verbs", t => {
  const hub = kernel(t);
  const skillPath = path.resolve(import.meta.dirname, "../skills/swarm-person/SKILL.md");
  const body = fs.readFileSync(skillPath, "utf8");
  assert.match(body, /^---\nname: swarm-person/m);

  // Extract every runnable command from fenced sh code blocks (joining backslash continuations)
  const blocks = [...body.matchAll(/\x60{3}sh\n([\s\S]*?)\n\x60{3}/g)].map(m => m[1]);
  const commands = [];
  for (const blk of blocks) {
    const joined = blk.replace(/\\\n\s*/g, " ");
    for (const line of joined.split("\n")) {
      const clean = line.replace(/\s+#.*$/, "").trim();
      if (clean.startsWith("swarm ")) commands.push(clean.slice(6).trim());
    }
  }
  assert.ok(commands.length >= 5, `expected >= 5 runnable commands in SKILL.md, found ${commands.length}`);

  for (const cmd of commands) {
    const tokens = [...cmd.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
    const [first, ...rest] = tokens;
    const nested = rest.length ? first + "." + rest[0] : null;
    if (first === "decide" || first === "read") continue; // owned by context/message modules
    const read = [...hub.reads.values()].find(r => r.command === nested);
    const key = nested && (hub.verbs.has(nested) || read) ? nested : first;
    const def = read ?? hub.verbs.get(key) ?? hub.reads.get(key);
    assert.ok(def, `unknown command in SKILL.md: swarm ${cmd} (key=${key})`);
    if (def.parts) {
      const args = key === first ? rest : rest.slice(1);
      const parsed = take(def.parts, split(args));
      assert.ok(parsed && typeof parsed === "object", `failed to parse: swarm ${cmd}`);
    }
  }
});

test("26 S60 away seen without any prior visit seeds bounds, preserves late arrivals after summary.to, and works on paired hubs", async t => {
  const HOUR = 3_600_000, MINUTE = 60_000;
  const hub = kernel(t);
  let now = 30_000_000;
  hub.now = () => now;
  const h = hub.modules.human;
  hub.setTo("userLanguage", "en");
  const lead = person(hub, "captain", { role: "lead", zone: null });
  const ada = person(hub, "ada", { role: "build", zone: "core" });
  openZone(hub, "core", { chief: lead.name });
  hub.tables.person.add({ id: "alice", state: "open", at: now, salt: "alice" });
  hub.tables.granted.add({ person: "alice", zone: "core", level: 3, by: "user", at: now });
  const alice = { name: "alice", person: "alice", role: "member", trust: "member", proof: "terminal" };

  // 1. Fresh board, zero prior visits / notice.seen -> bell_state is empty, boot.away is null
  assert.equal(hub.store.get("SELECT * FROM bell_state WHERE person='user'"), undefined);
  assert.equal(hub.read("boot").away, null);

  // Capture summary at t0, advance 5m while a notice settles below at t0+2m (late arrival), then ack summary watermark
  const t0 = now;
  const initial = hub.read("away");
  assert.equal(initial.to, t0);
  now = t0 + 2 * MINUTE;
  const late = h.raise(hub, { type: "question", zone: "core", title: "Late below decision?", why: "Decided after summary opened.", options: ["keep|Keep it|Stays", "drop|Drop it|Gone"], recommend: "keep", because: "Better." }, ada);
  h.settleNotice(hub, late.id, { answer: "keep", rev: 1 }, lead);
  assert.equal(hub.tables.notice.get(late.id).state, "settled");

  now = t0 + 5 * MINUTE;
  await hub.do("away.seen", { words: [initial.watermark] }, local);
  // bell_state.last_look is seeded to digested.to (t0), NOT now (t0+5m)
  assert.equal(hub.store.value("SELECT last_look FROM bell_state WHERE person='user'"), t0);

  // After +1h: still < 2h -> boot.away is null
  now = t0 + HOUR;
  assert.equal(hub.read("boot").away, null);

  // After +3h: boot.away is non-null from t0, and summary still includes the late t0+2m decision
  now = t0 + 3 * HOUR;
  assert.deepEqual(hub.read("boot").away, { from: t0, to: now });
  const after = hub.read("away");
  assert.equal(after.from, t0);
  assert.ok(after.without.some(n => n.id === late.id), "late arrival between summary.to and away.seen must not be skipped");

  // 2. Member alice without prior visit gets her own awayBounds after away.seen + 3h, isolated from user
  assert.equal(hub.read("boot", {}, alice).away, null);
  const a0 = now;
  const aliceSum = hub.read("away", {}, alice);
  await hub.do("away.seen", { words: [aliceSum.watermark] }, alice);
  now = a0 + 3 * HOUR;
  assert.deepEqual(hub.read("boot", {}, alice).away, { from: a0, to: now });

  // 3. Replicated bell.digested on a paired spare hub (empty local bell_state) yields boot.away after 3h and survives arrival look
  const { a, b, sync } = await paired(t);
  let pNow = 40_000_000;
  a.now = () => pNow;
  b.now = () => pNow;
  const p0 = pNow;
  const sumA = a.read("away", {}, local);
  await a.do("away.seen", { words: [sumA.watermark] }, local);
  await sync(a, b);
  assert.equal(b.store.get("SELECT * FROM bell_state WHERE person='user'"), undefined);
  pNow = p0 + 3 * HOUR;
  assert.deepEqual(b.read("boot", {}, local).away, { from: p0, to: pNow });
  // Opening the board on spare calls recordPersonLook, which must preserve away_from = p0 until away.seen
  b.modules.human.recordPersonLook(b, "user", { at: pNow, pageActive: true });
  pNow += 5_000;
  assert.deepEqual(b.read("boot", {}, local).away, { from: p0, to: pNow });
});
