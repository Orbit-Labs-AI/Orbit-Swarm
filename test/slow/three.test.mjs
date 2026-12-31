import "../home.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { pair } from "../pair.mjs";

test("M7.4 S47 a writing member follows a live move to a new entrance without joining again", { timeout: 32000 }, async t => {
  const peers = await pair(0, { three: true });
  t.after(peers.close);
  const { a, b, laptop } = peers;
  await b.client.do("public.on", { url: "tls://127.0.0.1:0", port: 0 });
  const target = await b.client.read("public");
  const write = n => laptop.client.do("task.add", { title: "In transit " + n, zone: "core" }, { key: "write-" + n, retryFor: 0 });
  await write(0);
  const [move, during] = await Promise.allSettled([
    a.client.do("server.move", { hub: "spare" }), write(1)
  ]);
  assert.equal(move.status, "fulfilled", move.reason?.message);
  assert.equal(move.value.forwardUrl, "tls://127.0.0.1:" + target.port);
  assert.equal(during.status, "fulfilled", during.reason?.message);
  await laptop.client.refresh();
  assert.ok(laptop.client.table.functions.some(f => f.name === "task.add"));
  const task = await write(2);
  assert.equal((await write(2)).id, task.id);
  const { rows } = await laptop.client.read("tasks", { zone: "core" });
  assert.deepEqual(rows.map(r => r.title).sort(), ["In transit 0", "In transit 1", "In transit 2"]);
  assert.equal((await b.client.read("health")).line.nodes, 1);
  assert.equal((await b.client.do("lead.show")).lead, "spare");
  await assert.rejects(a.client.do("task.add", { title: "Stale", zone: "core" }), /demoted/);
});

test("P46 one voter refuses a new decision before staging, while local work continues", async t => {
  const peers = await pair(0, { three: true });
  t.after(peers.close);
  const { a: { client }, b, c } = peers;
  await Promise.all([b,c].map(async ({ child }) => {
    const ended = once(child, "exit", { signal: AbortSignal.timeout(5000) });
    child.disconnect();
    await ended;
  }));
  const online = async () => (await client.read("machines")).rows.filter(m => m.votes && m.online).length;
  await t.waitFor(async () => assert.equal(await online(), 1), { timeout: 3000 });
  const invite = () => client.do("member.invite", { name: "editor", zone: ["core"], right: "work" }, { key: "one-invitation" });
  await assert.rejects(invite(), { status: 503, message: /1 of 3 voting machines/ });
  assert.equal((await client.do("lead.show")).pending, false);
  assert.ok((await client.do("task.add", { title: "Local work", zone: "core" })).id);
  assert.ok((await client.do("say", { text: "Local note", zone: "core", to: ["@me"] })).id);
  await b.restart();
  await t.waitFor(async () => {
    assert.equal(await online(), 2);
    assert.equal((await client.do("lead.show")).lead, "main");
  }, { timeout: 12000 });
  assert.ok((await invite()).code);
  await assert.rejects(invite(), { status: 409, error: "again", message: "already issued" });
});

test("P46 the next majority finishes a durably accepted setting after the leader dies before applying it", { timeout: 39000 }, async t => {
  const peers = await pair(0, { three: true });
  try {
    const { a, b, c } = peers;
    for (const voter of [a, b, c])
      assert.deepEqual((await voter.client.do("lead.show")).voters, ["main", "spare", "third"]);
    await a.armCrash();
    const death = once(a.child, "exit", { signal: AbortSignal.timeout(4000) });
    const call = a.client.do("set", { name: "dayBudget", value: "$7" }, { key: "budget", retryFor: 0 });
    await assert.rejects(call);
    assert.equal((await death)[1], "SIGKILL");
    const start = performance.now(), deadline = AbortSignal.timeout(15000);
    await Promise.all([b, c].map(hub => hub.applied("dayBudget", "$7", deadline)));
    t.diagnostic("The two surviving copies applied the unfinished proposal after " + Math.ceil(performance.now() - start) + " ms.");
    const leader = await t.waitFor(async () => {
      const [left, right] = await Promise.all([b, c].map(hub => hub.client.do("lead.show")));
      assert.ok(["spare", "third"].includes(left.lead), JSON.stringify(left));
      assert.equal(right.lead, left.lead);
      return left;
    }, { timeout: Math.max(1, 15000 - (performance.now() - start)) });
    const returned = await a.restart();
    await returned.applied("dayBudget", "$7", AbortSignal.timeout(15000), leader.lead);
    const writer = leader.lead === "spare" ? b : c;
    const follow = () => writer.client.do("set", { name: "dayBudget", value: "$8" }, { key: "next" });
    try { await follow(); }
    catch (error) { assert.equal(error.error, "maybe"); }
    await returned.applied("dayBudget", "$8", AbortSignal.timeout(6000));
    assert.equal((await follow()).again, true);
    const old = await returned.client.do("lead.show");
    assert.equal(old.lead, leader.lead);
    assert.equal(old.pending, false);
  } finally { await peers.close(); }
});
