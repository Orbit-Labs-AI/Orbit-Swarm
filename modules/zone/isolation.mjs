import { hash } from "node:crypto";
import { setGrant } from "../member/admission.mjs";
import { access, allows } from "../../core/rights.mjs";
import { below, chain, limits } from "./tree.mjs";
import { fail, homeOfRow, localZone, zoneOf } from "../zone.mjs";

export const ISOLATION_SQL = `
  CREATE TABLE IF NOT EXISTS isolation_preview (
    zone TEXT, actor TEXT, target INTEGER, snapshot TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
    PRIMARY KEY (zone,actor,target)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS zone_inventory (
    zone TEXT PRIMARY KEY, entries INTEGER, messages INTEGER, revision INTEGER
  ) WITHOUT ROWID;`;

// Binding only IDs and timestamps would accept an in-place edit at the same instant.
function inventory(table, count) {
  function delta(row, sign) {
    const live = `${row}.era IS NULL` + (table === "artifact" ? ` AND ${row}.gone IS NULL` : "");
    return `INSERT INTO zone_inventory SELECT ${row}.zone,0,0,0 WHERE ${row}.zone IS NOT NULL AND ${live}
      ON CONFLICT DO NOTHING;
      UPDATE zone_inventory SET ${count}=${count}${sign}1,revision=revision+1 WHERE zone=${row}.zone AND ${live};`;
  }
  const add = delta("NEW", "+"), remove = delta("OLD", "-");
  return `CREATE TRIGGER zone_${table}_entered AFTER INSERT ON ${table} BEGIN ${add} END;
    CREATE TRIGGER zone_${table}_left AFTER DELETE ON ${table} BEGIN ${remove} END;
    CREATE TRIGGER zone_${table}_revised AFTER UPDATE ON ${table} BEGIN ${remove} ${add} END;`;
}

export const inventoryOf = {
  made: 1,
  triggers: inventory("message", "messages") + inventory("artifact", "entries"),
  fill: `INSERT INTO zone_inventory SELECT zone,0,count(*),0 FROM message
      WHERE zone IS NOT NULL AND era IS NULL GROUP BY zone;
    INSERT INTO zone_inventory SELECT zone,count(*),0,0 FROM artifact
      WHERE zone IS NOT NULL AND era IS NULL AND gone IS NULL GROUP BY zone
      ON CONFLICT DO UPDATE SET entries=excluded.entries;`
};

function inspect(hub, id, isolated) {
  const db = hub.store, tree = below("id", id);
  const zones = db.all(`SELECT id,state,home,epoch,isolated,entries,messages,revision FROM zone
    LEFT JOIN zone_inventory ON zone_inventory.zone=zone.id WHERE ${tree.sql} ORDER BY id`, ...tree.values);
  if (hub.live.helm && (!localZone(hub, id) || zones.some(z => homeOfRow(hub, z) !== hub.ledger.id)))
    throw fail("state", `a split-home subtree (${id}) cannot be isolated`);
  const ids = zones.map(z => z.id), args = ids.map(() => "?");
  const seats = db.all(`SELECT session,zone,role,state,since,until,request FROM post
    WHERE zone IN (${args}) AND state IN ('held','leaving','asked') ORDER BY session,zone,role`, ...ids);
  const pendingPosts = seats.filter(p => p.state === "asked").map(p => p.session + ":" + p.zone + "/" + p.role);
  const affectedSessions = db.all(`WITH RECURSIVE affected(name) AS (
    SELECT session FROM post WHERE zone IN (${args}) AND state IN ('held','leaving')
    UNION SELECT name FROM session WHERE zone IN (${args}) AND ended IS NULL
    UNION SELECT s.name FROM session s JOIN affected a ON a.name=s.parent WHERE s.ended IS NULL
  ) SELECT name FROM affected ORDER BY name`, ...ids, ...ids).map(s => s.name);
  const mixed = affectedSessions.find(name => db.value(`SELECT 1 FROM post
    WHERE session=? AND state IN ('held','leaving') AND zone NOT IN (${args}) LIMIT 1`, name, ...ids));
  if (mixed) throw fail("clash", `mixed active sessions hold posts inside and outside ${id}: @${mixed}`,
    { next: ["swarm agent posts @" + mixed] });

  const scope = ["*", ...chain(id).slice(0,-1), ...ids];
  const grants = db.all(`SELECT person,zone,level,until FROM granted WHERE zone IN (${scope.map(() => "?")})
    AND (until IS NULL OR until>?) ORDER BY person,zone`, ...scope, hub.now());
  const recipients = db.all("SELECT id FROM person WHERE state='open' ORDER BY id");
  const snapshot = hash("sha256", JSON.stringify({ id, isolated, zones, seats, affectedSessions, grants, recipients })).slice(0,24);
  const sum = key => zones.reduce((n,z) => n + (z[key] ?? 0), 0);
  const exposed = { entries: sum("entries"), messages: sum("messages"), recipients: recipients.length };
  return { ids, affectedSessions, pendingPosts, exposed, snapshot };
}

export function retainAdmin(hub, id, caller, source) {
  if (caller.person === "user") return;
  const person = caller.person;
  const direct = hub.tables.granted.first("WHERE person=? AND zone=? AND level=5 AND (until IS NULL OR until>?)", person, id, hub.now());
  if (direct) return;
  if (hub.ledger) throw fail("state", "a linked isolation change needs an explicit administrator grant on the zone first");
  const grant = hub.tables.granted.first("WHERE person=? AND zone=? AND level=5", person, source ?? "*");
  if (!grant || grant.until != null && grant.until <= hub.now()) throw fail("right", "the administrator grant has expired");
  const give = () => setGrant(hub, person, id, 5, grant.until, person);
  // The solo ledger still records grants and zone rows under different writers.
  if (hub.localLedger) hub.after(() => hub.tx(give));
  else give();
}

export function toggleIsolation(hub, id, isolated, { confirm = false } = {}, caller) {
  const zone = zoneOf(hub, id), target = +isolated;
  if (target === zone.isolated) return { changed: false, preview: false };
  const sources = new Map(), scope = access(hub, caller, sources);
  if (!scope.human) throw fail("person", `only a person can change isolation on ${id}`);
  if (!allows(scope, "admin", id) || !allows(scope, "admin", zone.parent ?? "*"))
    throw fail("right", `only an administrator of ${id} and its parent can change isolation`);
  const parent = limits(hub, zone.parent).isolatedBy;
  if (!isolated && parent) throw fail("state", `${id} cannot be unsealed while ancestor ${parent} is isolated`);
  const { ids, affectedSessions, pendingPosts, exposed, snapshot } = inspect(hub, id, isolated);
  if (ids.some(child => !allows(scope, "admin", child))) throw fail("right", "changing isolation requires administration of the whole subtree");
  const at = hub.now(), actor = caller.name, zh = caller?.lang === "zh";
  const next = `swarm zone set ${id} ${isolated ? "--isolated" : "--no-isolated"}`;
  const where = "zone=? AND actor=? AND target=?", key = [id, actor, target];
  if (!isolated || affectedSessions.length || pendingPosts.length || exposed.entries || exposed.messages || confirm) {
    if (!confirm) {
      hub.store.run("INSERT OR REPLACE INTO isolation_preview VALUES(?,?,?,?,?,?)", ...key, snapshot, at, at + 600_000);
      return { preview: true, changed: false, zone: id, isolated, snapshot, affectedSessions, pendingPosts, exposed,
        say: zh
          ? `隔离预览（${isolated ? "开启" : "取消"} ${id}）：将影响 ${affectedSessions.length} 个会话、${exposed.entries} 份文件、${exposed.messages} 条消息（快照 ${snapshot}）`
          : `preview isolation ${isolated ? "on" : "off"} for ${id}: ${affectedSessions.length} session(s), ${exposed.entries} entries, ${exposed.messages} messages (snapshot ${snapshot})`,
        next: [next + " --yes"] };
    }
    const saved = hub.tables.isolation_preview.first("WHERE " + where, ...key);
    if (!saved || saved.expires <= at) throw fail("state", zh
      ? `请先不带 --yes 运行 ${id} 的隔离预览（或上次预览已过期）`
      : `run isolation preview on ${id} without --yes first (or preview expired)`, { next: [next] });
    if (snapshot !== saved.snapshot) throw fail("state", zh
      ? `自预览以来，${id} 的范围、会话或内容已变化；请不带 --yes 重新预览`
      : `${id} scope, sessions or content changed since preview; run preview again without --yes`, { next: [next] });
  }
  if (isolated) for (const child of ids) retainAdmin(hub, child, caller, sources.get(id));
  const why = "isolation changed on " + id;
  for (const name of affectedSessions) {
    const s = hub.tables.session.get(name);
    if (!s || s.ended != null) continue;
    hub.modules.post.end(hub, name, { now: true, why }, actor);
    if (hub.tables.session.get(name).ended == null) hub.modules.session.close(hub, name, why, actor);
  }
  hub.store.run(`UPDATE post SET state='ended',ended=?,asks=NULL,request=NULL,wake=NULL
    WHERE zone IN (${ids.map(() => "?")}) AND state='asked'`, at, ...ids);
  for (const child of isolated ? ids : [id]) hub.tables.zone.set(child, { isolated: target });
  hub.store.run("DELETE FROM isolation_preview WHERE " + where, ...key);
  return { preview: false, changed: true, zone: id, isolated, stoppedSessions: affectedSessions,
    say: zh
      ? `${id} 现已${isolated ? "开启隔离" : "取消隔离"}；已停止 ${affectedSessions.length} 个会话并使现有视图失效`
      : `${id} is now ${isolated ? "isolated" : "non-isolated"}; stopped ${affectedSessions.length} session(s) and invalidated windows`,
    next: ["swarm zone list " + id] };
}
