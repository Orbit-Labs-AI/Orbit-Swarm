#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createPrivateKey, createPublicKey } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CODE } from "../core/paths.mjs";
import {
  buildManifest, CANONICAL_TARGETS, compareSemver, formatSha256Sums, generateKeyPair, mergeYanked,
  parseManifest, parseSemver, parseSha256Sums, readJsonSafe, sha256, signBytes,
  verifyArchiveBytes, verifyBytes, verifyIndex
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

export const DEFAULT_INSTALL_SH = path.join(CODE, "install.sh");

function resolveInstallShPath(installShPath, allowPartial) {
  if (installShPath === false || installShPath === null) {
    if (!allowPartial) throw new Error("signed official release requires install.sh and install.sh.sig");
    return null;
  }
  const resolved = installShPath ? path.resolve(installShPath) : DEFAULT_INSTALL_SH;
  if (!fs.existsSync(resolved)) throw new Error(`install.sh template not found: ${resolved}`);
  const script = fs.readFileSync(resolved, "utf8");
  if (!/^RELEASE_KEY=.*$/m.test(script)) throw new Error(`install.sh template is missing RELEASE_KEY declaration: ${resolved}`);
  return resolved;
}

export function verifySignedRelease(outDir, {
  version,
  publicKeyB64,
  keyEpoch = 1,
  expectedTargets = CANONICAL_TARGETS,
  expectedPiTargets = CANONICAL_TARGETS,
  requirePi = true,
  requireInstallSh = true,
  xz = true,
  now
} = {}) {
  const dir = path.resolve(outDir);
  const readFile = file => {
    const full = path.join(dir, file);
    if (!fs.existsSync(full)) throw new Error(`signed release verification failed: missing ${file} in ${dir}`);
    return fs.readFileSync(full);
  };
  const trustedKeys = [{ epoch: keyEpoch, pubkey_b64: publicKeyB64 }];
  const rawIndex = readFile("releases.json");
  const indexSig = readFile("releases.json.sig");
  const parsed = JSON.parse(rawIndex.toString("utf8"));
  const checkNow = now ?? (Number.isFinite(Date.parse(parsed.published_at)) ? Date.parse(parsed.published_at) : Date.now());
  const verified = verifyIndex(rawIndex, indexSig, {}, { embeddedKeys: trustedKeys, now: checkNow });
  const release = verified.index.releases?.[version];
  if (!release) throw new Error(`signed release verification failed: version ${version} missing from releases.json`);

  const sums = parseSha256Sums(readFile("SHA256SUMS").toString("utf8"));
  if (requireInstallSh) {
    const script = readFile("install.sh");
    const scriptSig = readFile("install.sh.sig");
    if (!verifyBytes(script, scriptSig, publicKeyB64)) {
      throw new Error("signed release verification failed: install.sh.sig is invalid");
    }
    if (sums.get("install.sh") !== sha256(script)) {
      throw new Error("signed release verification failed: install.sh missing or mismatched in SHA256SUMS");
    }
    const pinned = /^RELEASE_KEY="([^"]+)"$/m.exec(script.toString("utf8"))?.[1];
    if (pinned !== publicKeyB64) {
      throw new Error("signed release verification failed: install.sh RELEASE_KEY does not match signing public key");
    }
  }

  const requiredFormats = xz ? ["gz", "xz"] : ["gz"];
  const verifyTargetSet = (label, targetMap, wantedTargets) => {
    for (const target of wantedTargets) {
      const formats = targetMap?.[target];
      if (!formats) throw new Error(`signed release verification failed: missing ${label} target ${target}`);
      for (const fmt of requiredFormats) {
        const spec = formats[fmt];
        if (!spec?.file) throw new Error(`signed release verification failed: missing ${label} ${target} ${fmt} archive`);
        const archiveBytes = readFile(spec.file);
        const archiveSig = readFile(spec.file + ".sig");
        verifyArchiveBytes(archiveBytes, archiveSig, spec, trustedKeys, keyEpoch);
        if (sums.get(spec.file) !== spec.sha256) {
          throw new Error(`signed release verification failed: ${spec.file} missing or mismatched in SHA256SUMS`);
        }
      }
    }
  };

  verifyTargetSet("core", release.targets, expectedTargets);
  if (requirePi) {
    if (!release.pi?.version || !release.pi?.targets) {
      throw new Error(`signed release verification failed: release ${version} is missing built-in Pi targets`);
    }
    parseSemver(release.pi.version);
    verifyTargetSet("Pi", release.pi.targets, expectedPiTargets);
  } else if (release.pi?.targets) {
    verifyTargetSet("Pi", release.pi.targets, Object.keys(release.pi.targets));
  }

  return {
    ok: true,
    version,
    pi_version: release.pi?.version ?? null,
    targets: Object.keys(release.targets),
    pi_targets: Object.keys(release.pi?.targets ?? {}),
    install_sh: requireInstallSh
  };
}

function prepareSign({ coreTrees, piTrees = [], outDir, privateKeyPem, keyEpoch = 1, version, minVersion = "0.1.0", installShPath, allowPartial = false }) {
  parseSemver(version);
  parseSemver(minVersion);
  if (!coreTrees?.length) throw new Error("signRelease requires at least one core target tree");
  const core = batch(coreTrees, keyEpoch, version, "release");
  const pi = batch(piTrees, keyEpoch, null, "Pi");
  if (!allowPartial) {
    const missingCore = CANONICAL_TARGETS.filter(t => !core.targets.has(t));
    if (missingCore.length) {
      throw new Error(`incomplete release batch: missing core target(s): ${missingCore.join(", ")}`);
    }
    if (!pi.version) {
      throw new Error("incomplete release batch: missing built-in Pi target trees");
    }
    const missingPi = CANONICAL_TARGETS.filter(t => !pi.targets.has(t));
    if (missingPi.length) {
      throw new Error(`incomplete release batch: missing built-in Pi target(s): ${missingPi.join(", ")}`);
    }
  }
  const resolvedInstallSh = resolveInstallShPath(installShPath, allowPartial);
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
  return { core, pi, sums, publish, resolvedInstallSh };
}

function finalizeSign({
  outDir, privateKeyPem, keyEpoch = 1, version, channel = "stable", channels,
  minVersion = "0.1.0", publishedAt, yanked = [], nextKey = null, protocol = [1, 1], schema = 1,
  reversible = true, notesUrl, resolvedInstallSh, allowPartial = false, xz = true,
  previousIndex, sums, publish, coreTargets, piVersion, piTargets
}) {
  const release = {
    at: publishedAt, protocol, schema, reversible,
    notes_url: notesUrl || `https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/tag/v${version}`,
    targets: coreTargets
  };
  if (piVersion) release.pi = { version: piVersion, targets: piTargets };
  const pubkey = publicKeyFromPrivatePem(privateKeyPem);
  if (resolvedInstallSh) {
    const script = fs.readFileSync(resolvedInstallSh, "utf8").replace(/^RELEASE_KEY=.*$/m, 'RELEASE_KEY="' + pubkey + '"');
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
  const verification = verifySignedRelease(outDir, {
    version,
    publicKeyB64: pubkey,
    keyEpoch,
    expectedTargets: allowPartial ? Object.keys(coreTargets) : CANONICAL_TARGETS,
    expectedPiTargets: allowPartial ? Object.keys(piTargets ?? {}) : CANONICAL_TARGETS,
    requirePi: !allowPartial,
    requireInstallSh: Boolean(resolvedInstallSh),
    xz,
    now: Date.parse(publishedAt)
  });
  return { index, rawIndex, indexSig, shaSumsText, verification };
}

export function signRelease(options) {
  const {
    privateKeyPem, publishedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), xz = true
  } = options;
  const { core, pi, sums, publish, resolvedInstallSh } = prepareSign(options);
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
    ...options, publishedAt, xz, sums, publish, resolvedInstallSh,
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
  const { core, pi, sums, publish, resolvedInstallSh } = prepareSign(options);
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
    ...options, publishedAt, xz, sums, publish, resolvedInstallSh,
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
    const { index, verification } = await signReleaseAsync({
      version, coreTrees: trees(`orbit-swarm-${version}-`), piTrees: trees("orbit-swarm-pi-"),
      outDir: path.resolve(args.out ?? "./signed"), privateKeyPem: resolvePrivateKey(args, keyEpoch),
      keyEpoch, channel: args.channel, minVersion: args["min-version"],
      publishedAt: args["published-at"], notesUrl: args["notes-url"],
      installShPath: args["install-sh"] ?? DEFAULT_INSTALL_SH, xz: !args["no-xz"],
      allowPartial: false,
      jobs: args.jobs,
      previousIndex: args["previous-index"] && readJsonSafe(args["previous-index"])
    });
    console.log(JSON.stringify({
      ok: true, version, pi_version: verification.pi_version, key_epoch: index.key_epoch,
      targets: verification.targets, pi_targets: verification.pi_targets, install_sh: verification.install_sh
    }));
  }
}
