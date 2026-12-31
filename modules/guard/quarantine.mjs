import { may } from "../../core/rights.mjs";
import { digest, fail, isolated, machine, nameOf } from "./common.mjs";

function matches(who, by, source) {
  if (who.startsWith("@")) return by === who.slice(1) || by?.startsWith(who.slice(1) + "/");
  if (who.includes(":")) return source === who || source?.startsWith(who + "#") || source?.startsWith(who + "/");
  return by === who;
}

export function quarantined(hub, by, source) {
  return hub.store.all("SELECT who FROM quarantine WHERE lifted IS NULL AND (ends IS NULL OR ends>?)", hub.now())
    .some(r => matches(r.who, by, source));
}

export function listHeld(hub, { zone, machine: node, since, until, outside, limit = 60 } = {}, caller) {
  return hub.store.all(
    "SELECT who,hub,zone,by,at,why,ends FROM quarantine WHERE lifted IS NULL AND (ends IS NULL OR ends>?) ORDER BY at DESC",
    hub.now()
  ).filter(row => (!zone || row.zone === zone) && (!node || row.hub === node) && (!outside || !isolated(hub, row.zone)) &&
    (since == null || row.at >= since) && (until == null || row.at <= until) &&
    (row.zone ? may(hub, caller, "lead", row.zone) : may(hub, caller, "admin", "*")))
    .slice(0, limit)
    .map(({ who, zone, by, at, why, ends }) => ({ who, zone, by, at, why, ends }));
}

export function heldWords(rows) {
  return rows.map(r => [r.who, r.zone ?? "*", r.by, r.why].filter(Boolean).join("  ")).join("\n") || "No sources are held.";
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
