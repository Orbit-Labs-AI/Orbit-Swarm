import { testHomeBase } from "../home.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { testOwnerEnv } from "../cleanup.mjs";
import { CODE } from "../../core/paths.mjs";
import { connect } from "../../surface/client.mjs";

const SWARM_BIN = path.join(CODE, "bin", "swarm");
// Allocate from upper end of 5460-5469 first so concurrent fast suite (5460-5464) avoids races
const PORT_POOL = [5469, 5468, 5467, 5466, 5465, 5464, 5463, 5462, 5461, 5460];
const FORBIDDEN_PORTS = new Set([4724, 4801, 4802, 4730, 4731, 4732, 4733, 4734, 4735, 4736, 4737, 4738, 4739, 4740, 4741]);
const reservedPorts = new Set();

const sleep = ms => new Promise(r => setTimeout(r, ms));
const tryJson = text => { try { return JSON.parse(text); } catch { return null; } };

function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function waitPidDead(pid, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!pidAlive(pid)) return true;
    await sleep(40);
  }
  return !pidAlive(pid);
}

async function waitFor(fn, label = "condition", ms = 20000, step = 100) {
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
    if (reservedPorts.has(candidate)) continue;
    reservedPorts.add(candidate);
    const free = await new Promise(resolve => {
      const s = net.createServer();
      s.once("error", () => resolve(false));
      s.listen(candidate, "127.0.0.1", () => s.close(() => resolve(true)));
    });
    if (free) {
      ports.push(candidate);
      return candidate;
    }
    reservedPorts.delete(candidate);
  }
  for (let tries = 0; tries < 20; tries++) {
    const port = await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", () => {
        const { port: p } = probe.address();
        probe.close(() => resolve(p));
      });
    });
    if (!FORBIDDEN_PORTS.has(port) && !reservedPorts.has(port)) {
      reservedPorts.add(port);
      ports.push(port);
      return port;
    }
  }
  throw new Error("No free port available");
}

function cleanEnv(root, webPort, extra = {}) {
  const env = { ...process.env };
  for (const key of [
    "PI_CODING_AGENT", "PI_SESSION_ID", "PI_SESSION_FILE", "SWARM_SESSION", "SWARM_KEY",
    "ORBIT_SESSION", "ORBIT_ZONE", "SWARM_ZONE", "SWARM_DOOR", "SWARM_SHIFT",
    "REX_AGENT_DEPTH", "REX_BLOCK", "ORBIT_SWARM_ROOT"
  ]) delete env[key];
  return {
    ...env,
    ...testOwnerEnv(),
    HOME: root,
    SWARM_HOME: root,
    SWARM_ROOT: root,
    SWARM_PORT: String(webPort),
    MCP_POOL_HOME: path.join(root, "pool"),
    NO_COLOR: "1",
    TERM: "xterm",
    DO_NOT_TRACK: "1",
    ...extra
  };
}

function runCli(env, args, { input, timeout = 25000 } = {}) {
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

/**
 * Spawns and manages a real OS-level Swarm node (keeper + hub via bin/swarm up).
 * Cleans up every exact keeper/hub PID on teardown.
 */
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
    await waitFor(() => fs.existsSync(door), `${name} door ready`, 10000, 50);
  }

  async function down() {
    for (const c of trackedClients) { try { c.close(); } catch {} }
    trackedClients.clear();
    const rec = readKeeperRecord(root);
    await cli(["down", "--agents"], { timeout: 10000 });
    for (const pid of [rec?.hub, rec?.pid]) {
      if (pidAlive(pid)) {
        try { process.kill(pid, "SIGKILL"); } catch {}
        await waitPidDead(pid, 2000);
      }
    }
  }

  async function sigkillHard() {
    for (const c of trackedClients) { try { c.close(); } catch {} }
    trackedClients.clear();
    const rec = readKeeperRecord(root);
    assert.ok(rec?.pid && rec?.hub, `${name} must have active keeper+hub PIDs before SIGKILL: ${JSON.stringify(rec)}`);
    // Kill keeper first so it cannot respawn hub, then SIGKILL hub immediately!
    try { process.kill(rec.pid, "SIGKILL"); } catch {}
    try { process.kill(rec.hub, "SIGKILL"); } catch {}
    const [kDead, hDead] = await Promise.all([waitPidDead(rec.pid, 4000), waitPidDead(rec.hub, 4000)]);
    assert.equal(kDead && hDead, true, `${name} keeper(${rec.pid}) and hub(${rec.hub}) must both exit on SIGKILL`);
    return rec;
  }

  async function openClient() {
    const c = await connect({ door, timeout: 8000 });
    trackedClients.add(c);
    return c;
  }

  cleanupList.push(() => down());
  return { name, root, env, door, dbPath, webPort, origin, cli, cliOk, up, down, sigkillHard, openClient };
}

/** Controllable loopback TCP proxy for genuine network partition / heal fault injection. */
async function createTcpSwitch(cleanupList, { listenPort, targetPort }) {
  let open = true;
  const sockets = new Set();
  const server = net.createServer(client => {
    if (!open) { client.destroy(); return; }
    const upstream = net.createConnection({ host: "127.0.0.1", port: targetPort });
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    sockets.add(client);
    sockets.add(upstream);
    const tearDown = () => {
      sockets.delete(client);
      sockets.delete(upstream);
      client.destroy();
      upstream.destroy();
    };
    client.on("error", tearDown).on("close", tearDown);
    upstream.on("error", tearDown).on("close", tearDown);
    client.pipe(upstream).pipe(client);
  });
  server.listen(listenPort, "127.0.0.1");
  await once(server, "listening");
  cleanupList.push(async () => {
    open = false;
    for (const s of [...sockets]) s.destroy();
    await new Promise(r => server.close(r));
  });
  return {
    port: listenPort,
    cut() {
      open = false;
      for (const s of [...sockets]) s.destroy();
      sockets.clear();
    },
    heal() {
      open = true;
    }
  };
}

/**
 * Real TLS-terminating loopback WebSocket upgrade front (wss://127.0.0.1:<listenPort>/line -> 127.0.0.1:<targetPort>)
 * with controllable cut() / heal() switch and generated loopback CA cert for NODE_EXTRA_CA_CERTS.
 */
async function createWssSwitch(cleanupList, { dir, listenPort, targetPort }) {
  const keyFile = path.join(dir, "wss-front.key");
  const certFile = path.join(dir, "wss-front.crt");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
    "-nodes", "-days", "2", "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1",
    "-keyout", keyFile, "-out", certFile
  ], { stdio: "ignore" });
  const key = fs.readFileSync(keyFile);
  const cert = fs.readFileSync(certFile);

  let open = true;
  const sockets = new Set();
  const server = https.createServer({ key, cert }, (_req, res) => {
    res.writeHead(404).end("nothing here");
  });
  server.on("upgrade", (req, socket, head) => {
    if (!open || req.url !== "/line") {
      socket.destroy();
      return;
    }
    const upstream = net.createConnection({ host: "127.0.0.1", port: targetPort });
    sockets.add(socket);
    sockets.add(upstream);
    const tearDown = () => {
      sockets.delete(socket);
      sockets.delete(upstream);
      socket.destroy();
      upstream.destroy();
    };
    socket.on("error", tearDown).on("close", tearDown);
    upstream.on("error", tearDown).on("close", tearDown);
    const hdrs = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) hdrs.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    upstream.write(`GET ${req.url} HTTP/1.1\r\n${hdrs.join("\r\n")}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  server.listen(listenPort, "127.0.0.1");
  await once(server, "listening");
  cleanupList.push(async () => {
    open = false;
    for (const s of [...sockets]) s.destroy();
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  });
  return {
    url: `wss://127.0.0.1:${listenPort}/line`,
    caFile: certFile,
    cut() {
      open = false;
      for (const s of [...sockets]) s.destroy();
      sockets.clear();
    },
    heal() {
      open = true;
    }
  };
}

async function setupHarness(t, tag) {
  const dir = fs.mkdtempSync(path.join(testHomeBase, `dist-e2e-${tag}-`));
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
  assert.ok(res?.url, `expected /enter#<code> URL from open, got ${JSON.stringify(res)}`);
  const parsed = new URL(res.url);
  const code = parsed.hash.replace(/^#/, "").split("#")[0];
  assert.ok(code, `missing login code in ${res.url}`);
  const enter = await fetch(origin + "/enter", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ code }),
    signal: AbortSignal.timeout(10000)
  });
  assert.equal(enter.status, 200, `POST /enter failed (${enter.status}): ${await enter.text().catch(() => "")}`);
  const cookie = enter.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "POST /enter must return a session cookie");
  return cookie;
}

async function canonicalBoardSnapshot(client, zones) {
  const perZone = await Promise.all(zones.map(async zone => {
    const [tasks, msgs, arts] = await Promise.all([
      client.read("tasks", { zone }),
      client.read("messages", { zone }),
      client.read("artifacts", { zone })
    ]);
    return [zone, {
      tasks: (tasks.rows ?? []).map(r => [r.id, r.title, r.state, r.owner ?? null]).sort(),
      msgs: (msgs.rows ?? []).map(r => [r.id, r.text, r.state]).sort((a, b) => a[0] - b[0]),
      arts: (arts.rows ?? []).map(r => [r.id, r.place ?? r.path, r.version, r.beside ?? 0]).sort()
    }];
  }));
  const zlist = (await client.do("zone.list"))
    .filter(z => zones.includes(z.id))
    .map(z => [z.id, z.home, z.state])
    .sort();
  return { zones: zlist, boards: Object.fromEntries(perZone) };
}

async function assertLinkDigestEqual(client, selfId, expectedPeers) {
  const chk = await client.do("link.check", {});
  const peers = (chk.rows ?? []).filter(r => r.id !== selfId);
  assert.deepEqual(peers.map(r => r.id).sort(), [...expectedPeers].sort(), `link.check peers on ${selfId}`);
  for (const row of peers) {
    assert.equal(row.compared?.equal, true, `link.check 256-bucket digest mismatch ${selfId} vs ${row.id}: ${JSON.stringify(row.compared)}`);
  }
}

function assertOnDiskLedgersIdentical(nodes, ledgerNames) {
  let baseline = null;
  for (const node of nodes) {
    const db = new DatabaseSync(node.dbPath, { readOnly: true });
    try {
      const summary = {};
      for (const name of ledgerNames) {
        const rows = db.prepare("SELECT n, sum FROM ledger WHERE name=? ORDER BY n").all(name);
        const seqs = rows.map(r => r.n);
        assert.equal(new Set(seqs).size, seqs.length, `duplicate seq in ${name} on ${node.name}`);
        for (let i = 1; i < seqs.length; i++) {
          assert.equal(seqs[i], seqs[i - 1] + 1, `sequence gap in ${name} on ${node.name}: ${seqs[i - 1]} -> ${seqs[i]}`);
        }
        const tail = rows.at(-1);
        summary[name] = tail ? { n: tail.n, sum: tail.sum } : null;
      }
      if (!baseline) baseline = summary;
      else assert.deepEqual(summary, baseline, `on-disk ledger head/hash mismatch on ${node.name}`);
    } finally {
      db.close();
    }
  }
}

async function waitLinkConverged(clients, expectedIds, ms = 20000) {
  await waitFor(async () => {
    for (const c of clients) {
      const m = await c.read("machines");
      const online = new Set(m.rows.filter(r => r.online).map(r => r.id));
      if (!expectedIds.every(id => online.has(id))) return false;
      try {
        const chk = await c.do("link.check", {});
        if (!chk.rows.filter(r => expectedIds.includes(r.id) && r.compared).every(r => r.compared.equal)) return false;
      } catch {
        return false;
      }
    }
    return true;
  }, `link convergence (${expectedIds.join(",")})`, ms, 200);
}

// =============================================================================
// SCENARIO A: Mid-Flight Leader Crash & Failover
// =============================================================================
test("Scenario A: Mid-flight SIGKILL of active leader triggers automatic failover, seamless surviving writes, and 0-loss rejoin", { timeout: 95000 }, async t => {
  const { dir, cleanups, alloc } = await setupHarness(t, "scen-a");
  const [wMain, wSpare, wThird, pMain, pSpare, pThird] = [
    await alloc(), await alloc(), await alloc(), await alloc(), await alloc(), await alloc()
  ];

  const main = createRealNode(cleanups, { dir, name: "main", webPort: wMain });
  const spare = createRealNode(cleanups, { dir, name: "spare", webPort: wSpare });
  const third = createRealNode(cleanups, { dir, name: "third", webPort: wThird });

  await Promise.all([main.up(), spare.up(), third.up()]);
  const [cMain, cSpare, cThird] = await Promise.all([main.openClient(), spare.openClient(), third.openClient()]);
  for (const c of [cMain, cSpare, cThird]) await c.do("set", { name: "dispatch", value: "false" });

  // Pair 3 voting hubs in full mesh over real loopback TLS 1.3 + HTTP/2
  const initM = (await cMain.do("link.init", { name: "main", port: pMain, bind: "127.0.0.1" })).say.split(" ");
  const initS = (await cSpare.do("link.init", { name: "spare", lead: "main", port: pSpare, bind: "127.0.0.1" })).say.split(" ");
  const initT = (await cThird.do("link.init", { name: "third", lead: "main", port: pThird, bind: "127.0.0.1" })).say.split(" ");

  await cMain.do("link.add", { host: initS[0] });
  await cMain.do("link.add", { host: initT[0] });
  await cSpare.do("link.add", { host: initM[0], at: initM[1] });
  await cSpare.do("link.add", { host: initT[0] });
  await cThird.do("link.add", { host: initM[0], at: initM[1] });
  await cThird.do("link.add", { host: initS[0], at: initS[1] });

  // Wait for peers to catch up, promote spare & third to voters, enable elected mode
  for (const voter of ["spare", "third"]) {
    await waitFor(async () => {
      try { await cMain.do("lead.vote", { hub: voter }); return true; }
      catch (e) { if (e.status === 409) return false; throw e; }
    }, `lead.vote ${voter}`, 12000, 100);
  }
  await cMain.do("lead.mode", { how: "elected" });

  // Open zones: core (owned by main) and docs (owned by spare so surviving cluster keeps writing docs during crash)
  await cMain.do("zone.open", { id: "core", title: "Core" });
  await cMain.do("zone.open", { id: "docs", title: "Docs" });
  await waitFor(async () => (await cSpare.do("zone.list")).some(z => z.id === "docs"), "docs visible on spare");
  await cMain.do("zone.move", { zone: "docs", home: "spare" });
  await waitFor(async () => (await cSpare.do("zone.list")).find(z => z.id === "docs")?.home === "spare", "docs moved to spare");

  // Seed initial artifact and task
  await cSpare.do("write", { where: "docs:/runbook.md", text: "v1 base\nline2\n", why: "seed" });
  const seedTask = await cSpare.do("task.add", { title: "Survive leader crash", zone: "docs" });
  await cMain.do("set", { name: "dayBudget", value: "$7" });
  await waitLinkConverged([cMain, cSpare, cThird], ["main", "spare", "third"], 15000);

  const initialLead = await cMain.do("lead.show");
  assert.equal(initialLead.lead, "main");
  assert.deepEqual([...initialLead.voters].sort(), ["main", "spare", "third"]);

  // Launch concurrent burst of messages + task transitions + file versions right before SIGKILL
  const idOf = r => r?.id ?? r?.data?.id;
  const committedMsgs = [];
  const committedTasks = [];
  const recordMsg = (r, text, zone) => {
    const id = idOf(r);
    assert.ok(id || r?.queued, `expected message id or queued receipt for ${text}: ${JSON.stringify(r)}`);
    committedMsgs.push({ id, text, zone });
  };
  const recordTask = (r, title, zone) => {
    const id = idOf(r);
    assert.ok(id || r?.queued, `expected task id or queued receipt for ${title}: ${JSON.stringify(r)}`);
    committedTasks.push({ id, title, zone });
  };
  const burstPromises = [
    cMain.do("say", { text: "@core burst-main-1", zone: "core" }, { once: "burst-m1" }).then(r => recordMsg(r, "@core burst-main-1", "core")),
    cSpare.do("say", { text: "@docs burst-spare-1", zone: "docs" }, { once: "burst-s1" }).then(r => recordMsg(r, "@docs burst-spare-1", "docs")),
    cThird.do("say", { text: "@docs burst-third-1", zone: "docs" }, { once: "burst-t1" }).then(r => recordMsg(r, "@docs burst-third-1", "docs")),
    cSpare.do("task.add", { title: "Burst task docs", zone: "docs" }, { once: "burst-td1" }).then(r => recordTask(r, "Burst task docs", "docs")),
    cSpare.do("task.hold", { id: seedTask.id, why: "mid-burst transition" }),
    cSpare.do("write", { where: "docs:/runbook.md", base: [1], text: "v2 mid-burst\nline2\n", why: "v2" }),
    cMain.do("task.add", { title: "Burst task core", zone: "core" }, { once: "burst-tc1" }).then(r => recordTask(r, "Burst task core", "core"))
  ];
  const preKillSettled = await Promise.allSettled(burstPromises);
  assert.ok(preKillSettled.filter(r => r.status === "fulfilled").length >= 5, "burst writes should succeed before kill");

  // Fire second wave of concurrent writes and SIGKILL active leader mid-flight!
  const midFlight = Promise.allSettled([
    cMain.do("say", { text: "@core midflight-main", zone: "core" }, { once: "mid-m", retryFor: 0 }),
    cSpare.do("say", { text: "@docs midflight-spare", zone: "docs" }, { once: "mid-s" }),
    cThird.do("task.add", { title: "Midflight third task", zone: "docs" }, { once: "mid-t" })
  ]);
  await sleep(30);
  await main.sigkillHard();
  const midResults = await midFlight;
  // Record any write that succeeded or queued before SIGKILL killed main
  if (midResults[0].status === "fulfilled") recordMsg(midResults[0].value, "@core midflight-main", "core");
  if (midResults[1].status === "fulfilled") recordMsg(midResults[1].value, "@docs midflight-spare", "docs");
  if (midResults[2].status === "fulfilled") recordTask(midResults[2].value, "Midflight third task", "docs");

  // Surviving majority (spare + third) MUST elect a new leader automatically (~9-12s election timeout)
  const elected = await waitFor(async () => {
    const [ls, lt] = await Promise.all([cSpare.do("lead.show"), cThird.do("lead.show")]);
    if (["spare", "third"].includes(ls.lead) && ls.lead === lt.lead && ls.term > initialLead.term) return ls;
    return null;
  }, "new leader elected by spare+third after main SIGKILL", 25000, 250);
  t.diagnostic(`Failover elected ${elected.lead} at term ${elected.term}`);

  // Surviving clients continue reading & writing BOTH quorum ops AND zone ops while main is dead!
  const leaderClient = elected.lead === "spare" ? cSpare : cThird;
  await leaderClient.do("set", { name: "dayBudget", value: "$12" });
  await leaderClient.do("zone.open", { id: "afterfail", title: "After Failover", home: elected.lead });
  const postTask = await cThird.do("task.add", { title: "Post-failover task", zone: "afterfail" });
  recordTask(postTask, "Post-failover task", "afterfail");
  const postMsg = await cSpare.do("say", { text: "@docs surviving-after-crash", zone: "docs" });
  recordMsg(postMsg, "@docs surviving-after-crash", "docs");
  await cSpare.do("task.free", { id: seedTask.id });
  await cSpare.do("write", { where: "docs:/runbook.md", base: [2], text: "v3 post-failover\nline2\n", why: "v3" });

  // Old leader restarts via real bin/swarm up, rejoins, adopts new leader, and converges!
  await main.up();
  const cMainBack = await main.openClient();

  await waitFor(async () => {
    const lm = await cMainBack.do("lead.show");
    return lm.lead === elected.lead && lm.term >= elected.term && lm.pending === false;
  }, "rejoined main adopts new leader", 20000, 200);

  await waitLinkConverged([cMainBack, cSpare, cThird], ["main", "spare", "third"], 20000);

  // Verify ZERO lost committed writes & identical state across all 3 hubs!
  for (const [label, client] of [["main", cMainBack], ["spare", cSpare], ["third", cThird]]) {
    const settings = await client.read("settings", { words: "dayBudget" });
    assert.equal(settings.rows.find(r => r.name === "dayBudget")?.value, "$12", `dayBudget converged on ${label}`);
    const runbook = await client.read("artifact", { what: ["docs:/runbook.md"] });
    assert.equal(runbook.version, 3, `runbook v3 on ${label}`);
    assert.equal(runbook.text, "v3 post-failover\nline2\n");
    const seedRow = await client.read("task", { id: seedTask.id });
    assert.equal(seedRow.state, "ready", `seedTask transitioned hold->free converged on ${label}`);
    for (const { id, title, zone } of committedTasks) {
      if (id) {
        const found = await client.read("task", { id });
        assert.equal(found.id, id, `committed task ${id} present on ${label}`);
        assert.equal(found.title, title, `committed task ${id} title matches on ${label}`);
      } else {
        const list = (await client.read("tasks", { zone })).rows ?? [];
        assert.ok(list.some(r => r.title === title), `queued task "${title}" converged on ${label}`);
      }
    }
    for (const { id, text, zone } of committedMsgs) {
      if (id) {
        const m = await client.read("message", { n: id });
        assert.equal(m.text, text, `committed message #${id} present on ${label}`);
      } else {
        const list = (await client.read("messages", { zone })).rows ?? [];
        assert.ok(list.some(r => r.text === text), `queued message "${text}" converged on ${label}`);
      }
    }
  }
  assert.ok(committedMsgs.length >= 4, `expected >=4 committed messages across burst+failover, got ${committedMsgs.length}`);
  assert.ok(committedTasks.length >= 3, `expected >=3 committed tasks across burst+failover, got ${committedTasks.length}`);
  const [snapMain, snapSpare, snapThird] = await Promise.all([
    canonicalBoardSnapshot(cMainBack, ["core", "docs", "afterfail"]),
    canonicalBoardSnapshot(cSpare, ["core", "docs", "afterfail"]),
    canonicalBoardSnapshot(cThird, ["core", "docs", "afterfail"])
  ]);
  assert.deepEqual(snapSpare, snapMain, "spare unified board must be byte-identical to rejoined main after failover");
  assert.deepEqual(snapThird, snapMain, "third unified board must be byte-identical to rejoined main after failover");
  await assertLinkDigestEqual(cMainBack, "main", ["spare", "third"]);
  assertOnDiskLedgersIdentical([main, spare, third], ["*1", "main", "spare", "third"]);
});

// =============================================================================
// SCENARIO B: Asymmetric Partition & Split-Brain Fencing
// =============================================================================
test("Scenario B: Asymmetric network partition fences minority from quorum/admissions, heals cleanly with zero corruption", { timeout: 95000 }, async t => {
  const { dir, cleanups, alloc } = await setupHarness(t, "scen-b");
  const [wMain, wSpare, wThird, pMain, pSpare, pThird, pProxy, pPubMain, pPubSpare] = [
    await alloc(), await alloc(), await alloc(),
    await alloc(), await alloc(), await alloc(),
    await alloc(), await alloc(), await alloc()
  ];

  const main = createRealNode(cleanups, { dir, name: "main", webPort: wMain });
  const spare = createRealNode(cleanups, { dir, name: "spare", webPort: wSpare });
  const third = createRealNode(cleanups, { dir, name: "third", webPort: wThird });

  await Promise.all([main.up(), spare.up(), third.up()]);
  const [cMain, cSpare, cThird] = await Promise.all([main.openClient(), spare.openClient(), third.openClient()]);
  for (const c of [cMain, cSpare, cThird]) await c.do("set", { name: "dispatch", value: "false" });

  // Proxy sits on all links into main (pProxy -> pMain); spare <-> third talk directly!
  const partitionSwitch = await createTcpSwitch(cleanups, { listenPort: pProxy, targetPort: pMain });

  const initM = (await cMain.do("link.init", { name: "main", port: pMain, bind: "127.0.0.1" })).say.split(" ");
  const initS = (await cSpare.do("link.init", { name: "spare", lead: "main", port: pSpare, bind: "127.0.0.1" })).say.split(" ");
  const initT = (await cThird.do("link.init", { name: "third", lead: "main", port: pThird, bind: "127.0.0.1" })).say.split(" ");

  // main only listens for spare & third; spare & third dial main via partitionSwitch!
  await cMain.do("link.add", { host: initS[0] });
  await cMain.do("link.add", { host: initT[0] });
  await cSpare.do("link.add", { host: initM[0], at: `127.0.0.1:${pProxy}` });
  await cSpare.do("link.add", { host: initT[0] });
  await cThird.do("link.add", { host: initM[0], at: `127.0.0.1:${pProxy}` });
  await cThird.do("link.add", { host: initS[0], at: initS[1] });

  for (const voter of ["spare", "third"]) {
    await waitFor(async () => {
      try { await cMain.do("lead.vote", { hub: voter }); return true; }
      catch (e) { if (e.status === 409) return false; throw e; }
    }, `lead.vote ${voter}`, 12000, 100);
  }
  await cMain.do("lead.mode", { how: "elected" });

  // Open public entrances on both main and spare so member.invite can be tested on BOTH sides of partition
  await cMain.do("public.on", { url: `tls://127.0.0.1:${pPubMain}`, bind: "127.0.0.1", port: pPubMain });
  await cSpare.do("public.on", { url: `tls://127.0.0.1:${pPubSpare}`, bind: "127.0.0.1", port: pPubSpare });

  await cMain.do("zone.open", { id: "core", title: "Core" });
  await cMain.do("zone.open", { id: "docs", title: "Docs" });
  await waitFor(async () => (await cSpare.do("zone.list")).some(z => z.id === "docs"), "docs visible on spare");
  await cMain.do("zone.move", { zone: "docs", home: "spare" });
  await waitLinkConverged([cMain, cSpare, cThird], ["main", "spare", "third"], 15000);

  // CUT THE NETWORK LINK: isolate minority {main} from majority {spare, third}!
  partitionSwitch.cut();

  // Wait until minority main observes 1/3 voters online AND majority {spare, third} elects a new leader
  await waitFor(async () => {
    const m = await cMain.read("machines");
    return m.rows.filter(r => r.votes && r.online).length === 1;
  }, "main sees minority (1/3 voters)", 12000, 150);

  const majLead = await waitFor(async () => {
    const [ls, lt] = await Promise.all([cSpare.do("lead.show"), cThird.do("lead.show")]);
    return ["spare", "third"].includes(ls.lead) && ls.lead === lt.lead ? ls : null;
  }, "majority elects new leader", 25000, 250);

  // FENCING ON MINORITY (main): cannot admit members or commit majority-quorum ops!
  await assert.rejects(
    cMain.do("member.invite", { name: "blocked", zone: ["core"], right: "work" }, { key: "min-inv", retryFor: 0 }),
    err => err.status === 503 || /majority|voting|lead|away/i.test(err.message),
    "minority must refuse member admission"
  );
  await assert.rejects(
    cMain.do("set", { name: "dayBudget", value: "$99" }, { key: "min-set", retryFor: 0 }),
    err => err.status === 503 || /majority|voting|lead|away/i.test(err.message),
    "minority must refuse global quorum setting change"
  );
  await assert.rejects(
    cMain.do("zone.open", { id: "splitzone", title: "Split Zone" }, { key: "min-zone", retryFor: 0 }),
    err => err.status === 503 || /majority|voting|lead|away/i.test(err.message),
    "minority must refuse quorum zone.open"
  );
  // Minority cannot write to spare-owned docs either
  await assert.rejects(
    cMain.do("task.add", { title: "Cross-partition forbidden", zone: "docs" }, { retryFor: 0 }),
    err => err.status === 503 || /away|offline|line/i.test(err.message)
  );

  // Local owned-zone writes STILL succeed on minority main (design book single-writer availability!)
  const minTask = await cMain.do("task.add", { title: "Minority local core work", zone: "core" });
  const minMsg = await cMain.do("say", { text: "@core minority-note", zone: "core" });
  const minArt = await cMain.do("write", { where: "core:/minority.md", text: "written on minority home\n", why: "local write" });
  assert.ok(minTask.id && minMsg.id && minArt.id);

  // MAJORITY ({spare, third}): commits quorum ops AND docs-owned writes while refusing core writes!
  const majClient = majLead.lead === "spare" ? cSpare : cThird;
  await majClient.do("set", { name: "dayBudget", value: "$15" });
  const majInvite = await majClient.do("member.invite", { name: "eve", zone: ["docs"], right: "work" });
  assert.ok(majInvite.code, "majority must issue member invitation");
  await majClient.do("zone.open", { id: "quorum", title: "Quorum Zone", home: majLead.lead });
  const majTask = await cSpare.do("task.add", { title: "Majority docs work", zone: "docs" });
  const majMsg = await cThird.do("say", { text: "@docs majority-note", zone: "docs" });
  const majArt = await cSpare.do("write", { where: "docs:/majority.md", text: "written on majority home\n", why: "maj write" });
  assert.ok(majTask.id && majMsg.id && majArt.id);
  await assert.rejects(
    cSpare.do("task.add", { title: "Cannot write core on majority", zone: "core" }, { retryFor: 0 }),
    err => err.status === 503 || /away|offline|line/i.test(err.message)
  );

  // HEAL THE PARTITION -> deterministic reconciliation across all 3 hubs with zero corruption!
  partitionSwitch.heal();

  await waitFor(async () => {
    const lm = await cMain.do("lead.show");
    return lm.lead === majLead.lead && lm.term >= majLead.term && lm.pending === false;
  }, "main reconciles with majority leader after heal", 20000, 200);

  await waitLinkConverged([cMain, cSpare, cThird], ["main", "spare", "third"], 20000);

  for (const [label, c] of [["main", cMain], ["spare", cSpare], ["third", cThird]]) {
    const settings = await c.read("settings", { words: "dayBudget" });
    assert.equal(settings.rows.find(r => r.name === "dayBudget")?.value, "$15", `dayBudget=$15 on ${label}`);
    const zones = (await c.do("zone.list")).map(z => z.id);
    assert.equal(zones.includes("quorum"), true, `quorum zone on ${label}`);
    assert.equal(zones.includes("splitzone"), false, `refused splitzone absent on ${label}`);
    assert.equal((await c.read("task", { id: minTask.id })).title, "Minority local core work");
    assert.equal((await c.read("task", { id: majTask.id })).title, "Majority docs work");
    assert.equal((await c.read("artifact", { what: ["core:/minority.md"] })).text, "written on minority home\n");
    assert.equal((await c.read("artifact", { what: ["docs:/majority.md"] })).text, "written on majority home\n");
    assert.equal((await c.read("message", { n: minMsg.id })).text, "@core minority-note");
    assert.equal((await c.read("message", { n: majMsg.id })).text, "@docs majority-note");
    const invites = (await c.read("invites")).rows ?? [];
    assert.ok(invites.some(inv => inv.person === "eve"), `majority-committed eve invitation converged on ${label}`);
    assert.equal((await c.read("troubles")).rows.length, 0, `0 troubles on ${label}`);
  }
  const [snapMain, snapSpare, snapThird] = await Promise.all([
    canonicalBoardSnapshot(cMain, ["core", "docs", "quorum"]),
    canonicalBoardSnapshot(cSpare, ["core", "docs", "quorum"]),
    canonicalBoardSnapshot(cThird, ["core", "docs", "quorum"])
  ]);
  assert.deepEqual(snapSpare, snapMain, "spare unified board matches healed main after partition reconciliation");
  assert.deepEqual(snapThird, snapMain, "third unified board matches healed main after partition reconciliation");
  await assertLinkDigestEqual(cMain, "main", ["spare", "third"]);
  assertOnDiskLedgersIdentical([main, spare, third], ["*1", "main", "spare", "third"]);
});

// =============================================================================
// SCENARIO C: Offline Member Client Queue & Cut/Rejoin over REAL Loopback WSS
// =============================================================================
test("Scenario C: Offline member client (real WSS) queues --once writes + shelf reads, replays once, member cut kills SSE & purges cleanly for rejoin", { timeout: 90000 }, async t => {
  const { dir, cleanups, alloc } = await setupHarness(t, "scen-c");
  const [wStudio, pEntrance, pWssFront, wLaptop] = [
    await alloc(), await alloc(), await alloc(), await alloc()
  ];

  // Real loopback TLS-terminating WebSocket front: wss://127.0.0.1:<pWssFront>/line -> 127.0.0.1:<pEntrance>
  const wssProxy = await createWssSwitch(cleanups, { dir, listenPort: pWssFront, targetPort: pEntrance });
  const caEnv = { NODE_EXTRA_CA_CERTS: wssProxy.caFile };

  const studio = createRealNode(cleanups, { dir, name: "studio", webPort: wStudio, extraEnv: caEnv });
  const laptop = createRealNode(cleanups, { dir, name: "laptop", webPort: wLaptop, extraEnv: caEnv });

  await studio.up();
  const cStudio = await studio.openClient();
  await cStudio.do("set", { name: "dispatch", value: "false" });
  await cStudio.do("zone.open", { id: "core", title: "Core" });
  await cStudio.do("zone.open", { id: "vault", title: "Vault", isolated: true });
  await cStudio.do("public.on", { url: wssProxy.url, bind: "127.0.0.1", port: pEntrance });

  // Enroll real member laptop via CLI over real loopback WSS!
  const inv1 = await cStudio.do("member.invite", { name: "alice", zone: ["core"], right: "work" });
  assert.ok(inv1.code.startsWith("swarm1-"));
  await laptop.cliOk(["join", inv1.code, "--name", "laptop", "--store", "file"]);
  await laptop.up();
  const cLaptop = await laptop.openClient();

  await waitFor(async () => (await cLaptop.do("zone.list")).some(z => z.id === "core"), "laptop connected over WSS", 12000, 100);

  // Dynamic live member.grant -> member.deny access revocation over real WSS (I11)
  await cStudio.do("zone.open", { id: "ops", title: "Ops" });
  const opsTask = await cStudio.do("task.add", { title: "Dynamic grant ops task", zone: "ops" });
  await assert.rejects(cLaptop.read("task", { id: opsTask.id }), err => err.status === 404);
  await cStudio.do("member.grant", { person: "alice", right: "see", zone: ["ops"] });
  assert.equal((await cLaptop.read("task", { id: opsTask.id })).title, "Dynamic grant ops task");
  assert.equal((await cLaptop.do("zone.list")).some(z => z.id === "ops"), true);
  await cStudio.do("member.deny", { person: "alice", zone: ["ops"] });
  await assert.rejects(cLaptop.read("task", { id: opsTask.id }), err => err.status === 404);
  assert.equal((await cLaptop.do("zone.list")).some(z => z.id === "ops"), false, "revoked zone must vanish immediately from member view");

  // Seed board items and read them on laptop online so they enter laptop's offline shelf
  const task1 = await cStudio.do("task.add", { title: "Offline readable task", zone: "core" });
  await cStudio.do("write", { where: "core:/handbook.md", text: "# Handbook\nOffline safe copy\n", why: "v1" });
  const vaultTask = await cStudio.do("task.add", { title: "Isolated secret task", zone: "vault" });

  const onlineTask = await cLaptop.read("task", { id: task1.id });
  assert.equal(onlineTask.title, "Offline readable task");
  const onlineDoc = await cLaptop.read("artifact", { what: ["core:/handbook.md"] });
  assert.equal(onlineDoc.text, "# Handbook\nOffline safe copy\n");

  // DISCONNECT MEMBER CLIENT by cutting the WSS proxy!
  wssProxy.cut();
  await waitFor(async () => {
    try { await cLaptop.do("zone.list", {}, { retryFor: 0 }); return false; }
    catch (err) { return err.status === 503 || /offline|away/i.test(err.message); }
  }, "laptop detects WSS disconnect", 10000, 100);

  // Create a new core task on studio AFTER disconnect so it is guaranteed uncached on laptop
  const postCutTask = await cStudio.do("task.add", { title: "Post-cut uncached core task", zone: "core" });

  // 1) Offline read-only shelf views work with offline=true and asOf timestamp!
  const offTask = await cLaptop.read("task", { id: task1.id });
  assert.equal(offTask.offline, true);
  assert.equal(typeof offTask.asOf, "number");
  assert.equal(offTask.title, "Offline readable task");

  const offDoc = await cLaptop.read("artifact", { what: ["core:/handbook.md"] });
  assert.equal(offDoc.offline, true);
  assert.equal(offDoc.text, "# Handbook\nOffline safe copy\n");

  // Uncached post-cut item and isolated unauthorized zone item fail cleanly while offline
  await assert.rejects(cLaptop.read("task", { id: postCutTask.id }), err => err.status === 503);
  await assert.rejects(cLaptop.read("task", { id: vaultTask.id }), err => err.status === 503 || err.status === 404);

  // 2) Queue idempotent --once writes via REAL CLI while offline (including duplicate --once retry!)
  const q1 = await laptop.cliOk(["say", "@core Queued offline msg 1", "--zone", "core", "--once", "off-msg-1", "--json"]);
  assert.ok(Number.isInteger(q1.json?.queued) && q1.json.queued >= 1, `expected queued outbox index >=1: ${q1.stdout}`);
  const q1Dup = await laptop.cliOk(["say", "@core Queued offline msg 1", "--zone", "core", "--once", "off-msg-1", "--json"]);
  assert.equal(q1Dup.json?.queued, q1.json.queued, "duplicate --once while offline must return the exact same outbox row");
  const q2 = await laptop.cliOk(["say", "@core Queued offline msg 2", "--zone", "core", "--once", "off-msg-2", "--json"]);
  assert.ok(Number.isInteger(q2.json?.queued) && q2.json.queued > q1.json.queued, `expected second queued index > ${q1.json.queued}: ${q2.stdout}`);

  // Verify outbox holds exactly 2 entries (no duplicate for off-msg-1!)
  {
    using db = new DatabaseSync(laptop.dbPath, { readOnly: true });
    const count = db.prepare("SELECT count(*) AS n FROM outbox WHERE state='waiting'").get().n;
    assert.equal(count, 2, "idempotent --once retry while offline must not create duplicate outbox rows");
  }

  // 3) HEAL WSS PROXY -> laptop reconnects automatically and replays queued writes EXACTLY ONCE!
  wssProxy.heal();
  await waitFor(async () => {
    const msgs = await cStudio.read("messages", { zone: "core" });
    const texts = (msgs.rows ?? []).map(m => m.text);
    return texts.includes("@core Queued offline msg 1") && texts.includes("@core Queued offline msg 2");
  }, "queued offline messages replayed to studio over WSS", 18000, 150);

  // Re-invoking the same --once online must STILL return the exact same ID without creating a duplicate!
  const replayOnline = await laptop.cliOk(["say", "@core Queued offline msg 1", "--zone", "core", "--once", "off-msg-1", "--json"]);
  const studioMsgs = (await cStudio.read("messages", { zone: "core" })).rows ?? [];
  const matches1 = studioMsgs.filter(m => m.text === "@core Queued offline msg 1");
  const matches2 = studioMsgs.filter(m => m.text === "@core Queued offline msg 2");
  assert.equal(matches1.length, 1, "Queued offline msg 1 must be committed EXACTLY ONCE");
  assert.equal(matches2.length, 1, "Queued offline msg 2 must be committed EXACTLY ONCE");
  assert.equal(replayOnline.json?.id ?? replayOnline.json?.data?.id, matches1[0].id);

  // 4) Open live SSE stream on laptop's web/door surface, then execute member cut on studio!
  const streamAc = new AbortController();
  const streamEvents = [];
  let streamEnded = false;
  let streamErr = null;
  const { seq: bootSeq } = await cLaptop.read("boot");
  const streamTask = (async () => {
    try {
      for await (const ev of cLaptop.follow({ since: bootSeq, rows: true }, { signal: streamAc.signal })) {
        streamEvents.push(ev);
      }
    } catch (err) {
      streamErr = err;
    } finally {
      streamEnded = true;
    }
  })();

  // Confirm live SSE stream is receiving events BEFORE cut
  await cStudio.do("say", { text: "@core Live event before cut", zone: "core" });
  await waitFor(() => streamEvents.some(e => JSON.stringify(e).includes("Live event before cut")), "live SSE receives pre-cut event", 8000, 50);

  // Execute member cut on studio!
  const cutAt = Date.now();
  await cStudio.do("member.cut", { who: "alice.laptop", why: "lost in taxi" });

  // Active SSE stream MUST terminate promptly (< 4s)!
  await waitFor(() => streamEnded, "active member SSE stream killed by member cut", 4000, 50);
  const killElapsed = Date.now() - cutAt;
  t.diagnostic(`Active member SSE terminated in ${killElapsed} ms after member cut (err=${streamErr?.message ?? "EOF"})`);
  streamAc.abort();
  await streamTask.catch(() => {});

  // Subsequent RPCs on cut member laptop MUST be blocked (403/right or 503/cut)
  await waitFor(async () => {
    try { await cLaptop.do("say", { text: "@core After cut", zone: "core" }, { retryFor: 0 }); return false; }
    catch (err) { return err.status === 403 || /cut off/i.test(err.message); }
  }, "cut laptop RPC blocked with 403/cut", 6000, 100);

  await assert.rejects(
    cLaptop.read("task", { id: task1.id }),
    err => err.status === 403 || /cut off|offline|no offline copy/i.test(err.message),
    "cut laptop must not serve shelf after cut"
  );

  // Verify local shelf & outbox were cleanly purged on laptop!
  await waitFor(() => {
    using db = new DatabaseSync(laptop.dbPath, { readOnly: true });
    const shelfN = db.prepare("SELECT count(*) AS n FROM shelf").get().n;
    const state = db.prepare("SELECT state FROM node_line WHERE id=1").get()?.state;
    return shelfN === 0 && state === "cut";
  }, "laptop local shelf purged and node_line marked cut", 6000, 100);

  // 5) Clean leave + re-invite + rejoin on the SAME laptop root!
  await laptop.down();
  await laptop.cliOk(["server", "leave"]);
  {
    using db = new DatabaseSync(laptop.dbPath, { readOnly: true });
    assert.equal(db.prepare("SELECT count(*) AS n FROM node_line").get().n, 0, "node_line cleared after leave");
    assert.equal(db.prepare("SELECT count(*) AS n FROM shelf").get().n, 0, "shelf empty after leave");
    assert.equal(db.prepare("SELECT count(*) AS n FROM outbox").get().n, 0, "outbox empty after leave");
  }

  // Cut person alice (after single-device cut above) so alice can be cleanly re-invited onto the same laptop root
  await cStudio.do("member.cut", { who: "alice", why: "offboard before clean re-invite" });
  const inv2 = await cStudio.do("member.invite", { name: "alice", zone: ["core"], right: "work" });
  await laptop.cliOk(["join", inv2.code, "--name", "laptop2", "--store", "file"]);
  await laptop.up();
  const cLaptopRejoined = await laptop.openClient();
  await waitFor(async () => (await cLaptopRejoined.do("zone.list")).some(z => z.id === "core"), "rejoined laptop online", 12000, 100);

  const afterRejoin = await cLaptopRejoined.do("say", { text: "@core Hello after clean rejoin", zone: "core" });
  assert.ok(afterRejoin.id);
  const confirmed = await cStudio.read("message", { n: afterRejoin.id });
  assert.equal(confirmed.text, "@core Hello after clean rejoin");
});

// =============================================================================
// SCENARIO D: Multi-Machine Zone Migration Under Load
// =============================================================================
test("Scenario D: Live multi-machine zone migration under concurrent read/write load preserves 0 lost items and unified board view", { timeout: 90000 }, async t => {
  const { dir, cleanups, alloc } = await setupHarness(t, "scen-d");
  const [wA, wB, pA, pB, pPub, wLap] = [
    await alloc(), await alloc(), await alloc(), await alloc(), await alloc(), await alloc()
  ];

  const hubA = createRealNode(cleanups, { dir, name: "huba", webPort: wA });
  const hubB = createRealNode(cleanups, { dir, name: "hubb", webPort: wB });
  const laptop = createRealNode(cleanups, { dir, name: "laptop", webPort: wLap });

  await Promise.all([hubA.up(), hubB.up()]);
  const [cA, cB] = await Promise.all([hubA.openClient(), hubB.openClient()]);
  await Promise.all([
    cA.do("set", { name: "dispatch", value: "false" }),
    cB.do("set", { name: "dispatch", value: "false" })
  ]);

  const initA = (await cA.do("link.init", { name: "huba", port: pA, bind: "127.0.0.1" })).say.split(" ");
  const initB = (await cB.do("link.init", { name: "hubb", lead: "huba", port: pB, bind: "127.0.0.1" })).say.split(" ");
  await cA.do("link.add", { host: initB[0] });
  await cB.do("link.add", { host: initA[0], at: initA[1] });
  await waitLinkConverged([cA, cB], ["huba", "hubb"], 12000);

  // Open busy zone initially on hubA + connect member laptop + web client on hubB
  await cA.do("zone.open", { id: "busy", title: "Busy Zone" });
  await cA.do("public.on", { url: `tls://127.0.0.1:${pPub}`, bind: "127.0.0.1", port: pPub });
  const inv = await cA.do("member.invite", { name: "dev", zone: ["busy"], right: "work" });
  await laptop.cliOk(["join", inv.code, "--name", "laptop", "--store", "file"]);
  await laptop.up();
  const cLap = await laptop.openClient();
  await waitFor(async () => (await cLap.do("zone.list")).some(z => z.id === "busy"), "laptop sees busy zone");

  // Sign in HTTP web client on paired hubB via real open -> POST /enter login flow
  const cookieB = await signInViaOpen(cB, hubB.origin);
  const bootB = await (await fetch(hubB.origin + "/api/boot", { headers: { cookie: cookieB } })).json();
  const csrfB = bootB.answerToken;
  const webPostB = async (route, body) => {
    const res = await fetch(hubB.origin + route, {
      method: "POST",
      headers: {
        cookie: cookieB, origin: hubB.origin, "x-swarm-token": csrfB,
        "sec-fetch-site": "same-origin", "content-type": "application/json"
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000)
    });
    return { status: res.status, json: tryJson(await res.text()) };
  };

  // Seed busy zone with active tasks, messages, and versioned artifact before migration
  const seedT1 = await cA.do("task.add", { title: "Pre-move task 1", zone: "busy" });
  const seedT2 = await cA.do("task.add", { title: "Pre-move task 2", zone: "busy" });
  const seedMsg = await cA.do("say", { text: "@busy Pre-move thread root", zone: "busy" });
  await cA.do("write", { where: "busy:/live.md", text: "v1 pre-move\n", why: "v1" });
  await waitLinkConverged([cA, cB], ["huba", "hubb"], 12000);

  // Fire concurrent read/write workload across hubA, hubB web client, and member laptop WHILE migrating busy -> hubB!
  const expectedTaskTitles = new Set(["Pre-move task 1", "Pre-move task 2"]);
  const expectedMsgTexts = new Set(["@busy Pre-move thread root"]);
  const expectedFiles = new Set(["busy:/live.md"]);

  const retryTransient = async fn => {
    for (let attempt = 0; attempt < 8; attempt++) {
      try { return await fn(); }
      catch (err) {
        if ([421, 503, 409].includes(err?.status) || /moved|maybe|away|migrating|handing/i.test(err?.message ?? "")) {
          await sleep(120);
          continue;
        }
        throw err;
      }
    }
    throw new Error("Exceeded transient retries during zone migration");
  };

  let loadActive = true;
  let readQueries = 0;
  const readerLoop = (async () => {
    while (loadActive) {
      const [ra, rb, rl] = await Promise.all([
        cA.read("tasks", { zone: "busy" }),
        fetch(hubB.origin + "/api/tasks?zone=busy", { headers: { cookie: cookieB } }).then(r => r.json()),
        cLap.read("tasks", { zone: "busy" })
      ]);
      assert.ok((ra.rows ?? []).length >= 2);
      assert.ok((rb.rows ?? []).length >= 2);
      assert.ok((rl.rows ?? []).length >= 2);
      readQueries++;
      await sleep(60);
    }
  })();

  const writeJobs = [];
  for (let i = 1; i <= 4; i++) {
    const tTitleA = `Load task A-${i}`;
    const tTitleL = `Load task L-${i}`;
    const mTextB = `@busy Load msg B-${i}`;
    const fPath = `busy:/load-${i}.md`;
    expectedTaskTitles.add(tTitleA);
    expectedTaskTitles.add(tTitleL);
    expectedMsgTexts.add(mTextB);
    expectedFiles.add(fPath);

    writeJobs.push(retryTransient(() => cA.do("task.add", { title: tTitleA, zone: "busy" }, { once: `zm-ta-${i}` })));
    writeJobs.push(retryTransient(() => cLap.do("task.add", { title: tTitleL, zone: "busy" }, { once: `zm-tl-${i}` })));
    writeJobs.push(retryTransient(async () => {
      const r = await webPostB("/do/say", { key: `zm-mb-${i}`, args: { text: mTextB, zone: "busy" } });
      if (r.status !== 200) throw Object.assign(new Error(r.json?.say ?? `HTTP ${r.status}`), { status: r.status });
      return r.json;
    }));
    writeJobs.push(retryTransient(() => cA.do("write", { where: fPath, text: `load file ${i}\n`, why: `load ${i}` }, { once: `zm-f-${i}` })));
  }

  // Trigger live zone migration right in the middle of the concurrent write/read storm!
  const movePromise = (async () => {
    await sleep(40);
    await cA.do("zone.move", { zone: "busy", home: "hubb" });
  })();

  await Promise.all([movePromise, ...writeJobs]);

  // Post-migration writes from BOTH old home (routed to hubB) and new home (direct on hubB)
  const postTitleA = "Post-move via old home hubA";
  const postTitleLap = "Post-move via laptop";
  expectedTaskTitles.add(postTitleA);
  expectedTaskTitles.add(postTitleLap);
  await cA.do("task.add", { title: postTitleA, zone: "busy" });
  await cLap.do("task.add", { title: postTitleLap, zone: "busy" });
  await cB.do("write", { where: "busy:/live.md", base: [1], text: "v2 on new home hubB\n", why: "v2" });

  loadActive = false;
  await readerLoop;
  assert.ok(readQueries >= 2, `expected continuous reads during migration, ran ${readQueries}`);

  // Verify busy.home === "hubb" across hubA, hubB, and laptop!
  for (const [label, c] of [["hubA", cA], ["hubB", cB], ["laptop", cLap]]) {
    await waitFor(async () => {
      const zl = await c.do("zone.list");
      const boot = await c.read("boot");
      return zl.find(z => z.id === "busy")?.home === "hubb" &&
        boot.zones.find(z => z.id === "busy")?.home === "hubb";
    }, `busy home === hubb on ${label}`, 12000, 100);
  }

  await waitLinkConverged([cA, cB], ["huba", "hubb"], 15000);

  // Verify ZERO lost items and byte-identical unified board across hubA, hubB, and laptop!
  const snapshotOf = async client => {
    const [tasks, msgs, arts, liveDoc] = await Promise.all([
      client.read("tasks", { zone: "busy" }),
      client.read("messages", { zone: "busy" }),
      client.read("artifacts", { zone: "busy" }),
      client.read("artifact", { what: ["busy:/live.md"] })
    ]);
    return {
      tasks: (tasks.rows ?? []).map(r => [r.id, r.title, r.state]).sort(),
      msgs: (msgs.rows ?? []).map(r => [r.id, r.text, r.state]).sort((a, b) => a[0] - b[0]),
      arts: (arts.rows ?? []).map(r => [r.id, r.place ?? r.path, r.version]).sort(),
      liveText: liveDoc.text,
      liveVersion: liveDoc.version
    };
  };

  const [webTasks, webMsgs, webArts, webLive] = await Promise.all([
    fetch(hubB.origin + "/api/tasks?zone=busy", { headers: { cookie: cookieB } }).then(r => r.json()),
    fetch(hubB.origin + "/api/messages?zone=busy", { headers: { cookie: cookieB } }).then(r => r.json()),
    fetch(hubB.origin + "/api/artifacts?zone=busy", { headers: { cookie: cookieB } }).then(r => r.json()),
    fetch(hubB.origin + "/api/artifact?what=" + encodeURIComponent("busy:/live.md"), { headers: { cookie: cookieB } }).then(r => r.json())
  ]);
  const snapWebB = {
    tasks: (webTasks.rows ?? []).map(r => [r.id, r.title, r.state]).sort(),
    msgs: (webMsgs.rows ?? []).map(r => [r.id, r.text, r.state]).sort((a, b) => a[0] - b[0]),
    arts: (webArts.rows ?? []).map(r => [r.id, r.place ?? r.path, r.version]).sort(),
    liveText: webLive.text,
    liveVersion: webLive.version
  };

  const [snapA, snapB, snapLap] = await Promise.all([snapshotOf(cA), snapshotOf(cB), snapshotOf(cLap)]);
  assert.deepEqual(snapB, snapA, "hubB unified projection matches hubA after migration");
  assert.deepEqual(snapWebB, snapA, "hubB HTTP web client unified projection matches hubA after migration");
  assert.deepEqual(snapLap, snapA, "member laptop unified projection matches hubA/hubB after migration");
  assert.equal(snapA.liveVersion, 2);
  assert.equal(snapA.liveText, "v2 on new home hubB\n");

  const actualTaskTitles = new Set(snapA.tasks.map(t => t[1]));
  for (const title of expectedTaskTitles) assert.ok(actualTaskTitles.has(title), `missing task after migration: ${title}`);
  assert.equal(snapA.tasks.length, expectedTaskTitles.size, "zero duplicate tasks after migration");

  const actualMsgTexts = new Set(snapA.msgs.map(m => m[1]));
  for (const txt of expectedMsgTexts) assert.ok(actualMsgTexts.has(txt), `missing message after migration: ${txt}`);
  assert.equal(snapA.msgs.length, expectedMsgTexts.size, "zero duplicate messages after migration");

  const actualFiles = new Set(snapA.arts.map(a => a[1]));
  for (const f of expectedFiles) assert.ok(actualFiles.has(f), `missing artifact after migration: ${f}`);
  assert.equal(snapA.arts.length, expectedFiles.size, "zero duplicate artifacts after migration");

  assert.equal((await cA.read("troubles")).rows.length, 0);
  assert.equal((await cB.read("troubles")).rows.length, 0);
  await assertLinkDigestEqual(cA, "huba", ["hubb"]);
  assertOnDiskLedgersIdentical([hubA, hubB], ["*1", "huba", "hubb"]);
  assert.ok(seedT1.id && seedT2.id && seedMsg.id);
});
