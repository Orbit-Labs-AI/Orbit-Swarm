import { rmSync } from "node:fs";
import { opendir, stat } from "node:fs/promises";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { day } from "./object.mjs";

function references(hub) {
  return digestReferences(Object.values(hub.modules).flatMap(m => m.digests ?? []),
    hub.store.value("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ledger'"));
}

export function digestReferences(columns, ledger) {
  const refs = columns.map(column => {
    if (!/^\w+\.\w+$/.test(column)) throw new Error("invalid content reference column");
    const [table, field] = column.split(".");
    const live = column === "version.digest" ? " AND thin IS NULL AND erased IS NULL" : "";
    return `EXISTS (SELECT 1 FROM "${table}" WHERE "${field}"=o.digest${live})`;
  });
  if (ledger)
    refs.push("EXISTS (SELECT 1 FROM ledger WHERE wiped IS NULL AND json_extract(body,'$.call.answer.object')=+o.digest)");
  return refs.join(" OR ") || "0";
}
export function forgetObjects(objects, digests) {
  if (!digests.length) return true;
  if (objects.held) return false;
  const { hub, store } = objects, refs = references(hub);
  const files = [], pending = new Set(digests);
  let clear = true;
  store.tx(() => {
    for (const digest of pending) {
      // A still referenced part may be queued again when its whole is removed.
      pending.delete(digest);
      const row = store.get(`SELECT form, (${refs}) OR EXISTS(SELECT 1 FROM part WHERE digest=o.digest) AS shared,
        EXISTS(SELECT 1 FROM pin WHERE digest=o.digest AND (until IS NULL OR until>?)) AS pinned
        FROM object o WHERE digest=?`, hub.now(), digest);
      if (!row) { files.push(digest); continue; }
      if (row.shared) continue;
      if (row.pinned || objects.writing.has(digest)) { clear = false; continue; }
      if (row.form === 3) {
        for (const part of objects.parts(digest)) pending.add(part.digest);
        store.run("DELETE FROM part WHERE whole=?", digest);
      }
      store.run("DELETE FROM pin WHERE digest=?", digest);
      store.run("DELETE FROM object WHERE digest=?", digest);
      if (row.form === 2) files.push(digest);
    }
  });
  for (const digest of files) if (!objects.writing.has(digest)) rmSync(objects.path(digest), { force: true });
  return clear;
}

async function waitFence(hub) {
  while (hub.live?.far?.fence && !hub.closing) {
    const { promise } = hub.live.far.fence;
    if (!hub.signal) { await promise; continue; }
    if (hub.signal.aborted) return;
    let onAbort;
    try {
      await Promise.race([promise, new Promise(resolve => {
        onAbort = resolve;
        hub.signal.addEventListener("abort", onAbort, { once: true });
      })]);
    } finally {
      hub.signal.removeEventListener("abort", onAbort);
    }
  }
}
async function* entries(dir) {
  let handle;
  try { handle = await opendir(dir); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  yield* handle;
}

async function orphans(objects, before) {
  for await (const folder of entries(objects.root)) {
    if (!folder.isDirectory() || !/^(?:[a-f0-9]{2}|new)$/.test(folder.name)) continue;
    const dir = path.join(objects.root, folder.name);
    for await (const file of entries(dir)) {
      if (objects.hub.closing) return;
      if (!file.isFile()) continue;
      const tmp = folder.name === "new", name = file.name;
      if (tmp ? !/^[a-f0-9-]{36}$/.test(name) : !/^[a-f0-9]{64}$/.test(name) || !name.startsWith(folder.name)) continue;
      const target = path.join(dir, name), info = await stat(target).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (objects.held) return;
      if (info && info.mtimeMs < before && (tmp || !objects.writing.has(name) && !objects.info(name))) rmSync(target, { force: true });
    }
  }
}

async function recover(objects, row, refs) {
  const { hub } = objects, { digest, bytes, kept } = row;
  const shared = () => objects.store.value(`SELECT 1 FROM object o WHERE (o.digest=? OR o.digest IN
    (SELECT whole FROM part WHERE digest=?)) AND (${refs})`, digest, digest);
  const live = () => objects.info(digest) && (shared() || objects.store.value("SELECT 1 FROM pin WHERE digest=? AND (until IS NULL OR until>?)", digest, hub.now()));
  if (!live()) return false;
  if (hub.peer && shared()) {
    for (const id of hub.peer.copies()) {
      if (id === hub.peer.id || !hub.peer.ids().includes(id) || hub.closing) continue;
      try {
        const source = await hub.peer.link(id).stream("object", { digest, from: 0 },
          AbortSignal.any([hub.signal, AbortSignal.timeout(5000)]));
        await waitFence(hub);
        if (!shared() || hub.closing) { source.destroy(); return false; }
        await objects.put(source, { digest, kept });
        return true;
      } catch (error) {
        if (hub.closing) return false;
        hub.fault("checking an object copy", error);
      }
    }
  }
  const { readBackupObject } = await import("./backup.mjs");
  try {
    const body = await readBackupObject(path.dirname(objects.root), digest, bytes);
    await waitFence(hub);
    if (!body || !live() || hub.closing) return false;
    await objects.put(body, { digest, kept });
    return true;
  } catch (error) {
    if (error.code === "broken" || error.code === "content") return false;
    throw error;
  }
}

async function verifyFiles(objects, refs) {
  const { store, hub } = objects, today = Math.floor(hub.now() / day);
  const count = store.value("SELECT count(*) FROM object WHERE form=2");
  const checked = store.value("SELECT count(*) FROM object WHERE form=2 AND seen>=?", today);
  let left = Math.ceil(count / 30) - checked, bytes = 0;
  const result = { verified: 0, repaired: 0, missing: 0 }, start = performance.now();
  while (left > 0 && !hub.closing) {
    const batch = store.all(`SELECT digest,bytes,kept FROM object WHERE form=2 AND (seen IS NULL OR seen<?)
      ORDER BY seen,digest LIMIT ?`, today, Math.min(100, left));
    if (!batch.length) break;
    for (const row of batch) {
      if (hub.closing) return result;
      const { digest } = row;
      const wait = start + bytes / 50000 - performance.now();
      if (wait > 0) {
        try { await delay(wait, undefined, { signal: hub.signal }); }
        catch (error) { if (hub.closing) return result; throw error; }
      }
      bytes += row.bytes;
      try {
        await objects.get(digest);
      } catch (error) {
        if (error.code !== "content.missing") throw error;
        if (await recover(objects, row, refs)) result.repaired++;
        else {
          result.missing++;
          if (!hub.closing) hub.emit?.("content.missing", { ref: "object/" + digest, by: "hub", level: 3, data: { bytes: row.bytes } });
        }
      }
      await waitFence(hub);
      if (hub.closing) return result;
      store.run("UPDATE object SET seen=? WHERE digest=?", today, digest);
      left--;
    }
  }
  result.verified = Math.ceil(count / 30) - checked - left - result.missing;
  result.overdue = store.value("SELECT count(*) FROM object WHERE form=2 AND (seen<? OR (seen IS NULL AND at<?))", today - 30, (today - 30) * day);
  return result;
}

export async function sweep(objects, { cacheRoom, verify = false } = {}) {
  const { store, hub } = objects;
  await setImmediate();
  await waitFence(hub);
  if (hub.closing) return;
  cacheRoom ??= hub.settings?.has("cacheRoom") ? hub.setting("cacheRoom") : 1024 ** 3;
  const now = hub.now(), refs = references(hub);
  objects.flushUsed();
  store.run("DELETE FROM pin WHERE until<=?", now);
  objects.reclaimCopyPins();
  let surplus = store.value("SELECT coalesce(sum(bytes),0) FROM object WHERE kept=0 AND form=2") - cacheRoom;
  const unpinned = `NOT EXISTS (SELECT 1 FROM pin WHERE digest=o.digest)
    AND NOT EXISTS (SELECT 1 FROM part WHERE digest=o.digest)`;
  for (const [evict, leaf] of [[false, false], [false, true], [true, false], [true, true]]) {
    const where = (leaf ? "o.form<3 AND " : "o.form=3 AND ") + (evict ? "NOT o.kept" : `o.at<? AND NOT (${refs})`);
    const args = evict ? [] : [now - day];
    let past = -1, key = "";
    while (!evict || surplus > 0) {
      if (objects.held || hub.closing) return;
      const batch = store.all(`SELECT digest,used,${where} AND ${unpinned} AS eligible FROM
        (SELECT digest,used,kept,form,at FROM object INDEXED BY object_walk WHERE (used,digest)>(?,?) ORDER BY used,digest LIMIT 100) o`,
        ...args, past, key);
      if (!batch.length) break;
      const files = [];
      ({ used: past, digest: key } = batch.at(-1));
      const eligible = batch.filter(row => row.eligible);
      if (eligible.length) {
        await waitFence(hub);
        if (objects.held || hub.closing) return;
        store.tx(() => {
          for (const { digest } of eligible) {
            if (objects.writing.has(digest) || evict && surplus <= 0) continue;
            const row = store.get(`SELECT form,bytes,kept FROM object o WHERE digest=? AND ${where} AND ${unpinned}`, digest, ...args);
            if (!row) continue;
            if (row.form === 3) store.run("DELETE FROM part WHERE whole=?", digest);
            store.run("DELETE FROM object WHERE digest=?", digest);
            if (row.form === 2) files.push(digest);
            if (!row.kept && row.form < 3) surplus -= row.bytes;
          }
        });
      }
      // No yield between committing the last reference check and unlinking.
      for (const digest of files) rmSync(objects.path(digest), { force: true });
      if (batch.length < 100) break;
      await setImmediate();
    }
  }
  await orphans(objects, now - day);
  if (verify && !hub.closing) return verifyFiles(objects, refs);
}
