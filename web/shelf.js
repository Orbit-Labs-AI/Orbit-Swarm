/** How the room of a wake is shared out: pure sums, without the page. */
const MINUTE = 60_000, DAY = 1440 * MINUTE, STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880].map((m) => m * MINUTE), WIDEST = 5;

/** Times between FROM and TO that are worth a name, as many as there is room for. */
export function hoursOf(from, to, width) {
  const every = STEPS.find((ms) => (ms / (to - from)) * width > 72) ?? 7 * DAY, shift = new Date(from).getTimezoneOffset() * MINUTE, found = [];
  for (let at = Math.ceil((from - shift) / every) * every + shift; at < to; at += every) {
    const x = ((at - from) / (to - from)) * width, d = new Date(at);
    if (x > 16 && x < width - 18) found.push({ at, x, isDay: !d.getHours() && !d.getMinutes() });
  }
  return found;
}
/** What the states of a task and of a session mean for whoever looks back: something rests, is worked on or tested, waits for an answer, or stands still. */
const PHASE = { waiting: "rests", ready: "rests", doing: "works", verify: "tested", landing: "tested", held: "stands", starting: "works", working: "works", idle: "rests", asks: "asks", blocked: "stands", lost: "stands" };
/**
 * The life of a task, or of a session, as pieces of time out of its TRACK of seconds and states, as far as it had come by SECOND: {phase, from, to}, and {phase: "done", from} where it was finished.
 * What was called off or closed ends without a mark.
 */
export function lifeOf(track, states, second, isTask) {
  const found = [];
  for (let i = 0; i < track.length && track[i] <= second; i += 2) {
    const name = states[track[i + 1]], phase = PHASE[!isTask && name === "waiting" ? "asks" : name], from = Math.max(0, track[i]), to = Math.max(from, Math.min(second, track[i + 2] ?? second)), last = found.at(-1);
    if (name === "done") found.push({ phase: "done", from });
    else if (phase && last?.phase === phase && last.to === from) last.to = to;
    else if (phase) found.push({ phase, from, to });
  }
  return found;
}
/** The SLOTS in the order in which they lie in the band: the richest in the middle, like the disc of a galaxy seen from the side. */
export function galaxy(slots, richness) {
  const found = [];
  [...slots].sort((a, b) => richness(b) - richness(a)).forEach((slot, i) => (i % 2 ? found.push(slot) : found.unshift(slot)));
  return found;
}
/** The bundles below each other: threads are equally thick in all of them, so that how wide a bundle is can be compared. */
export function shelve(widths, height) {
  const pitch = Math.min(WIDEST, height / Math.max(1, widths.reduce((sum, n) => sum + Math.max(1.6, 0.74 * n + 0.8), 0)));
  let y = 0;
  const rows = widths.map((n) => { const room = Math.max(1.6, 0.74 * n + 0.8) * pitch, row = { y: y + room / 2, room }; y += room; return row; });
  const spare = Math.max(0, height - y) / Math.max(1, widths.length);
  return rows.map(({ y, room }, i) => ({ y: y + spare * (i + 0.5), pitch, room: room + spare }));
}
