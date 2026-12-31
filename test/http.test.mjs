import { kernel, person, root } from "./kernel.mjs";
import { DatabaseSync } from "node:sqlite";
import { signIn } from "./login.mjs";
import { local } from "../core/rights.mjs";
import { stream, channel } from "../core/stream.mjs";
import { openZone } from "../modules/zone.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import { commandServer, handler, isAtHome, limiter, pageServer, Program } from "../core/http.mjs";
import { SOCKET, STATE, WEB, socketAt } from "../core/paths.mjs";
import { lineFor } from "../modules/board.mjs";

test("a failed first snapshot leaves the page retryable and the cause only in the process log", async t => {
  const { hub, request } = await serve(t, true);
  const fault = new Error("private failure"), seen = [];
  hub.log = (...messages) => seen.push(...messages);
  hub.reads.set("boot", { right: "see", run() { throw fault; } });
  const result = await request("/");
  assert.equal(result.status, 200);
  assert.match(result.text, /null/);
  assert.doesNotMatch(result.text, /private failure/);
  assert.ok(seen.includes(fault));
});

test("a writer lock gives a retry instruction; 200 sessions can ask once each across a clock change", async t => {
  const file = root + "/writers.db", hub = kernel(t, file);
  openZone(hub, "core", {}, "user");
  person(hub, "coordinator", { role: "coord" });
  const names = Array.from({ length: 200 }, (_, i) => person(hub, "agent" + i).name);
  for (const session of names) hub.tables.post.add({ session, state: "held", since: 1, zone: "core", role: "build" });
  const route = handler(hub), callers = [names[0], ...names];
  const server = http.createServer((req, res) => route(req, res,
    { name: callers.shift(), person: "user", trust: "swarm", role: "build", zone: "core" }));
  server.listen(SOCKET);
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 16 });
  let sockets = 0;
  server.on("connection", () => sockets++);
  t.after(() => agent.destroy());
  const ask = name => new Promise((resolve, reject) => {
    const req = http.request({ socketPath: SOCKET, agent, method: "POST", path: "/do/ask", signal: AbortSignal.timeout(6000),
      headers: { "Content-Type": "application/json" } }, async res => {
      let text = "";
      for await (const part of res) text += part;
      resolve({ status: res.statusCode, text });
    });
    req.on("error", reject).end(JSON.stringify({ key: name, args: { text: "@coordinator Check " + name } }));
  });
  const other = new DatabaseSync(file);
  hub.store.exec("PRAGMA busy_timeout = 1");
  try {
    other.exec("BEGIN IMMEDIATE");
    const busy = await ask(names[0]);
    assert.equal(busy.status, 503, busy.text);
    assert.match(busy.text, /locked.*retry/);
    assert.equal(hub.tables.message.count(), 0);
  } finally { other.close(); }
  const hour = 3_600_000, start = hub.now();
  hub.now = () => start + hour;
  const responses = await Promise.all(names.map(ask));
  assert.equal(responses.filter(r => r?.status === 200).length, names.length,
    responses.find(r => r && r.status !== 200)?.text ?? "a command connection was refused");
  assert.equal(new Set(responses.map(r => r.text)).size, names.length);
  assert.ok(sockets <= 16);
  hub.now = () => start - hour;
  await hub.do("log.note", { words: ["back"] });
  assert.equal(hub.tables.message.count("kind = 'question'"), names.length);
  const log = hub.read("log", { limit: 1 });
  assert.match(log[0].text, /back/);
  assert.equal(log[0].at, start - hour);
  assert.equal(log[0].seq, hub.seq);
});

test("only CONNECT swarm on the local command socket hands an empty stream to a paired peer", async t => {
  const hub = kernel(t), commands = commandServer(hub);
  const connect = (path, extra = "") => new Promise((resolve, reject) => {
    const socket = net.connect(SOCKET, () => socket.write(`CONNECT ${path} HTTP/1.1\r\nHost: swarm\r\n\r\n${extra}`));
    let answer = "";
    socket.setEncoding("utf8").setTimeout(1500, () => socket.destroy(new Error("no reply")));
    socket.on("data", part => answer += part).on("end", () => resolve(answer)).on("error", reject);
  });
  fs.mkdirSync(STATE, { recursive: true });
  commands.listen(SOCKET);
  await once(commands, "listening");
  t.after(() => commands.close());
  assert.equal(await connect("swarm"), "");
  let accepted = 0;
  hub.peer = { accept(socket) { accepted++; socket.end("paired"); } };
  assert.equal(await connect("other"), "");
  assert.equal(await connect("swarm", "extra"), "");
  assert.equal(await connect("swarm"), "HTTP/1.1 200 OK\r\n\r\npaired");
  assert.equal(accepted, 1);
});

async function serve(t, owner) {
  const hub = kernel(t), program = new Program(WEB);
  hub.heard = () => 777;
  const { server, shut } = pageServer(hub, { program, owner, host: "reader.test", line: lineFor });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(shut);
  const port = server.address().port, url = "http://127.0.0.1:" + port;
  const cookie = owner ? await signIn(hub, url) : undefined;
  const request = (path, host = owner ? "localhost:" + port : "reader.test", method = "GET") => new Promise((resolve, reject) => {
    http.request({ host: "127.0.0.1", port, path, method, headers: { host, ...(cookie && { cookie }) } }, response => {
      let text = "";
      response.on("data", chunk => text += chunk).on("end", () => resolve({ text, status: response.statusCode }));
    }).on("error", reject).end();
  });
  return { request, hub, shut, url, cookie, server };
}

test("S60 S67 the end of a page visit starts the away summary; reading boot never acknowledges it", { timeout: 4000 }, async t => {
  const { hub, request, url, cookie, server } = await serve(t, true);
  let now = hub.now();
  hub.now = () => now;
  const boot = async () => JSON.parse((await request("/api/boot")).text);
  assert.equal((await boot()).away, null);
  const event = once(server, "request");
  const client = http.get(url + "/api/stream", { headers: { cookie } });
  t.after(() => client.destroy());
  const [response] = await once(client, "response");
  const [, output] = await event;
  const closed = once(output, "close");
  assert.equal(response.statusCode, 200);
  now += 60000;
  response.destroy();
  await closed;
  const from = now;
  now += 3 * 3600000;
  assert.deepEqual((await boot()).away, { from, to: now });
  const summary = hub.read("away");
  assert.equal(summary.from, from);
  assert.deepEqual((await boot()).away, { from, to: now });
  assert.equal(hub.modules.human.mergedDigested(hub, "user"), null);
  await hub.do("away.seen", { words: [summary.watermark] }, local);
  assert.equal((await boot()).away, null);
});

test("30a: keeping a live dashboard stream open for 3 hours and refreshing does not trigger a false away summary", { timeout: 5000 }, async t => {
  const { hub, request, url, cookie, server } = await serve(t, true);
  let now = hub.now();
  hub.now = () => now;
  const boot = async () => JSON.parse((await request("/api/boot")).text);
  const event = once(server, "request");
  const client = http.get(url + "/api/stream", { headers: { cookie } });
  t.after(() => client.destroy());
  const [response] = await once(client, "response");
  const [, output] = await event;
  const closed = once(output, "close");
  assert.equal(response.statusCode, 200);
  now += 3 * 3600000;
  // Even while the 3h stream is still open, another tab reading boot must not see an away summary.
  assert.equal((await boot()).away, null);
  response.destroy();
  await closed;
  now += 1000;
  assert.equal((await boot()).away, null, "closing a 3h-open stream must not stamp a false away summary");
  // Leaving for 3h AFTER closing the stream still creates a real away summary, preserved across a quick refresh.
  const leftAt = now;
  now += 3 * 3600000;
  assert.deepEqual((await boot()).away, { from: leftAt, to: now });
  const event2 = once(server, "request");
  const client2 = http.get(url + "/api/stream", { headers: { cookie } });
  t.after(() => client2.destroy());
  const [res2] = await once(client2, "response");
  const [, out2] = await event2;
  const closed2 = once(out2, "close");
  now += 10000;
  res2.destroy();
  await closed2;
  now += 1000;
  assert.deepEqual((await boot()).away, { from: leftAt, to: now }, "existing unacknowledged away summary must survive stream close");
});

test("R8 an external host with neither pages nor guests never exposes a board, even under its exact host", async t => {
  const { request } = await serve(t, false);
  for (const host of ["localhost", "reader.test", "reader.test:9999"]) {
    for (const path of ["/", "/api/boot", "/api/stream"]) assert.equal((await request(path, host)).status, 404);
  }
});

test("H1 unauthenticated unknown POST and rejected webhook have the same response", async t => {
  const { url } = await serve(t, true);
  const post = async (path, headers) => {
    const response = await fetch(url + path, { method: "POST", body: "{}", headers });
    return [response.status, await response.text()];
  };
  for (const answer of await Promise.all([post("/nonexistent"), post("/hook/github"), post("/hook/github", { "x-hub-signature-256": "sha256=bad" })]))
    assert.deepEqual(answer, [404, "nothing here"]);
});

test("only an unproxied local page has the owner view", async t => {
  const { request } = await serve(t, true);
  assert.equal(JSON.parse((await request("/api/boot")).text).owner, true);
  assert.equal((await request("/api/boot", "other.test")).status, 403);
  assert.equal((await request("/healthz", undefined, "HEAD")).status, 200);
  assert.equal((await request("/api/boot", "localhost")).status, 403);
  assert.equal((await request("/healthz", "localhost", "HEAD")).status, 403);
  assert.equal(isAtHome({ headers: { host: "localhost" }, socket: { remoteAddress: "127.0.0.1", localPort: 80 } }), true);
  assert.equal(isAtHome({ headers: { host: "localhost" }, socket: { remoteAddress: "127.0.0.1", localPort: 4724 } }), false);
  assert.equal(isAtHome({ headers: { host: "localhost", forwarded: "proxy" }, socket: { remoteAddress: "127.0.0.1", localPort: 80 } }), false);
});

test("J4 the home page uses the same table and JSON actions, never a browser's self-asserted identity", async t => {
  const { url, cookie, hub } = await serve(t, true);
  hub.use({ name: "origin", reads: { origin: { right: "see", command: "origin", say: "The trusted entrance",
    eg: ["swarm origin"], run: (_view, _args, caller) => ({ surface: caller.surface }) } } });
  assert.equal((await fetch(url + "/api/boot")).status, 401);
  const boot = await (await fetch(url + "/api/boot", { headers: { cookie } })).json();
  const table = await (await fetch(url + "/api/table?schema=1", { headers: { cookie } })).json();
  assert.ok(table.functions.find(f => f.name === "program.list" && f.schema));
  const run = (headers, value = { key: "p", args: {} }) => fetch(url + "/do/program.list", {
    method: "POST", headers: { origin: url, cookie, "X-Swarm-Token": boot.answerToken, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(value)
  });
  assert.equal((await run({ origin: "https://other.test" })).status, 403);
  assert.equal((await run({ "X-Swarm-Token": "different" })).status, 403);
  assert.equal((await run({}, { key: "x", proof: "terminal" })).status, 400);
  const works = await run({});
  assert.equal(works.status, 200);
  assert.deepEqual((await works.json()).rows, []);
  const origin = await fetch(url + "/do/origin", { method: "POST", headers: {
    cookie, origin: url, "x-swarm-token": boot.answerToken, "content-type": "application/json"
  }, body: "{}" });
  assert.equal((await origin.json()).surface, "web");
  assert.equal((await fetch(url + "/object/sha256:a", { method: "PUT", body: "sample" })).status, 403);
});

test("B5.1 GET leaves receipts alone and only completed thread and inbox commands mark their own mail", async t => {
  const { hub, url, cookie } = await serve(t,true);
  const { answerToken } = await (await fetch(url + "/api/boot",{headers:{cookie}})).json();
  const { tell, unread } = hub.modules.message;
  const first = hub.tx(() => tell(hub,"user","First notice"));
  hub.tx(() => tell(hub,"user","Another notice"));
  const inbox = await fetch(url + "/api/inbox",{headers:{cookie}});
  assert.equal(inbox.status,200);
  assert.equal((await inbox.json()).length,2);
  assert.equal(unread(hub,"user"),2);
  const command = async (name,args,form,options={}) => {
    const response = await fetch(url + "/do/" + name,{method:"POST",
      headers:{cookie,origin:url,"X-Swarm-Token":answerToken,"Content-Type":"application/json"},
      body:JSON.stringify({args,form,...options})});
    const result = await response.json();
    assert.equal(response.status,200,result.say);
    return result;
  };
  const preview = await command("say",{text:"@me See this note"},{as:"words"},{key:"preview",dry:true});
  assert.match(preview.text,/would:.*reader.*tokens/);
  const estimate = await command("say",{text:"@me Tomorrow",at:hub.now()+3600000},{as:"json"},{key:"future",dry:true});
  assert.equal(estimate.estimated,true);
  assert.ok(estimate.cost.text > 0);
  assert.equal(hub.tables.message.count(),2);
  const thread = await command("thread",{n:String(first.id)},{as:"words"});
  assert.match(thread.text,/First notice/);
  assert.equal(unread(hub,"user"),1);
  const digest = await command("inbox",{digest:true},{as:"json"});
  assert.match(digest.text,/Another notice/);
  assert.equal(unread(hub,"user"),1);
  await command("inbox",{},{as:"json"});
  assert.equal(unread(hub,"user"),0);
});

test("F3 the page shows the points of a request before it is handed in, and nothing is written for that", async t => {
  const { hub, url, cookie } = await serve(t, true), { answerToken } = await (await fetch(url + "/api/boot", { headers: { cookie } })).json(), before = hub.seq;
  const response = await fetch(url + "/do/order", { method: "POST", headers: { cookie, origin: url, "X-Swarm-Token": answerToken, "Content-Type": "application/json" },
    body: JSON.stringify({ key: "look", args: { text: "1. Export PDF\n2. Export CSV" }, dry: true }) }), reply = await response.json();
  assert.equal(response.status, 200, reply.say);
  assert.deepEqual(reply.points.map(p => p.words), ["Export PDF", "Export CSV"]);
  assert.deepEqual([hub.seq, hub.tables.task.count()], [before, 0]);
});

test("J4 long instance paths never select a shared temporary socket", () => {
  const deep = root + "/board".repeat(30), home = root;
  const sock = socketAt("hub", deep, home);
  assert.ok(sock.startsWith(home + "/doors/"));
  assert.notEqual(socketAt("hub", deep + "x", home), sock);
  assert.ok(Buffer.byteLength(sock) < 104);
});

test("both an address and the whole server have budgets for requests and open streams", () => {
  const cap = limiter({ perTen: 2, totalPerTen: 3, streams: 1, all: 2 });
  assert.deepEqual(["a", "a", "a", "b", "c"].map(a => cap.allows(a)), [true, true, false, true, false]);
  const page = limiter(), files = Array.from({ length: 5 * 170 }, () => page.allows("office", true));
  assert.deepEqual([files.every(Boolean), page.allows("office")], [true, true], "five people of one office open the page in the same ten seconds");
  const a = new EventEmitter(), b = new EventEmitter(), c = new EventEmitter();
  assert.deepEqual([cap.stream("a", a), cap.stream("a", b), cap.stream("b", b), cap.stream("c", c)], [true, false, true, false]);
  a.emit("close");
  assert.ok(cap.stream("c", c));
  const devices = limiter(), reader = new EventEmitter();
  assert.equal(devices.stream("a", reader, "phone"), true);
  assert.equal(devices.stream("b", new EventEmitter(), "phone"), true);
  assert.equal(devices.stream("c", new EventEmitter(), "phone"), false);
  assert.equal(devices.stream("b", new EventEmitter(), "desk"), true);
  const returns = limiter(), ended = [], line = n => Object.assign(new EventEmitter(), { destroy() { ended.push(n); this.emit("close"); } });
  assert.deepEqual([1, 2, 3, 4].map(n => returns.stream("train " + n, line(n), "phone", "one tab")), [true, true, true, true], "a phone that comes back isn't refused for the lines that it has lost");
  assert.deepEqual([ended, returns.stream("a", line(5), "phone", "another"), returns.stream("a", line(6), "phone", "a third")], [[1, 2, 3], true, false]);
  reader.emit("close");
  assert.equal(devices.stream("a", new EventEmitter(), "phone"), true);
});

test("only the same-origin owner with this boot token can undo a cut", async t => {
  const { hub, url, cookie } = await serve(t, true);
  await hub.do("chapter.close", { words: ["first"] });
  const { answerToken } = await (await fetch(url + "/api/boot", { headers: { cookie } })).json();
  const join = token => fetch(url + "/do/chapter.reopen", { method: "POST", headers: {
    origin: url, cookie, "content-type": "application/json", "x-swarm-token": token
  }, body: JSON.stringify({ key: "join", args: { name: "first" } }) });
  assert.equal((await join("expired")).status, 403);
  assert.equal(hub.read("boot").periods.length, 1);
  assert.equal((await join(answerToken)).status, 200);
  assert.equal(hub.read("boot").periods.length, 0);
});

test("a cut or a join reloads open and reconnecting pages rather than leaking a queued row", async t => {
  const { hub } = await serve(t, true);
  const out = [], live = Object.assign(new EventEmitter(), { writeHead() {}, write(text) { out.push(text); return true; },
    end() { this.emit("close"); }, destroy() { this.end(); } });
  stream(channel(hub, local), live, { send: f => f() });
  hub.emit("first");
  hub.emit("note", { text: "Cardamom" });
  await hub.do("chapter.close", { words: ["earlier"] });
  await new Promise(resolve => setTimeout(resolve, 280));
  assert.match(out.join(""), /event: again/);
  assert.doesNotMatch(out.join(""), /Cardamom/);
  live.end();
  out.length = 0;
  await hub.do("chapter.reopen", { words: ["earlier"] });
  stream(channel(hub, local), live, { since: 0, send: f => f() });
  assert.match(out.join(""), /event: again/);
  assert.doesNotMatch(out.join(""), /Cardamom/);
});

test("open pages catch up from sequence zero; slow readers and shutdown release pending patches", async t => {
  const { hub, shut } = await serve(t, true);
  const out = [], slow = Object.assign(new EventEmitter(), { writeHead() {}, write(text) { out.push(text); return true; },
    end() { this.emit("close"); }, destroy() { this.end(); } });
  hub.emit("first");
  stream(channel(hub, local), slow, { since: 0, send: f => f() });
  assert.match(out.join(""), /first/);
  slow.writableLength = 8 * 1024 * 1024;
  hub.emit("second");
  await Promise.race([once(slow, "close"), new Promise(resolve => setTimeout(resolve, 500))]);
  assert.equal(slow.listenerCount("close"), 0);
  hub.emit("last");
  await shut();
});

test("S60 away.seen reaches the same person's open SSE stream live and never leaks another person's dismissal", { timeout: 5000 }, async t => {
  const { hub, shut } = await serve(t, true);
  hub.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  hub.tables.person.add({ id: "alice", state: "open", at: hub.now(), salt: "alice" });
  hub.tables.granted.add({ person: "alice", zone: "core", level: 3, by: "user", at: hub.now() });
  const alice = { name: "alice", person: "alice", role: "member", trust: "member", proof: "terminal" };
  const userChunks = [], aliceChunks = [];
  const sink = chunks => Object.assign(new EventEmitter(), { writeHead() {}, write(text) { chunks.push(text); return true; },
    end() { this.emit("close"); }, destroy() { this.end(); } });
  const userOut = sink(userChunks), aliceOut = sink(aliceChunks);
  stream(channel(hub, local), userOut, { send: f => f() });
  stream(channel(hub, alice), aliceOut, { send: f => f() });

  const aliceSum = hub.read("away", {}, alice);
  await hub.do("away.seen", { words: [aliceSum.watermark] }, alice);
  await new Promise(resolve => setTimeout(resolve, 160));
  assert.match(aliceChunks.join(""), /"kind":"away\.seen"/);
  assert.doesNotMatch(userChunks.join(""), /"kind":"away\.seen"/, "owner stream must not see alice's away.seen");

  const userSum = hub.read("away", {}, local);
  await hub.do("away.seen", { words: [userSum.watermark] }, local);
  await new Promise(resolve => setTimeout(resolve, 160));
  assert.match(userChunks.join(""), /"kind":"away\.seen"/);
  assert.doesNotMatch(aliceChunks.join(""), /"ref":"person\/user"/, "alice stream must not see user's away.seen");
  userOut.end();
  aliceOut.end();
  await shut();
});

test("F-09 Program serves core/refusals.mjs as /refusals.js and rewrites hub-words.js import for browsers", async () => {
  const program = new Program(path.resolve(import.meta.dirname, "../web"));
  const hubWords = await program.get("/hub-words.js");
  const refusals = await program.get("/refusals.js");
  assert.ok(hubWords && refusals);
  const hubWordsText = hubWords.body.toString("utf8");
  assert.ok(hubWordsText.includes('./refusals.js'), "browser bundle must import ./refusals.js");
  assert.ok(!hubWordsText.includes('../core/refusals.mjs'), "browser bundle must not reference ../core/refusals.mjs");
  assert.ok(program.scripts.includes("/refusals.js"), "/refusals.js must be reachable in app script graph");
  assert.ok(program.staticAllowlist.includes(`/w/${program.version}/refusals.js`));
});
