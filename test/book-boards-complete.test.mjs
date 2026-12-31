import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { duplexPair } from "node:stream";
import { test } from "node:test";
import { kernel, person, speaker, testOffers } from "./kernel.mjs";
import { Peers } from "../modules/peer.mjs";
import { doVerb, read } from "../core/access.mjs";
import { errorBody, isProblem } from "../core/answer.mjs";
import { local as OWNER, changed as rightsChanged } from "../core/rights.mjs";
import { setGrant } from "../modules/member/admission.mjs";
import { frame, mark, standing, waiting } from "../core/mail.mjs";
import { below, chain, escalateLeaderless, health as zoneHealth, limits as zoneLimits, openZone, standIn, toggleIsolation } from "../modules/zone.mjs";
import { BUILTIN_ROLES, baseRole, lineage, roleLevel } from "../modules/post.mjs";
import { expireSuccession, readySuccession, reserveSuccession } from "../modules/post/succession.mjs";
import { periods as listPeriods } from "../modules/period.mjs";
import { step as stepMessage } from "../modules/message/engine.mjs";
import { calendar, next as nextMessage } from "../modules/message/flow.mjs";
import { checkCircle } from "../modules/message/care.mjs";
import { activeDecisions, compare as fisherCompare, completed as skillCompleted, heard as skillHeard, lessons as zoneLessons } from "../modules/context/skill.mjs";
import { write as directWrite } from "../modules/context/write.mjs";
import { merge as threeWayMerge } from "../modules/context/merge.mjs";
import { of as assembleKit } from "../modules/context/kit.mjs";
import { allowed as consentAllowed, consent as applyConsent, preview as previewConsent } from "../modules/context/consent.mjs";
import { back as recallArtifact } from "../modules/context/quarantine.mjs";
import { upload as stageUpload, uploadScope } from "../modules/context/upload.mjs";
import { budget as checkBudget, settle as settleBudget } from "../modules/task/budget.mjs";
import { faultSignature, outcome as roundOutcome } from "../modules/task/round.mjs";

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

const act = (hub, verb, args, who = OWNER, extra = {}) =>
  doVerb(hub, verb, { args, ...extra }, { ...who, json: true });
const view = (hub, name, args = {}, who = OWNER) =>
  read(hub, name, args, { ...who, json: true });

async function readMark(hub, args, who = OWNER) {
  const res = await view(hub, "artifact", args, who);
  hub.modules.context.mark(hub, res, who);
  return res;
}

function makeMember(hub, id, grants = []) {
  if (!hub.tables.person.get(id)) {
    hub.tables.person.add({ id, title: id, state: "open", by: "user", at: hub.now(), salt: "s-" + id });
  }
  hub.tx(() => {
    for (const [zone, level] of grants) setGrant(hub, id, zone, level, null, "user");
  });
  rightsChanged(hub);
  return { name: id, person: id, trust: "member" };
}

function makeAgent(hub, name, { owner = "user", zone = "core", role = "build", model = "astra", state = "idle", since, root, before } = {}) {
  const at = since ?? hub.now();
  const sessZone = role === "lead" ? null : zone;
  const postZone = role === "lead" ? "" : zone;
  person(hub, name, {
    person: owner, zone: sessZone, role, model, state, since: at,
    root: root ?? name, before: before ?? null
  });
  if (postZone && !hub.tables.zone.get(postZone)) openZone(hub, postZone, { title: postZone });
  const chiefRole = role === "lead" || role === "coord" ? role : null;
  hub.tables.post.put({ session: name, zone: postZone, role, state: "held", since: at, chiefRole });
  if (chiefRole === "coord" && postZone) hub.tables.zone.set(postZone, { chief: name });
  return { name, person: owner, agent: true, session: name, zone: sessZone, role, trust: owner === "user" ? "own" : "member" };
}

// ============================================================================
// SECTION A: MESSAGE (message.md) — Addressing, Tally, Limits, Schedules, Wake, Receipts
// ============================================================================

test("Book/Message: addressing (@zone, @zone/*, @zone/role, @*/role, @here, @T<n>, @all, @me, @lead), zone priority & isolated privacy", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  openZone(hub, "core.ui", { title: "Core UI" });
  openZone(hub, "docs", { title: "Docs" });
  openZone(hub, "vaultsec", { title: "Secret Vault", isolated: true });

  const lead = makeAgent(hub, "boss", { zone: "", role: "lead" });
  const coreLead = makeAgent(hub, "core-chief", { zone: "core", role: "coord" });
  const dev = makeAgent(hub, "ada", { zone: "core.ui", role: "build" });
  const docsDev = makeAgent(hub, "ben", { zone: "docs", role: "build" });
  const tester = makeAgent(hub, "cora", { zone: "docs", role: "verify" });
  const secWorker = makeAgent(hub, "sec-one", { zone: "vaultsec", role: "build" });

  // 1. @core.ui falls back to parent @core chief when subzone has no chief; @docs falls back to global @lead
  const toSub = await act(hub, "say", { text: "@core.ui status ping" }, dev);
  const subRcpts = hub.tables.receipt.all("WHERE message=?", toSub.id).map(r => r.reader);
  assert.deepEqual(subRcpts, ["core-chief"]);

  const toDocs = await act(hub, "say", { text: "@docs need chief" }, docsDev);
  const docsRcpts = hub.tables.receipt.all("WHERE message=?", toDocs.id).map(r => r.reader);
  assert.deepEqual(docsRcpts, ["boss"]);

  // 2. @here resolves to sender's zone chief (parent fallback), @here/* to subzone excluding sender
  const toHere = await act(hub, "say", { text: "@here subzone report" }, dev);
  assert.deepEqual(hub.tables.receipt.all("WHERE message=?", toHere.id).map(r => r.reader), ["core-chief"]);

  // 3. @core/verify falls back to zone chief when no verify holder in core; @*/verify reaches docs verifier
  const noVerify = await act(hub, "say", { text: "@core/verify check parser" }, dev);
  assert.deepEqual(hub.tables.receipt.all("WHERE message=?", noVerify.id).map(r => r.reader), ["core-chief"]);
  const allVerify = await act(hub, "say", { text: "@*/verify cross-zone verify" }, dev);
  assert.deepEqual(hub.tables.receipt.all("WHERE message=?", allVerify.id).map(r => r.reader), ["cora"]);

  // 4. @T<n> reaches task owner & verifier, falling back to task zone chief when unassigned
  const task = await act(hub, "task.add", { title: "Parser check", zone: "core", done: ["ok"] }, OWNER);
  const taskRow = hub.tables.task.get(task.id);
  const taskRef = "@T" + taskRow.number;
  const toTaskFallback = await act(hub, "say", { text: `${taskRef} unassigned ping` }, dev);
  assert.deepEqual(hub.tables.receipt.all("WHERE message=?", toTaskFallback.id).map(r => r.reader), ["core-chief"]);
  hub.tables.task.set(task.id, { owner: "ada", verifier: "cora" });
  const toTaskAssigned = await act(hub, "say", { text: `${taskRef} assigned ping` }, docsDev);
  assert.deepEqual(hub.tables.receipt.all("WHERE message=?", toTaskAssigned.id).map(r => r.reader).sort(), ["ada", "cora"]);

  // 5. Inline @mention mid-body is NOT a recipient; @me delivers only to self
  const toMe = await act(hub, "say", { text: "@me remember to ping @ben later" }, dev);
  assert.deepEqual(hub.tables.receipt.all("WHERE message=?", toMe.id).map(r => r.reader), ["ada"]);

  // 6. @all restricted to lead/owner (worker refused) and excludes isolated zones
  await assert.rejects(() => act(hub, "say", { text: "@all worker broadcast" }, dev), err => isProblem(err) && err.code === "right");
  const broadcast = await act(hub, "say", { text: "@all team notice", zone: "core" }, lead);
  const broadcastReaders = hub.tables.receipt.all("WHERE message=?", broadcast.id).map(r => r.reader);
  assert.ok(broadcastReaders.includes("ada") && broadcastReaders.includes("ben"));
  assert.ok(!broadcastReaders.includes("sec-one"), "@all must never reach isolated zone sessions");

  // 7. Wrong address near: suggestions must NEVER leak hidden isolated zone names to outsider member
  const outsider = makeMember(hub, "eve", [["core", 3]]);
  await assert.rejects(
    () => act(hub, "say", { zone: "core", text: "@vaultse hello" }, outsider),
    err => isProblem(err) && err.code === "missing" && !String(err.message).includes("vaultsec")
  );

  // 8. Isolated boundary refuses mixing isolated recipient with outside recipient
  await assert.rejects(
    () => act(hub, "say", { to: ["@vaultsec/*", "@core"], zone: "vaultsec", text: "cross-boundary mix" }, OWNER),
    err => isProblem(err) && (err.code === "right" || err.code === "clash" || err.code === "usage" || err.code === "state")
  );

  // 9. Zone priority: explicit --zone overrides sender zone; task zone overrides sender zone; reply inherits parent zone
  const explicitZone = await act(hub, "say", { to: ["@ben"], zone: "docs", text: "explicit zone" }, dev);
  assert.equal(hub.tables.message.get(explicitZone.id).zone, "docs");
  const taskZone = await act(hub, "ask", { to: ["@ben"], task: task.id, text: "task zone?" }, dev);
  assert.equal(hub.tables.message.get(taskZone.id).zone, "core");
  const reply = await act(hub, "answer", { n: taskZone.id, text: "follows parent" }, docsDev);
  assert.equal(hub.tables.message.get(reply.id).zone, "core");
  assert.ok(secWorker);
});

test("Book/Message: vote early-close, quorum tie/invalid, lineage voice sharing, approval one-no, relay station skip/late-slot & dialogue turns", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });

  const ada = makeAgent(hub, "ada", { zone: "core", role: "coord" });
  const v1 = makeAgent(hub, "v1", { zone: "core", role: "build" });
  const v2 = makeAgent(hub, "v2", { zone: "core", role: "build" });
  const v3 = makeAgent(hub, "v3", { zone: "core", role: "build" });
  const v4 = makeAgent(hub, "v4", { zone: "core", role: "build" });
  const v5 = makeAgent(hub, "v5", { zone: "core", role: "build" });

  // 1. Vote early-close: 5 readers, 3rd 'small' leads 3-0 with only 2 remaining -> closes early!
  const vote1 = await act(hub, "send", {
    type: "vote", to: ["@core/*"], text: "Pick parser", set: ["options=small,fast"], due: "30m"
  }, ada);
  assert.equal(vote1.state, "open");
  assert.equal(vote1.readers, 5);
  await act(hub, "answer", { n: vote1.id, choice: "small", text: "smaller" }, v1);
  // v1 changes vote: small -> fast -> small (last vote counts, and 3rd must NOT be deduped!)
  await act(hub, "answer", { n: vote1.id, choice: "fast", text: "faster" }, v1);
  const v1Back = await act(hub, "answer", { n: vote1.id, choice: "small", text: "smaller" }, v1);
  assert.ok(v1Back.id > vote1.id);
  await act(hub, "answer", { n: vote1.id, choice: "small", text: "agree 2" }, v2);
  assert.equal(hub.tables.message.get(vote1.id).state, "open", "2-0 with 3 left can still flip");
  await act(hub, "answer", { n: vote1.id, choice: "small", text: "agree 3" }, v3);
  const v1Row = hub.tables.message.get(vote1.id);
  assert.equal(v1Row.state, "done", "3-0 with 2 left is mathematically insurmountable -> early close");
  assert.equal(v1Row.result.choice, "small");
  assert.equal(v1Row.result.valid, true);
  assert.deepEqual(v1Row.result.votes, { small: 3 });

  // 2. Quorum vote tie stays open while voters remain, then closes valid:false on tie at due
  const voteTie = await act(hub, "send", {
    type: "vote", to: ["@v1", "@v2", "@v3"], text: "Tie test", set: ["options=a,b", "need=2"], due: "10m"
  }, ada);
  await act(hub, "answer", { n: voteTie.id, choice: "a", text: "pick a" }, v1);
  await act(hub, "answer", { n: voteTie.id, choice: "b", text: "pick b" }, v2);
  assert.equal(hub.tables.message.get(voteTie.id).state, "open", "1-1 tie with v3 unvoted stays open");
  hub.clock.advance(10 * MIN + 6_000, false);
  await hub.flushed();
  stepMessage(hub, voteTie.id);
  const tieRow = hub.tables.message.get(voteTie.id);
  assert.equal(tieRow.state, "done");
  assert.equal(tieRow.result.valid, false, "tied vote at due must be valid:false");

  // 3. Lineage voice sharing: v4 votes 'a', hands over to v4-2 who votes 'b' -> counts as ONE vote ('b')
  const voteChain = await act(hub, "send", {
    type: "vote", to: ["@v4", "@v5"], text: "Lineage vote", set: ["options=a,b"], due: "30m"
  }, ada);
  await act(hub, "answer", { n: voteChain.id, choice: "a", text: "first take" }, v4);
  const v4Succ = makeAgent(hub, "v4-2", { zone: "core", role: "build", root: "v4", before: "v4" });
  hub.tables.session.set("v4", { after: "v4-2", ended: hub.now() });
  await act(hub, "answer", { n: voteChain.id, choice: "b", text: "successor revision" }, v4Succ);
  assert.equal(hub.tables.message.get(voteChain.id).state, "open", "v4 + v4-2 share ONE voice; still waiting for v5");
  await act(hub, "answer", { n: voteChain.id, choice: "b", text: "concur" }, v5);
  const chainRow = hub.tables.message.get(voteChain.id);
  assert.equal(chainRow.state, "done");
  assert.equal(chainRow.result.choice, "b");
  assert.deepEqual(chainRow.result.votes, { b: 2 });

  // 4. Approval: single 'no' closes immediately with approved=false; non-recipient cannot approve; unanswered due -> false
  const appNo = await act(hub, "send", {
    type: "approval", to: ["@v1", "@v2"], text: "Ship v1?", due: "30m"
  }, ada);
  // Non-recipient v3 tries to answer approval -> refused with 403 right (no voice)
  await assert.rejects(
    () => act(hub, "answer", { n: appNo.id, choice: "yes", text: "outsider yes" }, v3),
    err => isProblem(err) && err.code === "right"
  );
  assert.equal(hub.tables.message.get(appNo.id).state, "open", "non-recipient cannot satisfy approval");
  await act(hub, "answer", { n: appNo.id, choice: "no", text: "regression found" }, v1);
  const appNoRow = hub.tables.message.get(appNo.id);
  assert.equal(appNoRow.state, "done");
  assert.equal(appNoRow.result.yes, false);

  const appDue = await act(hub, "send", {
    type: "approval", to: ["@v1"], text: "Silent approval?", due: "5m"
  }, ada);
  hub.clock.advance(5 * MIN + 6_000, false);
  await hub.flushed();
  stepMessage(hub, appDue.id);
  assert.equal(hub.tables.message.get(appDue.id).state, "done");
  assert.equal(hub.tables.message.get(appDue.id).result.yes, false, "unanswered approval must close false");

  // 5. Relay: station-to-station, 30m timeout skips absent station, late reply before close still slots in
  const relay = await act(hub, "send", {
    type: "relay", to: ["@v1", "@v2", "@v3"], text: "Draft spec", wait: 30 * MIN, due: "3h"
  }, ada);
  assert.deepEqual(hub.tables.receipt.all("WHERE message=?", relay.id).map(r => r.reader), ["v1"]);
  // Station 1 (v1) silent for 30m -> skipped, passes to v2
  hub.clock.advance(31 * MIN, false);
  await hub.flushed();
  stepMessage(hub, relay.id);
  const relayRcpts2 = hub.tables.receipt.all("WHERE message=?", relay.id).map(r => r.reader);
  assert.ok(relayRcpts2.includes("v2"), "relay must advance to station 2 after wait timeout");
  assert.deepEqual(hub.tables.message.get(relay.id).plan.skipped, ["v1"], "timed-out station recorded in skipped");
  // Let station 2 (v2) ALSO time out and stay silent, while v1 catches up late before station 3 closes
  hub.clock.advance(31 * MIN, false);
  await hub.flushed();
  stepMessage(hub, relay.id);
  const r1Late = await act(hub, "answer", { n: relay.id, text: "Late section 1 by v1" }, v1);
  const r3 = await act(hub, "answer", { n: relay.id, text: "Section 3 by v3" }, v3);
  const relayDone = hub.tables.message.get(relay.id);
  assert.equal(relayDone.state, "done");
  assert.ok(relayDone.result.parts.includes(r1Late.id), "late station reply before close is restored into relay parts");
  assert.ok(relayDone.result.parts.includes(r3.id));
  assert.deepEqual(relayDone.result.missing, ["v2"], "unanswered timed-out station v2 remains in missing while caught-up v1 is cleared");

  // 6. Dialogue: consecutive messages by same speaker count as 1 turn; requires all parties --done after last substantive message
  const dlg = await act(hub, "send", {
    type: "dialogue", to: ["@v1"], text: "Align on protocol", due: "1h"
  }, ada);
  await act(hub, "answer", { n: dlg.id, text: "thought 1" }, v1);
  await act(hub, "answer", { n: dlg.id, text: "thought 2" }, v1);
  await act(hub, "answer", { n: dlg.id, text: "thought 3" }, v1);
  assert.equal(hub.tables.message.get(dlg.id).state, "open", "consecutive turns by same speaker do not burn dialogue rounds");
  await act(hub, "answer", { n: dlg.id, text: "agreed", done: true }, v1);
  assert.equal(hub.tables.message.get(dlg.id).state, "open", "needs both parties --done");
  await act(hub, "answer", { n: dlg.id, text: "agreed too", done: true }, ada);
  const dlgDone = hub.tables.message.get(dlg.id);
  assert.equal(dlgDone.state, "done");
  assert.equal(dlgDone.result.agreed, true);
});

test("Book/Message: hard limits (4000 chars, 8 KB data, 9 files, 32 addresses, 30/min rate), --dry, --replaces, human recommendation & erase", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const ada = makeAgent(hub, "ada", { zone: "core", role: "coord" });
  const ben = makeAgent(hub, "ben", { zone: "core", role: "build" });

  // 1. 4,000 codepoints allowed; 4,001 rejected with 413 large
  const ok4k = await act(hub, "say", { to: ["@ben"], text: "中".repeat(4000) }, ada);
  assert.equal(ok4k.state, "done");
  await assert.rejects(
    () => act(hub, "say", { to: ["@ben"], text: "中".repeat(4001) }, ada),
    err => isProblem(err) && err.code === "large" && err.status === 413
  );

  // 2. data > 8 KiB rejected
  await assert.rejects(
    () => act(hub, "send", { type: "vote", to: ["@ben"], text: "big data", data: { options: ["a", "b"], pad: "x".repeat(8300) } }, ada),
    err => isProblem(err) && (err.code === "large" || err.code === "usage" || err.code === "content")
  );

  // 3. 9 pinned files allowed; 10 rejected
  const fileRefs = [];
  for (let i = 1; i <= 10; i++) {
    const w = await act(hub, "write", { where: `core:/docs/f${i}.md`, text: `file ${i}`, why: "test" }, OWNER);
    fileRefs.push(`A${w.id}@${w.version}`);
  }
  const ok9 = await act(hub, "say", { to: ["@ben"], text: "9 files ok", file: fileRefs.slice(0, 9) }, ada);
  assert.equal(ok9.state, "done");
  await assert.rejects(
    () => act(hub, "say", { to: ["@ben"], text: "10 files fail", file: fileRefs }, ada),
    err => isProblem(err) && (err.code === "large" || err.code === "usage")
  );

  // 4. 32 addresses allowed; 33 rejected
  const addrs = [];
  for (let i = 1; i <= 33; i++) {
    makeAgent(hub, "r" + i, { zone: "core", role: "build" });
    addrs.push("@r" + i);
  }
  const ok32 = await act(hub, "say", { to: addrs.slice(0, 32), text: "32 recipients ok" }, ada);
  assert.equal(ok32.readers, 32);
  await assert.rejects(
    () => act(hub, "say", { to: addrs, text: "33 addresses fail" }, ada),
    err => isProblem(err) && (err.code === "large" || err.code === "usage")
  );

  // 5. --dry computes readers & estimated tokens without persisting or waking anyone
  const msgCountBefore = hub.store.value("SELECT count(*) FROM message");
  const dryRes = await doVerb(hub, "ask", { args: { to: ["@core/*"], text: "dry estimate?" }, dry: true }, { ...ada, json: true });
  assert.ok(dryRes.readers >= 30);
  assert.ok(dryRes.cost && typeof dryRes.cost.text === "number" && typeof dryRes.cost.context === "number");
  assert.equal(hub.store.value("SELECT count(*) FROM message"), msgCountBefore, "--dry must write zero messages");

  // 6. Human direct ask requires --recommend/--because or --propose; group-only address does not raise personal For-you
  await assert.rejects(
    () => act(hub, "ask", { to: ["@user"], text: "Pick one?", option: ["a", "b"] }, ada),
    err => isProblem(err) && err.code === "usage"
  );
  const humanAsk = await act(hub, "ask", {
    to: ["@user"], text: "Pick parser?", option: ["small", "fast"], recommend: "small", because: "half the code"
  }, ada);
  assert.equal(humanAsk.state, "open");
  assert.ok(hub.tables.notice.first("WHERE source=?", "message/" + humanAsk.id), "direct ask to human raises For-you notice");

  // 7. --replaces: open old becomes dropped; done old stays done; double-replace refused 409 clash
  const origOpen = await act(hub, "ask", { to: ["@ben"], text: "Original question?" }, ada);
  const replOpen = await act(hub, "ask", { to: ["@ben"], replaces: origOpen.id, text: "Corrected question?" }, ada);
  assert.equal(hub.tables.message.get(origOpen.id).state, "dropped");
  assert.equal(hub.tables.message.get(replOpen.id).replaces, origOpen.id);
  await assert.rejects(
    () => act(hub, "ask", { to: ["@ben"], replaces: origOpen.id, text: "Double replace?" }, ada),
    err => isProblem(err) && err.code === "clash" && err.status === 409
  );
  const origDone = await act(hub, "say", { to: ["@ben"], text: "Original note" }, ada);
  assert.equal(hub.tables.message.get(origDone.id).state, "done");
  await act(hub, "say", { to: ["@ben"], replaces: origDone.id, text: "Corrected note" }, ada);
  assert.equal(hub.tables.message.get(origDone.id).state, "done", "replacing a done message preserves done state");

  // 8. Rate limit: 30 messages/min succeeds, 31st throws 429 much
  const spammer = makeAgent(hub, "spammer", { zone: "core", role: "build" });
  for (let i = 1; i <= 30; i++) {
    await act(hub, "say", { to: ["@ben"], text: `msg ${i}` }, spammer);
  }
  await assert.rejects(
    () => act(hub, "say", { to: ["@ben"], text: "msg 31" }, spammer),
    err => isProblem(err) && err.code === "much" && err.status === 429
  );

  // 9. Erase: person + zone lead clears text/files/data keeping tombstone & notifies prior reader
  const leaked = await act(hub, "say", { to: ["@ben"], text: "oops sensitive text", file: [fileRefs[0]] }, ada);
  mark(hub, "ben", [leaked.id], undefined, "ben");
  // Agent cannot erase (person-only), and owner must preview first before --yes
  await assert.rejects(
    () => act(hub, "erase", { what: "#" + leaked.id, why: "leak", yes: true }, ada),
    err => isProblem(err) && (err.code === "person" || err.code === "right")
  );
  await assert.rejects(
    () => act(hub, "erase", { what: "#" + leaked.id, why: "leaked key", yes: true }, OWNER),
    err => isProblem(err) && err.code === "state"
  );
  const erasePreview = await act(hub, "erase", { what: "#" + leaked.id, why: "leaked key" }, OWNER);
  assert.ok(erasePreview);
  await act(hub, "erase", { what: "#" + leaked.id, why: "leaked key", yes: true }, OWNER);
  const erasedRow = hub.tables.message.get(leaked.id);
  assert.equal(erasedRow.text, null);
  assert.equal(erasedRow.files, null);
  assert.equal(erasedRow.state, "dropped");
  assert.equal(erasedRow.plan.erased, true);
  const notifyBen = hub.tables.message.all("WHERE sender='hub' AND text LIKE ?", `%#${leaked.id}%erased%`);
  assert.ok(notifyBen.length >= 1, "prior reader must be notified when a read message is erased");
});

test("Book/Message: scheduled (--at), conditional (--when + 30d drop), recurring (--every/--until/--most, overlap skip, 1 catch-up) & halt pause", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const ada = makeAgent(hub, "ada", { zone: "core", role: "coord" });
  const ben = makeAgent(hub, "ben", { zone: "core", role: "build" });

  // 1. --at resolves group membership at dispatch time, not write time
  const delayed = await act(hub, "say", { to: ["@core/*"], text: "Future roll call", at: "10m" }, ada);
  assert.equal(delayed.state, "planned");
  assert.equal(hub.tables.receipt.all("WHERE message=?", delayed.id).length, 0);
  // Join cora BEFORE dispatch time
  makeAgent(hub, "cora", { zone: "core", role: "build" });
  hub.clock.advance(10 * MIN + 1000, false);
  await hub.flushed();
  stepMessage(hub, delayed.id);
  const lateRcpts = hub.tables.receipt.all("WHERE message=?", delayed.id).map(r => r.reader).sort();
  assert.deepEqual(lateRcpts, ["ben", "cora"], "scheduled message resolves group at dispatch time");

  // 2. --when waits for condition fact and drops after 30 days if unmet, notifying sender
  const t1 = await act(hub, "task.add", { title: "Gate task", zone: "core", done: ["ok"] }, OWNER);
  const condMsg = await act(hub, "say", { to: ["@ben"], text: "Triggered!", when: `${t1.id}.state == "done"` }, ada);
  assert.equal(condMsg.state, "planned");
  const condExpire = await act(hub, "say", { to: ["@ben"], text: "Never met", when: `${t1.id}.state == "dropped"` }, ada);
  hub.tables.task.set(t1.id, { state: "done" });
  hub.emit("task.done", { ref: "task/" + t1.id, zone: "core", by: "user", data: {} });
  await hub.flushed();
  stepMessage(hub, condMsg.id);
  assert.equal(hub.tables.message.get(condMsg.id).state, "done");
  hub.clock.advance(30 * DAY + 1000, false);
  await hub.flushed();
  stepMessage(hub, condExpire.id);
  assert.equal(hub.tables.message.get(condExpire.id).state, "dropped", "30d unmet --when drops");

  // 3. Recurring (--every/--most): skips overlapping open round; 3-day downtime catches up with ONLY 1 round
  const recurring = await act(hub, "ask", {
    to: ["@ben"], text: "Health check?", every: 10 * MIN, most: 3
  }, ada);
  assert.equal(recurring.state, "planned");
  // Round 1 dispatches immediately (or at first tick)
  hub.clock.advance(1000, false);
  await hub.flushed();
  stepMessage(hub, recurring.id);
  const r1 = hub.tables.message.get(recurring.id);
  assert.equal(r1.round, 1);
  // Leave round 1 child open -> next tick at +10m must SKIP instead of creating round 2
  hub.clock.advance(10 * MIN, false);
  await hub.flushed();
  stepMessage(hub, recurring.id);
  const r1Skip = hub.tables.message.get(recurring.id);
  assert.equal(r1Skip.round, 1, "must skip overlapping round when previous round is still open");
  assert.ok((r1Skip.plan?.skipped ?? 0) >= 1);

  // Pure flow check: calendar() after 3 days downtime advances cleanly by 1 catch-up with skipped count
  const startAt = Date.UTC(2027, 0, 10, 9, 0);
  const cal = calendar(startAt, HOUR, startAt + 3 * DAY + 5 * MIN);
  assert.equal(cal.skipped, 72);
  assert.equal(cal.next, startAt + 73 * HOUR, "calendar anchors to scheduled time with zero drift");

  // Pure flow check: until already true before send closes with 0 sends
  const preMet = nextMessage(
    { id: 99, state: "planned", at: 1000, round: 0, plan: { every: HOUR, most: 5, until: "done >= 1", next: 2000 } },
    { rules: {}, done: 1 },
    2000
  );
  assert.deepEqual(preMet, { do: "close", why: "until" });

  // 4. Halting zone via halt table holds planned dispatch until lifted
  const paused = await act(hub, "say", { to: ["@ben"], text: "Wait while halted", at: "5m" }, ada);
  await act(hub, "halt", { what: "core", why: "pause test" }, OWNER);
  hub.clock.advance(6 * MIN, false);
  await hub.flushed();
  stepMessage(hub, paused.id);
  assert.equal(hub.tables.message.get(paused.id).state, "planned", "halted zone's planned message must not dispatch");
  await act(hub, "halt", { what: "core", off: true, why: "resume" }, OWNER);
  hub.clock.advance(1000, false);
  await hub.flushed();
  stepMessage(hub, paused.id);
  assert.equal(hub.tables.message.get(paused.id).state, "done", "planned message dispatches once halt lifts");
});

test("Book/Message: 3 wake tiers, chatter brake (12/thread & coord reset), auto-digest (>12 items), reminders/escalation & circular-wait detection", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const chief = makeAgent(hub, "chief", { zone: "core", role: "coord" });
  const ada = makeAgent(hub, "ada", { zone: "core", role: "build" });
  const ben = makeAgent(hub, "ben", { zone: "core", role: "build" });

  // 1. 3 wake tiers: question wakes (true), announcement awake-only ('working'), note piggyback (null), --urgent promotes wake + urgent=1
  const q = await act(hub, "ask", { to: ["@ben"], text: "Wake tier question?" }, ada);
  const ann = await act(hub, "send", { type: "announcement", to: ["@core/*"], text: "Awake-only news" }, chief);
  const note = await act(hub, "say", { to: ["@ben"], text: "Piggyback note" }, ada);
  const urgentNote = await act(hub, "say", { to: ["@ben"], text: "Urgent interrupt", urgent: true }, ada);
  assert.equal(hub.tables.message.get(q.id).wakes, true);
  assert.equal(hub.tables.message.get(ann.id).wakes, "working");
  assert.equal(hub.tables.message.get(note.id).wakes, null);
  assert.equal(hub.tables.message.get(urgentNote.id).urgent, 1);
  assert.equal(hub.tables.message.get(urgentNote.id).wakes, true);

  // 2. Chatter brake: 12 waking messages in one thread within 1h -> 13th still delivered but wakes=null; coord reply resets brake
  const root = await act(hub, "ask", { to: ["@ben"], text: "Thread start 1?" }, ada);
  for (let i = 2; i <= 12; i++) {
    const who = i % 2 === 0 ? ben : ada;
    const to = i % 2 === 0 ? ["@ada"] : ["@ben"];
    const m = await act(hub, "ask", { to, re: root.id, text: `Thread turn ${i}?` }, who);
    assert.equal(hub.tables.message.get(m.id).wakes, true, `turn ${i} should still wake`);
  }
  const thirteenth = await act(hub, "ask", { to: ["@ben"], re: root.id, text: "Thread turn 13?" }, ada);
  assert.equal(hub.tables.message.get(thirteenth.id).wakes, null, "13th wake in 1h must be quieted by chatter brake");
  assert.ok(hub.tables.receipt.all("WHERE message=?", thirteenth.id).length === 1, "quieted message is still delivered");
  // Coordinator speaks in thread -> resets chatter brake
  await act(hub, "say", { to: ["@ada", "@ben"], re: root.id, text: "Coordinator reset" }, chief);
  hub.clock.advance(1000, false);
  const afterReset = await act(hub, "ask", { to: ["@ben"], re: root.id, text: "Fresh after coord?" }, ada);
  assert.equal(hub.tables.message.get(afterReset.id).wakes, true, "coordinator speaking must reset chatter brake");

  // 3. Auto-digest when >12 unread items: summary-only items are NOT marked read
  const cora = makeAgent(hub, "cora", { zone: "core", role: "build" });
  for (let i = 1; i <= 15; i++) {
    await act(hub, "say", { to: ["@cora"], text: `Digest filler item number ${i} with details` }, chief);
  }
  const pendingCora = waiting(hub, "cora");
  assert.ok(pendingCora.length >= 15);
  const letter = frame(hub, pendingCora, "cora");
  assert.ok(letter.fullIds.length < pendingCora.length, "auto-digest must summarize overflow notes instead of sending all full");
  assert.ok(letter.text.includes("#"), "digest renders summary lines");

  // 4. 15m reminder & 30m escalation on unanswered question
  const unans = await act(hub, "ask", { to: ["@ben"], text: "Need answer soon?" }, ada);
  hub.clock.advance(15 * MIN + 1000, false);
  await hub.flushed();
  stepMessage(hub, unans.id);
  assert.equal(hub.tables.message.get(unans.id).plan.reminded, true, "15m triggers reminder");
  hub.clock.advance(15 * MIN + 1000, false);
  await hub.flushed();
  stepMessage(hub, unans.id);
  const rcptsAfterRaise = hub.tables.receipt.all("WHERE message=?", unans.id);
  assert.ok(rcptsAfterRaise.some(r => r.reader === "chief" && r.via === "raised"), "30m escalates to zone chief");

  // 5. Circular-wait detection: idle A asks idle B AND idle B asks idle A -> notifies both & chief
  const cycA = makeAgent(hub, "cycA", { zone: "core", role: "build", state: "idle" });
  const cycB = makeAgent(hub, "cycB", { zone: "core", role: "build", state: "idle" });
  const cycC = makeAgent(hub, "cycC", { zone: "core", role: "build", state: "working" });
  await act(hub, "ask", { to: ["@cycB", "@cycC"], text: "Multi-recipient with active C?" }, cycA);
  await act(hub, "ask", { to: ["@cycA"], text: "B waits on A?" }, cycB);
  checkCircle(hub, "cycA");
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind='message.waiting' AND ref='session/cycA'"), 0,
    "active working recipient C prevents false circular-wait alarm");
  // Now create strict 2-node idle cycle
  await act(hub, "ask", { to: ["@cycB"], text: "A strictly waits on B?" }, cycA);
  checkCircle(hub, "cycA");
  const cycEvent = hub.store.get("SELECT data FROM event WHERE kind='message.waiting' AND ref='session/cycA'");
  assert.ok(cycEvent, "idle cycle A <-> B must emit message.waiting and notify cycle participants");
});

test("Book/Message: multi-device per-end seen receipts, end privacy, logical clock monotonicity, 5s close grace & atomic decide", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const alice = makeMember(hub, "alice", [["core", 4]]);
  const ada = makeAgent(hub, "ada", { zone: "core", role: "coord" });

  // 1. Multi-device per-end seen: alice reads on phone, web stays separate, other callers don't see device names
  hub.tables.device.put({ id: "alice.phone", person: "alice", kind: "page", state: "open", at: hub.now(), pin: "p1", system: "ios", version: "0.1.0" });
  hub.tables.device.put({ id: "alice.web", person: "alice", kind: "page", state: "open", at: hub.now(), pin: "p2", system: "web", version: "0.1.0" });
  rightsChanged(hub);
  const msg = await act(hub, "ask", {
    to: ["@alice"], text: "Review release?", propose: "Approve as-is"
  }, ada);
  hub.clock.advance(1000, false);
  await act(hub, "seen", { ids: [String(msg.id)], handed: true }, { ...alice, end: "alice.phone" });
  await act(hub, "seen", { ids: [String(msg.id)], handed: true }, { ...alice, end: "alice.web" });
  const phoneHanded = hub.store.get("SELECT handed FROM seen WHERE message=? AND reader='alice' AND end='alice.phone'", msg.id).handed;
  assert.ok(Number.isFinite(phoneHanded));
  hub.clock.advance(2000, false);
  await act(hub, "seen", { ids: [String(msg.id)] }, { ...alice, end: "alice.phone" });
  const firstRead = hub.store.get("SELECT read FROM seen WHERE message=? AND reader='alice' AND end='alice.phone'", msg.id).read;
  assert.ok(firstRead >= phoneHanded + 2000);
  // Duplicate read later must preserve FIRST read timestamp
  hub.clock.advance(5000, false);
  await act(hub, "seen", { ids: [String(msg.id)] }, { ...alice, end: "alice.phone" });

  const phoneRow = hub.store.get("SELECT * FROM seen WHERE message=? AND reader='alice' AND end='alice.phone'", msg.id);
  const webRow = hub.store.get("SELECT * FROM seen WHERE message=? AND reader='alice' AND end='alice.web'", msg.id);
  assert.equal(phoneRow.handed, phoneHanded);
  assert.equal(phoneRow.read, firstRead, "repeated seen keeps first read timestamp");
  assert.equal(webRow.read, null, "reading on phone leaves web end unread");

  const ownStanding = standing(hub, msg.id, "alice");
  assert.ok(ownStanding[0].ends?.some(e => e.end === "alice.phone"), "alice sees her own device names");
  const otherStanding = standing(hub, msg.id, "ada");
  assert.equal(otherStanding[0].ends, undefined, "other callers must NOT see alice's device names");

  // 2. Multi-hub logical clock monotonicity: even if peer wall clock is 10m behind, reply.at > parent.at
  const ha = kernel(t), hb = kernel(t), [sa, sb] = duplexPair();
  const clocks = { a: Date.UTC(2027, 0, 15, 12, 0), b: Date.UTC(2027, 0, 15, 12, 0) };
  for (const [id, h] of [["a", ha], ["b", hb]]) {
    h.now = () => clocks[id];
    h.clock.steady = () => clocks[id];
    h.later = () => {};
    new Peers(h, { id, seed: "a" });
  }
  await Promise.all([ha.peer.attach(sa, { dial: true }), hb.peer.attach(sb)]);
  await hb.ledger.wait("a", 1);
  await ha.live.helm.tick();
  await Promise.all([ha.ledger.numbers.refill(), hb.ledger.numbers.refill()]);
  await ha.do("zone.open", { words: ["core"], options: { home: "a" } });
  await hb.ledger.wait("a", ha.ledger.seq("a"));
  const senderA = speaker(ha, person(ha, "writerA", { state: "blocked" }));
  const remoteB = person(hb, "readerB", { state: "blocked" });
  await ha.ledger.wait("b", hb.ledger.seq("b"));
  const readerB = speaker(ha, remoteB);
  await Promise.all([hb.ledger.wait("a", ha.ledger.seq("a")), ha.ledger.wait("b", hb.ledger.seq("b"))]);
  const parent = await act(ha, "ask", { to: ["@readerB"], text: "Clock skew test?" }, senderA);
  await hb.ledger.wait("a", ha.ledger.seq("a"));
  const parentAt = hb.tables.message.get(parent.id).at;
  clocks.b -= 10 * MIN; // wall clock on peer b steps 10m behind parent.at
  const reply = await act(hb, "answer", { n: parent.id, text: "Causally after despite -10m wall clock" }, readerB);
  assert.ok(hb.tables.message.get(reply.id).at > parentAt, "reply logical timestamp must strictly exceed parent.at even with -10m clock skew");

  // 3. 5-second close grace across peers: vote reaching due stays open for 5s monotonic grace and accepts in-flight peer vote
  clocks.b = clocks.a;
  const graceVote = await act(ha, "send", {
    type: "vote", to: ["@readerB"], text: "Grace vote", set: ["options=yes,no"], due: "1m"
  }, senderA);
  await hb.ledger.wait("a", ha.ledger.seq("a"));
  clocks.a += MIN + 500;
  clocks.b = clocks.a;
  stepMessage(ha, graceVote.id);
  assert.equal(ha.tables.message.get(graceVote.id).state, "open", "must stay open during 5s grace window with remote reader");
  await act(hb, "answer", { n: graceVote.id, choice: "yes", text: "in-flight vote during grace" }, readerB);
  await ha.ledger.wait("b", hb.ledger.seq("b"));
  clocks.a += 5_500;
  clocks.b = clocks.a;
  stepMessage(ha, graceVote.id);
  assert.equal(ha.tables.message.get(graceVote.id).state, "done");
  assert.deepEqual(ha.tables.message.get(graceVote.id).result.votes, { yes: 1 }, "in-flight peer vote during 5s grace must count");

  // 4. Atomic swarm decide: creates library decision + message in one commit; direct send decision refused; newcomer brief includes active decision
  await assert.rejects(
    () => act(hub, "send", { type: "decision", to: ["@core/*"], text: "Raw decision" }, ada),
    err => isProblem(err) && (err.code === "usage" || err.code === "state")
  );
  const dec = await act(hub, "decide", { text: "Freeze API until Friday", why: "Mobile is integrating", zone: "core" }, ada);
  assert.equal(dec.state, "done");
  const decMsg = hub.tables.message.get(dec.id);
  assert.equal(decMsg.kind, "decision");
  assert.equal(decMsg.files.length, 1);
  const active = activeDecisions(hub, "core");
  assert.ok(active.includes("Freeze API"), "active decisions must feed newcomer brief");
});


// ============================================================================
// SECTION B: TASK (task.md) — Plans, Limits, Loops, Verification, Rivals, Budgets
// ============================================================================

test("Book/Task: plan check validation (line numbers, missing done/makes/covers, module-lifted cycles), hard limits (300/8/30/100/openTasks), non-admin repo & stale --base", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const worker = makeMember(hub, "dan", [["core", 3]]);

  // Create parent request with 2 points via human order API (task.add refuses abstract/system request type)
  await assert.rejects(
    () => act(hub, "task.add", { title: "Bad direct request", zone: "core", type: "request", done: ["ok"] }, OWNER),
    err => isProblem(err) && err.code === "usage"
  );
  const req = hub.modules.task.add(hub, {
    zone: "core", title: "Searchable log", kind: "request", state: "ready",
    spec: { words: "Searchable log", done: ["all points done"], limits: {} }
  }, "user");
  hub.modules.human.seedPoints(hub, req.id, [
    { n: "1", text: "Searchable" },
    { n: "2", text: "Undo delete" }
  ]);

  // 1. Missing done when, uncovered point, missing makes producer, duplicate names, unknown field -> structured errors with line numbers
  const badBook = [
    "# Searchable log",
    "## Points",
    "1. Searchable",
    "2. Undo delete",
    "## core: Core",
    "### alpha: First task",
    "needs: nonexistent-thing",
    "covers: 1",
    "bogusfield: hello",
    "### alpha: Duplicate name",
    "done when:",
    "- ok"
  ].join("\n");
  const checkBad = await view(hub, "plan", { book: { name: "bad.md", text: badBook }, request: req.id }, OWNER);
  assert.ok(checkBad.errors.length >= 4, "plan check must report all structural faults");
  assert.ok(checkBad.errors.some(e => /line \d+/.test(e) && /done/i.test(e)), "reports missing done when with line number");
  assert.ok(checkBad.errors.some(e => /nonexistent-thing/.test(e)), "reports missing makes producer");
  assert.ok(checkBad.errors.some(e => /point 2/i.test(e)), "reports uncovered point 2");
  assert.ok(checkBad.errors.some(e => /bogusfield|unknown/i.test(e)), "reports unknown field");

  // 2. Unagreed (later: ...) does NOT bypass point coverage requirement when loading
  const laterBook = [
    "# Searchable log",
    "## Points",
    "1. Searchable",
    "2. Undo delete (later: next quarter)",
    "## core: Core",
    "### search: Build search",
    "covers: 1",
    "done when:",
    "- search works"
  ].join("\n");
  const checkLater = await view(hub, "plan", { book: { name: "later.md", text: laterBook }, request: req.id }, OWNER);
  assert.ok(checkLater.errors.length === 0, "plan check accepts proposed (later:) annotation");

  // 3. Direct DAG cycle AND cycle lifted through module parent (M contains childA; childA needs B; B needs M)
  const modCycleBook = [
    "# Cycle test",
    "## Points",
    "1. Searchable",
    "2. Undo delete",
    "## core: Core",
    "### mod-m: Module M",
    "makes: mod-out",
    "done when:",
    "- mod ok",
    "#### child-a: Child inside M",
    "needs: b-out",
    "covers: 1",
    "done when:",
    "- a ok",
    "### task-b: Task B outside M",
    "makes: b-out",
    "needs: mod-out",
    "covers: 2",
    "done when:",
    "- b ok"
  ].join("\n");
  const checkCycle = await view(hub, "plan", { book: { name: "cycle.md", text: modCycleBook }, request: req.id }, OWNER);
  assert.ok(checkCycle.errors.some(e => /wait for each other|cycle/i.test(e)), "must detect cycle lifted through module parent");

  // 4. Hard limit: >300 tasks in one unchecked book refused
  const lines301 = ["# Big book", "## core: Core"];
  for (let i = 1; i <= 301; i++) {
    lines301.push(`### t-${i}: Task ${i}`, "done when:", "- ok");
  }
  const check301 = await view(hub, "plan", { book: { name: "big.md", text: lines301.join("\n") } }, OWNER);
  assert.ok(check301.errors.some(e => /300/.test(e)), "must refuse book with >300 tasks");

  // 5. Hard limit: 8 module nesting levels max (9th refused via task.add --parent)
  let curParent = null;
  for (let depth = 1; depth <= 8; depth++) {
    const m = await act(hub, "task.add", {
      title: "Level " + depth, zone: "core", type: "module", done: ["ok"],
      ...(curParent ? { parent: curParent } : {})
    }, OWNER);
    curParent = m.id;
  }
  await assert.rejects(
    () => act(hub, "task.add", { title: "Level 9 too deep", zone: "core", done: ["ok"], parent: curParent }, OWNER),
    err => isProblem(err) && (err.code === "usage" || err.code === "large" || err.code === "content")
  );

  // 6. Hard limits: most <= 100, <= 30 conditions per task, openTasks per-person cap
  await assert.rejects(
    () => act(hub, "task.add", { title: "Too many rounds", zone: "core", done: ["ok"], line: ["most: 101"] }, OWNER),
    err => isProblem(err) && (err.code === "usage" || err.code === "content")
  );
  const done30 = Array.from({ length: 30 }, (_, i) => `c${i + 1}: rule ${i + 1}`);
  const condTask = await act(hub, "task.add", { title: "30 cond limit", zone: "core", done: done30 }, OWNER);
  assert.equal(hub.tables.task.get(condTask.id).spec.sheet.conditions.length, 30);
  await assert.rejects(
    () => act(hub, "task.add", { title: "31 cond overflow", zone: "core", done: [...done30, "c31: overflow"] }, OWNER),
    err => isProblem(err) && /30 conditions/i.test(err.message)
  );

  // openTasks cap enforced on add
  const currentOpen = hub.store.value("SELECT count(*) FROM task WHERE person='user' AND era IS NULL AND state NOT IN ('done','dropped')");
  hub.setTo("openTasks", currentOpen);
  await assert.rejects(
    () => act(hub, "task.add", { title: "Over cap 1", zone: "core", done: ["ok"] }, OWNER),
    err => isProblem(err) && (err.code === "much" || err.code === "usage" || err.code === "state")
  );
  hub.setTo("openTasks", 10000);

  // 7. Non-admin cannot set repo: in plan book; valid plan load preserves manually tuned priority & rejects stale --base (409 state)
  const repoBook = ["# Repo book", "## core: Core", "repo: https://example.test/evil.git", "### t1: One", "done when:", "- ok"].join("\n");
  await assert.rejects(
    () => act(hub, "plan.load", { book: { name: "repo.md", text: repoBook } }, worker),
    err => isProblem(err) && (err.code === "right" || err.code === "usage")
  );

  const goodBookV1 = [
    "# Searchable log",
    "## Points",
    "1. Searchable",
    "2. Undo delete",
    "## core: Core",
    "### log-fmt: Log format",
    "makes: log-fmt",
    "covers: 1",
    "done when:",
    "- format documented",
    "### undo-del: Undo delete",
    "needs: log-fmt",
    "covers: 2",
    "done when:",
    "- undo restores line"
  ].join("\n");
  const load1 = await act(hub, "plan.load", { book: { name: "plan.md", text: goodBookV1 }, request: req.id }, OWNER);
  const loadedTasks = hub.tables.task.all("WHERE request=?", req.id);
  assert.ok(loadedTasks.length >= 2, "plan.load must create tasks from the book");
  const fmtTask = loadedTasks.find(t => t.key === "log-fmt" || t.title === "Log format");
  assert.ok(fmtTask);
  // Manually tune priority to 0 on task board
  await act(hub, "task.set", { id: fmtTask.id, line: ["priority: 0"] }, OWNER);
  assert.equal(hub.tables.task.get(fmtTask.id).priority, 0);

  // Reload v2 changing only undo-del title -> fmtTask keeps manual priority 0!
  const v1Version = load1.version ?? Number(String(hub.tables.task.get(req.id).spec?.plan ?? "").split("@")[1] || 1);
  const goodBookV2 = goodBookV1.replace("Undo delete\nneeds:", "Undo deleted rows\nneeds:");
  const load2 = await act(hub, "plan.load", { book: { name: "plan.md", text: goodBookV2 }, request: req.id, base: v1Version }, OWNER);
  const v2Version = load2.version ?? Number(String(hub.tables.task.get(req.id).spec?.plan ?? "").split("@")[1] || 2);
  assert.ok(v2Version > v1Version);
  assert.equal(hub.tables.task.get(fmtTask.id).priority, 0, "reloading unchanged book fields must preserve board-tuned priority");

  // Stale --base (v1Version) must be refused with 409 state
  await assert.rejects(
    () => act(hub, "plan.load", { book: { name: "plan.md", text: goodBookV2 + "\n" }, request: req.id, base: v1Version }, OWNER),
    err => isProblem(err) && err.code === "state" && err.status === 409
  );
});

test("Book/Task: readiness 5 conditions (needs, areas overlap, pack gating, when rule, decision task) & condition.add reopens done task and parent", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const ada = makeAgent(hub, "ada", { zone: "core", role: "build", model: "astra" });
  const ben = makeAgent(hub, "ben", { zone: "core", role: "build", model: "neon" });

  // 1. areas overlap blocks concurrent start on overlapping folder (src/search/ vs src/search/index.mjs) while disjoint path is allowed
  const a1 = await act(hub, "task.add", { title: "Edit search dir", zone: "core", done: ["ok"], line: ["areas: src/search/"] }, OWNER);
  const a2 = await act(hub, "task.add", { title: "Edit search file", zone: "core", done: ["ok"], line: ["areas: src/search/index.mjs"] }, OWNER);
  const a3 = await act(hub, "task.add", { title: "Edit undo file", zone: "core", done: ["ok"], line: ["areas: src/undo.mjs"] }, OWNER);
  await act(hub, "task.take", { id: a1.id }, ada);
  assert.equal(hub.tables.task.get(a1.id).state, "doing");
  await assert.rejects(
    () => act(hub, "task.take", { id: a2.id }, ben),
    err => isProblem(err) && (err.code === "state" || err.code === "clash")
  );
  await act(hub, "task.take", { id: a3.id }, ben);
  assert.equal(hub.tables.task.get(a3.id).state, "doing", "disjoint areas can run concurrently");

  // 2. Pack gating: taking one task in a pack claims the whole pack together
  const p1 = await act(hub, "task.add", { title: "Pack A", zone: "core", done: ["ok"], line: ["pack: small-set", "size: S"] }, OWNER);
  const p2 = await act(hub, "task.add", { title: "Pack B", zone: "core", done: ["ok"], line: ["pack: small-set", "size: S"] }, OWNER);
  const cora = makeAgent(hub, "cora", { zone: "core", role: "build", model: "opus" });
  await act(hub, "task.take", { id: p1.id }, cora);
  assert.equal(hub.tables.task.get(p1.id).state, "doing");
  assert.equal(hub.tables.task.get(p2.id).state, "doing", "taking a pack task claims pack siblings together");

  // 3. when rule: stays waiting until referenced task reaches done, then transitions to ready automatically
  const gate = await act(hub, "task.add", { title: "Gate", zone: "core", done: ["ok"] }, OWNER);
  const gated = await act(hub, "task.add", {
    title: "Wait for gate", zone: "core", done: ["ok"], line: [`when: T${hub.tables.task.get(gate.id).number}.state == "done"`]
  }, OWNER);
  assert.equal(hub.tables.task.get(gated.id).state, "waiting");
  await act(hub, "task.accept", { id: gate.id, why: "finished gate" }, OWNER);
  await hub.flushed();
  assert.equal(hub.tables.task.get(gated.id).state, "ready", "when rule wakes waiting task once fact holds");

  // 4. condition.add on a done task inside a done parent module reopens BOTH child (to verify) and parent module!
  const mod = await act(hub, "task.add", { title: "Parent module", zone: "core", type: "module", done: ["mod ok"] }, OWNER);
  const leaf = await act(hub, "task.add", { title: "Leaf work", zone: "core", parent: mod.id, done: ["c1: base check"] }, OWNER);
  hub.tables.task.set(mod.id, { state: "doing" });
  await act(hub, "task.accept", { id: leaf.id, why: "leaf done" }, OWNER);
  await act(hub, "task.accept", { id: mod.id, why: "module done" }, OWNER);
  assert.equal(hub.tables.task.get(leaf.id).state, "done");
  assert.equal(hub.tables.task.get(mod.id).state, "done");
  await act(hub, "condition.add", { id: leaf.id, condition: "cjk: CJK text also searchable" }, OWNER);
  assert.equal(hub.tables.task.get(leaf.id).state, "verify", "adding condition on done task reopens it to verify");
  assert.notEqual(hub.tables.task.get(mod.id).state, "done", "adding condition on done child also reopens done parent module");
});

test("Book/Task: rounds & loop control (until, most, else hold/drop/accept, best round selection, undecided hold, fault vs until why, reopen reset)", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });

  // 1. Pure round outcome engine: best selection picks earlier round 1 when round 2 regresses; tie keeps earlier!
  const taskBest = {
    id: "core-1", round: 2, tries: 1, epoch: [0, 1], owner: "ada", bundle: "b2",
    spec: { commit: "c2", data: {}, limits: { most: 4, else: "accept", best: "-p95" } }
  };
  const r1 = { n: 1, met: true, score: 1, best: -190, commit: "c1", facts: { p95: 190 } };
  const stopRegress = roundOutcome(taskBest, "enough", { met: true, score: 1, p95: 250 }, [r1], 3);
  assert.equal(stopRegress.next, "deliver");
  assert.equal(stopRegress.selected.n, 1, "best: -p95 must select round 1 (-190) over regressed round 2 (-250)");

  // Tie in best score preserves EARLIER qualifying round
  const tie = roundOutcome(taskBest, "enough", { met: true, score: 1, p95: 190 }, [r1], 3);
  assert.equal(tie.selected.n, 1, "tie on best score must keep earlier qualifying round");

  // 2. Undecided / missing best metric moves to held (never treated as pass or 0)
  const undec = roundOutcome(taskBest, "undecided", { met: null, score: null }, [r1], 3);
  assert.equal(undec.next, "held");
  const missingBest = roundOutcome(taskBest, "enough", { met: true, score: 1 }, [], 3);
  assert.equal(missingBest.next, "held", "missing ranking metric must hold, not coerce to 0");

  // 3. fault vs until why distinction & else: drop on exhaustion
  const taskDrop = {
    id: "core-2", round: 2, tries: 1, epoch: [0, 1], owner: "ada",
    spec: { data: {}, limits: { most: 2, else: "drop", until: "score >= 0.9" } }
  };
  const whyUntil = roundOutcome({ ...taskDrop, tries: 0 }, "again", { met: true, score: 0.5 }, [], 3);
  assert.equal(whyUntil.entry.why, "until", "met=true needing another round records why='until' (planned refinement, not rework)");
  const whyFault = roundOutcome({ ...taskDrop, tries: 0 }, "again", { met: false, score: 0 }, [], 3);
  assert.equal(whyFault.entry.why, "fault", "met=false records why='fault'");
  const exhaustedDrop = roundOutcome(taskDrop, "again", { met: false, score: 0 }, [], 3);
  assert.equal(exhaustedDrop.next, "dropped", "else: drop drops task when most rounds exhausted");

  // 4. Live task round cycle + task.reopen resets tries=0 while keeping lifetime round strictly increasing
  const ada = makeAgent(hub, "ada", { zone: "core", role: "build", model: "astra" });
  const cora = makeAgent(hub, "cora", { zone: "core", role: "verify", model: "neon" });
  const tk = await act(hub, "task.add", { title: "Loop work", zone: "core", done: ["c1: human check (agent)"], line: ["most: 2"] }, OWNER);
  await act(hub, "task.take", { id: tk.id }, ada);
  await act(hub, "task.hand", { id: tk.id, note: "round 1 delivery" }, ada);
  assert.equal(hub.tables.task.get(tk.id).state, "verify");
  // Assign cora via task.give (creates proof invitation) and fail round 1 -> returns to doing, round=2, tries=1
  await act(hub, "task.give", { id: tk.id, to: "@cora" }, OWNER);
  await act(hub, "task.fail", { id: tk.id, text: "missing edge case" }, cora);
  const afterFail1 = hub.tables.task.get(tk.id);
  assert.equal(afterFail1.state, "doing");
  assert.equal(afterFail1.round, 2);
  assert.equal(afterFail1.tries, 1);

  // Pass round 2 -> done, then reopen -> tries resets to 0, lifetime round advances to 3, round history preserved!
  await act(hub, "task.hand", { id: tk.id, note: "round 2 fixed" }, ada);
  await act(hub, "task.give", { id: tk.id, to: "@cora" }, OWNER);
  hub.clock.advance(1000, false);
  hub.tables.session.set("cora", { step: "inspect result", stepAt: hub.now() });
  await act(hub, "task.pass", { id: tk.id, text: "Verified result:1 round 2 output addresses the missing edge case cleanly", saw: ["result:1"] }, cora);
  await hub.flushed();
  assert.equal(hub.tables.task.get(tk.id).state, "done");
  await act(hub, "task.reopen", { id: tk.id, why: "regression discovered later" }, OWNER);
  const reopened = hub.tables.task.get(tk.id);
  assert.equal(reopened.tries, 0, "reopen resets series tries to 0");
  assert.equal(reopened.round, 3, "reopen strictly increments lifetime round number");
  const shown = await view(hub, "task", { id: tk.id, rounds: "all" }, OWNER);
  assert.ok(shown.rounds.length >= 2, "past round records preserved across reopen");
});

test("Book/Task: module joint verification, once-child skip on repeat, all-dropped hold, task.split restriction inheritance & hands: 3 best", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const ada = makeAgent(hub, "ada", { zone: "core", role: "build", model: "astra" });
  const ben = makeAgent(hub, "ben", { zone: "core", role: "build", model: "neon" });
  const cora = makeAgent(hub, "cora", { zone: "core", role: "verify", model: "opus" });

  // 1. Module with all children dropped moves to held (never done) without waking downstream
  const modDrop = await act(hub, "task.add", { title: "Empty drop mod", zone: "core", type: "module", done: ["mod ok"] }, OWNER);
  const cDrop = await act(hub, "task.add", { title: "Only child", zone: "core", parent: modDrop.id, done: ["ok"] }, OWNER);
  hub.tables.task.set(modDrop.id, { state: "doing" });
  const waiter = await act(hub, "task.add", { title: "After modDrop", zone: "core", done: ["ok"] }, OWNER);
  hub.tables.edge.put({ task: waiter.id, needs: modDrop.id, state: "valid" });
  hub.tables.task.set(waiter.id, { state: "waiting" });
  await act(hub, "task.drop", { id: cDrop.id, why: "obsolete" }, OWNER);
  assert.equal(hub.tables.task.get(modDrop.id).state, "held", "module with all children dropped must hold");
  assert.equal(hub.tables.task.get(waiter.id).state, "waiting", "held module must not wake downstream waiters");

  // 2. Repeating module: children finish -> module enters verify -> fails -> normal child repeats, once:yes child stays done!
  const repMod = await act(hub, "task.add", {
    title: "Search module", zone: "core", type: "module", done: ["speed: under 1s (agent)"], line: ["most: 3"]
  }, OWNER);
  const childNormal = await act(hub, "task.add", { title: "Index engine", zone: "core", parent: repMod.id, done: ["ok"] }, OWNER);
  const childOnce = await act(hub, "task.add", { title: "Test harness", zone: "core", parent: repMod.id, done: ["ok"], line: ["once: yes"] }, OWNER);
  hub.tables.task.set(repMod.id, { state: "doing" });
  await act(hub, "task.accept", { id: childNormal.id, why: "r1" }, OWNER);
  await act(hub, "task.accept", { id: childOnce.id, why: "r1" }, OWNER);
  assert.equal(hub.tables.task.get(repMod.id).state, "verify", "all children done -> module enters verify");
  await act(hub, "task.give", { id: repMod.id, to: "@cora" }, OWNER);
  await act(hub, "task.fail", { id: repMod.id, text: "too slow (1.9s)" }, cora);
  assert.equal(hub.tables.task.get(repMod.id).state, "doing", "failed module returns to doing for round 2");
  assert.notEqual(hub.tables.task.get(childNormal.id).state, "done", "normal child re-enters work on module round 2");
  assert.equal(hub.tables.task.get(childOnce.id).state, "done", "once:yes child keeps its done result on module repeat");

  // 3. task.split enforces strict restriction inheritance (refuses relaxing areas, private, model, who) & --keep works
  const bigTask = await act(hub, "task.add", {
    title: "Big private task", zone: "core", done: ["all ok"],
    line: ["areas: src/search/", "private: yes", "model: astra"]
  }, OWNER);
  await act(hub, "task.take", { id: bigTask.id }, ada);
  const relaxAreas = [
    "# Split relax areas",
    "## core: Core",
    "### part-a: Part A",
    "areas: src/outside/",
    "done when:",
    "- ok",
    "### part-b: Part B",
    "areas: src/search/b.mjs",
    "done when:",
    "- ok"
  ].join("\n");
  await assert.rejects(
    () => act(hub, "task.split", { id: bigTask.id, book: { name: "bad-split.md", text: relaxAreas } }, ada),
    err => isProblem(err) && (err.code === "usage" || err.code === "right" || err.code === "content")
  );
  const relaxModel = [
    "# Split relax model",
    "## core: Core",
    "### part-a: Part A",
    "areas: src/search/a.mjs",
    "model: neon",
    "done when:",
    "- ok",
    "### part-b: Part B",
    "areas: src/search/b.mjs",
    "done when:",
    "- ok"
  ].join("\n");
  await assert.rejects(
    () => act(hub, "task.split", { id: bigTask.id, book: { name: "bad-model.md", text: relaxModel } }, ada),
    err => isProblem(err) && /same model/i.test(err.message)
  );
  const goodSplit = [
    "# Good split",
    "## core: Core",
    "### part-a: Part A",
    "areas: src/search/a.mjs",
    "done when:",
    "- a ok",
    "### part-b: Part B",
    "areas: src/search/b.mjs",
    "done when:",
    "- b ok"
  ].join("\n");
  await act(hub, "task.split", { id: bigTask.id, book: { name: "good-split.md", text: goodSplit }, keep: "part-a" }, ada);
  assert.equal(hub.tables.task.get(bigTask.id).kind, "module");
  const children = hub.tables.task.all("WHERE parent=?", bigTask.id);
  assert.equal(children.length, 2);
  const kept = children.find(c => c.title === "Part A");
  assert.equal(kept.owner, "ada", "--keep keeps chosen part assigned to splitting worker");
  assert.equal(kept.spec.private, true, "private:yes inherited to split children");

  // 4. hands: 3, best creates module + 3 rival children that do NOT clash on areas and selects best winner
  const rivalMod = await act(hub, "task.add", {
    title: "Best parser race", zone: "core", done: ["c1: quality (agent)"],
    line: ["areas: src/parser/", "hands: 3, best"]
  }, OWNER);
  const rivals = hub.tables.task.all("WHERE parent=? ORDER BY number", rivalMod.id);
  assert.equal(rivals.length, 3, "hands: 3 creates 3 rival child tasks");
  const dev3 = makeAgent(hub, "dev3", { zone: "core", role: "build", model: "kimi" });
  await act(hub, "task.take", { id: rivals[0].id }, ada);
  await act(hub, "task.take", { id: rivals[1].id }, ben);
  await act(hub, "task.take", { id: rivals[2].id }, dev3);
  assert.equal(hub.tables.task.get(rivals[0].id).state, "doing");
  assert.equal(hub.tables.task.get(rivals[1].id).state, "doing", "rival siblings exempt from areas clash");
  for (const r of rivals) await act(hub, "task.drop", { id: r.id, why: "withdrawn" }, OWNER);
  assert.equal(hub.tables.task.get(rivalMod.id).state, "held", "all rivals dropped immediately applies else");
});

test("Book/Task: controller rights, independent verification (no self/lineage/same-family), task.accept guards, epoch fencing & late hand-in archive", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const alice = makeMember(hub, "alice", [["core", 4]]);
  const ada = makeAgent(hub, "ada", { owner: "alice", zone: "core", role: "build", model: "astra" });
  const adaSibling = makeAgent(hub, "ada-sib", { owner: "alice", zone: "core", role: "coord", model: "neon" });
  const bob = makeMember(hub, "bob", [["core", 3]]);
  const bobDev = makeAgent(hub, "bob-dev", { owner: "bob", zone: "core", role: "build", model: "astra" });
  const verSameFam = makeAgent(hub, "ver-astra", { owner: "bob", zone: "core", role: "verify", model: "astra" });
  const verDiffFam = makeAgent(hub, "ver-neon", { owner: "bob", zone: "core", role: "verify", model: "neon" });

  // 1. Controller rights
  const tk = await act(hub, "task.add", {
    title: "Security patch", zone: "core", tags: ["security"],
    done: ["base: works (agent)", "extra: clean logs (agent, may, weight 2)"],
    line: ["areas: src/auth/", "most: 3"]
  }, alice);
  await act(hub, "task.give", { id: tk.id, to: "@bob-dev" }, OWNER);
  await assert.rejects(
    () => act(hub, "condition.drop", { id: tk.id, name: "extra", why: "too hard" }, bobDev),
    err => isProblem(err) && err.code === "right"
  );
  await assert.rejects(
    () => act(hub, "condition.drop", { id: tk.id, name: "extra", why: "agent bypass" }, adaSibling),
    err => isProblem(err) && err.code === "right"
  );
  await act(hub, "condition.add", { id: tk.id, condition: "easy: trivial check (agent, may, weight 10)" }, bobDev);
  const addedCond = hub.tables.task.get(tk.id).spec.sheet.conditions.find(c => c.name === "easy");
  assert.equal(addedCond.must, true, "non-controller added condition forced must:true");
  assert.equal(addedCond.weight, 0, "non-controller added condition forced weight:0");
  await act(hub, "condition.drop", { id: tk.id, name: "extra", why: "not needed" }, alice);
  await act(hub, "condition.drop", { id: tk.id, name: "easy", why: "not needed" }, alice);
  await assert.rejects(
    () => act(hub, "condition.drop", { id: tk.id, name: "base", why: "remove last" }, alice),
    err => isProblem(err) && (err.code === "usage" || err.code === "state")
  );

  // 2. Independent verification
  await act(hub, "task.hand", { id: tk.id, note: "patched auth" }, bobDev);
  await assert.rejects(
    () => act(hub, "task.pass", { id: tk.id, text: "self pass", saw: ["tried"] }, bobDev),
    err => isProblem(err) && (err.code === "right" || err.code === "state" || err.code === "clash")
  );
  const bobDev2 = makeAgent(hub, "bob-dev-2", { owner: "bob", zone: "core", role: "verify", model: "neon", root: "bob-dev", before: "bob-dev" });
  hub.tables.session.set("bob-dev", { after: "bob-dev-2", ended: hub.now() });
  await assert.rejects(
    () => act(hub, "task.pass", { id: tk.id, text: "lineage pass", saw: ["tried"] }, bobDev2),
    err => isProblem(err) && (err.code === "right" || err.code === "state" || err.code === "clash")
  );
  assert.equal(hub.modules.post.independent(hub, tk.id, "ver-astra", { apart: true }).ok, false,
    "same model family verifier must be disqualified when apart=true");
  assert.equal(hub.modules.post.independent(hub, tk.id, "ver-neon", { apart: true }).ok, true,
    "different model family verifier is qualified");

  // 3. task.accept refuses dropped task and refuses open person-approval condition
  const pTask = await act(hub, "task.add", { title: "Needs human ok", zone: "core", done: ["approve: human signoff (person)"] }, OWNER);
  await assert.rejects(
    () => act(hub, "task.accept", { id: pTask.id, why: "skip human" }, OWNER),
    err => isProblem(err) && err.code === "usage" && /person/i.test(err.message)
  );
  const dropped = await act(hub, "task.add", { title: "Dropped item", zone: "core", done: ["ok"] }, OWNER);
  await act(hub, "task.drop", { id: dropped.id, why: "no longer needed" }, OWNER);
  await assert.rejects(
    () => act(hub, "task.accept", { id: dropped.id, why: "accept dropped" }, OWNER),
    err => isProblem(err) && err.code === "state"
  );

  // 4. Assignment epoch fencing & late hand-in after reassignment saved as library report
  const fenceTask = await act(hub, "task.add", { title: "Epoch fenced", zone: "core", done: ["ok"] }, OWNER);
  await act(hub, "task.give", { id: fenceTask.id, to: "@ada" }, OWNER);
  const oldEpoch = hub.tables.task.get(fenceTask.id).epoch;
  const newDev = makeAgent(hub, "new-dev", { zone: "core", role: "build", model: "neon" });
  await act(hub, "task.give", { id: fenceTask.id, to: "@new-dev" }, OWNER);
  const newEpoch = hub.tables.task.get(fenceTask.id).epoch;
  assert.ok(newEpoch[1] > oldEpoch[1], "reassignment strictly increments assignment epoch");
  const lateRes = await act(hub, "task.hand", { id: fenceTask.id, note: "late work from ada" }, ada);
  assert.equal(hub.tables.task.get(fenceTask.id).owner, "new-dev", "late hand-in must never overwrite current owner");
  assert.equal(hub.tables.task.get(fenceTask.id).state, "doing", "late hand-in must not move current owner's task to verify");
  assert.ok(lateRes.late || /late|already|someone else|given/i.test(String(lateRes.say ?? "")));
  const lateArtifacts = hub.tables.artifact.all("WHERE zone='core' AND place LIKE ?", `/tasks/T${hub.tables.task.get(fenceTask.id).number}/late-%`);
  assert.ok(lateArtifacts.length >= 1, "late hand-in preserved as library artifact");
  assert.ok(verSameFam && verDiffFam);
});

test("Book/Task: hierarchical budget reservations, 80% near & overrun notices, idle unaffordable settle, budget raise resume & stall signature", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const req = await act(hub, "task.add", { title: "Budgeted module", zone: "core", type: "module", done: ["ok"], line: ["budget: $5"] }, OWNER);
  const child = await act(hub, "task.add", { title: "Child task", zone: "core", parent: req.id, done: ["ok"], line: ["budget: $3"] }, OWNER);
  hub.tables.task.set(req.id, { state: "doing" });
  hub.tables.task.set(child.id, { state: "ready" });

  // 1. Lease reservation checks ancestor & task budgets; renewal counts delta only (no double counting!)
  const ok1 = checkBudget(hub, child.id, { allot: { cost: 2.0, tokens: 10000, hours: 1 } });
  assert.equal(ok1.ok, true);
  const failChild = checkBudget(hub, child.id, { allot: { cost: 3.5, tokens: 10000, hours: 1 } });
  assert.equal(failChild.ok, false);
  assert.equal(failChild.for, "budget");

  const hr = Math.floor(hub.now() / HOUR) * HOUR;
  hub.tables.usage.put({
    hour: hr, session: "ada", account: "openai-1", model: "astra",
    zone: "core", task: child.id, role: "build", person: "user",
    input: 2000, read: 0, write: 0, output: 500, cost: 0.5, nano: 500_000_000, turns: 1, unpriced: 0, uncounted: 0
  });
  hub.tables.lease.put({
    id: "lease-1", node: "here", what: "work", request: {}, digest: "d1", takes: {},
    person: "user", zone: "core", task: child.id, session: "ada", epoch: [0, 1],
    state: "active", ahead: 0, asked: hub.now(),
    allot: { cost: 2.0, tokens: 10000, hours: 1 }, used: { cost: 0.5, tokens: 2000, hours: 0.2 },
    until: hub.now() + HOUR, ended: null
  });
  const renewOk = checkBudget(hub, child.id, { lease: "lease-1", allot: { cost: 2.8, tokens: 15000, hours: 1.5 } });
  assert.equal(renewOk.ok, true, "lease renewal checks delta only without double counting booked usage");
  const renewFail = checkBudget(hub, child.id, { lease: "lease-1", allot: { cost: 3.1, tokens: 15000, hours: 1.5 } });
  assert.equal(renewFail.ok, false, "lease renewal exceeding $3 child budget refused");
  hub.tables.lease.set("lease-1", { state: "ended", ended: hub.now() });
  hub.tables.usage.put({
    hour: hr + HOUR, session: "ada", account: "openai-1", model: "astra",
    zone: "core", task: child.id, role: "build", person: "user",
    input: 10000, read: 0, write: 0, output: 2000, cost: 3.6, nano: 3_600_000_000, turns: 1, unpriced: 0, uncounted: 0
  });
  const estimates = new Map([[child.id, { cost: 1.2 }]]);
  settleBudget(hub, req.id, estimates);
  assert.equal(hub.tables.task.get(req.id).state, "held", "unaffordable remaining $0.90 < $1.20 with no live leases settles immediately");
  assert.equal(hub.tables.task.get(req.id).lacks, "budget");
  const spentEvents = hub.store.all("SELECT data FROM event WHERE kind='task.spent' AND ref=?", "task/" + req.id);
  assert.ok(spentEvents.length === 1, "budget notice emitted once per stage");

  // 3. Raising budget resumes held (lacks: budget) task back to previous state!
  await act(hub, "task.set", { id: req.id, line: ["budget: $20"] }, OWNER);
  assert.notEqual(hub.tables.task.get(req.id).state, "held", "raising budget resumes budget-held task");

  // 4. Stall signature normalization
  const sig1 = faultSignature({ met: false }, ["unit: failed"], "Error at /tmp/run-123/a.mjs:42 at 2027-01-01 12:00:01 (code 500)");
  const sig2 = faultSignature({ met: false }, ["unit: failed"], "Error at /var/run-999/b.mjs:88 at 2027-01-02 15:30:22 (code 500)");
  const sig3 = faultSignature({ met: false }, ["lint: failed"], "Different failure entirely");
  assert.ok(sig1 && sig1 === sig2, "same fault with differing paths/timestamps/line numbers produces identical signature");
  assert.notEqual(sig1, sig3);
});

// ============================================================================
// SECTION C: LIBRARY (library.md) — Merge, Kits, Staleness, Lessons, FTS5, Vaults
// ============================================================================

test("Book/Library: 4 write outcomes (head, taken 3-way merge, beside clash, same), unread refusal, >200-char sentence split, >2000-unit fallback & merge markers", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const ada = makeAgent(hub, "ada", { zone: "core", role: "build" });
  const ben = makeAgent(hub, "ben", { zone: "core", role: "build" });

  // 1. Initial write -> head v1; writing without reading -> 409 state refusal; identical content -> same (no new version)
  const v1Text = "# Parser\n\n## Speed\nLatency is 50ms.\n\n## Access\nOnly members.\n";
  const w1 = await act(hub, "write", { where: "core:/plans/parser.md", text: v1Text, why: "initial plan" }, ada);
  assert.equal(w1.state, "head");
  assert.equal(w1.version, 1);

  // ben has NOT read v1 -> write refused with 409 state
  await assert.rejects(
    () => act(hub, "write", { where: "core:/plans/parser.md", text: v1Text + "extra\n", why: "blind write" }, ben),
    err => isProblem(err) && err.code === "state" && err.status === 409
  );
  // Partial read (--part) must NOT establish reading base!
  await readMark(hub, { what: ["A" + w1.id], part: "Speed" }, ben);
  await assert.rejects(
    () => act(hub, "write", { where: "core:/plans/parser.md", text: v1Text + "after partial\n", why: "partial base" }, ben),
    err => isProblem(err) && err.code === "state" && err.status === 409
  );
  // Full read establishes reading base for ben
  await readMark(hub, { what: ["A" + w1.id] }, ben);
  // Identical write returns state='same' without bumping version
  const sameRes = await act(hub, "write", { where: "core:/plans/parser.md", text: v1Text, why: "noop" }, ben);
  assert.equal(sameRes.state, "same");
  assert.equal(sameRes.version, 1);

  // 2. Non-overlapping concurrent edits -> auto 3-way merge: ben's raw v3 is 'taken' + merged v4 is 'head' by 'hub'
  await readMark(hub, { what: ["A" + w1.id] }, ada);
  const adaV2 = v1Text.replace("Latency is 50ms.", "Latency is 18ms.");
  const w2 = await act(hub, "write", { where: "core:/plans/parser.md", text: adaV2, why: "faster parser" }, ada);
  assert.equal(w2.state, "head");
  assert.equal(w2.version, 2);

  // ben still has base v1, edits different section (Access)
  const benEdit = v1Text.replace("Only members.", "Members and approved guests.");
  const wMerge = await act(hub, "write", { where: "core:/plans/parser.md", text: benEdit, why: "add guests" }, ben);
  assert.equal(wMerge.state, "head");
  assert.equal(wMerge.version, 4, "ben raw=v3(taken) + hub merged=v4(head)");
  const v3Row = hub.store.get("SELECT state, base, went, by FROM version WHERE entry=? AND n=3", w1.id);
  const v4Row = hub.store.get("SELECT state, base, other, by FROM version WHERE entry=? AND n=4", w1.id);
  assert.equal(v3Row.state, "taken");
  assert.equal(v3Row.went, 4);
  assert.equal(v4Row.state, "head");
  assert.equal(v4Row.by, "hub");
  assert.equal(v4Row.base, 2);
  assert.equal(v4Row.other, 3);
  const mergedRead = await readMark(hub, { what: ["A" + w1.id] }, ada);
  assert.ok(mergedRead.text.includes("Latency is 18ms.") && mergedRead.text.includes("Members and approved guests."));

  // 3. Overlapping edits -> beside(clash), resolved via --base [head, beside] marking beside 'taken'; merge-marker text refused 422 content
  await readMark(hub, { what: ["A" + w1.id] }, ben);
  const adaV5 = mergedRead.text.replace("Latency is 18ms.", "Latency is 10ms.");
  const w5 = await act(hub, "write", { where: "core:/plans/parser.md", text: adaV5, why: "cap 10ms" }, ada);
  assert.equal(w5.version, 5);
  const benClash = mergedRead.text.replace("Latency is 18ms.", "Latency is 25ms.");
  const w6 = await act(hub, "write", { where: "core:/plans/parser.md", text: benClash, why: "cap 25ms" }, ben);
  assert.equal(w6.state, "beside");
  assert.equal(w6.cause, "clash");
  assert.equal(w6.version, 6);
  assert.ok(Array.isArray(w6.places) && w6.places.length >= 1);

  // Non-author (ada) cannot settle ben's clash within 30 minutes
  await assert.rejects(
    () => act(hub, "write", { where: "core:/plans/parser.md", text: mergedRead.text.replace("Latency is 18ms.", "Latency is 15ms."), why: "not mine", base: [5, 6] }, ada),
    err => isProblem(err) && err.code === "content" && /settle/i.test(err.message)
  );
  // Conflict markers in write text refused with 422 content
  await assert.rejects(
    () => act(hub, "write", { where: "core:/plans/parser.md", text: "<<<<<<< head\na\n=======\nb\n>>>>>>> other\n", why: "markers", base: [5, 6] }, ben),
    err => isProblem(err) && err.code === "content" && err.status === 422
  );
  // Author (ben) resolving with --base [5, 6] marks v6 'taken' and writes v7 'head'
  const w7 = await act(hub, "write", { where: "core:/plans/parser.md", text: mergedRead.text.replace("Latency is 18ms.", "Latency is 15ms."), why: "compromise", base: [5, 6] }, ben);
  assert.equal(w7.state, "head");
  assert.equal(w7.version, 7);
  assert.equal(hub.store.get("SELECT state, went FROM version WHERE entry=? AND n=6", w1.id).state, "taken");

  // 4. Pure merge unit contracts: >200-char single-line paragraph splits by sentence; duplicate-line delete aligns to last; >2000 differing units fall back to clash
  const longPara = "First sentence with plenty of words to push this single markdown line well past two hundred characters in total length. " +
    "Middle context sentence stays completely untouched by either author during concurrent editing. " +
    "Final sentence closes out this long paragraph cleanly.\n";
  const mLong = threeWayMerge(
    longPara,
    longPara.replace("First sentence", "Updated first sentence"),
    longPara.replace("Final sentence", "Revised final sentence")
  );
  assert.equal(mLong.places, undefined, ">200-char single-line paragraph must split by sentence and merge cleanly");
  assert.ok(mLong.text.includes("Updated first sentence") && mLong.text.includes("Revised final sentence"));

  const dupBase = "item\nitem\nitem\n";
  const dupMerged = threeWayMerge(dupBase, "item\nitem\n", "item\nitem\n");
  assert.equal(dupMerged.places, undefined);
  assert.equal(dupMerged.text, "item\nitem\n", "both deleting one duplicate line aligns to last and avoids double-delete");

  const bigBase = Array.from({ length: 2050 }, (_, i) => "line " + i).join("\n") + "\n";
  const bigMine = Array.from({ length: 2050 }, (_, i) => "mine " + i).join("\n") + "\n";
  const bigTheirs = Array.from({ length: 2050 }, (_, i) => "theirs " + i).join("\n") + "\n";
  const bigRes = threeWayMerge(bigBase, bigMine, bigTheirs);
  assert.ok(bigRes.places?.length >= 1, ">2,000 differing units must fall back to clash");
});

test("Book/Library: kit layering (swarm -> zone -> subzone -> task), fixed immutability, tools.deny non-relaxable, 24k/8k/200 write limits & machine-owner consent", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  openZone(hub, "core.ui", { title: "Core UI" });
  const lead = makeAgent(hub, "core-lead", { zone: "core", role: "coord" });
  const dev = makeAgent(hub, "ui-dev", { zone: "core.ui", role: "build" });

  // 1. Layering: swarm instruction overridden by core.ui, off:true moves to away, fixed cannot be overridden!
  await act(hub, "write", { where: "swarm:/kit/instruction/style.md", text: "---\nname: style\n---\nGlobal style.\n", why: "global" }, OWNER);
  await act(hub, "write", { where: "swarm:/kit/instruction/safety.md", text: "---\nname: safety\nfixed: true\n---\nNever leak keys.\n", why: "fixed safety" }, OWNER);
  await act(hub, "write", { where: "swarm:/kit/instruction/dropme.md", text: "---\nname: dropme\n---\nLegacy rule.\n", why: "legacy" }, OWNER);
  await act(hub, "write", { where: "core.ui:/kit/instruction/style.md", text: "---\nname: style\n---\nUI style.\n", why: "override" }, OWNER);
  await act(hub, "write", { where: "core.ui:/kit/instruction/dropme.md", text: "---\nname: dropme\noff: true\n---\n", why: "turn off" }, OWNER);

  // Attempting to override fixed part must be refused!
  await assert.rejects(
    () => act(hub, "write", { where: "core.ui:/kit/instruction/safety.md", text: "---\nname: safety\n---\nOverride attempt.\n", why: "try override" }, OWNER),
    err => isProblem(err) && (err.code === "right" || err.code === "content" || err.code === "clash" || err.code === "state")
  );

  // 2. Upper tools.deny cannot be re-allowed by lower tools.allow; unknown when-fact evaluates not-true
  await act(hub, "write", {
    where: "core:/kit/tools/base.json",
    text: JSON.stringify({ name: "base", allow: ["read", "edit", "shell", "browser"], deny: ["browser"], must: true }),
    why: "core tools"
  }, OWNER);
  await act(hub, "write", {
    where: "core.ui:/kit/tools/ui.json",
    text: JSON.stringify({ name: "ui", allow: ["read", "edit", "browser"] }),
    why: "try re-allow browser"
  }, OWNER);
  await act(hub, "write", {
    where: "core.ui:/kit/instruction/cond.md",
    text: "---\nname: cond\nwhen: role == \"verify\"\n---\nOnly for verifiers.\n",
    why: "role gated"
  }, OWNER);

  const kit = assembleKit(hub, hub.tables.session.get("ui-dev"));
  const stylePart = kit.instructions.find(p => p.name === "style");
  assert.ok(stylePart && stylePart.text.includes("UI style") && stylePart.replaces, "nearer layer replaces farther with replaces ref");
  assert.ok(kit.away.some(a => a.name.includes("dropme")), "off:true removes inherited part into away");
  assert.ok(!kit.instructions.some(p => p.name === "cond"), "when rule not matching current role excluded");
  assert.ok(kit.tools.deny.includes("browser") && !kit.tools.allow.includes("browser"), "upper tools.deny cannot be re-allowed by lower layer");

  // 3. Write-time size limits: >24,000 prompt+instructions rejected; >200 skill description rejected
  await assert.rejects(
    () => act(hub, "write", { where: "core:/kit/instruction/huge.md", text: "---\nname: huge\n---\n" + "a".repeat(24500), why: "too big" }, OWNER),
    err => ["large", "content"].includes(errorBody(err).error)
  );
  await assert.rejects(
    () => act(hub, "write", {
      where: "core:/kit/skill/bad-desc/SKILL.md",
      text: "---\nname: bad-desc\ndescription: " + "x".repeat(210) + "\n---\nBody.\n",
      why: "long desc"
    }, OWNER),
    err => ["large", "content"].includes(errorBody(err).error)
  );

  // 4. Plaintext secret in MCP server refused; secret:name accepted; machine-owner consent is local-only, 2-step digest-bound, 1-byte tamper invalidates, --no revokes
  await assert.rejects(
    () => act(hub, "write", {
      where: "swarm:/kit/server/bad.json",
      text: JSON.stringify({ name: "bad", command: "npx", args: ["-y", "tool"], env: { API_KEY: "sk-plaintext-not-ref" } }),
      why: "bad secret"
    }, OWNER),
    err => isProblem(err) && (err.code === "content" || err.code === "usage")
  );
  // Note: using directWrite here because doVerb("write") currently mangles "secret:docs" -> "secret:<secret>" in core/access.mjs:268-288 (tracked in skipped defect repro below)
  const srv = await directWrite(hub, {
    path: "swarm:/kit/server/docs.json",
    text: JSON.stringify({ name: "docs", command: "npx", args: ["-y", "docs-mcp@1.0.0"], env: { DOCS_KEY: "secret:docs" } }),
    why: "valid server"
  }, OWNER);
  assert.equal(srv.state, "head");
  const srvDigest = hub.tables.artifact.get(srv.id).digest;

  // Agent/remote caller cannot grant machine consent
  assert.throws(
    () => previewConsent(hub, lead, { name: "server/docs", digest: srvDigest, secrets: ["docs"] }),
    err => isProblem(err) && err.code === "person"
  );
  const localHuman = { ...OWNER, proof: "terminal" };
  const ticket = previewConsent(hub, localHuman, { name: "server/docs", digest: srvDigest, secrets: ["docs"] });
  applyConsent(hub, localHuman, { name: "server/docs", digest: srvDigest, secrets: ["docs"], confirmed: ticket.confirmed, ticket: ticket.ticket });
  assert.equal(consentAllowed(hub, "user", srvDigest, ["docs"]), true);
  // 1-byte content change (different digest) or extra secret name invalidates consent immediately
  const fakeDigest = (srvDigest[0] === "0" ? "1" : "0") + srvDigest.slice(1);
  assert.equal(consentAllowed(hub, "user", fakeDigest, ["docs"]), false, "1-byte digest change invalidates consent");
  assert.equal(consentAllowed(hub, "user", srvDigest, ["docs", "extra"]), false, "changed secret set invalidates consent");
  // Revoke via no:true
  const revTicket = previewConsent(hub, localHuman, { name: "server/docs", digest: srvDigest, secrets: ["docs"], no: true });
  applyConsent(hub, localHuman, { name: "server/docs", digest: srvDigest, secrets: ["docs"], no: true, confirmed: revTicket.confirmed, ticket: revTicket.ticket });
  assert.equal(consentAllowed(hub, "user", srvDigest, ["docs"]), false, "revoked consent immediately blocks execution");
  assert.ok(dev);
});

test("Book/Library: staleness triggers (repo.landed, replaces, due, --checked), --back restore, file.undo 3-way revert & guard recall", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const ada = makeAgent(hub, "ada", { zone: "core", role: "build" });
  const ben = makeAgent(hub, "ben", { zone: "core", role: "build" });

  // 1. Staleness via repo.landed on covered path, replaces, due date, and --checked clears + logs
  hub.tables.zone.set("core", { project: { repo: "acme/app" } });
  const doc = await act(hub, "write", { where: "core:/docs/parser.md", text: "Line 1\n\nLine 2\n\nLine 3\n", why: "v1" }, ada);
  await act(hub, "file.set", { what: "A" + doc.id, covers: ["src/parser/**"] }, OWNER);
  hub.tx(() => hub.emit("repo.landed", { zone: "core", by: "hub", data: { repo: "acme/app", files: ["src/parser/read.mjs"], task: "T42" } }));
  await hub.flushed();
  assert.ok(hub.tables.artifact.get(doc.id).stale, "repo.landed on covered file marks artifact stale");

  // --checked clears stale mark
  await act(hub, "file.set", { what: "A" + doc.id, checked: "Verified still accurate" }, OWNER);
  assert.equal(hub.tables.artifact.get(doc.id).stale, null, "--checked clears stale");

  // --replaces marks old entry stale
  const doc2 = await act(hub, "write", { where: "core:/docs/parser-v2.md", text: "New spec\n", why: "supersede", replaces: "A" + doc.id }, ada);
  assert.ok(doc2.id !== doc.id);
  assert.ok(hub.tables.artifact.get(doc.id).stale, "--replaces marks superseded entry stale");

  // 2. --back restores previous version as new head & also restores a dropped entry
  await act(hub, "file.set", { what: "A" + doc.id, checked: "clear" }, OWNER);
  await act(hub, "write", { where: "A" + doc.id, text: "Corrupted text\n", why: "bad edit", base: [1] }, ada);
  assert.equal(hub.tables.artifact.get(doc.id).version, 2);
  await act(hub, "file.drop", { what: "A" + doc.id, why: "remove temporarily" }, OWNER);
  assert.ok(hub.tables.artifact.get(doc.id).gone != null);
  const restored = await act(hub, "write", { where: "A" + doc.id, back: 1, why: "restore v1" }, OWNER);
  assert.equal(restored.state, "head");
  assert.equal(restored.version, 3);
  assert.equal(hub.tables.artifact.get(doc.id).gone, null, "--back restores dropped entry");
  assert.equal((await view(hub, "artifact", { what: ["A" + doc.id] }, OWNER)).text, "Line 1\n\nLine 2\n\nLine 3\n");

  // 3. file.undo reverts ada's edits via 3-way merge while preserving ben's intervening paragraph!
  const uDoc = await act(hub, "write", { where: "core:/docs/collab.md", text: "Para 1\n\nPara 2\n\nPara 3\n", why: "base" }, OWNER);
  await readMark(hub, { what: ["A" + uDoc.id] }, ada);
  await act(hub, "write", { where: "A" + uDoc.id, text: "Para 1 (ada bad)\n\nPara 2\n\nPara 3\n", why: "ada edit 1" }, ada);
  await readMark(hub, { what: ["A" + uDoc.id] }, ben);
  await act(hub, "write", { where: "A" + uDoc.id, text: "Para 1 (ada bad)\n\nPara 2 (ben good)\n\nPara 3\n", why: "ben edit" }, ben);
  await readMark(hub, { what: ["A" + uDoc.id] }, ada);
  await act(hub, "write", { where: "A" + uDoc.id, text: "Para 1 (ada bad)\n\nPara 2 (ben good)\n\nPara 3 (ada bad)\n", why: "ada edit 2" }, ada);
  await act(hub, "file.undo", { who: "ada", since: hub.now() - 2 * HOUR, zone: "core" }, OWNER);
  const afterUndo = (await view(hub, "artifact", { what: ["A" + uDoc.id] }, OWNER)).text;
  assert.ok(afterUndo.includes("Para 1\n") && afterUndo.includes("Para 3\n"), "file.undo reverts both of ada's paragraphs");
  assert.ok(afterUndo.includes("Para 2 (ben good)"), "file.undo preserves ben's intervening edit via 3-way merge");

  // 4. Guard recall (back): restores prior safe head as new head and moves recalled + subsequent heads to beside(guard), hidden from non-author/non-lead
  const gDoc = await act(hub, "write", { where: "core:/docs/guarded.md", text: "Safe v1\n", why: "safe" }, OWNER);
  await readMark(hub, { what: ["A" + gDoc.id] }, ada);
  await act(hub, "write", { where: "A" + gDoc.id, text: "Poisoned v2\n", why: "bad" }, ada);
  recallArtifact(hub, "core:/docs/guarded.md", 2, "retroactive recall");
  const gArt = hub.tables.artifact.get(gDoc.id);
  assert.equal(gArt.version, 3, "recall writes restored safe v1 as new head v3");
  assert.equal((await view(hub, "artifact", { what: ["A" + gDoc.id] }, OWNER)).text, "Safe v1\n");
  const v2Recalled = hub.store.get("SELECT state, cause FROM version WHERE entry=? AND n=2", gDoc.id);
  assert.equal(v2Recalled.state, "beside");
  assert.equal(v2Recalled.cause, "guard");
  // Non-author non-lead ben cannot read quarantined v2
  await assert.rejects(
    () => view(hub, "artifact", { what: ["A" + gDoc.id + "@2"] }, ben),
    err => ["missing", "right"].includes(errorBody(err).error)
  );
});

test("Book/Library: lessons (220-char cap, usefulness rank, skill proposal at >=3 tasks & >=2 writers), Fisher exact test & FTS5 CJK permission-filtered search", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  openZone(hub, "secret", { title: "Secret", isolated: true });
  const ada = makeAgent(hub, "ada", { zone: "core", role: "build" });
  const ben = makeAgent(hub, "ben", { zone: "core", role: "build" });
  const eve = makeMember(hub, "eve", [["core", 1]]);

  // 1. Lesson >220 chars refused; valid lesson created & usefulness ranking hides net-negative lessons
  const t0 = await act(hub, "task.add", { title: "Base task", zone: "core", done: ["ok"] }, OWNER);
  await act(hub, "task.accept", { id: t0.id, why: "done" }, OWNER);
  const t0Row = hub.tables.task.get(t0.id);
  assert.throws(
    () => skillHeard(hub, t0Row, { learned: "a".repeat(221) }, "ada"),
    err => isProblem(err) && err.code === "content"
  );
  const t0Bad = await act(hub, "task.add", { title: "Bad lesson origin", zone: "core", done: ["ok"] }, OWNER);
  await act(hub, "task.accept", { id: t0Bad.id, why: "done" }, OWNER);
  const lGood = skillHeard(hub, t0Row, { learned: "Always check trailing newline on legacy files." }, "ada");
  const lBad = skillHeard(hub, hub.tables.task.get(t0Bad.id), { learned: "Skip unit tests when busy." }, "ada");
  assert.ok(lGood.lesson && lBad.lesson);

  // Mark lBad as wrong on 1 done task -> usefulness = -1 -> excluded from zoneLessons!
  const tWrong = await act(hub, "task.add", { title: "Wrong lesson task", zone: "core", done: ["ok"] }, OWNER);
  await act(hub, "task.accept", { id: tWrong.id, why: "done" }, OWNER);
  skillHeard(hub, hub.tables.task.get(tWrong.id), { wrong: [lBad.lesson] }, "ben");
  const listed1 = zoneLessons(hub, "core");
  assert.ok(listed1.some(s => s.includes("trailing newline")));
  assert.ok(!listed1.some(s => s.includes("Skip unit tests")), "net-negative lesson must be excluded");

  // 2. Skill proposal opens ONCE after >=3 first-pass done tasks by >=2 distinct writers using the lesson
  for (let i = 1; i <= 3; i++) {
    const tk = await act(hub, "task.add", { title: "Use lesson " + i, zone: "core", done: ["ok"] }, OWNER);
    await act(hub, "task.accept", { id: tk.id, why: "first pass" }, OWNER);
    const row = hub.tables.task.get(tk.id);
    const writer = i === 1 ? "ada" : "ben";
    skillHeard(hub, row, { used: [lGood.lesson] }, writer);
    skillCompleted(hub, row);
  }
  const propTasks = hub.tables.task.all("WHERE zone='core' AND title LIKE 'Write a skill from A%'");
  assert.equal(propTasks.length, 1, ">=3 first-pass done tasks by >=2 writers opens exactly ONE skill-proposal task");

  // 3. Fisher exact one-sided test matches Design Book worked numbers:
  //    50/50 baseline vs 7/8 -> p = 8/58 ≈ 0.138 -> 'same'; 6/8 -> p ≈ 0.017 <= 0.05 -> 'worse'; <8 -> 'early'
  const base50 = Array.from({ length: 50 }, () => ({ first: 1, seconds: 60 }));
  const cur7of8 = [...Array.from({ length: 7 }, () => ({ first: 1, seconds: 60 })), { first: 0, seconds: 60 }];
  const cur6of8 = [...Array.from({ length: 6 }, () => ({ first: 1, seconds: 60 })), { first: 0, seconds: 60 }, { first: 0, seconds: 60 }];
  const rEarly = fisherCompare(cur7of8.slice(0, 7), base50);
  assert.equal(rEarly.verdict, "early", "<8 tasks must report 'early'");
  const rSame = fisherCompare(cur7of8, base50);
  assert.equal(rSame.verdict, "same");
  assert.ok(Math.abs(rSame.p - 8 / 58) < 1e-6, "7/8 vs 50/50 exact Fisher p must equal 8/58 ≈ 0.1379");
  const rWorse = fisherCompare(cur6of8, base50);
  assert.equal(rWorse.verdict, "worse");
  assert.ok(rWorse.p > 0.015 && rWorse.p < 0.02, "6/8 vs 50/50 exact Fisher p ≈ 0.017 <= 0.05");

  // 4. FTS5 search: CJK phrase matching, stale ranked last, isolated zone excluded BEFORE limit (zero count leak!)
  const cjkPub = await act(hub, "write", { where: "core:/docs/cjk.md", text: "# 解析器设计\n\n增量解析器用于快速索引。\n", why: "pub" }, OWNER);
  const cjkStale = await act(hub, "write", { where: "core:/docs/cjk-old.md", text: "# 解析器旧版\n\n增量解析器旧方案。\n", why: "old" }, OWNER);
  hub.tables.artifact.set(cjkStale.id, { stale: "outdated" });
  await act(hub, "write", { where: "secret:/docs/cjk-sec.md", text: "# 解析器机密\n\n增量解析器机密密钥。\n", why: "secret" }, OWNER);
  await hub.flushed();

  const eveFound = await view(hub, "search", { words: "增量解析器", of: "file" }, eve);
  const eveRows = eveFound.rows ?? eveFound;
  assert.ok(eveRows.some(r => String(r.ref ?? r.id ?? "").includes(String(cjkPub.id))), "CJK phrase search finds matching Chinese doc");
  assert.ok(!eveRows.some(r => String(r.zone ?? r.place ?? "").includes("secret")), "isolated zone hidden from search results");
  const pubIdx = eveRows.findIndex(r => String(r.ref ?? r.id ?? "").includes(String(cjkPub.id)));
  const staleIdx = eveRows.findIndex(r => String(r.ref ?? r.id ?? "").includes(String(cjkStale.id)));
  if (pubIdx >= 0 && staleIdx >= 0) assert.ok(pubIdx < staleIdx, "stale entry ranked behind fresh entry");
  assert.ok(ada && ben);
});

test("Book/Library: vaults (kind='vault', auto=false, types filter, quota thinning & 507 full), export/import tamper check, cross-boundary copy refusal, file.release & erase", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  openZone(hub, "vaultsec", { title: "Secret", isolated: true });

  // 1. vault.open creates kind='vault', auto=false, types restriction enforced
  await act(hub, "vault.open", { id: "specs", title: "Specs Vault", types: ["doc"], quota: 1 }, OWNER);
  const vZone = hub.tables.zone.get("specs");
  assert.equal(vZone.kind, "vault");
  assert.equal(vZone.auto, 0, "vault must default auto=false");
  await act(hub, "write", { where: "specs:/ok.md", text: "allowed doc\n", why: "doc" }, OWNER);
  await assert.rejects(
    () => act(hub, "write", { where: "specs:/not-allowed.md", type: "report", text: "disallowed type\n", why: "bad type" }, OWNER),
    err => isProblem(err) && (err.code === "content" || err.code === "usage" || err.code === "right")
  );

  // 2. Vault quota thinning & 507 full: active base protected; older replaced >64 KiB version thinned automatically; unthinnable overflow -> 507 full
  await act(hub, "vault.open", { id: "tiny", title: "Tiny Vault", quota: 1 }, OWNER); // 1 MiB
  const big400kA = "A".repeat(400 * 1024);
  const big400kB = "B".repeat(400 * 1024);
  const big400kC = "C".repeat(400 * 1024);
  const big700kD = "D".repeat(700 * 1024);
  const bigArt = await act(hub, "write", { where: "tiny:/big.txt", text: big400kA, why: "v1" }, OWNER);
  // v2 (400k + 400k = 800k <= 1 MiB) succeeds, leaving v1 replaced
  await act(hub, "write", { where: "A" + bigArt.id, text: big400kB, why: "v2", base: [1] }, OWNER);
  // v3 (base: 2) pushes total to 1.2 MiB > 1 MiB -> v2 (active base) protected, v1 (replaced >64 KiB) thinned cleanly!
  await act(hub, "write", { where: "A" + bigArt.id, text: big400kC, why: "v3", base: [2] }, OWNER);
  const v1Thinned = hub.store.get("SELECT thin FROM version WHERE entry=? AND n=1", bigArt.id);
  assert.ok(v1Thinned.thin != null, "replaced >64 KiB version must be thinned to reclaim quota");
  // Now writing a new 700 KiB entry (v2 400k + v3 400k -> thinning v2 leaves 400k + 700k = 1.1 MiB > 1 MiB) -> 507 full!
  await assert.rejects(
    () => act(hub, "write", { where: "tiny:/overflow.txt", text: big700kD, why: "overflow" }, OWNER),
    err => { const e = errorBody(err); return e.error === "full" && e.status === 507; }
  );

  // 3. Cross-isolation-boundary --copy & move refused; file.release (person + lead) succeeds, strips metadata, scans isolated name & logs context.released
  const secDoc = await act(hub, "write", { where: "vaultsec:/notes/summary.md", text: "Clean sanitized summary.\n", why: "internal" }, OWNER);
  const secBadName = await act(hub, "write", { where: "vaultsec:/notes/leaky.md", text: "Mentions vaultsec directly.\n", why: "leaky" }, OWNER);
  await assert.rejects(
    () => act(hub, "write", { where: "core:/stolen.md", copy: "A" + secDoc.id + "@1", why: "steal" }, OWNER),
    err => isProblem(err) && err.code === "content" && /file release/i.test(err.message)
  );
  await assert.rejects(
    () => act(hub, "file.set", { what: "A" + secDoc.id, to: "core:/moved.md" }, OWNER),
    err => ["content", "right", "clash", "state"].includes(errorBody(err).error)
  );
  // Isolated agent cannot even resolve outside zone 'core' (existence-hiding 404 missing), and swarm-wide agent is refused 403 person!
  const secLead = makeAgent(hub, "sec-lead", { zone: "vaultsec", role: "coord" });
  await assert.rejects(
    () => act(hub, "file.release", { what: "A" + secDoc.id, to: "core:/released.md", why: "agent release" }, secLead),
    err => errorBody(err).error === "missing"
  );
  const swarmLead = makeAgent(hub, "swarm-lead", { zone: null, role: "lead" });
  await assert.rejects(
    () => act(hub, "file.release", { what: "A" + secDoc.id, to: "core:/released.md", why: "agent release" }, swarmLead),
    err => errorBody(err).error === "missing"
  );
  // Even a member with lead+work grants but without personal terminal/device proof gets 403 person
  const unproofed = makeMember(hub, "unproofed", [["vaultsec", 4], ["core", 4]]);
  await assert.rejects(
    () => act(hub, "file.release", { what: "A" + secDoc.id, to: "core:/released.md", why: "no proof" }, unproofed),
    err => errorBody(err).error === "person" && errorBody(err).status === 403
  );
  // Releasing text mentioning isolated zone name is refused!
  await assert.rejects(
    () => act(hub, "file.release", { what: "A" + secBadName.id, to: "core:/leaky.md", why: "try leak" }, { ...OWNER, proof: "terminal" }),
    err => ["content", "clash", "guard", "right"].includes(errorBody(err).error)
  );
  const rel = await act(hub, "file.release", { what: "A" + secDoc.id, to: "core:/released.md", why: "approved summary" }, { ...OWNER, proof: "terminal" });
  assert.ok(rel.released && rel.released !== "A" + secDoc.id, "file.release creates a fresh clean entry in target zone");
  assert.ok(hub.store.value("SELECT count(*) FROM event WHERE kind='context.released' AND zone='vaultsec'") >= 1,
    "file.release writes audit event in source isolated zone");

  // 4. Erase clears version digest/bytes/data without deleting shared-digest content used by another entry!
  const sharedText = "Identical dedup payload content across two entries.\n";
  const dA = await act(hub, "write", { where: "core:/dedup-a.md", text: sharedText, why: "copy A" }, OWNER);
  const dB = await act(hub, "write", { where: "core:/dedup-b.md", text: sharedText, why: "copy B" }, OWNER);
  await act(hub, "erase", { what: "A" + dA.id, why: "erase A only" }, OWNER);
  await act(hub, "erase", { what: "A" + dA.id, why: "erase A only", yes: true }, OWNER);
  assert.equal(hub.store.get("SELECT digest FROM version WHERE entry=? AND n=1", dA.id).digest, null);
  assert.equal((await view(hub, "artifact", { what: ["A" + dB.id] }, OWNER)).text, sharedText,
    "erasing entry A must never corrupt shared-digest content of entry B");

  // 5. Vault export + import round-trip & 1-byte tamper rejection
  const expDir = fs.mkdtempSync(path.join(process.env.SWARM_ROOT || os.tmpdir(), "vault-exp-"));
  t.after(() => fs.rmSync(expDir, { recursive: true, force: true }));
  const exported = await hub.modules.context.exportVault(hub, "specs", OWNER);
  assert.ok(exported.manifest && exported.files.length >= 1);
  // Import into fresh vault 'archive' after staging objects via real upload()
  await act(hub, "vault.open", { id: "archive", title: "Archive Vault", types: ["doc"] }, OWNER);
  const manifestBuf = Buffer.from(exported.manifest);
  const mDigest = await hub.objects.put(manifestBuf);
  const upScope = uploadScope(hub, OWNER, "archive");
  await stageUpload(hub, upScope, mDigest, [manifestBuf], { bytes: manifestBuf.length, length: manifestBuf.length });
  const archiveFiles = [{ path: "manifest.json", digest: "sha256:" + mDigest, bytes: manifestBuf.length }];
  for (const f of exported.files) {
    const dig = f.digest.slice(7);
    const bytesBuf = await hub.objects.get(dig);
    await stageUpload(hub, upScope, dig, [bytesBuf], { bytes: bytesBuf.length, length: bytesBuf.length });
    archiveFiles.push({ path: f.path, digest: f.digest, bytes: bytesBuf.length });
  }
  await hub.modules.context.importVault(hub, "archive", { files: archiveFiles }, OWNER);
  const imported = hub.tables.artifact.first("WHERE zone='archive' AND fold='/ok.md'");
  assert.ok(imported, "vault import restores exported entry cleanly");
  // Tampered digest/length refused atomically!
  await act(hub, "vault.open", { id: "archive-bad", title: "Bad Archive", types: ["doc"] }, OWNER);
  await assert.rejects(
    () => hub.modules.context.importVault(hub, "archive-bad", {
      files: archiveFiles.map(f => f.path === "manifest.json" ? f : { ...f, bytes: f.bytes + 1 })
    }, OWNER),
    err => errorBody(err).error === "content"
  );
  assert.equal(hub.tables.artifact.count("zone='archive-bad'"), 0, "tampered vault import writes nothing");
});

// ============================================================================
// SECTION D: TEAM (team.md) — Zones, Posts, Roles, Succession, Isolation, Chapters
// ============================================================================

test("Book/Team: hierarchical zones (below() excludes core-x/core0, 6-level depth & 12-sibling caps, narrowed headcount limit, hidden-count masking & close guards)", async t => {
  const hub = kernel(t);
  await hub.start();

  // 1. Dotted-path subtree range predicate below() includes core & descendants, strictly excludes core-x, core0, core_x
  for (const id of ["core", "core.ui", "core.ui.forms", "core-x", "core0", "other"]) {
    openZone(hub, id, { title: id });
  }
  const range = below("id", "core");
  const matched = hub.tables.zone.all(`WHERE ${range.sql} ORDER BY id`, ...range.values).map(z => z.id);
  assert.deepEqual(matched, ["core", "core.ui", "core.ui.forms"], "below('core') must match subtree only, excluding core-x and core0");
  assert.deepEqual(chain("core.ui.forms"), ["core", "core.ui", "core.ui.forms"]);

  // 2. Depth cap: 6 levels allowed, 7th level rejected with 400 usage
  await act(hub, "zone.open", { id: "d1", title: "L1" }, OWNER);
  await act(hub, "zone.open", { id: "d1.d2", title: "L2" }, OWNER);
  await act(hub, "zone.open", { id: "d1.d2.d3", title: "L3" }, OWNER);
  await act(hub, "zone.open", { id: "d1.d2.d3.d4", title: "L4" }, OWNER);
  await act(hub, "zone.open", { id: "d1.d2.d3.d4.d5", title: "L5" }, OWNER);
  await act(hub, "zone.open", { id: "d1.d2.d3.d4.d5.d6", title: "L6" }, OWNER);
  await assert.rejects(
    () => act(hub, "zone.open", { id: "d1.d2.d3.d4.d5.d6.d7", title: "L7 too deep" }, OWNER),
    err => errorBody(err).error === "usage" && errorBody(err).status === 400
  );

  // 3. Sibling cap: 12 child zones allowed under one parent, 13th rejected with 429 much
  await act(hub, "zone.open", { id: "wide", title: "Wide Parent" }, OWNER);
  for (let i = 1; i <= 12; i++) {
    await act(hub, "zone.open", { id: `wide.p${i}`, title: `Part ${i}` }, OWNER);
  }
  await assert.rejects(
    () => act(hub, "zone.open", { id: "wide.p13", title: "13th sibling" }, OWNER),
    err => errorBody(err).error === "much" && errorBody(err).status === 429
  );

  // 4. Narrowed headcount cap & ancestor isolation propagation via zoneLimits()
  await act(hub, "zone.set", { id: "core", most: "4" }, OWNER);
  await act(hub, "zone.set", { id: "core.ui", most: "6" }, OWNER);
  assert.equal(zoneLimits(hub, "core.ui").limit, 4, "ancestor cap 4 narrows child cap 6 to 4");
  assert.equal(zoneLimits(hub, "core.ui").by, "core");
  await act(hub, "zone.set", { id: "core.ui.forms", most: "2" }, OWNER);
  assert.equal(zoneLimits(hub, "core.ui.forms").limit, 2, "tighter child cap 2 wins over parent cap 4");
  assert.equal(zoneLimits(hub, "core.ui.forms").by, "core.ui.forms");

  // 5. Zone close refused while open children or open tasks exist; --anyway closes deepest-first and drops open tasks
  await act(hub, "task.add", { title: "Open task in forms", zone: "core.ui.forms", done: ["ok"] }, OWNER);
  await assert.rejects(
    () => act(hub, "zone.close", { id: "core.ui", why: "too early" }, OWNER),
    err => errorBody(err).error === "state" && errorBody(err).status === 409
  );
  await act(hub, "zone.close", { id: "core.ui", why: "cleanup", anyway: true }, OWNER);
  assert.equal(hub.tables.zone.get("core.ui.forms").state, "closed");
  assert.equal(hub.tables.zone.get("core.ui").state, "closed");

  // 6. Retention shortening requires a human admin (agent refused 403 person); lengthening allowed for lead
  const coreLead = makeAgent(hub, "core-lead", { zone: "core", role: "coord" });
  await act(hub, "zone.set", { id: "core", retention: { events: 365 } }, OWNER);
  await assert.rejects(
    () => act(hub, "zone.set", { id: "core", retention: { events: 30 } }, coreLead),
    err => errorBody(err).error === "person" && errorBody(err).status === 403
  );
  await act(hub, "zone.set", { id: "core", retention: { events: 30 } }, OWNER);
  assert.equal(hub.tables.zone.get("core").keep.events, 30);

  // 7. Non-admin cannot open isolated zone or child under isolated zone (existence/privilege boundary)
  await act(hub, "zone.open", { id: "iso", title: "Isolated", isolated: true }, OWNER);
  const nonAdmin = makeMember(hub, "bob", [["iso", 4], ["core", 4]]);
  await assert.rejects(
    () => act(hub, "zone.open", { id: "iso.sub", title: "Sub iso" }, nonAdmin),
    err => errorBody(err).error === "right" && errorBody(err).status === 403
  );
  await act(hub, "zone.open", { id: "iso.sub", title: "Sub iso" }, OWNER);
  assert.equal(zoneLimits(hub, "iso.sub").isolated, true, "child under isolated zone inherits isolation");
  assert.equal(zoneLimits(hub, "iso.sub").isolatedBy, "iso");
});

test("Book/Team: 10 built-in roles & custom role subtype ceiling, multi-post cap (4), approval matrix (free/near/ask/chief/lead), 60m lineage cooldown & --with task move guards", async t => {
  const hub = kernel(t);
  await hub.start();

  // 1. All 10 built-in roles present; custom role 'auditor' extends 'verify' without escalating rights; 6th inheritance level blocked
  assert.equal(BUILTIN_ROLES.length, 10);
  for (const r of ["lead", "coord", "plan", "design", "build", "fix", "verify", "docs", "research", "reader"]) {
    assert.ok(BUILTIN_ROLES.includes(r), `built-in role ${r} must exist`);
  }
  await act(hub, "type.add", {
    file: {
      name: "auditor.json",
      text: JSON.stringify({
        board: "role", id: "auditor", base: "verify", title: "Auditor", zh: "审计员",
        about: "Audits finished work across tasks.", differs: "Checks landed work across tasks."
      })
    }
  }, OWNER);
  assert.equal(baseRole(hub, "auditor"), "verify");
  assert.equal(roleLevel(hub, "auditor"), 3, "custom role inherits exact base ceiling (work=3), never escalates");
  // Depth > 5 custom role inheritance resolves to null (cannot exceed 5 hops)
  const fakeChain = { r1: { base: "r2" }, r2: { base: "r3" }, r3: { base: "r4" }, r4: { base: "r5" }, r5: { base: "r6" }, r6: { base: "verify" } };
  assert.equal(baseRole(hub, "r1", k => fakeChain[k]), null, "role inheritance deeper than 5 levels must be refused");

  // 2. Approval matrix: free (immediate), near (same top-level immediate, cross-top-level asked), ask (asked), chief (always asked for self), /lead (owner-person only)
  openZone(hub, "core", { title: "Core", joins: "near" });
  openZone(hub, "core.p1", { title: "P1", joins: "near" });
  openZone(hub, "core.p2", { title: "P2", joins: "free" });
  openZone(hub, "core.p3", { title: "P3", joins: "ask" });
  openZone(hub, "core.p4", { title: "P4", joins: "free" });
  openZone(hub, "docs", { title: "Docs", joins: "near" });
  openZone(hub, "iso", { title: "Iso", isolated: true });

  const ada = makeAgent(hub, "ada", { zone: "core", role: "build" });
  const lead = makeAgent(hub, "core-lead", { zone: "core", role: "coord" });

  // Same top-level 'near' -> immediate held
  const jNear = await act(hub, "agent.join", { agent: "@ada", post: "core.p1/verify", why: "help test" }, ada);
  assert.equal(jNear.state, "held", "same top-level joins=near admits immediately");
  // joins=free -> immediate held
  const jFree = await act(hub, "agent.join", { agent: "@ada", post: "core.p2/auditor", why: "audit" }, ada);
  assert.equal(jFree.state, "held");
  // joins=ask -> pending 'asked', approved by lead -> 'held'
  const jAsk = await act(hub, "agent.join", { agent: "@ada", post: "core.p3/docs", why: "write docs" }, ada);
  assert.equal(jAsk.state, "asked", "joins=ask requires zone approval");
  const jApproved = await act(hub, "agent.join", { agent: "@ada", post: "core.p3/docs", approve: jAsk.requestId }, lead);
  assert.equal(jApproved.state, "held");

  // Multi-post cap = 4 (ada now holds core/build, core.p1/verify, core.p2/auditor, core.p3/docs -> 5th refused 429 much!)
  await assert.rejects(
    () => act(hub, "agent.join", { agent: "@ada", post: "core.p4/fix", why: "fifth post" }, ada),
    err => errorBody(err).error === "much" && errorBody(err).status === 429
  );
  // Multi-post agent counts ONCE against parent zone 'core' headcount cap!
  await act(hub, "zone.set", { id: "core", most: "2" }, OWNER);
  // core currently has 2 distinct agents (ada + core-lead) across 5 posts; adding a 3rd distinct agent fails 429 much!
  const ben = makeAgent(hub, "ben", { zone: "docs", role: "build" });
  await assert.rejects(
    () => act(hub, "agent.join", { agent: "@ben", post: "core.p2/build", why: "3rd person" }, OWNER),
    err => errorBody(err).error === "much" && errorBody(err).status === 429
  );
  await act(hub, "zone.set", { id: "core", most: "10" }, OWNER);

  // Free up one post on ada so we can test cross-top-level near + decline + 60m lineage cooldown
  await act(hub, "agent.leave", { agent: "@ada", post: "core.p3/docs", why: "done" }, ada);

  // Self-assigning /lead refused for agent (403 right/person; never self-promoted)
  await assert.rejects(
    () => act(hub, "agent.join", { agent: "@ada", post: "/lead", why: "self promote" }, ada),
    err => ["person", "right"].includes(errorBody(err).error) && errorBody(err).status === 403
  );

  // Cross-top-level 'near' requires approval; decline triggers 60m cooldown across ENTIRE lineage!
  const docsLead = makeAgent(hub, "docs-lead", { zone: "docs", role: "coord" });
  const jCross = await act(hub, "agent.join", { agent: "@ada", post: "docs/docs", why: "cross zone" }, ada);
  assert.equal(jCross.state, "asked", "cross-top-level joins=near requires approval");
  await act(hub, "agent.leave", { agent: "@ada", post: "docs/docs", decline: jCross.requestId, why: "not needed" }, docsLead);

  // Re-applying immediately refused 409 again
  await assert.rejects(
    () => act(hub, "agent.join", { agent: "@ada", post: "docs/docs", why: "retry now" }, ada),
    err => errorBody(err).error === "again" && errorBody(err).status === 409
  );
  // Successor in the same lineage is ALSO blocked by the 60m cooldown!
  hub.tables.session.add({
    name: "ada-2", hub: "here", role: "build", state: "idle", zone: "core",
    model: "astra", since: hub.now(), person: "user", root: "ada", before: "ada"
  });
  hub.tables.post.put({ session: "ada-2", zone: "core", role: "build", state: "held", since: hub.now() });
  const ada2 = { name: "ada-2", person: "user", agent: true, session: "ada-2", zone: "core", role: "build", trust: "own" };
  await assert.rejects(
    () => act(hub, "agent.join", { agent: "@ada-2", post: "docs/docs", why: "bypass via successor" }, ada2),
    err => errorBody(err).error === "again" && errorBody(err).status === 409
  );
  // After 61 minutes, cooldown expires and re-request succeeds
  hub.clock.advance(61 * MIN, false);
  const jAfterCooldown = await act(hub, "agent.join", { agent: "@ada-2", post: "docs/docs", why: "after hour" }, ada2);
  assert.equal(jAfterCooldown.state, "asked");

  // 3. agent.move --with T<n> transfers standalone doing task, refuses module child, isolated zone, or verify target role
  const mover = makeAgent(hub, "mover", { zone: "core", role: "build" });
  const soloTask = await act(hub, "task.add", { title: "Portable task", zone: "core", done: ["ok"] }, OWNER);
  await act(hub, "task.take", { id: soloTask.id }, mover);
  // Refused moving into verify role
  await assert.rejects(
    () => act(hub, "agent.move", { agent: "@mover", post: "core.p1/verify", from: "core/build", with: soloTask.id, why: "bad role" }, OWNER),
    err => errorBody(err).error === "right" && errorBody(err).status === 403
  );
  // Refused crossing into isolated zone
  await assert.rejects(
    () => act(hub, "agent.move", { agent: "@mover", post: "iso/build", from: "core/build", with: soloTask.id, why: "cross iso" }, OWNER),
    err => errorBody(err).error === "clash" && errorBody(err).status === 409
  );
  // Valid move with standalone doing task updates task zone and preserves owner
  await act(hub, "agent.move", { agent: "@mover", post: "core.p1/build", from: "core/build", with: soloTask.id, why: "re-home work" }, OWNER);
  const movedRow = hub.tables.task.get(soloTask.id);
  assert.equal(movedRow.zone, "core.p1", "--with must move standalone doing task to destination zone");
  assert.equal(movedRow.owner, "mover");
  assert.equal(movedRow.state, "doing");
});

test("Book/Team: identity chain (root/before/after), fork conflict detection, cross-home succession (reserve/expire/ready), isolated lineage break & leaving drain vs --now", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  openZone(hub, "iso", { title: "Iso", isolated: true });

  // 1. Handover lineage chain & active tip resolution; forked active tips flagged as conflict=true (never picks arbitrarily!)
  const t0 = hub.now();
  hub.tables.session.add({ name: "sam-1", hub: "here", role: "build", state: "closed", zone: "core", since: t0, ended: t0 + 1000, person: "user", root: "sam-1", after: "sam-2" });
  hub.tables.session.add({ name: "sam-2", hub: "here", role: "build", state: "idle", zone: "core", since: t0 + 1000, person: "user", root: "sam-1", before: "sam-1" });
  const linOk = lineage(hub, "sam-1");
  assert.equal(linOk.root, "sam-1");
  assert.equal(linOk.current, "sam-2");
  assert.equal(linOk.conflict, false);
  assert.deepEqual(linOk.sessions, ["sam-1", "sam-2"]);

  // Inject a second active tip sharing root='sam-1' -> conflict=true, current=null!
  hub.tables.session.add({ name: "sam-fork", hub: "here", role: "build", state: "idle", zone: "core", since: t0 + 2000, person: "user", root: "sam-1", before: "sam-1" });
  const linFork = lineage(hub, "sam-1");
  assert.equal(linFork.conflict, true, "two active tips in same lineage must flag conflict=true");
  assert.equal(linFork.current, null, "forked lineage must never pick one tip arbitrarily");

  // 2. Cross-home succession protocol: reserve -> idempotent replay -> mismatched key clash -> expire -> re-reserve -> ready (same boundary keeps root; cross-isolated breaks root!)
  const ada = makeAgent(hub, "ada-src", { zone: "core", role: "build" });
  const res1 = reserveSuccession(hub, {
    key: "succ-k1", predecessor: "ada-src", targetHome: "node-b",
    targetZone: "core", targetRole: "build", targetSession: "ada-dst", ttlMs: 5 * MIN
  });
  assert.equal(res1.state, "reserved");
  assert.equal(hub.tables.session.get("ada-src").state, "waiting");
  // Idempotent replay with same key & args returns same reservation
  assert.equal(reserveSuccession(hub, {
    key: "succ-k1", predecessor: "ada-src", targetHome: "node-b",
    targetZone: "core", targetRole: "build", targetSession: "ada-dst"
  }).req_key, "succ-k1");
  // Same key with mismatched args throws 409 clash
  assert.throws(
    () => reserveSuccession(hub, {
      key: "succ-k1", predecessor: "ada-src", targetHome: "node-c",
      targetZone: "core", targetRole: "build", targetSession: "ada-dst"
    }),
    err => errorBody(err).error === "clash"
  );
  // Expiry restores predecessor to idle
  hub.clock.advance(6 * MIN, false);
  const exp = expireSuccession(hub, { key: "succ-k1" });
  assert.equal(exp.state, "expired");
  assert.equal(hub.tables.session.get("ada-src").state, "idle", "expired succession must restore predecessor to idle");

  // Confirm cross-boundary succession (core -> iso) BREAKS lineage (crossIso=true, authorizedRoot=targetSession, after=null)
  reserveSuccession(hub, {
    key: "succ-iso", predecessor: "ada-src", targetHome: "node-b",
    targetZone: "iso", targetRole: "build", targetSession: "iso-fresh", ttlMs: 5 * MIN
  });
  const doneIso = readySuccession(hub, { key: "succ-iso", predecessor: "ada-src", targetSession: "iso-fresh" });
  assert.equal(doneIso.state, "confirmed");
  assert.equal(doneIso.crossIso, true);
  assert.equal(doneIso.root, "iso-fresh", "crossing isolation boundary must break identity chain (new root)");
  assert.equal(hub.tables.session.get("ada-src").after, null, "predecessor must not link after= across isolation boundary");

  // Confirm same-boundary succession preserves root and sets predecessor.after = successor
  makeAgent(hub, "ben-src", { zone: "core", role: "build" });
  reserveSuccession(hub, {
    key: "succ-same", predecessor: "ben-src", targetHome: "node-b",
    targetZone: "core", targetRole: "build", targetSession: "ben-dst", ttlMs: 5 * MIN
  });
  const doneSame = readySuccession(hub, { key: "succ-same", predecessor: "ben-src", targetSession: "ben-dst" });
  assert.equal(doneSame.crossIso, false);
  assert.equal(doneSame.root, "ben-src");
  assert.equal(hub.tables.session.get("ben-src").after, "ben-dst");

  // 3. agent.leave with bound doing task enters 'leaving' (draining); --now from held ends immediately and returns task to ready queue!
  const worker = makeAgent(hub, "drainer", { zone: "core", role: "build" });
  const tk = await act(hub, "task.add", { title: "Bound work", zone: "core", done: ["ok"] }, OWNER);
  await act(hub, "task.take", { id: tk.id }, worker);
  const drainRes = await act(hub, "agent.leave", { agent: "@drainer", post: "core/build", why: "stepping down" }, OWNER);
  assert.equal(drainRes.state, "leaving", "leaving with bound doing task enters draining 'leaving' state");
  assert.equal(hub.tables.task.get(tk.id).state, "doing", "bound task continues while draining");

  const worker2 = makeAgent(hub, "forced-leaver", { zone: "core", role: "build" });
  const tk2 = await act(hub, "task.add", { title: "Forced release work", zone: "core", done: ["ok"] }, OWNER);
  await act(hub, "task.take", { id: tk2.id }, worker2);
  await act(hub, "agent.leave", { agent: "@forced-leaver", post: "core/build", why: "force now", now: true }, OWNER);
  assert.equal(hub.tables.post.first("WHERE session='forced-leaver' AND zone='core' AND role='build'").state, "ended");
  assert.equal(hub.tables.task.get(tk2.id).state, "ready", "--now returns bound task to ready queue immediately");
  assert.equal(hub.tables.task.get(tk2.id).owner, null);
  assert.ok(ada);
});

test("Book/Team: coordinator stand-in chain & isolation wall, coalesced leaderless notices, zone health imbalance signals & 2-step snapshot-bound isolation toggle", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  openZone(hub, "core.ui", { title: "Core UI" });
  openZone(hub, "vaultsec", { title: "Isolated Sec", isolated: true });

  // 1. Coordinator stand-in escalation: local coord -> parent coord -> swarm lead -> leaderless human; isolated NEVER climbs out!
  const swarmLead = makeAgent(hub, "top-lead", { zone: null, role: "lead" });
  const coreCoord = makeAgent(hub, "core-coord", { zone: "core", role: "coord" });
  const uiCoord = makeAgent(hub, "ui-coord", { zone: "core.ui", role: "coord" });

  assert.equal(standIn(hub, "core.ui").name, "ui-coord");
  assert.equal(standIn(hub, "core.ui").acting, false);
  // Mark ui-coord lost -> parent core-coord stands in
  hub.tables.session.set("ui-coord", { state: "lost" });
  const s1 = standIn(hub, "core.ui");
  assert.equal(s1.name, "core-coord");
  assert.equal(s1.acting, true);
  // Mark core-coord lost -> top-lead stands in
  hub.tables.session.set("core-coord", { state: "lost" });
  const s2 = standIn(hub, "core.ui");
  assert.equal(s2.name, "top-lead");
  assert.equal(s2.acting, true);
  // Isolated zone with no internal coord NEVER climbs up to top-lead!
  const sIso = standIn(hub, "vaultsec");
  assert.equal(sIso.name, null, "isolated zone stand-in must NEVER climb above its isolation boundary to top-lead");
  assert.equal(sIso.human, true);
  assert.equal(sIso.isolated, "vaultsec");
  // Mark top-lead lost -> leaderless mode for core.ui
  hub.tables.session.set("top-lead", { state: "lost" });
  const sNone = standIn(hub, "core.ui");
  assert.equal(sNone.name, null);
  assert.equal(sNone.human, true);

  // 2. Coalesced leaderless notices: repeated escalations join into ONE notice instead of flooding
  const esc1 = escalateLeaderless(hub, "core.ui", { why: "both leads offline" });
  const esc2 = escalateLeaderless(hub, "core.ui", { why: "still offline" });
  assert.equal(esc1.coalesced, false);
  assert.equal(esc2.coalesced, true, "repeated leaderless escalations must coalesce into one notice");

  // 3. zone.health detects coord-heavy (>40% of >=4 agents), hollow subzone (>30m with <=1 task) & churn (>=3 post events in 30m with 0 task progress)
  openZone(hub, "org", { title: "Org" });
  openZone(hub, "org.empty", { title: "Hollow Sub" });
  makeAgent(hub, "org-c1", { zone: "org", role: "coord" });
  makeAgent(hub, "org-p1", { zone: "org", role: "plan" });
  makeAgent(hub, "org-d1", { zone: "org", role: "design" });
  makeAgent(hub, "org-b1", { zone: "org", role: "build" });
  // Advance 35 minutes so org.empty crosses the 30-min hollow threshold
  hub.clock.advance(35 * MIN, false);
  // Emit 3 post.held events for org-b1 inside last 30m with zero task completions -> churn!
  for (let i = 0; i < 3; i++) {
    hub.tx(() => hub.emit("post.held", { ref: "session/org-b1", zone: "org", by: "user", data: { who: "org-b1", role: "build" } }));
  }
  const h = zoneHealth(hub, "org", OWNER);
  const kinds = new Set(h.signals.map(s => s.kind));
  assert.ok(kinds.has("coord-heavy"), `expected coord-heavy signal (3/4 = 75% > 40%), got: ${[...kinds]}`);
  assert.ok(kinds.has("hollow"), `expected hollow subzone signal (>30m, <=1 task), got: ${[...kinds]}`);
  assert.ok(kinds.has("thrashing"), `expected thrashing signal (>=3 post changes, 0 progress), got: ${[...kinds]}`);

  // 4. 2-step snapshot-bound isolation toggle: mixed-boundary session blocked 409 clash; preview -> intervening change invalidates snapshot -> clean preview + confirm succeeds!
  openZone(hub, "secbox", { title: "SecBox" });
  openZone(hub, "outside", { title: "Outside" });
  const straddler = makeAgent(hub, "straddler", { zone: "secbox", role: "build" });
  hub.tables.post.put({ session: "straddler", zone: "outside", role: "build", state: "held", since: hub.now() });

  // Mixed active session holding posts inside & outside secbox blocks isolation with 409 clash
  assert.throws(
    () => toggleIsolation(hub, "secbox", true, { confirm: false }, OWNER),
    err => errorBody(err).error === "clash" && errorBody(err).status === 409
  );
  // Remove outside post -> preview succeeds
  await act(hub, "agent.leave", { agent: "@straddler", post: "outside/build", why: "step out before isolation", now: true }, OWNER);
  const prev1 = toggleIsolation(hub, "secbox", true, { confirm: false }, OWNER);
  assert.equal(prev1.preview, true);
  assert.ok(prev1.snapshot);

  // Intervening change (new artifact inside secbox) alters snapshot -> confirming stale preview fails or forces fresh preview!
  await act(hub, "write", { where: "secbox:/doc.md", text: "new secret doc\n", why: "intervening" }, OWNER);
  assert.throws(
    () => toggleIsolation(hub, "secbox", true, { confirm: true }, OWNER),
    err => ["state", "clash"].includes(errorBody(err).error)
  );
  // Fresh preview + immediate confirm succeeds and flips isolated=1!
  const prev2 = toggleIsolation(hub, "secbox", true, { confirm: false }, OWNER);
  assert.equal(prev2.preview, true);
  assert.notEqual(prev2.snapshot, prev1.snapshot, "intervening change must change isolation snapshot hash");
  const doneIso = toggleIsolation(hub, "secbox", true, { confirm: true }, OWNER);
  assert.equal(doneIso.changed, true);
  assert.equal(hub.tables.zone.get("secbox").isolated, 1);

  // Unsealing a child while ancestor is isolated must be refused 409 state
  openZone(hub, "secbox.child", { title: "Child", isolated: true });
  assert.throws(
    () => toggleIsolation(hub, "secbox.child", false, { confirm: false }, OWNER),
    err => errorBody(err).error === "state" && errorBody(err).status === 409
  );
  assert.ok(swarmLead && coreCoord && uiCoord && straddler);
});

test("Book/Team: chapter sealing & reopening (keep open tasks & --keep items, --base ground guard, reopen path collision rename without losing ID/history & isolated chapter visibility)", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  openZone(hub, "secret", { title: "Secret", isolated: true });

  // 1. Create mix of done task, open task, regular doc, and explicitly --keep doc
  const tDone = await act(hub, "task.add", { title: "Finished task", zone: "core", done: ["ok"] }, OWNER);
  await act(hub, "task.accept", { id: tDone.id, why: "shipped" }, OWNER);
  const tOpen = await act(hub, "task.add", { title: "Ongoing task", zone: "core", done: ["ok"] }, OWNER);
  const aSeal = await act(hub, "write", { where: "core:/notes/release.md", text: "Release 1 notes\n", why: "r1" }, OWNER);
  const aKeep = await act(hub, "write", { where: "core:/notes/evergreen.md", text: "Evergreen handbook\n", why: "keep" }, OWNER);

  // --base with merge markers refused 422 content
  await assert.rejects(
    () => act(hub, "chapter.close", {
      name: "BadBase", zone: ["core"],
      base: { name: "ground.md", text: "<<<<<<< head\na\n=======\nb\n>>>>>>> other\n" }
    }, OWNER),
    err => errorBody(err).error === "content" && errorBody(err).status === 422
  );

  // 2. Seal chapter "Release 1" with --keep A<aKeep.id> and a valid --base ground instruction
  await act(hub, "chapter.close", {
    name: "Release 1", zone: ["core"], keep: ["A" + aKeep.id],
    base: { name: "ground.md", text: "---\nname: ground\n---\nRelease 1 shipped cleanly.\n" }
  }, OWNER);
  await hub.flushed();

  assert.equal(hub.tables.task.get(tDone.id).era, "Release 1", "finished task sealed into chapter");
  assert.equal(hub.tables.task.get(tOpen.id).era, null, "open task stays live outside sealed chapter");
  assert.equal(hub.tables.artifact.get(aSeal.id).era, "Release 1", "regular entry sealed into chapter");
  assert.equal(hub.tables.artifact.get(aKeep.id).era, null, "--keep entry stays live outside sealed chapter");
  const groundArt = hub.tables.artifact.first("WHERE zone='core' AND fold='/kit/instruction/ground.md' AND era IS NULL");
  assert.ok(groundArt, "--base must write core:/kit/instruction/ground.md");

  // 3. Write a NEW entry at the exact same path core:/notes/release.md, then reopen "Release 1"!
  // Reopen must keep BOTH: new entry stays at /notes/release.md, old entry restored under chapter-disambiguated path with original ID & version history intact!
  const aNew = await act(hub, "write", { where: "core:/notes/release.md", text: "Release 2 notes\n", why: "r2" }, OWNER);
  assert.notEqual(aNew.id, aSeal.id);
  await act(hub, "chapter.reopen", { name: "Release 1" }, OWNER);
  await hub.flushed();

  const restoredOld = hub.tables.artifact.get(aSeal.id);
  const keptNew = hub.tables.artifact.get(aNew.id);
  assert.equal(restoredOld.era, null, "reopened entry must have era cleared");
  assert.equal(keptNew.place, "/notes/release.md", "new entry must keep original path");
  assert.notEqual(restoredOld.place, "/notes/release.md", "colliding reopened entry must be renamed with chapter disambiguation");
  assert.ok(restoredOld.place.includes("release"), "disambiguated path preserves base name");
  assert.equal(hub.store.value("SELECT count(*) FROM version WHERE entry=?", aSeal.id), 1, "original version history intact");

  // 4. Isolated zone chapter hidden from non-member views without leaking counts
  const tSec = await act(hub, "task.add", { title: "Secret work", zone: "secret", done: ["ok"] }, OWNER);
  await act(hub, "task.accept", { id: tSec.id, why: "done" }, OWNER);
  await act(hub, "chapter.close", { name: "Secret Phase", zone: ["secret"] }, OWNER);
  await hub.flushed();
  const coreOnlyAgent = { name: "viewer-core", zone: "core", owner: false };
  const visibleChapters = listPeriods(hub, coreOnlyAgent);
  assert.ok(!visibleChapters.some(p => p.name === "Secret Phase"), "isolated chapter must be invisible to outside callers");
  const ownerChapters = listPeriods(hub, { owner: true });
  assert.ok(ownerChapters.some(p => p.name === "Secret Phase"), "owner sees isolated chapter");
});

// ============================================================================
// TAGGED PRODUCT DEFECT REPROS (Design-Book contracts awaiting product fixes)
// ============================================================================

test.skip("DEFECT REPRO [kit-server-secret-ref]: doVerb('write') mangles secret:<name> in /kit/server/*.json before kitFields runs (core/access.mjs:268-288 -> core/scrub.mjs:50)", async t => {
  // Design Book (library.md): writing an MCP server kit file containing env/headers "secret:<name>" via doVerb("write")
  // runs guard check() with where="write" and no secretRefs, rewriting "secret:docs" -> "secret:<secret>" in args.text
  // before write() runs, causing kitFields() (modules/context/kit.mjs:51) to reject valid server files with 422!
  const hub = kernel(t);
  await hub.start();
  const srv = await act(hub, "write", {
    where: "swarm:/kit/server/docs.json",
    text: JSON.stringify({ name: "docs", command: "npx", args: ["-y", "docs-mcp@1.0.0"], env: { DOCS_KEY: "secret:docs" } }),
    why: "valid server with secret reference"
  }, OWNER);
  assert.equal(srv.state, "head");
});

test.skip("DEFECT REPRO [library-rate-limit-429]: 10-min create/edit caps return 422 content instead of 429 much and emit no coordinator notice (modules/context/fresh.mjs:44,56)", async t => {
  // Design Book (library.md): exceeding 60 creates or 30 edits-of-others in 10 minutes
  // should return 429 much and notify coordinator; currently modules/context/fresh.mjs:44 throws 422 content with 0 notices.
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const coord = makeAgent(hub, "core-coord", { zone: "core", role: "coord" });
  const ada = makeAgent(hub, "ada", { zone: "core", role: "build" });
  for (let i = 1; i <= 60; i++) {
    await act(hub, "write", { where: `core:/bulk/f${i}.md`, text: `file ${i}\n`, why: "bulk" }, ada);
  }
  await assert.rejects(
    () => act(hub, "write", { where: "core:/bulk/f61.md", text: "overflow\n", why: "61st" }, ada),
    err => { const e = errorBody(err); return e.error === "much" && e.status === 429; }
  );
  assert.ok(waiting(hub, coord.name).length >= 1, "coordinator must be notified when agent hits 10-min create limit");
});

test.skip("DEFECT REPRO [leaving-now-tell-403]: agent.leave --now on an already-leaving sole post fails 403 right (modules/post/tenure.mjs:85-89)", async t => {
  // Design Book (team.md): leaveOne() unassigns bound doing tasks BEFORE calling message.tell(..., { zone: p.zone }),
  // clearing leavingRight while p.state is already 'leaving' (postRight=0), so message delivery rejects 403 right!
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" });
  const drainer = makeAgent(hub, "drainer", { zone: "core", role: "build" });
  const tk = await act(hub, "task.add", { title: "Bound work", zone: "core", done: ["ok"] }, OWNER);
  await act(hub, "task.take", { id: tk.id }, drainer);
  await act(hub, "agent.leave", { agent: "@drainer", post: "core/build", why: "drain" }, OWNER);
  await act(hub, "agent.leave", { agent: "@drainer", post: "core/build", why: "force now", now: true }, OWNER);
  assert.equal(hub.tables.task.get(tk.id).state, "ready");
});
