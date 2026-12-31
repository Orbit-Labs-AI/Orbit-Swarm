import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { parseManifest, readJsonSafe, sha256File } from "../core/release.mjs";
import { removeBoardKeys } from "../host/key.mjs";
import { failure } from "./installation.mjs";

export const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
export const entries = dir => stat(dir)?.isDirectory() ? fs.readdirSync(dir, { withFileTypes: true }) : [];

export function releaseNames(dir) {
  return entries(dir).filter(e => e.isDirectory() && e.name !== "home" && !e.name.startsWith(".") &&
    stat(join(dir, e.name, "MANIFEST"))?.isFile()).map(e => e.name).sort();
}

export function size(dir) {
  let bytes = 0;
  for (const item of entries(dir)) {
    const name = join(dir, item.name);
    if (item.isDirectory()) bytes += size(name);
    else if (item.isFile()) bytes += stat(name).size;
  }
  return bytes;
}

export function removals() {
  const removed = [], incomplete = [], kept = new Map();
  const keep = (path, why = "unowned entry preserved") => kept.set(path, why);
  function unlink(file) {
    fs.unlinkSync(file);
    removed.push(file);
  }
  function prune(dir) {
    if (!stat(dir)?.isDirectory() || fs.readdirSync(dir).length) return;
    fs.rmdirSync(dir);
    removed.push(dir);
  }
  const hasKept = p => kept.has(p);
  function result() {
    const preserved = Array.from(kept, ([path, why]) => ({ path, why }));
    return { removed, incomplete, preserved };
  }
  return { keep, hasKept, unlink, prune, removed, incomplete, result };
}

// Traverse actual directories, never paths assembled from a manifest through a replaced parent.
export function removeRelease(dir, out) {
  const manifest = join(dir, "MANIFEST");
  if (!stat(dir)?.isDirectory() || !stat(manifest)?.isFile()) return out.keep(dir, "missing MANIFEST");
  let files;
  try { ({ files } = parseManifest(fs.readFileSync(manifest, "utf8"))); }
  catch (error) { return out.keep(dir, error.message); }
  const parents = new Set();
  for (const relative of files.keys()) {
    for (let i = relative.indexOf("/"); i > 0; i = relative.indexOf("/", i + 1)) parents.add(relative.slice(0, i));
  }
  let modified = false;
  function walk(folder, prefix) {
    for (const entry of entries(folder)) {
      const rel = prefix + entry.name;
      if (rel === "MANIFEST" || rel === "MANIFEST.sig") continue;
      const file = join(folder, entry.name);
      const expected = files.get(rel);
      if (entry.isDirectory() && parents.has(rel)) {
        walk(file, rel + "/");
        out.prune(file);
      } else if (expected && entry.isFile() && sha256File(file) === expected.sha256) {
        out.unlink(file);
      } else {
        if (expected || parents.has(rel)) modified = true;
        out.keep(file, expected ? "modified release file preserved" : "unlisted file in release directory preserved");
      }
    }
  }
  walk(dir, "");
  if (!modified) {
    const signature = manifest + ".sig";
    if (stat(signature)?.isFile()) out.unlink(signature);
    out.unlink(manifest);
    out.prune(dir);
  }
}

const stateFiles = new Set([
  "board.db", "board.db-wal", "board.db-shm", "keeper.json", "keeper.lock", "hub.lock",
  "hub.pid", "hub.down", "hub.sock", "rest", "steps", "telemetry.json", "keys.enc", "erased.ndjson", "spare",
  "backup-keys.json", "backup-remote.json", "witness-key.json"
]);
const backupFiles = new Set([
  "manifest.json", "meta.json", "manifest.json.swb1", "board.db", "board.db.swb1",
  "erased.ndjson", "erased.ndjson.swb1", "key-check.json", "backup.json"
]);
const agentFiles = new Set(["in", "out", "err", "pid", "door.sock", "story.json", "play.jsonl"]);

function database(file) {
  const header = Buffer.alloc(16);
  const fd = fs.openSync(file, "r");
  try { fs.readSync(fd, header); }
  finally { fs.closeSync(fd); }
  return header.toString("ascii") === "SQLite format 3\0";
}

function ownedFile(parent, name, file) {
  switch (parent) {
    case "state": return stateFiles.has(name);
    case "door": return name === "hub.sock";
    case "agent": return agentFiles.has(name);
    case "backup": return backupFiles.has(name);
    case "backups": return /\/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z\.db$/.test(file) && database(file);
    case "bucket": return /^[0-9a-f]{62,64}(?:\.swb1)?$/.test(name);
    case "logs": return /^(?:hub|keeper|service\.(?:out|err))\.log(?:\.\d+)?(?:\.gz)?$/.test(name);
    case "quota": return name === "quota.json" || name === "usage.json";
    case "crash": {
      if (name === "diagnostic.json") return true;
      if (!name.endsWith(".json")) return false;
      try {
        const record = readJsonSafe(file);
        return record && ["error", "stack", "upMs", "version"].some(key => Object.hasOwn(record, key));
      } catch (error) {
        if (error.cause instanceof SyntaxError) return false;
        throw error;
      }
    }
  }
  return false;
}

function managedDirectory(parent, name, dir, backups) {
  switch (parent) {
    case "root": if (["state", "agents", "tmp", "wt", "places"].includes(name)) return name; break;
    case "state": if (["backups", "objects", "logs", "crash", "quota", "repos", "door"].includes(name)) return name; break;
    case "agents": return "agent";
    case "objects": if (/^[0-9a-f]{2}$/.test(name)) return "bucket"; break;
    case "backup": if (name === "objects") return name; break;
    case "backups":
      if (backups.has(dir) || ["manifest.json", "meta.json", "manifest.json.swb1"].some(f => stat(join(dir, f))?.isFile())) {
        return "backup";
      }
  }
}

function disposable(parent, dir, name) {
  if (parent === "tmp") return /^(?:\.?trial-|\.back-trial-|swarm-shift-[a-f0-9]+$)/.test(name);
  if (parent === "state") return /^swarm-shift-[a-f0-9]+$/.test(name);
  if (parent === "wt" || parent === "places") {
    const git = stat(join(dir, ".git"));
    return git?.isFile() || git?.isDirectory();
  }
  if (parent !== "repos" || !name.endsWith(".git")) return false;
  return stat(join(dir, "HEAD"))?.isFile() && stat(join(dir, "objects"))?.isDirectory() && stat(join(dir, "refs"))?.isDirectory();
}

export function inspectBoardCredentials(root) {
  const stateDir = join(root, "state");
  const keychain = [];
  const seen = new Set();
  const addKeychain = (account, source) => {
    const id = `keychain:orbit-swarm/${account}`;
    if (seen.has(id)) return;
    seen.add(id);
    keychain.push({ path: id, service: "orbit-swarm", account, source, board: root, kind: "keychain" });
  };
  let keyFile = null;
  if (stat(stateDir)?.isDirectory()) {
    const metaFile = join(stateDir, "keys-meta.json");
    if (stat(metaFile)?.isFile()) {
      try {
        const data = readJsonSafe(metaFile, {});
        for (const row of Object.values(data ?? {}).sort((a, b) => String(a?.name ?? "").localeCompare(String(b?.name ?? "")))) {
          if (row?.name && row.store === "keychain") addKeychain(row.name, "api_key");
        }
      } catch {}
    }
    const keysJson = join(stateDir, "keys.json");
    if (stat(keysJson)?.isFile()) keyFile = keysJson;
    const dbFile = join(stateDir, "board.db");
    if (stat(dbFile)?.isFile() && database(dbFile)) {
      try {
        using db = new DatabaseSync(dbFile, { readOnly: true });
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='node_line'").get()) {
          const record = db.prepare("SELECT own FROM node_line WHERE id=1").get();
          const own = record && JSON.parse(record.own);
          if (own?.store === "keychain" && own?.pin) {
            const account = "device-" + Buffer.from(own.pin, "hex").toString("base64url");
            addKeychain(account, "device_key");
          }
        }
      } catch {}
    }
  }
  return { keychain, keyFile };
}

export async function removeData(root, update, out, removeCredentials) {
  const stateDir = join(root, "state");
  if (stat(stateDir)?.isDirectory()) {
    const keyFiles = ["keys.json", "keys-meta.json"].map(f => stat(join(stateDir, f)));
    if (removeCredentials) await removeCredentials(root);
    else {
      const file = join(stateDir, "board.db");
      if (stat(file)?.isFile() && database(file)) try {
        using db = new DatabaseSync(file, { readOnly: true });
        if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='node_line'").get()) {
          const record = db.prepare("SELECT own FROM node_line WHERE id=1").get();
          const own = record && JSON.parse(record.own);
          if (own?.store === "keychain") {
            const { forgetIdentity } = await import("../modules/member/client.mjs");
            await forgetIdentity(file, own);
          }
        }
      } catch (cause) {
        throw Object.assign(failure("Cannot verify or remove the device key. Restore the board or unlock the keychain, then retry uninstall.", 5), { cause });
      }
      if (keyFiles.some(Boolean) && keyFiles.every(s => !s || s.isFile())) try {
        const { removed } = await removeBoardKeys({ root, stateDir });
        for (const name of removed) out.removed.push("key:" + name);
      } catch (error) {
        out.incomplete.push({ path: join(stateDir, "keys-meta.json"), error: error.message });
      }
    }
  }
  const backups = new Set(update?.boards?.filter(b => b.backup_path).map(b => resolve(root, b.backup_path)));
  function walk(dir, parent) {
    for (const item of entries(dir)) {
      const { name } = item;
      const file = join(dir, name);
      if (item.isDirectory()) {
        const next = managedDirectory(parent, name, file, backups);
        if (next) walk(file, next);
        else if (disposable(parent, file, name)) {
          fs.rmSync(file, { recursive: true });
          out.removed.push(file);
        } else out.keep(file);
      } else if ((item.isFile() || item.isSocket() || item.isFIFO()) && ownedFile(parent, name, file)) {
        out.unlink(file);
      } else out.keep(file);
    }
    out.prune(dir);
  }
  walk(root, "root");
}
