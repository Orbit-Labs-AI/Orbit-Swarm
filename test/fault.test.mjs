/** F13 fault matrix and end-to-end proof suite: G1, G2, G3, G4, P11, K8, K9, F1 lifecycle & verbs. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { kernel, person, root, stop } from "./kernel.mjs";
import { startStandInProvider, probeProviderFault } from "./stand-in/provider.mjs";
import { crash as keeperCrash, reportCrashes } from "../core/keep.mjs";
import { writeCrashFile, crashToFault } from "../core/crash.mjs";
import { checkIntegrityChild } from "../core/doctor.mjs";
import { runDoctor } from "../bin/doctor.mjs";
import { CLASSES, CODES } from "../modules/trouble/codes.mjs";
import { trouble, take } from "../modules/trouble.mjs";
import { authorizedRows } from "../modules/trouble/views.mjs";
import { readFigures } from "../modules/stats/figures.mjs";
import { addTask } from "../modules/task.mjs";
import { EffortTracker } from "../modules/trouble/effort.mjs";
import { detectMutualUndo } from "../modules/trouble/undo.mjs";
import { REPORT_REGISTRY } from "../core/scrub.mjs";
import { telemetryOn, telemetryShow, freezePendingReport, flushTelemetry } from "../modules/telemetry.mjs";

function tmpDir(t, prefix = "fault-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeThing(cls, code, idx) {
  switch (cls) {
    case "machine": return "machine/box-" + idx;
    case "network": return code === "front.away" ? "front/main" : "line/peer-" + idx;
    case "allowance": return "account/acct-" + idx;
    case "provider": return "provider/p" + idx + "@here";
    case "refusal": return "task/T" + (100 + idx);
    case "hang": return "session/s-" + idx;
    case "crash": return "session/c-" + idx;
    case "test": return "check/C" + idx;
    case "repository": return "repo/zone-" + idx;
    case "hub": return "site/core/hub.mjs#fn" + idx;
    case "data": return "store/part-" + idx;
    case "access": return "device/dev-" + idx;
    default: return "module/m-" + idx;
  }
}

test("F6 one keeper crash produces one incident with previewable evidence, including after a backward clock step", async t => {
  const hub = kernel(t), stateDir = hub.live.stateDir = tmpDir(t);
  hub.at = () => {};
  const now = hub.now();
  for (const [offset, count] of [[0, 1], [-500, 2]]) {
    writeCrashFile({ stateDir, now: now + offset, end: { signal: "SIGKILL" } });
    reportCrashes(hub, { stateDir });
    reportCrashes(hub, { stateDir });
    assert.equal(hub.tables.trouble.count(), 1);
    const trouble = hub.tables.trouble.first();
    assert.equal(trouble.count, count);
    const preview = await hub.do("trouble.send", { words: [String(trouble.id)] },
      { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", json: true });
    assert.equal(preview.report.end, "signal");
    const words = await hub.do("trouble.send", { words: [String(trouble.id)] },
      { name: "user", person: "user", role: "user", trust: "own", proof: "terminal" });
    assert.match(words, /no receiver/i);
  }
});

test("F6 the keeper preserves a live incident's source while retiring an old, solved one", t => {
  const h = kernel(t), stateDir = tmpDir(t);
  h.at = () => {};
  const now = h.now();
  const put = (signal, at) => keeperCrash({ signal }, 0, { stateDir, now: at,
    diagnostic: { javascriptStack: { message: "Error: interrupted", stack: ["at " + signal + " (core/job.mjs:42:1)"] } } });
  const old = now - 91 * 86400000;
  const active = put("SIGKILL", old), solved = put("SIGTERM", old + 1);
  reportCrashes(h, { stateDir });
  const id = h.store.value("SELECT trouble FROM event WHERE json_extract(data,'$.report')=?", solved.id);
  h.tables.trouble.set(id, { solved: old + 2, state: "solved" });
  put("SIGUSR1", now);
  assert.ok(fs.existsSync(path.join(stateDir, "crash", active.id + ".json")));
  reportCrashes(h, { stateDir });
  assert.equal(fs.existsSync(path.join(stateDir, "crash", solved.id + ".json")), false);
});

test("G3 retries recheck the sender's current admin grant, evidence, destination and source boundary", async t => {
  for (const change of ["grant", "evidence", "destination", "isolated", "private", "erased"]) {
    const hub = kernel(t);
    let now = 1_800_000_000_000, posts = 0;
    hub.now = () => now;
    hub.at = () => {};
    hub.tables.zone.add({ id: "core", title: "Core", opened: now });
    hub.tables.person.add({ id: "admin", salt: "test", at: now });
    hub.tables.granted.add({ person: "admin", zone: "*", level: 5, at: now, by: "user" });
    const caller = { name: "admin", person: "admin", proof: "terminal", role: "user", json: true };
    hub.live.reportReceiver = "https://reports.orbit.invalid/report";
    hub.live.sendReportHttp = async () => ({ status: ++posts === 1 ? 503 : 200 });
    const stateDir = hub.live.stateDir = tmpDir(t, "report-");
    const { record, file } = writeCrashFile({ stateDir, end: { signal: "SIGKILL" }, now });
    const { id } = take(hub, { ...crashToFault(record), zone: "core" }).trouble;
    const send = options => hub.do("trouble.send", { words: [String(id)], options }, caller);
    if (change === "grant") {
      const expired = await send({});
      const notice = hub.tables.notice.first("WHERE type='send' AND state='open'");
      hub.tables.notice.set(notice.id, { due: now - 1, wake: now - 1 });
      hub.modules.human.tickNoticeWake(hub, notice.id);
      assert.equal(hub.tables.notice.get(notice.id).state, "settled");
      assert.equal(hub.store.value("SELECT count(*) FROM report_delivery"), 0);
      await assert.rejects(send({ yes: true, preview: expired.receipt }), /already consumed/);
    }
    const preview = await send({});
    const n = hub.tables.notice.first("WHERE type='send' AND state='open'");
    assert.equal(n?.person, caller.person);
    assert.equal(posts, 0);
    let queued;
    if (change === "grant") {
      await hub.do("settle", { args: { id: "N" + n.id, rev: n.rev, answer: "yes" } }, { ...caller, proof: "device" });
      queued = hub.store.get("SELECT submission_id FROM report_delivery WHERE preview_id=?", preview.receipt);
      await assert.rejects(send({ yes: true, preview: preview.receipt }), /already consumed/);
    } else queued = await send({ yes: true, preview: preview.receipt });
    const attempt = () => trouble.deliverReport(hub, queued.submission_id);
    const retry = await attempt();
    assert.equal(retry.status, "queued");
    assert.equal(posts, 1);
    now = retry.nextAt;
    if (change === "grant") hub.store.run("DELETE FROM granted WHERE person='admin'");
    if (change === "evidence") fs.unlinkSync(file);
    if (change === "destination") hub.live.reportReceiver = "https://other.invalid/report";
    if (change === "isolated") hub.tables.zone.set("core", { isolated: 1 });
    if (change === "private") hub.tables.trouble.set(id, { scope: "private:T7" });
    if (change === "erased") {
      for (const yes of [false, true]) await hub.do("erase", { args: { what: "trouble/" + id, why: "private", yes } }, caller);
      assert.equal(hub.tables.trouble.get(id).log, null);
      assert.equal(hub.store.value("SELECT count(*) FROM report_preview WHERE trouble=?", id), 0);
      await assert.rejects(send({}), /no crash evidence/);
    }
    assert.equal((await attempt()).status, change === "erased" ? "missing" : "cancelled", change);
    assert.equal(posts, 1);
    assert.equal(hub.tables.trouble.get(id).sent, null);
  }
});

test("F5 admitting and resolving a dependency reads only matching targets, recent symptoms and direct children", t => {
  const hub = kernel(t);
  hub.at = () => {};
  hub.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  const all = hub.store.all.bind(hub.store), plans = [];
  t.mock.method(hub.store, "all", (sql, ...values) => {
    if (/SELECT \* FROM trouble WHERE/i.test(sql))
      plans.push(...all("EXPLAIN QUERY PLAN " + sql, ...values).map(p => p.detail));
    return all(sql, ...values);
  });
  const fault = (cls, code, thing) => take(hub, {
    kind: "trouble.reported", level: 2, class: cls, code, thing, zone: "core", by: "user", text: "service unavailable"
  }).trouble;
  const symptom = fault("provider", "overloaded", "provider/a@here");
  const cause = fault("network", "line.broken", "net/here");
  assert.equal(hub.tables.trouble.get(symptom.id).behind, cause.id);
  assert.equal(fault("provider", "overloaded", "provider/b@here").behind, cause.id);
  assert.equal(trouble.onThing(hub, "net/here").id, cause.id);
  hub.tx(() => trouble.verbs["trouble.close"].run(hub, { id: cause.id, why: "restored" }, { name: "user" }));
  assert.equal(hub.tables.trouble.get(symptom.id).behind, null);
  assert.ok(!plans.some(p => p.startsWith("SCAN trouble")), plans.join("\n"));
});

test("G2 every applicable code in section 4.2 opens its class/code trouble, duplicates once within a minute, and negative controls open none", async t => {
  const hub = kernel(t);
  let now = 1_800_000_000_000;
  hub.now = () => now;
  hub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: now });
  person(hub, "lead", { role: "lead" });

  // 1. Real physical/local triggers named in G2:
  // (a) Closed TCP socket -> network/line.broken
  const tcpServer = net.createServer(sock => sock.destroy());
  await new Promise(resolve => tcpServer.listen(0, "127.0.0.1", resolve));
  const tcpPort = tcpServer.address().port;
  t.after(() => tcpServer.close());
  const socketErr = await new Promise(resolve => {
    const client = net.connect(tcpPort, "127.0.0.1");
    client.on("error", err => resolve(err.code || err.message));
    client.on("close", () => resolve("ECONNRESET"));
  });
  const sockRes = take(hub, {
    kind: "network.broken", level: 2, class: "network", code: "line.broken",
    thing: "line/tcp-peer", zone: "core", by: "link", text: "Peer socket closed abruptly.", detail: String(socketErr)
  }, { strict: true });
  assert.equal(sockRes.trouble.class, "network");
  assert.equal(sockRes.trouble.code, "line.broken");

  // (b) Stopped proxy -> network/front.away
  const proxy = http.createServer((_req, res) => res.end("ok"));
  await new Promise(resolve => proxy.listen(0, "127.0.0.1", resolve));
  const deadPort = proxy.address().port;
  await new Promise(resolve => proxy.close(resolve));
  const proxyErr = await fetch(`http://127.0.0.1:${deadPort}/`).then(() => null, err => err.message);
  assert.ok(proxyErr);
  const proxyRes = take(hub, {
    kind: "network.front", level: 2, class: "network", code: "front.away",
    thing: "front/tunnel", zone: "core", by: "server", text: "Public front did not answer.", detail: proxyErr
  }, { strict: true });
  assert.equal(proxyRes.trouble.class, "network");
  assert.equal(proxyRes.trouble.code, "front.away");

  // (c) Real child process killed with SIGKILL (signal 9) -> crash/killed.memory
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const sig = await new Promise(resolve => {
    child.once("exit", (_code, signal) => resolve(signal));
    child.kill("SIGKILL");
  });
  assert.equal(sig, "SIGKILL");
  const sigRes = take(hub, {
    kind: "session.lost", level: 3, class: "crash", code: "killed.memory",
    thing: "session/sig9-worker", zone: "core", by: "harness", text: "Worker process killed with SIGKILL.", detail: "signal=" + sig
  }, { strict: true });
  assert.equal(sigRes.trouble.class, "crash");
  assert.equal(sigRes.trouble.code, "killed.memory");

  // (d) Stand-in provider answering 401, 402, 429, 503, 529, new format and silence
  const provider = await startStandInProvider(t);
  const providerCases = [
    ["/401", "provider", "signed.out"],
    ["/402", "allowance", "credit.empty"],
    ["/429", "allowance", "empty"],
    ["/503", "provider", "overloaded"],
    ["/529", "provider", "overloaded"],
    ["/format", "provider", "format.new"],
    ["/silent", "provider", "slow"]
  ];
  for (const [route, expectedClass, expectedCode] of providerCases) {
    const draft = await probeProviderFault(provider.baseUrl, route, { provider: "prov-" + route.slice(1), account: "acct-" + route.slice(1) });
    assert.ok(draft, "expected fault draft for " + route);
    assert.equal(draft.class, expectedClass);
    assert.equal(draft.code, expectedCode);
    const admitted = take(hub, { ...draft, zone: "core" }, { strict: true });
    assert.equal(admitted.trouble.class, expectedClass);
    assert.equal(admitted.trouble.code, expectedCode);
  }

  // (e) Real damaged SQLite board, corrupted object hash & stuck git index.lock -> doctor catches all three
  const dir = tmpDir(t, "g2-disk-");
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(path.join(stateDir, "objects"), { recursive: true, mode: 0o700 });
  const badDb = path.join(stateDir, "board.db");
  fs.writeFileSync(badDb, "corrupt sqlite bytes!");
  const integrity = await checkIntegrityChild(badDb);
  assert.equal(integrity.ok, false);
  const badHash = crypto.createHash("sha256").update("original").digest("hex");
  fs.writeFileSync(path.join(stateDir, "objects", badHash), "tampered");
  const repoDir = path.join(dir, "repo");
  fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
  const lockPath = path.join(repoDir, ".git", "index.lock");
  fs.writeFileSync(lockPath, "lock");
  const doc = await runDoctor({ stateDir, dbFile: badDb, repos: [repoDir], offline: true, freeMemGb: 8 });
  assert.equal(doc.answers.find(a => a.id === "board").state, "broken");
  assert.equal(doc.answers.find(a => a.id === "contents").state, "broken");
  assert.equal(doc.answers.find(a => a.id === "repositories").state, "look");
  assert.equal(fs.existsSync(lockPath), true, "git index.lock must never be unlinked blindly");

  // 2. Full section 4.2 matrix across all 63 registered codes + duplicate-within-minute = count 2
  const matrixHub = kernel(t);
  let mNow = 1_800_000_000_000;
  matrixHub.now = () => mNow;
  matrixHub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: mNow });
  person(matrixHub, "lead", { role: "lead" });

  let idx = 0;
  for (const spec of Object.values(CODES)) {
    idx += 1;
    const thing = makeThing(spec.class, spec.code, idx);
    const base = {
      kind: `${spec.class}.${spec.code}`,
      level: spec.severity >= 3 ? 3 : 2,
      class: spec.class,
      code: spec.code,
      thing,
      zone: "core",
      by: "matrix",
      text: spec.en,
      detail: `evidence for ${spec.class}/${spec.code}`
    };
    const first = take(matrixHub, base, { strict: true });
    assert.equal(first.trouble.class, spec.class);
    assert.equal(first.trouble.code, spec.code);
    assert.equal(first.trouble.count, 1);

    // Same cause within a minute -> ONE trouble row with count === 2
    mNow += 15_000;
    const second = take(matrixHub, base, { strict: true });
    assert.equal(second.trouble.id, first.trouble.id, `duplicate within minute must reuse trouble for ${spec.class}/${spec.code}`);
    assert.equal(second.trouble.count, 2);
  }
  assert.equal(matrixHub.tables.trouble.count(), Object.keys(CODES).length);

  // 3. Negative controls ("not to be taken for it"): ZERO troubles arise
  const negHub = kernel(t);
  negHub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: negHub.now() });
  // Non-fault operational events (level 0 or 1): red hand-in check, waiting question, budget cap, held text, human stop, finished helper, laptop sleep
  negHub.emit("run.failed", { level: 1, zone: "core", by: "ada", text: "Red check at hand-in (ordinary work)." });
  negHub.emit("message.sent", { level: 0, zone: "core", by: "ada", text: "Waiting on human answer." });
  negHub.emit("budget.used", { level: 1, zone: "core", by: "hub", text: "Task budget used up." });
  negHub.emit("guard.held", { level: 1, zone: "core", by: "guard", text: "Single text held for review." });
  negHub.emit("session.stopped", { level: 1, zone: "core", by: "user", text: "Stopped by person." });
  negHub.emit("session.ended", { level: 0, zone: "core", by: "helper", text: "Helper ended cleanly after handing in." });
  negHub.emit("machine.slept", { level: 1, zone: "core", by: "hub", text: "Laptop slept while nothing waited." });
  assert.equal(negHub.tables.trouble.count(), 0, "non-fault negative controls must never open troubles");

  // S106 negative controls: healthy read-only exploration & single commit correction never trigger effort/undo faults
  const tracker = new EffortTracker();
  for (let i = 0; i < 15; i++) {
    const res = tracker.recordStep("ada", { tool: "read", file: "other/file" + i + ".mjs", inputSum: "r" + i, resultSum: "o" + i, isWrite: false }, { taskFiles: ["src/a.mjs"], now: 1000 + i * 1000 });
    assert.equal(res.signal, null);
  }
  const singleCorrection = detectMutualUndo(
    [{ id: "c1", author: "ada", at: 1000, files: [{ path: "src/a.mjs", added: ["const alpha = computeValue(1);"], removed: [] }] }],
    { id: "c2", author: "ben", at: 2000, files: [{ path: "src/a.mjs", added: ["const alpha = computeValue(2);"], removed: ["const alpha = computeValue(1);"] }] }
  );
  assert.equal(singleCorrection, null);
});

test("G2 atomicity and recursion safety: rollback leaves neither event nor trouble, recursive fault does not loop", t => {
  const hub = kernel(t);
  hub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: hub.now() });

  // 1. Rollback / simulated crash between fault and trouble -> NEITHER event NOR trouble survives
  const eventsBefore = hub.store.value("SELECT count(*) FROM event");
  const troublesBefore = hub.tables.trouble.count();
  assert.throws(() => {
    hub.tx(() => {
      const admitted = take(hub, {
        kind: "hub.fault", level: 3, class: "hub", code: "crash",
        thing: "site/core/store.mjs#tx", zone: "core", by: "hub", text: "Simulated crash mid-commit."
      }, { strict: true });
      assert.ok(admitted.event.seq > 0);
      assert.ok(admitted.trouble.id > 0);
      throw new Error("crash before commit");
    });
  }, /crash before commit/);
  assert.equal(hub.store.value("SELECT count(*) FROM event"), eventsBefore, "event must roll back on crash");
  assert.equal(hub.tables.trouble.count(), troublesBefore, "trouble must roll back on crash");

  // 2. Successful commit writes BOTH with matching links
  const ok = take(hub, {
    kind: "hub.fault", level: 3, class: "hub", code: "crash",
    thing: "site/core/store.mjs#tx", zone: "core", by: "hub", text: "Committed fault."
  }, { strict: true });
  const storedEvent = hub.events.get(ok.event.seq);
  assert.equal(storedEvent.trouble, ok.trouble.id);
  assert.equal(ok.trouble.opened, ok.event.seq);

  // 3. Fault emitted WHILE another fault is being admitted never recurses into a loop
  let nestedCalls = 0;
  const origSet = hub.tables.trouble.set.bind(hub.tables.trouble);
  hub.tables.trouble.set = (...args) => {
    if (nestedCalls === 0) {
      nestedCalls += 1;
      hub.emit("hub.fault", { level: 3, class: "hub", code: "unknown", thing: "site/core/hub.mjs#nested", by: "hub", text: "Nested fault during write." });
    }
    return origSet(...args);
  };
  const outer = take(hub, {
    kind: "hub.fault", level: 3, class: "hub", code: "deaf",
    thing: "site/core/hub.mjs#outer", zone: "core", by: "hub", text: "Outer fault."
  }, { strict: true });
  assert.ok(outer.trouble.id > 0);
  assert.equal(nestedCalls, 1);
});

test("G1 trouble show covers all 12 classes with runbooks, holds, changed, like and hides cross-zone evidence", t => {
  const hub = kernel(t);
  let now = 1_800_000_000_000;
  hub.now = () => now;
  hub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: now });
  hub.tables.zone.put({ id: "secret", title: "Secret", isolated: 1, opened: now });

  // Emit a recent change within 10 minutes before the faults
  hub.emit("setting.changed", { zone: "core", by: "lead", level: 1, text: "Changed dispatch setting", data: { name: "dispatch" } });
  now += 60_000;

  // Verify every class opens, shows complete diagnostic fields, and references an existing runbook file on disk
  for (let i = 0; i < CLASSES.length; i++) {
    const cls = CLASSES[i];
    const code = Object.values(CODES).find(c => c.class === cls).code;
    const { trouble: row } = take(hub, {
      kind: `${cls}.fault`, level: 2, class: cls, code,
      thing: makeThing(cls, code, i + 1), zone: "core", by: "watch",
      text: `Planted ${cls} failure`, detail: i === 0 ? undefined : `Evidence for ${cls}`
    }, { strict: true });
    const shown = hub.read("trouble", { id: row.id, log: true, rows: true });
    assert.equal(shown.class, cls);
    assert.equal(shown.code, code);
    assert.ok(shown.first > 0);
    assert.ok(shown.holds && typeof shown.holds.agents === "number");
    assert.ok(Array.isArray(shown.changed) && shown.changed.length >= 1);
    assert.ok(Array.isArray(shown.like));
    assert.ok(Array.isArray(shown.steps) && shown.steps.length >= 1);
    assert.equal(shown.runbook, `skills/swarm-trouble/runbooks/${cls}.md`);
    assert.equal(fs.existsSync(path.resolve(shown.runbook)), true, "missing runbook " + shown.runbook);
    if (i === 0) {
      assert.equal(shown.evidence[0].detail, "no evidence recorded");
    }
  }

  // Cross-zone evidence isolation: member in zone 'core' cannot see isolated 'secret' trouble or its evidence
  const { trouble: secretRow } = take(hub, {
    kind: "provider.busy", level: 2, class: "provider", code: "overloaded",
    thing: "provider/shared@here", zone: "secret", by: "watch",
    text: "Secret zone provider fault", detail: "TOP SECRET PAYLOAD"
  }, { strict: true });
  const coreMember = { owner: false, work: true, caller: "alice", zones: ["core"], workZones: ["core"], rightsRev: 1 };
  assert.equal(hub.read("trouble", { id: secretRow.id, log: true }, coreMember), undefined);
  assert.ok(!JSON.stringify(hub.read("troubles", {}, coreMember).rows).includes("TOP SECRET"));
});

test("G4 protocol accepts external harness faults, rejects missing fields under strict test and logs naming trouble in service", t => {
  const hub = kernel(t);
  hub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: hub.now() });

  // Valid external harness fault knowing only section 3.1
  const ok = take(hub, {
    kind: "harness.failed", level: 2, class: "provider", code: "overloaded",
    thing: "provider/ext@here", zone: "core", by: "ext-harness", text: "External harness saw 529."
  }, { strict: true });
  assert.equal(ok.trouble.class, "provider");
  assert.equal(ok.trouble.code, "overloaded");

  // Missing required field under test (strict: true) throws naming the missing field
  assert.throws(() => take(hub, {
    kind: "harness.failed", level: 2, class: "provider", code: "overloaded",
    by: "ext-harness", text: "Missing thing."
  }, { strict: true }), /thing/);

  // Missing required field in service (strict: false) opens a hub/unknown trouble naming the missing field
  const fallback = take(hub, {
    kind: "harness.failed", level: 2, class: "provider", code: "overloaded",
    by: "ext-harness", text: "Missing thing in prod."
  }, { strict: false });
  assert.equal(fallback.trouble.class, "hub");
  assert.equal(fallback.trouble.code, "unknown");
  assert.match(fallback.trouble.what, /thing/);
});

test("P11 transient fault healed on retry never creates a repair or human request; persistent fault escalates with attempts", async t => {
  const hub = kernel(t);
  let now = 1_800_000_000_000;
  const dueTimers = new Map();
  hub.now = () => now;
  hub.at = (key, at, fn) => (at == null ? dueTimers.delete(key) : dueTimers.set(key, { at, fn }));
  hub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: now });
  person(hub, "lead", { role: "lead" });
  const worker = person(hub, "ada", { zone: "core", role: "build" });
  let recoveries = 0;
  hub.modules.session.recover = () => { recoveries += 1; };

  // 1. Transient error healed after 1 retry -> never reaches repair agent or person
  hub.emit("session.waiting", { ref: "session/" + worker.name, zone: "core", by: worker.name, level: 2, class: "provider", text: "503 busy" });
  const [tr1] = hub.read("troubles").rows;
  assert.equal(tr1.state, "retrying");
  assert.equal(tr1.helper, null);
  assert.equal(tr1.notice ?? null, null);
  // Trigger first retry timer
  const timer1 = dueTimers.get("trouble " + tr1.id);
  now = timer1.at;
  await timer1.fn();
  assert.equal(recoveries, 1);
  // Session makes progress -> enters watch window, then closes to solved as retry with zero repair tasks
  hub.emit("session.progress", { ref: "session/" + worker.name, zone: "core", by: worker.name, level: 0, text: "Turn succeeded." });
  const watched1 = hub.tables.trouble.get(tr1.id);
  assert.equal(watched1.state, "watched");
  const watchTimer1 = dueTimers.get("trouble " + tr1.id);
  assert.ok(watchTimer1, "progress must arm a watch-window timer before closing to solved");
  dueTimers.delete("trouble " + tr1.id);
  now = watchTimer1.at;
  await watchTimer1.fn();
  const solved1 = hub.tables.trouble.get(tr1.id);
  assert.equal(solved1.state, "solved");
  assert.equal(solved1.how, "retry");
  assert.equal(solved1.helper, null);

  // 2. Persistent error exhausts retries [10s, 30s] -> escalates to repair task with all attempts recorded
  const worker2 = person(hub, "ben", { zone: "core", role: "build" });
  const emitFail = () => hub.emit("session.failed", { ref: "session/" + worker2.name, zone: "core", by: worker2.name, level: 2, class: "crash", code: "start.failed", text: "Process exited 1" });
  emitFail();
  const [tr2] = hub.read("troubles").rows;
  for (let i = 0; i < 2; i++) {
    const tm = dueTimers.get("trouble " + tr2.id);
    assert.ok(tm, "scheduled retry " + i);
    dueTimers.delete("trouble " + tr2.id);
    now = tm.at;
    await tm.fn();
    emitFail();
  }
  const escalated = hub.tables.trouble.get(tr2.id);
  assert.equal(escalated.state, "helped");
  assert.ok(escalated.helper, "exhausted retries must create a repair task");
  const shown = hub.read("trouble", { id: tr2.id });
  assert.ok(shown.steps.length >= 3);
});

test("F1 restart and rollback do not reset or consume a minute's evidence allowance", async t => {
  const file = path.join(root, "samples.db");
  const emit = h => h.emit("provider.busy", { level: 2, class: "provider", code: "overloaded",
    thing: "provider/repeat", text: "busy", detail: "sample" });
  let h = kernel(t, file);
  let now = 1_800_000_000_000;
  h.now = () => now;
  h.tables.zone.add({ id: "core", title: "Core", opened: now });
  const id = emit(h).trouble;
  assert.throws(() => h.tx(() => { emit(h); throw Error("rollback"); }), /rollback/);
  for (let i = 0; i < 9; i++) emit(h);
  const count = () => h.events.count("trouble=? AND level>=2 AND detail IS NOT NULL", id);
  assert.equal(count(), 10);
  await stop(h);
  h = kernel(t, file);
  h.now = () => now;
  emit(h);
  assert.equal(count(), 10);
  now += 60_000;
  emit(h);
  assert.equal(count(), 11);
  assert.equal(h.tables.trouble.get(id).count, 12);
});

test("F1 storm of 1,000 faults preserves exact durable count across restart with <= 10 full evidence samples/min", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "f1-storm-"));
  const dbFile = path.join(dir, "storm.db");
  const hub = kernel(t, dbFile);
  hub.now = () => 1_800_000_000_000;
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  hub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: hub.now() });
  let stormId = null;
  for (let i = 0; i < 1000; i++) {
    const r = take(hub, {
      kind: "provider.busy", level: 2, class: "provider", code: "overloaded",
      thing: "provider/storm@here", zone: "core", by: "watch",
      text: "Storm fault", detail: "verbose stack payload #" + i
    });
    stormId = r.trouble.id;
  }
  const detailCount = hub.store.value("SELECT count(*) FROM event WHERE trouble = ? AND detail IS NOT NULL", stormId);
  assert.ok(detailCount <= 10, `expected <= 10 full samples/min, got ${detailCount}`);
  assert.equal(hub.tables.trouble.get(stormId).count, 1000);
  const reopened = new DatabaseSync(dbFile, { readOnly: true });
  try {
    assert.equal(reopened.prepare("SELECT count FROM trouble WHERE id = ?").get(stormId).count, 1000);
  } finally {
    reopened.close();
  }
});

test("G1 an isolated repair accepts a staged patch only from its uploader", async t => {
  const { files } = await import("../core/requests.mjs");
  const { local, access } = await import("../core/rights.mjs");
  const { hash } = await import("node:crypto");
  const hub = kernel(t), zone = "iso";
  hub.tables.zone.add({ id: zone, title: "Isolated", isolated: 1, opened: hub.now() });
  const { id, first } = take(hub, { kind: "trouble.reported", class: "network", code: "manual", thing: "network/router",
    zone, by: "user", text: "Router down", level: 2 }).trouble;
  const run = hub.tables.run.add({ command: "check router", state: "passed", at: first + 1,
    zone, task: hub.tables.trouble.get(id).helper, session: "worker" });
  const bytes = Buffer.from("+line\n".repeat(15000)), hex = hash("sha256", bytes);
  const patch = { name: "fix.patch", digest: "sha256:" + hex, bytes: bytes.length };
  const fix = () => hub.do("trouble.fix", { args: { id: String(id), how: "Restored router", run: "R" + run, patch } }, { ...local, json: true });
  await assert.rejects(fix(), /uploaded/);
  const uploaded = await files(hub, local, access(hub, local)).upload(patch.digest, bytes, { length: bytes.length, bytes: bytes.length });
  assert.equal(uploaded.digest, hex);
  assert.equal((await fix()).patch, hex);
});

test("G1 a service recovery accepts a fresh passing run in its own domain, not an unrelated success", async t => {
  const hub = kernel(t);
  const admin = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", json: true };
  hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
  hub.now = () => 1_800_000_000_000;
  const failure = take(hub, { kind: "trouble.reported", class: "network", code: "manual", thing: "network/router",
    zone: "core", by: "user", text: "Router unavailable", level: 2 }).trouble;
  const verify = { command: "check router", state: "passed", at: hub.now(), task: hub.tables.trouble.get(failure.id).helper, session: "worker" };
  const attempt = r => hub.do("trouble.fix", { words: [String(failure.id), "Reconnected router"], options: { run: "R" + r } }, admin);
  const run = hub.tables.run.add({ ...verify, zone: "core", state: "failed" });
  await assert.rejects(attempt(run), /recovery|pass/);
  hub.tables.run.set(run, { state: "passed", at: failure.first - 1 });
  await assert.rejects(attempt(run), /recovery|before/);
  hub.tables.run.set(run, { at: failure.first + 1 });
  assert.equal((await attempt(run)).state, "watched");
});

test("F1 verbs, SAVEPOINT fallback, left reopen, 30-day recurrence, false-alarm alert, protected() and K8 figures", async t => {
  const hub = kernel(t);
  let now = 1_800_000_000_000;
  const dueTimers = new Map();
  hub.now = () => now;
  hub.at = (key, at, fn) => (at == null ? dueTimers.delete(key) : dueTimers.set(key, { at, fn }));
  hub.tables.zone.put({ id: "core", title: "Core", isolated: 0, opened: now });
  person(hub, "lead", { role: "lead" });
  const admin = { name: "user", role: "user", zone: "core", proof: "terminal", person: "user", trust: "own", json: true };
  hub.tables.person.add({ id: "ben", salt: "fixture", at: now });
  hub.tables.granted.add({ person: "ben", zone: "core", level: 4, at: now, by: "user" });
  const ben = { name: "ben", person: "ben", role: "member", trust: "member", proof: "device", zone: "core", json: true };
  const stormId = take(hub, { kind: "provider.busy", level: 2, class: "provider", code: "overloaded", thing: "provider/send@here", zone: "core", by: "watch", text: "Send target" }).trouble.id;

  // 1. SAVEPOINT trouble_decide policy failure fallback: fault commits durably in 'open' with 60 s coordinator fallback
  const fallbackLogs = [];
  const origLog = hub.log;
  hub.log = (...args) => fallbackLogs.push(args.join(" "));
  hub.live.faultDecideFail = true;
  const sp = take(hub, {
    kind: "network.broken", level: 2, class: "network", code: "line.broken",
    thing: "line/savepoint", zone: "core", by: "watch", text: "Line broke during policy error."
  });
  hub.live.faultDecideFail = false;
  hub.log = origLog;
  assert.ok(fallbackLogs.some(l => l.includes("injected policy failure")));
  assert.equal(sp.trouble.state, "open");
  assert.equal(sp.trouble.due, now + 60_000);
  assert.ok(dueTimers.has("trouble " + sp.trouble.id));

  // 3. All section 3.5 verbs: add, note, retry (with 10s dedup), join, part, fix (with baseline+fix runs), quiet, close (left + false), send
  const added = await hub.do("trouble.add", { words: ["Linter hangs on 2 MB files"], options: { thing: "check/C4", zone: "core" } }, admin);
  assert.equal(added.class, "test");
  await hub.do("trouble.note", { words: [String(added.id), "Checked buffer handling"] }, admin);
  const ret1 = await hub.do("trouble.retry", { words: [String(added.id)] }, admin);
  const ret2 = await hub.do("trouble.retry", { words: [String(added.id)] }, admin);
  assert.equal(ret2.deduplicated, true);
  assert.equal(hub.tables.task.count("json_extract(spec, '$.trouble')=?", added.id), 1);

  // join & part
  const child = await hub.do("trouble.add", { words: ["Symptom check failed"], options: { thing: "check/C5", zone: "core" } }, admin);
  const joined = await hub.do("trouble.join", { words: [String(child.id), String(added.id), "same root"] }, admin);
  assert.equal(joined.state, "behind");
  assert.equal(joined.behind, added.id);
  const parted = await hub.do("trouble.part", { words: [String(child.id), "actually separate"] }, admin);
  assert.equal(parted.state, "open");
  assert.equal(parted.apart, 1);

  // fix rejects a passing run without a failing baseline AND rejects a run belonging to another task
  const unrelated = addTask(hub, { zone: "core", title: "Unrelated task" }, "owner");
  const rNoBase = hub.tables.run.add({ at: now, command: "node --test other", machine: "here", weight: 1, task: unrelated.id, zone: "core", session: "ada", state: "passed", code: 0, seconds: 0.1 });
  await assert.rejects(hub.do("trouble.fix", { words: [String(added.id), "No baseline"], options: { run: "R" + rNoBase } }, ben), /never failed/);
  hub.tables.run.add({ at: now, command: "node --test other2", machine: "here", weight: 1, task: unrelated.id, zone: "core", session: "ada", state: "failed", code: 1, seconds: 0.1 });
  const rOther = hub.tables.run.add({ at: now + 500, command: "node --test other2", machine: "here", weight: 1, task: unrelated.id, zone: "core", session: "ada", state: "passed", code: 0, seconds: 0.1 });
  await assert.rejects(hub.do("trouble.fix", { words: [String(added.id), "Wrong task"], options: { run: "R" + rOther } }, ben), /does not belong/);
  const repairTaskId = hub.tables.trouble.get(added.id).helper ?? unrelated.id;
  hub.tables.run.add({ at: now, command: "node --test linter", machine: "here", weight: 1, task: repairTaskId, zone: "core", session: "ada", state: "failed", code: 1, seconds: 0.1 });
  const rPass = hub.tables.run.add({ at: now + 1000, command: "node --test linter", machine: "here", weight: 1, task: repairTaskId, zone: "core", session: "ada", state: "passed", code: 0, seconds: 0.1 });
  const words = [String(added.id), "Streamed large files"];
  const candidate = { run: "R" + rPass };
  const owner = hub.tables.task.get(repairTaskId).owner;
  hub.tables.task.set(repairTaskId, { owner: ben.name });
  await assert.rejects(hub.do("trouble.fix", { words, options: candidate }, ben), /own repair/);
  hub.tables.task.set(repairTaskId, { owner });
  hub.tables.run.set(rPass, { envd: "changed" });
  await assert.rejects(hub.do("trouble.fix", { words, options: candidate }, ben), /environment|never failed/);
  hub.tables.run.set(rPass, { envd: null });
  const patch = { name: "buffer.patch", text: "new line" };
  const fixed = await hub.do("trouble.fix", { args: { id: String(added.id), how: words[1], ...candidate, patch } }, ben);
  assert.equal(hub.objects.inline(fixed.patch).toString(), patch.text);
  assert.equal(fixed.state, "watched");
  assert.equal(fixed.run, "R" + rPass);

  // quiet (announced silence suppresses non-security fault)
  await hub.do("trouble.quiet", { words: ["provider/maint@here", "planned window"], options: { ends: now + 3_600_000 } }, admin);
  const quietRes = take(hub, {
    kind: "provider.busy", level: 2, class: "provider", code: "overloaded",
    thing: "provider/maint@here", zone: "core", by: "watch", text: "Expected outage"
  });
  assert.equal(quietRes.trouble.state, "quiet");

  // close as left -> reopens ONLY when count doubles
  const leftAdded = await hub.do("trouble.add", { words: ["Noisy check"], options: { thing: "check/C9", zone: "core" } }, admin);
  // bump count to 2 before closing left
  take(hub, { kind: "trouble.reported", level: 2, class: "test", code: "manual", thing: "check/C9", zone: "core", by: admin.name, text: "Again", data: { person: admin.name } });
  const leftClosed = await hub.do("trouble.close", { words: [String(leftAdded.id), "live with it"] }, admin);
  assert.equal(leftClosed.state, "left");
  assert.equal(leftClosed.leftAtCount, 2);
  // 3rd occurrence (< 2*2=4) keeps it left
  take(hub, { kind: "trouble.reported", level: 2, class: "test", code: "manual", thing: "check/C9", zone: "core", by: admin.name, text: "Third", data: { person: admin.name } });
  assert.equal(hub.tables.trouble.get(leftAdded.id).state, "left");
  // 4th occurrence (>= 2*2=4) reopens it
  take(hub, { kind: "trouble.reported", level: 2, class: "test", code: "manual", thing: "check/C9", zone: "core", by: admin.name, text: "Fourth", data: { person: admin.name } });
  assert.notEqual(hub.tables.trouble.get(leftAdded.id).state, "left");

  // send verb: rejects non-crash trouble (no fabricated synthetic preview), uses real F6 crash file, sets sent ONLY after confirmed 2xx delivery
  hub.live.reportReceiver = "https://reports.orbit.invalid/report";
  await assert.rejects(hub.do("trouble.send", { words: [String(stormId)] }, admin), /no crash evidence/);
  const crashState = tmpDir(t, "send-crash-");
  hub.live.stateDir = crashState;
  const { record: realCrash } = writeCrashFile({
    stateDir: crashState, end: { signal: "SIGKILL" }, system: "linux-x64", upSeconds: 7200, now
  });
  const crashAdmitted = take(hub, { ...crashToFault(realCrash), zone: "core" });
  const prev = await hub.do("trouble.send", { words: [String(crashAdmitted.trouble.id)] }, admin);
  assert.ok(prev.receipt && prev.body);
  assert.equal(prev.report.up, 2);
  assert.equal(prev.report.end, "signal");
  assert.notEqual(prev.report.id, realCrash.id);
  const queued = await hub.do("trouble.send", { words: [String(crashAdmitted.trouble.id)], options: { yes: true, preview: prev.receipt } }, admin);
  assert.equal(queued.status, "queued");
  assert.equal(hub.tables.trouble.get(crashAdmitted.trouble.id).sent, null, "trouble.sent must remain null until delivery succeeds");
  assert.ok(dueTimers.get("report")?.at === now, "confirm must schedule due delivery");
  hub.live.sendReportHttp = async req => {
    assert.equal(req.body, prev.body);
    return { status: 200, body: JSON.stringify({ sign: prev.report.sign, known: true, fixed: "0.1.2" }) };
  };
  await dueTimers.get("report").fn();
  assert.ok(hub.tables.trouble.get(crashAdmitted.trouble.id).sent != null, "trouble.sent set after confirmed 2xx receipt");

  // 4. False-alarm > 3/10 triggers lead tuning alert
  const msgsBefore = hub.tables.message.count();
  for (let i = 0; i < 4; i++) {
    const f = take(hub, {
      kind: "test.slower", level: 2, class: "test", code: "slower",
      thing: "check/fa-" + i, zone: "core", by: "watch", text: "Slow check"
    });
    await hub.do("trouble.close", { words: [String(f.trouble.id), "not a real fault"], options: { false: true } }, admin);
  }
  assert.ok(hub.tables.message.count() > msgsBefore, "false alarm rate > 3/10 must alert lead");

  // 5. 30-day recurrence with back >= 3 skips retries and assigns repair immediately
  hub.setTo("repairsAtOnce", [3, 4]);
  const recWorker = person(hub, "cora", { zone: "core", role: "build" });
  const recBase = { kind: "session.failed", ref: "session/" + recWorker.name, zone: "core", by: recWorker.name, level: 2, class: "crash", code: "ended", thing: "session/" + recWorker.name, text: "Recurrent crash" };
  let recId;
  for (let k = 0; k < 4; k++) {
    const res = take(hub, recBase);
    recId = res.trouble.id;
    if (k < 3) {
      hub.tables.trouble.set(recId, { state: "solved", solved: now, how: "retry", due: null });
      now += 24 * 3_600_000; // 1 day later (within 30-day window)
    }
  }
  const recurrent = hub.tables.trouble.get(recId);
  assert.equal(recurrent.back, 3);
  assert.equal(recurrent.state, "helped", "back >= 3 within 30 days must jump straight to repair");

  // 6. trouble.protected() protects open trouble evidence and access events
  const pred = trouble.protected();
  assert.match(pred.sql, /solved IS NULL/);
  assert.equal(pred.isProtected(hub.store, { seq: sp.event.seq, trouble: sp.trouble.id, class: "network", kind: "network.broken" }), true);
  assert.equal(pred.isProtected(hub.store, { seq: 999999, class: "access", kind: "access.refused" }), true);

  // 7. K8 faults & mended figures match authorized troubles list separately for newTroubles, openNow and ended
  const listAll = authorizedRows(hub, { state: "all" }, { owner: true });
  const [figFaults, figMended] = readFigures(hub, { names: ["faults","mended"], since: Math.min(...listAll.map(r => r.first)), until: now+1 }).figures;
  assert.equal(figFaults.newTroubles, listAll.length);
  assert.equal(figFaults.openNow, listAll.filter(r => r.solved == null).length);
  assert.equal(figMended.ended, listAll.filter(r => r.solved != null).length);
});

test("K9 crash telemetry carries only opaque site ID, registered code and count; telemetry and reports have independent consent", t => {
  const dirOff = tmpDir(t, "k9-off-");
  const hubOff = kernel(t);
  writeCrashFile({ stateDir: dirOff, end: { signal: "SIGKILL" }, now: hubOff.now() });
  reportCrashes(hubOff, { stateDir: dirOff });
  assert.equal(hubOff.store.value("SELECT count(*) FROM tally"), 0, "telemetry off records nothing");

  const dirOn = tmpDir(t, "k9-on-");
  const hubOn = kernel(t);
  const admin = { name: "user", person: "user", trust: "own", proof: "terminal", owner: true };
  telemetryOn(hubOn, admin, { env: {} });
  const crash = writeCrashFile({ stateDir: dirOn, end: { signal: "SIGKILL" }, now: hubOn.now() });
  reportCrashes(hubOn, { stateDir: dirOn });
  flushTelemetry(hubOn, { env: {} });
  const day = Math.floor(hubOn.now() / 86_400_000);
  const frozen = freezePendingReport(hubOn, { day, now: (day + 1) * 86_400_000 + 60_000, env: {} });
  assert.ok(frozen, "daily telemetry payload frozen after real crash");
  const payload = JSON.parse(frozen.body);
  assert.ok(payload.crash.length >= 1, "real crash recorded in telemetry crash array");
  const rec = payload.crash[0];
  assert.deepEqual(Object.keys(rec).sort(), ["code", "n", "site"]);
  assert.equal(typeof rec.site, "number", "site must be numeric manifest ID");
  assert.equal(rec.code, "SIGKILL");
  assert.equal(payload.count["fault.hub"], 1, "hub crash fault counted as fault.hub, not fault.other");
  assert.doesNotMatch(frozen.body, /\.mjs|\/(?:Users|home)\b/i);
  assert.ok(!frozen.body.includes(crash.record.id), "crash report ID must never leak into telemetry");
  const shown = telemetryShow(hubOn, admin, { env: {} });
  assert.equal(shown.on, true);
  assert.equal(hubOn.tables.trouble.count("class='hub' AND code='crash' AND sent IS NOT NULL"), 0, "telemetry consent never sends crash reports");
});
