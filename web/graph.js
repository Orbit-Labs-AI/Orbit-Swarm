import { h } from "./dom.js";
import { family, sign } from "./icons.js";
import { explain, signed } from "./legend.js";
import { scroller } from "./pane.js";
import { HELD, hrefOf, stretch, taskName, titled } from "./parts.js";
import { wideOf } from "./pen.js";
import { refine, route } from "./route.js";
import { learn, t } from "./say.js";
import { progress } from "./scale.js";
import { present, state, taskAt } from "./store.js";
import { waitsOf } from "./waiting.js";
import { count, KIND, listing, some, span } from "./words.js";
import { OVER, WEIGHT } from "./work.js";

export const WIDE = 184; // of a card
const EDGE = 4, LINE = 20, FACTS = 20, ACROSS = 36, DOWN = 6, HEAD = 28, BAND = 14, SWEEPS = 8, LANE = 6;
const FIRST = ["doing", "verify", "landing", "held", "ready", "waiting", "done", "dropped"];
const mean = (list) => list.reduce((sum, n) => sum + n, 0) / list.length;
const depthOf = (cell) => cell.reduce((sum, thing) => sum + thing.tall + DOWN, 0);
/** Puts the things of a column below each other in a band of this HEIGHT, in their order, each as near as it can be to where it WANTs its middle. */
function stack(cell, want, height) {
  const blocks = [];
  let depth = 0;
  for (const thing of cell) {
    let block = { n: 1, sum: want(thing) - thing.tall / 2 - depth, things: [[thing, depth]] };
    depth += thing.tall + DOWN;
    for (let above; (above = blocks.at(-1)) && above.sum / above.n > block.sum / block.n;) { blocks.pop(); block = { n: above.n + block.n, sum: above.sum + block.sum, things: [...above.things, ...block.things] }; }
    blocks.push(block);
  }
  for (const { n, sum, things } of blocks) for (const [thing, below] of things) thing.top = Math.max(0, Math.min(height - depth, sum / n)) + below;
}
const middle = (thing) => thing.top + thing.tall / 2;

/** What waits for what among TASKS, as far as they are here: {needs, next} by the id of each, and TIED, those that have a line at all. */
export function tiesOf(tasks) {
  const needs = new Map(tasks.map(({ id }) => [id, []])), next = new Map(tasks.map(({ id }) => [id, []]));
  for (const one of tasks) for (const id of one.needs) if (needs.has(id)) { needs.get(one.id).push(id); next.get(id).push(one.id); }
  return { needs, next, tied: tasks.filter(({ id }) => needs.get(id).length || next.get(id).length) };
}
/**
 * Places the tasks that have a line: a column for each step of the way, so that every line goes to the right, and a band for each of the GROUPS [{id, tasks}], below its name when HEAD leaves
 * room for one. A line that passes other columns has a lane of its own there, between the tasks, and all lines that leave one task share it. In its column everything stands as near as it can
 * to what it is tied to, which keeps lines short and straight and lets few of them cross. A card is as tall as TALLOF says.
 */
export function place({ needs, next, tied }, groups, { head = 0, tallOf = () => 2 * EDGE + 2 * LINE } = {}) {
  const bandOf = new Map(groups.flatMap((group) => group.tasks.map((t) => [t.id, group.id]))), all = new Map(tied.map((t) => [t.id, t])), column = new Map();
  const depth = (id, way = new Set()) => {
    if (column.has(id)) return column.get(id);
    if (way.has(id)) return 0;
    way.add(id);
    const own = Math.max(-1, ...needs.get(id).map((n) => depth(n, way))) + 1;
    way.delete(id);
    column.set(id, own);
    return own;
  };
  for (const t of tied) depth(t.id);
  const steps = Math.max(-1, ...column.values()) + 1;
  const things = new Map(tied.map((t) => [t.id, { id: t.id, n: t.n, band: bandOf.get(t.id), column: column.get(t.id), tall: tallOf(t), isTask: true, before: new Set(), behind: new Set() }]));
  const routes = tied.flatMap((t) => needs.get(t.id).filter((id) => column.get(id) < column.get(t.id)).map((id) => {
    const way = [things.get(id)];
    for (let c = column.get(id) + 1; c < column.get(t.id); c++) {
      const key = `${id} ${c}`;
      if (!things.has(key)) things.set(key, { id: key, n: way.at(-1).n, band: way[0].band, column: c, tall: LANE, before: new Set(), behind: new Set() });
      way.push(things.get(key));
    }
    way.push(things.get(t.id));
    way.slice(1).forEach((thing, i) => { way[i].behind.add(thing); thing.before.add(way[i]); });
    return { from: id, to: t.id, way };
  }));
  const spots = new Map(), bound = Map.groupBy(things.values(), (thing) => thing.band), bands = [];
  let top = 0;
  for (const { id: band } of groups) {
    const own = bound.get(band) ?? [], cells = Array.from({ length: steps }, () => []);
    for (const thing of own.sort((a, b) => a.n - b.n)) cells[thing.column].push(thing);
    const height = Math.max(0, ...cells.map(depthOf));
    for (const cell of cells) stack(cell, () => 0, height);
    for (let sweep = 0; sweep < SWEEPS; sweep++) {
      const side = sweep % 2 ? "behind" : "before";
      for (const cell of sweep % 2 ? cells.toReversed() : cells) {
        const want = new Map(cell.map((thing) => { const near = [...thing[side]].filter((other) => other.band === band); return [thing, near.length ? mean(near.map(middle)) : middle(thing)]; }));
        stack(cell.sort((a, b) => want.get(a) - want.get(b) || a.n - b.n), (thing) => want.get(thing), height);
      }
    }
    for (const thing of own) thing.top += top + head;
    bands.push(top);
    top += head + height + BAND;
  }
  for (const t of tied) { const thing = things.get(t.id); spots.set(t.id, { x: thing.column * (WIDE + ACROSS), y: Math.round(thing.top) }); }
  const reach = new Map(), behind = (id) => { if (!reach.has(id)) { reach.set(id, 0); reach.set(id, WEIGHT(all.get(id)) + Math.max(0, ...next.get(id).map(behind))); } return reach.get(id); };
  const longest = [];
  for (let from = tied.filter((t) => !needs.get(t.id).length).map((t) => t.id); from.length; from = next.get(longest.at(-1))) longest.push(from.reduce((a, b) => (behind(b) > behind(a) ? b : a)));
  return { spots, bands, routes, longest, width: Math.max(0, steps * (WIDE + ACROSS) - ACROSS), height: Math.max(0, top - BAND), columns: steps };
}

/** A line comes to its task level and ends in a point at its edge. */
const RUN = 15, GAP = 4;
/** The line of a route: level through its lanes, and from one height to another only in the free space between two columns. */
export function lineOf({ way }) {
  const [first, ...rest] = way, x = (thing) => thing.column * (WIDE + ACROSS), pull = ACROSS / 2;
  let d = `M${x(first) + WIDE} ${middle(first).toFixed(1)}`, at = middle(first);
  rest.forEach((thing, i) => {
    const isLast = i === rest.length - 1, left = x(thing) - (isLast ? RUN : 0), start = x(thing) - ACROSS, y = middle(thing);
    d += `C${start + pull} ${at.toFixed(1)} ${start + pull} ${y.toFixed(1)} ${left} ${y.toFixed(1)}H${isLast ? x(thing) - GAP : x(thing) + WIDE}`;
    at = y;
  });
  return d;
}

const thread = (kind) => h("svg", { class: "thread", viewBox: "0 0 28 10", "aria-hidden": "true" }, h("path", { class: kind, d: "M1 5H20" }), h("path", { class: "head", d: "M23 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" }));
learn({ "Comes first": "前后依赖", "What the line leads to can't begin before this is done": "线右端圆点处的任务，要等左端的任务完成后才能开始", "The longest way": "最长链路", "No other chain takes as long: it decides when all is done": "耗时最长的依赖链，决定整体完成时间" });
explain({ "line/needs": { draw: () => thread(""), name: "Comes first", says: "What the line leads to can't begin before this is done" }, "line/longest": { draw: () => thread("longest"), name: "The longest way", says: "No other chain takes as long: it decides when all is done" } });

learn({ "Done before it": "前置已完成", "Tasks that it needed are finished and have no card here": "它需要的任务已经完成，不再单独画成卡片", "Done before it: {names}": "前置已完成：{names}", "and {n} more": "另有{n}项", "In any order": "互不等待",
  "A click on the card or the space bar keeps its chain in sight; the name opens the task": "点一下卡片或按空格键，保持显示它前后的任务；点名称打开任务", "A click opens its tasks; the name of a module opens its page": "点击卡片展开其中的任务；点击模块名称打开模块页", "{done} of {all}": "{done} / {all}" });
explain({ "mark/before": { draw: () => h("svg", { class: "thread", viewBox: "0 0 12 10", "aria-hidden": "true" }, h("path", { class: "head before", d: "M6 1a4 4 0 1 0 0 8 4 4 0 0 0 0-8z" })), name: "Done before it", says: "Tasks that it needed are finished and have no card here" } });

/** Everything before and behind ID, however far. */
function kin(ties, id) {
  const found = new Set([id]);
  for (const way of [ties.needs, ties.next]) for (const queue = [id]; queue.length; ) for (const other of way.get(queue.pop()) ?? []) if (!found.has(other)) { found.add(other); queue.push(other); }
  return found;
}
/** The picture as it stands, the chain that one keeps in it, the task that is open beside it, and the card under the pointer or the focus. */
let shown = { key: "", plan: null, ties: null, chain: null, open: null }, pointed = null;
/** What belongs to the chain in question stands out and all else steps back: the kept one, else that of the card one points at, else that of the open task. Only marks change here, so that pointing draws nothing anew. */
function light(root) {
  const { ties, chain, open } = shown, at = pointed ?? open, near = chain ?? (ties.needs.get(at)?.length || ties.next.get(at)?.length ? kin(ties, at) : null);
  const mark = (node, isNear) => { node.classList.toggle("near", Boolean(near) && isNear); node.classList.toggle("far", Boolean(near) && !isNear); };
  for (const node of root.querySelectorAll(".node")) mark(node, near?.has(node.key));
  for (const line of root.querySelectorAll("path[data-sign]")) mark(line, line.key.split(" ", 2).every((id) => near?.has(id)));
}
const point = (root, id) => { if (pointed !== id) { pointed = id; light(root); } };

/** How many lines words take in a card, two at most: the rest fades. */
const linesOf = (words, weight) => Math.min(2, Math.ceil(wideOf(words, weight) / (WIDE - 40)));
const isManned = (one) => Boolean(one.owner) && (one.state === "doing" || one.state === "verify");
const named = (one) => one.title ?? HELD;
/** The title and below it one kind of facts: why it stands still, or who is at it, or how far all that it stands for is. */
const tallFor = (one) => 2 * EDGE + LINE * (typeof named(one) === "string" ? linesOf(named(one), "medium") : 1) + (one.stops ? FACTS * linesOf(one.stops) : one.far || isManned(one) ? FACTS : 0);
/** Why a task stands still, in the words of its own page, unless the lines of this picture say it already. HERE are the tasks in it. */
function stopsOf(task, here) {
  const why = waitsOf(task);
  return why && !(why.code === "before" && why.of.every(({ id }) => task.needs.includes(id) && here.has(id))) ? why.says : undefined;
}

/** The words about a chain come and go above the picture, some of them a moment later. What one has just pressed stays where it is meanwhile, and the page moves around it, unless one moves the page oneself. */
let held = null, sought = "";
const HOLD = 1500, hold = (node) => { held = { node, top: node.getBoundingClientRect().top, at: scroller().scrollTop, until: performance.now() + HOLD }; };
function settle() {
  const all = scroller();
  if (!held?.node.isConnected || performance.now() > held.until || Math.abs(all.scrollTop - held.at) > 1) return void (held = null);
  all.scrollTop += held.node.getBoundingClientRect().top - held.top;
  held.at = all.scrollTop;
}
/** A chain that comes with the address, and one that stands alone now, begins with its task in the middle. */
const inSight = (chain) => (node) => {
  const now = chain ? chain.id + (chain.alone ? " alone" : "") : "";
  if (now !== sought && now && (!held || chain.alone)) { held = null; node.querySelector(".kept")?.scrollIntoView({ block: "center", inline: "center" }); }
  sought = now;
  settle();
};
/** A click on a card keeps its chain in sight, one on the empty ground lets it go; what stands for many tasks opens. */
function keep(node) {
  hold(node);
  refine({ chain: route().params.chain === node.key ? undefined : node.key });
}
const pressed = (cards) => (event) => {
  const node = event.target.closest(".node"), { chain, open } = route().params;
  if (event.target.closest("a, button")) return;
  if (node) (cards.get(node.key)?.open ?? (() => keep(node)))();
  else if (chain && !open) { hold(event.currentTarget); refine({ chain: undefined }); } // what is open goes first (app.js)
};
/** What a task needed is finished and has no card here: a point at its edge where the line would end. */
function before(one, ties) {
  const away = one.needs.filter((id) => !ties.needs.has(id) && taskAt(id)), n = away.length + (one.met ?? 0);
  if (!n || ties.needs.get(one.id).length || !away.every((id) => OVER.includes(taskAt(id).state))) return null;
  const names = away.length ? listing([...away.slice(0, 3).map(taskName), n > 3 && t("and {n} more", { n: n - Math.min(3, away.length) })]) : some(n, "task");
  return h("i", { class: "before", "data-sign": "mark/before", tip: t("Done before it: {names}", { names }) });
}
/** One card. SPOT is its place where it has a line; without one there is no chain to keep, and all of it opens the task. */
function card(one, ties, kept, spot) {
  const stay = { onfocus: (event) => point(event.currentTarget.closest(".graph"), one.id), onblur: (event) => point(event.currentTarget.closest(".graph"), null), "aria-keyshortcuts": spot && "Space", onkeydown: spot && ((event) => { if (event.key === " ") { event.preventDefault(); one.open ? one.open() : keep(event.currentTarget.closest(".node")); } }) };
  const title = h("b", null, one.href === undefined ? h("button", { type: "button", class: "node-name", onclick: one.open, ...stay }, named(one)) : h("a", { class: "node-name", href: one.href, ...stay }, named(one)));
  return h("div", { key: one.id, class: `node ${one.state}${kept === one.id ? " kept" : ""}${one.far ? " many" : ""}`, style: spot && `left: ${spot.x}px; top: ${spot.y}px; height: ${spot.tall}px`, tip: one.far ? t("A click opens its tasks; the name of a module opens its page") : spot && t("A click on the card or the space bar keeps its chain in sight; the name opens the task") },
    sign(one.state), title,
    one.far ? h("small", signed("bar/progress"), progress(one.far.done, one.far.busy, one.far.all, 72), h("span", null, t("{done} of {all}", { done: count(one.far.done), all: count(one.far.all) })))
      : one.stops ? h("small", { class: "why" }, one.stops)
      : isManned(one) ? h("small", null, family(state.sessions.get(one.owner)?.model), h("span", null, listing([one.started && span(present() - one.started), one.owner]))) : null,
    before(one, ties));
}

const early = (a, b) => FIRST.indexOf(a.state) - FIRST.indexOf(b.state) || a.n - b.n;
/**
 * The work as a picture: above who waits for whom, where what stands to the left has to be done before what its lines lead to, and below it, under a line of its own, what waits for no other and
 * holds up none, so that nobody takes it for a step. THINGS are tasks, or what stands for many of them (blocks.js): {far, open, title, href}; GROUPSOF puts some of them in groups (ways.js).
 * CHAIN {id, ids, alone} is what one keeps in sight; as long as there is none or it stands alone, that of the card under the pointer shows, or that of the task which is open.
 */
export function graph(things, groupsOf, chain) {
  const here = new Set(things.map(({ id }) => id)), all = things.map((one) => (one.far ? one : { ...one, title: one.title ? titled(one, KIND[one.type]) : undefined, href: hrefOf("task/" + one.id), stops: stopsOf(one, here) })), cards = new Map(all.map((one) => [one.id, one]));
  const ties = tiesOf(all), tied = new Set(ties.tied), loose = all.filter((one) => !tied.has(one)), names = groupsOf(all).map(({ id }) => id), isNamed = names.length > 1, groupsIn = (some) => groupsOf(some).sort((a, b) => names.indexOf(a.id) - names.indexOf(b.id)), bands = groupsIn(ties.tied), tall = new Map(ties.tied.map((one) => [one.id, tallFor(one)]));
  const key = isNamed + bands.map((band) => band.id + band.tasks.map((one) => [one.id, one.state, tall.get(one.id), ...one.needs].join(" "))).join();
  if (shown.key !== key) Object.assign(shown, { key, plan: place(ties, bands, { head: isNamed ? HEAD : 0, tallOf: (one) => tall.get(one.id) }) });
  const { plan } = shown, kept = chain?.id, isKept = Boolean(kept && !chain.alone), isLongest = ({ from, to }) => { const at = plan.longest.indexOf(from); return at >= 0 && plan.longest[at + 1] === to; };
  Object.assign(shown, { ties, chain: isKept ? new Set([...chain.ids, ...kin(ties, kept)]) : null, open: route().params.open?.replace(/^task\//, "") });
  const nameOf = ({ title, href, note }) => h("span", null, href ? h("a", { href }, title) : title, note);
  const lines = plan.routes.map((route) => { const d = lineOf(route); return h("path", { key: [route.from, route.to, d].join(" "), class: isLongest(route) ? "longest" : null, "data-sign": isLongest(route) ? "line/longest" : "line/needs", d, "marker-end": "url(#tip)" }); });
  return h("div", { class: isKept ? "graph keeps" : "graph", key: "graph", style: `--wide: ${WIDE}px`, onclick: pressed(cards), onpointerover: ({ target, currentTarget }) => point(currentTarget, target.closest(".node")?.key ?? null), onpointerleave: ({ currentTarget }) => point(currentTarget, null), drawn: (node) => { light(node); inSight(chain)(node); } },
    tied.size ? h("div", { class: "chains", key: "chains", tabindex: 0, role: "group", "aria-label": listing([some(tied.size, "task"), some(plan.columns, "step")]) },
      h("div", { flows: true, style: `width: ${plan.width + 8}px; height: ${plan.height + 4}px` },
        h("svg", { key: "lines", width: plan.width + 8, height: plan.height + 4, "aria-hidden": "true" }, h("defs", null, h("marker", { id: "tip", viewBox: "0 0 8 8", refX: 4, refY: 4, markerWidth: 8, markerHeight: 8, markerUnits: "userSpaceOnUse" }, h("path", { d: "M4 .8a3.200 3.200 0 1 0 0 6.400 3.200 3.200 0 0 0 0-6.400z" }))), lines),
        isNamed ? bands.map((band, i) => h("h3", { key: "band " + band.id, style: `top: ${plan.bands[i]}px` }, nameOf(band))) : null,
        ties.tied.map((one) => card(one, ties, kept, { ...plan.spots.get(one.id), tall: tall.get(one.id) })))) : null,
    tied.size && loose.length ? stretch(t("In any order"), { note: count(loose.length) }) : null,
    loose.length ? h("div", { class: "loose", key: "loose" }, groupsIn(loose).map((group) => h("section", { key: "of " + group.id }, isNamed ? h("h3", null, nameOf(group)) : null, h("div", { class: "tiles", flows: true }, group.tasks.toSorted(early).map((one) => card(one, ties, kept)))))) : null);
}
