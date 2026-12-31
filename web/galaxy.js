import { chanceOf, markOf } from "./disc.js";
import { leanOf, liesAt, seenBy } from "./space.js";

/**
 * The form of a zone and the place of every task in it. The form says how the work hangs together. Its strands are its modules, or, where there are none, the chains of tasks that wait for one another: several of
 * them make a spiral with an arm for each, two that outweigh the others a bar with two arms, a module that goes in rounds or a single long chain a ring around everything else, many short ones a disc of many
 * small pieces, and many tasks of which hardly any waits for another a round cluster. A few are an open handful. On its arm a task lies behind those that came before it, the first at the core.
 *
 * Places are reckoned in grains, in the plane of the galaxy, one after the other in the order in which the tasks came. Each keeps clear of those before it and never moves for one after it.
 */
const TURN = 2 * Math.PI, { sin, cos, tan, log, sqrt, min, max, hypot, atan2, floor, abs, round } = Math;
const TURNS = 48; // so many turns are looked at to find the stars that are the lowest at one of them
const FEW = 8, LEAST = 3, LONG = 4, ENOUGH = 8, WIDE = 0.62, GROWS = 0.6, CELL = 1.6;
export const RIM = 0.75;
/** How far a galaxy of N stars reaches. */
const reach = (n) => WIDE * (n + FEW) ** GROWS;
const holds = (far) => (far / WIDE) ** (1 / GROWS) - FEW;
/** In a round cluster the room of a star grows with its distance from the middle; ROUND tells how far out so many of them come. */
const roomAt = (far) => 0.74 + 0.08 * far, ROUND = [0];
function roundOf(n) {
  for (let far = 0.02 * ROUND.length; ROUND.at(-1) <= n; far += 0.02) ROUND.push(ROUND.at(-1) + (0.02 * TURN * far) / (1.15 * roomAt(far) ** 2));
  let low = 0, high = ROUND.length - 1;
  while (low < high) { const mid = (low + high) >> 1; if (ROUND[mid] < n) low = mid + 1; else high = mid; }
  return 0.02 * low;
}
const noise = (i, n) => { const x = sin(i * 127.1 + n * 311.7) * 43758.5453; return x - floor(x); };
const bell = (a, b) => sqrt(-2 * log(1 - 0.9995 * a)) * cos(TURN * b);

/**
 * The strands of a zone, the longest first: how MANY tasks each has, and in which WAVES they come, how many of them begin at once, how many wait only for those, and so on. TASKS are {id, strand, needs, after}, and whoever needs
 * another one lies on the same strand; AFTER are all for which a task waits, also in its own module.
 */
function strandsOf(tasks) {
  const up = new Map(tasks.flatMap(({ id, strand }) => [[id, id], [strand, strand]])), root = (one) => { while (up.get(one) !== one) one = up.get(one); return one; };
  for (const { id, strand, needs = [] } of tasks) for (const other of [strand, ...needs]) if (up.has(other)) up.set(root(id), root(other));
  const step = new Map();
  for (const { id, needs = [], after = needs } of tasks) step.set(id, 1 + max(0, ...after.map((other) => (up.has(other) && root(other) === root(id) ? step.get(other) ?? 0 : 0))));
  return [...Map.groupBy(tasks, ({ id }) => root(id)).values()].filter((list) => list.length >= LEAST).map((list) => {
    const waves = [];
    for (const { id } of list) waves[step.get(id) - 1] = (waves[step.get(id) - 1] ?? 0) + 1;
    return { many: list.length, waves };
  }).sort((a, b) => b.many - a.many);
}
/** How the tasks of one zone hang together, in the order in which they came. */
export function formOf(tasks, isRound = false) {
  const n = tasks.length, strands = strandsOf(tasks), sizes = strands.map(({ many }) => many), [first = 0, second = 0, third = 0] = sizes, most = min(4, max(2, floor(n / ENOUGH))); // more arms than its tasks can draw nobody could tell
  if (n <= FEW) return { form: "handful", arms: 1 };
  if (isRound) return { form: "ring", arms: 1 };
  if (first < 2 * LONG && sizes.length >= 5) return { form: "flock", arms: 1 };
  if (first < min(2 * LONG, 0.3 * n)) return { form: "globe", arms: 1 };
  if (first >= 3 * second) { // one strand outweighs all others: when its first wave is over, so many lines of work go on side by side in it
    const [begun, ...later] = strands[0].waves, lines = later.length ? later.toSorted((a, b) => a - b)[later.length >> 1] : first, arms = min(lines, most);
    return lines > 4 ? { form: "ring", arms: 1 } : { form: arms === 2 && 3 * begun >= first ? "barred" : "spiral", arms };
  }
  if (sizes.filter((many) => many >= 2 * LONG).length >= 5) return { form: "ring", arms: 1 };
  if (first < 2.5 * LONG && sizes.length >= 5) return { form: "flock", arms: 1 };
  if (second >= 0.55 * first && third <= 0.5 * second) return { form: "barred", arms: 2 };
  return { form: "spiral", arms: max(2, min(most, sizes.filter((many) => many >= LONG && many >= 0.3 * first).length)) };
}
/** Everything about the zone ID that is decided once and kept: its form, how large that is meant, and by its name how it is wound and how it lies in space. */
export function shapeOf(id, tasks, isRound) {
  const chance = (what) => chanceOf(id + " " + what), { form, arms } = formOf(tasks, isRound), n = max(1, tasks.length), many = 12 * 2 ** max(0, round(Math.log2(n / 12))), u = chance("slant44245");
  // from above, at an angle, as most, or from the side; with many stars never quite from there, where they would lie on each other
  const flat = form === "globe" ? 0.86 + 0.1 * u : form === "handful" ? 0.7 + 0.25 * u : u < 0.22 ? 0.9 + 0.3 * u : u < 0.76 ? 0.42 + 0.7 * (u - 0.22) : 0.15 + 0.35 * (u - 0.76) + (n > 150 ? 0.17 : 0);
  return { form, arms, many, way: chance("way") < 0.5 ? 1 : -1, pitch: form === "barred" ? 10 + 5 * chance("pitch") : (arms === 1 ? 9 : 13 + 2 * arms) + 5 * chance("pitch"), phase: TURN * chance("phase"), flat, lies: 1.1 * (chance("lies") - 0.5) * (form === "globe" ? 0.4 : 1), side: chance("side") < 0.5 ? 1 : -1, grain: 1 + 900 * chance("grain") };
}

/** The place of one star: LANE says where it belongs, K the how manieth it is there, A to D are chances, WIDER by how much it strays more than a task does. */
function placeIn(shape, { part, arm = 0, from, angle }, k, [a, b, c, d], wider = 1) {
  const { way, phase, many, arms, grain } = shape, pitch = (shape.pitch * Math.PI) / 180, polar = (far, turn, high) => [far * cos(turn), far * sin(turn), high], thin = 0.16 * bell(c, d) * wider;
  const wound = (far, begin, at, across) => {
    const bend = 0.17 * sin(2.3 * log(far) + grain + 2 * arm), turn = at + way * (log(far / begin) / tan(pitch) + bend);
    return polar(max(0.2, far + across * cos(pitch)), turn - (way * across * sin(pitch)) / far, thin);
  };
  if (part === "core") return polar(0.72 * sqrt(k + 0.35) * (0.8 + 0.4 * a), TURN * b, 0.5 * bell(c, d));
  if (part === "globe") { const all = roundOf(k + 1) * (wider > 1 ? 1.15 : 1), far = all * a ** 0.62; return polar(far, TURN * b, 0.8 * sqrt(max(0, all * all - far * far)) * (2 * c - 1)); }
  if (part === "heart") { const far = 0.6 * sqrt(k + FEW) * (0.72 + 0.36 * a); return polar(far * (wider > 1 ? wider * sqrt(a) : 1), TURN * b, 0.42 * far * bell(c, d)); }
  if (part === "bar") {
    const long = barOf(many), share = min(1, (k + 0.5) / barStars(many)), u = (k % 2 ? 1 : -1) * (1.6 + (long - 1.6) * share ** 0.7) + 0.9 * (a - 0.5), v = max(0.8, 0.15 * long) * bell(b, d) * wider * (1.25 - 0.5 * share);
    return [u * cos(phase) - v * sin(phase), u * sin(phase) + v * cos(phase), 0.3 * bell(c, d)];
  }
  if (part === "ring") {
    const all = 1.05 * reach(many), far = 0.8 * all, lap = max(8, round((TURN * far) / 3.1)), turn = phase + (way * TURN * ((k % lap) + 0.62 * floor(k / lap) + 0.8 * (a - 0.5))) / lap;
    return polar(far * (1 + 0.035 * sin(2 * turn + grain)) + 0.078 * all * bell(b, d) * wider, turn, thin);
  }
  if (part === "piece") { const step = 1.12 * (k + 0.5 + 0.5 * (a - 0.5)), far = from + step * sin(0.36), across = (0.4 + 0.03 * from) * bell(b, d) * wider; return polar(far + across, angle + (way * step * cos(0.36)) / (0.5 * (far + from)), thin); }
  if (part === "between") { const far = reach(arms * k) * (0.35 + 0.75 * sqrt(a)); return polar(far, TURN * b, 1.6 * thin); }
  const inner = shape.form === "barred" ? holds(0.94 * barOf(many)) : 0, far = reach(inner + arms * (k + 0.5)) * (1 + 0.1 * (a - 0.5)), begin = inner ? 0.94 * barOf(many) : reach(0), uneven = inner ? 0 : 0.3 * (noise(grain, arm) - 0.5);
  return wound(far, begin, phase + (TURN * arm) / arms + uneven, (0.24 + 0.058 * far) * bell(b, d) * wider);
}
const barStars = (many) => max(6, 0.24 * many), barOf = (many) => 1 + 1.1 * sqrt(barStars(many));
/** Whoever would stand far outside is drawn in, so that a galaxy ends about where its law says. */
const held = (place, far) => { const own = hypot(place[0], place[1]), to = own > far ? (far + 0.3 * (own - far)) / own : 1; place[0] *= to; place[1] *= to; return place; };
/** On which side of its star the dust lies: at the inner edge of an arm and of a ring, and along a bar. */
const LANES = { arm: -1.35, ring: -1.5, bar: 0.9 };

/** One zone with its stars. */
export class Galaxy {
  /** The place of each star, [u, v, height, how much room it had], and where it belongs. */
  places = []; lanes = []; ids = [];
  wide = 0;
  #index = new Map(); #cells = new Map(); #arms; #counts = { core: 0, heart: 0, bar: 0, ring: 0, between: 0, globe: 0 }; #strands = new Map(); #known = new Set(); #given = []; #pieces = 0; #lowest; #feet = [0, 0];
  constructor(id, shape) { this.id = id; this.shape = shape; this.#arms = new Array(shape.arms).fill(0); }
  /** Where its first arm ends when it reaches FAR out, and how many it has: [far, angle, arms]. What has none ends anywhere at its edge. */
  tipAt(far) {
    const { form, arms, phase, grain } = this.shape;
    if (form !== "spiral" && form !== "barred") return [0.8 * far, phase, 3];
    let last = this.lanes.findLastIndex(({ part, arm }) => part === "arm" && arm === 0);
    if (last < 0) return [0.8 * far, phase, 3];
    const [u, v] = this.places[last], own = hypot(u, v);
    return [0.94 * far, atan2(v, u) + this.wind * log((0.94 * far) / own), arms];
  }
  /** How the threads of its gas run: wound like its arms, around it, or without a direction (grain), as the shader wants it. */
  get wind() { const { form, way, pitch } = this.shape; return form === "spiral" || form === "barred" || form === "flock" ? way / tan(((form === "flock" ? 20 : pitch) * Math.PI) / 180) : 0; }
  get grainOf() { return { ring: 1, globe: 2, handful: 3 }[this.shape.form] ?? 0; }
  has(id) { return this.#index.has(id); }
  indexOf(id) { return this.#index.get(id) ?? -1; }
  /** Whether a place has been kept for ID, of whom only the mark was known until now: then it is his. */
  claim(id) {
    const mark = markOf(id), n = this.#index.get(mark);
    if (n === undefined) return false;
    this.#index.delete(mark);
    this.#index.set(id, n);
    this.ids[n] = this.#given[n].id = id;
    return true;
  }
  get count() { return this.places.length; }
  /** How far out nine in ten of its stars lie: so much room it needs, the last few may stand before or behind others. */
  get broad() { const far = this.places.map(([u, v]) => hypot(u, v)).sort((a, b) => a - b); return far.length ? far[floor(0.9 * (far.length - 1))] + RIM : 0; }

  /** Where the next task belongs. Whoever is TIED to one that is there already, by its STRAND, lies on the same arm behind it; the others keep the arms even. */
  #lane(strand, isTied) {
    const { form, arms, many } = this.shape, n = this.count, counts = this.#counts, take = (part) => ({ part, k: counts[part]++ });
    if (n < FEW || form === "handful") return take("core");
    if (form === "globe") return { part: "globe", k: n };
    if (form === "ring") return isTied || counts.ring < 0.56 * (n - FEW) ? take("ring") : take("heart");
    if (form === "flock") {
      const known = this.#strands.get(isTied ? strand : "free") ?? this.#strands.get("free");
      if (known && (isTied || known.k < 6)) { known.k++; this.#strands.set(strand, known); return { ...known }; }
      const piece = { part: "piece", from: max(1.9, reach(n) * (0.86 + 0.2 * noise(this.shape.grain, n))), angle: this.shape.phase + 2.39996 * this.#pieces++, k: 0 };
      this.#strands.set("free", piece);
      this.#strands.set(strand, piece);
      return { ...piece };
    }
    if (form === "barred" && !isTied && counts.bar < barStars(many)) return take("bar");
    if (!isTied && noise(this.shape.grain + 7, n) < 0.07) return { part: "between", k: this.#arms[0] };
    const arm = (isTied ? this.#strands.get(strand) : undefined) ?? this.#arms.indexOf(min(...this.#arms));
    this.#strands.set(strand, arm);
    return { part: "arm", arm, k: this.#arms[arm]++ };
  }
  /** How far the nearest star is from this place, as far as anybody asks. */
  #room(u, v) {
    const x = floor(u / CELL), y = floor(v / CELL);
    let least = 2 * CELL * CELL;
    for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) for (const [a, b] of this.#cells.get(1000 * i + j) ?? []) least = min(least, (a - u) ** 2 + (b - v) ** 2);
    return sqrt(least);
  }
  add({ id, strand: name }) {
    const strand = markOf(name), n = this.count, lane = this.#lane(strand, this.#known.has(strand)), { grain } = this.shape, wants = (far) => (lane.part === "globe" ? roomAt(far) : lane.part === "core" ? 1.45 : lane.part === "bar" ? 0.86 : 1.02);
    let best, most = -Infinity;
    for (let t = 0; t < 18; t++) {
      const chances = [1, 2, 3, 4].map((c) => noise(grain + n, 5 * t + c)), place = held(placeIn(this.shape, lane, lane.k, chances, 1 + (lane.part === "bar" ? 0.07 : 0.03) * t), 1.03 * reach(n + 1)), room = this.#room(place[0], place[1]) / wants(hypot(place[0], place[1])), worth = min(1, room) - 0.012 * t;
      if (worth > most) [best, most] = [place, worth];
      if (room >= 1) break;
    }
    // where it is crowded each shines a little less, so that they can be told from each other
    best[3] = min(1, this.#room(best[0], best[1]) / 1.15);
    this.#index.set(id, n);
    this.#known.add(strand);
    this.#given.push({ id, strand });
    this.ids.push(id);
    this.places.push(best);
    this.lanes.push(lane);
    const key = 1000 * floor(best[0] / CELL) + floor(best[1] / CELL);
    if (!this.#cells.has(key)) this.#cells.set(key, []);
    this.#cells.get(key).push(best);
    this.wide = max(this.wide, hypot(best[0], best[1]) + RIM);
    this.#lowest = undefined;
    return n;
  }
  /** All that has to be remembered to build it again, without a name in it: its shape, and the marks of who came when on which strand, which is left out where a task began one of its own. */
  get kept() { return { shape: this.shape, given: this.#given.map(({ id, strand }) => [...new Set([markOf(id), strand])]) }; }
  /** The same galaxy with so many stars that its form can be told: behind its own come others that nobody has yet. */
  drawnOn(many) {
    if (this.count >= many) return this;
    const drawn = new Galaxy(this.id, this.shape);
    this.#given.forEach((one) => drawn.add(one));
    for (let i = this.count; i < many; i++) drawn.add({ id: "~" + i, strand: "~" + i });
    return drawn;
  }
  /** How far it reaches when only the first N of its stars are there. */
  wideOf(n) { return n >= this.count ? this.wide : this.wide * (reach(n) / reach(this.count)); }
  /** A place in the light of star N: drawn from the same law as the star itself, only that it strays more. */
  near(n, chances, wider) { return placeIn(this.shape, this.lanes[n], this.lanes[n].k, chances, wider); }
  /** The same on the side on which dust lies there, or nothing where there is none. */
  dust(n, [a, b, c]) {
    const lane = this.lanes[n], side = LANES[lane.part];
    if (!side) return undefined;
    const steady = [a, 0.6, c, 0.25], [u, v] = placeIn(this.shape, lane, lane.k, steady, 0), [x, y] = placeIn(this.shape, lane, lane.k + 0.6, steady, 0), long = hypot(x - u, y - v) || 1, far = hypot(u, v) || 1, wide = lane.part === "bar" ? 0.13 * barOf(this.shape.many) : 0.3 + 0.058 * far;
    if (lane.part === "bar") { const [p, q] = [-sin(this.shape.phase), cos(this.shape.phase)], way = (lane.k % 2 ? 1 : -1) * this.shape.way * side * wide * (0.8 + 0.4 * b); return [u + p * way, v + q * way, 0.1]; }
    const [p, q] = [-(y - v) / long, (x - u) / long], out = p * u + q * v > 0 ? 1 : -1, by = out * side * wide * (0.75 + 0.5 * b);
    return [u + p * by, v + q * by, 0.1];
  }
  /** Those of its stars that are the lowest at one turn or another, as it leans: they tell how far down it reaches however it turns. */
  get lowest() {
    if (!this.#lowest) {
      const [c, s, flat, sunk] = leanOf(this.shape), found = new Set();
      for (let i = 0; i < TURNS; i++) {
        const a = cos((TURN * i) / TURNS), b = sin((TURN * i) / TURNS);
        let best, most = -Infinity;
        for (const place of this.places) { const [u, v, h] = place, y = (a * u - b * v) * s + ((b * u + a * v) * flat - h * sunk) * c; if (y > most) [best, most] = [place, y]; }
        if (best) { found.add(best); this.#feet = i ? [min(this.#feet[0], most), max(this.#feet[1], most)] : [most, most]; }
      }
      this.#lowest = [...found];
    }
    return this.#lowest;
  }
  /** How far below its middle the lowest star is, in grains: at the turn at which that is the least, and at the one at which it is the most. */
  get feet() { return this.lowest.length ? this.#feet : [0, 0]; }
}

/** Where the name of a galaxy hangs on the screen of EYE: right below the lowest star that lies in it or in one of its parts, which it names as `inside`, however they turn. */
export function footOf(spot, eye) {
  let low = -Infinity;
  for (const one of spot.inside ?? [spot]) {
    if (one.isModule) continue;
    if (!one.galaxy?.count) { const [, y, large] = seenBy(eye, one.x, one.y, one.z); low = max(low, y + (one.isLead ? 16 : 12) * large); continue; }
    const share = one.galaxy.wide ? min(1, one.edge / one.grain / one.galaxy.wide) : 1;
    for (const [u, v, h] of one.galaxy.lowest) low = max(low, seenBy(eye, ...liesAt(one, [u * share, v * share, h * share]))[1]);
  }
  return [seenBy(eye, spot.hasParts ? spot.disc.x : spot.x, spot.y, spot.z)[0], low + 4];
}
/** The tasks of each zone of FILM in the order in which they came, each with its strand: its module, or that of the first task before it for which it waits. */
export function worksOf(film) {
  const zones = film.zones.map(() => []), strands = new Map();
  for (const task of [...film.tasks.values()].sort((a, b) => a.n - b.n)) {
    const first = task.module ? undefined : task.needs.map((id) => film.tasks.get(id)).find((one) => one && one.n < task.n && one.zone === task.zone && !one.module), strand = task.module ? "module/" + task.module.id : first ? strands.get(first.id) : task.id;
    strands.set(task.id, strand);
    zones[task.zone]?.push({ id: task.id, strand, needs: task.module ? [] : task.needs, after: task.needs });
  }
  return zones;
}
/** The galaxies of FILM, by the place of their zone; whoever was there BEFORE keeps his shape and all his places. KEPT is what this browser remembers of them (Galaxy.kept), by the mark of their zone: a task that has gone since leaves its
 * place empty, so that nobody behind it moves up. */
export function galaxiesOf(film, before = [], kept = {}) {
  return worksOf(film).map((tasks, place) => {
    const id = film.zones[place], known = before.find((one) => one?.id === id), many = Map.groupBy(tasks, ({ strand }) => strand), most = Math.max(0, ...[...many.values()].map((list) => list.length));
    // a module that goes in rounds makes a ring only where no other outweighs it
    const isRound = [...film.groups.values()].some(({ zone, module }) => zone === place && module.rounds.size > 1 && 2 * (many.get("module/" + module.id)?.length ?? 0) >= most);
    const fits = (one) => one && (one.shape.form !== "handful" || tasks.length <= FEW), left = kept[markOf(id)], own = !known && fits(left) ? left : undefined, galaxy = fits(known) ? known : new Galaxy(id, own?.shape ?? shapeOf(id, tasks, isRound));
    for (const [one, strand = one] of own?.given ?? []) galaxy.add({ id: one, strand });
    for (const one of tasks) if (!galaxy.has(one.id) && !galaxy.claim(one.id)) galaxy.add(one);
    return galaxy;
  });
}
