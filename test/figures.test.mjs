import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { format } from "../core/answer.mjs";
import { help } from "../surface/help.mjs";
import { table } from "../core/table.mjs";
import { kernel, person, root, testOffers } from "./kernel.mjs";
import { local, through } from "../core/rights.mjs";
import { attach } from "../core/guard.mjs";
import { builtIn } from "../core/guard-rules.mjs";
import { book } from "../modules/usage.mjs";
import { BUILTIN_BOOKS, foldHour } from "../modules/stats/book.mjs";
import { installBookTriggers } from "../modules/stats/maintenance.mjs";
import { readFigures, statsProgress, statsSkill, statsSpent } from "../modules/stats/figures.mjs";
import { HOUR, DAY } from "../modules/stats/time.mjs";

function makeSwarm(t, now = Date.UTC(2026, 11, 20, 12, 0)) {
  const hub = kernel(t), { store } = hub;
  hub.now = () => now;
  t.after(attach(hub, { active: () => builtIn, signals() {}, plan() {} }));
  return { hub, store, now };
}

test("B1 in every window what was finished stays below what there was to do, and what is open is what a plain count finds", t => {
  const { hub, store, now } = makeSwarm(t), minute = 60_000, t0 = now - 10 * HOUR, lives = [];
  let seed = 11, seq = 0;
  const chance = n => (seed = seed * 16807 % 2147483647) % n;
  store.run("INSERT INTO zone(id,title,isolated,parent,opened) VALUES ('core','Core',0,NULL,0)");
  for (let n = 1; n <= 80; n++) {
    const steps = [[t0 + chance(500) * minute, "open"]];
    for (let k = chance(6); k--; ) {
      const [at, state] = steps.at(-1), next = state === "open" ? (chance(4) ? "done" : "dropped") : "open";
      steps.push([at + (1 + chance(90)) * minute, next]);
    }
    const life = steps.filter(([at]) => at < now), [last, state] = life.at(-1);
    lives.push(life);
    store.run("INSERT INTO task (number,id,zone,kind,title,state,size,created,finished,changed) VALUES (?,?,'core','build','One',?,'M',?,?,?)", n, "b" + n, state === "open" ? "ready" : state, life[0][0], state === "open" ? null : last, last);
    life.slice(1).forEach(([at, to], i) => store.run("INSERT INTO event (seq,at,kind,ref,zone,data) VALUES (?,?,?,?,'core',?)", ++seq, at,
      to === "open" ? (life[i][1] === "done" ? "task.reopen" : "task.ready") : "task." + to, "task/b" + n, JSON.stringify({ from: life[i][1] === "open" ? "doing" : life[i][1] })));
  }
  const stateAt = (life, end) => life.findLast(([at]) => at < end)?.[1];
  for (const [from, until, step] of [[t0, now, "hour"], [t0 + 3 * HOUR, now, "quarter"], [t0 + 4 * HOUR + 7 * minute, t0 + 8 * HOUR, "quarter"], [now - HOUR, now, "quarter"]]) {
    const { slots, figures: [figure] } = readFigures(hub, { names: ["accepted"], zone: "core", since: from, until, step }), of = key => figure.lines.find(one => one.key === key).points;
    assert.deepEqual(of("open"), slots.slice(1).map(end => lives.filter(life => stateAt(life, end) === "open").length));
    assert.deepEqual(of("done"), slots.slice(1).map(end => lives.filter(life => stateAt(life, end) === "done" && life.findLast(([at]) => at < end)[0] >= slots[0]).length));
    assert.deepEqual([figure.value, figure.all], [of("done").at(-1), of("done").at(-1) + of("open").at(-1)], "the heading says what its curve comes to, for an hour as for the whole");
  }
});

test("K1, K2, C5, D4, M5/P16/P59: weighted progress, reopen history, zone hierarchy rights, no min/max, exact nanodollar cost", t => {
  const { hub, store, now } = makeSwarm(t);
  const t0 = now - 6 * HOUR;
  store.run("INSERT INTO zone(id,title,isolated,parent,opened) VALUES ('core','Core',0,NULL,0), ('core.ui','UI',0,'core',0), ('core.ui.forms','Forms',0,'core.ui',0), ('secret','Secret',1,NULL,0)");
  // Module with S (1), M (2), L (5) leaf tasks = total weight 8; 3 done then 8 done then L reopened -> drops back to 3!
  store.run("INSERT INTO task (number,id,zone,kind,title,state,parent,size,created,finished,changed) VALUES (1,'m1','core','module','Mod 1','doing',NULL,'M',?,NULL,?)", t0, t0);
  store.run("INSERT INTO task (number,id,zone,kind,title,state,parent,size,created,finished,changed) VALUES (2,'tS','core','build','Small','done','m1','S',?,?,?)", t0, t0 + HOUR, t0 + HOUR);
  store.run("INSERT INTO task (number,id,zone,kind,title,state,parent,size,created,finished,changed) VALUES (3,'tM','core.ui','build','Med','done','m1','M',?,?,?)", t0, t0 + HOUR, t0 + HOUR);
  store.run("INSERT INTO task (number,id,zone,kind,title,state,parent,size,created,finished,changed) VALUES (4,'tL','core.ui.forms','build','Large','ready','m1','L',?,NULL,?)", t0, t0 + 4 * HOUR);
  store.run("INSERT INTO event (seq,at,kind,ref,zone) VALUES (1,?,'task.done','task/tS','core'),(2,?,'task.done','task/tM','core.ui'),(3,?,'task.done','task/tL','core.ui.forms'),(4,?,'task.reopen','task/tL','core.ui.forms')",
    t0 + HOUR, t0 + HOUR, t0 + 2 * HOUR, t0 + 4 * HOUR);

  const ans = readFigures(hub, { names: ["progress", "accepted"], zone: "core", since: t0, until: now, step: "hour" });
  const prog = ans.figures[0];
  assert.equal(prog.all, 8);
  assert.equal(prog.n, 3); // reopened L drops final done from 8 back to 3
  const donePts = prog.lines.find(l => l.key === "done").points;
  assert.ok(donePts.includes(8), "past peak of 8 stays visible before reopen");
  assert.equal(donePts.at(-1), 3);

  // D4: viewer without right to core.ui sees only core (weight 1) and NO hint of hidden work; ETag unaffected by secret zone!
  const restricted = { owner: false, person: "bob", zones: new Map([["core", 1], ["core.ui", 0], ["core.ui.forms", 0]]) };
  const r1 = readFigures(hub, { names: ["progress"], zone: "core", since: t0, until: now, step: "hour" }, restricted);
  assert.equal(r1.figures[0].all, 1);
  assert.doesNotMatch(JSON.stringify(r1), /core\.ui|secret|larger total/i);
  // Adding data to secret zone never alters restricted viewer's ETag!
  store.run("INSERT INTO task (id,zone,kind,title,state,size,created,changed,number) VALUES ('tSec','secret','build','Private','done','L',?,0,5)", t0);
  const r2 = readFigures(hub, { names: ["progress"], zone: "core", since: t0, until: now, step: "hour" }, restricted);
  assert.equal(r1.etag, r2.etag);

  // Costs require 'work' right; direct request without 'work' fails with code 'right'.
  assert.throws(
    () => readFigures(hub, { names: ["cost"], zone: "core", since: t0, until: now }, restricted),
    err => err.code === "right" && /costs need the right work on core/.test(err.message)
  );

  // K1: model without price -> cost null/unpriced=3, cost.task null (never 0); no min/max fields anywhere!
  book(hub, { name: "s1", zone: "core", task: "tS" }, [
    { id: "p1", at: t0 + 1000, zone: "core", model: "unpriced-m", input: 100, read: 50, write: 10, output: 40, cost: null, source: "none", n: 3, context: 800, window: 1000 }
  ]);
  const costAns = readFigures(hub, { names: ["cost", "cost.task", "tokens", "hit", "context"], zone: "core", since: t0, until: now });
  const cFig = costAns.figures.find(f => f.name === "cost");
  const ctFig = costAns.figures.find(f => f.name === "cost.task");
  assert.equal(cFig.value, null);
  assert.equal(cFig.gaps.unpriced, 3);
  assert.equal(ctFig.value, null);
  assert.equal(costAns.figures.find(f => f.name === "tokens").value, 200);
  assert.ok(Math.abs(costAns.figures.find(f => f.name === "hit").value - 50 / 160) < 1e-9);
  for (const fig of costAns.figures) {
    assert.equal("min" in fig, false);
    assert.equal("max" in fig, false);
  }

  // Empty module -> 0 of 0, null share, no lines.
  store.run("INSERT INTO task (id,zone,kind,title,state,size,created,changed,number) VALUES ('emptyMod','core','module','Empty','ready','M',?,0,6)", t0);
  const emptyProg = readFigures(hub, { names: ["progress"], module: "emptyMod", since: t0, until: now }).figures[0];
  assert.deepEqual([emptyProg.n, emptyProg.all, emptyProg.value, emptyProg.lines.length], [0, 0, null, 0]);

  // Cross-module statsProgress & statsSpent
  const map = statsProgress(hub, ["m1"]);
  assert.deepEqual([map.get("m1").done, map.get("m1").all], [3, 8]);
  assert.equal(statsSpent(hub, { task: "tS" }).tokens, 200);
});

test("K3, K6, B13, K7, K8, C13, Forecast, S59 & linked machine samples", async t => {
  const { hub, store, now } = makeSwarm(t);
  const t0 = now - 10 * HOUR;
  store.run("INSERT INTO zone(id,title,isolated,parent,opened) VALUES ('core','Core',0,NULL,0)");

  // C13: multi-tag task appears in both tag lines, adds=false, headline counts once; unknown tag errors.
  for (let i = 0; i < 6; i++) {
    const id = "t" + i;
    store.run("INSERT INTO task (number,id,zone,kind,title,state,size,owner,verifier,model,tries,created,finished,changed) VALUES (?,?,'core','build','T','done','M','alice','bob','opus',?,?,?,?)",
      i + 1, id, i === 0 ? 1 : 0, t0 + i * 1000, t0 + 20_000 + i * 1000, t0 + 20_000 + i * 1000);
    hub.emit("task.verify", { at: t0 + 10_000 + i * 1000, ref: "task/" + id, zone: "core", by: "bob" });
    store.run("INSERT INTO tagged(task,tag) VALUES (?,'bug')", id);
    if (i < 5) store.run("INSERT INTO tagged(task,tag) VALUES (?,'security')", id);
  }
  const tagAns = readFigures(hub, { names: ["first"], zone: "core", by: "tag", since: t0, until: now });
  assert.equal(tagAns.figures[0].adds, false);
  assert.equal(tagAns.figures[0].n, 6); // headline counts each task once!
  assert.equal(tagAns.figures[0].lines.find(l => l.key === "bug").n, 6);
  assert.equal(tagAns.figures[0].lines.find(l => l.key === "security").n, 5);
  const split = readFigures(hub, { names: ["progress", "accepted"], zone: "core", by: "tag", since: t0, until: now });
  assert.equal(split.split.by, "tag");
  assert.deepEqual(split.figures.map(f => f.value), [1, 6]);
  assert.deepEqual(split.figures[0].lines.map(l => [l.key, l.value]), [["bug", 1], ["security", 1]]);
  assert.deepEqual(split.figures[1].lines.map(l => [l.key, l.value]), [["bug", 6], ["security", 5]]);
  assert.throws(() => readFigures(hub, { names: ["progress"], tag: "securiy" }), /security/);
  assert.throws(() => readFigures(hub, { names: ["first"], tag: "nonexistent-tag", since: t0, until: now }), err => err.code === "unknown");

  // K6, B13: 6 decided holds (2 passed, 4 dropped) -> 1/3 false alarms with Wilson CI; two separate missed populations.
  store.run("INSERT INTO guard_count VALUES (?,'core','screened',200)", Math.floor(t0 / DAY));
  for (let i = 0; i < 6; i++) {
    hub.tables.screening.add({ at: t0 + 1000 + i, zone: "core", hub: "here", place: "mail", by: "alice",
      trust: "member", ruleset: 1, stage: "rules", action: "hold", hold: i + 1, good: Number(i >= 2),
      hits: [{ rule: "r1", class: "override" }] });
  }
  for (const stage of ["jev", "checker"]) {
    hub.tables.screening.add({ at: t0 + 1010, zone: "core", hub: "here", place: "mail", by: "alice",
      trust: "member", ruleset: 1, stage, action: "hold", hold: 1, hits: [] });
  }
  for (const [stage, good] of [["elsewhere",1], ["elsewhere",null], ["near",0]]) {
    hub.tables.screening.add({ at: t0 + 2000, zone: "core", hub: "here", place: "mail", by: "alice",
      trust: "member", ruleset: 1, stage, good, action: "pass" });
  }
  const gAns = readFigures(hub, { names: ["guard", "missed"], zone: "core", since: t0, until: now });
  assert.equal(gAns.figures[0].value, 30);
  assert.ok(Math.abs(gAns.figures[0].beside.value - 2 / 6) < 1e-9);
  assert.ok(gAns.figures[0].beside.low > 0 && gAns.figures[0].beside.high < 1);
  // Skipped review never counted as clean; two populations stay separate (headline value=null).
  const missedFig = gAns.figures[1];
  assert.equal(missedFig.value, null);
  assert.equal(missedFig.rows.find(r => r.population === "elsewhere").reviewed, 1);
  assert.equal(missedFig.rows.find(r => r.population === "near").missed, 1);

  // K8: faults click-through + unknown class error with near choices.
  store.run("INSERT INTO trouble (id,class,state,cause,first,last,zone,task) VALUES (1,'network','open','timeout',?,?,'core','t0')", t0 + 5000, t0 + 5000);
  const fAns = readFigures(hub, { names: ["faults"], zone: "core", since: t0, until: now });
  assert.equal(fAns.figures[0].value, 1);
  assert.match(fAns.figures[0].rows[0].more, /class=network/);
  assert.throws(() => readFigures(hub, { names: ["faults"], class: "netwrok", since: t0, until: now }), err => err.code === "unknown" && /network/.test(err.message));
  assert.throws(() => readFigures(hub, { names: ["flows"], since: t0, until: now }), err => err.code === "unknown" && /near:.*flow/.test(err.message));

  // Forecast honesty (§4.9): 8 of 10 held -> gives ETA; 6 of 10 -> no date, gives remaining.
  for (let i = 0; i < 10; i++) {
    hub.emit("stats.forecast", { at: t0 + i, ref: "mod/" + i, zone: "core", data: { low: 100, high: 200, actual: i < 8 ? 150 : 300 } });
  }
  hub.emit("stats.forecast", { at: t0 + 100, ref: "mod/live", zone: "core", data: { eta: now + HOUR, low: now + 1800_000, high: now + 7200_000, level: 0.8 } });
  const fc8 = readFigures(hub, { names: ["progress"], zone: "core", since: t0, until: now }).figures[0].beside;
  assert.equal(fc8.value, now + HOUR);
  assert.match(fc8.title, /8 of 10/);

  // S59: stats.mark + --mark before/after with 6 cases each side -> sure=false.
  const mark = await hub.do("stats.mark", { words: ["new", "rules"], options: { zone: "core", at: t0 + 5 * HOUR } });
  const mAns = readFigures(hub, { names: ["first"], zone: "core", mark: mark.id, since: t0, until: now });
  assert.ok(mAns.marks.some(m => m.id === mark.id));
  assert.equal(mAns.figures[0].change.sure, false);

  // stats.skill forgetting
  const skill = statsSkill(hub, { zone: "core" });
  assert.equal(skill[0].model, "opus");
  assert.equal(skill[0].judged, 6);

  store.run("INSERT INTO sample(machine,at,cpu,free,memory) VALUES ('studio',?,38,3,8)", t0 + 1);
  const loadFig = readFigures(hub, { names: ["load"], since: t0, until: now }).figures[0];
  assert.ok(Math.abs(loadFig.grid.find(g => g.key === "studio").value - 0.38) < 1e-6);
});

test("K1 usage, comparisons and series share one public statistics read", async t => {
  const h = kernel(t, root + "/statistics.db");
  assert.equal(h.verbs.has("usage"), false);
  const reads = [...h.reads.values()].map(r => r.command);
  for (const retired of ["usage.list", "stats.window", "stats.series"]) assert.ok(!reads.includes(retired));
  const row = person(h, "writer");
  book(h, row, [{ at: h.now(), model: "opus", input: 17, output: 4, cost: 0.5 }]);
  const show = names => h.do("stats.show", { words: [names], options: { by: "model" } }, { ...local, json: true });
  assert.equal((await show("usage")).total.input, 17);
  const window = await show("window");
  assert.equal(window.totals.tokens, 21);
  assert.deepEqual((await show("series")).all.tokens, window.series.all.tokens);
});

test("P7 parity: legacy usage/stats totals match unified figures read on the same database", t => {
  const now = Date.UTC(2026, 11, 20, 14, 0, 0);
  const { hub, store } = makeSwarm(t,now);
  store.run("INSERT INTO zone(id,title,isolated,parent,opened) VALUES ('core','Core',0,NULL,0)");
  store.run("INSERT INTO task (number,id, zone, kind, title, state, size, created, finished, changed) VALUES (1,'t1', 'core', 'build', 'a', 'done', 'M', ?, ?, ?), (2,'t2', 'core', 'fix', 'b', 'done', 'S', ?, ?, ?)", now - 7_200_000, now - 3_600_000, now - 3_600_000, now - 5_400_000, now - 1_800_000, now - 1_800_000);
  book(hub, { name: "s1", zone: "core", task: "t1", role: "build", harness: "claude", machine: "m1", person: "alice" }, [
    { at: now - 3_500_000, id: "u1", account: "a1", model: "opus", input: 1000, read: 500, write: 200, output: 300, cost: 0.42, source: "harness", ms: 900, context: 50000, window: 200000, n: 1 },
    { at: now - 1_700_000, id: "u2", account: "a1", model: "opus", input: 2000, read: 0, write: 0, output: 500, cost: 0.58, source: "harness", ms: 1100, context: 60000, window: 200000, n: 1 }
  ]);
  const legacy = store.get("SELECT COALESCE(SUM(input + read + write + output), 0) AS tokens, COALESCE(SUM(cost), 0) AS cost FROM usage");
  const unified = readFigures(hub, { names: ["tokens", "cost"], since: now - 86_400_000, until: now }, { owner: true });
  const byName = Object.fromEntries(unified.figures.map(f => [f.name, f]));
  assert.equal(byName.tokens.value, legacy.tokens);
  assert.ok(Math.abs(Number(byName.cost.value) - legacy.cost) < 1e-6);
});


test("K2 the live headlines count current work, not administrative tasks, prior acceptances or idle time", t => {
  const { hub, store, now } = makeSwarm(t), since = now - HOUR;
  store.run("INSERT INTO zone(id,title,opened) VALUES ('core','Core',0),('other','Other',0)");
  for (const [i, kind] of ["build", "module", "request", "decision", "build"].entries())
    store.run("INSERT INTO task(number,changed,id,zone,kind,state,created,finished) VALUES (?,0,?,?,?,'done',?,?)",
      i + 1, "t" + i, i === 4 ? "other" : "core", kind, since - HOUR, since + 4);
  hub.emit("task.done", { ref: "task/t0", zone: "core", at: since + 1 });
  for (const [name, state, zone] of [["busy", "working", "core"], ["free", "idle", "core"], ["away", "working", "other"]]) {
    hub.tables.session.add({ name, state, zone, since, role: "build" });
    hub.emit("session." + state, { ref: "session/" + name, at: since, zone });
  }
  const figures = () => readFigures(hub, { names: ["accepted", "agents"], since, zone: "core" }).figures.map(f => f.value);
  assert.deepEqual(figures(), [1, 1]);
  store.run("UPDATE task SET state='ready' WHERE id='t0'");
  hub.tables.session.set("busy", { state: "idle" });
  assert.deepEqual(figures(), [0, 0]);
});

test("K1 statistics help lists the available figures and dated prices keep the local day", async t => {
  const { hub } = makeSwarm(t);
  const commands = table(hub, { visible: () => true });
  assert.match(help(commands, ["stats","show"]), /progress.*tokens.*faults/);
  const value = await hub.do("price.set", { words: ["sample"], options: { since: "2026-11-15", input: 0.25, output: 1, read: 0, write: 0 } });
  assert.match(value.say, /2026-11-15/);
});

test("S55 a large discrepancy is repaired without publishing the entire hour in an event", async t => {
  const { hub, store, now } = makeSwarm(t), since = now - 2 * HOUR;
  for (let i = 0; i < 16; i++) book(hub, { name: "writer" + i, zone: "core" }, [
    { id: "answer", at: since + 500, model: "metered" + i, input: 3, output: 1, read: 0, write: 0, cost: 0.02 }
  ]);
  const check = () => hub.do("stats.check", { args: { since, until: now - HOUR } });
  assert.ok((await check()).repaired > 0);
  const data = store.value("SELECT data FROM event WHERE kind='stats.wrong' LIMIT 1");
  assert.ok(data.length < 512 && !data.includes("writer"));
  assert.equal((await check()).repaired, 0);
});

test("S59 equal windows retain counts on both sides, without claiming certainty from one answer", async t => {
  const { hub, now } = makeSwarm(t), at = now - HOUR;
  const mark = await hub.do("stats.mark", { words: ["change"], options: { at } });
  book(hub, { name: "worker" }, [32,16].map((input,i) => ({
    id: String(i), at: at + (i ? 1 : -1), input, read: 0, write: 0, output: 0, model: "metered", cost: .1
  })));
  const change = readFigures(hub, { names: ["tokens"], since: at - HOUR, until: now, mark: mark.id }).figures[0].change;
  assert.deepEqual([change.before, change.after, change.value, change.sure], [32, 16, -16, false]);
});

test("S59 a visible event that was not a mark cannot define a comparison", t => {
  const { hub } = makeSwarm(t);
  const event = hub.emit("session.working", { ref: "session/test" });
  assert.throws(() => readFigures(hub, { names: ["flow"], mark: event.seq }), /no mark/);
  hub.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  for (const kind of ["price.set", "program.updated", "ruleset.used", "setting.changed"]) {
    const m = hub.emit(kind, { ref: "swarm", at: hub.now() - 1, data: { name: "trust", model: "metered" } });
    const answer = readFigures(hub, { names: ["flow"], zone: "core", mark: m.seq });
    assert.equal(answer.marks[0].n, m.seq - event.seq);
  }
});

test("K2: a real reopen restores backlog, and moving or deleting a leaf corrects both zones", t => {
  const { hub, store, now } = makeSwarm(t);
  const start = now - 6 * HOUR, when = i => start + i * HOUR + 1;
  store.run("INSERT INTO zone(id,title,opened) VALUES ('core','Core',0),('other','Other',0)");
  store.run("INSERT INTO task(number,changed,id,zone,kind,state,created,size) VALUES (1,0,'x','core','build','ready',?,'L')", start);
  store.run(`INSERT INTO event(seq,at,kind,ref,zone,data) VALUES
    (1,?,'task.done','task/x','core',null),
    (2,?,'task.waiting','task/x','core','{"from":"done"}')`, when(1), when(3));
  const chart = zone => readFigures(hub, { names: ["progress", "accepted"], since: start, until: now, zone, step: "hour" }).figures;
  const [progress, accepted] = chart("core");
  assert.deepEqual(progress.lines[1].points, [0, 5, 5, 0, 0, 0]);
  assert.deepEqual([accepted.value, accepted.n, accepted.all], [0, 1, 1]);
  store.run("UPDATE task SET size='S', zone='other' WHERE id='x'");
  assert.equal(chart("core")[0].all, 0);
  assert.equal(chart("other")[0].all, 1);
  store.run("DELETE FROM event WHERE seq=2");
  assert.equal(chart("other")[0].n, 1);
  store.run("DELETE FROM task WHERE id='x'");
  assert.equal(chart("other")[0].all, 0);
});

test("P39 what a task costs with a model is unknown, not nothing, where not one of its turns was recorded", t => {
  const { hub, now } = makeSwarm(t), since = now - HOUR, turns = { dear: 2, free: 0, silent: undefined };
  hub.tables.zone.add({ id: "core", title: "Core", opened: since });
  for (const [i, [model, cost]] of Object.entries(turns).entries()) {
    const s = { name: "s-" + model, zone: "core", task: "t-" + model, role: "build", machine: "here", model, state: "working", since: since + 1 };
    hub.tables.session.add(s);
    hub.emit("session.working", { zone: "core", ref: "session/" + s.name, at: since + 1 });
    hub.tables.task.add({ id: s.task, zone: "core", model, owner: s.name, state: "done", kind: "build", number: i + 1, created: since + 1, finished: since + 1000, changed: since + 1000 });
    if (cost !== undefined) book(hub, s, [{ at: since + 2, input: 3, read: 0, write: 0, output: 1, cost }]);
  }
  const { figures: [{ rows }] } = readFigures(hub, { names: ["models"], since, until: now, step: "hour" });
  assert.deepEqual(Object.fromEntries(rows.map(r => [r.model, r.costPerTask === null ? null : Number(r.costPerTask)])), { dear: 2, free: 0, silent: null });
});

test("W13: the same zones, models, roles and machines label weighted and additive time series", t => {
  const { hub, store, now } = makeSwarm(t);
  const since = now - HOUR, until = now;
  for (let i = 1; i <= 2; i++) {
    const zone = "z" + i, model = "m" + i, role = "r" + i, machine = "h" + i;
    const name = "s" + i, task = "t" + i, at = since + i;
    hub.tables.zone.add({ id: zone, title: zone, opened: at });
    const s = { name, zone, task, role, machine, model, state: "working", since: at };
    hub.tables.session.add(s);
    hub.emit("session.working", { zone, ref: "session/" + name, at });
    hub.tables.task.add({ id: task, zone, model, owner: name, machine, state: "done", kind: "build",
      number: i, created: at, finished: at + 1000, changed: at + 1000 });
    hub.emit("task.verify", { ref: "task/" + task, zone, at: at + 500, by: "judge" });
    book(hub, s, [{ at, input: 3, read: i, write: 0, output: 1, cost: i, context: i * 40, window: 100 }]);
    hub.tables.message.add({ at, sender: name, zone, machine, kind: "note", to: ["lead"] });
    hub.tables.trouble.add({ zone, machine, session: name, first: at, last: at, state: "open", class: "network" });
  }
  const names = ["accepted","first","flow","agents","tokens","messages","hit","faults"];
  for (const by of ["zone","model","role","machine"]) {
    const { split, figures } = readFigures(hub, { names, by, since, until, step: "hour" });
    const keys = [1,2].map(i => ({ zone:"z", model:"m", role:"r", machine:"h" })[by] + i);
    for (const fig of figures) {
      assert.deepEqual(fig.lines.map(l => l.key).sort(), keys, fig.name + " by " + by);
      assert.equal(fig.lines[0].points.length, 1);
    }
    assert.deepEqual(split.keys.toSorted(), keys);
    assert.equal(figures[2].lines[0].value, 1000);
    assert.deepEqual(figures[4].lines.map(l => l.value).sort(), [5,6]);
    assert.deepEqual(figures[6].lines.map(l => l.value).sort(), [.25,.4]);
  }
  const ctx = readFigures(hub, { names: ["context"], since, until }).figures[0];
  assert.deepEqual(ctx.spread.edges, [0,.1,.2,.3,.4,.5,.6,.7,.8,.9,1]);
  assert.equal(ctx.spread.n.reduce((n,k) => n+k), 2);
});

test("W13: processor and memory share slots; allowances show the fullest window and exhaustion", t => {
  const { hub, store, now } = makeSwarm(t);
  const at = now - 1000;
  store.run("INSERT INTO sample(machine,at,cpu,free,memory) VALUES ('here',?,65,4,16)", at);
  for (const [period, used] of [["5h",.8], ["week",.2]]) {
    store.run("INSERT INTO allowance(account, window, used, resets, at, trail) VALUES ('studio',?,?,?,?,?)",
      period, used, now + HOUR, at, JSON.stringify([[at-1800000,.1],[at,used]]));
  }
  const { figures: [load, quota] } = readFigures(hub, { names: ["load","allowance"], since: now-HOUR, until: now, step:"hour" });
  assert.deepEqual(load.lines[0].points, [.65]);
  assert.deepEqual(load.grid[0].memoryPoints, [.75]);
  assert.equal(load.beside.value, .75);
  assert.equal(quota.rows.length, 2);
  assert.equal(quota.rows.find(r => r.window === "5h").empty, at + Math.round(1800000 * .2 / .7));
  assert.deepEqual(quota.grid[0].points, [.8]);
});

test("W13: fractional session times are rounded before integer millisecond accumulation", t => {
  const { hub, store, now } = makeSwarm(t);
  const since = now - HOUR;
  hub.tables.session.add({ name: "runner", state: "working", since: since + .75, role: "build" });
  hub.emit("session.working", { ref: "session/runner", at: since + .75 });
  const result = readFigures(hub, { names: ["agents"], since, until: now, step: "hour" });
  assert.equal(result.figures[0].value, 1);
  assert.equal(result.figures[0].lines.find(l => l.key === "working").value, (HOUR-1)/HOUR);
});

test("P7: chapter scope and live scope never share turn books or chart choices", t => {
  const { hub, store, now } = makeSwarm(t);
  const at = now-HOUR;
  store.run("INSERT INTO period(name,start,end) VALUES('past',?,?)", at, now);
  for (const [model, era, input] of [["past","past",12], ["live",null,15]]) {
    book(hub, { name: model, era, zone: "core" }, [{ at, input, read: 0, write: 0, output: 0, model, cost: 1 }]);
  }
  foldHour(store, BUILTIN_BOOKS.turns, at / HOUR);
  for (const [period, count] of [["past",12],[null,15]]) {
    const a = readFigures(hub, { names: ["tokens"], by:"model", period });
    assert.equal(a.figures[0].value, count);
    assert.deepEqual(a.split.keys, [period ?? "live"]);
  }
});

test("Budget: real progress, course and model reads seek to their bounds", t => {
  const { store } = makeSwarm(t);
  installBookTriggers(store, BUILTIN_BOOKS);
  const plans = [
    "SELECT sum(weight) FROM task_sum WHERE era='' AND at>=1 AND at<1000",
    "SELECT task FROM task_point WHERE era='' AND at>=1 AND at<1000",
    "SELECT task FROM usage WHERE model='m' AND hour>=1 AND hour<1000",
    "SELECT id FROM task WHERE parent='mod'",
    "SELECT name FROM session WHERE (ended IS NULL OR ended>100) AND +since<200 AND +era IS NULL",
    "SELECT id FROM message WHERE kind='question' AND coalesce(closed,answered)>=10 AND coalesce(closed,answered)<20"
  ];
  for (const sql of plans) {
    const detail = store.all("EXPLAIN QUERY PLAN " + sql).map(r=>r.detail).join(" ");
    if (sql.includes("FROM session")) assert.match(detail,/stats_session_end/,detail);
    assert.match(detail,/SEARCH /,detail);
    assert.doesNotMatch(detail,/SCAN /,detail);
  }
});

test("S55: the frame folds a completed hour after the grace period and corrects it once", t => {
  const hub = kernel(t), { store } = hub, start = Date.UTC(2026,11,10,8);
  let now = start;
  hub.now = () => now;
  hub.modules.stats.start(hub);
  const turn = (id,input) => book(hub,{ name:"writer",zone:"work" },
    [{ id,at:start+1000,input,model:"model",read:0,write:0,output:0,cost:0 }]);
  const sum = () => store.value(`SELECT sum(h.sum) FROM hour h JOIN line l ON h.line=l.id
    WHERE l.book='turns' AND l.name='tokens.input' AND h.hour=?`, start/HOUR);
  turn("a",7);
  assert.equal(store.value("SELECT next FROM fold WHERE book='turns'"),start+HOUR+120000);
  now = start+HOUR+120000;
  hub.reactions.settle();
  assert.equal(sum(),7);
  turn("b",11);
  now += 5000;
  hub.reactions.settle();
  assert.equal(sum(),18);
  assert.equal(store.value("SELECT count(*) FROM stale WHERE book='turns'"),0);
});

test("K2 a live plan records one dispatch forecast per day and counts a finished forecast only once", async t => {
  const { hub, store, now } = makeSwarm(t);
  await testOffers(hub);
  hub.tables.zone.add({ id: "core", title: "Core", opened: now });
  for (const [i, id] of ["map","leaf"].entries()) hub.tables.task.add({ id, number: i+1, zone: "core", state: "ready",
    created: now, changed: now, kind: i ? "build" : "module", parent: i ? "map" : null, person: "user", spec: {} });
  const stats = hub.modules.stats, timers = new Map();
  hub.at = (name, at, fn) => fn ? timers.set(name, { at, fn }) : timers.delete(name);
  hub.later = (name, ms, fn) => hub.at(name, hub.now() + ms, fn);
  const fire = async key => {
    const entry = timers.get(key);
    assert.ok(entry, key);
    timers.delete(key);
    await entry.fn();
  };
  stats.start(hub);
  await fire("stats forecast");
  stats.stop(hub);
  stats.start(hub);
  await fire("stats forecast");
  const count = () => store.value("SELECT count(*) FROM event WHERE kind='stats.forecast' AND ref='task/map'");
  assert.equal(count(), 1);
  const tomorrow = timers.get("stats forecast").at;
  assert.ok(tomorrow > now && tomorrow <= now + DAY);
  hub.now = () => tomorrow;
  await fire("stats forecast");
  assert.equal(count(), 2);
  const { eta, high } = JSON.parse(store.value("SELECT data FROM event WHERE kind='stats.forecast' ORDER BY seq DESC LIMIT 1"));
  assert.ok(eta > tomorrow && high >= eta);
  hub.tables.task.set("map", { state: "done", finished: eta });
  const answer = readFigures(hub, { names: ["progress"], module: "map", zone: "core" }).figures[0].beside;
  assert.equal(answer.n, 2);
  assert.ok(answer.held >= 1);
  stats.stop(hub);
  assert.ok(!timers.has("stats forecast"));
});

test("S58: automatic closing is off until enabled and follows the fifth in the configured zone", t => {
  const hub = kernel(t), tz = "Asia/Kathmandu";
  hub.now = () => Date.UTC(2027,0,4,12);
  assert.equal(hub.setting("autoClose"),false);
  hub.setTo("tz",tz);
  hub.setTo("autoClose",true);
  hub.modules.stats.start(hub);
  assert.equal(hub.dueAt("stats close"),Date.UTC(2027,0,4,18,15));
  hub.modules.stats.stop(hub);
  hub.now = () => Date.UTC(2027,0,5);
  hub.modules.stats.start(hub);
  assert.equal(hub.store.value("SELECT month FROM stats_close"),"2026-12");
  assert.equal(hub.dueAt("stats close"),Date.UTC(2027,1,4,18,15));
});

test("K8: repairs use the selected cause and count unzoned usage under the empty zone", async t => {
  const hub = kernel(t), now = hub.now();
  hub.tables.trouble.add({ class: "hub", state: "solved", cause: "lock", zone: null, machine: "here",
    first: now-60000, last: now-30000, solved: now-10000, how:"helper", tries:1, helper:"fix-lock" });
  book(hub, { name:"helper", zone:"", task:"fix-lock" },
    [{ at:now-20000, input:1000, read:0, write:0, output:500, cost:.01 }]);
  const { figures: [mended] } = await hub.read("figures", { names:"mended", by:"cause" });
  assert.equal(mended.parts[0].key,"lock");
  assert.equal(mended.repairTokens,1500);
  const { figures: [byMethod] } = await hub.read("figures", { names:"mended", by:"how" });
  assert.equal(byMethod.parts[0].key,"helper");
});

test("K1: command text shows the exact subtotal, missing prices and evidence without dumping chart data", t => {
  const { hub, now } = makeSwarm(t);
  book(hub,{ name:"writer", zone:"core" },[
    { at:now-1, model:"paid", cost:"0.125", input:10, output:10, read:0, write:0 },
    { at:now-1, model:"unknown", input:10, output:10, read:0, write:0 }
  ]);
  const answer = readFigures(hub, { names:["cost","tokens"], since:now-HOUR, until:now });
  const fn = { ...hub.reads.get("figures"), name:"stats.show", kind:"read" };
  const words = format(fn, answer).text;
  assert.match(words,/0\.125000000/);
  assert.match(words,/1 unpriced/);
  assert.match(words,/40 tokens/);
  assert.doesNotMatch(words,/points:|slots:|etag:/);
  assert.equal(JSON.parse(format(fn,answer,{json:true}).text).figures[1].value,40);
});

test("B13.2: stats show missed says not sampled when no sample was reviewed and lists strata separately once sampled", t => {
  const { hub, now } = makeSwarm(t);
  const fn = { ...hub.reads.get("figures"), name: "stats.show", kind: "read" };
  const empty = readFigures(hub, { names: ["missed"], since: now - HOUR, until: now });
  assert.equal(format(fn, empty).text, "Missed by guard: not sampled");
  hub.tables.screening.add({ at: now - 1000, zone: "core", hub: "here", place: "mail", by: "alice",
    trust: "member", ruleset: 1, stage: "near", action: "pass", good: 0 });
  hub.tables.screening.add({ at: now - 1000, zone: "core", hub: "here", place: "mail", by: "alice",
    trust: "member", ruleset: 1, stage: "elsewhere", action: "pass", good: 1 });
  const sampled = readFigures(hub, { names: ["missed"], since: now - HOUR, until: now });
  const text = format(fn, sampled).text;
  assert.match(text, /Missed by guard: 2 sampled/);
  assert.match(text, /near: 1 of 1/);
  assert.match(text, /elsewhere: 0 of 1/);
});

test("K5 B12.1: stats show answers includes custom message types with base question", t => {
  const { hub, now } = makeSwarm(t);
  hub.tables.type.add({ board: "message", scope: "", id: "standup", version: 1, base: "question",
    state: "valid", body: { board: "message", id: "standup", base: "question" }, digest: "d1", by: "user", at: now });
  for (let i = 0; i < 20; i++) {
    const answered = i % 2 === 0 ? now - 1000 : null;
    const state = answered ? "done" : "expired";
    hub.tables.message.add({ at: now - 5000, sender: "user", to: ["a1"], zone: "core", kind: i < 10 ? "question" : "standup",
      text: "q" + i, state, closed: now - 1000, answered });
  }
  const res = readFigures(hub, { names: ["answers"], zone: "core", since: now - HOUR, until: now });
  assert.equal(res.figures[0].n, 20);
  assert.equal(res.figures[0].value, 0.5);
});

test("K5 B12.1: stats show answers includes colon-prefixed, zone-scoped, and multi-level question types", t => {
  const { hub, now } = makeSwarm(t);
  hub.tables.type.add({ board: "message", scope: "", id: "standup", version: 1, base: ":question",
    state: "valid", body: { board: "message", id: "standup", base: "question" }, digest: "d1", by: "user", at: now });
  hub.tables.type.add({ board: "message", scope: "core", id: "check", version: 1, base: ":question",
    state: "valid", body: { board: "message", id: "check", base: "question" }, digest: "d2", by: "user", at: now });
  hub.tables.type.add({ board: "message", scope: "core", id: "deep", version: 1, base: "core:check",
    state: "valid", body: { board: "message", id: "deep", base: "core:check" }, digest: "d3", by: "user", at: now });
  hub.tables.type.add({ board: "message", scope: "core", id: "poll", version: 1, base: ":vote",
    state: "valid", body: { board: "message", id: "poll", base: "vote" }, digest: "d4", by: "user", at: now });
  for (const [kind, good] of [
    ["question", true], ["question", false],
    ["standup", true], ["standup", false],
    ["core:check", true], ["core:check", false],
    ["core:deep", true], ["core:deep", false],
    ["core:poll", true], ["core:poll", false],
  ]) {
    hub.tables.message.add({ at: now - 5000, sender: "user", to: ["a1"], zone: "core", kind,
      text: kind, state: good ? "done" : "expired", closed: now - 1000, answered: good ? now - 1000 : null });
  }
  const res = readFigures(hub, { names: ["answers"], zone: "core", since: now - HOUR, until: now });
  assert.equal(res.figures[0].n, 8);
  assert.equal(res.figures[0].value, 0.5);
});

test("K3: stats show checks excludes deduplicated/stopped runs instead of counting them as failures", t => {
  const { hub, now } = makeSwarm(t);
  for (let i = 0; i < 5; i++) {
    hub.tables.run.add({
      at: now - (10 - i) * 1000, zone: "core", label: "unit_ok", state: "passed",
      seconds: 1.5, input: "tree-1", proof: i + 1, origin: 1
    });
  }
  hub.tables.run.add({
    at: now - 4000, zone: "core", label: "unit_ok", state: "stopped", why: "reused",
    seconds: 0.4, input: "tree-1", proof: 6, origin: 1
  });
  hub.tables.run.add({
    at: now - 3000, zone: "core", label: "unit_ok", state: "preparing",
    seconds: 0.1, input: "tree-1", proof: 7, origin: 1
  });
  const fig = readFigures(hub, { names: ["checks"], zone: "core", since: now - HOUR, until: now }).figures[0];
  assert.equal(fig.n, 5);
  assert.equal(fig.value, 1);
  assert.equal(fig.rows.length, 1);
  assert.equal(fig.rows[0].check, "unit_ok");
  assert.equal(fig.rows[0].runs, 5);
  assert.equal(fig.rows[0].passed, 5);
  assert.equal(fig.rows[0].share, 1);
  assert.equal(fig.rows[0].flips, 0);
  assert.equal(fig.rows[0].half, 1500);
});

test("S59: cost --mark computes numeric bootstrap interval across distinct priced slots", t => {
  let now = Date.UTC(2026, 11, 15, 0, 0, 0);
  const hub = kernel(t);
  hub.now = () => now;
  hub.tables.zone.add({ id: "core", title: "Core", opened: now });
  hub.tables.price.add({ model: "cheap", since: Date.UTC(2026, 0, 1), input: 10000, read: 1000, write: 12000, output: 50000, at: Date.UTC(2026, 0, 1), by: "user", why: "c", source: "manual" });
  hub.tables.price.add({ model: "dear", since: Date.UTC(2026, 0, 1), input: 22000, read: 1000, write: 12000, output: 110000, at: Date.UTC(2026, 0, 1), by: "user", why: "d", source: "manual" });
  const base = now;
  for (let i = 0; i < 10; i++) {
    now = base + i * 2 * HOUR;
    hub.modules.usage.book(hub, { name: "p" + i, zone: "core", harness: "play", model: "cheap" }, [{ id: "p" + i, model: "cheap", input: 10000, read: 0, write: 0, output: 5000, at: now }]);
  }
  now = base + 21 * HOUR;
  const mk = hub.modules.stats.verbs["stats.mark"].run(hub, { title: "Switch", zone: "core" }, { owner: true, name: "user" });
  for (let i = 0; i < 10; i++) {
    now = base + (22 + i * 2) * HOUR;
    hub.modules.usage.book(hub, { name: "q" + i, zone: "core", harness: "play", model: "dear" }, [{ id: "q" + i, model: "dear", input: 10000, read: 0, write: 0, output: 5000, at: now }]);
  }
  now = base + 44 * HOUR;
  const res = readFigures(hub, { names: ["cost", "tokens"], zone: "core", mark: mk.seq ?? mk.id, since: "14d" }, { owner: true });
  const cost = res.figures.find(f => f.name === "cost");
  assert.equal(cost.change.before, "3.500000000");
  assert.equal(cost.change.after, "7.700000000");
  assert.equal(cost.change.value, 4.2);
  assert.equal(typeof cost.change.low, "number");
  assert.equal(typeof cost.change.high, "number");
  assert.ok(Number.isFinite(cost.change.low) && Number.isFinite(cost.change.high));
  assert.ok(cost.change.low <= cost.change.value && cost.change.value <= cost.change.high);
});

test("figureOpen ignores waiting tasks and sub-5-minute or small-sample p85 for slow count", t => {
  const { hub, store, now } = makeSwarm(t);
  store.run("INSERT INTO zone(id,title,opened) VALUES ('core','Core',0)");
  // 4 short finished build tasks (< 5 sample minimum) + 1 waiting task + 1 recent doing task
  for (let i = 1; i <= 4; i++) {
    store.run("INSERT INTO task(number,id,zone,kind,title,state,size,created,finished,changed) VALUES (?,?,?,'build','Done','done','S',?,?,?)",
      i, "d" + i, "core", now - 60_000, now - 40_000, now - 40_000);
    store.run("INSERT INTO event(seq,at,kind,ref,zone) VALUES (?,?,?,?,?),(?,?,?,?,?)",
      i * 2 - 1, now - 60_000, "task.doing", "task/d" + i, "core",
      i * 2, now - 40_000, "task.done", "task/d" + i, "core");
  }
  store.run("INSERT INTO task(number,id,zone,kind,title,state,size,created,changed) VALUES (10,'w1','core','build','Blocked','waiting','S',?,?)", now - 3_600_000, now - 3_600_000);
  store.run("INSERT INTO task(number,id,zone,kind,title,state,size,created,changed) VALUES (11,'r1','core','build','Fresh','doing','S',?,?)", now - 60_000, now - 60_000);
  const fig1 = readFigures(hub, { names: ["open"], zone: "core", since: now - HOUR, until: now }).figures[0];
  assert.equal(fig1.beside.value, 0, "small sample and waiting/1-min tasks must not be flagged slow");

  // Add a 5th short finished task and an old doing task (> 5 min): only the old doing task is slow, never waiting
  store.run("INSERT INTO task(number,id,zone,kind,title,state,size,created,finished,changed) VALUES (5,'d5','core','build','Done','done','S',?,?,?)", now - 60_000, now - 40_000, now - 40_000);
  store.run("INSERT INTO event(seq,at,kind,ref,zone) VALUES (9,?,'task.doing','task/d5','core'),(10,?,'task.done','task/d5','core')", now - 60_000, now - 40_000);
  store.run("INSERT INTO task(number,id,zone,kind,title,state,size,created,changed) VALUES (12,'r2','core','build','Stalled','doing','S',?,?)", now - 600_000, now - 600_000);
  const fig2 = readFigures(hub, { names: ["open"], zone: "core", since: now - HOUR, until: now }).figures[0];
  assert.equal(fig2.beside.value, 1);
  assert.equal(fig2.rows.find(r => r.task === "w1").slow, false);
  assert.equal(fig2.rows.find(r => r.task === "r1").slow, false);
  assert.equal(fig2.rows.find(r => r.task === "r2").slow, true);
});

test("K6: figureGuard counts replicated guard_print passes even when local guard_count is empty", t => {
  const { hub, now } = makeSwarm(t);
  const t0 = now - 60_000;
  // Simulate a spare hub: 2 held rows in screening, 5 total screened texts in replicated guard_print, 0 rows in local guard_count.
  for (let i = 1; i <= 2; i++) {
    hub.tables.screening.add({ at: t0 + i * 1000, zone: "core", hub: "main", place: "message", by: "reader",
      trust: "member", ruleset: 1, stage: "rules", action: "hold", hold: i, good: 1,
      hits: [{ rule: "override", class: "override" }] });
  }
  for (let i = 1; i <= 5; i++) {
    hub.tables.guard_print.add({ at: t0 + i * 1000, hub: "main", thing: "message:" + i, zone: "core", scope: "public",
      by: i <= 2 ? "reader" : "hub", readers: "[]", print: "p" + i, size: 10, score: i <= 2 ? 0.9 : 0,
      action: i <= 2 ? "hold" : "pass", ruleset: 1, trust: "member", copied: 0 });
  }
  const fig = readFigures(hub, { names: ["guard"], zone: "core", since: t0, until: now }).figures[0];
  assert.equal(fig.n, 2);
  assert.equal(fig.all, 5);
  assert.equal(fig.value, 400);
});

test("windowed external phone caller reads checks, testers and answers figures without sqlite_master denial", t => {
  const { hub, now } = makeSwarm(t);
  const phone = { name: "user", person: "user", role: "member", trust: "outside", proof: "device", surface: "phone" };
  const w = through(hub, phone);
  for (const name of ["checks", "testers", "answers"]) {
    const res = w.read("figures", { names: name, since: now - HOUR, until: now }, phone);
    assert.deepEqual(res.figures.map(f => f.name), [name]);
  }
});
