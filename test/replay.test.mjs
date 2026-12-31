import fs from "node:fs";
import path from "node:path";
import { kernel, person, root } from "./kernel.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { closeFar } from "../core/far.mjs";
import { local, through } from "../core/rights.mjs";
import { argumentsOf } from "../core/usage.mjs";
import { board } from "../modules/board.mjs";
import { replay, words } from "../modules/board/replay.mjs";
import { Film, Playhead } from "../web/film.js";
import { Flights } from "../web/flights.js";
import { Reel } from "../web/reel.js";
import { Scene } from "../web/scene.js";
import { told } from "./told.mjs";

const owner = { owner: true }, whole = (hub, most, args = {}) => replay(hub, args, owner, { rows: most ?? 1e9, tasks: 6000, sessions: 8000 });
let seed = 7;
const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647, one = (list) => list[Math.floor(chance() * list.length)];
/** Everything that a film holds, in words, so that two of them can be compared whose numbers differ. */
function content(film) {
  const seat = (n) => film.seats[n], byId = (a, b) => (a[0] < b[0] ? -1 : 1), lights = [];
  for (let i = 0; i < film.lights.length; i += 5) lights.push([film.time(film.lights[i]), film.lights[i + 1], film.style(film.lights[i + 2]).kind, seat(film.lights[i + 3]), seat(film.lights[i + 4])]);
  return {
    lights, tasks: [...film.tasks.values()].map(({ id, zone, track, needs, crew }) => [id, film.zones[zone], track.join(), [...needs].sort().join(), crew.map(({ session }) => session.name).sort().join()]).sort(byId),
    sessions: [...film.sessions.values()].map(({ name, zone, role, track, task }) => [name, film.zones[zone], role, track.join(), task]).sort(byId),
    messages: Array.from({ length: film.said }, (_, n) => film.message(n)).map(({ at, id, kind, sender, addresses }) => [at, id, kind, sender, addresses.map(a => a.replace(/^@/, "")).join()]),
    log: Array.from({ length: film.logged }, (_, n) => film.event(n)).map(({ at, kind, ref, level }) => [at, kind, ref, level]),
    steps: film.steps.map(({ second, task, session, state }) => [second, task?.id ?? session.name, state]), waits: film.asked(1e9).map(({ id, from }) => [id, from])
  };
}

test("one ordered record keeps simultaneous events, addresses and subsecond flights, and a light for each receipt", t => {
  const hub = kernel(t), from = hub.now();
  hub.now = () => from + 910;
  const people = ["ann", "ben", "cam"];
  for (const name of people) person(hub, name, { since: from });
  hub.tx(() => {
    for (const name of people) hub.emit("session.working", { ref: "session/" + name, zone: "core", at: from + 10 });
    hub.emit("run.failed", { at: from + 124, ref: "run/1", text: "private log" });
    hub.emit("trouble.solved", { at: from + 124 });
    for (const [at, sender, to] of [[126, "ann", ["ben", "cam"]], [123, "house", ["ann"]], [910, "ann", ["ben"]]]) {
      const id = hub.tables.message.add({ at: from + at, zone: "core", sender, to, kind: "note", text: "private message", held: 1 });
      for (const reader of to) hub.tables.receipt.add({ message: id, reader, sent: from + at });
    }
  });
  hub.store.run("UPDATE event SET held = 1 WHERE kind = 'run.failed'");
  const film = new Film(replay(hub, {}, owner)), entries = film.timeline(), first = entries.at(0) - 10;
  assert.equal(first, from, "the record begins with the first that happened");
  assert.equal(film.message(0).at, from + 123);
  assert.deepEqual(Array.from({ length: entries.length }, (_, i) => entries.row(i).at - from), [10, 10, 10, 123, 124, 124, 126, 910]);
  assert.equal(entries.count(from + 124), 6);
  assert.deepEqual([entries.row(4).kind, entries.row(5).kind], ["run.failed", "trouble.solved"]);
  assert.equal(film.message(0).sender, "house");
  assert.deepEqual(film.message(1).addresses, ["ben", "cam"]);
  assert.deepEqual(content(film).lights.map(([, , , , to]) => to), ["session/ann", "session/ben", "session/cam", "session/ben"]);
  for (const [part, at, says] of [["event", 124, "private log"], ["message", 126, "private message"]]) {
    const say = (view, zone) => words(hub, { part, zone, since: from + at, until: from + at + 1 }, view).map(([text]) => text);
    assert.equal(say(owner)[0], says);
    assert.equal(say({ owner: false })[0], null);
    assert.deepEqual(say(owner, "elsewhere"), []);
  }
  assert.throws(() => words(hub, { part: "message", since: "soon", until: 9 }, owner), /time in milliseconds/);
});

test("who was there before a chapter began is in its record, in the state that the board knows, also in a cut to a zone and what lies in it", t => {
  const hub = kernel(t), from = hub.now();
  const since = from - 9000;
  person(hub, "lead-1", { role: "lead", zone: null, since });
  person(hub, "ann", { since });
  person(hub, "eve", { zone: "core.ui", since });
  for (const [i, zone] of ["core", "core.ui", "work"].entries()) hub.tables.task.add({ id: "t" + i, number: i + 1, zone, kind: "build", state: "ready", created: from - 9000, changed: from - 9000 });
  hub.cut("before", ["", "core", "core.ui", "work"], { "": hub.seq });
  hub.emit("note", { at: from + 5, zone: "core" });
  const film = new Film(replay(hub, {}, owner)), cut = new Film(replay(hub, { zone: "core" }, owner)), inOther = new Film(replay(hub, { zone: "work" }, owner));
  assert.deepEqual([...film.sessions.keys()].sort(), ["ann", "eve", "lead-1"]);
  assert.deepEqual(film.sessions.get("ann").track, [-1, film.sessionStates.indexOf(hub.tables.session.get("ann").state)]);
  assert.deepEqual([...cut.tasks.keys()].sort(), ["t0", "t1"], "a task in a zone within the zone belongs to it");
  assert.deepEqual([...cut.sessions.keys()].sort(), ["ann", "eve"]);
  assert.deepEqual([[...inOther.tasks.keys()], inOther.sessions.has("ann")], [["t2"], false]);
});

/** A swarm in which much happens: tasks, sessions that come and go and take one task after the other, messages to one or to many, some of whom get them later. NEXT lets something happen and says since when. */
function swarm(t) {
  const hub = kernel(t), from = hub.now(), zones = ["core", "core.ui", "work"], tasks = [], people = [];
  let at = from, n = 0;
  hub.now = () => at;
  const say = () => {
    const sender = one(people), to = people.filter((name) => name !== sender && chance() < 0.3).slice(0, 6), late = chance() < 0.2 ? to.pop() : undefined, re = chance() < 0.4 ? hub.store.value("SELECT max(id) FROM message WHERE kind = 'question'") : undefined;
    const id = hub.tables.message.add({ at, zone: one(zones), sender, to, kind: re ? "answer" : one(["note", "question"]), re, text: "m" });
    for (const reader of new Set([...to, ...(chance() < 0.1 ? [sender] : [])])) hub.tables.receipt.add({ message: id, reader, sent: at });
    hub.emit("message.sent", { ref: "message/" + id });
    if (late) later.push([id, late]);
  }, later = [];
  const acts = [
    () => { const id = "t" + tasks.length, zone = one(zones); hub.tables.task.add({ id, number: (hub.store.value("SELECT max(number) FROM task") ?? 0) + 1, zone, kind: "build", state: "waiting", created: at, changed: at }); if (tasks.length && chance() < 0.5) hub.store.run("INSERT INTO edge(task, needs) VALUES (?, ?)", id, one(tasks)); tasks.push(id); hub.emit("task.waiting", { ref: "task/" + id, zone }); },
    () => { const name = "s" + people.length, zone = one(zones); person(hub, name, { zone, since: at, state: "working", role: one(["build", "test"]) }); people.push(name); hub.emit("session.working", { ref: "session/" + name, zone, data: { from: "starting" } }); },
    () => { const id = one(tasks); if (!id) return; const row = hub.tables.task.get(id), state = one(["ready", "doing", "verify", "held", "done"]), who = one(people); if (row.state === state) return; hub.tables.task.set(id, { state, changed: at, ...(state === "doing" && who ? { owner: who } : {}) }); hub.emit("task." + state, { ref: "task/" + id, zone: row.zone, data: { from: row.state, who } }); },
    () => { const name = one(people); if (!name) return; const state = one(["working", "idle", "closed"]), row = hub.tables.session.get(name); if (row.state === state) return; hub.tables.session.set(name, { state, ...(state === "closed" ? { ended: at } : {}) }); hub.emit("session." + state, { ref: "session/" + name, zone: row.zone, data: { from: row.state } }); },
    say, say, say, () => { const found = later.shift(); if (!found) return; hub.tables.receipt.add({ message: found[0], reader: found[1], sent: at }); },
    () => hub.emit("note", { zone: one(zones), level: 3, by: one(people) })
  ];
  acts[0](); acts[1](); acts[1]();
  return { hub, from, people, tasks, next() { at += 1 + Math.floor(chance() ** 3 * 40_000); const since = at; hub.tx(() => { for (let i = 0; i < 1 + 3 * chance(); i++) one(acts)(); }); n++; return since; } };
}

test("W1 the lights are exactly the receipts, however the record is cut and in whichever order its parts come", t => {
  const { hub, next } = swarm(t);
  for (let i = 0; i < 400; i++) next();
  const all = new Film(whole(hub)), expected = hub.store.all("SELECT coalesce(r.sent, m.at) AS at, m.id, m.kind, 'session/' || m.sender AS a, 'session/' || r.reader AS b FROM receipt r JOIN message m ON m.id = r.message WHERE r.reader != m.sender ORDER BY 1, 2, 5").map((row) => Object.values(row));
  assert.deepEqual(content(all).lights, expected);
  assert.ok(expected.length > 300);
  for (const most of [40, 150]) {
    const record = whole(hub, most), film = new Film(record), left = record.parts.slice(0, -1);
    assert.ok(left.length > 3 && record.parts.every(({ said, logged }) => [...said, ...logged].reduce((a, b) => a + b, 0) <= most));
    assert.equal(film.missing() + film.timeline().length, all.said + all.logged, "what isn't at hand yet is counted");
    for (const zone of ["core", "core.ui", "work"]) assert.equal(film.missing(zone) + film.timeline(zone).length, all.timeline(zone).length);
    while (left.length) {
      const [part] = left.splice(Math.floor(chance() * left.length), 1), since = film.time(part.from), until = film.time(part.to);
      assert.equal(film.holds(part.from), false);
      assert.deepEqual(film.take(whole(hub, most, { since, until })), []);
      assert.equal(film.holds(part.from), true);
    }
    assert.deepEqual(content(film), content(all));
    assert.deepEqual([film.missing(), film.heldUntil(0)], [0, Infinity]);
    film.drop(film.parts[1]);
    assert.equal(film.missing() + film.timeline().length, all.said + all.logged);
    assert.equal(film.heldUntil(0), film.parts[1].from);
  }
});

test("W2 what has just happened, told as the stretch since then, leaves the same film as the whole record read anew", t => {
  const { hub, next, tasks } = swarm(t), film = new Film(whole(hub));
  let anew = 0;
  for (let i = 0; i < 260; i++) {
    // several changes may come together, and some are told twice
    let since = next();
    while (chance() < 0.3) since = Math.min(since, next());
    if (chance() < 0.2) since -= 3000;
    const before = film.cut, said = film.said;
    film.take(whole(hub, undefined, { since }));
    if (chance() < 0.3) film.take(whole(hub, undefined, { since }));
    if (film.cut !== before) anew++;
    assert.ok(film.said >= said);
    if (i % 20 === 0) assert.deepEqual(content(film), content(new Film(whole(hub))));
  }
  assert.deepEqual(content(film), content(new Film(whole(hub))));
  assert.ok(anew < 13, "it is only written on, unless the hub itself dates something back: " + anew);
  // a state that somebody changed without a word, an entry that comes late, and one that is erased
  const now = hub.now(), id = tasks[0], cut = film.cut;
  hub.tables.task.set(id, { state: "held", changed: now });
  film.take(whole(hub, undefined, { since: now }));
  assert.equal(film.taskStates[film.tasks.get(id).track.at(-1)], "held");
  hub.emit("run.passed", { at: now - 90_000, zone: "core" });
  film.take(whole(hub, undefined, { since: now - 90_000 }));
  const last = hub.store.value("SELECT max(id) FROM message"), at = hub.store.value("SELECT at FROM message WHERE id = ?", last);
  hub.store.run("DELETE FROM receipt WHERE message = ?", last);
  hub.store.run("DELETE FROM message WHERE id = ?", last);
  film.take(whole(hub, undefined, { since: at }));
  assert.ok(film.cut > cut, "whoever has drawn from it is told to begin anew");
  assert.deepEqual(content(film), content(new Film(whole(hub))));
});

test("W4 a module stands among the tasks of the record, so that whoever has one in hand, what it needs and what it belongs to are those of the board", t => {
  const hub = kernel(t), at = hub.now(), add = (id, more = {}) => hub.tables.task.add({ id, number: hub.tables.task.count() + 1, zone: "core", kind: "build", title: id, state: "doing", created: at, changed: at, by: "user", ...more });
  hub.tx(() => {
    for (const name of ["ann", "ben"]) person(hub, name, { since: at });
    add("m", { kind: "module" });
    add("inner", { kind: "module", parent: "m" });
    add("a", { parent: "inner", owner: "ann" });
    add("b", { parent: "m", owner: "ben" });
    add("alone", { state: "ready" });
    hub.tables.edge.add({ task: "b", needs: "a" });
  });
  for (const record of [replay(hub, {}, owner), replay(hub, { since: at }, owner)]) {
    const film = new Film(replay(hub, {}, owner));
    film.take(record);
    const of = id => film.tasks.get(id);
    assert.deepEqual([...film.tasks.keys()].sort(), ["a", "alone", "b"]);
    assert.deepEqual(["a", "b", "alone"].map(id => of(id).crew.map(({ session }) => session.name)), [["ann"], ["ben"], []]);
    assert.deepEqual([of("b").needs, of("a").module.id, of("a").module.module.id, of("b").module.id, of("alone").module], [["a"], "inner", "m", "m", undefined]);
  }
});

test("W2 a member's record holds nothing of what he may not see, neither a reader nor a count", t => {
  const { hub, next } = swarm(t);
  for (let i = 0; i < 160; i++) next();
  for (const id of ["core", "core.ui", "work"]) if (!hub.tables.zone.get(id)) hub.tables.zone.add({ id, title: id, opened: 1, ...(id === "core.ui" ? { parent: "core" } : {}) });
  hub.tables.person.add({ id: "zoe", at: 1, salt: "test" });
  hub.tables.granted.add({ person: "zoe", zone: "work", level: 1, by: "user", at: 1 });
  const record = through(hub, { name: "zoe", person: "zoe", trust: "member" }).read("replay"), film = new Film(record);
  const mine = hub.store.all("SELECT id FROM message WHERE zone = 'work'").map(({ id }) => id);
  assert.deepEqual(content(film).messages.map(([, id]) => id), hub.store.all("SELECT id FROM message WHERE zone = 'work' ORDER BY at, id").map(({ id }) => id));
  assert.ok(content(film).lights.length > 0 && content(film).lights.every(([, id]) => mine.includes(id)));
  assert.ok([...film.tasks.values()].every(({ zone }) => film.zones[zone] === "work") && film.tasks.size > 0);
  assert.deepEqual(record.zones.map(({ id }) => id), ["work"]);
  assert.deepEqual([...film.sessions.keys()].sort(), hub.store.all("SELECT name FROM session WHERE zone = 'work' ORDER BY name").map(({ name }) => name), "he sees who works in his zone, and nobody else");
  assert.ok(content(film).log.every(([, , ref]) => !ref?.startsWith("task/") || film.tasks.has(ref.slice(5))));
});

test("S66 a page asks for the present first, then for what the hand comes to, holds only so many parts, and takes nothing for an older view", async () => {
  const asked = [], open = [], parts = Array.from({ length: 12 }, (_, i) => ({ from: 100 * i, to: i < 11 ? 100 * (i + 1) : -1, said: [0, 1], logged: [0, 0] })), mail = (n) => [{ second: 100 * n + 5, id: n + 1, from: "ann", to: ["ben"] }];
  const people = { sessions: [["ann", 0, "build", 0, 0, [0, 1]], ["ben", 0, "build", 0, 0, [0, 1]]] };
  const read = (span) => new Promise((done, wrong) => { asked.push(span); open.push({ done, wrong, span }); });
  const settle = async (fail) => { const { done, wrong, span: { since, until } } = open.shift(), n = since === undefined ? 11 : Math.floor(since / 100_000); fail ? wrong(new Error("gone")) : done(since === undefined ? told({ ...people, mail: mail(11), parts }) : told({ ...people, from: since, live: !until, to: until, parts: [{ from: 0, to: until ? (until - since) / 1000 : -1 }], sessions: [], mail: mail(n).map((one) => ({ ...one, second: one.second - since / 1000 })) })); await new Promise((later) => setImmediate(later)); };
  let shown = 0, heard = 0;
  const reel = new Reel({ read, show: () => shown++, heard: () => heard++ }), here = () => reel.film.parts.flatMap(({ isHere }, i) => (isHere ? [i] : []));
  reel.begin();
  await settle();
  assert.deepEqual([shown, here(), asked.length], [1, [11], 2]);
  reel.changed(1_150_000);
  await settle();
  assert.deepEqual(asked.at(-1), { since: 1_150_000 }, "what has changed goes before older parts");
  await settle();
  for (let i = 0; i < 6; i++) await settle();
  assert.deepEqual([open.length, here()], [0, [4, 5, 6, 7, 8, 9, 10, 11]], "no more than eight of them, the newest");
  assert.ok(heard <= 3, "they are laid in together");
  reel.want(130);
  await settle(); await settle();
  assert.equal(here().length, 8);
  assert.ok(reel.film.holds(130) && reel.film.holds(250));
  assert.deepEqual([reel.film.heldUntil(130), reel.film.said], [300, 8]);
  // the page goes to another view while an answer is on its way
  reel.want(330);
  const old = reel.film;
  reel.begin();
  await settle();
  assert.equal(old.holds(330), false);
  await settle();
  assert.notEqual(reel.film, old);
  assert.equal(shown, 2);
});

test("S66 what did not come is asked for again until it does, ever more seldom, and at once when somebody wants it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  t.mock.method(Math, "random", () => 0.5);
  let asked = 0, isAway = true, heard = 0;
  const later = () => new Promise((done) => setImmediate(done)), pass = async (ms) => { t.mock.timers.tick(ms); await later(); };
  const reel = new Reel({ read: async ({ since }) => { asked++; if (isAway) throw new Error("away"); return told({ from: since, sessions: since ? [["ben", 0, "build", 0, 0, [0, 1]]] : [["ann", 0, "build", 0, 0, [0, 1]]] }); }, show() {}, heard: () => heard++ });
  reel.begin();
  await later();
  assert.deepEqual([asked, reel.failed], [1, false]);
  await pass(2400);
  await pass(4800);
  assert.deepEqual([asked, reel.failed, heard], [3, true, 1], "after three times one is told");
  for (const rest of [9600, 19_200, 38_400, 60_000, 60_000]) await pass(rest);
  assert.equal(asked, 8, "it goes on, once in a minute");
  isAway = false;
  reel.retry();
  await later();
  assert.deepEqual([asked, reel.failed, [...reel.film.sessions.keys()]], [9, false, ["ann"]]);
  // a live change that did not come is not forgotten either, however many follow it
  isAway = true;
  reel.changed(7000);
  await later();
  reel.changed(9000);
  isAway = false;
  await pass(2400);
  assert.deepEqual([reel.failed, [...reel.film.sessions.keys()], reel.film.sessions.get("ben").track[0]], [false, ["ann", "ben"], 7]);
});

test("W5 a message of a type that a zone has added is told in that type's way, also by the thread for long answers, and plainly when nobody knows the type any more", async t => {
  const hub = kernel(t, path.join(root, "types.db")), file = { board: "message", id: "release-go", base: "question", title: "Release", about: "May it go out", differs: "Only the lead may answer it" };
  t.after(() => closeFar(hub));
  await hub.start();
  hub.tx(() => hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() }));
  person(hub, "ann");
  await hub.do("type.add", { args: { file: { name: "release-go.json", text: JSON.stringify(file) }, zone: "core" } }, local);
  const say = (kind) => hub.tx(() => { const id = hub.tables.message.add({ at: hub.now(), zone: "core", sender: "user", to: ["ann"], kind, text: "go?" }); hub.tables.receipt.add({ message: id, reader: "ann", sent: hub.now() }); });
  say("core:release-go");
  say("core:long-gone");
  const told = [{ kind: "core:release-go", tone: "warn", way: "each" }, { kind: "core:long-gone", tone: "ai", way: "each" }];
  assert.deepEqual(replay(hub, {}, owner).messageKinds, told);
  const { messageKinds, deliveries } = await hub.read("replay", {}, local);
  assert.deepEqual(messageKinds, told);
  assert.equal(deliveries.length, 12, "both have their light");
});

test("S66 a board that begins empty fills its sky live, while sessions open and change during every read of it", async t => {
  const hub = kernel(t, path.join(root, "live.db")), from = hub.now(), reads = [];
  t.after(() => closeFar(hub));
  let n = 0, shown = 0;
  const reel = new Reel({ show: () => shown++, heard() {}, read(span) {
    const answer = hub.read("replay", span, local);
    reads.push(answer);
    // who comes, begins or goes meanwhile changes the rights on the board, but not those of who looks at it
    person(hub, "guest" + ++n, { zone: null, role: "reader" });
    hub.tables.session.set("guest" + n, { state: "waiting" });
    return answer;
  } });
  const rest = async () => { for (let seen = 0; seen < reads.length;) { seen = reads.length; await Promise.all(reads); await new Promise((done) => setImmediate(done)); } };
  const happens = async (at, act) => { hub.now = () => from + at; hub.tx(act); reel.changed(from + at); await rest(); };
  reel.begin();
  await rest();
  const { film } = reel, scene = new Scene(film), moment = () => { scene.go(film.second(hub.now())); return scene.moment; };
  assert.deepEqual([shown, film.tasks.size, film.zones.length, moment().all], [1, 0, 0, 0]);
  await happens(1000, () => { hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() }); hub.emit("zone.opened", { ref: "zone/core", zone: "core" }); });
  await happens(2000, () => { hub.tables.task.add({ id: "map", number: 1, zone: "core", kind: "build", state: "ready", created: hub.now(), changed: hub.now() }); hub.emit("task.ready", { ref: "task/map", zone: "core" }); });
  assert.deepEqual([film.zones, moment().all, moment().done], [["core"], 1, 0], "the task has its star");
  await happens(3000, () => {
    person(hub, "ann", { state: "working", since: hub.now(), task: "map" });
    hub.emit("session.working", { ref: "session/ann", zone: "core", data: { from: "starting", task: "map" } });
    hub.tables.task.set("map", { state: "doing", owner: "ann", changed: hub.now() });
    hub.emit("task.doing", { ref: "task/map", zone: "core", data: { from: "ready", who: "ann" } });
  });
  assert.deepEqual([moment().working, moment().zones[0].sessions.length, film.sessions.get("ann").task], [1, 1, "map"], "and who works on it goes around it");
  await happens(4000, () => {
    const id = hub.tables.message.add({ at: hub.now(), zone: "core", sender: "user", to: ["ann"], kind: "note", text: "hello" });
    hub.tables.receipt.add({ message: id, reader: "ann", sent: hub.now() });
    hub.emit("message.sent", { ref: "message/" + id, zone: "core" });
  });
  await happens(5000, () => { hub.tables.task.set("map", { state: "done", changed: hub.now() }); hub.emit("task.done", { ref: "task/map", zone: "core", data: { from: "doing" } }); });
  assert.deepEqual([film.said, film.lights.length / 5, moment().done, shown, reel.failed], [1, 1, 1, 1, false], "a light for the message, gold for the task, and the film never began anew");
});

test("the hand never jumps on pause, speed change or resume, and catches up to the moving present", () => {
  const hand = new Playhead(), end = 2_000_000;
  hand.choose("10", 0, end, true);
  hand.play(0, end, true);
  hand.tick(1000, end, true);
  hand.tick(1017, end, true);
  assert.equal(hand.at, 170);
  hand.pause();
  hand.tick(9000, end, true);
  assert.equal(hand.at, 170);
  hand.play(0, end, true);
  hand.tick(9001, end, true);
  hand.tick(9021, end, true);
  assert.equal(hand.at, 370);
  hand.choose("60", 0, end, true);
  hand.tick(9031, end, true);
  assert.equal(hand.at, 970);
  hand.seek(end - 90, 0, end);
  assert.equal(hand.live, false);
  hand.play(0, end, false);
  hand.tick(10_000, end, false);
  hand.tick(10_015, end + 15, false);
  assert.deepEqual([hand.at, hand.live, hand.playing], [end + 15, true, false]);
});

function playAll(film, end, expected) {
  const entries = film.timeline(), start = film.from, flights = new Flights(film);
  const destinations = Array.from({ length: film.said }, (_, i) => Math.max(1, film.message(i).readers));
  for (const choice of ["1", "10", "60", "600", "whole"]) {
    const hand = new Playhead(), rate = choice === "whole" ? (end - start) / 60_000 : Number(choice);
    hand.choose(choice, start, end, true);
    hand.play(start, end, true);
    let read = 0, messages = 0, events = 0, lights = 0;
    // Frames between two records have no crossings. Visit the first frame at or after each timestamp.
    hand.tick(0, end, true);
    while (read < expected.length) {
      const frame = Math.ceil((expected[read].at - start) * 60 / (rate * 1000));
      hand.tick(frame * 1000 / 60, end, true);
      flights.advance(hand.at, rate, choice, start);
      const due = entries.count(hand.at), before = lights, logged = events;
      assert.ok(due > read, choice + ": stalled at " + read);
      while (read < due) {
        const row = entries.row(read), oracle = expected[read++];
        assert.equal(row.at, oracle.at);
        assert.equal(row.id === undefined ? row.kind : -row.id, oracle.key);
        assert.ok(hand.at >= row.at && hand.at - row.at <= rate * 1000 / 60 + 0.001);
        if (row.id === undefined) events++; else lights += destinations[messages++];
      }
      assert.equal(flights.mail.crossed, lights - before);
      assert.equal(flights.log.crossed, events - logged);
    }
    assert.equal(flights.mail.end, lights);
    assert.equal(flights.log.end, events);
    assert.deepEqual([messages, events, read], [film.said, film.logged, entries.length]);
    hand.tick((end - start) / rate, end, true);
    assert.deepEqual([hand.at, hand.live, hand.playing], [end, false, false]);
  }
}

test("every log and message crosses exactly once in its first frame at all five rates", t => {
  const db = process.env.SWARM_REPLAY_DB, copy = root + "/replay.db";
  if (db) fs.copyFileSync(db, copy);
  const hub = kernel(t, db ? copy : ":memory:");
  const period = "release-1";
  if (!db) {
    hub.store.run("INSERT INTO period(name, start, end) VALUES (?, 0, 123456)", period);
    for (let i = 0; i < 500; i++) {
      const at = Math.floor(i / 13) * 3037;
      hub.events.add({ origin: "studio", ledgerSeq: i + 1, at, kind: i % 2 ? "run.red" : "run.green", level: 1 });
      const id = hub.tables.message.add({ era: period, at: at + i % 3, to: ["user"], sender: "hub", kind: "note" });
      if (i % 5) for (const reader of ["user", "ann"].slice(i % 2)) hub.tables.receipt.add({ message: id, reader, sent: i % 7 ? at + i % 3 : null });
    }
    hub.cut(period, [""], { studio: 500 });
  }
  const record = whole(hub, undefined, { period }), film = new Film(record);
  const said = hub.store.all("SELECT at, -id AS key FROM message WHERE era = ? ORDER BY at, id", period), logged = hub.store.all("SELECT at, kind AS key FROM event WHERE EXISTS (SELECT 1 FROM span WHERE chapter = ? AND span.zone = coalesce(event.zone, '') AND span.origin = event.origin AND event.ledgerSeq BETWEEN span.after + 1 AND span.last) ORDER BY at, seq", period), expected = [];
  while (said.length || logged.length) expected.push(!logged.length || (said.length && said[0].at <= logged[0].at) ? said.shift() : logged.shift());
  playAll(film, record.to, expected);
  if (db) t.diagnostic(`${film.said} messages, ${film.logged} events, five rates, matching GPU crossings`);
});

test("a chapter that was joined again or corrected never shows the record that it had before", t => {
  const hub = kernel(t), period = "release-1", read = () => board.reads.replay.run(hub, { period }, owner).messages.length / 7;
  const say = at => hub.tables.message.add({ era: period, at, to: ["user"], sender: "hub", kind: "note" });
  hub.store.run("INSERT INTO period(name, start, end) VALUES (?, 0, 5000)", period);
  say(1000);
  assert.equal(read(), 1);
  say(2000);
  assert.equal(read(), 2, "nobody tells the thread that reads of the change, so it must keep nothing");
});

test("the lists beside the picture and the record are asked for in words that the hub takes", async t => {
  await import("./browser.mjs");
  const hub = kernel(t), asked = [], { Feed } = await import("../web/feed.js"), { ask } = await import("../web/store.js");
  t.mock.method(globalThis, "fetch", async url => { asked.push(new URL(url, "http://hub")); return new Response("[]", { headers: { "content-type": "application/json" } }); });
  new Feed({ rateNews: () => 1, heard() {}, wake() {} }).settle(5000, { zone: "core", period: undefined }, 1);
  await ask("replay", { zone: "core", since: 1, until: 2, part: "message" }, { fresh: true });
  assert.deepEqual(asked.map(({ pathname }) => pathname).sort(), ["/api/log", "/api/messages", "/api/replay"]);
  for (const { pathname, searchParams } of asked) assert.doesNotThrow(() => argumentsOf(hub.reads.get(pathname.slice(5)), { options: Object.fromEntries(searchParams) }), pathname);
});

test("P58 a replay too fast to read tells the weightiest row of each stretch at its own time, wherever it begins, and leaves out only what weighs less", async () => {
  await import("./browser.mjs");
  const { Digest } = await import("../web/feed.js"), rows = [];
  let seed = 58;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let at = 1.8e12; rows.length < 4000;) { at += next() < 0.03 ? 4e6 * next() : 3000 * next(); rows.push({ at, weight: next() < 0.6 ? 0 : Math.ceil(9 * next()), ref: "task/" + rows.length }); if (next() < 0.2) rows.push({ at, weight: Math.ceil(9 * next()), ref: "task/" + rows.length }); }
  const stream = { length: rows.length, at: (i) => rows[i]?.at, count: (at) => rows.filter((row) => row.at <= at).length, row: (i) => rows[i] }, last = rows.at(-1).at;
  for (const wide of [333.3, 7000 / 3, 60_000]) {
    const from = rows[Math.floor(rows.length * next())].at, digest = new Digest(stream, wide, (row) => row.weight, from);
    for (let at = from; at < last; at += 40 * wide * next()) digest.reach(at);
    digest.reach(last);
    const told = Array.from({ length: digest.length }, (_, i) => digest.row(i)), stretchOf = (row) => Math.ceil(row.at / wide), by = Map.groupBy(rows, stretchOf);
    assert.deepEqual(told.map((row, i) => digest.at(i) - row.at), told.map(() => 0));
    assert.equal(new Set(told.map(stretchOf)).size, told.length, "one row for each stretch");
    for (const row of told) assert.equal(row.weight, Math.max(...by.get(stretchOf(row)).map((one) => one.weight)));
    const first = stretchOf(told[0]), missed = [...by].filter(([n, all]) => n >= first && all.some((row) => row.weight) && !told.some((row) => stretchOf(row) === n));
    assert.deepEqual(missed, []);
    assert.ok(told.filter((row) => row.at <= from).length >= Math.min(20, [...by].filter(([n, all]) => n < stretchOf({ at: from }) && all.some((row) => row.weight)).length), "the list is full from the beginning");
    assert.equal(digest.count(told[5].at), 6);
  }
  const again = rows.slice(0, 40).map((row, i) => ({ at: 1.8e12 + 1000 * i, weight: 5, kind: "trouble.helped", ref: i === 20 ? "trouble/2" : "trouble/1" })), repeated = { length: 40, at: (i) => again[i]?.at, count: (at) => again.filter((row) => row.at <= at).length, row: (i) => again[i] };
  const digest = new Digest(repeated, 1000, (row) => row.weight, 1.8e12);
  digest.reach(again.at(-1).at);
  assert.deepEqual(Array.from({ length: digest.length }, (_, i) => digest.row(i).ref), ["trouble/1", "trouble/2"], "what happens to the same again and again is told once");
  const busy = Array.from({ length: 400 }, (_, i) => ({ at: 1.8e12 + 100 * i, id: i, kind: ["decision", "note", "task.done", "question"][i % 4], weight: [8, 3, 5, 7][i % 4] })), lively = { length: 400, at: (i) => busy[i]?.at, count: (at) => busy.filter((row) => row.at <= at).length, row: (i) => busy[i] };
  const mixed = new Digest(lively, 1000, (row) => row.weight, 1.8e12);
  mixed.reach(busy.at(-1).at);
  const kinds = Object.groupBy(Array.from({ length: mixed.length }, (_, i) => mixed.row(i).kind), (kind) => kind);
  assert.ok(kinds.decision.length > kinds["task.done"].length && kinds["task.done"].length >= 4 && !kinds.note, "the weighty kinds take turns: " + Object.entries(kinds).map(([kind, all]) => kind + " " + all.length));
});

test("the stream holds under the pointer, catches up without a cut, and never introduces tomorrow's rows", async () => {
  await import("./browser.mjs");
  const { Scroll } = await import("../web/feed.js");
  const scroll = new Scroll(), stream = { at: i => i * 100, count: at => Math.floor(at / 100) + 1 };
  const move = (at, held = false, moves = true) => scroll.move(stream, { at, speed: 1, moves }, 16, held);
  move(0);
  const first = move(50);
  assert.ok(first > 0 && first < 1);
  assert.equal(move(650, true), first);
  assert.equal(move(900, true), first);
  const next = move(920);
  assert.ok(next > first && next < 10);
  for (let i = 0; i < 70; i++) move(950);
  assert.ok(move(950) > 9 && move(950) < 10);
  assert.equal(move(1110, false, false), 12);
  assert.equal(move(10, false, false), 1);
});

test("S66 scoped replay reads messages without duplicate board errors and early task.types leaves no resting modules", async t => {
  const { Store } = await import("../core/store.mjs");
  const { Hub } = await import("../core/hub.mjs");
  const { MODULES } = await import("../core/modules.mjs");
  const store = new Store(":memory:");
  t.after(() => store.close());
  const hub = new Hub(store).use(...MODULES);
  hub.modules.task.types(hub);
  await hub.start();
  t.after(() => hub.close());
  assert.deepEqual([...hub.resting.entries()], []);
  const at = hub.now();
  const { openZone } = await import("../modules/zone.mjs");
  openZone(hub, "core", {});
  hub.tx(() => {
    hub.tables.person.add({ id: "bob", title: "Bob", at, salt: "b" });
    hub.tables.granted.add({ person: "bob", zone: "core", level: 1, by: "user", at });
  });
  hub.tx(() => {
    const id = hub.tables.message.add({ at, zone: "core", sender: "user", to: ["bob"], kind: "note", text: "hello" });
    hub.tables.receipt.add({ message: id, reader: "bob", sent: at });
  });
  const scoped = await hub.read("replay", {}, { name: "bob", person: "bob", trust: "member" });
  assert.equal(scoped.messages.length, 7);
});
