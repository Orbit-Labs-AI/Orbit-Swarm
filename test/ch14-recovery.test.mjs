import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { kernel, root, person, speaker } from "./kernel.mjs";
import { Shifts } from "../modules/session/shift.mjs";
import { trackProcess } from "./cleanup.mjs";
import { local, stagedBriefCaller } from "../core/rights.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask, briefing } from "../modules/task.mjs";
import { close, succeed } from "../modules/session.mjs";
import { restore, runtime } from "../modules/session/runtime.mjs";
import { reserve, cancelWaiting, releaseClosed } from "../modules/dispatch/lease.mjs";
import { start as startWire } from "../modules/dispatch/wire.mjs";
import { report } from "../modules/resource.mjs";
import { shiftFolderPath } from "../core/paths.mjs";
import { writeShiftOwner } from "../host/shift-folder.mjs";
import { stateDirOf } from "../core/move.mjs";

test("S123 pure leaderless swarm (absent @lead) raises coalesced leaderless/* notice for owner & agent asks and separates isolated zones", async t => {
  const hub = kernel(t);
  await hub.start();
  openZone(hub, "core", { title: "Core" }, "user");
  openZone(hub, "nl", { title: "NoLead" }, "user");
  openZone(hub, "core.staff", { title: "Staff", isolated: true }, "user");
  const ada = speaker(hub, person(hub, "ada", { zone: "core", role: "build", state: "idle" }));

  // Zero @lead ever started: owner + agent non-isolated asks coalesce under leaderless/* (form: read)
  await hub.do("ask", { args: { text: "@nl Owner ask no lead?", zone: "nl" } }, local);
  await hub.do("ask", { args: { text: "@nl Agent ask no lead?", zone: "nl" } }, ada);
  await hub.do("ask", { args: { text: "@core Owner ask core?", zone: "core" } }, local);
  await hub.do("ask", { args: { text: "@core.staff Iso ask no lead?", zone: "core.staff" } }, local);

  const openNotices = hub.tables.notice.all("WHERE state='open' ORDER BY id");
  const pub = openNotices.filter(n => n.source === "leaderless/*");
  const iso = openNotices.filter(n => n.source === "leaderless/core.staff");
  assert.equal(pub.length, 1, "non-isolated leaderless asks coalesce into one leaderless/* notice");
  assert.equal(pub[0].count, 3);
  assert.equal(pub[0].form, "read");
  assert.equal(iso.length, 1, "isolated zone keeps a separate leaderless/core.staff notice");
  assert.equal(iso[0].zone, "core.staff");
  assert.equal(iso[0].form, "read");
});

test("S120 staged successor task briefing succeeds after early predecessor close while enforcing live grants & handover binding", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  await hub.start();
  openZone(hub, "core", { title: "Core" }, "user");
  openZone(hub, "sec", { title: "Secret", isolated: true }, "user");

  const tWork = addTask(hub, { zone: "core", title: "Handover task", kind: "build" }, "user");
  const pred = hub.modules.session.open(hub, {
    name: "pred-b", zone: "core", role: "build", harness: "play", model: "play", task: tWork.id
  }, "user");
  hub.modules.task.move(hub, tWork.id, "doing", "pred-b", { owner: "pred-b" });
  assert.ok(hub.tables.post.first("WHERE session='pred-b' AND state='held'"));

  const heir = succeed(hub, "pred-b", { name: "heir-b", zone: "core", role: "build", harness: "play", model: "play" });
  // Early close of predecessor (Scenario B): pred-b.ended != null while post & task remain pending transfer
  close(hub, "pred-b", "done", "user");
  assert.ok(hub.tables.session.get("pred-b").ended != null);
  assert.equal(hub.tables.post.count("session='heir-b' AND state='held'"), 0);

  // Brief rendering for unconfirmed heir-b must NOT fail with 404 "there is no list task"
  const rendered = briefing(hub, [hub.tables.task.get(tWork.id)], hub.tables.session.get(heir.name));
  assert.match(rendered, /Handover task/);
  const fullBrief = hub.modules.context.brief(hub, hub.tables.session.get(heir.name), "continue");
  assert.match(fullBrief, /Handover task/);

  // Security: if handover target is cleared or boundary differs, stagedBriefCaller refuses
  hub.tables.session.set("pred-b", { noted: {} });
  assert.equal(stagedBriefCaller(hub, hub.tables.session.get(heir.name)), null);
  hub.tables.session.set("pred-b", { noted: { target: "heir-b" } });
  hub.tables.session.set("heir-b", { boundary: "sec" });
  assert.equal(stagedBriefCaller(hub, hub.tables.session.get(heir.name)), null);
});

test("S120 kit digest stays stable before context.start() so reboot post.held replay never sets spurious reconfigure", async t => {
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core" }, "user");
  const s = person(hub, "heir-kit", { zone: "core", role: "build", origin: "hub", state: "working", shift: 1 });
  speaker(hub, s);
  // Before hub.start() / context.start(), hub.live.contextSkills is unset — refresh must lazily install built-in skills
  assert.equal(hub.live.contextSkills, undefined);
  const preStart = hub.modules.context.refresh(hub, hub.tables.session.get(s.name));
  assert.ok(preStart.skills.length > 0, "built-in skills installed lazily before context.start");
  await hub.start();
  const postStart = hub.modules.context.refresh(hub, hub.tables.session.get(s.name));
  assert.equal(postStart.digest, preStart.digest, "pre-start and post-start kit digests must match identically");
});

test("S120 closing a queued session cancels local waits lease and hub restart drops orphaned local waits while keeping remote waits", async t => {
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core" }, "user");
  await report(hub, { cores: 1, cpu: 0, memory: 8, free: 6, disk: 80, totalDisk: 100 });
  const holder = reserve(hub, { person: "user", what: "work", session: "busy-1", cores: 1, memory: 2, queue: false });
  assert.equal(holder.held, true);

  person(hub, "queued-close", { zone: "core", role: "build", origin: "hub", state: "starting" });
  const wClose = reserve(hub, { person: "user", what: "work", session: "queued-close", cores: 1, memory: 2, queue: 30_000 });
  assert.equal(wClose.wait, true);
  assert.equal(cancelWaiting(hub, "queued-close", "closed"), 1);
  assert.equal(hub.tables.lease.get(wClose.id).state, "ended");

  // Closed session with an orphaned local waits lease is also cleaned by releaseClosed & orphanLease audit
  person(hub, "closed-wait", { zone: "core", role: "build", origin: "hub", state: "closed", ended: hub.now() });
  const wOrphan = reserve(hub, { person: "user", what: "work", session: "closed-wait", cores: 1, memory: 2, queue: 30_000 });
  assert.equal(wOrphan.wait, true);
  releaseClosed(hub, hub.tables.lease.get(wOrphan.id));
  assert.equal(hub.tables.lease.get(wOrphan.id).state, "ended");

  // Hub restart (wire.start): orphaned local waits lease (no in-memory waiter) is ended; remote waits lease stays waiting
  person(hub, "heir-wait", { zone: "core", role: "build", origin: "hub", state: "starting" });
  const wLocal = reserve(hub, { person: "user", what: "work", session: "heir-wait", cores: 1, memory: 2, queue: 30_000 });
  const wRemote = reserve(hub, { person: "user", what: "work", session: "remote-1", trace: "peer-a", remote: true, cores: 1, memory: 2, queue: 30_000 });
  assert.equal(wLocal.wait, true);
  assert.equal(wRemote.wait, true);

  startWire(hub);
  assert.equal(hub.tables.lease.get(wLocal.id).state, "ended", "orphaned local wait dropped on hub restart");
  assert.equal(hub.tables.lease.get(wRemote.id).state, "waits", "remote wait preserved across restart");
});

test("S120 restore recovers staged successor with failed shift > 0 and env.make recovers unspawned EEXIST folder", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  openZone(hub, "core", { title: "Core" }, "user");
  const pred = person(hub, "pred-r", { zone: "core", role: "build", origin: "hub", harness: "play", model: "play", state: "closed", ended: hub.now(), shift: 1 });
  const heir = person(hub, "heir-r", { zone: "core", role: "build", origin: "hub", harness: "play", model: "play", state: "starting", before: "pred-r", shift: 1 });
  hub.tables.session.set("pred-r", { noted: { target: "heir-r", handoff: "hk-1" } });
  hub.store.run(`INSERT INTO shift(session,n,kind,state,request,harness,writer,began,ended,released,why)
    VALUES('pred-r',1,'program','closed','{}','play','w-p',1,2,2,'handover')`);
  hub.store.run(`INSERT INTO shift(session,n,kind,state,request,harness,writer,began,ended,released,why)
    VALUES('heir-r',1,'program','closed','{}','play','w-h',3,4,4,'launch failed')`);

  const ordered = [];
  hub.order = (kind, opts) => { ordered.push({ kind, opts }); return { id: ordered.length, done: Promise.resolve() }; };
  await restore(hub);
  assert.equal(hub.tables.session.get("heir-r").shift, 2, "restore retries handoff when staged successor shift 1 failed before opening");
  assert.ok(ordered.some(j => j.kind === "session.launch" && j.opts.side === "heir-r/2"));

  // Active shift folder EEXIST recovery for unspawned retry vs refusal of foreign folder
  await report(hub, { cores: 4, cpu: 0, memory: 16, free: 14, disk: 80, totalDisk: 100 });
  const seat = reserve(hub, { person: "user", what: "work", session: "heir-r", zone: "core", cores: 1, memory: 2, queue: false });
  assert.equal(seat.held, true);
  const doorFile = await import("../modules/session/runtime.mjs").then(m => m.doorFor(hub, "heir-r", "hk-1"));
  const shiftRow = { session: "heir-r", n: 2, key: "k2", began: 10, pid: null, epoch: [1, 1] };
  const cwd = path.join(hub.tables.session.get("heir-r").dir ?? path.join(process.env.SWARM_ROOT, "agents", "heir-r"));
  fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
  hub.tables.session.set("heir-r", { dir: cwd });
  // Pre-create same-shift unspawned folder as if SIGKILL hit after env.make() before host.start()
  const bid = hub.live.boardId ?? hub.localLedger?.name ?? "here";
  hub.store.run("INSERT OR IGNORE INTO setting (name, value) VALUES ('board.id', ?)", JSON.stringify(bid));
  const folder = shiftFolderPath(bid, stateDirOf(hub), { session: { name: "heir-r" }, shift: shiftRow, lease: seat.id });
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeShiftOwner(folder, { board: bid, root: path.dirname(stateDirOf(hub)), state: stateDirOf(hub), session: "heir-r", n: 2, lease: seat.id });

  const plan = await hub.modules.env.make(hub, {
    session: hub.tables.session.get("heir-r"), shift: shiftRow, cwd, door: doorFile, lease: seat.id, kit: { read: [] }, write: []
  });
  assert.ok(plan.cwd);
  await plan.drop();

  // Foreign owner marker must still be refused with EEXIST
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeShiftOwner(folder, { board: "other-board", root: "/tmp/other", state: "/tmp/other/state", session: "other", n: 9, lease: "other:9" });
  await assert.rejects(hub.modules.env.make(hub, {
    session: hub.tables.session.get("heir-r"), shift: shiftRow, cwd, door: doorFile, lease: seat.id, kit: { read: [] }, write: []
  }), { code: "EEXIST" });
  fs.rmSync(folder, { recursive: true, force: true });
});

test("S120 concurrent shifts.resume during active flush does not kill healthy shift as unconfirmed pipe write", { timeout: 10000 }, async t => {
  const hub = kernel(t);
  hub.order = () => {};
  hub.later = () => {};
  const shifts = new Shifts(hub, {
    home: root, state: path.join(root, "state"), board: root,
    allowed: s => !s.ended && !s.held,
    prepare: async s => ({
      cwd: root, env: { SWARM_ROOT: root, PATH: process.env.PATH },
      lease: "local", kit: {}, folder: path.join(root, "agents", s.name),
    }),
    take: () => {},
    release: async () => {},
  });
  t.after(() => shifts.detach());
  const s = person(hub, "flush-race", { harness: "play", state: "starting", machine: "here", origin: "hub" });
  fs.mkdirSync(path.join(root, "agents", s.name), { recursive: true });
  const ref = shifts.open(s, { key: "k-race", text: "[#1] hi", ids: [1], lease: "local", slot: "work", epoch: [1, 1] });
  await shifts.launch(ref);
  const proc = shifts.get(ref);
  trackProcess(proc, t, { folder: shifts.folder(ref) });

  // Intercept save() at the exact moment flush() marks outbox[0].begun=true before host.send finishes
  const origSave = shifts.save.bind(shifts);
  let concurrentResume = null;
  shifts.save = row => {
    origSave(row);
    if (!concurrentResume && row.outbox?.[0]?.begun && !row.outbox?.[0]?.sent) {
      concurrentResume = shifts.resume(ref);
    }
  };
  await shifts.flush(ref);
  shifts.save = origSave;
  assert.ok(concurrentResume, "resume ran concurrently while outbox[0] was begun && !sent");
  assert.equal(await concurrentResume, true);
  const after = shifts.get(ref);
  assert.notEqual(after.state, "closing", "concurrent resume must not close an actively flushing shift");
  assert.notEqual(after.why, "unconfirmed pipe write");
  assert.equal(after.outbox.every(e => e.sent), true, "in-flight flush completed normally");

  // Contrast: when no flush is active, an unconfirmed begun && !sent packet still closes cleanly
  after.outbox.push({ ids: [2], lines: ["{}"], begun: true, sent: false });
  shifts.save(after);
  await shifts.resume(ref);
  const closed = shifts.get(ref);
  assert.equal(closed.state, "closed");
  assert.equal(closed.why, "unconfirmed pipe write");
});

test("agent.resume restores the session post for brief() and launch while enforcing open zone and single chief", { timeout: 15000 }, async t => {
  const hub = kernel(t);
  hub.live.play = true;
  await hub.start();
  openZone(hub, "tides", { title: "Tides" }, "user");
  const task = addTask(hub, { zone: "tides", title: "Boarding sign", kind: "docs" }, "user");
  const editor = hub.modules.session.open(hub, {
    name: "tides-ed", zone: "tides", role: "docs", harness: "play", model: "play", task: task.id, text: "draft"
  }, "user");
  const waitIdle = name => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { off(); reject(Error(name + " did not become idle")); }, 8000);
    const off = hub.listen(() => {
      if (hub.tables.session.get(name)?.state === "idle") { clearTimeout(timer); off(); resolve(); }
    });
    if (hub.tables.session.get(name)?.state === "idle") { clearTimeout(timer); off(); resolve(); }
  });
  await waitIdle(editor.name);
  const waitClosed = name => new Promise((resolve, reject) => {
    const done = () => !hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", name);
    if (done()) return resolve();
    const timer = setTimeout(() => { off(); reject(Error(name + " shift did not close")); }, 8000);
    const off = hub.listen(() => { if (done()) { clearTimeout(timer); off(); resolve(); } });
  });
  await hub.do("agent.close", { args: { names: [editor.name], why: "idle" } }, local);
  await waitClosed(editor.name);
  await hub.reactions.settle();
  assert.equal(hub.tables.post.first("WHERE session=? AND zone='tides' AND role='docs'", editor.name)?.state, "ended");

  await hub.do("agent.resume", { args: { name: editor.name, text: "answer boarding check" } }, local);
  assert.equal(hub.tables.post.first("WHERE session=? AND zone='tides' AND role='docs'", editor.name)?.state, "held");
  const resumedRow = hub.tables.session.get(editor.name);
  const fullBrief = hub.modules.context.brief(hub, resumedRow, "answer boarding check");
  assert.match(fullBrief, /Boarding sign/);
  await waitIdle(editor.name);
  assert.equal(hub.events.all("WHERE kind='hub.fault'").length, 0);

  // Refuses resuming a closed coord when another coord holds the zone
  const c1 = hub.modules.session.open(hub, { name: "c1", zone: "tides", role: "coord", harness: "play", model: "play", text: "coord" }, "user");
  await waitIdle(c1.name);
  await hub.do("agent.close", { args: { names: [c1.name], why: "done" } }, local);
  await waitClosed(c1.name);
  await hub.reactions.settle();
  const c2 = hub.modules.session.open(hub, { name: "c2", zone: "tides", role: "coord", harness: "play", model: "play", text: "coord2" }, "user");
  await waitIdle(c2.name);
  await assert.rejects(hub.do("agent.resume", { args: { name: c1.name } }, local), /already has an active coord/);

  // Refuses resuming into a closed zone
  await hub.do("agent.close", { args: { names: [editor.name], why: "done" } }, local);
  await waitClosed(editor.name);
  await hub.reactions.settle();
  hub.tables.zone.set("tides", { state: "closed" });
  await assert.rejects(hub.do("agent.resume", { args: { name: editor.name } }, local), /not an open zone/);
});
