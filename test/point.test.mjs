import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { kernel, person, root, speaker, stop } from "./kernel.mjs";
import { addTask, move } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";
import {
  BUILTIN_NOTICE_TYPES, FORMS, SOURCES, loadNoticeTypes, narrowNoticeType,
  renderFixed, renderTemplate, validateNoticeData
} from "../modules/human/types.mjs";
import {
  checkPlainSentence, findTechnical, parseAnswerInput, replaceSessionNames,
  validateQuestion, worthPerson
} from "../modules/human/words.mjs";
import { splitPoints } from "../modules/human/split.mjs";
import { computePointState, isRequestReadyForReview, parseCover, pointsOf } from "../modules/human/progress.mjs";

const FENCE = "\x60\x60\x60";

function assertFullCoverage(text, { points, headings }, label) {
  const spans = [
    ...points.map(p => ({ from: p.from, to: p.to, kind: "point", n: p.n })),
    ...headings.map(h => ({ from: h.from, to: h.to, kind: "heading" }))
  ].sort((a, b) => a.from - b.from);
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    assert.ok(Number.isInteger(s.from) && Number.isInteger(s.to) && s.from >= 0 && s.to > s.from && s.to <= text.length,
      `${label}: invalid span [${s.from}, ${s.to})`);
    if (i > 0) assert.ok(spans[i - 1].to <= s.from, `${label}: overlapping spans ${spans[i - 1].to} > ${s.from}`);
  }
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    let hits = 0;
    for (const s of spans) if (i >= s.from && i < s.to) hits++;
    assert.equal(hits, 1, `${label}: char ${JSON.stringify(text[i])} at ${i} covered ${hits} times`);
  }
}

test("types: all 5 forms and 17 built-in sources load cleanly and obey narrowing rules", () => {
  assert.equal(FORMS.length, 5);
  assert.equal(SOURCES.length, 17);
  assert.equal(BUILTIN_NOTICE_TYPES.size, 22);
  for (const form of FORMS) {
    const t = BUILTIN_NOTICE_TYPES.get(form);
    assert.ok(t?.abstract, `form ${form} should be abstract`);
    assert.equal(t.form, form);
  }
  for (const src of SOURCES) {
    const t = BUILTIN_NOTICE_TYPES.get(src);
    assert.ok(t && !t.abstract, `source ${src} should be concrete`);
    assert.ok(FORMS.includes(t.form));
    assert.ok(t.rules.cause, `source ${src} needs cause template`);
  }
  const signin = BUILTIN_NOTICE_TYPES.get("signin");
  assert.equal(signin.form, "act");
  assert.equal(signin.rules.cause, "signin:{account}@{machine}");
  assert.equal(signin.rules.keep, "no");
  assert.equal(signin.rules.proof, "device");
  assert.equal(renderTemplate(signin.rules.cause, { account: "a/b", machine: "box 1" }, { encode: true }), "signin:a%2Fb@box%201");
  assert.throws(() => validateNoticeData(signin, { account: "a" }), /requires field/);
  const withRelease = loadNoticeTypes([{
    board: "notice", id: "release", base: "send", title: "Release", zh: "发布",
    fields: { release: { type: "text", must: true } },
    rules: { to: ["@alice", "@bob"], cause: "release:{what}:{release}", voices: 2, proof: "device" }
  }]);
  const rel = withRelease.get("release");
  assert.equal(rel.form, "allow");
  assert.equal(rel.rules.voices, 2);
  assert.equal(rel.rules.keep, "no");
  assert.equal(renderFixed(rel, { what: "v1.0", target: "prod" }, "en").act, "Send externally");
  const send = BUILTIN_NOTICE_TYPES.get("send");
  const perm = BUILTIN_NOTICE_TYPES.get("permission");
  assert.throws(() => narrowNoticeType({ id: "bad1", base: "send", rules: { cause: "release:{release}" } }, send), /retain base placeholder/);
  assert.throws(() => narrowNoticeType({ id: "bad2", base: "send", rules: { keep: "exact" } }, send), /widens|forbidden/);
  assert.throws(() => narrowNoticeType({ id: "bad3", base: "send", rules: { silence: "wait" } }, send), /silence/);
  assert.throws(() => narrowNoticeType({ id: "bad4", base: "send", rules: { proof: "terminal" } }, send), /widens/);
  const touch = narrowNoticeType({ id: "strong", base: "send", rules: { proof: "touch" } }, send);
  assert.equal(touch.rules.proof, "touch");
  assert.throws(() => narrowNoticeType({ id: "bad5", base: "strong", rules: { proof: "device" } }, touch), /widens/);
  assert.throws(() => narrowNoticeType({ id: "bad6", base: "permission", rules: { climbs: true } }, perm), /cannot climb/);
  assert.throws(() => narrowNoticeType({ id: "bad7", base: "permission", rules: { due: "5m" } }, perm), /shorter/);
  assert.throws(() => narrowNoticeType({ id: "bad8", base: "permission", rules: { to: ["order"] } }, perm), /owner-only/);
});

test("words: 0/44 false refusals on two lists of ordinary questions and >=25/26 technical caught", () => {
  const ordinaryList1 = [
    "Which of the two parsers do we keep?",
    "Keep the small one (recommended for faster builds)",
    "Should we support Node.js 26 and iPhone on day one?",
    "Our CI/CD pipeline runs 24/7 with A/B testing enabled.",
    "Should we bill $5/month per seat or $50/year?",
    "Allow read/write access on macOS and iPadOS?",
    "Move the settings button to the top right (desktop/mobile)?",
    "Review 3/14 finished points before the 2026/12/31 deadline.",
    "Keep yes/no buttons equal in size (no preselected option).",
    "Should dark/light theme switch automatically at sunset?",
    "Limit uploads to 100 MB/s per user to protect bandwidth.",
    "Can we pause background sync on iPhone when battery is low?",
    "Switch login from OAuth2 to SAML for GitHub enterprise teams?",
    "Do we export PDF and CSV reports in UTF-8 format?",
    "Keep 50/50 split between old/new layouts during beta?",
    "Use SQLite for local notes and PostgreSQL for team history?",
    "Show a facade preview (e.g. first three lines) before opening?",
    "Upgrade the account limit to 1000000 monthly requests?",
    "Keep the selected item(s) visible after saving changes?",
    "Allow open/close shortcuts on Mac/Windows keyboards?",
    "是否保留旧版目录（仅影响首次迁移）？",
    "在 iPhone 和 iPadOS 上是否隐藏不常用的按钮？",
    "发布前要不要同时支持中文/英文两套说明文档？",
    "把超时提醒从 30 分钟改成 60 分钟，接受吗？"
  ];
  const ordinaryList2 = [
    "Should new accounts default to light or dark appearance?",
    "Delay the newsletter until Tuesday at 9 a.m. Eastern time?",
    "Include WebGL overview on older MacBook devices?",
    "Does this cover Q1/Q2 milestones and the customer demo?",
    "Send a single daily digest instead of hourly alerts?",
    "Offer one-click PDF export for Word and Markdown notes?",
    "Drop the legacy migration warning after the team upgrades?",
    "Should the planner ask all five questions in one batch?",
    "Keep the fast option (two extra days before launch)?",
    "Pause external notifications during quiet hours (22:30 to 8:00)?",
    "Use TypeScript or JavaScript for the public example kit?",
    "Show estimated API spend in USD (e.g. $18.40 today)?",
    "Allow deputies to approve routine choices while you are away?",
    "Should archived chapters stay read-only in the sidebar?",
    "Compare MiniMax, DeepSeek and Anthropic response quality?",
    "Require two distinct reviewers before publishing v2.1?",
    "是否先把桌面端顶部工具栏合成一行？",
    "预算超过 100 美元时是先暂停还是继续执行？",
    "外出两天期间要不要把日常选择交给同事代答？",
    "验收退回后是否直接指派给原来的作者修改？"
  ];
  assert.equal(ordinaryList1.length, 24);
  assert.equal(ordinaryList2.length, 20);
  for (const s of [...ordinaryList1, ...ordinaryList2]) {
    assert.equal(findTechnical(s), null, `false positive on ordinary sentence: "${s}"`);
  }
  const technicalList = [
    "Check commit a012f7a9 before merging",
    "Look inside /home/alice/project/config",
    "Fix the bug in src/parser.mjs right away",
    "Update server.ts to support retries",
    "Should saveDraft() flush to disk?",
    "Run git pull before starting the task",
    "Execute npm run test on the worker",
    "Fix TypeError: cannot read property of undefined",
    "Crash at load (core/hub.mjs:42)",
    "Raise max_tokens to 8192 for this model",
    "Rename parseOrder to splitPoints",
    "Inspect hub.tables.task for stale rows",
    "Pass --force to bypass the check",
    "Call \x60hub.tx()\x60 inside the loop",
    "Check UUID 550e8400-e29b-41d4-a716-446655440000",
    "Process exited with ENOENT on startup",
    "Run swarm settle N12 yes immediately",
    "Read value from $HOME_DIR or ${SWARM_ROOT}",
    "Inspect SELECT id FROM notice for duplicates",
    "Check memory pointer 0xdeadbeef in logs",
    "Look at ./scripts/deploy.sh for details",
    "Check C:\\Windows\\System32\\drivers",
    "Run docker build before pushing",
    "Run curl -X POST to the webhook",
    "Check schema.sql for missing index",
    "Traceback in worker thread during sync"
  ];
  assert.equal(technicalList.length, 26);
  let caught = 0;
  for (const s of technicalList) if (findTechnical(s)) caught++;
  assert.ok(caught >= 25, `expected at least 25/26 technical sentences caught, got ${caught}`);
  assert.throws(
    () => checkPlainSentence("title", "Check src/parser.mjs now", { lang: "en", recipient: "alice" }),
    /"src\/parser\.mjs" tells alice nothing: say what the thing does, and put the path into --detail/
  );
  assert.throws(
    () => checkPlainSentence("title", "Choose the small one", { lang: "zh", recipient: "alice" }),
    /alice reads Chinese: write title, why and choices in Chinese/
  );
  const sessions = new Map([["build-1", { role: "builder", task: "T12", ended: null }]]);
  assert.equal(findTechnical("Ask build-1 to continue", { sessions })?.kind, "session");
  assert.equal(replaceSessionNames("Ask build-1 to continue", sessions, "en"), "Ask the builder on T12 to continue");
  assert.deepEqual(parseAnswerInput("small but keep the tests", [{ key: "small" }, { key: "fast" }]), {
    choice: "small", text: "but keep the tests"
  });
  assert.deepEqual(parseAnswerInput("keep both for now", [{ key: "small" }, { key: "fast" }]), {
    choice: null, text: "keep both for now"
  });
  assert.throws(() => validateQuestion({
    title: "Which parser?", why: "Shapes four tasks.",
    options: ["small|Keep small", "fast|Keep fast"], recommend: "small", because: "Simpler."
  }, { lang: "en" }), /say what follows from each choice/);
  assert.throws(() => validateQuestion({
    title: "Which parser?", why: "Shapes four tasks.",
    options: ["small|Keep small|Half the code", "fast|Keep fast|Twice the code"],
    recommend: "small", because: "Simpler.", silence: "fast", due: "1d"
  }, { lang: "en" }), /silence can be the recommended choice/);
});

test("five questions: worthPerson routes drop, refuse, join, standing, below and open accurately", () => {
  const questionType = BUILTIN_NOTICE_TYPES.get("question");
  const permType = BUILTIN_NOTICE_TYPES.get("permission");
  const planType = BUILTIN_NOTICE_TYPES.get("plan");
  const validInput = {
    title: "Which parser should we keep?", why: "The comparison is done.",
    options: ["small|Keep the small one|Half the code", "fast|Keep the fast one|Twice the code"],
    recommend: "small", because: "Simpler to maintain.", silence: "small", due: "1d"
  };
  assert.equal(worthPerson({ type: questionType, stillValid: false }).action, "drop");
  assert.equal(worthPerson({
    type: questionType, fromAgent: true, questionInput: { ...validInput, title: "Fix src/parser.mjs" },
    questionContext: { lang: "en", recipient: "alice" }
  }).action, "refuse");
  assert.equal(worthPerson({ type: questionType, exactOpen: { id: 12 } }).action, "join");
  assert.equal(worthPerson({ type: questionType, inhibitedBy: { id: 7 } }).inhibited, true);
  assert.equal(worthPerson({ type: permType, standingMatch: { id: 3, answer: "session" } }).action, "standing");
  const priorRefuse = worthPerson({
    type: questionType, fromAgent: true, questionInput: validInput, questionContext: { lang: "en" },
    priorSettled: { id: 9, by: "alice", summary: "keep the small one" }
  });
  assert.equal(priorRefuse.action, "refuse");
  assert.equal(priorRefuse.code, "again");
  const againAllowed = worthPerson({
    type: questionType, fromAgent: true, questionInput: validInput, questionContext: { lang: "en" },
    priorSettled: { id: 9, by: "alice", summary: "keep the small one" }, again: "file sizes grew",
    hasLeaderAbove: true
  });
  assert.equal(againAllowed.action, "below");
  assert.equal(againAllowed.autoClimb, true);
  const quotaBelow = worthPerson({
    type: questionType, fromAgent: true, questionInput: validInput, questionContext: { lang: "en" },
    hasLeaderAbove: true, quotaExceeded: true
  });
  assert.equal(quotaBelow.action, "below");
  assert.equal(quotaBelow.autoClimb, false);
  assert.equal(worthPerson({ type: permType, hasLeaderAbove: true }).action, "open");
  assert.equal(worthPerson({ type: planType, hasLeaderAbove: true }).action, "open");
  assert.equal(worthPerson({ type: questionType, hasLeaderAbove: true, isVoteAsPerson: true }).action, "open");
});

test("F3 split: twenty-six kinds of lists (half Chinese), code blocks, offsets, random check and 4000-point budget", () => {
  const samples = [
    ["en-dash", "- First item\n- Second item\n- Third item", ["1", "2", "3"]],
    ["en-star-mixed", "* Alpha\n- Beta\n• Gamma", ["1", "2", "3"]],
    ["en-numbered-dot", "1. One\n2. Two\n3. Three", ["1", "2", "3"]],
    ["en-numbered-paren", "1) First\n2) Second", ["1", "2"]],
    ["en-checkbox", "- [ ] Login screen\n- [x] Password reset\n[ ] Logout", ["1", "2", "3"]],
    ["en-nested-indent", "1. Auth\n  - Login\n  - Logout\n2. Billing\n  - Invoice", ["1", "1.1", "1.2", "2", "2.1"]],
    ["en-md-headings", "# Mobile\n- Compact bar\n# Desktop\n- Full bar", ["1", "2"]],
    ["en-colon-heading", "For the sidebar:\n- Collapse old eras\n- Show counts", ["1", "2"]],
    ["en-code-fence", `1. Run migration\n   ${FENCE}sh\n   - not a bullet\n   1. not a point\n   ${FENCE}\n2. Verify output`, ["1", "2"]],
    ["en-paragraphs-crlf", "Keep existing shortcuts.\r\n\r\nAdd offline cache for mobile.", ["1", "2"]],
    ["zh-fullwidth-dot", "1．整理资料\n2．保留目录", ["1", "2"]],
    ["letter-dot", "a. First point\nb. Second point", ["1", "2"]],
    ["zh-dunhao", "1、整理共享资料\n2、保留旧目录\n3、更新首页说明", ["1", "2", "3"]],
    ["zh-numerals", "一、清理旧数据\n二、重构权限层\n三、补充文档", ["1", "2", "3"]],
    ["zh-outline-nested", "一、前端改动\n1. 顶部栏简化\n2. 手机端折叠\n二、后端改动\n1. 接口防重", ["1", "1.1", "1.2", "2", "2.1"]],
    ["zh-paren-arabic", "（1）导出 PDF\n（2）导出 Word\n（3）保留原格式", ["1", "2", "3"]],
    ["zh-paren-num", "（一）桌面端支持\n（二）平板适配", ["1", "2"]],
    ["zh-circled", "① 第一步检查\n② 第二步备份\n③ 第三步切换", ["1", "2", "3"]],
    ["zh-colon-heading", "移动端调整：\n- 隐藏低频按钮\n- 保持两行以内", ["1", "2"]],
    ["zh-code-fence", `1、检查脚本\n${FENCE}bash\n- 忽略这里\n① 也忽略这里\n${FENCE}\n2、输出报告`, ["1", "2"]],
    ["zh-paragraphs", "保留所有已有快捷键和配置。\n\n首次打开时提供简洁引导。", ["1", "2"]],
    ["zh-emoji-utf16", "- 保持 🚀 启动速度\n- 支持 🌙 深色模式", ["1", "2"]],
    ["zh-list-name", "天气页面\n- 显示今天\n- 显示明天", ["1", "2"]],
    ["en-two-list-names", "Weather 2.1\n- Today\n- Tomorrow\n\nSettings\n\n- Units", ["1", "2", "3"]],
    ["zh-wish-before-list", "请把搜索修好，它太慢了\n- 手机上也要能用", ["1", "2"]],
    ["en-second-line-of-a-point", "- Keep the old folder\nas it is\n- Update the start page", ["1", "2"]]
  ];
  assert.equal(samples.length, 26);
  for (const [name, text, expectedNums] of samples) {
    const res = splitPoints(text);
    assert.deepEqual(res.points.map(p => p.n), expectedNums, `${name}: wrong numbering`);
    assertFullCoverage(text, res, name);
  }
  const sample = name => samples.find(s => s[0] === name)[1];
  assert.deepEqual(splitPoints(sample("en-two-list-names")).points.map(p => p.under), ["Weather 2.1", "Weather 2.1", "Settings"]);
  assert.equal(splitPoints(sample("en-second-line-of-a-point")).points[0].words, "Keep the old folder\nas it is");
  const crlf = "For mobile:\r\n- First\r\n  line two\r\n- Second";
  const parsedCrlf = splitPoints(crlf);
  assert.equal(parsedCrlf.points[0].under, "For mobile");
  assert.equal(crlf.slice(parsedCrlf.points[0].from, parsedCrlf.points[0].to), "- First\r\n  line two");
  const withCode = splitPoints(sample("en-code-fence"));
  assert.equal(withCode.points.length, 2);
  assert.match(withCode.points[0].words, /- not a bullet/);
  let seed = 42;
  const rnd = () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const markers = ["- ", "* ", "• ", "1. ", "1) ", "1、", "一、", "（1）", "① ", "- [ ] "];
  for (let round = 0; round < 120; round++) {
    const lines = [];
    const nLines = 2 + Math.floor(rnd() * 14);
    for (let i = 0; i < nLines; i++) {
      const r = rnd();
      if (r < 0.12) lines.push("");
      else if (r < 0.22) lines.push("## Section " + i);
      else if (r < 0.32) lines.push("Group " + i + ":");
      else if (r < 0.40) lines.push(`  ${FENCE}\n  - inside fence ${i}\n  ${FENCE}`);
      else {
        const indent = "  ".repeat(Math.floor(rnd() * 3));
        const m = markers[Math.floor(rnd() * markers.length)];
        lines.push(`${indent}${m}Item ${round}-${i}`);
      }
    }
    const text = lines.join(rnd() < 0.3 ? "\r\n" : "\n");
    const res = splitPoints(text);
    assertFullCoverage(text, res, `random-${round}`);
  }
  const big = Array.from({ length: 4000 }, (_, i) => `${i + 1}. Requirement point number ${i + 1}`).join("\n");
  const t0 = performance.now();
  const bigRes = splitPoints(big);
  const elapsed = performance.now() - t0;
  assert.equal(bigRes.points.length, 4000);
  assert.ok(elapsed < 50, `4000 points took ${elapsed.toFixed(1)} ms (budget 50 ms)`);
});

test("F3 point: add, change, strike, mark, impossible, reopen, coverage and state derivation", async t => {
  const hub = kernel(t);
  let now = 1_000_000;
  hub.now = () => now;
  const lead = person(hub, "captain", { role: "lead", zone: null });
  const planner = { ...person(hub, "plan-1", { role: "plan", zone: "core" }), person: "user", trust: "own" };
  const worker = speaker(hub, person(hub, "build-1", { role: "build", zone: "core" }));
  speaker(hub, planner);
  openZone(hub, "core", { chief: lead.name });
  const req = addTask(hub, { kind: "request", title: "Improve board", zone: "core", state: "doing", owner: planner.name, spec: { orderer: "user" } }, "user");
  const seeded = hub.modules.human.seedPoints(hub, req.id, "1. Undo deletion\n2. Export PDF\n3. Mobile toolbar", "user");
  assert.equal(seeded.points.length, 3);
  await assert.rejects(hub.do("point.add", { words: [req.id, "2", "Include tables"] }, worker), /planner/);
  await hub.do("point.add", { words: [req.id, "2", "Include tables"] }, planner);
  const afterAdd = hub.modules.human.points(hub, req.id);
  assert.deepEqual(afterAdd.map(p => p.n), ["1", "2", "2.1", "3"]);
  assert.equal(afterAdd[2].from, null);
  const missingCheck = hub.modules.human.checkPlanCoverage(hub, req.id, [
    { id: "t1", covers: ["1"] }, { id: "t2", covers: ["2", "2.1"] }
  ]);
  assert.equal(missingCheck.ok, false);
  assert.deepEqual(missingCheck.missing.map(m => m.n), ["3"]);
  await hub.do("point.mark", { words: [req.id, "3", "later", "Next week"], options: { base: 1 } }, planner);
  const p3Proposed = hub.modules.human.points(hub, req.id).find(p => p.n === "3");
  assert.equal(p3Proposed.mark, "later");
  assert.equal(p3Proposed.agreed, null);
  assert.equal(p3Proposed.state, "new");
  assert.equal(hub.modules.human.isRequestReadyForReview(hub, req.id), false);
  await hub.do("point.mark", { words: [req.id, "3", "later", "Agreed"], options: { base: 1 } });
  const p3Agreed = hub.modules.human.points(hub, req.id).find(p => p.n === "3");
  assert.ok(p3Agreed.agreed != null);
  assert.equal(p3Agreed.state, "later");
  const t1 = addTask(hub, { title: "Undo", zone: "core", parent: req.id, state: "ready", spec: { covers: ["1@1"] } }, planner.name);
  const t2 = addTask(hub, { title: "PDF", zone: "core", parent: req.id, state: "doing", owner: worker.name, spec: { covers: ["2@1"] } }, planner.name);
  const t21 = addTask(hub, { title: "Tables", zone: "core", parent: req.id, state: "ready", spec: { covers: ["2.1@1"] } }, planner.name);
  await hub.do("point.set", { words: [req.id, "1", "Undo deletion also after restart"], options: { base: 1 } });
  await assert.rejects(hub.do("point.set", { words: [req.id, "1", "Again"], options: { base: 1 } }), /changed|clash/i);
  assert.equal(hub.tables.task.get(t1.id).state, "held");
  const p1v2 = hub.modules.human.points(hub, req.id).find(p => p.n === "1");
  assert.equal(p1v2.v, 2);
  assert.equal(p1v2.state, "changed");
  assert.equal(p1v2.was.length, 1);
  const staleCheck = hub.modules.human.checkPlanCoverage(hub, req.id, [{ id: "t1", covers: ["1@1"] }, { id: "t2", covers: ["2@1"] }, { id: "t21", covers: ["2.1@1"] }]);
  assert.equal(staleCheck.ok, false);
  assert.equal(staleCheck.stale[0].n, "1");
  const msgsBefore = hub.tables.message.count();
  await hub.do("point.set", { words: [req.id, "2", "Export PDF with headers"], options: { base: 1 } });
  assert.equal(hub.tables.message.count(), msgsBefore + 1);
  await hub.do("point.drop", { words: [req.id, "2.1", "Not needed"], options: { base: 1 } });
  assert.equal(hub.tables.task.get(t21.id).state, "held");
  assert.equal(hub.modules.human.points(hub, req.id).find(p => p.n === "2.1").state, "no");
  hub.tables.task.set(t1.id, { state: "done", spec: { ...t1.spec, covers: ["1@2"] } });
  hub.tables.task.set(t2.id, { state: "done", spec: { ...t2.spec, covers: ["2@2"] } });
  assert.equal(hub.modules.human.isRequestReadyForReview(hub, req.id), true);
  hub.tx(() => move(hub, req.id, "done", "hub"));
  await hub.do("point.reopen", { words: [req.id, "1", "Button is too small on phone"], options: { base: 2 } });
  assert.equal(hub.tables.task.get(req.id).state, "doing");
  const fixes = hub.tables.task.all("WHERE parent = ? AND kind = 'fix'", req.id);
  assert.equal(fixes.length, 1);
  assert.deepEqual(fixes[0].spec.covers, ["1@3"]);
  assert.deepEqual(fixes[0].spec.done, ["Button is too small on phone"]);
  await assert.rejects(hub.do("point.reopen", { words: [req.id, "1", "Duplicate"], options: { base: 2 } }), /changed/);
  const tImp = addTask(hub, { title: "Fix undo", zone: "core", parent: req.id, state: "doing", owner: worker.name, spec: { covers: ["1@3"] } }, planner.name);
  const msgsImpBefore = hub.tables.message.count();
  await hub.do("point.mark", { words: [req.id, "1", "impossible", "No platform API"], options: { instead: "Daily import", base: 3 } }, worker);
  assert.equal(hub.tables.task.get(tImp.id).state, "held");
  assert.equal(hub.tables.message.count(), msgsImpBefore + 1);
  assert.equal(computePointState({ point: { accepted: 1, mark: "later", agreed: 1 }, hasOpenNotice: true }), "accepted");
  assert.equal(computePointState({ point: { accepted: null, mark: "later", agreed: 1 }, hasOpenNotice: true }), "asked");
  assert.equal(computePointState({ point: { accepted: null, mark: "impossible", agreed: 1 }, hasOpenNotice: false }), "impossible");
  assert.equal(computePointState({ point: { accepted: null, mark: "later", agreed: null }, earlierTasks: [{ state: "done" }] }), "changed");
  assert.equal(computePointState({ point: { accepted: null }, currentTasks: [{ state: "ready" }] }), "planned");
  assert.equal(computePointState({ point: { accepted: null }, currentTasks: [{ state: "ready" }, { state: "doing" }] }), "doing");
  assert.equal(computePointState({ point: { accepted: null }, currentTasks: [{ state: "done" }] }), "done");
  assert.equal(computePointState({ point: { accepted: null } }), "new");
  assert.deepEqual(parseCover("2.1@3"), { n: "2.1", v: 3 });
  const listed = hub.read("points", { id: req.id });
  assert.equal(listed.length, 4);
  assert.deepEqual(hub.read("points", { id: req.id, state: ["no"] }).map(p => p.n), ["2.1"]);
});

test("F3 point progress weights leaf descendants and gates on module acceptance", t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const req = hub.tx(() => addTask(hub, { zone: "core", title: "Weighted request", kind: "request", state: "doing" }, "user"));
  hub.modules.human.importBookPoints(hub, req.id, [{ n: "1", v: 1, words: "Weighted" }, { n: "2", v: 1, words: "Module check" }], "user");
  const mod = hub.tx(() => addTask(hub, { zone: "core", title: "Mod", kind: "module", parent: req.id, state: "doing", spec: { covers: ["1@1"] } }, "user"));
  const inner = hub.tx(() => addTask(hub, { zone: "core", title: "Inner", kind: "module", parent: mod.id, state: "done" }, "user"));
  const l = hub.tx(() => addTask(hub, { zone: "core", title: "PartL", parent: inner.id, size: "L", state: "done", spec: { covers: ["1@1"] } }, "user"));
  const s = hub.tx(() => addTask(hub, { zone: "core", title: "PartS", parent: mod.id, size: "S", state: "ready" }, "user"));
  const p1 = () => pointsOf(hub, req.id).find(p => p.n === "1");
  assert.deepEqual([p1().all, p1().done, p1().tasks.sort(), p1().state], [6, 5, [l.id, s.id].sort(), "doing"]);
  hub.tables.task.set(s.id, { state: "done" });
  hub.tables.task.set(mod.id, { state: "verify" });
  assert.deepEqual([p1().all, p1().done, p1().state], [6, 6, "doing"], "module acceptance gates its point");
  assert.equal(isRequestReadyForReview(hub, req.id), false);
  const mod2 = hub.tx(() => addTask(hub, { zone: "core", title: "Mod2", kind: "module", parent: req.id, state: "verify", spec: { covers: ["2@1"] } }, "user"));
  hub.tx(() => addTask(hub, { zone: "core", title: "Mod2Part", parent: mod2.id, size: "M", state: "done" }, "user"));
  const p2 = () => pointsOf(hub, req.id).find(p => p.n === "2");
  assert.deepEqual([p2().all, p2().done, p2().state], [2, 2, "doing"], "a module covering a point must pass its own acceptance");
  hub.tables.task.set(mod.id, { state: "done" });
  assert.equal(p1().state, "done");
  assert.equal(isRequestReadyForReview(hub, req.id), false);
  hub.tables.task.set(mod2.id, { state: "done" });
  assert.equal(p2().state, "done");
  assert.equal(isRequestReadyForReview(hub, req.id), true);
});

test("F3 board registration & stale proposal/batch guards (look-neon #32969 & make-types #32967)", async t => {
  const hub = kernel(t);
  const { ready, get, registry } = await import("../modules/type/registry.mjs");
  if (!registry(hub).boards.has("notice")) {
    hub.modules.human.types(hub);
    ready(hub);
  }
  const signinReg = get(hub, "notice", "signin");
  assert.equal(signinReg.take("cause"), "signin:{account}@{machine}");
  assert.equal(signinReg.take("keep"), "no");
  assert.equal(hub.modules.human.getNoticeType(hub, "signin").form, "act");

  const lead = person(hub, "captain", { role: "lead", zone: null });
  const planner = { ...person(hub, "plan-1", { role: "plan", zone: "core" }), person: "user", trust: "own" };
  speaker(hub, planner);
  openZone(hub, "core", { chief: lead.name });
  const req = addTask(hub, { kind: "request", title: "Board", zone: "core", state: "doing", owner: planner.name, spec: { orderer: "user" } }, "user");
  hub.modules.human.seedPoints(hub, req.id, "1. Export PDF", "user");

  // Case 1: changing proposal later -> no cannot be agreed silently via stale pinned plan
  await hub.do("point.mark", { words: [req.id, "1", "later", "Next sprint"], options: { base: 1 } }, planner);
  const pinnedPlan = hub.modules.human.points(hub, req.id);
  await hub.do("point.mark", { words: [req.id, "1", "no", "Out of scope"], options: { base: 1 } }, planner);
  assert.throws(() => hub.modules.human.pointAgree(hub, req.id, pinnedPlan, { role: "user", name: "user" }), /changed|proposal|clash/i);
  assert.equal(hub.modules.human.points(hub, req.id)[0].agreed, null);

  // Case 2: stale finished batch cannot accept an older subset after appendPoints
  await hub.do("point.mark", { words: [req.id, "1", "none"], options: { base: 1 } }, planner);
  addTask(hub, { title: "PDF", zone: "core", parent: req.id, state: "done", spec: { covers: ["1@1"] } }, planner.name);
  const pinnedDone = hub.modules.human.points(hub, req.id);
  assert.equal(pinnedDone[0].state, "done");
  hub.modules.human.appendPoints(hub, req.id, "2. Export tables", "user");
  assert.throws(() => hub.modules.human.pointAccept(hub, req.id, pinnedDone, { role: "user", name: "user" }), /changed|clash/i);
  assert.equal(hub.modules.human.points(hub, req.id)[0].accepted, null);
});

test("F3 sending one point back cannot approve a changed result on any sibling", t => {
  const hub = kernel(t), h = hub.modules.human;
  const lead = person(hub, "captain", { role: "lead", zone: null });
  openZone(hub, "core", { chief: lead.name });
  const req = addTask(hub, { kind: "request", title: "Board", zone: "core", state: "done" }, "user");
  h.seedPoints(hub, req.id, "1. Search\n2. Export", "user");
  for (const n of ["1", "2"]) {
    addTask(hub, { id: "leaf-" + n, parent: req.id, title: "Work " + n, state: "done",
      zone: "core", spec: { covers: [n + "@1"], result: "Signed off" } }, lead.name);
  }
  const review = h.raiseFinishedReview(hub, req);
  hub.tables.task.set("leaf-2", { spec: { covers: ["2@1"], result: "Different work" } });
  const reply = { rev: 1, choice: "back", point: ["1=Fix search"] };
  const actor = { name: "user", role: "user", person: "user", proof: "device" };
  assert.throws(() => h.settleNotice(hub, review.id, reply, actor), /changed/);
  assert.equal(hub.tables.task.count("kind='fix'"), 0);
  assert.deepEqual(h.points(hub, req.id).map(p => [p.v, p.accepted]), [[1, null], [1, null]]);
  assert.equal(hub.tables.notice.get(review.id).state, "open");
});

test("F3 nested tasks via task.request and atomic importBookPoints (make-task #33179)", async t => {
  const hub = kernel(t);
  const lead = person(hub, "captain", { role: "lead", zone: null });
  openZone(hub, "core", { chief: lead.name });
  const req = addTask(hub, { kind: "request", title: "Nested request", zone: "core", state: "doing", spec: { orderer: "user" } }, "user");

  const imported = hub.modules.human.importBookPoints(hub, req.id, [
    { n: "1", v: 1, words: "Build nested tree" },
    { n: "2", v: 1, text: "Defer dark mode", mark: "later", reason: "Second milestone" },
  ], "user");
  assert.equal(imported.length, 2);
  assert.equal(imported[1].why, "Second milestone");

  // Re-importing does not overwrite existing points
  const second = hub.modules.human.importBookPoints(hub, req.id, [
    { n: "1", v: 1, words: "Overwritten?" },
    { n: "3", v: 1, words: "Added third" },
  ], "user");
  assert.equal(second.length, 1);
  assert.equal(hub.modules.human.points(hub, req.id).find(p => p.n === "1").words, "Build nested tree");

  // Nested task (parent = module, request = req.id) covers point 1@1!
  const mod = addTask(hub, { kind: "module", title: "Submodule", zone: "core", parent: req.id, state: "doing" }, lead.name);
  const leaf = addTask(hub, { kind: "build", title: "Leaf work", zone: "core", parent: mod.id, state: "done", spec: { covers: ["1@1"] } }, lead.name);
  assert.equal(leaf.request, req.id);
  const pts = hub.modules.human.points(hub, req.id);
  assert.equal(pts.find(p => p.n === "1").state, "doing", "the enclosing module must pass its own acceptance first");
  assert.deepEqual(pts.find(p => p.n === "1").tasks, [leaf.id]);
  hub.tables.task.set(mod.id, { state: "done" });
  assert.equal(hub.modules.human.points(hub, req.id).find(p => p.n === "1").state, "done");
  assert.equal(pts.find(p => p.n === "2").mark, "later");
  assert.equal(pts.find(p => p.n === "2").why, "Second milestone");
});

test("H5 restart recovery rearms persisted point-drop deadlines and points report real proof & cost", async t => {
  const file = path.join(root, "point-restart.db"), h = kernel(t, file);
  const lead = person(h, "captain", { role: "lead", zone: null });
  const planner = person(h, "plan-1", { role: "plan", zone: "core" });
  openZone(h, "core", { chief: lead.name });
  const req = addTask(h, { kind: "request", title: "Board", zone: "core", state: "doing", owner: planner.name, spec: { orderer: "user" } }, "user");
  h.modules.human.seedPoints(h, req.id, "1. Export PDF\n2. Export CSV", "user");
  const task1 = addTask(h, { title: "Export PDF", zone: "core", parent: req.id, state: "ready", spec: { covers: ["1@1"] } }, planner.name);
  const task2 = addTask(h, { title: "Export CSV", zone: "core", parent: req.id, state: "done", verifier: "verify-1", spec: { covers: ["2@1"] } }, planner.name);

  // Unpriced / no proof yet -> null (never constant 0)
  const initialPts = h.modules.human.points(h, req.id);
  assert.equal(initialPts.find(p => p.n === "2").cost, null);
  assert.equal(initialPts.find(p => p.n === "2").proof, null);

  // Record actual usage & proof/verdict for task2
  h.store.run(
    `INSERT INTO usage (hour, session, account, model, zone, task, role, input, read, write, output, cost, turns, unpriced)
     VALUES (?, 'ada', 'acc', 'm1', 'core', ?, 'build', 100, 0, 0, 50, 1.25, 1, 0)`,
    Math.floor(h.now() / 3_600_000) * 3_600_000, task2.id
  );
  const earlier = h.tables.proof.add({ key: "pf-first", at: h.now(), zone: "core", by: "first",
    about: "task/T" + task2.number, kind: "task", subject: "{}", sheet: "{}", state: "failed", met: 0 });
  h.tables.verdict.add({ at: h.now(), proof: earlier, zone: "core", name: "tests", digest: "d0",
    how: "run", by: "first", result: "fail" });
  const prId = h.tables.proof.add({
    key: "pf-task2", at: h.now(), zone: "core", by: "verify-1", about: "task/T" + task2.number,
    kind: "task", subject: "{}", sheet: "{}", state: "passed", met: 1
  });
  h.tables.verdict.add({
    at: h.now(), proof: prId, zone: "core", name: "tests", digest: "d1",
    how: "run", by: "verify-1", result: "pass"
  });
  const pricedPts = h.read("points", { id: "T" + req.number });
  assert.equal(pricedPts.find(p => p.n === "2").cost, 1.25);
  assert.deepEqual(pricedPts.find(p => p.n === "2").proof, { held: 1, of: 1, by: "verify-1" });

  // Drop point 1, restart in the 8s window, confirm start() rearms the exact deadline
  await h.do("point.drop", { words: [req.id, "1", "no longer needed"], options: { base: 1 } });
  const key = "point-drop/" + task1.id;
  const due = h.tables.task.get(task1.id).spec.dropAfter;
  assert.equal(h.dueAt(key), due);
  await stop(h);

  const restored = kernel(t, file);
  await restored.start();
  assert.equal(restored.tables.task.get(task1.id).state, "held");
  assert.equal(restored.dueAt(key), due);
});

test("29c: point mark impossible in isolated zone never climbs across isolation boundary to outside lead", async t => {
  const hub = kernel(t), h = hub.modules.human;
  hub.setTo("userLanguage", "en");
  openZone(hub, "secret", { chief: "cora", isolated: true }, "user");
  speaker(hub, person(hub, "boss", { role: "lead", zone: null }));
  const cora = speaker(hub, person(hub, "cora", { role: "coord", zone: "secret" }));
  const req = addTask(hub, { title: "Secret Order", zone: "secret", kind: "request", state: "doing", spec: { orderer: "user" } }, "user");
  h.seedPoints(hub, req.id, "1. Secret feature", "user");
  await hub.do("point.mark", { words: [req.id, "1", "impossible", "Cannot do"], options: { base: 1, instead: "Skip" } }, cora);
  const msgs = hub.tables.message.all("WHERE sender='cora'");
  assert.equal(msgs.filter(m => m.to.includes("boss")).length, 0, "must not message outside swarm lead across isolation");
  assert.equal(msgs.filter(m => m.to.includes("user")).length, 1, "should escalate to orderer/user");
});

test("S2-02 & S1-06(2) request offers acceptance as soon as all points finish, completes after plan reload, refreshes task show, and expires stale review notices", async t => {
  const hub = kernel(t);
  openZone(hub, "units", { title: "Units" }, "user");
  const actor = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", final: true };
  const receipt = hub.modules.human.placeOrder(hub, {
    zone: "units",
    text: "1. Convert meters\n2. Convert liters\n3. Document units"
  }, actor);
  const reqId = receipt.id;
  const book1 = [
    "# Units",
    "## units: Units",
    "### t-m: Meters",
    "covers: 1",
    "done: ok",
    "### t-l: Liters",
    "covers: 2",
    "done: ok",
    "### t-d: Docs",
    "covers: 3",
    "done: ok",
    "### t-extra: Extra cleanup",
    "done: ok"
  ].join("\n");
  await hub.do("plan.load", { args: { request: reqId, book: { name: "plan.md", text: book1 } } }, actor);

  // S2-02: modify point 3 while t-d is doing, then finish t-m, t-l, t-d
  move(hub, "t-d", "doing", "user");
  await hub.do("point.set", { args: { request: reqId, n: "3", words: "Document units, CLI examples, and exit codes.", base: 1 } }, actor);
  // task show immediately renders live point 3@2 instead of frozen spec.points
  const shownAfterSet = hub.reads.get("task").words(hub.read("task", { id: reqId }, actor), "en");
  const pointsSection = shownAfterSet.split("Points:")[1] ?? "";
  assert.match(pointsSection, /3@2\. Document units, CLI examples, and exit codes\. \[changed\]/);
  assert.doesNotMatch(pointsSection, /- 3\. Document units\b/);

  move(hub, "t-m", "done", "user");
  move(hub, "t-l", "done", "user");
  move(hub, "t-d", "done", "user");
  // Point 3@2 is still changed -> no review notice yet
  assert.equal(hub.tables.notice.count("type='finished' AND state='open'"), 0);

  // Reload plan-v2.md covering 3@2 while t-extra is STILL open (S1-06(2))
  const book2 = book1.replace("covers: 3", "covers: 3@2");
  await hub.do("plan.load", { args: { request: reqId, base: 1, book: { name: "plan-v2.md", text: book2 } } }, actor);
  // S1-06(2): acceptance notice appears immediately even while t-extra is still ready, and req stays doing so t-extra is runnable
  assert.equal(hub.tables.task.get(reqId).state, "doing");
  assert.equal(hub.tables.task.get("t-extra").state, "ready");
  const openReview = hub.tables.notice.all("WHERE type='finished' AND state='open' AND source=?", "task/" + reqId);
  assert.equal(openReview.length, 1);

  // Finishing t-extra completes the request (S2-02: no deadlock) without duplicating the review notice
  move(hub, "t-extra", "done", "user");
  assert.equal(hub.tables.task.get(reqId).state, "done");
  assert.equal(hub.tables.notice.count("type='finished' AND state='open' AND source=?", "task/" + reqId), 1);

  // Reopening a finished task (e.g. repo revert / task.reopen) immediately expires the stale review notice
  hub.modules.task.reopen(hub, "t-d", "hub", "The checked revert landed");
  assert.equal(hub.tables.task.get(reqId).state, "doing");
  assert.equal(hub.tables.notice.count("type='finished' AND state='open' AND source=?", "task/" + reqId), 0);
  assert.equal(hub.tables.notice.get(openReview[0].id).state, "gone");

  // Re-finishing t-d raises a fresh review notice; accepting it does not duplicate later
  move(hub, "t-d", "done", "user");
  const review2 = hub.tables.notice.first("WHERE type='finished' AND state='open' AND source=?", "task/" + reqId);
  assert.ok(review2);
  hub.modules.human.noticeSeen(hub, review2.id, actor);
  await hub.do("settle", { args: { id: "N" + review2.id, answer: "accept", rev: review2.rev } }, actor);
  assert.ok(hub.modules.human.points(hub, reqId).every(p => p.state === "accepted"));
  // point reopen immediately invalidates / moves request back to doing and updates task show
  await hub.do("point.reopen", { args: { request: reqId, n: "3", words: "Add exit code 2 table.", base: 2 } }, actor);
  const shownAfterReopen = hub.reads.get("task").words(hub.read("task", { id: reqId }, actor), "en");
  assert.match(shownAfterReopen, /3@3\./);
  assert.equal(hub.tables.task.get(reqId).state, "doing");
  assert.equal(hub.tables.notice.count("type='finished' AND state='open' AND source=?", "task/" + reqId), 0);
});

test("S5-04 + S2-02 accepted points refuse silent point set/drop/mark, guide reopen/order, and unaccepted done-point edits reopen and notify planner", async t => {
  const hub = kernel(t);
  openZone(hub, "ledger", { title: "Ledger" }, "user");
  const owner = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", final: true };
  hub.tables.person.add({ id: "leadm", at: hub.now(), salt: "s1" });
  hub.tables.person.add({ id: "worker", at: hub.now(), salt: "s2" });
  hub.tables.granted.add({ person: "leadm", zone: "ledger", level: 4, by: "user", at: hub.now() });
  hub.tables.granted.add({ person: "worker", zone: "ledger", level: 3, by: "user", at: hub.now() });
  const leadMember = { name: "leadm", person: "leadm", role: "member", trust: "member", proof: "terminal", final: true };
  const workMember = { name: "worker", person: "worker", role: "member", trust: "member", proof: "terminal", final: true };
  const guest = { name: "guest", person: "guest", role: "guest", trust: "outside" };
  const agent = speaker(hub, person(hub, "ledger-plan", { role: "plan", zone: "ledger" }));

  const receipt = hub.modules.human.placeOrder(hub, {
    zone: "ledger",
    text: "1. Add helper\n2. Document helper"
  }, owner);
  const reqId = receipt.id;
  const reqRef = "T" + receipt.n;
  const book1 = [
    "# Ledger",
    "## ledger: Ledger",
    "### helper: Add helper",
    "covers: 1",
    "done: ok",
    "### docs: Document helper",
    "covers: 2",
    "done: ok"
  ].join("\n");
  await hub.do("plan.load", { args: { request: reqId, book: { name: "plan.md", text: book1 } } }, owner);
  move(hub, "helper", "done", "user");
  move(hub, "docs", "done", "user");
  assert.equal(hub.tables.task.get(reqId).state, "done");
  const review1 = hub.tables.notice.first("WHERE type='finished' AND state='open' AND source=?", "task/" + reqId);
  assert.ok(review1, "finished review notice opens");

  // Unaccepted point 2 on a done request: point.set reopens request to doing, expires review notice, notifies planner, updates task show
  const setRes = await hub.do("point.set", { args: { request: reqId, n: "2", words: "Document helper with CLI examples.", base: 1 } }, owner);
  assert.match(setRes, /point 2@2 updated/);
  assert.match(setRes, /already finished/);
  assert.equal(hub.tables.task.get(reqId).state, "doing", "unaccepted done request reopens to doing on point.set");
  assert.equal(hub.tables.notice.get(review1.id).state, "gone", "stale finished notice expires");
  const plannerMail = hub.tables.message.all("WHERE task=? ORDER BY id DESC", reqId);
  assert.ok(plannerMail.some(m => m.text.includes("point 2 updated to v2") && m.text.includes("Document helper with CLI examples.")), "planner notified of finished tasks");
  const shownV2 = hub.reads.get("task").words(hub.read("task", { id: reqId }, owner), "en");
  assert.match(shownV2, /2@2\. Document helper with CLI examples\. \[changed\]/);

  // Reload covering 2@2 -> completes and emits fresh review notice, then accept all points
  await hub.do("plan.load", { args: { request: reqId, base: 1, book: { name: "plan-v2.md", text: book1.replace("covers: 2", "covers: 2@2") } } }, owner);
  assert.equal(hub.tables.task.get(reqId).state, "done");
  const review2 = hub.tables.notice.first("WHERE type='finished' AND state='open' AND source=?", "task/" + reqId);
  assert.ok(review2);
  hub.modules.human.noticeSeen(hub, review2.id, owner);
  await hub.do("settle", { args: { id: "N" + review2.id, answer: "accept", rev: review2.rev } }, owner);
  assert.ok(hub.modules.human.points(hub, reqId).every(p => p.state === "accepted"));

  // Stale --base on accepted point still returns clash
  await assert.rejects(
    hub.do("point.set", { args: { request: reqId, n: "2", words: "Stale edit", base: 1 } }, owner),
    err => err.code === "clash"
  );

  // Accepted point refuses silent point.set, point.drop, and point.mark for owner and lead, while keeping rights errors for others
  for (const who of [owner, leadMember]) {
    await assert.rejects(
      hub.do("point.set", { args: { request: reqId, n: "2", words: "Silent edit", base: 2 } }, who),
      err => err.code === "state" && err.message.includes(`swarm point reopen ${reqRef} 2`) && err.message.includes(`swarm order "…" --request ${reqRef}`)
    );
    await assert.rejects(
      hub.do("point.drop", { args: { request: reqId, n: "2", why: "Silent drop", base: 2 } }, who),
      err => err.code === "state" && err.message.includes(`swarm point reopen ${reqRef} 2`) && err.message.includes("swarm repo revert T")
    );
    await assert.rejects(
      hub.do("point.mark", { args: { request: reqId, n: "2", mark: "later", why: "Defer", base: 2 } }, who),
      err => err.code === "state" && err.message.includes(`swarm point reopen ${reqRef} 2`)
    );
  }
  await assert.rejects(hub.do("point.set", { args: { request: reqId, n: "2", words: "Member edit", base: 2 } }, workMember), { code: "right" });
  await assert.rejects(hub.do("point.set", { args: { request: reqId, n: "2", words: "Agent edit", base: 2 } }, agent), /only a person/);
  await assert.rejects(hub.do("point.set", { args: { request: reqId, n: "2", words: "Guest edit", base: 2 } }, guest), /only|not|right|person|no such|there is no/i);
  await assert.rejects(hub.do("point.mark", { args: { request: reqId, n: "2", mark: "impossible", why: "Nope", base: 2 } }, agent), { code: "state" });

  // Point 2 remains untouched at v2 accepted and task show still tells the present words
  const ptsAfterRefusal = hub.modules.human.points(hub, reqId);
  assert.equal(ptsAfterRefusal.find(p => p.n === "2").v, 2);
  assert.equal(ptsAfterRefusal.find(p => p.n === "2").state, "accepted");
  assert.equal(hub.tables.task.get(reqId).state, "done");

  // Chinese error localization for accepted-point refusal
  const { zhError } = await import("../surface/zh.mjs");
  const zhSet = zhError({ say: `point 2 of ${reqRef} was already accepted; send it back for changes with swarm point reopen ${reqRef} 2 "…" --base 2, or add a new point with swarm order "…" --request ${reqRef}` });
  assert.match(zhSet, /已验收.*swarm point reopen.*swarm order/);
  const zhDrop = zhError({ say: `point 2 of ${reqRef} was already accepted; reopen it with swarm point reopen ${reqRef} 2 "…" --base 2, or revert landed work with swarm repo revert T3` });
  assert.match(zhDrop, /已验收.*swarm point reopen.*swarm repo revert T3/);

  // Explicit point.reopen on accepted point still works, spawns fix task, reopens request, and updates task show
  const reopened = await hub.do("point.reopen", { args: { request: reqId, n: "2", words: "Add edge-case table.", base: 2 } }, owner);
  assert.match(reopened, /point 2@3 reopened/);
  assert.equal(hub.tables.task.get(reqId).state, "doing");
  const shownV3 = hub.reads.get("task").words(hub.read("task", { id: reqId }, owner), "en");
  assert.match(shownV3, /2@3\. Document helper with CLI examples\./);
  assert.match(shownV3, /Add edge-case table\./);

  // Isolated zone: unaccepted done-point edit must never notify an outside board lead
  openZone(hub, "vault", { title: "Vault", isolated: true }, "user");
  speaker(hub, person(hub, "outside-lead", { role: "lead", zone: null }));
  const vReq = hub.modules.human.placeOrder(hub, { zone: "vault", text: "1. Private point" }, owner);
  await hub.do("plan.load", { args: { request: vReq.id, book: { name: "v.md", text: "# V\n## vault: Vault\n### vp: Private\ncovers: 1\ndone: ok" } } }, owner);
  move(hub, "vp", "done", "user");
  await hub.do("point.set", { args: { request: vReq.id, n: "1", words: "Private point v2", base: 1 } }, owner);
  assert.equal(hub.tables.message.all("WHERE task=?", vReq.id).filter(m => m.to.includes("outside-lead")).length, 0, "must not notify outside lead across isolation");
});
