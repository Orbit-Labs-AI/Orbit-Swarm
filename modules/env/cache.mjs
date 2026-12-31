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

const SHELL_META = /[;&|`$<>()\r\n\\'"\0]/;
const CARGO_GITHUB_INDEX = "https://github.com/rust-lang/crates.io-index";

const PUBLIC_REGISTRIES = Object.freeze({
  npm: new Set(["registry.npmjs.org"]),
  pypi: new Set(["pypi.org", "files.pythonhosted.org"]),
  cargo: new Set(["crates.io", "index.crates.io", "static.crates.io"]),
  go: new Set(["proxy.golang.org", "sum.golang.org"]),
  rubygems: new Set(["rubygems.org", "index.rubygems.org"]),
  maven: new Set(["repo.maven.apache.org", "repo1.maven.org"])
});

function allowedHttpsUrl(rawUrl, sources, registrySet) {
  if (!URL.canParse(rawUrl)) return false;
  const url = new URL(rawUrl);
  return url.protocol === "https:" && !url.port && !url.username && !url.password &&
    sources.includes(url.hostname) && (!registrySet || registrySet.has(url.hostname));
}

function hasAllowedRegistry(sources, registrySet) {
  return Array.isArray(sources) && sources.length > 0 && sources.every(h => registrySet.has(h));
}

async function pinnedNpm(dir, cmd, sources, tools) {
  if (!/^npm ci(?: --ignore-scripts)?$/.test(cmd) || !tools.npm) return false;
  const lock = await fs.readFile(path.join(dir, "package-lock.json"), "utf8").catch(missing);
  const project = await fs.readFile(path.join(dir, "package.json"), "utf8").catch(missing);
  if (!lock || !project) return false;
  const { packages, lockfileVersion } = JSON.parse(lock);
  if (!packages || lockfileVersion < 2 || !Object.hasOwn(packages, "")) return false;
  const scripts = !cmd.includes("--ignore-scripts");
  if (scripts && Object.keys(JSON.parse(project).scripts ?? {}).some(k => /install|prepare|prepublish/.test(k))) return false;
  return Object.entries(packages).every(([name, item]) => {
    if (!name) return true;
    if (scripts && item.hasInstallScript || !/^sha512-[\w+/]{86}==$/.test(item.integrity)) return false;
    return allowedHttpsUrl(item.resolved, sources);
  });
}

async function pinnedCargo(dir, cmd, sources, tools) {
  const parts = cmd.split(/\s+/);
  if (parts[0] !== "cargo" || parts[1] !== "fetch" || !tools.cargo) return false;
  const flags = parts.slice(2);
  if (!flags.includes("--locked") || !flags.every(f => ["--locked", "--quiet", "-q", "--verbose"].includes(f))) return false;
  if (!Array.isArray(sources) || !sources.length) return false;
  const lock = await fs.readFile(path.join(dir, "Cargo.lock"), "utf8").catch(missing);
  if (!lock) return false;
  const blocks = lock.split(/^\[\[package\]\]/m).slice(1);
  if (!blocks.length) return false;
  let remoteCount = 0, usedGithubIndex = false;
  for (const block of blocks) {
    const srcMatch = /^source\s*=\s*"([^"]+)"/m.exec(block);
    if (!srcMatch) continue;
    const src = srcMatch[1];
    if (!/^(?:registry|sparse)\+/.test(src)) return false;
    const urlStr = src.replace(/^(?:registry|sparse)\+/, "");
    if (urlStr === CARGO_GITHUB_INDEX) {
      if (!sources.includes("github.com")) return false;
      usedGithubIndex = true;
    } else if (!allowedHttpsUrl(urlStr, sources, PUBLIC_REGISTRIES.cargo)) {
      return false;
    }
    if (!/^checksum\s*=\s*"[a-f0-9]{64}"/m.test(block)) return false;
    remoteCount++;
  }
  if (!sources.every(h => PUBLIC_REGISTRIES.cargo.has(h) || (usedGithubIndex && h === "github.com"))) return false;
  return remoteCount > 0;
}

async function pinnedGo(dir, cmd, sources, tools) {
  if (!/^go mod download(?:\s+all)?$/.test(cmd) || !tools.go) return false;
  if (!hasAllowedRegistry(sources, PUBLIC_REGISTRIES.go)) return false;
  const mod = await fs.readFile(path.join(dir, "go.mod"), "utf8").catch(missing);
  const sum = await fs.readFile(path.join(dir, "go.sum"), "utf8").catch(missing);
  if (!mod || !sum || /^\s*replace\b/m.test(mod)) return false;
  const lines = sum.split("\n").map(l => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  return lines.every(line => /^\S+\s+\S+\s+h1:[A-Za-z0-9+/]{43}=$/.test(line));
}

function matchPipInstall(parts) {
  let rest = null;
  if (parts[0] === "pip" && parts[1] === "install") rest = parts.slice(2);
  else if ((parts[0] === "python" || parts[0] === "python3") && parts[1] === "-m" && parts[2] === "pip" && parts[3] === "install") rest = parts.slice(4);
  else if (parts[0] === "uv" && parts[1] === "pip" && parts[2] === "install") rest = parts.slice(3);
  if (!rest) return false;
  let hasHashes = false, hasReq = false;
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i];
    if (tok === "--require-hashes") { hasHashes = true; continue; }
    if ((tok === "-r" || tok === "--requirement") && rest[i + 1] === "requirements.txt") {
      if (hasReq) return false;
      hasReq = true;
      i++;
      continue;
    }
    if (tok === "--requirement=requirements.txt") {
      if (hasReq) return false;
      hasReq = true;
      continue;
    }
    if (["--no-deps", "--only-binary=:all:", "--no-cache-dir", "-q", "--quiet"].includes(tok)) continue;
    return false;
  }
  return hasHashes && hasReq;
}

function matchPoetryInstall(parts) {
  if (parts[0] !== "poetry" || parts[1] !== "install") return false;
  const rest = parts.slice(2);
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i];
    if (["--no-interaction", "--no-ansi", "--no-root", "--sync", "--only-root", "-q", "--quiet"].includes(tok)) continue;
    if (["--without", "--only", "--with"].includes(tok) && /^[A-Za-z0-9_,-]+$/.test(rest[i + 1] ?? "")) { i++; continue; }
    if (/^--(?:without|only|with)=[A-Za-z0-9_,-]+$/.test(tok)) continue;
    return false;
  }
  return true;
}

function matchUvSync(parts) {
  if (parts[0] !== "uv" || parts[1] !== "sync") return false;
  const rest = parts.slice(2);
  let locked = false;
  for (const tok of rest) {
    if (tok === "--locked" || tok === "--frozen") { locked = true; continue; }
    if (["--no-dev", "--no-install-project", "--no-editable", "--all-extras", "--no-cache", "-q", "--quiet"].includes(tok)) continue;
    return false;
  }
  return locked;
}

function allItemsHashed(arrayText) {
  const items = [...arrayText.matchAll(/\{[^}]*\}/g)].map(m => m[0]);
  return items.length > 0 && items.every(item => /hash\s*=\s*"sha256:[a-f0-9]{64}"/.test(item));
}

async function pinnedPython(dir, cmd, sources, tools) {
  if (!hasAllowedRegistry(sources, PUBLIC_REGISTRIES.pypi)) return false;
  const parts = cmd.split(/\s+/);
  if (matchPipInstall(parts) && (tools.pip || tools.python || tools.python3 || tools.uv)) {
    const req = await fs.readFile(path.join(dir, "requirements.txt"), "utf8").catch(missing);
    if (!req) return false;
    const joined = req.replace(/\\\r?\n/g, " ");
    const lines = joined.split(/\r?\n/).map(l => l.replace(/#.*$/, "").trim()).filter(Boolean);
    if (!lines.length) return false;
    return lines.every(line => {
      if (/^(?:-|\/|\.|git\+|https?:\/\/|file:\/\/)/i.test(line)) return false;
      if (/(?:\s@\s|git\+|https?:\/\/|file:\/\/)/i.test(line)) return false;
      if (!/^[A-Za-z0-9_.-]+(?:\[[A-Za-z0-9_.,-]+\])?==[^\s;]+/.test(line)) return false;
      return /--hash=sha256:[a-f0-9]{64}\b/.test(line);
    });
  }
  if (matchPoetryInstall(parts) && tools.poetry) {
    const lock = await fs.readFile(path.join(dir, "poetry.lock"), "utf8").catch(missing);
    if (!lock) return false;
    const allUrls = [...lock.matchAll(/\burl\s*=\s*"([^"]+)"/g)].map(m => m[1]);
    if (allUrls.some(u => !allowedHttpsUrl(u, sources, PUBLIC_REGISTRIES.pypi))) return false;
    const metaFiles = /^\[metadata\.files\]\r?\n([\s\S]*?)(?:\r?\n\[|$)/m.exec(lock)?.[1] ?? "";
    const blocks = lock.split(/^\[\[package\]\]/m).slice(1);
    if (!blocks.length) return false;
    return blocks.every(block => {
      if (/type\s*=\s*"(?:git|url|directory|file)"/.test(block)) return false;
      const inlineFiles = /^files\s*=\s*\[([\s\S]*?)\]/m.exec(block);
      if (inlineFiles) return allItemsHashed(inlineFiles[1]);
      const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
      if (!name || !metaFiles) return false;
      const escaped = name.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
      const legacy = new RegExp('^"' + escaped + '"\s*=\s*\[([\s\S]*?)\]|^' + escaped + '\s*=\s*\[([\s\S]*?)\]', "m").exec(metaFiles);
      const body = legacy?.[1] ?? legacy?.[2];
      return Boolean(body && allItemsHashed(body));
    });
  }
  if (matchUvSync(parts) && tools.uv) {
    const lock = await fs.readFile(path.join(dir, "uv.lock"), "utf8").catch(missing);
    if (!lock) return false;
    const blocks = lock.split(/^\[\[package\]\]/m).slice(1);
    if (!blocks.length) return false;
    let checked = 0;
    for (const block of blocks) {
      if (/^source\s*=\s*\{\s*(?:editable|virtual|path)\s*=/m.test(block)) continue;
      if (/^source\s*=\s*\{\s*(?:git|url)\s*=/m.test(block)) return false;
      checked++;
      const urls = [...block.matchAll(/\b(?:url|registry)\s*=\s*"([^"]+)"/g)].map(m => m[1]);
      if (urls.some(u => !allowedHttpsUrl(u, sources, PUBLIC_REGISTRIES.pypi))) return false;
      const sdist = /^sdist\s*=\s*(\{[^}]*\})/m.exec(block);
      const wheels = /^wheels\s*=\s*\[([\s\S]*?)\]/m.exec(block);
      if (!sdist && !wheels) return false;
      if (sdist && !/hash\s*=\s*"sha256:[a-f0-9]{64}"/.test(sdist[1])) return false;
      if (wheels && !allItemsHashed(wheels[1])) return false;
    }
    return checked > 0;
  }
  return false;
}

async function pinnedRuby(dir, cmd, sources, tools) {
  const parts = cmd.split(/\s+/);
  if (parts[0] !== "bundle" || parts[1] !== "install" || !tools.bundle) return false;
  const flags = parts.slice(2);
  let locked = false;
  for (const tok of flags) {
    if (tok === "--frozen" || tok === "--deployment") { locked = true; continue; }
    if (tok === "--quiet" || tok === "-q" || /^--jobs=[1-9]\d?$/.test(tok)) continue;
    return false;
  }
  if (!locked || !hasAllowedRegistry(sources, PUBLIC_REGISTRIES.rubygems)) return false;
  const lock = await fs.readFile(path.join(dir, "Gemfile.lock"), "utf8").catch(missing);
  if (!lock) return false;
  if (/^(?:GIT|PATH)\b/m.test(lock)) return false;
  const sections = lock.trim().split(/\r?\n\r?\n+/);
  const gemSections = sections.filter(s => /^GEM\r?\n/.test(s)).map(s => s.replace(/^GEM\r?\n/, ""));
  if (!gemSections.length) return false;
  const remotes = [], specs = new Set();
  for (const sec of gemSections) {
    let inSpecs = false;
    for (const line of sec.split(/\r?\n/)) {
      const remote = /^  remote:\s*(\S+)$/.exec(line);
      if (remote) { remotes.push(remote[1]); inSpecs = false; continue; }
      if (/^  specs:\s*$/.test(line)) { inSpecs = true; continue; }
      if (inSpecs) {
        const spec = /^    ([A-Za-z0-9._-]+ \([^)]+\))$/.exec(line);
        if (spec) specs.add(spec[1]);
      }
    }
  }
  if (!remotes.length || !remotes.every(u => allowedHttpsUrl(u, sources, PUBLIC_REGISTRIES.rubygems))) return false;
  if (!specs.size) return false;
  const checksumBlock = sections.find(s => /^CHECKSUMS\r?\n/.test(s));
  if (!checksumBlock) return false;
  const checksumLines = checksumBlock.replace(/^CHECKSUMS\r?\n/, "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!checksumLines.length) return false;
  const checksummed = new Set();
  for (const line of checksumLines) {
    const match = /^([A-Za-z0-9._-]+ \([^)]+\))\s+sha256=[a-f0-9]{64}$/.exec(line);
    if (!match) return false;
    checksummed.add(match[1]);
  }
  return [...specs].every(spec => checksummed.has(spec));
}

// Fail closed for Maven: mvn dependency:go-offline does not read or enforce maven.lock/dependencies.lock checksums.
async function pinnedMaven() {
  return false;
}

// Only reuse a lock we can verify, with no unpinned lifecycle downloads.
export async function pinned(dir, setup, sources, tools) {
  if (setup.length !== 1 || typeof setup[0] !== "string" || !tools || !Array.isArray(sources) || !sources.length) return false;
  const cmd = setup[0].trim();
  if (!cmd || SHELL_META.test(cmd)) return false;
  try {
    if (await pinnedNpm(dir, cmd, sources, tools)) return true;
    if (await pinnedCargo(dir, cmd, sources, tools)) return true;
    if (await pinnedGo(dir, cmd, sources, tools)) return true;
    if (await pinnedPython(dir, cmd, sources, tools)) return true;
    if (await pinnedRuby(dir, cmd, sources, tools)) return true;
    if (await pinnedMaven(dir, cmd, sources, tools)) return true;
  } catch { return false; }
  return false;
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
