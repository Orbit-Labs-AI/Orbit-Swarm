import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { speak } from "./browser.mjs";

const { PATTERNS, fromHub, refusal, wordsOfHub } = await import("../web/hub-words.js"), { saidRow, wordsOf } = await import("../web/said.js"), { state } = await import("../web/store.js");
await import("../web/log-view.js");
state.who = { person: "user" };
state.tasks.set("t12", { id: "t12", n: 12, title: "Undo a deletion", zh: "撤销删除", state: "doing" });
const inBoth = (text) => ["en", "zh"].map((language) => { speak(language); return wordsOfHub(text); });

test("each sentence of the hub that the page knows is one that the hub writes", () => {
  const all = ["core", "modules"].flatMap((folder) => fs.readdirSync(folder, { recursive: true }).filter((file) => file.endsWith(".mjs")).map((file) => fs.readFileSync(path.join(folder, file), "utf8"))).join("\n").replaceAll("\\n", "\n").replaceAll('\\"', '"');
  const pieces = (pattern) => pattern.split(/\{\w+\}|[^\w ,'-]+|\b1 task/).map((part) => part.trim()).filter((part) => part.length > 5);
  assert.deepEqual(PATTERNS.filter((pattern) => pieces(pattern).some((part) => !all.includes(part))), []);
});

test("what the hub tells somebody is read in his language, without commands, keys and what is written for programs", () => {
  assert.deepEqual(inBoth("Please answer #155: swarm thread 155"), ["Please answer #155.", "请答复 #155。"]);
  assert.deepEqual(inBoth("ada has not received #9; notified user."), ["ada has not received #9; notified you.", "ada 没有收到 #9，已通知你。"]);
  assert.deepEqual(inBoth("T12 has not moved. What is blocking it?"), ["“Undo a deletion” has not moved. What is blocking it?", "“撤销删除”没有进展，受阻于什么？"]);
  assert.deepEqual(inBoth("circle: 3 of 3 (#12: Which mark for the ramp?) — It remains clear on a small chart."), [
    "circle: 3 of 3 (#12: Which mark for the ramp?) — It remains clear on a small chart.",
    "circle：3 / 3 票（#12：Which mark for the ramp?）—— It remains clear on a small chart."
  ]);
  assert.deepEqual(inBoth("circle: 2 of 3, square 1 (#12: Which mark (v2)?) — Better (small)."), [
    "circle: 2 of 3, square 1 (#12: Which mark (v2)?) — Better (small).",
    "circle：2 / 3 票，square 1 票（#12：Which mark (v2)?）—— Better (small)."
  ]);
  assert.deepEqual(inBoth("No clear result in time: Splitter 2, Reader 1 (#7: Which parser?)"), [
    "No clear result in time: Splitter 2, Reader 1 (#7: Which parser?)",
    "到期没有明确结果：Splitter 2，Reader 1（#7：Which parser?）"
  ]);
  assert.deepEqual(inBoth("No votes in time (#7: Which parser?)"), [
    "No votes in time (#7: Which parser?)",
    "到期无人投票（#7：Which parser?）"
  ]);
  assert.deepEqual(inBoth("Approved (#15: Release v2?) — All checks passed."), [
    "Approved (#15: Release v2?) — All checks passed.",
    "已批准（#15：Release v2?）—— All checks passed."
  ]);
  assert.deepEqual(inBoth("Not approved in time (#15: Release v2?)"), [
    "Not approved in time (#15: Release v2?)",
    "到期未批准（#15：Release v2?）"
  ]);
  assert.deepEqual(inBoth("Agreed after 2 rounds (#18: Split parser?) — Keep reader separate."), [
    "Agreed after 2 rounds (#18: Split parser?) — Keep reader separate.",
    "2 轮后达成一致（#18：Split parser?）—— Keep reader separate."
  ]);
  assert.deepEqual(inBoth("Time up without agreement after 3 rounds (#18: Split parser?)"), [
    "Time up without agreement after 3 rounds (#18: Split parser?)",
    "3 轮后到期，未达成一致（#18：Split parser?）"
  ]);
  assert.deepEqual(inBoth("Relay complete: 2 parts in A5@1, skipped bob (#20: Release notes)\nben: Verified labels."), [
    "Relay complete: 2 parts in A5@1, skipped bob (#20: Release notes)\nben: Verified labels.",
    "接力完成：共 2 段，见 A5@1，已跳过 bob（#20：Release notes）\nben: Verified labels."
  ]);
  assert.deepEqual(inBoth("Relay ended with no replies, skipped ada, ben (#20: Release notes)"), [
    "Relay ended with no replies, skipped ada, ben (#20: Release notes)",
    "接力结束，无人回复，已跳过 ada, ben（#20：Release notes）"
  ]);
  assert.deepEqual(inBoth("Announcement ended (#24: Trunk closed until Friday.)"), [
    "Announcement ended (#24: Trunk closed until Friday.)",
    "公告已结束（#24：Trunk closed until Friday.）"
  ]);
  assert.deepEqual(inBoth("No answer in time (#22: Which version?)"), [
    "No answer in time (#22: Which version?)",
    "到期未获答复（#22：Which version?）"
  ]);
  assert.deepEqual(inBoth("Timed out with 1 of 3 answers (#22: Which version?) — Version 2."), [
    "Timed out with 1 of 3 answers (#22: Which version?) — Version 2.",
    "已到期，收到 1 / 3 份答复（#22：Which version?）—— Version 2."
  ]);
  assert.deepEqual(inBoth("Schedule finished after 6 rounds (#26: Is the build through?) — Approved: All green."), [
    "Schedule finished after 6 rounds (#26: Is the build through?) — Approved: All green.",
    "定时消息已完成全部 6 轮（#26：Is the build through?）—— 已批准：All green."
  ]);
  assert.deepEqual(inBoth("Schedule ended before sending (#26: Is the build through?)"), [
    "Schedule ended before sending (#26: Is the build through?)",
    "定时消息在发出前已结束（#26：Is the build through?）"
  ]);
  assert.deepEqual(inBoth("Closed (#30: Custom check) — score: 95"), [
    "Closed (#30: Custom check) — score: 95",
    "已结束（#30：Custom check）—— score: 95"
  ]);
  state.tasks.set("core-1", { id: "core-1", n: 1, title: "Harbour map", state: "doing" });
  const loaded = { id: 88, type: "notice", from: "hub", to: ["@lead"], at: 1, text: "core-t1-play loaded T1 “Harbour map” with 6 tasks." };
  assert.deepEqual(["en", "zh"].map((language) => { speak(language); return wordsOf(loaded); }), [
    "core-t1-play planned “Harbour map” as 6 tasks.",
    "core-t1-play 已规划“Harbour map”，共 6 个任务。"
  ]);
  speak("zh");
  const rendered = saidRow({ id: 89, type: "notice", from: "hub", to: ["@ada"], at: 1, text: "circle: 3 of 3 (#12: Which mark for the ramp?) — It remains clear." }, { now: 1, tell: () => "now" });
  assert.equal(rendered.children[0].children[0], "调度服务");
  assert.equal(rendered.children[2].children.at(-1), "circle：3 / 3 票（#12：Which mark for the ramp?）—— It remains clear.");
  assert.deepEqual(inBoth("from user, answer to N4, for T12\n| Keep the small one\n| but with its tests\nChosen: small, of small and fast., and stands in A3."), ["You answered: Keep the small one, but with its tests", "你答复：Keep the small one，but with its tests"]);
  assert.deepEqual(inBoth("The clock of the server jumped by 10 h. A repair agent will investigate and verify the remedy."), ["The clock of the server jumped by 10 h. A repair agent will investigate and verify the remedy.", "服务器的时钟跳变了 10 小时。将指派 Agent 排查并验证修复结果。"]);
  assert.deepEqual(inBoth("The hub could not finish an operation. The coordinator will review the blocked repair."), ["The hub could not finish an operation. The coordinator will review the blocked repair.", "调度服务未能完成操作。协调员将复查受阻的修复工作。"]);
  assert.deepEqual(inBoth("Nobody has taught this one to the page"), Array(2).fill("Nobody has taught this one to the page"));
  speak("en");
  assert.deepEqual(fromHub("No answer to #9 yet. Ask T12"), [{ text: "No answer to " }, { text: "#9", ref: "message/9" }, { text: " yet. Ask " }, { text: "“Undo a deletion”", ref: "task/t12" }]);
});

test("a refusal says why in the language of the reader; one that nobody has translated stays as it is", () => {
  speak("zh");
  assert.equal(refusal("not every reader can open that file"), "有收件人无权打开附件。");
  assert.equal(refusal("nobody is called @nobody; near: @ada, @ben"), "没有名为 @nobody 的收件人，相近的有 @ada, @ben。");
  assert.equal(refusal("user settled N4: Keep the small one. To change that: swarm settle N4 … --instead"), "你已经答复：Keep the small one");
  assert.match(refusal("The peer certificate does not match. Check the code on that machine."), /证书/);
  assert.match(refusal("price rests since 12:00 (paused): swarm extension show price"), /price 自 12:00 起休眠/);
  assert.match(refusal("not every reader can see core-1; change the readers or grant access"), /并非所有收件人都能看到 core-1/);
  assert.equal(refusal("something quite new"), "something quite new");
  speak("en");
  assert.equal(refusal("wait for the step or use --now"), "It is in the middle of a step.");
  assert.equal(refusal("choose a future deadline"), "choose a future deadline.");
  assert.equal(refusal("there is no halt #999999"), "There is no halt #999999.");
  speak("zh");
  assert.equal(refusal("there is no halt #999999"), "没有编号为 #999999 的暂停。");
  assert.equal(refusal("there is no task type task/no-such-type-zzz (swarm type list --board task)"), "没有任务类型 task/no-such-type-zzz（运行 swarm type list --board task 查看）。");
  assert.equal(refusal("there is no notice type notice/bogus-type-xyz (swarm type list --board notice)"), "没有通知类型 notice/bogus-type-xyz（运行 swarm type list --board notice 查看）。");
  assert.equal(refusal("there is no task type task/bad"), "没有任务类型 task/bad。");
  assert.equal(refusal("there is no notice type notice/bad"), "没有通知类型 notice/bad。");
  assert.equal(refusal("there is no task T99 (swarm task list)"), "没有这个任务。");
  assert.equal(refusal("there is no notice N99"), "这一项已不存在。");
});

test("S4-05 & S5-08 hub notices, refusals, wildcard mentions, and plan leads localize cleanly", async () => {
  const { leadOf } = await import("../modules/context/views.mjs");
  const { paperTitle } = await import("../web/task-page.js");
  speak("zh");
  assert.match(refusal("only the local owner may do this"), /只有本机所有者/);
  assert.match(refusal("only the local owner may answer"), /只有本机所有者/);
  assert.match(wordsOfHub("no active coordinator or lead for @lead (#8)"), /没有活跃的协调员或总管.*#8/);
  assert.match(wordsOfHub("no active coordinator in core for @core/coord (#12)"), /隔离分区 core .*#12/);
  assert.equal(wordsOf({ id: 91, from: "user", to: ["@ledger/*"], text: "@ledger/* Check percent formatting." }), "Check percent formatting.");
  assert.equal(leadOf("# 海港地图\n## core: 地图\n### coastline: 印出海港地图\nwhy: 地图上的距离和标注要一起改。", "plan"), "海港地图");
  assert.equal(leadOf("## ledger: Ledger kit\n### percent: Add percent formatter\nareas: src/percent.mjs, test/percent.test.mjs", "plan"), "Add percent formatter");
  assert.equal(paperTitle({ title: "Plan", lead: "areas: src/percent.mjs, test/percent.test.mjs" }), "范围：percent, percent test");
  const { taskPage } = await import("../web/task-page.js");
  const { nameOf } = await import("../web/parts.js");
  const { clusterChoice } = await import("../web/parted.js");
  const { wordsIn } = await import("./browser.mjs");
  const donePage = taskPage({ id: "t2", n: 2, type: "request", state: "done", title: "把地图比例尺放大一倍。", spec: { said: "All parts of “把地图比例尺放大一倍。” are done." }, attempts: [{ at: 1, by: "hub", note: "All parts of “把地图比例尺放大一倍。” are done." }] });
  const doneText = wordsIn(donePage.body);
  assert.match(doneText, /各个部分已全部完成/);
  assert.doesNotMatch(doneText, /All parts of/);
  assert.equal(nameOf("Resolve: The provider is overloaded: core-coord-play"), "修复：服务商过载：core-coord-play");
  assert.equal(nameOf("Resolve: The hub could not finish an operation: reclaimed"), "修复：调度服务未能完成操作：已回收");
  speak("en");
  assert.equal(paperTitle({ title: "Plan", lead: "areas: src/percent.mjs, test/percent.test.mjs" }), "Areas: percent, percent test");
  const picker = clusterChoice("req-1", { withKinds: false, list: [{ id: "req-1", n: 1, type: "request", title: "Ledger kit", progress: { all: 1, tasks: { doing: 1 } } }] });
  const rawText = (node) => !node ? "" : typeof node === "string" || typeof node === "number" ? String(node) : Array.isArray(node) ? node.map(rawText).join("") : rawText(node.children);
  assert.match(rawText(picker), /Cluster 1 in all/);
});
