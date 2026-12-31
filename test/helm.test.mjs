import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { step, durable, contact } from "../core/helm.mjs";
import { seal, open, archive } from "../core/witness.mjs";
import { randomBytes } from "node:crypto";
import { witnessKey } from "../core/backup-crypto.mjs";

const group = { life: 1, incarnation: "first", config: 0 };
const peers = ["a", "b", "c"];
const init = (id = "a", voters = peers) => ({ ...group, voters, id, term: 0, last: [0, ""] });
const run = (s, op, more = {}) => step(Object.freeze(s), { op, ...more });
const voted = (from, term = 1, slot, last = [0, ""]) => ({ ...group, from, yes: true, term, last, slot });
const slot = (ballot = 1, sum = "x") => ({ ballot, n: 1, prev: "", sum, line: "original " + sum });
const append = (from, term, data = {}) => ({ ...group, from, term, safe: [0, ""], ...data });
const vote = (s, from, term) => run(s, "vote", { ...group, from, term });
const lead = () => {
  const { state } = run(init(), "stand", { reports: [voted("b", 0)] });
  return run(state, "recover", { reports: [voted("b")] }).state;
};
const ack = (from, more = {}) => ({ ...group, term: 1, from, ok: [1, "x"], ...more });

test("I8 probes, promises and restarts never grant two votes or count duplicate voters", () => {
  const s = init("b");
  assert.equal(run(s, "vote", { ...group, from: "a", term: 1, try: true }).state.term, 0);
  assert.equal(run(s, "stand", { reports: [voted("b"), voted("b"), voted("d")] }).state.term, 0);
  const { state, out } = vote(s, "a", 1);
  assert.equal(out.yes, true);
  const reboot = durable(state);
  assert.equal(vote(reboot, "c", 1).out.yes, false);
  assert.equal(vote(reboot, "a", 1).out.yes, true);
  for (const wrong of [{ life: 2 }, { config: 1 }, { incarnation: "sibling" }, { from: "other" }])
    assert.equal(run(reboot, "vote", { ...group, from: "c", term: 2, ...wrong }).out.yes, false);
  assert.equal(vote(reboot, "c", 2).state.vote, "c");
  assert.ok(!durable(lead()).leader);
});

test("I3 I8 a majority chooses one exact line and a follower cannot substitute bytes at its ballot", () => {
  const active = lead();
  assert.ok(active.leader);
  const s = run(active, "propose", { slot: slot(), ready: true }).state;
  assert.deepEqual(s.last, [0, ""]);
  const accept = (state, value, ready) => run(state, "append", append("a", 1, { slot: value, ready }));
  const b = vote(init("b"), "a", 1).state;
  assert.ok(!accept(b, slot(), false).out.ok);
  assert.ok(!accept(b, { ...slot(), prev: "bad" }, true).out.ok);
  const { state, out } = accept(b, slot(), true);
  assert.deepEqual(out.ok, [1, "x"]);
  assert.deepEqual(accept(durable(state), slot(), true).out.ok, out.ok);
  assert.ok(!accept(state, slot(1, "y"), true).out.ok);
  assert.ok(!accept(state, { ...slot(), line: "rewritten" }, true).out.ok);
  assert.ok(!run(state, "append", append("c", 1, { slot: slot(), ready: true })).out.ok);
  const wrong = [ack("other"), ack("b", { incarnation: "sibling" }), ack("b", { ok: [1, "z"] }), ack("c", { term: 0 })];
  assert.ok(!run(s, "decide", { reports: wrong }).out.decided);
  const chosen = run(s, "decide", { reports: [out] });
  assert.equal(chosen.out.decided.line, slot().line);
  assert.deepEqual(chosen.state.last, out.ok);
  assert.equal(chosen.state.slot, undefined);
});

test("I8 P46 adopt the highest open ballot after the longest decided prefix, even across a missing dependency", () => {
  const d = init("d", [...peers, "d", "e"]);
  const { state } = run(d, "stand", { reports: [voted("b", 4), voted("c", 1)] });
  assert.equal(state.term, 5);
  const prior = { ...slot(3), n: 2, prev: "first" };
  const reports = [voted("b", 5, prior, [1, "first"]), voted("c", 5, { ...prior, ballot: 4, line: "winning", sum: "y" }, [1, "first"])];
  const waiting = run(state, "recover", { reports });
  assert.deepEqual(waiting.out.fetch, [1, "first"]);
  assert.ok(!waiting.state.leader);
  const missing = run(waiting.state, "resume", { last: [1, "first"], ready: false });
  assert.equal(missing.out.need.line, "winning");
  assert.ok(!run(missing.state, "propose", { slot: slot(5), ready: true }).state.leader);
  const recovered = run(missing.state, "resume", { last: [1, "first"], ready: true });
  assert.equal(recovered.state.slot.line, "winning");
  assert.equal(recovered.state.slot.ballot, 5);
  assert.ok(!recovered.state.leader);
  assert.ok(run(recovered.state, "decide", { reports: [ack("b", { term: 5, ok: [2, "y"] }), ack("c", { term: 5, ok: [2, "y"] })] }).state.leader);
  reports[0].slot = { ...prior, ballot: 4 };
  assert.equal(run(state, "recover", { reports }).out.fault, "fork");
});

test("I8 joint configuration demands both majorities even after a lost decision", () => {
  const next = [...peers, "d"], change = { ...slot(), next };
  const s = run(lead(), "propose", { slot: change, ready: true, caught: ["d"] }).state;
  assert.ok(!run(s, "decide", { reports: [ack("b"), ack("b")] }).out.decided);
  const candidate = run(durable(s), "stand", { reports: [voted("c", 1), voted("d", 1)] }).state;
  assert.ok(!run(candidate, "recover", { reports: [voted("c", 2)] }).state.leader);
  const decided = run(s, "decide", { reports: [ack("b"), ack("d")] });
  assert.deepEqual(decided.state.voters, next);
  assert.equal(decided.state.config, 1);
  assert.ok(!run(lead(), "propose", { slot: change, ready: true, caught: [] }).state.slot);
});

test("S50 witness key rotation retains earlier history and imports only a matching ID", () => {
  let saved;
  const store = { read: () => saved, write: value => { saved = value; } };
  const before = witnessKey({ store });
  const current = witnessKey({ store, rotate: true });
  assert.notEqual(current.kid, before.kid);
  assert.equal(witnessKey({ store, kid: before.kid }).kid, before.kid);
  assert.throws(() => witnessKey({ store, install: { ...current, kid: before.kid } }), /key/);
  const other = witnessKey();
  assert.equal(witnessKey({ store, install: other }).kid, other.kid);
  assert.equal(witnessKey({ store, kid: current.kid }).kid, current.kid);
});

test("I8 a witness keeps only sealed bytes, cannot stand and retains the tail until the last copy catches up", () => {
  const s = { ...init("c"), witnesses: ["c"] };
  const key = { kid: "first", key: randomBytes(32) };
  const sealed = seal(s, slot(), key);
  assert.notEqual(sealed.line, seal(s, slot(), key).line);
  assert.ok(!JSON.stringify(sealed).includes(slot().line));
  assert.deepEqual(open(s, sealed, key), slot());
  const keys = new Map([[key.kid, key.key], ["rotated", randomBytes(32)]]);
  assert.deepEqual(open(s, sealed, keys), slot());
  for (const other of [{ ...s, voters: ["a", "c"] }, { ...s, incarnation: "other" }]) assert.throws(() => open(other, sealed, key));
  assert.throws(() => open(s, { ...sealed, ballot: 2 }, key));
  assert.ok(!run(s, "stand", { reports: [voted("a"), voted("b")] }).state.campaign);
  const first = run(s, "append", append("a", 1, { slot: sealed }));
  assert.deepEqual(first.out.ok, [1, "x"]);
  const retry = run(first.state, "append", append("a", 1, { slot: seal(s, slot(), key) }));
  assert.deepEqual(retry.out.ok, first.out.ok);
  assert.equal(retry.state.slot.line, sealed.line);
  assert.ok(!run(s, "append", append("a", 1, { slot: slot() })).out.ok);
  const tail = [sealed, { ...sealed, n: 2, sum: "y" }];
  assert.equal(archive(tail, ["a", "b"], { a: [2, "y"] }).length, 2);
  assert.equal(archive(tail, ["a", "b"], { a: [2, "y"], b: [1, "wrong"] }).length, 2);
  assert.equal(archive(tail, ["a", "b"], { a: [2, "y"], b: [1, "x"] }).length, 1);
  assert.equal(archive(tail, ["a", "b"], { a: [4, "later"], b: [2, "y"] }).length, 0);
});

test("I8 joint membership is part of the accepted value and a new campaign cannot already have accepted", () => {
  const a = { ...slot(), next: [...peers, "d"] };
  const b = { ...slot(), next: ["b", "c"] };
  const accepted = run(init("b"), "append", append("a", 1, { slot: a, ready: true }));
  assert.ok(!run(accepted.state, "append", append("a", 1, { slot: b, ready: true })).out.ok);
  const candidate = run(init(), "stand", { reports: [voted("b", 1)] }).state;
  assert.equal(run(candidate, "recover", { reports: [voted("b", 2, a), voted("c", 2, b)] }).out.fault, "fork");
  assert.equal(run(candidate, "recover", { reports: [voted("b", 2, slot(2))] }).out.fault, "fork");
});

test("I11 an already-decided slot on a lagging follower does not invalidate a majority", () => {
  const s = { ...lead(), last: [1, "x"] };
  const read = p => run(s, "barrier", { round: "batch", reports: [ack("b", { round: "batch" }), ack("c", { slot: p, last: [0, ""] })] });
  assert.ok(read(slot()).out.release);
  assert.ok(!read(slot(1, "other")).out.release);
});

test("I11 a fresh sealed member round is not a beat, a lease, or a previous majority", () => {
  const s = lead();
  const read = (state, reports) => run(state, "barrier", { round: "new", reports }).out.release;
  const reply = more => ack("b", { ok: [0, ""], round: "new", ...more });
  for (const wrong of [{ round: undefined }, { round: "old" }, { term: 0 }, { ok: [0, "wrong"] }, { config: 2 }])
    assert.ok(!read(s, [reply(wrong)]));
  assert.ok(read(s, [reply()]));
  assert.ok(!read(s, [reply(), ack("c", { last: [1, "cut"] })]));
  assert.ok(!read(s, [reply(), ack("c", { slot: slot() })]));
  assert.ok(!read(durable(s), [reply()]));
  assert.ok(!read(vote(s, "c", 2).state, [reply()]));
  assert.ok(!contact({ mono: 1, wall: 1 }, { mono: 2, wall: 8001 }));
  assert.ok(!contact({ mono: 1, wall: 1 }, { mono: 8001, wall: 0 }));
});
