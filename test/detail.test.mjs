import "./home.mjs";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

globalThis.document = { documentElement: { lang: "en" }, addEventListener() {}, querySelector: () => null };
globalThis.innerWidth = 1440;
globalThis.location = { hash: "#/tasks", search: "" };
globalThis.addEventListener = () => {};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

afterEach(() => {
  document.documentElement.lang = "en";
  location.search = "";
});
const NONE = { said: { facts: [] }, kit: { instructions: [], skills: [], servers: [], plugins: [], tools: { allow: [] } } }, fixtures = new Map(Object.entries(NONE));
globalThis.fetch = async url => Response.json(fixtures.get(new URL(url, "http://board").pathname.slice(5)) ?? []);
const { pages, sheet } = await import("../web/sheet.js");
const { operations } = await import("../web/operations.js");
const { route } = await import("../web/route.js");
const { t } = await import("../web/say.js");
const { sentence } = await import("../web/plain.js");
const { state } = await import("../web/store.js");
state.range = {};
await pages.send(); // in a browser they come with the first page that is opened
const nodes = tree => [tree].flat(Infinity).flatMap(n => n?.children ? [n, ...nodes(n.children)] : n == null ? [] : [n]);
const words = list => list.filter(n => typeof n === "string").join(" ");
async function draw(open) {
  sheet({ open });
  await new Promise(resolve => setImmediate(resolve));
  return nodes(sheet({ open }));
}

test("a linked story occupies a whole page, without changing ordinary drawer routes", () => {
  location.hash = "#/task/one%2Ftwo";
  assert.deepEqual(route(), { view: "tasks", params: { open: "task/one/two", full: true } });
  location.hash = "#/tasks?open=task%2Fpaper";
  assert.deepEqual(route(), { view: "tasks", params: { open: "task/paper" } });
  location.hash = "#/tasks";
});

test("a named task opens wider and says how it went and why it came back, not a branch or a hash", async () => {
  fixtures.set("task", {
    id: "paper", n: 8, title: "Read a PDF", state: "done", type: "build", branch: "paper/build-8", at: 1, started: 1, finished: 9_000_000, spec: { done: ["All pages"], said: "Nine checks passed on 7c86159.", commit: "7c86159" },
    spans: [{ state: "doing", at: 1, end: 5_000_000, ms: 5_000_000, by: "writer" }, { state: "verify", at: 5_000_000, end: 9_000_000, ms: 4_000_000, by: "reader" }],
    attempts: [{ at: 1, end: 5_000_000, ms: 5_000_000, handed: 5_000_000, by: "writer", sessions: [{ name: "writer" }], returned: 9_000_000, review: { at: 5_000_000, end: 9_000_000, ms: 4_000_000, by: "reader", passed: false, text: "Two of the nine pages are empty." } }], history: []
  });
  const list = await draw("task/paper");
  assert.ok(list.some(n => n.props?.href?.endsWith("#/task/paper")));
  assert.equal(nodes(list.find(n => n.props?.class === "proof")).filter(n => n.props?.["data-sign"] === "state/passed").length, 1);
  assert.match(words(nodes(list.find(n => n.props?.class === "story-sums"))), /Took 2\.5 h/);
  assert.match(words(list), /Took 2\.5 h.*Main line.*Built.*Tested.*Done when.*All pages.*Built.*writer.*Sent back.*Two of the nine pages are empty\./);
  assert.ok(list.some(n => n.props?.["aria-label"]?.startsWith("Test: sent back")), "the picture says each state at a touch");
  assert.doesNotMatch(words(list), /7c86159|paper\/build-8|task\.doing/);
  document.documentElement.lang = "zh-CN";
  assert.match(words(await draw("task/paper")), /退回.*Two of the nine pages are empty/, "the original stands until its translation arrives");
  fixtures.set("task", { ...fixtures.get("task"), id: "paper-2", translations: [{ text: "Two of the nine pages are empty.", zh: "九页中有两页是空的。", en: "Two of the nine pages are empty." }] });
  assert.match(words(await draw("task/paper-2")), /退回.*九页中有两页是空的/);
});

test("a session is told as a day: its work, its context, what it said and who went on; never its last step as code", async () => {
  fixtures.set("session", {
    name: "writer", role: "build", parent: "coordinator", state: "closed", since: 0, ended: 7_200_000, after: "next", turns: 12, context: 70, cost: 3, step: "const x = await run(1)", spans: [{ state: "working", at: 0, end: 3_600_000, ms: 3_600_000 }], durations: { working: 3_600_000 },
    usage: [{ at: 1000, output: 500 }], contexts: [{ at: 0, context: 1 }, { at: 1_800_000, context: 30 }, { at: 3_600_000, context: 70 }], messages: [{ id: 3, at: 5000, type: "question", from: "writer", to: ["reader"], text: "Which of the two folders holds the pages?" }],
    tasks: [{ id: "paper", title: "Read a PDF", state: "done", part: "build", at: 0, end: 3_600_000, note: "All nine pages are read." }], last: { at: 7_000_000, text: "Everything is handed over to the next one." }, history: []
  });
  const page = await draw("session/writer"), session = words(page);
  assert.ok(page.some(n => n.props?.class === "curve"), "the context is a curve");
  assert.equal(page.filter(n => n.props?.class === "hours").length, 1);
  const letter = page.find(n => n.props?.class?.includes("hours-mark"));
  assert.match(letter.props.href, /message(?:%2F|\/)3/);
  assert.match(letter.props.tip, /reader.*Which of the two folders/);
  assert.match(session, /Everything is handed over.*At work 1 h.*Tokens 500.*Cost \$3\.00.*Context 70%.*Read a PDF.*All nine pages are read\..*Which of the two folders/);
  assert.match(session, /No answer came/);
  assert.ok(page.some(n => n.props?.href?.includes("coordinator")) && page.some(n => n.props?.href?.includes("next")));
  assert.doesNotMatch(session, /await run/);
  fixtures.set("session", { ...fixtures.get("session"), state: "working", since: Date.now() - 3_600_000, ended: undefined, after: undefined });
  assert.match(words(await draw("session/writer-now")), /Works on a step/);
});

test("P3 a session shows its last steps in words, the newest first, the same one again as one, and what it was given to work with", async () => {
  const now = Date.now(), facts = [["step", "cd /opt/work/orbit && node --test test/a.test.mjs 2>&1 | tail -5", 1, 2100], ["step", "/opt/work/orbit/web/list.css", 1, 40], ["step", "npm run lint", 0, 3400], ["step", "npm run lint", 0, 3000], ["said", "The list keeps its place. Now I look at it on a phone."], ["step", '{"pattern":"pageOf","path":"/opt/work"}', null, null]].map(([kind, text, ok, ms], i) => ({ at: now - 60_000 + 1000 * i, kind, text, ok, ms }));
  const kit = { instructions: [{ name: "common" }, { name: "build" }], skills: [{ name: "swarm-git" }], servers: [], plugins: [], tools: { allow: ["read", "shell"] } };
  fixtures.set("said", { facts }).set("kit", kit).set("session", { name: "ben", role: "build", state: "working", zone: "core", since: now - 3_600_000, posts: [{ zone: "core", role: "build", state: "held", main: true }, { zone: "docs", role: "verify", state: "held" }], files: [{ id: 4, kind: "brief", title: "Brief of Read a PDF", at: now }], context: 41 });
  await draw("session/ben"); // only then it knows whom to ask for
  const page = await draw("session/ben"), steps = page.filter((n) => n.props?.class === "step"), told = steps.map((n) => words(nodes(n).slice(1)).replace(/^[\d:]+ /, "").replace(/\s+/g, " ").trim());
  assert.deepEqual(told, ["Command pageOf", "Its words The list keeps its place. Now I look at it on a phone.", "Command npm run lint 2 times, 3.0 s", "File web/list.css", "Ran tests node --test test/a.test.mjs 2>&1 | tail -5 2.1 s"]);
  assert.deepEqual(steps.map((n) => nodes(n).find((one) => one.props?.["data-sign"])?.props["data-sign"]), ["state/doing", undefined, "state/bad", undefined, undefined], "only what failed and what goes on has a sign");
  assert.match(words(page), /also Tester, docs.*What it was given.*Brief.*Instructions.*common, build.*2.*Skills.*swarm-git.*Tools/s);
  assert.match(words(nodes(page.find((n) => n.props?.class === "story-sums"))), /Context 41%/, "without a course it is a figure");
  assert.ok(!page.some((n) => n.props?.class === "hours"), "one reading is no picture");
  for (const [key, own] of Object.entries(NONE)) fixtures.set(key, own);
});

test("P4 a module shows its rounds with what each lacked, and beside them its tasks by their whole names", async () => {
  const H = 3_600_000, conditions = [{ name: "speed", by: "command", rule: "p95 < 200ms" }, { name: "clear", by: "agent", text: "Every error says what to do next" }], round = (n, p95, clear) => ({ n, at: n * H, ended: (n + 1) * H, met: false, facts: { speed: { is: false, p95 }, clear: { is: clear } }, lacked: ["speed: p95 is " + p95] });
  fixtures.set("tasks", { rows: [{ id: "a", n: 2, type: "build", state: "done", title: "Read the index in parts", owner: "ada", started: H, finished: 2 * H }, { id: "b", n: 3, type: "build", state: "waiting", title: "Warm up the index after the start" }] });
  fixtures.set("task", { id: "fast", n: 1, type: "module", state: "held", title: "Answer every search within 200 ms", at: 0, children: ["a", "b"], conditions, spec: { limits: { until: "speed.p95 < 200ms", most: 4 } }, rounds: [round(1, 410, false), round(2, 230, true)] });
  await draw("task/fast");
  const page = await draw("task/fast"), sides = nodes(page.find((n) => n.props?.class === "sides")).find((n) => n.props?.class === "sides").children, said = sides.map((side) => words(nodes(side)).replace(/\s+/g, " "));
  assert.match(said[0], /^Rounds.*410 ms.*230 ms.*Round 1 lacked Speed: 410 ms, has to be below 200 ms Every error says what to do next Round 2 lacked Speed: 230 ms, has to be below 200 ms/);
  assert.match(said[1], /^Its tasks 2 Warm up the index after the start Read the index in parts ada 1(?:\.0)? h/);
  assert.match(said.join(" "), /Done when 2 required/);
  fixtures.delete("tasks");
});

test("P4 a request says its sentence once, and the line for one thing more stands at the end of its points", async () => {
  const { isSame } = await import("../web/plain.js"), sentence = "Find a line in a log of 1 GB within a second", ask = (n, words) => ({ n, v: 1, words, state: "planned", all: 1, done: 0, tasks: [] });
  for (const [a, b, same] of [["让搜索能找到图片和 PDF", "请让搜索能找到图片和PDF。", true], ["Find a line", "Please find a line.", true], ["Find a line", "Find a line and show three lines around it", false], ["", "", false]]) assert.equal(isSame(a, b), same, a);
  fixtures.set("task", { id: "wish", n: 1, type: "request", state: "doing", title: sentence, at: 0, spec: { words: sentence + ".", points: [{ n: 1, text: sentence }] } }).set("points", [ask("1", sentence)]);
  await draw("task/wish");
  const one = words(await draw("task/wish"));
  assert.equal(one.split(sentence).length, 2, one);
  assert.match(one, /Asked for.*All of it.*in the plan.*0 \/ 1/s);
  fixtures.set("task", { ...fixtures.get("task"), id: "wishes", n: 2 }).set("points", [ask("1", sentence), ask("2", "Show three lines around it")]);
  await draw("task/wishes");
  assert.match(words(await draw("task/wishes")), new RegExp("Asked for.*1 " + sentence + ".*2 +Show three lines around it", "s"));
  fixtures.delete("points");
});

test("A1 a request shows its number, who has taken it and whether it has been read, in the list as on its page", async () => {
  const { receivedBy, requestList } = await import("../web/points.js"), now = Date.now(), ask = (own) => ({ id: "coast", n: 41, type: "request", title: "Draw the coast", state: "doing", at: now, created: now, ...own });
  const rowOf = (task) => words(nodes(nodes([requestList([task])]).find((one) => /request-row/.test(one.props?.class ?? "")))).replace(/\s+/g, " ");
  assert.match(rowOf(ask({ owner: "pilot", read: now })), /Draw the coast .*pilot Read T41/);
  assert.match(rowOf(ask({})), /Draw the coast .*Not read yet T41/);
  assert.deepEqual([ask({}), ask({ handed: now }), ask({ owner: "pilot", read: now })].map((task) => receivedBy(task).join(", ").replace(/[\d:]+$/, "TIME")), ["nobody has taken it yet, not read yet", "nobody has taken it yet, delivered, not read yet", "pilot has taken it, read TIME"]);
  fixtures.set("task", ask({ owner: "pilot", read: now, spec: { words: "Draw the coast" } }));
  await draw("task/coast");
  assert.match(words(await draw("task/coast")), /In progress, Request T41, .*pilot has taken it, read/);
});

test("S1-06 a request can be accepted where its points stand, and until then each of them says what it waits for and how long", async () => {
  const now = Date.now(), before = { ...state }, { verbs } = await import("../web/act.js"), { requestPoints } = await import("../web/points.js"), task = { id: "map", n: 40, type: "request", state: "doing", title: "A larger map", zone: "core", created: now - 720_000, spec: {} };
  const point = (n, own) => ({ n: String(n), v: 1, words: "Point " + n, at: now - 120_000, tasks: [], all: 1, done: 0, ...own }), child = (id, own) => [id, { id, n: Number(id.slice(1)), title: "Task " + id, type: "build", parent: "map", changed: now - 240_000, needs: [], ...own }];
  Object.assign(state, { ready: true, live: true, owner: true, who: { person: "user", rights: { "*": 5 } }, notices: [], queue: [], tasks: new Map([child("t41", { state: "verify" }), child("t42", { state: "waiting", needs: ["t41"] }), child("t43", { state: "doing" })]) });
  verbs.set("settle", { name: "settle", kind: "verb", right: "see", args: [{ name: "id" }, { name: "answer" }, { name: "rev" }] });
  const drawn = async (list) => { fixtures.set("points", list); state.seq++; const { forget } = await import("../web/store.js"); forget("points of map"); requestPoints(task); for (let i = 0; i < 8; i++) await new Promise((done) => setImmediate(done)); return nodes(requestPoints(task)); };
  let list = await drawn([point(1, { state: "doing", tasks: ["t41", "t42"], all: 2 }), point(2, { state: "planned", tasks: ["t42"] }), point(3, { state: "new" }), point(4, { state: "done", done: 1 })]);
  assert.match(words(list).replace(/\s+/g, " "), /Point 1 In test for 4 min Task t41 and 1 more 0 \/ 2 .*Point 2 Waiting for 4 min Waits for “Task t41” 0 \/ 1 .*Point 3 not planned yet for 2 min .*Point 4 done 1 \/ 1/);
  assert.doesNotMatch(words(list), /ready for you|Accept/);
  list = await drawn([point(1, { state: "done", done: 1 }), point(2, { state: "later" }), point(3, { state: "no" })]);
  assert.match(words(list).replace(/\s+/g, " "), /as soon as this has ended, too: In test for 4 min Task t41 and 2 more/);
  state.notices = [{ id: 9, rev: 2, type: "finished", form: "review", state: "open", to: ["user"], at: now, data: { request: "map" } }];
  list = await drawn([point(1, { state: "done", done: 1 })]);
  assert.match(words(list).replace(/\s+/g, " "), /Everything is done, after 12 min Accept Look at each point/);
  assert.ok(list.some((n) => n.props?.href?.endsWith("#/notices?item=9")));
  state.notices[0].queued = { due: now + 5000 };
  assert.match(words(await drawn([point(1, { state: "done", done: 1 })])), /takes effect in a moment/);
  verbs.delete("settle");
  fixtures.delete("points");
  Object.assign(state, { ready: false, live: false, owner: undefined, who: undefined, notices: undefined, ...before });
});

test("what was written has the color of its stage, the context falls when it is reset, and the tokens say what they were", async () => {
  const { sessionPage } = await import("../web/session-page.js");
  const story = {
    name: "writer", title: "Bind pages", since: 0, ended: 600_000, state: "closed", limit: 75,
    spans: [{ state: "working", at: 0, end: 600_000 }], durations: { working: 600_000 },
    tasks: [{ id: "book", title: "Bind pages", part: "build", state: "done", at: 0, end: 600_000,
      moves: ["verify", "doing", "verify", "done"].map((kind, i) => ({ kind: "task." + kind, at: 100_000 * (i + 1) })) }],
    contexts: [{ at: 0, context: 60 }, { at: 300_000, context: 3 }, { at: 600_000, context: 68 }],
    usage: [500, 150_000, 250_000, 450_000].map((at, i) => ({ at, output: 50, ...(!i && { input: 100, read: 120, write: 30 }) }))
  };
  const page = nodes(sessionPage(story).body);
  const columns = nodes(page.find(n => n.props?.class === "hours-room of-columns")).filter(n => n.tag === "path");
  assert.deepEqual(columns.map(n => [n.props.class, n.props.d.split("M").length - 1]), [["ai", 2], ["warn", 2]], "what was written after the test sent it back");
  assert.match(page.find(n => n.props?.class === "curve").props.d, /^M0\.00 40\.0L50\.00 97\.0L100\.00 32\.0$/);
  const tips = page.map(n => n.props?.tip ?? "");
  assert.ok(tips.includes("Input 100, Cache writes 30, Cache 120, Output 200"));
  assert.ok(tips.some(tip => /at 75% a fresh session takes over/.test(tip)));
  assert.match(words(page), /Tokens 450.*Context 68%/);
  assert.ok(!page.some(n => n.props?.class === "errand"));
});

test("a dense conversation folds into marks without losing a single link, and a quiet session needs no extra lanes", async () => {
  const { sessionPage } = await import("../web/session-page.js");
  const one = { name: "author", since: 0, ended: 600_000, state: "closed", spans: [{ state: "idle", at: 0, end: 600_000 }] };
  const quiet = nodes(sessionPage(one).body);
  assert.doesNotMatch(words(quiet), /Messages|Context|Tokens|Time spent/);
  const messages = Array.from({ length: 600 }, (_, i) => ({
    id: i + 1, from: i % 2 ? "author" : "reader", to: [i % 2 ? "reader" : "author"], at: 1000 + i, text: "Question " + i, kind: "note"
  }));
  const busy = nodes(sessionPage({ ...one, messages: [...messages, { ...messages[0], id: 888, contextOnly: true }] }).body);
  const marks = busy.filter(n => n.props?.class?.includes("hours-mark"));
  assert.ok(marks.length > 0 && marks.length <= 2);
  assert.match(words(busy), /Messages 600/);
  const list = busy.find(n => n.props?.id === marks[0].props.popovertarget);
  assert.ok(!busy.some(n => n.props?.href?.includes("message")), "only open groups need the message links");
  list.props.ontoggle({ newState: "open" });
  const links = nodes(sessionPage({ ...one, messages }).body).filter(n => n.props?.href?.includes("message"));
  assert.equal(new Set(links.map(n => n.props.href)).size, 600);
  list.props.ontoggle({ newState: "closed" });
});

test("a conversation shows who answered whom, and what opened from something else leads back to it", async () => {
  fixtures.set("messages", { count: 2, rows: [
    { id: 1, type: "question", from: "writer", to: ["reader"], text: "Did it work?", at: 10, answered: 2 },
    { id: 2, type: "answer", from: "reader", to: ["writer"], text: "All fine.", at: 11, re: 1 }
  ] });
  const [from] = await draw("session/writer-now");
  from.props.onclick({ target: { closest: () => true } }); // a link in the page itself was pressed
  const page = await draw("message/2");
  assert.match(words(page), /Did it work\?.*writer.*asked.*reader.*answered.*writer.*All fine\./);
  assert.ok(page.some(n => n.props?.class === "deed" && /^Back to/.test(n.props.tip)), "the way back to the session");
});

async function ops(params = {}) {
  operations(params);
  await new Promise(resolve => setImmediate(resolve));
  return nodes(operations(params));
}

test("operations says in one line what failed and how it stands, what comes next at a touch, and opens with its evidence", async () => {
  const r = { id: 8, title: "A check failed", what: "Two failures.", effect: "Proof waits.", state: "retrying",
    next: "Testing again.", class: "test", machine: "mini", zone: "paper", tries: 2, count: 4, first: 33, last: 80 };
  fixtures.set("troubles", [{ ...r, id: 9, state: "solved", title: "Old outage" }, r]);
  fixtures.set("trouble", { ...r, steps: [{ at: 35, state: "retrying", text: "Tried again", by: "reader", detail: "Lost the connection." }] });
  fixtures.set("pyramid", [{ machine: "mini", zone: "paper", kind: "test", n: 2, bad: 1 }]);
  const list = await ops({ state: "all" });
  assert.match(words(list), /Two failures.*Two failures/);
  assert.doesNotMatch(words(list), /Proof waits|Testing again/);
  assert.ok(list.some(n => n.props?.tip === "Testing again."));
  const issue = await draw("trouble/8");
  assert.match(words(nodes(issue.find(n => n.props?.class === "story-sums"))), /^ ?Open for.*Seen 4 Tried again 2/);
  assert.match(words(issue), /Two failures.*Open for.*Seen 4 Tried again 2.*What was done.*Tried again.*What was recorded.*Lost the connection/);
});

test("P11 a machine says what runs there, how much and for whom, what the swarm may take and to whom it is lent; a member sees his own and what is lent to him", async () => {
  const at = Date.now(), before = { ...state }, machine = (id, more) => ({ id, kind: "machine", person: "user", node: id, have: { cores: 18, memory: 64, disk: 900 }, free: { cores: 10, memory: 40, disk: 600 }, most: {}, load: {}, state: "ready", seen: at, shares: [], ...more });
  const drawn = async () => { for (let i = 0; i < 2; i++) { operations({ show: "machines" }); await new Promise((resolve) => setTimeout(resolve, 10)); } return nodes(operations({ show: "machines" })); }, said = (page) => words(page.flatMap((one) => one.children)).replace(/\s+/g, " ");
  const { learnVerbs } = await import("../web/act.js"), { forget } = await import("../web/store.js");
  fixtures.set("table", { digest: "p11", functions: ["resource.set", "resource.off", "share.drop"].map((name) => ({ name, kind: "verb", right: "own", args: [] })) });
  await learnVerbs();
  Object.assign(state, { ready: true, owner: true, who: undefined });
  const anew = () => { state.seq++; for (const key of ["resources", "leases"]) forget(key); }; // nothing that was answered before is good any more
  anew();
  fixtures.set("resources", { rows: [machine("here", { most: { cores: 8 }, shares: [{ resource: "here", whom: "docs", most: { cores: 4, memory: 8 } }] }), machine("mini")] });
  fixtures.set("leases", { rows: [{ id: "l1", node: "here", what: "verify", session: "ui-7", person: "user", takes: { here: { cores: 2, memory: 3 } }, start: at }, { id: "l2", node: "here", what: "work", person: "alice", takes: { cores: 1 }, start: at }] });
  const own = await drawn(), acts = own.filter((one) => one.tag === "button" && one.props?.class?.startsWith("button")).map((one) => words(nodes(one).flatMap((n) => n.children)).trim());
  for (const text of ["at most 8 cores for the swarm", "Lent to docs", "4 cores, 8 GB", "ui-7", "Tests", "2 cores, 3 GB", "for alice"]) assert.ok(said(own).includes(text), text + " in " + said(own).slice(0, 600));
  assert.deepEqual(acts.filter((one) => /limits|new work|back/.test(one)), ["Set limits", "Take no new work", "Take it back"], "nothing for the other machine, which only its own hub can change");
  Object.assign(state, { owner: false, who: { person: "alice", rights: { docs: 3 } } });
  fixtures.set("resources", { rows: [{ id: "mini", kind: "machine", node: "mini", state: "ready", most: { cores: 4, memory: 8 }, free: { cores: 3, memory: 8 } }] });
  anew();
  const hers = await drawn();
  assert.match(said(hers), /1 of 4 cores/, "of a lent machine she sees the part that is lent");
  assert.ok(!hers.some((one) => /limits|new work|back/.test(one.tag === "button" ? words(nodes(one).flatMap((n) => n.children)) : "")));
  for (const name of ["resources", "leases", "table"]) fixtures.delete(name);
  anew();
  Object.assign(state, { ready: before.ready, owner: before.owner, who: before.who });
});
test("S7 a repository says how its main line stands, what clashes, what its requests to merge wait for, and why something did not join", async () => {
  const at = Date.now(), repo = (zone, trunk_state, trunk_why, branches = []) => ({ id: zone + "/default", zone, remote: "harbour/" + zone, base: "main", trunk_state, trunk_why, branches, count: 0, updated: at }), pull = (number, state, checks, more) => ({ id: "p" + number, number, zone: "a", title: "Request " + number, state, checks, approved: 0, refused: 0, url: "https://github.com/x/pull/" + number, at, ...more });
  fixtures.set("repos", [repo("a", "green", null, [{ name: "swarm/one-thing", state: "open", ahead: 2, behind: 1, updated: at }, { name: "swarm/clashing", state: "handed", ahead: 1, behind: 0, conflict: ["web/list.js", "web/row.js"], updated: at }, { name: "gone", state: "landed", ahead: 0, behind: 0, updated: at }]), repo("b", "red", "Two failed checks on the same tip"), repo("c", "diverged", "Trunk history changed"), repo("d", "held", "We print the guide")]);
  fixtures.set("pulls", [pull(1, "open", { ci: false, failed: 2 }), pull(2, "open", { ci: true, failed: 0 }, { approved: 2 }), pull(3, "open", { ci: null, failed: 0 }, { refused: 1 }), pull(4, "draft", null), pull(5, "merged", { ci: true, failed: 0 })]);
  fixtures.set("issues", [{ id: "i1", number: 1, zone: "a", title: "It stands still", author: "ferry", state: "open", url: "https://github.com/x/issues/1", at }]);
  fixtures.set("landings", [{ id: 2, state: "failed", repo: "a/default", tasks: [], why: "conflict", at, elapsed: 60_000 }, { id: 1, state: "landed", repo: "a/default", tasks: [], at, elapsed: 60_000 }]);
  for (let i = 0; i < 2; i++) { operations({ show: "repo" }); await new Promise((resolve) => setTimeout(resolve, 10)); } // what has joined is asked for as soon as the repositories are there
  const page = nodes(operations({ show: "repo" })), all = (cls) => page.filter((one) => one.props?.class?.split(" ").includes(cls)).map((one) => words(nodes(one).flatMap((n) => n.children)).replace(/\s+/g, " "));
  assert.deepEqual(all("trunk").map((one) => one.replace(/.*main |\d\d:\d\d.*/g, "").trim()), ["Its checks pass", "Two checks in a row failed", "It and its copy on GitHub have gone different ways", "Nothing joins for now: We print the guide"]);
  assert.match(all("branch").filter((one) => !/The main line/.test(one)).join(" | "), /^Clashing clashes with the main line in list\.js, \+1 .* \| One thing 2 ahead, 1 behind/, "what clashes comes first, and what has joined is no branch any more");
  assert.deepEqual(all("pull").map((one) => one.replace(/ \d\d:\d\d$/, "").replace(/ a /, " ")), ["Request 1 #1 2 checks fail", "Request 2 #2 Its checks pass, approved by 2", "Request 3 #3 Its checks are under way, 1 want changes", "Request 4 #4 Draft", "Request 5 #5 Merged", "It stands still #1 ferry, outside"]);
  assert.match(all("landed")[0], /Did not join.*clashes with the main line, 1 min/);
  for (const name of ["repos", "pulls", "issues", "landings"]) fixtures.delete(name);
});
test("S5 a trouble tells its steps once each and without its own name, how long it was at what, what had changed shortly before and what helped the last time", async () => {
  const M = 60_000, title = "A check failed: Keep the order", step = (at, state, text, by = "hub") => ({ at: at * M, state, by, text });
  fixtures.set("trouble", { id: 7, class: "test", state: "left", title, what: "Neon found a failing check for “Keep the order” after 41 s.", why: "It is planned for later.", first: 0, last: 50 * M, count: 2, tries: 1, solved: null, session: "user", holds: { agents: 3, tasks: 2 },
    steps: [step(0, "open", "The hub detected “" + title + "” and is checking the cause."), step(10, "helped", "The hub assigned an urgent repair for “" + title + "”."), step(20, "retrying", "Retry requested for “" + title + "”.", "user"), step(20, "helped", "The hub assigned an urgent repair for “" + title + "”."), step(50, "left", "Closed “" + title + "” as left: It is planned for later.", "user")],
    changed: [{ at: -M, kind: "repo.landed", say: "Neon landed “A list” after the checks passed in 2 min." }], like: [{ id: 3, solved: -99 * M, how: "repair", remedy: "The clock of the test stands still now." }] });
  const page = await draw("trouble/7"), said = words(page.flatMap((one) => one.children)), of = (cls) => page.filter((one) => one.props?.class?.split(" ").includes(cls)).map((one) => words(nodes(one).flatMap((n) => n.children)));
  assert.deepEqual(of("way-step").map((one) => one.trim()), ["Looking for the cause 10 min", "Being repaired 40 min"], "a retry that lasted no time parts nothing");
  assert.deepEqual(of("copy").slice(-5).map((one) => one.replace(/\s+/g, " ").trim()).filter((one) => !/landed/.test(one)).slice(1), ["The hub assigned an urgent repair for it.", "Retry requested for it.", "Closed it as left: It is planned for later."]);
  for (const text of ["It is planned for later.", "Neon landed “A list”", "The clock of the test stands still now."]) assert.ok(said.includes(text), text);
  assert.ok(!page.some((one) => one.props?.["aria-label"] === undefined && /What it holds up/.test(words(one.children ?? []))), "whoever only reported it isn't held up by it");
});
test("the log counts adjacent routine events, marks silence and fetches longer explanations", async () => {
  fixtures.set("log", [
    { seq: 5, at: 1200004, kind: "task.verify", by: "writer" }, { seq: 4, at: 1200003, kind: "task.verify", by: "writer" },
    { seq: 3, at: 1200002, kind: "session.working", by: "writer" },
    { seq: 2, at: 1200001, kind: "session.idle", by: "writer" },
    { seq: 1, at: 1, kind: "hub.fault", text: "Work stopped.", more: true }, { seq: 0, at: 0, kind: "machine.cleaned", text: "removed" }
  ]);
  fixtures.set("event", { seq: 1, detail: "The disk was full." });
  await ops({ show: "log" });
  const list = await ops({ show: "log", event: "1" });
  assert.ok(list.some(n => n.tag === "summary"));
  assert.match(words(list), /2 tasks handed in, 1 turn.*20 min.*Work stopped.*The disk was full/);
  assert.doesNotMatch(words(list), /clean-up/, "a line that only says that something was tidied up is none");
});

test("show the exact failed check and the person repairing it, not generic status boilerplate", async () => {
  location.search = "?zone=drafts";
  document.documentElement.lang = "zh-CN";
  state.tasks.set("repair", { owner: "Neon", started: 3000 });
  state.tasks.set("reader", { title: "Resolve: A check failed: PDF reader" });
  fixtures.set("troubles", [{ id: 42, class: "test", count: 1, state: "helped", task: "reader", helper: "repair", first: 3000, last: 6000,
    title: "A check failed", what: "A check failed", check: "Page order", passed: 41, failed: 2, effect: "The operation cannot finish.",
    next: "The hub is waiting for proof of recovery." }]);
  const rows = await ops({ show: "troubles" }), list = words(rows);
  assert.match(list, /Page order.*通过41项.*2项未通过.*PDF reader/);
  assert.ok(rows.some(n => /^Neon/.test(n.props?.tip ?? "")));
  assert.doesNotMatch(list, /操作无法完成|等待恢复的证据|Resolve|A check failed|NaN/);
});

test("a past chapter without trouble records opens its warning log", async () => {
  location.search = "?period=older";
  state.counts = { warnings: 1, errors: 1 };
  fixtures.set("pyramid", []);
  fixtures.set("troubles", []);
  fixtures.set("log", [{ seq: 2, kind: "hub.fault", level: 2, text: "Disk nearly full.", at: 3000 }]);
  await ops();
  const list = await ops();
  assert.match(words(list), /Disk nearly full/);
  assert.ok(list.some(n => n.props?.["aria-selected"] === "true" && words(nodes(n)).includes("Log")));
  assert.ok(list.some(n => n.props?.["aria-selected"] === "true" && words(nodes(n)).includes("Warnings and errors")));
});

test("Chinese log sentences translate template values and old housekeeping, not the author’s report", () => {
  document.documentElement.lang = "zh-CN";
  const msg = { data: { say: "{who} handed in “{title}”: {what}.", who: "The owner", title: "Read a PDF", what: "Nine checks passed" } };
  assert.equal(sentence(msg, t), "用户提交了“Read a PDF”：Nine checks passed。");
  const housekeeping = { kind: "machine.cleaned", text: "retired branch snapshot 57eb2152893bf4eca7de remove cached checkout removed" };
  assert.equal(sentence(housekeeping, t), "已移除闲置的工作区。");
  const title = "The work stopped unexpectedly: Resolve: A check failed: Repair links";
  const recovery = { data: { say: "The hub confirmed recovery from “{title}”; work can continue.", title } };
  assert.match(sentence(recovery, t), /工作意外中断：修复：检查未通过：Repair links/);
  assert.equal(sentence({ kind: "session.still", text: "no progress for 20 minutes; last step: // @options: {timeout: 100}" }, t),
    "已连续20分钟没有进展。");
  const late = { kind: "hub.fault", text: "talk: pickup 79.5 s median, 181.2 s max; to pane 174 ms median, 137.4 s max see 'swarm health'" };
  assert.match(sentence(late, t), /消息.*174毫秒.*137.4秒/);
  assert.doesNotMatch(sentence(late, t), /swarm health/);
});

test("what a task took can be added up: the time before the first work and the time since are the whole bar, and its way has the same steps", async () => {
  const { course, figuresOf, wayOf } = await import("../web/task-page.js"), { span } = await import("../web/words.js"), HOUR = 3_600_000, created = Date.UTC(2026, 11, 30), spans = [];
  for (const [state, hours, by] of [["waiting", 1], ["ready", .5], ["doing", 2, "ada"], ["handed", .25], ["verify", .1, "tess"], ["changes", .5, "ada"], ["verify", .2, "tess"], ["landing", .05]]) { const at = spans.at(-1)?.end ?? created; spans.push({ state, at, end: at + hours * HOUR, ms: hours * HOUR, by }); }
  const start = spans[2].at, finished = spans.at(-1).end, attempts = [{ at: start, by: "ada", returned: spans[5].at, review: { at: spans[4].at, by: "tess", passed: false, end: spans[5].at } }, { at: spans[5].at, by: "ada", review: { at: spans[6].at, by: "tess", passed: true, end: spans[7].at } }];
  const task = { id: "core-1", type: "build", state: "done", at: created, started: start, finished, spans, attempts }, sum = list => Math.round(list.reduce((n, one) => n + one.ms, 0));
  const [, took, before] = figuresOf(task).find(([name]) => name === "Took");
  assert.equal(took, span(finished - start));
  assert.ok(before.endsWith("Waited before " + span(start - created)), before);
  assert.equal(sum(course(task)), Math.round(finished - created));
  assert.equal(sum(wayOf(task).steps), Math.round(finished - created));
  assert.ok(words(nodes((await import("../web/task-page.js")).taskPage(task).body)).includes("In all " + span(finished - created)));
});
