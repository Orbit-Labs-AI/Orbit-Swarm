import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CODE } from "../core/paths.mjs";
import { kernel, person } from "./kernel.mjs";
import { addTask } from "../modules/task.mjs";
import { keep } from "../modules/context.mjs";
import { below, boundaryOf, chain, limits, openZone, sums } from "../modules/zone.mjs";
import { zoneFilter, scope } from "../modules/view.mjs";
import {
  BUILTIN_ROLES, baseRole, chiefRoleOf, leavingRight, lineage,
  members, postReach, postRight, posts, predecessors, rightFromPosts, roleLevel, roleRight
} from "../modules/post.mjs";

function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000);
}

function insertPost(hub, { session, zone, role, state = "held", since = 100, until = null, chiefRole } = {}) {
  const cr = chiefRole !== undefined ? chiefRole : chiefRoleOf(hub, role);
  hub.store.run(
    'INSERT INTO post(session,zone,role,state,since,chiefRole,until,"by") VALUES (?,?,?,?,?,?,?,?)',
    session, zone, role, state, since, cr, until, "user"
  );
}

test("D4 a change of machine, chapter or visibility replaces the previous contribution", t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  const task = addTask(h, { id: "core-job", zone: "core", title: "Job", owner: "worker", machine: "mini" }, "user");
  const entry = h.tables.artifact.add({ zone: "core", machine: "mini", at: 1, kind: "report", bytes: 17, beside: 2, stale: "edited" });
  const own = (machine, period) => sums(h, ["core"], { machine, period }).get("core").own;
  assert.deepEqual(own("mini"), { agents: 0, open: 1, done: 0, files: 1, bytes: 17, beside: 2, stale: 1 });
  h.tables.task.set(task.id, { machine: "here", state: "done", era: "past" });
  h.tables.artifact.set(entry, { bytes: 9, beside: 0, stale: null, era: "past" });
  assert.equal(own("mini").open, 0);
  assert.equal(own("mini", "past").bytes, 9);
  assert.equal(own("here", "past").done, 1);
  h.tables.artifact.drop(entry);
  h.tables.task.drop(task.id);
  assert.equal(own("mini", "past").files, 0);
  assert.equal(own("here", "past").done, 0);
  const plan = h.store.all("EXPLAIN QUERY PLAN SELECT sum(done) FROM zone_total WHERE era=? AND zone=?", "", "core");
  assert.match(plan.map(r => r.detail).join(" "), /SEARCH zone_total/);
});

test("D4.1 bounded tree: chain, below skips ASCII siblings and uses SEARCH index plan, depth/sibling limits enforce", async t => {
  const h = kernel(t);
  assert.deepEqual(chain(""), []);
  assert.deepEqual(chain("core"), ["core"]);
  assert.deepEqual(chain("core.ui.forms"), ["core", "core.ui", "core.ui.forms"]);

  const names = ["core", "core.ui", "core.ui.forms", "core-x", "core0", "corea", "docs"];
  for (const id of names) openZone(h, id, { title: id }, "user");
  // Insert a synthetic underscore sibling directly to test ASCII 95 exclusion in SQL too.
  h.store.run("INSERT INTO zone(id,title,opened) VALUES ('core_x','core_x',1)");

  const { sql, values } = below("id", "core");
  const matched = h.store.all(`SELECT id FROM zone WHERE ${sql} ORDER BY id`, ...values).map(r => r.id);
  assert.deepEqual(matched, ["core", "core.ui", "core.ui.forms"]);
  assert.deepEqual(
    h.store.all("SELECT id FROM zone ORDER BY id").map(r => r.id).filter(zoneFilter(h, "core")),
    ["core", "core.ui", "core.ui.forms"]
  );

  // Verify SQLite chooses SEARCH (not full SCAN) on indexed zone primary key and task index.
  const zonePlan = h.store.all(`EXPLAIN QUERY PLAN SELECT id FROM zone WHERE ${sql}`, ...values)
    .map(r => r.detail).join(" | ");
  assert.match(zonePlan, /SEARCH/i, `expected SEARCH on zone PK, got: ${zonePlan}`);
  assert.doesNotMatch(zonePlan, /SCAN/i, `unexpected SCAN on zone PK: ${zonePlan}`);

  // Also test on indexed task(zone) table with 200 rows.
  h.store.exec("CREATE INDEX IF NOT EXISTS task_zone_test ON task(zone)");
  for (let i = 0; i < 60; i++) addTask(h, { id: "t-core-" + i, zone: i % 2 ? "core.ui" : "core-x", title: "x" }, "user");
  const tRange = below("zone", "core");
  const taskPlan = h.store.all(`EXPLAIN QUERY PLAN SELECT id FROM task WHERE ${tRange.sql}`, ...tRange.values)
    .map(r => r.detail).join(" | ");
  assert.match(taskPlan, /SEARCH/i, `expected SEARCH on task_zone, got: ${taskPlan}`);

  // Depth limit (default 6) and open sibling limit (default 12).
  for (const id of ["core.ui.forms.rows", "core.ui.forms.rows.cells", "core.ui.forms.rows.cells.aa"]) openZone(h, id, {}, "user");
  assert.throws(() => openZone(h, "core.ui.forms.rows.cells.aa.bb", {}, "user"), /7 levels deep and 6 are allowed/);
  h.setTo("zoneParts", 2);
  openZone(h, "core.api", {}, "user");
  assert.throws(() => openZone(h, "core.extra", {}, "user"), /already has 2 open child zones/);

  // scope() uses bounded range predicate.
  const scoped = scope("tasks", { zone: "core" });
  assert.ok(scoped.where.join(" ").includes("zone >= ? AND zone < ?"));
});

test("D4.2 limits narrow downwards and child of isolated zone forces isolated=1", t => {
  const h = kernel(t);
  openZone(h, "core", { most: 4 }, "user");
  openZone(h, "core.ui", { most: 9 }, "user");
  openZone(h, "core.ui.forms", { most: 2 }, "user");
  assert.deepEqual(limits(h, "core"), { limit: 4, by: "core", isolated: false, isolatedBy: null });
  assert.deepEqual(limits(h, "core.ui"), { limit: 4, by: "core", isolated: false, isolatedBy: null });
  assert.deepEqual(limits(h, "core.ui.forms"), { limit: 2, by: "core.ui.forms", isolated: false, isolatedBy: null });

  openZone(h, "sec", { isolated: true, most: 5 }, "user");
  openZone(h, "sec.keys", {}, "user");
  assert.equal(h.tables.zone.get("sec.keys").isolated, 1);
  assert.deepEqual(limits(h, "sec.keys"), { limit: 5, by: "sec", isolated: true, isolatedBy: "sec" });
  assert.equal(boundaryOf(h, "sec.keys"), "sec.keys");
  assert.throws(() => openZone(h, "sec.keys", { isolated: false }, "user"), /stays isolated/);
});

test("D4.3 + M1 sums roll up additive counts, deduplicate multi-post agents and hide invisible children", t => {
  const h = kernel(t);
  for (const [id, opts] of [["core", {}], ["core.parser", {}], ["core.index", {}], ["core.secret", { isolated: true }]])
    openZone(h, id, opts, "user");

  addTask(h, { id: "t1", zone: "core", title: "root open" }, "user");
  addTask(h, { id: "t2", zone: "core.parser", title: "p open" }, "user");
  addTask(h, { id: "t3", zone: "core.parser", title: "p done", state: "done" }, "user");
  addTask(h, { id: "t4", zone: "core.index", title: "i open" }, "user");
  addTask(h, { id: "t5", zone: "core.secret", title: "hidden open" }, "user");
  keep(h, { title: "doc1", url: "https://example.org/1", zone: "core.parser" }, "user");
  keep(h, { title: "doc2", url: "https://example.org/2", zone: "core.secret" }, "user");

  // One tester holds posts in BOTH core.parser and core.index; must count ONCE in core.all.agents.
  person(h, "cora", { zone: "core.parser", role: "verify" });
  insertPost(h, { session: "cora", zone: "core.parser", role: "verify" });
  insertPost(h, { session: "cora", zone: "core.index", role: "verify" });
  person(h, "ada", { zone: "core.parser", role: "build" });
  insertPost(h, { session: "ada", zone: "core.parser", role: "build" });
  person(h, "spy", { zone: "core.secret", role: "build" });
  insertPost(h, { session: "spy", zone: "core.secret", role: "build" });

  // Window WITHOUT core.secret: hidden child contributes NOTHING to core.all.
  const restricted = sums(h, ["core", "core.parser", "core.index"]);
  assert.equal(restricted.get("core.parser").own.agents, 2);
  assert.equal(restricted.get("core.index").own.agents, 1);
  assert.equal(restricted.get("core").own.agents, 0);
  assert.equal(restricted.get("core").all.agents, 2, "cora counted once across siblings, spy excluded");
  assert.equal(restricted.get("core").all.open, 3, "hidden task excluded");
  assert.equal(restricted.get("core").all.done, 1);
  assert.equal(restricted.get("core").all.files, 1, "hidden file excluded");

  // Window WITH core.secret: now spy + hidden task/file appear.
  const full = sums(h, ["core", "core.parser", "core.index", "core.secret"]);
  assert.equal(full.get("core").all.agents, 3);
  assert.equal(full.get("core").all.open, 4);
  assert.equal(full.get("core").all.files, 2);
});

test("D4 random property test: below() matches naive prefix semantics across 200 generated paths", t => {
  const h = kernel(t), rand = seeded(20261231);
  const segs = ["a", "a0", "a-b", "core", "core-x", "core0", "corea", "ui", "z9"];
  const all = new Set();
  for (let i = 0; i < 200; i++) {
    const depth = 1 + Math.floor(rand() * 4);
    const id = Array.from({ length: depth }, () => segs[Math.floor(rand() * segs.length)]).join(".");
    all.add(id);
  }
  const sorted = [...all].sort();
  for (const id of sorted) h.store.run("INSERT OR IGNORE INTO zone(id,title,opened) VALUES (?,?,1)", id, id);
  for (const target of sorted.slice(0, 40)) {
    const { sql, values } = below("id", target);
    const got = h.store.all(`SELECT id FROM zone WHERE ${sql} ORDER BY id`, ...values).map(r => r.id);
    const expected = sorted.filter(id => id === target || id.startsWith(target + "."));
    assert.deepEqual(got, expected, target);
  }
});

test("14.3 all ten built-in role types exist, match schema, and base chains enforce ceiling <= 5 steps", t => {
  const h = kernel(t);
  const dir = path.join(CODE, "types", "role");
  const files = fs.readdirSync(dir).filter(f => f.endsWith(".json")).sort();
  assert.deepEqual(files, [...BUILTIN_ROLES].sort().map(id => id + ".json"));
  for (const id of BUILTIN_ROLES) {
    const def = JSON.parse(fs.readFileSync(path.join(dir, id + ".json"), "utf8"));
    assert.equal(def.board, "role");
    assert.equal(def.id, id);
    assert.ok(def.format === undefined || def.format === 1);
    assert.ok(def.title && def.zh && def.about && def.differs);
    assert.deepEqual(def.fields, {});
    assert.deepEqual(def.rules, {});
  }
  assert.ok(fs.existsSync(path.join(CODE, "guide", "reader.md")));

  // Built-in right levels and leadership classification.
  assert.equal(roleLevel(h, "lead"), 4);
  assert.equal(roleLevel(h, "coord"), 4);
  assert.equal(roleLevel(h, "build"), 3);
  assert.equal(roleLevel(h, "verify"), 3);
  assert.equal(roleLevel(h, "reader"), 1);
  assert.equal(roleLevel(h, "unknown-role"), 0);
  assert.equal(roleRight(h, "verify"), "work");
  assert.equal(roleRight(h, "reader"), "see");
  assert.equal(roleRight(h, "unknown-role"), "none");
  assert.equal(chiefRoleOf(h, "lead"), "lead");
  assert.equal(chiefRoleOf(h, "coord"), "coord");
  assert.equal(chiefRoleOf(h, "verify"), null);

  // Derived role chains: <= 5 steps allowed; > 5 steps or cycle fails closed to 0.
  const custom = {
    auditor: { base: "verify" },
    chief2: { base: "coord" },
    step1: { base: "build" },
    step2: { base: "step1" },
    step3: { base: "step2" },
    step4: { base: "step3" },
    step5: { base: "step4" },
    step6: { base: "step5" },
    loopA: { base: "loopB" },
    loopB: { base: "loopA" }
  };
  const lookup = id => custom[id];
  assert.equal(baseRole(h, "auditor", lookup), "verify");
  assert.equal(roleLevel(h, "auditor", lookup), 3);
  assert.equal(chiefRoleOf(h, "chief2", lookup), "coord");
  assert.equal(roleLevel(h, "chief2", lookup), 4);
  assert.equal(baseRole(h, "step5", lookup), "build");
  assert.equal(baseRole(h, "step6", lookup), null, "depth > 5 fails closed");
  assert.equal(roleLevel(h, "step6", lookup), 0);
  assert.equal(baseRole(h, "loopA", lookup), null, "cycle fails closed");
  assert.equal(roleLevel(h, "loopA", lookup), 0);
});

test("post_one_chief prevents two active coordinators or derived chiefs in one zone", t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  for (const name of ["c1", "c2"]) person(h, name, { zone: "core", role: "coord" });
  insertPost(h, { session: "c1", zone: "core", role: "coord", chiefRole: "coord" });
  assert.throws(
    () => insertPost(h, { session: "c2", zone: "core", role: "sub-coord", chiefRole: "coord" }),
    /UNIQUE/i
  );
  // Ended chief does not block a new chief.
  h.store.run("UPDATE post SET state = 'ended', ended = 200 WHERE session = 'c1' AND zone = 'core'");
  insertPost(h, { session: "c2", zone: "core", role: "sub-coord", chiefRole: "coord" });
  assert.deepEqual(members(h, "core", { role: "sub-coord" }), ["c2"]);
});

test("postRight & postReach enforce reader cap, expiry before timer, leaving exception, and isolation boundary", t => {
  const h = kernel(t);
  h.now = () => 1000;
  for (const [id, opts] of [["core", {}], ["core.ui", {}], ["docs", {}], ["sec", { isolated: true }]])
    openZone(h, id, opts, "user");

  // Worker in core, explicit reader in docs -> docs stays see (1), NOT elevated to say (2)!
  person(h, "ada", { zone: "core", role: "build" });
  insertPost(h, { session: "ada", zone: "core", role: "build" });
  insertPost(h, { session: "ada", zone: "docs", role: "reader" });
  assert.equal(postRight(h, "ada", "core").right, "work");
  assert.equal(postRight(h, "ada", "core.ui").right, "work", "inherits down non-isolated tree");
  assert.equal(postRight(h, "ada", "docs").right, "see", "explicit reader post not elevated to say");
  assert.equal(postRight(h, "ada", "sec").right, "none", "never crosses into isolated zone");

  // Lone reader in core stays see (1) elsewhere, never elevated to say (2).
  person(h, "obs", { zone: "core", role: "reader" });
  insertPost(h, { session: "obs", zone: "core", role: "reader" });
  assert.equal(postRight(h, "obs", "docs").right, "see");

  // Expired post takes effect immediately before timer runs.
  person(h, "temp", { zone: "core", role: "verify" });
  insertPost(h, { session: "temp", zone: "core", role: "verify", until: 1500 });
  assert.equal(postRight(h, "temp", "core", { now: 1499 }).right, "work");
  assert.equal(postRight(h, "temp", "core", { now: 1500 }).right, "none");
  assert.deepEqual(members(h, "core", { role: "verify", now: 1500 }), []);

  // Leaving post gives 0 ordinary right, only narrow leavingRight for bound task.
  person(h, "drainer", { zone: "core", role: "build" });
  insertPost(h, { session: "drainer", zone: "core", role: "build", state: "leaving" });
  const bound = addTask(h, { id: "t-bound", zone: "core", title: "mine", state: "doing", owner: "drainer" }, "user");
  const other = addTask(h, { id: "t-other", zone: "core", title: "other", state: "doing", owner: "ada" }, "user");
  assert.equal(postRight(h, "drainer", "core").level, 0);
  assert.equal(leavingRight(h, "drainer", bound), 3);
  assert.equal(leavingRight(h, "drainer", other), 0);

  // postReach returns O(P) map + nextExpiry.
  const reach = postReach(h, "temp", { now: 1200 });
  assert.equal(reach.boundary, null);
  assert.equal(reach.highestRole, 3);
  assert.equal(reach.posts.get("core"), 3);
  assert.equal(reach.nextExpiry, 1500);
});

test("rightFromPosts random property test against plain reference implementation (300 cases)", () => {
  const rand = seeded(1403);
  const tree = new Map([
    ["core", { id: "core", parent: null, isolated: 0 }],
    ["core.ui", { id: "core.ui", parent: "core", isolated: 0 }],
    ["core.ui.forms", { id: "core.ui.forms", parent: "core.ui", isolated: 0 }],
    ["docs", { id: "docs", parent: null, isolated: 0 }],
    ["sec", { id: "sec", parent: null, isolated: 1 }],
    ["sec.sub", { id: "sec.sub", parent: "sec", isolated: 1 }]
  ]);
  const zoneIds = [...tree.keys()];
  const roles = ["lead", "coord", "build", "verify", "reader"];
  const levels = { lead: 4, coord: 4, build: 3, verify: 3, reader: 1 };
  const states = ["held", "held", "held", "leaving", "asked", "ended"];

  // Plain second implementation following B/17-security.md §7.1 directly.
  function reference(postList, target, now) {
    const active = postList.filter(p => p.state === "held" && (p.until == null || p.until > now));
    if (!active.length) return 0;
    const bOf = z => {
      if (!z || z === "*") return null;
      const parts = z.split(".");
      for (let i = parts.length; i >= 1; i--) {
        const id = parts.slice(0, i).join(".");
        if (tree.get(id)?.isolated) return id;
      }
      return null;
    };
    const bounds = new Set(active.map(p => p.zone === "" ? null : bOf(p.zone)));
    if (bounds.size !== 1) return 0;
    const sb = [...bounds][0];
    const tb = bOf(target);
    if (tb !== sb) return 0;
    const chainSet = new Set();
    let cur = target;
    while (cur) {
      chainSet.add(cur);
      if (tree.get(cur)?.isolated) break;
      cur = tree.get(cur)?.parent;
    }
    let bestCover = 0, maxAny = 0;
    for (const p of active) {
      const l = levels[p.role] ?? 0;
      if (l > maxAny) maxAny = l;
      const covers = (p.zone === "" && p.role === "lead" && tb === null) || (p.zone !== "" && chainSet.has(p.zone));
      if (covers && l > bestCover) bestCover = l;
    }
    return bestCover > 0 ? bestCover : Math.min(2, maxAny);
  }

  for (let i = 0; i < 300; i++) {
    const now = 500;
    const count = Math.floor(rand() * 5);
    const list = [];
    for (let j = 0; j < count; j++) {
      const role = roles[Math.floor(rand() * roles.length)];
      const z = role === "lead" && rand() < 0.5 ? "" : zoneIds[Math.floor(rand() * zoneIds.length)];
      const state = states[Math.floor(rand() * states.length)];
      const until = rand() < 0.3 ? (rand() < 0.5 ? 400 : 800) : null;
      list.push({ zone: z, role, state, until });
    }
    for (const target of zoneIds) {
      const actual = rightFromPosts(list, target, { tree, roleLevel: r => levels[r] ?? 0, now });
      const expected = reference(list, target, now);
      assert.equal(actual, expected, `case ${i} target=${target} posts=${JSON.stringify(list)}`);
    }
  }
});

test("M1.5 + S120 predecessors stops on unverified link, person change, boundary change or unshared post", t => {
  const h = kernel(t);
  openZone(h, "core", {}, "user");
  openZone(h, "docs", {}, "user");
  openZone(h, "sec", { isolated: true }, "user");

  // Verified 3-step chain ada -> ada-2 -> ada-3 all holding core/build.
  person(h, "ada", { zone: "core", role: "build", since: 1, ended: 10, after: "ada-2" });
  person(h, "ada-2", { zone: "core", role: "build", since: 10, ended: 20, before: "ada", after: "ada-3" });
  person(h, "ada-3", { zone: "core", role: "build", since: 20, before: "ada-2" });
  h.store.run("UPDATE session SET root = 'ada' WHERE name IN ('ada','ada-2','ada-3')");
  insertPost(h, { session: "ada", zone: "core", role: "build", state: "ended" });
  insertPost(h, { session: "ada-2", zone: "core", role: "build", state: "ended" });
  insertPost(h, { session: "ada-3", zone: "core", role: "build", state: "held" });
  assert.deepEqual(predecessors(h, "ada-3"), ["ada-2", "ada"]);
  assert.deepEqual(lineage(h, "ada").current, "ada-3");

  // Stop when post changed (ada-4 moved to docs/docs and does not hold core/build).
  h.tables.session.set("ada-3", { ended: 30, after: "ada-4" });
  person(h, "ada-4", { zone: "docs", role: "docs", since: 30, before: "ada-3" });
  insertPost(h, { session: "ada-4", zone: "docs", role: "docs", state: "held" });
  assert.deepEqual(predecessors(h, "ada-4"), [], "no shared post stops chain");

  // Stop when isolation boundary differs.
  person(h, "sec-1", { zone: "sec", role: "build", since: 1, ended: 10, after: "pub-2" });
  person(h, "pub-2", { zone: "core", role: "build", since: 10, before: "sec-1" });
  insertPost(h, { session: "sec-1", zone: "sec", role: "build", state: "ended" });
  insertPost(h, { session: "pub-2", zone: "core", role: "build", state: "held" });
  assert.deepEqual(predecessors(h, "pub-2"), [], "cross-boundary predecessor rejected");

  // Stop when before/after link is one-sided (unverified).
  person(h, "f1", { zone: "core", role: "build", since: 1, ended: 10 });
  person(h, "f2", { zone: "core", role: "build", since: 10, before: "f1" });
  insertPost(h, { session: "f1", zone: "core", role: "build", state: "ended" });
  insertPost(h, { session: "f2", zone: "core", role: "build", state: "held" });
  assert.deepEqual(predecessors(h, "f2"), [], "unverified one-sided before link rejected");
});
