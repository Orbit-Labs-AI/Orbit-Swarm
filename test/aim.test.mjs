import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { next, learn } from "../modules/dispatch/aim.mjs";
import { forecast } from "../modules/dispatch/forecast.mjs";

const hour = 3_600_000;
const work = (id, fields) => ({ id, number: id, size: "M", priority: 2, kind: "build", needs: [], created: 0, ...fields });

test("J2 choices are repeatable, learn by model and task type, and never try a forbidden offer", () => {
  const t = work(1), fast = { model: "f" }, slow = { model: "s" };
  const past = Array.from({ length: 200 }, (_, i) => ({ ...t, model: i % 2 ? "f" : "s", hours: i % 2 ? 0.5 : 3, first: i % 2 }));
  const pick = offers => next({ open: [t], ready: [t], past, now: 0, offers });
  const choice = pick([slow, fast]);
  assert.equal(choice.offer, fast);
  assert.equal(choice.n, 100);
  assert.deepEqual(pick([fast, slow]), choice);
  assert.equal(pick([slow]).offer, slow);
  assert.equal(pick([]), undefined);
  assert.ok(pick([fast]).pass > pick([slow]).pass);
  t.round = 2;
  assert.notEqual(pick([fast]).pass, choice.pass);
  t.kind = "fix";
  assert.equal(pick([fast]).n, 0);
});

test("J2 the price of a model, a downstream deadline, age and a diamond each count", () => {
  const [a, b, c, d, e] = [work(1, { priority: 3 }), work(2, { priority: 1 }), work(3, { needs: [1] }), work(4, { needs: [1] }), work(5, { needs: [3, 4] })];
  const choose = () => next({ open: [a, b, c, d, e], ready: [a, b], now: 0, offers: [{ model: "p", price: 100 }, { model: "q", price: 1 }] });
  assert.equal(choose().offer.model, "q");
  assert.equal(choose().task, b);
  e.due = hour;
  assert.equal(choose().task, a);
  e.due = null;
  a.created = -72 * hour;
  assert.equal(choose().task, a);
});

test("J2 rotate the oldest empty eligible zone, without displacing urgent or overdue work", () => {
  const ready = Array.from("abcdef", (zone, i) => work(i, { zone, since: i * hour }));
  const held = { a: 5, b: 2 }, offers = t => t.zone === "c" ? [] : [{ model: "x" }];
  const choose = () => next({ open: ready, ready, offers, held, places: 8, now: 10 * hour }).task.zone;
  assert.equal(choose(), "d");
  held.d = 1;
  held.b--;
  assert.equal(choose(), "e");
  ready[1].since = -80 * hour;
  assert.equal(choose(), "b");
  ready[0].priority = 0;
  assert.equal(choose(), "a");
});

test("J2 the latest eight can discredit a previously good model, and draws replay by epoch", () => {
  const past = Array.from({ length: 48 }, (_, i) => ({ model: "m", size: "M", hours: 1.4, first: i < 40 }));
  const { alarms, estimate } = learn(past);
  assert.equal(alarms.length, 1);
  const draw = epoch => estimate(work(1, { epoch }), { model: "m" }).pass;
  assert.equal(draw([1,2]), draw([1,2]));
  assert.notEqual(draw([1,2]), draw([2,2]));
});

test("J2 forecast respects dependencies, prices, spread, one offer and cold starts", () => {
  const open = [work(1), work(2, { needs: [1] })], offers = [{ model: "x", price: 2 }];
  const plan = { open, offers, now: 0, places: 2 };
  const cold = forecast(plan);
  assert.equal(cold.known, false);
  assert.ok(cold.hours[0] > 0 && cold.hours[1] > cold.hours[0]);
  const past = Array.from({ length: 10 }, () => ({ ...open[0], model: "x", hours: 1, first: true }));
  const warm = forecast({ ...plan, past });
  assert.equal(warm.known, true);
  assert.deepEqual(warm.dollars, warm.hours.map(h => h * 2));
  assert.deepEqual(warm, forecast({ ...plan, past }));
  assert.throws(() => forecast({ ...plan, open: [work(1, { needs: [1] })] }), /cycle/);
});

test("J2 aim.next() does not starve ready tasks when priority-0 or overdue budgeted task has only unpriced offers", () => {
  const unpriced = { model: "mystery", price: null, hour: null };
  const priced = { model: "known", price: 2 };
  const urgentBudgeted = work(1, { priority: 0, zone: "a", budget: { dollars: 5 } });
  const normal = work(2, { priority: 2, zone: "b" });
  const offers = t => t.id === 1 ? [unpriced] : [priced];
  const pick = next({ open: [urgentBudgeted, normal], ready: [urgentBudgeted, normal], offers, now: 0 });
  assert.equal(pick?.task?.id, 2, "unstartable budgeted priority-0 task must not idle unrelated startable task");

  const overdueBudgeted = work(3, { priority: 2, zone: "a", since: -100 * hour, budget: { dollars: 5 } });
  const pick2 = next({ open: [overdueBudgeted, normal], ready: [overdueBudgeted, normal], offers: t => t.id === 3 ? [unpriced] : [priced], now: 0 });
  assert.equal(pick2?.task?.id, 2, "unstartable overdue budgeted task must not idle unrelated startable task");
});

test("J2 forecast() uses median price for unpriced offers and excludes them under budget.dollars", () => {
  const t = work(1, { budget: { dollars: 10 } });
  const offers = [{ model: "priced", price: 4 }, { model: "unpriced", price: null }];
  assert.throws(() => forecast({ open: [t], offers: [offers[1]], now: 0, places: 1 }), /price/);
  const out = forecast({ open: [t], offers, now: 0, places: 1 });
  assert.ok(out.dollars[0] > 0, "forecast must not price unpriced offers at $0 or pick them under a dollar budget; got " + JSON.stringify(out.dollars));
});

test("S1-05 ready user requests schedule ahead of unstarted priority-2 small tasks, behind priority-0", () => {
  const offers = [{ model: "q", price: 1 }];
  const smallP2 = work(1, { size: "S", priority: 2, zone: "a" });
  const reqP1 = work(2, { kind: "request", size: "M", priority: 1, zone: "b" });
  const urgent = work(3, { size: "L", priority: 0, zone: "a" });
  assert.equal(next({ open: [smallP2, reqP1], ready: [smallP2, reqP1], offers, now: 0 }).task.id, 2);
  assert.equal(next({ open: [smallP2, reqP1, urgent], ready: [smallP2, reqP1, urgent], offers, now: 0 }).task.id, 3);
});
