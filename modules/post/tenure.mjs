import { canReceive } from "../../core/address.mjs";
import { boundaryOf } from "../zone/tree.mjs";
import { localZone, fail } from "../zone.mjs";
import { addr, baseRole, chiefRoleOf, posts, roleLevel } from "./roles.mjs";

export function parsePost(raw) {
  if (typeof raw !== "string" || !/^[a-z0-9.-]*\/[^/*@\s]+$/.test(raw))
    throw fail("usage", "give a post such as core.parser/verify or /lead");
  const [zone, role] = raw.split("/");
  return { zone, role };
}

export const getPost = (hub, { session, zone, role }) =>
  hub.tables.post.first("WHERE session=? AND zone=? AND role=?", session, zone, role);

export function boundTasks(hub, session, zone) {
  return zone ? hub.store.all(`SELECT id,number,state,zone FROM task WHERE zone=? AND era IS NULL
    AND state IN ('doing','verify') AND ((state='doing' AND owner=?) OR (state='verify' AND verifier=?))`,
    zone, session, session) : [];
}

export function hands(hub, p) {
  const work = boundTasks(hub, p.session, p.zone);
  if (!work.length) return [];
  const other = hub.store.all(`SELECT role FROM post WHERE session=? AND zone=? AND role!=?
    AND state='held' AND (until IS NULL OR until>?)`, p.session, p.zone, p.role, hub.now());
  return work.filter(t => !other.some(({ role }) => baseRole(hub, role) === "verify"
    ? t.state === "verify" : t.state === "doing" && roleLevel(hub, role) >= 3));
}

export function display(hub, name, preferred, isolated) {
  const s = hub.tables.session.get(name);
  if (!s || s.ended != null || hub.ledger && s.hub !== hub.ledger.id) return;
  const active = posts(hub, name);
  if (!active.length && isolated) return hub.modules.session.close(hub, name, "left last isolated post", "hub");
  const held = active.filter(p => p.state === "held"), pick = held.find(p => addr(p) === preferred) ?? held[0];
  const zone = pick?.zone || null, role = pick?.role ?? "reader";
  if (zone !== s.zone || role !== s.role) hub.tables.session.set(name, { zone, role });
}

export function writePost(hub, p, state, { by = "hub", why = null, asks, request, until = null, refused, from } = {}) {
  const { session, zone, role } = p, at = hub.now(), chief = chiefRoleOf(hub, role);
  const ended = state === "ended", wake = ended ? null : request?.expires ?? until;
  hub.store.run(`INSERT INTO post(session,zone,role,state,asks,request,since,chiefRole,until,ended,refused,"by",why,wake)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(session,zone,role) DO UPDATE SET state=excluded.state, asks=excluded.asks, request=excluded.request,
      since=CASE WHEN excluded.state IN ('held','asked') AND post.state!=excluded.state THEN excluded.since ELSE post.since END,
      chiefRole=excluded.chiefRole, until=excluded.until, ended=excluded.ended, refused=coalesce(excluded.refused,post.refused),
      "by"=excluded."by",why=excluded.why,wake=excluded.wake`,
    session, zone, role, state, asks ?? null, request ? JSON.stringify(request) : null, at, chief,
    until, ended ? at : null, refused ?? null, by, why, wake);
  if (chief === "coord") {
    if (state === "held") {
      hub.tables.zone.set(zone, { chief: session, acting: null });
      hub.tables.zone_watch.drop(zone);
    } else if (hub.tables.zone.get(zone)?.chief === session) hub.tables.zone.set(zone, { chief: null });
  }
  if (state !== "leaving") hub.count("post." + state, 1, { zone: zone ?? undefined });
  if (refused != null) hub.count("post.refused", 1, { zone: zone ?? undefined });
  const root = hub.tables.session.get(session)?.root ?? session;
  const data = state === "asked" ? { asks, requestId: request.id, until }
    : state === "leaving" ? { hands: boundTasks(hub, session, zone).length }
    : ended ? { root, by, refused: refused != null } : { root, by, until, ...(from && { from }) };
  hub.emit("post." + state, { ref: "session/" + session, zone: zone || undefined, by, data: { who: session, zone, role, ...data } });
}

export function hold(hub, p, info) {
  if (chiefRoleOf(hub, p.role)) {
    const other = hub.tables.post.first("WHERE zone=? AND chiefRole IN ('lead','coord') AND state='held'", p.zone);
    if (other && (other.session !== p.session || other.role !== p.role)) {
      writePost(hub, other, "ended", { by: info.by, why: info.why ?? "replaced by @" + p.session });
      display(hub, other.session);
    }
  }
  writePost(hub, p, "held", info);
}

export function notifySession(hub, to, text, zone) {
  if (!to || !hub.modules.message?.tell) return;
  const s = hub.tables.session.get(to);
  if (s && (s.ended != null || s.after)) return;
  if (!zone || canReceive(hub, to, zone)) {
    hub.modules.message.tell(hub, to, text, { zone: zone || undefined });
  } else if (!boundaryOf(hub, zone)) {
    hub.modules.message.tell(hub, to, text, {});
  }
}

export function leaveOne(hub, p, { now = false, by = "hub", why, decline = false } = {}) {
  if (p.state === "asked") {
    writePost(hub, p, "ended", { by, why, refused: decline ? hub.now() : null });
    return { state: "ended", refused: decline };
  }
  const work = hands(hub, p);
  if (now && work.length) {
    for (const t of work) {
      if (t.state === "doing") hub.modules.task.move(hub, t.id, "ready", by, { owner: null });
      else hub.modules.task.move(hub, t.id, t.state, by, { verifier: null });
    }
    const tasks = work.map(t => "T" + t.number).join(", ");
    notifySession(hub, p.session, `Please leave a short handover for ${tasks}.`, p.zone);
  }
  const state = !now && work.length ? "leaving" : "ended";
  writePost(hub, p, state, { by, why, until: state === "leaving" ? p.until : null });
  display(hub, p.session, null, boundaryOf(hub, p.zone));
  return { state, hands: work.length };
}

export function end(hub, session, { post, now = true, why = "ended" } = {}, by = "hub") {
  const name = session.name ?? session;
  const rows = hub.tables.post.all("WHERE session=? AND state!='ended'", name);
  return rows.filter(p => (!post || addr(p) === post) && (!p.zone || localZone(hub, p.zone)))
    .map(p => leaveOne(hub, p, { now, by, why }));
}

export function expire(hub, p) {
  hub.count("post.expired", 1, { zone: p.zone ?? undefined });
  if (p.state !== "asked") return leaveOne(hub, p, { now: true, why: "time is up" });
  writePost(hub, p, "ended", { why: "request expired" });
  notifySession(hub, p.request.by, `Request ${p.request.id} for ${addr(p)} expired.`, p.zone || undefined);
}

export function drain(hub, { zone }) {
  if (!zone || !localZone(hub, zone)) return;
  for (const p of hub.tables.post.all("WHERE zone=? AND state='leaving'", zone)) {
    if (hands(hub, p).length) continue;
    writePost(hub, p, "ended", { why: "bound work finished" });
    display(hub, p.session, null, boundaryOf(hub, zone));
  }
}
