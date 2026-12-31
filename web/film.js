import { above, clusters, REST } from "./clusters.js";
import { FIELDS, ZONES } from "./shade.js";
import { sound } from "./sound.js";
import { isWork } from "./work.js";

/**
 * How many numbers a row has. A message: its second, its zone, its kind, its number, the seat of who sent it, the message that it answers, the second in which it was answered or closed. The log: second, zone, kind,
 * reference, level. A light, one for each reader: second, message, kind, from which seat, to which. A fate: second, message, what became of it. A fault: second, zone, who. What there is none of is -1.
 */
const WIDE = { messages: 7, events: 5, lights: 5, fates: 3, faults: 3 };
/** By how many of its numbers a row is known; what comes behind them may be learned later. */
const KNOWN = { ...WIDE, messages: 4 };
/** From so many tasks in a zone on a module stands together there; what is less stays among the stars of the zone. */
const GROUP = 3;
const DONE = "done", CLOSED = "closed", LEAD = -1, MODULE = "module", STAYS = "stay";

/** Anchor to a frame, not the sum of rounded frame lengths. Switching speeds anchors again at the last picture. */
export class Playhead {
  live = true;
  playing = false;
  /** The record has not come as far as this yet: the clock stands and goes on from here. */
  waits = false;
  at = 0;
  speed = "whole";
  rate = 1;
  #frame;
  #origin;
  #last;
  choose(speed, from, end, past) {
    this.speed = speed;
    this.rate = speed === "whole" ? (end - from) / 60_000 + (past ? 0 : 1) : Number(speed);
    this.#frame = this.#last;
    this.#origin = this.at;
  }
  seek(at, from, end) {
    this.pause();
    this.at = Math.max(from, Math.min(at, end));
    this.live = at >= end;
  }
  play(from, end, past) {
    if (this.live || this.at >= end || this.at < from) this.at = from;
    this.playing = true;
    this.live = false;
    this.suspend();
    this.choose(this.speed, from, end, past);
  }
  suspend() { this.#last = this.#frame = undefined; }
  pause() { this.playing = this.waits = false; this.suspend(); }
  /** To the frame NOW, but never beyond UNTIL: what isn't there yet is waited for, not passed over. */
  tick(now, end, past, until = Infinity) {
    if (!this.playing) return;
    this.waits = this.at >= until && until < end;
    if (this.waits) return this.suspend();
    if (this.#frame === undefined) {
      this.#origin = this.at;
      this.#frame = now;
    }
    this.#last = now;
    this.at = Math.min(until, this.#origin + (now - this.#frame) * this.rate);
    if (this.at >= end) {
      this.at = end;
      this.live = !past;
      this.pause();
    }
  }
}

/** Where in the rows of WIDE numbers the first one stands that is later than SECOND, or with ISFROM the first one that isn't earlier. */
export function after(rows, wide, second, isFrom = false) {
  let low = 0, high = rows.length / wide;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (isFrom ? rows[wide * middle] < second : rows[wide * middle] <= second) low = middle + 1;
    else high = middle;
  }
  return wide * low;
}
/** A list in which each value stands once, and the number that it has there. */
class Words {
  values = [];
  #numbers = new Map();
  of(value) {
    if (!this.#numbers.has(value)) this.#numbers.set(value, this.values.push(value) - 1);
    return this.#numbers.get(value);
  }
}
const nameOf = (ref) => ref?.slice(ref.indexOf("/") + 1);
const inOrder = (a, b) => a.second - b.second || (a.task ? 0 : 1) - (b.task ? 0 : 1) || ((a.task?.id ?? a.session.name) < (b.task?.id ?? b.session.name) ? -1 : 1);

/**
 * The record of a stretch of time, as the hub tells it (modules/board/replay.mjs). Each answer takes the place of all that was known of its time, so the first look, an older part and what
 * has just happened are taken in alike. A scene (scene.js) plays it: the same moment gives the same picture, whether one is there or goes back to it.
 */
export class Film {
  /** Counts how often something before the end has become different: whoever has drawn from it begins anew then. Everything else is only written on. */
  cut = 0;
  tasks = new Map(); modules = new Map(); sessions = new Map();
  /** Who had which task in hand, each pair once, in the order in which one heard of it: {session, task, second}. */
  pairs = [];
  /** All sessions by name, in the order in which one heard of them. */
  names = [];
  steps = []; messages = []; events = []; lights = []; fates = []; faults = [];
  /** By the number of the message: what still waits for an answer, the talks that go on in turns, and what is kept back on its way. Each {id, second, until, from}. */
  questions = new Map(); talks = new Map(); halts = new Map();
  parts = [];
  /** Tasks for which there is no star any more, as [cluster, state, how many]. */
  folded = [];
  /** How many answers of the hub it holds. */
  taken = 0;
  /** The modules with tasks in a zone, by the place in the picture that the stars of each have there: {place, zone, module, within}, WITHIN being the place of the module or the zone around it. */
  groups = new Map();
  #places = new Words(); #seats = new Words(); #kinds = new Words(); #refs = new Words(); #styles = new Words();
  #homes = [];
  #styleOf = [];
  #audiences = new Map();
  #heard = new Map();
  #senders = new Map();
  #vetoed = new Set();
  #timeline;

  constructor(given) {
    const record = sound(given), { from, taskStates, sessionStates, models = [], roles, steps = [], zones, tasks = [] } = record, sizes = new Map();
    for (const [, , zone] of tasks) sizes.set(zones[zone]?.id, (sizes.get(zones[zone]?.id) ?? 0) + 1);
    Object.assign(this, { from, taskStates, sessionStates, models, zones: [...clusters(zones.map(({ id }) => id), (id) => sizes.get(id) ?? 0, ZONES - 1)], done: taskStates.indexOf(DONE), closed: sessionStates.indexOf(CLOSED), fateNames: steps });
    this.take(record);
  }
  /** Before the record has come, a picture of the present alone. */
  static of({ tasks, sessions, zones }, now, lists) {
    const ids = [...zones.keys()], names = [...sessions.keys()], works = [...tasks.values()].filter(isWork), hands = [];
    works.forEach((t, i) => { for (const who of [t.owner, t.verifier]) if (sessions.has(who)) hands.push(names.indexOf(who), i, -1); });
    for (const s of sessions.values()) { const i = works.findIndex((t) => t.id === s.task); if (i >= 0) hands.push(names.indexOf(s.name), i, -1); }
    return new Film({ from: now, to: now + 1, zones: ids.map((id) => ({ id })), ...lists, roles: names.map((name) => sessions.get(name).role), assignments: hands,
      tasks: works.map((t) => [t.id, t.n, ids.indexOf(t.zone), [-1, lists.taskStates.indexOf(t.state)], -1, t.type, t.size ?? 0]),
      sessions: names.map((name, i) => { const s = sessions.get(name); return [name, ids.indexOf(s.zone), i, lists.models.indexOf(s.model), [-1, lists.sessionStates.indexOf(s.state)]]; }) });
  }

  #first = Infinity;
  /** When the first task or session of the record came, a minute before that, in ms: a hub may have been there for days before anybody used it. */
  get begin() { return this.#first < Infinity ? this.time(Math.max(0, this.#first - 60)) : this.from; }
  second(at) { return (at - this.from) / 1000; }
  time(second) { return this.from + Math.round(1000 * second); }
  /** The zone in which ID lies directly, as far as it has a cluster here. */
  parent(id) { return above(id, (one) => this.zones.includes(one)); }
  /** The cluster of the zone ID: its own, that of the next zone above it, or the one for all the rest. */
  #home(id) {
    const own = this.zones.indexOf(id);
    if (own >= 0) return own;
    if (this.zones.length < ZONES - 1) return this.zones.push(id) - 1;
    return this.zones.indexOf(above(id, (one) => this.zones.includes(one)) ?? REST);
  }
  #placeOf(id) { const place = this.#places.of(id); this.#homes[place] ??= this.#home(id); return place; }

  /** How many zones at the top have no cluster of their own. */
  get rest() { const at = this.zones.indexOf(REST); return at < 0 ? 0 : this.#homes.filter((home) => home === at).length; }

  /** Takes in what RECORD says of its time, in the place of what was known of it. Returns the stretches that it leaves out because they would have been too much for one answer, as {from, to} in ms. */
  take(given) {
    const record = sound(given), { zones = [], tasks = [], sessions = [], assignments = [], edges = [], posts = [], rounds = [], messages = [], messageKinds = [], audiences = [], deliveries = [], messageSteps = [], hops = [],
      events = [], kinds = [], refs = [], seats = [], trouble = [], roles = [], folded = [], isWhole = !this.parts.length } = record;
    const when = (second) => (record.from + Math.round(1000 * second) - this.from) / 1000, before = this.cut, late = [];
    const place = zones.map(({ id }) => this.#placeOf(id)), home = (zone) => this.#homes[place[zone]] ?? -1, begin = isWhole ? -Infinity : when(0), end = record.live || !record.to ? Infinity : this.second(record.to);
    const known = (map, id, made) => { if (!map.has(id)) map.set(id, made()); return map.get(id); };

    const works = tasks.map(([id, n, zone, track, , type, size]) => {
      const one = known(type === MODULE ? this.modules : this.tasks, id, () => ({ id, n, zone: home(zone), track: [], needs: [], crew: [], rounds: new Map() }));
      if (one.zone !== home(zone)) { one.zone = home(zone); this.cut++; }
      one.size = size || undefined;
      if (type === MODULE) { if (isWhole) one.track = track; else for (let i = 0; i < track.length; i += 2) if (when(track[i]) > (one.track.at(-2) ?? -Infinity)) one.track.push(when(track[i]), track[i + 1]); return one; }
      this.#trace({ task: one }, track.map((value, i) => (i % 2 ? value : when(value))), begin, end, late);
      return one;
    });
    tasks.forEach(([, , , , parent], i) => { works[i].module = works[parent]; });
    this.#gather();
    for (let i = 0; i < edges.length; i += 2) { const { needs } = works[edges[i + 1]], { id } = works[edges[i]]; if (!needs.includes(id)) needs.push(id); }
    const people = sessions.map(([name, zone, role, model, track]) => {
      if (!this.sessions.has(name)) this.names.push(name);
      const one = known(this.sessions, name, () => ({ name, zone: home(zone), role: roles[role], track: [], jobs: [], posts: [], task: undefined }));
      one.model = this.models[model];
      this.#trace({ session: one }, track.map((value, i) => (i % 2 ? value : when(value))), begin, end, late);
      return one;
    });
    for (const { track } of [...works, ...people]) if (track.length) this.#first = Math.min(this.#first, track[0]);
    for (let i = 0; i < assignments.length; i += 3) this.#give(people[assignments[i]], works[assignments[i + 1]], when(assignments[i + 2]));
    const held = Map.groupBy(Array.from({ length: posts.length / 5 }, (_, i) => posts.slice(5 * i, 5 * i + 5)), ([who]) => who);
    for (const [who, list] of held) people[who].posts = list.map(([, zone, role, from, to]) => ({ zone: home(zone), role: roles[role], from: when(from), to: to < 0 ? Infinity : when(to) }));
    for (let i = 0; i < rounds.length; i += 5) works[rounds[i + 1]].rounds.set(rounds[i + 2], { second: when(rounds[i]), met: rounds[i + 3], of: rounds[i + 4] });
    if (isWhole) this.folded = Array.from({ length: folded.length / 3 }, (_, i) => [home(folded[3 * i]), folded[3 * i + 1], folded[3 * i + 2]]);
    this.taken++;
    this.#order(late);

    // what was said and logged comes for the newest of the parts only
    const parts = (record.parts ?? [{ from: 0, to: -1 }]).map((part) => ({ from: when(part.from), to: part.to < 0 ? Infinity : when(part.to), said: part.said, logged: part.logged })), { from, to } = parts.at(-1), since = isWhole && parts.length === 1 ? -Infinity : from;
    const style = messageKinds.map((one) => { const n = this.#styles.of(JSON.stringify(one)); this.#styleOf[n] ??= one; return n; }), seat = seats.map((ref) => this.#seats.of(ref)), kind = kinds.map((name) => this.#kinds.of(name)), ref = refs.map((name) => this.#refs.of(name));
    const rows = { messages: [], events: [], lights: [], fates: [] }, via = new Map();
    for (let i = 0; i < messages.length; i += 7) rows.messages.push(when(messages[i]), place[messages[i + 1]] ?? -1, style[messages[i + 2]], messages[i + 3], seat[messages[i + 4]], messages[i + 5], messages[i + 6] < 0 ? -1 : when(messages[i + 6]));
    for (let i = 0; i < events.length; i += 5) rows.events.push(when(events[i]), place[events[i + 1]] ?? -1, kind[events[i + 2]], ref[events[i + 3]] ?? -1, events[i + 4]);
    for (let i = 0; i < hops.length; i += 4) via.set([when(hops[i]), hops[i + 1], hops[i + 3]].join(), seat[hops[i + 2]]);
    for (let i = 0; i < deliveries.length;) {
      const at = when(deliveries[i]), id = deliveries[i + 1], how = style[deliveries[i + 2]], sender = seat[deliveries[i + 3]], last = i + 5 + deliveries[i + 4];
      for (i += 5; i < last; i++) rows.lights.push(at, id, how, (via.size ? via.get([at, id, deliveries[i]].join()) : undefined) ?? sender, seat[deliveries[i]]);
    }
    for (let i = 0; i < messageSteps.length; i += 3) rows.fates.push(when(messageSteps[i]), messageSteps[i + 1], messageSteps[i + 2]);
    for (const [id, addresses] of audiences) this.#audiences.set(id, addresses);
    const fresh = Object.fromEntries(Object.entries(rows).map(([name, list]) => [name, this.#put(name, list, since, to)]));
    this.#put("faults", trouble.flatMap((value, i) => (i % 3 === 0 ? [when(value), home(trouble[i + 1]), trouble[i + 2] < 0 ? -1 : this.#seats.of("session/" + people[trouble[i + 2]].name)] : [])), begin, end);
    this.#listen(fresh);

    if (isWhole) {
      this.parts = parts.map((part) => ({ ...part, said: tally(part.said, place), logged: tally(part.logged, place), isHere: false }));
      this.parts.at(-1).isHere = true;
    } else for (const part of this.parts) if (part.from >= from && part.to <= to) part.isHere = true;
    if (this.cut !== before) this.#timeline = undefined;
    return isWhole ? [] : parts.slice(0, -1).map((part) => ({ from: this.time(part.from), to: this.time(part.to) }));
  }
  /** Gives every task its place: beside the others of its module, or among the stars of its zone. */
  #gather() {
    const many = new Map(), keyOf = (task) => task.zone + " " + task.module?.id;
    for (const task of this.tasks.values()) if (task.module) many.set(keyOf(task), (many.get(keyOf(task)) ?? 0) + 1);
    for (const task of this.tasks.values()) {
      const at = many.get(keyOf(task)) >= GROUP ? this.#placeIn(task.zone, task.module) : task.zone;
      if (task.place !== undefined && task.place !== at) this.cut++;
      task.place = at;
    }
  }
  /** The tasks that belong to the module ID, also those of the modules in it. */
  tasksOf(id) { return this.tasks.values().filter((task) => { for (let one = task.module; one; one = one.module) if (one.id === id) return true; return false; }).toArray(); }
  /** Who ever had the task ID in hand, or any part of the module ID, in the order in which they began: {session, second}. */
  crewOf(id) { return this.modules.has(id) ? this.tasksOf(id).flatMap((task) => task.crew).sort((a, b) => a.second - b.second) : this.tasks.get(id)?.crew ?? []; }
  /** The zone to which a place in the picture belongs. */
  zoneIn(place) { return this.groups.get(place)?.zone ?? place; }
  /** Tells TELL of every light that flew, by the zones of who spoke and who heard it. */
  spoken(tell) {
    const zones = this.#seats.values.map((ref) => this.sessions.get(nameOf(ref))?.zone ?? -1);
    for (let i = 0; i < this.lights.length; i += WIDE.lights) tell(zones[this.lights[i + 3]] ?? -1, zones[this.lights[i + 4]] ?? -1);
  }
  /** Where the stars of MODULE stand in ZONE: together, in a place of their own. When there are more modules than places, the last ones share that of whatever is around them. */
  #placeIn(zone, module) {
    if (!module || zone < 0) return zone;
    const key = zone + " " + module.id, known = this.#fields.get(key);
    if (known !== undefined) return known;
    const within = this.#placeIn(zone, module.module), place = ZONES + this.groups.size;
    if (place >= FIELDS) return within;
    this.groups.set(place, { place, zone, module, within });
    this.#fields.set(key, place);
    return place;
  }
  #fields = new Map();
  /** Forgets what was said and logged in PART, which can be read again. */
  drop(part) {
    for (const name of ["messages", "events", "lights", "fates"]) this.#put(name, [], part.from, part.to);
    part.isHere = false;
    this.#listen();
    this.#timeline = undefined;
  }

  /** The track of a task or a session has these steps between the seconds A and B. */
  #trace(whose, track, a, b, late) {
    const one = whose.task ?? whose.session, own = one.track;
    let i = 0, same = 0;
    while (i < own.length && own[i] < a) i += 2;
    let j = i;
    while (j < own.length && own[j] < b) j += 2;
    while (same < track.length && i + same < j && own[i + same] === track[same] && own[i + same + 1] === track[same + 1]) same += 2;
    if (i + same < j || (same < track.length && j < own.length)) {
      one.track = [...own.slice(0, i), ...track, ...own.slice(j)];
      this.cut++;
    } else for (let k = same; k < track.length; k += 2) {
      own.push(track[k], track[k + 1]);
      late.push({ second: track[k], ...whose, state: track[k + 1] });
    }
  }
  /** All steps in one row, those of the same moment always in the same order. */
  #order(late) {
    late.sort(inOrder);
    if (this.cut === (this.ordered ?? 0) && !(late.length && this.steps.length && inOrder(late[0], this.steps.at(-1)) < 0)) { for (const step of late) this.steps.push(step); return; }
    if (this.steps.length && this.cut === (this.ordered ?? 0)) this.cut++;
    const steps = (whose) => { const { track } = whose.task ?? whose.session, found = []; for (let i = 0; i < track.length; i += 2) found.push({ second: track[i], ...whose, state: track[i + 1] }); return found; };
    this.steps = [...[...this.tasks.values()].flatMap((task) => steps({ task })), ...[...this.sessions.values()].flatMap((session) => steps({ session }))].sort(inOrder);
    this.ordered = this.cut;
  }
  #give(session, task, second) {
    if (!session || !task || !this.tasks.has(task.id) || this.jobAt(session, second) === task.id) return;
    const at = session.jobs.findIndex((job) => job.second > second);
    session.jobs.splice(at < 0 ? session.jobs.length : at, 0, { task: task.id, second });
    session.task = session.jobs.at(-1).task;
    if (task.crew.some((one) => one.session === session)) return;
    task.crew.push({ session, second });
    task.crew.sort((a, b) => a.second - b.second);
    this.pairs.push({ session, task: task.id, second });
  }
  /** The task that SESSION had in hand at SECOND. */
  jobAt(session, second) { return session.jobs.findLast((job) => job.second <= second)?.task; }

  /** Puts ROWS in the place of those between the seconds A and B, and returns from where on they are new, or -1 when what was there has changed. The usual case is that there is only more at the end. */
  #put(name, rows, a, b) {
    const wide = WIDE[name], key = KNOWN[name], own = this[name], i = after(own, wide, a, true), j = after(own, wide, b, true), isSame = (n) => { for (let k = 0; k < key; k++) if (own[i + n + k] !== rows[n + k]) return false; return true; };
    let same = 0;
    while (same < rows.length && i + same < j && isSame(same)) { for (let k = key; k < wide; k++) own[i + same + k] = rows[same + k]; same += wide; }
    if (i + same === j && (same === rows.length || j === own.length)) {
      const { length } = own;
      for (let k = same; k < rows.length; k++) own.push(rows[k]);
      return length;
    }
    this[name] = own.slice(0, i).concat(rows, own.slice(j));
    this.cut++;
    return -1;
  }
  /** Who heard a message first and how many did, and which questions still wait: from the rows given in FRESH on, or from all of them. */
  #listen(fresh) {
    if (!fresh || Object.values(fresh).some((from) => from < 0)) { fresh = { lights: 0, messages: 0, fates: 0 }; for (const known of [this.#heard, this.#senders, this.#vetoed, this.questions, this.talks, this.halts]) known.clear(); }
    const { lights: l, messages: m, fates: f } = this, seats = this.#seats.values;
    for (let i = fresh.lights; i < l.length; i += 5) { const known = this.#heard.get(l[i + 1]); if (known) known.n++; else this.#heard.set(l[i + 1], { to: l[i + 4], n: 1 }); }
    for (let i = fresh.messages; i < m.length; i += 7) {
      const { tone, way } = this.#styleOf[m[i + 2]], id = m[i + 3], asked = this.questions.get(m[i + 5]), row = { id, second: m[i], until: m[i + 6] < 0 ? Infinity : m[i + 6], from: nameOf(seats[m[i + 4]]) };
      this.#senders.set(id, m[i + 4]);
      if (tone === "warn") this.questions.set(id, { ...row, isCounted: way === "return" });
      else if (way === STAYS) this.talks.set(id, row);
      // a question ends with its first answer, a vote when it is counted
      else if (asked && !asked.isCounted) asked.until = Math.min(asked.until, m[i]);
    }
    for (let i = fresh.fates; i < f.length; i += 3) {
      const second = f[i], id = f[i + 1], fate = this.fateNames[f[i + 2]], isHeld = fate === "held", isFree = fate === "released" || fate === "dropped", halt = this.halts.get(id);
      if (fate === "veto") this.#vetoed.add(id);
      if (isHeld && !halt) this.halts.set(id, { id, second, until: Infinity, from: nameOf(seats[this.#senders.get(id)]) });
      else if (isFree && halt) halt.until = Math.min(halt.until, second);
      if (!isHeld && fate !== "released") for (const list of [this.questions, this.talks]) { const row = list.get(id); if (row) row.until = Math.min(row.until, second); }
    }
  }

  /** How many are known to have got the message ID, whose seat it came from, and whether it says no where a yes was asked for. */
  readersOf(id) { return this.#heard.get(id)?.n ?? 0; }
  senderOf(id) { return this.#senders.get(id); }
  isVetoed(id) { return this.#vetoed.has(id); }
  /** To whom the message ID is addressed first: a session, a zone, or neither. */
  aimOf(id) {
    const name = String(this.#audiences.get(id)?.[0] ?? "").replace(/^(?:@|zone:)/, "");
    return this.sessions.has(name) ? { session: name } : this.#places.values.includes(name) ? { zone: this.#homes[this.#places.values.indexOf(name)] } : {};
  }
  get said() { return this.messages.length / WIDE.messages; }
  get logged() { return this.events.length / WIDE.events; }
  get lit() { return this.lights.length / WIDE.lights; }
  /** The kind of a message or a light: {kind, tone, way}. */
  style(n) { return this.#styleOf[n]; }
  /** The kinds of all messages that it holds, each once: {kind, tone, way}. */
  get kinds() { return this.#styleOf.filter(Boolean); }
  get seats() { return this.#seats.values; }
  /** The cluster in which a row of the log or a message has its place, -1 for none. */
  homeOf(place) { return this.#homes[place] ?? -1; }
  message(n) {
    const m = this.messages, i = n * WIDE.messages, second = m[i], id = m[i + 3], seats = this.#seats.values, heard = this.#heard.get(id), receiver = heard && nameOf(seats[heard.to]);
    return { n, second, at: this.time(second), zone: m[i + 1], kind: this.#styleOf[m[i + 2]].kind, id, sender: nameOf(seats[m[i + 4]]), receiver, readers: heard?.n ?? 0, addresses: this.#audiences.get(id) ?? (receiver ? ["@" + receiver] : []) };
  }
  event(n) {
    const e = this.events, i = n * WIDE.events, second = e[i];
    return { n, second, at: this.time(second), zone: e[i + 1], kind: this.#kinds.values[e[i + 2]], ref: this.#refs.values[e[i + 3]], level: e[i + 4] };
  }
  /** Whether a row with its place in PLACE belongs to ZONE. */
  isWithin(place, zone) { const id = this.#places.values[place]; return !zone || id === zone || Boolean(id?.startsWith(zone + ".")); }
  /** From which row of the messages or the log to which one N of them from the row FIRST on reach, when all of the same moment stay together. */
  stretch(part, first, n) {
    const [rows, wide] = part === "message" ? [this.messages, WIDE.messages] : [this.events, WIDE.events], last = Math.min(rows.length / wide, first + n) - 1;
    return [after(rows, wide, rows[first * wide], true) / wide, after(rows, wide, rows[last * wide]) / wide];
  }
  /** When the row N of the messages or the log was, in ms. */
  at(part, n) { return this.time(part === "message" ? this.messages[n * WIDE.messages] : this.events[n * WIDE.events]); }
  timeline(zone) {
    if (!this.#timeline || this.#timeline.zone !== zone) this.#timeline = new Timeline(this, zone);
    return this.#timeline.sync();
  }
  get troubles() { return Array.from({ length: this.faults.length / 3 }, (_, i) => ({ second: this.faults[3 * i], zone: this.faults[3 * i + 1], who: nameOf(this.#seats.values[this.faults[3 * i + 2]]) })); }

  /** Whether all that was said and logged at SECOND is at hand. */
  holds(second) { return this.partAt(second)?.isHere ?? true; }
  partAt(second) { return this.parts.findLast((part) => part.from <= second) ?? this.parts[0]; }
  /** Until which second everything from SECOND on is at hand. */
  heldUntil(second) {
    const next = this.parts.find((part) => part.to > second && !part.isHere);
    return next ? Math.max(second, next.from) : Infinity;
  }
  /** How many messages and rows of the log lie in the parts before SECOND that aren't at hand, or in all of them, in ZONE. */
  missing(zone, second = Infinity) {
    const isIn = this.#places.values.map((_, place) => this.isWithin(place, zone));
    return this.parts.filter((part) => !part.isHere && part.from < second).reduce((sum, part) => sum + [part.said, part.logged].reduce((n, counts) => n + counts.reduce((m, one, i) => m + (zone && !isIn[i - 1] ? 0 : one ?? 0), 0), 0), 0);
  }

  /** Who sent whom how much between two times: only a line between two real seats can also be the path of a light. */
  talk(from, to) {
    const pairs = new Map(), { lights } = this, end = this.second(to), seats = this.#seats.values;
    for (let i = after(lights, WIDE.lights, this.second(from)), last = after(lights, WIDE.lights, end); i < last; i += WIDE.lights) {
      const a = Math.min(lights[i + 3], lights[i + 4]), b = Math.max(lights[i + 3], lights[i + 4]), key = a * 1e6 + b, pair = pairs.get(key) ?? { a: nameOf(seats[a]), b: nameOf(seats[b]), n: 0 };
      pair.n++;
      pair.age = end - lights[i];
      pairs.set(key, pair);
    }
    return [...pairs.values()].sort((a, b) => b.n - a.n);
  }
  /** Who spoke in the message ID and who heard it, by name, as far as they are sessions that this film knows. */
  partners(id) {
    const { lights } = this, seats = this.#seats.values, heard = new Set(), isHere = (name) => this.sessions.has(name);
    let from = this.#senders.get(id);
    for (let i = 0; i < lights.length; i += WIDE.lights) if (lights[i + 1] === id) { from ??= lights[i + 3]; heard.add(nameOf(seats[lights[i + 4]])); }
    if (!heard.size) heard.add(this.aimOf(id).session);
    return { from: [nameOf(seats[from])].find(isHere), to: [...heard].filter(isHere) };
  }
  #open(rows, second) { return rows.values().filter((one) => one.second <= second && second < one.until).map((one) => ({ ...one, to: nameOf(this.#seats.values[this.#heard.get(one.id)?.to]) })).toArray(); }
  /** The questions that waited for their answer at SECOND, with whom one waits for; the talks that went on, with whom; and what was kept back, with where it was to go. */
  asked(second) { return this.#open(this.questions, second); }
  talking(second) { return this.#open(this.talks, second); }
  halted(second) { return this.#open(this.halts, second).map((one) => ({ ...one, aim: this.aimOf(one.id) })); }
}
/** The counts of a part by the zones of the film, the first of them for what belongs to none. */
function tally(counts = [], place) {
  const found = [counts[0] ?? 0];
  counts.slice(1).forEach((n, i) => { found[place[i] + 1] = n; });
  return found;
}

/** A stable merge by time. Nonnegative slots are messages, the complement of a negative slot indexes the log. */
class Timeline {
  #times = [];
  #slots = [];
  #mail = 0;
  #log = 0;
  #isIn = [];
  constructor(film, zone) { Object.assign(this, { film, zone }); }
  get length() { return this.#slots.length; }
  count(at) { return after(this.#times, 1, at); }
  at(i) { return this.#times[i]; }
  row(i) {
    const n = this.#slots[i];
    return n >= 0 ? this.film.message(n) : this.film.event(~n);
  }
  sync() {
    const { messages, events } = this.film, isIn = (place) => (this.#isIn[place] ??= this.film.isWithin(place, this.zone));
    while (this.#mail < messages.length || this.#log < events.length) {
      const mail = this.#log === events.length || messages[this.#mail] <= events[this.#log], rows = mail ? messages : events, i = mail ? this.#mail : this.#log;
      if (mail) this.#mail += WIDE.messages; else this.#log += WIDE.events;
      if (this.zone && (rows[i + 1] < 0 || !isIn(rows[i + 1]))) continue;
      const at = this.film.time(rows[i]), slot = mail ? i / WIDE.messages : ~(i / WIDE.events);
      if (!this.length || at >= this.#times.at(-1)) {
        this.#times.push(at);
        this.#slots.push(slot);
      } else {
        const position = this.count(at);
        this.#times.splice(position, 0, at);
        this.#slots.splice(position, 0, slot);
      }
    }
    return this;
  }
}
