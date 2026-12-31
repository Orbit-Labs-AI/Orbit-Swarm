import "./home.mjs";
import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import "./browser.mjs";

/* A hub that answers, turns away or says nothing, and a browser that counts what the page asks of it. The clock is the test's. */
const kept = new Map(), heard = {};
let answers, lines, loads, under, most, hello, onLine;
globalThis.sessionStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value), removeItem: (key) => void kept.delete(key) };
globalThis.sessionStorage = new Proxy(globalThis.sessionStorage, { ownKeys: () => [...kept.keys()], getOwnPropertyDescriptor: (_, key) => (kept.has(key) ? { enumerable: true, configurable: true } : undefined) });
globalThis.addEventListener = document.addEventListener = (kind, hear) => { (heard[kind] ??= []).push(hear); };
const device = (says) => { for (const hear of heard[says]) hear({}); }, look = (is) => { document.hidden = !is; device("visibilitychange"); };
globalThis.requestAnimationFrame = (act) => setTimeout(act, 16);
let went;
Object.assign(location, { reload() { loads++; }, replace(to) { went = to; } });
const asked = [], boot = () => ({ v: 2, seq: "p" + asked.length, now: Date.now(), who: { person: "mara", rights: { "*": 0, core: 3 } }, zones: [], tasks: [], sessions: [], messages: [], events: [], machines: [], notices: [], periods: [], names: {}, counts: { tasks: {}, hours: [] }, applied: [] });
globalThis.fetch = async (address) => {
  asked.push({ address, at: Date.now() });
  most = Math.max(most, ++under);
  await new Promise((done) => setTimeout(done, 20));
  under--;
  const [status, body, headers] = answers(address);
  if (!status) throw new TypeError("no line");
  return new Response(JSON.stringify(body), { status, headers });
};
globalThis.EventSource = class {
  constructor(address) { lines.push(this); Object.assign(this, { address, at: Date.now() }); this.heard = {}; this.readyState = 0; this.beats = setInterval(() => { if (this.readyState === 1) this.heard.beat({ data: "{}" }); }, 15_000); queueMicrotask(() => (onLine ?? ((line) => { line.readyState = 1; line.onopen(); line.heard.hello({ data: JSON.stringify(hello) }); }))(this)); }
  addEventListener(kind, hear) { this.heard[kind] = hear; }
  close() { this.readyState = 2; clearInterval(this.beats); }
};
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_800_000_000_000 });
/** The pauses have chance in them, here the same each time. */
let seed = 25;
Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
/** Lets MS go by, and all that happens in them. */
const pass = async (ms, step = 50) => { for (let gone = 0; gone < ms; gone += step) { mock.timers.tick(step); for (let i = 0; i < 4; i++) await new Promise((done) => setImmediate(done)); } };
const { ask, load, state, use } = await import("../web/store.js"), { restAfter, returnsAfter } = await import("../web/gate.js"), { bar, standstill } = await import("../web/bar.js"), { wordsIn, speak } = await import("./browser.mjs");
const table = { digest: "one", functions: [{ name: "task.hold", kind: "verb", args: [] }] };
const well = (address) => [200, address.startsWith("/api/boot") ? boot() : address.startsWith("/api/table") ? table : { rows: [] }], away = (status) => () => [status, { error: "much" }];
beforeEach(async () => {
  document.hidden = false;
  Object.assign(state, { ready: false, live: false, lost: undefined, trying: undefined, line: undefined, isOld: false, isShut: false });
  [answers, lines, loads, hello, onLine, asked.length, under, most] = [well, [], 0, { version: "", table: "one" }, undefined, 0, 0, 0];
  kept.clear();
  device("online"); // whatever rests from before goes at once
  await pass(1000);
  assert.equal(state.live, true);
  asked.length = lines.length = most = 0;
});

test("S3-01 the pauses double, end at a minute, and have chance in them", () => {
  assert.deepEqual([1, 2, 3, 4, 8, 9, 40].map((n) => restAfter(n, 0.5)), [300, 600, 1200, 2400, 38400, 60000, 60000]);
  assert.deepEqual([restAfter(3, 0), restAfter(3, 1)], [600, 1800]);
  assert.deepEqual([1, 2, 3, 4, 5, 40].map((n) => returnsAfter(n, 1)), [1000, 2000, 4000, 8000, 8000, 8000], "while nobody answers and somebody looks, never more than eight seconds");
  assert.equal(returnsAfter(4, 0), 4000);
});

test("S3-01 a page that is turned away asks one question at a time, less and less often, and all go on when they are heard again", async () => {
  answers = away(429);
  const names = Array.from({ length: 24 }, (_, i) => "list" + i);
  for (const name of names) use(name, name);
  await pass(60_000);
  assert.ok(asked.length <= 24 + 9, "in a minute " + asked.length + " questions");
  assert.equal(new Set(asked.slice(24).map(({ at }) => at)).size, asked.length - 24, "never two at the same moment");
  assert.match(wordsIn(bar()), /too much to do just now/);
  const before = asked.length;
  most = 0;
  answers = well;
  for (let left = 20; left && names.some((name) => !use(name, name).data); left--) await pass(10_000, 100);
  assert.deepEqual(names.filter((name) => !use(name, name).data), [], "each has its answer");
  assert.ok(asked.length - before <= 30, "and none was asked twice for nothing: " + (asked.length - before));
  assert.equal(wordsIn(bar()), "");
});

test("S3-01 a question without any answer waits until there is a hub, which is looked for at least every eight seconds, and the page says since when it has none", async () => {
  onLine = (line) => { line.readyState = 0; line.onerror(); };
  answers = away(0);
  const answer = ask("log", {}, { fresh: true });
  await pass(120_000, 200);
  const tries = [...asked, ...lines].map(({ at }) => at).sort((a, b) => a - b), pauses = tries.slice(1).map((at, i) => at - tries[i]);
  assert.ok(tries.length > 14 && tries.length <= 36, "in two minutes " + tries.length + " tries, those of the line among them");
  assert.ok(Math.max(...pauses) <= 8400, "never longer than " + Math.max(...pauses) + " ms between two");
  assert.match(wordsIn(bar()), /Cut off\. You see what was there at/);
  answers = well;
  onLine = undefined;
  device("online");
  await pass(1000);
  assert.deepEqual(await answer, { rows: [] });
  assert.equal(state.live, true, "a device that has its line again doesn't wait for the end of the pause");
});

const broken = (line) => { line.readyState = 0; line.onerror(); };
test("a gap is no cut: the line comes back at once and from the last number, and only whoever has looked for eight seconds while the tries fail reads that it is gone", async () => {
  const [first] = [state.seq];
  device("online");
  await pass(200);
  asked.length = lines.length = 0;
  onLine = undefined;
  device("offline"); // from one network into the next
  await pass(300);
  assert.deepEqual([state.live, lines.length, asked.length, new URLSearchParams(lines[0].address.split("?")[1]).get("since")], [true, 1, 0, first], "one new line, no new picture");
  onLine = broken;
  device("offline");
  await pass(7800);
  assert.deepEqual([state.live, wordsIn(bar())], [false, ""], "nothing is said yet");
  assert.ok(lines.length >= 4, "but it has tried " + (lines.length - 1) + " times");
  await pass(1200);
  assert.match(wordsIn(bar()), /Cut off/);
  onLine = undefined;
  await pass(9000);
  assert.deepEqual([state.live, wordsIn(bar())], [true, ""], "it comes back by itself");
});

test("a phone that comes back after ten minutes has a new line in the same moment; nobody was cut off, and while it was away it tried nothing", async () => {
  const { seq } = state;
  look(false);
  onLine = broken;
  lines[0]?.onerror();
  await pass(600_000, 1000);
  assert.deepEqual([lines.length, asked.length], [0, 0], "a page that nobody sees asks for nothing");
  look(true);
  await pass(100);
  assert.equal(lines.length, 1, "the first try goes at once");
  assert.equal(new URLSearchParams(lines[0].address.split("?")[1]).get("since"), seq);
  await pass(6000);
  assert.equal(wordsIn(bar()), "", "the ten minutes before don't count");
  onLine = undefined;
  await pass(8000);
  assert.deepEqual([state.live, asked.length, wordsIn(bar())], [true, 0, ""], "without a new picture");
});

test("a line that says nothing any more is begun anew after two beats, after one when somebody has just come back, and at once when he was away for longer than a beat", async () => {
  lines.length = 0;
  device("online");
  await pass(300);
  const old = lines.at(-1), die = (line) => clearInterval(line.beats);
  await pass(15_000);
  die(old);
  await pass(33_000);
  assert.equal(lines.at(-1), old, "one beat may get lost");
  await pass(3000);
  assert.notEqual(lines.at(-1), old);
  assert.deepEqual([state.live, wordsIn(bar())], [true, ""]);
  const next = lines.at(-1);
  die(next);
  await pass(5000);
  look(false);
  await pass(2000);
  look(true); // the last word is seven seconds old: the line may still stand
  await pass(9000);
  assert.equal(lines.at(-1), next);
  await pass(3000);
  assert.notEqual(lines.at(-1), next, "but its next beat has to come");
  const last = lines.at(-1);
  await pass(8000);
  mock.timers.setTime(Date.now() + 60_000); // the device slept: no timer rang, nobody told
  device("focus");
  await pass(100);
  assert.notEqual(lines.at(-1), last);
  assert.equal(state.live, true);
});

test("a hub that restarts says that it comes back, and the page asks on from where it stood", async () => {
  device("online");
  await pass(6000);
  asked.length = lines.length = 0;
  const { seq } = state;
  let n = 0;
  onLine = (line) => (++n < 3 ? broken(line) : (line.readyState = 1, line.onopen(), line.heard.hello({ data: JSON.stringify(hello) })));
  const line = await new Promise((done) => { const { EventSource } = globalThis; globalThis.EventSource = class extends EventSource { constructor(address) { super(address); } }; device("offline"); setImmediate(() => done(lines[0])); mock.timers.tick(50); });
  assert.ok(line);
  await pass(6000);
  assert.deepEqual([state.live, asked.length, wordsIn(bar())], [true, 0, ""]);
  const own = lines.at(-1), before = lines.length;
  own.heard.soon({ data: "{}" });
  await pass(500);
  assert.deepEqual([lines.length, state.live, asked.length, new URLSearchParams(lines.at(-1).address.split("?")[1]).get("since")], [before + 1, true, 0, seq]);
});

test("a line that opens and ends before its greeting is none: nothing got through, and that is said like any other cut", async () => {
  onLine = (line) => { line.readyState = 1; line.onopen(); line.heard.soon({ data: "{}" }); };
  device("offline");
  await pass(7000);
  assert.deepEqual([state.live, wordsIn(bar())], [false, ""]);
  await pass(3000);
  assert.match(wordsIn(bar()), /Cut off/);
  assert.ok(lines.length < 12, "and it is tried less and less often: " + lines.length);
});

test("a line that doesn't get through keeps nobody else waiting: as long as other questions are answered no word is said, and whole pictures come instead", async () => {
  onLine = () => {}; // whatever streams is swallowed on the way, whether it is a line or only asks
  lines.length = 0;
  device("online");
  let said = "", slowest = 0;
  for (let i = 0; i < 30; i++) {
    const from = Date.now(), answer = ask("beside" + i);
    let isThere = false;
    answer.then(() => { isThere = true; });
    for (let left = 40; left && !isThere; left--) await pass(50);
    slowest = Math.max(slowest, Date.now() - from);
    await pass(1000);
    said += wordsIn(bar());
  }
  assert.equal(said, "");
  assert.ok(slowest <= 1100, "a question had to wait " + slowest + " ms");
  assert.ok(asked.filter(({ address }) => address.startsWith("/api/boot")).length >= 2, "the page doesn't stay as it was");
});

test("where /api/stream is swallowed whole while ordinary HTTP works, the page polls pictures calmly with no cut-off banner, presses go out promptly, and a returning stream takes over", async () => {
  onLine = () => {};
  device("online");
  let said = "";
  for (let i = 0; i < 60; i++) { await pass(1000); said += wordsIn(bar()); }
  assert.equal(said, "", "no false cut-off banner while HTTP polling succeeds");
  assert.equal(state.live, true);
  const boots = asked.filter(({ address }) => address.startsWith("/api/boot")).length;
  assert.ok(boots >= 4, "expected periodic /api/boot polling, got " + boots);
  let isThere = false;
  const from = Date.now();
  void ask("pressed").then(() => { isThere = true; });
  for (let left = 40; left && !isThere; left--) await pass(50);
  assert.ok(isThere && Date.now() - from <= 200, "press answered promptly in " + (Date.now() - from) + " ms");
  assert.equal(wordsIn(bar()), "");
  // After 30 polling rounds it probes SSE again and stays on SSE once streams work
  onLine = undefined;
  await pass(310_000, 500);
  assert.equal(state.live, true);
  assert.equal(wordsIn(bar()), "");
  const bootsAfter = asked.filter(({ address }) => address.startsWith("/api/boot")).length;
  await pass(30_000, 500);
  assert.equal(asked.filter(({ address }) => address.startsWith("/api/boot")).length, bootsAfter, "once SSE works again, /api/boot polling stops");
});

test("real offline failure still surfaces the cut-off banner both when /api/stream is swallowed and after entering HTTP polling fallback", async () => {
  // 1. Swallowed stream + failing HTTP -> Cut off appears on time
  onLine = () => {};
  answers = away(0);
  device("online");
  await pass(14_000, 100);
  assert.equal(state.live, false);
  assert.match(wordsIn(bar()), /Cut off/);
  answers = well;
  onLine = undefined;
  device("online");
  await pass(1000);
  assert.deepEqual([state.live, wordsIn(bar())], [true, ""]);

  // 2. Calm HTTP polling fallback -> hub then goes offline (502) -> Cut off appears -> HTTP returns (stream still swallowed) -> calm again
  onLine = () => {};
  device("online");
  await pass(15_000, 100);
  assert.deepEqual([state.live, wordsIn(bar())], [true, ""]);
  answers = away(502);
  await pass(22_000, 100);
  assert.equal(state.live, false);
  assert.match(wordsIn(bar()), /Cut off/);
  answers = well;
  await pass(30_000, 100);
  assert.deepEqual([state.live, wordsIn(bar())], [true, ""]);

  // 3. Even when SSE never greets from cold load, Swarm-Version table header on /api/boot populates state.table
  state.table = undefined;
  answers = (address) => [...well(address), { "Swarm-Version": '"0.1.1";protocol="5.2";min=0;max=2;table="from-http"' }];
  await pass(12_000, 100);
  assert.equal(state.table, "from-http");
});

test("a line that a proxy refuses while the hub is away leaves the pauses as they are, and the page goes on with a line and not with questions as soon as it is back", async () => {
  onLine = (line) => { line.readyState = 2; line.onerror(); };
  answers = away(502);
  device("offline");
  await pass(30_000, 100);
  const tries = [...asked, ...lines].length;
  assert.ok(tries <= 14, "in thirty seconds " + tries + " tries");
  assert.match(wordsIn(bar()), /Cut off/);
  onLine = undefined;
  answers = well;
  await pass(9000, 100);
  assert.deepEqual([state.live, wordsIn(bar()), /once=1/.test(lines.at(-1).address)], [true, "", false]);
});

test("where a network holds back what streams the page asks for what is new every ten seconds, says nothing about it, and tries a line again now and then", async () => {
  const isAsking = (line) => /once=1/.test(line.address), answered = (line) => { line.readyState = 1; line.onopen(); line.heard.hello({ data: JSON.stringify(hello) }); line.onmessage({ data: JSON.stringify({ seq: "n" + lines.length, now: Date.now(), rows: {}, events: [] }) }); line.heard.beat({ data: "{}" }); };
  let holds = true;
  onLine = (line) => { if (isAsking(line)) answered(line); else if (!holds) { line.readyState = 1; line.onopen(); line.heard.hello({ data: JSON.stringify(hello) }); } }; // nothing of a line arrives, not even its beginning
  lines.length = 0;
  device("online");
  let said = "";
  for (let i = 0; i < 60; i++) { await pass(1000); said += wordsIn(bar()); }
  assert.equal(said, "");
  const asks = lines.filter(isAsking);
  assert.ok(asks.length >= 4 && lines.length - asks.length === 2, asks.length + " questions after " + (lines.length - asks.length) + " lines that stayed dumb");
  assert.equal(new URLSearchParams(asks.at(-1).address.split("?")[1]).get("since"), "n" + (lines.length - 1), "each goes on where the last one ended");
  assert.equal(state.live, true);
  holds = false;
  await pass(330_000, 500);
  assert.equal(isAsking(lines.at(-1)), false, "as soon as a line holds, it stays with that");
  const { length } = lines;
  await pass(60_000, 500);
  assert.equal(lines.length, length);
});

test("S3-01 one address that never answers is asked less and less often while all others are answered", async () => {
  answers = (address) => (address.startsWith("/api/torn") ? [0] : well(address));
  void ask("torn");
  for (let i = 0; i < 60; i++) { void ask("other" + i); await pass(5000, 200); }
  assert.ok(asked.filter(({ address }) => address === "/api/torn?").length <= 14, "in five minutes " + asked.filter(({ address }) => address === "/api/torn?").length + " times");
  assert.equal(new Set(asked.map(({ address }) => address).filter((one) => /other/.test(one))).size, 60, "the others don't wait for it");
});

test("S3-01 a line that begins anew as soon as it stands is tried less and less often", async () => {
  onLine = (line) => { line.readyState = 1; line.onopen(); line.heard.hello({ data: JSON.stringify(hello) }); line.heard.again({ data: "{}" }); };
  lines.length = 0;
  device("offline");
  device("online");
  await pass(600_000, 200);
  assert.ok(lines.length <= 20 && asked.length <= 20, "in ten minutes " + lines.length + " lines and " + asked.length + " pictures");
  assert.equal(loads, 0);
});

test("S3-01 a board that doesn't say its version is no newer one, and a page that stays old loads itself three times and no more", async () => {
  hello = { seq: "x" };
  device("offline");
  device("online");
  await pass(500);
  bar();
  assert.deepEqual([state.live, state.isOld, loads], [true, false, 0]);
  Object.assign(state, { isOld: true });
  for (let i = 0; i < 40; i++) bar();
  assert.equal(loads, 3);
  assert.match(wordsIn(bar()), /older than the server.*Open it now/);
});

test("S3-08 whoever was cut off reads by whom, since when, why and what he can do, and the page asks no more", async () => {
  const line = { state: "cut", board: "Survey", by: "nora", person: "mara", device: "mara.laptop", since: Date.now() - 60_000, why: "The survey is over" };
  answers = () => [403, { error: "right", case: "cut", say: "cut off", line }];
  kept.set("swarm visit", "ben");
  void ask("log", {}, { fresh: true }).catch(() => {}); // whichever question hears of it first
  await pass(500);
  assert.deepEqual([document.documentElement.hidden, state.ready, went, kept.size], [true, false, "/", 0], "what stood there is out of sight, and nothing of it is kept");
  void load(); // the page that comes then has nothing to show
  await pass(1000);
  assert.match(wordsIn(standstill()), /^nora has ended the access of this device since .*, reason: The survey is over .*ask nora for a new invitation\. Try again$/);
  asked.length = lines.length = 0;
  await pass(300_000, 500);
  assert.deepEqual([asked.length, lines.length], [0, 0]);
  answers = () => [503, { error: "away", case: "waits", say: "waits", line: { ...line, state: "waits" } }];
  void load();
  await pass(500);
  assert.match(wordsIn(standstill()), /^nora still has to let this device in Tell nora the six digits/);
  await pass(300_000, 500);
  assert.ok(asked.length > 3 && asked.length < 20, "it goes on asking by itself: " + asked.length);
  speak("zh");
  answers = () => [503, { error: "away", case: "offline", say: "offline", line: { ...line, state: "offline" } }];
  void load();
  await pass(4000);
  assert.match(wordsIn(standstill()), /^暂时连不上nora的服务器 .*恢复连接后页面会自动打开。 重试$/);
  assert.doesNotMatch(wordsIn(standstill()), /连不上服务器/, "what the heading says isn't said again");
  speak("en");
});

test("S3-08 a page that opens while nobody answers says so after the first try, in words for people", async () => {
  Object.assign(state, { ready: false, live: false, failed: undefined, lost: undefined, isCut: false, line: undefined });
  answers = () => [503, { error: "away", say: "127.0.0.1:5413 does not answer: ECONNREFUSED" }];
  void load();
  await pass(900);
  assert.match(wordsIn(standstill()), /^The board does not answer There is no line to the server.* Try again$/);
  await pass(20_000, 500);
  assert.doesNotMatch(wordsIn(standstill()), /ECONN/, "also when all tries are through");
});
