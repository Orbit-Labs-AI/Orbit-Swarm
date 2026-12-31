import { Air, chainOf } from "./air.js";
import { Beads } from "./beads.js";
import { above, REST } from "./clusters.js";
import { eased, hold, lasting, leash, lookAt, nearEnough, starSize, swayOf, wayBetween } from "./camera.js";
import { markOf } from "./disc.js";
import { h, render } from "./dom.js";
import { Feed } from "./feed.js";
import { Film, Playhead } from "./film.js";
import { flat } from "./flat.js";
import { Flights } from "./flights.js";
import { footOf, galaxiesOf } from "./galaxy.js";
import { grip } from "./grip.js";
import { icon, MODELS } from "./icons.js";
import { legend } from "./legend.js";
import { light } from "./light.js";
import { keepSky, opened, sealed, SKIES } from "./memory.js";
import { Names, progress, spokenOf, tipOf } from "./names.js";
import { Glow, Web } from "./nebula.js";
import { headingOf } from "./answer.js";
import { openNotices } from "./mine.js";
import { Orbits } from "./orbits.js";
import { select, tabs, taskName, zoneName } from "./parts.js";
import { arrange, FLAT, GRAIN, quietOf } from "./plan.js";
import { portrait } from "./portrait.js";
import { Reel } from "./reel.js";
import { choose, open, refine, route, step } from "./route.js";
import { language, learn, moves, t, theme } from "./say.js";
import { Room, Scene } from "./scene.js";
import { FIELDS, KINDS, STARS, TONES, ZONES } from "./shade.js";
import { signsOf } from "./signs.js";
import { deepOf, depthIn, edgeAt, eyeOf, isTold, leanOf, liesAt, placedAt, seenBy, spanOf, toDepth, under, wayIn } from "./space.js";
import { ask, changed, isPast, isUnder, isWork, onPatch, present, scope, slice, state } from "./store.js";
import { Thrift, THRIFT } from "./thrift.js";
import { explainAgain } from "./tip.js";
import { Tour } from "./tour.js";
import { Wake } from "./wake.js";
import { clock, count, day, some, when } from "./words.js";
import { yarnOf } from "./yarn.js";

learn({
  End: "结束", "The swarm over time": "Swarm时间演变", now: "现在", "the end": "结束", Play: "回放", Pause: "暂停", Speed: "速度", Length: "时长",
  "All in a minute": "1分钟回放", "Real time": "原速", "10×": "10 倍速", "60×": "60 倍速", "600×": "600 倍速", "Retry replay": "重新加载回放", Hour: "一小时", Day: "一天", All: "全部",
  "Loading {clock}": "正在载入{clock}", "The record of this time did not come.": "这段时间的记录没有载入。", "# thing": "{n} 件", "# things": "{n} 件", "Back to now": "回到现在", "Back to the whole": "返回全局", "Back to {zone}": "返回{zone}",
  "{n} more zones": "另有{n}个分区",
  "While you were away, from {from} to {to}": "你不在的时候，{from}至{to}", "{things} still wait for you": "{things}仍等你处理", "Waits for you, {n} of {all}": "等你处理，第{n}件，共{all}件", "Go on": "继续", "Leave the replay": "退出补看",
  "Arrow keys go to the next star, Page Down to the next most pressing task, Enter comes near and then opens it, Escape goes back": "方向键移到相邻的恒星，Page Down 移到下一个最紧要的任务，Enter 靠近并打开，Escape 返回",
  "The swarm as a sky: zones are clusters, tasks are stars, sessions are the planets around them": "Swarm星图：分区是星团，任务是恒星，会话是环绕恒星的行星",
});
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const LISTS = { taskStates: ["waiting", "ready", "doing", "verify", "landing", "held", "done", "dropped"], sessionStates: ["starting", "working", "idle", "waiting", "blocked", "held", "visited", "lost", "closed"], models: Object.keys(MODELS) };
const SPEEDS = { 1: "Real time", 10: "10×", 60: "60×", 600: "600×", whole: "All in a minute" }, SPANS = { hour: "Hour", day: "Day", all: "All" };
const STANDING = 40; // so many arcs of one kind stand in the picture at most, the latest ones
const NAME = 24, FACTS = 21; // how high a line of a name is, and the one with its figures
const LATELY = 4 * MINUTE, ASKED = 3 * 3600, CALM = 28, TELL = 110, NARROW = 620, WHOLE = 960, LABEL = 164, ROUND = 520; // ms, seconds, ms, ms, px, px, px, and the seconds in which a busy zone turns once
/** How large the stars are by their state, next to one of middle size. */
const SIZES = { waiting: 0.62, ready: 0.8, doing: 1.26, verify: 1.16, landing: 1.16, held: 1.42, done: 0.88, gone: 0, lead: 1.75 };

/** What is looked at: the present, or a time AT of the record that stands or plays. */
const look = new Playhead();
let span = "all";
/** What the parts of the picture share. */
const view = {
  at: 0, seek: 0, speed: 1, film: null, scene: null, moment: null, plan: null, spots: [], beads: new Beads(), orbits: new Orbits(), flights: null, colors: null, live: true, traces: [], asked: [], talking: [], halted: [], past: 0,
  // where one is: the zone, the star in it, what one has chosen and what one points at; the camera, and the one that somebody holds by hand
  zone: null, star: null, chosen: null, near: null, lit: null, chain: [], cam: null, goal: null, arrived: 1, own: null, seat: null,
  // what the shaders and the lists reckon with
  seconds: 0, flow: 40, breath: 0, sway: 0, dim: 0, chained: 0, close: 0, title: [-1e3, -1e3], sizes: new Float32Array(STARS.length), fields: Array.from({ length: 6 }, () => new Float32Array(4 * FIELDS)), galaxies: [], web: new Web(), glow: new Glow(),
  // the eye that looks now, and the same without leaning aside, which holds the names still
  eye: null, still: null, aside: [0, 0], hand: [0, 0],
  sight: () => sightOf(),
  shown: (place) => view.fields[SIZE][4 * place] ?? 0,
  toScreen: (x, y, z = 0) => seenBy(view.eye, x, y, z),
  /** Somebody at the place AT in space, as the lines between them need him. */
  standing: (at, place) => { const [x, y] = seenBy(view.eye, ...at); return { x, y, at, place }; },
  /** The way of a message from A to B as the eye sees it (space.js): along the road between two galaxies, or in a bow over the plane of one. */
  wayOf: (a, b) => { const { points, swings } = view.web.wayOf({ ...a, place: view.film.zoneIn(a.place) }, { ...b, place: view.film.zoneIn(b.place) }, view.spots); return wayIn(view.eye, points, swings); },
};
/** The lines of the table of galaxies (shade.js). */
const MIDDLE = 0, LEAN = 1, WAVE = 2, SIZE = 3, WORK = 4, TIP = 5;
const air = new Air(), waves = view.fields[WAVE], thrift = new Thrift();
let stage = null, painter = null, names = null, band = null, words = {}, feed = null, room = null, planOf = "", filmOf = null, way = null, isSeen = true, begun = 0;
let frame = 0, before = 0, wasQuick = false, drawn = 0, restless = 0, wordsDue = true, toldAt = 0, noted = 0, goalOf = "", litOf = "";
/** The places in the sky are found anew only when what they depend on has changed: the page, its size or its letters, or what a zone has to hold. */
let placesDue = true, headOf = "";
/** The web is laid anew with the next picture: the very first one brings the stars and their names at once, the space between them follows. */
let webDue = false;

// Keep the live hand one server batch behind the clock, so arrivals within a batch retain their spacing.
const end = () => tour ? Math.max(view.film.from + 1, tour.to) : isPast() ? present() : Math.max(view.film.from, present() - 220);
const start = () => Math.max(view.film.begin, tour ? tour.from : span === "hour" ? end() - HOUR : span === "day" ? end() - DAY : 0);
const speed = () => look.playing ? look.rate : look.live && !isPast() ? 1 : 0;
/** The hours that somebody was away, while he looks at them; the address names them (away.js). */
let tour = null;
const spanAway = () => { const { since, until } = route().params, [from, to] = [Number(since), Number(until)]; return from > 0 && to > from ? { from, to } : undefined; };
/** Whether the time that is shown has an end of its own, a chapter or the hours away, and doesn't run on into the present. */
const isClosed = () => isPast() || Boolean(tour);
export const isLive = () => look.live;
export const shownAt = () => (look.live ? end() : look.at);
export const theView = () => view;
export const theFeed = () => feed;
/** The only zone at the top, if there is just one: the whole and that zone are the same then. */
const alone = () => { const tops = [...state.zones.keys()].filter((id) => !above(id, (one) => state.zones.has(one))); return tops.length === 1 ? tops[0] : undefined; };
/** The zone that is the whole of this page. */
const wholeZone = () => state.zone ?? alone();
/** The zone that one looks at from near, if any. */
const nearZone = () => { const { zoom } = route().params; return state.zones.has(zoom) && isUnder(zoom, state.zone) ? zoom : wholeZone(); };
/** The zone of which one reads beside the picture: that of the star that one has gone to, which may lie elsewhere than where one came from. */
export const hereZone = () => (nearStar() && view.film?.zones[view.place]) || nearZone();
/** Whether one sees the whole of the board, which may be a single zone, and hasn't gone near to anything. */
export const isWhole = () => !state.zone && !nearStar() && nearZone() === wholeZone();
/** The star or planet that one has gone to: task/ID or session/NAME. */
const nearStar = () => (/^(task|session)\//.test(route().params.near ?? "") ? route().params.near : undefined);

/** The record is there after a tenth of a second or so. Only if it takes much longer the picture begins with what the page knows already. */
const PATIENCE = 1500;
/** What has no event of its own in the log has changed within so many ms before one hears of it. */
const LATE = 2000;
let isBrief = false, asked = 0, wasFailed = false;
const reel = new Reel({
  read: (span) => ask("replay", { ...scope(), ...span }, { fresh: true }),
  show(film) {
    show(film);
    const at = Number(route().params.at);
    if (at) seek(at);
    draw();
    changed();
  },
  heard() {
    restless = Math.max(restless, performance.now() + 250);
    wordsDue = true;
    if (canMove()) wake(); else draw();
    if (reel.failed !== wasFailed) { wasFailed = reel.failed; changed(); }
  }
});
function show(film, brief = false) {
  isBrief = brief;
  Object.assign(view, { film, cut: film.cut, scene: new Scene(film), moment: null, galaxies: [], beads: beadsOf(film), orbits: new Orbits(), flights: new Flights(film), traces: [], asked: [], talking: [], halted: [], lit: null, chain: [], part: null });
  room = view.colors = null;
  planOf = litOf = "";
  placesDue = true;
  broken.clear();
  air.clear();
}
/** The stars of FILM, each at the place that its galaxy keeps for it. */
const beadsOf = (film) => new Beads(({ id, zone }) => { const galaxy = view.galaxies[zone]; return galaxy?.places[galaxy.indexOf(id)] ?? [0, 0, 0]; }, (id) => film.tasks.get(id)?.size);
let grown = "";
/** Gives every task that the film knows its place in the galaxy of its zone; whoever has one keeps it. */
function grow() {
  const { film, beads } = view, key = [film.taken, film.cut, film.tasks.size, film.zones.length].join();
  if (key === grown && view.galaxies.length) return;
  grown = key;
  const before = view.galaxies;
  view.galaxies = galaxiesOf(film, before, before.length ? {} : remembered()?.galaxies);
  if (view.galaxies.some((one, i) => before[i] && before[i] !== one)) beads.settle();
  for (const spot of view.spots) if (spot && !spot.isModule) spot.galaxy = view.galaxies[spot.place];
  view.glow.isOld = true;
  if (before.length) remember();
}
/** The parts of the picture that failed. */
const broken = new Set();
/** One part that fails must not take the whole picture with it: it is told once in the console and left out until the next record. */
function part(name, work) {
  if (broken.has(name)) return undefined;
  try { return work(); } catch (error) {
    broken.add(name);
    console.error("sky: left out " + name, error);
    return undefined;
  }
}
/** Something in the past of the film has become different, or an older part of it has come: everything that was drawn from it begins anew, and the picture goes on from where it is. */
function again() {
  const { film, flights } = view;
  Object.assign(view, { cut: film.cut, scene: new Scene(film), flights: new Flights(film) });
  view.flights.follow(flights);
  litOf = "";
}
/** The record of the present scope. Until it has come the picture shows how things stand now. */
function fetchFilm() {
  const key = state.range;
  if (filmOf === key) return;
  filmOf = key;
  look.pause();
  look.live = true;
  missed = Infinity;
  view.seek++;
  Object.assign(view, { cam: null, own: null, near: null });
  feed.clear();
  show(Film.of(state, present(), LISTS), true);
  asked = performance.now();
  setTimeout(draw, PATIENCE);
  reel.begin();
}
/** Since when something has changed that the sky hasn't heard of yet: while another page is open it asks for nothing, and for all of it at once when it is seen again. */
let missed = Infinity;
function catchUp() {
  if (missed === Infinity || !stage?.isConnected) return;
  reel.changed(missed);
  missed = Infinity;
}
const canMove = () => moves() && !document.hidden && isSeen;
onPatch((patch) => {
  if (!view.film || isPast() || filmOf !== state.range) return;
  const { zone, machine } = scope(), { film } = view, now = performance.now(), fits = (row) => row && isUnder(row.zone, zone) && (!machine || (row.machine ?? "here") === machine);
  const events = patch.events.filter(fits), rows = Object.entries(patch.rows).filter(([, row]) => fits(row)), kindOf = (ref) => ref.slice(0, ref.indexOf("/"));
  // what the log doesn't tell: a state that was changed without a word, and a reader who got a message later
  const isUntold = ([ref, row]) => (kindOf(ref) === "task" ? isWork(row) && film.taskStates[film.tasks.get(row.id)?.track.at(-1)] !== row.state : kindOf(ref) === "message" && film.readersOf(row.id) > 0 && row.readers > film.readersOf(row.id));
  if (events.length || rows.some(isUntold)) {
    missed = Math.min(missed, patch.now - LATE, ...events.map((one) => one.at));
    catchUp();
  }
  for (const [ref, row] of rows) if (kindOf(ref) === "session") {
    if (canMove() && look.live && turns.has(row.name) && turns.get(row.name) !== row.turns) { air.turn(row.name, now); restless = Math.max(restless, now + 250); wake(); }
    if (row.state === "closed") turns.delete(row.name); else turns.set(row.name, row.turns);
  }
});
/** How many turns each session had taken when one last heard of it. */
const turns = new Map();

/** To another time. What is chosen by hand stands in the address, so that a link shows the same moment. */
export function seek(at) {
  look.seek(at, tour ? start() : view.film.from, end());
  if (tour) { look.live = false; tour.seek(look.at); }
  view.seek++;
  if (look.live) feed.stop();
  else feed.active = true;
}
function sought(at) {
  seek(at);
  air.clear();
  clearTimeout(noted);
  noted = setTimeout(() => refine({ at: look.live ? undefined : Math.round(look.at) }), 300);
  wordsDue = true;
  wake();
  changed();
}
/** Begins the replay of the hours away as soon as the address names them and the record is there, and ends it when the address doesn't any more. */
function visit() {
  const span = spanAway();
  if (isBrief || !view.film || (tour ? tour.isOf(span) : !span)) return;
  look.pause();
  tour = span ? new Tour(span, openNotices().map((one) => ({ id: one.id, at: one.at, title: headingOf(one) }))) : null;
  if (tour) { look.at = start(); look.live = false; play(); }
  else { look.choose("whole", start(), end(), isPast()); sought(Infinity); }
}
const leave = () => step({ since: undefined, until: undefined, at: undefined });
function play() {
  if (reel.failed) { reel.retry(); changed(); return; }
  if (look.playing) look.pause();
  else {
    if (look.live || look.at >= end() || look.at < start()) { view.seek++; tour?.seek(-1); }
    tour?.goOn();
    feed.active = true;
    look.play(start(), end(), isClosed());
    if (tour) look.choose(tour.rate, start(), end(), true);
  }
  wordsDue = true;
  wake();
  changed();
}

const wake = () => { frame ||= requestAnimationFrame(tick); };
/** Something goes on that is worth a movement: the present with somebody at work, or a record that plays. */
const isAlive = () => canMove() && (look.playing || (thrift.level < THRIFT.still && look.live && !isPast() && view.moment?.working > 0));
/** Pictures are drawn only while something moves: every frame for what is quick, every second one for what flows along. With nobody at work the sky comes to rest. */
function tick(now) {
  frame = 0;
  if (!stage?.isConnected || document.hidden || !isSeen) { before = 0; look.suspend(); return; }
  const isQuick = look.playing || view.flights?.busy || way || view.own || now < restless;
  if (!isQuick && now - drawn < CALM) return wake();
  const passed = before ? Math.min(100, now - before) : 16;
  if (before && isQuick && wasQuick && thrift.frame(now - before)) sharpen();
  wasQuick = isQuick;
  before = now;
  if (look.playing) {
    const { film } = view, isWaiting = look.waits;
    look.tick(now, end(), isClosed(), Math.min(tour?.goal ?? Infinity, film.time(film.heldUntil(film.second(look.at)))));
    if (tour?.reaches(look.at)) look.pause();
    if (!look.playing) { wordsDue = true; changed(); }
    if (look.waits !== isWaiting) showTime(look.at);
  }
  view.breath = toward(view.breath, isAlive() ? 1 : 0, passed, 900);
  view.flow += (view.breath * passed) / 1000;
  draw(now, passed);
  if (look.playing || view.flights?.busy || way || now < restless || view.breath > 0) wake();
  else before = 0;
}
/** VALUE a step of PASSED ms nearer to GOAL, most of the way within SOON; without time to pass it is there at once. */
function toward(value, goal, passed, soon) {
  const next = passed ? value + (goal - value) * (1 - Math.exp(-passed / soon)) : goal;
  return Math.abs(goal - next) < 0.004 ? goal : next;
}

let pen = null;
const probe = () => (pen ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true }));
/** The colors of the page as the picture needs them; read again when the theme changes. */
function palette() {
  const one = stage.appendChild(document.createElement("i")), tones = new Float32Array(3 * (TONES.length + KINDS)), ctx = probe();
  [...TONES, ...view.film.models.slice(0, KINDS)].forEach((name, i) => {
    one.style.color = `var(--${name})`;
    ctx.fillStyle = getComputedStyle(one).color;
    ctx.fillRect(0, 0, 1, 1);
    tones.set([...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((c) => c / 255), 3 * i);
  });
  one.remove();
  return { tones, isDark: theme() === "dark" };
}
/** The room that a name with its figures needs below its field. */
function nameSize(title, isNarrow, isOneLine) {
  const page = getComputedStyle(document.documentElement);
  probe().font = `600 ${page.getPropertyValue(isNarrow ? "--small" : "--text")} ${page.fontFamily}`;
  const wide = probe().measureText(title).width + 4, most = isNarrow ? 114 : LABEL, line = isNarrow ? FACTS : NAME;
  return wide <= most || isOneLine ? { w: Math.max(wide, isNarrow ? 96 : 146), h: line + FACTS } : { w: most, h: 2 * line + FACTS };
}

/**
 * What this browser keeps of the sky of the present, for each board, cut and size: the form of each zone with the order of its stars, the room that everything had and where it lay. So whoever comes back after hours finds it as he left it, while somebody
 * who was never here gets an order from scratch. A chapter that is over needs none of it: the same record always gives the same sky.
 */
const memory = () => { const { zone, machine } = scope(), box = stage?.querySelector(".picture"); return isPast() || !box?.clientWidth ? undefined : [SKIES + markOf([state.names?.board, zone, machine].join()), box.clientWidth, box.clientHeight].join(" "); };
function remembered() {
  const name = memory(), text = name && localStorage.getItem(name);
  try { return text ? opened(text) : undefined; } catch { return undefined; } // what cannot be read is laid out from scratch and written anew
}
/** What this browser remembered when the page was opened, and what was laid out last: {key, found}. */
let left, laid;
let keeping = 0;
function remember() {
  const name = memory();
  if (!name || isBrief) return;
  clearTimeout(keeping);
  keeping = setTimeout(() => {
    if (laid && room) keepSky(name, () => sealed(laid, room, view.film.zones, view.galaxies));
  }, 400);
}
/** Whether something has come for which there was no room when the places were found. */
const isFull = () => !room?.holds(view.scene);
/** All that has a place of its own in the sky, with the most that it will ever hold and its name: zones, modules and the lead. */
function nodesHere(isNarrow, isOneLine = false) {
  const { film } = view, kept = new Set();
  if (!room) { // as it was the last time, as long as everything still has room in it
    const places = remembered()?.roomFor(film.zones);
    room = new Room(film, !isPast());
    if (places) { const own = room.places; room.places = own.map((one, i) => places[i] ?? one); if (isFull() || own.some(({ people }, i) => people > 1 && !room.places[i]?.people)) room.places = own; }
  }
  if (isFull()) room = new Room(film, !isPast());
  const { places, leads } = room;
  const groups = [...film.groups.values()].filter(({ place }) => places[place]?.tasks), hasGroups = new Set(groups.map(({ zone }) => zone));
  film.zones.forEach((id, i) => { if (state.zones.has(id) && (places[i].tasks || places[i].people || hasGroups.has(i) || state.zones.get(id).state !== "closed")) for (let one = id; one; one = parentOf(one)) kept.add(one); });
  if (film.rest && places[film.zones.indexOf(REST)].tasks) kept.add(REST);
  const topOf = (id) => { while (parentOf(id)) id = parentOf(id); return id; }, near = (id) => 1 / (1 - deepOf(topOf(id)));
  const zones = film.zones.map((id, i) => ({ id, place: i, ...places[i], title: id === REST ? t("{n} more zones", { n: film.rest }) : zoneName(id), parent: parentOf(id), near: near(id), lean: leanOf(view.galaxies[i].shape), wide: view.galaxies[i].broad * (isPast() ? 1 : 1.05), whole: view.galaxies[i].wide / (view.galaxies[i].broad || 1), feet: view.galaxies[i].feet.map((one) => one * (isPast() ? 1 : 1.05)) })).filter((z) => kept.has(z.id));
  const groupId = (place) => (film.groups.has(place) ? "module/" + film.groups.get(place).module.id + " " + film.zones[film.groups.get(place).zone] : film.zones[place]);
  // a module around others has a place too, even if all its tasks lie in those
  const around = new Set(groups.flatMap(({ place }) => { const way = []; for (let one = place; film.groups.has(one); one = film.groups.get(one).within) way.push(one); return way; }));
  const modules = [...around].map((place) => film.groups.get(place)).filter(({ zone }) => kept.has(film.zones[zone])).map(({ place, zone, module, within }) => ({ id: groupId(place), place, zone, module, isModule: true, tasks: places[place]?.tasks ?? 0, people: 0, title: taskName(module.id), parent: groupId(within) }));
  const quiet = quietOf(zones, (id) => film.tasks.values().reduce((n, task) => n + (isUnder(film.zones[task.zone], id) ? 1 : 0), 0));
  return { modules, zones: [...zones.map((z) => (quiet.has(z.id) ? { ...z, isQuiet: true, name: { w: 0, h: 0 } } : { ...z, name: nameSize(z.title, isNarrow, isOneLine) })), ...(leads.people ? [{ id: "", place: film.zones.length, isLead: true, tasks: 0, wide: 0, near: 1, people: leads.people, name: { w: 64, h: NAME + FACTS } }] : [])] };
}
/** The nodes with their places in space as the spots of the picture, by the number of their place; what was there already, in OLD, glides from where it is. A module is the part of its galaxy in which its stars lie. */
function spotsOf({ nodes, grain }, modules, { width, height, focal }, old = []) {
  const { galaxies } = view, spots = [], stood = new Map(old.filter(Boolean).map((spot) => [spot.id, spot]));
  for (const n of nodes) {
    // it lies so deep that from far one sees it where the plan has put it
    const known = stood.get(n.id), plan = { width, height, focal }, hub = placedAt(plan, [n.x, n.y], n.near), [x, y] = placedAt(plan, [n.disc.x, n.disc.y], n.near);
    spots[n.place] = { ...n, lean: n.lean ?? [1, 0, 1, 0], hub, grain, galaxy: galaxies[n.place], disc: { x, y, reach: n.disc.reach / n.near }, low: n.low / n.near, turn: known?.turn ?? 0, spin: known?.spin ?? 0, pace: known?.pace ?? 0, at: known?.at ?? hub, count: known?.count, edge: known?.edge ?? 0, isAlone: !n.hasParts };
  }
  for (const m of modules) {
    const body = spots[m.zone], known = stood.get(m.id), stars = body?.galaxy.ids.flatMap((id, i) => (view.film.tasks.get(id)?.place === m.place ? [body.galaxy.places[i]] : []));
    if (!stars?.length) continue;
    const q = [0, 1, 2].map((n) => stars.reduce((sum, one) => sum + one[n], 0) / stars.length), wide = Math.max(...stars.map((one) => Math.hypot(one[0] - q[0], one[1] - q[1]))) + 0.75;
    spots[m.place] = { ...m, body, q, wide, lean: body.lean, grain, turn: 0, count: known?.count, edge: known?.edge ?? 0, disc: { x: body.hub[0], y: body.hub[1], reach: wide * grain }, isAlone: true };
  }
  // a zone knows everything that lies in it: that hangs its name below, and turns with it
  for (const spot of spots) for (let one = spot; one; one = one.parent && spots.find((other) => other?.id === one.parent)) (one.inside ??= []).push(spot);
  return spots;
}
/** Where everything stands in the picture that one looks at, stretched to one of this size. The first moments don't count: until the letters and the record have come, the same page always gets the same picture. */
const SETTLED = 1500;
function asItStands(width, height, isFree) {
  const { plan, spots } = view;
  if (!begun || performance.now() - begun < SETTLED || plan.isFree !== isFree) return undefined;
  const x = width / plan.width, y = isFree ? 1 : height / plan.height, from = eyeOf({ x: plan.width / 2, y: plan.height / 2, k: 1 }, plan), at = (px, py, z) => { const [a, b] = seenBy(from, px, py, z); return { x: a * x, y: b * y }; };
  const places = spots.filter((spot) => spot && !spot.isModule).map(({ id, hub, disc }) => [id, { ...at(...hub), disc: at(disc.x, disc.y, hub[2]) }]);
  return { grain: plan.grain, height: plan.height, last: x === 1 && y === 1 ? plan.last : undefined, places: new Map(places) };
}
/** Finds the places anew when the size, the zones or what they have to hold has changed. Afterwards everything glides there. */
function measure(now) {
  const box = stage.querySelector(".picture"), width = box.clientWidth;
  if (!width) return;
  placesDue = false;
  const isNarrow = width < NARROW, isFree = width < WHOLE, height = isFree ? parseFloat(getComputedStyle(box).getPropertyValue("--least")) : box.clientHeight;
  grow();
  const { zones: nodes, modules } = nodesHere(isNarrow), key = JSON.stringify([width, height, [...nodes, ...modules].map((n) => [n.id, n.tasks, n.isLead ? n.people : n.people > 0, n.title, n.parent, n.name && [Math.round(n.name.w), n.name.h]]), state.boardTitle, state.boardDescription]);
  if (key === planOf) return;
  const isFirst = !planOf || !view.plan, own = box.getBoundingClientRect(), old = isFirst ? [] : view.spots;
  planOf = key;
  // the line of figures has room for some more of them, which come while the record plays
  const wide = 0.8 * stage.querySelector(".head").clientWidth, blocks = isNarrow ? [] : blocksHere(own, wide).filter(([, y, , h]) => y < own.height && y + h > 0);
  const beside = blocks.find(([x, , , h]) => x > width / 2 && h > height / 2), free = beside ? beside[0] - 12 : width, middle = [free / 2, height / 2 + 24];
  // in the first moments, in which letters and rows still come, everything begins where it lay the last time, and only for who was never here from scratch
  if (isFirst) left = remembered();
  const own_ = isFirst ? undefined : asItStands(width, height, isFree), found = (own_ ? undefined : left?.foundFor(key, nodes)) ?? arrange(nodes, { width, height, isFree, blocks, middle, seat: Math.min(300, 0.42 * width), before: own_ ?? left?.stood(nodes) });
  laid = { key, found };
  remember();
  view.plan = { width, height: found.height, isFree, grain: found.grain, last: found.last, middle: isNarrow ? [width / 2, found.height / 2] : middle, free, blocks };
  view.plan.focal = depthIn(view.plan);
  view.spots = spotsOf(found, modules, view.plan, old);
  webDue = true;
  view.glow.isOld = true;
  box.style.setProperty("--high", isFree ? found.height + "px" : "");
  if (isFirst) view.cam = null;
  sharpen();
  stage.querySelector("canvas.sky").style.height = found.height + "px";
  view.seat = null;
  restless = now + 1200;
  wordsDue = true;
}

/** How much two zones have to do with each other, by their places: the messages between them and the tasks of one that wait for those of the other. */
function tiesOf(film) {
  const ties = new Map(), add = (a, b, n) => { if (a >= 0 && b >= 0 && a !== b) { const key = a < b ? a + " " + b : b + " " + a; ties.set(key, (ties.get(key) ?? 0) + n); } };
  for (const task of film.tasks.values()) for (const id of task.needs) add(task.zone, film.tasks.get(id)?.zone ?? -1, 12);
  film.spoken((a, b) => add(a, b, 1));
  const most = Math.max(1, ...ties.values());
  return (a, b) => Math.sqrt((ties.get(a < b ? a + " " + b : b + " " + a) ?? 0) / most);
}
/** What the page has written over the picture and beside it, each as [x, y, width, height] in the picture, whose place on the page is OWN: the lines of the head as far as their words reach, that of the figures at least WIDE, its buttons, the lists. */
const inPicture = (own) => (r) => [r.left - own.left, r.top - own.top, r.width, r.height];
const linesHere = (own, wide = 0) => [...stage.querySelectorAll(".head > :is(h1, p)")].flatMap((one) => { const range = document.createRange(); range.selectNodeContents(one); const [x, y, w, h] = inPicture(own)(range.getBoundingClientRect()); return w ? [[x, y, one.matches(".tally") ? Math.max(w, wide) : w, h]] : []; });
const blocksHere = (own, wide) => [...linesHere(own, wide), ...[...stage.querySelectorAll(".head > :not(h1, p), .beside")].map((one) => one.getBoundingClientRect()).filter((r) => r.width).map(inPicture(own))];
/** As many dots as the screen has, two for each pixel at most, and only one where the graphics card is slow. */
function sharpen() {
  const canvas = stage.querySelector("canvas.sky"), dots = Math.min(thrift.level < THRIFT.onePixel ? 2 : 1, devicePixelRatio), { width, height } = view.plan;
  Object.assign(canvas, { width: Math.round(width * dots), height: Math.round(height * dots) });
}
/** What one sees of the picture now, from its own top on: where the page scrolls it may be higher than the window. */
function sightOf() {
  const { top, height } = stage.querySelector(".picture").getBoundingClientRect(), bar = document.querySelector(".places")?.getBoundingClientRect(), foot = bar?.top > innerHeight / 2 && bar.width >= innerWidth ? bar.top : innerHeight, from = Math.max(0, -top), to = Math.min(height, foot - top);
  return to - from > 0.5 * Math.min(height, innerHeight) ? { top: from, bottom: to } : { top: 0, bottom: height };
}
/** The part of the picture that the page keeps free for what one has come near to, as far as one sees it. */
function seatOf() {
  if (!view.seat) {
    const own = stage.querySelector(".picture").getBoundingClientRect(), seat = stage.querySelector(".seat").getBoundingClientRect(), sight = sightOf(), top = Math.max(seat.top - own.top, sight.top), bottom = Math.min(seat.bottom - own.top, sight.bottom);
    view.seat = { x: seat.left - own.left + seat.width / 2, y: (top + bottom) / 2, width: seat.width, height: bottom - top };
  }
  return view.seat;
}
const spotOf = (id) => id && view.spots.find((one) => one?.id === id);
const sizeOf = () => [view.plan.width, view.plan.height];
/** The zone in which ID lies, as far as it is on this page. */
const parentOf = (id) => { if (!view.film) return undefined; let parent = view.film.parent(id); while (parent && !state.zones.has(parent)) parent = view.film.parent(parent); return parent; };
/** The zones that lie directly in ID, or those at the top. */
const partsOf = (id) => view.spots.filter((one) => one?.id && !one.isModule && one.parent === id);
/** The camera from which one zone fills the seat, with all zones in it and their names; lower where they would come under the words in the upper left corner. */
function toZone(spot) {
  const seat = seatOf(), camera = fitted(spot, seat), { width, height } = view.plan, all = spot.hasParts ? partsOf(spot.id) : [spot];
  const boxes = all.map(({ disc: { x, y, reach } }) => [(x - reach - camera.x) * camera.k + width / 2, (y - reach * (spot.hasParts ? FLAT : spanOf(spot.lean, 0, 1)) - camera.y) * camera.k + height / 2, 2 * reach * camera.k]);
  const top = Math.max(-Infinity, ...(view.blocks ?? []).filter(([x, y, w, h]) => x < seat.x && boxes.some(([a, b, c]) => a < x + w && a + c > x && b < y + h)).map(([, y, , h]) => y + h + 8)), foot = seat.y + seat.height / 2;
  return top > seat.y - seat.height / 2 && foot - top > 160 ? fitted(spot, { ...seat, y: (top + foot) / 2, height: foot - top }) : camera;
}
function fitted(spot, seat) {
  const { grain } = view.plan, nearest = GRAIN / grain;
  if (!spot.hasParts) {
    const [x, y, z] = spot.hub ?? [spot.x, spot.y, spot.z], reach = Math.max(spot.edge, 12);
    return lookAt([x, y, z], [seat.x, seat.y], sizeOf(), Math.max(1, Math.min(Math.min(seat.width / 2 / spanOf(spot.lean, 1, 0), seat.height / 2 / Math.max(0.4, spanOf(spot.lean, 0, 1))) / (reach + 14), nearest)));
  }
  const parts = partsOf(spot.id), boxOf = (k) => {
    const own = spot.edge && { x: spot.hub[0] * k, y: spot.hub[1] * k, w: spot.edge * k, h: spot.edge * FLAT * k, below: 0 }, all = [...(own ? [own] : []), ...parts.map(({ disc: { x, y, reach }, name }) => ({ x: x * k, y: y * k, w: Math.max(reach * k, name.w / 2), h: reach * FLAT * k, below: 6 + name.h }))];
    return [Math.min(...all.map((o) => o.x - o.w)), Math.min(...all.map((o) => o.y - o.h)), Math.max(...all.map((o) => o.x + o.w)), Math.max(...all.map((o) => o.y + o.h + o.below))];
  };
  let [low, high] = [1, Math.max(1, nearest)];
  for (let i = 0; i < 14; i++) { const k = (low + high) / 2, [a, b, c, d] = boxOf(k); if (c - a <= seat.width && d - b <= seat.height) low = k; else high = k; }
  const [a, b, c, d] = boxOf(low);
  return lookAt([(a + c) / 2 / low, (b + d) / 2 / low, spot.hub[2]], [seat.x, seat.y], sizeOf(), low);
}
/** The camera from which the stars of one module fill the left of the seat; at the right there is room for words about it. */
function toModule(spot) {
  const seat = seatOf(), isWide = seat.width >= 560, half = isWide ? 0.3 * seat.width : seat.width / 2, k = Math.max(1, Math.min(half / (spot.edge + 14), seat.height / 2 / FLAT / (spot.edge + 14), GRAIN / view.plan.grain));
  return lookAt([spot.x, spot.y, spot.z], [isWide ? seat.x - seat.width / 2 + half : seat.x, isWide ? seat.y : seat.y - 0.2 * seat.height], sizeOf(), k);
}
/** The camera from which one star stands large with its planets, and beside it there is room for words; or the one that sees it at the same place from farther away, K times as large. */
function toStar(index, k = nearEnough(view.plan.grain, seatOf())) {
  const seat = seatOf(), isWide = seat.width >= 560;
  return lookAt(view.beads.placeOf(index, view), [isWide ? seat.x - 0.14 * seat.width : seat.x, isWide ? seat.y : seat.y - 0.16 * seat.height], sizeOf(), k);
}
/** The task whose star belongs to a name: the task itself, or that of the session. */
function taskOf(ref) {
  const [kind, id] = ref ? [ref.slice(0, ref.indexOf("/")), ref.slice(ref.indexOf("/") + 1)] : [];
  return kind === "task" ? id : kind === "session" ? view.orbits.of(id)?.task ?? undefined : undefined;
}
/** Where the stars of the module ID stand: in the zone that one looks at, or where there are most of them. */
const groupOf = (id) => view.spots.filter((one) => one?.isModule && one.module.id === id).sort((a, b) => Boolean(view.inside?.has(b.place)) - Boolean(view.inside?.has(a.place)) || b.tasks - a.tasks)[0];
/** The places that lie in the zone PLACE: its own, those of the zones in it, and those of the modules in all of these. */
function insideOf(place) {
  const { zones, groups } = view.film, found = new Set(zones.flatMap((one, i) => (isUnder(one, zones[place]) ? [i] : [])));
  for (const group of groups.values()) if (found.has(group.zone)) found.add(group.place);
  return found;
}
/** The camera for what one has gone to: a star, a module, a zone or the whole. */
function goalHere() {
  const { star, module, zone, plan } = view, spot = module ? groupOf(module) : spotOf(zone);
  return star ? toStar(view.beads.indexOf(star)) : module ? toModule(spot) : spot ? toZone(spot) : { x: plan.width / 2, y: plan.height / 2, z: 0, k: 1 };
}
/** The camera comes PASSED ms nearer to GOAL, most of the way within SOON; without time to pass it is there at once. */
function glide(goal, passed, soon) {
  const share = passed ? 1 - Math.exp(-passed / soon) : 1, { cam } = view;
  view.cam = share < 1 ? { k: cam.k * (goal.k / cam.k) ** share, x: cam.x + (goal.x - cam.x) * share, y: cam.y + (goal.y - cam.y) * share, z: cam.z + (goal.z - cam.z) * share } : goal;
}
/** What the address names of the sky: the star and the zone that one has come near to. */
const whereTo = () => [nearStar(), nearZone()].join();
/** Turns the camera to where the address wants it, or follows the hand that holds it. */
function aim(now, passed) {
  const { beads, scene, spots } = view, chosen = nearStar(), task = taskOf(chosen), index = scene.bodies.has(task) ? beads.indexOf(task) : -1, id = nearZone(), spot = spotOf(id), module = view.film.modules.has(task) ? groupOf(task) : undefined;
  const place = index >= 0 ? view.film.zoneIn(beads.placeIn(index)) : module?.zone ?? spot?.place, { zones, groups } = view.film, key = [index >= 0 || module ? "star " + task : "", id ?? "", view.plan.width, view.plan.height].join();
  Object.assign(view, { zone: spot ? id : null, star: index >= 0 ? task : null, module: module ? task : null, chosen: index >= 0 || module || (chosen && view.orbits.people.has(chosen.slice(8))) ? chosen : null, inside: place === undefined ? null : place === view.place && view.inside?.of === zones.length + groups.size ? view.inside : Object.assign(insideOf(place), { of: zones.length + groups.size }), place });
  if (view.own && view.own.at !== whereTo()) view.own = null; // the address leads elsewhere, by a list, a step back or the tour: the hand has let go
  if (view.own) {
    const { own } = view;
    way = null;
    goalOf = key;
    seatOf(); // the card beside a star stands in it
    Object.assign(view, { goal: own, arrived: 1 });
    glide(own, moves() ? passed : 0, 55);
    if (Math.abs(view.cam.k / own.k - 1) > 0.002) restless = Math.max(restless, now + 60);
    return;
  }
  if (key !== goalOf) view.seat = null;
  const goal = view.goal = goalHere();
  if (!view.cam) [view.cam, way, goalOf] = [goal, null, key];
  else if (key !== goalOf) [way, goalOf] = [moves() ? { from: view.cam, start: now } : null, key];
  view.arrived = 1;
  if (!way) { // the words above or the places have moved a little: it follows without a jump
    const { cam } = view, isApart = Math.hypot(goal.x - cam.x, goal.y - cam.y) * goal.k + 200 * Math.abs(Math.log(goal.k / cam.k)) > 1.5;
    if (isApart) restless = Math.max(restless, now + 60);
    return glide(goal, isApart && moves() ? passed : 0, 160);
  }
  const path = wayBetween(way.from, goal, view.plan.width), e = Math.min(1, (now - way.start) / lasting(path.long));
  view.cam = e < 1 ? path.at(eased(e)) : goal;
  view.arrived = e;
  if (e >= 1) { way = null; wordsDue = true; }
}
/** Gives the camera back to the page: it glides to where the address wants it. */
function release() { view.own = null; goalOf = ""; wake(); }
/** The camera as somebody moves it by hand, which is at the point AT of the picture. Whoever goes near enough to a zone or to a star is there, and whoever goes far enough back is out of it again; the picture itself follows the hand, and close to the stars it is led on to one of them. */
function moved(cam, isZoom, at) {
  const { plan, spots, beads } = view, seat = seatOf(), was = view.own ?? view.cam, enough = nearEnough(plan.grain, seat), isNearer = isZoom && cam.k > was.k;
  if (["x", "y", "k"].every((name) => cam[name] === was[name])) return; // nearer than that nobody comes
  way = null;
  if (!isNearer) led = null;
  const index = view.star ? beads.indexOf(view.star) : isNearer ? leadsTo(eyeOf(cam, plan), at ?? [seat.x, seat.y]) : -1;
  // the eye looks at the depth of what one comes near to, so that this grows as it does under the hand; the picture stays the same by it
  const here = cam.k <= 1.02 ? 0 : index >= 0 ? beads.placeOf(index, view)[2] : nearestTo(seat)?.z ?? 0, own = view.own = hold(toDepth(cam, plan.focal, here), sizeOf(), 1 - here / plan.focal);
  if (view.cam) view.cam = toDepth(view.cam, plan.focal, here);
  if (isNearer && index >= 0) {
    const k = own.k = Math.min(own.k, enough), goal = toStar(index, k), dx = own.x - goal.x, dy = own.y - goal.y, share = Math.min(1, leash(k, enough, Math.min(seat.width, seat.height)) / (Math.hypot(dx, dy) * k || 1));
    [own.x, own.y] = [goal.x + dx * share, goal.y + dy * share];
  }
  if (isZoom) {
    const { k } = own, middle = under(eyeOf(own, plan), seat.x, seat.y, here), away = ({ disc }) => Math.hypot(disc.x - middle[0], disc.y - middle[1]), change = {};
    if (k <= 1.02) { Object.assign(change, { zoom: undefined, near: undefined }); }
    else {
      // the zone in which that star lies, or the one over which the hand is
      const spot = spotOf(view.zone), home = isNearer && index >= 0 ? view.film.zones[view.film.zoneIn(beads.placeIn(index))] : undefined, holds = (one) => home !== undefined && isUnder(home, one.id), next = home !== undefined ? partsOf(spot?.id).find(holds) : partsOf(spot?.id).sort((a, b) => away(a) - away(b))[0];
      if (next && k > 0.75 * toZone(next).k && (holds(next) || away(next) < 1.3 * next.disc.reach + 20)) change.zoom = next.id;
      else if (spot && spot.id !== wholeZone() && (k < 0.55 * toZone(spot).k || (!holds(spot) && away(spot) > 1.6 * spot.disc.reach + 20))) change.zoom = spot.parent;
      if (view.star && k < 0.5 * enough) change.near = undefined;
      else if (!view.star && index >= 0 && k > 0.8 * enough) change.near = "task/" + beads.tasks[index].id;
    }
    if (Object.keys(change).some((name) => route().params[name] !== change[name])) refine(change);
    // whoever is as near as one can be is where a click on the star would have brought him
    if (k <= 1.02 || (index >= 0 && k > 0.99 * enough)) { view.own = null; goalOf = ""; }
  }
  own.at = whereTo();
  wordsDue = true;
  restless = performance.now() + 500;
  if (canMove()) wake(); else draw();
}
/** The star to which a hand leads that comes nearer at the point AT of the picture, as EYE sees it: the nearest one in the light, and the same as long as the hand stays where it is. The eye makes for its depth. */
let led = null;
function leadsTo(eye, [px, py]) {
  const { beads, scene } = view;
  if (led && scene.bodies.has(led.id) && Math.hypot(led.at[0] - px, led.at[1] - py) < 24) return beads.indexOf(led.id);
  let best = -1, least = Infinity;
  for (let i = 0; i < beads.count; i++) if (scene.bodies.has(beads.tasks[i].id) && view.shown(beads.placeIn(i)) > 0.5) {
    const place = beads.placeOf(i, view), [x, y] = seenBy(eye, ...place), far = isTold(eye, place[2]) ? Math.hypot(x - px, y - py) : Infinity;
    if (far < least) [best, least] = [i, far];
  }
  led = best < 0 ? null : { id: beads.tasks[best].id, at: [px, py] };
  return best;
}

/** The galaxy that one sees nearest to the middle of SEAT. */
function nearestTo({ x, y }) {
  let best, least = Infinity;
  for (const spot of view.spots) if (spot && !spot.isModule) { const [a, b, large] = view.toScreen(spot.x, spot.y, spot.z), far = large ? Math.hypot(a - x, b - y) - spot.edge * large : Infinity; if (far < least) [best, least] = [spot, far]; }
  return best;
}
/** What one points at or has chosen, and what belongs to it: its sessions, their tasks, and what depends on it. */
function relate(second, isNew) {
  const own = view.near?.kind !== "zone" ? view.near?.ref ?? view.chosen : view.chosen, link = view.star ? undefined : chainHere(), ref = own ?? (link && "task/" + link.id), key = [ref, view.chosen].join();
  view.link = link?.id;
  if (key === litOf && !isNew) return;
  litOf = key;
  const { film, orbits, beads } = view, said = ref?.startsWith("message/") ? film.partners(Number(ref.slice(8))) : undefined, names = said && [...new Set([said.from, ...said.to])].filter(Boolean);
  const tasks = names ? names.map((name) => film.jobAt(film.sessions.get(name), second)).filter(Boolean) : ref?.startsWith("session/") ? film.sessions.get(ref.slice(8))?.jobs.map((job) => job.task) : undefined;
  view.lit = ref ? part("the threads", () => yarnOf(film).sync().light(ref, second, tasks, names)) ?? null : null;
  if (!view.lit) return; // what was bright stays so while the others come back
  if (said?.from) view.lit.said = said.to.map((name) => [said.from, name]);
  const task = view.lit.task, next = new Map();
  for (const one of film.tasks.values()) for (const id of one.needs) next.set(id, [...(next.get(id) ?? []), one.id]);
  view.chain = task ? chainOf(task, (id) => film.tasks.get(id)?.needs ?? [], (id) => next.get(id) ?? []) : [];
  // whoever points at a star sees with what it belongs together
  const module = film.modules.has(task) ? task : view.near?.ref === ref && !tasks ? film.tasks.get(task)?.module?.id : undefined, mates = new Set(module ? film.tasksOf(module).map(({ id }) => id) : []);
  const stars = new Set([task, ...mates, ...(tasks ?? []), ...view.chain.filter((one) => view.link || one.away <= 2).flatMap(({ from, to }) => [from, to])]);
  beads.light(stars);
  orbits.light((one) => one.task === task || mates.has(one.task) || view.lit.names.has(one.name));
}

/** Brings every field of stars PASSED ms nearer to its place, its size and its light; with 0 it is there at once. Says whether any of them still moves. */
function fieldsOf(passed) {
  const { film, spots, moment, fields } = view, sumOf = (states) => states.reduce((a, b) => a + b, 0), { last, busy } = reachedBy();
  let isMoving = false, isGliding = !passed;
  for (const n of [MIDDLE, LEAN, SIZE, WORK, TIP]) fields[n].fill(0);
  for (const spot of spots) if (spot) {
    const body = spot.body ?? spot, { grain, galaxy } = body, count = last[spot.isModule ? spot.zone : spot.place] ?? 0, one = moment.zones[spot.isModule ? spot.zone : spot.place], isIn = !view.inside || view.inside.has(spot.place), edge = spot.isLead ? 11 : spot.isModule ? spot.wide * grain : galaxy && count ? galaxy.wideOf(count) * grain : 0;
    spot.count = toward(spot.count ?? count, count, passed, 500);
    if (Math.abs(edge - spot.edge) > 0.2 || Math.abs(spot.count - count) > 0.2) isMoving = true;
    spot.edge = toward(spot.edge, edge, passed, 220);
    if (body === spot) {
      if (spot.at.some((value, i) => Math.abs(value - spot.hub[i]) > 0.1)) isMoving = isGliding = true;
      spot.at = spot.at.map((value, i) => toward(value, spot.hub[i], passed, 220));
    }
    // whoever comes near to one zone sees the others step back
    const shown = view.zone || view.star ? (isIn ? 1 : view.zone ? 0.2 : 0.55) : 1, was = spot.alpha ?? 1;
    spot.alpha = toward(was, shown, passed, 260);
    if (spot.alpha !== shown) isMoving = true;
    const working = one ? one.sessions.filter((s) => s.state === "working").length : 0, all = one ? sumOf(one.whole.states) : 0;
    // a zone turns as fast as people work in it, and rests while one is in it or points at something there
    if (body === spot) {
      const isHeld = (view.inside && spot.inside.some((other) => view.inside.has(other.place))) || (view.near && view.nearPlace === spot.place);
      spot.pace = toward(spot.pace, isAlive() && !isHeld && working ? Math.min(1.8, 0.55 + 0.14 * working) : 0, passed, 700);
      spot.turn += (spot.pace * passed * 2 * Math.PI) / (1000 * ROUND);
      spot.spin = -(galaxy?.shape.way ?? 1) * spot.turn; // the arms trail behind
      [spot.x, spot.y, spot.z] = spot.at;
    } else [spot.x, spot.y, spot.z] = liesAt(body, spot.q);
    // where people are at work the gas is lit, in the arm of a module as well as in all of the zone
    const here = busy.get(spot.place) ?? 0;
    spot.life = toward(spot.life ?? 0, here ? Math.min(1, 0.45 + 0.14 * here) : 0, passed, 1600);
    // the stars of a zone and those of its modules are one body
    fields[MIDDLE].set([body.x, body.y, body.z, body.spin % (2 * Math.PI)], 4 * spot.place);
    fields[LEAN].set(body.lean, 4 * spot.place);
    fields[SIZE].set([spot.alpha, body.grain, spot.edge, spot.count], 4 * spot.place);
    fields[WORK].set([spot.life, all ? progress(one.whole.states, film).done / all : 0, body.galaxy?.wind ?? 0, body.galaxy?.grainOf ?? 0], 4 * spot.place);
    if (galaxy?.count && body === spot) fields[TIP].set(galaxy.tipAt(Math.max(1.5, spot.edge / grain)), 4 * spot.place);
  }
  view.stir = isGliding ? view.seconds : 0; // while a galaxy glides to another place its gas goes with it
  if (view.web.stand(spots, passed, isGliding)) isMoving = true;
  return isMoving;
}
/** How far each galaxy has grown at this moment, by the last of its stars that is there, and how many people are at work in each cluster. */
function reachedBy() {
  const { scene, orbits, galaxies, seconds } = view, last = [], busy = new Map();
  // everything glides there, so in a replay it is enough to look some eight times a second
  if (reached.scene === scene && reached.galaxies === galaxies && (reached.step === scene.step || (look.playing && seconds - reached.at < 0.12 && seconds >= reached.at)) && reached.people === orbits.people) return reached;
  for (const { task } of scene.bodies.values()) { const n = (galaxies[task.zone]?.indexOf(task.id) ?? -1) + 1; if (n > (last[task.zone] ?? 0)) last[task.zone] = n; }
  for (const { state, body } of orbits.people.values()) if (state === "working") busy.set(body.place, (busy.get(body.place) ?? 0) + 1);
  return (reached = { last, busy, scene, galaxies, step: scene.step, at: seconds, people: orbits.people });
}
let reached = {};
/** Everything that a painter needs for the picture of VIEW, with what differs from one to the other in MORE. */
function skyOf(more) {
  const { film, beads, orbits, plan, cam, eye, web, glow, near, chosen, lit } = view, who = near?.kind === "session" ? near.id : chosen?.startsWith("session/") ? chosen.slice(8) : undefined;
  return {
    orbits, beads, view, ...view.colors, width: plan.width, height: plan.height, eye, fields: view.fields, web, glow: glow.of(view, view.isPortrait), stir: view.stir, sizes: view.sizes, now: view.seconds, flow: view.flow, second: view.scene.second, sway: view.sway, dim: view.dim, close: view.close, pace: Math.max(1, view.speed), drift: view.flow, star: lit?.task ? beads.indexOf(lit.task) : -1, planet: who ? orbits.of(who)?.index ?? -1 : -1,
    cooling: Math.max(1500, look.playing ? speed() * 1.6 : 0), flash: look.playing && speed() > 120 ? 0.45 : 1, past: view.past, frame: [0.1, 0, plan.free < plan.width ? plan.free : plan.width + 400, plan.height - 4], lead: Math.min(ZONES - 1, film.zones.length), clear: view.title, ends: [plan.free < plan.width ? plan.free : 1e6, plan.height - 2, plan.width < NARROW ? 0 : -1e3], ...more,
  };
}
/**
 * The sky of this moment in a frame of its own, WIDTH by HEIGHT with DOTS to a pixel, laid out anew without the lists beside it (portrait.js): `paint` draws it as it is so many seconds later, with the
 * messages that fly now if ISLIVE, and with every star in its place if not, so that two moments can be laid over each other; NAMES are the words that can be written into it. The picture on the page stays as it is.
 */
function framed(width, height, dots) {
  const { flow } = view, began = performance.now() / 1000, middle = [width / 2, height / 2];
  // whoever only reads which names it will say needs neither a canvas nor a graphics card
  let canvas, brush;
  const make = () => { canvas = Object.assign(document.createElement("canvas"), { width: width * dots, height: height * dots }); brush = painter?.gpu ? light(canvas) : flat(canvas); };
  const threads = new Air(), { zones, modules } = nodesHere(false, true), found = arrange(zones, { width, height, middle, seat: 300 }), plan = { width, height, grain: found.grain, middle, free: width, focal: depthIn({ width, height }) };
  const own = { title: [-1e3, -1e3], plan, spots: spotsOf(found, modules, plan), seat: { x: middle[0], y: middle[1], width: 0.86 * width, height: 0.8 * height }, near: null, lit: null, chain: [], dim: 0, chained: 0, aside: [0, 0], fields: view.fields.map((one) => new Float32Array(one.length)), web: new Web(), glow: new Glow(), isPortrait: true, sizes: new Float32Array(STARS.length) };
  /** Does WORK as if the page had this frame. */
  function inside(work) {
    const kept = Object.fromEntries([...Object.keys(own), "cam", "eye", "still", "flow", "seconds", "sway", "close", "isClose"].map((name) => [name, view[name]]));
    Object.assign(view, own);
    try { return work(); } finally { Object.assign(view, kept); view.beads.all(); view.orbits.renew(); }
  }
  function stand(later) {
    Object.assign(view, { seconds: began + later, flow: flow + later });
    fieldsOf(0);
    view.cam = goalHere();
    if (view.star) view.cam = lookAt(view.beads.placeOf(view.beads.indexOf(view.star), view), middle, [width, height], view.cam.k);
    starsOf();
  }
  return {
    colors: view.colors,
    names: inside(() => {
      stand(0);
      if (view.star) return [];
      return partsOf(spotOf(view.zone)?.id).map((spot) => {
        const [x, y] = footOf(spot, view.still), { done, all } = progress(view.moment.zones[spot.place].whole.states, view.film);
        return { x, y: y + 6, title: spot.title, facts: all ? done + " / " + all : "" };
      });
    }),
    paint(later = 0, isLive = false) {
      if (!brush) { make(); own.web.lay(own.spots, plan, tiesOf(view.film), view.film.tasks.size); }
      inside(() => {
        stand(later);
        if (!isLive) view.sway = 0;
        view.orbits.sync(view);
        threads.gather(view, 1000 * view.seconds);
        if (isLive) view.flights.locate(view);
        view.beads.all();
        view.orbits.renew();
        brush.paint(skyOf({ flights: isLive ? view.flights : null, lines: threads.lines, spots: threads.spots, dots, shown: 1, frame: [0.1, -90, width + 400, height + 400], ends: [1e6, 1e6, -1e3] }));
      });
      return canvas;
    },
    end() { brush?.end(); draw(); }
  };
}
/** How large the stars are by their state, and how far they sway, for the camera as it stands, and the eye that looks through it. */
function starsOf() {
  const { cam, plan, plan: { grain } } = view, star = starSize(grain, cam.k) / cam.k;
  view.eye = eyeOf(cam, plan, view.aside);
  view.still = eyeOf(cam, plan);
  STARS.forEach((name, i) => { view.sizes[i] = SIZES[name] * star; });
  view.sway = swayOf(grain, cam.k, GRAIN, canMove());
  view.close = Math.min(1, Math.max(0, (star * cam.k - 8) / 16));
  view.isClose = view.close > 0.4;
}

function draw(now = performance.now(), passed = 0) {
  if (document.hidden || !isSeen || !stage?.isConnected || !view.film || !painter) return;
  drawn = now;
  if (!view.colors) { view.colors = palette(); wordsDue = true; }
  const isAnew = view.cut !== view.film.cut;
  if (isAnew) again();
  const { film, scene, beads, orbits, colors } = view, isStill = !canMove(), seconds = now / 1000, at = shownAt(), second = film.second(at), last = scene.step, isBack = isAnew || second < scene.second, finished = scene.go(second), isNew = scene.step !== last || isBack || !view.moment, asIs = isStill ? 0 : passed;
  Object.assign(view, { live: look.live, at, speed: speed(), seconds });
  if (isBrief && now - asked < PATIENCE) { view.moment = scene.moment; return tell(at, now); }
  if (!isBrief && film.partAt(second) !== view.part) { view.part = film.partAt(second); reel.want(second); }
  if (isNew) view.moment = scene.moment;
  if (view.plan) grow();
  if (placesDue || isAnew || (isNew && (!look.playing || isFull()))) {
    render(stage.querySelector(".head"), words.head()); // the places keep clear of what stands there now, not of what stood there before
    measure(now);
  }
  if (!view.plan) return;
  const { spots, plan } = view, isJump = isBack || scene.step - last > 400, isFirst = !beads.count;
  if (isNew) {
    beads.sync(scene, seconds, isStill || isFirst ? 0 : isJump ? 1100 : 900);
    beads.sun(film.zones.length, view.moment.leads.length > 0, seconds);
    restless = Math.max(restless, now + 1700);
    wordsDue = true;
  }
  if (!view.heard || !look.playing && (isNew || wordsDue) || Math.abs(at - view.heard) >= (look.playing ? speed() * TELL : 1000)) {
    view.heard = at;
    view.traces = film.talk(at - (look.playing ? Math.max(LATELY, speed() * 1300) : LATELY), at);
    view.asked = film.asked(second).filter(q => second - q.second < ASKED);
    [view.talking, view.halted] = [film.talking(second), film.halted(second)].map((list) => list.slice(-STANDING));
  }
  const isFirstPicture = !begun;
  if (webDue && !isFirstPicture) { webDue = false; view.web.lay(spots, plan, tiesOf(film), film.tasks.size); }
  let isMoving = fieldsOf(asIs);
  if (!isStill && !isJump && !isFirst) for (const { task } of finished) {
    beads.flare(task.id, seconds);
    if (spots[task.place]) waves.set([...beads.placeOf(beads.indexOf(task.id), view), seconds], 4 * task.place);
  }
  aim(now, asIs);
  if (leanAside(asIs)) isMoving = true;
  starsOf();
  relate(second, isNew);
  const dim = view.chosen || view.link ? 0.86 : view.lit ? 0.5 : 0;
  view.dim = toward(view.dim, dim, asIs, 160);
  view.chained = toward(view.chained, view.lit ? 1 : 0, asIs, 190);
  if (view.dim !== dim) isMoving = true;
  if (!view.lit && view.dim === 0 && view.chain.length) { view.chain = []; beads.light(); orbits.light(); }
  orbits.sync(view);
  const { flights } = view;
  flights.advance(at, isStill ? 0 : view.speed, view.seek, look.playing ? start() : undefined);
  if (flights.busy) flights.locate(view);
  flights.setOut((from, to) => { const [a, b] = [from, to].map((zone) => (zone < 0 ? film.zones.length : zone)); if (a !== b) view.web.warm(a, b); });
  air.gather(view, now, !isStill && !painter.gpu);
  view.past = (isPast() ? state.periods.filter((one) => one.end <= state.range.from) : state.periods).reduce((n, one) => n + (one.tasks ?? 0), 0);
  begun ||= now;
  paint(skyOf({ flights: isStill ? null : flights, lines: air.lines, spots: air.spots, dots: stage.querySelector("canvas.sky").width / plan.width, shown: isStill ? 1 : Math.min(1, (now - begun) / 900), isSoft: thrift.level >= THRIFT.softGas }));
  if (now - begun < 900 && !isStill) isMoving = true;
  const time = { film, at, from: start(), to: Math.max(start() + 1000, end()), live: look.live, playing: look.playing, speed: speed(), moves: !isStill, zones: spots.filter((spot) => spot?.id && !spot.isModule).sort((a, b) => a.disc.y - b.disc.y).map((spot) => spot.id), zone: view.zone ? hereZone() : undefined, lit: view.near?.ref ?? view.chosen ?? undefined, choice: view.lit, stops: tour?.stops, passed: tour?.passed };
  const isWakeMoving = part("the band", () => band.show(time, now, passed));
  if (feed.active) {
    if (feed.follow(stage.querySelector(".beside"), time, view.seek, passed)) wake();
  } else if (isPast() || hereZone() !== state.zone) {
    feed.settle(at, { ...slice(), zone: hereZone() }, state.seq);
  }
  if (look.playing && Math.floor(at / 1000) !== lastSecond && now - clockAt > TELL) { clockAt = now; showTime(at); }
  // what is said changes at most some nine times a second; where it stands goes with the picture
  if ((wordsDue || way || (view.cam.k > 1.02 && now - toldAt > 1000)) && (now - toldAt > TELL || !passed)) tell(at, now);
  else names.follow(view);
  if (isStill) restless = 0;
  else if (isMoving) restless = Math.max(restless, now + 60);
  if (way || flights.busy || now < restless || wordsDue || isWakeMoving || view.glow.isOld || webDue || isAlive()) wake();
}
/** Where the graphics card doesn't take the shaders the picture is drawn with the plain means of a canvas; one that has begun with the card needs a new one for that. */
function paint(sky) {
  try { painter.paint(sky); } catch (error) {
    if (!painter.gpu) throw error;
    console.error("sky: drawn without the graphics card", painter.card, error);
    const old = stage.querySelector("canvas.sky"), next = old.cloneNode();
    old.replaceWith(next);
    lay(next, flat);
    painter.paint(sky);
  }
}
/** Lists beside the picture show whole rows only, so they are measured once they stand. */
function put(part, content) {
  const node = stage.querySelector("." + part);
  render(node, content);
  words.fit(node);
}
let lastSecond, clockAt = 0;
function showTime(at) {
  lastSecond = Math.floor(at / 1000);
  const output = stage.querySelector("output");
  render(output, [h("b", null, clock(at, true)), h("span", null, look.waits ? t("Loading {clock}", { clock: "" }).trim() : look.live && !isPast() ? t("now") : at >= end() ? t("the end") : day(at))]);
}
/** Where the words of the page stand in the picture, asked again only when the head says something else: all of them as blocks, and how far those in the upper left corner reach to the right and down. */
function wordsHere() {
  const head = stage.querySelector(".head"), said = [view.plan.width, view.plan.height, head.textContent].join();
  if (said === headOf) return;
  headOf = said;
  const own = stage.querySelector(".picture").getBoundingClientRect(), lines = linesHere(own);
  Object.assign(view, { blocks: blocksHere(own), title: [Math.max(-1e3, ...lines.map(([x, , w]) => x + w)), Math.max(-1e3, ...lines.map(([, y, , h]) => y + h))] });
}
/** Everything that is said about the moment AT. */
function tell(at, now) {
  wordsDue = false;
  toldAt = now;
  render(stage.querySelector(".head"), words.head());
  if (view.plan && (view.cam?.k > 1.01 || !headOf)) wordsHere(); // from far nothing comes near to them
  if (view.plan && view.cam) names.draw(view, at); // in another scope the old plan stands until the first picture has a camera of its own
  stage.classList.toggle("ready", Boolean(view.plan) && !(isBrief && now - asked < PATIENCE));
  if (!look.playing) showTime(at);
  if (!feed.active) put("beside", words.beside());
  put("still-open", view.zone ? words.open() : null);
  const { dataset } = stage.querySelector("canvas.sky"), tip = view.near && !view.near.isQuiet ? tipOf(view, at) : undefined;
  if (tip) dataset.tip = tip; else delete dataset.tip;
  explainAgain();
  speak(at);
  dataset.sign = signsOf(view, isAlive());
}

/** What the keys have come to is read aloud, so that one finds a task and opens it without seeing the picture. */
function speak(at) {
  const node = stage.querySelector(".spoken"), said = view.near?.isKey ? spokenOf(view, at) : "";
  if (node.textContent !== said) node.textContent = said;
}
/** How far the eye leans aside: a little towards the hand, and slowly to and fro as long as something goes on, so that one feels how deep the sky is. Says whether it still moves. */
const LEANS = { hand: 46, sway: 15 };
function leanAside(passed) {
  const { hand: [x, y], flow, breath } = view, [a, b] = canMove() ? [2 * LEANS.hand * x + LEANS.sway * breath * Math.sin(0.11 * flow), 1.4 * LEANS.hand * y + LEANS.sway * breath * Math.cos(0.083 * flow)] : [0, 0], share = passed ? 1 - Math.exp(-passed / 420) : canMove() ? 0 : 1, [p, q] = view.aside;
  view.aside = Math.hypot(a - p, b - q) < 0.3 ? [a, b] : [p + (a - p) * share, q + (b - q) * share];
  return Math.hypot(a - view.aside[0], b - view.aside[1]) > 0.3;
}
/** Points at something by its name, as in an address: session/NAME, task/ID, zone/ID. */
function point(ref, isQuiet = false, isKey = false) {
  if (ref === view.near?.ref) return;
  const at = ref?.indexOf("/"), kind = ref?.slice(0, at), id = ref?.slice(at + 1);
  view.near = ref ? { ref, kind, id, isQuiet, isKey } : null;
  view.nearPlace = kind === "zone" ? spotOf(id)?.place : kind ? view.film.tasks.get(taskOf(ref))?.zone : undefined;
  wordsDue = true;
  if (canMove()) wake(); else draw();
}
/** What stands at this point of the screen: a session, a task, or a zone. */
function whatAt(px, py) {
  const { beads, orbits, eye } = view, planet = orbits.at(px, py, view);
  if (planet) return "session/" + planet.name;
  const star = beads.at(px, py, view, (place) => view.shown(place) > 0.3);
  if (star && beads.tasks[star.index].id) return "task/" + beads.tasks[star.index].id;
  const isOn = (one) => {
    const [mx, my, reach, lean] = one.hasParts ? [one.disc.x, one.disc.y, one.disc.reach + 8, [1, 0, FLAT, 0]] : [one.x, one.y, one.edge + 16, one.lean], [x, y] = under(eye, px, py, one.z), dx = x - mx, dy = y - my, far = Math.hypot(dx, dy) || 1;
    return far < reach * edgeAt(lean, dx / far, dy / far);
  }, own = spotOf(view.zone), spot = view.star ? undefined : partsOf(own?.id).find(isOn) ?? (own && isOn(own) ? own : undefined);
  return spot && "zone/" + spot.id;
}
function pointed(event) {
  if (!view.moment || !view.plan || !view.eye) return;
  const box = event.currentTarget.getBoundingClientRect();
  if (event.type === "pointermove" && event.pointerType === "mouse") { view.hand = [(event.clientX - box.left) / box.width - 0.5, (event.clientY - box.top) / box.height - 0.5]; if (canMove()) wake(); }
  const found = event.type === "pointerleave" ? undefined : whatAt(event.clientX - box.left, event.clientY - box.top);
  event.currentTarget.style.cursor = found && !(view.star && found.startsWith("zone/")) ? "pointer" : "";
  point(found);
  return found;
}
/** Goes to what is named by REF; whoever is there already opens its page. */
export function go(ref) {
  if (ref.startsWith("zone/")) {
    const id = ref.slice(5);
    release();
    // a page that is cut to one zone holds nothing of the others
    return state.zone && !(id && isUnder(id, state.zone)) ? choose({ zone: undefined }, { keep: { zoom: id || undefined, near: undefined } }) : step({ zoom: id || undefined, near: undefined });
  }
  if (ref === view.chosen || (ref.startsWith("task/") && ref === "task/" + view.star)) return open(ref);
  release();
  step({ near: ref });
}
/** The task whose chain the address names, by its id or as T12: it stands lit among all the others, without the camera going there. */
function chainHere() {
  const { chain } = route().params, { tasks } = view.film;
  return chain ? tasks.get(chain) ?? tasks.values().find(({ n }) => "T" + n === chain) : undefined;
}
/** Where one comes to when one leaves the zone ID: the one in which it lies, or the whole. */
const outOf = (id) => { const parent = parentOf(id); return parent === wholeZone() ? undefined : parent; };
/** One step back: from the star to where one came from, from the zone to the one in which it lies, or to the whole. */
export function back() {
  release();
  const opened = route().params.open;
  if (opened) {
    refine({ open: undefined });
    queueMicrotask(() => {
      const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(opened) : opened;
      const target = stage?.querySelector(`.star-name[href*="${escaped}"], .star-name[data-ref="${escaped}"]`) ?? stage?.querySelector("canvas.sky");
      target?.focus?.({ preventScroll: true });
    });
    return;
  }
  if (nearStar()) return step({ near: undefined });
  if (view.link) return step({ chain: undefined });
  if (nearZone() !== wholeZone()) step({ zoom: outOf(nearZone()) });
}
function clicked(event) {
  const found = pointed(event);
  if (found && (!found.startsWith("zone/") || (!view.chosen && found.slice(5) !== view.zone))) return go(found);
  if (route().params.open || view.star || view.chosen || view.link || view.zone || view.own) back();
}
/** The arrow keys go to the next star that lies there, Enter goes near and then opens, plus and minus come nearer and go back. */
function keyed(event) {
  const way_ = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[event.key], { beads, scene } = view, zoom = { "+": 1.5, "=": 1.5, "-": 1 / 1.5 }[event.key];
  if (event.key === "Enter" && (view.near ?? view.chosen)) { event.preventDefault(); return go(view.near?.ref ?? view.chosen); }
  if (zoom && !event.metaKey && !event.ctrlKey) { const { cam } = view; event.preventDefault(); return moved({ ...(view.own ?? cam), k: Math.min(nearEnough(view.plan.grain, seatOf()), Math.max(1, (view.own ?? cam).k * zoom)) }, true); }
  const known = taskOf(view.near?.ref) ?? view.star, isIn = (body) => !view.inside || view.inside.has(body.place), pick = (id) => {
    if (!id) return;
    if (view.star) refine({ near: "task/" + id });
    view.near = null;
    point("task/" + id, false, true);
  };
  if (["PageDown", "PageUp", "Home", "End"].includes(event.key)) {
    event.preventDefault();
    const rank = ({ state }) => PRESSING.indexOf(view.film.taskStates[state]), all = [...scene.bodies.values()].filter(isIn).sort((a, b) => rank(a) - rank(b) || a.since - b.since || (a.task.id < b.task.id ? -1 : 1)).map(({ task }) => task.id), at = all.indexOf(known);
    return pick({ PageDown: all[at + 1], PageUp: all[at < 0 ? 0 : at - 1], Home: all[0], End: all.at(-1) }[event.key]);
  }
  if (!way_) return;
  event.preventDefault();
  const seat = seatOf(), from = known && beads.indexOf(known) >= 0 ? view.toScreen(...beads.placeOf(beads.indexOf(known), view)) : [seat.x, seat.y];
  let best, least = Infinity;
  for (let i = 0; i < beads.count; i++) {
    const { id } = beads.tasks[i];
    if (id === known || !scene.bodies.has(id) || (view.inside && !view.inside.has(beads.placeIn(i)))) continue;
    const [x, y, large] = view.toScreen(...beads.placeOf(i, view)), dx = x - from[0], dy = y - from[1], along = !large ? -1 : dx * way_[0] + dy * way_[1], across = Math.abs(dx * way_[1]) + Math.abs(dy * way_[0]);
    if (along > 0 && along + 2.2 * across < least) [best, least] = [id, along + 2.2 * across];
  }
  pick(best);
}
const PRESSING = ["held", "doing", "verify", "landing", "ready", "waiting", "done"];
// what lies over the picture hears Escape first; whether something does has to be asked before it is closed
addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !stage?.isConnected || route().params.open || !(view.own || view.chosen || view.link || (view.zone && view.zone !== wholeZone())) || event.target.matches?.("input, select, textarea") || document.querySelector("dialog[open], [popover]:popover-open")) return;
  event.stopImmediatePropagation();
  back();
}, true);
/** Whether what is named by REF has a place in the sky. */
function isInSky(ref) {
  const at = ref?.indexOf("/"), kind = ref?.slice(0, at), id = ref?.slice(at + 1), { film, orbits } = view;
  return kind === "task" ? film.tasks.has(id) : kind === "session" ? Boolean(orbits.of(id)) : kind === "zone" ? Boolean(spotOf(id)) : kind === "message" && Boolean(film.partners(Number(id)).from ?? film.partners(Number(id)).to.length);
}
/** What a row beside the picture speaks of, the nearest first: what it leads to, then the work and the people in it, and its zone. */
function toldIn(row) {
  const link = new URLSearchParams((row.hash ?? row.querySelector("a")?.hash)?.split("?")[1]), is = (one) => String(one.id ?? one.seq) === String(row.key), list = row.parentElement.closest("section, div.beside")?.classList;
  const one = link.has("item") ? openNotices().find(is) : link.get("open")?.startsWith("message/") ? [...state.messages, ...(feed.said ?? [])].find(is) : [...state.events, ...(feed.news ?? [])].find((e) => String(e.seq) === String(row.key));
  return [link.get("open"), one?.ref, ...(one?.about ?? []), one?.task && "task/" + one.task, ...[one?.from, one?.by].map((name) => name && "session/" + name), one?.zone && "zone/" + one.zone];
}
/** What the lists beside the picture tell shows itself in it while one points there. */
const hinted = ({ type, target, relatedTarget }) => {
  const at = type === "focusout" ? relatedTarget : target, row = at?.closest?.(".beside .row, .needs li, .star-name, .still-open a");
  if (row) point(toldIn(row).find(isInSky), true);
  else if (view.near?.isQuiet && !at?.closest?.(".wake")) point(undefined, true);
};

/** Gives the canvas SKY its painter, made by MAKE, and its hands. */
function lay(sky, make) {
  const begin = () => { painter = make(sky); view.beads.all(); view.orbits.renew(); };
  begin();
  sky.addEventListener("webglcontextlost", (event) => { event.preventDefault(); painter = null; });
  sky.addEventListener("webglcontextrestored", () => { begin(); draw(); });
  Object.assign(sky, { onpointermove: pointed, onpointerleave: pointed, onclick: clicked, onkeydown: keyed, onblur: () => point() });
}
/** What the picture says to whoever doesn't see it. It is mounted once, so this follows the language by itself. */
function told() {
  if (!stage || stage.told === language()) return;
  stage.told = language();
  stage.querySelector("canvas.sky").setAttribute("aria-label", t("The swarm as a sky: zones are clusters, tasks are stars, sessions are the planets around them"));
  stage.querySelector("#sky-keys").textContent = t("Arrow keys go to the next star, Page Down to the next most pressing task, Enter comes near and then opens it, Escape goes back");
}
function mount(node) {
  stage = node.closest(".stage");
  render(node, [h("canvas", { class: "sky", role: "application", tabindex: "0", "aria-describedby": "sky-keys" }), h("div", { class: "names" }), h("p", { class: "aloud", id: "sky-keys" }), h("p", { class: "aloud spoken", role: "status" })]);
  told();
  band = new Wake(stage.querySelector(".strip"), { seek: sought, point: (ref) => point(ref, true), go });
  names = new Names(node.querySelector(".names"), go);
  const sky = node.querySelector("canvas.sky");
  lay(sky, (canvas) => light(canvas) ?? flat(canvas));
  grip(node, { camera: () => view.own ?? view.cam, size: sizeOf, isOwn: () => Boolean(view.own), move: moved, limits: () => [1, nearEnough(view.plan.grain, seatOf())] });
  const anew = () => { view.seat = null; headOf = ""; placesDue = wordsDue = true; draw(); };
  new ResizeObserver(anew).observe(node);
  // while another page is open the stage waits outside the document, which says nothing about where it stands on this one
  new IntersectionObserver((entries) => { if (node.isConnected) isSeen = entries.at(-1).isIntersecting; if (isSeen) wake(); }).observe(node);
  document.fonts?.ready.then(anew);
  for (const type of ["pointerover", "pointerleave", "focusin", "focusout"]) stage.addEventListener(type, hinted);
  queueMicrotask(() => draw());
}
addEventListener("theme", () => { view.colors = null; draw(); });
addEventListener("motion", () => { air.clear(); draw(); wake(); });
document.addEventListener("visibilitychange", () => { if (document.hidden) look.suspend(); else wake(); });

/**
 * The picture of the swarm with its time below: the present as it happens, or any moment before, standing or playing. PARTS are what is laid into
 * it, {head, beside, open, fit, rateNews, weigh}; the picture asks for them when there is something new to say, without the rest of the page being drawn.
 */
export function theStage(parts) {
  words = parts;
  queueMicrotask(visit);
  feed ??= new Feed({ ...parts, wake, heard: () => { wordsDue = true; draw(); } });
  fetchFilm();
  queueMicrotask(() => { if (stage?.isConnected) { told(); view.seat = null; placesDue = wordsDue = true; catchUp(); draw(); } });
  return h("section", { class: ["stage", nearZone() && "near", look.playing && "playing", !state.zones.size && !isPast() && "bare"].filter(Boolean).join(" "), key: "stage", stays: true, "aria-label": t("The swarm over time") },
    h("div", { key: "head", memo: true, class: "head" }),
    h("div", { key: "open", memo: true, class: "still-open" }),
    h("div", { key: "beside", memo: true, class: "beside" }),
    h("div", { key: "strip", memo: true, class: "strip" }),
    h("div", { key: "time", class: "time" },
      h("button", { type: "button", class: "start-stop", "aria-label": t(reel.failed ? "Retry replay" : look.playing ? "Pause" : "Play"),
        disabled: isBrief && !reel.failed, onclick: play }, icon(look.playing ? "pause" : "play")),
      h("output", { memo: true }),
      tour ? tourLine() : null,
      feed.active && !isClosed() ? h("button", { key: "now", type: "button", class: "button", onclick: () => sought(Infinity) }, t("Back to now")) : null,
      tour ? null : h("div", { class: "ways", key: "ways" },
        select("Speed", SPEEDS, look.speed, (value) => { look.choose(value, start(), end(), isPast()); changed(); }),
        tabs("Length", SPANS, span, (value) => {
          span = value;
          if (!look.live && look.at < start()) sought(start());
          look.choose(look.speed, start(), end(), isPast());
          changed();
        }), portrait(framed), legend(".stage"))),
    h("i", { key: "seat", class: "seat" }),
    reel.film ? null : h("div", { key: "coming", class: "coming later", role: "status" }, reel.failed ? [h("p", null, t("The record of this time did not come.")), h("button", { type: "button", class: "button", onclick: play }, t("Try again"))] : h("p", null, t("Loading."))),
    h("div", { key: "picture", memo: true, class: "picture", drawn: mount }));
}
/** Beside the clock while the hours away are played: which hours, and at each halt what waits there and the way on. */
function tourLine() {
  const { stops, passed, next, isHalted } = tour, left = stops.length - passed;
  return h("div", { key: "tour", class: "tour" }, isHalted
    ? [h("small", { key: "which" }, t("Waits for you, {n} of {all}", { n: passed + 1, all: stops.length })), h("a", { key: "what", href: `${location.search}#/notices?tab=wait&item=${next.id}` }, next.title), h("button", { key: "on", type: "button", class: "button main", onclick: play }, t("Go on"))]
    : [h("span", { key: "hours" }, t("While you were away, from {from} to {to}", { from: when(tour.from, tour.to), to: clock(tour.to) })), left ? h("small", { key: "left" }, t("{things} still wait for you", { things: some(left, "thing") })) : null],
  h("button", { key: "out", type: "button", class: "button quiet-one", onclick: leave }, t("Leave the replay")));
}
/** The way out of what one has come near to. */
export function wayOut() {
  const isNear = Boolean(view.star || view.chosen || view.link || (view.zone && view.zone !== wholeZone()));
  if (!isNear && !state.zone) return null;
  const zone = !isNear ? undefined : view.star || view.chosen || view.link ? nearZone() : outOf(view.zone);
  return h("button", { key: "back", type: "button", class: view.link && !view.zone ? "button back high" : "button back", onclick: isNear ? back : () => go("zone/") }, icon("back"), zone ? t("Back to {zone}", { zone: zoneName(zone) }) : t("Back to the whole"));
}
