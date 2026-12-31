import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const HEX64 = /^[a-f0-9]{64}$/;
export function broken(message, cause) {
  return Object.assign(new Error(message, { cause }), { code: "broken" });
}

export function sha256FileHex(file) {
  const hash = createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buf = Buffer.allocUnsafe(256 * 1024);
  try {
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}


export function writeAtomic(file, data, mode = 0o600) {
  const tmp = file + ".new-" + randomBytes(6).toString("hex");
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    const fd = fs.openSync(tmp, "wx", mode);
    try {
      if (typeof data === "function") data(fd);
      else fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    syncPath(path.dirname(file));
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function syncPath(file) {
  const fd = fs.openSync(file, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export function sampleRefs(file) {
  using db = new DatabaseSync(file, { readOnly: true });
  const refs = [];
  for (const [table, prefix] of [["task", "task/"], ["message", "message/"], ["artifact", "A"]]) {
    const row = db.prepare("SELECT id FROM " + table + " ORDER BY id DESC LIMIT 1").get();
    if (row) refs.push(prefix + row.id);
  }
  return refs;
}

export function inspectSnapshotDb(file, { extraDigests = [] } = {}) {
  using db = new DatabaseSync(file, { readOnly: true });
  const counts = {};
  for (const table of ["message", "task", "event", "version", "person"]) {
    counts[table] = db.prepare("SELECT count(*) n FROM " + table).get().n;
  }
  const current = db.prepare("SELECT id, life FROM board ORDER BY life DESC LIMIT 1").get();
  const id = db.prepare("SELECT value FROM setting WHERE name='board.id'").get()?.value;
  const board = current?.id ?? (id ? JSON.parse(id) : "local");
  const seq = db.prepare("SELECT coalesce(max(seq),0) seq FROM event").get().seq;
  // The object catalog already contains the physical parts of multipart objects, never the whole file.
  const expected = new Map();
  for (const { digest, bytes } of db.prepare("SELECT digest,bytes FROM object WHERE form=2").iterate()) {
    if (!HEX64.test(digest)) throw broken("invalid object digest in snapshot");
    expected.set(digest, bytes);
  }
  const info = db.prepare("SELECT form FROM object WHERE digest=?");
  for (const digest of extraDigests) {
    if (!expected.has(digest) && !info.get(digest)) throw broken("missing referenced object " + digest);
  }
  return { counts, seq, board, life: current?.life ?? 1, expected };
}
