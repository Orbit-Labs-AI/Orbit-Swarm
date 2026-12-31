import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createZstdCompress } from "node:zlib";
import { alive } from "../../host/identity.mjs";

function regular(root, file) {
  if (!file || typeof file !== "string" || path.isAbsolute(file) || file.includes("\0")) return false;
  let cursor = root;
  for (const part of file.split("/")) {
    if (!part || [".", "..", ".git"].includes(part)) return false;
    cursor = path.join(cursor, part);
    const stat = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink()) return false;
  }
  return fs.statSync(cursor).isFile();
}

export async function rescue(hub, shift, { paths, screen }) {
  if (shift.state !== "closed" || shift.ended == null || shift.pid && alive(shift))
    throw Error("the workspace is not quiescent");
  const { session: name, n, cwd } = shift;
  const eligible = [], unsaved = [];
  for (const file of new Set(paths)) {
    if (regular(cwd, file) && await screen(file)) eligible.push(file);
    else unsaved.push(file);
  }
  if (!eligible.length) return { unsaved };
  const saved = await hub.modules.repo.save(hub, { name, n, cwd, paths: eligible });
  hub.emit("session.rescued", { ref: "session/" + name, by: "hub",
    data: { who: name, commit: saved.commit, files: eligible.length } });
  return { ...saved, unsaved };
}

export async function pack(folder, row) {
  if (row.state !== "closed" || !row.report?.final || row.told !== row.report.n || row.report.flight || row.report.pending)
    return false;
  const source = path.join(folder, "out"), archive = source + ".zst";
  const original = await fs.promises.lstat(source, { throwIfNoEntry: false });
  if (!original?.isFile() || original.size !== row.read) return false;
  const tmp = archive + "." + randomUUID();
  try {
    await pipeline(fs.createReadStream(source, { flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW }),
      createZstdCompress(), fs.createWriteStream(tmp, { flags: "wx", mode: 0o600, flush: true }));
    const current = await fs.promises.lstat(source);
    if (current.ino !== original.ino || current.size !== row.read || current.mtimeMs !== original.mtimeMs) return false;
    await fs.promises.rename(tmp, archive);
    await fs.promises.unlink(source);
    return true;
  } finally { await fs.promises.rm(tmp, { force: true }); }
}
