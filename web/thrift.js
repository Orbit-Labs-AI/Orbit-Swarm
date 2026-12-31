/** How much the sky may cost on this machine. */
export const THRIFT = { full: 0, softGas: 1, onePixel: 2, still: 3 };
const SLOW = 40, QUICK = 24, MANY = 40, AGAIN = 10_000, LONGEST = 600_000; // ms, ms, frames in a row, ms

/**
 * Hears how long each picture took to come while every one was wanted, and gives less when `MANY` in a row were slow: first a coarser gas, then one dot for each pixel, at last nothing moves by
 * itself any more. When it has been quick for a while it tries the step above again, and waits twice as long after each time that this was too much.
 */
export class Thrift {
  level = THRIFT.full;
  #slow = 0;
  #quick = 0;
  #patience = AGAIN;
  /** PASSED is the time since the picture before in ms. Says whether something has to change. */
  frame(passed) {
    this.#slow = passed > SLOW ? this.#slow + 1 : 0;
    this.#quick = passed < QUICK ? this.#quick + passed : 0;
    if (this.#slow >= MANY && this.level < THRIFT.still) return this.#go(1);
    if (this.#quick >= this.#patience && this.level > THRIFT.full) return this.#go(-1);
    return false;
  }
  #go(step) {
    if (step > 0 && this.tried) this.#patience = Math.min(LONGEST, 2 * this.#patience);
    this.tried = step < 0;
    this.level += step;
    this.#slow = this.#quick = 0;
    return true;
  }
}
