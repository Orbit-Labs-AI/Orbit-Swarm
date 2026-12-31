import { hash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { delivery, routes, snapshot } from "./requests.mjs";
import { access, local } from "./rights.mjs";
import { SOON } from "./stream.mjs";
import { webDoor } from "./door.mjs";
import { admit, isAtHome, pageVisit } from "./browser.mjs";
import { language } from "./guard-words.mjs";
import { missing } from "./transfer.mjs";

export function handler(hub) { return routes(hub, HEADERS); }

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const brotli = promisify(zlib.brotliCompress), QUICK = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }, SMALL = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } }; // one step more takes six times as long for 7 %, and the first visit waits for it
const HEADERS = {
  "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
};

/** The files of the page under an address that carries their version, so that a browser keeps them for good and never mixes two versions. */
export class Program {
  #files = new Map();
  constructor(folder) {
    this.folder = folder;
    const seen = [];
    const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, e.name); if (e.isDirectory()) walk(file); else if (TYPES[path.extname(e.name)]) seen.push(file); } };
    walk(folder);
    for (const file of seen.sort()) {
      const rel = "/" + path.relative(folder, file);
      let body = fs.readFileSync(file);
      if (rel.endsWith(".js")) {
        const text = body.toString("utf8");
        if (text.includes("../core/refusals.mjs")) body = Buffer.from(text.replaceAll("../core/refusals.mjs", "./refusals.js"));
      }
      this.#files.set(rel, { type: TYPES[path.extname(file)], body });
    }
    if (this.#files.has("/hub-words.js")) {
      this.#files.set("/refusals.js", { type: TYPES[".js"], body: fs.readFileSync(new URL("./refusals.mjs", import.meta.url)) });
    }
    this.version = hash("sha256", [...this.#files].map(([name, { body }]) => name + hash("sha256", body, "hex")).join("\n"), "hex").slice(0, 12);
    const named = end => [...this.#files.keys()].filter(name => name.endsWith(end));
    this.scripts = this.reach("/app.js");
    // What a script asks for only when it needs it, with import(), is a part of its own: all that it needs beyond the first scripts.
    this.parts = Object.fromEntries(this.scripts.flatMap(name => [...this.#files.get(name).body.toString().matchAll(/\bimport\("\.(\/[\w-]+\.js)"\)/g)].map(([, part]) => [part.slice(1, -3), this.reach(part).filter(one => !this.scripts.includes(one))])));
    const place = name => ["/type.css", "/style.css"].indexOf(name) + 1 || 3; // letters and distances, then the common rules, then what a module adds; a terminal and the door bring their own
    this.styles = named(".css").filter(name => !["/xterm.css", "/door.css"].includes(name)).sort((a, b) => place(a) - place(b) || a.localeCompare(b));
  }
  /** A script and all that it imports, however far. What it asks for only when it needs it, with import(), isn't among them. */
  reach(name, found = new Set()) {
    if (this.#files.has(name) && !found.has(name)) {
      found.add(name);
      for (const [, next] of this.#files.get(name).body.toString().matchAll(/^(?:import|export)\b[^"'();]*["']\.(\/[\w-]+\.js)["']/gm)) this.reach(next, found);
    }
    return [...found];
  }
  /** What the page needs before anybody has opened anything: what its first lines name, the first scripts, and how all of it looks. The worker keeps it for a visit without a line. */
  get first() {
    const named = this.#files.get("/index.html").body.toString().matchAll(/"\/w\/\{\{version\}\}(\/[^"]+)"/g);
    return [...new Set(["/shell.html", ...[...named].map(([, name]) => name), ...this.scripts, ...this.styles])].map(name => `/w/${this.version}${name}`);
  }
  get staticAllowlist() {
    const out = [`/w/${this.version}/shell.html`];
    for (const name of this.#files.keys()) {
      if (name === "/index.html" || name === "/sw.js" || name === "/manifest.webmanifest") continue;
      out.push(`/w/${this.version}${name}`);
    }
    return out;
  }
  async get(name) {
    const file = this.#files.get(name);
    if (file && !file.br && !name.endsWith(".woff2")) file.br = await brotli(file.body, SMALL);
    return file;
  }
}

export { isAtHome };

/** Strangers get as much as a reader needs, and nobody can take all of it. A first visit brings some 160 files of the page itself, so they have a budget of their own: several people may stand behind one address. */
export function limiter({ perTen = 240, filesPerTen = 2000, totalPerTen = 6000, streams = 6, all = 300 } = {}) {
  const seen = new Map(), open = new Map();
  let tick = 0, total = 0, requests = 0;
  return {
    allows(address, isFile = false) {
      const now = Math.floor(Date.now() / 10_000);
      if (now !== tick) { seen.clear(); tick = now; requests = 0; }
      if (requests >= totalPerTen) return false;
      const key = (isFile ? "file/" : "") + address, n = (seen.get(key) ?? 0) + 1;
      if (n > (isFile ? filesPerTen : perTen)) return false;
      seen.set(key, n);
      requests++;
      return true;
    },
    // A phone that comes back begins a new line while the way to the hub still holds its old one, sometimes for minutes: that one ends here, or the third return would be refused.
    stream(address, response, device, tab) {
      const key = device ? "device/" + device : "visitor/" + address, own = open.get(key) ?? new Map();
      const drop = line => {
        if (!own.delete(line)) return;
        total--;
        if (!own.size) open.delete(key);
      };
      for (const [line, from] of own) if (tab && from === tab) { drop(line); line.destroy(); }
      if (own.size >= (device ? 2 : streams) || total >= all) return false;
      open.set(key, own.set(response, tab));
      total++;
      response.once("close", () => drop(response));
      return true;
    }
  };
}

export function recordFlood(hub, peer, path = "/", now = hub.now()) {
  if (!hub || hub.closing || hub.store?.readOnly || hub.rest) return null;
  const key = String(peer ?? "unknown");
  const floods = hub.live.floods ??= new Map();
  let state = floods.get(key);
  if (!state || now - state.lastSeen > 600_000) {
    state = { firstAt: now, lastSeen: now, lastEmitAt: -Infinity, count: 0 };
    floods.set(key, state);
  }
  state.lastSeen = now;
  state.count++;
  const sustainedMs = now - state.firstAt;
  const escalated = sustainedMs >= 600_000;
  if (now - state.lastEmitAt < 60_000 && !(escalated && !state.escalated)) return null;
  state.lastEmitAt = now;
  if (escalated) state.escalated = true;
  try {
    return hub.emit("access.flood", {
      ref: "device/" + key, by: "hub", level: escalated ? 3 : 2,
      class: "access", code: "flood", thing: "device/" + key,
      text: `Request rate from ${key} exceeded protection limits (${state.count} blocked).`,
      data: { peer: key, path, count: state.count, sustainedMs, code: "flood" }
    });
  } catch { return null; }
}

export function pageServer(hub, { program, owner, host, pages = owner, guests = false, screenOptions }) {
  const external = !owner;
  const route = handler(hub), limit = limiter(), active = new Set();
  if (owner) hub.live.browser = { get readers() { return active.size; }, get port() { return server.address()?.port; } };

  const authorized = new WeakMap();
  async function verify(req) {
    try {
      const who = await admit(hub, req);
      if (who.csrf && access(hub, who).all) authorized.set(req, who);
    } catch (error) {
      if (![401, 403].includes(error.status)) hub.fault("authorizing a terminal", error);
    }
  }
  const screen = owner && hub.modules.surface ? hub.modules.surface.createScreenBridge(hub, {
    ...screenOptions, owner: true, authorizeOwner: req => authorized.get(req)
  }) : null;
  if (screen) hub.live.screen = screen;
  /** The page around its first picture, in two halves: the frame, which holds nothing of the board, and the end. */
  async function html() {
    const { body } = await program.get("/index.html");
    return body.toString().replaceAll("{{version}}", program.version)
      .replace("{{language}}", language(hub) === "zh" ? "zh-CN" : "en")
      .replace("{{styles}}", program.styles.map(name => '<link rel="stylesheet" href="/w/' + program.version + name + '">').join(""))
      .replace("{{parts}}", JSON.stringify(program.parts, (_, one) => Array.isArray(one) ? one.map(name => name.slice(1, -3)) : one))
      .replace("{{preload}}", program.scripts.map(name => '<link rel="modulepreload" href="/w/' + program.version + name + '">').join(""))
      .split("{{boot}}");
  }

  const assets = new Set(program.staticAllowlist);
  async function page(request, response, caller) {
    const url = new URL(request.url, "http://swarm"), path = url.pathname;
    const answer = async (status, type, body, headers = {}, release = action => action()) => {
      let out = Buffer.isBuffer(body) ? body : Buffer.from(body);
      const head = { ...HEADERS, "Content-Type": type, "Cache-Control": "no-store", ...headers };
      if (out.length > 1200 && !head["Content-Encoding"] && /\bbr\b/.test(request.headers["accept-encoding"] ?? "") && !/woff2|png/.test(type)) {
        out = await brotli(out, QUICK);
        head["Content-Encoding"] = "br";
        head.Vary = "Accept-Encoding";
      }
      head["Content-Length"] = out.length;
      await release(() => {
        response.writeHead(status, head);
        response.end(request.method === "HEAD" ? undefined : out);
      });
    };
    if (path.startsWith("/w/")) {
      const [, , version, ...rest] = path.split("/");
      const file = await program.get("/" + rest.join("/"));
      if (!file) return missing(response);
      const packed = file.br && /\bbr\b/.test(request.headers["accept-encoding"] ?? "");
      return answer(200, file.type, packed ? file.br : file.body, {
        "Cache-Control": version === program.version ? "public, max-age=31536000, immutable" : "no-store",
        Vary: "Accept-Encoding", ...(packed && { "Content-Encoding": "br" })
      });
    }
    const { zone, machine, period, as } = Object.fromEntries(url.searchParams);
    const viewer = as ? { ...caller, as } : caller;
    const release = delivery(hub, hub.live.memberClient ? caller : viewer, response), [frame, end] = await html(), pack = /\bbr\b/.test(request.headers["accept-encoding"] ?? "") ? zlib.createBrotliCompress(QUICK) : undefined;
    response.writeHead(200, { ...HEADERS, "Content-Type": TYPES[".html"], "Cache-Control": "no-store", ...(pack && { "Content-Encoding": "br", Vary: "Accept-Encoding" }) });
    if (request.method === "HEAD") return response.end();
    pack?.pipe(response);
    const out = pack ?? response, finish = first => out.end(first.replaceAll("<", "\\u003c") + end);
    // A large board takes a moment for its first picture. The frame goes out before that begins, so that it stands at once and the browser sends for the scripts meanwhile.
    out.write(frame);
    if (pack) await new Promise(done => pack.flush(done));
    await new Promise(setImmediate);
    try {
      const first = JSON.stringify(await snapshot(hub, viewer, { zone, machine, period }));
      if (viewer.csrf && !hub.live.memberClient) pageVisit(hub, viewer, response);
      await release(() => finish(first));
    } catch (error) {
      hub.log("initial board snapshot failed; the page will retry:", error);
      if (!out.writableEnded) finish("null");
    }
  }

  const browser = webDoor(hub, (req, res, caller) => {
    if (req.url.split("?")[0] === "/api/stream") {
      // two for a device that comes from outside; at home as many windows as a browser has lines for
      const tab = new URL(req.url, "http://swarm").searchParams.get("tab");
      if (!limit.stream(req.visitor ?? req.socket.remoteAddress, res, external ? caller.end ?? caller.page : undefined, tab)) {
        recordFlood(hub, req.visitor ?? req.socket.remoteAddress, "/api/stream");
        return res.writeHead(429).end();
      }
      active.add(res);
      res.once("close", () => active.delete(res));
    }
    return route(req, res, { ...caller, external, pageVersion: program.version });
  }, { external, host, pages, guests, program, page });

  const server = http.createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    if (external && !limit.allows(req.visitor ?? req.socket.remoteAddress, assets.has(path))) {
      recordFlood(hub, req.visitor ?? req.socket.remoteAddress, path);
      return res.writeHead(429).end();
    }
    if (external ? !host || req.headers.host?.toLowerCase() !== host.toLowerCase() : !isAtHome(req)) {
      return external ? missing(res) : res.writeHead(403).end();
    }
    if (/^\/api\/(?:screen(?:\/|$)|size$)/.test(path)) {
      if (!screen) return missing(res);
      await verify(req);
      if (await screen.handleRequest(req, res)) return;
    }
    const asset = pages && (req.method === "GET" || req.method === "HEAD");
    if (asset && path === "/w/" + program.version + "/shell.html") {
      const shell = (await html()).join("null");
      return res.writeHead(200, { ...HEADERS, "Content-Type": TYPES[".html"], "Cache-Control": "public, max-age=31536000, immutable" }).end(shell);
    }
    if (asset && assets.has(path)) {
      return page(req, res);
    }
    if (asset && ["/sw.js", "/manifest.webmanifest"].includes(path)) {
      const file = await program.get(path);
      if (!file) return missing(res);
      const body = file.body.toString("utf8").replaceAll("{{version}}", program.version)
        .replace('"{{allowlist}}"', () => JSON.stringify(program.staticAllowlist)).replace('"{{first}}"', () => JSON.stringify(program.first));
      return res.writeHead(200, { ...HEADERS, "Content-Type": file.type, "Cache-Control": path === "/sw.js" ? "no-store" : "no-cache" }).end(body); // a proxy keeps every .js that may be kept, and an old worker with it
    }
    const key = req.method + " " + path;
    const declared = Object.values(hub.modules).find(m => m.routes?.[key])?.routes[key];
    if (path === "/healthz" || declared?.raw) return route(req, res);
    if (req.method === "POST" && !declared && !/^\/(?:enter$|logout$|do(?:$|\/)|api\/|mcp\/|object\/)/.test(path)) return missing(res);
    if (req.headers["sec-fetch-site"] === "cross-site" && req.method !== "GET") return res.writeHead(403).end();
    return browser(req, res);
  });
  server.keepAliveTimeout = 65000;
  server.on("upgrade", async (request, socket, head) => {
    if (screen) await verify(request);
    if (screen?.handleUpgrade(request, socket, head)) return;
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  });
  const shut = async () => {
    await screen?.close();
    for (const res of active) if (!res.writableEnded) res.end(res.headersSent ? SOON : undefined);
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  };
  return { server, screen, shut };
}

export function commandServer(hub) {
  const route = handler(hub);
  return http.createServer((request, response) => route(request, response, local))
    .on("connect", (request, socket, head) => {
      if (request.url !== "swarm" || head.length || !hub.peer) return socket.destroy();
      socket.write("HTTP/1.1 200 OK\r\n\r\n");
      hub.peer.accept(socket);
    });
}
