import { route } from "./route.js";

const onPhone = matchMedia("(max-width: 759px)"), hasRoom = matchMedia("(min-width: 760px)");
const paneOf = () => document.querySelector(".pane");
/** What scrolls a place: its own pane, and on a phone the window. */
export const scroller = () => (!onPhone.matches && paneOf()) || document.scrollingElement;
/** Whether the place still shows beside what lies over it. On a phone that takes the whole window. */
export const isBeside = () => hasRoom.matches;
export const isPhone = () => onPhone.matches;
/** How wide the place is now; what changes its form with the room for it asks here and not for the window. */
export const room = () => paneOf()?.clientWidth || innerWidth;
/** The same without its edges: what stands below its name is as wide as that line. */
export const inner = () => document.querySelector("main > .headline")?.clientWidth || room() - 80;

const kind = () => (document.querySelector("main :is(.graph, .stage)") ? "picture" : "list");

/** The rows of what is open, in whatever list they stand: they say so themselves. */
let marked = [];
export function mark(open = route().params.open) {
  const ref = open && new URLSearchParams({ open }).toString(), now = ref ? [...document.querySelectorAll(`main a[href$="${ref}"], main a[href*="${ref}&"]`)] : [];
  for (const node of marked) if (!now.includes(node)) node.removeAttribute("aria-current");
  for (const node of now) node.setAttribute("aria-current", "true");
  return (marked = now)[0];
}
const WAYS = { ArrowDown: [0, 1], ArrowUp: [0, -1], ArrowRight: [1, 0], ArrowLeft: [-1, 0] };
const middleOf = (node) => { const { left, top, width, height } = node.getBoundingClientRect(); return [left + width / 2, top + height / 2]; };
/** The next one of its kind in the direction of an arrow key: in a list the row below or above, in a picture the nearest on that side. */
export function nextTo(from, key) {
  const [right, down] = WAYS[key] ?? [], all = [...document.querySelectorAll("main a." + from.classList[0] + '[href*="open="], main button.' + from.classList[0])].filter((node) => node.checkVisibility());
  if (right === undefined || !from.isConnected) return undefined;
  if (kind() === "list") return right ? undefined : all[all.indexOf(from) + down];
  const [x, y] = middleOf(from), away = (node) => { const [a, b] = middleOf(node), along = right * (a - x) + down * (b - y), beside = right ? Math.abs(b - y) : Math.abs(a - x); return along > 4 ? along + 3 * beside : Infinity; };
  return all.map((node) => [away(node), node]).filter(([far]) => far < Infinity).sort((a, b) => a[0] - b[0])[0]?.[1];
}
