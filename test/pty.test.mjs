import "./home.mjs";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { signIn } from "./login.mjs";
import { pageServer, Program } from "../core/http.mjs";
import { CODE, WEB } from "../core/paths.mjs";
import { alive } from "../host/identity.mjs";
import { compilePtyHelper, findPtyHelper, openTerminal } from "../host/terminal.mjs";
import { lineFor } from "../modules/board.mjs";
import { createWsParser, encodeWsFrame } from "../core/websocket.mjs";
import { kernel } from "./kernel.mjs";

function makeTemp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-pty-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Minimal RFC 6455 test client over net.Socket so we test exact raw headers, origins, and frames. */
function connectWs({ port, path: reqPath, headers = {}, cookie }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    const key = randomBytes(16).toString("base64");
    const allHeaders = {
      Host: `localhost:${port}`,
      Origin: `http://localhost:${port}`,
      ...(cookie && { Cookie: cookie }),
      Upgrade: "websocket",
      Connection: "Upgrade",
      "Sec-WebSocket-Key": key,
      "Sec-WebSocket-Version": "13",
      ...headers
    };
    const rawReq = `GET ${reqPath} HTTP/1.1\r\n` +
      Object.entries(allHeaders).map(([k, v]) => `${k}: ${v}`).join("\r\n") + "\r\n\r\n";

    let handshakeDone = false;
    let headBuf = Buffer.alloc(0);
    const textFrames = [];
    const binaryChunks = [];
    let closedCode = null;
    const waiters = [];
    const notify = () => {
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred()) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve();
        }
      }
    };

    const parser = createWsParser({
      requireMasked: false,
      onFrame: ({ opcode, payload }) => {
        if (opcode === 0x1) textFrames.push(payload.toString("utf8"));
        else if (opcode === 0x2) binaryChunks.push(Buffer.from(payload));
        else if (opcode === 0x8) {
          closedCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
          socket.end();
        }
        notify();
      },
      onProtocolError: () => socket.destroy()
    });

    socket.on("data", chunk => {
      if (!handshakeDone) {
        headBuf = Buffer.concat([headBuf, chunk]);
        const idx = headBuf.indexOf("\r\n\r\n");
        if (idx < 0) return;
        const headerText = headBuf.subarray(0, idx).toString("utf8");
        const rest = headBuf.subarray(idx + 4);
        const status = Number(/^HTTP\/1\.1 (\d+)/.exec(headerText)?.[1] ?? 0);
        handshakeDone = true;
        const client = {
          status,
          socket,
          textFrames,
          binaryChunks,
          get output() { return Buffer.concat(binaryChunks).toString("utf8"); },
          get closedCode() { return closedCode; },
          sendText(obj) { socket.write(encodeWsFrame(0x1, Buffer.from(typeof obj === "string" ? obj : JSON.stringify(obj), "utf8"), { masked: true })); },
          sendBinary(data) { socket.write(encodeWsFrame(0x2, Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8"), { masked: true })); },
          waitFor(pred, timeoutMs = 4000) {
            if (pred()) return Promise.resolve();
            return new Promise((res, rej) => {
              const timer = setTimeout(() => rej(new Error("ws waitFor timed out; text=" + JSON.stringify(textFrames) + " out=" + JSON.stringify(client.output))), timeoutMs);
              waiters.push({ pred, resolve: res, timer });
            });
          },
          close() { socket.destroy(); }
        };
        if (status === 101 && rest.length) parser(rest);
        resolve(client);
        return;
      }
      parser(chunk);
    });
    socket.on("close", () => { if (closedCode === null) closedCode = 1006; notify(); });
    socket.on("error", err => { if (!handshakeDone) reject(err); else notify(); });
    socket.once("connect", () => socket.write(rawReq));
  });
}

async function startScreenServer(t, { owner = true, screenOptions = {} } = {}) {
  const hub = kernel(t);
  const program = new Program(WEB);
  if (screenOptions.visitFn) {
    const visit = screenOptions.visitFn;
    screenOptions.visitFn = async (...args) => {
      const plan = await visit(...args);
      hub.tx(() => hub.tables.session.add({ name: plan.name, role: "build", since: 1, state: "visited", shift: plan.shift }));
      return plan;
    };
  }
  const { server, shut, screen } = pageServer(hub, { program, owner, host: "remote.test", line: lineFor, screenOptions });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { await shut(); });
  const port = server.address().port;
  const base = `http://localhost:${port}`;
  const cookie = owner ? await signIn(hub, base) : undefined;
  const boot = owner ? await (await fetch(base + "/api/boot", { headers: { cookie } })).json() : {};
  return { hub, server, screen, port, base, cookie, token: boot.answerToken };
}

test("J8.2, S143 browser PTY lifecycle: type, resize twice, disconnect, reissue fresh token, reconnect, close, and security gates", async t => {
  const tmp = makeTemp(t);
  const ptyBin = compilePtyHelper(path.join(tmp, "swarm-pty"));

  const events = [];
  const registeredClaims = [];
  const script = [
    "stty size",
    "while IFS= read -r line; do",
    "  if [ \"$line\" = \"SIZE\" ]; then stty size;",
    "  elif [ \"$line\" = \"QUIT\" ]; then echo BYE; exit 0;",
    "  else echo \"ECHO:$line\"; fi",
    "done"
  ].join("\n");

  const { base, port, token, cookie, hub, server } = await startScreenServer(t, {
    owner: true,
    screenOptions: {
      binPath: ptyBin,
      visitFn: async (_hub, { name, via }) => {
        events.push({ op: "visit", name, via });
        return { name, shift: 2, argv: ["/bin/sh", "-c", script], cwd: tmp, env: { PATH: process.env.PATH, HOME: tmp } };
      },
      registerFn: async (_hub, payload) => {
        events.push({ op: "register", name: payload.name, shift: payload.shift, pid: payload.pid });
        registeredClaims.push(payload);
        return { go: true };
      },
      backFn: async (_hub, { name, shift }) => {
        events.push({ op: "back", name, shift });
        return { ok: true };
      }
    }
  });

  const post = (p, body, extraHeaders = {}) => fetch(base + p, {
    method: "POST",
    headers: {
      origin: base, cookie,
      "content-type": "application/json",
      "x-swarm-token": token,
      ...extraHeaders
    },
    body: JSON.stringify(body)
  });

  // Wrong Origin and proxied requests are rejected with 403
  assert.equal((await post("/api/screen", { name: "ada", cols: 80, rows: 24 }, { origin: "http://evil.test" })).status, 403);
  assert.equal((await post("/api/screen", { name: "ada", cols: 80, rows: 24 }, { "x-forwarded-for": "1.2.3.4" })).status, 403);
  assert.equal((await post("/api/screen", { name: "ada", cols: 80, rows: 24 }, { "x-swarm-token": "wrong" })).status, 403);

  // Start visit via POST /api/screen
  const started = await post("/api/screen", { name: "ada", cols: 80, rows: 24 });
  assert.equal(started.status, 200);
  const { id, ws: wsPath, token: wsToken1 } = await started.json();
  assert.ok(id && wsToken1);
  assert.equal(wsPath, `/api/screen/${id}`);

  // Security: token in URL query string is rejected (zero terminal bytes)
  const qReject = await connectWs({ port, path: `${wsPath}?token=${wsToken1}` });
  assert.equal(qReject.status, 400);
  assert.equal(qReject.output, "");
  qReject.close();

  // Security: wrong Origin on WS upgrade is rejected (403, zero terminal bytes)
  const oReject = await connectWs({ port, cookie, path: wsPath, headers: { Origin: "https://phone.example" } });
  assert.equal(oReject.status, 403);
  assert.equal(oReject.output, "");
  oReject.close();

  // Security: wrong token in first frame closes with 4003 and sends ZERO terminal bytes
  const badAuth = await connectWs({ port, cookie, path: wsPath });
  assert.equal(badAuth.status, 101);
  badAuth.sendText({ token: "bad-token" });
  await badAuth.waitFor(() => badAuth.closedCode !== null);
  assert.equal(badAuth.closedCode, 4003);
  assert.equal(badAuth.output, "");
  badAuth.close();

  // Authenticate with valid single-use first-frame token
  const accepted = once(server, "upgrade");
  const ws1 = await connectWs({ port, cookie, path: wsPath });
  const [, socket] = await accepted;
  assert.equal(ws1.status, 101);
  ws1.sendText({ token: wsToken1 });
  await ws1.waitFor(() => ws1.textFrames.some(f => JSON.parse(f).ready === true));
  await ws1.waitFor(() => ws1.output.includes("24 80"));

  // Second concurrent socket while ws1 is active is rejected with 409
  const dup = await connectWs({ port, cookie, path: wsPath });
  assert.equal(dup.status, 409);
  dup.close();

  // Type via binary frame -> echoed back
  ws1.sendBinary("hello-web\n");
  await ws1.waitFor(() => ws1.output.includes("ECHO:hello-web"));

  // Resize #1 via POST /api/size
  assert.equal((await post("/api/size", { id, cols: 110, rows: 35 })).status, 200);
  ws1.sendBinary("SIZE\n");
  await ws1.waitFor(() => ws1.output.includes("35 110"));

  // Resize #2 via POST /api/size
  assert.equal((await post("/api/size", { id, cols: 132, rows: 42 })).status, 200);
  ws1.sendBinary("SIZE\n");
  await ws1.waitFor(() => ws1.output.includes("42 132"));

  Object.defineProperty(socket, "writableLength", { value: 2 * 1024 * 1024 });
  ws1.sendBinary("stalled-reader\n");
  await ws1.waitFor(() => ws1.closedCode !== null || ws1.output.includes("stalled-reader"));
  assert.equal(ws1.closedCode, 1006);
  ws1.close();
  let reused = null;
  for (let i = 0; i < 30; i++) {
    reused = await connectWs({ port, cookie, path: wsPath });
    if (reused.status === 101) break;
    reused.close();
    await new Promise(r => setTimeout(r, 30));
  }
  assert.equal(reused.status, 101);
  reused.sendText({ token: wsToken1 });
  await reused.waitFor(() => reused.closedCode !== null);
  assert.equal(reused.closedCode, 4003);
  assert.equal(reused.output, "");
  reused.close();

  // Reissue invalidates prior unused token too
  hub.tx(() => hub.tables.session.set("ada", { shift: 3 }));
  assert.equal((await post("/api/size", { id, cols: 70, rows: 18 })).status, 404);
  assert.equal((await post("/api/screen", { id })).status, 404);
  hub.tx(() => hub.tables.session.set("ada", { shift: 2 }));
  const reissueA = await (await post("/api/screen", { id })).json();
  const reissueB = await (await post("/api/screen", { id })).json();
  assert.notEqual(reissueA.token, reissueB.token);

  const staleA = await connectWs({ port, cookie, path: wsPath });
  staleA.sendText({ token: reissueA.token });
  await staleA.waitFor(() => staleA.closedCode !== null);
  assert.equal(staleA.closedCode, 4003);
  staleA.close();

  const ws2 = await connectWs({ port, cookie, path: wsPath });
  ws2.sendText({ token: reissueB.token });
  await ws2.waitFor(() => ws2.textFrames.some(f => JSON.parse(f).ready === true));
  ws2.sendBinary("after-reconnect\n");
  await ws2.waitFor(() => ws2.output.includes("ECHO:after-reconnect"));

  // Close via DELETE /api/screen/:id -> verified process exit BEFORE back()
  const del = await fetch(base + wsPath, {
    method: "DELETE",
    headers: { origin: base, cookie, "x-swarm-token": token }
  });
  const delText = await del.text();
  assert.equal(del.status, 200, delText);
  assert.equal(events.filter(e => e.op === "back").length, 1);
  assert.equal(alive({ pid: registeredClaims[0].pid, group: registeredClaims[0].pgid, born: registeredClaims[0].born, boot: registeredClaims[0].boot }), false);
  ws2.close();
});

test("J8.2 remote (non-owner) server refuses all browser terminal routes and upgrades with zero terminal bytes", async t => {
  const { port } = await startScreenServer(t, { owner: false });
  const res = await fetch(`http://127.0.0.1:${port}/api/screen`, {
    method: "POST",
    headers: { host: "remote.test", origin: "https://remote.test", "content-type": "application/json" },
    body: JSON.stringify({ name: "ada", cols: 80, rows: 24 })
  });
  assert.equal(res.status, 404);
  const ws = await connectWs({ port, path: "/api/screen/any", headers: { Host: "remote.test", Origin: "https://remote.test" } });
  assert.equal(ws.status, 403);
  assert.equal(ws.output, "");
  ws.close();
});

test("S143 disconnect expiry does not extend on reissue, escalates SIGHUP -> SIGKILL against stubborn child, verifies !alive before back(), reports backlog gap, and disables cleanly when helper absent", async t => {
  const tmp = makeTemp(t);
  const ptyBin = compilePtyHelper(path.join(tmp, "swarm-pty"));

  // 1) Registration refusal aborts child before exec (marker file never created)
  const marker = path.join(tmp, "should-not-exist");
  await assert.rejects(openTerminal({
    binPath: ptyBin,
    argv: ["/bin/sh", "-c", `echo ran > "${marker}"`],
    cwd: tmp,
    onRegister: async () => ({ go: false })
  }), /refused/);
  assert.equal(fs.existsSync(marker), false);

  // 2) Stubborn process ignoring SIGHUP: 60s timeout (shortened to 260ms) -> SIGHUP -> 150ms escalation -> SIGKILL -> !alive -> back()
  let claim = null;
  let backedAt = null;
  let aliveAtBack = null;
  const { base, token, cookie } = await startScreenServer(t, {
    owner: true,
    screenOptions: {
      binPath: ptyBin,
      disconnectTimeoutMs: 260,
      escalationMs: 150,
      visitFn: async (_hub, { name }) => ({
        name, shift: 3,
        argv: ["/bin/sh", "-c", "trap '' HUP; sleep 30"],
        cwd: tmp, env: { PATH: process.env.PATH, HOME: tmp }
      }),
      registerFn: async (_hub, payload) => { claim = payload; return { go: true }; },
      backFn: async () => {
        aliveAtBack = alive({ pid: claim.pid, group: claim.pgid, born: claim.born, boot: claim.boot });
        backedAt = performance.now();
        return { ok: true };
      }
    }
  });
  const post = (p, body) => fetch(base + p, {
    method: "POST",
    headers: { origin: base, cookie, "content-type": "application/json", "x-swarm-token": token },
    body: JSON.stringify(body)
  });

  const s1 = await (await post("/api/screen", { name: "ben", cols: 80, rows: 24 })).json();
  // Reissue halfway through does NOT extend disconnect expiry
  await new Promise(r => setTimeout(r, 120));
  const r1 = await post("/api/screen", { id: s1.id });
  assert.equal(r1.status, 200);

  // Wait for expiry + SIGHUP + SIGKILL escalation + back()
  for (let i = 0; i < 60 && backedAt === null; i++) await new Promise(r => setTimeout(r, 50));
  assert.ok(backedAt !== null, "disconnect timeout triggered teardown and back()");
  assert.equal(aliveAtBack, false, "process group was verified dead BEFORE back() ran");

  // 3) Output backlog cap (> 512 bytes) reports { gap: true, dropped, redraw: true } on reconnect
  const burstServer = await startScreenServer(t, {
    owner: true,
    screenOptions: {
      binPath: ptyBin,
      maxBacklogBytes: 512,
      visitFn: async (_hub, { name }) => ({
        name, shift: 4,
        argv: [process.execPath, "-e", "process.stdout.write('X'.repeat(2048)); setTimeout(() => {}, 5000)"],
        cwd: tmp, env: { PATH: process.env.PATH, HOME: tmp }
      }),
      registerFn: async () => ({ go: true }),
      backFn: async () => ({ ok: true })
    }
  });
  const bStart = await (await fetch(burstServer.base + "/api/screen", {
    method: "POST",
    headers: { origin: burstServer.base, cookie: burstServer.cookie, "content-type": "application/json", "x-swarm-token": burstServer.token },
    body: JSON.stringify({ name: "cora", cols: 80, rows: 24 })
  })).json();
  await new Promise(r => setTimeout(r, 300));
  const wsGap = await connectWs({ port: burstServer.port, cookie: burstServer.cookie, path: bStart.ws });
  assert.equal(wsGap.status, 101);
  wsGap.sendText({ token: bStart.token });
  await wsGap.waitFor(() => wsGap.textFrames.length > 0);
  const readyMsg = JSON.parse(wsGap.textFrames[0]);
  assert.equal(readyMsg.ready, true);
  assert.equal(readyMsg.gap, true);
  assert.equal(readyMsg.redraw, true);
  assert.ok(readyMsg.dropped > 0);
  wsGap.close();

  // 4) Missing bin/swarm-pty disables ONLY browser PTY with CLI alternatives; /healthz stays 200
  const absentHome = path.join(tmp, "no-pty-home");
  assert.equal(findPtyHelper({ binPath: path.join(absentHome, "missing"), home: absentHome }), null);
  const noPtyServer = await startScreenServer(t, {
    owner: true,
    screenOptions: { binPath: path.join(absentHome, "missing"), home: absentHome }
  });
  const ptyRes = await fetch(noPtyServer.base + "/api/screen", {
    method: "POST",
    headers: { origin: noPtyServer.base, cookie: noPtyServer.cookie, "content-type": "application/json", "x-swarm-token": noPtyServer.token },
    body: JSON.stringify({ name: "ada", cols: 80, rows: 24 })
  });
  assert.equal(ptyRes.status, 503);
  const ptyErr = await ptyRes.json();
  assert.match(ptyErr.error, /swarm attach/);
  assert.equal((await fetch(noPtyServer.base + "/healthz")).status, 200);
});

test("S143 a build host without strip still produces an executable terminal helper", t => {
  const dir = makeTemp(t);
  fs.writeFileSync(path.join(dir, "cc"), '#!/bin/sh\nwhile [ "$1" != "-o" ]; do shift; done\nprintf "built" > "$2"\n', { mode: 0o755 });
  const original = process.env.PATH;
  process.env.PATH = dir;
  try {
    const helper = compilePtyHelper(path.join(dir, "swarm-pty"), { strip: true });
    assert.equal(fs.readFileSync(helper, "utf8"), "built");
    assert.equal(fs.statSync(helper).mode & 0o777, 0o755);
  } finally { process.env.PATH = original; }
});

test("J8.3 swarm top runs interactively inside real compiled bin/swarm-pty at 80x24, resizes to 140x40 and compact <80x24, and exits cleanly", async t => {
  const tmp = makeTemp(t);
  const ptyBin = compilePtyHelper(path.join(tmp, "swarm-pty"));
  const runner = path.join(tmp, "run-top.mjs");
  fs.writeFileSync(runner, `
    import { runTop } from ${JSON.stringify(path.join(CODE, "surface/top.mjs"))};
    const snap = {
      seq: 3, version: "0.1.2", machines: [{ name: "here" }],
      sessions: [{ name: "ada", state: "working", zone: "core", harness: "play", context: 50, step: "Running inside swarm-pty" }],
      tasks: [{ id: "T1", state: "doing", zone: "core", owner: "ada", title: "Verify PTY" }],
      messages: []
    };
    const top = await runTop({
      env: { NO_COLOR: "1" }, frameMs: 10,
      client: { read: async () => snap, async *follow() {}, close() {} }
    });
    await top.done;
  `);

  const term = await openTerminal({
    binPath: ptyBin,
    argv: [process.execPath, runner],
    cwd: tmp,
    cols: 80,
    rows: 24,
    env: { PATH: process.env.PATH, HOME: tmp, NO_COLOR: "1" }
  });
  t.after(() => term.killAndWaitExit({ escalationMs: 200 }).catch(() => {}));

  let out = "";
  term.stdout.on("data", d => { out += d.toString("utf8"); });
  for (let i = 0; i < 60 && !out.includes("Running inside swarm-pty"); i++) await new Promise(r => setTimeout(r, 40));
  assert.match(out, /Orbit Swarm/);
  assert.match(out, /Running inside swarm-pty/);

  // Resize below 80x24 -> compact mode
  out = "";
  term.resize(64, 18);
  for (let i = 0; i < 50 && !out.includes("Running inside swarm-pty"); i++) await new Promise(r => setTimeout(r, 40));
  assert.match(out, /Running inside swarm-pty/);
  assert.doesNotMatch(out, /of its context/);

  // Resize to 140x40 -> full 3-pane layout with context bar
  out = "";
  term.resize(140, 40);
  for (let i = 0; i < 50 && !out.includes("50% of its context"); i++) await new Promise(r => setTimeout(r, 40));
  assert.match(out, /50% of its context/);

  // Quit cleanly and restore normal screen buffer
  term.write("q");
  const report = await term.exited;
  assert.equal(report.exit, 0);
  assert.ok(out.includes("\x1b[?1049l"), "terminal left alternate screen cleanly");
});
