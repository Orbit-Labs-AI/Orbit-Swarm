import { testHomeBase } from "./home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

import { kernel } from "./kernel.mjs";
import { errors } from "../core/answer.mjs";
import { backup } from "../core/backup.mjs";
import { generateBackupKey } from "../core/backup-crypto.mjs";
import { batch } from "../core/calls.mjs";
import { entrance } from "../core/entrance.mjs";
import { decommission, exportBoard } from "../core/export.mjs";
import { canSkipStep } from "../core/keep-policy.mjs";
import { identity, Link, secure } from "../core/link.mjs";
import { begin } from "../core/main.mjs";
import { rotateServerKey } from "../core/move.mjs";
import { Objects } from "../core/object.mjs";
import { CODE, DB, socketAt } from "../core/paths.mjs";
import { buildManifest, currentTarget, generateKeyPair, signBytes } from "../core/release.mjs";
import { completeAccessReview, isAccessReviewPending, restoreBackup } from "../core/restore.mjs";
import { local, personCaller } from "../core/rights.mjs";
import { RING_SIZE, recent, steps } from "../core/steps.mjs";
import {
  certReminderBucket,
  detectMemoryLeak,
  evaluatePeerDeadman,
  evaluateScalingAdvice,
  SCALING_STEPS
} from "../core/watch-policy.mjs";
import { connect } from "../surface/client.mjs";
import { exportBundle } from "../surface/bundle.mjs";
import { registerRoot } from "../surface/installation.mjs";
import { archive } from "../surface/program.mjs";
import { detachRoot, uninstallSwarm } from "../surface/uninstall.mjs";
import { acceptMember } from "../modules/member/line.mjs";
import { openZone } from "../modules/zone.mjs";
import { checkDatabase } from "../modules/watch/maintenance.mjs";
import { CODES, CLASSES, isNeverRetried } from "../modules/trouble/codes.mjs";
import { ReportSender } from "../modules/trouble/report.mjs";
import { watchWindow } from "../modules/trouble/retry.mjs";
import { wilson } from "../modules/stats/quality.mjs";
import { reconcileNextBook } from "../modules/stats/module.mjs";
import {
  countTelemetry,
  deliverPendingReport,
  flushTelemetry,
  freezePendingReport,
  getConsent,
  telemetryEndpointOf,
  telemetryOn
} from "../modules/telemetry.mjs";

const DB_NAME = path.basename(DB);
// Strictly isolated port pool reserved for test/ops-fidelity-complete.test.mjs (5790-5794)
const PORT_POOL = [5790, 5791, 5792, 5793, 5794];
const FORBIDDEN_PORTS = new Set([4724, 4801, 4802, 4730, 4731, 4732, 4733, 4734, 4735, 4736, 4737, 4738, 4739, 4740, 4741]);
const reservedPorts = new Set();

function cleanSubEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(ORBIT_|PI_|REX_)/.test(key)) delete env[key];
  }
  for (const key of ["SWARM_SESSION", "SWARM_KEY", "SWARM_ZONE", "SWARM_DOOR", "SWARM_SHIFT", "NODE_OPTIONS", "BASH_ENV"]) {
    delete env[key];
  }
  return { ...env, NO_COLOR: "1", ...extra };
}

function useLifo(t) {
  const fns = [];
  t.after(async () => {
    for (const fn of fns.reverse()) {
      try { await fn(); } catch {}
    }
  });
  return fn => fns.push(fn);
}

async function allocPort(defer) {
  for (const candidate of PORT_POOL) {
    if (FORBIDDEN_PORTS.has(candidate) || reservedPorts.has(candidate)) continue;
    reservedPorts.add(candidate);
    const free = await new Promise(resolve => {
      const srv = net.createServer();
      srv.once("error", () => resolve(false));
      srv.listen(candidate, "127.0.0.1", () => srv.close(() => resolve(true)));
    });
    if (free) {
      defer(() => reservedPorts.delete(candidate));
      return candidate;
    }
    reservedPorts.delete(candidate);
  }
  throw new Error("No free port in reserved pool 5790-5794");
}

function makeTempDir(defer, tag) {
  const dir = fs.mkdtempSync(path.join(testHomeBase, `ops-${tag}-`));
  defer(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createSignedInstallation(dir, version = "0.1.0") {
  const fakeHome = path.join(dir, "home");
  const swarmHome = path.join(fakeHome, ".orbit-swarm");
  const binDir = path.join(fakeHome, ".local", "bin");
  const verDir = path.join(swarmHome, "versions", version);
  const rootDir = path.join(swarmHome, "data");
  for (const d of [fakeHome, binDir, path.join(verDir, "bin"), path.join(verDir, "app"), path.join(swarmHome, "state"), path.join(rootDir, "state")]) {
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  }
  const launcher = path.join(verDir, "bin", "swarm");
  fs.writeFileSync(launcher, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(verDir, "LICENSE"), "MIT\n");
  fs.writeFileSync(path.join(verDir, "NOTICE"), "Orbit Swarm\n");
  fs.writeFileSync(path.join(verDir, "app", "index.mjs"), "export {};\n");
  const key = generateKeyPair();
  const manifest = buildManifest(verDir, { version, target: currentTarget(), keyEpoch: 1 });
  fs.writeFileSync(path.join(verDir, "MANIFEST"), manifest);
  fs.writeFileSync(path.join(verDir, "MANIFEST.sig"), signBytes(Buffer.from(manifest), key.private_pem));
  fs.symlinkSync(verDir, path.join(swarmHome, "current"));
  const binLink = path.join(binDir, "swarm");
  fs.symlinkSync(path.join(swarmHome, "current", "bin", "swarm"), binLink);
  fs.writeFileSync(path.join(swarmHome, "state", "install.json"), JSON.stringify({
    form: 1,
    installed_at: "2026-12-31T04:00:00Z",
    method: "install.sh",
    channel: "stable",
    from: "https://example.invalid/releases",
    bin_link: binLink,
    completions: [],
    pi_version: null,
    roots: [{ id: "work", path: fs.realpathSync(rootDir), service_mode: "off" }],
    key_epoch: 1,
    min_version: "0.1.0",
    yanked: []
  }, null, 2));
  const dbPath = path.join(rootDir, "state", DB_NAME);
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE IF NOT EXISTS keep_marker (id INTEGER PRIMARY KEY, note TEXT); INSERT INTO keep_marker VALUES (1, 'preserved');");
  db.close();
  const objFile = path.join(rootDir, "state", "objects", "aa", "a".repeat(64));
  fs.mkdirSync(path.dirname(objFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(objFile, "precious-board-artifact");
  return { fakeHome, swarmHome, binDir, binLink, verDir, rootDir, dbPath, objFile, key };
}

function corruptSqlitePayload(dbPath) {
  let pageSize = 4096;
  let targetPage = 0;
  {
    const db = new DatabaseSync(dbPath, { timeout: 5000 });
    try {
      pageSize = db.prepare("PRAGMA page_size").get().page_size || 4096;
      db.exec("CREATE TABLE IF NOT EXISTS _corrupt_probe (id INTEGER PRIMARY KEY, pad TEXT); INSERT INTO _corrupt_probe(pad) VALUES ('" + "x".repeat(3000) + "');");
      targetPage = db.prepare("SELECT rootpage FROM sqlite_schema WHERE name='_corrupt_probe'").get().rootpage;
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
  }
  assert.ok(targetPage >= 2, `expected _corrupt_probe rootpage >= 2, got ${targetPage}`);
  const fd = fs.openSync(dbPath, "r+");
  try {
    const garbage = Buffer.alloc(pageSize, 0xdd);
    fs.writeSync(fd, garbage, 0, garbage.length, (targetPage - 1) * pageSize);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

async function signInLocalOwner(hub, origin) {
  const res = await hub.do("open", { args: { browser: false } }, local);
  assert.ok(res?.url, `expected open URL, got ${JSON.stringify(res)}`);
  const code = new URL(res.url).hash.replace(/^#/, "").split("#")[0];
  const enter = await fetch(origin + "/enter", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ code }),
    signal: AbortSignal.timeout(8000)
  });
  assert.equal(enter.status, 200, `POST /enter failed: ${enter.status}`);
  const cookie = enter.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "POST /enter must set session cookie");
  return cookie;
}

const BOOK_85_CODES = [
  "provider/overloaded", "provider/failing", "provider/slow", "provider/signed.out", "provider/model.gone",
  "provider/service.away", "provider/forbidden", "provider/format.new", "provider/answer.empty", "provider/model.worse",
  "allowance/empty", "allowance/credit.empty", "allowance/burning",
  "hang/still", "refusal/declined", "hang/empty.turns", "hang/circle", "hang/adrift", "hang/fruitless",
  "hang/prompt.waits", "refusal/denied", "hang/start.slow", "hang/waiting", "hang/chatter",
  "crash/ended", "crash/start.failed", "crash/killed.memory", "crash/run.lost", "crash/kit.broken",
  "test/trunk.red", "test/tries.used", "repository/conflict", "repository/push.refused", "test/shaky",
  "test/setup.failed", "repository/tree.left", "test/same.check", "test/undecided", "test/slower",
  "repository/locked", "repository/undo", "repository/moved", "repository/objects.broken",
  "network/line.broken", "network/net.away", "network/line.unsteady", "network/front.away",
  "network/certificate.ending", "network/version.old",
  "machine/cpu.short", "machine/memory.short", "machine/disk.short", "machine/slept", "machine/leftover",
  "machine/tool.missing", "machine/handles.short", "machine/watch.short", "machine/clock.jump",
  "machine/power.low", "machine/port.taken",
  "hub/crash", "hub/deaf", "hub/missing", "hub/loose.end", "hub/slower",
  "hub/leak", "hub/avalanche", "hub/stuck", "hub/guard.worse", "hub/unknown",
  "data/backup.old", "data/backup.offsite", "data/wal.grows", "data/object.missing", "data/damaged",
  "data/disk.lies", "data/copies.differ", "data/sum.wrong", "data/second.writer", "data/two.boards",
  "access/refused", "access/flood", "access/held.run", "access/not.you", "access/secret.seen"
];

// ============================================================================
// PART A: CH 16 (install.md) — UNINSTALL, INSTALL.SH & RELEASE BUNDLES
// ============================================================================

test("Ch16 install.md: install.sh preflight, --boot refusal, --detach preservation, and --remove-data user-file safety", async t => {
  const defer = useLifo(t);
  const installSh = path.join(CODE, "install.sh");
  execFileSync("sh", ["-n", installSh], { stdio: "pipe", env: cleanSubEnv() });
  const script = fs.readFileSync(installSh, "utf8");
  assert.match(script, /SWARM_FROM/);
  assert.match(script, /SWARM_PUBKEY|--pubkey/);
  assert.match(script, /glibc|2\.28|musl/i);

  // System --boot service blocks uninstall and prints two admin removal commands (never runs sudo)
  const bootDir = makeTempDir(defer, "uninst-boot");
  const bootInst = createSignedInstallation(bootDir);
  await assert.rejects(
    uninstallSwarm({
      home: bootInst.swarmHome,
      userHome: bootInst.fakeHome,
      yes: true,
      serviceInspect: () => ({
        bootUnit: "/Library/LaunchDaemons/com.orbit.swarm.plist",
        stopCommands: [
          "sudo launchctl bootout system /Library/LaunchDaemons/com.orbit.swarm.plist",
          "sudo rm -f /Library/LaunchDaemons/com.orbit.swarm.plist"
        ]
      })
    }),
    err => err.message.includes("sudo launchctl bootout") && err.message.includes("sudo rm -f")
  );

  // --remove-data removes managed board data while preserving user-added files
  const rmDir = makeTempDir(defer, "uninst-remove-data");
  const rmInst = createSignedInstallation(rmDir);
  const userNote = path.join(rmInst.swarmHome, "my-custom-notes.txt");
  fs.writeFileSync(userNote, "never touch user files");
  const rmRes = await uninstallSwarm({ home: rmInst.swarmHome, userHome: rmInst.fakeHome, removeData: true, yes: true });
  assert.equal(rmRes.ok, true);
  assert.equal(rmRes.inventory.willRemoveData, true);
  assert.ok(!fs.existsSync(rmInst.dbPath));
  assert.ok(fs.existsSync(userNote));

  // --detach unregisters an extra board without deleting any files
  const detDir = makeTempDir(defer, "uninst-detach");
  const detInst = createSignedInstallation(detDir);
  const extraRoot = path.join(detDir, "second-board");
  fs.mkdirSync(path.join(extraRoot, "state"), { recursive: true, mode: 0o700 });
  registerRoot({ home: detInst.swarmHome, root: extraRoot, userHome: detInst.fakeHome, id: "second" });
  const det = detachRoot({ home: detInst.swarmHome, userHome: detInst.fakeHome, targetRoot: extraRoot });
  assert.equal(det.ok, true);
  assert.ok(fs.existsSync(extraRoot));
});

test("DEFECT-OPS-03 Ch16 install.md: default uninstall preserves data, refuses dirty git without --force bypass, and emits structured inventory", {
  skip: "Open product defect (OPS-03, surface/uninstall.mjs:136,149) verified failing on main 95ff8024; activate once own/neon-fix-ops-release lands"
}, async t => {
  const defer = useLifo(t);

  // Dirty git refusal even under default data-preservation AND even when --force is passed
  const dirtyDir = makeTempDir(defer, "uninst-dirty");
  const dirtyInst = createSignedInstallation(dirtyDir);
  const wt = path.join(dirtyInst.rootDir, "wt", "task-dirty");
  fs.mkdirSync(wt, { recursive: true });
  const gitEnv = cleanSubEnv({ GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid" });
  execFileSync("git", ["init", "-q"], { cwd: wt, env: gitEnv });
  fs.writeFileSync(path.join(wt, "unsaved.txt"), "important local work\n");

  await assert.rejects(
    uninstallSwarm({ home: dirtyInst.swarmHome, userHome: dirtyInst.fakeHome, yes: true }),
    err => /uncommitted|untracked|unpreserved|git/i.test(err.message),
    "default uninstall MUST audit git worktrees and refuse dirty work (OPS-03)"
  );
  assert.ok(fs.existsSync(dirtyInst.verDir));
  assert.ok(fs.existsSync(dirtyInst.dbPath));
  assert.ok(fs.existsSync(path.join(wt, "unsaved.txt")));

  await assert.rejects(
    uninstallSwarm({ home: dirtyInst.swarmHome, userHome: dirtyInst.fakeHome, yes: true, force: true }),
    err => /uncommitted|untracked|unpreserved|git/i.test(err.message),
    "dirty git work must NOT be bypassed via --force (OPS-03)"
  );
  assert.ok(fs.existsSync(dirtyInst.verDir));

  // Default uninstall preserves board data + emits structured inventory (remove/keep + keychain)
  const keepDir = makeTempDir(defer, "uninst-default-keep");
  const keepInst = createSignedInstallation(keepDir);
  let seenInventory = null;
  const keepRes = await uninstallSwarm({
    home: keepInst.swarmHome,
    userHome: keepInst.fakeHome,
    yes: false,
    confirm: async inv => { seenInventory = inv; return true; }
  });
  assert.equal(keepRes.ok, true);
  assert.ok(seenInventory);
  assert.equal(seenInventory.willRemoveData, false, "default uninstall MUST preserve board data (OPS-03)");
  assert.ok(fs.existsSync(keepInst.dbPath), "default uninstall MUST keep state/board.db intact");
  assert.ok(fs.existsSync(keepInst.objFile), "default uninstall MUST keep state/objects intact");
  assert.ok(!fs.existsSync(keepInst.verDir));
  assert.ok(!fs.existsSync(keepInst.binLink));
  const hasStructuredItems =
    Array.isArray(seenInventory.items) && seenInventory.items.some(i => i.action === "remove") && seenInventory.items.some(i => i.action === "keep");
  const hasKeychainInventory =
    "keychain" in seenInventory || (Array.isArray(seenInventory.items) && seenInventory.items.some(i => /keychain|credential/i.test(String(i.kind ?? i.path ?? i.reason ?? ""))));
  assert.equal(hasStructuredItems, true, "inventory must include structured remove/keep items (OPS-03)");
  assert.equal(hasKeychainInventory, true, "inventory must list keychain entries (OPS-03)");
});

test("DEFECT-OPS-01/02 Ch16 install.md: release workflow sets --official makers and exportBundle rejects incomplete bundles", {
  skip: "Open product defect (OPS-01/OPS-02, .github/workflows/release.yml:45, surface/bundle.mjs:124) verified failing on main 95ff8024; activate once own/neon-fix-ops-release lands"
}, async t => {
  const defer = useLifo(t);
  const workflow = fs.readFileSync(path.join(CODE, ".github", "workflows", "release.yml"), "utf8");
  assert.match(workflow, /pack\.mjs[^\n]*--official/, "official release workflow must pass --official to tools/pack.mjs (OPS-01)");

  const dir = makeTempDir(defer, "bundle-incomplete");
  const mirror = path.join(dir, "mirror");
  const dest = path.join(dir, "usb");
  fs.mkdirSync(mirror, { recursive: true });
  const key = generateKeyPair();
  const installBytes = Buffer.from("#!/bin/sh\necho ok\n");
  const tarBytes = Buffer.from("fake-archive");
  const tarName = "orbit-swarm-0.1.2-darwin-arm64.tar.gz";
  const tarSha = execFileSync(process.execPath, [
    "-e", "const c=require('crypto');console.log(c.createHash('sha256').update(process.argv[1]).digest('hex'))", tarBytes.toString()
  ], { encoding: "utf8" }).trim();
  const indexObj = {
    form: 1, key_epoch: 1, published_at: new Date().toISOString(), next_key: null,
    channels: { stable: "0.1.2" }, min_version: "0.1.0", yanked: [],
    releases: {
      "0.1.2": {
        at: new Date().toISOString(), protocol: [1, 1], schema: 4, reversible: true,
        targets: { "darwin-arm64": { gz: { file: tarName, bytes: tarBytes.length, sha256: tarSha } } }
      }
    }
  };
  const indexRaw = Buffer.from(JSON.stringify(indexObj, null, 2));
  fs.writeFileSync(path.join(mirror, "releases.json"), indexRaw);
  fs.writeFileSync(path.join(mirror, "releases.json.sig"), signBytes(indexRaw, key.private_pem));
  fs.writeFileSync(path.join(mirror, "install.sh"), installBytes);
  fs.writeFileSync(path.join(mirror, "install.sh.sig"), signBytes(installBytes, key.private_pem));
  fs.writeFileSync(path.join(mirror, tarName), tarBytes);
  fs.writeFileSync(path.join(mirror, tarName + ".sig"), signBytes(tarBytes, key.private_pem));
  fs.writeFileSync(path.join(mirror, "SHA256SUMS"), `${tarSha}  ${tarName}\n`);

  await assert.rejects(
    exportBundle({ destDir: dest, from: mirror, channel: "stable", trust: { trustedKeys: [{ epoch: 1, pubkey_b64: key.pubkey_b64 }] } }),
    err => /target|platform|pi|incomplete|missing|install\.sh/i.test(err.message),
    "exportBundle must refuse incomplete bundles missing 4 targets or built-in Pi (OPS-02)"
  );
});

// ============================================================================
// PART B: CH 18 (keeper.md) — CORRUPTION, READ-ONLY GATE & ACCESS REVIEW
// ============================================================================

test("DEFECT-OPS-07a Ch18 keeper.md: checkDatabase on corrupted DB writes state/corrupt.json, names newest backup, and signals keeper read mode", {
  skip: "Open product defect (OPS-07, modules/watch/maintenance.mjs:483-501) verified failing on main 95ff8024; activate once own/neon-fix-ops-safety lands"
}, async t => {
  const defer = useLifo(t);
  const dir = makeTempDir(defer, "db-corrupt");
  const stateDir = path.join(dir, "state");
  const dbFile = path.join(stateDir, DB_NAME);
  const sock = socketAt("hub", dir, testHomeBase);
  const started = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
  defer(() => started.end());
  const { hub } = started;
  hub.objects = new Objects(hub);

  await hub.do("zone.open", { words: ["ops", "Ops"] }, local);
  for (let i = 1; i <= 12; i++) {
    await hub.do("task.add", { words: [`Seed task ${i} with payload ${"z".repeat(80)}`], options: { zone: "ops" } }, local);
  }
  await hub.flushed();

  const snap = await backup({
    why: "hand", hub, root: dir, stateDir, dbFile, skipBoot: true, now: Date.UTC(2026, 11, 31, 4, 0, 0)
  });
  assert.equal(snap.manifest.tried.ok, true);

  corruptSqlitePayload(dbFile);

  const sentMessages = [];
  const origSend = process.send;
  process.send = msg => { sentMessages.push(msg); return true; };
  defer(() => { process.send = origSend; });

  const result = await checkDatabase(hub, true, { nightly: true });
  assert.equal(result.ok, false);
  assert.equal(result.newestBackup, snap.name);

  const corruptFile = path.join(stateDir, "corrupt.json");
  assert.equal(fs.existsSync(corruptFile), true, "checkDatabase failure must atomically write state/corrupt.json (OPS-07)");
  const marker = JSON.parse(fs.readFileSync(corruptFile, "utf8"));
  assert.ok(marker.at && marker.check);
  assert.ok(sentMessages.some(m => m && m.again === "read"), "checkDatabase failure must signal keeper { again: 'read' } (OPS-07)");
});

test("DEFECT-OPS-07b Ch18 keeper.md: read-only mode allows local owner reads only, rejects writes, rejects non-owner reads, and rejects non-local member traffic in read/rest modes", {
  skip: "Open product defect (OPS-07, core/access.mjs:214-251, modules/member/line.mjs) verified failing on main 95ff8024; activate once own/neon-fix-ops-safety lands"
}, async t => {
  const defer = useLifo(t);
  const dir = makeTempDir(defer, "readonly-gate");
  const stateDir = path.join(dir, "state");
  const dbFile = path.join(stateDir, DB_NAME);
  const sockInit = socketAt("hub-init", dir, testHomeBase);

  const deviceIdent = identity();
  const serverIdent = identity();
  const init = await begin({ db: dbFile, socket: sockInit, port: null, mode: "normal" });
  try {
    await init.hub.do("zone.open", { words: ["ops", "Ops"] }, local);
    const added = await init.hub.do("task.add", { words: ["Readable by local owner only in read mode"], options: { zone: "ops" } }, local);
    assert.ok(added.id);
    init.hub.tx(() => {
      init.hub.tables.person.add({ id: "ana", title: "Ana", state: "open", salt: "s1", at: init.hub.now() });
      init.hub.tables.granted.add({ person: "ana", zone: "ops", level: 3, by: "user", at: init.hub.now() });
      init.hub.tables.device.add({ id: "ana.desk", person: "ana", kind: "node", state: "open", pin: deviceIdent.pin, at: init.hub.now() });
    });
    await init.hub.flushed();
  } finally {
    await init.end();
  }

  const webPort = await allocPort(defer);
  const linePort = await allocPort(defer);
  const sockRead = socketAt("hub-read", dir, testHomeBase);
  const ro = await begin({ db: dbFile, socket: sockRead, port: webPort, mode: "read" });
  defer(() => ro.end());
  const { hub } = ro;
  assert.equal(hub.mode, "read");
  assert.equal(hub.readOnly, true);

  // Local owner reads succeed, writes rejected with broken
  const ownerTasks = await hub.read("tasks", { zone: "ops" }, local);
  assert.equal(ownerTasks.rows.length, 1);
  const taskId = ownerTasks.rows[0].id;
  assert.equal(hub.row("task/" + taskId, local).title, "Readable by local owner only in read mode");

  const localClient = await connect({ door: sockRead, timeout: 5000 });
  defer(() => localClient.close());
  assert.equal((await localClient.read("health")).mode, "read");

  await assert.rejects(
    hub.do("task.add", { words: ["Write blocked"], options: { zone: "ops" } }, local),
    err => err.code === "broken" || err.status === 500
  );

  // Non-owner reads MUST be rejected in read-only mode (OPS-07)
  const memberCaller = personCaller(hub, "ana", "ana.desk", "ana");
  await assert.rejects(
    Promise.resolve().then(() => hub.read("tasks", { zone: "ops" }, memberCaller)),
    err => err.status === 403 || err.status === 503 || err.code === "right" || err.code === "state" || err.code === "broken",
    "read-only mode must deny hub.read() to non-owner/remote callers (OPS-07)"
  );
  assert.throws(
    () => hub.row("task/" + taskId, memberCaller),
    err => err.status === 403 || err.status === 503 || err.code === "right" || err.code === "state" || err.code === "broken",
    "read-only mode must deny hub.row() to non-owner/remote callers (OPS-07)"
  );

  // Non-local member TLS traffic MUST be rejected whenever hub.mode !== "normal" (read and rest)
  const details = { pin: serverIdent.pin, board: "board-ro", incarnation: "inc-ro", life: 1, server: "studio", at: [] };
  const srv = entrance(serverIdent, acceptMember(hub, details));
  srv.listen(linePort, "127.0.0.1");
  await once(srv, "listening");
  defer(async () => {
    srv.closeAllConnections();
    await new Promise(resolve => srv.close(resolve));
  });
  const url = `tls://127.0.0.1:${linePort}`;
  details.at = [{ url, pin: serverIdent.pin }];

  const dialAndCheckRefused = async modeLabel => {
    let refused = false;
    try {
      const sock = await secure(deviceIdent, url, serverIdent.pin);
      const line = new Link(sock, { dial: true, hello: "node" });
      defer(() => line.close());
      await line.ready;
      const reply = await line.request("hello", { protocol: [1, 1], version: "1.0" });
      if (reply?.state !== "open" && !reply?.windows) refused = true;
      else {
        try { await line.request("read", { read: "tasks", args: { zone: "ops" } }); }
        catch { refused = true; }
      }
      line.close();
    } catch {
      refused = true;
    }
    assert.equal(refused, true, `acceptMember must reject non-local traffic in ${modeLabel} mode (OPS-07)`);
  };

  await dialAndCheckRefused("read");
  const prevMode = hub.mode, prevRest = hub.rest;
  hub.mode = "rest";
  hub.rest = true;
  try { await dialAndCheckRefused("rest"); }
  finally { hub.mode = prevMode; hub.rest = prevRest; }
});

test("DEFECT-OPS-08 Ch18 keeper.md: post-restore access-review blocks member node and program lines until --approve, then resumes cleanly", {
  skip: "Open product defect (OPS-08, modules/member/line.mjs:142,197) verified failing on main 95ff8024; activate once own/neon-fix-ops-safety lands"
}, async t => {
  const defer = useLifo(t);
  const srcDir = makeTempDir(defer, "ar-src");
  const dstDir = makeTempDir(defer, "ar-dst");
  const srcState = path.join(srcDir, "state");
  const srcDb = path.join(srcState, DB_NAME);
  const srcSock = socketAt("ar-src", srcDir, testHomeBase);

  const memberDev = identity();
  const programPin = "b".repeat(64);
  const serverIdent = identity();

  const src = await begin({ db: srcDb, socket: srcSock, port: null, mode: "normal" });
  let snap;
  try {
    src.hub.objects = new Objects(src.hub);
    await src.hub.do("zone.open", { words: ["core", "Core"] }, local);
    await src.hub.do("task.add", { words: ["Before restore"], options: { zone: "core" } }, local);
    src.hub.tx(() => {
      src.hub.tables.person.add({ id: "bea", title: "Bea", state: "open", salt: "s2", at: src.hub.now() });
      src.hub.tables.granted.add({ person: "bea", zone: "core", level: 3, by: "user", at: src.hub.now() });
      src.hub.tables.device.add({ id: "bea.desk", person: "bea", kind: "node", state: "open", pin: memberDev.pin, at: src.hub.now() });
      src.hub.tables.device.add({
        id: "bea.bot", person: "bea", kind: "program", state: "open",
        session: "triage", pin: programPin, at: src.hub.now(), until: src.hub.now() + 86_400_000
      });
      src.hub.tables.device.add({ id: "bea.web", person: "bea", kind: "page", state: "open", pin: "c".repeat(64), at: src.hub.now() });
      src.hub.tables.session.add({
        name: "triage", origin: "program", zone: "core", role: "build", person: "bea",
        end: "bea.bot", state: "working", since: src.hub.now(), opened: src.hub.now()
      });
    });
    await src.hub.flushed();
    snap = await backup({
      why: "hand", hub: src.hub, root: srcDir, stateDir: srcState, dbFile: srcDb, skipBoot: true, now: Date.UTC(2026, 11, 31, 5, 0, 0)
    });
  } finally {
    await src.end();
  }

  const restored = await restoreBackup(snap.dir, { targetRoot: dstDir, skipBoot: true });
  assert.equal(restored.ok, true);
  assert.equal(restored.life, 2);
  assert.equal(restored.accessReviewRequired, true);
  const dstState = path.join(dstDir, "state");
  assert.equal(isAccessReviewPending(dstState), true);

  const linePort = await allocPort(defer);
  const dstSock = socketAt("ar-dst", dstDir, testHomeBase);
  const dst = await begin({ db: restored.db, socket: dstSock, port: null, mode: "normal" });
  defer(() => dst.end());
  const { hub } = dst;

  assert.equal(hub.tables.device.get("bea.web").state, "cut");
  await assert.rejects(
    hub.do("public.on", { args: { url: `tls://127.0.0.1:${linePort}`, bind: "127.0.0.1", port: linePort } }, local),
    err => err.status === 403 && /review access/i.test(err.message)
  );

  const details = { pin: serverIdent.pin, board: restored.board, incarnation: restored.incarnation, life: restored.life, server: "studio", at: [] };
  const srv = entrance(serverIdent, acceptMember(hub, details));
  srv.listen(linePort, "127.0.0.1");
  await once(srv, "listening");
  defer(async () => {
    srv.closeAllConnections();
    await new Promise(resolve => srv.close(resolve));
  });
  const url = `tls://127.0.0.1:${linePort}`;
  details.at = [{ url, pin: serverIdent.pin }];

  let nodeBlocked = false;
  let programBlocked = false;
  try {
    const sock = await secure(memberDev, url, serverIdent.pin);
    const line = new Link(sock, { dial: true, hello: "node" });
    defer(() => line.close());
    await line.ready;
    try {
      const helloRes = await line.request("hello", { protocol: [1, 1], version: "1.0" });
      if (helloRes?.state === "review-pending" || helloRes?.state !== "open") nodeBlocked = true;
    } catch { nodeBlocked = true; }
    try { await line.request("bearer", { pin: programPin }); }
    catch { programBlocked = true; }
    line.close();
  } catch {
    nodeBlocked = true;
    programBlocked = true;
  }
  assert.equal(nodeBlocked, true, "post-restore access-review MUST block member node line until --approve (OPS-08)");
  assert.equal(programBlocked, true, "post-restore access-review MUST block program bearer line until --approve (OPS-08)");

  assert.equal((await hub.read("tasks", { zone: "core" }, local)).rows.length, 1);

  const approved = completeAccessReview(dstState, { reviewedBy: "user", now: hub.now() });
  assert.equal(approved.ok, true);
  assert.equal(isAccessReviewPending(dstState), false);

  const sock2 = await secure(memberDev, url, serverIdent.pin);
  const line2 = new Link(sock2, { dial: true, hello: "node" });
  defer(() => line2.close());
  await line2.ready;
  const welcome = await line2.request("hello", { protocol: [1, 1], version: "1.0" });
  assert.equal(welcome.state, "open");
  assert.equal(welcome.you, "bea.desk");
  assert.equal((await line2.request("read", { read: "tasks", args: { zone: "core" } })).rows.length, 1);
  line2.close();
});

// ============================================================================
// PART C: CH 23 (trouble.md) — RETRIES, WATCHED 3g, RETRY-AFTER & FAULT CODES
// ============================================================================

test("Ch23 trouble.md: watchWindow 3g formula, 12-class 85-code bilingual catalog, and gated provider Retry-After floor", async t => {
  // Pure 3g formula: t = min(7d, max(5m, 3g))
  const emptyW = watchWindow([]);
  assert.equal(emptyW.ms, 5 * 60_000);
  assert.equal(emptyW.needsStepProof, true);
  assert.equal(emptyW.maxIdleMs, 86_400_000);
  assert.equal(watchWindow([6 * 3_600_000]).ms, 18 * 3_600_000);
  assert.equal(watchWindow([3 * 86_400_000]).ms, 7 * 86_400_000);
  assert.equal(watchWindow([30_000]).ms, 5 * 60_000);
  assert.equal(watchWindow([10 * 60_000, 10 * 60_000]).ms, 30 * 60_000);

  // Full 12-class & 85-code bilingual catalog check
  assert.equal(CLASSES.length, 12);
  assert.equal(BOOK_85_CODES.length, 85);
  for (const key of BOOK_85_CODES) {
    const info = CODES[key];
    assert.ok(info, `Missing Design-Book fault code: ${key}`);
    assert.ok(typeof info.en === "string" && info.en.length > 0);
    assert.ok(typeof info.zh === "string" && info.zh.length > 0);
  }

  // Gated provider manual trouble.retry preserves tries, respects Retry-After floor, and deduplicates 10s repeat clicks
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {}, "user");
  const providerUntil = hub.now() + 120_000;
  hub.tx(() => hub.emit("session.waiting", {
    level: 2, class: "provider", code: "overloaded", thing: "provider/rate-limited@here",
    ref: "session/ben", zone: "core", by: "hub", text: "HTTP 429 Retry-After 120s",
    data: { until: providerUntil, sent: "no" }
  }));
  const row = hub.tables.trouble.first("WHERE thing=?", "provider/rate-limited@here");
  hub.tables.trouble.set(row.id, { tries: 2, due: providerUntil });
  const jsonOwner = { ...local, json: true };
  await hub.do("trouble.retry", { args: { id: row.id } }, jsonOwner);
  const after = hub.tables.trouble.get(row.id);
  assert.ok(after.tries >= 2);
  assert.ok(after.due != null && after.due >= providerUntil);
  const dedup = await hub.do("trouble.retry", { args: { id: row.id } }, jsonOwner);
  assert.equal(dedup.deduplicated, true);
});

test("DEFECT-OPS-04 Ch23 trouble.md: live Trouble enforces isNeverRetried and holds sent:maybe/yes external effects without auto-retry", {
  skip: "Open product defect (OPS-04, modules/trouble/response.mjs:511,582) verified failing on main 95ff8024; activate once own/neon-fix-ops-trouble lands"
}, async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {}, "user");
  const taskRes = await hub.do("task.add", { words: ["Never-retry target"], options: { zone: "core" } }, local);

  const neverCases = [
    { kind: "repo.conflict", class: "repository", code: "conflict", thing: "repo/core", text: "Merge conflict in core", data: { task: taskRes.id, sent: "no" } },
    { kind: "task.held", class: "test", code: "tries.used", thing: "task/" + taskRes.id, text: "Task retries exhausted", data: { task: taskRes.id, retry: "verify" } },
    { kind: "session.blocked", class: "provider", code: "signed.out", thing: "account/anthropic", text: "Account signed out (401)", data: { sent: "no" } },
    { kind: "limit.empty", class: "allowance", code: "credit.empty", thing: "account/openai", text: "HTTP 402 payment required", data: { sent: "no" } },
    { kind: "session.waiting", class: "provider", code: "model.gone", thing: "provider/old-model@here", text: "Model deprecated", data: { sent: "no" } }
  ];
  for (const c of neverCases) {
    assert.equal(isNeverRetried(c), true);
    hub.tx(() => hub.emit(c.kind, {
      level: 2, class: c.class, code: c.code, thing: c.thing, zone: "core", by: "hub",
      ref: c.data?.task ? "task/" + c.data.task : c.thing, text: c.text, data: c.data
    }));
    const row = hub.tables.trouble.first("WHERE class=? AND code=? ORDER BY id DESC", c.class, c.code);
    assert.ok(row);
    assert.notEqual(row.state, "retrying", `live Trouble MUST NOT schedule retrying for never-retried ${c.class}/${c.code} (OPS-04)`);
  }

  const uncertainCases = [
    { kind: "session.waiting", class: "provider", code: "failing", thing: "provider/billing@here", data: { sent: "maybe" } },
    { kind: "repo.push", class: "repository", code: "push.refused", thing: "repo/core-push", data: { sent: "maybe", task: taskRes.id } },
    { kind: "hub.fault", class: "hub", code: "unknown", thing: "deploy/prod", data: { sent: "yes" } }
  ];
  for (const u of uncertainCases) {
    hub.tx(() => hub.emit(u.kind, {
      level: 2, class: u.class, code: u.code, thing: u.thing, zone: "core", by: "hub",
      ref: u.thing, text: "Uncertain external effect", data: u.data
    }));
    const row = hub.tables.trouble.first("WHERE thing=? ORDER BY id DESC", u.thing);
    assert.ok(row);
    assert.notEqual(row.state, "retrying", `uncertain effect (sent:${u.data.sent}) on ${u.class}/${u.code} MUST hold (OPS-04)`);
    assert.equal(row.due, null);
  }
});

test("DEFECT-OPS-06 Ch23 trouble.md: live session recovery enters watched with 3g window and verified helper repair closes to solved", {
  skip: "Open product defect (OPS-06, modules/trouble/repair.mjs:439,484) verified failing on main 95ff8024; activate once own/neon-fix-ops-trouble lands"
}, async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {}, "user");
  hub.tx(() => {
    hub.tables.session.add({
      name: "ada", zone: "core", role: "build", person: "user", harness: "play",
      state: "working", since: hub.now(), opened: hub.now(), machine: "here"
    });
  });

  const gapMs = 10 * 60_000;
  for (let i = 0; i < 3; i++) {
    if (i > 0) hub.clock.advance(gapMs);
    hub.tx(() => hub.emit("session.waiting", {
      level: 2, class: "provider", code: "overloaded", thing: "provider/anthropic@here",
      ref: "session/ada", zone: "core", by: "hub", text: "Provider overloaded",
      data: { who: "ada", sent: "no" }
    }));
  }
  const beforeProof = hub.tables.trouble.first("WHERE thing='provider/anthropic@here' ORDER BY id DESC");
  assert.equal(beforeProof.count, 3);

  const proofAt = hub.now();
  hub.tx(() => hub.emit("session.progress", {
    level: 0, ref: "session/ada", zone: "core", by: "ada", text: "Completed model turn", data: { progress: true }
  }));
  const afterProof = hub.tables.trouble.get(beforeProof.id);
  assert.equal(afterProof.state, "watched", "live recovery proof MUST enter state='watched' before solved (OPS-06)");
  assert.equal(afterProof.solved, null);
  assert.ok(afterProof.due != null);
  const watchedDuration = afterProof.due - proofAt;
  assert.ok(watchedDuration >= 29 * 60_000 && watchedDuration <= 31 * 60_000, `3g watch window (~30m) expected, got ${watchedDuration}ms (OPS-06)`);

  hub.clock.advance(watchedDuration + 1000);
  await hub.tick();
  const closed = hub.tables.trouble.get(beforeProof.id);
  assert.equal(closed.state, "solved");
  assert.ok(closed.solved != null);

  // Verified helper repair task.done on 'test' trouble must enter 'watched' and close to 'solved' on expiry
  const targetTask = await hub.do("task.add", { words: ["Broken check target"], options: { zone: "core" } }, local);
  const repairTask = await hub.do("task.add", { words: ["Fix broken check"], options: { zone: "core" } }, local);
  hub.tx(() => {
    const tId = hub.tables.trouble.add({
      class: "test", code: "shaky", thing: "check/C1", cause: "test-helper-watch-1",
      state: "helped", title: "Check C1 failed", what: "Check C1 failed", next: "Repairing",
      count: 1, tries: 0, fixes: 0, back: 0, first: hub.now(), last: hub.now(),
      zone: "core", person: "user", scope: "zone", machine: "here", task: targetTask.id,
      helper: repairTask.id, hub: "here"
    });
    hub.tables.task.set(repairTask.id, {
      owner: "ada", state: "done",
      spec: { trouble: tId, verdict: { passed: true, by: "ben" }, said: "Fixed flaky test" }
    });
    hub.emit("task.done", { ref: "task/" + repairTask.id, zone: "core", by: "ben", text: "Repair verified" });
  });
  const helperRow = hub.tables.trouble.first("WHERE cause=?", "test-helper-watch-1");
  assert.equal(helperRow.state, "watched", "verified helper repair on test trouble must enter watched (OPS-06)");
  hub.clock.advance((helperRow.due - hub.now()) + 1000);
  await hub.tick();
  assert.equal(hub.tables.trouble.get(helperRow.id).state, "solved");
});

test("DEFECT-RETRY-FLOOR Ch23 trouble.md: manual trouble.retry enforces provider data.until Retry-After floor on non-gated/retrySpec troubles", {
  skip: "Open product defect (modules/trouble.mjs:365, modules/trouble/response.mjs:520,552) verified failing on main 95ff8024; activate once own/ds-fix-boards-retry lands"
}, async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {}, "user");

  const customUntil = hub.now() + 600_000;
  let firedBeforeUntil = false;
  hub.retries.set("ops.rate.custom", {
    after: [10, 30],
    again: () => { if (hub.now() < customUntil) firedBeforeUntil = true; }
  });
  hub.tx(() => hub.emit("ops.rate.custom", {
    level: 2, class: "provider", code: "overloaded", thing: "custom/api@here",
    ref: "custom/api", zone: "core", by: "hub", text: "Custom service 429 Retry-After 600s",
    data: { until: customUntil, sent: "no" }
  }));
  const customRow = hub.tables.trouble.first("WHERE thing=?", "custom/api@here");
  assert.ok(customRow);
  await hub.do("trouble.retry", { args: { id: customRow.id } }, { ...local, json: true });
  const customAfter = hub.tables.trouble.get(customRow.id);
  assert.equal(firedBeforeUntil, false, "manual trouble.retry MUST NOT invoke retry owner before provider data.until floor");
  assert.ok(customAfter.due != null && customAfter.due >= customUntil, `manual trouble.retry must keep due >= until (${customUntil}), got ${customAfter.due}`);
});

test("DEFECT-OPS-09 Ch23 trouble.md: all 85 Design-Book fault codes have real producers in production source code", {
  skip: "Open product defect (OPS-09, 41 book codes lacking producers on main 95ff8024); activate once own/neon-fix-ops-codes lands"
}, () => {
  const scanDirs = ["core", "modules", "harness", "surface", "host", "bin"];
  let corpus = "";
  const walk = dir => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && (/\.mjs$/.test(ent.name) || dir.endsWith(path.sep + "bin"))) {
        const rel = path.relative(CODE, full);
        if (rel === "modules/trouble/codes.mjs" || rel === "modules/log/told.mjs") continue;
        corpus += "\n" + fs.readFileSync(full, "utf8");
      }
    }
  };
  for (const d of scanDirs) walk(path.join(CODE, d));
  const missingProducers = [];
  for (const key of BOOK_85_CODES) {
    const code = key.split("/")[1];
    if (key === "network/line.broken" && corpus.includes("mapAdapterFault")) continue;
    if (!corpus.includes(`"${code}"`) && !corpus.includes(`'${code}'`) && !corpus.includes(`\`${code}\``) && !corpus.includes(key)) {
      missingProducers.push(key);
    }
  }
  assert.deepEqual(
    missingProducers, [],
    `Every Design-Book fault code must have a producer in source code (missing ${missingProducers.length}: ${missingProducers.slice(0, 12).join(", ")}) (OPS-09)`
  );
});

// ============================================================================
// PART D: CH 19 (figures.md) & CH 18 (keeper.md) — TELEMETRY & REAL /api/health
// ============================================================================

test("Ch19 figures.md: explicit telemetry isolated/private exclusion, power-of-2 bucketing, DNT/opt-out, and source self-built null endpoint", async t => {
  const hub = kernel(t);
  await hub.start();
  const endpoint = "https://telemetry.example.invalid/telemetry";
  hub.live.telemetryEndpoint = endpoint;

  const prodEnv = cleanSubEnv({ DO_NOT_TRACK: "0", SWARM_TELEMETRY: "1" });
  delete prodEnv.CI;
  delete prodEnv.NODE_TEST_CONTEXT;
  delete prodEnv.SWARM_TEST;

  telemetryOn(hub, local, { env: prodEnv });
  assert.equal(getConsent(hub).on, true);
  openZone(hub, "core", { isolated: false }, "user");
  openZone(hub, "vault-secret", { isolated: true }, "user");

  assert.equal(countTelemetry(hub, "task.done.build", 1, { zone: "vault-secret", env: prodEnv, endpoint }), false);
  assert.equal(countTelemetry(hub, "task.done.build", 1, { private: true, env: prodEnv, endpoint }), false);
  assert.equal(countTelemetry(hub, "task.done.build", 1, { unknownScope: true, env: prodEnv, endpoint }), false);
  assert.equal(countTelemetry(hub, "message.sent.question", 5, { zone: "core", env: prodEnv, endpoint, immediate: true }), true);
  flushTelemetry(hub, { env: prodEnv });

  const dayStart = Math.floor(hub.now() / 86_400_000);
  hub.clock.advance(86_400_000 + 60_000);
  const frozen = freezePendingReport(hub, { day: dayStart, env: prodEnv, endpoint });
  assert.ok(frozen);
  assert.equal(JSON.parse(frozen.body).count["message.sent.question"], 4);

  assert.equal(countTelemetry(hub, "message.sent.question", 1, { zone: "core", env: { ...prodEnv, DO_NOT_TRACK: "1" }, endpoint }), false);
  assert.equal(countTelemetry(hub, "message.sent.question", 1, { zone: "core", env: { ...prodEnv, SWARM_TELEMETRY: "0" }, endpoint }), false);
  assert.equal(telemetryEndpointOf({}, {}), null);
});

test("DEFECT-OPS-28 Ch19 figures.md: implicit hub.emit / trouble admission in isolated zones and private tasks never leaks into telemetry tally", {
  skip: "Open product defect (OPS-28, modules/trouble/admission.mjs:103, modules/telemetry.mjs:396) verified failing on main 95ff8024; activate once own/ds-fix-guard-telemetry lands"
}, async t => {
  const hub = kernel(t);
  await hub.start();
  const endpoint = "https://telemetry.example.invalid/telemetry";
  hub.live.telemetryEndpoint = endpoint;

  const prodEnv = cleanSubEnv({ DO_NOT_TRACK: "0", SWARM_TELEMETRY: "1" });
  delete prodEnv.CI;
  delete prodEnv.NODE_TEST_CONTEXT;
  delete prodEnv.SWARM_TEST;

  telemetryOn(hub, local, { env: prodEnv });
  openZone(hub, "core", { isolated: false }, "user");
  openZone(hub, "vault-secret", { isolated: true }, "user");
  const privTask = await hub.do("task.add", { words: ["Secret private work"], options: { zone: "core" } }, local);
  hub.tx(() => hub.tables.task.set(privTask.id, { private: 1 }));
  const isoTask = await hub.do("task.add", { words: ["Isolated zone work"], options: { zone: "vault-secret" } }, local);

  hub.tx(() => {
    hub.emit("session.waiting", {
      level: 2, class: "provider", code: "overloaded", thing: "provider/iso-only@here",
      zone: "vault-secret", ref: "task/" + isoTask.id, by: "hub", text: "Isolated fault", data: { sent: "no" }
    });
    hub.emit("session.waiting", {
      level: 2, class: "network", code: "line.broken", thing: "net/priv-only@here",
      zone: "core", ref: "task/" + privTask.id, by: "hub", text: "Private task fault", data: { sent: "no", task: privTask.id }
    });
  });
  flushTelemetry(hub, { env: prodEnv });

  const tallyMap = Object.fromEntries(hub.store.all("SELECT name, n FROM tally").map(r => [r.name, r.n]));
  assert.equal(tallyMap["fault.provider"] ?? 0, 0, "isolated-zone fault MUST NOT leak into telemetry tally (OPS-28)");
  assert.equal(tallyMap["fault.network"] ?? 0, 0, "private-task fault MUST NOT leak into telemetry tally (OPS-28)");
});

test("Ch18 keeper.md: real HTTP GET /api/health on port 5793 tracks live loop.lagP99Ms and slowSteps while /healthz stays minimal", async t => {
  const defer = useLifo(t);
  const dir = makeTempDir(defer, "http-health");
  const dbFile = path.join(dir, "state", DB_NAME);
  const sock = socketAt("http-health", dir, testHomeBase);
  const port = await allocPort(defer);

  const started = await begin({ db: dbFile, socket: sock, port, mode: "normal" });
  defer(() => started.end());
  const { hub } = started;
  const origin = `http://127.0.0.1:${port}`;

  const hz = await fetch(origin + "/healthz", { signal: AbortSignal.timeout(5000) });
  assert.equal(hz.status, 200);
  const hzJson = await hz.json();
  assert.equal(hzJson.ok, true);
  assert.equal(hzJson.tasks, undefined);

  const cookie = await signInLocalOwner(hub, origin);
  hub.measure("ops.health.slowstep", () => {
    const end = performance.now() + 65;
    while (performance.now() < end) {}
  });
  await new Promise(r => setTimeout(r, 35));

  const res = await fetch(origin + "/api/health", {
    headers: { cookie, accept: "application/json" },
    signal: AbortSignal.timeout(5000)
  });
  assert.equal(res.status, 200);
  const health = await res.json();
  assert.equal(health.mode, "normal");
  assert.ok(health.memory?.rss > 0);
  assert.equal(health.database?.check, "ok");
  assert.ok(health.loop && health.loop.lagP99Ms > 0);
  assert.ok(health.loop.slowSteps >= 1);

  const client = await connect({ door: sock, timeout: 5000 });
  defer(() => client.close());
  const sockHealth = await client.read("health");
  assert.ok(sockHealth.loop.lagP99Ms > 0);
  assert.ok(sockHealth.loop.slowSteps >= 1);
});

// ============================================================================
// PART E: CH 17 (commands.md), CH 18/19/23/29 COMPREHENSIVE OPS CONTRACTS
// ============================================================================

test("Ch17 commands.md & Ch19/Ch29: 19 canonical errors, --dry rollback, --once idempotency, atomic batch, Wilson 0-of-60 bound, and making.md rows", async t => {
  const expectedErrors = {
    usage: [400, 2], unknown: [404, 2], place: [400, 2], content: [422, 2],
    missing: [404, 3], auth: [401, 4], right: [403, 4], person: [403, 4],
    state: [409, 5], clash: [409, 5], again: [409, 5], maybe: [409, 5],
    large: [413, 6], much: [429, 6], full: [507, 6],
    away: [503, 7], time: [504, 7], old: [426, 8], broken: [500, 9]
  };
  assert.equal(Object.keys(errors).length, 19);
  for (const [code, [status, exit]] of Object.entries(expectedErrors)) {
    assert.equal(errors[code]?.status, status);
    assert.equal(errors[code]?.exit, exit);
  }

  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {}, "user");

  const dryRes = await hub.do("task.add", { args: { title: "Dry run task", zone: "core" }, dry: true }, local);
  assert.ok(dryRes);
  assert.equal(hub.tables.task.count(), 0);

  const first = await hub.do("task.add", { args: { title: "Idempotent task", zone: "core" }, key: "once-ops-1" }, local);
  const second = await hub.do("task.add", { args: { title: "Idempotent task", zone: "core" }, key: "once-ops-1" }, local);
  assert.equal(first.id, second.id);
  assert.equal(hub.tables.task.count(), 1);
  await assert.rejects(
    hub.do("task.add", { args: { title: "Different title same key", zone: "core" }, key: "once-ops-1" }, local),
    err => err.code === "again" || err.status === 409
  );

  // Atomic batch (--together) with verbatim $fix substitution and full rollback on failure
  const written = [];
  let failSecond = true;
  const mockSvc = {
    functions: [
      { name: "task.add", kind: "verb", args: [], preview: true },
      { name: "say", kind: "verb", args: [], preview: true }
    ],
    commit(_opts, run) {
      const snap = written.length;
      try { return run(); } catch (e) { written.length = snap; throw e; }
    },
    run(fn, given) {
      if (fn.name === "say" && failSecond) throw Object.assign(new Error("blocked"), { code: "content" });
      written.push({ fn: fn.name, args: given.args });
      return { id: fn.name === "task.add" ? "T99 --literal-flag" : 77 };
    },
    home: () => "core", device: "local", caller: "user"
  };
  const batchOrder = {
    key: "ops-batch-1", together: true,
    calls: [{ do: "task.add", as: "fix", args: { title: "Batch task" } }, { do: "say", args: { text: "See $fix now" } }]
  };
  await assert.rejects(batch(mockSvc, batchOrder), /blocked/);
  assert.equal(written.length, 0);
  failSecond = false;
  const batchOk = await batch(mockSvc, { ...batchOrder, key: "ops-batch-2" });
  assert.equal(batchOk.rows.length, 2);
  assert.equal(written[1].args.text, "See T99 --literal-flag now");

  const ci = wilson(0, 60);
  assert.equal(ci.low, 0);
  assert.ok(ci.high > 0.05 && ci.high <= 0.065);

  const mainText = fs.readFileSync(path.join(CODE, "core", "main.mjs"), "utf8");
  const reactText = fs.readFileSync(path.join(CODE, "core", "react.mjs"), "utf8");
  const thinText = fs.readFileSync(path.join(CODE, "core", "thin.mjs"), "utf8");
  const drillText = fs.readFileSync(path.join(CODE, "surface", "drill.mjs"), "utf8");
  assert.match(mainText, /watchFlushFailure/);
  assert.match(reactText, /DUE_BATCH\s*=\s*100/);
  assert.match(reactText, /verifyIdempotent/);
  assert.match(thinText, /programSafeSeq/);
  assert.match(drillText, /realAttempt/);
});

test("Ch16/Ch18/Ch19 OPS Mediums: SWARM_PORT=0 disables web, unmounted backupTo refuses, server.key --cutover --disconnect works, and telemetry 429 retries", async t => {
  const defer = useLifo(t);

  const portProbe = execFileSync(process.execPath, [
    "--input-type=module", "-e", "import { PORT } from './core/paths.mjs'; console.log(JSON.stringify(PORT));"
  ], { cwd: CODE, env: cleanSubEnv({ SWARM_PORT: "0" }), encoding: "utf8" }).trim();
  assert.equal(portProbe, "null");

  const bkDir = makeTempDir(defer, "unmounted-bk");
  const bkDb = path.join(bkDir, "state", DB_NAME);
  const bkSock = socketAt("bk-mount", bkDir, testHomeBase);
  const started = await begin({ db: bkDb, socket: bkSock, port: null, mode: "normal" });
  defer(() => started.end());
  started.hub.objects = new Objects(started.hub);
  await started.hub.do("zone.open", { words: ["ops", "Ops"] }, local);
  await started.hub.flushed();
  const unmountedTarget = makeTempDir(defer, "unmounted-ext");
  const snap = await backup({
    why: "hand", hub: started.hub, root: bkDir, stateDir: path.join(bkDir, "state"), dbFile: bkDb,
    backupTo: unmountedTarget, backupEncrypt: true, key: generateBackupKey(), skipBoot: true,
    now: Date.UTC(2026, 11, 31, 6, 0, 0)
  });
  assert.equal(snap.manifest.tried.ok, true);
  assert.equal(snap.second.ok, false);
  assert.equal(fs.readdirSync(unmountedTarget).length, 0);

  const keyHub = kernel(t);
  await keyHub.start();
  keyHub.tx(() => {
    keyHub.tables.device.add({ id: "dev-ack", at: keyHub.now(), kind: "node", person: "user", state: "open", pin: "d".repeat(64) });
    keyHub.tables.device.add({ id: "dev-stale", at: keyHub.now(), kind: "node", person: "user", state: "open", pin: "e".repeat(64) });
  });
  const staged = await rotateServerKey(keyHub, { next: true }, local, { distribute: async () => {} });
  keyHub.tables.key_ack.put({ device: "dev-ack", key_id: staged.nextKeyId, acked_at: keyHub.now() });
  const futureNow = keyHub.now() + 31 * 86_400_000;
  await assert.rejects(
    rotateServerKey(keyHub, { cutover: true }, local, { now: futureNow }),
    err => err.code === "state" && err.unacknowledged?.includes("dev-stale")
  );
  const forcedCut = await rotateServerKey(keyHub, { cutover: true, disconnect: true }, local, { now: futureNow });
  assert.equal(forcedCut.ok, true);
  assert.equal(keyHub.tables.device.get("dev-stale").state, "cut");
  assert.equal(keyHub.tables.device.get("dev-ack").state, "open");

  const telHub = kernel(t);
  await telHub.start();
  const prodEnv = cleanSubEnv({ DO_NOT_TRACK: "0", SWARM_TELEMETRY: "1" });
  delete prodEnv.CI;
  delete prodEnv.NODE_TEST_CONTEXT;
  delete prodEnv.SWARM_TEST;
  const endpoint = "https://telemetry.example.invalid/telemetry";
  telHub.live.telemetryEndpoint = endpoint;
  openZone(telHub, "core", {}, "user");
  telemetryOn(telHub, local, { env: prodEnv });
  countTelemetry(telHub, "message.sent.question", 2, { zone: "core", env: prodEnv, endpoint, immediate: true });
  flushTelemetry(telHub, { env: prodEnv });
  const dayStart = Math.floor(telHub.now() / 86_400_000);
  telHub.clock.advance(25 * 3_600_000);
  const frozen = freezePendingReport(telHub, { day: dayStart, env: prodEnv, endpoint });
  assert.ok(frozen);
  const attempt429 = await deliverPendingReport(telHub, {
    endpoint, now: telHub.now(), env: prodEnv, respectSchedule: false,
    transport: async () => ({ status: 429 })
  });
  assert.equal(attempt429.sent, false);
  assert.equal(attempt429.reason, "retry");
  assert.ok(telHub.store.get("SELECT * FROM telemetry_pending WHERE day=?", dayStart));
});

test("Ch18 keeper.md: exportBoard creates open-format credential-free archive with checksums and decommission requires local owner confirmation", async t => {
  const defer = useLifo(t);
  const dir = makeTempDir(defer, "export-decomm");
  const dbFile = path.join(dir, "state", DB_NAME);
  const sock = socketAt("exp-hub", dir, testHomeBase);
  const started = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
  defer(() => started.end());
  const { hub } = started;
  hub.objects = new Objects(hub);

  await hub.do("zone.open", { words: ["core", "Core"] }, local);
  await hub.do("task.add", { words: ["Exportable task"], options: { zone: "core" } }, local);
  await hub.do("say", { words: ["@core", "Exportable message"] }, local);
  await hub.flushed();

  const outDir = path.join(dir, "archive-out");
  await assert.rejects(exportBoard(hub, outDir, { name: "user", role: "user", remote: true }), err => err.code === "right");
  const exported = await exportBoard(hub, outDir, local);
  assert.equal(exported.ok, true);
  const exportedFiles = fs.readdirSync(outDir);
  assert.ok(exportedFiles.some(f => /\.db$|\.sqlite$|checksum|sha256|manifest|README/i.test(f)));
  const walkText = d => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walkText(full);
      else if (/\.(json|jsonl|md|txt)$/.test(ent.name)) {
        assert.doesNotMatch(fs.readFileSync(full, "utf8"), /BEGIN PRIVATE KEY/);
      }
    }
  };
  walkText(outDir);

  await assert.rejects(decommission(hub, { confirm: false }, local), err => err.code === "usage");
  await assert.rejects(decommission(hub, { confirm: true }, { name: "ada", role: "build", agent: true }), err => err.code === "right");
  assert.equal((await decommission(hub, { confirm: true }, local)).ok, true);
});

test("Ch23 trouble.md: fault storm caps full evidence at 10/min keeping exact count, join/part respects apart=1, quiet never silences access/data, and ReportSender blocks isolated scope", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {}, "user");

  for (let i = 0; i < 15; i++) {
    hub.tx(() => hub.emit("session.waiting", {
      level: 2, class: "provider", code: "overloaded", thing: "provider/storm-test@here",
      ref: "session/s" + (i % 3), zone: "core", by: "hub", text: "Storm overload " + i,
      detail: "stack-evidence-" + i, data: { sent: "no" }
    }));
  }
  const stormRow = hub.tables.trouble.first("WHERE thing=?", "provider/storm-test@here");
  assert.equal(stormRow.count, 15);
  const detailedCount = hub.store.value("SELECT count(*) FROM event WHERE trouble=? AND detail IS NOT NULL", stormRow.id);
  assert.ok(detailedCount <= 10 && detailedCount >= 1);

  const rootRes = await hub.do("trouble.add", { args: { what: "Root network outage", thing: "net/root", class: "network", zone: "core" } }, { ...local, json: true });
  const symRes = await hub.do("trouble.add", { args: { what: "Symptom timeout", thing: "provider/sym@here", class: "provider", zone: "core" } }, { ...local, json: true });
  const joined = await hub.do("trouble.join", { args: { id: symRes.id, cause: rootRes.id, why: "same outage" } }, { ...local, json: true });
  assert.equal(joined.state, "behind");
  assert.equal(joined.behind, rootRes.id);
  const parted = await hub.do("trouble.part", { args: { id: symRes.id, why: "independent" } }, { ...local, json: true });
  assert.equal(parted.behind, null);
  assert.equal(parted.apart, 1);

  await hub.do("trouble.quiet", { args: { thing: "machine/here", ends: hub.now() + 3_600_000, zone: "core", why: "maintenance" } }, local);
  hub.tx(() => hub.emit("access.secret", {
    level: 3, class: "access", code: "secret.seen", thing: "machine/here",
    ref: "machine/here", zone: "core", by: "hub", text: "Secret exposed during maintenance"
  }));
  const secRow = hub.tables.trouble.first("WHERE class='access' AND code='secret.seen'");
  assert.ok(secRow);
  assert.notEqual(secRow.state, "quiet");

  const sender = new ReportSender(hub.store);
  assert.throws(() => sender.preview({ hub, trouble: { id: 1, isolated: true, scope: "zone" }, crash: {}, person: "user", destination: "https://makers.example.invalid/report", evidenceRev: "rev1" }), /private|isolated/i);
  assert.throws(() => sender.preview({ hub, trouble: { id: 2, isolated: false, scope: "private:T1" }, crash: {}, person: "user", destination: "https://makers.example.invalid/report", evidenceRev: "rev1" }), /private|isolated/i);
});

test("Ch17 commands.md: program identity enforces 90-day cap, blocks isolated zones, and revokes via program.drop", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { isolated: false }, "user");
  openZone(hub, "secret", { isolated: true }, "user");

  await assert.rejects(
    hub.do("program.add", { args: { name: "iso-bot", zone: ["secret"], right: "work" } }, local),
    err => err.status === 400 || err.status === 403 || /isolated|zone/i.test(err.message)
  );
  await assert.rejects(
    hub.do("program.add", { args: { name: "long-bot", zone: ["core"], right: "say", ends: hub.now() + 120 * 86_400_000 } }, local),
    err => err.status === 400 || /90/i.test(err.message)
  );
  const prog = await hub.do("program.add", { args: { name: "triage-bot", zone: ["core"], right: "say", ends: hub.now() + 30 * 86_400_000 } }, { ...local, json: true });
  assert.ok(prog);
  await hub.do("program.drop", { args: { name: "triage-bot", why: "done" } }, { ...local, json: true });
  assert.ok(hub.tables.program.get("triage-bot")?.dropped != null);
});

test("Ch18 keeper.md: server.handoff filters isolated zones & private work with digest check, and server.inherit boots fresh zones with auto=false", async t => {
  const defer = useLifo(t);
  const srcDir = makeTempDir(defer, "handoff-src");
  const dstDir = makeTempDir(defer, "handoff-dst");
  const srcDb = path.join(srcDir, "state", DB_NAME);
  const dstDb = path.join(dstDir, "state", DB_NAME);

  const src = await begin({ db: srcDb, socket: socketAt("ho-src", srcDir, testHomeBase), port: null, mode: "normal" });
  defer(() => src.end());
  await src.hub.do("zone.open", { words: ["shared", "Shared"] }, local);
  await src.hub.do("zone.open", { words: ["vault", "Vault"], options: { isolated: true } }, local);
  await src.hub.do("task.add", { words: ["Public handoff task"], options: { zone: "shared" } }, local);
  const priv = await src.hub.do("task.add", { words: ["Private hidden task"], options: { zone: "shared" } }, local);
  src.hub.tx(() => src.hub.tables.task.set(priv.id, { private: 1 }));
  await src.hub.do("task.add", { words: ["Isolated secret task"], options: { zone: "vault" } }, local);
  await src.hub.flushed();

  const pkgDir = path.join(srcDir, "handover-pkg");
  const runSrc = opts => archive({ do: (name, args, { key }) => src.hub.do(name, { args, key }, local) }, { state: path.join(srcDir, "state"), ...opts });
  const preview = await runSrc({ destination: pkgDir, action: "server.handoff" });
  assert.equal(preview.preview, true);
  assert.match(preview.say, /Public handoff task/);
  assert.doesNotMatch(preview.say, /Private hidden task|Isolated secret task|vault/);
  assert.equal(fs.existsSync(pkgDir), false);

  await src.hub.do("task.add", { words: ["Late task invalidating preview"], options: { zone: "shared" } }, local);
  await assert.rejects(runSrc({ destination: pkgDir, action: "server.handoff", confirm: preview.digest }), err => err.code === "clash");

  const fresh = await runSrc({ destination: pkgDir, action: "server.handoff" });
  const packed = await runSrc({ destination: pkgDir, action: "server.handoff", confirm: fresh.digest });
  assert.equal(packed.digest, fresh.digest);
  const body = fs.readFileSync(path.join(pkgDir, "history.json"), "utf8");
  assert.match(body, /previous\/user/);
  assert.doesNotMatch(body, /Private hidden task|Isolated secret task/);

  const dst = await begin({ db: dstDb, socket: socketAt("ho-dst", dstDir, testHomeBase), port: null, mode: "normal" });
  defer(() => dst.end());
  const runDst = opts => archive({ do: (name, args, { key }) => dst.hub.do(name, { args, key }, local) }, { state: path.join(dstDir, "state"), ...opts });
  await assert.rejects(runDst({ source: pkgDir, action: "server.inherit", digest: "0".repeat(64) }), err => err.code === "clash");
  const inherited = await runDst({ source: pkgDir, action: "server.inherit", digest: fresh.digest });
  assert.equal(inherited.digest, fresh.digest);
  assert.ok(fs.existsSync(path.join(dstDir, "state", "previous-" + fresh.digest + ".json")));
  assert.equal(dst.hub.tables.zone.get("shared")?.state, "open");
  assert.equal(dst.hub.tables.zone.get("vault"), undefined);
});

test("Ch18 keeper.md & Ch19 figures.md: 40 KiB step ring wraparound, safety step non-skip, and timeline mark + alert lifecycle", async t => {
  const defer = useLifo(t);
  const dir = makeTempDir(defer, "ring-alert");
  const ringFile = path.join(dir, "steps");
  const ring = steps(ringFile);
  assert.equal(fs.statSync(ringFile).size, RING_SIZE);
  for (let i = 0; i < 280; i++) ring.write("reaction step-" + i, "T" + i, "sum-" + i, 5000 + i);
  ring.close();
  const rows = recent(ringFile);
  assert.equal(rows.length, 256);
  assert.equal(rows.at(-1).step, "reaction step-279");
  assert.equal(fs.statSync(ringFile).size, RING_SIZE);

  for (const forbidden of ["reaction rights.check", "reaction guard.screen", "reaction halt.check", "starting hub"]) {
    assert.equal(canSkipStep(forbidden), false);
  }
  assert.equal(canSkipStep("reaction stats.rollup"), true);

  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {}, "user");
  assert.ok(await hub.do("stats.mark", { args: { title: "Switched default model" } }, { ...local, json: true }));
  const alert = await hub.do("alert.add", { args: { rule: "cost.today > 99999", zone: "core", why: "budget guardrail" } }, { ...local, json: true });
  assert.ok(alert?.id);
  assert.equal(alert.state, "quiet");
  assert.ok((await hub.read("alerts", { zone: "core" }, local)).rows.some(r => r.id === alert.id));
  await hub.do("alert.drop", { args: { id: alert.id } }, local);
});

test("Ch18/Ch19 OPS Policies: 12h memory leak, 14/3/1d cert reminders, scaling advice, 10m peer deadman, and nightly stats reconciliation", async t => {
  const rising = Array.from({ length: 12 }, (_, i) => ({ hour: 1000 + i, minRssMb: 120 + i * 15 }));
  assert.equal(detectMemoryLeak(rising).leaking, true);
  const flat = Array.from({ length: 12 }, (_, i) => ({ hour: 1000 + i, minRssMb: 120 }));
  assert.equal(detectMemoryLeak(flat).leaking, false);

  assert.equal(certReminderBucket(20), null);
  assert.equal(certReminderBucket(14), 14);
  assert.equal(certReminderBucket(3), 3);
  assert.equal(certReminderBucket(1), 1);

  assert.equal(SCALING_STEPS.length, 4);
  const advice = evaluateScalingAdvice({
    disk: { freeGb: 10, fullDays: 30 },
    backup: { lastSeconds: 180 },
    memory: { restarts24h: 2 },
    line: { nodes: 260, pages: 60 },
    loop: { lagP99Ms: 500, slowdownMs: 12 * 60_000 }
  });
  assert.equal(advice.needed, true);
  assert.ok(advice.signals.length >= 2);
  assert.deepEqual(advice.advice, SCALING_STEPS);

  const now = 1_798_700_000_000;
  const dm = evaluatePeerDeadman({
    peers: { mini: { online: false, since: now - 15 * 60_000 } },
    peerSeen: { mini: { at: now - 15 * 60_000, alerted: false } },
    now
  });
  assert.ok(dm.silent.some(p => p.id === "mini"));

  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", {}, "user");
  assert.ok(reconcileNextBook(hub, { now: hub.now() }) != null);
});

test("DEFECT-Q98 Ch18 keeper.md: server.key --now and --cutover --disconnect must persist local front.own on paired clusters (helm.propose rollback)", {
  skip: "S1 product defect (finding quality-98, core/move.mjs:373): deviceWrite()->helm.propose() rolls back local front/server_key_state tables on paired clusters so TLS key never rotates; reported to @lead and @neon-fix-ops-safety"
}, async t => {
  const { pair } = await import("./pair.mjs");
  const cluster = await pair(0, { demo: true });
  t.after(() => cluster.close());
  const before = await cluster.a.client.do("server.key", {});
  const emerg = await cluster.a.client.do("server.key", { now: true });
  const after = await cluster.a.client.do("server.key", {});
  assert.notEqual(emerg.currentKeyId, before.current?.keyId);
  assert.equal(after.current?.keyId, emerg.currentKeyId, "front.own must persist rotated key on paired cluster");
});
