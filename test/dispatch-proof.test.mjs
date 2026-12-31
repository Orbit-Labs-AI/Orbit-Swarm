import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, testOffers, person } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { account, dispatch } from "../modules/dispatch.mjs";
import { report, rest, wake, reserve, release } from "../modules/resource.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask, load, handIn, move } from "../modules/task.mjs";

const look = { cores: 10, cpu: 0, memory: 32, free: 26, disk: 100, totalDisk: 160 };

test("P5 a board without a verifier ends the proof with a reason and a next step", t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  h.setTo("dispatch", true);
  const id = h.modules.check.startProof(h, {
    subject: { kind: "entry", place: "core:/plan.md", version: 1, digest: "abc" },
    kind: "real", zone: "core", person: "user", by: "user", sheet: h.modules.check.sheet(h, ["clear: Steps are clear"])
  });
  const row = h.tables.proof.get(id);
  assert.equal(row.state, "undecided");
  assert.deepEqual(row.lacked, ["clear"]);
  assert.ok(row.ended && !h.live.waitingProofs.has(id));
  const words = h.reads.get("proof").words(h.read("proof", { what: "P" + id }));
  assert.match(words, /verifier.*harness.*--again/i);
});

test("P5 recovery ignores a superseded task proof and requests a different family first", t => {
  const h = kernel(t);
  openZone(h, "core");
  person(h, "writer", { family: "deepseek", model: "deepseek" });
  const task = addTask(h, { zone: "core", title: "Recovered work", owner: "writer", state: "verify", class: "plain" }, "user");
  const base = { about: "task/T" + task.number, kind: "real", zone: "core", person: "user", by: "writer",
    sheet: h.modules.check.sheet(h, ["clear: Steps are clear"]) };
  const open = version => h.modules.check.startProof(h, { ...base, subject: { kind: "entry", place: "core:/plan.md", version, digest: "v" + version } });
  const old = open(1), current = open(2);
  h.tables.task.set(task.id, { proof: "sheet", spec: { ...task.spec, proof: current } });
  delete h.live.waitingProofs;
  h.modules.dispatch.start(h);
  assert.equal(h.tables.proof.get(old).state, "void");
  assert.deepEqual([...h.live.waitingProofs.keys()], [current]);
  assert.deepEqual(h.live.waitingProofs.get(current).data.apart, ["deepseek"]);
});

test("P5 a completed task's orphan proof cannot block fresh dispatch", async t => {
  const h = kernel(t);
  await testOffers(h, look);
  openZone(h, "core");
  const task = addTask(h, { title: "Old work", zone: "core", state: "verify" }, "user");
  const proof = h.modules.check.startProof(h, { about: "task/T" + task.number, kind: "real", zone: "core", person: "user",
    by: "writer", subject: { kind: "entry", place: "core:/old.md", version: 1 }, sheet: h.modules.check.sheet(h, ["clear: Clear"]) });
  h.tables.task.set(task.id, { state: "done" });
  const fresh = addTask(h, { title: "New work", zone: "core", state: "ready", priority: 2 }, "user");
  h.after = () => {};
  h.setTo("dispatch", true);
  dispatch(h);
  assert.equal(h.tables.proof.get(proof).state, "void");
  assert.equal(h.live.waitingProofs.size, 0);
  assert.equal(h.tables.task.get(fresh.id).state, "doing");
});

test("P5 an unserved member proof cannot wait forever or use the owner's account", async t => {
  const h = kernel(t);
  await testOffers(h, look);
  openZone(h, "core", {}, "user");
  h.tables.person.add({ id: "alice", at: 1, salt: "a" });
  h.tables.granted.add({ person: "alice", zone: "core", level: 3, at: 1, by: "user" });
  h.setTo("dispatch", true);
  const id = h.modules.check.startProof(h, { subject: { kind: "entry", place: "core:/plan.md", version: 1, digest: "abc" },
    kind: "real", zone: "core", person: "alice", by: "alice", sheet: h.modules.check.sheet(h, ["clear: Steps are clear"]) });
  const proof = h.tables.proof.get(id);
  assert.equal(proof.state, "undecided");
  assert.equal(proof.facts.missingJudge, "harness");
  assert.equal(h.tables.lease.count("what='verify'"), 0);
});

test("C6 a proof need gets a verifier of an eligible family exactly once", async t => {
  const hub = kernel(t);
  await testOffers(hub, look);
  openZone(hub, "core", {}, "user");
  hub.setTo("dispatch", true);
  hub.after = () => {};
  const { sheet, startProof } = hub.modules.check;
  const request = { subject: { kind: "entry", place: "core:/plan.md", version: 2, digest: "abc" },
    kind: "real", zone: "core", person: "user", by: "author", epoch: [1, 2], level: "hard",
    authorFamilies: ["claude"], sheet: sheet(hub, ["clear: Steps are clear"]) };
  const proof = startProof(hub, request);
  hub.modules.check.decide(hub, proof);
  const { asked } = hub.tables.proof.get(proof);
  assert.equal(asked.length, 1);
  assert.notEqual(asked[0].family, "claude");
  assert.equal(hub.tables.session.get(asked[0].agent).role, "verify");
  assert.equal(hub.tables.lease.count("session=? AND state='held'", asked[0].agent), 1);
  hub.setTo("dispatch", false);
  const hidden = startProof(hub, { ...request, private: true, round: 2 });
  hub.setTo("dispatch", true);
  hub.emit("proof.needed", { ref: "proof/" + hidden, by: "user", zone: null,
    data: { proof: hidden, zone: "core", private: true, person: "user", names: ["clear"], kind: "agent",
      apart: ["claude"], exclude: ["author"] } });
  assert.equal(hub.tables.proof.get(hidden).asked.length, 1);
  assert.equal(hub.tables.session.get(hub.tables.proof.get(hidden).asked[0].agent).zone, "core");
});

test("P2 rest returns account jobs but retains memory, waking rechecks competing work", async t => {
  const hub = kernel(t);
  await report(hub, look, [{ id: "here/seat", kind: "account", have: { jobs: 1 } }]);
  const need = { person: "user", what: "work", account: "seat", memory: 6, cores: 1 };
  const a = reserve(hub, need);
  assert.ok(a.held);
  assert.ok(rest(hub, a.id));
  assert.equal(hub.tables.lease.get(a.id).takes.here.memory, 6);
  const b = reserve(hub, need);
  assert.ok(b.held);
  assert.equal(wake(hub, a.id), false);
  await release(hub, b.id, { clean: true });
  assert.equal(wake(hub, a.id), true);
  assert.equal(reserve(hub, need).held, undefined);
});

test("C6 a proof about a task number reserves the raw task id; choice and leases respect the caller", async t => {
  const hub = kernel(t);
  await testOffers(hub, look);
  hub.setTo("dispatch", true);
  hub.after = () => {};
  const task = addTask(hub, { id: "small", title: "small", zone: "core", state: "verify", proof: "sheet",
    class: "open", model: "astra" }, "user");
  const { sheet, startProof } = hub.modules.check;
  const proof = startProof(hub, { subject: { kind: "entry", place: "core:/note.md", version: 1, digest: "abc" },
    kind: "real", zone: "core", person: "user", by: "author", epoch: [1,3], about: "task/T" + task.number,
    authorFamilies: ["claude"], sheet: sheet(hub, ["clear: Steps are clear"]) });
  const lease = hub.tables.lease.first("WHERE state='held'");
  assert.equal(lease.task, task.id);
  assert.equal(hub.tables.proof.get(proof).asked[0].agent, lease.session);
  assert.equal(hub.read("leases", { task: task.id }).rows[0].id, lease.id);
  assert.equal(hub.read("leases", {}, { owner: false }).rows.length, 0);
  const detail = hub.read("choice", { id: task.id });
  assert.ok(detail.offers.some(o => o.model === "astra" && o.hours > 0));
  assert.throws(() => hub.read("choice", { id: task.id }, { owner: false }), /no such task/);
});

test("C6 one pinned proof, its invitation and the lease all refer to the same assigned task epoch", async t => {
  const h = kernel(t);
  await testOffers(h, look);
  const writer = person(h, "maker");
  h.tx(() => load(h, "# Work\n## core: Core\n### read: Read\nwhy: scope\ndone: clear: Reader can undo the last change", local));
  move(h, "read", "doing", "hub", { owner: writer.name });
  h.setTo("dispatch", true);
  h.after = () => {};
  h.tx(() => handIn(h, "read", writer.name, { note: "Read this result" }));
  const task = h.tables.task.get("read");
  const proof = h.tables.proof.get(task.spec.proof);
  assert.equal(task.proof, "sheet");
  assert.equal(proof.asked.length, 1);
  const seat = h.tables.lease.first("WHERE task='read' AND what='verify'");
  assert.equal(task.verifier, seat.session);
  assert.deepEqual(task.given.verify, seat.epoch);
  assert.deepEqual(proof.asked[0].epoch, seat.epoch);
  assert.equal(proof.asked[0].agent, task.verifier);
});

test("S10 a task, its request and the person's allowance intersect in the same lease transaction", async t => {
  const h = kernel(t);
  h.setTo("dayBudget", "$6");
  await report(h, look);
  addTask(h, { id: "scope", title: "Scope", zone: "core", kind: "request", state: "doing", spec: { limits: { budget: { cost: 5 } } } }, "user");
  addTask(h, { id: "leaf", title: "Leaf", zone: "core", parent: "scope", state: "ready", spec: { limits: { budget: { cost: 4 } } } }, "user");
  const claim = { what: "work", person: "user", zone: "core", task: "leaf", expected: { dollars: .8 } };
  const grants = Array.from({ length: 4 }, () => reserve(h, claim));
  assert.equal(grants.filter(r => r.held).length, 3);
  assert.ok(Math.abs(h.modules.task.budget(h, "leaf").limits[0].reserved.cost - 3.6) < 1e-7);
  const first = grants[0];
  const update = { id: first.id, seq: 1, epoch: first.epoch, used: { dollars: 1 } };
  assert.ok(h.modules.resource.renew(h, update).stop);
  assert.ok(h.modules.resource.renew(h, update).stop);
  for (const level of h.modules.task.budget(h, "leaf").limits) {
    assert.equal(level.spent.cost, 1);
    assert.ok(level.reserved.cost + level.spent.cost <= 4);
  }
});

test("C6 a blocked proof is assigned exactly once when a place returns, including a restart", async t => {
  const h = kernel(t);
  await testOffers(h, look);
  openZone(h, "core", {}, "user");
  h.setTo("dispatch", true);
  h.setTo("most", 0);
  h.after = () => {};
  const { sheet, startProof } = h.modules.check;
  const proof = startProof(h, { subject: { kind: "entry", place: "core:/note.md", version: 3, digest: "abc" },
    kind: "real", zone: "core", person: "user", by: "maker", epoch: [1,3], sheet: sheet(h, ["clear: Steps are clear"]) });
  assert.equal(h.tables.proof.get(proof).asked.length, 0);
  h.setTo("most", 2);
  dispatch(h);
  dispatch(h);
  assert.equal(h.tables.proof.get(proof).asked.length, 1);
  h.setTo("most", 0);
  const other = startProof(h, { subject: { kind: "entry", place: "core:/second.md", version: 2, digest: "def" },
    kind: "real", zone: "core", person: "user", by: "maker", epoch: [1,4], sheet: sheet(h, ["small: Small patch"]) });
  delete h.live.waitingProofs;
  h.setTo("most", 2);
  await h.modules.dispatch.start(h);
  dispatch(h);
  assert.equal(h.tables.proof.get(other).asked.length, 1);
  assert.equal(h.tables.lease.count("what='verify' AND ended IS NULL"), 2);
});

test("J2 C6 a verified non-catalogue offer supplies a planner, author and independent verifier without another account", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  assert.equal(account(hub, "astra"), undefined, "a model in the catalogue is not a verified installation");
  hub.tables.harness.put({ id: "play", use: 1, version: "1", state: "good", good: { version: "1" },
    accounts: ["play"], models: [{ id: "play", family: "play" }] });
  await report(hub, look);
  hub.setTo("dispatch", true);
  hub.after = () => {};
  assert.equal(account(hub, "play"), "play/play");
  assert.equal(account(hub, "astra"), undefined);
  const plan = addTask(hub, { id: "request", title: "Plan", kind: "request", zone: "core", state: "ready" }, "user");
  assert.equal(hub.read("choice", { id: plan.id }).offers[0].model, "play");
  dispatch(hub);
  const planner = hub.tables.session.get(hub.tables.task.get(plan.id).owner);
  assert.equal(planner.harness, "play");
  assert.equal(planner.role, "plan");
  const task = addTask(hub, { id: "piece", title: "Implement", zone: "core" }, "user");
  dispatch(hub);
  const writer = hub.tables.session.get(hub.tables.task.get(task.id).owner);
  assert.equal(writer.model, "play");
  move(hub, task.id, "verify", writer.name, { proof: "sheet" });
  const { sheet, startProof } = hub.modules.check;
  const proof = startProof(hub, { subject: { kind: "entry", place: "core:/note.md", version: 3, digest: "abc" },
    kind: "real", zone: "core", person: "user", by: writer.name, epoch: [1,3], level: "open",
    about: "task/T" + task.number, authorFamilies: ["play"], sheet: sheet(hub, ["clear: Steps are clear"]) });
  const [invite] = hub.tables.proof.get(proof).asked;
  assert.notEqual(invite.agent, writer.name);
  assert.equal(invite.family, "play");
  assert.equal(invite.sameFamily, true);
  assert.equal(hub.tables.session.get(invite.agent).harness, "play");
});

test("S10 an unpriced urgent child cannot starve a compatible task outside its request", async t => {
  const h = kernel(t);
  await testOffers(h);
  h.after = () => {};
  addTask(h, { id: "request", title: "Budget cap", kind: "request", state: "doing", zone: "core",
    spec: { limits: { budget: { cost: 5 } } } }, "user");
  addTask(h, { id: "urgent", title: "Unknown charge", parent: "request", priority: 0, state: "ready", zone: "core" }, "user");
  addTask(h, { id: "possible", title: "Other work", priority: 2, state: "ready", zone: "core" }, "user");
  h.setTo("dispatch", true);
  dispatch(h);
  assert.equal(h.tables.task.get("possible").state, "doing");
  assert.equal(h.tables.task.get("urgent").lacks, "budget");
  assert.equal(h.tables.lease.count("task='urgent'"), 0);
});

test("J1 a harness with the resource service can acquire the same lease contract as runs", async t => {
  const h = kernel(t);
  await testOffers(h);
  const claim = await h.modules.resource.claim(h, { what: "work", person: "user", account: "openai-1" });
  assert.equal(h.tables.lease.get(claim.lease).takes["here/openai-1"].jobs, 1);
  await claim.release({ clean: true });
  assert.equal(h.tables.lease.count("ended IS NULL"), 0);
});

test("S10 a returned task renews only its current author's lease and fences the old sequence", async t => {
  const h = kernel(t);
  await testOffers(h);
  h.after = () => {};
  const author = person(h, "writer", { origin: "hub", state: "working", person: "user", task: "piece" });
  const task = addTask(h, { id: "piece", title: "Piece", owner: author.name, zone: "core",
    state: "verify", epoch: [1,2], given: { work: [1,1], verify: [1,2] } }, "user");
  const grant = reserve(h, { what: "work", person: "user", session: author.name, task: task.id, epoch: [1,1] });
  const tester = reserve(h, { what: "verify", person: "user", session: "tester", task: task.id, epoch: [1,2] });
  const request = { id: grant.id, seq: 1, epoch: [1,1], used: {} };
  assert.deepEqual(h.modules.resource.renew(h, request).allot, {});
  move(h, task.id, "doing", "hub", { epoch: [1,3], given: { work: [1,3] } });
  assert.deepEqual(h.tables.lease.get(grant.id).epoch, [1,3]);
  assert.deepEqual(h.tables.lease.get(tester.id).epoch, [1,2]);
  assert.ok(h.modules.resource.renew(h, request).stop);
  assert.deepEqual(h.modules.resource.renew(h, { ...request, epoch: [1,3] }).allot, {});
});

test("S10 repair follows the work slot; a missing slot fences fresh and repeated renewals", async t => {
  const h = kernel(t);
  await report(h, look);
  const task = addTask(h, { id: "piece", title: "Piece", zone: "core", owner: "author", state: "verify",
    epoch: [1,2], given: { work: [1,1], verify: [1,2] } }, "user");
  const lease = (what, session, epoch) => reserve(h, { what, session, epoch, person: "user", task: task.id });
  const renew = ({ id, epoch }, seq = 1) => h.modules.resource.renew(h, { id, epoch, seq, used: {} });
  const verify = lease("verify", "tester", [1,2]);
  const repair = lease("repair", "fixer", [1,1]);
  assert.deepEqual(renew(repair).allot, {});
  move(h, task.id, "doing", "hub", { epoch: [1,3], given: { work: [1,3] } });
  assert.equal(renew(verify).stop, "inactive lease");
  assert.equal(renew(repair).stop, "inactive lease");
  assert.equal(renew(repair, 2).stop, "inactive lease");
  const work = lease("work", "author", [1,3]);
  assert.deepEqual(renew(work).allot, {});
  move(h, task.id, "done", "hub");
  assert.equal(renew(work, 2).stop, "inactive lease");
});

test("S10 a blocked day names the missing price and rebooking wakes dispatch", async t => {
  const h = kernel(t);
  await testOffers(h, look);
  h.setTo("dayBudget", "$3");
  openZone(h, "core");
  h.modules.usage.book(h, { name: "prior", model: "example-new", person: "user", zone: "core" },
    [{ at: h.now(), input: 5, output: 1, write: 0, read: 0 }]);
  const task = addTask(h, { title: "Waiting", zone: "core", state: "ready" }, "user");
  h.setTo("dispatch", true);
  dispatch(h);
  assert.match(h.tables.task.get(task.id).waits, /swarm price set example-new/);
  assert.match(h.read("choice", { id: task.id }).waits.say, /swarm price set example-new/);
  h.later("dispatch");
  await h.do("price.set", { words: ["example-new"], options: { input: "1", read: "0", write: "0", output: "2", since: "2026-01-01" } });
  assert.ok(h.dueAt("dispatch"));
});

test("configured model prices admit tasks under dayBudget without inline harness prices", async t => {
  const h = kernel(t);
  await report(h, look);
  h.setTo("dayBudget", "$3");
  h.tables.harness.put({ id: "codex", use: 1, version: "1", state: "good", good: { version: "1" },
    accounts: ["codex"], models: [{ id: "gpt-5.6-luna" }] });
  await h.do("price.set", { words: ["gpt-5.6-luna"], options: { input: "0.25", read: "0.025", write: "0", output: "2", since: "2026-01-01" } });
  h.after = () => {};
  addTask(h, { id: "priced", title: "Priced task", zone: "core", state: "ready" }, "user");
  h.setTo("dispatch", true);
  dispatch(h);
  assert.equal(h.tables.task.get("priced").state, "doing");
  assert.equal(h.tables.task.get("priced").lacks, null);
});

test("P5 a transient budget reservation queues a verifier until the sibling releases it", async t => {
  const h = kernel(t);
  await report(h, look);
  openZone(h, "core", {}, "user");
  h.tables.harness.put({ id: "codex", use: 1, version: "1", state: "good", good: { version: "1" },
    accounts: ["codex"], models: [{ id: "gpt-5.6-luna" }] });
  h.setTo("dayBudget", "$1");
  await h.do("price.set", { words: ["gpt-5.6-luna"], options: { input: "0.25", read: "0.025", write: "0", output: "2", since: "2026-01-01" } });
  h.setTo("dispatch", true);
  h.after = () => {};
  const busy = reserve(h, { what: "agent", person: "user", zone: "core", paid: true,
    expected: { dollars: .95, hours: 1, tokens: 1000 }, turn: { dollars: .05 }, queue: false });
  assert.equal(busy.allot.dollars, .95);
  const id = h.modules.check.startProof(h, { subject: { kind: "entry", place: "core:/plan.md", version: 1, digest: "abc" },
    kind: "real", zone: "core", person: "user", by: "user", sheet: h.modules.check.sheet(h, ["clear: Steps are clear"]) });
  assert.equal(h.tables.proof.get(id).state, "asking");
  assert.ok(h.live.waitingProofs.has(id));
  await release(h, busy.id, { clean: true });
  dispatch(h);
  assert.equal(h.tables.proof.get(id).asked.length, 1);
});

test("proof verification respects prefer rules and configured prices under dayBudget", async t => {
  const h = kernel(t);
  await report(h, look);
  openZone(h, "core", {}, "user");
  h.setTo("dayBudget", "$3");
  h.tables.harness.put({ id: "codex", use: 1, version: "1", state: "good", good: { version: "1" },
    accounts: ["codex"], models: [{ id: "gpt-6.2-astra" }, { id: "gpt-5.6-luna" }] });
  await h.do("price.set", { words: ["gpt-5.6-luna"], options: { input: "0.25", read: "0.025", write: "0", output: "2", since: "2026-01-01" } });
  await h.do("prefer.add", { words: ["priority >= 0"], options: { only: "gpt-5.6-luna", why: "cheap" } });
  h.setTo("dispatch", true);
  h.after = () => {};
  const { sheet, startProof } = h.modules.check;
  const proof = startProof(h, { subject: { kind: "entry", place: "core:/note.md", version: 1, digest: "abc" },
    kind: "real", zone: "core", person: "user", by: "maker", epoch: [1, 1], authorFamilies: ["deepseek"],
    sheet: sheet(h, ["clear: Steps are clear"]) });
  dispatch(h);
  const [invite] = h.tables.proof.get(proof).asked;
  assert.ok(invite);
  assert.equal(h.tables.session.get(invite.agent).model, "gpt-5.6-luna");
});

test("S5-01 unpriced cross-zone Play usage, unpriced offers, and dayBudget $0 raise one notice per cause and settle when fixed", async t => {
  const h = kernel(t);
  await report(h, look);
  openZone(h, "ledger", {}, "user");
  h.live.play = true;
  h.tables.harness.put({ id: "play", use: 1, version: "1", state: "good", good: { version: "1" },
    accounts: ["play"], models: [{ id: "play", family: "play" }, { id: "play-review", family: "play-review" }] });
  h.after = () => {};
  // 1) Cross-zone trial booked capitalized "Play" with zone=""
  h.modules.usage.book(h, { name: "trial-1", model: "Play", person: "user", zone: "" },
    [{ id: "tr1", at: h.now(), input: 10, output: 6, read: 0, write: 0 }]);
  h.setTo("dayBudget", "$20");
  const t1 = addTask(h, { id: "t1", title: "First", zone: "ledger", state: "ready" }, "user");
  const t2 = addTask(h, { id: "t2", title: "Second", zone: "ledger", state: "ready" }, "user");
  h.setTo("dispatch", true);
  dispatch(h);
  assert.match(h.tables.task.get(t1.id).waits, /swarm price set Play/);
  assert.equal(h.read("choice", { id: t1.id }).waits.say, h.tables.task.get(t1.id).waits);
  const openPrice = h.tables.notice.all("WHERE state='open' AND source LIKE 'dispatch:price:%'");
  assert.equal(openPrice.length, 1, "one notice for both tasks blocked by unpriced Play");
  assert.equal(openPrice[0].about.length, 2);
  // Setting lowercase "play" rebooks "Play" turns and settles the notice
  await h.do("price.set", { words: ["play"], options: { input: "1", read: "0.1", write: "1", output: "2", since: "2026-01-01" } });
  dispatch(h);
  assert.equal(h.tables.notice.count("state='open' AND source LIKE 'dispatch:price:%'"), 0);
  assert.equal(h.tables.task.get(t1.id).state, "doing");

  // 2) dayBudget "$0" pauses remaining work with one notice, never silently
  h.setTo("dayBudget", "$0");
  const t3 = addTask(h, { id: "t3", title: "Third", zone: "ledger", state: "ready" }, "user");
  dispatch(h);
  assert.match(h.tables.task.get(t2.id).waits, /day's budget is \$0.*swarm set dayBudget/);
  assert.equal(h.read("choice", { id: t2.id }).waits.say, h.tables.task.get(t2.id).waits);
  assert.equal(h.tables.notice.count("state='open' AND source='dispatch:day:user'"), 1);
  h.setTo("dayBudget", "$20");
  dispatch(h);
  assert.equal(h.tables.notice.count("state='open' AND source='dispatch:day:user'"), 0);

  // 3) dayBudget "$20" with no earlier usage and unpriced model reports missing price, not exhausted day
  const h2 = kernel(t);
  await report(h2, look);
  openZone(h2, "ledger", {}, "user");
  h2.live.play = true;
  h2.tables.harness.put({ id: "play", use: 1, version: "1", state: "good", good: { version: "1" },
    accounts: ["play"], models: [{ id: "play", family: "play" }] });
  h2.setTo("dayBudget", "$20");
  const tu = addTask(h2, { id: "tu", title: "Unpriced model", zone: "ledger", state: "ready" }, "user");
  h2.setTo("dispatch", true);
  dispatch(h2);
  assert.equal(h2.tables.task.get(tu.id).lacks, "price");
  assert.match(h2.tables.task.get(tu.id).waits, /No price is recorded for play.*swarm price set play/);
  assert.equal(h2.tables.notice.count("state='open' AND source LIKE 'dispatch:price:%'"), 1);

  // 4) Member private task notice stays isolated from owner, other members, and guests
  const h3 = kernel(t);
  await report(h3, look);
  openZone(h3, "ledger", {}, "user");
  h3.tables.person.add({ id: "alice", title: "Alice", state: "open", at: 1, by: "user", salt: "s1" });
  h3.tables.person.add({ id: "bob", title: "Bob", state: "open", at: 1, by: "user", salt: "s2" });
  h3.tables.granted.add({ person: "alice", zone: "ledger", level: 3, by: "user", at: 1 });
  h3.tables.granted.add({ person: "bob", zone: "ledger", level: 3, by: "user", at: 1 });
  h3.tables.resource.put({ id: "alice.mac", kind: "machine", node: "alice.mac", person: "alice", state: "ready",
    have: { cores: 4, memory: 16, disk: 50 }, free: { cores: 4, memory: 16, disk: 50 }, has: ["git"], most: {}, load: { each: { memory: [1, 0], cores: [0.5, 0] }, others: { cores: 0, memory: 0 } }, n: 1, seen: h3.now() });
  h3.live.remoteHarnesses = new Map([["alice.mac", [{ id: "codex", version: "1", state: "good", good: { version: "1" }, use: 1,
    machine: "alice.mac", person: "alice", accounts: ["openai"], models: [{ id: "gpt-5.6-luna" }] }]]]);
  await h3.do("price.set", { words: ["gpt-5.6-luna"], options: { input: "1", read: "0", write: "0", output: "2", since: "2026-01-01" } });
  h3.setTo("dayBudget", "$0");
  addTask(h3, { id: "priv", title: "Secret Alice work", zone: "ledger", person: "alice", private: 1, state: "ready" }, "alice");
  h3.setTo("dispatch", true);
  dispatch(h3);
  const privNotices = h3.tables.notice.all("WHERE state='open' AND source LIKE 'dispatch:day:alice:priv:%'");
  assert.equal(privNotices.length, 1);
  assert.deepEqual(privNotices[0].to, ["alice"]);
});

test("Obs3 missing verifier keeps task proof waiting without failing check or opening repair, then invites manual verify session", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  const author = person(h, "ka", { origin: "own", role: "build", model: null, family: null });
  h.tx(() => load(h, "# Work\n## core: Core\n### docs: Export and document\nwhy: scope\ndone: docs: README names both functions", local));
  move(h, "docs", "doing", "hub", { owner: author.name });
  h.setTo("dispatch", true);
  h.after = () => {};
  h.tx(() => handIn(h, "docs", author.name, { note: "Updated README" }));

  // No verifier available: task stays in verify, proof stays asking, no trouble/repair/stuck notice
  const task1 = h.tables.task.get("docs");
  const proof1 = h.tables.proof.get(task1.spec.proof);
  assert.equal(task1.state, "verify");
  assert.equal(proof1.state, "asking");
  assert.equal(proof1.ended, null);
  assert.ok(h.live.waitingProofs.has(proof1.id));
  assert.match(task1.waits ?? "", /Waiting for a verifier/);
  assert.equal(h.tables.trouble.count(), 0);
  assert.equal(h.tables.task.count("priority = 0 AND kind = 'fix'"), 0);
  assert.equal(h.tables.notice.count("type = 'stuck'"), 0);

  // proof show prints waiting guidance with real task ID (EN & ZH)
  const proofRow = h.read("proof", { what: "T" + task1.number });
  assert.match(h.reads.get("proof").words(proofRow, "en"), new RegExp(`Waiting for a verifier.*swarm task take T${task1.number}`));
  assert.match(h.reads.get("proof").words(proofRow, "zh"), new RegExp(`正在等待验证者.*swarm task take T${task1.number}`));

  // Standalone check run --again with no verifier names the real task target in hint
  const lookRes = await h.do("check.run", { words: ["T" + task1.number], options: { again: true } });
  const lookId = lookRes.ids[0];
  const lookProof = h.read("proof", { what: "P" + lookId });
  assert.equal(lookProof.state, "undecided");
  assert.match(h.reads.get("proof").words(lookProof, "en"), new RegExp(`swarm check run T${task1.number} --again`));
  assert.match(h.reads.get("proof").words(lookProof, "zh"), new RegExp(`swarm check run T${task1.number} --again`));

  // A colleague's manual verifier in another person must not be invited to a private task
  h.tables.person.add({ id: "bob", at: 1, salt: "b" });
  h.tables.granted.add({ person: "bob", zone: "core", level: 3, at: 1, by: "user" });
  h.tables.session.add({ name: "bob-v", hub: "here", role: "verify", origin: "own", person: "bob", state: "idle", zone: "core", since: h.now() });
  h.tables.post.add({ session: "bob-v", zone: "core", role: "verify", state: "held", since: h.now() });
  dispatch(h);
  assert.equal(h.tables.proof.get(proof1.id).asked.length, 0);

  // Owner's hand-joined verify session enters -> automatically invited to waiting proof
  h.tables.session.add({ name: "verifier", hub: "here", role: "verify", origin: "own", person: "user", state: "idle", zone: "core", since: h.now() });
  h.tables.post.add({ session: "verifier", zone: "core", role: "verify", state: "held", since: h.now() });
  h.emit("session.opened", { ref: "session/verifier", zone: "core", by: "verifier", data: { who: "verifier", role: "verify", origin: "own" } });
  dispatch(h);

  const proof2 = h.tables.proof.get(proof1.id);
  assert.equal(proof2.asked.length, 1);
  assert.equal(proof2.asked[0].agent, "verifier");
  assert.equal(h.tables.task.get("docs").verifier, "verifier");
  assert.equal(h.tables.task.get("docs").waits, null);
  const inbox = h.read("inbox", {}, { name: "verifier", role: "verify", person: "user", trust: "swarm" });
  assert.ok(inbox.some(m => m.text.includes("P" + proof1.id) && m.text.includes("swarm proof show")));

  // Verifier can judge and complete the proof; afterward verifier returns to idle
  const vCaller = { name: "verifier", role: "verify", zone: "core", person: "user", trust: "swarm" };
  await h.do("check.judge", { words: ["P" + proof1.id, "docs", "pass", "README names both functions"], options: { saw: ["result:1"] } }, vCaller);
  assert.equal(h.tables.proof.get(proof1.id).state, "met");
  assert.equal(h.tables.task.get("docs").state, "done");
  assert.equal(h.tables.session.get("verifier").state, "idle");

  // Verifier running check run --again is not excluded as author and gets invited
  const againRes = await h.do("check.run", { words: ["T" + task1.number], options: { again: true } }, vCaller);
  const againProof = h.tables.proof.get(againRes.ids[0]);
  assert.equal(againProof.state, "asking");
  assert.equal(againProof.asked.length, 1);
  assert.equal(againProof.asked[0].agent, "verifier");
});

test("Obs3 verify sessions only receive and take verification work in swarm next and task take", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  const author = person(h, "ka", { origin: "own", role: "build", model: null, family: null });
  const ready = addTask(h, { id: "ready1", title: "Build feature", zone: "core", state: "ready" }, "user");
  h.tx(() => load(h, "# Work\n## core: Core\n### docv: Doc verify\nwhy: scope\ndone: docs: README complete", local));
  move(h, "docv", "doing", "hub", { owner: author.name });
  h.tx(() => handIn(h, "docv", author.name, { note: "Done" }));

  h.tables.session.add({ name: "verifier", hub: "here", role: "verify", origin: "own", person: "user", state: "idle", zone: "core", since: h.now() });
  h.tables.post.add({ session: "verifier", zone: "core", role: "verify", state: "held", since: h.now() });
  const vCaller = { name: "verifier", role: "verify", zone: "core", person: "user", trust: "swarm" };

  // verify session cannot take a ready build task
  await assert.rejects(() => h.do("task.take", { words: ["T" + ready.number] }, vCaller), { status: 403, error: "right" });

  // swarm next offers only the verification task, not ready1
  const offered = await h.do("next", { options: { timeout: 1 } }, vCaller);
  const docv = h.tables.task.get("docv");
  assert.match(offered, new RegExp(`T${docv.number}.*waiting for verification.*swarm task take T${docv.number}`));
  assert.doesNotMatch(offered, new RegExp(`T${ready.number}`));

  // swarm task take on verify task succeeds for own verifier without model and creates invitation
  const taken = await h.do("task.take", { words: ["T" + docv.number] }, vCaller);
  assert.match(taken.say, new RegExp(`verifier took verification of T${docv.number}`));
  const proof = h.tables.proof.get(docv.spec.proof);
  assert.equal(proof.asked.length, 1);
  assert.equal(proof.asked[0].agent, "verifier");
});

test("Safety-8: dispatch show, task list and signin notices attribute colleague tasks to their owner person", async t => {
  const { format } = await import("../core/answer.mjs");
  const h = kernel(t);
  await report(h, look);
  openZone(h, "core", {}, "user");
  h.tables.person.add({ id: "reader", title: "Reader", state: "open", at: 1, by: "user", salt: "sr" });
  h.tables.granted.add({ person: "reader", zone: "core", level: 3, by: "user", at: 1 });
  h.tables.resource.put({
    id: "reader.mac", kind: "machine", node: "reader.mac", person: "reader", state: "ready",
    have: { cores: 4, memory: 16, disk: 50 }, free: { cores: 4, memory: 16, disk: 50 },
    has: ["git"], most: {}, load: { each: { memory: [1, 0], cores: [0.5, 0] }, others: { cores: 0, memory: 0 } },
    n: 1, seen: h.now()
  });
  const tOwner = addTask(h, { id: "core-owner", title: "Owner work", zone: "core", state: "ready" }, "user");
  const tReader = addTask(h, { id: "core-reader", title: "Reader work", zone: "core", person: "reader", state: "ready" }, "reader");
  h.setTo("dispatch", true);
  dispatch(h);

  const list = h.read("choice", {});
  const ownerRow = list.rows.find(r => r.id === tOwner.id);
  const readerRow = list.rows.find(r => r.id === tReader.id);
  assert.equal(ownerRow.person, "user");
  assert.equal(readerRow.person, "reader");
  assert.equal(ownerRow.waits, "No agent program is signed in. Run swarm connect.");
  assert.match(readerRow.waits, /No agent program is signed in for reader.*Ask reader to run swarm connect/);

  const choiceFn = h.reads.get("choice");
  const listText = format({ ...choiceFn, name: choiceFn.command, read: "choice", kind: "read" }, list).text;
  assert.match(listText, /@reader/);
  const single = h.read("choice", { id: tReader.id });
  assert.equal(single.person, "reader");
  assert.match(choiceFn.words(single, "en"), /@reader/);
  assert.match(choiceFn.words(single, "zh"), /reader.*swarm connect/);

  const tasksFn = h.reads.get("tasks");
  const taskListText = format({ ...tasksFn, name: tasksFn.command, read: "tasks", kind: "read" }, h.read("tasks", { zone: "core" })).text;
  assert.match(taskListText, /Reader work.*@reader/);

  const readerNotice = h.tables.notice.first("WHERE state='open' AND source='dispatch:signin:reader'");
  assert.ok(readerNotice);
  assert.match(readerNotice.title, /reader/);
  assert.match(readerNotice.why, /reader.*swarm connect/);
  assert.deepEqual(readerNotice.to.sort(), ["reader", "user"]);
});

test("P5 manual verifiers use canonical model families, unknown manual verifiers cannot bypass security/apart, and build sessions cannot take verify tasks", async t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  const author = person(h, "codex-author", { role: "build", zone: "core", harness: "codex", model: "gpt-6.3-astra", family: "gpt", person: "user" });
  h.tables.post.add({ session: author.name, zone: "core", role: "build", state: "held", since: h.now() });
  const task = addTask(h, { id: "sec1", zone: "core", title: "Security boundary", class: "hard", tags: ["security"] }, "user");
  const sheet = h.modules.check.sheet(h, ["safe: Privilege boundary holds"], { zone: "core" });
  h.tables.task.set(task.id, { spec: { ...task.spec, sheet, tags: ["security"] } });
  move(h, task.id, "doing", "hub", { owner: author.name });
  h.setTo("dispatch", true);
  h.after = () => {};
  h.tx(() => handIn(h, task.id, author.name, { note: "Implemented guard" }));

  const proofId = h.tables.task.get(task.id).spec.proof;
  assert.ok(proofId);
  assert.deepEqual(h.live.waitingProofs.get(proofId).data.apart, ["gpt"]);
  assert.equal(h.live.waitingProofs.get(proofId).data.security, true);

  // Manual codex verifier without --model resolves to canonical "gpt" (not "openai") and cannot bypass apart/security
  h.tables.session.add({ name: "own-codex", hub: "here", role: "verify", origin: "own", harness: "codex", person: "user", state: "idle", zone: "core", since: h.now() });
  h.tables.post.add({ session: "own-codex", zone: "core", role: "verify", state: "held", since: h.now() });
  const codexCaller = { name: "own-codex", role: "verify", zone: "core", person: "user", trust: "swarm" };
  dispatch(h);
  assert.equal(h.tables.proof.get(proofId).asked.length, 0);
  await assert.rejects(() => h.do("task.take", { words: ["T" + task.number] }, codexCaller), { status: 409, error: "state" });

  // Manual pi verifier without --model has unknown family and cannot spoof a distinct family to bypass apart/security
  h.tables.session.add({ name: "own-pi", hub: "here", role: "verify", origin: "own", harness: "pi", person: "user", state: "idle", zone: "core", since: h.now() });
  h.tables.post.add({ session: "own-pi", zone: "core", role: "verify", state: "held", since: h.now() });
  const piCaller = { name: "own-pi", role: "verify", zone: "core", person: "user", trust: "swarm" };
  dispatch(h);
  assert.equal(h.tables.proof.get(proofId).asked.length, 0);
  await assert.rejects(() => h.do("task.take", { words: ["T" + task.number] }, piCaller), { status: 409, error: "state" });

  // Author (build) still gets 409 self-verification; unrelated non-verify build session gets 403 right
  const authorCaller = { name: author.name, role: "build", zone: "core", person: "user", trust: "swarm" };
  await assert.rejects(() => h.do("task.take", { words: ["T" + task.number] }, authorCaller), { status: 409, error: "state", message: /nobody proves his own work/ });
  const otherBuild = person(h, "other-build", { role: "build", zone: "core", harness: "claude", model: "claude-opus-5-6", family: "claude", person: "user" });
  h.tables.post.add({ session: otherBuild.name, zone: "core", role: "build", state: "held", since: h.now() });
  const buildCaller = { name: otherBuild.name, role: "build", zone: "core", person: "user", trust: "swarm" };
  await assert.rejects(() => h.do("task.take", { words: ["T" + task.number] }, buildCaller), { status: 403, error: "right" });
  assert.equal(h.tables.task.get(task.id).state, "verify");
  assert.equal(h.tables.proof.get(proofId).state, "asking");

  // Two distinct canonical manual families (claude + gemini) satisfy hard + security 2-family verification
  h.tables.session.add({ name: "own-claude", hub: "here", role: "verify", origin: "own", harness: "claude", person: "user", state: "idle", zone: "core", since: h.now() });
  h.tables.post.add({ session: "own-claude", zone: "core", role: "verify", state: "held", since: h.now() });
  h.tables.session.add({ name: "own-gemini", hub: "here", role: "verify", origin: "own", harness: "gemini", person: "user", state: "idle", zone: "core", since: h.now() });
  h.tables.post.add({ session: "own-gemini", zone: "core", role: "verify", state: "held", since: h.now() });
  dispatch(h);
  const ask1 = h.tables.proof.get(proofId).asked;
  assert.equal(ask1.length, 1);
  assert.equal(ask1[0].agent, "own-claude");
  assert.equal(ask1[0].family, "claude");
  await h.do("check.judge", { words: ["P" + proofId, "safe", "pass", "Verified guard"], options: { saw: ["result:1"] } },
    { name: "own-claude", role: "verify", zone: "core", person: "user", trust: "swarm" });
  assert.equal(h.tables.proof.get(proofId).state, "asking");
  dispatch(h);
  const ask2 = h.tables.proof.get(proofId).asked;
  assert.equal(ask2.length, 2);
  assert.equal(ask2[1].agent, "own-gemini");
  assert.equal(ask2[1].family, "gemini");
  await h.do("check.judge", { words: ["P" + proofId, "safe", "pass", "Independently verified guard"], options: { saw: ["result:1"] } },
    { name: "own-gemini", role: "verify", zone: "core", person: "user", trust: "swarm" });
  assert.equal(h.tables.proof.get(proofId).state, "met");
  assert.equal(h.tables.task.get(task.id).state, "done");

  // Even on class=known + security, unknown-family pi cannot supply the second family alongside claude
  const t2 = addTask(h, { id: "sec2", zone: "core", title: "Known security check", class: "known", tags: ["security"] }, "user");
  const s2 = h.modules.check.sheet(h, ["safe: Check holds"], { zone: "core" });
  h.tables.task.set(t2.id, { spec: { ...t2.spec, sheet: s2, tags: ["security"] } });
  move(h, t2.id, "doing", "hub", { owner: author.name });
  h.setTo("dispatch", false);
  h.tx(() => handIn(h, t2.id, author.name, { note: "Done" }));
  const p2 = h.tables.task.get(t2.id).spec.proof;
  await h.do("task.take", { words: ["T" + t2.number] }, { name: "own-claude", role: "verify", zone: "core", person: "user", trust: "swarm" });
  await h.do("check.judge", { words: ["P" + p2, "safe", "pass", "First family ok"], options: { saw: ["result:1"] } },
    { name: "own-claude", role: "verify", zone: "core", person: "user", trust: "swarm" });
  h.tables.task.set(t2.id, { verifier: null });
  await assert.rejects(() => h.do("task.take", { words: ["T" + t2.number] }, piCaller), { status: 409, error: "state" });
  assert.equal(h.tables.proof.get(p2).state, "asking");
});

test("#36875 Chinese dayBudget $0 pause notice hints valid 'swarm set dayBudget' clear command that actually clears the cap", async t => {
  const h = kernel(t);
  await report(h, look);
  openZone(h, "ledger", {}, "user");
  h.live.play = true;
  h.tables.harness.put({ id: "play", use: 1, version: "1", state: "good", good: { version: "1" },
    accounts: ["play"], models: [{ id: "play", family: "play" }] });
  h.setTo("userLanguage", "zh");
  h.setTo("dayBudget", "$0");
  const task = addTask(h, { id: "z1", title: "Zero cap task", zone: "ledger", state: "ready" }, "user");
  h.setTo("dispatch", true);
  dispatch(h);
  const notice = h.tables.notice.first("WHERE state='open' AND source='dispatch:day:user'");
  assert.ok(notice, "expected open dayBudget $0 notice");
  assert.match(notice.why, /运行 swarm set dayBudget 取消每日上限/);
  assert.doesNotMatch(notice.why, /dayBudget ''/);
  // Verify the hinted clear command works without an empty-string arg and unblocks dispatch
  await h.do("set", { words: ["dayBudget"] });
  assert.equal(h.setting("dayBudget"), "");
  dispatch(h);
  assert.equal(h.tables.notice.count("state='open' AND source='dispatch:day:user'"), 0);
  assert.equal(h.tables.task.get(task.id).state, "doing");
});

test("#36939 security 2-family review blocks author-family manual take/give on plain/known tasks, ignores voided invitation verdicts, and completes with two independent families", async t => {
  for (const level of ["plain", "known"]) {
    for (const mode of ["dispatch", "give"]) {
      const h = kernel(t);
      openZone(h, "core", {}, "user");
      await testOffers(h);
      h.live.play = true;
      h.setTo("dispatch", false);
      h.after = () => {};
      const author = person(h, "author-claude", { role: "build", zone: "core", harness: "claude", model: "claude-opus-5-6", family: "claude" });
      const addOwn = (name, fields) => {
        h.tables.session.add({ name, hub: "here", role: "verify", origin: "own", person: "user", state: "idle", zone: "core", since: h.now(), ...fields });
        h.tables.post.add({ session: name, zone: "core", role: "verify", state: "held", since: h.now() });
      };
      addOwn("ver-claude-peer", { harness: "claude", model: "claude-opus-5-6" });
      addOwn("ver-gemini", { harness: "gemini", model: "gemini-3-pro" });
      addOwn("ver-gpt", { harness: "codex", model: "gpt-6.3-astra" });
      const callerOf = name => ({ name, role: "verify", zone: "core", person: "user", trust: "swarm" });
      const owner = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal" };

      const t1 = addTask(h, { id: "sec-" + level + "-" + mode, zone: "core", title: "Security change", class: level, tags: ["security"] }, "user");
      const sh = h.modules.check.sheet(h, ["safe: Guard holds"], { zone: "core" });
      h.tables.task.set(t1.id, { spec: { ...t1.spec, sheet: sh, tags: ["security"] } });
      move(h, t1.id, "doing", "hub", { owner: author.name });
      h.tx(() => handIn(h, t1.id, author.name, { note: "Implemented guard" }));
      const taskRow = h.tables.task.get(t1.id), pid = taskRow.spec.proof;

      // Author-family peer is rejected on both task.take and task.give regardless of class (plain/known).
      await assert.rejects(() => h.do("task.take", { words: ["T" + taskRow.number] }, callerOf("ver-claude-peer")), { status: 409, error: "state" });
      await assert.rejects(() => h.do("task.give", { words: ["T" + taskRow.number, "@ver-claude-peer"] }, owner), { status: 409, error: "state" });
      assert.throws(() => h.modules.check.invite(h, pid, { agent: "ver-claude-peer", family: "claude" }), { status: 409, error: "state" });
      assert.equal(h.tables.proof.get(pid).asked.length, 0);

      // Independent family #1 (gemini) takes and passes; proof remains asking for family #2 apart from [gemini, claude].
      await h.do("task.take", { words: ["T" + taskRow.number] }, callerOf("ver-gemini"));
      await h.do("check.judge", { words: ["P" + pid, "safe", "pass", "First independent review"], options: { saw: ["result:1"] } }, callerOf("ver-gemini"));
      assert.equal(h.tables.proof.get(pid).state, "asking");

      // Author-family peer is still rejected for the second review.
      await assert.rejects(() => h.do("task.give", { words: ["T" + taskRow.number, "@ver-claude-peer"] }, owner), { status: 409, error: "state" });

      // Independent family #2 (gpt) via dispatch or task.give completes the 2-family security proof cleanly.
      if (mode === "dispatch") {
        h.setTo("dispatch", true);
        dispatch(h);
        assert.ok(h.tables.proof.get(pid).asked.some(a => a.agent === "ver-gpt" && !a.void));
        assert.ok(!h.tables.proof.get(pid).asked.some(a => a.agent === "ver-claude-peer"));
      } else {
        await h.do("task.give", { words: ["T" + taskRow.number, "@ver-gpt"] }, owner);
      }
      await h.do("check.judge", { words: ["P" + pid, "safe", "pass", "Second independent review"], options: { saw: ["result:1"] } }, callerOf("ver-gpt"));
      assert.equal(h.tables.proof.get(pid).state, "met");
      assert.equal(h.tables.task.get(t1.id).state, "done");
    }
  }

  // Cancelled/voided invitation verdicts are voided and never count toward completion.
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  h.setTo("dispatch", false);
  h.after = () => {};
  const author = person(h, "author-c", { role: "build", zone: "core", harness: "claude", model: "claude-opus-5-6", family: "claude" });
  for (const [name, harness, model] of [["ver-g", "gemini", "gemini-3-pro"], ["ver-o", "codex", "gpt-6.3-astra"]]) {
    h.tables.session.add({ name, hub: "here", role: "verify", origin: "own", person: "user", state: "idle", zone: "core", harness, model, since: h.now() });
    h.tables.post.add({ session: name, zone: "core", role: "verify", state: "held", since: h.now() });
  }
  const t2 = addTask(h, { id: "sec-void", zone: "core", title: "Cancelled invite test", class: "plain", tags: ["security"] }, "user");
  const sh2 = h.modules.check.sheet(h, ["safe: Guard holds"], { zone: "core" });
  h.tables.task.set(t2.id, { spec: { ...t2.spec, sheet: sh2, tags: ["security"] } });
  move(h, t2.id, "doing", "hub", { owner: author.name });
  h.tx(() => handIn(h, t2.id, author.name, { note: "Done" }));
  const row2 = h.tables.task.get(t2.id), pid2 = row2.spec.proof;
  await h.do("task.take", { words: ["T" + row2.number] }, { name: "ver-g", role: "verify", zone: "core", person: "user", trust: "swarm" });
  await h.do("check.judge", { words: ["P" + pid2, "safe", "pass", "First review"], options: { saw: ["result:1"] } },
    { name: "ver-g", role: "verify", zone: "core", person: "user", trust: "swarm" });
  const firstInvite = h.tables.proof.get(pid2).asked[0].invite;
  h.modules.check.cancel(h, pid2, firstInvite, "reassigned");
  assert.equal(h.tables.verdict.first("WHERE proof=? AND by='ver-g'", pid2).void, "reassigned");
  await h.do("task.give", { words: ["T" + row2.number, "@ver-o"] }, { name: "user", person: "user", role: "user", trust: "own", proof: "terminal" });
  await h.do("check.judge", { words: ["P" + pid2, "safe", "pass", "Second review"], options: { saw: ["result:1"] } },
    { name: "ver-o", role: "verify", zone: "core", person: "user", trust: "swarm" });
  assert.equal(h.tables.proof.get(pid2).state, "asking", "voided verdict from cancelled invitation must not count toward 2-family pass");
  assert.equal(h.tables.task.get(t2.id).state, "verify");
});
