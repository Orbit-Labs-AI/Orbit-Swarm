// Two hundred cold starts need more than a normal unit-test turn.
import "../home.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Store } from "../../core/store.mjs";
import { Hub } from "../../core/hub.mjs";

const steps = ["row", "event", "order", "answer", "reaction", "cursor", "watch", "due", "follow", "claim", "outside", "done", "reply"];
const batch = 40, kills = 200, total = batch * kills;

async function play(dir, cut, target) {
  const crash = (where, id) => { if (where === cut && id === target) process.kill(process.pid, "SIGKILL"); };
  using other = new DatabaseSync(path.join(dir, "outside.db"));
  other.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; CREATE TABLE IF NOT EXISTS delivered(id INTEGER)");
  using send = other.prepare("INSERT INTO delivered VALUES (?)");
  using find = other.prepare("SELECT id FROM delivered WHERE id=?");
  const db = new Store(path.join(dir, "board.db"));
  const hub = new Hub(db).use({
    name: "remind",
    sql: `CREATE TABLE IF NOT EXISTS reminder(id INTEGER PRIMARY KEY, wake INTEGER,
      reacted INTEGER DEFAULT 0, watched INTEGER DEFAULT 0, rang INTEGER DEFAULT 0,
      counted INTEGER DEFAULT 0, handled INTEGER DEFAULT 0)`,
    tables: { reminder: {} },
    events: { "remind.added": { keep: "year" } },
    on: { "remind.added"(_hub, e) {
      db.run("UPDATE reminder SET reacted=reacted+1 WHERE id=?", e.data.id);
      crash("reaction", e.data.id);
    } },
    watch: { "remind.pending": { open: "SELECT id FROM reminder WHERE watched=0", look(_hub, id) {
      db.run("UPDATE reminder SET watched=watched+1 WHERE id=?", id);
      crash("watch", id);
    } } },
    due: { "remind.time": { table: "reminder", at: "wake", open: "wake IS NOT NULL", run(_hub, row) {
      db.run("UPDATE reminder SET wake=NULL, rang=rang+1 WHERE id=?", row.id);
      crash("due", row.id);
    } } },
    follow: { "remind.count": { made: 1, kinds: ["remind.added"], run(_hub, e) {
      db.run("UPDATE reminder SET counted=counted+1 WHERE id=?", e.data.id);
      crash("follow", e.data.id);
    } } },
    jobs: { "remind.ring": { died: "look", most: 64,
      look(_hub, job) { return find.get(job.data.id) ?? { absent: true, fenced: true }; },
      run(_hub, job) {
        const { id } = job.data;
        crash("claim", id);
        send.run(id);
        crash("outside", id);
        return { id };
      },
      done(_hub, _job, { id }) {
        db.run("UPDATE reminder SET handled=handled+1 WHERE id=?", id);
        crash("done", id);
      },
    } },
  });
  const run = db.run.bind(db);
  db.run = (sql, ...args) => {
    const result = run(sql, ...args);
    if (sql.startsWith("INSERT INTO answer(")) crash("answer", Number(args[2]));
    if (cut === "cursor" && sql.startsWith("UPDATE reader SET seq=") && sql.includes("name='on'") &&
      db.value("SELECT reacted FROM reminder WHERE id=?", target)) crash("cursor", target);
    return result;
  };
  await hub.start();
  const waits = db.all("SELECT id FROM job").map(({ id }) => hub.work.wait(id));
  const end = Math.ceil(target / batch) * batch;
  for (let id = db.value("SELECT max(id) FROM reminder") ?? 1; id <= end; id++) {
    const result = hub.commit(() => {
      hub.tables.reminder.add({ id, wake: 1 });
      crash("row", id);
      hub.emit("remind.added", { ref: "reminder/" + id, data: { id } });
      crash("event", id);
      const job = hub.order("remind.ring", { key: String(id), data: { id } });
      waits.push(job.done);
      crash("order", id);
      return id;
    }, { key: String(id), caller: "test", device: "one", call: "remind/" + id });
    assert.equal(result, id);
    if (cut === "reply" && id === target) { await hub.flushed(); crash("reply", id); }
  }
  await Promise.all(waits);
  for (let slice = 0; slice < 100 && db.value("SELECT min(seq) FROM reader WHERE name IN ('on','follow remind.count')") < hub.seq; slice++)
    await new Promise(resolve => setImmediate(resolve));
  assert.equal(cut, "finish", "did not reach " + cut);
  assert.equal(db.value("SELECT count(*) FROM reminder"), total);
  assert.equal(db.value("SELECT count(*) FROM reminder WHERE reacted=1 AND watched=1 AND rang=1 AND counted=1 AND handled=1"), total);
  assert.equal(db.value("SELECT count(*) FROM event WHERE kind='remind.added'"), total);
  assert.equal(db.value("SELECT count(*) FROM answer WHERE state='done' AND key=body"), total);
  assert.equal(db.value("SELECT count(*) FROM job"), 0);
  assert.equal(db.value("SELECT count(*) FROM stuck"), 0);
  assert.equal(other.prepare("SELECT count(*) FROM delivered").get()["count(*)"], total);
  assert.equal(other.prepare("SELECT count(DISTINCT id) AS n FROM delivered").get().n, total);
  await hub.close();
  db.close();
}

if (process.argv[2] === "writer") await play(process.argv[3], process.argv[4], Number(process.argv[5]));
else test("S80 200 SIGKILLs at each write boundary: 8,000 reminders, no omissions or duplicates", { timeout: 39000 }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kill-reminders-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let seed = 42;
  for (let n = 0; n <= kills; n++) {
    seed = Math.imul(seed, 1664525) + 1013904223 >>> 0;
    const cut = n === kills ? "finish" : steps[n % steps.length];
    const at = n === kills ? total : n * batch + (seed % batch) + 1;
    const result = spawnSync(process.execPath, [import.meta.filename, "writer", dir, cut, String(at)],
      { encoding: "utf8", timeout: 4000, killSignal: "SIGKILL", env: { ...process.env, NODE_TEST_CONTEXT: "" } });
    if (result.error) {
      const bytes = fs.statSync(path.join(dir, "board.db-wal"), { throwIfNoEntry: false })?.size;
      throw Error(`${cut} at ${at}, WAL ${bytes} bytes: ${result.error.message}; ${result.stderr.slice(-800)}`, { cause: result.error });
    }
    assert.equal(n === kills ? result.status : result.signal, n === kills ? 0 : "SIGKILL", cut + " at " + at + ": " + result.stderr.slice(-1500));
  }
});
