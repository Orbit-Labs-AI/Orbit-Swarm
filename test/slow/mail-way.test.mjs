import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { kernel, root, stop } from "../kernel.mjs";
import { backup } from "../../core/backup.mjs";
import { Hub } from "../../core/hub.mjs";
import { MODULES } from "../../core/modules.mjs";
import { CODE } from "../../core/paths.mjs";
import { restoreBackup } from "../../core/restore.mjs";
import { local } from "../../core/rights.mjs";
import { Store } from "../../core/store.mjs";
import { playground } from "../../surface/harbour.mjs";
import { trackBoard } from "../cleanup.mjs";
import { paired } from "../paired.mjs";

const run = promisify(execFile);

function httpReq(urlStr, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const h = { ...headers };
    if (payload !== undefined) {
      h["Content-Type"] = "application/json";
      h["Content-Length"] = Buffer.byteLength(payload);
    }
    const r = http.request(u, { method, headers: h }, res => {
      const chunks = [];
      res.on("data", d => chunks.push(d));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, ok: res.statusCode < 300, headers: res.headers, text, json });
      });
    });
    r.on("error", reject);
    if (payload !== undefined) r.write(payload);
    r.end();
  });
}

async function loginPage(origin, enterUrl) {
  const r = await httpReq(origin + "/enter", {
    method: "POST",
    headers: { Origin: origin },
    body: { code: enterUrl.split("#")[1] }
  });
  assert.equal(r.ok, true, "POST /enter failed: " + r.text);
  const sc = [r.headers["set-cookie"]].flat().filter(Boolean);
  const cookie = sc.map(c => c.split(";")[0]).join("; ");
  const boot = await httpReq(origin + "/api/boot", { headers: { Cookie: cookie } });
  assert.equal(boot.ok, true, "GET /api/boot failed: " + boot.text);
  return { cookie, token: boot.json.answerToken };
}

function doPost(origin, sess, verb, args, key = "k-" + Math.random().toString(36).slice(2)) {
  return httpReq(origin + "/do/" + verb, {
    method: "POST",
    headers: { Cookie: sess.cookie, "X-Swarm-Token": sess.token, Origin: origin },
    body: { key, args }
  });
}

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 60));
  }
  assert.fail("timed out waiting for condition");
}

let world, releaseWorld, swarm;
const as = (name, ...args) => run(process.execPath, [join(CODE, "bin/swarm"), ...args], {
  cwd: world.dir,
  env: { ...world.env, SWARM_DOOR: join(world.agents, name, ".door/socket") },
  timeout: 9000
}).then(r => r.stdout.trim());

async function story(name, steps) {
  const dir = join(world.agents, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "story.json"), JSON.stringify(steps));
}

before(async () => {
  world = await playground();
  releaseWorld = trackBoard(world);
  swarm = world.swarm;
  await swarm("set", "restFor", "1440");
  await swarm("set", "zoneRest", "1440");
  await swarm("set", "startGap", "0");
  await swarm("zone", "open", "core", "Core");
  await swarm("zone", "open", "docs", "Docs");
  await swarm("zone", "open", "secret", "Secret", "--isolated");
});

after(async () => {
  releaseWorld?.();
  await world?.stop();
});

test("A1 B5.1 B6.2 M2.1: browser ends, SSE order, member say without --zone, unauthorized POST /do/send, and short near-names", { timeout: 25000 }, async () => {
  await story("v1", [{ say: "v1 ready" }]);
  await story("d1", [{ say: "d1 ready" }]);
  await swarm("agent", "start", "Core worker", "--role", "build", "--zone", "core", "--harness", "play", "--name", "v1");
  await swarm("agent", "start", "Docs worker", "--role", "build", "--zone", "docs", "--harness", "play", "--name", "d1");
  await waitFor(async () => {
    const a = JSON.parse(await swarm("agent", "show", "v1", "--json"));
    const b = JSON.parse(await swarm("agent", "show", "d1", "--json"));
    return a.state === "idle" && b.state === "idle";
  });

  // B5.1 + A1: two distinct browser ends + SSE stream order + idempotent key replay
  const open1 = JSON.parse(await swarm("open", "--no-browser", "--json"));
  const open2 = JSON.parse(await swarm("open", "--no-browser", "--json"));
  const origin = new URL(open1.url).origin;
  const end1 = await loginPage(origin, open1.url);
  const end2 = await loginPage(origin, open2.url);

  const frames = [];
  const sseReq = http.request(origin + "/api/stream", {
    headers: { Cookie: end1.cookie, Accept: "text/event-stream" }
  }, res => {
    let buf = "";
    res.setEncoding("utf8");
    res.on("data", chunk => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const dataLine = block.split("\n").find(l => l.startsWith("data:"));
        if (dataLine) try { frames.push(JSON.parse(dataLine.slice(5).trim())); } catch {}
      }
    });
  });
  sseReq.on("error", () => {});
  sseReq.end();
  await waitFor(() => frames.length >= 1, 3000);

  const vote1 = await doPost(origin, end1, "send", { type: "vote", text: "@v1 @d1 Pick?", set: ["options=small,fast"], due: "30m" }, "a1-vote-key");
  assert.equal(vote1.status, 200);
  const voteRetry = await doPost(origin, end1, "send", { type: "vote", text: "@v1 @d1 Pick?", set: ["options=small,fast"], due: "30m" }, "a1-vote-key");
  assert.equal(voteRetry.status, 200);
  assert.equal(voteRetry.json.id, vote1.json.id);

  // Ask @user from v1 and record seen + answer on distinct browser ends
  const qUser = JSON.parse(await as("v1", "ask", "@user Choose device test?", "--propose", "ok", "--json"));
  await doPost(origin, end2, "seen", { ids: [qUser.id], handed: true });
  await doPost(origin, end2, "seen", { ids: [qUser.id] });
  await doPost(origin, end1, "seen", { ids: [qUser.id] });
  const ans = await doPost(origin, end2, "answer", { n: String(qUser.id), text: "from end2" });
  assert.equal(ans.status, 200);
  await waitFor(() => frames.some(f => f.events?.some(e => e.kind === "message.sent" && e.ref === "message/" + vote1.json.id)), 3000);
  sseReq.destroy();

  const shownOwner = JSON.parse(await swarm("message", "show", String(qUser.id), "--json"));
  const userWho = shownOwner.who.find(w => w.reader === "user");
  assert.equal(userWho.ends.length, 2, "two distinct browser ends should be tracked");
  assert.equal(userWho.ends.filter(e => e.answered != null).length, 1, "only answering end records answered");
  const shownAgent = JSON.parse(await as("v1", "message", "show", String(qUser.id), "--json"));
  assert.equal(shownAgent.who.find(w => w.reader === "user").ends, undefined, "agent cannot see user devices");

  // B6.2: short mistyped name @v5 suggests visible @v1 and never isolated secret
  await assert.rejects(
    as("v1", "say", "@v5 hello"),
    e => /@v1/.test(e.stderr + e.stdout) && !/secret/.test(e.stderr + e.stdout)
  );

  // A1 + M2.1: real joined members over HTTP /do/send and CLI say without --zone
  await swarm("public", "on", "tls://127.0.0.1:0", "--port", "0");
  const invAlice = JSON.parse(await swarm("member", "invite", "alice", "--zone", "core", "--right", "work", "--json"));
  const invViewer = JSON.parse(await swarm("member", "invite", "viewer", "--zone", "core", "--right", "see", "--json"));

  const mDir = await mkdtemp(join(world.dir, "members-"));
  const freePort = () => new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(err => err ? reject(err) : resolve(port));
    });
  });
  const startMember = async (name, code) => {
    const dir = join(mDir, name);
    await mkdir(join(dir, "home"), { recursive: true });
    await mkdir(join(dir, "root"), { recursive: true });
    const port = await freePort();
    const env = { ...world.env, HOME: join(dir, "home"), SWARM_HOME: join(dir, "home"), SWARM_ROOT: join(dir, "root"), SWARM_PORT: String(port) };
    const mcli = (...args) => run(process.execPath, [join(CODE, "bin/swarm"), ...args], { cwd: dir, env, timeout: 10000 }).then(r => r.stdout.trim());
    await mcli("join", code, "--store", "file", "--json");
    await mcli("up");
    await waitFor(async () => { try { await mcli("message", "list", "--json"); return true; } catch { return false; } }, 8000);
    return { env, mcli, stop: () => mcli("down", "--agents").catch(() => {}) };
  };

  const alice = await startMember("alice", invAlice.code);
  await swarm("member", "grant", "alice", "see", "--zone", "docs");
  const viewer = await startMember("viewer", invViewer.code);
  try {
    // M2.1: member say @core without --zone succeeds!
    const okSay = JSON.parse(await alice.mcli("say", "@core", "from member without --zone", "--json"));
    assert.ok(okSay.id > 0);

    // A1: member with work on core and see on docs posting POST /do/send to @d1 (in docs) -> 403 permission words, 0 receipts
    const aOpen = JSON.parse(await alice.mcli("open", "--no-browser", "--json"));
    const aOrigin = new URL(aOpen.url).origin;
    const aSess = await loginPage(aOrigin, aOpen.url);
    const beforeCount = JSON.parse(await swarm("message", "list", "--json")).length;
    const denied403 = await doPost(aOrigin, aSess, "send", { type: "vote", text: "@d1 Unauthorized?", set: ["options=a,b"], due: "30m" });
    assert.equal(denied403.status, 403);
    assert.match(denied403.text, /you may see docs but not say in it/i);

    // A1 / Ch 17 M1.1: see-everywhere viewer posting POST /do/send -> 404 (not offered in any zone), 0 receipts
    const vOpen = JSON.parse(await viewer.mcli("open", "--no-browser", "--json"));
    const vOrigin = new URL(vOpen.url).origin;
    const vSess = await loginPage(vOrigin, vOpen.url);
    const denied404 = await doPost(vOrigin, vSess, "send", { type: "vote", text: "@v1 Unauthorized?", set: ["options=a,b"], due: "30m" });
    assert.equal(denied404.status, 404);
    assert.equal(JSON.parse(await swarm("message", "list", "--json")).length, beforeCount);
  } finally {
    await alice.stop();
    await viewer.stop();
  }
});

test("B5.2 S4: successor marks inherited mail read and colon decide reaches fresh agent brief", { timeout: 20000 }, async () => {
  await story("w1", [{ wait: true }]);
  await story("w1-2", [{ say: "inherited handled" }]);
  await story("fresh", [{ say: "fresh ready" }]);
  await swarm("agent", "start", "Blocked worker", "--role", "build", "--zone", "core", "--harness", "play", "--name", "w1");
  await waitFor(async () => JSON.parse(await swarm("agent", "show", "w1", "--json")).state === "working");

  const q1 = JSON.parse(await swarm("ask", "@w1 Inherited Q1?", "--zone", "core", "--json"));
  const q2 = JSON.parse(await swarm("ask", "@w1 Inherited Q2?", "--zone", "core", "--json"));
  await swarm("agent", "start", "Successor", "--role", "build", "--zone", "core", "--harness", "play", "--name", "w1-2", "--after", "w1");
  await waitFor(async () => {
    const m1 = JSON.parse(await swarm("message", "show", String(q1.id), "--json"));
    const m2 = JSON.parse(await swarm("message", "show", String(q2.id), "--json"));
    return m1.read >= 1 && m2.read >= 1;
  }, 8000);
  const { rows: byHeir } = JSON.parse(await swarm("message", "list", "--reader", "w1-2", "--json"));
  assert.ok(byHeir.some(m => m.id === q1.id) && byHeir.some(m => m.id === q2.id));

  // S4: colon in decide text works and new agent receives active decisions in its first prompt (excluding replaced ones)
  const dec = JSON.parse(await swarm("decide", "Decision-Alpha: use WAL mode", "--zone", "core", "--json"));
  assert.ok(dec.id > 0);
  const decOld = JSON.parse(await swarm("decide", "Decision-Beta old", "--zone", "core", "--json"));
  const decOldFile = JSON.parse(await swarm("message", "show", String(decOld.id), "--json")).files[0].split("@")[0];
  await swarm("decide", "Decision-Beta: new", "--zone", "core", "--replaces", decOldFile, "--json");
  await swarm("agent", "start", "Fresh worker", "--role", "build", "--zone", "core", "--harness", "play", "--name", "fresh");
  await waitFor(async () => JSON.parse(await swarm("agent", "show", "fresh", "--json")).state === "idle");
  const playLog = (await readFile(join(world.agents, "fresh", "play.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  const firstPrompt = playLog.find(r => r.who === "person")?.text ?? "";
  assert.match(firstPrompt, /Decision-Alpha: use WAL mode/);
  assert.match(firstPrompt, /Decision-Beta: new/);
  assert.doesNotMatch(firstPrompt, /Decision-Beta old/);
});

test("S43: backup restore with erasure journal scrubs secrets while keeping message tombstone readable", { timeout: 10000 }, async t => {
  const dir = await mkdtemp(join(root, "s43-"));
  const stateDir = join(dir, "state"), dbFile = join(stateDir, "board.db");
  await mkdir(stateDir, { recursive: true });
  const secret = "SECRET_MAIL_WAY_998877";
  const hub = kernel(t, dbFile);
  await hub.do("zone.open", { words: ["core", "Core"] }, local);
  const sent = await hub.do("say", { words: ["@core", secret], options: { zone: "core" } }, { ...local, json: true });
  const snap = await backup({ stateDir, hub, skipBoot: true });
  const args = { what: "M" + sent.id, why: "secret" };
  await hub.do("erase", { args: { ...args, yes: false } }, local);
  const receipt = await hub.do("erase", { args: { ...args, yes: true } }, local);
  assert.deepEqual(receipt.pending, []);
  await stop(hub);

  const restored = await restoreBackup(snap.dir, { targetRoot: join(dir, "restored"), skipBoot: true });
  assert.equal((await readFile(restored.db)).includes(secret), false, "secret bytes must be scrubbed");
  const restoredHub = kernel(t, restored.db);
  const shown = restoredHub.read("message", { n: String(sent.id) }, local);
  assert.equal(shown.id, sent.id);
  assert.equal(shown.state, "dropped");
  assert.equal(shown.text, undefined);
  assert.equal(shown.plan?.why, "erased");
});

test("P10: restricted member filters remote peer messages via --machine while hidden isolated peers stay 404", async t => {
  const { a, b, sync } = await paired(t);
  await a.do("zone.open", { words: ["secret", "Secret"], options: { home: "b", isolated: true } }, local);
  await a.live.helm.propose(() => a.tx(() => {
    a.tables.person.add({ id: "alice", title: "Alice", salt: "s", at: a.now() });
    a.tables.granted.add({ person: "alice", zone: "core", level: 3, by: "user", at: a.now() });
  }));
  await sync(a, b);
  await sync(b, a);
  const fromB = await b.do("say", { words: ["@core", "Hello from peer b"], options: { zone: "core" } }, { ...local, json: true });
  await sync(b, a);

  const alice = { name: "alice", person: "alice", trust: "member" };
  const { rows: all } = a.read("messages", {}, alice);
  assert.ok(all.some(m => m.id === fromB.id && m.machine === "b"));
  const { rows: onlyB } = a.read("messages", { machine: "b" }, alice);
  assert.deepEqual(onlyB.map(m => m.id), [fromB.id]);
  a.tx(() => a.tables.message.add({ at: a.now(), sender: "user", to: ["@secret"], zone: "secret", kind: "note", text: "hidden", state: "done", machine: "hidden-peer", hub: "a" }));
  assert.throws(() => a.read("messages", { machine: "hidden-peer" }, alice), { status: 404 });
  assert.throws(() => a.read("messages", { machine: "ghost" }, alice), { status: 404 });
});

test("P1.1: idle hub executes zero SQL on steady clock pulses with 100 waiting messages", async t => {
  const dir = await mkdtemp(join(world.dir, "p1-"));
  const dbFile = join(dir, "board.db");
  const store = new Store(dbFile);
  const hub = new Hub(store).use(...MODULES);
  try {
    await hub.start();
    await hub.do("zone.open", { words: ["core", "Core"] }, local);
    await hub.do("set", { words: ["mailRate", "500"] }, local);
    hub.tx(() => {
      hub.tables.session.add({ name: "waiter", role: "build", zone: "core", state: "blocked", harness: "play", machine: "here", since: hub.now(), moved: hub.now() });
      hub.tables.post.add({ session: "waiter", zone: "core", role: "build", state: "held", since: hub.now(), main: 1 });
    });
    for (let i = 0; i < 100; i++) {
      await hub.do("ask", { words: ["@waiter", "idle-" + i], options: { due: "12h" } }, local);
    }
    assert.ok(hub.tables.housekeeping.get("memory").every_ms >= 60000);
    const queries = [];
    const saved = [];
    for (const k of ["run", "get", "all", "value", "exec", "tx"]) {
      const orig = hub.store[k].bind(hub.store);
      saved.push([k, hub.store[k]]);
      hub.store[k] = (...args) => { queries.push(String(args[0] ?? "")); return orig(...args); };
    }
    for (let i = 0; i < 3; i++) hub.clock.pulse();
    for (const [k, orig] of saved) hub.store[k] = orig;
    assert.deepEqual(queries, []);
  } finally {
    await stop(hub);
    await rm(dir, { recursive: true, force: true });
  }
});
