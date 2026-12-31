/** Whole-way Ch.06 verification over real boards, CLI, stream, object store, thinning, and schema checks. */
import "../home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { connect } from "../../surface/client.mjs";
import { Hub } from "../../core/hub.mjs";
import { Store } from "../../core/store.mjs";
import { use, start, stop } from "../../core/frame.mjs";

const SWARM_BIN = path.resolve(import.meta.dirname, "../../bin/swarm");

import { testOwnerEnv, trackFolder } from "../cleanup.mjs";

function shortTmp(prefix) {
  const base = os.tmpdir().length > 35 ? "/tmp" : os.tmpdir();
  return fs.mkdtempSync(path.join(base, prefix));
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of [
    "PI_CODING_AGENT", "PI_SESSION_ID", "PI_SESSION_FILE", "SWARM_SESSION", "SWARM_KEY",
    "ORBIT_SESSION", "ORBIT_ZONE", "SWARM_ZONE", "SWARM_DOOR", "REX_AGENT_DEPTH", "REX_BLOCK"
  ]) delete env[k];
  return { ...env, ...testOwnerEnv(), TERM: "xterm", ...extra };
}

function runSwarm(env, args, { allowFail = false, timeout = 20_000 } = {}) {
  try {
    const stdout = execFileSync(process.execPath, [SWARM_BIN, ...args], {
      env, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"]
    });
    let json = null;
    try { json = JSON.parse(stdout); } catch {}
    return { code: 0, stdout, stderr: "", json };
  } catch (err) {
    const stdout = err.stdout?.toString?.("utf8") ?? "";
    const stderr = err.stderr?.toString?.("utf8") ?? err.message ?? "";
    let json = null;
    try { json = JSON.parse(stdout || stderr); } catch {}
    if (!allowFail) throw new Error(`swarm ${args.join(" ")} failed (${err.status}): ${stderr || stdout}`);
    return { code: err.status ?? 1, stdout, stderr, json };
  }
}

test("Ch06 whole-way: P1 after-replay, P9 resting error, E7 tamper & full check, S83 open/closed thinning, backwards clock, missing-digest maybe", { timeout: 18_000 }, async t => {
  const base = shortTmp("sw-k6-");
  trackFolder(base, t);
  const root = path.join(base, "r"), home = path.join(base, "h");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const env = cleanEnv({ HOME: home, SWARM_ROOT: root, SWARM_PORT: "0", SWARM_DEMO: "1" });
  t.after(() => {
    try { runSwarm(env, ["down", "--agents"], { allowFail: true, timeout: 8000 }); } catch {}
    fs.rmSync(base, { recursive: true, force: true });
  });

  runSwarm(env, ["up", "--json"]);
  runSwarm(env, ["zone", "open", "core", "Core", "--json"]);

  // P9 low coupling: resting module error names timestamp, reason and swarm extension show
  runSwarm(env, ["extension", "off", "price", "planned-pause", "--json"]);
  const rested = runSwarm(env, ["price", "list", "--json"], { allowFail: true });
  assert.equal(rested.code, 5);
  assert.match(rested.stderr, /price rests since \d{2}:\d{2} \(planned-pause\): swarm extension show price/);
  assert.match(rested.stderr, /swarm extension show price/);
  runSwarm(env, ["extension", "on", "price", "--json"]);

  // P1 events: follow({ rows: true, after }) replays events after midSeq
  const cli = await connect({ door: path.join(root, "state", "door", "hub.sock"), timeout: 8000 });
  t.after(() => cli.close?.());
  const first = await cli.do("task.add", { zone: "core", title: "before-mid" });
  await cli.do("task.add", { zone: "core", title: "after-mid-1" });
  await cli.do("task.add", { zone: "core", title: "after-mid-2" });
  const replayed = [];
  const ac = new AbortController();
  const it = cli.follow({ rows: true, after: first.seq }, { signal: ac.signal });
  const collect = (async () => {
    for await (const batch of it) {
      replayed.push(batch);
      if (replayed.reduce((n, b) => n + (b.events?.length ?? 0), 0) >= 2) break;
    }
  })().catch(() => {});
  await Promise.race([collect, new Promise(r => setTimeout(r, 1500))]);
  ac.abort();
  it.return?.().catch(() => {});
  await Promise.race([collect, new Promise(r => setTimeout(r, 300))]);
  assert.ok(replayed.reduce((n, b) => n + (b.events?.length ?? 0), 0) >= 2, "follow({after}) must replay missed events");

  // E7 storage: 1-byte tampered disk object fails check --full and returns 404 missing on both reads
  const medFile = path.join(base, "med.bin");
  const buf = Buffer.alloc(96 * 1024);
  for (let i = 0; i < buf.length; i += 4) buf.writeUInt32LE((i * 2654435761 + 17) >>> 0, i);
  fs.writeFileSync(medFile, buf);
  const sha = createHash("sha256").update(buf).digest("hex");
  runSwarm(env, ["write", "core:/e7/med.bin", medFile, "--json"]);
  const objPath = path.join(root, "state", "objects", sha.slice(0, 2), sha);
  const bad = Buffer.from(buf);
  bad[250] ^= 0xff;
  fs.writeFileSync(objPath, bad);

  const chk = runSwarm(env, ["server", "check", "--full", "--json"]);
  assert.equal(chk.json?.ok, false, "server check --full must detect tampered disk object");
  assert.match(chk.json?.check ?? "", new RegExp(sha.slice(0, 8)));

  for (let attempt = 0; attempt < 2; attempt++) {
    const rd = runSwarm(env, ["read", "core:/e7/med.bin", "--json"], { allowFail: true });
    assert.equal(rd.code, 3, "tampered object read must return missing exit code 3");
    assert.equal(rd.json?.error, "missing");
    assert.equal(rd.json?.status, 404);
    assert.doesNotMatch(rd.stderr, /this is a defect of ours/);
  }

  // Time: backwards demo clock jump moves wall backwards while keeping steady monotonic
  const beforeBack = runSwarm(env, ["demo", "clock", "+1h", "--json"]).json;
  const afterBack = runSwarm(env, ["demo", "clock", "-2h", "--json"]).json;
  assert.ok(afterBack.wall < beforeBack.wall, "negative demo clock must move wall backwards");
  assert.ok(afterBack.steady >= beforeBack.steady, "steady clock must remain monotonic");

  // S83 thinning: open trouble preserves its detail without blocking unrelated events or closed troubles
  const trOpen = runSwarm(env, ["trouble", "add", "open-tr", "--thing", "disk/o1", "--class", "hub", "--zone", "core", "--json"]).json;
  const trClosed = runSwarm(env, ["trouble", "add", "closed-tr", "--thing", "disk/c1", "--class", "hub", "--zone", "core", "--json"]).json;
  runSwarm(env, ["trouble", "close", String(trClosed.id), "fixed", "--json"]);
  runSwarm(env, ["task", "add", "s83-expirable", "--zone", "core", "--json"]);

  let db = new DatabaseSync(path.join(root, "state", "board.db"));
  const openLog = db.prepare("SELECT log FROM trouble WHERE id = ?").get(trOpen.id)?.log;
  const closedLog = db.prepare("SELECT log FROM trouble WHERE id = ?").get(trClosed.id)?.log;
  db.prepare("UPDATE event SET detail = 'OPEN-KEEP' WHERE seq = ?").run(openLog);
  db.prepare("UPDATE event SET detail = 'CLOSED-DROP' WHERE seq = ?").run(closedLog);
  const evMax = db.prepare("SELECT max(seq) AS mx FROM event").get().mx;
  db.close();

  runSwarm(env, ["demo", "clock", "+35d", "--json"]);
  runSwarm(env, ["demo", "clock", "+200d", "--json"]);
  runSwarm(env, ["demo", "clock", "+200d", "--json"]);
  await new Promise(r => setTimeout(r, 800));

  db = new DatabaseSync(path.join(root, "state", "board.db"), { readOnly: true });
  const openEv = db.prepare("SELECT seq, detail FROM event WHERE seq = ?").get(openLog);
  const closedEv = db.prepare("SELECT seq, detail FROM event WHERE seq = ?").get(closedLog);
  const oldWaits = db.prepare("SELECT count(*) AS c FROM event WHERE seq <= ? AND kind = 'task.waits'").get(evMax).c;
  db.close();
  assert.equal(openEv?.detail, "OPEN-KEEP", "open trouble evidence must stay pinned");
  assert.equal(closedEv?.detail ?? null, null, "closed trouble detail must be cleared or pruned");
  assert.equal(oldWaits, 0, "unrelated expired events after an open trouble must be thinned");

  // Versions: persisted answer without call digest returns 409 maybe instead of re-executing
  runSwarm(env, ["task", "add", "once-seed", "--zone", "core", "--once", "k-empty-call", "--json"]);
  runSwarm(env, ["down", "--agents"]);
  db = new DatabaseSync(path.join(root, "state", "board.db"));
  db.prepare("UPDATE answer SET call = '' WHERE key LIKE '%k-empty-call%'").run();
  db.close();
  runSwarm(env, ["up", "--json"]);
  const retry = runSwarm(env, ["task", "add", "once-seed", "--zone", "core", "--once", "k-empty-call", "--json"], { allowFail: true });
  assert.equal(retry.code, 5);
  assert.equal(retry.json?.error, "maybe");
});

test("Ch06 versions: dropping or renaming a column rests the module without silently altering the table", async t => {
  const dir = shortTmp("sw-ver-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, "board.db");

  const h1 = new Hub(new Store(dbPath));
  use(h1, [{ name: "vermod", sql: "CREATE TABLE IF NOT EXISTS ver_t (id TEXT PRIMARY KEY, alpha TEXT, beta INTEGER)", tables: { ver_t: { key: "id" } } }]);
  await h1.start();
  await start(h1);
  h1.commit(() => h1.tables.ver_t.put({ id: "r1", alpha: "hello", beta: 42 }));
  await stop(h1);
  await h1.close?.();
  h1.store.close();

  const h2 = new Hub(new Store(dbPath));
  use(h2, [{ name: "vermod", sql: "CREATE TABLE IF NOT EXISTS ver_t (id TEXT PRIMARY KEY, alpha2 TEXT, beta INTEGER)", tables: { ver_t: { key: "id" } } }]);
  await h2.start();
  await start(h2);
  const cols = h2.store.all("PRAGMA table_info(ver_t)").map(c => c.name);
  assert.ok(h2.resting.has("vermod"), "breaking schema change must rest the module");
  assert.match(h2.resting.get("vermod"), /alpha.*dropped or renamed/);
  assert.deepEqual(cols, ["id", "alpha", "beta"]);
  await stop(h2);
  await h2.close?.();
  h2.store.close();
});
