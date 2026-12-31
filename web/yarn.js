import { state } from "./store.js";
import { Streams, swing } from "./streams.js";

/** What a knot says: a task is done, something broke, a task was handed to the test, which the thread itself shows by its color. */
export const KNOT = { done: 0, broke: 1, handed: 2 };
/** How large the star of a finished task is, by the size it was given. */
const MAGNITUDE = { S: 0.72, M: 0.95, L: 1.25, XL: 1.5 };
const STATE = { working: 0, waiting: 2, blocked: 3, lost: 3 }, NOBODY = -9, STRETCH = 1200;

const yarns = new WeakMap();
/** The threads, the weft and the knots of a film, made once for all wakes that show it, and anew when something in its past has changed. */
export function yarnOf(film) {
  if (yarns.get(film)?.cut !== film.cut) yarns.set(film, new Yarn(film));
  return yarns.get(film);
}

const rising = (rows) => rows.sort((a, b) => a[0] - b[0]);
class Yarn {
  /** Counts what changed, so that a loom takes only what it hasn't got. */
  version = 0;
  constructor(film) {
    Object.assign(this, { film, cut: film.cut, streams: new Streams(film) });
    this.weft = rising(Array.from({ length: film.said }, (_, n) => this.#weft(film.message(n))));
    this.rowOf = new Map(this.weft.map((row, i) => [row.id, i]));
    this.knots = rising([...film.steps.flatMap((step) => this.#knot(step) ?? []), ...film.troubles.filter((one) => one.zone >= 0).map((one) => this.#tie(one.second, one.zone, one.who, KNOT.broke))]);
    this.waits = [...film.questions.values()].filter((q) => q.until === Infinity);
    Object.assign(this, { steps: film.steps.length, said: film.said });
    this.#spin();
  }
  /** What belongs to the task or the session REF at SECOND: the task, and the threads of all who had it in hand. TASKS are those of the session. */
  light(ref, second, tasks, names) {
    if (!ref) return null;
    const [kind, id] = ref.split("/");
    if (names) { const tracks = names.map((name) => this.streams.threads.get(name)).filter(Boolean); return { ref, tracks, ids: new Float32Array(tracks.map((t) => t.n)), names: new Set(names) }; }
    if (kind !== "session" && kind !== "task") return null;
    const one = kind === "session" && this.streams.threads.get(id);
    const task = kind === "task" ? id : one?.session.task ?? tasks?.[0] ?? this.knots.findLast(k => k.who === id && k[0] <= second && k.task)?.task;
    const tracks = one ? [one] : [...new Set(this.film.crewOf(task).map(({ session }) => this.streams.threads.get(session.name)))].filter(t => t && t.from <= second);
    if (!task && !tracks.length) return null;
    return { ref, task, tracks, ids: new Float32Array(tracks.map(t => t.n)), names: new Set(tracks.map(t => t.session.name)) };
  }
  /** Who had TASK in hand at SECOND: the last who had come by then. */
  workerOf(task, second) { return this.film.tasks.get(task)?.crew.findLast((one) => one.second <= second)?.session; }

  /** Takes in what has been written on the film since. */
  sync() {
    const { film, streams } = this, steps = film.steps.slice(this.steps);
    if (!steps.length && film.said === this.said && !this.waits.some((q) => q.until < Infinity)) return this;
    for (const step of steps) if (step.session) streams.write(step.session, step.second, step.state);
    this.knots.push(...steps.flatMap((step) => this.#knot(step) ?? []));
    for (let n = this.said; n < film.said; n++) { const row = this.#weft(film.message(n)); this.rowOf.set(row.id, this.weft.push(row) - 1); }
    for (const q of this.waits) if (q.until < Infinity) { const row = this.weft[this.rowOf.get(q.id)]; if (row) row[7] = 0; }
    this.waits = [...film.questions.values()].filter((q) => q.until === Infinity);
    Object.assign(this, { steps: film.steps.length, said: film.said });
    if (steps.some((step) => step.session)) this.#spin();
    this.version++;
    return this;
  }

  /** Threads as short stretches, so that each of them needs few points to follow a bend. What is still open lies by itself, because it grows. */
  #spin() {
    this.threads = [];
    this.open = [];
    const put = (list, p, at, until) => { const { place, speed } = swing(p, at); list.push([at, until, place, p.to, p.slot, STATE[p.state] ?? 1, p.thread.n, speed, p.lane]); };
    for (const p of this.streams.pieces) {
      if (p.until === Infinity) { put(this.open, p, p.at, 1e9); continue; }
      let { at } = p;
      for (; p.until - at > 1.5 * STRETCH; at += STRETCH) put(this.threads, p, at, at + STRETCH);
      if (p.until > at) put(this.threads, p, at, p.until);
    }
    rising(this.threads);
  }
  /** A message runs from the thread of who sent it to the thread of who got it; one to several runs nowhere. */
  #weft(m) {
    const { threads } = this.streams, a = threads.get(m.sender), b = threads.get(m.receiver), home = this.film.homeOf(m.zone) + 1, from = a?.slot ?? home, to = b?.slot ?? 0, isNowhere = m.readers !== 1 || (a && a === b);
    const row = [isNowhere ? 1e9 : m.second, from, this.streams.near(m.sender, m.second) ?? 0, a?.n ?? NOBODY, to, this.streams.near(m.receiver, m.second) ?? 0, this.film.questions.get(m.id)?.until === Infinity ? 1 : from ? 0 : 2, b?.n ?? NOBODY, this.streams.laneOf(m.sender, m.second) ?? 0, this.streams.laneOf(m.receiver, m.second) ?? 0];
    row.id = m.id;
    return row;
  }
  #knot({ second, task, state }) {
    if (!task || second < 0) return null;
    const name = this.film.taskStates[state], kind = name === "done" ? KNOT.done : name === "verify" ? KNOT.handed : undefined;
    return kind === undefined ? null : [this.#tie(second, task.zone, this.workerOf(task.id, second)?.name, kind, task.id)];
  }
  /** Something at SECOND on the thread of WHO, or, when nobody is known, somewhere in the bundle of ZONE. */
  #tie(second, zone, who, kind, task) {
    const { streams } = this, thread = streams.threads.get(who), chance = Math.abs(Math.sin(second * 91.7) * 43758.5) % 1;
    const row = [second, thread?.slot ?? zone + 1, thread ? streams.near(who, second) : (chance - 0.5) * Math.max(1, streams.width(zone + 1, second) - 1), thread ? streams.laneOf(who, second) : -1, kind, MAGNITUDE[state.tasks.get(task)?.size] ?? 0.72 + 0.4 * chance ** 3];
    return Object.assign(row, { task, who });
  }

  /** Gives LOOM what it hasn't got. Says whether there was anything. */
  feed(loom) {
    if (loom.yarn === this && loom.version === this.version) return false;
    for (const name of ["threads", "open", "weft", "knots"]) loom.put(name, new Float32Array(this[name].flat()));
    Object.assign(loom, { yarn: this, version: this.version });
    return true;
  }
}
