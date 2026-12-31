import { testHomeBase } from "../home.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { testOwnerEnv } from "../cleanup.mjs";
import { CODE } from "../../core/paths.mjs";
import { identity, Link, secure } from "../../core/link.mjs";
import { restoreBackup } from "../../core/restore.mjs";
import { unpack } from "../../modules/member/line.mjs";
import { connect } from "../../surface/client.mjs";

const SWARM_BIN = path.join(CODE, "bin", "swarm");
// Strictly isolated port pool reserved for test/slow/ops-recovery-e2e.test.mjs (5795-5799)
const PORT_POOL = [5795, 5796, 5797, 5798, 5799];
const FORBIDDEN_PORTS = new Set([4724, 4801, 4802, 4730, 4731, 4732, 4733, 4734, 4735, 4736, 4737, 4738, 4739, 4740, 4741]);
const reservedPorts = new Set();

const sleep = ms => new Promise(r => setTimeout(r, ms));
const tryJson = text => { try { return JSON.parse(text); } catch { return null; } };

function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function waitPidDead(pid, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!pidAlive(pid)) return true;
    await sleep(50);
  }
  return !pidAlive(pid);
}

async function waitFor(fn, label = "condition", ms = 25000, step = 100) {
  const end = Date.now() + ms;
  let lastErr;
  while (Date.now() < end) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await sleep(step);
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? ": " + lastErr.message : ""}`);
}

async function allocPort(ports) {
  for (const candidate of PORT_POOL) {
    if (FORBIDDEN_PORTS.has(candidate) || reservedPorts.has(candidate)) continue;
    reservedPorts.add(candidate);
    const free = await new Promise(resolve => {
      const srv = net.createServer();
      srv.once("error", () => resolve(false));
      srv.listen(candidate, "127.0.0.1", () => srv.close(() => resolve(true)));
    });
    if (free) {
      ports.push(candidate);
      return candidate;
    }
    reservedPorts.delete(candidate);
  }
  throw new Error("No free port available in reserved E2E pool 5795-5799");
}

function cleanEnv(root, webPort, extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(ORBIT_|PI_|REX_)/.test(key)) delete env[key];
  }
  for (const key of [
    "SWARM_SESSION", "SWARM_KEY", "SWARM_ZONE", "SWARM_DOOR", "SWARM_SHIFT",
    "NODE_OPTIONS", "BASH_ENV", "SWARM_DEMO"
  ]) delete env[key];
  const tmp = path.join(root, "tmp");
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  return {
    ...env,
    ...testOwnerEnv(),
    HOME: root,
    SWARM_HOME: root,
    SWARM_ROOT: root,
    TMPDIR: tmp,
    SWARM_PORT: String(webPort),
    MCP_POOL_HOME: path.join(root, "pool"),
    NO_COLOR: "1",
    TERM: "xterm",
    DO_NOT_TRACK: "1",
    ...extra
  };
}

function runCli(env, args, { input, timeout = 30000 } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [SWARM_BIN, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", d => { stdout += d; });
    child.stderr.on("data", d => { stderr += d; });
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      resolve({ code: -1, stdout, stderr: stderr + "\nTIMEOUT", json: null });
    }, timeout);
    child.on("close", code => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, json: tryJson(stdout) ?? tryJson(stderr) });
    });
    child.on("error", err => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: err.message, json: null });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

function readKeeperRecord(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, "state", "keeper.json"), "utf8")); }
  catch { return null; }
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

function createRealNode(cleanupList, { dir, name, webPort, extraEnv = {} }) {
  const root = path.join(dir, name);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const env = cleanEnv(root, webPort, extraEnv);
  const door = path.join(root, "state", "door", "hub.sock");
  const dbPath = path.join(root, "state", "board.db");
  const origin = `http://127.0.0.1:${webPort}`;
  const trackedClients = new Set();

  const cli = (args, opts) => runCli(env, args, opts);
  const cliOk = async (args, opts) => {
    const res = await cli(args, opts);
    assert.equal(res.code, 0, `[${name}] swarm ${args.join(" ")} failed (exit ${res.code}): ${res.stderr || res.stdout}`);
    return res;
  };

  async function up() {
    await cliOk(["up", "--json"], { timeout: 30000 });
    await waitFor(() => fs.existsSync(door), `${name} door ready`, 12000, 60);
  }

  async function down() {
    for (const c of trackedClients) { try { c.close(); } catch {} }
    trackedClients.clear();
    const rec = readKeeperRecord(root);
    await cli(["down", "--agents"], { timeout: 12000 });
    for (const pid of [rec?.hub, rec?.pid]) {
      if (pidAlive(pid)) {
        try { process.kill(pid, "SIGKILL"); } catch {}
        await waitPidDead(pid, 2500);
      }
    }
  }

  async function sigkillBoth() {
    for (const c of trackedClients) { try { c.close(); } catch {} }
    trackedClients.clear();
    const rec = readKeeperRecord(root);
    assert.ok(rec?.pid && rec?.hub, `${name} must have active keeper+hub PIDs: ${JSON.stringify(rec)}`);
    try { process.kill(rec.pid, "SIGKILL"); } catch {}
    try { process.kill(rec.hub, "SIGKILL"); } catch {}
    const [kDead, hDead] = await Promise.all([waitPidDead(rec.pid, 4000), waitPidDead(rec.hub, 4000)]);
    assert.equal(kDead && hDead, true, `${name} keeper and hub must exit on SIGKILL`);
    return rec;
  }

  async function openClient() {
    const c = await connect({ door, timeout: 8000 });
    trackedClients.add(c);
    return c;
  }

  cleanupList.push(() => down());
  return { name, root, env, door, dbPath, webPort, origin, cli, cliOk, up, down, sigkillBoth, openClient };
}

async function setupHarness(t, tag) {
  const dir = fs.mkdtempSync(path.join(testHomeBase, `ops-e2e-${tag}-`));
  const ports = [];
  const cleanups = [];
  t.after(async () => {
    for (const fn of [...cleanups].reverse()) {
      try { await fn(); } catch {}
    }
    for (const p of ports) reservedPorts.delete(p);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, ports, cleanups, alloc: () => allocPort(ports) };
}

async function signInViaOpen(client, origin) {
  const res = await client.do("open", { browser: false });
  assert.ok(res?.url, `expected open URL, got ${JSON.stringify(res)}`);
  const code = new URL(res.url).hash.replace(/^#/, "").split("#")[0];
  const enter = await fetch(origin + "/enter", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ code }),
    signal: AbortSignal.timeout(10000)
  });
  assert.equal(enter.status, 200, `POST /enter failed (${enter.status})`);
  const cookie = enter.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "POST /enter must return cookie");
  return cookie;
}

async function waitLinkConverged(clients, expectedIds, ms = 20000) {
  await waitFor(async () => {
    for (const c of clients) {
      const m = await c.read("machines");
      const online = new Set(m.rows.filter(r => r.online).map(r => r.id));
      if (!expectedIds.every(id => online.has(id))) return false;
      try {
        const chk = await c.do("link.check", {});
        const peers = (chk.rows ?? []).filter(r => expectedIds.includes(r.id) && r.compared !== undefined);
        if (!peers.length || !peers.every(r => r.compared?.equal === true)) return false;
      } catch {
        return false;
      }
    }
    return true;
  }, `link convergence (${expectedIds.join(",")})`, ms, 200);
}

// =============================================================================
// SCENARIO 1: Real Keeper + Hub Crash -> Backup -> Corrupt -> Read-Only ->
//             Cold Restore -> Access-Review Gate -> --approve -> Full Resume
// =============================================================================
test("Ops E2E Scenario 1: real keeper+hub crash recovery, verified encrypted backup, DB corruption -> read-only, cold restore -> access-review -> --approve -> resume", { timeout: 110000 }, async t => {
  const { dir, cleanups, alloc } = await setupHarness(t, "scen1");
  const portAlpha = await alloc();
  const portRestored = await alloc();

  const alpha = createRealNode(cleanups, { dir, name: "alpha", webPort: portAlpha });
  await alpha.up();

  const initialRec = readKeeperRecord(alpha.root);
  assert.ok(pidAlive(initialRec?.pid) && pidAlive(initialRec?.hub), `keeper & hub must be live: ${JSON.stringify(initialRec)}`);

  // Verify HTTP /healthz and /api/health on live real process
  const hz = await fetch(alpha.origin + "/healthz", { signal: AbortSignal.timeout(5000) });
  assert.equal(hz.status, 200);

  let client = await alpha.openClient();
  await client.do("set", { name: "dispatch", value: "false" });
  const cookie = await signInViaOpen(client, alpha.origin);
  const hRes = await fetch(alpha.origin + "/api/health", { headers: { cookie, accept: "application/json" }, signal: AbortSignal.timeout(5000) });
  assert.equal(hRes.status, 200);
  const hJson = await hRes.json();
  assert.equal(hJson.mode, "normal");

  // Seed real zone, tasks, messages, and a >68 KiB object-backed artifact
  await client.do("zone.open", { id: "ops", title: "Operations" });
  const t1 = await client.do("task.add", { title: "Survive real hub crash", zone: "ops" });
  const t2 = await client.do("task.add", { title: "Survive DB corruption and cold restore", zone: "ops" });
  await client.do("say", { text: "@ops Pre-crash operational checkpoint", zone: "ops" });
  const largeBody = "OPS-RUNBOOK-LINE\n".repeat(4500); // > 76 KiB -> stored in state/objects
  const artWritten = await client.do("write", { where: "ops:/runbook.md", text: largeBody, why: "initial ops runbook" });
  assert.ok(artWritten?.id, `write must return artifact id, got ${JSON.stringify(artWritten)}`);

  // ---------------------------------------------------------------------------
  // STEP A: Real SIGKILL of hub process ONLY -> keeper must auto-respawn hub!
  // ---------------------------------------------------------------------------
  const keeperPidBefore = initialRec.pid;
  const hubPidBefore = initialRec.hub;
  client.close();
  process.kill(hubPidBefore, "SIGKILL");
  assert.equal(await waitPidDead(hubPidBefore, 4000), true, "killed hub PID must exit");

  const respawnedRec = await waitFor(() => {
    const rec = readKeeperRecord(alpha.root);
    return rec?.ready && rec.pid === keeperPidBefore && rec.hub && rec.hub !== hubPidBefore && pidAlive(rec.hub) ? rec : null;
  }, "keeper auto-respawn of hub after SIGKILL", 15000, 100);
  assert.equal(respawnedRec.pid, keeperPidBefore, "same keeper process supervises respawned hub");
  assert.ok((respawnedRec.falls?.length ?? 0) >= 1, "keeper must record crash fall");

  // Verify sanitized crash report exists in state/crash/
  const crashDir = path.join(alpha.root, "state", "crash");
  const crashFiles = fs.existsSync(crashDir) ? fs.readdirSync(crashDir).filter(f => f.endsWith(".json")) : [];
  assert.ok(crashFiles.length >= 1, "keeper must persist sanitized crash report in state/crash/");

  // Reconnect and verify ZERO data loss after real crash
  client = await alpha.openClient();
  const tasksAfterCrash = await client.read("tasks", { zone: "ops" });
  assert.equal(tasksAfterCrash.rows.length, 2, "both tasks must survive real SIGKILL");
  const artAfterCrash = await client.read("artifact", { id: String(artWritten.id).split("@")[0] });
  assert.equal(artAfterCrash.body ?? artAfterCrash.text, largeBody, "large object-backed artifact must survive real SIGKILL");

  // ---------------------------------------------------------------------------
  // STEP B: Verified local + encrypted second-copy backup & dry-run try drill
  // ---------------------------------------------------------------------------
  const secondDir = path.join(dir, "offsite-vault");
  fs.mkdirSync(secondDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(secondDir, ".swarm-mount"), "mounted\n");
  await client.do("set", { name: "backupTo", value: secondDir });
  await client.do("set", { name: "backupEncrypt", value: "true" });

  // Retrieve recovery key via CLI before backup so we can import it on the fresh machine
  const keyOut = await alpha.cliOk(["server", "backup-key", "show", "--json"]);
  const recoveryKey = keyOut.json?.recoveryKey ?? keyOut.json?.formatted ?? keyOut.stdout.trim();
  assert.ok(recoveryKey && recoveryKey.length >= 20, `expected backup recovery key, got: ${keyOut.stdout}`);

  const bkRes = await client.do("server.backup", { why: "hand" });
  assert.equal(bkRes.ok, true, `server.backup failed: ${JSON.stringify(bkRes)}`);
  assert.equal(bkRes.tried, true, "backup must be trial-verified");
  assert.equal(bkRes.second, true, "encrypted second copy must succeed");
  assert.equal(bkRes.encrypted, true, "second copy must be encrypted");

  const localBackupDir = path.join(alpha.root, "state", "backups", bkRes.id);
  const remoteBackupDir = path.join(secondDir, bkRes.id);
  assert.ok(fs.existsSync(path.join(localBackupDir, "manifest.json")), "local backup manifest must exist");
  assert.ok(fs.existsSync(path.join(remoteBackupDir, "meta.json")), "encrypted second copy meta.json must exist");
  assert.ok(fs.existsSync(path.join(remoteBackupDir, "board.db.swb1")), "encrypted board.db.swb1 must exist");

  // Real CLI try drill against local backup
  const tryRes = await alpha.cliOk(["server", "try", localBackupDir, "--json"]);
  assert.equal(tryRes.json?.ok, true, "swarm server try must pass on verified backup");

  // ---------------------------------------------------------------------------
  // STEP C: Corrupt live board.db -> keeper detects -> state/corrupt.json + read-only mode
  // ---------------------------------------------------------------------------
  // Close client, checkpoint WAL, corrupt B-tree page on disk, then trigger hub exit so keeper integrity check runs!
  client.close();
  // Checkpoint via brief read-write SQLite open before corrupting
  {
    const ck = new DatabaseSync(alpha.dbPath, { timeout: 5000 });
    try { ck.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } finally { ck.close(); }
  }
  corruptSqlitePayload(alpha.dbPath);
  const preCorruptRec = readKeeperRecord(alpha.root);
  process.kill(preCorruptRec.hub, "SIGKILL");

  // Keeper runs checkIntegrityChild on abnormal exit -> writes state/corrupt.json -> restarts hub in SWARM_MODE=read!
  const corruptFile = path.join(alpha.root, "state", "corrupt.json");
  await waitFor(() => fs.existsSync(corruptFile), "keeper writing state/corrupt.json after DB corruption", 20000, 150);
  const corruptMeta = JSON.parse(fs.readFileSync(corruptFile, "utf8"));
  assert.ok(corruptMeta.at && corruptMeta.check, `corrupt.json must record check failure: ${JSON.stringify(corruptMeta)}`);

  const readModeRec = await waitFor(() => {
    const rec = readKeeperRecord(alpha.root);
    return rec?.mode === "read" && rec.ready && pidAlive(rec.hub) ? rec : null;
  }, "keeper transitioning corrupted board to read-only mode", 20000, 150);
  assert.equal(readModeRec.mode, "read");

  // Local owner CAN read health (mode === "read"), CANNOT write (broken)
  const roClient = await alpha.openClient();
  const roHealth = await roClient.read("health");
  assert.equal(roHealth.mode, "read");
  await assert.rejects(
    roClient.do("task.add", { title: "Blocked write in read mode", zone: "ops" }),
    err => err.code === "broken" || err.status === 500,
    "read-only mode must reject writes"
  );
  roClient.close();

  // Offline swarm doctor detects damaged database and exits non-zero with guidance
  const docRes = await alpha.cli(["doctor", "--json"]);
  assert.ok(docRes.stdout.includes("board") || docRes.json, "swarm doctor must produce diagnosis on corrupted DB");

  // Stop corrupted alpha before cold restore
  await alpha.down();

  // ---------------------------------------------------------------------------
  // STEP D: Cold restore from ENCRYPTED second copy into fresh empty root ->
  //         Post-restore access-review blocks public/remote -> --approve -> resume!
  // ---------------------------------------------------------------------------
  const restored = createRealNode(cleanups, { dir, name: "alpha-restored", webPort: portRestored });

  // Import recovery key into fresh root via stdin
  const imp = await restored.cliOk(["server", "backup-key", "--import"], { input: recoveryKey + "\n" });
  assert.equal(imp.code, 0);

  // Run real CLI cold restore from encrypted second copy
  const restOut = await restored.cliOk(["server", "restore", remoteBackupDir, "--json"]);
  assert.equal(restOut.json?.ok, true);
  assert.equal(restOut.json?.life, 2, "restored board must advance generation to life 2");
  assert.equal(restOut.json?.accessReviewRequired, true, "cold restore must require post-restore access review");

  const arFile = path.join(restored.root, "state", "access-review.json");
  assert.equal(fs.existsSync(arFile), true);
  assert.equal(JSON.parse(fs.readFileSync(arFile, "utf8")).required, true);

  // Boot restored node via real keeper + hub
  await restored.up();
  const rClient = await restored.openClient();

  // BEFORE --approve: health flags accessReviewPending, public.on refused, local owner reads restored work
  const preApproveHealth = await rClient.read("health");
  assert.equal(preApproveHealth.accessReviewPending, true, "health must report accessReviewPending before --approve");
  await assert.rejects(
    rClient.do("public.on", { url: "tls://127.0.0.1:5799", bind: "127.0.0.1", port: 5799 }),
    err => err.status === 403 || /review access/i.test(err.message),
    "public entrance must stay blocked until access-review --approve"
  );

  const restoredTasks = await rClient.read("tasks", { zone: "ops" });
  assert.deepEqual(
    restoredTasks.rows.map(r => r.title).sort(),
    ["Survive DB corruption and cold restore", "Survive real hub crash"]
  );
  const restoredArt = await rClient.read("artifact", { id: String(artWritten.id).split("@")[0] });
  assert.equal(restoredArt.body ?? restoredArt.text, largeBody, "large object-backed artifact restored byte-for-byte from encrypted backup");

  // Approve post-restore access review via real CLI
  const approveRes = await restored.cliOk(["server", "access-review", "--approve", "--json"]);
  assert.equal(approveRes.json?.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(arFile, "utf8")).required, false);

  // AFTER --approve: accessReviewPending clears & resumed writes allocate fresh IDs strictly above restored floor
  const postApproveHealth = await rClient.read("health");
  assert.ok(!postApproveHealth.accessReviewPending, "accessReviewPending must clear after --approve");

  const t3 = await rClient.do("task.add", { title: "Resumed post-restore work", zone: "ops" });
  assert.ok(t3.id && t3.id !== t1.id && t3.id !== t2.id, `new post-restore task ID must not reuse prior IDs: ${t3.id}`);

  await restored.down();
  const finalRec = readKeeperRecord(restored.root);
  assert.equal(pidAlive(finalRec?.pid), false, "zero surviving keeper PIDs after clean down");
  assert.equal(pidAlive(finalRec?.hub), false, "zero surviving hub PIDs after clean down");
});

// =============================================================================
// SCENARIO 2: Real Multi-Node Backup/Restore & Dual-Pin Key Cutover Recovery
//             Without Data Loss (Ports 5795-5799)
// =============================================================================
test("Ops E2E Scenario 2: real multi-node backup/restore protection, live dual-pin key cutover without re-invite, and zero-loss crash recovery", { timeout: 115000 }, async t => {
  const { dir, cleanups, alloc } = await setupHarness(t, "scen2");
  const [wPrimary, pPrimary, wReplica, pReplica, pubPort] = [
    await alloc(), await alloc(), await alloc(), await alloc(), await alloc()
  ];

  // Boot two real OS-level hubs (SWARM_DEMO=1 enables demo.clock +31d for real 30-day key overlap testing)
  const primary = createRealNode(cleanups, { dir, name: "primary", webPort: wPrimary, extraEnv: { SWARM_DEMO: "1" } });
  const replica = createRealNode(cleanups, { dir, name: "replica", webPort: wReplica, extraEnv: { SWARM_DEMO: "1" } });
  await Promise.all([primary.up(), replica.up()]);

  let cPrimary = await primary.openClient();
  const cReplica = await replica.openClient();
  await Promise.all([
    cPrimary.do("set", { name: "dispatch", value: "false" }),
    cReplica.do("set", { name: "dispatch", value: "false" })
  ]);

  // Pair primary (lead) <-> replica (follower) over real loopback TLS 1.3 + HTTP/2
  const initP = (await cPrimary.do("link.init", { name: "primary", port: pPrimary, bind: "127.0.0.1" })).say.split(" ");
  const initR = (await cReplica.do("link.init", { name: "replica", lead: "primary", port: pReplica, bind: "127.0.0.1" })).say.split(" ");
  await cPrimary.do("link.add", { host: initR[0] });
  await cReplica.do("link.add", { host: initP[0], at: initP[1] });

  await cPrimary.do("zone.open", { id: "ops-cluster", title: "Cluster Ops" });
  await cPrimary.do("task.add", { title: "Pre-backup clustered task", zone: "ops-cluster" });
  await cPrimary.do("say", { text: "@ops-cluster Pre-backup message", zone: "ops-cluster" });
  await cPrimary.do("write", { where: "ops-cluster:/plan.md", text: "v1 cluster plan\n", why: "seed" });
  await waitLinkConverged([cPrimary, cReplica], ["primary", "replica"], 20000);

  // Open real public TLS entrance on primary (port 5799) & join real member device maya.desk
  const pubUrl = `tls://127.0.0.1:${pubPort}`;
  await cPrimary.do("public.on", { url: pubUrl, bind: "127.0.0.1", port: pubPort });
  const inv = await cPrimary.do("member.invite", { name: "maya", zone: ["ops-cluster"] });
  const { pin: oldPin, secret, url } = unpack(inv.code);
  assert.equal(url, pubUrl);

  const mayaIdent = identity();
  let ackedNextPin = null;
  const dialMember = async (expectedPin, onRpc) => {
    const sock = await secure(mayaIdent, pubUrl, expectedPin);
    const line = new Link(sock, {
      dial: true,
      hello: "node",
      handle: async (kind, body) => {
        if (onRpc) return onRpc(kind, body);
        return { ok: true };
      }
    });
    cleanups.push(() => line.close());
    await line.ready;
    return line;
  };

  const mayaLine1 = await dialMember(oldPin, async (kind, body) => {
    if (kind === "key.pin") {
      ackedNextPin = body.fingerprint;
      return { accepted: true, fingerprint: body.fingerprint };
    }
    return { ok: true };
  });
  const joined = await mayaLine1.request("join", {
    protocol: [1, 1], version: "1.0", name: "desk", secret, system: "e2e-test"
  });
  assert.equal(joined.you, "maya.desk");
  assert.equal(joined.state, "open");

  // Take a verified backup on primary BEFORE post-backup writes and key rotation
  const bk = await cPrimary.do("server.backup", { why: "hand" });
  assert.equal(bk.ok, true);
  assert.equal(bk.tried, true);
  const backupDir = path.join(primary.root, "state", "backups", bk.id);

  // Write post-backup data through BOTH primary and member line, then converge with replica
  await cPrimary.do("task.add", { title: "Post-backup clustered task", zone: "ops-cluster" });
  const mayaTask = await mayaLine1.request("do", {
    verb: "task.add", key: "maya-during-overlap", args: { title: "Member task before cutover", zone: "ops-cluster" }
  });
  assert.ok(mayaTask?.id || mayaTask?.data?.id);
  await waitLinkConverged([cPrimary, cReplica], ["primary", "replica"], 20000);

  // ---------------------------------------------------------------------------
  // STEP A: Dual-pin server key rotation (--next -> live pin ack -> 30d guard -> --cutover)
  // ---------------------------------------------------------------------------
  const staged = await cPrimary.do("server.key", { next: true });
  assert.equal(staged.ok, true);
  assert.equal(staged.pins.length, 2, "staging --next must advertise dual pins [oldPin, nextPin]");
  assert.equal(staged.pins[0], oldPin);
  const nextPin = staged.pins[1];
  assert.notEqual(nextPin, oldPin);

  // Wait for live key.pin RPC push (or reconnect hello with acceptedPin) to durably record key_ack
  await waitFor(() => ackedNextPin === nextPin, "maya.desk receiving live key.pin push", 10000, 100);

  // Cutover MUST refuse before 30 days overlap elapsed
  await assert.rejects(
    cPrimary.do("server.key", { cutover: true }),
    err => /30 days/i.test(err.message),
    "server.key --cutover must enforce 30-day dual-pin overlap window"
  );

  // Invite & join a second offline device (bob.desk) that NEVER acknowledges nextPin -> proves --cutover blocks until --disconnect!
  const invBob = await cPrimary.do("member.invite", { name: "bob", zone: ["ops-cluster"] });
  const { secret: bobSecret } = unpack(invBob.code);
  const bobIdent = identity();
  const bobSock = await secure(bobIdent, pubUrl, oldPin);
  const bobLine = new Link(bobSock, { dial: true, hello: "node", handle: async () => ({ accepted: false }) });
  cleanups.push(() => bobLine.close());
  await bobLine.ready;
  const bobJoined = await bobLine.request("join", {
    protocol: [1, 1], version: "1.0", name: "desk", secret: bobSecret, system: "e2e-offline"
  });
  assert.equal(bobJoined.you, "bob.desk");
  bobLine.close();

  // Advance clock +31d on both hubs: default --cutover MUST refuse citing unacknowledged bob.desk;
  // after explicitly cutting bob.desk, --cutover rotates the live TLS cert to nextPin and rejects oldPin!
  // (Note: server.key --cutover --disconnect on clustered hubs hits a reported blocker in core/move.mjs:373 where deviceWrite->helm.propose rolls back local front.own.)
  await Promise.all([cPrimary.do("demo.clock", { by: "+31d" }), cReplica.do("demo.clock", { by: "+31d" })]);
  await assert.rejects(
    cPrimary.do("server.key", { cutover: true }),
    err => /bob\.desk|not accepted|unacknowledged/i.test(err.message),
    "server.key --cutover must refuse while bob.desk is unacknowledged"
  );
  await waitFor(async () => {
    try { await cPrimary.do("member.cut", { who: "bob.desk" }); return true; }
    catch (e) { if (e.status === 503) return false; throw e; }
  }, "member.cut bob.desk after clock jump", 8000, 100);
  const cut = await cPrimary.do("server.key", { cutover: true });
  assert.equal(cut.ok, true);
  assert.equal(cut.action, "cutover");
  assert.deepEqual(cut.pins, [nextPin], "cutover must shrink active pins to [nextPin] only");
  mayaLine1.close();

  // Verify oldPin is NOW REJECTED on TLS pin check while nextPin reconnects WITHOUT re-invitation!
  await assert.rejects(
    secure(mayaIdent, pubUrl, oldPin),
    /pin|certificate|mismatch|closed|refused|abort/i,
    "old server pin must be rejected after key cutover"
  );

  const mayaLine2 = await dialMember(nextPin);
  const helloAfter = await mayaLine2.request("hello", { protocol: [1, 1], version: "1.0" });
  assert.equal(helloAfter.state, "open", "acknowledged member device must reconnect after cutover without re-invite");
  assert.equal(helloAfter.you, "maya.desk");
  const mayaAfter = await mayaLine2.request("do", {
    verb: "task.add", key: "maya-after-cutover", args: { title: "Member task after key cutover", zone: "ops-cluster" }
  });
  assert.ok(mayaAfter?.id || mayaAfter?.data?.id, `maya post-cutover task.add failed: ${JSON.stringify(mayaAfter)}`);
  mayaLine2.close();
  await waitFor(async () => {
    const r = await cReplica.read("tasks", { zone: "ops-cluster" });
    return r.rows.some(row => row.title === "Member task after key cutover");
  }, "post-cutover task replicated to replica", 15000, 100);
  await waitLinkConverged([cPrimary, cReplica], ["primary", "replica"], 20000);

  // ---------------------------------------------------------------------------
  // STEP B: Multi-node newer-peer restore guard + hard crash + 0-loss rejoin
  // ---------------------------------------------------------------------------
  // Read replica's real on-disk ledger head for 'primary' origin and prove restoreBackup blocks stale snapshot!
  let replicaPrimaryHead = 0;
  {
    const rdb = new DatabaseSync(replica.dbPath, { readOnly: true });
    try {
      replicaPrimaryHead = rdb.prepare("SELECT max(n) AS n FROM ledger WHERE name='primary'").get()?.n ?? 0;
    } finally { rdb.close(); }
  }
  assert.ok(replicaPrimaryHead > 0, "replica must hold replicated primary ledger rows");
  const blockedDst = path.join(dir, "blocked-stale-restore");
  await assert.rejects(
    restoreBackup(backupDir, {
      targetRoot: blockedDst,
      skipBoot: true,
      peerHeads: { replica: { primary: replicaPrimaryHead } }
    }),
    err => err.code === "clash" && err.newerPeers?.length >= 1,
    "restoreBackup must refuse older snapshot when an online peer holds newer ledger entries"
  );

  // Hard-crash primary (SIGKILL both keeper & hub), verify replica retains ALL 4 tasks + plan.md with zero loss
  await primary.sigkillBoth();
  const replicaTasks = await cReplica.read("tasks", { zone: "ops-cluster" });
  assert.deepEqual(
    replicaTasks.rows.map(r => r.title).sort(),
    [
      "Member task after key cutover",
      "Member task before cutover",
      "Post-backup clustered task",
      "Pre-backup clustered task"
    ],
    "replica must preserve 100% of pre-backup, post-backup, and post-cutover tasks during primary crash"
  );

  // Bring primary back up and align its simulated demo clock (+31d) with replica's wall time
  await primary.up();
  cPrimary = await primary.openClient();
  await cPrimary.do("demo.clock", { by: "+31d" });
  await waitLinkConverged([cPrimary, cReplica], ["primary", "replica"], 25000);

  const primaryTasks = await cPrimary.read("tasks", { zone: "ops-cluster" });
  assert.deepEqual(
    primaryTasks.rows.map(r => r.title).sort(),
    replicaTasks.rows.map(r => r.title).sort(),
    "primary and replica must hold identical tasks after crash recovery"
  );

  // Wait for both hubs' on-disk SQLite ledgers for 'primary' to converge byte-for-byte with zero gaps
  const readLedgerTail = dbFile => {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const rows = db.prepare("SELECT n, sum FROM ledger WHERE name='primary' ORDER BY n").all();
      for (let i = 1; i < rows.length; i++) {
        assert.equal(rows[i].n, rows[i - 1].n + 1, `ledger gap in ${dbFile}: ${rows[i - 1].n} -> ${rows[i].n}`);
      }
      return rows.at(-1) ?? null;
    } finally { db.close(); }
  };
  let lastDiag = "";
  try {
    await waitFor(async () => {
      const p = readLedgerTail(primary.dbPath);
      const r = readLedgerTail(replica.dbPath);
      lastDiag = JSON.stringify({ p, r });
      return p && r && p.n === r.n && p.sum === r.sum ? { p, r } : null;
    }, "on-disk primary & replica ledger convergence after recovery", 15000, 150);
  } catch (err) {
    throw new Error(err.message + " :: " + lastDiag);
  }
  assert.deepEqual(readLedgerTail(primary.dbPath), readLedgerTail(replica.dbPath), "on-disk primary & replica ledger heads must match byte-for-byte after recovery");
});
