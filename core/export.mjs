import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker, workerData, parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { copy } from "./copy.mjs";
import { applyErasuresToCopy, readErasureJournal } from "./erasure.mjs";
import { atTerminal } from "./rights.mjs";
import { problemOf } from "./answer.mjs";
import { machineName, stateDirOf } from "./move.mjs";
import { Objects } from "./object.mjs";
import { formatSha256Sums, sha256File } from "./release.mjs";
import { mask } from "./scrub.mjs";
import { Store } from "./store.mjs";

const ALLOWED_EXPORT_TABLES = Object.freeze(["zone", "task", "edge", "message", "artifact", "version", "period", "board", "type", "tag", "event"]);
const FORBIDDEN_COLUMNS = new Set(["key", "token", "secret", "password", "private_key", "privateKey", "pin", "credential", "cookie", "auth", "bearer", "session_key"]);

export function validateExportDestination(destDir, { allowedBase = null } = {}) {
  if (!destDir || typeof destDir !== "string" || destDir.includes("\0")) {
    throw problemOf("usage", "export requires a valid local destination directory path");
  }
  const resolved = path.resolve(destDir);
  if (fs.existsSync(resolved)) {
    const lst = fs.lstatSync(resolved);
    if (lst.isSymbolicLink()) throw problemOf("right", "export destination cannot be a symbolic link");
    if (!lst.isDirectory()) throw problemOf("clash", "export destination exists and is not a directory");
    if (fs.readdirSync(resolved).length > 0) throw problemOf("clash", "export destination must be a fresh empty directory");
  }
  // Canonicalize through the nearest existing ancestor so OS symlinks (e.g. /var -> /private/var) match
  // while any symlink escaping allowedBase is rejected.
  let cur = resolved;
  while (cur && cur !== path.dirname(cur) && !fs.existsSync(cur)) cur = path.dirname(cur);
  const canonical = fs.existsSync(cur)
    ? path.join(fs.realpathSync(cur), path.relative(cur, resolved))
    : resolved;
  if (allowedBase) {
    const baseReal = fs.realpathSync(path.resolve(allowedBase));
    const rel = path.relative(baseReal, canonical);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw problemOf("right", "export destination escapes allowed local directory");
    }
  }
  return canonical;
}


function cleanDatabase(source, destination) {
  using src = new DatabaseSync(source, { readOnly: true });
  using dst = new DatabaseSync(destination);
  dst.exec("BEGIN IMMEDIATE");
  for (const table of ALLOWED_EXPORT_TABLES) {
    const fields = src.prepare(`PRAGMA table_info("${table}")`).all()
      .filter(c => !FORBIDDEN_COLUMNS.has(c.name) && c.name !== "detail");
    if (!fields.length) continue;
    const names = fields.map(c => c.name);
    const keys = fields.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => '"' + c.name + '"');
    const columns = fields.map(c => '"' + c.name + '" ' + (c.type || "TEXT"));
    if (keys.length) columns.push("PRIMARY KEY (" + keys.join(",") + ")");
    dst.exec(`CREATE TABLE "${table}" (${columns.join(",")})`);
    const insert = dst.prepare(`INSERT INTO "${table}" VALUES (${fields.map(() => "?")})`);
    const filters = ["held", "erased"].filter(name => names.includes(name)).map(name => "NOT coalesce(" + name + ",0)");
    if (table === "message" && names.includes("plan")) filters.push("NOT coalesce(json_extract(plan,'$.erased'),0)");
    if (table === "version") filters.push("cause IS NOT 'guard'", "entry IN (SELECT id FROM artifact WHERE NOT coalesce(held,0))");
    const where = filters.length ? " WHERE " + filters.join(" AND ") : "";
    const list = names.map(name => '"' + name + '"').join(",");
    for (const row of src.prepare(`SELECT ${list} FROM "${table}"${where}`).iterate()) {
      insert.run(...names.map(name => typeof row[name] === "string" && ["text", "title", "body", "note", "why"].includes(name)
        ? mask(row[name]) : row[name]));
    }
  }
  dst.exec("COMMIT");
  if (dst.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") throw problemOf("broken", "invalid exported board");
}

function textFiles(db, folder, name, query, render) {
  const json = fs.openSync(path.join(folder, name + ".jsonl"), "wx");
  let md, count = 0;
  try {
    if (render) md = fs.openSync(path.join(folder, name + ".md"), "wx");
    for (const row of db.prepare(query).iterate()) {
      fs.writeFileSync(json, JSON.stringify(row) + "\n");
      if (render) fs.writeFileSync(md, render(row) + "\n\n");
      count++;
    }
  } finally {
    fs.closeSync(json);
    if (md != null) fs.closeSync(md);
  }
  return count;
}

async function build({ snapshot, objectsRoot, entries, dest, now }) {
  applyErasuresToCopy(snapshot, null, entries);
  const file = path.join(dest, "board.sqlite"), files = path.join(dest, "files");
  fs.mkdirSync(files, { recursive: true, mode: 0o700 });
  cleanDatabase(snapshot, file);
  using db = new DatabaseSync(file, { readOnly: true });
  const messages = textFiles(db, dest, "messages", "SELECT * FROM message ORDER BY id", m =>
    `## #${m.id} (${m.kind}) — ${m.sender} [${new Date(m.at).toISOString()}]\n\n${m.text ?? ""}`);
  const tasks = textFiles(db, dest, "tasks", "SELECT * FROM task ORDER BY number", t =>
    `## T${t.number}: ${t.title ?? ""}\n- ID: ${t.id} | Zone: ${t.zone ?? ""} | State: ${t.state}`);
  const audit = textFiles(db, dest, "audit", "SELECT seq,at,kind,ref,zone,by,level,class,text,data FROM event ORDER BY seq");
  const source = new Store(snapshot, { readOnly: true });
  const objects = new Objects({ store: source, now: () => now });
  objects.root = objectsRoot;
  let count = 0;
  try {
    // Export only digests visible in the filtered business tables, never the entire cache.
    const refs = db.prepare(`SELECT digest FROM artifact WHERE digest IS NOT NULL
      UNION SELECT digest FROM version WHERE digest IS NOT NULL AND thin IS NULL`);
    for (const { digest } of refs.iterate()) {
      objects.path(digest);
      await fs.promises.writeFile(path.join(files, digest), objects.stream(digest), { flag: "wx", mode: 0o600 });
      count++;
    }
  } finally { source.close(); }
  fs.writeFileSync(path.join(dest, "README.txt"), [
    "Orbit Swarm — Open-Format Archive Export (S149)", "Exported at: " + new Date(now).toISOString(),
    `Counts: ${messages} messages, ${tasks} tasks, ${audit} audit events, ${count} files.`,
    "Files: board.sqlite, messages.jsonl, messages.md, tasks.jsonl, tasks.md, audit.jsonl, files/, SHA256SUMS.",
    "Verify: shasum -a 256 -c SHA256SUMS (macOS) or sha256sum -c SHA256SUMS (Linux).",
    "Future erasures on the live server CANNOT reach this detached archive.", ""
  ].join("\n"));
  const hashes = [];
  let bytes = 0;
  for (const rel of fs.readdirSync(dest, { recursive: true })) {
    const full = path.join(dest, rel), stat = fs.statSync(full);
    if (!stat.isFile()) continue;
    bytes += stat.size;
    hashes.push({ file: rel, sha256: sha256File(full) });
  }
  const sums = formatSha256Sums(hashes);
  fs.writeFileSync(path.join(dest, "SHA256SUMS"), sums);
  return { files: hashes.length + 1, bytes: bytes + Buffer.byteLength(sums), counts: { messages, tasks, audit, objects: count } };
}

if (workerData?.archive) parentPort.postMessage(await build(workerData.archive));

export async function copyInto(src, dest) {
  await fs.promises.mkdir(dest, { recursive: true });
  for (const name of await fs.promises.readdir(src)) {
    await fs.promises.cp(path.join(src, name), path.join(dest, name), { recursive: true, force: false, errorOnExist: true });
  }
}

export async function exportBoard(hub, destDir, caller, options = {}) {
  if (!atTerminal(caller)) throw problemOf("right", "only the local installation owner in person may export the board");
  const dest = validateExportDestination(destDir, options);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-export-"));
  let snapshot, worker, timer;
  try {
    snapshot = await copy(hub, scratch);
    const entries = readErasureJournal(path.join(stateDirOf(hub), "erased.ndjson")).concat(options.extraErasures ?? []);
    const archive = { snapshot: snapshot.file, objectsRoot: hub.objects.root, dest: path.join(scratch, "out"),
      entries, now: hub.now() };
    worker = new Worker(import.meta.filename, { workerData: { archive }, execArgv: [] });
    const [result] = await Promise.race([
      once(worker, "message"),
      new Promise((_, reject) => { timer = setTimeout(() => reject(problemOf("time", "archive timed out")), 300000); })
    ]);
    await copyInto(archive.dest, dest);
    const { files, bytes } = result;
    hub.emit("hub.exported", { ref: "machine/" + machineName(hub), by: "hub", level: 1, class: "data",
      text: `Exported open-format archive (${files} files, ${bytes} bytes).`, data: { files, bytes } });
    return { ...result, ok: true, serviceRunning: true, next: "shasum -a 256 -c SHA256SUMS",
      say: `Exported ${files} files. Future erasures cannot reach this archive. Live service stays running.` };
  } finally {
    clearTimeout(timer);
    await worker?.terminate();
    snapshot?.release();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export function exchange(state, key) {
  if (!/^archive-[a-f0-9-]{36}$/.test(key)) throw problemOf("usage", "use the local archive command");
  const dir = path.join(state, key);
  if (!fs.lstatSync(dir).isDirectory()) throw problemOf("right", "invalid local archive directory");
  return dir;
}

export async function decommission(hub, { confirm = false, stateDir = null, now = hub.now() } = {}, caller = null) {
  if (!atTerminal(caller)) throw problemOf("right", "only the local installation owner in person may decommission this server");
  if (confirm !== true) throw problemOf("usage", "decommission requires explicit human confirmation (confirm: true)");
  const targetState = stateDir ?? stateDirOf(hub);
  fs.mkdirSync(targetState, { recursive: true, mode: 0o700 });
  const recipients = [...new Set([...(hub.peer?.ids() ?? []), ...(hub.live.memberLines?.keys() ?? [])])];
  const signal = AbortSignal.timeout(4000);
  const answers = await Promise.allSettled(recipients.map(async id => {
    for await (const reply of hub.ask(id, "bye", { why: "retired", at: now }, { signal })) return reply.ok === true;
    return false;
  }));
  const pending = recipients.filter((_, i) => answers[i].status !== "fulfilled" || !answers[i].value);
  fs.writeFileSync(path.join(targetState, "hub.down"), new Date(now).toISOString() + " retired\n", { mode: 0o600 });
  hub.tx(() => {
    hub.emit("hub.stopped", { ref: "machine/" + machineName(hub), zone: null, by: "hub", level: 0, class: "hub", text: "Server retired by owner.", data: { why: "retired" } });
    hub.store.run("INSERT INTO setting (name, value) VALUES ('server.retired', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value", JSON.stringify({ at: now, why: "retired" }));
    for (const tbl of ["server_key_state", "key_ack", "identity", "front"]) {
      if (hub.store.value("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", tbl)) hub.store.run(`DELETE FROM "${tbl}"`);
    }
  });
  await hub.flushed();
  return { ok: true, why: "retired", stoppedMarker: true, keysRetired: true, pending,
    say: pending.length ? "The server retired without confirmation from " + pending.join(", ") + "." : "The server and its keys have been retired.",
    next: "swarm service off" };
}
