// What happens in the trial swarms: some hours of work told in a moment, and then, in "lively", more of it as one looks.
import fs from "node:fs";
import path from "node:path";
import { encounters } from "./scene-person.mjs";
import { repositories } from "./scene-repo.mjs";
const M = 60_000;
const ZONES = {
  lively: [["core", "Kernel and store"], ["work", "Tasks and views"], ["talk", "People and messages"], ["ui", "Interface and settings"], ["agent", "Agent and search"], ["quality", "Quality and two Macs"], ["docs", "Documents"]],
  small: [["notes", "笔记搜索"]],
  deep: [["core", "Kernel and store"], ["core.store", "The store"], ["core.sync", "同步"], ["core.sync.git", "Git"], ["core.sync.phone", "Phone and Mac"], ["ui", "界面"], ["ui.forms", "表单"], ["ui.charts", "Charts"], ["ui.charts.time", "Time"], ["ui.settings", "Settings"], ["talk", "People and messages"], ["talk.guard", "Guard"], ["talk.mail", "消息"], ["quality", "Quality and two Macs"], ["quality.pace", "速度"], ["docs", "Documents"]],
  large: [["core", "内核与存储"], ["work", "任务与视图"], ["talk", "消息与协作"], ["ui", "界面与设置"], ["agent", "智能体与检索"], ["quality", "质量"], ["docs", "文档 📚"], ["sync", "同步与两台 Mac 之间的冲突处理"], ["pdf", "PDF"], ["stats", "统计"], ["ship", "发布 🚀"], ["start", "Onboarding for people who are new to the vault"], ["move", "迁移"], ["voice", "Speech and dictation"]]
};
ZONES.wide = ["Search", "Index", "Import", "Export", "Sync", "Phone", "Charts", "Forms"].flatMap((area) => ["core", "speed", "tests", "looks", "words"].map((part) => [(area + "-" + part).toLowerCase(), area + " " + part]));
const TITLES = ["Read the text in pictures", "Split a PDF into pages that can be found", "把表格按行写入索引", "Show a result where it stands in the note", "Rank what was opened last a little higher", "修复：中文词语被拆成单字", "Describe the settings of search in two languages", "Measure the first search after a cold start", "Move old indexes without losing one", "Draw the list of results on a phone", "搜索框支持拼音首字母", "Stop a search as soon as the next letter comes", "Keep the index right when two devices write at once", "Find a sentence that spans two lines",
  "The index grows by 40 MB for each thousand pictures; keep it below 10", "支持在搜索结果里直接编辑", "Search in comments", "Tell people why nothing was found", "Say how far the first index is", "索引损坏后自动重建，并保留原有排序和用户固定的结果", "Highlight 🔎 what was found", "Read scanned pages from the right side", "Skip what the vault ignores", "合并重复的结果"];
const TALK = [["question", "Which field holds the page of a PDF?"], ["answer", "Pages are numbers from 1, in the field page; a picture has none."], ["note", "The list keeps its place when a result opens; I need the height of a row from you."], ["result", "12 tests pass. The slowest vault takes 41 s for 10,000 notes, before it was 126 s."], ["note", "The index is written once per note now, not once per block, so the disk rests."], ["question", "两台设备同时写入时以谁为准？"], ["answer", "以较新的修改时间为准，旧的一份存进历史。"], ["decision", "Pictures are read on this Mac only. Nothing leaves it."], ["result", "Reading a scanned page takes 0.8 s and finds 97 of 100 words."], ["note", "中文分词改用词典加统计，“数据库连接”不再被拆开。"], ["question", "May I change the order of the settings, or does the guide depend on it?"], ["note", "Old indexes are read once and then rewritten; the old file stays for a week."]];
const MODULES = ["Reading pictures and PDFs", "索引与排序", "The list of results", "Speed on the phone", "搜索的设置与说明", "Search in several languages", "导出与分享搜索结果", "Words that mean the same"], TAGS = [["feature", 0.3], ["optimization", 0.2], ["bug", 0.12], ["experience", 0.12], ["security", 0.05]];
const WHY = ["the second page of a scan is lost when the first one is empty", "两台设备同时写入时丢了一条结果", "it takes 3 s on the large vault, the limit is 1 s", "the list jumps when a picture arrives late"];
const NOTES = ["Reads how a page is split into blocks", "Runs the tests of the index", "比较两种分词方法", "Writes the report", "Measures the large vault", "Looks for the lost row"];
/** What a test of the search prints when so many of its PASSED and FAILED were met, as Node writes it. */
const BROKE = ["keeps the order when two devices write at once", "a page without text has no place in the index", "中文词语不会被拆成单字"];
const printout = (passed, failed) => [...Array.from({ length: passed }, (_, i) => "✔ " + TITLES[i % TITLES.length].toLowerCase() + ", case " + (i + 1) + " (" + (1 + (i * 7) % 40) + ".2ms)"), ...BROKE.slice(0, failed).map((name, i) => "✖ " + name + " (" + (12 + i) + ".4ms)"), "ℹ tests " + (passed + failed), "ℹ pass " + passed, "ℹ fail " + failed,
  ...(failed ? ["", "✖ failing tests:", ...BROKE.slice(0, failed).flatMap((name, i) => ["", "test at test/index.test.mjs:" + (40 + 30 * i) + ":1", "✖ " + name + " (" + (12 + i) + ".4ms)", "  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:", "  + actual - expected", "  + 41", "  - 42", "      at TestContext.<anonymous> (test/index.test.mjs:" + (52 + 30 * i) + ":10)"])] : [])].join("\n") + "\n";
/** What one of them does and says from step to step: [kind, text, whether it went well, how many ms]. */
const STEPS = [["step", "node --test test/index.test.mjs", 1, 2100], ["said", "The index keeps its order now. Next I look at the list on a narrow screen."], ["step", "web/list.js", 1, 90], ["step", "git diff --stat", 1, 60], ["step", "npm run lint", 0, 3400], ["step", "web/list.css", 1, 70], ["said", "设置页的中英文说明写好了，正在核对和界面上的叫法是否一致。"],
  ["step", "rg -n \"pageOf\" modules/search", 1, 120], ["step", "docs/settings.zh-CN.md", 1, 80], ["step", "node tools/measure.mjs --vault large", 1, 41000], ["step", "git commit -qm \"fix(search): keep the order when two devices write\"", 1, 210], ["said", "The slowest vault takes 41 s; before it was 126 s. I write that into the report."], ["step", "swarm note \"the height of a row is 36 px\"", 1, 340]];
const MODELS = [["opus", "anthropic-1/claude-opus-5-6"], ["astra", "openai-1/gpt-6.3-astra"], ["neon", "google-1/gemini-4-neon"], ["deepseek", "deepseek-1/deepseek-flash"], ["helium", "google-2/gemini-helium"], ["kimi", "kimi-1/k3.2-flash"], ["minimax", "minimax-api-1/MiniMax-M4"]];

export async function play(hub, scene, load, { isStill = false, hours = scene === "small" ? 1.2 : 9 } = {}) {
  const [{ addTask, move, close }, { post }, { book }, { openZone }, { keep, write }, { noted }, { record }, { cut }, { send }, asking] = await Promise.all(["task", "message", "usage", "zone", "context", "allowance", "machine", "period", "message/send", "session/ask"].map((name) => load("modules/" + name + ".mjs")));
  const { root } = { root: process.env.SWARM_ROOT }, files = path.join(root, "files");
  fs.mkdirSync(files, { recursive: true });
  const PASSED = [18, 38, 61], printed = await Promise.all(PASSED.map((passed) => Promise.all([0, 1, 2, 3].map((failed) => hub.objects.put(Buffer.from(printout(passed, failed)), { holder: "scene" })))));
  let seed = 5;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = (list) => list[Math.floor(rnd() * list.length)], real = Date.now();
  const most = { lively: 18, deep: 26, small: 2, large: 99, wide: 48 }[scene], many = { lively: 58, deep: 130, small: 5, large: 210, wide: 420 }[scene], zones = ZONES[scene];
  const goesOn = ["lively", "deep", "wide"].includes(scene);
  let t = real - hours * 60 * M;
  hub.now = () => Math.floor(t);
  hub.clock.sync();
  hub.setTo("userLanguage", "zh");
  const session = (name, fields) => { hub.tables.session.add({ name, harness: { anthropic: "claude", openai: "codex" }[fields.account?.split("-")[0]] ?? "pi", state: "working", since: t, moved: t, noted: {}, turns: 1, context: 5, effort: "high", ...fields }); hub.tables.post.add({ session: name, zone: fields.zone ?? "", role: fields.role, state: "held", since: t, by: "hub" }); const data = { title: fields.title }; hub.emit("session.opened", { ref: "session/" + name, zone: fields.zone, by: "hub", data }); hub.emit("session.working", { ref: "session/" + name, zone: fields.zone, by: name, data }); };
  const live = [];
  let n = 0, requests = [];
  const modules = [];
  const crowd = [];
  hub.tx(() => {
    session("lead-1", { role: "lead", title: "Lead", model: "opus", account: MODELS[0][1], effort: "max", context: 34 });
    for (const [id, title] of zones) openZone(hub, id, { title, auto: 0 }, "lead-1");
    if (scene !== "small") for (const [i, [zone]] of zones.entries()) if (i % 2 === 0) session("coord-" + zone, { role: "coord", zone, title: "Coordinates " + zone, model: "opus", account: MODELS[0][1], context: 20 + i });
    requests = [addTask(hub, { kind: "request", title: "让搜索能找到所有内容，包括图片和 PDF", state: "doing", spec: { words: "请让搜索能找到所有内容，包括图片和 PDF", points: [{ n: 1, text: "Search covers notes, pictures and PDF" }] } }, "lead-1")];
    if (scene !== "small") requests.push(addTask(hub, { kind: "request", title: "Search on the phone as fast as on the Mac", state: "doing", spec: { words: "手机上搜索要和电脑一样快" } }, "lead-1"));
    if (scene === "lively") hub.tables.post.add({ session: "coord-core", zone: "docs", role: "verify", state: "held", since: t, by: "lead-1" });
    for (const [i, title] of (scene === "small" ? [] : MODULES).entries()) modules.push(addTask(hub, { kind: "module", title, zone: zones[(2 * i + 1) % zones.length][0], state: "doing", parent: requests[i % requests.length].id, why: "One can judge it as a whole.", spec: { done: ["a word is found in every kind of file", "the answer comes within 200 ms"] } }, "lead-1"));
  });
  const add = () => { const [zone] = scene === "large" ? zones[Math.floor(zones.length * rnd() ** 1.6)] : pick(zones), prev = crowd.filter((one) => !hub.tables.task.get(one.id).era && (one.zone === zone || rnd() < 0.05)).filter(() => rnd() < 0.3).slice(-2), own = modules.filter((one) => one.zone === zone); const made = addTask(hub, { zone, kind: rnd() < 0.18 ? "fix" : pick(["build", "build", "build", "design", "docs", "research"]), title: TITLES[n++ % TITLES.length] + (n > TITLES.length ? " (" + Math.ceil(n / TITLES.length) + ")" : ""), priority: pick([0, 1, 2, 2, 2, 2, 3]), size: pick(["S", "M", "M", "L"]), parent: (rnd() < 0.8 && modules.length ? pick(own.length && rnd() < 0.88 ? own : modules) : pick(requests)).id, tags: TAGS.filter(([, often]) => rnd() < often).map(([tag]) => tag), why: "Without it a search misses what people remember best.", spec: { done: ["a note, a picture and a PDF are found by the same word", "the index is ready after one minute for 10,000 notes"] }, needs: prev.map((p) => ({ needs: p.id })) }, "lead-1"); crowd.push(made); return made; };
  hub.tx(() => { for (let i = 0; i < many; i++) add(); });
  // One module is repeated until a figure is good enough: two of its four rounds are over, the third is being worked on
  let loop;
  const PARTS = [["Measure the search on the large vault", "S"], ["Read the index in parts", "L"], ["Keep the last answers in memory", "M"], ["Stop a search that nobody waits for", "M"], ["Write down how speed is measured", "S"], ["Compare two orders of the index", "M"], ["Measure it once more on the phone", "S"], ["Warm up the index after the start", "L"]];
  const part = (count) => { for (const [title, size] of PARTS.splice(0, count)) addTask(hub, { zone: zones[0][0], kind: "build", title, size, priority: 1, parent: loop.id, spec: { limits: { once: true }, done: ["the numbers are in the report"] } }, "lead-1"); };
  const rounds = [[0.55, 410, 5.1, 2], [0.96, 230, 6.7, 3]];
  const turn = () => {
    if (scene !== "small" && isCut && !loop) {
      loop = addTask(hub, { kind: "module", title: "Answer every search within 200 ms", zone: zones[0][0], state: "doing", owner: "lead-1", parent: requests[0].id, why: "People stop typing when the list lags behind.", spec: { limits: { until: "speed.p95 < 200ms", most: 4, budget: { cost: 30 }, due: real + 30 * 60 * M },
        conditions: [{ name: "unit_tests", by: "command", command: "npm test -- search", rule: "failed == 0", must: true, weight: 1 }, { name: "speed", by: "command", command: "npm run speed", rule: "p95 < 200ms", must: true, weight: 2 }, { name: "errors", by: "agent", text: "Every error says what to do next", must: true, weight: 1 }, { name: "guide", by: "agent", text: "The guide shows how speed is measured", must: false, weight: 1 }] } }, "lead-1");
      part(3);
    }
    const [after, p95, cost, held] = rounds[0] ?? [];
    if (!loop || !after || t < real - (1 - after) * hours * 60 * M) return;
    rounds.shift();
    move(hub, loop.id, "verify", "lead-1");
    close(hub, loop.id, "again", { met: false, score: held / 4, cost, unit_tests: { is: true, passed: 14, failed: 0 }, speed: { is: false, p95 }, errors: { is: held > 2 }, guide: {} }, ["speed: p95 is " + p95 + " ms"], { by: "lead-1" });
    part(rounds.length ? 2 : 3);
  };
  const REASONS = ["its account is used up until 17:00", "the machine has 3 memory free, 8 are needed", "only opus may, and all its places are taken; without that it would begin now", "one after the other"];
  const queue = () => { hub.live.queue = new Map(hub.tables.task.all("WHERE state = 'ready' AND era IS NULL AND kind NOT IN ('request', 'module')").map((task, i) => [task.id, REASONS[i % REASONS.length]])); hub.touch("queue/now"); };

  const begin = () => {
    const ready = hub.tables.task.all("WHERE state = 'ready' AND kind NOT IN ('request', 'module')");
    if (!ready.length || live.length >= most) return;
    const task = pick(ready), [model, account] = pick(MODELS), name = task.zone + "-t" + task.number + "-" + model;
    if (hub.tables.session.get(name)) return;
    session(name, { role: "build", zone: task.zone, title: task.title, task: task.id, model, account, note: pick(NOTES) });
    move(hub, task.id, "doing", "hub", { owner: name });
    live.push({ name, zone: task.zone, task: task.id, until: t + M * (scene === "large" ? 60 + rnd() * 400 : 15 + rnd() * 55) });
  };
  const work = (minutes) => { for (const s of live) { const row = hub.tables.session.get(s.name); for (let i = 1 + row.turns % 3; i--;) { const [kind, text, ok = null, ms = null] = STEPS[(5 * row.turns + i + s.name.length) % STEPS.length]; hub.store.run("INSERT INTO spoken(session,shift,zone,at,kind,text,ok,ms) VALUES(?,0,?,?,?,?,?,?)", s.name, s.zone, Math.floor(t - i * 400), kind, text, ok, ms); } hub.tables.session.set(s.name, { context: Math.min(84, row.context + rnd() * 0.7 * minutes), turns: row.turns + Math.ceil(minutes), moved: t, note: rnd() < 0.2 ? pick(NOTES) : row.note }); book(hub, row, [{ at: t, account: row.account, input: 900 + Math.floor(rnd() * 9000), output: 800 + Math.floor(rnd() * 4000), read: Math.floor(90000 * rnd()), write: Math.floor(4000 * rnd()), cost: rnd() * 0.6, ms: 4000 + rnd() * 40000 }]); } };
  let asked = null;
  const talk = () => {
    if (live.length < 2) return;
    if (asked && !hub.store.value("SELECT 1 FROM message WHERE id = ? AND era IS NULL AND state NOT IN ('held', 'planned', 'dropped')", asked.id)) asked = null; // a chapter closed over it, or the guard kept it
    const a = pick(live), near = live.filter((s) => s.zone === a.zone && s !== a), b = rnd() < 0.18 ? { name: "lead-1" } : near.length && rnd() < 0.6 ? pick(near) : pick(live), [kind, text] = TALK[Math.floor(rnd() * TALK.length)];
    if (a.name === b.name || (kind === "answer" ? !asked : kind === "question" && asked) || (["decision", "result"].includes(kind) && b.zone && b.zone !== a.zone)) return; // what is settled in a zone only its own people say
    const from = hub.tables.session.get(kind === "answer" && asked ? asked.to : a.name), to = kind === "answer" && asked ? asked.from : b.name;
    if (!from || from.ended || from.name === to || hub.tables.session.get(to)?.ended) return;
    const about = hub.tables.task.get(from.task)?.number; // whoever says the same again and again without a word about what is held back in the end
    const { id } = post(hub, { from: { ...from, person: "user", trust: "swarm" }, to: [to], kind, text: about ? text + " (T" + about + ")" : text, re: kind === "answer" && asked ? asked.id : undefined, decision: kind === "decision" });
    hub.store.run("UPDATE receipt SET handed = ?, read = ? WHERE message = ?", t + 300, t + 9000 * rnd(), id);
    if (kind === "question") asked = ["open", "done"].includes(hub.tables.message.get(id)?.state) ? { id, from: from.name, to } : null; // what the guard holds back nobody can answer
    else if (kind === "answer") asked = null;
  };
  const end = () => {
    for (const s of live.filter((one) => one.until < t)) {
      const task = hub.tables.task.get(s.task);
      if (task.state === "doing") { move(hub, s.task, "verify", s.name, { text: "handed in" }); s.until = t + M * (4 + 14 * rnd()); }
      else if (rnd() < 0.16) { move(hub, s.task, "doing", "tester", { tries: (task.tries ?? 0) + 1, text: "T" + task.number + " " + task.title + " came back: " + pick(WHY) }); s.until = t + M * 14; }
      else { move(hub, s.task, "done", s.name); hub.tables.session.set(s.name, { state: "closed", ended: t, why: "its work is done" }); hub.emit("session.closed", { ref: "session/" + s.name, zone: task.zone, by: "hub" }); live.splice(live.indexOf(s), 1); }
    }
  };
  const machines = () => { const wave = Math.sin(t / (40 * M)); record(hub, "here", { cpu: 46 + 28 * wave + 8 * rnd(), cores: 18, load: 11 + 6 * wave, free: 22 - 9 * wave, memory: 64, pressure: 1, disk: 412 }); record(hub, "mini", { cpu: 30 - 18 * wave + 6 * rnd(), cores: 10, load: 4 - 2 * wave, free: 6 + 2 * wave, memory: 16, pressure: 1, disk: 96 }); };
  const test = () => { const s = pick(live); if (!s) return; const lot = Math.floor(rnd() * PASSED.length), passed = PASSED[lot], failed = rnd() < 0.16 ? 1 + Math.floor(rnd() * 3) : 0, id = hub.tables.run.add({ log: printed[lot][failed], at: t, command: "npm test", label: pick(["Index", "Search on the phone", "两台设备", "Pictures", "PDF"]), machine: rnd() < 0.4 ? "mini" : "here", weight: 1, task: s.task, zone: s.zone, session: s.name, state: failed ? "failed" : "passed", code: failed ? 1 : 0, seconds: 4 + rnd() * 80, passed, failed, skipped: 0 }), title = hub.tables.task.get(s.task).title; hub.emit("run." + (failed ? "failed" : "passed"), { ref: "run/" + id, zone: s.zone, by: s.name, level: failed ? 2 : 0, data: { task: s.task, title, who: s.name, time: "41 s", say: failed ? "{who} found a failing check for “{title}” after {time}; the hub will investigate." : "{who} checked “{title}” in {time}; it passed." } }); };
  const paper = () => { const s = pick(live); if (!s) return; const file = path.join(files, s.name + "-" + Math.floor(rnd() * 1e6) + ".md"); fs.writeFileSync(file, "# " + pick(["What the large vault showed", "索引的测量结果", "How a page becomes blocks", "Report"]) + "\n\nThe index of 10,000 notes takes 41 s; before it was 126 s. Memory stays below 300 MB.\n\n| Vault | Notes | Time |\n| --- | --- | --- |\n| small | 200 | 0.6 s |\n| large | 10,000 | 41 s |\n"); keep(hub, { path: file, kind: pick(["report", "evidence", "brief", "handover"]), task: s.task, session: s.name, zone: s.zone }, s.name); };

  // Two machines and what works on them: one harness was tried through, one is signed out, one is new
  const reach = () => {
    const machine = (id, have, free, more) => hub.tables.resource.put({ id, kind: "machine", person: "user", node: id, have, has: ["git"], free, most: {}, load: {}, state: "ready", n: 1, seen: real, ...more });
    hub.tables.resource.set("here", { seen: real });
    machine("mini", { cores: 10, memory: 16, disk: 460 }, { cores: 3, memory: 5, disk: 96 });
    live.slice(0, 7).forEach((one, i) => { const node = i % 3 ? "here" : "mini", start = real - (3 + 17 * i) * M; hub.tables.lease.add({ id: "trial-" + i, node, what: one.role === "test" ? "verify" : "work", request: "{}", digest: "trial", takes: { [node]: { cores: 1 + (i % 2), memory: 2 + (i % 3) } }, person: "user", zone: one.zone, task: one.task, session: one.name, epoch: [1, 1], state: "held", ahead: 0, asked: start, start }); });
    hub.tables.share.add({ resource: "mini", whom: zones.at(-1)[0], most: { cores: 4, memory: 8 }, available: { cores: 4, memory: 8 }, until: real + 26 * 60 * M, at: real - 60 * M, by: "user" });
    const tried = (bad) => ({ live: true, steps: ["start", "message", "tool", "stop", "end", "resume", "recall"].map((step) => ({ step, ok: step !== bad, ms: 900 + 700 * rnd() })) });
    for (const row of [{ id: "claude", version: "3.1.2", state: "good", accounts: [{ id: "a" }, { id: "b" }], models: [{ name: "Opus" }, { name: "Sonnet" }], proof: tried() }, { id: "codex", version: "0.180.0", state: "bad", why: "not signed in", accounts: [{ id: "c" }], models: [{ name: "Astra" }], proof: tried("resume") }, { id: "pi", version: "1.12.0", state: "new", why: "model trial needs consent", accounts: [{ id: "d" }], models: [{ name: "Neon" }, { name: "Kimi" }], proof: { steps: [{ step: "start", ok: true, ms: 800 }, { step: "end", ok: true, ms: 90 }] } }]) hub.tables.harness.put({ use: 1, checked: real - 5 * 60 * M, ...row });
  };

  let isCut = scene === "small", stepNo = 0;
  const goOn = (to) => { while (t < to) {
    const minutes = scene === "large" ? 3 : 1.5 + rnd() * 3;
    t = Math.min(real, t + M * minutes);
    hub.tx(() => {
      for (let i = 0; i < (scene === "large" ? 4 : 1); i++) begin();
      work(minutes);
      hub.store.run("UPDATE receipt SET handed = coalesce(handed, ?), read = coalesce(read, ?) WHERE read IS NULL AND reader != 'user'", t, t); // nobody runs here who would fetch his mail
      for (let i = 0; i < (scene === "large" ? 5 : 1); i++) if (rnd() < 0.75) talk();
      if (rnd() < 0.3) test();
      if (rnd() < 0.2) paper();
      if (stepNo++ % 3 === 0) machines();
      end();
      turn();
      if (goesOn && rnd() < 0.25) add();
    });
    if (!isCut && t > real - (hours - 2.5) * 60 * M) { isCut = true; asked = null; cut(hub, { name: scene === "large" ? "第一阶段" : "Reading of pictures" }, { name: "user", role: "user" }); }
  } hub.clock.sync(); };
  // A plan goes through several hands: two changes join by themselves, a third one meets the first in the same place and waits
  const plan = (rights, writing) => "# How the log is read\n\nEach record is one line. The first 12 bytes are the time, then come its level and its text. Whoever reads it need not know how a text is made.\n\n## Rights\n\nEverybody can read. " + rights + "\n\n## Writing\n\n" + writing + "\n";
  const [atEnd, beside] = ["A record is added at the end of the file.", "A record is written beside the file first and renamed when it is whole, so that a power cut leaves no half record."], [own, tester, guest] = ["The author can write.", "The author and the tester can write.", "The author can write, and guests can propose changes."];
  const drafts = scene === "small" ? [] : [[0.45, "coord-", plan(own, atEnd), undefined, "Says what a record is"], [0.35, "lead-1", plan(own, beside), 1, "Written beside the file first"], [0.3, "coord-", plan(tester, atEnd), 1, "The tester can write too"], [0.12, "lead-1", plan(guest, atEnd), 1, "Rights for guests"]], zone = zones[0][0], place = zone + ":/plans/log.md";
  /** A hub that copies itself in the night takes no writing for a moment. */
  const calm = async (act) => { for (;;) { await hub.live.far?.fence?.promise; try { return await act(); } catch (error) { if (error.status !== 503) throw error; } } };
  const written = drafts.map(([before, who, body, base, why]) => [before * hours, () => write(hub, { path: place, type: "plan", title: "How the log is read", text: body, base, why }, hub.tables.session.get(who === "coord-" ? who + zone : who))]);
  // What the swarm has written down for its agents: a skill since which more tasks pass at once, one that made it worse, a new one, and words of its own for whoever builds in the first zone
  const skill = (name, description, steps) => "---\nname: " + name + "\ndescription: " + description + "\n---\n# " + name + "\n\n" + steps.map((one, i) => (i + 1) + ". " + one).join("\n") + "\n", KIT = scene === "small" ? [] : [
    [zone + ":/kit/skill/measure-search/SKILL.md", "skill", skill("measure-search", "Measure a search on the small and on the large vault and say the slowest of three runs. Use before and after every change of the index.", ["Run node tools/measure.mjs --vault small.", "Do it again with --vault large, three times.", "Write the slowest time into the report."]), { n: 8, good: 7, first: 0.875, seconds: 2400, before: { n: 40, good: 22, first: 0.55, seconds: 3300, version: null }, verdict: "better", p: 0.03, tail: "upper" }],
    ["swarm:/kit/skill/pictures-in-reports/SKILL.md", "skill", skill("pictures-in-reports", "Put a picture of the page beside each finding of a report. Use when somebody has to judge how something looks.", ["Take the picture at 1440 and at 390 px.", "Say below it what one should see."]), { n: 8, good: 4, first: 0.5, seconds: 5200, before: { n: 50, good: 41, first: 0.82, seconds: 3600, version: null }, verdict: "worse", p: 0.04, tail: "lower" }],
    ["swarm:/kit/skill/split-a-large-task/SKILL.md", "skill", skill("split-a-large-task", "Cut a task that takes longer than a day into parts that can be proven one by one.", ["Name what each part proves.", "Let the first part be useful by itself."])],
    [zone + ":/kit/instruction/build.md", "instruction", "## Author\n\nEvery change of the index is measured on the large vault before it is handed in. Read the plan of the log first: core:/plans/log.md.\n"]
  ];
  const { local } = await load("core/rights.mjs");
  written.push(...KIT.map(([path, type, text, result], i) => [(0.6 - 0.02 * i) * hours, async () => {
    const made = await write(hub, { path, type, text, why: "It went well more than once" }, local);
    if (made.state !== "beside") return;
    hub.tx(() => hub.store.run("UPDATE version SET by = 'mia' WHERE entry = ?", made.id)); // a skill counts only after another person than its author has read it
    await hub.do("file.accept", { words: ["A" + made.id + "@" + made.version, "read it, and it says what to do"] }, local);
    if (result) hub.tx(() => {
      hub.store.run("INSERT INTO skill_result VALUES(?,?,?,?)", made.id, made.version, hub.now(), JSON.stringify(result));
      hub.store.run("INSERT INTO used(task,entry,n,session,at) SELECT id, ?, ?, owner, ? FROM task WHERE state = 'done' AND owner IS NOT NULL ORDER BY number LIMIT ?", made.id, made.version, hub.now(), result.n + 3);
    });
  }]));
  const met = scene === "small" ? [] : encounters(hub, { zone, addTask, send, asking, live });
  for (const [before, act] of [...written, ...met].sort(([a], [b]) => b - a)) { goOn(real - before * 60 * M); await calm(act); }
  goOn(real);
  if (drafts.length) for (const name of ["lead-1", ...live.filter((one) => one.zone === zone).slice(0, 2).map((one) => one.name)]) await calm(() => hub.do("read", { words: [place] }, { ...hub.tables.session.get(name), person: "user", trust: "swarm" }));
  await calm(() => hub.tx(() => {
    for (const [account, used, hour] of [["anthropic-1", 0.62, 3], ["openai-1", 0.93, 1.4], ["google-1", 0.31, 4], ["kimi-1", 0.08, 120]]) noted(hub, account, [{ window: "5h", used, resets: real + hour * 60 * M }, { window: "week", used: used * 0.7, resets: real + 71 * 60 * M }]);
    if (scene === "small") return;
    repositories(hub, { zones, real });
    const some = live.slice(0, 4);
    for (const [i, how] of ["waiting", "blocked", "idle", "lost"].entries()) if (some[i] && scene === "large") { hub.tables.session.set(some[i].name, { state: how }); hub.emit("session." + how, { ref: "session/" + some[i].name, zone: some[i].zone, by: "hub", level: how === "idle" ? 0 : 2 }); }
  }));
  hub.now = () => (t = Date.now());
  hub.clock.sync();
  hub.tx(reach);
  queue();
  if (!goesOn || isStill) return;
  const next = () => { if (!hub.live.far?.fence) hub.tx(() => { t = Date.now(); const dice = rnd(); if (dice < 0.55) talk(); else if (dice < 0.68) { const s = pick(live); if (s) { s.until = 0; end(); } } else if (dice < 0.8) begin(); else if (dice < 0.86) add(); else if (dice < 0.93) test(); else { work(1); paper(); } if (rnd() < 0.2) machines(); }); queue(); setTimeout(next, 500 + 2600 * Math.random()); };
  next();
}
