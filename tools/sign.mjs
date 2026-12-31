#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createPrivateKey, createPublicKey } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildManifest, compareSemver, formatSha256Sums, generateKeyPair, mergeYanked,
  parseManifest, parseSemver, readJsonSafe, sha256, signBytes
} from "../core/release.mjs";
import { archives, archivesAsync, flags } from "./pack.mjs";

export const DEFAULT_KEYCHAIN_SERVICE = "orbit-swarm-release";
export const keychainAccount = (keyEpoch = 1) => `epoch-${keyEpoch}`;

function validateKeychainId(label, value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9._-]+$/.test(value)) {
    throw new Error(`invalid keychain ${label}: must match [A-Za-z0-9._-]+`);
  }
  return value;
}

export function decodeKeychainSecret(raw) {
  const trimmed = String(raw ?? "").replace(/[\r\n]+$/, "");
  if (!trimmed) return "";
  if (!trimmed.includes("BEGIN") && trimmed.length % 2 === 0 && /^[0-9a-f]+$/i.test(trimmed)) {
    return Buffer.from(trimmed, "hex").toString("utf8");
  }
  return trimmed;
}

function assertValidEd25519PrivateKey(pem) {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("expected an Ed25519 private key");
  return key;
}

export function storePrivateKeyInKeychain(privateKeyPem, {
  service = DEFAULT_KEYCHAIN_SERVICE, account = keychainAccount(1), exec = execFileSync
} = {}) {
  validateKeychainId("service", service);
  validateKeychainId("account", account);
  assertValidEd25519PrivateKey(privateKeyPem);
  const hex = Buffer.from(privateKeyPem, "utf8").toString("hex");
  const line = `add-generic-password -U -s "${service}" -a "${account}" -X ${hex}\n`;
  try {
    exec("security", ["-i"], { input: line, stdio: ["pipe", "pipe", "pipe"], timeout: 10_000 });
  } catch (error) {
    throw new Error(`failed to store signing key in macOS keychain (${service}/${account}): ${error.code ?? "security error"}`);
  }
  return { service, account };
}

export function generateKeyPairInKeychain({
  service = DEFAULT_KEYCHAIN_SERVICE, account, keyEpoch = 1, exec = execFileSync
} = {}) {
  if (!Number.isInteger(keyEpoch) || keyEpoch < 1) throw new Error(`invalid key_epoch: ${keyEpoch}`);
  const acct = account ?? keychainAccount(keyEpoch);
  const pair = generateKeyPair();
  storePrivateKeyInKeychain(pair.private_pem, { service, account: acct, exec });
  return { service, account: acct, key_epoch: keyEpoch, pubkey_b64: pair.pubkey_b64 };
}

export function readPrivateKeyFromKeychain({
  service = DEFAULT_KEYCHAIN_SERVICE, account = keychainAccount(1), exec = execFileSync
} = {}) {
  validateKeychainId("service", service);
  validateKeychainId("account", account);
  let raw;
  try {
    raw = exec("security", ["find-generic-password", "-s", service, "-a", account, "-w"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000
    });
  } catch (error) {
    throw new Error(`failed to read signing key from macOS keychain (${service}/${account}): ${error.code ?? "not found or locked"}`);
  }
  const pem = decodeKeychainSecret(raw);
  assertValidEd25519PrivateKey(pem);
  return pem;
}

export function publicKeyFromPrivatePem(privateKeyPem) {
  return createPublicKey(assertValidEd25519PrivateKey(privateKeyPem))
    .export({ type: "spki", format: "der" }).subarray(-32).toString("base64");
}

export function readPublicKeyFromKeychain(options = {}) {
  return publicKeyFromPrivatePem(readPrivateKeyFromKeychain(options));
}

function resolvePrivateKey(args, keyEpoch) {
  const service = args.service ?? DEFAULT_KEYCHAIN_SERVICE;
  const account = args.account ?? keychainAccount(keyEpoch);
  if (args.keychain) return readPrivateKeyFromKeychain({ service, account });
  if (args.key?.startsWith("keychain:")) {
    const [svc, acct = account] = args.key.slice("keychain:".length).split("/");
    return readPrivateKeyFromKeychain({ service: svc || service, account: acct });
  }
  return fs.readFileSync(args.key ?? "./release-key.pem", "utf8");
}

export function writeKeyPair(outDir, name = "release-key") {
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const pair = generateKeyPair();
  const privFile = path.join(outDir, `${name}.pem`);
  const pubFile = path.join(outDir, `${name}.pub`);
  fs.writeFileSync(privFile, pair.private_pem, { mode: 0o600 });
  fs.chmodSync(privFile, 0o600);
  fs.writeFileSync(pubFile, pair.pubkey_b64 + "\n", { mode: 0o644 });
  return { ...pair, privFile, pubFile };
}

function batch(dirs, keyEpoch, version, kind) {
  const targets = new Map();
  for (const dir of dirs.toSorted()) {
    const file = path.join(dir, "MANIFEST");
    const raw = fs.readFileSync(file, "utf8");
    const manifest = parseManifest(raw);
    const { target, built } = manifest;
    version ??= manifest.version;
    if (manifest.version !== version || manifest.key_epoch !== keyEpoch) {
      throw new Error(`mixed ${kind} batch: expected version ${version} and key_epoch ${keyEpoch} in ${dir}`);
    }
    if (targets.has(target)) throw new Error(`duplicate target ${target} in batch`);
    if (buildManifest(dir, { version, target, keyEpoch, built }) !== raw) throw new Error(`MANIFEST mismatch in ${dir}`);
    targets.set(target, { dir, raw });
  }
  return { version, targets };
}

function prepareSign({ coreTrees, piTrees = [], outDir, privateKeyPem, keyEpoch = 1, version, minVersion = "0.1.0" }) {
  parseSemver(version);
  parseSemver(minVersion);
  if (!coreTrees?.length) throw new Error("signRelease requires at least one core target tree");
  const core = batch(coreTrees, keyEpoch, version, "release");
  const pi = batch(piTrees, keyEpoch, null, "Pi");
  fs.mkdirSync(outDir, { recursive: true });
  const sums = [];
  function publish(file, bytes, mode = 0o644) {
    const dest = path.join(outDir, file);
    const digest = sha256(bytes);
    fs.writeFileSync(dest, bytes, { mode });
    fs.writeFileSync(dest + ".sig", signBytes(bytes, privateKeyPem));
    sums.push({ file, sha256: digest });
    return { file, bytes: bytes.length, sha256: digest };
  }
  return { core, pi, sums, publish };
}

function finalizeSign({
  outDir, privateKeyPem, keyEpoch = 1, version, channel = "stable", channels,
  minVersion = "0.1.0", publishedAt, yanked = [], nextKey = null, protocol = [1, 1], schema = 1,
  reversible = true, notesUrl, installShPath, previousIndex, sums, publish, coreTargets, piVersion, piTargets
}) {
  const release = {
    at: publishedAt, protocol, schema, reversible,
    notes_url: notesUrl || `https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/tag/v${version}`,
    targets: coreTargets
  };
  if (piVersion) release.pi = { version: piVersion, targets: piTargets };
  if (installShPath) {
    const key = createPublicKey(privateKeyPem).export({ type: "spki", format: "der" }).subarray(-32).toString("base64");
    const script = fs.readFileSync(installShPath, "utf8").replace(/^RELEASE_KEY=.*$/m, 'RELEASE_KEY="' + key + '"');
    publish("install.sh", Buffer.from(script), 0o755);
  }
  const listed = new Set(sums.map(item => item.file));
  for (const prior of Object.values(previousIndex?.releases ?? {})) {
    for (const target of [prior.targets, prior.pi?.targets ?? {}]) {
      for (const formats of Object.values(target)) {
        for (const spec of Object.values(formats)) {
          if (listed.has(spec.file) || !fs.existsSync(path.join(outDir, spec.file))) continue;
          sums.push(spec);
          listed.add(spec.file);
        }
      }
    }
  }
  const shaSumsText = formatSha256Sums(sums);
  fs.writeFileSync(path.join(outDir, "SHA256SUMS"), shaSumsText);
  const floor = previousIndex?.min_version;
  const index = {
    form: 1, key_epoch: keyEpoch, published_at: publishedAt, next_key: nextKey,
    channels: channels ?? { ...previousIndex?.channels, [channel]: version },
    min_version: floor && compareSemver(floor, minVersion) > 0 ? floor : minVersion,
    yanked: mergeYanked(previousIndex?.yanked ?? [], yanked),
    releases: { ...previousIndex?.releases, [version]: release }
  };
  const rawIndex = Buffer.from(JSON.stringify(index, null, 2) + "\n");
  const indexSig = signBytes(rawIndex, privateKeyPem);
  fs.writeFileSync(path.join(outDir, "releases.json"), rawIndex);
  fs.writeFileSync(path.join(outDir, "releases.json.sig"), indexSig);
  return { index, rawIndex, indexSig, shaSumsText };
}

export function signRelease(options) {
  const {
    privateKeyPem, publishedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), xz = true
  } = options;
  const { core, pi, sums, publish } = prepareSign(options);
  function sign({ version, targets }, prefix) {
    const result = {};
    for (const [target, { dir, raw }] of targets) {
      fs.writeFileSync(path.join(dir, "MANIFEST.sig"), signBytes(raw, privateKeyPem));
      result[target] = {};
      for (const [format, file, bytes] of archives(dir, `${prefix}-${version}-${target}`, xz)) {
        result[target][format] = publish(file, bytes);
      }
    }
    return result;
  }
  return finalizeSign({
    ...options, publishedAt, sums, publish,
    coreTargets: sign(core, "orbit-swarm"),
    piVersion: pi.version,
    piTargets: pi.version ? sign(pi, "orbit-swarm-pi") : undefined
  });
}

async function runPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const count = Math.max(1, Math.min(limit, items.length || 1));
  await Promise.all(Array.from({ length: count }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  }));
  return results;
}

export async function signReleaseAsync(options) {
  const {
    privateKeyPem, publishedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), xz = true, jobs = 4
  } = options;
  const { core, pi, sums, publish } = prepareSign(options);
  const concurrency = Number.isFinite(Number(jobs)) && Number(jobs) >= 1 ? Math.floor(Number(jobs)) : 4;
  async function signParallel({ version, targets }, prefix) {
    const entries = [...targets.entries()];
    const built = await runPool(entries, concurrency, async ([target, { dir, raw }]) => {
      fs.writeFileSync(path.join(dir, "MANIFEST.sig"), signBytes(raw, privateKeyPem));
      const formats = {};
      for (const [format, file, bytes] of await archivesAsync(dir, `${prefix}-${version}-${target}`, xz)) {
        formats[format] = publish(file, bytes);
      }
      return [target, formats];
    });
    return Object.fromEntries(built);
  }
  return finalizeSign({
    ...options, publishedAt, sums, publish,
    coreTargets: await signParallel(core, "orbit-swarm"),
    piVersion: pi.version,
    piTargets: pi.version ? await signParallel(pi, "orbit-swarm-pi") : undefined
  });
}

if (import.meta.main) {
  const args = flags("out name stage key service account version previous-index key-epoch channel min-version install-sh published-at notes-url jobs", "keygen keychain pubkey no-xz");
  const keyEpoch = Number(args["key-epoch"] ?? 1);
  if (args.keygen) {
    if (args.keychain) {
      const result = generateKeyPairInKeychain({
        service: args.service ?? DEFAULT_KEYCHAIN_SERVICE,
        account: args.account ?? keychainAccount(keyEpoch),
        keyEpoch
      });
      console.log(JSON.stringify({ ok: true, keychain: true, ...result }));
    } else {
      const { privFile, pubFile, pubkey_b64 } = writeKeyPair(path.resolve(args.out ?? "."), args.name);
      console.log(JSON.stringify({ ok: true, privFile, pubFile, pubkey_b64 }));
    }
  } else if (args.pubkey) {
    const pubkey_b64 = publicKeyFromPrivatePem(resolvePrivateKey(args, keyEpoch));
    console.log(JSON.stringify({ ok: true, pubkey_b64 }));
  } else {
    const { version } = args;
    const stage = path.resolve(args.stage ?? "./dist");
    const trees = prefix => fs.readdirSync(stage, { withFileTypes: true })
      .filter(e => e.isDirectory() && e.name.startsWith(prefix)).map(e => path.join(stage, e.name));
    const { index } = await signReleaseAsync({
      version, coreTrees: trees(`orbit-swarm-${version}-`), piTrees: trees("orbit-swarm-pi-"),
      outDir: path.resolve(args.out ?? "./signed"), privateKeyPem: resolvePrivateKey(args, keyEpoch),
      keyEpoch, channel: args.channel, minVersion: args["min-version"],
      publishedAt: args["published-at"], notesUrl: args["notes-url"],
      installShPath: args["install-sh"], xz: !args["no-xz"],
      jobs: args.jobs,
      previousIndex: args["previous-index"] && readJsonSafe(args["previous-index"])
    });
    console.log(JSON.stringify({ ok: true, version, key_epoch: index.key_epoch, targets: Object.keys(index.releases[version].targets) }));
  }
}
