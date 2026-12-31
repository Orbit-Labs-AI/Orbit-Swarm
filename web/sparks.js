import { COLORS } from "./loom.js";

const DISC = 0, GLOW = 1, INK = Object.fromEntries(COLORS.map((name, i) => [name, i]));

/** What stands or moves upon the cloth for one picture, as rows of numbers for the loom: discs and lights. */
export class Sparks {
  dots = [];
  begin() { this.dots.length = 0; }
  #dot(shape, x, y, r, color, alpha) { if (alpha > 0.004) this.dots.push(x, y, r, shape, INK[color], alpha); }
  disc(x, y, r, color, alpha = 1) { this.#dot(DISC, x, y, r, color, alpha); }
  glow(x, y, r, color, alpha = 1) { this.#dot(GLOW, x, y, r, color, alpha); }
}
