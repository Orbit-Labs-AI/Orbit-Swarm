// End-to-end tutorial walk for README + docs/guide/start.{md,zh-CN.md} & answer.{md,zh-CN.md} §§1-3 on a fresh swarm demo board.
import "../home.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { startDemo } from "../../surface/demo.mjs";
import { testOwnerEnv } from "../cleanup.mjs";

const exec = promisify(execFile);
const SWARM = path.resolve(import.meta.dirname, "../../bin/swarm");

test("guide-demo: demo tutorial commands hold word by word and every S1-06/07/08 invariant stands", { timeout: 140000 }, async t => {
  const demo = await startDemo({ open: false, pace: 0, language: "en" });
  t.after(async () => {
    try { await demo.stop(); } catch {}
  });

  // docs/guide/start.md §2 banner promises
  assert.match(demo.say, /Orbit Swarm · Harbour map: http:\/\/127\.0\.0\.1:\d+\/enter#/);
  assert.match(demo.say, /Watch in terminal:/);
  assert.match(demo.say, /Step into an agent:/);
  assert.match(demo.say, /No keys or accounts\. Press Ctrl-C/);

  const env = {
    ...testOwnerEnv(),
    PATH: process.env.PATH,
    HOME: path.join(demo.dir, "home"),
    TMPDIR: demo.dir,
    SWARM_HOME: path.join(demo.dir, "home"),
    SWARM_ROOT: demo.root,
    SWARM_DEMO: "1",
    LANG: "en_US.UTF-8"
  };
  const run = async args => {
    const { stdout, stderr } = await exec(process.execPath, [SWARM, ...args], { cwd: demo.dir, env, timeout: 15000 });
    return { stdout: stdout.trim(), stderr: stderr.trim() };
  };

  // Wait for the scripted story to finish (14 play slots, fast pace: 0)
  const cutoff = AbortSignal.timeout(95000);
  try {
    await Promise.race([
      demo.finished,
      new Promise((_, reject) => cutoff.addEventListener("abort", () => reject(Error("The demo story did not finish")), { once: true }))
    ]);
  } catch (error) {
    const [{ rows: roster }, { rows: tasks }, { rows: msgs }] = await Promise.all([
      demo.client.read("sessions", { all: true, limit: 120 }),
      demo.client.read("tasks", { state: "all" }),
      demo.client.read("messages", { limit: 30 })
    ]);
    t.diagnostic("OPEN/BAD TASKS: " + JSON.stringify(tasks.filter(x => x.state !== "done").map(x => [x.id, x.state, x.owner, x.waits])));
    t.diagnostic("SESSIONS: " + JSON.stringify(roster.slice(0, 25).map(s => [s.name, s.role, s.state, s.task, s.why])));
    t.diagnostic("MSGS: " + JSON.stringify(msgs.slice(0, 10).map(m => [m.id, m.type, m.from, m.state, m.text?.slice(0, 60)])));
    throw error;
  }

  // S1-08 (1): machine 'here' stays online with fresh heartbeat and real disk; 'here/play' has 14 slots
  const here = await demo.client.read("resource", { id: "here" });
  assert.equal(here.state, "ready", "demo machine must stay ready/online");
  assert.ok(Date.now() - here.seen < 90_000, "demo machine heartbeat must stay fresh");
  assert.ok(here.have?.disk > 0 && here.free?.disk > 0, "demo machine must report real host disk");
  const playAcc = await demo.client.read("resource", { id: "here/play" });
  assert.equal(playAcc.width?.places, 14, "demo play account must unlock all 14 crew slots");

  // S1-08 (2): server health reports live database size (not stale 0 MB)
  const health = await demo.client.read("health");
  assert.ok((health.database?.mb ?? 0) > 0, "server health must report live board.db size");

  // S1-08 (3b): check runs on coastline/zoom link to the task and carry the check label
  const { rows: runs } = await demo.client.read("runs", { limit: 50 });
  const zoomRuns = runs.filter(r => r.task === "coastline/zoom");
  assert.ok(zoomRuns.length >= 2, "coastline/zoom must have failed + passed check runs linked to task");
  assert.ok(zoomRuns.every(r => r.label === "unit"), "check runs must preserve check label 'unit'");

  // S1-08 (3c): open stats never flag waiting tasks as slow
  const { figures } = await demo.client.read("figures", { names: ["open"] });
  const openFig = figures.find(f => f.name === "open");
  assert.ok(openFig, "open figure present");
  assert.equal((openFig.rows ?? []).filter(r => r.slow && r.part === "place").length, 0, "short/waiting tasks must not be flagged slow");

  // S1-08 (5) & #36507 (2): finished idle task sessions are closed after story completion
  const { rows: openSessions } = await demo.client.read("sessions", { open: true, limit: 200 });
  const { rows: allTasks } = await demo.client.read("tasks", { state: "all" });
  const doneIds = new Set(allTasks.filter(task => task.state === "done").map(task => task.id));
  const leftoverIdle = openSessions.filter(s => s.state === "idle" && s.task && doneIds.has(s.task));
  assert.equal(leftoverIdle.length, 0, "finished idle task sessions must close instead of piling up");

  // docs/guide/answer.md §1: swarm notice list
  const nList = await run(["notice", "list"]);
  assert.match(nList.stdout, /ada requests permission/i);
  assert.match(nList.stdout, /Where should the afternoon walk start, Bay or Cove/);

  // S1-07 (1), (2), (3): Notice 1 stays open; Notice 2 has structured options+tradeoffs+recommend; no false budget forecast notice
  const { rows: notices } = await demo.client.read("notices", {});
  const nPerm = notices.find(n => n.type === "permission" && n.data?.agent === "ada");
  assert.ok(nPerm && nPerm.state === "open", "Notice 1 (Ada permission) must stay open instead of expiring early");
  const nWalk = notices.find(n => /Where should the afternoon walk start/.test(n.title ?? ""));
  assert.ok(nWalk && nWalk.state === "open", "Notice 2 (Pilot question) must be open");
  assert.equal(nWalk.options?.length, 2, "Notice 2 must carry two structured options (Bay and Cove)");
  assert.deepEqual(nWalk.options.map(o => o.key), ["bay", "cove"]);
  assert.ok(nWalk.options.every(o => (o.choice || o.text) && (o.then || o.follows)), "each Notice 2 option must explain what follows (tradeoff)");
  assert.equal(nWalk.recommend, "bay", "Notice 2 must mark Bay as recommended");
  assert.ok(nWalk.because, "Notice 2 must state why Bay is recommended");
  assert.equal(notices.filter(n => n.type === "budget" || /budget/i.test(n.title ?? "")).length, 0, "zero false 0%-usage budget forecast notices");
  assert.equal(notices.filter(n => /no active lead|leaderless/i.test(n.title ?? "")).length, 0, "zero leaderless notices on a board that never had a lead");
  const coreReq = await run(["task", "show", "core-2"]);
  assert.doesNotMatch(coreReq.stdout, /\bunread\b|未读/, "planned demo request must not show unread");

  // docs/guide/answer.md §3 verbatim: swarm agent asks + swarm agent allow ada --ask 1:1
  const asks = await run(["agent", "asks"]);
  assert.match(asks.stdout, /\bada\b/);
  assert.match(asks.stdout, /1:1/);
  const allowed = await run(["agent", "allow", "ada", "--ask", "1:1"]);
  assert.match(allowed.stdout, /choice:\s*once/i);

  // docs/guide/answer.md §2 verbatim: swarm inbox + swarm answer <n> "Start at Bay"
  const inboxBefore = await run(["inbox", "--limit", "50"]);
  const qMatch = /\[#(\d+)\] from pilot, question: "Where should the afternoon walk start, Bay or Cove\?"/.exec(inboxBefore.stdout);
  assert.ok(qMatch, "swarm inbox must show Pilot's question with answer number, got: " + inboxBefore.stdout);
  await run(["answer", qMatch[1], "Start at Bay"]);
  let departure;
  for await (const e of demo.client.follow({ since: 0 }, { signal: AbortSignal.timeout(20000) })) {
    if (e.by === "pilot" && (e.kind === "context.changed" || e.kind === "message.sent")) {
      try {
        departure = await demo.client.read("artifact", { what: "quay:/departure.md" });
        break;
      } catch {}
    }
  }
  assert.ok(departure, "Pilot must write quay:/departure.md after receiving answer");
  assert.equal(departure.text.trim(), "Afternoon walk: meet at Bay. Follow the rail to the water.");

  // Answered question is marked answered and no longer prompts for swarm answer
  const inboxAfter = await run(["inbox", "--limit", "50"]);
  assert.doesNotMatch(inboxAfter.stdout, new RegExp("swarm answer " + qMatch[1] + "\\b"));

  // Cleanup removes temporary directory completely
  const dir = demo.dir;
  await demo.stop();
  assert.equal(existsSync(dir), false, "demo.stop must remove temporary demo directory");
});
