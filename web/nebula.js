import { chanceOf } from "./disc.js";
import { ZONES } from "./shade.js";
import { clamp, edgeAt, eyeOf, onWay, seenBy, swing } from "./space.js";

/**
 * What shines between the stars. It is drawn from the same law as the places of the tasks, so gas, dust and the countless small stars thicken where work lies and thin out where it ends; and between the zones the
 * web: threads from cluster to cluster, knots where they meet, and voids. Everything is a cloud of points in space, reckoned once and moved by the graphics card.
 */
export const KIND = { gas: 0, old: 1, dust: 2, knot: 3, thread: 4, node: 5, haze: 6 };
const { abs, sqrt, log, cos, sin, min, max, hypot, round, PI, floor } = Math, TURN = 2 * PI;
const OLD = new Set(["core", "heart", "bar", "globe"]);
/** A row of chances that is always the same for the same beginning. */
function dice(from) { let state = (floor(chanceOf(from) * 2 ** 31) | 1) >>> 0; return () => { state = (state + 0x6d2b79f5) >>> 0; let n = Math.imul(state ^ (state >>> 15), 1 | state); n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n; return ((n ^ (n >>> 14)) >>> 0) / 2 ** 32; }; }
const bell = (next) => sqrt(-2 * log(1 - 0.9999 * next())) * cos(TURN * next());

/**
 * The light of one GALAXY in the PLACE of its zone, as lists of PUFFS of gas and dust and SPECKS of starlight. Every star brings its own, so a task more adds light where it stands and changes nothing elsewhere; and where there are only a
 * few, fainter ones that nobody has yet draw the form on, so that one can tell it. In a row: where in its plane (3), with which star it comes; how large, which place, what it is, a chance. PLACEOF says to which
 * cluster a star belongs, a module or the zone.
 */
export function shine(galaxy, place, placeOf = () => place) {
  const n = galaxy.count, puffs = [], specks = [], { form } = galaxy.shape, isLoose = form === "handful", drawn = n && !isLoose ? galaxy.drawnOn(max(n, DRAWN)) : galaxy, all = drawn.count;
  if (!n) return { puffs, specks };
  // the fewer there are, the finer is their light, so that the form can still be told in it; and it ends not far beyond the last of them
  const fine = isLoose ? 1 : 1 + 2 * max(0, 1 - n / DRAWN), wide = min(drawn.wide, BEYOND * galaxy.wide);
  for (let star = 0; star < all; star++) {
    const { part } = drawn.lanes[star], isOld = OLD.has(part) && !isLoose, isThere = star < n, home = isThere ? placeOf(galaxy.ids[star]) : place, rank = isThere ? star : (star * n) / all, less = isThere ? 1 : 0.6, own = isOld ? KIND.old : KIND.gas;
    // each kind of light has chances of its own, so that more or less of one moves nothing of another
    const strew = (list, kind, many, sort, light) => {
      const next = dice(galaxy.id + " " + star + " " + sort), four = () => [next(), next(), next(), next()];
      for (let i = floor(many * less + next()); i > 0; i--) { const [at, size, chance] = [...light(next, four), next()]; if (at && (isThere || hypot(at[0], at[1]) < wide)) list.push([at[0], at[1], at[2], rank, size, home, kind, chance]); }
    };
    strew(puffs, own, 1.5 * fine, "gas", (next, four) => { const at = drawn.near(star, four(), 1.25); return [at, (isLoose ? 2.3 : isOld ? 1.35 : 1.5) * (0.7 + 0.8 * next()) * (1 + 0.012 * hypot(at[0], at[1])) * fine ** -0.4]; });
    strew(puffs, KIND.dust, 0.95 * fine, "dust", (next, four) => [drawn.dust(star, four()), 0.85 * (0.7 + 0.7 * next()) * fine ** -0.4]);
    if (!isOld) strew(puffs, KIND.knot, 0.16, "knots", (next, four) => [drawn.near(star, four(), 0.7), 0.45 + 0.7 * next()]);
    strew(specks, own, (isLoose ? 34 : isOld ? 15 : 30) * (star + 4) ** -0.25 * fine ** 1.5, "stars", (next, four) => [drawn.near(star, four(), 1 + 1.3 * next() ** 3), next() ** (6 - fine)]);
  }
  { const next = dice(galaxy.id + " halo"), far = max(wide, 3.2); for (let i = 0; i < 8; i++) { const a = TURN * next(), r = far * (0.4 + 0.9 * next()); puffs.push([r * cos(a), r * sin(a), 0.5 * bell(next), min(n - 1, floor((i * n) / 10)), far * (0.5 + 0.5 * next()), place, KIND.haze, next()]); } }
  // from the side one sees the dust of the whole disc as a dark lane before its light
  const { flat } = galaxy.shape;
  if (flat < SIDEWAYS) { const next = dice(galaxy.id + " lane"); for (let i = 0; i < 150; i++) { const a = TURN * next(), r = wide * (0.6 + 0.09 * bell(next)); puffs.push([r * cos(a), r * sin(a), 0.1 * bell(next), min(n - 1, floor((i * n) / 150)), wide * (0.045 + 0.05 * next()), place, KIND.dust, next()]); } }
  // the light of everything that is old gathers in the middle
  const middle = { handful: 0, globe: 0.36, ring: 0.24, flock: 0.15, barred: 0.17, spiral: 0.2 }[form] * wide * (flat < SIDEWAYS ? 1.6 : 1), next = dice(galaxy.id + " middle");
  if (middle) for (let i = 0; i < 9; i++) puffs.push([0.12 * middle * bell(next), 0.12 * middle * bell(next), 0, min(i, n - 1), middle * (0.4 + 0.22 * i), place, KIND.old, next()]);
  return { puffs, specks };
}
const DRAWN = 52, BEYOND = 1.4, SIDEWAYS = 0.34;

/** The nearest neighbours of a set of POINTS [x, y, z]: two are joined unless a third lies between them, as SPREAD tells how wide that is meant. */
function joined(points, spread = 1) {
  const found = [], far = (a, b) => hypot(a[0] - b[0], a[1] - b[1], 0.6 * (a[2] - b[2]));
  for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) { const d = far(points[i], points[j]); if (!points.some((one, n) => n !== i && n !== j && max(far(one, points[i]), far(one, points[j])) < spread * d)) found.push([i, j, d]); }
  return found;
}
/**
 * The web around the clusters HOMES, {x, y, z, r, weight}, in a room {width, height, focal}: ROADS from cluster to cluster and to knots of their own in the space between them, each {from, to, way, strong}, FROM and TO being numbers of homes or -1
 * for a knot. TIED says how much two of them have to do with each other, from 0 to 1: then a road leads between them even where another cluster lies nearer. BENDS gives the way between two.
 */
export function webOf(homes, { width, height, focal }, seed, tied = () => 0, bends) {
  const next = dice(seed + " web"), knots = [], margin = 0.16 * width, all = homes.map(({ x, y, z }) => [x, y, z]), roads = [];
  // knots of their own stand where most room is, also outside the picture, so that threads lead out of it
  const strew = (many, others, room, near, deep) => {
    const found = [];
    for (let i = 0; i < many; i++) {
      let best, most = 0;
      for (let t = 0; t < 14; t++) { const z = -focal * (near + (deep - near) * next()), s = 1 - z / focal, p = [width / 2 + (next() - 0.5) * (width + 2 * margin) * s, height / 2 + (next() - 0.5) * (height + 2 * margin) * s, z], d = min(...[...others, ...found].map((o) => hypot(o[0] - p[0], o[1] - p[1])), 1e4); if (d > most) [best, most] = [p, d]; }
      if (most > room * width) found.push(best);
    }
    return found;
  };
  knots.push(...strew(30, all, 0.07, 0.06, 0.42));
  const points = [...all, ...knots], known = new Set();
  const add = (i, j, strong) => { const key = i < j ? i + " " + j : j + " " + i; if (known.has(key)) return; known.add(key); roads.push({ from: i < all.length ? i : -1, to: j < all.length ? j : -1, a: points[i], b: points[j], strong, way: bends(points[i], points[j], key) }); };
  for (const [i, j] of joined(points)) add(i, j, i < all.length && j < all.length ? 0.55 + 0.45 * tied(i, j) : i < all.length || j < all.length ? 0.4 : 0.26);
  const ties = all.flatMap((_, i) => all.slice(i + 1).map((_, n) => [i, i + 1 + n, tied(i, i + 1 + n)])).filter(([, , much]) => much > 0.45).sort((a, b) => b[2] - a[2]);
  for (const [i, j, much] of ties.slice(0, round(0.9 * all.length))) add(i, j, 0.3 + 0.5 * much);
  // thin threads branch off from one road and lead over to another
  for (let i = 0, many = min(60, roads.length); i < many; i++) {
    const one = roads[floor(next() * many)], a = onWay(one.way, 0.15 + 0.7 * next());
    let b, least = Infinity;
    for (let t = 0; t < 12; t++) { const other = roads[floor(next() * many)], p = onWay(other.way, 0.1 + 0.8 * next()), d = hypot(p[0] - a[0], p[1] - a[1]); if (other !== one && d > 0.05 * width && d < least) [b, least] = [p, d]; }
    if (b && least < 0.3 * width) roads.push({ from: -1, to: -1, a, b, strong: 0.16, isBranch: true, way: bends(a, b, "branch " + i) });
  }
  // far behind it goes on, fainter and finer
  const far = strew(64, [], 0.03, 0.55, 1.3);
  for (const [i, j, d] of joined(far, 1.04)) if (d < 0.5 * width) roads.push({ from: -1, to: -1, a: far[i], b: far[j], strong: 0.2, isFar: true, way: bends(far[i], far[j], "far " + i + " " + j) });
  return { roads, knots };
}
/** Where a THREAD of the road N in the table ROWS runs after the share T of it, for whoever has no graphics card: as threadAt in shade.js, but that it goes to the middle of a galaxy and not to the tip of an arm. */
export function threadAt(rows, n, t, thread) {
  const at = onWay(rows.slice(0, 4).map((row) => row.subarray(4 * n, 4 * n + 3)), t), seed = TURN * rows[2][4 * n + 3], broad = rows[3][4 * n + 3], turn = 2.1 * thread + seed + 2.6 * t, apart = thread ? 1.7 * broad * abs(sin(PI * rows[4][4 * n + 2] * t)) * min(1, 10 * t, 10 * (1 - t)) : 0;
  return swing(t, seed, broad).map((value, i) => at[i] + value + apart * [cos(turn), sin(turn), 0.9 * sin(1.7 * turn)][i]);
}
/** How many threads a road has, and how often they join. */
const threadsOf = ({ isBranch, isFar, strong }) => (isBranch || isFar ? 1 : strong > 0.5 ? 3 : 2), LOBES = (n) => 2 + floor(3 * chanceOf("lobes " + n));
/**
 * What shines on the web. THREADS are the lines of it: which road, which of its threads, how broad, how bright. Along them lie dust and gas, thick here and thin there, and at the knots, where threads join, small clumps. In the rows of dust and gas:
 * how far along, how far aside, at which angle, which thread; how large, minus one minus the road, what it is, a chance.
 */
export function weave({ roads }) {
  const puffs = [], specks = [], threads = [];
  roads.forEach((road, n) => {
    const { way, strong, from, to, isBranch, isFar } = road, next = dice("road " + n), long = hypot(way[3][0] - way[0][0], way[3][1] - way[0][1]), many = threadsOf(road), lobes = LOBES(n), waves = [next(), next(), next()], home = -1 - n, faint = isFar ? 0.5 : 1;
    for (let k = 0; k < many; k++) threads.push([n, k, (isFar ? 7 : 10) * (k ? 0.75 : 1), (k ? 0.62 : 1) * (0.35 + 0.65 * strong), next(), 0, 0, 0]);
    const thick = (t) => 0.5 + 0.5 * sin(TURN * (t * (1.3 + waves[0]) + waves[1])) * sin(TURN * (t * (3.1 + waves[2]) + waves[0])), along = () => { for (let i = 0; i < 6; i++) { const t = next(); if (next() < 0.2 + 0.8 * thick(t)) return t; } return next(); };
    const aside = () => bell(next) * (next() < 0.7 ? 0.1 : 0.6), some = (count, work) => { for (let i = floor(count + next()); i > 0; i--) work(); };
    some(long * (0.06 + 0.12 * strong) * faint, () => puffs.push([along(), 0.5 * aside(), TURN * next(), floor(next() * many), 6 + 12 * next(), home, KIND.thread, next()]));
    // the wide gas in which the threads lie
    some(long * 0.022 * (isBranch || isFar ? 0.5 : 1), () => puffs.push([along(), 1.2 * bell(next), TURN * next(), 0, 34 + 46 * next(), home, KIND.haze, next()]));
    some(long * (0.16 + 0.95 * strong) * faint, () => specks.push([along(), aside(), TURN * next(), floor(next() * many), next() ** 5, home, KIND.thread, next()]));
    for (let j = 1; j < lobes; j++) if (many > 1 || next() < 0.4) {
      const t = j / lobes, size = 0.25 + 0.75 * next();
      for (let i = 0; i < 2; i++) puffs.push([t, 0, 0, 0, (5 + 8 * size) * (1 + 1.6 * i), home, KIND.node, next()]);
      for (let k = 0; k < 7 + 20 * size; k++) specks.push([t + (2.2 * bell(next)) / max(long, 60), 0.2 * size * bell(next), TURN * next(), 0, next() ** 4, home, KIND.node, next()]);
    }
    if (!isBranch) for (const [end, t] of [[from, 0], [to, 1]]) if (end < 0) for (let i = 0; i < 3; i++) puffs.push([t, 0.2 * next(), TURN * next(), 0, 7 + 11 * i, home, KIND.node, next()]);
  });
  return { puffs, specks, threads };
}
/** Rows for the graphics card out of lists of eight numbers. */
export function rowsOf(list) { const rows = new Float32Array(8 * list.length); list.forEach((row, i) => rows.set(row, 8 * i)); return rows; }
const MOST = 384;
const seedOf = (a, b) => chanceOf([a, b].sort().join(" swings ")), broadOf = (a, b) => clamp(0.055 * hypot(b[0] - a[0], b[1] - a[1]), 4, 22);
const MANY = 660; // tasks from which on the sky shines as brightly as it ever does
const FULL = 5.5; // so much light of roads lies on 1,000 pixels at most
const BENDS = 9; // so many bends are tried for each way
const curve = (a, b, [one, two]) => [a, [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) / 3 + one[i]), [0, 1, 2].map((i) => a[i] + (2 * (b[i] - a[i])) / 3 + two[i]), b];
/** The web as the graphics card needs it: where each road runs, and for every two galaxies the handles by which the way between them is bent. */
export class Web {
  count = 0; roads = []; knots = []; calm = 1; lit = 1; /** Counts how often the table of roads has changed. */ turned = 0; #heat = new Map(); #stood = -1;
  ways = Array.from({ length: ZONES }, () => new Float32Array(8 * ZONES));
  rows = Array.from({ length: 5 }, () => new Float32Array(4 * MOST));
  /** Around the SPOTS of the galaxies in the room of PLAN; TIED says how much two of them have to do with each other. */
  lay(spots, plan, tied, tasks = MANY) {
    const homes = spots.filter((spot) => spot && !spot.isModule && spot.place < ZONES), at = (spot) => spot.hub, handles = new Map(), size = Math.min(plan.width, 1.6 * plan.height);
    // each way has a bend of its own, which its name decides, and dips behind the galaxies; of some of them it takes the one that leads past the names and past whoever lies between
    const home = eyeOf({ x: plan.width / 2, y: plan.height / 2, k: 1 }, plan), stops = homes.map((spot) => { const [x, y, large] = seenBy(home, ...at(spot)); return { id: spot.id, x, y, r: spot.isLead ? 14 : spot.galaxy?.wide * spot.grain * large || 14, lean: spot.lean, w: spot.name?.w / 2 || 0, h: spot.name?.h / 2 || 0, low: (spot.low ?? 0) * large }; });
    const across = (way, ends, [seed, broad] = [0, 0]) => {
      let met = 0;
      for (let i = 1; i < 16; i++) {
        const beside = swing(i / 16, seed, broad), [x, y] = seenBy(home, ...onWay(way, i / 16).map((value, n) => value + beside[n]));
        if (plan.blocks?.some(([left, top, w, h]) => x > left - 5 && x < left + w + 5 && y > top - 5 && y < top + h + 5)) met += 3;
        for (const one of stops) {
          if (one.w && abs(x - one.x) < one.w + 5 && abs(y - one.y - one.low) < one.h + 5) met += 3;
          const dx = x - one.x, dy = y - one.y, far = hypot(dx, dy);
          if (!ends.includes(one.id) && far < one.r && far < one.r * edgeAt(one.lean, dx / (far || 1), dy / (far || 1))) met += 1;
        }
      }
      return met;
    };
    const bent = (a, b, key, ends = [], swings) => {
      const long = hypot(b[0] - a[0], b[1] - a[1]) || 1, n = [-(b[1] - a[1]) / long, (b[0] - a[0]) / long], deep = -(0.05 + 0.05 * chanceOf(key + "deep")) * plan.focal - 0.08 * long;
      let best, least = Infinity;
      for (let t = 0; t < BENDS; t++) {
        const side = (what) => 2 * chanceOf(key + what + t) - 1, bow = (0.10 * long + 0.05 * size) * (1 + 0.32 * t), one = side("one") * bow, two = one * 0.35 + 0.65 * side("two") * bow, found = [[n[0] * one, n[1] * one, deep], [n[0] * two, n[1] * two, deep * (0.7 + 0.6 * chanceOf(key + "far"))]], met = across(curve(a, b, found), ends, swings) + 0.4 * t;
        if (met < least) [best, least] = [found, met];
        if (met <= 0.4 * t) break;
      }
      return best;
    };
    for (const [i, a] of homes.entries()) for (const b of homes.slice(i + 1)) {
      const [from, to] = a.id < b.id ? [a, b] : [b, a], seed = seedOf(from.id, to.id), broad = broadOf(at(from), at(to)), [one, two] = bent(at(from), at(to), from.id + " " + to.id, [from.id, to.id], [TURN * seed, broad]);
      handles.set(from.place + " " + to.place, [one, two]);
      this.ways[from.place].set([...one, seed, ...two, broad], 8 * to.place);
      this.ways[to.place].set([...two, seed, ...one, -broad], 8 * from.place);
    }
    const { roads, knots } = webOf(homes.map((spot) => ({ x: spot.hub[0], y: spot.hub[1], z: spot.hub[2] })), plan, homes.map(({ id }) => id).join(" ").length + " " + homes.length, (i, j) => tied(homes[i].place, homes[j].place), (a, b, key) => curve(a, b, bent(a, b, key)));
    this.roads = roads.slice(0, MOST).map((road) => ({ ...road, breadth: broadOf(road.a, road.b) * (road.isBranch ? 0.7 : 1), seed: chanceOf("thread " + road.a.join() + road.b.join()) })).map((road) => {
      const [from, to] = [road.from, road.to].map((n) => homes[n]);
      if (!from || !to) return { ...road, pair: [from, to] };
      const known = handles.get(from.place + " " + to.place), [one, two] = known ?? handles.get(to.place + " " + from.place).toReversed();
      if (from.id > to.id) return { ...road, pair: [to, from], bend: [two, one], seed: seedOf(from.id, to.id), breadth: broadOf(at(from), at(to)), way: curve(at(to), at(from), [two, one]) };
      return { ...road, pair: [from, to], bend: [one, two], seed: seedOf(from.id, to.id), breadth: broadOf(at(from), at(to)), way: curve(at(from), at(to), [one, two]) };
    });
    this.knots = knots;
    const all = this.roads.reduce((sum, { a, b, strong, isFar }) => sum + hypot(b[0] - a[0], b[1] - a[1]) * strong * (isFar ? 0.4 : 1), 0) / ((plan.width * plan.height) / 1000);
    this.calm = min(1, FULL / all);
    // where there is little to show the space around it is not lit as if there were much
    this.lit = min(1, (tasks + 40) / (MANY + 40)) ** 0.32;
    this.count++;
  }
  /** The two handles of the way from A to B, {at, place}: along the road between the galaxies of both, or in one in a bow over its plane. The same sums are in light.js. */
  handles(a, b, spots) {
    const mix = (p, q, u) => p.map((value, i) => value + (q[i] - value) * u);
    if (a.place === b.place) {
      const [c, s, flat, sunk] = spots[a.place]?.lean ?? [1, 0, 1, 0], high = 0.42 * hypot(...a.at.map((value, i) => b.at[i] - value)), up = [s * sunk * high, -c * sunk * high, flat * high];
      return [0.28, 0.72].map((u) => mix(a.at, b.at, u).map((value, i) => value + up[i]));
    }
    const [one, two] = [a, b].map(({ place, at }) => { const spot = spots[place]; return spot ? [spot.x, spot.y, spot.z] : at; }), row = this.ways[a.place];
    return [1 / 3, 2 / 3].map((u, n) => mix(one, two, u).map((value, i) => value + row[8 * b.place + 4 * n + i]));
  }
  /** All of the way from A to B: its four points in space, and between two galaxies how it SWINGS. */
  wayOf(a, b, spots) { const row = this.ways[a.place], at = 8 * b.place; return { points: [a.at, ...this.handles(a, b, spots), b.at], swings: a.place === b.place ? undefined : [TURN * row[at + 3], row[at + 7]] }; }
  /** A message has set out from the zone at the place A to that at B: the road between them glows a little more. */
  warm(a, b) { const key = a < b ? a + " " + b : b + " " + a; this.#heat.set(key, min(1, (this.#heat.get(key) ?? 0) + 0.09)); }
  /** Every road ends where its galaxies stand now, which is reckoned anew only when they have MOVED, and what glows on it fades within PASSED ms. Says whether any still glows. */
  stand(spots, passed, isMoved = true) {
    const left = passed ? Math.exp(-passed / 2600) : 1, isHot = this.#heat.size > 0, glow = ([one, two]) => (one && two && this.#heat.get(one.place < two.place ? one.place + " " + two.place : two.place + " " + one.place)) ?? 0;
    for (const [key, heat] of this.#heat) if (heat * left < 0.01) this.#heat.delete(key); else this.#heat.set(key, heat * left);
    if (isMoved || this.#stood !== this.count) {
      this.#stood = this.count;
      this.roads.forEach((road, n) => {
        const { way, pair = [], bend, strong, seed, breadth } = road, [a, b] = pair.map((one) => one && spots[one.place]), from = a ? [a.x, a.y, a.z] : way[0], to = b ? [b.x, b.y, b.z] : way[3], points = a && b ? curve(from, to, bend) : [from, way[1], way[2], to];
        points.forEach((point, k) => this.rows[k].set([...point, [strong * this.calm * this.lit, glow(pair), seed, breadth][k]], 4 * n));
        this.rows[4].set([a && !a.isLead ? a.place : -1, b && !b.isLead ? b.place : -1, LOBES(n), 0], 4 * n);
      });
      this.turned++;
    } else if (isHot) {
      this.roads.forEach(({ pair }, n) => { if (pair) this.rows[1][4 * n + 3] = glow(pair); });
      this.turned++;
    }
    return this.#heat.size > 0;
  }
}
const DUST = 900, NEARBY = 4400, OLD_STARS = 5000, SMUDGES = 16;
/** All that shines, as two lists for the graphics card: it is reckoned anew only when a galaxy has grown or the web has changed. */
const SHARE = 7; // ms of one picture for new light
export class Glow {
  isOld = true; count = 0; puffs = null; specks = null; threads = null; #past = -1; #known = new Map(); #web; #behind;
  /** The lists for this VIEW. Where many galaxies are new they come within a few pictures, so that none of them is held up for long; ISWHOLE wants all at once. */
  of({ film, galaxies, spots, web, plan, past }, isWhole = false) {
    if (!this.isOld && this.puffs && this.#past === past) return this;
    const known = new Map(), parts = [], began = performance.now();
    let isLate = false;
    if (this.#web?.count !== web.count) this.#web = { count: web.count, ...weave(web) };
    const behind = [plan.width, plan.height, past].join();
    if (this.#behind?.key !== behind) this.#behind = { key: behind, ...this.#beyond(plan, past) };
    parts.push(this.#behind, this.#web);
    galaxies.forEach((galaxy, place) => {
      if (!spots[place]) return;
      const key = [galaxy.count, place, film.cut].join(), old = this.#known.get(galaxy), isKnown = old?.key === key;
      if (!isKnown && !isWhole && performance.now() - began > SHARE) return void (isLate = true);
      const own = isKnown ? old : { key, ...shine(galaxy, place, (id) => film.tasks.get(id)?.place ?? place) };
      known.set(galaxy, own);
      parts.push(own);
    });
    this.#known = known;
    if (isLate) { this.puffs ??= this.specks = this.threads = new Float32Array(0); return this; }
    const puffs = parts.flatMap((one) => one.puffs).sort((a, b) => ORDER[a[6]] - ORDER[b[6]]);
    Object.assign(this, { puffs: rowsOf(puffs), specks: rowsOf(parts.flatMap((one) => one.specks)), threads: rowsOf(this.#web.threads), isOld: false, count: this.count + 1 });
    this.#past = past;
    return this;
  }
  /** What lies far behind everything: faint stars, a few tiny galaxies, and warm ones for the tasks that were finished in the chapters before. */
  #beyond({ width, height, focal }, past) {
    const puffs = [], specks = [], next = dice("beyond"), at = (far) => { const s = 1 + far; return [width / 2 + (next() - 0.5) * 1.12 * width * s, height / 2 + (next() - 0.5) * 1.12 * height * s, -focal * far]; };
    for (let i = 0; i < DUST; i++) specks.push([...at(0.8 + 6 * next()), 0, next() ** 5, -1000, KIND.gas, next()]);
    for (let i = 0; i < min(OLD_STARS, past); i++) specks.push([...at(0.8 + 4 * next()), 0, 0.3 + 0.5 * next() ** 2, -1000, KIND.old, next()]);
    for (let i = 0; i < NEARBY; i++) specks.push([next(), next(), next(), 0, 0.34 + 0.66 * next() ** 3, -2000, next() < 0.25 ? KIND.old : KIND.gas, next()]);
    for (let i = 0; i < SMUDGES; i++) {
      const far = 1.5 + 4 * next(), [x, y, z] = at(far), turn = TURN * next(), long = (2.2 + 4 * next() ** 2) * (1 + far), isWarm = next() < 0.5;
      for (const [by, size] of [[0, 1], [0.55, 0.7], [-0.55, 0.7]]) puffs.push([x + by * long * cos(turn), y + by * long * sin(turn), z, 0, size * long, -1000, isWarm ? KIND.old : KIND.knot, next()]);
    }
    return { puffs, specks };
  }
}
/** What lies before what: the web behind all, then gas, the light of old stars, dust before them, and the bright knots. */
const ORDER = { [KIND.haze]: 0, [KIND.thread]: 0, [KIND.node]: 0, [KIND.gas]: 1, [KIND.old]: 2, [KIND.dust]: 3, [KIND.knot]: 4 };
