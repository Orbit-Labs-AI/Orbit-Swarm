import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { ancestor, blobs, filePath, git, listTree, oid, raw } from "./git.mjs";
import { filesOnly } from "./store.mjs";

export function pointer(text) {
  if (!text.startsWith("version https://git-lfs.github.com/spec/")) return;
  const match = /^version https:\/\/git-lfs.github.com\/spec\/v1\noid sha256:([a-f0-9]{64})\nsize (\d+)\n?$/.exec(text);
  if (match && Number.isSafeInteger(Number(match[2]))) return { id: match[1], size: Number(match[2]) };
  return false;
}

export async function links(dir, rows) {
  const config = rows.find(r => r.path === ".gitmodules");
  const pins = new Map(rows.filter(r => r.mode === "160000").map(r => [r.path, r.id]));
  if (!config && !pins.size) return [];
  if (!config || !["100644", "100755"].includes(config.mode)) throw new Error("Missing submodule definitions");
  const { out } = await raw(dir, ["config", "--no-includes", "--null", "--blob", oid(config.id), "--list"], { max: 1 << 20 });
  const items = new Map();
  for (const line of out.toString().split("\0").slice(0, -1)) {
    const field = /^submodule\.(.+)\.(url|path)\n([^\r\n]+)$/.exec(line);
    if (!field) throw new Error("A submodule must specify only a pinned path and repository");
    if (!items.has(field[1])) items.set(field[1], {});
    const item = items.get(field[1]);
    if (item[field[2]]) throw new Error("Ambiguous submodule definition");
    item[field[2]] = field[3];
  }
  const result = [];
  for (const { path, url } of items.values()) {
    const remote = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+?)(?:\.git)?$/.exec(url)?.[1];
    if (!remote || !pins.has(path)) throw new Error("Missing submodule pin or untrusted submodule URL");
    result.push({ path: filePath(path), commit: oid(pins.get(path)), remote });
    pins.delete(path);
  }
  if (pins.size) throw new Error("Missing submodule repository");
  return result;
}

async function large(user, destination, { id, size }) {
  const root = await git(user, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const source = join(root, "lfs", "objects", id.slice(0, 2), id.slice(2, 4), id);
  if (await realpath(source) !== source) throw new Error("Unsafe LFS object path");
  const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await input.stat();
    if (!stat.isFile() || size !== stat.size) throw new Error("Invalid LFS object size");
    const output = await open(destination, constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW);
    try {
      const hash = createHash("sha256");
      let bytes = 0;
      for await (const chunk of input.createReadStream({ autoClose: false })) {
        if ((bytes += chunk.length) > size) throw new Error("LFS object changed");
        hash.update(chunk);
        await output.writeFile(chunk);
      }
      if (bytes !== size || hash.digest("hex") !== id) throw new Error("Invalid LFS object digest");
    } finally { await output.close(); }
  } finally { await input.close(); }
}

export async function materialize(store, view, options, user, authorized) {
  const { commit, reads, lfs, submodules, sparse } = options;
  if (!lfs && !submodules) return;
  const rows = await listTree(store.dir, commit, reads);
  const skipped = new Set();
  if (!reads && sparse?.length) {
    const { out } = await raw(view.cwd, ["ls-files", "-t", "-z"]);
    for (const entry of out.toString().split("\0")) if (entry.startsWith("S ")) skipped.add(entry.slice(2));
  }
  if (submodules && !reads) {
    for (const link of await links(store.dir, rows)) {
      if (skipped.has(link.path)) continue;
      const target = authorized(link.remote);
      if (!target || !await ancestor(target.dir, link.commit, target.tip)) throw new Error("Unapproved submodule revision");
      const dest = join(view.cwd, link.path);
      await mkdir(dest, { recursive: true });
      await filesOnly(target.dir, dest, link.commit);
    }
  }
  if (!lfs) return;
  const { out } = await raw(store.dir, ["grep", "-l", "-z", "-F", "-e", "version https://git-lfs.github.com/spec/", oid(commit), "--",
    ...(reads ?? []).map(filePath)], { ok: [0, 1] });
  const names = new Set(out.toString().split("\0").map(s => s.slice(commit.length + 1)));
  for (const row of rows) if (!skipped.has(row.path) && names.has(row.path) && ["100644", "100755"].includes(row.mode)) {
    const [data] = await blobs(store.dir, [row.id]);
    const value = pointer(data.toString());
    if (value === false) throw new Error("Invalid LFS pointer");
    if (value) await large(user, join(view.cwd, row.path), value);
  }
}
