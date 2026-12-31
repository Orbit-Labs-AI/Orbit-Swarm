import crypto from "node:crypto";
import pkg from "../package.json" with { type: "json" };
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sha256FileHex as sha256File, syncPath, writeAtomic } from "./snapshot.mjs";
import { releaseFiles } from "./tar.mjs";

const cmpBytes = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const refusal = (message, exitCode = 4, error = "right", status = 403) =>
  Object.assign(new Error(message), { error, status, exitCode, say: message, toJSON: () => ({ error, status, say: message }) });
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const MAX_INDEX_AGE_MS = 180 * 24 * 3600_000;

export const MAKERS = pkg.makers ?? null;
export const PROTOCOL = Object.freeze({ major: 1, min: 1, max: 1 });
export const CANONICAL_TARGETS = Object.freeze(["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]);

// Epoch-1 Ed25519 release signing public key (private half lives only in the release keychain).
export const DEFAULT_TRUSTED_KEYS = Object.freeze([
  Object.freeze({ epoch: 1, pubkey_b64: "xU70+U6UJscZRg36TxcL9QU80j4qtyRz9UiLJtjFxwM=" })
]);

export const sha256 = data => crypto.hash("sha256", data, "hex");
export { sha256File };

// A live SQLite connection holds the OS lock; a path in a Set alone would let GC release it.
const locks = new Map();

export function processLock(file) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = path.join(fs.realpathSync(dir), path.basename(file));
  if (locks.has(key)) return null;
  if (!fs.existsSync(key)) fs.closeSync(fs.openSync(key, "a", 0o600));
  const db = new DatabaseSync(key, { timeout: 0 });
  try {
    db.exec("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    if ([5, 6].includes(error.errcode & 255)) return null;
    throw error;
  }
  locks.set(key, db);
  return () => {
    if (locks.get(key) !== db) return;
    try { db.close(); } finally { locks.delete(key); }
  };
}

export function writeJsonAtomic(file, value) {
  writeAtomic(file, JSON.stringify(value, null, 2) + "\n");
}

export function readJsonSafe(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw new Error(`${file}: ${error.message}`, { cause: error });
  }
}

export function atomicSwapSymlink(file, target) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file + ".new-" + crypto.randomBytes(6).toString("hex");
  fs.symlinkSync(target, tmp);
  try { fs.renameSync(tmp, file); }
  finally { fs.rmSync(tmp, { force: true }); }
  syncPath(dir);
}

export function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  return {
    pubkey_b64: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64"),
    private_pem: privateKey.export({ type: "pkcs8", format: "pem" })
  };
}

function validKey(value) {
  if (typeof value !== "string" || value.length !== 44) return false;
  const raw = Buffer.from(value, "base64");
  return raw.length === 32 && raw.some(byte => byte !== 0) && raw.toString("base64") === value;
}

export function publicKeyFromBase64(value) {
  if (!validKey(value)) throw new Error("Ed25519 public key must be 32 raw bytes");
  const raw = Buffer.from(value, "base64");
  return crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

export const signBytes = (bytes, key) => crypto.sign(null, bytes, key);

export function verifyBytes(bytes, signature, key) {
  if (signature.length !== 64) return false;
  try { return crypto.verify(null, bytes, publicKeyFromBase64(key), signature); }
  catch { return false; }
}

export function currentTarget(platform = process.platform, arch = process.arch) {
  if (!["darwin", "linux"].includes(platform) || !["arm64", "x64"].includes(arch)) {
    throw new Error(`unsupported target ${platform}-${arch}; Orbit Swarm ships for darwin/linux on arm64/x64`);
  }
  return platform + "-" + arch;
}

export function parseSemver(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(version ?? "").trim());
  if (!m) throw new Error(`invalid version: ${version}`);
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split(".").map(p => (/^\d+$/.test(p) ? Number(p) : p)) : []
  };
}

export function compareSemver(a, b) {
  const va = parseSemver(a), vb = parseSemver(b);
  for (const k of ["major", "minor", "patch"]) {
    if (va[k] !== vb[k]) return va[k] < vb[k] ? -1 : 1;
  }
  if (!va.pre.length && !vb.pre.length) return 0;
  if (!va.pre.length) return 1;
  if (!vb.pre.length) return -1;
  const len = Math.max(va.pre.length, vb.pre.length);
  for (let i = 0; i < len; i++) {
    if (i >= va.pre.length) return -1;
    if (i >= vb.pre.length) return 1;
    const x = va.pre[i], y = vb.pre[i];
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x < y ? -1 : 1;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return cmpBytes(x, y);
  }
  return 0;
}

function normRange(r) {
  if (Array.isArray(r) && r.length === 3) return { major: r[0], min: r[1], max: r[2] };
  if (Array.isArray(r) && r.length === 2) return { major: 1, min: r[0], max: r[1] };
  if (r && Number.isInteger(r.major) && Number.isInteger(r.min) && Number.isInteger(r.max)) return r;
  throw new Error(`invalid protocol range: ${JSON.stringify(r)}`);
}

export function negotiateProtocol(serverRange, clientRange) {
  const s = normRange(serverRange), c = normRange(clientRange);
  if (s.min > s.max || c.min > c.max || s.major < 1 || c.major < 0 || s.min < 0 || c.min < 0) {
    return { ok: false, status: 426, exitCode: 8, upgrade: "client", error: "invalid protocol range" };
  }
  if (s.major !== c.major) {
    const upgrade = c.major < s.major ? "client" : "server";
    return {
      ok: false, status: 426, exitCode: 8, upgrade,
      error: `incompatible protocol major (server ${s.major}, client ${c.major}); upgrade the ${upgrade}${upgrade === "client" ? " (swarm update)" : ""}`
    };
  }
  const low = Math.max(s.min, c.min), high = Math.min(s.max, c.max);
  if (low > high) {
    const upgrade = c.max < s.min ? "client" : "server";
    return {
      ok: false, status: 426, exitCode: 8, upgrade,
      error: `incompatible protocol range (server [${s.min},${s.max}], client [${c.min},${c.max}]); upgrade the ${upgrade}`
    };
  }
  return { ok: true, major: s.major, minor: high };
}

const metadata = new Set(["MANIFEST", "MANIFEST.sig"]);
const modeOf = mode => mode & 0o111 ? "0755" : "0644";

export function buildManifest(dir, { version, target, keyEpoch = 1, built = "1970-01-01T00:00:00Z" }) {
  parseSemver(version);
  const rows = [`orbit-swarm-manifest 1 version=${version} target=${target} key_epoch=${keyEpoch} built=${built}`];
  for (const { name, file, mode, size } of releaseFiles(dir, metadata)) {
    rows.push(`${modeOf(mode)} ${size} ${sha256File(file)} ${name}`);
  }
  return rows.join("\n") + "\n";
}

export function parseManifest(text) {
  if (text.includes("\r")) throw new Error("MANIFEST must use LF line endings");
  const lines = text.split("\n");
  if (lines.at(-1) !== "") throw new Error("MANIFEST must end with LF");
  lines.pop();
  if (!lines.length) throw new Error("empty MANIFEST");
  const hdr = /^orbit-swarm-manifest 1 version=(\S+) target=(\S+) key_epoch=(\d+) built=(\S+)$/.exec(lines[0]);
  if (!hdr) throw new Error(`invalid MANIFEST header: ${lines[0]}`);
  const files = new Map();
  let prev = null;
  for (let i = 1; i < lines.length; i++) {
    const m = /^(0644|0755) (\d+) ([0-9a-f]{64}) (.+)$/.exec(lines[i]);
    if (!m) throw new Error(`invalid MANIFEST line ${i + 1}`);
    const rel = m[4];
    if (metadata.has(rel) || rel.startsWith("/") || rel.split("/").some(p => !p || p === "." || p === "..")) {
      throw new Error(`unsafe MANIFEST path: ${rel}`);
    }
    if (prev !== null && cmpBytes(prev, rel) >= 0) throw new Error(`MANIFEST paths not strictly sorted at ${rel}`);
    prev = rel;
    files.set(rel, { mode: m[1], size: Number(m[2]), sha256: m[3] });
  }
  return { version: hdr[1], target: hdr[2], key_epoch: Number(hdr[3]), built: hdr[4], files };
}

function keysForEpoch(trustedKeys, epoch) {
  return (trustedKeys ?? []).filter(k => k.epoch === epoch && !k.placeholder && validKey(k.pubkey_b64));
}

export function verifyManifestTree(dir, {
  trustedKeys = DEFAULT_TRUSTED_KEYS, expectedVersion, expectedTarget, minKeyEpoch = 1
} = {}) {
  function read(name) {
    const file = path.join(dir, name);
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw refusal("missing or invalid " + name);
    return fs.readFileSync(file);
  }
  const raw = read("MANIFEST"), sig = read("MANIFEST.sig");
  const parsed = parseManifest(raw.toString("utf8"));
  const { key_epoch: epoch, version, target, files } = parsed;
  if (epoch < minKeyEpoch) throw refusal(`MANIFEST key_epoch ${epoch} is below trusted floor ${minKeyEpoch}`);
  const candidates = keysForEpoch(trustedKeys, epoch);
  if (!candidates.length) throw refusal(`no trusted key for MANIFEST key_epoch ${epoch}; obtain a trusted intermediate release`);
  if (!candidates.some(k => verifyBytes(raw, sig, k.pubkey_b64))) throw refusal("invalid MANIFEST.sig signature");
  if (expectedVersion && version !== expectedVersion) throw refusal(`MANIFEST version ${version} does not match expected ${expectedVersion}`);
  if (expectedTarget && target !== expectedTarget) throw refusal(`MANIFEST target ${target} does not match expected ${expectedTarget}`);
  const missing = new Map(files), parents = new Set();
  for (const name of files.keys()) {
    for (let i = name.indexOf("/"); i > 0; i = name.indexOf("/", i + 1)) parents.add(name.slice(0, i));
  }
  for (const { name, file, mode, size } of releaseFiles(dir, metadata, parents)) {
    const entry = missing.get(name);
    if (!entry) throw refusal(`extra untracked file not in MANIFEST: ${name}`);
    if (modeOf(mode) !== entry.mode) throw refusal(`mode mismatch for ${name}: got ${modeOf(mode)}, expected ${entry.mode}`);
    if (size !== entry.size) throw refusal(`size mismatch for ${name}: got ${size}, expected ${entry.size}`);
    if (sha256File(file) !== entry.sha256) throw refusal(`SHA-256 mismatch for ${name}`);
    missing.delete(name);
  }
  if (missing.size) throw refusal(`missing file listed in MANIFEST: ${missing.keys().next().value}`);
  return parsed;
}

export function mergeYanked(existing = [], incoming = []) {
  const withdrawn = new Map();
  for (const item of [...existing, ...incoming]) {
    if (!item?.version) continue;
    const prior = withdrawn.get(item.version);
    withdrawn.set(item.version, {
      version: item.version, why: item.why || prior?.why || "", stop: !!(item.stop || prior?.stop)
    });
  }
  return [...withdrawn.values()].sort((a, b) => compareSemver(a.version, b.version));
}

export function effectiveTrustedKeys(trust, embeddedKeys = DEFAULT_TRUSTED_KEYS, now = Date.now()) {
  const out = [];
  const add = k => {
    if (k?.placeholder || !validKey(k?.pubkey_b64) || !Number.isSafeInteger(k.epoch) || k.epoch < 1) return;
    if (k.valid_from != null && !(Date.parse(k.valid_from) <= now)) return;
    if (!out.some(e => e.epoch === k.epoch && e.pubkey_b64 === k.pubkey_b64)) out.push({ epoch: k.epoch, pubkey_b64: k.pubkey_b64 });
  };
  for (const k of embeddedKeys ?? []) add(k);
  for (const k of trust?.trusted_keys ?? []) add(k);
  if (trust?.next_key) add(trust.next_key);
  return out;
}

export function verifyIndex(raw, signature, trust = {}, { embeddedKeys, now = Date.now() } = {}) {
  let index;
  try { index = JSON.parse(raw.toString("utf8")); }
  catch (error) { throw refusal(`invalid releases.json: ${error.message}`); }
  const { key_epoch: epoch, published_at: published, min_version: floor } = index;
  if (index.form !== 1) throw refusal(`unsupported releases.json form: ${index.form}`);
  if (!Number.isInteger(epoch) || epoch < 1) throw refusal("invalid key_epoch in releases.json");
  const at = Date.parse(published), prior = Date.parse(trust.published_at);
  if (!Number.isFinite(at)) throw refusal("invalid published_at in releases.json");
  parseSemver(floor);
  const trustedKeys = effectiveTrustedKeys(trust, embeddedKeys, now);
  const candidates = keysForEpoch(trustedKeys, epoch);
  if (!candidates.length) throw refusal(`release index uses untrusted key_epoch ${epoch}; obtain a trusted intermediate release separately`);
  if (!candidates.some(k => verifyBytes(raw, signature, k.pubkey_b64))) throw refusal("releases.json.sig verification failed");

  const digest = sha256(raw);
  if (epoch < trust.key_epoch) throw refusal(`release index key_epoch ${epoch} decreased below trusted ${trust.key_epoch}`);
  if (at < prior) throw refusal(`release index replay rejected: published_at ${published} precedes ${trust.published_at}`);
  if (at === prior && trust.index_sha256 && trust.index_sha256 !== digest) {
    throw refusal("release index conflict: equal published_at with different digest");
  }
  if (trust.min_version && compareSemver(floor, trust.min_version) < 0) {
    throw refusal(`release index min_version ${floor} decreased below trusted ${trust.min_version}`);
  }
  const warnings = now - at > MAX_INDEX_AGE_MS ? [`release index is more than 180 days old (published ${published})`] : [];
  return { index, index_sha256: digest, trustedKeys, yanked: mergeYanked(trust.yanked, index.yanked), warnings };
}

function minimum(trust, index) {
  return trust.min_version && compareSemver(trust.min_version, index.min_version) > 0 ? trust.min_version : index.min_version;
}

export function advanceTrust(trust = {}, { index, index_sha256, yanked }) {
  const keys = [...(trust.trusted_keys ?? [])], next = index.next_key;
  if (next?.pubkey_b64 && Number.isInteger(next.epoch) && !keys.some(k => k.epoch === next.epoch && k.pubkey_b64 === next.pubkey_b64)) {
    keys.push({ epoch: next.epoch, pubkey_b64: next.pubkey_b64, valid_from: next.valid_from ?? null });
  }
  return {
    ...trust, key_epoch: Math.max(trust.key_epoch ?? 0, index.key_epoch), published_at: index.published_at,
    index_sha256, min_version: minimum(trust, index), yanked, trusted_keys: keys
  };
}

export const yankedInfo = (list = [], version) => list.find(y => y.version === version) ?? null;

export function selectRelease(index, trust = {}, { channel = "stable", to, currentVersion, target = currentTarget(), bad = [] } = {}) {
  const version = to ?? index.channels?.[channel];
  if (!version) throw refusal(`no release available on channel ${channel}`, 3, "missing", 404);
  const release = index.releases?.[version];
  if (!release) throw refusal(`version ${version} not found in release index`, 3, "missing", 404);
  const y = yankedInfo(mergeYanked(trust.yanked, index.yanked), version);
  if (y) throw refusal(`version ${version} is withdrawn${y.stop ? " (stopped)" : ""}: ${y.why}`);
  const floor = minimum(trust, index);
  if (compareSemver(version, floor) < 0) throw refusal(`version ${version} is below minimum allowed version ${floor}`);
  const failed = bad.find(b => b.version === version);
  if (failed) throw refusal(`version ${version} previously failed on this installation: ${failed.why}`);
  if (currentVersion && compareSemver(version, currentVersion) < 0) {
    if (!to) throw refusal(`refusing implicit downgrade from ${currentVersion} to ${version}`);
    throw refusal(`refusing downgrade from ${currentVersion} to ${version}; use swarm update --back to restore previous version`);
  }
  const build = release.targets?.[target];
  if (!build) throw refusal(`version ${version} has no build for ${target}`, 3, "missing", 404);
  return { version, release, target: build, same: currentVersion === version };
}

export function verifyArchiveBytes(bytes, signature, spec, trustedKeys, keyEpoch) {
  if (bytes.length !== spec.bytes) throw refusal(`archive size mismatch for ${spec.file}: got ${bytes.length}, expected ${spec.bytes}`);
  const digest = sha256(bytes);
  if (digest !== spec.sha256) throw refusal(`archive SHA-256 mismatch for ${spec.file}`);
  if (!keysForEpoch(trustedKeys, keyEpoch).some(k => verifyBytes(bytes, signature, k.pubkey_b64))) {
    throw refusal(`archive signature verification failed for ${spec.file}`);
  }
  return { bytes: bytes.length, sha256: digest };
}

export function formatSha256Sums(entries) {
  const sorted = entries.toSorted((a, b) => cmpBytes(a.file, b.file));
  return sorted.map(e => `${e.sha256}  ${e.file}`).join("\n") + "\n";
}

export function parseSha256Sums(text) {
  const map = new Map();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!m) throw new Error(`invalid SHA256SUMS line: ${line}`);
    map.set(m[2], m[1]);
  }
  return map;
}

const FORBIDDEN_LICENSE = /(?:^|[^A-Za-z])(AGPL|GPL|SSPL|LGPL-static)(?:[^A-Za-z]|$)/i;
const ALLOWED_EXPRESSION = /^[0-9A-Za-z.+-]+(?:\s+(?:OR|AND|WITH)\s+[0-9A-Za-z.+-]+)*$/;

export function checkLicenses(packages) {
  const violations = [];
  for (const pkg of packages) {
    const lic = String(pkg.license ?? "").trim();
    if (!lic || lic === "UNKNOWN" || lic === "UNLICENSED") {
      violations.push({ name: pkg.name, version: pkg.version, license: lic || "missing", why: "missing or unlicensed" });
      continue;
    }
    const clean = lic.replace(/[()]/g, " ").replace(/\s+/g, " ").trim();
    if (FORBIDDEN_LICENSE.test(clean) || /\bLGPL\b/i.test(clean)) {
      violations.push({ name: pkg.name, version: pkg.version, license: lic, why: "copyleft licence forbidden in distribution" });
    } else if (!ALLOWED_EXPRESSION.test(clean)) {
      violations.push({ name: pkg.name, version: pkg.version, license: lic, why: "unrecognized SPDX licence expression" });
    }
  }
  if (violations.length) {
    const detail = violations.map(v => `${v.name}@${v.version} (${v.license}): ${v.why}`).join("; ");
    const error = new Error(`licence gate failed: ${detail}`);
    error.violations = violations;
    throw error;
  }
  return { ok: true, count: packages.length };
}

export function buildNotice(kind, packages = []) {
  const lines = kind === "core" ? [
    "Orbit Swarm — Third-Party Notices", "", "Orbit Swarm is licensed under the MIT License.", "", "Bundled components:",
    "- Node.js (MIT) including V8 (BSD-3-Clause), OpenSSL (Apache-2.0), zlib (Zlib), llhttp (MIT), ICU (Unicode-3.0)",
    "- xterm.js 6.0.0 (MIT), web/xterm.js and web/xterm.css; its notice stands in web/xterm.LICENSE"
  ] : ["Orbit Swarm Built-in Pi — Third-Party Notices", ""];
  const notices = packages.map(p => `- ${p.name}@${p.version} (${p.license})`);
  return [...lines, ...notices.sort()].join("\n") + "\n";
}
