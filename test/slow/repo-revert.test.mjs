// Two real, independently proved Git landings and a fresh recovery checkout.
import { kernel, person, root } from "../kernel.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addTask, move } from "../../modules/task.mjs";
import { openZone } from "../../modules/zone.mjs";
import { apply } from "../../modules/guard/effects.mjs";
import { add, git, until } from "../repo-fixture.mjs";

test("H2 a checked merge revert restores the prior tree and reopens the original task on a revert-of-revert branch", async t => {
  const hub = kernel(t), repo = hub.modules.repo, user = mkdtempSync(join(root, "undo-"));
  openZone(hub, "core");
  person(hub, "writer");
  git(user, "init", "-qb", "main");
  add(user, "one", "base");
  await hub.do("repo.set", { words: ["core"], options: { path: user } });
  repo.start(hub);
  const task = addTask(hub, { title: "Edit", zone: "core", branch: "topic", owner: "writer", state: "doing" }, "user");
  const place = await repo.place(hub, { task: task.id, zone: task.zone, session: "writer", role: "work" });
  const caller = { name: "writer", cwd: place.cwd };
  add(place.cwd, "one", "first version");
  const hand = await repo.handNear(hub, { task: task.id }, caller);
  await repo.receive(hub, { zone: task.zone, ...hand }, caller);
  let deliveries = 0;
  const drain = async () => {
    deliveries++;
    await until(hub, () => hub.events.count("kind='repo.landed'") === deliveries);
    for (let n = 0; n < 10 && hub.live.repo.lines.size; n++) {
      await Promise.all(hub.live.repo.lines.values());
      await hub.flushed();
    }
    assert.equal(hub.live.repo.lines.size, 0);
    assert.deepEqual(hub.events.all("WHERE kind='repo.failed'").map(e => e.detail), []);
    assert.equal(hub.tables.repo_local.get("core/default").delivered, hub.tables.repo.get("core/default").trunk_tip);
  };
  move(hub, task.id, "landing", "hub");
  await drain();
  assert.equal(git(user, "show", "refs/swarm/main:one"), "first version");
  const args = { zone: task.zone, repo: "default", commits: [git(user, "rev-parse", "refs/swarm/main")], by: "hub", why: "recall" };
  await assert.rejects(repo.undo(hub, { ...args, expected: hand.commit }), /trunk moved/);
  await assert.rejects(repo.undo(hub, { ...args, expected: args.commits[0], commit: fn => hub.tx(() => {
    const fix = fn();
    assert.equal(hub.tables.branch.get("core/default:" + fix.branch).task, fix.id);
    throw new Error("cancel recall");
  }) }), /cancel recall/);
  assert.equal(hub.tables.task.count(), 1);
  const reversal = await hub.do("repo.revert", { words: [task.id, "regression"] });
  await drain();
  assert.equal(hub.tables.task.get(reversal.id).state, "done");
  assert.equal(git(user, "show", "refs/swarm/main:one"), "base");
  const previous = hub.tables.task.get(task.id);
  assert.equal(previous.round, 2);
  assert.equal(previous.branch, "topic-r2");
  assert.notEqual(previous.state, "done");
  const fresh = await repo.place(hub, { zone: "core", task: task.id, session: "next", role: "work" });
  assert.equal(readFileSync(join(fresh.cwd, "one"), "utf8"), "first version");
  assert.equal(git(fresh.cwd, "rev-parse", "HEAD^"), git(user, "rev-parse", "refs/swarm/main"));
  assert.equal(hub.tables.proof.count("state='met'"), 2);

  const tip = git(user, "rev-parse", "refs/swarm/main");
  const target = { zone: task.zone, repo: "default", commits: [tip], expected: tip };
  const effect = () => apply(hub, { id: 1, why: "recall" }, { action: "revert", target, key: "revert" },
    { name: "user", person: "user", trust: "own", proof: "device" });
  const before = hub.tables.task.count();
  await effect();
  await effect();
  await drain();
  assert.equal(hub.tables.task.count(), before + 1);
  assert.equal(git(user, "show", "refs/swarm/main:one"), "first version");
});
