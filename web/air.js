import { Rows } from "./beads.js";
import { LINE, SPOT } from "./light.js";
import { HALT } from "./flights.js";
import { TONE } from "./shade.js";
import { along, seenBy, wayOn } from "./space.js";

const LASTS = 1.5, TAIL = 0.4, YOUNG = 180, SEEN = 40, STEP = 900, SHORT = 170; // the first two in lengths of a flight, then seconds, seconds, ms, and px
const eased = (e) => { const x = Math.min(1, Math.max(0, e)); return x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) ** 2; };

/** A bow over the straight way from A to B on the screen, always on the same side of whoever sets out, so that the way back lies beside the way there. */
const bow = (ax, ay, bx, by, high = 0.27) => [ax, ay, ax + (bx - ax) / 3 - (by - ay) * high, ay + (by - ay) / 3 + (bx - ax) * high, ax + (2 * (bx - ax)) / 3 - (by - ay) * high, ay + (2 * (by - ay)) / 3 + (bx - ax) * high, bx, by];
/**
 * What TASK needs, what that needs in turn, and what waits for it: pairs {from, to, away}, from what comes first to what comes after, AWAY saying how many steps they lie from it.
 * NEEDS gives what a task needs, NEXT what waits for it. The nearest come first, and never more than MOST.
 */
export function chainOf(task, needs, next, most = 60) {
  const found = [], seen = new Set([task]);
  for (const [way, isBack] of [[needs, true], [next, false]]) {
    for (let row = [task], away = 1; row.length && away <= 6; away++) {
      const beyond = [];
      for (const id of row) for (const other of way(id)) {
        found.push(isBack ? { from: other, to: id, away } : { from: id, to: other, away });
        if (!seen.has(other)) { seen.add(other); beyond.push(other); }
      }
      row = beyond;
    }
  }
  return found.sort((a, b) => a.away - b.away).slice(0, most);
}

/** The light between the stars: who talked with whom of late, what still waits for an answer, and what depends on what for the star that one looks at. Written anew for each picture as two short lists. */
export class Air {
  lines = new Rows(20); spots = new Rows(8);
  /** A line along WAY (space.js) from the share FROM of it to the share TO. */
  #line(way, from, to, width, tone, alpha, kind) { this.lines.add(...way.points, from, to, width, tone, kind, alpha, way.seed, way.broad); }
  #turns = new Map();
  clear() { this.#turns.clear(); }
  /** Somebody has taken a step: his light swells for a moment. */
  turn(name, now) { this.#turns.set(name, now); }

  gather(view, now, isFlat = false) {
    this.lines.clear();
    this.spots.clear();
    const { orbits: { people }, colors: { isDark }, near, scene } = view, k = view.cam.k, dim = (place) => view.shown(place), held = 1 - 0.75 * view.dim, between = (a, b) => view.wayOf(a, b);
    for (const { a, b, n, age } of view.traces) {
      const from = people.get(a), to = people.get(b), isMine = near?.kind === "session" && (a === near.id || b === near.id), alpha = from && to ? Math.min(dim(from.place), dim(to.place)) : 0, young = Math.exp(-age / SEEN);
      if (alpha < 0.02 || (!isMine && young < 0.04)) continue;
      this.#line(between(from, to), 0, 1, isMine ? 1.6 : 1.1, TONE.ai, alpha * (isMine ? 0.75 : held * (isDark ? 0.30 : 0.36) * young * Math.min(1, 0.6 + 0.1 * n)), LINE.steady);
    }
    // a message at which one points in a list: light goes from who spoke to who heard it, also when one of them has ended since
    const seat = (name) => { const one = people.get(name) ?? view.orbits.of(name); return !one || one.at ? one : view.standing(view.orbits.place(one, view), one.place); };
    for (const [from, to] of view.lit?.said ?? []) {
      const a = seat(from), b = seat(to);
      if (a && b && a !== b) this.#line(between(a, b), 0, 1, 1.9, TONE.ai, Math.max(dim(a.place), dim(b.place)), LINE.flow);
    }
    // a question that nobody has answered: as long as it is young, a thread leads to whom it was put
    for (const { from, to, second } of view.asked) {
      const a = people.get(from), b = people.get(to), isMine = near?.kind === "session" && (near.id === from || near.id === to);
      if (!a || !b || a === b) continue;
      const shown = (isMine ? 1 : held * 0.62 * Math.min(1, Math.max(0, (YOUNG - scene.second + second) / 90))) * Math.min(dim(a.place), dim(b.place));
      if (shown > 0.02) this.#line(between(a, b), 0, 1, isMine ? 1.7 : 1.2, TONE.warn, shown, LINE.flow);
    }
    // two who talk in turns are tied by both of their ways as long as it goes on
    for (const { from, to } of view.talking) {
      const a = people.get(from), b = people.get(to), isMine = near?.kind === "session" && (near.id === from || near.id === to), shown = a && b && a !== b ? (isMine ? 0.9 : held * 0.5) * Math.min(dim(a.place), dim(b.place)) : 0;
      if (shown > 0.02) for (const [one, other] of [[a, b], [b, a]]) this.#line(wayOn(view.eye, bow(one.x, one.y, other.x, other.y)), 0, 1, 1.3, TONE.ai, shown, LINE.flow);
    }
    // what is kept back stands where it was stopped; the way that lies before it is only faint
    for (const { from, aim } of view.halted) {
      const a = people.get(from), b = aim.session ? people.get(aim.session) : this.#zoneAt(view, aim.zone ?? view.film.zones.length);
      if (!a || !b || a === b) continue;
      const shown = held * Math.max(dim(a.place), dim(b.place)), way = between(a, b), [x, y] = along(way, HALT);
      if (shown < 0.02) continue;
      this.#line(way, 0, HALT, 1.4, TONE.bad, 0.55 * shown, LINE.steady);
      this.#line(way, HALT, 1, 1, TONE.soft, 0.4 * shown, LINE.dashed);
      this.spots.add(x, y, 13 * k ** 0.4, SPOT.glow, TONE.bad, 0.8 * shown, 0, 0);
      this.spots.add(x, y, 3 * k ** 0.5, SPOT.body, TONE.bad, shown, 0, 0);
    }
    this.#chain(view, dim);
    for (const [name, since] of this.#turns) {
      const one = people.get(name), e = (now - since) / STEP;
      if (e >= 1) this.#turns.delete(name);
      else if (one) this.spots.add(one.x, one.y, (7 + 11 * eased(e)) * k ** 0.4, SPOT.glow, TONE.ai, 0.75 * (1 - e) * dim(one.place), 0, 0);
    }
    if (isFlat) this.#messages(view, dim);
  }

  #zoneAt(view, place) { const spot = view.spots[place]; return spot && view.standing([spot.x, spot.y, spot.z], place); }

  /**
   * What depends on what, for one star: light flows along the arcs from what comes first to what comes after. Beside a star that stands alone they only set out in the direction of the others, which are far
   * away and stand by name on its card.
   */
  #chain(view, dim) {
    const { chain, chained, beads, scene, star, close, cam: { k } } = view, near = star ? close : 0;
    for (const { from, to, away } of chain) {
      if (!scene.bodies.has(from) || !scene.bodies.has(to)) continue;
      const [i, j] = [beads.indexOf(from), beads.indexOf(to)];
      if (i < 0 || j < 0) continue;
      const [[ax, ay, one], [bx, by, two]] = [i, j].map((n) => seenBy(view.eye, ...beads.placeOf(n, view)));
      if (!one || !two) continue;
      const far = Math.hypot(bx - ax, by - ay) || 1, [cut, end] = [[i, one], [j, two]].map(([n, large]) => Math.min(0.4, (1.5 * beads.radiusOf(n, view) * large + 3) / far));
      const isMine = from === star || to === star, seen = near ? Math.max(1 - near, Math.min(dim(beads.placeIn(i)) + dim(beads.placeIn(j)), 1)) : Math.min(dim(beads.placeIn(i)), dim(beads.placeIn(j)), 1), alpha = chained * seen * (isMine ? 1 : 1 - near) * 0.95 / away ** 1.4;
      const part = 1 - near * (1 - Math.min(1, SHORT / far)), first = to === star ? Math.max(cut, 1 - end - part) : cut, last = from === star ? Math.min(1 - end, cut + part) : 1 - end;
      if (alpha > 0.02) this.#line(wayOn(view.eye, bow(ax, ay, bx, by, 0.13)), first, last, away === 1 ? 1.9 : 1.2, from === star || (away === 1 && to !== star) ? TONE.good : TONE.ai, alpha, near < 0.5 || !isMine ? LINE.flow : from === star ? LINE.leaves : LINE.comes);
    }
  }

  /** The messages on their way for a picture that the graphics chip doesn't draw; there they follow from the clock (light.js). */
  #messages(view, dim) {
    const { flights: { actors, mail, log, duration }, orbits, beads } = view, dark = view.colors.isDark, k = view.cam.k;
    const mark = (actor) => {
      const one = orbits.people.get(actor.id) ?? orbits.of(actor.id), place = actor.zone < 0 ? view.film.zones.length : actor.zone, star = beads.indexOf(actor.id);
      return one?.body ? one : one ? view.standing(orbits.place(one, view), one.place) : star >= 0 ? view.standing(beads.placeOf(star, view), place) : this.#zoneAt(view, place);
    };
    for (const batch of [log, mail]) for (let i = batch.start; i < batch.end; i++) {
      const { data } = batch.rows, at = 8 * i, from = data[at + 2], to = data[at + 3], tone = data[at + 4], whole = data[at + 6] || 1, weight = data[at + 7], e = (view.at - batch.times[i]) / (duration * 1000), a = mark(actors[from]), b = from === to ? a : mark(actors[to]);
      if (!a || !b) continue;
      const shown = Math.max(dim(a.place), dim(b.place));
      if (from !== to && e < 1 + TAIL) {
        const way = view.wayOf(a, b), head = whole * eased(e);
        this.#line(way, whole * eased(e - TAIL), head, (dark ? 2.6 : 2.2) * (1 + 0.4 * weight), tone, shown, LINE.comet);
        if (e < 1) this.spots.add(...along(way, head).slice(0, 2), 2.4 * k ** 0.5, SPOT.body, tone, shown, 0, 0);
        if (e < 1) continue;
      }
      const out = batch === log ? e / 0.56 : from === to ? e / LASTS : (e - 1) / (LASTS - 1);
      if (out < 1 && whole === 1) this.spots.add(b.x, b.y, (6 + 6 * out) * k ** 0.5, SPOT.ring, tone, shown * (1 - out) ** 2, 1, 0);
    }
  }
}
