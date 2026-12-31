import { problemOf } from "./answer.mjs";
import { scheduled } from "./frame.mjs";

export function deliveries(barrier) {
  let queue = [], sealing = false;
  const kick = () => scheduled(() => seal());
  async function seal() {
    sealing = true;
    const batch = queue;
    queue = [];
    try { await barrier(); }
    catch (error) { for (const message of batch) message.reject(error); return; }
    finally {
      sealing = false;
      if (queue.length) setTimeout(kick, 100);
    }
    for (const { valid, action, resolve, reject } of batch) {
      try {
        if (!valid()) throw Object.assign(Error("access changed"), { status: 403 });
        resolve(action());
      } catch (error) { reject(error); }
    }
  }
  return (valid, action) => new Promise((resolve, reject) => {
    if (!queue.length && !sealing) setTimeout(kick, 100);
    queue.push({ valid, action, resolve, reject });
  });
}

export function releaseMember(hub, valid, action) {
  const check = () => !hub.closing && !hub.live.pendingWipes && !hub.live.restarting && !hub.peer?.own?.recovery?.pending && valid();
  if (!hub.live.helm && !hub.ledger) {
    if (!check()) throw problemOf("right", "access changed");
    return action();
  }
  const release = hub.live.memberDelivery ??= deliveries(async () => {
    try { await hub.live.helm.barrier(); }
    catch { throw problemOf("away", "the leader cannot confirm this result"); }
  });
  return release(check, action);
}

export function missing(res) {
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end("nothing here");
}

// Shown in place. All go out in a sandbox without scripts or sources of their own, so a drawing (SVG) can do nothing here either.
const types = new Set(["text/plain", "text/markdown", "application/pdf", "application/json", "image/png", "image/jpeg",
  "image/gif", "image/webp", "image/avif", "image/svg+xml", "audio/mpeg", "audio/mp4", "audio/ogg", "video/mp4", "video/webm"]);

function range(value, size) {
  const parts = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!parts || !(parts[1] || parts[2])) return;
  const from = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]));
  const to = parts[1] && parts[2] ? Math.min(size, Number(parts[2]) + 1) : size;
  if (from < to) return { from, to };
}

export const fileRef = ref => typeof ref === "string" && /^(?:A\d+(?:@\d+)?|T\d+@[a-f0-9]{32})$/.test(ref);

function filePath(url) {
  const match = /^\/file\/([^/?#]+)(?:\/([^?#]+))?$/.exec(url);
  if (!match || !fileRef(match[1])) return;
  let names;
  try { names = match[2]?.split("/").map(decodeURIComponent) ?? []; }
  catch { return; }
  if (names.some(n => !n || n === "." || n === ".." || /[\/\\\x00-\x1f]/.test(n))) return;
  return { ref: match[1], path: names.join("/"), suffix: names.map(n => "/" + encodeURIComponent(n)).join("") };
}

async function file(req, res, source, send) {
  res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
  const target = filePath(req.url);
  if (!target || !["HEAD", "GET"].includes(req.method)) return missing(res);
  const item = await source.file(target.ref, target.path);
  if (!item) return send(() => missing(res));
  if (!target.ref.includes("@")) {
    return send(() => {
      res.writeHead(302, { Location: "/file/" + item.ref + target.suffix });
      res.end();
    });
  }
  const tag = '"' + item.digest + '"', size = item.bytes;
  const match = req.headers["if-none-match"]?.split(",").map(t => t.trim().replace(/^W\//, ""));
  if (match?.includes(tag) || match?.includes("*")) {
    return send(() => { res.writeHead(304, { ETag: tag }); res.end(); });
  }
  const partial = req.headers.range && (!req.headers["if-range"] || req.headers["if-range"] === tag);
  const part = partial ? range(req.headers.range, size) : { from: 0, to: size };
  if (!part) return send(() => { res.writeHead(416, { "Content-Range": "bytes */" + size }); res.end(); });
  const { from, to } = part;
  const headers = { ETag: tag, "Accept-Ranges": "bytes", "Content-Length": to - from };
  if (partial) headers["Content-Range"] = "bytes " + from + "-" + (to - 1) + "/" + size;
  if (types.has(item.type)) headers["Content-Type"] = item.type;
  else Object.assign(headers, { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment" });
  await send(() => res.writeHead(partial ? 206 : 200, headers));
  if (req.method === "GET" && size) {
    for await (const chunk of source.stream(item.digest, part)) {
      if (res.destroyed) return;
      await send(() => new Promise((resolve, reject) => res.write(chunk, error => error ? reject(error) : resolve())));
    }
  }
  res.end();
}

function integer(header) {
  if (!/^\d+$/.test(header)) return;
  const value = Number(header);
  if (Number.isSafeInteger(value)) return value;
}

async function object(req, res, source, send) {
  const key = /^\/object\/(sha256:[0-9a-f]{64})$/.exec(req.url)?.[1];
  if (!key || !["HEAD", "PUT", "PATCH"].includes(req.method)) return missing(res);
  const head = req.method === "HEAD", patch = req.method === "PATCH";
  let result;
  if (head) result = await source.head(key);
  else {
    const bytes = integer(req.headers["content-length"]);
    const offset = patch ? integer(req.headers["upload-offset"]) : undefined;
    const length = patch ? integer(req.headers["upload-length"]) : bytes;
    if (bytes === undefined || length === undefined || (patch && offset === undefined)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "usage", status: 400, say: "Supply the exact upload length and offset" }));
    }
    result = await source.upload(key, req, { length, offset, bytes });
  }
  return send(() => {
    if (!result) return missing(res);
    if (result.offset !== undefined) res.writeHead(204, { "Upload-Offset": result.offset });
    else res.writeHead(head ? 200 : 201, head ? { "Content-Length": result.bytes } : {});
    res.end();
  });
}

export function transfer(req, res, source, send) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return req.url.startsWith("/file/") ? file(req, res, source, send) : object(req, res, source, send);
}
