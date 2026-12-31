import { test } from "node:test";
import path from "node:path";
import fs from "node:fs";
import { kernel, root, stop } from "./kernel.mjs";
import { testHomeBase, testSwarmHome, testSwarmRoot, testUserHome } from "./home.mjs";
import assert from "node:assert/strict";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";

test("K5 B11.1 the kernel and modules import no upward layer (surface, web, or forbidden modules/host)", () => {
  const core = path.resolve(import.meta.dirname, "../core");
  const modulesDir = path.resolve(import.meta.dirname, "../modules");
  const imports = [];
  for (const file of fs.readdirSync(core)) {
    if (!file.endsWith(".mjs")) continue;
    const code = fs.readFileSync(path.join(core, file), "utf8");
    // No core file (including keep.mjs and modules.mjs) may import or load ../surface/ or ../web/.
    for (const [, name] of code.matchAll(/(?:from\s+|import\s*(?:\(\s*)?|new\s+URL\s*\(\s*)["'`](\.\.\/(?:surface|web)\/[^"'`\n]+)/g))
      imports.push("core/" + file + ": " + name);
    // Only modules.mjs may load ../modules/.
    if (file !== "modules.mjs") {
      for (const [, name] of code.matchAll(/(?:from\s+|import\s*(?:\(\s*)?)["'`](\.\.\/modules\/[^"'`\n]+)/g))
        imports.push("core/" + file + ": " + name);
    }
    // Only keep.mjs may touch ../host/, and no other core file may import ./keep.mjs.
    if (file !== "keep.mjs") {
      if (code.includes('from "./keep.mjs"') || code.includes('import("./keep.mjs")'))
        imports.push("core/" + file + ": keeper entry point");
      for (const [, name] of code.matchAll(/(?:from\s+|import\s*(?:\(\s*)?)["'`](\.\.\/host\/[^"'`\n]+)/g))
        imports.push("core/" + file + ": " + name);
    }
  }
  // No module file (at any depth under modules/) may import or load surface/ or web/.
  const walk = (dir, relBase) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? relBase + "/" + entry.name : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile() && entry.name.endsWith(".mjs")) {
        const code = fs.readFileSync(full, "utf8");
        for (const [, name] of code.matchAll(/(?:from\s+|import\s*(?:\(\s*)?|new\s+URL\s*\(\s*)["'`]((?:\.\.\/)+(?:surface|web)\/[^"'`\n]+)/g))
          imports.push("modules/" + rel + ": " + name);
      }
    }
  };
  walk(modulesDir, "");
  assert.deepEqual(imports, []);
});

test("K5 shared tables have the writer that routes and verifies their changes", async t => {
  const hub = kernel(t);
  await hub.start();
  const { schemas } = hub.localLedger.rows;
  for (const [writer, list] of Object.entries({
    zone: "zone post task edge edge_need tagged proof verdict checks run repo repo_copy branch landing landing_item pull pull_review issue artifact version used named covered moved point alert",
    group: "hub home closed block person granted device invite type ruleset rule_use recall closing board period price edge_ok group_setting prefer",
    here: "message receipt trouble screening hold quarantine notice standing halt returned ended",
    agent: "session usage attached",
    end: "seen bell"
  })) for (const table of list.split(" ")) assert.equal(schemas.get(table)?.writer, writer, table);
  assert.equal(schemas.has("slice"), false, "a slice expires on its own machine's steady clock");
});

test("K5 missing a route for a module with shared writes stops registration before SQL", t => {
  const h = fresh(t);
  const verb = { ...digest.verbs["digest.on"], at: undefined };
  assert.throws(() => h.use(zone, { ...digest, verbs: { "digest.on": verb } }), /digest.on.*writer/);
  assert.equal(h.store.value("SELECT count(*) FROM sqlite_schema WHERE name='digest'"), 0);
});

test("K5 every verb chooses a writer, even when a helper writes another module’s table", t => {
  const missing = [];
  for (const [name, verb] of kernel(t).verbs) {
    if (verb.at == null) missing.push(name);
  }
  assert.deepEqual(missing, []);
});

function fresh(t, file = ":memory:") {
  const hub = new Hub(new Store(file));
  t.after(async () => { if (!hub.closing) await stop(hub); });
  return hub;
}

const zone = { name: "zone", handles: { zone: { id: row => row.name, find: (_, name) => ({ name }) } } };
const digest = {
  name: "digest", needs: ["zone"],
  sql: "CREATE TABLE IF NOT EXISTS digest (zone TEXT PRIMARY KEY, next INTEGER NOT NULL, by TEXT NOT NULL)",
  tables: { digest: { key: "zone", sees: "zone", writer: "zone" } },
  events: { "digest.made": { keep: "year", data: "tasks:int" } },
  counters: ["digest.made"],
  settings: { weekly: { value: true, say: "send weekly digests" } },
  verbs: { "digest.on": {
    say: "writes a weekly digest of a zone", args: "<zone:zone> --at!:time", right: "lead", at: "zone",
    eg: ["swarm digest on core --at 2027-01-04T09:00"],
    run(hub, { zone, at }, caller) {
      hub.tables.digest.put({ zone, next: at, by: caller.name });
      return { id: zone, next: ["swarm digest list"] };
    }
  } },
  reads: { digests: {
    command: "digest.list", say: "which zones get a digest", args: "--zone:zone", right: "see", eg: ["swarm digest list"],
    run: (window, { zone }) => ({ rows: window.tables.digest.all(zone ? "WHERE zone = ?" : "", ...(zone ? [zone] : [])) }),
    row: d => [d.zone, d.next]
  } },
  due: { "digest.write": { table: "digest", at: "next", open: "next IS NOT NULL", run(hub, row) {
    hub.tables.digest.set(row.zone, { next: row.next + 604800000 });
    hub.emit("digest.made", { ref: "zone/" + row.zone, zone: row.zone, by: "hub", data: { tasks: 1 } });
  } } },
  on: { "digest.made": { run(hub, event) { hub.live.last = event.zone; } } },
  watch: { "digest.wait": { open: () => [], look: () => [] } },
  jobs: { "digest.send": { died: "repeat", run: async () => 1, done() {} } },
  follow: { "digest.totals": { made: 1, kinds: ["digest.made"], fill() {}, run() {} } }
};

test("K5 registration rolls back a table when a later index declaration fails", async t => {
  const h = fresh(t);
  h.use({ name: "sample", sql: "CREATE TABLE sample(id TEXT PRIMARY KEY)", tables: { sample: { writer: "group" } },
    digests: ["sample.missing"] });
  assert.equal(h.resting.has("sample"), true);
  assert.equal(h.store.value("SELECT 1 FROM sqlite_schema WHERE name='sample'"), undefined);
  assert.equal("sample" in h.tables, false);
  await h.start();
  assert.equal(h.localLedger.rows.schemas.has("sample"), false);
});

test("K5 shutdown releases only modules which actually entered startup", async () => {
  const h = new Hub(new Store(":memory:"), { log() {} }), calls = [];
  h.use({ name: "before", start() {}, stop() { calls.push("before"); } },
    { name: "required", must: true, start() { throw Error("stop"); }, stop() { calls.push("required"); } },
    { name: "later", start() {}, stop() { calls.push("later"); } });
  try { await h.start(); await h.close(); }
  finally { h.store.close(); }
  assert.deepEqual(calls, ["required", "before"]);
});

test("K5 the digest example registers once in dependency order and runs against its own table", async t => {
  const h = fresh(t).use(digest, zone);
  assert.deepEqual(Object.keys(h.modules), ["zone", "digest"]);
  assert.equal(h.handles.get("zone").id({ name: "core" }), "core");
  assert.equal(h.kinds.get("digest.made").keep, "year");
  assert.equal(h.setting("weekly"), true);
  assert.equal(h.jobs.get("digest.send").died, "repeat");
  assert.deepEqual(h.watch.get("digest.wait").open(), []);
  assert.deepEqual(h.follow.get("digest.totals").kinds, ["digest.made"]);
  assert.equal(h.reads.get("digests").parts[0].type, "zone");
  await h.do("digest.on", { words: ["core"], options: { at: "2027-01-04T09:00Z" } });
  const row = () => h.read("digests", { zone: "core" }).rows[0];
  const at = Date.parse("2027-01-04T09:00Z");
  assert.equal(row().next, at);
  h.tx(() => h.due.get("digest.write").run(h, row()));
  assert.equal(row().next, at + 604800000);
  assert.equal(h.live.last, "core");
});

test("R1 a missing right, kind or event stops startup before the first module SQL", t => {
  for (const [broken, why] of [
    [{ verbs: { bad: {} } }, /digest.*bad.*right/],
    [{ reads: { bad: {} } }, /digest.*bad.*right/],
    [{ verbs: { bad: { right: "lead", args: "--zone" } } }, /digest.*bad.*zone.*type/],
    [{ events: {} }, /digest.*nobody declares.*digest.made/],
    [{ on: { "digest.typo"() {} } }, /digest.*nobody declares.*digest.typo/]
  ]) {
    const h = fresh(t);
    assert.throws(() => h.use({ ...zone, sql: "CREATE TABLE before_check (id)" }, { ...digest, ...broken }), why);
    assert.equal(h.store.value("SELECT count(*) FROM sqlite_schema WHERE name='before_check'"), 0);
    assert.deepEqual(Object.keys(h.modules), []);
  }
});

test("P9 every member of a dependency cycle and its dependants rest before SQL", t => {
  const h = fresh(t).use(
    { name: "a", needs: ["b"], sql: "CREATE TABLE ta (id)" },
    { name: "b", needs: ["a"], sql: "CREATE TABLE tb (id)" },
    { name: "c", needs: ["b"], sql: "CREATE TABLE tc (id)" },
    { name: "independent", sql: "CREATE TABLE kept (id)" }
  );
  assert.deepEqual([...h.resting.keys()].sort(), ["a", "b", "c"]);
  assert.deepEqual(h.store.all("SELECT name FROM sqlite_schema WHERE name IN ('ta','tb','tc','kept')").map(r => r.name), ["kept"]);
});

test("S82 failed SQL or startup isolates calls and steps; type registration precedes starts", async t => {
  const steps = [], h = fresh(t);
  h.log = () => {};
  h.use(
    { ...digest, name: "bad", start() { throw Error("bad hook"); } },
    { name: "writer", needs: ["bad"], start() { steps.push("wrong"); } },
    { name: "broken", sql: "NOT SQL" },
    { name: "reader", needs: ["broken"], start() { steps.push("wrong"); } },
    { ...zone, types() { steps.push("zone"); } },
    { name: "type", ready() { steps.push("ready"); } },
    { name: "good", types() { steps.push("good"); }, start() { steps.push("start"); } }
  );
  await h.start();
  assert.deepEqual(steps, ["zone", "good", "ready", "start"]);
  assert.deepEqual([...h.resting.keys()].sort(), ["bad", "broken", "reader", "writer"]);
  await assert.rejects(h.do("digest.on", { words: ["core"], options: { at: "2030-12-31" } }), { code: "broken" });
  assert.throws(() => h.read("digests"), { code: "broken" });
  h.emit("digest.made", { zone: "core", data: { tasks: 1 } });
  assert.equal(h.live.last, undefined);
});

test("K5 invalid keep classes and jobs rest; a wildcard is not an event to emit", t => {
  const h = fresh(t).use({ name: "bad", events: { "bad.done": { keep: "forever" } } }, { name: "work", jobs: { "work.do": { run() {} } } });
  assert.match(h.resting.get("bad"), /keep/);
  assert.match(h.resting.get("work"), /died/);
  assert.throws(() => fresh(t).use({ name: "w", events: { "w.done": { keep: "day" } },
    verbs: { "w.go": { right: "see", say: "runs", eg: ["swarm w go"], run(h) { h.emit("w.*"); } } } }), /nobody declares/);
});

test("K5 a read-only worker registers without asking for a write lock", t => {
  const h = fresh(t);
  h.store.readOnly = true;
  h.store.tx = () => { throw Error("a worker cannot begin a write"); };
  h.use(zone);
  assert.deepEqual([...h.resting], []);
  assert.equal(h.handles.get("zone").id({ name: "core" }), "core");
});

test("K5 fills commit their cursor with each packet and continue only unfinished work", async t => {
  const file = path.join(root, "fill.db"), h = fresh(t, file), runs = [];
  h.log = () => {};
  const writer = { name: "inc", sql: "CREATE TABLE IF NOT EXISTS inc_fill (n INTEGER)", fills: {
    2: { first: true, say: "fills the counter", run(h, after) {
      runs.push(after);
      h.store.run("INSERT INTO inc_fill(n) VALUES(?)", after ?? 1);
      if (after) throw Error("interruption");
      return 2;
    } }
  } };
  h.use(writer);
  await h.start();
  assert.deepEqual(runs, [undefined, 2]);
  assert.equal(h.store.value("SELECT count(*) FROM inc_fill"), 1);
  await stop(h);
  const next = fresh(t, file);
  next.use({ ...writer, fills: { 2: { ...writer.fills[2], run(h, after) { runs.push(after); h.store.run("INSERT INTO inc_fill(n) VALUES(?)", after); } } } });
  await next.start();
  assert.deepEqual(runs, [undefined, 2, 2]);
  assert.equal(next.store.value("SELECT sum(n) FROM inc_fill"), 3);
  assert.equal(next.store.value("SELECT after FROM made WHERE module='inc'"), null);
});

test("P9 a module can call declared dependencies only, including on dynamic lookup", async t => {
  const h = fresh(t);
  h.use({ name: "caller", needs: ["allowed"], verbs: { "call.one": {
    say: "calls a module", eg: ["swarm call one allowed"], right: "see", args: "<name>",
    run: (h, { name }) => h.modules[name].call(h)
  } } }, { name: "allowed", call: h => h.now() }, { name: "other", call() { return "wrong"; } });
  h.now = () => 81;
  assert.equal(await h.do("call.one", { words: ["allowed"] }), 81);
  await assert.rejects(h.do("call.one", { words: ["other"] }), /caller.*needs.*other/);
});

test("P9 a reaction and deferred work do not inherit the emitting module's dependency list", t => {
  const h = fresh(t), fired = [];
  h.use({ name: "receiver", needs: ["sink"], on: { "emitter.fire": hub => hub.modules.sink.run("reaction") } },
    { name: "sink", run: value => fired.push(value) },
    { name: "emitter", needs: [], events: { "emitter.fire": { keep: "day" } },
      verbs: { "emitter.go": { right: "work", say: "send a signal", eg: ["swarm emitter go"], run(hub) {
        const self = hub.modules.emitter.name;
        hub.commit(() => hub.emit(self + ".fire"));
      } } } });
  h.listen(() => h.modules.sink.run("listener"));
  h.verbs.get("emitter.go").run(h);
  assert.deepEqual(fired, ["listener", "reaction"]);
  assert.equal(h.store.value("SELECT count(*) FROM stuck"), 0);
});

test("P9 duplicate table and handle declarations cannot replace the first owner's data", t => {
  const h = fresh(t).use(zone,
    { name: "other", handles: { zone: { id: () => "wrong" } }, sql: "CREATE TABLE unwanted(id)" },
    { name: "needsOther", needs: ["other"] }
  );
  assert.equal(h.handles.get("zone").id({ name: "core" }), "core");
  assert.deepEqual([...h.resting.keys()], ["other", "needsOther"]);
  assert.equal(h.store.value("SELECT count(*) FROM sqlite_schema WHERE name='unwanted'"), 0);
});

test("S82 a hung start has a ten second budget and releases resources once", async t => {
  const h = fresh(t), begun = Promise.withResolvers(), steps = [];
  h.log = () => {};
  t.mock.timers.enable({ apis: ["setTimeout"] });
  h.use({ name: "slow", start() { begun.resolve(); return new Promise(() => {}); }, stop() { steps.push("cleanup"); } },
    { name: "other", start() { steps.push("other"); } });
  const ready = h.start();
  await begun.promise;
  t.mock.timers.tick(10000);
  await ready;
  assert.match(h.resting.get("slow"), /10000 ms/);
  assert.deepEqual(steps, ["cleanup", "other"]);
});

test("K5 hooks must declare literal events; listeners can refer to kernel events", t => {
  const h = fresh(t);
  assert.throws(() => h.use({ name: "sender", start(h) { h.emit("sender.opened"); } }), /sender.*start.*nobody declares.*sender.opened/);
  const listeners = [];
  h.use({ name: "listener", on: { "hub.started": () => listeners.push("opened") } });
  h.emit("hub.started", { by: "hub" });
  assert.deepEqual(listeners, ["opened"]);
});

test("K10 dispatch can only subscribe to the transitional kinds, never write them", t => {
  const h = fresh(t);
  h.use({ name: "dispatch", needs: [], on: { "task.*"() {}, "zone.*"() {}, "board.join"() {}, "board.cut"() {}, "setting.changed"() {} } });
  assert.throws(() => fresh(t).use({ name: "dispatch", needs: [], on: { "task.unknown"() {} } }), /nobody declares/);
  assert.throws(() => fresh(t).use({ name: "dispatch", needs: [], start: hub => hub.emit("board.cut") }), /nobody declares/);
});

test("K5 old producers allow the named mail subscriptions, never misspellings or undeclared writes", t => {
  const message = { name: "message", events: { "message.sent": { keep: "year" } },
    on: { "session.*"() {}, "post.held"() {}, "post.ended"() {}, "guard.freed"() {} } };
  const h = fresh(t).use({ name: "post" }, { name: "session" }, message);
  assert.equal(h.kinds.has("post.ended"), false);
  assert.throws(() => fresh(t).use({ ...message, on: { "post.endd"() {} } }), /nobody declares/);
  assert.throws(() => fresh(t).use({ ...message, start(h) { h.emit("post.ended"); } }), /nobody declares/);
  assert.throws(() => fresh(t).use({ name: "post", events: { "post.held": { keep: "year" } } }, message), /post.ended/);
});

test("S82 a module that fails startup for a passing reason retries with its dependants and stops after three same-cause failures", async t => {
  const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  t.mock.timers.enable({ apis: ["setTimeout"] });

  // 1. Transient failure in ready/start recovers on retry and wakes cascade-blocked dependants.
  const h = fresh(t), log = [], runs = [];
  h.log = msg => log.push(msg);
  let readyAttempts = 0;
  h.use(
    { name: "type", ready() {
      readyAttempts++;
      if (readyAttempts === 1) throw Object.assign(Error("busy"), { code: "away" });
      runs.push("type.ready");
    } },
    { name: "task", needs: ["type"], start() { runs.push("task.start"); },
      reads: { tasks: { command: "task.list", right: "see", say: "lists", eg: ["swarm task list"], run: () => ["ok"] } } },
    { name: "board", needs: ["task"], start() { runs.push("board.start"); },
      reads: { boot: { command: "page.boot", right: "see", say: "boots", eg: ["swarm page boot"], run: () => "live" } } },
    { name: "permanent", start() { runs.push("perm.start"); throw Error("bad hook"); } }
  );
  await h.start();
  assert.deepEqual([...h.resting.keys()].sort(), ["board", "permanent", "task", "type"]);
  assert.throws(() => h.read("boot"), { code: "broken" });
  t.mock.timers.tick(1000);
  await flush();
  assert.deepEqual([...h.resting.keys()], ["permanent"]);
  assert.deepEqual(runs, ["perm.start", "type.ready", "task.start", "board.start"]);
  assert.equal(h.read("boot"), "live");
  assert.deepEqual(h.read("tasks"), ["ok"]);

  // 2. Brake stops retrying after three failures of the same passing cause.
  const h2 = fresh(t), logs2 = [];
  h2.log = msg => logs2.push(msg);
  let tries = 0;
  h2.use({ name: "flaky", start() { tries++; throw Object.assign(Error("database is locked"), { errcode: 5 }); } });
  await h2.start();
  assert.equal(tries, 1);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(tries, 2);
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(tries, 3);
  assert.ok(logs2.some(l => /startup retry stopped for flaky after 3 failures/.test(l)));
  t.mock.timers.tick(60000);
  await flush();
  assert.equal(tries, 3, "must stop retrying after the three-failure brake");
  assert.equal(h2.resting.get("flaky"), "database is locked");
});

test("S82 a slow start over 10s never overlaps concurrent start() calls and recovers cleanly once settled", async t => {
  const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = fresh(t);
  h.log = () => {};
  const begun = Promise.withResolvers(), firstDone = Promise.withResolvers();
  let starts = 0, active = 0, maxConcurrent = 0, stops = 0;
  h.use({
    name: "slowload",
    async start() {
      starts++;
      active++;
      maxConcurrent = Math.max(maxConcurrent, active);
      if (starts === 1) begun.resolve();
      try {
        if (starts === 1) await firstDone.promise;
      } finally {
        active--;
      }
    },
    stop() { stops++; }
  });
  const ready = h.start();
  await begun.promise;
  t.mock.timers.tick(10000);
  await ready;
  assert.equal(starts, 1);
  assert.equal(maxConcurrent, 1);
  assert.ok(h.resting.has("slowload"));

  // Advancing past retry delays while the first start() is still running must never start a second concurrent copy
  t.mock.timers.tick(15000);
  await flush();
  assert.equal(starts, 1);
  assert.equal(maxConcurrent, 1);

  // Once the slow start finishes, frame cleans up and retries sequentially, recovering cleanly
  firstDone.resolve();
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(starts, 2);
  assert.equal(maxConcurrent, 1);
  assert.equal(h.resting.has("slowload"), false);
  assert.ok(stops >= 1);
});

test("#36759 every test file isolates HOME, SWARM_HOME and SWARM_ROOT before loading the program", async () => {
  const testDir = path.resolve(import.meta.dirname);
  const homeCode = fs.readFileSync(path.join(testDir, "home.mjs"), "utf8");
  const forbiddenHomeImports = [...homeCode.matchAll(/(?:from\s+|import\s*(?:\(\s*)?)["'`](\.\.\/(?:core|modules|surface|bin|tools|harness)\/[^"'`\n]+)/g)]
    .map(m => m[1]);
  assert.deepEqual(forbiddenHomeImports, [], "test/home.mjs must not load program modules before setting env");

  const offenders = [];
  for (const sub of ["", "slow"]) {
    const dir = sub ? path.join(testDir, sub) : testDir;
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".test.mjs")) continue;
      const rel = sub ? `test/${sub}/${entry.name}` : `test/${entry.name}`;
      const src = fs.readFileSync(path.join(dir, entry.name), "utf8");
      const staticSpecs = [...src.matchAll(/^import\s+(?:["']([^"']+)["']|[^;"']+?\s+from\s+["']([^"']+)["'])/gm)].map(m => m[1] ?? m[2]);
      const nonBuiltin = staticSpecs.filter(s => !s.startsWith("node:"));
      const hasDynamicProgram = /import\s*\(\s*["']\.\.\//.test(src);
      if (!nonBuiltin.length && !hasDynamicProgram) continue;
      const allowed = sub ? new Set(["../home.mjs", "../kernel.mjs"]) : new Set(["./home.mjs", "./kernel.mjs"]);
      if (!nonBuiltin.length || !allowed.has(nonBuiltin[0])) {
        offenders.push(`${rel}: first non-builtin import is ${nonBuiltin[0] ?? "(none, dynamic import)"}`);
      }
    }
  }
  assert.deepEqual(offenders, [], "every test file that loads program code must import home.mjs or kernel.mjs first");

  const paths = await import("../core/paths.mjs");
  const canon = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const base = canon(testHomeBase);
  for (const [label, value] of [
    ["HOME", paths.HOME],
    ["SWARM_HOME", paths.SWARM_HOME],
    ["ROOT", paths.ROOT],
    ["STATE", paths.STATE],
    ["DB", paths.DB],
    ["testUserHome", testUserHome],
    ["testSwarmHome", testSwarmHome],
    ["testSwarmRoot", testSwarmRoot]
  ]) {
    assert.ok(canon(value).startsWith(base + path.sep) || canon(value) === base,
      `${label} (${value}) must stay inside isolated test home ${base}`);
  }
});
