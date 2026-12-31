/** How quickly a thread goes over to a new place in its bundle, for each second of the record. After ten minutes it is there. */
export const HASTE = 1 / 95;
const CLOSED = "closed";
/** Where a piece is at SECOND and how it moves on: it swings to its place like a door with a damper, so that neither place nor speed ever jumps. */
export function swing({ at, from, to, speed }, second) {
  const past = Math.max(0, second - at), away = from - to, push = speed + HASTE * away, fade = Math.exp(-HASTE * past);
  return { place: to + (away + push * past) * fade, speed: (speed - HASTE * push * past) * fade };
}

/** The last of the rising LIST whose KEY isn't later than SECOND. */
function lastBy(list, key, second) {
  let low = 0, high = list.length;
  while (low < high) { const middle = (low + high) >> 1; if (list[middle][key] <= second) low = middle + 1; else high = middle; }
  return list[low - 1];
}

/**
 * Everybody of the swarm as a thread through time. Each zone is a bundle; slot 0 is the lead, slot n the zone n - 1. Whoever comes joins at the
 * edge, whoever leaves is closed up, so a bundle is as wide as many are there. A piece is one stretch of a thread with one state and one
 * place to go to: {thread, slot, at, until, from, speed, to, state}. What has been stays as it was; only the end of the record is written on.
 * From near everybody has a lane instead, straight and his alone for as long as he is there.
 */
export class Streams {
  threads = new Map();
  pieces = [];
  #rows = [];
  #lanes = [];
  #widths = [];
  #sides = [];
  #states;

  constructor(film) {
    this.#states = film.sessionStates;
    const turns = [];
    for (const s of film.sessions.values()) { const thread = this.#thread(s); for (let i = 0; i < s.track.length; i += 2) turns.push([s.track[i], thread, film.sessionStates[s.track[i + 1]]]); }
    turns.sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < turns.length;) {
      const second = turns[i][0], bySlot = new Map();
      for (; i < turns.length && turns[i][0] === second; i++) bySlot.set(turns[i][1].slot, [...(bySlot.get(turns[i][1].slot) ?? []), turns[i]]);
      for (const [slot, own] of bySlot) this.#turn(slot, second, own);
    }
  }
  #thread(session) {
    const thread = { session, n: this.threads.size, slot: session.role === "lead" ? 0 : session.zone + 1, pieces: [], from: Infinity, until: -Infinity };
    this.threads.set(session.name, thread);
    return thread;
  }

  /** What became of somebody at SECOND, as the board tells it now. */
  write(session, second, state) {
    const thread = this.threads.get(session.name) ?? this.#thread(session);
    this.#turn(thread.slot, second, [[second, thread, this.#states[state]]]);
  }
  #turn(slot, second, turns) {
    const row = (this.#rows[slot] ??= []), before = row.length;
    for (const [, thread, state] of turns) {
      const place = row.indexOf(thread);
      thread.state = state;
      if (state !== CLOSED && place < 0) { (this.#sides[slot] = !this.#sides[slot]) ? row.push(thread) : row.unshift(thread); this.#seat(thread, second); }
      else if (state === CLOSED && place >= 0) { row.splice(place, 1); this.#end(thread, second); }
    }
    row.forEach((thread, i) => this.#go(thread, second, i - (row.length - 1) / 2));
    if (row.length !== before) (this.#widths[slot] ??= []).push({ at: second, n: row.length });
  }
  /** The lane that has been free for the longest, so that there is room behind everybody for his name; one that nobody used for two hours is given up. */
  #seat(thread, second) {
    const lanes = (this.#lanes[thread.slot] ??= []), free = (lane) => lane.until <= second, isKept = (lane) => lane.until > second - 7200;
    const waits = lanes.filter((lane) => free(lane) && isKept(lane)).sort((a, b) => a.until - b.until)[0] ?? lanes.find((lane) => free(lane) && !isKept(lane)) ?? lanes[lanes.push({ n: lanes.length }) - 1];
    waits.until = Infinity;
    thread.lane = thread.seat = waits.n;
    thread.from = Math.min(thread.from, second);
    thread.until = Infinity;
  }
  #end(thread, second) {
    const last = thread.pieces.at(-1);
    if (last?.until === Infinity) last.until = second; // who came and went in one moment has none of his own, and what he had before stays as it was
    if (thread.state === CLOSED) this.#lanes[thread.slot][thread.seat].until = thread.until = second;
  }
  #go(thread, second, to) {
    const last = thread.pieces.at(-1), isOpen = last?.until === Infinity;
    if (isOpen && last.to === to && last.state === thread.state) return;
    if (isOpen && last.at === second) return void Object.assign(last, { to, state: thread.state });
    const { place: from, speed } = isOpen ? swing(last, second) : { place: to, speed: 0 };
    if (isOpen) this.#end(thread, second);
    const piece = { thread, slot: thread.slot, at: second, until: Infinity, from, speed, to, state: thread.state, lane: thread.seat };
    this.pieces.push(piece);
    thread.pieces.push(piece);
  }

  /** The lane somebody had at SECOND: whoever goes and comes back may get another one. */
  laneOf(name, second) { const pieces = this.threads.get(name)?.pieces ?? []; return (lastBy(pieces, "at", second) ?? pieces[0])?.lane; }
  /** Where in its bundle somebody is at SECOND, in threads from the middle; undefined when he isn't there. */
  place(name, second) {
    const piece = lastBy(this.threads.get(name)?.pieces ?? [], "at", second);
    return piece && piece.until > second ? swing(piece, second).place : undefined;
  }
  /** The nearest place he ever had, for what is told of somebody a moment before he came or after he left. */
  near(name, second) {
    const pieces = this.threads.get(name)?.pieces ?? [], piece = lastBy(pieces, "at", second) ?? pieces[0];
    return piece ? swing(piece, Math.min(second, piece.until)).place : undefined;
  }
  /** How many are in the bundle of SLOT at SECOND, and the most that ever were between FROM and SECOND. */
  width(slot, second) { return lastBy(this.#widths[slot] ?? [], "at", second)?.n ?? 0; }
  /** How many there were on the average in each of N equal parts between FROM and TO. */
  widths(slot, from, to, n) {
    const list = this.#widths[slot] ?? [], step = (to - from) / n, found = new Float32Array(n);
    list.forEach(({ at, n: many }, i) => {
      const a = Math.max(0, (at - from) / step), b = Math.min(n, ((list[i + 1]?.at ?? Infinity) - from) / step);
      for (let k = Math.floor(a); k < b; k++) found[k] += many * (Math.min(k + 1, b) - Math.max(k, a));
    });
    return found;
  }
  most(slot, from, second) { const list = this.#widths[slot] ?? []; return Math.max(this.width(slot, from), 0, ...list.filter((w) => w.at > from && w.at <= second).map((w) => w.n)); }
  /** Who has LANE of SLOT at SECOND. */
  at(slot, lane, second) { for (const one of this.threads.values()) if (one.slot === slot && one.lane === lane && one.from <= second && one.until > second) return one; }
  /** Everybody who is there at SECOND: {thread, piece, place}. */
  there(second) {
    const found = [];
    for (const thread of this.threads.values()) {
      if (thread.from > second || thread.until <= second) continue;
      const piece = lastBy(thread.pieces, "at", second);
      if (piece?.until > second) found.push({ thread, piece, place: swing(piece, second).place });
    }
    return found;
  }
}
