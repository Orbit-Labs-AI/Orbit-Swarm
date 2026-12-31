import { kernel, root } from "./kernel.mjs";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  applyErasuresToCopy,
  backup,
  createBackupKeyStore,
  decryptBuffer,
  encryptBuffer,
  formatRecoveryKey,
  inspectSnapshotDb,
  latestVerifiedBackup,
  resolveProgramLaunch,
  listBackups,
  parseRecoveryKey,
  recordWipe,
  selectRetainedBackups,
  trial,
  witnessKey
} from "../core/backup.mjs";
import { generateBackupKey, HEADER_BYTES, MAGIC, TAG_BYTES } from "../core/backup-crypto.mjs";
import { begin } from "../core/main.mjs";
import { Objects } from "../core/object.mjs";
import { DB, socketAt } from "../core/paths.mjs";
const DB_NAME = path.basename(DB);

function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x100000000);
}

async function makeSeededBoard(label) {
  const dir = fs.mkdtempSync(path.join(root, label + "-"));
  const stateDir = path.join(dir, "state");
  const dbFile = path.join(stateDir, DB_NAME);
  const sock = socketAt("hub", dir, root);
  const started = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
  const { hub } = started;
  hub.objects = new Objects(hub);
  await hub.do("zone.open", { words: ["core", "Core"] });
  await hub.do("task.add", { words: ["Build backup"], options: { zone: "core" } });
  await hub.do("say", { words: ["@core", "Backup test message"] });

  // Store two large external objects (> 64 KiB so form=2 in state/objects/ab/<digest>).
  const payloadA = Buffer.alloc(70_000, 0x41);
  const payloadB = Buffer.alloc(72_000, 0x42);
  const rawA = await hub.objects.put(payloadA, { holder: "test/a" });
  const rawB = await hub.objects.put(payloadB, { holder: "test/b" });
  const objA = { digest: typeof rawA === "string" ? rawA : rawA.digest };
  const objB = { digest: typeof rawB === "string" ? rawB : rawB.digest };
  hub.tx(() => {
    hub.tables.artifact.add({
      kind: "doc", title: "Spec A", bytes: payloadA.length, digest: objA.digest, zone: "core", at: hub.now()
    });
    hub.tables.artifact.add({
      kind: "doc", title: "Spec A Copy (shared digest)", bytes: payloadA.length, digest: objA.digest, zone: "core", at: hub.now()
    });
    hub.tables.artifact.add({
      kind: "doc", title: "Secret B", bytes: payloadB.length, digest: objB.digest, zone: "core", at: hub.now()
    });
  });

  return { dir, stateDir, dbFile, sock, hub, end: started.end, objA, objB, payloadA, payloadB };
}

describe("K3 S146 AES-256-GCM encryption, key store and witness key", () => {
  test("S146 encryptBuffer/decryptBuffer round-trips random payloads and rejects tampering, path swap, wrong key or truncation", () => {
    const rand = seeded(1462026);
    const key1 = generateBackupKey();
    const key2 = generateBackupKey();

    for (let i = 0; i < 40; i++) {
      const len = Math.floor(rand() * 4096);
      const plain = Buffer.alloc(len);
      for (let j = 0; j < len; j++) plain[j] = Math.floor(rand() * 256);
      const rel = `objects/${String(i).padStart(2, "0")}/item-${i}`;
      const enc = encryptBuffer(plain, key1, rel);
      assert.ok(enc.subarray(0, 4).equals(MAGIC));
      assert.equal(enc.length, HEADER_BYTES + len + TAG_BYTES);
      const dec = decryptBuffer(enc, key1, rel);
      assert.ok(dec.equals(plain));

      // Swapped relativePath (AAD mismatch) must fail closed.
      assert.throws(() => decryptBuffer(enc, key1, rel + "-other"), err => err.code === "broken");
      // Wrong key must fail closed.
      assert.throws(() => decryptBuffer(enc, key2, rel), err => err.code === "broken");
      // Tampered ciphertext/tag byte must fail closed.
      const flipped = Buffer.from(enc);
      flipped[HEADER_BYTES + (len ? Math.floor(rand() * len) : 0)] ^= 0x01;
      assert.throws(() => decryptBuffer(flipped, key1, rel), err => err.code === "broken");
    }

    // Truncated envelope rejected.
    assert.throws(() => decryptBuffer(Buffer.from("SWB1short"), key1, "board.db"), err => err.code === "broken");
  });

  test("S146 recovery key formatting detects typos; key store enforces showOnce, rotate retains old keys; witnessKey exports serializable kid", () => {
    const dir = fs.mkdtempSync(path.join(root, "ks-"));
    const ks = createBackupKeyStore({ stateDir: dir });

    const first = ks.showOnce();
    assert.match(first.recoveryKey, /^SWB1-/);
    assert.throws(() => ks.showOnce(), err => err.code === "state");

    const parsed = parseRecoveryKey(first.recoveryKey);
    assert.equal(parsed.length, 32);
    // Flip one hex digit -> checksum mismatch.
    const bad = first.recoveryKey.slice(0, -1) + (first.recoveryKey.endsWith("0") ? "1" : "0");
    assert.throws(() => parseRecoveryKey(bad), err => err.code === "broken");

    const rotated = ks.rotate();
    assert.notEqual(rotated.keyId, first.keyId);
    assert.throws(() => ks.showOnce(), { code: "state" }, "rotate already displayed this recovery key");
    // Old key remains retrievable for decrypting older backups.
    assert.ok(ks.getKey(first.keyId).key.equals(parsed));
    assert.ok(ks.getKey(rotated.keyId).key.equals(rotated.key));

    // Import into a fresh key store restores exact key.
    const dir2 = fs.mkdtempSync(path.join(root, "ks2-"));
    const ks2 = createBackupKeyStore({ stateDir: dir2 });
    const imp = ks2.importKey(first.recoveryKey);
    assert.equal(imp.keyId, first.keyId);
    assert.ok(ks2.getKey(first.keyId).key.equals(parsed));

    // Copies-only witness sealing key returns serializable string kid (8B base64url) + 32B key.
    const wk1 = witnessKey({ stateDir: dir });
    const wk2 = witnessKey({ stateDir: dir });
    assert.equal(typeof wk1.kid, "string");
    assert.equal(Buffer.from(wk1.kid, "base64url").length, 8);
    assert.equal(wk1.key.length, 32);
    assert.equal(wk1.kid, wk2.kid);
    assert.ok(wk1.key.equals(wk2.key));
  });

  test("M7.2 pure retention keeps 7 daily, 4 Sunday weekly and 2 pre-update backups", () => {
    const dayMs = 86_400_000;
    const base = Date.UTC(2026, 0, 4, 4, 0, 0); // Sunday
    const entries = [];
    for (let d = 0; d < 40; d++) {
      entries.push({ name: `night-${d}`, at: base + d * dayMs, why: "night" });
    }
    for (let u = 0; u < 4; u++) {
      entries.push({ name: `upd-${u}`, at: base + (u * 5) * dayMs, why: "update" });
    }
    const { keep, drop } = selectRetainedBackups(entries, { daily: 7, weekly: 4, keepUpdates: 2 });
    const keepNames = new Set(keep.map(e => e.name));
    // Latest 7 daily kept
    for (let d = 33; d < 40; d++) assert.ok(keepNames.has(`night-${d}`));
    // Latest 2 update backups kept, older 2 dropped
    assert.ok(keepNames.has("upd-3") && keepNames.has("upd-2"));
    assert.ok(!keepNames.has("upd-0") && !keepNames.has("upd-1"));
    // At least 4 Sundays preserved
    const keptSundays = keep.filter(e => e.why === "night" && new Date(e.at).getUTCDay() === 0);
    assert.ok(keptSundays.length >= 4);
    assert.equal(keep.length + drop.length, entries.length);
  });
});

describe("K3 verified backup, GC coordination, trial verification, erasure barrier and S146 second copy", () => {
  test("M7.2 a reverse trial can read and write the candidate's migrated scratch, never the archive", async t => {
    const { kernel } = await import("./kernel.mjs");
    const home = fs.mkdtempSync(path.join(root, "reverse-"));
    const db = path.join(home, "state", DB_NAME);
    fs.mkdirSync(path.dirname(db));
    const hub = kernel(t, db);
    await assert.rejects(backup({ root: home, hub, why: "../outside" }), { code: "usage" });
    const copy = await backup({ root: home, hub, skipBoot: true });
    function version(name, sql) {
      const dir = path.join(home, name);
      fs.mkdirSync(path.join(dir, "core"), { recursive: true });
      fs.writeFileSync(path.join(dir, "core", "main.mjs"), `
        import { begin } from "${new URL("../core/main.mjs", import.meta.url)}";
        const { hub, end } = await begin({port:null});
        hub.store.exec("${sql}");
        process.once("SIGTERM", async () => { await end(); process.exit(0); });
        process.send("ready");
      `);
      return dir;
    }
    const next = version("next", "CREATE TABLE candidate (n INTEGER)");
    const previous = version("previous", "INSERT INTO candidate VALUES (1)");
    const nextWithCol = path.join(home, "next-col");
    fs.mkdirSync(path.join(nextWithCol, "core"), { recursive: true });
    fs.writeFileSync(path.join(nextWithCol, "core", "main.mjs"), `
      import { begin } from "${new URL("../core/main.mjs", import.meta.url)}";
      const { hub, end } = await begin({port:null});
      hub.store.declare("CREATE TABLE IF NOT EXISTS type_held (id INTEGER PRIMARY KEY, scope TEXT NOT NULL, body TEXT NOT NULL, caller TEXT NOT NULL, at INTEGER NOT NULL, options TEXT, extra_rev TEXT)");
      hub.store.exec("CREATE TABLE candidate (n INTEGER)");
      process.once("SIGTERM", async () => { await end(); process.exit(0); });
      process.send("ready");
    `);
    const result = await trial(nextWithCol, copy.dir, { phase: "forward", reverseProgram: previous });
    assert.equal(result.reverse?.ok, true);
    using check = new DatabaseSync(path.join(copy.dir, DB_NAME), { readOnly: true });
    assert.equal(check.prepare("SELECT 1 FROM sqlite_schema WHERE name='candidate'").get(), undefined);
    await assert.rejects(trial(next, copy.dir, { reverseProgram: version("bad", "SELECT * FROM incompatible") }),
      { code: "broken" });
  });

  test("M7.2 S146 verified live backup, encrypted second copy with read-back, reuse by digest and sanitized list", async t => {
    const board = await makeSeededBoard("bk-live");
    t.after(() => board.end());

    const remoteDir = fs.mkdtempSync(path.join(root, "remote-"));
    fs.writeFileSync(path.join(remoteDir, ".swarm-mount"), "");
    const ks = createBackupKeyStore({ stateDir: board.stateDir });
    const { keyId, key } = ks.ensureKey();

    const tracked = [];
    board.hub.track = (pid, active) => tracked.push({ pid, active });
    // 1. Live verified backup + encrypted S146 second copy (boots trial hub in SWARM_MODE=trial!).
    const res1 = await backup({
      why: "night",
      hub: board.hub,
      root: board.dir,
      stateDir: board.stateDir,
      dbFile: board.dbFile,
      backupTo: remoteDir,
      backupEncrypt: true,
      key,
      now: Date.UTC(2026, 11, 31, 4, 0, 0)
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.manifest.tried.ok, true);
    assert.ok(tracked.some(event => event.active), "the keeper must own the backup worker process group");
    for (const { pid } of tracked) {
      assert.deepEqual(tracked.filter(e => e.pid === pid).map(e => e.active), [true, false]);
    }
    assert.equal(res1.manifest.objects, 2);
    assert.ok(res1.manifest.tried.read.length >= 2);
    assert.equal(res1.second.ok, true);
    assert.equal(res1.second.encrypted, true);
    assert.ok(res1.second.verifiedReadBack >= 4); // board.db + 2 objects + manifest

    // Verify plain meta.json holds no business names or paths; encrypted board.db starts with SWB1.
    const meta = JSON.parse(fs.readFileSync(path.join(res1.second.dir, "meta.json"), "utf8"));
    assert.equal(meta.encrypted, true);
    assert.equal(meta.keyId, keyId);
    assert.doesNotMatch(JSON.stringify(meta), /Build backup|Spec A|Secret B|swarm\.db/);
    assert.ok(fs.readFileSync(path.join(res1.second.dir, "board.db.swb1")).subarray(0, 4).equals(MAGIC));

    // Trial verification directly against the encrypted remote backup with fullHash=true succeeds!
    const remoteTry = await trial(null, res1.second.dir, { fullHash: true, keyStore: ks, skipBoot: true });
    assert.equal(remoteTry.ok, true);
    assert.equal(remoteTry.encrypted, true);
    assert.equal(remoteTry.objectsChecked, 2);

    // 2. Second backup reuses already-encrypted objects in backupTo/objects by digest.
    const res2 = await backup({
      why: "hand",
      hub: board.hub,
      root: board.dir,
      stateDir: board.stateDir,
      dbFile: board.dbFile,
      backupTo: remoteDir,
      backupEncrypt: true,
      key,
      callKey: "hand-1",
      skipBoot: true,
      now: Date.UTC(2026, 11, 31, 5, 0, 0)
    });
    assert.equal(res2.second.ok, true);
    assert.equal(res2.second.reusedObjects, 2);

    // Same callKey returns cached result without making a duplicate backup.
    const res2Again = await backup({
      why: "hand",
      hub: board.hub,
      root: board.dir,
      stateDir: board.stateDir,
      dbFile: board.dbFile,
      callKey: "hand-1",
      skipBoot: true
    });
    assert.equal(res2Again.dir, res2.dir);

    const { readBackupObject } = await import("../core/backup.mjs");
    const { stateDir, objA: { digest }, payloadA } = board;
    const localObject = path.join(res2.dir, "objects", digest.slice(0, 2), digest);
    assert.deepEqual(await readBackupObject(stateDir, digest, payloadA.length), payloadA);
    await assert.rejects(readBackupObject(stateDir, "../board.db"), { code: "broken" });
    fs.unlinkSync(localObject);
    assert.equal(await readBackupObject(stateDir, digest, payloadA.length), null);
    const fromSecond = () => readBackupObject(stateDir, digest, payloadA.length, { backupTo: remoteDir });
    assert.deepEqual(await fromSecond(), payloadA);
    const tombstones = path.join(res2.second.dir, "erased.ndjson.swb1");
    const erased = JSON.stringify({ ref: "artifact/1", digests: [digest], at: 2, seq: 3 });
    fs.writeFileSync(tombstones, encryptBuffer(erased, key, "erased.ndjson"));
    assert.ok(await fromSecond() === null, "a newer remote wipe prevents local repair");
    fs.writeFileSync(tombstones, "broken");
    await assert.rejects(fromSecond(), { code: "broken" });
    fs.unlinkSync(tombstones);
    const other = path.join(remoteDir, "objects", digest.slice(0, 2), digest + ".swb1");
    fs.unlinkSync(other);
    await assert.rejects(trial(null, res2.second.dir, { key, skipBoot: true }), { code: "broken" });
    fs.writeFileSync(localObject, "damaged");
    await assert.rejects(readBackupObject(stateDir, digest, payloadA.length), { code: "broken" });
    fs.writeFileSync(localObject, payloadA);
    fs.writeFileSync(path.join(stateDir, "erased.ndjson"), JSON.stringify({ ref: "A1", digests: [digest] }));
    assert.equal(await readBackupObject(stateDir, digest, payloadA.length, { backupTo: remoteDir }), null);

    // 3. listBackups hides paths, digests, sample refs and keys.
    const listed = listBackups(board.stateDir);
    assert.equal(listed.length, 2);
    const serialized = JSON.stringify(listed);
    assert.doesNotMatch(serialized, new RegExp(board.objA.digest));
    assert.doesNotMatch(serialized, /state\/backups|Spec A|SWB1/);
  });

  test("M7.2 S146 missing object aborts backup; corrupt byte caught by full trial; bad remote fails closed preserving prior remote and local", async t => {
    const board = await makeSeededBoard("bk-fault");
    t.after(() => board.end());
    const remoteDir = fs.mkdtempSync(path.join(root, "remote-fault-"));
    fs.writeFileSync(path.join(remoteDir, ".swarm-mount"), "");
    const ks = createBackupKeyStore({ stateDir: board.stateDir });
    const { key } = ks.ensureKey();

    // First good backup to local + encrypted remote.
    const good = await backup({
      why: "night",
      hub: board.hub,
      root: board.dir,
      stateDir: board.stateDir,
      dbFile: board.dbFile,
      backupTo: remoteDir,
      backupEncrypt: true,
      key,
      skipBoot: true,
      now: Date.UTC(2026, 11, 30, 4, 0, 0)
    });
    assert.equal(good.ok, true);
    assert.equal(good.second.ok, true);

    // S146: backupEncrypt=false OR missing key OR missing mount MUST fail closed (never write plaintext, never invalidate local).
    const noPlain = await backup({
      why: "hand",
      hub: board.hub,
      root: board.dir,
      stateDir: board.stateDir,
      dbFile: board.dbFile,
      backupTo: remoteDir,
      backupEncrypt: false,
      key,
      skipBoot: true,
      now: Date.UTC(2026, 11, 31, 4, 0, 0)
    });
    assert.equal(noPlain.ok, true);
    assert.equal(noPlain.second.ok, false);
    assert.match(noPlain.second.error, /plaintext/);
    // Prior encrypted remote copy is intact!
    assert.ok(fs.existsSync(path.join(good.second.dir, "meta.json")));

    const noKey = await backup({
      why: "hand",
      hub: board.hub,
      root: board.dir,
      stateDir: board.stateDir,
      dbFile: board.dbFile,
      backupTo: remoteDir,
      backupEncrypt: true,
      key: null,
      skipBoot: true,
      now: Date.UTC(2026, 11, 31, 4, 1, 0)
    });
    assert.equal(noKey.ok, true);
    assert.equal(noKey.second.ok, false);
    assert.match(noKey.second.error, /key unavailable/);

    // Tamper one byte of an encrypted remote file -> trial rejects with broken.
    const encDbPath = path.join(good.second.dir, "board.db.swb1");
    const tampered = Buffer.from(fs.readFileSync(encDbPath));
    tampered[HEADER_BYTES + 10] ^= 0xff;
    fs.writeFileSync(encDbPath, tampered);
    await assert.rejects(
      trial(null, good.second.dir, { fullHash: true, key, skipBoot: true }),
      err => err.code === "broken"
    );

    // Tamper one byte of a local backup object (keeping exact file length!) -> fullHash trial catches hash mismatch!
    const localObjPath = path.join(good.dir, "objects", board.objB.digest.slice(0, 2), board.objB.digest);
    // Unlink hardlink first so we only corrupt the backup copy, not live object store.
    const copyBytes = Buffer.from(fs.readFileSync(localObjPath));
    copyBytes[100] ^= 0x01;
    fs.rmSync(localObjPath);
    fs.writeFileSync(localObjPath, copyBytes);
    await assert.rejects(
      trial(null, good.dir, { fullHash: true, skipBoot: true }),
      err => err.code === "broken" && /hash mismatch/.test(err.message)
    );

    // Remove an external object from live store -> new backup MUST fail and leave no partial directory behind.
    const liveObjB = path.join(board.stateDir, "objects", board.objB.digest.slice(0, 2), board.objB.digest);
    fs.rmSync(liveObjB);
    await assert.rejects(
      backup({
        why: "hand",
        hub: board.hub,
        root: board.dir,
        stateDir: board.stateDir,
        dbFile: board.dbFile,
        skipBoot: true,
        now: Date.UTC(2026, 11, 31, 4, 2, 0)
      }),
      err => err.code === "broken" && /missing referenced object/.test(err.message)
    );
    // Staging cleaned up (no .new-* left behind).
    const leftover = fs.readdirSync(path.join(board.stateDir, "backups")).filter(n => n.startsWith(".new-"));
    assert.deepEqual(leftover, []);
  });

  test("M7.2 erasure barrier fans out to local and encrypted remote (atomic re-encrypt) and preserves shared digests", async t => {
    const board = await makeSeededBoard("bk-erase");
    t.after(() => board.end());
    const remoteDir = fs.mkdtempSync(path.join(root, "remote-erase-"));
    fs.writeFileSync(path.join(remoteDir, ".swarm-mount"), "");
    const key = generateBackupKey();

    const snap = await backup({
      why: "night",
      hub: board.hub,
      root: board.dir,
      stateDir: board.stateDir,
      dbFile: board.dbFile,
      backupTo: remoteDir,
      backupEncrypt: true,
      key,
      skipBoot: true,
      now: Date.UTC(2026, 11, 31, 4, 0, 0)
    });

    // Artifact 1 and Artifact 2 share objA.digest; Artifact 3 exclusively references objB.digest.
    // Wipe Artifact 1 (shared digest!) and Artifact 3 (exclusive digest!).
    const r1 = await recordWipe(
      board.stateDir,
      { ref: "artifact/1", digests: [board.objA.digest], at: Date.now(), seq: 10 },
      { backupTo: remoteDir, key }
    );
    const r2 = await recordWipe(
      board.stateDir,
      { ref: "artifact/3", digests: [board.objB.digest], at: Date.now(), seq: 11 },
      { backupTo: remoteDir, key }
    );
    assert.equal(r1.localUpdated, 1);
    assert.equal(r2.remoteUpdated, 1);

    // Remote erased.ndjson.swb1 must be valid SWB1 ciphertext (never plaintext appended!).
    const encErased = fs.readFileSync(path.join(snap.second.dir, "erased.ndjson.swb1"));
    assert.ok(encErased.subarray(0, 4).equals(MAGIC));
    const plainErased = decryptBuffer(encErased, key, "erased.ndjson").toString("utf8");
    assert.match(plainErased, /artifact\/1/);
    assert.match(plainErased, /artifact\/3/);
    const remoteFile = ({ digest }) => path.join(remoteDir, "objects", digest.slice(0, 2), digest + ".swb1");
    assert.equal(fs.existsSync(remoteFile(board.objA)), true);
    assert.equal(fs.existsSync(remoteFile(board.objB)), false);
    const replay = await trial(null, snap.second.dir, { key, skipBoot: true });
    assert.equal(replay.objectsChecked, 1);
    assert.equal(replay.erased.applied, 2);

    // Applying erasures on a scratch copy deletes artifact/1 & artifact/3 & objB file,
    // while PRESERVING objA file because artifact/2 still validly references objA.digest!
    const scratch = fs.mkdtempSync(path.join(root, "erase-check-"));
    fs.cpSync(snap.dir, scratch, { recursive: true });
    const stats = applyErasuresToCopy(
      path.join(scratch, "board.db"),
      path.join(scratch, "objects"),
      [
        { ref: "artifact/1", digests: [board.objA.digest], at: 1, seq: 10 },
        { ref: "A3", digests: [board.objB.digest], at: 2, seq: 11 }
      ]
    );
    assert.equal(stats.applied, 2);
    assert.equal(stats.unlinked, 1); // objB unlinked
    assert.equal(stats.preservedShared, 1); // objA preserved!
    assert.equal(fs.existsSync(path.join(scratch, "objects", board.objA.digest.slice(0, 2), board.objA.digest)), true);
    assert.equal(fs.existsSync(path.join(scratch, "objects", board.objB.digest.slice(0, 2), board.objB.digest)), false);

    // Verify latestVerifiedBackup ignores staging/unverified dirs.
    fs.mkdirSync(path.join(board.stateDir, "backups", "9999-99-99-unverified"), { recursive: true });
    const latest = latestVerifiedBackup(board.stateDir);
    assert.equal(latest.name, snap.name);
  });

  test("K3 review regressions: multipart form=3 expands chunks, callKey scoped per board + checks existence, release tree layout", async t => {
    const { chunk } = await import("../core/object.mjs");
    const { kernel } = await import("./kernel.mjs");

    // 1. Multipart (form = 3) artifact: only chunk (form = 2) files are expected, never the whole digest.
    const dirA = fs.mkdtempSync(path.join(root, "mp-a-"));
    fs.mkdirSync(path.join(dirA, "state"), { recursive: true });
    const dbA = path.join(dirA, "state", DB_NAME);
    const hubA = kernel(t, dbA);
    const payload = Buffer.alloc(chunk + 17, 66);
    const wholeDigest = await hubA.objects.put(payload, { holder: "test/mp" });
    hubA.tx(() => hubA.tables.artifact.add({ kind: "doc", title: "Big", bytes: payload.length, digest: wholeDigest, zone: "core", at: hubA.now() }));
    assert.equal(hubA.objects.info(wholeDigest).form, 3);
    const parts = hubA.objects.parts(wholeDigest);
    assert.ok(parts.length >= 2);
    const snapInfo = inspectSnapshotDb(dbA, { extraDigests: [wholeDigest] });
    assert.equal(snapInfo.expected.has(wholeDigest), false);
    const physicalParts = parts.filter(p => hubA.objects.info(p.digest).form === 2);
    const inlineParts = parts.filter(p => hubA.objects.info(p.digest).form < 2);
    assert.ok(physicalParts.length >= 1);
    for (const p of physicalParts) assert.equal(snapInfo.expected.has(p.digest), true);
    for (const p of inlineParts) assert.equal(snapInfo.expected.has(p.digest), false);

    // Real backup of multipart board succeeds and copies physical chunk files only.
    const snapA = await backup({ hub: hubA, root: dirA, stateDir: path.join(dirA, "state"), dbFile: dbA, callKey: "shared-k", skipBoot: true });
    assert.equal(snapA.ok, true);
    assert.equal(snapA.manifest.objects, physicalParts.length);

    // 2. Same callKey on a second independent board creates a distinct backup under board B's root.
    const dirB = fs.mkdtempSync(path.join(root, "mp-b-"));
    fs.mkdirSync(path.join(dirB, "state"), { recursive: true });
    const dbB = path.join(dirB, "state", DB_NAME);
    kernel(t, dbB);
    const snapB = await backup({ root: dirB, stateDir: path.join(dirB, "state"), dbFile: dbB, callKey: "shared-k", skipBoot: true });
    const options = { why: "night", root: dirB, now: Date.parse("2026-12-31T12:00:00Z"),
      callKey: "backup-2026-12-31", skipBoot: true };
    const nightly = await backup(options);
    assert.equal(nightly.name, "2026-12-31");
    assert.equal((await backup(options)).dir, nightly.dir);
    assert.notEqual(snapB.dir, snapA.dir);
    assert.ok(snapB.dir.startsWith(dirB + path.sep));

    // Removing cached dir forces rebuild on next call with same callKey.
    fs.rmSync(snapB.dir, { recursive: true, force: true });
    const snapB2 = await backup({ root: dirB, stateDir: path.join(dirB, "state"), dbFile: dbB, callKey: "shared-k", skipBoot: true });
    assert.ok(fs.existsSync(path.join(snapB2.dir, "manifest.json")));

    // 3. Release tree layout resolves app/core/main.mjs, bundled node/bin/node and app/web.
    const rel = fs.mkdtempSync(path.join(root, "rel-tree-"));
    fs.mkdirSync(path.join(rel, "app", "core"), { recursive: true });
    fs.mkdirSync(path.join(rel, "app", "web"), { recursive: true });
    fs.mkdirSync(path.join(rel, "node", "bin"), { recursive: true });
    fs.writeFileSync(path.join(rel, "app", "core", "main.mjs"), "// release main\n");
    fs.writeFileSync(path.join(rel, "node", "bin", "node"), "");
    const launch = resolveProgramLaunch(rel);
    assert.equal(launch.entry, path.join(rel, "app", "core", "main.mjs"));
    assert.equal(launch.execPath, path.join(rel, "node", "bin", "node"));
    assert.equal(launch.webDir, path.join(rel, "app", "web"));
  });

  test("0.1.0 harness table without dir column upgrades cleanly and preserves rollback schema baseline", async t => {
    const dir = fs.mkdtempSync(path.join(root, "v010-harness-dir-"));
    const dbPath = path.join(dir, DB_NAME);
    const db = new DatabaseSync(dbPath);
    db.exec(`
      PRAGMA user_version = 1;
      CREATE TABLE harness (
        id TEXT PRIMARY KEY, path TEXT, version TEXT, state TEXT NOT NULL,
        good TEXT, proof TEXT, accounts TEXT, models TEXT,
        use INTEGER NOT NULL DEFAULT 1, most INTEGER, trust TEXT, home INTEGER,
        about TEXT, why TEXT, checked INTEGER
      ) WITHOUT ROWID;
      INSERT INTO harness(id, version, state, use) VALUES ('claude', '2.1.358', 'good', 1);
    `);
    db.close();
    const hub = kernel(t, dbPath);
    const row = hub.tables.harness.get("claude");
    assert.equal(row.version, "2.1.358");
    assert.equal(row.state, "good");
    assert.equal(row.dir, null);
    hub.tables.harness.set("claude", { dir: "/tmp/claude-acc2" });
    assert.equal(hub.tables.harness.get("claude").dir, "/tmp/claude-acc2");
    const baseline = hub.store.value("SELECT cols FROM _schema_columns WHERE tbl = 'harness'");
    assert.ok(baseline && !JSON.parse(baseline).includes("dir"),
      "0.1.0 rollback baseline must exclude additive dir column so 0.1.0 can reopen without losing data");
    // Rollback check: 0.1.0 harness schema (without dir) reopens the upgraded board without error or data loss
    assert.doesNotThrow(() => hub.store.declare(`CREATE TABLE IF NOT EXISTS harness (
      id TEXT PRIMARY KEY, path TEXT, version TEXT, state TEXT NOT NULL,
      good TEXT, proof TEXT, accounts TEXT, models TEXT,
      use INTEGER NOT NULL DEFAULT 1, most INTEGER, trust TEXT, home INTEGER,
      about TEXT, why TEXT, checked INTEGER
    ) WITHOUT ROWID;`));
    assert.equal(hub.tables.harness.get("claude").version, "2.1.358");
  });

  test("M7.2 interrupted backup cleans orphaned backup/* and copy/* pins and stale .new-* staging dirs while preserving active locks and verdict pins", async t => {
    const { cleanupBackupStaging } = await import("../core/backup.mjs");
    const { processLock } = await import("../core/release.mjs");
    const dir = fs.mkdtempSync(path.join(root, "m72-cleanup-"));
    const stateDir = path.join(dir, "state");
    const backupsDir = path.join(stateDir, "backups");
    fs.mkdirSync(backupsDir, { recursive: true });
    const hub = kernel(t, path.join(stateDir, DB_NAME));

    const digest = await hub.objects.put(Buffer.from("payload-for-pin-cleanup"));
    hub.objects.activeCopies.add("backup/live-copy");
    hub.objects.pin(digest, "backup/live-copy");
    let released = false;
    const releaseActiveCopy = () => {
      if (released) return;
      released = true;
      hub.objects.free("backup/live-copy");
    };
    t.after(() => { if (!released && !hub.closing) releaseActiveCopy(); });

    // Simulate leaked pins from a killed mid-backup hub plus a durable verdict pin.
    hub.store.run("INSERT OR REPLACE INTO pin(holder,digest,until) VALUES(?,?,NULL)", "backup/2026-12-31/crashed", digest);
    hub.store.run("INSERT OR REPLACE INTO pin(holder,digest,until) VALUES(?,?,NULL)", "copy/crashed-copy", digest);
    hub.store.run("INSERT OR REPLACE INTO pin(holder,digest,until) VALUES(?,?,NULL)", "verdict/keep-me", digest);

    // Simulate one orphaned staging dir and one actively locked staging dir.
    const orphanStage = path.join(backupsDir, ".new-orphan");
    const activeStage = path.join(backupsDir, ".new-active");
    fs.mkdirSync(orphanStage, { recursive: true });
    fs.writeFileSync(path.join(orphanStage, "partial.db"), "partial");
    fs.mkdirSync(activeStage, { recursive: true });
    const releaseLock = processLock(activeStage + ".lock");
    t.after(() => { releaseLock?.(); fs.rmSync(activeStage + ".lock", { force: true }); });

    const reclaimed = hub.objects.reclaimCopyPins();
    assert.equal(reclaimed, 2, "must delete only orphaned backup/* and copy/* pins");
    const holders = hub.store.all("SELECT holder FROM pin ORDER BY holder").map(r => r.holder);
    assert.deepEqual(holders, ["backup/live-copy", "verdict/keep-me"]);

    const removed = cleanupBackupStaging(backupsDir);
    assert.equal(removed, 1);
    assert.equal(fs.existsSync(orphanStage), false, "orphaned .new-* staging dir must be removed");
    assert.equal(fs.existsSync(activeStage), true, "actively locked .new-* staging dir must be preserved");

    // Releasing lock + running a clean backup removes the now-stale staging dir and leaves zero leaked backup/* pins.
    releaseLock();
    fs.rmSync(activeStage + ".lock", { force: true });
    releaseActiveCopy();
    const snap = await backup({ root: dir, stateDir, dbFile: path.join(stateDir, DB_NAME), skipBoot: true });
    assert.ok(fs.existsSync(path.join(snap.dir, "manifest.json")));
    assert.equal(fs.existsSync(activeStage), false);
    const remaining = hub.store.all("SELECT holder FROM pin ORDER BY holder").map(r => r.holder);
    assert.deepEqual(remaining, ["verdict/keep-me"]);
  });
});
