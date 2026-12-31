import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fileRef } from "../core/transfer.mjs";
import { versionHeader } from "../core/wire.mjs";
import pkg from "../package.json" with { type: "json" };

const chunk = 8 * 1024 * 1024;
const retryable = e => ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "ERR_STREAM_PREMATURE_CLOSE"].includes(e.code);
const error = (name, say, status) => Object.assign(Error(say), { error: name, status, say });
const lost = () => error("away", "the connection ended; check the result before another call", 503);
const escaped = name => encodeURIComponent(name);
function query(args) {
  const pairs = new URLSearchParams();
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === false) continue;
    for (const item of [value].flat()) pairs.append(key, item === true ? "1" : String(item));
  }
  return pairs.toString();
}

async function* frames(stream) {
  stream.setEncoding("utf8");
  let buffer = "";
  for await (const part of stream) {
    buffer += part;
    let end;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const payload = frame.match(/^data: *(.*)$/m)?.[1];
      if (payload) yield { type: frame.match(/^event: *(.*)$/m)?.[1], id: frame.match(/^id: *(.*)$/m)?.[1], data: JSON.parse(payload) };
    }
    if (buffer.length > 1024 * 1024) throw error("large", "the event is too large", 413);
  }
}

async function progress(stream, tell) {
  stream.setEncoding("utf8");
  let rest = "", answer;
  try {
    for await (const part of stream) {
      const lines = (rest + part).split("\n");
      rest = lines.pop();
      for (const line of lines) {
        const row = JSON.parse(line);
        if (row.done) answer = row.result;
        else tell(row);
      }
      if (rest.length > 1024 * 1024) throw error("large", "the output row is too long", 413);
    }
  } catch (e) { if (retryable(e)) throw lost(); throw e; }
  if (!stream.complete || rest || answer === undefined) throw lost();
  if (answer.error) throw Object.assign(Error(answer.say), answer);
  return Buffer.from(JSON.stringify(answer));
}

async function collect(stream) {
  const parts = [];
  for await (const data of stream) parts.push(data);
  if (!stream.complete) throw lost();
  return Buffer.concat(parts);
}

async function fail(res) {
  const data = (await collect(res)).toString();
  let result;
  try { result = JSON.parse(data); }
  catch { throw error(res.statusCode === 404 ? "missing" : "away", "the server refused this request", res.statusCode); }
  throw Object.assign(Error(result.say), result);
}

export async function connect({ door = process.env.SWARM_DOOR, endpoint, token, signal, timeout = 15000, schema = true } = {}) {
  const remote = endpoint && new URL(endpoint);
  if (remote ? door || !token || remote.protocol !== "https:" || remote.username || remote.password ||
      remote.pathname !== "/" || remote.search || remote.hash : !door || token) {
    throw error("auth", "use your assigned door or an authenticated HTTPS endpoint", 401);
  }
  const transport = remote ? await import("node:https") : http, agent = new transport.Agent({ keepAlive: true, maxFreeSockets: 4, maxSockets: 16 });
  const address = remote ? { hostname: remote.hostname, port: remote.port || 443 } : { socketPath: door };
  const abort = new AbortController();
  const signals = extra => AbortSignal.any([signal, extra, abort.signal].filter(Boolean));

  function send(path, { body, headers, method = "GET", signal, idle = timeout } = {}) {
    const settings = { ...address, agent, method, path, signal: signals(signal), headers: {
      ...headers, "Swarm-Version": versionHeader(client.table?.digest), ...(remote && { Authorization: "Bearer " + token }),
      ...(body && { "Content-Length": body.length })
    } };
    return new Promise((resolve, reject) => {
      const req = transport.request(settings, resolve);
      req.on("error", reject);
      req.setTimeout(idle, () => req.destroy(Object.assign(lost(), { code: "ETIMEDOUT" })));
      req.end(body);
    });
  }

  async function request(path, options = {}) {
    const deadline = Date.now() + (options.retryFor ?? timeout);
    const active = signals(options.signal);
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await send(path, options);
        if (response.statusCode >= 400 && !(response.statusCode === 404 && options.method === "HEAD")) return await fail(response);
        const bytes = options.tell && response.headers["content-type"]?.startsWith("application/x-ndjson")
          ? await progress(response, options.tell) : await collect(response);
        return { status: response.statusCode, headers: response.headers, bytes };
      } catch (e) {
        active.throwIfAborted();
        if (e.error && !retryable(e)) throw e;
        const wait = [0, 500, 1000, 2000, 4000][attempt];
        if (!retryable(e) || wait === undefined || Date.now() + wait >= deadline || options.method === "PATCH") throw lost();
        if (wait) await delay(wait, undefined, { signal: active });
      }
    }
  }

  const json = async (path, options) => JSON.parse((await request(path, options)).bytes);
  function post(path, call, options) {
    const body = Buffer.from(JSON.stringify(call));
    if (body.length > 1024 * 1024) throw error("large", "the complete call must fit in 1 MiB", 413);
    const headers = { "Content-Type": "application/json" };
    if (options.tell) headers.Accept = "application/x-ndjson";
    return json(path, { method: "POST", headers, body, tell: options.tell,
      signal: options.signal, idle: options.idle, retryFor: options.retryFor });
  }
  function key({ once, key }) { return once === undefined ? key ?? randomUUID() : "once:" + once; }

  let validator;
  const client = {
    version: pkg.version, signal: abort.signal,
    async refresh(signal) {
      const headers = validator ? { "If-None-Match": validator } : {};
      const result = await request(schema ? "/api/table?schema=1" : "/api/table", { headers, signal });
      client.window = result.headers["swarm-window"];
      client.task = result.headers["swarm-task"];
      const root = result.headers["swarm-workspace"];
      client.workspace = !remote && root ? Buffer.from(root, "base64url").toString("utf8") : undefined;
      if (result.status !== 304) {
        client.table = JSON.parse(result.bytes);
        validator = result.headers.etag;
      }
      return client.table;
    },
    rejected(name, code, signal) {
      // An older hub that ignores the form must still reject the non-object arguments.
      return post("/do/" + escaped(name), { key: randomUUID(), args: [], form: { rejected: code } }, { signal, retryFor: 0 });
    },
    do(name, args = {}, options = {}) {
      const { form, trace, as, dry, on, proof, cwd, secret } = options;
      return post("/do/" + escaped(name), { key: key(options), args, form, trace, as, dry, on, proof, cwd, secret }, options);
    },
    batch(calls, options = {}) {
      const { together, dry, form } = options;
      return post("/do", { key: key(options), calls, together, dry, form }, options);
    },
    read(name, args = {}, { signal } = {}) {
      return json("/api/" + escaped(name) + "?" + query(args), { signal });
    },
    async *all(name, args = {}, options) {
      let page = args.page;
      do {
        const reply = await client.read(name, { ...args, page }, options);
        yield* reply.rows;
        if (page && page === reply.page) throw error("state", "the page did not advance", 409);
        page = reply.page;
      } while (page);
    },
    async *follow({ limit, until, rows: patches = false, ...args } = {}, { signal } = {}) {
      const active = signals(signal);
      if (until != null) {
        const controller = new AbortController(), met = Symbol("condition met");
        const both = AbortSignal.any([active, controller.signal]);
        const timeout = 24 * 60 * 60;
        const wait = client.do("wait", { for: until, timeout }, { signal: both, idle: (timeout + 5) * 1000 }).then(
          answer => controller.abort(answer.met ? met : error("time", "the condition timed out", 504)),
          cause => controller.abort(cause)
        );
        try { yield* client.follow({ ...args, rows: patches, limit }, { signal: both }); }
        catch (cause) { if (both.reason !== met) throw cause; }
        finally { controller.abort(); await wait; }
        return;
      }
      let last, count = 0, failures = 0;
      while (!active.aborted) {
        const headers = last == null ? {} : { "Last-Event-ID": String(last) };
        try {
          const response = await send("/api/stream?" + query({ ...args, rows: patches ? 1 : 0 }), { headers, idle: 45000, signal: active });
          if (response.statusCode !== 200) await fail(response);
          for await (const { type, id, data } of frames(response)) {
            if (type === "beat") continue;
            if (type === "hello") { last ??= args.since ?? args.after ?? data.seq; continue; }
            if (patches) {
              if (type === "again") { yield { reset: true }; return; }
              if (type) continue;
              yield data;
              last = id ?? data.seq ?? last;
              failures = 0;
              if (limit && ++count >= limit) return;
              continue;
            }
            if (type === "again" && !data.history) throw error("state", "event history is no longer available", 409);
            const rows = type === "again"
              ? client.all("events", { ...args, since: last ?? args.since ?? args.after, through: data.history }, { signal: active })
              : data.events ?? [];
            for await (const row of rows) {
              if (last !== undefined && String(row.seq) === String(last)) continue;
              yield row;
              last = row.seq;
              failures = 0;
              if (limit && ++count >= limit) return;
            }
            if (id != null && id !== last) failures = 0;
            last = id ?? data.history ?? last;
          }
        } catch (e) {
          active.throwIfAborted();
          if (!retryable(e)) throw e;
        }
        if (failures++) await delay(Math.min(4000, 250 * failures), undefined, { signal: active });
      }
    },
    async file(ref, path = "", { signal } = {}) {
      if (!fileRef(ref)) throw error("missing", "no such file", 404);
      const url = "/file/" + ref + (path ? "/" + path.split("/").map(escaped).join("/") : "");
      const first = await request(url, { signal });
      if (first.status === 200) return first.bytes;
      const next = first.headers.location;
      if (first.status !== 302 || !/^\/file\/A\d+@\d+(?:\/[^?#]*)?$/.test(next)) throw error("missing", "no such file", 404);
      const version = await request(next, { signal });
      if (version.status !== 200) throw error("missing", "no such file", 404);
      return version.bytes;
    },
    async put(input, { signal } = {}) {
      const file = Buffer.isBuffer(input) ? null : await open(input, "r");
      try {
        const length = file ? (await file.stat()).size : input.length;
        const buffer = file && Buffer.allocUnsafe(Math.min(length, chunk));
        async function read(offset) {
          const size = Math.min(chunk, length - offset);
          if (!file) return input.subarray(offset, offset + size);
          const { bytesRead } = await file.read(buffer, 0, size, offset);
          if (bytesRead !== size) throw error("clash", "the file changed", 409);
          return buffer.subarray(0, size);
        }
        const hash = createHash("sha256");
        for (let i = 0; i < length; i += chunk) hash.update(await read(i));
        const digest = "sha256:" + hash.digest("hex"), path = "/object/" + digest;
        let retries = 0;
        for (;;) {
          const result = await request(path, { method: "HEAD", signal });
          if (result.status === 200) return digest;
          let offset = Number(result.headers["upload-offset"] ?? 0);
          do {
            if (!Number.isSafeInteger(offset) || offset < 0 || (length && offset >= length)) throw error("clash", "invalid upload offset", 409);
            const body = await read(offset), put = !offset && length <= chunk;
            const headers = put ? {} : { "Upload-Length": length, "Upload-Offset": offset };
            let reply;
            try { reply = await request(path, { method: put ? "PUT" : "PATCH", body, headers, signal }); }
            catch (e) {
              if (e.error !== "away" || ++retries > 5) throw e;
              break;
            }
            if (reply.status === 201 && offset + body.length === length) return digest;
            if (reply.status !== 204 || Number(reply.headers["upload-offset"]) !== offset + body.length) {
              throw error("clash", "the server did not accept the complete part", 409);
            }
            offset += body.length;
          } while (offset < length);
        }
      } finally { await file?.close(); }
    },
    async bridge(name, shift, input, output) {
      if (remote || !/^[a-zA-Z0-9_-]+$/.test(name) || !shift) throw error("auth", "use the assigned session door", 401);
      const req = http.request({ ...address, agent, method: "POST", path: "/mcp/" + name, signal: signals(),
        headers: { "Swarm-Shift": encodeURIComponent(shift), "Content-Type": "application/x-ndjson" } });
      req.flushHeaders();
      const [response] = await once(req, "response");
      if (response.statusCode !== 200) { req.end(); return fail(response); }
      input.pipe(req);
      try {
        for await (const chunk of response) if (!output.write(chunk)) await once(output, "drain", { signal: signals() });
      } finally {
        input.unpipe(req);
        req.destroy();
      }
    },
    close() { abort.abort(); agent.destroy(); },
    [Symbol.dispose]() { client.close(); }
  };
  try { await client.refresh(); return client; }
  catch (e) { client.close(); throw e; }
}
