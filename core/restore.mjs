import { randomBytes, randomUUID } from "node:crypto";
import { problemOf } from "./answer.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createBackupKeyStore, latestVerifiedBackup, newerJournals } from "./backup.mjs";
import { applyErasuresToCopy, formatErasureJournal, readErasureJournal } from "./erasure.mjs";
import { boardActiveState } from "./keep-control.mjs";
import { identity } from "./link.mjs";
import { stateDirOf } from "./move.mjs";
import { numberSQL } from "./numbers.mjs";
import { Objects } from "./object.mjs";
import { DB, ROOT, STATE } from "./paths.mjs";
import { fileMark } from "./picture.mjs";
import { readJsonSafe, writeJsonAtomic } from "./release.mjs";
import { atTerminal, local, may } from "./rights.mjs";
import { syncPath, writeAtomic } from "./snapshot.mjs";
import { Store } from "./store.mjs";
import { bootTrial, trial, verifiedSnapshot } from "./trial.mjs";

const review = ["devices", "invitations", "grants", "cuts", "later work on each device", "external action receipts"];

export const BOARD_SQL = `
CREATE TABLE IF NOT EXISTS board (
  id TEXT NOT NULL, life INTEGER PRIMARY KEY, incarnation TEXT, receipt TEXT, at INTEGER NOT NULL, note TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS board_receipt ON board(receipt);`;

const incarnation = () => randomBytes(16).toString("hex");
const value = (db, name) => JSON.parse(db.value("SELECT value FROM setting WHERE name=?", name) ?? "null");
const save = (db, name, data) => db.run("INSERT OR REPLACE INTO setting(name,value) VALUES (?,?)", name, JSON.stringify(data));
const boardRow = "SELECT id AS board,life,incarnation,receipt,at,note FROM board";
const latest = db => db.get(boardRow + " ORDER BY life DESC LIMIT 1");
const recorded = (db, receipt) => db.get(boardRow + " WHERE receipt=?", receipt);
const kinds = ["task", "message", "artifact", "run"];

export function generation({ store, now }) {
  const current = latest(store);
  if (current) return current;
  return store.tx(() => {
    const id = value(store, "board.id") ?? incarnation();
    save(store, "board.id", id);
    store.run("INSERT INTO board VALUES (?,1,?,'init',?,'initial')", id, incarnation(), now());
    return latest(store);
  });
}

function combine(...sets) {
  const floors = {};
  for (const set of sets) {
    for (const [kind, high] of Object.entries(set ?? {})) {
      if (!Number.isSafeInteger(high) || high < 0) throw problemOf("clash", "invalid reserved number");
      floors[kind] = Math.max(floors[kind] ?? 0, high);
    }
  }
  for (const kind of kinds) floors[kind] = Math.max(floors.global ?? 0, floors[kind] ?? 0);
  return floors;
}

// A restore or takeover ends every old allocation, including its unused tail.
function advance(db, board, life, receipt, now, note, floors) {
  if (!Number.isSafeInteger(life)) throw problemOf("clash", "generation exhausted");
  db.run("INSERT OR REPLACE INTO used_block SELECT kind,first,size FROM block");
  for (const [kind, high] of Object.entries(floors)) {
    if (kind === "event" || kind === "global" || high === 0) continue;
    db.run(`INSERT INTO used_block VALUES (?,0,?) ON CONFLICT(kind,first)
      DO UPDATE SET used=max(used,excluded.used)`, kind, high);
  }
  save(db, "restore.floors", floors);
  db.run("INSERT INTO board VALUES (?,?,?,?,?,?)", board, life, incarnation(), receipt, now, note);
  return { ...recorded(db, receipt), floors, reused: false };
}

export function advanceGeneration(hub, { receiptId, kind = "restore", note, observedLives = [],
  reservations = {}, caller = local } = {}) {
  if (!atTerminal(caller) && !(caller?.person && !caller.remote && !caller.end && !caller.external && may(hub, caller, "admin", "*"))) {
    throw problemOf("right", "only a local owner or administrator in person may advance board generation");
  }
  if (!receiptId || typeof receiptId !== "string") throw problemOf("usage", "a generation needs its receipt");
  const db = hub.store;
  // Keep the new identity in the takeover transaction, not a proposal to the lost group.
  return db.tx(() => {
    const previous = recorded(db, receiptId), saved = value(db, "restore.floors") ?? {};
    if (previous) return { ...previous, reused: true, floors: saved };
    const current = generation(hub);
    const life = Math.max(current.life, ...observedLives) + 1;
    return advance(db, current.board, life, receiptId, hub.now(), note || kind + " generation " + life,
      combine(saved, reservations));
  });
}

export function compareOriginHeads(snapshotHeads, peerHeads) {
  const newerPeers = [];
  for (const [peer, heads] of Object.entries(peerHeads)) {
    for (const [origin, n] of Object.entries(heads)) {
      const peerSeq = Array.isArray(n) ? n[0] : n;
      const snapshotSeq = snapshotHeads[origin] ?? 0;
      if (!Number.isSafeInteger(peerSeq)) throw problemOf("clash", "invalid peer ledger position");
      if (peerSeq > snapshotSeq) newerPeers.push({ peer, origin, peerSeq, snapshotSeq });
    }
  }
  return { ok: !newerPeers.length, newerPeers };
}

export function mergeErasureJournals(sources, { offlineSources = [] } = {}) {
  const unique = new Map();
  let lastVerifiedSeq = 0;
  for (const rows of sources) for (const entry of rows) {
    const { ref, seq = 0 } = entry, key = JSON.stringify([entry.origin, ref, seq]);
    const known = unique.get(key);
    const digests = [...new Set([...(known?.digests ?? []), ...(entry.digests ?? [])])];
    unique.set(key, { ...entry, digests });
    lastVerifiedSeq = Math.max(lastVerifiedSeq, seq);
  }
  const entries = [...unique.values()].sort((a, b) => a.seq - b.seq || a.at - b.at);
  return { entries, lastVerifiedSeq, gap: offlineSources.length > 0, missingSources: offlineSources };
}

function bounds(db) {
  const top = (table, field) => db.value("SELECT max(" + field + ") FROM " + table) ?? 0;
  const maxima = Object.fromEntries(kinds.map(kind => [kind, top(kind, kind === "task" ? "number" : "id")]));
  maxima.event = top("event", "seq");
  const ranges = db.all(`SELECT kind, max(last) AS n FROM (
    SELECT kind,first+size-1 AS last FROM block UNION ALL
    SELECT kind,CASE WHEN first=0 THEN used ELSE first+used-1 END FROM used_block
  ) GROUP BY kind`);
  return combine(maxima, value(db, "restore.floors"), Object.fromEntries(ranges.map(r => [r.kind, r.n])));
}

function keys(stateDir, { key, keyStore }) {
  return { key, keyStore: keyStore ?? (key === undefined ? createBackupKeyStore({ stateDir }) : null) };
}

function invalidBackup(error) {
  if (error.code === "broken" || error.code === "ENOENT" || error instanceof SyntaxError)
    throw problemOf("content", "Use a different backup: {why}", { why: error instanceof SyntaxError ? "invalid backup data" : error.message });
  throw error;
}

export async function tryBackup(dir, options = {}) {
  const { stateDir = STATE, programPath, skipBoot, extraErasures } = options;
  dir ??= latestVerifiedBackup(stateDir)?.dir;
  if (!dir) throw problemOf("missing", "No verified local backup was found. Supply a backup directory.");
  const { manifest, ...result } = await trial(programPath, dir, {
    ...keys(stateDir, options), fullHash: true, skipBoot, extraErasures
  }).catch(invalidBackup);
  return { ...result, dir, backup: path.basename(dir), board: manifest.board, life: manifest.life, seq: manifest.seq };
}

const occupied = () => problemOf("clash", "restore needs an empty root; set SWARM_ROOT to a new directory");

function replay(state, file, restoreId) {
  const prior = readJsonSafe(path.join(state, "restore-receipt.json"));
  if (!restoreId || prior?.restoreId !== restoreId) throw occupied();
  const db = new Store(file, { readOnly: true });
  try {
    const saved = recorded(db, restoreId);
    if (!saved || saved.incarnation !== prior.incarnation) throw occupied();
    return { ...prior, ok: true, reused: true, db: file, review, accessReviewRequired: isAccessReviewPending(state) };
  } finally { db.close(); }
}

// A backup has the reports already received, but no live processes, output streams or working folders.
function retireWorkers(db, here, life, now) {
  if (!db.tableInfo("session").length) return;
  const workers = `SELECT name FROM session WHERE machine=? AND origin IN ('hub','own') AND ended IS NULL`;
  db.run(`UPDATE shift SET state='closed', ended=coalesce(ended,?), released=?, why='restore'
    WHERE ended IS NULL OR released IS NULL`, now, now);
  db.run(`UPDATE zone SET chief=NULL WHERE chief IN (${workers})`, here);
  db.run(`UPDATE session_budget SET settled=? WHERE settled IS NULL AND name IN (${workers})`, now, here);
  const retired = db.all(`UPDATE session SET state='closed', ended=?, why='restore'
    WHERE name IN (${workers}) RETURNING name`, now, here);
  const interrupted = value(db, "restore.paused")?.workers ?? [];
  if (retired.length || interrupted.length) save(db, "restore.paused", { life, workers: interrupted.concat(retired.map(r => r.name)) });
}

function recoverBoard(file, opt, journal, encrypted, erased) {
  const db = new Store(file);
  try {
    db.exec(numberSQL);
    const { observedLives = [], peerReservations, nodeReservations, rotateIdentity,
      restoreId = "restore-" + randomUUID(), now = Date.now(), peerHeads = {} } = opt;
    const heads = db.tableInfo("head").length ? Object.fromEntries(db.all("SELECT name,n FROM head").map(h => [h.name, h.n])) : {};
    const { newerPeers } = compareOriginHeads(heads, peerHeads);
    if (newerPeers.length) throw Object.assign(problemOf("clash", "a peer has newer history; sync or take over instead"), { newerPeers });
    if (recorded(db, restoreId)) throw problemOf("clash", "this receipt belongs to the source board");
    const current = latest(db);
    const board = current?.board ?? value(db, "board.id") ?? incarnation();
    const life = Math.max(current?.life ?? 1, ...observedLives) + 1;
    const floors = combine(bounds(db), peerReservations, nodeReservations);
    return db.tx(() => {
      const next = advance(db, board, life, restoreId, now, "restore", floors);
      save(db, "board.id", board);
      save(db, "auth.invalidBefore", now);
      db.run("DELETE FROM local_page");
      db.run("UPDATE device SET state='cut',cut=?,pin=NULL WHERE kind='page'", now);
      db.run("UPDATE job SET state='unsure',why='Review after restore' WHERE state IN ('open','begun')");
      if (db.tableInfo("outbox").length) db.run("UPDATE outbox SET state='maybe' WHERE state='waiting'");
      const front = db.get("SELECT own FROM front WHERE id=1");
      const own = rotateIdentity ? identity() : front && JSON.parse(front.own);
      if (own) {
        db.run("UPDATE front SET own=?,board=?,life=?,incarnation=? WHERE id=1", JSON.stringify(own), board, life, next.incarnation);
        save(db, "server.fingerprint", own.pin);
      }
      const peerRow = db.tableInfo("identity").length && db.get("SELECT own FROM identity WHERE id=1");
      const peerOwn = peerRow && { ...JSON.parse(peerRow.own), ...(rotateIdentity ? identity() : {}), generation: { board, life, incarnation: next.incarnation } };
      retireWorkers(db, peerOwn?.id ?? "here", life, now);
      if (peerOwn) {
        db.run("UPDATE identity SET own=? WHERE id=1", JSON.stringify(peerOwn));
        if (db.tableInfo("ballot").length) db.run("DELETE FROM ballot");
      }
      if (db.tableInfo("file_mark").length) {
        db.run("INSERT OR REPLACE INTO file_mark(id, mark) VALUES (1, ?)", JSON.stringify(fileMark(file, peerOwn?.mark)));
      }
      if (rotateIdentity) {
        db.run("DELETE FROM server_key_state");
        db.run("UPDATE device SET state='cut',cut=?,pin=CASE WHEN kind='node' THEN pin END WHERE state!='cut'", now);
        db.run("UPDATE invite SET revoked=? WHERE revoked IS NULL", now);
      }
      return { board, life, incarnation: next.incarnation, restoreId, floors, at: now, encrypted, erased,
        fingerprint: value(db, "server.fingerprint"), identityPreserved: !rotateIdentity,
        accessReviewRequired: true, review, lastVerifiedSeq: journal.lastVerifiedSeq };
    });
  } finally { db.close(); }
}

function refreshFileMark(file) {
  const db = new DatabaseSync(file);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='file_mark'").get()) return;
    const hasIdentity = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='identity'").get();
    const row = hasIdentity && db.prepare("SELECT own FROM identity WHERE id=1").get();
    const hardware = row ? JSON.parse(row.own).mark : undefined;
    db.prepare("INSERT OR REPLACE INTO file_mark(id, mark) VALUES (1, ?)").run(JSON.stringify(fileMark(file, hardware)));
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally { db.close(); }
}

function publish(root, state, target, metadata, entries) {
  const dir = fs.mkdtempSync(path.join(path.dirname(state), ".restore-"));
  try {
    const file = path.join(dir, path.basename(target));
    fs.copyFileSync(path.join(root, "board.db"), file, fs.constants.COPYFILE_FICLONE);
    refreshFileMark(file);
    syncPath(file);
    fs.cpSync(path.join(root, "objects"), path.join(dir, "objects"), { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
    if (entries.length) writeAtomic(path.join(dir, "erased.ndjson"), formatErasureJournal(entries));
    const { life, incarnation, at, identityPreserved } = metadata;
    writeJsonAtomic(path.join(dir, "access-review.json"), { required: true, life, incarnation, restoredAt: at,
      invalidatedSessionsBefore: at, identityPreserved, checks: review });
    writeJsonAtomic(path.join(dir, "restore-receipt.json"), metadata);
    syncPath(dir);
    // A key import can pre-create state. Link the database last and never replace an existing target.
    if (!fs.existsSync(state)) fs.renameSync(dir, state);
    else {
      const names = fs.readdirSync(dir).filter(n => n !== path.basename(file));
      if (names.some(n => fs.lstatSync(path.join(state, n), { throwIfNoEntry: false }))) throw occupied();
      for (const name of names) fs.renameSync(path.join(dir, name), path.join(state, name));
      syncPath(state);
      fs.linkSync(file, target);
      syncPath(state);
    }
    syncPath(path.dirname(state));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function restoreBackup(backupDir, opt = {}) {
  const { targetRoot = ROOT, targetState: state = path.join(targetRoot, "state"), targetDb = path.join(state, path.basename(DB)),
    erasedFile, localErasedFile, secondCopyErased = [], offlineErasureSources = [], ackGap = false } = opt;
  if (boardActiveState(state, targetRoot)) throw occupied();
  if (fs.existsSync(targetDb)) return replay(state, targetDb, opt.restoreId);
  if (fs.existsSync(state) && fs.readdirSync(state).some(n => !["backup-keys.json", "hub.down"].includes(n))) throw occupied();
  if (erasedFile && !fs.existsSync(erasedFile)) throw problemOf("state", "the supplied erasure journal is missing");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "restore-")), scratch = path.join(root, "state");
  try {
    fs.mkdirSync(scratch, { mode: 0o700 });
    const access = keys(state, opt);
    const { encrypted, manifest } = await verifiedSnapshot(backupDir, scratch, access).catch(invalidBackup);
    const file = path.join(scratch, "erased.ndjson"), available = readErasureJournal(file);
    const { journals, missing } = newerJournals(backupDir, manifest, access);
    if (!fs.existsSync(file) && !erasedFile && !(localErasedFile && fs.existsSync(localErasedFile)) && !secondCopyErased.length)
      missing.push("erased.ndjson");
    const supplied = [available, readErasureJournal(localErasedFile), readErasureJournal(erasedFile), secondCopyErased];
    const identity = row => JSON.stringify([row.origin, row.ref, row.seq]);
    const verified = new Set(supplied.flat().map(identity));
    if (journals.some(row => !verified.has(identity(row)))) missing.push("newer managed backup");
    const journal = mergeErasureJournals([...supplied, journals],
      { offlineSources: [...offlineErasureSources, ...missing] });
    if (journal.gap && !ackGap) throw Object.assign(problemOf("state",
      "erasure coverage incomplete; supply a newer list or acknowledge the gap"), {
      gap: true, missingSources: journal.missingSources, lastVerifiedSeq: journal.lastVerifiedSeq
    });
    const db = path.join(scratch, "board.db");
    const erased = applyErasuresToCopy(db, path.join(scratch, "objects"), journal.entries);
    const metadata = recoverBoard(db, opt, journal, encrypted, erased);
    if (!opt.skipBoot) await bootTrial(null, root);
    fs.mkdirSync(path.dirname(state), { recursive: true, mode: 0o700 });
    publish(scratch, state, targetDb, metadata, journal.entries);
    return { ...metadata, ok: true, reused: false, db: targetDb };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

export function accessReviewAdvice(lang) {
  return lang === "zh"
    ? "恢复后尚未核对访问权限，其他设备暂时无法接入。请核对设备、邀请和权限，再运行 swarm server access-review --approve。"
    : "Access review pending after restore. Other devices cannot connect. Check devices, invitations and permissions, then run swarm server access-review --approve.";
}

export function isAccessReviewPending(stateDir = STATE) {
  const file = path.join(stateDir, "access-review.json");
  try { return !!readJsonSafe(file)?.required; }
  catch { return true; } // An unreadable review is never permission to reopen.
}

export function completeAccessReview(stateDir = STATE, { reviewedBy = "user", now = Date.now(), caller = local } = {}) {
  if (!atTerminal(caller)) {
    throw problemOf("right", "only the local owner in person may approve post-restore access review");
  }
  const file = path.join(stateDir, "access-review.json");
  const prior = readJsonSafe(file);
  if (!prior) return { ok: true, alreadyClear: true };
  writeJsonAtomic(file, { ...prior, required: false, reviewedBy, reviewedAt: now });
  return { ok: true, reviewedBy, reviewedAt: now };
}

export function handleAccessReview(stateDir = STATE, { approve = false, reviewedBy = "user", now = Date.now(), caller = local } = {}) {
  if (approve) return completeAccessReview(stateDir, { reviewedBy, now, caller });
  return { pending: isAccessReviewPending(stateDir) };
}

export async function fetchItem(hub, dir, ref, options = {}) {
  const { caller = local, canRead, extraErasures = [] } = options;
  if (!atTerminal(caller)) throw problemOf("right", "server.fetch requires the local installation owner in person");
  const sourceRef = ref.replace(/^A(\d+)$/, "artifact/$1").replace(/^(T\d+)$/, "task/$1");
  const match = /^(task|message|artifact)\/([\w-]+)$/.exec(sourceRef);
  if (!match) throw problemOf("usage", "fetch a task, message or artifact reference");
  const [, kind, id] = match, state = stateDirOf(hub);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "fetch-"));
  try {
    await verifiedSnapshot(dir, scratch, keys(state, options)).catch(invalidBackup);
    const file = path.join(scratch, "board.db");
    const entries = [...readErasureJournal(path.join(scratch, "erased.ndjson")),
      ...readErasureJournal(path.join(state, "erased.ndjson")), ...extraErasures];
    applyErasuresToCopy(file, path.join(scratch, "objects"), entries);
    const store = new Store(file, { readOnly: true });
    try {
      const row = kind === "task"
        ? store.get("SELECT * FROM task WHERE id=? OR number=?", id, Number(id.replace(/^T/, "")) || -1)
        : store.get("SELECT * FROM " + kind + " WHERE id=?", Number(id));
      if (!row || row.held || row.gone) throw problemOf("missing", "entry missing or erased");
      if (canRead && !canRead(kind, row, caller)) throw problemOf("right", "entry is unavailable under current rights");
      const source = new Objects({ store, now: hub.now });
      const imported = await hub.modules.watch.importItem(hub, kind, row, source, caller);
      return { ok: true, sourceRef, imported, say: `Imported ${ref} as ${imported.ref}.`, next: "swarm server show" };
    } finally { store.close(); }
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}
