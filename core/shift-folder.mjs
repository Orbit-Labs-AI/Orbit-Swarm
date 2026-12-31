import { hash } from "node:crypto";
import path from "node:path";

export function shiftFolderPath(board, stateDir, { session, shift, lease }) {
  if (!session?.name || !lease || shift?.session !== session.name || !Number.isSafeInteger(shift.n)) throw Error("invalid agent shift");
  const key = hash("sha256", JSON.stringify([board, stateDir, session.name, shift.n, shift.key ?? null, shift.began ?? null, lease]), "hex").slice(0, 32);
  if (process.platform !== "darwin") return path.join(stateDir, "swarm-shift-" + key);
  const local = path.join(path.dirname(stateDir), "tmp", "swarm-shift-" + key);
  return Buffer.byteLength(path.join(local, "tmp")) <= 88 ? local : path.join("/private/tmp", "swarm-shift-" + key);
}
