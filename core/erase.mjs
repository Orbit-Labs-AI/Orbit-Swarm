import path from "node:path";
import { digest } from "./call.mjs";
import { readers } from "./origin.mjs";
import { deviceWrite, fail, need, peerPerson, through } from "./rights.mjs";
import { clearRow, emptyDigest, erasureScope, scrubCopies, targetOf, zoneContents } from "./erasure.mjs";
import { forgetObjects } from "./object-sweep.mjs";
import { createBackupKeyStore, propagateErasure } from "./backup.mjs";

export const wipeSQL = `
  CREATE TABLE IF NOT EXISTS wipe (id TEXT PRIMARY KEY, ref TEXT NOT NULL, zone TEXT, hub TEXT NOT NULL,
    seq INTEGER NOT NULL, at INTEGER NOT NULL, digests TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS wipe_by_writer ON wipe(hub,seq);
  CREATE INDEX IF NOT EXISTS wipe_ref ON wipe(ref);
  CREATE TABLE IF NOT EXISTS wipe_done (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS wipe_need (hub TEXT PRIMARY KEY, seq INTEGER NOT NULL);
`;
const here = h => h.ledger?.name ?? "here";
const missing = () => fail(404, "there is no such item");
const expired = () => fail(409, "preview this exact item again before erasing it");
function home(hub, name, row) {
  const ledger = hub.ledger ?? hub.localLedger;
  const writer = ledger?.writer(name, row);
  if (writer && (hub.ledger || writer === ledger.group)) return writer;
  return here(hub);
}
const timer = "finish erasures";

function reference({ kind, id, row }) {
  if (kind === "file") {
    const match = /^A(\d+)(?:@(\d+))?$/.exec(id);
    if (!match || !row.id) throw missing();
    return "artifact/" + match[1] + (match[2] ? "@" + match[2] : "");
  }
  return (kind === "agent" ? "session" : kind) + "/" + id;
}

function plan(hub, caller, ref) {
  const w = through(hub, caller), first = targetOf(ref);
  const root = w.tables[first.kind]?.get(first.id);
  if (!root) throw missing();
  const zone = first.kind === "zone" ? first.id : root.zone;
  need(hub, caller, first.kind === "zone" ? "admin" : "lead", zone ?? "*");
  const refs = [ref];
  if (first.kind === "zone") {
    const zones = hub.store.all(`WITH RECURSIVE tree(id) AS (SELECT ? UNION
      SELECT z.id FROM zone z JOIN tree ON tree.id=z.parent WHERE NOT coalesce(z.isolated,0))
      SELECT id FROM tree ORDER BY id`, zone);
    for (const { id } of zones) {
      if (id !== zone) refs.push("zone/" + id);
      for (const kind of zoneContents) {
        const table = hub.tables[kind];
        if (!table) continue;
        const scope = kind === "standing" ? "place" : "zone";
        for (const row of table.all("WHERE " + scope + "=?", id)) refs.push(kind + "/" + table.identity(row));
      }
    }
  }
  if (first.kind !== "zone" && hub.tables.hold) {
    for (const hold of hub.tables.hold.all("WHERE zone IS ? AND (thing=? OR (?='session' AND [by]=?))", zone, first.base, first.kind, first.id))
      refs.push("hold/" + hold.id);
  }
  const roots = Object.values(hub.modules).flatMap(m => m.digests ?? []).map(column => column.split("."));
  return refs.map(value => {
    const target = targetOf(value), { kind, id, version } = target;
    const row = hub.tables[kind]?.byIdentity(id);
    if (!row) throw missing();
    const visible = w === hub || !!w.tables[kind].byIdentity(id);
    const versions = kind === "artifact" ? hub.store.all("SELECT n,digest,erased FROM version WHERE entry=? AND (? IS NULL OR n=?) ORDER BY n", id, version, version) : [];
    if (version && !versions.some(r => r.erased == null)) throw missing();
    const files = versions.map(r => r.digest);
    for (const [table, key] of roots) if (kind === table) files.push(row[key]);
    if (kind === "run") files.push(...Object.values(row.kept ?? {}));
    if (kind === "artifact" && !version) files.push(row.digest);
    const contents = new Set(files.filter(d => typeof d === "string" && /^[a-f0-9]{64}$/.test(d) && d !== emptyDigest));
    for (const hash of contents) for (const part of hub.objects.parts(hash)) if (part.digest !== emptyDigest) contents.add(part.digest);
    const digests = [...contents];
    return { ref: target.ref, zone: kind === "zone" ? row.id : kind === "standing" ? row.place : row.zone, visible, writer: home(hub, kind, row), digests, stamp: digest([target.ref, row, versions]) };
  });
}

async function preview(hub, caller, items, ref) {
  const locations = { events: 0, files: 0, translations: 0, indexed: 0, kits: [], duplicates: [] };
  const known = new Set(), missing = new Set();
  let since = 0;
  for (const item of items) {
    const { target, locations: found } = erasureScope(hub.store, item.ref);
    locations.events += found.events;
    locations.translations += found.translations;
    locations.indexed += +found.indexed;
    const file = target.kind === "artifact";
    const trail = file ? await hub.modules.context.places(hub, target.id, caller, { version: target.version })
      : await readers(hub, target.kind + ":" + target.id, { caller });
    if (file) {
      locations.files += trail.versions.length;
      locations.kits.push(...trail.kits);
      locations.duplicates.push(...trail.duplicates);
    }
    for (const row of trail.readers ?? trail.rows) known.add(row.reader ?? row.session);
    for (const name of trail.missing) missing.add(name);
    since = Math.max(since, trail.since);
  }
  return { preview: true, ref, items: items.length, locations, readers: [...known].filter(Boolean), since,
    missing: [...missing], peers: copies(hub),
    say: "Check the listed copies, then repeat with --yes. Original backups, exports and external conversations may still contain it. Rotate any exposed key." };
}

function copies(hub) {
  return (hub.peer?.copies?.() ?? []).filter(name => name !== here(hub));
}

function wipe(hub, item, by) {
  const { ref, zone, digests } = item, { store } = hub;
  const scope = erasureScope(store, ref), { kind, id, version } = scope.target;
  scrubCopies(store, scope, digests);
  if (kind === "message") hub.modules.message.erase(hub, id, "erased");
  else if (kind === "artifact") {
    hub.modules.context.erase(hub, id, version);
    if (!version && !hub.tables.artifact.get(id).gone) clearRow(store, scope, { version: 0, gone: hub.now(), digest: null, bytes: null });
  }
  else if (kind === "notice") hub.tables.notice.set(id, { title: "", why: "", body: {}, data: {}, answers: [], trail: [],
    detail: null, queued: null, state: "gone", changed: hub.now(), wake: null });
  else clearRow(store, scope);
  const ledger = hub.ledger ?? hub.localLedger;
  const writer = item.writer, seq = ledger ? ledger.seq(writer === here(hub) ? ledger.name : writer) + 1 : hub.seq + 1;
  const row = { id: digest([writer, ref, seq, item.stamp]), hub: writer, zone, ref, digests, at: hub.now(), seq };
  hub.tables.wipe.add(row);
  hub.emit("member.erased", { ref, zone, by, class: "access", data: { ref } });
  hub.touch(scope.target.base);
  return row;
}

async function finish(hub) {
  const { store, tables } = hub;
  const stateDir = store.file !== ":memory:" && path.dirname(store.file);
  const backupTo = hub.settings.has("backupTo") && hub.setting("backupTo");
  const keyStore = stateDir && backupTo ? createBackupKeyStore({ stateDir }) : undefined;
  const unfinished = new Set();
  for (const row of tables.wipe.all("WHERE NOT EXISTS (SELECT 1 FROM wipe_done WHERE id=wipe.id) ORDER BY at")) {
    if (hub.closing) break;
    const pending = new Set();
    if (stateDir) {
      const result = await propagateErasure({ ...row, stateDir, backupTo, keyStore });
      if (result.remotePending) pending.add("second backup");
    }
    if (!forgetObjects(hub.objects, row.digests)) pending.add("objects");
    if (stateDir && store.get("PRAGMA wal_checkpoint(TRUNCATE)").busy) pending.add("checkpoint");
    if (!pending.size) store.run("INSERT OR IGNORE INTO wipe_done VALUES(?,?)", row.id, hub.now());
    for (const reason of pending) unfinished.add(reason);
  }
  return [...unfinished];
}

export async function resumeWipes(hub) {
  if (hub.store.readOnly || hub.closing) return [];
  if (hub.live.finishingWipes) await hub.live.finishingWipes;
  const active = hub.live.finishingWipes = finish(hub);
  try { return await active; }
  finally {
    if (hub.live.finishingWipes === active) delete hub.live.finishingWipes;
    if (!hub.closing && hub.store.value("SELECT 1 FROM wipe WHERE NOT EXISTS (SELECT 1 FROM wipe_done WHERE id=wipe.id) LIMIT 1"))
      hub.later(timer, 60000, () => resumeWipes(hub));
  }
}

async function commit(hub, caller, ref, selected) {
  const writer = selected[0]?.writer, group = writer === (hub.ledger ?? hub.localLedger)?.group;
  if (!group && writer !== here(hub)) throw expired();
  const apply = () => {
    const candidates = plan(hub, caller, ref).filter(v => v.writer === writer);
    if (digest(candidates) !== digest(selected)) throw expired();
    return candidates.map(item => wipe(hub, item, caller.name));
  };
  const rows = group ? await deviceWrite(hub, apply) : hub.tx(apply);
  hub.live.erasure = (hub.live.erasure ?? 0) + 1;
  await hub.flushed();
  let pending;
  try { pending = await resumeWipes(hub); }
  catch (error) {
    hub.fault("finishing erasure", error);
    pending = ["local cleanup"];
  }
  const n = hub.ledger?.seq(writer);
  if (n) for (const peer of copies(hub)) if (hub.ledger.acked(peer, writer) < n) pending.push(peer);
  return { erased: rows.map(r => r.ref), pending, n };
}

export function joinErasure(hub) {
  hub.peer?.handle("erase", async ({ ref, items, end, seen }, from) => {
    await hub.ledger.reached(seen);
    return commit(hub, peerPerson(hub, from, end), ref, items);
  });
}

async function erase(hub, { what: ref, why, yes }, caller) {
  const previews = hub.live.wipePreviews ??= new Map();
  const now = hub.now();
  for (const [key, prior] of previews) if (prior.until <= now) previews.delete(key);
  const key = digest([caller.name, caller.end, caller.page, caller.proof, ref, why]);
  const previous = previews.get(key);
  previews.delete(key);
  if (yes && !previous) throw expired();
  const items = plan(hub, caller, ref);
  if (!yes) {
    const report = await preview(hub, caller, items.filter(item => item.visible), ref);
    if (previews.size >= 256) previews.delete(previews.keys().next().value);
    previews.set(key, { stamp: digest(items), until: now + 300000 });
    return report;
  }
  if (previous.stamp !== digest(items)) throw expired();
  const erased = [], pending = new Set();
  const writers = Map.groupBy(items, item => item.writer);
  const group = (hub.ledger ?? hub.localLedger)?.group;
  const targets = new Map();
  for (const writer of writers.keys()) {
    const target = writer !== group ? writer : hub.ledger ? hub.live.helm.requireLead() : here(hub);
    if (target !== here(hub) && !hub.peer.ids().includes(target))
      throw fail(503, "An erasure writer is offline. Reconnect it, then preview and confirm again.");
    targets.set(writer, target);
  }
  for (const [writer, part] of writers) {
    let result;
    const target = targets.get(writer);
    if (target === here(hub)) result = await commit(hub, caller, ref, part);
    else {
      result = await hub.peer.request(target, "erase", { ref, items: part, end: caller.end, seen: hub.ledger.vector() }, 30000);
      await hub.ledger.reached({ [writer]: result.n });
    }
    const visible = new Set(part.filter(item => item.visible).map(item => item.ref));
    erased.push(...result.erased.filter(ref => visible.has(ref)));
    for (const name of result.pending) if (name !== here(hub)) pending.add(name);
  }
  return { ref, erased, pending: [...pending], say: pending.size ? "Erasure still has pending copies." :
    "The recorded copies are up to date. Original backups, exports and external conversations can still contain the text." };
}

function eraseWords(answer) {
  if (!answer.preview) return [answer.say, "Erased: " + answer.erased.join(", "),
    answer.pending.length && "Pending: " + answer.pending.join(", ")].filter(Boolean).join("\n");
  const { locations: l, readers, missing, peers, since } = answer;
  return [answer.ref + ": " + answer.items + " item(s), " + l.events + " event(s), " + l.indexed +
    " search entries, " + l.translations + " translations, " + l.files + " file versions.",
    l.duplicates.length && "Other visible copies: " + l.duplicates.map(d => d.path).join(", "),
    l.kits.length && "Kits: " + l.kits.join(", "), peers.length && "Peers: " + peers.join(", "),
    "Known readers since " + new Date(since).toISOString() + ": " + (readers.join(", ") || "none recorded"),
    missing.length && "Coverage missing: " + missing.join(", "), answer.say].filter(Boolean).join("\n");
}

export const wipeStatus = {
  command: "erase.status", right: "own", place: "*", args: "", eg: ["swarm erase status"],
  say: "List erasures still waiting for local cleanup or a peer",
  run(hub) {
    const peers = copies(hub), rows = [];
    for (const row of hub.tables.wipe.all("ORDER BY at DESC")) {
      const pending = peers.filter(peer => hub.ledger.acked(peer, row.hub) < row.seq);
      if (!hub.tables.wipe_done.get(row.id)) pending.push("local cleanup");
      if (pending.length) rows.push({ ref: row.ref, pending });
    }
    return { rows };
  },
  row: item => [item.ref, item.pending.join(", ")]
};

export const eraseCommand = {
  right: "lead", final: true, waits: true, reference, words: eraseWords, say: "Preview and erase one text; a whole zone requires administration",
  args: "<what:message|file|task|trouble|agent|zone> <why:text...> --yes?", eg: ["swarm erase M58 'wrong attachment'"], run: erase
};
