// The hand that draws every diagram of the documents: 880 px wide, on the ground of the page, with its letters, colors and signs. docs/assets/STYLE.md says when to use what.
// Every function gives a piece of SVG back; what comes later lies on top. Classes: text name soft code large small strong; colors blue gold orange red; lines hair; areas area deep deeper.
import { readFileSync } from "node:fs";
import { colors, CORNER, LOOKS, mix as blendTone, SIGNS } from "./style.mjs";

export const WIDTH = 880;
const letters = JSON.parse(readFileSync(new URL("letters.json", import.meta.url), "utf8"));
const r = (n) => Math.round(n * 10) / 10, at = (...points) => points.map(r).join(" ");
const SIZE = { small: 13, code: 13, large: 18, head: 22 }, sizeOf = (look) => SIZE[look.split(" ").find((one) => SIZE[one])] ?? 15;
export const safe = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** How wide a text is. A Chinese character is as wide as its letters are high. */
export function wide(text, look = "") {
  const size = sizeOf(look), weight = /name|head|large|strong/.test(look) ? "600" : "400";
  let sum = 0;
  for (const letter of String(text)) sum += letters.wide[weight][letter] === undefined ? 1000 : look.includes("code") ? 600 : letters.wide[weight][letter];
  return sum * size / 1000;
}
const ANCHOR = { middle: ' text-anchor="middle"', end: ' text-anchor="end"' };
/** Words on the line Y. TEXT may be several pieces, each [words, look], beside each other. */
export function text(x, y, words, look = "", anchor = "") {
  const inner = Array.isArray(words) ? words.map(([one, own = "", gap = 8], i) => `<tspan class="${own}"${i ? ` dx="${gap}"` : ""}>${safe(one)}</tspan>`).join("") : safe(words);
  return `<text${look && ` class="${look}"`} x="${r(x)}" y="${r(y)}"${ANCHOR[anchor] ?? ""}>${inner}</text>`;
}
/** Lines under each other; each is a text, or [text, look]. */
export const lines = (x, y, list, { step = 22, look = "", anchor = "" } = {}) => list.map((one, i) => Array.isArray(one) ? text(x, y + i * step, one[0], one[1], anchor) : text(x, y + i * step, one, look, anchor)).join("");
/** A name with one remark under it. */
export const label = (x, y, name, remark, anchor = "") => text(x, y, name, "name", anchor) + (remark ? text(x, y + 20, remark, "small soft", anchor) : "");

export const path = (d, look = "") => `<path class="${look || "way"}" d="${d}"/>`;
export const line = (x1, y1, x2, y2, look = "hair") => path(`M${at(x1, y1)}L${at(x2, y2)}`, look);
export const box = (x, y, width, height, look = "sheet", corner = 8) => `<rect class="${look}" x="${r(x)}" y="${r(y)}" width="${r(width)}" height="${r(height)}" rx="${corner}"/>`;
/** A place that things lie in: a machine, a zone, a layer. */
export const area = (x, y, width, height, look = "area") => box(x, y, width, height, look, CORNER);
export const dot = (x, y, size = 4, look = "ink") => `<circle class="fill ${look}" cx="${r(x)}" cy="${r(y)}" r="${size}"/>`;

/** The head of a way: only where something is handed over. */
function head(x, y, angle, look) {
  const turned = (along, across) => at(x + along * Math.cos(angle) - across * Math.sin(angle), y + along * Math.sin(angle) + across * Math.cos(angle));
  return path(`M${turned(0, 0)}L${turned(-10, 4.5)}L${turned(-7.5, 0)}L${turned(-10, -4.5)}Z`, "fill " + look);
}
/** A way through POINTS, with round bends. It keeps a little off the things it joins and ends in a head, unless something else is said. */
export function way(points, { look = "ink", ends = true, both = false, off = 4, from = off, to = off, dashed = false, bend = 12 } = {}) {
  const all = points.map((one) => [...one]), last = all.length - 1, toward = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
  const begin = toward(all[0], all[1]), end = toward(all[last - 1], all[last]);
  const startTip = [all[0][0] + from * Math.cos(begin), all[0][1] + from * Math.sin(begin)];
  all[0] = both ? [startTip[0] + 7 * Math.cos(begin), startTip[1] + 7 * Math.sin(begin)] : startTip;
  const tip = [all[last][0] - to * Math.cos(end), all[last][1] - to * Math.sin(end)], back = ends ? 7 : 0;
  all[last] = [tip[0] - back * Math.cos(end), tip[1] - back * Math.sin(end)];
  let d = "M" + at(...all[0]);
  for (let i = 1; i < last; i++) {
    const [a, b, c] = [all[i - 1], all[i], all[i + 1]], before = Math.hypot(b[0] - a[0], b[1] - a[1]), after = Math.hypot(c[0] - b[0], c[1] - b[1]), turn = Math.min(bend, before / 2, after / 2);
    d += `L${at(b[0] - (b[0] - a[0]) / before * turn, b[1] - (b[1] - a[1]) / before * turn)}Q${at(...b, b[0] + (c[0] - b[0]) / after * turn, b[1] + (c[1] - b[1]) / after * turn)}`;
  }
  return path(d + "L" + at(...all[last]), "way " + look + (dashed ? " dashed" : "")) + (ends ? head(...tip, end, look) : "") + (both ? head(...startTip, begin + Math.PI, look) : "");
}
/** One line that branches like a railway track from [x, y] via BUS to every height in YS at X1. */
export function fan([x, y], bus, x1, ys, { look = "ink", ends = true, into = false, bend = 14 } = {}) {
  const s = Math.sign(x1 - x);
  return ys.map((v) => {
    const q = Math.min(bend, Math.abs(v - y) / 2), u = Math.sign(v - y), e = x1 - s * (into || !ends ? 0 : 7);
    const d = v === y ? `M${at(x, y)}H${r(e)}` : `M${at(x, y)}H${r(bus - s * q)}Q${at(bus, y, bus, y + u * q)}V${r(v - u * q)}Q${at(bus, v, bus + s * q, v)}H${r(e)}`;
    return path(d, "way " + look) + (ends && !into ? head(x1, v, s > 0 ? 0 : Math.PI, look) : "");
  }).join("");
}
/** A curved arc between two points with cubic control handles. */
export function bow([x1, y1], [cx1, cy1], [cx2, cy2], [x2, y2], { look = "ink", off = 3, dashed = false, ends = true } = {}) {
  const unit = (ax, ay, bx, by) => { const len = Math.hypot(bx - ax, by - ay) || 1; return [(bx - ax) / len, (by - ay) / len]; };
  const a = unit(x1, y1, cx1, cy1), z = unit(cx2, cy2, x2, y2), tip = [x2 - z[0] * off, y2 - z[1] * off], end = ends ? [tip[0] - z[0] * 7, tip[1] - z[1] * 7] : tip;
  return path(`M${at(x1 + a[0] * off, y1 + a[1] * off)}C${at(cx1, cy1, cx2, cy2, ...end)}`, "way " + look + (dashed ? " dashed" : "")) + (ends ? head(...tip, Math.atan2(z[1], z[0]), look) : "");
}
/** A line that runs smoothly through STATIONS, each [x, y, degrees, reach]: it passes there in that direction, 0 to the right and 90 down. */
export function thread(stations, look = "ink") {
  const arm = ([x, y, degrees = 0, reach = 30], sign) => [x + sign * reach * Math.cos(degrees * Math.PI / 180), y + sign * reach * Math.sin(degrees * Math.PI / 180)];
  return path("M" + at(stations[0][0], stations[0][1]) + stations.slice(1).map((one, i) => "C" + at(...arm(stations[i], 1), ...arm(one, -1), one[0], one[1])).join(""), "way thick " + look);
}
/** A station with its number. */
export const stop = (x, y, n, look = "blue") => dot(x, y, 11, look) + text(x, y + 4.6, n, "small strong on " + look, "middle");

/** A state, by the sign that the page shows for it. */
export function sign(x, y, state, size = 20) {
  const { look } = SIGNS[state], tone = { works: "blue", checks: "blue", lands: "blue", done: "gold", paused: "orange", warns: "orange", broken: "red", needs: "red" }[look] ?? "soft";
  return `<g transform="translate(${at(x - size / 2, y - size / 2)}) scale(${r(size / 1.4) / 10})"><circle class="fill ground" cx="7" cy="7" r="6.900"/>` + LOOKS[look].map(([part, d]) => path(d, { line: "way " + tone, body: "fill " + tone, cut: "way " + (look === "done" ? "tick" : "ground") }[part])).join("") + "</g>";
}
/** An agent: a small planet with its ring, on its way round a task. */
export const agent = (x, y, look = "ink", size = 6.5) => `<g transform="rotate(-20 ${at(x, y)})">` + path(`M${at(x - size * 1.9, y)}A${at(size * 1.9, size * 0.6)} 0 0 1 ${at(x + size * 1.9, y)}`, "ring " + look) + dot(x, y, size, look) + path(`M${at(x - size * 1.9, y)}A${at(size * 1.9, size * 0.6)} 0 0 0 ${at(x + size * 1.9, y)}`, "ring " + look) + "</g>";
export const person = (x, y, size = 1) => path(`M${at(x - 13 * size, y)}c0 ${at(-9 * size, 5.5 * size, -13 * size, 13 * size, -13 * size)}s${at(13 * size, 4 * size, 13 * size, 13 * size)}Z`, "sheet") + `<circle class="sheet" cx="${r(x)}" cy="${r(y - 20 * size)}" r="${6.5 * size}"/>`;

/** A file or a card: its name in the head, then its lines. */
export function sheet(x, y, width, height, name, body = [], { look = "sheet", step = 20, mono = false, ear = 12, pad = 14 } = {}) {
  return path(`M${at(x + 6, y)}H${r(x + width - ear)}L${at(x + width, y + ear)}V${r(y + height - 6)}Q${at(x + width, y + height, x + width - 6, y + height)}H${r(x + 6)}Q${at(x, y + height, x, y + height - 6)}V${r(y + 6)}Q${at(x, y, x + 6, y)}Z`, look) +
    path(`M${at(x + width - ear, y)}V${r(y + ear - 3)}Q${at(x + width - ear, y + ear, x + width - ear + 3, y + ear)}H${r(x + width)}`, "edge") +
    (name ? text(x + pad, y + 25, name, mono ? "code strong" : "name") : "") + lines(x + pad, y + (name ? 47 : 25), body, { step, look: "small" });
}
/** Ruled database rows, like the Design Book ledger. */
export function ledger(x, y, width, rows, cols = [0], { step = 24, head: topRow = null, ends = [] } = {}) {
  let out = line(x, y, x + width, y, "rule"), yy = y;
  const put = (row, base, look) => row.map((cell, i) => cell === "" ? "" : text(x + (ends.includes(i) ? width - cols[i] : cols[i]), base, Array.isArray(cell) ? cell[0] : cell, Array.isArray(cell) ? cell[1] : look, ends.includes(i) ? "end" : "")).join("");
  if (topRow) { out += put(topRow, yy + 17, "small soft") + line(x, yy + step, x + width, yy + step); yy += step; }
  rows.forEach((row, i) => { out += put(row, yy + step / 2 + 4.6, "small"); yy += step; out += line(x, yy, x + width, yy, i === rows.length - 1 ? "rule" : "hair"); });
  return out;
}
/** The whole database in small: crisp ruled book icon from the Design Book. */
export const book = (x, y, width = 64, rows = 4) => ledger(x, y, width, Array.from({ length: rows }, () => [""]), [0], { step: 10 }) + line(x + 15, y, x + 15, y + rows * 10);
/** A message: a stub with its number, then its words. Its middle is at X, Y. */
export function slip(x, y, stub, words, look = "blue") {
  const left = wide(stub, "code") + 18, right = words ? wide(words, "small") + 20 : 0, width = left + right, from = x - width / 2;
  return box(from, y - 14, width, 28, "slip " + look, 7) + text(from + 9, y + 4.6, stub, "code strong " + look) + (words ? line(from + left, y - 14, from + left, y + 14, "hair tear " + look) + text(from + left + 10, y + 4.6, words, "small") : "");
}
/** Something handed over: a message on its way from X1 to X2 at the height Y. */
export function hand(x1, x2, y, stub, words, { look = "blue", middle = (x1 + x2) / 2 } = {}) {
  const half = (wide(stub, "code") + 18 + (words ? wide(words, "small") + 20 : 0)) / 2 * Math.sign(x2 - x1);
  return way([[x1, y], [middle - half, y]], { look, ends: false, to: 0 }) + way([[middle + half, y], [x2, y]], { look, from: 0 }) + slip(middle, y, stub, words, look);
}
/** Extra Design Book CSS rules passed via picture({ style: designCss(c) }) so untouched diagrams keep byte-identical output. */
export function designCss(c) {
  const paleOrange = blendTone(c.orange, c.ground, 0.1);
  return `.rule{fill:none;stroke:${c.soft};stroke-width:1.25;stroke-linecap:round;stroke-linejoin:round}.tear{stroke-dasharray:1.5 2.5}.slip.orange{fill:${paleOrange};stroke:${c.orange}}.pale.orange{fill:${paleOrange}}.quiet{stroke-width:1.25}`;
}

export const laptop = (x, y, width, height) => box(x, y, width, height, "sheet", 10) + path(`M${at(x - 16, y + height + 3)}H${r(x + width + 16)}Q${at(x + width + 14, y + height + 11, x + width + 4, y + height + 11)}H${r(x - 4)}Q${at(x - 14, y + height + 11, x - 16, y + height + 3)}Z`, "sheet");
export const desktop = (x, y, width, height) => box(x, y, width, height, "sheet", CORNER) + line(x, y + height - 22, x + width, y + height - 22) + box(x + width - 62, y + height - 13, 10, 3.4, "fill soft", 1.7) + box(x + width - 46, y + height - 13, 10, 3.4, "fill soft", 1.7) + dot(x + width - 20, y + height - 11.3, 2.2, "blue");
export const phone = (x, y, width = 34, height = 62) => box(x, y, width, height, "sheet", 7) + line(x + width / 2 - 5, y + height - 6, x + width / 2 + 5, y + height - 6, "rule");
export const lock = (x, y, look = "gold") => path(`M${at(x - 4, y - 3)}v-4a4 4 0 0 1 8 0v4`, "way " + look) + box(x - 7, y - 3, 14, 11, "fill " + look, 2.5);
/** Two posts that one passes only when somebody opens. */
export const gate = (x, y, look = "orange") => box(x - 7, y - 11, 14, 22, "fill ground", 0) + box(x - 7, y - 15, 4, 30, "fill " + look, 2) + box(x + 3, y - 15, 4, 30, "fill " + look, 2);

const TONES = ["ink", "soft", "blue", "gold", "orange", "red"];
function dress(ground) {
  const c = colors(ground), word = { ...c, gold: c.brown };
  return "text{font-family:Funnel,'PingFang SC','Noto Sans CJK SC','Microsoft YaHei',sans-serif;font-size:15px;fill:" + c.ink + "}.small{font-size:13px}.large{font-size:18px;font-weight:600}.head{font-size:22px;font-weight:600}.name,.strong{font-weight:600}" +
    ".code{font-family:'Source Code',ui-monospace,Menlo,'PingFang SC',monospace;font-size:13px}" +
    TONES.map((one) => `text.${one},tspan.${one}{fill:${word[one]}}.fill.${one}{fill:${c[one]}}.way.${one},.ring.${one},.hair.${one}{stroke:${c[one]}}`).join("") + "text.on{fill:" + c.ground + "}text.on.gold{fill:" + c.onGold + "}" +
    ".way,.ring,.hair,.edge{fill:none;stroke:" + c.soft + ";stroke-linecap:round;stroke-linejoin:round}.way{stroke-width:1.75}.ring{stroke-width:1.4}.hair,.edge{stroke-width:1;stroke:" + mix(c) + "}.thick{stroke-width:2.5}.dashed{stroke-dasharray:1 5.5}" +
    ".sheet{fill:" + c.raised + ";stroke:" + mix(c) + ";stroke-width:1.25}.area{fill:" + c.area + "}.deep{fill:" + c.deep + "}.deeper{fill:" + c.deeper + "}.deepest{fill:" + c.deepest + "}.gap{fill:" + c.paleRed + ";stroke:" + c.red + ";stroke-width:1.25;stroke-dasharray:3 4}.nothing{fill:none;stroke:" + mix(c) + ";stroke-width:1.25;stroke-dasharray:3 4}.track{fill:" + c.track + "}.fill.ground{fill:" + c.ground + "}.way.ground{stroke:" + c.ground + "}.way.tick{stroke:" + c.onGold + "}" +
    `.slip{fill:${c.raised};stroke-width:1.25}.slip.blue{fill:${c.paleBlue};stroke:${c.blue}}.slip.gold{fill:${c.paleGold};stroke:${c.gold}}.slip.red{fill:${c.paleRed};stroke:${c.red}}.slip.ink,.slip.soft{stroke:${c.soft}}.pale.blue{fill:${c.paleBlue}}.pale.gold{fill:${c.paleGold}}.pale.red{fill:${c.paleRed}}`;
}
/** A line one sees on the ground and on an area alike. */
const mix = ({ line: one, soft }) => blend(one, soft);
const blend = (a, b) => "#" + [1, 3, 5].map((from) => Math.round((parseInt(a.slice(from, from + 2), 16) * 3 + parseInt(b.slice(from, from + 2), 16)) / 4).toString(16).padStart(2, "0")).join("");

/** The whole picture. TITLE is the sentence it says, ABOUT tells it to somebody who can't see it. */
export function picture({ width = WIDTH, height, title, about, style = "", body }, ground, language) {
  const drawn = body.flat(9).join(""), face = (family, data) => `@font-face{font-family:${family};font-weight:400 700;src:url(data:font/woff2;base64,${data})}`;
  const fonts = face("Funnel", letters.funnel) + (/class="[^"]*code/.test(drawn) ? face("'Source Code'", letters.code) : "");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="title about" lang="${language === "zh" ? "zh-CN" : "en"}">
<title id="title">${safe(title)}</title>
<desc id="about">${safe(about)}</desc>
<style>${fonts}${dress(ground)}${style}</style>
<rect class="fill ground" width="${width}" height="${height}" rx="${CORNER}"/>
${drawn}
</svg>
`;
}
