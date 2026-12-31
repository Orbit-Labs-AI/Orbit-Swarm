import { levels } from "../../core/rights.mjs";
import { below, boundaryOf, chain } from "../zone.mjs";

const ceilings = { lead: 4, coord: 4, plan: 3, design: 3, build: 3, fix: 3, verify: 3, docs: 3, research: 3, reader: 1 };
export const BUILTIN_ROLES = Object.keys(ceilings);
export const addr = p => p.zone + "/" + p.role;
export const sameMain = (s, p) => (s.zone ?? "") === p.zone && s.role === p.role;

export function baseRole(hub, role, lookup) {
  const seen = new Set();
  while (!Object.hasOwn(ceilings, role)) {
    if (!role || seen.size === 5 || seen.has(role)) return null;
    seen.add(role);
    if (!lookup) {
      try {
        const type = hub.modules.type.get(hub, "role", role);
        return Object.hasOwn(ceilings, type.program?.id) ? type.program.id : null;
      } catch (error) {
        if (error.code === "missing") return null;
        throw error;
      }
    }
    role = lookup(role)?.base?.replace(/^:/, "");
  }
  return role;
}

export function chiefRoleOf(hub, role, lookup) {
  const base = baseRole(hub, role, lookup);
  return base === "lead" || base === "coord" ? base : null;
}

export const roleLevel = (hub, role, lookup) => ceilings[baseRole(hub, role, lookup)] ?? 0;
export const roleRight = (hub, role, lookup) => levels[roleLevel(hub, role, lookup)];

export function activeRootPlan(hub, session) {
  if (!session || session.ended != null || session.zone || session.boundary || !session.task) return null;
  const req = hub.tables.task?.get(session.task);
  if (!req || req.kind !== "request" || req.zone || req.era || ["done", "dropped"].includes(req.state)) return null;
  if (req.owner && req.owner !== session.name) return null;
  if (!req.owner && req.state !== "ready" && req.spec?.planner !== session.name) return null;
  const orderer = req.spec?.orderer ?? req.person ?? "user";
  const who = session.person || "user";
  if (orderer !== who) return null;
  if (who !== "user" && hub.tables.person?.get(who)?.state !== "open") return null;
  return req;
}

function reach(rows, tree, rank, now, boundary, { isPlan = role => role === "plan", rootPlanTask = null } = {}) {
  const posts = new Map();
  let highestRole = 0, hasRootLead = false, hasRootPlan = false, nextExpiry = null;
  for (const p of rows) {
    if (p.state !== "held" || p.until != null && p.until <= now) continue;
    const isRootPlan = !p.zone && p.chiefRole !== "lead" && p.role !== "lead" && isPlan(p.role);
    if (isRootPlan && !rootPlanTask) continue;
    const inside = boundaryOf(tree, p.zone);
    if (boundary === undefined) boundary = inside;
    if (boundary !== inside) return { invalid: true, boundary: null, posts: new Map(), highestRole: 0, hasRootLead: false, hasRootPlan: false, rootPlanTask: null, nextExpiry };
    const level = rank(p.role);
    highestRole = Math.max(highestRole, level);
    if (p.zone) posts.set(p.zone, Math.max(level, posts.get(p.zone) ?? 0));
    else if (p.chiefRole === "lead" || p.role === "lead") hasRootLead = true;
    else if (isRootPlan) hasRootPlan = true;
    if (p.until != null) nextExpiry = Math.min(nextExpiry ?? Infinity, p.until);
  }
  return { boundary: boundary ?? null, posts, highestRole, hasRootLead, hasRootPlan, rootPlanTask: hasRootPlan ? rootPlanTask : null, nextExpiry };
}

function levelAt(held, zone, tree) {
  if (held.invalid || held.boundary !== boundaryOf(tree, zone)) return 0;
  if (held.hasRootPlan && !held.hasRootLead) {
    const row = typeof tree?.get === "function" ? tree.get(zone) : tree?.tables?.zone?.get(zone);
    if (!zone || !row || row.state && row.state !== "open") return 0;
    let level = 3;
    for (const id of chain(zone).reverse()) {
      level = Math.max(level, held.posts.get(id) ?? 0);
      if (id === held.boundary) break;
    }
    return level;
  }
  let level = held.hasRootLead ? 4 : 0;
  for (const id of chain(zone).reverse()) {
    level = Math.max(level, held.posts.get(id) ?? 0);
    if (id === held.boundary) break;
  }
  return level || Math.min(2, held.highestRole);
}

export function rightFromPosts(rows, zone, { tree = new Map(), roleLevel = role => ceilings[role] ?? 0, now = 0, boundary } = {}) {
  return levelAt(reach(rows, tree, roleLevel, now, boundary), zone, tree);
}

export function postReach(hub, who, { now = hub.now(), tree = hub, allowEnded = false } = {}) {
  const name = who.name ?? who, session = hub.tables.session.get(name);
  const rows = !session || (!allowEnded && session.ended != null) ? [] :
    hub.store.all("SELECT zone,role,state,chiefRole,until FROM post WHERE session=? AND state='held'", name);
  const req = session ? activeRootPlan(hub, session) : null;
  return reach(rows, tree, role => roleLevel(hub, role), now, session?.boundary || undefined, {
    isPlan: role => baseRole(hub, role) === "plan",
    rootPlanTask: req?.id ?? null
  });
}

export function postRight(hub, who, zone, options = {}) {
  const held = postReach(hub, who, options), level = levelAt(held, zone, options.tree ?? hub);
  return { level, right: levels[level], boundary: held.boundary };
}

export function leavingRight(hub, who, task, { now = hub.now(), tree = hub } = {}) {
  const name = who.name ?? who, s = hub.tables.session.get(name);
  if (!s || s.ended != null || !task?.zone || !(task.state === "doing" && task.owner === name ||
      task.state === "verify" && task.verifier === name)) return 0;
  if ((s.boundary || boundaryOf(tree, s.zone)) !== boundaryOf(tree, task.zone)) return 0;
  const rows = hub.store.all(`SELECT role FROM post WHERE session=? AND zone=? AND state='leaving'
    AND (until IS NULL OR until>?)`, name, task.zone, now);
  return Math.max(0, ...rows.map(p => roleLevel(hub, p.role)));
}

export function lineage(hub, name) {
  const clean = name?.replace(/^@/, ""), direct = clean && hub.tables.session.get(clean);
  const root = direct?.root ?? clean;
  const rows = root ? hub.store.all(`SELECT s.name,s.before,s.after,s.ended,s.state,s.noted FROM session s
    WHERE s.root=? OR (s.name=? AND s.root IS NULL) ORDER BY since,name`, root, root) : [];
  const tips = rows.filter(s => {
    if (s.after != null || s.ended != null || ["closed","staged","frozen"].includes(s.state)) return false;
    if (s.before && s.state === "starting" && hub.tables.session.get(s.before)?.after !== s.name) return false;
    const noted = typeof s.noted === "string" ? JSON.parse(s.noted) : s.noted;
    if (s.state === "waiting" && noted?.target) return false;
    return !hub.store.value("SELECT 1 FROM handover WHERE predecessor=? AND state='reserved'", s.name)
      && !hub.store.value("SELECT 1 FROM handover WHERE target_session=? AND state='reserved'", s.name);
  });
  return { root: root || null, current: tips.length === 1 ? tips[0].name : null,
    sessions: rows.map(r => r.name), conflict: tips.length > 1 };
}

export function posts(hub, who, { lineage: whole = false, ended = false, now = hub.now() } = {}) {
  const name = who?.name ?? who;
  if (!name) return [];
  return postsFor(hub, whole ? lineage(hub, name).sessions : [name], ended, now);
}

function postsFor(hub, names, ended, now) {
  if (!names.length) return [];
  const live = "AND p.state IN ('held','leaving') AND (p.until IS NULL OR p.until>?)";
  return hub.store.all(`SELECT p.*,coalesce(s.zone,'')=p.zone AND s.role=p.role AS main FROM post p
    JOIN session s ON s.name=p.session WHERE p.session IN (${names.map(() => "?")})
    ${ended ? "" : live} ORDER BY main DESC,p.since,p.zone,p.role`, ...names, ...ended ? [] : [now])
    .map(row => ({ ...hub.tables.post.read(row), main: !!row.main }));
}

export function sessionPosts(hub, sessions) {
  const rows = postsFor(hub, sessions.map(s => s.name), false, hub.now());
  return Map.groupBy(rows.map(({ session, zone, role, state, since, until, main }) =>
    ({ session, zone, role, state, since, until: until ?? undefined, main })), p => p.session);
}

export function members(hub, zone, { role, below: subtree, now = hub.now() } = {}) {
  const range = zone === "*" ? { sql: "p.zone!=''", values: [] } :
    subtree ? below("p.zone", zone) : { sql: "p.zone=?", values: [zone] };
  return hub.store.all(`SELECT DISTINCT p.session FROM post p JOIN session s ON s.name=p.session
    WHERE p.state='held' AND (p.until IS NULL OR p.until>?) AND s.ended IS NULL AND s.after IS NULL
    AND ${range.sql} ${role ? "AND p.role=?" : ""} ORDER BY p.session`,
    now, ...range.values, ...role ? [role] : []).map(p => p.session);
}

function keys(hub, name) {
  const rows = hub.store.all(`SELECT zone,role,state FROM post WHERE session=? AND state!='asked'`, name);
  const active = rows.filter(r => r.state !== "ended");
  return new Set((active.length ? active : rows).map(addr));
}

export function predecessors(hub, name) {
  if (!name) return [];
  let s = hub.tables.session.get(name.replace(/^@/, ""));
  if (!s?.before) return [];
  let shared = keys(hub, s.name);
  const result = [], boundary = s.boundary || boundaryOf(hub, s.zone);
  while (s.before && shared.size && result.length < 64) {
    const prior = hub.tables.session.get(s.before);
    if (!prior || prior.after !== s.name || prior.person !== s.person || prior.name === name || result.includes(prior.name)
      || prior.root && s.root && prior.root !== s.root || (prior.boundary || boundaryOf(hub, prior.zone)) !== boundary) break;
    shared = shared.intersection(keys(hub, prior.name));
    if (shared.size) result.push(prior.name);
    s = prior;
  }
  return result;
}
