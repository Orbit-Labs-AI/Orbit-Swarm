import { fail } from "../core/answer.mjs";
import { compile } from "../core/rule.mjs";
import { closing, withdraw } from "./dispatch/loan.mjs";
import { may, need } from "../core/rights.mjs";
import { amounts, filtered, here, owned, owner, remoteId } from "./resource.mjs";
import { reconsider } from "./dispatch/lease.mjs";

const visible = "[by] IN (SELECT name FROM me) OR whom IN (SELECT '@' || name FROM me) OR whom IN (SELECT zone FROM reach) OR (whom='*' AND (SELECT count(zone) FROM reach) > 0)";
const keys = ["cores", "memory", "jobs", "disk", "gpu", "ports"];
const scope = (hub, row) => hub.access ? hub.access.caller.person : row?.person ?? owner(hub);
const personal = (_args, caller) => ({ person: caller.person });

async function validateLend(hub, { whom }) {
  const client = hub.live.memberClient;
  if (!client || whom === "*" || whom === "@user") return;
  if (!client.online) fail("away", "the member line is offline");
  if (whom.startsWith("@")) {
    try { await client.request("read", { read: "person", args: { id: whom.slice(1) } }); }
    catch { fail("missing", "no such person or zone"); }
    return { validWhom: true };
  }
  const zones = await client.request("read", { read: "zones", args: {} });
  const list = Array.isArray(zones) ? zones : zones?.rows ?? [];
  if (!list.some(z => z.id === whom)) fail("missing", "no such person or zone");
  return { validWhom: true };
}

function lend(hub, { id, whom, most, hours, ends, yes }, caller, verified) {
  if (caller.trust !== "own" || caller.proof !== "terminal" || caller.end && caller.end !== here(hub))
    fail("right", "only this machine's keyboard can lend it");
  const resource = owned(hub, id, caller);
  const account = resource.kind === "account";
  if (account && !yes) fail("usage", "many providers prohibit sharing; check the terms and confirm with --yes");
  const limits = amounts(most, resource, [...Object.keys(resource.have), ...(account ? ["tokens", "dollars"] : [])]);
  if (account && (!limits.tokens || !limits.jobs)) fail("usage", "give jobs and tokens per day");
  if (!Object.values(limits).some(n => n > 0) || keys.some(k => limits[k] > resource.have[k])) fail("usage", "invalid share limit");
  const at = Math.max(hub.now(), (hub.live.shareFloor ?? 0) + 1);
  closing(hours, at);
  if (ends != null && ends <= at) fail("usage", "share already ended");
  if (!verified?.validWhom && whom !== "*" && !(whom.startsWith("@") ? whom === "@user" || hub.tables.person.get(whom.slice(1)) : hub.tables.zone.get(whom)))
    fail("missing", "no such person or zone");
  const row = { resource: id, whom, most: limits, available: limits, hours, until: ends, at, by: caller.name };
  const old = hub.tables.share.first("WHERE resource=? AND whom=?", id, whom);
  if (old) fail("clash", "drop the previous share first");
  const key = hub.tables.share.add(row);
  hub.emit("share.added", { by: caller.name, ref: "share/" + key, data: { resource: id, whom, most: limits, until: ends } });
  if (ends) expireAt(hub, key, ends);
  return { id: key, say: "lent " + remoteId(hub, id) + " to " + whom };
}

function expireAt(hub, id, at) {
  hub.at("share/" + id, at, () => hub.tx(() => {
    const row = hub.tables.share.get(id);
    if (row && row.until <= hub.now()) revoke(hub, row, false, "ended");
  }));
}

function revoke(hub, row, now, why) {
  withdraw(hub, row, now, why);
  reconsider(hub);
  if (hub.live.memberClient?.online) hub.after(() => hub.live.memberClient?.syncState().catch(() => {}));
  return { id: row.id, say: "stopped lending " + remoteId(hub, row.resource) };
}

const offerFields = ["model", "family", "account", "machine", "harness", "effort"];
function matchesOffer(offer, want) {
  if (offerFields.some(k => offer[k] === want)) return true;
  if (offer.id === want) return true;
  if (offer.account && offer.model && offer.account + "/" + offer.model === want) return true;
  return typeof offer.id === "string" && offer.id.includes("/") && offer.id.split("/").at(-1) === want;
}
const facts = ["kind", "type", "tags", "size", "class", "zone", "priority", "person"];

function rule(text, fields) {
  let r;
  try { r = compile(text, { gives: "flag" }); }
  catch (error) { fail("usage", "{why}", { why: error.message }); }
  for (const name of r.names.keys()) if (!fields.includes(name)) fail("usage", "not a preference field: " + name);
  return r;
}

function prefer(hub, { when, only, first, never, why, zone, ends, anyway }, caller, blockedBy) {
  need(hub, caller, zone ? "lead" : "own", zone ?? { person: caller.person ?? caller.name });
  const modes = Object.entries({ only, first, never }).filter(([,v]) => v);
  if (modes.length !== 1 || !why?.trim()) fail("usage", "give one of --only, --first, --never and a reason");
  const [[mode, offer]] = modes;
  rule(when, facts);
  if (!/^[\w./-]+$/.test(offer)) rule(offer, offerFields.map(k => "offer." + k));
  const id = hub.tables.prefer.add({ zone, when, mode, offer, why, until: ends,
    person: caller.person ?? caller.name, by: caller.name, at: hub.now() });
  if (!anyway && mode !== "first") {
    const blocked = blockedBy(hub, id, caller);
    if (blocked.length) fail("state", "This rule would stop " + blocked.join(", ") + "; change it or confirm with --anyway.");
  }
  hub.emit("prefer.added", { ref: "prefer/" + id, zone, by: caller.name, data: { mode } });
  return { id, say: "preference " + id + " recorded" };
}

function preference(hub, claim, offer, ignore) {
  const rows = hub.tables.prefer.all("WHERE until IS NULL OR until>? ORDER BY id DESC", hub.now());
  const zones = new Set();
  let zone = claim.zone;
  while (zone && !zones.has(zone)) { zones.add(zone); zone = hub.tables.zone.get(zone)?.parent; }
  zones.add(null);
  let only, first;
  for (const place of zones) for (const row of rows) {
    if (row.id === ignore || row.zone !== place || !place && row.person !== claim.person ||
        row.mode !== "never" && claim.agent?.model || rule(row.when, facts).run(claim) !== true) continue;
    const yes = /^[\w./-]+$/.test(row.offer) ? matchesOffer(offer, row.offer)
      : rule(row.offer, offerFields.map(k => "offer." + k)).run({ offer }) === true;
    const match = { by: row.id, preferenceAt: row.at };
    if (row.mode === "never" && yes) return { ...match, forbidden: true };
    if (row.mode === "only") only ??= { ...match, forbidden: !yes };
    if (row.mode === "first") first ??= { ...match, forbidden: false, penalty: yes ? 1 : 1.5 };
  }
  return only ? { ...only, penalty: first?.penalty ?? 1 } : first ?? { forbidden: false };
}

function preferences(w, args, view) {
  const entries = w.access || view?.owner ? w.tables.prefer.all("ORDER BY id").filter(p => !args.zone || p.zone === args.zone) : [];
  const result = filtered(entries, args);
  if (!result.rows.length) return result;
  const totals = w.store.all(`SELECT json_extract(data,'$.preference') AS id, json_extract(data,'$.preferenceAt') AS created,
    count(*) AS uses, sum(json_extract(data,'$.extraDollars')) AS extraDollars
    FROM event WHERE kind='dispatch.chosen' AND json_extract(data,'$.preference') IS NOT NULL GROUP BY 1,2`);
  for (const row of result.rows) {
    const found = totals.find(t => t.id === row.id && t.created === row.at);
    row.uses = found?.uses ?? 0;
    row.extraDollars = found?.extraDollars ?? null;
  }
  return result;
}

export function preferenceVerbs(blockedBy) {
  return {
    "prefer.add": { at: "lead", say: "choose who may work on matching tasks", right: "own", place: personal,
      args: "<when:rule> --only:text --first:text --never:text --why!:text --anyway? --zone:zone --ends:time",
      eg: ["swarm prefer add 'priority == 1' --only blue --why review"], run: (hub, args, caller) => prefer(hub, args, caller, blockedBy) },
    "prefer.drop": { at: "lead", say: "remove a preference", right: "own", place: personal, args: "<id:int>", eg: ["swarm prefer drop 4"],
      run(hub, { id }, caller) {
        const row = hub.tables.prefer.get(id);
        if (!row || (row.zone ? !may(hub, caller, "see", row.zone) : !may(hub, caller, "own", row)))
          fail("missing", "no such preference");
        if (row.zone) need(hub, caller, "lead", row.zone);
        hub.tables.prefer.drop(id);
        hub.emit("prefer.dropped", { ref: "prefer/" + id, zone: row.zone, by: caller.name });
        return { id, say: "preference removed" };
      } }
  };
}

export const share = {
  name: "share", skill: "swarm-resource", needs: ["resource", "zone"], preference,
  sql: `CREATE TABLE IF NOT EXISTS share (id INTEGER PRIMARY KEY AUTOINCREMENT, resource TEXT NOT NULL,
    whom TEXT NOT NULL, most TEXT NOT NULL, available TEXT, hours TEXT, until INTEGER, spent TEXT, [by] TEXT NOT NULL,
    at INTEGER NOT NULL, UNIQUE(resource, whom));
    CREATE TABLE IF NOT EXISTS prefer (id INTEGER PRIMARY KEY, zone TEXT, person TEXT NOT NULL, [when] TEXT NOT NULL,
    mode TEXT NOT NULL, offer TEXT NOT NULL, why TEXT NOT NULL, [by] TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER);`,
  tables: {
    share: { json: ["most", "available", "spent"], sees: visible, hides: { spent: "[by] IN (SELECT name FROM me)" } },
    prefer: { writer: "group", sees: "person IN (SELECT name FROM me) OR zone IN (SELECT zone FROM reach)" }
  },
  events: Object.fromEntries(["share.added","share.dropped","share.ended","prefer.added","prefer.dropped"]
    .map(kind => [kind, { keep: "ever", local: kind.startsWith("share.") }])),
  verbs: {
    "share.add": { at: "here", say: "lend a local resource within a limit", right: "own", final: true,
      about: { most: "Maximum capacity of the resource to lend", hours: 'Allowed local hours window (for example "22:00-07:00")' },
      args: "<id:resource> <whom:address> --most!:text --hours:text --ends:time --yes?",
      eg: ["swarm share add studio core --most cores=4,memory=8"], validate: validateLend, run: lend },
    "share.drop": { at: "here", say: "stop lending", right: "own", args: "<id:resource> <whom:address> --now?",
      eg: ["swarm share drop here core"], run(hub, { id, whom, now }, caller) {
        const person = caller.person ?? caller.name;
        const row = hub.tables.resource.get(id);
        if (caller.name !== person || !row || row.person !== person)
          fail("right", "only the owner of this resource may change it");
        const s = hub.tables.share.first("WHERE resource=? AND whom=?", id, whom);
        if (!s) fail("missing", "no such share");
        if (row.node !== here(hub) || now && hub.tables.node_line?.get(1)) {
          const at = Math.max(hub.now(), s.at ?? 0);
          hub.store.run("INSERT OR REPLACE INTO share_revoked(resource,whom,at,immediate) VALUES(?,?,?,?)", id, whom, at, now ? 1 : 0);
          if (row.node === here(hub)) hub.live.shareFloor = Math.max(hub.live.shareFloor ?? 0, at);
        }
        return revoke(hub, s, now, "dropped");
      } }
  },
  reads: {
    shares: { command: "share.list", args: "FILTERS", right: "see", say: "what is lent and what remains", eg: ["swarm share list"],
      row: s => [s.id, s.resource, s.whom, Object.entries(s.most).map(([k,v]) => k + "=" + v).join(","), s.hours ?? ""],
      run(w, args, view) {
        const rows = [];
        const me = scope(w, view);
        for (const s of w.tables.share.all("ORDER BY id")) {
          if (!w.access && !view?.owner) continue;
          const r = w.tables.resource.get(s.resource);
          if (!r || args.zone && r.zone !== args.zone && s.whom !== args.zone) continue;
          rows.push({ ...s, ...(!w.access && s.by !== me ? { spent: null } : {}), node: r.node, kind: r.kind });
        }
        return filtered(rows, args);
      } },
    preferences: { command: "prefer.list", args: "FILTERS", right: "see", say: "rules for choosing who does what", eg: ["swarm prefer list"],
      row: p => [p.id, p.zone ?? p.person, p.when, p.mode, p.offer, p.why, p.uses + (p.uses === 1 ? " use" : " uses"),
        p.extraDollars == null ? "cost unknown" : "estimated difference USD " + p.extraDollars.toFixed(2)],
      run: preferences }
  },
  start(hub) {
    for (const row of hub.tables.share.all("WHERE until IS NOT NULL")) expireAt(hub, row.id, row.until);
  }
};
