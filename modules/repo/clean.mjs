import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdtemp, open, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { ancestor, exclusive, git, listTree, oid, raw, readRef } from "./git.mjs";

const day = 86_400_000;

export function reclaim(place, proof, now) {
  if (!proof?.exclusive || !proof.inspected || !proof.recovered || proof.busy || proof.lease || proof.uncertain ||
    proof.ignored || proof.dirty || proof.privateRefs || place.role === "user") return false;
  return ["idle", "removing"].includes(place.state) && (proof.closed || now - place.last_used > 7 * day);
}

export function canDelete(branch, remote) {
  return Boolean(branch.state === "landed" && branch.swarm_owned && branch.remote_head && !branch.fork &&
    remote.conditional && !remote.protected && remote.default !== branch.name && remote.head === branch.remote_head);
}

async function* entries(root, prefix = "") {
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    if (!prefix && entry.name === ".git") continue;
    const name = prefix + entry.name;
    if (entry.isDirectory()) yield* entries(root, name + "/");
    else yield { name, regular: entry.isFile() };
  }
}

async function regular(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > (64 << 20)) throw new Error("Unexpected workplace metadata");
  return readFile(path);
}

// Compare a quiescent place against its confirmed home receipt. Git sees only the trusted bare store and a copied index.
export async function inspect(store, place, branch) {
  const review = place.role === "verify" && !place.branch;
  const head = review ? place.commit_id : branch?.head;
  if (!head || !review && place.role !== "work" || place.sparse?.length) return;
  const meta = join(place.cwd, ".git"), ref = review ? null : "refs/heads/" + place.branch;
  if (!(await lstat(meta)).isDirectory() || (await regular(join(meta, "HEAD"))).toString().trim() !== (review ? head : "ref: " + ref)) return;
  const names = await readdir(meta);
  if (names.some(name => name.endsWith(".lock") || ["modules", "worktrees", "rebase-merge", "MERGE_HEAD", "CHERRY_PICK_HEAD"].includes(name))) return;
  if (names.includes("packed-refs")) {
    const lines = (await regular(join(meta, "packed-refs"))).toString("utf8").split("\n");
    if (lines.some(line => line.trim() && !line.startsWith("#"))) return;
  }
  if (!(await lstat(join(meta, "refs"))).isDirectory()) return;
  for await (const entry of entries(join(meta, "refs"))) {
    if (!entry.regular) return;
    if (entry.name === "swarm/trunk" && place.trunk_sha &&
      (await regular(join(meta, "refs", entry.name))).toString().trim() === place.trunk_sha) continue;
    if ("refs/" + entry.name !== ref) return;
  }
  if (ref && (await regular(join(meta, ref))).toString().trim() !== head) return;
  if (review) {
    const objects = join(meta, "objects");
    if (!(await lstat(objects)).isDirectory() || await readRef(store.dir, place.anchor_ref) !== head) return;
    for await (const entry of entries(objects)) if (!entry.regular || entry.name !== "info/alternates") return;
    if ((await regular(join(objects, "info/alternates"))).toString() !== join(store.dir, "objects") + "\n") return;
  }
  const log = (await regular(join(meta, "logs/HEAD"))).toString().trimEnd().split("\n");
  if (log.length > 256) return;
  for (const line of log) {
    const id = line.split(" ")[1];
    if (id !== place.commit_id && id !== head && !await ancestor(store.dir, id, head)) return;
  }
  const tmp = await mkdtemp(join(store.dir, "inspect-")), index = join(tmp, "index");
  try {
    const file = join(meta, "index");
    if (!(await lstat(file)).isFile()) return;
    await copyFile(file, index);
    const diff = await raw(store.dir, ["diff-index", "--cached", "--quiet", "--no-ext-diff", "--no-textconv", head, "--"],
      { index, ok: [0, 1] });
    if (diff.code) return;
  } finally { await rm(tmp, { recursive: true, force: true }); }
  const expected = new Map((await listTree(store.dir, head)).map(row => [row.path, row]));
  let bytes = 0;
  for await (const entry of entries(place.cwd)) {
    const row = expected.get(entry.name);
    if (!entry.regular || !row || !["100644", "100755"].includes(row.mode)) return;
    const handle = await open(join(place.cwd, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || Boolean(stat.mode & 0o100) !== (row.mode === "100755")) return;
      const digest = createHash("sha1").update("blob " + stat.size + "\0");
      for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
      if (digest.digest("hex") !== row.id) return;
      bytes += stat.size;
    } finally { await handle.close(); }
    expected.delete(entry.name);
  }
  if (!expected.size) return { inspected: true, recovered: true, bytes };
}

export function remove(store, place, authorize) {
  if (!/^[\w-]+$/.test(place.id) || place.store_id !== store.id || place.cwd !== join(store.root, "places", place.id) ||
    place.anchor_ref !== "refs/swarm/base/" + place.id) throw new Error("Not an owned workplace");
  return exclusive(store.dir, async () => {
    if (!authorize()) return false;
    await rm(place.cwd, { recursive: true, force: true });
    if (place.trunk_sha && place.trunk_sha !== place.commit_id) await git(store.dir, ["update-ref", "-d", "refs/swarm/return/" + place.id, oid(place.trunk_sha)]);
    await git(store.dir, ["update-ref", "-d", place.anchor_ref, oid(place.commit_id)]);
    return true;
  });
}

export function maintain(store, now, { idle, refs, room }) {
  return exclusive(store.dir, async () => {
    if (!idle()) return;
    for (const { ref, commit, closed, needed } of refs) {
      if (!/^refs\/swarm\/(?:hand|land|save)\//.test(ref) || !closed || needed) continue;
      const days = ref.startsWith("refs/swarm/save/") ? 30 : 7;
      if (now - closed >= days * day) await git(store.dir, ["update-ref", "-d", ref, oid(commit)]);
    }
    if (room && idle()) {
      await git(store.dir, ["repack", "-ad"]);
      await git(store.dir, ["prune", "--expire=24.hours.ago"]);
      return true;
    }
  });
}
