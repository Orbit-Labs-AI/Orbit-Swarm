import { kernel, person, stop, root, speaker } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { addTask, load, move, startable } from "../modules/task.mjs";

test("a book progresses by events and completes its request only after its last child", async t => {
  const hub = kernel(t), { task } = hub.tables;
  const { request } = hub.tx(() => load(hub, "# A\n## core: Work\n### first: A\nmakes: out\ndone: yes\n### second: B\nneeds: out\ndone: yes", local));
  assert.equal(task.get("second").state, "waiting");
  await assert.rejects(hub.do("task.set", { words: ["first"], options: { line: ["after: second"] } }), /first.*second.*first/);
  assert.equal(hub.read("task", { id: "first" }).edges.length, 0);
  await hub.do("task.accept", { words: ["first", "ok"] });
  assert.equal(task.get("second").state, "ready");
  assert.equal(task.get(request.id).state, "doing");
  await hub.do("task.hold", { words: ["first", "check again"] });
  assert.equal(task.get("second").state, "waiting");
  await assert.rejects(hub.do("task.accept", { words: ["first", "ok"] }), /paused/);
  await hub.do("task.free", { words: ["first"] });
  await hub.do("task.accept", { words: ["second", "ok"] });
  assert.equal(task.get(request.id).state, "done");
});

test("a failed task returns with its reason and no stale tester; the third return holds it", async t => {
  const hub = kernel(t), author = speaker(hub, person(hub, "writer")), tester = speaker(hub, person(hub, "tester", { role: "verify", model: "opus" }));
  const { id } = addTask(hub, { title: "Work", zone: "core", owner: author.name, state: "doing" }, "user");
  for (let n = 1; n <= 3; n++) {
    await hub.do("task.hand", { words: [id] }, author);
    await assert.rejects(hub.do("task.pass", { words: [id, "fine"] }, author), { status: 409, message: /own/ });
    await assert.rejects(hub.do("task.pass", { words: [id, "not assigned"] }, tester), { status: 403, message: /assigned/ });
    move(hub, id, "verify", "hub", { verifier: tester.name });
    await hub.do("task.fail", { words: [id, "missing " + n] }, tester);
    const task = hub.tables.task.get(id);
    assert.equal(task.state, n === 3 ? "held" : "doing");
    assert.equal(task.tries, n);
    assert.equal(task.spec.verdict.text, "missing " + n);
    assert.equal(task.verifier, null);
  }
  await assert.rejects(hub.do("task.hand", { words: [id] }, author), /held/);
  const [issue] = hub.read("troubles", { class: "test" }).rows;
  assert.equal(issue.task, id);
  assert.equal(issue.code, "tries.used");
  assert.equal(issue.state, "helped");
  assert.equal(hub.tables.trouble.get(issue.id).due, null);
  assert.deepEqual(startable(hub), []);
});

test("a personal choice stays readable and only settlement releases the waiting task", t => {
  const hub = kernel(t);
  hub.setTo("userLanguage", "en");
  const work = addTask(hub, { id: "T12", zone: "core", title: "Arrange the list" }, "user");
  const notice = hub.modules.human.raise(hub, {
    type: "question", zone: "core", for: [work.id], title: "Choose the display order", why: "The list needs a stable order.",
    options: ["name|By name|Names stay together", "time|By time|New work comes first"],
    recommend: "name", because: "Names are easier to scan."
  }, { name: "captain", role: "lead", person: "user" });
  assert.equal(hub.tables.task.get(work.id).state, "waiting");
  hub.modules.human.settleNotice(hub, notice.id, { answer: "name", rev: 1 },
    { name: "user", role: "user", person: "user", proof: "terminal", final: true });
  assert.equal(hub.read("notice", { id: notice.id }).state, "settled");
  assert.equal(hub.tables.task.get(work.id).state, "ready");
});

test("a restart catches a committed completion before its reaction", async t => {
  const file = root + "/tasks.db", hub = kernel(t, file);
  addTask(hub, { id: "one", zone: "core", title: "A" }, "user");
  addTask(hub, { id: "two", zone: "core", title: "B", needs: [{ needs: "one" }] }, "user");
  hub.tables.task.set("one", { state: "done" });
  addTask(hub, { id: "orphan", title: "unassigned", zone: "core", state: "doing" }, "user");
  await stop(hub);
  const next = kernel(t, file);
  await next.start();
  assert.equal(next.tables.task.get("two").state, "ready");
  assert.equal(next.tables.task.get("orphan").state, "ready");
});

test("C5 C11 module gates block parts, wake them and re-block without duplicate edges", t => {
  const hub = kernel(t), { task } = hub.tables;
  function add(id, parent, needs = []) {
    addTask(hub, { id, title: id, parent, zone: "core", needs: needs.map(needs => ({ needs })) }, "user");
  }
  add("input");
  add("group", null, ["input"]);
  add("middle", "group");
  add("leaf", "middle");
  assert.equal(task.get("leaf").state, "waiting");
  assert.deepEqual(startable(hub).map(t => t.id), ["input"]);
  assert.deepEqual(hub.read("chain", { id: "T4" }), {
    before: ["input"], after: ["middle", "group"], longest: ["input", "leaf", "middle", "group"], done: 0, left: 4
  });
  assert.equal(hub.read("chain", { id: "T99" }), undefined);
  const query = t.mock.method(hub.store, "all");
  move(hub, "input", "done", "user");
  const walk = query.mock.calls.find(c => c.arguments[0].includes("WITH RECURSIVE parts(id)"));
  const [sql, ...args] = walk.arguments;
  const plan = hub.store.all("EXPLAIN QUERY PLAN " + sql, ...args).map(r => r.detail);
  assert.ok(plan.some(detail => detail.includes("USING INDEX task_parent (parent=?)")), plan.join("; "));
  assert.deepEqual(startable(hub).map(t => t.id), ["leaf"]);
  assert.equal(task.get("leaf").state, "ready");
  move(hub, "input", "ready", "user");
  assert.equal(task.get("leaf").state, "waiting");
  assert.equal(hub.store.value("SELECT count(*) FROM edge"), 1);
});

test("J4 task.list keeps total matching count constant across --page pagination", t => {
  const hub = kernel(t);
  for (let i = 1; i <= 7; i++) addTask(hub, { title: "Task " + i, zone: "core" }, "user");
  const p1 = hub.read("tasks", { zone: "core", limit: 3 });
  assert.equal(p1.rows.length, 3);
  assert.equal(p1.count, 7);
  assert.ok(p1.page);
  const p2 = hub.read("tasks", { zone: "core", limit: 3, page: p1.page });
  assert.equal(p2.rows.length, 3);
  assert.equal(p2.count, 7);
  assert.ok(p2.page);
  const p3 = hub.read("tasks", { zone: "core", limit: 3, page: p2.page });
  assert.equal(p3.rows.length, 1);
  assert.equal(p3.count, 7);
  assert.equal(p3.page, undefined);
});

test("S2-10 task.graph reports open requests when no subtasks exist yet", t => {
  const hub = kernel(t);
  assert.equal(hub.read("graph", {}).say, "nothing is open");
  addTask(hub, { id: "req-1", kind: "request", zone: "core", title: "Build converter" }, "user");
  const g = hub.read("graph", {});
  assert.match(g.say, /1 open request, no subtasks yet:/);
  assert.match(g.say, /Build converter/);
});

test("S2-10 & S1-09(2) Round-1 return includes run ID, counts and output; task.completed uses translatable say; ZH task & budget localize units", async t => {
  const { close, move } = await import("../modules/task.mjs");
  const { describe } = await import("../modules/task/reads.mjs");
  const hub = kernel(t);
  hub.tables.zone.put({ id: "units", title: "Units", opened: hub.now() });
  hub.tables.session.put({ name: "author-1", role: "build", zone: "units", state: "idle", since: hub.now(), harness: "play", model: "play" });
  const req = addTask(hub, { id: "req-u", kind: "request", zone: "units", title: "Build converter" }, "user");
  const leaf = addTask(hub, { id: "leaf-u", parent: req.id, request: req.id, zone: "units", title: "Write src/convert.mjs" }, "user");
  move(hub, req.id, "doing", "user");
  move(hub, leaf.id, "doing", "user", { owner: "author-1" });
  const cur = hub.tables.task.get(leaf.id);
  move(hub, leaf.id, "verify", "author-1", { spec: { ...cur.spec, proof: 1, proofEpoch: cur.epoch } });
  close(hub, leaf.id, "again", { met: false, round: 1, epoch: cur.epoch, proof: 1 }, ["unit"], {
    output: "AssertionError: expected 212, got 32",
    failed: [{ name: "unit", run: 7, passed: 2, failed: 1, skipped: 0, detail: "AssertionError: expected 212, got 32" }]
  });
  const msg = hub.tables.message.all().find(m => m.task === leaf.id && m.text.includes("came back"));
  assert.ok(msg, "return message sent to author");
  assert.match(msg.text, /unit · R7 · 2 passed, 1 failed, 0 skipped/);
  assert.match(msg.text, /AssertionError: expected 212, got 32/);

  // ZH budget notice localizes tokens/h and punctuation while task is open
  await hub.do("set", { words: ["userLanguage", "zh"] });
  hub.emit("task.spent", { ref: "task/" + leaf.id, zone: "units", by: "hub", data: { stage: "near", share: 0.85, tokens: 850, hours: 1.5, limit: { tokens: 1000, hours: 2 }, estimate: 0.4 } });
  const notice = hub.tables.notice.all().find(n => n.source === "spend-near/" + leaf.id);
  assert.ok(notice);
  assert.match(notice.detail, /850 \/ 1000 Token，1\.50 \/ 2 小时。/);
  assert.doesNotMatch(notice.detail, /tokens| h\./);

  // Complete leaf so parent request auto-closes via task.completed
  move(hub, leaf.id, "done", "user");
  const doneEv = hub.store.all("SELECT text, data FROM event WHERE ref=? AND kind='task.done' ORDER BY seq DESC LIMIT 1", "task/" + req.id)[0];
  assert.equal(doneEv.text, "All parts of “Build converter” are done.");
  assert.equal(JSON.parse(doneEv.data).say, "All parts of “{title}” are done.");

  // ZH task.show localizes Why: -> 原因：
  const shown = hub.read("task", { id: leaf.id });
  const zhText = describe({ ...shown, why: "check failed" }, "zh");
  assert.match(zhText, /原因：check failed/);
  assert.doesNotMatch(zhText, /Why:/);
});

test("S5-07(5b) task.graph prints Can begin now: none and lists ready tasks waiting on overlap instead of a dangling header", async t => {
  const { move } = await import("../modules/task.mjs");
  const hub = kernel(t);
  hub.tables.zone.put({ id: "ledger", title: "Ledger", opened: hub.now(), state: "open" });
  const active = addTask(hub, { id: "active-1", zone: "ledger", title: "Edit ledger core", spec: { areas: ["src/ledger.mjs"] } }, "user");
  const blocked = addTask(hub, { id: "ready-2", zone: "ledger", title: "Add badge helper", spec: { areas: ["src/ledger.mjs"] } }, "user");
  move(hub, active.id, "doing", "user");
  assert.equal(hub.tables.task.get(blocked.id).state, "ready");
  const g = hub.read("graph", { zone: "ledger" });
  assert.deepEqual(g.ready, []);
  assert.match(g.say, /Can begin now: none/);
  assert.match(g.say, /Ready, waiting on active work, pack, or zone:/);
  assert.match(g.say, new RegExp(`T${blocked.number} \\[ready\\] ready-2`));
});

test("F2 lifting human task.hold wakes dispatch on ready work and renews place, branch, and lease epochs on doing work", async t => {
  const { mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { add, git } = await import("./repo-fixture.mjs");
  const hub = kernel(t);
  await hub.do("zone.open", { words: ["core", "Core"] });

  // 1. Ready task paused and released via task.hold/free must schedule dispatch on halt.off
  const ready = addTask(hub, { id: "ready-halt", zone: "core", title: "Ready paused work" }, "user");
  await hub.do("task.hold", { args: { id: ready.id, why: "wait" } }, local);
  assert.equal(hub.read("task", { id: ready.id }).paused, true);
  assert.equal(hub.tables.task.get(ready.id).state, "ready");
  hub.later("dispatch");
  assert.equal(hub.dueAt("dispatch"), undefined);
  await hub.do("task.free", { args: { id: ready.id } }, local);
  hub.reactions.settle();
  assert.equal(Boolean(hub.read("task", { id: ready.id }).paused), false);
  assert.ok(hub.dueAt("dispatch") != null, "halt.off must schedule dispatch for unpaused ready work");

  // 2. Doing task paused and released via task.hold/free must renew place, branch, and lease epochs
  const src = mkdtempSync(join(root, "resume-epoch-"));
  git(src, "init", "-qb", "main");
  add(src, "map.mjs", "export const v = 1;\n");
  await hub.do("repo.set", { words: ["core"], options: { path: src } });
  hub.modules.repo.start(hub);
  const writer = person(hub, "writer", { zone: "core", state: "working" });
  const doing = addTask(hub, { id: "doing-halt", zone: "core", title: "Active work", branch: "topic-halt" }, "user");
  move(hub, doing.id, "doing", "user", { owner: writer.name, branch: "topic-halt" });
  const before = hub.tables.task.get(doing.id);
  const view = await hub.modules.repo.place(hub, { task: doing.id, zone: "core", session: writer.name, role: "work", branch: "topic-halt" });
  const here = hub.modules.resource.here(hub), now = hub.now();
  hub.tables.lease.add({
    id: "lease-resume-1", node: here, what: "work", request: { what: "work" }, digest: "lease-resume-1",
    takes: {}, allot: {}, used: {}, person: "user", zone: "core", private: 0,
    task: doing.id, session: writer.name, epoch: before.given.work, state: "held", ahead: now, asked: now, began: now, boot: hub.live.resourceBoot
  });
  await hub.do("task.hold", { args: { id: doing.id, why: "pause" } }, local);
  assert.equal(hub.tables.task.get(doing.id).state, "doing");
  assert.equal(hub.read("task", { id: doing.id }).paused, true);
  await hub.do("task.free", { args: { id: doing.id } }, local);
  hub.reactions.settle();
  const after = hub.tables.task.get(doing.id);
  assert.notDeepEqual(after.given.work, before.given.work);
  const placeRow = hub.tables.place.first("WHERE task=? AND session=? AND role='work' AND state='active'", doing.id, writer.name);
  const branchRow = hub.tables.branch.get("core/default:topic-halt");
  const leaseRow = hub.tables.lease.get("lease-resume-1");
  assert.deepEqual(placeRow.epoch, after.given.work, "active place epoch must match resumed task epoch");
  assert.deepEqual(branchRow.epoch, after.given.work, "branch epoch must match resumed task epoch");
  assert.deepEqual(leaseRow.epoch, after.given.work, "active lease epoch must match resumed task epoch");
  assert.ok(view.cwd);
});
