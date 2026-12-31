import { asked, conditions } from "./conditions.js";
import { deed } from "./deed.js";
import { h } from "./dom.js";
import { sign } from "./icons.js";
import { empty, zoneName } from "./parts.js";
import { deciderOf, hasRounds, limitsOf, loopOf, roundsChart } from "./rounds.js";
import { learn, t } from "./say.js";
import { present, scope, use } from "./store.js";
import { taskDeeds } from "./task-acts.js";
import { near, partsOf, proven } from "./task-page.js";
import { columns, sums, tells, titleOf } from "./tell.js";
import { count, listing, money, percent, span, TASK, when } from "./words.js";
import { BUSY, isWork, WEIGHT } from "./work.js";

learn({
  Module: "模块", "Coordinator {name}": "协调员{name}", Progress: "进度", "Large tasks count more than small ones": "大任务比小任务计得多", Round: "轮次", Due: "截止", "Its tasks": "它的任务", "Show them in the picture": "在关系图中查看",
  "Done, in progress and still to do, the large tasks counting more": "已完成、进行中和未开始各占多少，按任务规模加权", "No tasks yet.": "暂无任务。",
});
const ORDER = ["held", "doing", "verify", "landing", "ready", "waiting", "done", "dropped"];

/** How far a module is by the weight of its tasks: {done, busy, all}, and by their number. */
export function weighed(parts) {
  const own = parts.filter((one) => one.state !== "dropped"), sum = (list) => list.reduce((n, one) => n + WEIGHT(one), 0), done = own.filter((one) => one.state === "done");
  return { done: sum(done), busy: sum(own.filter((one) => BUSY.includes(one.state))), all: sum(own), n: own.length, finished: done.length };
}

/** A module on one screen: what it is for and how far it is, then its rounds and what still has to hold beside its tasks. */
export function modulePage(task) {
  const { data } = use("parts of a module", "tasks", { module: task.id, period: scope().period, state: "all", limit: 300 }), parts = data?.rows.filter((one) => isWork(one) && one.id !== task.id).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.n - b.n), far = weighed(parts ?? []);
  const { rounds = [], related = [], edges = [], outgoing = [] } = task, list = proven(task), { most, due, budget } = limitsOf(task), began = Math.min(...(parts ?? []).map((one) => one.started ?? Infinity)), end = task.finished ?? present(), coord = deciderOf(task), by = new Map(related.map((one) => [one.id, one]));
  const cost = task.spent?.cost ?? task.cost ?? rounds.reduce((sum, one) => sum + (one.cost ?? 0), 0), share = (n) => (100 * n / (far.all || 1)).toFixed(2) + "%", ties = (ids) => ids.map((id) => by.get(id)).filter(Boolean).map((one) => ({ key: one.id, one }));
  return {
    facts: [sign(task.state), listing([TASK[task.state], t("Module"), task.zone && zoneName(task.zone), coord && t("Coordinator {name}", { name: coord })])], title: titleOf(task),
    tools: [taskDeeds(task), deed("graph", "Show them in the picture", undefined, { href: `${location.search}#/tasks?show=graph&of=${encodeURIComponent(task.id)}` })],
    body: [
      (task.spec?.words ?? task.why) && h("div", { class: "result", key: "goal" }, tells(task.spec?.words ?? task.why, { room: 220 })),
      sums([far.all > 0 && ["Progress", percent(far.done / far.all), t("Large tasks count more than small ones")], parts?.length > 0 && ["Tasks", count(far.finished) + " / " + count(far.n)], rounds.length > 0 && ["Round", most > 1 ? count(rounds.length) + " / " + count(most) : count(rounds.length)],
        Number.isFinite(began) && [task.finished ? "Took" : "So far", span(end - began)], cost > 0 && ["Cost", money(cost) + (budget?.cost ? " / " + money(budget.cost) : ""), t("At the prices of the API")], due && !task.finished && ["Due", when(due, present())]]),
      far.all > 0 && h("div", { class: "far-bar", key: "far", role: "img", "aria-label": percent(far.done / far.all), tip: t("Done, in progress and still to do, the large tasks counting more") }, h("i", { class: "good", style: "width: " + share(far.done) }), h("i", { class: "ai", style: "width: " + share(far.busy) })),
      columns("module/" + task.id, [
        ["Rounds", hasRounds(task) && roundsChart(task), 9 + rounds.length, loopOf(task), 0, "rounds"],
        ["Its tasks", !parts ? empty("Loading.") : parts.length ? partsOf(parts) : empty("No tasks yet."), 1.5 * Math.min(13, task.children?.length ?? 6), parts && count(parts.length), 1, "tasks"],
        ["Done when", list.length > 0 && conditions(list), 2 * list.length, asked(list), 0, "checks"],
        ["Needed first", edges.length > 0 && near(ties(edges.map((one) => one.needs))), 1.5 * edges.length, count(edges.length), 1, "needs"], ["Waited for it", outgoing.length > 0 && near(ties(outgoing.map((one) => one.id))), 1.5 * outgoing.length, count(outgoing.length), 1, "after"]
      ])
    ]
  };
}
