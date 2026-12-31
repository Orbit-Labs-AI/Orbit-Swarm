import { day, inline } from "../../core/object.mjs";

export function personOf(hub, caller) {
  if (!caller) return null;
  if (typeof caller === "object" && caller.person) return caller.person;
  const name = typeof caller === "string" ? caller : caller.name;
  if (!name || name === "hub") return null;
  const s = hub.tables.session?.get(name);
  return s ? (s.person || "user") : name.split("/")[0];
}

export function memberLimit(hub) {
  const gb = hub.settings?.has("memberDisk") ? hub.setting("memberDisk") : 5;
  return Number.isFinite(gb) ? Math.round(gb * 1024 ** 3) : Infinity;
}

export function versionPersonSql(hub, alias = "v") {
  const p = alias ? alias + "." : "";
  return hub.store.value("SELECT 1 FROM sqlite_schema WHERE name='session'")
    ? `coalesce(${p}person, (SELECT coalesce(s.person, 'user') FROM session s WHERE s.name=${p}"by"), ${p}"by")`
    : `coalesce(${p}person, ${p}"by")`;
}

export function memberUsed(hub, person) {
  if (!person || !hub.store.value("SELECT 1 FROM sqlite_schema WHERE name='version'")) return 0;
  return hub.store.value(`SELECT coalesce(sum(v.bytes),0) FROM version v JOIN artifact a ON a.id=v.entry
    WHERE ${versionPersonSql(hub, "v")}=? AND v.bytes IS NOT NULL AND v.erased IS NULL AND v.thin IS NULL AND (v.cause IS NOT 'guard' OR v.state='beside') AND a.gone IS NULL`, person);
}

export function memberReserved(hub, person) {
  if (!person || !hub.store.value("SELECT 1 FROM sqlite_schema WHERE name='upload'")) return 0;
  return hub.store.value("SELECT coalesce(sum(length),0) FROM upload WHERE person=? AND at>?", person, hub.now() - day);
}

export function memberStaged(hub, person, { excludeDigest, excludeWho, excludeDigests } = {}) {
  if (!person || !hub.store.value("SELECT 1 FROM sqlite_schema WHERE name='brought'")) return 0;
  const committed = hub.store.value("SELECT 1 FROM sqlite_schema WHERE name='version'")
    ? `AND NOT EXISTS (SELECT 1 FROM version v JOIN artifact a ON a.id=v.entry
        WHERE v.digest=b.digest AND ${versionPersonSql(hub, "v")}=b.person
          AND v.bytes IS NOT NULL AND v.erased IS NULL AND v.thin IS NULL AND (v.cause IS NOT 'guard' OR v.state='beside') AND a.gone IS NULL)`
    : "";
  const rows = hub.store.all(`SELECT b.digest,b.who,b.bytes FROM brought b
    WHERE b.person=? AND b.bytes IS NOT NULL AND b.at>? ${committed}`, person, hub.now() - day);
  let sum = 0;
  for (const r of rows) {
    if (excludeDigests?.has(r.digest)) continue;
    if (excludeDigest && r.digest === excludeDigest && (!excludeWho || r.who === excludeWho)) continue;
    sum += r.bytes;
  }
  return sum;
}

function full(hub) {
  const gb = hub.setting("memberDisk");
  throw Object.assign(new Error(`Your ${gb} GB of storage is full. Remove a file or ask for more space.`), { code: "full", status: 507 });
}

async function account(hub, { id, items, seen }, site) {
  if (site !== hub.ledger.name) {
    if (!hub.peer.copies().includes(site)) throw Object.assign(Error("Unknown storage writer."), { status: 403 });
    await hub.ledger.reached(seen, { ms: 5000 });
  }
  return hub.live.helm.propose(() => {
    const now = hub.now(), store = hub.store;
    store.run("DELETE FROM room_hold WHERE ends<=?", now);
    if (!items) {
      store.run("DELETE FROM room_hold WHERE site=? AND id=?", site, id);
      return true;
    }
    for (const { person, bytes, digests = [] } of items) {
      const held = store.value(`SELECT coalesce(sum(h.bytes),0) FROM room_hold h WHERE h.person=? AND NOT (h.site=? AND h.id=?) AND
        (h.digest IS NULL OR h.digest NOT IN (SELECT value FROM json_each(?)) AND NOT EXISTS (
          SELECT 1 FROM version v JOIN artifact a ON a.id=v.entry WHERE v.digest=h.digest
          AND v.person=h.person AND a.gone IS NULL AND v.thin IS NULL AND v.erased IS NULL
          AND (v.cause IS NOT 'guard' OR v.state='beside')))`, person, site, id, JSON.stringify(digests));
      if (!Number.isSafeInteger(bytes) || bytes < 0 || memberUsed(hub, person) + held + bytes > memberLimit(hub)) return false;
    }
    for (const { person, bytes, staged } of items)
      store.run("INSERT OR REPLACE INTO room_hold VALUES (?,?,?,?,?,?)", site, id, person, bytes, staged ?? null, now + day);
    return true;
  });
}

export function joinRoom(hub) {
  hub.peer.handle("context.room", (request, site) => account(hub, request, site));
}

const ownerOnly = items => Array.isArray(items) && items.length > 0 && items.every(item => item.person === "user");
const offline = error => error?.code === "away" || error?.status === 503 || /offline|closed|not connected|no link/i.test(error?.message ?? "");

export async function reserveRoom(hub, id, items) {
  if (!hub.live.helm || items?.length === 0) return false;
  const leader = hub.live.helm.lead();
  const reachable = leader && (leader === hub.ledger.name || hub.peer?.links.has(leader));
  if (!reachable) {
    if (ownerOnly(items)) return false;
    throw Object.assign(Error("Reconnect to the leader to reserve storage."), { code: "away", status: 503 });
  }
  const request = { id, items, seen: hub.ledger.vector() };
  let granted;
  try {
    granted = leader === hub.ledger.name ? await account(hub, request, leader) :
      await hub.peer.request(leader, "context.room", request, 10000);
  } catch (error) {
    if (ownerOnly(items) && offline(error)) return false;
    throw error;
  }
  if (!granted) full(hub);
  return true;
}

export async function releaseRoom(hub, id) {
  if (!hub.live.helm) return;
  try {
    await reserveRoom(hub, id, null);
  } catch (error) {
    hub.fault("releasing the storage reservation", error);
  }
}

export async function withRoom(hub, id, additions, run) {
  if (!hub.live.helm) return run();
  const items = new Map();
  for (const { person, bytes, digest } of additions) {
    if (!person || person === "hub" || !bytes) continue;
    if (!items.has(person)) items.set(person, { person, bytes: 0, digests: [] });
    const item = items.get(person);
    item.bytes += bytes;
    if (digest) item.digests.push(digest);
  }
  if (!items.size) return run();
  const held = await reserveRoom(hub, id, [...items.values()]);
  try { return await run(); }
  finally { if (held) await releaseRoom(hub, id); }
}

export function enforceRoom(hub, zone, added, { entry, base, archive = false, person, memberAdded = added, restoredBy, excludeDigest, excludeDigests } = {}) {
  const { store } = hub, vault = zone && hub.tables.zone.get(zone);
  const quota = vault?.room != null ? vault.room * 1024 ** 2 : hub.settings.has("vaultRoom") ? hub.setting("vaultRoom") : 2 * 1024 ** 3;
  let total = added + store.value(`SELECT coalesce(sum(v.bytes),0) FROM version v JOIN artifact a ON a.id=v.entry
    WHERE a.zone IS ? AND v.thin IS NULL AND v.erased IS NULL`, zone);
  if (!archive && (total > quota || vault?.old != null)) {
    const before = vault?.old != null ? hub.now() - vault.old * day : null;
    const candidates = store.all(`SELECT v.entry,v.n,v.bytes,EXISTS(SELECT 1 FROM version newer
      WHERE newer.entry=v.entry AND newer.state='head' AND (coalesce(newer.ended,newer.at),newer.n)>(coalesce(v.ended,v.at),v.n)
      AND coalesce(newer.ended,newer.at)<?) expired
      FROM version v JOIN artifact a ON a.id=v.entry WHERE a.zone IS ? AND v.bytes>? AND v.n!=a.version
      AND v.thin IS NULL AND v.erased IS NULL AND v.state!='beside' AND NOT (v.entry IS ? AND v.n IS ?)
      AND NOT EXISTS(SELECT 1 FROM pin WHERE digest=v.digest AND (until IS NULL OR until>?))
      AND NOT EXISTS(SELECT 1 FROM version p WHERE p.entry=v.entry AND ((p.state='beside' AND v.n IN (p.base,p.other)) OR
        (p.n=a.version AND p.share<100 AND p.previous=v.n)))
      AND NOT EXISTS(SELECT 1 FROM kit_use WHERE entry=v.entry AND n=v.n)
      ORDER BY v.bytes DESC,v.entry,v.n`, before, zone, inline, entry ?? null, base ?? null, hub.now());
    for (const v of candidates) {
      if (total <= quota && !v.expired) continue;
      store.run("UPDATE version SET thin=? WHERE entry=? AND n=?", hub.now(), v.entry, v.n);
      total -= v.bytes;
    }
  }
  if (total > quota) throw Object.assign(new Error("the vault is full; remove a large file or raise its quota"), { code: "full", status: 507 });
  const additions = new Map();
  if (person && memberAdded > 0) additions.set(person, memberAdded);
  for (const { who, bytes } of restoredBy ?? []) {
    if (who && who !== "hub" && bytes > 0) additions.set(who, (additions.get(who) ?? 0) + bytes);
  }
  if (additions.size) {
    const limit = memberLimit(hub);
    for (const [who, extra] of additions) {
      const staged = memberStaged(hub, who, who === person ? { excludeDigest, excludeDigests } : {});
      if (memberUsed(hub, who) + memberReserved(hub, who) + staged + extra > limit)
        full(hub);
    }
  }
}
