import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { firstSentence, gist, partsOf, plain, readable, routine, sentence } from "../web/plain.js";

const find = n => n === 12 ? { id: "paper", title: "Read a PDF" } : undefined;

test("people and tasks are links to names, not identifiers or commands", () => {
  assert.deepEqual(partsOf("@Neon checked [T12] and `T12`.", find), [
    { text: "Neon", ref: "session/Neon" }, { text: " checked " }, { text: "“Read a PDF”", ref: "task/paper" },
    { text: " and " }, { text: "“Read a PDF”", ref: "task/paper" }, { text: "." }
  ]);
  assert.equal(plain("[core-s1] @Astra fixed T12 in web/page-count.js:71.", find), "Astra fixed “Read a PDF” in page count.");
  assert.equal(plain("Ask @lead-7-2 about missing pages."), "Ask lead-7-2 about missing pages.");
  assert.equal(plain("A new question [why not now?]"), "A new question [why not now?]");
  assert.equal(plain("The list keeps its place (T12).", find), "The list keeps its place (“Read a PDF”).");
  assert.equal(plain("core-t1-play loaded T12 “Read a PDF” with 6 tasks.", find), "core-t1-play loaded “Read a PDF” with 6 tasks.");
  assert.equal(plain("The list keeps its place (T99, T98)."), "The list keeps its place.", "a task that nobody knows leaves no empty brackets behind");
});

test("technical scaffolding goes away without changing the reported result", () => {
  assert.equal(plain("Commit 1234abc on branch ui/fix-2: two of nine checks failed."), "two of nine checks failed.");
  assert.equal(plain("Fixed (a4567be).\n$ git checkout ui/new\nStill slow."), "Fixed.\nStill slow.");
  assert.equal(plain("Passed `node --test cases.mjs` on f162cb6c010b4fa963c1341eb76a4c208c8b7116."), "Passed.");
  assert.equal(plain("Checks: 7 passed.\n```js\nthrow new Error()\n```"), "Checks: 7 passed.");
  assert.equal(plain("Open /Users/me/docs/check-list.md, not src/checkList.ts:31:2."), "Open check list, not check list.");
  assert.equal(plain("getData(row) failed. Try again."), "It failed. Try again.");
  assert.equal(plain("The job stopped after 12345678 bytes at 18:22."), "The job stopped after 12345678 bytes at 18:22.");
  assert.equal(plain("已提交 14ab7d4，修复 `src/a.ts`。"), "已提交，修复 a。");
  assert.equal(plain("9/12 tests passed on macOS. No change in OpenAI."), "9/12 tests passed on macOS. No change in OpenAI.");
  assert.equal(plain("Next: swarm task hand T12 \"done\""), "Next");
  assert.equal(plain("Git carries notes too"), "Git carries notes too");
  assert.equal(plain("tools/import.mjs:1 yes. Rerun it; keep the original."), "yes. Rerun it; keep the original.");
  assert.equal(plain("The report (#312) is available."), "The report is available.");
  assert.equal(plain(""), "");
});

test("what is left of a sentence is mended, and what says nothing gives way to what does", () => {
  assert.equal(plain("All five #16352 review blockers on `core/erase-shared` are fixed at clean SHA `0ee403fdeffb` (base `core/noon-next` `d68446f656b1`)."), "All five review blockers are fixed.");
  assert.equal(plain("On core/noon-next with core/one-load, commit 5b581c0a9b1c"), "On the main line with one load");
  assert.equal(plain("Its work is on ui/own-frame and comes home with it, 4d27db3e13"), "Its work is on own frame and comes home with it");
  assert.equal(gist("@lead @coord-core-8 Good. Nine of the ten pages are read; the last one is empty.")[0], "Nine of the ten pages are read; the last one is empty.");
  const [lead, rest] = gist("The index is ready. It took nine minutes for all ten thousand notes in the large vault.", { room: 30 });
  assert.deepEqual([lead, rest], ["The index is ready.", "It took nine minutes for all ten thousand notes in the large vault."]);
});

test("the first sentence folds at prose, not at decimals, names or file extensions", () => {
  assert.deepEqual(firstSentence("8.5% failed. Repeated the test!"), ["8.5% failed.", "Repeated the test!"]);
  assert.deepEqual(firstSentence("文件已更新。还差两页。"), ["文件已更新。", "还差两页。"]);
  assert.deepEqual(firstSentence("No punctuation\nMore information"), ["No punctuation", "More information"]);
  assert.deepEqual(firstSentence("Just one step"), ["Just one step", ""]);
});

test("the same event reads as a localized sentence; informative text, warnings and details never disappear in routine counts", () => {
  const t = (s, values) => (s === "{who} finished {title}" ? "{who} 已完成 {title}" : s).replace(/\{(\w+)\}/g, (_, key) => values[key]);
  assert.equal(sentence({ data: { say: "{who} finished {title}", who: "Astra", title: "T12" } }, t, find), "Astra 已完成 “Read a PDF”");
  assert.equal(sentence({ text: "T12 failed twice. It needs a fix." }, t, find), "“Read a PDF” failed twice.");
  assert.equal(sentence({ kind: "session.idle", ref: "session/writer" }, t), "writer: Paused");
  const e = { kind: "task.verify", text: "judges it" };
  assert.ok(routine(e));
  assert.ok(routine({ kind: "limit.sample", text: "" }), "a measurement says nothing by itself");
  assert.ok(routine({ ...e, data: { routine: true, say: "{who} started" } }));
  for (const extra of [{ more: true }, { level: 2 }, { text: "Two failures" }]) assert.ok(!routine({ ...e, ...extra }));
  assert.doesNotMatch(sentence({ kind: "hub.unknown" }, t), /hub\.unknown/);
});

test("a document keeps its names in code, without the folders before them; the number of a commit goes", () => {
  assert.equal(readable("The version in `orbit/manifest.json` is `1.15.0`, joined as `7c86159`."), "The version in `manifest.json` is `1.15.0`, joined as.");
  assert.equal(readable("| File | Holds |\n| --- | --- |\n| `web/plain.js` | words |"), "| File | Holds |\n| --- | --- |\n| `plain.js` | words |");
});

test("S5-08 plain keeps PascalCase names like RangeError, distinguishes test files, and strips wildcard zone mentions", () => {
  assert.equal(plain("Use RangeError for non-finite inputs."), "Use RangeError for non-finite inputs.");
  assert.equal(plain("Avoid roundCurrency in prose but keep TypeError."), "Avoid in prose but keep TypeError.");
  assert.equal(plain("Areas: src/percent.mjs, test/percent.test.mjs"), "Areas: percent, percent test");
  assert.equal(gist("@ledger/* Check the percent formatter.")[0], "Check the percent formatter.");
});
