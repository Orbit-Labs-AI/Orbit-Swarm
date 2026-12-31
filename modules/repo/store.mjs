import { hash } from "node:crypto";
import { compressTarGz, packTar } from "../../core/tar.mjs";
import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ancestor, blobs, branch, commitTree, exclusive, filePath, git, listTree, oid, raw, readRef, update, zero } from "./git.mjs";
export { update } from "./git.mjs";

async function modes(dir, tip) {
  const probe = async extra => !(await raw(dir, ["merge-tree", "--write-tree", ...extra, tip, tip], { ok: [0, 129] })).code;
  if (!await probe([])) throw new Error("Install Git with merge-tree --write-tree support");
  return { replay: await probe(["--merge-base=" + tip]), quiet: await probe(["--quiet"]) };
}

export async function openStore(root, source, base) {
  const user = await realpath(source), heads = "refs/heads/" + branch(base);
  const roots = (await git(user, ["rev-list", "--max-parents=0", heads])).split("\n").sort();
  const id = hash("sha256", JSON.stringify([user, roots])), parent = join(root, "state", "repos");
  const dir = join(parent, id + ".git"), ref = "refs/heads/swarm/" + base;
  return exclusive(dir, async () => {
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const existing = await lstat(dir).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!existing) {
      const tmp = await mkdtemp(join(parent, ".init-"));
      try {
        await git(parent, ["clone", "--bare", "--no-tags", "--single-branch", "--branch", base, "--",
          pathToFileURL(user).href, tmp], { file: true });
        await git(tmp, ["config", "gc.auto", "0"]);
        await git(tmp, ["config", "maintenance.auto", "false"]);
        await git(tmp, ["remote", "remove", "origin"]);
        await rename(tmp, dir);
      } finally { await rm(tmp, { recursive: true, force: true }); }
    } else if (!existing.isDirectory()) throw new Error("Invalid store");
    let tip = await readRef(dir, ref);
    if (!tip) {
      tip = await readRef(dir, heads);
      if (!tip) {
        await git(dir, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance",
          pathToFileURL(user).href, heads + ":" + heads], { file: true });
        tip = await readRef(dir, heads);
      }
      await update({ dir }, ref, tip);
    }
    return { root, id, dir, base, ref, tip, ...await modes(dir, tip) };
  });
}

function digest(rows) {
  return "sha256:" + hash("sha256", JSON.stringify(rows));
}

export async function input(store, { commit, paths }) {
  return digest(await listTree(store.dir, commit, paths));
}

async function files(dir, commit, reads, take) {
  const rows = await listTree(dir, commit, reads);
  if (rows.some(r => !["100644", "100755"].includes(r.mode))) throw new Error("Check inputs must be regular files");
  for (let i = 0; i < rows.length; i += 64) {
    const part = rows.slice(i, i + 64);
    const data = await blobs(dir, part.map(row => row.id));
    for (const [j, row] of part.entries())
      await take({ path: row.path, data: data[j], mode: row.mode === "100755" ? 0o755 : 0o644 });
  }
  return digest(rows);
}

export async function filesOnly(dir, cwd, commit, reads) {
  return files(dir, commit, reads, async ({ path, data, mode }) => {
    const dest = join(cwd, path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, data, { flag: "wx", mode });
  });
}

export async function archive(dir, commit, reads, subpath) {
  const prefix = subpath?.replace(/\/$/, ""), rows = [];
  let bytes = 0;
  await files(dir, commit, reads ?? (prefix ? [prefix] : undefined), row => {
    if (prefix && !row.path.startsWith(prefix + "/")) throw Error("A check cannot export outside its repository binding");
    bytes += row.data.length + 1024;
    if (bytes > 64 * 1024 ** 2) throw Error("The check export is too large. Limit its inputs with reads.");
    rows.push(row);
  });
  const sourceDate = reads?.length ? 0 : Number(await git(dir, ["show", "-s", "--format=%ct", oid(commit)]));
  return { data: compressTarGz(packTar(rows)), sourceDate };
}

export function borrow(store, { id, commit, branch: name, sparse, reads, trunk, snapshot }) {
  if (!/^[\w-]+$/.test(id) || typeof id !== "string") throw new Error("Invalid place ID");
  const cwd = join(store.root, "places", id), anchor = "refs/swarm/base/" + id;
  const extra = trunk && trunk !== commit ? "refs/swarm/return/" + id : null;
  let returning = false;
  const remove = async () => {
    await rm(cwd, { recursive: true, force: true });
    if (returning) await git(store.dir, ["update-ref", "-d", extra, oid(trunk)]);
    if (!reads) await git(store.dir, ["update-ref", "-d", anchor, oid(commit)]);
  };
  return exclusive(store.dir, async () => {
    await mkdir(dirname(cwd), { recursive: true, mode: 0o700 });
    await mkdir(cwd, { mode: 0o700 });
    let pinned = false;
    try {
      let removed;
      const view = { id, cwd, git: !reads, drop: () => removed ??= exclusive(store.dir, remove) };
      if (reads) return { ...view, input: await filesOnly(store.dir, cwd, commit, reads) };
      await update(store, anchor, commit);
      pinned = true;
      await git(cwd, ["init", "-q"]);
      if (extra) {
        await update(store, extra, oid(trunk));
        returning = true;
      }
      const objects = name ? undefined : join(store.dir, "objects");
      if (objects) {
        if (/[\r\n]/.test(objects)) throw new Error("Invalid object path");
        await writeFile(join(cwd, ".git/objects/info/alternates"), objects + "\n", { flag: "wx" });
      } else {
        await git(cwd, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--no-auto-maintenance",
          "--", pathToFileURL(store.dir).href, oid(commit), ...(extra ? [oid(trunk)] : [])], { file: true });
      }
      if (sparse?.length) await git(cwd, ["sparse-checkout", "set", "--cone", "--", ...sparse.map(p => filePath(p.replace(/\/$/, "")))]);
      await git(cwd, ["checkout", "-q", ...(name ? ["-b", branch(name)] : ["--detach"]), oid(commit), "--"]);
      if (trunk) await update({ dir: cwd }, "refs/swarm/trunk", oid(trunk));
      if (snapshot) {
        const history = await git(cwd, ["rev-list", "--parents", "--first-parent", "-2", oid(commit)]);
        const [working, staged] = history.split("\n").map(line => line.split(" "));
        if (working.length !== 2 || staged?.length !== 2 || working[1] !== staged[0] ||
          !await ancestor(cwd, snapshot.base, staged[1])) throw new Error("Incomplete staged and working snapshot");
        if (snapshot.resumeIndex) {
          // A mixed reset preserves sparse index flags without touching the working snapshot.
          await git(cwd, ["reset", "--mixed", "-q", staged[0]]);
          await git(cwd, ["reset", "--soft", staged[1]]);
        } else {
          const [workingTree, baseTree] = (await git(cwd, ["rev-parse", working[0] + "^{tree}", staged[1] + "^{tree}"])).split("\n");
          const head = workingTree === baseTree ? staged[1] :
            await commitTree(cwd, workingTree, [staged[1]], `Unfinished work from round ${snapshot.round ?? 1}\n`);
          await git(cwd, ["reset", "--hard", head]);
        }
      }
      return { ...view, anchor, objects };
    } catch (error) {
      if (pinned) await remove();
      else await rm(cwd, { recursive: true, force: true });
      throw error;
    }
  });
}

async function rewrite(store, base, deletes, adds) {
  const dir = store.dir, tmp = await mkdtemp(join(store.scratch ?? dir, "index-")), options = { index: join(tmp, "copy") };
  try {
    await git(dir, ["read-tree", oid(base)], options);
    const records = [...deletes.map(p => "0 " + zero + "\t" + p + "\0"), ...adds.map(r => r.mode + " " + r.id + "\t" + r.path + "\0")];
    await git(dir, ["update-index", "-z", "--index-info"], { ...options, stdin: records.join("") });
    return await commitTree(dir, await git(dir, ["write-tree"], options), [base], "Isolated check input\n");
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

export async function only(store, { base, from, paths }) {
  const old = await listTree(store.dir, base, paths);
  return rewrite(store, base, old.map(r => r.path), await listTree(store.dir, from, paths));
}

export async function patched(store, { commit, file, text }) {
  const [row] = await listTree(store.dir, commit, [filePath(file)]);
  if (row?.path !== file || !["100644", "100755"].includes(row.mode)) throw new Error("Patch needs an existing regular file");
  const id = await git(store.dir, ["hash-object", "-w", "--stdin"], { stdin: text });
  return rewrite(store, commit, [], [{ ...row, id }]);
}

export async function change(store, { base, commit }) {
  const { out } = await raw(store.dir, ["diff", "--no-ext-diff", "--no-textconv", "--binary", oid(base), oid(commit), "--"]);
  return (await git(store.dir, ["patch-id", "--stable"], { stdin: out })).split(" ")[0] || null;
}

export async function changes(store, { base, commit, lines = false }) {
  const { out } = await raw(store.dir, ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color",
    "--raw", "-z", "--patch", "--unified=0", oid(base), oid(commit), "--"]);
  if (!out.length) return [];
  const end = out.indexOf("\0\0");
  if (end < 0) throw new Error("Incomplete changed file list");
  const names = new TextDecoder("utf-8", { fatal: true }).decode(out.subarray(0, end)).split("\0").filter((_, i) => i % 2);
  const patches = out.toString("utf8", end + 2).split(/^diff --git /m).slice(1);
  if (patches.length !== names.length) throw new Error("Cannot match patches to paths");
  return names.map((path, i) => {
    if (lines) {
      const at = patches[i].indexOf("\n@@ ");
      const rows = at < 0 ? [] : patches[i].slice(at).split("\n");
      const of = prefix => rows.filter(line => line.startsWith(prefix)).map(line => line.slice(1));
      return { path, removed: of("-"), added: of("+") };
    }
    const added = [];
    let removed = 0;
    for (const [, del = "1", start, count = "1"] of patches[i].matchAll(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
      removed += Number(del);
      for (let line = Number(start); line < Number(start) + Number(count); line++) added.push(line);
    }
    return { path, removed, added, ...(/^new file mode /m.test(patches[i]) && { created: true }) };
  });
}

export async function changed(store, base, commit) {
  const { out } = await raw(store.dir, ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", oid(base), oid(commit), "--"]);
  return out.toString().split("\0").slice(0, -1);
}

function parseMergeTree(code, out, mapName) {
  const [tree, ...rest] = out.toString().split("\0");
  if (!code) return { tree: oid(tree) };
  const conflict = rest.slice(0, rest.indexOf(""));
  return { conflict: mapName ? conflict.map(mapName) : conflict };
}

// Git 2.38-2.39 (e.g. Debian 12 Git 2.39.5) supports merge-tree --write-tree but
// lacks --merge-base. Synthesize three unreachable commits rooted at common^{tree}
// so merge-tree's ORT engine performs the identical three-way merge without touching
// refs, index, or any working tree.
async function replayMergeTree(store, base, commit, common) {
  const baseId = oid(base), commitId = oid(commit), commonId = oid(common);
  const [commonTree, baseTree, commitTreeId] = (
    await git(store.dir, ["rev-parse", commonId + "^{tree}", baseId + "^{tree}", commitId + "^{tree}"])
  ).split("\n");
  const opts = { checkDate: "2000-01-01T00:00:00Z" };
  const root = await commitTree(store.dir, commonTree, [], "merge-base\n", opts);
  const [left, right] = await Promise.all([
    commitTree(store.dir, baseTree, [root], "ours\n", opts),
    commitTree(store.dir, commitTreeId, [root], "theirs\n", opts),
  ]);
  const { code, out } = await raw(store.dir, ["merge-tree", "--write-tree", "--name-only", "-z", left, right], { ok: [0, 1] });
  const mapName = name => name.replace("~" + left, "~" + baseId).replace("~" + right, "~" + commitId);
  return parseMergeTree(code, out, mapName);
}

export async function mergeTree(store, base, commit, common) {
  if (common) {
    if (!store.replay) return replayMergeTree(store, base, commit, common);
    const { code, out } = await raw(store.dir, ["merge-tree", "--write-tree", "--name-only", "-z",
      "--merge-base=" + oid(common), oid(base), oid(commit)], { ok: [0, 1, 129] });
    if (code === 129) {
      store.replay = false;
      return replayMergeTree(store, base, commit, common);
    }
    return parseMergeTree(code, out);
  }
  const { code, out } = await raw(store.dir, ["merge-tree", "--write-tree", "--name-only", "-z",
    oid(base), oid(commit)], { ok: [0, 1] });
  return parseMergeTree(code, out);
}

export async function integrate(store, { base, commit, message = "Check merged tree\n", squash = false, options }) {
  base ??= await readRef(store.dir, store.ref);
  const { tree, conflict } = await mergeTree(store, base, commit);
  if (conflict) return { base, conflict };
  // A proof checkout has no delivery time. The same parents must produce the same observable commit on hand-in.
  options ??= { checkDate: (await git(store.dir, ["show", "-s", "--format=%ct", oid(commit)])) + " +0000" };
  const made = await commitTree(store.dir, tree, squash ? [base] : [base, commit], message, options);
  return { base, commit: made, tree, files: await changed(store, base, made) };
}

export async function checkedOut(user, name) {
  const target = "refs/heads/" + branch(name);
  const trees = await git(user, ["worktree", "list", "--porcelain", "-z"]);
  return trees.split("\0").includes("branch " + target);
}

export async function deliver(store, { user, commit, previous, into }) {
  const ref = "refs/swarm/" + branch(store.base), old = await readRef(user, ref);
  const fetch = refspec => git(user, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules",
    "--no-auto-maintenance", "--", pathToFileURL(store.dir).href, refspec], { file: true });
  if (old !== oid(commit)) {
    if (old !== previous || old && !await ancestor(store.dir, old, commit)) throw new Error("Private delivery ref diverged");
    await fetch(commit);
    await update({ dir: user }, ref, commit, old ?? zero);
  }
  if (into) {
    const target = "refs/heads/" + branch(into), before = await readRef(user, target);
    if (!before) return { ref, advanced: false, reason: "missing" };
    if (before === commit) return { ref, advanced: false, reason: "up_to_date" };
    if (await checkedOut(user, into)) return { ref, advanced: false, reason: "checked_out" };
    if (!await ancestor(user, before, commit)) return { ref, advanced: false, reason: "diverged" };
    // Unlike update-ref, fetch refuses a branch checked out while delivery was being prepared.
    await fetch(commit + ":" + target);
  }
  return { ref, advanced: Boolean(into), reason: null };
}
