import { execFile } from "node:child_process";
import { stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
const STUCK_LOCK_MS = 10 * 60_000;

async function oldestGit() {
  // Only a process already alive at the last write can have created this lock. Include stopped processes.
  const { stdout } = await execFileAsync("ps", ["-eo", "etime=,comm="], { timeout: 1500, maxBuffer: 1024 * 1024 });
  let oldest = 0;
  for (const line of stdout.split("\n")) {
    if (!/(?:\s|\/)git$/.test(line.trimEnd())) continue;
    const time = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s/.exec(line);
    if (!time) return Infinity;
    const [, days = 0, hours = 0, minutes, seconds] = time;
    oldest = Math.max(oldest, (days * 86400 + hours * 3600 + minutes * 60 + Number(seconds) + 1) * 1000);
  }
  return oldest;
}

export async function checkStuckIndexLocks(hub, config, local = hub.tables.repo_local?.get(config.id)) {
  if (!config || hub.closing) return [];
  if (hub.modules.human?.halted?.(hub, { zone: config.zone })?.length) return [];
  const targets = [];
  if (local?.user_path) targets.push(join(local.user_path, ".git", "index.lock"));
  try {
    const store = storeOf(hub, config);
    if (store?.dir) targets.push(join(store.dir, "index.lock"));
  } catch {}
  for (const p of hub.tables.place?.all("WHERE repo=? AND state!='removed'", config.id) ?? []) {
    if (p.cwd) targets.push(join(p.cwd, ".git", "index.lock"));
  }
  const now = hub.now(), stale = [];
  for (const lockFile of targets) {
    const info = await stat(lockFile).catch(() => null);
    if (!info?.isFile()) continue;
    const ageMs = now - info.mtimeMs;
    if (ageMs >= STUCK_LOCK_MS) stale.push({ ageMs, ageMin: Math.round(ageMs / 60_000) });
  }
  if (!stale.length) return [];
  let oldest;
  try { oldest = await oldestGit(); }
  catch (error) {
    hub.fault("checking for a live Git lock owner", error);
    return [];
  }
  const opened = [];
  for (const item of stale) {
    if (oldest >= item.ageMs) continue;
    const res = hub.modules.trouble?.take?.(hub, {
      kind: "repo.locked",
      level: 2,
      class: "repository",
      code: "locked",
      thing: "repo/" + config.zone,
      ref: "repo/" + config.id,
      zone: config.zone,
      by: "hub",
      text: `Repository ${config.id} has a stuck git index.lock (${item.ageMin} min old, no Git process old enough to own it; left untouched).`,
      data: { repo: config.id, ageMin: item.ageMin }
    });
    if (res?.trouble) opened.push(res.trouble);
  }
  return opened;
}

export function isBrokenObjectsError(error) {
  const msg = String(error?.stderr ?? error?.message ?? error ?? "");
  return /bad object|missing (?:blob|tree|commit|object)|corrupt(?:ed)? (?:loose )?object|object file .* is empty|invalid sha1|loose object .* is corrupt/i.test(msg);
}

export async function checkRepoObjects(hub, config, { dir } = {}) {
  if (!config || hub.closing || hub.store?.readOnly || hub.rest) return { ok: true };
  let repoDir = dir;
  if (!repoDir) {
    try { repoDir = storeOf(hub, config)?.dir; } catch { repoDir = null; }
  }
  if (!repoDir) return { ok: true };
  try {
    await execFileAsync("git", ["-C", repoDir, "fsck", "--no-dangling", "--no-progress"], {
      timeout: 30_000, maxBuffer: 2 * 1024 * 1024,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", GIT_TERMINAL_PROMPT: "0" }
    });
    return { ok: true };
  } catch (error) {
    const detail = String(error.stderr || error.stdout || error.message || "git fsck failed").trim().slice(0, 2000);
    hub.emit("repo.failed", {
      zone: config.zone, ref: "repo/" + config.id, by: "hub", level: 3,
      class: "repository", code: "objects.broken", thing: "repo/" + config.id,
      text: `Repository ${config.id} reported damaged or missing Git objects.`,
      detail, data: { repo: config.id, code: "objects.broken" }
    });
    return { ok: false, detail };
  }
}
import { maintain } from "./clean.mjs";
import { git } from "./git.mjs";
import { cleanup, storeOf } from "./workplace.mjs";

const hour = 3_600_000;

function expiry(hub, store, ref) {
  const [, , kind, id] = ref.split("/");
  let tasks;
  if (kind === "land") {
    const landing = hub.tables.landing.get(Number(id));
    if (!landing?.ended || landing.store_id !== store.id) return;
    tasks = hub.tables.landing_item.all("WHERE landing=?", landing.id).map(i => i.task);
  } else tasks = [id.replaceAll("%2F", "/")];
  if (!tasks.length) return;
  let closed = 0;
  for (const task of tasks) {
    const row = hub.tables.task.get(task);
    if (!row?.finished || !["dropped", "done"].includes(row.state) ||
        hub.tables.place.count("task=? AND state!='removed'", task) ||
        hub.store.value("SELECT count(*) FROM landing_item i JOIN landing l ON l.id=i.landing WHERE i.task=? AND l.ended IS NULL", task)) return;
    closed = Math.max(closed, row.finished);
  }
  return closed;
}

async function enoughRoom(store) {
  const { bavail, bsize } = await statfs(store.dir);
  const sizes = await git(store.dir, ["count-objects", "-v"]);
  const blocks = [...sizes.matchAll(/^size(?:-pack)?: (\d+)$/gm)].map(match => Number(match[1]));
  return blocks.length === 2 && bavail * bsize > (blocks[0] + blocks[1]) * 2048 + 10 * 1024 ** 3;
}

async function sweep(hub, local) {
  const config = hub.tables.repo.get(local.id);
  if (!config || hub.closing) return;
  const store = storeOf(hub, config);
  const idle = () => !hub.closing && !hub.tables.landing.count("store_id=? AND ended IS NULL", store.id) &&
    !hub.tables.place.count("store_id=? AND state IN ('creating','saving','removing')", store.id) &&
    ![...(hub.live.repo?.lines?.keys() ?? [])].some(key => key.startsWith(store.id + ":"));
  await checkStuckIndexLocks(hub, config, local);
  await cleanup(hub);
  if (!idle()) return;
  const list = await git(store.dir, ["for-each-ref", "--format=%(refname) %(objectname)",
    "refs/swarm/hand", "refs/swarm/save", "refs/swarm/land"]);
  const refs = list.split("\n").filter(Boolean).map(line => {
    const [ref, commit] = line.split(" ");
    return { ref, commit, closed: expiry(hub, store, ref) };
  });
  const room = (local.packed == null || local.packed + 24 * hour <= hub.now()) && await enoughRoom(store);
  const packed = await maintain(store, hub.now(), { idle, refs, room });
  if (packed) hub.tx(() => hub.tables.repo_local.set(local.id, { packed: hub.now() }));
}

export const due = {
  "repo.expire": { table: "repo_copy", at: "until", open: "1", run(hub, row) { hub.tables.repo_copy.drop(row.id); } },
  "repo.maintain": { table: "repo_local", at: "next", open: "next IS NOT NULL", run(hub, local) {
    hub.tables.repo_local.set(local.id, { next: hub.now() + hour });
    hub.after(() => {
      const tasks = hub.live.repoMaintenance ??= new Set();
      const work = sweep(hub, local).finally(() => tasks.delete(work));
      tasks.add(work);
      return work;
    });
  } }
};
