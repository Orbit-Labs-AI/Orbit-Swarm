import "./home.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { connect } from "orbit-swarm/client";
import { backup } from "../core/backup.mjs";
import { login, webDoor } from "../core/door.mjs";
import { commandServer, handler } from "../core/http.mjs";
import { identity, Link, listener, secure } from "../core/link.mjs";
import { restoreBackup } from "../core/restore.mjs";
import { local } from "../core/rights.mjs";
import { table } from "../core/table.mjs";
import { parse } from "../surface/line.mjs";
import { dispatchProgram } from "../surface/program.mjs";
import { kernel, root, stop } from "./kernel.mjs";

const httpReq = (url, { method = "GET", headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const req = http.request(url, {
    method,
    headers: { ...(payload !== undefined && { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }), ...headers }
  }, res => {
    let text = "";
    res.setEncoding("utf8");
    res.on("data", chunk => { text += chunk; });
    res.on("end", () => {
      let json = null;
      try { json = JSON.parse(text); } catch {}
      resolve({ status: res.statusCode, text, json, cookie: res.headers["set-cookie"]?.[0] });
    });
  });
  req.setTimeout(5000, () => req.destroy(Error("request timed out")));
  req.on("error", reject);
  if (payload !== undefined) req.end(payload);
  else req.end();
});

async function startWeb(t, hub, { external = false, host } = {}) {
  const route = handler(hub);
  const srv = http.createServer(webDoor(hub, (req, res, caller) => route(req, res, { ...caller, external }), { external, host, pages: true }));
  await once(srv.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise(resolve => { srv.closeAllConnections(); srv.close(() => resolve()); }));
  const url = "http://127.0.0.1:" + srv.address().port;
  const loginLocal = async (caller = local) => {
    const code = login(hub, caller, { external });
    const origin = external ? "https://" + host : url;
    const enter = await httpReq(url + "/enter", { method: "POST", headers: { ...(host && { host }), origin }, body: { code } });
    assert.equal(enter.status, 200);
    const cookie = enter.cookie.split(";")[0];
    const boot = await httpReq(url + "/api/boot", { headers: { ...(host && { host }), cookie } });
    return { cookie, token: boot.json?.answerToken, origin };
  };
  return { url, loginLocal };
}

async function startBoard(t, { file, zones = ["core", "docs"], port = 0 } = {}) {
  const hub = kernel(t, file);
  for (const id of zones) hub.tables.zone.add({ id, title: id, state: "open", opened: hub.now() });
  const pub = await hub.do("public.on", { args: { url: "tls://127.0.0.1:" + port, port } }, local);
  t.after(() => hub.live.closePublic?.());
  const door = join(mkdtempSync(join(root, "h-")), "h.s");
  const srv = commandServer(hub);
  await once(srv.listen(door), "listening");
  t.after(() => new Promise(resolve => { srv.closeAllConnections(); srv.close(() => resolve()); }));
  const client = await connect({ door });
  t.after(() => client.close());
  return { hub, door, client };
}

async function joinMember(t, server, name, inviteArgs, { device = "laptop", withWeb = false } = {}) {
  const { code } = await server.do("member.invite", { args: { name, confirm: false, ...inviteArgs } }, local);
  const folder = mkdtempSync(join(root, "m-"));
  await dispatchProgram(["join", code, "--name", device, "--store", "file"], { root: folder });
  const dbPath = join(folder, "state", "board.db");
  const member = kernel(t, dbPath);
  member.door = n => join(folder, n + ".s");
  await member.modules.node.start(member);
  t.after(() => member.modules.node.stop(member));
  const door = join(folder, "c.s");
  const srv = commandServer(member);
  await once(srv.listen(door), "listening");
  t.after(() => new Promise(resolve => { srv.closeAllConnections(); srv.close(() => resolve()); }));
  const client = await connect({ door });
  t.after(() => client.close());
  const web = withWeb ? await startWeb(t, member) : undefined;
  return { member, folder, dbPath, door, client, web };
}

function searchBytes(dir, needle) {
  const hits = [], buf = Buffer.from(needle);
  function walk(d) {
    if (!existsSync(d)) return;
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) { try { if (readFileSync(p).includes(buf)) hits.push(p); } catch {} }
    }
  }
  walk(dir);
  return hits;
}

test("M1.1 M1.3 M1.4 inherited CLI formatting, sync isolated refusal, and --as preview parity over HTTP and member line", async t => {
  const { hub, client } = await startBoard(t, { zones: ["core", "docs"] });
  hub.tables.zone.add({ id: "salaries", title: "Salaries", state: "open", isolated: 1, opened: hub.now() });
  await client.do("task.add", { title: "core task", zone: "core" });
  await client.do("task.add", { title: "cinnamon secret", zone: "salaries" });

  // M1.1: inherited grant/deny under * shows remaining inherited right in CLI words output
  const gadmin = await joinMember(t, hub, "gadmin", { all: true, right: "admin" }, { withWeb: true });
  await joinMember(t, hub, "bob", { zone: ["core"], right: "work" });
  await joinMember(t, hub, "secperson", { zone: ["salaries"], right: "work" });
  await client.do("member.grant", { person: "bob", right: "work", all: true });
  const english = { form: { as: "words", lang: "en" } };
  const lowered = await client.do("member.grant", { person: "bob", right: "see", zone: ["core"] }, english);
  const denied = await client.do("member.deny", { person: "bob", zone: ["core"] }, english);
  assert.match(lowered.text, /core.*see.*still work, inherited via \*/);
  assert.match(denied.text, /core.*none.*still work, inherited via \*/);

  // M1.3: starting play agent in isolated zone fails synchronously without opening session or hub.fault
  const prevDemo = process.env.SWARM_DEMO;
  process.env.SWARM_DEMO = "1";
  const faultsBefore = hub.events.count("kind='hub.fault'");
  try {
    await assert.rejects(client.do("agent.start", { zone: "salaries", harness: "play", role: "build", name: "iso1", text: "test isolation" }),
      e => e.status === 409 && /alone/.test(e.message));
  } finally {
    if (prevDemo === undefined) delete process.env.SWARM_DEMO;
    else process.env.SWARM_DEMO = prevDemo;
  }
  assert.equal(hub.tables.session.get("iso1"), undefined);
  assert.equal(hub.events.count("kind='hub.fault'"), faultsBefore);

  // M1.4: isolated-only member existence leak parity + HTTP ?as= / X-Swarm-As on both hub and member laptop
  const hubWeb = await startWeb(t, hub);
  const ownerSession = await hubWeb.loginLocal();
  const gSession = await gadmin.web.loginLocal();
  const gAsSec = await httpReq(gadmin.web.url + "/api/state?as=secperson", { headers: { cookie: gSession.cookie } });
  const gAsGhost = await httpReq(gadmin.web.url + "/api/state?as=nobody99", { headers: { cookie: gSession.cookie } });
  assert.equal(gAsSec.status, 404);
  assert.equal(gAsGhost.status, 404);
  assert.equal(gAsSec.text, gAsGhost.text);

  const gStateBob = await httpReq(gadmin.web.url + "/api/state?as=bob", { headers: { cookie: gSession.cookie } });
  const gZonesBob = await httpReq(gadmin.web.url + "/api/zones?as=bob", { headers: { cookie: gSession.cookie } });
  const gBootBob = await httpReq(gadmin.web.url + "/api/boot?as=bob", { headers: { cookie: gSession.cookie } });
  const hHeaderBob = await httpReq(hubWeb.url + "/api/zones", { headers: { cookie: ownerSession.cookie, "x-swarm-as": "bob" } });
  const hBootBob = await httpReq(hubWeb.url + "/api/boot?as=bob", { headers: { cookie: ownerSession.cookie } });
  const gWriteBob = await httpReq(gadmin.web.url + "/do/task.add?as=bob", {
    method: "POST",
    headers: { cookie: gSession.cookie, "x-swarm-token": gSession.token, origin: gSession.origin },
    body: { key: "k-prev-1", args: { title: "nope", zone: "core" } }
  });
  assert.equal(gStateBob.status, 200);
  assert.doesNotMatch(gStateBob.text, /salaries|cinnamon/);
  assert.equal(gZonesBob.status, 200);
  assert.ok(!gZonesBob.json.some(z => z.id === "salaries"));
  assert.equal(gBootBob.status, 200);
  assert.equal(gBootBob.json.who?.as, "bob");
  assert.equal(gBootBob.json.away, null);
  assert.equal(gBootBob.json.answerToken, undefined);
  assert.equal(hHeaderBob.status, 200);
  assert.ok(!hHeaderBob.json.some(z => z.id === "salaries"));
  assert.equal(hBootBob.status, 200);
  assert.equal(hBootBob.json.who?.as, "bob");
  assert.equal(hBootBob.json.answerToken, undefined);
  assert.equal(gWriteBob.status, 403);
});

test("M2.2 M2.3 M2.4 truncated HTTP/2 link returns clean 503 away, two-step key rotation preserves member access, and /enter buckets are isolated", async t => {
  // M2.2: truncated HTTP/2 response stream rejects with clean 503 away instead of raw JSON parse error
  const srvId = identity(), cliId = identity();
  const srv = listener(srvId, socket => {
    const link = new Link(socket, {
      hello: "member",
      handle(_kind, _body, _claimed, res) {
        res.respond({ ":status": 200 });
        res.write("{truncated");
        res.destroy();
      }
    });
    link.ready.catch(() => {});
  });
  await once(srv.listen(0, "127.0.0.1"), "listening");
  const sock = await secure(cliId, "tls://127.0.0.1:" + srv.address().port, srvId.pin);
  const cli = new Link(sock, { dial: true, hello: "node" });
  await cli.ready;
  await assert.rejects(cli.request("read", { read: "zones" }, 2000),
    e => e.status === 503 && e.code === "away" && /offline/i.test(e.message));
  cli.close();
  sock.destroy();
  await new Promise(r => srv.close(() => r()));

  // M2.3: planned two-step server key rotation advertises staged pin and lets member reconnect after cutover
  let clock = 1_750_000_000_000;
  const probe = http.createServer();
  await once(probe.listen(0, "127.0.0.1"), "listening");
  const fixedPort = probe.address().port;
  await new Promise(r => probe.close(() => r()));
  const { hub, client } = await startBoard(t, { zones: ["core"], port: fixedPort });
  hub.now = () => clock;
  const bob = await joinMember(t, hub, "bob", { zone: ["core"], right: "work" });
  await hub.modules.watch.rotateServerKey(hub, { next: true }, local);
  const shownNext = await client.do("public.show", {});
  assert.equal(shownNext.at.length, 2);
  // Bob reconnects during overlap and picks up staged pin
  await bob.member.modules.node.stop(bob.member);
  await bob.member.modules.node.start(bob.member);
  clock += 31 * 86_400_000;
  await hub.modules.watch.rotateServerKey(hub, { cutover: true }, local);
  const shownCut = await client.do("public.show", {});
  assert.equal(shownCut.at.length, 1);
  // Bob restarts against the cutover cert and executes a write
  await bob.member.modules.node.stop(bob.member);
  await bob.member.modules.node.start(bob.member);
  const afterCut = await bob.client.do("task.add", { title: "post-cutover task", zone: "core" });
  assert.ok(afterCut.id);

  // M2.4: 11 bad external /enter guesses throttle external door without locking out localhost /enter
  const home = await startWeb(t, hub, { external: false });
  const pub = await startWeb(t, hub, { external: true, host: "board.example" });
  for (let i = 0; i < 11; i++) {
    const r = await httpReq(pub.url + "/enter", {
      method: "POST",
      headers: { host: "board.example", origin: "https://board.example" },
      body: { code: "bad-" + i }
    });
    assert.equal(r.status, 404);
    if (i === 10) assert.equal(r.text, "nothing here");
  }
  const okLocal = await httpReq(home.url + "/enter", {
    method: "POST",
    headers: { origin: home.url },
    body: { code: login(hub, local) }
  });
  assert.equal(okLocal.status, 200);
});

test("M4.5 S43 offline outbox survives grant downgrade with refusal notice, and member laptop erase truncates WAL and restores with --erased", async t => {
  const hubDir = mkdtempSync(join(root, "hub43-"));
  const { hub, client } = await startBoard(t, { file: join(hubDir, "state", "board.db"), zones: ["core", "docs"] });
  const alice = await joinMember(t, hub, "alice", { zone: ["core", "docs"], right: "work" });

  // M4.5: disconnect alice, queue 3 say calls (core, docs, core), lower docs work->see, reconnect
  await alice.member.modules.node.stop(alice.member);
  await alice.client.refresh();
  const q1 = await alice.client.do("say", { text: "m45_core_1", to: ["@user"], zone: "core" }, { key: "m45-k1" });
  const q2 = await alice.client.do("say", { text: "m45_docs_2", to: ["@user"], zone: "docs" }, { key: "m45-k2" });
  const q3 = await alice.client.do("say", { text: "m45_core_3", to: ["@user"], zone: "core" }, { key: "m45-k3" });
  assert.ok(q1.queued && q2.queued && q3.queued);
  await client.do("member.grant", { person: "alice", right: "see", zone: ["docs"] });
  await alice.member.modules.node.start(alice.member);
  const coreMsgs = hub.tables.message.all("WHERE sender='alice' AND zone='core' ORDER BY id").map(m => m.text);
  assert.deepEqual(coreMsgs, ["m45_core_1", "m45_core_3"]);
  assert.equal(hub.tables.message.count("sender='alice' AND zone='docs'"), 0);
  assert.equal(alice.member.store.value("SELECT state FROM outbox WHERE key='m45-k2'"), "refused");
  const notices = hub.tables.notice.all("WHERE cause LIKE 'outbox:%'");
  assert.equal(notices.length, 1);
  assert.match(notices[0].title, /Queued offline say was refused|离线排队的 say 已被拒绝/);

  // S43: cache file on laptop shelf, take backup, erase on hub, verify WAL truncated and --erased restores without sidecar
  const canary = "ERASE_SAFFRON_WAL_994411";
  await client.do("write", { where: "core:/leak.md", text: "secret " + canary });
  const readRes = await alice.client.read("artifact", { what: ["core:/leak.md"] });
  assert.match(readRes.text, new RegExp(canary));
  const snap = await backup({ stateDir: join(hubDir, "state"), hub, skipBoot: true });
  await client.do("erase", { what: "core:/leak.md", why: "leaked" });
  await client.do("erase", { what: "core:/leak.md", why: "leaked", yes: true });
  // Wait briefly for the shelf SSE erase batch to arrive and scrub WAL on alice's laptop
  for (let i = 0; i < 40 && searchBytes(join(alice.folder, "state"), canary).length; i++)
    await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(searchBytes(join(alice.folder, "state"), canary), []);

  // Delete backup sidecar erased.ndjson -> restore without --erased fails 409 gap, WITH --erased succeeds cleanly
  const sidecar = join(snap.dir, "erased.ndjson");
  if (existsSync(sidecar)) unlinkSync(sidecar);
  await assert.rejects(restoreBackup(snap.dir, { targetRoot: join(root, "rst-gap"), skipBoot: true }), { status: 409, gap: true });
  const restored = await restoreBackup(snap.dir, { targetRoot: join(root, "rst-ok"), skipBoot: true, erasedFile: join(hubDir, "state", "erased.ndjson") });
  assert.equal(restored.ok, true);
  assert.equal(readFileSync(restored.db).includes(canary), false);
});

test("S41 S127 hub-relative --ends across clock shift and --once, plus member laptop program door and localhost bearer", async t => {
  let clock = 1_760_000_000_000;
  const { hub, client } = await startBoard(t, { zones: ["core", "docs"] });
  hub.now = () => clock;
  const alice = await joinMember(t, hub, "alice", { zone: ["core"], right: "work" }, { withWeb: true });
  const bob = await joinMember(t, hub, "bob", { zone: ["core"], right: "work" }, { withWeb: true });

  // S41: relative --ends 5m resolves against hub.now() even when hub clock is +6m ahead of client Date.now()
  clock = Date.now() + 6 * 60_000;
  const commands = table(hub, { visible: () => true });
  const parsedGrant = parse(commands, ["member", "grant", "bob", "see", "--zone", "docs", "--ends", "5m"]);
  assert.equal(parsedGrant.args.ends, "5m");
  const granted = await client.do("member.grant", parsedGrant.args);
  assert.equal(granted.rows[0].right, "see");

  // S127-3: relative --ends 10d with --once retries cleanly for both --token (409 already issued) and non-token (200 again)
  const parsedTok = parse(commands, ["program", "add", "prel", "--zone", "core", "--right", "work", "--ends", "10d", "--token", "--once", "k-tok"]);
  const p1 = await client.do("program.add", parsedTok.args, { key: "k-tok" });
  assert.ok(p1.token);
  clock += 500;
  await assert.rejects(client.do("program.add", parsedTok.args, { key: "k-tok" }), e => e.status === 409 && /already issued/.test(e.message));
  const parsedDoor = parse(commands, ["program", "add", "drel", "--zone", "core", "--right", "work", "--ends", "10d", "--once", "k-door"]);
  const d1 = await client.do("program.add", parsedDoor.args, { key: "k-door" });
  assert.ok(d1.door);
  clock += 500;
  const d2 = await client.do("program.add", parsedDoor.args, { key: "k-door" });
  assert.equal(d2.id, "drel");
  assert.equal(d2.again, true);

  // S127-1: member non-token program opens local door on member laptop (not hub) and works end-to-end
  const aDoor = await alice.client.do("program.add", { name: "ab", zone: ["core"], right: "work" });
  assert.ok(aDoor.door && aDoor.door.startsWith(alice.folder) && existsSync(aDoor.door));
  const botClient = await connect({ door: aDoor.door });
  t.after(() => botClient.close());
  assert.deepEqual((await botClient.read("zones")).map(z => z.id), ["core"]);
  const added = await botClient.do("task.add", { title: "door task", zone: "core" });
  assert.equal(hub.tables.task.get(added.id).by, "ab");
  await assert.rejects(botClient.do("task.add", { title: "denied", zone: "docs" }), { status: 404 });
  await alice.client.do("program.drop", { name: "ab" });

  // S127-2: member Bearer token works on member laptop localhost, rejects other member's token, rotates cleanly
  const aTok = await alice.client.do("program.add", { name: "at", zone: ["core"], right: "work", token: true });
  const bTok = await bob.client.do("program.add", { name: "bt", zone: ["core"], right: "work", token: true });
  const zRes = await httpReq(alice.web.url + "/api/zones", { headers: { authorization: "Bearer " + aTok.token } });
  assert.equal(zRes.status, 200);
  assert.deepEqual(zRes.json.map(z => z.id), ["core"]);
  const tRes = await httpReq(alice.web.url + "/do/task.add", {
    method: "POST",
    headers: { authorization: "Bearer " + aTok.token },
    body: { key: "at-k1", args: { title: "bearer task", zone: "core" } }
  });
  assert.equal(tRes.status, 200);
  assert.equal(hub.tables.task.get(tRes.json.id).by, "at");
  const cross = await httpReq(alice.web.url + "/api/zones", { headers: { authorization: "Bearer " + bTok.token } });
  assert.equal(cross.status, 401);
  const rotated = await alice.client.do("program.set", { name: "at", token: true });
  assert.equal((await httpReq(alice.web.url + "/api/zones", { headers: { authorization: "Bearer " + aTok.token } })).status, 401);
  assert.equal((await httpReq(alice.web.url + "/api/zones", { headers: { authorization: "Bearer " + rotated.token } })).status, 200);
});

test("#36861 member deny --all revokes named-zone grants over member line and preserves noBoardRights CLI error", async t => {
  const { command } = await import("../surface/command.mjs");
  const { hub, client } = await startBoard(t, { zones: ["core", "docs"] });
  const reader = await joinMember(t, hub, "reader", { zone: ["core"], right: "work" });

  // Reader can add a task in core initially
  const first = await reader.client.do("task.add", { title: "before deny all", zone: "core" });
  assert.ok(first.id);

  // Admin runs CLI: swarm member deny reader --all --json
  const out = JSON.parse(await command(client, ["member", "deny", "reader", "--all", "--json"]));
  assert.deepEqual(out.rows.map(r => ({ zone: r.zone, right: r.right })), [{ zone: "core", right: "none" }]);

  // member show reader has no grants left
  const shown = await client.read("person", { id: "reader" });
  assert.deepEqual(shown.grants, []);

  // Reader's direct write in core fails immediately
  await assert.rejects(
    reader.client.do("task.add", { title: "after deny all", zone: "core" }),
    err => err.status === 403 || err.status === 404
  );

  // After refreshing local table, member CLI reports noBoardRights (0d2a7beb intact, exit 4 / 403)
  await reader.client.refresh();
  for (const argv of [["task", "add", "blocked", "--zone", "core"], ["zone", "list"]]) {
    await assert.rejects(
      command(reader.client, argv),
      err => err.error === "right" && err.status === 403 && /You have no right on this board any more/.test(err.say)
    );
  }
});
