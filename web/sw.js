/* Orbit Swarm PWA Service Worker (J8, S64, Book 26): strict versioned /w/<ver>/* allowlist, empty shell fallback on network error only, dirty-tab deferral, zero-content push. */
(function initSwarmServiceWorker() {
  const version = "{{version}}";
  const cachePrefix = "orbit-swarm-";
  const cacheName = cachePrefix + version;
  const shellPath = "/w/" + version + "/shell.html";
  const rawAllowlist = "{{allowlist}}";
  const allowlist = new Set(
    Array.isArray(rawAllowlist) ? rawAllowlist : [shellPath]
  );
  const first = "{{first}}"; // fetched with the worker; everything else on the list is kept once somebody has opened it

  function isCacheableStatic(url, method, origin) {
    if (method !== "GET") return false;
    if (url.origin !== origin) return false;
    if (!url.pathname.startsWith("/w/" + version + "/")) return false;
    return allowlist.has(url.pathname);
  }

  function isCacheableResponse(response) {
    if (!response || !response.ok || response.status !== 200) return false;
    if (response.type && response.type !== "basic" && response.type !== "default") return false;
    const cc = String(response.headers?.get?.("cache-control") ?? "").toLowerCase();
    if (cc.includes("no-store") || cc.includes("private")) return false;
    return true;
  }

  /** What a page of ours says about its drafts; nothing, when the page isn't ours or doesn't answer. */
  async function askTab(client, timeoutMs) {
    return new Promise(resolve => {
      if (typeof MessageChannel === "undefined" || !client?.postMessage) return resolve();
      const ch = new MessageChannel();
      const timer = setTimeout(() => resolve(), timeoutMs);
      ch.port1.onmessage = ev => {
        clearTimeout(timer);
        resolve({ dirty: Boolean(ev?.data?.dirty) });
      };
      try {
        client.postMessage({ type: "swarm-draft-check", version }, [ch.port2]);
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  /** Another program had this address and none of ours was ever opened here: its worker would show its page for ever, and no draft of ours can be lost. */
  const isFirstAfterAnother = keys => keys.some(key => !key.startsWith(cachePrefix)) && !keys.some(key => key.startsWith(cachePrefix) && key !== cacheName);

  async function trySafeTakeover(scope) {
    const tabs = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
    const statuses = await Promise.all(tabs.map(tab => askTab(tab, 600)));
    const dirtyTabs = statuses.filter(said => said?.dirty ?? true).length;
    if (dirtyTabs > 0) {
      return { deferred: true, dirtyTabs };
    }
    await scope.skipWaiting();
    for (const tab of tabs) {
      try { tab.postMessage({ type: "swarm-activated", version }); } catch {}
    }
    return { deferred: false, dirtyTabs: 0 };
  }

  /** What the hub sends has been cut to what this person may read on this device; a letter that can't be read says only that something waits. */
  function buildPushPayload(event) {
    let said = {};
    try { said = event?.data?.json() ?? {}; } catch { said = {}; }
    const text = value => typeof value === "string" ? value.slice(0, 200) : "";
    return {
      title: text(said.title) || "Swarm",
      options: {
        body: text(said.body),
        tag: "swarm",
        renotify: true,
        icon: "/w/" + version + "/icons/mark-192.png",
        data: { hash: "#/notices" + (/^N?\d+$/.test(said.notice ?? "") ? "?item=" + String(said.notice).replace("N", "") : "") }
      }
    };
  }

  if (typeof self === "undefined" || typeof self.addEventListener !== "function") {
    return;
  }

  self.addEventListener("install", event => {
    event.waitUntil((async () => {
      if (isFirstAfterAnother(await caches.keys())) await self.skipWaiting();
      const cache = await caches.open(cacheName);
      for (const asset of Array.isArray(first) ? first : [shellPath]) {
        try {
          const res = await fetch(asset, { credentials: "same-origin" });
          if (isCacheableResponse(res)) await cache.put(asset, res.clone());
        } catch {}
      }
    })());
  });

  self.addEventListener("activate", event => {
    event.waitUntil((async () => {
      const keys = await caches.keys();
      for (const key of keys) {
        // Delete ONLY unused caches owned by Orbit Swarm; preserve foreign caches
        if (key.startsWith(cachePrefix) && key !== cacheName) {
          await caches.delete(key);
        }
      }
      await self.clients.claim();
      if (isFirstAfterAnother(keys)) await Promise.all((await self.clients.matchAll({ type: "window" })).map(async tab => { if (!await askTab(tab, 600)) await tab.navigate(tab.url); }));
    })());
  });

  self.addEventListener("message", event => {
    const data = event.data;
    if (data?.type === "swarm-try-activate") {
      event.waitUntil((async () => {
        const result = await trySafeTakeover(self);
        if (event.ports?.[0]) event.ports[0].postMessage(result);
        else event.source?.postMessage?.({ type: "swarm-activate-result", ...result });
      })());
    }
  });

  self.addEventListener("fetch", event => {
    const req = event.request;
    const url = new URL(req.url);
    const origin = self.location.origin;

    // Navigation requests: network-first, NEVER cache '/' (carries boot data), NEVER mask HTTP 4xx/5xx refusals of the hub
    if (req.mode === "navigate" && req.method === "GET" && url.origin === origin) {
      event.respondWith((async () => {
        // What stands before the hub says that nobody is there: 502 and 504 a proxy, 520 to 530 the one that keeps a tunnel to it. The hub itself never answers so. The page waits for it and opens by itself; the page of the proxy would stay.
        const answer = await fetch(req).catch(() => undefined), status = answer?.status;
        if (answer && status !== 502 && status !== 504 && !(status >= 520 && status <= 530)) return answer;
        const fallback = await (await caches.open(cacheName)).match(shellPath);
        return fallback ?? answer ?? new Response("offline", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      })());
      return;
    }

    // Strictly cache ONLY allowlisted static files under /w/<ver>/
    if (!isCacheableStatic(url, req.method, origin)) {
      return;
    }

    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      const hit = await cache.match(url.pathname);
      if (hit) return hit;
      const res = await fetch(req);
      if (isCacheableResponse(res)) {
        await cache.put(url.pathname, res.clone());
      }
      return res;
    })());
  });

  self.addEventListener("push", event => {
    const note = buildPushPayload(event);
    event.waitUntil(self.registration.showNotification(note.title, note.options));
  });

  self.addEventListener("notificationclick", event => {
    event.notification.close();
    event.waitUntil((async () => {
      const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const hash = event.notification.data?.hash ?? "#/notices";
      if (list.length > 0 && "focus" in list[0]) { list[0].postMessage({ type: "swarm-open", hash }); return list[0].focus(); }
      if (self.clients.openWindow) return self.clients.openWindow("/" + hash);
    })());
  });
})();
