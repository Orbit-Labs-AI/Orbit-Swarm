import "./home.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import { test } from "node:test";
import { signIn } from "./login.mjs";
import { pageServer, Program } from "../core/http.mjs";
import { WEB } from "../core/paths.mjs";
import { lineFor } from "../modules/board.mjs";
import { kernel } from "./kernel.mjs";

async function startPage(t) {
  const hub = kernel(t);
  hub.tables.zone.add({ id: "core", title: "Private Core Zone", opened: hub.now() });
  hub.emit("note", { zone: "core", text: "SECRET_BOARD_PAYLOAD_999" });
  const program = new Program(WEB);
  const { server, shut } = pageServer(hub, { program, owner: true, line: lineFor });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { await shut(); });
  const port = server.address().port;
  const base = "http://127.0.0.1:" + port;
  const cookie = await signIn(hub, base);
  return { hub, program, port, base, cookie, shut };
}

test("the frame of the page goes out before its first picture is put together, holds nothing of the board, and stands also when no picture comes", async t => {
  const { hub, base, cookie } = await startPage(t), steps = [], { write } = http.ServerResponse.prototype, boot = hub.reads.get("boot"), { run } = boot;
  t.mock.method(http.ServerResponse.prototype, "write", function(chunk, ...rest) { if (String(chunk).includes('<nav class="rail">')) steps.push(String(chunk)); return write.call(this, chunk, ...rest); });
  t.after(() => { boot.run = run; });
  boot.run = (...args) => { steps.push("picture"); return run(...args); };
  const page = (encoding) => new Promise((done, wrong) => http.get(base + "/", { headers: { cookie, "accept-encoding": encoding } }, async res => { try { const parts = await Array.fromAsync(res); done({ status: res.statusCode, encoding: res.headers["content-encoding"], body: Buffer.concat(parts) }); } catch (error) { wrong(error); } }).on("error", wrong));
  const plain = await page("identity");
  assert.equal(steps.length, 2);
  assert.match(steps[0], /<div class="pane">/);
  assert.doesNotMatch(steps[0], /Private Core Zone|SECRET_BOARD_PAYLOAD_999|answerToken/);
  assert.equal(steps[1], "picture");
  assert.match(plain.body.toString(), /id="boot">\{.*Private Core Zone.*<\/script>\s*<script type="module"/s);
  const packed = await page("br");
  assert.equal(packed.encoding, "br");
  assert.match(zlib.brotliDecompressSync(packed.body).toString(), /Private Core Zone.*<\/html>\s*$/s);
  t.mock.method(hub, "log", () => {});
  boot.run = () => { throw new Error("the database is busy"); };
  const bare = await page("identity");
  assert.equal(bare.status, 200);
  assert.match(bare.body.toString(), /<nav class="rail">.*id="boot">null<\/script>.*<\/html>\s*$/s);
});

test("J8 PWA manifest, the gold O on transparent ground at 192 and 512, empty-boot immutable shell.html, and a /sw.js that nobody keeps", async t => {
  const { program, base, cookie } = await startPage(t);

  for (const path of ["/manifest.webmanifest", "/sw.js", "/w/" + program.version + "/shell.html"]) {
    const head = await fetch(base + path, { method: "HEAD" });
    assert.equal(head.status, 200, path);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    assert.match(head.headers.get("cache-control"), path.endsWith("html") ? /immutable/ : path === "/sw.js" ? /no-store/ : /no-cache/);
  }

  // 1. /manifest.webmanifest
  const mfRes = await fetch(base + "/manifest.webmanifest");
  assert.equal(mfRes.status, 200);
  assert.match(mfRes.headers.get("content-type"), /application\/manifest\+json/);
  assert.equal(mfRes.headers.get("cache-control"), "no-cache");
  assert.match(mfRes.headers.get("content-security-policy"), /manifest-src 'self'/);
  assert.match(mfRes.headers.get("content-security-policy"), /worker-src 'self'/);
  const mf = await mfRes.json();
  assert.equal(mf.name, "Swarm");
  assert.equal(mf.display, "standalone");
  assert.equal(mf.start_url, "/");
  assert.ok(mf.icons.some(i => i.src.endsWith("/mark.svg") && i.type === "image/svg+xml"));
  assert.ok(mf.icons.some(i => i.sizes === "192x192" && i.type === "image/png"));
  assert.ok(mf.icons.some(i => i.sizes === "512x512" && i.purpose === "any"));
  assert.ok(mf.icons.every(i => i.purpose === "any"), "no tile");

  // Every manifest icon resolves 200 immutable with exact PNG/SVG headers and pixel sizes
  for (const icon of mf.icons) {
    const r = await fetch(base + icon.src);
    assert.equal(r.status, 200, icon.src);
    assert.match(r.headers.get("cache-control"), /immutable/);
    const buf = Buffer.from(await r.arrayBuffer());
    if (icon.type === "image/png") {
      assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      const [ew, eh] = icon.sizes.split("x").map(Number);
      assert.equal(buf.readUInt32BE(16), ew);
      assert.equal(buf.readUInt32BE(20), eh);
      assert.equal(buf[25], 6, "with transparency");
    } else {
      assert.match(buf.toString("utf8"), /<svg /);
    }
  }

  for (const path of ["/app.js", "/type.css", "/fonts/funnel.woff2"]) {
    const res = await fetch(base + "/w/" + program.version + path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("cache-control"), /immutable/);
    await res.body.cancel();
  }
  for (const path of ["/api/boot", "/w/old/app.js", "/w/" + program.version + "/index.html"]) {
    const res = await fetch(base + path);
    assert.ok([401, 404].includes(res.status), path);
    await res.body.cancel();
  }

  // 2. GET / carries live boot payload and no-store; links manifest and light/dark theme-color
  const homeRes = await fetch(base + "/", { headers: { cookie } });
  assert.equal(homeRes.status, 200);
  assert.equal(homeRes.headers.get("cache-control"), "no-store");
  const homeHtml = await homeRes.text();
  assert.match(homeHtml, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(homeHtml, /name="theme-color" media="\(prefers-color-scheme: light\)"/);
  assert.match(homeHtml, /name="theme-color" media="\(prefers-color-scheme: dark\)"/);
  assert.match(homeHtml, /Private Core Zone/);

  // 3. GET /w/<ver>/shell.html is immutable and has ZERO private boot data
  const shellRes = await fetch(`${base}/w/${program.version}/shell.html`, { headers: { cookie } });
  assert.equal(shellRes.status, 200);
  assert.match(shellRes.headers.get("cache-control"), /immutable/);
  const shellHtml = await shellRes.text();
  assert.match(shellHtml, /<script type="application\/json" id="boot">null<\/script>/);
  assert.doesNotMatch(shellHtml, /Private Core Zone/);
  assert.doesNotMatch(shellHtml, /SECRET_BOARD_PAYLOAD_999/);
  assert.doesNotMatch(shellHtml, /answerToken/);

  // 4. GET /sw.js is no-store and contains versioned allowlist without '/' or '/api/'
  const swRes = await fetch(base + "/sw.js");
  assert.equal(swRes.status, 200);
  assert.equal(swRes.headers.get("cache-control"), "no-store");
  const swCode = await swRes.text();
  assert.match(swCode, new RegExp(`/w/${program.version}/shell\\.html`));
  assert.doesNotMatch(swCode, /"\/api\//);
  assert.doesNotMatch(swCode, /"\/",/);
});

test("J8, S64, Book 26 Service Worker: strict cache allowlist, HTTP refusal != offline shell, dirty-tab deferral, scoped cache cleanup, and zero-content push", async t => {
  const { program, base } = await startPage(t);
  const swCode = await (await fetch(base + "/sw.js")).text();

  // Build deterministic mock ServiceWorkerGlobalScope
  const store = new Map([
    ["orbit-swarm-oldver", new Map([["/w/oldver/shell.html", new Response("old")]])],
    ["foreign-app-cache", new Map([["/foreign", new Response("keep")]])]
  ]);
  const cachesApi = {
    async open(name) {
      if (!store.has(name)) store.set(name, new Map());
      const m = store.get(name);
      return {
        async put(k, res) { m.set(typeof k === "string" ? k : new URL(k.url).pathname, res); },
        async match(k) { return m.get(typeof k === "string" ? k : new URL(k.url).pathname); }
      };
    },
    async keys() { return [...store.keys()]; },
    async delete(k) { return store.delete(k); }
  };

  const listeners = new Map();
  let skippedWaiting = false;
  let claimed = false;
  const shownNotifications = [];
  let tabStates = [{ id: "t1", dirty: true, msgs: [] }, { id: "t2", dirty: false, msgs: [] }];
  let fetchImpl = async url => {
    const reqUrl = typeof url === "string" ? url : url.url;
    const p = new URL(reqUrl, base).pathname;
    if (p.endsWith("/shell.html")) return new Response("<html><script id='boot'>null</script></html>", { status: 200, headers: { "cache-control": "public, max-age=31536000, immutable" } });
    if (p.startsWith("/w/")) return new Response("/* asset */", { status: 200, headers: { "cache-control": "public, max-age=31536000, immutable" } });
    if (p === "/api/boot") return new Response('{"secret":1}', { status: 200, headers: { "cache-control": "no-store" } });
    return new Response("<html>boot</html>", { status: 200, headers: { "cache-control": "no-store" } });
  };

  const channels = [];
  class TrackedMessageChannel {
    constructor() {
      const ch = new MessageChannel();
      channels.push(ch);
      return ch;
    }
  }
  t.after(() => {
    for (const ch of channels) { ch.port1.close(); ch.port2.close(); }
  });
  const swScope = {
    location: { origin: base },
    caches: cachesApi,
    Response,
    URL,
    MessageChannel: TrackedMessageChannel,
    setTimeout,
    clearTimeout,
    fetch: (req, opts) => fetchImpl(req, opts),
    addEventListener: (type, fn) => listeners.set(type, fn),
    skipWaiting: async () => { skippedWaiting = true; },
    registration: {
      showNotification: async (title, options) => { shownNotifications.push({ title, options }); }
    },
    clients: {
      claim: async () => { claimed = true; },
      matchAll: async () => tabStates.map(tab => ({
        id: tab.id,
        postMessage(msg, ports) {
          tab.msgs.push(msg);
          if (msg.type === "swarm-draft-check" && ports?.[0]) {
            ports[0].postMessage({ dirty: tab.dirty });
          }
        }
      }))
    }
  };
  swScope.self = swScope; const { matchAll } = swScope.clients;
  vm.runInNewContext(swCode, swScope);

  const runEvent = async (type, extra = {}) => {
    const waits = [];
    let responded = null;
    listeners.get(type)({
      ...extra,
      waitUntil: p => waits.push(p),
      respondWith: p => { responded = p; }
    });
    await Promise.all(waits);
    return responded ? await responded : undefined;
  };

  // 1. Install caches /w/<ver>/shell.html; activate deletes ONLY unused orbit-swarm-* cache
  await runEvent("install");
  await runEvent("activate");
  assert.equal(claimed, true);
  assert.equal(store.has("orbit-swarm-oldver"), false);
  assert.equal(store.has("foreign-app-cache"), true, "foreign cache preserved");
  assert.equal(store.has("orbit-swarm-" + program.version), true);

  // 1b. Where another program had the address before, ours takes over at once and shows itself in the pages that aren't ours
  assert.equal(skippedWaiting, false, "with an older version of ours there may be drafts");
  const kept = [...store], went = [], ours = tabStates;
  store.clear(); store.set("somebody-shell-1", new Map());
  swScope.clients.matchAll = async () => [{ url: base + "/", postMessage() {}, navigate: async url => went.push(url) }, { url: base + "/#/tasks", postMessage: (msg, ports) => ports[0].postMessage({ dirty: true }), navigate: async url => went.push(url) }];
  await runEvent("install"); await runEvent("activate");
  assert.equal(skippedWaiting, true); assert.deepEqual(went, [base + "/"]); assert.ok(store.has("somebody-shell-1"));
  skippedWaiting = false; store.clear(); for (const [name, held] of kept) store.set(name, held); swScope.clients.matchAll = matchAll; assert.equal(tabStates, ours);

  // 2. Fetch '/' and '/api/boot' NEVER populate Cache Storage
  const liveNav = await runEvent("fetch", { request: { url: base + "/", method: "GET", mode: "navigate" } });
  assert.equal(liveNav.status, 200);
  await runEvent("fetch", { request: { url: base + "/api/boot", method: "GET", mode: "cors" } });
  const appCache = store.get("orbit-swarm-" + program.version);
  assert.equal(appCache.has("/"), false, "never cache /");
  assert.equal(appCache.has("/api/boot"), false, "never cache /api/boot");

  // 3. HTTP refusal (403 / 500) on navigate returns real HTTP status, NEVER cached shell.html!
  fetchImpl = async () => new Response("forbidden", { status: 403 });
  const refused = await runEvent("fetch", { request: { url: base + "/", method: "GET", mode: "navigate" } });
  assert.equal(refused.status, 403);
  assert.equal(await refused.text(), "forbidden");
  for (const [status, kept] of [[500, true], [503, true], [502, false], [504, false], [530, false]]) { // but where only a proxy speaks because the hub restarts, the page waits for it instead of the proxy's own page
    fetchImpl = async () => new Response("proxy", { status });
    const shown = await runEvent("fetch", { request: { url: base + "/", method: "GET", mode: "navigate" } });
    assert.deepEqual([status, shown.status, /id='boot'>null/.test(await shown.clone().text())], [status, kept ? status : 200, !kept]);
  }

  // 4. Network error on navigate falls back to cached /w/<ver>/shell.html (empty boot)
  fetchImpl = async () => { throw new TypeError("Failed to fetch"); };
  const offline = await runEvent("fetch", { request: { url: base + "/", method: "GET", mode: "navigate" } });
  assert.equal(offline.status, 200);
  assert.match(await offline.text(), /id='boot'>null/);

  // 5. S64 dirty-tab deferral: 1 dirty tab blocks takeover/reload for BOTH tabs
  const ch1 = new TrackedMessageChannel();
  const res1Promise = new Promise(resolve => { ch1.port1.onmessage = e => resolve(e.data); });
  await runEvent("message", { data: { type: "swarm-try-activate" }, ports: [ch1.port2] });
  const res1 = await res1Promise;
  assert.equal(res1.deferred, true);
  assert.equal(res1.dirtyTabs, 1);
  assert.equal(skippedWaiting, false);
  assert.equal(tabStates[0].msgs.some(m => m.type === "swarm-activated"), false);
  assert.equal(tabStates[1].msgs.some(m => m.type === "swarm-activated"), false);

  // Once all tabs confirm drafts safe, SW takes over cleanly
  tabStates[0].dirty = false;
  const ch2 = new TrackedMessageChannel();
  const res2Promise = new Promise(resolve => { ch2.port1.onmessage = e => resolve(e.data); });
  await runEvent("message", { data: { type: "swarm-try-activate" }, ports: [ch2.port2] });
  const res2 = await res2Promise;
  assert.equal(res2.deferred, false);
  assert.equal(skippedWaiting, true);
  assert.equal(tabStates[0].msgs.some(m => m.type === "swarm-activated"), true);
  assert.equal(tabStates[1].msgs.some(m => m.type === "swarm-activated"), true);

  // 6. Book 26 push defaults to zero private content even if payload carries text
  await runEvent("push", { data: { text: () => "PRIVATE MESSAGE SECRET" } });
  assert.equal(shownNotifications.length, 1);
  assert.equal(shownNotifications[0].title, "Swarm");
  assert.equal(shownNotifications[0].options.body, "");

  // 7. What the hub sends for this person stands in the notice; a press goes to that very thing, in a page that is open or in a new one, and nowhere else
  const called = async said => { await runEvent("push", { data: { json: () => said } }); return shownNotifications.at(-1); }, opened = [];
  const press = notice => { const closed = []; return runEvent("notificationclick", { notification: { data: notice.options.data, close: () => closed.push(1) } }).then(() => assert.equal(closed.length, 1)); };
  const seven = await called({ title: "2 things wait for you", body: "Which license?", notice: "N7" });
  assert.deepEqual([seven.title, seven.options.body, seven.options.data.hash], ["2 things wait for you", "Which license?", "#/notices?item=7"]);
  assert.equal((await called({ title: "1", notice: "javascript:alert(1)" })).options.data.hash, "#/notices");
  const page = { postMessage: msg => opened.push(msg), focus: async () => opened.push("focus") };
  swScope.clients.matchAll = async () => [page];
  await press(seven);
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), [{ type: "swarm-open", hash: "#/notices?item=7" }, "focus"]);
  swScope.clients.matchAll = async () => [];
  swScope.clients.openWindow = async address => { opened.push(address); };
  await press(seven);
  assert.equal(opened.at(-1), "/#/notices?item=7");
});

test("J8 headless Chromium verifies PWA manifest, SW registration, cache allowlist, and offline shell fallback when server stops", { timeout: 15_000 }, async t => {
  const chromeMod = path.join(os.homedir(), ".agents/bin/chrome.mjs");
  if (!fs.existsSync(chromeMod)) return t.skip("headless chrome helper not installed");

  const { openChrome } = await import(chromeMod);
  const { program, base, cookie, shut } = await startPage(t);
  const chrome = await openChrome();
  t.after(() => { try { chrome.close(); } catch {} });

  const p = await chrome.page();
  const [name, value] = cookie.split("=");
  await p.send("Network.setCookie", { url: base, name, value, httpOnly: true });
  await p.send("Page.navigate", { url: base + "/" });

  // Wait for Service Worker to register and activate
  let swReady = false;
  for (let i = 0; i < 40; i++) {
    swReady = await p.evaluate(`(async () => {
      if (!navigator.serviceWorker) return false;
      const reg = await navigator.serviceWorker.getRegistration("/");
      return Boolean(reg && reg.active && reg.active.state === "activated");
    })()`).catch(() => false);
    if (swReady) break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.equal(swReady, true, "Service Worker registered and activated in Chromium");

  // Verify Cache Storage contains /w/<ver>/shell.html and ZERO '/' or '/api/*' entries
  const cachedUrls = await p.evaluate(`(async () => {
    const out = [];
    for (const k of await caches.keys()) {
      const c = await caches.open(k);
      for (const req of await c.keys()) out.push(new URL(req.url).pathname);
    }
    return out;
  })()`);
  assert.ok(cachedUrls.includes(`/w/${program.version}/shell.html`), "shell.html cached: " + JSON.stringify(cachedUrls));
  assert.ok(!cachedUrls.includes("/"), "root / must never be cached");
  assert.ok(!cachedUrls.some(u => u.startsWith("/api/")), "/api/* must never be cached");

  // Verify manifest link resolves in page context
  const mfName = await p.evaluate(`(async () => (await (await fetch("/manifest.webmanifest")).json()).name)()`);
  assert.equal(mfName, "Swarm");

  // Stop the server and reload -> Service Worker serves empty-boot offline shell.html!
  await shut();
  await p.send("Page.navigate", { url: base + "/" });
  let bootText = null;
  for (let i = 0; i < 30; i++) {
    bootText = await p.evaluate("document.getElementById('boot')?.textContent ?? null").catch(() => null);
    if (bootText !== null) break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.equal(bootText, "null", "offline fallback served empty-boot shell.html with zero private data");
});
