import { h } from "./dom.js";
import { sign } from "./icons.js";
import { gist } from "./plain.js";
import { learn, t, translated } from "./say.js";
import { actor, find, go, testCounts, whoIs } from "./tell.js";
import { count, listing, span } from "./words.js";

learn({
  "{value}, has to be below {limit}": "{value}，要低于{limit}", "{value}, has to be above {limit}": "{value}，要高于{limit}", "{value}, {limit} at most": "{value}，不能超过{limit}", "{value}, {limit} at least": "{value}，不能少于{limit}", "{value}, has to be {limit}": "{value}，要等于{limit}",
  "below {limit}": "低于{limit}", "above {limit}": "高于{limit}", "{limit} at most": "不超过{limit}", "{limit} at least": "不少于{limit}", "exactly {limit}": "等于{limit}",
  Command: "命令", "A person": "由人判断", "The author": "作者自查", "Not judged yet": "还没有判断", optional: "加分项", "{n} of {all} points hold": "{all}项中满足{n}项", "Being judged": "正在判断",
  "{n} required": "{n}条必须满足", "{n} required, {more} optional": "{n}条必须满足，{more}条加分", "{n} optional": "{n}条加分",
});

/** The units that a rule may name (core/rule.mjs): it compares every time in milliseconds and every percentage as a share of 1. */
const UNITS = { ms: [1, "ms"], s: [1e3, "ms"], min: [6e4, "ms"], h: [36e5, "ms"], d: [864e5, "ms"], "%": [0.01, "%"], "": [1, ""] };
const LIMIT = /^\s*([\w-]+(?:\.[\w-]+)*)\s*(<=|>=|<|>|==)\s*(-?\d+(?:\.\d+)?)\s*(%|ms|s|min|h|d)?\s*$/;
/** A rule that compares one figure with one number: {of, way, limit, unit}, the limit in what it is compared in. Other rules are no line that one could draw. */
export function goalOf(rule) {
  const [, of, way, limit, unit = ""] = LIMIT.exec(rule ?? "") ?? [];
  return of && { of, way, limit: +(Number(limit) * UNITS[unit][0]).toPrecision(12), unit: UNITS[unit][1] };
}
/** A figure by its path in what was found: speed.p95. */
export const figureOf = (facts, path) => { const value = path.split(".").reduce((all, key) => all?.[key], facts); return Number.isFinite(value) ? value : undefined; };
export const measured = (value, unit = "") => (unit === "ms" ? span(value) : unit === "%" ? count(100 * value) + "%" : Number.isInteger(value) ? count(value) : String(+value.toPrecision(3)));
const FOUND = { "<": "{value}, has to be below {limit}", ">": "{value}, has to be above {limit}", "<=": "{value}, {limit} at most", ">=": "{value}, {limit} at least", "==": "{value}, has to be {limit}" };
const ASKED = { "<": "below {limit}", ">": "above {limit}", "<=": "{limit} at most", ">=": "{limit} at least", "==": "exactly {limit}" };
export const askedOf = ({ way, limit, unit }) => t(ASKED[way], { limit: measured(limit, unit) });

const RESULT = { pass: true, fail: false };
/**
 * The conditions of a TASK with how each stands: by the verdicts of its PROOF, before there is one by what its last round found. An old record has only sentences, and the
 * test judged all of them at once; that test then stands for each.
 */
export function judged(task, proof) {
  const { conditions: own, spec = {}, attempts = [], rounds = [], state } = task, review = attempts.at(-1)?.review, last = rounds.at(-1)?.facts ?? {}, passed = ["done", "landing"].includes(state) || review?.passed === true;
  const list = own?.length ? own : (spec.done ?? (spec.expected ? [spec.expected] : [])).map((text) => ({ name: text, text, by: "agent" }));
  return list.map((one) => {
    const votes = proof?.verdicts?.filter((vote) => vote.name === one.name && !vote.void) ?? [], vote = votes.findLast(({ result }) => result === "fail") ?? votes.at(-1), before = last[one.name];
    if (vote) return { ...one, is: RESULT[vote.result], facts: { ...vote.facts, text: vote.text || undefined }, judge: vote.how === "command" ? undefined : vote.by, run: vote.run };
    if (before?.is !== undefined) return { ...one, is: before.is, facts: before };
    return passed && !spec.sheet ? { ...one, is: true, judge: review?.by } : one;
  });
}

/** What a condition is called: its sentence, or its name as one writes it. */
export const calledOf = (one) => translated(one.text) || one.title || one.name.replaceAll("_", " ").replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
/** What was found for a condition, against what it asks for. */
export function found({ is, rule, facts = {}, must, parts }) {
  const goal = goalOf(rule), value = goal && (figureOf(facts, goal.of) ?? figureOf(facts, goal.of.slice(goal.of.indexOf(".") + 1))), held = parts?.filter((one) => one.is).length ?? facts.held;
  if (is === undefined || is === null) return listing([t("Not judged yet"), must === false && t("optional")]);
  if (facts.passed != null) return testCounts(facts);
  if (value !== undefined) return is ? measured(value, goal.unit) : t(FOUND[goal.way], { value: measured(value, goal.unit), limit: measured(goal.limit, goal.unit) });
  if (held != null) return t("{n} of {all} points hold", { n: count(held), all: count(parts?.length ?? facts.points) });
  return facts.text ? gist(translated(facts.text), { find, room: 110 })[0] : "";
}
const judgeOf = ({ by, who, judge }) => { const name = judge ?? who; return name && name !== "hub" ? [whoIs(name) ? actor(name) : name] : t({ command: "Command", person: "A person", self: "The author", rubric: "Tester", agent: "Tester", hub: "The hub" }[by] ?? "Tester"); };

/** How many conditions have to hold and how many only add to it. */
export function asked(list) {
  const plus = list.filter((one) => one.must === false).length, must = list.length - plus;
  return plus && must ? t("{n} required, {more} optional", { n: count(must), more: count(plus) }) : plus ? t("{n} optional", { n: count(plus) }) : t("{n} required", { n: count(must) });
}
/** What has to be true before something counts as done: how each stands, what was found, and who judges it. A click on one that a command judged opens that run. */
export const conditions = (list, { isJudging = false } = {}) => h("ul", { class: "proof" }, list.map((one, i) => {
  const isOpen = one.is === undefined || one.is === null, what = found(one), title = calledOf(one);
  return h("li", { key: one.name ?? i, class: one.is === false ? "missed" : null }, sign(isOpen ? (isJudging ? "verify" : "waiting") : one.is ? "passed" : "bad"),
    h("div", null, one.run ? go("run/" + one.run, title, "name") : h("b", { class: "name", tip: one.command }, title), what ? h("small", { tip: one.facts?.text }, what) : null), h("small", { class: "judge" }, judgeOf(one)));
}));
