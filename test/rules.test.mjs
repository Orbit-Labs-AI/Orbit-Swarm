import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import "./browser.mjs";
import { candidate } from "../modules/guard/sets.mjs";
import source from "../core/guard.json" with { type: "json" };

const { patchOf } = await import("../web/rules.js");
/** The rules as the read guard.rules brings them for PATCH, with what somebody changes on the page. */
function page(patch, { scores = {}, off = {}, words = {} }) {
  const dead = new Set(patch.off ?? []), own = structuredClone(source), changed = new Map((patch.rules ?? []).map((one) => [one.id, one])), families = own.families;
  for (const [name, list] of Object.entries(patch.families ?? {})) { const all = new Set(families[name]); for (const word of list) if (word.startsWith("-")) all.delete(word.slice(1)); else all.add(word); families[name] = [...all]; }
  return { patch, families, scores, off, words, rows: own.rules.map((one) => ({ ...one, ...changed.get(one.id), off: dead.has(one.id) })) };
}
const rule = (set, id) => set.rules.find((one) => one.id === id);

test("what somebody changes on the rules is a set that the hub takes, on top of what was changed before", () => {
  const [first, second, third] = source.rules, family = first.near[0], [gone, kept] = source.families[family];
  const one = patchOf(page({}, { scores: { [first.id]: 0.55 }, off: { [second.id]: true }, words: { [family]: [...source.families[family].filter((word) => word !== gone), "leave out"] } })), set = candidate(one);
  assert.deepEqual([rule(set, first.id).score, rule(set, second.id), rule(set, third.id).score], [0.55, undefined, third.score]);
  assert.deepEqual(one.families[family], ["leave out", "-" + gone]);

  // the next change keeps the earlier ones; a rule that is switched off loses its own changes, and a word that was taken away can come back
  const two = patchOf(page(one, { off: { [first.id]: true, [second.id]: false }, words: { [family]: [gone, kept] } })), next = candidate(two);
  assert.deepEqual([rule(next, first.id), rule(next, second.id).score], [undefined, second.score]);
  assert.deepEqual(two.off, [first.id]);
  assert.ok(!two.families[family].includes("-" + gone) && !two.families[family].includes("leave out"));

  // nothing changed is the same set
  assert.deepEqual(patchOf(page(one, {})), one);
});
