import { below, boundaryOf, fail, localZone } from "../zone.mjs";
import { pendingBacklog } from "./chief.mjs";
import { totals } from "./total.mjs";

const minute = 60_000, hour = 60 * minute;
const coordination = new Set(["lead", "coord", "plan", "design"]);
const building = new Set(["build", "fix", "verify"]);

function assigned(hub, ids, now) {
  const db = hub.store, marks = ids.map(() => "?");
  const roles = new Map();
  // A current assignment wins, then a held primary post, then the earliest held post.
  for (const p of db.each(`SELECT p.session,p.role FROM post p CROSS JOIN session s ON p.session=s.name
    WHERE p.zone IN (${marks}) AND p.state IN ('held','leaving') AND (p.until IS NULL OR p.until>?)
    AND s.ended IS NULL AND s.era IS NULL
    ORDER BY p.state,(p.zone=s.zone AND p.role=s.role) DESC,p.since,p.zone,p.role`, ...ids, now)) {
    if (!roles.has(p.session)) roles.set(p.session, p.role);
  }
  if (roles.size) for (const task of db.each(`SELECT owner,verifier,state,
    coalesce(json_extract(spec,'$.postRole'),json_extract(spec,'$.role'),kind) AS role FROM task
    ${"access" in hub ? "" : "INDEXED BY zone_active"}
    WHERE zone IN (${marks}) AND era IS NULL AND state IN ('doing','verify') ORDER BY number DESC`, ...ids)) {
    const verify = task.state === "verify", name = verify ? task.verifier : task.owner;
    if (roles.has(name)) roles.set(name, verify ? "verify" : task.role);
  }
  return roles;
}

function churn(db, ids, roles, now, note) {
  const agents = [];
  const changes = db.each(`SELECT ref,max(at) AS last FROM event
    WHERE kind IN ('post.held','post.ended') AND at>=? AND zone IN (${ids.map(() => "?")})
    GROUP BY ref HAVING count(*)>=3`, now - 30 * minute, ...ids);
  for (const row of changes) {
    const name = row.ref.slice(8);
    if (!roles.has(name) || db.value(`SELECT 1 FROM event WHERE [by]=? AND kind IN
      ('task.verify','task.done','task.handed') AND at>=? LIMIT 1`, name, now - 30 * minute)) continue;
    agents.push(name);
    note(row.last + 30 * minute + 1);
  }
  return agents;
}

function inspect(hub, id, caller, watch) {
  const at = hub.now(), db = hub.store, label = id ?? "swarm";
  const scope = id ? below("id", id) : { sql: "1", values: [] };
  const visible = !caller || caller.owner || ["hub", "user"].includes(caller.role) || "access" in hub
    ? () => true : z => boundaryOf(hub, z.id) === boundaryOf(hub, caller.zone);
  const rows = hub.tables.zone.all(`WHERE state='open' AND ${scope.sql} ORDER BY id`, ...scope.values).filter(visible);
  if (id && !rows.some(z => z.id === id)) {
    if (watch) return;
    throw fail("missing", `there is no zone ${id}`, { next: ["swarm zone list"] });
  }
  const ids = rows.map(z => z.id), marks = ids.map(() => "?");
  const roles = ids.length ? assigned(hub, ids, at) : new Map();
  const total = roles.size;
  if (watch && !total) return;
  const base = role => hub.modules.post.baseRole(hub, role) ?? role;
  const coordPlanDesign = [...roles.values()].filter(role => coordination.has(base(role))).length;
  const ratio = total ? coordPlanDesign / total : 0, cap = hub.setting("coordRatio");
  const signals = [];
  let wake = null;
  const note = time => { if (time > at && (wake == null || time < wake)) wake = time; };
  const heavy = say => signals.push({ kind: "coord-heavy", say, next: "swarm agent posts" + (id ? " --zone " + id : "") });
  if (total >= 4 && ratio > cap) heavy(`${coordPlanDesign} of ${total} agents in ${label} are coordinating or planning (threshold ${cap.toFixed(2)})`);
  else if (ids.length) {
    let tokens = 0, overhead = 0;
    const since = at - 2 * hour;
    for (const r of db.each(`SELECT role,sum(input+output+read+write) AS tokens,min(hour) AS first
      FROM usage WHERE era IS NULL AND zone IN (${marks}) AND hour>=? GROUP BY role`, ...ids, Math.floor(since / hour) * hour)) {
      tokens += r.tokens;
      if (!building.has(base(r.role))) overhead += r.tokens;
      note(r.first + 3 * hour);
    }
    if (overhead > tokens / 2) {
      const last = db.value(`SELECT max(finished) FROM task WHERE zone IN (${marks})
        AND era IS NULL AND state='done' AND finished>=?`, ...ids, since);
      if (last != null) note(last + 2 * hour + 1);
      else heavy(`${Math.round(overhead * 100 / tokens)}% of 2h tokens in ${label} went to non-build/verify roles with 0 landed tasks`);
    }
  }
  const counts = new Map(ids.length ? totals(db, ids).map(t => [t.zone, t]) : []);
  const hollow = rows.filter(z => {
    if (!z.parent || z.kind === "vault" || counts.get(z.id)?.tasks > 1) return false;
    const due = z.opened + 30 * minute + 1;
    note(due);
    return due <= at;
  });
  if (hollow.length) {
    const first = hollow[0], zones = hollow.map(z => z.id);
    const work = zones.find(z => counts.get(z)?.open);
    signals.push({ kind: "hollow", zones, say: zones.length === 1
      ? `${first.id} has been open ${Math.round((at - first.opened) / minute)}m with at most 1 task`
      : `${zones.length} subzones (${zones.join(", ")}) have been open >30m with at most 1 task`,
      next: work ? "swarm task list --zone " + work : "swarm zone close " + first.id });
  }
  const agents = total ? churn(db, ids, roles, at, note) : [];
  if (agents.length) signals.push({ kind: "thrashing", agents,
    say: `${agents.map(a => "@" + a).join(", ")} changed posts >=3 times in 30m with 0 hand-ins`,
    next: "swarm agent posts @" + agents[0] });

  let unanswered = 0, beside = 0, oldest = Infinity;
  for (const zone of id ? [id] : ids) {
    const pending = pendingBacklog(hub, zone);
    unanswered += pending.unanswered;
    beside += pending.beside;
    if (pending.oldestAt != null) oldest = Math.min(oldest, pending.oldestAt);
  }
  const oldestMin = Math.max(0, Math.round((at - oldest) / minute));
  if (oldest < Infinity) note(oldest + 15 * minute + 1);
  if (unanswered + beside > hub.setting("coordLoad") || at - oldest > 15 * minute)
    signals.push({ kind: "overloaded", say: `${label} has ${unanswered + beside} pending items (oldest ${oldestMin}m)`,
      next: id ? "swarm zone list " + id : "swarm zone list" });
  return { wake, report: { zone: id ?? "*", at, healthy: !signals.length,
    agents: { total, coordPlanDesign, others: total - coordPlanDesign, ratio: Number(ratio.toFixed(3)) },
    backlog: { unanswered, oldestMin, beside }, signals } };
}

export const health = (hub, id, caller) => inspect(hub, id, caller, false).report;

export function watchHealth(hub, zone) {
  const { zone_health: table } = hub.tables;
  const prior = table.get(zone);
  const next = localZone(hub, zone) && inspect(hub, zone, null, true);
  if (!next) {
    if (prior) table.drop(zone);
    return;
  }
  const { wake, report: { signals, agents, backlog } } = next;
  const kinds = signals.map(s => s.kind), signature = kinds.join(",");
  if (wake === prior?.wake && signature === prior?.signature) return;
  table.put({ zone, wake, signature });
  if (!signature || signature === prior?.signature) return;
  hub.count("zone.unhealthy", 1, { zone });
  hub.emit("zone.unhealthy", { ref: "zone/" + zone, zone, by: "hub", level: 1,
    data: { zone, kinds, ratio: agents.ratio, agents: agents.total, backlog: backlog.unanswered + backlog.beside } });
}
