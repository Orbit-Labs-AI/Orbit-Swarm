import { h } from "./dom.js";
import { explain } from "./legend.js";
import { learn } from "./say.js";

learn({ "How far it is": "进度", "Tall marks are done, middle ones under way, short ones still wait": "长刻度为已完成，中等刻度为进行中，短刻度为尚未开始" });
explain({ "bar/progress": { draw: () => progress(3, 2, 7, 28), name: "How far it is", says: "Tall marks are done, middle ones under way, short ones still wait" } });

const STEPS = [8, 4], TALL = 12;

/** Whole marks for DONE, BUSY and what is left: N of them for ALL tasks. What there is gets one mark at least; the largest part gives it. */
function dealt(parts, n) {
  const all = parts.reduce((a, b) => a + b, 0), exact = parts.map((part) => (part / all) * n), own = exact.map((part, i) => (parts[i] ? Math.max(1, Math.floor(part)) : 0));
  for (let left = n - own.reduce((a, b) => a + b, 0); left; left -= Math.sign(left)) {
    const gaps = exact.map((part, i) => (parts[i] && (left > 0 || own[i] > 1) ? (part - own[i]) * Math.sign(left) : -Infinity));
    own[gaps.indexOf(Math.max(...gaps))] += Math.sign(left);
  }
  return own;
}

/** How the scale is divided: a mark for every task while they fit into ROOM, and after that as many marks as fit. */
export function marks(done, busy, all, room = 112) {
  const step = STEPS.find((step) => step * all <= room) ?? STEPS.at(-1), [gold, blue, rest] = dealt([done, busy, all - done - busy], Math.min(all, Math.floor(room / step)));
  return { done: gold, busy: blue, rest, step };
}

/** How far some tasks are, as the scale of an instrument, as wide as its marks: tall ones are done, middle ones under way, the short ones wait. Height says it, and color says it again. */
export function progress(done, busy, all, room = 112) {
  if (!all) return null;
  const own = marks(done, busy, all, room), width = (own.done + own.busy + own.rest - 1) * own.step + 2, line = (from, n, height) => Array.from({ length: n }, (_, i) => `M${(from + i) * own.step + 1} ${TALL}v-${height}`).join("");
  return h("svg", { class: "scale", width, height: TALL, viewBox: `0 0 ${width} ${TALL}`, "aria-hidden": "true" },
    h("path", { class: "done", d: line(0, own.done, TALL) }), h("path", { class: "busy", d: line(own.done, own.busy, 8) }), h("path", { d: line(own.done + own.busy, own.rest, 4) }));
}
