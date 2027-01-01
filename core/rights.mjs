import { revision } from "./revision.mjs";
import { problemOf } from "./answer.mjs";
import { blockedZonesFor, criticalAside, oldFieldProblem } from "./aside-guard.mjs";
export { changed, onRevoke } from "./revision.mjs";
export { through, closeWindows } from "./window.mjs";

export const levels = Object.freeze(["none", "see", "say", "work", "lead", "admin"]);

/** The authenticated human acting as himself, never a guest, agent, program or --as preview. */
export function selfPerson(who) {
  if (!who || who.as != null || who.revoked) return null;
  const person = who.person ?? (who.owner === true && who.name == null ? "user" : null);
  if (!person || person === "guest" || person === "@preview") return null;
  if (who.name != null && who.name !== person) return null;
  if (who.name == null && (who.session || who.agent || who.role === "program" || who.role === "guest")) return null;
  return person;
}
export const local = Object.freeze({ name: "user", person: "user", role: "user", trust: "own", proof: "terminal" });
const codes = { 400: "usage", 401: "auth", 403: "right", 404: "missing", 409: "state", 413: "large", 422: "content", 426: "old", 429: "much", 503: "away" };
export const fail = (status, message) => problemOf(codes[status], message);
const denied = () => fail(403, "this entrance is closed");
const live = (row, now) => row?.state === "open" && (row.until == null || row.until > now);

function identity(hub, who, now) {
  if (hub.live.pendingWipes) throw fail(503, "waiting for confirmed erasures before serving this board");
  const { name, person = name, trust = "member", end } = who;
  if (!name || !person || person === "lead") throw denied();
  const guest = person === "guest", outside = trust === "outside" || guest, human = name === person && !guest;
  if (guest && name !== "guest") throw denied();
  if (person === "user") {
    if (!outside && !["own", "swarm"].includes(trust)) throw denied();
  } else if (!guest && !live(hub.tables.person?.get(person), now)) throw denied();
  if (who.page) {
    const page = hub.tables.local_page?.get(who.page);
    if (!page || page.person !== person || page.until <= now) throw denied();
  }
  const agent = name !== person;
  const session = agent && hub.tables.session?.get(name);
  if (agent && (!session || (session.person || "user") !== person || session.ended != null || session.state === "closed")) throw denied();
  if (end && !(person === "user" && !outside && end === hub.ledger?.id)) {
    const device = hub.tables.device?.get(end);
    if (!live(device, now) || device.person !== person || (device.kind === "program" && device.session !== name)) throw denied();
    if (device.via) {
      const issuer = hub.tables.device.get(device.via);
      if (!live(issuer, now) || issuer.person !== person || issuer.kind === "program") throw denied();
    }
    if (agent && device.kind !== "program" && (device.kind !== "node" || session.end !== end)) throw denied();
  } else if (agent && session.end) throw denied();
  const blocks = criticalAside(hub);
  let callerBlock = null;
  if (blocks) {
    if (blocks.persons.has(person)) callerBlock = blocks.persons.get(person);
    else if (end && blocks.devices.has(end)) callerBlock = blocks.devices.get(end);
    else if (session?.origin === "program" && blocks.programs.has(session.name)) callerBlock = blocks.programs.get(session.name);
    else if (session && blocks.posts.has(session.name)) callerBlock = blocks.posts.get(session.name);
  }
  return { caller: { ...who, name, person, trust, proof: human ? who.proof : null }, human, outside, guest, session, blocks, callerBlock };
}

export function personCaller(hub, person, end, name = person) {
  const device = end && hub.tables.device?.get(end);
  const session = name !== person && hub.tables.session?.get(name);
  const outside = person === "guest" || device?.kind === "page";
  const trust = outside ? "outside" : person === "user" ? "swarm" : "member";
  return identity(hub, {
    name, person, end, trust, external: !!end, proof: device && !session ? "device" : null,
    role: session ? session.role : person === "user" && !outside ? "user" : "member",
    ...(session && { zone: session.zone, task: session.task, session: name })
  }, hub.now()).caller;
}

function localAuthority(caller) {
  if (caller?.name !== "user" || (caller.person ?? "user") !== "user" || caller.role !== "user" ||
      caller.agent || caller.session || caller.remote || caller.external || caller.outside || caller.trust === "outside") return;
  if (caller.page && caller.surface === "web" && caller.proof === "device" && caller.trust === "own") return "page";
  if (!caller.page && !caller.end && (caller.proof === "terminal" || caller.proof === undefined && !caller.trust)) return "terminal";
}

export const atTerminal = caller => localAuthority(caller) === "terminal";

export function isLocalOwner(caller) {
  if (!caller || typeof caller !== "object") return false;
  if (caller.as != null || caller.remote || caller.external || caller.outside || caller.viaHub || caller.agent || caller.session) return false;
  if (caller.trust === "outside" || caller.trust === "member") return false;
  if (caller.name !== "user" || (caller.person ?? "user") !== "user") return false;
  if (caller.role && caller.role !== "user") return false;
  if (caller.page) return caller.surface === "web" && caller.trust === "own";
  if (caller.end) return false;
  return caller.proof === "terminal" || caller.proof === undefined;
}

export function localOwner(caller) {
  if (!localAuthority(caller)) throw fail(403, "only the local owner may do this");
}

function ancestors(tree, zone) {
  const chain = new Set();
  while (zone) {
    const row = tree.get(zone);
    if (!row || chain.has(zone)) return;
    chain.add(zone);
    if (row.isolated) return { chain, boundary: zone };
    zone = row.parent;
  }
  return { chain: chain.add("*"), boundary: "" };
}

function roleCap(hub, session, held, now, tree) {
  if (session.origin === "program") {
    const program = hub.tables.program?.get(session.name);
    if (!program || program.dropped != null || !(program.until > now)) throw denied();
    const zones = new Set(program.zones);
    return (zone, { boundary }) => !boundary && zones.has(zone) ? Math.min(program.level, 3) : 0;
  }
  if (!held || held.invalid || !held.highestRole) return () => 0;
  if (held.hasRootPlan && !held.hasRootLead) {
    return (zone, { chain, boundary }) => {
      if ((held.boundary ?? "") !== boundary || zone === "*") return 0;
      const z = tree.get(zone);
      if (!z || z.state && z.state !== "open") return 0;
      let cap = 3;
      for (const id of chain) cap = Math.max(cap, held.posts.get(id) ?? 0);
      return cap;
    };
  }
  return (zone, { chain, boundary }) => {
    if ((held.boundary ?? "") !== boundary) return 0;
    let cap = held.hasRootLead ? 4 : 0;
    for (const id of chain) cap = Math.max(cap, held.posts.get(id) ?? 0);
    return cap || Math.min(2, held.highestRole);
  };
}

// Re-authorize delegated reads without putting the administrator’s identity on the projected caller.
const previewSource = new WeakMap();
function preview(hub, { as, ...who }) {
  const viewer = access(hub, who);
  if (!viewer.human || !(viewer.global === 5 || [...viewer.reach.values()].includes(5)))
    throw fail(403, "only an administrator can preview another member");
  const subject = as === "user" ? local : { name: as, person: as, trust: as === "guest" ? "outside" : "member" };
  if (typeof as !== "string" || as !== "guest" && as !== "user" && hub.tables.person.get(as)?.state !== "open")
    throw fail(404, "there is no such person");
  const other = access(hub, subject), reach = new Map();
  const shared = viewer.all ? other.all ? hub.tables.zone.all().map(row => [row.id, 5]) : other.reach : viewer.reach;
  for (const [zone, level] of shared) {
    if (level < 5 && !viewer.all) continue;
    const both = Math.min(level, other.all ? 5 : other.reach.get(zone) ?? 0);
    if (both) reach.set(zone, both);
  }
  const global = Math.min(viewer.global, other.global);
  if (!reach.size && !global && !(viewer.all && as === "guest")) throw fail(404, "there is no such person");
  const caller = viewer.caller.person === as ? { ...viewer.caller, as, proof: null }
    : { name: "@preview", person: "@preview", role: "member", trust: "member", proof: null, as, remote: true };
  previewSource.set(caller, { ...who, as });
  return { caller, all: false, human: true,
    reach, global, names: viewer.names.intersection(other.names) };
}

function memberDoor(hub, who) {
  const node = hub.tables.node_line.get(1), session = hub.tables.session.get(who.name);
  if (who.as != null || who.end || who.proof || hub.live.pendingWipes || !hub.live.memberClient || node?.state !== "open" || node.device !== hub.live.node?.device ||
      node.person !== who.person || who.name === who.person || who.session !== who.name || !["member", "swarm"].includes(who.trust) ||
      !session || session.origin !== "hub" || session.person !== node.person || session.held || session.ended != null ||
      session.zone !== who.zone || session.role !== who.role || session.end || session.machine !== "here") throw denied();
  const row = hub.store.get("SELECT lease,epoch FROM shift WHERE session=? AND n=? AND ended IS NULL", who.name, session.shift);
  const lease = row && hub.tables.lease.get(row.lease);
  if (!lease?.request.remote || lease.trace !== node.server || lease.session !== who.name || lease.person !== who.person ||
      lease.node !== session.machine || lease.zone !== session.zone || JSON.stringify(lease.epoch) !== row.epoch ||
      lease.id !== who.memberLease || lease.state !== "held" || lease.ended != null || lease.until != null && lease.until <= hub.now()) throw denied();
  return { caller: who, all: false, human: false, reach: new Map(), names: new Set(), global: 0 };
}

function memberProgram(hub, who) {
  const node = hub.tables.node_line?.get(1);
  if (who.as != null || who.proof || hub.live.pendingWipes || !hub.live.memberClient || node?.state !== "open" ||
      node.device !== hub.live.node?.device || node.person !== who.person || !who.name || who.name === who.person ||
      who.session !== who.name || who.role !== "program" || who.trust !== "member") throw denied();
  return { caller: who, all: false, human: false, reach: new Map(), names: new Set(), global: 0 };
}

const BOUNDED = Symbol("orbit.bounded.scope");

export const isBoundedScope = who => Boolean(who?.[BOUNDED]);

export function bindBoundedScope(caller, scope, actor = {}) {
  const name = typeof actor?.name === "string" && actor.name.trim() ? actor.name.trim() : "ext:program";
  const token = {
    name,
    person: caller?.person ?? null,
    role: "program",
    trust: "outside",
    proof: null,
    external: true,
    outside: true,
    ...(actor?.extension ? { programExtension: actor.extension } : {}),
    ...(caller?.lang ? { lang: caller.lang } : {})
  };
  const entry = Object.freeze({
    ...scope,
    all: false,
    human: false,
    global: 0,
    shelf: false,
    names: new Set([name]),
    canFinish: () => false,
    rootPlan: null,
    rootLead: false,
    caller: token
  });
  Object.defineProperty(token, BOUNDED, { value: entry, enumerable: true });
  return Object.freeze(token);
}

function buildScope(hub, info, { now, sources = new Map(), heldOwner = info.session?.name, allowEnded = false, extraNames = [] } = {}) {
  const { caller, session, guest, outside, human, blocks = criticalAside(hub), callerBlock = null } = info;
  const owner = caller.person === "user", reach = new Map(), names = new Set([caller.name, ...extraNames]);
  const all = owner && human && !outside;
  const tree = blocks || !all ? new Map(hub.tables.zone ? hub.store.all("SELECT * FROM zone").map(z => [z.id, z]) : []) : null;
  const blockedZones = blockedZonesFor(blocks, tree, caller.person);
  if (all) return { caller, all, human, reach, names, global: 5, ...(blockedZones && { blockedZones }), ...(blocks && { criticalBlocks: blocks }), ...(callerBlock && { callerBlock }) };
  const grants = new Map(owner ? [] : hub.store.all("SELECT zone,level FROM granted WHERE person=? AND (until IS NULL OR until>?)",
    caller.person, now).map(g => [g.zone, g.level]));
  const paths = new Map(["*", ...tree.keys()].map(id => [id, ancestors(tree, id === "*" ? null : id)]));
  const held = session && session.origin !== "program" && hub.modules.post?.postReach(hub, heldOwner, { now, tree, allowEnded });
  const cap = session && roleCap(hub, session, held, now, tree);
  const limit = guest ? 1 : outside || session ? 4 : 5;
  const own = owner ? 5 : grants.get("*") ?? 0, global = session ? 0 : Math.min(limit, own);
  // An agent has no right over the whole swarm; it only opens what goes along with a message or a request there, where its person may.
  const shelf = !!cap && Math.min(own, cap("*", paths.get("*"))) > 0;
  for (const [zone, path] of paths) {
    if (zone === "*" || !path || outside && path.boundary || blockedZones?.has(zone)) continue;
    let level = owner ? 5 : 0;
    for (const id of path.chain) {
      if ((grants.get(id) ?? 0) <= level) continue;
      level = grants.get(id);
      sources.set(zone, id);
    }
    level = Math.min(level, limit, cap ? cap(zone, path) : 5);
    if (level > 0) reach.set(zone, level);
  }
  if (session && reach.size && session.origin !== "program")
    for (const name of hub.modules.post.predecessors(hub, session.name)) names.add(name);
  if (human && hub.tables.post && hub.tables.session.columns.includes("person")) {
    for (const row of hub.store.all(`SELECT DISTINCT p.session AS name, p.zone FROM post p JOIN session s ON p.session=s.name
      WHERE coalesce(nullif(s.person,''),'user')=? AND p.state='held' AND p.ended IS NULL AND (p.until IS NULL OR p.until>?)`, caller.person, now))
      if (reach.has(row.zone)) names.add(row.name);
  }
  const canFinish = task => {
    if (!session || outside || session.origin === "program" || held?.invalid || !reach.has(task.zone)) return false;
    const granted = owner || [...paths.get(task.zone).chain].some(id => grants.get(id) >= 3);
    return granted && hub.modules.post.leavingRight(hub, session, task, { now, tree }) >= 3;
  };
  const rootPlan = held?.hasRootPlan && !held.invalid && !outside && held.rootPlanTask ? {
    task: held.rootPlanTask,
    canPlanZone(id) {
      const existing = tree.get(id);
      if (existing) {
        if (!existing.state || existing.state === "open") return (reach.get(id) ?? 0) >= 3;
        if (paths.get(id)?.boundary) return false;
        if (owner) return true;
        return [...paths.get(id).chain].some(z => (grants.get(z) ?? 0) >= 4);
      }
      const parent = id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : "*";
      if (parent !== "*") {
        const pRow = tree.get(parent);
        if (!pRow || pRow.state && pRow.state !== "open" || paths.get(parent)?.boundary) return false;
      }
      if (owner) return true;
      const path = paths.get(parent);
      return Boolean(path && !path.boundary && [...path.chain].some(z => (grants.get(z) ?? 0) >= 4));
    }
  } : null;
  return { caller, all, reach, names, global, shelf, human, sources, canFinish, rootPlan, rootLead: !!(held?.hasRootLead && !held.invalid && !outside), ...(blockedZones && { blockedZones }), ...(blocks && { criticalBlocks: blocks }), ...(callerBlock && { callerBlock }) };
}

/** Internal read-only scope for rendering the initial task brief of an unconfirmed handover successor. */
export function stagedBriefCaller(hub, session) {
  if (!session || session.origin !== "hub" || session.ended != null || session.held || !session.before) return null;
  const prior = hub.tables.session?.get(session.before);
  if (!prior || prior.after || prior.held || prior.noted?.target !== session.name ||
      (prior.person || "user") !== (session.person || "user") || prior.boundary !== session.boundary) return null;
  const now = hub.now(), person = session.person || "user";
  const who = {
    name: session.name, session: session.name, person, role: session.role, zone: session.zone, task: session.task,
    end: session.end ?? undefined, trust: person === "user" ? "swarm" : "member", proof: null
  };
  const info = identity(hub, who, now);
  const scope = buildScope(hub, info, { now, heldOwner: prior.name, allowEnded: true, extraNames: [prior.name] });
  if (!scope.reach.size && !scope.rootPlan) return null;
  const token = { ...scope.caller };
  Object.defineProperty(token, BOUNDED, { value: Object.freeze(scope), enumerable: true });
  return Object.freeze(token);
}

export function access(hub, who, sources) {
  if ("access" in hub) return hub.access;
  if (who?.[BOUNDED]) return who[BOUNDED];
  if (who.memberLease) return memberDoor(hub, who);
  if (who.memberProgram) return memberProgram(hub, who);
  if (who.as != null) return preview(hub, previewSource.get(who) ?? who);
  const now = hub.now(), info = identity(hub, who, now);
  return buildScope(hub, info, { now, sources });
}

/** Whether NOW still holds all that BEFORE did. A session that opened or a right that was added takes nothing away from anybody. */
export const holds = (before, now) => !now.callerBlock && !now.criticalBlocks?.global && (
  now.all && (!now.blockedZones?.size || Boolean(before.blockedZones) && [...now.blockedZones.keys()].every(z => before.blockedZones.has(z)))
  || !before.all && now.global >= before.global &&
  [...before.reach].every(([zone, level]) => (now.reach.get(zone) ?? 0) >= level) && before.names.isSubsetOf(now.names) && (!before.shelf || !!now.shelf) &&
  (!before.rootPlan || now.rootPlan?.task === before.rootPlan.task));

const zoneOf = where => typeof where === "string" ? where : where?.zone;
const ATTACHED = "*/attached";
/** Where the right to an entry of the library is asked for. On the shelf of the whole swarm, what a person attached is a place of its own: the owner's agents may read it, and nothing beside it. */
export const placeOf = entry => entry.zone ?? (entry.fold?.startsWith("/attached/") ? ATTACHED : "*");

export function allows({ all, reach, caller, global, shelf, human, blockedZones, criticalBlocks, callerBlock }, right, where) {
  if (callerBlock || criticalBlocks?.global) return false;
  if (right === "own") return human && caller.as == null && caller.trust !== "outside" && (where?.person ?? "user") === caller.person;
  const min = levels.indexOf(right), zone = zoneOf(where);
  if (zone && zone !== "*" && blockedZones?.has(zone)) return false;
  const level = zone === "*" ? global : zone === ATTACHED ? Math.max(global, Number(!!shelf)) : reach.get(zone) ?? 0;
  return min > 0 && (all || level >= min);
}

export function seesErasure(hub, scope, { zone, ref }) {
  if (scope.all) return true;
  if (!zone && ref.startsWith("message/")) {
    const id = Number(ref.slice(8));
    if (scope.names.has(hub.tables.message.get(id)?.sender)) return true;
    return hub.tables.receipt.all("WHERE message=?", id).some(row => scope.names.has(row.reader));
  }
  return allows(scope, "see", zone ?? "*");
}

export const may = (hub, who, right, where) => allows(access(hub, who), right, where);

export function heldRight(a, zone) {
  if (a.all) return "admin";
  const level = Math.max(a.global ?? 0, zone && zone !== "*" ? a.reach.get(zone) ?? 0 : 0);
  return levels[level] ?? "see";
}

export function need(hub, who, right, where) {
  const a = access(hub, who), zone = zoneOf(where);
  if (a.callerBlock) throw oldFieldProblem(a.callerBlock);
  if (a.criticalBlocks?.global) throw oldFieldProblem(a.criticalBlocks.global);
  if (zone && zone !== "*" && a.blockedZones?.has(zone)) throw oldFieldProblem(a.blockedZones.get(zone));
  if (allows(a, right, where)) return;
  if (!a.human && ["admin", "own"].includes(right)) throw problemOf("person", "only a person does this");
  if (right === "own") {
    if (zone && zone !== "*" && !allows(a, "see", zone)) throw fail(404, `there is no zone ${zone}`);
    throw fail(403, "only its owner can do this");
  }
  if (zone === "*") throw fail(403, `this requires ${right} on the whole board; ask a board administrator`);
  if (!allows(a, "see", zone)) throw fail(404, `there is no zone ${zone}`);
  const held = heldRight(a, zone);
  throw fail(403, held === "see"
    ? `you may see ${zone} but not ${right} in it; ask an administrator`
    : `you may ${held} ${zone} but not ${right} in it; ask an administrator`);
}

export function* zonePeople(hub, zone) {
  const people = hub.tables.person.all("WHERE state='open' ORDER BY id").map(p => p.id);
  if (hub.live.public?.guests) people.push("guest");
  for (const person of new Set(["user", ...people])) {
    const caller = { person, name: person, trust: person === "user" ? "own" : person === "guest" ? "outside" : "member" };
    const sources = new Map(), scope = access(hub, caller, sources);
    if (!allows(scope, "see", zone)) continue;
    yield { person, caller, scope, sources };
  }
}

export function zones(hub, who, right = "see") {
  const a = access(hub, who);
  return a.all ? "all" : new Set([...a.reach.keys()].filter(z => allows(a, right, z)));
}

export async function deviceWrite(hub, run) {
  if (hub.ledger) {
    if (!hub.live.helm) throw fail(503, "the group is not ready");
    return hub.live.helm.propose(run);
  }
  const result = hub.tx(run);
  await hub.flushed();
  return result;
}

export function peerPerson(hub, from, end) {
  if (!hub.peer.copies().includes(from) || hub.ledger.closedAt(from)) throw denied();
  if (!end) return local;
  const device = hub.tables.device.get(end);
  if (!["node", "page"].includes(device?.kind)) throw denied();
  return personCaller(hub, device.person, end);
}

export function administersWork(w, person) {
  if (!w.access) return false;
  const jobs = [
    ["task", "person=? AND era IS NULL AND state NOT IN ('done','dropped')"],
    ["notice", "person=? AND era IS NULL AND state IN ('open','back','below')"],
    ["message", "sender=? AND era IS NULL AND state='planned'"],
    ["session", "person=? AND ended IS NULL AND state!='closed'"],
    ["share", "[by]=?", "whom"]
  ];
  return jobs.some(([table, condition, zone = "zone"]) => w.tables[table] &&
    !!w.store.value(`SELECT 1 FROM ${table} WHERE ${condition} AND ${zone} IN (SELECT zone FROM reach WHERE level=5) LIMIT 1`, person));
}

export function ticket(hub, who) {
  if (who.memberLease) return () => {
    try { return !hub.closing && !!memberDoor(hub, who); }
    catch (error) { if (error.status === 403) return false; throw error; }
  };
  if (who.memberProgram) return () => {
    try { return !hub.closing && !!memberProgram(hub, who); }
    catch (error) { if (error.status === 403) return false; throw error; }
  };
  if (who.as != null) access(hub, who);
  else identity(hub, who, hub.now());
  const { n, expires } = revision(hub), { as } = who;
  return () => !hub.closing && !hub.live.pendingWipes && who.as === as && hub.now() < expires && (!who.page || hub.tables.local_page?.get(who.page)?.until > hub.now()) && revision(hub).n === n;
}

/** Like a ticket, for an answer that was only read. Sessions come, go and change all the time, so it stays good as long as nothing was taken away from WHO since BEFORE. */
export function reading(hub, who, before = access(hub, who)) {
  const isSame = ticket(hub, who), erased = hub.live.erasure;
  return () => {
    if (hub.closing || hub.live.pendingWipes || hub.live.erasure !== erased) return false;
    try { return isSame() || holds(before, access(hub, who)); }
    catch (error) { if ([403, 404].includes(error.status)) return false; throw error; } // 404: the member whose view was previewed is gone
  };
}
