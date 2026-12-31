import { hash, randomUUID } from "node:crypto";
import { personCaller } from "../../core/rights.mjs";
import { absent, may, boundary } from "./read.mjs";
import { chunk, day } from "../../core/object.mjs";
import { memberLimit, memberReserved, memberStaged, memberUsed, reserveRoom, releaseRoom } from "./room.mjs";

export const uploadSQL = `
  CREATE TABLE IF NOT EXISTS brought (digest TEXT NOT NULL, who TEXT NOT NULL, at INTEGER NOT NULL, person TEXT, bytes INTEGER, PRIMARY KEY (digest,who)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS upload (id TEXT PRIMARY KEY, who TEXT NOT NULL, person TEXT NOT NULL, digest TEXT NOT NULL,
    length INTEGER NOT NULL, offset INTEGER NOT NULL, at INTEGER NOT NULL, UNIQUE(who,digest));
  CREATE TABLE IF NOT EXISTS uploaded (id TEXT NOT NULL, offset INTEGER NOT NULL, digest TEXT NOT NULL, PRIMARY KEY (id,offset)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS upload_expiry ON upload(at);
  CREATE INDEX IF NOT EXISTS receipt_expiry ON brought(at);`;

function identity({ device, who, boundary }) {
  if (!device || !who || typeof boundary !== "string") throw new Error("an upload needs a device, caller and isolation boundary");
  return JSON.stringify([device, who, boundary]);
}
function fail(code, message, detail) { throw Object.assign(new Error(message), { code, ...(code === "full" ? { status: 507 } : {}), ...detail }); }
function content() { fail("content", "the bytes do not match the declared length or digest"); }

export function head(hub, scope, digest) {
  const who = identity(scope), since = hub.now() - day;
  const pending = hub.store.get("SELECT offset FROM upload WHERE who=? AND digest=? AND at>?", who, digest, since);
  if (pending) return { offset: pending.offset };
  const brought = hub.store.value("SELECT 1 FROM brought WHERE who=? AND digest=? AND at>?", who, digest, since);
  const bytes = brought ? hub.objects.info(digest)?.bytes : scope.readable?.(digest);
  return Number.isSafeInteger(bytes) && bytes >= 0 ? { digest, bytes } : null;
}

export function uploadScope(hub, caller, zone) {
  return { who: caller.name, person: caller.person, device: caller.end ?? caller.viaHub ?? hub.ledger?.id ?? "here",
    boundary: boundary(hub, zone) };
}

export function joinUploads(hub, zoneHome) {
  hub.peer.handle("context.upload", ({ name, person, end, zone, digest, bytes, inside }, from) => {
    if (!hub.peer.copies().includes(from) || zoneHome(hub, zone) !== from || !Number.isSafeInteger(bytes)) absent();
    const caller = personCaller(hub, person, end, name);
    const scope = uploadScope(hub, caller, zone);
    if (scope.boundary !== inside || !may(hub, caller, "see", zone) || head(hub, scope, digest)?.bytes !== bytes) absent();
    return hub.objects.stream(digest);
  });
}

export async function fetchUpload(hub, caller, zone, item) {
  if (!caller.viaHub || caller.viaHub === hub.ledger.name) return;
  const scope = uploadScope(hub, caller, zone);
  const digest = item.digest?.replace(/^sha256:/, ""), { bytes } = item;
  if (!/^[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(bytes) || bytes < 0) absent();
  if (head(hub, scope, digest)?.bytes === bytes) return;
  const { name, person, end } = caller;
  const request = { name, person, end, zone, digest, bytes, inside: scope.boundary };
  async function* body() {
    yield* await hub.peer.link(caller.viaHub).stream("context.upload", request, AbortSignal.timeout(30000));
  }
  await upload(hub, { ...scope, relay: true }, digest, body(), { bytes, length: bytes });
}

function drop(hub, id) {
  hub.objects.free("upload/" + id);
  hub.store.run("DELETE FROM uploaded WHERE id=?", id);
  hub.store.run("DELETE FROM upload WHERE id=?", id);
}
export function expire(hub) {
  const since = hub.now() - day;
  hub.store.tx(() => {
    for (const { id } of hub.store.all("SELECT id FROM upload WHERE at<=?", since)) drop(hub, id);
    hub.store.run("DELETE FROM brought WHERE at<=?", since);
  });
}

function reserve(hub, scope, digest, { length, offset, bytes, quota = Infinity }) {
  const { store } = hub, who = identity(scope), person = scope.person ?? scope.who.split("/")[0];
  const put = offset === undefined;
  if (!/^[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(length) || length < 0 ||
      !Number.isSafeInteger(bytes) || bytes < 0 || !scope.relay && bytes > (put ? 2 : 1) * chunk ||
      (put ? bytes !== length : !Number.isSafeInteger(offset) || offset < 0 || bytes === 0 || offset + bytes > length)) content();
  const most = hub.settings?.has("entryMost") ? hub.setting("entryMost") : 64 * 1024 ** 2;
  if (length > most) fail("full", "this file is too large for the board");
  expire(hub);
  const previous = store.value("SELECT bytes FROM brought WHERE who=? AND digest=?", who, digest);
  if (previous != null && previous !== length) content();
  const row = store.get("SELECT id,length,offset FROM upload WHERE who=? AND digest=?", who, digest);
  if (!put && (offset !== (row?.offset ?? 0) || row && length !== row.length))
    fail("clash", "the upload has a different length or offset", { offset: row?.offset ?? 0 });
  if (row && !put) return row.id;
  if (row) drop(hub, row.id);
  const used = memberUsed(hub, person), held = memberReserved(hub, person), staged = memberStaged(hub, person, { excludeDigest: digest, excludeWho: who });
  const reserved = store.value("SELECT coalesce(sum(length-offset),0) FROM upload");
  if (!(quota >= held + length) || !(memberLimit(hub) >= used + held + staged + length) || reserved + length > hub.objects.available())
    fail("full", "not enough room for this upload");
  const id = randomUUID();
  store.run("INSERT INTO upload VALUES (?,?,?,?,?,0,?)", id, who, person, digest, length, hub.now());
  return id;
}

async function* limited(source, size) {
  if (typeof source === "string" || ArrayBuffer.isView(source)) source = [source];
  for await (const part of source) {
    size -= Buffer.byteLength(part);
    if (size < 0) content();
    yield part;
  }
  if (size !== 0) content();
}

async function receive(hub, scope, digest, source, options) {
  hub.modules.watch?.check(hub, "write", {}, scope);
  const { store, objects } = hub, { offset, bytes, length } = options;
  const id = store.tx(() => reserve(hub, scope, digest, options)), holder = "upload/" + id + "/part";
  const next = (offset ?? 0) + bytes;
  const current = () => {
    if (!store.value("SELECT 1 FROM upload WHERE id=? AND at>?", id, hub.now() - day)) fail("clash", "the upload expired", { offset: 0 });
  };
  const booking = "stage/" + hash("sha256", identity(scope) + digest);
  let checking = false, reserved = false;
  try {
    if (!scope.relay && hub.live.helm) {
      reserved = await reserveRoom(hub, booking, [{ person: scope.person ?? scope.who.split("/")[0], bytes: length, staged: digest }]);
    }
    const part = await objects.put(limited(source, bytes), { holder, digest: bytes === length ? digest : undefined });
    if (next < length) return store.tx(() => {
      current();
      objects.pin(part, "upload/" + id);
      store.run("INSERT INTO uploaded VALUES (?,?,?)", id, offset, part);
      store.run("UPDATE upload SET offset=?,at=? WHERE id=?", next, hub.now(), id);
      return { offset: next };
    });
    if (bytes < length) {
      const parts = store.all("SELECT digest FROM uploaded WHERE id=? ORDER BY offset", id);
      checking = true;
      await objects.put((async function* () {
        for (const p of parts) yield* objects.stream(p.digest);
        yield* objects.stream(part);
      })(), { holder, digest });
    }
    return store.tx(() => {
      current();
      const who = identity(scope), person = scope.person ?? scope.who.split("/")[0];
      store.run("INSERT OR REPLACE INTO brought(digest,who,at,person,bytes) VALUES (?,?,?,?,?)", digest, who, hub.now(), person, length);
      objects.pin(digest, "brought/" + hash("sha256", who) + "/" + digest, day);
      drop(hub, id);
      return { digest, bytes: length };
    });
  } catch (error) {
    if (!offset || checking && error.code === "content") {
      store.tx(() => drop(hub, id));
      if (reserved && !store.value("SELECT 1 FROM brought WHERE who=? AND digest=? AND at>?", identity(scope), digest, hub.now() - day))
        await releaseRoom(hub, booking);
    }
    throw error;
  } finally {
    objects.free(holder);
  }
}

export async function upload(hub, scope, digest, source, options) {
  const queue = hub.live.uploads ??= new Map(), key = identity(scope) + digest;
  const previous = queue.get(key);
  const run = () => receive(hub, scope, digest, source, options);
  const current = previous ? previous.then(run, run) : run();
  queue.set(key, current);
  try { return await current; }
  finally { if (queue.get(key) === current) queue.delete(key); }
}
