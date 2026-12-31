import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { steps } from "../core/steps.mjs";
import {
  writeCrashFile, listCrashFiles, readCrashFile, pruneCrashFiles,
  crashToFault, groupCrashesBySignature, canSkipStep, decideRecovery
} from "../core/crash.mjs";

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crash-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("F6 writeCrashFile reads step ring, masks secrets, computes site/sign and tracks repeat count", t => {
  const stateDir = tmpDir(t);
  fs.mkdirSync(path.join(stateDir, "logs"), { recursive: true });
  fs.writeFileSync(path.join(stateDir, "logs/hub.log"), "ok line\ntoken=sk-ant-1234567890abcdef\n");

  const ring = steps(path.join(stateDir, "steps"));
  ring.write("task on task.done", "T5", "51ab09c2", 1_800_000_000_000);
  ring.write("job repo.land", "T5", "99cc11dd", 1_800_000_001_000);
  ring.close();

  const diag = {
    javascriptStack: {
      message: "TypeError: Cannot read properties of undefined with ghp_abcdef1234567890",
      stack: [
        "    at apply (file:///srv/app/core/ledger.mjs:212:7)",
        "    at receive (file:///srv/app/core/ledger.mjs:88:3)"
      ]
    },
    resourceUsage: { rss: 412 * 1048576 },
    javascriptHeap: { usedMemory: 180 * 1048576 },
    libuv: [{ type: "tcp" }, { type: "tcp" }, { type: "timer" }]
  };

  const first = writeCrashFile({
    stateDir,
    end: { code: 1, signal: null, silent: false },
    upSeconds: 86400,
    now: 1_800_000_005_000,
    diagnostic: diag
  });
  assert.equal(first.record.site, "core/ledger.mjs#apply");
  assert.equal(first.record.step, "job repo.land");
  assert.equal(first.record.trace, "T5");
  assert.equal(first.record.times, 1);
  assert.equal(first.record.memory.rss, 412);
  assert.deepEqual(first.record.handles, { socket: 2, timer: 1 });
  assert.ok(!JSON.stringify(first.record).includes("1234567890abcdef"));
  assert.ok(!JSON.stringify(first.record).includes("abcdef1234567890"));

  // Second crash with same signature (even with same wall timestamp!) uses unique ID and increments times
  const second = writeCrashFile({
    stateDir,
    end: { code: 1, signal: null, silent: false },
    upSeconds: 10,
    now: 1_800_000_005_000,
    diagnostic: diag
  });
  assert.notEqual(second.record.id, first.record.id);
  assert.equal(second.record.sign, first.record.sign);
  assert.equal(second.record.times, 2);

  const groups = groupCrashesBySignature(path.join(stateDir, "crash"));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 2);

  const fault = crashToFault(second.record, { machine: "studio" });
  assert.equal(fault.class, "hub");
  assert.equal(fault.code, "crash");
  assert.equal(fault.thing, "site/core/ledger.mjs#apply");
  assert.equal(fault.trace, "T5");
});

test("F6 a new crash is retained even when its signature first occurred more than 90 days ago", t => {
  const stateDir = tmpDir(t), now = 1_800_000_000_000;
  const old = writeCrashFile({ stateDir, now: now - 91 * 86400000, diagnostic: null });
  const next = writeCrashFile({ stateDir, now, diagnostic: null });
  assert.equal(next.record.times, 2);
  assert.equal(next.record.since, old.record.since);
  assert.deepEqual(listCrashFiles(path.join(stateDir, "crash")), [next.record.id + ".json"]);
});

test("F6 a truncated diagnostic is reported as missing and is never reused", t => {
  const stateDir = tmpDir(t);
  const file = path.join(stateDir, "diagnostic.json");
  fs.writeFileSync(file, '{"broken":');
  const { record } = writeCrashFile({ stateDir });
  assert.match(record.errorAbsent, /unreadable|incomplete/i);
  assert.equal(fs.existsSync(file), false);
});

test("G3 SIGKILL crash records absent diagnostics honestly and retention protects active trouble references", t => {
  const stateDir = tmpDir(t);
  const res = writeCrashFile({
    stateDir,
    end: { code: null, signal: "SIGKILL", silent: false },
    upSeconds: 60,
    now: 1_800_000_000_000,
    diagnostic: null
  });
  assert.equal(res.record.error, null);
  assert.match(res.record.errorAbsent, /SIGKILL/);

  // Protect the first crash file while writing 5 more with maxFiles=2
  const protectedIds = new Set([res.record.id]);
  for (let i = 0; i < 5; i++) {
    writeCrashFile({
      stateDir,
      end: { code: 1, signal: null, silent: false },
      now: 1_800_000_001_000 + i * 1000,
      diagnostic: null,
      protectedIds
    });
  }
  const crashDir = path.join(stateDir, "crash");
  pruneCrashFiles(crashDir, { now: 1_800_000_010_000, maxFiles: 2, protectedIds });
  const surviving = listCrashFiles(crashDir).map(f => f.replace(/\.json$/, ""));
  assert.ok(surviving.includes(res.record.id), "active trouble crash file must be protected");
  assert.equal(surviving.length, 3); // 1 protected + 2 ordinary

  // Ladder check: recoverable step skipped after 2 crashes, security steps never skipped, 5 crashes -> rest
  assert.equal(canSkipStep("job repo.land"), true);
  assert.equal(canSkipStep("verb rights.grant"), false);
  assert.equal(canSkipStep("verb guard.hold"), false);
  assert.equal(canSkipStep("verb trouble.add"), false);
  let state = { mode: "normal", boot: "b1", version: "0.1.0", falls: [], skip: [] };
  for (let i = 1; i <= 5; i++) {
    const d = decideRecovery(state, { at: i * 1000, steady: i * 1000, step: "job repo.land", code: 1 });
    state = { ...state, mode: d.mode, falls: d.falls, skip: d.skip };
    if (i === 2) assert.ok(d.skip.includes("job repo.land"));
    if (i === 5) assert.equal(d.action, "rest");
  }
});

import { crash as keepCrash } from "../core/keep.mjs";
import { Store } from "../core/store.mjs";
import { ReportSender } from "../modules/trouble/report.mjs";

test("F6 keep.mjs:crash delegates to canonical writeCrashFile and feeds ReportSender.preview directly", t => {
  const stateDir = tmpDir(t);
  fs.mkdirSync(path.join(stateDir, "logs"), { recursive: true });
  const ring = steps(path.join(stateDir, "steps"));
  ring.write("job repo.land", "T9", "abc123", 1_800_000_000_000);
  ring.close();
  fs.writeFileSync(path.join(stateDir, "diagnostic.json"), JSON.stringify({
    javascriptStack: { message: "TypeError: Cannot read properties of undefined", stack: ["at apply (core/ledger.mjs:212:7)"] }
  }));

  const row = keepCrash({ code: 1, signal: null }, 7_200_000, { stateDir });
  assert.equal(row.step, "job repo.land");
  assert.equal(row.site, "core/ledger.mjs#apply");
  assert.match(row.sign, /^[0-9a-f]{12}$/);
  assert.equal(row.error.site, "core/ledger.mjs:212");

  const store = new Store(":memory:");
  t.after(() => store.close());
  const draft = new ReportSender(store).preview({ trouble: { id: 7, scope: "zone" }, crash: row, person: "owner", now: 1_800_000_010_000 });
  assert.notEqual(draft.report.id, row.id);
  assert.equal(draft.report.sign, row.sign);
  assert.equal(draft.report.up, 2);
  assert.equal(draft.report.step, "job repo.land");
});

test("F6 writeCrashFile reads across rotated hub.log.1 when hub.log has fewer than 200 lines", t => {
  const stateDir = tmpDir(t);
  fs.mkdirSync(path.join(stateDir, "logs"), { recursive: true });
  fs.writeFileSync(
    path.join(stateDir, "logs/hub.log.1"),
    Array.from({ length: 210 }, (_, i) => i === 209 ? "prior sk-ant-1234567890abcdef" : "old-" + i).join("\n") + "\n"
  );
  fs.writeFileSync(path.join(stateDir, "logs/hub.log"), "fresh-1\nfresh-2\nfresh-3\n");
  const { record } = writeCrashFile({ stateDir, end: { code: 1 }, upSeconds: 5, now: 1_800_000_020_000 });
  assert.equal(record.log.length, 200);
  assert.equal(record.log.at(-1), "fresh-3");
  assert.equal(record.log.at(-3), "fresh-1");
  assert.ok(record.log.some(line => line.includes("old-150")));
  assert.ok(!record.log.some(line => line.includes("1234567890abcdef")));
});
