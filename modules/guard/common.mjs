import { hash } from "node:crypto";
import { may } from "../../core/rights.mjs";
import { keeperFor } from "../../core/guard.mjs";
import { mask } from "../../core/scrub.mjs";

export const DAY = 86400000;
export const group = (hub, run) => hub.live.helm ? hub.live.helm.propose(run) : hub.tx(run);
export const machine = hub => (hub.ledger ?? hub.localLedger)?.name ?? hub.peer?.id ?? "here";
export const fail = (code, text) => Object.assign(new Error(text), { code, status: code === "right" ? 403 : code === "clash" ? 409 : 400 });
export const visible = (hub, caller, row) => may(hub, caller, row.zone ? "lead" : "admin", row.zone ?? "*");
export const isolated = (hub, zone) => Boolean(zone && hub.tables.zone && (hub.modules?.zone?.boundaryOf ? hub.modules.zone.boundaryOf(hub, zone) : hub.tables.zone.get(zone)?.isolated));
export const digest = value => hash("sha256", JSON.stringify(value, (_, v) =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v));

export function itemRef(hub, value, caller) {
  const id = typeof value === "number" ? String(value) : nameOf(value);
  if (/^#?\d+$/.test(id)) return "message:" + id.replace(/^#/, "");
  if (/^T\d+$/.test(id)) return "task:" + (hub.store.value("SELECT id FROM task WHERE number=?", Number(id.slice(1))) ?? id);
  if (/^R\d+$/.test(id)) return "run:" + id;
  if (/^(?:[\w.-]+:)?\/.+@\d+$/.test(id)) return "file:" + (id.startsWith("/") ? (caller.zone ?? "swarm") + ":" : "") + id;
  if (/^(?:A\d+(?:@\d+)?|(?:[\w.-]+:)?\/.+)$/.test(id)) {
    const entry = hub.modules.context.resolve(hub, id, caller);
    return "file:" + (entry.zone ?? "swarm") + ":" + entry.place + "@" + (/@(\d+)$/.exec(id)?.[1] ?? entry.version);
  }
  return id;
}

export function resolve(thing) {
  const split = thing.indexOf(":");
  if (split < 1) throw fail("content", "An item must name its keeper.");
  const key = thing.slice(split + 1);
  return { owner: keeperFor(thing.slice(0, split)), key: /^\d+$/.test(key) ? Number(key) : key };
}

export function body(hub, item) {
  if (item.kind === "act" || item.kind === "batch") return item.words;
  const { owner, key } = resolve(item.thing);
  const text = owner.text(hub, key);
  if (typeof text !== "string") return null;
  return mask(text);
}

export function scopeOf(hub, zone, scope) {
  if (scope && scope !== "public") return scope;
  const seen = new Set();
  for (let id = zone; id; ) {
    if (seen.has(id)) throw fail("broken", "A zone cannot be its own ancestor.");
    seen.add(id);
    const row = hub.tables.zone?.get(id);
    if (!row || row.isolated) return "zone:" + id;
    id = row.parent;
  }
  return "public";
}

export function count(hub, name, zone, options = {}) {
  const n = hub.store.value("INSERT INTO guard_count VALUES(?,?,?,1) ON CONFLICT(day,zone,name) DO UPDATE SET n=n+1 RETURNING n",
    Math.floor(hub.now() / DAY), zone ?? "*", name);
  hub.count("guard." + name, 1, { zone: zone ?? undefined, ...(options.private === true && { private: true }) });
  return n;
}

export function lookup(hub, id) {
  if (id && typeof id === "object") id = id.id;
  return /^G\d+$/.test(id) ? hub.tables.hold.get(Number(id.slice(1))) :
    hub.tables.hold.first("WHERE thing=? ORDER BY id DESC", "message:" + String(id).replace(/^#/, ""));
}

export const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
export const spotlight = text => Array.from(segmenter.segment(text), s => s.segment.trim()).filter(Boolean).join("·");
export const nameOf = value => typeof value === "string" ? value : value.name ?? value.id;
export const pending = item => item.state === "held" || item.state === "asking";
