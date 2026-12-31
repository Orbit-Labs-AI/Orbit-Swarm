// Drives two real stores, two scoped checkouts, command proofs and a loopback refusal.
import { kernel, person, root } from "../kernel.mjs";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addTask, move } from "../../modules/task.mjs";
import { openZone } from "../../modules/zone.mjs";
import { add, git } from "../repo-fixture.mjs";
import { remote } from "../repo-remote.mjs";
import { credentialHost } from "../../modules/repo/host.mjs";
import { storeOf } from "../../modules/repo/workplace.mjs";
import { queue } from "../../modules/repo/line.mjs";

async function drain(h, expectedFailed = []) {
  for (let i = 0; i < 30; i++) {
    if (h.live.repo.lines.size) await Promise.all(h.live.repo.lines.values());
    else {
      const job = h.work.table.first("WHERE kind LIKE 'check.%' AND state IN ('open','begun') ORDER BY id");
      if (!job) break;
      await h.work.wait(job.id);
    }
  }
  assert.equal(h.live.repo.lines.size, 0);
  assert.deepEqual(
    h.events.all("WHERE kind='repo.failed'").map(e => ({ ref: e.ref, code: e.code, detail: e.detail })),
    expectedFailed
  );
}

test("H3 linked repositories verify both scoped trees and only a definitive refusal queues one checked compensation", { timeout: 40000 }, async t => {
  const h = kernel(t), repo = h.modules.repo, zone = "core";
  openZone(h, zone);
  person(h, "worker");
  await h.modules.resource.report(h, { cores: 1, cpu: 0, memory: 8, free: 8, totalDisk: 100, disk: 90, has: [] }, []);
  const sources = {};
  for (const name of ["api", "web"]) {
    const path = mkdtempSync(join(root, name + "-"));
    git(path, "init", "-qb", "main");
    add(path, "value", "initial");
    await h.do("repo.set", { words: [zone], options: { path, name, ...(name === "web" && { remote: "org/project" }) } });
    sources[name] = path;
  }
  const server = await remote(t, root, sources.web);
  const config = name => h.tables.repo.get("core/" + name);
  const timers = new Map();
  h.later = (id, delay, fn) => { if (fn) timers.set(id, fn); else timers.delete(id); };
  h.modules.member = { ...h.modules.member, private: () => false };
  const host = credentialHost(h, { getSecret: async () => server.token }, server.endpoint);
  const off = repo.connect(h, config("web").remote_host, { ...host, approve: () => true });
  t.after(off);
  repo.start(h);
  const submit = async (name, consumer) => {
    const peer = name === "web" ? "api" : "web";
    const check = "pair: `grep -q " + peer + " .swarm-peer/" + peer + "/value && test ! -d .swarm-peer/" + peer + "/.git`";
    const task = addTask(h, { title: name, zone, branch: "topic-" + name, state: "doing", owner: "worker",
      spec: { repo: name, git: consumer && { with: consumer.id }, checks: [check] } }, "user");
    const view = await repo.place(h, { task: task.id, zone, session: task.owner, role: "work" });
    add(view.cwd, "value", name);
    const caller = { name: task.owner, cwd: view.cwd };
    const hand = await repo.handNear(h, { task: task.id }, caller);
    await repo.receive(h, { ...hand, zone }, caller);
    return task;
  };
  const web = await submit("web"), api = await submit("api", web);
  move(h, web.id, "landing", "hub");
  await drain(h);
  assert.equal(h.tables.landing.count(), 0, "consumer must wait");
  move(h, api.id, "landing", "hub");
  await drain(h);
  const provider = h.tables.landing.first("WHERE repo='core/api' ORDER BY id");
  assert.equal(provider.state, "landed");
  assert.equal(h.tables.task.get(api.id).state, "done");
  const consumer = h.tables.landing.first("WHERE repo='core/web' ORDER BY id");
  assert.equal(consumer.state, "pushing");
  assert(h.tables.run.count("state='passed'") >= 2);
  const intent = h.tables.forge_outbox.first("WHERE op='advance'");
  h.tables.forge_outbox.set(intent.id, { state: "uncertain" });
  await queue(h, config("web"));
  await drain(h);
  assert.equal(h.tables.task.count(), 2, "ambiguous outcomes must not start an inverse");
  server.refuse = true;
  h.tables.forge_outbox.set(intent.id, { state: "queued" });
  await timers.get("forge/" + config("web").remote_host)();
  assert.equal(h.tables.forge_outbox.get(intent.id).state, "refused");
  const refusedEvent = [{ ref: "repo/core/web", code: "push.refused", detail: "Remote publication refused" }];
  await drain(h, refusedEvent);
  assert.equal(h.tables.landing.get(consumer.id).state, "held");
  assert.equal(h.tables.task.get(web.id).state, "held");
  const fix = h.tables.task.first("WHERE kind='fix'");
  assert.equal(fix.state, "done");
  const undo = h.tables.landing.first("WHERE repo='core/api' ORDER BY id DESC");
  assert.notEqual(undo.proof, provider.proof);
  assert.equal(h.tables.proof.get(undo.proof).state, "met");
  const store = storeOf(h, config("api"));
  assert.equal(git(store.dir, "show", store.ref + ":value"), "initial");
  await queue(h, config("web"));
  await drain(h, refusedEvent);
  assert.equal(h.tables.task.count("kind='fix'"), 1);
  assert.deepEqual(server.writes, ["refs"]);
});
