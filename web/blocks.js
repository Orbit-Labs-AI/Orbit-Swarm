import { bundles, doneOf, sum } from "./parted.js";
import { hrefOf, titled, zoneName } from "./parts.js";
import { choose, step } from "./route.js";
import { BUSY } from "./work.js";

/** The state of what stands for many tasks: that of the ones which move, then of those that could. */
const stateOf = ({ done, busy, all }, tasks) => (busy ? "doing" : done === all ? "done" : tasks.some((one) => one.state === "ready") ? "ready" : tasks.some((one) => one.state === "held") ? "held" : "waiting");

/** Takes out what closes a circle: the tasks of two modules may wait for each other's, and the picture has only one direction. */
function straighten(blocks) {
  const seen = new Set(), way = new Set();
  const visit = (one) => {
    if (seen.has(one.id)) return;
    seen.add(one.id);
    way.add(one.id);
    one.needs = one.needs.filter((id) => !way.has(id));
    for (const id of one.needs) visit(blocks.get(id));
    way.delete(one.id);
  };
  for (const one of blocks.values()) visit(one);
}

/**
 * More TASKS than one picture can hold, as the modules and zones that they belong to, which is one card for each: {far, open, title, href} beside what every card has. Two of them are tied where
 * a task of one waits for a task of the other. A module inside OF counts for itself, and of nested ones the outermost. ROWS (parted.js) are the numbers of all tasks that the view shows,
 * by zone and state: the server doesn't bring every task of a long record, and a zone without one at hand has its card as well.
 */
export function blocksOf(tasks, of, rows) {
  const modules = new Map(bundles().filter((one) => one.type === "module").map((one) => [one.id, one])), at = new Map(), blocks = new Map(), byZone = Map.groupBy(rows, (row) => row.zone ?? ""), met = new Set(tasks.map((one) => one.zone ?? ""));
  const blockOf = (id) => blocks.get(id) ?? blocks.set(id, { id, n: blocks.size, tasks: [], needs: [] }).get(id);
  for (const one of tasks) {
    let own;
    for (let id = one.parent; id && id !== of && modules.has(id); id = modules.get(id).parent) own = id;
    const block = blockOf(own ? "task/" + own : "zone/" + (one.zone ?? ""));
    block.tasks.push(one);
    at.set(one.id, block.id);
  }
  for (const zone of byZone.keys()) if (!met.has(zone)) blockOf("zone/" + zone);
  for (const block of blocks.values()) {
    const id = block.id.slice(5), own = byZone.get(id) ?? [], n = (...states) => sum(own.filter((row) => states.includes(row.state)));
    block.needs = [...new Set(block.tasks.flatMap((one) => one.needs.map((other) => at.get(other))).filter((key) => key && key !== block.id))];
    Object.assign(block, block.id.startsWith("task/") ? { title: titled(modules.get(id)), href: hrefOf("task/" + id), far: doneOf(modules.get(id)), open: () => step({ of: id, chain: undefined }) }
      : { title: zoneName(id), far: { done: n("done"), busy: n(...BUSY), all: sum(own) - n("dropped") }, open: () => choose({ zone: id }, { keep: true }) });
    block.state = stateOf(block.far, block.tasks);
  }
  straighten(blocks);
  return [...blocks.values()];
}
