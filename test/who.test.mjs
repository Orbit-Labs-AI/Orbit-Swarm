import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { ask, reason, sayReason, ASK } from "../modules/dispatch/who.mjs";
import { report, reserve, release } from "../modules/resource.mjs";
import { local, through } from "../core/rights.mjs";
import { may, offersFor } from "../modules/dispatch.mjs";

const base = { person: "alice", machine: "laptop", harness: "terminal", has: ["macos", "docker"],
  walls: ["clean"], can: ["mcp", "deny"], levels: ["low", "high"], window: 1e6, model: "opal", family: "red",
  most: { cores: 8, memory: 28 }, free: { cores: 6, memory: 10 }, signed: true };
const claim = { person: "alice", memory: 1, cores: .5 };

test("C6 all sixteen questions count independently, even when the first fails", () => {
  const cases = [
    [{ person: "ben" }], [{ isolated: "finance" }, { session: "alice/ada", zone: "core" }],
    [{ has: ["windows"] }], [{ walls: "jail" }], [{ agent: { can: ["tool"] } }],
    [{ agent: { family: "blue" } }], [{ agent: { effort: "max" } }], [{ memory: 40 }, { free: { memory: 50, cores: 1 } }],
    [{ never: ["opal"] }], [{ agent: { apart: { must: true, families: ["red"] } } }],
    [{}, { signed: false }], [{}, { gate: true }], [{}, { rests: true }], [{}, { lentOut: true }],
    [{}, { taken: true }], [{ memory: 20 }]
  ];
  assert.equal(ask(claim, base), 0);
  for (const [i, [change, offer]] of cases.entries()) {
    assert.equal(ask({ ...claim, ...change }, { ...base, ...offer }), 1 << i, ASK[i]);
  }
  assert.equal(ask({ ...claim, private: true }, { ...base, share: true, person: "ben", taken: true }), 1 | 1 << 14);
  assert.equal(ask({ ...claim, agent: { apart: { names: ["alice/writer"] } } }, { ...base, session: "alice/writer" }), 1 << 9);
});

test("S101 distinguish impossible from temporarily unavailable without naming hidden offers", () => {
  const offers = [{ ...base, rests: true, until: "17:00" }, { ...base, model: "blue" }];
  assert.equal(reason(claim, offers), null);
  const busy = reason({ ...claim, agent: { model: "opal" } }, offers);
  assert.equal(busy.lasting, false);
  assert.equal(busy.for, "allowance");
  assert.match(busy.say, /only opal.*17:00.*without that/);
  assert.equal(reason({ ...claim, has: ["windows"] }, offers).lasting, true);
  const hidden = reason(claim, [{ ...base, person: "hidden", machine: "secret", signed: false }]);
  assert.doesNotMatch(hidden.say, /hidden|secret/);
  assert.equal(reason(claim, [{ ...base, rests: true, until: 50 }, { ...base, taken: true, until: 70 }]).until, 50);
  const reset = Date.UTC(2026, 1, 28, 17, 33);
  assert.match(reason(claim, [{ ...base, rests: true, until: reset }], "Asia/Shanghai").say, /2026-03-01 01:33/);
});

test("M4 private windows cannot infer resource reports or private leases", async t => {
  const hub = kernel(t);
  hub.tables.person.add({ id: "alice", at: 1, salt: "fixture" });
  await report(hub, { cores: 8, cpu: 0, memory: 16, free: 8, disk: 70, totalDisk: 80, has: ["git"] });
  const member = through(hub, { person: "alice", name: "alice", trust: "member" });
  assert.deepEqual(member.tables.resource.all(), []);
  assert.deepEqual(member.tables.lease.all(), []);
  assert.equal(hub.handles.get("resource").find(member, "here"), undefined);
  assert.equal(may(hub, { what: "run", person: "user", has: ["git"] }), null);
  assert.match(may(hub, { what: "run", person: "user", has: ["windows"] }).say, /windows/);
  assert.equal(may(hub, { what: "run", person: "alice", private: true }).lasting, true);
});

test("C6 who.ask() blocks isolated session from leaving to non-isolated claim (seams.md #28) and allows same isolated boundary subzone", () => {
  const nonIsolated = { person: "alice", zone: "core", memory: 1, cores: 0.5 };
  const isolatedSession = { ...base, session: "alice/sec", zone: "salaries", isolated: "salaries" };
  assert.notEqual(ask(nonIsolated, isolatedSession), 0, "isolated session must not leave to non-isolated zone");

  const sameBoundary = { person: "alice", zone: "salaries.pay", isolated: "salaries", memory: 1, cores: 0.5 };
  const subzoneSession = { ...base, session: "alice/sec2", zone: "salaries.hr", isolated: "salaries" };
  assert.equal(ask(sameBoundary, subzoneSession), 0, "session inside same isolated ancestor boundary should pass isolation check");
});

test("S101 offersFor() forwards shut account reset time into may().until", async t => {
  const hub = kernel(t);
  const resetAt = 1_700_000_000_000;
  hub.now = () => resetAt - 3600_000;
  await report(hub, { cores: 8, cpu: 0, memory: 16, free: 8, disk: 70, totalDisk: 80, has: ["git"] }, [
    { id: "here/provider", kind: "account", have: { jobs: 1 }, has: ["provider"], state: "shut",
      off: { until: resetAt }, windows: [{ name: "5h", span: 5, used: 1, resets: resetAt, at: hub.now() }] }
  ]);
  hub.tables.harness.add({
    id: "play", state: "good", use: 1, version: "1", good: { version: "1" },
    accounts: [{ id: "provider" }], models: [{ id: "opus", family: "provider" }]
  });
  const why = may(hub, { what: "agent", person: "user", zone: "core", agent: { model: "opus" } });
  assert.equal(why?.for, "allowance");
  assert.equal(why?.until, resetAt, "shut account reset time must be surfaced in may().until");
});

test("M4.4 offline machine reports for:'away' naming the machine instead of room, and stays hidden from non-owners", () => {
  const off = reason(claim, [{ ...base, machine: "alice.laptop", away: true, free: {} }]);
  assert.equal(off.lasting, false);
  assert.equal(off.for, "away");
  assert.match(off.say, /alice.laptop is offline/);
  const hiddenOff = reason(claim, [{ ...base, person: "other", machine: "other.secret", away: true }]);
  assert.equal(hiddenOff.lasting, true);
  assert.doesNotMatch(hiddenOff.say, /other.secret/);
});

test("M4 partial share merges share caps onto non-opt-in capacity in usable()/may() while keeping opt-in gpu/jobs gated", async t => {
  const hub = kernel(t);
  hub.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  hub.tables.person.add({ id: "alice", title: "Alice", state: "open", by: "user", at: 1, salt: "s" });
  hub.store.run("INSERT INTO granted(person,zone,level,by,at) VALUES('alice','core',3,'user',1)");
  await report(hub, { cores: 8, cpu: 0, memory: 16, free: 12, disk: 80, totalDisk: 100, has: ["git", "clean"] }, []);
  const machine = hub.tables.resource.get("here");
  hub.tables.resource.set("here", { have: { ...machine.have, gpu: 2 }, free: { ...machine.free, gpu: 2 } });
  await hub.do("share.add", { words: ["here", "core"], options: { most: "cores=4" } }, local);

  const req = { what: "run", person: "alice", zone: "core", cores: 2, memory: 2, walls: "clean", queue: false };
  const grant = reserve(hub, req);
  assert.equal(grant.held, true);
  assert.equal(may(hub, { ...req, cores: 3 })?.for, "room");
  assert.equal(may(hub, { ...req, cores: 3 })?.lasting, false);
  await release(hub, grant.id, { clean: true });

  assert.equal(offersFor(hub, req).length, 1);
  assert.equal(may(hub, req), null);
  assert.equal(may(hub, { ...req, cores: 5 })?.for, "size");
  assert.equal(may(hub, { ...req, cores: 5 })?.lasting, true);
  assert.equal(may(hub, { ...req, memory: 20 })?.for, "size");
  assert.equal(may(hub, { ...req, memory: 14 })?.for, "room");
  assert.equal(may(hub, { ...req, gpu: 1 })?.for, "size");
  assert.equal(may(hub, { ...req, gpu: 1 })?.lasting, true);

  await hub.do("share.drop", { words: ["here", "core"] }, local);
  await hub.do("share.add", { words: ["here", "core"], options: { most: "cores=4,gpu=2" } }, local);
  const ownerGpu = reserve(hub, { what: "run", person: "user", cores: 1, memory: 1, gpu: 1, queue: false });
  assert.equal(ownerGpu.held, true);
  assert.equal(may(hub, { ...req, gpu: 1 }), null);
  assert.equal(may(hub, { ...req, gpu: 2 })?.for, "room");
  assert.equal(may(hub, { ...req, gpu: 2 })?.lasting, false);
  await release(hub, ownerGpu.id, { clean: true });
});

test("S4-04 usable() clamps negative cores to 0 and reason() formats IEEE-754 floats cleanly without rounding up to needed", async t => {
  const hub = kernel(t);
  await report(hub, { cores: 12, cpu: 80, memory: 64, free: 40, disk: 80, totalDisk: 100, has: ["play"] }, []);
  // Book more cores than free.cores (2.4) to reproduce negative IEEE-754 remainder (-3.6000000000000005)
  for (let i = 1; i <= 6; i++) {
    hub.tables.lease.add({
      id: "l-" + i, node: "here", what: "agent", person: "user", state: "held", digest: "d-" + i,
      request: { cores: 1, memory: 1 }, takes: { here: { cores: 1, memory: 1 } }, epoch: [1, 1], ahead: i, asked: i
    });
  }
  const usableRows = hub.modules.resource.usable(hub, { person: "user" });
  const hereRow = usableRows.find(r => r.resource.id === "here");
  assert.equal(hereRow.free.cores, 0, "usable free.cores must clamp to 0, never negative");

  const rNeg = reason({ person: "alice", cores: 0.5, memory: 1 }, [{ ...base, free: { cores: -3.6000000000000005, memory: 10 } }]);
  assert.equal(rNeg.say, "the machine has 0 cores free, 0.5 are needed");

  const rFloat = reason({ person: "alice", cores: 0.5, memory: 1 }, [{ ...base, free: { cores: 0.46000000000000085, memory: 10 } }]);
  assert.equal(rFloat.say, "the machine has 0.4 cores free, 0.5 are needed");

  const rTiny = reason({ person: "alice", cores: 0.05, memory: 1 }, [{ ...base, free: { cores: 0.041, memory: 10 } }]);
  assert.equal(rTiny.say, "the machine has 0.04 cores free, 0.05 are needed");
});

test("S103 reason() surfaces person-using cooldown and low battery cleanly in EN and ZH without shifting ASK bits", () => {
  const until = Date.UTC(2026, 11, 31, 16, 5);
  const using = reason(claim, [{ ...base, there: true, until }], "Asia/Shanghai");
  assert.equal(using.lasting, false);
  assert.equal(using.for, "there");
  assert.equal(using.until, until);
  assert.match(using.say, /^a person is using the machine until 2027-01-01 00:05$/);
  assert.equal(sayReason(using, "zh"), "有人正在使用这台机器，2027-01-01 00:05 恢复");

  const low = reason(claim, [{ ...base, battery: true }], "Asia/Shanghai");
  assert.equal(low.lasting, false);
  assert.equal(low.for, "battery");
  assert.equal(low.say, "battery is low");
  assert.equal(sayReason(low, "zh"), "电池电量过低");
});
