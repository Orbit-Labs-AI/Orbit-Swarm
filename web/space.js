import { chanceOf } from "./disc.js";

/**
 * The sky has three dimensions: x to the right and y down as on the page, in pixels of the whole picture, and z towards whoever looks. An eye looks at it, {x, y, z, f, cx, cy}: where it stands, how strongly
 * things grow as they come nearer, and which point of the picture lies straight ahead. The same sums are in the shaders (shade.js).
 */
const { sin, cos, sqrt, hypot, max, min } = Math;
/** How far the eye stands from a picture of this size, which decides how deep it feels. */
export const depthIn = ({ width, height }) => 1.02 * max(width, 1.25 * height, 520);
/** The eye of a camera {x, y, z, k}, which sees what lies at the depth z K times as large. ASIDE is how far it leans to the side, in pixels of the screen: what lies at that depth stays where it is, everything before and behind it moves. */
export function eyeOf({ x, y, z = 0, k }, { width, height, focal }, [ax, ay] = [0, 0]) { return { x: x + ax / k, y: y + ay / k, z: z + focal / k, f: focal, cx: width / 2 + ax, cy: height / 2 + ay, near: z }; }
/** How many times larger than in the whole picture something at the depth Z is seen; nothing behind the eye. */
export const largeAt = (eye, z = 0) => { const away = eye.z - z; return away > 1e-3 ? eye.f / away : 0; };
/** Whether something at the depth Z can be told: what one has nearly reached has faded (clearly in shade.js), and what one has passed is gone. */
export const isTold = (eye, z) => eye.z - z > 0.3 * (eye.z - eye.near);
/** Where a place is seen: [x, y] on the screen and how large things are there. */
export function seenBy(eye, x, y, z = 0) { const k = largeAt(eye, z); return [(x - eye.x) * k + eye.cx, (y - eye.y) * k + eye.cy, k]; }
/** The way back: what lies at the depth Z under a point of the screen. */
export function under(eye, px, py, z = 0) { const k = largeAt(eye, z); return [(px - eye.cx) / k + eye.x, (py - eye.cy) / k + eye.y]; }
/** The same camera, only that it is told by what it sees at the depth Z. */
export const toDepth = ({ x, y, z = 0, k }, focal, to) => ({ x, y, z: to, k: focal / max(1e-3, z + focal / k - to) });

/** Where the place [u, v, height] of a galaxy lies in space. SPOT says where that has its middle, how large a grain is, how it is turned, and how its plane lies: [cos, sin] of its lean on the page, how round it looks, how steeply it goes into the depth. */
export function liesAt({ x, y, z, grain, spin, lean: [c, s, flat, sunk] }, [u, v, h = 0]) {
  const a = cos(spin), b = sin(spin), p = a * u - b * v, q = b * u + a * v, w = q * flat - h * sunk;
  return [x + grain * (p * c - w * s), y + grain * (p * s + w * c), z + grain * (q * sunk + h * flat)];
}
/** Where in space something lies that from far is seen at the point [x, y] of the picture and NEAR times as large as in its middle. */
export const placedAt = ({ width, height, focal }, [x, y], near) => [width / 2 + (x - width / 2) / near, height / 2 + (y - height / 2) / near, focal * (1 - 1 / near)];
/** How a galaxy of this SHAPE lies. */
export const leanOf = ({ flat, lies, side }) => [cos(lies), sin(lies), flat, side * sqrt(max(0, 1 - flat * flat))];
/** How deep in space the zone ID lies, as a share of the way to the eye: some nearer, most behind the middle. */
export const deepOf = (id) => 0.24 - 0.62 * chanceOf(id + " deep9005");
/** How far a round plate of radius one, seen so, reaches in the direction [ux, uy]. */
export const spanOf = ([c, s, flat], ux, uy) => hypot(ux * c + uy * s, flat * (uy * c - ux * s));
/** How far its edge is in that direction. */
export const edgeAt = ([c, s, flat], ux, uy) => 1 / hypot(ux * c + uy * s, (uy * c - ux * s) / flat);
/** A point of a curve through space with two handles. */
export function onWay([a, b, c, d], t) { const f = 1 - t, i = f * f * f, j = 3 * f * f * t, k = 3 * f * t * t, l = t * t * t; return [0, 1, 2].map((n) => i * a[n] + j * b[n] + k * c[n] + l * d[n]); }
/** How a road of the web swings beside its curve after the share T of it, by its SEED and how BROAD it is; the same sum is in shade.js. */
export function swing(t, seed, broad) {
  const soft = (x) => { const e = clamp(x / 0.2, 0, 1); return e * e * (3 - 2 * e); }, belly = broad * soft(t) * soft(1 - t);
  return [belly * (sin(4.7 * t + seed) + 0.45 * sin(11.3 * t + 2.1 * seed)), belly * (cos(5.3 * t + 1.7 * seed) + 0.45 * cos(12.9 * t + 0.9 * seed)), belly * sin(3.9 * t + 2.6 * seed)];
}
/** A way through space as EYE sees it: of each of its four POINTS how far aside it is and how far away, so that all of the way is seen in perspective and not only its ends, and how it SWINGS, [seed, broad], where it follows a road. */
export const wayIn = (eye, points, [seed, broad] = [0, 0]) => ({ points: points.flatMap(([x, y, z]) => [(x - eye.x) * eye.f, (y - eye.y) * eye.f, eye.z - z]), seed, broad, f: eye.f, cx: eye.cx, cy: eye.cy });
/** The same for a way that is given by four points of the screen, [x, y] one behind the other. */
export function wayOn(eye, points) { const far = eye.z - eye.near; return { points: [0, 2, 4, 6].flatMap((i) => [(points[i] - eye.cx) * far, (points[i + 1] - eye.cy) * far, far]), seed: 0, broad: 0, f: eye.f, cx: eye.cx, cy: eye.cy }; }
/** Where one is on it after the share U: [x, y] on the screen and how large things are there. Who comes back takes the same road, so its swing is counted from the other end (BROAD below zero). The same sum is in light.js. */
export function along({ points, seed, broad, f, cx, cy }, u) {
  const v = 1 - u, parts = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u], sum = (n) => parts.reduce((all, part, i) => all + part * points[3 * i + n], 0), [a, b, c] = broad ? swing(broad < 0 ? v : u, seed, Math.abs(broad)) : [0, 0, 0], away = max(1e-3, sum(2) - c);
  return [cx + (sum(0) + f * a) / away, cy + (sum(1) + f * b) / away, f / away];
}
export const clamp = (value, least, most) => min(most, max(least, value));
