import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, person } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";

function administrator(h) {
  const at = h.now(), id = "ops";
  h.tables.person.add({ id, at, salt: "o" });
  h.tables.granted.add({ person: id, zone: "*", level: 5, by: "user", at });
  return { name: id, person: id, trust: "member", proof: "device" };
}

test("S120 a verdict attached to the public task number counts once in the track record", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  person(h, "ada");
  const task = addTask(h, { id: "core-1", zone: "core", title: "Build parser", kind: "build" }, "user");
  h.tables.task.set(task.id, { owner: "ada", state: "done", finished: h.now() });
  const proof = h.tables.proof.add({ key: "p-1", at: h.now(), zone: "core", person: "user", by: "hub",
    about: "task/T" + task.number, round: 1, kind: "real", subject: { kind: "tree" }, sheet: {}, state: "met" });
  for (const [by, result] of [["first", "fail"], ["second", "pass"]]) {
    h.tables.verdict.add({ at: h.now(), proof, zone: "core", name: "tests", digest: "d1", how: "agent", by, result });
  }
  const { totals } = await h.do("agent.record", { args: { agent: "@ada" } }, local);
  assert.deepEqual([totals.done, totals.rework, totals.firstRate], [1, 1, 0]);
});

test("M1 a global admin sees the root stand-in and the actual holder can see the root post", async t => {
  const h = kernel(t), ops = administrator(h);
  openZone(h, "core", {}, "user");
  person(h, "chief", { root: "chief", role: "lead", zone: null, person: "user" });
  h.tables.post.add({ session: "chief", zone: "", role: "lead", chiefRole: "lead", state: "held", since: 1, by: "user" });
  const chief = { name: "chief", person: "user", trust: "own", role: "lead" };
  assert.equal((await h.do("zone.list", {}, ops)).find(z => z.id === "core").up, "chief");
  assert.ok((await h.do("agent.posts", {}, chief)).some(p => p.session === "chief" && p.role === "lead"));
});

for (const verb of ["zone.open", "vault.open", "zone.set"]) test("M1 keep the isolating administrator in " + verb, async t => {
  const h = kernel(t), ops = administrator(h);
  if (verb === "zone.set") openZone(h, "lab", {}, "user");
  await h.do(verb, { args: { id: "lab", isolated: true } }, ops);
  assert.equal((await h.do("zone.list", { args: { id: "lab" } }, ops)).length, 1);
  assert.equal(h.tables.granted.first("WHERE zone='lab' AND person='ops'").level, 5);
});

test("M1 a running solo hub retains only the creator's original grant duration", async t => {
  const h = kernel(t);
  await h.start();
  const ops = administrator(h), until = h.now() + 60000;
  h.store.run("UPDATE granted SET until=? WHERE person='ops'", until);
  await h.do("zone.open", { args: { id: "private", isolated: true } }, ops);
  assert.equal(h.tables.granted.first("WHERE zone='private' AND person='ops'").until, until);
  assert.equal((await h.do("zone.list", { args: { id: "private" } }, ops))[0].id, "private");
});

test("D2 approving an agent request rechecks the bound node", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  openZone(h, "core.ask", { joins: "ask" }, "user");
  const at = h.now();
  h.tables.person.add({ id: "bob", at, salt: "b" });
  h.tables.granted.add({ person: "bob", zone: "core", level: 3, by: "user", at });
  h.tables.device.add({ id: "node-1", person: "bob", kind: "node", state: "open", at, pin: "fixture" });
  const worker = { name: "bob/worker", person: "bob", trust: "member", end: "node-1" };
  person(h, worker.name, worker);
  h.tables.post.add({ session: worker.name, zone: "core", role: "build", state: "held", since: at, by: "user" });
  const args = { agent: worker.name, post: "core.ask/build" };
  const asked = await h.do("agent.join", { args }, worker);
  assert.equal(asked.state, "asked");
  assert.equal((await h.do("agent.join", { args: { ...args, approve: asked.requestId } }, local)).state, "held");
});

test("P18 an open zone stays listed before the first event after a cut", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  openZone(h, "docs", {}, "user");
  await h.do("chapter.close", { args: { name: "First" } });
  for (const args of [{}, { id: "core" }]) assert.ok((await h.do("zone.list", { args })).some(z => z.id === "core"));
});
