/** Package F & K9 verification: telemetry.json manifest sync, consent & personal proof, DO_NOT_TRACK, scope/replay isolation, custom type resolution, frozen bytes, HTTP receiver, dedup, rate limits, and 90-day source rotation. */
import "./home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { packCore } from "../tools/pack.mjs";
import { kernel } from "./kernel.mjs";
import { testOwnerEnv, trackFolder } from "./cleanup.mjs";
import { read } from "../core/access.mjs";
import { parse, lex } from "../surface/line.mjs";
import { declared } from "../core/frame.mjs";
import { command } from "../surface/command.mjs";
import { buildReport } from "../core/scrub.mjs";
import { closeWindows, local } from "../core/rights.mjs";
import { routes } from "../core/requests.mjs";
import { pageServer } from "../core/http.mjs";
import { Store } from "../core/store.mjs";
import { Hub } from "../core/hub.mjs";
import { MODULES } from "../core/modules.mjs";
import {
  DAY_MS, MAX_TELEMETRY_BYTES, compileManifest, formatUtcDay,
  isInternalKey, isValidStep, loadTelemetryManifest, lowerStep,
  parseStrictJson, resolveCustomTypeShape, utcDayFromMs, validateTelemetryPayload
} from "../modules/stats/telemetry-wire.mjs";
import {
  FIRST_SEND_DELAY_MS, SOURCE_ROTATION_DAYS,
  autoSuppressionReason, countTelemetry, deliverPendingReport, ensurePageNotice,
  flushTelemetry, freezePendingReport, getConsent, getOrRotateSource,
  recordCrash, recordError, recordOwnTypeUse, recordTelemetryNotice,
  recordUpdateOutcomes, showTelemetryNotice, telemetryOff, telemetryOn, telemetryShow
} from "../modules/telemetry.mjs";

const ADMIN = { name: "alice", person: "alice", admin: true, human: true, proof: "terminal" };
const NO_PROOF_ADMIN = { name: "alice", person: "alice", admin: true, human: true, proof: null };
const AGENT_CALLER = { name: "bot-1", person: "alice", admin: true, agent: true, proof: "terminal" };
const VIEWER = { name: "bob", person: "bob", level: "work", human: true, proof: "terminal" };

function makeHub(t, startMs = Date.UTC(2026, 11, 25, 10, 0, 0)) {
  let clock = startMs;
  const store = new Store(":memory:");
  const hub = new Hub(store, { owner: true, now: () => clock }).use(...MODULES);
  t?.after(() => { hub.close(); store.close(); });
  for (const [id,parent,isolated] of [["core",null,0],["core.api","core",0],["secret",null,1],["secret.sub","secret",0]]) {
    hub.tables.zone.add({id,parent,isolated,title:id,opened:1});
  }
  for (const id of ["alice","bob"]) hub.tables.person.add({id,at:1,salt:"test"});
  return { hub, store, get now() { return clock; }, setNow(ms) { clock = ms; } };
}

function httpPost(port, pathName, bodyBuf) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port, path: pathName, method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": bodyBuf.length }
    }, res => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", c => { data += c; });
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("error", reject);
    req.end(bodyBuf);
  });
}

test("K9 manifest: telemetry.json matches every registered module's counters and enforces naming rules", () => {
  const manifestPath = path.resolve(import.meta.dirname, "../telemetry.json");
  const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const manifest = compileManifest(raw);
  assert.equal(manifest.v, 1);

  const declared = new Set();
  for (const mod of MODULES) {
    for (const c of mod.counters ?? []) declared.add(c);
  }
  assert.ok(declared.size >= 15, "registered modules declare counters");
  for (const name of declared) {
    assert.ok(manifest.allCounters.has(name), `module counter ${name} must exist in telemetry.json`);
  }
  for (const name of manifest.activeCounters) {
    assert.ok(!isInternalKey(name), `internal key must not be in telemetry.json: ${name}`);
    assert.ok(name === "other" || /^[a-z]+\.[a-z0-9]+(\.[a-z0-9]+)?$/.test(name), `valid 2-3 component name: ${name}`);
    assert.ok(!manifest.goneCounters.has(name), `active counter not in gone: ${name}`);
  }
});

test("K9 wire: power-of-2 bucketing and strict duplicate-key-rejecting JSON parser", () => {
  const cases = [[0, 0], [-5, 0], [1, 1], [2, 2], [3, 2], [4, 4], [7, 4], [8, 8], [15, 8], [16, 16], [31, 16], [32, 32], [2 ** 40 - 1, 2 ** 39], [2 ** 40, 2 ** 40]];
  for (const [input, expected] of cases) {
    assert.equal(lowerStep(input), expected);
    assert.equal(isValidStep(expected), true);
  }
  assert.equal(isValidStep(3), false);
  assert.equal(isValidStep(-1), false);
  assert.equal(isValidStep(1.5), false);

  assert.equal(parseStrictJson('{"a":1,"b":{"c":2}}').ok, true);
  assert.equal(parseStrictJson('{"a":1,"a":2}').ok, false, "rejects top-level duplicate key");
  assert.equal(parseStrictJson('{"count":{"task.done.build":1,"task.done.build":2}}').ok, false, "rejects nested duplicate key");
  assert.equal(parseStrictJson('{"a":1,"\\u0061":2}').ok, false);
  assert.equal(parseStrictJson('{"__proto__":{}}').ok, false, "rejects prototype key");
  assert.equal(parseStrictJson('{"a":1} trailing').ok, false, "rejects trailing garbage");
});

test("K9 consent & privacy: no pre-consent, DNT=1, personal proof, isolated/private/unknown/replay drop, custom type resolution, revocation discard", t => {
  const ctx = makeHub(t, Date.UTC(2026, 11, 25, 10, 0, 0));
  const { hub, store } = ctx;

  // Starts off before notice; DO_NOT_TRACK=1 and SWARM_TELEMETRY=0 refuse enabling and suppress notice.
  assert.equal(getConsent(hub).on, false);
  assert.equal(getConsent(hub).shown, null);
  assert.throws(() => telemetryOn(hub, ADMIN, { env: { DO_NOT_TRACK: "1" } }), /DO_NOT_TRACK/);
  assert.throws(() => telemetryOn(hub, ADMIN, { env: { SWARM_TELEMETRY: "0" } }), /SWARM_TELEMETRY/);

  // Personal proof & admin & human checks.
  assert.throws(() => telemetryOn(hub, NO_PROOF_ADMIN, { env: {} }), /personal proof/);
  assert.throws(() => telemetryOn(hub, AGENT_CALLER, { env: {} }), /only a person/);
  assert.throws(() => telemetryOn(hub, VIEWER, { env: {} }), /admin/);

  // Before notice/consent: counting is a no-op, show is read-only with next: null.
  assert.equal(hub.count("task.done.build", 5, { zone: "core", immediate: true, env: {} }), false);
  assert.equal(store.value("SELECT count(*) FROM tally"), 0);
  const showOff = telemetryShow(hub, ADMIN, { env: {} });
  assert.equal(showOff.on, false);
  assert.equal(showOff.next, null);

  // Enable consent on day 2026-12-25.
  const onRes = telemetryOn(hub, ADMIN, { env: {} });
  assert.equal(onRes.on, true);
  assert.equal(onRes.generation, 1);

  // Allowed local count vs dropped isolated, private, unknown-scope, replay, DNT, SWARM_TELEMETRY=0, member-node counts.
  assert.equal(hub.count("task.done.build", 19, { zone: "core.api", immediate: true }), true);
  assert.equal(hub.count("task.done.build", 100, { zone: "secret", immediate: true }), false);
  assert.equal(hub.count("task.done.build", 100, { zone: "secret.sub", immediate: true }), false);
  assert.equal(hub.count("task.done.build", 100, { zone: "core", private: true, immediate: true }), false);
  assert.equal(hub.count("task.done.build", 100, { scope: "unknown", immediate: true }), false);
  assert.equal(hub.count("task.done.build", 100, { zone: "no-such-zone", immediate: true }), false);
  assert.equal(hub.count("task.done.build", 100, { zone: "core", env: { DO_NOT_TRACK: "1" }, immediate: true }), false);
  assert.equal(hub.count("task.done.build", 100, { zone: "core", env: { SWARM_TELEMETRY: "0" }, immediate: true }), false);

  // Replaying remote ledger entry must NEVER increment local counters.
  hub.tx(() => {
    assert.equal(hub.replaying, true);
    assert.equal(hub.count("task.done.build", 50, { zone: "core", immediate: true }), false);
  }, { events: [] });

  // Member node never counts.
  hub.memberNode = true;
  assert.equal(hub.count("task.done.build", 50, { zone: "core", immediate: true }), false);
  hub.memberNode = false;

  // Caller string never leaks into counter name.
  hub.count("model.turns.super-secret-corp-model", 3, { zone: "core", immediate: true });
  const rows = store.all("SELECT name, n FROM tally ORDER BY name").map(r => ({ ...r }));
  assert.deepEqual(rows, [
    { name: "model.turns.other", n: 3 },
    { name: "task.done.build", n: 19 }
  ]);

  // Custom type 3-level ancestor resolution: strips custom IDs and intermediate base names, aggregates identical shapes BEFORE bucketing!
  const customTypes = new Map([
    ["message:team-poll", { board: "message", id: "team-poll", base: "question", fields: { choices: "list", limit: "number" }, rules: { closes: "true" } }],
    ["message:lunch-poll", { board: "message", id: "lunch-poll", base: "team-poll", fields: { notes: "text" }, rules: { result: "true" } }],
    ["message:other-poll", { board: "message", id: "other-poll", base: "question", fields: { a: "text", b: "number", c: "list" }, rules: { result: "true", closes: "true" } }]
  ]);
  const lookup = (board, id) => customTypes.get(board + ":" + id) ?? null;
  const shape1 = resolveCustomTypeShape(customTypes.get("message:lunch-poll"), lookup);
  assert.deepEqual(shape1, { board: "message", base: "question", fields: "list number text", rules: "closes result" });
  recordOwnTypeUse(hub, customTypes.get("message:lunch-poll"), lookup, { zone: "core", n: 5, immediate: true });
  recordOwnTypeUse(hub, customTypes.get("message:other-poll"), lookup, { zone: "core", n: 4, immediate: true });

  // Unlisted crash site dropped; listed crash site accepted.
  assert.equal(recordCrash(hub, 99999, "TypeError", { immediate: true }), false);
  assert.equal(recordCrash(hub, 212, "TypeError", { n: 2, immediate: true }), true);

  // Move past UTC midnight (still < 24h after consent) and freeze yesterday.
  ctx.setNow(Date.UTC(2026, 11, 26, 2, 0, 0));
  const frozen = freezePendingReport(hub, { now: ctx.now, randomMinute: 0, env: {} });
  assert.ok(frozen);
  const parsed = JSON.parse(frozen.body);
  assert.equal(parsed.count["task.done.build"], 16, "19 buckets to 16");
  assert.equal(parsed.count["model.turns.other"], 2, "3 buckets to 2");
  assert.deepEqual(parsed.own, [{ board: "message", base: "question", fields: "list number text", rules: "closes result", used: 8 }], "5+4=9 aggregates before bucketing to 8");
  assert.deepEqual(parsed.crash, [{ site: 212, code: "TypeError", n: 2 }]);

  // Revocation (telemetry.off) immediately discards unflushed buffer, unsent tally (incl. same UTC day), and frozen pending bytes!
  hub.count("task.done.build", 7, { zone: "core" }); // buffered
  telemetryOff(hub, ADMIN);
  assert.equal(getConsent(hub).on, false);
  assert.equal(getConsent(hub).generation, 2);
  assert.equal(store.value("SELECT count(*) FROM tally"), 0);
  assert.equal(store.value("SELECT count(*) FROM telemetry_pending"), 0);
  assert.equal(telemetryShow(hub, ADMIN, { env: {} }).next, null);
  // Remainder of same UTC day does not count while off.
  assert.equal(hub.count("task.done.build", 10, { zone: "core", immediate: true }), false);
  assert.equal(store.value("SELECT count(*) FROM tally"), 0);

  // Re-enabling starts fresh (generation 3) and NEVER backfills revoked/earlier days.
  telemetryOn(hub, ADMIN, { env: {} });
  assert.equal(freezePendingReport(hub, { day: utcDayFromMs(Date.UTC(2026, 11, 25)), now: ctx.now, env: {} }), null);
});

test("K9 a peer changes consent on the lead and a withdrawal clears both local queues", { timeout: 8000 }, async t => {
  const { paired } = await import("./paired.mjs");
  const { a, b } = await paired(t);
  a.live.telemetryEnv = {};
  b.live.telemetryEnv = {};
  await b.do("telemetry.on", {});
  assert.deepEqual(getConsent(a), getConsent(b));
  assert.ok(getConsent(a).on);
  const choices = await b.peer.request("a", "telemetry.consent", {}, 2000);
  assert.deepEqual(choices, { on: true, generation: getConsent(b).generation });
  for (const h of [a,b]) {
    countTelemetry(h, "task.done.build", 1, { immediate: true });
    assert.ok(h.store.value("SELECT count(*) FROM tally"));
  }
  await b.do("telemetry.off", {});
  for (const h of [a,b]) {
    assert.ok(!getConsent(h).on);
    assert.equal(h.store.value("SELECT count(*) FROM tally"), 0);
  }
});

test("K9 restart freezes each missed day, then resumes the exact bytes until withdrawal", async t => {
  const ctx = makeHub(t), { hub, store } = ctx;
  const jobs = new Map(), sent = [];
  hub.at = (key, at, fn) => fn ? jobs.set(key, { at, fn }) : jobs.delete(key);
  hub.dueAt = key => jobs.get(key)?.at;
  hub.live.telemetryEnv = {};
  hub.live.telemetryEndpoint = "https://invalid.example/telemetry";
  hub.live.sendTelemetry = async (_url, bytes) => { sent.push(bytes.toString()); return { status: 503 }; };
  const telemetry = hub.modules.telemetry;
  telemetryOn(hub, ADMIN, { env: {} });
  for (let i = 0; i < 2; i++) {
    countTelemetry(hub, "task.done.build", 2, { immediate: true });
    ctx.setNow(ctx.now + DAY_MS);
  }
  ctx.setNow(ctx.now + DAY_MS);
  jobs.clear();
  telemetry.start(hub);
  const fire = async key => {
    const job = jobs.get(key);
    assert.ok(job, key);
    jobs.delete(key);
    await job.fn();
  };
  await fire("telemetry freeze");
  assert.equal(store.value("SELECT count(*) FROM telemetry_pending"), 2);
  const bytes = telemetryShow(hub, ADMIN).nextBytes;
  jobs.clear();
  telemetry.start(hub);
  await fire("telemetry send");
  assert.deepEqual(sent, [bytes]);
  assert.ok(jobs.get("telemetry send").at > ctx.now);
  telemetryOff(hub, ADMIN);
  assert.ok(!jobs.has("telemetry send"));
  assert.equal(store.value("SELECT count(*) FROM telemetry_pending"), 0);
  assert.equal(store.value("SELECT count(*) FROM tally"), 0);
});

test("K9 a backwards clock cannot extend source lifetime or a retry window", async t => {
  const ctx = makeHub(t), { hub, store } = ctx;
  hub.live.telemetryEnv = {};
  telemetryOn(hub, ADMIN);
  const src = getOrRotateSource(hub);
  assert.notEqual(src.id, getOrRotateSource(hub, ctx.now - 1).id);
  countTelemetry(hub, "task.done.build", 1, { immediate: true });
  ctx.setNow(ctx.now + 2 * DAY_MS);
  freezePendingReport(hub, { day: utcDayFromMs(ctx.now) - 2, randomMinute: 0 });
  const opts = { endpoint: "https://invalid.example/telemetry", transport: async () => ({ status: 503 }) };
  await deliverPendingReport(hub, opts);
  const result = await deliverPendingReport(hub, { ...opts, now: ctx.now - 1 });
  assert.equal(result.reason, "expired");
  assert.equal(store.value("SELECT count(*) FROM tally"), 0);
});

test("K9 a changed pending body cannot carry extra data across a retry or a restart", async t => {
  const ctx = makeHub(t), { hub, store } = ctx;
  hub.live.telemetryEnv = {};
  telemetryOn(hub, ADMIN);
  countTelemetry(hub, "task.done.build", 1, { immediate: true });
  ctx.setNow(ctx.now + 2 * DAY_MS);
  freezePendingReport(hub, { day: utcDayFromMs(ctx.now) - 2, randomMinute: 0 });
  store.run("UPDATE telemetry_pending SET body=json_set(body,'$.extra','not approved')");
  let sent = false;
  const result = await deliverPendingReport(hub, { endpoint: "https://invalid.example/telemetry",
    transport: async () => { sent = true; return { status: 204 }; } });
  assert.deepEqual([sent, result.reason], [false, "invalid"]);
});

test("G3 a bare preview is offline and only a collecting endpoint accepts a report", async t => {
  const table = declared(MODULES);
  const preview = parse(table, lex("trouble send 7 --preview"));
  assert.equal(preview.name, "trouble.send");
  assert.ok(!preview.args.yes);
  const confirm = parse(table, lex("trouble send 7 --preview P4 --yes"));
  assert.deepEqual([confirm.args.preview, confirm.args.yes], ["P4", true]);
  const hub = kernel(t), { server, shut } = pageServer(hub, { owner: true, program: { version: "0.1.0", staticAllowlist: [], get: async () => null } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(shut);
  const send = bytes => httpPost(server.address().port, "/report", bytes);
  assert.equal((await send("{}")).status, 404);
  hub.setTo("collect", true);
  assert.equal((await send("{}")).status, 400);
  const body = JSON.stringify(buildReport({ site: 212, code: "TypeError", end: "signal",
    version: "0.1.0", system: "linux-x64", at: hub.now(), up: 1 }));
  assert.equal((await send(body)).status, 200);
  assert.equal((await send(body)).status, 200);
});

test("K9 the invoking terminal can opt out via DO_NOT_TRACK=1 or SWARM_TELEMETRY=0 even when its hub did not", async t => {
  const table = declared(MODULES), oldDnt = process.env.DO_NOT_TRACK, oldOff = process.env.SWARM_TELEMETRY;
  t.after(() => {
    if (oldDnt == null) delete process.env.DO_NOT_TRACK; else process.env.DO_NOT_TRACK = oldDnt;
    if (oldOff == null) delete process.env.SWARM_TELEMETRY; else process.env.SWARM_TELEMETRY = oldOff;
  });
  process.env.DO_NOT_TRACK = "1";
  delete process.env.SWARM_TELEMETRY;
  await assert.rejects(command({ table, do: () => assert.fail("no request") }, ["telemetry", "on"], {}), /DO_NOT_TRACK/);
  const client = { table, do(_name, _args, options) { return { dnt: options.form.doNotTrack, off: options.form.telemetryOff }; } };
  assert.equal(JSON.parse(await command(client, ["telemetry", "show", "--json"])).dnt, true);
  delete process.env.DO_NOT_TRACK;
  process.env.SWARM_TELEMETRY = "0";
  await assert.rejects(command({ table, do: () => assert.fail("no request") }, ["telemetry", "on"], {}), /SWARM_TELEMETRY/);
  assert.equal(JSON.parse(await command(client, ["telemetry", "show", "--json"])).off, true);
});

test("K9 delivery & local receiver: exact frozen bytes match telemetry show, 24h wait, lead check, retry dedup with extra counter, 400/404/413/429, and 90-day source rotation", async t => {
  const startMs = Date.UTC(2026, 11, 25, 10, 0, 0);
  const ctx = makeHub(t, startMs);
  const { hub, store } = ctx;
  telemetryOn(hub, ADMIN, { env: {} });
  hub.count("task.done.build", 10, { zone: "core", immediate: true });
  hub.count("message.sent.question", 20, { zone: "core", immediate: true });
  recordCrash(hub, 212, "TypeError", { n: 1, immediate: true });

  // Next UTC day, 20h after consent (< 24h) -> freeze works, but delivery MUST wait until >= 24h after consent!
  ctx.setNow(Date.UTC(2026, 11, 26, 6, 0, 0));
  const frozen = freezePendingReport(hub, { now: ctx.now, randomMinute: 5, env: {} });
  assert.ok(frozen);

  // telemetry show is strictly read-only and returns exact frozen bytes.
  const beforeChanges = store.value("SELECT total_changes()");
  const preview = telemetryShow(hub, ADMIN, { env: {} });
  const afterChanges = store.value("SELECT total_changes()");
  assert.equal(afterChanges, beforeChanges, "telemetry show performs zero DB writes");
  assert.equal(preview.nextBytes, frozen.body);
  assert.deepEqual(preview.next, JSON.parse(frozen.body));

  // Spin up local test receiver server.
  const collectorStore = new Store(":memory:");
  const collector = new Hub(collectorStore, { now: () => ctx.now }).use(...MODULES);
  const server = listen(collector,() => local);
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const endpoint = `http://127.0.0.1:${port}/telemetry`;

  try {
    // Self-built (no endpoint) -> sends nothing.
    const noEnd = await deliverPendingReport(hub, { endpoint: null, now: ctx.now, env: {} });
    assert.equal(noEnd.reason, "no-endpoint");

    // Before 24h after consent -> blocked.
    const early = await deliverPendingReport(hub, { endpoint, now: ctx.now, env: {}, allowHttpLocalhost: true });
    assert.equal(early.reason, "before-24h");

    // Advance past 24h after consent.
    ctx.setNow(Date.UTC(2026, 11, 26, 11, 0, 0));

    // Unreachable lead -> sends nothing.
    const noLead = await deliverPendingReport(hub, {
      endpoint, now: ctx.now, env: {}, allowHttpLocalhost: true,
      leadConsent: async () => ({ reachable: false })
    });
    assert.equal(noLead.reason, "lead-unreachable");
    assert.equal(collectorStore.value("SELECT count(*) FROM figure"), 0);

    // DO_NOT_TRACK=1 -> sends nothing.
    const dnt = await deliverPendingReport(hub, {
      endpoint, now: ctx.now, env: { DO_NOT_TRACK: "1" }, allowHttpLocalhost: true
    });
    assert.equal(dnt.reason, "suppressed");

    // Receiver with collect=false returns 404.
    const r404 = await httpPost(port, "/telemetry", Buffer.from(preview.nextBytes, "utf8"));
    assert.equal(r404.status, 404);

    // Turn on collect=true on receiver and capture exact bytes sent!
    collector.setTo("collect", true);
    const delivered = await deliverPendingReport(hub, {
      endpoint, now: ctx.now, env: {}, allowHttpLocalhost: true
    });
    assert.equal(delivered.sent, true);
    assert.equal(delivered.status, 204);
    assert.equal(delivered.bytes, Buffer.byteLength(preview.nextBytes, "utf8"));

    // Frozen pending body discarded; only content-free sent outcome remains.
    const afterSend = telemetryShow(hub, ADMIN, { env: {} });
    assert.equal(afterSend.next, null);
    assert.equal(afterSend.sent.length, 1);
    assert.equal(afterSend.sent[0].status, 204);

    // Verify receiver stored reported marker + counters + crash.
    const receiver = collector.live.telemetryReceiver;
    const beforeRetryRows = collectorStore.all("SELECT day, source, name, step FROM figure ORDER BY name");
    assert.ok(beforeRetryRows.some(r => r.name === "reported" && r.step === 1));
    assert.ok(beforeRetryRows.some(r => r.name === "task.done.build" && r.step === 8));
    assert.ok(beforeRetryRows.some(r => r.name === "crash|212|TypeError" && r.step === 1));

    // K9 exact check: retry with SAME (day, source) INCLUDING an extra counter returns 204 and changes NOTHING!
    const mutated = JSON.parse(preview.nextBytes);
    mutated.count["guard.screened"] = 4;
    const retryRes = await httpPost(port, "/telemetry", Buffer.from(JSON.stringify(mutated), "utf8"));
    assert.equal(retryRes.status, 204);
    const afterRetryRows = collectorStore.all("SELECT day, source, name, step FROM figure ORDER BY name");
    assert.deepEqual(afterRetryRows, beforeRetryRows, "duplicate (day, source) skips entire report even with extra counter");

    // Validation rejections -> 400 with ZERO partial storage:
    const badPayloads = [
      // Duplicate key
      preview.nextBytes.replace('"v":1', '"v":1,"v":1'),
      // Extra top-level key
      JSON.stringify({ ...mutated, source: "deadbeef", secret: "nope" }),
      // Internal key on wire
      JSON.stringify({ ...mutated, source: "deadbee1", count: { reported: 1 } }),
      // Path-shaped crash site
      JSON.stringify({ ...mutated, source: "deadbee2", crash: [{ site: "/Users/me/hub.mjs:10", code: "TypeError", n: 1 }] }),
      // Unlisted numeric site
      JSON.stringify({ ...mutated, source: "deadbee3", crash: [{ site: 99999, code: "TypeError", n: 1 }] }),
      // Custom base name in own
      JSON.stringify({ ...mutated, source: "deadbee4", own: [{ board: "message", base: "my-custom-base", fields: "text", rules: "", used: 1 }] }),
      // Arbitrary field kind in own
      JSON.stringify({ ...mutated, source: "deadbee5", own: [{ board: "message", base: "question", fields: "secretField", rules: "", used: 1 }] }),
      // Future day
      JSON.stringify({ ...mutated, source: "deadbee6", day: "2026-12-30" }),
      // Expired day (> 100 days old)
      JSON.stringify({ ...mutated, source: "deadbee7", day: "2026-01-01" })
    ];
    for (const raw of badPayloads) {
      const r = receiver.accept({ collect: true, rawBody: raw, remoteAddress: "10.0.0.1", now: ctx.now });
      assert.equal(r.status, 400, `expected 400 for bad payload: ${raw.slice(0, 80)}`);
    }
    assert.deepEqual(collectorStore.all("SELECT day, source, name, step FROM figure ORDER BY name"), beforeRetryRows, "no partial storage on 400");

    // > 32 KiB rejected with 413.
    const bigBuf = Buffer.alloc(MAX_TELEMETRY_BYTES + 10, 0x61);
    const r413 = await httpPost(port, "/telemetry", bigBuf);
    assert.equal(r413.status, 413);

    // Rate limit: 10/day/IP -> 11th returns 429, and IP is memory-only (never stored in SQLite).
    for (let i = 0; i < 10; i++) {
      const p = { ...mutated, source: (0x10000000 + i).toString(16) };
      const r = receiver.accept({ collect: true, rawBody: JSON.stringify(p), remoteAddress: "203.0.113.5", now: ctx.now });
      assert.equal(r.status, 204);
    }
    const r429 = receiver.accept({
      collect: true,
      rawBody: JSON.stringify({ ...mutated, source: "100000ff" }),
      remoteAddress: "203.0.113.5",
      now: ctx.now
    });
    assert.equal(r429.status, 429);
    const tables = collectorStore.all("SELECT name FROM sqlite_schema WHERE type='table'").map(r => r.name);
    for (const tbl of tables) {
      const dump = JSON.stringify(collectorStore.all(`SELECT * FROM ${tbl}`));
      assert.ok(!dump.includes("203.0.113.5"), `IP address must never be persisted in table ${tbl}`);
    }

    // Sender retries: 500 retries max 3 times with IDENTICAL bytes & source (no source rotation mid-retry!), 400 never retries.
    hub.count("task.done.build", 4, { zone: "core", immediate: true });
    ctx.setNow(Date.UTC(2026, 11, 27, 1, 0, 0));
    const f2 = freezePendingReport(hub, { now: ctx.now, randomMinute: 0, env: {} });
    const srcBefore = getOrRotateSource(hub, ctx.now).id;
    const seenBodies = [];
    const seenSources = [];
    let leadChecks = 0;
    const failTransport = async (_u, buf, meta) => {
      seenBodies.push(buf.toString("utf8"));
      seenSources.push(meta.source);
      return { status: 503 };
    };
    const checkLead = async ({ generation }) => { leadChecks++; return { reachable: true, on: true, generation }; };
    // Even if we check source rotation 95 days later while pending exists, source MUST NOT rotate mid-retry!
    assert.equal(getOrRotateSource(hub, ctx.now + (SOURCE_ROTATION_DAYS + 5) * DAY_MS).id, srcBefore);

    const a1 = await deliverPendingReport(hub, { endpoint, now: ctx.now, env: {}, transport: failTransport, leadConsent: checkLead });
    const a2 = await deliverPendingReport(hub, { endpoint, now: ctx.now + 60_000, env: {}, transport: failTransport, leadConsent: checkLead });
    const a3 = await deliverPendingReport(hub, { endpoint, now: ctx.now + 120_000, env: {}, transport: failTransport, leadConsent: checkLead });
    assert.equal(a1.reason, "retry");
    assert.equal(a2.reason, "retry");
    assert.equal(a3.reason, "exhausted");
    assert.equal(leadChecks, 3, "lead consent rechecked before every attempt");
    assert.deepEqual(seenBodies, [f2.body, f2.body, f2.body], "identical frozen bytes reused on retries");
    assert.deepEqual(seenSources, [srcBefore, srcBefore, srcBefore], "source never rotates mid-retry");

    // Once pending cleared and >= 90 days elapsed, source rotates cleanly.
    const srcAfter = getOrRotateSource(hub, ctx.now + (SOURCE_ROTATION_DAYS + 1) * DAY_MS).id;
    assert.notEqual(srcAfter, srcBefore);

    // 400 rejection never retries (discards on attempt 1).
    hub.count("task.done.build", 4, { zone: "core", immediate: true });
    ctx.setNow(Date.UTC(2026, 11, 28, 1, 0, 0));
    freezePendingReport(hub, { now: ctx.now, randomMinute: 0, env: {} });
    let calls400 = 0;
    const rej = await deliverPendingReport(hub, {
      endpoint, now: ctx.now, env: {},
      transport: async () => { calls400++; return { status: 400 }; }
    });
    assert.equal(rej.reason, "rejected");
    assert.equal(calls400, 1);
    assert.equal(store.value("SELECT count(*) FROM telemetry_pending"), 0);
  } finally {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    collector.close();
    collectorStore.close();
  }
});

test("S2: global admin sees consent, DNT is a typed refusal, withdrawal wins a concurrent lead check", async t => {
  const hub = kernel(t);
  hub.live.telemetryEnv = {};
  t.after(() => closeWindows(hub));
  hub.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  hub.tables.person.add({ id: "adm", at: 1, salt: "test" });
  hub.tables.granted.add({ person: "adm", zone: "*", level: 5, by: "user", at: 1 });
  const who = { name: "adm", person: "adm", trust: "member", proof: "device" };
  const now = hub.now();
  telemetryOn(hub, who, { env: {} });
  const preview = read(hub,"telemetry",{},who);
  assert.deepEqual([preview.on,preview.by],[true,"adm"]);
  hub.count("guard.screened",1,{ zone: "core", immediate: true });
  const later = now + 2*DAY_MS;
  const report = freezePendingReport(hub, { day: utcDayFromMs(now), now: later, randomMinute: 0 });
  assert.equal(read(hub,"telemetry",{},who).nextBytes, report.body);
  const result = await deliverPendingReport(hub, { endpoint: "https://invalid.example", now: later,
    leadConsent: async ({ generation }) => {
      telemetryOff(hub,who);
      return { reachable: true, generation, on: true };
    },
    transport: () => assert.fail("must not send after consent was withdrawn")
  });
  assert.equal(result.reason, "revoked");
  const server = listen(hub, () => local);
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  delete hub.live.telemetryEnv;
  const old = process.env.DO_NOT_TRACK;
  process.env.DO_NOT_TRACK = "1";
  t.after(() => { if (old == null) delete process.env.DO_NOT_TRACK; else process.env.DO_NOT_TRACK = old; });
  const reply = await httpPost(server.address().port, "/do/telemetry.on", Buffer.from('{"key":"consent","args":{}}'));
  assert.equal(reply.status,409);
  delete process.env.DO_NOT_TRACK;
  hub.live.telemetryEnv = {};
  telemetryOn(hub, who);
  const show = await httpPost(server.address().port, "/do/telemetry.show",
    Buffer.from('{"key":"preview","args":{},"form":{"as":"json","doNotTrack":true}}'));
  const status = JSON.parse(show.body);
  assert.equal(show.status, 200);
  assert.deepEqual([status.on,status.doNotTrack,status.next], [false,true,null]);
  assert.equal(getConsent(hub).on, true);
});

function listen(hub, principal) {
  const handle = routes(hub,{});
  return http.createServer((req,res) => handle(req,res,principal()));
}

test("default-on after notice: fresh release build with local receiver sends exact shown bytes after 24h, off before first report sends nothing", async t => {
  // Spin up a local receiver
  const startMs = Date.UTC(2026, 11, 25, 10, 0, 0);
  let clock = startMs;
  const collectorStore = new Store(":memory:");
  const collector = new Hub(collectorStore, { now: () => clock }).use(...MODULES);
  collector.setTo("collect", true);
  const receiverServer = listen(collector, () => local);
  await new Promise(r => receiverServer.listen(0, "127.0.0.1", r));
  t.after(() => {
    receiverServer.closeAllConnections();
    receiverServer.close();
    collector.close();
    collectorStore.close();
  });
  const receiverOrigin = `http://127.0.0.1:${receiverServer.address().port}`;

  // Pack a fresh release build with makers pointed at the local receiver
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sw-tel-rel-"));
  trackFolder(tmp, t);
  const nodeStub = path.join(tmp, "node-stub");
  fs.writeFileSync(nodeStub, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  const packed = packCore({
    outDir: path.join(tmp, "dist"),
    official: true,
    nodeBin: nodeStub,
    archives: false,
    ptyBin: nodeStub
  });
  const appPkgPath = path.join(packed.treeDir, "app", "package.json");
  const appPkg = JSON.parse(fs.readFileSync(appPkgPath, "utf8"));
  appPkg.makers = receiverOrigin;
  fs.writeFileSync(appPkgPath, JSON.stringify(appPkg, null, 2) + "\n");

  // 1. Subprocess check on the real packed release: first swarm up prints notice once & creates "To read" notice, second swarm up does not
  const swarmBin = path.join(packed.treeDir, "bin", "swarm");
  const boardHome = path.join(tmp, "home");
  const boardRoot = path.join(tmp, "board");
  const cleanEnv = {
    ...testOwnerEnv(),
    HOME: tmp,
    PATH: process.env.PATH,
    TMPDIR: "/tmp",
    SWARM_HOME: boardHome,
    SWARM_ROOT: boardRoot,
    SWARM_PORT: "0",
    SWARM_LANG: "en"
  };
  t.after(() => {
    try { execFileSync(swarmBin, ["down"], { env: cleanEnv, stdio: "ignore", timeout: 8000 }); } catch {}
  });
  const up1 = execFileSync(swarmBin, ["up"], { env: cleanEnv, encoding: "utf8", timeout: 15_000 });
  assert.match(up1, /Orbit Swarm sends anonymous counts once a day/);
  assert.match(up1, /swarm telemetry show/);
  assert.match(up1, /swarm telemetry off/);
  const up2 = execFileSync(swarmBin, ["up"], { env: cleanEnv, encoding: "utf8", timeout: 15_000 });
  assert.doesNotMatch(up2, /Orbit Swarm sends anonymous counts once a day/);
  const show1 = JSON.parse(execFileSync(swarmBin, ["telemetry", "show", "--json"], { env: cleanEnv, encoding: "utf8", timeout: 10_000 }));
  assert.equal(show1.on, true);
  assert.equal(show1.by, "default");
  assert.ok(typeof show1.shown === "number");
  assert.equal(show1.first, show1.at + FIRST_SEND_DELAY_MS);
  assert.equal(show1.off, null);
  const notices = JSON.parse(execFileSync(swarmBin, ["notice", "list", "--json"], { env: cleanEnv, encoding: "utf8", timeout: 10_000 }));
  const noticeRows = Array.isArray(notices) ? notices : (notices.rows ?? notices.reading ?? []);
  assert.ok(noticeRows.some(n => n.type === "telemetry" && n.cause === "telemetry:notice" && n.form === "read" && n.state === "open"), "To read telemetry notice raised on first run");
  execFileSync(swarmBin, ["telemetry", "off"], { env: cleanEnv, encoding: "utf8", timeout: 10_000 });
  const showOff = JSON.parse(execFileSync(swarmBin, ["telemetry", "show", "--json"], { env: cleanEnv, encoding: "utf8", timeout: 10_000 }));
  assert.equal(showOff.on, false);
  assert.equal(showOff.off, "no");
  const noticesAfter = JSON.parse(execFileSync(swarmBin, ["notice", "list", "--json"], { env: cleanEnv, encoding: "utf8", timeout: 10_000 }));
  const afterRows = Array.isArray(noticesAfter) ? noticesAfter : (noticesAfter.rows ?? noticesAfter.reading ?? []);
  assert.ok(!afterRows.some(n => n.cause === "telemetry:notice" && n.state === "open"), "telemetry.off settles open telemetry notice");
  execFileSync(swarmBin, ["down"], { env: cleanEnv, stdio: "ignore", timeout: 8000 });

  // 2. Clock-forward end-to-end on the packed release module (MAKERS = local receiver):
  //    before notice -> off; notice shown -> on by "default", nothing sent for 24h; after 24h -> exact bytes sent once.
  const relTel = await import(pathToFileURL(path.join(packed.treeDir, "app", "modules", "telemetry.mjs")).href);
  const relStore = new Store(":memory:");
  const relHub = new Hub(relStore, { owner: true, now: () => clock }).use(...MODULES);
  relHub.live.telemetryEnv = {};
  relHub.tables.zone.add({ id: "core", parent: null, isolated: 0, title: "Core", opened: 1 });
  relHub.tables.person.add({ id: "user", at: 1, salt: "test" });
  t.after(() => { relHub.close(); relStore.close(); });

  // Before notice: off, days before notice never counted
  assert.equal(relTel.getConsent(relHub).on, false);
  assert.equal(relTel.countTelemetry(relHub, "task.done.build", 5, { zone: "core", immediate: true, env: {} }), false);

  // Show notice at Day 0 10:00
  const noticed = relTel.recordTelemetryNotice(relHub, { surface: "terminal", lang: "zh", env: {} });
  assert.equal(noticed.shown, true);
  assert.match(noticed.text, /匿名计数/);
  assert.equal(relTel.getConsent(relHub).on, true);
  assert.equal(relTel.getConsent(relHub).by, "default");
  assert.equal(relTel.getConsent(relHub).shown, startMs);

  // Activity dated BEFORE the notice moment (previous day & earlier same day) is never counted!
  assert.equal(relTel.countTelemetry(relHub, "task.done.build", 99, { zone: "core", at: startMs - DAY_MS, immediate: true, env: {} }), false);
  assert.equal(relTel.countTelemetry(relHub, "task.done.build", 99, { zone: "core", at: startMs - 1000, immediate: true, env: {} }), false);
  assert.equal(relStore.value("SELECT count(*) FROM tally"), 0);

  // Activity after notice IS counted
  assert.equal(relTel.countTelemetry(relHub, "task.done.build", 6, { zone: "core", at: startMs + 60_000, immediate: true, env: {} }), true);

  // Move to next UTC day (20h after notice, < 24h): freezes, telemetry show reveals exact bytes, nothing leaves yet
  clock = Date.UTC(2026, 11, 26, 6, 0, 0);
  const frozen = relTel.freezePendingReport(relHub, { now: clock, randomMinute: 0, env: {} });
  assert.ok(frozen);
  const shown = relTel.telemetryShow(relHub, local, { env: {} });
  assert.equal(shown.nextBytes, frozen.body);
  const early = await relTel.deliverPendingReport(relHub, {
    endpoint: receiverOrigin + "/telemetry", now: clock, env: {}, allowHttpLocalhost: true
  });
  assert.equal(early.reason, "before-24h");
  assert.equal(collectorStore.value("SELECT count(*) FROM figure"), 0);

  // Move past 24h after notice: delivers byte-for-byte identical report to local receiver, counted once
  clock = Date.UTC(2026, 11, 26, 11, 0, 0);
  let capturedBytes = null;
  const origAccept = collector.live.telemetryReceiver;
  const delivered = await relTel.deliverPendingReport(relHub, {
    endpoint: receiverOrigin + "/telemetry", now: clock, env: {}, allowHttpLocalhost: true,
    transport: async (ep, bytes, meta) => {
      capturedBytes = bytes.toString("utf8");
      const r = await httpPost(receiverServer.address().port, "/telemetry", bytes);
      return { status: r.status };
    }
  });
  assert.equal(delivered.sent, true);
  assert.equal(delivered.status, 204);
  assert.equal(capturedBytes, shown.nextBytes, "sent payload is byte-for-byte identical to telemetry show");
  const countAfter1 = collectorStore.value("SELECT count(*) FROM figure WHERE name='reported'");
  assert.equal(countAfter1, 1);
  // Resending the exact same report is ignored by receiver (counted once)
  const dupRes = await httpPost(receiverServer.address().port, "/telemetry", Buffer.from(capturedBytes, "utf8"));
  assert.equal(dupRes.status, 204);
  assert.equal(collectorStore.value("SELECT count(*) FROM figure WHERE name='reported'"), 1);

  // 3. Turn off before the first report leaves -> nothing ever leaves
  const offClock = Date.UTC(2026, 11, 25, 10, 0, 0);
  let c2 = offClock;
  const offStore = new Store(":memory:");
  const offHub = new Hub(offStore, { owner: true, now: () => c2 }).use(...MODULES);
  offHub.live.telemetryEnv = {};
  offHub.tables.zone.add({ id: "core", parent: null, isolated: 0, title: "Core", opened: 1 });
  t.after(() => { offHub.close(); offStore.close(); });
  assert.equal(relTel.recordTelemetryNotice(offHub, { surface: "terminal", env: {} }).shown, true);
  assert.equal(relTel.countTelemetry(offHub, "task.done.build", 4, { zone: "core", immediate: true, env: {} }), true);
  c2 = Date.UTC(2026, 11, 26, 6, 0, 0);
  assert.ok(relTel.freezePendingReport(offHub, { now: c2, randomMinute: 0, env: {} }));
  relTel.telemetryOff(offHub, local);
  assert.equal(offStore.value("SELECT count(*) FROM telemetry_pending"), 0);
  c2 = Date.UTC(2026, 11, 26, 12, 0, 0);
  const afterOff = await relTel.deliverPendingReport(offHub, {
    endpoint: receiverOrigin + "/telemetry", now: c2, env: {}, allowHttpLocalhost: true
  });
  assert.equal(afterOff.sent, false);
  assert.equal(afterOff.reason, "none");
  assert.equal(collectorStore.value("SELECT count(*) FROM figure WHERE name='reported'"), 1, "still only the first board's report");
});

test("old boards (declined vs never asked), page boot notice, DO_NOT_TRACK & SWARM_TELEMETRY=0, and auto-off environments", async t => {
  // 1. Old board with explicit decline in telemetry_meta stays off after update
  const ctx1 = makeHub(t);
  ctx1.hub.live.telemetryEndpoint = "https://receiver.example/telemetry";
  ctx1.hub.live.telemetryEnv = {};
  ctx1.store.run("INSERT INTO telemetry_meta(key,value) VALUES('consent',?)",
    JSON.stringify({ on: false, asked: true, by: null, at: ctx1.now - DAY_MS, generation: 0 }));
  assert.equal(getConsent(ctx1.hub).on, false);
  const n1 = recordTelemetryNotice(ctx1.hub, { surface: "terminal", env: {} });
  assert.equal(n1.shown, false);
  assert.equal(n1.reason, "declined");
  assert.equal(getConsent(ctx1.hub).on, false);

  // 2. Old board with legacy state/telemetry.json decline stays off after update
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-tel-leg-"));
  fs.writeFileSync(path.join(legacyDir, "telemetry.json"), JSON.stringify({ form: 1, asked: true, enabled: false, at: "2026-12-20T00:00:00.000Z" }));
  const legStore = new Store(path.join(legacyDir, "board.db"));
  const legHub = new Hub(legStore, { owner: true, now: () => ctx1.now }).use(...MODULES);
  legHub.live.telemetryEndpoint = "https://receiver.example/telemetry";
  legHub.live.telemetryEnv = {};
  t.after(async () => {
    await legHub.close();
    legStore.close();
    fs.rmSync(legacyDir, { recursive: true, force: true });
  });
  const nLeg = recordTelemetryNotice(legHub, { surface: "terminal", env: {} });
  assert.equal(nLeg.shown, false);
  assert.equal(nLeg.reason, "declined");
  assert.equal(getConsent(legHub).on, false);

  // 3. Old board never asked -> page boot raises To read notice (still off until seen), notice.seen sets shown and turns on by default
  const ctx2 = makeHub(t, Date.UTC(2026, 11, 25, 10, 0, 0));
  ctx2.hub.live.telemetryEndpoint = "https://receiver.example/telemetry";
  ctx2.hub.live.telemetryEnv = {};
  ctx2.store.run("INSERT INTO telemetry_meta(key,value) VALUES('consent',?)",
    JSON.stringify({ on: false, asked: false, by: null, at: null, generation: 0 }));
  assert.equal(getConsent(ctx2.hub).on, false);
  const pRes = ensurePageNotice(ctx2.hub, local, { env: {} });
  assert.equal(pRes.raised, true);
  assert.equal(getConsent(ctx2.hub).on, false, "stays off until notice is actually shown");
  assert.equal(getConsent(ctx2.hub).shown, null);
  assert.equal(countTelemetry(ctx2.hub, "task.done.build", 5, { zone: "core", immediate: true, env: {} }), false);
  const telNotice = ctx2.hub.tables.notice.first("WHERE cause='telemetry:notice' AND type='telemetry' AND form='read'");
  assert.ok(telNotice && telNotice.state === "open");
  // Page reports notice.seen -> sets shown and turns telemetry on by default from that exact moment
  const seenAt = ctx2.now + 300_000;
  ctx2.setNow(seenAt);
  await ctx2.hub.do("notice.seen", { args: { ids: ["N" + telNotice.id] } }, local);
  assert.equal(getConsent(ctx2.hub).on, true);
  assert.equal(getConsent(ctx2.hub).by, "default");
  assert.equal(getConsent(ctx2.hub).shown, seenAt);
  const pageShow = telemetryShow(ctx2.hub, ADMIN, { env: {} });
  assert.equal(pageShow.on, true);
  assert.equal(pageShow.shown, seenAt);
  assert.equal(pageShow.first, seenAt + FIRST_SEND_DELAY_MS);
  assert.equal(pageShow.off, null);
  // Pre-notice day and moments before seenAt cannot be counted or frozen
  assert.equal(countTelemetry(ctx2.hub, "task.done.build", 5, { zone: "core", at: seenAt - DAY_MS, immediate: true, env: {} }), false);
  assert.equal(countTelemetry(ctx2.hub, "task.done.build", 5, { zone: "core", at: seenAt - 1000, immediate: true, env: {} }), false);
  assert.equal(freezePendingReport(ctx2.hub, { day: utcDayFromMs(seenAt) - 1, now: seenAt, env: {} }), null);

  // 4. DO_NOT_TRACK=1 and SWARM_TELEMETRY=0 stop an ALREADY frozen waiting report at once
  assert.equal(countTelemetry(ctx2.hub, "task.done.build", 4, { zone: "core", immediate: true, env: {} }), true);
  ctx2.setNow(seenAt + 2 * DAY_MS);
  const waiting = freezePendingReport(ctx2.hub, { day: utcDayFromMs(seenAt), now: ctx2.now, randomMinute: 0, env: {} });
  assert.ok(waiting);
  for (const [env, expectedOff] of [[{ DO_NOT_TRACK: "1" }, "DO_NOT_TRACK"], [{ SWARM_TELEMETRY: "0" }, "SWARM_TELEMETRY"]]) {
    const shown = telemetryShow(ctx2.hub, ADMIN, { env });
    assert.equal(shown.on, false);
    assert.equal(shown.off, expectedOff);
    assert.equal(shown.next, null);
    const sent = await deliverPendingReport(ctx2.hub, {
      endpoint: "https://receiver.example/telemetry", now: ctx2.now, env,
      transport: () => assert.fail("must not transmit under env opt-out")
    });
    assert.equal(sent.sent, false);
    assert.equal(sent.reason, "suppressed");
  }

  // 5. Auto-off environments: CI, demo, trial, test, self-built (no makers), member device
  const cases = [
    ["ci", "ci", { env: { CI: "true" }, endpoint: "https://r.example/telemetry" }],
    ["ci", "ci", { env: { CI: "1" }, endpoint: "https://r.example/telemetry" }],
    ["demo", "demo", { env: { SWARM_DEMO: "1" }, endpoint: "https://r.example/telemetry" }],
    ["test", "ci", { env: { NODE_TEST_CONTEXT: "child" }, endpoint: "https://r.example/telemetry" }],
    ["self-built", "selfbuilt", { env: {}, endpoint: null }]
  ];
  for (const [expected, expectedOff, opts] of cases) {
    const c = makeHub(t);
    assert.equal(autoSuppressionReason(c.hub, opts), expected);
    const r = recordTelemetryNotice(c.hub, { surface: "terminal", ...opts });
    assert.equal(r.shown, false, expected);
    assert.equal(getConsent(c.hub).on, false, expected);
    assert.equal(telemetryShow(c.hub, ADMIN, opts).off, expectedOff, expected);
    assert.equal(countTelemetry(c.hub, "task.done.build", 3, { zone: "core", immediate: true, ...opts }), false, expected);
  }
  // Trial hub
  const cTrial = makeHub(t);
  cTrial.hub.trial = true;
  assert.equal(autoSuppressionReason(cTrial.hub, { env: {}, endpoint: "https://r.example/telemetry" }), "trial");
  assert.equal(recordTelemetryNotice(cTrial.hub, { env: {}, endpoint: "https://r.example/telemetry" }).shown, false);
  assert.equal(telemetryShow(cTrial.hub, ADMIN, { env: {}, endpoint: "https://r.example/telemetry" }).off, "demo");
  // Member device (via real node_line / hub.live.node)
  const cMem = makeHub(t);
  cMem.hub.live.node = { device: "bob.laptop" };
  assert.equal(autoSuppressionReason(cMem.hub, { env: {}, endpoint: "https://r.example/telemetry" }), "member");
  assert.equal(recordTelemetryNotice(cMem.hub, { env: {}, endpoint: "https://r.example/telemetry" }).shown, false);
  const memShow = telemetryShow(cMem.hub, ADMIN, { env: {}, endpoint: "https://r.example/telemetry" });
  assert.equal(memShow.on, false);
  assert.equal(memShow.off, "member");
  assert.equal(memShow.reason, "member");
});

test("two linked hubs with one no: notice on follower activates both, off on one clears both", { timeout: 8000 }, async t => {
  const { paired } = await import("./paired.mjs");
  const { a, b } = await paired(t);
  for (const h of [a, b]) {
    h.live.telemetryEndpoint = "https://receiver.example/telemetry";
    h.live.telemetryEnv = {};
  }
  const noticed = await showTelemetryNotice(b, { surface: "terminal", env: {} });
  assert.equal(noticed.shown, true);
  assert.equal(getConsent(a).on, true);
  assert.equal(getConsent(a).by, "default");
  assert.equal(getConsent(b).on, true);
  assert.equal(getConsent(b).by, "default");
  for (const h of [a, b]) {
    assert.equal(countTelemetry(h, "task.done.build", 2, { immediate: true, env: {} }), true);
    assert.ok(h.store.value("SELECT count(*) FROM tally") > 0);
  }
  await b.do("telemetry.off", {});
  for (const h of [a, b]) {
    assert.equal(getConsent(h).on, false);
    assert.equal(h.store.value("SELECT count(*) FROM tally"), 0);
    assert.equal(h.store.value("SELECT count(*) FROM telemetry_pending"), 0);
  }
});

test("failure counters: agents, harnesses, launches, updates, and hub faults with numeric error sites are counted", async t => {
  const ctx = makeHub(t, Date.UTC(2026, 11, 25, 10, 0, 0));
  const { hub, store } = ctx;
  hub.live.telemetryEnv = {};
  telemetryOn(hub, ADMIN, { env: {} });

  // 1. Hub fault -> hub.fault + numeric crash site + error code
  const err = new TypeError("simulated hub failure");
  hub.fault("test.step", err);

  // 2. Harness failures -> fault.harness (unrecognized protocol + failed trial + probe failure)
  const { check, trial, unrecognized } = await import("../harness/index.mjs");
  hub.tables.harness.put({ id: "codex", version: "0.180.0", state: "good", use: 1, accounts: ["openai"] });
  assert.equal(unrecognized(hub, "codex", 5, 100), true);
  await assert.rejects(() => check(hub, "codex", { probe: async () => { throw Object.assign(Error("broken binary"), { code: "EACCES" }); } }), /broken binary/);
  hub.tables.harness.put({ id: "codex", version: "0.180.0", state: "new", use: 1, accounts: ["openai"] });
  const tr = await trial(hub, "codex", { spend: false, run: async () => ({ ok: false, why: "boom" }) });
  assert.equal(tr.state, "bad");

  // 3. Agent & launch failures -> agent.lost, agent.stopped, shift.failed, agent.failed
  hub.tables.session.add({ name: "agent-1", role: "build", zone: "core", harness: "codex", state: "working", since: ctx.now, origin: "hub" });
  hub.modules.session.change(hub, "agent-1", { state: "lost" });
  hub.modules.session.close(hub, "agent-1", "launch failed");

  // 4. Update outcomes -> program.updated & program.back from update.json
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sw-tel-upd-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const updateFile = path.join(tmp, "update.json");
  fs.writeFileSync(updateFile, JSON.stringify({
    form: 1, change: "up-1", state: "committed", healthy_at: ctx.now + 1000,
    bad: [{ version: "0.1.1", at: ctx.now + 2000, why: "trial failed" }]
  }));
  assert.equal(recordUpdateOutcomes(hub, { updateFile, env: {} }), 2);
  // Idempotent on second read
  assert.equal(recordUpdateOutcomes(hub, { updateFile, env: {} }), 0);

  // Freeze next day and verify all counters + numeric crash site
  ctx.setNow(Date.UTC(2026, 11, 26, 12, 0, 0));
  const frozen = freezePendingReport(hub, { now: ctx.now, randomMinute: 0, env: {} });
  assert.ok(frozen);
  const body = JSON.parse(frozen.body);
  assert.ok(body.count["hub.fault"] >= 1, "hub.fault counted");
  assert.ok(body.count["fault.harness"] >= 2, "fault.harness counted");
  assert.ok(body.count["agent.lost"] >= 1, "agent.lost counted");
  assert.ok(body.count["agent.stopped"] >= 1, "agent.stopped counted");
  assert.ok(body.count["program.updated"] >= 1, "program.updated counted");
  assert.ok(body.count["program.back"] >= 1, "program.back counted");
  assert.ok(body.crash.some(c => typeof c.site === "number" && c.code === "TypeError"), "hub fault numeric site + error code recorded");
  assert.doesNotMatch(frozen.body, /simulated hub failure|broken binary|\.mjs/);
});

test("telemetry server opt-out flags cannot be weakened by client env, while client opt-outs still suppress", async t => {
  for (const [serverEnv, clientEnv, expectedReason] of [
    [{ SWARM_TELEMETRY: "0" }, { SWARM_TELEMETRY: "1" }, "env-off"],
    [{ DO_NOT_TRACK: "1" }, { DO_NOT_TRACK: "0", SWARM_TELEMETRY: "1" }, "do-not-track"],
    [{ CI: "true" }, { CI: "0" }, "ci"],
    [{ SWARM_DEMO: "1" }, { SWARM_DEMO: "0" }, "demo"],
    [{ SWARM_TEST: "1" }, { SWARM_TEST: "0" }, "test"]
  ]) {
    const ctx = makeHub(t);
    ctx.hub.live.telemetryEndpoint = "https://receiver.example/telemetry";
    ctx.hub.live.telemetryEnv = serverEnv;
    const res = await showTelemetryNotice(ctx.hub, { surface: "terminal", env: clientEnv });
    assert.equal(res.shown, false, "client env must never override server " + expectedReason);
    assert.equal(res.reason, expectedReason);
    assert.equal(getConsent(ctx.hub).on, false, "consent must stay off when server opted out");
    assert.equal(getConsent(ctx.hub).shown, null);
  }

  // Client opt-out still suppresses when server has no opt-out
  const ctx2 = makeHub(t);
  ctx2.hub.live.telemetryEndpoint = "https://receiver.example/telemetry";
  ctx2.hub.live.telemetryEnv = {};
  const optOut = await showTelemetryNotice(ctx2.hub, { surface: "terminal", env: { SWARM_TELEMETRY: "0" } });
  assert.equal(optOut.shown, false);
  assert.equal(optOut.reason, "env-off");
  assert.equal(getConsent(ctx2.hub).on, false);
});
