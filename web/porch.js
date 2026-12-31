/* The night before the door: a disc of stars that turns around the O, blue where somebody works and gold where something is done, and now and then a light that goes from one star to another.
   It is the same for everybody who comes: it knows nothing of the board behind the door. */
import { chanceOf } from "./disc.js";
import { moves } from "./say.js";

const TURN = 2 * Math.PI, ARMS = 2, WOUND = 4.4, LEAN = -0.2, FLAT = 0.3, ROUND = 260; // two arms and how far they are wound; how the disc lies; seconds for one turn
const EVERY = 2.6, FLIES = 1.9, FRAME = 1000 / 30, STILL = 21.4; // seconds between two lights, seconds of one, milliseconds of a picture, the moment that stands for whoever wants no movement
const INK = 0, GOLD = 1, BLUE = 2; // the ink of the night, done, at work: door.css says with what each is painted

const DISC = Array.from({ length: 1000 }, (_, i) => {
  const by = (what) => chanceOf(what + i), far = 0.17 + 0.83 * by("far") ** 0.85, stray = (by("a") + by("b") + by("c") - 1.5) * (1.5 - 0.9 * far), hue = by("hue"), large = by("large") ** 5;
  return { far, angle: (Math.floor(by("arm") * ARMS) / ARMS) * TURN - WOUND * Math.log(far) / 1.8 + stray, high: (by("high") - 0.5) * 0.07, size: 0.75 + 1.75 * large, light: 0.4 + 0.45 * by("light") + 0.4 * large, tone: hue < 0.24 ? BLUE : hue < 0.58 ? GOLD : INK };
});
const BEYOND = Array.from({ length: 170 }, (_, i) => ({ x: chanceOf("x" + i), y: chanceOf("y" + i), size: 0.5 + 0.7 * chanceOf("s" + i) ** 3, light: 0.14 + 0.4 * chanceOf("l" + i) }));

function draw(pen, { width, height, x, y, reach, hole, words, paints }, seconds) {
  const quiet = (px, py) => Math.min(1, 0.08 + Math.hypot(Math.max(words.left - px, px - words.right, 0), Math.max(words.top - py, py - words.bottom, 0)) / 110); // nothing shines behind the words
  const dot = (px, py, size, tone, light) => {
    if (light < 0.02) return;
    pen.fillStyle = paints[tone]; pen.globalAlpha = Math.min(1, light);
    if (size < 0.9) return pen.fillRect(px - size, py - size, 2 * size, 2 * size);
    pen.beginPath(); pen.arc(px, py, size, 0, TURN); pen.fill();
  };
  const placeOf = ({ far, angle, high }) => {
    const now = angle + (seconds / ROUND) * TURN, along = Math.cos(now) * far * reach, across = (Math.sin(now) * far * FLAT + high * (1 - far)) * reach;
    return [x + along * Math.cos(LEAN) - across * Math.sin(LEAN), y + along * Math.sin(LEAN) + across * Math.cos(LEAN), Math.sin(now)];
  };
  pen.globalAlpha = 1;
  pen.clearRect(0, 0, width, height);
  const isApart = (px, py) => Math.hypot(px - x, py - y) > hole; // the O stands alone
  for (const one of BEYOND) { const px = one.x * width, py = one.y * height; if (isApart(px, py)) dot(px, py, one.size, INK, one.light * quiet(px, py)); }
  pen.save(); pen.translate(x, y); pen.rotate(LEAN); pen.scale(1, FLAT * 1.25);
  const haze = pen.createRadialGradient(0, 0, 0, 0, 0, reach);
  for (const [at, light] of [[0, 0.24], [0.28, 0.13], [0.6, 0.045], [1, 0]]) haze.addColorStop(at, "color-mix(in srgb, " + paints[GOLD] + " " + 100 * light + "%, transparent)");
  pen.fillStyle = haze; pen.fillRect(-reach, -reach, 2 * reach, 2 * reach); pen.restore();
  for (const star of DISC) {
    const [px, py, near] = placeOf(star);
    if (isApart(px, py)) dot(px, py, star.size * (0.7 + reach / 1600) * (1 + 0.22 * near), star.tone, star.light * (0.78 + 0.22 * near) * quiet(px, py));
  }
  const turn = Math.floor(seconds / EVERY), way = (seconds - turn * EVERY) / FLIES;
  if (way >= 1) return;
  const [from, to] = ["from", "to"].map((end) => placeOf(DISC[Math.floor(chanceOf(end + turn) * DISC.length)])), bow = Math.hypot(to[0] - from[0], to[1] - from[1]) * 0.2;
  for (let i = 0; i < 14; i++) { // the light, and the trail that it leaves
    const at = way - i * 0.012, eased = at * at * (3 - 2 * at);
    if (at < 0) break;
    const px = from[0] + (to[0] - from[0]) * eased, py = from[1] + (to[1] - from[1]) * eased - bow * 4 * eased * (1 - eased), light = Math.sin(way * Math.PI) * (1 - i / 14) * quiet(px, py);
    if (!isApart(px, py)) continue;
    if (!i) dot(px, py, 6, BLUE, 0.16 * light);
    dot(px, py, 1.9 - i * 0.09, BLUE, light);
  }
}

const nights = new WeakMap();
/** Draws the night on CANVAS around the mark that stands beside it, for as long as the door is there; called again, it looks where the mark and the words are now. */
export function night(canvas) {
  if (nights.has(canvas)) return nights.get(canvas)();
  const pen = canvas.getContext("2d"), door = canvas.parentElement;
  if (!pen) return; // a browser that can't draw shows the door without its stars
  let place, last = 0;
  const measure = () => {
    const dense = Math.min(2, devicePixelRatio), all = door.getBoundingClientRect(), mark = door.querySelector(".mark").getBoundingClientRect(), boxes = [...door.querySelectorAll("main > :not(.mark)")].map((one) => one.getBoundingClientRect());
    const end = (side, most) => most(...boxes.map((box) => box[side])) - (side === "left" || side === "right" ? all.left : all.top);
    const { color, borderTopColor, outlineColor } = getComputedStyle(canvas);
    canvas.width = all.width * dense; canvas.height = all.height * dense;
    pen.scale(dense, dense);
    place = { width: all.width, height: all.height, x: mark.left + mark.width / 2 - all.left, y: mark.top + mark.height / 2 - all.top, hole: mark.width * 0.56, paints: [color, borderTopColor, outlineColor], reach: Math.min(660, Math.max(300, all.width * 0.46)),
      words: { left: end("left", Math.min), right: end("right", Math.max), top: end("top", Math.min), bottom: end("bottom", Math.max) } };
    draw(pen, place, moves() ? performance.now() / 1000 : STILL);
  };
  const next = (now) => {
    if (!canvas.isConnected || !moves()) return;
    if (now - last >= FRAME - 2) { last = now; draw(pen, place, now / 1000); }
    requestAnimationFrame(next);
  };
  nights.set(canvas, measure);
  new ResizeObserver(measure).observe(door);
  void document.fonts.ready.then(measure);
  measure();
  requestAnimationFrame(next);
}
