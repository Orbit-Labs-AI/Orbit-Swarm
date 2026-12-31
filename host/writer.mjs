import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const digest = parts => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const owner = ({ board, session, n }) => {
  if (!board || !session || !Number.isSafeInteger(n) || n < 1) throw Error("invalid writer owner");
  return digest([board, session, n]);
};

export function writerKey(store, talk) {
  if (!talk || typeof talk !== "string") throw Error("missing conversation");
  return digest([fs.realpathSync(store), talk]);
}

function location(home, key) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error("invalid writer key");
  return path.join(home, "writers", key);
}

// A directory with exactly one owner marker is published in one rename. An old
// owner can never remove or transfer the new owner's differently named marker.
export function claim(home, key, shift) {
  const dir = location(home, key), id = owner(shift);
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(dir + ".");
  fs.writeFileSync(path.join(stage, id), "", { flag: "wx", mode: 0o600, flush: true });
  try {
    fs.renameSync(stage, dir);
    return true;
  } catch (error) {
    fs.unlinkSync(path.join(stage, id));
    fs.rmdirSync(stage);
    if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
    return fs.existsSync(path.join(dir, id));
  }
}

export function transfer(home, key, from, to) {
  const dir = location(home, key);
  fs.renameSync(path.join(dir, owner(from)), path.join(dir, owner(to)));
}

export function relinquish(home, key, shift) {
  const dir = location(home, key);
  try { fs.unlinkSync(path.join(dir, owner(shift))); }
  catch (error) { if (error.code === "ENOENT") throw Error("not the writer owner"); throw error; }
  try { fs.rmdirSync(dir); }
  catch (error) {
    // Another board may already have atomically replaced the now-empty directory.
    if (error.code !== "ENOTEMPTY") throw error;
  }
}
