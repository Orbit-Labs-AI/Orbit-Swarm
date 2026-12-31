import { nextEpoch } from "../task/round.mjs";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { access, allows, local, may } from "../../core/rights.mjs";
import { below, boundaryOf, chain, fail } from "../zone.mjs";
import { addr, baseRole, chiefRoleOf, lineage, roleLevel, roleRight, sameMain } from "./roles.mjs";
import { display, expire, getPost, hands, hold, leaveOne, notifySession, parsePost, writePost } from "./tenure.mjs";

const minute = 60_000;
const person = who => who.person || "user";
const owns = (who, session) => who.name === person(session);

export function homeOfZone(hub, zone) {
  if (!zone) return hub.live.helm?.lead() ?? hub.ledger?.id ?? "here";
  return hub.live.helm?.homeOf("zone/" + zone) ?? hub.tables.zone.get(zone)?.home ?? hub.ledger?.id ?? "here";
}

function repo(hub, zone, name = "default") {
  for (const id of chain(zone).reverse()) {
    const entry = hub.tables.repo.get(id + "/" + name)
      ?? hub.tables.repo.get(id)
      ?? (name === "default" ? hub.tables.repo.first("WHERE zone=? ORDER BY name", id) : null);
    if (entry) return entry.store_id ?? entry.id;
    const project = hub.tables.zone.get(id)?.project?.repo;
    if (project) return project;
  }
  return null;
}

export function decideApprovals({ isRoot, callerIsSelf, callerIsOwnerPerson, callerIsZoneLead, foreign, isolated, isChief, joins, sameTopLevel }) {
  if (isRoot) {
    if (callerIsOwnerPerson && callerIsZoneLead && !foreign) return { ok: true, needs: [] };
    return { ok: false, code: callerIsSelf ? "person" : "right", why: "only an administrator person can assign /lead to their own agent" };
  }
  if (callerIsSelf) {
    if (isChief || isolated || joins === "ask" || (joins === "near" && !sameTopLevel)) {
      return { ok: true, needs: ["zone"] };
    }
    return { ok: true, needs: [] };
  }
  if (callerIsZoneLead) {
    if (!foreign) return { ok: true, needs: [] };
    return { ok: true, needs: ["person"] };
  }
  if (callerIsOwnerPerson && !foreign) {
    return { ok: true, needs: ["zone"] };
  }
  return { ok: false, code: "right", why: "only the zone lead can request a post for another agent" };
}

export function checkZoneCapacity(hub, zone, { seats = [], exclude = null, caller = null } = {}) {
  if (!zone) return;
  const scope = caller ? access(hub, caller) : null;
  for (const id of chain(zone)) {
    const cap = hub.tables.zone.get(id)?.most;
    if (cap == null) continue;
    if (seats.some(p => p.state !== "asked" && (p.zone === id || p.zone.startsWith(id + ".")))) continue;
    const part = below("zone", id);
    const excludePost = exclude ? " AND session != ?" : "";
    const excludeSess = exclude ? " AND name != ?" : "";
    const vals = exclude
      ? [hub.now(), ...part.values, exclude, ...part.values, exclude, cap]
      : [hub.now(), ...part.values, ...part.values, cap];
    const n = hub.store.value(`SELECT count(*) FROM (
      SELECT session AS who FROM post
        WHERE state IN ('held','leaving') AND (until IS NULL OR until>?) AND ${part.sql}${excludePost}
      UNION
      SELECT name AS who FROM session
        WHERE ended IS NULL AND after IS NULL AND state != 'closed' AND ${part.sql}${excludeSess}
      LIMIT ?
    )`, ...vals);
    if (n < cap) continue;
    const idPart = below("id", id);
    const hidden = scope && (!allows(scope, "see", id) ||
      hub.tables.zone.all(`WHERE ${idPart.sql}`, ...idPart.values).some(z => !allows(scope, "see", z.id)));
    if (scope ? (!scope.human || hidden) : false)
      throw fail("much", "No additional member can be admitted now.");
    throw fail("much", `${id} has ${n} of ${cap} agents (limit set on ${id}); raise it or wait`,
      { next: [`swarm zone set ${id} --most ${cap + 2}`] });
  }
}

function capacity(hub, post, seats, removing, pending, caller) {
  const { zone, session } = post;
  const keys = new Set(seats.map(addr));
  if (removing) keys.delete(addr(removing));
  keys.add(addr(post));
  const most = hub.setting("postsMost");
  if (keys.size > most) throw fail("much", `@${session} holds ${most} posts already; leave one first`,
    { next: [`swarm agent posts @${session}`] });
  if (pending || !zone) return;
  checkZoneCapacity(hub, zone, { seats, caller });
}

function cooldown(hub, p, now) {
  const names = lineage(hub, p.session).sessions, wait = hub.setting("askCooldown") * minute;
  const refused = hub.store.value(`SELECT max(refused) FROM post WHERE session IN (${names.map(() => "?")})
    AND zone=? AND role=? AND refused IS NOT NULL`, ...names, p.zone, p.role);
  if (refused == null || now >= refused + wait) return;
  const ago = Math.max(1, Math.round((now - refused) / minute)), left = Math.ceil((refused + wait - now) / minute);
  throw fail("again", `your request for ${addr(p)} was declined ${ago}m ago; wait ${left}m or ask @${p.zone}`,
    { next: [`swarm ask "@${p.zone} …"`] });
}

function transfer(hub, p, old, ref) {
  const task = hub.modules.task.resolve(hub, ref);
  if (task.era != null) throw fail("state", `T${task.number} belongs to a closed chapter`);
  if (task.state !== "doing" || task.owner !== p.session || task.zone !== old.zone)
    throw fail("state", `T${task.number} must be doing in ${old.zone} and owned solely by @${p.session}`);
  if (task.kind === "module" || task.pack || task.parent && hub.tables.task.get(task.parent)?.kind === "module")
    throw fail("state", `T${task.number} is part of a module or pack and cannot move with --with`);
  if (boundaryOf(hub, p.zone) || boundaryOf(hub, old.zone))
    throw fail("clash", "cannot move tasks with --with into or out of an isolated zone");
  const repoName = task.spec?.git?.repo ?? task.spec?.repo ?? "default";
  if (repo(hub, p.zone, repoName) !== repo(hub, old.zone, repoName))
    throw fail("state", "both zones must use the same repository (or neither) to move a task with --with");
  if (roleLevel(hub, p.role) < 3 || baseRole(hub, p.role) === "verify")
    throw fail("right", `target role ${p.role} cannot own doing work moved with --with`);
  return task;
}

function approval(hub, row, args, caller) {
  const req = row?.request;
  if (row?.state !== "asked" || !req) throw fail("missing", `there is no pending request ${args.approve} for ${args.post}`);
  if (req.id !== args.approve || args.ends != null || args.why != null)
    throw fail("state", `request ${args.approve} does not match the pending request for ${args.post}`);
  if (req.expires <= hub.now()) throw fail("state", `request ${req.id} expired`);
  if (caller.name === req.by) throw fail("right", "the requester cannot approve their own request");
  const authorized = row.asks === "zone" ? may(hub, caller, "lead", row.zone) : caller.name === req.person;
  if (!authorized) throw fail("right", `you are not an authorized approver for request ${req.id}`);
  return req;
}

function requested(hub, p, req, current, why, zone) {
  if (current) {
    const { id, expires, ...existing } = current.request;
    if (!isDeepStrictEqual(existing, req) || current.why !== why)
      throw fail("clash", `a pending request ${id} already exists for ${addr(p)}`);
    return { ...p, state: "asked", asks: current.asks, requestId: id, say: `request ${id} is already pending`,
      next: [`swarm agent posts @${p.session}`] };
  }
  cooldown(hub, p, hub.now());
  const asks = req.needs[0], id = "r-" + randomUUID();
  const expires = Math.min(hub.now() + hub.setting("askExpiry") * 60 * minute, req.ends ?? Infinity);
  writePost(hub, p, "asked", { by: req.by, why, asks, request: { ...req, id, expires }, until: req.ends });
  const to = asks === "person" ? req.person : zone.chief ?? p.zone;
  hub.modules.message.tell(hub, to, `Approve ${p.session} for ${addr(p)}: swarm agent join @${p.session} ${addr(p)} --approve ${id} (or decline: swarm agent leave @${p.session} ${addr(p)} --decline ${id} "why")`, { zone: p.zone });
  return { ...p, state: "asked", asks, requestId: id,
    say: `${p.session} asked for ${addr(p)}; waiting on ${asks} approval (${id})`, next: [`swarm agent posts @${p.session}`] };
}

export function joinOrMove(hub, action, args, caller) {
  const at = hub.now(), s = hub.tables.session.get(args.agent);
  if (!s || s.ended != null || s.after) throw fail("missing", `there is no live session ${args.agent}`);
  const p = { session: s.name, ...parsePost(args.post) }, { zone, role } = p;
  const base = baseRole(hub, role), z = zone && hub.tables.zone.get(zone);
  if (!base) throw fail("unknown", `there is no role ${role}: coord, plan, design, build, fix, verify, docs, research, reader`,
    { next: ["swarm type list --board role"] });
  if (!zone && base !== "lead") throw fail("usage", "only /lead may be held at the root");
  if (zone && base === "lead") throw fail("usage", "lead may only be held at the root (/lead)");
  if (zone && (z?.state !== "open" || z.kind === "vault")) throw fail("state", `${zone} is not an open zone`);
  const row = getPost(hub, p);
  const request = args.approve && approval(hub, row, args, caller);
  if (row?.state === "asked" && row.wake <= at) expire(hub, row);
  const seats = hub.tables.post.all("WHERE session=? AND state!='ended' AND (wake IS NULL OR wake>?)", s.name, at);
  const current = seats.find(seat => addr(seat) === args.post);
  const by = request?.by ?? caller.name, byPerson = request?.byPerson ?? person(caller);
  const actor = !request ? caller : by === "user" ? local :
    { name: by, person: byPerson, end: request.end, trust: byPerson === "user" ? "own" : "member" };
  const scope = access(hub, actor), self = by === s.name;
  const grant = roleRight(hub, role), owner = person(s);
  if (owner !== "user" && !may(hub, { name: owner, person: owner }, grant, zone || "*"))
    throw fail("right", `@${s.name}'s person lacks ${grant} on ${zone || "*"}`);
  if (!allows(scope, "say", zone || "*")) throw fail("right", "requesting a post needs permission to speak there");
  const canLead = allows(scope, zone ? "lead" : "admin", zone || "*");
  const primary = seats.find(p => p.state === "held" && sameMain(s, p));
  if (request?.action === "join" && request.from && (!primary || addr(primary) !== request.from || primary.since !== request.fromSince))
    throw fail("state", `source post ${request.from} changed while approval was pending`);
  let old;
  if ((request?.action ?? action) === "move") {
    const from = request?.from ?? args.from;
    const held = seats.filter(p => p.state === "held");
    old = from ? held.find(p => addr(p) === from) : held.find(p => sameMain(s, p)) ?? held[0];
    if (request && old?.since !== request.fromSince) throw fail("state", `source post ${from} changed while approval was pending`);
    if (!old) throw fail("state", "name a held post with --from zone/role", { next: [`swarm agent posts @${s.name}`] });
    if (!self && (!canLead || !allows(scope, "lead", old.zone || "*")))
      throw fail("right", `only a lead of both ${old.zone} and ${zone} can move another agent`);
  }
  if (current?.state === "held" && (!old || addr(old) === addr(p)))
    return { ...p, state: "held", say: `${s.name} already holds ${addr(p)}`, next: [] };
  const now = request?.now ?? !!args.now, ref = request?.with ?? args.with ?? null;
  if (now && ref) throw fail("usage", "cannot combine --with and --now");
  const task = ref && transfer(hub, p, old, ref);
  if (request && (owner !== request.person || !isDeepStrictEqual(task?.epoch ?? null, request.epoch)))
    throw fail("state", "the assignment changed while approval was pending");
  const home = homeOfZone(hub, zone);
  if (hub.live.helm && seats.some(seat => homeOfZone(hub, seat.zone) !== home))
    throw fail("place", `${zone} lives on ${home}: start an heir there`,
      { next: [`swarm agent start "Continue the handover" --zone ${zone} --role ${role} --after @${s.name}`] });
  const boundary = boundaryOf(hub, zone), original = s.boundary || boundaryOf(hub, s.zone);
  if (boundary !== original || seats.some(seat => boundaryOf(hub, seat.zone) !== boundary))
    throw fail("clash", `@${s.name} cannot cross an isolated zone boundary; start a fresh conversation`);
  const until = request?.ends ?? args.ends ?? null;
  if (until != null && until <= at) throw fail("usage", "--ends must be a future time or positive span");
  const decision = decideApprovals({ isRoot: !zone, callerIsSelf: self, callerIsOwnerPerson: owns(actor, s),
    callerIsZoneLead: canLead, foreign: byPerson !== owner, isolated: !!boundary, isChief: !!chiefRoleOf(hub, role),
    joins: z?.joins, sameTopLevel: seats.some(t => t.state === "held" && t.zone.split(".")[0] === zone.split(".")[0]) });
  if (!decision.ok) throw fail(decision.code, decision.why);
  const pending = !request && decision.needs.length;
  const removing = !pending && old && (now || !hands(hub, old).some(t => t.id !== task?.id)) ? old : null;
  capacity(hub, p, seats, removing, pending, caller);
  const why = request ? row.why : args.why ?? null;
  const source = old ?? primary;
  if (pending) return requested(hub, p, { action, by, byPerson, end: caller.end ?? null, person: owner, from: source ? addr(source) : null,
    fromSince: source?.since ?? null, now, with: ref, epoch: task?.epoch ?? null, ends: until, needs: decision.needs },
    current?.state === "asked" ? current : null, why, z);
  if (current?.state === "asked" && !request) throw fail("clash", "approve the exact pending request first");
  if (task) {
    const epoch = nextEpoch(hub, { ...task, zone });
    hub.modules.task.move(hub, task.id, "doing", caller.name, { zone, epoch, given: { ...task.given, work: epoch } });
  }
  if (old) {
    leaveOne(hub, old, { now, by: caller.name, why });
    hub.count("post.moved", 1, { zone: zone ?? undefined });
  }
  hold(hub, p, { by: caller.name, why, until, from: old && addr(old) });
  if (old || !s.zone || !zone) display(hub, s.name, addr(p));
  return { ...p, state: "held", say: `${s.name} holds ${addr(p)}`, next: [] };
}

export function leavePost(hub, args, caller) {
  const p = { session: args.agent, ...parsePost(args.post) }, row = getPost(hub, p);
  const owner = person(hub.tables.session.get(p.session)), by = caller.name;
  if (by !== p.session && by !== owner && !may(hub, caller, "lead", p.zone || "*"))
    throw fail("right", "only the agent, its person, or an authorized zone lead can leave or decline this post");
  if (args.decline && row?.request?.id !== args.decline) throw fail("state", "that request no longer matches the post");
  if (!row || row.state === "ended") return { ...p, state: "ended", say: `${p.session} is not in ${addr(p)}`, next: [] };
  const pending = row.state === "asked", decline = pending && by !== row.request.by;
  if (pending && !args.decline) throw fail("usage", "name the pending request with --decline");
  const result = leaveOne(hub, row, { now: args.now, by, why: args.why, decline });
  if (decline) notifySession(hub, row.request.by,
    `Request ${args.decline} for ${addr(p)} was declined${args.why ? ": " + args.why : ""}.`, p.zone);
  const say = pending ? `${decline ? "declined" : "withdrew"} request for ${addr(p)}`
    : result.state === "leaving" ? `${p.session} is draining ${addr(p)} (${result.hands} task in hand)` : `${p.session} left ${addr(p)}`;
  return { ...p, ...result, say, next: [] };
}
