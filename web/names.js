import { beyond, named, troubled } from "./beyond.js";
import { REST } from "./clusters.js";
import { h, render } from "./dom.js";
import { footOf } from "./galaxy.js";
import { family, MODELS } from "./icons.js";
import { CODE } from "./orbits.js";
import { hrefOf, taskName, workOf, zoneName } from "./parts.js";
import { limitsOf } from "./rounds.js";
import { tag } from "./plan.js";
import { step } from "./route.js";
import { wordsOf } from "./said.js";
import { learn, t } from "./say.js";
import { ZONES } from "./shade.js";
import { starSign } from "./signs.js";
import { edgeAt, eyeOf, isTold, seenBy, spanOf } from "./space.js";
import { state, taskAt } from "./store.js";
import { count, listing, ROLE, SESSION, some, span, TASK, when } from "./words.js";

learn({
  "{done} of {all}": "{done} / {all}", "{n} at work": "{n}个工作中", "still for {span}": "已停滞{span}", "{n} needing help": "{n}个需人工处理", "no tasks yet": "暂无任务",
  "waits for {n}": "等待{n}个前置任务", "context {share}": "上下文已用 {share}", "{what}: {facts}": "{what}：{facts}", "# request": "{n}个需求", "Lead": "主管",
  "Tasks that are done, of all in this zone": "该分区已完成任务数与总任务数", "Tasks that are done, of all in this zone and the zones in it": "已完成任务数与总任务数，含下级分区", "Everything begins here: the lead takes in what you want, and what is finished comes back": "主管在此接收需求并汇总最终结果",
  "Enter opens it": "按 Enter 打开", "Enter comes near": "按 Enter 靠近", "{n} on hold": "{n}个已暂停", "Parts": "子任务", "{met} of {of} conditions held": "满足{met} / {of}项条件", "{zone} and {n} more zones": "{zone}等{n}个分区",
  "There is room for {n} clusters here; choose a zone at the top to see it alone": "图上最多显示{n}个星团，可在顶部选择分区单独查看",
  "Show the whole chain": "显示整条依赖链", Needs: "依赖", Then: "后续", "and {n} more": "另有{n}项", "Click again to open it": "再次点击即可打开", "came back once": "退回过1次", "came back {n} times": "退回过{n}次",
});
const MINUTE = 60_000, STILL = 30 * MINUTE, FULL = 50; // percent of a context from which on it is worth a word
export const progress = (states, { taskStates }) => { const of = (...names) => names.reduce((n, name) => n + states[taskStates.indexOf(name)], 0); return { done: of("done"), busy: of("doing", "verify", "landing"), all: states.reduce((a, b) => a + b, 0) }; };
/** What somebody works on, in words. The record knows only his task, the present also his title. */
export const deedOf = (session) => { const own = state.sessions.get(session.name); return taskAt(session.task) || own ? workOf({ ...own, ...session }) : ROLE[session.role] ?? session.name; };
const lasted = (ms) => (ms >= MINUTE ? span(ms) : "");

/** The one thing that is most worth saying about a zone: who needs help there, for how long nothing has moved, or how far it is. Everything else is in the picture. */
function standing(zone, film, at) {
  const { done, all } = progress(zone.states, film), left = all - done, of = (...names) => zone.sessions.filter((s) => names.includes(s.state)).length, help = of("blocked", "lost"), working = of("working"), rest = at - zone.changed;
  if (help) return ["bad", t("{n} needing help", { n: help })];
  if (!all) return ["", working ? t("{n} at work", { n: working }) : t("no tasks yet")];
  return left && !working && rest > STILL ? ["warn", t("still for {span}", { span: span(rest) })] : ["", t("{done} of {all}", { done, all })];
}
/** How far a module is at the moment of SCENE: the states of its PARTS, and how many rounds it has behind it. */
function courseOf(module, parts, { film, second }) {
  const past = [...module.rounds].filter(([, one]) => one.second <= second).sort(([a], [b]) => a - b), done = parts.filter((body) => body.state === film.done).length, { most } = limitsOf(state.tasks.get(module.id) ?? {});
  const last = module.track.findLast((_, i) => i % 2 && module.track[i - 1] <= second), n = past.length + (film.taskStates[last] === "done" ? 0 : 1);
  return { past, done, all: parts.length, says: past.length ? listing([t("Round {n}", { n }), most > 1 && t("{n} rounds at most", { n: most })]) : t("{done} of {all}", { done, all: parts.length }) };
}
/** The stars of the moment by the modules to which they belong, each also with those around its own. */
function partsBy(scene) {
  const found = new Map();
  for (const body of scene.bodies.values()) for (let one = body.task.module; one; one = one.module) { if (!found.has(one.id)) found.set(one.id, []); found.get(one.id).push(body); }
  return found;
}
/** What one points at, in a sentence. */
export function tipOf(view, at) {
  const { near, orbits, scene, film, live } = view;
  if (near.ref === view.chosen || (view.star && near.ref === "task/" + view.star)) return t("Click again to open it");
  if (near.kind === "session") {
    const one = orbits.people.get(near.id), row = live ? state.sessions.get(near.id) : undefined, known = one?.session ?? film.sessions.get(near.id);
    if (!known) return undefined;
    return t("{what}: {facts}", { what: deedOf(known), facts: listing([known.role === "coord" ? ROLE.coord : "", MODELS[known.model]?.name, one ? SESSION[one.state] : SESSION.closed, one ? lasted(at - one.since) : "", row?.context >= FULL ? t("context {share}", { share: Math.round(row.context) + "%" }) : "", one ? row?.note : ""]) });
  }
  return near.kind === "task" && scene.bodies.has(near.id) ? t("{what}: {facts}", { what: taskName(near.id), facts: factsOf(view, near.id, at) }) : undefined;
}
function factsOf({ scene, film }, id, at) {
  const body = scene.bodies.get(id), name = film.taskStates[body.state], waits = name === "waiting" ? film.tasks.get(id).needs.filter((one) => scene.bodies.has(one) && scene.bodies.get(one).state !== film.done).length : 0;
  return listing([TASK[name], body.since >= 0 ? lasted(at - film.from - 1000 * body.since) : "", waits && t("waits for {n}", { n: waits })]);
}
/** The same aloud, for whoever has come to it with the keys: also who is at it, in which zone it lies, and what Enter does now. */
export function spokenOf(view, at) {
  const { near, scene, film, orbits, chosen } = view;
  if (near.kind !== "task" || !scene.bodies.has(near.id)) return tipOf(view, at) ?? "";
  const crew = orbits.around(near.id).filter(({ name, task }) => orbits.people.get(name)?.body.task === task).map(({ name, model }) => MODELS[model]?.name ?? name), zone = film.zones[film.tasks.get(near.id).zone];
  return [t("{what}: {facts}", { what: taskName(near.id), facts: listing([factsOf(view, near.id, at), ...crew, zone && zoneName(zone)]) }), t(near.ref === chosen ? "Enter opens it" : "Enter comes near")].join(" ");
}

const letters = document.createElement("canvas").getContext("2d"), widths = new Map(), LINE = 20, LONG = 176;
const MOST = 14; // names of stars at one time
const FIRST = ["held", "doing", "verify", "landing", "ready", "waiting"];
/** The room that a name takes in the small letters of the page: one line, or two or three of much the same length. */
function roomOf(text, most) {
  const page = getComputedStyle(document.documentElement), font = `${page.getPropertyValue("--small")} ${page.fontFamily}`;
  if (letters.wanted !== font || widths.size > 4000) { letters.font = letters.wanted = font; widths.clear(); }
  if (!widths.has(text)) widths.set(text, Math.ceil(letters.measureText(text).width) + 3);
  const wide = widths.get(text);
  if (wide <= most) return { w: wide, h: LINE };
  const word = Math.max(...text.split(/\s+/).map((one) => (/[\u3000-\u9fff]/.test(one) ? 0 : letters.measureText(one).width))), lines = Math.min(3, Math.max(2, Math.ceil((1.1 * wide) / most)));
  return { w: Math.ceil(Math.min(most, Math.max(wide / lines + 0.5 * Math.min(90, word) + 6, word + 4))), h: lines * LINE };
}

/**
 * What is written in the sky: the names of the zones, those of the stars as soon as one is near enough to give them room, and beside the star that one has gone to what
 * happens there. They stand beside the canvas, so that they stay sharp, can be reached by keyboard and lead somewhere. What they say changes now and then, where they stand with every picture.
 */
export class Names {
  #node; #go; #tags = []; #groups = []; #zones = []; #sides = new Map(); #blocks = []; #marks = [];
  constructor(node, go) {
    this.#node = node;
    this.#go = go;
    node.addEventListener("click", (event) => { // the first click on a name goes there, as one on its star does; a click on the words beside the star opens the page
      const ref = event.target.closest(".star-name")?.dataset.ref;
      if (!ref || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      go(ref);
    });
  }

  draw(view, at) {
    this.#blocks = view.blocks;
    const own = view.plan, { film, moment, spots, live, zone: inside, star } = view, byId = new Map(moment.zones.map((z) => [z.id, z.whole])), first = moment.leads.find((one) => one.state === "working") ?? moment.leads[0];
    // the zones in the one that one looks at, and, further back, those beside it and beside the ones in which it lies
    const way = [undefined];
    for (let one = inside && spots.find((s) => s?.id === inside); one; one = spots.find((s) => s?.id === one.parent)) way.push(one.id);
    const labelled = star ? [] : spots.filter((s) => s?.id && way.includes(s.parent) && !way.includes(s.id) && byId.has(s.id) && (live || byId.get(s.id).changed > 0 || byId.get(s.id).sessions.length)), sun = first && !inside && !star ? spots[film.zones.length] : undefined;
    // where the names of those zones will hang that one goes on seeing in full: nothing else is written there
    const eye = view.goal && eyeOf(view.goal, own);
    this.#zones = eye ? [...labelled.filter((spot) => !inside || view.inside?.has(spot.place)), ...(sun ? [sun] : [])].map((spot) => { const [x, y] = footOf(spot, eye); return [x - spot.name.w / 2, y + (spot.isLead ? 10 : 6), spot.name.w, spot.name.h]; }) : [];
    const fields = labelled.map((spot) => {
      const old = live && state.zones.get(spot.id)?.asOf, [tone, text] = old ? ["warn", t("As of {clock}", { clock: when(old) })] : standing(byId.get(spot.id), film, at), width = spot.isQuiet ? "max-content" : spot.name.w + "px";
      // where many lie side by side only the largest have room for a name; the others say theirs when one points at them, or when somebody there needs help
      if (spot.isQuiet && tone !== "bad" && view.near?.ref !== "zone/" + spot.id) return null;
      if (spot.id === REST) return h("div", { key: spot.id, class: "zone", style: "width: " + width, tip: t("There is room for {n} clusters here; choose a zone at the top to see it alone", { n: ZONES - 2 }) }, h("b", null, spot.title), h("small", null, text));
      return h("button", { key: spot.id, type: "button", class: "zone", style: "width: " + width, onclick: () => this.#go("zone/" + spot.id) }, h("b", null, spot.title),
        h("small", { class: tone, tip: tone ? null : t(spot.hasParts ? "Tasks that are done, of all in this zone and the zones in it" : "Tasks that are done, of all in this zone") }, text));
    });
    const wishes = live ? state.tasks.values().filter((one) => one.type === "request" && one.state !== "done" && one.state !== "dropped").toArray().length : 0;
    const marks = this.#beyond(view), modules = this.#modules(view, own);
    render(this.#node, [...fields, ...marks, sun ? h("a", { key: "lead", class: "zone lead", href: hrefOf("session/" + first.session.name), tip: t("Everything begins here: the lead takes in what you want, and what is finished comes back") },
      h("b", null, t("Lead")), wishes ? h("small", null, some(wishes, "request")) : null) : null, ...modules, ...this.#stars(view, own), star ? this.#card(view, at) : view.module ? this.#plan(view) : null]);
    this.follow(view);
  }

  /** Whoever needs help outside the picture has a mark at its border, which says in which zone, and leads there. */
  #beyond(view) {
    this.#marks = [];
    if (view.cam.k <= 1.01) return []; // from far everything is in the picture
    const { plan, film } = view, sight = view.sight(), head = this.#blocks.filter(([x, y]) => x < plan.free / 3 && y < plan.height / 3).reduce((low, [, y, , h]) => Math.max(low, y + h), 0);
    this.#frame = { left: 18, top: Math.max(sight.top, head) + 16, right: plan.free - 18, bottom: sight.bottom - 18 };
    this.#marks = beyond(troubled(view), this.#frame);
    for (const mark of this.#marks) {
      const places = new Set(mark.targets.map((one) => one.place)), id = film.zones[mark.targets[0].place], title = id ? zoneName(id) : t("Lead");
      Object.assign(mark, { id, key: "outside/" + (id ?? "lead"), label: places.size > 1 ? t("{zone} and {n} more zones", { zone: title, n: places.size - 1 }) : title });
    }
    return named(this.#marks, this.#frame, ({ label }) => Math.min(190, roomOf(label, Infinity).w) + 26).map(({ key, id, label, targets, isLeft, room }) => {
      const [first] = targets, helps = targets.filter((one) => !one.isHeld).length, held = targets.length - helps, facts = listing([helps && t("{n} needing help", { n: helps }), held && t("{n} on hold", { n: held })]);
      return h("button", { key, type: "button", class: isLeft ? "outside left" : "outside", "aria-label": label + " " + count(targets.length), tip: targets.length > 1 ? facts : t("{what}: {facts}", { what: first.star ? taskName(first.star) : first.ref.slice(8), facts }),
        onclick: () => this.#go(targets.length > 1 || !first.star ? "zone/" + (id ?? "") : first.ref) }, h("i"), room ? h("span", { style: `max-width: ${room - 26}px` }, label) : null, room ? h("b", null, count(targets.length)) : null);
    });
  }
  #frame;

  /** Whether the stars on which the camera comes to rest stand far enough apart for names. */
  #isRoomy({ star, zone, module, spots, plan, goal }) { return !star && ((zone && !spots.find((s) => s?.id === zone)?.hasParts) || Boolean(module) || plan.grain * goal.k > 46); }
  /** The modules have their names as soon as one can tell their stars apart, each beside its own: below them, or wherever nothing else stands. */
  #modules(view, own) {
    const { spots, goal, plan, scene, inside } = view, parts = partsBy(scene), eye = eyeOf(goal, plan);
    this.#groups = [];
    if (!this.#isRoomy(view)) return [];
    const boxOf = (spot) => { const [x, y, large] = seenBy(eye, spot.x, spot.y, spot.z), w = spot.edge * large * spanOf(spot.lean, 1, 0), h = spot.edge * large * spanOf(spot.lean, 0, 1); return [x - w, y - h, 2 * w, 2 * h]; };
    const seen = spots.filter((spot) => spot?.id && spot.edge && (!inside || inside.has(spot.place))), discs = new Map(seen.map((spot) => [spot, boxOf(spot)])), taken = [...this.#blocks, ...this.#zones, ...this.#marks.map((one) => one.box)];
    const hits = ([a, b, c, d], [x, y, w, h], gap) => a < x + w + gap && a + c > x - gap && b < y + h + gap && b + d > y - gap;
    for (const spot of seen.filter((one) => one.isModule && one.module.id !== view.module && parts.has(one.module.id)).sort((a, b) => b.edge - a.edge)) {
      const [x, y, wide, high] = discs.get(spot), title = taskName(spot.module.id), { w, h: lines } = roomOf(title, Math.min(LONG, 0.3 * own.width)), h = lines + LINE, mx = x + wide / 2, my = y + high / 2;
      const places = [[mx - w / 2, y + high + 8], [mx - w / 2, y - h - 8], [x + wide + 10, my - h / 2], [x - w - 10, my - h / 2]].map(([a, b]) => [a, b, w, h]);
      const free = places.find((box) => box[0] > 6 && box[1] > 6 && box[0] + w < Math.min(own.width, plan.free) - 6 && box[1] + h < own.height - 6 && !taken.some((one) => hits(box, one, 6)) && ![...discs].some(([other, disc]) => other !== spot && hits(box, disc, 0)));
      if (!free) continue;
      taken.push(free);
      this.#groups.push({ key: "module " + spot.place, spot, title, box: free, dx: free[0] - mx, dy: free[1] - my, says: courseOf(spot.module, parts.get(spot.module.id), scene.film === view.film ? { film: view.film, second: scene.second } : scene).says });
    }
    return this.#groups.map(({ key, spot, title, box, says }) => h("a", { key, class: "star-name module", "data-ref": "task/" + spot.module.id, href: hrefOf("task/" + spot.module.id), style: `width: ${box[2]}px` }, h("b", null, title), h("small", null, says)));
  }
  /** The names of the stars for the place where the camera comes to rest: what one points at, then what is open, then what was finished last or was most work, wherever there is room. */
  #stars(view, own) {
    const { goal, plan, scene, film, beads, near, star, inside } = view, eye = eyeOf(goal, plan), grow = goal.k / view.cam.k, linked = view.link && !star ? new Set([view.link, ...view.chain.flatMap(({ from, to }) => [from, to])]) : undefined, isRoomy = !linked && this.#isRoomy(view), pointed = near?.kind === "task" && near.id !== star ? near.id : undefined;
    this.#tags = [];
    if (!isRoomy && !pointed && !linked) return [];
    const blocks = [...this.#blocks, ...this.#zones, ...this.#marks.map((one) => one.box), ...this.#groups.map((one) => one.box)], words = view.module && this.#node.querySelector(".plan");
    if (words && view.seat.width >= 560) blocks.push([view.seat.x + 0.1 * view.seat.width, 0, own.width, own.height]); // the card about the module stands there
    const points = [];
    for (let i = 0; i < beads.count; i++) {
      const id = beads.tasks[i].id, body = scene.bodies.get(id);
      if (!body || (inside && !inside.has(beads.placeIn(i)))) continue;
      const [x, y, large] = seenBy(eye, ...beads.placeOf(i, view));
      if (!large) continue;
      const how = film.taskStates[body.state], isBusy = ["doing", "verify", "landing"].includes(how), r = beads.radiusOf(i, view) * (large / grow) * Math.min(1, 1 + 0.55 * (grow - 1)) * (isBusy ? 2.3 : 1.2);
      if (x < -r || y < -r || x > plan.width + r || y > plan.height + r) continue;
      points.push({ key: "task/" + id, id, index: i, isSure: id === pointed, how, x, y, r, isQuiet: how === "done" || how === "waiting", weight: id === pointed ? -1 : how === "done" ? FIRST.length + 1 - 0.5 * beads.rows.data[16 * i + 14] - 0.5 * Math.min(1, Math.max(0, body.since) / Math.max(1, scene.second)) : FIRST.indexOf(how) });
    }
    if (linked) for (const one of points) one.weight += one.id === view.link ? -20 : linked.has(one.id) ? -10 : 0; // of a chain that one looks at alone every task has its name, as far as there is room
    points.sort((a, b) => a.weight - b.weight);
    const most = Math.min(LONG, 0.3 * own.width), room = isRoomy ? Math.min(MOST, Math.floor((own.width * own.height) / 26_000)) : linked ? Math.min(14, linked.size) : 1; // the picture comes first: only names that touch no star, and not many of them
    for (const one of points.slice(0, 500)) { one.name = taskName(one.id); if (isRoomy || one.id === pointed || linked?.has(one.id)) Object.assign(one, roomOf(one.name, most)); }
    // while one looks at a chain the other stars step back, so that its names may lie over them
    this.#tags = tag(linked ? points.filter((one) => linked.has(one.id)) : points, { width: Math.min(own.width, plan.free), height: own.height, blocks, most: room, sides: this.#sides });
    return this.#tags.map(({ point: { key, how, name, w }, side }) => h("a", { key, "data-ref": key, class: `star-name ${how} ${["", "left", "middle", "middle", "", "", "left", "left"][side]}${key === "task/" + pointed ? " near" : ""}`, href: hrefOf(key), style: `width: ${w}px` }, h("span", null, name)));
  }

  /** What the module that one has gone to is made of: how its rounds ended, and which of its parts are still open. */
  #plan(view) {
    const { module: id, scene, film } = view, module = film.modules.get(id), parts = partsBy(scene).get(id) ?? [], { past, done, all, says } = courseOf(module, parts, { film, second: scene.second });
    const open = parts.filter((body) => body.state !== film.done).sort((a, b) => FIRST.indexOf(film.taskStates[a.state]) - FIRST.indexOf(film.taskStates[b.state]));
    return h("div", { key: "plan", class: "star-card plan" },
      h("a", { class: "name", href: hrefOf("task/" + id) }, taskName(id)),
      h("p", { class: "facts" }, h("b", null, says), past.length ? h("span", null, t("{done} of {all}", { done, all })) : null, h("span", { class: "soft" }, "T" + module.n)),
      past.length ? h("ul", null, past.slice(-4).map(([n, { met, of }]) => h("li", { key: n }, h("span", null, t("Round {n}", { n })), h("small", null, of ? t("{met} of {of} conditions held", { met, of }) : "")))) : null,
      open.length ? h("p", { class: "ties" }, h("small", null, t("Parts")), open.slice(0, 5).map(({ task, state: how }) => h("button", { key: task.id, type: "button", onclick: () => this.#go("task/" + task.id) }, starSign(film.taskStates[how]), h("span", null, taskName(task.id)))), open.length > 5 ? h("small", null, t("and {n} more", { n: open.length - 5 })) : null) : null);
  }

  /** What happens at the star that one has gone to: its name and state, who works there, what it needed and what comes after it, and what was said last. */
  #card(view, at) {
    const { star, scene, film, orbits, chain, live } = view, body = scene.bodies.get(star), row = taskAt(star);
    if (!body) return null;
    const how = film.taskStates[body.state], since = at - film.from - 1000 * body.since, crew = orbits.around(star).toReversed(), names = new Set(crew.map((one) => one.name));
    const ties = (title, ids) => (ids.length ? h("p", { class: "ties" }, h("small", null, t(title)), ids.slice(0, 3).map((id) => h("button", { key: id, type: "button", onclick: () => this.#go("task/" + id) }, starSign(film.taskStates[scene.bodies.get(id).state]), h("span", null, taskName(id)))), ids.length > 3 ? h("small", null, t("and {n} more", { n: ids.length - 3 })) : null) : null);
    const near = (key, other) => [...new Set(chain.filter((one) => one.away === 1 && one[key] === star && scene.bodies.has(one[other])).map((one) => one[other]))], said = live ? state.messages.find((m) => names.has(m.from) || m.to.some((one) => names.has(one.replace(/^@/, "")))) : undefined;
    return h("div", { key: "card", class: "star-card" },
      h("a", { class: "name", href: hrefOf("task/" + star) }, taskName(star)),
      h("p", { class: "facts" }, starSign(how), h("b", null, TASK[how]), body.since >= 0 && since > MINUTE ? h("span", null, span(since)) : null, h("span", { class: "soft" }, "T" + body.task.n), row?.tries ? h("span", { class: "warn" }, row.tries === 1 ? t("came back once") : t("came back {n} times", { n: row.tries })) : null),
      crew.length ? h("ul", null, crew.slice(0, 4).map((one) => {
        const now = orbits.people.get(one.name), known = film.sessions.get(one.name), own = live ? state.sessions.get(one.name) : undefined;
        return h("li", { key: one.name }, h("a", { href: hrefOf("session/" + one.name), class: view.chosen === "session/" + one.name ? "chosen" : null }, family(one.model) ?? h("i"), h("b", null, MODELS[one.model]?.name ?? one.name), h("span", null, (now && own?.note) || ROLE[known?.role] || ""), h("small", null, SESSION[now?.state ?? "closed"])));
      })) : null,
      ties("Needs", near("to", "from")), ties("Then", near("from", "to")),
      chain.length > 1 ? h("button", { key: "chain", type: "button", class: "whole-chain", onclick: () => step({ near: undefined, zoom: undefined, chain: star }) }, t("Show the whole chain")) : null,
      said ? h("a", { class: "last", href: hrefOf("message/" + said.id) }, h("small", null, said.from === "hub" ? t("The hub") : said.from), wordsOf(said)) : null);
  }

  #feet = new Map();
  /** Where the name of SPOT hangs, looked for again when the eye has moved or its galaxies have turned by a hair. */
  #footOf(spot, eye) {
    const known = this.#feet.get(spot.id), turn = (spot.inside ?? [spot]).reduce((sum, one) => sum + Math.abs(one.spin ?? 0) + 0.01 * (one.edge + one.x + one.y), 0);
    if (known && known.spot === spot && Math.abs(known.turn - turn) < 0.002 && ["x", "y", "z", "cx", "cy"].every((name) => known.eye[name] === eye[name])) return known.foot;
    const foot = footOf(spot, eye);
    this.#feet.set(spot.id, { spot, turn, eye, foot });
    return foot;
  }
  /** The height from which on a card so WIDE, LEFT px from the left, is clear of the words at the top of the picture. */
  #under(left, wide, plan) { return Math.max(8, ...this.#blocks.filter(([x, y, w]) => y < plan.height / 3 && x < left + wide && x + w > left).map(([, y, , h]) => y + h + 12)); }
  /** Every name follows what it names; while the camera is on its way those of the place where it goes come up. */
  follow(view) {
    const { spots, plan, toScreen, beads, arrived, still, star, orbits, eye } = view, near = [...this.#tags.map(({ point: { index, w, h }, dx, dy }) => { const [x, y] = seenBy(eye, ...beads.placeOf(index, view)); return [x + dx, y + dy, w, h]; }), ...this.#groups.map(({ spot, dx, dy, box }) => { const [x, y] = seenBy(eye, spot.x, spot.y, spot.z); return [x + dx, y + dy, box[2], box[3]]; })], taken = [...this.#blocks, ...this.#marks.map((one) => one.box), ...near], here = view.zone && !star ? spots.find((one) => one?.id === view.zone) : undefined, byKey = new Map([...this.#node.children].map((node) => [node.key, node])), late = arrived < 1 ? Math.max(0, (arrived - 0.62) / 0.38) : 1;
    // the name of another zone never lies on the galaxy that one looks at
    const [hx, hy, large] = here ? toScreen(here.x, here.y, here.z) : [], isOver = (x, y) => { const dx = x - hx, dy = y - hy, far = Math.hypot(dx, dy) || 1; return Boolean(here) && far < 40 + here.edge * large * edgeAt(here.lean, dx / far, dy / far); };
    for (const spot of spots) {
      const node = spot && byKey.get(spot.id || "lead");
      if (!node) continue;
      const [x, y] = this.#footOf(spot, still), alpha = view.shown(spot.place), half = spot.name.w / 2, isHidden = !isTold(still, spot.z) || alpha < 0.5 && (isOver(x, y + spot.name.h / 2) || y < 4 || y + spot.name.h > plan.height - 4 || x - half < 4 || x + half > plan.free - 4 || taken.some(([a, b, w, h]) => x + half > a - 8 && x - half < a + w + 8 && y + spot.name.h > b - 8 && y < b + h + 8));
      Object.assign(node.style, { translate: `${x.toFixed(1)}px ${(y + (spot.isLead ? 10 : 6)).toFixed(1)}px`, opacity: isHidden ? "0" : alpha >= 0.999 ? (spot.parent && late < 1 ? late.toFixed(2) : "") : (alpha < 0.5 ? 0.62 * late : alpha).toFixed(2), pointerEvents: isHidden || x > plan.free || y > plan.height - 20 ? "none" : "" });
    }
    for (const { point: { key, index }, dx, dy } of this.#tags) {
      const node = byKey.get(key), [x, y] = toScreen(...beads.placeOf(index, view));
      if (node) Object.assign(node.style, { translate: `${(x + dx).toFixed(1)}px ${(y + dy).toFixed(1)}px`, opacity: late >= 1 ? "" : late.toFixed(2) });
    }
    for (const { key, spot, dx, dy } of this.#groups) {
      const node = byKey.get(key), [x, y] = toScreen(spot.x, spot.y, spot.z);
      if (node) Object.assign(node.style, { translate: `${(x + dx).toFixed(1)}px ${(y + dy).toFixed(1)}px`, opacity: late >= 1 ? "" : late.toFixed(2) });
    }
    for (const { key, targets: [first] } of this.#marks) {
      const node = byKey.get(key), [x, y] = toScreen(...first.at), [mark] = beyond([{ x, y }], this.#frame);
      if (node) Object.assign(node.style, mark ? { translate: `${mark.x.toFixed(1)}px ${mark.y.toFixed(1)}px`, visibility: "" } : { visibility: "hidden" });
      if (node && mark) node.firstElementChild.style.rotate = `${(mark.angle + Math.PI / 4).toFixed(3)}rad`;
    }
    const plan_ = byKey.get("plan"), whole = view.module && view.spots.find((one) => one?.isModule && one.module.id === view.module && view.inside?.has(one.place));
    if (plan_ && whole) {
      const [x, y, large] = toScreen(whole.x, whole.y, whole.z), isWide = view.seat.width >= 560, r = whole.edge * large;
      const wide = plan_.offsetWidth, left = isWide ? Math.min(Math.max(x + r + 40, view.seat.x + 0.12 * view.seat.width), view.seat.x + view.seat.width / 2 - wide) : Math.max(16, (plan.width - wide) / 2), top = isWide ? Math.max(this.#under(left, wide, plan), y - plan_.offsetHeight / 2) : y + r * spanOf(whole.lean, 0, 1) + 12;
      Object.assign(plan_.style, { translate: `${left.toFixed(1)}px ${top.toFixed(1)}px`, opacity: late >= 1 ? "" : late.toFixed(2) });
    }
    const card = byKey.get("card"), index = star ? beads.indexOf(star) : -1;
    if (card && index >= 0) {
      const [x, y, large] = toScreen(...beads.placeOf(index, view)), r = beads.radiusOf(index, view) * large, far = r * Math.max(2.3, ...orbits.around(star).map((one) => one.far)) + 30, isWide = view.seat.width >= 560, wide = card.offsetWidth, high = card.offsetHeight;
      const left = isWide ? Math.max(16, Math.min(x + far, view.seat.x + view.seat.width / 2 - wide)) : Math.max(16, (plan.width - wide) / 2), top = isWide ? Math.max(this.#under(left, wide, plan), y - high / 2) : y + Math.min(far, 0.3 * plan.height);
      Object.assign(card.style, { translate: `${left.toFixed(1)}px ${top.toFixed(1)}px`, opacity: late >= 1 ? "" : late.toFixed(2) });
    }
  }
}
