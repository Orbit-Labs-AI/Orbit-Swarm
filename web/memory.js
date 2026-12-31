import { markOf } from "./disc.js";

/**
 * What a browser keeps of a sky, so that whoever comes back finds it as he left it: where everything lay, the room that it had, and the form of each zone with the order of its stars. All of it are numbers and marks (disc.js): nothing that a
 * board says may be found on a disk.
 */
const round = (value) => Math.round(1000 * value) / 1000;
/** How the skies of a browser are called, and how many of other sizes are kept beside the one at hand. */
export const SKIES = "swarm sky ", KEPT = 6;

/** Keeps under NAME what TELL says, in place of the oldest one and of those of a version that still wrote names. A page that has gone dark, because its device was cut off, keeps nothing any more. */
export function keepSky(name, tell) {
  if (document.documentElement.hidden) return;
  const others = Object.keys(localStorage).filter((one) => one.startsWith(SKIES) && one !== name), ours = others.filter((one) => one.startsWith(SKIES + "#"));
  for (const one of [...others.filter((one) => !ours.includes(one)), ...ours.slice(0, Math.max(0, ours.length - KEPT))]) localStorage.removeItem(one);
  try { localStorage.setItem(name, tell()); } catch (error) { console.warn("sky: this browser keeps no places", error.name); }
}

/** The text to keep: KEY says for what the places were FOUND, ROOM is what everything may hold, ZONES are the names of its places. */
export const sealed = ({ key, found: { grain, height, last, nodes } }, { places }, zones, galaxies) => JSON.stringify({
  key: markOf(key), grain, height, last, zones: markOf(zones.join()), places: Array.from(places, (one) => one && [one.tasks, one.people]), // not every number has a place
  nodes: nodes.map(({ id, x, y, low, reach, disc, hasParts }) => [markOf(id), ...[x, y, low, reach, disc.x, disc.y, disc.reach].map(round), hasParts ? 1 : 0]),
  galaxies: galaxies.map(({ id, kept: { shape, given } }) => [markOf(id), shape, given]),
});

/** The same again: `galaxies` by the mark of their zone, `roomFor(zones)` what each place may hold if they are still the same, `foundFor(key, nodes)` the whole layout if nothing has changed, and `stood(nodes)` where each of NODES lay that was there. */
export function opened(text) {
  const { key, grain, height, last, zones, places, nodes, galaxies } = JSON.parse(text), lay = new Map(nodes.map(([mark, x, y, low, reach, dx, dy, far, hasParts]) => [mark, { x, y, low, reach, disc: { x: dx, y: dy, reach: far }, hasParts: hasParts > 0 }]));
  const put = (list) => list.filter(({ id }) => lay.has(markOf(id))).map((node) => ({ ...node, ...lay.get(markOf(node.id)) }));
  return {
    galaxies: Object.fromEntries(galaxies.map(([mark, shape, given]) => [mark, { shape, given }])),
    roomFor: (names) => (zones === markOf(names.join()) ? places.map((one) => one && { tasks: one[0], people: one[1] }) : undefined),
    foundFor: (asked, list) => (key === markOf(asked) ? { grain, height, last, nodes: put(list) } : undefined),
    stood: (list) => ({ grain, height, last, places: new Map(put(list).map((node) => [node.id, node])) }),
  };
}
