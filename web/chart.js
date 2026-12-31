import { h } from "./dom.js";
import { explain } from "./legend.js";
import { wideOf } from "./pen.js";
import { refine } from "./route.js";
import { learn, t } from "./say.js";
import { changed } from "./store.js";
import { clock, count, day, percent, span } from "./words.js";

learn({
  End: "结束", "Share of the whole": "占比", Observations: "记录数", "Strength of a field": "色块深浅", "Column of parts": "分段柱",
  "Drag to zoom. Use the arrow keys to inspect a time.": "拖动放大，方向键逐点查看。", "{low} to {high}: {n} observations": "{low}至{high}：{n}次", "Show or hide {line}": "显示或隐藏{line}",
  "A gap means no reading was recorded.": "断开的地方没有记录。", "Its height is the sum of a stretch of time, its colors are the parts.": "柱高是这段时间的总量，颜色是各部分。",
  "Bar height counts how many observations fall in this range.": "柱高表示落在这一区间的记录数。", "The longest bar is the largest part; the figures at its right say how much that is.": "最长的一条是最大的部分，右侧是数值和占比。",
  "The stronger the field, the more happened in that time; an empty one has no record.": "颜色越深，这段时间发生得越多；空白处没有记录。"
});

const WIDTH = 960, HEIGHT = 240;
const patterns = ["", "8 3", "2 3", "11 3 2 3", "4 3", "14 4", "2 3 6 3", "9 3 3 3 3 3", "6 2", "11 4 4 4", "3 5", "8 4 1 4"];
export const dashOf = i => patterns[i % patterns.length];
const muted = new Set();
const stroke = (tone, dash) => h("svg", { viewBox: "0 0 16 12", width: 16, height: 12, "aria-hidden": true }, h("path", { d: "M1 6H15", stroke: tone, "stroke-width": 2.5, "stroke-dasharray": dash }));
const block = tone => h("svg", { viewBox: "0 0 16 12", width: 16, height: 12, "aria-hidden": true }, h("path", { d: "M3 1h10v10H3z", fill: tone }));
explain({
  "bar/observations": { name: "Observations", says: "Bar height counts how many observations fall in this range.", draw: () => h("i", { class: "sc-bin-key" }) },
  "bar/parts": { name: "Column of parts", says: "Its height is the sum of a stretch of time, its colors are the parts.", draw: () => block("var(--ai)") },
  "field/heat": { name: "Strength of a field", says: "The stronger the field, the more happened in that time; an empty one has no record.", draw: () => h("i", { class: "sc-field-key" }) },
  "bar/portion": { name: "Share of the whole", says: "The longest bar is the largest part; the figures at its right say how much that is.", draw: () => h("i", { class: "sc-portion-key" }) }
});
export const valid = v => v != null && Number.isFinite(v);
const show = (format, value) => valid(value) ? format(value) : "—";
const add = (a, b) => a + b;
const place = i => +(100 * i).toFixed(3) + "%";

const SECOND = 1000, MINUTE = 60000, HOUR = 3600000, DAY = 24 * HOUR;
/** How round a step reads: whole tens and halves of them first, others only where they save much empty room above the lines. */
const ROUND = [[1, 0], [2, 0], [5, 0], [10, 0], [2.5, .03], [4, .03], [1.5, .06], [3, .05], [6, .05], [8, .05]], FEW = [[2, .02], [3, 0], [4, .04]];
const suffix = { 1: "{n} ms", [SECOND]: "{n} s", [MINUTE]: "{n} min", [HOUR]: "{n} h", [DAY]: "{n} days" };
/** A few round steps from zero to just above PEAK, all in one unit: [top, the steps as shares of it from above, how to write one]. */
export function scale(peak, format, fixed, integral) {
  if (fixed && fixed >= peak) return [fixed, [1, .5, 0], format];
  const unit = format === span ? [DAY, HOUR, MINUTE, SECOND].find(n => peak >= 2 * n) ?? 1 : 1, high = Math.max(integral ? 1 : .001, peak / unit), found = [];
  for (const [n, crowded] of FEW) for (const [k, odd] of ROUND) for (const size = 10 ** Math.floor(Math.log10(high / n)), step = k * size; step * n >= high; ) {
    if (!integral || Number.isInteger(+step.toFixed(6))) found.push({ n, top: step * n, loss: step * n / high * (1 + odd + crowded) });
    break;
  }
  const { n, top } = found.sort((a, b) => a.loss - b.loss)[0] ?? { n: 1, top: Math.ceil(high) };
  const label = v => format === span ? t(suffix[unit], { n: +(v / unit).toFixed(2) }) : format(v).replace(/\.0+(?=\D*$)/, "").replace(/(\.\d*[1-9])0+(?=[A-Z]$)/, "$1");
  return [top * unit, Array.from({ length: n + 1 }, (_, i) => (n - i) / n), label];
}

const strides = [1, 2, 5, 10, 15, 30].map(n => n * SECOND)
  .concat([1, 2, 5, 10, 15, 30].map(n => n * MINUTE), [1, 2, 3, 4, 6, 8, 12, 24, 48, 72].map(n => n * HOUR));
/** At most MOST times below the plot; where it is narrow only those stay that have room there, never more than four. */
function axis(start, length, most, tip) {
  const strideFor = n => strides.find(s => s * n >= length) ?? DAY * Math.ceil(length / (n * DAY)), gap = strideFor(most), few = strideFor(Math.min(4, most)), wide = strides.find(s => s >= few && s % gap === 0) ?? few;
  const offset = new Date(start).getTimezoneOffset() * MINUTE, labels = [];
  for (let at = Math.ceil((start - offset) / gap) * gap + offset; at < start + length; at += gap) {
    const x = (at - start) / length;
    if (x > .95 || x < .05) continue;
    labels.push(h("time", { class: (at - offset) % wide === 0 ? "sc-main" : null, style: "left:" + place(x) }, (at - offset) % DAY === 0 ? day(at) : clock(at, gap < MINUTE)));
  }
  return h("div", { class: "sc-axis", tip }, labels);
}

/** The names of a field take so much room at most, and a row of it is so high (stats.css says the same). */
const NAMES = 140, LEAST = 20, MOST = 28;
const x = (i, n) => (WIDTH * i / n).toFixed(1), y = (v, top) => (HEIGHT * (1 - v / top)).toFixed(1);
/** The stretches without a gap, each as [place, value] pairs. */
function runs(values) {
  const list = [];
  values.forEach((v, i) => { if (!valid(v)) return; if (valid(values[i - 1])) list.at(-1).push([i, v]); else list.push([[i, v]]); });
  return list;
}
/** A missing observation breaks the stroke. A single one still has a mark. */
const path = (values, top) => runs(values).map(run => "M" + run.map(([i, v]) => x(i + .5, values.length) + " " + y(v, top)).join("L") + (run.length === 1 ? "h.1" : "")).join("");
/** The ground below a level, and the ground between two lines. */
const ground = (values, top) => runs(values).filter(run => run.length > 1).map(run => `M${x(run[0][0] + .5, values.length)} ${HEIGHT}L${run.map(([i, v]) => x(i + .5, values.length) + " " + y(v, top)).join("L")}V${HEIGHT}z`).join("");
const between = (low, high, top) => runs(low.map((v, i) => valid(v) && valid(high[i]) ? v : null)).filter(run => run.length > 1).map(run => {
  const at = values => run.map(([i]) => x(i + .5, values.length) + " " + y(values[i], top));
  return `M${at(low).join("L")}L${at(high).reverse().join("L")}z`;
}).join("");
/** Columns for what was counted in each stretch, those of every line upon those before it: [the areas, the height of the whole]. */
function piled(lines, n) {
  const base = Array(n).fill(0);
  const parts = lines.map(({ values }) => values.map((v, i) => { const from = base[i]; base[i] += valid(v) ? v : 0; return [from, base[i]]; }));
  return [top => parts.map(part => part.map(([from, to], i) => to > from ? `M${x(i + .12, n)} ${y(from, top)}V${y(to, top)}H${x(i + .88, n)}V${y(from, top)}z` : "").join("")), Math.max(0, ...base)];
}

const moment = (at, length) => length >= DAY ? day(at) + " " + clock(at) : clock(at, length < HOUR);
/** One pointer in time goes through every picture of the page: each finds the moment on its own scale and says its values beside it. A movement redraws nothing. */
function gestures({ start, step, count: n }, lines, format) {
  const middle = i => start + (i + .5) * step;
  const at = event => { const box = event.currentTarget.getBoundingClientRect(); return Math.max(0, Math.min(n - 1, Math.floor(n * (event.clientX - box.left) / box.width))); };
  const move = (node, i, anchor) => { for (const plot of node.closest("main").querySelectorAll(".sc-plot")) plot.inspect(i == null ? null : middle(i), anchor == null ? null : middle(anchor), plot === node); };
  const finish = node => { delete node.anchor; move(node, null); };
  return {
    tabindex: 0, role: "group", "aria-label": t("Drag to zoom. Use the arrow keys to inspect a time."),
    drawn(node) {
      const [cursor, brush, read] = [".sc-cursor", ".sc-brush", ".sc-read"].map(one => node.querySelector(one)), find = time => { const i = Math.floor((time - start) / step); return time == null || i < 0 || i >= n ? null : i; };
      node.inspect = (time, from, isHere) => {
        const i = find(time), anchor = find(from), [stamp, ...rows] = read.children;
        [node.time, node.from, node.isHere, node.index] = [time, from, isHere, i];
        cursor.hidden = i == null;
        read.hidden = i == null || (!isHere && lines.length > 4);
        brush.hidden = i == null || anchor == null || anchor === i;
        if (i == null) return;
        const share = (i + .5) / n, isEarly = share < .5, ranks = lines.map(l => l.values[i] ?? -1).map((v, k, all) => all.filter((other, j) => other > v || (other === v && j < k)).length);
        cursor.style.left = place(share);
        read.classList.toggle("sc-far", !isHere);
        read.style.left = isEarly ? "calc(" + place(share) + " + 8px)" : "auto";
        read.style.right = isEarly ? "auto" : "calc(" + place(1 - share) + " + 8px)";
        stamp.textContent = moment(middle(i), step * n);
        rows.forEach((row, k) => { row.lastChild.textContent = show(format, lines[k].values[i]); row.style.order = 1 + ranks[k]; row.hidden = lines.length > 4 && !lines[k].values[i]; });
        if (!brush.hidden) { brush.style.left = place(Math.min(i, anchor) / n); brush.style.width = place((1 + Math.abs(i - anchor)) / n); }
      };
      if (node.time != null) node.inspect(node.time, node.from, node.isHere);
    },
    onpointerdown(e) { if (e.button !== 0) return; const node = e.currentTarget; node.setPointerCapture(e.pointerId); node.anchor = at(e); move(node, node.anchor); },
    onpointermove(e) { const node = e.currentTarget, i = at(e); if (node.index !== i || !node.isHere) move(node, i, node.anchor); },
    onpointerup(e) {
      const node = e.currentTarget, i = at(e), a = node.anchor;
      delete node.anchor;
      if (a == null || Math.abs(a - i) < 2) return move(node, i);
      finish(node);
      refine({ time: "range", from: Math.floor(start + Math.min(i, a) * step), to: Math.ceil(start + (Math.max(i, a) + 1) * step) });
    },
    onpointerleave(e) { if (e.pointerType !== "touch" && e.currentTarget.anchor == null) finish(e.currentTarget); },
    onpointercancel(e) { finish(e.currentTarget); },
    onblur(e) { finish(e.currentTarget); },
    onkeydown(e) {
      const node = e.currentTarget;
      if (e.key === "Escape") return finish(node);
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const i = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (node.index ?? n - 1) + (e.key === "ArrowLeft" ? -1 : 1);
      move(node, Math.max(0, Math.min(n - 1, i)));
    }
  };
}
const hand = lines => [h("i", { class: "sc-brush", key: "brush", hidden: true }), h("i", { class: "sc-cursor", key: "cursor", hidden: true }),
  h("div", { class: "sc-read", key: "read", hidden: true, "aria-hidden": "true" }, h("time", { key: "time" }), lines.map(l => h("p", { key: l.id }, l.draw?.(), h("span", null, l.name), h("b", { key: "now" }))))];

/** The number counts, its unit steps back. */
export function set(text) {
  const [, number, unit] = /^(\D*[\d.,:]+)(.*)$/s.exec(text) ?? [null, text, ""];
  return [number, unit && h("small", null, unit)];
}
/** One line above a picture: its name with the figure that counts and how that changed; at the other end the names of its lines or, where there is only one, what one learns from it. */
const caption = (title, tip, { figure, change, says, href } = {}, keys = []) => h("figcaption", null, h("div", { class: "sc-name" },
  h("h3", { tip: [tip, keys.length > 0 && says].filter(Boolean).join(" "), tabindex: tip && !href ? 0 : null }, href ? h("a", { href }, title) : title), figure !== undefined && h("strong", null, href ? h("a", { href }, set(figure)) : set(figure)), change && h("b", { class: "sc-change", tip: change.tip }, change.text)),
  keys.length > 0 ? h("div", { class: "sc-keys" }, keys) : says && h("p", { class: "sc-says" }, says));

/** The name of a line with its stroke, which takes the line out of the picture and brings it back. ID is what is muted: a line of one picture, or a part of all of them. */
export function key({ id, name, note, tone, dash, isArea, tip }) {
  const isOff = muted.has(id);
  return h("button", { key: id, type: "button", class: "sc-key", "aria-pressed": String(!isOff), "aria-label": t("Show or hide {line}", { line: name }), tip, onclick: () => { if (isOff) muted.delete(id); else muted.add(id); changed(); } },
    isArea ? block(tone) : stroke(tone, dash), h("span", null, name), note !== undefined && h("b", null, note));
}

/**
 * Values over time. SHAPE says how: "ground" stands the first line on a ground of its color, "band" fills between two, "pile" sets columns upon each other, for sums whose
 * parts are the whole. The lines have their names in the heading, but for the one that the picture is called after (isTitled), and unless the page names them once for all
 * its pictures (isNamed: false). LEAD is what the heading says.
 */
export function curves(id, title, { start, step, count: n }, series, format, { shape = "ground", fixed, integral, tip, axisTip, lead, isNamed = true } = {}) {
  const isPile = shape === "pile", lines = series.filter(l => l.values?.some(valid)).map((l, i) => {
    const own = l.shared ?? id + "/" + l.key, dash = l.dash ?? dashOf(i), draw = () => isPile ? block(l.tone) : stroke(l.tone, dash);
    if (l.sign && !isPile) explain({ [l.sign]: { name: l.name, draw, says: "A gap means no reading was recorded." } });
    return { ...l, id: own, dash, draw, isArea: isPile };
  });
  if (!lines.length) return null;
  const isOff = l => muted.has(l.id), shown = lines.filter(l => !isOff(l)), first = shown[0] ?? lines[0], [areas, height] = isPile ? piled(shown, n) : [];
  const [top, ticks, label] = scale(isPile ? height : Math.max(0, ...shown.flatMap(l => l.values.filter(valid))), format, fixed, integral);
  const filled = isPile || !shown.length || lines.length > 3 ? "" : shape === "band" ? shown.length === 2 && between(shown[0].values, shown[1].values, top) : shape === "ground" && runs(first.values).length === 1 && ground(first.values, top);
  return h("figure", { key: id, class: "sc-figure" }, caption(title, tip, lead, isNamed && lines.length > 1 ? lines.filter(l => !l.isTitled).map(key) : []),
    h("div", { class: "sc-axes" },
      h("div", { class: "sc-y" }, ticks.map(v => h("span", { style: "top:" + place(1 - v) }, v ? label(v * top) : "0"))),
      h("div", { class: "sc-plot", ...gestures({ start, step, count: n }, shown, format) },
        h("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: "none", role: "img", "aria-label": title, "data-sign": isPile ? "bar/parts" : null },
          ticks.map(v => h("path", { class: v ? "sc-grid" : "sc-grid sc-zero", d: "M0 " + HEIGHT * (1 - v) + "H" + WIDTH })),
          filled && h("path", { class: "sc-ground", d: filled, style: "fill:" + first.tone }),
          isPile ? areas(top).map((d, i) => h("path", { key: shown[i].id, class: "sc-part", d, style: "fill:" + shown[i].tone }))
            : shown.toReversed().map(l => h("path", { key: l.id, class: "sc-data", d: path(l.values, top), "stroke-dasharray": l.dash, "data-sign": l.sign, style: "stroke:" + l.tone }))), hand(shown)),
      axis(start, step * n, 8, axisTip)));
}

/** Neighbouring stretches of time as one, beginning at a round hour of the clock, so many that a cell on WIDE by HIGH pixels is about as wide as it is high. What was counted adds up, of a share the mean counts. */
export function joined({ start, step, count: n }, rows, wide, high, adds = true) {
  const end = start + n * step, offset = new Date(start).getTimezoneOffset() * MINUTE, odd = (own) => Math.abs(Math.log(wide * own / (end - start) / (high / rows.length)));
  const own = strides.filter((one) => one % step === 0).reduce((best, one) => (odd(one) < odd(best) ? one : best), step), from = own === step ? start : Math.floor((start - offset) / own) * own + offset, count = Math.ceil((end - from) / own);
  const join = (values) => Array.from({ length: count }, (_, i) => { const all = values.filter((v, k) => valid(v) && Math.floor((start + (k + .5) * step - from) / own) === i); return all.length ? all.reduce(add, 0) / (adds ? 1 : all.length) : null; });
  return { series: { start: from, step: own, count }, rows: rows.map((row) => ({ ...row, values: join(row.values) })) };
}
/**
 * Time against names, the more the stronger: ROWS are {key, name, values, end}, and at the end of a row stands what it holds in all, or END. WIDE is the room for the whole picture and
 * HIGH that for its fields, which take less when there are few names. With FULL a field says how much of that was reached, otherwise how much of the highest. LEAD may be a function of
 * the cells as they are drawn, and ACROSS says how many columns of the page it takes.
 */
export function heat(id, title, all, given, format, { tone, tip, lead, full, adds = true, wide = WIDTH, high = HEIGHT, across = 1 } = {}) {
  const sums = given.map((row) => row.end ?? row.values.filter(valid).reduce(add, 0)), names = Math.min(NAMES, Math.ceil(Math.max(0, ...given.map((row) => wideOf(row.name))))), ends = Math.ceil(Math.max(32, ...sums.map((one) => wideOf(format(one), "medium")))), field = wide - names - ends - 2 * 16;
  const { series: { start, step, count: n }, rows } = joined(all, given, field, Math.max(LEAST, Math.min(MOST, high / given.length)) * given.length, adds), peak = full ?? Math.max(0, ...rows.flatMap((row) => row.values.filter(valid)));
  if (!peak || !rows.length) return null;
  const lines = rows.map((row, i) => ({ ...row, id: row.key, all: sums[i] })), level = v => Math.min(5, Math.ceil(5 * (full ? v / peak : Math.sqrt(v / peak)))); // so that a few can be told from none, and from many
  const fields = Array.from({ length: 6 }, (_, strong) => rows.map(({ values }, j) => values.map((v, i) => valid(v) && level(v) === strong ? `M${i} ${j}h1v1h-1z` : "").join("")).join("")), upTo = (last, line) => Array.from({ length: last - 1 }, (_, i) => line(i + 1)).join("");
  return h("figure", { key: id, class: "sc-figure", style: `--tone: var(--${tone}); grid-column: span ${across}` }, caption(title, tip, typeof lead === "function" ? lead(rows, (i) => start + i * step) : lead),
    h("div", { class: "sc-axes sc-heat", style: `--rows: ${rows.length}; --names: ${names}px; --ends: ${ends}px` }, h("div", { class: "sc-names" }, lines.map(row => h("span", { key: row.key, tip: row.tip }, row.name))),
      h("div", { class: "sc-plot", ...gestures({ start, step, count: n }, lines, format) },
        h("svg", { viewBox: `0 0 ${n} ${rows.length}`, preserveAspectRatio: "none", role: "img", "aria-label": title, "data-sign": "field/heat" }, fields.map((d, strong) => d && h("path", { key: strong, class: "sc-field", d, style: "--strong:" + 20 * strong + "%" })),
          h("path", { key: "gaps", class: "sc-gaps", d: upTo(n, (i) => `M${i} 0V${rows.length}`) + upTo(rows.length, (j) => `M0 ${j}H${n}`) })), hand(lines)),
      h("div", { class: "sc-sums" }, lines.map(row => h("b", { key: row.key }, format(row.all)))), axis(start, step * n, Math.max(1, Math.min(8, Math.floor(field / 64))))));
}
/** A picture whose numbers are still on their way: its name and its empty field, where they will stand. */
export const still = (id, title) => h("figure", { key: id, class: "sc-figure" }, caption(title), h("div", { class: "sc-axes" }, h("div", { class: "sc-y" }), h("div", { class: "sc-plot sc-still" },
  h("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: "none", "aria-hidden": "true" }, [0, .5, 1].map((v) => h("path", { class: v < 1 ? "sc-grid" : "sc-grid sc-zero", d: "M0 " + HEIGHT * v + "H" + WIDTH })))), h("div", { class: "sc-axis" })));

/** Named values below each other, each with its bar: what a sum is made of, with the share of each, or what several have reached. A row may bring its own color. */
export function bars(id, title, rows, format, { tone, tip, lead } = {}) {
  const most = Math.max(0, ...rows.map((one) => one.value));
  if (!most) return null;
  return h("figure", { key: id, class: "sc-figure" }, caption(title, tip, lead), h("div", { class: rows.some((one) => one.share > 0) ? "sc-bars" : "sc-bars sc-bare", style: "--tone:" + tone, "data-sign": "bar/portion" }, rows.slice(0, 8).map(({ key, name, value, share, tone: own }) =>
    [h("span", { key }, name), h("i", { key: key + " bar", style: "--share:" + (value / most).toFixed(3) + (own ? ";background:" + own : "") }), h("b", { key: key + " value" }, format(value)), share === undefined ? null : h("small", { key: key + " share" }, share > 0 ? percent(share) : "")])));
}

/** How often each size occurred. EDGES are one more than the numbers N between them. */
export function columns(id, title, { edges, n }, format, { tip, lead } = {}) {
  const most = Math.max(0, ...n);
  if (!most) return null;
  const [top, ticks, label] = scale(most, count, undefined, true), every = Math.ceil(n.length / 5);
  return h("figure", { key: id, class: "sc-figure" }, caption(title, tip, lead), h("div", { class: "sc-axes" },
    h("div", { class: "sc-y" }, ticks.map((v) => h("span", { style: "top:" + place(1 - v) }, v ? label(v * top) : "0"))),
    h("div", { class: "sc-plot sc-still" }, h("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: "none", role: "img", "aria-label": title, "data-sign": "bar/observations" }, ticks.map((v) => h("path", { class: v ? "sc-grid" : "sc-grid sc-zero", d: "M0 " + HEIGHT * (1 - v) + "H" + WIDTH }))),
      h("div", { class: "sc-spread" }, n.map((one, i) => h("i", { key: i, style: "height:" + place(one / top), tip: t("{low} to {high}: {n} observations", { low: format(edges[i]), high: format(edges[i + 1]), n: count(one) }) })))),
    h("div", { class: "sc-axis" }, edges.flatMap((edge, i) => (i % every || i === 0 || i === n.length ? [] : [h("span", { key: i, style: "left:" + place(i / n.length) }, format(edge))])))));
}
