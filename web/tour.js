/** So long the hours away take when they are played, without what one waits for or reads on the way. */
const LASTS = 20_000;

/**
 * The hours that somebody was away, from FROM to TO in ms, with a halt at each of STOPS {at, id, title}: whatever came up then and still waits for him. It only looks. That he has seen it he says
 * himself, on the summary from which he came here (away.js).
 */
export class Tour {
  /** How many of the halts lie behind him, and whether he stands at the next one. */
  passed = 0;
  isHalted = false;
  constructor({ from, to }, stops) {
    Object.assign(this, { from, to, stops: stops.filter(({ at }) => at >= from && at <= to).sort((a, b) => a.at - b.at) });
  }
  isOf({ from, to } = {}) { return this.from === from && this.to === to; }
  get rate() { return Math.max(1, (this.to - this.from) / LASTS); }
  get next() { return this.stops[this.passed]; }
  /** As far as the hand may go by itself. */
  get goal() { return this.next?.at ?? this.to; }
  /** The hand has come to AT: says whether it has to halt there. */
  reaches(at) { return (this.isHalted = Boolean(this.next) && at >= this.next.at); }
  goOn() { if (this.isHalted) this.passed++; this.isHalted = false; }
  /** The hand was put to AT: what lies before that is behind him. */
  seek(at) { this.isHalted = false; this.passed = this.stops.filter((one) => one.at <= at).length; }
}
