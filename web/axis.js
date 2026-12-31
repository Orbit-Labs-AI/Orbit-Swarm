import { h } from "./dom.js";
import { learn, t } from "./say.js";
import { fold } from "./tell.js";
import { clock, count, day, exact } from "./words.js";

learn({ "{n} earlier ones": "更早的 {n} 条" });

/** The arrows lead from knot to knot, Home and End to the first and the last one. */
function walk(event) {
  const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[event.key], all = [...event.currentTarget.querySelectorAll("a.knot")], at = all.indexOf(event.target);
  if (!step || at < 0 || event.altKey || event.metaKey || event.ctrlKey) return;
  event.preventDefault();
  all[Math.min(all.length - 1, Math.max(0, at + step))]?.focus();
}
const step = ({ key, at, knot, href, who, name, tone, told }) => h("li", { key, id: key, class: "step" }, h("time", { tip: exact(at) }, clock(at)),
  h(href ? "a" : "span", { class: "knot", key: "knot", href, tip: who, "aria-label": href && who }, knot), h("b", { class: "step-name " + (tone ?? ""), key: "name" }, name), h("div", { class: "copy", key: "copy" }, told));

/** What happened, one below the other on one line: when, the sign of who did it, what it was and what came of it. Of very many the last ones stand there. What is still going on begins with the newest (isLive). */
export function steps(rows, { most = 14, isLive = false } = {}) {
  const isLong = new Set(rows.map(row => day(row.at))).size > 1, list = part => h("ol", { class: isLive ? "axis live" : "axis", key: "list", onkeydown: walk }, part.map((row, i) => [isLong && day(row.at) !== day(part[i - 1]?.at ?? 0) && h("li", { class: "step-day", key: "day " + row.at }, day(row.at)), step(row)]));
  const rest = rows.length - most, earlier = (part) => fold(t("{n} earlier ones", { n: count(rest) }), list(part), { key: "earlier", cls: "rest" });
  if (rest < 3) return list(isLive ? rows.toReversed() : rows);
  return isLive ? [list(rows.slice(rest).reverse()), earlier(rows.slice(0, rest).reverse())] : [earlier(rows.slice(0, rest)), list(rows.slice(rest))];
}
