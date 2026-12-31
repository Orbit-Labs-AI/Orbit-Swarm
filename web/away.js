import { act, mayAct } from "./act.js";
import { deed, deeds } from "./deed.js";
import { h } from "./dom.js";
import { openNotices } from "./mine.js";
import { hrefOf } from "./parts.js";
import { learn, t, translated } from "./say.js";
import { headingOf } from "./answer.js";
import { ask, changed, isPast, state, taskAt } from "./store.js";
import { go, titleOf } from "./tell.js";
import { count, listing, money, span } from "./words.js";

learn({
  "Since you were here": "你不在的时候", "Absent for {span}": "你离开了 {span}", "waiting for you": "待你处理", "decided without you": "未等你就已决定", "still broken": "仍有问题", "points done": "条需求完成", spent: "花费", "Replay it in the sky": "在星图上补看", "I have seen it": "已看过", "and {n} more": "另有{n}项",
  "{done} of {all} points": "{done} / {all} 条", "{n} without a price": "{n} 项没有价格", "nobody answered in time": "没有及时答复", "by a rule of yours": "按你的规则", "by your deputy": "由代你的人决定", "by whoever leads there": "由负责人决定"
});

/** What happened between his last look and this one. It is asked for once and stays as it was then: what comes in while he reads belongs to the next time. */
let summary, opened;
const MOST = 5;
const HOW = { silence: "nobody answered in time", standing: "by a rule of yours", deputy: "by your deputy", below: "by whoever leads there" };
async function fetchOnce(from) {
  const own = (summary = { from });
  try {
    const data = await ask("away", { since: from }, { fresh: true }), waiting = openNotices().filter(({ at }) => at <= data.to).map(({ id }) => id); // the same that the rail counts
    own.data = { ...data, waiting: waiting.slice(0, MOST), more: { ...data.more, waiting: Math.max(0, waiting.length - MOST) } };
  } catch (error) { own.isGone = true; console.error("away", error); }
  if (summary === own) changed();
}
function close() {
  const { watermark } = summary.data;
  summary.isGone = true;
  changed();
  void act("away.seen", { to: watermark }, {});
}
const FIGURES = {
  waiting: { name: "waiting for you", tone: "warn", n: (d) => d.waiting.length + d.more.waiting },
  without: { name: "decided without you", tone: "ai", n: (d) => d.without.length + (d.more?.without ?? 0) },
  wrong: { name: "still broken", tone: "bad", n: (d) => d.wrong.length + (d.more?.wrong ?? 0) }, done: { name: "points done", tone: "good", n: (d) => d.done.reduce((n, one) => n + one.points, 0) }
};
const entry = (id, tab, title) => h("a", { class: "word", href: location.search + "#/notices?" + new URLSearchParams({ ...(tab && { tab }), item: String(id) }) }, title);
/** The few lines behind a figure. */
const lines = (d, id) => h("ul", { class: "away-lines", key: id }, (id === "waiting" ? d.waiting.map((n) => state.notices?.find((one) => one.id === n)).filter(Boolean).map((one) => h("li", { key: one.id }, entry(one.id, one.state === "open" ? undefined : "done", headingOf(one))))
  : id === "without" ? d.without.map((one) => h("li", { key: one.id }, entry(one.id, "done", translated(one.title)), h("span", { class: "soft" }, listing([one.choice, t(HOW[one.how] ?? "")]))))
  : id === "wrong" ? d.wrong.map((one) => h("li", { key: one.ref }, h("a", { href: hrefOf(one.ref) }, translated(one.title))))
  : d.done.map((one) => { const task = taskAt(one.request); return h("li", { key: one.request }, go("task/" + (task?.id ?? one.request), titleOf(task)), h("span", { class: "soft" }, t("{done} of {all} points", { done: count(one.points), all: count(one.of) }))); })), d.more?.[id] > 0 && h("li", { key: "more", class: "soft" }, t("and {n} more", { n: count(d.more[id]) })));

/** Beside the name of the place, and on the overview above what waits for him, as soon as he comes back after two hours: how long, what waits for him, what was decided without him, what is still broken, what is done and what it cost. */
export function awaySummary() {
  if (!state.away || isPast() || !mayAct()) return null;
  if (summary?.from !== state.away.from) void fetchOnce(state.away.from);
  const { data: d, isGone } = summary;
  if (!d || isGone) return null;
  const figure = (id) => { const { name, tone, n } = FIGURES[id], own = n(d); return own > 0 && h("button", { key: id, type: "button", class: "away-figure " + tone, "aria-expanded": String(opened === id), onclick: () => { opened = opened === id ? undefined : id; changed(); } }, h("b", null, count(own)), " ", t(name)); };
  return h("section", { class: "away", key: "away", "aria-label": t("Since you were here") }, h("p", null, h("b", null, t("Absent for {span}", { span: span(d.to - d.from) })), Object.keys(FIGURES).map(figure), d.spent?.cost > 0 && h("span", { class: "away-figure", tip: d.spent.unpriced > 0 ? t("{n} without a price", { n: count(d.spent.unpriced) }) : null }, h("b", null, money(d.spent.cost)), " ", t("spent"))),
    h("a", { class: "button quiet-one", href: `${location.search}#/overview?since=${d.from}&until=${d.to}` }, t("Replay it in the sky")), deeds(deed("close", "I have seen it", close)), opened && FIGURES[opened].n(d) > 0 && lines(d, opened));
}
