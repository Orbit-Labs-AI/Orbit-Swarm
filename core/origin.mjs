import { mask } from "./scrub.mjs";
import { access, may } from "./rights.mjs";

const session = reader => typeof reader === "string" ? reader : reader.session ?? reader.name;
const MAX = 64;
const DAY = 86400000;

// One writer per hub. A clearance covers only revisions the reviewer could see.
function marks(hub, name) {
  const rows = hub.tables.guard_mark.all("WHERE coalesce(reader,session)=?", name);
  const cleared = new Map();
  for (const row of rows) for (const [id, turn] of Object.entries(row.seen))
    cleared.set(id, Math.max(turn, cleared.get(id) ?? 0));
  const live = rows.filter(row => row.since != null && row.turn > (cleared.get(row.session) ?? 0));
  const here = (hub.ledger ?? hub.localLedger)?.name ?? "here";
  const own = rows.find(row => row.hub === here);
  const next = { session: own?.session ?? JSON.stringify([name, here]), reader: name, hub: here, turn: (own?.turn ?? 0) + 1,
    seen: own?.seen ?? {} };
  return { rows, live, own: live.includes(own) ? own : null, next };
}

export function of(hub, reader) {
  const { live } = marks(hub, session(reader));
  const since = live.length ? Math.min(...live.map(r => r.since)) : null;
  const all = new Set(live.flatMap(r => r.sources));
  const sources = [...all].slice(0, MAX);
  const incomplete = all.size > MAX || live.some(r => r.incomplete) || since != null && hub.now() - since >= 90 * DAY;
  return { since, n: sources.length, sources, incomplete };
}

function mark(hub, reader, added) {
  const name = session(reader);
  const { own, next, live } = marks(hub, name);
  const all = new Set([...(own?.sources ?? []), ...added.sources]);
  const since = Math.min(own?.since ?? Infinity, added.since ?? hub.now());
  hub.tables.guard_mark.put({ ...next, since, sources: [...all].slice(0, MAX),
    incomplete: Number(Boolean(own?.incomplete || added.incomplete || all.size > MAX)) });
  if (!live.length) hub.emit("origin.marked", { zone: reader.zone, data: { session: name, ref: added.sources[0] } });
}

export function inherit(hub, predecessor, next) {
  const trail = of(hub, predecessor);
  if (trail.n || trail.incomplete) mark(hub, next, trail);
}

export function knownHost(hub, source) {
  if (!hub || !/^web:[a-z0-9.-]+(?:\/|$)/i.test(source)) return false;
  const host = source.slice(4).split("/")[0].toLowerCase();
  return hub.setting("guardKnown").some(s => typeof s === "string" && s.toLowerCase() === host);
}

export function read(hub, reader, { via, how = "whole", origin, version, zone, incomplete = false }) {
  const ref = mask(typeof via === "object" ? via.ref : via);
  const name = session(reader), now = hub.now();
  if (!name || !ref && !incomplete) throw new Error("A read needs its session and source.");
  const message = ref?.startsWith("message:") ? hub.tables.message?.get(Number(ref.slice(8))) : null;
  origin ??= via?.origin ?? message?.origin ?? (/^(web|github|server):/.test(ref) ? 0 : null);
  zone ??= message?.zone;
  if (knownHost(hub, ref)) origin = null;
  if (ref) hub.store.run("INSERT INTO trail(session,ref,version,how,reader,at,last,origin,zone) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(session,ref,version,how) DO UPDATE SET last=max(last,excluded.last),origin=coalesce(min(origin,excluded.origin),origin,excluded.origin)",
    name, ref, version ?? via?.version ?? 0, how, reader.name ?? name, now, now, origin, zone ?? reader.zone ?? null);
  if ((origin === 0 || incomplete) && name !== reader.person) mark(hub, reader, { sources: origin === 0 && ref ? [ref] : [], since: now, incomplete });
}

export function related(hub, a, b) {
  if (a === b) return true;
  if (!hub.tables.session) return false;
  function above(child, ancestor) {
    const path = new Set([child]);
    for (const id of path) {
      if (id === ancestor) return true;
      const row = hub.tables.session.get(id);
      if (row?.parent) path.add(row.parent);
      if (row?.after) path.add(row.after);
      for (const peer of hub.store.all("SELECT name FROM session WHERE after=?", id)) path.add(peer.name);
    }
    return false;
  }
  return above(a, b) || above(b, a);
}

export function independent(hub, caller, item) {
  const human = caller.name === caller.person;
  const proof = human && ["terminal", "device"].includes(caller.proof);
  if (proof && caller.person === "user" && caller.trust === "own") return true;
  const sender = !item.person && item.by && hub.tables.session?.get(item.by);
  const person = item.person || (sender && (sender.person || "user"));
  if (caller.name === item.by || !human && person && person === caller.person) return false;
  if (human) return Boolean(proof);
  if (item.incomplete || item.kind === "act" && hub.setting("guardSecondHuman")) return false;
  const own = of(hub, caller);
  return !own.incomplete && !related(hub, caller.name, item.by) && !own.sources.some(s => item.sources.includes(s));
}

export async function clean(hub, who, thing) {
  const { caller } = access(hub, who);
  if (thing && typeof thing === "object" && thing.ref) {
    if (!may(hub, caller, thing.zone ? "lead" : "admin", thing.zone ?? "*")) return false;
    const source = thing.by ? of(hub, thing.by) : { sources: [], incomplete: true };
    const sources = [...new Set([...source.sources, ...(thing.sources ?? [])])];
    return independent(hub, caller, { ...thing, sources, incomplete: source.incomplete || thing.incomplete || sources.length > MAX });
  }
  const name = session(thing), target = hub.tables.session?.get(name);
  if (!may(hub, caller, target?.zone ? "lead" : "admin", target?.zone ?? "*")) return false;
  return hub.tx(() => {
    const old = of(hub, name);
    if (!independent(hub, caller, { ...old, by: name, person: target?.person })) return false;
    if (old.since != null) {
      const { rows, next } = marks(hub, name);
      hub.tables.guard_mark.put({ ...next, since: null, sources: [], incomplete: 0, cleared: hub.now(),
        seen: Object.fromEntries(rows.map(row => [row.session, row.turn])) });
    }
    return true;
  });
}

export function readerSession(hub, { reader, end }) {
  if (!end || reader === end) return reader;
  const actual = hub.tables.session?.get(end);
  return actual && hub.modules.post?.predecessors(hub, end).includes(reader) ? end : reader;
}

export function localReaders(hub, ref, { version, since = 0, caller } = {}) {
  const floor = Math.max(since, hub.now() - 90 * DAY);
  const pinned = /^(file:.*)@([1-9]\d*)$/.exec(ref);
  if (pinned) {
    if (version != null && version !== Number(pinned[2])) return { rows: [], since: floor };
    ref = pinned[1];
    version = Number(pinned[2]);
  }
  const rows = hub.store.all("SELECT * FROM trail WHERE ref=? AND last>=? AND (? IS NULL OR version=?)", ref, floor, version ?? null, version ?? null);
  if (ref.startsWith("message:") && hub.tables.seen) {
    for (const row of hub.store.all("SELECT s.*,m.zone FROM seen s JOIN message m ON m.id=s.message WHERE s.message=? AND s.read>=?", Number(ref.slice(8)), floor)) {
      const session = readerSession(hub, row);
      if (!rows.some(r => r.session === session)) rows.push({ ref, session, reader: row.reader, at: row.read, last: row.read, zone: row.zone });
    }
  }
  return { rows: rows.filter(r => !caller || r.reader === caller.name || may(hub, caller, r.zone ? "lead" : "admin", r.zone ?? "*")), since: floor };
}

export async function readers(hub, ref, opts = {}) {
  const { caller, version } = opts;
  const result = localReaders(hub, ref, opts);
  const missing = [];
  const peers = (hub.peer?.copies?.() ?? hub.peer?.voters?.() ?? []).filter(id => id !== hub.peer.id);
  const identity = caller && { name: caller.name, person: caller.person, end: caller.end, proof: caller.proof, trust: caller.trust };
  const responses = await Promise.allSettled(peers.map(id => hub.peer.request(id, "guard.readers", { ref, version, since: result.since, caller: identity }, 5000)));
  for (const [i, response] of responses.entries()) {
    if (response.status !== "fulfilled") { missing.push(peers[i]); continue; }
    result.since = Math.max(result.since, response.value.since);
    for (const row of response.value.rows)
      if (!caller || row.reader === caller.name || may(hub, caller, row.zone ? "lead" : "admin", row.zone ?? "*")) result.rows.push(row);
  }
  return { ...result, missing };
}
