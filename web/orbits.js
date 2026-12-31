import { Rows, SUN } from "./beads.js";
import { chanceOf } from "./disc.js";
import { isTold, liesAt, seenBy } from "./space.js";
import { KINDS, TONE, TONES } from "./shade.js";

const TURN = 2 * Math.PI, STRIDE = 16, NOBODY = [], LEAST = 16;
const MISSED = 20 * 60_000; // ms after which one who was lost counts as gone
/** What the light of a planet says about who is there. */
export const CODE = { rest: 0, works: 1, waits: 2, helps: 3, idle: 4, visit: 5 };
const CODES = { working: CODE.works, waiting: CODE.waits, held: CODE.waits, blocked: CODE.helps, lost: CODE.helps, visited: CODE.visit }, FIRST = [CODE.helps, CODE.visit]; // what counts more than a question of his that is still open
/** Whoever made it goes around it nearest, and those who judged it further out. */
const JUDGES = new Set(["test", "verify", "review"]);
const isNearer = (a, b) => JUDGES.has(a.session.role) - JUDGES.has(b.session.role) || a.second - b.second;

/**
 * Everybody who ever worked, as a planet: around the star of his task, or, without one, around the middle of his zone. A place belongs to a pair of session and task and is
 * kept for good, so that whoever has done his work stays with it. Every orbit has its own size, tilt, way, speed and beginning, taken from the names of the two. In a row:
 * the star or -1, how far out, from which second on, whether it is a shadow; angle at the beginning, turn in a second, how flat, which way it lies; model, what his light says now and said
 * before, since when; how much of him is lit, size, zone, a number of his own.
 */
export class Orbits {
  rows = new Rows(STRIDE);
  all = [];
  /** Who is there now, by name: {session, state, since, body, place, at, x, y}, AT being the place in space and X, Y that on the screen. */
  people = new Map();
  #byTask = new Map();
  #byName = new Map();
  /** For each further post that somebody holds, his shadow in the zone of that post. */
  #shadows = new Map();
  #taken = 0;
  #stars = 0;
  #pairs = 0;
  #names = 0;
  #from = 0;
  #to = 0;
  #second = 0;
  #lit = false;
  get count() { return this.all.length; }
  fresh() { const range = [this.#from, this.#to]; this.#from = this.#to = 0; return range; }
  /** Everything is new to whoever draws. */
  renew() { [this.#from, this.#to] = [0, this.rows.length]; }
  #touch(index) { const at = STRIDE * index; [this.#from, this.#to] = this.#from === this.#to ? [at, at + STRIDE] : [Math.min(this.#from, at), Math.max(this.#to, at + STRIDE)]; }

  #place(film, s, task, from = s.track[0]) {
    const own = this.#byName.get(s.name) ?? [], home = task && film.tasks.get(task);
    if ((task && !home) || own.some((one) => one.task === task)) return;
    const isLead = s.role === "lead" || (!home && s.zone < 0), key = task ?? (isLead ? SUN : "zone/" + film.zones[s.zone]), hasStar = home || isLead, around = this.#byTask.get(key) ?? [], name = s.name + " " + (task ?? ""), chance = (what) => chanceOf(name + what), layer = around.length;
    const far = hasStar ? 1.95 + 2 * (1 - Math.exp(-0.34 * layer)) + 0.2 * chance("far") : 0.42 + 0.6 * chance("far"), days = hasStar ? 17 + 9 * Math.min(5, layer) : 75;
    const one = { name: s.name, model: s.model, task, from, layer, far, angle: TURN * chance("begins"), turn: ((chance("way") < 0.5 ? -1 : 1) * TURN) / (days * (0.75 + 0.6 * chance("speed"))), flat: hasStar ? 0.22 + 0.62 * chance("tilt") : 0.5 + 0.2 * chance("tilt"), node: hasStar ? TURN * chance("lies") : 0.7 * (chance("lies") - 0.5),
      place: isLead ? film.zones.length : home ? home.place : s.zone, index: this.all.length, code: CODE.rest };
    this.all.push(one);
    around.push(one);
    own.push(one);
    this.#byTask.set(key, around);
    this.#byName.set(s.name, own);
    // who has taken a task leaves the place that he had without one
    if (task && own[0] !== one && !own[0].task) { own[0].from = Infinity; this.rows.data[STRIDE * own[0].index + 2] = 1e9; this.#touch(own[0].index); }
    this.rows.add(-1, far, from, 0, one.angle, one.turn, one.flat, one.node, s.model && film.models.includes(s.model) ? TONES.length + Math.min(KINDS - 1, film.models.indexOf(s.model)) : TONE.soft, 0, 0, 0, 1, 0.8 + 0.45 * chance("size"), one.place, chance("own"));
    this.#touch(one.index);
    if (hasStar) { const star = this.#starOf?.(key) ?? -1; this.rows.data[STRIDE * one.index] = star; if (star < 0) this.rows.data[STRIDE * one.index + 2] = 1e9; }
  }
  #starOf;
  /** Those who have come since: each with every task that he had in hand, and whoever never had one with his zone. */
  #meet(film) {
    const pairs = film.pairs.slice(this.#pairs).sort(isNearer);
    this.#pairs = film.pairs.length;
    for (const { session, task, second } of pairs) this.#place(film, session, task, second);
    for (; this.#names < film.names.length; this.#names++) { const session = film.sessions.get(film.names[this.#names]); if (!session.jobs.length) this.#place(film, session); }
  }
  /** Whoever holds a post in another zone too has a shadow there, as long as he holds it and is there at all. */
  #shade(film, people) {
    if (this.#taken !== film.taken) {
      this.#taken = film.taken;
      for (const session of film.sessions.values()) for (const post of session.posts) {
        const key = [session.name, post.zone, post.role].join(), known = this.#shadows.get(key);
        if (known) known.to = post.to;
        else if (post.zone >= 0 && post.zone !== session.zone) this.#shadows.set(key, this.#cast(film, session, post));
      }
    }
    for (const one of this.#shadows.values()) {
      const isThere = one.from <= this.#second && this.#second < one.to && people.has(one.name), at = STRIDE * one.index + 2;
      if (one.isThere === isThere) continue;
      one.isThere = isThere;
      this.rows.data[at] = isThere ? one.from : 1e9;
      this.#touch(one.index);
    }
  }
  #cast(film, { name, model }, { zone, role, from, to }) {
    const chance = (what) => chanceOf(name + " " + role + what), one = { name, model, from, to, role, isShadow: true, layer: 0, far: 0.5 + 0.55 * chance("far"), angle: TURN * chance("begins"), turn: ((chance("way") < 0.5 ? -1 : 1) * TURN) / (75 * (0.75 + 0.6 * chance("speed"))), flat: 0.5 + 0.2 * chance("tilt"), node: 0.7 * (chance("lies") - 0.5), place: zone, index: this.all.length, code: CODE.rest };
    this.all.push(one);
    this.rows.add(-1, one.far, 1e9, 1, one.angle, one.turn, one.flat, one.node, model && film.models.includes(model) ? TONES.length + Math.min(KINDS - 1, film.models.indexOf(model)) : TONE.soft, CODE.idle, CODE.idle, 0, 1, 1.1, zone, chance("own"));
    this.#touch(one.index);
    return one;
  }
  get hasShadows() { return this.#shadows.values().some((one) => one.isThere); }
  around(task) { return (this.#byTask.get(task) ?? NOBODY).filter((one) => one.from <= this.#second); }
  /** The place of NAME, at TASK if one is given, otherwise where he was last. */
  of(name, task) { return this.#byName.get(name)?.findLast((one) => one.from <= this.#second && (!task || one.task === task)); }

  /** Brings the table to the moment of VIEW. */
  sync(view) {
    const { film, beads, scene, seconds } = view, { data } = this.rows;
    this.#second = scene.second;
    this.#starOf = (task) => beads.indexOf(task);
    this.#meet(film);
    // stars get their number when they are first seen, the planets around them theirs with it
    for (; this.#stars < beads.count; this.#stars++) for (const one of this.#byTask.get(beads.tasks[this.#stars].id) ?? NOBODY) {
      this.rows.data[STRIDE * one.index] = this.#stars;
      this.rows.data[STRIDE * one.index + 2] = one.from;
      this.#touch(one.index);
    }
    const asks = new Set(view.asked.map((q) => q.from)), there = new Map();
    for (const { session, state, since } of scene.people.values()) {
      if (state === "lost" && view.at - since > MISSED) continue;
      const body = this.of(session.name, film.jobAt(session, scene.second)) ?? this.of(session.name);
      if (!body) continue;
      const known = this.people.get(session.name) ?? {};
      there.set(session.name, Object.assign(known, { session, state, since, body, place: body.place }));
      this.#say(body, FIRST.includes(CODES[state]) ? CODES[state] : asks.has(session.name) ? CODE.waits : CODES[state] ?? CODE.idle, seconds);
    }
    for (const [name, one] of this.people) if (there.get(name)?.body !== one.body) this.#say(one.body, CODE.rest, seconds);
    this.people = there;
    for (const one of there.values()) { one.at = this.place(one.body, view); [one.x, one.y] = seenBy(view.eye, ...one.at); }
    this.#shade(film, there);
    if (data !== this.rows.data) this.renew();
  }
  #say(one, code, seconds) {
    if (one.code === code) return;
    const at = STRIDE * one.index;
    this.rows.data.set([code, one.code, seconds], at + 9);
    one.code = code;
    this.#touch(one.index);
  }
  /** Those whom IS picks stay bright, the others step back; without it all of them shine. */
  light(is) {
    if (!is && !this.#lit) return;
    this.#lit = Boolean(is);
    for (const one of this.all) this.rows.data[STRIDE * one.index + 12] = !is || is(one) ? 1 : 0;
    this.renew();
  }
  /** Where in space a planet stands: the same sums as in the shader. */
  place(one, view) {
    const { beads, spots, cam, flow } = view, star = this.rows.data[STRIDE * one.index], angle = one.angle + one.turn * flow, home = spots[one.place];
    const [x, y, z] = star >= 0 ? beads.placeOf(star, view) : home ? [home.x, home.y, home.z] : [-1e6, -1e6, 0], away = star >= 0 ? beads.radiusOf(star, view) * one.far + 1.6 / cam.k : Math.max(LEAST, home?.edge ?? 0) * one.far;
    if (star < 0 && home) return liesAt(home.body ?? home, [Math.cos(angle), Math.sin(angle), 0.12 * Math.sin(angle + 9 * one.node)].map((value) => (value * away) / home.grain));
    const u = Math.cos(angle) * away, v = Math.sin(angle) * one.flat * away, c = Math.cos(one.node), s = Math.sin(one.node);
    return [x + u * c - v * s, y + u * s + v * c, z + Math.sin(angle) * Math.sqrt(1 - one.flat * one.flat) * away];
  }
  /** The planet that one sees at the point PX, PY of the screen. */
  at(px, py, view) {
    let found, least = 8;
    for (const one of this.all) {
      if (one.from > this.#second || (one.isShadow && !one.isThere) || !(view.shown(one.place) > 0.5) || (one.task && !view.scene.bodies.has(one.task))) continue;
      const at = this.place(one, view), [x, y] = seenBy(view.eye, ...at), d = Math.hypot(x - px, y - py);
      if (d < least && isTold(view.eye, at[2])) [least, found] = [d, one];
    }
    return found;
  }
}
