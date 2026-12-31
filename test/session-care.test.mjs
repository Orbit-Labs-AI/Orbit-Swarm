import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, root } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import fs from "node:fs";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { reserve, settle, charge, raise, measure, pressure, retry, pauses } from "../modules/session/care.mjs";
import { credentials } from "../harness/index.mjs";
import { unmet } from "../harness/kit.mjs";
import { play } from "../harness/play.mjs";
import { priceTurn } from "../modules/stats/money.mjs";

const grant = { cost: 10, hours: 1, turns: 100 };

test("S30 helper grants consume room once; settling an offline tree cannot mint new budget", t => {
  const hub = kernel(t);
  reserve(hub, "a", grant);
  reserve(hub, "b", { ...grant, hours: 0.5, turns: 50, cost: 6 }, "a");
  reserve(hub, "c", { hours: 0.2, turns: 10, cost: 2 }, "b");
  assert.deepEqual(measure(hub, "a").left, { cost: 4, turns: 50, hours: 0.5 });
  assert.throws(() => reserve(hub, "d", { cost: 5, hours: 0.1, turns: 1 }, "a"), /remaining/);
  assert.throws(() => reserve(hub, "b", grant, "a"), /different/);
  reserve(hub, "b", { cost: 6, hours: 0.5, turns: 50 }, "a");
  charge(hub, "c", { cost: 1, turns: 5, hours: 0.1 });
  assert.equal(measure(hub, "a").spent.cost, 1);
  assert.equal(measure(hub, "a").left.cost, 4);
  assert.throws(() => settle(hub, "b", true), /outstanding/);
  assert.throws(() => settle(hub, "c", false), /final/);
  settle(hub, "c", true);
  settle(hub, "c", true);
  settle(hub, "b", true);
  assert.equal(measure(hub, "a").left.cost, 9);
  assert.equal(charge(hub, "a", { cost: 7, hours: 0, turns: 1 }).action, "warn");
  assert.equal(charge(hub, "a", { cost: 2, hours: 0, turns: 1 }).action, "hold");
  assert.throws(() => raise(hub, "a", 1), /more/);
  assert.equal(raise(hub, "a", 2).left.cost, 10);
});

test("S30 a small raise cannot release an overspent ceiling or warn twice", t => {
  const hub = kernel(t);
  assert.throws(() => raise(hub, "missing", 2), /missing session budget/);
  reserve(hub, "one", grant);
  charge(hub, "one", { cost: 12, hours: 0, turns: 1 });
  const warned = () => hub.store.value("SELECT warned FROM session_budget WHERE name='one'");
  raise(hub, "one", 1.1);
  assert.equal(warned(), 2);
  raise(hub, "one", 1.3);
  assert.equal(warned(), 1);
  assert.equal(charge(hub, "one", { cost: 0.1, hours: 0, turns: 1 }).action, undefined);
  settle(hub, "one", true);
  assert.throws(() => raise(hub, "one", 2), /settled/);
});

test("S30 lifetime helper count survives settling and retries", t => {
  const hub = kernel(t);
  reserve(hub, "parent", grant);
  const total = hub.setting("helpersTotal");
  for (let n = 1; n <= total; n++) {
    reserve(hub, "helper" + n, grant, "parent");
    settle(hub, "helper" + n, true);
  }
  reserve(hub, "helper1", grant, "parent");
  assert.throws(() => reserve(hub, "extra", grant, "parent"), /lifetime/);
});

test("S30 unknown costs use the dearest family rates only as a limit, not a charge", () => {
  const answer = { input: 400, read: 10, write: 5, output: 80, cost: null };
  const rates = { input: "100", read: "50", write: "150", output: "500" };
  assert.equal(pressure(answer, [rates, { ...rates, output: "300" }]), Number(priceTurn(answer, rates)) / 1e9);
  assert.equal(pressure({ ...answer, cost: 0 }, []), 0);
  assert.equal(pressure({ ...answer, output: null }, [rates]), null);
  assert.equal(pressure(answer, []), null);
});

test("S37 S38 S39 warn before expiry, exclude personal settings and bound crash retries and sleep grace", () => {
  assert.ok(unmet(play, {}, "work", { isolated: true }).length);
  assert.equal(unmet(play, {}, "work", {}).length, 0);
  const now = 1200000;
  assert.deepEqual([0.5, 2, 80].map(h => credentials(now + h * 3600000, now)), ["wait", "warn", "ready"]);
  assert.deepEqual([0,1,2,3,4].map(retry), [0, 10000, 60000, 300000, null]);
  assert.equal(pauses({ last: 0, now, still: 10000, woke: now - 119999 }), false);
  assert.equal(pauses({ last: 0, now, still: 10000, woke: now - 120001 }), true);
});

test("S32 rescue follows quiescence and never includes an unscreened path, question detail or old approval", async t => {
  const { rescue } = await import("../modules/session/rescue.mjs");
  const hub = kernel(t), saved = [];
  hub.modules.repo = { ...hub.modules.repo, save: async (_, args) => {
    saved.push(args);
    return { ref: "refs/swarm/rescue/writer-7", commit: "commit" };
  } };
  const row = { session: "writer", n: 7, state: "running", cwd: root };
  const files = ["accepted", "../outside", "/wrong", "secret", "symlink"];
  fs.writeFileSync(path.join(root, "accepted"), "ok");
  fs.writeFileSync(path.join(root, "secret"), "not in scope");
  fs.symlinkSync(path.join(root, "secret"), path.join(root, "symlink"));
  const input = { paths: files, screen: file => file !== "secret" };
  await assert.rejects(rescue(hub, row, input), /quiescent/);
  assert.deepEqual(saved, []);
  const result = await rescue(hub, { ...row, state: "closed", ended: 12 }, input);
  assert.deepEqual(saved[0], { name: "writer", n: 7, cwd: root, paths: ["accepted"] });
  assert.equal(result.commit, "commit");
  assert.equal(result.unsaved.length, 4);
});

test("S35 only a final acknowledged byte stream is compressed; its bytes survive", async () => {
  const { pack } = await import("../modules/session/rescue.mjs");
  const folder = path.join(root, "bytes");
  fs.mkdirSync(folder);
  const file = path.join(folder, "out");
  fs.writeFileSync(file, "two 雪\n");
  const row = { state: "closed", ended: 1, read: fs.statSync(file).size, report: { final: true, n: 3 }, told: 2 };
  assert.equal(await pack(folder, row), false);
  assert.equal(fs.readFileSync(file, "utf8"), "two 雪\n");
  fs.writeFileSync(file + ".zst", "stale archive");
  assert.equal(await pack(folder, { ...row, told: 3 }), true);
  assert.equal(zstdDecompressSync(fs.readFileSync(file + ".zst")).toString(), "two 雪\n");
  assert.equal(fs.existsSync(file), false);
});

test("S30 a closed helper returns only the unused share; a refused raise or resume changes nothing", async t => {
  const hub = kernel(t);
  hub.live.play = true;
  const { open, close, go, hold } = hub.modules.session;
  const parent = open(hub, { name: "lead", role: "lead", harness: "play", ceiling: grant });
  const child = open(hub, { name: "worker", role: "build", harness: "play", parent: parent.name });
  hub.store.run("UPDATE shift SET state='closed', ended=?, released=?", hub.now(), hub.now());
  charge(hub, child.name, { cost: 1, hours: 0, turns: 2 });
  close(hub, child.name, "done");
  const budget = () => measure(hub, parent.name);
  assert.equal(budget().reserved.turns, 0);
  assert.equal(budget().left.turns, 98);
  charge(hub, parent.name, { cost: 11, hours: 0, turns: 2 });
  hold(hub, parent.name, "ceiling");
  assert.throws(() => go(hub, parent.name, "work", 1.1), /still spent/);
  assert.equal(budget().ceiling.cost, 10);
  close(hub, parent.name, "ceiling");
  const ended = hub.tables.session.get(parent.name).ended;
  assert.throws(() => hub.modules.session.verbs["agent.resume"].run(hub, { name: parent.name }), /more/);
  assert.equal(hub.tables.session.get(parent.name).ended, ended);
});

test("J5 set selects a complete offer without suspending helpers", t => {
  const h = kernel(t);
  h.live.play = true;
  const parent = h.modules.session.open(h, { name: "parent", role: "lead", harness: "play" });
  h.modules.session.open(h, { name: "helper", harness: "play", parent: parent.name });
  const set = model => h.modules.session.verbs["agent.set"].run(h, { name: parent.name, model }, local);
  assert.throws(() => set("made-up"), /offer|model/);
  set("play-review");
  const after = h.tables.session.get(parent.name);
  assert.deepEqual([after.model, after.family, after.account], ["play-review", "play-review", "play"]);
  assert.notEqual(h.tables.session.get("helper").state, "held");
});

test("J5 the successor keeps the helper post and the reservation, even at the live helper cap", t => {
  const hub = kernel(t), { open, succeed, confirm, hold } = hub.modules.session;
  hub.live.play = true;
  hub.setTo("helpers", 1);
  const boss = open(hub, { name: "boss", harness: "play" });
  const helper = open(hub, { name: "child", harness: "play", parent: boss.name });
  hub.store.run("UPDATE shift SET ended=?, state='closed', released=? WHERE session=?", hub.now(), hub.now(), helper.name);
  const before = measure(hub, boss.name);
  const next = succeed(hub, helper.name, { key: "once" });
  confirm(hub, next, "once");
  const current = hub.tables.session.get(next.name);
  assert.deepEqual([current.parent, current.depth], [boss.name, 1]);
  assert.deepEqual(measure(hub, boss.name), before);
  hold(hub, boss.name, "stay");
  assert.equal(hub.tables.session.get(next.name).state, "held");
});

test("J5 a matching renewed work lease advances a live shift, but another owner's event cannot", t => {
  const hub = kernel(t), shifts = [];
  hub.live.play = true;
  const s = hub.modules.session.open(hub, { name: "writer", harness: "play", slot: "work", epoch: [1,1] });
  const key = { session: s.name, n: s.shift };
  const host = hub.live.shifts;
  hub.store.run("UPDATE shift SET task='draft', lease='current', state='running' WHERE session=?", s.name);
  const task = { id: "draft", owner: s.name, given: { work: [1,2] }, state: "doing" };
  const lease = { id: "current", session: "other", task: "draft", state: "held", epoch: [1,2] };
  t.mock.method(hub.tables.task, "get", () => task);
  t.mock.method(hub.tables.lease, "get", () => lease);
  hub.modules.session.renew(hub, task.id);
  shifts.push(host.get(key).epoch);
  lease.session = s.name;
  hub.modules.session.renew(hub, task.id);
  shifts.push(host.get(key).epoch);
  assert.deepEqual(shifts, [[1,1],[1,2]]);
});

test("hours ceiling charges active working time only, not idle gaps, blocked waits, or clock jumps", async t => {
  const { report } = await import("../modules/session/runtime.mjs");
  const hub = kernel(t);
  hub.live.play = true;
  const s = hub.modules.session.open(hub, { name: "night-owl", harness: "play", ceiling: { cost: 20, turns: 300, hours: 8 } });
  const row = hub.live.shifts.get({ session: s.name, n: s.shift });
  const empty = { heard: [], faults: [], from: [], limits: [], used: [], turns: 0, odd: 0 };

  // Turn 1: 100 ms of active work
  const t0 = hub.now();
  report(hub, hub.tables.session.get(s.name), { ...empty, at: t0 + 100, turns: 1, states: [[t0, "working"], [t0 + 100, "idle"]], ended: { how: "done" } }, row);
  assert.ok(measure(hub, s.name).spent.hours < 0.01);
  assert.equal(hub.tables.session.get(s.name).state, "idle");

  // Simulate +26h demo clock advance while idle
  hub.clock.advance(26 * 3600_000, false);
  const t1 = hub.now();
  // Separate began -> blocked (5h wait) -> asked -> ended (200 ms active)
  report(hub, hub.tables.session.get(s.name), { ...empty, at: t1, states: [[t1, "working"]] }, row);
  hub.clock.advance(100, false);
  const t2 = hub.now();
  report(hub, hub.tables.session.get(s.name), { ...empty, at: t2, states: [[t2, "blocked"]], ask: { at: t2, what: "ok" } }, row);
  hub.clock.advance(5 * 3600_000, false);
  const t3 = hub.now();
  report(hub, hub.tables.session.get(s.name), { ...empty, at: t3, states: [[t3, "working"]], ask: null }, row);
  // Wall clock jump (--jump +12h) while working must not charge 12h
  hub.clock.advance(12 * 3600_000, true);
  const t4 = hub.now();
  report(hub, hub.tables.session.get(s.name), { ...empty, at: t4, turns: 1, states: [[t4, "idle"]], ended: { how: "done" } }, row);

  const after = measure(hub, s.name);
  assert.ok(after.spent.hours < 0.01, "expected ~0 active hours, got " + after.spent.hours);
  assert.equal(hub.tables.session.get(s.name).state, "idle");
});

test("reaching session ceiling holds task with one For you notice; go --more restores and close releases", async t => {
  const { report } = await import("../modules/session/runtime.mjs");
  const hub = kernel(t);
  hub.setTo("userLanguage", "zh");
  hub.live.play = true;
  await hub.do("zone.open", { words: ["core"] });
  const task = await hub.do("task.add", { words: ["long", "job"], options: { zone: "core" } });
  const s = hub.modules.session.open(hub, { name: "worker-ceil", zone: "core", task: task.id, harness: "play", ceiling: { cost: 20, turns: 300, hours: 8 } });
  const epoch = [1, 1];
  hub.modules.task.move(hub, task.id, "doing", "hub", { owner: s.name, epoch, given: { work: epoch } });
  const row = hub.live.shifts.get({ session: s.name, n: s.shift });
  const empty = { heard: [], faults: [], from: [], limits: [], used: [], turns: 0, odd: 0 };

  // Continuous 8.5 hours of active working time hits hours ceiling
  const t0 = hub.now();
  report(hub, hub.tables.session.get(s.name), { ...empty, at: t0, states: [[t0, "working"]] }, row);
  hub.clock.advance(8.5 * 3600_000, false);
  const t1 = hub.now();
  report(hub, hub.tables.session.get(s.name), { ...empty, at: t1, turns: 1, states: [[t1, "idle"]], ended: { how: "done" } }, row);

  const heldSession = hub.tables.session.get(s.name);
  assert.equal(heldSession.state, "held");
  assert.equal(heldSession.why, "ceiling");
  const heldTask = hub.tables.task.get(task.id);
  assert.equal(heldTask.state, "held");
  assert.equal(heldTask.lacks, "ceiling");
  assert.equal(heldTask.waits, "worker-ceil reached its session ceiling (8.5 / 8 h); run swarm agent go worker-ceil --more 2 to continue");
  assert.equal(heldTask.owner, s.name);
  assert.equal(heldTask.back, "doing");

  const notices = hub.tables.notice.all("WHERE cause=? AND state IN ('below','open','back')", "ceiling:" + s.name);
  assert.equal(notices.length, 1);
  assert.match(notices[0].why, /swarm agent go worker-ceil --more 2/);
  assert.match(notices[0].title, /T\d+/);
  const ceilingEvents = hub.store.all("SELECT data FROM event WHERE kind='session.ceiling' ORDER BY seq DESC LIMIT 1");
  const evData = JSON.parse(ceilingEvents[0].data);
  assert.equal(evData.held, true);
  assert.deepEqual(evData.hit, ["hours"]);

  // End the shift so go() can resume with --more 2
  hub.store.run("UPDATE shift SET state='closed', ended=?, released=? WHERE session=?", hub.now(), hub.now(), s.name);
  hub.modules.session.go(hub, s.name, "keep going", 2);

  const resumedTask = hub.tables.task.get(task.id);
  assert.equal(resumedTask.state, "doing");
  assert.equal(resumedTask.lacks, null);
  assert.equal(resumedTask.owner, s.name);
  assert.deepEqual(resumedTask.given.work, epoch);
  assert.equal(hub.tables.notice.all("WHERE cause=? AND state IN ('below','open','back')", "ceiling:" + s.name).length, 0);

  // Hit ceiling again via reported turn ms, then close instead of go -> releases task to ready and settles notice
  const row2 = hub.live.shifts.get({ session: s.name, n: hub.tables.session.get(s.name).shift });
  const t2 = hub.now();
  report(hub, hub.tables.session.get(s.name), {
    ...empty, at: t2, turns: 1, states: [[t2, "working"], [t2, "idle"]], ended: { how: "done" },
    used: [{ id: "u-ms", at: t2, model: "play", input: 10, read: 0, write: 0, output: 10, cost: 0, ms: 9 * 3600_000, source: "harness" }]
  }, row2);
  assert.equal(hub.tables.task.get(task.id).state, "held");
  assert.equal(hub.tables.notice.all("WHERE cause=? AND state IN ('below','open','back')", "ceiling:" + s.name).length, 1);

  hub.store.run("UPDATE shift SET state='closed', ended=?, released=? WHERE session=?", hub.now(), hub.now(), s.name);
  hub.modules.session.close(hub, s.name, "stop", "user");
  const freed = hub.tables.task.get(task.id);
  assert.equal(freed.state, "ready");
  assert.equal(freed.owner, null);
  assert.equal(freed.lacks, null);
  assert.equal(hub.tables.notice.all("WHERE cause=? AND state IN ('below','open','back')", "ceiling:" + s.name).length, 0);
});

test("H1 4th-crash failure rescues allowlisted dirty files, closes failed session, and opens successor without copying permits", async t => {
  const { execFileSync } = await import("node:child_process");
  const { recoverFailed } = await import("../modules/session/rescue.mjs");
  const { post } = await import("../modules/message.mjs");
  const hub = kernel(t);
  hub.live.play = true;
  hub.after = () => {};
  const repoDir = path.join(root, "h1-repo-" + Date.now());
  fs.mkdirSync(repoDir, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", repoDir, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@example.com" }
  });
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repoDir, "app.js"), "export const v = 1;\n");
  git("add", "app.js");
  git("commit", "-q", "-m", "init");

  const s = hub.modules.session.open(hub, { name: "crasher", role: "build", zone: "core", harness: "play", cwd: repoDir, text: "implement parser" });
  const task = hub.modules.task.add(hub, { zone: "core", title: "Build parser", state: "doing", owner: s.name }, "user");
  hub.tables.session.set(s.name, { task: task.id, state: "lost", why: "crashed", noted: { failures: 4 } });
  hub.store.run("UPDATE shift SET state='closed', ended=?, released=?, cwd=? WHERE session=?", hub.now(), hub.now(), repoDir, s.name);

  // Dirty allowlisted file + forbidden .env + secret-bearing file
  fs.writeFileSync(path.join(repoDir, "app.js"), "export const v = 2;\n");
  fs.writeFileSync(path.join(repoDir, ".env"), "API_KEY=secret\n");
  fs.writeFileSync(path.join(repoDir, "leak.txt"), "token = sk-proj-1234567890abcdefghijklmnopqrstuvwxyz123456\n");

  // Add a permit scoped to crasher, spoken history, open question, and unread mail
  hub.store.run("INSERT INTO permit(zone,session,tool,pattern,by,at) VALUES('core',?,'shell','npm test','user',?)", s.name, hub.now());
  hub.store.run("INSERT INTO spoken(session,shift,zone,at,kind,text) VALUES(?,1,'core',?,'step','edited app.js with sk-proj-1234567890abcdefghijklmnopqrstuvwxyz123456')", s.name, hub.now());
  const other = hub.modules.session.open(hub, { name: "colleague", role: "build", zone: "core", harness: "play" });
  post(hub, { from: { name: other.name, person: "user", trust: "swarm", zone: "core" }, to: [s.name], kind: "question", text: "Should parser handle EOF?" });

  const savedCalls = [];
  hub.modules.repo = {
    ...hub.modules.repo,
    save: async (_hub, args) => {
      savedCalls.push(args);
      return { ref: "refs/swarm/rescue/" + args.name + "-" + args.n, commit: "abc1234" };
    }
  };

  const out = await recoverFailed(hub, { session: s.name, n: s.shift, tries: 4, why: "crashed" });
  assert.equal(savedCalls.length, 1);
  assert.deepEqual(savedCalls[0].paths, ["app.js"]);
  assert.equal(out.rescued.ref, "refs/swarm/rescue/crasher-1");
  assert.ok(out.rescued.unsaved.includes(".env") && out.rescued.unsaved.includes("leak.txt"));
  assert.ok(out.successor, "a successor session must be opened");

  const failedRow = hub.tables.session.get(s.name);
  const succRow = hub.tables.session.get(out.successor);
  assert.equal(failedRow.state, "closed");
  assert.ok(failedRow.ended != null);
  assert.equal(succRow.before, s.name);
  assert.equal(hub.tables.task.get(task.id).state, "doing", "task must stay bound for successor handover, not dropped");
  assert.equal(hub.tables.task.get(task.id).owner, s.name);
  assert.equal(hub.store.value("SELECT count(*) FROM permit WHERE session=?", out.successor), 0, "permit rows must never transfer");
  assert.ok(succRow.told.includes("refs/swarm/rescue/crasher-1"));
  assert.ok(succRow.told.includes("Should parser handle EOF?"));
  assert.doesNotMatch(succRow.told, /sk-proj-1234567890/);
  assert.equal(hub.events.count("kind='session.failed' AND ref=?", "session/" + s.name), 1);

  // Non-git directory is left intact with unsaved paths reported
  const nonGitDir = path.join(root, "h1-nongit-" + Date.now());
  fs.mkdirSync(nonGitDir, { recursive: true });
  fs.writeFileSync(path.join(nonGitDir, "draft.txt"), "unsaved notes");
  const s2 = hub.modules.session.open(hub, { name: "crasher-nongit", role: "build", zone: "core", harness: "play", cwd: nonGitDir });
  hub.tables.session.set(s2.name, { state: "lost", why: "crashed", noted: { failures: 4 } });
  hub.store.run("UPDATE shift SET state='closed', ended=?, released=?, cwd=? WHERE session=?", hub.now(), hub.now(), nonGitDir, s2.name);
  const out2 = await recoverFailed(hub, { session: s2.name, n: s2.shift, tries: 4, why: "crashed" });
  assert.equal(out2.rescued.ref, undefined);
  assert.ok(out2.rescued.unsaved.includes("draft.txt"));
  assert.equal(fs.readFileSync(path.join(nonGitDir, "draft.txt"), "utf8"), "unsaved notes");
  assert.equal(hub.tables.session.get(s2.name).state, "closed");
});
