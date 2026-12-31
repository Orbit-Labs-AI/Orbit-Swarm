import { randomUUID } from "node:crypto";
import { readers } from "../../core/origin.mjs";
import { local } from "../../core/rights.mjs";
import { mask } from "../../core/scrub.mjs";
import { address, screenAddress } from "./version.mjs";
import { absent, atPlace, boundary, may, recount, where } from "./read.mjs";
import { enforceRoom, personOf, withRoom } from "./room.mjs";
import { fetchUpload, head, uploadScope } from "./upload.mjs";
import { checked, typeOf } from "./write.mjs";

const idOf = word => Number(String(word).replace(/^A/, ""));
const deny = message => { throw Object.assign(new Error(message), { code: "content", status: 422 }); };
function access(hub, zone, caller, importing) {
  const vault = hub.tables.zone.get(zone);
  if (!vault || !may(hub, caller, "see", zone)) absent();
  const isolated = !!boundary(hub, zone);
  const level = importing ? isolated ? "admin" : "lead" : isolated ? "lead" : "see";
  if (!may(hub, caller, level, zone) || isolated && caller.name !== caller.person) absent();
  if (importing && vault.state !== "open") deny("the vault is closed");
  return vault;
}

export async function places(hub, id, caller = hub.access?.caller ?? local, options = {}) {
  const entry = idOf(id), a = hub.tables.artifact.get(entry);
  if (!a || !may(hub, caller, "see", a.zone)) absent();
  const ref = "file:" + where(a);
  const exposure = await readers(hub, ref, { ...options, caller });
  if (!may(hub, caller, "see", a.zone) || hub.tables.artifact.get(entry)?.fold !== a.fold) absent();
  const versions = hub.store.all(`SELECT n,digest,bytes,thin,erased FROM version WHERE entry=? AND cause IS NOT 'guard'
    AND (? IS NULL OR n=?) ORDER BY n`, entry, options.version ?? null, options.version ?? null);
  const duplicates = [], kits = new Set();
  for (const v of versions) {
    if (!v.digest) continue;
    for (const row of hub.store.all(`SELECT v.entry,v.n,a.zone,a.place FROM version v JOIN artifact a ON a.id=v.entry
      WHERE v.digest=? AND v.entry!=? AND v.cause IS NOT 'guard' AND a.gone IS NULL AND NOT coalesce(a.held,0)`, v.digest, entry)) {
      if (may(hub, caller, "see", row.zone)) duplicates.push({ entry: row.entry, version: row.n, path: where(row) });
    }
    for (const u of hub.store.all("SELECT session FROM kit_use WHERE entry=? AND n=?", entry, v.n)) {
      const s = hub.tables.session.get(u.session);
      if (s && (s.name === caller.name || may(hub, caller, "lead", s.zone))) kits.add(s.name);
    }
  }
  return { ref, entry, versions, duplicates, kits: [...kits], readers: exposure.rows, since: exposure.since, missing: exposure.missing };
}

export function erase(hub, id, n) {
  const entry = idOf(id), a = hub.tables.artifact.get(entry) ?? absent(), at = hub.now();
  const rows = hub.store.all("SELECT n,digest FROM version WHERE entry=? AND erased IS NULL AND (? IS NULL OR n=?)", entry, n ?? null, n ?? null);
  if (!rows.length) return [];
  for (const row of rows) {
    hub.store.run(`UPDATE version SET state=CASE WHEN state='beside' THEN 'declined' ELSE state END,erased=?,digest=NULL,bytes=NULL,data=NULL,why=NULL,said=NULL WHERE entry=? AND n=?`, at, entry, row.n);
    hub.store.run("DELETE FROM reading WHERE entry=? AND n=?", entry, row.n);
    hub.store.run("DELETE FROM used WHERE entry=? AND n=?", entry, row.n);
    hub.store.run("DELETE FROM kit_use WHERE entry=? AND n=?", entry, row.n);
    hub.store.run("DELETE FROM kit WHERE EXISTS (SELECT 1 FROM json_each(kit.parts) p WHERE json_extract(p.value,'$[1]')=?)", where(a) + "@" + row.n);
    if (a.version === row.n) {
      hub.store.run("DELETE FROM capture_path WHERE entry=?", entry);
      hub.tables.artifact.set(entry, { title: null, why: null, name: null, body: null, url: null, path: null, data: null,
        bytes: null, digest: null, stale: null, version: 0, gone: at });
    }
  }
  recount(hub, entry);
  hub.emit("context.dropped", { by: "hub", zone: a.zone, ref: "artifact/" + entry, data: { forgotten: true, version: n } });
  return [...new Set(rows.map(v => v.digest).filter(Boolean))];
}

const metadata = ["n", "state", "cause", "base", "other", "went", "kind", "v", "extension", "by", "at", "ended", "judge", "why", "erased", "thin", "binary"];
export async function exportVault(hub, zone, caller) {
  access(hub, zone, caller, false);
  const entries = [], objects = new Map(), release = hub.objects.hold();
  try {
    for (const a of hub.tables.artifact.all("WHERE zone=? AND era IS NULL AND version>0 AND gone IS NULL AND held IS NOT 1 ORDER BY id", zone)) {
      const history = hub.store.all("SELECT * FROM version WHERE entry=? AND cause IS NOT 'guard' ORDER BY n", a.id);
      const versions = [];
      for (const row of history) {
        const v = Object.fromEntries(metadata.map(k => [k, typeof row[k] === "string" ? mask(row[k]) : row[k]]));
        if (!row.erased && !row.thin && row.digest) {
          v.digest = row.digest;
          v.bytes = row.bytes;
          v.data = JSON.parse(row.data ?? "{}");
          if (!objects.has(v.digest)) objects.set(v.digest, { path: "objects/" + v.digest, entry: "A" + a.id,
            version: row.n, digest: "sha256:" + v.digest, bytes: v.bytes });
        }
        versions.push(v);
      }
      if (!versions.some(v => v.n === a.version && v.state === "head")) continue;
      entries.push({ place: a.place, name: mask(a.name), title: mask(a.title), version: a.version, versions });
    }
    for (const digest of objects.keys()) await hub.objects.get(digest);
    access(hub, zone, caller, false);
    for (const f of objects.values()) {
      if (!hub.store.value(`SELECT 1 FROM version v JOIN artifact a ON a.id=v.entry WHERE v.entry=? AND v.n=? AND v.digest=?
        AND v.thin IS NULL AND v.erased IS NULL AND v.cause IS NOT 'guard' AND a.zone=? AND a.gone IS NULL`, idOf(f.entry), f.version, f.digest.slice(7), zone)) absent();
    }
    return { name: zone, manifest: JSON.stringify({ format: 1, entries }), files: [...objects.values()] };
  } finally { release(); }
}

function staged(hub, caller, zone, item) {
  const digest = item?.digest?.replace(/^sha256:/, "");
  const scope = uploadScope(hub, caller, zone);
  if (!/^[a-f0-9]{64}$/.test(digest) || head(hub, scope, digest)?.bytes !== item.bytes) deny("a staged object is missing");
  return digest;
}

export async function importVault(hub, zone, archive, caller) {
  const vault = access(hub, zone, caller, true);
  if (!Array.isArray(archive?.files) || archive.files.length > 2000) deny("choose an exported vault folder");
  const files = new Map(), seen = new Set(), plans = [], holder = "call/" + randomUUID();
  let total = 0;
  for (const item of archive.files) {
    if (files.has(item.path) || !/^(?:manifest\.json|objects\/[a-f0-9]{64})$/.test(item.path)) deny("invalid object path in the archive");
    files.set(item.path, item);
  }
  const doc = files.get("manifest.json");
  if (!doc || doc.bytes > 16 * 1024 ** 2) deny("choose an archive with a bounded manifest.json");
  await fetchUpload(hub, caller, zone, doc);
  const input = JSON.parse((await hub.objects.get(staged(hub, caller, zone, doc))).toString());
  if (input.format !== 1 || !Array.isArray(input.entries)) deny("invalid vault manifest");
  try {
    for (const item of input.entries) {
      const loc = address(item.place, zone);
      if (loc.zone !== zone || loc.n || loc.part || loc.place !== item.place || loc.place.endsWith("/") || seen.has(loc.fold)
          || atPlace(hub, loc)) deny("this address is invalid or already occupied");
      screenAddress(hub, loc, caller);
      seen.add(loc.fold);
      if (loc.fold.startsWith("/kit/") && (!may(hub, caller, "admin", zone) || caller.name !== caller.person)) absent();
      if (!Array.isArray(item.versions)) deny("a history must be ordered");
      const history = [];
      for (const v of item.versions) {
        if (!Number.isSafeInteger(v.n) || v.n <= (history.at(-1)?.n ?? 0) || !Number.isSafeInteger(v.at) ||
            !["head", "beside", "taken", "declined"].includes(v.state) || !v.by || typeof v.by !== "string" || v.cause === "guard")
          deny("invalid version history");
        const type = typeOf(hub, v.kind, v.v, vault.id);
        if (vault.types?.length && !vault.types.includes(v.kind)) deny("that type is not allowed in this vault");
        if (v.erased || v.thin || v.cause === "missing") {
          if (v.digest || v.data || v.bytes) deny("an erased version cannot carry an object");
          history.push(v);
          continue;
        }
        const source = files.get("objects/" + v.digest);
        if (!source || source.bytes !== v.bytes) deny("the object digest or length differs");
        await fetchUpload(hub, caller, zone, source);
        if (staged(hub, caller, zone, source) !== v.digest) deny("the object digest or length differs");
        const body = await checked(hub, caller, { type, row: { ...loc, kind: v.kind } }, await hub.objects.get(v.digest),
          { digest: v.digest, data: v.data }, holder, 0);
        if (body.guard?.action === "hold" || body.digest !== v.digest || body.bytes !== v.bytes) deny("the guard or object check refused this version");
        total += v.bytes;
        history.push({ ...v, binary: +body.binary, data: body.data });
      }
      const current = history.find(v => v.n === item.version && v.state === "head" && v.digest);
      if (!current) deny("the archive is missing its head");
      plans.push({ item, loc, history, current });
    }
    const person = personOf(hub, caller);
    const additions = plans.flatMap(p => p.history.map(v => ({ person, bytes: v.bytes, digest: v.digest })));
    return await withRoom(hub, holder, additions, () => (caller.commit ?? (fn => hub.tx(fn)))(() => {
      const currentVault = access(hub, zone, caller, true);
      if (currentVault.epoch !== vault.epoch || currentVault.home !== vault.home) deny("the vault home changed");
      const excludeDigests = new Set(plans.flatMap(p => p.history.map(v => v.digest).filter(Boolean)));
      enforceRoom(hub, zone, total, { archive: true, person, excludeDigests });
      const entries = [];
      for (const { item, loc, history, current } of plans) {
        if (atPlace(hub, loc)) deny("the address is already occupied");
        if (loc.fold.startsWith("/kit/") && !may(hub, caller, "admin", zone)) absent();
        const machine = hub.ledger?.id ?? vault.home ?? "here";
        const id = hub.tables.artifact.add({ ...loc, machine, name: mask(item.name), title: mask(item.title), kind: current.kind, v: current.v,
          version: current.n, bytes: current.bytes, data: current.data, digest: current.digest, by: current.by,
          made: history[0].at, at: current.at, beside: history.filter(v => v.state === "beside").length });
        for (const v of history) {
          if (v.digest) staged(hub, caller, zone, files.get("objects/" + v.digest));
          const cols = metadata.map(k => '"' + k + '"').join(",");
          hub.store.run(`INSERT INTO version(entry,${cols},person,digest,bytes,data,origin) VALUES (?,${metadata.map(() => "?").join(",")},?,?,?,?,0)`,
            id, ...metadata.map(k => typeof v[k] === "string" ? mask(v[k]) : v[k] ?? null), person, v.digest ?? null, v.bytes ?? null, v.data ? JSON.stringify(v.data) : null);
        }
        hub.emit("context.changed", { ref: "artifact/" + id, zone, by: caller.name, data: { path: where(loc), version: current.n, new: true, type: current.kind } });
        entries.push(id);
      }
      return { entries, bytes: total };
    }));
  } finally { hub.objects.free(holder); }
}
