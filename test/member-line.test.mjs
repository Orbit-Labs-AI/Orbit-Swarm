import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { kernel, root } from "./kernel.mjs";
import path from "node:path";
import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { STATE } from "../core/paths.mjs";
import { entrance } from "../core/entrance.mjs";
import { identity, Link, records, secure } from "../core/link.mjs";
import { acceptMember, unpack } from "../modules/member/line.mjs";
import { local } from "../core/rights.mjs";

const host = "127.0.0.1", hello = { protocol: [1, 1], version: "1.0" };
async function setup(t) {
  const h = kernel(t), own = identity();
  h.tables.zone.add({ id: "docs", title: "Documents", opened: 1 });
  h.tables.zone.add({ id: "lab", title: "Other", isolated: 1, opened: 1 });
  const details = { pin: own.pin, board: "board", incarnation: "a", life: 1, server: "studio" };
  const server = entrance(own, acceptMember(h, details));
  server.listen(0, host);
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const url = "tls://" + host + ":" + server.address().port;
  details.at = [{ url, pin: own.pin }];
  h.live.public = { at: details.at };
  const dial = async (device = identity()) => {
    const socket = await secure(device, url, own.pin);
    const line = new Link(socket, { dial: true, hello: "node" });
    t.after(() => line.close());
    await line.ready;
    return line;
  };
  const invite = async (name, confirm = false) => {
    const { code } = await h.do("member.invite", { args: { name, zone: ["docs"], confirm } }, local);
    assert.equal(code.startsWith("swarm1-"), true);
    const { pin, url: address, secret } = unpack(code);
    assert.equal(pin, own.pin);
    assert.equal(address, url);
    return { ...hello, name: "desk", secret, system: "synthetic" };
  };
  return { h, dial, invite };
}

test("M2 a fresh certificate can only join; the bound device recovers over hello and cannot speak the peer protocol", { timeout: 5000 }, async t => {
  const { h, dial, invite } = await setup(t);
  const device = identity(), args = await invite("ana");
  const unknown = await dial();
  await assert.rejects(unknown.request("read", { read: "people" }), { status: 403 });
  const line = await dial(device);
  const joined = await line.request("join", { ...args, pin: "not-the-pin", person: "user" });
  assert.equal(joined.you, "ana.desk");
  assert.equal(joined.person, "ana");
  assert.equal(typeof joined.seq, "string");
  assert.equal(h.tables.device.get(joined.you).pin, device.pin);
  assert.equal(h.tables.device.get(joined.you).system, "synthetic");
  assert.equal(joined.salt, h.tables.person.get("ana").salt);
  await assert.rejects(line.request("ledger", {}), { status: 404 });
  await assert.rejects(line.request("do", { verb: "enter", key: "remote-enter", args: {} }), { status: 404 });
  await assert.rejects(line.request("read", { read: "people", name: "user" }), { status: 403 });
  const roster = await line.request("read", { read: "people" });
  assert.deepEqual(roster.rows.map(r => r.id), ["user", "ana"]);
  const request = { verb: "member.invite", args: { name: "ana" }, key: "more" };
  const issued = await line.request("do", request);
  assert.equal(issued.kept, true);
  assert.equal(typeof issued.after, "string");
  assert.ok(issued.data.code);
  await assert.rejects(line.request("do", request), { status: 409 });
  await assert.rejects(line.request("read", { read: "people", extra: "a".repeat(2 * 1024 * 1024) }), { status: 413 });
  const replay = await dial();
  await assert.rejects(replay.request("join", args), { status: 403 });
  line.close();
  const back = await dial(device);
  assert.equal((await back.request("hello", hello)).you, joined.you);
  const closed = new Promise(resolve => back.socket.once("close", resolve));
  await h.do("member.cut", { args: { who: joined.you } }, local);
  await closed;
  assert.equal(back.done, true);
});

test("S47 a returning member gets only a pinned direction from a demoted server", { timeout: 4000 }, async t => {
  const { h, dial, invite } = await setup(t), own = identity(), line = await dial(own);
  const admission = await line.request("join", await invite("cal"));
  line.close();
  const next = { url: "tls://127.0.0.1:6400", pin: identity().pin };
  h.live.forward = next;
  const back = await dial(own);
  assert.deepEqual(await back.request("hello", hello), { ...next, device: admission.device, board: admission.board, state: "moved" });
  await assert.rejects(back.request("read", { read: "people" }), { status: 421 });
  const visitor = await dial();
  await assert.rejects(visitor.request("hello", hello), { status: 421 });
});

test("M2 a waiting device sees no board data, and an unsupported protocol consumes no invitation", { timeout: 5000 }, async t => {
  const { h, dial, invite } = await setup(t);
  const args = await invite("bea", true), wrong = await dial();
  await assert.rejects(wrong.request("join", { ...args, protocol: [2, 3] }), { status: 426 });
  const line = await dial();
  const pending = await line.request("join", args);
  assert.deepEqual(Object.keys(pending), ["waits"]);
  assert.match(pending.waits, /^\d{3} \d{3}$/);
  await assert.rejects(line.request("read", { read: "people" }), { status: 403 });
  await h.do("member.allow", { args: { who: "bea", code: pending.waits.replace(" ", "") } }, local);
  assert.equal((await line.request("hello", hello)).you, "bea.desk");
});

test("S89 a resumed shelf evicts inaccessible copies and remembers online reads without exposing private changes", { timeout: 5000 }, async t => {
  const { h, dial, invite } = await setup(t), line = await dial();
  const { seq } = await line.request("join", await invite("cal"));
  for (const [id, number, zone] of [["old", 1, "lab"], ["new", 2, "docs"], ["private", 3, "lab"]])
    h.tables.task.add({ id, number, zone, title: id, kind: "task", state: "ready", created: 1, changed: 1 });
  const events = records(await line.stream("stream", { since: seq, shelf: true, cached: ["task/old"] }, AbortSignal.timeout(3000)));
  const next = async () => (await events.next()).value.entry;
  assert.equal((await next()).seq, seq);
  const shown = await line.request("read", { command: true, shelf: true, read: "task", args: { id: "new" } });
  assert.equal(shown.record.row.title, "new");
  h.tx(() => {
    h.tables.task.set("new", { zone: "lab" });
    h.touch("task/new");
    h.touch("task/private");
  });
  for (const ref of ["task/old", "task/new"])
    assert.deepEqual((await next()).rows, [{ ref, row: null, isolated: true }]);
  await events.return();
});

test("M2 live lines use opaque positions and recheck a fresh majority before delivery", { timeout: 5000 }, async t => {
  const { h, dial, invite } = await setup(t), line = await dial();
  await line.request("join", await invite("cal"));
  const signal = AbortSignal.timeout(3000);
  const events = records(await line.stream("stream", {}, signal));
  const first = (await events.next()).value.entry;
  assert.equal(typeof first.seq, "string");
  h.tx(() => h.emit("task.doing", { zone: "docs", by: "user", ref: "task/one" }));
  const update = (await events.next()).value.entry;
  assert.equal(update.events[0].kind, "task.doing");
  assert.equal(typeof update.seq, "string");
  await events.return();
  h.live.helm = { barrier: () => { throw Error("no majority"); } };
  await assert.rejects(line.request("read", { read: "people" }), { status: 503 });
});

test("M2 public controls bind a portable invite to this installation and close all lines on expiry", { timeout: 5000 }, async t => {
  const h = kernel(t);
  h.tables.zone.add({ id: "docs", title: "Documents", opened: 1 });
  let now = 1000, close;
  const at = h.at.bind(h);
  h.now = () => now;
  h.at = (name, deadline, run) => {
    if (name !== "public entrance") return at(name, deadline, run);
    if (run) assert.equal(deadline, 11000);
    close = run;
  };
  const args = { url: "tls://127.0.0.1:0", port: 0, ends: now + 10000 };
  const open = await h.do("public.on", { args }, local);
  const current = h.read("public", {}, local);
  assert.equal(current.port, open.port);
  assert.match(h.read("health").public.at, /^tls:\/\/127\.0\.0\.1/, "the page knows of it before the first look from outside");
  assert.equal(current.url, undefined);
  assert.equal(JSON.stringify(current).includes("PRIVATE KEY"), false);
  const { code } = await h.do("member.invite", { args: { name: "ana", zone: ["docs"] } }, local);
  const { pin, secret, url } = unpack(code);
  assert.equal(url, "tls://127.0.0.1:" + open.port);
  const socket = await secure(identity(), url, pin);
  const line = new Link(socket, { dial: true, hello: "node" });
  t.after(() => line.close());
  const joined = await line.request("join", { ...hello, name: "desk", secret });
  assert.equal(joined.person, "ana");
  const ended = new Promise(resolve => socket.once("close", resolve));
  now = args.ends;
  await close();
  await ended;
  assert.equal(line.done, true);
  assert.equal(h.read("public", {}, local).open, false);
  assert.equal(h.read("health").public.at, null);
  const again = await h.do("public.on", { args: { url: "wss://front.example.test/line", port: 0, pages: true } }, local);
  assert.equal(again.at[0].pin, pin);
  assert.equal(again.url, "https://front.example.test");
  let votes = 0;
  h.live.helm = { barrier() { votes++; } };
  const denied = await fetch("http://127.0.0.1:" + again.port + "/api/boot", { signal: AbortSignal.timeout(1000) });
  assert.equal(denied.status, 404);
  const health = await fetch("http://127.0.0.1:" + again.port + "/healthz", { signal: AbortSignal.timeout(1000) });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  assert.equal(votes, 0);
  delete h.live.helm;
  await h.do("public.off", {}, local);
  assert.equal(h.live.public, undefined);
});

test("M2 public on uses the tls URL port when --port is omitted", async t => {
  const { createServer } = await import("node:net");
  const probe = createServer();
  await new Promise(r => probe.listen(0, "127.0.0.1", r));
  const freePort = probe.address().port;
  await new Promise(r => probe.close(r));
  const h = kernel(t);
  const open = await h.do("public.on", { args: { url: "tls://127.0.0.1:" + freePort, bind: "127.0.0.1" } }, local);
  t.after(() => h.do("public.off", {}, local).catch(() => {}));
  assert.equal(open.port, freePort);
  assert.equal(open.at[0].url, "tls://127.0.0.1:" + freePort);
});

test("M2 browser and visitor-header settings require a restricted front; pending restore review keeps the port closed", async t => {
  const h = kernel(t), on = args => h.do("public.on", { args }, local);
  await assert.rejects(on({ url: "tls://127.0.0.1:0", port: 0, pages: true }), { status: 400 });
  await assert.rejects(on({ url: "wss://front.example.test/line", port: 0, bind: "0.0.0.0", "from-header": "x-real-ip" }), { status: 400 });
  assert.equal(STATE, path.join(root, "state"));
  const file = path.join(STATE, "access-review.json");
  mkdirSync(STATE, { recursive: true });
  writeFileSync(file, '{"required":true}', { flag: "wx" });
  try { await assert.rejects(on({ url: "tls://127.0.0.1:0", port: 0 }), { status: 403 }); }
  finally { unlinkSync(file); }
  assert.equal(h.live.public, undefined);
});

test("S148 a verified node acknowledges only the staged pin on its own registration", { timeout: 4000 }, async t => {
  const { h, dial, invite } = await setup(t);
  const line = await dial();
  await line.request("join", await invite("ana"));
  await h.modules.watch.rotateServerKey(h, { next: true }, local);
  const keys = h.modules.watch.getKeyRotationState(h);
  const reply = await line.request("hello", hello);
  assert.equal(reply.at.at(-1).pin, keys.next.fingerprint);
  assert.deepEqual(h.modules.watch.getKeyRotationState(h).acknowledgedDevices, []);
  await line.request("hello", { ...hello, acceptedPin: keys.next.fingerprint, device: "unrelated" });
  assert.deepEqual(h.modules.watch.getKeyRotationState(h).acknowledgedDevices, ["ana.desk"]);
});

test("M2 cancelling a page stream after its headers leaves the member command line usable", { timeout: 3000 }, async t => {
  const { dial, invite } = await setup(t), line = await dial();
  await line.request("join", await invite("ana"));
  const controller = new AbortController();
  const stream = await line.stream("stream", {}, controller.signal);
  const closed = new Promise(resolve => stream.once("close", resolve));
  controller.abort();
  await closed;
  assert.equal(stream.errored?.name, "AbortError");
  const result = await line.request("read", { read: "people" });
  assert.deepEqual(result.rows.map(r => r.id), ["user", "ana"]);
});

test("S43 an active node receives erase and an offline node receives a scoped replay", { timeout: 4000 }, async t => {
  const { h, dial, invite } = await setup(t), device = identity();
  for (const [id, zone] of [[4, "docs"], [5, "lab"]])
    h.tables.message.add({ id, sender: "user", kind: "note", zone, text: "erase me", at: 1, to: [] });
  for (const [id, reader] of [[6, "ana"], [7, "other"]]) {
    h.tables.message.add({ id, sender: "user", kind: "note", zone: null, text: "direct", at: 1, to: ["@" + reader] });
    h.tables.receipt.add({ message: id, reader, via: "@" + reader, at: 1 });
  }
  const line = await dial(device);
  await line.request("join", await invite("ana"));
  const feed = records(await line.stream("stream", {}, AbortSignal.timeout(2000)));
  await feed.next();
  for (const id of [4, 5, 6, 7]) {
    const args = { what: "M" + id, why: "mistake" };
    await h.do("erase", { args }, local);
    await h.do("erase", { args: { ...args, yes: true } }, local);
  }
  assert.equal((await feed.next()).value.entry.erase, "message/4");
  line.close();
  const renewed = await dial(device);
  assert.deepEqual((await renewed.request("hello", hello)).erased, ["message/4", "message/6"]);
});

test("M2 reading inbox or a library file over the member line marks messages seen and records guard origin", { timeout: 5000 }, async t => {
  const { h, dial, invite } = await setup(t), device = identity();
  const line = await dial(device);
  await line.request("join", await invite("ana"));
  await h.do("say", { args: { to: ["@ana"], text: "please check the draft" } }, local);
  assert.equal(h.modules.message.unread(h, "ana"), 1);

  const inbox = await line.request("read", { read: "inbox", args: {}, command: true, form: { as: "words" } });
  assert.match(inbox.text, /please check the draft/);
  assert.equal(h.modules.message.unread(h, "ana"), 0);
  const seen = h.store.all("SELECT message, reader, [end], read FROM seen WHERE reader='ana'");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].end, "ana.desk");
  assert.ok(seen[0].read != null);

  const entry = await h.do("write", { args: { where: "docs:/draft.md", text: "Draft content" } }, local);
  const doc = await line.request("read", { read: "artifact", args: { what: "A" + entry.id }, command: true, form: { as: "words" } });
  assert.match(doc.text, /Draft content/);
  assert.equal(h.store.value("SELECT count(*) FROM trail WHERE reader='ana' AND ref='file:docs:/draft.md'"), 1);
});

test("S3-03 public.on binds the tls:// URL port when --port is omitted and still honors explicit --port", { timeout: 5000 }, async t => {
  const h = kernel(t);
  const { createServer } = await import("node:net");
  const probe = createServer();
  await once(probe.listen(0, "127.0.0.1"), "listening");
  const freePort = probe.address().port;
  await new Promise(r => probe.close(r));

  const opened = await h.do("public.on", { args: { url: "tls://127.0.0.1:" + freePort, bind: "127.0.0.1" } }, local);
  t.after(() => h.live.closePublic?.());
  assert.equal(opened.port, freePort);
  assert.equal(opened.at[0].url, "tls://127.0.0.1:" + freePort);
  await h.do("public.off", {}, local);

  // Explicit --port still overrides
  const over = await h.do("public.on", { args: { url: "tls://127.0.0.1:" + freePort, bind: "127.0.0.1", port: 0 } }, local);
  assert.notEqual(over.port, freePort);
  await h.do("public.off", {}, local);
});

test("P9 calling a resting optional module over the member line preserves its resting error without faulting", { timeout: 5000 }, async t => {
  const { errorBody, isProblem } = await import("../core/answer.mjs");
  const { h, dial, invite } = await setup(t), device = identity();
  const line = await dial(device);
  await line.request("join", await invite("ana"));
  h.setTo("userLanguage", "en");
  await h.do("extension.off", { args: { step: "price", why: "paused-for-maintenance" } }, local);
  const faultsBefore = h.events.count("kind='hub.fault'");
  for (const [expectedError, expectedStatus, why] of [["state", 409, "paused-for-maintenance"], ["broken", 500, "startup failed"]]) {
    if (expectedError === "broken") h.resting.set("price", why);
    let err;
    try {
      await line.request("read", { read: "prices", verb: "price.list", args: {}, command: true, form: { as: "json" } });
    } catch (e) { err = e; }
    assert.ok(err, "expected resting module error");
    assert.equal(isProblem(err), true);
    const body = errorBody(err);
    assert.equal(body.error, expectedError);
    assert.equal(body.status, expectedStatus);
    assert.match(body.say, new RegExp("price rests since .*" + why + ".*swarm extension show price"));
    assert.deepEqual(body.next, ["swarm extension show price"]);
    assert.equal(h.events.count("kind='hub.fault'"), faultsBefore);
  }
});

test("public entrance parses multi-hop X-Forwarded-For skipping private proxy hops while resisting spoofing", async t => {
  const { visitorIp } = await import("../modules/member/public.mjs");
  assert.equal(visitorIp("203.0.113.7, 10.0.0.1", "x-forwarded-for"), "203.0.113.7");
  assert.equal(visitorIp("198.51.100.99, 203.0.113.7, 10.0.0.1", "x-forwarded-for"), "203.0.113.7");
  assert.equal(visitorIp("203.0.113.7", "x-forwarded-for"), "203.0.113.7");
  assert.equal(visitorIp("2001:db8::5, ::1", "x-forwarded-for"), "2001:db8::5");
  assert.equal(visitorIp("192.168.1.50, 10.0.0.1", "x-forwarded-for"), "192.168.1.50");
  assert.equal(visitorIp("203.0.113.7, 10.0.0.1", "cf-connecting-ip"), undefined);
  assert.equal(visitorIp("203.0.113.7", "cf-connecting-ip"), "203.0.113.7");
  assert.equal(visitorIp("not-an-ip", "x-forwarded-for"), undefined);

  // Live multi-hop X-Forwarded-For through public.on does not collapse 12 distinct visitors onto 127.0.0.1
  const http = await import("node:http");
  const h = kernel(t);
  const opened = await h.do("public.on", {
    args: { url: "wss://front.example.test/line", bind: "127.0.0.1", port: 0, pages: true, "from-header": "x-forwarded-for" }
  }, local);
  t.after(() => h.do("public.off", {}, local).catch(() => {}));
  for (let i = 1; i <= 12; i++) {
    const status = await new Promise((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1", port: opened.port, method: "POST", path: "/enter",
        headers: {
          host: "front.example.test",
          origin: "https://front.example.test",
          "content-type": "application/json",
          "x-forwarded-for": `203.0.113.${i}, 10.0.0.1`
        }
      }, res => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
      req.on("error", reject).end(JSON.stringify({ code: "bad-code" }));
    });
    assert.notEqual(status, 429, `visitor 203.0.113.${i} must not hit rate limit collapsed on 127.0.0.1`);
  }
});
