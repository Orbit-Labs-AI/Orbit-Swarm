import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Beads } from "../web/beads.js";
import { beyond, named } from "../web/beyond.js";
import { Film } from "../web/film.js";
import { Scene } from "../web/scene.js";
import { Thrift, THRIFT } from "../web/thrift.js";
import { told } from "./told.mjs";

test("S68 whoever needs help outside the picture has a mark at its border that points there, and neighbours share one", () => {
  const frame = { left: 20, top: 100, right: 820, bottom: 600 }, middle = [420, 350];
  let seed = 5;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let round = 0; round < 400; round++) {
    const targets = Array.from({ length: 1 + Math.floor(chance() * 9) }, (_, id) => ({ id, x: 4000 * (chance() - 0.5), y: 3000 * (chance() - 0.5) })), marks = beyond(targets, frame);
    const isInside = ({ x, y }) => x >= 20 && x <= 820 && y >= 100 && y <= 600;
    assert.deepEqual(marks.flatMap((one) => one.targets.map(({ id }) => id)).sort(), targets.filter((one) => !isInside(one)).map(({ id }) => id).sort(), "each of them once, and nobody whom one sees");
    for (const { x, y, angle, targets: [first] } of marks) {
      assert.ok(Math.abs(x - 20) < 1e-6 || Math.abs(x - 820) < 1e-6 || Math.abs(y - 100) < 1e-6 || Math.abs(y - 600) < 1e-6, "it stands on the border");
      assert.ok(isInside({ x: Math.round(x), y: Math.round(y) }));
      assert.ok(Math.abs(Math.atan2(first.y - middle[1], first.x - middle[0]) - angle) < 1e-9, "it points to the first of them");
    }
    marks.forEach((a, i) => marks.slice(i + 1).forEach((b) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 40, "two marks lie on each other")));
  }
});

test("S68 a zone has one mark, however far apart those lie who need help in it, and it counts them all", () => {
  const frame = { left: 0, top: 0, right: 800, bottom: 600 }, marks = beyond([{ x: -300, y: 40, place: 1 }, { x: 2000, y: 300, place: 2 }, { x: -300, y: 560, place: 1 }], frame);
  assert.deepEqual(marks.map(({ x, targets }) => [x, targets.map(({ y }) => y)]), [[0, [40, 560]], [800, [300]]]);
});

test("S68 the names at the border never lie on each other, and stay in the picture", () => {
  const frame = { left: 20, top: 100, right: 820, bottom: 600 };
  let seed = 9, whole = 0, all = 0;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let round = 0; round < 400; round++) {
    const wide = 40 + 170 * chance(), marks = named(beyond(Array.from({ length: 1 + Math.floor(chance() * 12) }, () => ({ x: 3000 * (chance() - 0.5), y: 3000 * (chance() - 0.5) })), frame), frame, () => wide);
    marks.forEach(({ box: [x, y, w, h], room }, i) => {
      assert.ok(x >= 7.9 && x + w <= 832.1, "a name leaves the picture");
      assert.ok(room === 0 || room >= Math.min(wide, 60), "too little of a name to read it");
      for (const { box: [a, b, c, d] } of marks.slice(i + 1)) assert.ok(x + w <= a + 0.01 || a + c <= x + 0.01 || y + h <= b + 0.01 || b + d <= y + 0.01, "two names lie on each other");
      all++;
      if (room >= wide - 0.01) whole++;
    });
  }
  assert.ok(whole > 0.8 * all, "also with a dozen of them most are whole: " + whole + " of " + all);
});

test("a star whose zone the page leaves out stands far outside and stops nothing", () => {
  const film = new Film(told({ zones: ["a", "b"], tasks: [["x", 1, 0, [0, 1]], ["y", 2, 1, [0, 1]]] }));
  const scene = new Scene(film), beads = new Beads(), view = { flow: 0, sway: 0, spots: [undefined, { x: 40, y: 30, z: 0, grain: 5, spin: 0, lean: [1, 0, 0.5, 0.87] }] };
  scene.go(1);
  beads.sync(scene, 0, 0);
  assert.ok(beads.placeOf(beads.indexOf("x"), view)[0] < -1e5);
  assert.ok(Math.hypot(beads.placeOf(beads.indexOf("y"), view)[0] - 40, beads.placeOf(beads.indexOf("y"), view)[1] - 30) < 10);
});

test("W10 a slow card gets less in three steps, and more again when it has time, waiting longer after each time that was too much", () => {
  const thrift = new Thrift(), levels = [], run = (ms, frames) => { for (let i = 0; i < frames; i++) if (thrift.frame(ms)) levels.push(thrift.level); };
  run(16, 5000);
  assert.deepEqual(levels, [], "a quick card keeps everything");
  run(70, 39);
  run(16, 1);
  run(70, 39);
  assert.deepEqual(levels, [], "a stumble is no reason");
  run(70, 200);
  assert.deepEqual(levels.splice(0), [THRIFT.softGas, THRIFT.onePixel, THRIFT.still]);
  const until = (ms, level) => { let sum = 0; while (thrift.level !== level) { thrift.frame(ms); sum += ms; } return sum; };
  assert.ok(until(16, THRIFT.onePixel) <= 10_016);
  until(70, THRIFT.still);
  assert.ok(until(16, THRIFT.onePixel) >= 19_990, "it was too much once, so the next try comes later");
  until(16, THRIFT.softGas);
  assert.ok(until(16, THRIFT.full) > 0);
});
