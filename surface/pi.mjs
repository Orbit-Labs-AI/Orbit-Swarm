import fs from "node:fs";
import path from "node:path";
import { pathsFor } from "../core/paths.mjs";
import {
  advanceTrust, currentTarget, effectiveTrustedKeys, parseSemver, readJsonSafe,
  selectRelease, verifyManifestTree, writeJsonAtomic
} from "../core/release.mjs";
import { installArchive, releaseSource } from "./bundle.mjs";
import { failure, installation, installationLock } from "./installation.mjs";
import { releaseNames, removals, removeRelease } from "./inventory.mjs";

export async function installPi(options = {}) {
  const paths = pathsFor(options);
  using lock = installationLock(paths);
  const install = installation(paths, options.now);
  const source = await releaseSource({ ...options, from: options.from ?? install.from, trust: install });
  const target = options.target ?? currentTarget();
  const picked = selectRelease(source.index, install, { channel: options.channel ?? install.channel, to: options.version, target });
  const pi = picked.release.pi;
  const formats = pi?.targets?.[target];
  if (!formats) throw failure(`no built-in Pi archive for release ${picked.version} on ${target}`, 3);
  const result = await installArchive(source, paths.piDir, pi.version, formats, options);
  fs.mkdirSync(paths.piHome, { recursive: true, mode: 0o700 });
  fs.chmodSync(paths.piHome, 0o700);
  writeJsonAtomic(paths.installFile, { ...advanceTrust(install, source), pi_version: pi.version });
  return { ok: true, version: pi.version, ...result, homeDir: paths.piHome };
}

export function showPi(options = {}) {
  const { installFile, piHome, piDir } = pathsFor(options);
  const install = readJsonSafe(installFile);
  const trustedKeys = effectiveTrustedKeys(install, options.embeddedKeys);
  const versions = releaseNames(piDir).map(version => {
    const dir = path.join(piDir, version);
    try {
      verifyManifestTree(dir, { trustedKeys, expectedVersion: version });
      return { version, dir, verified: true };
    } catch (error) {
      return { version, dir, verified: false, error: error.message };
    }
  });
  return { active: install?.pi_version ?? null, homeDir: piHome, homeExists: fs.existsSync(piHome), versions };
}

export function dropPi(options = {}) {
  const paths = pathsFor(options);
  using lock = installationLock(paths);
  const install = readJsonSafe(paths.installFile);
  const version = options.version ?? install?.pi_version;
  if (!version) throw failure("no built-in Pi version is installed", 3);
  parseSemver(version);
  if (options.inUse?.(version)) throw failure(`built-in Pi ${version} is currently in use by an active session`, 5);
  const dir = path.join(paths.piDir, version);
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw failure(`built-in Pi ${version} not found at ${dir}`, 3);
  const out = removals();
  removeRelease(dir, out);
  if (install?.pi_version === version) {
    install.pi_version = releaseNames(paths.piDir).filter(name => name !== version).at(-1) ?? null;
    writeJsonAtomic(paths.installFile, install);
  }
  return { ok: true, dropped: version, preservedHome: paths.piHome, ...out.result() };
}
