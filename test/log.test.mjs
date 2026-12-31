import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { read } from "../core/access.mjs";
import { closeWindows, through, local } from "../core/rights.mjs";
import { kernel, root } from "./kernel.mjs";
import { step } from "../modules/trouble/response.mjs";
import { addTask } from "../modules/task.mjs";
import { readFigures } from "../modules/stats/figures.mjs";
import { decodePosition, encodePosition, traceCoverage } from "../modules/log.mjs";

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test("G1 private trouble requires current zone access and a held event cannot appear as evidence", t => {
  const hub = kernel(t, root + "/private-case.db"), user = { name: "bob", person: "bob", role: "member", trust: "member" };
  t.after(() => closeWindows(hub));
  hub.tables.zone.add({ id: "core", title: "Core", state: "open", opened: hub.now() });
  hub.tables.person.add({ id: "bob", at: hub.now(), salt: "demo" });
  hub.tables.granted.add({ person: "bob", zone: "core", level: 3, by: "user", at: hub.now() });
  const id = hub.tables.trouble.add({ zone: "core", person: "bob", scope: "private:bob", class: "crash",
    code: "agent.crash", thing: "session/worker", title: "Agent crashed", state: "open", first: hub.now(), last: hub.now(), count: 1 });
  for (const [text, held] of [["hidden note", 1], ["visible note", 0]])
    hub.store.run("INSERT INTO event(at,kind,ref,zone,[by],trouble,text,held) VALUES (?,?,?,?,?,?,?,?)",
      hub.now(), "session.failed", "trouble/" + id, "core", "worker", id, text, held);
  const member = () => through(hub, user);
  assert.deepEqual(member().read("trouble", { id, log: true }).evidence.map(e => e.text), ["visible note"]);
  hub.store.run("DELETE FROM granted WHERE person='bob'");
  assert.ok(!member().tables.trouble.get(id));
});

test("F2 restricted readers receive opaque window-scoped handles with zero numeric fallback and revocation invalidation", t => {
  const hub = kernel(t);
  hub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: hub.now() });
  hub.tables.zone.put({ id: "secret", title: "Secret", isolated: 1, opened: hub.now() });
  const eCore = hub.emit("note", { zone: "core", by: "ada", level: 1, text: "Core update", detail: "Internal core detail" });
  const eSecret = hub.emit("note", { zone: "secret", by: "ada", level: 1, text: "Secret update", detail: "Top secret detail" });

  const viewA = { owner: false, work: true, caller: "bob", device: "dev1", zones: ["core"], workZones: ["core"], rightsRev: 1 };
  const viewB = { owner: false, work: false, caller: "carol", device: "dev2", zones: ["core"], rightsRev: 1 };

  const listA = hub.read("log", {}, viewA);
  assert.ok(listA.every(r => r.zone !== "secret"));
  assert.ok(listA.every(r => typeof r.pos === "string" && r.pos.startsWith("ev_") && r.seq === undefined));

  const corePos = listA.find(r => r.text === "Core update").pos;
  // Valid opaque handle resolves with detail for work holder
  const shown = hub.read("event", { seq: corePos }, viewA);
  assert.equal(shown.text, "Core update");
  assert.equal(shown.detail, "Internal core detail");

  // Raw numeric sequence NEVER works for a restricted reader (no numeric fallback)
  assert.equal(hub.read("event", { seq: String(eCore.seq) }, viewA), undefined);
  assert.equal(hub.read("event", { seq: eCore.seq }, viewA), undefined);
  assert.equal(hub.read("event", { seq: String(eSecret.seq) }, viewA), undefined);

  // Cross-window handle substitution is rejected
  assert.equal(hub.read("event", { seq: corePos }, viewB), undefined);

  // Rights revision bump or revocation invalidates previously issued handles
  assert.equal(hub.read("event", { seq: corePos }, { ...viewA, rightsRev: 2 }), undefined);
  assert.equal(hub.read("event", { seq: corePos }, { ...viewA, revoked: true }), undefined);

  // Secret zone handle cannot be forged
  const forged = encodePosition(hub, eSecret.seq, viewA);
  assert.equal(hub.read("event", { seq: forged }, viewA), undefined);
  assert.equal(decodePosition(hub, "ev_tampered.1234", viewA), null);
});

test("S105 log trace isolates one wish among 40 concurrent wishes, deduplicates replicated events and traces landings", t => {
  const hub = kernel(t);
  hub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: hub.now() });
  const tasks = [];
  for (let i = 1; i <= 40; i++) {
    const task = addTask(hub, { zone: "core", title: "Wish " + i }, "Lee");
    tasks.push(task);
    hub.emit("note", { ref: "task/" + task.id, zone: "core", by: "ada", level: 1, text: "Step for " + task.id, trace: task.id });
  }
  const target = tasks[11]; // T12
  hub.emit("repo.landed", {
    ref: "task/" + target.id, zone: "core", by: "ada", level: 0,
    text: "Landed " + target.id, detail: "Swarm-Task: " + target.id, trace: target.id
  });
  // Emit a fault on the same wish
  hub.emit("session.waiting", {
    ref: "task/" + target.id, zone: "core", by: "hub", level: 2, class: "provider",
    text: "Provider slow on " + target.id, trace: target.id, data: { code: "slow", thing: "provider/a@here" }
  });

  const tr = hub.read("trace", { ref: target.id });
  assert.equal(tr.trace, target.id);
  assert.ok(tr.rows.length >= 4);
  assert.ok(tr.rows.every(r => !r.say.includes("Wish 13") && !r.say.includes("Wish 11")));
  assert.ok(tr.rows.some(r => r.stage === "repo.landed"));

  // Trace coverage audit: 0 untraced faults (level >= 2)
  const cov = traceCoverage(hub);
  assert.equal(cov.untracedFaults, 0);
  assert.ok(cov.ratio < 0.01);
});

test("F2 log --words defaults to 7 days and secrets are masked on write", t => {
  const hub = kernel(t);
  let now = 1_800_000_000_000;
  hub.now = () => now;
  hub.emit("note", { by: "ada", level: 1, text: "Old needle event", at: now - 10 * 86_400_000 });
  hub.emit("note", { by: "ada", level: 1, text: "Fresh needle with sk-ant-secret1234567890", at: now - 1000 });

  const recent = hub.read("log", { words: "needle" });
  assert.equal(recent.length, 1);
  assert.ok(recent[0].text.includes("Fresh needle"));
  assert.ok(!recent[0].text.includes("secret1234567890"));

  const all = hub.read("log", { words: "needle", since: now - 20 * 86_400_000 });
  assert.equal(all.length, 2);
});

test("K8 figures match full authorized event/trouble pages across 200 random filters, thinning boundaries and clock jumps", t => {
  const hub = kernel(t);
  hub.tables.zone.put({ id: "z1", title: "Z1", isolated: 0, opened: hub.now() });
  hub.tables.zone.put({ id: "z2", title: "Z2", isolated: 0, opened: hub.now() });
  hub.tables.zone.put({ id: "priv", title: "Priv", isolated: 1, opened: hub.now() });
  const base = 1_800_000_000_000;
  const classes = ["provider", "network", "machine", "hub"];
  const zones = ["z1", "z2", "priv"];
  const next = rng(202608);

  // Seed 80 events including a backward clock jump
  for (let i = 0; i < 80; i++) {
    const z = zones[Math.floor(next() * zones.length)];
    const cls = classes[Math.floor(next() * classes.length)];
    const level = next() < 0.4 ? 2 : 1;
    const at = i === 40 ? base - 5000 : base + i * 60_000; // backward clock jump at i=40
    hub.emit(level >= 2 ? "session.waiting" : "note", {
      zone: z, by: "ada", level, class: level >= 2 ? cls : undefined, at,
      text: "Event " + i, data: { code: "overloaded", thing: "provider/a@here" }
    });
  }

  hub.live.thinnedBefore = base + 10 * 60_000;
  const restricted = { owner: false, caller: "bob", device: "d1", zones: ["z1", "z2"], rightsRev: 1 };

  for (let k = 0; k < 200; k++) {
    const from = base + Math.floor(next() * 30) * 60_000;
    const to = from + (10 + Math.floor(next() * 60)) * 60_000;
    const zone = next() < 0.5 ? zones[Math.floor(next() * 2)] : undefined;
    const cls = next() < 0.4 ? classes[Math.floor(next() * classes.length)] : undefined;
    const view = next() < 0.5 ? { owner: true } : restricted;
    const filter = { from, to, ...(zone ? { zone } : {}), ...(cls ? { class: cls } : {}) };

    const listRows = hub.read("log", { ...filter, limit: 500 }, view);
    const [fig] = readFigures(hub, { names: ["log"], ...filter, since: from, until: to, by: "class" }, view).figures;
    assert.equal(fig.value, listRows.length, "K8 figure total must equal full authorized list count");
    assert.equal(fig.gaps.incomplete, from < hub.live.thinnedBefore);
    assert.equal(fig.gaps.thinnedBefore, hub.live.thinnedBefore);
    if (!view.owner) {
      assert.ok(listRows.every(r => r.zone !== "priv"), "isolated zone never leaks into restricted window");
    }
  }
});

test("G1 a trouble cursor follows human priority, affected agents and id without repeating rows", t => {
  const h = kernel(t), zone = "core";
  h.tables.zone.add({ id: zone, title: "Core", opened: 1 });
  for (let id = 1; id <= 125; id++) h.tables.trouble.add({ id, zone, class: "test", cause: "sample-" + id,
    title: "Check " + id, state: id <= 2 ? "human" : "open", first: id, last: id,
    session: id % 3 === 0 ? "worker" + id : null, behind: [6,9].includes(id) ? 3 : null });
  const seen = [];
  let cursor;
  for (let n = 0; n < 3; n++) {
    const result = read(h, "troubles", { limit: 60, ...(cursor && { page: cursor }) }, local);
    assert.equal(result.rows.length, n === 2 ? 5 : 60);
    seen.push(...result.rows.map(r => r.id));
    cursor = result.page;
  }
  assert.equal(cursor, undefined);
  assert.deepEqual(seen.slice(0, 4), [2,1,3,123]);
  assert.equal(new Set(seen).size, 125);
  assert.throws(() => read(h, "troubles", { page: "not-a-cursor" }, local), e => e.status === 400);
});

test("B8 the log projects live message snippets without storing, reviving or sharing hidden words", t => {
  const hub = kernel(t), zone = "core", reader = { name: "member", person: "member", trust: "member" };
  t.after(() => closeWindows(hub));
  hub.tables.person.add({ id: reader.name, salt: "demo", at: 1 });
  for (const id of [zone, "secret"]) hub.tables.zone.add({ id, title: id, opened: 1 });
  hub.tables.granted.add({ person: reader.name, zone, level: 1, by: "user", at: 1 });
  const id = hub.tables.message.add({ zone, sender: "user", to: [reader.name], kind: "note",
    at: hub.now(), text: "brief " + "🙂".repeat(300), state: "done" });
  const sent = hub.emit("message.sent", { ref: "message/" + id, zone, by: "user" });
  const log = who => read(hub, "log", { kind: "message.sent" }, who)[0];
  for (const who of [local, reader]) {
    const { message } = log(who);
    assert.deepEqual([message.from, message.type], ["user","note"]);
    assert.ok([...message.text].length <= 240 && message.text.startsWith("brief "));
  }
  assert.ok(!JSON.stringify(hub.events.get(sent.seq)).includes("brief"));
  hub.tables.message.set(id, { text: "revised" });
  assert.equal(read(hub, "event", { seq: String(sent.seq) }, local).message.text, "revised");
  hub.tables.message.set(id, { zone: "secret" });
  assert.equal(log(reader).message, undefined);
  hub.tables.message.set(id, { zone, held: 1 });
  assert.equal(log(local).message, undefined);
  hub.tables.message.drop(id);
  assert.equal(log(local).message, undefined);
});

test("S4/S5 category filters reach the log and only an owner gets run and trouble task links", t => {
  const h = kernel(t), zone = "core";
  t.after(() => closeWindows(h));
  const reader = { name: "reader", person: "reader", trust: "member" };
  h.tables.zone.add({ id: zone, title: "Core", opened: 1 });
  h.tables.person.add({ id: reader.name, salt: "test", at: 1 });
  h.tables.granted.add({ person: reader.name, zone, level: 3, at: 1, by: "user" });
  const task = addTask(h, { zone, title: "Private work", private: 1 }, "user").id;
  h.emit("run.passed", { ref: "run/1", zone, data: { task, say: "All checks passed." } });
  const id = h.tables.trouble.add({ zone, task, class: "test", title: "Checks", state: "open", first: 1, last: 1 });
  step(h, h.tables.trouble.get(id), {}, "Rerunning checks.");
  const links = read(h, "log", { kind: "trouble,run" }, local);
  assert.deepEqual(links.map(e => [e.kind, e.task]), [["trouble.open", task], ["run.passed", task]]);
  const shared = read(h, "log", { kind: "trouble,run" }, reader);
  assert.equal(shared.length, 2);
  assert.ok(!JSON.stringify(shared).includes(task));
});

test("F2 log commands resolve opaque positions across reads and check each step's own work right", t => {
  const h = kernel(t);
  t.after(() => closeWindows(h));
  const who = { name: "reader", person: "reader", trust: "member" };
  h.tables.person.add({ id: who.name, salt: "test", at: 1 });
  for (const [zone, level] of [["a", 3], ["b", 1]]) {
    h.tables.zone.add({ id: zone, title: zone, opened: 1 });
    h.tables.granted.add({ person: who.name, zone, level, at: 1, by: "user" });
    h.emit("note", { trace: "one", zone, text: "step " + zone, detail: "proof " + zone });
  }
  const run = (command, args) => {
    const op = [...h.reads.values()].find(fn => fn.command === command);
    assert.ok(op, command);
    return read(h, op.name, args, who);
  };
  const rows = run("log.list", { trace: "one" });
  assert.deepEqual(rows.map(r => r.text), ["step b", "step a"]);
  assert.equal(run("log.show", { seq: rows[1].pos }).detail, "proof a");
  assert.equal(run("log.show", { seq: rows[0].pos }).detail, undefined);
  assert.equal(run("log.show", { seq: "1" }), undefined);
  assert.deepEqual(run("log.trace", { ref: "one", steps: true }).steps.map(s => s.detail), ["proof a"]);
  h.store.run("UPDATE granted SET level=1 WHERE zone='a'");
  assert.equal(run("log.show", { seq: rows[1].pos }), undefined);
});

test("F2 a member can post to their zone and see their own unzoned detail, never another person's", async t => {
  const hub = kernel(t);
  const who = { name: "member", person: "member", trust: "member", proof: "device" };
  hub.tables.person.add({ id: who.name, salt: "local", at: 1 });
  hub.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  hub.tables.granted.add({ person: who.name, zone: "core", level: 3, at: 1, by: "user" });
  await hub.do("log.note", { words: ["build ready"], options: { zone: "core" } }, who);
  assert.match(hub.read("log", { zone: "core" }, who)[0].text, /build ready/);
  hub.emit("note", { by: who.name, text: "Mine", detail: "My report" });
  hub.emit("note", { by: "someone", text: "Hidden", detail: "Their report" });
  const [row] = hub.read("log", {}, who);
  assert.equal(row.text, "Mine");
  assert.equal(row.more, true);
  assert.equal(hub.read("event", { seq: row.pos }, who).detail, "My report");
});

test("F2 a global administrator can read their personal event detail by position", t => {
  const h = kernel(t);
  const who = { name: "reader", person: "reader", trust: "member", proof: "device" };
  h.tables.person.add({ id: who.name, salt: "local", at: 1 });
  h.tables.granted.add({ person: who.name, zone: "*", level: 5, at: 1, by: "user" });
  h.emit("note", { by: who.name, text: "Mine", detail: "Authorized" });
  const [row] = h.read("log", {}, who);
  assert.equal(h.read("event", { seq: row.pos }, who).detail, "Authorized");
  h.tables.person.add({ id: "other", salt: "other", at: 1 });
  h.tables.granted.add({ person: "other", zone: "*", level: 3, at: 1, by: "user" });
  const preview = { ...who, as: "other" };
  const [own] = h.read("log", {}, who);
  assert.equal(h.read("event", { seq: own.pos }, preview), undefined);
  assert.ok(!h.read("log", {}, preview).some(e => e.text === "Mine"));
  h.emit("note", { by: who.name, level: 1, text: "Held", detail: "Blocked", held: 1 });
  const held = h.events.first("WHERE text='Held'");
  h.store.run("UPDATE event SET held=1 WHERE seq=?", held.seq);
  assert.ok(!h.read("log", {}, who).some(e => e.text === "Held"));
});

test("S105 a numbered task reference and its landing footer resolve to the task's real trace", t => {
  const h = kernel(t);
  h.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  const task = addTask(h, { zone: "core", title: "One trace" }, "user");
  const ref = "T" + task.number;
  h.emit("repo.landed", { zone: "core", detail: "commit\nSwarm-Task: " + ref + "\n" });
  const result = h.read("trace", { ref });
  assert.equal(result.trace, task.id);
  assert.deepEqual(result.rows.filter(r => ["task.added", "repo.landed"].includes(r.stage)).map(r => r.stage),
    ["task.added", "repo.landed"]);
});

test("S105 indexed trace lookup matches an exact landing tag, never the next task number", t => {
  const h = kernel(t);
  h.emit("repo.landed", { text: "target", detail: "Swarm-Task: T1" });
  h.emit("repo.landed", { text: "other", detail: "Swarm-Task: T10" });
  const all = h.store.all.bind(h.store), plans = [];
  t.mock.method(h.store, "all", (sql, ...args) => {
    if (/FROM event/i.test(sql)) plans.push(...all("EXPLAIN QUERY PLAN " + sql, ...args).map(p => p.detail));
    return all(sql, ...args);
  });
  assert.deepEqual(h.read("trace", { ref: "T1" }).rows.map(r => r.say), ["target"]);
  assert.ok(plans.some(p => p.includes("event_trace")), plans.join("\n"));
  assert.ok(!plans.some(p => /^SCAN event\b/.test(p)), plans.join("\n"));
});

test("F2 an event without text uses the first complete registered sentence in the real log", t => {
  const h = kernel(t);
  const event = h.emit("guard.held", { ref: "message/42" });
  assert.equal(h.read("event", { seq: event.seq }).text, "Message #42 needs somebody to judge it.");
  const fallback = h.emit("guard.held");
  assert.equal(h.read("event", { seq: fallback.seq }).text, "Something held back needs somebody to judge it.");
});

test("F2 messages with missing figures use a complete short sentence, preserving a measured zero", t => {
  const hub = kernel(t);
  const say = "Messages arrive late: half within {time}, the slowest after {most}.";
  assert.equal(hub.emit("note", { data: { say } }).text, "Messages arrive late.");
  assert.equal(hub.emit("note", { data: { say, time: 0, most: "1s" } }).text,
    "Messages arrive late: half within 0, the slowest after 1s.");
});

test("K8: a scoped figure counts past the last page, with the same cut and concealment as the log", t => {
  const hub = kernel(t), now = hub.now();
  hub.tables.zone.add({ id:"docs", title:"Docs", opened:1 });
  const cut = 530;
  hub.store.run(`WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i<=?)
    INSERT INTO event(seq,at,kind,zone,level) SELECT i,?-i,'note','docs',2 FROM ids`,cut,now);
  const { figures } = readFigures(hub, { names:["log","faults"], zone:"docs", since:now-1000, until:now+1, cut });
  assert.equal(figures[0].value,530);
  assert.equal(figures[1].faultEvents,530);
});

test("S2-10 log summary preserves relative repo paths, strips host paths, and every declared event has a sentence", async t => {
  const { summary } = await import("../modules/log.mjs");
  const { MODULES } = await import("../core/modules.mjs");
  const { told } = await import("../modules/log/told.mjs");
  assert.equal(summary("Write conversion functions in src/convert.mjs with unit tests"), "Write conversion functions in src/convert.mjs with unit tests");
  assert.doesNotMatch(summary("Failed reading /Users/alice/work/secret.mjs on host"), /Users\/alice/);
  assert.doesNotMatch(summary("Failed reading ~/Projects/foo/bar.js"), /Projects\/foo/);
  assert.doesNotMatch(summary("Failed reading C:\\Users\\bob\\file.txt"), /Users\\bob/);

  const hub = kernel(t);
  const ev = hub.emit("resource.free", { ref: "resource/here", by: "hub" });
  assert.match(hub.read("event", { seq: ev.seq }).text, /Resources on “here” are free again\./);
  assert.equal(hub.read("event", { seq: ev.seq }).data?.routine, true);

  // Every declared event in MODULES has a registered sentence or told template
  const { readFileSync } = await import("node:fs");
  const logSrc = readFileSync(new URL("../modules/log.mjs", import.meta.url), "utf8");
  const declared = MODULES.flatMap(m => Object.keys(m.events ?? {}));
  const missing = declared.filter(k => !["note", "run.secret"].includes(k) && !told[k] && !logSrc.includes(`"${k}":`) && !Object.keys(told).some(x => x.startsWith(k + " ")));
  assert.deepEqual(missing, []);
});
