import { h } from "./dom.js";
import { explain } from "./legend.js";
import { learn } from "./say.js";
import { KNOT } from "./yarn.js";

learn({
  "A thread": "一条线", "One session, from its beginning to its end; bright while it works": "一个会话，从开始到结束；工作时明亮", "Being tested": "测试阶段", "This stretch of a thread was testing or merging": "线上的这一段在测试或合并",
  "How many worked": "工作人数", "The wider and brighter a zone, the more were at work in it": "分区的光带越宽越亮，当时工作的会话越多", "A finished task": "完成的任务", "A star where it was finished, as large as the task": "在完成的时刻亮起一颗星，大小表示任务大小",
  "Something broke": "出错", "A message in time": "一次消息", "From the thread of who said it to who heard it; short when it left the zone": "从说话者的线连到收到者的线；发往其他分区时只画一小段",
  "Its life": "任务历程", "What one has chosen, on the scale of time: gray while it waited, blue at work, golden in the test, and a point where it was done": "所选任务在时间轴上的历程：等待时为灰色，进行时为蓝色，测试时转为金色，完成处有一个圆点",
  "The hand": "时间指针", "The moment that is shown; pull it to another": "当前显示的时刻，可以拖动",
});
const picture = (...parts) => () => h("svg", { viewBox: "0 0 24 14", width: 24, height: 14, fill: "none", "stroke-width": 1.6, "stroke-linecap": "round" }, parts.map(([tag, props]) => h(tag, props)));
const thread = (from, to, color, more) => ["path", { d: `M${from} 7H${to}`, stroke: color, ...more }], diamond = (color) => ["path", { d: "M12 3.500 15.500 7 12 10.500 8.500 7Z", fill: color }];

/** What the wake draws besides the states and the models. */
explain({
  "line/thread": { draw: picture(thread(1, 23, "var(--ink)", { opacity: 0.7 })), name: "A thread", says: "One session, from its beginning to its end; bright while it works" },
  "line/tested": { draw: picture(thread(1, 9, "var(--ink)", { opacity: 0.5 }), thread(10, 23, "var(--good)", { "stroke-width": 2.4 })), name: "Being tested", says: "This stretch of a thread was testing or merging" },
  "line/crowd": { draw: picture(["path", { d: "M1 7Q8 6 12 2Q16 6 23 7Q16 8 12 12Q8 8 1 7Z", fill: "var(--soft)", opacity: 0.6 }]), name: "How many worked", says: "The wider and brighter a zone, the more were at work in it" },
  "mark/star": { draw: picture(["circle", { cx: 7, cy: 7, r: 1.800, fill: "var(--good)" }], ["circle", { cx: 16, cy: 7, r: 2.800, fill: "var(--good)" }]), name: "A finished task", says: "A star where it was finished, as large as the task" },
  "mark/broke": { draw: picture(diamond("var(--bad)")), name: "Something broke" },
  "line/said": { draw: picture(["path", { d: "M14 1Q8 7 14 13", stroke: "var(--soft)", "stroke-width": 1 }]), name: "A message in time", says: "From the thread of who said it to who heard it; short when it left the zone" },
  "mark/life": { draw: picture(thread(1, 6, "var(--soft)", { "stroke-width": 3 }), thread(8, 14, "var(--ai)", { "stroke-width": 3 }), ["circle", { cx: 20, cy: 7, r: 3, fill: "var(--good-area)" }]), name: "Its life", says: "What one has chosen, on the scale of time: gray while it waited, blue at work, golden in the test, and a point where it was done" },
  "mark/hand": { draw: picture(["path", { d: "M12 0V10", stroke: "var(--ink)" }], ["circle", { cx: 12, cy: 11, r: 2.600, fill: "var(--ink)" }]), name: "The hand", says: "The moment that is shown; pull it to another" },
});

/** The names of all signs that stand between two seconds of the record, in SLOT or in all zones. */
export function signsBetween({ yarn, view }, from, to, slot) {
  const isAll = slot === undefined, seen = new Set(["mark/hand"]), kinds = new Set();
  for (const knot of yarn.knots) if (knot[0] > from && knot[0] <= to && (isAll || knot[1] === slot)) kinds.add(knot[4]);
  if (yarn.streams.threads.size) seen.add(isAll && view.solid > 0.3 ? "line/crowd" : "line/thread");
  if (kinds.has(KNOT.done)) seen.add("mark/star");
  if (kinds.has(KNOT.broke) || (isAll && yarn.film.troubles.some((one) => one.second > from))) seen.add("mark/broke");
  if (!isAll && kinds.has(KNOT.handed)) seen.add("line/tested");
  if (yarn.weft.some((row) => row[0] > from && row[0] <= to)) seen.add("line/said");
  return seen;
}
