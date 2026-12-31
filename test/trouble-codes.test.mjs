import "./home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { kernel, person } from "./kernel.mjs";
import { CODES, mapAdapterFault } from "../modules/trouble/codes.mjs";
import { KIND_TO_CODE, resolveCode } from "../modules/trouble/admission.mjs";
import { fault } from "../harness/wire.mjs";
import { checkDisk, checkWal, checkMemory, checkHandles, checkNetworkAway, probeFront } from "../modules/watch/monitor.mjs";
import { auditObjects } from "../modules/watch/maintenance.mjs";
import { checkMachineFaults } from "../modules/machine.mjs";
import { recordFlood } from "../core/http.mjs";
import { reportSecretSeen } from "../core/scrub.mjs";
import { checkAllowanceBurn } from "../modules/allowance.mjs";
import { checkModelsAvailable } from "../modules/session/models.mjs";
import { checkMemoryKill, checkStreamSlow, report as reportSession } from "../modules/session/runtime.mjs";
import { recordServiceFailure } from "../modules/repo/sync.mjs";
import { checkRepoObjects, isBrokenObjectsError } from "../modules/repo/maintenance.mjs";
import { checkSameCheckAuthors, checkDurationRegression } from "../modules/check/registry.mjs";
import { detectModelRegression } from "../modules/stats/advice.mjs";
import { Peers } from "../modules/peer.mjs";
import { claimNotYou } from "../modules/human/proof.mjs";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { MODULES } from "../core/modules.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function walkSourceFiles(dirs) {
  const out = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.name.endsWith(".mjs") || ent.name.endsWith(".js")) out.push(full);
    }
  }
  for (const d of dirs) walk(path.join(REPO_ROOT, d));
  return out;
}

test("OPS-09 CI: every entry in CODES has a genuine producer outside codes.mjs, told.mjs, and trouble internals", () => {
  const excluded = new Set([
    "modules/trouble/codes.mjs",
    "modules/log/told.mjs",
    "modules/trouble/behind.mjs",
    "modules/trouble/repair.mjs",
    "modules/trouble/response.mjs"
  ]);
  const files = walkSourceFiles(["core", "modules", "harness", "surface", "host", "bin"])
    .map(full => ({
      file: path.relative(REPO_ROOT, full).replaceAll("\\", "/"),
      lines: fs.readFileSync(full, "utf8").split("\n")
    }))
    .filter(({ file }) => !excluded.has(file));

  const producerPattern = /code\s*[:=]|take\(|emit\(|fault\(|return\s+\{|FRONT_STAGE_CODES|signal:|class\s*[:=]|register\(/;
  const missing = [];

  for (const key of Object.keys(CODES)) {
    const [, code] = key.split("/");
    let found = false;
    for (const { file, lines } of files) {
      // admission.mjs KIND_TO_CODE fallback does not count as a primary producer (except hub/unknown).
      if (file === "modules/trouble/admission.mjs" && code !== "unknown") continue;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.includes('"' + code + '"') || line.includes("'" + code + "'") || line.includes(key)) {
          const ctx = lines.slice(Math.max(0, i - 5), i + 3).join(" ");
          if (producerPattern.test(ctx)) {
            found = true;
            break;
          }
        }
      }
      if (found) break;
    }
    if (!found) missing.push(key);
  }

  assert.deepEqual(missing, [], "CODES entries lacking a genuine producer: " + missing.join(", "));
});

test("OPS-09: KIND_TO_CODE maps internal code-less events to valid CODES entries without masking hub.fault unknown", t => {
  const validCodes = new Set(Object.values(CODES).map(c => c.code));
  for (const [kind, code] of Object.entries(KIND_TO_CODE)) {
    assert.ok(validCodes.has(code), `KIND_TO_CODE["${kind}"] = "${code}" must exist in CODES`);
  }
  assert.equal(resolveCode({ kind: "session.still" }), "still");
  assert.equal(resolveCode({ kind: "session.stuck" }), "empty.turns");
  assert.equal(resolveCode({ kind: "repo.red" }), "trunk.red");
  assert.equal(resolveCode({ kind: "hub.wal" }), "wal.grows");
  assert.equal(resolveCode({ kind: "hub.fault" }), "unknown");
  assert.equal(resolveCode({ kind: "session.still", code: "prompt.waits" }), "prompt.waits");

  const hub = kernel(t);
  person(hub, "ada", { state: "working", zone: "core" });
  hub.emit("session.still", { ref: "session/ada", zone: "core", level: 2, data: { who: "ada" } });
  const row = hub.tables.trouble.first("WHERE session='ada'");
  assert.equal(row.code, "still");
  assert.equal(hub.events.count("kind='session.still' AND code='still'"), 1);
});

test("OPS-09 runtime: hub/avalanche trips at 1000 events/min per trace and excludes declared bulkImport", t => {
  const hub = kernel(t);
  // Bulk import is excluded per trouble.md.
  hub.tx(() => {
    for (let i = 0; i < 1005; i++) {
      hub.emit("task.changed", { by: "hub", trace: "T-bulk", data: { bulkImport: true, n: i } });
    }
  });
  assert.equal(hub.events.count("kind='hub.loop' AND code='avalanche'"), 0);

  // Regular trace hitting 1000 events within 60 seconds emits hub/avalanche once and opens a trouble.
  hub.tx(() => {
    for (let i = 0; i < 1002; i++) {
      hub.emit("task.changed", { by: "hub", trace: "T-storm", data: { n: i } });
    }
  });
  const ev = hub.events.first("WHERE kind='hub.loop' AND code='avalanche'");
  assert.ok(ev, "1000 events/min on one trace must emit hub.loop with code avalanche");
  assert.equal(ev.class, "hub");
  assert.equal(ev.level, 3);
  assert.equal(ev.trace, "T-storm");
  assert.equal(hub.events.count("kind='hub.loop' AND code='avalanche'"), 1, "avalanche emits once per 60s window");
  const tr = hub.tables.trouble.first("WHERE class='hub' AND code='avalanche'");
  assert.ok(tr, "avalanche must open a hub/avalanche trouble");
});

test("OPS-09 runtime: network/certificate.ending emits 14d, 3d, 1d warnings and auto-solves on renewal", async t => {
  const hub = kernel(t);
  const now = hub.now();
  const url = "https://front.example.test";

  await probeFront(hub, { publicUrl: url, now, probeFn: async () => ({ ok: true, stage: "ok", certDays: 14, keyDays: 200 }) });
  const ev14 = hub.events.all("WHERE kind='network.cert' AND code='certificate.ending'");
  assert.equal(ev14.length, 1);
  assert.equal(ev14[0].level, 2);
  assert.equal(ev14[0].data.tier, 14);

  // Repeated probe inside 14d tier does not re-emit.
  await probeFront(hub, { publicUrl: url, now: now + 60_000, probeFn: async () => ({ ok: true, stage: "ok", certDays: 10, keyDays: 200 }) });
  assert.equal(hub.events.count("kind='network.cert' AND code='certificate.ending'"), 1);

  // Crossing 3d and 1d tiers escalates to level 3.
  await probeFront(hub, { publicUrl: url, now: now + 120_000, probeFn: async () => ({ ok: true, stage: "ok", certDays: 3, keyDays: 200 }) });
  await probeFront(hub, { publicUrl: url, now: now + 180_000, probeFn: async () => ({ ok: true, stage: "ok", certDays: 1, keyDays: 200 }) });
  const all = hub.events.all("WHERE kind='network.cert' AND code='certificate.ending' ORDER BY seq");
  assert.deepEqual(all.map(e => [e.data.tier, e.level]), [[14, 2], [3, 3], [1, 3]]);

  const openCert = hub.tables.trouble.first("WHERE class='network' AND code='certificate.ending' AND solved IS NULL");
  assert.ok(openCert);

  // Renewal auto-solves the trouble.
  await probeFront(hub, { publicUrl: url, now: now + 240_000, probeFn: async () => ({ ok: true, stage: "ok", certDays: 90, keyDays: 200 }) });
  assert.equal(hub.tables.trouble.get(openCert.id).state, "solved");
});

test("OPS-09 runtime: data/wal.grows emits wal.grows above 256 MiB and 512 MiB thresholds", async t => {
  const hub = kernel(t);
  const res = await checkWal(hub, { walBytes: 300 * 2 ** 20 });
  assert.equal(res.decision.emitFault, true);
  const ev = hub.events.first("WHERE kind='hub.wal' AND code='wal.grows'");
  assert.ok(ev);
  assert.equal(ev.class, "data");
  assert.equal(ev.level, 2);
  assert.ok(hub.tables.trouble.first("WHERE class='data' AND code='wal.grows'"));
});

test("OPS-09 runtime: access/flood records rate flood and escalates after 10 minutes sustained", t => {
  const hub = kernel(t);
  const t0 = hub.now();
  const e1 = recordFlood(hub, "203.0.113.9", "/api/stream", t0);
  assert.ok(e1);
  assert.equal(e1.class, "access");
  assert.equal(e1.code, "flood");
  assert.equal(e1.level, 2);

  // Within 60s, rate-limited from re-emitting.
  assert.equal(recordFlood(hub, "203.0.113.9", "/api/stream", t0 + 10_000), null);

  // After 10 minutes sustained, escalates to level 3.
  const e2 = recordFlood(hub, "203.0.113.9", "/api/stream", t0 + 601_000);
  assert.ok(e2);
  assert.equal(e2.level, 3);
  assert.ok(hub.tables.trouble.first("WHERE class='access' AND code='flood'"));
});

test("OPS-09 runtime: access/secret.seen emits level-3 fault without exposing raw secret", t => {
  const hub = kernel(t);
  const ev = reportSecretSeen(hub, { where: "commit", ref: "repo/core", zone: "core", file: "config.env", pushed: false });
  assert.ok(ev);
  assert.equal(ev.class, "access");
  assert.equal(ev.code, "secret.seen");
  assert.equal(ev.level, 3);
  assert.ok(hub.tables.trouble.first("WHERE class='access' AND code='secret.seen'"));
});

test("OPS-09 runtime: harness/wire fault produces provider/slow, provider/forbidden, provider/model.gone, provider/failing, crash/start.failed", t => {
  const hub = kernel(t);

  const fSlow = fault({ message: "provider slow: no first token before response timeout" });
  assert.equal(fSlow.class, "provider");
  assert.equal(fSlow.code, "slow");
  assert.deepEqual(mapAdapterFault(fSlow.class, { provider: "anthropic", machine: "here", code: fSlow.code }),
    { class: "provider", code: "slow", thing: "provider/anthropic@here" });

  const fForbidden = fault({ message: "HTTP 403 Forbidden: service not available in your region" });
  assert.equal(fForbidden.class, "login");
  assert.equal(fForbidden.code, "forbidden");
  assert.deepEqual(mapAdapterFault(fForbidden.class, { account: "claude", code: fForbidden.code }),
    { class: "provider", code: "forbidden", thing: "account/claude" });

  const fGone = fault({ message: "model_not_found: requested model is no longer available" });
  assert.equal(fGone.class, "provider");
  assert.equal(fGone.code, "model.gone");
  assert.deepEqual(mapAdapterFault(fGone.class, { provider: "openai", machine: "here", code: fGone.code }),
    { class: "provider", code: "model.gone", thing: "provider/openai@here" });

  const fStart = fault({ code: "ENOENT", message: "spawn claude ENOENT failed to start" });
  assert.equal(fStart.class, "program");
  assert.equal(fStart.code, "start.failed");
  assert.deepEqual(mapAdapterFault(fStart.class, { session: "ada", code: fStart.code }),
    { class: "crash", code: "start.failed", thing: "session/ada" });

  // Stream silence helper triggers provider/slow at 120s first-byte or 60s mid-stream silence.
  person(hub, "ben", { state: "working", zone: "core", harness: "claude" });
  const ben = hub.tables.session.get("ben");
  assert.equal(checkStreamSlow(hub, ben, { firstByteMs: 30_000, silentMs: 10_000 }), null);
  const slowEv = checkStreamSlow(hub, ben, { firstByteMs: 125_000 });
  assert.equal(slowEv.class, "provider");
  assert.equal(slowEv.code, "slow");
  assert.ok(hub.tables.trouble.first("WHERE class='provider' AND code='slow'"));
});

test("OPS-09 runtime: machine, network, allowance, provider, crash, test, repo, data, hub detectors", async t => {
  const hub = kernel(t);
  const now = hub.now();

  // machine/cpu.short (2 min sustained load/core > 1.5), machine/memory.short (30 s pressure > 1), machine/power.low (<20% battery)
  assert.equal(checkMachineFaults(hub, { cores: 4, load: 8, pressure: 2, charging: false, battery: 0.15 }, now).map(e => e.code).join(","), "power.low");
  assert.equal(checkMachineFaults(hub, { cores: 4, load: 8, pressure: 2, charging: false, battery: 0.15 }, now + 31_000).map(e => e.code).join(","), "memory.short");
  assert.equal(checkMachineFaults(hub, { cores: 4, load: 8, pressure: 2, charging: false, battery: 0.15 }, now + 125_000).map(e => e.code).join(","), "cpu.short");

  // machine/handles.short (>= 80% handles)
  const hRes = checkHandles(hub, { openHandles: 900, maxHandles: 1000, now });
  assert.equal(hRes.ok, false);
  assert.ok(hub.tables.trouble.first("WHERE class='machine' AND code='handles.short'"));

  // machine/disk.short (< 20 GiB)
  await checkDisk(hub, { freeBytes: 12 * 2 ** 30, now });
  assert.ok(hub.tables.trouble.first("WHERE class='machine' AND code='disk.short'"));

  // network/net.away (2 unrelated external addresses fail within 30 s)
  assert.equal(checkNetworkAway(hub, { host: "api.alpha.test", now }).away, false);
  assert.equal(checkNetworkAway(hub, { host: "api.beta.test", now: now + 5_000 }).away, true);
  assert.ok(hub.tables.trouble.first("WHERE class='network' AND code='net.away'"));

  // network/line.unsteady (5 drops in 10 min)
  const peers = new Peers(hub, { id: "here", pin: "a".repeat(64) });
  for (let i = 0; i < 4; i++) assert.equal(peers.recordDrop("remote-a", new Error("ECONNRESET"), now + i * 10_000).unsteady, false);
  assert.equal(peers.recordDrop("remote-a", new Error("ECONNRESET"), now + 50_000).unsteady, true);
  assert.ok(hub.tables.trouble.first("WHERE class='network' AND code='line.unsteady'"));

  // allowance/burning (>50% usage by one agent)
  const hour = Math.floor(now / 3_600_000) * 3_600_000;
  hub.store.run(
    "INSERT INTO usage(hour,account,model,session,zone,role,person,harness,machine,input,output,read,write,turns,nano,unpriced) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    hour, "acct-burn", "m1", "hog", "core", "build", "user", "claude", "here", 9000, 1000, 0, 0, 10, 0, 0
  );
  hub.store.run(
    "INSERT INTO usage(hour,account,model,session,zone,role,person,harness,machine,input,output,read,write,turns,nano,unpriced) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    hour, "acct-burn", "m1", "other", "core", "build", "user", "claude", "here", 1000, 0, 0, 0, 1, 0, 0
  );
  const burnEv = checkAllowanceBurn(hub, "acct-burn", { used: 0.7, resets: now + 7_200_000, projected: now + 1_800_000, window: "5h" }, now);
  assert.equal(burnEv.code, "burning");
  assert.ok(hub.tables.trouble.first("WHERE class='allowance' AND code='burning'"));

  // provider/model.gone
  checkModelsAvailable(hub, "claude", ["claude-a", "claude-b"]);
  const gone = checkModelsAvailable(hub, "claude", ["claude-a"]);
  assert.equal(gone.length, 1);
  assert.equal(gone[0].code, "model.gone");

  // provider/service.away (3 failures in 60 s)
  assert.equal(recordServiceFailure(hub, "github", new Error("502"), { now }), null);
  assert.equal(recordServiceFailure(hub, "github", new Error("502"), { now: now + 5_000 }), null);
  const svcEv = recordServiceFailure(hub, "github", new Error("502"), { now: now + 10_000 });
  assert.equal(svcEv.code, "service.away");

  // provider/answer.empty (2 consecutive empty done turns)
  person(hub, "cora", { state: "working", zone: "core", harness: "claude" });
  const shiftRow = { session: "cora", n: 1, task: null, account: "claude", request: {} };
  const emptyReport = { at: now, states: [], heard: [], used: [], faults: [], from: [], limits: [], turns: 1, odd: 0, said: "", ended: { how: "done" } };
  reportSession(hub, hub.tables.session.get("cora"), emptyReport, shiftRow);
  assert.equal(hub.tables.trouble.count("code='answer.empty'"), 0);
  reportSession(hub, hub.tables.session.get("cora"), { ...emptyReport, at: now + 1000 }, shiftRow);
  assert.equal(hub.tables.trouble.count("code='answer.empty'"), 1);

  // crash/killed.memory (SIGKILL under memory pressure)
  hub.live.machine = { cpu: false, memory: true };
  const oomEv = checkMemoryKill(hub, hub.tables.session.get("cora"), { code: 137, why: "SIGKILL" });
  assert.equal(oomEv.code, "killed.memory");

  // test/same.check (3 distinct authors within 24h) & test/slower (2 consecutive >= 3x median)
  const checkRow = { id: 42, zone: "core", name: "unit", version: 1, state: "on" };
  assert.equal(checkSameCheckAuthors(hub, checkRow, "alice", now), null);
  assert.equal(checkSameCheckAuthors(hub, checkRow, "bob", now + 1000), null);
  const sameEv = checkSameCheckAuthors(hub, checkRow, "carol", now + 2000);
  assert.equal(sameEv.code, "same.check");

  for (const s of [10, 10, 10, 10, 10]) assert.equal(checkDurationRegression(hub, checkRow, { took: s }), null);
  assert.equal(checkDurationRegression(hub, checkRow, { took: 35 }), null);
  const slowChk = checkDurationRegression(hub, checkRow, { took: 36 });
  assert.equal(slowChk.code, "slower");

  // repository/objects.broken (damaged git repo + error classifier)
  assert.equal(isBrokenObjectsError(new Error("fatal: bad object 123456")), true);
  const badRepo = fs.mkdtempSync(path.join(os.tmpdir(), "bad-repo-"));
  t.after(() => fs.rmSync(badRepo, { recursive: true, force: true }));
  execFileSync("git", ["init", "--bare", badRepo], { stdio: "ignore" });
  fs.mkdirSync(path.join(badRepo, "objects", "aa"), { recursive: true });
  fs.writeFileSync(path.join(badRepo, "objects", "aa", "0".repeat(38)), "corrupt-bytes");
  const fsckRes = await checkRepoObjects(hub, { id: "repo-bad", zone: "core" }, { dir: badRepo });
  assert.equal(fsckRes.ok, false);
  assert.ok(hub.tables.trouble.first("WHERE class='repository' AND code='objects.broken'"));

  // data/object.missing (external object missing on disk)
  const fakeDigest = "f".repeat(64);
  hub.store.run("INSERT INTO object(digest,bytes,form,body,kept,at,used) VALUES (?,12,2,NULL,1,?,?)", fakeDigest, now, now);
  const auditRes = auditObjects(hub, { sampleRate: 1, now });
  assert.equal(auditRes.missing.length, 1);
  assert.ok(hub.tables.trouble.first("WHERE class='data' AND code='object.missing'"));

  // hub/leak (12 consecutive rising hourly RSS minimums)
  for (let h = 0; h < 12; h++) {
    checkMemory(hub, {
      now: now + h * 3_600_000,
      usage: { rss: (100 + h * 10) * 2 ** 20, heapUsed: 50 * 2 ** 20 },
      mostMb: 4096,
      requestRestart: () => {}
    });
  }
  assert.ok(hub.tables.trouble.first("WHERE class='hub' AND code='leak'"));

  // provider/model.worse (15pp drop with non-overlapping 95% CIs)
  for (let i = 0; i < 30; i++) {
    const id = "T-b-" + i;
    hub.tables.task.add({ id, number: 1000 + i, zone: "core", kind: "work", class: "plain", size: "M", state: "done", title: id, by: "user", person: "user", created: now - 200_000, changed: now - 100_000 });
    hub.store.run(
      "INSERT INTO course(task,life,zone,begun,ended,how,parts,rounds,planned,judged,author,model,harness,judge,nano,unpriced,tokens,unknown) VALUES (?,1,'core',?,?,'done','{}',?,0,1,'user','m-regress','claude','j',0,0,100,0)",
      id, now - 200_000 + i, now - 100_000 + i, i < 28 ? 0 : 1
    );
  }
  for (let i = 0; i < 30; i++) {
    const id = "T-a-" + i;
    hub.tables.task.add({ id, number: 2000 + i, zone: "core", kind: "work", class: "plain", size: "M", state: "done", title: id, by: "user", person: "user", created: now - 50_000, changed: now - 10_000 });
    hub.store.run(
      "INSERT INTO course(task,life,zone,begun,ended,how,parts,rounds,planned,judged,author,model,harness,judge,nano,unpriced,tokens,unknown) VALUES (?,1,'core',?,?,'done','{}',?,0,1,'user','m-regress','claude','j',0,0,100,0)",
      id, now - 50_000 + i, now - 10_000 + i, i < 8 ? 0 : 1
    );
  }
  const regressed = detectModelRegression(hub, { now, openTrouble: true, splitAt: now - 60_000 });
  assert.equal(regressed.length, 1);
  assert.equal(regressed[0].model, "m-regress");
  assert.ok(hub.tables.trouble.first("WHERE class='provider' AND code='model.worse'"));

  // access/not.you via claimNotYou
  const raised = hub.modules.human.raise(hub, {
    zone: "core", type: "allow", source: "test/not-you", cause: "test:not-you",
    title: "Allow action", why: "Testing not.you", to: ["user"], choices: ["yes", "no"]
  });
  hub.tables.notice.set(raised.id, {
    state: "done", answers: [{ by: "user", choice: "yes", proof: "terminal", at: now }]
  });
  const noticeId = raised.id;
  const disputeReport = claimNotYou(hub, noticeId, { name: "user", person: "user", role: "user", proof: "device" });
  assert.equal(disputeReport.troubleOpened, true);
  assert.ok(hub.tables.trouble.first("WHERE class='access' AND code='not.you'"));

  // hub/slower (3 slow commands > 1000 ms within 1 hour)
  let fakeSteady = 1_000;
  const slowStore = new Store(":memory:");
  const slowHub = new Hub(slowStore, { steady: () => fakeSteady });
  t.after(() => slowHub.close());
  slowHub.use(...MODULES);
  for (let i = 0; i < 3; i++) {
    slowHub.measure("cmd.heavy", () => { fakeSteady += 1_200; });
  }
  const slowEv = slowHub.events.first("WHERE kind='hub.heavy' AND code='slower'");
  assert.ok(slowEv, "3 commands > 1000 ms in 1 h must emit hub/slower");
  assert.equal(slowEv.class, "hub");
  assert.ok(slowHub.tables.trouble.first("WHERE class='hub' AND code='slower'"));
});
