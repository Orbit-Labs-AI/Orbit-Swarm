import test from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { local, through, closeWindows } from "../core/rights.mjs";
import { get } from "../modules/type.mjs";
import { types } from "../modules/check/store.mjs";

test("C8 the check board loads built-in drivers, preserving mandatory ancestor rules", () => {
  const h = {};
  types(h);
  const t = get(h, "check", "check/:tests@1");
  assert.equal(t.rule("holds").run({ code: 1, passed: 1, failed: 0 }), false);
  assert.equal(t.rule("unknown").run({ code: 0, passed: 0, failed: 0 }), true);
  assert.equal(readerFor(t).base, "tests");
  assert.match(readerFor(t).unknown, /code == 126/);
  assert.throws(() => t.shape(["lines"], 0));
  assert.equal(get(h, "check", "cover").shape(["lines"], 0), "number");
});
import { sheet, readerFor } from "../modules/check/sheet.mjs";
import { start, facts, stop, want, invite, bind, judge, decide } from "../modules/check.mjs";
import { eligible, requirements, evaluate } from "../modules/check/decide.mjs";

const subject = { kind: "entry", place: "core:/plan.md", version: 2, digest: "abc" };
const sentence = ["clear: Steps are clear"];
const spec = { subject, kind: "real", zone: "core", person: "owner", by: "maker", epoch: [1, 2], round: 1 };
const agent = { agent: "tester", family: "second", class: "model:tool:high", epoch: [1, 3] };

test("P5 participants cannot decide, the minimum table controls a security proof, disagreement is not a pass", () => {
  const s = sheet({}, ["a: Explain (judges 1)"]);
  const c = s.conditions[0];
  const policy = { security: true, participants: ["maker"], authorFamilies: ["author"] };
  const proof = { ...spec, sheet: s };
  const vote = (by, family, result = "pass") => ({ name: "a", digest: c.digest, how: "agent", by, family, result });
  assert.deepEqual(requirements(c, policy), { agents: 2, families: 2 });
  assert.equal(requirements(c, { ...policy, single: true, person: "owner" }).person, "owner");
  assert.equal(requirements({ ...c, judges: 3 }, policy).agents, 3);
  for (const level of [undefined, "plain", "known", "hard"]) {
    assert.equal(eligible({ how: "agent", by: "other", family: "author" }, { ...policy, level }), false);
    assert.equal(eligible({ how: "agent", by: "other", family: "author" }, { trial: true, authorFamilies: ["author"], level }), false);
  }
  const state = (...votes) => evaluate(proof, votes, 50, policy).state;
  const first = vote("worker1", "first"), second = vote("worker2", "second");
  assert.equal(state(vote("maker", "third"), second), "asking");
  assert.equal(state(vote("peer", "author"), second), "asking");
  assert.equal(state(first, vote("worker3", "first")), "asking");
  assert.equal(state(first, second), "met");
  assert.deepEqual(new Set(evaluate(proof, [first], 50, { ...policy, level: "plain" }).answers.a.apart), new Set(["first", "author"]));
  assert.deepEqual(evaluate(proof, [], 50, { ...policy, level: "plain" }).answers.a.apart, ["author"]);
  assert.equal(state({ ...first, until: 50 }, second), "asking");
  assert.equal(state({ ...first, why: "thin" }, second), "asking");
  assert.equal(state(first, vote("worker2", "second", "fail")), "asking");
  assert.equal(state(first, vote("worker2", "second", "fail"), vote("third", "third")), "person");
  assert.equal(state(first, vote("worker2", "second", "fail"), vote("third", "third", "fail")), "unmet");
  assert.equal(evaluate(proof, [first], 50, { level: "open", authorFamilies: ["first"] }).state, "asking");
  assert.equal(evaluate(proof, [first], 50, { level: "open", authorFamilies: ["first"], single: true }).state, "met");
  // Stale verdicts from voided (reassigned/cancelled) invitations do not count in evaluate.
  const voidedProof = {
    ...proof,
    asked: [
      { agent: "worker1", how: "agent", names: ["a"], done: ["a"], void: "reassigned" },
      { agent: "worker2", how: "agent", names: ["a"], done: ["a"] }
    ]
  };
  assert.equal(evaluate(voidedProof, [first, second], 50, policy).state, "asking");
  // Re-invited agent's stale verdict does not count until the new active invitation is done.
  const reinvitedPending = {
    ...proof,
    asked: [
      { agent: "worker1", how: "agent", names: ["a"], done: ["a"], void: "reassigned" },
      { agent: "worker1", how: "agent", names: ["a"], done: [] },
      { agent: "worker2", how: "agent", names: ["a"], done: ["a"] }
    ]
  };
  assert.equal(evaluate(reinvitedPending, [first, second], 50, policy).state, "asking");
});

test("P5 the named person can settle a split even when they requested the proof", () => {
  const s = sheet({}, ["a: Confirm (person owner, judges 2)"]);
  const policy = { lead: "owner", person: "owner", participants: ["owner"] };
  const vote = (by, result, how = "agent") => ({ name: "a", digest: s.conditions[0].digest, how, by, result, family: by });
  const agents = [vote("a1", "pass"), vote("a2", "fail"), vote("a3", "pass")];
  const state = (...votes) => evaluate({ ...spec, sheet: s }, votes, 50, policy).state;
  assert.equal(state(...agents), "person");
  assert.equal(state(...agents, vote("owner", "pass", "person")), "met");
  assert.equal(state(...agents, vote("owner", "fail", "person")), "unmet");
  assert.equal(state(...agents, vote("owner", "pass")), "person");
});

test("C8 commands finish before judges, ranking waits for a finite value, until does not rewrite met", () => {
  const s = sheet({}, ["a: Explain", "b: Agree (person, may, scale 5)"], { pass: "a", until: "met and round >= 2", wants: ["-b.value"] });
  const proof = { ...spec, sheet: s };
  const yes = { by: "tester", family: "second", name: "a", how: "agent", result: "pass", digest: s.conditions[0].digest };
  const grade = { by: "owner", name: "b", how: "person", result: "pass", value: 5, digest: s.conditions[1].digest };
  assert.equal(evaluate(proof, [], 0, {}).state, "asking");
  assert.equal(evaluate(proof, [yes], 0, {}).state, "person");
  const done = evaluate(proof, [yes, grade], 0, {});
  assert.equal(done.state, "unmet");
  assert.equal(done.facts.met, true);
  const run = { name: "unit", by: "command", command: "node", weight: 1, must: true, digest: "v" };
  proof.sheet = { ...s, conditions: [run, ...s.conditions] };
  assert.equal(evaluate(proof, [{ ...yes, result: "fail" }], 0, {}).state, "running");
  assert.equal(evaluate(proof, [{ ...yes, result: "fail" }, { name: "unit", how: "command", digest: "v", result: "pass" }], 0, {}).state, "unmet");
});

test("C9 a request is idempotent, delayed invitations cannot bind to a new sheet or an ended proof", t => {
  const hub = kernel(t), s = sheet(hub, sentence);
  const proof = start(hub, { ...spec, sheet: s });
  assert.equal(start(hub, { ...spec, sheet: s }), proof);
  const look = start(hub, { ...spec, sheet: s, kind: "look" });
  assert.notEqual(look, proof);
  assert.throws(() => invite(hub, proof, { ...agent, agent: "maker" }));
  invite(hub, proof, agent);
  const args = { what: "P" + proof, name: "clear", result: "fail", text: "Step one cannot run", show: "node example.mjs" };
  const caller = { name: "tester", person: "owner" };
  const intent = bind(hub, "check.judge", args, caller);
  assert.equal(intent.proof, proof);
  want(hub, proof, ["scope: Give examples"], "owner");
  invite(hub, proof, agent);
  assert.throws(() => judge(hub, args, { ...caller, intent }), /invitation/i);
  const fresh = bind(hub, "check.judge", args, caller);
  judge(hub, args, { ...caller, intent: fresh });
  assert.equal(hub.tables.proof.get(proof).state, "unmet");
  assert.equal(facts(hub, proof).clear.is, false);
  assert.equal(hub.tables.verdict.first("WHERE proof=?", proof).facts.show, args.show);
  assert.equal(hub.tables.run.count(), 0);
  assert.throws(() => judge(hub, args, { ...caller, intent: fresh }));
  assert.equal(hub.tables.verdict.count(), 1);
  decide(hub, proof);
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind = 'proof.unmet'"), 1);
  stop(hub, look, "changed");
  assert.equal(hub.tables.proof.get(look).state, "void");
});

test("C9 only the named person may answer and an unresolved answer never becomes a pass", t => {
  const hub = kernel(t), s = sheet(hub, ["clear: Confirm (person owner)"]);
  const proof = start(hub, { ...spec, by: "owner", sheet: s });
  const args = { what: "P" + proof, name: "clear", result: "unknown", text: "No example" };
  assert.equal(hub.tables.proof.get(proof).state, "person");
  assert.throws(() => bind(hub, "check.judge", args, { name: "tester", person: "owner", agent: true }));
  const caller = { name: "owner", person: "owner", human: true };
  judge(hub, args, { ...caller, intent: bind(hub, "check.judge", args, caller) });
  assert.equal(hub.tables.proof.get(proof).state, "undecided");
});

test("P5 an unanswered invitation gets one reminder, a replacement and then an undecided proof", t => {
  const h = kernel(t), notices = [];
  let now = 1000;
  h.now = () => now;
  h.modules.message = { tell: (_, to) => notices.push(to) };
  const id = start(h, { ...spec, sheet: sheet(h, sentence) });
  const row = () => h.tables.proof.get(id);
  const fire = stale => h.tx(() => h.due.get("check.tester").run(h, stale ?? row()));
  for (const name of ["first", "second"]) {
    invite(h, id, { ...agent, agent: name });
    const initial = row();
    assert.equal(initial.due, now + 1800000);
    now = initial.due;
    fire();
    fire(initial);
    assert.equal(row().due, now + 600000);
    now = row().due;
    fire();
    assert.throws(() => bind(h, "check.judge", { what: "P" + id, name: "clear" }, { name }));
  }
  assert.deepEqual(notices, ["first", "second"]);
  assert.equal(row().state, "undecided");
  assert.equal(row().due, null);
  assert.deepEqual(row().lacked, ["clear"]);
});

test("S118 expired evidence wakes open consumers without rewriting a closed decision", t => {
  const h = kernel(t);
  let now = 10;
  h.now = () => now;
  const s = sheet(h, sentence);
  const add = (kind, took) => {
    const id = start(h, { ...spec, kind, sheet: s });
    const v = h.modules.check.record(h, h.tables.proof.get(id), s.conditions[0],
      { by: "tester", how: "agent", family: "second", result: "pass", until: 100, took });
    return [id, v];
  };
  const [past, source] = add("look");
  decide(h, past);
  const [open, copy] = add("real", source);
  assert.equal(facts(h, open).met, true);
  now = 100;
  h.tx(() => h.due.get("check.expiry").run(h, h.tables.verdict.get(source)));
  assert.equal(h.tables.verdict.get(copy).void, "expired");
  assert.equal(h.tables.verdict.get(source).void, "expired");
  assert.equal(facts(h, past).met, true);
  assert.equal(h.tables.proof.get(open).state, "asking");
  assert.equal(facts(h, open).met, undefined);
});

test("S112 a named judge cites an actual nonempty file, not asserted line counts; a thin pass never clears origin", async t => {
  const h = kernel(t);
  const digest = await h.objects.put(Buffer.from("first\nsecond\n"));
  const file = { kind: "files", files: { "steps.txt": digest }, lines: { "steps.txt": 99 }, origin: 0 };
  const request = { ...spec, about: "file/core:/steps.txt", subject: file, person: "user", sheet: sheet(h, ["clear: Complete (person user)"]) };
  const id = start(h, request);
  const answer = async saw => {
    const args = { what: "P" + id, name: "clear", result: "pass", text: "Read the last instruction", saw };
    const caller = { ...local, intent: bind(h, "check.judge", args, local), commit: fn => h.tx(fn) };
    return h.verbs.get("check.judge").run(h, args, caller);
  };
  await assert.rejects(answer([]), /--saw/);
  const thin = await answer(["steps.txt:3"]);
  assert.equal(h.tables.verdict.get(thin.id).why, "thin");
  assert.equal(h.tables.proof.get(id).origin, 0);
  const accepted = await answer(["steps.txt:2", "sha256:" + digest]);
  assert.equal(h.tables.verdict.get(accepted.id).why, null);
  assert.equal(h.tables.proof.get(id).state, "met");
  assert.equal(h.tables.proof.get(id).origin, null);
  const next = sheet(h, ["clear: Complete (person user)", "again: Another sentence"]);
  const repeated = start(h, { ...request, round: 2, sheet: next });
  assert.equal(h.tables.verdict.first("WHERE proof=?", repeated)?.took, accepted.id);
  const changed = start(h, { ...request, round: 3, sheet: next, subject: { ...file, files: {} } });
  assert.equal(h.tables.verdict.count("proof=?", changed), 0);
});

test("M1 private evidence, invitations and even proof events stay out of another member's zone window", t => {
  const h = kernel(t);
  t.after(() => closeWindows(h));
  h.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  h.tables.person.add({ id: "member", salt: "salt", at: 1 });
  h.tables.granted.add({ zone: "core", person: "member", level: 3, at: 1, by: "user" });
  const member = through(h, { name: "member", person: "member", trust: "member" });
  const s = sheet(h, ["hidden: Read the account"]);
  const id = start(h, { ...spec, person: "user", sheet: s, private: true });
  h.modules.check.record(h, h.tables.proof.get(id), s.conditions[0], { how: "agent", by: "tester", result: "fail", text: "private" });
  const test = () => {
    assert.equal(member.tables.proof.get(id), undefined);
    assert.equal(member.tables.verdict.count(), 0);
    assert.equal(member.events.count("ref=?", "proof/" + id), 0);
  };
  test();
  const visible = start(h, { ...spec, sheet: s });
  assert.equal(member.tables.proof.get(visible).id, visible);
  assert.ok(member.events.count("ref=?", "proof/" + visible) > 0);
});

test("S96 void only the affected judge and its copies; keep independent evidence and ask an eligible replacement", t => {
  const h = kernel(t), s = sheet(h, ["clear: Check wording (judges 2)"]);
  const proof = start(h, { ...spec, sheet: s });
  const p = h.tables.proof.get(proof);
  const record = (by, took) => h.modules.check.record(h, p, s.conditions[0], { how: "agent", by, family: by, result: "pass", took });
  const affected = record("first"), independent = record("second"), copy = record("first", affected);
  for (const proof of [null, 999]) {
    const id = h.tables.verdict.add({ proof, at: h.now(), by: "agent", name: "answer", how: "agent", digest: "answer", result: "pass" });
    h.tx(() => h.modules.check.invalidate(h, id, "held"));
    assert.equal(h.tables.verdict.get(id).void, "held");
  }
  const revoke = () => h.modules.check.invalidate(h, affected, "held");
  h.tx(revoke);
  const seq = h.seq;
  h.tx(revoke);
  assert.equal(h.seq, seq);
  assert.equal(h.tables.verdict.get(affected).void, "held");
  assert.equal(h.tables.verdict.get(copy).void, "held");
  assert.equal(h.tables.verdict.get(independent).void, null);
  assert.equal(h.tables.proof.get(proof).state, "asking");
  record("third");
  decide(h, proof);
  assert.equal(h.tables.proof.get(proof).state, "met");
});

test("S112 inline and uploaded evidence must be nonempty and belong to the invited device and boundary", async t => {
  const { upload } = await import("../modules/context/upload.mjs");
  const { hash } = await import("node:crypto");
  const h = kernel(t);
  h.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  h.tables.person.add({ id: "person", salt: "salt", at: 1 });
  h.tables.granted.add({ person: "person", zone: "core", level: 3, at: 1, by: "user" });
  const p = start(h, { ...spec, sheet: sheet(h, ["clear: Clear (person person)"]) });
  const args = { what: "P" + p, name: "clear", result: "pass", text: "Executed both examples" };
  const who = { name: "person", person: "person", trust: "member" };
  const caller = { ...who, intent: bind(h, "check.judge", args, who), commit: fn => h.tx(fn) };
  const submit = file => h.verbs.get("check.judge").run(h, { ...args, file }, caller);
  const data = Buffer.from("observed"), bytes = data.length, digest = hash("sha256", data);
  const file = { name: "report", bytes, digest: "sha256:" + digest };
  const send = device => upload(h, { who: "person", device, boundary: "" }, digest, data, { length: bytes, bytes });
  await send("other");
  await assert.rejects(submit([file]), /file/);
  await send("here");
  await assert.rejects(submit([{ ...file, bytes: 1 }]), /file/);
  const answer = await submit([file, { name: "detail.txt", text: "checked the result" }]);
  const v = h.tables.verdict.get(answer.id);
  assert.equal(v.saw.length, 2);
  assert.equal(h.tables.proof.get(p).state, "met");
  assert.ok(v.saw.every(d => h.objects.info(d.slice(7))?.bytes > 0));
});

test("P5 exclude both sides of a direct dependency, not every contributor in the zone", t => {
  const h = kernel(t), make = name => h.modules.task.add(h, { zone: "core", title: name, owner: name }, "user");
  const work = make("author"), upstream = make("upstream"), downstream = make("downstream");
  h.tables.edge.add({ task: work.id, needs: upstream.id });
  h.tables.edge.add({ task: downstream.id, needs: work.id });
  const proof = start(h, { ...spec, sheet: sheet(h, sentence), about: "task/T" + work.number });
  for (const agent of ["author", "upstream", "downstream"]) assert.throws(() => invite(h, proof, { agent, family: "other" }));
  assert.ok(invite(h, proof, agent).invite);
});

test("C8 the proof read names the exact pending condition and approved check instead of dumping rows", async t => {
  const { format } = await import("../core/answer.mjs");
  const h = kernel(t), proof = start(h, { ...spec, sheet: sheet(h, sentence) });
  const visible = format(h.reads.get("proof"), h.read("proof", { what: "P" + proof })).text;
  assert.match(visible, /P1.*asking/);
  assert.match(visible, /clear.*Steps are clear/);
  assert.doesNotMatch(visible, /"sheet"|sha256:/);
  const rows = format(h.reads.get("checks"), { rows: [{ id: 8, name: "undo", zone: "core", state: "on", turn: "land" }] }).text;
  assert.match(rows, /C8.*undo.*land/);
});

test("ways-10 evidence follows no symlink out of the checkout (leaf or intermediate directory)", async t => {
  const { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const { evidence } = await import("../modules/check/evidence.mjs");
  const { openZone } = await import("../modules/zone.mjs");

  const base = mkdtempSync(join(tmpdir(), "evidence-symlink-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const outside = join(base, "outside");
  mkdirSync(outside);
  const secretFile = join(outside, "secret.txt");
  writeFileSync(secretFile, "LINE1\nLINE2\nTOP_SECRET\n");

  // Part A: checkout containing both a leaf symlink and an intermediate directory symlink
  const checkout = join(base, "checkout");
  mkdirSync(checkout);
  writeFileSync(join(checkout, "ok.txt"), "one\ntwo\n");
  symlinkSync(secretFile, join(checkout, "leak.txt"));
  symlinkSync(outside, join(checkout, "escape"));

  const h = kernel(t);
  openZone(h, "core");
  const origPlace = h.modules.repo.place;
  h.modules.repo.place = async () => ({ cwd: checkout, drop: async () => {} });
  const proof = { id: 1, zone: "core", subject: { kind: "tree", repo: "core/default", commit: "a".repeat(40) } };
  h.tables.place.add({ id: "place-review", session: "user", repo: proof.subject.repo, zone: proof.zone, store_id: "store",
    role: "verify", commit_id: proof.subject.commit, cwd: checkout, anchor_ref: "base", state: "active", created: 1, last_used: 1 });
  const cited = await evidence(h, proof, { saw: ["place-review/ok.txt:2", "place-other/ok.txt:2"] }, local);
  assert.deepEqual(cited.refs, ["ok.txt:2", "place-other/ok.txt:2"]);
  assert.equal(cited.lines["ok.txt"], 2);
  assert.equal(cited.lines["place-other/ok.txt"], undefined);
  await assert.rejects(evidence(h, proof, { saw: ["new-test.mjs"] }, local), { status: 400, message: /--file/ });
  const checked = await evidence(h, proof, { saw: ["ok.txt:1", "leak.txt:1", "escape/secret.txt:1"] }, local);
  assert.equal(checked.lines["ok.txt"], 2);
  assert.ok(checked.review.cited["ok.txt"]);
  assert.equal(checked.lines["leak.txt"], undefined, "leaf symlink outside checkout must not be read");
  assert.equal(checked.review.cited["leak.txt"], undefined);
  assert.equal(checked.lines["escape/secret.txt"], undefined, "intermediate directory symlink must not be followed");
  assert.equal(checked.review.cited["escape/secret.txt"], undefined);
  assert.equal(checked.review.complete, false);

  // Part B: real Git commit with a symlink cited via --saw must not crash 500 or read outside target
  h.modules.repo.place = origPlace;
  const repoDir = join(base, "git-repo");
  mkdirSync(repoDir);
  const g = (...a) => execFileSync("git", a, { cwd: repoDir, encoding: "utf8" }).trim();
  g("init", "-qb", "main");
  g("config", "user.name", "Owner");
  g("config", "user.email", "owner@example.test");
  writeFileSync(join(repoDir, "ok.txt"), "hello\n");
  symlinkSync(secretFile, join(repoDir, "leak.txt"));
  g("add", "ok.txt", "leak.txt");
  g("commit", "-qm", "with symlink");
  const tip = g("rev-parse", "HEAD");
  await h.do("repo.set", { words: ["core"], options: { path: repoDir, base: "main" } });
  const realChecked = await evidence(h, { id: 2, zone: "core", subject: { kind: "tree", repo: "core/default", commit: tip } },
    { saw: ["leak.txt:1"] }, local);
  assert.equal(realChecked.lines["leak.txt"], undefined);
  assert.equal(realChecked.review.cited["leak.txt"], undefined);
  assert.equal(realChecked.review.complete, false);
});
