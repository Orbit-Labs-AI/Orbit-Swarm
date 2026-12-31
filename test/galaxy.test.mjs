import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { swayOf } from "../web/camera.js";
import { markOf } from "../web/disc.js";
import { Galaxy, formOf, galaxiesOf, shapeOf } from "../web/galaxy.js";
import { KEPT, keepSky, opened, sealed, SKIES } from "../web/memory.js";
import { shine, Web } from "../web/nebula.js";
import { arrange, GRAIN } from "../web/plan.js";
import { along, deepOf, depthIn, eyeOf, leanOf, liesAt, onWay, placedAt, seenBy, swing, toDepth, under, wayIn } from "../web/space.js";

/** So many tasks, of which those of CHAINS wait for one another, one chain after the other; the others stand alone. */
const tasksOf = (n, ...chains) => { const list = Array.from({ length: n }, (_, i) => ({ id: "t" + i, n: i + 1, needs: [] })); chains.forEach((many, c) => { for (let i = 1; i < many; i++) list[c + i * chains.length].needs.push("t" + (c + (i - 1) * chains.length)); }); return list; };
/** The film of one zone with these tasks, as far as a galaxy needs it. */
const filmOf = (tasks, id = "core") => ({ zones: [id], groups: new Map(), tasks: new Map(tasks.map((task) => [task.id, { zone: 0, place: 0, ...task }])) });
const galaxyOf = (tasks, id) => galaxiesOf(filmOf(tasks, id))[0];
/** Of N tasks the first MANY are one strand: BEGUN of them start at once, and then WIDE lines of work go on side by side, the first of each waiting for its share of those and for the very first. */
const sideBySide = (n, many, wide, begun = 1) => tasksOf(n).map((task, i) => ({ ...task, needs: i >= many || i < begun ? [] : i >= begun + wide ? ["t" + (i - wide)] : ["t0", ...Array.from({ length: begun }, (_, b) => b).filter((b) => b && b % wide === i - begun).map((b) => "t" + b)] }));
const FORMS = { handful: tasksOf(6), globe: tasksOf(120), ring: sideBySide(150, 48, 8), barred: tasksOf(200, 30, 28), spiral: tasksOf(220, 24, 20, 18), flock: tasksOf(160, 6, 6, 5, 5, 4, 4), "one arm": tasksOf(60, 24) };

test("the form says how the work hangs together", () => {
  for (const [form, tasks] of Object.entries(FORMS)) assert.equal(galaxyOf(tasks).shape.form, form === "one arm" ? "spiral" : form);
  assert.equal(galaxyOf(FORMS.spiral).shape.arms, 3, "an arm for each of its long chains");
  const modules = (...sizes) => sizes.flatMap((many, m) => Array.from({ length: many }, (_, i) => ({ id: m + "/" + i, strand: "module/" + m })));
  assert.deepEqual([formOf(modules(9, 8, 7)).form, formOf(modules(12, 11)).form, formOf(modules(12)).form, formOf(modules(9, 8, 7), true).form], ["spiral", "barred", "ring", "ring"]);
});

test("where one strand outweighs all others, each line of work that goes on side by side in it is an arm", () => {
  const formWith = (...how) => { const { form, arms } = galaxyOf(sideBySide(...how)).shape; return form + " " + arms; };
  assert.deepEqual([formWith(14, 12, 1), formWith(14, 12, 2), formWith(26, 24, 3), formWith(34, 30, 4), formWith(60, 48, 8)], ["spiral 1", "spiral 2", "spiral 3", "spiral 4", "ring 1"]);
  assert.equal(formWith(14, 12, 3), "spiral 2", "so few tasks draw no more than two arms");
  assert.deepEqual([formWith(14, 12, 2, 5), formWith(14, 12, 1, 5)], ["barred 2", "spiral 1"], "many tasks that begin at once are the bar from which two lines set out");
  const inModule = galaxyOf(sideBySide(14, 12, 1).map((task, i) => (i < 12 ? { ...task, module: { id: "m" } } : task))).shape;
  assert.deepEqual([inModule.form, inModule.arms], ["spiral", 1], "in a module it is the same");
});

test("a module that goes in rounds makes its zone a ring, unless others outweigh it", () => {
  const zoneWith = (own, ...others) => {
    const modules = [own, ...others].map((many, m) => ({ id: "m" + m, rounds: new Map(m ? [] : [[1, {}], [2, {}]]), many })), tasks = modules.flatMap((module) => Array.from({ length: module.many }, (_, i) => ({ id: module.id + "/" + i, needs: [], module })));
    return galaxiesOf({ ...filmOf(tasks.map((task, i) => ({ ...task, n: i + 1 }))), groups: new Map(modules.map((module, i) => [60 + i, { zone: 0, module }])) })[0].shape.form;
  };
  assert.deepEqual([zoneWith(12), zoneWith(12, 11, 10), zoneWith(4, 14, 13, 12)], ["ring", "ring", "spiral"]);
});

test("the same record gives the same sky, and a task more moves no other star", () => {
  for (const [form, tasks] of Object.entries(FORMS)) {
    const whole = galaxyOf(tasks), again = galaxyOf(tasks);
    assert.deepEqual(again.places, whole.places, form);
    const more = [...tasks, ...Array.from({ length: form === "handful" ? 2 : 40 }, (_, i) => ({ id: "new" + i, n: 1000 + i, needs: i % 3 ? [] : [tasks[i % tasks.length].id] }))], grown = galaxiesOf(filmOf(more), [whole])[0];
    assert.equal(grown, whole, form + " keeps its galaxy");
    assert.deepEqual(grown.places.slice(0, tasks.length), again.places, form + ": who was there stands where he stood");
    const kept = JSON.parse(JSON.stringify(whole.kept)), fewer = more.filter((_, i) => i !== 3), again_ = galaxiesOf(filmOf(fewer), [], { [markOf("core")]: kept })[0];
    assert.deepEqual(again_.places, grown.places, form + ": a reload finds what grew while one looked on, and a task that has gone leaves its place empty");
  }
});

test("what a browser keeps of the sky says nothing of the board, and gives back every place, also when the tasks become known one after the other", () => {
  const tasks = tasksOf(60, 14, 9).map((task) => ({ ...task, id: "coast/" + task.id, needs: task.needs.map((id) => "coast/" + id) })), film = filmOf(tasks, "harbour"), [galaxy] = galaxiesOf(film);
  const zone = { id: "harbour", title: "Harbour walk", tasks: 60, people: 1, wide: galaxy.broad, whole: galaxy.wide / galaxy.broad, feet: galaxy.feet, lean: leanOf(galaxy.shape), near: 1, name: { w: 146, h: 40 } }, key = JSON.stringify([zone, "Harbour map"]);
  const found = arrange([zone], { width: 800, height: 500 }), text = sealed({ key, found }, { places: [{ tasks: 64, people: 2 }, , { tasks: 3, people: 0 }] }, film.zones, [galaxy]), back = opened(text);
  for (const word of ["coast", "harbour", "Harbour", "walk", ...tasks.map(({ id }) => id)]) assert.ok(!text.includes(word), word + " stands on the disk");
  assert.deepEqual(back.roomFor(["harbour"]), [{ tasks: 64, people: 2 }, null, { tasks: 3, people: 0 }]);
  assert.equal(back.roomFor(["harbour", "town"]), undefined);
  const [then] = back.foundFor(key, [zone]).nodes, [now] = found.nodes;
  assert.ok(Math.hypot(then.x - now.x, then.y - now.y, then.disc.reach - now.disc.reach) < 0.01 && then.title === zone.title);
  assert.equal(back.foundFor(key + " ", [zone]), undefined);
  assert.equal(back.stood([zone, { id: "town" }]).places.size, 1);
  const first = galaxiesOf(filmOf(tasks.slice(0, 5), "harbour"), [], back.galaxies), [whole] = galaxiesOf(film, first);
  assert.deepEqual(whole.places, galaxy.places);
  assert.deepEqual(whole.ids, galaxy.ids);
  assert.deepEqual(whole.kept, galaxy.kept);
});

test("what is no longer a handful takes its form around the stars that are there, and nobody leaves his place", () => {
  const few = galaxyOf(tasksOf(8)), many = galaxiesOf(filmOf(tasksOf(60, 12, 11, 10)), [few])[0];
  assert.equal(many.shape.form, "spiral");
  assert.deepEqual(many.places.slice(0, 8).map(([u, v]) => Math.hypot(u, v) < 3), new Array(8).fill(true));
});

test("no star lies on another one, and all lie within the reach of their galaxy, in every form and size", () => {
  for (const id of ["core", "ui", "work", "a zone"]) for (const [form, tasks] of [...Object.entries(FORMS), ["large", tasksOf(400, 60, 50, 41)], ["one", tasksOf(1)], ["small", tasksOf(14, 5, 4)]]) {
    const { places, wide } = galaxyOf(tasks, id);
    let least = Infinity;
    places.forEach(([u, v], i) => { assert.ok(Math.hypot(u, v) < wide); places.slice(0, i).forEach(([x, y]) => { least = Math.min(least, Math.hypot(u - x, v - y)); }); });
    assert.ok(least > 0.45, `${form} of ${id}: the nearest two are ${least.toFixed(2)} grains apart`);
  }
});

test("on its arm a task lies behind those that came before it, and whoever waits for another lies on the same arm", () => {
  const galaxy = galaxyOf(FORMS.spiral), arms = Map.groupBy(galaxy.lanes.map((lane, i) => ({ ...lane, i })).filter(({ part }) => part === "arm"), ({ arm }) => arm), far = ({ i }) => Math.hypot(...galaxy.places[i].slice(0, 2)), mean = (list) => list.reduce((sum, one) => sum + far(one), 0) / list.length;
  assert.equal(arms.size, 3);
  for (const list of arms.values()) { const third = Math.floor(list.length / 3); assert.ok(mean(list.slice(0, third)) + 2 < mean(list.slice(third, 2 * third)) && mean(list.slice(third, 2 * third)) + 1.5 < mean(list.slice(-third)), "the first at the core, the last outside"); }
  for (const task of FORMS.spiral) for (const id of task.needs) { const [own, before] = [task.id, id].map((one) => galaxy.lanes[galaxy.indexOf(one)]); if (own.part === "arm" && before.part === "arm") assert.equal(own.arm, before.arm); }
});

test("light lies where work lies, thins out behind the last star, and a task more adds only its own", () => {
  for (const [form, tasks] of Object.entries(FORMS)) {
    const whole = galaxyOf(tasks), before = shine(whole, 0), { wide } = whole, all = [...before.puffs, ...before.specks], far = all.map(([u, v]) => Math.hypot(u, v) / wide);
    assert.ok(all.length > 60 && all.every((row) => row.length === 8 && row.every(Number.isFinite)), form);
    if (tasks.length > 60) assert.ok(far.filter((d) => d < 1.15).length > 0.9 * far.length && Math.max(...far) < 2.2, form + ": nine tenths of it lie where the tasks are");
    if (tasks.length <= 60) continue;
    whole.add({ id: "one more", strand: "one more" });
    const after = new Set(shine(whole, 0).specks.map((row) => row.join())), stays = before.specks.filter((row) => after.has(row.join())).length;
    assert.ok(stays > 0.97 * before.specks.length, form + ": what shone goes on as it was");
  }
});

test("a small zone shows its form too: faint stars go on along its arms, end not far behind its last task, and stay where they are when one more comes", () => {
  for (const tasks of [tasksOf(14, 5, 4), tasksOf(12, 10), tasksOf(30, 9, 8, 7)]) {
    const galaxy = galaxyOf(tasks), before = shine(galaxy, 0).specks, { wide } = galaxy;
    assert.ok(before.length > 500, before.length + " faint stars");
    assert.ok(before.filter(([u, v, , star]) => star % 1 && Math.hypot(u, v) > 1.4 * wide).length === 0);
    galaxy.add({ id: "one more", strand: "one more" });
    const after = new Set(shine(galaxy, 0).specks.map((row) => row.slice(0, 3).join())), stays = before.filter((row) => after.has(row.slice(0, 3).join())).length;
    assert.ok(stays > 0.9 * before.length, ((100 * stays) / before.length).toFixed() + " % of them stay");
  }
});

const plan = { width: 1080, height: 690 };
plan.focal = depthIn(plan);
test("what one points at is what stands there, however far it lies in the depth and however the eye leans", () => {
  for (const cam of [{ x: 540, y: 345, z: 0, k: 1 }, { x: 300, y: 200, z: -180, k: 4 }, { x: 700, y: 420, z: 90, k: 30 }]) for (const aside of [[0, 0], [40, -22]]) {
    const eye = eyeOf(cam, plan, aside);
    for (const z of [cam.z, cam.z - 60, cam.z - 900, cam.z + 0.4 * (plan.focal / cam.k)]) for (const [px, py] of [[10, 20], [540, 345], [1000, 600]]) {
      const [x, y] = under(eye, px, py, z), [a, b, large] = seenBy(eye, x, y, z);
      assert.ok(large > 0 && Math.hypot(a - px, b - py) < 1e-6);
    }
    const [x, y] = seenBy(eye, cam.x + 5, cam.y - 3, cam.z), [p, q] = seenBy(eyeOf(cam, plan), cam.x + 5, cam.y - 3, cam.z);
    assert.ok(Math.hypot(x - p, y - q) < 1e-6, "what one looks at stays where it is when the eye leans aside");
    const other = eyeOf(toDepth(cam, plan.focal, cam.z - 40), plan);
    for (const z of [cam.z, cam.z - 300]) assert.ok(Math.hypot(...seenBy(other, 500, 300, z).map((value, i) => value - seenBy(eyeOf(cam, plan), 500, 300, z)[i])) < 1e-6, "to look at another depth changes nothing in the picture");
  }
});

test("P47 P48 whoever comes nearer sees the same galaxy, larger: its stars stay in space where they are, and on the screen each keeps its neighbours", () => {
  for (const [form, tasks] of Object.entries(FORMS)) {
    const galaxy = galaxyOf(tasks), near = 1 / (1 - deepOf("core")), grain = 5, hub = placedAt(plan, [400, 300], near), spot = { x: hub[0], y: hub[1], z: hub[2], grain, spin: 0.7, lean: leanOf(galaxy.shape) }, stars = galaxy.places.map((place) => liesAt(spot, place)), wide = galaxy.wide * grain;
    const seen = (k) => { const eye = eyeOf({ x: hub[0], y: hub[1], z: hub[2], k }, plan); return stars.map((star) => { const [x, y, large] = seenBy(eye, ...star); return { x: (x - 540) / k, y: (y - 345) / k, large: large / k }; }); };
    const far = seen(1), nearest = (list, i) => list.map((one, n) => [Math.hypot(one.x - list[i].x, one.y - list[i].y), n]).sort((a, b) => a[0] - b[0]).slice(1, 4).map(([, n]) => n);
    for (const k of [1.6, 2.4, 3.8]) {
      const now = seen(k), away = now.map((one, i) => Math.hypot(one.x - far[i].x, one.y - far[i].y) / wide);
      assert.ok(Math.max(...away) < 0.34, `${form} at ${k}: a star is ${(100 * Math.max(...away)).toFixed()} % of the galaxy from where it was`);
      if (stars.length < 20) continue;
      const kept = stars.map((_, i) => { const was = new Set(nearest(far, i)); return nearest(now, i).filter((n) => was.has(n)).length / 3; });
      assert.ok(kept.reduce((a, b) => a + b) / kept.length > 0.8, form + " keeps its neighbours at " + k);
      assert.ok(now.some(({ large }) => large > 1.01) === now.some(({ large }) => large < 0.99), "what is nearer grows more, what is farther less");
    }
  }
  assert.ok(20 * swayOf(11, 20, GRAIN, true) <= 3.2 + 1e-9, "beside a single star it sways as little as before");
  assert.equal(swayOf(11, 1, GRAIN, false), 0);
});

/** N galaxies in the room of PLAN, laid out in rows. */
const spotsIn = (n) => Array.from({ length: n }, (_, i) => { const id = "z" + i, galaxy = galaxyOf(tasksOf(20 + 7 * i, 6 + i), id), near = 1 / (1 - deepOf(id)), hub = placedAt(plan, [140 + 200 * (i % 5), 110 + 210 * Math.floor(i / 5)], near); return { id, place: i, hub, x: hub[0], y: hub[1], z: hub[2], grain: 5, spin: 0, lean: leanOf(galaxy.shape), galaxy, name: { w: 120, h: 45 }, low: 60 }; });
test("a message follows the road that joins two galaxies, from exactly its sender to exactly its reader, and the way back is the same road", () => {
  const spots = spotsIn(12), web = new Web();
  web.lay(spots, plan, (a, b) => (a + b === 7 ? 1 : 0));
  web.stand(spots, 0);
  const a = { at: [spots[0].x + 9, spots[0].y - 4, spots[0].z + 2], place: 0 }, b = { at: [spots[7].x - 6, spots[7].y + 8, spots[7].z], place: 7 }, there = [a.at, ...web.handles(a, b, spots), b.at], back = [b.at, ...web.handles(b, a, spots), a.at];
  assert.deepEqual([onWay(there, 0), onWay(there, 1)], [a.at, b.at]);
  for (const t of [0.2, 0.5, 0.8]) onWay(there, t).forEach((value, i) => assert.ok(Math.abs(value - onWay(back, 1 - t)[i]) < 1e-3));
  const road = web.roads.find(({ pair }) => pair?.every(Boolean) && pair[0].place + pair[1].place === 7 && pair.some(({ place }) => place === 0));
  assert.ok(road, "two that have much to do with each other are joined, even if others lie nearer");
  assert.ok(Math.hypot(...onWay(road.way, 0.5).map((value, i) => value - onWay(road.pair[0].place === 0 ? there : back, 0.5)[i])) < 12, "the light runs where the road is seen");
  // the thread that is drawn between two who have talked lies where the light flew, also in perspective and on the way back
  const eye = eyeOf({ x: 500, y: 300, z: 20, k: 1.7 }, plan, [22, -9]);
  for (const [from, to] of [[a, b], [b, a]]) {
    const { points, swings } = web.wayOf(from, to, spots), way = wayIn(eye, points, swings);
    for (const t of [0, 0.07, 0.3, 0.5, 0.86, 1]) { const beside = swing(swings[1] < 0 ? 1 - t : t, swings[0], Math.abs(swings[1])), [x, y] = seenBy(eye, ...onWay(points, t).map((value, i) => value + beside[i])); assert.ok(Math.hypot(...along(way, t).slice(0, 2).map((value, i) => value - [x, y][i])) < 1e-6); }
  }
  const inOne = web.handles(a, { at: [a.at[0] + 30, a.at[1], a.at[2]], place: 0 }, spots);
  assert.ok(inOne.every(([, , z]) => z > a.at[2] + 1), "within a galaxy it rises in a bow over its plane");
});
test("a road leads past the names of the galaxies, and grows brighter with the messages on it, for a while", () => {
  const spots = spotsIn(12), web = new Web(), home = eyeOf({ x: plan.width / 2, y: plan.height / 2, k: 1 }, plan);
  web.lay(spots, plan, () => 0);
  let met = 0, all = 0;
  for (const a of spots) for (const b of spots) if (a.place < b.place) {
    const way = [a.hub, ...web.handles({ at: a.hub, place: a.place }, { at: b.hub, place: b.place }, spots), b.hub];
    for (let i = 1; i < 16; i++) { const [x, y] = seenBy(home, ...onWay(way, i / 16)); all++; if (spots.some((one) => { const [mx, my, large] = seenBy(home, ...one.hub); return Math.abs(x - mx) < 60 && Math.abs(y - my - 60 * large) < 22; })) met++; }
  }
  assert.ok(met < 0.05 * all, `${met} of ${all} points of the ways lie on a name`);
  const heat = () => Math.max(...web.rows[1].filter((_, i) => i % 4 === 3)), [one, two] = web.roads.find(({ pair }) => pair?.every(Boolean)).pair;
  web.stand(spots, 16);
  assert.equal(heat(), 0);
  for (let i = 0; i < 6; i++) web.warm(two.place, one.place);
  web.stand(spots, 16);
  const hot = heat();
  assert.ok(hot > 0.4);
  web.stand(spots, 4000);
  assert.ok(heat() < 0.4 * hot);
  assert.equal(web.stand(spots, 60_000), false, "and then nothing moves any more");
});

test("S66 a browser keeps a few skies in numbers and marks, and once its device was cut off none any more, however late the picture wants to write", () => {
  const kept = {}, was = [globalThis.localStorage, globalThis.document];
  globalThis.localStorage = Object.defineProperties(kept, Object.fromEntries(Object.entries({ setItem: (key, text) => { kept[key] = text; }, removeItem: (key) => { delete kept[key]; } }).map(([name, value]) => [name, { value, enumerable: false }])));
  globalThis.document = { documentElement: { hidden: false } };
  try {
    kept[SKIES + "Harbour map 1192 692"] = "written by an old version";
    for (let i = 0; i < KEPT + 3; i++) keepSky(SKIES + "#a " + i, () => "sky " + i);
    assert.deepEqual(Object.keys(kept), Array.from({ length: KEPT + 1 }, (_, i) => SKIES + "#a " + (i + 2)), "the names are gone, and the oldest sizes");
    for (const key of Object.keys(kept)) delete kept[key]; // what the wiping does
    document.documentElement.hidden = true;
    keepSky(SKIES + "#a 1", () => assert.fail("nobody asks for it any more"));
    assert.deepEqual(kept, {});
  } finally { [globalThis.localStorage, globalThis.document] = was; }
});
