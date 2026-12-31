/** Run one chapter against an isolated board: node test/measure.mjs 25. */
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { kernel, person, root, speaker } from "./kernel.mjs";

const { CODE, SOCKET } = await import("../core/paths.mjs");
const { local } = await import("../core/rights.mjs");
const { handler } = await import("../core/http.mjs");
const { table } = await import("../core/table.mjs");
const { openZone } = await import("../modules/zone.mjs");
const run = promisify(execFile), year = 365 * 86400000;

function seedTasks(hub, count = 100000) {
  const end = hub.now();

  hub.store.run(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<?)
    INSERT INTO task(id, number, kind, zone, title, state, priority, size, by, created, changed, finished)
    SELECT 'job-'||n,n,'build','core','Record '||n,CASE WHEN n>? THEN 'ready' ELSE 'done' END,
      n%4,'M','user',?+n*?,?+n*?,CASE WHEN n<=? THEN ?+n*? END FROM ids`,
    count, count - 5000, end - year, Math.floor(year/count), end - year, Math.floor(year/count), count - 5000, end - year, Math.floor(year/count));

  hub.store.run(`INSERT INTO edge(task,needs)
    SELECT id,'job-'||(number-1) FROM task WHERE number>1
    UNION ALL SELECT id,'job-'||(number-2) FROM task WHERE number>2 AND number%2=0`);
}

async function listen(t, hub) {
  const handle = handler(hub);
  const server = createServer((req, res) => handle(req, res, local));
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(SOCKET);
  await once(server, "listening");
}

async function cli(args) {
  const env = { HOME: root, SWARM_HOME: join(root, "home"), SWARM_ROOT: root, SWARM_PORT: "0",
    MCP_POOL_HOME: join(root, "pool"), PATH: process.env.PATH, TMPDIR: root };
  if (args[0] === "task") env.SWARM_DOOR = SOCKET;
  const { stdout } = await run(process.execPath, ["--disable-warning=ExperimentalWarning", join(CODE, "bin/swarm"), ...args],
    { env, cwd: root, timeout: 4000 });
  return stdout;
}

const parts = "kernel cluster types guard message task verify context team harness program security operation statistics pages sky dispatch trouble repo surface human".split(" ");
const arg = process.argv[2];
const code = String(parts.includes(arg) ? parts.indexOf(arg)+6 : Number(arg)).padStart(2, "0");

// Only populate the tables each measurement uses. Spread historical rows over a year.
function mail(hub, count) {
  const start = performance.now(), from = hub.now()-year;
  for (let base = 0; base < count; base += 10000) {
    assert.ok(performance.now() - start < 50000, "Loading the year exceeded 50 s at message " + base);
    hub.store.run(`WITH RECURSIVE ids(n) AS (VALUES(?) UNION ALL SELECT n+1 FROM ids WHERE n<?)
      INSERT INTO message(id,at,sender,"to",zone,kind,text,state,thread)
      SELECT n,?+n*?,'writer','["reader"]','core','note','Record '||n,'done',n-(n-1)%50 FROM ids`,
      base + 1, Math.min(count, base + 10000), from, Math.floor(year/count));
    hub.store.run(`INSERT INTO receipt(message,reader,sent,read,handed,via)
      SELECT id,iif(id % 1000=0,'reader','reader-'||(id%1000)),at,iif(id>?,NULL,at),at,'direct'
      FROM message WHERE id>?`, count-50000, base);
  }
}

function tree() {
  const git = (args, input) => execFileSync("git", args, {
    cwd: root, input, encoding: "utf8", timeout: 4000, maxBuffer: 4 << 20,
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }
  }).trim();
  git(["init", "-q", "--bare"]);
  const blob = git(["hash-object", "-w", "--stdin"], "sample");
  const id = git(["mktree"], Array.from({ length: 10000 }, (_, i) => "100644 blob " + blob + "\tfile-" + i + "\n").join(""));
  return () => git(["ls-tree", "-r", id]);
}

async function chapter(t, check, measure) {
  const hub = kernel(t, join(root, "year.db")), now = hub.now();
  openZone(hub, "core", {}, "user");
  if (["06", "11", "14", "17", "20"].includes(code)) seedTasks(hub);
  const page = () => hub.read("tasks", { zone: "core", limit: 60 });
  switch (code) {
    case "06": {
      // Populate messages, events, FTS words, hourly sums and a deadline for all 10 §5 operations.
      mail(hub, 50000);
      const reader = speaker(hub, person(hub, "reader"));
      const from = now - year;
      hub.store.run(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<50000)
        INSERT INTO event(seq,at,kind,zone,by,text) SELECT n+1000,?+n*?,'task.changed','core','user','ev '||n FROM ids`,
        from, Math.floor(year / 50000));
      hub.store.run(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<2000)
        INSERT INTO found(id,ref,kind,zone,at,part,line) SELECT n,'message/'||n,'message','core',?+n,'',1 FROM ids`, from);
      hub.store.run(`INSERT INTO words(rowid,title,body) SELECT id,'Record '||id,
        CASE WHEN id=42 THEN 'rarequasar needle' ELSE 'common alpha beta '||id END FROM found`);
      hub.store.run(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<168)
        INSERT INTO usage(hour,session,account,model,zone,input,read,write,output,cost,turns,nano)
        SELECT (?-n)*3600000,'writer','example','play','core',100,0,0,100,0.01,1,10000000 FROM ids`, Math.floor(now / 3600000));
      hub.store.run("UPDATE message SET state='open', wake=? WHERE id=1", now + 60000);
      // 1. send message (row, 2 receipts, event, answer, place)
      let sentN = 0;
      await measure("1 send message", 1, () => hub.store.tx(() => {
        const id = hub.tables.message.add({ at: now, sender: "writer", to: ["reader", "user"], zone: "core", kind: "note", text: "hi " + ++sentN, state: "done" });
        hub.store.run("INSERT INTO receipt(message,reader,sent,via) VALUES (?,'reader',?,'direct'),(?, 'user',?,'direct')", id, now, id, now);
        hub.store.run("INSERT INTO event(at,kind,ref,zone,by) VALUES (?,'message.sent',?,'core','writer')", now, "message/" + id);
        hub.store.run("INSERT OR REPLACE INTO answer(device,caller,key,call,state,at) VALUES ('d','writer',?,'c','done',?)", "k" + sentN, now);
        hub.store.run("INSERT OR REPLACE INTO reader(name,seq,at) VALUES ('on',?,?)", sentN, now);
      }));
      // 2. inbox of an agent, 50 unread
      assert.equal((await measure("2 inbox 50 unread", 1, () => hub.store.all("SELECT m.id,m.text FROM unread u JOIN message m ON m.id=u.message WHERE u.reader='reader' ORDER BY u.message DESC LIMIT 50"))).length, 50);
      assert.equal((await measure("2b inbox read", 5, () => hub.read("inbox", { limit: 50 }, reader))).length, 50);
      // 3. last 50 of a thread
      const threadRows = await measure("3 last 50 of thread", 2, () => hub.store.all("SELECT id,text FROM message WHERE thread=1 ORDER BY id DESC LIMIT 50"));
      assert.equal(threadRows.length, 50);
      // 4. next 60 local tasks
      assert.equal((await measure("4 next 60 local tasks", 2, page)).rows.length, 60);
      // 5. finish a task and weigh those behind it
      let doneN = 95001;
      await measure("5 finish task and weigh behind", 2, () => hub.store.tx(() => {
        const tid = "job-" + doneN++;
        hub.store.run("UPDATE task SET state='done', finished=?, changed=? WHERE id=?", now, now, tid);
        hub.store.all("SELECT task FROM edge WHERE needs=?", tid);
      }));
      // 6. all open tasks of a zone
      const openRows = await measure("6 open tasks of zone", 2, () => hub.store.all("SELECT id FROM task WHERE zone='core' AND state='ready'"));
      assert.ok(openRows.length > 4000);
      // 7. FTS search rare & frequent
      assert.equal((await measure("7a search rare word", 20, () => hub.read("search", { q: "rarequasar", zone: "core" }))).length, 1);
      assert.ok((await measure("7b search frequent words", 20, () => hub.read("search", { q: "common alpha", zone: "core" }))).length > 0);
      // 8. last 100 events of a zone & 400 missed
      assert.equal((await measure("8a last 100 events of zone", 3, () => hub.store.all("SELECT seq,kind FROM event WHERE zone='core' ORDER BY seq DESC LIMIT 100"))).length, 100);
      assert.equal((await measure("8b 400 missed events", 3, () => hub.store.all("SELECT seq,kind FROM event WHERE zone='core' AND seq>? ORDER BY seq LIMIT 400", 1000))).length, 400);
      // 9. week by hours from sums
      const weekStart = (Math.floor(now / 3600000) - 168) * 3600000;
      const weekRows = await measure("9 week by hours from sums", 1, () => hub.store.all("SELECT hour, sum(cost) AS cost FROM usage WHERE hour>=? GROUP BY hour ORDER BY hour", weekStart));
      assert.equal(weekRows.length, 168);
      // 10. first deadline
      const firstDue = await measure("10 first deadline", 0.1, () => hub.store.value("SELECT min(wake) FROM message WHERE wake IS NOT NULL"));
      assert.equal(firstDue, now + 60000);
      // Counter-check: dropping event_zone must turn query plan from USING INDEX to full table SCAN.
      const planSql = "EXPLAIN QUERY PLAN SELECT seq,kind FROM event WHERE zone='core' ORDER BY seq DESC LIMIT 100";
      const planWith = [...hub.store.each(planSql)].map(r => r.detail).join(" ");
      assert.match(planWith, /event_zone/i, "expected event_zone index before drop: " + planWith);
      hub.store.exec("DROP INDEX event_zone");
      const planWithout = [...hub.store.each(planSql)].map(r => r.detail).join(" ");
      assert.doesNotMatch(planWithout, /event_zone/i, "dropped index must disappear from plan");
      assert.match(planWithout, /SCAN event/i, "dropping event_zone must expose full table scan: " + planWithout);
      break;
    }
    case "07": {
      const { paired } = await import("./paired.mjs");
      const { a, b, sync } = await paired(t);
      let n = 0;
      await measure("visible on peer", 20, async () => {
        a.tx(() => a.tables.zone.set("core", { title: "Revision " + ++n }));
        await sync(a, b);
      });
      assert.equal(b.tables.zone.get("core").title, "Revision " + n);
      break;
    }
    case "08": {
      const { compile } = await import("../core/rule.mjs");
      const rule = await measure("read and check rule", .1, () => compile("count(replies) >= 2", { gives: "flag" }), 1000);
      assert.equal(rule.run({ replies: [{}, {}] }), true);
      break;
    }
    case "09": {
      const { check: guard } = await import("../core/guard.mjs");
      for (const trust of ["own", "outside"]) for (const letter of ["a", "字"]) {
        const text = letter.repeat(500);
        const result = await measure(trust + " 500 " + letter, 2, () => guard(null, { text, where: "message", from: { name: "writer", trust } }));
        assert.equal(result.text, text);
      }
      break;
    }
    case "10": {
      mail(hub, 1000000);
      const reader = speaker(hub, person(hub, "reader"));
      const rows = await measure("last 50 messages", 5, () => hub.read("inbox", { limit: 50 }, reader), 9);
      assert.equal(rows.length, 50);
      break;
    }
    case "11": {
      const { check: inspect, parse } = await import("../modules/task/plan.mjs");
      const book = "# Plan\n## core: Core\n" + Array.from({ length: 300 }, (_, i) =>
        "### work" + i + ": Read " + i + "\ndone: output is visible\n").join("");
      const plan = await measure("check 300 tasks", 50, () => inspect(parse(book)), 9);
      assert.deepEqual(plan.errors, []);
      assert.equal(plan.tasks.length, 300);
      assert.equal((await measure("first task page", 10, page)).rows.length, 60);
      break;
    }
    case "12": {
      const { assess, sheet } = await import("../modules/check/sheet.mjs");
      const names = Array.from({ length: 30 }, (_, i) => "c" + i);
      const rules = sheet(hub, names.map(name => name + ": Check output"));
      const answers = Object.fromEntries(names.map(name => [name, { is: true }]));
      assert.equal((await measure("assess 30 conditions", 5, () => assess(rules, answers))).met, true);
      break;
    }
    case "13": {
      const { write, open } = await import("../modules/context.mjs");
      const text = "A short line.\n".repeat(730);
      let n = 0;
      const saved = await measure("write 10 KB", 10, () => write(hub, { path: "core:/sample-" + ++n + ".md", text }, local));
      const result = await measure("read head", 1, () => open(hub, "A" + saved.id, local));
      assert.equal(result.text, text);
      break;
    }
    case "14": {
      hub.store.run(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<999)
        INSERT INTO zone(id,title,opened) SELECT 'z'||n,'Team '||n,? FROM ids`, now-year);
      const zones = await measure("1000 zone rollups", 20, () => hub.read("zones"));
      assert.equal(zones.length, 1000);
      assert.equal(zones.find(z => z.id === "core").all.open, 5000);
      break;
    }
    case "15": {
      const { readJsonlSlice } = await import("../harness/codec.mjs");
      const path = join(root, "transcript.jsonl");
      writeFileSync(path, (JSON.stringify({ text: "x".repeat(1738) }) + "\n").repeat(20000));
      const rows = await measure("parse 35 MB transcript (reference)", 42, () => readJsonlSlice(path, 0, 36 << 20), 3);
      assert.equal(rows.entries.length, 20000);
      break;
    }
    case "17": {
      const { through } = await import("../core/rights.mjs");
      hub.tables.person.add({ id: "reader", at: now, salt: "example" });
      hub.tables.granted.add({ person: "reader", zone: "core", level: 1, by: "user", at: now });
      const window = through(hub, { name: "reader", person: "reader", trust: "member" });
      const diffs = [];
      for (let i = 0; i < 10000; i++) {
        const key = "job-" + (1 + i * 7), start = performance.now(), owner = hub.tables.task.get(key);
        const middle = performance.now(), seen = window.tables.task.get(key);
        diffs.push((performance.now()-middle) - (middle-start));
        assert.equal(seen.title, owner.title);
      }
      diffs.sort((a,b) => a-b);
      check("visible read median overhead", diffs[4999], .1);
      check("visible read p99 overhead", diffs[9899], 1);
      break;
    }
    case "18": {
      const { steps, lastCompleteStep } = await import("../core/steps.mjs");
      const file = join(root, "steps"), ring = steps(file);
      const start = performance.now();
      try { for (let i = 0; i < 10000; i++) ring.write("record " + i); }
      finally { ring.close(); }
      check("10000 step writes, mean", (performance.now() - start) / 10, 5, "us");
      assert.match(JSON.stringify(lastCompleteStep(file)), /9999/);
      break;
    }
    case "19": {
      const { readFigures } = await import("../modules/stats/figures.mjs");
      hub.store.run(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<8760)
        INSERT INTO usage(hour,session,account,model,zone,input,read,write,output,cost,turns,nano)
        SELECT (?-n)*3600000,'writer','example','play','core',100,0,0,100,0.01,1,10000000 FROM ids`, Math.floor(now/3600000));
      const figures = await measure("yearly spend by day", 200,
        () => readFigures(hub, { names: ["cost"], since: now-year, until: now, step: "day" }), 5);
      assert.ok(figures.figures[0].value > 0);
      break;
    }
    case "20": {
      const snap = hub.read("boot");
      const compressed = brotliCompressSync(JSON.stringify(snap), { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
      assert.equal(snap.counts.tasks.open, 5000);
      check("first answer", compressed.length, 150000, "bytes");
      break;
    }
    case "21": {
      const { replay } = await import("../modules/board/replay.mjs");
      seedTasks(hub, 2101);
      mail(hub, 30870);
      const film = replay(hub, {}, { owner: true });
      assert.ok(film.messages.length);
      check("initial replay", Buffer.byteLength(JSON.stringify(film)), 2500000, "bytes");
      break;
    }
    case "22": {
      const { next } = await import("../modules/dispatch/aim.mjs");
      const open = Array.from({ length: 5000 }, (_, id) => ({ id, number: id+1, kind: "build", size: "M", priority: 2,
        zone: "core", created: now-year+id, needs: id<1000 ? [] : [id-1000], due: id<200 ? now+3600000 : undefined }));
      const offers = Array.from({ length: 60 }, (_, i) => ({ model: "m" + i, price: 1, places: 1 }));
      const ready = open.slice(0, 1000);
      const chosen = await measure("5000 open tasks and 60 offers", 40, () => next({ open, ready, offers, now }), 5);
      assert.ok(ready.includes(chosen.task) && offers.includes(chosen.offer));
      break;
    }
    case "23": {
      const { mask } = await import("../core/scrub.mjs");
      const text = "checked ".repeat(12500);
      assert.equal(await measure("scrub 100 KB", 1, () => mask(text)), text);
      hub.store.run(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<10000)
        INSERT INTO trouble(class,state,cause,title,first,last,zone) SELECT 'test','open','job-'||n,'Check '||n,?+n*?,?+n*?,'core' FROM ids`,
        now-year, year/10000, now-year, year/10000);
      const rows = await measure("list 10000 incidents", 20, () => hub.read("troubles", { limit: 100 }).rows);
      assert.equal(rows.length, 100);
      break;
    }
    case "24": {
      const listing = await measure("scan 10000 tracked files", 100, tree(), 5);
      assert.equal(listing.split("\n").length, 10000);
      break;
    }
    case "26": {
      const { splitPoints } = await import("../modules/human/split.mjs");
      const order = Array.from({ length: 4000 }, (_, i) => i+1 + ". Check the output").join("\n");
      const parsed = await measure("split 4000 points", 50, () => splitPoints(order), 5);
      assert.equal(parsed.points.length, 4000);
      const list = await measure("pending notices", 5, () => hub.read("notices"));
      assert.deepEqual(list.rows, []);
      break;
    }
    default: assert.fail("Choose a chapter from 06 to 26, or " + parts.join(", "));
  }
}

test("Chapter " + code, { timeout: 58000 }, async t => {
  const missed = [];
  const check = (what, value, limit, unit = "ms") => {
    t.diagnostic(`${what}: ${value.toFixed(3)} ${unit} (limit ${limit})`);
    if (!(value <= limit)) missed.push(what);
  };
  async function measure(name, limit, fn, samples = 21, quantile = .5) {
    const times = [];
    let answer;
    for (let i = 0; i < samples; i++) {
      const start = performance.now();
      answer = await fn();
      times.push(performance.now() - start);
    }
    times.sort((a,b) => a-b);
    check(name, times[Math.ceil(times.length * quantile) - 1], limit);
    return answer;
  }
  if (["16", "25"].includes(code)) {
    const node = performance.now();
    await run(process.execPath, ["-e", ""], { timeout: 2000 });
    t.diagnostic("Node alone: " + (performance.now() - node).toFixed(1) + " ms");
    assert.match(await measure("swarm version", 80, () => cli(["version"]), 3), /orbit-swarm/);
    if (code === "16") assert.match(await measure("swarm help offline", 80, () => cli(["help"]), 3), /swarm COMMAND/);
    else {
      const hub = kernel(t, join(root, "year.db"));
      openZone(hub, "core", {}, "user");
      seedTasks(hub);

      await listen(t, hub);
      const commands = await measure("command table", 20, () => table(hub, { visible: () => true }));
      assert.ok(commands.functions.some(fn => fn.name === "task.list"));
      const tasks = await measure("swarm task list", 120, () => cli(["task", "list", "--json"]), 3);
      assert.match(tasks, /Record/);
    }
  } else await chapter(t, check, measure);
  assert.deepEqual(missed, [], "Over budget: " + missed.join(", "));
});
