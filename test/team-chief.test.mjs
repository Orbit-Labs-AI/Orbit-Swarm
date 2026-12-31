import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, person, testOffers } from "./kernel.mjs";
import { dispatch } from "../modules/dispatch.mjs";
import { escalateLeaderless, openZone, reconcileChief, standIn } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";
import { postRight } from "../modules/post.mjs";
import { chiefOf } from "../core/address.mjs";

const MINUTE = 60_000;
const user = { name: "user", role: "user", person: "user", trust: "own", proof: "terminal" };

test("M1 an isolated session named as lead cannot become a root post or answer ordinary zones", t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  openZone(h, "salaries", { isolated: true }, "user");
  person(h, "private-lead", { role: "lead", zone: "salaries", boundary: "salaries" });
  h.emit("session.opened", { ref: "session/private-lead", zone: "salaries", data: { role: "lead" } });
  assert.equal(h.read("zones").find(z => z.id === "core").up, undefined);
  assert.equal(h.tables.post.count("zone='' AND session='private-lead'"), 0);
  h.tables.post.add({ session: "private-lead", zone: "", role: "lead", chiefRole: "lead", state: "held", by: "hub", since: 1 });
  assert.equal(standIn(h, "core").name, null);
  assert.equal(chiefOf(h, "core"), undefined);
});

test("S122 only open questions and unsettled versions count towards the backlog", t => {
  const h = kernel(t);
  const plans = [];
  const get = h.store.get.bind(h.store);
  t.mock.method(h.store, "get", (sql, ...args) => {
    if (sql.includes("AS unanswered") || sql.includes("AS beside"))
      plans.push(h.store.all("EXPLAIN QUERY PLAN " + sql, ...args).map(r => r.detail).join(" "));
    return get(sql, ...args);
  });
  openZone(h, "core", {}, "user");
  for (const [zone, answered, state = "open"] of [["core", 20], ["core", null], ["other", null],
    ["core", null, "done"], ["core", null, "dropped"], ["core", null, "held"], ["core", null, "planned"]])
    h.tables.message.add({ at: h.now() - 1, kind: "question", sender: "user", zone, to: ["@core"], answered, state });
  assert.equal(h.modules.message.talk(h, {}).open, 2);
  h.tables.artifact.add({ at: 5, zone: "core", kind: "data", beside: 2 });
  assert.deepEqual(h.modules.zone.pendingBacklog(h, "core"), { unanswered: 2, beside: 2, total: 4, oldestAt: 5 });
  assert.match(plans.at(-2), /SEARCH message USING INDEX message_pending_questions/);
  assert.match(plans.at(-1), /SEARCH artifact USING INDEX zone_beside/);
});

test("S25 silent coordinator timeline: 5m return (no acting), 10m stand-in, 15m return (resumes & marks answered read), 30m auto-replace (40m ended)", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core" }, "user");
  openZone(hub, "core.ui", { title: "UI" }, "user");
  person(hub, "lead-a", { role: "lead", zone: null, state: "idle" });
  person(hub, "core-c", { zone: "core", role: "coord", state: "idle" });
  person(hub, "ui-c", { zone: "core.ui", role: "coord", state: "idle" });
  person(hub, "worker", { zone: "core.ui", role: "build", state: "idle" });
  await hub.do("agent.join", { words: ["@core-c", "core/coord"], options: {} }, user);
  await hub.do("agent.join", { words: ["@ui-c", "core.ui/coord"], options: {} }, user);

  assert.equal(standIn(hub, "core.ui").name, "ui-c");
  assert.equal(standIn(hub, "core.ui").acting, false);

  // Case 1: goes waiting, returns at 5m -> zero zone.acting events, no change
  hub.tables.session.set("ui-c", { state: "waiting" });
  hub.emit("session.waiting", { ref: "session/ui-c", zone: "core.ui", by: "hub", data: { who: "ui-c" } });
  t.mock.timers.tick(5 * MINUTE);
  assert.equal(hub.tables.zone.get("core.ui").acting ?? null, null);
  hub.tables.session.set("ui-c", { state: "working" });
  hub.emit("session.working", { ref: "session/ui-c", zone: "core.ui", by: "hub", data: { who: "ui-c" } });
  t.mock.timers.tick(10 * MINUTE);
  assert.equal(hub.events.all("WHERE kind = 'zone.acting'").length, 0);

  // Case 2: goes lost -> at 10m parent core-c stands in -> answered mail -> returns at 15m -> resumes without dupes
  hub.tables.session.set("ui-c", { state: "lost" });
  hub.emit("session.lost", { ref: "session/ui-c", zone: "core.ui", by: "hub", data: { who: "ui-c" } });
  t.mock.timers.tick(10 * MINUTE);
  const z10 = hub.tables.zone.get("core.ui");
  assert.equal(z10.acting?.kind, "silent");
  assert.equal(z10.acting?.by, "core-c");
  assert.equal(standIn(hub, "core.ui").name, "core-c");
  assert.equal(standIn(hub, "core.ui").acting, true);
  assert.equal(chiefOf(hub, "core.ui").name, "core-c");

  // Simulate an @core.ui question answered by acting parent while ui-c was away
  const msgId = hub.tables.message.add({
    at: hub.now(), sender: "worker", to: ["@core.ui"], zone: "core.ui", kind: "question",
    text: "Which layout?", answered: hub.now() + MINUTE
  });
  hub.store.run("INSERT OR IGNORE INTO receipt(message, reader) VALUES (?, ?)", msgId, "ui-c");

  // ui-c returns at 15m (before 30m renewAfter)
  t.mock.timers.tick(5 * MINUTE);
  hub.tables.session.set("ui-c", { state: "working" });
  hub.emit("session.working", { ref: "session/ui-c", zone: "core.ui", by: "hub", data: { who: "ui-c" } });
  assert.equal(hub.tables.zone.get("core.ui").acting ?? null, null);
  assert.equal(standIn(hub, "core.ui").name, "ui-c");
  assert.equal(hub.store.value("SELECT read FROM receipt WHERE message=? AND reader=?", msgId, "ui-c"), null);
  const rcpt = hub.store.get("SELECT read FROM seen WHERE message = ? AND reader = ?", msgId, "ui-c");
  assert.ok(rcpt.read != null, "already-answered question marked read so returning coord does not duplicate answers");

  // Case 3: goes lost for 30m -> auto-replaced; returning at 40m finds post ended
  hub.tables.session.set("ui-c", { state: "lost" });
  hub.emit("session.lost", { ref: "session/ui-c", zone: "core.ui", by: "hub", data: { who: "ui-c" } });
  t.mock.timers.tick(10 * MINUTE);
  assert.equal(standIn(hub, "core.ui").name, "core-c");
  t.mock.timers.tick(20 * MINUTE); // 30m total
  const postAfter30 = hub.store.get("SELECT state FROM post WHERE session = 'ui-c' AND zone = 'core.ui' AND role = 'coord'");
  assert.equal(postAfter30.state, "ended");
  assert.equal(hub.tables.zone.get("core.ui").chief ?? null, null);
  // At 40m ui-c wakes up, still not chief
  t.mock.timers.tick(10 * MINUTE);
  hub.tables.session.set("ui-c", { state: "working" });
  assert.equal(standIn(hub, "core.ui").name, "core-c");
  hub.after = () => {};
  await testOffers(hub);
  hub.setTo("dispatch", true);
  dispatch(hub);
  const replacement = hub.tables.zone.get("core.ui").chief;
  assert.ok(replacement && replacement !== "ui-c");
  const successor = hub.tables.session.get(replacement);
  assert.equal(successor.role, "coord");
  assert.match(successor.told, /ui-c.*core.ui/);
  dispatch(hub);
  assert.equal(hub.tables.zone.get("core.ui").chief, replacement);
});

test("S122 coordinator overload alert after 15m (advisory only) and 1-tx preemption revokes lead right cleanly", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core" }, "user");
  person(hub, "lead-a", { role: "lead", zone: null, state: "idle" });
  hub.emit("session.opened", { ref: "session/lead-a", by: "user", data: { role: "lead" } });
  person(hub, "old-c", { zone: "core", role: "coord", state: "working" });
  person(hub, "new-c", { zone: "core", role: "build", state: "idle" });
  await hub.do("agent.join", { words: ["@old-c", "core/coord"], options: {} }, user);
  await hub.do("agent.join", { words: ["@old-c", "core/build"], options: {} }, user);

  // Add 12 pending unanswered @core questions (> coordLoad 10)
  for (let i = 0; i < 12; i++) {
    hub.tables.message.add({ at: hub.now(), sender: "new-c", to: ["@core"], zone: "core", kind: "question", state: "open", text: "Q" + i });
  }
  reconcileChief(hub, "core");
  t.mock.timers.tick(14 * MINUTE);
  assert.equal(hub.tables.zone.get("core").acting ?? null, null, "not overloaded before 15m");

  t.mock.timers.tick(MINUTE);
  const z = hub.tables.zone.get("core");
  assert.equal(z.acting?.kind, "overload");
  assert.equal(z.acting?.by, "lead-a");
  assert.equal(z.chief, "old-c", "overload is advisory only; does not kill coord");

  // 1-tx preemption: agent.join @new-c core/coord ends old-c's coord post, revokes lead right, keeps core/build right
  assert.equal(postRight(hub, "old-c", "core").right, "lead");
  await hub.do("agent.join", { words: ["@new-c", "core/coord", "take over"], options: {} }, user);
  assert.equal(hub.tables.zone.get("core").chief, "new-c");
  assert.equal(hub.tables.zone.get("core").acting ?? null, null, "acting cleared upon replacement");
  assert.equal(postRight(hub, "old-c", "core").right, "work", "lead right revoked in same tx while independent build post stays");
  assert.equal(postRight(hub, "new-c", "core").right, "lead");
});

test("S123 leaderless operation & isolated boundary protection: never leaks isolated zone to @lead, coalesces human notice, work continues", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 3_000_000 });
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core" }, "user");
  openZone(hub, "sec", { title: "Security", isolated: true }, "user");
  openZone(hub, "sec.sub", { title: "SecSub" }, "user");
  person(hub, "lead-a", { role: "lead", zone: null, state: "idle" });

  // Isolated zone with no coord MUST NOT escalate to general @lead!
  const isoFallback = standIn(hub, "sec.sub");
  assert.equal(isoFallback.name, null);
  assert.equal(isoFallback.human, true);
  assert.equal(isoFallback.isolated, "sec");

  // Isolated subzone WITH parent isolated coord escalates inside boundary only
  person(hub, "sec-c", { zone: "sec", role: "coord", state: "idle" });
  await hub.do("agent.join", { words: ["@sec-c", "sec/coord"], options: {} }, user);
  assert.equal(standIn(hub, "sec.sub").name, "sec-c");

  // Pause @lead -> leaderless mode: standIn returns { name: null, human: true }
  hub.tables.session.set("lead-a", { state: "held" });
  const topFallback = standIn(hub, "core");
  assert.equal(topFallback.name, null);
  assert.equal(topFallback.human, true);

  // Coalesced human notice: two escalations produce ONE open notice with count = 2 and ONE event
  const n1 = escalateLeaderless(hub, "core", { kind: "escalation", why: "blocked 1" });
  const n2 = escalateLeaderless(hub, "core", { kind: "escalation", why: "blocked 2" });
  assert.equal(n1.coalesced, false);
  assert.equal(n2.coalesced, true);
  assert.equal(n2.count, 2);
  assert.equal(hub.tables.notice.count("zone='core' AND cause='*:escalation'"), 1);
  assert.equal(hub.events.all("WHERE kind = 'zone.leaderless'").length, 1);

  // Ready tasks still work without @lead
  const w = person(hub, "builder", { zone: "core", role: "build" });
  const task = addTask(hub, { id: "t-free", zone: "core", title: "Works leaderless", kind: "build" }, "user");
  hub.modules.task.move(hub, task.id, "doing", w.name, { owner: w.name });
  hub.modules.task.move(hub, task.id, "done", w.name);
  assert.equal(hub.tables.task.get(task.id).state, "done");

  // Immediate gone escalation on session.closed (no 10m wait)
  person(hub, "sec-c2", { zone: "sec.sub", role: "coord", state: "idle" });
  await hub.do("agent.join", { words: ["@sec-c2", "sec.sub/coord"], options: {} }, user);
  hub.tables.session.set("sec-c2", { state: "closed", ended: hub.now() });
  hub.emit("session.closed", { ref: "session/sec-c2", zone: "sec.sub", by: "hub", data: { who: "sec-c2" } });
  assert.equal(hub.tables.zone.get("sec.sub").acting?.kind, "gone");
  assert.equal(hub.tables.zone.get("sec.sub").acting?.by, "sec-c");
  assert.equal(standIn(hub, "sec.sub").name, "sec-c");
});

test("S123 #36633 pure leaderless board raises localized To read notice and coalesces; gone lead uses gone-lead copy", async t => {
  const hub = kernel(t);
  openZone(hub, "core", { title: "地图" }, "user");
  hub.setTo("userLanguage", "zh");

  // Never had a lead -> raises coalesced To read notice (S123) in user's language with guidance
  const first = escalateLeaderless(hub, "core", { kind: "leaderless-mail", why: "no lead 1" });
  assert.equal(first.coalesced, false);
  assert.equal(first.count, 1);
  const second = escalateLeaderless(hub, "core", { kind: "leaderless-mail", why: "no lead 2" });
  assert.equal(second.coalesced, true);
  assert.equal(second.count, 2);
  const n1 = hub.tables.notice.first("WHERE cause='*:leaderless-mail'");
  assert.ok(n1, "leaderless notice raised even when no lead ever started");
  assert.equal(n1.source, "leaderless/*");
  assert.equal(n1.form, "read", "must be under To read, not To decide");
  assert.match(n1.title, /没有活跃协调员或总管/);
  assert.match(n1.why, /swarm agent start --role lead/);
  assert.match(n1.why, /不处理|继续运行/);
  assert.equal(hub.events.all("WHERE kind = 'zone.leaderless'").length, 1);

  // Settle first notice, then test a board where a lead existed and is now paused
  hub.modules.human.settle(hub, "leaderless/*", "reset");
  person(hub, "lead-1", { role: "lead", zone: null, state: "held" });
  const gone = escalateLeaderless(hub, "core", { kind: "leaderless-mail", why: "lead paused" });
  assert.equal(gone.coalesced, false);
  const n2 = hub.tables.notice.first("WHERE cause='*:leaderless-mail' AND state='open'");
  assert.ok(n2, "gone-lead notice raised");
  assert.equal(n2.form, "read", "must be under To read, not To decide");
  assert.match(n2.title, /总管已不在岗/);
  assert.match(n2.why, /swarm agent start --role lead/);
  assert.match(n2.why, /不处理|继续运行/);
});
