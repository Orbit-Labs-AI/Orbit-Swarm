import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { extractSecretRefs, redact, SecretMasker, serverDigest, serverSecrets } from "../harness/kit.mjs";
import { getKey } from "./key.mjs";

const STRIP_HOST_ENV = [
  "SWARM_DOOR", "SWARM_KEY", "SWARM_SESSION", "SWARM_SHIFT", "SWARM_LEASE", "SWARM_ZONE",
  "ORBIT_SESSION", "ORBIT_ZONE", "PI_SESSION_ID", "PI_SESSION_FILE",
  "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "REX_BLOCK", "NODE_OPTIONS", "BASH_ENV", "ENV"
];

function cleanBaseEnv(base = process.env) {
  const out = { ...base };
  for (const k of STRIP_HOST_ENV) delete out[k];
  return out;
}

function replaceRefs(map = {}, resolved = {}) {
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    out[k] = typeof v === "string"
      ? v.replace(/\bsecret:([a-zA-Z0-9._:-]{1,64})\b/g, (_, name) => resolved[name])
      : String(v);
  }
  return out;
}

async function authorizeAndResolve(hub, { server, zone, person = null, useSecret, getSecret }) {
  const names = serverSecrets(server);
  const digest = serverDigest(server);
  if (names.length && server.digest != null && server.digest !== digest)
    throw Error("secret permission denied: review the changed server definition");
  const check = useSecret ?? hub?.modules?.member?.useSecret;
  if (names.length && typeof check !== "function") {
    throw new Error("secret permission verifier (S54) is unavailable; refusing to expose secrets");
  }
  const fetchSecret = getSecret ?? (name => getKey(name));
  const resolved = {};
  const secretValues = [];
  for (const secretName of names) {
    // S54: verify digest, zone, person and secretName before reading the value.
    const allowed = await check(hub, { digest, zone, person, secretName });
    if (allowed !== true) throw new Error(`secret ${secretName} was refused for ${server.name}`);
    const value = await fetchSecret(secretName);
    if (!value) throw new Error(`secret ${secretName} is not stored on this machine`);
    resolved[secretName] = value;
    secretValues.push(value);
  }
  return { digest, resolved, secretValues };
}

function killGroup(pid, signal) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  try { process.kill(-pid, signal); } catch (e) { if (e.code !== "ESRCH") throw e; }
}

/**
 * Starts one secret-bearing MCP server beside the host, completely outside the agent process.
 * Stdout and stderr are scrubbed through a cross-chunk SecretMasker before reaching the caller.
 */
export async function startServer(hub, {
  session,
  shift = 1,
  zone,
  person = null,
  server,
  cwd = process.cwd(),
  useSecret,
  getSecret,
  fetchImpl = globalThis.fetch,
  spawnImpl = spawn,
  baseEnv = process.env,
  stopGraceMs = 3000
}) {
  if (!server?.name) throw new Error("server name is required");
  server = structuredClone(server);
  const { digest, resolved, secretValues } = await authorizeAndResolve(hub, { server, zone, person, useSecret, getSecret });

  if (server.url) {
    const headers = { "content-type": "application/json", ...replaceRefs(server.headers, resolved) };
    const lifetime = new AbortController();
    let closed = false;
    const handle = {
      kind: "http",
      name: server.name,
      session,
      shift,
      digest,
      secretNames: Object.keys(resolved),
      async send(line) {
        if (closed) throw new Error("server bridge is closed");
        try {
          const response = await fetchImpl(server.url, { method: "POST", headers, body: line, redirect: "error",
            signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000)]) });
          const text = await response.text();
          if (!response.ok) throw new Error(`MCP HTTP ${response.status}: ${redact(text, secretValues)}`);
          return redact(text, secretValues);
        } catch (err) {
          throw new Error(redact(err.message, secretValues));
        }
      },
      bridge(inputStream, outputStream) {
        const rl = createInterface({ input: inputStream });
        const work = (async () => {
          for await (const line of rl) {
            if (!line.trim() || closed) continue;
            const reply = await handle.send(line);
            if (reply && !closed) outputStream.write(reply.replace(/[\r\n]+$/, "") + "\n");
          }
        })();
        return { close: () => rl.close(), done: work };
      },
      async stop() { closed = true; lifetime.abort(); }
    };
    return handle;
  }

  if (!server.command) throw new Error(`server ${server.name} needs either command or url`);
  const env = { ...cleanBaseEnv(baseEnv), ...replaceRefs(server.env, resolved) };
  const child = spawnImpl(server.command, server.args ?? [], {
    cwd,
    env,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"]
  });

  const outMasker = new SecretMasker(secretValues);
  const errMasker = new SecretMasker(secretValues);
  const listeners = new Set();
  let diagnostics = "";
  const keep = text => { diagnostics = (diagnostics + text).slice(-65536); };
  let exited = false;
  let exitCode = null;
  let exitResolve, stdoutResolve, stderrResolve;
  const exitPromise = new Promise(r => { exitResolve = r; });
  const stdoutEndPromise = new Promise(r => { stdoutResolve = r; });
  const stderrEndPromise = new Promise(r => { stderrResolve = r; });

  let outFlushed = false;
  const flushOut = () => {
    if (outFlushed) return;
    outFlushed = true;
    const tail = outMasker.flush();
    if (tail) for (const fn of listeners) fn(tail);
    stdoutResolve();
  };
  let errFlushed = false;
  const flushErr = () => {
    if (errFlushed) return;
    errFlushed = true;
    const tail = errMasker.flush();
    if (tail) keep(tail);
    stderrResolve();
  };

  child.stdout.on("data", chunk => {
    const clean = outMasker.push(chunk);
    if (clean) for (const fn of listeners) fn(clean);
  });
  child.stdout.on("end", flushOut);
  child.stdout.on("close", flushOut);
  child.stderr.on("data", chunk => {
    const clean = errMasker.push(chunk);
    if (clean) keep(clean);
  });
  child.stderr.on("end", flushErr);
  child.stderr.on("close", flushErr);
  child.on("exit", code => {
    exited = true;
    exitCode = code;
    exitResolve(code);
  });
  const drainedPromise = Promise.all([exitPromise, stdoutEndPromise, stderrEndPromise]).then(() => exitCode);

  return {
    kind: "stdio",
    name: server.name,
    session,
    shift,
    digest,
    pid: child.pid,
    secretNames: Object.keys(resolved),
    onData(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    stderr() {
      return diagnostics;
    },
    write(line) {
      if (exited) throw new Error(`server ${server.name} has exited`);
      child.stdin.write(line.endsWith("\n") ? line : line + "\n");
    },
    bridge(inputStream, outputStream) {
      const off = this.onData(chunk => outputStream.write(chunk));
      const rl = createInterface({ input: inputStream });
      rl.on("line", line => {
        if (!exited && line.length) this.write(line);
      });
      const close = () => { off(); rl.close(); };
      drainedPromise.then(() => {
        off();
        rl.close();
        outputStream.end();
      });
      return { close, done: drainedPromise };
    },
    async stop() {
      if (!exited) {
        try { child.stdin.end(); } catch {}
        killGroup(child.pid, "SIGTERM");
        const timer = setTimeout(() => { if (!exited) killGroup(child.pid, "SIGKILL"); }, stopGraceMs);
        try {
          await exitPromise;
        } finally {
          clearTimeout(timer);
        }
      }
      const drainTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, Math.min(stopGraceMs, 1000));
      drainTimer.unref?.();
      try {
        await Promise.all([stdoutEndPromise, stderrEndPromise]);
      } finally {
        clearTimeout(drainTimer);
      }
      return exitCode;
    }
  };
}

/** Tracks one sidecar MCP server per (session, shift, name) and tears them down on shift end. */
export function createServerHost(hub, defaults = {}) {
  const active = new Map();
  const inFlight = new Map();
  const shiftEpoch = new Map();
  let globalEpoch = 0;

  const shiftKeyOf = (session, shift) => `${session}/${shift}`;
  const keyOf = (session, shift, name) => `${session}/${shift}/${name}`;
  const epochOf = sKey => shiftEpoch.get(sKey) ?? 0;

  return {
    async startForShift({ session, shift = 1, zone, person = null, servers = [], cwd }) {
      const sKey = shiftKeyOf(session, shift);
      const myShiftEpoch = epochOf(sKey);
      const myGlobalEpoch = globalEpoch;
      const isFenced = () => epochOf(sKey) !== myShiftEpoch || globalEpoch !== myGlobalEpoch;
      const result = [];
      const newlyAcquired = [];

      try {
        for (const server of servers) {
          if (isFenced()) throw new Error(`shift ${sKey} was stopped during startup`);
          const id = keyOf(session, shift, server.name);
          if (active.has(id)) {
            result.push(active.get(id));
            continue;
          }
          if (inFlight.has(id)) {
            const shared = await inFlight.get(id);
            if (isFenced()) throw new Error(`shift ${sKey} was stopped during startup`);
            result.push(shared);
            continue;
          }
          const pending = (async () => {
            const handle = await startServer(hub, { ...defaults, session, shift, zone, person, server, cwd });
            if (isFenced()) {
              await handle.stop();
              throw new Error(`shift ${sKey} was stopped during startup`);
            }
            active.set(id, handle);
            return handle;
          })();
          inFlight.set(id, pending);
          try {
            const handle = await pending;
            newlyAcquired.push([id, handle]);
            result.push(handle);
          } finally {
            if (inFlight.get(id) === pending) inFlight.delete(id);
          }
        }
        return result;
      } catch (err) {
        for (const [id, handle] of newlyAcquired) {
          if (active.get(id) === handle) active.delete(id);
        }
        await Promise.allSettled(newlyAcquired.map(([, h]) => h.stop()));
        throw err;
      }
    },
    get(session, shift, name) {
      return active.get(keyOf(session, shift, name)) ?? null;
    },
    list(session, shift) {
      const prefix = `${session}/${shift}/`;
      return [...active.entries()].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v);
    },
    async stopShift(session, shift) {
      const sKey = shiftKeyOf(session, shift);
      shiftEpoch.set(sKey, epochOf(sKey) + 1);
      const prefix = `${sKey}/`;
      const pending = [...inFlight.entries()].filter(([k]) => k.startsWith(prefix)).map(([, p]) => p);
      await Promise.allSettled(pending);
      const entries = [...active.entries()].filter(([k]) => k.startsWith(prefix));
      for (const [k] of entries) active.delete(k);
      await Promise.allSettled(entries.map(([, h]) => h.stop()));
    },
    async stopAll() {
      globalEpoch++;
      await Promise.allSettled([...inFlight.values()]);
      const all = [...active.values()];
      active.clear();
      await Promise.allSettled(all.map(h => h.stop()));
    }
  };
}

export { extractSecretRefs };
