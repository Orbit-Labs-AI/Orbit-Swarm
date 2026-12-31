import fs from "node:fs/promises";
import { constants } from "node:fs";
import { hash } from "node:crypto";
import path from "node:path";

const pending = new Map();
const digest = value => hash("sha256", value, "hex");
const copy = (from, to) => fs.cp(from, to, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
const missing = error => { if (error.code !== "ENOENT") throw error; };

export function relative(name) {
  if (!name || name.includes("\0") || name.split(/[\\/]/).some(p => !p || p === "." || p === "..")) throw Error("invalid relative path");
  return name;
}

async function safe(root, name, create = false) {
  const parts = relative(name).split("/");
  let dir = root;
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part);
    if (create) await fs.mkdir(dir).catch(error => { if (error.code !== "EEXIST") throw error; });
    if (!(await fs.lstat(dir)).isDirectory()) throw Error("not a directory or a link in " + name);
  }
  return path.join(dir, parts.at(-1));
}

async function bytes(file, room) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1) throw Error("evidence and inputs must be regular files without links");
  if (stat.size > room) throw Error("evidence exceeds 100 MB");
  const fd = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const seen = await fd.stat();
    if (seen.ino !== stat.ino || seen.dev !== stat.dev || seen.nlink !== 1) throw Error("file changed during collection");
    return await fd.readFile();
  } finally { await fd.close(); }
}

export async function evidence(root, names = []) {
  let room = 100_000_000;
  const kept = Object.create(null);
  for (const name of new Set(names)) {
    const data = await bytes(await safe(root, name), room);
    room -= data.length;
    kept[name] = data;
  }
  return kept;
}

export async function manifest(root) {
  const rows = [];
  async function walk(base) {
    for (const name of (await fs.readdir(path.join(root, base))).sort()) {
      const relative = path.join(base, name), file = path.join(root, relative), stat = await fs.lstat(file);
      const mode = stat.mode & 0o777;
      if (stat.isDirectory()) { rows.push([relative, mode, "dir"]); await walk(relative); }
      else if (stat.isSymbolicLink()) {
        const target = await fs.readlink(file);
        if (path.isAbsolute(target) || !(await fs.realpath(file)).startsWith((await fs.realpath(root)) + path.sep)) throw Error("external link in setup");
        rows.push([relative, mode, "link", target]);
      } else {
        const data = await bytes(file, Infinity);
        rows.push([relative, mode, data.length, digest(data)]);
      }
    }
  }
  await walk("");
  return rows;
}

async function stage(work, dir, from) {
  await fs.mkdir(dir, { mode: 0o700 });
  const files = new Set();
  for (const pattern of from) {
    relative(pattern);
    for await (const name of fs.glob(pattern, { cwd: work })) {
      const file = await safe(work, name);
      if ((await fs.lstat(file)).isDirectory()) throw Error("name files in from, not a directory");
      files.add(name);
    }
  }
  for (const name of files) {
    const file = await safe(work, name), data = await bytes(file, Infinity);
    if (/(^|\/)(?:\.npmrc|\.netrc|\.env(?:\..*)?|pip\.conf|id_rsa)$/i.test(name)
      || /:\/\/[^\s/@"']+@|(?:_auth(?:Token)?|password|api[_-]?key|access[_-]?token)["']?\s*[:=]|-----BEGIN [^\n]*PRIVATE KEY-----/i.test(data.toString())) {
      throw Error("credential-bearing setup input: " + name);
    }
    await fs.writeFile(await safe(dir, name, true), data, { mode: (await fs.stat(file)).mode & 0o777 });
  }
  return manifest(dir);
}

// Only reuse a lock we can verify, with no unpinned lifecycle downloads.
async function pinned(dir, setup, sources, tools) {
  if (setup.length !== 1 || !/^npm ci(?: --ignore-scripts)?$/.test(setup[0]) || !tools.npm) return false;
  const lock = await fs.readFile(path.join(dir, "package-lock.json"), "utf8").catch(missing);
  const project = await fs.readFile(path.join(dir, "package.json"), "utf8").catch(missing);
  if (!lock || !project) return false;
  const { packages, lockfileVersion } = JSON.parse(lock);
  if (!packages || lockfileVersion < 2 || !Object.hasOwn(packages, "")) return false;
  const scripts = !setup[0].includes("--ignore-scripts");
  if (scripts && Object.keys(JSON.parse(project).scripts ?? {}).some(k => /install|prepare|prepublish/.test(k))) return false;
  return Object.entries(packages).every(([name, item]) => {
    if (!name) return true;
    if (scripts && item.hasInstallScript || !/^sha512-[\w+/]{86}==$/.test(item.integrity)) return false;
    if (!URL.canParse(item.resolved)) return false;
    const url = new URL(item.resolved);
    return url.protocol === "https:" && !url.port && !url.username && !url.password && sources.includes(url.hostname);
  });
}

async function take(root, dest, names) {
  for (const name of names) {
    const from = await safe(root, name);
    if (!(await fs.lstat(from)).isDirectory()) throw Error("keeps must name directories");
    const target = await safe(dest, name, true);
    if (await fs.lstat(target).catch(missing)) throw Error("setup output already exists: " + name);
    await copy(from, target);
  }
}

export async function prepare({ root, dir, work, dest, from, setup, keeps, scope, envd, tools, sources, secrets, trial, authorize }, build) {
  const check = async () => { if (!await authorize()) throw Error("setup permission withdrawn"); };
  await check();
  const files = await stage(work, dir, from);
  const key = digest(JSON.stringify({ files, scope, setup, keeps, sources, tools, envd }));
  const fresh = async () => {
    await build(dir);
    await check();
    await take(dir, dest, keeps);
    return { setup: "made", key };
  };
  if (secrets?.length || !scope?.person || !scope.zone || !scope.access || !envd || !keeps.length) return fresh();
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const entry = path.join(root, key);
  const before = pending.get(entry);
  const done = Promise.withResolvers();
  pending.set(entry, done.promise);
  try {
    await before;
    await check();
    const stored = await fs.readFile(path.join(entry, "manifest"), "utf8").catch(missing);
    const tree = path.join(entry, "tree");
    if (!trial && stored && JSON.stringify(await manifest(tree).catch(missing)) === stored) {
      await take(tree, dest, keeps);
      const now = new Date();
      await fs.utimes(entry, now, now);
      return { setup: "taken", key };
    }
    await fs.rm(entry, { recursive: true, force: true });
    const isPinned = await pinned(dir, setup, sources, tools);
    const built = await build(dir);
    await check();
    if (!isPinned && built?.offline !== true) {
      await take(dir, dest, keeps);
      return { setup: "made", key };
    }
    const stage = await fs.mkdtemp(path.join(root, ".stage-"));
    try {
      const snapshot = path.join(stage, "tree");
      await fs.mkdir(snapshot);
      await take(dir, snapshot, keeps);
      const sealed = JSON.stringify(await manifest(snapshot));
      if (trial) {
        // Both fresh builds must have avoided downloads and produced the same bytes in the same scope.
        const proof = built?.offline && digest(key + sealed);
        const confirmed = proof && proof === trial.previous;
        if (typeof trial === "object") trial.previous = proof;
        if (!confirmed) {
          await take(snapshot, dest, keeps);
          return { setup: "made", key };
        }
      }
      await fs.writeFile(path.join(stage, "manifest"), sealed, { flush: true });
      await fs.rename(stage, entry);
    } finally { await fs.rm(stage, { recursive: true, force: true }); }
    await take(tree, dest, keeps);
    return { setup: "made", key };
  } finally {
    done.resolve();
    if (pending.get(entry) === done.promise) pending.delete(entry);
  }
}

export async function sweep(root, { limit = 20_000_000_000, older, list = false } = {}) {
  const dirs = await fs.readdir(root, { withFileTypes: true }).catch(missing) ?? [];
  const entries = [];
  let bytes = 0;
  for (const folder of dirs) {
    const key = folder.name, pathName = path.join(root, key);
    if (!folder.isDirectory() || !/^[a-f0-9]{64}$/.test(key) || pending.has(pathName)) continue;
    const contents = await fs.readFile(path.join(pathName, "manifest"), "utf8").catch(missing);
    const rows = contents ? JSON.parse(contents) : [];
    const size = rows.reduce((n, row) => n + (typeof row[2] === "number" ? row[2] : 0), 0);
    const used = (await fs.stat(pathName)).mtimeMs;
    bytes += size;
    entries.push({ key, size, used });
  }
  entries.sort((a, b) => a.used - b.used);
  if (list) return entries;
  const keep = [];
  for (const entry of entries) {
    const name = path.join(root, entry.key);
    if (pending.has(name) || bytes <= limit && !(entry.used <= older)) { keep.push(entry); continue; }
    const gone = name + ".old";
    if ((await fs.stat(name)).mtimeMs !== entry.used || pending.has(name)) { keep.push(entry); continue; }
    // No new consumer may acquire this name between checking and moving it.
    const done = Promise.withResolvers();
    pending.set(name, done.promise);
    try { await fs.rename(name, gone); } finally { done.resolve(); if (pending.get(name) === done.promise) pending.delete(name); }
    await fs.rm(gone, { recursive: true });
    bytes -= entry.size;
  }
  return keep;
}
