import "./home.mjs";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import "./browser.mjs";

const timers = new Set(), realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
globalThis.setTimeout = (fn, ms, ...args) => {
  const id = realSetTimeout((...a) => { timers.delete(id); return fn(...a); }, ms, ...args);
  timers.add(id);
  return id;
};
globalThis.clearTimeout = id => { timers.delete(id); return realClearTimeout(id); };
after(() => { for (const id of timers) realClearTimeout(id); timers.clear(); globalThis.setTimeout = realSetTimeout; globalThis.clearTimeout = realClearTimeout; });

/* A disk that outlives the page, as far as keep.js uses one. */
const disk = new Map(), shelf = new Map();
let isFull = false;
const later = (ask, result, turn) => queueMicrotask(() => { ask.result = result; ask.onsuccess?.(); if (turn) queueMicrotask(() => (isFull && turn.mode === "readwrite" ? turn.onabort?.() : turn.oncomplete?.())); });
globalThis.indexedDB = {
  open() { const ask = {}; later(ask, { createObjectStore() {}, close() {}, transaction: (_, mode) => { const turn = { mode, error: new Error("full"), objectStore: () => Object.fromEntries(Object.entries({ get: (key) => structuredClone(shelf.get(key)), getAll: () => structuredClone([...shelf.values()]), count: () => shelf.size, put: (one) => { if (!isFull) shelf.set(one.key, structuredClone(one)); }, delete: (key) => { shelf.delete(key); } }).map(([name, run]) => [name, (given) => { const own = {}; later(own, run(given), turn); return own; }])) }; return turn; } }); return ask; },
  deleteDatabase() { shelf.clear(); const ask = {}; later(ask); return ask; }
};
globalThis.localStorage = new Proxy({ getItem: (key) => disk.get(key) ?? null, setItem: (key, value) => { if (isFull) throw new Error("full"); disk.set(key, String(value)); }, removeItem: (key) => void disk.delete(key) }, { ownKeys: () => [...disk.keys()], getOwnPropertyDescriptor: (_, key) => (disk.has(key) ? { value: disk.get(key), enumerable: true, configurable: true } : undefined) });
Object.assign(location, { reload() { location.reloaded = true; }, replace(to) { location.went = to; } });
/* What the page hears of its own window: that it is hidden, as it is before it goes. */
const heardOf = {}, hide = (is) => { document.hidden = is; for (const hear of heardOf.visibilitychange) hear(); };
document.addEventListener = (kind, hear) => { (heardOf[kind] ??= []).push(hear); };

/* A hub that does each key once, and a line that can be cut on either side of it. */
const done = new Map(), sent = [];
let denied, isShut = false, isAway = false, list = [200, []], thing, rights, seq = 100, line = "whole", refuse, source, person = "alice", receipts;
const boot = () => ({ v: 2, seq, now: Date.now(), board: "b1", who: { person, end: "page", rights }, owner: true, answerToken: "token", zones: [], tasks: [], sessions: [], messages: [], events: [], machines: [], notices: [], periods: [], names: {}, counts: { tasks: {}, hours: [] }, applied: [] });
const table = { digest: "one", functions: [{ name: "task.hold", kind: "verb", right: "lead", args: [{ name: "id" }, { name: "why" }], undo: "task.free" }, { name: "task.free", kind: "verb", right: "lead", args: [{ name: "id" }] }, { name: "settle", kind: "verb", right: "see", fresh: true, args: [{ name: "id" }], undo: "notice.undo" }] };
const answer = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });
globalThis.fetch = async (address, { body, headers } = {}) => {
  if (denied) return answer(401, { error: "auth", case: denied });
  if (isShut) return answer(404, { error: "missing", say: "nothing here" });
  if (address.startsWith("/api/thing")) return answer(...thing);
  if (address.startsWith("/api/log")) return answer(...list);
  if (address.startsWith("/api/boot") && isAway) return answer(503, { error: "away", wait: 1 });
  if (address.startsWith("/api/boot")) return answer(200, { ...boot(), applied: address.includes("after=") && receipts ? receipts : [] });
  if (address.startsWith("/api/table")) return answer(200, table);
  const verb = address.slice(4), one = JSON.parse(body);
  sent.push({ verb, ...one, token: headers["X-Swarm-Token"] });
  if (line === "cut") throw new TypeError("no line");
  const said = refuse?.(verb, one);
  if (said) return answer(...said);
  if (!done.has(one.key)) done.set(one.key, { seq: ++seq, verb, args: one.args });
  if (line === "deaf") throw new TypeError("the answer was lost");
  return answer(200, done.get(one.key));
};
let lines = 0, isDead = false;
globalThis.EventSource = class { constructor() { source = this; lines++; this.heard = {}; queueMicrotask(() => { if (isDead) return this.onerror(); this.onopen?.(); this.heard.hello?.({ data: '{"version":"","table":"one"}' }); }); } addEventListener(kind, hear) { this.heard[kind] = hear; } close() {} };
const patch = (more = {}) => source.onmessage({ data: JSON.stringify({ seq, now: Date.now(), rows: {}, events: [], ...more }) });

Math.random = () => 0; // the pauses of the page have chance in them: here each is as short as it can be
const { act, follow, isCovered, pending, restAfter, waiting } = await import("../web/act.js"), acting = await import("../web/act.js"), keep = await import("../web/keep.js"), { ask, load, state, use } = await import("../web/store.js");
/** Waits for what comes by itself; a busy machine only takes longer. */
const until = async (is) => { for (const end = Date.now() + 8000; !is() && Date.now() < end;) await new Promise((next) => setTimeout(next, 10)); await settle(); };
const settle = async (ms = 0) => { for (let i = 0; i < 30; i++) await new Promise((next) => setImmediate(next)); if (ms) await new Promise((next) => setTimeout(next, ms)); };
/** A page that somebody opens knows nothing of the one before it. */
const openAs = async (name) => { person = name; Object.assign(state, { ready: false }); Object.assign(location, { reloaded: false, went: undefined }); document.documentElement.hidden = false; await load(); };
beforeEach(async () => { line = "whole"; refuse = undefined; receipts = undefined; isFull = false; await openAs("nobody"); await keep.wipe(); await openAs("alice"); await settle(); sent.length = 0; done.clear(); });

test("pages 4.2 each answer makes of an act what the book says", () => {
  const at = 1_000_000, one = { key: "k", verb: "task.hold", at, state: "sent", tries: 1 }, day = 86_400_000;
  const rows = [
    ["done, with the number of its commit", { status: 200, seq: 7 }, at, { state: "sent", seq: 7, after: null }],
    ["done, with a receipt", { status: 200, seq: "x", after: "ack" }, at, { state: "sent", seq: "x", after: "ack" }],
    ["held by the guard", { status: 202, held: 91 }, at, { state: "given" }],
    ["no answer", { status: 0 }, at, { state: "kept", next: at + 850 }],
    ["not there now", { status: 503, error: "away" }, at, { state: "kept", next: at + 850 }],
    ["too much, wait", { status: 429, error: "much", wait: 9000 }, at, { state: "kept", next: at + 9000 }],
    ["no answer for a day", { status: 0 }, at + day, { state: "unsure", error: "late" }],
    ["perhaps it happened", { status: 409, error: "maybe" }, at, { state: "unsure", error: "maybe" }],
    ["signed out", { status: 401, error: "auth", case: "expired" }, at, { state: "kept", next: undefined }],
    ["cut off", { status: 401, error: "auth", case: "revoked" }, at, { state: "cut" }],
    ...[[400, "usage"], [403, "right"], [404, "missing"], [409, "clash"], [413, "large"], [422, "content"], [507, "full"], [500, "broken"]].map(([status, error]) => [error, { status, error }, at, { state: "refused", error }])
  ];
  for (const [name, reply, now, want] of rows) { const next = follow(one, reply, now); for (const [key, value] of Object.entries(want)) assert.deepEqual(next[key], value, name + ": " + key); }
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 20].map(restAfter), [850, 1445, 2456, 4176, 7099, 12069, 15000, 15000]);
});

test("pages 3.7 a number, a vector and a receipt each say when the page has what an act did", () => {
  assert.equal(isCovered({ seq: 8 }, { seq: 7 }), false);
  assert.equal(isCovered({ seq: 8 }, { seq: 8 }), true);
  assert.equal(isCovered({ seq: null, after: { laptop: 5 } }, { seq: 99, seen: { laptop: 4 } }), false);
  assert.equal(isCovered({ seq: null, after: { laptop: 5 } }, { seq: 99, seen: { laptop: 5 } }), true);
  assert.equal(isCovered({ seq: "zz", after: "ack" }, { seq: "aa", applied: new Set() }), false);
  assert.equal(isCovered({ seq: "zz", after: "ack" }, { seq: "aa", applied: new Set(["ack"]) }), true);
});

test("S64 the page says that it is pausing until the change itself has come, and never earlier that it is paused", async () => {
  const one = await act("task.hold", { id: "T12" }, { ref: "task/T12", name: "Undo a deletion" });
  assert.equal(one.state, "sent");
  assert.equal(pending("task/T12").verb, "task.hold");
  assert.equal(shelf.size, 1);
  patch();
  await settle();
  assert.equal(pending("task/T12"), undefined);
  assert.equal(shelf.size, 0);
  assert.equal(sent[0].token, "token");
});

test("S64 an act whose answer is lost goes again under its key and happens once", async () => {
  line = "deaf";
  const one = await act("task.hold", { id: "T12" }, { ref: "task/T12" });
  assert.equal(one.state, "kept");
  line = "whole";
  await until(() => sent.length === 2);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].key, sent[1].key);
  assert.equal(done.size, 1);
  patch();
  await settle();
  assert.equal(waiting().length, 0);
});

test("S64 what was under way when the page closed goes on when it opens again, for the same person only", async () => {
  line = "cut";
  await act("task.hold", { id: "T12" }, { ref: "task/T12" });
  assert.equal(done.size, 0);
  line = "whole";
  await openAs("bob");
  await settle();
  assert.equal(waiting().length, 0, "what alice did is not bob's to see");
  assert.equal(done.size, 0, "nor to send");
  await openAs("alice");
  await settle();
  assert.deepEqual([...done.values()].map((d) => d.args), [{ id: "T12" }]);
  patch();
  await settle();
  assert.equal(shelf.size, 0);
});

test("S64 two acts on one thing go in the order in which they were pressed", async () => {
  line = "cut";
  await act("task.hold", { id: "T12" }, { ref: "task/T12" });
  line = "whole";
  const second = await act("task.free", { id: "T12" }, { ref: "task/T12" }), other = await act("task.hold", { id: "T13" }, { ref: "task/T13" });
  assert.deepEqual([second.error, other.error], ["order", "line"], "another thing waits for the line alone");
  await until(() => done.size === 3);
  const went = [...done.values()].map(({ verb, args }) => verb + " " + args.id);
  assert.deepEqual(went.filter((one) => one.endsWith("T12")), ["task.hold T12", "task.free T12"]);
  assert.equal(went.length, 3);
});

test("S61 what a person did can be taken back as an act of its own, until the time that the hub gives", async () => {
  await act("task.hold", { id: "T12", why: "wait" }, { ref: "task/T12", name: "Undo a deletion" });
  assert.deepEqual(acting.offer.act, { verb: "task.free", args: { id: "T12" }, more: { ref: "task/T12", name: "Undo a deletion" } });
  patch();
  await acting.takeBack();
  assert.deepEqual(sent.map((s) => s.verb), ["task.hold", "task.free"]);
  assert.notEqual(sent[0].key, sent[1].key);
});

test("S61 whoever was slower keeps his words: the refusal comes back, the draft stays", async () => {
  const draft = keep.draftAt("notice/12"), row = { ref: "notice/N12", changed: 5 };
  draft.text = "the small one";
  keep.write(draft);
  refuse = () => [409, { error: "clash", say: "bob settled N12 at 14:02", row: { id: "N12", rev: 3 } }];
  const one = await act("settle", { id: "N12", answer: "small" }, { on: row, draft });
  assert.equal(one.state, "refused");
  assert.equal(one.reply.row.rev, 3);
  assert.deepEqual(sent[0].on, row, "with a verb that wants it goes what the person saw");
  assert.equal(keep.draftAt("notice/12").text, "the small one");
  assert.equal(shelf.values().next().value.reply, undefined, "the words of the hub don't go to the disk");
});

test("S64 a draft goes with what was sent, and not with what was written since", async () => {
  const draft = keep.draftAt("reply/58");
  draft.text = "yes";
  keep.write(draft);
  await act("task.hold", { id: "T1" }, { draft });
  assert.equal(keep.draftAt("reply/58").text, "");
  const next = keep.draftAt("reply/59");
  next.text = "yes";
  keep.write(next);
  const under = act("task.hold", { id: "T1" }, { draft: next });
  next.text = "yes, but";
  keep.write(next);
  await under;
  assert.equal(keep.draftAt("reply/59").text, "yes, but");
});

test("S64 what another window wrote for the same place stays, and the person chooses", async () => {
  const draft = keep.draftAt("new");
  draft.text = "mine";
  disk.set("swarm draft " + state.mine + " new", JSON.stringify({ place: "new", text: "theirs", data: {}, at: Date.now() + 5, window: "another" }));
  keep.write(draft);
  await settle(350);
  assert.equal(draft.other.text, "theirs");
  assert.match([...disk.values()].join(), /theirs/);
  keep.decide(draft, true);
  assert.match([...disk.values()].join(), /mine/);
});

test("S64 a full disk is no loss as long as the page lives, and the page knows of it", async () => {
  isFull = true;
  line = "cut";
  const one = await act("task.hold", { id: "T12" }, { ref: "task/T12" });
  assert.equal(one.state, "kept");
  assert.equal(keep.isLasting(), false);
  assert.equal(waiting().length, 1);
});

test("a receipt that got lost is asked for, and the act isn't sent again", async () => {
  refuse = (_, one) => { done.set(one.key, {}); return [200, { seq: "opaque-b", after: "ack-b" }]; };
  const one = await act("task.hold", { id: "T12" }, { ref: "task/T12" });
  assert.equal(one.state, "sent");
  receipts = ["ack-b"];
  await new Promise((next) => setTimeout(next, 2100));
  await settle();
  assert.equal(waiting().length, 0);
  assert.equal(sent.length, 1);
});

test("a device that was cut off keeps nothing; a session that ran out keeps the words", async () => {
  const draft = keep.draftAt("new");
  draft.text = "a wish";
  keep.write(draft);
  await settle(350);
  refuse = () => [401, { error: "auth", case: "expired" }];
  assert.equal((await act("task.hold", { id: "T1" })).state, "kept");
  assert.equal(sent.length, 1);
  assert.match([...disk.values()].join(), /a wish/);
  refuse = () => [401, { error: "auth", case: "revoked" }];
  await act("task.hold", { id: "T2" });
  assert.deepEqual([...disk.keys()].filter((key) => key.startsWith("swarm")), []);
  assert.equal(shelf.size, 0);
  assert.equal(location.went, "/enter#revoked");
});
test("S64 a device that was cut off keeps nothing, whichever question hears of it first", async () => {
  const draft = keep.draftAt("new");
  draft.text = "a wish";
  keep.write(draft);
  await settle(350);
  sessionStorage.setItem("swarm visit", "ben");
  denied = "expired";
  await load();
  assert.equal(state.isOut, true);
  assert.match([...disk.values()].join(), /a wish/);
  denied = "revoked";
  await load();
  assert.equal(document.documentElement.hidden, true, "nothing stays on the screen until the door is there");
  hide(true);
  assert.deepEqual([...disk.keys(), ...Object.keys(sessionStorage)].filter((key) => key.startsWith("swarm")), [], "nor does the page that goes leave anything behind");
  assert.equal(location.went, "/enter#revoked", "where he had been doesn't stay in the address");
  hide(false);
  denied = undefined;
  await load();
  assert.equal(state.isOut, false);
});

test("S66 whoever is refused what stands on his screen sees nothing of the board until the hub says that he may", async () => {
  const seen = () => [location.reloaded, document.documentElement.hidden, state.ready], read = async (args, how) => { list = how; await ask("log", args, { fresh: true }).catch(() => {}); await settle(20); }, missing = [404, { error: "missing" }];
  const before = lines;
  await read({ zone: "docs" }, missing);
  assert.deepEqual([seen(), lines - before], [[false, false, true], 0], "a zone that he doesn't see only isn't there");
  await read({}, missing);
  assert.deepEqual([seen(), lines - before], [[false, false, true], 1], "the hub says at once that he may still see the board");
  await read({}, missing);
  assert.equal(lines - before, 1, "and is not asked again for each refusal");
  await read({}, [200, []]);
  isAway = true;
  await read({}, missing);
  await until(() => location.reloaded);
  isAway = false;
  list = [200, []];
  assert.deepEqual(seen(), [true, true, false], "a line that was cut tells nothing, so nothing stays on his screen");
});

test("M1.1 what a reader may no longer see leaves his screen at once: when his rights end or cover less, the page goes out of sight and begins anew", async () => {
  const begun = async (now) => { rights = now; await load(); return [location.reloaded, document.documentElement.hidden]; };
  const fresh = () => { location.reloaded = false; document.documentElement.hidden = false; };
  state.ready = false;
  assert.deepEqual(await begun({ "*": 0, core: 3, ui: 2 }), [false, false]);
  assert.deepEqual(await begun({ "*": 0, core: 3, ui: 3, docs: 1 }), [false, false], "more is no reason");
  assert.deepEqual(await begun({ "*": 0, core: 1, ui: 3, docs: 1 }), [true, true], "less in one zone");
  assert.equal(state.ready, false);
  fresh();
  assert.deepEqual(await begun({ "*": 0, core: 1, ui: 3 }), [false, false], "the new page knows only its own rights");
  assert.deepEqual(await begun({ "*": 0, core: 1 }), [true, true], "a zone that is gone");
  fresh();
  await begun({ "*": 0, core: 1 });
  isShut = true;
  await load();
  assert.deepEqual([location.reloaded, document.documentElement.hidden, state.ready], [true, true, false], "no right is left");
  fresh();
  await load();
  assert.deepEqual([location.reloaded, state.ready, state.isShut], [false, false, true], "the page that opens then says so, and asks again without turning round and round");
  isShut = false;
  rights = undefined;
  await load();
  assert.deepEqual([state.ready, state.isShut], [true, false]);
});

test("M1.1 the page of a thing that is gone, or no longer his, doesn't keep what it said before", async () => {
  thing = [200, { text: "a secret" }];
  use("one", "thing", { id: 1 });
  await settle(20);
  assert.equal(use("one", "thing", { id: 1 }).data.text, "a secret");
  thing = [404, { error: "missing", say: "nothing here" }];
  state.seq = ++seq;
  const view = use("one", "thing", { id: 1 }, { every: -1 });
  await settle(20);
  assert.deepEqual([view.data, view.error], [undefined, "nothing here"]);
  thing = undefined;
});

test("pages 3.3 a line without a beat is begun anew, one that was refused asks why, and an old one says nothing more", async () => {
  const { LIMITS } = await import("../web/limits.js"), { connect } = await import("../web/store.js");
  connect(); // what broke in the cases before neither lengthens the pauses of this one nor leaves it without a line
  await until(() => state.live);
  const given = LIMITS.silence, first = source, before = lines;
  LIMITS.silence = 60;
  first.heard.beat({ data: "{}" });
  await until(() => lines > before);
  assert.equal(lines, before + 1);
  assert.notEqual(source, first);
  const at = state.seq;
  first.onmessage({ data: JSON.stringify({ seq: at + 50, now: Date.now(), rows: {}, events: [] }) });
  assert.equal(state.seq, at, "the old line is over");
  LIMITS.silence = given;
  source.heard.beat({ data: "{}" });
  seq = at + 7;
  Object.assign(source, { readyState: 2 }).onerror();
  await until(() => state.seq === at + 7);
  assert.equal(state.seq, at + 7, "a whole picture");
  source.onmessage({ data: "{ torn" });
  assert.equal(state.live, false);
  seq = at + 9;
  await until(() => state.seq === at + 9 && state.live);
  assert.equal(state.live, true, "a batch that can't be read begins with a whole picture");
});

test("S64 what the hub keeps instead of doing it is told with its reason, and isn't sent again", async () => {
  const { press } = await import("../web/deeds.js"), { bar } = await import("../web/bar.js"), { wordsIn } = await import("./browser.mjs");
  const rows = [[202, { kept: 1, queued: 7 }, /Go on “Read a line”: Its machine can't be reached now\. The server keeps it as no\. 7 and/], [202, { kept: true }, /The server keeps it and passes it on/], [202, { held: true, id: 3, case: "G1" }, /A check has to let it through first \(G1\)/],
    [200, { id: 139, state: "held", readers: 0, guard: { action: "hold", say: "asks for a risky action" } }, /Go on “Read a line”: A check has to let it through first.* Look at it/]]; // so the hub answers to a message that it holds back
  for (const [status, reply, said] of rows) {
    refuse = () => [status, reply];
    await press("task.free", { id: "T12" }, { ref: "task/T12", name: "Read a line" });
    assert.match(wordsIn(bar()), said);
    assert.doesNotMatch(wordsIn(bar()), /risky/, "why it was held is for those who judge");
    assert.equal(waiting().length, 0);
  }
  assert.equal(sent.length, rows.length);
});

test("J8 a page that opens without a line says when there was the last one, and how much waits to be sent", async () => {
  const { cutOff } = await import("../web/bar.js"), at = new Date(Date.now()).setSeconds(0, 0);
  localStorage.setItem("swarm heard", at);
  Object.assign(state, { isCut: true });
  line = "cut";
  await act("task.free", { id: "T12" }, { ref: "task/T12" });
  cutOff();
  await settle();
  const said = cutOff().join("");
  assert.match(said, new RegExp("the last one was at " + new Date(at).toTimeString().slice(0, 5)));
  assert.match(said, /1 act waits/);
  Object.assign(state, { isCut: false });
});

test("S60 what happened while he was away is put away on every page of his, on whichever he has read it", () => {
  Object.assign(state, { away: { from: 1, to: 2 } });
  patch({ events: [{ seq: 1, kind: "task.done", ref: "task/T1", by: "ada" }] });
  assert.deepEqual(state.away, { from: 1, to: 2 });
  patch({ events: [{ seq: 2, kind: "away.seen", ref: "person/alice", by: "alice" }] });
  assert.equal(state.away, undefined);
});

test("A10 a page that stays open for days counts and shows what a fresh one would: an old message that changes is no new one", async () => {
  const all = new Map(), base = state.counts.messages ?? (state.counts.messages = 0), put = (row) => { all.set(row.id, row); patch({ rows: { ["message/" + row.id]: row } }); };
  let seed = 7;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 1; i <= 3000; i++) {
    const old = all.size && chance() < 0.4 ? all.get(1 + Math.floor(chance() * all.size)) : undefined;
    put(old ? { ...old, state: "done", v: i } : { id: all.size + 1, type: chance() < 0.2 ? "notice" : "note", text: "words", state: "open", v: i });
  }
  const latest = [...all.values()].sort((a, b) => b.id - a.id).slice(0, state.messages.length);
  assert.equal(state.messages.length, 60);
  assert.deepEqual(state.messages, latest);
  assert.equal(state.counts.messages - base, [...all.values()].filter(({ type }) => type !== "notice").length);
  // names of what is spoken of come and go; the last ones stay
  const { taskKnown, zoneAt } = await import("../web/store.js"), named = (n) => ({ ["task/core-" + n]: { id: "core-" + n, n, title: "Task " + n } });
  patch({ names: { "zone/core": { id: "core", title: "Kernel" } } });
  for (let n = 1; n <= 4000; n++) patch({ names: named(n) });
  assert.equal(taskKnown("core-4000").title, "Task 4000");
  assert.equal(taskKnown("core-1"), undefined);
  assert.equal(zoneAt("core").title, "Kernel");
});

test("A6 a question without any answer says at once that the line is cut, and the word for it comes by itself", async () => {
  const { bar, cutSince } = await import("../web/bar.js"), { wordsIn } = await import("./browser.mjs"), { onChange } = await import("../web/store.js"), { LIMITS } = await import("../web/limits.js"), { gap } = LIMITS;
  await until(() => state.live);
  LIMITS.gap = 1500;
  let drawn = 0;
  onChange(() => { drawn++; });
  line = "cut";
  isDead = true;
  const had = lines;
  await act("task.hold", { id: "T12" }, { ref: "task/T12", name: "Undo a deletion" });
  await until(() => lines > had);
  assert.equal(lines, had + 1, "the line is begun anew, and that shows whether there is one");
  assert.equal(cutSince(), undefined, "a line that comes back by itself isn't worth a word");
  const from = Date.now(), before = drawn;
  await until(() => drawn > before && cutSince() !== undefined);
  assert.ok(Date.now() - from < 3500, "nothing else had to happen: " + (Date.now() - from));
  assert.match(wordsIn(bar()), /Cut off\..*1 act waits/);
  LIMITS.gap = gap;
  isDead = false;
});

test("a button stands only where the reader's rights in that zone carry it; without a zone one that allows it is enough", async () => {
  const { leads, may } = acting;
  assert.deepEqual([may("task.hold", "core"), leads("core")], [true, true], "the owner may everything");
  rights = { "*": 0, core: 3, ui: 4 };
  await load();
  assert.deepEqual(["core", "ui", "docs", undefined].map((zone) => may("task.hold", zone)), [false, true, false, true]);
  assert.deepEqual(["core", "ui", undefined].map(leads), [false, true, true]);
  rights = { "*": 2 };
  await load();
  assert.deepEqual([may("task.hold", "core"), may("task.hold"), leads("ui")], [false, false, false]);
  rights = undefined;
  await load();
});
