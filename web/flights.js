import { Rows } from "./beads.js";
import { chanceOf } from "./disc.js";
import { TONE } from "./shade.js";

const LOGGED = { "task.done": TONE.good, "task.held": TONE.bad, "task.returned": TONE.bad };
/** How a vote or an approval ended, as a ring around whoever asked for it. */
const ENDED = { pass: TONE.good, fail: TONE.bad };
const NEVER = -Infinity;
/** What is kept back stands still after this share of its way. */
export const HALT = 0.5;

/** Sorted instances stay on the card. The two equal-time boundaries move, not the instances. */
class Window {
  rows = new Rows(8);
  times = [];
  start = 0;
  end = 0;
  floor = 0;
  crossed = 0;
  get length() { return this.times.length; }
  /** STOP is the share of the way after which it stands still, 0 for one that arrives; WEIGHT how much stronger it is than others. */
  add(at, second, a, b, tone, { level = 0, stop = 0, weight = 0 } = {}) {
    const whole = Math.floor(second);
    this.times.push(at);
    this.rows.add(whole, second - whole, a, b, tone, level, stop, weight);
  }
  after(at) {
    let low = 0, high = this.times.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.times[mid] <= at) low = mid + 1; else high = mid;
    }
    return low;
  }
  advance(at, span, jump) {
    const before = this.end;
    this.end = this.after(at);
    this.crossed = jump ? 0 : this.end - before;
    if (jump) this.floor = this.end;
    this.start = Math.max(jump ? 0 : this.start, this.floor, Math.min(before, this.after(at - span)));
  }
}

/**
 * Every light of a film with the seats between which it flies: one for each reader of a message, one that stops halfway for what is kept back, a ring where nobody is seen to get it and around whoever
 * hears how a vote or an approval ended, and one for each row of the log.
 */
export class Flights {
  mail = new Window();
  log = new Window();
  seats = new Rows(16);
  actors = [];
  #byRef = new Map();
  #sitting = [];
  #lights = 0;
  #messages = 0;
  #events = 0;
  #fates = 0;
  #stations = new Map();
  #at = NEVER;
  #seek;
  #placed = 0;
  #assigned = 0;
  constructor(film) {
    this.film = film;
    this.sync();
  }
  #seat(ref, id, zone) {
    if (this.#byRef.has(ref)) return this.#byRef.get(ref);
    const index = this.actors.push({ id, ref, zone }) - 1;
    this.#byRef.set(ref, index);
    this.seats.add(-1, 0, zone, chanceOf(ref) * 2 * Math.PI, ...new Array(12).fill(0));
    return index;
  }
  /** Where the one with the number N among the seats of the film was at SECOND: beside the star that he had in hand then. Whoever is no session is met in the middle. */
  #seatOf(n, second) { return this.#sit(this.film.seats[n], second, n); }
  #sit(ref, second, n = ref) {
    const { film } = this, known = (this.#sitting[n] ??= { session: film.sessions.get(ref.slice(ref.indexOf("/") + 1)), seats: new Map() }), { session, seats } = known, task = session && film.jobAt(session, second);
    if (!seats.has(task)) seats.set(task, this.#seat(task ? ref + " " + task : ref, ref.slice(ref.indexOf("/") + 1), !session || session.role === "lead" ? -1 : film.tasks.get(task)?.zone ?? session.zone));
    return seats.get(task);
  }
  /** Where a message was to go that nobody has got. */
  #aim(id, second) {
    const { session, zone } = this.film.aimOf(id);
    return session ? this.#sit("session/" + session, second) : zone >= 0 ? this.#seat("zone/" + zone, "", zone) : this.#seat("middle", "", -1);
  }
  /** At which station of its route the relay ID is with the lights that set out at SECOND. */
  #station(id, second) {
    const known = this.#stations.get(id);
    if (known?.second === second) return known.n;
    this.#stations.set(id, { second, n: (known?.n ?? 0) + 1 });
    return this.#stations.get(id).n;
  }
  sync() {
    const { film, mail, log } = this, { lights, messages, events, fates } = film;
    for (;;) {
      const [light, message, fate] = [lights[this.#lights], messages[this.#messages], fates[this.#fates]].map((one) => one ?? Infinity), second = Math.min(light, message, fate), at = film.time(second);
      if (second === Infinity) break;
      if (light === second) {
        const id = lights[this.#lights + 1], { tone, way } = film.style(lights[this.#lights + 2]);
        mail.add(at, second, this.#seatOf(lights[this.#lights + 3], second), this.#seatOf(lights[this.#lights + 4], second), film.isVetoed(id) ? TONE.bad : TONE[tone], { weight: way === "station" ? Math.min(4, this.#station(id, second)) : 0 });
        this.#lights += 5;
      } else if (message === second) {
        const id = messages[this.#messages + 3], seat = () => this.#seatOf(messages[this.#messages + 4], second);
        if (film.halts.has(id)) mail.add(at, second, seat(), this.#aim(id, second), TONE.bad, { stop: HALT });
        else if (!film.readersOf(id)) mail.add(at, second, seat(), seat(), TONE[film.style(messages[this.#messages + 2]).tone]);
        this.#messages += 7;
      } else {
        const sender = film.senderOf(fates[this.#fates + 1]), tone = ENDED[film.fateNames[fates[this.#fates + 2]]];
        if (tone !== undefined && sender !== undefined) { const seat = this.#seatOf(sender, second); mail.add(at, second, seat, seat, tone); }
        this.#fates += 3;
      }
    }
    for (; this.#events < events.length; this.#events += 5) {
      const { at, second, ref, zone, kind, level } = film.event(this.#events / 5), slash = ref?.indexOf("/"), id = ref?.slice(slash + 1), home = film.homeOf(zone), session = ref?.startsWith("session/") && film.sessions.get(id);
      const task = session ? film.jobAt(session, second) : undefined, seat = session ? this.#seat(task ? ref + " " + task : ref, id, session.role === "lead" ? -1 : session.zone) : ref?.startsWith("task/") ? this.#seat(ref, id, film.tasks.get(id)?.zone ?? home) : this.#seat("zone/" + home, "", home);
      log.add(at, second, seat, seat, LOGGED[kind] ?? (level > 1 ? TONE.bad : TONE.ai), { level });
    }
  }
  /** The numbers of stars and planets never change, so each seat is told only once whose it is. */
  locate({ beads, orbits }) {
    const { data } = this.seats;
    const attach = (ref, index, type) => {
      const id = this.#byRef.get(ref);
      if (id !== undefined) data.set([index, type], 16 * id);
    };
    if (this.known !== this.actors.length) {
      this.known = this.actors.length;
      this.#placed = this.#assigned = 0;
    }
    for (; this.#placed < beads.count; this.#placed++) attach("task/" + beads.tasks[this.#placed].id, this.#placed, 1);
    for (; this.#assigned < orbits.count; this.#assigned++) {
      const { name, task, isShadow } = orbits.all[this.#assigned];
      if (isShadow) continue;
      attach("session/" + name, this.#assigned, 2);
      if (task) attach("session/" + name + " " + task, this.#assigned, 2);
    }
  }
  /** Goes on where OLD stood, so that what is on its way stays on its way. */
  follow(old) {
    for (const [own, before] of [[this.mail, old.mail], [this.log, old.log]]) for (const mark of ["floor", "start", "end"]) own[mark] = before[mark] ? own.after(before.times[before[mark] - 1]) : 0;
    this.#at = old.#at;
    this.#seek = old.#seek;
    Object.assign(this, { duration: old.duration, speed: old.speed, second: old.second });
  }
  /** Tells TELL of every message that has set out since the last picture, by the zones of both ends; -1 is the lead. */
  setOut(tell) {
    const { rows: { data }, end, crossed } = this.mail;
    for (let i = Math.max(0, end - crossed); i < end; i++) { const [a, b] = [this.actors[data[8 * i + 2]], this.actors[data[8 * i + 3]]]; if (a && b && a !== b) tell(a.zone, b.zone); }
  }
  get busy() { return this.speed > 0 && (this.mail.start < this.mail.end || this.log.start < this.log.end); }
  advance(at, speed, seek, begin) {
    this.sync();
    let jump = this.#seek !== seek || at < this.#at;
    if (jump && begin !== undefined) {
      this.mail.advance(begin - 1, 0, true);
      this.log.advance(begin - 1, 0, true);
      jump = false;
    }
    this.#at = at;
    this.#seek = seek;
    this.second = this.film.second(at);
    this.speed = speed;
    if (speed > 0 || !this.duration) this.duration = Math.max(1, speed) * (speed > 600 ? 0.28 : speed > 10 ? 0.65 : 1.2);
    this.mail.advance(at, 1500 * this.duration, jump);
    this.log.advance(at, 560 * this.duration, jump);
  }
}
