import { root } from "./kernel.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { backup, createBackupKeyStore, recordWipe } from "../core/backup.mjs";
import { generateBackupKey } from "../core/backup-crypto.mjs";
import { begin } from "../core/main.mjs";
import { archive } from "../surface/program.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Objects } from "../core/object.mjs";
import { DB, socketAt } from "../core/paths.mjs";
const DB_NAME = path.basename(DB);
const execFileAsync = promisify(execFile);
import {
  advanceGeneration,
  compareOriginHeads,
  completeAccessReview,
  fetchItem,
  generation,
  isAccessReviewPending,
  mergeErasureJournals,
  restoreBackup,
  tryBackup
} from "../core/restore.mjs";

async function createLiveBoard(tag) {
  const dir = fs.mkdtempSync(path.join(root, tag + "-"));
  const stateDir = path.join(dir, "state");
  const dbFile = path.join(stateDir, DB_NAME);
  const sock = socketAt("hub", dir, root);
  const started = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
  const { hub } = started;
  hub.objects = new Objects(hub);
  hub.store.run("INSERT OR REPLACE INTO setting VALUES ('server.fingerprint', ?)", JSON.stringify("fp-trusted-abc123"));
  hub.store.run("INSERT OR REPLACE INTO head (name, n, sum, at, base, baseSum) VALUES ('studio', 50, 'abc', ?, 0, '')", Date.now());
  hub.store.run("INSERT OR REPLACE INTO used_block(kind,first,used) VALUES ('run',0,10500)");
  await hub.do("zone.open", { words: ["core", "Core"] });
  await hub.do("task.add", { words: ["Original task"], options: { zone: "core" } });
  await hub.do("say", { words: ["@core", "Original message"] });

  const filePayload = Buffer.alloc(68_000, 0x5a);
  const digest = await hub.objects.put(filePayload, { holder: "test/restore" });
  hub.tx(() => {
    hub.tables.artifact.add({
      kind: "doc", title: "Important Spec", bytes: filePayload.length, digest, zone: "core", at: hub.now()
    });
    hub.tables.artifact.add({
      kind: "doc", title: "Private To Erase", body: "secret words", bytes: 12, zone: "core", at: hub.now()
    });
  });

  return { dir, stateDir, dbFile, sock, hub, end: started.end, digest, filePayload };
}

describe("K4 isolated try, cold restore, S46 generations and S45 single-item fetch", () => {
  test("M7.2 tryBackup defaults to latest verified manifest, ignores unverified dirs, and verifies local and encrypted copies", async t => {
    const board = await createLiveBoard("try-board");
    t.after(() => board.end());
    const remoteDir = fs.mkdtempSync(path.join(root, "try-remote-"));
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

    // Create a lexicographically later unverified directory and staging dir -> tryBackup must skip both.
    fs.mkdirSync(path.join(board.stateDir, "backups", "9999-99-99"), { recursive: true });
    fs.mkdirSync(path.join(board.stateDir, "backups", ".new-staging"), { recursive: true });

    const localDrill = await tryBackup(null, { stateDir: board.stateDir, skipBoot: true });
    assert.equal(localDrill.ok, true);
    assert.equal(localDrill.backup, snap.name);
    assert.equal(localDrill.objectsChecked, 1);
    assert.equal(localDrill.objectsTotal, 1);

    const encDrill = await tryBackup(snap.second.dir, { key, skipBoot: true });
    assert.equal(encDrill.ok, true);
    assert.equal(encDrill.encrypted, true);
    assert.equal(encDrill.objectsChecked, 1);
  });

  test("S46 M7.2 restoring same snapshot twice with >10,000 reserved numbers never reuses life/incarnation/IDs; newer peer & erasure gap block; access review gates ingress", async t => {
    const board = await createLiveBoard("restore-src");
    t.after(() => board.end());
    const remoteDir = fs.mkdtempSync(path.join(root, "restore-remote-"));
    fs.writeFileSync(path.join(remoteDir, ".swarm-mount"), "");
    const ks = createBackupKeyStore({ stateDir: board.stateDir });
    const { key } = ks.ensureKey();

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

    // Wipe artifact/2 after snapshot so restore must enforce erasure barrier.
    await recordWipe(board.stateDir, { ref: "artifact/2", digests: [], at: Date.now(), seq: 77 }, { backupTo: remoteDir, key });

    // 1. Newer peer blocks restore (per-origin comparison, not local seq).
    const dstBlocked = fs.mkdtempSync(path.join(root, "dst-peer-"));
    await assert.rejects(
      restoreBackup(snap.dir, { targetRoot: dstBlocked, peerHeads: { peerA: { studio: 60 } } }),
      err => err.code === "clash" && err.newerPeers.length === 1
    );

    // 2. Offline erasure source pauses restore until owner acknowledges gap; corruption can NEVER be acked away.
    const dstGap = fs.mkdtempSync(path.join(root, "dst-gap-"));
    await assert.rejects(
      restoreBackup(snap.dir, { targetRoot: dstGap, offlineErasureSources: ["usb-ssd"] }),
      err => err.code === "state" && err.gap === true
    );

    // 3. Restore #1 from encrypted second copy -> preserves fingerprint, enforces erasure, sets access review gate, allocates life > 1 and floor >= 10500.
    const occupied = fs.mkdtempSync(path.join(root, "occupied-"));
    const previous = path.join(occupied, "state", "objects", "mine");
    fs.mkdirSync(path.dirname(previous), { recursive: true });
    fs.writeFileSync(previous, "untouched");
    await assert.rejects(restoreBackup(snap.dir, { targetRoot: occupied }), { code: "clash" });
    assert.equal(fs.readFileSync(previous, "utf8"), "untouched");
    const dst1 = fs.mkdtempSync(path.join(root, "dst-one-"));
    const r1 = await restoreBackup(snap.second.dir, {
      targetRoot: dst1,
      keyStore: ks,
      peerReservations: { task: 12_000 },
      nodeReservations: { message: 11_000 }
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.encrypted, true);
    assert.equal(r1.life, 2);
    assert.equal(r1.fingerprint, "fp-trusted-abc123");
    assert.equal(r1.identityPreserved, true);
    assert.equal(r1.accessReviewRequired, true);
    assert.equal(isAccessReviewPending(path.join(dst1, "state")), true);
    assert.ok(r1.floors.task >= 12_000);
    assert.ok(r1.floors.message >= 11_000);
    assert.ok(r1.floors.run >= 10_500);

    // Verify erased artifact/2 is completely absent from restored DB.
    const checkDb = new DatabaseSync(r1.db, { readOnly: true });
    try {
      assert.equal(checkDb.prepare("SELECT count(*) AS n FROM artifact WHERE id = 2").get().n, 0);
      assert.equal(checkDb.prepare("SELECT count(*) AS n FROM artifact WHERE id = 1").get().n, 1);
    } finally { checkDb.close(); }

    // Non-empty root refuses second restore.
    await assert.rejects(
      restoreBackup(snap.dir, { targetRoot: dst1 }),
      err => err.code === "clash"
    );

    // Owner completes access review to reopen ingress.
    completeAccessReview(path.join(dst1, "state"), { reviewedBy: "owner" });
    assert.equal(isAccessReviewPending(path.join(dst1, "state")), false);

    // 4. Restore #2 of the SAME snapshot with observedLives=[r1.life] and reservations=[r1.floors]:
    //    MUST receive a strictly higher life, distinct incarnation, and higher IDs (no generation or ID reuse!).
    const dst2 = fs.mkdtempSync(path.join(root, "dst-two-"));
    const r2 = await restoreBackup(snap.dir, {
      targetRoot: dst2,
      observedLives: [r1.life],
      peerReservations: { task: r1.floors.task + 500, message: r1.floors.message + 500 }
    });
    assert.equal(r2.life, 3);
    assert.notEqual(r2.incarnation, r1.incarnation);
    assert.ok(r2.floors.task > r1.floors.task);
    assert.ok(r2.floors.message > r1.floors.message);
  });

  test("S46 takeover receipts advance a generation once and require the local owner", async t => {
    const board = await createLiveBoard("reconcile-board");
    t.after(() => board.end());

    // Advance generation idempotently via takeover/restore receipt (also proves cluster.md C9 seam).
    const g1 = advanceGeneration(board.hub, {
      receiptId: "takeover-1",
      kind: "takeover",
      reservations: { task: 10_500, message: 10_500 }
    });
    const g1Retry = advanceGeneration(board.hub, {
      receiptId: "takeover-1",
      kind: "takeover",
      reservations: { task: 99_999 }
    });
    assert.equal(g1.life, 2);
    assert.equal(g1Retry.reused, true);
    assert.equal(g1Retry.life, 2);
    assert.equal(g1Retry.incarnation, g1.incarnation);
    assert.equal(generation(board.hub).life, 2);
    assert.throws(
      () => advanceGeneration(board.hub, { receiptId: "bad", caller: { name: "bot", role: "build", agent: true } }),
      err => err.code === "right"
    );
  });

  test("S45 single-item fetch imports one item as a new version without touching other live work, and rejects erased, inaccessible or corrupt entries", async t => {
    const board = await createLiveBoard("fetch-board");
    t.after(() => board.end());
    const remoteDir = fs.mkdtempSync(path.join(root, "fetch-remote-"));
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

    const fetch = source => archive({ do: (name, args, { key }) => board.hub.do(name, { args, key }) },
      { state: board.stateDir, source, ref: "T1" });
    const named = await fetch(snap.name);
    assert.equal(named.imported.kind, "task");
    assert.notEqual(named.imported.ref, "task/core-1");
    await assert.rejects(fetch("missing-name"), error => error.code === "missing" && error.message.includes(snap.name));

    // Record newer live work AFTER the backup, and wipe artifact/2.
    await board.hub.do("task.add", { words: ["Live work after backup"], options: { zone: "core" } });
    await recordWipe(board.stateDir, { ref: "artifact/2", digests: [], at: Date.now(), seq: 90 }, { backupTo: remoteDir, key });

    // Fetch artifact/1 (A1) from ENCRYPTED second copy -> imports as a new artifact without rolling back live work!
    const archiveBefore = fs.readFileSync(path.join(snap.second.dir, "manifest.json.swb1"));
    await assert.rejects(fetchItem(board.hub, snap.dir, "A1", { caller: { name: "user", role: "user", remote: true } }),
      { code: "right" });
    const fetched = await fetchItem(board.hub, snap.second.dir, "A1", { key });
    assert.equal(fetched.ok, true);
    assert.equal(fetched.imported.kind, "artifact");
    assert.ok(fetched.imported.id > 2);
    assert.equal(fetched.imported.version, 1);
    assert.equal(board.hub.store.value("SELECT digest FROM version WHERE entry=? AND n=1", fetched.imported.id), board.digest);
    // Live post-backup task is completely untouched!
    assert.ok(board.hub.tables.task.all().some(t => t.title === "Live work after backup"));
    // Archive bytes completely unchanged!
    assert.ok(fs.readFileSync(path.join(snap.second.dir, "manifest.json.swb1")).equals(archiveBefore));

    // Fetch erased item (artifact/2) -> rejected!
    await assert.rejects(
      fetchItem(board.hub, snap.second.dir, "artifact/2", { key }),
      err => err.code === "missing"
    );

    // Fetch inaccessible item under current rights -> rejected!
    await assert.rejects(
      fetchItem(board.hub, snap.dir, "A1", { canRead: () => false }),
      err => err.code === "right"
    );

    // Agent caller -> rejected!
    await assert.rejects(
      fetchItem(board.hub, snap.dir, "A1", { caller: { name: "ada", role: "build", agent: true } }),
      err => err.code === "right"
    );

    const badDir = fs.mkdtempSync(path.join(root, "fetch-corrupt-"));
    fs.cpSync(snap.dir, badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, "board.db"), Buffer.from("corrupted bytes"));
    for (const request of [() => fetchItem(board.hub, badDir, "A1"), () => tryBackup(badDir, { skipBoot: true })])
      await assert.rejects(request, { error: "content", status: 422, message: /database sha256 mismatch/ });
  });

  test("pure helpers compareOriginHeads and mergeErasureJournals handle multi-origin and offline gaps", () => {
    assert.equal(compareOriginHeads({ a: 10, b: 5 }, { peer1: { a: 10, b: 4 } }).ok, true);
    const cmp = compareOriginHeads({ a: 10, b: 5 }, { peer1: { a: 10, b: 8 } });
    assert.equal(cmp.ok, false);
    assert.equal(cmp.newerPeers[0].origin, "b");

    const merged = mergeErasureJournals(
      [[{ ref: "message/1", digests: [], at: 1, seq: 5 }], [{ ref: "message/1", digests: [], at: 1, seq: 5 }, { ref: "task/T2", digests: [], at: 2, seq: 9 }]],
      { offlineSources: ["nas"] }
    );
    assert.equal(merged.entries.length, 2);
    assert.equal(merged.lastVerifiedSeq, 9);
    assert.equal(merged.gap, true);
  });

  test("S46 access review stays visible to the owner until approval, without restarting the hub", async t => {
    const { hub, stateDir, end } = await createLiveBoard("review");
    t.after(() => end());
    fs.writeFileSync(path.join(stateDir, "access-review.json"), JSON.stringify({ required: true }));
    assert.equal(hub.read("boot").accessReviewPending, true);
    assert.equal(hub.read("boot", {}, { owner: false }).accessReviewPending, undefined);
    for (const key of ["state", "health"]) {
      const data = hub.read(key);
      assert.equal(data.accessReviewPending, true);
      const words = hub.reads.get(key).words;
      assert.match(words(data, "en"), /access review.*swarm server access-review --approve/i);
      assert.match(words(data, "zh"), /权限.*swarm server access-review --approve/);
    }
    completeAccessReview(stateDir);
    for (const key of ["state", "health"]) {
      const data = hub.read(key);
      assert.equal(Boolean(data.accessReviewPending), false);
      assert.doesNotMatch(hub.reads.get(key).words(data, "en"), /access-review/);
    }
  });

  test("S46 interrupted shifts are not resumed from a snapshot, and their work can be freed after review", async t => {
    const src = await createLiveBoard("in-flight");
    t.after(() => src.end());
    const { hub } = src, task = hub.tables.task.first("WHERE number=1");
    hub.tx(() => {
      const worker = { role: "build", zone: "core", state: "idle", since: hub.now(), origin: "hub", harness: "play", shift: 1 };
      hub.tables.session.add({ ...worker, name: "builder", task: task.id, reported: [1, 2] });
      hub.tables.session.add({ ...worker, name: "other", machine: "another" });
      hub.tables.task.set(task.id, { state: "doing", owner: "builder", given: { work: [1, 1] } });
      hub.tables.task.add({ id: "earlier", number: 2, zone: "core", kind: task.kind, title: "Already on hold",
        state: "held", owner: "builder", back: "doing", created: hub.now(), changed: hub.now() });
      hub.store.run(`INSERT INTO shift(session,n,kind,state,harness,writer,began,lease,task)
        VALUES ('builder',1,'program','open','play','builder',?,'work-1',?)`, hub.now(), task.id);
      hub.tables.lease.add({ id: "work-1", node: "here", session: "builder", task: task.id, what: "work", request: {},
        digest: "work-1", takes: {}, person: "user", epoch: [1, 1], state: "held", ahead: 0, asked: hub.now() });
    });
    const snap = await backup({ hub, root: src.dir, stateDir: src.stateDir, dbFile: src.dbFile, skipBoot: true });
    const dir = fs.mkdtempSync(path.join(root, "recovered-"));
    const { db } = await restoreBackup(snap.dir, { targetRoot: dir, skipBoot: true });
    for (const restart of [false, true]) {
      const live = await begin({ db, socket: socketAt("hub", dir, root), port: null, mode: "normal" });
      t.after(() => live.end());
      const h = live.hub, paused = h.tables.task.get(task.id);
      assert.equal(paused.state, "held");
      assert.equal(paused.owner, null);
      assert.deepEqual(paused.given, {});
      assert.equal(h.tables.session.get("builder").state, "closed");
      assert.deepEqual(h.tables.session.get("builder").reported, [1, 2]);
      assert.equal(h.tables.session.get("other").state, "idle");
      assert.equal(h.tables.task.get("earlier").back, "doing");
      assert.equal(h.store.value("SELECT count(*) FROM shift WHERE ended IS NULL OR released IS NULL"), 0);
      assert.equal(h.tables.lease.get("work-1").state, "ended");
      assert.equal(h.read("notices").rows.filter(n => /swarm task free T1\b/.test(n.why)).length, 1);
      assert.equal(h.store.value("SELECT count(*) FROM trouble WHERE solved IS NULL"), 0);
      if (restart) {
        completeAccessReview(path.dirname(db));
        await h.do("task.free", { words: ["T1"] });
        assert.equal(h.tables.task.get(task.id).state, "ready");
      }
      await live.end();
    }
    assert.equal(hub.tables.task.get(task.id).state, "doing");
  });

  test("S46 restoring a verify task voids retired local verifier invites in proof.asked and re-requests verification on task.free", async t => {
    const src = await createLiveBoard("verify-restore");
    t.after(() => src.end());
    const { hub } = src, task = hub.tables.task.first("WHERE number=1");
    let proofId;
    hub.tx(() => {
      hub.tables.session.add({
        name: "verifier-1", role: "verify", zone: "core", state: "working",
        since: hub.now(), origin: "hub", harness: "play", model: "claude-sonnet-4-6", family: "claude", shift: 1, task: task.id
      });
      const sheet = hub.modules.check.sheet(hub, ["clear: Output matches the spec"], { zone: "core" });
      proofId = hub.modules.check.startProof(hub, {
        zone: "core", person: "user", by: "user", about: "task/T" + task.number,
        round: 1, epoch: [1, 1], subject: { kind: "work", change: "abc123" }, sheet, kind: "real"
      });
      hub.modules.check.invite(hub, proofId, {
        agent: "verifier-1", person: "user", family: "claude", epoch: [1, 1]
      });
      hub.tables.task.set(task.id, {
        state: "verify", verifier: "verifier-1", given: { verify: [1, 1] },
        spec: { ...task.spec, proof: proofId, sheet }
      });
    });
    const beforeProof = hub.tables.proof.get(proofId);
    assert.equal(beforeProof.state, "asking");
    assert.equal(beforeProof.asked.filter(a => !a.void && a.agent === "verifier-1").length, 1);

    const snap = await backup({ hub, root: src.dir, stateDir: src.stateDir, dbFile: src.dbFile, skipBoot: true });
    const dir = fs.mkdtempSync(path.join(root, "recovered-verify-"));
    const { db } = await restoreBackup(snap.dir, { targetRoot: dir, skipBoot: true });

    const live = await begin({ db, socket: socketAt("hub", dir, root), port: null, mode: "normal" });
    t.after(() => live.end());
    const h = live.hub;
    const paused = h.tables.task.get(task.id);
    assert.equal(paused.state, "held");
    assert.equal(paused.back, "verify");
    assert.equal(paused.verifier, null);
    assert.equal(h.tables.session.get("verifier-1").state, "closed");
    const afterRestoreProof = h.tables.proof.get(proofId);
    assert.equal(afterRestoreProof.ended, null, "proof must remain open while task is held after restore");
    assert.equal(afterRestoreProof.state, "asking");
    assert.equal(afterRestoreProof.due, null, "stale due timer on retired verifier must be cleared");
    assert.equal(afterRestoreProof.asked.filter(a => !a.void).length, 0, "retired verifier invite must be voided in proof.asked");
    assert.equal(afterRestoreProof.asked[0].void, "restore");

    completeAccessReview(path.dirname(db));
    const neededEvents = [];
    h.listen(({ events }) => {
      for (const e of events ?? []) if (e.kind === "proof.needed") neededEvents.push(e);
    });
    await h.do("task.free", { words: ["T1"] });
    const freed = h.tables.task.get(task.id);
    assert.equal(freed.state, "verify");
    assert.equal(freed.verifier, null);
    const afterFreeProof = h.tables.proof.get(proofId);
    assert.equal(afterFreeProof.ended, null);
    assert.equal(afterFreeProof.state, "asking");
    assert.equal(afterFreeProof.asked.filter(a => !a.void && a.agent === "verifier-1").length, 0);
    assert.equal(neededEvents.filter(e => e.data?.proof === proofId).length, 1, "task.free must re-request a verifier for the open proof");
  });

  test("K4 review regressions: S46 real allocators advance past reserved floors and restoreId retry replays receipt", async t => {
    const { kernel } = await import("./kernel.mjs");
    const { addTask } = await import("../modules/task.mjs");
    const { openZone } = await import("../modules/zone.mjs");

    const src = fs.mkdtempSync(path.join(root, "k4-src-"));
    fs.mkdirSync(path.join(src, "state"), { recursive: true });
    const dbFile = path.join(src, "state", DB_NAME);
    const h = kernel(t, dbFile);
    openZone(h, "core", {}, "user");
    addTask(h, { title: "Before", zone: "core" }, "user");
    h.tables.local_page.add({ id: "old", person: "user", issuer: { name: "user" }, pin: "local", until: h.now() + 10000 });
    const snap = await backup({ root: src, stateDir: path.join(src, "state"), dbFile, skipBoot: true });

    const dst = fs.mkdtempSync(path.join(root, "k4-dst-"));
    const first = await restoreBackup(snap.dir, {
      targetRoot: dst,
      restoreId: "r-retry-42",
      peerReservations: { task: 12000, artifact: 15000 },
      skipBoot: true
    });
    assert.equal(first.reused, false);
    assert.ok(first.floors.task >= 12000);

    // Retrying with the SAME restoreId replays the accepted receipt cleanly instead of throwing clash.
    const replay = await restoreBackup(snap.dir, {
      targetRoot: dst,
      restoreId: "r-retry-42",
      peerReservations: { task: 12000, artifact: 15000 },
      skipBoot: true
    });
    assert.equal(replay.reused, true);
    assert.equal(replay.life, first.life);
    assert.equal(replay.incarnation, first.incarnation);

    // Retrying with a DIFFERENT restoreId on the non-empty target still refuses with clash.
    await assert.rejects(
      restoreBackup(snap.dir, { targetRoot: dst, restoreId: "r-other-99", skipBoot: true }),
      err => err.code === "clash"
    );

    // Ordinary addTask and artifact.add on restored DB (unstarted kernel) allocate strictly above reserved floors.
    const fresh = kernel(t, first.db);
    assert.equal(fresh.tables.local_page.count(), 0);
    const t1 = addTask(fresh, { title: "After 1", zone: "core" }, "user");
    const t2 = addTask(fresh, { title: "After 2", zone: "core" }, "user");
    assert.ok(t1.number > 12000, "expected task > 12000, got " + t1.number);
    assert.equal(t2.number, t1.number + 1);
    const artId = fresh.tables.artifact.add({ kind: "doc", title: "Post", zone: "core", at: fresh.now() });
    assert.ok(artId > 15000, "expected artifact > 15000, got " + artId);
  });

  test("K2/K4/S146/S149 local CLI wiring in temp HOME: service, backup-key, try, restore, access-review and retire", async t => {
    const tmp = fs.mkdtempSync(path.join(root, "cli-ops-"));
    const fakeHome = path.join(tmp, "home");
    const swarmHome = root;
    const srcBoard = await createLiveBoard("cli-src");
    t.after(async () => { await srcBoard.end(); });
    srcBoard.hub.tx(() => srcBoard.hub.emit("note", { by: "user", ref: "note/1", text: "cli-proof" }));
    const snap = await backup({ root: srcBoard.dir, stateDir: srcBoard.stateDir, dbFile: srcBoard.dbFile, skipBoot: true });

    const cleanEnv = extra => {
      const env = { ...process.env };
      for (const k of ["PI_CODING_AGENT", "PI_SESSION_ID", "SWARM_ZONE", "ORBIT_ZONE", "REX_AGENT_DEPTH"]) delete env[k];
      return { ...env, HOME: fakeHome, SWARM_HOME: swarmHome, SWARM_PORT: "0", ...extra };
    };
    const runCli = (args, { rootDir, extraEnv = {}, input = undefined } = {}) => {
      const opts = { env: cleanEnv({ SWARM_ROOT: rootDir, ...extraEnv }), timeout: 10_000 };
      if (input !== undefined) {
        return new Promise((resolve, reject) => {
          const child = execFile(process.execPath, ["bin/swarm", ...args], opts, (err, stdout, stderr) => {
            if (err) return reject(Object.assign(err, { stdout, stderr }));
            resolve({ stdout, stderr });
          });
          child.stdin.end(input);
        });
      }
      return execFileAsync(process.execPath, ["bin/swarm", ...args], opts);
    };

    // 1. Service show / on (--no-control in temp HOME) / on --boot / off
    const svcOn = JSON.parse((await runCli(["service", "on", "--no-control", "--json"], { rootDir: srcBoard.dir })).stdout);
    assert.equal(svcOn.ok, true);
    assert.ok(fs.existsSync(svcOn.userUnit), "user service unit must be written inside temp HOME");
    assert.ok(svcOn.userUnit.startsWith(fakeHome), "service unit must never touch real HOME");
    const svcBoot = JSON.parse((await runCli(["service", "on", "--boot", "--json"], { rootDir: srcBoard.dir })).stdout);
    assert.equal(svcBoot.commands.length, 2);
    assert.ok(svcBoot.commands[0].startsWith("sudo "));
    const svcOff = JSON.parse((await runCli(["service", "off", "--no-control", "--json"], { rootDir: srcBoard.dir })).stdout);
    assert.equal(svcOff.installed, false);

    // 2. backup-key show once + refuse CLI argument secret + import via stdin
    const shown = JSON.parse((await runCli(["server", "backup-key", "show", "--json"], { rootDir: srcBoard.dir })).stdout);
    assert.ok(shown.recoveryKey && shown.keyId);
    await assert.rejects(
      runCli(["server", "backup-key", "--import", shown.recoveryKey], { rootDir: srcBoard.dir }),
      e => /never pass a recovery key in command arguments/i.test(e.stderr)
    );
    const dstRoot = path.join(tmp, "restored");
    const imported = JSON.parse((await runCli(["server", "backup-key", "--import", "--json"], { rootDir: dstRoot, input: shown.recoveryKey + "\n" })).stdout);
    assert.equal(imported.keyId, shown.keyId);

    // 3. server try <dir>
    const tried = JSON.parse((await runCli(["server", "try", snap.dir, "--json"], { rootDir: srcBoard.dir })).stdout);
    assert.equal(tried.ok, true);

    // 4. server restore <dir> + access-review gate + agent refusal
    const raw = path.join(tmp, "raw");
    await assert.rejects(runCli(["server", "restore", path.join(snap.dir, DB_NAME)], { rootDir: raw }),
      e => /verified backup directory/i.test(e.stderr));
    assert.equal(fs.existsSync(path.join(raw, "state", DB_NAME)), false);
    const restored = JSON.parse((await runCli(["server", "restore", snap.dir, "--json"], { rootDir: dstRoot })).stdout);
    assert.equal(restored.ok, true);
    assert.equal(restored.accessReviewRequired, true);
    const revBefore = JSON.parse((await runCli(["server", "access-review", "--json"], { rootDir: dstRoot })).stdout);
    assert.equal(revBefore.pending, true);
    const chinese = { rootDir: dstRoot, extraEnv: { LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8" } };
    for (const action of ["access-review", "show"]) {
      const message = (await runCli(["server", action], chinese)).stdout;
      assert.match(message, /访问权限.*swarm server access-review --approve/);
    }
    await assert.rejects(
      runCli(["server", "access-review", "--approve"], { rootDir: dstRoot, extraEnv: { PI_CODING_AGENT: "1" } }),
      e => /only the local owner/i.test(e.stderr)
    );
    await runCli(["server", "access-review", "--approve", "--json"], { rootDir: dstRoot });
    const revAfter = JSON.parse((await runCli(["server", "access-review", "--json"], { rootDir: dstRoot })).stdout);
    assert.equal(revAfter.pending, false);

    // 5. server retire requires --yes and owner, writes hub.down and hub.stopped { why: "retired" }
    await assert.rejects(runCli(["server", "retire"], { rootDir: dstRoot }), e => /--yes/.test(e.stderr));
    const retired = JSON.parse((await runCli(["server", "retire", "--yes", "--json"], { rootDir: dstRoot })).stdout);
    assert.equal(retired.ok, true);
    assert.equal(retired.why, "retired");
    assert.ok(fs.existsSync(path.join(dstRoot, "state", "hub.down")));
  });

  test("S46 M2.2 S87 restore refreshes file_mark for standalone and paired hubs while raw copies enter gated rest mode", async t => {
    const tmp = fs.mkdtempSync(path.join(root, "r-mark-"));
    const sock = tag => socketAt("hub", path.join(tmp, tag), root);

    // 1. Standalone board with file_mark -> backup -> restore into fresh root AND pre-existing state/ -> normal boot works.
    const board = await createLiveBoard("mark-src");
    t.after(() => board.end());
    const snap = await backup({ hub: board.hub, root: board.dir, stateDir: board.stateDir, dbFile: board.dbFile, skipBoot: true });
    await board.end();

    const freshDst = path.join(tmp, "fresh");
    const restored = await restoreBackup(snap.dir, { targetRoot: freshDst, skipBoot: true });
    assert.equal(fs.existsSync(restored.db + "-wal"), false);
    const live = await begin({ db: restored.db, socket: sock("fresh"), port: null, mode: "normal" });
    t.after(() => live.end());
    assert.equal(live.hub.mode, "normal");
    assert.equal(live.hub.rest, false);
    assert.equal(live.hub.live.copied, undefined);
    assert.equal(live.hub.tables.task.count(), 1);
    await live.end();

    const preDst = path.join(tmp, "pre");
    fs.mkdirSync(path.join(preDst, "state"), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(preDst, "state", "backup-keys.json"), "{}");
    const restoredPre = await restoreBackup(snap.dir, { targetRoot: preDst, skipBoot: true });
    const livePre = await begin({ db: restoredPre.db, socket: sock("pre"), port: null, mode: "normal" });
    t.after(() => livePre.end());
    assert.equal(livePre.hub.mode, "normal");
    assert.equal(livePre.hub.rest, false);
    await livePre.end();

    // 2. Raw file copy of a standalone board enters rest mode cleanly (no crash) and gates reads, writes, and server.rest --off in both normal and rest modes.
    const soloCopy = path.join(tmp, "solo-copy");
    fs.mkdirSync(path.join(soloCopy, "state"), { recursive: true, mode: 0o700 });
    fs.copyFileSync(restored.db, path.join(soloCopy, "state", DB_NAME));
    for (const mode of ["normal", "rest"]) {
      const copied = await begin({ db: path.join(soloCopy, "state", DB_NAME), socket: sock("sc-" + mode), port: null, mode });
      t.after(() => copied.end());
      assert.equal(copied.hub.mode, "rest");
      assert.equal(copied.hub.live.copied?.solo, true);
      assert.equal(copied.hub.read("health").copied, true);
      assert.throws(() => copied.hub.read("tasks"), /copied|restore/i);
      await assert.rejects(copied.hub.do("task.add", { words: ["Blocked"], options: { zone: "core" } }), /copied|restore/i);
      await assert.rejects(copied.hub.do("server.rest", { options: { off: true } }), /copied|restore/i);
      await assert.rejects(copied.hub.do("link.rename", { words: ["nope"] }), /copied|restore/i);
      await copied.end();
    }

    // 3. Paired hub backup (identity + ballot + file_mark) -> restore -> normal boot works in life 2; raw copy gates all writes except link.rename.
    const pSrc = path.join(tmp, "p-src");
    const p1 = await begin({ db: path.join(pSrc, "state", DB_NAME), socket: sock("p1"), port: null, mode: "normal" });
    t.after(() => p1.end());
    await p1.hub.do("link.init", { words: ["alpha"], options: { port: 0 } });
    await p1.hub.live.helm.tick();
    await p1.hub.do("zone.open", { words: ["core", "Core"] });
    await p1.hub.do("task.add", { words: ["Paired before"], options: { zone: "core" } });
    const pSnap = await backup({ hub: p1.hub, root: pSrc, stateDir: path.join(pSrc, "state"), dbFile: path.join(pSrc, "state", DB_NAME), skipBoot: true });
    await p1.end();

    const pDst = path.join(tmp, "p-dst");
    const pRest = await restoreBackup(pSnap.dir, { targetRoot: pDst, skipBoot: true });
    const p2 = await begin({ db: pRest.db, socket: sock("p2"), port: null, mode: "normal" });
    t.after(() => p2.end());
    assert.equal(p2.hub.mode, "normal");
    assert.equal(p2.hub.live.copied, undefined);
    assert.equal(p2.hub.peer.own.generation.life, 2);
    await p2.hub.live.helm.tick();
    await p2.hub.do("task.add", { words: ["Paired after"], options: { zone: "core" } });
    assert.equal(p2.hub.tables.task.count(), 2);
    await p2.end();

    const pCopy = path.join(tmp, "p-copy");
    fs.mkdirSync(path.join(pCopy, "state"), { recursive: true, mode: 0o700 });
    fs.copyFileSync(pRest.db, path.join(pCopy, "state", DB_NAME));
    const pc = await begin({ db: path.join(pCopy, "state", DB_NAME), socket: sock("pc"), port: null, mode: "rest" });
    t.after(() => pc.end());
    assert.equal(pc.hub.live.copied?.id, "alpha");
    assert.throws(() => pc.hub.read("tasks"), /This is a copy/);
    await assert.rejects(pc.hub.do("server.rest", { options: { off: true } }), /This is a copy/);
    await assert.rejects(pc.hub.do("task.add", { words: ["Blocked"], options: { zone: "core" } }), /This is a copy/);
    const renamed = await pc.hub.do("link.rename", { words: ["beta"] });
    assert.equal(renamed.name, "beta");
    await pc.end();

    // 4. Cloned joined member node (with or without keys.json) enters gated rest mode with re-join message and never serves local task list.
    const srv = path.join(tmp, "srv");
    const srvH = await begin({ db: path.join(srv, "state", DB_NAME), socket: sock("srv"), port: null, mode: "normal" });
    t.after(() => srvH.end());
    await srvH.hub.do("zone.open", { words: ["core", "Core"] });
    await srvH.hub.do("public.on", { args: { url: "tls://127.0.0.1:0", port: 0 } });
    const { code } = await srvH.hub.do("member.invite", { args: { name: "alice", zone: ["core"] } });
    const mem = path.join(tmp, "mem");
    const { joinServer } = await import("../surface/join.mjs");
    await joinServer(path.join(mem, "state", DB_NAME), { code, name: "desk", store: "file" });
    const m1 = await begin({ db: path.join(mem, "state", DB_NAME), socket: sock("m1"), port: null, mode: "normal" });
    t.after(() => m1.end());
    await m1.end();

    const memCopy = path.join(tmp, "mem-copy");
    fs.mkdirSync(path.join(memCopy, "state"), { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(mem, "state", DB_NAME), path.join(memCopy, "state", DB_NAME));
    const mc = await begin({ db: path.join(memCopy, "state", DB_NAME), socket: sock("mc"), port: null, mode: "normal" });
    t.after(() => mc.end());
    assert.equal(mc.hub.mode, "rest");
    assert.equal(mc.hub.live.copied?.node, true);
    assert.throws(() => mc.hub.read("tasks"), /re-join|invitation/i);
    await assert.rejects(mc.hub.do("server.rest", { options: { off: true } }), /re-join|invitation/i);
    await mc.end();
    await srvH.end();
  });
});
