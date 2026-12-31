import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { duplexPair } from "node:stream";
import { buffer } from "node:stream/consumers";
import { binary, encodeWsFrame } from "../core/websocket.mjs";
import { createServer as proxy } from "node:https";
import { connect } from "node:net";
import { request } from "node:http";
import { identity, Link, secure } from "../core/link.mjs";
import { entrance } from "../core/entrance.mjs";

const host = "127.0.0.1";
async function listen(t, server) {
  server.listen(0, host);
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return server.address().port;
}

test("M2 one port accepts HTTP, direct TLS and a TLS-terminating WebSocket front without exposing the payload", { timeout: 4000 }, async t => {
  const own = identity(), node = identity(), front = identity(), seen = [], bytes = [];
  const service = entrance(own, (socket, pin, admit) => {
    seen.push(pin);
    admit();
    const line = new Link(socket, { hello: "board", handle: (kind, args) => ({ kind, ...args }) });
    line.ready.catch(error => assert.fail(error.message));
  }, (_req, res) => res.end("pages"));
  const port = await listen(t, service);
  assert.equal(await (await fetch(`http://${host}:${port}/`)).text(), "pages");

  const server = proxy(front).on("upgrade", (req, socket, head) => {
    assert.equal(req.url, "/line");
    const next = connect(port, host);
    const close = () => { next.destroy(); socket.destroy(); };
    socket.once("close", close).on("error", close);
    next.once("close", close).on("error", close);
    next.write(`GET /line HTTP/1.1\r\n${req.rawHeaders.reduce((s, w, i) => s + w + (i % 2 ? "\r\n" : ": "), "")}\r\n`);
    next.write(head);
    for (const side of [socket, next]) side.on("data", chunk => bytes.push(chunk));
    socket.pipe(next).pipe(socket);
  });
  const outer = await listen(t, server);
  const payload = "not visible at the front ".repeat(12000);
  for (const address of [`tls://${host}:${port}`, `wss://${host}:${outer}/line`]) {
    const socket = await secure(node, address, own.pin, { ca: front.cert, servername: "swarm" });
    assert.equal(socket.getProtocol(), "TLSv1.3");
    assert.equal(socket.alpnProtocol, "h2");
    const line = new Link(socket, { dial: true, hello: "node" });
    t.after(() => line.close());
    assert.equal(await line.ready, "board");
    assert.equal((await line.request("read", { payload })).payload === payload, true);
    line.close();
  }
  assert.deepEqual(seen, [node.pin, node.pin]);
  assert.ok(Buffer.concat(bytes).length > payload.length);
  assert.equal(Buffer.concat(bytes).includes("not visible at the front"), false);
});

test("M2 a member must pin the server and only /line upgrades", { timeout: 3000 }, async t => {
  const own = identity(), node = identity();
  const service = entrance(own, socket => socket.destroy());
  const port = await listen(t, service);
  await assert.rejects(secure(node, `tls://${host}:${port}`, node.pin), /certificate/);
  const req = request({ host, port, path: "/other", headers: { Connection: "Upgrade", Upgrade: "websocket" } });
  req.end();
  const [reply] = await once(req, "response");
  assert.equal(reply.statusCode, 404);
  reply.resume();
});

test("M2 ten idle connections leave headroom, a single address is capped and shutdown releases every slot", { timeout: 2000 }, async t => {
  const service = entrance(identity(), socket => socket.destroy());
  const port = await listen(t, service);
  const sockets = Array.from({ length: 10 }, () => connect(port, host));
  t.after(() => sockets.forEach(socket => socket.destroy()));
  await Promise.all(sockets.map(socket => once(socket, "connect")));
  assert.equal((await fetch(`http://${host}:${port}/`, { signal: AbortSignal.timeout(1000) })).status, 404);
  const more = Array.from({ length: 6 }, () => connect(port, host));
  sockets.push(...more);
  await Promise.all(more.map(socket => once(socket, "connect")));
  const excess = connect(port, host);
  await once(excess, "close");
  assert.equal(sockets.every(socket => !socket.destroyed), true);
  const ended = sockets.map(socket => once(socket, "close"));
  service.closeAllConnections();
  await Promise.all(ended);
  assert.equal((await fetch(`http://${host}:${port}/`)).status, 404);
});

test("M2 one large write crosses the front in bounded binary frames", { timeout: 1500 }, async t => {
  const [left, right] = duplexPair();
  const output = binary(left, Buffer.alloc(0), true), input = binary(right, Buffer.alloc(0));
  t.after(() => { input.destroy(); output.destroy(); });
  const sent = Buffer.alloc(300 * 1024, 0x42);
  const received = buffer(input);
  output.end(sent);
  assert.equal((await received).equals(sent), true);
});

test("M2 a WebSocket close ends the readable side even before TCP ends", { timeout: 1500 }, async t => {
  const [left, right] = duplexPair({ allowHalfOpen: true });
  const input = binary(right, Buffer.alloc(0));
  t.after(() => { input.destroy(); left.destroy(); });
  input.resume();
  const eof = once(input, "end");
  left.resume();
  left.write(encodeWsFrame(8, Buffer.alloc(0), { masked: true }));
  await eof;
  assert.equal(input.readableEnded, true);
});
