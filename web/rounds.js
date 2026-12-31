import { askedOf, calledOf, figureOf, found, goalOf, measured } from "./conditions.js";
import { h } from "./dom.js";
import { explain } from "./legend.js";
import { plain } from "./plain.js";
import { learn, t, translated } from "./say.js";
import { state } from "./store.js";
import { count, listing, money, span } from "./words.js";
import { BUSY } from "./work.js";

learn({
  "Round {n}": "第{n}轮", "Round {n} lacked": "第{n}轮未满足", "until {what} is {goal}": "直到{what}{goal}", "until all conditions hold": "直到全部条件满足", "{n} rounds at most": "最多{n}轮", "Conditions that hold": "满足的条件",
  "If it isn't reached after {n} rounds, it stops and {who} decides.": "{n}轮后仍未达到，就停下来由{who}决定。", "After {n} rounds the best one counts.": "{n}轮后采用其中最好的一轮。", "If it isn't reached after {n} rounds, it ends.": "{n}轮后仍未达到，就此结束。", "the lead": "主管",
  "What a round reached": "一轮的结果", "Gold has reached the goal, orange has not, blue is still being worked on; the dashed line is the goal": "金色已达到目标，橙色未达到，蓝色仍在进行；虚线是目标", "still to come": "尚未开始", "being worked on": "正在进行",
});
explain({ "bar/round": { draw: () => h("span", { class: "rounds sample" }, h("i", { class: "warn", style: "--high: 100%" }), h("i", { class: "good", style: "--high: 55%" })), name: "What a round reached", says: "Gold has reached the goal, orange has not, blue is still being worked on; the dashed line is the goal" } });

/** The limits of the loop that every task is: until, most, else, best, due and budget, wherever the row carries them. */
export const limitsOf = (task) => ({ ...task.spec?.limits, ...Object.fromEntries(["until", "most", "else", "best", "due", "budget"].filter((key) => task[key] !== undefined).map((key) => [key, task[key]])) });
/** The coordinator of its zone is who decides when a loop comes to its end without its goal. */
export const deciderOf = ({ zone }) => state.sessions.values().find((one) => one.role === "coord" && one.zone === zone && !one.ended)?.name;
/** Whether there is a course of rounds to show: one alone is told by the way of the task. */
export const hasRounds = (task) => (task.rounds?.length ?? 0) > 1 || ((task.rounds?.length ?? 0) > 0 && (limitsOf(task).most ?? 0) > 1 && task.type === "module");

/**
 * What the rounds of TASK brought, on one scale: {name, unit, goal, list: [{n, value, tone, …}], most}. The figure is the one that the rule of the loop compares; without
 * one that of the first condition with a limit, then the score, and where nothing was measured how many conditions held.
 */
export function measureOf(task) {
  const { rounds = [], conditions = [], state } = task, { until, best, most } = limitsOf(task), own = [goalOf(until), ...conditions.filter((one) => one.must !== false).map((one) => { const goal = goalOf(one.rule); return goal && { ...goal, of: goal.of.startsWith(one.name + ".") ? goal.of : one.name + "." + goal.of }; }), best && { of: best, unit: "" }].filter(Boolean);
  const goal = own.find(({ of }) => rounds.some((one) => figureOf(one.facts, of) !== undefined)), isScore = !goal && rounds.some((one) => Number.isFinite(one.score));
  const heldIn = (facts) => { const all = Object.values(facts ?? {}).filter((one) => typeof one?.is === "boolean"); return all.length ? [all.filter((one) => one.is).length, all.length] : []; };
  const total = Math.max(conditions.length, ...rounds.map((one) => heldIn(one.facts)[1] ?? 0)), at = (one) => (goal ? figureOf(one.facts, goal.of) : isScore ? one.score : heldIn(one.facts)[0]), last = rounds.at(-1);
  const list = rounds.map((one) => ({ ...one, value: at(one), tone: one.met ? "good" : one === last && one.met !== false && !["done", "dropped", "held"].includes(state) ? "ai" : "warn" }));
  const owner = goal && conditions.find((one) => goal.of.startsWith(one.name + "."));
  return { list, most: Math.max(most ?? 0, rounds.length), unit: goal?.unit ?? (isScore ? "%" : ""), total: goal || isScore ? undefined : total, name: owner ? calledOf(owner) : goal?.of,
    goal: goal?.way ? goal : isScore ? undefined : goal ? undefined : total ? { way: ">=", limit: total, unit: "" } : undefined };
}

/** What the loop is for, in half a sentence: until when, and how often at most. */
export function loopOf(task) {
  const { goal, name, total, most } = measureOf(task);
  return listing([goal && !total ? t("until {what} is {goal}", { what: name, goal: askedOf(goal) }) : t("until all conditions hold"), most > 1 && t("{n} rounds at most", { n: most })]);
}
const ENDS = { hold: "If it isn't reached after {n} rounds, it stops and {who} decides.", accept: "After {n} rounds the best one counts.", drop: "If it isn't reached after {n} rounds, it ends." };
const MANY = 8;
/** What kept a round from the goal: each condition that failed with what was found, or else what its judge wrote. */
export function lackedIn({ facts = {}, lacked = [] }, conditions = []) {
  const failed = conditions.filter(({ name, must }) => must !== false && facts[name]?.is === false).map((one) => { const what = found({ ...one, is: false, facts: facts[one.name] }); return calledOf(one) + (what ? t("{name}: {what}", { name: "", what }) : ""); });
  return failed.length ? failed : lacked.map((one) => plain(translated(one)));
}
/** One bar for each round, from zero, with the goal as a line through all of them: whether it comes nearer or walks in a circle can be seen. */
export function roundsChart(task) {
  const { list, most, unit, goal, total } = measureOf(task), top = 1.14 * Math.max(goal?.limit ?? 0, ...list.map((one) => one.value ?? 0), Number.MIN_VALUE), isMany = most > MANY, share = (value) => (100 * value / top).toFixed(1) + "%";
  const says = (one, own = unit) => (one.value === undefined ? "" : total ? count(one.value) + "/" + count(total) : measured(one.value, own)), took = (one) => one.seconds != null ? 1000 * one.seconds : one.ended && one.at ? one.ended - one.at : undefined;
  // The words of the goal stand where rounds are still to come; otherwise they would lie on a bar, and the heading says them anyway.
  const all = Array.from({ length: most }, (_, i) => list[i] ?? { n: i + 1, isAhead: true, isNow: i === list.length && list.at(-1)?.met === false && BUSY.includes(task.state) }), hasRoom = !total && (most - list.length) / most >= 0.25, ends = ENDS[limitsOf(task).else ?? "hold"] ?? ENDS.hold;
  return h("figure", { class: "rounds" + (isMany ? " many" : ""), style: `--rounds: ${most}` },
    h("div", { class: "rounds-field" },
      all.map((one) => h("div", { key: one.n, class: "round " + (one.isNow ? "ahead now" : one.isAhead ? "ahead" : one.tone), "data-sign": one.isAhead ? null : "bar/round", style: `--high: ${one.isAhead ? "0%" : share(one.value ?? 0)}`, tip: listing([t("Round {n}", { n: one.n }), one.isNow ? t("being worked on") : one.isAhead ? t("still to come") : says(one), took(one) && span(took(one)), one.cost && money(one.cost)]) }, h("b", null, says(one, isMany ? "" : unit)), h("i"))),
      goal ? h("p", { class: "rounds-goal", style: `bottom: ${share(goal.limit)}` }, hasRoom ? h("small", null, askedOf(goal)) : null) : null),
    h("div", { class: "rounds-feet" }, all.map((one) => h("div", { key: one.n, class: one.isAhead && !one.isNow ? "ahead" : null }, h("span", null, isMany ? one.n : t("Round {n}", { n: one.n })), isMany ? null : [took(one) && h("small", null, span(took(one))), one.cost && h("small", null, money(one.cost))]))),
    h("ul", { class: "rounds-lacked" }, list.map((one) => ({ n: one.n, lacks: one.met === false ? lackedIn(one, task.conditions) : [] })).filter(({ lacks }) => lacks.length).slice(-3).map(({ n, lacks }) => h("li", { key: n }, h("span", null, t("Round {n} lacked", { n })), h("p", null, lacks.slice(0, 3).map((one) => h("span", { key: one }, one)), lacks.length > 3 && h("small", null, "+" + count(lacks.length - 3)))))),
    most > 1 && list.length && !list.at(-1).met ? h("figcaption", null, t(ends, { n: most, who: deciderOf(task) ?? t("the lead") })) : null);
}
