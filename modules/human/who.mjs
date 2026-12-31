/** Leadership climbing, recipient eligibility, visibility checks and asking quotas. */
import { chiefOf, leadOf } from "../../core/address.mjs";
import { access, allows } from "../../core/rights.mjs";
import { chain } from "../zone.mjs";

const DAY = 86_400_000;
const WEEK = 7 * DAY;

function isSessionLive(s) {
  return Boolean(s && s.ended == null && !s.after && s.state !== "closed" && s.state !== "held");
}

function isZoneIsolated(hub, zone) {
  if (!zone) return false;
  for (const id of chain(zone)) {
    if (hub.tables.zone.get(id)?.isolated) return true;
  }
  return false;
}

/**
 * Find the next live, unhalted leader above askerName in zone.
 * Walks up zone ancestry (child -> parent -> swarm lead), skipping askerName, held/closed/halted leaders, and skip set.
 */
export function leaderAbove(hub, askerName, zone, { skip = new Set(), isHalted } = {}) {
  const seen = new Set([askerName, ...skip]);
  const check = session => {
    if (!session || seen.has(session.name) || !isSessionLive(session)) return null;
    if (isHalted?.(hub, "agent/" + session.name)?.length) return null;
    seen.add(session.name);
    return session;
  };

  if (zone) {
    const ancestors = chain(zone).reverse();
    for (const z of ancestors) {
      let candidate = null;
      if (hub.modules.post?.standIn) {
        const stand = hub.modules.post.standIn(hub, z);
        if (stand?.name) candidate = hub.tables.session.get(stand.name);
      }
      if (!candidate) {
        const chiefName = hub.tables.zone.get(z)?.chief;
        if (chiefName) candidate = hub.tables.session.get(chiefName);
      }
      const ok = check(candidate);
      if (ok) return { name: ok.name, role: ok.role, zone: z };
      // Isolated zone boundary: never climb across isolation to a lead outside it.
      if (hub.tables.zone.get(z)?.isolated) return null;
    }
  }

  const top = check(leadOf(hub));
  return top ? { name: top.name, role: top.role, zone: null } : null;
}

/** Check whether personName can currently see zone and hold requiredRight. */
export function canPersonAct(hub, personName, { zone, right = "work" } = {}) {
  if (!personName) return false;
  const clean = String(personName).replace(/^@/, "");
  if (clean === "user") return hub.owner;
  const person = hub.tables.person.get(clean);
  if (person?.state !== "open" || (person.until != null && person.until <= hub.now())) return false;
  const scope = access(hub, { name: clean, person: clean });
  if (zone) return allows(scope, right, zone);
  if (allows(scope, right, "*")) return true;
  return right !== "admin" && [...scope.reach.keys()].some(z => allows(scope, right, z));
}

/**
 * Resolve and filter recipients for a notice (S/human.md §4.1 step 6).
 * Owner-only notices (to: ["own"]) never fall back or delegate to someone else.
 */
export function eligibleRecipients(hub, type, {
  to, zone, orderer, owner, requiredRight = "work", deputyLookup
} = {}) {
  const ruleTo = type.rules?.to ?? ["order"];
  const ownerOnly = ruleTo.length === 1 && ruleTo[0] === "own";
  const raw = Array.isArray(to) && to.length ? to : ruleTo;
  const resolved = [];

  for (const entry of raw) {
    if (entry === "own") {
      if (owner) resolved.push(owner);
      else if (hub.owner) resolved.push("user");
    } else if (entry === "order") {
      if (orderer) resolved.push(orderer);
      else if (hub.owner) resolved.push("user");
    } else if (typeof entry === "string" && entry.trim()) {
      resolved.push(entry.trim().replace(/^@/, ""));
    }
  }

  const unique = [...new Set(resolved)];
  const recipients = [];
  const delegatedFrom = new Map();

  for (const name of unique) {
    if (!canPersonAct(hub, name, { zone, right: requiredRight })) continue;
    // Check away deputy only when NOT owner-only, NOT admin-only, and NOT a private access reply.
    const adminOnly = requiredRight === "admin";
    const privateReply = type.id === "access-reply" || type.rootType === "access-reply";
    if (!ownerOnly && !adminOnly && !privateReply && deputyLookup) {
      const deputy = deputyLookup(hub, name, type.form, { zone, ownerOnly, adminOnly, requiredRight });
      if (deputy && deputy !== name && canPersonAct(hub, deputy, { zone, right: requiredRight })) {
        if (!recipients.includes(deputy)) recipients.push(deputy);
        delegatedFrom.set(deputy, name);
        continue;
      }
    }
    if (!recipients.includes(name)) recipients.push(name);
  }

  return {
    recipients,
    delegatedFrom,
    ownerOnly,
    pendingReason: recipients.length ? null : "no eligible recipient"
  };
}

/** Visibility rule (S/human.md §3.6): apply zone isolation first; hidden notices sound nonexistent. */
export function canSeeNotice(hub, notice, viewOrCaller) {
  if (!notice) return false;
  if (!viewOrCaller) return Boolean(hub.owner);

  // Public unauthenticated view sees no notices.
  if (viewOrCaller.person === "guest" || viewOrCaller.as === "guest" ||
      viewOrCaller.owner === false && !viewOrCaller.name && !viewOrCaller.person) return false;

  // Private access-request answers are visible strictly to the requester (never owner, other admins, agents, guests, or --as previews).
  if (notice.type === "access-reply") {
    if (viewOrCaller.role === "hub") return true;
    if (viewOrCaller.as != null && viewOrCaller.person !== viewOrCaller.as) return false;
    const isAgent = Boolean(viewOrCaller.name && viewOrCaller.person && viewOrCaller.name !== viewOrCaller.person);
    const actorName = isAgent ? null : (viewOrCaller.person ?? viewOrCaller.name ?? (viewOrCaller.owner ? "user" : null));
    if (!actorName) return false;
    return Array.isArray(notice.to) && notice.to.includes(actorName);
  }

  if (viewOrCaller.owner === true || viewOrCaller.role === "user" || viewOrCaller.role === "hub") return true;

  const actorName = viewOrCaller.person ?? viewOrCaller.name;
  if (!actorName) return false;

  // Apply zone isolation first.
  if (notice.zone && isZoneIsolated(hub, notice.zone)) {
    if (viewOrCaller.zone && viewOrCaller.zone !== notice.zone && !viewOrCaller.zone.startsWith(notice.zone + ".")) {
      if (!canPersonAct(hub, actorName, { zone: notice.zone, right: "see" })) return false;
    }
  }

  const to = Array.isArray(notice.to) ? notice.to : [];
  if (to.includes(actorName) || notice.by === actorName || notice.lies === actorName || notice.person === actorName) {
    return true;
  }

  // Whoever leads its zone sees it.
  if (notice.zone) {
    const chief = chiefOf(hub, notice.zone);
    if (chief?.name === actorName) return true;
  }

  // For decide and review forms, everybody who can see the zone sees it.
  if (["decide", "review"].includes(notice.form)) {
    if (!notice.zone) return allows(access(hub, viewOrCaller), "see", "*");
    return canPersonAct(hub, actorName, { zone: notice.zone, right: "see" });
  }
  return false;
}

/** Check S/human.md §4.1 step 5 (asksOpen, asksDaily) and S134 (2 notmine in 7 days -> manual climb). */
export function checkAskQuota(hub, { zone, asker, now = hub.now() }) {
  const asksOpen = hub.setting("asksOpen");
  const asksDaily = hub.setting("asksDaily");

  const openCount = hub.store.value(
    `SELECT count(*) FROM notice WHERE type = 'question' AND state = 'open' AND era IS NULL AND (zone IS ?)`,
    zone ?? null
  ) ?? 0;
  if (openCount >= asksOpen) return { autoClimb: false, reason: "asksOpen", openCount };

  const dailyCount = hub.store.value(
    `SELECT count(*) FROM notice WHERE type = 'question' AND by = ? AND era IS NULL AND at >= ?
     AND (state = 'open' OR (state = 'settled' AND how != 'below'))`,
    asker, now - DAY
  ) ?? 0;
  if (dailyCount >= asksDaily) return { autoClimb: false, reason: "asksDaily", dailyCount };

  // S134: two "not for me" in seven days from one zone -> for a week its questions climb only by leader's hand.
  if (zone) {
    const notmineCount = hub.store.value(
      `SELECT count(*) FROM notice WHERE zone = ? AND mark = 'notmine' AND changed >= ?`,
      zone, now - WEEK
    ) ?? 0;
    if (notmineCount >= 2) return { autoClimb: false, reason: "notmine-throttle", notmineCount };
  }

  return { autoClimb: true, reason: null };
}
