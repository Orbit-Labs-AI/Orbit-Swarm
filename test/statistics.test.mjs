import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel } from "./kernel.mjs";
import { readFigures } from "../modules/stats/figures.mjs";
import { book } from "../modules/usage.mjs";

const hour = 3_600_000;
const writer = { name: "writer", zone: "ui", task: "work", role: "build", account: "one/gpt-6.3-astra", model: "astra" };
const answers = [1, 2, 3, 4].map(n => ({ at: hour + 1000 * n, account: writer.account,
  input: 2 * n, read: 3 * n, write: n, output: 4 * n, cost: n / 10, durationMs: 100 * n }));

test("the hour retains the numeric samples, without conversation text, across commits", t => {
  const hub = kernel(t);
  for (const answer of answers) hub.tx(() => book(hub, writer, [answer]));
  const row = hub.store.get("SELECT * FROM usage");
  assert.deepEqual(JSON.parse(row.samples), answers.map(r => [r.at - hour, r.input, r.read, r.write, r.output, r.durationMs, String(Math.round(r.cost * 1e9)), 2, null, null]));
  assert.equal(row.turns, 4);
  assert.equal(row.cost, 1);
});

test("what a harness doesn't say is unknown and counted as such, never nothing, and each booking says what it was by model", t => {
  const hub = kernel(t), at = hour + 1000, blank = { input: null, read: null, write: null, output: null, cost: null };
  const booked = hub.tx(() => book(hub, writer, [{ at, ...blank, account: "one/gpt-6.3-astra", output: 40 }, { at, account: "one", model: "gpt-6.3-astra", input: 10, read: 30, write: 0, output: 5, cost: 2 }, { at, account: null, model: "own", ...blank }]));
  assert.deepEqual(booked.map(r => [r.model, r.nano]), [["gpt-6.3-astra", null], ["gpt-6.3-astra", 2000000000n], ["own", null]]);
  const { rows } = readFigures(hub, { names: "usage", by: "model" });
  assert.deepEqual(rows.map(r => [r.key, r.input, r.read, r.write, r.output, r.cost, r.uncounted, r.unpriced]), [
    ["gpt-6.3-astra", 10, 30, 0, 45, 2, 1, 1], ["own", 0, 0, 0, 0, null, 1, 1]
  ]);
  const { total } = readFigures(hub, { names: "usage" }), { totals, summary } = readFigures(hub, { names: "window", from: hour, to: hour + 10000 });
  for (const sum of [total, totals]) assert.deepEqual([sum.turns, sum.output, sum.cost, sum.unpriced, sum.uncounted], [3, 45, 2, 2, 2]);
  assert.deepEqual([summary.answerOutput.n, summary.answerTokens.n, summary.cache.n], [2, 1, 1], "an unknown figure is no observation");
});

function history(t) {
  const hub = kernel(t), { task, session, message, receipt, run } = hub.tables;
  const at = n => hour + n * 1000;
  session.add({ ...writer, since: at(0), ended: at(9), state: "closed", context: 62 });
  task.add({ id: "work", number: 1, zone: "ui", kind: "build", owner: "writer", state: "done", created: at(0), finished: at(8), changed: at(8) });
  task.add({ id: "old", number: 2, zone: "ui", kind: "build", state: "done", created: at(-6), finished: at(-4), changed: at(-4) });
  for (const [i, state] of ["waiting", "ready", "doing", "verify", "doing", "verify", "landing", "landing", "done"].entries()) {
    hub.events.add({ at: at(i), kind: "task." + state, ref: "task/work", zone: "ui" });
  }
  hub.events.add({ at: at(4), kind: "session.stuck", level: 2, ref: "session/writer", zone: "ui" });
  message.add({ id: 1, at: at(2), sender: "writer", zone: "ui", to: ["lead"], kind: "question", state: "done", answered: at(6) });
  for (const [reader, seconds] of [["lead", 3], ["other", 8]]) receipt.add({ message: 1, reader, read: at(seconds) });
  run.add({ at: at(4), machine: "mini", task: "work", state: "passed", seconds: 3, zone: "ui" });
  hub.tx(() => book(hub, writer, answers));
  return hub;
}

const range = { from: hour, to: hour + 10000 };

test("equal times in different chapters never mix, even for the same model and zone", t => {
  const hub = history(t);
  hub.store.run("INSERT INTO period(name,start,end) VALUES ('before',?,?)", range.from, range.to);
  book(hub, { ...writer, name: "archived", era: "before" }, [answers[0]]);
  const closed = { period: "before" };
  assert.equal(readFigures(hub, { names: "usage", ...closed }).total.input, 2);
  assert.equal(readFigures(hub, { names: "usage" }).total.input, 20);
  const past = readFigures(hub, { names: "window", ...closed });
  assert.equal(past.totals.tokens, 10);
  assert.equal(past.totals.finished, 0);
  assert.equal(past.totals.messages, 0);
  assert.equal(readFigures(hub, { names: "window", ...range }).totals.tokens, 100);
  assert.equal(readFigures(hub, { names: "window", ...closed }), past);
  hub.store.run("UPDATE period SET start = ?", 2 * hour);
  hub.store.run("UPDATE period SET end = ?", 3 * hour);
  assert.equal(readFigures(hub, { names: "usage", ...closed }).total.input, 2);
  assert.equal(readFigures(hub, { names: "window", ...closed }).totals.tokens, 10);
});

test("the same clock measures task phases, returns, first read, answers, runs and the preceding interval", t => {
  const hub = history(t);
  const { summary, previous, totals, comparison, series } = readFigures(hub, { names: "window", ...range });
  for (const [k, v] of Object.entries({ cycle: 8000, waiting: 2000, working: 2000, verify: 2000, landing: 2000, returns: 1, session: 9000,
    test: 3000, seen: 1000, reply: 4000, context: 62, taskTokens: 100, sessionTokens: 100, taskCost: 1 })) assert.equal(summary[k].mean, v, k);
  assert.equal(previous.cycle.mean, 2000);
  assert.deepEqual([totals.finished, totals.tokens, totals.errors, totals.cost], [1, 100, 1, 1]);
  assert.deepEqual([comparison.model[0].key, comparison.model[0].first, comparison.zone[0].returns], ["astra", 0, 1]);
  assert.equal(Math.max(...series.all.queue), 1);
  assert.equal(Math.max(...series.all.active), 1);
  assert.equal(series.all.active.at(-1), 0);
  assert.deepEqual(readFigures(hub, { names: "series", ...range }).all.tokens, series.all.tokens);
});

test("hourly completions keep partial hours, empty hours, zones and the same filters as the totals", t => {
  const hub = history(t);
  hub.tables.task.add({ id: "another", number: 3, zone: "core", kind: "build", state: "done",
    created: hour, finished: 3 * hour + 1, changed: 3 * hour + 1 });
  hub.tables.message.add({ at: hour + 2000, sender: "writer", zone: "ui", kind: "question", state: "open", to: ["lead"] });
  const args = { from: hour + 1, to: 3 * hour + 2 };
  const { heatmap, totals } = readFigures(hub, { names: "window", ...args });
  assert.equal(totals.unanswered, 1);
  assert.deepEqual([heatmap.start, heatmap.step, heatmap.count], [hour, hour, 3]);
  assert.deepEqual(heatmap.rows.map(r => [r.zone, r.finished]), [["core", [null, null, 1]], ["ui", [1, null, null]]]);
  assert.deepEqual(heatmap.rows[1].tokens, [100, null, null]);
  assert.deepEqual(heatmap.rows[1].sent, [2, null, null]);
  assert.deepEqual(heatmap.rows[1].errors, [1, null, null]);
  assert.ok(readFigures(hub, { names: "window", ...args, to: hour * 100 }).heatmap.count <= 48);
  const ui = readFigures(hub, { names: "window", ...args, zone: "ui", tab: "flow" });
  assert.deepEqual(ui.heatmap.rows.map(r => [r.zone, r.finished]), [["ui", [1, null, null]]]);
  assert.equal(ui.totals.finished, 1);
  assert.equal(readFigures(hub, { names: "window", ...args, tab: "talk" }).totals.unanswered, 1);
});

test("interpolated percentiles, population variance and bin counts use answers, not hourly means", t => {
  const hub = history(t);
  const { summary, series } = readFigures(hub, { names: "window", ...range, by: "model" });
  const s = summary.answerTokens;
  assert.deepEqual([s.n, s.sum, s.min, s.p25, s.median, s.p75, s.p90, s.p95, s.max], [4, 100, 10, 17.5, 25, 32.5, 37, 38.5, 40]);
  assert.ok(Math.abs(s.p99 - 39.7) < 1e-10);
  assert.equal(s.variance, 125);
  assert.equal(s.sd, Math.sqrt(125));
  assert.equal(s.histogram.counts.reduce((a,b) => a + b), s.n);
  assert.equal(summary.turn.mean, 250);
  assert.equal(summary.answerRead.sum, 30);
  assert.equal(series.split.tokens[0].values.reduce((a,b) => a + b), 100);
  assert.equal(series.split.tokens[0].key, "astra");
  const clip = readFigures(hub, { names: "window", from: hour + 2000, to: hour + 4000 });
  assert.deepEqual([clip.totals.tokens, clip.totals.turns, clip.previous.answerTokens.n], [50, 2, 1]);
});

test("the model comparison places answers inside an hour, and charges each task in its own interval", t => {
  const hub = history(t);
  const prior = { ...writer, task: "old", name: "before" };
  book(hub, prior, [{ ...answers[0], at: hour - 5000, cost: 23 }]);
  const short = readFigures(hub, { names: "window", ...range });
  assert.equal(short.previous.taskCost.mean, 23);
  const args = { tab: "models", from: hour, to: hour * 2, by: "model" };
  const late = { ...answers[0], at: hour + 30 * 60000 };
  book(hub, writer, [late]);
  const { all } = readFigures(hub, { names: "series", ...args });
  assert.equal(all.tokens[0], 100);
  assert.equal(all.tokens[30], 10);
});

test("latency and test success look back one hour, and five points of a long time, while counts remain local to each point", t => {
  const h = kernel(t), min = 60000;
  for (const [i, at] of [hour + min, hour + 36 * min].entries()) {
    h.tables.run.add({ at, machine: "here", state: "passed", seconds: 1 + 2 * i });
    h.tables.task.add({ id: "case" + i, number: i + 1, kind: "build", state: "done", tries: i, created: at - 100, finished: at, changed: at });
    h.events.add({ ref: "task/case" + i, at: at - 50, kind: "task.verify" });
  }
  const { all } = readFigures(h, { names: "series", from: hour, to: 4 * hour });
  assert.deepEqual([all.test50[0], all.test50[11], all.test50[12], all.test50[19], all.test50[20]], [1000, 1000, 2000, 2000, 3000]);
  assert.deepEqual([all.success[19], all.success[20], all.success[31], all.success[32]], [.5, 0, 0, null]);
  assert.equal(all.test95[32], null);
  assert.equal(all.finished.reduce((a, b) => a + b), 2);
  assert.equal(all.runs[11], 0);
  const wide = readFigures(h, { names: "series", from: hour, to: 121 * hour }).all;
  assert.deepEqual(wide.test50.slice(0, 6), [2000, 2000, 2000, 2000, 2000, null]);
});

test("the central 98 percent set 24 bin widths, preserving both tails and the raw extrema", t => {
  const h = kernel(t);
  for (let i = 0; i <= 100; i++) {
    const r = { at: hour + i, machine: "here", state: "passed" };
    h.tables.run.add({ ...r, zone: "linear", seconds: i === 100 ? 100000 : i });
    h.tables.run.add({ ...r, zone: "log", seconds: i ** 2 });
  }
  const { min, max, histogram: { bounds, counts, log } } = readFigures(h, { names: "window", ...range, zone: "linear" }).summary.test;
  assert.deepEqual([min, max, bounds[0], bounds.at(-1), log], [0, 100000000, 1000, 99000, false]);
  assert.deepEqual([counts.length, counts[0], counts.at(-1), counts.reduce((a,b) => a+b)], [24, 6, 6, 101]);
  assert.equal(readFigures(h, { names: "window", ...range, zone: "log" }).summary.test.histogram.log, true);
});

test("zone, machine, model and role apply before grouping; the public result contains no account or value", t => {
  const hub = history(t);
  const result = readFigures(hub, { names: "window", ...range, zone: "ui", machine: "here", model: "astra", role: "build" }, { owner: false });
  assert.equal(result.totals.tokens, 100);
  assert.doesNotMatch(JSON.stringify(result), /cost|account|"one"/i);
  assert.throws(() => readFigures(hub, { names: "series", ...range, by: "account" }, { owner: false }), /owner/);
  assert.equal(readFigures(hub, { names: "window", ...range, machine: "mini" }).summary.test.n, 1);
  assert.equal(readFigures(hub, { names: "window", ...range, zone: "other" }).totals.tokens, 0);
  assert.throws(() => readFigures(hub, { names: "window", from: 10, to: 8 }), /range/);
});
