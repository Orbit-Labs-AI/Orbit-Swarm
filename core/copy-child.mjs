import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";

function objects(db, columns, root) {
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='object'").get();
  if (!table && !columns.length) return { pins: [], external: [] };
  const refs = columns.map(ref => {
    if (!/^\w+\.\w+$/.test(ref)) throw Error("invalid digest column");
    const [name, key] = ref.split(".");
    const live = ref === "version.digest" ? "AND thin IS NULL AND erased IS NULL" : "";
    return `SELECT "${key}" FROM "${name}" WHERE "${key}" IS NOT NULL ${live}`;
  });
  refs.push("SELECT digest FROM object WHERE form=2", "SELECT digest FROM pin", "SELECT part.digest FROM part JOIN needed ON part.whole = needed.digest");
  const rows = db.prepare(`WITH RECURSIVE needed(digest) AS (${refs.join(" UNION ")})
    SELECT n.digest, o.form, o.bytes, (SELECT sum(p.bytes) FROM part p WHERE p.whole=n.digest) AS parts
    FROM needed n LEFT JOIN object o ON n.digest=o.digest`);
  const pins = [], external = [];
  for (const { digest, form, bytes, parts } of rows.iterate()) {
    if (!/^[a-f0-9]{64}$/.test(digest) || form == null || form === 3 && parts !== bytes) throw Error("missing content in the copy");
    pins.push(digest);
    if (form !== 2) continue;
    const info = fs.lstatSync(path.join(root, digest.slice(0, 2), digest));
    if (!info.isFile() || info.size !== bytes) throw Error("missing content in the copy");
    external.push(digest);
  }
  return { pins, external };
}

function verify(file, { columns, root }) {
  using db = new DatabaseSync(file);
  const log = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  if (log.busy || log.log > 0) throw Error("the copy is busy");
  db.exec("PRAGMA journal_mode=DELETE");
  if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") throw Error("invalid database copy");
  const head = db.prepare("SELECT coalesce(max(seq),0) AS seq FROM event").get().seq;
  const vector = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='head'").get()
    ? Object.fromEntries(db.prepare("SELECT name,n FROM head").all().map(row => [row.name, row.n])) : {};
  const { pins, external } = objects(db, columns, root);
  return { head, vector, pins, objects: external, bytes: fs.statSync(file).size };
}

function lowerPriority() {
  try {
    if (os.getPriority() < os.constants.priority.PRIORITY_LOW) os.setPriority(os.constants.priority.PRIORITY_LOW);
  } catch {}
}

process.once("message", input => {
  const { source, file, clone, verifyOnly } = input;
  try {
    if (verifyOnly) {
      lowerPriority();
    } else if (clone) {
      const flags = fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE_FORCE;
      for (const suffix of ["", "-wal"]) fs.copyFileSync(source + suffix, file + suffix, flags);
      process.send({ cloned: true });
    } else {
      lowerPriority();
      using db = new DatabaseSync(source, { readOnly: true });
      db.prepare("VACUUM INTO ?").run(file);
    }
    process.send(verify(file, input));
  } catch (error) {
    process.send({ error: error.message, code: error.code });
  } finally { process.disconnect(); }
});
process.send({ ready: true });
