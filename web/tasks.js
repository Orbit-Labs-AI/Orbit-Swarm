import { blocksOf } from "./blocks.js";
import { chainBar, chainOf } from "./chained.js";
import { deed } from "./deed.js";
import { h } from "./dom.js";
import { graph } from "./graph.js";
import { guarded } from "./guarded.js";
import { SIGNS } from "./icons.js";
import { signed } from "./legend.js";
import { amounts, bundles, clusterChoice, partChoice, sum, tagChoice, within, zoneChoice } from "./parted.js";
import { asOf, blank, byDay, empty, endless, lack, link, opening, pick, stretch, taskName, taskRow, titled, zoneName } from "./parts.js";
import { refine } from "./route.js";
import { LIMITS } from "./limits.js";
import { learn, t as say } from "./say.js";
import { progress as scale } from "./scale.js";
import { changed, finishedHours, isOpen, isPast, slice, state, use } from "./store.js";
import { grouped, isWay, ORDER, wayChoice } from "./ways.js";
import { tellsOf, typeName, typesOf } from "./types.js";
import { clock, count, KIND, some, TASK } from "./words.js";
import { BUSY, isWork, OVER } from "./work.js";

learn({
  Unfinished: "未完成", Everything: "全部", "Tasks of {zone}": "{zone}的任务", "{n} finished in the last hour": "近1小时完成{n}个", "Here are the {n} most pressing ones; choose a zone or a cluster to see the others.": "此处列出最要紧的{n}个，按分区或任务簇筛选可看到其余任务。", "“{title}” holds up {tasks}": "“{title}”后面还有 {tasks}在等",
  Graph: "关系图", List: "列表", View: "视图", State: "状态", "Nothing fits this choice.": "没有符合条件的任务。", "No tasks yet": "暂无任务", "A task book brings them, together with what each one waits for. Tell the lead what you need, and it writes one.": "向主管说明需求后，任务书及任务间的依赖关系将显示在此处。",
  "{n} tasks as the modules and zones that they belong to. Open one to see its tasks.": "共{n}个任务，按所属的模块和分区显示。点开一张卡片可看到其中的任务。", "The {n} most pressing of {all}; the list has them all.": "此处为{all}中最要紧的{n}个；列表视图显示全部任务。", "This chain": "这条链", "What comes before and after one task": "一个任务前后关联的全部任务",
  "All that is neither finished nor dropped": "所有未完成且未取消的任务", Request: "需求",
  "Show more of {n}": "展开其余{n}项", "{done} of {all}": "{done} / {all}",
});
const STEP = 150;
let shown = STEP, listOf = "";

/** How far some tasks are, by how many stand in each state. */
function progress(n) {
  const done = n("done"), all = ORDER.reduce((sum, state) => sum + n(state), 0) - n("dropped");
  return all ? h("span", { class: "progress", ...signed("bar/progress") }, scale(done, BUSY.reduce((sum, state) => sum + n(state), 0), all), say("{done} of {all}", { done: count(done), all: count(all) })) : null;
}

/** The open task that most others wait for, however far behind it they stand. */
function stopper(open) {
  const behind = new Map();
  for (const t of open) for (const id of t.needs) behind.set(id, [...(behind.get(id) ?? []), t.id]);
  let most = { n: 2 };
  for (const t of open) {
    if (t.state === "waiting" || !behind.has(t.id)) continue;
    const held = new Set();
    for (const queue = [t.id]; queue.length;) for (const id of behind.get(queue.pop()) ?? []) if (!held.has(id)) { held.add(id); queue.push(id); }
    if (held.size > most.n) most = { t, n: held.size };
  }
  return most.t && most;
}

/** All work on one board: new things, faults, second thoughts and tests, as a graph of what waits for what or as a list. The unfinished tasks are at hand; whatever is over comes from the server when one looks at it. */
export function tasks({ show, only = "", kind = "", of = "", tag = "", by = "", chain = "" }) {
  const all = amounts("tasks", undefined, { cluster: of || undefined, tag: tag || undefined }).filter(isWork), here = within(all), sizes = new Map(ORDER.map((name) => [name, sum(here.filter((r) => r.state === name))])), isCounted = here.length || of || tag;
  const n = (name) => (isCounted ? sizes.get(name) : state.counts.tasks?.[name]) ?? 0, total = ORDER.reduce((sum, name) => sum + n(name), 0), unfinished = total - n("done") - n("dropped");
  const ties = chainOf(chain), isAlone = only === "chain" && Boolean(ties), open = state.tasks.values().filter(isOpen).toArray(), view = show ?? (unfinished || of || isAlone ? "graph" : "list"), choice = isAlone || (only && only !== "chain") ? only : unfinished ? "open" : "all", isIn = (r) => choice === "all" || isAlone || (choice === "open" ? !OVER.includes(r.state) : r.state === choice);
  const key = JSON.stringify([choice, kind, of, tag, by, location.search]);
  if (key !== listOf) [listOf, shown] = [key, STEP];
  const lately = isPast() ? 0 : finishedHours().at(-1), held = stopper(open), bundle = of && bundles().find((one) => one.id === of), cluster = clusterChoice(of, { withKinds: false }), tags = tagChoice(tag), zone = zoneChoice(isAlone ? all : all.filter(isIn));
  const title = bundle ? titled(bundle) : state.zone ? say("Tasks of {zone}", { zone: zoneName(state.zone) }) : "Tasks", facts = [progress(n), state.zone && asOf(state.zone), !of && lately && say("{n} finished in the last hour", { n: lately }), !of && held && say("“{title}” holds up {tasks}", { title: link("task/" + held.t.id, taskName(held.t.id), { class: "ref" }), tasks: some(held.n, "task") })];
  if (!total) return [opening(title, facts, { cuts: (of || tag || state.zone) && [tags, cluster, zone] }), of || tag ? empty(all.length ? "Nothing fits this choice." : "Loading.") : blank("No tasks yet", "A task book brings them, together with what each one waits for. Tell the lead what you need, and it writes one.")];
  const states = { open: { name: "Unfinished", note: count(unfinished), tip: "All that is neither finished nor dropped" }, ...Object.fromEntries(ORDER.filter(n).map((s) => [s, { name: TASK[s], sign: s, note: count(n(s)), tip: SIGNS[s].says }])), all: { name: "Everything", note: count(total) }, ...(isAlone && { chain: { name: "This chain", note: count(ties.ids.length + 1), tip: "What comes before and after one task" } }) };
  return [
    opening(title, facts, {
      cuts: [isAlone ? null : partChoice("Kind", here.filter(isIn), "kind", kind, pick("kind"), (k) => KIND[k] ?? typeName("task", k), (k) => { const found = typesOf("task").find((one) => one.id === k); return found ? tellsOf(found).join(" ") : undefined; }), tags, cluster, zone], views: ["State", states, choice, (value) => refine({ only: value })], how: wayChoice(by, view === "graph" ? "zone" : "state"),
      side: [deed("graph", "Graph", () => refine({ show: "graph" }), { pressed: view === "graph" }), deed("list", "List", () => refine({ show: "list" }), { pressed: view === "list" })] }),
    ties ? chainBar({ ...ties, alone: isAlone }) : null,
    guarded("tasks as a " + view, () => (view === "graph" ? drawn : listed)({ open, choice, kind, of, tag, by, rows: here.filter((r) => isIn(r) && (!kind || r.type === kind)), chain: ties && { ...ties, alone: isAlone } })),
  ];
}

const fits = ({ choice, kind, tag }) => (one) => (choice === "all" || choice === "chain" || (choice === "open" ? isOpen(one) : one.state === choice)) && (!kind || one.type === kind) && (!tag || one.tags?.includes(tag)) && isWork(one);
/** What the server has to be asked for: what is over isn't at hand, nor which tasks belong to a cluster. */
function fetched(name, { choice, kind, of, tag, chain }, more) {
  const isWhole = ["all", "chain"].includes(choice) || (of && choice === "open");
  const result = use("tasks " + name, "tasks", { ...slice(), cluster: of || undefined, chain: choice === "chain" ? chain.id : undefined, type: kind || undefined, tag: tag || undefined, state: isWhole ? "all" : choice, ...more, limit: Math.min(500, more.limit) });
  return { ...result, data: result.data?.rows };
}
const note = (text) => h("p", { class: "empty", key: "note" }, text);
/** A picture has room for some hundred tasks. More than that show as the modules and zones that they belong to; when all belong to one, the most pressing ones do. That of a cluster shows what is finished as well. */
function drawn(asked) {
  const { open, choice, of, by, rows, chain } = asked, isAtHand = !of && (choice === "open" || (ORDER.includes(choice) && !OVER.includes(choice))), { data, ...wrong } = isAtHand ? { data: open } : fetched("in the graph", asked, { limit: LIMITS.tasks });
  if (!data) return lack(wrong, "tasks in the graph");
  const found = data.filter(of && choice === "open" ? fits({ ...asked, choice: "all" }) : fits(asked)), way = isWay(by) ? by : "zone";
  if (!found.length) return empty("Nothing fits this choice.");
  if (found.length <= LIMITS.cards) return graph(found, (some) => grouped(some, way), chain);
  const blocks = blocksOf(found, of, rows), all = Math.max(sum(rows), found.length);
  if (blocks.length > 1) return [note(say("{n} tasks as the modules and zones that they belong to. Open one to see its tasks.", { n: count(all) })), graph(blocks, (some) => [{ id: "all", tasks: some }])];
  const first = found.slice(0, LIMITS.cards);
  return [note(say("The {n} most pressing of {all}; the list has them all.", { n: count(first.length), all: some(all, "task") })), graph(first, (some) => grouped(some, way), chain)];
}

/** Open work in its groups, then finished work by its day, page by page. */
function listed(asked) {
  const { open, choice, kind, of, tag, by, chain } = asked, isOver = OVER.includes(choice), isAlone = choice === "chain", order = (t) => ORDER.indexOf(t.state), wanted = of ? fetched("of the cluster", { ...asked, choice: "open" }, { state: "open", limit: LIMITS.tasks }).data : undefined;
  const own = of ? new Set(wanted?.map((t) => t.id)) : isAlone ? new Set([chain.id, ...chain.ids]) : null, near = chain && !isAlone ? new Set([chain.id, ...chain.ids]) : null;
  const found = isOver ? [] : open.filter(fits({ ...asked, choice: ["all", "chain"].includes(choice) ? "open" : choice })).filter((t) => !own || own.has(t.id)).sort((a, b) => order(a) - order(b) || a.p - b.p || a.n - b.n), groups = grouped(found, isWay(by) ? by : "state"), isPlain = groups.length < 2 && choice !== "all";
  let left = shown;
  const body = groups.flatMap(({ id, title, href, note: size, tasks }) => {
    const part = tasks.slice(0, left), rows = part.map((t) => { const row = taskRow(t, { zone: !state.zone }); if (near && !near.has(t.id)) row.props.class += " far"; return row; });
    left -= part.length;
    return !part.length ? [] : isPlain ? rows : [stretch(title, { of: ORDER.includes(id) ? id : undefined, href, note: size }), rows];
  });
  const over = isOver || (["all", "chain"].includes(choice) && found.length <= shown) ? endless("finished tasks", "tasks", { ...slice(), cluster: of || undefined, chain: isAlone ? chain.id : undefined, type: kind || undefined, tag: tag || undefined, state: isOver ? choice : "done,dropped" }, {
    row: (one) => taskRow(one, { zone: !state.zone, tell: clock }), cursor: (one) => (one.finished ?? one.changed) + "." + one.n, wrap: byDay((one) => one.finished ?? one.changed), nothing: found.length ? null : "Nothing fits this choice." }) : null, more = state.counts.tasks?.open > LIMITS.tasks;
  return [isOver ? null : h("div", { class: "list", key: "list", flows: true }, body, found.length > shown ? h("button", { type: "button", class: "more-rows", key: "more", onclick: () => { shown += 2 * STEP; changed(); } }, say("Show more of {n}", { n: count(found.length - shown) })) : null,
    !found.length && !over ? empty(of && !wanted ? "Loading." : "Nothing fits this choice.") : null, more && found.length <= shown ? h("p", { class: "empty", key: "beyond" }, say("Here are the {n} most pressing ones; choose a zone or a cluster to see the others.", { n: count(LIMITS.tasks) })) : null), over];
}
