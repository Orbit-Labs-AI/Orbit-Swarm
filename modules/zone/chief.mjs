import { openQuestion } from "../message/types.mjs";
import { mark } from "../../core/mail.mjs";
import { chain, limits, localZone } from "../zone.mjs";

const minute = 60_000;
const silent = new Set(["lost", "held", "blocked", "waiting"]);

export const CHIEF_SQL = `
CREATE TABLE IF NOT EXISTS zone_watch (
  zone TEXT PRIMARY KEY, silentSince INTEGER, silentWho TEXT, silentWhy TEXT,
  overloadSince INTEGER, wake INTEGER
) WITHOUT ROWID;`;

function coordinator(hub, zone, now) {
  return hub.store.get(`SELECT s.name,s.state,s.stepAt,s.moved,p.role FROM post p JOIN session s ON s.name=p.session
    WHERE p.zone=? AND p.chiefRole IN ('lead','coord') AND p.state='held' AND (p.until IS NULL OR p.until>?)
    AND (p.zone!='' OR (s.zone IS NULL AND coalesce(s.boundary,'')=''))
    AND s.ended IS NULL AND s.after IS NULL AND s.state!='closed'`, zone, now);
}

export function standIn(hub, zone, { skipSelf = false, now = hub.now() } = {}) {
  const iso = limits(hub, zone).isolatedBy;
  const path = chain(zone);
  if (skipSelf) path.pop();
  const why = zone && hub.tables.zone.get(zone)?.acting?.why;
  for (const id of path.reverse()) {
    if (iso && id.length < iso.length) break;
    const row = hub.tables.zone.get(id);
    if (row?.state !== "open" || ["silent","gone"].includes(row.acting?.kind)) continue;
    const chief = coordinator(hub, id, now);
    if (chief && chief.state !== "lost") return {
      name: chief.name, zone: id, acting: id !== zone, why: id === zone ? null : why ?? `standing in for ${zone}`
    };
  }
  if (iso) return { name: null, zone: null, acting: false, human: true, isolated: iso,
    why: `no active coordinator inside isolated zone ${iso}` };
  const lead = coordinator(hub, "", now);
  if (lead && !silent.has(lead.state)) return { name: lead.name, zone: "", acting: !!zone,
    why: zone ? why ?? `lead standing in for ${zone}` : null };
  return { name: null, zone: null, acting: false, human: true, why: "no active coordinator or lead (leaderless mode)" };
}

function everHadLead(hub, boundary) {
  if (boundary) {
    return Boolean(
      hub.store.value("SELECT 1 FROM post WHERE zone=? AND chiefRole='coord' LIMIT 1", boundary) ||
      hub.store.value("SELECT 1 FROM session WHERE zone=? AND role='coord' LIMIT 1", boundary)
    );
  }
  return Boolean(
    hub.store.value("SELECT 1 FROM post WHERE zone='' AND chiefRole='lead' LIMIT 1") ||
    hub.store.value("SELECT 1 FROM session WHERE role='lead' AND zone IS NULL LIMIT 1")
  );
}

export function escalateLeaderless(hub, zone, { kind = "leaderless", title, why } = {}) {
  const boundary = limits(hub, zone).isolatedBy, id = (boundary ?? "*") + ":" + kind;
  const hadLead = everHadLead(hub, null);
  const chiefEvent = kind.startsWith("chief-");
  const zh = hub.setting("userLanguage") === "zh";
  const zTitle = (zone && hub.tables.zone.get(zone)?.title) || zone || "";
  if (!title) {
    if (boundary) {
      title = zh ? `隔离分区 ${boundary} 当前没有活跃协调员` : `Isolated zone ${boundary} has no active coordinator`;
    } else if (chiefEvent && !hadLead && zTitle) {
      title = zh ? `分区“${zTitle}”的协调员已不在岗` : `Coordinator for ${zTitle} is no longer active`;
    } else if (!hadLead) {
      title = zh
        ? (zTitle ? `分区“${zTitle}”当前没有活跃协调员或总管` : "当前没有活跃总管")
        : (zTitle ? `Zone ${zTitle} has no active coordinator or lead` : "Swarm has no active lead");
    } else {
      title = zh ? "总管已不在岗" : "The lead is no longer active";
    }
  }
  const guidance = boundary
    ? (zh
      ? `其余工作仍会继续。你可以在该分区内执行 swarm agent start --zone ${boundary} --role coord 启动新的协调员，或者不设协调员继续运行。`
      : `Other work continues. Start a coordinator with swarm agent start --zone ${boundary} --role coord, or let the zone run without one.`)
    : chiefEvent && !hadLead && zone
      ? (zh
        ? `其余工作会照常推进。你可以执行 swarm agent start --zone ${zone} --role coord 启动新的协调员，也可以不处理，让它继续运行。`
        : `Work continues on its own. Start a coordinator with swarm agent start --zone ${zone} --role coord, or let it be.`)
      : !hadLead
        ? (zh
          ? "其余工作会照常推进。你可以执行 swarm agent start --role lead 启动总管，也可以不处理，让它继续运行。"
          : "Work continues on its own. Start a lead with swarm agent start --role lead, or let it be.")
        : (zh
          ? "其余工作会照常推进。你可以执行 swarm agent start --role lead 启动新的总管，也可以不处理，让它继续运行。"
          : "Work continues on its own. Start a new lead with swarm agent start --role lead, or let it be.");
  const target = boundary || zone || null;
  const notice = hub.modules.human.raise(hub, { type: "news", form: "read", source: "leaderless/" + (boundary ?? "*"),
    zone: target, cause: id, title, why: guidance, ...(why && { detail: why }) });
  if (!notice.joined) hub.emit("zone.leaderless", { ref: zone ? "zone/" + zone : "swarm/lead",
    zone: target, by: "hub", level: 1, data: { id, kind, title, why: why ?? null, leaderless: true } });
  return { id, coalesced: !!notice.joined, count: notice.count ?? 1, boundary };
}

export function clearLeaderlessNotice(hub, boundary = "") {
  hub.modules.human.settle(hub, "leaderless/" + (boundary || "*"), "a lead is available");
}

function backlog(hub, id) {
  const index = "access" in hub ? "" : "INDEXED BY message_pending_questions";
  const { unanswered, oldest, urgent } = hub.store.get(`
    SELECT count(*) AS unanswered,min(at) AS oldest,min(at) FILTER (WHERE urgent=1) AS urgent
    FROM message ${index} WHERE era IS NULL AND ${openQuestion} AND at>=0
      AND (zone=? OR "to" LIKE ? OR "to" LIKE ?)`, id, `%"@${id}"%`, `%"${id}"%`);
  const { beside, first } = hub.store.get(`SELECT coalesce(sum(beside),0) AS beside,min(at) AS first
    FROM artifact ${"access" in hub ? "" : "INDEXED BY zone_beside"}
    WHERE zone=? AND era IS NULL AND gone IS NULL AND beside>0`, id);
  const oldestAt = first == null || oldest != null && oldest < first ? oldest : first;
  return { urgent, unanswered, beside, total: unanswered + beside, oldestAt };
}

export function pendingBacklog(hub, id) {
  const { urgent, ...counts } = backlog(hub, id);
  return counts;
}

function readAnswered(hub, zone, chief) {
  const rows = hub.store.all(`SELECT u.message FROM unread u JOIN message m ON m.id=u.message
    WHERE u.reader=? AND m.era IS NULL AND m.answered IS NOT NULL
      AND (m.zone=? OR m."to" LIKE ? OR m."to" LIKE ?)`, chief, zone, `%"@${zone}"%`, `%"${zone}"%`);
  mark(hub, chief, rows.map(r => r.message));
}

function standDown(hub, z, chief, kind, why, extra = {}) {
  const fallback = standIn(hub, z.id, { skipSelf: true });
  if (z.acting?.kind === kind && z.acting.by === fallback.name) return;
  const zone = z.id, human = !!fallback.human, replace = kind === "replace";
  const acting = { by: fallback.name, kind, why, since: replace ? z.acting?.since ?? hub.now() : hub.now(),
    ...(human && { human }), ...(replace && { replaced: chief, ...(extra.role && { role: extra.role }) }), ...(extra.backlog && { backlog: extra.backlog }) };
  hub.tables.zone.set(zone, { acting, ...((replace || kind === "gone") && { chief: null }) });
  hub.touch("zone/" + zone);
  if (!replace) hub.count("zone.acting." + kind, 1, { zone });
  hub.emit("zone.acting", { ref: "zone/" + zone, zone, by: "hub", level: 1,
    data: { kind, zone, [replace ? "replaced" : "chief"]: chief, actingBy: fallback.name, human, why, ...extra } });
  if (human) escalateLeaderless(hub, zone, { kind: "chief-" + kind, why });
}

export function onChiefGone(hub, zone, name, why = "coordinator closed") {
  const z = hub.tables.zone.get(zone);
  if (z?.state !== "open" || !localZone(hub, zone) || z.chief && z.chief !== name) return;
  hub.tables.zone_watch.drop(zone);
  standDown(hub, z, name, "gone", why);
}

export function reconcileChief(hub, zone) {
  if (!zone || !localZone(hub, zone)) return;
  const { zone_watch: watches } = hub.tables, z = hub.tables.zone.get(zone), now = hub.now();
  const chief = z?.state === "open" && coordinator(hub, zone, now);
  const saved = watches.get(zone);
  if (!chief) return saved && watches.drop(zone);
  const load = backlog(hub, zone);
  const urgent = load.urgent != null && Math.max(chief.stepAt ?? 0, chief.moved ?? 0) <= load.urgent;
  const silentWhy = silent.has(chief.state) ? chief.state : urgent ? "urgent unanswered" : null;
  const silentSince = !silentWhy ? null : saved?.silentWho === chief.name ? saved.silentSince
    : silentWhy === "urgent unanswered" ? load.urgent : now;
  const overloadSince = load.total > hub.setting("coordLoad") ? saved?.overloadSince ?? now : null;
  const acting = hub.setting("actingAfter"), renew = hub.setting("renewAfter");
  const takeOver = silentSince == null ? Infinity : silentSince + acting * minute;
  const replace = silentSince == null ? Infinity : silentSince + renew * minute;
  const overload = overloadSince == null ? Infinity : overloadSince + hub.setting("coordLoadAfter") * minute;
  if (now >= replace) {
    hub.modules.post.end(hub, chief.name, { post: zone + "/" + chief.role, now: true, why: `silent ${renew}m; auto-replaced` });
    standDown(hub, z, chief.name, "replace", `replaced silent coordinator @${chief.name} after ${renew}m`, { role: chief.role });
    watches.drop(zone);
    return;
  }
  if (now >= takeOver) standDown(hub, z, chief.name, "silent", `silent ${acting}m (${silentWhy})`);
  else {
    if (z.acting?.kind === "silent") readAnswered(hub, zone, chief.name);
    if (now >= overload) {
      const elapsed = Math.round((now - overloadSince) / minute);
      standDown(hub, z, chief.name, "overload", `overload (${load.total} pending for ${elapsed}m)`,
        { backlog: load.total, oldestMin: Math.max(0, Math.round((now - load.oldestAt) / minute)) });
    } else if (z.acting) {
      hub.tables.zone.set(zone, { acting: null });
      hub.touch("zone/" + zone);
    }
  }
  if (silentSince == null && overloadSince == null) {
    if (saved) watches.drop(zone);
    return;
  }
  const next = Math.min(...[takeOver, replace, overload].filter(t => t > now));
  watches.put({ zone, silentSince, silentWho: silentWhy ? chief.name : null, silentWhy, overloadSince,
    wake: Number.isFinite(next) ? next : null });
}
