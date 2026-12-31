// One set of values for every picture of the documents, taken from the page itself: its colors stand in web/type.css, its signs in web/icons.js and nowhere else. docs/assets/STYLE.md shows them.
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../../web/type.css", import.meta.url), "utf8"), root = css.slice(css.indexOf(":root"), css.indexOf('[data-look="navy"]'));
const NAMES = { ground: "ground", raised: "raised", ink: "ink", soft: "soft", line: "line", track: "track", blue: "ai", gold: "good", brown: "good-text", orange: "warn", red: "bad", onGold: "on-good" };
const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
/** SHARE of the color A on B. */
export const mix = (a, b, share) => { const [from, onto] = [a, b].map(channels); return "#" + from.map((one, i) => Math.round(one * share + onto[i] * (1 - share)).toString(16).padStart(2, "0")).join(""); };

/** The colors of a picture on GROUND, "light" or "dark". Blue is at work, gold is done, orange waits or is worth a look, red went wrong; all else is ink. */
export function colors(ground) {
  const own = Object.fromEntries(Object.entries(NAMES).map(([name, token]) => {
    const [, light, dark = light] = root.match(new RegExp("--" + token + ": (?:light-dark\\()?(#\\w{6})(?:, (#\\w{6})\\))?")) ?? [];
    if (!light) throw Error("web/type.css has no color --" + token);
    return [name, ground === "dark" ? dark : light];
  }));
  const tint = (name, share) => mix(own[name], own.ground, share);
  return { ...own, area: tint("track", 0.5), deep: tint("track", 0.95), deeper: mix(own.ink, own.track, 0.035), deepest: mix(own.ink, own.track, 0.07), paleBlue: tint("blue", 0.12), paleGold: tint("gold", 0.16), paleRed: tint("red", 0.1) };
}

/** The signs of the page. Its modules expect a browser; for the shapes alone a few empty places are enough. */
Object.assign(globalThis, { addEventListener() {}, matchMedia: () => ({ addEventListener() {} }), localStorage: { getItem() {}, setItem() {} }, location: { hash: "", search: "" }, document: { documentElement: { dataset: {} }, addEventListener() {} } });
export const { LOOKS, SIGNS, MODELS } = await import("../../web/icons.js");

export const CORNER = 14;
/** A window: round corners, a hair line that holds it on a page of its own color, and a soft shadow. */
export const frame = (ground) => "border-radius: " + CORNER + "px; box-shadow: " + (ground === "dark"
  ? "0 0 0 1px rgb(158 172 192 / .28), 0 6px 20px rgb(4 6 12 / .3)"
  : "0 0 0 1px rgb(20 26 36 / .13), 0 1px 2px rgb(20 26 36 / .05), 0 6px 20px rgb(20 26 36 / .09)") + ";";
