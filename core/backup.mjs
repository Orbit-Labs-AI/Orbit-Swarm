import { execFile, fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import pkg from "../package.json" with { type: "json" };
import { createBackupKeyStore, decryptBuffer, encryptBuffer, transformBackupFile, keyIdHex, peekKeyIdHex } from "./backup-crypto.mjs";
import { copy } from "./copy.mjs";
import { stopGroup } from "./keep-control.mjs";
import { broken, HEX64, inspectSnapshotDb, sha256FileHex, syncPath, writeAtomic } from "./snapshot.mjs";
import { emptyDigest, formatErasureJournal, parseErasureJournal, readErasureJournal } from "./erasure.mjs";
import { retainedObjects, trial } from "./trial.mjs";
import { lockStatus } from "./doctor.mjs";
import { DB, ROOT, STATE } from "./paths.mjs";
import { processLock, readJsonSafe, sha256, writeJsonAtomic } from "./release.mjs";

export { trial, resolveProgramLaunch } from "./trial.mjs";
export { inspectSnapshotDb, sha256FileHex } from "./snapshot.mjs";
export { applyErasuresToCopy, formatErasureJournal, readErasureJournal } from "./erasure.mjs";
export { createBackupKeyStore, decryptBuffer, encryptBuffer, formatRecoveryKey, parseRecoveryKey, witnessKey, keyIdHex } from "./backup-crypto.mjs";

const active = new Map();
const activeStages = new Set();
const random = () => randomBytes(6).toString("hex");

function lockStage(stage) {
  const lockFile = stage + ".lock";
  const release = processLock(lockFile);
  activeStages.add(path.resolve(stage));
  return () => {
    activeStages.delete(path.resolve(stage));
    try { release?.(); } catch {}
    fs.rmSync(lockFile, { force: true });
    fs.rmSync(lockFile + "-journal", { force: true });
  };
}

export function cleanupBackupStaging(folder) {
  if (!folder || !fs.existsSync(folder)) return 0;
  let list;
  try { list = fs.readdirSync(folder, { withFileTypes: true }); }
  catch (error) { if (error.code === "ENOENT" || error.code === "ENOTDIR") return 0; throw error; }
  let removed = 0;
  for (const item of list) {
    if (!item.name.startsWith(".new-")) continue;
    const full = path.join(folder, item.name);
    if (item.isDirectory()) {
      if (activeStages.has(path.resolve(full))) continue;
      const lockFile = full + ".lock";
      if (fs.existsSync(lockFile) && lockStatus(lockFile) === "held") continue;
      fs.rmSync(full, { recursive: true, force: true });
      fs.rmSync(lockFile, { force: true });
      fs.rmSync(lockFile + "-journal", { force: true });
      removed++;
    } else if (item.isFile() && item.name.endsWith(".lock")) {
      const stageDir = full.slice(0, -5);
      if (activeStages.has(path.resolve(stageDir))) continue;
      if (lockStatus(full) === "held") continue;
      if (!fs.existsSync(stageDir)) {
        fs.rmSync(full, { force: true });
        fs.rmSync(full + "-journal", { force: true });
      }
    }
  }
  return removed;
}

function serializeFor(stateDir, task) {
  const key = path.resolve(stateDir);
  const next = (active.get(key) ?? Promise.resolve()).then(task, task);
  active.set(key, next);
  return next.finally(() => { if (active.get(key) === next) active.delete(key); });
}

export async function vacuumIntoChild(sourceDb, destDb, { timeoutMs = 120000 } = {}) {
  const script = `
    import os from "node:os";
    import { DatabaseSync } from "node:sqlite";
    try { if (os.getPriority() < os.constants.priority.PRIORITY_LOW) os.setPriority(os.constants.priority.PRIORITY_LOW); } catch {}
    using db = new DatabaseSync(process.argv[1], { readOnly: true, timeout: 10000 });
    db.prepare("VACUUM INTO ?").run(process.argv[2]);`;
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, sourceDb, destDb], {
    timeout: timeoutMs, env: {}
  });
  syncPath(destDb);
}

// Only for a missing physical object still referenced by the live board. Never import archive rows.
export async function readBackupObject(stateDir, digest, bytes, { backupTo, keyStore } = {}) {
  if (typeof digest !== "string" || !HEX64.test(digest)) throw broken("invalid object digest");
  const latest = latestVerifiedBackup(stateDir);
  const rel = `objects/${digest.slice(0, 2)}/${digest}`;
  const local = latest && path.join(latest.dir, rel);
  const stored = local && fs.existsSync(local) ? local : null;
  if (!stored && !backupTo) return null;
  let body;
  try {
    body = await fs.promises.readFile(stored ?? path.join(backupTo, rel + ".swb1"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!stored) {
    const keys = keyStore ?? createBackupKeyStore({ stateDir });
    const secret = data => {
      const key = keys.getKey(peekKeyIdHex(data))?.key;
      if (!key) throw broken("backup key unavailable for object repair");
      return key;
    };
    const latestRemote = entries(backupTo, true)[0];
    if (!latestRemote) return null;
    const journal = path.join(latestRemote.dir, "erased.ndjson.swb1");
    if (fs.existsSync(journal)) {
      const data = fs.readFileSync(journal);
      const rows = parseErasureJournal(decryptBuffer(data, secret(data), "erased.ndjson").toString());
      if (rows.some(row => row.digests.includes(digest))) return null;
    }
    body = decryptBuffer(body, secret(body), rel);
  }
  if (body.length !== bytes || sha256(body) !== digest) throw broken("damaged backup object");
  for (const dir of [stateDir, latest?.dir]) {
    if (dir && readErasureJournal(path.join(dir, "erased.ndjson")).some(row => row.digests.includes(digest))) return null;
  }
  return body;
}

function linkOrCopyObject(src, dst, bytes) {
  const st = fs.lstatSync(src, { throwIfNoEntry: false });
  if (!st?.isFile()) throw broken("missing referenced object " + path.basename(src));
  if (st.size !== bytes) throw broken("size mismatch for object " + path.basename(src));
  fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
  try {
    fs.linkSync(src, dst);
  } catch (error) {
    if (!["EXDEV", "EPERM", "ENOTSUP"].includes(error.code)) throw error;
    fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
    if (sha256FileHex(dst) !== path.basename(src)) throw broken("object hash mismatch after copy");
    syncPath(dst);
  }
}

export function propagateErasure({ stateDir = STATE, ref, digests, at, seq, backupTo, key, keyStore }) {
  return recordWipe(stateDir, { ref, digests, at, seq }, { backupTo, key: key ?? keyStore?.getKey()?.key });
}

export function recordWipe(stateDir, { ref, digests = [], at = Date.now(), seq = 0 }, { backupTo, key } = {}) {
  return serializeFor(stateDir, async () => {
    const entry = { ref: String(ref), digests: [...new Set(digests.filter(d => HEX64.test(d) && d !== emptyDigest))], at, seq };
    const file = path.join(stateDir, "erased.ndjson");
    const rows = readErasureJournal(file);
    if (!rows.some(row => row.ref === entry.ref && row.seq === seq)) rows.push(entry);
    const content = formatErasureJournal(rows);
    writeAtomic(file, content);
    const local = entries(path.join(stateDir, "backups"));
    for (const { dir } of local) writeAtomic(path.join(dir, "erased.ndjson"), content);
    const remotePending = Boolean(backupTo && (!key || !fs.existsSync(backupTo)));
    const remote = backupTo && !remotePending ? entries(backupTo, true) : [];
    for (const { dir } of remote) {
      writeAtomic(path.join(dir, "erased.ndjson.swb1"), encryptBuffer(content, key, "erased.ndjson"));
    }
    if (remote.length && entry.digests.length) await inWorker({ collect: true, stateDir, backupTo, key });
    return { entry, localUpdated: local.length, remoteUpdated: remote.length, remotePending };
  });
}

export function selectRetainedBackups(entries, { daily = 7, weekly = 4, keepUpdates = 2 } = {}) {
  const sorted = [...entries].sort((a, b) => b.at - a.at);
  const keep = new Set();

  const regular = sorted.filter(e => e.why !== "update");
  for (const e of regular.slice(0, daily)) keep.add(e.name);

  let sundays = 0;
  for (const e of regular) {
    if (sundays >= weekly) break;
    if (new Date(e.at).getUTCDay() === 0) {
      keep.add(e.name);
      sundays++;
    }
  }

  const updates = sorted.filter(e => e.why === "update");
  for (const e of updates.slice(0, keepUpdates)) keep.add(e.name);

  return {
    keep: sorted.filter(e => keep.has(e.name)),
    drop: sorted.filter(e => !keep.has(e.name))
  };
}

function entries(folder, encrypted = false) {
  if (!fs.existsSync(folder)) return [];
  let files;
  try { files = fs.readdirSync(folder, { withFileTypes: true }); }
  catch (err) { if (err.code === "ENOENT" || err.code === "ENOTDIR") return []; throw err; }
  const list = [];
  for (const file of files) {
    if (!file.isDirectory() || file.name.startsWith(".") || file.name === "objects") continue;
    const dir = path.join(folder, file.name);
    const manifest = readJsonSafe(path.join(dir, encrypted ? "meta.json" : "manifest.json"));
    if (encrypted ? manifest?.encrypted : manifest?.tried?.ok) {
      list.push({ name: file.name, dir, manifest, at: manifest.at, why: manifest.why });
    }
  }
  return list.sort((a, b) => b.at - a.at);
}

export function newerJournals(directory, manifest, { key, keyStore }) {
  const journals = [], missing = [], encrypted = !!manifest.encrypted;
  const folder = path.dirname(directory);
  function read(dir, name) {
    const bytes = fs.readFileSync(path.join(dir, name + ".swb1"));
    const id = peekKeyIdHex(bytes);
    const secret = key && keyIdHex(key) === id ? key : keyStore?.getKey(id)?.key;
    if (!secret) throw broken("the newer backup needs a recovery key");
    return decryptBuffer(bytes, secret, name).toString();
  }
  for (const other of entries(folder, encrypted)) {
    if (other.at < manifest.at || path.resolve(directory) === path.resolve(other.dir)) continue;
    const otherBoard = encrypted ? JSON.parse(read(other.dir, "manifest.json")).board : other.manifest.board;
    if (otherBoard !== manifest.board) continue;
    const file = path.join(other.dir, "erased.ndjson");
    if (!fs.existsSync(file + (encrypted ? ".swb1" : ""))) missing.push(other.name);
    else journals.push(...(encrypted ? parseErasureJournal(read(other.dir, "erased.ndjson")) : readErasureJournal(file)));
  }
  return { journals, missing };
}

function publish(stage, folder, name, [daily, weekly], encrypted = false) {
  const dir = path.join(folder, name);
  syncPath(stage);
  fs.renameSync(stage, dir);
  syncPath(folder);
  const { drop } = selectRetainedBackups(entries(folder, encrypted), { daily, weekly });
  for (const old of drop) if (old.dir !== dir) fs.rmSync(old.dir, { recursive: true });
  return dir;
}

function collectRemote({ stateDir, backupTo, key }) {
  const pool = path.join(backupTo, "objects");
  if (!fs.existsSync(pool)) return {};
  const snapshots = entries(backupTo, true), files = new Set();
  const access = { key, keyStore: createBackupKeyStore({ stateDir }) };
  for (const { dir } of snapshots) for (const digest of retainedObjects(dir, access)) files.add(digest);
  for (const group of fs.readdirSync(pool, { withFileTypes: true })) {
    if (!group.isDirectory() || !/^[a-f0-9]{2}$/.test(group.name)) continue;
    const folder = path.join(pool, group.name);
    for (const file of fs.readdirSync(folder, { withFileTypes: true })) {
      const digest = file.name.slice(0, 64);
      if (file.isFile() && HEX64.test(digest) && digest.startsWith(group.name) && file.name === digest + ".swb1" && !files.has(digest))
        fs.unlinkSync(path.join(folder, file.name));
    }
  }
  return {};
}

function isInsideDir(target, base) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function secondCopy({ backupTo, backupEncrypt, requireMount, backupKeep, key, stateDir, root }, local, expected) {
  if (!backupEncrypt) throw broken("refusing to write plaintext second copy");
  const mustMount = requireMount ?? (Boolean(root) && !isInsideDir(backupTo, root));
  if (!fs.statSync(backupTo, { throwIfNoEntry: false })?.isDirectory() ||
      mustMount && !fs.existsSync(path.join(backupTo, ".swarm-mount"))) {
    throw broken("second backup destination is not mounted");
  }
  const keyStore = createBackupKeyStore({ stateDir });
  if (key === undefined) key = keyStore.getKey()?.key;
  if (!key) throw broken("backup encryption key unavailable; run swarm server backup-key show");
  const { manifest, dir, name } = local;
  cleanupBackupStaging(backupTo);
  const stage = fs.mkdtempSync(path.join(backupTo, ".new-"));
  const unlockStage = lockStage(stage);
  const keyId = keyIdHex(key);
  try {
    let reusedObjects = 0, verifiedReadBack = 0;
    function send(rel, target = stage) {
      const dst = path.join(target, rel + ".swb1");
      if (fs.existsSync(dst)) { reusedObjects++; return; }
      transformBackupFile(path.join(dir, rel), dst, rel, { key });
      verifiedReadBack++;
    }
    send("board.db");
    if (fs.existsSync(path.join(dir, "erased.ndjson"))) send("erased.ndjson");
    for (const digest of expected.keys()) send(`objects/${digest.slice(0, 2)}/${digest}`, backupTo);
    const encoded = encryptBuffer(JSON.stringify({ ...manifest, encrypted: true }), key, "manifest.json");
    writeAtomic(path.join(stage, "manifest.json.swb1"), encoded);
    writeJsonAtomic(path.join(stage, "meta.json"), { form: 1, keyId, at: manifest.at, why: manifest.why, encrypted: true });
    // Check reused objects too. Only a complete readable replacement permits pruning at this location.
    await trial(null, stage, { fullHash: true, key, keyStore, skipBoot: true });
    const remote = publish(stage, backupTo, name, backupKeep, true);
    collectRemote({ stateDir, backupTo, key });
    return { ok: true, dir: remote, keyId, encrypted: true, verifiedReadBack: verifiedReadBack + 1, reusedObjects };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
    unlockStage();
  }
}

async function assemble(options) {
  const { stage, name, stateDir, objects, why, now, programPath, skipBoot, backupTo, backupKeep } = options;
  const db = path.join(stage, "board.db");
  const { board, life, seq, counts, expected } = inspectSnapshotDb(db);
  let bytes = fs.statSync(db).size;
  for (const [digest, length] of expected) {
    const rel = path.join(digest.slice(0, 2), digest);
    linkOrCopyObject(path.join(objects, rel), path.join(stage, "objects", rel), length);
    bytes += length;
  }
  const erased = path.join(stateDir, "erased.ndjson");
  writeAtomic(path.join(stage, "erased.ndjson"), fs.existsSync(erased) ? fs.readFileSync(erased) : "");
  const manifest = { form: 1, program: pkg.version, board, life, at: now, seq, why, counts, bytes,
    objects: expected.size, sha256: sha256FileHex(db), encrypted: false, tried: null };
  const file = path.join(stage, "manifest.json");
  writeJsonAtomic(file, manifest);
  const { seconds, read, objectsChecked } = await trial(programPath, stage, { skipBoot });
  manifest.tried = { at: Date.now(), ok: true, seconds, read, objectsChecked };
  writeJsonAtomic(file, manifest);
  const dir = publish(stage, path.dirname(stage), name, backupKeep);
  const local = { ok: true, name, dir, manifest, second: { ok: false, skipped: true } };
  if (backupTo) {
    try {
      local.second = await secondCopy(options, local, expected);
    } catch (error) {
      local.second = { ok: false, error: error.message };
    }
    const remoteFile = path.join(stateDir, "backup-remote.json");
    const prev = readJsonSafe(remoteFile);
    const at = Date.now();
    const { ok, encrypted = false, error = null } = local.second;
    const lastOkAt = ok ? at : (prev?.lastOkAt ?? (prev?.ok ? prev.at : null));
    const lastOkBackup = ok ? name : (prev?.lastOkBackup ?? (prev?.ok ? prev.backup : null));
    writeJsonAtomic(remoteFile, { at, backup: name, ok, encrypted, error, lastOkAt, lastOkBackup });
    local.second = { ...local.second, lastOkAt, lastOkBackup };
  }
  return local;
}

async function inWorker(input, hub, signal) {
  const child = fork(import.meta.filename, [], {
    serialization: "advanced", execArgv: [], silent: true, detached: true,
    env: { TMPDIR: os.tmpdir(), HOME: os.homedir(), PATH: process.env.PATH }
  });
  const exit = once(child, "exit");
  let result, diagnostic = "";
  child.on("message", message => { result = message; });
  child.stderr.on("data", data => { diagnostic = (diagnostic + data).slice(-500); });
  const stop = () => stopGroup(child.pid);
  const timer = setTimeout(stop, 300000);
  hub?.track?.(child.pid, true);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    if (signal?.aborted) stop();
    else child.send(input);
    const [code] = await exit;
    signal?.throwIfAborted();
    if (code || !result) throw broken("backup process failed: " + diagnostic);
    if (result.error) throw Object.assign(Error(result.error), { code: result.code });
    return result;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    hub?.track?.(child.pid, false);
  }
}

if (import.meta.main && process.send) {
  process.once("message", async input => {
    try { process.send(input.collect ? collectRemote(input) : await assemble(input)); }
    catch (error) { process.send({ error: error.message, code: error.code }); }
    finally { process.disconnect(); }
  });
}

export async function backup({ why = "hand", hub, root = ROOT, stateDir = path.join(root, "state"),
  dbFile = path.join(stateDir, path.basename(DB)), callKey, now = Date.now(), backupTo = "", backupEncrypt = true,
  key, keyStore, backupKeep = [7, 4], programPath, signal, skipBoot = false, requireMount } = {}) {
  if (typeof why !== "string" || !/^[a-z][a-z0-9_-]{0,47}$/i.test(why)) throw Object.assign(Error("invalid backup purpose"), { code: "usage" });
  return serializeFor(stateDir, async () => {
    const folder = path.join(stateDir, "backups");
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    cleanupBackupStaging(folder);
    const live = hub && hub.store.file !== ":memory:";
    if (live) hub.objects?.reclaimCopyPins?.();
    const suffix = callKey ? sha256(String(callKey)).slice(0, 32) : random();
    const scheduled = why === "night" && /^backup-(\d{4}-\d\d-\d\d)$/.exec(callKey)?.[1];
    if (callKey) {
      const old = entries(folder).find(e => e.name === scheduled || e.name.endsWith("-" + suffix));
      if (old) return { ...old, ok: true, second: readSecond(stateDir, old.name) };
    }
    const stamp = new Date(now).toISOString().replaceAll(":", "-").slice(0, 19);
    const date = scheduled || Temporal.Instant.fromEpochMilliseconds(now)
      .toZonedDateTimeISO(Temporal.Now.timeZoneId()).toPlainDate().toString();
    const name = why === "night" && (scheduled || !callKey) && !fs.existsSync(path.join(folder, date))
      ? date : `${stamp}-${why}-${suffix}`;
    const stage = fs.mkdtempSync(path.join(folder, ".new-"));
    const unlockStage = lockStage(stage);
    let snapshot;
    try {
      if (live) snapshot = await copy(hub, stage, { signal, holder: "backup/" + name });
      else await vacuumIntoChild(dbFile, path.join(stage, "board.db"));
      const mustMount = requireMount ?? (Boolean(backupTo) && !isInsideDir(backupTo, root));
      const options = { stage, name, now, why, root, stateDir, objects: hub?.objects.root ?? path.join(stateDir, "objects"),
        programPath, skipBoot, backupTo, backupKeep, requireMount: mustMount, backupEncrypt, key: key ?? keyStore?.getKey()?.key ?? key };
      return await (live ? inWorker(options, hub, signal ?? hub.signal) : assemble(options));
    } catch (error) {
      if (error.code === "ENOENT" || /missing content in the copy|ENOENT/.test(error.message)) {
        throw broken("missing referenced object during backup: " + error.message, error);
      }
      throw error;
    } finally {
      snapshot?.release();
      fs.rmSync(stage, { recursive: true, force: true });
      unlockStage();
    }
  });
}

export function readRemoteBackup(stateDir = STATE) {
  const remote = readJsonSafe(path.join(stateDir, "backup-remote.json"));
  if (!remote) return null;
  return {
    ...remote,
    lastOkAt: remote.lastOkAt ?? (remote.ok ? remote.at : null),
    lastOkBackup: remote.lastOkBackup ?? (remote.ok ? remote.backup : null),
    error: remote.ok ? null : (remote.error ?? null)
  };
}

function readSecond(stateDir, name) {
  const remote = readRemoteBackup(stateDir);
  return remote?.backup === name ? remote : { ok: false, skipped: true };
}

export function listBackups(stateDir = STATE, { limit = 30 } = {}) {
  const remote = readJsonSafe(path.join(stateDir, "backup-remote.json"));
  return entries(path.join(stateDir, "backups")).slice(0, limit).map(({ name, manifest }) => ({
    id: name, at: manifest.at, why: manifest.why, bytes: manifest.bytes, objects: manifest.objects,
    tried: manifest.tried.ok, seconds: manifest.tried.seconds,
    second: remote?.backup === name ? Boolean(remote.ok) : null,
    encrypted: remote?.backup === name ? Boolean(remote.encrypted) : Boolean(manifest.encrypted)
  }));
}

export function latestVerifiedBackup(stateDir = STATE) {
  return entries(path.join(stateDir, "backups"))[0] ?? null;
}
