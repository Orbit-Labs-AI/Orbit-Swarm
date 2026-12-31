import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { kernel } from "../kernel.mjs";
import { pair } from "../pair.mjs";
import { trackBoard } from "../cleanup.mjs";
import { harbour } from "../../surface/harbour.mjs";
import { addTask } from "../../modules/task.mjs";
import { connectEdges, reconcile } from "../../modules/task/edges.mjs";
import { order } from "../../modules/task/graph.mjs";

const unwrap = r => (r && r.id ? r : (r && r.data ? r.data : r));

test("C11.1 C1.2 Several homes: task show hides cross-zone links, members load plans, offline cross-home cycle returns 409", { timeout: 35000 }, async () => {
  const net = await pair(0, { three: false });
  try {
    const { a, b, laptop } = net;
    for (const n of [a, b]) try { await n.client.do("setting.set", { name: "dispatch", value: "false" }); } catch {}

    // C11.1: hidden cross-zone dependency must never leak through task show, list, graph, or chain
    await a.client.do("zone.open", { id: "secret", title: "Secret Zone" });
    await b.visible("secret");
    const tSec = unwrap(await a.client.do("task.add", { title: "Classified codes", zone: "secret", done: ["ok"] }));
    const tCore = unwrap(await a.client.do("task.add", { title: "Public core task", zone: "core", done: ["ok"] }));
    await a.client.do("task.set", { id: tCore.id, line: ["after: " + tSec.id + " (secret prereq reason)"] });
    await new Promise(r => setTimeout(r, 400));

    const lapShowCore = await laptop.client.read("task", { id: tCore.id });
    const lapList = await laptop.client.read("tasks", {});
    const lapGraph = await laptop.client.read("graph", {});
    for (const payload of [lapShowCore, lapList, lapGraph]) {
      const text = JSON.stringify(payload);
      assert.equal(text.includes(tSec.id), false, "leaked secret task ID");
      assert.equal(text.includes("secret prereq"), false, "leaked secret edge reason");
    }
    assert.equal(lapShowCore.spec?.links, undefined);
    await assert.rejects(laptop.client.read("task", { id: tSec.id }), { status: 404 });
    await assert.rejects(laptop.client.read("chain", { id: tSec.id }), { status: 404 });

    // C1.2: member with work grant on core can check and load versioned plan updates over the member line
    const req = unwrap(await a.client.do("order", { text: "1. Remote plan item", zone: "core" }));
    const book1 = "# RemotePlan\n## Points\n1. Remote plan item\n## core: Core\n### rp1: Remote task 1\ncovers: 1\ndone when:\n- ok\n";
    const book2 = "# RemotePlan\n## Points\n1. Remote plan item\n## core: Core\n### rp1: Remote task 1 updated\ncovers: 1\ndone when:\n- updated ok\n";
    await b.client.do("plan.load", { book: { name: "plan.md", text: book1 }, request: req.id });
    const preview = await laptop.client.do("plan.check", { book: { name: "plan.md", text: book2 }, request: req.id });
    assert.equal(preview.errors.length, 0);
    assert.equal(preview.tasks.length, 1);
    const loaded = await laptop.client.do("plan.load", { book: { name: "plan.md", text: book2 }, request: req.id, base: 1 });
    assert.equal(loaded.version, 2);
    assert.deepEqual(loaded.diff.changed, ["rp1"]);
    const updated = await a.client.read("task", { id: "rp1" });
    assert.equal(updated.title, "Remote task 1 updated");

    // Multi-home: local edge closing a cross-home path offline is refused with 409 (no 500 or hub fault), purely local works
    await a.client.do("zone.open", { id: "zb", title: "ZoneB" });
    await b.visible("zb");
    await a.client.do("zone.move", { zone: "zb", home: "spare" });
    await new Promise(r => setTimeout(r, 700));
    const tA1 = unwrap(await a.client.do("task.add", { title: "A1", zone: "core", done: ["ok"] }));
    const tA2 = unwrap(await a.client.do("task.add", { title: "A2", zone: "core", done: ["ok"] }));
    const tB1 = unwrap(await b.client.do("task.add", { title: "B1", zone: "zb", done: ["ok"] }));
    await new Promise(r => setTimeout(r, 600));
    await a.client.do("task.set", { id: tA1.id, line: ["after: " + tB1.id + " (out)"] });
    await new Promise(r => setTimeout(r, 600));
    await b.client.do("task.set", { id: tB1.id, line: ["after: " + tA2.id + " (in)"] });
    await new Promise(r => setTimeout(r, 800));
    b.child.kill("SIGKILL");
    await new Promise(r => setTimeout(r, 500));
    await assert.rejects(
      a.client.do("task.set", { id: tA2.id, line: ["after: " + tA1.id + " (offline close)"] }),
      { status: 409, message: /wait for each other/ }
    );
    const tL1 = unwrap(await a.client.do("task.add", { title: "Local 1", zone: "core", done: ["ok"] }));
    const tL2 = unwrap(await a.client.do("task.add", { title: "Local 2", zone: "core", done: ["ok"] }));
    await a.client.do("task.set", { id: tL1.id, line: ["after: " + tL2.id + " (pure local)"] });
    const showL1 = await a.client.read("task", { id: tL1.id });
    assert.ok(showL1.needs.includes(tL2.id));
  } finally {
    await net.close();
  }
});

test("Several homes: late task hand after task give saves /tasks/T.../late-N without advancing the task", { timeout: 25000 }, async () => {
  const world = await harbour();
  const release = trackBoard(world);
  try {
    try { fs.unlinkSync(path.join(world.agents, "atlas.json")); } catch {}
    await world.swarm("set", "dispatch", "false");
    const tLate = JSON.parse(await world.swarm("task", "add", "Reassigned late hand-in", "--zone", "core", "--done", "ok", "--line", "areas: map.mjs", "--json"));
    await world.swarm("set", "dispatch", "true");
    let a1, cwd1, door1;
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      const t = await world.call("/api/task?id=" + tLate.id);
      if (t.owner) {
        const s = await world.call("/api/session?id=" + t.owner);
        const door = s?.folder && path.join(s.folder, ".door/socket");
        if (s?.state === "idle" && door && fs.existsSync(door) && s.cwd && fs.existsSync(s.cwd)) { a1 = t.owner; cwd1 = s.cwd; door1 = door; break; }
      }
      await new Promise(r => setTimeout(r, 150));
    }
    assert.ok(a1 && cwd1 && door1, "task was assigned to first agent");
    await world.swarm("set", "dispatch", "false");
    const w2 = JSON.parse(await world.swarm("agent", "start", "standby", "--zone", "core", "--role", "build", "--harness", "play", "--json"));
    fs.writeFileSync(path.join(cwd1, "map.mjs"), "// late work from " + a1 + "\n");
    execFileSync("git", ["-C", cwd1, "add", "-A"]);
    execFileSync("git", ["-C", cwd1, "-c", "user.name=Tester", "-c", "user.email=test@example.invalid", "commit", "-m", "late commit"]);
    const lateSha = execFileSync("git", ["-C", cwd1, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

    await world.swarm("task", "give", tLate.id, "@" + w2.name);
    const lateOut = execFileSync(path.resolve("bin/swarm"), ["task", "hand", tLate.id, "my late work", "--json"], {
      cwd: cwd1,
      env: { ...process.env, HOME: world.home, SWARM_ROOT: world.root, SWARM_PORT: String(world.port), SWARM_DOOR: door1 },
      encoding: "utf8",
    });
    const late = JSON.parse(lateOut);
    assert.equal(late.late, true);
    assert.match(late.kept, new RegExp("^/tasks/T" + tLate.n + "/late-\\d+/$"));
    assert.equal(late.commit, lateSha);
    assert.ok(late.bundle);
    assert.match(late.say, /kept as \/tasks\/T/);

    const show = await world.call("/api/task?id=" + tLate.id);
    assert.equal(show.state, "doing");
    assert.equal(show.owner, w2.name);
    const entry = show.files.find(f => f.place?.includes(`/tasks/T${tLate.n}/late-`));
    assert.ok(entry, "late entry attached to task files");
    const doc = await world.call("/api/artifact?what=A" + entry.id);
    assert.ok(doc.text.includes(lateSha));
    assert.ok(doc.text.includes("my late work"));
  } finally {
    release();
    await world.stop();
  }
});

test("Several homes: 30s dependency review expiry cannot write edge_ok and lost confirmation stays idempotent", async t => {
  const hub = kernel(t);
  let steady = 1000;
  hub.clock.steady = () => steady;
  const homes = { core: "a", zb: "b" };
  hub.live.helm = {
    id: "a",
    lead: () => "a",
    homeOf: key => homes[key.slice(5)] ?? "a",
    async propose(fn) {
      steady += 30000; // simulate 30s lock expiry before leader commit runs
      return hub.tx(fn);
    },
  };
  hub.tables.zone.add({ id: "zb", title: "ZB", state: "open", opened: 1 });
  const t1 = hub.tx(() => {
    hub.tables.task.add({ id: "core-1", number: 98, zone: "core", kind: "build", title: "A1", state: "ready", created: 1, changed: 1 });
    return hub.tables.task.get("core-1");
  });
  const t2 = hub.tx(() => {
    hub.tables.task.add({ id: "zb-1", number: 99, zone: "zb", kind: "build", title: "B1", state: "ready", created: 1, changed: 1 });
    return hub.tables.task.get("zb-1");
  });
  hub.tx(() => connectEdges(hub, [{ task: t1.id, needs: t2.id, why: "cross" }]));
  const asked = hub.store.get("SELECT * FROM edge WHERE task=? AND needs=?", t1.id, t2.id);
  assert.equal(asked.state, "asked");
  hub.store.run("INSERT INTO edge_need(needs,task,zone,at,request) VALUES(?,?,?,?,?)", t2.id, t1.id, "zb", 1, asked.request);

  // Expired review must not commit edge_ok or crash reconcile
  await reconcile(hub);
  assert.equal(hub.store.get("SELECT * FROM edge_ok WHERE task=? AND needs=?", t1.id, t2.id), undefined);
  assert.equal(hub.store.get("SELECT state FROM edge WHERE task=? AND needs=?", t1.id, t2.id).state, "asked");

  // Fresh proposal commits once; re-running reconcile after a lost confirmation does not duplicate or alter decision
  let writes = 0;
  hub.live.helm.propose = async fn => {
    steady += 50;
    return hub.tx(() => { writes++; return fn(); });
  };
  await reconcile(hub);
  const okRow = hub.store.get("SELECT * FROM edge_ok WHERE task=? AND needs=?", t1.id, t2.id);
  assert.equal(okRow.decided, "yes");
  assert.equal(writes, 1);
  // Simulate lost confirmation (edge_ok committed, edge still asked) -> reconcile marks valid without re-proposing
  await reconcile(hub);
  assert.equal(writes, 1);
  assert.equal(hub.store.get("SELECT state FROM edge WHERE task=? AND needs=?", t1.id, t2.id).state, "valid");

  // Real 3-hub reparenting + cross-home edge + partition fuzz over connectEdges/reconcile preserves acyclicity
  const fuzzHubs = ["h1", "h2", "h3"].map(id => {
    const h = kernel(t);
    h.tables.zone.add({ id: "z2", title: "Z2", state: "open", opened: 1 });
    h.tables.zone.add({ id: "z3", title: "Z3", state: "open", opened: 1 });
    const hMap = { core: "h1", z2: "h2", z3: "h3" };
    h.live.helm = { id, lead: () => "h1", homeOf: k => hMap[k.slice(5)] ?? "h1", propose: fn => h.tx(fn) };
    return h;
  });
  const zones = ["core", "z2", "z3"];
  const taskIds = [];
  for (let i = 0; i < 6; i++) {
    const id = "f-" + i, zone = zones[i % 3];
    taskIds.push({ id, zone, home: i % 3 });
    for (const h of fuzzHubs) h.tables.task.add({ id, number: 200 + i, zone, kind: "build", title: id, state: "ready", created: 1, changed: 1 });
  }
  const sync = (only = [0, 1, 2]) => {
    for (const src of only) {
      const edges = fuzzHubs[src].store.all("SELECT * FROM edge");
      const needs = fuzzHubs[src].store.all("SELECT * FROM edge_need");
      const oks = fuzzHubs[src].store.all("SELECT * FROM edge_ok");
      const parents = fuzzHubs[src].store.all("SELECT id, parent FROM task WHERE id LIKE 'f-%'");
      for (const dst of only) if (dst !== src) fuzzHubs[dst].tx(() => {
        for (const p of parents) if (taskIds.find(x => x.id === p.id).home === src)
          fuzzHubs[dst].store.run("UPDATE task SET parent=? WHERE id=?", p.parent, p.id);
        for (const e of edges) if (taskIds.find(x => x.id === e.task)?.home === src)
          fuzzHubs[dst].store.run("INSERT OR REPLACE INTO edge(task,needs,why,state,request) VALUES(?,?,?,?,?)", e.task, e.needs, e.why, e.state, e.request);
        for (const m of needs) if (zones.indexOf(m.zone) === src)
          fuzzHubs[dst].store.run("INSERT OR REPLACE INTO edge_need(needs,task,zone,at,request) VALUES(?,?,?,?,?)", m.needs, m.task, m.zone, m.at, m.request);
        for (const o of oks) if (src === 0)
          fuzzHubs[dst].store.run("INSERT OR REPLACE INTO edge_ok(task,needs,decided,at,request) VALUES(?,?,?,?,?)", o.task, o.needs, o.decided, o.at, o.request);
      });
    }
  };
  let seed = 424242;
  const pick = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
  for (let step = 0; step < 35; step++) {
    const u = taskIds[pick(taskIds.length)], v = taskIds[pick(taskIds.length)];
    if (u.id !== v.id) {
      try { fuzzHubs[u.home].tx(() => connectEdges(fuzzHubs[u.home], [{ task: u.id, needs: v.id, why: "s" + step }])); }
      catch (e) { assert.equal(e.status, 409); }
    }
    const partition = step % 5 === 0 ? [0, 1] : [0, 1, 2];
    sync(partition);
    for (const idx of partition) await reconcile(fuzzHubs[idx]);
    sync(partition);
    for (const idx of partition) await reconcile(fuzzHubs[idx]);
  }
  sync([0, 1, 2]);
  for (const h of fuzzHubs) await reconcile(h);
  sync([0, 1, 2]);
  for (const h of fuzzHubs) await reconcile(h);
  const finalGraph = fuzzHubs[0].store.all(`SELECT t.id, t.parent,
    (SELECT json_group_array(e.needs) FROM edge e WHERE e.task=t.id AND e.state='valid') AS needs
    FROM task t WHERE t.id LIKE 'f-%'`).map(r => ({ ...r, needs: JSON.parse(r.needs) }));
  assert.equal(order(finalGraph).circle, undefined, "merged 3-hub graph must be acyclic");
});

async function waitAssigned(world, taskId, { notOwner, timeout = 12000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const t = await world.call("/api/task?id=" + taskId);
    if (t.owner && t.owner !== notOwner) {
      const s = await world.call("/api/session?id=" + t.owner);
      const door = s?.folder && path.join(s.folder, ".door/socket");
      if (door && fs.existsSync(door) && (!t.branch || (s.cwd && fs.existsSync(s.cwd)))) {
        return { task: t, session: s, owner: t.owner, cwd: s.cwd, door };
      }
    }
    await new Promise(r => setTimeout(r, 120));
  }
  throw new Error("timed out waiting for assignment of " + taskId);
}

test("F2.1: task hold/free keeps author and branch, task give transfers WIP snapshot, program claims and receives transfers", { timeout: 25000 }, async () => {
  const world = await harbour();
  const release = trackBoard(world);
  try {
    await world.swarm("set", "dispatch", "false");
    const t1 = JSON.parse(await world.swarm("task", "add", "Hold free and give", "--zone", "core", "--done", "ok", "--line", "areas: map.mjs", "--json"));
    const w1 = JSON.parse(await world.swarm("agent", "start", "standby w1", "--zone", "core", "--name", "w1", "--role", "build", "--harness", "play", "--json"));
    const w2 = JSON.parse(await world.swarm("agent", "start", "standby w2", "--zone", "core", "--name", "w2", "--role", "build", "--harness", "play", "--json"));
    await world.swarm("set", "dispatch", "true");
    const a1 = await waitAssigned(world, t1.id);
    await world.swarm("set", "dispatch", "false");

    // Unauthorized worker cannot hold, give, or drop another author's task
    const sW1 = await world.call("/api/session?id=" + w1.name);
    const doorW1 = path.join(sW1.folder, ".door/socket");
    for (const cmd of [["task", "hold", t1.id, "nope"], ["task", "give", t1.id, "@" + w1.name], ["task", "drop", t1.id, "nope"]]) {
      assert.throws(() => execFileSync(path.resolve("bin/swarm"), cmd, {
        env: { ...process.env, HOME: world.home, SWARM_ROOT: world.root, SWARM_PORT: String(world.port), SWARM_DOOR: doorW1 },
        stdio: "pipe",
      }));
    }
    const unchanged = await world.call("/api/task?id=" + t1.id);
    assert.equal(unchanged.state, "doing");
    assert.equal(unchanged.owner, a1.owner);

    // Owner hold records a human pause without mutating task state; free lifts it and keeps author and branch
    await world.swarm("task", "hold", t1.id, "pause f2");
    const held = await world.call("/api/task?id=" + t1.id);
    assert.equal(held.state, "doing");
    assert.equal(held.paused, true);
    assert.equal(held.owner, a1.owner);
    await world.swarm("task", "free", t1.id);
    const freed = await world.call("/api/task?id=" + t1.id);
    assert.equal(freed.state, "doing");
    assert.equal(Boolean(freed.paused), false);
    assert.equal(freed.owner, a1.owner);
    assert.equal(freed.branch, a1.task.branch);

    // task give saves half-done work so the next agent starts with it
    fs.writeFileSync(path.join(a1.cwd, "map.mjs"), "// half-done f2\n");
    await world.swarm("task", "give", t1.id, "@" + w2.name);
    const afterGive = await world.call("/api/task?id=" + t1.id);
    assert.equal(afterGive.owner, w2.name);
    assert.ok(afterGive.saved, "task give must record half-done snapshot");
    const deadline = Date.now() + 8000;
    let w2Cwd;
    while (Date.now() < deadline) {
      const s2 = await world.call("/api/session?id=" + w2.name);
      if (s2?.cwd && fs.existsSync(path.join(s2.cwd, "map.mjs")) && fs.readFileSync(path.join(s2.cwd, "map.mjs"), "utf8").includes("half-done f2")) {
        w2Cwd = s2.cwd;
        break;
      }
      await new Promise(r => setTimeout(r, 120));
    }
    assert.ok(w2Cwd, "transferred agent received uncommitted WIP from snapshot");

    // Program with right: work can call task take and receive task give without HTTP 500 LEDGER_CONFLICT
    const prog = JSON.parse(await world.swarm("program", "add", "botwork", "--zone", "core", "--right", "work", "--json"));
    const tProg1 = JSON.parse(await world.swarm("task", "add", "Program take", "--zone", "core", "--done", "ok", "--json"));
    const tProg2 = JSON.parse(await world.swarm("task", "add", "Program give", "--zone", "core", "--done", "ok", "--json"));
    execFileSync(path.resolve("bin/swarm"), ["task", "take", tProg1.id, "--json"], {
      env: { ...process.env, HOME: world.home, SWARM_ROOT: world.root, SWARM_PORT: String(world.port), SWARM_DOOR: prog.door },
      stdio: "pipe",
    });
    assert.equal((await world.call("/api/task?id=" + tProg1.id)).owner, "botwork");
    assert.equal((await world.call("/api/task?id=" + tProg1.id)).state, "doing");
    await world.swarm("task", "give", tProg2.id, "@botwork");
    assert.equal((await world.call("/api/task?id=" + tProg2.id)).owner, "botwork");

    // Drop cleans up
    await world.swarm("task", "drop", t1.id, "done testing");
    assert.equal((await world.call("/api/task?id=" + t1.id)).state, "dropped");
  } finally {
    release();
    await world.stop();
  }
});

test("S11: agent close, SIGKILL, and >50 MB snapshots preserve half-done work while excluding ignored files and secrets", { timeout: 25000 }, async () => {
  const world = await harbour();
  const release = trackBoard(world);
  try {
    try { fs.unlinkSync(path.join(world.agents, "atlas.json")); } catch {}
    await world.swarm("set", "dispatch", "false");
    const dbName = fs.readdirSync(path.join(world.root, "state")).find(f => f.endsWith(".db") || f.endsWith(".sqlite"));
    const db = new DatabaseSync(path.join(world.root, "state", dbName), { readOnly: true });
    try {
      // Create a repo with .gitignore on zone lab
      await world.swarm("zone", "open", "lab", "Lab");
      const repoDir = path.join(world.dir, "lab-repo");
      fs.mkdirSync(repoDir, { recursive: true });
      execFileSync("git", ["-C", repoDir, "init", "-qb", "main"]);
      execFileSync("git", ["-C", repoDir, "config", "user.name", "Tester"]);
      execFileSync("git", ["-C", repoDir, "config", "user.email", "t@example.com"]);
      fs.writeFileSync(path.join(repoDir, ".gitignore"), "ignored.log\n");
      fs.writeFileSync(path.join(repoDir, "work.txt"), "initial\n");
      execFileSync("git", ["-C", repoDir, "add", "-A"]);
      execFileSync("git", ["-C", repoDir, "commit", "-qm", "init"]);
      await world.swarm("repo", "set", "lab", "--path", repoDir, "--base", "main", "--into", "main");

      // 1) agent close saves tracked + untracked edits, excludes .gitignore and .env, next agent resumes with WIP commit
      const tClose = JSON.parse(await world.swarm("task", "add", "Close snapshot", "--zone", "lab", "--done", "ok", "--line", "areas: work.txt", "--json"));
      await world.swarm("set", "dispatch", "true");
      const a1 = await waitAssigned(world, tClose.id);
      await world.swarm("set", "dispatch", "false");
      for (let i = 0; i < 60; i++) {
        const cur = await world.call("/api/session?id=" + a1.owner);
        if (cur && !["starting", "working"].includes(cur.state)) break;
        await new Promise(r => setTimeout(r, 100));
      }
      fs.writeFileSync(path.join(a1.cwd, "work.txt"), "half-done from agent 1\n");
      fs.writeFileSync(path.join(a1.cwd, "extra.txt"), "untracked wip\n");
      fs.writeFileSync(path.join(a1.cwd, "ignored.log"), "MUST NOT BE SENT\n");
      fs.writeFileSync(path.join(a1.cwd, ".env"), "OPENAI_API_KEY=sk-proj-1234567890abcdefghijklmnop\n");
      await world.swarm("agent", "close", a1.owner);
      const afterClose = await world.call("/api/task?id=" + tClose.id);
      assert.ok(afterClose.saved, "agent close must save snapshot");
      assert.equal(afterClose.state, "ready");

      await world.swarm("set", "dispatch", "true");
      const a2 = await waitAssigned(world, tClose.id, { notOwner: a1.owner });
      await world.swarm("set", "dispatch", "false");
      assert.equal(fs.readFileSync(path.join(a2.cwd, "work.txt"), "utf8").trim(), "half-done from agent 1");
      assert.equal(fs.readFileSync(path.join(a2.cwd, "extra.txt"), "utf8").trim(), "untracked wip");
      assert.equal(fs.existsSync(path.join(a2.cwd, "ignored.log")), false, "ignored file must not be transferred");
      assert.equal(fs.existsSync(path.join(a2.cwd, ".env")), false, "credential file must not be transferred");
      const status2 = execFileSync("git", ["-C", a2.cwd, "status", "--porcelain"], { encoding: "utf8" }).trim();
      assert.equal(status2, "", "resumed worktree must have a clean working tree with WIP committed");
      const log2 = execFileSync("git", ["-C", a2.cwd, "log", "-n", "2", "--format=%s"], { encoding: "utf8" }).trim().split("\n");
      assert.equal(log2[0], "Unfinished work from round 1", "resumed branch must start with WIP commit");
      assert.equal(log2[1], "init");
      assert.equal(execFileSync("git", ["-C", a2.cwd, "show", "HEAD:work.txt"], { encoding: "utf8" }).trim(), "half-done from agent 1");
      assert.equal(execFileSync("git", ["-C", a2.cwd, "show", "HEAD:extra.txt"], { encoding: "utf8" }).trim(), "untracked wip");

      // 2) SIGKILL of shift wrapper process saves half-done work and restarts shift 2 immediately (Book 15 §8)
      const tKill = JSON.parse(await world.swarm("task", "add", "Kill snapshot", "--zone", "core", "--done", "ok", "--line", "areas: map.mjs", "--json"));
      await world.swarm("set", "dispatch", "true");
      const aK = await waitAssigned(world, tKill.id);
      await new Promise(r => setTimeout(r, 400));
      fs.writeFileSync(path.join(aK.cwd, "map.mjs"), "export const beforeKill = 1;\n");
      const sh = db.prepare("SELECT n, pid FROM shift WHERE session=? ORDER BY n DESC LIMIT 1").get(aK.owner);
      assert.ok(sh?.pid);
      process.kill(sh.pid, "SIGKILL");
      let savedAfterKill, nextShift;
      for (let i = 0; i < 40; i++) {
        const cur = await world.call("/api/task?id=" + tKill.id);
        const latest = db.prepare("SELECT n, pid, ended FROM shift WHERE session=? ORDER BY n DESC LIMIT 1").get(aK.owner);
        if (cur.saved) savedAfterKill = cur;
        if (latest && latest.n > sh.n && latest.pid && latest.pid !== sh.pid) nextShift = latest;
        if (savedAfterKill && nextShift) break;
        await new Promise(r => setTimeout(r, 150));
      }
      assert.ok(savedAfterKill?.saved, "SIGKILL must trigger snapshot save");
      assert.ok(nextShift?.n > sh.n && nextShift.pid !== sh.pid, "single SIGKILL must relaunch a fresh shift immediately");
      const killRefs = execFileSync("git", ["-C", aK.cwd, "for-each-ref", "refs/swarm/save/"], { encoding: "utf8" }).trim();
      assert.ok(killRefs.includes("refs/swarm/save/" + tKill.id), "local save ref created on SIGKILL");

      // 3) Oversized >50 MB snapshot keeps local ref, leaves saved unset, and logs undelivered warning
      await world.swarm("set", "dispatch", "false");
      await world.swarm("zone", "open", "labbig", "LabBig");
      const bigRepo = path.join(world.dir, "big-repo");
      fs.mkdirSync(bigRepo, { recursive: true });
      execFileSync("git", ["-C", bigRepo, "init", "-qb", "main"]);
      execFileSync("git", ["-C", bigRepo, "config", "user.name", "Tester"]);
      execFileSync("git", ["-C", bigRepo, "config", "user.email", "t@example.com"]);
      fs.writeFileSync(path.join(bigRepo, "small.txt"), "base\n");
      execFileSync("git", ["-C", bigRepo, "add", "-A"]);
      execFileSync("git", ["-C", bigRepo, "commit", "-qm", "init"]);
      await world.swarm("repo", "set", "labbig", "--path", bigRepo, "--base", "main", "--into", "main");
      const tBig = JSON.parse(await world.swarm("task", "add", "Oversized snapshot", "--zone", "labbig", "--done", "ok", "--line", "areas: small.txt", "--json"));
      await world.swarm("set", "dispatch", "true");
      const aBig = await waitAssigned(world, tBig.id);
      await world.swarm("set", "dispatch", "false");
      const fd = fs.openSync(path.join(aBig.cwd, "huge.bin"), "w");
      const chunk = Buffer.alloc(1024 * 1024);
      for (let i = 0; i < 55; i++) {
        for (let j = 0; j < chunk.length; j += 4) chunk.writeUInt32LE((i * 1664525 + j * 1013904223) >>> 0, j);
        fs.writeSync(fd, chunk);
      }
      fs.closeSync(fd);
      await world.swarm("agent", "close", aBig.owner);
      const bigAfter = await world.call("/api/task?id=" + tBig.id);
      assert.equal(bigAfter.saved, undefined, "oversized bundle must not claim delivered handover");
      const bigRefs = execFileSync("git", ["-C", aBig.cwd, "for-each-ref", "refs/swarm/save/"], { encoding: "utf8" }).trim();
      assert.ok(bigRefs.includes("refs/swarm/save/" + tBig.id), "local snapshot ref must be kept on oversized bundle");
      const bigEvents = db.prepare("SELECT kind,data FROM event WHERE ref=? AND kind='task.saved' ORDER BY rowid DESC LIMIT 3").all("task/" + tBig.id);
      assert.ok(bigEvents.length >= 1);
      const evData = JSON.parse(bigEvents[0].data);
      assert.equal(evData.delivered, false);
      assert.match(evData.why, /too large to transfer; local snapshot kept/);
    } finally {
      db.close();
    }
  } finally {
    release();
    await world.stop();
  }
});
test("C2.2 C3.1 F3.1 C7.1 C13.1 C6.1: plan line numbers, point deferral reasons, fix max, tag stats, and model validation", { timeout: 20000 }, async () => {
  const world = await harbour();
  const release = trackBoard(world);
  const sw = async (...a) => JSON.parse(await world.swarm(...a, "--json"));
  try {
    await world.swarm("set", "dispatch", "false");
    await sw("zone", "open", "lab", "Lab");

    // C2.2 / C3.1: bad.md emits 5 hints (1 error + 4 advice), each with line numbers in text and JSON, without mutating board
    const reqBad = await sw("order", "1. Explain the change\n2. Prove the speed", "--zone", "lab");
    const beforeCount = (await sw("task", "list", "--zone", "lab", "--all")).rows.length;
    const badPath = path.resolve("test/books/bad.md");
    const runExit2 = async (...a) => {
      try { await world.swarm(...a); assert.fail("expected plan check exit 2"); }
      catch (err) { assert.equal(err.code, 2, err.stderr || err.message); return err.stdout; }
    };
    const badText = await runExit2("plan", "check", badPath, "--request", reqBad.id);
    const badJson = JSON.parse(await runExit2("plan", "check", badPath, "--request", reqBad.id, "--json"));
    assert.equal(badJson.errors.length, 1);
    assert.equal(badJson.advice.length, 4);
    for (const hint of [...badJson.errors, ...badJson.advice]) {
      assert.match(hint, /line \d+/, "every bad.md hint must carry a line number: " + hint);
      assert.ok(badText.includes(hint), "text output must match JSON hint: " + hint);
    }
    assert.equal((await sw("task", "list", "--zone", "lab", "--all")).rows.length, beforeCount);

    // F3.1: (later: ...) on both sub-point and top-level point persists mark & why while staying unapproved ("new")
    const reqF3 = await sw("order", "1. One\n2. Two\n  2.1. SubA\n  2.2. SubB\n3. Three", "--zone", "lab");
    const f3Book = path.join(world.dir, "f3.md");
    fs.writeFileSync(f3Book, [
      "# F3Check", "## Points",
      "1. One", "2. Two", "2.1. SubA", "2.2. SubB (later: sub deferred)", "3. Three (later: top deferred)",
      "## lab: Lab",
      "### t1: Cover active", "covers: 1, 2, 2.1", "done when:", "- ok",
    ].join("\n") + "\n");
    await sw("plan", "load", f3Book, "--request", reqF3.id);
    const pts = await sw("point", "list", reqF3.id);
    const p22 = pts.find(p => p.n === "2.2"), p3 = pts.find(p => p.n === "3");
    assert.equal(p22?.mark, "later");
    assert.equal(p22?.why, "sub deferred");
    assert.equal(p22?.state, "new");
    assert.equal(p3?.mark, "later");
    assert.equal(p3?.why, "top deferred");
    assert.equal(p3?.state, "new");

    // C7.1 / C13.1: base: fix caps most at 3; custom tag counts in both stats progress & open --by tag
    const writeJson = (name, obj) => { const p = path.join(world.dir, name); fs.writeFileSync(p, JSON.stringify(obj)); return p; };
    const wideFile = writeJson("widefix.json", {
      board: "task", id: "widefix", base: "fix", title: "Wide fix", zh: "宽修复",
      about: "Tries to widen fix rounds.", differs: "Allows 10 rounds.", rules: { most: 10 },
    });
    await assert.rejects(() => world.swarm("type", "add", wideFile, "--zone", "lab"), /is above 3, the most that fix allows/);
    const secFile = writeJson("secfix.json", {
      board: "task", id: "secfix", base: "fix", title: "Sec fix", zh: "安全修复",
      about: "Security fix.", differs: "At most 2 rounds.", rules: { most: 2 },
    });
    await sw("type", "add", secFile, "--zone", "lab");
    const secWideFile = writeJson("secwide.json", {
      board: "task", id: "secwide", base: "lab:secfix", title: "Sec wide", zh: "宽安全",
      about: "Wider than secfix.", differs: "3 rounds.", rules: { most: 3 },
    });
    await assert.rejects(() => world.swarm("type", "add", secWideFile, "--zone", "lab"), /is above 2, the most that (?:lab:)?secfix allows/);

    const tagFile = writeJson("perf-lab.json", {
      board: "tag", id: "perf-lab", base: "optimization", title: "Perf lab", zh: "性能实验",
      about: "Lab benchmarks.", differs: "Tracks lab perf work.",
    });
    await sw("type", "add", tagFile, "--zone", "lab");
    await sw("task", "add", "Tagged work", "--zone", "lab", "--tags", "lab:perf-lab", "--done", "ok");
    for (const figName of ["progress", "open"]) {
      const st = await sw("stats", "show", figName, "--zone", "lab", "--by", "tag");
      const fig = st.figures?.[0];
      assert.notEqual(fig?.split, false, figName + " --by tag must support tag split");
      assert.equal(st.split?.by, "tag", figName + " must return tag split header");
      const keys = [...(st.split?.keys ?? []), ...(fig?.parts ?? []).map(p => p.key), ...(fig?.lines ?? []).map(l => l.key)];
      assert.ok(keys.includes("lab:perf-lab"), figName + " must count custom tag");
      assert.ok(keys.includes("optimization"), figName + " must count ancestor tag");
    }

    // C6.1: task add & plan check accept catalog aliases, concrete model IDs, and live harness offers while rejecting unknown models
    for (const m of ["play", "play-review", "opus", "claude-opus-4-6", "gpt-5.4"]) {
      const added = await sw("task", "add", "Model " + m, "--zone", "lab", "--done", "ok", "--line", "model: " + m);
      assert.ok(added.id, "task add must accept model " + m);
    }
    await assert.rejects(() => world.swarm("task", "add", "Bad model", "--zone", "lab", "--done", "ok", "--line", "model: nonexistent-xyz"), /unknown model/);
    const tOpus = await sw("task", "add", "Needs opus", "--zone", "lab", "--done", "ok", "--line", "model: opus");
    const dispOpus = await sw("dispatch", "show", tOpus.id);
    assert.equal(dispOpus.waits?.for, "model");
    assert.ok(dispOpus.offers.every(o => o.blocked?.for === "model"), "model: opus must never fall back to play");

    const reqMod = await sw("order", "1. Model book", "--zone", "lab");
    const modBook = path.join(world.dir, "mod.md");
    fs.writeFileSync(modBook, [
      "# ModBook", "## Points", "1. Model book", "## lab: Lab",
      "### m1: Live play", "model: play", "covers: 1", "done when:", "- ok",
      "### m2: Concrete Claude", "model: claude-opus-4-6", "covers: 1", "done when:", "- ok",
      "### m3: Catalog opus", "model: opus", "covers: 1", "done when:", "- ok",
    ].join("\n") + "\n");
    const modCheck = await sw("plan", "check", modBook, "--request", reqMod.id);
    assert.deepEqual(modCheck.errors, [], "valid catalog, concrete, and live models must pass plan check");

    const badModBook = path.join(world.dir, "badmod.md");
    fs.writeFileSync(badModBook, [
      "# BadMod", "## Points", "1. Model book", "## lab: Lab",
      "### m1: Bogus", "model: nonexistent-xyz", "covers: 1", "done when:", "- ok",
    ].join("\n") + "\n");
    const badModCheck = JSON.parse(await runExit2("plan", "check", badModBook, "--request", reqMod.id, "--json"));
    assert.ok(badModCheck.errors.some(e => /line \d+.*there is no model nonexistent-xyz/.test(e)));
  } finally {
    release();
    await world.stop();
  }
});

test("C6.3 S10: order dollar budget blocks dispatch, idle tiny budgets apply else hold/drop and resume on raise, 10 parallel claims enforce cap", { timeout: 20000 }, async () => {
  const world = await harbour();
  const release = trackBoard(world);
  const sw = async (...a) => JSON.parse(await world.swarm(...a, "--json"));
  const wait = async (fn, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const r = await fn();
      if (r) return r;
      await new Promise(r => setTimeout(r, 120));
    }
    return null;
  };
  try {
    try { fs.unlinkSync(path.join(world.agents, "atlas.json")); } catch {}
    await world.swarm("set", "dispatch", "false");
    await sw("price", "set", "play", "--input", "50000", "--read", "0", "--write", "0", "--output", "50000", "--since", "2026-01-01", "test high");
    await sw("price", "set", "play-review", "--input", "50000", "--read", "0", "--write", "0", "--output", "50000", "--since", "2026-01-01", "test high");

    // 1) order --budget "$1" blocks dispatch of child ta under high price
    await sw("zone", "open", "bud", "Bud");
    const reqBud = await sw("order", "1. Task A\n2. Task B", "--zone", "bud", "--budget", "$1");
    const budBook = path.join(world.dir, "bud.md");
    fs.writeFileSync(budBook, [
      "# Bud", "## Points", "1. Task A", "2. Task B", "## bud: Bud",
      "### ta: First", "covers: 1", "done when:", "- ok",
      "### tb: Second", "after: ta (seq)", "covers: 2", "done when:", "- ok",
    ].join("\n") + "\n");
    await sw("plan", "load", budBook, "--request", reqBud.id);
    const budRows = (await sw("task", "list", "--zone", "bud", "--all")).rows.filter(r => r.request === reqBud.id);
    const ta = budRows.find(r => r.key === "ta");
    const dispTa = await sw("dispatch", "show", ta.id);
    assert.equal(dispTa.waits?.for, "budget");
    assert.ok(dispTa.offers.every(o => o.blocked?.for === "budget"), "order --budget must block offers exceeding $1");

    // 2) Idle budget exhaustion ($0.001) applies else: hold and else: drop; raising budget releases held task
    await sw("zone", "open", "bud2", "Bud2");
    const tHold = await sw("task", "add", "Tiny hold", "--zone", "bud2", "--done", "ok", "--line", "budget: $0.001", "--line", "else: hold");
    const tDrop = await sw("task", "add", "Tiny drop", "--zone", "bud2", "--done", "ok", "--line", "budget: $0.001", "--line", "else: drop");
    await world.swarm("set", "dispatch", "true");
    const settled = await wait(async () => {
      const h = await world.call("/api/task?id=" + tHold.id);
      const d = await world.call("/api/task?id=" + tDrop.id);
      return h.state === "held" && d.state === "dropped" ? { h, d } : null;
    });
    await world.swarm("set", "dispatch", "false");
    assert.equal(settled?.h.state, "held");
    assert.equal(settled?.h.lacks, "budget");
    assert.equal(settled?.d.state, "dropped");
    assert.equal((await world.call("/api/task?id=" + ta.id)).owner ?? null, null, "ta must remain unassigned under $1 budget");

    await sw("task", "set", tHold.id, "--line", "budget: $50");
    const afterRaise = await world.call("/api/task?id=" + tHold.id);
    assert.equal(afterRaise.state, "ready");
    assert.equal(afterRaise.lacks ?? null, null);

    // 3) 10 simultaneous task take claims under a $2 request cap admit only what fits (~$0.60/task -> 2 of 10)
    await sw("price", "set", "play", "--input", "1", "--read", "0", "--write", "0", "--output", "1", "--since", "2026-01-02", "test low");
    await sw("zone", "open", "race10", "Race10");
    const req10 = await sw("order", "1. Race ten", "--zone", "race10", "--budget", "$2");
    const r10Lines = ["# Race10", "## Points", "1. Race ten", "## race10: Race10"];
    for (let i = 1; i <= 10; i++) r10Lines.push(`### r${i}: Task ${i}`, "covers: 1", "done when:", "- ok");
    const r10Book = path.join(world.dir, "r10.md");
    fs.writeFileSync(r10Book, r10Lines.join("\n") + "\n");
    await sw("plan", "load", r10Book, "--request", req10.id);
    const r10Rows = (await sw("task", "list", "--zone", "race10", "--all")).rows.filter(r => r.request === req10.id);
    const agents = await Promise.all(Array.from({ length: 10 }, async (_, i) => {
      const name = "ag" + i;
      const adir = path.join(world.agents, name);
      fs.mkdirSync(adir, { recursive: true });
      fs.writeFileSync(path.join(adir, "story.json"), "[]");
      await sw("agent", "start", "standby " + name, "--zone", "race10", "--name", name, "--role", "build", "--harness", "play", "--model", "play");
      const door = path.join(adir, ".door/socket");
      assert.ok(await wait(() => fs.existsSync(door), 6000), "door ready for " + name);
      return { name, door };
    }));
    const race = await Promise.all(r10Rows.map((t, i) => new Promise(resolve => {
      execFile(process.execPath, [path.resolve("bin/swarm"), "task", "take", t.id, "--json"], {
        env: { ...world.env, SWARM_DOOR: agents[i].door }, timeout: 10000,
      }, (err, stdout, stderr) => resolve({ ok: !err, out: stdout, err: stderr }));
    })));
    const okCount = race.filter(r => r.ok).length;
    assert.ok(okCount >= 1 && okCount <= 3, "only tasks fitting inside $2 cap may succeed, got " + okCount);
    assert.equal(race.filter(r => !r.ok).length, 10 - okCount);
  } finally {
    release();
    await world.stop();
  }
});

test("C6.3 S10: 80% budget warning notice, 100% exhaustion spend notice + block, and budget raise resumption", { timeout: 20000 }, async () => {
  const world = await harbour();
  const release = trackBoard(world);
  const sw = async (...a) => JSON.parse(await world.swarm(...a, "--json"));
  const wait = async (fn, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const r = await fn();
      if (r) return r;
      await new Promise(r => setTimeout(r, 120));
    }
    return null;
  };
  try {
    try { fs.unlinkSync(path.join(world.agents, "atlas.json")); } catch {}
    await world.swarm("set", "dispatch", "false");
    await sw("price", "set", "play", "--input", "1", "--read", "0", "--write", "0", "--output", "1", "--since", "2026-01-01", "test");
    await sw("price", "set", "play-review", "--input", "1", "--read", "0", "--write", "0", "--output", "1", "--since", "2026-01-01", "test");
    await sw("zone", "open", "tokz", "TokZ");
    const reqTok = await sw("order", "1. Tok A\n2. Tok B", "--zone", "tokz", "--budget", "20 tokens");
    const bTok = path.join(world.dir, "btok.md");
    fs.writeFileSync(bTok, [
      "# TokBud", "## Points", "1. Tok A", "2. Tok B", "## tokz: TokZ",
      "### ta: First", "covers: 1", "done when:", "- ok",
      "### tb: Second", "covers: 2", "done when:", "- ok",
    ].join("\n") + "\n");
    await sw("plan", "load", bTok, "--request", reqTok.id);
    const rows = (await sw("task", "list", "--zone", "tokz", "--all")).rows.filter(r => r.request === reqTok.id);
    const ta = rows.find(r => r.key === "ta"), tb = rows.find(r => r.key === "tb");

    // Hold tb so ta runs Turn 1 alone (16 / 20 tokens = 80%)
    await sw("task", "hold", tb.id, "wait");
    await world.swarm("set", "dispatch", "true");
    const aTa = await waitAssigned(world, ta.id);
    await wait(async () => (await world.call("/api/session?id=" + aTa.owner)).state === "idle");

    const t1Notices = await wait(async () => {
      const list = ((await world.call("/api/notices")).rows ?? []).filter(n => n.zone === "tokz");
      return list.length ? list : null;
    });
    assert.ok(t1Notices?.some(n => n.type === "news" && /80%/.test(n.title)), "80% turn must emit an informational news notice");
    assert.equal(t1Notices?.some(n => n.type === "spend"), false, "80% warning must not raise a spend notice");

    // Turn 2 burns another 16 tokens (32 / 20 = 160%) -> spend notice raised, spend-near expired, freed tb blocked
    await world.swarm("agent", "go", aTa.owner, "--say", "do turn 2");
    const t2Spend = await wait(async () => {
      const list = ((await world.call("/api/notices")).rows ?? []).filter(n => n.zone === "tokz");
      return list.find(n => n.type === "spend") ? list : null;
    });
    assert.ok(t2Spend?.some(n => n.type === "spend"), "exhausting token cap must raise spend notice");
    assert.equal(t2Spend?.some(n => n.type === "news" && n.state === "open"), false, "80% warning expires on full spend");

    await world.swarm("task", "free", tb.id);
    const tbBlocked = await wait(async () => {
      const t = await world.call("/api/task?id=" + tb.id);
      return ["ready", "waiting"].includes(t.state) && t.lacks === "budget" ? t : null;
    });
    assert.ok(tbBlocked, "tb must stay ready with lacks: budget while token cap is exhausted");
    assert.equal(tbBlocked.owner ?? null, null);

    // Raising budget to 5000 tokens unblocks and assigns tb
    await sw("task", "set", reqTok.id, "--line", "budget: 5000 tokens");
    const aTb = await waitAssigned(world, tb.id, { timeout: 8000 });
    assert.ok(aTb.owner, "raising budget must let tb start");
    assert.equal(aTb.task.state, "doing");
  } finally {
    release();
    await world.stop();
  }
});

