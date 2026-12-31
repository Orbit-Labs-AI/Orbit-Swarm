import { spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { request } from "node:http";
import { Duplex } from "node:stream";
import tls from "node:tls";
import { errors, problemOf, remoteProblem } from "./answer.mjs";
import { SOCKET } from "./paths.mjs";
import { tunnel } from "./websocket.mjs";
import { once } from "node:events";
import { connect, performServerHandshake } from "node:http2";
import { pipeline } from "node:stream/promises";

export function negotiate(local, remote, received, { clockWarn = 2, clockStop = 60 } = {}) {
  const version = remote.protocol;
  if (!Array.isArray(version) || version.length !== 2 || !version.every(n => Number.isSafeInteger(n) && n >= 0))
    throw problemOf("state", "The other machine sent an invalid protocol version.");
  if (version[0] !== local.protocol[0]) {
    const old = version[0] > local.protocol[0] ? local : remote;
    throw problemOf("state", "{old} runs {version}, too old for this line. Run swarm update there, then link again.",
      { old: old.hub, version: old.version ?? old.protocol.join(".") });
  }
  if (!remote.board || !remote.incarnation || !Number.isSafeInteger(remote.life) || remote.life < 1
    || local.board !== remote.board || local.incarnation !== remote.incarnation || local.life !== remote.life)
    throw problemOf("state", "Different board or generation. Recover the history before linking.");
  if (!Array.isArray(remote.capabilities)) throw Error("Invalid peer capabilities");
  const [t0, t1, t2] = remote.clock ?? [];
  if (t0 !== local.clock[0] || ![t0, t1, t2, received].every(Number.isSafeInteger) || t2 < t1 || received < t0)
    throw Error("Invalid peer clock exchange");
  const offset = ((t1 - t0) + (t2 - received)) / 2;
  return { protocol: [version[0], Math.min(local.protocol[1], version[1])],
    capabilities: local.capabilities.filter(x => remote.capabilities.includes(x)),
    offset, uncertainty: Math.max(0, received - t0 - (t2 - t1)) / 2,
    warn: Math.abs(offset) >= clockWarn * 1000, paused: Math.abs(offset) >= clockStop * 1000 };
}

// Read stream chunks via events rather than eos()/asyncIterator, avoiding premature-close errors on HTTP/2 streams that end before consumption.
async function* streamChunks(stream) {
  if (typeof stream?.on !== "function") {
    for await (const chunk of stream) yield chunk;
    return;
  }
  const queue = [];
  let ended = false, failed = null, wake = null;
  const signal = () => { if (wake) { const fn = wake; wake = null; fn(); } };
  const onData = chunk => {
    queue.push(chunk);
    if (queue.length >= 16) stream.pause?.();
    signal();
  };
  const onEnd = () => { ended = true; signal(); };
  const onError = err => { failed ??= err; signal(); };
  const onClose = () => {
    if (!ended && !stream.readableEnded) failed ??= Object.assign(Error("premature close"), { code: "ERR_STREAM_PREMATURE_CLOSE" });
    ended = true;
    signal();
  };
  if (stream.readableEnded) return;
  if (stream.destroyed || stream.readableAborted || stream.errored) {
    throw stream.errored ?? Object.assign(Error("premature close"), { code: "ERR_STREAM_PREMATURE_CLOSE" });
  }
  stream.on("data", onData);
  stream.once("end", onEnd);
  stream.once("error", onError);
  stream.once("close", onClose);
  if (stream.readableEnded) ended = true;
  else if (stream.destroyed || stream.readableAborted || stream.errored) {
    failed ??= stream.errored ?? Object.assign(Error("premature close"), { code: "ERR_STREAM_PREMATURE_CLOSE" });
    ended = true;
  }
  try {
    while (true) {
      if (queue.length) {
        const chunk = queue.shift();
        if (queue.length < 8) stream.resume?.();
        yield chunk;
        continue;
      }
      if (failed) throw failed;
      if (ended) return;
      await new Promise(resolve => { wake = resolve; });
    }
  } finally {
    stream.off("data", onData);
    stream.off("end", onEnd);
    stream.off("error", onError);
    stream.off("close", onClose);
  }
}

export async function* records(stream, max = 8 * 1024 * 1024) {
  let pending = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for await (const chunk of streamChunks(stream)) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop();
    if (pending.length > max) throw Error("Line too long");
    for (const raw of lines) {
      if (Buffer.byteLength(raw) > max) throw Error("Line too long");
      yield { raw, entry: JSON.parse(raw) };
    }
  }
  if (pending || decoder.decode()) throw Error("Incomplete line");
}

async function json(stream, limit = 8 * 1024 * 1024) {
  const parts = [];
  let size = 0;
  for await (const part of streamChunks(stream)) {
    if ((size += part.length) > limit) {
      stream.resume();
      throw Object.assign(Error("message too long"), { status: 413 });
    }
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString()); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw Error("expected a JSON message");
  }
}

// HTTP/2 requests begin at the client. One long POST carries a second session with the roles reversed.
export class Link {
  #sessions = [];
  #stop = new AbortController();
  #opening = Promise.withResolvers();
  ready = this.#opening.promise;
  #client;

  constructor(socket, { dial, hello, handle, closed, limit, uploads = false }) {
    this.socket = socket;
    this.closed = closed;
    const stop = error => this.close(error instanceof Error ? error : undefined);
    // Keep enough connection credit for calls while one file stream has stopped reading.
    const settings = { initialWindowSize: 1024 ** 2 };
    const session = s => {
      this.#sessions.push(s);
      const widen = () => { if (!s.destroyed) s.setLocalWindowSize(4 * settings.initialWindowSize); };
      if (s.connecting) s.once("connect", widen);
      else widen();
      return s.on("error", stop).once("close", stop);
    };
    const client = transport => session(connect("http://swarm", { settings, createConnection: () => transport }));
    const server = transport => session(performServerHandshake(transport, { settings })).on("stream", async (stream, headers) => {
      const path = headers[":path"];
      stream.on("error", error => stream.destroy(error));
      try {
        if (!dial && !this.#client && path === "/return") {
          this.remote = headers.swarm;
          stream.respond({ swarm: hello });
          outer.setTimeout(35000);
          this.#client = client(stream);
          this.#opening.resolve(this.remote);
          return;
        }
        if (!this.remote || !path) return this.close(new Error("missing identity"));
        if (headers[":method"] !== "POST" || !path.startsWith("/")) throw Error("expected a POST");
        const upload = headers["swarm-upload"];
        if (upload && (!uploads || path !== "/object" || upload.length > 8192)) throw Error("invalid upload");
        const body = upload ? JSON.parse(Buffer.from(upload, "base64url").toString()) : await json(stream, limit);
        const result = await handle(path.slice(1), body, this.remote, stream, upload ? stream : undefined);
        if (result === stream) return;
        if (result?.[Symbol.asyncIterator]) {
          for await (const part of result) {
            if (stream.destroyed) return;
            await new Promise((resolve, reject) => stream.write(part, error => error ? reject(error) : resolve()));
          }
          stream.end();
        } else stream.end(JSON.stringify(result ?? null));
      } catch (error) {
        if (stream.destroyed) return;
        if (stream.headersSent) return stream.destroy(error);
        // An error with a code of ours is an answer on every machine, not a defect on the way.
        const code = error.error ?? (Object.hasOwn(errors, error.code ?? "") ? error.code : undefined);
        stream.respond({ ":status": Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status
          : error instanceof SyntaxError ? 400 : errors[code]?.status ?? 500 });
        const body = error instanceof SyntaxError ? "expected JSON"
          : error.path ? `a file is not available at home (${error.code})`
          : code || error.code === "moved" ? {
            say: error.say ?? error.message,
            ...(code && { error: code }),
            ...(error.code && { code: error.code }),
            ...(error.case && { case: error.case }),
            ...(error.mode && { mode: error.mode }),
            ...(error.wait != null && { wait: error.wait }),
            ...(error.next && { next: error.next }),
            ...(error.moved && { moved: error.moved })
          } : error.message;
        stream.end(JSON.stringify(body ?? "remote error"));
      }
    });
    socket.on("error", stop).once("end", stop).once("close", stop);
    const outer = dial ? client(socket) : server(socket);
    let waiting = false;
    outer.setTimeout(10000, () => {
      if (!this.remote || !dial || waiting) return stop(new Error("no answer on the link"));
      waiting = true;
      outer.setTimeout(8000);
      outer.ping(error => {
        if (error) return stop(error);
        waiting = false;
        outer.setTimeout(15000);
      });
    });
    if (!dial) return;
    this.#client = outer;
    const back = this.#client.request({ ":method": "POST", ":path": "/return", swarm: hello });
    back.on("error", stop).once("response", headers => {
      this.remote = headers.swarm;
      outer.setTimeout(15000);
      server(back);
      this.#opening.resolve(this.remote);
    });
  }

  async stream(kind, arg, signal, source) {
    await this.ready;
    const body = JSON.stringify(arg);
    const stream = this.#client.request({ ":method": "POST", ":path": "/" + kind,
      ...(source && { "swarm-upload": Buffer.from(body).toString("base64url") }) }, { signal });
    stream.on("error", error => stream.destroy(error));
    const stopped = this.#stop.signal;
    const reply = once(stream, "response", { signal: signal ? AbortSignal.any([stopped, signal]) : stopped });
    if (source) pipeline(source, stream, { signal }).catch(error => stream.destroy(error));
    else stream.end(body);
    let headers;
    try { [headers] = await reply; }
    catch (error) {
      if (this.done) throw problemOf("away", "the member line is offline");
      if (signal?.reason?.name === "TimeoutError") {
        if (kind === "call" || kind === "do") throw problemOf("maybe", "the forwarded write timed out; check the result before retrying");
        throw problemOf("away", "the member line is offline");
      }
      throw error;
    }
    if (headers[":status"] !== 200) {
      let body;
      try { body = await json(stream); }
      catch {
        if (headers[":status"] === 503 || this.done || stream.destroyed || stream.aborted || stream.rstCode)
          throw problemOf("away", "the member line is offline");
        throw Object.assign(new Error("remote error"), { status: headers[":status"] });
      }
      if (body && typeof body === "object") {
        const known = remoteProblem(body, headers[":status"]);
        if (known) throw known;
        throw Object.assign(new Error(body.say ?? body.message ?? "remote error"), { status: headers[":status"], ...body });
      }
      throw Object.assign(new Error(body), { status: headers[":status"] });
    }
    return stream;
  }

  async request(kind, arg, timeout = kind === "call" || kind === "do" ? 20000 : 5000, source) {
    const stream = await this.stream(kind, arg, AbortSignal.timeout(timeout), source);
    try { return await json(stream); }
    catch (error) {
      if (this.done || stream.destroyed || stream.aborted || stream.rstCode)
        throw problemOf("away", "the member line is offline");
      throw error;
    }
  }

  close(error = new Error("link closed")) {
    if (this.done) return;
    this.done = true;
    this.#stop.abort(error);
    this.#opening.reject(error);
    for (const session of this.#sessions) session.destroy();
    this.socket.destroy();
    this.closed?.(error);
  }
}

// The only authentication here is a pre-paired certificate, never a CA or a claimed host name.
export const fingerprint = certificate => certificate?.fingerprint256.replaceAll(":", "").toLowerCase();
const options = ({ key, cert }) => ({
  key, cert, minVersion: "TLSv1.3", maxVersion: "TLSv1.3", ecdhCurve: "X25519MLKEM768", ALPNProtocols: ["h2"], rejectUnauthorized: false
});
// DER for the fixed, self-issued TLS identity. Node supplies the complete
// SubjectPublicKeyInfo and ECDSA signature, including their inner encodings.
function der(tag, ...parts) {
  const values = parts.map(p => Buffer.isBuffer(p) ? p : Buffer.from(p));
  const n = values.reduce((sum, b) => sum + b.length, 0);
  if (n > 65535) throw Error("Certificate field too long");
  const length = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), ...values]);
}

function validAt(date) {
  const time = date.toISOString().slice(0, 19).replace(/[-:T]/g, "") + "Z";
  return date.getUTCFullYear() < 2050 ? der(0x17, time.slice(2)) : der(0x18, time);
}

export function identity() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const subject = der(0x30, der(0x31, der(0x30, der(6, [0x55, 4, 3]), der(0x0c, "swarm"))));
  const algorithm = der(0x30, der(6, Buffer.from("2a8648ce3d040302", "hex")));
  const issued = new Date(), expires = new Date(issued);
  expires.setUTCFullYear(issued.getUTCFullYear() + 10);
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) || 1;
  const body = der(0x30, der(0xa0, der(2, [2])), der(2, serial), algorithm, subject,
    der(0x30, validAt(issued), validAt(expires)), subject, publicKey.export({ type: "spki", format: "der" }));
  const certificate = new X509Certificate(der(0x30, body, algorithm, der(3, [0], sign("sha256", body, privateKey))));
  const key = privateKey.export({ type: "pkcs8", format: "pem" });
  return { key, cert: certificate.toString(), pin: fingerprint(certificate) };
}

export function listener(own, accept) {
  return tls.createServer({ ...options(own), requestCert: true, handshakeTimeout: 8000 }, socket => {
    const pin = fingerprint(socket.getPeerX509Certificate());
    if (!pin || socket.alpnProtocol !== "h2") return socket.destroy();
    accept(socket, pin);
  });
}

export function lineAddress(address) {
  const url = URL.parse(address);
  if (!url?.hostname || url.username || url.password || url.hash || url.search ||
      !(url.protocol === "tls:" && url.port && !url.pathname || url.protocol === "wss:" && url.pathname === "/line"))
    throw problemOf("usage", "use tls://HOST:PORT or wss://HOST/line");
  return url;
}

export async function secure(own, address, pin, front) {
  if (!pin) throw problemOf("usage", "use --at HOST:PORT and the peer's certificate code");
  const url = lineAddress(address.includes("://") ? address : "tls://" + address);
  let socket;
  try {
    const destination = url.protocol === "wss:" ? { socket: await tunnel(url, front) }
      : { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port) };
    socket = tls.connect({ ...options(own), ...destination });
    socket.setTimeout(8000, () => socket.destroy(Object.assign(new Error("TLS handshake timed out"), { code: "ETIMEDOUT" })));
    await once(socket, "secureConnect");
  } catch (cause) {
    socket?.destroy();
    throw Object.assign(problemOf("away", "{address} does not answer: {why}", { address: url.host, why: cause.code ?? cause.message }), { cause });
  }
  socket.setTimeout(0);
  if (socket.alpnProtocol !== "h2" || fingerprint(socket.getPeerX509Certificate()) !== pin) {
    socket.destroy();
    throw problemOf("auth", "The peer certificate does not match. Check the code on that machine.");
  }
  return socket;
}

export function ssh(host, remote = "swarm") {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9@_.:-]*$/.test(host) || !/^[\w/.+-]+$/.test(remote)) throw new Error("use an SSH host and a path without spaces");
  const args = ["-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oUpdateHostKeys=no", "-oControlPath=none",
    "-oKexAlgorithms=mlkem768x25519-sha256", "-oConnectTimeout=8"];
  const child = spawn("ssh", [...args, "--", host, remote, "link", "serve"], { stdio: ["pipe", "pipe", "inherit"] });
  const socket = Duplex.from({ readable: child.stdout, writable: child.stdin });
  child.once("error", error => socket.destroy(error));
  child.once("exit", code => socket.destroy(code ? new Error("SSH failed; check the host and swarm link init there") : undefined));
  socket.once("close", () => child.kill());
  return socket;
}

export async function serve() {
  const req = request({ method: "CONNECT", path: "swarm", socketPath: SOCKET });
  const connected = once(req, "connect");
  req.end();
  const [reply, socket, head] = await connected;
  if (reply.statusCode !== 200) { socket.destroy(); throw new Error("run swarm link init on this machine"); }
  if (head.length) socket.unshift(head);
  // An SSH EOF ends this tunnel. A half-closed CONNECT socket could otherwise wait for the opposite EOF forever.
  const stop = new AbortController();
  for (const input of [process.stdin, socket]) input.once("end", () => stop.abort());
  try { await pipeline(process.stdin, socket, process.stdout, { signal: stop.signal }); }
  catch (error) { if (error.code !== "EPIPE" && !stop.signal.aborted) throw error; }
}
