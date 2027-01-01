import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, testOffers } from "./kernel.mjs";
import { addTask } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";
import { dispatch } from "../modules/dispatch.mjs";
import { select } from "../modules/dispatch/choice.mjs";
import { local, through } from "../core/rights.mjs";
import { format } from "../core/answer.mjs";
import { report, reserve, release } from "../modules/resource.mjs";
import { get } from "../modules/type.mjs";

const ask = { what: "run", person: "alice", zone: "core", cores: 3, memory: 2, walls: "clean", queue: false };
async function setup(t) {
  const hub = kernel(t);
  hub.tables.person.add({ id: "alice", at: 1, salt: "fixture" });
  await report(hub, { cores: 8, cpu: 0, memory: 16, free: 10, disk: 80, totalDisk: 100, has: ["git","clean"] },
    [{ id: "here/api", kind: "account", have: { jobs: 3 }, windows: [{ name: "week", used: .4 }] }]);
  return hub;
}
const lend = (h, id, most, options, who = local) => h.do("share.add",
  { words: [id, "@alice"], options: { most, ...options } }, who);

test("M4 lending requires local proof, independent account consent, per-share ceilings and private projections", async t => {
  const h = await setup(t);
  assert.ok(!reserve(h, ask).held);
  await assert.rejects(lend(h, "here", "cores=4,memory=6", {}, { ...local, trust: "swarm", end: "peer" }), { status: 403 });
  await lend(h, "here", "cores=4,memory=6");
  assert.ok(!reserve(h, { ...ask, private: true }).held);
  assert.ok(!reserve(h, { ...ask, walls: undefined }).held);
  assert.ok(!reserve(h, { ...ask, account: "api" }).held);
  const a = reserve(h, ask);
  assert.ok(a.held);
  assert.ok(!reserve(h, ask).held);
  const view = through(h, { person: "alice", name: "alice", trust: "member" });
  assert.equal(view.tables.share.all().length, 1);
  const shown = h.modules.resource.reads.resources.run(view, {}).rows;
  assert.equal(shown.length, 1);
  assert.equal(shown[0].free.cores, 1);
  assert.equal(shown[0].load, undefined);
  assert.ok(!view.tables.resource.get("here").load);
  assert.ok(!view.tables.resource.get("here").have);
  await release(h, a.id, { clean: true });
  await assert.rejects(lend(h, "here/api", "jobs=1,tokens=2M"), /--yes/);
  await assert.rejects(lend(h, "here/api", "jobs=1", { yes: true }), /tokens/);
  await lend(h, "here/api", "jobs=1,tokens=2M", { yes: true });
  assert.ok(reserve(h, { ...ask, account: "api", expected: { tokens: 100 } }).held);
  await h.do("share.drop", { words: ["here", "@alice"] }, local);
  assert.ok(!reserve(h, ask).held);
});

test("P46 the first offer before an account report respects both trouble gates", async t => {
  const h = await setup(t);
  const offer = { id: "acct-1/opus", model: "opus", account: "acct-1", family: "claude", harness: "claude", machine: "here" };
  const pick = () => select(h, "opus", { offers: [offer] });
  assert.equal(pick()?.id, offer.id);
  for (const target of ["account/acct-1", "provider/acct@here"]) {
    h.tables.gate.put({ target, mode: "closed", places: 0, good: 0, fail_streak: 5, wait: 60000,
      due: h.now() + 60000, credit: 0, credit_rem: 0, generation: 1 });
    assert.equal(pick(), undefined);
    h.tables.gate.drop(target);
  }
  assert.equal(h.tables.resource.get("here/acct-1"), undefined);
});

test("M4 withdrawing a machine lets the current turn finish unless the owner asks to stop now", async t => {
  const h = await setup(t);
  for (const now of [false, true]) {
    await lend(h, "here", "cores=4,memory=6");
    const name = now ? "stop" : "finish";
    h.tables.session.add({ name, role: "build", zone: "core", harness: "play", state: "working",
      origin: "hub", machine: "here", shift: 1, since: h.now(), person: "alice" });
    const lent = reserve(h, { ...ask, what: "work", session: name });
    assert.ok(lent.held);
    await h.do("share.drop", { args: { id: "here", whom: "@alice", now } }, local);
    assert.equal(h.tables.session.get(name).state, now ? "held" : "working");
    assert.ok(!reserve(h, ask).held);
    await release(h, lent.id, { clean: true });
  }
});

test("M4 immediate revocation aborts only executions using the withdrawn share", async t => {
  const h = await setup(t);
  await lend(h, "here", "cores=4,memory=6");
  const lent = reserve(h, { ...ask, run: 9, what: "check", session: "remote-author" });
  const own = reserve(h, { ...ask, person: "user", cores: 1, run: 9 });
  assert.ok(lent.held && own.held);
  const active = [lent, own].map(row => ({ controller: new AbortController(), lease: row.id }));
  h.live.executions = new Map(active.map(e => [e.lease, e]));
  await h.do("share.drop", { words: ["here", "@alice"], options: { now: true } });
  assert.equal(active[0].controller.signal.aborted, true);
  assert.equal(active[1].controller.signal.aborted, false);
});

test("M4 agent leases use an allowed wall from the task list and default to clean when lent", async t => {
  const h = await setup(t);
  await lend(h, "here", "cores=4,memory=6");
  for (const walls of [["clean"], undefined]) {
    const got = reserve(h, { ...ask, what: "work", walls });
    assert.equal(got.held, true);
    assert.equal(h.tables.lease.get(got.id).request.walls, "clean");
    await release(h, got.id, { clean: true });
  }
  assert.ok(!reserve(h, { ...ask, what: "work", walls: ["here"] }).held);
});

test("J1 a typed thing cannot be dropped during use or taken twice", async t => {
  const hub = await setup(t);
  assert.equal(get(hub, "resource", "thing").id, "thing");
  await hub.do("resource.add", { words: ["staging"], options: { jobs: 1 } }, local);
  const run = { ...ask, person: "user", zone: undefined, things: { staging: 1 } };
  const a = reserve(hub, run);
  assert.ok(a.held);
  assert.ok(!reserve(hub, run).held);
  await assert.rejects(hub.do("resource.drop", { words: ["staging"] }, local), /lease/);
  await release(hub, a.id, { clean: true });
  await hub.do("resource.drop", { words: ["staging"] }, local);
  assert.equal(hub.tables.resource.get("staging"), undefined);
});

test("C6 the latest applicable rule is binding and an explicit task model takes precedence", async t => {
  const hub = await setup(t);
  const add = only => hub.do("prefer.add", { words: ["priority == 1"], options: { why: "needs review", only } }, local);
  await add("opal");
  await add("blue");
  const who = { priority: 1, person: "user" };
  assert.equal(hub.modules.share.preference(hub, who, { model: "opal" }).forbidden, true);
  assert.equal(hub.modules.share.preference(hub, who, { model: "blue" }).forbidden, false);
  assert.equal(hub.modules.share.preference(hub, { ...who, agent: { model: "opal" } }, { model: "opal" }).forbidden, false);
});

test("C6 never survives a newer first, another never and explicit model selection", async t => {
  const h = await setup(t);
  const prefer = options => h.do("prefer.add", { words: ["priority == 1"], options: { why: "review", ...options } });
  const ban = await prefer({ never: "opal" });
  await prefer({ never: "red" });
  await prefer({ first: "blue" });
  const apply = (model, agent) => h.modules.share.preference(h, { priority: 1, person: "user", agent }, { model });
  assert.equal(apply("opal").forbidden, true);
  assert.equal(apply("opal", { model: "opal" }).by, ban.id);
  assert.equal(apply("red").forbidden, true);
  assert.equal(apply("green").penalty, 1.5);
  assert.equal(apply("blue").forbidden, false);
});

test("C6 a preference that would block a ready task needs explicit consent", async t => {
  const h = kernel(t);
  openZone(h, "core", {});
  await testOffers(h);
  const task = addTask(h, { title: "Review", zone: "core", priority: 1, state: "ready" }, "user");
  const add = anyway => h.do("prefer.add", { words: ["priority == 1"], options: { why: "review", only: "unknown-model", anyway } });
  await assert.rejects(add(false), new RegExp("T" + task.number + ".*--anyway"));
  assert.equal(h.tables.prefer.count(), 0);
  await add(true);
  assert.equal(h.tables.prefer.count(), 1);
});

test("J1 the same filters and visible continuation apply to resources, leases and loans", async t => {
  const hub = await setup(t);
  const first = hub.read("resources", { limit: 1 });
  assert.equal(first.rows.length, 1);
  const second = hub.read("resources", { limit: 1, page: first.page });
  assert.equal(second.rows.length, 1);
  assert.notEqual(first.rows[0].id, second.rows[0].id);
  assert.deepEqual(hub.read("resources", { type: "machine" }).rows.map(r => r.id), ["here"]);
  assert.equal(hub.read("resources", { machine: "absent" }).rows.length, 0);
  assert.equal(hub.read("resources", { since: hub.now() + 1 }).rows.length, 0);
  await lend(hub, "here", "cores=4,memory=6");
  const grant = reserve(hub, ask);
  assert.equal(hub.read("leases", { zone: "core", type: "run", state: "held" }).rows[0].id, grant.id);
  assert.equal(hub.read("leases", { machine: "elsewhere" }).rows.length, 0);
  assert.equal(hub.read("shares", { machine: "elsewhere" }).rows.length, 0);
});

test("M4 printed rows name the borrower and limits, preference and waiting or held lease", async t => {
  const hub = await setup(t);
  const printed = name => format(hub.reads.get(name), hub.read(name)).text;
  await lend(hub, "here", "cores=4,memory=6");
  assert.match(printed("shares"), /here.*@alice.*cores=4/);
  await hub.do("prefer.add", { words: ["priority == 1"], options: { only: "blue", why: "review" } }, local);
  assert.match(printed("preferences"), /priority == 1.*only.*blue.*review/);
  assert.ok(reserve(hub, { ...ask, person: "user" }).held);
  assert.match(printed("leases"), /run.*here.*held/);
});

test("J1 M4 C6 bad resource and lending requests are caller errors, not internal failures", async t => {
  const hub = await setup(t);
  const call = (name, words, options) => hub.do(name, { words, options }, local);
  await call("resource.add", ["staging"], {});
  for (const [name, words, options, error] of [
    ["resource.add", ["staging"], {}, "clash"],
    ["resource.add", ["bad"], { jobs: 0 }, "usage"],
    ["resource.add", ["手机-测试-🚀"], {}, "usage"],
    ["resource.set", ["here"], { most: "bogus=-5" }, "usage"],
    ["share.drop", ["here", "nosuchzone"], {}, "missing"],
    ["prefer.drop", ["999"], {}, "missing"]
  ]) await assert.rejects(call(name, words, options), { error });
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind='hub.fault'"), 0);
});

test("J1 C6 dispatch names the requested model without offers, and resources show actual lease amounts", async t => {
  const h = await setup(t);
  const task = addTask(h, { id: "build", model: "opus", zone: "core", title: "Fix table", state: "ready" }, "user");
  const printed = (name, args) => format(h.reads.get(name), h.read(name, args)).text;
  assert.match(h.read("choice", { id: task.id }).waits.say, /opus/);
  assert.match(printed("choice", { id: task.id }), /T1.*opus/s);
  assert.match(printed("choice", {}), /T1.*Fix table/);
  const seat = reserve(h, { person: "user", what: "run", task: task.id, zone: "core", cores: 2, memory: 4 });
  assert.ok(seat.held);
  assert.match(printed("resource", { id: "here" }), /here.*free.*cores/s);
  assert.match(printed("leases", {}), /build.*cores=2.*memory=4/);
});

test("C6 preference counts and estimated cost follow actual assignments, not previews", async t => {
  const h = kernel(t);
  await testOffers(h);
  h.setTo("dispatch", true);
  h.after = () => {};
  const pi = h.tables.harness.get("pi");
  h.tables.harness.set("pi", { models: pi.models.map(m => ({ ...m, hour: m.id === "opus" ? 100 : 1 })) });
  await h.do("prefer.add", { words: ["priority == 1"], options: { only: "opus", why: "review" } }, local);
  const task = addTask(h, { title: "Review", zone: "core", priority: 1, state: "ready" }, "user");
  h.read("choice", { id: task.id });
  assert.equal(h.read("preferences").rows[0].uses, 0);
  dispatch(h);
  const preferences = h.read("preferences");
  assert.equal(preferences.rows[0].uses, 1);
  assert.ok(preferences.rows[0].extraDollars > 0);
  assert.match(format(h.reads.get("preferences"), preferences).text, /1 use.*estimated/);
});

test("C6 zone leads manage zone preferences and members manage their own personal preferences", async t => {
  const h = kernel(t);
  openZone(h, "docs", {});
  openZone(h, "vault", { isolated: true });
  const at = h.now();
  h.tx(() => {
    h.tables.person.add({ id: "bob", title: "Bob", at, salt: "b" });
    h.tables.person.add({ id: "carol", title: "Carol", at, salt: "c" });
    h.tables.granted.add({ person: "bob", zone: "docs", level: 4, by: "user", at });
    h.tables.granted.add({ person: "carol", zone: "docs", level: 3, by: "user", at });
  });
  const bob = { name: "bob", person: "bob", trust: "member", proof: "device" };
  const carol = { name: "carol", person: "carol", trust: "member", proof: "device" };
  const zoneRule = await h.do("prefer.add", { words: ["priority == 1"], options: { only: "opus", why: "docs rule", zone: "docs" } }, bob);
  await assert.rejects(h.do("prefer.add", { words: ["priority == 1"], options: { only: "opus", why: "not lead", zone: "docs" } }, carol), { status: 403 });
  await assert.rejects(h.do("prefer.drop", { words: [String(zoneRule.id)] }, carol), { status: 403 });
  const droppedZone = await h.do("prefer.drop", { words: [String(zoneRule.id)] }, bob);
  assert.equal(droppedZone.id, zoneRule.id);
  const ownRule = await h.do("prefer.add", { words: ["priority == 1"], options: { only: "opus", why: "my own preference" } }, carol);
  assert.equal(h.tables.prefer.get(ownRule.id)?.person, "carol");
  await assert.rejects(h.do("prefer.drop", { words: [String(ownRule.id)] }, bob), { status: 404 });
  const vaultRule = await h.do("prefer.add", { words: ["priority == 1"], options: { only: "opus", why: "secret", zone: "vault" } }, local);
  await assert.rejects(h.do("prefer.drop", { words: [String(vaultRule.id)] }, bob), { status: 404 });
  assert.equal((await h.do("prefer.drop", { words: [String(ownRule.id)] }, carol)).id, ownRule.id);
});

test("prefer --only matches full account/model id and model tail, and choices keeps interactive agents off remote linked peers", async t => {
  const h = kernel(t);
  openZone(h, "docs", {});
  await h.do("prefer.add", { words: ["true"], options: { only: "deepseek-api-1/deepseek-flash", why: "use ds flash" } }, local);
  const claim = { zone: "docs", person: "user", type: "docs", kind: "docs", priority: 1 };
  const dsOffer = { id: "deepseek-api-1/deepseek-flash", model: "deepseek", account: "deepseek-api-1", family: "deepseek", harness: "pi", machine: "here" };
  const otherOffer = { id: "openai-api-1/gpt-5.6-luna", model: "gpt-5.6-luna", account: "openai-api-1", family: "gpt", harness: "pi", machine: "here" };
  assert.equal(h.modules.share.preference(h, claim, dsOffer).forbidden, false);
  assert.equal(h.modules.share.preference(h, claim, otherOffer).forbidden, true);

  // Linked peer machine (not a member device row) must not be selected for interactive agent dispatch on this hub
  await h.do("link.init", { words: ["macmini"] });
  const now = h.now();
  h.tables.resource.put({ id: "macmini", kind: "machine", node: "macmini", person: "user", state: "ready", have: { cores: 10, memory: 16, disk: 100 }, free: { cores: 8, memory: 12, disk: 80 }, seen: now });
  h.tables.resource.put({ id: "mbp", kind: "machine", node: "mbp", person: "user", state: "ready", have: { cores: 18, memory: 64, disk: 600 }, free: { cores: 16, memory: 50, disk: 500 }, seen: now });
  const { offersFor } = await import("../modules/dispatch/choice.mjs");
  const agentOffers = offersFor(h, { person: "user", zone: "docs", agent: { effort: "high" } });
  assert.deepEqual([...new Set(agentOffers.map(o => o.machine))], ["macmini"]);
  const runOffers = offersFor(h, { person: "user", zone: "docs" });
  assert.deepEqual([...new Set(runOffers.map(o => o.machine))].sort(), ["macmini", "mbp"]);
});
