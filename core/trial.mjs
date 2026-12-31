import { fork } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CODE, WEB, socketAt } from "./paths.mjs";
import { knock } from "./keep-control.mjs";
import { checkIntegrityChild } from "./doctor.mjs";
import { broken, inspectSnapshotDb, sampleRefs, sha256FileHex } from "./snapshot.mjs";
import { decryptBuffer, keyIdHex, peekKeyIdHex, transformBackupFile } from "./backup-crypto.mjs";
import { applyErasuresToCopy, readErasureJournal } from "./erasure.mjs";

export function resolveProgramLaunch(dir = CODE) {
  if (!dir) dir = CODE;
  const app = fs.existsSync(path.join(dir, "app/core/main.mjs")) ? path.join(dir, "app") : dir;
  const node = ["node/bin/node", "bin/node", "node"].map(name => path.join(dir, name))
    .find(p => fs.statSync(p, { throwIfNoEntry: false })?.isFile());
  const webDir = path.join(app, "web");
  return { entry: path.join(app, "core/main.mjs"), execPath: node ?? process.execPath,
    webDir: fs.existsSync(webDir) ? webDir : WEB };
}

const timedOut = message => Object.assign(Error(message), { code: "time" });
const elapsed = from => Number(((performance.now() - from) / 1000).toFixed(3));

export async function bootTrial(dir, root, readinessMs = 20000, write = false) {
  const start = performance.now();
  const { entry, execPath, webDir } = resolveProgramLaunch(dir);
  const socket = socketAt("hub", root, root);
  if (!fs.existsSync(entry)) throw broken("missing program entry " + entry);
  const child = fork(entry, [], {
    execPath, execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: { SWARM_ROOT: root, SWARM_HOME: root, HOME: root, TMPDIR: os.tmpdir(), SWARM_PORT: "0", SWARM_WEB: webDir, SWARM_MODE: "trial" }
  });
  const exit = once(child, "exit");
  let stderr = "", timer;
  child.stderr.setEncoding("utf8").on("data", part => { stderr = (stderr + part).slice(-500); });
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(timedOut("trial readiness exceeded " + readinessMs + " ms")), readinessMs);
        child.on("message", m => { if (m === "ready") resolve(); });
      }),
      exit.then(([code, signal]) => { throw broken(`trial exited before ready (${signal ?? code}): ${stderr}`); })
    ]);
    const call = (route, body) => knock(route, body, { socket, signal: AbortSignal.timeout(Math.max(10000, Math.min(readinessMs, 15000))) });
    if ((await call("/healthz"))?.status !== 200) throw broken("trial hub /healthz did not return 200");
    if (write) {
      const note = await call("/do/log.note", { key: "trial-" + crypto.randomUUID(), args: { text: "trial-write-check" } });
      if (note?.status !== 200) throw broken("reverse trial write failed: " + (note?.text ?? "no reply"));
    }
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), 6000);
    try { await exit; } finally { clearTimeout(kill); }
  }
  if (child.exitCode !== 0) throw broken("trial did not shut down cleanly");
  return { ok: true, seconds: elapsed(start) };
}

function readFile(file) {
  try { return fs.readFileSync(file); }
  catch (error) {
    if (error.code === "ENOENT") throw broken("missing backup file " + path.basename(file), error);
    throw error;
  }
}

function materialize(dir, scratch, { key, keyStore }) {
  const src = name => path.join(dir, name);
  const dst = name => path.join(scratch, name);
  const encrypted = fs.existsSync(src("meta.json"));
  const name = "manifest.json";
  const bytes = readFile(src(encrypted ? name + ".swb1" : name));
  const secret = data => {
    const id = peekKeyIdHex(data);
    const actual = key && keyIdHex(key) === id ? key : keyStore?.getKey(id)?.key;
    if (!actual) throw broken("backup key unavailable; import recovery key first");
    return actual;
  };
  const manifest = JSON.parse(encrypted ? decryptBuffer(bytes, secret(bytes), name) : bytes);
  if (!manifest.sha256 || !manifest.counts) throw broken("incomplete backup manifest");
  const copy = file => {
    if (!encrypted) return fs.copyFileSync(src(file), dst(file), fs.constants.COPYFILE_FICLONE);
    transformBackupFile(src(file + ".swb1"), dst(file), file, { resolveKey: secret });
  };
  copy("board.db");
  if (fs.existsSync(src(encrypted ? "erased.ndjson.swb1" : "erased.ndjson"))) copy("erased.ndjson");
  if (sha256FileHex(dst("board.db")) !== manifest.sha256) throw broken("database sha256 mismatch");
  return { manifest, encrypted, secret };
}

function retainedFiles(scratch, expected) {
  const journal = readErasureJournal(path.join(scratch, "erased.ndjson"));
  if (!journal.some(row => row.digests?.length)) return expected;
  // Project on a scratch clone so verification and restore still inspect the original snapshot.
  const projection = path.join(scratch, "retained.db");
  fs.copyFileSync(path.join(scratch, "board.db"), projection, fs.constants.COPYFILE_FICLONE);
  try {
    applyErasuresToCopy(projection, null, journal);
    return inspectSnapshotDb(projection).expected;
  } finally { fs.unlinkSync(projection); }
}

export function retainedObjects(dir, options) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "retained-"));
  try {
    const { encrypted, manifest } = materialize(dir, scratch, options);
    const { expected } = inspectSnapshotDb(path.join(scratch, "board.db"));
    if (!encrypted || expected.size !== manifest.objects) throw broken("invalid second copy catalog");
    return retainedFiles(scratch, expected).keys();
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

// The trial, restore and single-item paths use this same barrier before any sample read.
export async function verifiedSnapshot(dir, scratch, options = {}) {
  const { fullHash = true, verifyMs } = options;
  const start = performance.now();
  const { manifest, encrypted, secret } = materialize(dir, scratch, options);
  const db = path.join(scratch, "board.db");
  const bytes = Math.max(fs.statSync(db).size, manifest.bytes);
  const budget = verifyMs ?? 30000 + 10000 * Math.max(1, Math.ceil(bytes / 2 ** 30));
  function remaining() {
    const ms = Math.ceil(budget - (performance.now() - start));
    if (!(ms > 0)) throw timedOut("trial verification exceeded its time budget");
    return ms;
  }
  const integrity = await checkIntegrityChild(db, { full: true, timeoutMs: remaining() });
  remaining();
  if (!integrity.ok) throw broken("integrity_check failed: " + integrity.check);
  const { counts, expected } = inspectSnapshotDb(db);
  for (const [name, count] of Object.entries(counts)) {
    if (manifest.counts[name] !== count) throw broken("row count mismatch in " + name);
  }
  if (manifest.objects !== expected.size) throw broken("object count mismatch");
  let objectsChecked = 0;
  fs.mkdirSync(path.join(scratch, "objects"), { recursive: true, mode: 0o700 });
  const files = encrypted ? retainedFiles(scratch, expected) : expected;
  for (const [digest, size] of files) {
    remaining();
    const rel = `objects/${digest.slice(0, 2)}/${digest}`;
    const file = path.join(scratch, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    if (encrypted) {
      transformBackupFile(path.join(dir, "..", rel + ".swb1"), file, rel, { resolveKey: secret });
    } else {
      const input = path.join(dir, rel);
      if (!fs.lstatSync(input, { throwIfNoEntry: false })?.isFile()) throw broken("missing object file " + digest);
      fs.copyFileSync(input, file, fs.constants.COPYFILE_FICLONE);
    }
    if (size != null && fs.statSync(file).size !== size) throw broken("object size mismatch for " + digest);
    if (fullHash || objectsChecked < 20) {
      if (sha256FileHex(file) !== digest) throw broken("object hash mismatch for " + digest);
      objectsChecked++;
    }
  }
  remaining();
  return { manifest, encrypted, counts, objectsTotal: files.size, objectsChecked };
}

export async function trial(programPath, copyDir, options = {}) {
  const { readinessMs = 20000, phase = "verify", skipBoot, reverseProgram, extraErasures = [] } = options;
  const start = performance.now();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "trial-"));
  try {
    const state = path.join(root, "state");
    fs.mkdirSync(state, { mode: 0o700 });
    const result = await verifiedSnapshot(copyDir, state, { fullHash: false, ...options });
    const db = path.join(state, "board.db");
    const journal = readErasureJournal(path.join(state, "erased.ndjson"));
    const erased = applyErasuresToCopy(db, path.join(state, "objects"), [...journal, ...extraErasures]);
    const read = sampleRefs(db);
    if (!skipBoot) {
      await bootTrial(programPath, root, readinessMs, phase === "reverse" || phase === "rollback");
      if (reverseProgram) result.reverse = await bootTrial(reverseProgram, root, readinessMs, true);
    }
    return { ...result, ok: true, erased, read, seconds: elapsed(start) };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
