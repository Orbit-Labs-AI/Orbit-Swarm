import { h } from "./dom.js";
import { signed } from "./legend.js";
import { hrefOf, select, taskName, zoneName } from "./parts.js";
import { bundles, doneOf } from "./parted.js";
import { refine } from "./route.js";
import { learn, t } from "./say.js";
import { progress } from "./scale.js";
import { count, TASK } from "./words.js";

learn({
  "Group by": "分组", "By zone": "按分区", "By module": "按模块", "By agent": "按 Agent", "By state": "按状态", "who is responsible": "谁负责", "what it is a part of": "属于哪件大事", "who is at it": "谁在做", "how far it is": "做到哪一步",
  "What stands together in the picture and in the list. The tasks stay the same.": "决定关系图和列表里哪些任务排在一起，任务本身不变。", "Part of nothing larger": "不属于任何模块", "Nobody yet": "尚无人处理", "{done} of {all}": "{done} / {all}",
});
export const ORDER = Object.keys(TASK);
const lastly = (a, b) => (a === "") - (b === "");
/**
 * The ways to look at the same tasks: what those that stand together have in common, what that is called, the page that it leads to, and how much of it is done. `sort` puts
 * the groups in order; without one they come as their first task does, and what belongs to none of them comes last.
 */
const WAYS = {
  zone: { name: "By zone", says: "who is responsible", of: (one) => one.zone ?? "", title: zoneName },
  module: { name: "By module", says: "what it is a part of", of: (one) => one.parent ?? "", title: (id) => (id ? taskName(id) : t("Part of nothing larger")), ref: "task/", far: (id) => { const own = bundles().find((one) => one.id === id); return own && doneOf(own); } },
  agent: { name: "By agent", says: "who is at it", of: (one) => one.owner ?? "", title: (id) => id || t("Nobody yet"), ref: "session/" },
  state: { name: "By state", says: "how far it is", of: (one) => one.state, title: (id) => TASK[id], sort: (a, b) => ORDER.indexOf(a) - ORDER.indexOf(b) },
};
export const isWay = (by) => Object.hasOwn(WAYS, by);

/** TASKS in the groups of one way: [{id, title, href, note, tasks}]. The note says how much of a module is done, otherwise how many stand here. */
export function grouped(tasks, by) {
  const way = WAYS[by], all = [...Map.groupBy(tasks, way.of)].sort(([a], [b]) => way.sort?.(a, b) ?? lastly(a, b));
  return all.map(([id, own]) => {
    const far = way.far?.(id);
    return { id, title: way.title(id), href: way.ref && id ? hrefOf(way.ref + id) : null, tasks: own, note: far ? h("small", { class: "far-it-is", ...signed("bar/progress") }, progress(far.done, far.busy, far.all, 56), t("{done} of {all}", { done: count(far.done), all: count(far.all) })) : h("small", null, count(own.length)) };
  });
}
/** What one chooses the way with. FALLBACK is the one that holds as long as the address names none. */
export const wayChoice = (by, fallback) =>
  select("Group by", Object.fromEntries(Object.entries(WAYS).map(([id, { name, says }]) => [id, { name, shown: t(name), note: t(says) }])), isWay(by) ? by : fallback, (id) => refine({ by: id === fallback ? undefined : id }), { tip: t("What stands together in the picture and in the list. The tasks stay the same.") });
