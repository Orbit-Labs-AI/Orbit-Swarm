import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { next, answers, dialogue, calendar, outcome } from "../modules/message/flow.mjs";

const minute = 60_000, day = 1440 * minute;
const held = { state: "held", at: 0 };
const open = { state: "open", round: 1, at: 1, due: day, plan: { since: 1 } };
const planned = { state: "planned", round: 0, at: 1, plan: { next: 100 } };

function rulesOf(name) {
  const { base, rules = {} } = JSON.parse(readFileSync(new URL("../types/message/" + name + ".json", import.meta.url)));
  const inherited = base ? rulesOf(base) : {};
  const flat = Object.fromEntries(Object.entries(rules).map(([k, v]) => {
    const value = v.value ?? v;
    const span = /^(\d+)([mhd])$/.exec(value);
    return [k, span ? Number(span[1]) * ({ m: minute, h: 60 * minute, d: day })[span[2]] : value];
  }));
  return { ...inherited, ...flat, result: { ...inherited.result, ...flat.result } };
}
const ask = (type, facts = {}) => ({ rules: rulesOf(type), need: 1, replies: [], ...facts });

test("Expiry holds end at the earlier absolute limit or seven days, not a verdict", () => {
  for (const due of [3 * day, 10 * day, undefined]) {
    const m = { ...held, due }, end = due === 3 * day ? due : 7 * day;
    assert.deepEqual(next(m, {}, end - 1), { do: "wait", wake: end });
    assert.deepEqual(next(m, {}, end), { do: "drop", why: "expired" });
  }
});

test("B10 a finished plan never waits on when; a clock-only rule and an unknown field wake differently", () => {
  const plan = { every: minute, most: 2, when: "now >= 200", until: "now >= 300", next: 100 };
  const m = { ...planned, plan };
  assert.deepEqual(next(m, {}, 50), { do: "wait", wake: 100 });
  assert.deepEqual(next(m, {}, 100), { do: "wait", wake: 200 });
  assert.deepEqual(next(m, {}, 200), { do: "round" });
  assert.equal(next(m, { lastOpen: true }, 250).do, "skip");
  assert.deepEqual(next(m, {}, 300), { do: "close", why: "until" });
  assert.deepEqual(next({ ...m, round: 2 }, {}, 100), { do: "close", why: "most" });
  const unknown = { ...m, plan: { when: "ready" } };
  assert.equal(next(unknown, {}, day).wake, 30 * day + 1);
  assert.equal(next(unknown, {}, 30 * day + 1).do, "drop");
  assert.equal(next(planned, {}, 100).do, "send");
  assert.equal(next({ ...planned, due: 70 }, {}, 70).do, "drop");
  assert.deepEqual(calendar(100, day, 100 + day * 3), { next: 100 + day * 4, skipped: 3 });
});

test("B1 note, notice, decision, answer and result end immediately; an announcement waits for due", () => {
  for (const name of ["note", "notice", "decision", "answer", "result"])
    assert.equal(next(open, ask(name), 2).do, "close", name);
  assert.deepEqual(next(open, ask("announcement"), 2), { do: "wait", wake: day });
  assert.equal(next(open, ask("announcement"), day).do, "close");
});

test("S5 a consumed reminder is never rearmed; the next leader hears only after a second interval", () => {
  const f = ask("question", { silent: true, raiseTo: "editor" });
  assert.equal(next(open, f, 2).wake, 1 + 15 * minute);
  assert.equal(next(open, f, 1 + 15 * minute).do, "remind");
  const reminded = { ...open, plan: { since: 1, reminded: true } };
  assert.equal(next(reminded, f, 1 + 15 * minute).wake, 1 + 30 * minute);
  assert.deepEqual(next(reminded, f, 1 + 30 * minute), { do: "raise", to: "editor" });
  assert.equal(next(reminded, { ...f, raiseTo: null }, 1 + 30 * minute).wake, day);
  assert.equal(next(reminded, { ...f, replies: [{}] }, 1 + 30 * minute).do, "close");
  assert.deepEqual(next({ ...open, due: null }, ask("question"), day), { do: "wait" });
});

test("B1 B8.2 only the last released answer per voice counts; only this question, not the whole thread", () => {
  const rows = ["small", "fast", "small"].map((choice, i) =>
    ({ id: i + 1, data: { choice }, sender: "a", machine: "a", at: 20, re: 7, state: "done" }));
  const other = { ...rows[1], id: 4, machine: "b", sender: "b" };
  const list = answers(7, "once", [other, ...rows.reverse(), { ...other, id: 6, state: "held" },
    { ...other, id: 8, re: 9 }, { ...other, id: 9, sender: "outsider" }], name => name === "outsider" ? null : name);
  assert.deepEqual(list.map(r => [r.id, r.choice]), [[3, "small"], [4, "fast"]]);
});

test("B1 randomized votes close exactly at quorum with a margin, certainty or exhaustion; ties never win", () => {
  let seed = 9;
  const random = n => (seed = (seed * 16807) % 2147483647) % n;
  for (let i = 0; i < 150; i++) {
    const readers = 1 + random(12), need = i % 2 ? readers : random(readers) + 1;
    const replies = Array.from({ length: random(readers + 1) }, () => ({ choice: random(2) ? "fast" : "small" }));
    const facts = ask("vote", { readers, need, replies });
    const diff = replies.reduce((n, v) => n + (v.choice === "fast" ? 1 : -1), 0);
    const valid = diff !== 0 && (replies.length >= need || (need === readers && Math.abs(diff) > readers - replies.length));
    assert.equal(next(open, facts, 2).do === "close", valid || replies.length === readers);
    assert.equal(next(open, facts, day).do, "close");
    assert.equal(outcome(facts).valid, valid);
  }
});

test("Approval one no stops the request; silence is refusal; grace wins over a rule until settlement", () => {
  const f = ask("approval", { need: 3, replies: [{ choice: "yes" }, { choice: "yes" }] });
  assert.equal(next(open, f, 20).do, "wait");
  assert.equal(outcome(f).yes, false);
  f.replies.push({ choice: "no", text: "not yet" });
  assert.equal(next(open, f, 20).do, "close");
  assert.deepEqual(outcome(f), { yes: false, text: "not yet" });
  assert.deepEqual(next(open, { ...f, graceEnd: day + 5000 }, day), { do: "wait", wake: day + 5000 });
  assert.deepEqual(next(open, f, day + 5000), { do: "close", why: "due" });
});

test("B7 relay station caps need, times out and rechecks closure before advancing", () => {
  const f = ask("relay", { need: 2, capacity: 1, here: 0, station: 1, stations: 2 });
  assert.equal(next(open, f, 3).wake, 1 + 30 * minute);
  assert.equal(next(open, f, 1 + 30 * minute).do, "station");
  assert.equal(next(open, { ...f, here: 1 }, 3).do, "station");
  assert.equal(next(open, { ...f, station: 3 }, 3).do, "close");
});

test("B10 consecutive dialogue contributions count once; an objection clears earlier agreement", () => {
  const replies = Array.from({ length: 5 }, () => ({ by: "a", done: true }));
  assert.deepEqual(dialogue(replies, 2), { round: 1, done: 1 });
  replies.push({ by: "b" }, { by: "a", done: true });
  const f = ask("dialogue", { people: 2, rounds: 1, ...dialogue(replies, 2), replies });
  assert.deepEqual([f.round, f.done], [2, 1]);
  assert.equal(next(open, f, 3).do, "close");
  assert.equal(outcome(f).agreed, false);
  replies.push({ by: "b", done: true });
  assert.equal(outcome({ ...f, ...dialogue(replies, 2) }).agreed, true);
});

test("B10 non-answer re does not overwrite votes; relay uses m.data.need; most is in values; calendar clamps negative skipped", () => {
  const voteRows = [
    { id: 1, kind: "answer", data: { choice: "small" }, sender: "a", machine: "a", at: 10, re: 58, state: "done", as: "verify" },
    { id: 2, kind: "note", data: {}, sender: "a", machine: "a", at: 20, re: 58, state: "done" },
  ];
  const res = answers(58, "once", voteRows, n => n);
  assert.deepEqual(res.map(r => [r.id, r.choice, r.as]), [[1, "small", "verify"]]);

  const relayMsg = { state: "open", round: 1, at: 1, due: 1e9, data: { need: 1 }, plan: { since: 1 } };
  const relayFacts = { rules: { way: "line", wait: 1800000, closes: "station > stations" }, here: 1, capacity: 2, station: 1, stations: 2 };
  assert.deepEqual(next(relayMsg, relayFacts, 10), { do: "station" });

  const planMsg = { state: "planned", round: 4, at: 1, plan: { every: 60000, most: 5, until: "round >= most - 1", next: 100 } };
  assert.deepEqual(next(planMsg, {}, 50), { do: "close", why: "until" });

  assert.equal(calendar(1000, 60000, 900).skipped, 0);
});
