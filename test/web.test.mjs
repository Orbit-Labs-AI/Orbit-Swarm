import "./home.mjs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { ground, nodes, phrases, scripts, speak, taught, WEB, wordsIn } from "./browser.mjs";
import { told } from "./told.mjs";
import { Program } from "../core/http.mjs";

const load = (name) => import("../web/" + name + ".js");
const { lineOf, place, tiesOf, WIDE } = await load("graph"), { partChoice, partsBy, within } = await load("parted"), { choice } = await load("choice"), { placeOf } = await load("tip"), { LOOKS, SIGNS, MODELS, sign } = await load("icons"), { signs } = await load("legend");
const { byDay, endless, opening, tabs, titled } = await load("parts"), words = await load("words"), { fits, state } = await load("store");
for (const { file } of scripts()) if (!["app.js", "early.js"].includes(file)) await import("../web/" + file);
beforeEach(() => speak("en"));

const lessons = taught(), chinese = new Map(lessons.flatMap((one) => one.words));
/** Names of keys and headers, and names that are the same in every language. */
const NAMES = new Set(["Linux", "Windows", "Home", "End", "PageDown", "PageUp", "Enter", "Escape", "Tab", "Space", "Content-Type", "X-Swarm-Token", "Retry-After", "Upload-Offset", "Upload-Length", "Backspace", "Ctrl+Enter", "Swarm", "Orbit Swarm", "Mac mini", "Sort", ...Object.values(MODELS).flatMap(({ name, maker, id }) => [name, maker, id]), ..."Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")]);
const gaps = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();

test("a message and its trace connect the two planets, even if the addressee closes during the flight", async () => {
  const { Air } = await load("air"), { SPOT, LINE } = await load("light"), { Flights } = await load("flights"), { Film } = await load("film"), { along, eyeOf, seenBy, wayIn } = await load("space"), air = new Air(), eye = eyeOf({ x: 100, y: 100, k: 1 }, { width: 200, height: 200, focal: 300 });
  const bodies = new Map([["ann", { at: [23, 72, 0], place: 0 }], ["ben", { at: [170, 163, 0], place: 1 }]]), people = new Map([...bodies].map(([name, body]) => [name, { x: body.at[0], y: body.at[1], at: body.at, place: body.place, body }]));
  const view = {
    cam: { k: 1 }, eye, colors: { isDark: false }, shown: () => 1, spots: [{}, {}], standing: (at, place) => { const [x, y] = seenBy(eye, ...at); return { x, y, at, place }; }, wayOf: (a, b) => wayIn(eye, [a.at, a.at, b.at, b.at]), film: { zones: ["a", "b"] }, beads: { indexOf: () => -1 },
    orbits: { people, of: (name) => bodies.get(name), place: (body) => body.at }, asked: [], talking: [], halted: [], chain: [], dim: 0, traces: [{ a: "ann", b: "ben", n: 1, age: 0 }],
  };
  view.flights = new Flights(new Film(told({ zones: ["a", "b"], sessions: [["ann", 0, "build", 0, 0, [0, 1]], ["ben", 1, "build", 0, 0, [0, 1]]], mail: [0, 1.8].map((second, i) => ({ second, id: i + 1, from: "ann", to: ["ben"] })) })));
  const paint = at => { view.at = at; view.flights.advance(at, 1, 0); air.gather(view, at, true); };
  const ways = kind => { const { data, length } = air.lines, found = []; for (let i = 0; i < length; i += 20) if (data[i + 16] === kind) found.push([0, 1].flatMap((u) => along({ ...eye, points: data.subarray(i, i + 12), broad: data[i + 19] }, u).slice(0, 2).map(Math.round))); return found; };
  paint(-1); paint(200);
  assert.deepEqual(ways(LINE.steady), [[23, 72, 170, 163]]);
  assert.deepEqual(ways(LINE.comet), [[23, 72, 170, 163]]);
  people.delete("ben");
  paint(1250);
  assert.deepEqual(ways(LINE.comet), [[23, 72, 170, 163]], "his planet stays, so the message still finds him");
  assert.deepEqual(Array.from({ length: air.spots.length / 8 }, (_, i) => Array.from(air.spots.data.slice(8 * i, 8 * i + 4))).filter(([x, y]) => x === 170 && y === 163).map(([, , , kind]) => kind), [SPOT.ring]);
  view.flights.advance(4000, 1, 1);
  air.gather(view, 4000, true);
  assert.equal(view.flights.busy, false);
  assert.equal(air.lines.length + air.spots.length, 0);
});

test("the indexed flight window crosses every simultaneous message and log once, without a cap or replaying the past after a seek", async () => {
  const { Film } = await load("film"), { Flights } = await load("flights"), n = 537, at = (i) => (10 + Math.floor((i + 1) / 500)) / 1000;
  const film = new Film(told({ from: 1_000_000, tasks: [["task", 1, 0, [0, 0]]], sessions: [["ann", 0, "build", 0, "task", [0, 0]], ["ben", 0, "build", 0, 0, [0, 0]]],
    mail: Array.from({ length: n }, (_, i) => ({ second: at(i), id: i + 1, from: "ann", to: ["ben"] })), log: Array.from({ length: n }, (_, i) => ({ second: at(i), kind: "task.done", ref: "task/task" })) }));
  for (const speed of [1, 10, 60, 600, 3000]) {
    const flights = new Flights(film);
    assert.equal(flights.mail.length, n);
    assert.equal(flights.log.length, n);
    flights.advance(film.from, speed, 0);
    let count = 0;
    for (const dt of [10, 11, 11, 12, 1000]) {
      flights.advance(film.from + dt, speed, 0);
      count += flights.mail.crossed + flights.log.crossed;
    }
    assert.equal(count, 2 * n);
    flights.advance(film.from + 10, speed, 1);
    assert.equal(flights.mail.crossed, 0);
    assert.equal(flights.mail.start, flights.mail.end);
    flights.advance(film.from + 11, speed, 1);
    assert.equal(flights.mail.crossed, n - 499);
    flights.advance(film.from + 12, 0, 1);
    assert.equal(flights.busy, false);
  }
});

test("a planet whose terminal a person has opened says so, also while a question of his is open, and says it no more when the person has gone", async () => {
  const { CODE, Orbits } = await load("orbits"), { Beads } = await load("beads"), { Film } = await load("film"), { Scene } = await load("scene"), { eyeOf } = await load("space");
  const film = new Film(told({ zones: ["here"], sessionStates: ["starting", "working", "visited"], tasks: [["a", 1, 0, [0, 2]]], sessions: [["ann", 0, "build", 0, "a", [0, 1, 5, 2, 9, 1]]] })), scene = new Scene(film), beads = new Beads(), orbits = new Orbits();
  const spot = { x: 80, y: 50, z: 0, grain: 13, edge: 30, lean: [1, 0, 0.5, 0.87], spin: 0 }, view = { scene, film, beads, orbits, asked: [{ from: "ann" }], cam: { k: 1 }, eye: eyeOf({ x: 100, y: 60, k: 1 }, { width: 200, height: 120, focal: 220 }), flow: 0, sway: 1, spots: [spot], sizes: new Float32Array(9).fill(4), shown: () => 1 };
  const at = (second, asked = [{ from: "ann" }]) => { scene.go(second); Object.assign(view, { at: film.from + 1000 * second, asked }); beads.sync(scene, 0, 0); orbits.sync(view); return orbits.people.get("ann").body.code; };
  assert.deepEqual([at(3, []), at(6), at(10), at(11, [])], [CODE.works, CODE.visit, CODE.waits, CODE.works]);
});

test("S68 whoever needs help or was told to stop is pointed to from the second in which it happens, and so is a task on hold", async () => {
  const { Orbits } = await load("orbits"), { Beads } = await load("beads"), { Film } = await load("film"), { Scene } = await load("scene"), { eyeOf } = await load("space"), { troubled } = await load("beyond"), working = 1, [closed, blocked, held, lost] = [3, 4, 5, 6];
  const film = new Film(told({ zones: ["here", "there"], sessionStates: ["starting", "working", "idle", "closed", "blocked", "held", "lost"], tasks: [["a", 1, 1, [0, 2]], ["b", 2, 1, [0, 2, 7, 5]]],
    sessions: [["stuck", 1, "build", 0, "a", [0, working, 5, blocked]], ["paused", 1, "build", 0, 0, [0, working, 6, held, 10, working]], ["gone", 1, "build", 0, 0, [0, working, 8, lost, 9, closed]]] })), scene = new Scene(film), beads = new Beads(), orbits = new Orbits();
  const spot = { x: 80, y: 50, z: 0, grain: 13, edge: 30, lean: [1, 0, 0.5, 0.87], spin: 0 }, view = { scene, film, beads, orbits, asked: [], cam: { k: 1 }, eye: eyeOf({ x: 100, y: 60, k: 1 }, { width: 200, height: 120, focal: 220 }), flow: 0, sway: 1, spots: [spot, spot], sizes: new Float32Array(9).fill(4), shown: () => 1 };
  const at = (second) => { scene.go(second); view.at = film.from + 1000 * second; beads.sync(scene, 0, 0); orbits.sync(view); return troubled(view).map(({ ref, isHeld }) => ref + (isHeld ? " on hold" : "")); };
  assert.deepEqual([4, 5, 6, 7, 8, 9, 10].map(at), [[], ["session/stuck"], ["session/stuck", "session/paused on hold"], ["session/stuck", "session/paused on hold", "task/b on hold"], ["session/stuck", "session/paused on hold", "task/b on hold", "session/gone"],
    ["session/stuck", "session/paused on hold", "task/b on hold"], ["session/stuck", "task/b on hold"]]);
});

test("whoever worked at a star stays with it, each on an orbit of his own that a second look finds again", async () => {
  const { Orbits, CODE } = await load("orbits"), { Beads } = await load("beads"), { Film } = await load("film"), { Scene } = await load("scene"), { eyeOf, seenBy } = await load("space");
  const film = new Film(told({ zones: ["work"], tasks: [["star", 1, 0, [0, 2, 15, 6]], ["next", 2, 0, [21, 2]]],
    sessions: [["test", 0, "test", 0, "star", [9, 1, 15, 3]], ["author", 0, "build", 0, "star", [1, 1, 12, 3]], ["helper", 0, "coord", 0, 0, [2, 1]]] }));
  const look = () => {
    const scene = new Scene(film), beads = new Beads(), orbits = new Orbits();
    const view = { scene, film, beads, orbits, asked: [], at: 0, cam: { k: 1 }, eye: eyeOf({ x: 100, y: 60, k: 1 }, { width: 200, height: 120, focal: 220 }, [12, -7]), flow: 0, sway: 1, spots: [{ x: 80, y: 50, z: -30, grain: 13, edge: 30, lean: [1, 0, 0.5, 0.87], spin: 0 }], sizes: new Float32Array(9).fill(4), shown: () => 1 };
    return { view, orbits, draw(at) { scene.go(at); beads.sync(scene, 0, 0); orbits.sync(view); }, names: () => orbits.around("star").map(one => one.name) };
  };
  const one = look(), { view, orbits, draw, names } = one;
  draw(6);
  assert.deepEqual(names(), ["author"]);
  assert.equal(orbits.of("author").code, CODE.works);
  draw(20);
  assert.deepEqual(names(), ["author", "test"]);
  const [author, tester] = orbits.around("star");
  assert.ok(author.far < tester.far, "who made it goes around it nearest");
  assert.equal(author.code, CODE.rest);
  assert.notDeepEqual([author.flat, author.node, author.turn], [tester.flat, tester.node, tester.turn]);
  const at = orbits.place(author, view);
  assert.equal(orbits.at(...seenBy(view.eye, ...at).slice(0, 2), view).name, "author");
  view.flow = 5;
  assert.notDeepEqual(at, orbits.place(author, view));
  assert.equal(orbits.people.get("helper").body.task, undefined, "who has no task goes around the zone");
  const other = look();
  other.draw(20);
  assert.deepEqual(other.orbits.place(other.orbits.around("star")[0], other.view), at, "the same swarm always looks the same");
  draw(2);
  assert.deepEqual(names(), ["author"]);
  film.take(told({ from: 21_000, zones: ["work"], tasks: [["next", 2, 0, [0, 2]]], sessions: [["test", 0, "test", 0, "next", [0, 1]]] }));
  draw(22);
  assert.equal(names().length, 2);
  assert.equal(orbits.around("next")[0].name, "test");
});

test("a past track lights its task and the task lights every session that worked on it", async () => {
  const { Film } = await load("film"), { yarnOf } = await load("yarn");
  const yarn = yarnOf(new Film(told({ zones: ["work"], tasks: [["one", 1, 0, [0, 2, 15, 6]]], sessions: [["author", 0, "build", 0, "one", [0, 1, 8, 3]], ["tester", 0, "test", 0, "one", [8, 1, 15, 3]]] })));
  const lit = yarn.light("session/author", 20);
  assert.equal(lit.task, "one");
  assert.deepEqual(lit.tracks.map(one => one.session.name), ["author"]);
  assert.deepEqual(yarn.light("task/one", 20).tracks.map(one => one.session.name), ["author", "tester"]);
  assert.equal(yarn.light("task/one", 4).tracks.length, 1);
  assert.equal(yarn.light("zone/work", 20), null);
});

test("a message knows who spoke and who heard it, as far as they are sessions; what nobody has read yet knows whom it is for", async () => {
  const { Film } = await load("film"), { yarnOf } = await load("yarn"), sessions = ["ann", "ben", "cleo"].map((name) => [name, 0, "build", 0, 0, [0, 1]]);
  const mail = [{ second: 1, id: 1, from: "ann", to: ["ben", "cleo"] }, { second: 2, id: 2, from: "user", to: ["ben"] }, { second: 3, id: 3, from: "ben", to: ["user"] }, { second: 4, id: 4, from: "hub", to: [] }];
  const film = new Film(told({ sessions, mail, audiences: [[4, ["@cleo"]]] }));
  assert.deepEqual([1, 2, 3, 4, 5].map((id) => film.partners(id)), [{ from: "ann", to: ["ben", "cleo"] }, { from: undefined, to: ["ben"] }, { from: "ben", to: [] }, { from: undefined, to: ["cleo"] }, { from: undefined, to: [] }]);
  assert.deepEqual([...yarnOf(film).light("message/1", 9, undefined, ["ann", "ben", "cleo"]).names], ["ann", "ben", "cleo"], "all of them light up together");
});

test("S6 the threads of a young board end at the present, with room left beside them, and its scale names the minutes", async (t) => {
  const { Ink } = await load("ink"), { hoursOf } = await load("shelf"), { along } = await load("course"), met = [], put = (x) => void met.push(x), made = document.createElement;
  const ctx = new Proxy({ canvas: {} }, { get: (own, name) => own[name] ?? (["moveTo", "lineTo"].includes(name) ? put : () => {}) });
  document.createElement = () => ({ getContext: () => ctx });
  t.after(() => { document.createElement = made; });
  const ink = new Ink(ctx), view = { now: 600, end: 60, rate: 1.8, reed: 1088, isNear: false, thick: 1, faint: 1, solid: 0, each: 1, slots: [{ y: 20, pitch: 6, room: 30, alpha: 1 }] };
  ink.size(1096, 120, 1);
  ink.paint({ ink: [0, 0, 0], soft: [0, 0, 0] });
  ink.put("open", new Float32Array([10, 1e9, 0, 0, 0, 0, 1, 0, 0]));
  ink.weave(view);
  assert.ok(met.length > 2);
  assert.ok(Math.abs(Math.min(...met) - along(view, 10)) < 0.01 && Math.abs(Math.max(...met) - along(view, 60)) < 0.01, "from where he came to now: " + Math.min(...met) + " to " + Math.max(...met));
  const from = new Date(2026, 11, 31, 14, 53, 20).getTime(), named = (width) => hoursOf(from, from + 600_000, width).map(({ at }) => new Date(at).getMinutes());
  assert.deepEqual(named(1100), [54, 55, 56, 57, 58, 59, 0, 1, 2, 3]);
  assert.deepEqual(named(340), [55, 0]);
});

test("the Overview fits complete messages first, leaving one short activity row and the spare room below it", async () => {
  const { rowRoom } = await load("overview");
  assert.deepEqual(rowRoom(302, [84, 168, 252, 336], [34, 68]), [252, 34]);
  assert.deepEqual(rowRoom(200, [84], [31, 62, 93, 124]), [84, 93]);
  assert.deepEqual(rowRoom(90, [84, 168], [32]), [84, 0]);
  assert.deepEqual(rowRoom(302, [], [32, 62]), [0, 62]);
});

test("a board that says what it is about has its name and that one line over the whole, only the name in a zone, and nothing where nobody has said it", async () => {
  const { purpose } = await import("../web/overview.js"), board = { boardTitle: "Harbour map", boardDescription: "We are charting two piers." };
  assert.deepEqual([wordsIn(purpose(board, true)), wordsIn(purpose(board, false))], ["Harbour map We are charting two piers.", "Harbour map"]);
  assert.deepEqual([purpose({}, true), purpose({ boardDescription: board.boardDescription }, false)], [null, null]);
});

test("what stays is the same element when its page comes back, with all that was drawn in it, and is brought up to date", async () => {
  const { h, render } = await load("dom"), main = ground(), drawn = [];
  const sky = (state) => h("section", { key: "sky", stays: true, class: state }, h("div", { key: "picture", memo: true, drawn: (node) => drawn.push(node) }));
  render(main, sky("live"));
  const [first] = main.childNodes;
  render(main, h("p", { key: "tasks" }, "tasks"));
  assert.deepEqual([main.words, first.parent], ["tasks", undefined]);
  render(main, [sky("past"), h("p", { key: "below" }, "below")]);
  assert.equal(main.childNodes[0], first);
  assert.deepEqual([first.attributes.class, drawn.length], ["past", 1]);
});

test("what goes wrong in one region of the page stays there, while it is thought up or while it is put on the page, until somebody asks again", async (t) => {
  const { h, render } = await load("dom"), { guarded } = await load("guarded"), main = ground(), logged = t.mock.method(console, "error", () => {});
  let isWell = false;
  const fails = () => { if (!isWell) throw new Error("planted"); return h("p", null, "well"); };
  const draw = () => render(main, [guarded("thought", fails), guarded("drawn", () => h("p", { key: "drawn", drawn: fails }, "half")), guarded("framed", fails, h("nav", { key: "nav" })), guarded("rows", () => [h("p", null, "one"), h("p", null, "two")]), h("p", { key: "last" }, "goes on")]);
  draw();
  const note = "This part can't be shown. Try again";
  assert.equal(main.words, [note, note, note, "one two goes on"].join(" "));
  assert.equal(main.childNodes.find((node) => node.key === "nav").words, note, "what has a place of its own keeps it");
  draw();
  assert.equal(logged.mock.callCount(), 3, "a region that failed rests");
  isWell = true;
  for (const button of [...main.childNodes].flatMap((node) => [node, ...(node.childNodes ?? [])]).flatMap((node) => node.childNodes ?? []).filter((node) => node.localName === "button")) button.onclick();
  draw();
  assert.equal(main.words, "well half well one two goes on");
  assert.throws(() => render(main, h("p", { drawn() { throw new Error("nobody guards this"); } })), /nobody guards/);
});

test("P15 what the record tells has its Chinese beside the sky and on the page of a thing, before anybody has opened the log", async () => {
  const { told } = await import("../modules/log/told.mjs"), sources = new Map(scripts().map(({ file, source }) => [file, source])), code = path.join(WEB, "../modules/trouble");
  /** What stands in the files that come together when FILES are asked for. */
  const taughtBy = (...files) => { const here = new Set(); for (const queue = ["app.js", ...files]; queue.length;) { const file = queue.pop(); if (here.has(file) || !sources.has(file)) continue; here.add(file); queue.push(...[...sources.get(file).matchAll(/^(?:import|export) (?:[^"\n]*? from )?"\.\/([\w-]+\.js)"/gm)].map((m) => m[1])); } return new Set(lessons.filter(({ file }) => here.has(file)).flatMap(({ words }) => words.map(([text]) => text))); };
  const troubles = fs.readdirSync(code).flatMap((name) => [...fs.readFileSync(path.join(code, name), "utf8").matchAll(/"((?:The|A|Work|Repair|Remedy|Closed|Upstream|Retry|\{who\}|“\{title\}”) [^"\\$]*\{title\}[^"\\$]*)"/g)].map((m) => m[1]));
  assert.ok(troubles.length > 10, "they are found in the code: " + troubles.length);
  for (const files of [["overview.js", "stage.js"], ["pages.js"]]) { const known = taughtBy(...files); assert.deepEqual([...Object.values(told).flat(), ...troubles].filter((text) => !known.has(text)), [], files.join()); }
});

test("whatever the page says has its Chinese", () => {
  const missing = lessons.filter(({ file, source }) => file !== "early.js" || !/[\u4e00-\u9fff]/.test(source)).flatMap(({ file, source }) => [...phrases(source)].filter((text) => !chinese.has(text) && !NAMES.has(text) && !/^Arrow/.test(text) && !/^\s| $/.test(text)).map((text) => file + ": " + text));
  assert.deepEqual(missing, []);
});

test("A7 a part of the page that comes later brings the Chinese of all that it says, and the frame waits for none", () => {
  const program = new Program(WEB), own = new Map(lessons.map((one) => ["/" + one.file, one])), learnt = (names) => new Set(names.flatMap((name) => own.get(name)?.words.map(([text]) => text) ?? []));
  const frame = learnt(program.scripts), lacks = (names, known) => names.filter((name) => own.has(name)).flatMap((name) => [...phrases(own.get(name).source)].filter((text) => chinese.has(text) && !known.has(text)).map((text) => name + ": " + text));
  assert.ok(Object.keys(program.parts).length > 8 && program.parts.overview.length > 30, "the parts are found in the scripts: " + Object.keys(program.parts));
  assert.deepEqual([...new Set([...lacks(program.scripts, frame), ...Object.values(program.parts).flatMap((names) => lacks(names, frame.union(learnt(names))))])], []);
  // and so it is with its signs: whoever draws one that is named in the script has it explained with it
  const source = (name) => own.get(name)?.source ?? "", told = (names) => new Set(names.flatMap((name) => [...source(name).matchAll(/explain\(\{([\s\S]*?)\n?\}\);/g)].flatMap(([, body]) => [...body.matchAll(/"([a-z]+\/[\w-]+)": \{/g)].map(([, sign]) => sign)))), drawn = (name) => [...source(name).matchAll(/(?:signed\(|"data-sign": )"((?:line|bar|field|light|mark)\/[\w-]*\w)"/g)].map(([, sign]) => sign);
  assert.ok(told(program.scripts).size > 1 && program.parts.tasks.concat(program.scripts).some((name) => drawn(name).includes("bar/progress")), "they are found");
  assert.deepEqual([...new Set(Object.values(program.parts).flatMap((names) => { const known = told([...program.scripts, ...names]); return names.flatMap((name) => drawn(name).filter((sign) => !known.has(sign)).map((sign) => name + ": " + sign)); }))], []);
});

test("a text has one Chinese for the whole page, with the same places for its values", () => {
  const known = new Map(), wrong = [];
  for (const { file, words } of lessons) for (const [text, zh] of words) {
    if ((known.get(text) ?? zh) !== zh) wrong.push(`${file}: ${text} is ${zh} here and ${known.get(text)} elsewhere`);
    if (gaps(text) !== gaps(zh) && !text.startsWith("# ")) wrong.push(`${file}: ${text} and ${zh} name different values`);
    known.set(text, zh);
  }
  assert.deepEqual(wrong, []);
});

test("every button that does something has a picture of its own", async () => {
  const { icon } = await load("icons"), { DEEDS } = await load("deeds"), isDrawn = (name) => { try { return icon(name).children.length > 0; } catch { return false; } };
  for (const { file } of scripts()) if (!/^(?:app|early|sw|xterm)\.js$/.test(file)) await load(file.slice(0, -3));
  assert.ok(Object.keys(DEEDS).length > 30);
  assert.deepEqual(Object.entries(DEEDS).filter(([, { sign }]) => sign && !isDrawn(sign)).map(([verb, { sign }]) => verb + ": " + sign), []);
  assert.deepEqual(scripts().flatMap(({ file, source }) => [...source.matchAll(/\b(?:icon|deed)\("([a-z-]+)"/g)].filter((m) => !isDrawn(m[1])).map((m) => file + ": " + m[1])), []);
});

test("every sign of the page says what it means, and what is drawn is in the key", () => {
  assert.equal(new Set(Object.values(LOOKS).map((look) => JSON.stringify(look))).size, Object.keys(LOOKS).length, "each look is a shape of its own");
  for (const [state, { look, name, says }] of Object.entries(SIGNS)) {
    assert.ok(LOOKS[look], `${state} has a look`);
    assert.ok(chinese.has(name) && chinese.has(says), `${state}: ${name}, ${says}`);
    speak("zh");
    assert.match(sign(state).props.tip, /^\p{Script=Han}+：.*\p{Script=Han}/u);
    speak("en");
  }
  for (const [id, { name, says }] of signs) if (!id.startsWith("model/")) assert.ok(chinese.has(name) && (!says || chinese.has(says)), id);
  const drawn = scripts().flatMap(({ file, source }) => [...source.matchAll(/"([a-z]+\/[a-z]+)"/g)].filter((m) => /data-sign[^\n]*$/.test(source.slice(source.lastIndexOf("\n", m.index), m.index))).map((m) => [file, m[1]]));
  assert.ok(drawn.length > 3);
  for (const [file, id] of drawn) assert.ok(signs.has(id), `${file} draws ${id}, and the key doesn't explain it`);
});

test("W12 the one file of others stands here as version 6.0.0 gave it out, with its licence", () => {
  const digest = (name) => createHash("sha256").update(fs.readFileSync(path.join(WEB, name))).digest("hex");
  assert.equal(digest("xterm.js"), "b336ec65a086c056d4804b3d4c2347da5663d3f23c3f25be866467bd8857ad59");
  assert.equal(digest("xterm.css"), "854a7c0fb70e8b1a083c16797ab827299fb18744f5ad34f227b48337e33293c6");
  assert.match(fs.readFileSync(path.join(WEB, "xterm.LICENSE"), "utf8"), /The xterm\.js authors[^]*Permission is hereby granted/);
});

test("no rule stands for something that the page never draws", () => {
  const all = scripts().map(({ source }) => source).join("\n") + fs.readFileSync(path.join(WEB, "index.html"), "utf8"), idle = [], isSaid = (name) => new RegExp("(?<![\\w-])" + name + "(?![\\w-])").test(all);
  const starts = new Set([...all.matchAll(/([a-z]+-)(?:["']\s*\+|\$\{)/g)].map((m) => m[1])), isPutTogether = (name) => [...starts].some((head) => name.startsWith(head) && isSaid(name.slice(head.length)));
  for (const file of fs.readdirSync(WEB).filter((name) => name.endsWith(".css") && name !== "xterm.css")) {
    const heads = fs.readFileSync(path.join(WEB, file), "utf8").replace(/\/\*[^]*?\*\//g, "").replace(/\{[^{}]*\}/g, "{}");
    for (const name of new Set([...heads.matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]))) if (!isSaid(name) && !isPutTogether(name)) idle.push(file + ": ." + name);
  }
  assert.deepEqual(idle, []);
});

/** The same numbers every time, so that a fault can be found again. */
function chance(seed) { return () => (seed = (seed * 16807) % 2147483647) / 2147483647; }
/** Some points of a line, wherever it bends. */
function* pointsOf(d) {
  let x = 0, y = 0;
  for (const [, kind, rest] of d.matchAll(/([MCH])([^MCH]*)/g)) {
    const n = rest.trim().split(/[ ,]+/).map(Number);
    if (kind === "M") [x, y] = n;
    else if (kind === "H") { for (let e = 0; e <= 1; e += 0.1) yield [x + (n[0] - x) * e, y]; x = n[0]; }
    else { for (let e = 0; e <= 1; e += 0.05) { const f = 1 - e, at = (a, b, c, z) => f ** 3 * a + 3 * f * f * e * b + 3 * f * e * e * c + e ** 3 * z; yield [at(x, n[0], n[2], n[4]), at(y, n[1], n[3], n[5])]; } [x, y] = n.slice(4); }
  }
}
const TALL = 48, byZone = (tasks) => [...Map.groupBy(tasks, (t) => t.zone)].map(([id, own]) => ({ id, tasks: own }));
test("in the graph no line runs behind a task and no task lies on another, whatever waits for whatever", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const rnd = chance(seed * 7919), many = 2 + Math.floor(rnd() * 70), dense = rnd() * 0.3;
    const tasks = Array.from({ length: many }, (_, n) => ({ id: "t" + n, n, zone: "z" + Math.floor(rnd() * 5), state: "waiting", size: "SML"[n % 3], needs: Array.from({ length: n }, (_, i) => "t" + i).filter(() => rnd() < dense).slice(-4) }));
    const ties = tiesOf(tasks), plan = place(ties, byZone(ties.tied), { head: 28, tallOf: () => TALL }), boxes = ties.tied.map((t) => ({ id: t.id, ...plan.spots.get(t.id) }));
    for (const a of boxes) for (const b of boxes) assert.ok(a === b || Math.abs(a.x - b.x) >= WIDE || Math.abs(a.y - b.y) >= TALL, `seed ${seed}: ${a.id} lies on ${b.id}`);
    for (const route of plan.routes) for (const [x, y] of pointsOf(lineOf(route))) for (const box of boxes) if (box.id !== route.from && box.id !== route.to) assert.ok(x <= box.x || x >= box.x + WIDE || y <= box.y || y >= box.y + TALL, `seed ${seed}: ${route.from} to ${route.to} runs behind ${box.id}`);
  }
});
test("a circle in the plan is drawn and does not hang the page", () => {
  const tasks = [{ id: "a", n: 1, zone: "z", state: "waiting", needs: ["b"] }, { id: "b", n: 2, zone: "z", state: "waiting", needs: ["a"] }], plan = place(tiesOf(tasks), byZone(tasks));
  assert.equal(plan.spots.size, 2);
});

test("parts of a list are counted within the Mac and the zone that the page shows, and keep their places when the numbers move", () => {
  const rows = [["here", "a", "build", 2], ["here", "b", "fix", 9], ["mini", "a", "fix", 3]].map(([machine, zone, kind, n]) => ({ machine, zone, kind, n }));
  assert.deepEqual(partsBy(rows, "kind"), [{ value: "fix", n: 12 }, { value: "build", n: 2 }]);
  location.search = "?zone=a";
  assert.deepEqual(partsBy(within(rows), "kind"), [{ value: "fix", n: 3 }, { value: "build", n: 2 }]);
  location.search = "";
  const options = (list) => nodes(partChoice("Kind", list, "kind", "", () => {}, (kind) => kind)).filter((one) => one.props?.role === "option"), names = (list) => options(list).map((one) => wordsIn(one));
  assert.deepEqual(names(rows), ["Everything 14", "fix 12", "build 2"]);
  assert.deepEqual(options(rows).map((one) => one.props.style), [null, "--share: 1.000", "--share: 0.167"], "how much of the largest one each is");
  assert.deepEqual(names([{ kind: "build", n: 40 }, { kind: "fix", n: 1 }, { kind: "docs", n: 7 }]), ["Everything 48", "fix 1", "build 40", "docs 7"]);
  assert.equal(partChoice("One", [{ kind: "build", n: 4 }], "kind", "", () => {}, (kind) => kind), null, "a single part is no choice");
});

test("a choice says what is chosen, is lit when it hides something, and shows a count", () => {
  const button = (chosen) => nodes(choice("Model", { "": "All models", opus: { name: "Opus 5.6", note: 3 } }, chosen, () => {})).find((one) => one.props?.["aria-haspopup"]);
  assert.equal(button("").props.class, "button select");
  assert.equal(button("opus").props.class, "button select on");
  assert.equal(wordsIn(button("opus")), "Model Opus 5.6 3");
  assert.equal(button("opus").props["aria-label"], "Model: Opus 5.6");
});
test("the choice of a cluster names requests, modules and kinds of work, each with how far it is; a zone counts what lies below it, and that stands indented right after it", async () => {
  const { clusterChoice, zoneChoice } = await load("parted"), options = (tree) => nodes(tree).filter((n) => n.props?.role === "option").map(wordsIn);
  Object.assign(state, { counts: {}, range: {} });
  globalThis.fetch = async () => Response.json([]);
  const row = (id, type, title, tasks) => ({ id, n: 1, type, title, progress: { done: 0, all: 0, tasks } });
  const list = [row("part", "build", "Bind pages", { done: 1, doing: 2 }), row("ask", "request", "Make a book", { done: 4, waiting: 3 })];
  assert.deepEqual(options(clusterChoice("ask", { list })), ["All clusters", "Make a book 4 of 7", "Bind pages 1 of 3"]);
  assert.equal(clusterChoice("", { list: [] }), null, "nothing to choose from");
  const zones = [{ zone: "docs", n: 4 }, { zone: "ui.page.form", n: 1 }, { zone: "ui", n: 2 }, { zone: "ui.page", n: 2 }], went = [], lines = nodes(zoneChoice(zones, "", (zone) => went.push(zone))).filter((n) => n.props?.role === "option");
  assert.deepEqual(options(zoneChoice(zones)), ["All zones 9", "ui 5", "ui.page 3", "ui.page.form 1", "docs 4"]);
  assert.deepEqual(lines.map((one) => one.children[1].props.style?.at(-1) ?? "0"), ["0", "0", "1", "2", "0"]);
  document.getElementById = () => ({ hidePopover() {} });
  for (const one of lines) one.props.onclick();
  assert.deepEqual(went, ["", "ui", "ui.page", "ui.page.form", "docs"], "a page that goes there itself is told where, and isn't cut");
});

test("a line of views tells which one is chosen and ends with the key", () => {
  const [, line] = opening("Tasks", [], { views: ["View", { a: { name: "Graph", note: "3" }, b: "List" }, "b", () => {}] });
  assert.deepEqual(nodes(line).filter((one) => one.props?.["aria-selected"]).map((one) => [wordsIn(one), one.props["aria-selected"], one.props.tabindex]), [["Graph 3", "false", -1], ["List", "true", 0]]);
  assert.match(wordsIn(line), /What the signs mean/);
});

test("P31 every place begins with two lines: what cuts it down stands beside its name, and where it has no room there, as on a phone, one button holds all of it", () => {
  const cut = (label) => choice(label, { "": "All", a: "One" }, "", () => {}), wide = globalThis.innerWidth, how = choice("Group by", { a: "By zone" }, "a", () => {});
  const at = (width) => { globalThis.innerWidth = width; const [name, below] = opening("Tasks", ["12 of 40", null, "two wait"], { cuts: [cut("Kind"), null, cut("Zones")], views: ["State", { a: "Open", b: "All" }, "a", () => {}], how }); return [name, below].map((line) => ({ facts: line.children.filter((one) => one.tag === "p").map(wordsIn), cuts: nodes(line).filter((one) => one.props?.class === "choice").map((one) => one.children[0].props["aria-label"]), isOne: nodes(line).some((one) => one.props?.popovertarget === "cuts") })); };
  try {
    assert.deepEqual(at(1440), [{ facts: ["12 of 40 two wait"], cuts: ["Kind: All", "Zones: All"], isOne: false }, { facts: [], cuts: ["Group by: By zone"], isOne: false }]);
    assert.deepEqual(at(390), [{ facts: ["12 of 40 two wait"], cuts: ["Group by: By zone", "Kind: All", "Zones: All"], isOne: true }, { facts: [], cuts: [], isOne: false }]);
    const times = { cuts: [tabs("Time range", { h: "1 h", all: "All" }, "all", () => {}), cut("Kind")] }, isInside = () => { const [head] = opening("Statistics", [], times), one = nodes(head), menu = one.find((node) => node.props?.id === "cuts"); return [one, nodes(menu ? [menu] : [])].map((all) => all.some((node) => node.props?.["aria-label"] === "Time range")); };
    assert.deepEqual(isInside(), [true, true], "on a phone the time goes behind the same button");
    globalThis.innerWidth = 1440;
    assert.deepEqual(isInside(), [true, false]);
  } finally { globalThis.innerWidth = wide; }
});

test("a tooltip never lies over what it explains nor leaves the window", () => {
  const rnd = chance(11), own = { width: 240, height: 34 }, window = { width: 390, height: 700 };
  for (let i = 0; i < 400; i++) {
    const left = rnd() * 380, top = rnd() * 690, at = { left, top, right: Math.min(390, left + 4 + rnd() * 300), bottom: Math.min(700, top + 8 + rnd() * 60) }, found = placeOf(at, own, i % 2 ? {} : { x: left + 2, y: top + 2 }, window);
    assert.ok(found.left >= 8 && found.left + own.width <= 382 && found.top >= 8 && found.top + own.height <= 692, JSON.stringify([at, found]));
    assert.ok(found.top + own.height <= at.top || found.top >= at.bottom || at.bottom > 640 && at.top < 60, JSON.stringify([at, found]));
  }
});

test("times and numbers read like speech in both languages", () => {
  const now = new Date(2026, 11, 31, 1, 0).getTime(), HOUR = 3_600_000;
  assert.deepEqual([words.span(300), words.span(4200), words.span(90 * 60_000), words.about(181), words.about(4600), words.about(0)], ["300 ms", "4.2 s", "1.5 h", "181", "4.6K", ""]);
  assert.deepEqual([now, now - 2 * HOUR, now - 50 * HOUR].map((at) => words.dayName(at, now)), ["Today", "Yesterday", "28 Dec"]);
  speak("zh");
  assert.deepEqual([now, now - 2 * HOUR, now - 50 * HOUR].map((at) => words.dayName(at, now)), ["今天", "昨天", "12月28日"]);
  assert.deepEqual([words.ago(now - 90_000, now), words.some(3, "task"), words.TASK.verify], ["2分钟前", "3个任务", "测试中"]);
});
test("every row is called by its Chinese name in Chinese, and never by a path or a number for agents", () => {
  const row = { title: "Read /Users/me/plan.md at 1a2b3c4d5e", zh: "阅读计划" };
  assert.equal(titled(row), "Read plan");
  assert.equal(titled({ title: "Test of Read a PDF" }), "Test of Read a PDF");
  speak("zh");
  assert.equal(titled(row), "阅读计划");
  assert.equal(titled({ title: "Test of Read a PDF" }), "测试：Read a PDF");
  assert.equal(titled(null, "x"), "x");
});
test("a day stands once above what belongs to it, and not at all when everything is of today", () => {
  const day = 86_400_000, at = Date.now(), drawn = (times) => byDay((one) => one)(times.map(String), times).map((one) => (typeof one === "string" ? "row" : wordsIn(one)));
  assert.deepEqual(drawn([at, at]), ["row", "row"]);
  assert.deepEqual(drawn([at, at - day, at - day]), ["Today", "row", "Yesterday", "row", "row"]);
});

test("P6 a list turns its pages down to the last row, and says so where the next part doesn't come", async () => {
  Object.assign(state, { seq: 1, ready: true, range: {} });
  const all = Array.from({ length: 150 }, (_, i) => ({ id: 150 - i, text: "n" + (150 - i) })), asked = [];
  let isDown = false;
  globalThis.fetch = async (address) => { const before = Number(new URL(address, "http://hub").searchParams.get("before")) || Infinity; asked.push(before); return isDown && before < Infinity ? Response.json({ say: "the line is cut" }, { status: 500 }) : Response.json(all.filter(({ id }) => id < before).slice(0, 60)); };
  const draw = () => endless("long list", "log", {}, { row: (r) => ({ tag: "p", props: { key: r.id }, children: [r.text] }), cursor: (r) => r.id }), rest = () => new Promise((done) => setTimeout(done, 5)), rows = () => nodes(draw()).filter((one) => one.tag === "p" && one.props.key).length;
  const bottom = { getBoundingClientRect: () => ({ top: 0 }) }, down = async () => { const end = nodes(draw()).find((one) => one.props?.class === "more-below"); if (!end) return false; end.props.drawn(bottom); end.props.drawn(bottom); await rest(); return true; };
  globalThis.IntersectionObserver ??= class { observe() {} };
  draw(); await rest();
  assert.equal(rows(), 60);
  isDown = true;
  await down();
  assert.match(wordsIn(draw()), /This did not come: the line is cut.*Try again/);
  isDown = false;
  nodes(draw()).find((one) => one.tag === "button" && /Try again/.test(wordsIn(one))).props.onclick();
  await rest();
  assert.equal(rows(), 120);
  await down();
  assert.deepEqual([rows(), await down()], [150, false], "after the last row nothing is asked for any more");
});

test("what comes into a list joins at the top, what changed changes in its place, and nothing is lost when one was away for long", async () => {
  Object.assign(state, { seq: 1, ready: true, range: {} });
  let answer = [];
  globalThis.fetch = async () => Response.json(answer);
  const draw = () => endless("test list", "log", {}, { row: (r) => ({ tag: "p", props: { key: r.id }, children: [r.text] }), cursor: (r) => r.id });
  const come = async (rows) => { answer = rows; state.seq++; draw(); await new Promise((done) => setTimeout(done, 5)); return nodes(draw()).filter((one) => one.tag === "p" && one.props.key).map((one) => wordsIn(one) + (/arrived/.test(one.props.class ?? "") ? "*" : "")); };
  const now = Date.now;
  let shift = 0;
  Date.now = () => now() + (shift += 5000);
  try {
    assert.deepEqual(await come([{ id: 2, text: "b" }, { id: 1, text: "a" }]), ["b", "a"]);
    assert.deepEqual(await come([{ id: 3, text: "c" }, { id: 2, text: "B" }, { id: 1, text: "a" }]), ["c*", "B", "a"]);
    assert.deepEqual(await come(Array.from({ length: 60 }, (_, i) => ({ id: 90 - i, text: "n" + (90 - i) }))).then((rows) => [rows.length, rows[0], rows.at(-1)]), [60, "n90*", "n31*"]);
    // P6 what is gone goes, as far down as the new part reaches; the rows below it stay
    assert.deepEqual(await come(Array.from({ length: 60 }, (_, i) => ({ id: 90 - i, text: "n" + (90 - i) })).filter(({ id }) => id !== 80).concat({ id: 30, text: "n30" })).then((rows) => [rows.length, rows.includes("n80"), rows.at(-1)]), [60, false, "n30"]);
    assert.deepEqual(await come([]), []);
  } finally { Date.now = now; }
});

test("P10 live machine filter excludes unclaimed tasks while matching claimed tasks and sessions", () => {
  const prevSearch = location.search, prevZone = state.zone;
  try {
    location.search = "?machine=main";
    state.zone = undefined;
    assert.equal(fits({ zone: "core", machine: "main", owner: undefined }, "task"), false);
    assert.equal(fits({ zone: "core", machine: "main", owner: "wmain" }, "task"), true);
    assert.equal(fits({ zone: "core", machine: "spare", owner: "wspare" }, "task"), false);
    assert.equal(fits({ zone: "core", machine: "main" }, "session"), true);
    assert.equal(fits({ zone: "core", machine: "main" }, "message"), true);
  } finally {
    location.search = prevSearch;
    state.zone = prevZone;
  }
});
