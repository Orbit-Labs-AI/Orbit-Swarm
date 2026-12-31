import { Film } from "./film.js";
import { restAfter } from "./gate.js";

const ROOM = 8; // parts of the record that a page holds at the same time, some 160,000 messages and rows of the log
const TRIES = 3; // after how many times that a part did not come one is told
/**
 * Keeps a film in step with the board: the whole stretch first with its newest part, then the older parts one by one, and all the time what has just changed. Each of these is the same question, what happened between
 * two moments, and its answer takes the place of what was known of that time. What did not come is asked for again until it does, so that a picture of the present never stands still for good.
 * READ asks the hub, SHOW is given a film that begins anew, HEARD hears that there is more in it.
 */
export class Reel {
  film = null;
  /** The record, or a part of it, has not come after several times. */
  failed = false;
  #view = null;
  #since = Infinity;
  #wanted = [];
  #laid = [];
  #isBusy = false;
  #tries = 0;
  #goOn;
  constructor({ read, show, heard }) { Object.assign(this, { read, show, heard }); }

  /** Another view or another chapter: everything from before is forgotten, and an answer that is still on its way to it as well. */
  begin() {
    this.#view = {};
    Object.assign(this, { film: null, failed: false });
    [this.#since, this.#wanted, this.#laid, this.#isBusy, this.#tries] = [Infinity, [], [], false, 0];
    this.#work();
  }
  /** Something of the time from AT on has changed. */
  changed(at) {
    this.#since = Math.min(this.#since, at);
    this.#work();
  }
  /** The hand comes to SECOND: what is said there and soon after has to be at hand before anything else. */
  want(second) {
    const { parts } = this.film, i = parts.indexOf(this.film.partAt(second));
    this.#wanted = [parts[i], parts[i + 1]].filter((part) => part && !part.isHere);
    this.#lay(this.#wanted);
    this.#work();
  }
  /** Asks at once for what did not come. */
  retry() {
    this.failed = false;
    this.#tries = 0;
    this.#goOn?.();
  }

  /** What to ask for next: the whole, then the present before the part under the hand, and that before the others, the newest of them first. */
  #next() {
    const { film } = this;
    if (!film) return { span: {} };
    if (this.#since < Infinity) return { since: this.#since, span: { since: this.#since } };
    const isLaid = (part) => this.#laid.some((one) => one.part === part), missing = film.parts.filter((one) => !one.isHere && !isLaid(one));
    const part = this.#wanted.find((one) => missing.includes(one)) ?? (film.parts.filter((one) => one.isHere).length + this.#laid.length < ROOM ? missing.at(-1) : undefined);
    return part && { part, span: { since: film.time(part.from), until: film.time(part.to) } };
  }
  async #work() {
    if (!this.#view || this.#isBusy) return;
    const { film } = this, next = this.#next(), view = this.#view;
    if (!next) return this.#lay(this.#laid.map(({ part }) => part));
    const { since, part, span } = next;
    this.#isBusy = true;
    if (since) this.#since = Infinity;
    try {
      const found = await this.read(span);
      if (view !== this.#view) return;
      this.#tries = 0;
      this.failed = false;
      if (!film) this.show(this.film = new Film(found));
      else if (part) {
        this.#laid.push({ part, found });
        this.#lay(this.#wanted);
      } else {
        for (const { from } of film.take(found)) this.#since = Math.min(this.#since, from);
        this.heard();
      }
    } catch (error) {
      if (view !== this.#view) return;
      console.warn("sky: a part of the record did not come", error);
      if (since) this.#since = Math.min(this.#since, since);
      if (++this.#tries === TRIES) { this.failed = true; this.heard(); }
      await new Promise((done) => { this.#goOn = done; setTimeout(done, restAfter(this.#tries + 3)); });
      if (view !== this.#view) return;
    }
    this.#isBusy = false;
    this.#work();
  }
  /** Takes the parts among WHICH that have come into the film, all at once, because whoever draws from it begins anew each time. */
  #lay(which) {
    const ready = this.#laid.filter(({ part }) => which.includes(part));
    if (!ready.length) return;
    this.#laid = this.#laid.filter((one) => !ready.includes(one));
    const { film } = this, here = () => film.parts.filter((part) => part.isHere), near = film.parts.indexOf(ready[0].part);
    for (const { found } of ready) film.take(found);
    while (here().length > ROOM) film.drop(here().reduce((far, part) => (Math.abs(film.parts.indexOf(part) - near) > Math.abs(film.parts.indexOf(far) - near) ? part : far)));
    this.heard();
  }
}
