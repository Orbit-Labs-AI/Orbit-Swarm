import { test } from "node:test";
import { kernel, testOffers } from "./kernel.mjs";
import { loads, record, room } from "../modules/machine.mjs";
import { report, reserve } from "../modules/resource.mjs";
import { reconsider } from "../modules/dispatch/lease.mjs";
import { noted } from "../modules/allowance.mjs";
import assert from "node:assert/strict";
import { machine, account, width, samples } from "../modules/dispatch/pace.mjs";

const minute = 60_000, hour = minute * 60;
test("P46 largest fitting width matches a linear search over 1000 seeded machines", () => {
  let seed = 111;
  const draw = () => ((seed = Math.imul(1664525, seed) + 1013904223 | 0) >>> 0) / 2 ** 32;
  for (let i = 0; i < 1000; i++) {
    const memory = 4 + draw() * 90, cores = 1 + draw() * 31, there = draw() < .5;
    const each = { memory: [.5 + draw(), draw()], cores: [.1 + draw(), draw()] };
    const others = { memory: draw() * memory, cores: draw() * cores };
    const row = { have: { memory, cores }, load: { there, others, each }, free: { memory } };
    let n = 0;
    const k = there ? .1 : .05;
    for (let j = 1; j * each.memory[0] + 2.3 * each.memory[1] * Math.sqrt(j) <= .94 * memory - others.memory - k * memory &&
        j * each.cores[0] + each.cores[1] * Math.sqrt(j) <= cores - others.cores - k * cores; j++) n = j;
    assert.equal(machine(row), n);
    row.free.memory = memory * .17;
    assert.equal(machine(row), 0);
  }
  assert.deepEqual(samples([]), { memory: [1,1], cores: [.5,1], n: 8 });
  assert.equal(samples(Array.from({ length: 510 }, () => ({ memory: 1, cores: .5 }))).n, 508);
});

test("P46 all windows apply; short windows have no ramp, emergency work cannot skip owner or slice", () => {
  const week = { name: "week", span: 168, used: .6, resets: 168 * hour };
  const short = { name: "5h", span: 5, used: .8, resets: 5 * hour };
  assert.equal(account({ windows: [short] }, 0).places, 4);
  const row = { windows: [week, short] };
  const held = account(row, 0);
  assert.equal(held.places, 0);
  assert.ok(Math.abs(held.until - 84 * hour) < 1);
  assert.equal(account(row, 0, { priority: 0 }).places, 4);
  assert.equal(account({ ...row, most: { week: .5 } }, 0, { priority: 0 }).places, 0);
  assert.equal(account({ ...row, slice: { jobs: 2, until: 0 } }, 0, { what: "lead" }).places, 0);
  assert.equal(account({ ...row, same: "pool" }, 0, { what: "lead" }).places, 0);
  assert.equal(account(row, 100 * hour).places, 4);
  assert.equal(account(row, 100 * hour).scarcity > 0, true);
  week.used = 1;
  assert.equal(account(row, 0, { priority: 0 }).places, 0);
});

test("P46 a shut probe never halves width; recovery stops capping after two clean rounds", () => {
  let w = width(null, 0, { busy: true });
  assert.equal(w.places, 2);
  w = width(w, 1, { busy: true });
  assert.equal(w.places, 2);
  w = width(w, minute, { busy: true, probe: true, shut: true });
  assert.equal(w.places, 2);
  w = width(w, 2 * minute, { busy: true, recovering: true, running: 1 });
  assert.equal(w.ceiling, 1);
  w = width(w, 3 * minute, { clean: true });
  assert.equal(w.ceiling, 1);
  w = width(w, 4 * minute, { clean: true });
  assert.equal(w.ceiling, undefined);
  w = width(w, 5 * minute, { running: 2 });
  assert.equal(width(w, 15 * minute, { running: 2 }).places, 3);
  w = width(w, 16 * minute, { empty: true });
  assert.equal(w.until, 46 * minute);
  w = width(w, 47 * minute, { empty: true });
  assert.equal(w.until, 107 * minute);
});

test("P46 the owner checks fresh windows again at reservation, independent of placement", async t => {
  const hub = kernel(t);
  hub.now = () => 100;
  await report(hub, { cores: 8, cpu: 0, memory: 16, free: 14, disk: 70, totalDisk: 80 });
  const provider = "anthropic-1";
  noted(hub, provider, [{ window: "weekly", used: .6, resets: hub.now() + 168 * hour }]);
  const ask = { what: "ask", account: provider, person: "user", queue: false };
  assert.equal(reserve(hub, ask).held, undefined);
  assert.ok(reserve(hub, { ...ask, priority: 0 }).held);
  await hub.do("resource.set", { words: ["here/" + provider], options: { most: "week=50%" } });
  assert.equal(reserve(hub, { ...ask, priority: 0 }).held, undefined);
});

test("P46 reserve() enforces account width.ceiling across concurrent leases (not just per-lease jobs)", async t => {
  const hub = kernel(t);
  const now = 1_000_000;
  hub.now = () => now;
  await report(hub, { cores: 8, cpu: 0, memory: 16, free: 8, disk: 70, totalDisk: 80, has: [] }, [
    { id: "here/remote", kind: "account", have: { jobs: 4 }, has: ["remote"], state: "ready",
      width: { places: 4, ceiling: 1, clean: 0 }, windows: [] }
  ]);
  reserve(hub, { id: "a:1", what: "work", person: "user", zone: "core", account: "remote" });
  assert.equal(hub.tables.lease.get("a:1").state, "held");
  reserve(hub, { id: "a:2", what: "work", person: "user", zone: "core", account: "remote" });
  assert.notEqual(hub.tables.lease.get("a:2").state, "held", "second concurrent lease must not exceed width.ceiling=1 (got state=" + hub.tables.lease.get("a:2").state + ")");
});

test("P46 reconsider() honors 15-second post-reset stagger across multiple waiting leases in one call", async t => {
  const hub = kernel(t);
  const now = 1_000_000;
  hub.now = () => now;
  await report(hub, { cores: 8, cpu: 0, memory: 16, free: 8, disk: 70, totalDisk: 80, has: [] }, [
    { id: "here/remote", kind: "account", have: { jobs: 4 }, has: ["remote"], state: "ready",
      width: { places: 4, reopened: now }, windows: [] }
  ]);
  for (const n of [1, 2]) {
    hub.tables.lease.add({
      id: "a:" + n, node: "here", what: "ask", person: "user", zone: "core", private: 0,
      request: { what: "ask", queue: 30_000 }, digest: "d" + n, takes: { "here/remote": { jobs: 1 } },
      epoch: [1, n], state: "waits", ahead: now + n, asked: now, boot: hub.boot
    });
  }
  reconsider(hub);
  const heldCount = hub.tables.lease.all("WHERE state='held'").length;
  assert.equal(heldCount, 1, "at most one waiting lease may start immediately on reset; second must wait 15s (got " + heldCount + " held)");
});

test("P46 pace.account() treats resource.same (not non-existent resource.shared) as requiring a valid slice", () => {
  const now = 1_000_000;
  const row = { id: "here/remote", kind: "account", state: "ready", same: "studio/remote", have: { jobs: 4 }, width: { places: 4 } };
  assert.equal(account(row, now).places, 0, "account with same set and no valid slice must return 0 places, not 4");
});

test("J1 simultaneous machine reports keep the last reading without dropping recorded allowances", t => {
  const h = kernel(t);
  h.now = () => 1234;
  const first = { cores: 4, cpu: 30, load: .3, free: 8, memory: 16, pressure: 0, disk: 40 };
  record(h, "here", first);
  h.store.run("UPDATE sample SET allowances='recorded'");
  record(h, "here", { ...first, cpu: 75, free: 6 });
  const rows = h.store.all("SELECT cpu,free,allowances FROM sample");
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0] }, { cpu: 75, free: 6, allowances: "recorded" });
});

test("P46 one sample per verified group excludes other processes and gives measured usage back only once", () => {
  const rows = loads(" 4 1048576 50.0\n 4 524288 25.0\n 99 1073741824 200.0\n 7 1024 0.2\n", new Set([4, 7]));
  assert.deepEqual(rows, [{ memory: 1.5, cores: .75 }, { memory: 1 / 1024, cores: .002 }]);
});

test("P46 a provider gate limits aggregate reservations and wakes, not just the recommendation", async t => {
  const h = kernel(t);
  await testOffers(h, { cores: 8, cpu: 0, memory: 16, free: 13, disk: 70, totalDisk: 80 });
  const ask = { person: "user", what: "ask", account: "anthropic-1", queue: false };
  const gate = "provider/anthropic@here";
  h.store.run("INSERT INTO gate (target,mode,places) VALUES(?, 'shut',0)", gate);
  assert.ok(!reserve(h, ask).held);
  h.store.run("UPDATE gate SET mode='opening',places=1 WHERE target=?", gate);
  const one = reserve(h, ask);
  assert.ok(one.held);
  assert.ok(!reserve(h, ask).held);
  h.modules.resource.rest(h, one.id);
  h.store.run("UPDATE gate SET mode='shut',places=0 WHERE target=?", gate);
  assert.equal(h.modules.resource.wake(h, one.id), false);
});

test("solo hub omits cluster same tag on harness accounts while keeping withSlice fail-closed, choices honors keepBack, and room skips when sampling is off", async t => {
  const { withSlice } = await import("../modules/dispatch/wire.mjs");
  const { choices } = await import("../modules/dispatch/choice.mjs");
  const h = kernel(t);
  const sharedRow = { same: "acct-1", windows: [{ used: 0.96, span: 168, resets: h.now() + 3 * 24 * hour }] };
  assert.equal(withSlice(h, sharedRow).slice, undefined, "withSlice must remain fail-closed without a leader slice");
  assert.equal(account(withSlice(h, sharedRow), h.now(), { keepBack: 0, headStart: 1 }).places, 0);

  h.setTo("keepBack", 0);
  h.setTo("headStart", 1);
  h.tables.harness.put({ id: "claude", use: 1, version: "2.1", state: "good", good: { version: "2.1" },
    accounts: [{ id: "claude", same: "org-hash-1" }], models: [{ id: "claude-haiku-5-5", family: "claude" }] });
  noted(h, "claude", [{ window: "week", used: 0.96, resets: h.now() + 3 * 24 * hour }]);
  await report(h, { cores: 8, cpu: 0, memory: 16, free: 13, disk: 70, totalDisk: 80 });
  assert.equal(h.tables.resource.get("here/claude").same, null, "solo hub must not mark single-machine harness account as cluster-shared");
  const opts = choices(h, { id: "T1", zone: "core", kind: "build", priority: 1 }, { person: "user", agent: {} });
  const claudeOpt = opts.find(o => o.model === "claude-haiku-5-5");
  assert.ok(claudeOpt && !claudeOpt.rests, "keepBack=0 should allow 96% weekly solo Claude account in choices()");

  h.live.helm = { lead: () => "here", term: () => 1 };
  h.modules.resource.syncSupplies(h);
  assert.equal(h.tables.resource.get("here/claude").same, "org-hash-1", "clustered hub must propagate account.same for slice partitioning");
  delete h.live.helm;
  h.modules.resource.syncSupplies(h);
  assert.equal(h.tables.resource.get("here/claude").same, null, "returning to solo clears auto-detected same");

  // Bug #19: even when a harness is in state="new" (e.g. before harness try), solo sync clears stale auto-same
  h.tables.resource.set("here/claude", { same: "org-hash-1" });
  h.tables.harness.set("claude", { state: "new" });
  h.modules.resource.syncSupplies(h);
  assert.equal(h.tables.resource.get("here/claude").same, null, "solo hub clears stale auto-same even when harness state is new");

  h.setTo("sampling", true);
  record(h, "here", { cores: 4, cpu: 99, load: 8, free: 0.5, memory: 16, pressure: 4, disk: 40 });
  assert.notEqual(room(h), "");
  h.setTo("sampling", false);
  assert.equal(room(h), "");
});

test("P46 wake() resumes a resting lease during post-reset inter-start stagger while still enforcing until", async t => {
  const h = kernel(t);
  const now = 1_000_000;
  h.now = () => now;
  await report(h, { cores: 8, cpu: 0, memory: 16, free: 8, disk: 70, totalDisk: 80, has: [] }, [
    { id: "here/remote", kind: "account", have: { jobs: 4 }, has: ["remote"], state: "ready",
      width: { places: 4, reopened: now, ceiling: 2 }, windows: [] }
  ]);
  const first = reserve(h, { id: "w:1", what: "agent", person: "user", zone: "core", session: "a1", account: "remote" });
  assert.ok(first.held);
  assert.ok(h.tables.resource.get("here/remote").width.next > now);
  assert.equal(h.modules.resource.rest(h, first.id), true);
  assert.equal(h.modules.resource.wake(h, first.id), true, "resting held lease must wake despite inter-start next stagger");
  assert.equal(h.modules.resource.rest(h, first.id), true);
  h.tables.resource.set("here/remote", { width: { places: 4, reopened: now, ceiling: 2, until: now + 60_000 } });
  assert.equal(h.modules.resource.wake(h, first.id), false, "resting held lease must still honor account until pause");
});

test("P46 wake() only re-acquires rested cores and account jobs without double-counting retained memory", async t => {
  const h = kernel(t);
  await report(h, { cores: 4, cpu: 0, memory: 16, free: 12, disk: 70, totalDisk: 80, has: [] }, [
    { id: "here/play", kind: "account", have: { jobs: 2 }, has: ["play"], state: "ready", width: { places: 2 }, windows: [] }
  ]);
  const a = reserve(h, { id: "m:1", what: "agent", person: "user", zone: "core", session: "a1", account: "play", cores: 1, memory: 6 });
  const b = reserve(h, { id: "m:2", what: "agent", person: "user", zone: "core", session: "a2", account: "play", cores: 1, memory: 6 });
  assert.ok(a.held && b.held);
  assert.equal(h.modules.resource.rest(h, a.id), true);
  assert.equal(h.modules.resource.rest(h, b.id), true);
  // Live free memory dipped below combined resting memory (10 < 12), but a already holds its 6 GB and cores/account are free.
  await report(h, { cores: 4, cpu: 0, memory: 16, free: 10, disk: 70, totalDisk: 80, has: [] }, [
    { id: "here/play", kind: "account", have: { jobs: 2 }, has: ["play"], state: "ready", width: { places: 2 }, windows: [] }
  ]);
  assert.equal(h.modules.resource.wake(h, a.id), true, "resting lease must wake when cores and account slots are free even after free memory dips");
  // Still refuses when cores or account slots are genuinely occupied.
  const c = reserve(h, { id: "m:3", what: "agent", person: "user", zone: "core", session: "a3", account: "play", cores: 1, memory: 1 });
  assert.ok(!c.held || h.modules.resource.wake(h, b.id) === false);
});
