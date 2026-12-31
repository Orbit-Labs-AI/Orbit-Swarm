import { scroller } from "./pane.js";
import { moves } from "./say.js";

/** One set of times and one curve for all that comes, goes and changes its place in a list. */
const COME = 460, MOVE = 380, GO = 200, SHINE = 1600, APART = 45, CURVE = "cubic-bezier(.16, 1, .3, 1)", NEAR = 300;
const still = { leave: (node) => node.remove(), end() {} };
const isNear = (at) => at.bottom > -NEAR && at.top < innerHeight + NEAR;

/**
 * Lets the children of PARENT come, go and change places like mail in an inbox, while they are rewritten from OLD to NEXT: the others make room, what is new fades
 * in from above where it belongs and shines for a moment, what leaves fades out where it was and the gap closes. All that one change brings is one movement, and one that comes into another
 * goes on from where everything just stands. leave() takes a node out, end() is called when all stand in their new places.
 */
export function flow(parent, old, next) {
  if (!moves() || document.hidden || !old.length) return still;
  const known = new Set(old), frame = parent.getBoundingClientRect();
  if (!isNear(frame)) return still;
  if (!next.some((node) => known.has(node))) return { leave: still.leave, end: () => void parent.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: GO, easing: "ease-out" }) };
  const from = new Map(old.filter((node) => node.nodeType === 1).map((node) => [node, node.getBoundingClientRect()]).filter(([, at]) => at.height && isNear(at)));
  return {
    leave(node) {
      const at = from.get(node);
      if (!at || parent.localName === "tbody") return node.remove();
      node.isLeaving = node.inert = true;
      node.flow?.cancel();
      Object.assign(node.style, { position: "absolute", top: `${at.top - frame.top + parent.scrollTop}px`, left: `${at.left - frame.left + parent.scrollLeft}px`, width: `${at.width}px`, height: `${at.height}px`, margin: "0" });
      parent.append(node);
      const gone = () => node.remove();
      node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: GO, easing: "ease-out", fill: "forwards" }).finished.then(gone, gone);
    },
    end() {
      const rows = [...parent.children].filter((node) => !node.isLeaving);
      for (const node of rows) node.flow?.cancel();
      const now = rows.map((node) => node.getBoundingClientRect());
      let came = 0;
      rows.forEach((node, i) => {
        const at = now[i], was = from.get(node);
        if (!isNear(at)) return;
        if (!was) {
          if (known.has(node)) return;
          const delay = Math.min(came++, 5) * APART;
          node.flow = node.animate([{ opacity: 0, transform: "translateY(-16px)" }, { opacity: 1, transform: "none" }], { duration: COME, delay, easing: CURVE, fill: "backwards" });
          node.animate([{ backgroundColor: "var(--ai-tint)" }, { backgroundColor: "transparent" }], { duration: SHINE, delay, easing: "ease-out" });
          return;
        }
        const x = was.left - at.left, y = was.top - at.top;
        if (Math.abs(x) + Math.abs(y) >= 1) node.flow = node.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], { duration: MOVE, easing: CURVE });
      });
    },
  };
}

const CALM = 2500;
let pointer = { at: -CALM, over: null };
document.addEventListener("pointermove", ({ pointerType, target }) => { if (pointerType !== "touch") pointer = { at: performance.now(), over: target }; }, { passive: true });
const topOf = (node) => (node === document.scrollingElement ? 0 : node.getBoundingClientRect().top);
/** Whether nothing may move in a list now: somebody reads further down, or moves the pointer in it and is about to press something. */
export const isInUse = (node) => Boolean(node?.isConnected) && (node.getBoundingClientRect().top < topOf(scroller()) || (performance.now() - pointer.at < CALM && node.contains(pointer.over)));
