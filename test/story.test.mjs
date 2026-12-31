// The story of swarm demo: both languages tell the same one, and what one agent writes is what the next one looks for.
import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { languageOf } from "../core/words.mjs";
import { parse, reasoned } from "../modules/task/plan.mjs";
import { quay } from "../surface/crossing.mjs";
import { words as en } from "../surface/story.en.mjs";
import { words as zh } from "../surface/story.zh.mjs";
import { sentences, shape } from "./both.mjs";

const HAN = /\p{Script=Han}/u;

test("the story says the same things in English and in Chinese", () => {
  assert.deepEqual(shape(zh), shape(en));
  const { language, ...said } = zh;
  for (const [at, text] of sentences(said)) assert.match(text, HAN, at);
  for (const [at, text] of sentences(en)) if (HAN.test(text)) assert.match(text, / · /, at + " is Chinese without being a translation");
});

test("both task books ask for the same work", () => {
  const bones = ({ zones, tasks, errors }) => ({ errors, zones: zones.map(zone => zone.id), tasks: tasks.map(({ id, type, priority, areas, tags, budget, covers, until, most, after, done }) =>
    ({ id, type, priority, areas, tags, budget, covers, until, most, after: after.map(one => reasoned(one)[0]), done: done.map(one => one.split(":")[0]) })) });
  for (const book of [words => words.book, words => words.tides.book]) {
    const same = bones(parse(book(en)));
    assert.deepEqual(same.errors, []);
    assert.deepEqual(bones(parse(book(zh))), same);
  }
});

for (const words of [en, zh]) test("what one agent writes is what the next one looks for: " + words.language, () => {
  const [west, east] = words.piers, { quay, tides, vote, desks } = words;
  for (const { from, to } of [quay.ben, quay.cora]) {
    assert.equal(quay.guide.split(from).length, 2, from);
    assert.ok(!quay.guide.includes(to));
  }
  assert.ok(quay.propose.includes(west) && !quay.propose.includes(east), "the proposed answer names one pier");
  assert.ok(words.piers.every(name => !tides.windows[0].includes(name) && tides.windows[1].includes(name)), "only the second board names both piers");
  assert.match(vote.call, /#\{n\}/);
  assert.match(words.chart.seen, new RegExp(west + "[^]*" + east));
  for (const [zone, rows] of Object.entries(desks)) assert.equal(new Set(rows.map(([title]) => title)).size, 7, zone);
});

test("pilot goes by the person's answer, whatever else reaches him with it", () => {
  for (const words of [en, zh]) {
    const [west, east] = words.piers, note = "[#17] from ada, note, to @pilot\n| " + words.quay.boarding, answers = text => note + "\n\n[#31] from user, answer, to @pilot\n| " + text;
    assert.ok(note.includes(east));
    const asked = [];
    quay((...a) => asked.push(a), { name: "pilot" }, words, "", 1);
    const askCmd = asked.find(a => a[0] === "ask");
    assert.ok(askCmd.includes("--option") && askCmd.includes("--recommend") && askCmd.includes("--because"), "pilot asks with structured options, tradeoffs and recommendation");
    for (const [text, pier] of [
      [words.quay.propose, west],
      [words.quay.choices[0][0], west],
      [words.quay.choices[1][0], east],
      [east, east],
      [`${west}, not ${east}`, west],
      ["Chosen: bay, of bay and cove.", west],
      ["Chosen: cove, of bay and cove.", east],
      [words.language === "zh" ? "你来定。" : "You decide.", west]
    ]) assert.equal(quay(() => {}, { name: "pilot" }, words, answers(text), 2), words.quay.walk.replace("{pier}", pier));
    assert.equal(quay(() => {}, { name: "pilot" }, words, note, 2), words.quay.known);
  }
});

test("the story speaks the language of the system", () => {
  for (const [env, language] of [[{ SWARM_LANG: "zh-CN", LANG: "en_US.UTF-8" }, "zh"], [{ SWARM_LANG: "en", LC_ALL: "zh_CN.UTF-8", LANG: "zh_CN.UTF-8" }, "en"], [{ LANG: "zh_CN.UTF-8" }, "zh"], [{ LANG: "zh" }, "zh"], [{ LC_MESSAGES: "zh_TW.UTF-8", LANG: "en_US.UTF-8" }, "zh"], [{ LC_ALL: "en_US.UTF-8", LANG: "zh_CN.UTF-8" }, "en"], [{ LANG: "C.UTF-8" }, "en"], [{ LANG: "zha_CN.UTF-8" }, "en"]])
    assert.equal(languageOf(env), language, JSON.stringify(env));
});
