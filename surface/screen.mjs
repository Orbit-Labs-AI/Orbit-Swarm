import { randomBytes, timingSafeEqual } from "node:crypto";
import { isAtHome } from "../core/browser.mjs";
import { createWsParser, encodeWsFrame, upgrade } from "../core/websocket.mjs";
import { back, register, visit } from "../modules/session/visit.mjs";
import { findPtyHelper, openTerminal, validateDimensions } from "../host/terminal.mjs";
import { detectPromptWait, looksLikePrompt, PROMPT_IDLE_MS } from "../modules/trouble/effort.mjs";

const failure = (status, message) => Object.assign(new Error(message), { status });

async function readBody(req, limit) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "")) throw failure(415, "send JSON");
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      throw failure(413, "request too large");
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function reply(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"
  });
  res.end(JSON.stringify(data));
}

function connection(socket, limit) {
  let closed = false;
  return {
    get closed() { return closed || socket.destroyed; },
    send(opcode, bytes) {
      if (closed || socket.destroyed) return false;
      if (socket.writableLength + bytes.length > limit) {
        socket.destroy();
        return false;
      }
      socket.write(encodeWsFrame(opcode, bytes));
      return true;
    },
    close(code, reason = "") {
      if (closed || socket.destroyed) return;
      closed = true;
      const word = Buffer.alloc(2);
      word.writeUInt16BE(code);
      socket.end(encodeWsFrame(8, Buffer.concat([word, Buffer.from(reason).subarray(0, 100)])));
    }
  };
}

function matches(payload, token) {
  if (!token) return false;
  let received;
  try { received = JSON.parse(payload.toString("utf8"))?.token; }
  catch { return false; }
  return typeof received === "string" && Buffer.byteLength(received) === token.length &&
    timingSafeEqual(Buffer.from(received), Buffer.from(token));
}

export async function watchPrompt(hub, rec, chunk) {
  const key = "prompt/" + rec.name + "/" + rec.shift;
  if (rec.prompt) hub.later(key);
  rec.prompt = null;
  if (rec.closing || !chunk) return;
  const lastLine = String(chunk).slice(-256).replace(/\x1b\[[\d;?]*[\x20-\x7e]/g, "").split(/[\n\r]/).at(-1);
  if (!looksLikePrompt(lastLine)) return;
  const token = rec.prompt = Symbol();
  const start = hub.clock.steady(), initial = await rec.terminal.cpu();
  if (initial == null || rec.prompt !== token) return;
  hub.later(key, PROMPT_IDLE_MS, async () => {
    const cpu = await rec.terminal.cpu();
    if (cpu == null || cpu < initial || rec.prompt !== token || rec.closing) return;
    const session = hub.tables.session.get(rec.name);
    if (session?.state !== "visited" || session.shift !== rec.shift) return;
    const waiting = detectPromptWait({ interactive: true, cpuMsDelta: cpu - initial, idleMs: hub.clock.steady() - start, lastLine });
    if (waiting) hub.modules.trouble.take(hub, { kind: "trouble.reported", by: "hub", zone: session.zone,
      class: "hang", code: "prompt.waits", ref: "session/" + rec.name, thing: "session/" + rec.name, level: 2,
      text: hub.setting("userLanguage") === "zh" ? "终端正在等待输入，请查看提示。" : "The terminal is waiting for input. Check the prompt." });
  });
}

export function createScreenBridge(hub, {
  authorizeOwner, binPath, home, visitFn = visit, registerFn = register, backFn = back,
  tokenTimeoutMs = 15_000, disconnectTimeoutMs = 60_000, escalationMs = 10_000,
  maxBacklogBytes = 2 * 1024 * 1024, monotonicNow = () => performance.now()
} = {}) {
  const visits = new Map(), connections = new Set();

  const PHONE_UA = /\b(?:iPhone|iPod|Android.*Mobile|Windows Phone|Mobile Safari)\b/i;
  function isPhoneRequest(req, caller) {
    return caller?.surface === "phone" || req.headers["sec-ch-ua-mobile"] === "?1" || PHONE_UA.test(req.headers["user-agent"] ?? "");
  }

  function owner(req) {
    if (isAtHome(req) && req.headers.origin === "http://" + req.headers.host) return authorizeOwner(req);
  }

  function current(id, caller) {
    const rec = visits.get(id);
    if (!caller || !rec || rec.closing || rec.caller.name !== caller.name) return;
    const session = hub.tables.session.get(rec.name);
    if (session?.state === "visited" && session.shift === rec.shift) return rec;
  }

  function issue(rec) {
    rec.token = randomBytes(24).toString("base64url");
    rec.expires = monotonicNow() + tokenTimeoutMs;
    return { id: rec.id, shift: rec.shift, ws: "/api/screen/" + rec.id, token: rec.token };
  }

  function teardown(rec, reason) {
    return rec.closing ??= (async () => {
      clearTimeout(rec.timer);
      await watchPrompt(hub, rec, null);
      rec.token = null;
      rec.ws?.close(1000, reason);
      await rec.terminal.killAndWaitExit({ escalationMs });
      await backFn(hub, { name: rec.name, shift: rec.shift }, rec.caller);
      visits.delete(rec.id);
      return { ok: true, id: rec.id, closed: true };
    })();
  }

  function finish(rec, reason) {
    if (!rec.closing) teardown(rec, reason).catch(error => hub.fault("closing a browser terminal", error));
  }

  function disconnected(rec) {
    if (rec.closing) return;
    rec.ws = null;
    rec.deadline = monotonicNow() + disconnectTimeoutMs;
    rec.timer = setTimeout(() => finish(rec, "disconnect timeout"), disconnectTimeoutMs).unref();
  }

  function buffer(rec, chunk) {
    rec.queue.push(chunk);
    rec.bytes += chunk.length;
    while (rec.bytes > maxBacklogBytes) {
      const dropped = rec.queue.shift().length;
      rec.bytes -= dropped;
      rec.dropped += dropped;
    }
  }

  async function start(body, caller) {
    const { id, name } = body;
    if (typeof id === "string" && !name) {
      const rec = current(id, caller);
      if (!rec) throw failure(404, "no such visit");
      if (rec.ws) throw failure(409, "visit already has an active socket");
      if (monotonicNow() >= rec.deadline) {
        await teardown(rec, "expired");
        throw failure(410, "visit expired");
      }
      // Issuing a new token never resets the deadline from the first disconnect.
      return issue(rec);
    }
    if (typeof name !== "string" || !name.trim()) throw failure(400, "session name is required");
    const size = validateDimensions(body.cols ?? 80, body.rows ?? 24);
    const helper = findPtyHelper({ binPath, home });
    if (!helper) throw failure(503, `browser terminal unavailable: bin/swarm-pty is absent; use 'swarm attach ${name}' or 'swarm top' instead`);
    const { argv, cwd, env, shift } = await visitFn(hub, { name, now: !!body.now, via: "web" }, caller);
    let terminal;
    try {
      terminal = await openTerminal({
        argv, cwd, env, ...size, binPath: helper, escalationMs,
        onRegister: claim => registerFn(hub, { name, shift, ...claim }, caller)
      });
    } catch (error) {
      await backFn(hub, { name, shift }, caller);
      throw error;
    }
    const rec = {
      id: randomBytes(12).toString("base64url"), name, shift, caller, terminal,
      queue: [], bytes: 0, dropped: 0
    };
    visits.set(rec.id, rec);
    disconnected(rec);
    terminal.stdout.on("data", chunk => {
      watchPrompt(hub, rec, chunk).catch(error => hub.fault("checking a terminal prompt", error));
      if (!rec.ws?.send(2, chunk)) buffer(rec, chunk);
    });
    terminal.exited.then(() => finish(rec, "process exited"));
    return issue(rec);
  }

  async function handleRequest(req, res) {
    const path = new URL(req.url, "http://board").pathname;
    const del = req.method === "DELETE" && /^\/api\/screen\/([\w-]+)$/.exec(path);
    const resize = path === "/api/size";
    if (!del && (req.method !== "POST" || !resize && path !== "/api/screen")) return false;
    try {
      const caller = owner(req);
      if (!caller) throw failure(403, "local owner loopback access only");
      if (!del && isPhoneRequest(req, caller)) throw failure(403, "native terminal cannot be opened on a phone");
      const body = del ? { id: del[1] } : await readBody(req, resize ? 4096 : 16_384);
      if (!del && !resize) reply(res, 200, await start(body, caller));
      else {
        const rec = current(body.id, caller);
        if (!rec) throw failure(404, "no such visit");
        if (del) reply(res, 200, await teardown(rec, "closed by owner"));
        else {
          const { cols, rows } = validateDimensions(body.cols, body.rows);
          rec.terminal.resize(cols, rows);
          reply(res, 200, { ok: true, id: rec.id, cols, rows });
        }
      }
    } catch (error) { reply(res, error.status ?? 400, { error: error.message }); }
    return true;
  }

  function handleUpgrade(req, socket, head) {
    const url = new URL(req.url, "http://board");
    const match = /^\/api\/screen\/([\w-]+)$/.exec(url.pathname);
    if (!match) return false;
    const reject = status => {
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
      return true;
    };
    if (url.searchParams.has("token")) return reject("400 Bad Request");
    const caller = owner(req);
    if (isPhoneRequest(req, caller)) return reject("403 Forbidden");
    const rec = current(match[1], caller);
    if (!rec) return reject("403 Forbidden");
    if (rec.ws) return reject("409 Conflict");
    if (!upgrade(req, socket)) return true;
    const ws = connection(socket, maxBacklogBytes);
    connections.add(ws);
    const timer = setTimeout(() => ws.close(4001, "authentication timeout"), tokenTimeoutMs).unref();
    const authenticate = payload => {
      const now = monotonicNow();
      if (rec.ws || !current(rec.id, caller) || now >= rec.deadline || now >= rec.expires || !matches(payload, rec.token)) {
        return ws.close(4003, "invalid or expired token");
      }
      rec.token = null;
      rec.ws = ws;
      clearTimeout(timer);
      clearTimeout(rec.timer);
      const gap = rec.dropped ? { gap: true, dropped: rec.dropped, redraw: true } : {};
      ws.send(1, Buffer.from(JSON.stringify({ ready: true, ...gap })));
      if (rec.bytes && !ws.send(2, Buffer.concat(rec.queue, rec.bytes))) return;
      rec.queue = [];
      rec.bytes = rec.dropped = 0;
      if (gap.redraw) rec.terminal.resize(rec.terminal.cols, rec.terminal.rows);
    };
    const parser = createWsParser({
      onProtocolError: () => ws.close(1002, "protocol error"),
      onFrame({ opcode, payload }) {
        if (ws.closed) return;
        if (opcode === 8) return ws.close(1000);
        if (opcode === 9) return ws.send(10, payload);
        if (opcode === 10) return;
        if (rec.ws !== ws) return opcode === 1 ? authenticate(payload) : ws.close(4003, "expected auth frame");
        if (opcode !== 2) return ws.close(1003, "binary input only");
        if (rec.prompt) void watchPrompt(hub, rec, null);
        rec.terminal.write(payload);
      }
    });
    const leave = () => {
      clearTimeout(timer);
      connections.delete(ws);
      if (rec.ws === ws) disconnected(rec);
    };
    socket.on("data", parser);
    socket.once("end", () => { leave(); socket.end(); });
    socket.once("close", leave);
    socket.once("error", () => socket.destroy());
    if (head.length) parser(head);
    return true;
  }

  async function close() {
    for (const ws of connections) ws.close(1001, "server shutting down");
    const results = await Promise.allSettled(Array.from(visits.values(), rec => teardown(rec, "server shutting down")));
    for (const result of results) if (result.status === "rejected") hub.fault("closing a browser terminal", result.reason);
  }

  return { handleRequest, handleUpgrade, close };
}
