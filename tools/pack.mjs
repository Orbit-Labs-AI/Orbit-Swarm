#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { CODE } from "../core/paths.mjs";
import { buildManifest, buildNotice, checkLicenses, currentTarget, parseSemver, readJsonSafe } from "../core/release.mjs";
import { compressTarGz, compressTarGzAsync, compressTarXz, compressTarXzAsync, packDirToTar } from "../core/tar.mjs";
import { compilePtyHelper } from "../host/terminal.mjs";

/** Self-resolving POSIX launcher: resolves current symlink once so Node and app always come from the exact same version tree. */
export const LAUNCHER_SCRIPT = `#!/bin/sh
set -eu
SELF="$0"
while [ -L "$SELF" ]; do
  DIR="$(CDPATH= cd -- "$(dirname -- "$SELF")" && pwd -P)"
  TARGET="$(readlink "$SELF")"
  case "$TARGET" in
    /*) SELF="$TARGET" ;;
    *) SELF="$DIR/$TARGET" ;;
  esac
done
VER_DIR="$(CDPATH= cd -- "$(dirname -- "$SELF")/.." && pwd -P)"
exec "$VER_DIR/node/bin/node" --disable-warning=ExperimentalWarning "$VER_DIR/app/bin/swarm" "$@"
`;

const CORE_INCLUDE = [
  "LICENSE", "README.md", "README.zh-CN.md", "docs/commands.md", "telemetry.json",
  "bin", "core", "guide", "harness", "host", "kit", "modules", "pi", "skills", "surface", "types", "web"
];

const CORE_SKIP = new Set([".DS_Store", ".git", "node_modules", "test", "tools", "tmp"]);
const PI_SKIP = new Set([".DS_Store", ".git", "tmp"]);

function copy(src, dst, skip) {
  fs.cpSync(src, dst, {
    recursive: true,
    filter(file) {
      const name = path.basename(file);
      if (skip.has(name) || skip === CORE_SKIP && name.endsWith(".c")) return false;
      return !fs.lstatSync(file).isSymbolicLink();
    }
  });
}

export function* archives(dir, base, xz) {
  const tar = packDirToTar(dir);
  yield ["gz", base + ".tar.gz", compressTarGz(tar)];
  if (xz) yield ["xz", base + ".tar.xz", compressTarXz(tar)];
}

export async function archivesAsync(dir, base, xz) {
  const tar = packDirToTar(dir);
  const jobs = [compressTarGzAsync(tar).then(bytes => ["gz", base + ".tar.gz", bytes])];
  if (xz) jobs.push(compressTarXzAsync(tar).then(bytes => ["xz", base + ".tar.xz", bytes]));
  return Promise.all(jobs);
}

function pack(kind, version, options, packages, assemble) {
  const { outDir, target = currentTarget(), keyEpoch = 1, built, xz = true } = options;
  parseSemver(version);
  checkLicenses(packages);
  const base = `orbit-swarm-${kind === "pi" ? "pi-" : ""}${version}-${target}`;
  const treeDir = path.join(outDir, base);
  fs.rmSync(treeDir, { recursive: true, force: true });
  fs.mkdirSync(treeDir, { recursive: true, mode: 0o755 });
  assemble(treeDir);
  fs.writeFileSync(path.join(treeDir, "NOTICE"), buildNotice(kind, kind === "pi" ? packages : []));
  const manifest = buildManifest(treeDir, { version, target, keyEpoch, built });
  fs.writeFileSync(path.join(treeDir, "MANIFEST"), manifest);
  const files = {};
  if (options.archives !== false) {
    for (const [format, name, data] of archives(treeDir, base, xz)) {
      files[format] = path.join(outDir, name);
      fs.writeFileSync(files[format], data);
    }
  }
  return { version, target, treeDir, manifest, files };
}

export function scanPackages(dir) {
  const lock = readJsonSafe(path.join(dir, "package-lock.json"));
  const packages = [];
  const add = (name, meta) => packages.push({
    name: meta.name ?? name, version: meta.version ?? "0.0.0", license: meta.license?.type ?? meta.license ?? ""
  });
  for (const [file, meta] of Object.entries(lock?.packages ?? {})) {
    if (file) add(file.replace(/^.*node_modules\//, ""), meta);
  }
  function scan(folder) {
    if (!fs.existsSync(folder)) return;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || !entry.isDirectory()) continue;
      const full = path.join(folder, entry.name);
      if (entry.name.startsWith("@")) scan(full);
      else {
        const pkg = readJsonSafe(path.join(full, "package.json"));
        if (pkg) add(entry.name, pkg);
        scan(path.join(full, "node_modules"));
      }
    }
  }
  if (!packages.length) scan(path.join(dir, "node_modules"));
  return packages;
}

function executable(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  fs.chmodSync(dst, 0o755);
}

export function packCore(options) {
  const { repoDir = CODE, nodeBin = process.execPath, nodeLicense, ptyBin, target = currentTarget() } = options;
  if (fs.realpathSync(nodeBin) === fs.realpathSync(process.execPath) &&
      (target !== currentTarget() || String(process.config.variables.node_shared) === "true")) {
    throw Error("Supply a standalone Node 26 for " + target + " with --node; the current runtime cannot be copied to that target.");
  }
  const pkg = readJsonSafe(path.join(repoDir, "package.json"));
  const version = options.version ?? pkg.version;
  return pack("core", version, options, [{ ...pkg, version }], tree => {
    for (const item of CORE_INCLUDE) {
      const src = path.join(repoDir, item);
      if (fs.existsSync(src)) copy(src, path.join(tree, "app", item), CORE_SKIP);
    }
    delete pkg.makers;
    if (options.official) pkg.makers = "https://swarm-team.fhxgs.cc";
    fs.writeFileSync(path.join(tree, "app/package.json"), JSON.stringify({ ...pkg, version }, null, 2) + "\n");
    executable(nodeBin, path.join(tree, "node/bin/node"));
    const bundledNodeLicense = nodeLicense ?? path.resolve(path.dirname(nodeBin), "..", "LICENSE");
    if (fs.lstatSync(bundledNodeLicense, { throwIfNoEntry: false })?.isFile()) {
      const dst = path.join(tree, "node/LICENSE");
      fs.copyFileSync(bundledNodeLicense, dst);
      fs.chmodSync(dst, 0o644);
    }
    const bin = path.join(tree, "bin");
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, "swarm"), LAUNCHER_SCRIPT, { mode: 0o755 });
    const helper = path.join(bin, "swarm-pty"), sourcePath = path.join(repoDir, "host", "pty.c");
    if (ptyBin) executable(ptyBin, helper);
    else if (target === currentTarget() && fs.existsSync(sourcePath)) compilePtyHelper(helper, { sourcePath, strip: true });
    const license = path.join(repoDir, "LICENSE");
    if (fs.existsSync(license)) fs.copyFileSync(license, path.join(tree, "LICENSE"));
  });
}

export function packPi(options) {
  const src = path.resolve(options.piSourceDir), outDir = path.resolve(options.outDir);
  if (outDir === src || outDir.startsWith(src + path.sep)) {
    throw new Error(`packPi output directory (${outDir}) must be outside piSourceDir (${src})`);
  }
  const packages = options.packages ?? scanPackages(src);
  if (!packages.length) throw new Error("Pi package scan found zero packages; refusing to pack unverified tree");
  const result = pack("pi", options.piVersion, { ...options, outDir }, packages, tree => copy(src, tree, PI_SKIP));
  return { ...result, packages: packages.length };
}

export function flags(words, switches) {
  const options = Object.fromEntries([
    ...words.split(" ").map(key => [key, { type: "string" }]),
    ...switches.split(" ").map(key => [key, { type: "boolean" }])
  ]);
  return parseArgs({ options }).values;
}

if (import.meta.main) {
  const args = flags("out target key-epoch built pi-dir repo version node node-license pty", "pi no-xz no-archives official");
  const options = {
    outDir: path.resolve(args.out ?? (args.pi ? path.join(os.tmpdir(), "orbit-swarm-pi-dist") : "./dist")),
    target: args.target, keyEpoch: Number(args["key-epoch"] ?? 1), built: args.built,
    xz: !args["no-xz"], archives: !args["no-archives"]
  };
  const result = args.pi
    ? packPi({ ...options, piSourceDir: args["pi-dir"] ?? ".", piVersion: args.version ?? "1.12.0" })
    : packCore({ ...options, official: args.official, repoDir: args.repo, version: args.version, nodeBin: args.node, nodeLicense: args["node-license"], ptyBin: args.pty });
  console.log(JSON.stringify({ ok: true, version: result.version, target: result.target, files: result.files }));
}
