/* Every page of a swarm in which a lot has happened, drawn once without a browser: each task, session, message, file, run, trouble and question in the state in which it is, and each place in each of its views. What
   breaks there shows people "This part can't be shown", mostly in a state that nobody opens while he builds. */
import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { nodes, scripts, speak, wordsIn } from "./browser.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "draw-")), load = (file) => import("../" + file), web = (name) => load("web/" + name + ".js");
let hub, end, door, cookie, under = 0, asked = 0, shuttingDown = false;
const uiTimeouts = new Set(), uiIntervals = new Set();
const realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
const realSetInterval = globalThis.setInterval, realClearInterval = globalThis.clearInterval;
/** Somebody beside the owner, who works in core and leads ui. */
const dora = { name: "dora", person: "dora", role: "person", trust: "member", proof: "device", final: true };
const refused = new Set();
before(async () => {
  globalThis.setTimeout = function(fn, ms, ...args) {
    const id = realSetTimeout.call(this, (...a) => { uiTimeouts.delete(id); return typeof fn === "function" ? fn(...a) : undefined; }, ms, ...args);
    if (shuttingDown) id.unref?.();
    uiTimeouts.add(id);
    return id;
  };
  globalThis.clearTimeout = function(id) { uiTimeouts.delete(id); return realClearTimeout.call(this, id); };
  globalThis.setInterval = function(fn, ms, ...args) {
    const id = realSetInterval.call(this, fn, ms, ...args);
    if (shuttingDown) id.unref?.();
    uiIntervals.add(id);
    return id;
  };
  globalThis.clearInterval = function(id) { uiIntervals.delete(id); return realClearInterval.call(this, id); };
  for (const key of ["PI_SESSION_FILE", "PI_SESSION_ID", "SWARM_SESSION", "SWARM_KEY", "ORBIT_SESSION", "ORBIT_ZONE", "REX_BLOCK", "REX_SERVER"]) delete process.env[key];
  Object.assign(process.env, { SWARM_ROOT: root, SWARM_PORT: "0", SWARM_INBOXES: path.join(root, "inbox"), SWARM_PI_SESSIONS: path.join(root, "pi"), MCP_POOL_HOME: path.join(root, "pool") });
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  const { begin } = await load("core/main.mjs"), { pageServer, Program } = await load("core/http.mjs"), { lineFor } = await load("modules/board.mjs"), { signIn } = await load("test/login.mjs"), { play } = await load("test/scene.mjs");
  ({ hub, end } = await begin({ port: null }));
  for (const [name, value] of [["dispatch", false], ["sampling", false], ["callRate", 1_000_000]]) hub.setTo(name, value);
  hub.hand = async () => true;
  await play(hub, "lively", load, { isStill: true, hours: 2.5 });
  hub.tx(() => { hub.tables.person.add({ id: "dora", title: "Dora", salt: "s", at: hub.now() }); for (const [zone, level] of [["core", 3], ["ui", 4]]) hub.tables.granted.add({ person: "dora", zone, level, by: "user", at: hub.now() }); });
  door = pageServer(hub, { program: new Program(path.join(import.meta.dirname, "../web")), owner: true, line: lineFor });
  await new Promise((done) => door.server.listen(0, "127.0.0.1", done));
  const origin = "http://127.0.0.1:" + door.server.address().port, real = fetch, to = (_, __, address) => { location.hash = address.slice(address.indexOf("#")); };
  cookie = await signIn(hub, origin);
  Object.assign(history, { pushState: to, replaceState: to });
  Object.assign(globalThis, { requestAnimationFrame: setImmediate, EventSource: class { addEventListener() {} close() {} }, fetch: async (address, more = {}) => {
    under++; asked++;
    try { // an answer has come when all of it is there: on a busy machine its body is later than its head
      const answer = await real(origin + address, { ...more, headers: { ...more.headers, cookie, ...(more.method === "POST" && { origin }), "accept-encoding": "identity" } }), { status, headers } = answer, body = await answer.arrayBuffer();
      if (status >= 400) refused.add(status + " " + address);
      return new Response([204, 304].includes(status) ? null : body, { status, headers });
    } finally { setImmediate(() => under--); }
  } });
  await (await web("store")).load();
  await (await web("act")).learnVerbs();
  await (await web("sheet")).pages.send(); // the pages of single things come later in a browser
});
after(async () => {
  shuttingDown = true;
  const clearTracked = () => {
    for (const id of uiTimeouts) realClearTimeout(id);
    for (const id of uiIntervals) realClearInterval(id);
    uiTimeouts.clear(); uiIntervals.clear();
  };
  clearTracked();
  await door?.shut();
  if (end) await end(); else await hub?.close();
  await new Promise(setImmediate);
  clearTracked();
  globalThis.setTimeout = realSetTimeout; globalThis.clearTimeout = realClearTimeout;
  globalThis.setInterval = realSetInterval; globalThis.clearInterval = realClearInterval;
  fs.rmSync(root, { recursive: true, force: true });
});

/** Draws until nothing more is asked for, and gives back what stands there then. */
async function drawn(view) {
  for (let left = 6, tree; ; left--) {
    const until = asked;
    tree = view();
    do await new Promise(setImmediate); while (under > 0);
    await new Promise(setImmediate);
    if (asked === until || !left) return tree;
  }
}
test("S60 whoever comes back reads first how much waits for him, by the number that the rail has, and sees what it is", async () => {
  const { awaySummary } = await web("away"), { openNotices } = await web("mine"), { state } = await web("store"), before = state.away, waits = openNotices();
  speak("zh");
  Object.assign(state, { away: { from: Date.now() - 3 * 3_600_000 } });
  const figure = (tree) => nodes([tree]).find((one) => one.props?.class?.startsWith?.("away-figure"));
  const first = figure(await drawn(awaySummary));
  assert.equal(wordsIn([first]).replace(/\s+/g, " ").trim(), waits.length + " 待你处理");
  first.props.onclick();
  const lines = nodes([await drawn(awaySummary)]).filter((one) => one.props?.class === "word").map((one) => wordsIn([one]));
  assert.equal(lines.length, Math.min(5, waits.length));
  assert.ok(lines.every((one) => one.trim()), "each by its title");
  first.props.onclick(); // it closes again
  const { needs } = await web("overview"), titles = nodes([needs()]).filter((one) => ["away", "group", "calls"].includes(one.props?.class)).map((one) => one.props.class);
  assert.deepEqual(titles, ["away", "group"], "on the overview, where he arrives, it stands above what waits for him");
  Object.assign(state, { away: before });
});
test("F2 a settled notice is offered to be put right only while there is something left to choose", async () => {
  const { notices } = await web("notices"), { state } = await web("store"), before = state.notices, now = Date.now();
  const isOffered = async (more) => { state.notices = [...before, { id: 9001, form: "allow", type: "held", title: "A text that was stopped", zone: "core", by: "hub", to: ["user"], at: now, rev: 2, state: "settled", settled: now, how: "chosen", answers: [{ by: "user", choice: "drop", at: now }], ...more }]; const tree = await drawn(() => notices({ item: "9001" })); assert.ok(wordsIn([tree]).includes("A text that was stopped")); return nodes([tree]).some((one) => one.tag === "button" && wordsIn([one]).trim() === "Put it right"); };
  speak("en");
  try { assert.deepEqual([await isOffered({ may: [] }), await isOffered({ may: ["pass", "drop"] })], [false, true]); }
  finally { state.notices = before; for (const one of refused) if (one.includes("9001")) refused.delete(one); }
});
test("H2 Put it right is offered to every original voter, not only the last one", async () => {
  const { notices } = await web("notices"), { state } = await web("store"), before = { notices: state.notices, who: state.who }, now = Date.now();
  const row = (who, answers) => ({ id: 9002, form: "decide", type: "question", title: "Two voices", zone: "core", by: "hub", to: ["alice", "bob"], at: now, rev: 3, state: "settled", settled: now, how: "chosen", may: ["yes", "no"], options: [{ key: "yes", text: "Yes" }, { key: "no", text: "No" }], answers });
  const offered = async (who, answers) => { state.who = { person: who, rights: { core: 4 } }; state.notices = [...(before.notices ?? []), row(who, answers)]; const tree = await drawn(() => notices({ item: "9002" })); return nodes([tree]).some((one) => one.tag === "button" && wordsIn([one]).trim() === "Put it right"); };
  speak("en");
  try {
    const both = [{ by: "alice", rev: 3, choice: "yes", at: now }, { by: "bob", rev: 3, choice: "yes", at: now }];
    assert.equal(await offered("alice", both), true, "the original voter who is not last may still correct");
    assert.equal(await offered("carol", both), false, "somebody who did not answer cannot");
  } finally {
    state.notices = before.notices; state.who = before.who;
    for (const one of refused) if (one.includes("9002")) refused.delete(one);
  }
});
test("S62 a halt is not called whole before every machine has said so, and names the one that can't be reached", async () => {
  const { machinesOf: told, titleOf: named } = await web("halts");
  await web("team"); // the page has its word for agents from there
  speak("zh");
  const halt = { scope: "*", reached: { main: { at: 1, working: 0, frozen: 0 }, spare: null }, unconfirmed: [] };
  assert.deepEqual([named(halt), told(halt)], ["正在全部停止", ["main已停止"]]);
  assert.deepEqual(told({ ...halt, unconfirmed: [{ machine: "spare", agents: 0 }] }), ["main已停止", "spare：联系不上"]);
  assert.equal(told({ ...halt, unconfirmed: [{ machine: "spare", agents: 3 }] })[1], "spare：联系不上，可能仍有3个Agent在工作");
  assert.deepEqual([named({ ...halt, reached: { main: halt.reached.main } }), told({ ...halt, reached: { main: halt.reached.main } })], ["已全部停止", []]);
});

/** What the frame moves as one piece when a page turns (style.css) stands there once: with a second one of its name the browser leaves out the whole movement. */
const FRAME = [...fs.readFileSync(path.join(import.meta.dirname, "../web/style.css"), "utf8").matchAll(/^ *(\S+) \{ view-transition-name: /gm)].map(([, one]) => one), isFrame = ({ tag, props }) => FRAME.some((one) => (one[0] === "." ? (props?.class ?? "").split(" ").includes(one.slice(1)) : tag === one));
/** What render() (dom.js) would lose or mix up in a drawing: of two children with one key only one ever stands there. */
const mixedUp = (tree) => nodes({ children: [tree].flat(Infinity) }).flatMap((one) => { const keys = (one.children ?? []).map((child) => child?.props?.key).filter((key) => key !== undefined), twice = keys.find((key, i) => keys.indexOf(key) < i); return twice === undefined ? [] : ["two with the key " + twice + " in " + [one.tag, one.props?.class ?? one.props?.key].filter(Boolean).join(" ")]; })
  .concat(nodes([tree].flat(Infinity).flatMap((one) => (isFrame(one ?? {}) ? one.children : one))).some(isFrame) ? ["a second " + FRAME.join(" or ")] : []);
/** Draws ALL, {name, view}, in turn in both languages. What a region throws is caught there and told to the console: here it counts. */
async function every(t, all, { isThere = true } = {}) {
  const wrong = [], told = t.mock.method(console, "error", (...parts) => { for (const one of parts) if (one instanceof Error) wrong.push(now + ": " + one.stack.split("\n").slice(0, 3).join(" ")); });
  let now = "", i = 0;
  refused.clear();
  for (const { name, view, put } of all) {
    speak(i++ % 2 ? "en" : "zh");
    now = name;
    put?.();
    try { const tree = await drawn(view), words = wordsIn(tree); wrong.push(...mixedUp(tree).map((what) => name + " has " + what)); if (isThere && /Nothing here$|No such |It can't be (?:loaded|shown)|未找到|这里没有内容|暂时无法(?:载入|显示)|Loading\.|载入中/.test(words)) wrong.push(name + " shows nothing: " + words.slice(0, 80)); } catch (error) { wrong.push(name + ": " + error.stack.split("\n").slice(0, 3).join(" ")); }
  }
  speak("en");
  told.mock.restore();
  assert.deepEqual([...new Set(wrong)].slice(0, 6), []);
  assert.deepEqual([...refused], [], "a page asks for nothing that the hub refuses");
}

const ROWS = { task: "id", session: "name", message: "id", artifact: "id", run: "id", trouble: "id" };
/** Some hours leave states out: whatever stands on nothing is put on one thing after the other. */
const STATES = { task: ["ready", "waiting", "doing", "verify", "landing", "held", "done", "dropped"], session: ["starting", "working", "idle", "waiting", "blocked", "held", "visited", "lost"], run: ["waiting", "preparing", "running", "passed", "failed", "broken", "lost", "stopped", "over"], trouble: ["open", "retrying", "helped", "human", "behind", "watched", "quiet", "left", "solved"] };
test("each kind of thing that has a page is drawn here", async () => { assert.deepEqual(Object.keys((await web("sheet")).PAGES).sort(), Object.keys(ROWS).sort()); });
for (const [kind, key] of Object.entries(ROWS)) test("every " + kind + " has a page that can be drawn", async (t) => {
  const { sheet } = await web("sheet"), { state: page } = await web("store"), rows = hub.tables[kind].all().filter((row) => !row.held && row.state !== "held"), seen = new Set(rows.map((row) => row.state)), open = rows.filter((row) => !row.ended && !["request", "module"].includes(row.kind));
  assert.ok(rows.length > 2, "the scene has some of them");
  const drawing = (row, name) => ({ name: kind + " " + row[key] + " " + name, view: () => sheet({ open: kind + "/" + row[key] }) });
  await every(t, [...rows.map((row) => drawing(row, row.state ?? row.kind)), ...(STATES[kind] ?? []).filter((state) => !seen.has(state)).map((state, i) => { const row = open[i % open.length]; return { ...drawing(row, state), put() { hub.tx(() => hub.tables[kind].set(row[key], { state })); page.seq++; } }; })]);
});
test("a request for permission shows all that its program tells, in whatever form", async (t) => {
  const { notices } = await web("notices"), { fact } = await load("harness/shape.mjs"), asking = await load("modules/session/ask.mjs");
  const FORMS = [
    [{ tool: "Bash", what: "Bash", detail: "npm publish --access public" }, "Run npm publish --access public"],
    [{ tool: "shell", what: "It needs the network", detail: { executable: "/tmp/other/npm", argv: ["publish"], workspace: "/work", options: { env: { TOKEN: "x" } }, shell: false } }, "Run npm publish", "/tmp/other/npm publish", "/work", '{"env":{"TOKEN":"x"}}', "It needs the network"],
    [{ tool: "Edit", what: "Edit", detail: { file_path: "/work/guide.md", old_string: "First\nSecond", new_string: "", replace_all: true } }, "Edit guide.md", "/work/guide.md", "First\nSecond", "New text", "empty", "replace_all", "true"],
    [{ tool: "Bash", what: "Bash", detail: "cd /work && " + "npm test && ".repeat(12) + "rm -r build" }, "Run a long command that begins with “cd /work && npm test", "npm test && rm -r build"],
    [{ what: "May I publish the guide?" }, "May I publish the guide?"], [{ what: "可以发布这份指南吗？" }, "可以发布这份指南吗？"], [{ tool: "edit", what: "fileChange" }, "Use edit", "The program says no more about it."]
  ];
  const crew = hub.tables.session.all().filter((one) => !one.ended && one.zone && one.state === "working").slice(0, FORMS.length), asked = crew.map(({ name }, i) => hub.tx(() => {
    hub.tables.session.set(name, { state: "blocked" });
    const row = hub.tables.session.get(name);
    asking.raisePermission(hub, row, asking.ask(hub, row, fact("asks", { id: i, choices: ["once", "session", "no"], ...FORMS[i][0] })).id);
    return hub.tables.notice.all().findLast((one) => one.type === "permission" && one.state === "open" && one.data.agent === name).id;
  }));
  await (await web("store")).load();
  speak("en");
  for (const [i, id] of asked.entries()) {
    const tree = await drawn(() => notices({ item: String(id) })), words = wordsIn(tree);
    assert.ok(!nodes(tree).some((one) => one.tag === "dl" && !wordsIn(one.children).trim()), "no empty box stands there");
    for (const one of [...FORMS[i].slice(1), "Allow once", "Don't allow it"]) assert.ok(words.includes(one), "“" + one + "” stands in: " + words);
    assert.equal(words.includes("Allow for this session"), Boolean(FORMS[i][0].detail?.executable), "for good only what is one complete command");
    assert.equal(words.includes("Scope"), Boolean(FORMS[i][0].detail?.executable), "scope explains Allow for this session only when offered");
    if (i === 0) assert.ok(words.includes("Publishes this package publicly to the npm registry"), "public publish spells out consequence");
    if (i === 2) assert.ok(words.includes("Changes a file on this machine."), "file edit spells out consequence");
    if (i === 4) assert.ok(!words.includes("Runs on this machine."), "free-text ask does not claim local-only execution");
    assert.ok(words.includes("asked by " + crew[i].name), "whoever asks is the agent, not the hub");
  }
  // duplicate Technical details on a permission card stay hidden; genuinely extra detail stays shown
  const permId = asked[1], origNotice = hub.tables.notice.get(permId);
  const storeMod = await web("store");
  hub.tx(() => hub.tables.notice.set(permId, { detail: "command: /tmp/other/npm publish\nfolder: /work" }));
  storeMod.state.seq++; storeMod.forget("notice");
  assert.ok(!wordsIn(await drawn(() => notices({ item: String(permId) }))).includes("Technical details"), "duplicate detail is suppressed");
  hub.tx(() => hub.tables.notice.set(permId, { detail: "Registry: https://registry.npmjs.org" }));
  storeMod.state.seq++; storeMod.forget("notice");
  assert.ok(wordsIn(await drawn(() => notices({ item: String(permId) }))).includes("Technical details"), "extra detail stays visible");
  hub.tx(() => hub.tables.notice.set(permId, { detail: origNotice.detail ?? null }));
  storeMod.state.seq++; storeMod.forget("notice");
  // what he has allowed for good stands on the page of the session, for the whole zone too
  const { sheet } = await web("sheet"), { name, zone } = crew[1], command = JSON.stringify({ tool: "shell", ...FORMS[1][0].detail });
  hub.tx(() => { for (const [session, at] of [[name, zone], [null, zone], ["another", zone]]) hub.store.run("INSERT INTO permit(zone,session,tool,pattern,by,at) VALUES(?,?,'shell',?,'user',1)", at, session, command); });
  (await web("store")).forget("permits"); // asked for just before, and good for ten seconds
  const page = wordsIn(await drawn(() => sheet({ open: "session/" + name })));
  assert.match(page, /Runs without asking\s*2/);
  assert.match(page, /npm publish\s*in this session\s*Take it back.*npm publish\s*everybody in/s);
  // what breaks one of them leaves the list and all others alone
  const { state: held } = await web("store"), [broken, next] = held.notices.filter((one) => one.form === "allow"), told = t.mock.method(console, "error", () => {}), { title } = broken;
  Object.defineProperty(broken, "type", { configurable: true, get() { throw new Error("nobody expected that"); } });
  const tree = await drawn(() => notices({ item: String(next.id) }));
  assert.match(wordsIn(tree), /This part can't be shown\..*(Allow once|Let it through)/s, title);
  told.mock.restore();
  Object.defineProperty(broken, "type", { value: "permission" });
  nodes(tree).find((node) => node.tag === "button" && wordsIn(node) === "Try again").props.onclick();
  assert.doesNotMatch(wordsIn(await drawn(() => notices({ item: String(next.id) }))), /can't be shown/, "and one press tries it again");
  // what he has allowed can still be read afterwards
  const [first] = asked, { data } = hub.tables.notice.get(first);
  hub.tx(() => { hub.store.run("UPDATE ask SET answer='once', by='user' WHERE session=? AND id=?", data.agent, data.ask); hub.tables.notice.set(first, { state: "settled", settled: hub.now(), how: "chosen" }); });
  await (await web("store")).load();
  assert.match(wordsIn(await drawn(() => notices({ tab: "done", item: String(first) }))), /Run npm publish --access public/);
});
test("team members show local owner as This machine without duplicating devices on zones, and troubles distinguish count, holds and fixer", async () => {
  const { team } = await web("team"), { troubles } = await web("log-view"), storeMod = await web("store"), { state: s } = storeMod;
  const troubleRow = hub.tables.trouble.all().find((one) => one.helper) ?? hub.tables.trouble.all()[0];
  const orig = { count: troubleRow.count, state: troubleRow.state, helper: troubleRow.helper, solved: troubleRow.solved };
  speak("zh");
  try {
    const membersWords = wordsIn(await drawn(() => team({ show: "members" })));
    assert.ok(membersWords.includes("本机") && !membersWords.includes("你 没有设备"), "local owner shows 本机 instead of 没有设备");
    const zonesTree = await drawn(() => team({ show: "zones" }));
    assert.ok(!nodes(zonesTree).some((n) => n.props?.key === "below"), "devices/invitations block is not duplicated on Zones and rights");
    const helperTask = troubleRow.helper && hub.tables.task.get(troubleRow.helper);
    if (helperTask?.owner) {
      hub.tx(() => hub.tables.trouble.set(troubleRow.id, { state: "helped", solved: null }));
      storeMod.forget("troubles"); s.seq++;
      assert.ok(wordsIn(await drawn(() => troubles({}))).includes("修复中 · " + helperTask.owner), "helped trouble shows fixer agent name");
    }
    hub.tx(() => hub.tables.trouble.set(troubleRow.id, { count: 3, state: "open", helper: null, solved: null }));
    storeMod.forget("troubles"); s.seq++;
    const troubleWords = wordsIn(await drawn(() => troubles({})));
    assert.ok(troubleWords.includes("×3"), "repeat count renders as ×N");
    assert.ok(troubleWords.includes("无人接手"), "open trouble without helper shows 无人接手 even when victim session is set");
  } finally {
    hub.tx(() => hub.tables.trouble.set(troubleRow.id, orig));
    storeMod.forget("troubles"); s.seq++;
    speak("en");
  }
});
test("a question shows the file that it speaks of: the picture itself, the beginning of a text, and a word where he may not see it", async (t) => {
  const { enclosed } = await web("enclosed"), [picture] = hub.store.all("SELECT id FROM artifact WHERE kind='picture'"), [report] = hub.store.all("SELECT id FROM artifact WHERE kind='evidence' LIMIT 1"), tree = async (ref) => await drawn(() => enclosed(ref));
  assert.ok(hub.tables.notice.all().some(({ body }) => body?.files?.includes("A" + picture.id)), "the scene asks with a picture");
  const image = nodes(await tree("A" + picture.id + "@1")).find(({ tag }) => tag === "img");
  assert.equal(image.props.src, "/file/A" + picture.id + "@1");
  assert.match(image.props.alt, /Old log files/);
  const served = await fetch(image.props.src);
  assert.deepEqual([served.status, served.headers.get("content-type"), served.headers.get("content-security-policy")], [200, "image/svg+xml", "sandbox; default-src 'none'"]);
  const told = await tree("A" + report.id);
  assert.match(wordsIn(told), /The index of 10,000 notes takes 41 s/);
  assert.equal(nodes(told).filter(({ tag }) => /^h\d$/.test(tag)).length, 0, "its title isn't said twice");
  assert.match(wordsIn(await tree("A999999")), /not open to you/);
  refused.clear();
});
test("P5 a file that is called by whose it is asks for no title of its own, which would change nothing there; every other one does", async () => {
  const { sheet } = await web("sheet"), { sureWindow } = await web("deeds"), store = await web("store"), asks = async (kind) => {
    store.forget("sheet");
    const { id } = hub.store.get("SELECT id FROM artifact WHERE kind=? LIMIT 1", kind), view = () => sheet({ open: "artifact/" + id });
    await drawn(view); // the page before stays as long as this one is on its way
    void nodes(await drawn(view)).find((one) => one.tag === "button" && /Name and type/.test(wordsIn(one))).props.onclick();
    return nodes(sureWindow()).filter(({ props }) => props?.id?.startsWith("sure-")).map(({ props }) => props.id);
  };
  speak("en");
  assert.ok(!(await asks("brief")).includes("sure-title"));
  assert.ok((await asks("evidence")).includes("sure-title"));
  refused.clear();
});
test("S65 a task that lacks money, a machine, an account or a right says so in one sentence, and one press helps", async () => {
  const { sheet } = await web("sheet"), { sureWindow } = await web("deeds"), store = await web("store"), { reason } = await load("modules/dispatch/who.mjs"), one = hub.tables.task.all().find(({ state, kind, owner, held }) => ["ready", "waiting"].includes(state) && kind === "build" && !owner && !held), offer = { person: "user", machine: "studio", model: "opus", family: "claude", levels: ["high"], window: 200, signed: true, most: { memory: 40, cores: 8 }, free: { memory: 3, cores: 2 } };
  let turns = 1e6; // an answer is good for one position, and what the test writes itself moves none; so far ahead that the hub never comes there
  const stands = async (more) => { hub.tx(() => hub.tables.task.set(one.id, more)); store.forget("sheet"); await store.load(); store.state.seq += ++turns; const view = () => sheet({ open: "task/" + one.id }); await drawn(view); return nodes(await drawn(view)).find((node) => node.props?.class === "standing"); };
  const lacks = async (claim, own) => { const { say, for: code } = reason({ person: "user", agent: {}, ...claim }, [{ ...offer, ...own }]); return wordsIn(await stands({ state: "ready", waits: say, lacks: code })); };
  assert.match(wordsIn(await stands({ state: "held", waits: null, lacks: "budget" })), /Its budget is used up.*Raise the budget/);
  assert.match(await lacks({ memory: 8 }), /3 memory free, 8 are needed.*See the machines/);
  assert.match(await lacks({}, { signed: false }), /not signed in.*Sign in/);
  assert.match(await lacks({ person: "user", private: true }, { person: "somebody" }), /private.*Connect a machine or an account/);
  const day = await stands({ state: "ready", waits: "the day's budget is used up until 2027-01-01 00:00", lacks: "day" });
  assert.match(wordsIn(day), /The day's budget is used up until 2027-01-01 00:00\.? .*Raise the day's budget/);
  hub.setTo("dayBudget", "$1");
  nodes(day).find((node) => node.tag === "button").props.onclick();
  await until(() => wordsIn(sureWindow()).startsWith("Raise the day's budget")); // it asks the hub first what holds now
  const window = await asking();
  window.fill("$40");
  window.yes();
  await until(() => hub.setting("dayBudget") === "$40");
  hub.setTo("dayBudget", undefined);
  // and the press does what it says
  hub.tx(() => hub.tables.task.set(one.id, { model: "opus" }));
  const row = await stands({ state: "ready", waits: "nobody can do it: only opus may; without that it would begin now", lacks: "model" }), press = nodes(row).find((node) => node.tag === "button");
  assert.match(wordsIn(press), /Do without it/);
  press.props.onclick();
  for (let i = 0; i < 200 && hub.tables.task.get(one.id).model; i++) await new Promise((done) => setTimeout(done, 10));
  assert.equal(hub.tables.task.get(one.id).model, null);
});
test("every question can be drawn in every state, and so can what a request came to", async (t) => {
  const { notices } = await web("notices"), rows = hub.tables.notice.all();
  assert.ok(new Set(rows.map((row) => row.form)).size > 3 && rows.some((row) => row.state === "settled"));
  await every(t, [...rows.map((row) => ({ name: "notice " + row.id + " " + row.type + " " + row.state, view: () => notices({ tab: row.state === "open" ? undefined : "done", item: String(row.id) }) })), { name: "requests", view: () => notices({ tab: "mine" }) }]);
});
test("what a form proposes goes to the hub as it stands there: a stop freezes the step under way, a trouble that somebody reports has its kind", async () => {
  const { stopAll } = await web("halts"), { reports } = await web("trouble-page"), { sureWindow } = await web("deeds"), { DEEDS } = await web("deeds"), last = (table) => hub.store.get("SELECT * FROM " + table + " ORDER BY id DESC LIMIT 1"), before = last("trouble").id;
  const opened = async (name) => { await until(() => wordsIn(sureWindow()).startsWith(name)); return asking(); };
  assert.equal(DEEDS.halt.needs.find(({ name }) => name === "now").starts, true);
  void stopAll();
  (await opened("Stop everything")).yes();
  await until(() => last("halt")?.scope === "*");
  assert.equal(last("halt").now, 1, "as the page has shown it");
  await hub.do("halt", { args: { off: true, id: last("halt").id } }, { name: "user", person: "user", role: "user", trust: "own", proof: "device", final: true });
  nodes(reports()).find(({ tag }) => tag === "button").props.onclick();
  const window = await opened("Report a trouble");
  window.fill("The printer is out of paper");
  window.yes();
  await until(() => last("trouble").id !== before);
  assert.deepEqual([last("trouble").class, last("trouble").title ?? last("trouble").what], ["hub", "The printer is out of paper"]);
});
/** A question to the owner and to Dora, and what its page holds. */
async function askBoth(title) {
  const store = await web("store"), { notices } = await web("notices");
  const { id } = hub.modules.human.raise(hub, { type: "question", zone: "core", to: ["dora", "user"], title, why: "两个名字都可以。", options: ["short|用 Reader|短。", "long|用 Splitter|说明做什么。"], recommend: "short", because: "好记。", silence: "wait" }, { ...hub.tables.session.get("lead-1"), person: "user", trust: "swarm" });
  const page = async (tab) => { store.forget("settled notices"); await store.load(); return await drawn(() => notices({ tab, item: String(id) })); }, row = () => hub.tables.notice.get(id);
  return { id, page, row, field: (tree) => nodes(tree).find((one) => one.tag === "textarea"), button: (tree, words) => nodes(tree).find((one) => one.tag === "button" && wordsIn(one).includes(words)) };
}
/** Waits for what an act does at the hub. If it never comes, the acts that are left say why. */
const until = async (isSo) => { for (let i = 0; i < 200 && !isSo(); i++) await new Promise((done) => setTimeout(done, 10)); if (!isSo()) assert.fail("still under way: " + JSON.stringify((await web("act")).waiting())); };
test("S61 whoever was slower keeps the field with his words and reads who has answered; as soon as that holds, his words can take its place", async () => {
  speak("zh");
  const { id, page, row, field, button } = await askBoth("解析器叫什么名字？"), open = await page();
  assert.match(wordsIn(open), /用 Reader +推荐/);
  field(open).props.oninput({ target: { value: "叫 Cutter。" } });
  hub.modules.human.settleNotice(hub, id, { rev: 1, answer: "long", defer: true }, dora);
  const late = await page();
  assert.match(wordsIn(late), /dora已答复：用 Splitter/i);
  assert.equal(field(late).props.value, "叫 Cutter。");
  assert.ok(!button(late, "收回") && !button(late, "改用我写的"), "only Dora may take it back, and before it holds nobody can change it");
  hub.tx(() => hub.tables.notice.set(id, { queued: { ...row().queued, due: hub.now() - 1 }, wake: hub.now() - 1 }));
  hub.modules.human.tickNoticeWake(hub, id);
  assert.equal(row().state, "settled");
  button(await page("done"), "改用我写的").props.onclick();
  const again = await page("done");
  assert.equal(field(again).props.value, "叫 Cutter。");
  assert.match(wordsIn(again), /新的答复会取代之前的答复/);
  speak("en");
});
test("M1.1 a member is offered to stop a task where the hub lets him, and only there; a guest is offered nothing", async () => {
  const { taskDeeds } = await web("task-acts"), { state } = await web("store"), mine = state.who, rows = ["core", "ui"].map((zone) => state.tasks.values().find((one) => one.zone === zone && one.type === "build")), names = (row) => nodes(taskDeeds(row)).filter((one) => one.tag === "button").map((one) => wordsIn(one).trim()), told = [];
  try {
    state.who = { person: "dora", rights: { "*": 0, core: 3, ui: 4 } };
    for (const row of rows) told.push([names(row).some((name) => /^(Pause|Go on)$/.test(name)), await hub.do(row.state === "held" ? "task.free" : "task.hold", { args: { id: "T" + row.n }, dry: true }, dora).then(() => true, (error) => { assert.equal(error.status, 403, error.message); return false; })]);
    state.who = { person: "guest", rights: { "*": 0, core: 1, ui: 1 } };
    assert.deepEqual(rows.flatMap(names), []);
  } finally { state.who = mine; }
  assert.deepEqual(told, [[false, false], [true, true]]);
});
test("an answer that could not take effect comes back with the reason and his words; whoever is asked again reads what was answered before", async () => {
  const { notices } = await web("notices"), store = await web("store"), human = hub.modules.human, him = { name: "user", person: "user", role: "user", trust: "own", proof: "device", final: true }, lead = { ...hub.tables.session.get("lead-1"), person: "user", trust: "swarm" }, page = async (id) => { await store.load(); return await drawn(() => notices({ item: String(id) })); };
  const { id } = human.raise(hub, { type: "held", zone: "core", source: "guard/999", data: { case: "G999", summary: "x" } }, { name: "hub", role: "hub" });
  human.settleNotice(hub, id, { rev: 1, answer: "pass It is harmless.", defer: true }, him);
  hub.tx(() => hub.tables.notice.set(id, { queued: { ...hub.tables.notice.get(id).queued, due: hub.now() - 1 }, wake: hub.now() - 1 }));
  human.tickNoticeWake(hub, id);
  const back = await page(id);
  assert.match(wordsIn(back), /Your answer could not take effect: There is no such case/);
  assert.equal(nodes(back).find(({ tag }) => tag === "textarea").props.value, "It is harmless.");
  const ask = { type: "question", zone: "core", to: ["user"], title: "索引放在哪里？", why: "两处都可以。", options: ["disk|磁盘|慢一些。", "memory|内存|占用多。"], recommend: "disk", because: "文件很大。", silence: "wait" };
  human.settleNotice(hub, human.raise(hub, ask, lead).id, { rev: 1, answer: "disk 先放磁盘。" }, him);
  assert.match(wordsIn(await page(human.raise(hub, { ...ask, again: "文件变小了。" }, lead).id)), /You have answered this before: 先放磁盘\. It is asked again because 文件变小了。/);
});
test("a word that an agent has chosen is no word of this page, one of the hub is", async () => {
  const { saidAs } = await web("answer"), vote = (by) => ({ by, form: "decide", type: "question", options: [{ key: "Reader", text: "Reader" }] });
  speak("zh");
  assert.deepEqual([saidAs(vote("coord-core"), "Reader"), saidAs(vote("hub"), "Reader")], ["Reader", "读者"]);
  speak("en");
  const { t } = await web("say");
  assert.deepEqual([t("Send it to {who}", { who: "The board's owner" }), t("{who} has answered: {answer}", { who: "The board's owner", answer: "yes" })], ["Send it to the board's owner", "The board's owner has answered: yes"]);
});
test("each type of message says at every step of its life how it stands and why it ended, as the hub has it", async () => {
  const { ending, standing } = await web("shape"), zone = "core", as = (name) => ({ ...hub.tables.session.get(name), person: "user", trust: "swarm" }), [a, b, c] = hub.store.all("SELECT name FROM session WHERE ended IS NULL AND name <> 'lead-1' ORDER BY name LIMIT 3").map(({ name }) => name), lead = as("lead-1");
  const send = (type, to, more) => hub.tx(() => hub.modules.message.send(hub, { type, to: to.map((name) => "@" + name), text: "A matter of " + type + " " + hub.seq, zone, from: lead, ...more })).id, answer = (re, by, more) => hub.tx(() => hub.modules.message.send(hub, { type: "answer", re, text: "As agreed.", from: as(by), ...more }));
  const told = [], tell = async (id, step) => { const m = await (await fetch("/api/message?n=" + id)).json(); told.push([m.type, step, m.state, standing(m), ending(m)].filter(Boolean).join(" | ").replaceAll("@" + a, "@a").replaceAll("@" + b, "@b").replace(/(?:\d+ \w{3} )?\d\d:\d\d/g, "TIME")); };
  const life = async (type, to, more, ...steps) => { const id = send(type, to, more); await tell(id, "sent"); for (const [by, own] of steps) { if (own === "withdraw") await hub.do("withdraw", { args: { n: id, why: "It is settled." } }, lead); else answer(id, by, own); await tell(id, own === "withdraw" ? own : by === a ? "a" : by === b ? "b" : "c"); } };
  await life("vote", [a, b, c], { data: { options: ["x", "y"] } }, [a, { choice: "x" }], [b, { choice: "x" }]);
  await life("approval", [a, b], { due: "3h", data: { need: "all" } }, [a, { choice: "yes" }], [b, { choice: "yes" }]);
  await life("approval", [a, b], { due: "3h" }, [a, { choice: "no" }]);
  await life("relay", [a, b], {}, [a, {}], [b, {}]);
  await life("dialogue", [b], { from: as(a), data: { rounds: 4 } }, [b, {}], [a, { done: true }], [b, { done: true }]);
  await life("question", [a], {}, [a, {}]);
  await life("announcement", [a, b], { due: "1d" }, ["", "withdraw"]);
  await life("note", [a], { at: hub.now() + 3_600_000 }, ["", "withdraw"]);
  await life("question", [a], { every: "30m", most: 8 });
  assert.deepEqual(told, [
    "vote | sent | open | nobody has voted yet | At TIME it closes, whoever has voted by then.", "vote | a | open | 1 of 3 have voted | At TIME it closes, whoever has voted by then.", "vote | b | done | x 2 | It ended early: 2 ahead, and the 1 missing votes can't change that.",
    "approval | sent | open | waits for @a, @b | Without an answer by TIME it counts as not approved.", "approval | a | open | 1 of 2 have approved | Without an answer by TIME it counts as not approved.", "approval | b | done | Approved, As agreed.",
    "approval | sent | open | waits for @a, @b | Without an answer by TIME it counts as not approved.", "approval | a | done | Not approved, As agreed.",
    ...["sent | open | at station 1 of 2: @a", "a | open | at station 2 of 2: @b"].map((one) => "relay | " + one + " | Each station has 30 min; whoever is late is skipped and named in the result."), "relay | b | done | all 2 stations have added their part",
    ...["sent | open | round 1", "b | open | round 1", "a | open | round 2"].map((one) => "dialogue | " + one + " of 4 at most | It ends when everybody says that he has nothing to add."), "dialogue | b | done | agreed after 2 rounds",
    "question | sent | open | It closes TIME at the latest.", "question | a | done | As agreed.", "announcement | sent | open | until TIME, also for whoever joins", "announcement | withdraw | dropped | was withdrawn",
    "note | sent | planned | goes out TIME", "note | withdraw | dropped | was withdrawn", "question | sent | planned | goes out TIME | every 30 min, 8 times at most"
  ]);
});
test("the second press of a double click answers no question that has just taken the place of the first", async (t) => {
  speak("zh");
  const { row, page, button } = await askBoth("读块的部分叫什么名字？"), tree = await page(), real = performance.now.bind(performance);
  button(tree, "发送答复").props.onclick();
  await new Promise((done) => setTimeout(done, 60));
  assert.equal(row().queued, null);
  t.mock.method(performance, "now", () => real() + 600);
  button(tree, "发送答复").props.onclick();
  await until(() => row().queued);
  assert.equal(row().queued.choice, "short");
  speak("en");
});
test("a type that holds in a single zone stands in the lists and in the form under its whole name, and its “here” is that zone", async () => {
  const text = fs.readFileSync(path.join(import.meta.dirname, "../examples/types/release.json"), "utf8"), store = await web("store"), { messages } = await web("messages"), { kindAt, kinds } = await web("kinds"), { callOfDraft } = await web("compose");
  await hub.do("type.add", { args: { file: { name: "release.json", text }, zone: "core" } }, { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", final: true });
  store.forget("types of message");
  refused.clear();
  assert.ok(nodes(await drawn(() => messages({}))).some((one) => one.props?.class?.startsWith("row message")));
  assert.deepEqual([...refused], []);
  assert.deepEqual(kinds().filter((one) => one.isOwn).map((one) => one.id), ["core:release"]);
  await drawn(() => (kindAt("core:release"), []));
  const [verb, { type, zone, to }] = callOfDraft({ type: "core:release", text: "1.2.0", data: {} });
  assert.deepEqual([verb, type, zone, to], ["send", "core:release", "core", ["@core/verify", "@core"]]);
});
test("a message has the same readers and the same words beside the sky and in the list of messages", async () => {
  const { messages } = await web("messages"), { saidRow } = await web("said"), rawMessages = await (await fetch("/api/messages?limit=200")).json(), known = new Map((rawMessages.rows ?? rawMessages).map((one) => [one.id, one])), seen = new Set(), has = (node, name) => node.props?.class?.split(" ").includes(name);
  speak("zh");
  /** Whatever they speak of is asked for a moment after the first drawing; then both know its name. */
  const listed = async (show) => { await drawn(() => messages({ show })); await new Promise((done) => setTimeout(done, 60)); return drawn(() => messages({ show })); };
  for (const show of [undefined, "hub", "votes", "open"]) for (const row of nodes(await listed(show)).filter((one) => has(one, "message") && has(one, "row"))) {
    const m = known.get(row.props.key), said = m?.text && nodes(row.children).find((one) => one.tag === "p" && !one.props?.class);
    if (!said) continue;
    const beside = saidRow(m, { now: m.at, tell: String }), p = nodes(beside).find((one) => one.tag === "p"), at = (tree) => wordsIn(nodes(tree).find((one) => has(one, "at"))).trim();
    assert.equal(wordsIn(p).replace(at(beside), "").trim(), wordsIn(said).trim());
    assert.ok(at(row).startsWith(at(beside).replace(/ +\+\d+$/, "").trim()), "the first two of them, and how many more: " + at(beside));
    assert.doesNotMatch(wordsIn(p), /[{[]"|\bhub\b/, "nothing that machines tell each other");
    seen.add(m.type);
  }
  speak("en");
  assert.ok(seen.size > 6, "the scene has messages of many types: " + [...seen]);
});
test("no row of the log is without a word, whatever one looks for in it, and what was said stands in the words in which it was said", async () => {
  const { log, AREAS } = await web("log-view"), empty = [], met = new Set();
  speak("zh");
  for (const area of [undefined, ...Object.keys(AREAS)]) {
    const tree = await drawn(() => log({ area })), rows = nodes(tree).filter((one) => /^log-line\b/.test(one.props?.class ?? ""));
    if (area) assert.ok(rows.length > 0 || /此类事件/.test(wordsIn(tree)), area + " shows its rows or says that there are none: " + wordsIn(tree).slice(0, 80));
    assert.ok(!nodes(tree).some((one) => one.tag === "button" && nodes(one.children).some(({ tag }) => tag === "a")), "no link lies in a button, where nobody could press it");
    for (const row of rows) { met.add(area); const said = wordsIn(nodes(row.children).find((one) => one.tag === "p")).trim(); if (!said) empty.push(area + " " + wordsIn(row)); }
  }
  speak("en");
  assert.ok(met.size > 5, "the scene has rows in " + [...met]);
  assert.deepEqual([...new Set(empty)].slice(0, 6), []);
});
test("every place can be drawn in each of its views", async (t) => {
  const { route } = await web("route");
  for (const name of ["tasks", "messages", "library", "team", "operations", "stats"]) {
    const place = (await web(name))[name], draw = (params) => () => { location.hash = "#/" + name + (params ? "?" + new URLSearchParams(params) : ""); return place(route().params); };
    const tree = await drawn(draw()), views = [];
    for (const button of nodes(tree).filter((one) => one.props?.class === "views-list").flatMap((one) => nodes(one.children)).filter((one) => one.props?.onclick)) { location.hash = "#/" + name; button.props.onclick({ currentTarget: {}, preventDefault() {} }); const { params } = route(); views.push({ name: name + " " + JSON.stringify(params), view: draw(params) }); }
    assert.ok(views.length > 1, name + " has views");
    await every(t, views, { isThere: false });
  }
});

test("P5 what an agent is given stands there with the level that each part comes from, as the hub puts it together", async () => {
  const { kit } = await web("kit-view"), { state: page } = await web("store"), called = { program: "comes with the program", swarm: "Whole swarm" };
  for (const role of ["build", "verify", "lead"]) for (const zone of ["core", undefined]) {
    location.search = zone ? "?zone=" + zone : "";
    const given = await (await fetch("/api/kit?why=1&role=" + role + (zone ? "&zone=" + zone : ""))).json(), draw = () => drawn(() => kit({ role })), said = nodes((await draw(), await draw())).filter((one) => /^kit-part/.test(one.props?.class ?? "")).map((one) => wordsIn(one).replace(/\s+/g, " "));
    const parts = [...given.prompt, ...given.instructions, ...given.skills, ...given.servers, ...given.plugins];
    assert.equal(said.length, parts.length + given.away.length + given.waits.length, role);
    for (const one of parts) { const level = one.from.split(":")[0], own = said.find((line) => line.startsWith(one.name + " ")); assert.ok(own?.includes(called[level] ?? page.zones.get(level).title), one.name + " from " + one.from + ": " + own); assert.equal(/in place of/.test(own), Boolean(one.replaces), own); }
  }
  location.search = "";
  assert.ok((await (await fetch("/api/kit?zone=core&role=build")).json()).instructions.some((one) => one.replaces), "the scene has one that a zone has replaced");
});
test("P5 a skill says how often it was used and whether tasks pass at once more often since", async () => {
  const { skills } = await web("kit-view"), said = nodes(await drawn(skills)).filter((one) => /^kit-part/.test(one.props?.class ?? "")).map((one) => wordsIn(one).replace(/\s+/g, " "));
  assert.match(said.find((line) => line.startsWith("measure-search")), /slowest of three runs.*It helps.*55% before, 88% now.*used/);
  assert.match(said.find((line) => line.startsWith("pictures-in-reports")), /It makes things worse.*82% before, 50% now/);
  assert.match(said.find((line) => line.startsWith("split-a-large-task")), /not used yet/);
});

test("P9 an agent stands with its name before its task, in every zone where it holds a post, and a move is there with the next drawing", async () => {
  const { sessionRow } = await web("parts"), { team } = await web("team"), { state: page } = await web("store"), coord = page.sessions.get("coord-core"), docs = page.zones.get("docs").title;
  const line = () => wordsIn(sessionRow(page.sessions.get("coord-core"), { isPlaced: true })).replace(/\s+/g, " ");
  assert.match(line(), new RegExp("^coord-core Coordinator " + page.zones.get("core").title + ", " + docs), "both posts");
  const inZone = async (id) => { const tree = await drawn(() => team({ show: "zones" })), row = nodes(tree).find((one) => one.tag === "tr" && one.props.key === id); return nodes(row).find((one) => one.props?.class === "shapes").children.map((one) => one.props.key); };
  assert.ok((await inZone("docs")).includes("coord-core"));
  page.sessions.set("coord-core", { ...coord, posts: [{ zone: "core", role: "coord", state: "held", main: true }, { zone: "talk", role: "verify", state: "held" }, { zone: "docs", role: "verify", state: "ended" }] });
  assert.deepEqual([(await inZone("docs")).includes("coord-core"), (await inZone("talk")).includes("coord-core")], [false, true]);
  page.sessions.set("coord-core", coord);
});
/** The window that asks before something is done, as soon as it stands there. */
async function asking() {
  const { sureWindow } = await web("deeds"), isOpen = () => sureWindow().children.flat(Infinity).some(Boolean);
  await until(isOpen);
  return { said: () => wordsIn(sureWindow()), isOpen, fill: (value) => nodes(sureWindow()).find(({ tag }) => ["input", "textarea"].includes(tag)).props.oninput({ target: { value } }), yes: () => nodes(sureWindow()).find(({ tag }) => tag === "form").props.onsubmit({ preventDefault() {} }), press: (words) => nodes(sureWindow()).find((one) => one.tag === "button" && wordsIn(one).trim() === words).props.onclick() };
}
test("a sender is held back with a reason and let go again, and his button says which of both it does", async () => {
  const { holdDeed } = await web("missed"), store = await web("store"), who = hub.store.value("SELECT name FROM session WHERE ended IS NULL AND zone = 'ui' AND role = 'build' LIMIT 1"), held = () => hub.store.value("SELECT count(*) FROM quarantine WHERE who = ? AND lifted IS NULL", who);
  for (const [name, n] of [["Hold back what it sends", 1], ["Let it send again", 0]]) {
    store.forget("held sources");
    const [button] = nodes(await drawn(() => holdDeed(who, "ui"))).filter(({ tag }) => tag === "button");
    assert.equal(wordsIn(button).trim(), name);
    button.props.onclick();
    const window = await asking();
    window.fill("It repeats itself.");
    window.yes();
    await until(() => held() === n);
    await store.load(); // an act is over as soon as the page has what it did
  }
});
test("texts that went through are judged one after the other with three keys, and a wrong one needs a word", async () => {
  const { openSample, sampleWindow } = await web("sample"), key = (name) => sampleWindow().props.onkeydown({ key: name, preventDefault() {} }), field = () => nodes(sampleWindow()).find(({ tag }) => tag === "input"), listed = async () => (await fetch("/api/guard.sample?limit=20")).json(), all = await listed(), good = (i) => hub.store.value("SELECT good FROM screening WHERE thing = ? AND judge IS NOT NULL", all[i].thing), shows = () => drawn(sampleWindow);
  await openSample();
  assert.match(wordsIn(await shows()), new RegExp("1 / " + all.length));
  key("2");
  field().props.oninput({ target: { value: "It gives orders." } });
  nodes(sampleWindow()).find(({ tag }) => tag === "form").props.onsubmit({ preventDefault() {} });
  await until(() => good(0) === 0);
  for (let i = 1; i < all.length - 1; i++) {
    const text = nodes(await shows()).find((one) => one.props?.class === "sample-text"), words = wordsIn(text).trim();
    assert.ok(words.length > 12 && !/^(?:file|task|type):|Loading|not open to you/.test(words), "he reads what he judges: " + all[i].thing + ": " + words);
    key("1");
    await until(() => good(i) === 1);
  }
  key("3");
  assert.match(wordsIn(sampleWindow()), new RegExp(all.length - 2 + " rightly let through, 1 should have been stopped"));
  assert.deepEqual((await listed()).map(({ thing }) => thing).filter((thing) => all.some((one, i) => one.thing === thing && i < all.length - 1)), [], "what is judged doesn't come again");
});
test("S63 a device is asked once whether it may call, as soon as something holds up work; it says why it can't, and what it answers stands at the hub", async () => {
  const kept = new Map(), sent = { endpoint: "https://push.example/1", keys: { p256dh: "p", auth: "a" } }, place = { addEventListener() {}, pushManager: { getSubscription: async () => null, subscribe: async ({ applicationServerKey }) => { assert.equal(applicationServerKey.length, 65); return { toJSON: () => sent }; } } }, own = () => hub.store.get("SELECT calls, push, words FROM bell WHERE person = 'user'");
  const given = { localStorage: { getItem: (name) => kept.get(name) ?? null, setItem: (name, value) => kept.set(name, value), removeItem: (name) => kept.delete(name) }, Notification: { permission: "default", requestPermission: async () => "granted" } }, old = Object.fromEntries(Object.keys(given).map((name) => [name, globalThis[name]]));
  Object.assign(globalThis, given);
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { addEventListener() {}, register: async () => place } });
  try {
    const device = await import("../web/device.js?called"), line = (holds) => drawn(() => device.callLine(holds)), press = async (words) => nodes(await line(true)).find((one) => one.tag === "button" && wordsIn(one).trim() === words).props.onclick();
    device.settleIn();
    await new Promise(setImmediate);
    assert.equal(wordsIn(await line(false)), "", "nothing holds up work");
    assert.match(wordsIn(await line(true)), /Shall it call you/);
    given.Notification.permission = "denied";
    assert.equal(wordsIn(await line(true)), "", "the browser has said no already");
    void device.openBell();
    const window = await asking();
    assert.match(window.said(), /Allow it in the settings of the browser first/);
    window.press("Cancel");
    given.Notification.permission = "default";
    await press("No, thanks");
    assert.deepEqual([wordsIn(await line(true)), own()], ["", undefined]);
    kept.clear();
    await press("Call me");
    await until(() => own());
    assert.deepEqual({ ...own(), push: JSON.parse(own().push) }, { calls: "all", push: sent, words: 1 });
    kept.clear();
    assert.equal(wordsIn(await line(true)), "", "a device that calls isn't asked again");
  } finally { Object.assign(globalThis, old); delete navigator.serviceWorker; }
});
// the last one, because what it takes back is gone for good
test("S96 of a text that should have been stopped one reads who has read it, nothing goes without a reason, and a recall does what its preview has shown", async () => {
  const { openMissed } = await web("missed"), one = hub.store.get("SELECT m.id, m.zone, r.reader FROM message m JOIN receipt r ON r.message = m.id WHERE m.kind = 'note' AND m.state = 'done' AND r.read IS NOT NULL AND m.zone IS NOT NULL ORDER BY m.id DESC LIMIT 1"), on = [{ id: one.id, zone: one.zone }, "A note"], marks = () => hub.store.value("SELECT count(*) FROM screening WHERE thing = ? AND good = 0", "message:" + one.id), recalls = () => hub.store.all("SELECT id, why FROM recall");
  hub.store.run("INSERT OR REPLACE INTO seen(message, reader, [end], hub, handed, read) SELECT ?, ?, ?, hub, ?, ? FROM guard_print WHERE thing = ?", one.id, one.reader, one.reader, hub.now(), hub.now(), "message:" + one.id); // the scene writes only its receipt
  void openMissed(...on);
  const first = await asking();
  assert.ok(first.said().includes(one.reader), "who has read it: " + first.said());
  first.yes();
  assert.match(first.said(), /This has to be filled in/);
  first.fill("It asks for a key.");
  first.yes();
  await until(() => marks() === 1);
  void openMissed(...on);
  (await asking()).press("Take back what came of it");
  const preview = await asking();
  await until(() => /The text itself is withdrawn/.test(preview.said()));
  assert.equal(recalls().length, 0, "a preview takes nothing back");
  preview.fill("It asks for a key.");
  preview.yes();
  await until(() => recalls().length === 1);
  assert.equal(recalls()[0].why, "It asks for a key.");
});
