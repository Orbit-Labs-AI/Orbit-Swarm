/** Local loopback stand-in provider and adapter mapper for G2 fault matrix tests (no external network). */
import http from "node:http";
import { mapAdapterFault } from "../../modules/trouble/codes.mjs";

/**
 * Start a deterministic loopback HTTP server answering scripted provider faults:
 * /401 (signed.out), /402 (credit.empty), /429 (rate window), /429-busy (overloaded),
 * /503 (overloaded), /529 (overloaded), /format (unknown protocol frames), /silent (holds open).
 */
export async function startStandInProvider(t) {
  const openSockets = new Set();
  const server = http.createServer((req, res) => {
    const mode = req.url ?? "/";
    if (mode === "/401") {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "authentication required; please sign in" }));
    }
    if (mode === "/402") {
      res.writeHead(402, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "payment required; account out of credit" }));
    }
    if (mode === "/429") {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "120" });
      return res.end(JSON.stringify({ error: "usage limit reached for window" }));
    }
    if (mode === "/429-busy") {
      res.writeHead(429, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "too many concurrent requests" }));
    }
    if (mode === "/503") {
      res.writeHead(503, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "service temporarily unavailable" }));
    }
    if (mode === "/529") {
      res.writeHead(529, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "provider overloaded" }));
    }
    if (mode === "/format") {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      const lines = Array.from({ length: 50 }, (_, i) => JSON.stringify({ unknown_v9_frame: i, payload: "opaque" }));
      return res.end(lines.join("\n") + "\n");
    }
    if (mode === "/silent") {
      // Intentionally write nothing until caller aborts
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "done", text: "ok", tokens: 42 }));
  });
  server.on("connection", s => {
    openSockets.add(s);
    s.on("close", () => openSockets.delete(s));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(() => new Promise(resolve => {
    for (const s of openSockets) s.destroy();
    server.close(resolve);
  }));
  return { baseUrl, port, server };
}

/** Query the stand-in provider and translate HTTP/protocol outcomes into G4 fault drafts. */
export async function probeProviderFault(baseUrl, path, { provider = "acme", account = "acct-1", harness = "codex", machine = "here", timeoutMs = 80 } = {}) {
  const effectiveTimeout = path === "/silent" ? timeoutMs : Math.max(timeoutMs, 1500);
  try {
    const res = await fetch(baseUrl + path, { signal: AbortSignal.timeout(effectiveTimeout) });
    const body = await res.text();
    if (res.status === 401) {
      const m = mapAdapterFault("login", { account, machine, code: "signed.out" });
      return { kind: "provider.auth", level: 3, ...m, by: "adapter", text: "Provider returned 401 signed out.", detail: body, data: { status: 401 } };
    }
    if (res.status === 402) {
      const m = mapAdapterFault("pay", { account, machine });
      return { kind: "allowance.empty", level: 3, ...m, by: "adapter", text: "Provider returned 402 credit empty.", detail: body, data: { status: 402 } };
    }
    if (res.status === 429 && res.headers.get("retry-after")) {
      const m = mapAdapterFault("allowance", { account, machine });
      return { kind: "allowance.empty", level: 2, ...m, by: "adapter", text: "Provider window limit 429.", detail: body, data: { status: 429, retryAfter: Number(res.headers.get("retry-after")) } };
    }
    if (res.status === 429 || res.status === 503 || res.status === 529) {
      const m = mapAdapterFault("busy", { provider, machine });
      return { kind: "provider.busy", level: 2, ...m, by: "adapter", text: `Provider overloaded (${res.status}).`, detail: body, data: { status: res.status } };
    }
    if (res.status === 200 && res.headers.get("content-type")?.includes("ndjson")) {
      const lines = body.trim().split("\n");
      const unknown = lines.filter(l => {
        try { return !("type" in JSON.parse(l)); } catch { return true; }
      });
      if (unknown.length / Math.max(1, lines.length) > 0.01) {
        const m = mapAdapterFault("protocol", { harness, machine });
        return { kind: "provider.protocol", level: 3, ...m, by: "adapter", text: "Harness stream contained >1% unknown lines.", detail: unknown.slice(0, 5).join("\n") };
      }
    }
    return null;
  } catch (err) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      const m = mapAdapterFault("provider", { provider, machine, code: "slow" });
      return { kind: "provider.slow", level: 2, ...m, by: "adapter", text: "Provider returned no bytes before deadline.", detail: err.message };
    }
    const m = mapAdapterFault("network", { provider, machine });
    return { kind: "network.broken", level: 2, ...m, by: "adapter", text: "Provider socket failed.", detail: err.message };
  }
}
