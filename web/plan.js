import { chanceOf } from "./disc.js";
import { depthIn, spanOf } from "./space.js";

const TURN = 2 * Math.PI, GOLDEN = Math.PI * (3 - Math.sqrt(5));
const BODY = 7, LEAD = 24, HOME = 16; // how large a session is, how large the lead, and how far from the middle of a zone those circle at least who have no star of their own (orbits.js)
const LARGEST = 30, APIECE = 45, USUAL = 1110, FEW = 5, SMALLEST = 1.5, LEAST = 3.8, APART = 9, WIDEST = 90, MARGIN = 12, UNDER = 10;
/** How flat a zone with others in it is seen: all of them lie in one plane, in which they are laid out as circles. */
export const FLAT = 0.66;
const PLATE = [1, 0, FLAT, 0], ROUND = [1, 0, 1, 0];
const SEAT = 300, WAYS = 24, ROOMY = 1.2; // how large the seat of a zone is that one stands in, in how many directions a place is looked for, and by how much one sees it smaller there to have its names in the seat too
/** How far apart two stars stand at most when one looks at their zone, in px. */
export const GRAIN = 74;

/** How far from the middle the N-th lead sits: the first one is the sun. */
export const sunny = (n) => (n > 0 ? 22 + 8 * Math.sqrt(n) : 0);
/** So many zones side by side all have their names; where there are more, only so many of them do. */
const NAMED = 20, LOUD = 14;
/** Those of ZONES that keep their names to themselves because too many lie side by side: all but the ones with the most to do, as WORK tells it by their id. */
export function quietOf(zones, work) {
  const crowds = [...Map.groupBy(zones, (zone) => zone.parent).values()].filter((beside) => beside.length > NAMED), byWork = (a, b) => b.n - a.n || (a.id < b.id ? -1 : 1);
  return new Set(crowds.flatMap((beside) => beside.map(({ id }) => ({ id, n: work(id) })).sort(byWork).slice(LOUD).map(({ id }) => id)));
}
/** How far from its middle the light and the people of a zone reach whose outermost star is this far out. */
export const reachOf = (zone, edge) => (zone.isLead ? Math.max(LEAD, sunny(zone.people - 1) + BODY) : Math.max(1.02 * edge + (edge && 4), zone.people ? HOME + BODY : 12));
/** How far the plate of NODE reaches in the direction [ux, uy]. */
const spread = (node, ux, uy) => node.reach * spanOf(node.lean ?? (node.disc ? PLATE : ROUND), ux, uy);
/** The radius of the circle that a plate of the radius R takes in the plane of the zone around it, and how far down it reaches there. */
const inPlane = (r, lean = ROUND) => ({ reach: r * Math.max(spanOf(lean, 1, 0), spanOf(lean, 0, 1) / FLAT), foot: (r * spanOf(lean, 0, 1)) / FLAT });

/** ZONES as a tree: each with `parts`, the zones that lie directly in it. Whose `parent` isn't among them stands at the top. */
export function treeOf(zones) {
  const all = new Map(zones.map((zone) => [zone.id, { ...zone, parts: [] }])), tops = [];
  for (const zone of all.values()) (all.get(zone.parent)?.parts ?? tops).push(zone);
  return tops;
}
/** On which stretch of a way that goes U each step it is nearer than W to X. */
const stretch = (u, x, w) => (Math.abs(u) < 1e-9 ? (Math.abs(x) < w ? [-Infinity, Infinity] : [1, 0]) : u > 0 ? [(x - w) / u, (x + w) / u] : [(x + w) / u, (x - w) / u]);
const ALONE = [{ x: 0, y: 0 }];
/**
 * How far A has to go from the middle in the direction [U, V] until it leaves all of PLACED alone, circles and names, by GAP: past every stretch of the way on which it would lie on one of them. What consists
 * of several circles names them as its `leaves`, each from the middle of the whole.
 */
function clear(a, placed, u, v, gap) {
  const taken = [], box = (x, y, w, h) => {
    const [a, b] = stretch(u, x, w), [c, d] = stretch(v, y, h);
    if (Math.max(a, c) < Math.min(b, d)) taken.push([Math.max(a, c), Math.min(b, d)]);
  };
  const half = gap / 2, own = a.leaves ?? ALONE;
  for (const b of placed) {
    for (const m of own) for (const n of b.leaves ?? ALONE) {
      const x = b.x + n.x - m.x, y = b.y + n.y - m.y, far = (m.reach ?? a.reach) + (n.reach ?? b.reach) + gap, along = u * x + v * y, across = x * x + y * y - along * along;
      if (across < far * far) { const h = Math.sqrt(far * far - across); taken.push([along - h, along + h]); }
    }
    if (b.w) for (const { x, y, reach = a.reach } of own) box(b.x - x, b.y + b.low - y, b.w + reach + half, b.h + reach + half);
    if (a.w) for (const { x, y, reach = b.reach } of b.leaves ?? ALONE) box(b.x + x, b.y + y - a.low, a.w + reach + half, a.h + reach + half);
    if (a.w && b.w) box(b.x, b.y + b.low - a.low, a.w + b.w + half, a.h + b.h + half);
  }
  let way = 0;
  for (const [from, to] of taken.sort((one, two) => one[0] - two[0])) if (from < way + 1e-9 && to > way) way = to;
  return way;
}
/** The smallest circle around all circles of LIST, near enough: its middle goes towards whatever is farthest, in ever smaller steps. */
function around(list) {
  let x = 0, y = 0;
  for (let step = 1; ; step++) {
    let far = -1, most;
    for (const one of list) { const d = Math.hypot(one.x - x, one.y - y) + one.reach; if (d > far) [far, most] = [d, one]; }
    if (step === 40) return { x, y, reach: far };
    const d = Math.hypot(most.x - x, most.y - y) || 1e-9;
    x += ((most.x - x) / d) * (far / (step + 1)) * Math.min(1, d / most.reach);
    y += ((most.y - y) / d) * (far / (step + 1)) * Math.min(1, d / most.reach);
  }
}
/** The widest hole between circles of LIST that lie side by side: the longest line of the shortest net that ties all of them together. */
function holeIn(list) {
  const waiting = list.slice(1).map((one) => ({ one, far: Infinity }));
  let widest = 0;
  for (let last = list[0]; waiting.length;) {
    for (const each of waiting) each.far = Math.min(each.far, Math.hypot(each.one.x - last.x, each.one.y - last.y) - each.one.reach - last.reach);
    const next = waiting.reduce((a, b) => (b.far < a.far ? b : a));
    widest = Math.max(widest, next.far);
    last = next.one;
    waiting.splice(waiting.indexOf(next), 1);
  }
  return widest;
}
/**
 * A zone together with the zones in it as one disc, for grains of this size: in the middle its own stars, around them its parts, the largest first, each where it comes nearest to them. Whoever stands in the
 * zone sees it fill his SEAT, so the names of the parts keep clear of each other however small all of it is from far. Places are counted from the middle of the disc: `own` is that of its own stars.
 * A part that was there BEFORE stays on its side, and new ones come after them.
 */
export function nest(zone, grain, seat = SEAT, before) {
  const stars = reachOf(zone, grain * zone.wide), { reach, foot: own_ } = inPlane(stars, zone.lean), [least, foot] = zone.feet?.[1] ? zone.feet.map((one) => (1.08 * grain * one) / FLAT) : [own_, own_], hasStars = zone.wide > 0 || zone.people > 0;
  if (!zone.parts?.length) return { ...zone, reach, foot, least, stars, own: [0, 0], parts: [] };
  const own = { x: 0, y: 0, reach: hasStars ? reach : 0, foot: hasStars ? foot : 0, w: 0, h: 0, low: 0 }, turn = TURN * chanceOf(zone.id + " parts");
  const stood = before?.places, from = stood?.get(zone.id), sides = new Map(zone.parts.filter(({ id }) => from && stood.has(id)).map(({ id }) => { const { disc } = stood.get(id), x = disc.x - from.x, y = (disc.y - from.y) / FLAT; return [id, { angle: Math.atan2(y, x), far: Math.hypot(x, y) }]; }));
  const farOf = ({ id }) => sides.get(id)?.far ?? Infinity, byPlace = (a, b) => (farOf(a) === farOf(b) ? 0 : farOf(a) - farOf(b));
  const parts = zone.parts.map((part) => nest(part, grain, seat, before)).sort((a, b) => byPlace(a, b) || b.reach - a.reach || (a.id < b.id ? -1 : 1));
  const lay = (scale) => {
    const placed = own.reach ? [own] : [];
    for (const [i, part] of parts.entries()) {
      const h = (part.name.h * scale + part.foot - part.least) / 2, one = { ...part, w: (part.name.w * scale) / 2, h, low: part.least + UNDER * scale + h }, gap = (APART * scale) / 2 + 0.6 * grain;
      const side = sides.get(part.id), angles = side ? TURNS.map((by) => side.angle + by) : Array.from({ length: WAYS }, (_, k) => turn + i * GOLDEN + (k * TURN) / WAYS);
      let best = Infinity;
      for (const [k, angle] of angles.entries()) {
        const u = Math.cos(angle), v = Math.sin(angle), way = clear(one, placed, u, v, gap), cost = side ? way * (1 + 0.3 * Math.abs(TURNS[k])) : way;
        if (cost < best - 1e-6) { best = cost; Object.assign(one, { x: way * u, y: way * v }); }
      }
      placed.push(one);
    }
    return { disc: around(leavesOf(placed)), placed };
  };
  const leavesOf = (placed) => placed.flatMap((one) => (one.leaves ?? [{ x: 0, y: 0, reach: one.reach, foot: one.foot }]).map((leaf) => ({ ...leaf, x: one.x + leaf.x, y: one.y + leaf.y })));
  const scaleOf = ({ disc }) => Math.max((ROOMY * disc.reach) / seat, grain / GRAIN);
  let found = lay(0);
  for (let round = 0, scale = 0; round < 6 && Math.abs(scaleOf(found) / scale - 1) > 0.02; round++) found = lay((scale = scaleOf(found)));
  const { disc, placed } = found, inside = placed.filter((one) => one !== own).map((one) => ({ ...one, x: one.x - disc.x, y: one.y - disc.y }));
  const leaves = leavesOf(placed).map((leaf) => ({ ...leaf, x: leaf.x - disc.x, y: leaf.y - disc.y }));
  return { ...zone, reach: disc.reach, foot: Math.max(...leaves.map(({ y, foot }) => y + foot)), least: Math.max(...leaves.map(({ y, foot }) => y + foot)), hole: holeIn(leaves), leaves, stars: hasStars ? stars : 0, own: [-disc.x, -disc.y], parts: inside };
}

/** The way A has to go to leave B alone is written here, so that hundreds of thousands of looks leave nothing behind. */
const by = { x: 0, y: 0, far: 0 };
const longer = (x, y) => { const far = Math.hypot(x, y); if (far > by.far) { by.x = x; by.y = y; by.far = far; } };
/** The plate of NODE, MORE px larger than it is, out of a rectangle given by its middle and half its sides. WAY -1 moves the rectangle instead. */
function plateFromBox(node, more, bx, by_, w, h, way = 1) {
  const dx = node.x - bx, dy = node.y - by_, px = Math.max(-w, Math.min(w, dx)), py = Math.max(-h, Math.min(h, dy)), far = Math.hypot(dx - px, dy - py);
  if (far >= node.reach * (node.whole ?? 1) + more) return; // names keep clear of the last star too
  if (far > 0.01) { const r = spread(node, (dx - px) / far, (dy - py) / far) * (node.whole ?? 1) + more; if (far < r) longer((way * (dx - px) * (r - far)) / far, (way * (dy - py) * (r - far)) / far); }
  else if (w - Math.abs(dx) < h - Math.abs(dy)) longer(way * Math.sign(dx || 1) * (w - Math.abs(dx) + spread(node, 1, 0) + more), 0);
  else longer(0, way * Math.sign(dy || 1) * (h - Math.abs(dy) + spread(node, 0, 1) + more));
}
function boxFromBox(ax, ay, aw, ah, bx, by_, bw, bh) {
  const x = aw + bw - Math.abs(ax - bx), y = ah + bh - Math.abs(ay - by_);
  if (x > 0 && y > 0) if (x < y) longer(Math.sign(ax - bx || 1) * x, 0); else longer(0, Math.sign(ay - by_ || 1) * y);
}
/** A field with its name away from another one with its name: the longest of the four ways. */
function apart(a, b, gap) {
  by.far = 0;
  const dx = a.x - b.x, dy = a.y - b.y, far = Math.hypot(dx, dy) || 0.01, ux = dx / far, uy = dy / far, near = far > a.reach + b.reach + gap ? 0 : (a.disc || b.disc ? 1 : BESIDE) * (spread(a, ux, uy) + spread(b, ux, uy)) + gap - far, half = gap / 2;
  if (near > 0) longer(ux * near, uy * near);
  plateFromBox(a, half, b.x, b.y + b.low, b.w, b.h);
  plateFromBox(b, half, a.x, a.y + a.low, a.w, a.h, -1);
  boxFromBox(a.x, a.y + a.low, a.w + half, a.h, b.x, b.y + b.low, b.w, b.h);
  return by.far > 0;
}
const BESIDE = 0.94; // two galaxies may lie a little before and behind each other at their edges, never on a name
const EVEN = 0.4, WORTH = 1.35, STRIP = 86, TURNS = [0, 0.15, -0.15, 0.3, -0.3, 0.5, -0.5];
/** Lets the fields settle: they are drawn to the middle by PULL, push each other away, and stay inside, beside what else stands there. The lead keeps the middle, and everybody gives way to him. True when all have their room. */
function settle(nodes, { width, height, blocks, middle, isFree }, gap, rounds, pull = 0) {
  const lead = isFree ? undefined : nodes.find((one) => one.isLead);
  if (lead) [lead.x, lead.y] = middle;
  const across = nodes.map((a) => spread(a, 1, 0) * (a.whole ?? 1)), tall = nodes.map((a) => spread(a, 0, 1) * (a.whole ?? 1));
  if (nodes.some((a, i) => 2 * (Math.max(across[i], a.w) + MARGIN) > width || tall[i] + Math.max(tall[i], a.low + a.h) + 2 * MARGIN > height)) return false;
  for (let round = 0; round < rounds; round++) {
    let worst = 0;
    for (const a of nodes) if (a.skew) { const by = a.skew * (a.y - height / 2); a.low = a.hangs + by / 2; a.h = a.name.h && a.high + Math.abs(by) / 2; }
    const own = pull * Math.max(0, 1 - round / (0.7 * rounds));
    if (own) for (const a of nodes) if (a !== lead) { a.x += (middle[0] - a.x) * own * a.pull; a.y += (middle[1] - a.y) * own * a.pull * (width / height); }
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      if (!apart(a, b, gap)) continue;
      const share = a === lead ? 0 : b === lead ? 1 : b.reach / (a.reach + b.reach); // the smaller one gives way
      a.x += by.x * share; a.y += by.y * share; b.x -= by.x * (1 - share); b.y -= by.y * (1 - share);
      worst = Math.max(worst, by.far);
    }
    for (const [i, a] of nodes.entries()) if (a !== lead) {
      for (const [x, y, w, h] of blocks) {
        by.far = 0;
        plateFromBox(a, MARGIN, x + w / 2, y + h / 2, w / 2, h / 2);
        boxFromBox(a.x, a.y + a.low, a.w, a.h, x + w / 2, y + h / 2, w / 2 + MARGIN, h / 2 + MARGIN);
        if (by.far) { a.x += by.x; a.y += by.y; worst = Math.max(worst, by.far); }
      }
      const side = Math.max(across[i], a.w) + MARGIN, top = tall[i] + MARGIN, below = Math.max(tall[i], a.low + a.h) + MARGIN;
      const x = Math.min(width - side, Math.max(side, a.x)), y = Math.min(height - below, Math.max(top, a.y));
      worst = Math.max(worst, Math.abs(x - a.x), Math.abs(y - a.y));
      a.x = x;
      a.y = y;
    }
    if (worst < EVEN && !own) return true;
  }
  return false;
}

const allTasks = ({ all: tasks, parts = [] }) => parts.reduce((n, part) => n + allTasks(part), tasks);
/** A measure of a disc with grains of this size, which was laid out for a smaller and a larger one. */
const between = ({ at }, [small, large], grain) => small + ((large - small) * (grain - at[0])) / (at[1] - at[0]);
/** How far a zone reaches with grains of this size, which are NEAR times as large where it lies; one with others in it as its disc does. */
const reachIn = (n, grain) => (n.disc ? Math.max(4, n.near * between(n.disc, n.disc.reach, grain)) : reachOf(n, grain * n.near * n.wide));
/** Where the name of a zone hangs: right below its lowest star, which lies now higher and now lower as the galaxy turns. LOW is the middle of all that its name may take, H half as high as that. */
function hang(n, grain, focal) {
  // a side that leans towards the eye is seen a little larger, and so reaches lower
  const size = 1.02 * grain * n.near, nearer = n.feet?.[1] ? 1 + Math.max(0, (size * n.feet[1] * n.lean[3]) / n.lean[2] / focal) : 1, [least, most] = n.disc ? [1, 1].map(() => FLAT * n.near * between(n.disc, n.disc.foot, grain)) : n.feet?.[1] ? [size * n.feet[0], Math.max(size * n.feet[1] * nearer, n.people ? 12 : 0)] : new Array(2).fill(n.isLead ? 20 : 12 * n.near);
  n.high = n.h = n.name.h ? (n.name.h + most - least) / 2 : 0;
  n.hangs = n.low = n.name.h ? (least + most + n.name.h) / 2 + UNDER : most;
  // and the farther from the middle of the picture it lies, the farther that side is drawn outwards or inwards
  n.skew = n.feet?.[1] ? (size * n.feet[1] * n.lean[3]) / n.lean[2] / focal : 0;
}
const SIDES = [0, 0.5, 0.25, 0.75, 0.125]; // from where each search sets out: whoever makes more of them finds at least what fewer would have found
const THOROUGH = { starts: 5, shakes: 9 }, QUICK = { starts: 4, shakes: 2 }, BRIEF = { starts: 2, shakes: 0 }, MANY = 24; // from so many on less has to do, or the page would stand still for a third of a second
/** Everybody of NODES to where he was BEFORE, and who is new to where most room is. */
function stand(nodes, { width, height, blocks, middle: [mx, my] }, { places }) {
  const stood = nodes.filter(({ id }) => places.has(id)), between = (value, from, size) => Math.max(0, from - value, value - from - size);
  for (const n of stood) { const { disc } = places.get(n.id); [n.x, n.y] = [disc.x, disc.y]; }
  for (const n of nodes) if (!places.has(n.id)) {
    let most = -Infinity;
    for (let k = 0; k < 60; k++) {
      const far = 0.5 * Math.sqrt(k / 60), x = mx + far * width * Math.cos(k * GOLDEN), y = my + far * height * Math.sin(k * GOLDEN);
      const free = Math.min(x, width - x, y, height - y, ...blocks.map(([left, top, w, h]) => Math.hypot(between(x, left, w), between(y, top, h))), ...stood.map((one) => Math.hypot(one.x - x, one.y - y) - one.reach));
      if (free > most) { most = free; Object.assign(n, { x, y }); }
    }
    stood.push(n);
  }
}
/**
 * The fields in this room with grains as large as fit, or nothing when even the smallest don't: they lie loosely at first, grow until nobody can give way any more, are shaken, and grow again. Who has been
 * there BEFORE begins where he stood and only gives way.
 */
function pack(zones, room, { starts, shakes }, before) {
  // in a larger window all of it may be larger, but never so large that the stars stand far apart and have their names from far
  const roomy = Math.max(1, Math.min(room.width, 1.6 * room.height) / USUAL) ** 0.55, most = Math.min(APIECE, roomy * (LARGEST + 2.4 * Math.max(0, FEW - zones.length))), largest = before && room.isFree ? Math.min(most, before.due) : most; // a few zones may fill the room that there is; a picture that may grow downwards has no reason to spread
  const nodes = zones.map((z) => ({ ...z, w: z.name.w / 2, h: z.name.h / 2, pull: z.isLead ? 2.5 : 1 }));
  // what belongs together lies nearer together than what doesn't: between two zones is a fifth more room than in the widest hole in one of them
  let gap = APART;
  const focal = depthIn(room), size = (grain) => { for (const n of nodes) { n.reach = reachIn(n, grain); hang(n, grain, focal); } gap = Math.max(APART, ...nodes.map(({ disc }) => (disc ? 1.2 * between(disc, disc.hole, grain) : 0))); };
  const keep = () => nodes.map(({ x, y }) => [x, y]), back = (places) => places.forEach(([x, y], i) => Object.assign(nodes[i], { x, y }));
  const rank = nodes.map((_, i) => i).sort((a, b) => (nodes[b].isLead ? Infinity : allTasks(nodes[b])) - (nodes[a].isLead ? Infinity : allTasks(nodes[a]))), [mx, my] = room.middle;
  let best, seed = 7;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  const grow = (from, places, step) => {
    let grain = from;
    for (; step > 1.012 && grain < largest;) {
      const next = Math.min(largest, grain * step);
      size(next);
      if (settle(nodes, room, gap, step > 1.05 ? 50 : 110)) [grain, places] = [next, keep()];
      else { back(places); step = 1 + (step - 1) / 2; }
    }
    if (!best || grain > best.grain) best = { grain, places };
  };
  if (before) {
    size(SMALLEST);
    stand(nodes, room, before);
    if (settle(nodes, room, gap, 260)) grow(SMALLEST, keep(), 1.14);
  } else for (let start = 0; start < starts; start++) {
    rank.forEach((i, k) => { const far = 0.42 * Math.sqrt(k / nodes.length), a = k * GOLDEN + SIDES[start] * TURN; nodes[i].x = mx + far * room.width * Math.cos(a); nodes[i].y = my + far * room.height * Math.sin(a); });
    size(SMALLEST);
    if (settle(nodes, room, gap, 260)) grow(SMALLEST, keep(), 1.14);
  }
  if (!best) return undefined;
  for (let shake = 0; !before && shake < shakes && best.grain < largest; shake++) {
    back(best.places);
    if (shake % 2) { const i = Math.floor((chance() + 0.5) * nodes.length), j = Math.floor((chance() + 0.5) * nodes.length), [a, b] = [nodes[i], nodes[j]]; [a.x, a.y, b.x, b.y] = [b.x, b.y, a.x, a.y]; }
    else for (const n of nodes) { n.x += 90 * chance(); n.y += 90 * chance(); }
    size(best.grain);
    if (settle(nodes, room, gap, 120)) grow(best.grain, keep(), 1.05);
  }
  size(best.grain);
  back(best.places);
  if (room.isFree) { // nothing below it: everything rises until it lies close
    const lowest = () => Math.max(...nodes.map((n) => n.y + n.low + n.h));
    for (let step = 90, last = lowest(), round = 0; step > 3 && round < 60; round++) {
      for (const n of nodes) n.y -= step;
      if (settle(nodes, room, gap, 120) && lowest() < last - 1) { last = lowest(); best.places = keep(); } else { back(best.places); step /= 2; }
    }
  } else for (let step = 24; step > 3 && gap < roomy * WIDEST;) {
    if (settle(nodes, room, gap + step, 120, 0.02)) { gap += step; best.places = keep(); }
    else { back(best.places); step /= 2; }
  }
  back(best.places);
  return { grain: best.grain, nodes };
}
/** Where nothing else fits: a cell for each, below what else stands there, and in each cell as much as goes in. */
function cells(zones, { width, height, blocks }) {
  const top = Math.max(0, ...blocks.filter(([x, , w]) => x < width / 2 || w > width / 2).map(([, y, , h]) => y + h)), right = Math.min(width, ...blocks.filter(([x]) => x > width / 2).map(([x]) => x)), high = height - top;
  const columns = Math.max(1, Math.round(Math.sqrt((zones.length * right) / high))), rows = Math.ceil(zones.length / columns), w = right / columns, h = high / rows;
  const nodes = zones.map((z, i) => ({ ...z, name: { w: Math.min(z.name.w, w - 6), h: z.name.h }, x: w * (i % columns + 0.5) })).map((n, i) => ({ ...n, w: n.name.w / 2, h: n.name.h / 2, top: top + h * Math.floor(i / columns) }));
  const room = Math.max(4, (Math.min(w, h - Math.max(...nodes.map((n) => 2 * n.h)) - UNDER) - 8) / 2), most = Math.max(...nodes.map((n) => (n.disc ? reachIn(n, 1) : n.near * n.wide)), 1), grain = Math.min(LARGEST, Math.max(0.4, (room - 14) / most));
  return { grain, nodes: nodes.map((n) => { const one = { ...n, reach: Math.min(room, reachIn(n, grain)), y: n.top + room + 4 }; hang(one, grain, depthIn({ width, height })); return one; }) };
}

/**
 * Where the galaxies lie, as one sees them from far: ZONES are {id, parent, tasks, wide, lean, near, people, name: {w, h}}: how many stars each will hold at most in this record and how many grains it reaches with nine in ten of them, so that nothing
 * moves while it plays, how much farther the last ones stand (whole), how far below its middle the lowest is (feet), how its plane is seen, and how much larger than others it looks because it lies nearer. BLOCKS [x, y, w, h] are taken by something else. A height that is free grows until the grains can be told apart. A zone that lies in
 * another one belongs to its disc, and the grains are of one size everywhere, so that whoever comes nearer sees the same picture enlarged. Whoever looks on keeps his bearings: with the picture BEFORE, {grain, height, last, places: its
 * nodes by their id}, everything stays about where it was, unless the grains would become much larger by a new order (WORTH). Each node says where its middle is and, as `disc` {x, y, reach}, what it takes with everything in
 * it; SEAT is how large that is for whoever stands in it. `hasParts` says that zones lie in it.
 */
export function arrange(zones, { width, height, isFree = false, blocks = [], middle = [width / 2, height / 2], seat = SEAT, before }) {
  const byId = new Map(zones.map((z) => [z.id, z])), own = zones.map((z) => ({ near: 1, ...z })), isNested = treeOf(own).length < own.length, room = { width, height, isFree, blocks, middle };
  const lay = (before) => {
    const tops = treeOf(own.map((z) => ({ ...z, all: z.tasks })));
    for (const top of tops) if (top.parts.length) (function flat(zone) { zone.name = { w: zone.name.w, h: zone.name.h / FLAT }; zone.parts.forEach(flat); })(top);
    let at = [3, 14], found;
    for (let round = 0; round < 3; round++) { // the first two only look for the grain around which the discs have to be right
      const inTwo = (top) => { const two = at.map((grain) => nest(top, grain, seat, before)); return { at, ...Object.fromEntries(["reach", "foot", "hole"].map((name) => [name, two.map((one) => one[name])])) }; };
      found = place(tops.map((top) => (top.parts.length ? { ...top, lean: undefined, feet: undefined, name: byId.get(top.id).name, disc: inTwo(top) } : top)), room, isNested && round < 2 ? BRIEF : tops.length > MANY ? QUICK : THOROUGH, before);
      if (!isNested || !found) break;
      at = [0.85 * found.grain, 1.15 * found.grain];
    }
    return found && { ...found, tops };
  };
  // a search from scratch takes several times as long, so it is only made when the grains have become clearly smaller than the last one would give now
  const tasks = 1 + zones.reduce((n, zone) => n + zone.tasks, 0), due = before?.last ? before.last.grain * Math.sqrt(before.last.tasks / tasks) : before?.grain, calm = before && lay({ ...before, due });
  const anew = before?.last && calm?.grain * WORTH >= due ? undefined : lay(), isCalm = !anew || calm?.grain * WORTH >= anew.grain, found = isCalm ? calm : anew;
  const nodes = [], put = ({ parts = [], own = [0, 0], x, y, reach, ...zone }, by) => {
    const at = [x + own[0] * by, y + own[1] * by * FLAT];
    nodes.push({ ...byId.get(zone.id), low: zone.low, x: at[0], y: at[1], reach: (zone.stars ?? reach / by) * by, disc: { x, y, reach: reach * (parts.length ? by : 1) }, hasParts: parts.length > 0 });
    for (const part of parts) put({ ...part, x: x + part.x * by, y: y + part.y * by * FLAT }, by);
  };
  for (const n of found.nodes) put({ ...(n.disc ? nest(found.tops.find((top) => top.id === n.id), found.grain, seat, isCalm ? before : undefined) : n), low: n.low, x: n.x, y: n.y }, n.disc ? n.near : 1);
  return { grain: found.grain, height: isFree ? Math.ceil(found.height) : height, nodes, last: anew ? { grain: anew.grain, tasks } : before.last };
}
function place(zones, { width, height, isFree, blocks, middle }, how, before) {
  const least = Math.max(LEAST, Math.min(12, (0.2 * width) / Math.sqrt(zones.reduce((n, z) => n + allTasks(z), 0) || 1))), enough = Math.min(0.92 * least, before ? 0.97 * before.due : Infinity);
  // where the picture has grown downwards already somebody new comes below the others, and rises from there as far as there is room
  const low = Math.max(130, height), was = isFree && before ? before.height : 0;
  let tall = was > low + 1 ? was + (zones.every(({ id }) => before.places.has(id)) ? 0 : STRIP) : low;
  for (let round = 0; round < 14; round++) {
    // as long as all fits into the least height the picture is filled like one that can't grow
    const isGrowing = isFree && tall > low, inside = { width, height: tall, isFree: isGrowing, blocks, middle: isFree ? [width / 2, tall / 2] : middle }, isEnough = !isFree || tall > 2.6 * width || pack(zones, inside, BRIEF, before)?.grain >= enough;
    const found = isEnough && pack(zones, inside, how, before);
    if (found) return { ...found, height: isFree ? Math.max(height, Math.ceil(Math.max(...found.nodes.map((n) => n.y + n.low + n.h)) + MARGIN)) : height };
    if (!isFree) break;
    tall *= before ? 1.06 : 1.18;
  }
  return before ? undefined : { ...cells(zones, { width, height: tall, blocks }), height: tall };
}

/**
 * Places for the names of POINTS, the important ones first. Each point is {x, y, r, w, h, isQuiet}; its name, W wide and H high, stands right of it, or left, below or above, wherever it lies on no other
 * name, on none of BLOCKS, [x, y, width, height], on no other point, and within WIDTH and HEIGHT. Who finds no room, or wants none (no W), is left out,
 * but one that ISSURE stands even over other points; and there are never more than MOST. SIDES remembers where each name stood, by its key, so that it doesn't jump about. DX and DY lead from the point to the upper left corner of its name.
 */
export function tag(points, { width, height, blocks = [], most = 24, sides = new Map() }) {
  const taken = blocks.map(([x, y, w, h]) => [x, y, x + w, y + h]), found = [], named = new Set();
  const lies = ([a, b, c, d], [e, f, g, i], gap = 0) => a < g + gap && c > e - gap && b < i + gap && d > f - gap;
  for (const point of points) {
    if (found.length >= most) break;
    const { x, y, r, w, h, key, isSure } = point;
    if (!w) continue;
    let best;
    const near = 0.7 * r + 4;
    [[r + 7, -h / 2], [-r - 7 - w, -h / 2], [-w / 2, r + 5], [-w / 2, -r - 5 - h], [near, near - 2], [near, -near - h + 2], [-near - w, near - 2], [-near - w, -near - h + 2]].forEach(([dx, dy], side) => {
      const own = [x + dx, y + dy, x + dx + w, y + dy + h];
      if (own[0] < 6 || own[1] < 6 || own[2] > width - 6 || own[3] > height - 6 || taken.some((one) => lies(own, one, 6))) return;
      let cost = [0, 0.4, 0.8, 1.1, 0.5, 0.5, 0.9, 0.9][side] - (sides.get(key) === side ? 1.5 : 0);
      for (const p of points) if (p !== point && lies(own, [p.x - p.r, p.y - p.r, p.x + p.r, p.y + p.r])) cost += isSure ? 20 : Infinity;
      if (cost < (best?.cost ?? (isSure ? Infinity : 4))) best = { cost, side, dx, dy, own };
    });
    if (!best) continue;
    taken.push(best.own);
    named.add(point);
    sides.set(key, best.side);
    found.push({ point, side: best.side, dx: best.dx, dy: best.dy });
  }
  return found;
}
