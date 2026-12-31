// Each journey owns a real keeper, agents, workspaces and a restartable on-disk board.
import "../home.mjs";
import assert from "node:assert/strict";
import { existsSync, unlinkSync, watch } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathsFor } from "../../core/paths.mjs";
import { kept } from "../../core/keep.mjs";
import { harbour, page } from "../../surface/harbour.mjs";
import { trackBoard } from "../cleanup.mjs";
import { scale, unit } from "../../surface/atlas.mjs";
import { words } from "../../surface/story.en.mjs";

const planner = "core-t1-play", worker = "core-t3-play";
const zoom = "task/coastline/zoom", pins = "task/coastline/pins";
const options = { timeout: 45000 };

async function journey(t, config = {}) {
  const world = await harbour(config);
  trackBoard(world, t);
  const { client, swarm, root } = world;
  const log = [], request = await world.begin();
  const has = (kind, ref) => log.some(e => e.kind === kind && e.ref === ref);
  async function until(matches) {
    if (matches(log.at(-1))) return;
    const signal = AbortSignal.any([t.signal, AbortSignal.timeout(18000)]);
    try {
      for await (const e of client.follow({ since: log.at(-1)?.seq ?? 0 }, { signal })) {
        log.push(e);
        if (matches(e)) return;
        if (["session.failed", "session.waiting", "repo.failed", "task.held", "hub.fault"].includes(e.kind))
          assert.fail(e.kind + " " + e.ref + ": " + e.text);
      }
      assert.fail("Lost the event stream");
    } catch (error) {
      if (log.at(-1)?.kind === "session.waiting") {
        const actor = log.at(-1).ref.slice(8);
        const result = await readFile(join(world.agents, actor, "play.jsonl"), "utf8");
        t.diagnostic(result.slice(-360));
      }
      t.diagnostic(log.filter(e => e.kind.startsWith("repo.") || e.ref === zoom).map(e => e.kind + ":" + e.ref).slice(-22).join(" "));
      t.diagnostic(log.slice(-24).map(e => e.kind + ":" + e.ref).join(" "));
      t.diagnostic((await readFile(join(root, "state/logs/hub.log"), "utf8")).slice(-1300));
      if (log.at(-1)?.more) t.diagnostic(JSON.stringify(await client.read("event", { seq: log.at(-1).seq })).slice(-720));
      throw error;
    }
  }
  async function approve(name) {
    const { ask } = await client.read("session", { id: name });
    await swarm("agent", "allow", name, "--ask", ask.id);
  }
  async function restart() {
    const { keeperFile, state } = pathsFor({ root });
    const before = kept(keeperFile);
    assert.ok(before.ready && before.hub > 1 && before.pid > 1);
    const changed = Promise.withResolvers();
    const update = () => {
      try {
        const current = kept(keeperFile);
        if (current.hub && current.hub !== before.hub && current.ready) changed.resolve(current);
      } catch (error) { changed.reject(error); }
    };
    const watcher = watch(state, (_, file) => { if (file === "keeper.json") update(); });
    watcher.once("error", changed.reject);
    const timer = setTimeout(() => changed.reject(Error("The keeper did not replace the killed hub")), 12000);
    try {
      process.kill(before.hub, "SIGKILL");
      const after = await changed.promise;
      assert.equal(after.pid, before.pid);
      assert.notEqual(after.hub, before.hub);
    } finally {
      watcher.close();
      clearTimeout(timer);
    }
    try {
      Object.assign(world, await page(swarm));
    } catch (error) {
      const { ready, hub, mode } = kept(keeperFile);
      t.diagnostic(JSON.stringify({ ready, hub, mode, old: before.hub }));
      t.diagnostic((await readFile(join(root, "state/logs/hub.log"), "utf8")).slice(-900));
      throw error;
    }
  }
  const ready = () => until(() => has("task.landing", zoom) && has("task.landing", pins));
  async function finish() {
    await ready();
    await swarm("repo", "free", "core");
    await until(() => has("task.done", "task/" + request.id));
    assert.ok(has("task.done", "task/coastline"));
    for (const ref of [zoom, pins]) assert.equal(log.filter(e => e.kind === "repo.landed" && e.ref === ref).length, 1);
    const [batch] = await world.call("/api/landings?state=landed");
    assert.deepEqual(batch.tasks.sort(), ["coastline/pins", "coastline/zoom"]);
    const tip = await world.git("rev-parse", "refs/swarm/main");
    assert.match(await world.git("show", tip + ":map.mjs"), /distance \* units/);
    assert.match(await world.git("show", tip + ":pins.mjs"), /Pier: a place to dock/);
    const notices = await world.call("/api/notices?mine=true");
    assert.equal(notices.rows.filter(n => n.type === "finished" && n.source === "task/" + request.id).length, 1);
    assert.equal(log.filter(e => e.kind === "plan.loaded").length, 1);
  }
  return { world, request, log, has, until, restart, approve, ready, finish };
}

for (const [moment, actor] of [["planning", planner], ["an author turn", worker]]) {
  test("J5 the keeper replaces a hub killed during " + moment, options, async t => {
    const story = await journey(t, { cast: { [actor]: [{ ask: "Continue work on the harbour map?" }] } });
    await story.until(() => story.has("session.blocked", "session/" + actor));
    await story.restart();
    await story.approve(actor);
    await story.finish();
  });
}

test("P6 the hub dies after verification but before the held landing", options, async t => {
  const story = await journey(t);
  await story.ready();
  assert.ok(!story.has("repo.landed", zoom));
  await story.restart();
  await story.finish();
});

test("J5 kill between a hand-in and its queued check", options, async t => {
  const story = await journey(t, { cast: { [worker]: [{ ask: "Submit the map?" }] } });
  await story.until(() => story.has("session.blocked", "session/" + worker)
    && story.has("task.landing", pins) && story.has("task.done", "task/index"));
  const { swarm } = story.world;
  await swarm("resource", "set", "here", "--most", "memory=2");
  await story.approve(worker);
  await story.until(e => story.has("task.verify", zoom) && e.kind === "run.waiting");
  const waiting = story.log.at(-1).ref;
  await story.restart();
  await swarm("resource", "set", "here", "--most", "memory=32");
  await story.finish();
  const restart = story.log.findLastIndex(e => e.kind === "hub.started");
  assert.ok(restart > story.log.findIndex(e => e.ref === waiting));
  assert.ok(!story.log.slice(0, restart).some(e => e.ref === waiting && e.kind === "run.started"));
});

const checkpoint = `import { existsSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
if (units === 2 && scale(3) !== 6) {
  await new Promise((resolve, reject) => {
    const mark = join(process.env.HOME, "reading-the-scale");
    const listener = watch(process.env.HOME, () => { if (!existsSync(mark)) finish(); });
    const timer = setTimeout(() => finish(Error("The test was not released")), 20000);
    function finish(error) {
      clearTimeout(timer);
      listener.close();
      if (error) reject(error);
      else resolve();
    }
    listener.once("error", finish);
    writeFileSync(mark, "The assertion is next.");
  });
}
`;

test("J5 kill inside a clean unit test, not before its process starts", options, async t => {
  const story = await journey(t, { testProgram: unit(words).replace("assert.equal", checkpoint + "assert.equal") });
  const folder = join(story.world.root, "state", "places");
  const started = Promise.withResolvers();
  const marks = new Set();
  let released = false;
  const events = watch(folder, { recursive: true }, (_, name) => {
    if (!/^R\d+\/\d+-\d+\/place\/home\/reading-the-scale$/.test(name)) return;
    const path = join(folder, name);
    if (!existsSync(path) || marks.has(path)) return;
    marks.add(path);
    if (released) unlinkSync(path);
    else started.resolve(name.split("/")[0]);
  });
  events.once("error", started.reject);
  t.after(() => events.close());
  const timer = setTimeout(() => started.reject(Error("The unit process did not reach the assertion")), 16000);
  let run;
  try { run = await started.promise; } finally { clearTimeout(timer); }
  assert.equal((await story.world.call("/api/run?id=" + run)).state, "running");
  await story.restart();
  released = true;
  for (const path of marks) if (existsSync(path)) unlinkSync(path);
  await story.finish();
  const record = story.log.find(e => e.kind === "run.started" && e.ref === "run/" + run.slice(1));
  assert.ok(record.seq < story.log.findLast(e => e.kind === "hub.started").seq);
});

test("H4 an author exits mid-prompt and the next shift continues the same task", options, async t => {
  const story = await journey(t, { cast: { [worker]: [{ die: true }] } });
  await story.until(() => story.has("session.lost", "session/" + worker));
  await story.finish();
  assert.ok(story.has("session.starting", "session/" + worker));
  const turns = story.log.filter(e => e.kind === "task.verify" && e.ref === zoom);
  assert.deepEqual(turns.map(e => e.by), [worker, worker]);
});

test("H4 take a silent author off the task and let dispatch replace it", options, async t => {
  const story = await journey(t, { cast: { [worker]: [{ wait: true }] } });
  await story.until(() => story.has("session.working", "session/" + worker));
  await story.world.swarm("agent", "close", worker, "--why", "The surveyor did not return.");
  await story.finish();
  const turns = story.log.filter(e => e.kind === "task.verify" && e.ref === zoom);
  assert.ok(story.has("session.gone", "session/" + worker));
  assert.equal(turns.length, 2);
  assert.ok(turns.every(e => e.by !== worker));
});

test("C9 two refusals carry different evidence into a third round", options, async t => {
  const story = await journey(t, { cast: { "core-t4-play": [{ draftLabels: true }] } });
  await story.finish();
  const { rows } = await story.world.call("/api/proofs?about=task%2FT4");
  assert.deepEqual(rows.map(p => p.round), [3, 2, 1]);
  const reviews = await Promise.all(rows.map(async p => (await story.world.call("/api/proof?what=P" + p.id))
    .verdicts.find(v => v.how === "agent")));
  assert.deepEqual(reviews.map(v => v.result), ["pass", "fail", "fail"]);
  assert.notEqual(reviews[1].text, reviews[2].text);
});

test("P6 conflicting work on the user's trunk is not overwritten by the waiting batch", options, async t => {
  const story = await journey(t);
  await story.ready();
  const { git, repo, swarm, call } = story.world;
  const moved = scale(words, 4, "distance * units");
  await writeFile(join(repo, "map.mjs"), moved);
  await git("commit", "-qam", "Print a four-unit scale instead");
  const tip = await git("rev-parse", "HEAD");
  await swarm("repo", "free", "core");
  await story.until(() => story.has("repo.conflict", zoom) && story.has("repo.landed", pins));
  assert.equal(await git("rev-parse", "HEAD"), tip);
  assert.equal(await readFile(join(repo, "map.mjs"), "utf8"), moved);
  const [project] = await call("/api/repos?zone=core");
  const branch = project.branches.find(b => b.task === "coastline/zoom");
  assert.deepEqual(branch.conflict, ["map.mjs"]);
  assert.equal(branch.state, "open");
  assert.ok(!story.has("repo.landed", zoom));
  const task = await call("/api/task?id=coastline%2Fzoom");
  assert.equal(task.state, "doing");
  assert.equal(task.owner, worker);
  assert.equal(task.round, 3);
  assert.equal(branch.round, task.round);
  assert.ok(!(await call("/api/notices?mine=true")).rows.some(n => n.type === "finished"));
});
