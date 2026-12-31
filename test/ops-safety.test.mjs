import "./home.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import tls from "node:tls";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { backup } from "../core/backup.mjs";
import { Calls } from "../core/call.mjs";
import { entrance } from "../core/entrance.mjs";
import { handler, pageServer, Program } from "../core/http.mjs";
import { applyMode } from "../core/keep-policy.mjs";
import { kept, lives } from "../core/keep-control.mjs";
import { fingerprint, identity, Link, secure } from "../core/link.mjs";
import { begin } from "../core/main.mjs";
import { acknowledgeKeyPin, getKeyRotationState, rotateServerKey } from "../core/move.mjs";
import { DB, socketAt, WEB } from "../core/paths.mjs";
const DB_NAME = path.basename(DB);
import { completeAccessReview, handleAccessReview, isAccessReviewPending, restoreBackup } from "../core/restore.mjs";
import { local, through } from "../core/rights.mjs";
import { versionHeader } from "../core/wire.mjs";
import { acceptMember, unpack } from "../modules/member/line.mjs";
import { checkDatabase } from "../modules/watch/maintenance.mjs";
import { kernel, root } from "./kernel.mjs";

const host = "127.0.0.1";
const hello = { protocol: [1, 1], version: "1.0" };

async function waitUntil(fn, timeoutMs = 8000, stepMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise(r => setTimeout(r, stepMs));
  }
  return null;
}

async function setupMemberLine(t, hub) {
  const own = identity();
  const details = { pin: own.pin, board: "board-ops", incarnation: "inc-1", life: 1, server: "studio" };
  const server = entrance(own, acceptMember(hub, details));
  server.listen(0, host);
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const url = "tls://" + host + ":" + server.address().port;
  details.at = [{ url, pin: own.pin }];
  hub.live.public = { at: details.at };
  const dial = async (device = identity(), targetPin = own.pin) => {
    const socket = await secure(device, url, targetPin);
    const line = new Link(socket, { dial: true, hello: "node" });
    t.after(() => line.close());
    await line.ready;
    return line;
  };
  const invite = async (name, devName = "desk", zone = "core") => {
    const { code } = await hub.do("member.invite", { args: { name, zone: [zone] } }, local);
    const { secret } = unpack(code);
    return { ...hello, name: devName, secret, system: "synthetic" };
  };
  return { own, url, details, dial, invite };
}

describe("OPS-07: DB corruption read-only mode, local-owner read gate & non-normal mode member rejection", () => {
  test("checkDatabase failure writes state/corrupt.json atomically, selects newest backup and healthy peer, stops writes, closes lines, and messages keeper { again: read }", async t => {
    const dir = fs.mkdtempSync(path.join(root, "ops07-check-"));
    const stateDir = path.join(dir, "state");
    const dbFile = path.join(stateDir, DB_NAME);
    const sock = socketAt("hub", dir, root);
    const started = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
    t.after(() => started.end());
    const { hub } = started;

    hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
    const snap = await backup({ hub, root: dir, stateDir, dbFile, skipBoot: true });

    const acks = new Map([
      ["peer-old", { here: 4, "peer-old": 10 }],
      ["peer-fresh", { here: 12, "peer-fresh": 20 }],
      ["peer-paused", { here: 99, "peer-paused": 99 }],
      ["peer-err", { here: 99, "peer-err": 99 }],
      ["peer-witness", { here: 99, "peer-witness": 99 }]
    ]);
    hub.peer = {
      id: "here",
      links: new Map([
        ["peer-old", { done: false, sealed: false, info: { since: 100, paused: false } }],
        ["peer-fresh", { done: false, sealed: false, info: { since: 200, paused: false } }],
        ["peer-paused", { done: false, sealed: false, info: { since: 300, paused: true } }],
        ["peer-err", { done: false, sealed: false, info: { since: 300, paused: false } }],
        ["peer-witness", { done: false, sealed: true, info: { since: 300, paused: false } }]
      ]),
      witnesses: () => ["peer-witness"],
      copies: () => ["here", "peer-old", "peer-fresh", "peer-paused", "peer-err"],
      syncError: id => id === "peer-err" ? "drift" : undefined
    };
    hub.ledger = {
      id: "here",
      vector: () => ({ here: 12 }),
      acked: (peerId, origin) => acks.get(peerId)?.[origin] ?? 0,
      closedAt: () => null
    };

    let closedMemberLine = false;
    hub.live.memberLines = new Map([["alice.desk", { close() { closedMemberLine = true; } }]]);

    const restartMsgs = [];
    const res = await checkDatabase(hub, true, {
      nightly: true,
      checkFn: async () => ({ ok: false, check: "rowid 42 missing from index event_at" }),
      requestRestart: msg => restartMsgs.push(msg)
    });

    assert.equal(res.ok, false);
    assert.equal(res.mode, "read");
    assert.equal(res.newestBackup, snap.name);
    assert.equal(res.newestPeer, "peer-fresh");
    assert.match(res.next, /swarm server restore /);

    const corruptPath = path.join(stateDir, "corrupt.json");
    assert.equal(fs.existsSync(corruptPath), true);
    const saved = JSON.parse(fs.readFileSync(corruptPath, "utf8"));
    assert.equal(saved.check, "rowid 42 missing from index event_at");
    assert.equal(saved.newestBackup, snap.name);
    assert.equal(saved.newestBackupDir, snap.dir);
    assert.equal(saved.newestPeer, "peer-fresh");
    assert.equal(saved.db, dbFile);

    assert.equal(restartMsgs.length, 1);
    assert.deepEqual(restartMsgs[0], {
      again: "read",
      check: "rowid 42 missing from index event_at",
      newestBackup: snap.name,
      newestPeer: "peer-fresh"
    });
    assert.equal(hub.mode, "read");
    assert.equal(hub.readOnly, true);
    assert.equal(closedMemberLine, true);
    assert.throws(() => hub.tx(() => {}), { code: "broken" });
  });

  test("real corrupted SQLite file triggers checkIntegrityChild -> state/corrupt.json -> { again: read } without relying on damaged DB writes", async t => {
    const dir = fs.mkdtempSync(path.join(root, "ops07-real-corrupt-"));
    const stateDir = path.join(dir, "state");
    const dbFile = path.join(stateDir, DB_NAME);
    const sock = socketAt("hub", dir, root);
    const started = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
    t.after(() => started.end());
    const { hub } = started;
    hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
    const snap = await backup({ hub, root: dir, stateDir, dbFile, skipBoot: true });
    hub.store.exec("PRAGMA wal_checkpoint(TRUNCATE)");

    // Corrupt a page in the real SQLite database file on disk.
    const fd = fs.openSync(dbFile, "r+");
    try {
      const junk = Buffer.alloc(4096, 0xA5);
      const stat = fs.fstatSync(fd);
      fs.writeSync(fd, junk, 0, junk.length, Math.max(0, stat.size - 4096));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    const msgs = [];
    const res = await checkDatabase(hub, true, { nightly: true, requestRestart: m => msgs.push(m) });
    assert.equal(res.ok, false);
    assert.equal(res.mode, "read");
    assert.equal(res.newestBackup, snap.name);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].again, "read");
    const corrupt = JSON.parse(fs.readFileSync(path.join(stateDir, "corrupt.json"), "utf8"));
    assert.equal(corrupt.newestBackup, snap.name);
    assert.ok(corrupt.check && corrupt.check !== "ok");
    assert.equal(hub.readOnly, true);
  });

  test("tampered external object file (form=2) fails checkDatabase with dbOk=true without entering read-only mode, while inline row corruption (form=0) enters read-only", async t => {
    const dir = fs.mkdtempSync(path.join(root, "ops07-obj-split-"));
    const stateDir = path.join(dir, "state");
    const dbFile = path.join(stateDir, DB_NAME);
    const sock = socketAt("hub", dir, root);
    const started = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
    t.after(() => started.end());
    const { hub } = started;

    const big = Buffer.alloc(96 * 1024, 0x33);
    const extDigest = await hub.objects.put(big, { kept: 1 });
    const extPath = hub.objects.path(extDigest);
    const tampered = Buffer.from(big);
    tampered[128] ^= 0xff;
    fs.writeFileSync(extPath, tampered);

    const msgs = [];
    const extRes = await checkDatabase(hub, true, { requestRestart: m => msgs.push(m) });
    assert.equal(extRes.ok, false);
    assert.equal(extRes.dbOk, true);
    assert.match(extRes.check, new RegExp(extDigest.slice(0, 8)));
    assert.equal(msgs.length, 0, "external object loss must not trigger keeper read-only restart");
    assert.equal(fs.existsSync(path.join(stateDir, "corrupt.json")), false);
    assert.equal(hub.readOnly, false);
    assert.equal(hub.mode, "normal");

    // Restore valid external file, then corrupt an inline object row (form=0) in SQLite.
    fs.writeFileSync(extPath, big);
    const inlineDigest = hub.objects.now(Buffer.from("inline-payload"), { kept: 1 });
    hub.store.run("UPDATE object SET body = ? WHERE digest = ?", Buffer.from("tampered-row!!"), inlineDigest);
    hub.store.exec("PRAGMA wal_checkpoint(TRUNCATE)");

    const rowRes = await checkDatabase(hub, true, { requestRestart: m => msgs.push(m) });
    assert.equal(rowRes.ok, false);
    assert.equal(rowRes.mode, "read");
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].again, "read");
    assert.equal(fs.existsSync(path.join(stateDir, "corrupt.json")), true);
    assert.equal(hub.readOnly, true);
  });

  test("open verb on web-disabled hub (SWARM_PORT=0) rejects local open with 409 state and allows --phone without onRevoke tx error", async t => {
    const dir = fs.mkdtempSync(path.join(root, "ops10-open-"));
    const stateDir = path.join(dir, "state");
    const dbFile = path.join(stateDir, DB_NAME);
    const sock = socketAt("hub", dir, root);
    const started = await begin({ db: dbFile, socket: sock, port: null, mode: "normal" });
    t.after(() => started.end());
    const { hub } = started;

    await assert.rejects(
      hub.do("open", { args: { browser: false } }, local),
      err => err.code === "state" && err.status === 409
    );

    hub.live.public = { open: true, pages: true, url: "https://board.example.test" };
    const phone = await hub.do("open", { args: { phone: true, browser: false } }, local);
    assert.match(phone.url, /^https:\/\/board\.example\.test\/enter#[A-Za-z0-9_-]+$/);
    assert.equal(hub.live.webKeys?.bound, true);
  });

  test("keeper handles { again: read } IPC, sets state.mode=read, persists state/corrupt.json, and restarts hub in SWARM_MODE=read", async t => {
    const dir = fs.mkdtempSync(path.join(root, "ops07-keeper-"));
    const stateDir = path.join(dir, "state");
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const triggerFile = path.join(dir, "trigger-corrupt");
    const modesLog = path.join(dir, "modes.log");
    const fakeMain = path.join(dir, "fake-main.mjs");

    fs.writeFileSync(fakeMain, [
      'import fs from "node:fs";',
      'const mode = process.env.SWARM_MODE || "normal";',
      "fs.appendFileSync(" + JSON.stringify(modesLog) + ", mode + String.fromCharCode(10));",
      'process.send?.("ready");',
      'let sent = false;',
      'const poll = setInterval(() => {',
      "  if (!sent && mode === \"normal\" && fs.existsSync(" + JSON.stringify(triggerFile) + ")) {",
      '    sent = true;',
      '    process.send?.({ again: "read", check: "injected page corruption" });',
      '  }',
      '}, 25);',
      'process.once("SIGTERM", () => { clearInterval(poll); process.exit(0); });'
    ].join("\n"));

    const keepUrl = pathToFileURL(path.resolve("core/keep.mjs")).href;
    const runKeep = "import { keep } from " + JSON.stringify(keepUrl) + "; await keep({ silence: 10000, pause: 50, grace: 400, downGrace: 500, readyTimeout: 5000, output: \"ignore\", mainPath: " + JSON.stringify(fakeMain) + " });";
    const child = spawn(process.execPath, ["--input-type=module", "-e", runKeep], {
      env: { ...process.env, SWARM_ROOT: dir, SWARM_HOME: root, SWARM_PORT: "0" },
      stdio: ["ignore", "ignore", "pipe"]
    });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk; });
    t.after(async () => {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await Promise.race([once(child, "exit"), new Promise(r => setTimeout(r, 3000))]);
        if (child.exitCode === null) child.kill("SIGKILL");
      }
    });

    const keeperFile = path.join(stateDir, "keeper.json");
    const firstReady = await waitUntil(() => {
      const k = kept(keeperFile);
      return k.ready && k.mode === "normal" && lives(k.hub) ? k : null;
    });
    assert.ok(firstReady, "keeper should reach ready in normal mode; stderr=" + stderr);
    const firstHubPid = firstReady.hub;

    fs.writeFileSync(triggerFile, "now");

    const readReady = await waitUntil(() => {
      const k = kept(keeperFile);
      return k.ready && k.mode === "read" && k.hub && k.hub !== firstHubPid ? k : null;
    });
    assert.ok(readReady, "keeper must restart hub into mode=read after { again: read }; stderr=" + stderr);
    assert.equal(readReady.mode, "read");

    const corruptJson = JSON.parse(fs.readFileSync(path.join(stateDir, "corrupt.json"), "utf8"));
    assert.equal(corruptJson.check, "injected page corruption");
    const modes = fs.readFileSync(modesLog, "utf8").trim().split("\n");
    assert.deepEqual(modes, ["normal", "read"]);
  });

  test("core/access.mjs read() & row() in read-only mode allow ONLY local owner and reject all non-local/non-owner callers", async t => {
    const h = kernel(t);
    h.tables.zone.add({ id: "core", title: "Core", opened: 1 });
    h.tables.person.add({ id: "alice", title: "Alice", state: "open", by: "user", at: 1, salt: "s1" });
    h.tables.granted.add({ person: "alice", zone: "*", level: 5, by: "user", at: 1 });
    h.tables.device.add({ id: "alice.desk", person: "alice", kind: "node", pin: "a".repeat(64), state: "open", at: 1 });
    h.tables.device.add({ id: "user.laptop", person: "user", kind: "node", pin: "b".repeat(64), state: "open", at: 1 });
    h.tables.device.add({ id: "user.phone-1", person: "user", kind: "page", pin: "c".repeat(64), state: "open", at: 1, until: h.now() + 86_400_000 });
    h.tables.local_page.add({ id: "user.page-1", person: "user", issuer: local, pin: "d".repeat(64), until: h.now() + 86_400_000 });
    h.tables.session.add({ name: "ada", person: "user", role: "build", zone: "core", state: "idle", origin: "hub", since: 1 });
    h.tables.program.add({ name: "triage", title: "Triage", person: "user", zones: ["core"], level: 2, token: 1, at: 1, until: h.now() + 86_400_000 });
    h.tables.session.add({ name: "triage", person: "user", role: "program", zone: "core", state: "idle", origin: "program", end: "user.prog-1", since: 1 });
    h.tables.device.add({ id: "user.prog-1", person: "user", kind: "program", session: "triage", pin: "e".repeat(64), state: "open", at: 1, until: h.now() + 86_400_000 });

    const aliceCaller = { name: "alice", person: "alice", role: "member", trust: "member", end: "alice.desk", proof: "device" };
    const retainedMemberWindow = through(h, aliceCaller);

    applyMode(h, { mode: "read" });

    assert.ok(h.read("zones").length >= 1);
    assert.ok(h.read("zones", {}, local).length >= 1);
    assert.equal(h.row("zone/core", local)?.id, "core");
    const localWebOwner = { name: "user", person: "user", role: "user", page: "user.page-1", surface: "web", proof: "device", trust: "own", external: false };
    assert.ok(h.read("zones", {}, localWebOwner).length >= 1);
    assert.equal(h.row("zone/core", localWebOwner)?.id, "core");
    assert.ok(h.read("boot", {}, { owner: true }));

    const rejectedCallers = [
      ["admin member", aliceCaller],
      ["guest", { name: "guest", person: "guest", role: "guest", trust: "outside" }],
      ["remote owner node", { name: "user", person: "user", role: "user", end: "user.laptop", external: true, trust: "swarm", proof: "device" }],
      ["remote owner phone", { name: "user", person: "user", role: "member", end: "user.phone-1", external: true, surface: "phone", trust: "outside", proof: "device" }],
      ["local owner agent", { name: "ada", session: "ada", person: "user", role: "build", zone: "core", trust: "swarm", proof: null }],
      ["program", { name: "triage", session: "triage", person: "user", role: "program", zone: "core", end: "user.prog-1", trust: "swarm", proof: null }],
      ["preview --as", { ...local, as: "alice" }],
      ["non-owner presentation", { owner: false }],
      ["peer routed", { ...local, viaHub: "peer-b" }]
    ];
    for (const [label, who] of rejectedCallers) {
      assert.throws(() => h.read("zones", {}, who), e => e.code === "state" && e.status === 409 && e.mode === "read", "read() should reject " + label);
      assert.throws(() => h.row("zone/core", who), e => e.code === "state" && e.status === 409 && e.mode === "read", "row() should reject " + label);
    }
    assert.throws(() => retainedMemberWindow.read("zones"), e => e.code === "state" && e.status === 409);
    assert.throws(() => retainedMemberWindow.row("zone/core"), e => e.code === "state" && e.status === 409);
    await assert.rejects(h.do("zone.open", { args: { id: "newzone", title: "New" } }, local), { code: "broken" });
  });

  test("modules/member/line.mjs rejects join, hello, and active node traffic whenever hub.mode !== normal with structured retry-later pointing to current mode", async t => {
    const h = kernel(t);
    h.tables.zone.add({ id: "core", title: "Core", opened: 1 });
    const { dial, invite } = await setupMemberLine(t, h);

    const anaKey = identity();
    const activeLine = await dial(anaKey);
    const joined = await activeLine.request("join", await invite("ana", "desk"));
    assert.equal(joined.you, "ana.desk");

    const beaInvite = await invite("bea", "laptop");

    for (const mode of ["rest", "read", "trial"]) {
      h.mode = mode;
      h.readOnly = mode === "read";
      h.rest = mode !== "normal";
      h.trial = mode === "trial";

      const fresh = await dial();
      await assert.rejects(
        fresh.request("join", beaInvite),
        e => e.status === 503 && e.code === "away" && e.case === "retry-later" && e.mode === mode
      );
      fresh.close();

      const returning = await dial(anaKey);
      await assert.rejects(
        returning.request("hello", hello),
        e => e.status === 503 && e.code === "away" && e.case === "retry-later" && e.mode === mode
      );
      returning.close();

      await assert.rejects(
        activeLine.request("read", { read: "people" }),
        e => e.status === 503 && e.code === "away" && e.case === "retry-later" && e.mode === mode
      );
    }

    h.mode = "normal";
    h.readOnly = false;
    h.rest = false;
    h.trial = false;

    const reconn = await dial(anaKey);
    assert.equal((await reconn.request("hello", hello)).you, "ana.desk");
    const beaLine = await dial();
    assert.equal((await beaLine.request("join", beaInvite)).you, "bea.laptop");
  });
});

describe("OPS-08: Post-restore access-review gate across member lines, HTTP, outbox maybe & terminal --approve", () => {
  test("member/line.mjs refuses join, hello, program bearer, and node traffic with structured review-pending until completeAccessReview clears it", async t => {
    const dir = fs.mkdtempSync(path.join(root, "ops08-line-"));
    const stateDir = path.join(dir, "state");
    const dbFile = path.join(stateDir, DB_NAME);
    const started = await begin({ db: dbFile, socket: socketAt("hub", dir, root), port: null, mode: "normal" });
    t.after(() => started.end());
    const { hub } = started;
    hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });

    const { dial, invite } = await setupMemberLine(t, hub);
    const anaKey = identity();
    const activeLine = await dial(anaKey);
    const joined = await activeLine.request("join", await invite("ana", "desk"));
    assert.equal(joined.you, "ana.desk");

    const progPin = "f".repeat(64);
    hub.tx(() => {
      hub.tables.program.add({ name: "bot", title: "Bot", person: "ana", zones: ["core"], level: 2, token: 1, at: hub.now(), until: hub.now() + 86_400_000 });
      hub.tables.session.add({ name: "bot", person: "ana", role: "program", zone: "core", state: "idle", origin: "program", end: "ana.prog-1", since: hub.now() });
      hub.tables.device.add({ id: "ana.prog-1", person: "ana", kind: "program", session: "bot", pin: progPin, state: "open", at: hub.now(), until: hub.now() + 86_400_000 });
    });

    const beaInvite = await invite("bea", "laptop");

    fs.writeFileSync(path.join(stateDir, "access-review.json"), JSON.stringify({ required: true, life: 2 }));

    const fresh = await dial();
    await assert.rejects(
      fresh.request("join", beaInvite),
      e => e.status === 503 && e.code === "away" && e.case === "review-pending"
    );
    fresh.close();

    const returning = await dial(anaKey);
    await assert.rejects(
      returning.request("hello", hello),
      e => e.status === 503 && e.code === "away" && e.case === "review-pending"
    );
    returning.close();

    await assert.rejects(
      activeLine.request("bearer", { pin: progPin }),
      e => e.status === 503 && e.code === "away" && e.case === "review-pending"
    );
    await assert.rejects(
      activeLine.request("read", { read: "people" }),
      e => e.status === 503 && e.code === "away" && e.case === "review-pending"
    );

    completeAccessReview(stateDir, { reviewedBy: "user", caller: local });
    const okHello = await dial(anaKey);
    assert.equal((await okHello.request("hello", hello)).you, "ana.desk");
    const bearerRes = await okHello.request("bearer", { pin: progPin });
    assert.equal(bearerRes.name, "bot");
    const roster = await okHello.request("read", { read: "people" });
    assert.ok(roster.rows.some(r => r.id === "ana"));
  });

  test("non-local HTTP reads/do (member, guest, program bearer, external web) are gated with 503 review-pending while local owner succeeds", async t => {
    const dir = fs.mkdtempSync(path.join(root, "ops08-http-"));
    const stateDir = path.join(dir, "state");
    const dbFile = path.join(stateDir, DB_NAME);
    const started = await begin({ db: dbFile, socket: socketAt("hub", dir, root), port: null, mode: "normal" });
    t.after(() => started.end());
    const { hub } = started;
    hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
    hub.tx(() => {
      hub.tables.person.add({ id: "alice", title: "Alice", state: "open", by: "user", at: hub.now(), salt: "s2" });
      hub.tables.granted.add({ person: "alice", zone: "core", level: 3, by: "user", at: hub.now() });
      hub.tables.granted.add({ person: "guest", zone: "core", level: 1, by: "user", at: hub.now() });
      hub.tables.device.add({ id: "alice.desk", person: "alice", kind: "node", pin: "1".repeat(64), state: "open", at: hub.now() });
      hub.tables.local_page.add({ id: "user.page-1", person: "user", issuer: local, pin: "2".repeat(64), until: hub.now() + 86_400_000 });
    });

    const prog = await hub.do("program.add", { args: { name: "ci-bot", zone: ["core"], right: "work", token: true } }, local);
    assert.ok(prog.token);

    let currentCaller = local;
    const route = handler(hub);
    const apiServer = http.createServer((req, res) => route(req, res, currentCaller));
    apiServer.listen(0, host);
    await once(apiServer, "listening");
    t.after(async () => {
      apiServer.closeAllConnections();
      await new Promise(r => apiServer.close(r));
    });
    const apiBase = "http://" + host + ":" + apiServer.address().port;

    const program = new Program(WEB);
    const localPageSrv = pageServer(hub, { program, owner: true, pages: true });
    await once(localPageSrv.server.listen(0, host), "listening");
    t.after(() => localPageSrv.shut());
    const localPageBase = "http://" + host + ":" + localPageSrv.server.address().port;

    const extPageSrv = pageServer(hub, { program, owner: false, host: "ext.example.test", pages: true, guests: true });
    await once(extPageSrv.server.listen(0, host), "listening");
    t.after(() => extPageSrv.shut());
    const extBase = "http://" + host + ":" + extPageSrv.server.address().port;

    fs.writeFileSync(path.join(stateDir, "access-review.json"), JSON.stringify({ required: true, life: 2 }));

    const hdrs = { "Swarm-Version": versionHeader(), "Content-Type": "application/json" };

    currentCaller = local;
    assert.equal((await fetch(apiBase + "/api/zones", { headers: hdrs })).status, 200);
    currentCaller = { name: "user", person: "user", role: "user", page: "user.page-1", surface: "web", proof: "device", trust: "own", external: false };
    assert.equal((await fetch(apiBase + "/api/zones", { headers: hdrs })).status, 200);

    currentCaller = { name: "alice", person: "alice", role: "member", trust: "member", end: "alice.desk", proof: "device" };
    const memRead = await fetch(apiBase + "/api/zones", { headers: hdrs });
    assert.equal(memRead.status, 503);
    assert.equal((await memRead.json()).case, "review-pending");
    assert.ok(Number(memRead.headers.get("retry-after")) >= 1);

    const memDo = await fetch(apiBase + "/do/task.add", {
      method: "POST", headers: hdrs,
      body: JSON.stringify({ key: "k-mem-1", args: { title: "Blocked", zone: "core" } })
    });
    assert.equal(memDo.status, 503);
    assert.equal((await memDo.json()).case, "review-pending");

    const bearerRead = await fetch(localPageBase + "/api/zones", {
      headers: { ...hdrs, Authorization: "Bearer " + prog.token }
    });
    assert.equal(bearerRead.status, 503);
    assert.equal((await bearerRead.json()).case, "review-pending");

    const bearerDo = await fetch(localPageBase + "/do/task.add", {
      method: "POST",
      headers: { ...hdrs, Authorization: "Bearer " + prog.token },
      body: JSON.stringify({ key: "k-prog-1", args: { title: "Blocked bot", zone: "core" } })
    });
    assert.equal(bearerDo.status, 503);
    assert.equal((await bearerDo.json()).case, "review-pending");

    const rawHttp = (port, method, reqPath, headers, body) => new Promise((resolve, reject) => {
      const req = http.request({ host, port, method, path: reqPath, headers }, res => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", c => { data += c; });
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, json: () => JSON.parse(data) }));
      });
      req.on("error", reject);
      if (body) req.write(body);
      req.end();
    });
    const extPort = extPageSrv.server.address().port;
    const extGuest = await rawHttp(extPort, "GET", "/api/boot", { ...hdrs, Host: "ext.example.test" });
    assert.equal(extGuest.status, 503);
    assert.equal(extGuest.json().case, "review-pending");

    const extEnter = await rawHttp(extPort, "POST", "/enter",
      { "Content-Type": "application/json", Host: "ext.example.test", Origin: "https://ext.example.test" },
      JSON.stringify({ code: "not-used" })
    );
    assert.equal(extEnter.status, 503);
    assert.equal(extEnter.json().case, "review-pending");

    completeAccessReview(stateDir, { reviewedBy: "user", caller: local });

    assert.equal((await fetch(apiBase + "/api/zones", { headers: hdrs })).status, 200);
    const bearerAfter = await fetch(localPageBase + "/api/zones", {
      headers: { ...hdrs, Authorization: "Bearer " + prog.token }
    });
    assert.equal(bearerAfter.status, 200);
    const extGuestAfter = await rawHttp(extPort, "GET", "/api/boot", { ...hdrs, Host: "ext.example.test" });
    assert.equal(extGuestAfter.status, 200);
  });

  test("restoreBackup marks waiting outbox rows maybe and Calls gates automatic outbox sends & incoming calls until completeAccessReview clears it", async t => {
    const srcDir = fs.mkdtempSync(path.join(root, "ops08-outbox-src-"));
    const srcState = path.join(srcDir, "state");
    const srcDb = path.join(srcState, DB_NAME);
    const src = await begin({ db: srcDb, socket: socketAt("hub", srcDir, root), port: null, mode: "normal" });
    t.after(() => src.end());

    src.hub.tables.zone.add({ id: "core", title: "Core", opened: src.hub.now() });
    const reqPayload = { life: 1, incarnation: "alone", device: "here", who: "user", key: "k-before-restore", verb: "say", args: { args: { to: ["@core"], text: "hello" } } };
    src.hub.store.run(
      "INSERT INTO outbox(key,who,verb,args,of,seen,life,incarnation,base,at,state,destination) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      "k-before-restore", "user", "say", JSON.stringify(reqPayload), "digest-1", "{}", 1, "alone", "null", src.hub.now(), "waiting", "peer-b"
    );
    const snap = await backup({ hub: src.hub, root: srcDir, stateDir: srcState, dbFile: srcDb, skipBoot: true });
    await src.end();

    const dstDir = fs.mkdtempSync(path.join(root, "ops08-outbox-dst-"));
    const restored = await restoreBackup(snap.dir, { targetRoot: dstDir, skipBoot: true });
    const dstState = path.dirname(restored.db);
    assert.equal(isAccessReviewPending(dstState), true);

    const live = await begin({ db: restored.db, socket: socketAt("hub", dstDir, root), port: null, mode: "normal" });
    t.after(() => live.end());
    const { hub } = live;

    assert.equal(hub.store.value("SELECT state FROM outbox WHERE key='k-before-restore'"), "maybe");

    let forwarded = 0;
    hub.peer = {
      id: "here",
      links: new Map([["peer-b", { done: false }]]),
      request: async () => { forwarded++; return { at: ["peer-b", 1, "sum"], data: { ok: true }, kept: 1 }; }
    };
    const fakeLedger = { hub, store: hub.store, name: "here", seq: () => 1, sumAt: () => "sum", reached: async () => {} };
    const calls = new Calls(fakeLedger);
    const waitReq = { life: 1, incarnation: "alone", device: "here", who: "user", key: "k-wait-1", verb: "say", args: { args: { to: ["@core"], text: "queued" } } };
    hub.store.run(
      "INSERT INTO outbox(key,who,verb,args,of,seen,life,incarnation,base,at,state,destination) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      "k-wait-1", "user", "say", JSON.stringify(waitReq), "digest-2", "{}", 1, "alone", "null", hub.now(), "waiting", "peer-b"
    );

    await calls.retry();
    assert.equal(forwarded, 0);
    assert.equal(hub.store.value("SELECT state FROM outbox WHERE key='k-before-restore'"), "maybe");
    assert.equal(hub.store.value("SELECT state FROM outbox WHERE key='k-wait-1'"), "waiting");

    await assert.rejects(
      calls.receive("say", { args: { to: ["@core"], text: "hi" } }, { name: "user", role: "user" }, "k-in-1", "peer-b", { device: "peer-b", life: 1, incarnation: "alone" }),
      e => e.code === "away" && e.status === 503 && e.case === "review-pending"
    );

    await assert.rejects(calls.send("peer-b", reqPayload), e => e.code === "maybe" || e.code === "again");
    assert.equal(forwarded, 0);

    completeAccessReview(dstState, { reviewedBy: "user", caller: local });
    assert.equal(isAccessReviewPending(dstState), false);
    await calls.retry();
    assert.equal(hub.store.value("SELECT state FROM outbox WHERE key='k-before-restore'"), "maybe");
  });

  test("shared completeAccessReview & handleAccessReview assert atTerminal(caller) and refuse agents, members, remote owners, and web pages", () => {
    const dir = fs.mkdtempSync(path.join(root, "ops08-approve-"));
    const stateDir = path.join(dir, "state");
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(stateDir, "access-review.json"), JSON.stringify({ required: true, life: 2 }));

    const nonTerminalCallers = [
      ["agent", { name: "ada", session: "ada", person: "user", role: "build", agent: true, proof: null }],
      ["member", { name: "alice", person: "alice", role: "member", trust: "member", proof: "device" }],
      ["remote owner", { ...local, remote: true }],
      ["external owner", { ...local, external: true }],
      ["local web page", { name: "user", person: "user", role: "user", page: "user.page-1", surface: "web", proof: "device", trust: "own" }],
      ["null caller", null]
    ];
    for (const [label, caller] of nonTerminalCallers) {
      assert.throws(
        () => completeAccessReview(stateDir, { reviewedBy: "user", caller }),
        e => e.code === "right" && e.status === 403,
        "completeAccessReview must reject " + label
      );
      assert.throws(
        () => handleAccessReview(stateDir, { approve: true, reviewedBy: "user", caller }),
        e => e.code === "right" && e.status === 403,
        "handleAccessReview --approve must reject " + label
      );
      assert.equal(isAccessReviewPending(stateDir), true);
    }

    assert.deepEqual(handleAccessReview(stateDir, { approve: false, caller: local }), { pending: true });
    const approved = handleAccessReview(stateDir, { approve: true, reviewedBy: "user", caller: local });
    assert.equal(approved.ok, true);
    assert.equal(isAccessReviewPending(stateDir), false);
  });
});

describe("OPS-31: Server key cutover clean disconnect of unacknowledged devices", () => {
  test("server.key --cutover refuses by default listing pending devices; --cutover --disconnect cuts unacked devices + dependent pages/programs and preserves acked devices", async t => {
    const h = kernel(t);
    h.tables.zone.add({ id: "core", title: "Core", opened: 1 });
    for (const person of ["alice", "bob", "carol"]) {
      h.tables.person.add({ id: person, title: person, state: "open", by: "user", at: 1, salt: "s-" + person });
    }
    h.tables.device.add({ id: "alice.online", person: "alice", kind: "node", pin: "a".repeat(64), state: "open", at: 1 });
    h.tables.device.add({ id: "bob.lost", person: "bob", kind: "node", pin: "b".repeat(64), state: "open", at: 1 });
    h.tables.device.add({ id: "bob.page-1", person: "bob", kind: "page", via: "bob.lost", pin: "c".repeat(64), state: "open", at: 1, until: h.now() + 86_400_000 });
    h.tables.device.add({ id: "bob.prog-1", person: "bob", kind: "program", via: "bob.lost", pin: "d".repeat(64), state: "open", at: 1, until: h.now() + 86_400_000 });
    h.tables.device.add({ id: "carol.offline", person: "carol", kind: "node", pin: "e".repeat(64), state: "open", at: 1 });
    h.tables.local_page.add({ id: "lp-bob", person: "bob", issuer: { name: "bob", person: "bob", end: "bob.lost" }, pin: "f".repeat(64), until: h.now() + 86_400_000 });

    let bobLineClosed = false;
    let aliceLineClosed = false;
    h.live.memberLines = new Map([
      ["bob.lost", { close() { bobLineClosed = true; } }],
      ["alice.online", { close() { aliceLineClosed = true; } }]
    ]);

    const staged = await rotateServerKey(h, { next: true }, local, { distribute: async () => {} });
    acknowledgeKeyPin(h, { device: "alice.online", keyId: staged.nextKeyId });

    await assert.rejects(
      rotateServerKey(h, { disconnect: true }, local),
      e => e.code === "usage" && e.status === 400
    );

    await assert.rejects(
      rotateServerKey(h, { cutover: true, disconnect: true }, { ...local, remote: true }, { now: h.now() + 30 * 86_400_000 }),
      e => e.code === "right" && e.status === 403
    );

    await assert.rejects(
      rotateServerKey(h, { cutover: true }, local, { now: h.now() + 30 * 86_400_000 }),
      e => e.code === "state" &&
        e.unacknowledged?.includes("bob.lost") &&
        e.unacknowledged?.includes("carol.offline") &&
        e.next?.some(cmd => cmd.includes("--cutover --disconnect"))
    );
    assert.equal(h.tables.device.get("bob.lost").state, "open");
    assert.equal(h.tables.device.get("carol.offline").state, "open");

    await assert.rejects(
      rotateServerKey(h, { cutover: true, disconnect: true }, local, { now: h.now() + 1000 }),
      /30 days/
    );
    assert.equal(h.tables.device.get("bob.lost").state, "open");

    const preview = await rotateServerKey(h, { cutover: true, disconnect: true }, { ...local, dry: true }, { now: h.now() + 30 * 86_400_000 });
    assert.equal(preview.ok, true);
    assert.equal(preview.dry, true);
    assert.deepEqual(preview.disconnectedDevices, ["bob.lost", "carol.offline"]);
    assert.equal(preview.reinviteRequired, true);
    assert.equal(h.tables.device.get("bob.lost").state, "open");
    assert.equal(h.tables.front.get(1).own.pin, staged.pins[0]);

    const cut = await rotateServerKey(h, { cutover: true, disconnect: true }, local, { now: h.now() + 30 * 86_400_000 });
    assert.equal(cut.ok, true);
    assert.equal(cut.action, "cutover");
    assert.equal(cut.currentKeyId, staged.nextKeyId);
    assert.deepEqual(cut.pins, [staged.pins[1]]);
    assert.deepEqual(cut.disconnectedDevices, ["bob.lost", "carol.offline"]);
    assert.deepEqual(cut.reinviteDevices, ["bob.lost", "carol.offline"]);
    assert.equal(cut.reinviteRequired, true);
    assert.equal(h.tables.front.get(1).own.pin, staged.pins[1]);
    assert.equal(getKeyRotationState(h).next, null);

    assert.equal(h.tables.device.get("bob.lost").state, "cut");
    assert.ok(h.tables.device.get("bob.lost").cut != null);
    assert.equal(h.tables.device.get("bob.page-1").state, "cut");
    assert.equal(h.tables.device.get("bob.page-1").pin, null);
    assert.equal(h.tables.device.get("bob.prog-1").state, "cut");
    assert.equal(h.tables.device.get("bob.prog-1").pin, null);
    assert.equal(h.tables.device.get("carol.offline").state, "cut");
    assert.equal(h.tables.local_page.get("lp-bob"), undefined);
    assert.equal(bobLineClosed, true);

    assert.equal(h.tables.device.get("alice.online").state, "open");
    assert.equal(aliceLineClosed, false);

    const cutEvents = h.events.all("WHERE kind='member.cut' ORDER BY seq");
    assert.deepEqual(cutEvents.map(e => e.data.end), ["bob.lost", "carol.offline"]);
    const keyEvent = h.events.first("WHERE kind='hub.key' ORDER BY seq DESC");
    assert.deepEqual(keyEvent.data.disconnectedDevices, ["bob.lost", "carol.offline"]);
  });

  test("live TLS server key --cutover --disconnect disconnects unacknowledged device while acknowledged device reconnects on new cert without re-invite", { timeout: 10000 }, async t => {
    const h = kernel(t);
    h.tables.zone.add({ id: "core", title: "Core", opened: 1 });
    let now = 10_000_000;
    h.now = () => now;

    const pub = await h.do("public.on", { args: { url: "tls://127.0.0.1:0", port: 0 } }, local);
    t.after(() => h.live.closePublic?.());
    const url = pub.at[0].url;
    const oldPin = pub.at[0].pin;

    const enrollDevice = async (person, devName) => {
      const { code } = await h.do("member.invite", { args: { name: person, zone: ["core"] } }, local);
      const { secret } = unpack(code);
      const key = identity();
      const sock = await secure(key, url, oldPin);
      const line = new Link(sock, { dial: true, hello: "node" });
      t.after(() => line.close());
      await line.ready;
      const joined = await line.request("join", { ...hello, name: devName, secret });
      assert.equal(joined.you, person + "." + devName);
      return { key, line };
    };

    const alice = await enrollDevice("alice", "online");
    const bob = await enrollDevice("bob", "lost");

    const staged = await h.do("server.key", { args: { next: true } }, local);
    const nextPin = staged.pins[1];
    await alice.line.request("hello", { ...hello, acceptedPin: nextPin });
    assert.deepEqual(getKeyRotationState(h).acknowledgedDevices, ["alice.online"]);
    assert.deepEqual(getKeyRotationState(h).unacknowledgedDevices, ["bob.lost"]);

    now += 31 * 86_400_000;
    const bobClosed = new Promise(resolve => bob.line.socket.once("close", resolve));
    const cut = await h.do("server.key", { args: { cutover: true, disconnect: true } }, local);
    assert.equal(cut.ok, true);
    assert.deepEqual(cut.disconnectedDevices, ["bob.lost"]);
    assert.deepEqual(cut.pins, [nextPin]);

    await bobClosed;
    assert.equal(bob.line.done, true);

    const newUrl = h.live.public.at[0].url;
    assert.equal(h.live.public.at.length, 1);
    assert.equal(h.live.public.at[0].pin, nextPin);

    const aliceSock2 = await secure(alice.key, newUrl, nextPin);
    const aliceLine2 = new Link(aliceSock2, { dial: true, hello: "node" });
    t.after(() => aliceLine2.close());
    await aliceLine2.ready;
    const aliceHello = await aliceLine2.request("hello", hello);
    assert.equal(aliceHello.state, "open");
    assert.equal(aliceHello.you, "alice.online");
    const roster = await aliceLine2.request("read", { read: "people" });
    assert.ok(roster.rows.some(r => r.id === "alice"));

    const bobSock2 = await secure(bob.key, newUrl, nextPin);
    const bobLine2 = new Link(bobSock2, { dial: true, hello: "node" });
    t.after(() => bobLine2.close());
    await bobLine2.ready;
    const bobHello = await bobLine2.request("hello", hello);
    assert.equal(bobHello.state, "cut");
    assert.equal(bobHello.device, "bob.lost");
    await assert.rejects(bobLine2.request("read", { read: "people" }), { status: 403 });
  });

  test("paired cluster (#37015): server.key --cutover --disconnect and --now rotate front.own & live TLS cert while replicating device cuts", { timeout: 25000 }, async t => {
    const { pair } = await import("./pair.mjs");
    const cluster = await pair(0, { demo: true });
    t.after(() => cluster.close());
    const { a, b, laptop } = cluster;

    const servedPin = urlStr => new Promise((resolve, reject) => {
      const u = new URL(urlStr);
      const clientCert = identity();
      const sock = tls.connect({
        host: u.hostname, port: Number(u.port),
        key: clientCert.key, cert: clientCert.cert,
        minVersion: "TLSv1.3", maxVersion: "TLSv1.3", ecdhCurve: "X25519MLKEM768",
        ALPNProtocols: ["h2"], rejectUnauthorized: false
      }, () => {
        const pin = fingerprint(sock.getPeerCertificate());
        sock.destroy();
        resolve(pin);
      });
      sock.setTimeout(5000, () => { sock.destroy(); reject(new Error("TLS probe timeout")); });
      sock.once("error", reject);
    });

    const pubBefore = await a.client.read("public");
    const url = pubBefore.at[0].url;
    const initialPin = pubBefore.at[0].pin;
    assert.equal(await servedPin(url), initialPin);

    // Enroll a second member device (bob.offline) and close its line before --next so it stays unacknowledged.
    const { code } = await a.client.do("member.invite", { name: "bob", zone: ["core"] });
    const { secret } = unpack(code);
    const bobKey = identity();
    const bobSock = await secure(bobKey, url, initialPin);
    const bobLine = new Link(bobSock, { dial: true, hello: "node" });
    await bobLine.ready;
    const bobJoined = await bobLine.request("join", { ...hello, name: "offline", secret });
    assert.equal(bobJoined.you, "bob.offline");
    bobLine.close();

    // 1. Stage --next: connected laptop acks, offline bob.offline does not.
    const staged = await a.client.do("server.key", { next: true });
    assert.equal(staged.pins.length, 2);
    const nextPin = staged.pins[1];
    await Promise.all([a.client.do("demo.clock", { by: "+31d" }), b.client.do("demo.clock", { by: "+31d" })]);

    // --cutover without --disconnect must refuse and list bob.offline.
    await assert.rejects(a.client.do("server.key", { cutover: true }), /bob\.offline/);

    // --cutover --disconnect must cut bob.offline across cluster AND rotate live TLS cert to nextPin!
    const cut = await a.client.do("server.key", { cutover: true, disconnect: true });
    assert.equal(cut.ok, true);
    assert.equal(cut.action, "cutover");
    assert.equal(cut.fingerprint, nextPin);
    assert.deepEqual(cut.disconnectedDevices, ["bob.offline"]);
    const pubAfterCut = await a.client.read("public");
    assert.equal(pubAfterCut.at[0].pin, nextPin, "public.at[0].pin must update after --cutover --disconnect on paired cluster");
    assert.equal(await servedPin(pubAfterCut.at[0].url), nextPin, "live TLS server must actually serve nextPin after --cutover --disconnect");

    // bob.offline cut replicated to peer b as well.
    const bobOnB = await waitUntil(async () => {
      const p = await b.client.read("person", { id: "bob" });
      return p.devices?.find(d => d.id === "bob.offline")?.state === "cut" ? p : null;
    }, 5000);
    assert.ok(bobOnB, "bob.offline cut must replicate to peer b");

    // Acknowledged laptop reconnects seamlessly without re-invite.
    const laptopBack = await waitUntil(async () => {
      try {
        const s = await laptop.client.read("state");
        return s.zones?.some(z => z.id === "core") ? s : null;
      } catch { return null; }
    }, 6000, 150);
    assert.ok(laptopBack, "acknowledged laptop must reconnect after paired --cutover --disconnect");

    // 2. Emergency --now on paired cluster: must cut all devices across cluster AND rotate live TLS cert!
    const emerg = await a.client.do("server.key", { now: true });
    assert.equal(emerg.ok, true);
    assert.equal(emerg.action, "now");
    assert.equal(emerg.reinviteRequired, true);
    assert.notEqual(emerg.fingerprint, nextPin);
    const pubAfterNow = await a.client.read("public");
    assert.equal(pubAfterNow.at[0].pin, emerg.fingerprint, "public.at[0].pin must update after --now on paired cluster");
    assert.equal(await servedPin(pubAfterNow.at[0].url), emerg.fingerprint, "live TLS server must actually serve emerg.fingerprint after --now (never old/stolen key)");

    const laptopCutOnB = await waitUntil(async () => {
      const p = await b.client.read("person", { id: "reader" });
      return p.devices?.length && p.devices.every(d => d.state === "cut") ? p : null;
    }, 5000);
    assert.ok(laptopCutOnB, "emergency --now device cuts must replicate to peer b");
  });
});
