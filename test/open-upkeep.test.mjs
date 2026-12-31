import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { MODULES } from "../core/modules.mjs";
import { MODULE_FILE } from "../core/frame.mjs";
import { local } from "../core/rights.mjs";
import { evaluateHousekeepingRow, runUpkeep } from "../modules/watch/maintenance.mjs";
import { stop } from "./kernel.mjs";

function makeHub(t, extra = []) {
  let now = Date.parse("2026-12-31T12:00:00Z");
  const errors = [];
  const hub = new Hub(new Store(":memory:"), {
    now: () => now,
    steady: () => now,
    log: (...args) => errors.push(args.join(" "))
  }).use(...MODULES, ...extra);
  hub.hand = async () => true;
  hub.setTo("dispatch", false);
  hub.setTo("sampling", false);
  t.after(async () => {
    if (!hub.closing) await stop(hub);
    assert.deepEqual(errors, []);
  });
  return { hub, getNow: () => now, setNow: v => { now = v; } };
}

test("periodic upkeep watch runs in separate child process, enforces timeout kill, patience:3, recovery, maxLag overdue, and extension.off", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "open-upkeep-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const modeFile = path.join(dir, "mode.txt");
  const pidFile = path.join(dir, "pid.txt");
  const modFile = path.join(dir, "spare-disk.mjs");

  // Module file modelled on keeper.md spareDisk example
  fs.writeFileSync(modFile, `import fs from "node:fs";
export const spareDisk = {
  name: "spare-disk",
  watch: {
    "backup-drive": {
      every: 60 * 60_000,
      maxLag: 2 * 60 * 60_000,
      patience: 3,
      async look({ backupTo: dir }) {
        fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
        const mode = fs.existsSync(${JSON.stringify(modeFile)}) ? fs.readFileSync(${JSON.stringify(modeFile)}, "utf8").trim() : "ok";
        if (mode === "hang") {
          await new Promise(resolve => setTimeout(resolve, 60_000));
        }
        if (mode === "low") {
          return { ok: false, class: "machine", what: "less than 20 GiB free at " + (dir || "none"), next: "Free space on the backup drive" };
        }
        if (!dir) return { ok: true, what: "no second place configured" };
        return { ok: true, what: "at least 20 GiB free at " + dir };
      }
    }
  }
};
`);

  const loaded = await import(pathToFileURL(modFile).href);
  const mod = loaded.spareDisk;
  Object.defineProperty(mod, MODULE_FILE, { value: modFile });

  const { hub, getNow, setNow } = makeHub(t, [mod]);
  await hub.start();
  hub.setTo("backupTo", "/mnt/backup");

  // Seeded in housekeeping & visible in health.housekeeping.watches
  const seeded = hub.tables.housekeeping.get("watch:backup-drive");
  assert.ok(seeded);
  assert.equal(seeded.every_ms, 60 * 60_000);
  assert.equal(seeded.max_lag_ms, 2 * 60 * 60_000);

  // 1. Healthy run executes in a SEPARATE child process (child PID !== hub PID) and receives read-only settings
  fs.writeFileSync(modeFile, "ok");
  const rOk = await runUpkeep(hub, "backup-drive", { now: getNow() });
  assert.equal(rOk.ok, true);
  assert.notEqual(rOk.pid, process.pid, "file-backed upkeep watch must run in a child process");
  assert.equal(Number(fs.readFileSync(pidFile, "utf8")), rOk.pid);
  assert.match(rOk.what, /at least 20 GiB free at \/mnt\/backup/);

  let health = hub.read("health", {}, local);
  let w = health.housekeeping.watches.find(x => x.name === "backup-drive");
  assert.equal(w.ok, true);
  assert.equal(w.fails, 0);
  assert.equal(w.patience, 3);

  // 2. Patience: 2 failures do NOT open a trouble; 3rd consecutive failure opens trouble
  fs.writeFileSync(modeFile, "low");
  const f1 = await runUpkeep(hub, "backup-drive", { now: getNow() + 1000 });
  assert.equal(f1.ok, false);
  assert.equal(f1.fails, 1);
  assert.equal(f1.trouble, null);
  assert.equal(hub.tables.trouble.first("WHERE thing = 'watch/backup-drive' AND solved IS NULL"), undefined);

  const f2 = await runUpkeep(hub, "backup-drive", { now: getNow() + 2000 });
  assert.equal(f2.fails, 2);
  assert.equal(f2.trouble, null);
  assert.equal(hub.tables.trouble.first("WHERE thing = 'watch/backup-drive' AND solved IS NULL"), undefined);

  const f3 = await runUpkeep(hub, "backup-drive", { now: getNow() + 3000 });
  assert.equal(f3.fails, 3);
  assert.ok(f3.trouble != null, "3rd consecutive failure must open a trouble");
  const tr = hub.tables.trouble.get(f3.trouble);
  assert.equal(tr.class, "machine");
  assert.equal(tr.thing, "watch/backup-drive");
  assert.equal(tr.solved, null);

  health = hub.read("health", {}, local);
  w = health.housekeeping.watches.find(x => x.name === "backup-drive");
  assert.equal(w.ok, false);
  assert.equal(w.fails, 3);
  assert.equal(w.next, "Free space on the backup drive");
  assert.equal(w.trouble, tr.id);

  // 3. Recovery resets fails to 0 and automatically solves the trouble
  fs.writeFileSync(modeFile, "ok");
  const rec = await runUpkeep(hub, "backup-drive", { now: getNow() + 4000 });
  assert.equal(rec.ok, true);
  assert.equal(rec.fails, 0);
  assert.equal(hub.tables.trouble.get(tr.id).state, "solved");

  // 4. Hung check is killed at timeout without stalling the hub, counted as a failure
  fs.writeFileSync(modeFile, "hang");
  const t0 = performance.now();
  const hung = await runUpkeep(hub, "backup-drive", { timeoutMs: 250, now: getNow() + 5000 });
  const elapsed = performance.now() - t0;
  assert.equal(hung.ok, false);
  assert.equal(hung.timedOut, true);
  assert.equal(hung.fails, 1);
  assert.ok(elapsed < 3000, "hung worker must be killed promptly, took " + elapsed + " ms");

  // 5. Overdue (maxLag exceeded) is detected by evaluateHousekeepingRow and listed in health.housekeeping.overdue
  const lateRow = hub.tables.housekeeping.get("watch:backup-drive");
  const overdueAt = lateRow.next_due + lateRow.max_lag_ms + 60_000;
  setNow(overdueAt);
  const evalRes = hub.tx(() => evaluateHousekeepingRow(hub, lateRow, overdueAt));
  assert.equal(evalRes.lag.overdue, true);
  assert.equal(evalRes.emitted.kind, "opened");
  assert.ok(hub.read("health", {}, local).housekeeping.overdue.includes("watch:backup-drive"));

  // 6. extension.off "watch backup-drive" pauses the watch and removes it from overdue
  await hub.do("extension.off", { args: { step: "watch backup-drive", why: "backup drive unplugged" } }, local);
  health = hub.read("health", {}, local);
  assert.equal(health.housekeeping.watches.find(x => x.name === "backup-drive").paused, true);
  assert.equal(health.housekeeping.overdue.includes("watch:backup-drive"), false);
  const skipped = await runUpkeep(hub, "backup-drive", { now: overdueAt + 1000 });
  assert.equal(skipped.skipped, true);

  // Resume via extension.on works cleanly
  await hub.do("extension.on", { args: { step: "watch backup-drive" } }, local);
  assert.equal(hub.read("health", {}, local).housekeeping.watches.find(x => x.name === "backup-drive").paused, false);
});
