/**
 * A record as the hub tells it (modules/board/replay.mjs), out of a few words. Tasks are [id, number, zone, track, size, id of the task above it, type], sessions [name, zone, role, model, task, track], mail is
 * {second, id, from, to: [names], kind, re, until}; whatever isn't said is empty.
 */
export const STYLES = { note: { tone: "ai", way: "each" }, question: { tone: "warn", way: "each" }, answer: { tone: "good", way: "return" }, vote: { tone: "warn", way: "return" }, relay: { tone: "ai", way: "station" }, dialogue: { tone: "ai", way: "stay" } };
export function told({ from = 0, zones = ["a"], tasks = [], sessions = [], mail = [], log = [], assignments, ...more }) {
  const roles = [...new Set(sessions.map(([, , role]) => role))], seats = [], kinds = [], messageKinds = [], deliveries = [], names = sessions.map(([name]) => name), refs = [];
  const of = (list, value) => (list.includes(value) ? list.indexOf(value) : list.push(value) - 1), seat = (name) => of(seats, names.includes(name) ? "session/" + name : name === "hub" ? "hub" : "person/" + name);
  const kind = (name) => { const known = messageKinds.findIndex((one) => one.kind === name); return known >= 0 ? known : messageKinds.push({ kind: name, ...STYLES[name] }) - 1; };
  for (const { second, id, from: sender, to, kind: name = "note" } of mail) if (to.length) deliveries.push(second, id, kind(name), seat(sender), to.length, ...to.map(seat));
  return {
    v: 2, from, live: true, taskStates: ["waiting", "ready", "doing", "verify", "landing", "held", "done", "dropped"], sessionStates: ["starting", "working", "idle", "closed"], models: ["opus"],
    steps: ["held", "released", "dropped", "pass", "fail", "veto", "closed"], zones: zones.map((id) => ({ id })), roles,
    tasks: tasks.map(([id, n, zone, track, size, above, type]) => [id, n, zone, track, tasks.findIndex(([other]) => other === above), type ?? "build", size ?? 0]),
    sessions: sessions.map(([name, zone, role, model, , track]) => [name, zone, roles.indexOf(role), model, track]),
    assignments: assignments ?? sessions.flatMap(([, , , , task, track], i) => { const at = tasks.findIndex(([id]) => id === task); return at < 0 ? [] : [i, at, track[0]]; }),
    messages: mail.flatMap(({ second, id, from: sender, kind: name = "note", re = -1, until = -1, zone = 0 }) => [second, zone, kind(name), id, seat(sender), re, until]),
    events: log.flatMap(({ second, kind: name, ref, zone = 0, level = 0 }) => [second, zone, of(kinds, name), ref ? of(refs, ref) : -1, level]),
    deliveries, messageKinds, seats, kinds, refs, parts: [{ from: 0, to: -1 }], ...more,
  };
}
