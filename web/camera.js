/** The camera over the sky, {x, y, z, k}: the point of the whole picture in its middle, the depth at which it looks, and how many times larger than in the whole one sees what lies there (space.js makes an eye of it). Sums alone, without the page. */
const { cosh, exp, log, sinh, sqrt, tanh, hypot, min, max } = Math;

/** The camera after a zoom by FACTOR at the point [px, py] of a picture of the size [w, h]: what lies under the pointer stays there. */
export function zoomAt({ x, y, z = 0, k }, [w, h], [px, py], factor, [least, most]) {
  const next = min(most, max(least, k * factor)), dx = px - w / 2, dy = py - h / 2;
  return { k: next, x: x + dx / k - dx / next, y: y + dy / k - dy / next, z };
}
/** The camera held over the picture: from far it stands in the middle, and the nearer it is, the farther it may go. What lies WIDER behind the picture or before it takes so many times its room. */
export function hold({ x, y, z = 0, k }, [w, h], wider = 1) {
  const far = 0.65 * (1 - 1 / k) * wider, keep = (at, size) => min(size * (0.5 + far), max(size * (0.5 - far), at));
  return { k, x: keep(x, w), y: keep(y, h), z };
}
/**
 * How far from its place in the picture, in px, the star may be seen towards which a hand zooms, for whoever sees K times as large and can come as near as NEAREST, in a seat of the size ROOM: from far wherever it is, so that the picture
 * stays under the hand, then closer and closer, and at the end right there. So whoever goes on has it before him all the way and never flies past all stars into nothing.
 */
export function leash(k, nearest, room) { const near = min(1, max(0, log(k) / log(nearest))); return near ? (0.35 * room * (1 - near)) / near : Infinity; }
/** The camera that shows the point [x, y, z] at the place [px, py] of a picture of the size [w, h], K times as large. */
export const lookAt = ([x, y, z = 0], [px, py], [w, h], k) => ({ x: x + (w / 2 - px) / k, y: y + (h / 2 - py) / k, z, k });

/**
 * The way from one camera to another, as somebody would fly it: straight in or out when both see the same place, otherwise back a little, over, and in again, so that one
 * never loses sight of where one is (van Wijk and Nuij, "Smooth and efficient zooming and panning", 2003). LONG says how far it is, at(share) gives the camera on the way.
 */
export function wayBetween(from, to, width) {
  const dx = to.x - from.x, dy = to.y - from.y, far = hypot(dx, dy), w0 = width / from.k, w1 = width / to.k, deep = (s) => (from.z ?? 0) + s * ((to.z ?? 0) - (from.z ?? 0));
  if (far < 0.01 * min(w0, w1)) {
    const long = log(w1 / w0) / Math.SQRT2;
    return { long: Math.abs(long), at: (s) => ({ x: from.x + s * dx, y: from.y + s * dy, z: deep(s), k: from.k * exp(-Math.SQRT2 * s * long) }) };
  }
  const bend = (w, sign) => { const b = (w1 * w1 - w0 * w0 + sign * 4 * far * far) / (4 * w * far); return log(sqrt(b * b + 1) - b); };
  const r0 = bend(w0, 1), r1 = bend(w1, -1), long = (r1 - r0) / Math.SQRT2;
  return {
    long,
    at(s) {
      const r = Math.SQRT2 * s * long + r0, share = (w0 / (2 * far)) * (cosh(r0) * tanh(r) - sinh(r0));
      return { x: from.x + share * dx, y: from.y + share * dy, z: deep(share), k: (width * cosh(r)) / (w0 * cosh(r0)) };
    },
  };
}
/** Soft to begin and soft to end. */
export const eased = (e) => (e < 0.5 ? 4 * e ** 3 : 1 - (2 - 2 * e) ** 3 / 2);
/** How long such a way takes, in milliseconds. */
export const lasting = (long) => min(1500, 520 + 240 * long);

const LARGEST = 46;
/** How large the radius of a star of middle size is on the screen: like the whole picture when one comes near, until it is a ball that fills the hand. */
export const starSize = (grain, k) => { const own = min(6.6, 0.3 * grain ** 0.96) * k; return own / (1 + (own / LARGEST) ** 3) ** (1 / 3); };
/**
 * How far a star sways around its place, in the picture, for whoever sees that K times as large, or not at all where nothing MOVES. Down to the nearest look at a whole zone, with stars NEAREST px apart, it is always
 * the same, so that coming nearer shows the same picture and nothing in it at another place; only beside a single star it stays as little on the screen.
 */
export const swayOf = (grain, k, nearest, moves) => (moves ? 3.2 * min(grain / nearest, 1 / k) : 0);
/** How near one has to be so that a star stands alone with its planets: its neighbors are at the border of a seat of this size. */
export const nearEnough = (grain, seat) => max(9, (0.62 * min(seat.width, 1.5 * seat.height)) / grain);
