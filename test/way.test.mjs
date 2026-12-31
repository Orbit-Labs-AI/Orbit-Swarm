import "./home.mjs";
import assert from "node:assert/strict";
import { existsSync, watch } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { words } from "../surface/story.en.mjs";
import { harbour } from "../surface/harbour.mjs";
import { trackBoard } from "./cleanup.mjs";

const { book, order } = words;

let world, request, failure;
const history = [];

let releaseWorld;
before(async () => {
  world = await harbour();
  releaseWorld = trackBoard(world);
  request = await world.begin();
});
after(async () => { releaseWorld?.(); await world?.stop(); });

async function until(t, done) {
  if (failure) throw failure;
  const { client, agents } = world;
  const since = history.at(-1)?.seq ?? 0;
  try {
    if (await done(history)) return;
    for await (const e of client.follow({ since }, { signal: AbortSignal.timeout(11500) })) {
      history.push(e);
      if (["hub.fault", "session.failed", "session.waiting", "task.held", "repo.failed"].includes(e.kind))
        assert.fail(e.kind + " " + e.ref + ": " + e.text);
      if (await done(history)) return;
    }
    assert.fail("The stream ended before the request was finished");
  } catch (error) {
    failure = error;
    const fault = history.find(e => e.kind === "hub.fault");
    if (fault?.more) t.diagnostic((await client.read("event", { seq: fault.seq })).detail?.slice(0, 1100) ?? fault.text);
    if (!fault) {
      const log = await readFile(join(world.root, "state", "logs", "hub.log"), "utf8");
      t.diagnostic("Hub: " + log.slice(-1850));
      const state = await world.swarm("state","--json");
      t.diagnostic("state " + state.slice(-540));
      t.diagnostic(JSON.stringify((await client.read("boot")).queue ?? []).slice(0, 480));
      t.diagnostic(JSON.stringify(await client.read("choice", {id: request.id})).slice(0, 500));
    }
    t.diagnostic(history.slice(-23).map(e => e.kind + ":" + e.ref).join(" "));
    for (const agent of await readdir(agents, { withFileTypes: true })) {
      if (!agent.isDirectory() || agent.name.startsWith("trial")) continue;
      const folder = join(agents, agent.name);
      if (!(await readdir(folder)).includes("play.jsonl")) continue;
      const rows = (await readFile(join(folder, "play.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
      const last = rows.at(-1);
      if (last) t.diagnostic(agent.name + ": " + last.who + " " + last.text.slice(-260));
    }
    throw error;
  }
}

const appeared = (kind, ref) => history.some(e => e.kind === kind && e.ref === ref);
const zoom = "task/coastline/zoom", pins = "task/coastline/pins";

test("F3 C1 H4: the dispatched planner corrects a missed point and authors run the first real unit check", async t => {
  assert.equal(request.to, "plan");
  assert.deepEqual(request.points.map(p => String(p.n)), ["1", "2", "3"]);
  await until(t, () => appeared("task.round", zoom));
  const planner = history.find(e => e.kind === "session.opened" && e.zone === "core").ref.slice(8);
  assert.ok(appeared("dispatch.chosen", "task/" + request.id));
  assert.ok(history.some(e => e.kind === "message.sent" && e.by === planner));
  assert.equal(history.find(e => e.kind === "plan.loaded").by, planner);
  assert.deepEqual(history.filter(e => e.kind === "task.added" && e.ref !== "task/" + request.id).map(e => e.ref),
    ["task/coastline", zoom, pins, "task/key", "task/route", "task/index"]);
  const current = JSON.parse(await world.swarm("read", "core:/plans/T" + request.n + ".md", "--json"));
  assert.equal(current.version, 2);
  assert.equal(current.text, book);
  const points = await world.call("/api/points?id=" + request.id);
  assert.deepEqual(points.map(p => p.words), order.split("\n").map(s => s.slice(3)));
  assert.ok(points[2].tasks.includes("coastline/pins"));
  const first = await world.call("/api/proofs?about=task%2FT3");
  const failed = first.rows.find(p => p.round === 1);
  assert.equal(failed.state, "unmet");
  const proof = await world.call("/api/proof?what=P" + failed.id);
  const unit = proof.verdicts.find(v => v.name === "unit");
  assert.equal(unit.result, "fail");
  assert.equal(unit.how, "command");
  assert.ok(appeared("run.failed", "run/" + unit.run));
});

test("J5 C9: the same author repairs the failed unit check with a second commit", async t => {
  let second;
  await until(t, async events => {
    const e = events.at(-1);
    if (e.kind !== "check.judged") return false;
    const proof = await world.call("/api/proof?what=P" + e.ref.slice(6));
    if (proof.about !== "task/T3" || proof.round !== 2) return false;
    second = proof;
    return true;
  });
  const { rows } = await world.call("/api/proofs?about=task%2FT3");
  assert.deepEqual(rows.map(p => p.round), [2, 1]);
  assert.notEqual(rows[0].subject.commit, rows[1].subject.commit);
  const unit = second.verdicts.find(v => v.how === "command" && v.name === "unit");
  assert.equal(unit.result, "pass");
  assert.ok(appeared("run.passed", "run/" + unit.run));
  const authors = history.filter(e => e.kind === "task.verify" && e.ref === zoom).map(e => e.by);
  assert.equal(authors.length, 2);
  assert.equal(authors[0], authors[1]);
});

test("J5 J7: the helper reports, three agents vote, and a different family judges the corrected cartography", async t => {
  await until(t, async () => {
    if (!appeared("task.landing", zoom) || !appeared("task.landing", pins)) return false;
    const { rows: msgs } = await world.call("/api/messages");
    return msgs.find(m => m.type === "vote")?.state === "done";
  });
  const [{ rows: messages }, { rows: sessions }, { rows }] = await Promise.all([
    world.call("/api/messages"), world.call("/api/sessions?all=true"), world.call("/api/proofs?about=task%2FT3")
  ]);
  const { verdicts } = await world.call("/api/proof?what=P" + rows[0].id);
  const question = messages.find(m => m.type === "question");
  const answer = messages.find(m => m.type === "answer" && m.re === question.id);
  assert.notEqual(answer.from, question.from);
  assert.match(answer.text, /full name/);
  const vote = messages.find(m => m.type === "vote");
  assert.equal(vote.state, "done");
  assert.equal(vote.replied, 3);
  const helper = sessions.find(s => s.name === "sounder");
  const result = messages.find(m => m.from === helper.name && m.type === "result");
  assert.match(result.text, /Bay and Cove/);
  assert.equal(vote.from, helper.parent);
  assert.deepEqual(result.to, ["@" + helper.parent]);
  const author = sessions.find(s => s.name === history.find(e => e.kind === "task.verify" && e.ref === zoom).by);
  const review = verdicts.find(v => v.how === "agent");
  assert.equal(review.result, "pass");
  assert.match(review.text, /multiplier/);
  assert.ok(review.saw.includes("map.mjs:2"));
  assert.equal(review.family, sessions.find(s => s.name === review.by).model);
  assert.notEqual(review.family, author.model);
});

test("P6 J7: a single checked landing advances the local reference, then the module and request finish", async t => {
  await until(t, () => appeared("task.landing", zoom) && appeared("task.landing", pins));
  assert.equal(history.some(e => e.kind === "repo.landed"), false);
  await world.swarm("repo", "free", "core");
  await until(t, () => appeared("repo.landed", zoom) && appeared("repo.landed", pins));
  const batches = await world.call("/api/landings?zone=core&state=landed");
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].tasks.sort(), ["coastline/pins", "coastline/zoom"]);
  const landing = await world.call("/api/landing?id=" + batches[0].id);
  const joined = await world.call("/api/proof?what=P" + landing.proof);
  assert.equal(joined.state, "met");
  assert.equal(joined.about, "landing/" + landing.id);
  assert.equal(joined.subject.commit, landing.actual);
  assert.ok(joined.verdicts.some(v => v.how === "command" && v.result === "pass" && v.run));
  await until(t, () => appeared("task.done", "task/" + request.id));
  assert.ok(appeared("task.done", "task/coastline"));
  const tip = await world.git("rev-parse", "refs/swarm/main");
  assert.equal(tip, landing.actual);
  assert.match(await world.git("show", tip + ":map.mjs"), /distance \* units/);
  assert.match(await world.git("show", tip + ":pins.mjs"), /Pier: a place to dock/);
  const { rows } = await world.call("/api/notices?mine=true");
  assert.deepEqual(rows.filter(n => n.type === "finished").map(n => [n.source, n.to]), [["task/" + request.id, ["user"]]]);
});

test("C1 C9 P6: follow the landing back through both verdicts to the original words, then forward from point three", async t => {
  const { call, git, swarm } = world;
  const cli = async (...args) => JSON.parse(await swarm(...args, "--json"));
  const tip = await git("rev-parse", "refs/swarm/main");
  const paths = await call("/api/landings?state=landed");
  const landing = await cli("landing", "show", String(paths[0].id));
  assert.equal(landing.actual, tip);
  for (const item of landing.items) {
    const body = await git("show", "-s", "--format=%B", item.landed_commit);
    const task = /^Swarm-Task: (.+)$/m.exec(body)[1];
    assert.equal(task, item.task);
    assert.equal(/^Swarm-Proof: (.+)$/m.exec(body)[1], item.proof_digest);
    const [page, command] = await Promise.all([
      call("/api/task?id=" + encodeURIComponent(task) + "&rounds=all"),
      cli("task", "show", task, "--rounds", "all")
    ]);
    assert.equal(page.commit, item.landed_commit);
    assert.equal(command.commit, page.commit);
    assert.equal(page.request, request.id);
    const [verdict, shown] = await Promise.all([
      call("/api/proof?what=T" + page.n), cli("proof", "show", "T" + page.n)
    ]);
    assert.equal(verdict.state, "met");
    assert.equal(shown.id, verdict.id);
    assert.equal(verdict.subject.commit, shown.subject.commit);
    assert.ok(verdict.verdicts.some(row => row.how === "agent" && row.result === "pass" && row.saw?.length));
  }
  const original = await call("/api/task?id=" + request.id);
  assert.equal(original.spec.words, order);
  const { path, version } = original.spec.plan;
  const entry = await call("/api/artifact?what=" + encodeURIComponent(path + "@" + version));
  assert.equal(entry.text, book);
  const points = await cli("point", "list", request.id);
  const labelled = points.find(p => p.n === "3").tasks.find(id => id === "coastline/pins");
  const change = await cli("task", "show", labelled);
  assert.ok(landing.items.some(item => item.task === labelled && item.landed_commit === change.commit));
});

test("K8: the CLI ledger and page count each completed turn once; the replay follows the committed log", async t => {
  await until(t, events => {
    const busy = new Set();
    for (const e of events) {
      if (["session.opened", "session.working"].includes(e.kind)) busy.add(e.ref);
      if (["session.idle", "session.asleep", "session.gone", "session.closed"].includes(e.kind)) busy.delete(e.ref);
    }
    return busy.size === 0;
  });
  const { call, swarm } = world;
  const [sessions, tasks, zones, { rows: roster }] = await Promise.all([
    call("/api/figures?names=usage&by=session"), swarm("usage", "--by", "task", "--json").then(JSON.parse), call("/api/figures?names=usage&by=zone"), call("/api/sessions?all=true")
  ]);
  assert.deepEqual(sessions.rows.map(r => r.key).sort(), roster.map(s => s.name).sort());
  for (const entry of sessions.rows) {
    const transcript = await readFile(join(world.agents, entry.key, "play.jsonl"), "utf8");
    const turns = transcript.trim().split("\n").map(JSON.parse).filter(row => row.who === "person").length;
    assert.equal(entry.turns, turns, entry.key);
    assert.equal(entry.input, turns * 10, entry.key);
    assert.equal(entry.output, turns * 6, entry.key);
  }
  for (const [dimension, group] of [["task", tasks], ["zone", zones]]) {
    for (const row of group.rows) {
      const turns = roster.filter(s => (s[dimension] ?? "") === row.key).reduce((sum, s) => sum + s.turns, 0);
      assert.equal(row.turns, turns, dimension + " " + row.key);
    }
  }
  for (const group of [sessions, tasks, zones]) for (const col of ["input", "output", "turns"]) {
    assert.equal(group.total[col], sessions.total[col]);
    assert.equal(group.rows.reduce((sum, row) => sum + row[col], 0), sessions.total[col]);
  }
  const [log, replay] = await Promise.all([call("/api/log?limit=500"), call("/api/replay")]);
  const played = [];
  for (let i = 0; i < replay.events.length; i += 5) played.push(replay.kinds[replay.events[i + 2]]);
  const steps = ["request.taken", "plan.loaded", "task.round", "task.landing", "repo.landed", "task.done", "notice.raised"];
  for (const kinds of [played, log.map(e => e.kind).reverse()]) {
    let at = -1;
    for (const name of steps) {
      at = kinds.indexOf(name, at + 1);
      assert.notEqual(at, -1, name);
    }
  }
});

test("P6: holders keep their worktrees through the merge and the repository reclaims them after release", async t => {
  const { rows: open } = await world.call("/api/sessions?open=true");
  const authors = open.filter(s => s.role === "build");
  const places = await Promise.all(authors.map(s => world.call("/api/session?id=" + s.name).then(r => r.cwd)));
  assert.equal(new Set(places).size, 2);
  for (const place of places) assert.ok(existsSync(join(place, ".git", "HEAD")));
  const { resolve, reject, promise } = Promise.withResolvers();
  const watcher = watch(join(world.root, "places"), () => {
    if (places.every(place => !existsSync(place))) resolve();
  });
  watcher.once("error", reject);
  t.after(() => watcher.close());
  await world.swarm("agent", "close", ...open.map(s => s.name), "--why", "Chart delivered.");
  const timer = setTimeout(() => reject(Error("The repository still holds a clean worktree")), 4500);
  try { await promise; } finally { clearTimeout(timer); }
  for (const place of places) assert.ok(!existsSync(place));
});
