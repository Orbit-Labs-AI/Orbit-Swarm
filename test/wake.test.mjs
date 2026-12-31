import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { across, along, secondAt } from "../web/course.js";
import { Film } from "../web/film.js";
import { shelve } from "../web/shelf.js";
import { Streams, swing } from "../web/streams.js";
import { told } from "./told.mjs";

const sessionStates = ["starting", "working", "idle", "closed"];
const [, WORKING, IDLE, CLOSED] = [0, 1, 2, 3];
let seed = 11;
const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
/** N people in two zones who come, rest now and then, and go. */
function crowd(n) {
  const sessions = Array.from({ length: n }, (_, i) => { const from = Math.floor(chance() * 20_000), rest = from + 60 + Math.floor(chance() * 900), track = [from, WORKING, rest, IDLE, rest + 90, WORKING]; if (chance() < 0.9) track.push(rest + 100 + Math.floor(chance() * 3000), CLOSED); return ["s" + i, i % 2, i ? "build" : "lead", 0, 0, track]; });
  return new Film(told({ zones: ["a", "b"], sessions }));
}
const isThere = ({ track }, second) => { let state = CLOSED; for (let i = 0; i < track.length && track[i] <= second; i += 2) state = track[i + 1]; return state !== CLOSED; };

test("a bundle holds exactly those who are there, each at a place of his own", () => {
  const film = crowd(300), streams = new Streams(film);
  for (let second = 0; second < 26_000; second += 137) {
    const there = streams.there(second), expected = [...film.sessions.values()].filter((s) => isThere(s, second));
    assert.deepEqual(there.map((one) => one.thread.session.name).sort(), expected.map((s) => s.name).sort());
    for (const slot of [0, 1, 2]) {
      const own = there.filter((one) => one.thread.slot === slot);
      assert.equal(streams.width(slot, second), own.length);
      assert.equal(new Set(own.map((one) => one.piece.to)).size, own.length, "two go to the same place");
      assert.equal(new Set(own.map((one) => one.thread.lane)).size, own.length, "two in one lane");
      assert.ok(own.every((one) => Math.abs(one.piece.to) <= (own.length - 1) / 2), "a bundle is as wide as many are there");
    }
  }
});

test("a thread never jumps", () => {
  const streams = new Streams(crowd(300));
  for (const { pieces } of streams.threads.values()) pieces.forEach((piece, i) => {
    const next = pieces[i + 1];
    if (!next || next.at !== piece.until) return;
    const end = swing(piece, piece.until), begin = swing(next, next.at);
    assert.ok(Math.abs(end.place - begin.place) < 1e-9 && Math.abs(end.speed - begin.speed) < 1e-9);
  });
});

test("what is written on as it happens is the same as the whole record read at once, and the past stays as it was", () => {
  const film = crowd(120), whole = new Streams(film), steps = film.steps.filter((s) => s.session), grown = new Streams({ ...film, sessionStates, sessions: new Map(), zones: film.zones });
  for (let i = 0; i < steps.length;) { const { second } = steps[i]; for (; i < steps.length && steps[i].second === second; i++) grown.write(steps[i].session, second, steps[i].state); }
  for (let second = 100; second < 24_000; second += 733) assert.deepEqual(grown.there(second).map((one) => one.thread.session.name).sort(), whole.there(second).map((one) => one.thread.session.name).sort());
  const before = grown.there(9000).map((one) => [one.thread.session.name, one.place]), late = { name: "late", zone: 0, role: "build", track: [30_000, WORKING] };
  grown.write(late, 30_000, WORKING);
  assert.deepEqual(grown.there(9000).map((one) => [one.thread.session.name, one.place]), before);
});

test("time and place answer each other", () => {
  const view = { now: 50_000, reed: 700, rate: 700 / 50_000 };
  assert.ok(Math.abs(along(view, 0)) < 1e-6, "the beginning stands at the left edge");
  assert.equal(along(view, 50_000), 700);
  for (let x = 0; x <= 700; x += 35) assert.ok(Math.abs(along(view, secondAt(view, x)) - x) < 1e-6);
});

test("from near a lane is level wherever its thread stands in the bundle, from far the thread follows its place", () => {
  const view = { laneAt: [-2, -1, 0, 1, 2], slots: [{ y: 200, pitch: 40, alpha: 1 }] };
  assert.deepEqual([-1.7, -0.5, 0.6].map((place) => across({ ...view, isNear: true }, 0, place, 3)), [240, 240, 240]);
  assert.deepEqual([-1, 0, 0.5].map((place) => across({ ...view, isNear: false }, 0, place, 3)), [160, 200, 220]);
});

test("the bundles of the band fill its height and touch nobody", () => {
  for (const widths of [[1], [2, 14, 22, 23, 15, 17, 26, 16, 14, 17, 11, 21, 16], [0, 0, 3]]) {
    const rows = shelve(widths, 104);
    rows.forEach((row, i) => { if (i) assert.ok(row.y - row.room / 2 >= rows[i - 1].y + rows[i - 1].room / 2 - 1e-6); });
    assert.ok(rows.at(-1).y + rows.at(-1).room / 2 <= 104.001);
  }
});

test("who comes and goes in the same moment leaves no thread, and nobody else is disturbed", () => {
  const sessions = [["ann", 0, "build", 0, 0, [10, WORKING]], ["moth", 0, "build", 0, 0, [50, WORKING, 50, CLOSED]], ["ben", 0, "build", 0, 0, [50, WORKING, 90, CLOSED]]];
  const streams = new Streams(new Film(told({ sessions })));
  assert.deepEqual([20, 50, 100].map((second) => streams.there(second).map((one) => one.thread.session.name).sort()), [["ann"], ["ann", "ben"], ["ann"]]);
  assert.equal(streams.near("moth", 60), undefined);
});

test("whatever happens within the same second, in whichever order, everybody who is there afterwards has his thread and his lane, and nobody else", () => {
  for (let round = 0; round < 200; round++) {
    const sessions = Array.from({ length: 9 }, (_, i) => { const track = []; for (let n = 0, second = Math.floor(chance() * 4); n < 7; n++) { track.push(second, [WORKING, IDLE, CLOSED][Math.floor(chance() * 3)]); if (chance() < 0.4) second += Math.floor(chance() * 3); } return ["s" + i, i % 2, i ? "build" : "lead", 0, 0, track]; });
    const film = new Film(told({ zones: ["a", "b"], sessions })), streams = new Streams(film);
    for (let second = 0; second < 20; second++) {
      const there = streams.there(second);
      assert.deepEqual(there.map((one) => one.thread.session.name).sort(), [...film.sessions.values()].filter((s) => isThere(s, second)).map((s) => s.name).sort());
      for (const slot of [0, 1, 2]) { const lanes = there.filter((one) => one.thread.slot === slot).map((one) => one.piece.lane); assert.equal(new Set(lanes).size, lanes.length, "two in one lane"); }
    }
  }
});

test("whoever comes back gets a lane anew, and where he was before stays as it was", () => {
  const sessions = Array.from({ length: 60 }, (_, i) => { const from = Math.floor(chance() * 6000), end = from + 300 + Math.floor(chance() * 1500), again = end + 200 + Math.floor(chance() * 4000); return ["r" + i, 0, "build", 0, 0, [from, WORKING, end, CLOSED, again, WORKING, again + 900, CLOSED]]; });
  const streams = new Streams(new Film(told({ sessions })));
  for (let second = 0; second < 14_000; second += 61) { const there = streams.there(second); assert.equal(new Set(there.map((one) => one.piece.lane)).size, there.length, "two in one lane"); }
});

test("P45 what one has chosen has its life on the scale of time, also a task of one moment and one that nobody has begun", async () => {
  const { lifeOf } = await import("../web/shelf.js"), states = ["waiting", "ready", "doing", "verify", "landing", "held", "done", "dropped"], [waiting, ready, doing, verify, , held, done, dropped] = states.keys();
  const life = (track, second = 1000) => lifeOf(track, states, second, true).map(({ phase, from, to }) => [phase, from, to].filter((one) => one !== undefined).join(" "));
  assert.deepEqual(life([-1, waiting, 40, ready, 100, doing, 160, verify, 200, doing, 230, verify, 260, done]), ["rests 0 100", "works 100 160", "tested 160 200", "works 200 230", "tested 230 260", "done 260"]);
  assert.deepEqual(life([10, ready, 100, doing, 160, held, 300, doing], 200), ["rests 10 100", "works 100 160", "stands 160 200"], "nothing of what comes later");
  assert.deepEqual(life([50, doing, 50, done]), ["works 50 50", "done 50"]);
  assert.deepEqual(life([5, waiting]), ["rests 5 1000"]);
  assert.deepEqual(life([5, waiting, 60, dropped]), ["rests 5 60"]);
  assert.deepEqual(lifeOf([0, 1, 30, 2, 60, 3], ["starting", "working", "waiting", "closed"], 100, false).map(({ phase }) => phase), ["works", "asks"], "a session that waits has asked somebody");
});
