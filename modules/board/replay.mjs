/**
 * What a window saw happen between two moments, for the picture of the Overview: who was there, what became of each task, and every message with everybody who got it.
 *
 * Without --since it tells of the whole stretch: all that stands in the picture, and of the messages and the log the newest part; `parts` says where each part begins and how much is in it.
 * With --since it tells only what happened from then until --until: an older part, the last second, or the hours that somebody was away. A page puts such an answer in the place of whatever it
 * knew of that time. So a change, a late entry and something erased are all the same to it, nothing is counted twice, and no two positions have to be compared.
 *
 * Times are seconds after `from`, to the millisecond. Zones, states, kinds, seats and tasks are numbers in the lists that come along; -1 is none.
 */
import { encodePosition } from "../log.mjs";
import { judgementCounts } from "../task/round.mjs";
import { types } from "../message/types.mjs";
import { MODELS } from "../session/models.mjs";
import { STATES as SESSIONS } from "../session.mjs";
import { STATES as TASKS } from "../task.mjs";
import { get } from "../type.mjs";
import { rangeOf, scope } from "../view.mjs";

/** What one answer holds at most: messages and rows of the log together, stars, planets, and texts. */
const MOST = { rows: 20_000, tasks: 6000, sessions: 8000, words: 1000 };
/** What can become of a message on its way, beside being sent. */
const STEPS = ["held", "released", "dropped", "pass", "fail", "veto", "closed"];
const PLAIN = { tone: "ai", way: "each" };
const LATER = Number.MAX_SAFE_INTEGER;
const quoted = names => names.map(name => `'${name}'`).join();
const LIVES = quoted([...TASKS.map(s => "task." + s), "task.added", "task.round", ...SESSIONS.map(s => "session." + s), "session.opened", "post.held", "post.ended"]);
const RANK = "instr('held doing verify landing ready waiting done dropped', state)";

/** A list in which each value stands once, and the number that it has there. */
function list(values = []) {
  const numbers = new Map(values.map((value, i) => [value, i]));
  return { values, of(value) {
    if (value == null) return -1;
    if (!numbers.has(value)) numbers.set(value, values.push(value) - 1);
    return numbers.get(value);
  } };
}

function moment(value) {
  const at = Number(value);
  if (!Number.isSafeInteger(at) || at < 0) throw Object.assign(new Error("give a time in milliseconds"), { status: 400 });
  return at;
}
/** The rows of TABLE in the cut of the page, between two moments. */
function within(hub, of, cut, a = 0, b = LATER, view) {
  const { where, values } = scope(of, cut, view);
  return { sql: [...where, `at >= ${a} AND at < ${b}`].join(" AND "), values };
}
/** The messages that were sent between A and B, or written then and kept back, as the table `mail` for the query REST. One that waited for its time or for somebody's word belongs to the moment at which it went out. */
function mailed(hub, cut, a, b, rest) {
  const { where, values } = scope("messages", cut), went = "SELECT min(e.at) FROM event e WHERE e.ref = 'message/' || m.id AND e.kind = 'message.sent'";
  return { values, sql: `WITH mail AS (SELECT m.*, coalesce(CASE WHEN json_extract(plan, '$.at', '$.when', '$.approved') != '[null,null,null]' THEN (${went}) END, at) AS time FROM message m
    WHERE ${where.join(" AND ")} AND coalesce(state, '') != 'planned' AND (at >= ${a} AND at < ${b} OR id IN (SELECT message FROM receipt WHERE sent >= ${a} AND sent < ${b}))) ${rest}` };
}

/**
 * The stretch from FROM to TO in parts of MOST rows at the most, each {from, to, said, logged} with what every zone has in it. Cut at even moments, so that the parts stay
 * where they are while the present goes on.
 */
function partsOf(hub, cut, from, to, most, zones, view) {
  const parts = [], begin = at => ({ from: at, n: 0, said: [], logged: [] }), end = Math.min(to, latest(hub, cut, view) + 1);
  let part = begin(from);
  const close = at => { if (part.n) { parts.push({ ...part, to: at }); part = begin(at); } };
  function look(a, b) {
    const width = 2 ** Math.max(0, Math.ceil(Math.log2((b - a) / 1024))), mail = mailed(hub, cut, a, b, `SELECT time AS at, zone, 1 AS said FROM mail WHERE time >= ${a} AND time < ${b}`), log = within(hub, "log", cut, a, b, view);
    const counted = hub.store.all(`SELECT CAST((at - ${a}) / ${width} AS INTEGER) AS slot, zone, sum(said) AS said, count(*) AS n FROM (
      SELECT * FROM (${mail.sql}) UNION ALL SELECT at, zone, 0 FROM event WHERE ${log.sql}) GROUP BY slot, zone ORDER BY slot`, ...mail.values, ...log.values);
    for (const [slot, rows] of Map.groupBy(counted, row => row.slot)) {
      const n = rows.reduce((sum, row) => sum + row.n, 0), at = a + slot * width;
      if (part.n + n > most) close(at);
      if (n > most && width > 1) { look(at, Math.min(b, at + width)); continue; }
      part.n += n;
      for (const row of rows) {
        const zone = zones.of(row.zone) + 1;
        part.said[zone] = (part.said[zone] ?? 0) + row.said;
        part.logged[zone] = (part.logged[zone] ?? 0) + row.n - row.said;
      }
    }
  }
  if (end > from) look(from, end);
  parts.push({ ...part, to });
  return parts;
}
/** When something was said or logged last. The rows are looked at from the end on, because max(at) would go through all of them. */
function latest(hub, cut, view) {
  return Math.max(...[["messages", "message"], ["log", "event"]].map(([of, table]) => {
    const { where, values } = scope(of, cut, view);
    return hub.store.value(`SELECT at FROM ${table} WHERE ${where.join(" AND ")} ORDER BY at DESC LIMIT 1`, ...values) ?? 0;
  }));
}

const dataOf = event => event.more ??= event.data ? JSON.parse(event.data) : {};
/** Who took the task that has begun. */
const whoOf = event => dataOf(event).who ?? event.by;
/** The tasks and sessions with what became of each of them, and who had what in hand. ASKED: {from, to, isWhole}. */
function lives(hub, cut, { from, to, isWhole }, second, zones, most) {
  const all = (sql, ...values) => hub.store.all(sql, ...values), among = "IN (SELECT value FROM json_each(?))";
  const TASK = "SELECT id, number, zone, kind, state, size, owner, verifier, parent, created, changed FROM task WHERE ", SESSION = "SELECT name, zone, role, model, task, state, since, ended FROM session WHERE ";
  const cutOf = of => { const { where, values } = scope(of, cut); return [where.join(" AND "), values]; };
  let tasks, sessions, told, folded = [];
  if (isWhole) {
    const [inTasks, forTasks] = cutOf("tasks"), [inSessions, forSessions] = cutOf("sessions");
    tasks = all(TASK + inTasks + ` AND kind NOT IN ('request', 'decision') ORDER BY kind != 'module', ${RANK}, coalesce(finished, changed) DESC, number LIMIT ?`, ...forTasks, most.tasks);
    sessions = all(SESSION + inSessions + " ORDER BY ended IS NOT NULL, coalesce(ended, since) DESC, name LIMIT ?", ...forSessions, most.sessions);
    const refs = [...tasks.map(t => "task/" + t.id), ...sessions.map(s => "session/" + s.name)], log = within(hub, "log", { period: cut.period }, 0, to);
    told = all(`SELECT ref, at, kind, by, data FROM event WHERE ${log.sql} AND ref ${among} AND kind IN (${LIVES}) ORDER BY ref, seq`, ...log.values, JSON.stringify(refs));
    if (tasks.length === most.tasks) {
      const left = new Map(all(`SELECT zone, state, count(*) AS n FROM task WHERE ${inTasks} AND kind NOT IN ('request', 'module', 'decision') AND state != 'dropped' GROUP BY zone, state`, ...forTasks).map(row => [row.zone + " " + row.state, row]));
      for (const t of tasks) if (t.kind !== "module" && t.state !== "dropped") left.get(t.zone + " " + t.state).n--;
      folded = [...left.values()].filter(({ n }) => n).flatMap(({ zone, state, n }) => [zones.of(zone), TASKS.indexOf(state), n]);
    }
  } else {
    const log = within(hub, "log", cut, from, to);
    told = all(`SELECT ref, at, kind, by, data FROM event WHERE ${log.sql} AND kind IN (${LIVES}) ORDER BY ref, seq`, ...log.values);
    if (to === LATER) told.push(...unsaid(hub, cut, from, new Set(told.map(e => e.ref))));
    // with what has changed comes everything it speaks of, so that the answer explains itself
    const touched = kind => told.filter(e => e.ref?.startsWith(kind + "/")).map(e => e.ref.slice(kind.length + 1)), own = [...touched("task"), ...told.map(e => e.ref?.startsWith("session/") && dataOf(e).task)].filter(Boolean);
    const ties = own.length ? all(`SELECT needs AS id FROM edge WHERE task ${among} UNION SELECT parent FROM task WHERE id ${among}`, JSON.stringify(own), JSON.stringify(own)).map(row => row.id) : [];
    tasks = all(TASK + `id ${among} AND kind NOT IN ('request', 'decision')`, JSON.stringify([...new Set([...own, ...ties])]));
    sessions = all(SESSION + `name ${among}`, JSON.stringify([...touched("session"), ...told.map(e => e.kind === "task.doing" && whoOf(e)).filter(Boolean)]));
  }

  const tracks = new Map(), before = new Map(), hands = [], rounds = [];
  for (const event of told) {
    const { ref, at, kind } = event, [what, id] = [ref.slice(0, ref.indexOf("/")), ref.slice(ref.indexOf("/") + 1)], more = dataOf(event);
    if (kind === "task.round") {
      rounds.push([second(at), id, more.n, ...judgementCounts(more)]);
      continue;
    }
    const states = what === "task" ? TASKS : SESSIONS, state = states.indexOf(kind.slice(what.length + 1));
    if (state < 0) continue;
    if (!tracks.has(ref)) { tracks.set(ref, []); before.set(ref, states.indexOf(more.from)); }
    // a clock that was put back must not undo what came later in the ledger
    const track = tracks.get(ref), when = Math.max(second(at), track.at(-2) ?? -Infinity);
    if (track.at(-1) !== state) track.push(when, state);
    if (kind === "task.doing") hands.push([whoOf(event), id, when]);
    if (what === "session" && more.task) hands.push([id, more.task, when]);
  }
  /** What stood on the board already when the stretch began, or never had an event of its own, has its place in the track all the same. */
  function complete(ref, row, states, born, moved) {
    const track = tracks.get(ref) ?? [], now = states.indexOf(row.state), first = Math.max(-1, second(born));
    if (!isWhole && born < from) return track;
    if (!track.length) return now < 0 ? [] : [first, now];
    if (before.get(ref) >= 0 && first < track[0]) track.unshift(first, before.get(ref));
    if (isWhole && now >= 0 && track.at(-1) !== now) track.push(Math.max(track.at(-2), second(moved ?? 0)), now);
    return track;
  }
  const isGone = (track, ...states) => track.length === 2 && track[0] < 0 && states.includes(track[1]);
  const kept = { tasks: list(), sessions: list() };
  tasks = tasks.map(t => ({ ...t, track: complete("task/" + t.id, t, TASKS, t.created, t.changed) }))
    .filter(t => (t.kind === "module" || !isGone(t.track, TASKS.indexOf("done"), TASKS.indexOf("dropped"))) && (kept.tasks.of(t.id), true));
  sessions = sessions.map(s => ({ ...s, track: complete("session/" + s.name, s, SESSIONS, s.since, s.ended) })).filter(s => (s.track.length || !isWhole) && !isGone(s.track, SESSIONS.indexOf("closed")) && (kept.sessions.of(s.name), true));
  const has = { task: new Set(kept.tasks.values), session: new Set(kept.sessions.values) }, known = new Set(hands.map(([who, task]) => who + " " + task));
  const also = (who, task, when) => { if (who && task && when !== undefined && !known.has(who + " " + task)) { known.add(who + " " + task); hands.push([who, task, when]); } };
  for (const s of sessions) also(s.name, s.task, s.track[0]);
  if (isWhole) for (const t of tasks) for (const [who, state] of [[t.owner, "doing"], [t.verifier, "verify"]]) also(who, t.id, t.track[t.track.findIndex((one, i) => i % 2 && one === TASKS.indexOf(state)) - 1] ?? t.track[0]);
  const last = new Map(), assignments = [];
  for (const [who, task, when] of hands.sort((a, b) => a[2] - b[2])) {
    if (!has.session.has(who) || !has.task.has(task) || last.get(who) === task) continue;
    last.set(who, task);
    assignments.push(kept.sessions.of(who), kept.tasks.of(task), when);
  }
  const ids = JSON.stringify(kept.tasks.values), names = JSON.stringify(kept.sessions.values), roles = list();
  return {
    tasks: tasks.map(t => [t.id, t.number, zones.of(t.zone), t.track, has.task.has(t.parent) ? kept.tasks.of(t.parent) : -1, t.kind, t.size ?? 0]),
    sessions: sessions.map(s => [s.name, zones.of(s.zone), roles.of(s.role), Object.keys(MODELS).indexOf(s.model), s.track]),
    assignments, folded,
    edges: all(`SELECT needs, task FROM edge WHERE task ${among}`, ids).flatMap(e => has.task.has(e.needs) ? [kept.tasks.of(e.needs), kept.tasks.of(e.task)] : []),
    posts: all(`SELECT session, zone, role, since, ended FROM post WHERE session ${among} AND state != 'asked' AND since < ${to} ORDER BY since, session, zone, role`, names)
      .flatMap(p => [kept.sessions.of(p.session), zones.of(p.zone), roles.of(p.role), Math.max(-1, second(p.since)), p.ended == null ? -1 : second(p.ended)]),
    rounds: rounds.sort((a, b) => a[0] - b[0]).flatMap(([when, task, ...figures]) => has.task.has(task) ? [when, kept.tasks.of(task), ...figures] : []),
    roles: roles.values, numbers: kept.sessions
  };
}

/** The tasks that changed their state since FROM without an event that says so, as if there were one. */
function unsaid(hub, cut, from, told) {
  const { where, values } = scope("tasks", cut), states = quoted(TASKS.map(s => "task." + s));
  return hub.store.all(`SELECT 'task/' || id AS ref, changed AS at, 'task.' || state AS kind FROM task WHERE ${where.join(" AND ")} AND changed >= ?`, ...values, from)
    .filter(({ ref, kind }) => !told.has(ref) && hub.store.value(`SELECT kind FROM event WHERE ref = ? AND kind IN (${states}) ORDER BY seq DESC LIMIT 1`, ref) !== kind);
}

/** What was said and logged between A and B: the messages, a light for each of their readers, what became of them, and the rows of the log. */
function mass(hub, cut, a, b, second, zones, seats, view) {
  const kinds = list(), styles = [], logged = list(), refs = list(), messages = [], audiences = [], deliveries = [], steps = [], hops = [];
  const sat = new Map(), isSession = name => hub.store.value("SELECT 1 FROM session WHERE name = ?", name) === 1;
  const seat = name => { if (!sat.has(name)) sat.set(name, seats.of(isSession(name) ? "session/" + name : name === "hub" ? "hub" : "person/" + name)); return sat.get(name); };
  types(hub);
  /** The type of a message, or nothing when it was dropped or set aside since: what was said in it is told all the same. */
  function typeOf(kind, v) {
    try {
      const type = get(hub, "message", kind, v ?? undefined);
      return type.aside ? undefined : type;
    } catch (error) { if (["missing", "old"].includes(error.code)) return undefined; throw error; }
  }
  const kindOf = (kind, v) => { const n = kinds.of(v ? kind + "@" + v : kind); styles[n] ??= { kind, ...PLAIN, ...typeOf(kind, v)?.take("sky") }; return n; };
  const mail = mailed(hub, cut, a, b, `SELECT id, time, zone, sender, "to", kind, v, re, state, closed, answered, json_extract(data, '$.choice') AS choice
    FROM mail WHERE time >= ${a} AND time < ${b} ORDER BY time, id`), routes = [];
  for (const m of hub.store.each(mail.sql, ...mail.values)) {
    const to = JSON.parse(m.to), one = to.length === 1 && to[0].replace(/^@/, ""), kind = kindOf(m.kind, m.v), until = styles[kind].way === "stay" ? m.closed : m.closed ?? m.answered;
    messages.push(second(m.time), zones.of(m.zone), kind, m.id, seat(m.sender), m.re ?? -1, until ? second(until) : -1);
    // whom a single light reaches one sees by the light; of a message that is kept back only its address tells
    if (!one || !isSession(one) || ["held", "dropped"].includes(m.state)) audiences.push([m.id, to]);
    if (m.choice === "no" && m.re && isKind(m.re, "approval")) steps.push(second(m.time), m.id, STEPS.indexOf("veto"));
  }
  function isKind(id, name) {
    const asked = hub.store.get("SELECT kind, v FROM message WHERE id = ?", id);
    return Boolean(asked && typeOf(asked.kind, asked.v)?.is(name));
  }
  const sent = mailed(hub, cut, a, b, `SELECT r.message AS id, coalesce(r.sent, mail.at) AS time, r.reader, mail.sender, mail.kind, mail.v, json_extract(mail.plan, '$.route') AS route FROM mail JOIN receipt r ON r.message = mail.id
    WHERE r.reader != mail.sender AND coalesce(r.sent, mail.at) >= ${a} AND coalesce(r.sent, mail.at) < ${b} ORDER BY time, id, r.reader`);
  let count = -1, last;
  for (const r of hub.store.each(sent.sql, ...sent.values)) {
    if (last?.id !== r.id || last.time !== r.time) { count = deliveries.push(second(r.time), r.id, kindOf(r.kind, r.v), seat(r.sender), 0) - 1; last = r; }
    deliveries[count]++;
    deliveries.push(seat(r.reader));
    if (r.route) routes.push(r);
  }
  // a relay goes on from whoever answered last at the station before
  for (const [id, readers] of Map.groupBy(routes, r => r.id)) {
    const stations = JSON.parse(readers[0].route).map(group => group.map(one => one.name)), said = hub.store.all("SELECT sender, at FROM message WHERE re = ? AND kind = 'answer' ORDER BY at, id", id);
    for (const { reader, time } of readers) {
      const n = stations.findIndex(names => names.includes(reader)), from = n > 0 && (said.findLast(one => stations[n - 1].includes(one.sender) && one.at <= time)?.sender ?? stations[n - 1][0]);
      if (from) hops.push(second(time), id, seat(from), seat(reader));
    }
  }
  const log = within(hub, "log", cut, a, b, view), events = [], became = [];
  for (const e of hub.store.each(`SELECT at, zone, kind, ref, level FROM event WHERE ${log.sql} ORDER BY at, coalesce(origin, ''), coalesce(sourceSeq, seq)`, ...log.values)) {
    events.push(second(e.at), zones.of(e.zone), logged.of(e.kind), refs.of(e.ref), e.level);
    if (/^message\.(held|released|dropped|closed)$/.test(e.kind) && e.ref) became.push(e);
  }
  for (const { at, kind, ref } of became) {
    const id = Number(ref.slice(8));
    steps.push(second(at), id, STEPS.indexOf(kind === "message.closed" ? ended(hub, id, typeOf) : kind.slice(8)));
  }
  return { messageKinds: styles, messages, audiences, deliveries, messageSteps: inTime(steps, 3), hops, events, kinds: logged.values, refs: refs.values };
}
/** How a message that waited for something ended: a vote and an approval have a result. */
function ended(hub, id, typeOf) {
  const m = hub.store.get("SELECT kind, v, result FROM message WHERE id = ?", id), type = m && typeOf(m.kind, m.v), result = m?.result ? JSON.parse(m.result) : {};
  if (type?.is("vote")) return result.valid ? "pass" : "fail";
  if (type?.is("approval")) return result.yes ? "pass" : "fail";
  return "closed";
}
function inTime(flat, wide) {
  const rows = Array.from({ length: flat.length / wide }, (_, i) => flat.slice(i * wide, (i + 1) * wide));
  return rows.sort((a, b) => a[0] - b[0]).flat();
}

export function replay(hub, args, view, most = MOST) {
  const { zone, machine, period } = args, cut = { zone, machine, period }, range = rangeOf(hub, args), isWhole = args.since == null;
  const from = isWhole ? range.from : moment(args.since), until = args.until == null ? range.to : moment(args.until), to = until ?? LATER;
  const second = at => (at - from) / 1000, zones = list(isWhole ? hub.store.all("SELECT id FROM zone ORDER BY opened, id").map(z => z.id) : []), seats = list();
  const parts = partsOf(hub, cut, from, to, most.rows, zones, view), { numbers, ...picture } = lives(hub, cut, { from, to, isWhole }, second, zones, most), newest = parts.at(-1);
  const log = within(hub, "log", cut, from, to, view), wrong = hub.store.all(`SELECT at, zone, ref, by FROM event WHERE ${log.sql} AND level > 2 ORDER BY at DESC LIMIT 5000`, ...log.values).reverse();
  const number = name => numbers.values.includes(name) ? numbers.of(name) : -1;
  return {
    v: 2, from, to: until ?? hub.now() + 1, live: until == null || undefined, taskStates: TASKS, sessionStates: SESSIONS, models: Object.keys(MODELS), steps: STEPS,
    ...picture, ...mass(hub, cut, newest.from, newest.to, second, zones, seats, view),
    trouble: wrong.flatMap(e => [second(e.at), zones.of(e.zone), number(e.ref?.startsWith("session/") ? e.ref.slice(8) : e.by)]),
    seats: seats.values, zones: zones.values.map(id => ({ id })),
    parts: parts.map(({ from, to, said, logged }) => ({ from: second(from), to: to === LATER ? -1 : second(to), said: Array.from(said, n => n ?? 0), logged: Array.from(logged, n => n ?? 0) }))
  };
}

/** What the messages or the rows of the log between two moments say, in the order of the record; a row of the log with the handle under which its page is found. */
export function words(hub, { part, since, until, zone, machine, period }, view) {
  const cut = { zone, machine, period }, a = moment(since), b = moment(until), text = view.owner ? "coalesce(text, '')" : "CASE WHEN NOT coalesce(held, 0) THEN coalesce(text, '') END";
  if (part === "message") {
    const { sql, values } = mailed(hub, cut, a, b, `SELECT substr(${text}, 1, 240) AS words FROM mail WHERE time >= ${a} AND time < ${b} ORDER BY time, id LIMIT ${MOST.words + 1}`);
    return few(hub.store.all(sql, ...values)).map(row => [row.words]);
  }
  const { sql, values } = within(hub, "log", cut, a, b, view), rows = few(hub.store.all(`SELECT seq, substr(${text}, 1, 240) AS words FROM event WHERE ${sql} ORDER BY at, coalesce(origin, ''), coalesce(sourceSeq, seq) LIMIT ${MOST.words + 1}`, ...values));
  return rows.map(row => [row.words, view.owner ? row.seq : encodePosition(hub, row.seq, view)]);
}
function few(rows) {
  if (rows.length > MOST.words) throw Object.assign(new Error("choose a shorter stretch: at most " + MOST.words + " texts at a time"), { status: 400 });
  return rows;
}

export const sky = {
  command: "sky.replay", right: "see", long: true,
  say: "what happened between two moments: the record behind the picture of the Overview",
  args: "--zone:zone --machine:machine --period --since:time --until:time --part:(message,event)", about: { part: "Only the words of its messages or log rows" },
  eg: ["swarm sky replay --zone core"],
  run: (hub, args, view) => (args.part ? words : replay)(hub, args, view)
};
