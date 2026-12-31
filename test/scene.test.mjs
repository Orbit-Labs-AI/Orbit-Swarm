import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Film } from "../web/film.js";
import { BELTS, Room, Scene } from "../web/scene.js";
import { told } from "./told.mjs";

const taskStates = ["waiting", "ready", "doing", "verify", "landing", "held", "done", "dropped"], sessionStates = ["starting", "working", "idle", "closed"];
const lists = { taskStates, sessionStates, models: ["opus"] };
let seed = 3;
const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
/** N tasks in three zones that go through their states, some of them back, some given up. */
function story(n) {
  const tasks = Array.from({ length: n }, (_, i) => {
    let second = Math.floor(chance() * 1000), state = chance() < 0.5 ? 0 : 1;
    const track = [second, state];
    while (state < 6 && chance() < 0.9) { state = chance() < 0.15 ? 2 : state + 1 + Math.floor(chance() * 2); track.push((second += 1 + Math.floor(chance() * 400)), Math.min(state, 7)); }
    return ["t" + i, i, i % 3, track];
  });
  const sessions = Array.from({ length: n / 2 }, (_, i) => { const from = Math.floor(chance() * 2000); return ["s" + i, i % 3, i ? "build" : "lead", 0, "t" + i, [from, 1, from + 300, 3]]; });
  return new Film(told({ from: 1_000_000, zones: ["a", "b", "c"], tasks, sessions }));
}
const picture = (scene) => ({ slots: scene.fields.map((f) => f.order.map((body) => body.task.id)), sums: scene.sums, people: [...scene.people.keys()].sort() });

test("a moment is the same picture, whether one lets the time run, jumps to it or comes back to it", () => {
  const film = story(240), slow = new Scene(film), quick = new Scene(film);
  for (let second = 0; second <= 1500; second += 7) slow.go(second);
  slow.go(1500);
  quick.go(1500);
  assert.deepEqual(picture(slow), picture(quick));
  quick.go(3000);
  quick.go(1500);
  assert.deepEqual(picture(slow), picture(quick));
});

test("each task has one place, the belts follow each other, and what is done stays where it is", () => {
  const film = story(240), scene = new Scene(film), home = new Map();
  for (let second = 0; second <= 4000; second += 11) {
    scene.go(second);
    for (const field of scene.fields) {
      let belt = 0;
      field.order.forEach((body, slot) => {
        const own = BELTS[taskStates[body.state]];
        assert.equal(body.slot, slot);
        assert.ok(own >= belt, "belts are in order");
        belt = own;
      });
    }
    for (const { task, state, slot, since } of scene.bodies.values()) if (taskStates[state] === "done") {
      const known = home.get(task.id);
      if (known?.since === since) assert.equal(slot, known.slot);
      home.set(task.id, { slot, since });
    }
  }
  assert.ok(home.size > 50);
});

test("a task keeps how long was worked on it, also when it came back", () => {
  const film = new Film(told({ tasks: [["t", 1, 0, [0, 0, 100, 2, 400, 3, 500, 1, 700, 2, 1000, 6]]] })), scene = new Scene(film);
  scene.go(2000);
  assert.equal(scene.bodies.get("t").worked, 700);
});

test("the room of a zone is enough for every moment", () => {
  const film = story(240), most = Scene.room(film), scene = new Scene(film);
  for (let second = 0; second <= 4000; second += 5) {
    scene.go(second);
    const { zones } = scene.moment;
    zones.forEach((zone, i) => { assert.ok(scene.fieldOf(i).order.length <= most[i].tasks); assert.ok(zone.sessions.filter(({ session }) => !film.tasks.has(session.task)).length <= most[i].people); });
  }
});

test("whoever looks on sees a zone that has just been opened find its room, and the lead keeps his", () => {
  const people = { sessions: [["boss", -1, "lead", 0, 0, [0, 1]]] }, film = new Film(told({ ...people, zones: ["a"], tasks: [["t", 1, 0, [0, 1]]] })), scene = new Scene(film);
  scene.go(1);
  const room = new Room(film, true);
  assert.ok(room.holds(scene));
  assert.deepEqual([room.places[0].tasks, room.leads.people], [3, 2], "a live zone has room for some more");
  film.take({ ...told({ from: 5000, zones: ["a", "b"], tasks: [["u", 2, 1, [0, 1]]] }), seats: [] });
  assert.equal(room.holds(scene), false, "before the first task in it is drawn");
  const anew = new Room(film, true);
  scene.go(6);
  assert.ok(anew.holds(scene));
  assert.deepEqual([anew.places[1].tasks, anew.leads.people], [3, 2]);
});

test("a question waits until its answer comes, a vote until it is counted, in the record as well as at this moment", () => {
  const people = { sessions: [["ann", 0, "build", 0, 0, [0, 1]], ["ben", 0, "build", 0, 0, [0, 1]]] }, ask = { kind: "question", from: "ann", to: ["ben"] };
  const film = new Film(told({ ...people, mail: [{ second: 10, id: 1, ...ask, until: 40 }, { second: 20, id: 2, ...ask }, { second: 25, id: 3, ...ask, kind: "vote" }] })), open = (second) => film.asked(second).map(({ id, from, to }) => [id, from, to]);
  assert.deepEqual([open(5), open(15), open(30), open(50)], [[], [[1, "ann", "ben"]], [[1, "ann", "ben"], [2, "ann", "ben"], [3, "ann", "ben"]], [[2, "ann", "ben"], [3, "ann", "ben"]]]);
  film.take(told({ ...people, from: 60_000, mail: [{ second: 0, id: 4, kind: "answer", re: 2, from: "ben", to: ["ann"] }, { second: 1, id: 5, kind: "answer", re: 3, from: "ben", to: ["ann"] }], messageSteps: [9, 3, 3] }));
  assert.deepEqual([open(59), open(62), open(70)], [[[2, "ann", "ben"], [3, "ann", "ben"]], [[3, "ann", "ben"]], []]);
  assert.deepEqual(film.talk(0, 70_000), [{ a: "ann", b: "ben", n: 5, age: 9 }], "both ways between two are one tie");
});

test("before the record is there, what the page knows is a picture of the present", () => {
  const film = Film.of({ tasks: new Map([["t1", { id: "t1", n: 1, zone: "a", state: "ready", owner: "ann" }], ["m", { id: "m", kind: "module", zone: "a", state: "doing" }]]), sessions: new Map([["ann", { name: "ann", zone: "a", role: "build", state: "working" }]]), zones: new Map([["a", {}]]) }, 1000, lists), scene = new Scene(film);
  scene.go(film.second(1000));
  const { done, all, working, zones } = scene.moment;
  assert.deepEqual({ done, all, working, there: zones[0].sessions.length }, { done: 0, all: 1, working: 1, there: 1 });
  assert.deepEqual(film.pairs.map(({ session, task }) => [session.name, task]), [["ann", "t1"]]);
});

test("the scale of time begins with the first task or session, not with the hub, and where something was there before, at the beginning", () => {
  const begin = (...tracks) => new Film(told({ from: 1.8e12, tasks: tracks.map((track, i) => ["t" + i, i, 0, track]) })).begin - 1.8e12;
  assert.equal(begin([172_800, 0, 180_000, 2], [200_000, 0]), 172_740_000);
  assert.equal(begin([30, 0]), 0);
  assert.equal(begin([172_800, 0], [-1, 6]), 0);
  assert.equal(begin(), 0);
});
