import { may } from "../../core/rights.mjs";
import { clock } from "../../core/text.mjs";
import { DAY, digest, fail, isolated, machine, nameOf } from "./common.mjs";

const HOUR = DAY / 24;
export const RATE_LIMIT = 3;
export const FULL_LIMIT = 20;
const PENDING = new Set(["held", "asking"]);

function matches(who, by, source) {
  if (who.startsWith("@")) return by === who.slice(1) || by?.startsWith(who.slice(1) + "/");
  if (who.includes(":")) return source === who || source?.startsWith(who + "#") || source?.startsWith(who + "/");
  return by === who;
}

export function quarantined(hub, by, source) {
  return hub.store.all("SELECT who FROM quarantine WHERE lifted IS NULL AND (ends IS NULL OR ends>?)", hub.now())
    .some(r => matches(r.who, by, source));
}

export function rateStatus(hub, scope, key, now = hub.now()) {
  const rows = hub.tables.hold.all(
    "WHERE hub=? AND scope=? AND kind='text' AND coalesce(source,by)=? AND (at>? OR state IN ('held','asking')) ORDER BY at DESC",
    machine(hub), scope, key, now - HOUR
  );
  const pending = rows.filter(r => PENDING.has(r.state));
  if (pending.length >= FULL_LIMIT) {
    return { kind: "full", count: pending.length, at: pending[0].at, ends: null };
  }
  const recent = rows.filter(r => r.at > now - HOUR);
  if (recent.length >= RATE_LIMIT) {
    return { kind: "rate", count: recent.length, at: recent[0].at, ends: recent[RATE_LIMIT - 1].at + HOUR };
  }
  return null;
}

function sourceLabel(hub, by, source) {
  if (source) return source;
  if (!by) return "outside";
  if (by === "user" || hub.tables.person?.get(by)) return "@" + by;
  return by;
}

function autoHolds(hub, { zone, machine: node, since, until, outside } = {}, caller) {
  const now = hub.now();
  const rows = hub.store.all(
    "SELECT hub,scope,zone,by,source,state,at FROM hold WHERE kind='text' AND (at>? OR state IN ('held','asking')) ORDER BY at DESC",
    now - HOUR
  );
  const groups = new Map();
  for (const row of rows) {
    const key = row.source || row.by || "outside";
    const id = row.hub + "\0" + row.scope + "\0" + key;
    let group = groups.get(id);
    if (!group) {
      group = { hub: row.hub, scope: row.scope, zone: row.zone ?? null, by: row.by, source: row.source, pending: [], recent: [] };
      groups.set(id, group);
    }
    if (PENDING.has(row.state)) group.pending.push(row);
    if (row.at > now - HOUR) group.recent.push(row);
  }
  const active = [];
  for (const g of groups.values()) {
    const full = g.pending.length >= FULL_LIMIT;
    const rate = !full && g.recent.length >= RATE_LIMIT;
    if (!full && !rate) continue;
    const kind = full ? "full" : "rate";
    const count = full ? g.pending.length : g.recent.length;
    const at = full ? g.pending[0].at : g.recent[0].at;
    const ends = rate ? g.recent[RATE_LIMIT - 1].at + HOUR : null;
    if (zone && g.zone !== zone) continue;
    if (node && g.hub !== node) continue;
    if (outside && isolated(hub, g.zone)) continue;
    if (since != null && at < since) continue;
    if (until != null && at > until) continue;
    if (!(g.zone ? may(hub, caller, "lead", g.zone) : may(hub, caller, "admin", "*"))) continue;
    const who = sourceLabel(hub, g.by, g.source);
    const why = full
      ? `automatic hold: ${count} texts waiting for review (swarm guard list)`
      : `automatic rate hold: ${count} texts held in the last hour (swarm guard list)`;
    active.push({ who, zone: g.zone, by: "guard", at, why, ends, kind, count });
  }
  return active;
}

export function listHeld(hub, filters = {}, caller) {
  const { zone, machine: node, since, until, outside, limit = 60 } = filters;
  const manual = hub.store.all(
    "SELECT who,hub,zone,by,at,why,ends FROM quarantine WHERE lifted IS NULL AND (ends IS NULL OR ends>?) ORDER BY at DESC",
    hub.now()
  ).filter(row => (!zone || row.zone === zone) && (!node || row.hub === node) && (!outside || !isolated(hub, row.zone)) &&
    (since == null || row.at >= since) && (until == null || row.at <= until) &&
    (row.zone ? may(hub, caller, "lead", row.zone) : may(hub, caller, "admin", "*")))
    .map(({ who, zone: z, by, at, why, ends }) => ({ who, zone: z, by, at, why, ends }));
  const automatic = autoHolds(hub, filters, caller);
  return [...manual, ...automatic].sort((a, b) => b.at - a.at).slice(0, limit);
}

export function heldWords(rows, lang) {
  const zh = lang === "zh";
  if (!rows.length) return zh ? "当前没有被扣留的发送者或来源。查看被拦案件（G…）请运行：swarm guard list" : "No held senders/sources. For held review cases (G…), run: swarm guard list";
  return rows.map(r => {
    const why = zh && r.kind === "rate"
      ? `自动限流扣留：过去一小时内已有 ${r.count ?? RATE_LIMIT} 段文字被扣留（可用 swarm guard list 审核）`
      : zh && r.kind === "full"
        ? `自动扣留：已有 ${r.count ?? FULL_LIMIT} 段文字等待审核（可用 swarm guard list 审核）`
        : r.why;
    const until = r.ends ? (zh ? "至 " : "until ") + clock(r.ends) : null;
    return [r.who, r.zone ?? "*", r.by, why, until].filter(Boolean).join("  ");
  }).join("\n");
}

export function quarantine(hub, { who, why, ends }, caller, free = false) {
  who = nameOf(who);
  const external = /^(?:github|web|server|run):\S+$/.test(who);
  const member = /^@[\w.-]+$/.test(who);
  const zone = member || external ? null : hub.tables.session?.get(who)?.zone;
  if (zone === undefined) throw fail("content", "There is no such source.");
  if (!may(hub, caller, zone ? "lead" : "admin", zone ?? "*")) throw fail("right", "There is no such source.");
  const now = hub.now(), here = machine(hub);
  if (free) {
    const rows = hub.store.all("SELECT * FROM quarantine WHERE who=? AND lifted IS NULL AND (ends IS NULL OR ends>?)", who, now);
    for (const row of rows) {
      if (caller.intent?.quarantine && (row.hub !== here || row.at !== caller.intent.at)) continue;
      if (row.zone !== zone && !may(hub, caller, "admin", "*")) throw fail("right", "There is no such source.");
      if (row.hub === here) lift(hub, row, caller.name);
      else {
        const { name, person, role, end } = caller;
        const key = digest(["guard.free", row.hub, row.at, who, name]);
        hub.order("guard.free", { key, by: name, data: { home: row.hub, at: row.at, who, why, end, caller: { name, person, role } } });
      }
    }
    return { who, free: !quarantined(hub, who.startsWith("@") ? who.slice(1) : who, who), pending: rows.filter(r => r.hub !== here).map(r => r.hub) };
  }
  if (ends != null && ends <= now) throw fail("content", "The end must still be ahead.");
  const last = hub.store.value("SELECT max(at) FROM quarantine WHERE who=? AND hub=?", who, here);
  const at = last == null ? now : Math.max(now, last + 1);
  hub.store.run("INSERT INTO quarantine(who,hub,at,zone,by,why,ends) VALUES(?,?,?,?,?,?,?)",
    who, here, at, zone, caller.name, why, ends ?? null);
  hub.emit("guard.quarantined", { zone, by: caller.name, data: { who, ends } });
  return { who, zone, at, ends };
}

export function sendFree(hub, { key, data }) {
  const { home, at, who, why, end, caller } = data;
  const intent = { quarantine: home, at };
  const ledger = hub.ledger;
  if (!ledger || !hub.peer?.own?.generation) throw fail("away", "The originating hub is not available.");
  return ledger.calls.send(home, { ...hub.peer.own.generation, seen: ledger.vector(),
    caller: { ...caller, intent }, base: intent, who: caller.name, device: end ?? machine(hub),
    key, verb: "guard.free", args: { args: { who, why } } });
}

export function lift(hub, row, by = "hub") {
  if (row.hub !== machine(hub) || by === "hub" && (row.ends == null || row.ends > hub.now())) return;
  const result = hub.store.run("UPDATE quarantine SET lifted=?, lifter=? WHERE who=? AND hub=? AND at=? AND lifted IS NULL",
    hub.now(), by, row.who, row.hub, row.at);
  if (result.changes) hub.emit("guard.freed", { zone: row.zone, by, data: { who: row.who } });
}
