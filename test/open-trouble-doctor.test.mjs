import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { MODULES } from "../core/modules.mjs";
import { local } from "../core/rights.mjs";
import { pathsFor } from "../core/paths.mjs";
import { diagnose, formatDoctorText, registerDoctorCheck, runDoctor, unregisterDoctorCheck } from "../bin/doctor.mjs";
import { stop } from "./kernel.mjs";

function makeVirtualHub(t, extraModules = []) {
  let now = Date.parse("2026-12-31T10:00:00Z");
  const errors = [];
  const dueTimers = new Map();
  const store = new Store(":memory:");
  const hub = new Hub(store, {
    now: () => now,
    steady: () => now,
    log: (...args) => errors.push(args.join(" "))
  }).use(...MODULES, ...extraModules);
  hub.hand = async () => true;
  hub.at = (key, at, fn) => (at == null ? dueTimers.delete(key) : dueTimers.set(key, { at, fn }));
  hub.setTo("dispatch", false);
  hub.setTo("sampling", false);
  t.after(async () => {
    if (!hub.closing) await stop(hub);
    assert.deepEqual(errors, []);
  });
  const settle = async () => {
    for (let i = 0; i < 80; i++) {
      await hub.flushed();
      await new Promise(resolve => setTimeout(resolve, 10));
      const head = hub.seq;
      const behind = hub.store.value("SELECT count(*) FROM reader WHERE name = 'trouble on *' AND seq < ?", head);
      const pendingJobs = hub.store.value("SELECT count(*) FROM job WHERE state IN ('open', 'begun') AND next <= ?", now);
      if (!behind && !pendingJobs) break;
    }
  };
  const advance = async ms => {
    now += ms;
    for (const [key, entry] of [...dueTimers.entries()]) {
      if (entry.at <= now) {
        dueTimers.delete(key);
        await entry.fn();
      }
    }
    await settle();
  };
  return { hub, advance, settle, getNow: () => now };
}

function makeLicenseModule(overrides = {}) {
  return {
    name: "license",
    needs: ["trouble"],
    settings: { licenseServer: { value: "", say: "address of the license server" } },
    events: {
      "license.refused": { keep: "year", data: "seats" },
      "license.back": { keep: "month", data: "seats" }
    },
    codes: { "allowance/seats.empty": { en: "No compiler seat is free", zh: "编译器席位已用完" } },
    stands: { license: hub => ["service/license@" + hub.machine] },
    heals: { "license.back": e => [e.ref] },
    retries: {
      "license.refused": {
        after: [60, 300, 900],
        then: "coordinator",
        again: (hub, row) => hub.order("license.ask", {
          key: "license " + row.id + " " + row.attempt,
          ref: row.thing,
          data: { ref: row.thing, zone: row.zone, person: row.person, trace: row.trace }
        }),
        ...(overrides.retry ?? {})
      }
    },
    jobs: {
      "license.ask": {
        died: "repeat",
        async run(hub, job) {
          const { ref, zone, person, trace } = job.data;
          const url = hub.setting("licenseServer");
          if (!url) return;
          let reply;
          try {
            reply = await fetch(url + "/seat", { signal: AbortSignal.timeout(5000), redirect: "error" });
          } catch {
            return hub.emit("license.refused", {
              ref, zone, by: person, trace, level: 2, class: "provider", code: "service.away",
              thing: "service/license@" + hub.machine, text: "The license server did not answer.", data: { sent: "no" }
            });
          }
          if (reply.ok) {
            hub.emit("license.back", { ref, zone, by: person, trace, data: { seats: 1 } });
          } else if (reply.status === 409 || reply.status === 429) {
            hub.emit("license.refused", {
              ref, zone, by: person, trace, level: 2, class: "allowance", code: "seats.empty", thing: ref,
              text: "The license server has no free seat.", data: { sent: "no" }
            });
          } else {
            hub.emit("license.refused", {
              ref, zone, by: person, trace, level: 2, class: "provider", code: "service.away",
              thing: "service/license@" + hub.machine, text: "The license server returned HTTP " + reply.status + ".", data: { sent: "no" }
            });
          }
        }
      }
    },
    doctor: [{
      id: "license",
      after: "net",
      ask: async env => {
        const url = env.setting("licenseServer");
        if (!url) return { state: "ok", say: "license server not configured" };
        return (await env.reach(url))
          ? { state: "ok", say: "the license server answers" }
          : { state: "broken", say: "the license server doesn't answer" };
      }
    }],
    ...overrides.module
  };
}

async function startMockServer(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

test("module retries follow after schedule, exhaust to coordinator, and heal via module heals + stands behind", async t => {
  let status = 409;
  let calls = 0;
  const baseUrl = await startMockServer(t, (req, res) => {
    if (req.url === "/seat") {
      calls++;
      res.writeHead(status);
      res.end(status === 200 ? "ok" : "busy");
      return;
    }
    res.writeHead(200);
    res.end("alive");
  });

  const { hub, advance, settle, getNow } = makeVirtualHub(t, [makeLicenseModule()]);
  await hub.start();
  await hub.do("zone.open", { args: { id: "core", title: "Core" } }, local);
  await hub.do("zone.open", { args: { id: "other", title: "Other" } }, local);
  hub.setTo("licenseServer", baseUrl);
  assert.equal(hub.machine, "here");

  // 1. Initial license.refused schedules after[0] = 60s
  hub.commit(() => hub.emit("license.refused", {
    ref: "license/T5", zone: "core", by: "user", trace: "T5", level: 2,
    class: "allowance", code: "seats.empty", thing: "license/T5",
    text: "The license server has no free seat.", data: { sent: "no" }
  }));
  await settle();

  let row = hub.tables.trouble.first("WHERE thing = 'license/T5'");
  assert.ok(row);
  assert.match(row.title, /^No compiler seat is free/);
  assert.equal(row.state, "retrying");
  assert.equal(row.tries, 0);
  const firstDue = row.due;
  assert.equal(firstDue, getNow() + 60_000);

  // Duplicate failure before timer fires increments count without pushing out due
  await advance(10_000);
  hub.commit(() => hub.emit("license.refused", {
    ref: "license/T5", zone: "core", by: "user", trace: "T5", level: 2,
    class: "allowance", code: "seats.empty", thing: "license/T5",
    text: "The license server has no free seat.", data: { sent: "no" }
  }));
  await settle();
  row = hub.tables.trouble.get(row.id);
  assert.equal(row.count, 2);
  assert.equal(row.due, firstDue);
  assert.equal(calls, 0);

  // Try 1 at +60s -> HTTP 409 -> schedules +300s
  await advance(50_000);
  assert.equal(calls, 1);
  row = hub.tables.trouble.get(row.id);
  assert.equal(row.tries, 1);
  assert.equal(row.state, "retrying");
  assert.equal(row.due, getNow() + 300_000);

  // Try 2 at +300s -> HTTP 409 -> schedules +900s
  await advance(300_000);
  assert.equal(calls, 2);
  row = hub.tables.trouble.get(row.id);
  assert.equal(row.tries, 2);
  assert.equal(row.due, getNow() + 900_000);

  // Try 3 at +900s -> HTTP 409 -> exhausted -> then: "coordinator"
  await advance(900_000);
  assert.equal(calls, 3);
  row = hub.tables.trouble.get(row.id);
  assert.equal(row.tries, 3);
  assert.equal(row.state, "helped");
  assert.equal(row.due, null);
  const coordMsg = hub.tables.message.first("WHERE zone = 'core' ORDER BY id DESC");
  assert.ok(coordMsg, "coordinator notified on retry exhaustion");
  assert.match(coordMsg.text, /No compiler seat is free/);

  // 2. Recovery via heals (license.back) solves matching zone trouble and leaves other zone intact
  status = 200;
  hub.commit(() => {
    hub.emit("license.refused", {
      ref: "license/T6", zone: "core", by: "user", trace: "T6", level: 2,
      class: "allowance", code: "seats.empty", thing: "license/T6",
      text: "No seat.", data: { sent: "no" }
    });
    hub.emit("license.refused", {
      ref: "license/T6", zone: "other", by: "user", trace: "T6-other", level: 2,
      class: "allowance", code: "seats.empty", thing: "license/T6",
      text: "No seat.", data: { sent: "no" }
    });
  });
  await settle();
  const coreT6 = hub.tables.trouble.first("WHERE thing = 'license/T6' AND zone = 'core'");
  const otherT6 = hub.tables.trouble.first("WHERE thing = 'license/T6' AND zone = 'other'");
  assert.equal(coreT6.state, "retrying");
  assert.equal(otherT6.state, "retrying");

  // Emit direct license.back for core only first to verify zone isolation
  hub.commit(() => hub.emit("license.back", { ref: "license/T6", zone: "core", by: "user", data: { seats: 1 } }));
  await settle();
  assert.equal(hub.tables.trouble.get(coreT6.id).state, "solved");
  assert.equal(hub.tables.trouble.get(otherT6.id).state, "retrying");

  // Advance +60s so other zone's retry hits 200 OK and self-heals with how='retry'
  await advance(60_000);
  const healedOther = hub.tables.trouble.get(otherT6.id);
  assert.equal(healedOther.state, "solved");
  assert.equal(healedOther.how, "retry");

  // 3. stands correlation: service/license@here root puts license/T7 behind it; license.back heals root & releases child
  hub.commit(() => hub.emit("license.refused", {
    ref: "service/license@here", zone: "core", by: "user", trace: "T7", level: 2,
    class: "provider", code: "service.away", thing: "service/license@here",
    text: "The license server did not answer.", data: { sent: "no" }
  }));
  await settle();
  const root = hub.tables.trouble.first("WHERE thing = 'service/license@here' AND solved IS NULL");
  assert.ok(root);

  hub.commit(() => hub.emit("license.refused", {
    ref: "license/T7", zone: "core", by: "user", trace: "T7", level: 2,
    class: "allowance", code: "seats.empty", thing: "license/T7",
    text: "No seat.", data: { sent: "no" }
  }));
  await settle();
  const child = hub.tables.trouble.first("WHERE thing = 'license/T7' AND solved IS NULL");
  assert.equal(child.state, "behind");
  assert.equal(child.behind, root.id);

  // Heal root service via license.back -> child released to retrying
  hub.commit(() => hub.emit("license.back", { ref: "service/license@here", zone: "core", by: "user", data: { seats: 1 } }));
  await settle();
  assert.equal(hub.tables.trouble.get(root.id).state, "solved");
  const released = hub.tables.trouble.get(child.id);
  assert.equal(released.state, "retrying");
  assert.equal(released.behind, null);
  assert.ok(released.due > getNow());
});

test("module retries honor sent:'maybe', silence, until floor, and then:'person'|'none'", async t => {
  const seen = [];
  const mod = {
    name: "customretry",
    needs: ["trouble"],
    events: {
      "custom.person": { keep: "month" },
      "custom.none": { keep: "month" }
    },
    retries: {
      "custom.person": { after: [30], then: "person", again: (_hub, row) => seen.push(["person", row.id, row.tries]) },
      "custom.none": { after: [10], then: "none", again: (_hub, row) => seen.push(["none", row.id, row.tries]) }
    }
  };
  const { hub, advance, settle, getNow } = makeVirtualHub(t, [mod]);
  await hub.start();
  await hub.do("zone.open", { args: { id: "core", title: "Core" } }, local);

  // sent:'maybe' must NEVER retry automatically
  hub.commit(() => hub.emit("custom.person", {
    ref: "thing/maybe", zone: "core", by: "user", level: 2,
    class: "provider", code: "timeout", thing: "thing/maybe",
    text: "Uncertain write.", data: { sent: "maybe" }
  }));
  await settle();
  const maybeRow = hub.tables.trouble.first("WHERE thing = 'thing/maybe'");
  assert.equal(maybeRow.state, "helped");
  assert.equal(maybeRow.due, null);
  assert.equal(seen.length, 0);

  // until floor overrides shorter after[0]
  const futureUntil = getNow() + 180_000;
  hub.commit(() => hub.emit("custom.person", {
    ref: "thing/until", zone: "core", by: "user", level: 2,
    class: "provider", code: "overloaded", thing: "thing/until",
    text: "Busy until later.", data: { sent: "no", until: futureUntil }
  }));
  await settle();
  const untilRow = hub.tables.trouble.first("WHERE thing = 'thing/until'");
  assert.equal(untilRow.state, "retrying");
  assert.equal(untilRow.due, futureUntil);

  // Exhaust then: "person" -> raises human notice
  await advance(180_000);
  assert.equal(seen.length, 1);
  hub.commit(() => hub.emit("custom.person", {
    ref: "thing/until", zone: "core", by: "user", level: 2,
    class: "provider", code: "overloaded", thing: "thing/until",
    text: "Still busy.", data: { sent: "no" }
  }));
  await settle();
  const asked = hub.tables.trouble.get(untilRow.id);
  assert.equal(asked.state, "human");
  assert.ok(asked.notice);

  // Exhaust then: "none" -> stays open with no due
  hub.commit(() => hub.emit("custom.none", {
    ref: "thing/none", zone: "core", by: "user", level: 2,
    class: "provider", code: "overloaded", thing: "thing/none",
    text: "Transient.", data: { sent: "no" }
  }));
  await settle();
  const noneRow = hub.tables.trouble.first("WHERE thing = 'thing/none'");
  await advance(10_000);
  hub.commit(() => hub.emit("custom.none", {
    ref: "thing/none", zone: "core", by: "user", level: 2,
    class: "provider", code: "overloaded", thing: "thing/none",
    text: "Transient again.", data: { sent: "no" }
  }));
  await settle();
  const ended = hub.tables.trouble.get(noneRow.id);
  assert.equal(ended.state, "open");
  assert.equal(ended.due, null);

  // Silence prevents retries
  await hub.do("trouble.quiet", { args: { thing: "thing/quiet", zone: "core", ends: getNow() + 3600_000, why: "maintenance" } }, local);
  hub.commit(() => hub.emit("custom.none", {
    ref: "thing/quiet", zone: "core", by: "user", level: 2,
    class: "provider", code: "overloaded", thing: "thing/quiet",
    text: "Expected downtime.", data: { sent: "no" }
  }));
  await settle();
  const quietRow = hub.tables.trouble.first("WHERE thing = 'thing/quiet'");
  assert.equal(quietRow.state, "quiet");
  assert.equal(quietRow.due, null);
});

test("extensible doctor loads module doctor[] and company scripts offline, enforces ordering/fix/masking/builtin protection", async t => {
  let healthy = true;
  const serverUrl = await startMockServer(t, (_req, res) => {
    res.writeHead(healthy ? 200 : 503);
    res.end(healthy ? "ok" : "down");
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "open-doctor-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const stateDir = path.join(tmp, "state");
  const modDir = path.join(tmp, "modules");
  const docDir = path.join(tmp, "doctor");
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(modDir, { recursive: true });
  fs.mkdirSync(docDir, { recursive: true });

  const dbFile = path.join(stateDir, "board.db");
  const db = new DatabaseSync(dbFile);
  db.exec("CREATE TABLE setting (name TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE event (seq INTEGER PRIMARY KEY);");
  db.prepare("INSERT INTO setting (name, value) VALUES (?, ?)").run("licenseServer", JSON.stringify(serverUrl));
  db.close();

  // Module file in root/modules with doctor[] using env.setting + env.reach + after:"net"
  fs.writeFileSync(path.join(modDir, "license.mjs"), `export const license = {
    name: "license",
    settings: { licenseServer: { value: "", say: "url" } },
    doctor: [{
      id: "license",
      after: "net",
      ask: async env => {
        const url = env.setting("licenseServer");
        if (!url) return { state: "ok", say: "license server not configured" };
        return (await env.reach(url))
          ? { state: "ok", say: "the license server answers" }
          : { state: "broken", say: "the license server doesn't answer" };
      }
    }]
  };\n`);

  // Company script in root/doctor using { id, group, offline, run(ctx), fix(ctx) } + builtin collision attempt
  const flagFile = path.join(tmp, "fixed.flag");
  fs.writeFileSync(path.join(docDir, "company.mjs"), `import fs from "node:fs";
  export const checks = [
    {
      id: "corp-cert",
      group: "install",
      offline: true,
      run: () => fs.existsSync(${JSON.stringify(flagFile)})
        ? { state: "ok", say: "company cert ready" }
        : { state: "look", say: "missing cert with token sk-ant-secret12345678901234567890" },
      fix: () => { fs.writeFileSync(${JSON.stringify(flagFile)}, "ok"); return { ok: true, say: "installed company cert" }; }
    },
    {
      id: "online-only",
      group: "net",
      offline: false,
      run: () => ({ state: "ok", say: "hub connected" })
    },
    {
      id: "board",
      run: () => ({ state: "broken", say: "attempted builtin override" })
    }
  ];\n`);

  // Programmatic registration rejects built-in IDs
  assert.throws(() => registerDoctorCheck({ id: "board", run: () => ({ state: "ok", say: "nope" }) }), /built-in/);
  registerDoctorCheck({ id: "prog-check", after: "license", run: () => ({ state: "ok", say: "programmatic ok" }) });
  t.after(() => unregisterDoctorCheck("prog-check"));

  const report = await diagnose(pathsFor({ home: tmp, root: tmp }), {});
  const ids = report.answers.map(a => a.id);
  const netIdx = ids.indexOf("net");
  assert.equal(ids[netIdx + 1], "license", "license check placed right after net");
  assert.equal(ids[netIdx + 2], "prog-check", "chained after check placed right after license");
  const licAns = report.answers.find(a => a.id === "license");
  assert.equal(licAns.state, "ok", "license check say: " + licAns.say);
  assert.equal(report.answers.find(a => a.id === "online-only").state, "unasked");

  const corp = report.answers.find(a => a.id === "corp-cert");
  assert.equal(corp.state, "look");
  assert.equal(corp.group, "install");
  assert.doesNotMatch(corp.say, /sk-ant-secret/, "secrets masked in custom doctor output");

  const board = report.answers.find(a => a.id === "board");
  assert.notEqual(board.say, "attempted builtin override", "built-in check cannot be overwritten");

  // --fix executes custom fix() and marks fixed: true
  const fixed = await runDoctor({ rootDir: tmp, stateDir, dbFile, offline: true, fix: true });
  const corpFixed = fixed.answers.find(a => a.id === "corp-cert");
  assert.equal(corpFixed.state, "ok");
  assert.equal(corpFixed.fixed, true);
  assert.equal(corpFixed.say, "installed company cert");

  // When license server returns 503, license check reports broken and exits 2
  healthy = false;
  const down = await runDoctor({ rootDir: tmp, stateDir, dbFile, offline: true });
  assert.equal(down.answers.find(a => a.id === "license").state, "broken");
  assert.equal(down.exitCode, 2);
  assert.match(formatDoctorText(down), /license\s+broken/);

  // Slow custom check times out cleanly without stalling doctor
  const slowReport = await runDoctor({
    stateDir, dbFile, offline: true, discover: false, deadlineMs: 400,
    extraChecks: [{ id: "slow-custom", limit: 60, run: () => new Promise(() => {}) }]
  });
  assert.equal(slowReport.answers.find(a => a.id === "slow-custom").state, "unasked");
});
