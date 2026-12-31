/** Whole-way Ch.23 verification over real boards, CLI, play agents, SIGKILL, paired laptop, and swarm doctor. */
import "../home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pair } from "../pair.mjs";
import { kernel, person } from "../kernel.mjs";
import { report as reportShift } from "../../modules/session/runtime.mjs";

const SWARM_BIN = path.resolve(import.meta.dirname, "../../bin/swarm");

import { testOwnerEnv, trackFolder } from "../cleanup.mjs";

function shortTmp(prefix) {
  const base = os.tmpdir().length > 35 ? "/tmp" : os.tmpdir();
  return fs.mkdtempSync(path.join(base, prefix));
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of [
    "PI_CODING_AGENT", "PI_SESSION_ID", "PI_SESSION_FILE", "SWARM_SESSION", "SWARM_KEY",
    "ORBIT_SESSION", "ORBIT_ZONE", "SWARM_ZONE", "SWARM_DOOR", "REX_AGENT_DEPTH", "REX_BLOCK"
  ]) delete env[k];
  return { ...env, ...testOwnerEnv(), TERM: "xterm", ...extra };
}

function runSwarm(env, args, { allowFail = false, timeout = 25_000 } = {}) {
  try {
    const stdout = execFileSync(process.execPath, [SWARM_BIN, ...args], {
      env, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"]
    });
    let json = null;
    try { json = JSON.parse(stdout); } catch {}
    return { code: 0, stdout, stderr: "", json };
  } catch (err) {
    const stdout = err.stdout?.toString?.("utf8") ?? "";
    const stderr = err.stderr?.toString?.("utf8") ?? err.message ?? "";
    let json = null;
    try { json = JSON.parse(stdout || stderr); } catch {}
    if (!allowFail) throw new Error(`swarm ${args.join(" ")} failed (${err.status}): ${stderr || stdout}`);
    return { code: err.status ?? 1, stdout, stderr, json };
  }
}

async function waitUntil(fn, { timeout = 12_000, interval = 100, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise(r => setTimeout(r, interval));
  }
  throw new Error("timed out waiting for " + label);
}

function startDemoBoard(t, prefix) {
  const root = shortTmp(prefix);
  trackFolder(root, t);
  const env = cleanEnv({
    HOME: path.join(root, "h"),
    SWARM_HOME: path.join(root, "s"),
    SWARM_ROOT: path.join(root, "d"),
    MCP_POOL_HOME: path.join(root, "p"),
    SWARM_PORT: "0",
    SWARM_DEMO: "1"
  });
  fs.mkdirSync(env.HOME, { recursive: true });
  const run = (args, opts) => runSwarm(env, args, opts);
  run(["up"]);
  t.after(() => {
    try { runSwarm(env, ["down", "--agents"], { allowFail: true, timeout: 10_000 }); } catch {}
    try { runSwarm(env, ["down"], { allowFail: true, timeout: 10_000 }); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, env, run };
}

test("Ch23 whole-way A: G1 text show, G2(1) stale index.lock, S106 live play circle, S108 overdue backup", { timeout: 45_000 }, async t => {
  const b = startDemoBoard(t, "sw-trb1-");
  b.run(["zone", "open", "core", "Core"]);

  // 1. G1: plain text swarm trouble show <id> --log includes what, effect, holds, next, runbook
  const tr = b.run(["trouble", "add", "Disk nearly full", "--class", "machine", "--thing", "machine/box1", "--zone", "core", "--json"]).json;
  const plainShow = b.run(["trouble", "show", String(tr.id), "--log"]).stdout;
  assert.match(plainShow, /What:|原因：/, "G1: plain trouble show includes what");
  assert.match(plainShow, /Effect:|影响：/, "G1: plain trouble show includes effect");
  assert.match(plainShow, /Holds:|受阻：/, "G1: plain trouble show includes holds");
  assert.match(plainShow, /Next:|下一步：/, "G1: plain trouble show includes next");
  assert.match(plainShow, /Runbook:|排查手册：/, "G1: plain trouble show includes runbook");

  // 2. G2(1): fresh 0s index.lock does NOT fire, stale (>10 min) index.lock opens repository/locked without unlinking
  const repoDir = path.join(b.root, "repo");
  fs.mkdirSync(repoDir, { recursive: true });
  const gEnv = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t" };
  execFileSync("git", ["-C", repoDir, "init", "-b", "main"], { env: gEnv, stdio: "pipe" });
  fs.writeFileSync(path.join(repoDir, "a.txt"), "hi\n");
  execFileSync("git", ["-C", repoDir, "add", "."], { env: gEnv, stdio: "pipe" });
  execFileSync("git", ["-C", repoDir, "commit", "-m", "init"], { env: gEnv, stdio: "pipe" });
  b.run(["repo", "set", "core", "--path", repoDir, "--base", "main"]);
  b.run(["agent", "start", "Coordinate core", "--zone", "core", "--name", "chief1", "--role", "coord", "--harness", "play", "--model", "play"]);
  b.run(["agent", "start", "Work on core", "--zone", "core", "--name", "w1", "--role", "build", "--harness", "play", "--model", "play"]);
  await waitUntil(() => b.run(["agent", "show", "w1", "--json"]).json?.turns >= 1 && b.run(["agent", "show", "chief1", "--json"]).json?.turns >= 1,
    { label: "w1 and chief1 ready" });
  const lockPath = path.join(repoDir, ".git", "index.lock");
  fs.writeFileSync(lockPath, "locked");
  const tLock1 = b.run(["task", "add", "Repo lock fresh", "--zone", "core", "--json"]).json;
  b.run(["repo", "get", tLock1.id ?? tLock1.task, path.join(b.root, "out-fresh"), "--json"]);
  assert.equal(b.run(["trouble", "list", "--class", "repository", "--json"]).json.rows.length, 0, "G2(1): fresh 0s index.lock does not false-positive");
  // Age the lock past 10 minutes
  const past = new Date(Date.now() - 15 * 60_000);
  fs.utimesSync(lockPath, past, past);
  const tLock2 = b.run(["task", "add", "Repo lock stale", "--zone", "core", "--json"]).json;
  b.run(["repo", "get", tLock2.id ?? tLock2.task, path.join(b.root, "out-stale"), "--json"]);
  const repoTroubles = b.run(["trouble", "list", "--class", "repository", "--json"]).json.rows;
  assert.ok(repoTroubles.some(r => r.code === "locked"), "G2(1): stale >10m index.lock opens repository/locked trouble");
  assert.equal(fs.existsSync(lockPath), true, "G2(1): index.lock is never unlinked automatically");
  fs.rmSync(lockPath, { force: true });

  // 3. S106: live play agent circling 6 identical turns triggers deterministic session.stuck (circle)
  for (let i = 2; i <= 6; i++) {
    b.run(["agent", "go", "w1", "--say", "run same check"]);
    await waitUntil(() => b.run(["agent", "show", "w1", "--json"]).json?.turns >= i, { label: "w1 circle turn " + i });
  }
  await new Promise(r => setTimeout(r, 300));
  const dbPath = path.join(b.root, "d", "state", "board.db");
  const db1 = new DatabaseSync(dbPath, { readOnly: true });
  const stuckRows = db1.prepare("SELECT seq, ref, data FROM event WHERE kind='session.stuck' AND ref='session/w1'").all();
  db1.close();
  assert.ok(stuckRows.some(r => JSON.parse(r.data).code === "circle"), "S106: live play circling emits session.stuck(circle)");

  // Close play agents before SIGKILL tests so we test hub crash recovery cleanly (host/identity belongs to mend-agents)
  b.run(["agent", "close", "w1", "--json"], { allowFail: true });
  b.run(["agent", "close", "chief1", "--json"], { allowFail: true });

  // 4. S108: broken backups dir + +27h emits hub.overdue + data/backup.old without raw hub/EEXIST crash trouble
  const stateDir = path.join(b.root, "d", "state");
  const bkPath = path.join(stateDir, "backups");
  if (fs.existsSync(bkPath)) fs.rmSync(bkPath, { recursive: true, force: true });
  fs.writeFileSync(bkPath, "not-a-dir");
  b.run(["demo", "clock", "+27h"]);
  await new Promise(r => setTimeout(r, 700));
  const overdueRes = b.run(["log", "list", "--kind", "hub.overdue", "--json"]).json;
  const overdueLogs = Array.isArray(overdueRes) ? overdueRes : overdueRes.rows ?? [];
  assert.ok(overdueLogs.length >= 1, "S108: +27h broken backups emits hub.overdue event");
  const allTroubles27 = b.run(["trouble", "list", "--all", "--json"]).json.rows;
  assert.ok(allTroubles27.some(r => r.class === "data" && r.code === "backup.old"), "S108: ExpectRegistry opens data/backup.old");
  assert.equal(allTroubles27.some(r => r.class === "hub" && r.code === "EEXIST"), false, "S108: scheduled watch.backup never opens spurious hub/EEXIST crash trouble");
});

test("Ch23 whole-way B: K9 crash telemetry, G3(1) 5-crash rest notice, S109 read-only doctor & --fix", { timeout: 45_000 }, async t => {
  const b = startDemoBoard(t, "sw-trb2-");
  const stateDir = path.join(b.root, "d", "state");
  b.run(["telemetry", "on", "--json"]);

  // 5. K9 + G3(1): real SIGKILL -> crash telemetry + fault.hub; 5 SIGKILLs -> rest mode + 1 urgent notice
  const readHubPid = () => {
    try { return Number(fs.readFileSync(path.join(stateDir, "hub.pid"), "utf8").trim()); } catch { return 0; }
  };
  const pid0 = readHubPid();
  assert.ok(pid0 > 0, "hub pid exists");
  process.kill(pid0, "SIGKILL");
  const pid1 = await waitUntil(() => {
    const p = readHubPid();
    return p > 0 && p !== pid0 ? p : 0;
  }, { timeout: 8000, interval: 50, label: "hub restart after SIGKILL #1" });
  await waitUntil(() => b.run(["state", "--json"], { allowFail: true }).code === 0, { timeout: 5000, label: "hub responsive" });

  b.run(["demo", "clock", "+25h"]);
  await new Promise(r => setTimeout(r, 400));
  const telShow = b.run(["telemetry", "show", "--json"]).json;
  assert.ok(telShow.next?.crash?.length >= 1, "K9: real SIGKILL recorded in telemetry next.crash");
  assert.equal(telShow.next.crash[0].code, "SIGKILL", "K9: crash telemetry records SIGKILL");
  assert.equal(typeof telShow.next.crash[0].site, "number", "K9: crash telemetry site is opaque numeric ID");
  assert.ok((telShow.next.count?.["fault.hub"] ?? 0) >= 1, "K9: hub crash counted under fault.hub, not fault.other");

  // Trigger 4 more SIGKILLs (waiting for keeper's exponential backoff 1s/2s/4s each time) to enter rest mode
  let lastPid = pid1;
  const isRest = () => {
    try { return JSON.parse(fs.readFileSync(path.join(stateDir, "keeper.json"), "utf8")).mode === "rest"; } catch { return false; }
  };
  for (let k = 2; k <= 5; k++) {
    if (isRest()) break;
    await waitUntil(() => {
      if (isRest()) return true;
      const p = readHubPid();
      if (!p) return false;
      try { process.kill(p, 0); return true; } catch { return false; }
    }, { timeout: 10_000, interval: 50, label: "hub alive before SIGKILL #" + k });
    if (isRest()) break;
    lastPid = readHubPid();
    try { process.kill(lastPid, "SIGKILL"); } catch {}
    if (k < 5) {
      await waitUntil(() => {
        if (isRest()) return true;
        const p = readHubPid();
        return p > 0 && p !== lastPid;
      }, { timeout: 10_000, interval: 50, label: "hub respawn after SIGKILL #" + k });
    }
  }
  await waitUntil(isRest, { timeout: 10_000, interval: 100, label: "keeper enters rest mode" });
  await waitUntil(() => b.run(["notice", "list", "--json"], { allowFail: true }).code === 0, { timeout: 5000, label: "rest hub answers" });
  const notices = b.run(["notice", "list", "--json"]).json;
  const noticeRows = Array.isArray(notices) ? notices : notices.rows ?? [];
  const restNotices = noticeRows.filter(n => n.source === "hub/rest" || n.urgent === "rest");
  assert.equal(restNotices.length, 1, `G3(1): 5 crashes into rest mode raises exactly 1 urgent human notice (got ${restNotices.length})`);
  b.run(["server", "rest", "--off", "--json"]);
  await new Promise(r => setTimeout(r, 400));

  // 6. S109: read-only swarm doctor mutates ZERO files (including board.db-shm); --fix & --install --fix repair 0755->0700
  b.run(["down", "--agents"], { allowFail: true });
  b.run(["down"], { allowFail: true });
  const userFile = path.join(b.root, "d", "user-precious.txt");
  fs.writeFileSync(userFile, "DO NOT DELETE ME\n");
  fs.chmodSync(stateDir, 0o755);
  const snap = dir => ({
    dirMode: fs.statSync(dir).mode & 0o777,
    files: Object.fromEntries(fs.readdirSync(dir).sort().map(f => {
      const st = fs.statSync(path.join(dir, f));
      return [f, { size: st.size, mode: st.mode & 0o777, mtimeMs: Math.floor(st.mtimeMs) }];
    }))
  });
  const beforeRo = snap(stateDir);
  const roDoc = b.run(["doctor", "--json"], { allowFail: true });
  const afterRo = snap(stateDir);
  assert.deepEqual(afterRo, beforeRo, "S109: default read-only swarm doctor leaves stateDir (including board.db-shm) 100% untouched");
  assert.equal(roDoc.json.answers.find(a => a.id === "folder").state, "broken", "S109: read-only doctor detects 0755 folder perms");

  const fix1 = b.run(["doctor", "--fix", "--json"], { allowFail: true });
  assert.equal(fix1.json.answers.find(a => a.id === "folder").state, "ok", "S109: doctor --fix repairs 0755 folder");
  assert.equal(fix1.json.answers.find(a => a.id === "folder").fixed, true, "S109: doctor --fix marks folder fixed: true");
  assert.equal(fs.statSync(stateDir).mode & 0o777, 0o700, "S109: stateDir mode is now 0700");
  const fix2 = b.run(["doctor", "--fix", "--json"], { allowFail: true });
  assert.equal(fix2.json.answers.find(a => a.id === "folder").fixed, false, "S109: second doctor --fix is idempotent");
  assert.equal(fs.readFileSync(userFile, "utf8"), "DO NOT DELETE ME\n", "S109: user files preserved");
  assert.notEqual(b.run(["state", "--json"], { allowFail: true }).code, 0, "S109: doctor --fix never starts stopped hub");

  fs.chmodSync(stateDir, 0o755);
  const instFix = b.run(["doctor", "--install", "--fix", "--json"], { allowFail: true });
  assert.equal(fs.statSync(stateDir).mode & 0o777, 0o700, "S109: doctor --install --fix also repairs 0755 stateDir");
  assert.ok(instFix.json.fixed?.some(s => s.includes("0700")), "S109: doctor --install --fix reports mode fix");
});

test("Ch23 whole-way paired: K8(1) and S105 work member laptop forwards log list and log trace to server", { timeout: 60_000 }, async t => {
  const peers = await pair(0);
  t.after(() => peers.close());
  const { a, laptop } = peers;
  await a.client.do("zone.open", { id: "core.sec", title: "Secret", isolated: true });
  const pubTask = await a.client.do("task.add", { title: "Visible core task", zone: "core" });
  const secTask = await a.client.do("task.add", { title: "Hidden isolated task", zone: "core.sec" });
  await a.client.do("log.note", { text: "Core log note for laptop", zone: "core", level: "notice" });
  await a.client.do("log.note", { text: "Secret note", zone: "core.sec", level: "notice" });
  await new Promise(r => setTimeout(r, 400));

  const lapEnv = cleanEnv({
    HOME: laptop.root, SWARM_HOME: laptop.root, SWARM_ROOT: laptop.root,
    SWARM_DOOR: laptop.door, SWARM_PORT: String(laptop.port)
  });
  const lapLog = runSwarm(lapEnv, ["log", "list", "--zone", "core", "--json"]);
  assert.equal(lapLog.code, 0, "K8(1): work laptop log list --zone core succeeds via server");
  const lapLogRows = Array.isArray(lapLog.json) ? lapLog.json : lapLog.json?.rows ?? [];
  assert.ok(lapLogRows.some(e => e.text?.includes("Core log note")), "K8(1): work laptop sees real core events from server");

  const pubId = pubTask.id ?? pubTask.task;
  const secId = secTask.id ?? secTask.task;
  const lapTrace = runSwarm(lapEnv, ["log", "trace", pubId, "--json"]);
  assert.equal(lapTrace.code, 0, "S105: work laptop log trace succeeds via server");
  assert.ok(lapTrace.json.rows.length >= 1 && lapTrace.json.begin != null, "S105: work laptop sees real trace rows for core task");
  const lapSecTrace = runSwarm(lapEnv, ["log", "trace", secId, "--json"]);
  assert.equal(lapSecTrace.json.rows.length, 0, "S105: isolated zone trace remains hidden on laptop");
});

test("Ch23 whole-way wired: G2(2)+G4+P11 harness fault routing, S106 adrift/fruitless judgement, S107 multi-job opening & probe claim", async t => {
  const hub = kernel(t);
  let now = 1_800_000_000_000;
  hub.now = () => now;
  hub.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  hub.tables.task.add({ id: "core-1", number: 1, kind: "build", zone: "core", state: "doing", created: 1, changed: 1, spec: { areas: ["src/"] } });
  hub.tables.resource.put({
    id: "here/claude", kind: "account", node: "here", person: "user",
    have: { jobs: 8 }, free: { jobs: 8 }, width: { places: 8 }, state: "ready"
  });
  hub.modules.trouble.start(hub);
  person(hub, "chief", { role: "coord", zone: "core" });
  const s1 = person(hub, "s1", { zone: "core", harness: "claude", account: "claude", task: "core-1" });
  const s2 = person(hub, "s2", { zone: "core", harness: "claude", account: "claude", task: "core-1" });
  const shiftRow = { n: 1, session: "s1", task: "core-1", harness: "claude", account: "claude", began: now, seen: {}, request: {} };

  // G2(2) + G4 + P11: harness fault with sent:"maybe" routes through runtime.apply -> trouble.take() and defers retry without replay
  reportShift(hub, s1, {
    at: now, turns: 0, used: [], from: [], heard: [], limits: [], states: [[1, "waiting"]],
    faults: [{ class: "allowance", code: "rate_limit", thing: "account/claude", until: now + 60_000, sent: "maybe", text: "Quota hit after tool call" }]
  }, shiftRow);
  const maybeTrouble = hub.tables.trouble.first("WHERE session='s1' AND class='allowance'");
  assert.ok(maybeTrouble, "G2(2)/G4: harness fault opens canonical allowance trouble via runtime.mjs");
  assert.equal(maybeTrouble.state, "helped", "P11: sent='maybe' defers to coordinator instead of auto-retrying");
  assert.equal(maybeTrouble.due, null, "P11: sent='maybe' never schedules an automatic retry timer");

  // S107: multi-job account shuts gate -> dueGate -> trying -> claimProbe locks probe & arms 120s due -> 1st recovery trying->opening -> subsequent recoveries reach open
  const target = "provider/claude@here";
  hub.emit("session.waiting", {
    ref: "session/s1", zone: "core", by: "hub", level: 2, class: "provider",
    text: "Provider 503", data: { who: "s1", thing: target, code: "overloaded", status: 503, refused: true }
  });
  const shutGate = hub.tables.gate.get(target);
  assert.equal(shutGate.mode, "shut", "S107: 503 shuts provider gate");
  now = (shutGate.due ?? now) + 1000;
  hub.modules.trouble.due["trouble.gate"].run(hub, hub.tables.gate.get(target));
  assert.equal(hub.tables.gate.get(target).mode, "trying", "S107: dueGate moves shut -> trying");
  const claimed = hub.modules.trouble.claimProbe(hub, target, "probe-1");
  assert.equal(claimed.claimed, true, "S107: claimProbe locks single probe slot");
  assert.ok(hub.tables.gate.get(target).probe === "probe-1" && hub.tables.gate.get(target).due > now, "S107: probe timeout armed");

  hub.emit("session.working", { ref: "session/s1", zone: "core", by: "hub", level: 0 });
  assert.equal(hub.tables.gate.get(target).mode, "opening", "S107: 1st recovery moves trying -> opening");
  for (let i = 0; i < 10; i++) {
    hub.emit("session.working", { ref: "session/s1", zone: "core", by: "hub", level: 0 });
    hub.emit("session.idle", { ref: "session/s2", zone: "core", by: "hub", level: 0 });
  }
  assert.equal(hub.tables.gate.get(target).mode, "open", "S107: multi-job account advances opening -> open instead of wedging at places=2");

  // S106: wired watchEffort calls evaluate() for adrift/fruitless when diagnostic model is available
  let nudges = 0;
  hub.hand = async () => { nudges++; return true; };
  hub.modules.dispatch.usual = () => ({ hours: 1, dollars: 1 });
  const asked = [];
  hub.tables.harness.put({ id: "pi", state: "good", use: 1, version: "1", good: { version: "1" },
    accounts: ["local"], models: [{ id: "local/small", family: "local" }] });
  hub.live.adapters = [{ id: "pi", can: { ask: true }, question(req) {
    asked.push(req);
    return { argv: [process.execPath, "-e", "process.stdin.resume()"], read: () => ({ text: "no" }) };
  } }];
  const drifter = person(hub, "drifter", { zone: "core", task: "core-1" });
  const worker = person(hub, "worker", { zone: "core", task: "core-1" });
  for (let i = 0; i < 45; i++) {
    const tool = i < 20 ? "read" : "edit";
    hub.live.sessionFacts(drifter, [
      { kind: "step", id: "d" + i, tool, text: "other/f" + i + ".js" },
      { kind: "stepped", id: "d" + i, ok: true, sum: "h" + i }
    ]);
    hub.live.sessionFacts(worker, [{ kind: "used", cost: 0.2 }, { kind: "ended" }]);
    now += 5 * 60_000;
  }
  assert.equal(asked.length, 2, "S106: one question per agent");
  await waitUntil(() => nudges >= 2, { timeout: 3000, label: "both diagnostic results" });
  assert.ok(nudges >= 2, `S106: confirmed off-track/fruitless triggers nudges (got ${nudges})`);
});
