import "./home.mjs";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { nodes, speak, wordsIn } from "./browser.mjs";

const { cells, packed } = await import("../web/hours.js");
const { laid, roomFor, track } = await import("../web/track.js");
const { course, figuresOf, storyOf, wayOf } = await import("../web/task-page.js");
const { balanced, balancedHeights, rowsFor } = await import("../web/tell.js");
beforeEach(() => speak("en"));

test("what was used counts in the stretch of time it belongs to, and an hour that is only known as a whole is spread over its stretches", () => {
  const found = cells([{ at: 5, n: 3, tone: "ai" }, { at: 6, n: 1, tone: "test" }, { at: 40, end: 80, n: 8, tone: "ai" }, { at: 100, n: 2, tone: "ai" }], 0, 100, 5).map(cell => Object.fromEntries(cell));
  assert.deepEqual(found, [{ ai: 3, test: 1 }, {}, { ai: 4 }, { ai: 4 }, { ai: 2 }]);
});

test("what ran at the same time lies in rows of its own, and a row is used again as soon as it is free", () => {
  assert.deepEqual(packed([{ at: 3, end: 5 }, { at: 0, end: 3 }, { at: 1, end: 2 }, { at: 2, end: 4 }]).map(one => [one.at, one.row]), [[0, 0], [1, 1], [2, 1], [3, 0]]);
  assert.equal(Math.max(...packed(Array.from({ length: 40 }, (_, i) => ({ at: i, end: i + 3 }))).map(one => one.row)), 2);
});

test("a step begins where the one before ended, what took longer is longer, and its words always have room", () => {
  const { steps, wide } = laid([["wait", 0, 0], ["work", 1, 60_000], ["work", 1, 9_000_000], ["test", 2, 1]].map(([kind, lane, ms]) => ({ kind, lane, ms })), [{ lane: 0 }]);
  steps.slice(1).forEach((one, i) => assert.deepEqual([one.x, one.from], [steps[i].x + steps[i].wide, steps[i].lane]));
  assert.ok(steps[2].wide > steps[1].wide - 26, "two hours are longer than a minute, the bend aside");
  assert.ok(steps.every(one => one.wide >= 70) && wide > steps.at(-1).x + steps.at(-1).wide);
  assert.equal(roomFor("work", 1e12), 190, "a week doesn't push the others away");
});

test("the way of a task leaves the main line, goes back for each round and joins it again; a lane on which nothing lies is left out", () => {
  const { steps, ahead } = wayOf(task), draw = way => nodes(track({ id: "p", lanes: ["Main line", "Built", "Tested"], ...way }));
  assert.deepEqual(steps.map(one => [one.kind, one.lane, one.name, one.tone]), [["wait", 0, "Waited", "soft"], ["work", 1, "Round 1", "ai"], ["wait", 1, "Waited for a tester", "soft"], ["test", 2, "Sent back", "warn"], ["work", 1, "Round 2", "ai"], ["test", 2, "Passed", "good"], ["join", 0, "Joined", "good"]]);
  assert.deepEqual(ahead, []);
  const all = draw({ pieces: steps, end: "x" }), names = all.find(n => n.props?.class === "way-names").children.map(n => wordsIn(n));
  assert.deepEqual(names, ["Main line", "Built", "Tested"]);
  assert.equal(all.filter(n => n.tag === "button").length, steps.length, "every step can be pressed");
  const open = wayOf({ ...task, state: "waiting", spans: task.spans.slice(0, 1), attempts: [], finished: undefined });
  assert.deepEqual(open.ahead.map(one => [one.lane, one.name]), [[1, "Built"], [2, "Tested"], [0, "Joined"]], "what is still to come");
  const early = wayOf({ ...task, state: "verify", spans: task.spans.slice(0, 3), attempts: task.attempts.slice(0, 1), finished: undefined });
  assert.deepEqual(early.ahead.map(one => one.name), ["Tested", "Joined"], "who waits for a tester has the test before him");
  const plain = wayOf({ ...task, spans: task.spans.slice(0, 2), attempts: task.attempts.slice(0, 1) });
  assert.deepEqual([plain.steps.at(-1).kind, plain.steps.at(-1).lane], ["join", 0], "what is done ends on the main line");
  assert.deepEqual(draw({ pieces: plain.steps, end: "x" }).find(n => n.props?.class === "way-names").children.map(n => wordsIn(n)), ["Main line", "Built"]);
});

const task = {
  id: "paper", type: "build", state: "done", at: 0, started: 4_000_000, finished: 9_000_000, cost: 33.6, needs: ["base"], edges: [{ needs: "base", ready: 3_000_000 }], outgoing: [{ id: "book", began: 9_600_000 }],
  related: [{ id: "base", title: "Cut the pages", state: "done", finished: 3_000_000 }, { id: "book", title: "Bind the book", state: "doing" }],
  spans: [{ state: "waiting", at: 0, end: 4_000_000, ms: 4_000_000 }, { state: "doing", at: 4_000_000, end: 5_000_000, ms: 1_000_000, by: "astra" }, { state: "handed", at: 5_000_000, end: 5_100_000, ms: 100_000 },
    { state: "verify", at: 5_100_000, end: 5_500_000, ms: 400_000, by: "neon" }, { state: "changes", at: 5_500_000, end: 5_600_000, ms: 100_000 }, { state: "doing", at: 5_600_000, end: 7_000_000, ms: 1_400_000, by: "astra-2" },
    { state: "verify", at: 7_000_000, end: 7_500_000, ms: 500_000, by: "opus" }, { state: "landing", at: 7_500_000, end: 9_000_000, ms: 1_500_000 }, { state: "done", at: 9_000_000, end: 9_000_000, ms: 0 }],
  attempts: [
    { at: 4_000_000, end: 5_000_000, ms: 1_000_000, handed: 5_000_000, by: "astra", sessions: [{ name: "astra" }], note: "All pages are read.", returned: 5_500_000, review: { at: 5_100_000, end: 5_500_000, ms: 400_000, by: "neon", passed: false, text: "Two pages are missing.", points: [{ text: "Page 3 is empty." }] } },
    { at: 5_500_000, end: 7_000_000, ms: 1_500_000, handed: 7_000_000, by: "astra-2", sessions: [{ name: "astra-2" }], review: { at: 7_000_000, end: 7_500_000, ms: 500_000, by: "opus", passed: true, text: "All pages are there." }, landing: { at: 7_500_000, end: 9_000_000, ok: true } }],
  landed: { at: 9_000_000, ms: 90_000 }, messages: [{ id: 1, at: 4_100_000, type: "question", from: "astra", to: ["coord"], text: "Which of the two readers may I take for scanned pages?", answered: 4_160_000, thread: null }, { id: 2, at: 4_160_000, type: "result", from: "coord", to: ["astra"], re: 1, text: "Take the second one, it knows both languages." }]
};

test("the course holds every change of state, each in the row of its stage", () => {
  assert.deepEqual(course(task).map(p => [p.stage, p.name, p.tone]), [["Waited", "Waited", "wait"], ["Built", "Built", "work"], ["Waited", "Waited for a tester", "wait"], ["Tested", "Test: sent back", "back"], ["Built", "Reworked", "work"], ["Tested", "Test: passed", "pass"], ["Joined", "Joined the main line", "pass"]]);
  assert.match(course(task)[4].told, /25 min, astra-2$/);
  const held = course({ ...task, spans: [{ state: "doing", part: "lead", at: 0, end: 60_000, ms: 60_000, by: "coord" }] });
  assert.deepEqual(held.map(p => [p.stage, p.name, p.tone]), [["Waited", "With its coordinator", "wait"]], "who coordinates doesn't build");
});

test("the columns of a page end at about the same height, whatever the data; a single long part takes the whole width", () => {
  const side = list => Object.fromEntries(balanced(list.map(([name, weight, side]) => [name, true, weight, undefined, side])));
  assert.deepEqual(side([["story", 30, 0], ["why", 2, 1], ["files", 8, 1]]), { story: 0, why: 1, files: 1 });
  assert.deepEqual(side([["story", 5, 0], ["why", 2, 1], ["done", 6, 1], ["people", 4, 1]]), { story: 0, why: 1, done: 1, people: 0 });
  assert.deepEqual([141, 83, -97, 0, 900, -900].map((over) => rowsFor(over, 39)), [5, 7, 11, 9, 5, 14], "where no division is even, the list of steps is as long as the other column leaves it");
  assert.deepEqual(side([["parts", 20, 0]]), { parts: 0 });
  assert.deepEqual(side([["steps", 9, 0], ["built", 2, 0], ["tested", 3, 0], ["said", 5, 0], ["met", 1, 1], ["kit", 2, 1], ["files", 1, 1]]), { steps: 0, built: 0, tested: 0, said: 1, met: 1, kit: 1, files: 1 }, "what isn't the last of its column may move, as little as needed");
  // #36889: measured heights use exact inter-section gap (no double-counted +3) so core.sync.git-t145-deepseek stays within 20%
  const deepSides = Object.fromEntries(balancedHeights([["Lately", 320, 0], ["Built", 105, 0], ["Spoke", 76, 1], ["Given", 148, 1]], 32));
  assert.deepEqual(deepSides, { Lately: 0, Built: 1, Spoke: 1, Given: 1 });
  // #36889: quality-t74-kimi counts visible steps (32 px/row, 9 shown), growing to 11 rows (~1.2% diff) instead of overshooting to 14
  assert.equal(rowsFor(-69, 32, 9), 11);
});

test("the figures say how it went", () => {
  const said = one => figuresOf(one).map(([name, value]) => name + " " + value);
  assert.deepEqual(said(task), ["Took 1.4 h", "Cost $33.60", "Reworked 1", "Tested 2"]);
  assert.equal(figuresOf(task)[3][2], "Passed the 2nd test");
  assert.deepEqual(said({ ...task, runs: [{ label: "All", passed: 40, failed: 2 }], usage: [{ input: 5, output: 7, read: 100 }] }).slice(1), ["Tokens 112", "Cost $33.60", "Reworked 1", "Checks 40 of 42"]);
  assert.match(said({ ...task, state: "waiting", attempts: [], started: undefined, finished: undefined, cost: 0 }).join(), /^Waits for [^,]+$/);
});

test("the story keeps what one learns from: each attempt, what a test found, a question with its answer, and no change of state", () => {
  const rows = storyOf(task);
  assert.deepEqual(rows.map(row => row.kind), ["attempt", "ask", "test", "attempt", "test"]);
  assert.equal(rows.find(row => row.kind === "ask").answer.id, 2, "an answer may be of any kind");
  const many = storyOf({ ...task, messages: Array.from({ length: 9 }, (_, i) => ({ ...task.messages[0], id: 10 + i, at: 4_100_000 + i })) });
  assert.equal(many.find(row => row.kind === "words").rows.length, 7, "many words on the way are gathered behind their number");
});
