import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { kernel, person, root, speaker } from "./kernel.mjs";
import { registerTypes } from "../core/frame.mjs";
import { local, through } from "../core/rights.mjs";
import { stepper } from "../core/step.mjs";
import { compile } from "../core/rule.mjs";
import { board, expose, gather, get, why, trace } from "../modules/type.mjs";
import { build, registry } from "../modules/type/registry.mjs";
import { openZone, closeZone } from "../modules/zone.mjs";
import { addTask, move } from "../modules/task.mjs";
import { overdue } from "../modules/context/fresh.mjs";

function actions(hub, count, stop) {
  const read = (h, id) => h.store.get("SELECT * FROM stage WHERE id = ?", id);
  return stepper({
    item: read, waits: x => x.done < count, gather: (_, x) => ({ values: x.done, refs: ["stage/" + x.id] }),
    next: (x, value, now) => ({ do: "advance", at: now, value }),
    apply(h, x, step) {
      assert.equal(step.value, x.done);
      h.store.run("UPDATE stage SET done=done+1 WHERE id=?", x.id);
      if (stop === x.done * 2) throw Error("crash");
      h.store.run("INSERT INTO effect VALUES (?,?)", x.id, x.done);
      if (stop === x.done * 2+1) throw Error("crash");
    }
  });
}
test("One step: interrupted vote, loop and proposal commits resume once; effect 33 rolls back", t => {
  const h = kernel(t);
  h.store.exec("CREATE TABLE stage(id TEXT PRIMARY KEY, done INTEGER); CREATE TABLE effect(id TEXT, n INTEGER, UNIQUE(id,n))");
  for (const [id,count] of [["vote",1],["loop",3],["proposal",2],["limit",32]]) {
    h.store.run("INSERT INTO stage VALUES (?,0)", id);
    const run = (n, stop) => h.tx(() => actions(h, n, stop)(h, id));
    if (count === 32) assert.throws(() => run(33), e => e.code === "broken" && /32/.test(e.message));
    else for (let stop = 0; stop < count*2; stop++) assert.throws(() => run(count,stop), /crash/);
    assert.equal(h.store.value("SELECT done FROM stage WHERE id=?", id), 0);
    run(count); run(count);
    assert.equal(h.store.value("SELECT count(*) FROM effect WHERE id=?", id), count);
  }
});

test("S93 unreadable exact versions block even timeout effects; steps re-read the row", () => {
  const item = { type: { board: "review", scope: "red", id: "both", v: 3, aside: "old" }, due: 1 };
  let advances = 0, calls = 0;
  const h = { now: () => 10 };
  const look = stepper({ item: () => item, waits: x => !x.done,
    gather() { calls++; return { refs: ["review/1"], values: {}, blocked: item.blocked }; },
    next: (_, values, now) => ({ do: now >= item.due ? "end" : "wait", at: item.due }),
    apply: () => { item.done = ++advances; }
  });
  assert.deepEqual([...look(h,1).refs], ["type/review/red:both@3"]);
  assert.equal(calls, 0);
  item.type.aside = null; item.blocked = true;
  assert.equal(look(h,1).next, undefined);
  item.blocked = false; item.due = 12;
  assert.equal(look(h,1).next, 12);
  item.due = 1; look(h,1); look(h,1);
  assert.equal(advances, 1);
});

function setup() {
  const hub = {}, visible = new Set(["writer", "reader"]), reads = [];
  const view = name => ({ name, visible, reads });
  board(hub, "record", { public: { T: {
    kind: { parts: { state: "text" } },
    read(w,id) {
      reads.push(id);
      return { ref: "record/" + id, values: visible.has(w.name) && id === 9 ? { state: "ready" } : undefined };
    }
  } } });
  return { hub, visible, reads, view };
}
test("Only its names wake it: named dependencies, ref fields and permission changes", () => {
  const { hub, visible, reads, view } = setup(), rule = compile("T9.state == 'ready' and subject.state == 'ready'");
  const options = { rules: [rule], values: { subject: "T9" }, links: ["subject"], ref: "review/1",
    author: view("writer"), audience: [view("reader")], refs: ["zone/red"] };
  const f = gather(hub, options);
  assert.equal(rule.run(f.values), true);
  assert.deepEqual(new Set(f.refs), new Set(["review/1","record/9","person/writer","person/reader","zone/red"]));
  assert.deepEqual(reads,[9,9]);
  visible.delete("reader");
  const missing = gather(hub, options);
  assert.equal(missing.blocked, true);
  assert.ok(new Set(missing.refs).has("record/9"));
  assert.equal(rule.run(missing.values), undefined);
  assert.throws(() => gather(hub,{ ...options, write: true }), /not every reader can see/);
  visible.delete("writer");
  for (const rules of [[rule], [compile("T3.state == 'ready'")]]) assert.throws(() => gather(hub,{...options, rules, write: true}), /^Error: unavailable$/);
});

test("S92 preserve @version from pinned ref A12@3", () => {
  const hub = {}, seenIds = [];
  board(hub, "file", {
    public: {
      A: {
        kind: { parts: { approved: "flag" } },
        read(w, id, ver) {
          seenIds.push([id, ver]);
          return { ref: "file/" + id, values: { approved: true } };
        },
      },
    },
  });
  const rule = compile("subject.approved == true");
  const view = name => ({ name });
  gather(hub, { rules: [rule], values: { subject: "A12@3" }, links: ["subject"], author: view("a"), audience: [view("b")] });
  assert.deepEqual(seenIds,[[12,3],[12,3]]);
});

test("Only its names wake it: detect a missing touch with a seeded writer across all external facts", async t => {
  const hub = kernel(t);
  await registerTypes(hub);
  const external = registry(hub).external;
  assert.deepEqual([...external.keys()].sort(), ["A", "C", "M", "R", "T", "zone"]);

  const zones = ["core", "core.ui", "other"];
  hub.tx(() => { for (const z of zones) openZone(hub, z, {}, "user"); });
  const ada = speaker(hub, person(hub, "ada", { zone: "core" }));
  const ben = speaker(hub, person(hub, "ben", { zone: "core" }));
  const msgIds = [], taskNums = [], taskIds = [], fileIds = [], runIds = [], checkIds = [];
  hub.tx(() => {
    for (let i = 0; i < 3; i++) {
      const m = hub.modules.message.send(hub, { from: ada, to: ["@ben"], zone: "core", type: "question", text: "Q" + i });
      msgIds.push(m.id);
      const task = addTask(hub, { title: "Task " + i, zone: zones[i], state: "waiting" }, "user");
      taskNums.push(task.number);
      taskIds.push(task.id);
      runIds.push(hub.tables.run.add({ at: hub.now() + i, command: "true", zone: zones[i], person: "user", state: "waiting", machine: "here", epoch: [1, 1] }));
      checkIds.push(hub.verbs.get("check.add").run(hub, { zone: zones[i], condition: "c" + i + ": `true` (read exit)" }, local).id);
    }
  });
  for (let i = 0; i < 3; i++) {
    const saved = await hub.modules.context.write(hub, { path: zones[i] + ":/note" + i + ".md", text: "initial " + i }, local);
    fileIds.push(saved.id);
  }

  const items = [
    ...msgIds.map(id => ["M", id]),
    ...taskNums.map(id => ["T", id]),
    ...fileIds.map(id => ["A", id]),
    ...runIds.map(id => ["R", id]),
    ...checkIds.map(id => ["C", id]),
    ...zones.map(id => ["zone", id])
  ];
  const snapshot = () => items.map(([key, id]) => ({ key, ...external.get(key).read(hub, id) }));
  const touched = new Set();
  const off = hub.listen(news => { for (const ref of news.refs) touched.add(ref); });
  t.after(off);

  const changedKeys = new Set();
  async function unmarked(write) {
    const before = snapshot();
    touched.clear();
    await write();
    await hub.flushed();
    const after = snapshot();
    const missed = [];
    for (let i = 0; i < after.length; i++) {
      if (isDeepStrictEqual(before[i].values, after[i].values)) continue;
      changedKeys.add(after[i].key);
      const ref = after[i].ref ?? before[i].ref;
      if (!touched.has(ref)) missed.push(ref);
    }
    return missed;
  }

  const taskStates = ["waiting", "ready", "doing", "verify", "held", "done"];
  const runStates = ["waiting", "preparing", "running", "passed", "failed", "stopped"];
  const checkStates = ["new", "on", "aside"];
  const proofIds = [];
  let seed = 191, stepN = 0;
  const next = mod => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return seed % mod; };

  const ensureOpen = z => {
    const parent = z.includes(".") ? z.slice(0, z.lastIndexOf(".")) : null;
    if (parent && hub.tables.zone.get(parent)?.state !== "open") ensureOpen(parent);
    if (hub.tables.zone.get(z)?.state !== "open") openZone(hub, z, {}, "user");
  };
  for (let round = 1; round <= 36; round++) {
    const kind = round <= 12 ? (round - 1) % 6 : next(6);
    const idx = next(3);
    const missed = await unmarked(async () => {
      if (kind === 0) {
        const id = msgIds[idx], row = hub.tables.message.get(id);
        if (row.state === "open") hub.tx(() => hub.modules.message.send(hub, { from: ben, re: id, type: "answer", text: "ans " + round }));
        else hub.tx(() => hub.tables.message.set(id, { round: (row.round ?? 0) + 1 }));
      } else if (kind === 1) {
        const tid = taskIds[idx], z = zones[idx];
        hub.tx(() => {
          ensureOpen(z);
          move(hub, tid, taskStates[next(taskStates.length)], "user");
        });
      } else if (kind === 2) {
        const fid = fileIds[idx], z = zones[idx], a = hub.tables.artifact.get(fid);
        hub.tx(() => ensureOpen(z));
        const op = next(4);
        if (a.gone) await hub.modules.context.write(hub, { path: "A" + fid, back: a.version, why: "restore " + round }, local);
        else if (op === 0) await hub.modules.context.write(hub, { path: "A" + fid, base: a.version, text: "rev " + (++stepN) }, local);
        else if (op === 1) hub.tx(() => overdue(hub, hub.tables.artifact.get(fid)));
        else if (op === 2) hub.tx(() => hub.verbs.get("file.drop").run(hub, { what: "A" + fid, why: "drop " + round, anyway: true }, local));
        else await hub.modules.context.write(hub, { path: "A" + fid, base: a.version, text: "prop " + (++stepN), propose: true }, local);
      } else if (kind === 3) {
        const rid = runIds[idx], st = runStates[next(runStates.length)];
        hub.tx(() => hub.tables.run.set(rid, { state: st, code: st === "passed" ? 0 : st === "failed" ? 1 : null }));
      } else if (kind === 4) {
        const cid = checkIds[idx], c = hub.tables.checks.get(cid);
        if (next(2) === 0) {
          const s = hub.modules.check.sheet(hub, ["c" + idx + ": passes (person)"], { zone: c.zone, caller: local });
          const pid = hub.modules.check.startProof(hub, {
            zone: c.zone, person: "user", by: "user", about: "check/" + cid, kind: "look",
            subject: { kind: "tree", repo: "r1", commit: "c" + round }, sheet: s, trigger: "t" + round
          });
          proofIds[idx] = pid;
          hub.tx(() => {
            hub.modules.check.record(hub, hub.tables.proof.get(pid), s.conditions[0], {
              how: "person", by: "user", result: round % 2 === 0 ? "pass" : "fail", text: "checked", at: hub.now()
            });
            hub.modules.check.decide(hub, pid);
          });
        } else {
          hub.tx(() => hub.tables.checks.set(cid, { state: checkStates[next(checkStates.length)] }));
        }
      } else {
        const z = zones[idx];
        hub.tx(() => {
          if (hub.tables.zone.get(z).state === "open") closeZone(hub, z, "rest " + round, "user");
          else ensureOpen(z);
        });
      }
    });
    assert.deepEqual(missed, [], `round=${round} kind=${kind} idx=${idx} touched=${JSON.stringify([...touched])}`);
  }
  assert.deepEqual([...changedKeys].sort(), ["A", "C", "M", "R", "T", "zone"]);

  // Planted miss: writing past the table/module is caught for every external key.
  assert.deepEqual(await unmarked(() => hub.tx(() => hub.store.run("UPDATE message SET round=999 WHERE id=?", msgIds[0]))), ["message/" + msgIds[0]]);
  assert.deepEqual(await unmarked(() => hub.tx(() => hub.store.run("UPDATE task SET round=999 WHERE id=?", taskIds[0]))), ["task/" + taskIds[0]]);
  assert.deepEqual(await unmarked(() => hub.tx(() => hub.store.run("UPDATE artifact SET version=999 WHERE id=?", fileIds[0]))), ["artifact/" + fileIds[0]]);
  assert.deepEqual(await unmarked(() => hub.tx(() => hub.store.run("UPDATE run SET code=77 WHERE id=?", runIds[0]))), ["run/" + runIds[0]]);
  assert.deepEqual(await unmarked(() => hub.tx(() => hub.store.run("UPDATE checks SET state='off' WHERE id=?", checkIds[0]))), ["check/" + checkIds[0]]);
  const p0 = hub.tables.proof.first("WHERE about=? AND ended IS NOT NULL AND state!='void' ORDER BY id DESC", "check/" + checkIds[0]);
  if (p0) {
    const flip = p0.met ? 0 : 1;
    assert.deepEqual(await unmarked(() => hub.tx(() => hub.store.run("UPDATE proof SET met=?, score=? WHERE id=?", flip, flip, p0.id))), ["check/" + checkIds[0]]);
  }
  const zState = hub.tables.zone.get("other").state === "open" ? "closed" : "open";
  assert.deepEqual(await unmarked(() => hub.tx(() => hub.store.run("UPDATE zone SET state=? WHERE id='other'", zState))), ["zone/other"]);
  const tOther = hub.tables.task.get(taskIds[2]);
  const nextTaskState = tOther.state === "doing" ? "done" : "doing";
  const zoneMiss = await unmarked(() => hub.tx(() => hub.store.run("UPDATE task SET state=? WHERE id=?", nextTaskState, taskIds[2])));
  assert.ok(zoneMiss.includes("zone/other"), "expected zone/other in " + JSON.stringify(zoneMiss));
});

test("Wake: A, R, C and zone facts compile, enforce windows and wake planned messages and waiting tasks", async t => {
  const hub = kernel(t, join(root, "step-wake-all.db"));
  await hub.start();
  assert.throws(() => expose(hub, "zone", { kind: { parts: {} }, read: () => ({}) }), /two boards declare zone/);

  hub.tx(() => {
    openZone(hub, "core", {}, "user");
    openZone(hub, "core.ui", {}, "user");
    openZone(hub, "secret", { isolated: true }, "user");
  });
  hub.tx(() => {
    hub.tables.person.add({ id: "alice", title: "Alice", at: hub.now(), salt: "synthetic-alice" });
    hub.tables.granted.add({ person: "alice", zone: "core", level: 3, by: "user", at: hub.now() });
  });
  const alice = { name: "alice", person: "alice", trust: "member" };
  const owner = local;
  const ada = speaker(hub, person(hub, "ada", { zone: "core" }));

  // Type compilation validates A, R, C and zone shapes and refuses unknown properties.
  const baseMsg = get(hub, "message", "note");
  const built = build(hub, {
    board: "message", id: "watch-all", base: "note", title: "Watch all", about: "Watches A, R, C and zone",
    differs: "Uses all external fact kinds",
    rules: { when: "A1.version >= 2 and R1.code == 0 and C1.met == true and zone['core.ui'].open == 0" }
  }, baseMsg, { by: "user" });
  assert.ok(built.rule("when"));
  assert.throws(() => build(hub, {
    board: "message", id: "bad-zone", base: "note", title: "Bad", about: "Bad", differs: "Bad",
    rules: { when: "zone['core.ui'].bogus == 0" }
  }, baseMsg, { by: "user" }), /bogus/);

  const file = await hub.modules.context.write(hub, { path: "core:/spec.md", text: "v1" }, owner);
  const secretFile = await hub.modules.context.write(hub, { path: "secret:/vault.md", text: "top secret" }, owner);
  let runId, checkId, uiTask;
  hub.tx(() => {
    runId = hub.tables.run.add({ at: hub.now(), command: "test", zone: "core", person: "user", state: "running", machine: "here", epoch: [1, 1] });
    checkId = hub.verbs.get("check.add").run(hub, { zone: "core", condition: "smoke: `true` (read exit)" }, owner).id;
    uiTask = addTask(hub, { title: "UI work", zone: "core.ui", state: "doing" }, "user");
  });

  // Restricted member window cannot see isolated secret facts.
  const aliceWin = through(hub, alice);
  assert.equal(registry(hub).external.get("A").read(aliceWin, secretFile.id).values, undefined);
  assert.equal(registry(hub).external.get("zone").read(aliceWin, "secret").values, undefined);
  assert.deepEqual(registry(hub).external.get("zone").read(aliceWin, "core.ui").values, { open: 1, doing: 1, state: "open" });
  assert.throws(() => hub.tx(() => hub.modules.message.send(hub, {
    from: owner, to: ["@alice"], zone: "core", text: "Leak?", when: "zone['secret'].open == 0"
  })), /not every reader can see/);
  assert.throws(() => hub.tx(() => hub.modules.message.send(hub, {
    from: alice, to: ["@alice"], zone: "core", text: "Probe?", when: "A" + secretFile.id + ".version >= 1"
  })), /unavailable/);

  // Planned messages wait on A, R, C, and zone['core.ui'], and wake when each changes.
  let mA, mR, mC, mZ, waitingTask;
  hub.tx(() => {
    mA = hub.modules.message.send(hub, { from: ada, to: ["@alice"], zone: "core", text: "file ready", when: "A" + file.id + ".version >= 2" });
    mR = hub.modules.message.send(hub, { from: ada, to: ["@alice"], zone: "core", text: "run ready", when: "R" + runId + ".code == 0" });
    mC = hub.modules.message.send(hub, { from: ada, to: ["@alice"], zone: "core", text: "check ready", when: "C" + checkId + ".met == true" });
    mZ = hub.modules.message.send(hub, { from: ada, to: ["@alice"], zone: "core", text: "ui clear", when: "zone['core.ui'].open == 0" });
    waitingTask = addTask(hub, { title: "After UI", zone: "core", spec: { limits: { when: "zone['core.ui'].open == 0" } } }, "user");
  });
  for (const m of [mA, mR, mC, mZ]) assert.equal(hub.tables.message.get(m.id).state, "planned");
  assert.equal(hub.tables.task.get(waitingTask.id).state, "waiting");
  assert.equal(why(hub, "message/" + mC.id, aliceWin).state, "planned");

  await hub.modules.context.write(hub, { path: "A" + file.id, base: file.version, text: "v2" }, owner);
  assert.equal(hub.tables.message.get(mA.id).state, "done");
  assert.equal(hub.tables.message.get(mR.id).state, "planned");

  hub.tx(() => hub.tables.run.set(runId, { state: "passed", code: 0 }));
  assert.equal(hub.tables.message.get(mR.id).state, "done");
  assert.equal(hub.tables.message.get(mC.id).state, "planned");

  const s = hub.modules.check.sheet(hub, ["smoke: passes (person)"], { zone: "core", caller: owner });
  const pid = hub.modules.check.startProof(hub, {
    zone: "core", person: "user", by: "user", about: "check/" + checkId, kind: "look",
    subject: { kind: "tree", repo: "r1", commit: "wake1" }, sheet: s, trigger: "wake-check"
  });
  hub.tx(() => {
    hub.modules.check.record(hub, hub.tables.proof.get(pid), s.conditions[0], { how: "person", by: "user", result: "pass", text: "ok", at: hub.now() });
    hub.modules.check.decide(hub, pid);
  });
  assert.equal(hub.tables.message.get(mC.id).state, "done");
  assert.equal(hub.tables.message.get(mZ.id).state, "planned");

  hub.tx(() => move(hub, uiTask.id, "done", "user"));
  assert.equal(hub.tables.message.get(mZ.id).state, "done");
  assert.equal(hub.tables.task.get(waitingTask.id).state, "ready");
});

test("S92 historical evidence is never reconstructed and is withheld after revocation", () => {
  const { hub, visible, view } = setup(), rule = compile("count(replies) >= need");
  const raw = trace("result.text",compile("reply"),{ reply:"body" },["record/9"],":vote@2");
  assert.ok(!JSON.stringify(raw).includes("body"));
  const positive = trace("closes",rule,{ replies:["body"],need:1 },["record/9"],":vote@2");
  assert.deepEqual(positive.waits,[{ key:"closes", from:":vote@2", says:"count(replies) >= need", is:true, values:{"count(replies)":1,need:1} }]);
  const history = trace("closes", rule, { replies: ["body"], need: 3 }, ["record/9"], ":vote@2");
  assert.ok(Buffer.byteLength(JSON.stringify(history)) <= 1024);
  assert.ok(!JSON.stringify(history).includes("body"));
  board(hub, "vote", { why: (w,id) => id === 1 && visible.has(w.name) ? {
    state: "ended", type: "vote@2", trace: history, values: { need: 100 }, can: () => visible.has("writer")
  } : undefined });
  const call = id => why(hub, "vote/" + id, view("reader"));
  const answer = call(1);
  assert.equal(answer.waits[0].values.need, 3);
  assert.equal(answer.waits[0].from, ":vote@2");
  visible.delete("writer");
  assert.throws(() => call(1), /^Error: unavailable$/);
  assert.throws(() => call(2), /^Error: unavailable$/);
});
