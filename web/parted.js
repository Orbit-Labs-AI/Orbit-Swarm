import { above } from "./clusters.js";
import { h } from "./dom.js";
import { select, titled, zoneName } from "./parts.js";
import { choose, refine, step } from "./route.js";
import { learn, t } from "./say.js";
import { isOpen, isUnder, isWork, slice, state, use, zoneIds } from "./store.js";
import { tellsOf, typesOf } from "./types.js";
import { count, KIND, some } from "./words.js";
import { BUSY, OVER } from "./work.js";

learn({ Zones: "分区", Kind: "类型", "All zones": "全部分区", "Task cluster": "任务簇", "All clusters": "全部任务簇", "All {n}": "全部 {n}",
  "Request: {title}": "需求：{title}", "Module: {title}": "模块：{title}", "No matching tasks": "没有匹配的任务", Zone: "分区", Cluster: "任务簇", "{n} in all": "共{n}个", "{done} of {all}": "{done} / {all}",
  "A team of agents and the area it is responsible for. Every task belongs to exactly one zone.": "一组Agent和他们负责的一块工作。按由谁负责来分，每个任务只属于一个分区。",
  "Tasks that serve the same purpose, also across zones: all that came from one request, or the parts of one module.": "为同一件事推进的一批任务，可以跨多个分区：同一条需求拆出的全部任务，或一个模块的各个部分。",
  Tags: "标签", "All tags": "全部标签", Tag: "标签", "What a task is about: a fault, something new, something faster. One task can have several; whoever plans it sets them.": "说明任务的性质，例如缺陷、新功能、优化。一个任务可以有几个标签，由规划的人贴上。",
  Requests: "需求", "all tasks that came from one request": "同一条需求拆出的全部任务", Modules: "模块", "a large piece of work with its parts, its own goal and its own proof": "一件大任务和它的各个部分，有自己的目标和验收", "By kind of work": "按工作类型", "the same kind of work wherever it is done": "不论在哪个分区，做的是同一类事", Everything: "全部" });

/** How many of one kind of thing there are by machine, zone and kind, of those in a STATE when one is given. While the next numbers are on their way the last ones stay. */
const last = new Map();
export function amounts(of, state, more) {
  const query = { of, state, period: slice().period, ...more }, cache = JSON.stringify({ of, state, ...more }), { data } = use("amounts " + JSON.stringify(query), "pyramid", query, { every: 5000 });
  if (data) last.set(cache, data.map((r) => ({ ...r, machine: r.machine || "here" })));
  return last.get(cache) ?? [];
}
/** Those of ROWS that the page is cut down to. */
export function within(rows) {
  const { zone, machine } = slice();
  return rows.filter((r) => isUnder(r.zone, zone) && (!machine || r.machine === machine));
}
export const sum = (rows, of = "n") => rows.reduce((n, r) => n + (r[of] ?? 0), 0);
/** ROWS {n, …} split by KEY, the largest part first: [{value, n}]. */
export const partsBy = (rows, key) => [...Map.groupBy(rows, (r) => r[key] ?? "")].map(([value, list]) => ({ value, n: sum(list) })).sort((a, b) => b.n - a.n);


/** Three zones with their tasks, and one cluster that runs through them: what is explained stands out, the other one beside it. */
const TAGGED = [0, 4, 5, 8], STARS = [[20, 26], [48, 52], [78, 22], [126, 50], [154, 24], [184, 54], [232, 22], [260, 52], [290, 28]], CLUSTER = [1, 2, 4, 5, 7];
function concept(of, name, says, n) {
  const isZone = of === "zone", isTag = of === "tag", lit = i => isZone ? i > 2 && i < 6 : (isTag ? TAGGED : CLUSTER).includes(i), way = CLUSTER.map(i => STARS[i]).map(([x, y], i, all) => i ? `C${(all[i - 1][0] + x) / 2} ${all[i - 1][1]} ${(all[i - 1][0] + x) / 2} ${y} ${x} ${y}` : `M${x} ${y}`).join("");
  return h("header", { class: "concept", key: "concept", role: "presentation" }, h("svg", { viewBox: "0 0 310 76", "aria-hidden": "true" },
    [0, 106, 212].map((x, i) => h("rect", { x, width: 98, height: 76, rx: 8, class: isZone && i === 1 ? "lit" : null })), isTag ? null : h("path", { d: way, class: isZone ? null : "lit" }), STARS.map(([cx, cy], i) => h("circle", { cx, cy, r: lit(i) ? 6 : 4.5, class: lit(i) ? "lit" : null }))),
  h("p", null, h("b", null, t(name)), n > 0 && [" ", h("small", null, t("{n} in all", { n: count(n) }))]), h("p", { class: "soft" }, t(says)));
}
const ZONE = "A team of agents and the area it is responsible for. Every task belongs to exactly one zone.", CLUSTERS = "Tasks that serve the same purpose, also across zones: all that came from one request, or the parts of one module.";
const WAYS = { request: { name: "Requests", says: "all tasks that came from one request" }, module: { name: "Modules", says: "a large piece of work with its parts, its own goal and its own proof" }, kind: { name: "By kind of work", says: "the same kind of work wherever it is done" } };

/** The public copy has the same selectors but never offers isolated work. */
const publicZone = id => state.owner || !state.zones.get(id)?.isolated;
/** The zones IDS as the tree that they are, each {id, deep}: the largest first, and right below each what lies in it. SIZE says how much there is in one with all of that. */
export function inTree(ids, size) {
  const known = new Set(ids), parts = Map.groupBy(ids, (id) => above(id, (one) => known.has(one)));
  const below = (id, deep) => (parts.get(id) ?? []).toSorted((a, b) => size(b) - size(a)).flatMap((one) => [{ id: one, deep }, ...below(one, deep + 1)]);
  return below(undefined, 0);
}
/**
 * How many of ROWS lie in each zone, those of the zones below it among them: that is what one sees when one chooses it. A choice cuts the page down to the zone; a page that rather goes there itself, and
 * has the zone in its title, says how with GO. Without ROWS it is a list of names.
 */
export function zoneChoice(rows = [], selected = slice().zone, go) {
  const { machine } = slice(), matches = rows.filter(r => (!machine || (r.machine || "here") === machine) && publicZone(r.zone));
  const all = [...zoneIds().union(new Set([...matches.map(r => r.zone), selected]))].filter(id => id && publicZone(id)), sizes = new Map(all.map(id => [id, sum(matches.filter(r => isUnder(r.zone, id)))]));
  if (all.length < 2 && (!selected || go)) return null;
  const choices = { "": { name: "All zones", shown: t("All {n}", { n: count(all.length) }), note: rows.length ? count(sum(matches)) : undefined } };
  for (const { id, deep } of inTree(all, id => sizes.get(id))) choices[id] = { name: zoneName(id), note: rows.length ? count(sizes.get(id)) : undefined, deep };
  return select("Zones", choices, selected, go ?? (zone => choose({ zone }, { keep: true })), { about: concept("zone", "Zone", ZONE, all.length), tip: t(ZONE), says: go && selected ? some(all.length, "zone") : undefined });
}

const TAGS = "What a task is about: a fault, something new, something faster. One task can have several; whoever plans it sets them.";
/** One tag out of those that are registered, each with what it means and how it differs from its neighbours; the number says how many unfinished tasks carry it. */
export function tagChoice(tag) {
  const { zone, machine } = slice(), sizes = new Map();
  for (const one of state.tasks.values()) if (isOpen(one) && isUnder(one.zone, zone) && (!machine || (one.machine ?? "here") === machine)) for (const id of one.tags ?? []) sizes.set(id, (sizes.get(id) ?? 0) + 1);
  const types = typesOf("tag"), all = [...new Set([...types.map((one) => one.id), ...sizes.keys(), tag].filter(Boolean))].sort((a, b) => (sizes.get(b) ?? 0) - (sizes.get(a) ?? 0));
  if (!sizes.size && !tag) return null;
  const choices = { "": { name: "All tags", shown: t("All {n}", { n: count(all.length) }) } };
  for (const id of all) {
    const one = types.find((type) => type.id === id), says = one && tellsOf(one).join(" ");
    choices[id] = { name: titled(one, id), note: sizes.has(id) ? count(sizes.get(id)) : undefined, says };
  }
  return select("Tags", choices, tag, (value) => refine({ tag: value || undefined }), { about: concept("tag", "Tag", TAGS, types.length), tip: t(TAGS) });
}

/** How far a request or a module is, by the tasks below it. */
export const doneOf = ({ progress: { tasks } }) => ({ done: tasks.done ?? 0, busy: BUSY.reduce((sum, state) => sum + (tasks[state] ?? 0), 0), all: Object.values(tasks).reduce((a, b) => a + b, 0) });
/** Requests and modules with how far each is, those with unfinished work first. While the next answer is on its way the last one stays. */
let known = { data: [], list: [] };
const unfinished = ({ progress: { tasks } }) => Object.entries(tasks).reduce((n, [state, own]) => n + (OVER.includes(state) ? 0 : own), 0);
export function bundles() {
  const { data } = use("bundles", "modules", slice(), { every: 5000 });
  if (data && data !== known.data) known = { data, list: data.filter(one => one.progress.all).sort((a, b) => unfinished(b) - unfinished(a) || b.progress.all - a.progress.all) };
  return known.list;
}
/** One request or module out of LIST, and where the place doesn't split by it anyway also one kind of work; OF is the chosen one. */
export function clusterChoice(of, { withKinds = true, list = bundles() } = {}) {
  const kinds = withKinds || of?.startsWith("kind:") ? partsBy(within(amounts("tasks").filter(isWork)), "kind").filter(p => p.value) : [];
  if (list.length + kinds.length < 2 && !of) return null;
  const choices = { "": list.length ? { name: "All clusters", shown: t("All {n}", { n: count(list.length) }) } : "All clusters" };
  for (const way of ["request", "module"]) for (const row of list) if ((row.type === "request") === (way === "request")) {
    const title = titled(row, "T" + row.n), { done, all } = doneOf(row);
    choices[row.id] = { name: title, note: t("{done} of {all}", { done: count(done), all: count(all) }), group: WAYS[way], shown: t(way === "request" ? "Request: {title}" : "Module: {title}", { title }) };
  }
  for (const { value, n } of kinds) choices["kind:" + value] = { name: KIND[value] ?? value, note: count(n), group: WAYS.kind };
  if (of && !choices[of]) choices[of] = { name: "No matching tasks", note: "0" };
  return select("Task cluster", choices, of, value => step({ of: value || undefined, open: undefined }), { about: concept("cluster", "Cluster", CLUSTERS, list.length), tip: t(CLUSTERS) });
}

/** A part keeps the place that it had when one came here, however the numbers move; what is new stands at the end. */
const places = new Map();
function inOrder(key, parts) {
  const known = places.get(key) ?? [], order = [...known, ...parts.map((p) => p.value).filter((value) => !known.includes(value))];
  places.set(key, order);
  return parts.toSorted((a, b) => order.indexOf(a.value) - order.indexOf(b.value));
}

/**
 * What a list is made of, to choose one part from: under LABEL every value of KEY in ROWS, with how many there are and how much of the largest part that is. NAMES says what a value is called, SAYS what it is for.
 * A list with a single part has nothing to choose.
 */
export function partChoice(label, rows, key, chosen, choose, names, says) {
  const parts = inOrder([label, slice().period].join(), partsBy(rows, key).filter((p) => p.value)), most = Math.max(1, ...parts.map((p) => p.n));
  if (parts.length < 2 && !chosen) return null;
  if (chosen && !parts.some((p) => p.value === chosen)) parts.push({ value: chosen, n: 0 });
  return select(label, { "": { name: "Everything", shown: t("All {n}", { n: count(parts.length) }), note: count(sum(rows)) }, ...Object.fromEntries(parts.map(({ value, n }) => [value, { name: names(value) ?? value, note: count(n), says: says?.(value), share: n / most }])) }, chosen, choose);
}
