import "../home.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { CODE } from "../../core/paths.mjs";
import { playground } from "../../surface/harbour.mjs";
import { pair } from "../pair.mjs";
import { trackBoard } from "../cleanup.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));

function lastJson(out) {
  const lines = String(out ?? "").trim().split("\n").filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch {}
  }
  return JSON.parse(out);
}

async function waitFor(check, timeout = 12000, step = 150) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(step);
  }
  throw Error("Timed out waiting for condition");
}

function runCliAsync(env, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(CODE, "bin/swarm"), ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", d => out += d);
    child.stderr.on("data", d => err += d);
    child.on("error", reject);
    child.on("exit", code => resolve({ code, out: out.trim(), err: err.trim() }));
  });
}

function runNodeCli(node, args, timeout = 45000) {
  const env = {
    PATH: process.env.PATH, HOME: node.root, SWARM_HOME: node.root,
    SWARM_ROOT: node.root, SWARM_DOOR: node.door, SWARM_PORT: String(node.port),
    TERM: "xterm", TMPDIR: "/tmp"
  };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(CODE, "bin/swarm"), ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "", timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeout);
    child.stdout.on("data", d => out += d);
    child.stderr.on("data", d => err += d);
    child.on("error", e => { clearTimeout(timer); reject(e); });
    child.on("exit", code => {
      clearTimeout(timer);
      const errText = timedOut ? `timed out after ${timeout}ms: ${err}` : err;
      resolve({ code, out: out.trim(), err: errText.trim() });
    });
  });
}

describe("Ch22 single-board whole-way via CLI over real play board", () => {
  let world, untrack, swarm, git, repo, env, swJ, swRaw;

  before(async () => {
    world = await playground();
    untrack = trackBoard(world);
    ({ swarm, git, repo, env } = world);
    swJ = async (...args) => lastJson(await swarm(...args, "--json"));
    swRaw = (...args) => runCliAsync(env, args);

    await mkdir(repo, { recursive: true });
    await git("init", "-qb", "main");
    await git("config", "user.name", "Tester");
    await git("config", "user.email", "tester@example.invalid");
    await writeFile(join(repo, "alloc.mjs"), 'const b = Buffer.alloc(60 * 1024 * 1024, 1); setTimeout(() => console.log("MB=" + b.length), 2200);\n');
    await writeFile(join(repo, "a.txt"), "hello\n");
    await git("add", "-A");
    await git("commit", "-qm", "init");

    await swarm("zone", "open", "core", "Core");
    await swarm("set", "startGap", "0");
    await swarm("repo", "set", "core", "--path", repo, "--base", "main");
    await swarm("harness", "set", "play", "--use", "yes");
    await swarm("harness", "try", "play", "--model", "play", "--spend");
    await swarm("harness", "try", "play", "--model", "play-review", "--spend");
  });

  after(async () => {
    untrack?.();
    await world?.stop();
  });

  test("J1: unified resource list (all 6 kinds) and promised start on 3rd waiting run", async () => {
    await swarm("resource", "add", "staging", "--type", "thing", "--jobs", "2", "--zone", "core");
    const resList = (await swJ("resource", "list")).rows;
    const kinds = new Set(resList.map(r => r.kind));
    for (const k of ["machine", "account", "model", "sandbox", "storage", "thing"]) {
      assert.ok(kinds.has(k), "J1 resource list missing kind: " + k);
    }
    assert.ok(resList.some(r => r.id === "here/model/play"));
    assert.ok(resList.some(r => r.id === "here/model/play-review"));

    await swarm("resource", "set", "here", "--most", "cores=4");
    const r1 = swRaw("run", "sleep 2.5", "--cores", "2", "--memory", "1", "--minutes", "1", "--read", "exit", "--env", "here", "--json");
    const r2 = swRaw("run", "sleep 2.5", "--cores", "2", "--memory", "1", "--minutes", "1", "--read", "exit", "--env", "here", "--json");
    await waitFor(async () => {
      const leases = (await swJ("lease", "list")).rows;
      return leases.filter(l => l.what === "run" && l.state === "held").length >= 2;
    }, 15000, 100);
    const r3 = swRaw("run", "sleep 0.2", "--cores", "2", "--memory", "1", "--minutes", "1", "--read", "exit", "--env", "here", "--json");
    const waitingLease = await waitFor(async () => {
      const leases = (await swJ("lease", "list")).rows;
      return leases.find(l => l.what === "run" && l.state === "waits");
    }, 15000, 100);
    assert.ok(Number.isFinite(waitingLease.start) && waitingLease.start > 0, "J1 3rd waiting run must get numeric promised start");
    const [o1, o2, o3] = await Promise.all([r1, r2, r3]);
    assert.equal(lastJson(o1.out).state, "passed");
    assert.equal(lastJson(o2.out).state, "passed");
    assert.equal(lastJson(o3.out).state, "passed");
    assert.equal((await swJ("lease", "list")).rows.filter(l => l.what === "run" && l.ended == null).length, 0);
    await swarm("resource", "set", "here", "--most", "cores=8,memory=32");
  });

  test("S102: 6th registered check run records predicted peak memory < 8 GB", async () => {
    const chk = await swJ("check", "add", "mem_pred: `node alloc.mjs` (8 GB)", "--zone", "core");
    const checkHandle = "C" + chk.id;
    await swarm("check", "allow", checkHandle);
    await waitFor(async () => {
      const runs = (await swJ("run", "list")).rows.filter(r => r.check === chk.id && r.state === "passed");
      return runs.length >= 3 ? runs : null;
    }, 25000, 200);
    await Promise.all([swarm("check", "run", checkHandle, "--again"), swarm("check", "run", checkHandle, "--again")]);
    await waitFor(async () => {
      const runs = (await swJ("run", "list")).rows.filter(r => r.check === chk.id && r.state === "passed");
      return runs.length >= 5 ? runs : null;
    }, 20000, 150);
    await swarm("check", "run", checkHandle, "--again");
    await waitFor(async () => {
      const runs = (await swJ("run", "list")).rows.filter(r => r.check === chk.id && r.state === "passed");
      return runs.length >= 6 ? runs : null;
    }, 15000, 150);
    const chkRuns = (await swJ("run", "list")).rows.filter(r => r.check === chk.id).reverse();
    const chkLease6 = (await swJ("lease", "list")).rows.find(l => l.id === chkRuns[5].lease);
    assert.ok(chkLease6?.request?.predicted > 0 && chkLease6.request.predicted < 8,
      "S102 6th check run must record predicted < 8 GB");
    assert.equal(chkLease6.request.memory, 8);
  });

  test("S102: 6th ad-hoc run predicts memory and safe gap backfill preserves head promise", async () => {
    const adhocCmd = "node " + join(repo, "alloc.mjs");
    const runAdhoc = () => swRaw("run", adhocCmd, "--memory", "8", "--minutes", "1", "--read", "exit", "--env", "here", "--json").then(o => lastJson(o.out));
    const batch1 = await Promise.all([runAdhoc(), runAdhoc(), runAdhoc()]);
    const batch2 = await Promise.all([runAdhoc(), runAdhoc()]);
    for (const r of [...batch1, ...batch2]) assert.equal(r.state, "passed");
    const adhoc6 = await runAdhoc();
    assert.equal(adhoc6.state, "passed");
    const adhocLease6 = (await swJ("lease", "list")).rows.find(l => l.id === adhoc6.lease);
    assert.ok(adhocLease6?.request?.predicted > 0 && adhocLease6.request.predicted < 8,
      "S102 6th ad-hoc run must record predicted < 8 GB");

    await swarm("resource", "set", "here", "--most", "cores=4,memory=10");
    const holdBig = swRaw("run", "sleep 4.5", "--cores", "1", "--memory", "8", "--minutes", "1", "--read", "exit", "--env", "here", "--json");
    await waitFor(async () => (await swJ("lease", "list")).rows.find(l => l.what === "run" && l.state === "held" && l.request?.memory === 8), 15000, 100);
    const headBig = swRaw("run", "sleep 0.2", "--cores", "1", "--memory", "8", "--minutes", "1", "--read", "exit", "--env", "here", "--json");
    const headWait = await waitFor(async () => (await swJ("lease", "list")).rows.find(l => l.what === "run" && l.state === "waits" && l.request.memory === 8), 15000, 100);
    const promisedBefore = headWait.start;
    const backfillOut = await swRaw("run", adhocCmd, "--cores", "1", "--memory", "8", "--minutes", "0.08", "--read", "exit", "--env", "here", "--json");
    const backfillRun = lastJson(backfillOut.out);
    assert.equal(backfillRun.state, "passed");
    const backfillLease = (await swJ("lease", "list")).rows.find(l => l.id === backfillRun.lease);
    assert.equal(backfillLease?.request?.backfilled, true, "S102 predicted short run should backfill safe gap");
    assert.ok(backfillLease.takes.here.memory < 8, "S102 backfilled lease reserves predicted memory");
    const [holdRes, headRes] = await Promise.all([holdBig, headBig]);
    assert.equal(lastJson(holdRes.out).state, "passed");
    assert.equal(lastJson(headRes.out).state, "passed");
    const headFinal = (await swJ("lease", "list")).rows.find(l => l.id === headWait.id);
    assert.equal(headFinal.start, promisedBefore, "S102 backfill must never delay head promise");
    await swarm("resource", "set", "here", "--most", "cores=8,memory=32");
  });

  test("C6 + P2: model/effort/on/person/prefer constraints in leases and 3-small-task grouping", async () => {
    const c6Id = await swJ("task", "add", "C6 by id", "--zone", "core", "--line", "model: play-review");
    const c6Name = await swJ("task", "add", "C6 by display", "--zone", "core", "--line", "model: Play reviewer");
    const c6Full = await swJ("task", "add", "C6 limits", "--zone", "core", "--line", "effort: high", "--line", "on: here", "--line", "person: user");
    const c6Spoof = await swRaw("task", "add", "C6 spoof", "--zone", "core", "--line", "person: mallory");
    assert.notEqual(c6Spoof.code, 0, "C6 person spoofing must be refused");
    assert.match(c6Spoof.err + c6Spoof.out, /own person|403/i);

    const prefOnly = await swJ("prefer", "add", "'bug' in tags", "--only", "play-review", "--why", "test");
    const c6Pref = await swJ("task", "add", "C6 preferred", "--zone", "core", "--tags", "bug");
    await waitFor(async () => {
      const leases = (await swJ("lease", "list")).rows;
      return [c6Id.id, c6Name.id, c6Full.id, c6Pref.id].every(tid => leases.some(l => l.task === tid)) ? leases : null;
    }, 20000, 150);
    const c6Leases = (await swJ("lease", "list")).rows;
    const fullLease = c6Leases.find(l => l.task === c6Full.id);
    assert.equal(fullLease.request.agent?.effort, "high");
    assert.deepEqual(fullLease.request.on, ["here"]);
    assert.equal(fullLease.request.person, "user");
    assert.equal(c6Leases.find(l => l.task === c6Pref.id).request.preference, prefOnly.id);

    const prefNever = await swJ("prefer", "add", "'bug' in tags", "--never", "play-review", "--why", "block", "--anyway");
    const c6Blocked = await swJ("task", "add", "C6 blocked by rule", "--zone", "core", "--tags", "bug");
    await sleep(400);
    const blockedShow = await swJ("dispatch", "show", c6Blocked.id);
    assert.equal(blockedShow.state, "ready");
    assert.match(blockedShow.waits?.say ?? "", /placement rule/i);
    await swarm("prefer", "drop", String(prefOnly.id));
    await swarm("prefer", "drop", String(prefNever.id));
    await swarm("task", "drop", c6Blocked.id, "cleanup");
    for (const a of (await swJ("agent", "list")).rows) if (a.state !== "closed") await swarm("agent", "close", a.name);

    await swarm("harness", "set", "play", "--use", "no");
    const p1 = await swJ("task", "add", "P2-a", "--zone", "core", "--line", "size: S", "--line", "areas: src/shared.mjs");
    const p2 = await swJ("task", "add", "P2-b", "--zone", "core", "--line", "size: S", "--line", "areas: src/shared.mjs");
    const p3 = await swJ("task", "add", "P2-c", "--zone", "core", "--line", "size: S", "--line", "areas: src/shared.mjs");
    await swarm("harness", "set", "play", "--use", "yes");
    const pRows = await waitFor(async () => {
      const rows = await Promise.all([p1, p2, p3].map(x => swJ("task", "show", x.id)));
      return rows.every(r => r.owner) ? rows : null;
    }, 20000, 150);
    assert.equal(new Set(pRows.map(r => r.owner)).size, 1, "P2 all 3 small overlapping tasks must go to one agent");
    assert.ok(pRows[0].pack && pRows.every(r => r.pack === pRows[0].pack), "P2 all 3 tasks share auto pack");
    for (const a of (await swJ("agent", "list")).rows) if (a.state !== "closed") await swarm("agent", "close", a.name);
  });

  test("S10 + S101 + S104: budget caps, immediate impossible diagnosis, and planned maintenance drain", async () => {
    await swarm("price", "set", "play", "--input", "200000", "--read", "10000", "--write", "10000", "--output", "200000", "--since", "2026-12-01", "test");
    await swarm("price", "set", "play-review", "--input", "200000", "--read", "10000", "--write", "10000", "--output", "200000", "--since", "2026-12-01", "test");
    await swarm("set", "dayBudget", "$5");
    const bNorm = await swJ("task", "add", "S10 normal", "--zone", "core");
    const bUrg = await swJ("task", "add", "S10 urgent", "--zone", "core", "--line", "priority: 0");
    await sleep(500);
    assert.equal((await swJ("task", "show", bNorm.id)).state, "ready");
    assert.equal((await swJ("task", "show", bUrg.id)).state, "ready");
    const leadAttempt = await swRaw("agent", "start", "lead over cap", "--role", "lead", "--zone", "core", "--harness", "play", "--model", "play");
    assert.notEqual(leadAttempt.code, 0, "S10 manual lead start over dayBudget must be refused");
    await swarm("set", "dayBudget");
    await swarm("task", "drop", bNorm.id, "cleanup");
    await swarm("task", "drop", bUrg.id, "cleanup");

    const tWin = await swJ("task", "add", "Windows build", "--zone", "core", "--line", "has: windows");
    assert.equal(tWin.impossible, true, "S101 task.add must immediately mark impossible");
    assert.match(tWin.say, /nobody can do it:.*windows/i);
    await sleep(400);
    assert.equal((await swJ("log", "list", "--kind", "dispatch.impossible")).filter(e => e.ref === "task/" + tWin.id).length, 1);

    const cWin = await swJ("check", "add", "win_check: `true` (on windows)", "--zone", "core");
    assert.equal(cWin.impossible, true, "S101 check.add must immediately mark impossible");
    assert.match(cWin.waits, /nobody can do it:.*windows/i);

    const bookPath = join(world.dir, "win-book.md");
    await writeFile(bookPath, "# Win plan\n\n## Points\n1. Windows build\n\n## core: Core\n\n### win-part: Windows part\nwhy: verify windows support\ncovers: 1\nhas: windows\ndone when:\n- builds cleanly on windows\n");
    const planRes = await swJ("plan", "load", bookPath);
    assert.ok(planRes.impossible?.length === 1, "S101 plan.load must report impossible tasks immediately");
    assert.match(planRes.say, /nobody can do it:.*windows/i);
    await swarm("task", "drop", tWin.id, "cleanup");

    await swarm("resource", "off", "here", "--now", "planned");
    const tOff = await swJ("task", "add", "While off", "--zone", "core");
    const offShow = await swJ("dispatch", "show", tOff.id);
    assert.equal(offShow.waits?.lasting, false, "S101 resource off is NOT impossible");
    assert.match(offShow.waits?.say ?? "", /here is offline/i);
    assert.equal((await swJ("notice", "list")).rows.filter(n => n.source === "away/" + tOff.id).length, 0);
    await swarm("resource", "on", "here");
    await swarm("task", "drop", tOff.id, "cleanup");

    for (const a of (await swJ("agent", "list")).rows) if (a.state !== "closed") await swarm("agent", "close", a.name);
    const nowWall = (await swJ("demo", "clock", "+1s")).wall;
    await swarm("resource", "off", "here", "--at", new Date(nowWall + 3600_000).toISOString(), "--for", "1h", "maint");
    const rLong = await swRaw("run", "echo nope", "--minutes", "120", "--read", "exit", "--env", "here", "--json");
    assert.match(lastJson(rLong.out).why ?? "", /due to go off/i);
    const rShort = await swRaw("run", "echo ok", "--minutes", "10", "--read", "exit", "--env", "here", "--json");
    assert.equal(lastJson(rShort.out).state, "passed");

    const emptyBefore = (await swJ("log", "list", "--kind", "resource.empty")).length;
    await swarm("demo", "clock", "+58m");
    const emptyEvents = await waitFor(async () => {
      const evs = await swJ("log", "list", "--kind", "resource.empty");
      return evs.length > emptyBefore ? evs : null;
    }, 15000, 150);
    assert.ok(emptyEvents.length > emptyBefore, "S104 resource.empty must fire before --at once drained");
    await swarm("resource", "on", "here");
  });
});

test("Ch22 multi-hub whole-way: M4 visibility & plain wording, C10 lent-machine cap, S101 leaving-machine notice", { timeout: 120_000 }, async t => {
  const p = await pair(0);
  t.after(async () => { await p.close(); });
  const sw = (node, ...args) => runNodeCli(node, args);
  const swJ = async (node, ...args) => {
    const r = await runNodeCli(node, [...args, "--json"]);
    return { ...r, data: r.out ? lastJson(r.out) : null };
  };

  const mainRes = await waitFor(async () => {
    const rows = (await swJ(p.a, "resource", "list")).data?.rows ?? [];
    return rows.some(r => r.id === "spare") ? rows : null;
  }, 20000, 200);
  assert.ok(mainRes.some(r => r.id === "spare"), "M4 main must see spare in resource list");
  assert.notEqual((await sw(p.a, "share", "add", "spare", "core", "--most", "cores=4", "--yes")).code, 0, "M4 remote share add from main refused");
  assert.notEqual((await sw(p.laptop, "share", "add", "main", "core", "--most", "cores=4", "--yes")).code, 0, "M4 remote share add from laptop refused");

  assert.equal((await sw(p.a, "share", "add", "main", "core", "--most", "cores=2", "--yes")).code, 0);
  assert.equal((await sw(p.b, "share", "add", "spare", "core", "--most", "cores=2", "--yes")).code, 0);
  await waitFor(async () => {
    const mainShares = (await swJ(p.a, "share", "list")).data?.rows ?? (await swJ(p.a, "share", "list")).data ?? [];
    const lapShares = (await swJ(p.laptop, "share", "list")).data?.rows ?? (await swJ(p.laptop, "share", "list")).data ?? [];
    return mainShares.some(s => s.resource === "spare") && lapShares.some(s => s.resource === "main") && lapShares.some(s => s.resource === "spare");
  }, 20000, 200);

  const repoDir = join(p.a.root, "core-repo");
  await mkdir(repoDir, { recursive: true });
  spawnSync("git", ["init", "-qb", "main"], { cwd: repoDir });
  spawnSync("git", ["config", "user.name", "Tester"], { cwd: repoDir });
  spawnSync("git", ["config", "user.email", "tester@example.invalid"], { cwd: repoDir });
  await writeFile(join(repoDir, "file.txt"), "ok\n");
  spawnSync("git", ["add", "-A"], { cwd: repoDir });
  spawnSync("git", ["commit", "-qm", "init"], { cwd: repoDir });
  assert.equal((await sw(p.a, "repo", "set", "core", "--path", repoDir, "--base", "main")).code, 0);

  const ownerSpare = await swJ(p.a, "run", "echo ok_owner_spare", "--zone", "core", "--on", "spare", "--cores", "1", "--memory", "1", "--minutes", "1", "--read", "exit", "--env", "clean");
  assert.equal(ownerSpare.code, 0, "C10 owner remote run on spare must pass: " + ownerSpare.err + ownerSpare.out);
  assert.equal(ownerSpare.data?.state, "passed");
  assert.equal(ownerSpare.data?.machine, "spare");

  const overMain = await sw(p.laptop, "run", "echo over_main", "--zone", "core", "--on", "main", "--cores", "3", "--memory", "1", "--minutes", "1", "--read", "exit", "--env", "clean");
  assert.notEqual(overMain.code, 0, "C10 3-core run on 2-core lent main must be refused upfront");
  assert.match(overMain.err + overMain.out, /not lent for those amounts/i);

  const overSpare = await sw(p.laptop, "run", "echo over_spare", "--zone", "core", "--on", "spare", "--cores", "3", "--memory", "1", "--minutes", "1", "--read", "exit", "--env", "clean");
  assert.notEqual(overSpare.code, 0, "C10 3-core run on 2-core lent spare must be refused upfront");
  assert.match(overSpare.err + overSpare.out, /not lent for those amounts/i);

  const okMain = await swJ(p.laptop, "run", "echo ok_main", "--zone", "core", "--on", "main", "--cores", "1", "--memory", "1", "--minutes", "1", "--read", "exit", "--env", "clean");
  assert.ok(okMain.data?.lease, "C10 1-core run on lent main acquires a share-bound lease: " + okMain.err + okMain.out);
  const mainLeaseOwnerView = ((await swJ(p.a, "lease", "list")).data?.rows ?? []).find(l => l.id === okMain.data.lease);
  assert.equal(mainLeaseOwnerView?.state, "ended");
  assert.equal(mainLeaseOwnerView?.takes, undefined, "M4 other person's lease details stay redacted");
  assert.ok(okMain.data.state === "passed" || /wall: cannot enforce left/.test(okMain.data.why ?? ""));

  const okSpare = await swJ(p.laptop, "run", "echo ok_spare", "--zone", "core", "--on", "spare", "--cores", "1", "--memory", "1", "--minutes", "1", "--read", "exit", "--env", "clean");
  assert.ok(okSpare.data?.lease, "C10 1-core run on lent spare acquires a remote share-bound lease: " + okSpare.err + okSpare.out);
  assert.equal(okSpare.data?.machine, "spare");
  const spareLeaseOwnerView = ((await swJ(p.b, "lease", "list")).data?.rows ?? []).find(l => l.id === okSpare.data.lease);
  assert.equal(spareLeaseOwnerView?.state, "ended");
  assert.ok(okSpare.data.state === "passed" || /wall: cannot enforce left/.test(okSpare.data.why ?? ""));
  assert.equal(((await swJ(p.b, "lease", "list")).data?.rows ?? []).filter(l => l.state !== "ended").length, 0);

  const tMem = (await swJ(p.laptop, "task", "add", "Reader work", "--zone", "core")).data;
  const memShow = (await swJ(p.a, "dispatch", "show", tMem.id)).data;
  assert.doesNotMatch(memShow.waits?.say ?? "", /belonging or lent to its submitter/i);
  assert.match(memShow.waits?.say ?? "", /No agent program is signed in/i);

  const tPriv = (await swJ(p.laptop, "task", "add", "Reader secret", "--zone", "core", "--line", "private: yes")).data;
  const privShow = (await swJ(p.a, "dispatch", "show", tPriv.id)).data;
  assert.ok(!privShow.offers.some(o => o.machine === "spare" || o.machine === "main"));

  p.laptop.child.kill("SIGTERM");
  const offMemShow = await waitFor(async () => {
    const show = (await swJ(p.a, "dispatch", "show", tMem.id)).data;
    return /reader\.laptop is offline/i.test(show?.waits?.say ?? "") ? show : null;
  }, 20000, 200);
  assert.equal(offMemShow.waits?.for, "away");
  assert.equal(offMemShow.waits?.lasting, false);

  const tNeedSpare = (await swJ(p.a, "task", "add", "Needs spare", "--zone", "core", "--line", "on: spare")).data;
  p.b.child.kill("SIGTERM");
  const isStranded = n => n.source === "dispatch:away:spare" && Array.isArray(n.about) && n.about.includes("task/" + tNeedSpare.id);
  const strandedNotice = await waitFor(async () => {
    const notices = (await swJ(p.a, "notice", "list")).data?.rows ?? [];
    return notices.find(isStranded);
  }, 20000, 250);
  assert.ok(strandedNotice, "S101 killing spare must raise a stranded notice on main");
  assert.match(strandedNotice.title, /spare is offline/i);
  await sleep(500);
  assert.equal(((await swJ(p.a, "notice", "list")).data?.rows ?? []).filter(isStranded).length, 1);
});
