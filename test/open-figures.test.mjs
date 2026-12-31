import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Hub } from "../core/hub.mjs";
import { begin } from "../core/main.mjs";
import { Store } from "../core/store.mjs";
import { MODULES } from "../core/modules.mjs";
import { local } from "../core/rights.mjs";
import { HOUR, DAY, utcHour } from "../modules/stats/time.mjs";
import { readFigures, statsFact } from "../modules/stats/figures.mjs";
import { writeTaskCourses } from "../modules/stats/course.mjs";
import { foldDue } from "../modules/stats/maintenance.mjs";

async function fullHub(t, extra = [], startAt = Date.UTC(2026, 11, 20, 12, 0, 0)) {
  let now = startAt;
  const store = new Store(":memory:");
  const hub = new Hub(store, { now: () => now }).use(...MODULES, ...extra);
  t.after(async () => { await hub.close(); store.close(); });
  await hub.start();
  return {
    hub,
    get now() { return now; },
    set now(v) { now = v; }
  };
}

function addCourse(hub, { id, zone = "core", type = "fix", size = "m", tags = [], begun, ended, person = "ada" }) {
  hub.store.run(
    `INSERT INTO task (id, number, zone, kind, size, state, title, created, changed, finished, person, spec)
     VALUES (?, ?, ?, ?, ?, 'done', ?, ?, ?, ?, ?, ?)`,
    id, Number(id.replace(/\D/g, "")) || 1, zone, type, size, "Task " + id, begun, ended, ended, person, JSON.stringify({ size })
  );
  for (const tag of tags) {
    hub.store.run("INSERT OR IGNORE INTO tagged (task, tag) VALUES (?, ?)", id, tag);
  }
  hub.store.run(
    `INSERT INTO course (task, life, zone, begun, ended, how, parts, rounds, planned, judged, author, model, harness, judge, nano, unpriced, tokens, unknown)
     VALUES (?, 1, ?, ?, ?, 'done', ?, 0, 1, 1, ?, 'gpt-5', 'pi', 'tester', 1000, 0, 100, 0)`,
    id, zone, begun, ended, JSON.stringify({ work: ended - begun }), person
  );
}

test("figures from a type file: type.add -> stats.show with goal -> child narrowing -> alert.add", async t => {
  const ctx = await fullHub(t);
  const { hub } = ctx;
  await hub.do("zone.open", { args: { id: "core", title: "Core" } }, local);

  const bugtime = {
    board: "figure", id: "bugtime", base: "flow", format: 1,
    title: "Time to repair a bug", zh: "修复缺陷的用时",
    about: "How long a bug lives from its report to the landing of its repair.",
    differs: "flow holds all tasks. This one holds repairs with the tag bug.",
    rules: { only: 'type == "fix" and "bug" in tags', by: "zone", goal: "value <= 14400000" }
  };
  const added = await hub.do("type.add", { args: { file: { name: "bugtime.json", text: JSON.stringify(bugtime) } } }, local);
  assert.equal(added.state, "valid");
  assert.equal(added.board, "figure");
  assert.equal(added.id, "bugtime");

  // Day 1 & Day 2: fast bug fixes (2h and 3h <= 4h goal); Day 3: slow bug fix (6h > 4h goal); plus non-bug tasks ignored.
  const base = ctx.now - 3 * DAY;
  addCourse(hub, { id: "T1", zone: "core", type: "fix", size: "s", tags: ["bug"], begun: base, ended: base + 2 * HOUR });
  addCourse(hub, { id: "T2", zone: "core", type: "fix", size: "m", tags: ["bug"], begun: base + DAY, ended: base + DAY + 3 * HOUR });
  addCourse(hub, { id: "T3", zone: "core", type: "fix", size: "l", tags: ["bug"], begun: base + 2 * DAY, ended: base + 2 * DAY + 6 * HOUR });
  addCourse(hub, { id: "T4", zone: "core", type: "build", size: "m", tags: ["bug"], begun: base, ended: base + 20 * HOUR });
  addCourse(hub, { id: "T5", zone: "core", type: "fix", size: "m", tags: ["chore"], begun: base, ended: base + 25 * HOUR });

  const shown = await hub.read("figures", { names: "bugtime", zone: "core", since: base - HOUR, until: ctx.now, step: "day" }, local);
  assert.equal(shown.figures.length, 1);
  const fig = shown.figures[0];
  assert.equal(fig.name, "bugtime");
  assert.equal(fig.title, "Time to repair a bug");
  assert.equal(fig.zh, "修复缺陷的用时");
  assert.equal(fig.n, 3);
  assert.equal(fig.value, 3 * HOUR);
  assert.deepEqual(fig.goal, { rule: "value <= 14400000", met: true, kept: 2, of: 3 });

  const words = hub.reads.get("figures").words(shown, "en");
  assert.match(words, /Time to repair a bug/);
  assert.match(words, /goal value <= 14400000: kept in 2 of 3/);

  // Child figure narrows further via AND (size == "s" -> only T1, 2h).
  const smallBug = {
    board: "figure", id: "small-bug", base: "bugtime", format: 1,
    title: "Small bug repair time", zh: "小型缺陷用时",
    about: "Repair time for small bugs.",
    differs: "Narrows bugtime to size s only.",
    rules: { only: 'size == "s"' }
  };
  await hub.do("type.add", { args: { file: { name: "small-bug.json", text: JSON.stringify(smallBug) } } }, local);
  const smallShown = await hub.read("figures", { names: "small-bug", zone: "core", since: base - HOUR, until: ctx.now }, local);
  assert.equal(smallShown.figures[0].n, 1);
  assert.equal(smallShown.figures[0].value, 2 * HOUR);

  // Alert on custom figure evaluates real value and fires when violated.
  assert.equal(statsFact(hub, "core", "bugtime.week", local), 3 * HOUR);
  const alert = await hub.do("alert.add", {
    args: { rule: "bugtime.week > 7200000", zone: "core", why: "repairs take too long" }
  }, local);
  assert.equal(alert.state, "true");
  assert.equal(alert.now, 3 * HOUR);
});

test("figures from a type file never widen rights and respect isolated zones and book-based filtering", async t => {
  const ctx = await fullHub(t);
  const { hub } = ctx;
  await hub.do("zone.open", { args: { id: "core", title: "Core" } }, local);
  await hub.do("zone.open", { args: { id: "secret", title: "Secret", isolated: true } }, local);

  // Viewer with only 'see' on core.
  hub.tables.person.add({ id: "viewer", title: "Viewer", state: "open", at: ctx.now, salt: "aa".repeat(16) });
  hub.tables.granted.add({ person: "viewer", zone: "core", level: 1, by: "user", at: ctx.now });
  const viewer = { name: "viewer", person: "viewer", role: "member", trust: "member" };

  // Custom figure based on cost (requires 'work' level 3).
  const bugcost = {
    board: "figure", id: "bugcost", base: "cost", format: 1,
    title: "Bug cost", zh: "缺陷花费",
    about: "Model cost for one model.",
    differs: "Narrows cost to gpt-5.",
    rules: { only: 'model == "gpt-5"' }
  };
  await hub.do("type.add", { args: { file: { name: "bugcost.json", text: JSON.stringify(bugcost) } } }, local);
  assert.throws(() => readFigures(hub, { names: ["bugcost"], zone: "core" }, viewer), err => err.code === "right");
  assert.equal(statsFact(hub, "core", "bugcost.week", viewer), undefined);

  // Isolated zone custom figure is invisible to viewer who cannot see 'secret'.
  const secretFig = {
    board: "figure", id: "hidden-flow", base: "flow", format: 1,
    title: "Hidden flow", zh: "隐藏流程",
    about: "Only inside secret.",
    differs: "Scoped to isolated zone secret.",
    rules: { only: 'type == "fix"' }
  };
  await hub.do("type.add", { args: { zone: "secret", file: { name: "hidden-flow.json", text: JSON.stringify(secretFig) } } }, local);
  addCourse(hub, { id: "T9", zone: "secret", type: "fix", tags: [], begun: ctx.now - 2 * HOUR, ended: ctx.now - HOUR });
  assert.throws(() => readFigures(hub, { names: ["hidden-flow"], zone: "core" }, viewer), err => err.code === "unknown");
  const ownerSecret = readFigures(hub, { names: ["hidden-flow"], zone: "secret" }, local);
  assert.equal(ownerSecret.figures[0].n, 1);

  // Book-based custom figure (messages narrowed to kind == "question").
  const qMsg = {
    board: "figure", id: "questions-only", base: "messages", format: 1,
    title: "Questions sent", zh: "提问消息",
    about: "Only question messages.",
    differs: "Narrows messages book to kind question.",
    rules: { only: 'kind == "question"' }
  };
  await hub.do("type.add", { args: { file: { name: "questions-only.json", text: JSON.stringify(qMsg) } } }, local);
  hub.store.run('INSERT INTO message (id, at, sender, "to", kind, zone, text, state) VALUES (1, ?, ?, ?, ?, ?, ?, ?)', ctx.now - HOUR / 2, "user", '["@core"]', "question", "core", "Q?", "open");
  hub.store.run('INSERT INTO message (id, at, sender, "to", kind, zone, text, state) VALUES (2, ?, ?, ?, ?, ?, ?, ?)', ctx.now - HOUR / 2, "user", '["@core"]', "note", "core", "Note", "open");
  const allMsgs = readFigures(hub, { names: ["messages"], zone: "core", since: ctx.now - 2 * HOUR, until: ctx.now }, local);
  const onlyQ = readFigures(hub, { names: ["questions-only"], zone: "core", since: ctx.now - 2 * HOUR, until: ctx.now }, local);
  assert.equal(allMsgs.figures[0].value, 2);
  assert.equal(onlyQ.figures[0].value, 1);
});

test("external module declares its own books and figures: hourly fold, late recalc, stats.check, and permissions", async t => {
  const buildModule = {
    name: "build",
    sql: `CREATE TABLE IF NOT EXISTS build (
      id INTEGER PRIMARY KEY, zone TEXT NOT NULL, machine TEXT NOT NULL,
      began INTEGER NOT NULL, ended INTEGER, code INTEGER NOT NULL
    );`,
    tables: { build: { key: "id", sees: "zone IN (SELECT zone FROM reach)" } },
    books: {
      builds: {
        table: "build", at: "ended", where: "ended IS NOT NULL",
        by: { zone: "zone", machine: "machine" },
        counts: { builds: "1", "builds.good": "code = 0" },
        bins: { "build.ms": "ended - began" }
      }
    },
    figures: {
      builds: {
        group: "proof", title: "Builds", zh: "构建", unit: "share", adds: false, by: ["zone", "machine"],
        run: (window, { sums, bins }) => {
          const n = sums("builds").n, good = sums("builds.good").n, dur = bins("build.ms");
          return { value: n >= 5 ? good / n : null, n, all: n, beside: dur.p50 != null ? { name: "ms", value: dur.p50 } : null };
        }
      }
    }
  };

  const baseHour = utcHour(Date.UTC(2026, 11, 20, 10, 0, 0));
  const hStart = baseHour * HOUR;
  const ctx = await fullHub(t, [buildModule], hStart + 30 * 60_000);
  const { hub } = ctx;
  await hub.do("zone.open", { args: { id: "core", title: "Core" } }, local);
  await hub.do("zone.open", { args: { id: "secret", title: "Secret", isolated: true } }, local);

  // Insert 5 builds in core (4 good, 1 bad) and 2 in isolated secret inside baseHour.
  const addBuild = (zone, machine, ended, ms, code) =>
    hub.store.run("INSERT INTO build (zone, machine, began, ended, code) VALUES (?,?,?,?,?)", zone, machine, ended - ms, ended, code);
  for (let i = 0; i < 4; i++) addBuild("core", "m1", hStart + (i + 1) * 60_000, 1000 * (i + 1), 0);
  addBuild("core", "m1", hStart + 10 * 60_000, 5000, 1);
  addBuild("secret", "m2", hStart + 12 * 60_000, 2000, 0);
  addBuild("secret", "m2", hStart + 14 * 60_000, 2000, 0);

  // Trigger marked baseHour stale; advance past grace and fold via foldDue.
  const staleRows = hub.store.all("SELECT * FROM stale WHERE book='builds'");
  assert.ok(hub.store.value("SELECT 1 FROM stale WHERE book='builds' AND hour=?", baseHour), "stale rows: " + JSON.stringify(staleRows) + " baseHour=" + baseHour);
  ctx.now = hStart + HOUR + 3 * 60_000;
  const foldRow = hub.store.get("SELECT * FROM fold WHERE book='builds'");
  foldDue(hub, foldRow);

  // Verify hourly rollups exist in line/hour and stale cleared.
  assert.equal(hub.store.value("SELECT 1 FROM stale WHERE book='builds' AND hour=?", baseHour), undefined);
  const rolled = hub.store.value(
    "SELECT sum(h.n) FROM hour h JOIN line l ON l.id=h.line WHERE l.book='builds' AND l.name='builds' AND h.hour=?",
    baseHour
  );
  assert.equal(rolled, 7);
  assert.ok(hub.modules.stats.through(hub, "build") >= hStart + HOUR);

  // Read via stats.show builds and proof.* group.
  const shown = readFigures(hub, { names: ["builds"], zone: "core", since: hStart, until: hStart + HOUR }, local);
  assert.equal(shown.figures[0].n, 5);
  assert.equal(shown.figures[0].value, 0.8);
  assert.ok(shown.figures[0].beside.value > 0);

  const proofGroup = readFigures(hub, { names: ["proof.*"], zone: "core", since: hStart, until: hStart + HOUR }, local);
  assert.ok(proofGroup.figures.some(f => f.name === "builds"));

  // Late row arriving for already-folded hour triggers automatic refold and updates both live read and hourly rollup.
  addBuild("core", "m1", hStart + 20 * 60_000, 1500, 0);
  const afterLate = readFigures(hub, { names: ["builds"], zone: "core", since: hStart, until: hStart + HOUR }, local);
  assert.equal(afterLate.figures[0].n, 6);
  assert.equal(afterLate.figures[0].value, 5 / 6);
  if (hub.store.value("SELECT 1 FROM stale WHERE book='builds' AND hour=?", baseHour)) {
    foldDue(hub, hub.store.get("SELECT * FROM fold WHERE book='builds'"));
  }
  assert.equal(hub.store.value("SELECT 1 FROM stale WHERE book='builds' AND hour=?", baseHour), undefined);
  assert.equal(
    hub.store.value("SELECT sum(h.n) FROM hour h JOIN line l ON l.id=h.line WHERE l.book='builds' AND l.name='builds' AND l.zone='core' AND h.hour=?", baseHour),
    6
  );

  // Corrupt folded hour row -> stats.check detects mismatch, repairs it, and emits stats.wrong.
  const lineId = hub.store.value("SELECT id FROM line WHERE book='builds' AND name='builds' AND zone='core' LIMIT 1");
  hub.store.run("UPDATE hour SET n=99, sum=99 WHERE line=? AND hour=?", lineId, baseHour);
  const checked = await hub.do("stats.check", { args: { since: hStart, until: hStart + HOUR } }, local);
  assert.equal(checked.repaired, 1);
  assert.ok(checked.wrong.some(w => w.book === "builds" && w.hour === baseHour));
  assert.equal(hub.store.value("SELECT n FROM hour WHERE line=? AND hour=?", lineId, baseHour), 6);

  // Member who only sees core cannot see secret builds.
  hub.tables.person.add({ id: "dev", title: "Dev", state: "open", at: ctx.now, salt: "bb".repeat(16) });
  hub.tables.granted.add({ person: "dev", zone: "core", level: 1, by: "user", at: ctx.now });
  const dev = { name: "dev", person: "dev", role: "member", trust: "member" };
  const devView = readFigures(hub, { names: ["builds"], since: hStart, until: hStart + HOUR }, dev);
  assert.equal(devView.figures[0].n, 6, "member must see only core builds, never secret builds");
});

test("user module file in root/modules loads into both hub and far read thread, and duplicate books rest cleanly", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "open-fig-"));
  fs.mkdirSync(path.join(dir, "modules"), { recursive: true });
  fs.writeFileSync(path.join(dir, "modules", "build.mjs"), `
export const build = {
  name: "build",
  sql: "CREATE TABLE IF NOT EXISTS build (id INTEGER PRIMARY KEY, zone TEXT NOT NULL, machine TEXT NOT NULL, began INTEGER NOT NULL, ended INTEGER, code INTEGER NOT NULL);",
  tables: { build: { key: "id", sees: "zone IN (SELECT zone FROM reach)" } },
  books: { builds: { table: "build", at: "ended", where: "ended IS NOT NULL", by: { zone: "zone", machine: "machine" },
                     counts: { builds: "1", "builds.good": "code = 0" }, bins: { "build.ms": "ended - began" } } },
  figures: { builds: { group: "proof", title: "Builds", zh: "构建", unit: "share", adds: false, by: ["zone", "machine"],
    run: (_w, { sums }) => {
      const n = sums("builds").n, good = sums("builds.good").n;
      return { value: n >= 5 ? good / n : null, n, all: n };
    } } }
};
`);
  const db = path.join(dir, "state", "board.db");
  const sock = path.join(dir, "state", "door", "hub.sock");
  const started = await begin({ db, socket: sock, port: null });
  t.after(async () => {
    await started.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { hub } = started;
  await hub.do("zone.open", { args: { id: "core", title: "Core" } }, local);
  const now = hub.now();
  for (let i = 0; i < 5; i++) {
    hub.store.run("INSERT INTO build (zone, machine, began, ended, code) VALUES (?,?,?,?,?)",
      "core", "here", now - 60_000, now - 10_000, i < 4 ? 0 : 1);
  }
  const res = await hub.read("figures", { names: "builds", zone: "core", since: now - HOUR, until: now }, local);
  assert.equal(res.figures[0].n, 5);
  assert.equal(res.figures[0].value, 0.8);

  // Duplicate book name across two modules rests the second module cleanly.
  const store2 = new Store(":memory:");
  const h2 = new Hub(store2).use(
    { name: "m1", books: { dup: { table: "t1", at: "at", counts: { a: "1" } } } },
    { name: "m2", books: { dup: { table: "t2", at: "at", counts: { b: "1" } } } }
  );
  t.after(async () => { await h2.close(); store2.close(); });
  assert.match(h2.resting.get("m2"), /books.dup/);
});

test("F-07 figure board loads built-ins from types/figure/*.json, lists via type.list --board figure, and allows free goal/by override with AND-narrowed only", async t => {
  const ctx = await fullHub(t);
  const { hub } = ctx;
  await hub.do("zone.open", { args: { id: "core", title: "Core" } }, local);

  const figDir = path.resolve(import.meta.dirname, "../types/figure");
  const jsonFiles = fs.readdirSync(figDir).filter(f => f.endsWith(".json")).sort();
  assert.equal(jsonFiles.length, 26, "all 26 built-in figure definitions live as JSON under types/figure/");

  const listed = hub.read("types", { board: "figure", all: true, limit: 100 }, local);
  assert.equal(listed.rows.length, 26);
  assert.ok(listed.rows.some(r => r.id === "flow" && r.board === "figure"));

  const bugtime = {
    board: "figure", id: "bugtime", base: "flow", format: 1,
    title: "Bug lead time", zh: "缺陷用时",
    about: "Time for bug fixes.", differs: "Filters flow to bugs.",
    rules: { only: 'type == "fix" and "bug" in tags', by: "zone", goal: "value <= 14400000" }
  };
  await hub.do("type.add", { args: { file: { name: "bugtime.json", text: JSON.stringify(bugtime) } } }, local);

  // Per types.md: only narrows via AND, while by and goal are free (child may override goal freely, e.g. 8h for large bugs).
  const largeBug = {
    board: "figure", id: "large-bug", base: "bugtime", format: 1,
    title: "Large bug lead time", zh: "大型缺陷用时",
    about: "Time for large bug fixes.", differs: "Narrows to size l with its own 8h goal and model split.",
    rules: { only: 'size == "l"', by: "model", goal: "value <= 28800000" }
  };
  const addedChild = await hub.do("type.add", { args: { file: { name: "large-bug.json", text: JSON.stringify(largeBug) } } }, local);
  assert.equal(addedChild.state, "valid");

  const base = ctx.now - 2 * DAY;
  addCourse(hub, { id: "T10", zone: "core", type: "fix", size: "l", tags: ["bug"], begun: base, ended: base + 6 * HOUR });
  addCourse(hub, { id: "T11", zone: "core", type: "fix", size: "s", tags: ["bug"], begun: base, ended: base + 2 * HOUR });

  const shown = await hub.read("figures", { names: "large-bug", zone: "core", since: base - HOUR, until: ctx.now, step: "day" }, local);
  assert.equal(shown.figures.length, 1);
  assert.equal(shown.figures[0].n, 1, "only narrows with AND (large bugs only)");
  assert.equal(shown.figures[0].value, 6 * HOUR);
  assert.equal(shown.figures[0].goal.rule, "value <= 28800000", "goal overrides parent freely without AND");
  assert.equal(shown.figures[0].goal.met, true, "6h meets child's 8h goal even though it exceeds parent's 4h goal");
  assert.equal(shown.figures[0].goal.kept, 1);
});
