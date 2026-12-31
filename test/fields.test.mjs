import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { chainOf } from "../web/air.js";
import { hold, leash, lookAt, starSize, wayBetween, zoomAt } from "../web/camera.js";
import { chanceOf, heavy, natureOf } from "../web/disc.js";
import { footOf, Galaxy, shapeOf } from "../web/galaxy.js";
import { arrange, FLAT, quietOf, tag } from "../web/plan.js";
import { deepOf, depthIn, eyeOf, leanOf, liesAt, placedAt, seenBy } from "../web/space.js";

const NAMES = [["PDF", 146, 40], ["Unified Docs, Wiki & Onboarding", 164, 60], ["统计", 146, 40]];
let seed = 11;
const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
/** The zone ID with so many tasks, of which some wait for each other in chains, as a galaxy. */
const zoneOf = (id, tasks, more = {}) => {
  const works = Array.from({ length: tasks }, (_, i) => ({ id: "t" + i, strand: "t" + i })), chains = Math.floor(5 * chanceOf(id + " chains"));
  for (let c = 0; c < chains; c++) for (let i = c; i < tasks * (0.2 + 0.5 * chanceOf(id + c)); i += chains + c) works[i].strand = "chain" + c;
  const shape = shapeOf(id, works), galaxy = new Galaxy(id, shape);
  works.forEach((one) => galaxy.add(one));
  return { id, tasks, people: 1, galaxy, wide: galaxy.broad, whole: galaxy.wide / (galaxy.broad || 1), feet: galaxy.feet, lean: leanOf(shape), near: 1 / (1 - deepOf(id.split(".")[0])), name: { w: 146, h: 40 }, ...more };
};
const grownBy = (zone, tasks) => { const { galaxy } = zone; for (let i = 0; i < tasks; i++) galaxy.add({ id: "more" + galaxy.count, strand: "more" + galaxy.count }); return Object.assign(zone, { tasks: galaxy.count, wide: galaxy.broad, whole: galaxy.wide / (galaxy.broad || 1), feet: galaxy.feet }); };
const LEAD = { id: "", isLead: true, tasks: 0, wide: 0, near: 1, people: 3, name: { w: 64, h: 22 } };
/** N zones with up to so many tasks and some who work there, and the leads. */
const zonesOf = (n, most, people) => Array.from({ length: n }, (_, i) => { const [, w, h] = NAMES[i % 3]; return zoneOf("z" + i, Math.round(most * chance() ** 2), { people: Math.round(people * chance()), name: { w, h } }); }).concat(LEAD);
const ROOMS = {
  "1440": { width: 1220, height: 692, blocks: [[40, 32, 620, 76], [884, 32, 296, 652]], middle: [436, 370] },
  "1920": { width: 1700, height: 872, blocks: [[40, 32, 620, 76], [1364, 32, 296, 832]], middle: [676, 460] },
  "1024": { width: 804, height: 536, blocks: [[28, 32, 620, 76]], isFree: true }, "390": { width: 390, height: 440, isFree: true },
};
/** What one sees of the layout FOUND from CAM, or from far, when every galaxy has turned by TURN: for each node its stars and its name as [x, y, w, h] around its middle. */
function pictureOf(found, room, turn, cam) {
  const plan = { width: room.width, height: found.height }; plan.focal = depthIn(plan);
  const eye = eyeOf(cam ?? { x: plan.width / 2, y: plan.height / 2, k: 1 }, plan), byId = new Map(found.nodes.map((n) => [n.id, n])), seen = new Map();
  const isIn = (one, up) => { for (; one; one = byId.get(one.parent)) if (one === up) return true; return false; };
  const spots = new Map(found.nodes.map((n) => { const [x, y, z] = placedAt(plan, [n.x, n.y], n.near), galaxy = n.galaxy, disc = placedAt(plan, [n.disc.x, n.disc.y], n.near); return [n, { ...n, x, y, z, grain: found.grain, spin: turn, lean: n.lean ?? [1, 0, 1, 0], galaxy, edge: galaxy ? galaxy.wide * found.grain : 0, disc: { x: disc[0], y: disc[1], reach: n.disc.reach / n.near } }]; }));
  for (const [n, spot] of spots) {
    const [x, foot] = footOf({ ...spot, inside: found.nodes.filter((one) => isIn(one, n)).map((one) => spots.get(one)) }, eye);
    seen.set(n, { stars: (n.galaxy?.places ?? []).map((place) => seenBy(eye, ...liesAt(spot, place))).filter(([, , large]) => large), foot, name: [x, foot + (n.isLead ? 10 : 6) + n.name.h / 2, n.name.w / 2, n.name.h / 2] });
  }
  return seen;
}
const lies = ([x, y], [mx, my, w, h], more = 0) => Math.abs(x - mx) < w + more && Math.abs(y - my) < h + more;
const meet = ([a, b, w, h], [x, y, v, g]) => Math.min(w + v - Math.abs(a - x), h + g - Math.abs(b - y));

test("whoever zooms on and on has the star before him at which he points, and arrives at it, in however many steps; from far the picture stays under his hand", () => {
  const size = [1000, 600], star = [612, 287], nearest = 14, room = 420, goal = [430, 320], hand = [640, 250];
  for (const steps of [9, 40, 160]) {
    let cam = { x: 500, y: 300, z: 0, k: 1 };
    const factor = nearest ** (1 / steps), under = ({ x, y, k }) => [(hand[0] - 500) / k + x, (hand[1] - 300) / k + y];
    for (let i = 0; i < steps; i++) {
      const next = zoomAt(cam, size, hand, factor, [1, nearest]), to = lookAt(star, goal, size, next.k), away = Math.hypot(next.x - to.x, next.y - to.y) * next.k, share = Math.min(1, leash(next.k, nearest, room) / (away || 1));
      if (next.k < 2) assert.ok(share === 1 && Math.hypot(...under(next).map((value, n) => value - under(cam)[n])) < 1e-6);
      cam = { ...next, x: to.x + (next.x - to.x) * share, y: to.y + (next.y - to.y) * share };
      const [x, y] = [(star[0] - cam.x) * cam.k + 500, (star[1] - cam.y) * cam.k + 300];
      assert.ok(x > 0 && x < 1000 && y > 0 && y < 600, "at " + cam.k.toFixed(1) + " the star is out of sight");
    }
    const end = lookAt(star, goal, size, nearest);
    for (const name of ["x", "y", "k"]) assert.ok(Math.abs(cam[name] - end[name]) < 1e-3, steps + " steps: " + name + " " + cam[name] + " instead of " + end[name]);
  }
});

test("a window that is a little higher or lower never shows much smaller galaxies", () => {
  for (const width of [390, 852]) {
    const zones = Array.from({ length: 8 }, (_, i) => zoneOf(i === 1 ? "z0.part" : "z" + i, 9 + i, { parent: i === 1 ? "z0" : undefined })).concat(LEAD), blocks = width > 620 ? [[28, 26, 638, 16], [28, 48, 193, 36], [28, 96, 671, 24], [774, 48, 50, 44]] : [];
    const grains = [440, 470, 500, 530].map((height) => arrange(zones, { width, height, isFree: true, blocks, middle: [width / 2, height / 2] }).grain);
    assert.ok(Math.min(...grains) > 0.6 * Math.max(...grains), width + " px: grains of " + grains.map((grain) => grain.toFixed(1)).join(", "));
  }
});

test("a small board uses the room of a large window, without its stars standing far apart", () => {
  const zones = Array.from({ length: 8 }, (_, i) => zoneOf("z" + i, 9 + i)).concat(LEAD), filled = ({ width, height, blocks }) => { const free = blocks[1][0], { grain, nodes } = arrange(zones, { width, height, blocks, middle: [free / 2, height / 2 + 24] }), wide = nodes.filter((one) => one.galaxy).map((one) => one.galaxy.wide * grain * one.near); return { grain, share: wide.reduce((sum, r) => sum + Math.PI * r * r, 0) / (free * height) }; };
  const small = filled(ROOMS["1440"]), large = filled({ width: 2320, height: 1232, blocks: [[40, 32, 620, 76], [1984, 32, 296, 1192]] });
  assert.ok(large.share > 0.4 * small.share && large.grain > 1.3 * small.grain && large.grain <= 45, JSON.stringify({ small, large }));
});

for (const [size, room] of Object.entries(ROOMS)) test(`at ${size} px no name lies on another one or on what is written there, stars stay beside all names, and no galaxy leaves the picture, from 1 zone to 14, from no task to 400`, () => {
  for (const [n, most, people] of [[1, 5, 2], [1, 400, 12], [2, 0, 3], [7, 25, 5], [12, 400, 14], [14, 60, 12], [14, 400, 8]]) {
    const found = arrange(zonesOf(n, most, people), room), what = `${n} zones with ${most}`;
    assert.equal(found.nodes.length, n + 1);
    if (room.middle) { const lead = found.nodes.find((one) => one.isLead); assert.ok(Math.hypot(lead.x - room.middle[0], lead.y - room.middle[1]) < 1, what + ": the lead has left the middle"); }
    assert.ok(found.grain > 1, `${what}: grains of ${found.grain}`);
    for (const turn of [0, 1.9]) {
      const seen = [...pictureOf(found, room, turn)], all = seen.flatMap(([, { stars }]) => stars), blocks = (room.blocks ?? []).map(([x, y, w, h]) => [x + w / 2, y + h / 2, w / 2, h / 2]);
      for (const [i, [a, one]] of seen.entries()) {
        const [x, y, w, h] = one.name;
        assert.ok(x - w > -1 && x + w < room.width + 1 && y + h < found.height + 6, `${what}: the name of ${a.id} leaves the picture`);
        for (const [b, other] of seen.slice(i + 1)) assert.ok(meet(one.name, other.name) < 5, `${what}: the name of ${a.id} lies on that of ${b.id} by ${meet(one.name, other.name).toFixed(1)}`);
        for (const block of blocks) assert.ok(meet(one.name, block) < 5, `${what}: the name of ${a.id} lies on the words`);
        assert.equal(one.stars.filter((star) => lies(star, one.name)).length, 0, `${what}: ${a.id} stands on its own name`);
      }
      const under = all.filter((star) => seen.some(([, { name }]) => lies(star, name, -2))).length, out = all.filter(([x, y]) => x < 0 || y < 0 || x > room.width || y > found.height).length, hidden = all.filter((star) => blocks.some((block) => lies(star, block, -8))).length;
      assert.ok(under <= 0.015 * all.length + 1 && out <= 0.01 * all.length + 1 && hidden <= 0.015 * all.length + 1, `${what}: of ${all.length} stars ${under} lie under a name, ${out} outside, ${hidden} under the words`);
    }
  }
});

test("near galaxies are seen larger than far ones, and each its own way: one from above, one from the side", () => {
  const ids = ["core", "ui", "work", "content", "talk", "agent", "quality", "docs", "repo"], all = ids.map((id) => zoneOf(id, 120)), flat = all.map(({ lean }) => lean[2]), near = all.map((one) => one.near);
  assert.ok(Math.min(...flat) < 0.25 && Math.max(...flat) > 0.88, "seen as round as " + flat.map((one) => one.toFixed(2)));
  assert.ok(Math.max(...near) / Math.min(...near) > 1.4, "the nearest looks half as large again as the farthest");
});

/** A tree of 40 zones, four deep: 4 at the top, 9 below them, 14 and 13 below those. */
function deep() {
  const zones = [], sizes = [[4, 30], [9, 24], [14, 16], [13, 9]];
  let above = [undefined];
  for (const [n, most] of sizes) above = Array.from({ length: n }, (_, i) => { const parent = above[i % above.length], [, w, h] = NAMES[i % 3], id = parent ? parent.id + ".p" + i : "t" + i; zones.push(zoneOf(id, Math.round(most * chance()), { parent: parent?.id, people: Math.round(chance()), name: { w, h } })); return zones.at(-1); });
  return zones;
}
for (const [size, room] of Object.entries(ROOMS)) test(`D4 at ${size} px forty zones, four deep, have their places and their names, and a grain is as large in all of them`, () => {
  const zones = [...deep(), { ...LEAD, name: { w: 64, h: 45 } }], seat = size === "390" ? 165 : 300, found = arrange(zones, { ...room, seat }), { nodes, grain } = found, byId = new Map(nodes.map((n) => [n.id, n]));
  assert.equal(nodes.length, zones.length);
  for (const n of nodes) {
    // the zones in a zone interlock: their stars lie in the disc of each zone around them
    for (let one = byId.get(n.parent); one; one = byId.get(one.parent)) assert.ok(Math.hypot(n.x - one.disc.x, (n.y - one.disc.y) / FLAT) <= one.disc.reach + 1e-6, n.id + " lies in " + one.id);
  }
  const far = pictureOf(found, room, 0.8), lit = nodes.filter((n) => n.tasks);
  let met = 0, all = 0;
  for (const a of lit) { const others = lit.filter((b) => b !== a).flatMap((b) => far.get(b).stars); for (const [x, y] of far.get(a).stars) { all++; if (others.some(([u, v]) => Math.hypot(u - x, v - y) < 0.3 * grain)) met++; } }
  assert.ok(met < 0.05 * all, `${met} of ${all} stars lie on one of another zone`);
  let named = 0, crowded = 0;
  for (const up of nodes.filter((n) => n.hasParts)) { // the names as one reads them when one stands in the zone
    const plan = { width: room.width, height: found.height }, k = Math.min(seat / ((1.2 * up.disc.reach) / up.near), 74 / grain); plan.focal = depthIn(plan);
    const [x, y, z] = placedAt(plan, [up.disc.x, up.disc.y], up.near), seen = pictureOf(found, room, 0.8, { x, y, z, k }), parts = nodes.filter((n) => n.parent === up.id).map((n) => seen.get(n));
    parts.forEach((a, i) => parts.forEach((b, j) => { if (i === j) return; named++; if (meet(a.name, b.name) > 1 || b.stars.filter((star) => lies(star, a.name, -2)).length > 1) crowded++; }));
  }
  assert.ok(crowded <= named * 0.03, `${crowded} of ${named} pairs of names lie on each other`);
});

/** The longest line of the shortest net between POINTS: the widest gap over which one still sees them as one thing. */
function widestGap(points) {
  const far = points.map(() => Infinity), left = new Set(points.keys());
  let widest = far[0] = 0;
  while (left.size) {
    const next = [...left].reduce((a, b) => (far[b] < far[a] ? b : a));
    left.delete(next);
    widest = Math.max(widest, far[next]);
    for (const i of left) far[i] = Math.min(far[i], Math.hypot(points[i].x - points[next].x, points[i].y - points[next].y));
  }
  return widest;
}
for (const size of ["1440", "390"]) test(`at ${size} px a zone with its zones is seen as one: no gap in it is as wide as that to another, and its name hangs right below, however it turns`, () => {
  const room = ROOMS[size], zones = zonesOf(5, 30, 4).map((z) => (z.isLead ? z : grownBy(z, 5)));
  for (let i = 0; i < 14; i++) { const parent = "z" + (i % 4); zones.push(zoneOf(parent + ".p" + i, 4 + i, { parent, name: { w: 110, h: 40 } })); }
  const found = arrange(zones, room), byId = new Map(found.nodes.map((n) => [n.id, n])), topOf = (n) => { while (byId.has(n.parent)) n = byId.get(n.parent); return n; };
  for (const turn of [0, 1.3, 2.9]) {
    const seen = pictureOf(found, room, turn), stars = found.nodes.flatMap((n) => seen.get(n).stars.map(([x, y]) => ({ x, y, top: topOf(n) }))), tops = [...Map.groupBy(stars, (one) => one.top)], inside = Math.max(...tops.map(([, list]) => widestGap(list)));
    const across = (a, b) => Math.min(...a.map((one) => Math.min(...b.map((other) => Math.hypot(one.x - other.x, one.y - other.y))))), between = Math.min(...tops.flatMap(([, a], i) => tops.slice(i + 1).map(([, b]) => across(a, b))));
    assert.ok(inside < between, `${inside.toFixed()} px in a zone, ${between.toFixed()} px between two`);
    for (const [top, list] of tops) { const lowest = Math.max(...list.map(({ y }) => y)), { foot } = seen.get(top); assert.ok(foot > lowest && foot - lowest < 16, `the name of ${top.id} hangs ${(foot - lowest).toFixed()} px below its lowest star`); }
  }
});

for (const size of ["1440", "1024", "390"]) test(`at ${size} px whoever looks on finds everything about where it was when tasks and zones are added, and the stars don't pay for it`, () => {
  const room = ROOMS[size], zones = zonesOf(8, 40, 4), far = [];
  let before, found = arrange(zones, room);
  for (let step = 0; step < 24; step++) {
    if (step % 8 === 7) zones.push(zoneOf("n" + step, 3));
    else { const one = zones[Math.floor(chance() * zones.length)]; if (!one.isLead) grownBy(one, Math.max(3, Math.ceil(0.1 * one.tasks))); }
    before = { ...found, places: new Map(found.nodes.map((n) => [n.id, n])) };
    found = arrange(zones, { ...room, before });
    for (const { id, disc } of found.nodes) { const old = before.places.get(id)?.disc; if (old) far.push(Math.hypot(disc.x - old.x, disc.y - old.y)); }
    const names = [...pictureOf(found, room, 0).values()].map(({ name }) => name);
    for (const [i, a] of names.entries()) for (const b of names.slice(i + 1)) assert.ok(meet(a, b) < 5, `step ${step}: a name lies on another by ${meet(a, b).toFixed(1)}`);
    if (room.middle) { const { disc } = found.nodes.find((one) => one.isLead); assert.ok(Math.hypot(disc.x - room.middle[0], disc.y - room.middle[1]) < 1, "the lead has left the middle"); }
  }
  far.sort((a, b) => a - b);
  assert.ok(far[far.length >> 1] < 12 && far[Math.floor(0.9 * far.length)] < 60, `half of them went ${far[far.length >> 1].toFixed()} px, one in ten ${far[Math.floor(0.9 * far.length)].toFixed()} px`);
  const anew = arrange(zones, room);
  assert.ok(found.grain * 1.36 > anew.grain || found.height < 0.9 * anew.height, `grains of ${found.grain.toFixed(1)} instead of ${anew.grain.toFixed(1)}`);
});

test("the same zones always get the same places", () => {
  for (const room of [ROOMS["1440"], ROOMS["390"]]) { const lay = () => { seed = 77; return arrange(zonesOf(12, 200, 5), room).nodes.map(({ id, x, y }) => [id, x, y]); }; assert.deepEqual(lay(), lay()); }
});

test("where nothing has room each zone still gets a place of its own", () => {
  const nodes = arrange(zonesOf(30, 400, 40), { width: 700, height: 500, blocks: [[0, 0, 500, 90]] }).nodes;
  for (const [i, a] of nodes.entries()) for (const b of nodes.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 0.7 * Math.min(a.reach, b.reach), a.id + " lies on " + b.id);
});

test("a star is as bright as the work that went into it", () => {
  const steps = [0, 600, 3600, 6 * 3600, 48 * 3600].map(heavy);
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b));
  assert.equal(steps[0], 0);
  assert.equal(steps.at(-1), 1);
});

test("every star turns in its own way, and always in the same one", () => {
  const all = Array.from({ length: 200 }, (_, i) => natureOf("task-" + i, "M", 600));
  assert.deepEqual(natureOf("task-7", "M", 600), all[7]);
  assert.equal(new Set(all.map(([pace]) => pace.toFixed(6))).size, 200);
  const back = all.filter(([pace]) => pace < 0).length;
  assert.ok(back > 60 && back < 140, back + " of 200 turn the other way");
  const spread = Array.from({ length: 2000 }, (_, i) => chanceOf("task-" + i)), low = spread.filter((x) => x < 0.5).length;
  assert.ok(low > 880 && low < 1120, "names that follow each other are spread evenly");
});

test("no name lies on another one, on what is written there, or on a star that is busy or large, and the important ones have theirs", () => {
  for (const n of [6, 40, 240]) {
    const width = 850, height = 340, blocks = [[0, 0, 300, 110]], points = Array.from({ length: n }, (_, i) => ({ key: i, x: 160 + 620 * chance(), y: 120 + 200 * chance(), r: i % 3 ? 3 : 7, isQuiet: i % 4 > 0, w: i % 5 ? 50 + Math.round(120 * chance()) : 0, h: i % 2 ? 20 : 40 }));
    const found = tag(points, { width, height, blocks }).map(({ point, dx, dy }) => ({ point, box: [point.x + dx, point.y + dy, point.x + dx + point.w, point.y + dy + point.h] })), meet = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
    assert.ok(found.length > (n > 100 ? 4 : n / 4) && found.length <= 24 && found.every(({ point }) => point.w));
    if (n === 6) assert.equal(found[0].point.key, 1, "the first that wants a name has one");
    found.forEach(({ box, point }, i) => {
      assert.ok(box[0] >= 0 && box[1] >= 0 && box[2] <= width && box[3] <= height && !meet(box, [0, 0, 300, 110]));
      assert.ok(points.every((p) => p === point || p.isQuiet && p.r < 5 || !meet(box, [p.x - p.r, p.y - p.r, p.x + p.r, p.y + p.r])) && found.slice(i + 1).every((other) => !meet(box, other.box)));
    });
  }
});

test("what one points at says its name even where there is no room for another", () => {
  const crowd = Array.from({ length: 49 }, (_, i) => ({ key: i, x: 200 + 24 * (i % 7), y: 100 + 24 * Math.floor(i / 7), r: 9, isQuiet: true, w: i === 24 ? 120 : 0, h: 20 })), room = { width: 600, height: 400 };
  assert.equal(tag(crowd, room).length, 0);
  assert.equal(tag(crowd.map((one) => ({ ...one, isSure: one.key === 24 })), room).length, 1);
});

test("a name keeps its side as long as it can", () => {
  const point = { key: "a", x: 300, y: 200, r: 4, w: 100, h: 20 }, wall = [310, 180, 200, 40], sides = new Map(), room = { width: 850, height: 400, sides };
  assert.equal(tag([point], { ...room, blocks: [wall] })[0].side, 1);
  assert.equal(tag([point], room)[0].side, 1, "the wall is gone, the name stays where one has read it");
});

test("the camera never loses sight of where it is: it ends exactly there and goes back only as far as it has to", () => {
  const width = 1000, a = { x: 300, y: 200, k: 12 };
  for (const b of [{ x: 420, y: 260, k: 12 }, { x: 500, y: 300, k: 1 }, { x: 300, y: 200, k: 40 }]) {
    const { at } = wayBetween(a, b, width);
    for (const [s, end] of [[0, a], [1, b]]) for (const key of ["x", "y", "k"]) assert.ok(Math.abs(at(s)[key] / end[key] - 1) < 1e-9, key + " at " + s);
    for (let s = 0, last; s <= 1; s += 0.01) { const now = at(s); if (last) assert.ok(Math.hypot(now.x - last.x, now.y - last.y) * now.k < 0.12 * width, "it jumps"); last = now; }
  }
  assert.ok(wayBetween(a, { x: 420, y: 260, k: 12 }, width).at(0.5).k < 9, "over a long way it sees both ends");
});

test("a star grows with the picture and stops at the size of a ball in the hand", () => {
  for (const grain of [4, 12, 30]) { const sizes = [1, 2, 5, 12, 60].map((k) => starSize(grain, k)); assert.deepEqual(sizes, [...sizes].sort((a, b) => a - b)); assert.ok(sizes.at(-1) <= 46 && sizes[0] < 0.36 * grain); }
});

test("what depends on what is told for one star: all that it needs, all that waits for it, the nearest first, and a circle ends", () => {
  const needs = { d: ["b", "c"], b: ["a"], c: ["a"], e: ["d"], a: ["e"] }, next = {};
  for (const [id, list] of Object.entries(needs)) for (const other of list) (next[other] ??= []).push(id);
  const found = chainOf("d", (id) => needs[id] ?? [], (id) => next[id] ?? []);
  assert.deepEqual(found.filter((one) => one.away === 1).map((one) => one.from + one.to).sort(), ["bd", "cd", "de"]);
  assert.ok(found.every((one, i) => !i || one.away >= found[i - 1].away) && found.length < 20);
  assert.equal(chainOf("d", (id) => needs[id] ?? [], (id) => next[id] ?? [], 2).length, 2);
});

test("a zoom by hand keeps what lies under the pointer, stops at its limits, and the picture is never lost", () => {
  const size = [900, 500], world = ({ x, y, k }, [px, py]) => [(px - size[0] / 2) / k + x, (py - size[1] / 2) / k + y];
  let cam = { x: 450, y: 250, k: 1 };
  for (const [point, factor] of [[[700, 120], 1.6], [[700, 120], 1.9], [[200, 400], 1.4], [[450, 250], 0.7]]) {
    const before = world(cam, point), next = zoomAt(cam, size, point, factor, [1, 9]);
    world(next, point).forEach((v, i) => assert.ok(Math.abs(v - before[i]) < 1e-9));
    cam = next;
  }
  assert.equal(zoomAt(cam, size, [0, 0], 1000, [1, 9]).k, 9);
  assert.equal(zoomAt(cam, size, [0, 0], 0.001, [1, 9]).k, 1);
  assert.deepEqual(hold({ x: -5000, y: 9000, k: 1 }, size), { k: 1, x: 450, y: 250, z: 0 }, "from far it stands in the middle");
  const far = hold({ x: -5000, y: 9000, k: 4 }, size);
  assert.ok(far.x > -100 && far.y < 600, "however far one drags, some of the picture stays in sight");
});

test("where many zones lie side by side the largest keep their names, always the same ones, and all are large enough to be seen", () => {
  const work = new Map(), zones = Array.from({ length: 48 }, (_, i) => { const tasks = Math.round(4 + 60 * chance() ** 2); work.set("z" + i, tasks); return zoneOf("z" + i, tasks, { name: { w: 146, h: 45 } }); }), of = (id) => work.get(id);
  assert.equal(quietOf(zones.slice(0, 20), of).size, 0);
  const quiet = quietOf(zones, of), loud = zones.filter(({ id }) => !quiet.has(id));
  assert.equal(loud.length, 14);
  assert.ok(Math.min(...loud.map(({ id }) => of(id))) >= Math.max(...[...quiet].map(of)));
  assert.deepEqual([...quietOf(zones.toReversed(), of)].sort(), [...quiet].sort());
  const nested = [...zones.slice(0, 12), ...zones.slice(12, 40).map((zone) => ({ ...zone, parent: "z0" }))];
  assert.ok([...quietOf(nested, of)].every((id) => nested.find((zone) => zone.id === id).parent === "z0"), "only where they lie side by side");
  const { grain } = arrange([...zones.map((zone) => (quiet.has(zone.id) ? { ...zone, name: { w: 0, h: 0 } } : zone)), { ...LEAD, name: { w: 64, h: 45 } }], ROOMS["1440"]);
  assert.ok(grain > 2.6, "a grain of " + grain);
});
