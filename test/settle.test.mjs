import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import "./browser.mjs";
import { merge } from "../modules/context/merge.mjs";

const { settled, wordsFor } = await import("../web/settle.js");
const chance = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647, choose = (places, take, words) => new Map(places.map(({ line }) => [line, { take, words }]));

test("W9 what was chosen at each place comes out as if the other version had been in force, whatever two people changed", () => {
  const rnd = chance(8_2026), pick = (list) => list[Math.floor(rnd() * list.length)], WORDS = "reader index line block time level name rights search archive".split(" ");
  const sentence = () => Array.from({ length: 3 + Math.floor(rnd() * 5) }, () => pick(WORDS)).join(" ") + ". ", line = () => (rnd() < 0.2 ? "" : rnd() < 0.3 ? Array.from({ length: 9 }, sentence).join("").trim() : sentence().trim()) + "\n";
  const altered = (lines) => lines.flatMap((one) => (rnd() < 0.15 ? [] : rnd() < 0.2 ? [one, line()] : rnd() < 0.25 ? [one.length > 200 ? one.replace(pick(one.split(". ")), sentence().trim().slice(0, -1)) : line()] : [one]));
  let several = 0, within = 0;
  for (let i = 0; i < 600; i++) {
    const base = Array.from({ length: 2 + Math.floor(rnd() * 9) }, line), [mine, theirs] = [altered(base), altered(base)].map((lines) => lines.join("")), one = merge(base.join(""), mine, theirs), other = merge(base.join(""), theirs, mine), places = one.places ?? [];
    several += places.length > 1;
    within += places.some(({ ends }) => ends.includes(false));
    assert.equal(settled(one.text, places, choose(places, "mine")), one.text);
    assert.equal(settled(one.text, places, choose(places, "theirs")), other.text, "round " + i);
  }
  assert.ok(several > 50 && within > 20, several + " with several places, " + within + " within a line");
});
test("W9 both wordings stand as paragraphs, as rows of one list or as sentences of one line, and one's own takes their place", () => {
  const lines = (mine, theirs) => ({ mine, theirs, ends: [true, true] });
  assert.equal(wordsFor(lines("Everybody reads.", "Guests propose."), { take: "both" }), "Everybody reads.\n\nGuests propose.\n");
  assert.equal(wordsFor(lines("- one", "- two"), { take: "both" }), "- one\n- two\n");
  assert.equal(wordsFor({ mine: "作者能写。", theirs: "访客可以提议。", ends: [false, false] }, { take: "both" }), "作者能写。访客可以提议。");
  assert.equal(wordsFor(lines("", "Only here."), { take: "both" }), "Only here.\n".padStart(12, "\n"));
  assert.equal(wordsFor(lines("a", "b"), { take: "own", words: "c" }), "c\n");
  assert.equal(wordsFor(lines("a", "b"), { take: "own", words: "" }), "");
});
