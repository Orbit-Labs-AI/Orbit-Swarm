import "./home.mjs";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { kernel, person, root } from "./kernel.mjs";
import { addTask, move } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";
import { add, git, until } from "./repo-fixture.mjs";

const USER = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal" };

async function settle(hub) {
  for (let n = 0; n < 50; n++) {
    await hub.flushed();
    if (!hub.live.repo?.lines?.size) return;
    await Promise.all(hub.live.repo.lines.values());
  }
  assert.fail("landing lines did not settle");
}

test("H1 landing and delivery stay parked during zone or swarm halt and resume after the lift", async t => {
  const hub = kernel(t), repo = hub.modules.repo, user = mkdtempSync(join(root, "halt-"));
  openZone(hub, "core");
  person(hub, "writer");
  person(hub, "writer2");
  git(user, "init", "-qb", "main");
  add(user, "one", "base");
  await hub.do("repo.set", { words: ["core"], options: { path: user } });
  repo.start(hub);

  const hand = async (title, branch, file, writer) => {
    const task = addTask(hub, { title, zone: "core", branch, owner: writer, state: "doing" }, "user");
    const place = await repo.place(hub, { task: task.id, zone: task.zone, session: writer, role: "work" });
    const caller = { name: writer, cwd: place.cwd };
    add(place.cwd, file, title);
    const given = await repo.handNear(hub, { task: task.id }, caller);
    await repo.receive(hub, { zone: task.zone, ...given }, caller);
    return task;
  };
  const waitLanded = async count => {
    await until(hub, () => hub.events.count("kind='repo.landed'") === count);
    for (let n = 0; n < 20 && hub.live.repo.lines.size; n++) {
      await Promise.all(hub.live.repo.lines.values());
      await hub.flushed();
    }
    assert.equal(hub.live.repo.lines.size, 0);
    assert.deepEqual(hub.events.all("WHERE kind='repo.failed'").map(e => e.detail), []);
  };

  const first = await hand("First", "topic", "one", "writer");
  const trunk0 = git(user, "rev-parse", "main");
  move(hub, first.id, "landing", "hub");
  const zoneHalt = hub.modules.human.halt(hub, "zone/core", { why: "check", skipFreeze: true }, USER);
  await settle(hub);
  await new Promise(done => setTimeout(done, 50));
  await settle(hub);
  assert.equal(git(user, "for-each-ref", "--format=%(refname)", "refs/swarm"), "");
  assert.equal(git(user, "rev-parse", "main"), trunk0);
  assert.equal(hub.events.count("kind='repo.landed'"), 0);
  assert.equal(git(user, "show", "main:one"), "base");
  assert.equal(hub.tables.landing.count("state='landed'"), 0);

  hub.modules.human.lift(hub, zoneHalt.id, USER, { why: "go on" });
  await waitLanded(1);
  assert.equal(git(user, "show", "refs/swarm/main:one"), "First");
  assert.equal(hub.tables.task.get(first.id).state, "done");

  const second = await hand("Second", "topic2", "two", "writer2");
  const trunk1 = git(user, "rev-parse", "refs/swarm/main");
  move(hub, second.id, "landing", "hub");
  const allHalt = hub.modules.human.halt(hub, "*", { why: "all", skipFreeze: true }, USER);
  await settle(hub);
  await new Promise(done => setTimeout(done, 50));
  await settle(hub);
  assert.equal(git(user, "rev-parse", "refs/swarm/main"), trunk1);
  assert.equal(hub.events.count("kind='repo.landed'"), 1);

  hub.modules.human.lift(hub, allHalt.id, USER, { why: "go on" });
  await waitLanded(2);
  assert.equal(git(user, "show", "refs/swarm/main:two"), "Second");
  assert.equal(hub.tables.task.get(second.id).state, "done");
});
