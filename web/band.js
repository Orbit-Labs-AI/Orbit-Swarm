import { across } from "./course.js";
import { h, render } from "./dom.js";
import { COLORS, LANES } from "./loom.js";
import { taskName, zoneName } from "./parts.js";
import { learn, t } from "./say.js";
import { galaxy, hoursOf, lifeOf, shelve } from "./shelf.js";
import { isUnder } from "./store.js";
import { tellAt } from "./tip.js";
import { signsBetween } from "./wake-signs.js";
import { clock, day, listing, some, when } from "./words.js";

learn({ Time: "时间", "{n} at work": "{n}个工作中" });
const SIDE = 8, FOOT = 22;
/** So many seconds the band shows at least: in a young board the hand comes from the left, and the room beside it is still to be filled. */
const LEAST = 600;
/** So many ms after a finger has touched a thread the slider below it doesn't take that for a wish for another time. */
const HUSH = 500;

const LANE = 15;
/** Which lane each session of the zone in SLOT has between the seconds A and B, counted from the middle, and how far apart they lie in HEIGHT. */
function lanesOf({ yarn, view }, slot, a, b, height) {
  const lanes = [...new Set([...yarn.streams.threads.values()].filter((one) => one.slot === slot && one.from <= b && one.until >= a).flatMap((one) => one.pieces.map((piece) => piece.lane)))].filter((lane) => lane < LANES).sort((x, y) => x - y);
  lanes.forEach((lane, i) => { view.laneAt[lane] = i - (lanes.length - 1) / 2; });
  return Math.min(LANE, height / Math.max(1, lanes.length));
}

/** The bundles of ZONES from top to bottom, those of the leads among them when nobody stands in a ZONE: the richest in the middle, and a zone together with all that lie in it. */
function ordered({ film, streams }, zones, zone, a, b) {
  const slotOf = (id) => film.zones.indexOf(id) + 1, most = (slot) => (slot ? streams.most(slot, a, b) : 1);
  const outer = (id) => { const parent = film.parent(id); return parent && parent !== zone && zones.includes(parent) ? outer(parent) : id; };
  const groups = [...Map.groupBy(zones.filter((id) => slotOf(id)), outer).values()].map((ids) => ids.map(slotOf));
  if (!zone) groups.unshift([0]);
  return galaxy(groups, (slots) => slots.reduce((n, slot) => n + most(slot), 0)).flat().map((slot) => ({ slot, most: most(slot) }));
}
/**
 * The whole record in a strip: time runs evenly from its beginning to its end, a hand stands at the moment that is shown, and what lies ahead of it is dim. From far each
 * zone is a bundle; whoever is in a zone sees only that one, with a lane for everybody who worked there, or, if others lie in it, its bundle and theirs.
 */
export const band = {
  parts: (wake) => [
    h("div", { class: "hours", "aria-hidden": "true" }),
    h("div", { class: "life", "aria-hidden": "true" }),
    h("div", { class: "stops", "aria-hidden": "true" }),
    h("i", { class: "hand" }),
    h("input", { type: "range", min: 0, max: 2000, "aria-label": t("Time"), oninput: (event) => { if (performance.now() - wake.pressed < HUSH) return wake.again(); const { from } = wake.input; wake.seek(from + (Number(event.target.value) / 2000) * (wake.until - from)); },
      onpointerover: (event) => pointed(wake, event), onpointermove: (event) => scrub(wake, event), onpointerleave: (event) => { if (event.pointerType !== "touch") pointed(wake); }, // what a finger has touched stays lit
      onpointerdown: event => {
        if (event.button !== 0) return;
        const before = wake.told, ref = pointed(wake, event), isNew = event.pointerType === "touch" && before !== ref;
        wake.told = isNew ? ref : undefined;
        if (!ref?.startsWith("session/") && !ref?.startsWith("task/")) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        wake.press = { x: event.clientX, ref };
        wake.pressed = performance.now();
      },
      onpointerup: (event) => { // the first touch says who that is and lights his star, the next one goes there
        if (wake.told && !wake.press?.moved) tellAt(event.currentTarget, event);
        else if (wake.press && !wake.press.moved) wake.go(wake.press.ref);
        wake.press = null;
      },
      onpointercancel: () => { wake.press = null; },
      onkeydown: event => { if (event.key === "Enter" && wake.input.choice) wake.go(wake.input.choice.ref); } }),
  ],
  show(wake, { film, at, from, to, zones: all, zone, lit = "", playing, speed = 60, stops = [], passed = 0 }, now) {
    const zones = zone ? all.filter((id) => isUnder(id, zone)) : all;
    const { view, size, loom, yarn, sparks } = wake, width = size.width - 2 * SIDE, a = film.second(from), end = film.second(to), b = Math.max(a + LEAST, end), rate = width / (b - a), second = film.second(at);
    wake.until = film.time(b);
    const key = [zones, lit, from, Math.floor((end * rate) / 0.7), size.width, size.height].join();
    const x = SIDE + Math.max(0, Math.min(1, (second - a) / (b - a))) * width, shown = `${key} ${x.toFixed(1)} ${yarn.version} ${Math.floor(now / 3000)}`;
    const halts = [key, passed, stops.length].join();
    if (halts !== wake.halts) {
      wake.halts = halts;
      render(wake.node.querySelector(".stops"), stops.map((one, i) => h("i", { key: one.id, class: i < passed ? "passed" : null, style: `left: ${(SIDE + ((one.at - from) / (wake.until - from)) * width).toFixed(1)}px` })));
    }
    if (shown === wake.shown && wake.key) return false;
    wake.shown = shown;
    if (key !== wake.key) {
      wake.key = key;
      const bundles = ordered(yarn, zones, zone, a, b), slots = bundles.map(({ slot }) => slot), rows = shelve(bundles.map(({ most }) => most), size.height - FOOT - 12), one = lit.split("/"), only = one[0] === "zone" ? one[1] : undefined;
      const pitch = zone && slots.length === 1 ? lanesOf(wake, slots[0], a, b, size.height - FOOT - 12) : 0;
      Object.assign(view, { isNear: pitch > 0, now: b, end, rate, reed: SIDE + width, each: Math.max(1, Math.ceil(yarn.weft.length / width / 0.35)) },
        pitch ? { thick: Math.min(1.7, 0.5 + pitch / 10), faint: 1.6, solid: 0 } : { thick: Math.min(1.2, Math.max(0.24, rows[0].pitch * 0.6)), faint: 1.2, solid: Math.max(0.16, 0.95 - 0.4 * rows[0].pitch) });
      view.slots = Array.from({ length: film.zones.length + 1 }, () => ({ y: 0, pitch: 0, alpha: 0 }));
      slots.forEach((slot, i) => { view.slots[slot] = { y: 4 + rows[i].y, pitch: pitch || (slot ? rows[i].pitch : 0.05), room: rows[i].room, alpha: !only || isUnder(film.zones[slot - 1], only) ? 1 : 0.22 }; });
      swell(wake, slots, a, b, width);
      stages(wake, pitch ? slots[0] : undefined, a);
      loom.weave(view);
      hours(wake, from, wake.until, width, pitch ? slots[0] : undefined);
    }
    const base = size.height - FOOT;
    sparks.begin();
    const there = yarn.streams.there(second), share = Math.min(1, 24 / Math.max(1, there.length)); // many together shine no brighter than a few
    for (const { thread, piece, place } of there) {
      const own = view.slots[thread.slot];
      if (!own?.alpha || piece.state !== "working") continue;
      const y = across(view, thread.slot, place, piece.lane), color = thread.slot ? "ai" : "gold";
      sparks.glow(x, y, 7, color, 0.42 * share * own.alpha);
      sparks.disc(x, y, Math.max(1.1, Math.min(2.2, own.pitch * 0.45)), color, own.alpha);
    }
    lives(wake, second, playing ? speed * 0.6 : 20);
    life(wake, film, second, a, width / (b - a));
    wake.node.querySelector(".hand").style.translate = `${x.toFixed(2)}px`;
    loom.show(view, sparks.dots, x / size.width);
    const input = wake.node.querySelector("input"), value = String(Math.round((2000 * (second - a)) / (b - a)));
    if (input.value !== value && (!playing || now - (wake.valued ?? 0) > 110)) { wake.valued = now; input.value = value; input.setAttribute("aria-valuetext", when(at, to)); }
    return false;
  },
};
/** The life of what one has chosen lies on the scale of time, so that one finds in a record of days also what took a moment, or what nobody has begun yet. */
function life({ node, input: { choice } }, film, second, a, rate) {
  const [kind, id] = choice ? [choice.ref.startsWith("session/") ? "session" : "task", choice.ref.startsWith("session/") ? choice.ref.slice(8) : choice.task] : [], one = kind === "session" ? film.sessions.get(id) : film.tasks.get(id) ?? film.modules.get(id);
  const pieces = one ? lifeOf(one.track, kind === "session" ? film.sessionStates : film.taskStates, second, kind === "task").filter(({ from, to = from }) => to >= a) : [], x = (at) => SIDE + Math.max(0, at - a) * rate;
  render(node.querySelector(".life"), pieces.map(({ phase, from, to = from }, i) => h("i", { key: i, class: phase, "data-sign": "mark/life", style: `left: ${x(from).toFixed(1)}px; width: ${phase === "done" ? 9 : Math.max(3, x(to) - x(from)).toFixed(1)}px` })));
}
const STAGES = { verify: 4, landing: 5 };
/** While a task is in the test or on its way into the main line, the thread of whoever made it says so by its color. */
function stages({ loom, yarn }, slot, a) {
  const { film, streams } = yarn, rows = [];
  if (slot !== undefined) for (const { id: task, track, crew } of film.tasks.values()) {
    for (let i = 0; i < track.length; i += 2) {
      const kind = STAGES[film.taskStates[track[i + 1]]], thread = kind && streams.threads.get(yarn.workerOf(task, track[i])?.name);
      if (!thread || thread.slot !== slot || !crew.some((one) => one.session === thread.session)) continue;
      const until = Math.min(track[i + 2] ?? 1e9, thread.until === Infinity ? 1e9 : thread.until), from = Math.max(track[i], thread.from);
      if (until > Math.max(a, from)) rows.push(from, until, 0, 0, slot, kind, thread.n, 0, streams.laneOf(thread.session.name, from) ?? 0);
    }
  }
  loom.put("stages", new Float32Array(rows));
}
/** Who came or went within the last SPAN seconds of the record: a spark where his thread begins, a flash with a thin shell where it ends. */
function lives({ view, yarn, sparks }, second, span) {
  const found = [];
  for (const thread of yarn.streams.threads.values()) {
    const isBorn = thread.from > second - span && thread.from <= second, isGone = thread.until > second - span && thread.until <= second, own = view.slots[thread.slot];
    if ((!isBorn && !isGone) || !own?.alpha || !thread.slot) continue;
    const at = isGone ? thread.until : thread.from, e = (second - at) / span, x = view.reed - view.rate * (view.now - at), y = across(view, thread.slot, yarn.streams.near(thread.session.name, at) ?? 0, thread.lane);
    found.push({ isGone, e, x, y, alpha: own.alpha });
  }
  const share = Math.min(1, 7 / Math.max(1, found.length));
  for (const { isGone, e, x, y, alpha } of found) {
    if (isGone) { sparks.glow(x, y, 9, "good", 0.9 * share * (1 - e) ** 2 * alpha); }
    else { sparks.glow(x, y, 8, "ai", share * Math.sin(Math.PI * Math.min(1, 0.15 + e)) * alpha); sparks.disc(x, y, 1.4, "ai", (0.4 + 0.6 * share) * (1 - e) * alpha); }
  }
}
/** The outline of each bundle, and at the foot a mark where something broke that belongs to no zone. */
function swell({ view, loom, yarn, size }, slots, a, b, width) {
  const many = Math.round(width / 2), step = (b - a) / many, rows = [], marks = [];
  for (const slot of slots.filter(Boolean)) {
    const raw = yarn.streams.widths(slot, a, b, many), n = raw.map((_, i) => (raw[Math.max(0, i - 1)] + 2 * raw[i] + raw[Math.min(many - 1, i + 1)]) / 4);
    for (let i = 1; i < many; i++) if (n[i - 1] || n[i]) rows.push(a + (i - 0.5) * step, a + (i + 0.5) * step, n[i - 1], n[i], slot);
  }
  loom.put("swell", new Float32Array(rows));
  for (const { second, zone } of yarn.film.troubles) if (zone < 0 && second > a) marks.push(view.reed - view.rate * (b - second), size.height - FOOT - 7, 2.2, 3, COLORS.indexOf("bad"), 0.9);
  loom.put("grains", new Float32Array(marks));
}
/** The time below, with a border like that of a star chart: one field for each stretch, dark and light in turn. */
function hours(wake, from, to, width, slot) {
  wake.canvas.dataset.sign = [...signsBetween(wake, wake.input.film.second(from), wake.view.end, slot)].join(" ");
  const every = [1, 2, 3, 6, 12, 24].find((h) => (h * 3_600_000 * width) / (to - from) > 9) ?? 24, field = (every * 3_600_000 * width) / (to - from), day0 = new Date(from).setHours(0, 0, 0, 0), first = ((day0 - from) * width) / (to - from);
  wake.node.style.setProperty("--field", `${field.toFixed(3)}px`);
  wake.node.style.setProperty("--first", `${(SIDE + first).toFixed(1)}px`);
  render(wake.node.querySelector(".hours"), hoursOf(from, to, width).map(({ at, x, isDay }) => h("span", { key: at, class: isDay ? "day" : null, style: `left: ${(SIDE + x).toFixed(1)}px` }, isDay ? day(at) : clock(at))));
}
function scrub(wake, event) {
  const { press, input } = wake;
  if (!press) return pointed(wake, event);
  if (!press.moved && Math.abs(event.clientX - press.x) < 4) return;
  press.moved = true;
  const x = event.clientX - wake.canvas.getBoundingClientRect().left;
  wake.seek(input.from + Math.max(0, Math.min(1, (x - SIDE) / (wake.size.width - 2 * SIDE))) * (wake.until - input.from));
}

/** Hit the same bent threads as the loom draws, not just the row of the zone. */
function pointed(wake, event) {
  const { input, view, yarn, size } = wake, box = wake.canvas.getBoundingClientRect(), node = event?.currentTarget;
  if (!event || !input) { if (wake.pointed) wake.point(undefined); wake.pointed = undefined; return; }
  const x = event.clientX - box.left, y = event.clientY - box.top, second = view.now - (view.reed - x) / view.rate, slot = view.slots.findIndex((s) => s.alpha && Math.abs(y - s.y) <= s.room / 2), zone = input.film.zones[slot - 1];
  const people = slot >= 0 && y < size.height - FOOT ? yarn.streams.there(second).filter(one => one.thread.slot === slot) : [];
  let best, least = 6;
  for (const { thread, piece, place } of people) {
    const distance = Math.abs(across(view, slot, place, piece.lane) - y);
    if (distance < least) { best = thread.session; least = distance; }
  }
  const ref = best ? "session/" + best.name : zone && y < size.height - FOOT ? "zone/" + zone : undefined;
  const busy = people.filter(one => one.piece.state === "working").length;
  node.dataset.tip = listing([when(input.film.time(second), input.to), zone && zoneName(zone), best?.task && taskName(best.task), best?.name, !best && busy && t("{n} at work", { n: busy })]);
  if (ref !== wake.pointed) { wake.pointed = ref; wake.point(ref); }
  return ref;
}
