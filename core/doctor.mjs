/** Process locks, background SQLite integrity check, fallback local guidance and offline doctor. */
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { DB, PORT } from "./paths.mjs";
import { processLock } from "./release.mjs";

export { processLock };
const execFileAsync = promisify(execFile);

export async function acquireLock(file, { waitMs = 1500, stepMs = 20 } = {}) {
  const deadline = performance.now() + waitMs;
  while (true) {
    const release = processLock(file);
    if (release) return release;
    if (performance.now() >= deadline) return null;
    await new Promise(resolve => setTimeout(resolve, stepMs));
  }
}

/** Runs PRAGMA quick_check or integrity_check in a separate child process so the main loop never stalls. */
export async function checkIntegrityChild(dbFile = DB, { full = false, objects = false, timeoutMs = 60_000, sequence = false } = {}) {
  if (!fs.statSync(dbFile, { throwIfNoEntry: false })?.isFile()) {
    return { ok: false, dbOk: false, check: "missing database file" };
  }
  const pragma = full ? "integrity_check" : "quick_check";
  const script = `
    import fs from "node:fs";
    import os from "node:os";
    import path from "node:path";
    import { createHash } from "node:crypto";
    import { pathToFileURL } from "node:url";
    import { zstdDecompressSync } from "node:zlib";
    import { DatabaseSync } from "node:sqlite";
    const [file, pragma, sequence, verifyObjects] = process.argv.slice(1);
    const wal = file + "-wal";
    const walSize = fs.statSync(wal, { throwIfNoEntry: false })?.size ?? 0;
    let tmp = null, target = pathToFileURL(file).href + "?mode=ro&immutable=1";
    if (walSize > 0) {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-check-"));
      target = path.join(tmp, path.basename(file));
      fs.copyFileSync(file, target);
      fs.copyFileSync(wal, target + "-wal");
    }
    let db = null;
    try {
      db = new DatabaseSync(target, { readOnly: true, timeout: 5000 });
      const rows = db.prepare("PRAGMA " + pragma).all();
      const values = rows.map(r => Object.values(r)[0]);
      let ok = values.length === 1 && values[0] === "ok";
      let dbOk = ok;
      let check = ok ? "ok" : values.slice(0, 5).join("; ");
      const badObjects = [];
      if (ok && verifyObjects === "true" && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='object'").get()) {
        const bad = [], root = path.join(path.dirname(file), "objects");
        let rowCorrupt = false;
        const sha = data => createHash("sha256").update(data).digest("hex");
        for (const row of db.prepare("SELECT digest, bytes, form, body FROM object").iterate()) {
          try {
            if (row.form === 0 || row.form === 1) {
              if (!row.body || row.body.length > 65536) { bad.push(row.digest.slice(0, 8)); rowCorrupt = true; continue; }
              const data = row.form ? zstdDecompressSync(row.body, { maxOutputLength: Math.max(1, row.bytes) }) : Buffer.from(row.body);
              if (data.length !== row.bytes || sha(data) !== row.digest) { bad.push(row.digest.slice(0, 8)); rowCorrupt = true; }
            } else if (row.form === 2) {
              const p = path.join(root, row.digest.slice(0, 2), row.digest);
              const st = fs.lstatSync(p);
              if (!st.isFile() || st.size !== row.bytes) { bad.push(row.digest.slice(0, 8)); badObjects.push(row.digest); continue; }
              const sum = createHash("sha256"), buf = Buffer.allocUnsafe(65536);
              const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
              try {
                let got = 0;
                for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) { sum.update(buf.subarray(0, n)); got += n; }
                if (got !== row.bytes || sum.digest("hex") !== row.digest) { bad.push(row.digest.slice(0, 8)); badObjects.push(row.digest); }
              } finally { fs.closeSync(fd); }
            } else if (row.form === 3) {
              const parts = db.prepare("SELECT digest, bytes FROM part WHERE whole=? ORDER BY n").all(row.digest);
              const sumBytes = parts.reduce((a, b) => a + b.bytes, 0);
              if (sumBytes !== row.bytes || parts.some(pt => !db.prepare("SELECT 1 FROM object WHERE digest=?").get(pt.digest))) { bad.push(row.digest.slice(0, 8)); rowCorrupt = true; }
            }
          } catch {
            bad.push(row.digest.slice(0, 8));
            if (row.form === 2) badObjects.push(row.digest);
            else rowCorrupt = true;
          }
          if (bad.length >= 10) break;
        }
        if (bad.length) {
          ok = false;
          check = "corrupt or missing objects: " + bad.slice(0, 5).join(", ");
          if (rowCorrupt) dbOk = false;
        }
      }
      const last = ok && sequence === "true" ? db.prepare("SELECT coalesce(max(seq),0) AS n FROM event").get().n : undefined;
      process.stdout.write(JSON.stringify({ ok, dbOk, check, ...(badObjects.length && { badObjects }), last }));
    } catch (err) {
      process.stdout.write(JSON.stringify({ ok: false, dbOk: false, check: err?.errstr || err?.message || String(err) }));
    } finally {
      try { db?.close(); } catch {}
      if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    }
  `;
  try {
    const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "-e", script, dbFile, pragma, String(sequence), String(Boolean(objects))], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024
    });
    return JSON.parse(stdout);
  } catch (error) {
    const line = error.stderr?.split(/\r?\n/).map(s => s.trim()).find(s => s && !s.startsWith("[eval") && !s.startsWith("at "));
    return { ok: false, dbOk: false, timedOut: error.killed, check: line || error.message };
  }
}

/**
 * Fallback local loopback page when even rest or read mode cannot boot.
 * Serves only generic local guidance — never raw doctor output, paths, logs or secrets.
 */
export async function startFallbackPage(port = PORT) {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Orbit Swarm — Local Diagnosis Required</title></head>
<body style="font-family:system-ui,sans-serif;max-width:42rem;margin:3rem auto;padding:0 1rem;line-height:1.5">
<h1>Orbit Swarm could not start</h1>
<p>The service stopped automatic restarts to protect your data.</p>
<p>Run <code>swarm doctor</code> on this machine to inspect the cause and see the exact next command.</p>
</body></html>`;
  const payload = JSON.stringify({
    ok: false,
    mode: "diagnostic",
    say: "The hub could not start. Run swarm doctor on this machine.",
    next: ["swarm doctor"]
  });
  const server = http.createServer((req, res) => {
    const remote = req.socket.remoteAddress;
    if (remote !== "127.0.0.1" && remote !== "::1" && remote !== "::ffff:127.0.0.1") {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("local access only");
    }
    const wantsJson = req.url?.startsWith("/api/") || req.url === "/healthz" || /application\/json/.test(req.headers.accept ?? "");
    res.writeHead(503, {
      "Content-Type": wantsJson ? "application/json; charset=utf-8" : "text/html; charset=utf-8",
      "Cache-Control": "no-store"
    });
    res.end(wantsJson ? payload : html);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    server,
    port: server.address().port,
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); })
  };
}

export function probePort(port) {
  if (!port) return Promise.resolve({ port, inUse: false });
  return new Promise(resolve => {
    const server = createServer();
    server.once("error", err => resolve({ port, inUse: err.code === "EADDRINUSE", error: err.code }));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve({ port, inUse: false })));
  });
}

// This is a status probe, not a lock acquisition: do not create the file or change journal mode.
export function lockStatus(file) {
  if (!fs.existsSync(file)) return "absent";
  try {
    using db = new DatabaseSync(file, { readOnly: true, timeout: 0 });
    db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get();
    return "free";
  } catch (error) {
    if ([5, 6].includes(error.errcode & 255)) return "held";
    throw error;
  }
}
