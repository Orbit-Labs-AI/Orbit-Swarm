import "./home.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { nodes, speak, wordsIn } from "./browser.mjs";

const { hasRounds, loopOf, measureOf, roundsChart } = await import("../web/rounds.js"), { conditions, goalOf } = await import("../web/conditions.js"), { weighed } = await import("../web/module-page.js"), { wayOf } = await import("../web/task-page.js"), { state } = await import("../web/store.js");
beforeEach(() => { speak("en"); state.sessions.clear(); });

const H = 3_600_000, LIST = [{ name: "unit", by: "command", text: "Unit tests", rule: "failed == 0 and passed >= 12", is: true, facts: { passed: 14, failed: 0 } }, { name: "speed", by: "command", text: "Speed of a query", rule: "speed.p95 < 200ms", is: false, facts: { p95: 230 } }, { name: "clear", by: "agent", who: "dana", text: "Every error says what to do next", must: false }];
const round = (n, p95, more) => ({ n, at: n * H, ended: (n + 1) * H, cost: 5, met: p95 < 200, facts: { unit: { is: true }, speed: { is: p95 < 200, p95 } }, lacked: p95 < 200 ? [] : ["speed: p95 is " + p95], ...more });
const module = (values, limits = {}) => ({ id: "m", type: "module", state: "doing", zone: "core", conditions: LIST, spec: { limits: { until: "speed.p95 < 200ms", most: 4, ...limits } }, rounds: values.map((value, i) => round(i + 1, value)) });
const bars = (tree) => nodes(tree).filter((one) => /^round /.test(one.props?.class ?? "")), high = (one) => parseFloat(/--high: ([\d.]+)%/.exec(one.props.style)[1]), goalAt = (tree) => parseFloat(/bottom: ([\d.]+)%/.exec(nodes(tree).find((one) => one.props?.class === "rounds-goal").props.style)[1]);

test("W8 a course of 1, 4 and 12 rounds is drawn on one scale from zero, with the goal between those that reached it and those that did not", () => {
  for (const values of [[410], [410, 300, 230, 185], [410, 380, 350, 390, 300, 280, 260, 250, 230, 220, 210, 190]]) {
    const task = module(values, { most: Math.max(4, values.length) }), tree = roundsChart(task), all = bars(tree);
    assert.equal(all.length, Math.max(4, values.length));
    values.forEach((value, i) => { assert.ok(Math.abs(high(all[i]) / goalAt(tree) - value / 200) < 0.01); assert.equal(high(all[i]) < goalAt(tree), value < 200); });
    assert.deepEqual(all.map((one) => one.props.class.split(" ")[1]), Array.from(all, (_, i) => i >= values.length ? "ahead" : values[i] < 200 ? "good" : "warn"));
  }
  assert.equal(hasRounds(module([410])), true);
  assert.equal(hasRounds({ ...module([410]), type: "build" }), false, "one round of a task is told by its way");
});
test("W8 the round that is still being worked on is neither missed nor reached", () => {
  const task = module([410, 230]);
  task.rounds[1].met = undefined;
  assert.deepEqual(measureOf(task).list.map((one) => one.tone), ["warn", "ai"]);
  assert.equal(measureOf({ ...task, state: "held" }).list[1].tone, "warn");
});
test("W8 where nothing was measured the picture counts the conditions that hold", () => {
  const facts = (...held) => Object.fromEntries(["a", "b", "c"].map((name, i) => [name, { is: Boolean(held[i]) }])), task = { id: "m", type: "module", state: "doing", conditions: ["a", "b", "c"].map((name) => ({ name })), spec: { limits: { most: 3 } }, rounds: [{ n: 1, met: false, facts: facts(1) }, { n: 2, met: true, facts: facts(1, 1, 1) }] };
  const tree = roundsChart(task);
  assert.match(wordsIn(tree), /1\/3.*3\/3/);
  assert.equal(high(bars(tree)[1]), goalAt(tree));
  assert.equal(loopOf(task), "until all conditions hold, 3 rounds at most");
});
test("W8 the words below the rounds say what happens when they are used up", () => {
  assert.match(wordsIn(roundsChart(module([410]))), /isn't reached after 4 rounds, it stops and the lead decides/);
  state.sessions.set("cora", { name: "cora", role: "coord", zone: "core" });
  assert.match(wordsIn(roundsChart(module([410]))), /it stops and cora decides/);
  assert.match(wordsIn(roundsChart(module([410], { else: "accept" }))), /After 4 rounds the best one counts/);
  assert.doesNotMatch(wordsIn(roundsChart(module([410, 190]))), /isn't reached/);
  assert.equal(loopOf(module([410])), "until Speed of a query is below 200 ms, 4 rounds at most");
});
test("W8 a condition says what was found against what it asks for, and who judges it", () => {
  const words = wordsIn(conditions(LIST));
  assert.match(words, /Unit tests 14 passed Command.*Speed of a query 230 ms, has to be below 200 ms Command.*Every error says what to do next Not judged yet, optional dana/);
  assert.match(wordsIn(conditions([{ name: "r", text: "The rubric", is: false, parts: [{ is: true }, { is: false }] }])), /1 of 2 points hold/);
  speak("zh");
  assert.match(wordsIn(conditions(LIST)), /230毫秒，要低于200毫秒/);
  assert.equal(goalOf("failed == 0 and passed >= 12"), undefined, "two things at once are no line in a picture");
  assert.deepEqual(goalOf("score >= 90%"), { of: "score", way: ">=", limit: 0.9, unit: "%" });
  assert.deepEqual(goalOf("p95 < 0.2s"), { of: "p95", way: "<", limit: 200, unit: "ms" }, "every time is compared in milliseconds");
});
test("W8 a large task moves a module further than a small one, and what was dropped doesn't count", () => {
  assert.deepEqual(weighed([{ state: "done", size: "L" }, { state: "doing", size: "S" }, { state: "waiting" }, { state: "dropped", size: "L" }]), { done: 5, busy: 1, all: 8, n: 3, finished: 1 });
});
test("W8 whoever goes on after he handed in begins the next round", () => {
  const span = (state, at) => ({ state, at: at * H, end: (at + 1) * H, ms: H, by: "ada" }), task = { id: "t", type: "build", state: "doing", attempts: [{ at: 0, by: "ada" }, { at: 2 * H, by: "ada" }], spans: [span("doing", 0), span("handed", 1), span("doing", 2)] };
  assert.deepEqual(wayOf(task).steps.filter((one) => one.kind === "work").map((one) => one.name), ["Round 1", "Round 2"]);
});
