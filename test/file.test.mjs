import "./home.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { nodes, speak, wordsIn } from "./browser.mjs";

const { filePage } = await import("../web/file-page.js"), { lookOf, marks } = await import("../web/versions.js"), { state } = await import("../web/store.js");
let answers = {};
globalThis.fetch = async (address) => { const key = Object.keys(answers).find((one) => address.includes(one)); return Response.json(answers[key] ?? { error: "no such version" }, { status: key ? 200 : 404 }); };
beforeEach(() => { speak("en"); answers = {}; Object.assign(state, { ready: true, owner: true, seq: state.seq + 1 }); });

const TEXT = "---\nstatus: agreed\n---\n# The log\n\nOne record is one line.\n\n## Rights\n\nThe author and the tester write.\n\n## Writing\n\nFirst beside the file.\n";
const version = (n, more) => ({ n, state: "head", by: "ben", why: "Step " + n, at: 1e12 + n * 6e4, ...more });
let id = 0;
const file = (more) => ({ id: ++id, kind: "plan", title: "The log", zone: "core", place: "core:/plans/log.md", version: 9, head: 9, at: 1e12, text: TEXT, readers: [], versions: [version(10, { state: "beside", cause: "clash", base: 7, by: "ada", why: "Guests" }), version(9, { base: 7, other: 8, by: "hub", why: "merged" }), version(8, { state: "taken", went: 9 }), version(7)], ...more });
/** A page asks for what it needs besides the file; it is there with the next drawing. */
async function drawn(a, ref = String(a.id)) { filePage(a, ref); await new Promise((done) => setTimeout(done, 5)); const page = filePage(a, ref); return { ...page, words: wordsIn(page.body).replace(/\s+/g, " "), all: nodes(page.body), head: wordsIn(page.facts) }; }
const having = (all, name) => all.filter((one) => (one.props?.class ?? "").split(" ").includes(name));

test("W9 what two people changed stands side by side where it stands in the text, and everything else once", async () => {
  const a = file({ beside: 1 }), line = TEXT.split("\n").indexOf("The author and the tester write.") + 1;
  answers = { "merge=10": { id: a.id, version: 9, merge: 10, joined: 6, text: TEXT, places: [{ part: "Rights", line, lines: 1, mine: "The author and the tester write.", theirs: "The author writes, guests propose." }] } };
  const page = await drawn(a);
  assert.match(page.words, /One record is one line\. Rights Version 9 The hub, in force The author and the tester write\. Version 10 ada, based on version 7 The author writes, guests propose\..*6 other changes joined by themselves Writing First beside the file\./);
  assert.equal(page.words.split("The author and the tester write.").length, 2, "the wording in force isn't said a second time");
  assert.doesNotMatch(page.words, /status: agreed|The log/, "what the head of the page says is not said again");
  assert.match(page.head, /Version 9.*Version 10 stands beside it, waiting for a choice/);
});
test("W9 every version says what it did and what became of it, also when there are two hundred", async () => {
  const many = Array.from({ length: 200 }, (_, i) => version(200 - i)), page = await drawn(file({ version: 200, head: 200, versions: many }));
  assert.equal(nodes(having(page.all, "versions")[0]).filter((one) => one.tag === "button").length, 200);
  assert.equal(having(page.all, "versions")[0].children.flat().filter((one) => one?.tag === "li").length, 6, "the others lie behind their number");
  const small = await drawn(file({ versions: [version(3, { state: "declined", said: "One is enough" }), version(2, { base: 1 }), version(1, { why: null })], version: 2, head: 2 }));
  assert.match(small.words, /3 Step 3 ben, .* declined 2 Step 2 .* 1 First version/);
});
test("W9 an older version says that it isn't the one in force, and a comparison marks the words that differ", async () => {
  assert.deepEqual([lookOf("12"), lookOf("12@7"), lookOf("12@9~7")].map((one) => [one.file, one.shown, one.against]), [["12", undefined, undefined], ["12", 7, undefined], ["12", 9, 7]]);
  const a = file();
  answers = { "diff=7": { from: 7, to: 9, plus: 1, minus: 1, hunks: [{ part: "Rights", line: 10, rows: [["-", "The author writes."], ["+", "The author and the tester write."]] }] }, "version=7": { ...a, version: 7, text: "# The log\n\nOld words." } };
  assert.match((await drawn(a, a.id + "@7")).words, /This is version 7, not the one in force\..*Old words\./);
  const page = await drawn(a, a.id + "@9~7");
  assert.match(page.words, /Changes from version 7 to version 9.*1 added, 1 removed Rights/);
  assert.deepEqual(nodes(page.body).filter((one) => one.tag === "mark").map(wordsIn), ["writes.", "and the tester write."]);
  assert.deepEqual(marks("同一句话", "同一句"), ["同一句", { ...marks("同一句话", "同一句")[1] }, ""]);
});
test("W9 whoever still goes by an older version stands first and stands out", async () => {
  const page = await drawn(file({ readers: [{ name: "ada", n: 9 }, { name: "cleo", n: 7 }] }));
  assert.match(page.words, /Who uses it 2 cleo still on version 7 ada read version 9/);
});
test("W9 a file with one version and no reader has no empty column", async () => {
  const page = await drawn(file({ versions: [version(9)] }));
  assert.equal(having(page.all, "sided").length, 0);
  assert.doesNotMatch(page.words, /Versions/);
});
