/** Whoever needs help outside the picture: a mark at its border points there. Sums alone, without the page. */
import { CODE } from "./orbits.js";
import { seenBy } from "./space.js";

/** Everybody who needs help or was told to stop, and every task on hold, where it stands on the screen: a star only once, those who wait the longest first. */
export function troubled(view) {
  const { orbits, scene, film, beads, spots, eye } = view, found = [], stars = new Set(), held = film.taskStates.indexOf("held");
  for (const { session, state, since, body, at } of orbits.people.values()) if ((body.code === CODE.helps || state === "held") && spots[body.place]) { found.push({ ref: "session/" + session.name, isHeld: state === "held", since, place: film.zoneIn(body.place), star: body.task, at }); if (body.task) stars.add(body.task); }
  for (const { task, state: how, since } of scene.bodies.values()) if (how === held && spots[task.zone] && !stars.has(task.id)) found.push({ ref: "task/" + task.id, isHeld: true, since: film.time(since), place: task.zone, star: task.id, at: beads.placeOf(beads.indexOf(task.id), view) });
  return found.sort((a, b) => a.since - b.since).map((one) => { const [x, y] = seenBy(eye, ...one.at); return { ...one, x, y }; });
}

const NEAR = 40, TALL = 28, DROP = 12, GAP = 8, LEAST = 60;

/**
 * The marks for TARGETS, {x, y, ...} in places of the screen, whichever lie outside FRAME, {left, top, right, bottom}. A mark stands where the way from the middle of the frame to its target leaves
 * it; those of one PLACE share a mark, and so do targets whose marks would lie closer than NEAR. It points to the first of them, which is the most important.
 */
export function beyond(targets, { left, top, right, bottom }) {
  const marks = [], [mx, my] = [(left + right) / 2, (top + bottom) / 2], [w, h] = [(right - left) / 2, (bottom - top) / 2];
  for (const target of targets) {
    const dx = target.x - mx, dy = target.y - my, share = Math.min(w / Math.abs(dx || 1e-6), h / Math.abs(dy || 1e-6));
    if (share >= 1) continue;
    const x = mx + dx * share, y = my + dy * share, known = marks.find((one) => (target.place !== undefined && one.targets[0].place === target.place) || Math.hypot(one.x - x, one.y - y) < NEAR);
    if (known) known.targets.push(target);
    else marks.push({ x, y, angle: Math.atan2(dy, dx), targets: [target] });
  }
  return marks;
}

/**
 * Gives the name of each mark its room, the important ones first: beside its drop towards the middle of FRAME, on the other side, or as much of it as goes in; where hardly anything would, the drop stands
 * alone. WIDE says how wide the name of a mark is. Afterwards each has `isLeft` and `room`, and `box` is what it takes: [x, y, width, height].
 */
export function named(marks, { left, right }, wide) {
  const drops = marks.map(({ x, y }) => [x - DROP, y - TALL / 2, 2 * DROP, TALL]), taken = [...drops];
  marks.forEach((mark, i) => {
    const { x, y } = mark, own = wide(mark), beside = taken.filter((box) => box !== drops[i] && box[1] < y + TALL / 2 && box[1] + box[3] > y - TALL / 2), isLeft = x > (left + right) / 2;
    const free = (isLeft) => (isLeft ? x - DROP - Math.max(left - DROP, ...beside.filter((box) => box[0] < x).map((box) => box[0] + box[2] + GAP)) : Math.min(right + DROP, ...beside.filter((box) => box[0] > x).map((box) => box[0] - GAP)) - x - DROP);
    const [side, room] = [isLeft, !isLeft].map((way) => [way, Math.min(own, free(way))]).sort((a, b) => b[1] - a[1])[0], width = room >= Math.min(own, LEAST) ? room : 0;
    Object.assign(mark, { isLeft: side, room: width, box: [side ? x - DROP - width : x - DROP, y - TALL / 2, 2 * DROP + width, TALL] });
    taken.push(mark.box);
  });
  return marks;
}
