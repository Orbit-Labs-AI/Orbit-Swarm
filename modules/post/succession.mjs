import { local } from "../../core/rights.mjs";
import { boundaryOf, fail } from "../zone.mjs";
import { activeRootPlan, baseRole, chiefRoleOf, posts } from "./roles.mjs";
import { boundTasks, end, writePost } from "./tenure.mjs";

export function reserveSuccession(hub, { key, predecessor, targetHome, targetZone, targetRole,
  targetSession, ttlMs = 300_000, caller = local }) {
  if (!key || !predecessor || !targetHome || !targetZone || !targetRole)
    throw fail("usage", "reserveSuccession requires key, predecessor, targetHome, targetZone, targetRole");
  const { handover, session } = hub.tables;
  const same = handover.get(key);
  if (same) {
    if (same.predecessor !== predecessor || same.target_home !== targetHome || same.target_zone !== targetZone ||
        same.target_role !== targetRole || targetSession && same.target_session !== targetSession)
      throw fail("clash", `key ${key} was already used with different succession arguments`);
    if (same.state === "reserved" && same.expires <= hub.now()) expireSuccession(hub, { key });
    return handover.get(key);
  }
  const s = session.get(predecessor);
  if (!s || s.ended != null || s.after) throw fail("state", `predecessor ${predecessor} is not active`);
  const prior = handover.first("WHERE predecessor=? AND state IN ('reserved','confirmed')", predecessor);
  if (prior && expireSuccession(hub, { key: prior.req_key }).state !== "expired")
    throw fail("clash", `predecessor ${predecessor} is already reserved by key ${prior.req_key}`);
  const held = posts(hub, predecessor);
  const tasks = [...new Set(held.map(p => p.zone))].flatMap(zone => boundTasks(hub, predecessor, zone));
  const payload = { root: s.root ?? s.name, person: s.person, boundary: s.boundary || boundaryOf(hub, s.zone),
    posts: held.map(({ zone, role, state, until }) => ({ zone, role, state, until })), tasks, by: caller.name };
  return hub.tx(() => {
    handover.add({ req_key: key, predecessor, target_home: targetHome, target_zone: targetZone,
      target_role: targetRole, target_session: targetSession, state: "reserved", payload, expires: hub.now() + ttlMs });
    session.set(predecessor, { state: "waiting" });
    return handover.get(key);
  });
}

export function expireSuccession(hub, { predecessor, key }) {
  const { handover, session } = hub.tables;
  const row = key ? handover.get(key) : handover.first("WHERE predecessor=? AND state='reserved'", predecessor);
  if (!row || predecessor && row.predecessor !== predecessor) return { state: "missing" };
  if (row.state !== "reserved") return { state: row.state, targetSession: row.target_session };
  if (hub.now() < row.expires) return { state: "reserved", expires: row.expires };
  return hub.tx(() => {
    handover.set(row.req_key, { state: "expired", decided: hub.now() });
    const s = session.get(row.predecessor);
    if (s && s.ended == null && (!s.person || s.person === "user" || hub.tables.person.get(s.person)?.state === "open"))
      session.set(s.name, { state: "idle" });
    return { state: "expired" };
  });
}

export function readySuccession(hub, { key, predecessor, targetSession }) {
  const { handover, session } = hub.tables, row = handover.get(key);
  if (!row || row.predecessor !== predecessor) throw fail("missing", `no reservation ${key} for ${predecessor}`);
  if (!targetSession || row.target_session && row.target_session !== targetSession)
    throw fail("clash", `reservation ${key} already names ${row.target_session}`);
  const { payload } = row;
  if (row.state === "confirmed") return { state: row.state, targetSession, root: payload.authorizedRoot, replay: true };
  if (expireSuccession(hub, { key }).state === "expired") throw fail("state", `reservation ${key} expired before target was ready`);
  const prior = session.get(predecessor);
  if (!prior || prior.ended != null || prior.after) throw fail("state", `predecessor ${predecessor} is not active`);
  const crossIso = payload.boundary !== boundaryOf(hub, row.target_zone);
  const root = crossIso ? targetSession : payload.root, now = hub.now();
  return hub.tx(() => {
    handover.set(key, { state: "confirmed", target_session: targetSession, decided: now, payload: { ...payload, authorizedRoot: root, crossIso } });
    end(hub, predecessor, { why: "cross-home succession" });
    if (session.get(predecessor).ended == null) {
      session.set(predecessor, { state: "closed", ended: now, after: crossIso ? null : targetSession, why: "cross-home succession" });
      hub.emit("session.closed", { ref: "session/" + predecessor, zone: prior.zone, by: "hub",
        data: { who: predecessor, why: "cross-home succession" } });
      if (!crossIso) hub.emit("session.succeeded", { ref: "session/" + predecessor, zone: prior.zone, by: "hub",
        data: { who: predecessor, other: targetSession } });
    }
    return { state: "confirmed", targetSession, root, crossIso, replay: false };
  });
}

export function opened(hub, { ref }) {
  const { session, post } = hub.tables, s = session.get(ref.slice(8));
  if (!s || s.ended != null || !s.role) return;
  const own = hub.mine(ref);
  const here = p => !hub.ledger || hub.ledger.owns("post", p);
  if (post.all("WHERE session=?", s.name).some(here)) return;
  const prior = s.before && session.get(s.before);
  if (prior && prior.person === s.person && (prior.boundary || boundaryOf(hub, prior.zone)) === (s.boundary || boundaryOf(hub, s.zone))) {
    const root = prior.root ?? prior.name;
    if (own && s.root !== root) session.set(s.name, { root });
    let moved = false;
    for (const p of post.all("WHERE session=? AND state!='ended'", prior.name)) {
      if (!here(p)) continue;
      const why = "handover from " + prior.name;
      writePost(hub, p, "ended", { why });
      if (p.state === "asked" || p.until != null && p.until <= hub.now()) continue;
      writePost(hub, { ...p, session: s.name }, p.state, { why, until: p.until });
      moved = true;
    }
    if (moved) return;
  }
  const chiefRole = chiefRoleOf(hub, s.role);
  const rootPlan = !chiefRole && !s.zone && !s.boundary && s.origin === "hub" && baseRole(hub, s.role) === "plan" && Boolean(activeRootPlan(hub, s));
  const zone = chiefRole === "lead" || rootPlan ? "" : s.zone;
  if (chiefRole === "lead" && (s.zone || s.boundary)) return;
  if (!zone && chiefRole !== "lead" && !rootPlan || !here({ zone })) return;
  if (chiefRole && post.first("WHERE zone=? AND chiefRole IN ('lead','coord') AND state='held'", zone)) return;
  hub.store.run(`INSERT INTO post(session,zone,role,state,since,chiefRole,"by") VALUES (?,?,?,'held',?,?,'hub')`,
    s.name, zone, s.role, s.since, chiefRole);
  if (chiefRole === "coord" && zone) {
    hub.tables.zone.set(zone, { chief: s.name, acting: null });
    hub.tables.zone_watch.drop(zone);
  }
  if (own && !s.root) session.set(s.name, { root: s.name });
}

export function resumed(hub, { ref, by = "hub" }) {
  const { session, post } = hub.tables, s = session.get(ref.slice(8));
  if (!s || s.ended != null || s.after || !s.role) return;
  const here = p => !hub.ledger || hub.ledger.owns("post", p);
  const chiefRole = chiefRoleOf(hub, s.role);
  const rootPlan = !chiefRole && !s.zone && !s.boundary && s.origin === "hub" && baseRole(hub, s.role) === "plan" && Boolean(activeRootPlan(hub, s));
  const zone = chiefRole === "lead" || rootPlan ? "" : s.zone;
  if (chiefRole === "lead" && (s.zone || s.boundary)) return;
  if (!zone && chiefRole !== "lead" && !rootPlan || !here({ zone })) return;
  if (zone) {
    const z = hub.tables.zone.get(zone);
    if (z && (z.state !== "open" || z.kind === "vault")) return;
  }
  const existing = post.first("WHERE session=? AND zone=? AND role=?", s.name, zone, s.role);
  if (existing?.state === "held" && (existing.until == null || existing.until > hub.now())) return;
  if (chiefRole && post.first("WHERE zone=? AND chiefRole IN ('lead','coord') AND state='held' AND session!=?", zone, s.name)) return;
  writePost(hub, { session: s.name, zone, role: s.role }, "held", { by, why: "resumed" });
}
