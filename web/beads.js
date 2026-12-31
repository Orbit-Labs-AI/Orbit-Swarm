import { natureOf, strayOf } from "./disc.js";
import { isTold, liesAt, seenBy } from "./space.js";

const STRIDE = 16;
/** The state of a star whose task is no longer there. */
export const GONE = 7;
/** The star in the middle has no task: it stands for the lead, and everything goes around it. */
export const SUN = "";
const LEAD = 8, ELSEWHERE = [-1e6, -1e6, 0], MOST = 5;
const ringsIn = ({ returns = 0 }) => Math.min(MOST, returns);

/** A list of numbers that is written anew for each picture and keeps its memory. */
export class Rows {
  constructor(stride) { this.stride = stride; this.data = new Float32Array(stride * 64); this.length = 0; }
  clear() { this.length = 0; }
  /** One row, as many numbers as it is wide. */
  add(...row) {
    if (this.length + this.stride > this.data.length) { const more = new Float32Array(2 * this.data.length); more.set(this.data); this.data = more; }
    for (let i = 0; i < this.stride; i++) this.data[this.length + i] = row[i];
    this.length += this.stride;
  }
}

/**
 * Every task as a star in its galaxy, at a place that it keeps for good; here only those are touched that change their state. In a row: where in the plane of its galaxy it stands (3), how much room it has; since when it changes, for how long, when it was
 * finished as one looked, the second at which it was done; the place of its cluster, its state before and now, how much of it is lit; its pace, its axis, its size, how often it came back.
 */
export class Beads {
  rows = new Rows(STRIDE);
  tasks = [];
  /** Whether any of them has come back. */
  hasRings = false;
  #places = new Map();
  #from = 0;
  #to = 0;
  #lit = [];
  /** STANDS gives the place of a task in its galaxy, SIZEOF its size, S to XL, if anybody has said one. */
  constructor(stands = () => [0, 0, 0, 1], sizeOf = () => undefined) { Object.assign(this, { stands, sizeOf }); }
  get count() { return this.tasks.length; }
  fresh() { const range = [this.#from, this.#to]; this.#from = this.#to = 0; return range; }
  indexOf(id) { return this.#places.get(id) ?? -1; }

  /** Gives every body the look that SCENE tells, within MS from NOW (in seconds). */
  sync(scene, now, ms) {
    const { data } = this.rows;
    for (const body of scene.bodies.values()) {
      const i = this.#places.get(body.task.id) ?? this.#add(body);
      if (this.placeIn(i) !== body.place) this.#shift(i, body, now);
      if (this.stateOf(i) !== body.state || this.ringsOf(i) !== ringsIn(body)) this.#send(i, body, now, ms);
    }
    for (const [id, i] of this.#places) if (id !== SUN && !scene.bodies.has(id) && this.stateOf(i) !== GONE) this.#send(i, { state: GONE, since: 0 }, now, ms);
    if (data !== this.rows.data) this.all();
  }
  /** Everything is new to whoever draws. */
  all() { this.#from = 0; this.#to = this.rows.length; }
  /** A task that belongs to another cluster now goes out here and lights up there: no star flies from one to the other. */
  #shift(i, { task, place, state }, now) {
    const at = STRIDE * i;
    this.rows.data.set([...this.stands(task), now, 0.9], at);
    this.rows.data.set([place, GONE, state], at + 8);
    this.#touch(at);
  }
  /** The galaxies have been laid out anew: every star learns where it stands. */
  settle() {
    this.tasks.forEach((task, i) => { if (task.id !== SUN) this.rows.data.set(this.stands(task), STRIDE * i); });
    this.all();
  }
  /** The sun, in the PLACE behind all zones, as long as there is a lead. */
  sun(place, isThere, now) {
    const i = this.#places.get(SUN) ?? this.#add({ task: { id: SUN }, place }), at = STRIDE * i, { data } = this.rows, state = isThere ? LEAD : GONE;
    if (data[at + 8] === place && data[at + 10] === state) return;
    data.set([now, 0.9], at + 4);
    data.set([place, data[at + 10], state], at + 8);
    this.#touch(at);
  }
  #touch(at) { [this.#from, this.#to] = this.#from === this.#to ? [at, at + STRIDE] : [Math.min(this.#from, at), Math.max(this.#to, at + STRIDE)]; }
  #add({ task, place }) {
    const i = this.tasks.push(task) - 1, [u, v, h, room] = task.id === SUN ? [0, 0, 0, 1] : this.stands(task);
    this.#places.set(task.id, i);
    this.rows.add(u, v, h, room, 0, 0.001, 0, 0, place, GONE, GONE, 1, ...natureOf(task.id, this.sizeOf(task.id), 0), 0);
    return i;
  }
  #send(i, { state, since, worked, returns = 0 }, now, ms) {
    const { data } = this.rows, at = STRIDE * i, e = this.#share(i, now);
    data.set([now, Math.max(0.001, ms / 1000)], at + 4);
    data.set([since, data[at + 8], e > 0.5 ? data[at + 10] : data[at + 9], state], at + 7);
    if (state !== GONE) data.set([natureOf(this.tasks[i].id, this.sizeOf(this.tasks[i].id), worked)[2], ringsIn({ returns })], at + 14);
    this.hasRings ||= returns > 0;
    this.#touch(at);
  }
  /** It was finished as one looked: it has its moment. */
  flare(id, now) { const i = this.indexOf(id); if (i >= 0) { this.rows.data[STRIDE * i + 6] = now; this.#touch(STRIDE * i); } }
  /** Those of IDS stay bright, the others step back; nothing lets all of them shine. */
  light(ids) {
    const next = ids ? [...ids].map((id) => this.indexOf(id)).filter((i) => i >= 0) : [];
    for (const i of this.#lit) { this.rows.data[STRIDE * i + 11] = 0; this.#touch(STRIDE * i); }
    if (ids && !this.#lit.length) for (let i = 0; i < this.count; i++) this.rows.data[STRIDE * i + 11] = 0;
    for (const i of next) { this.rows.data[STRIDE * i + 11] = 1; this.#touch(STRIDE * i); }
    if (Boolean(ids) !== Boolean(this.#lit.length)) this.all();
    this.#lit = next;
  }
  #share(i, now) { const { data } = this.rows, at = STRIDE * i; return 1 - (1 - Math.min(1, Math.max(0, (now - data[at + 4]) / data[at + 5]))) ** 4; }
  /** Where in space a star is now in the picture of VIEW: {flow, sway, spots}; far outside when its cluster isn't in it. */
  placeOf(i, { flow, sway, spots }) {
    const own = spots[this.placeIn(i)], spot = own?.body ?? own, { data } = this.rows, at = STRIDE * i; // the stars of a module stand in the galaxy of its zone
    if (!spot) return ELSEWHERE;
    const [x, y, z] = liesAt(spot, [data[at], data[at + 1], data[at + 2]]), [dx, dy] = strayOf(data[at + 12], data[at + 13], flow);
    return [x + sway * dx, y + sway * dy, z];
  }
  /** How large it is there, SIZES being those of a star of middle size by its state. */
  radiusOf(i, { sizes }) { return sizes[this.stateOf(i)] * this.rows.data[STRIDE * i + 14]; }
  /** The place of the cluster in which it stands: that of a zone or of a module in one. */
  placeIn(i) { return this.rows.data[STRIDE * i + 8]; }
  stateOf(i) { return this.rows.data[STRIDE * i + 10]; }
  ringsOf(i) { return this.rows.data[STRIDE * i + 15]; }
  doneAt(i) { return this.rows.data[STRIDE * i + 7]; }
  isLit(i) { return this.rows.data[STRIDE * i + 11] > 0; }
  /** The star that one sees at the point PX, PY of the screen, or close beside it, in one of the clusters that are SHOWN: {index, away}, AWAY counted from its rim in pixels. */
  at(px, py, view, shown = () => true) {
    let index = -1, least = 9;
    for (let i = 0; i < this.count; i++) {
      if (this.stateOf(i) === GONE || !shown(this.placeIn(i))) continue;
      const at = this.placeOf(i, view), [x, y, large] = seenBy(view.eye, ...at), away = Math.hypot(x - px, y - py) - this.radiusOf(i, view) * large;
      if (away < least && isTold(view.eye, at[2])) [index, least] = [i, away];
    }
    return index < 0 ? undefined : { index, away: least };
  }
}
