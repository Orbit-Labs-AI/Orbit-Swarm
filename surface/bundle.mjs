import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  CANONICAL_TARGETS, currentTarget, parseSemver, parseSha256Sums, selectRelease, sha256, sha256File,
  verifyArchiveBytes, verifyBytes, verifyIndex, verifyManifestTree
} from "../core/release.mjs";
import { extractArchiveSafe } from "../core/tar.mjs";
import { failure } from "./installation.mjs";

async function fetchFromSource(from, file, size) {
  const limit = size ?? (file.endsWith(".sig") ? 64 : 8 * 1024 * 1024);
  const large = () => failure("Release file too large: " + file);
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 512 * 1024 * 1024) throw large();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(from)) {
    const full = path.join(from, file);
    if (!fs.existsSync(full)) throw failure(`missing file in release source: ${file}`, 3);
    if (fs.statSync(full).size > limit) throw large();
    return fs.readFileSync(full);
  }
  const signal = AbortSignal.timeout(60_000);
  let url = new URL(from.replace(/\/+$/, "") + "/" + file);
  for (let hop = 0; hop <= 5; hop++) {
    if (url.protocol !== "https:" || url.username || url.password) throw failure("Use an HTTPS release source without credentials.");
    const res = await fetch(url, { signal, redirect: "manual", credentials: "omit" });
    if (!res.ok) {
      await res.body?.cancel();
      const location = res.headers.get("location");
      if (location && [301, 302, 303, 307, 308].includes(res.status)) {
        url = new URL(location, url);
        continue;
      }
      throw failure(`failed to download ${file}: HTTP ${res.status}`);
    }
    if (Number(res.headers.get("content-length")) > limit) {
      await res.body?.cancel();
      throw large();
    }
    // Verification needs the whole signed message. Bound each read and keep just one archive buffer.
    const archive = size && Buffer.allocUnsafe(size), chunks = [];
    let n = 0;
    for await (const bytes of res.body) {
      if (n + bytes.length > limit) throw large();
      if (archive) archive.set(bytes, n);
      else chunks.push(bytes);
      n += bytes.length;
    }
    return archive ? archive.subarray(0, n) : Buffer.concat(chunks, n);
  }
  throw failure("Too many redirects for " + file);
}

export async function releaseSource({ from, fetcher, trust, embeddedKeys, now }) {
  const get = (file, size) => (fetcher ?? fetchFromSource)(from, file, size);
  const signed = (file, size) => Promise.all([get(file, size), get(file + ".sig")]);
  const [raw, signature] = await signed("releases.json");
  const verified = verifyIndex(raw, signature, trust, { embeddedKeys, now });
  const archive = async spec => {
    const { file } = spec;
    if (path.basename(file) !== file || !/^[\w-][\w.-]*$/.test(file)) throw failure("invalid release file name");
    const [bytes, sig] = await signed(file, spec.bytes);
    verifyArchiveBytes(bytes, sig, spec, verified.trustedKeys, verified.index.key_epoch);
    return [bytes, sig];
  };
  return { ...verified, raw, signature, get, signed, archive };
}

function freeBytes(dir) {
  const { bavail, bsize } = fs.statfsSync(dir);
  return bavail * bsize;
}

function hasXz() {
  const probe = spawnSync("xz", ["--version"], { stdio: "ignore", timeout: 5000 });
  return !probe.error && probe.status === 0;
}

export async function installArchive(source, folder, version, formats, {
  target = currentTarget(), preferXz = true, freeBytesFor = freeBytes, stage, trial
}) {
  parseSemver(version);
  const canXz = preferXz && formats.xz ? hasXz() : false;
  const format = canXz ? "xz" : formats.gz ? "gz" : formats.xz ? "xz" : null;
  const spec = format && formats[format];
  if (!spec) throw failure(`no archive format available for ${version} (${target})`, 3);
  if (format === "xz" && !canXz && !hasXz()) {
    throw failure(`xz is required to extract ${spec.file} (no gzip archive available)`, 3);
  }
  fs.mkdirSync(folder, { recursive: true, mode: 0o755 });
  const need = spec.bytes * 4 + 16 * 1024 * 1024;
  const available = freeBytesFor(folder);
  if (available < need) throw failure(`insufficient disk space in ${folder}: need ${need} bytes, have ${available}`, 6);
  const [bytes] = await source.archive(spec);
  const dir = path.join(folder, version);
  const verify = root => verifyManifestTree(root, {
    trustedKeys: source.trustedKeys, expectedVersion: version, expectedTarget: target, minKeyEpoch: source.index.key_epoch
  });
  using temp = fs.mkdtempDisposableSync(path.join(folder, ".new-"));
  stage?.(path.basename(temp.path));
  extractArchiveSafe(bytes, format, temp.path);
  verify(temp.path);
  await trial?.(temp.path);
  if (fs.existsSync(dir)) {
    verify(dir);
    if (sha256File(path.join(dir, "MANIFEST")) !== sha256File(path.join(temp.path, "MANIFEST"))) {
      throw failure(`installed version ${version} differs from the signed archive`, 5);
    }
  } else {
    fs.chmodSync(temp.path, 0o755);
    fs.renameSync(temp.path, dir);
  }
  return { dir, format };
}

export async function exportBundle({ destDir, channel = "stable", to, trust = {}, ...options }) {
  const dir = path.resolve(destDir);
  const existed = fs.existsSync(dir);
  if (existed) {
    if (!fs.statSync(dir).isDirectory()) throw failure(`bundle destination is not a directory: ${dir}`);
    if (fs.readdirSync(dir).length) throw failure(`bundle destination must be an empty directory: ${dir}`);
  }
  const written = [];
  let createdDir = false;
  const ensureDir = () => {
    if (!existed && !createdDir) {
      fs.mkdirSync(dir, { recursive: true });
      createdDir = true;
    }
  };
  const write = (file, data, mode = 0o644) => {
    ensureDir();
    const dst = path.join(dir, file);
    fs.writeFileSync(dst, data, { mode, flag: "wx" });
    written.push(dst);
  };
  try {
    const source = await releaseSource({ ...options, trust });
    const { index, trustedKeys } = source;
    const requestedVersion = to ?? index.channels?.[channel];
    if (!requestedVersion) throw failure(`no release available on channel ${channel}`, 3);
    const candidate = index.releases?.[requestedVersion];
    if (!candidate) throw failure(`version ${requestedVersion} not found in release index`, 3);
    const probeTarget = Object.keys(candidate.targets ?? {})[0];
    if (!probeTarget) throw failure(`no targets found for release ${requestedVersion}`, 3);
    const { release, version } = selectRelease(index, trust, { channel, to, target: probeTarget });
    const missingCore = CANONICAL_TARGETS.filter(t => {
      const formats = release.targets?.[t];
      return !formats || (!formats.gz && !formats.xz);
    });
    if (missingCore.length) {
      throw failure(`incomplete release ${version}: missing core target(s): ${missingCore.join(", ")}`, 3);
    }
    if (!release.pi || !release.pi.version || !release.pi.targets || typeof release.pi.targets !== "object") {
      throw failure(`incomplete release ${version}: missing built-in Pi archives`, 3);
    }
    parseSemver(release.pi.version);
    const missingPi = CANONICAL_TARGETS.filter(t => {
      const formats = release.pi.targets?.[t];
      return !formats || (!formats.gz && !formats.xz);
    });
    if (missingPi.length) {
      throw failure(`incomplete release ${version}: missing built-in Pi target(s): ${missingPi.join(", ")}`, 3);
    }
    const sums = await source.get("SHA256SUMS");
    const expected = parseSha256Sums(sums.toString("utf8"));
    const [script, sig] = await source.signed("install.sh");
    if (!trustedKeys.some(k => k.epoch === index.key_epoch && verifyBytes(script, sig, k.pubkey_b64))) {
      throw failure("install.sh.sig verification failed", 4);
    }
    const expectedScriptHash = expected.get("install.sh");
    if (!expectedScriptHash) throw failure("SHA256SUMS is missing install.sh", 4);
    if (expectedScriptHash !== sha256(script)) throw failure("install.sh SHA-256 mismatch with SHA256SUMS", 4);
    write("install.sh", script, 0o755);
    write("install.sh.sig", sig);
    for (const [kind, targets] of [["core", release.targets], ["pi", release.pi.targets]]) {
      for (const name of CANONICAL_TARGETS) {
        const { xz, gz } = targets[name];
        for (const spec of [xz, gz].filter(Boolean)) {
          const [bytes, signature] = await source.archive(spec);
          const expectedHash = expected.get(spec.file);
          if (!expectedHash) throw failure(`SHA256SUMS is missing ${spec.file} (${kind} ${name})`, 4);
          if (expectedHash !== spec.sha256) throw failure(`SHA256SUMS mismatch for ${spec.file} (${kind} ${name})`, 4);
          write(spec.file, bytes);
          write(spec.file + ".sig", signature);
        }
      }
    }
    write("SHA256SUMS", sums);
    write("releases.json", source.raw);
    write("releases.json.sig", source.signature);
    return {
      ok: true, dir, version, pi_version: release.pi.version,
      targets: [...CANONICAL_TARGETS], pi_targets: [...CANONICAL_TARGETS], files: written.length
    };
  } catch (error) {
    for (const file of written) fs.rmSync(file, { force: true });
    if (createdDir) { try { fs.rmdirSync(dir); } catch {} }
    throw error;
  }
}
