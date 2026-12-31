import { hash, randomUUID } from "node:crypto";
import { copyFile, lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ancestor, commitTree, exclusive, filePath, git, listTree, oid, raw, readRef, taskRef, update } from "./git.mjs";
import { change, changed, integrate, only } from "./store.mjs";
import { forbidden, hasSecret, maxBlob, scan } from "./gate.mjs";

const limit = 50 << 20;
const digest = bytes => hash("sha256", bytes);
const head = dir => git(dir, ["rev-parse", "--verify", "HEAD^{commit}"]);

function pin({ task, round, epoch, sequence }) {
  const component = taskRef(task);
  if (!Array.isArray(epoch) || !epoch.length ||
    ![...epoch, sequence ?? round].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error("Invalid hand-in identity");
  return sequence == null ? "refs/swarm/hand/" + component + "/" + round + "/" + epoch.join("-")
    : "refs/swarm/save/" + component + "/" + epoch.join("-") + "/" + sequence;
}

// Normalize one advertised ref to HEAD and drop prerequisite subjects before leaving the wall.
function header(bytes, commit, ref) {
  const end = bytes.indexOf("\n\n");
  const lines = bytes.toString("utf8", 0, Math.max(end, 0)).split("\n");
  if (end < 0 || lines.shift() !== "# v2 git bundle" || lines.pop() !== oid(commit) + " " + ref ||
    lines.some(l => !/^-[0-9a-f]{40}(?: |$)/.test(l))) throw new Error("Expected a single advertised HEAD");
  return { required: lines.map(l => l.slice(1, 41)), pack: bytes.subarray(end + 2) };
}

export async function standalone(store, commit) {
  const notes = await readRef(store.dir, "refs/notes/swarm");
  const tips = [oid(commit), ...(notes ? [oid(notes)] : [])];
  const { out } = await raw(store.dir, ["pack-objects", "--stdout", "--revs"], { stdin: tips.join("\n") + "\n", max: limit });
  const header = ["# v2 git bundle", commit + " HEAD", ...(notes ? [notes + " refs/notes/swarm"] : []), "", ""];
  return { bytes: Buffer.concat([Buffer.from(header.join("\n")), out]), notes };
}

export async function bundle(dir, { base, commit, ref = "HEAD" }, { policy, put }) {
  if (!await ancestor(dir, base, commit)) throw new Error("The submitted history does not descend from the assigned base");
  await scan({ dir }, { base, commit }, policy);
  if (commit === base) return null;
  let out;
  try { ({ out } = await raw(dir, ["bundle", "create", "--version=2", "-", oid(base) + ".." + ref], { max: limit })); }
  catch (error) {
    if (/output exceeds|maxBuffer|limit/i.test(error.message)) error.code = "limit";
    throw error;
  }
  const { required, pack } = header(out, commit, ref);
  const names = ["# v2 git bundle", ...required.map(id => "-" + id), commit + " HEAD", "", ""];
  const bytes = Buffer.concat([Buffer.from(names.join("\n")), pack]);
  const sent = await put(bytes);
  if (sent !== digest(bytes)) throw new Error("Bundle digest not confirmed");
  return sent;
}

async function clean(cwd, task) {
  const { out } = await raw(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"]);
  const paths = out.toString().split("\0").slice(0, -1);
  if (paths.length) throw Object.assign(new Error(task + " has " + paths.length + " uncommitted files: " +
    paths.slice(0, 8).map(p => JSON.stringify(p.slice(3))).join(", ")), { code: "state" });
}

export async function handNear({ cwd, task, round, epoch, base, preview = false }, io) {
  const before = await head(cwd);
  const hand = { task, round, epoch, base, commit: before };
  pin(hand);
  if (!preview) {
    await clean(cwd, task);
    hand.bundle = await bundle(cwd, hand, io);
    await clean(cwd, task);
    if (await head(cwd) !== hand.commit) throw new Error("HEAD moved during hand-in");
    return hand;
  }
  const { out } = await raw(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"]);
  const dirty = out.toString().split("\0").slice(0, -1).length > 0;
  if (!dirty) {
    hand.bundle = await bundle(cwd, hand, io);
    if (await head(cwd) !== hand.commit) throw new Error("HEAD moved during preview");
    return hand;
  }
  const tmp = await mkdtemp(join(cwd, ".git/preview-"));
  const ref = "refs/swarm/preview/" + randomUUID();
  let pinned;
  try {
    const index = join(tmp, "index");
    await copyFile(join(cwd, ".git/index"), index);
    const opts = { index };
    await git(cwd, ["add", "-A", "--", "."], opts);
    const tree = await git(cwd, ["write-tree"], opts);
    const commit = await commitTree(cwd, tree, [before], "Preview working tree\n");
    await update({ dir: cwd }, ref, commit);
    pinned = commit;
    hand.commit = commit;
    hand.bundle = await bundle(cwd, { ...hand, ref }, io);
    if (await head(cwd) !== before) throw new Error("HEAD moved during preview");
    return hand;
  } finally {
    if (pinned) await git(cwd, ["update-ref", "-d", ref, pinned]).catch(() => {});
    await rm(tmp, { recursive: true, force: true });
  }
}

async function stripSecrets(cwd, before, opts) {
  const { out } = await raw(cwd, ["diff", "--cached", "--name-only", "-z", "--diff-filter=AM", before], opts);
  const paths = out.toString("utf8").split("\0").filter(Boolean);
  if (!paths.length) return [];
  const excluded = [];
  for (const rel of paths) {
    let drop = forbidden.test(rel) || hasSecret(rel);
    if (!drop) {
      try {
        const stat = await lstat(join(cwd, rel));
        if (stat.isFile() && stat.size <= maxBlob) {
          const bytes = await readFile(join(cwd, rel));
          if (!bytes.includes(0) && hasSecret(bytes.toString("utf8"))) drop = true;
        }
      } catch { /* ignore vanished file; stability check will catch races */ }
    }
    if (drop) {
      excluded.push(rel);
      const tracked = await raw(cwd, ["ls-tree", "-z", before, "--", rel], { ok: [0, 1] });
      if (tracked.out.length) await git(cwd, ["reset", "-q", before, "--", rel], opts);
      else await git(cwd, ["rm", "--cached", "-q", "--ignore-unmatch", "--", rel], opts);
    }
  }
  return excluded;
}

async function capture(cwd, original, index, before) {
  await copyFile(original, index);
  const opts = { index };
  if (before) await stripSecrets(cwd, before, opts);
  const staged = await git(cwd, ["write-tree"], opts);
  await git(cwd, ["add", "-A", "--", "."], opts);
  const excluded = before ? await stripSecrets(cwd, before, opts) : [];
  const working = await git(cwd, ["write-tree"], opts);
  return { staged, working, excluded };
}

export async function rescue({ name, n, cwd, paths }) {
  if (!/^[\w.-]+$/.test(name) || !Number.isSafeInteger(n) || n <= 0 || !paths?.length) throw new Error("Missing rescue identity or paths");
  const files = new Set(paths.map(filePath)), ref = "refs/swarm/rescue/" + name + "-" + n;
  const before = await head(cwd), tmp = await mkdtemp(join(cwd, ".git/rescue-"));
  try {
    const index = join(tmp, "index");
    await copyFile(join(cwd, ".git/index"), index);
    const tree = await git(cwd, ["write-tree"], { index });
    for (const sha of [before, tree]) {
      for (const row of await listTree(cwd, sha, paths)) if (!files.has(row.path) || !row.mode.startsWith("100")) {
        throw new Error("Rescue requires exact regular file paths");
      }
    }
    for (const path of files) {
      const stat = await lstat(join(cwd, path)).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (stat && !stat.isFile()) throw new Error("Rescue requires a regular file");
    }
    const staged = await only({ dir: cwd, scratch: tmp }, { base: before, from: tree, paths });
    await git(cwd, ["read-tree", staged], { index });
    await git(cwd, ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], { index, stdin: paths.join("\0") + "\0" });
    const working = await git(cwd, ["write-tree"], { index });
    const commit = await commitTree(cwd, working, [staged], "Rescued work\n");
    await scan({ dir: cwd }, { base: before, commit });
    if (await head(cwd) !== before) throw new Error("HEAD moved during rescue");
    const old = await readRef(cwd, ref);
    if (old) {
      const actual = await git(cwd, ["rev-parse", old + "^{tree}", old + "^^", old + "^:"]);
      const expected = [working, before, await git(cwd, ["rev-parse", staged + "^{tree}"])].join("\n");
      if (actual !== expected) throw new Error("Rescue ref already contains different work");
      return { ref, commit: old, staged: await git(cwd, ["rev-parse", old + "^"]) };
    }
    await update({ dir: cwd }, ref, commit);
    return { ref, staged, commit };
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

export async function snapshot({ cwd, task, round, epoch, base, sequence, branch }, io) {
  const saved = { task, round, epoch, base, sequence }, ref = pin(saved);
  if (sequence == null) throw new Error("A snapshot needs a sequence");
  const before = await head(cwd), original = join(cwd, ".git/index");
  const tmp = await mkdtemp(join(cwd, ".git/snapshot-"));
  try {
    const bytes = await readFile(original);
    const { staged, working, excluded } = await capture(cwd, original, join(tmp, "first"), before);
    const stagedCommit = await commitTree(cwd, staged, [before], "Staged work\n");
    saved.commit = await commitTree(cwd, working, [stagedCommit], "Unstaged work\n");
    await update({ dir: cwd }, ref, saved.commit);
    saved.bundle = await bundle(cwd, { ...saved, ref }, io);
    const after = await capture(cwd, original, join(tmp, "last"), before);
    const refs = await git(cwd, ["for-each-ref", "--format=%(refname)"]);
    const ignored = await git(cwd, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"], { index: join(tmp, "last") });
    const extra = refs.split("\n").some(r => r !== "refs/heads/" + branch && !r.startsWith("refs/swarm/save/") && r !== "refs/swarm/trunk");
    const stable = before === await head(cwd) && bytes.equals(await readFile(original)) &&
      after.staged === staged && after.working === working;
    return { ...saved, stable, complete: stable && !ignored && !extra && !excluded.length, excluded, acknowledged: false };
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

export async function quarantine(store, { base, commit, bundle: key }, io, use) {
  oid(base);
  oid(commit);
  if (base === commit && key == null) {
    await git(store.dir, ["cat-file", "-e", commit + "^{commit}"]);
    return use(store);
  }
  const bytes = await io.get(key);
  if (!Buffer.isBuffer(bytes) || bytes.length > limit || key !== digest(bytes)) throw new Error("Invalid bundle size or digest");
  const { required, pack } = header(bytes, commit, "HEAD");
  for (const id of required) if (!await ancestor(store.dir, id, base)) throw new Error("Unexpected prerequisite");
  const dir = await mkdtemp(join(dirname(store.dir), ".incoming-"));
  try {
    await git(dir, ["init", "--bare", "-q"]);
    await writeFile(join(dir, "objects/info/alternates"), join(store.dir, "objects") + "\n", { flag: "wx" });
    await git(dir, ["index-pack", "--stdin", "--fix-thin", "--strict"], { stdin: pack });
    if (!await ancestor(dir, base, commit) || await git(dir, ["rev-list", "--max-parents=0", base + ".." + commit])) {
      throw new Error("Unexpected hand-in history");
    }
    await update({ dir }, "refs/heads/approved", commit);
    await scan({ dir }, { base, commit }, io.policy);
    return await use({ ...store, dir });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export function intake(store, hand, io) {
  const { base, commit } = hand, ref = io.preview ? null : pin(hand) + (io.replaces ? "-P" + io.replaces : "");
  return exclusive(store.dir, () => quarantine(store, hand, io, async incoming => {
    const stale = { stale: true, bundle: hand.bundle };
    if (!io.live(hand)) return stale;
    if (io.requireChangeFrom && !(await changed(incoming, io.requireChangeFrom, commit)).length) {
      throw io.noChangeError();
    }
    const old = ref && await readRef(store.dir, ref);
    if (old && old !== commit) throw Object.assign(Error("Another head was already accepted for this assignment"), { code: "state" });
    if (!old && incoming.dir !== store.dir) {
      await git(store.dir, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance",
        pathToFileURL(incoming.dir).href, "refs/heads/approved"], { file: true });
    }
    if (!io.live(hand)) return stale;
    if (ref && !old) await update(store, ref, commit);
    if (!io.live(hand)) {
      if (ref && !old) await git(store.dir, ["update-ref", "-d", ref, commit]);
      return stale;
    }
    if (hand.sequence != null) return { ...hand, saved: hand.bundle };
    const joined = await (io.join ?? integrate)(store, { commit });
    const patch_id = await change(store, { base, commit });
    if (!io.live(hand)) return stale;
    return { ...hand, patch_id, joined_commit: joined.commit, joined_tree: joined.tree, files: joined.files, conflict: joined.conflict };
  }));
}

export async function warnConflicts(store, branches, tip, notify, joinHead = integrate) {
  for (const branch of branches) {
    if (!branch.head || !["open", "handed"].includes(branch.state)) continue;
    const result = await joinHead(store, { base: tip, commit: branch.head });
    await notify(branch, result, Boolean(result.conflict && !branch.conflict));
  }
}
