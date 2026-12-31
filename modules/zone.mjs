/** Zones own tree membership, limits, rollups, vaults, isolation checks and idle release deadlines. */
import { below, boundaryOf, chain, goalOf, limits } from "./zone/tree.mjs";
import { sums, totalSQL } from "./zone/total.mjs";
import { taken } from "../core/address.mjs";
import { eventScope } from "../core/thin.mjs";
import { TASK_AT_MACHINE } from "./view.mjs";
import { leads } from "../core/hub.mjs";
import { problemOf } from "../core/answer.mjs";
import { check as guardCheck } from "../core/guard.mjs";
import { zoneCommands } from "./zone/commands.mjs";
import { CHIEF_SQL, clearLeaderlessNotice, escalateLeaderless, onChiefGone, pendingBacklog, reconcileChief, standIn } from "./zone/chief.mjs";
import { health, watchHealth } from "./zone/health.mjs";
import { applyShape, exportShape } from "./zone/shape.mjs";
import { ISOLATION_SQL, toggleIsolation } from "./zone/isolation.mjs";
import { expose } from "./type.mjs";

const ZONE_STATES = ["open", "closed"];
const publicZone = {
  kind: { parts: { open: "number", doing: "number", state: { one: ZONE_STATES } } },
  read(window, id) {
    const z = window.tables.zone.get(id);
    if (!z || z.held && !window.owner) return { ref: "zone/" + id };
    const open = window.tables.task?.count("zone = ? AND era IS NULL AND state NOT IN ('done','dropped')", z.id) ?? 0;
    const doing = window.tables.task?.count("zone = ? AND era IS NULL AND state = 'doing'", z.id) ?? 0;
    return { ref: "zone/" + z.id, values: { open, doing, state: z.state } };
  }
};

const NAME = /^[a-z][a-z0-9-]{1,30}$/;
const MINUTE = 60_000;
const RESERVED_SEGMENT = new Set([
  "all", "lead", "user", "me", "here", "new", "none", "on", "off", "true", "false",
  "program", "guest", "admin", "root", "system", "hub"
]);
const RESERVED_TOP = new Set([
  ...RESERVED_SEGMENT,
  "say", "ask", "answer", "send", "inbox", "thread",
  "wait", "next", "read", "write", "find", "run", "note", "enter", "leave", "order", "need",
  "settle", "decide", "forward", "withdraw", "state", "why", "guide", "help"
]);
const RETENTION_KEYS = ["events", "details", "runs", "messages"];
const DEFAULT_RETENTION = { events: 400, details: 30, runs: 90, messages: null };

export const fail = problemOf;

export function home(hub, { id }) { return hub.live.helm?.homeOf("zone/" + id); }
export const localZone = (hub, id) => !hub.live.helm || home(hub, { id }) === hub.ledger.id;
export { chain, below, boundaryOf, goalOf, limits };

/** Inherited retention policy (days per class; null = permanent) along chain(zone). */
export function retentionOf(hub, zone, defaults) {
  const effective = { ...DEFAULT_RETENTION, ...defaults };
  for (const id of chain(zone)) {
    const keep = hub.tables.zone.get(id)?.keep;
    if (!keep || typeof keep !== "object") continue;
    for (const k of RETENTION_KEYS) if (Object.hasOwn(keep, k)) effective[k] = keep[k];
  }
  return effective;
}

export { sums };

export function homeOfRow(hub, row) {
  return hub.live?.helm?.homeOf("zone/" + row?.id) ?? hub.zoneHome?.(row?.id) ?? row?.home ?? hub.ledger?.id ?? "here";
}

function subtreeHomes(hub, id) {
  const { sql, values } = below("id", id);
  const homes = new Set();
  for (const z of hub.tables.zone.all(`WHERE ${sql}`, ...values)) homes.add(homeOfRow(hub, z));
  return homes;
}

function checkPlacementCap(hub, id, targetHome, newMost) {
  const parentPath = chain(id).slice(0, -1);
  for (const ancId of parentPath) {
    const anc = hub.tables.zone.get(ancId);
    if (anc?.most != null) {
      const ancHome = homeOfRow(hub, anc);
      if (targetHome && ancHome !== targetHome)
        throw fail("state", `${ancId} has a headcount limit on ${ancHome}; ${id} cannot live on ${targetHome}`, { next: [`swarm zone list ${ancId}`] });
    }
  }
  if (newMost != null) {
    const homes = subtreeHomes(hub, id);
    if (targetHome) homes.add(targetHome);
    if (homes.size > 1)
      throw fail("state", `cannot set --most on ${id}: its subtree spans multiple homes (${[...homes].join(", ")})`, { next: [`swarm zone list ${id}`] });
  }
}

export function checkName(hub, id, { uniform = false, caller } = {}) {
  const parts = id.split(".");
  if (parts.length === 1 ? RESERVED_TOP.has(id) : parts.some(part => RESERVED_SEGMENT.has(part)))
    throw fail("clash", "This name is unavailable; choose another.", { next: ["swarm zone list"] });
  const kind = taken(hub, id);
  if (kind && kind !== "zone") {
    if (uniform) throw fail("clash", "This name is unavailable; choose another.", { next: ["swarm zone list"] });
    throw fail("clash", id + " is already a " + kind);
  }
  if (!parts.every(part => NAME.test(part)))
    throw fail("usage", "a zone has a short name in small letters, such as core or web-ui");
  const depth = hub.setting("zoneDepth"), max = hub.setting("zoneParts");
  if (parts.length > depth)
    throw fail("usage", `${id} is ${parts.length} levels deep and ${depth} are allowed`, { next: [`swarm zone list ${parts.slice(0, 2).join(".")}`] });
  const parent = parts.length > 1 ? zoneOf(hub, id.slice(0, id.lastIndexOf("."))) : undefined;
  if (parent && (parent.state !== "open" || parent.kind === "vault"))
    throw fail("state", "open a zone parent before adding a part", { next: [`swarm zone list ${parent.id}`] });
  if (parent && parent.isolated && hub.live.helm && !localZone(hub, parent.id))
    throw fail("state", "a split zone cannot be isolated");
  if (parent && hub.tables.zone.count("parent = ? AND state = 'open' AND id != ?", parent.id, id) >= max)
    throw fail("much", `${parent.id} already has ${max} open child zones`, { next: [`swarm zone list ${parent.id}`] });
  if (!hub.tables.zone.get(id)) {
    const verdict = guardCheck(hub, { text: id, from: caller ?? { name: "user", trust: "own" }, where: "name", zone: parent?.id ?? null, place: id });
    if (verdict.forced === "full") throw fail("content", verdict.say);
    if (verdict.action !== "pass" && (verdict.hits.length || verdict.action !== "hold" || verdict.forced === "timeout"))
      throw fail("content", "the guard refused this zone name; choose another name");
  }
  return parent;
}

const OPEN_TASKS = "SELECT coalesce(sum(open),0) FROM zone_total WHERE era='' AND zone=?";
const worker = `SELECT 1 FROM post p CROSS JOIN session s ON s.name=p.session WHERE p.zone=?
  AND p.state IN ('held','leaving') AND p.chiefRole IS NULL AND (p.until IS NULL OR p.until>?) AND s.ended IS NULL LIMIT 1`;

export function within(hub, caller, zone) {
  if (caller?.role === "user" || caller?.role === "hub") return;
  if (caller?.person && caller.name === caller.person && caller.person !== "guest") return;
  const own = caller?.boundary || boundaryOf(hub, caller?.zone) || null;
  if (own !== boundaryOf(hub, zone)) throw fail("right", "that zone is isolated");
}

export const zoneOf = (hub, id) => {
  const found = hub.tables.zone.get(id);
  if (!found) throw fail("missing", `there is no zone ${id}: ${hub.tables.zone.all("WHERE state = 'open' ORDER BY id LIMIT 8").map(z => z.id).join(", ") || "none is open"} (swarm zone open)`, { next: ["swarm zone list"] });
  return found;
};

export function openZone(hub, id, change = {}, by, opts = {}) {
  const { zone } = hub.tables, known = zone.get(id), at = hub.now();
  if (known?.state === "open" && !Object.keys(change).length) return known;
  const parent = checkName(hub, id, opts);
  const parentIsolated = Boolean(parent && limits(hub, parent.id).isolated);
  if (parentIsolated && change.isolated === false)
    throw fail("state", "a child of an isolated zone stays isolated");
  const effectiveIsolated = change.isolated !== undefined ? Boolean(change.isolated) : known ? Boolean(known.isolated) : parentIsolated;
  const targetHome = change.home ?? (known ? homeOfRow(hub, known) : (hub.live.helm ? hub.ledger.id : "here"));
  if (hub.live.helm) {
    if (!known && !change.home) throw fail("place", `Open the zone first with swarm zone open ${id} --home HUB.`);
    if (known ? !localZone(hub, id) : change.home !== hub.ledger.id) throw fail("place", "only the home of a zone can change it");
    const hasRemoteChild = hub.store.value(`SELECT 1 FROM home h WHERE zone GLOB ? AND hub != ?
      AND NOT EXISTS (SELECT 1 FROM home WHERE zone=h.zone AND epoch>h.epoch) LIMIT 1`, id + ".*", targetHome);
    if (effectiveIsolated && (parent && !localZone(hub, parent.id) || hasRemoteChild))
      throw fail("state", "a split zone cannot be isolated");
  }
  const effectiveMost = change.most !== undefined ? change.most : known?.most;
  checkPlacementCap(hub, id, targetHome, effectiveMost);
  const fields = { ...change };
  if (parentIsolated && fields.isolated === undefined && !known) fields.isolated = true;
  if (fields.kind === "vault" && fields.auto === undefined) fields.auto = false;
  if (known) zone.set(id, { ...fields, ...(known.state === "closed" && { state: "open", closed: null, opened: at, idleSince: null, wake: null }) });
  else zone.add({ id, parent: parent?.id, state: "open", opened: at, ...fields, title: fields.title || id });
  const saved = zone.get(id);
  const data = { title: saved.title, kind: saved.kind, isolated: Boolean(saved.isolated), auto: Boolean(saved.auto) };
  if (known?.state !== "open") {
    hub.count("zone.opened", 1, { zone: id });
    hub.emit("zone.opened", { ref: "zone/" + id, zone: id, by, level: 1, data });
  } else if (Object.keys(fields).length) {
    hub.emit("zone.changed", {
      ref: "zone/" + id, zone: id, by,
      data: { what: Object.keys(fields), most: saved.most, isolated: Boolean(saved.isolated), joins: saved.joins, chief: saved.chief, title: saved.title }
    });
  }
  return saved;
}

/** Reopen a zone only if it was closed automatically (P4). Never silently reopen a manually closed zone. */
export function reopenAutoZone(hub, id, by = "hub") {
  const z = zoneOf(hub, id);
  if (z.state === "open") return z;
  const lastClose = hub.events.first("WHERE kind = 'zone.closed' AND ref = ? ORDER BY seq DESC", "zone/" + id);
  if (!lastClose?.data?.auto)
    throw fail("state", `${id} was closed manually and cannot reopen automatically`, { next: [`swarm zone open ${id}`] });
  return openZone(hub, id, {}, by);
}

export function closeZone(hub, id, why, by, { auto = false } = {}) {
  const { title } = zoneOf(hub, id);
  if (!localZone(hub, id)) throw fail("place", "only the home of a zone can close it");
  hub.tables.zone.set(id, { state: "closed", closed: hub.now(), chief: null, idleSince: null, wake: null });
  hub.count(auto ? "zone.closed.auto" : "zone.closed", 1, { zone: id });
  hub.emit("zone.closed", {
    ref: "zone/" + id, zone: id, by, level: 1,
    story: why ? "zone.ended" : undefined,
    data: { title, what: why, why, auto }
  });
}

const isThrough = (hub, id) => {
  const z = hub.tables.zone.get(id);
  if (!z || z.state !== "open" || !z.auto || (z.kind ?? "zone") !== "zone") return false;
  return !hub.tables.zone.count("parent = ? AND state = 'open'", id) &&
    hub.store.value("SELECT 1 FROM zone_total WHERE zone=? AND era='' AND tasks>0 LIMIT 1", id) &&
    !hub.store.value(OPEN_TASKS, id) && !hub.store.value(worker, id, hub.now());
};

function settle(hub, id) {
  if (!id || !localZone(hub, id)) return;
  const z = hub.tables.zone.get(id);
  if (!z) return;
  if (!isThrough(hub, id)) {
    if (z.idleSince != null || z.wake != null) hub.tables.zone.set(id, { idleSince: null, wake: null });
    return;
  }
  const idleSince = z.idleSince ?? hub.now();
  const wake = z.wake ?? idleSince + hub.setting("zoneRest") * MINUTE;
  if (wake <= hub.now()) return closeZone(hub, id, "all its tasks are done", "hub", { auto: true });
  if (z.wake == null) hub.tables.zone.set(id, { idleSince, wake });
}

const rowOf = (hub, z, { owner }, extra = {}) => {
  const currentHome = hub.live?.helm || hub.zoneHome?.(z.id) || z.home ? homeOfRow(hub, z) : undefined;
  return {
  ...(currentHome && { home: currentHome }), ...(z.parent && { parent: z.parent }),
  id: z.id, kind: z.kind ?? "zone",
  title: z.held && !owner ? z.id : z.title,
  zh: z.held && !owner ? undefined : z.zh ?? undefined,
  goal: z.held && !owner ? undefined : (z.goal ?? extra.goal ?? undefined),
  state: z.state, isolated: Boolean(z.isolated), joins: z.joins ?? "near",
  most: z.most ?? undefined, ...(extra.limit != null && { limit: extra.limit }),
  chief: z.chief ?? undefined, ...(extra.up && { up: extra.up }), ...(z.acting && { acting: z.acting }),
  ...(z.room != null && { room: z.room }), ...(z.old != null && { old: z.old }), ...(z.types && { types: z.types }),
  ...(z.keep && { keep: z.keep }),
  opened: z.opened, closed: z.closed ?? undefined,
  ...(z.idleSince != null && { idleSince: z.idleSince }), ...(z.wake != null && { wake: z.wake }),
  ...(owner && z.project && { project: z.project }),
  ...(extra.own && { own: extra.own }), ...(extra.all && { all: extra.all })
  };
};

function reconcileForSession(hub, event) {
  const who = event.data?.who ?? event.ref?.slice(8);
  const zones = new Set([event.zone]);
  if (who) {
    const s = hub.tables.session.get(who);
    if (s?.role === "lead" && !["closed","lost","held","blocked","waiting"].includes(s.state)) clearLeaderlessNotice(hub);
    for (const z of hub.store.all("SELECT id FROM zone WHERE state='open' AND chief=?", who)) zones.add(z.id);
    for (const p of hub.store.all("SELECT zone FROM post WHERE session=? AND chiefRole='coord' AND state='held'", who)) zones.add(p.zone);
  }
  for (const id of zones) if (id) {
    if (event.kind === "session.closed" && who && hub.tables.zone.get(id)?.chief === who) onChiefGone(hub, id, who, event.data?.why);
    else reconcileChief(hub, id);
  }
}

export { standIn, escalateLeaderless, pendingBacklog, reconcileChief, health, watchHealth, exportShape, applyShape, toggleIsolation };
export const zone = {
  name: "zone", skill: "swarm-team", needs: ["type", "post"],
  types(hub) { expose(hub, "zone", publicZone); },
  events: Object.fromEntries(["opened", "closed", "changed", "moved", "acting", "unhealthy", "leaderless"]
    .map(k => ["zone." + k, { keep: "ever" }])),
  counters: ["zone.opened", "zone.closed", "zone.closed.auto", "zone.acting.silent", "zone.acting.overload", "zone.acting.gone", "zone.unhealthy"],
  openZone, chain, below, boundaryOf, goalOf, limits, sums, retentionOf, homeOfRow, reopenAutoZone, standIn, escalateLeaderless, pendingBacklog, reconcileChief, health, watchHealth, exportShape, applyShape, toggleIsolation, fail,
  // Every later majority intersects this one. Include the parent home so a stale voter cannot split an isolated or capped subtree.
  reserve(hub, { zone, home: target }) {
    const parent = checkName(hub, zone);
    if (parent && limits(hub, parent.id).isolated && home(hub, { id: parent.id }) !== target) return {};
    for (const ancId of chain(zone).slice(0, -1)) {
      const anc = hub.tables.zone.get(ancId);
      if (anc?.most != null && homeOfRow(hub, anc) !== target) return {};
    }
    if (hub.tables.zone.get(zone) && home(hub, { id: zone }) !== target) return {};
    const current = hub.store.value("SELECT hub FROM home WHERE zone = ? ORDER BY epoch DESC LIMIT 1", zone);
    return { ok: !current || current === target, backed: !parent || localZone(hub, parent.id) };
  },
  sql: `CREATE TABLE IF NOT EXISTS zone (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, zh TEXT, goal TEXT, state TEXT NOT NULL DEFAULT 'open', isolated INTEGER NOT NULL DEFAULT 0,
    auto INTEGER NOT NULL DEFAULT 1, most INTEGER, project TEXT, chief TEXT, opened INTEGER NOT NULL, closed INTEGER, held INTEGER,
    home TEXT, epoch INTEGER, parent TEXT,
    kind TEXT NOT NULL DEFAULT 'zone', joins TEXT NOT NULL DEFAULT 'near', acting TEXT,
    types TEXT, room INTEGER, old INTEGER, keep TEXT, idleSince INTEGER, wake INTEGER
  );
  CREATE INDEX IF NOT EXISTS zone_parent ON zone(parent) WHERE state = 'open';
  CREATE INDEX IF NOT EXISTS zone_chief ON zone(chief) WHERE state='open';
  CREATE TABLE IF NOT EXISTS zone_health (zone TEXT PRIMARY KEY, wake INTEGER, signature TEXT) WITHOUT ROWID;
  ${totalSQL}
  ${CHIEF_SQL}
  ${ISOLATION_SQL}`,
  handles: {
    zone: {
      find: (window, id) => window.tables.zone.get(id),
      id: row => row.id,
      place: row => row.id
    }
  },
  tables: {
    zone_inventory: { key: "zone" },
    isolation_preview: { key: "json_array(zone,actor,target)" },
    zone_health: { key: "zone" },
    zone_watch: { key: "zone" },
    zone_total: { key: "zone", sees: "hidden=0 AND zone IN (SELECT zone FROM reach)" },
    zone: {
      sees: "id IN (SELECT zone FROM reach)",
      hides: { parent: "parent IS NULL OR parent IN (SELECT zone FROM reach)" },
      writer: "zone", home: (_hub, z) => z.id,
      json: ["project", "acting", "types", "keep"]
    }
  },
  due: {
    "zone.close": { table: "zone", at: "wake", open: "wake IS NOT NULL", run: (h, z) => settle(h, z.id) },
    "zone.health": { table: "zone_health", at: "wake", open: "wake IS NOT NULL", run: (h, z) => watchHealth(h, z.zone) },
    "zone.chief": { table: "zone_watch", at: "wake", open: "wake IS NOT NULL", run: (h, z) => reconcileChief(h, z.zone) }
  },
  settings: {
    zoneDepth: { global: true, value: 6, say: "maximum depth of the zone tree" },
    zoneParts: { global: true, value: 12, say: "maximum open child zones per parent" },
    zoneRest: { global: true, value: 10, say: "minutes that a zone without open work stays open before it closes by itself" },
    actingAfter: { global: true, value: 10, say: "minutes a coordinator may be silent before parent stands in" },
    renewAfter: { global: true, value: 30, say: "minutes a coordinator may be silent before automatic replacement" },
    coordLoad: { global: true, value: 10, say: "pending coordinator items before overload escalation" },
    coordLoadAfter: { global: true, value: 15, say: "minutes of sustained overload before notifying parent" },
    coordRatio: { global: true, value: 0.4, say: "coordination overhead warning ratio for subtrees with at least 4 active agents" }
  },
  verbs: zoneCommands,
  rows: { zone: (hub, id, view) => { const found = hub.tables.zone.get(id); return found && rowOf(hub, found, view, { limit: limits(hub, id).limit, goal: goalOf(hub, id, view) }); } },
  reads: {
    teamHealth: {
      command: "zone.health", right: "see",
      say: "organisational health metrics and signals for a visible zone subtree",
      args: "[id:zone]",
      eg: ["swarm zone health core"],
      words: r => [`${r.zone}: ${r.healthy ? "healthy" : "unhealthy"} (${r.agents.coordPlanDesign}/${r.agents.total} coord/plan, backlog ${r.backlog.unanswered + r.backlog.beside})`,
        ...r.signals.map(s => `- [${s.kind}] ${s.say} -> ${s.next}`)].join("\n"),
      run: (hub, { id }, view) => health(hub, id, view)
    },
    zones: {
      command: "zone.list", right: "see",
      say: "tree rows with effective limits and visible own/all rollups",
      args: "[id:zone] --all? --machine:machine --period",
      row: z => z.all ? [z.id, z.state, z.chief ?? z.up, z.all.agents + "/" + (z.limit ?? "—"), z.all.open, z.title]
        : [z.id, z.state],
      eg: ["swarm zone list"],
      run(hub, { period, machine, id, zone = id, outside }, view) {
        const tables = ["task", "session", "message", "artifact", "run"];
        const all = !period && !machine && !zone && !hub.store.value("SELECT 1 FROM period LIMIT 1");
        const inScope = z => (!outside || !limits(hub, z.id).isolated) && (!zone || z.id === zone || z.id.startsWith(zone + "."));
        let visible;
        if (all) {
          visible = hub.tables.zone.all("ORDER BY opened, id").filter(inScope);
        } else {
          const seen = tables.map(t => `EXISTS (SELECT 1 FROM ${t} WHERE zone = z.id AND era IS ?${machine ? (t === "task" ? ` AND ${TASK_AT_MACHINE}` : " AND machine = ?") : ""})`);
          const values = tables.flatMap(() => machine ? [period ?? null, machine] : [period ?? null]);
          if (!period && !machine) seen.push("z.state='open'");
          const log = eventScope(period);
          seen.push(`EXISTS (SELECT 1 FROM event WHERE zone=z.id AND ${log.where[0]}${machine ? " AND machine=?" : ""})`);
          values.push(...log.values, ...(machine ? [machine] : []));
          if (!period) {
            seen.push(`EXISTS (SELECT 1 FROM post p CROSS JOIN session s ON s.name = p.session WHERE p.zone = z.id AND p.state IN ('held','leaving') AND (p.until IS NULL OR p.until > ?) AND s.ended IS NULL AND s.era IS NULL${machine ? " AND s.machine = ?" : ""})`);
            values.push(hub.now(), ...(machine ? [machine] : []));
          }
          const matched = hub.tables.zone.all(`AS z WHERE ${seen.join(" OR ")} ORDER BY opened, id`, ...values).filter(inScope);
          const wanted = new Set();
          for (const z of matched) for (const anc of chain(z.id)) wanted.add(anc);
          visible = wanted.size ? hub.tables.zone.all("ORDER BY opened, id").filter(z => wanted.has(z.id) && inScope(z)) : [];
        }
        const rolled = sums(hub, visible, { period, machine });
        const tree = new Map(visible.map(z => [z.id, z])), above = new Map();
        const rows = visible.map(z => {
          const { limit, isolatedBy } = limits(hub, z.id);
          const goal = goalOf(hub, z.id, view);
          const parent = z.parent ?? "";
          let up;
          if (z.state === "open" && isolatedBy !== z.id) {
            if (!above.has(parent)) above.set(parent, standIn(hub, parent));
            const answer = above.get(parent);
            if (answer.name && (!answer.zone || tree.has(answer.zone))) up = answer.name;
          }
          return rowOf(hub, z, view, { limit, goal, up, ...rolled.get(z.id) });
        });
        if (!zone && !period && !machine && "access" in hub) rows.push(...hub.leadZones());
        return rows;
      }
    }
  },
  on: {
    "session.opened": { at: () => "each", run(hub, { zone, data }) {
      if (zone) settle(hub, zone);
      const chiefRole = data?.role && hub.modules.post.chiefRoleOf(hub, data.role);
      if (!zone && chiefRole === "lead") clearLeaderlessNotice(hub, "");
      if (zone && chiefRole === "coord") {
        const boundary = boundaryOf(hub, zone);
        if (boundary && boundary === zone) clearLeaderlessNotice(hub, boundary);
      }
      if (!hub.live.helm || data?.role !== "coord" || !zone) return;
      for (const part of hub.tables.zone.all("WHERE parent = ? AND chief IS NOT NULL", zone))
        if (localZone(hub, part.id)) hub.tables.session.set(part.chief, { parent: hub.tables.zone.get(zone).chief });
    } },
    "zone.opened": { at: () => "each", run(hub, { zone }) {
      const parent = zone && hub.tables.zone.get(zone)?.parent;
      if (parent) settle(hub, parent);
    } },
    "zone.closed": { at: () => "each", run: (hub, { zone }) => settle(hub, hub.tables.zone.get(zone)?.parent) },
    "task.*": (hub, event) => settle(hub, event.zone),
    "session.closed"(hub, event) {
      reconcileForSession(hub, event);
      settle(hub, event.zone);
    },
    ...Object.fromEntries(["starting","lost","held","blocked","waiting","working","idle","succeeded"]
      .map(k => ["session." + k, reconcileForSession])),
    "message.*": (hub, event) => { if (event.zone) reconcileChief(hub, event.zone); },
    "context.*": (hub, event) => { if (event.zone) reconcileChief(hub, event.zone); },
    "post.*"(hub, event) {
      settle(hub, event.zone);
      if (event.zone) {
        reconcileChief(hub, event.zone);
        for (const anc of chain(event.zone)) watchHealth(hub, anc);
      }
      if (event.kind === "post.held" && event.data?.role === "lead" && event.data?.zone === "") clearLeaderlessNotice(hub, "");
      if (event.kind === "post.held" && event.zone && hub.modules.post.chiefRoleOf(hub, event.data?.role) === "coord") {
        const boundary = boundaryOf(hub, event.zone);
        if (boundary && boundary === event.zone) clearLeaderlessNotice(hub, boundary);
      }
    }
  }
};
