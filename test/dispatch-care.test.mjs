import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, person, testOffers } from "./kernel.mjs";
import { addTask } from "../modules/task.mjs";
import { dispatch } from "../modules/dispatch.mjs";
import { report, reserve, release } from "../modules/resource.mjs";
import { local } from "../core/rights.mjs";
import { activity, aside, update, resume } from "../modules/dispatch/care.mjs";

const look = { cores: 8, memory: 32, cpu: 0, free: 30, disk: 110, totalDisk: 120 };
const run = { what: "run", person: "user", memory: 1, cores: 1, minutes: 10, queue: false };

test("S104 let short work finish before announced maintenance, say empty once after release, reopen on time", async t => {
  const hub = kernel(t);
  let now = 1000;
  hub.now = () => now;
  await report(hub, look);
  const at = now + 3_600_000;
  await hub.do("resource.off", { words: ["here", "update"], options: { at, for: "30m" } }, local);
  assert.ok(!reserve(hub, { ...run, minutes: 120 }).held);
  const short = reserve(hub, run);
  assert.ok(short.held);
  assert.equal(hub.dueAt("resource.drain/here"), at - 600_000);
  now = at - 600_000;
  update(hub, "here");
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind='resource.empty'"), 0);
  await release(hub, short.id, { clean: true });
  update(hub, "here");
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind='resource.empty'"), 1);
  now = at;
  update(hub, "here");
  assert.equal(hub.tables.resource.get("here").state, "off");
  assert.ok(!reserve(hub, run).held);
  now += 1_800_000;
  update(hub, "here");
  assert.ok(reserve(hub, run).held);
});

test("S103 active keyboard spaces starts, battery caps runs; a server stays available", async t => {
  const h = kernel(t);
  let now = 10;
  h.now = () => now;
  const plug = activity({ idle: 10, charging: false, battery: .65, hot: false }, "laptops");
  await report(h, { ...look, ...plug });
  const work = { ...run, what: "work", minutes: undefined };
  assert.ok(reserve(h, work).held);
  assert.ok(!reserve(h, work).held);
  assert.ok(!reserve(h, { ...run, cores: 2 }).held);
  now += 60_000;
  assert.ok(reserve(h, work).held);
  await report(h, { ...look, ...activity({ idle: 600 }, "laptops") });
  assert.ok(reserve(h, work).held);
  assert.ok(reserve(h, work).held);
});

test("P2 urgent work can displace only an eligible owner peer once a day, choosing the lowest pull", () => {
  const rows = [{ person: "owner", session: "first", priority: 3, pull: 2 },
    { person: "other", session: "second", priority: 3, pull: 1 },
    { person: "owner", session: "third", priority: 2, pull: 1.5 }];
  const urgent = { person: "owner", priority: 0 };
  assert.equal(aside(rows, urgent).session, "third");
  rows[2].stepped = true;
  assert.equal(aside(rows, urgent).session, "first");
  rows[0].compatible = false;
  assert.equal(aside(rows, urgent), undefined);
});

test("S103 only the isolated play demo gets a fixed small machine regardless of host pressure", async t => {
  const before = process.env.SWARM_DEMO;
  process.env.SWARM_DEMO = "1";
  t.after(() => {
    if (before == null) delete process.env.SWARM_DEMO;
    else process.env.SWARM_DEMO = before;
  });
  const h = kernel(t);
  h.setTo("sampling", true);
  await h.modules.resource.start(h);
  const row = h.tables.resource.get("here");
  assert.equal(row.free.cores, 8);
  assert.equal(row.free.memory, 28);
  assert.ok(row.free.disk > 0);
  assert.equal(row.load.there, false);
  assert.ok(h.dueAt("machine") > h.now());
  assert.ok(reserve(h, { ...run, what: "work" }).held);
  assert.ok(!reserve(h, { ...run, cores: 10 }).held);
});

test("J1 the board still receives scoped machine and allowance facts without private list commands", async t => {
  const hub = kernel(t);
  const now = hub.now();
  hub.store.run("INSERT INTO sample(at,machine,memory,free) VALUES(?,?,?,?)", now, "here", 32, 20);
  assert.equal(hub.modules.machine.samples(hub, {})[0].free, 20);
  assert.equal(hub.modules.allowance.accounts(hub, { owner: false }), undefined);
  assert.deepEqual(hub.modules.allowance.accounts(hub, { owner: true }), []);
  await testOffers(hub);
  assert.ok(hub.modules.allowance.accounts(hub, { owner: true }).some(a => a.account === "openai-1"));
  for (const key of ["load", "accounts", "machineSamples", "queue"]) assert.equal(hub.reads.has(key), false);
});

test("P2 urgent work at the machine cap requests one compatible pause, without waiting for a free offer", async t => {
  const h = kernel(t);
  await testOffers(h);
  h.setTo("most", 1);
  h.setTo("dispatch", true);
  h.after = () => {};
  const s = person(h, "ordinary", { state: "working", account: "openai-1", person: "user", origin: "hub" });
  const task = addTask(h, { id: "old", title: "Old", owner: s.name, state: "doing", priority: 3, zone: "core" }, "user");
  const r = reserve(h, { what: "work", person: "user", account: s.account, session: s.name, task: task.id, zone: "core" });
  assert.ok(r.held);
  addTask(h, { id: "urgent", title: "Urgent", model: "astra", priority: 0, zone: "core" }, "user");
  dispatch(h);
  dispatch(h);
  assert.equal(h.tables.session.get(s.name).state, "held");
  assert.equal(h.store.value("SELECT count(*) FROM event WHERE kind='dispatch.aside'"), 1);
});

test("S103 a critically low battery holds work, not the conversation or another owner's session", async t => {
  const h = kernel(t);
  await testOffers(h);
  const s = person(h, "author", { state: "working", account: "openai-1", person: "user", origin: "hub" });
  const r = reserve(h, { what: "work", person: "user", account: s.account, session: s.name, zone: "core" });
  assert.ok(r.held);
  await report(h, { ...look, battery: .19 });
  assert.equal(h.tables.session.get(s.name).state, "held");
  assert.equal(h.tables.session.get(s.name).ended, null);
});

test("C10 a check's requested cores and memory do not reserve them on each play author", async t => {
  const h = kernel(t);
  h.live.play = true;
  h.after = () => {};
  h.tables.harness.put({ id: "play", state: "good", use: 1, version: "1", good: { version: "1" },
    accounts: ["play"], models: [{ id: "play", family: "play" }, { id: "play-review", family: "play-review" }] });
  await report(h, { ...look, has: ["play"] }, []);
  h.setTo("dispatch", true);
  for (let i = 0; i < 3; i++) addTask(h, { id: "part" + i, title: "Part " + i, state: "ready",
    zone: "core", spec: { limits: { cores: 8, memory: 24 } } }, "user");
  for (let i = 0; i < 3; i++) dispatch(h);
  const held = h.tables.lease.all("WHERE state='held' AND what='work'");
  assert.equal(held.length, 3);
  for (const seat of held) {
    assert.equal(seat.takes.here.cores, .5);
    assert.equal(seat.takes.here.memory, 1);
  }
  const extra = what => reserve(h, { person: "user", what, account: "play", memory: 1, cores: .5 });
  assert.ok(extra("helper").held);
  assert.ok(extra("verify").held);
});

test("P2 session events release an idle account after two minutes and reacquire on work", async t => {
  const h = kernel(t), timers = new Map();
  h.later = (key, span, run) => run ? timers.set(key, { span, run }) : timers.delete(key);
  await testOffers(h);
  const s = person(h, "parent", { state: "waiting", account: "openai-1", person: "user", origin: "hub" });
  const grant = reserve(h, { what: "work", person: "user", account: s.account, session: s.name });
  const seat = () => h.tables.lease.get(grant.id).takes["here/openai-1"].jobs;
  h.emit("session.waiting", { ref: "session/parent", by: "hub" });
  const due = timers.get("lease.rest/parent");
  assert.equal(due.span, 120_000);
  assert.equal(seat(), 1);
  h.setTo("dispatch", true);
  addTask(h, { id: "ready", title: "Waiting for a seat", zone: "core", state: "ready" }, "user");
  timers.delete("dispatch");
  due.run();
  assert.equal(seat(), 0);
  assert.equal(timers.get("dispatch")?.span, 250);
  h.tables.session.set(s.name, { state: "working" });
  h.emit("session.working", { ref: "session/parent", by: "hub" });
  assert.equal(seat(), 1);
});

test("P46 a waiting account is reconsidered as soon as the provider gate reopens", async t => {
  const h = kernel(t);
  await testOffers(h);
  const target = "provider/openai@here";
  h.store.run("INSERT INTO gate(target,mode,places) VALUES(?,'shut',0)", target);
  const grant = reserve(h, { what: "ask", person: "user", account: "openai-1" });
  assert.ok(grant.wait);
  assert.ok(h.modules.dispatch.hasWaiters(h, target));
  assert.equal(h.modules.dispatch.width(h, target), 4);
  assert.equal(h.modules.dispatch.hasWaiters(h, "provider/other@here"), false);
  h.store.run("UPDATE gate SET mode='open' WHERE target=?", target);
  h.modules.dispatch.wake(h, target);
  assert.equal(h.tables.lease.get(grant.id).state, "held");
});

test("P2 eight idle workers retain memory, not eight jobs or cores; a reviewer can start and an author can wake", async t => {
  const h = kernel(t);
  h.live.play = true;
  await report(h, { ...look, has: ["play"] }, [{ id: "here/play", kind: "account", have: { jobs: 8 }, width: { places: 8 } }]);
  const grants = [];
  for (let i = 0; i < 8; i++) {
    const s = person(h, "agent" + i, { state: "working", account: "play", model: "play", origin: "hub", person: "user" });
    const grant = reserve(h, { what: "work", account: "play", person: "user", session: s.name, cores: 1, memory: 1 });
    assert.ok(grant.held);
    grants.push(grant.id);
  }
  const review = { what: "verify", account: "play", person: "user", memory: 1, cores: .5 };
  assert.ok(!reserve(h, review).held);
  for (const id of grants) {
    const { session } = h.tables.lease.get(id);
    h.tables.session.set(session, { state: "idle" });
    h.emit("session.idle", { ref: "session/" + session, by: "hub" });
  }
  assert.ok(reserve(h, review).held);
  const seat = () => h.tables.lease.get(grants[0]);
  assert.equal(seat().takes.here.memory, 1);
  assert.equal(seat().takes.here.cores, 0);
  assert.equal(seat().takes["here/play"].jobs, 0);
  assert.ok(h.modules.resource.wake(h, grants[0]));
  assert.equal(seat().takes["here/play"].jobs, 1);
  assert.equal(seat().takes.here.cores, 1);
});

test("S104 an unresponsive agent still holding a lease at off.at is saved before closing, releases its lease, and emits resource.empty", async t => {
  const h = kernel(t);
  let now = 1000;
  h.now = () => now;
  await report(h, look, [{ id: "here/openai-1", kind: "account", have: { jobs: 2 } }]);
  h.tables.zone.put({ id: "core", title: "Core", opened: 1, state: "open" });
  const s = person(h, "stuck", { state: "working", account: "openai-1", origin: "hub", person: "user", zone: "core" });
  const task = addTask(h, { id: "t-stuck", title: "Stuck work", owner: s.name, state: "doing", zone: "core" }, "user");
  const seat = reserve(h, { what: "work", person: "user", account: "openai-1", session: s.name, task: task.id, zone: "core" });
  assert.ok(seat.held);

  const steps = [];
  h.modules.repo = { ...h.modules.repo, configured: () => true };
  h.modules.task = { ...h.modules.task, save: async (_hub, tid, who) => {
    steps.push("save:" + tid + ":" + who + ":state=" + h.tables.session.get(who).state);
    return { delivered: true, bundle: "bundle-1" };
  } };
  h.modules.session = { ...h.modules.session,
    hold: (_hub, name) => { steps.push("hold:" + name); h.tables.session.set(name, { state: "held" }); },
    close: (_hub, name, why) => { steps.push("close:" + name + ":" + why); h.tables.session.set(name, { state: "closed", ended: h.now() }); }
  };
  const ordered = [];
  h.order = (kind, job) => ordered.push({ kind, job });

  const at = now + 3_600_000;
  await h.do("resource.off", { words: ["here", "maint"], options: { at, for: "1h" } }, local);
  now = at - 600_000;
  update(h, "here");
  assert.equal(h.tables.session.get(s.name).state, "held");
  assert.equal(h.tables.lease.get(seat.id).state, "held", "unresponsive agent still holds its lease");

  now = at;
  update(h, "here");
  assert.equal(ordered.length, 1);
  assert.equal(ordered[0].kind, "dispatch.save");
  assert.equal(ordered[0].job.data.force, true);
  assert.equal(ordered[0].job.data.close, true);
  const { save } = await import("../modules/dispatch/care.mjs");
  await save(h, ordered[0].job);
  assert.deepEqual(steps, ["hold:stuck", "save:t-stuck:stuck:state=held", "close:stuck:maintenance"]);
  assert.equal(h.tables.session.get(s.name).state, "closed");
  assert.equal(h.tables.lease.get(seat.id).state, "ended");
  assert.equal(h.store.value("SELECT count(*) FROM event WHERE kind='resource.empty'"), 1);
});

test("S104 a paused worker without an account remains held without booking another seat", async t => {
  const h = kernel(t);
  await report(h, look);
  const s = person(h, "noacct", { state: "held", account: null, origin: "hub", person: "user" });
  const seat = reserve(h, { what: "work", person: "user", session: s.name });
  await release(h, seat.id, { clean: true });
  h.store.run("INSERT INTO dispatch_pause(session, lease, day, reason, at) VALUES(?,?,1,'memory',?)", s.name, seat.id, h.now());
  assert.equal(resume(h), false);
  assert.equal(h.tables.session.get(s.name).state, "held");
  assert.equal(h.tables.lease.count("ended IS NULL"), 0);
});

test("giveWay does not preempt a session blocked on a human permission request", async t => {
  const h = kernel(t);
  await report(h, look, [{ id: "here/play", kind: "account", have: { jobs: 4 }, has: ["play"] }]);
  h.tables.zone.put({ id: "quay", title: "Quay", opened: 1, state: "open" });
  const ada = person(h, "ada", { state: "blocked", model: "play", account: "play/play", origin: "hub", person: "user", zone: "quay", ask: { id: "1:1" } });
  const tAda = addTask(h, { id: "quay-1", title: "Boarding guide", owner: ada.name, state: "doing", zone: "quay", priority: 2 }, "user");
  const tUrgent = addTask(h, { id: "core-1", title: "Urgent zoom", state: "ready", zone: "quay", priority: 0 }, "user");
  assert.ok(reserve(h, { what: "work", person: "user", account: "play", session: ada.name, task: tAda.id, zone: "quay" }).held);
  const { giveWay } = await import("../modules/dispatch/care.mjs");
  const paused = giveWay(h, tUrgent, { person: "user", cores: 1, memory: 2, agent: { model: "play" } });
  assert.equal(paused, undefined, "blocked agent waiting for permission must never be displaced");
  assert.equal(h.tables.session.get(ada.name).state, "blocked");
});

test("reclaimIdle keeps planners of open requests and idle sessions with unread or open mail", async t => {
  const h = kernel(t);
  await report(h, look, [{ id: "here/play", kind: "account", have: { jobs: 4 }, has: ["play"] }]);
  h.tables.zone.put({ id: "core", title: "Core", opened: 1, state: "open" });
  const req = addTask(h, { id: "core-req", kind: "request", title: "Map", state: "doing", zone: "core" }, "user");
  const doneTask = addTask(h, { id: "core-done", kind: "docs", title: "Caption", state: "done", zone: "core" }, "user");
  const planner = person(h, "core-plan", { role: "plan", state: "idle", task: req.id, model: "play", origin: "hub", person: "user", zone: "core" });
  const editor = person(h, "core-ed", { role: "docs", state: "idle", task: doneTask.id, model: "play", origin: "hub", person: "user", zone: "core" });
  assert.ok(reserve(h, { what: "plan", person: "user", account: "play", session: planner.name, task: req.id, zone: "core" }).held);
  assert.ok(reserve(h, { what: "work", person: "user", account: "play", session: editor.name, task: doneTask.id, zone: "core" }).held);
  h.store.run("INSERT INTO unread(reader,message) VALUES (?,?)", editor.name, 999);
  const { reclaimIdle } = await import("../modules/dispatch/care.mjs");
  assert.equal(reclaimIdle(h, 4), 0, "must not reclaim open-request planner or editor with unread mail");
  assert.equal(h.tables.session.get(planner.name).state, "idle");
  assert.equal(h.tables.session.get(editor.name).state, "idle");
});

test("S103 manual agent start runs while load.there=true, refuses cleanly when impossible, dispatch show explains S103 wait, and LEASE_UNAVAILABLE never files a trouble", async t => {
  const { choiceWords } = await import("../modules/dispatch/choice.mjs");
  const { reconsider } = await import("../modules/dispatch/lease.mjs");
  const { jobs: sessionJobs, runtime } = await import("../modules/session/runtime.mjs");
  const h = kernel(t);
  let now = Date.UTC(2026, 11, 31, 16, 0, 0);
  h.now = () => now;
  h.setTo("dispatch", true);
  h.setTo("giveWay", "laptops");
  await testOffers(h, { ...look, there: true });
  h.tables.zone.put({ id: "clean", title: "Clean", opened: now, state: "open" });

  // 1. Two ready tasks while load.there=true: T1 begins immediately; T2 waits on S103 and dispatch show names it.
  const t1 = addTask(h, { id: "clean-1", title: "First task", state: "ready", zone: "clean" }, "user");
  const t2 = addTask(h, { id: "clean-2", title: "Second task", state: "ready", zone: "clean" }, "user");
  dispatch(h);
  assert.equal(h.tables.task.get(t1.id).state, "doing");
  assert.equal(h.tables.task.get(t2.id).state, "ready");
  const firstLease = h.tables.lease.first("WHERE task = ? AND state = 'held'", t1.id);
  assert.ok(firstLease);

  // Immediately within the minute, dispatch show explains S103 instead of waits:null.
  now += 4_000;
  const shown = h.read("choice", { id: t2.id });
  assert.equal(shown.waits?.for, "there");
  assert.equal(shown.waits?.lasting, false);
  assert.equal(shown.waits?.until, firstLease.began + 60_000);
  assert.match(shown.waits?.say, /^a person is using the machine until /);
  assert.ok(shown.offers.length > 0 && shown.offers.every(o => o.blocked?.for === "there"));
  assert.match(choiceWords(shown, "en"), /a person is using the machine/);
  assert.match(choiceWords(shown, "zh"), /有人正在使用这台机器/);

  // Second dispatch pass within the minute persists waits/lacks on T2 and arms dispatch.there timer.
  dispatch(h);
  assert.equal(h.tables.task.get(t2.id).state, "ready");
  assert.equal(h.tables.task.get(t2.id).lacks, "there");
  assert.match(h.tables.task.get(t2.id).waits, /a person is using the machine/);
  assert.equal(h.dueAt("dispatch.there"), firstLease.began + 60_000);

  // 2. Manual human swarm agent start within the minute succeeds immediately with a byHand lease and 0 troubles.
  const started = await h.do("agent.start", {
    words: ["manual within 1m"], options: { zone: "clean", harness: "pi", model: "opus" }
  }, local);
  const manualSession = h.tables.session.get(started.name);
  assert.ok(manualSession && !manualSession.ended);
  const manualLease = h.tables.lease.first("WHERE session = ? AND state = 'held'", started.name);
  assert.ok(manualLease, "manual human start must hold its lease immediately");
  assert.equal(manualLease.request.byHand, true);
  assert.equal(h.tables.trouble.count(), 0);

  // 3. Automatic/non-human start within the minute still respects the S103 brake; queued claim waits until +60s.
  const autoBlocked = reserve(h, { what: "work", person: "user", zone: "clean", queue: false });
  assert.equal(autoBlocked.held, undefined);
  assert.equal(autoBlocked.no, "a person is using the machine");
  const queued = reserve(h, { what: "agent", person: "user", zone: "clean", queue: 65_000 });
  assert.equal(queued.wait, true);
  assert.equal(h.tables.lease.get(queued.id).why, "a person is using the machine");
  assert.equal(h.dueAt("lease.there/here"), manualLease.began + 60_000);

  // Advance past +60s from the last agent lease -> queued lease becomes held and T2 dispatches cleanly.
  now = manualLease.began + 60_001;
  reconsider(h);
  assert.equal(h.tables.lease.get(queued.id).state, "held");
  await release(h, queued.id, { clean: true });
  now += 60_001;
  dispatch(h);
  assert.equal(h.tables.task.get(t2.id).state, "doing");

  // 4. When manual start cannot run (machine off or low battery), refuse cleanly in one sentence with 0 sessions/troubles.
  const beforeSessions = h.tables.session.count();
  h.tables.resource.set("here", { state: "off" });
  await assert.rejects(
    h.do("agent.start", { words: ["on off machine"], options: { zone: "clean", harness: "pi", model: "opus" } }, local),
    err => err.code === "state" && /here is off/.test(err.message)
  );
  await assert.rejects(
    h.do("agent.start", { words: ["停用机器"], options: { zone: "clean", harness: "pi", model: "opus" } }, { ...local, lang: "zh" }),
    err => err.code === "state" && /here 已停用/.test(err.message)
  );
  assert.equal(h.tables.session.count(), beforeSessions);
  assert.equal(h.tables.trouble.count(), 0);

  // 5. Defense in depth: async LEASE_UNAVAILABLE inside session.launch closes shift/session cleanly without filing a trouble.
  h.tables.resource.set("here", { state: "ready" });
  const failName = "launch-unavail";
  h.tables.session.add({
    name: failName, role: "build", zone: "clean", title: "Launch test",
    account: "anthropic-1", model: "opus", family: "claude", harness: "pi",
    trust: "work", origin: "hub", person: "user", root: failName,
    state: "starting", since: now, moved: now, shift: 1, machine: "here", hub: "here", noted: {}
  });
  h.store.run(`INSERT INTO shift(session,n,kind,state,harness,account,model,writer,by,began,outbox,request)
    VALUES(?,1,'program','opening','pi','anthropic-1','opus','w-unavail','user',?,'[]','{}')`, failName, now);
  const shifts = runtime(h);
  const origLaunch = shifts.launch.bind(shifts);
  shifts.launch = async () => { throw Object.assign(Error("a person is using the machine"), { code: "LEASE_UNAVAILABLE" }); };
  try {
    const res = await sessionJobs["session.launch"].run(h, { data: { session: failName, n: 1 } });
    assert.equal(res, false, "LEASE_UNAVAILABLE must return false rather than throwing hub.fault");
  } finally {
    shifts.launch = origLaunch;
  }
  assert.equal(h.tables.session.get(failName).state, "closed");
  assert.equal(h.tables.session.get(failName).why, "a person is using the machine");
  assert.equal(h.store.value("SELECT count(*) FROM event WHERE kind = 'hub.fault'"), 0);
  assert.equal(h.tables.trouble.count(), 0);
});
