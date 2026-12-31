import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { test } from "node:test";
import zlib from "node:zlib";
import { kernel, person, testOffers } from "./kernel.mjs";
import { webDoor } from "../core/door.mjs";
import { handler } from "../core/http.mjs";
import { paired } from "./paired.mjs";
import pkg from "../package.json" with { type: "json" };
import { signIn } from "./login.mjs";
import { read } from "../core/access.mjs";
import { closeWindows, through } from "../core/rights.mjs";
import { openZone } from "../modules/zone.mjs";
import { post } from "../modules/message.mjs";
import { addTask } from "../modules/task.mjs";

/** The same numbers every time, so that a fault can be found again. */
const chance = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const HOUR = 3_600_000, WORDS = "index search archive reader writer parser border margin window letter number folder report result answer question signal memory picture chapter version branch column record".split(" ");

/** Every task that an answer speaks of. */
function spokenOf({ tasks, sessions, messages, events, notices }) {
  const task = id => id && "task/" + id;
  return [...tasks.flatMap(t => [task(t.parent), ...t.needs.map(task)]), ...sessions.map(s => task(s.task)), ...(notices ?? []).flatMap(n => [...n.about.filter(ref => ref.startsWith("task/")), ...n.blocks.tasks.map(task)]),
    ...messages.flatMap(m => [task(m.task), ...m.to.filter(to => /^T\d+$/.test(to)).map(task)]), ...events.map(e => e.ref).filter(ref => ref?.startsWith("task/"))].filter(Boolean);
}

test("the first answer brings what is unfinished, the most pressing first, counts the rest and names whatever it speaks of", t => {
  const hub = kernel(t), now = Math.floor(1_798_700_000_000 / HOUR) * HOUR + 20 * 60_000;
  hub.now = () => now;
  const add = (id, more) => addTask(hub, { id, title: "Do " + id, zone: "core", kind: "build", ...more }, "user");
  add("ask", { kind: "request", state: "doing" });
  add("old", { state: "done" });
  add("late", { priority: 3, parent: "ask" });
  add("next", { priority: 1, needs: ["old", "late"].map(needs => ({ needs })), parent: "ask" });
  add("gone", { state: "dropped" });
  hub.store.run("UPDATE task SET finished = ? WHERE id = 'old'", now - 2 * HOUR);
  post(hub, { from: person(hub, "ann", { task: "old" }), to: ["@T2"], text: "It is ready." });
  const boot = hub.read("boot"), { counts, names } = boot;
  assert.deepEqual(boot.tasks.map(t => t.id), ["next", "ask", "late"]);
  assert.deepEqual([names["task/old"].title, names["task/old"].state, names["zone/core"] !== undefined], ["Do old", "done", true]);
  assert.deepEqual(counts.tasks, { open: 2, done: 1, dropped: 1, waiting: counts.tasks.waiting, ready: counts.tasks.ready });
  assert.deepEqual([counts.hours.length, counts.hours.at(-3), counts.hours.at(-1)], [24, 1, 0], "two hours ago stands two places before the present hour");
  assert.deepEqual(hub.read("names", { refs: "task/T2,task/late,task/nobody,session/ann,session/nobody,zone/core" }), {
    "task/T2": names["task/old"],
    "task/late": { id: "late", n: 3, title: "Do late", zh: undefined, state: boot.tasks[2].state, held: undefined },
    "session/ann": { name: "ann", role: "build", state: "idle", model: "astra", zone: "core" },
    "zone/core": { title: "core", zh: null, parent: null }
  });
});

test("the list of finished tasks begins with the last one and goes on page by page", t => {
  const hub = kernel(t), ids = Array.from({ length: 7 }, (_, i) => "t" + i);
  for (const id of ids) addTask(hub, { id, title: id, zone: "core", kind: "build", state: "done" }, "user");
  hub.store.run("UPDATE task SET finished = 1000 - (number % 3)");
  const seen = [];
  for (let page; ;) {
    const result = hub.read("tasks", { state: "done,dropped", limit: 3, page });
    seen.push(...result.rows.map(t => [t.finished, t.n]));
    if (!result.page) break;
    page = result.page;
  }
  assert.equal(seen.length, 7);
  assert.deepEqual(seen, seen.toSorted((a, b) => b[0] - a[0] || b[1] - a[1]));
});

test("with a hundred thousand tasks, 500 open questions and names of every length the first answer stays below 150 KB", t => {
  const hub = kernel(t), rnd = chance(2027), now = hub.now(), ALL = 100_000, OPEN = 1_400;
  const title = () => Array.from({ length: 3 + Math.floor(rnd() * 9) }, () => WORDS[Math.floor(rnd() * WORDS.length)] + (rnd() < 0.3 ? Math.floor(rnd() * 900) : "")).join(" ");
  hub.tx(() => { for (let n = 1; n <= ALL; n++) {
    const isOpen = n > ALL - OPEN, at = now - (ALL - n) * 9000;
    hub.store.run("INSERT INTO task (id, number, zone, kind, title, state, priority, size, owner, parent, created, changed, finished) VALUES (?, ?, ?, 'build', ?, ?, ?, ?, ?, ?, ?, ?, ?)", "job-" + n, n, "zone-" + (n % 12), title(), isOpen ? ["waiting", "ready", "doing", "verify"][n % 4] : "done", n % 4, "SML"[n % 3], isOpen && n % 4 === 2 ? "worker-" + n : null, n % 7 ? "job-" + (n - (n % 7)) : null, at, at + 5000, isOpen ? null : at + 5000);
    if (isOpen) for (let i = 0; i < n % 5; i++) hub.store.run("INSERT OR IGNORE INTO edge (task, needs) VALUES (?, ?)", "job-" + n, "job-" + (n - 1 - Math.floor(rnd() * 3000)));
  } });
  person(hub, "asker", { role: "lead" });
  const open = Array.from({ length: 500 }, (_, i) => ({ id: "ask-" + i, form: "decide", title: title(), about: ["task/job-" + (ALL - 2 * i)], blocks: { tasks: [] }, at: now }));
  hub.reads.set("notices", { right: "see", run: (_hub, { limit }) => ({ rows: open.slice(0, limit), total: open.length }) });
  const began = performance.now(), boot = hub.read("boot"), took = performance.now() - began, text = JSON.stringify(boot), size = zlib.brotliCompressSync(text, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }).length;
  t.diagnostic(`${Math.round(text.length / 1000)} KB, ${Math.round(size / 1000)} KB compressed, ${Math.round(took)} ms`);
  assert.equal(boot.tasks.length, 1000);
  assert.equal(boot.notices.length, 100);
  assert.equal(boot.counts.notices, 500);
  assert.ok(boot.tasks.every((t, i) => !i || t.p >= boot.tasks[i - 1].p));
  assert.equal(boot.counts.tasks.open, OPEN);
  assert.equal(boot.counts.tasks.done, ALL - OPEN);
  assert.ok(Object.keys(boot.names).filter(ref => ref.startsWith("task/")).length <= 200);
  const rows = new Set(boot.tasks.map(t => "task/" + t.id));
  assert.deepEqual(spokenOf(boot).filter(ref => !rows.has(ref) && !boot.names[ref]), []);
  assert.ok(size < 150_000, size + " bytes");
});

test("W13: page counts use committed zone totals, with 24 buckets that move on reopen or a chapter cut", t => {
  const hub = kernel(t), { store } = hub, now = Math.floor(hub.now()/HOUR)*HOUR;
  openZone(hub, "core");
  openZone(hub, "core.api");
  openZone(hub, "elsewhere");
  hub.tables.task.add({ id: "x", zone: "core.api", number: 1, kind: "build", state: "done",
    created: now-4*HOUR, changed: now, finished: now-2*HOUR });
  const item = { at: now, zone: "core.api", machine: "mini", sender: "worker", to: ["lead"], kind: "question", state: "open" };
  const first = hub.tables.message.add(item);
  hub.tables.message.add({ ...item, kind: "notice" });
  hub.tables.message.add({ ...item, zone: "elsewhere" });
  const scans = [];
  const all = store.all.bind(store);
  store.all = (sql,...args) => {
    if (/count\(\*\).* FROM (task|message|session|artifact)\b/i.test(sql)) scans.push(sql);
    return all(sql,...args);
  };
  const counts = hub.read("counts", { zone: "core" });
  assert.deepEqual([counts.tasks.done, counts.hours.at(-3), counts.messages, counts.questions], [1,1,1,1]);
  assert.deepEqual(scans, []);
  const plan = store.all("EXPLAIN QUERY PLAN SELECT sum(n) FROM board_count WHERE era='' AND item='hours' AND bucket>=100");
  assert.match(plan[0].detail, /SEARCH .*bucket/);
  store.run("UPDATE task SET state='ready',finished=null WHERE id='x'");
  store.run("UPDATE message SET answered=? WHERE id=?",now,first);
  const again = hub.read("counts", { zone: "core" });
  assert.deepEqual([again.tasks.open,again.hours.at(-3),again.questions], [1,0,0]);
  store.run("INSERT INTO period(name,start,end) VALUES ('past',?,?)",now-48*HOUR,now);
  store.run("UPDATE task SET state='done',era='past',finished=? WHERE id='x'",now-2*HOUR);
  assert.equal(hub.read("counts",{ period:"past" }).hours[23],1);
  assert.equal(hub.read("counts").tasks.done,undefined);
  store.run("DELETE FROM message WHERE id=?",first);
  assert.equal(hub.read("counts", { machine: "mini", zone: "core" }).messages,0);
});

test("W13: a counts window sees held and replaced mail exactly as the mail list does", t => {
  const hub = kernel(t), { store } = hub;
  t.after(() => closeWindows(hub));
  openZone(hub, "docs");
  openZone(hub, "hidden");
  hub.tables.person.add({ id: "reader", salt: "salt", at: 1 });
  hub.tables.granted.add({ person: "reader", zone: "docs", level: 1, at: 1, by: "user" });
  const who = { name: "reader", person: "reader", trust: "member" };
  const msg = { kind: "question", state: "done", sender: "user", zone: "docs", to: ["team"], at: 1 };
  const add = change => hub.tables.message.add({ ...msg,...change });
  const first = add({});
  add({ state: "held" });
  add({ zone: "hidden" });
  const outside = add({ zone: "hidden", to: ["reader"] });
  hub.tables.receipt.add({ message: outside, reader: "reader" });
  const replacement = add({ replaces: first, kind: "note" });
  const window = through(hub,who);
  function check() {
    const got = read(hub,"counts",{},who);
    const visible = window.store.all("SELECT kind FROM message");
    assert.equal(got.messages,visible.length);
    assert.equal(got.questions,visible.filter(r => r.kind === "question" && r.state === "open" && r.answered == null).length);
  }
  check();
  store.run("DELETE FROM message WHERE id=?",replacement);
  check();
  store.run("UPDATE message SET state='held' WHERE id=?",first);
  check();
});

test("a member's first answer brings the notices of his zones and none of another one", t => {
  const hub = kernel(t);
  t.after(() => closeWindows(hub));
  openZone(hub, "docs");
  openZone(hub, "hidden");
  hub.tables.person.add({ id: "reader", salt: "salt", at: 1 });
  hub.tables.granted.add({ person: "reader", zone: "docs", level: 3, at: 1, by: "user" });
  for (const zone of ["docs", "hidden"]) hub.modules.human.raise(hub, { type: "question", zone, to: "reader", title: "Which license for " + zone + "?", why: "It ships.", options: ["mit|MIT", "own|None"], recommend: "mit", because: "usual", silence: "wait" }, { name: "hub", role: "hub" });
  assert.deepEqual(read(hub, "boot", {}, { name: "reader", person: "reader", trust: "member" }).notices.map(n => n.title), ["Which license for docs?"]);
});

test("W1 optional board heading and description are bounded public settings, not a zone override", async t => {
  const hub = kernel(t);
  openZone(hub, "pier");
  const set = (name, value, zone) => hub.do("set", { args: { name, ...(value !== undefined && { value }), ...(zone && { zone }) } });
  for (const [name, length] of [["boardTitle", 60], ["boardDescription", 160]]) {
    assert.ok(!(name in hub.read("boot")));
    const line = "港".repeat(length);
    await set(name, line);
    assert.equal(hub.read("boot")[name], line);
    await assert.rejects(set(name, line + "外"), { code: "usage" });
    await assert.rejects(set(name, "Two\nlines"), { code: "usage" });
    await assert.rejects(set(name, "Pier", "pier"), { code: "usage" });
    assert.equal(hub.read("boot")[name], line);
    await set(name, undefined);
    assert.ok(!(name in hub.read("boot")));
  }
});

test("W3 an answer travels packed as the reader takes it, and says the same", async t => {
  const hub = kernel(t);
  for (let n = 0; n < 40; n++) addTask(hub, { id: "job-" + n, title: "Read the archive of the year before the last one, part " + n, zone: "core", kind: "build" }, "user");
  const server = http.createServer(webDoor(hub, handler(hub), { pages: true }));
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(async () => { const closed = once(server, "close"); server.close(); server.closeAllConnections(); await closed; });
  const origin = "http://127.0.0.1:" + server.address().port, cookie = await signIn(hub, origin);
  const ask = async (path, takes) => { const [response] = await once(http.get(origin + path, { headers: { cookie, "accept-encoding": takes } }), "response"), parts = []; for await (const part of response) parts.push(part); return { how: response.headers["content-encoding"], body: Buffer.concat(parts) }; };
  const blocked = t.mock.method(zlib, "brotliCompressSync");
  const [plain, br, gzip, small] = await Promise.all([ask("/api/tasks", "identity"), ask("/api/tasks", "gzip, br"), ask("/api/tasks", "gzip"), ask("/api/names?refs=task/T1", "gzip, br")]);
  assert.equal(blocked.mock.callCount(), 0);
  assert.deepEqual([plain, br, gzip, small].map(({ how }) => how), [undefined, "br", "gzip", undefined]);
  assert.deepEqual([zlib.brotliDecompressSync(br.body), zlib.gunzipSync(gzip.body)].map(String), [String(plain.body), String(plain.body)]);
  assert.ok(br.body.length < plain.body.length / 4 && gzip.body.length < plain.body.length / 4, [plain, br, gzip].map(({ body }) => body.length).join(" "));
});

test("W1 the first answer counts only visible notices, halts, pending posts and unresolved trouble", t => {
  const hub = kernel(t);
  for (const zone of ["docs", "other"]) {
    openZone(hub, zone, {}, "user");
    hub.modules.human.halt(hub, "zone/" + zone, { why: "Pause " + zone });
    hub.modules.human.raise(hub, { type: "question", title: "Question for " + zone, zone });
    const session = "writer-" + zone;
    person(hub, session, { zone });
    hub.tables.post.add({ session, zone, role: "build", state: "asked", since: hub.now() });
  }
  const boot = hub.read("boot");
  assert.equal(boot.version, pkg.version);
  assert.deepEqual([boot.counts.halts, boot.counts.notices, boot.counts.joining, boot.counts.troubles], [2, 2, 2, 0]);
  hub.tables.person.add({ id: "reader", title: "Reader", at: 1, salt: "sample" });
  hub.tables.granted.add({ person: "reader", zone: "docs", level: 3, by: "user", at: 1 });
  const viewer = read(hub, "boot", {}, { name: "reader", person: "reader", trust: "member" });
  assert.deepEqual(viewer.halts.map(h => h.scope), ["zone/docs"]);
  assert.deepEqual([viewer.counts.halts, viewer.counts.notices, viewer.counts.joining], [1, 1, 1]);
});

test("W1 a linked board names both machines before the first sample and dates disconnected rows", async t => {
  const { a } = await paired(t);
  const open = a.read("boot");
  assert.deepEqual(open.machines.map(m => m.id).sort(), ["a", "b"]);
  assert.equal(open.zones.find(z => z.id === "pzone").asOf, undefined);
  const offline = t.mock.method(a.peer, "ids", () => []);
  const cut = a.read("boot");
  assert.equal(cut.machines.find(m => m.id === "b").online, false);
  const at = Math.floor(a.store.value("SELECT at FROM head WHERE name='b'") / 1000);
  assert.equal(cut.zones.find(z => z.id === "pzone").asOf, at);
  assert.equal(cut.zones.find(z => z.id === "core").asOf, undefined);
  offline.mock.restore();
  assert.equal(a.read("boot").zones.find(z => z.id === "pzone").asOf, undefined);
});

test("the first answer names the machines as they report themselves, also where no load was sampled", async t => {
  const hub = kernel(t);
  await testOffers(hub);
  const [machine, ...others] = hub.read("boot").machines;
  assert.equal(others.length, 0);
  assert.deepEqual([machine.id, machine.cores, machine.memory, machine.free], ["here", 8, 32, 30]);
  assert.equal(hub.store.value("SELECT count(*) FROM sample"), 0);
});

test("S6-04 the machine of somebody who was cut off is gone from the page, whatever it last said of itself", async t => {
  const hub = kernel(t);
  await testOffers(hub);
  const own = hub.tables.resource.get("here");
  hub.tables.person.add({ id: "mara", title: "Mara", state: "open", by: "user", at: 1, salt: "s" });
  hub.tables.device.add({ id: "mara.laptop", person: "mara", kind: "node", pin: "p", state: "open", at: 1 });
  hub.tables.resource.add({ ...own, id: "mara.laptop", node: "mara.laptop" });
  assert.deepEqual(hub.read("boot").machines.map(one => one.id).sort(), ["here", "mara.laptop"]);
  hub.tables.device.set("mara.laptop", { state: "cut" });
  assert.deepEqual(hub.read("boot").machines.map(one => one.id), ["here"]);
});

test("P10 boot and counts agree on task machine totals before and after a worker claims work", t => {
  const hub = kernel(t);
  openZone(hub, "alpha");
  hub.store.run("UPDATE zone SET home='main' WHERE id='alpha'");
  addTask(hub, { id: "alpha-1", title: "Ready task", zone: "alpha", kind: "build", state: "ready", machine: "main" }, "user");
  const before = hub.read("boot", { machine: "main" });
  assert.deepEqual([before.tasks.length, before.counts.tasks.open, before.zones.reduce((n, z) => n + z.own.open, 0)], [0, 0, 0]);
  const worker = person(hub, "wmain", { zone: "alpha", machine: "main" });
  hub.tables.task.set("alpha-1", { owner: worker.name, state: "doing", machine: "main" });
  const after = hub.read("boot", { machine: "main" });
  assert.deepEqual([after.tasks.length, after.counts.tasks.open, after.zones.find(z => z.id === "alpha")?.own.open], [1, 1, 1]);
});

test("A7 boot.names includes closed sessions and enforces the 200-name cap by deferring excess rows without dangling refs", async t => {
  const hub = kernel(t), now = hub.now();
  t.after(() => closeWindows(hub));
  openZone(hub, "core");
  openZone(hub, "secret", { isolated: true });
  hub.tables.person.add({ id: "reader", title: "Reader", salt: "salt", at: now });
  hub.tables.granted.add({ person: "reader", zone: "core", level: 2, by: "user", at: now });
  // Closed session referenced by a closed-chapter event and an isolated session.
  person(hub, "lead-old", { role: "lead", zone: "core", state: "closed", ended: now - 1000 });
  person(hub, "sec-ag", { role: "build", zone: "secret", state: "closed", ended: now - 1000 });
  hub.emit("session.closed", { ref: "session/lead-old", zone: "core", by: "hub" });
  await hub.do("chapter.close", { args: { name: "past" } });
  const pastBoot = hub.read("boot", { period: "past" });
  assert.equal(pastBoot.names["session/lead-old"]?.state, "closed");
  assert.equal(pastBoot.names["session/lead-old"]?.role, "lead");
  // Restricted member cannot see isolated session via boot.names or page.names.
  const member = { name: "reader", person: "reader", trust: "member" };
  assert.deepEqual(read(hub, "names", { refs: "session/sec-ag,zone/secret,zone/core" }, member), {
    "zone/core": { title: "core", zh: null, parent: null }
  });
  // Saturate beyond 200 distinct external references: cap stays <= 200 and zero kept rows dangle.
  hub.tx(() => {
    for (let i = 1; i <= 260; i++) {
      const s = "closed-" + i;
      hub.tables.session.add({ name: s, role: "build", zone: "core", state: "closed", model: "astra", since: now - 2000, ended: now - 1000, machine: "here" });
      addTask(hub, { id: "done-" + i, title: "Done " + i, zone: "core", kind: "build", state: "done" }, "user");
      addTask(hub, { id: "open-" + i, title: "Open " + i, zone: "core", kind: "build", state: "doing", owner: s, parent: "done-" + i }, "user");
    }
  });
  const saturated = hub.read("boot");
  assert.ok(Object.keys(saturated.names).length <= 200, "names length " + Object.keys(saturated.names).length);
  assert.equal(saturated.counts.tasks.open, 260);
  assert.equal(saturated.counts.tasks.done, 260);
  const present = new Set([
    ...Object.keys(saturated.names),
    ...saturated.tasks.map(x => "task/" + x.id),
    ...saturated.sessions.map(x => "session/" + x.name),
    ...saturated.zones.map(x => "zone/" + x.id),
    ...saturated.messages.map(x => "message/" + x.id)
  ]);
  const missing = [];
  for (const task of saturated.tasks) {
    if (task.owner && !present.has("session/" + task.owner)) missing.push("session/" + task.owner);
    if (task.parent && !present.has("task/" + task.parent)) missing.push("task/" + task.parent);
  }
  for (const sess of saturated.sessions) {
    if (sess.task && !present.has("task/" + sess.task)) missing.push("task/" + sess.task);
  }
  assert.deepEqual(missing, []);
});
