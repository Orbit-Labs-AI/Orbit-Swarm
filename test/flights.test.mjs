import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import "./browser.mjs";
import { told } from "./told.mjs";
const { Film } = await import("../web/film.js"), { Scene } = await import("../web/scene.js"), { Beads } = await import("../web/beads.js"), { Orbits } = await import("../web/orbits.js"), { Flights } = await import("../web/flights.js"), { TONES, ZONES } = await import("../web/shade.js"), { eyeOf } = await import("../web/space.js");

const PEOPLE = ["ann", "ben", "cam", "dan"], sessions = PEOPLE.map((name) => [name, 0, "build", 0, null, [0, 1]]), OUT = -1;
/** Every light of RECORD in words: when, from whom, to whom, its color, and where it stops or how strong it is. */
const lights = (film) => { const { mail, actors } = new Flights(film); return Array.from({ length: mail.length }, (_, i) => { const [whole, part, a, b, tone, , stop, weight] = mail.rows.data.subarray(8 * i, 8 * i + 8); return [Math.round(1000 * (whole + part)) / 1000, actors[a].id, actors[b].id, TONES[tone], ...(stop ? ["stops at " + stop] : []), ...(weight ? ["weight " + weight] : [])]; }); };

test("W5 a vote and an approval go out in orange, come back as one light for each voice, a no in red, and end with a ring around whoever asked", () => {
  const film = new Film(told({ sessions, mail: [
    { second: 10, id: 1, kind: "vote", from: "ann", to: ["ben", "cam"], until: 30 }, { second: 20, id: 2, kind: "answer", re: 1, from: "ben", to: ["ann"] }, { second: 25, id: 3, kind: "answer", re: 1, from: "cam", to: ["ann"] },
  ], messageSteps: [25, 3, 5, 30, 1, 4] }));
  assert.deepEqual(lights(film), [[10, "ann", "ben", "warn"], [10, "ann", "cam", "warn"], [20, "ben", "ann", "good"], [25, "cam", "ann", "bad"], [30, "ann", "ann", "bad"]]);
  assert.deepEqual([film.asked(24).length, film.asked(29).length, film.asked(30).length], [1, 1, 0], "whoever asked waits until all voices are counted");
});

test("W5 a relay goes on from the station before, and its light grows with every station", () => {
  const film = new Film(told({ sessions, mail: [{ second: 1, id: 1, kind: "relay", from: "ann", to: ["ben"] }], seats: ["session/ann", "session/ben", "session/cam", "session/dan"],
    deliveries: [1, 1, 0, 0, 1, 1, 5, 1, 0, 0, 1, 2, 9, 1, 0, 0, 1, 3], hops: [5, 1, 1, 2, 9, 1, 2, 3] }));
  assert.deepEqual(lights(film), [[1, "ann", "ben", "ai", "weight 1"], [5, "ben", "cam", "ai", "weight 2"], [9, "cam", "dan", "ai", "weight 3"]]);
});

test("W5 what is kept back stands halfway to whom it was for, until somebody lets it go", () => {
  const film = new Film(told({ sessions, mail: [{ second: 3, id: 1, from: "ann", to: [] }], audiences: [[1, ["@ben"]]], messageSteps: [3, 1, 0, 60, 1, 1] }));
  assert.deepEqual(lights(film), [[3, "ann", "ben", "bad", "stops at 0.5"]], "nobody has got it, so nothing arrives");
  assert.deepEqual([2, 3, 59, 60].map((second) => film.halted(second).map(({ from, aim }) => [from, aim.session])), [[], [["ann", "ben"]], [["ann", "ben"]], []]);
});

test("W5 a talk in turns stands between the two until it closes, however often they have answered", () => {
  const film = new Film(told({ sessions, mail: [{ second: 3, id: 1, kind: "dialogue", from: "ann", to: ["ben"] }, { second: 5, id: 2, kind: "answer", re: 1, from: "ben", to: ["ann"] }], messageSteps: [40, 1, 6] }));
  assert.deepEqual([2, 6, 39, 40].map((second) => film.talking(second).map(({ from, to }) => [from, to])), [[], [["ann", "ben"]], [["ann", "ben"]], []]);
});

test("W5 whoever holds a post in another zone has a shadow there, only while he holds it", () => {
  const film = new Film(told({ zones: ["a", "b"], sessions, roles: ["build", "verify"], posts: [0, 0, 0, 0, OUT, 0, 1, 1, 10, 30] })), scene = new Scene(film), orbits = new Orbits(), beads = new Beads();
  const at = (second) => {
    scene.go(second);
    orbits.sync({ film, beads, scene, seconds: 0, at: 1000 * second, asked: [], spots: [], cam: { k: 1 }, eye: eyeOf({ x: 0, y: 0, k: 1 }, { width: 100, height: 100, focal: 100 }), flow: 0 });
    return orbits.all.filter((one) => one.isShadow && one.isThere).map(({ name, place }) => [name, place]);
  };
  assert.deepEqual([at(5), at(10), at(29), at(30)], [[], [["ann", 1]], [["ann", 1]], []]);
  assert.equal(orbits.of("ann").place, 0, "he himself stays where he is at work");
  assert.equal(orbits.all.filter(({ name }) => name === "ann").length, 2, "his own post casts none");
});

test("W4 a module stands together in every zone where three of its tasks are, a module in it within it, and is no star itself", () => {
  const at = [0, 2], film = new Film(told({ zones: ["a", "b"], tasks: [["m", 1, 0, [], 0, null, "module"], ["n", 2, 0, [], 0, "m", "module"],
    ...["a1", "a2", "a3"].map((id, i) => [id, 3 + i, 0, at, 0, "m"]), ...["i1", "i2", "i3"].map((id, i) => [id, 6 + i, 0, at, 0, "n"]), ...["b1", "b2"].map((id, i) => [id, 9 + i, 1, at, 0, "m"]), ["alone", 11, 0, at]] }));
  assert.deepEqual([...film.tasks.keys()].includes("m"), false);
  const groups = [...film.groups.values()].map(({ zone, module, within }) => [zone, module.id, within < ZONES ? "zone" : film.groups.get(within).module.id]);
  assert.deepEqual(groups, [[0, "m", "zone"], [0, "n", "m"]]);
  const place = (id) => film.tasks.get(id).place;
  assert.equal(new Set(["a1", "a2", "a3"].map(place)).size, 1);
  assert.deepEqual([place("a1") === place("i1"), place("b1"), place("alone")], [false, 1, 0], "two tasks in the other zone stay among its stars");
  assert.deepEqual(film.tasksOf("m").map(({ id }) => id).sort(), ["a1", "a2", "a3", "b1", "b2", "i1", "i2", "i3"]);
});

test("W4 a task that has gone to another module stands in the cluster of that one", () => {
  const tasks = (above) => [["m", 1, 0, [], 0, null, "module"], ["n", 2, 0, [], 0, null, "module"], ...["m1", "m2", "m3"].map((id, i) => [id, 3 + i, 0, [0, 2], 0, "m"]), ...["n1", "n2", "n3"].map((id, i) => [id, 6 + i, 0, [0, 2], 0, "n"]), ["x", 9, 0, [0, 2], 0, above]];
  const film = new Film(told({ tasks: tasks("m") })), place = (id) => film.tasks.get(id).place, { cut } = film;
  assert.equal(place("x"), place("m1"));
  film.take(told({ tasks: tasks("n") }));
  assert.equal(place("x"), place("n1"));
  assert.ok(film.cut > cut, "whoever has drawn from the film begins anew");
});

test("W4 every return from the test leaves a ring in the star, five at the most, and going back in time takes it away", () => {
  const track = [0, 2]; for (let i = 0; i < 7; i++) track.push(10 * i + 5, 3, 10 * i + 10, 2);
  const film = new Film(told({ tasks: [["t", 1, 0, track]] })), scene = new Scene(film), beads = new Beads(), rings = (second) => { scene.go(second); beads.sync(scene, 0, 0); return beads.rows.data[15]; };
  assert.deepEqual([rings(1), rings(6), rings(11), rings(31), rings(80)], [0, 0, 1, 3, 5]);
  assert.equal(rings(12), 1);
});

test("one odd row is left out and told once; everything else is drawn", (t) => {
  const says = t.mock.method(console, "error", () => {}), record = told({ tasks: [["t", 1, 0, [0, 2]], ["u", 2, 0, [0, 2]]], sessions, mail: [{ second: 3, id: 1, from: "ann", to: ["ben"] }, { second: 4, id: 2, from: "ben", to: ["ann"] }], log: [{ second: 1, kind: "task.doing", ref: "task/t" }] });
  record.tasks[1] = null;
  record.messages.push(NaN, 0, 0, 9, 0, -1, -1);
  record.assignments.push(99, 0, 3, 0, 77, 3);
  record.events.push(2, 0, 44, 0, 0);
  record.deliveries.push(5, 3, 0, 0, 1, 88);
  record.edges = [0, 5];
  const film = new Film(record), scene = new Scene(film);
  scene.go(10);
  assert.deepEqual([[...scene.bodies.keys()], film.said, film.logged, lights(film).length], [["t"], 2, 1, 2]);
  assert.deepEqual(says.mock.calls.map(({ arguments: [, left] }) => left), [{ tasks: 1, assignments: 2, edges: 1, messages: 1, events: 1, deliveries: 1 }]);
});

test("above as many zones as there are clusters the rest stand together, and tasks without a star are counted", () => {
  const zones = Array.from({ length: 60 }, (_, i) => "z" + i), tasks = zones.map((id, i) => ["t" + i, i + 1, i, [0, 2]]), film = new Film(told({ zones, tasks, folded: [3, 6, 40, 59, 0, 7] })), scene = new Scene(film);
  scene.go(1);
  const { zones: found, sum, all } = scene.moment, rest = found.find(({ id }) => id === "*");
  assert.equal(film.zones.length, ZONES - 1);
  assert.equal(film.rest, 60 - (ZONES - 2));
  assert.deepEqual([rest.states[2], rest.states[0]], [film.rest, 7]);
  assert.deepEqual([sum[2], sum[6], sum[0], all], [60, 40, 7, 107]);
});
