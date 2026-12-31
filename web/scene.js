import { ZONES } from "./shade.js";

/** The states of a task from the middle of its field to the edge: work moves inwards until it is done. */
export const BELTS = { done: 0, landing: 1, verify: 1, doing: 1, held: 2, ready: 3, waiting: 4 };
const LAST = 4, WORKED = new Set(["doing", "verify", "landing"]), JUDGED = new Set(["verify", "landing", "done"]), AGAIN = new Set(["waiting", "ready", "doing"]);

/**
 * The tasks of one zone in one row of places, belt after belt. A task that changes its belt trades places with the one at the border of each
 * belt that it crosses, so that at most a handful move and whatever is done stays where it is.
 */
export class Field {
  order = [];
  ends = new Array(LAST + 1).fill(0);
  put(body, belt) {
    if (body.slot === undefined) Object.assign(body, { slot: this.order.push(body) - 1, belt: LAST, first: this.ends[LAST]++ });
    while (body.belt > belt) { this.#trade(body, this.ends[body.belt - 1]); this.ends[--body.belt]++; }
    while (body.belt < belt) { this.#trade(body, this.ends[body.belt] - 1); this.ends[body.belt++]--; }
  }
  drop(body) {
    if (body.slot === undefined) return;
    this.put(body, LAST);
    this.#trade(body, this.order.length - 1);
    this.order.pop();
    this.ends[LAST]--;
    body.slot = undefined;
  }
  #trade(body, slot) {
    const other = this.order[slot];
    [this.order[slot], this.order[body.slot]] = [body, other];
    [other.slot, body.slot] = [body.slot, slot];
  }
}

/** One moment of a film: the field of each zone and who is there. It goes on step by step, and back by beginning anew. */
export class Scene {
  constructor(film) { this.film = film; this.#clear(); }
  #clear() {
    const { zones } = this.film;
    Object.assign(this, { step: 0, second: -Infinity, bodies: new Map(), people: new Map(), fields: zones.map(() => new Field()), sums: zones.map(() => this.#none()), moved: [] });
  }
  #none() { return new Array(this.film.taskStates.length).fill(0); }
  /** The field of a zone, or that of a module in it, by its place. */
  fieldOf(place) { return (this.fields[place] ??= new Field()); }
  #sum(zone) { return (this.sums[zone] ??= this.#none()); }

  /** To the time SECOND. Returns the tasks that were finished on the way. */
  go(second) {
    const { steps } = this.film, finished = [];
    if (second < this.second) this.#clear();
    for (; this.step < steps.length && steps[this.step].second <= second; this.step++) {
      const { task, session, state, second: at } = steps[this.step];
      if (task) this.#move(task, state, at, finished);
      else if (state === this.film.closed) this.people.delete(session.name);
      else this.people.set(session.name, { session, state: this.film.sessionStates[state], since: this.film.from + 1000 * at });
    }
    this.second = second;
    return finished;
  }
  #move(task, state, at, finished) {
    const body = this.bodies.get(task.id) ?? { task, place: task.place }, name = this.film.taskStates[state], sum = this.#sum(task.zone), field = this.fieldOf(task.place);
    if (body.state !== undefined) sum[body.state]--;
    const before = this.film.taskStates[body.state];
    if (WORKED.has(before)) body.worked = (body.worked ?? 0) + at - Math.max(0, body.since);
    if (JUDGED.has(before) && AGAIN.has(name)) body.returns = (body.returns ?? 0) + 1;
    Object.assign(body, { state, since: at });
    if (name in BELTS) {
      sum[state]++;
      field.put(body, BELTS[name]);
      this.bodies.set(task.id, body);
    } else { field.drop(body); this.bodies.delete(task.id); }
    if (name === "done") finished.push(body);
    this.moved[task.zone] = at;
  }

  /** The moment in numbers: for each zone its tasks by state and who is there, the same as `whole` together with all zones in it, and the sums. How things stand at the end counts those too for which there is no star. */
  get moment() {
    const zones = this.film.zones.map((id, i) => ({ id, states: [...this.#sum(i)], sessions: [], changed: this.film.from + 1000 * (this.moved[i] ?? -Infinity) })), leads = [], sum = this.#none();
    let working = 0;
    if (this.step === this.film.steps.length) for (const [zone, state, n] of this.film.folded) (zones[zone]?.states ?? sum)[state] += n;
    for (const one of this.people.values()) {
      if (one.state === "working") working++;
      (one.session.role === "lead" || one.session.zone < 0 ? leads : zones[one.session.zone].sessions).push(one);
    }
    for (const { states } of zones) states.forEach((n, i) => { sum[i] += n; });
    this.sums[-1]?.forEach((n, i) => { sum[i] += n; });
    for (const zone of zones) {
      const inside = zones.filter((one) => one.id.startsWith(zone.id + "."));
      zone.whole = inside.length ? { states: zone.states.map((n, i) => inside.reduce((m, one) => m + one.states[i], n)), sessions: [zone, ...inside].flatMap((one) => one.sessions), changed: Math.max(zone.changed, ...inside.map((one) => one.changed)) } : zone;
    }
    return { at: this.film.from + 1000 * this.second, zones, leads, sum, working, done: sum[this.film.done], all: sum.reduce((a, b) => a + b, 0) };
  }

  /** How much room each place will ever need in this film: its most tasks at one time, and for a zone its most sessions that have no star to go around. Behind the last zone is the room of the leads. */
  static room(film) {
    const scene = new Scene(film), most = [...film.zones, "lead"].map(() => ({ tasks: 0, people: 0 })), here = most.map(() => new Set());
    for (const place of film.groups.keys()) most[place] = { tasks: 0, people: 0 };
    for (const { task, session, state, second } of film.steps) {
      const zone = task ? task.zone : session.role === "lead" || session.zone < 0 ? film.zones.length : session.zone;
      if (zone < 0) continue;
      if (task) { scene.#move(task, state, second, []); most[task.place].tasks = Math.max(most[task.place].tasks, scene.fieldOf(task.place).order.length); }
      else if (!film.tasks.has(session.task)) { here[zone][state === film.closed ? "delete" : "add"](session.name); most[zone].people = Math.max(most[zone].people, here[zone].size); }
    }
    return most;
  }
}

/** The room of each place in the picture: the most that it will ever hold in FILM and, while the film still goes on, some more, so that not every new task has to find everything another place. */
export class Room {
  constructor(film, isLive = false) {
    const spare = (tasks, place) => (!isLive || !tasks ? 0 : place < ZONES ? Math.max(2, Math.ceil(0.08 * tasks)) : 1);
    this.zones = film.zones.length;
    this.places = Scene.room(film).map(({ tasks, people }, place) => ({ tasks: tasks + spare(tasks, place), people: people + (isLive ? 1 : 0) }));
  }
  get leads() { return this.places[this.zones]; }
  /** Whether everybody in SCENE has his place, also in a zone that has only just been opened. */
  holds({ film, fields }) { return film.zones.length === this.zones && fields.every((field, place) => field.order.length <= (this.places[place]?.tasks ?? -1)); }
}
