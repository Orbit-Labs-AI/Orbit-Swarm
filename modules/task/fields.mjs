import { fail as refuse } from "../../core/answer.mjs";
import { compile } from "../../core/rule.mjs";
import { beforeRule } from "../repo/conditions.mjs";
import { span } from "../type.mjs";
import { WEIGHT } from "./graph.mjs";

export const CLASSES = ["plain", "known", "open", "hard"];
export const SIZES = Object.keys(WEIGHT);
const lists = new Set(["needs", "makes", "after", "areas", "covers", "tags", "who", "kit", "options", "on", "has", "walls"]);
const plain = new Set(["type", "zh", "goal", "why", "note", "pack", "recommend", "silence", "of", "model", "env", "branch", "into", "with", "repo", "person"]);
const enums = {
  size: SIZES, class: CLASSES, effort: ["low", "medium", "high", "xhigh", "max"],
  else: ["hold", "accept", "drop"], pull: ["none", "draft", "open"], merge: ["merge", "squash", "rebase"]
};
const rules = ["pass", "until", "best", "when", "before"];
const separate = value => value.split(/,(?![^(]*\))/).map(s => s.trim()).filter(Boolean);
const address = s => /^@[^,@\s]+$/.test(s);
const fail = message => refuse("usage", message);

export function budgetOf(text) {
  const budget = {};
  for (const value of text.split(",")) {
    const match = /^(?:\$(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*([kKmM]?)\s*tokens|(\d+(?:\.\d+)?)\s*h)$/.exec(value.trim());
    if (!match) fail("give a budget such as $8, 2M tokens, 6 h");
    const [, cost, tokens, scale, hours] = match;
    const key = cost ? "cost" : tokens ? "tokens" : "hours";
    const n = tokens ? Number(tokens) * ({ k: 1e3, m: 1e6 }[scale.toLowerCase()] ?? 1) : Number(cost ?? hours);
    if (Object.hasOwn(budget, key)) fail("the budget gives " + key + " twice");
    if (!(Number.isFinite(n) && n > 0) || (tokens && !Number.isSafeInteger(n))) fail("invalid budget for " + key);
    budget[key] = n;
  }
  return budget;
}

export function dueAt(value, now) {
  const offset = span(value.replace(/\s+/g, ""));
  if (Number.isSafeInteger(offset) && Number.isSafeInteger(now + offset)) return now + offset;
  const date = /^(\d{4}-\d\d-\d\d)(?:[ T]\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)?)?$/.exec(value);
  if (date && Number.isFinite(Date.parse(value)) && new Date(date[1]).toISOString().startsWith(date[1])) return Date.parse(value);
  fail("give a due date or a duration such as 3 d");
}

function handsOf(value) {
  const people = separate(value), best = people.at(-1) === "best";
  if (best) people.pop();
  const count = people.length === 1 && /^\d+$/.test(people[0]) ? Number(people[0]) : undefined;
  if (count !== undefined ? !(Number.isSafeInteger(count) && count > 0) :
    !people.length || !people.every(address) || new Set(people).size !== people.length)
    fail("hands takes a positive number or distinct addresses and optionally best");
  return { count: count ?? people.length, ...(count == null && { who: people }), best };
}

export function assignLine(task, key, value, at, item = false) {
  if (!item && Object.hasOwn(task.lines, key)) fail(key + " is already on line " + task.lines[key]);
  if (item && key !== "done" && !lists.has(key)) fail("this line does not take a list");
  task.lines[key] ??= at;
  if (key === "done") {
    if (value) {
      task.done.push(value);
      task.sources.push(at);
    }
  } else if (lists.has(key)) {
    const values = separate(value);
    if (key === "who" && !values.every(address)) fail("write an address such as @core/build");
    (task[key] ??= []).push(...values);
  } else if (!value) fail(key + " needs a value");
  else if (plain.has(key)) task[key] = value;
  else if (Object.hasOwn(enums, key)) {
    if (!enums[key].includes(value)) fail(key + " is one of " + enums[key].join(", ") + ", not " + value);
    task[key] = value;
  } else if (rules.includes(key)) {
    if (key === "before") beforeRule(value);
    else compile(value, { gives: key === "best" ? "number" : "flag" });
    task[key] = value;
  } else if (["most", "priority", "issue"].includes(key)) {
    const n = Number(value), max = key === "most" ? 100 : key === "priority" ? 3 : Number.MAX_SAFE_INTEGER;
    const min = key === "priority" ? 0 : 1;
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) fail(key + " takes a whole number from " + min + " to " + max);
    task[key] = n;
  } else if (key === "once" || key === "private") {
    if (!["yes", "no"].includes(value)) fail(key + " takes yes or no");
    task[key] = value === "yes";
  } else if (key === "hands") task.hands = handsOf(value);
  else if (key === "budget") task.budget = budgetOf(value);
  else if (key === "due") {
    dueAt(value, 0);
    task.due = value;
  } else task.data[key] = value;
}

export function blank() {
  return { done: [], needs: [], makes: [], after: [], areas: [], covers: [], lines: Object.create(null), sources: [], data: Object.create(null) };
}

export function readLine(task, line, at, list) {
  const item = /^[-*]\s+(.*)$/.exec(line)?.[1];
  if (item && list) {
    assignLine(task, list, item, at, true);
    return list;
  }
  const match = /^([a-zA-Z][\w-]*|done when):\s*(.*)$/.exec(line);
  if (!match) fail("write a task line such as areas: src/");
  const key = match[1] === "done when" ? "done" : match[1];
  assignLine(task, key, match[2], at);
  return key;
}
