import { across, along, secondAt } from "./course.js";
import { COLORS } from "./loom.js";
import { swing } from "./streams.js";
import { KNOT } from "./yarn.js";

const TURN = 2 * Math.PI, STATES = ["ink", "soft", "warn", "bad", "good", "good"];

/** The same picture by hand, for browsers without WebGL: the same rows of numbers, no halos, and what is finer than a dot is left out. */
export class Ink {
  static make(canvas) { const ctx = canvas.getContext("2d"); return ctx && new Ink(ctx); }
  rows = {};
  constructor(ctx) { this.ctx = ctx; this.cloth = document.createElement("canvas").getContext("2d"); }
  size(width, height, dots) {
    Object.assign(this, { width, height, dots });
    for (const { canvas } of [this.ctx, this.cloth]) Object.assign(canvas, { width: Math.round(width * dots), height: Math.round(height * dots) });
  }
  paint(colors) { this.colors = colors; }
  put(name, data) { this.rows[name] = data; }
  #ink(name, alpha) { return `rgba(${this.colors[name].join(",")},${Math.max(0, Math.min(1, alpha)).toFixed(3)})`; }
  *#each(name, wide, first = 0) { const rows = this.rows[name] ?? []; for (let i = first * wide; i < rows.length; i += wide) yield rows.subarray(i, i + wide); }

  weave(view) {
    const { cloth: ctx, dots } = this, { slots } = view;
    ctx.setTransform(dots, 0, 0, dots, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    const stroke = (color, width) => { ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke(); };
    if (view.solid) for (const [a, b, n, m, slot] of this.#each("swell", 5)) {
      const own = slots[slot], x = along(view, a), end = along(view, b), { y } = own;
      if (!own.alpha || end < 0) continue;
      ctx.fillStyle = this.#ink(slot ? "ink" : "gold", 0.45 * view.solid * own.alpha * (0.15 + Math.max(n, m) / (Math.max(n, m) + 5)));
      ctx.beginPath(); ctx.moveTo(x, y - (n * own.pitch) / 2 - 0.4); ctx.lineTo(end + 0.3, y - (m * own.pitch) / 2 - 0.4); ctx.lineTo(end + 0.3, y + (m * own.pitch) / 2 + 0.4); ctx.lineTo(x, y + (n * own.pitch) / 2 + 0.4); ctx.fill();
    }
    const first = secondAt(view, -4);
    if (slots.some((s) => s.alpha && s.pitch >= 1)) {
      let k = 0;
      for (const [at, from, p, , to, q, kind, , a, b] of this.#each("weft", 10)) {
        if (at < first || at > view.now || k++ % view.each || Math.max(slots[from].alpha, slots[to].alpha) < 0.01) continue;
        const x = along(view, at), away = to < from ? -10 : 10;
        let y = across(view, from, p, a), z = across(view, to, q, b);
        if (view.isNear) { if (slots[to].alpha < 0.5) z = y + away; else if (slots[from].alpha < 0.5) y = z - away; }
        ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo(x - Math.min(10, Math.abs(y - z) * 0.05), (y + z) / 2, x, z);
        stroke(this.#ink(kind > 1.5 ? "gold" : kind > 0.5 ? "warn" : "soft", 0.1 * view.faint), 0.7);
      }
      for (const name of ["threads", "open", "stages"]) for (const [at, until, from, to, slot, state, id, speed, lane] of this.#each(name, 9)) {
        const own = slots[slot], start = along(view, at), end = along(view, Math.min(until, view.end));
        if (at >= view.end || end < 0 || own.alpha < 0.01 || end - start < 0.4) continue;
        const many = Math.max(1, Math.ceil((end - start) / 14)), piece = { at, from, to, speed };
        ctx.beginPath();
        for (let i = 0; i <= many; i++) { const u = start + ((end - start) * i) / many; ctx[i ? "lineTo" : "moveTo"](u, across(view, slot, swing(piece, secondAt(view, u)).place, lane)); }
        const selected = view.choice?.ids;
        if (selected?.includes(id)) { stroke(this.#ink("ai", own.alpha), 2.6); continue; }
        stroke(this.#ink(STATES[state], own.alpha * (selected?.length ? 0.33 : 1) * (state === 0 ? 0.35 : state > 3 ? 0.8 : 0.285)), (state === 1 ? 0.725 : 1.23) * view.thick);
      }
    }
    for (const [at, slot, place, lane, kind, large] of this.#each("knots", 6)) {
      if (at < first || at > view.now || slots[slot].alpha < 0.01 || (lane < 0 && view.isNear) || kind === KNOT.handed) continue;
      const r = 1.385 * (1 + (view.thick - 1) * 0.55) * (kind ? 1.2 : 0.92 * large);
      this.#spot(ctx, kind ? 3 : 0, along(view, at), across(view, slot, place, lane), r, this.#ink(kind ? "bad" : "good", 0.8 * slots[slot].alpha));
    }
    for (const [x, y, r, shape, color, alpha] of this.#each("grains", 6)) this.#spot(ctx, shape, x, y, r, this.#ink(COLORS[color], alpha));
  }
  #spot(ctx, shape, x, y, r, color) {
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.beginPath();
    if (shape === 3) { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); } else ctx.arc(x, y, r, 0, TURN);
    ctx.fill();
  }
  show(view, dots, hand) {
    const { ctx, width, height } = this, x = Math.min(1, hand) * width, { canvas } = this.cloth;
    ctx.setTransform(this.dots, 0, 0, this.dots, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(canvas, 0, 0, x * this.dots, canvas.height, 0, 0, x, height);
    if (x < width) { ctx.globalAlpha = 0.34; ctx.drawImage(canvas, x * this.dots, 0, canvas.width - x * this.dots, canvas.height, x, 0, width - x, height); ctx.globalAlpha = 1; }
    for (let i = 0; i < dots.length; i += 6) { const [px, py, r, shape, color, alpha] = dots.slice(i, i + 6); if (shape === 1) this.#spot(ctx, 0, px, py, r * 0.55, this.#ink(COLORS[color], alpha * 0.22)); else this.#spot(ctx, shape, px, py, r, this.#ink(COLORS[color], alpha)); }
  }
}
