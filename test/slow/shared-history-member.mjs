// Requires the regular process wall. Enrollment and dispatch use the production TLS transport.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { kernel, root } from "../kernel.mjs";
import { dispatchProgram } from "../../surface/program.mjs";
import { dispatch } from "../../modules/dispatch.mjs";
import { handAgent } from "../../modules/dispatch/agent.mjs";
import { stop } from "../../host/process.mjs";

const data = r => r.data ?? r;

test("an enrolled member receives shared context in its own sandbox and reports only summaries", { timeout: 90000 }, async t => {
  const home = kernel(t);
  home.live.play = true;
  await home.start();
  const write = async (name, args, caller) => data(await home.do(name, { args }, caller));
  await write("zone.open", { id: "docs", title: "Documents" });
  await write("public.on", { url: "tls://127.0.0.1:0", bind: "127.0.0.1", port: 0 });
  t.after(() => home.live.closePublic?.());
  await write("history.enable", {});
  const { code } = await write("member.invite", { name: "alice", zone: ["docs"], confirm: false });
  const folder = join(root, "history-laptop");
  await dispatchProgram(["join", code, "--name", "laptop", "--store", "file"], { root: folder });
  let member;
  t.after(async () => {
    const shifts = member.live.shifts;
    shifts?.detach();
    for (const row of member.store.all("SELECT * FROM shift WHERE ended IS NULL AND pid IS NOT NULL"))
      await stop(shifts.folder(row), row);
    await member.modules.node.stop(member);
  });
  member = kernel(t, join(folder, "state", "board.db"));
  member.live.play = true;
  member.live.writerHome = join(folder, "local");
  delete member.hand;
  await member.modules.resource.report(member, { cores: 8, cpu: 0, memory: 16, free: 12,
    disk: 80, totalDisk: 100, has: ["clean"] }, []);
  const offer = { harness: "play", model: "play", account: "play", family: "play" };
  member.tables.harness.put({ id: "play", version: "1", state: "good", good: { version: "1" },
    use: 1, accounts: ["play"], models: [{ id: "play", ...offer }] });
  member.modules.dispatch.start(member);
  await member.modules.session.start(member);
  await member.modules.node.start(member);
  const alice = { name: "alice", person: "alice", trust: "member", proof: "device", end: "alice.laptop" };
  const { id: task } = await write("task.add", { title: "Check the format", zone: "docs",
    line: ["on: alice.laptop", "walls: clean"] }, alice);
  const first = await write("history.publish", { task, text: "Remote version three" });
  home.setTo("dispatch", true);
  dispatch(home);
  home.setTo("dispatch", false);
  const name = home.tables.task.get(task).owner;
  assert.ok(name, home.live.queue.get(task));
  const session = () => home.tables.session.get(name);
  assert.equal(session().end, alice.end);
  const job = home.work.table.first("WHERE kind='dispatch.agent' AND ref=?", "session/" + name);
  await home.work.wait(job.id);
  const shift = member.store.get("SELECT pid,lease,why FROM shift WHERE session=?", name);
  assert.ok(shift?.pid, shift?.why);
  assert.equal(member.tables.task.count(), 0);
  assert.equal(home.store.value("SELECT count(*) FROM shift"), 0);
  const entries = () => home.read("history.list", { at: home.read("history.snapshot", { task }).at })
    .rows.flatMap(b => b.entries);
  async function echoed(id) {
    for (let i = 0; i < 120; i++) {
      const result = entries().find(e => e.kind === "input.observed" && e.links.some(l => l.target === id));
      if (result && session().state === "idle" && member.tables.history_outbox.count() === 0) return result;
      await delay(120);
    }
    assert.fail(JSON.stringify({ state: session().state, reason: session().why,
      kinds: entries().map(e => e.kind), queued: member.tables.history_outbox.count(),
      error: member.live.memberClient.error?.message }));
  }
  const one = await echoed(first.id);
  const second = await write("history.publish", { task, text: "Remote version four" });
  assert.ok(await handAgent(home, session(), "Check the next update", { ids: [] }));
  const two = await echoed(second.id);
  assert.equal(one.actor, name);
  assert.equal(two.actor, name);
  assert.equal(two.binding.lease, one.binding.lease);
  assert.equal(two.binding.task, task);
  assert.deepEqual(two.binding.epoch, home.tables.lease.get(shift.lease).epoch);
  assert.ok(!two.links.some(l => l.target === first.id));
  assert.equal(entries().filter(e => e.kind === "input.observed").length, 2);
  assert.ok(entries().some(e => e.kind === "execution.tool"));
  assert.doesNotMatch(JSON.stringify(entries()), /Check the next update|brief\.md/);
  assert.equal(member.tables.history_entry.count(), 0);
  assert.equal(member.tables.history_remote.count(), 2);
  home.modules.session.close(home, name, "done");
  const jobEnd = home.work.table.first("WHERE kind='dispatch.end' AND ref=?", "session/" + name);
  await home.work.wait(jobEnd.id);
  assert.equal(member.tables.lease.get(shift.lease).state, "ended");
  await member.live.memberClient.syncState();
  assert.equal(member.tables.history_remote.count(), 0);
  assert.equal(member.tables.history_outbox.count(), 0);
  assert.equal(entries().filter(e => e.kind === "input.observed").length, 2);
});
