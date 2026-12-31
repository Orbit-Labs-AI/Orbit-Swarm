import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { kernel, person, speaker } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";
import { accept, mark, read, write } from "../modules/context.mjs";
import { brief, of } from "../modules/context/kit.mjs";
import { change, follow, notify } from "../modules/context/fresh.mjs";
import { reads } from "../modules/context/views.mjs";
import { KIT_SKILL_INDEX_MAX, skillIndexSize, validateKitSizes } from "../harness/kit.mjs";

function makeHub(t) {
  const h = kernel(t);
  openZone(h, "core", { title: "Core" }, "user");
  openZone(h, "docs", { title: "Docs" }, "user");
  openZone(h, "core.staff", { title: "Staff", isolated: true }, "user");
  h.setTo("userLanguage", "en");
  return h;
}

const skillDoc = (name, desc, body = "Body") =>
  `---\nname: ${name}\ndescription: ${desc}\n---\n${body}\n`;

test("E1.1–E1.2 skill index 8,000-char bound is enforced on write and accept, and legacy 45 skills never 500", async t => {
  const h = makeHub(t);
  await h.start();
  const bob = speaker(h, person(h, "bob", { zone: "core", role: "build" }));
  const baseLen = skillIndexSize(of(h, bob).skills);
  assert.ok(baseLen > 0 && baseLen < KIT_SKILL_INDEX_MAX);

  // Fill with accepted skills until one more 185-char skill would overflow 8,000
  const accepted = [];
  let overflowAt = null;
  for (let i = 1; i <= 35; i++) {
    const nm = "sk" + String(i).padStart(2, "0");
    const path = `core:/kit/skill/${nm}/SKILL.md`;
    try {
      const w = await write(h, { path, text: skillDoc(nm, "X".repeat(185), "Body " + i) }, bob);
      await accept(h, `A${w.id}@1`, "tried ok", local);
      accepted.push({ nm, id: w.id });
    } catch (err) {
      overflowAt = { i, err };
      break;
    }
  }
  assert.ok(overflowAt, "expected write to reject once rendered skill index would exceed 8,000");
  assert.equal(overflowAt.err.code, "large");
  assert.equal(overflowAt.err.status, 413);
  assert.match(overflowAt.err.message, /8000/);

  // Zone is NOT poisoned: kit.show still succeeds cleanly
  const shown = await h.do("kit.show", { args: { zone: "core", role: "build" } }, local);
  assert.ok(skillIndexSize(shown.skills) <= KIT_SKILL_INDEX_MAX);

  // Exact boundary test: with all accepted skills kept, fit exactly 8,000 vs reject 8,001
  const beforeExact = skillIndexSize(of(h, bob).skills);
  const exactRef = "core:/kit/skill/exact/SKILL.md@1";
  // Line format: "\nexact: " + desc + " " + ref => 1 + 5 + 2 + desc.length + 1 + ref.length
  const descLen = KIT_SKILL_INDEX_MAX - beforeExact - (1 + "exact".length + 2 + 1 + exactRef.length);
  assert.ok(descLen >= 1 && descLen <= 200, "exact boundary description fits within 200 chars: " + descLen);
  const over = write(h, { path: "core:/kit/skill/exact/SKILL.md", text: skillDoc("exact", "Z".repeat(descLen + 1)) }, bob);
  await assert.rejects(over, err => err.code === "large" && err.status === 413);
  const exactW = await write(h, { path: "core:/kit/skill/exact/SKILL.md", text: skillDoc("exact", "Z".repeat(descLen)) }, bob);
  await accept(h, `A${exactW.id}@1`, "exact fit", local);
  assert.equal(skillIndexSize(of(h, bob).skills), KIT_SKILL_INDEX_MAX);

  // Accept-time enforcement: propose two skills while room exists for only one; accepting second fails cleanly
  h.tables.artifact.set(exactW.id, { gone: h.now() });
  const halfDesc = "H".repeat(Math.min(185, Math.max(20, Math.floor(descLen * 0.75))));
  const p1 = await write(h, { path: "core:/kit/skill/race1/SKILL.md", text: skillDoc("race1", halfDesc) }, bob);
  const p2 = await write(h, { path: "core:/kit/skill/race2/SKILL.md", text: skillDoc("race2", halfDesc) }, bob);
  await accept(h, `A${p1.id}@1`, "tried 1", local);
  await assert.rejects(
    accept(h, `A${p2.id}@1`, "tried 2", local),
    err => err.code === "large" && err.status === 413
  );
  assert.ok(skillIndexSize((await h.do("kit.show", { args: { zone: "core", role: "build" } }, local)).skills) <= KIT_SKILL_INDEX_MAX);

});

test("E1.1–E1.2 legacy 45 head skills isolate excess into waits and never HTTP 500", async t => {
  const hLegacy = makeHub(t);
  await hLegacy.start();
  const bobLegacy = speaker(hLegacy, person(hLegacy, "bob", { zone: "core", role: "build" }));
  const seed = await write(hLegacy, { path: "core:/kit/skill/leg00/SKILL.md", text: skillDoc("leg00", "S".repeat(185)) }, bobLegacy);
  await accept(hLegacy, `A${seed.id}@1`, "seed", local);
  const seedArt = hLegacy.tables.artifact.get(seed.id);
  const seedVer = hLegacy.store.get("SELECT * FROM version WHERE entry=? AND n=1", seed.id);
  for (let i = 1; i <= 45; i++) {
    const nm = "leg" + String(i).padStart(2, "0");
    const place = `/kit/skill/${nm}/SKILL.md`;
    const body = skillDoc(nm, "L".repeat(185), "Legacy " + i);
    const digest = hLegacy.objects.now(body);
    const data = JSON.stringify({ name: nm, description: "L".repeat(185) });
    const id = hLegacy.tables.artifact.add({
      ...seedArt, id: undefined, place, fold: place.toLowerCase(), title: nm, name: nm,
      digest, bytes: body.length, data: { name: nm, description: "L".repeat(185) }, version: 1
    });
    hLegacy.store.run(`INSERT INTO version(entry,n,state,kind,v,extension,digest,bytes,data,"by",at,binary)
      VALUES (?,1,'head',?,?,?,?,?,?,?, ?,0)`,
      id, seedVer.kind, seedVer.v, "md", digest, body.length, data, "user", hLegacy.now());
  }
  const legacyKit = await hLegacy.do("kit.show", { args: { zone: "core", role: "build" } }, local);
  assert.ok(skillIndexSize(legacyKit.skills) <= KIT_SKILL_INDEX_MAX);
  assert.ok(legacyKit.waits.length > 0 && legacyKit.waits.every(w => /skill list too long/.test(w.say)));
  assert.throws(() => validateKitSizes({ skills: Array.from({ length: 45 }, (_, i) => ({ name: "s" + i, description: "X".repeat(185), from: "core:/kit/skill/s" + i + "/SKILL.md@1" })) }), err => err.code === "large" && err.status === 413);
});

test("E1.1–E1.2 active zone decisions surface in brief.md capped at 8 lines and 2,000 chars", async t => {
  const h = makeHub(t);
  await h.start();
  for (let i = 1; i <= 10; i++) {
    await h.do("write", {
      args: { where: "decision", zone: "core", title: `DecItem${i} ${"D".repeat(160)}`, text: "Body " + i, why: "dec " + i }
    }, local);
  }
  const s = person(h, "briefag", { zone: "core", role: "build", person: "user" });
  const text = brief(h, s, "Carry out work.");
  assert.match(text, /Active decisions:/);
  const lines = text.split("\n").filter(l => l.includes("DecItem"));
  assert.equal(lines.length, 8);
  assert.ok(lines.join("\n").length <= 2000);
  assert.ok(lines.every(l => /^A\d+@1 DecItem\d+/.test(l)));
});

test("E2.1 task kit: line resolves cleanly for kit show and pre-start session without leaking isolated or unauthorized zones", async t => {
  const h = makeHub(t);
  await h.start();
  await write(h, { path: "core:/kit/tools/tester.json", text: JSON.stringify({ when: 'role == "verify"', deny: ["edit"] }) }, local);
  await write(h, { path: "core:/kit/tools/taskadd.json", text: JSON.stringify({ when: 'role == "verify"', allow: ["edit", "grep"] }) }, local);
  await write(h, { path: "docs:/kit/tools/docstool.json", text: JSON.stringify({ allow: ["grep"] }) }, local);
  await write(h, { path: "core.staff:/kit/tools/secret.json", text: JSON.stringify({ allow: ["grep"] }) }, local);
  await write(h, { path: "core:/notes/plain.md", text: "Not a kit part" }, local);

  const tKit = addTask(h, { title: "With kit", zone: "core", kind: "build", spec: { kit: ["core:/kit/tools/taskadd.json"] } }, "user");
  const vera = speaker(h, person(h, "vera", { zone: "core", role: "verify" }));

  // Owner and agent kit.show --task succeed; inherited deny: ["edit"] is NOT restored
  const byOwner = await h.do("kit.show", { args: { zone: "core", role: "verify", task: tKit.id } }, local);
  assert.deepEqual(byOwner.tools.allow, ["grep"]);
  assert.deepEqual(byOwner.tools.deny, ["edit"]);
  const byVera = await h.do("kit.show", { args: { zone: "core", role: "verify", task: tKit.id } }, vera);
  assert.deepEqual(byVera.tools.allow, ["grep"]);
  assert.deepEqual(byVera.tools.deny, ["edit"]);

  // Pre-creation session (as during agent start) succeeds without 403
  const preStart = of(h, { name: "vtkit-new", role: "verify", zone: "core", task: tKit.id, person: "user", boundary: null }, { viewer: local });
  assert.deepEqual(preStart.tools.allow, ["grep"]);
  assert.deepEqual(preStart.tools.deny, ["edit"]);

  // Non-/kit/ file named by task fails cleanly with 422 content
  const tNote = addTask(h, { title: "Bad kit", zone: "core", kind: "build", spec: { kit: ["core:/notes/plain.md"] } }, "user");
  await assert.rejects(
    h.do("kit.show", { args: { zone: "core", role: "verify", task: tNote.id } }, local),
    err => err.code === "content" && err.status === 422
  );

  // Isolated zone kit part referenced by non-isolated task fails 404 missing (never leaks)
  const tIso = addTask(h, { title: "Iso kit", zone: "core", kind: "build", spec: { kit: ["core.staff:/kit/tools/secret.json"] } }, "user");
  await assert.rejects(
    h.do("kit.show", { args: { zone: "core", role: "verify", task: tIso.id } }, local),
    err => err.code === "missing" && err.status === 404
  );

  // Member who sees core but not docs cannot resolve docs:/kit/tools/docstool.json via a core task
  h.tables.person.add({ id: "m1", salt: "s", at: h.now() });
  h.tables.granted.add({ person: "m1", zone: "core", level: 3, by: "user", at: h.now() });
  const m1 = { name: "m1", person: "m1", role: "member", trust: "member", zone: "core" };
  const tDocs = addTask(h, { title: "Docs kit", zone: "core", kind: "build", spec: { kit: ["docs:/kit/tools/docstool.json"] } }, "user");
  await assert.rejects(
    h.do("kit.show", { args: { zone: "core", role: "verify", task: tDocs.id } }, m1),
    err => err.code === "missing" && err.status === 404
  );
});

test("E4.1–E4.3 skill accept returns 403 independence refusal to same-person agent and 404 to hidden-zone outsider", async t => {
  const h = makeHub(t);
  await h.start();
  const bob = speaker(h, person(h, "bob", { zone: "core", role: "build" }));
  const cora = speaker(h, person(h, "cora", { zone: "core", role: "coord" }));
  const w = await write(h, { path: "core:/kit/skill/bob-p/SKILL.md", text: skillDoc("bob-p", "Plain skill") }, bob);
  const ref = `core:/kit/skill/bob-p/SKILL.md@${w.version}`;

  // Both without why and with why, cora (same person as bob) gets 403 right (never 404 missing)
  await assert.rejects(accept(h, ref, "", cora), err => err.code === "right" && err.status === 403 && /same person/.test(err.message));
  await assert.rejects(accept(h, ref, "cora tried plain", cora), err => err.code === "right" && err.status === 403 && /same person/.test(err.message));
  // Author self-accept also gets 403 right
  await assert.rejects(accept(h, ref, "self tried", bob), err => err.code === "right" && err.status === 403 && /yourself/.test(err.message));
  // Owner accepts cleanly
  const ok = await accept(h, ref, "owner tried plain", local);
  assert.equal(ok.state, "head");

  // Hidden isolated zone outsider STILL gets 404 missing (zero existence leak)
  const sec = await write(h, { path: "core.staff:/kit/skill/sec-sk/SKILL.md", text: skillDoc("sec-sk", "Secret") }, local);
  await assert.rejects(
    accept(h, `core.staff:/kit/skill/sec-sk/SKILL.md@${sec.version}`, "probe", cora),
    err => err.code === "missing" && err.status === 404
  );
});

test("E7.1–E7.3 task hand reports stale reading entries and folder file follow coalesces into one message", async t => {
  const h = makeHub(t);
  await h.start();
  let clock = h.now();
  h.now = () => (clock += 100);
  const ada = speaker(h, person(h, "ada", { zone: "core", role: "build" }));
  const bob = speaker(h, person(h, "bob", { zone: "core", role: "build" }));

  // (a) Stale entries at hand-in
  const spec = await write(h, { path: "core:/notes/spec-st.md", text: "Spec v1" }, local);
  const t1 = addTask(h, { title: "Stale hand-in", zone: "core", kind: "build", state: "doing", owner: "ada", proof: "agent" }, "user");
  mark(h, read(h, "A" + spec.id, ada), ada);
  await write(h, { path: "A" + spec.id, text: "Spec v2", base: 1 }, bob);
  const hand = await h.do("task.hand", { words: [t1.id, "done"] }, ada);
  assert.equal(typeof hand, "object");
  assert.match(hand.say, /Changed since you read them:.*A\d+.*core:\/notes\/spec-st\.md: read @1, now @2/);
  assert.deepEqual(hand.stale, [{ id: spec.id, path: "core:/notes/spec-st.md", read: 1, version: 2 }]);

  // When nothing read changed, task.hand keeps plain string response
  mark(h, read(h, "A" + spec.id, ada), ada);
  const t2 = addTask(h, { title: "Fresh hand-in", zone: "core", kind: "build", state: "doing", owner: "ada", proof: "agent" }, "user");
  const freshHand = await h.do("task.hand", { words: [t2.id, "done"] }, ada);
  assert.equal(typeof freshHand, "string");
  assert.match(freshHand, /handed in/);

  // (b) Folder file follow coalesces 2 files written within 1s into 1 message (and caps >5 lines at 5)
  follow(h, { what: "core:/fol/" }, ada);
  const beforeMsgs = h.store.value("SELECT count(*) FROM receipt WHERE reader='ada'");
  await write(h, { path: "core:/fol/a.md", text: "a" }, bob);
  await write(h, { path: "core:/fol/b.md", text: "b" }, bob);
  const pending = h.tables.file_notice.all("WHERE reader='ada' AND kind='changed' ORDER BY id");
  assert.equal(pending.length, 2);
  assert.equal(pending[0].due, pending[1].due, "second file in same minute shares first batch due");
  clock = pending[0].due + 1000;
  h.tx(() => {
    notify(h, pending[0]);
    notify(h, pending[1]);
  });
  const afterMsgs = h.store.value("SELECT count(*) FROM receipt WHERE reader='ada'");
  assert.equal(afterMsgs - beforeMsgs, 1, "two files in followed folder must coalesce into one message");
  const msg = h.store.get("SELECT m.text FROM message m JOIN receipt r ON r.message=m.id WHERE r.reader='ada' ORDER BY m.id DESC LIMIT 1");
  assert.match(msg.text, /core:\/fol\/a\.md changed/);
  assert.match(msg.text, /core:\/fol\/b\.md changed/);
  assert.equal(h.tables.file_notice.count("reader='ada'"), 0);

  // Over 5 files in one minute coalesce into one message of at most 5 lines
  for (let i = 1; i <= 6; i++) await write(h, { path: `core:/fol/m${i}.md`, text: "m" + i }, bob);
  const burst = h.tables.file_notice.all("WHERE reader='ada' AND kind='changed' ORDER BY id");
  assert.equal(burst.length, 6);
  clock = burst[0].due + 1000;
  h.tx(() => notify(h, burst[0]));
  const burstMsg = h.store.get("SELECT m.text FROM message m JOIN receipt r ON r.message=m.id WHERE r.reader='ada' ORDER BY m.id DESC LIMIT 1");
  const burstLines = burstMsg.text.split("\n");
  assert.equal(burstLines.length, 5);
  assert.match(burstLines[4], /and 2 more/);
});

test("S20 file set --checked reason appears in file log text and JSON pinned to checked version", async t => {
  const h = makeHub(t);
  await h.start();
  const doc = await write(h, { path: "core:/docs/due.md", text: "Due body", why: "v1" }, local);
  h.tables.artifact.set(doc.id, { stale: "the review date passed" });
  change(h, { what: "A" + doc.id, checked: "verified still right" }, local);
  assert.ok(!read(h, "A" + doc.id, local).stale);

  const logJson = await h.do("file.log", { args: { what: "A" + doc.id } }, local);
  assert.equal(logJson.length, 1);
  assert.equal(logJson[0].n, 1);
  assert.equal(logJson[0].checks?.length, 1);
  assert.equal(logJson[0].checks[0].by, "user");
  assert.equal(logJson[0].checks[0].why, "verified still right");
  const logText = reads.versions.words(logJson);
  assert.match(logText, /@1  checked  user  verified still right/);
  assert.match(logText, /@1  head  user  v1/);

  // After v2 is written, the check stays pinned to @1 (not shifted onto @2)
  await write(h, { path: "A" + doc.id, text: "Due body v2", base: 1, why: "v2" }, local);
  const logV2 = await h.do("file.log", { args: { what: "A" + doc.id } }, local);
  assert.deepEqual(logV2.map(v => v.n), [2, 1]);
  assert.equal(logV2[0].checks, undefined);
  assert.equal(logV2[1].checks?.[0]?.why, "verified still right");
});
