import { band } from "./band.js";
import { h, render } from "./dom.js";
import { Ink } from "./ink.js";
import { COLORS, LANES, Loom } from "./loom.js";
import { learn, look, t, theme } from "./say.js";
import { Sparks } from "./sparks.js";
import { yarnOf } from "./yarn.js";

learn({ "How it came about: who was at work when, what was said, and what was finished": "Swarm 的时间脉络：谁在何时工作，说过什么，完成了什么" });

/** The colors of the page as the loom takes them; asked again when the theme changes. */
let dyes = null, dyedFor = "";
function dyeOf() {
  const worn = theme() + look();
  if (dyedFor === worn) return dyes;
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true }), probe = document.body.appendChild(document.createElement("i"));
  dyes = Object.fromEntries(COLORS.map((name) => { probe.style.color = `var(--${name})`; ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = getComputedStyle(probe).color; ctx.fillRect(0, 0, 1, 1); return [name, [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)]]; }));
  probe.remove();
  dyedFor = worn;
  return dyes;
}

/**
 * How the present came about, as threads through time: everybody of the swarm pulls one behind him, a message runs across from one to the other, and a task that is
 * done is a knot (band.js). It fills an element of the page. SEEK hears of another time that is wanted, POINT of what lies under the pointer, GO of what is chosen.
 */
export class Wake {
  /** NOW is the second at the right edge, END the one at which the record ends: in a young board there is room left between them. */
  view = { now: 0, end: 0, reed: 1, rate: 1, isNear: false, laneAt: new Float32Array(LANES), thick: 1, faint: 1, solid: 0, each: 1, lit: -1, slots: [] };
  sparks = new Sparks();
  size = null;
  key = "";
  #isAsked = false;

  constructor(node, { seek, point, go }) {
    Object.assign(this, { node, seek, point, go });
    node.classList.add("wake", "band");
    render(node, [h("canvas", { class: "cloth", role: "img", "aria-label": t("How it came about: who was at work when, what was said, and what was finished") }), band.parts(this)]);
    this.#lay(node.querySelector("canvas.cloth"));
    new ResizeObserver(() => { this.size = null; this.again(); }).observe(node);
  }
  #lay(canvas) {
    this.canvas = canvas;
    this.#begin();
    canvas.addEventListener("webglcontextlost", (event) => { event.preventDefault(); this.loom = null; });
    canvas.addEventListener("webglcontextrestored", () => { this.#begin(); this.again(); });
  }
  #begin() {
    try { this.loom = Loom.make(this.canvas) ?? Ink.make(this.canvas); } catch (error) { // the card doesn't take the shaders, and a canvas that has begun with it can't do anything else
      console.error("band: drawn without the graphics card", error);
      const next = this.canvas.cloneNode();
      this.canvas.replaceWith(next);
      this.canvas = next;
      this.loom = Ink.make(next);
    }
    Object.assign(this, { size: null, key: "", colors: null });
  }
  /** Draws the last picture once more, when the page has no reason of its own to ask for one. */
  again() {
    if (this.#isAsked || !this.input) return;
    this.#isAsked = true;
    requestAnimationFrame((now) => { this.#isAsked = false; if (this.show(this.input, now)) this.again(); });
  }

  #measure() {
    if (this.size) return true;
    const { clientWidth: width, clientHeight: height } = this.node, dots = Math.min(2, devicePixelRatio);
    if (!width || !height) return false;
    this.size = { width, height, dots, edge: parseFloat(getComputedStyle(this.node).getPropertyValue("--edge")) || 24 };
    this.loom?.size(width, height, dots);
    this.key = "";
    return true;
  }
  /** One picture of the moment that INPUT names; says whether something in it still moves by itself. */
  show(input, now = performance.now(), passed = 16) {
    this.input = input;
    if (!this.node.isConnected || !this.#measure() || !this.loom) return false;
    const colors = dyeOf();
    if (this.colors !== colors) { this.colors = colors; this.loom.paint(colors, theme() === "dark"); this.key = ""; }
    this.yarn = yarnOf(input.film).sync();
    this.view.choice = input.choice;
    this.view.lit = input.choice?.tracks[0]?.n ?? -1;
    if (this.yarn.feed(this.loom)) this.key = "";
    return band.show(this, input, now);
  }
}
