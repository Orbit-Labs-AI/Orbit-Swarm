import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel, person } from "./kernel.mjs";
import { openZone } from "../modules/zone.mjs";
import { noticePass, noticeUndo, returnDelegatedNotices } from "../modules/human/followup.mjs";

const ALICE = { name: "alice", person: "alice", role: "person", proof: "device", end: "alice.phone", final: true };
const BOB = { name: "bob", person: "bob", role: "person", proof: "device", end: "bob.laptop", final: true };
const CAROL = { name: "carol", person: "carol", role: "person", proof: "device", end: "carol.tablet", final: true };
const WEB = caller => ({ ...caller, surface: "web" });

function addMember(hub, id, zone = "core", level = 4) {
  hub.tables.person.add({ id, state: "open", at: hub.now(), salt: id });
  hub.tables.granted.add({ person: id, zone, level, by: "user", at: hub.now() });
}

async function twoVoice(hub, voiceId) {
  const h = hub.modules.human, reg = await import("../modules/type/registry.mjs");
  if (!reg.registry(hub).boards.has("notice")) { h.types(hub); reg.ready(hub); }
  const sendType = reg.get(hub, "notice", "send");
  const type = reg.build(hub, {
    board: "notice", id: voiceId, base: "send", title: voiceId, zh: voiceId,
    about: "Two-person sign-off.", differs: "Requires two distinct people.",
    fields: { release: { type: "text", must: true } },
    rules: { to: ["@alice", "@bob", "@carol"], cause: "send:{what}:{release}", voices: 2, proof: "device" }
  }, sendType, { program: true });
  reg.registry(hub).boards.get("notice").program.set(voiceId, type);
  if (hub.tables?.type) {
    const storage = await import("../modules/type/storage.mjs");
    hub.tx(() => storage.insert(hub, type, { state: "valid", origin: "program" }));
  }
  return h;
}

function setup(t) {
  const hub = kernel(t);
  let now = 2_000_000;
  hub.now = () => now;
  hub.setTo("userLanguage", "en");
  const lead = person(hub, "captain", { role: "lead", zone: null });
  openZone(hub, "core", { chief: lead.name }, "user");
  addMember(hub, "alice");
  addMember(hub, "bob");
  addMember(hub, "carol");
  return { hub, setNow: value => { now = value; }, lead };
}

test("H2/M1 two voters with different remarks agree, and a correction needs both original voters", async t => {
  const { hub } = setup(t), h = await twoVoice(hub, "signoff");
  const rel = h.raise(hub, { type: "signoff", zone: "core", data: { what: "pkg", release: "v1" } });
  const v1 = h.settleNotice(hub, rel.id, { choice: "yes", text: "Looks good to me", rev: 1 }, ALICE);
  assert.deepEqual([v1.state, v1.votes], ["open", 1]);
  const v2 = h.settleNotice(hub, rel.id, { choice: "yes", text: "Ship it", rev: 1 }, BOB);
  assert.equal(v2.state, "settled");
  const settledDid = hub.tables.notice.get(rel.id).did;

  assert.throws(() => h.settleNotice(hub, rel.id, { choice: "no", rev: 1, instead: true }, CAROL),
    err => err.code === "right" && /only alice, bob or an admin/.test(err.say));
  const bobOnly = h.settleNotice(hub, rel.id, { choice: "no", rev: 1, instead: true }, BOB);
  assert.deepEqual([bobOnly.state, bobOnly.corrected, bobOnly.votes, bobOnly.needed], ["settled", false, 1, 2]);
  assert.deepEqual(hub.tables.notice.get(rel.id).did, settledDid);
  assert.equal(hub.events.count("kind='notice.corrected'"), 0);

  const both = h.settleNotice(hub, rel.id, { choice: "no", text: "Wait for tests", rev: 1, instead: true }, ALICE);
  assert.equal(both.corrected, true);
  assert.equal(both.state, "settled");
  assert.ok(both.did.correction || both.did.effects);
  assert.equal(hub.events.count("kind='notice.corrected'"), 1);
  assert.equal(hub.tables.notice.get(rel.id).answers.length, 4);
});

test("M2 multi-voice undo is per voter: a co-voter votes at once and undo cancels only one's own pending vote", async t => {
  const { hub, setNow } = setup(t), h = await twoVoice(hub, "signoff2");
  const rel = h.raise(hub, { type: "signoff2", zone: "core", data: { what: "pkg", release: "v2" } });
  const a = h.settleNotice(hub, rel.id, { choice: "yes", rev: 1 }, WEB(ALICE));
  assert.equal(a.pending, true);
  assert.equal(hub.tables.notice.get(rel.id).queued, null);
  setNow(2_001_000);
  const b = h.settleNotice(hub, rel.id, { choice: "yes", rev: 1 }, WEB(BOB));
  assert.equal(b.pending, true);
  assert.equal(hub.tables.notice.get(rel.id).body.undo.length, 2);
  assert.equal(hub.tables.notice.get(rel.id).state, "open");

  setNow(2_001_500);
  const undone = noticeUndo(hub, rel.id, WEB(BOB));
  assert.equal(undone.undone, true);
  assert.deepEqual(hub.tables.notice.get(rel.id).body.undo.map(v => v.by), ["alice"]);
  assert.throws(() => noticeUndo(hub, rel.id, WEB(BOB)), err => err.code === "right");

  const again = h.settleNotice(hub, rel.id, { choice: "yes", rev: 1 }, WEB(BOB));
  assert.equal(again.pending, true);
  setNow(a.queued.due);
  h.tickNoticeWake(hub, rel.id);
  let row = hub.tables.notice.get(rel.id);
  assert.equal(row.state, "open");
  assert.equal(row.answers.length, 1);
  assert.deepEqual(row.body.undo.map(v => v.by), ["bob"]);
  setNow(again.queued.due);
  h.tickNoticeWake(hub, rel.id);
  row = hub.tables.notice.get(rel.id);
  assert.equal(row.state, "settled");
  assert.equal(row.answers.length, 2);
});

test("M3 notice.pass, pass return and deputy return keep votes and the question revision", async t => {
  const { hub, setNow, lead } = setup(t), h = await twoVoice(hub, "signoff3");
  const rel = h.raise(hub, { type: "signoff3", zone: "core", data: { what: "pkg", release: "v3" } });
  const first = h.settleNotice(hub, rel.id, { choice: "yes", rev: 1 }, ALICE);
  assert.deepEqual([first.state, first.votes], ["open", 1]);
  const passed = noticePass(hub, rel.id, { to: "bob", why: "take over" }, ALICE);
  assert.deepEqual(passed.to, ["bob"]);
  assert.equal(passed.rev, 1);
  let row = hub.tables.notice.get(rel.id);
  assert.equal(row.rev, 1);
  assert.equal(row.answers.length, 1);
  assert.ok(row.body.passReturnAt > hub.now());
  const settled = h.settleNotice(hub, rel.id, { choice: "yes", rev: 1 }, BOB);
  assert.equal(settled.state, "settled");
  assert.equal(hub.tables.notice.get(rel.id).answers.length, 2);

  const rel2 = h.raise(hub, { type: "signoff3", zone: "core", data: { what: "pkg2", release: "v4" } });
  h.settleNotice(hub, rel2.id, { choice: "yes", rev: 1 }, ALICE);
  noticePass(hub, rel2.id, { to: "bob", why: "away" }, ALICE);
  const backAt = hub.tables.notice.get(rel2.id).body.passReturnAt;
  setNow(backAt);
  h.tickNoticeWake(hub, rel2.id);
  row = hub.tables.notice.get(rel2.id);
  assert.deepEqual([...row.to].sort(), ["alice", "bob"]);
  assert.equal(row.rev, 1);
  assert.equal(row.answers.length, 1);

  const rel3 = h.raise(hub, { type: "question", zone: "core", title: "Delegated?", why: "Check return.", options: ["yes|Yes|go", "no|No|stop"], recommend: "yes", because: "Test" }, lead);
  const before = hub.tables.notice.get(rel3.id);
  hub.tx(() => hub.tables.notice.set(rel3.id, { to: ["bob"], person: "bob", body: { ...before.body, delegatedFrom: { bob: "alice" } },
    answers: [{ by: "user", rev: before.rev, choice: "yes", how: "chosen", at: hub.now() }] }));
  assert.equal(returnDelegatedNotices(hub, "alice"), 1);
  const after = hub.tables.notice.get(rel3.id);
  assert.deepEqual(after.to, ["alice"]);
  assert.equal(after.rev, before.rev);
  assert.equal(after.answers.length, 1);
});
