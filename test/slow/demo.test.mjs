import "../home.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startDemo } from "../../surface/demo.mjs";

test("S19 eight reported steps include the actual failing run, joined tree, checked reversal and cleanup", { timeout: 60000 }, async () => {
  const result = await startDemo({ check: true, open: false, language: "en" });
  const { steps, task, landing, reverted, repaired } = result.checkResult;
  assert.equal(result.ok, true);
  assert.equal(result.dir, null);
  assert.equal(task, "coastline/zoom");
  assert.equal(steps.length, 8);
  assert.ok(steps.every(s => s.ms >= 0));
  assert.match(steps[3].name, /fail/i);
  assert.match(steps[7].name, /revert/i);
  assert.equal(repaired, true);
  assert.match(landing, /^[a-f0-9]{40}$/);
  assert.notEqual(reverted, landing);
  assert.match(reverted, /^[a-f0-9]{40}$/);
});

test("J8.4 a working board: relay, live vote, advancing rounds, merged notes and a reply from the person", { timeout: 112000 }, async t => {
  const demo = await startDemo({ open: false, pace: 0, language: "en" });
  t.after(demo.stop);
  const { origin, hash } = new URL(demo.loginUrl);
  const headers = { origin, "content-type": "application/json" };
  const call = async (path, body) => {
    const res = await fetch(origin + path, { signal: AbortSignal.timeout(5000), headers,
      ...(body && { method: "POST", body: JSON.stringify(body) }) });
    if (path === "/enter") headers.cookie = res.headers.get("set-cookie").split(";")[0];
    const text = await res.text();
    assert.equal(res.status, 200, path + ": " + text);
    return JSON.parse(text);
  };
  await call("/enter", { code: hash.slice(1) });
  headers["X-Swarm-Token"] = (await call("/api/boot")).answerToken;
  let result;
  const cutoff = AbortSignal.timeout(80000);
  try {
    result = await Promise.race([demo.finished, new Promise((_, reject) =>
      cutoff.addEventListener("abort", () => reject(Error("The accelerated voyage did not finish")), { once: true }))]);
  } catch (error) {
    const [state, { rows: roster }, { rows: messages }, tasks] = await Promise.all([
      call("/api/boot"), call("/api/sessions?all=true&limit=120"), call("/api/messages"), call("/api/tasks?state=all")
    ]);
    t.diagnostic(JSON.stringify([state.queue, roster.map(s => [s.name, s.state, s.task]), messages.slice(0, 12).map(m => [m.type, m.from, m.state]), tasks.rows.map(r => [r.id, r.state, r.owner, r.waits])]));
    t.diagnostic(readFileSync(join(demo.root, "state", "logs", "hub.log"), "utf8").slice(-1300));
    for (const { name, state } of roster) {
      if (state !== "waiting") continue;
      const file = join(demo.root, "agents", name, "play.jsonl");
      if (existsSync(file)) t.diagnostic(readFileSync(file, "utf8").trim().split("\n").at(-1).slice(-420));
    }
    throw error;
  }
  const { rows } = await call("/api/tasks?state=all");
  const notes = rows.filter(task => task.priority === 3);
  assert.equal(notes.length, 28, "The second crew has seven short assignments per zone");
  for (const zone of ["core", "atlas", "quay", "tides"]) {
    const local = notes.filter(task => task.zone === zone);
    assert.equal(local.length, 7, zone);
    assert.ok(local.some(task => task.needs.length), "connected work in " + zone);
    for (const task of local) {
      assert.equal(task.state, "done", task.title);
      assert.ok(task.owner && task.zh, task.title);
      assert.ok(task.verifier && task.owner !== task.verifier, task.title);
      for (const id of task.needs) assert.ok(notes.find(t => t.id === id).finished <= task.started, task.title);
    }
  }
  assert.ok(new Set(notes.map(task => task.owner)).size >= 10);
  const caption = notes.find(task => task.title === "Write the print caption");
  assert.match((await call("/api/task?id=" + caption.id)).commit, /^[a-f0-9]{40}$/);
  const translation = notes.find(task => task.title === "Translate the boarding sign");
  const { said } = await call("/api/task?id=" + translation.id);
  assert.match(said, /登船处/);
  const { rows: people } = await call("/api/sessions?all=true&limit=120");
  assert.ok(people.filter(s => !s.name.startsWith("trial-")).length >= 22);
  assert.deepEqual([...new Set(people.map(s => s.zone).filter(Boolean))].sort(), ["atlas", "core", "quay", "tides"]);
  assert.ok(people.every(s => s.harness === "play"));
  const { rows: messages } = await call("/api/messages?limit=120");
  const proofs = messages.filter(m => m.from === "user" && m.type === "question");
  assert.equal(proofs.length, 2, "Check the pocket key and boarding guide with the editors who wrote them");
  for (const proof of proofs) {
    assert.equal(proof.state, "done");
    assert.ok(proof.replied >= 2 && proof.replied <= 10, "leave room on the play machine for the ferry reviewers");
    assert.equal(proof.replied, proof.data.need);
    for (const answer of messages.filter(m => m.re === proof.id && m.type === "answer"))
      assert.ok(notes.some(task => task.owner === answer.from && answer.text.includes(task.zh)));
  }
  assert.ok(messages.some(m => m.from === translation.owner && m.text.includes(said)));
  const vote = messages.find(m => m.type === "vote");
  assert.equal(vote.data.need, 3);
  assert.equal(vote.state, "done");
  assert.equal(vote.replied, 3);
  assert.equal(messages.find(m => m.type === "relay").result.parts.length, 2);
  const guide = await call("/api/artifact?what=quay%3A%2Fguide.md");
  assert.match(guide.text, /blue rail/);
  assert.match(guide.text, /ramp/);
  const module = await call("/api/task?id=crossings&rounds=all");
  assert.equal(module.state, "done");
  assert.equal(module.rounds.length, 2);
  assert.ok(module.rounds[1].score > module.rounds[0].score);
  assert.equal((await call("/api/task?id=" + result.id)).state, "done");
  const since = (await call("/api/boot")).seq;
  const waiting = people.find(s => s.name === "ada");
  assert.equal(waiting.state, "blocked");
  await call("/do/agent.allow", { key: "allow-guide", args: { name: "ada", ask: waiting.ask.id, for: "once" } });
  const question = messages.find(m => m.from === "pilot" && m.type === "question");
  assert.equal(question.state, "open");
  await call("/do/answer", { key: "choose-cove", args: { n: String(question.id), text: "Cove" } });
  const done = new Set();
  for await (const e of demo.client.follow({ since }, { signal: AbortSignal.timeout(30000) })) {
    if (e.kind === "context.changed" && ["ada", "pilot"].includes(e.by)) done.add(e.by);
    if (e.kind === "task.done" && e.ref === "task/" + waiting.task) done.add("directions");
    if (e.kind === "message.sent" && e.by === "ben") done.add("check-in");
    if (done.size === 4) break;
  }
  assert.deepEqual([...done].sort(), ["ada", "check-in", "directions", "pilot"]);
  assert.match((await call("/api/artifact?what=quay%3A%2Fdeparture.md")).text, /Cove/);
  assert.match((await call("/api/artifact?what=quay%3A%2Fboarding.md")).text, /step-free/);
  await demo.stop();
  assert.ok(!existsSync(demo.dir));
});

test("visitor own requests at start, middle, and after the demo story are all accepted without stopping the story", { timeout: 140000 }, async t => {
  const demo = await startDemo({ open: false, pace: 0, language: "en" });
  t.after(async () => { try { await demo.stop(); } catch {} });
  const { origin, hash } = new URL(demo.loginUrl);
  const headers = { origin, "content-type": "application/json" };
  const call = async (path, body) => {
    const res = await fetch(origin + path, { signal: AbortSignal.timeout(8000), headers,
      ...(body && { method: "POST", body: JSON.stringify(body) }) });
    if (path === "/enter") headers.cookie = res.headers.get("set-cookie").split(";")[0];
    const text = await res.text();
    assert.equal(res.status, 200, path + ": " + text);
    return JSON.parse(text);
  };
  await call("/enter", { code: hash.slice(1) });
  headers["X-Swarm-Token"] = (await call("/api/boot")).answerToken;
  await demo.client.do("set", { name: "undoFor", value: "0" });

  const wrongs = [];
  const acceptRequest = async (id, label) => {
    const deadline = Date.now() + 60_000;
    let notice;
    while (Date.now() < deadline) {
      const { rows } = await call("/api/notices?mine=true");
      notice = rows.find(n => n.type === "finished" && n.source === "task/" + id);
      if (notice) break;
      await new Promise(r => setTimeout(r, 300));
    }
    assert.ok(notice, label + " must produce an acceptance notice");
    await demo.client.do("notice.seen", { ids: ["N" + notice.id] });
    await call("/do/settle", { key: "accept-" + label, args: { id: "N" + notice.id, answer: "accept", rev: notice.rev } });
    const rawPoints = await demo.client.read("points", { id });
    const points = Array.isArray(rawPoints) ? rawPoints : rawPoints.rows ?? [];
    assert.equal(points.length, 2, label + " has 2 points");
    assert.ok(points.every(p => p.state === "accepted"), label + " all points accepted");
  };

  // Watch for any faults/overload troubles and fire the middle request once core-2 finishes
  let midPromise = null;
  const watcher = new AbortController();
  t.after(() => watcher.abort());
  const watchLoop = (async () => {
    for await (const e of demo.client.follow({ since: 0 }, { signal: watcher.signal })) {
      if (["hub.fault", "session.failed", "session.waiting", "task.held", "repo.failed"].includes(e.kind))
        wrongs.push(e.kind + " " + e.ref + ": " + e.text);
      if (!midPromise && e.kind === "task.done" && e.ref === "task/core-2") {
        midPromise = call("/do/order", { key: "visitor-mid", args: { text: "1. Check shelter roof lighting\n2. Add rain cover sign" } });
      }
    }
  })().catch(err => { if (!watcher.signal.aborted) wrongs.push("watch: " + err.message); });

  // 1. Own request right at the start (first minute), without a zone
  const early = await call("/do/order", { key: "visitor-early", args: { text: "1. Verify east pier ferry times\n2. Add audio guide notes" } });

  // Wait for both early request and the demo story itself to finish
  let storyResult;
  try {
    storyResult = await Promise.race([
      demo.finished,
      new Promise((_, reject) => AbortSignal.timeout(95000).addEventListener("abort", () => reject(Error("The demo story did not finish with visitor requests")), { once: true }))
    ]);
  } catch (error) {
    const [{ rows: roster }, { rows: tasks }, { rows: msgs }] = await Promise.all([
      demo.client.read("sessions", { all: true, limit: 120 }),
      demo.client.read("tasks", { state: "all" }),
      demo.client.read("messages", { limit: 30 })
    ]);
    t.diagnostic("WRONGS: " + JSON.stringify(wrongs));
    t.diagnostic("OPEN TASKS: " + JSON.stringify(tasks.filter(x => x.state !== "done").map(x => [x.id, x.state, x.owner, x.waits])));
    t.diagnostic("OPEN MSGS: " + JSON.stringify(msgs.filter(m => m.state === "open").map(m => [m.id, m.type, m.from, m.to, m.replied, m.data?.need])));
    t.diagnostic("RECENT SESSIONS: " + JSON.stringify(roster.slice(0, 20).map(s => [s.name, s.role, s.state, s.task, s.why])));
    throw error;
  }
  assert.ok(storyResult.landing, "story landed its own paired commits without staying held");
  await acceptRequest(early.id, "early");

  // 2. Own request submitted in the middle of the story
  const mid = await midPromise;
  assert.ok(mid?.id, "middle request was submitted during the story");
  await acceptRequest(mid.id, "middle");

  // 3. Own request submitted after the demo story has finished
  const late = await call("/do/order", { key: "visitor-late", args: { text: "1. Publish weekend opening hours\n2. Check emergency phone sign" } });
  await acceptRequest(late.id, "late");

  watcher.abort();
  await watchLoop;
  assert.deepEqual(wrongs, [], "zero faults, provider-overloaded errors, or held tasks");
  await demo.stop();
  assert.ok(!existsSync(demo.dir));
});