import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Playhead } from "../web/film.js";
import { Tour } from "../web/tour.js";

const HOUR = 3_600_000;
/** Plays TOUR with 60 pictures a second until it halts or ends, and says how many seconds that took and where it stands. */
function play(tour, look) {
  tour.goOn();
  look.play(tour.from, tour.to, true);
  look.choose(tour.rate, tour.from, tour.to, true);
  let frames = 0;
  for (; look.playing; frames++) { look.tick((1000 * frames) / 60, tour.to, true, tour.goal); if (tour.reaches(look.at)) look.pause(); assert.ok(frames < 10_000, "it ends"); }
  return [Math.round(frames / 60), look.at];
}

test("S67 the hours away play in twenty seconds, halt at each thing that still waits, and end where the summary ends", () => {
  const tour = new Tour({ from: 0, to: 8 * HOUR }, [{ at: 6 * HOUR, id: 3 }, { at: 2 * HOUR, id: 1 }, { at: 2 * HOUR, id: 2 }, { at: 9 * HOUR, id: 4 }, { at: -1, id: 0 }]), look = new Playhead();
  look.live = false;
  look.at = 0;
  assert.deepEqual(tour.stops.map(({ id }) => id), [1, 2, 3], "what came up before or after belongs to another summary");
  const ways = [];
  for (let i = 0; i < 4; i++) ways.push([...play(tour, look), tour.isHalted ? tour.next.id : "end"]);
  assert.deepEqual(ways, [[5, 2 * HOUR, 1], [0, 2 * HOUR, 2], [10, 6 * HOUR, 3], [5, 8 * HOUR, "end"]]);
});

test("S67 whoever puts the hand elsewhere meets again what lies ahead of it, and not what lies behind", () => {
  const tour = new Tour({ from: 0, to: 8 * HOUR }, [{ at: HOUR, id: 1 }, { at: 5 * HOUR, id: 2 }]);
  tour.seek(6 * HOUR);
  assert.equal(tour.goal, 8 * HOUR);
  tour.seek(3 * HOUR);
  assert.equal(tour.next.id, 2);
  tour.seek(-1);
  assert.equal(tour.next.id, 1);
  assert.equal(new Tour({ from: 0, to: 60_000 }, []).rate, 3, "a short absence isn't played slower than twenty seconds, nor ever backwards");
});
