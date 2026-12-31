import "./home.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { speak, wordsIn } from "./browser.mjs";

const { reasonOf, waitsOf } = await import("../web/waiting.js"), { judged } = await import("../web/conditions.js"), { state } = await import("../web/store.js"), { reason } = await import("../modules/dispatch/who.mjs"), { verbs } = await import("../web/act.js");
const TASK = { id: "core-1", n: 1, title: "Read a line", zone: "core", state: "ready", person: "ada", needs: [] };
beforeEach(() => { speak("en"); Object.assign(state, { queue: [], notices: [], tasks: new Map([["core-1", TASK]]), ready: true, owner: true, who: { person: "ada", rights: { "*": 9 } } }); });

/** The claims of S65: one for each thing that a task can lack, asked of the real scheduler. */
const OFFER = { person: "ada", machine: "studio", model: "opus", family: "claude", levels: ["high"], window: 200, signed: true, most: { memory: 40, cores: 8 }, free: { memory: 3, cores: 2 } }, claim = (more, agent) => ({ person: "ada", ...more, agent });
const CASES = [
  [claim({}, { model: "gemini" }), OFFER, /只能由gemini来做/, null],
  [claim({}), { ...OFFER, signed: false }, /账户没有登录/, "connect"],
  [claim({}), { ...OFFER, rests: true, until: Date.UTC(2026, 11, 31, 17, 0) }, /账户的额度已用完，2026-12-31 17:00恢复/, "limits"],
  [claim({ memory: 8 }), OFFER, /机器还剩3 GB 内存，需要8 GB/, "machines"],
  [claim({ has: ["docker"] }), OFFER, /目前没有人能做：需要docker/, "machines"],
  [claim({ private: true, person: "ben" }), OFFER, /它是私有的，只能在提交者自己的机器上做/, null],
  [claim({ person: "ben" }), OFFER, /没有可用的个人机器或共享资源/, null],
  [claim({}), { ...OFFER, machine: undefined, away: true }, /机器已离线/, "machines"],
  [claim({}, { effort: "max" }), OFFER, /要求思考强度为max/, null],
];
test("S65 whatever the scheduler says a task lacks is told in both languages, with the place where one can help", () => {
  for (const [asked, offer, chinese, place] of CASES) {
    const { say, for: code } = reason(asked, [offer]);
    state.queue = [{ task: "core-1", why: say, code }];
    speak("en");
    assert.equal(reasonOf(say), say, "in English it stays as it was said");
    speak("zh");
    const { says, help } = waitsOf(TASK);
    assert.match(says, chinese);
    assert.doesNotMatch(says.replace(/docker|gemini|max|opus|GB/g, ""), /[a-z]/, "no English is left: " + says);
    if (place) assert.match(help.props.href, new RegExp("show=" + place + "$"), say);
  }
});
test("S65 a new installation offers sign-in in the reader's language", () => {
  speak("zh");
  const { say, for: code } = reason({ person: "user", agent: {} }, []);
  state.queue = [{ task: "core-1", why: say, code }];
  assert.match(waitsOf(TASK).says, /尚未登录任何 Harness/);
  assert.doesNotMatch(waitsOf(TASK).says, /代理程序/);
  assert.match(waitsOf(TASK).says, /swarm demo/);
  assert.match(waitsOf(TASK).help.props.href, /show=connect$/);
  assert.doesNotMatch(waitsOf(TASK).says, /[.。]$/, "whoever shows it as a sentence sets the stop, once");
  state.queue = [{ task: TASK.id, why: "Earlier usage is unpriced. Set its rate with swarm price set example-new.", code: "price" }];
  assert.match(waitsOf(TASK).says, /补充单价/);
  assert.match(waitsOf(TASK).help.props.href, /show=limits$/);
});
test("S65 budget/price/dayBudget=0/ceiling/machine waits localize cleanly in EN and ZH with matching help links", () => {
  const check = (task, why, code, { en, zh, href }) => {
    state.queue = why || code ? [{ task: task.id, why, code }] : [];
    speak("en");
    const e = waitsOf(task);
    assert.ok(e, "expected wait in EN for " + (why || code));
    assert.match(e.says, en);
    if (href) assert.match(e.help.props.href, href);
    speak("zh");
    const z = waitsOf(task);
    assert.ok(z, "expected wait in ZH for " + (why || code));
    assert.match(z.says, zh);
    if (href) assert.match(z.help.props.href, href);
    return { e, z };
  };

  // for: "price" (both unpriced earlier usage and unpriced model)
  check(TASK, "No price is recorded for claude-sonnet. Set its rate with swarm price set claude-sonnet.", "price", {
    en: /^No price is recorded for claude-sonnet\. Set its rate with swarm price set claude-sonnet$/,
    zh: /^未记录 claude-sonnet 的单价，请用 swarm price set claude-sonnet 补充单价$/,
    href: /show=limits$/
  });
  check(TASK, "Earlier usage is unpriced. Set its rate with swarm price set.", "price", {
    en: /^Earlier usage is unpriced\. Set its rate with swarm price set$/,
    zh: /^先前的调用缺少价格，请用 swarm price set 补充单价$/,
    href: /show=limits$/
  });

  // dayBudget = 0 (board & personal, dollars & tokens)
  verbs.set("set", { name: "set", kind: "verb", right: "admin", args: [{ name: "name" }, { name: "value" }] });
  for (const [why, zh] of [
    ["the day's budget is $0; raise it with swarm set dayBudget '$20'", /每日预算为 \$0.*swarm set dayBudget '\$20'/],
    ["the day's budget is 0 tokens; raise it with swarm set dayBudget '5M tokens'", /每日预算为 0 Token.*swarm set dayBudget '5M tokens'/],
    ["the day's budget is $0; raise it with swarm member budget '$20'", /每日预算为 \$0.*swarm member budget '\$20'/],
    ["the day's budget is 0 tokens; raise it with swarm member budget '5M tokens'", /每日预算为 0 Token.*swarm member budget '5M tokens'/],
  ]) {
    const { e, z } = check(TASK, why, "day", { en: /day's budget is (?:\$0|0 tokens)/, zh });
    assert.match(wordsIn(e.help), /Raise the day's budget/);
    assert.match(wordsIn(z.help), /提高每日预算/);
  }
  verbs.clear();

  // lacks: "ceiling" on a held task (both with full waits string and fallback without waits)
  const heldWithOwner = {
    ...TASK, state: "held", owner: "worker-ceil", lacks: "ceiling",
    waits: "worker-ceil reached its session ceiling ($20.00 / $20, 8.5 / 8 h, 300 / 300 turns); run swarm agent go worker-ceil --more 2 to continue"
  };
  const ceilFull = check(heldWithOwner, undefined, undefined, {
    en: /^worker-ceil reached its session ceiling \(\$20\.00 \/ \$20, 8\.5 \/ 8 h, 300 \/ 300 turns\); run swarm agent go worker-ceil --more 2 to continue$/,
    zh: /^会话 worker-ceil 已达上限（\$20\.00 \/ \$20、8\.5 \/ 8 小时、300 \/ 300 轮）；可运行 swarm agent go worker-ceil --more 2 提高上限并继续$/,
    href: /open=session%2Fworker-ceil/
  });
  check({
    ...TASK, state: "held", owner: "ada", lacks: "ceiling",
    waits: "ada reached its session ceiling (8.5 / 8 h); run swarm agent go ada --more 2 to continue"
  }, undefined, undefined, {
    en: /^ada reached its session ceiling \(8\.5 \/ 8 h\); run swarm agent go ada --more 2 to continue$/,
    zh: /^会话 ada 已达上限（8\.5 \/ 8 小时）；可运行 swarm agent go ada --more 2 提高上限并继续$/,
    href: /open=session%2Fada/
  });

  // lacks: "budget" preserves specific reason when why is present, falls back to used up when omitted
  verbs.set("task.set", { name: "task.set", kind: "verb", right: "work", args: [{ name: "id" }, { name: "line" }] });
  const budgetPriced = check(TASK, "no priced offer fits the remaining budget", "budget", {
    en: /^No priced offer fits the remaining budget$/,
    zh: /^剩余额度不足以安排已知价格的模型$/
  });
  assert.match(wordsIn(budgetPriced.e.help), /Raise the budget/);
  assert.match(wordsIn(budgetPriced.z.help), /追加预算/);
  const budgetEmpty = check({ ...TASK, state: "held", lacks: "budget", waits: null }, undefined, undefined, {
    en: /^Its budget is used up$/,
    zh: /^预算已用完$/
  });
  assert.match(wordsIn(budgetEmpty.e.help), /Raise the budget/);
  assert.match(wordsIn(budgetEmpty.z.help), /追加预算/);
  verbs.clear();
  assert.match(wordsIn(ceilFull.e.help), /See the session/);
  assert.match(wordsIn(ceilFull.z.help), /查看会话/);

  const heldFallback = { ...TASK, state: "held", lacks: "ceiling", waits: null };
  check(heldFallback, undefined, undefined, {
    en: /^Its session reached its ceiling$/,
    zh: /^所在会话已达上限$/,
    href: /#\/team$/
  });

  // machine waits: "this machine takes no new work", "battery is low", "a person is using the machine", "only one core on battery"
  check(TASK, "this machine takes no new work", undefined, {
    en: /^This machine takes no new work$/,
    zh: /^这台机器暂不承接新工作$/,
    href: /show=machines$/
  });
  check(TASK, "this machine takes no new work", "place", {
    en: /^This machine takes no new work$/,
    zh: /^这台机器暂不承接新工作$/,
    href: /show=machines$/
  });
  const batt = reason(claim({}), [{ ...OFFER, battery: true }]);
  assert.equal(batt.for, "battery");
  check(TASK, batt.say, batt.for, {
    en: /^Battery is low$/,
    zh: /^电量较低$/,
    href: /show=machines$/
  });
  const busy = reason(claim({}), [{ ...OFFER, there: true }]);
  assert.equal(busy.for, "there");
  check(TASK, busy.say, busy.for, {
    en: /^A person is using the machine$/,
    zh: /^有人正在使用这台机器$/,
    href: /show=machines$/
  });
  check(TASK, "only one core on battery", undefined, {
    en: /^Only one core on battery$/,
    zh: /^电池供电时仅分配 1 核$/,
    href: /show=machines$/
  });
});
test("S65 a machine that is away is called as everywhere; what the day allows is raised there, by whoever may change the settings", () => {
  const { say, for: code } = reason(claim({}), [{ ...OFFER, machine: "here", away: true }]), at = (language, why, code) => { speak(language); state.queue = [{ task: "core-1", why, code }]; return waitsOf(TASK); };
  assert.deepEqual([at("en", say, code).says, at("zh", say, code).says], ["This machine is offline", "本机已离线"]);
  assert.equal(at("zh", "the machine is offline until 18:20", "away").says, "机器已离线，18:20恢复");
  const why = "the day's budget is used up until 2027-01-01 00:00";
  verbs.set("set", { name: "set", kind: "verb", right: "admin", args: [{ name: "name" }, { name: "value" }] });
  assert.equal(at("zh", why, "day").says, "当天的预算已用完，2027-01-01 00:00恢复");
  assert.match(wordsIn(at("en", why, "day").help), /Raise the day's budget/);
  state.who.rights = { core: 4 };
  assert.match(wordsIn(at("en", why, "day").help), /Write to the board's owner/);
  verbs.clear();
});
test("S65 what is at hand comes first: a question to the reader, what stands before the task or its module, a module that rests; and nothing is said when nothing is in the way", () => {
  const waits = { ...TASK, state: "waiting", parent: "core-9" }, put = (...rows) => { state.tasks = new Map(rows.map((one) => [one.id, one])); };
  assert.equal(waitsOf(TASK), null);
  put(waits, { id: "core-2", title: "Split a log", state: "doing" });
  assert.equal(waitsOf({ ...waits, needs: ["core-2", "core-3"] }).says, "Waits for “Split a log”", "what isn't at hand is over");
  put(waits, { id: "core-9", n: 9, title: "Reading", state: "held", needs: [] });
  assert.deepEqual([waitsOf(waits).code, waitsOf(waits).says], ["module", "Its module “Reading” is paused"]);
  put(waits, { id: "core-9", n: 9, title: "Reading", state: "waiting", needs: ["core-2"] }, { id: "core-2", title: "Split a log", state: "doing" });
  assert.equal(waitsOf(waits).says, "Its module “Reading” waits for “Split a log”");
  state.notices = [{ id: 4, state: "open", form: "decide", title: "Which parser?", to: ["ada"], blocks: { now: 1, tasks: ["core-1"] } }];
  assert.equal(waitsOf(waits).says, "It waits for your answer: Which parser?");
  assert.match(waitsOf(waits).help.props.href, /#\/notices\?item=4$/);
  state.notices = [];
  assert.equal(waitsOf({ ...TASK, state: "held" }), null, "a person has stopped it, and his words stand there");
  state.queue = [{ task: "core-1", why: "only opus may, and all its places are taken; without that it would begin now", code: "width" }];
  assert.equal(waitsOf(TASK).says, "Only opus may, and all its places are taken; without that it would begin now");
});
test("W8 a condition stands as its proof judged it, before that as the last round found it, and in an old record as the whole test did", () => {
  const conditions = [{ name: "unit", by: "command", command: "npm test", must: true }, { name: "clear", by: "agent", text: "Every error helps", must: true }], how = (list) => list.map((one) => one.is), sheet = { spec: { sheet: {} } };
  const verdicts = [{ name: "unit", result: "pass", how: "command", by: "hub", run: 31, facts: { passed: 14 } }, { name: "clear", result: "pass", how: "agent", by: "cora", text: "Four errors were tried." }, { name: "clear", result: "fail", how: "agent", by: "dana", text: "One names no command." }, { name: "unit", result: "fail", void: "old", how: "command" }];
  const found = judged({ conditions, ...sheet }, { verdicts });
  assert.deepEqual(how(found), [true, false], "one no among several judges counts, and what became void doesn't");
  assert.deepEqual([found[0].run, found[1].judge, found[1].facts.text], [31, "dana", "One names no command."]);
  assert.deepEqual(how(judged({ conditions, ...sheet, rounds: [{ facts: { unit: { is: false, passed: 3 } } }] })), [false, undefined]);
  assert.deepEqual(how(judged({ conditions, ...sheet, state: "done" })), [undefined, undefined], "a sheet without a proof was not judged");
  const old = judged({ conditions, state: "done", attempts: [{ review: { by: "tess", passed: true } }] });
  assert.deepEqual(old.map((one) => [one.is, one.judge]), [[true, "tess"], [true, "tess"]]);
});
