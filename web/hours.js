import { h } from "./dom.js";
import { explain } from "./legend.js";
import { isPhone } from "./pane.js";
import { learn, t } from "./say.js";
import { changed, present } from "./store.js";
import { clock, count, day, listing, span, when } from "./words.js";

learn({
  "On one clock": "时间分布", Now: "现在", "How the time was spent": "时间构成", "Each part of the bar is a share of the whole time": "每一段的长度是它占全部时间的比例", "How much in which stretch of time": "每段时间的用量", "Its color says what was going on": "颜色表示当时在做什么",
  "How full its context was": "上下文占用", "At the dashed line a fresh session takes over": "到达虚线时交接给新会话", "Sent and received": "收发的消息", "Filled marks were sent, open ones received; a number stands for several": "实心为发出，空心为收到，数字表示有多条",
});
const sample = (...items) => () => h("svg", { class: "hours sample", viewBox: "0 0 28 16", width: 28, height: 16 }, items);
explain({
  "bar/shares": { draw: sample(h("path", { class: "soft", d: "M0 5h12v6H0z" }), h("path", { class: "ai", d: "M13 5h9v6h-9z" }), h("path", { class: "good", d: "M23 5h5v6h-5z" })), name: "How the time was spent", says: "Each part of the bar is a share of the whole time" },
  "bar/hours": { draw: sample(h("path", { class: "ai", d: "M2 15V8h4v7zM8 15V3h4v12zM14 15V6h4v9z" }), h("path", { class: "warn", d: "M20 15v-5h4v5z" })), name: "How much in which stretch of time", says: "Its color says what was going on" },
  "line/context": { draw: sample(h("path", { class: "curve", d: "M0 14C12 14 10 4 18 4V12L28 7" }), h("path", { class: "limit", d: "M0 2H28" })), name: "How full its context was", says: "At the dashed line a fresh session takes over" },
  "mark/mail": { draw: sample(h("circle", { cx: 8, cy: 8, r: 4, class: "ai" }), h("circle", { cx: 20, cy: 8, r: 3.3, class: "open" })), name: "Sent and received", says: "Filled marks were sent, open ones received; a number stands for several" }
});

export const stretch = (from, to) => t("{from} to {to}", { from: when(from, present()), to: day(from) === day(to) ? clock(to) : when(to, present()) });
const MINUTE = 60_000, CELLS = 90, STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1440, 2880].map(n => n * MINUTE);
/** Round times of the clock between FROM and TO, about five of them, clear of the times at both ends. */
export function ticks(from, to) {
  const step = STEPS.find(one => (to - from) / one <= 5) ?? STEPS.at(-1) * Math.ceil((to - from) / STEPS.at(-1) / 5), offset = new Date(from).getTimezoneOffset() * MINUTE, found = [];
  for (let at = Math.ceil((from - offset) / step) * step + offset; at < to; at += step) if ((at - from) / (to - from) > (day(from) === day(present()) ? .1 : .2) && (at - from) / (to - from) < .88) found.push(at);
  return found;
}
/** What ran at the same time lies in rows of its own, and a row is used again as soon as it is free. */
export function packed(items) {
  const free = [];
  return items.toSorted((a, b) => a.at - b.at).map(one => { let row = free.findIndex(end => end <= one.at); if (row < 0) row = free.length; free[row] = one.end; return { ...one, row }; });
}
/** Amounts {at, end, n, tone} in N equal stretches, those of one tone together: what went on for a while counts in each stretch by its share. */
export function cells(list, from, to, n = CELLS) {
  const step = Math.max(1, to - from) / n, found = Array.from({ length: n }, () => new Map());
  for (const { at, end = at, n: amount, tone } of list) {
    const first = Math.max(0, Math.min(n - 1, Math.floor((at - from) / step))), last = Math.max(first, Math.min(n - 1, Math.ceil((end - from) / step) - 1));
    for (let i = first; i <= last; i++) {
      const share = first === last ? 1 : (Math.min(end, from + (i + 1) * step) - Math.max(at, from + i * step)) / (Math.min(end, to) - Math.max(at, from));
      if (share > 0) found[i].set(tone, (found[i].get(tone) ?? 0) + amount * share);
    }
  }
  return found;
}

const TALL = 100;
function columns(list, { from, to, format }) {
  const all = cells(list, from, to), sums = all.map(cell => cell.values().reduce((a, b) => a + b, 0)), top = Math.max(...sums) || 1, areas = new Map(), base = Array(all.length).fill(0);
  for (const [i, cell] of all.entries()) for (const [tone, n] of cell) { const low = TALL * (1 - base[i] / top), high = TALL * (1 - (base[i] += n) / top); areas.set(tone, (areas.get(tone) ?? "") + `M${i + .14} ${low.toFixed(1)}V${high.toFixed(1)}H${i + .86}V${low.toFixed(1)}z`); }
  return { high: 48, sign: "bar/hours", say: share => { const n = sums[Math.min(all.length - 1, Math.floor(share * all.length))]; return n ? format(n) : ""; },
    drawn: h("svg", { viewBox: `0 0 ${all.length} ${TALL}`, preserveAspectRatio: "none", "aria-hidden": "true" }, [...areas].map(([tone, d]) => h("path", { key: tone, class: tone, d }))) };
}
function curve(points, { from, to, limit, format }) {
  const x = at => (100 * (at - from) / Math.max(1, to - from)).toFixed(2), y = n => (TALL * (1 - Math.max(0, Math.min(100, n)) / 100)).toFixed(1), own = points.filter(p => p.at >= from && p.at <= to), last = own.at(-1);
  const d = own.map((p, i) => (i ? "L" : "M") + x(p.at) + " " + y(p.n)).join("");
  return { high: 48, sign: "line/context", say: share => { const p = own.findLast(p => p.at <= from + share * (to - from)); return p ? format(p.n) : ""; }, drawn: own.length > 0 && [
    h("svg", { key: "curve", viewBox: "0 0 100 " + TALL, preserveAspectRatio: "none", "aria-hidden": "true" }, limit && h("path", { class: "limit", d: `M0 ${y(limit)}H100` }), own.length > 1 && h("path", { class: "below", d: d + `V${TALL}H${x(own[0].at)}z` }), h("path", { class: "curve", d: own.length > 1 ? d : d + "h.1" })),
    h("i", { key: "last", class: "hours-last", style: `left: ${x(last.at)}%; top: ${y(last.n)}%` })] };
}
let opened;
/** Single things on the clock, {at, tone, told, href, sign}. Those that stand too near to each other become one with their number, which opens as a list. */
function marks(list, { id, from, to }) {
  const SLOTS = isPhone() ? 13 : 24, groups = []; // whatever one points at has 24 px, beside its place, too
  for (const one of list.toSorted((a, b) => a.at - b.at)) {
    const at = Math.max(.012, Math.min(.988, (one.at - from) / Math.max(1, to - from)));
    if (!groups.length || at - groups.at(-1).at >= 1 / SLOTS) groups.push({ at, list: [] });
    groups.at(-1).list.push(one);
  }
  const link = (one, more, ...words) => h(one.href ? "a" : "span", { key: one.key, href: one.href, ...more }, words);
  return { high: 28, sign: list.some(one => !one.sign) ? "mark/mail" : null, drawn: groups.map(({ at, list }) => {
    const first = list[0], style = `left: ${(100 * at).toFixed(2)}%`, tones = new Set(list.map(one => one.tone)), tone = tones.size === 1 ? first.tone : tones.has("bad") ? "bad" : "mixed", tip = listing([list.length > 1 && count(list.length), clock(first.at, true), first.told]);
    if (list.length === 1) return link(first, { class: "hours-mark " + tone, style, tip, "aria-label": tip, tabindex: 0 }, first.sign ?? h("i"));
    const own = "marks-" + (id + "-" + first.key).replace(/\W+/g, "-");
    return [h("button", { key: "of " + first.key, type: "button", class: "hours-mark many " + tone, style, tip, "aria-label": tip, popovertarget: own, "aria-haspopup": "dialog" }, count(list.length)),
      h("div", { key: "list " + first.key, id: own, class: "menu day-list", popover: "auto", role: "dialog", "aria-label": tip, tabindex: -1, autofocus: true, ontoggle: event => { if (event.newState === "open") opened = own; else if (opened === own) opened = undefined; changed(); } },
        opened === own && list.map(one => link(one, {}, h("time", null, clock(one.at, true)), h("span", null, one.told))))];
  }) };
}
function bars(list, { from, to }) {
  const all = packed(list.map(one => ({ ...one, at: Math.max(from, one.at), end: Math.max(one.at + 1, Math.min(to, one.end ?? to)) })).filter(one => one.at < to)), place = at => 100 * (at - from) / Math.max(1, to - from), rows = 1 + Math.max(0, ...all.map(one => one.row));
  return { high: 28 * rows, drawn: all.map(one => h(one.href ? "a" : "span", { key: one.key, class: "hours-bar " + one.tone, href: one.href, tip: one.told, style: `left: ${place(one.at).toFixed(2)}%; width: calc(${(place(one.end) - place(one.at)).toFixed(2)}% - 2px); top: ${28 * one.row}px` }, h("span", null, one.name))) };
}
const KINDS = { columns, curve, marks, bars };
/** With fewer things than this a row says nothing that a figure doesn't say better. */
const LEAST = { columns: 3, curve: 3, bars: 2, marks: 1 };

/** What the whole time went into, as one bar, with the name and the length of each part: PARTS are {name, ms, tone}. A single part has nothing to share. */
export function shares(name, parts, tip) {
  const sum = parts.reduce((n, one) => n + one.ms, 0), all = parts.filter(one => one.ms > sum / 200); // what is thinner than a hair changes nobody's mind
  return all.length > 1 && h("div", { class: "hours-row shares", key: "shares" }, h("div", { class: "hours-name", tip }, h("span", null, t(name)), h("b", null, span(sum))),
    h("div", { class: "share-parts" }, h("div", { class: "share-bar", "data-sign": "bar/shares", "aria-hidden": "true" }, all.map(one => h("i", { key: one.name, class: one.tone, style: "flex-grow:" + Math.round(one.ms) }))),
      h("p", null, all.map(one => h("span", { key: one.name }, h("i", { class: one.tone }), t(one.name), " ", h("b", null, span(one.ms)))))));
}

/**
 * What went on, on one clock: ROWS lie below each other and share their times. A row is {key, name, value, tip} and what it shows: columns {at, n, tone}, a curve {at, n}, marks
 * or bars. One pointer goes through all of them and says below what each had at that moment.
 */
export function hours({ id, from, to, isOver, rows }) {
  const own = rows.filter(row => row && row.list.length >= LEAST[row.kind]).map(row => ({ ...row, ...KINDS[row.kind](row.list, { id, from, to, format: count, ...row }) }));
  if (to <= from || own.reduce((n, row) => n + row.list.length, 0) < 3) return null;
  const x = at => `left: ${(100 * (at - from) / (to - from)).toFixed(2)}%`, high = own.reduce((n, row) => n + row.high + 12, -12);
  const point = (node, share) => {
    const at = Math.max(0, Math.min(.9999, share)), words = listing([when(from + at * (to - from), present()), ...own.map(row => { const said = row.say?.(at); return said && row.name + " " + said; })]);
    node.at = at;
    node.style.setProperty("--at", (100 * at).toFixed(2) + "%");
    node.setAttribute("aria-valuenow", Math.round(100 * at));
    node.setAttribute("aria-valuetext", words);
    node.lastChild.textContent = words;
    node.lastChild.style.translate = -100 * at + "%";
  };
  const leave = event => { event.currentTarget.style.removeProperty("--at"); };
  return h("figure", { class: "hours", key: "hours " + id, "aria-label": t("On one clock") },
    own.map(row => h("div", { class: "hours-row", key: row.key }, h("div", { class: "hours-name", tip: row.tip }, h("span", null, t(row.name)), row.value && h("b", null, row.value)), h("div", { class: "hours-room of-" + row.kind, style: `height: ${row.high}px`, "data-sign": row.sign }, row.drawn))),
    h("div", { class: "hours-hand", key: "hand", style: `height: ${high}px`, tabindex: 0, role: "slider", "aria-label": t("On one clock"), "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": 0,
      onpointermove: event => { const box = event.currentTarget.getBoundingClientRect(); point(event.currentTarget, (event.clientX - box.left) / box.width); }, onpointerleave: leave, onblur: leave, onfocus: event => point(event.currentTarget, 0),
      onkeydown: event => { const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]; if (step) { event.preventDefault(); point(event.currentTarget, (event.currentTarget.at ?? 0) + step / CELLS); } } }, h("span", { memo: true })),
    h("div", { class: "hours-clock", key: "clock" }, h("time", null, when(from, present())), ticks(from, to).map(at => h("time", { key: at, class: "tick", style: x(at) }, clock(at) === "00:00" ? day(at) : clock(at))), h("time", null, isOver ? day(from) === day(to) ? clock(to) : when(to, present()) : t("Now"))));
}
