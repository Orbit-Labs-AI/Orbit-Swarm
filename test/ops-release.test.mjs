import "./home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { CODE, pathsFor } from "../core/paths.mjs";
import {
  CANONICAL_TARGETS, currentTarget, generateKeyPair, MAKERS, readJsonSafe, sha256,
  signBytes, writeJsonAtomic
} from "../core/release.mjs";
import { autoSuppressionReason, telemetryEndpointOf } from "../modules/telemetry.mjs";
import { destinationOf } from "../modules/trouble/report.mjs";
import { exportBundle } from "../surface/bundle.mjs";
import { registerRoot } from "../surface/installation.mjs";
import { dispatchProgram } from "../surface/program.mjs";
import { auditGit, uninstallSwarm } from "../surface/uninstall.mjs";
import { packCore, packPi, verifyPiPin } from "../tools/pack.mjs";
import { signRelease, signReleaseAsync, verifySignedRelease } from "../tools/sign.mjs";
import { trackFolder } from "./cleanup.mjs";

function makeTemp(t, prefix = "swarm-ops-rel-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  trackFolder(dir, t);
  return dir;
}

function makeFixtureRepo(dir, version = "0.1.5") {
  const repo = path.join(dir, `repo-${version}`);
  fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
  fs.mkdirSync(path.join(repo, "core"), { recursive: true });
  fs.mkdirSync(path.join(repo, "web"), { recursive: true });
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "orbit-swarm", version, license: "MIT" }));
  fs.writeFileSync(path.join(repo, "LICENSE"), "MIT License\n");
  fs.writeFileSync(path.join(repo, "README.md"), "# Orbit Swarm\n");
  fs.writeFileSync(path.join(repo, "bin/swarm"), `#!/usr/bin/env node\nconsole.log("orbit-swarm ${version}");\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(repo, "core/hub.mjs"), `export const VERSION = "${version}";\n`);
  fs.writeFileSync(path.join(repo, "web/index.html"), "<!doctype html>\n");
  const fakeNode = path.join(dir, "fake-node");
  if (!fs.existsSync(fakeNode)) {
    fs.writeFileSync(fakeNode, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  }
  return { repo, fakeNode };
}

function makePiSource(dir, piVersion = "1.12.0") {
  const piSrc = path.join(dir, `pi-src-${piVersion}`);
  fs.mkdirSync(path.join(piSrc, "node_modules/@earendil-works/pi-coding-agent"), { recursive: true });
  fs.writeFileSync(
    path.join(piSrc, "node_modules/@earendil-works/pi-coding-agent/package.json"),
    JSON.stringify({ name: "@earendil-works/pi-coding-agent", version: piVersion, license: "MIT" })
  );
  fs.writeFileSync(
    path.join(piSrc, "node_modules/@earendil-works/pi-coding-agent/cli.mjs"),
    `export const version = "${piVersion}";\n`
  );
  return piSrc;
}

function buildCompleteStage(tmp, { version = "0.1.5", piVersion = "1.12.0", keyEpoch = 1, built = "2026-12-31T05:00:00Z" } = {}) {
  const { repo, fakeNode } = makeFixtureRepo(tmp, version);
  const piSrc = makePiSource(tmp, piVersion);
  const stage = path.join(tmp, `stage-${version}`);
  const coreTrees = CANONICAL_TARGETS.map(target =>
    packCore({ repoDir: repo, outDir: stage, version, target, keyEpoch, built, nodeBin: fakeNode, official: true, archives: false }).treeDir
  );
  const piTrees = CANONICAL_TARGETS.map(target =>
    packPi({ piSourceDir: piSrc, outDir: stage, piVersion, target, keyEpoch, built, archives: false }).treeDir
  );
  return { stage, coreTrees, piTrees, repo, fakeNode, piSrc };
}

function makeCleanWorktree(t, root, rel) {
  const cwd = path.join(root, rel);
  fs.mkdirSync(cwd, { recursive: true });
  const git = (...args) => execFileSync(
    "git",
    ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd, stdio: "pipe", timeout: 5000 }
  );
  git("init", "-b", "main");
  fs.writeFileSync(path.join(cwd, "README.md"), "saved work\n");
  git("add", "README.md");
  git("commit", "-m", "initial commit");
  const remote = path.join(makeTemp(t, "swarm-remote-"), "origin.git");
  git("clone", "--bare", ".", remote);
  git("remote", "add", "origin", remote);
  git("fetch", "origin");
  git("branch", "--set-upstream-to", "origin/main");
  return { cwd, git, remote };
}

// ---------------------------------------------------------------------------
// OPS-01: Official Release Makers
// ---------------------------------------------------------------------------

test("OPS-01 release workflow and rehearsal pass --official and assert makers in packed app/package.json", () => {
  const yml = fs.readFileSync(path.join(CODE, ".github/workflows/release.yml"), "utf8");
  const packCalls = [...yml.matchAll(/^\s*node tools\/pack\.mjs\s+([^\n]+)/gm)].map(m => m[1]);
  const coreCalls = packCalls.filter(line => !line.includes("--pi"));
  assert.equal(coreCalls.length, 2, "release workflow must run core pack twice for reproducibility");
  for (const call of coreCalls) {
    assert.match(call, /--official\b/, "official release workflow must pass --official: " + call);
  }
  assert.ok(yml.includes("https://swarm-team.fhxgs.cc"), "release workflow must assert official makers URL");
  assert.match(yml, /app\/package\.json/, "release workflow must inspect packed app/package.json");

  const rehearseSrc = fs.readFileSync(path.join(CODE, "tools/rehearse.mjs"), "utf8");
  assert.match(rehearseSrc, /official:\s*true/, "tools/rehearse.mjs must pack with official: true");
  assert.ok(rehearseSrc.includes("https://swarm-team.fhxgs.cc"), "tools/rehearse.mjs must verify official makers");
});

test("OPS-01 packed official trees resolve telemetryEndpointOf and destinationOf while source and unofficial builds stay null", async t => {
  const fakeHub = { live: {} };
  // 1. Source checkout stays null / self-built
  assert.equal(MAKERS, null);
  assert.equal(telemetryEndpointOf(fakeHub), null);
  assert.equal(autoSuppressionReason(fakeHub, { env: {} }), "self-built");
  assert.equal(destinationOf(fakeHub), null);

  const tmp = makeTemp(t);
  const nodeStub = path.join(tmp, "node-stub");
  fs.writeFileSync(nodeStub, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });

  // 2. Official pack via CLI (--official) sets makers and resolves telemetry + report endpoints
  const officialOut = path.join(tmp, "official");
  const target = currentTarget();
  execFileSync(process.execPath, [
    path.join(CODE, "tools/pack.mjs"),
    "--official", "--repo", CODE, "--version", "0.1.9", "--target", target,
    "--node", nodeStub, "--pty", nodeStub, "--no-archives", "--out", officialOut
  ], { stdio: "pipe" });
  const officialApp = path.join(officialOut, `orbit-swarm-0.1.9-${target}`, "app");
  assert.equal(readJsonSafe(path.join(officialApp, "package.json")).makers, "https://swarm-team.fhxgs.cc");

  const offRel = await import(pathToFileURL(path.join(officialApp, "core/release.mjs")).href);
  const offTel = await import(pathToFileURL(path.join(officialApp, "modules/telemetry.mjs")).href);
  const offRep = await import(pathToFileURL(path.join(officialApp, "modules/trouble/report.mjs")).href);
  assert.equal(offRel.MAKERS, "https://swarm-team.fhxgs.cc");
  assert.equal(offTel.telemetryEndpointOf(fakeHub), "https://swarm-team.fhxgs.cc/telemetry");
  assert.equal(offTel.autoSuppressionReason(fakeHub, { env: {} }), null);
  assert.equal(offRep.destinationOf(fakeHub), "https://swarm-team.fhxgs.cc/report");

  // 3. Unofficial pack (omitting --official) strips makers and keeps endpoints null
  const selfOut = path.join(tmp, "unofficial");
  execFileSync(process.execPath, [
    path.join(CODE, "tools/pack.mjs"),
    "--repo", CODE, "--version", "0.1.9", "--target", target,
    "--node", nodeStub, "--pty", nodeStub, "--no-archives", "--out", selfOut
  ], { stdio: "pipe" });
  const selfApp = path.join(selfOut, `orbit-swarm-0.1.9-${target}`, "app");
  assert.equal(readJsonSafe(path.join(selfApp, "package.json")).makers, undefined);

  const selfRel = await import(pathToFileURL(path.join(selfApp, "core/release.mjs")).href);
  const selfTel = await import(pathToFileURL(path.join(selfApp, "modules/telemetry.mjs")).href);
  const selfRep = await import(pathToFileURL(path.join(selfApp, "modules/trouble/report.mjs")).href);
  assert.equal(selfRel.MAKERS, null);
  assert.equal(selfTel.telemetryEndpointOf(fakeHub), null);
  assert.equal(selfTel.autoSuppressionReason(fakeHub, { env: {} }), "self-built");
  assert.equal(selfRep.destinationOf(fakeHub), null);
});

// ---------------------------------------------------------------------------
// OPS-02: Built-in Pi 4-target packing, sign.mjs verification & install.sh, hardened exportBundle
// ---------------------------------------------------------------------------

test("OPS-02 release workflow packs pinned built-in Pi for all 4 targets reproducibly and draft verifies 4 core + 4 Pi", () => {
  const yml = fs.readFileSync(path.join(CODE, ".github/workflows/release.yml"), "utf8");
  assert.match(yml, /^\s*build-pi:/m, "release workflow must define build-pi job");
  assert.match(yml, /needs:\s*\[build,\s*build-pi\]/, "draft job must depend on both build and build-pi");
  assert.match(yml, /PI_SHA256/, "build-pi must pin Pi source by SHA-256");
  assert.match(yml, /--pi\b/, "build-pi must invoke tools/pack.mjs --pi");
  assert.match(yml, /pi-dist-a[\s\S]*pi-dist-b/, "build-pi must pack twice for reproducibility");
  assert.match(yml, /orbit-swarm-pi-\$\{PI_VERSION\}-\$\{target\}/, "draft job must verify all 4 Pi targets");
  const uses = [...yml.matchAll(/uses:\s*([^\s#]+)/g)].map(m => m[1]);
  assert.ok(uses.length >= 7);
  for (const ref of uses) {
    assert.match(ref, /@[0-9a-f]{40}$/, "all workflow actions must be pinned by 40-char commit SHA: " + ref);
  }
});

test("OPS-02 verifyPiPin and packPi enforce pinned SHA-256, commit SHA, HTTPS URL and canonical targets", t => {
  const tmp = makeTemp(t);
  const piSrc = makePiSource(tmp, "1.12.0");
  const fakeTarball = path.join(tmp, "pi-src.tgz");
  fs.writeFileSync(fakeTarball, "pinned pi source archive bytes\n");
  const digest = sha256(fs.readFileSync(fakeTarball));
  const goodCommit = "a".repeat(40);
  const goodPin = {
    version: "1.12.0",
    tarball_url: "https://example.invalid/pi-1.12.0.tgz",
    commit: goodCommit,
    sha256: digest
  };

  assert.equal(verifyPiPin(goodPin, { archivePath: fakeTarball, commitSha: goodCommit }).ok, true);
  assert.throws(() => verifyPiPin({ ...goodPin, sha256: "0".repeat(64) }), /non-zero 64-hex/);
  assert.throws(() => verifyPiPin({ ...goodPin, sha256: "b".repeat(64) }, { archivePath: fakeTarball }), /SHA-256 mismatch/);
  assert.throws(() => verifyPiPin(goodPin, { archivePath: fakeTarball, commitSha: "b".repeat(40) }), /commit mismatch/);
  assert.throws(() => verifyPiPin({ ...goodPin, tarball_url: "http://example.invalid/pi.tgz" }), /HTTPS/);

  // packPi rejects wrong target or bad pin, succeeds on all 4 canonical targets with valid pin
  assert.throws(() => packPi({ piSourceDir: piSrc, outDir: path.join(tmp, "bad-t"), piVersion: "1.12.0", target: "win32-x64", archives: false }), /unsupported Pi target/);
  assert.throws(() => packPi({
    piSourceDir: piSrc, outDir: path.join(tmp, "bad-p"), piVersion: "1.12.0", target: "linux-x64",
    pin: { ...goodPin, sha256: "c".repeat(64) }, piArchive: fakeTarball, archives: false
  }), /SHA-256 mismatch/);

  for (const target of CANONICAL_TARGETS) {
    const packed = packPi({
      piSourceDir: piSrc, outDir: path.join(tmp, "pi-ok"), piVersion: "1.12.0", target,
      pin: goodPin, piArchive: fakeTarball, piCommit: goodCommit, archives: false
    });
    assert.equal(packed.target, target);
    assert.equal(packed.version, "1.12.0");
  }
});

test("OPS-02 sign.mjs requires all 4 core + 4 Pi targets by default, produces install.sh + .sig, and verifies signed output", async t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const { stage, coreTrees, piTrees } = buildCompleteStage(tmp, { version: "0.2.0", piVersion: "1.12.0" });

  // Missing a core target -> refused BEFORE signing any MANIFEST.sig
  assert.throws(() => signRelease({
    coreTrees: coreTrees.slice(0, 3), piTrees, outDir: path.join(tmp, "bad-core"),
    privateKeyPem: key.private_pem, version: "0.2.0", xz: false
  }), /missing core target/);
  assert.equal(fs.existsSync(path.join(coreTrees[0], "MANIFEST.sig")), false);

  // Missing Pi entirely -> refused BEFORE signing any MANIFEST.sig
  assert.throws(() => signRelease({
    coreTrees, piTrees: [], outDir: path.join(tmp, "no-pi"),
    privateKeyPem: key.private_pem, version: "0.2.0", xz: false
  }), /missing built-in Pi/);
  assert.equal(fs.existsSync(path.join(coreTrees[0], "MANIFEST.sig")), false);

  // Missing one Pi target -> refused BEFORE signing any MANIFEST.sig
  assert.throws(() => signRelease({
    coreTrees, piTrees: piTrees.slice(0, 3), outDir: path.join(tmp, "bad-pi"),
    privateKeyPem: key.private_pem, version: "0.2.0", xz: false
  }), /missing built-in Pi target/);
  assert.equal(fs.existsSync(path.join(coreTrees[0], "MANIFEST.sig")), false);

  // Complete 4 core + 4 Pi release -> succeeds WITHOUT needing explicit installShPath
  const signedDir = path.join(tmp, "signed-full");
  const signed = await signReleaseAsync({
    coreTrees, piTrees, outDir: signedDir, privateKeyPem: key.private_pem,
    version: "0.2.0", publishedAt: "2026-12-31T05:00:00Z", xz: true, jobs: 2
  });
  assert.equal(signed.verification.ok, true);
  assert.equal(signed.verification.install_sh, true);
  assert.deepEqual(signed.verification.targets.toSorted(), [...CANONICAL_TARGETS].toSorted());
  assert.deepEqual(signed.verification.pi_targets.toSorted(), [...CANONICAL_TARGETS].toSorted());
  assert.ok(fs.existsSync(path.join(signedDir, "install.sh")));
  assert.ok(fs.existsSync(path.join(signedDir, "install.sh.sig")));
  assert.ok(fs.existsSync(path.join(signedDir, "releases.json")));
  assert.ok(fs.existsSync(path.join(signedDir, "releases.json.sig")));
  assert.ok(fs.existsSync(path.join(signedDir, "SHA256SUMS")));
  assert.match(fs.readFileSync(path.join(signedDir, "install.sh"), "utf8"), new RegExp(`RELEASE_KEY="${key.pubkey_b64.replace(/[+]/g, "\\+")}"`));

  // CLI invocation on complete stage succeeds and outputs all 4 core + 4 Pi targets + install_sh: true
  const keyFile = path.join(tmp, "release.pem");
  fs.writeFileSync(keyFile, key.private_pem, { mode: 0o600 });
  const cliOutDir = path.join(tmp, "signed-cli");
  const cliOut = JSON.parse(execFileSync(process.execPath, [
    path.join(CODE, "tools/sign.mjs"),
    "--version", "0.2.0", "--stage", stage, "--key", keyFile, "--out", cliOutDir, "--no-xz"
  ], { encoding: "utf8" }));
  assert.equal(cliOut.ok, true);
  assert.equal(cliOut.install_sh, true);
  assert.equal(cliOut.pi_version, "1.12.0");
  assert.deepEqual(cliOut.targets.toSorted(), [...CANONICAL_TARGETS].toSorted());
  assert.deepEqual(cliOut.pi_targets.toSorted(), [...CANONICAL_TARGETS].toSorted());
  assert.ok(fs.existsSync(path.join(cliOutDir, "install.sh")));
  assert.ok(fs.existsSync(path.join(cliOutDir, "install.sh.sig")));

  // verifySignedRelease detects tampered install.sh
  const tamperDir = path.join(tmp, "tamper-install");
  fs.cpSync(cliOutDir, tamperDir, { recursive: true });
  fs.appendFileSync(path.join(tamperDir, "install.sh"), "\n# tampered\n");
  assert.throws(() => verifySignedRelease(tamperDir, {
    version: "0.2.0", publicKeyB64: key.pubkey_b64, xz: false
  }), /install\.sh\.sig is invalid/);

  // CLI rejects incomplete stage (missing one Pi target)
  const badStage = path.join(tmp, "bad-stage");
  fs.cpSync(stage, badStage, { recursive: true });
  fs.rmSync(path.join(badStage, "orbit-swarm-pi-1.12.0-linux-x64"), { recursive: true, force: true });
  assert.throws(() => execFileSync(process.execPath, [
    path.join(CODE, "tools/sign.mjs"),
    "--version", "0.2.0", "--stage", badStage, "--key", keyFile, "--out", path.join(tmp, "bad-cli-out"), "--no-xz"
  ], { stdio: "pipe" }), /missing built-in Pi target/);
});

test("OPS-02 exportBundle requires all 4 core + 4 Pi targets, always verifies install.sh against SHA256SUMS, and cleans partial writes on error", async t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const trusted = [{ epoch: 1, pubkey_b64: key.pubkey_b64 }];
  const now = Date.parse("2026-12-31T06:00:00Z");
  const { coreTrees, piTrees } = buildCompleteStage(tmp, { version: "0.2.1", piVersion: "1.12.0" });

  // 1. Complete 4 core + 4 Pi signed mirror -> exportBundle succeeds
  const goodMirror = path.join(tmp, "mirror-good");
  signRelease({
    coreTrees, piTrees, outDir: goodMirror, privateKeyPem: key.private_pem,
    version: "0.2.1", publishedAt: "2026-12-31T05:00:00Z", xz: false
  });
  const goodDest = path.join(tmp, "bundle-good");
  const exported = await exportBundle({ from: goodMirror, destDir: goodDest, embeddedKeys: trusted, now });
  assert.equal(exported.ok, true);
  assert.equal(exported.version, "0.2.1");
  assert.equal(exported.pi_version, "1.12.0");
  assert.deepEqual(exported.targets, [...CANONICAL_TARGETS]);
  assert.deepEqual(exported.pi_targets, [...CANONICAL_TARGETS]);
  // 5 metadata/script files + 8 archives * 2 (tar.gz + .sig) = 21 files
  assert.equal(exported.files, 21);

  // 2. Mirror missing one core target -> refused, destination not created / stays empty
  const partialCoreMirror = path.join(tmp, "mirror-missing-core");
  signRelease({
    coreTrees: coreTrees.slice(0, 3), piTrees, outDir: partialCoreMirror,
    privateKeyPem: key.private_pem, version: "0.2.1", publishedAt: "2026-12-31T05:00:00Z",
    xz: false, allowPartial: true
  });
  const destMissingCore = path.join(tmp, "bundle-missing-core");
  await assert.rejects(
    exportBundle({ from: partialCoreMirror, destDir: destMissingCore, embeddedKeys: trusted, now }),
    /missing core target/
  );
  assert.equal(fs.existsSync(destMissingCore), false);

  // 3. Mirror missing built-in Pi -> refused, destination stays clean
  const noPiMirror = path.join(tmp, "mirror-no-pi");
  signRelease({
    coreTrees, piTrees: [], outDir: noPiMirror,
    privateKeyPem: key.private_pem, version: "0.2.1", publishedAt: "2026-12-31T05:00:00Z",
    xz: false, allowPartial: true
  });
  const destNoPi = path.join(tmp, "bundle-no-pi");
  await assert.rejects(
    exportBundle({ from: noPiMirror, destDir: destNoPi, embeddedKeys: trusted, now }),
    /missing built-in Pi/
  );
  assert.equal(fs.existsSync(destNoPi), false);

  // 4. Mirror missing one Pi target -> refused
  const partialPiMirror = path.join(tmp, "mirror-partial-pi");
  signRelease({
    coreTrees, piTrees: piTrees.slice(0, 3), outDir: partialPiMirror,
    privateKeyPem: key.private_pem, version: "0.2.1", publishedAt: "2026-12-31T05:00:00Z",
    xz: false, allowPartial: true
  });
  await assert.rejects(
    exportBundle({ from: partialPiMirror, destDir: path.join(tmp, "bundle-partial-pi"), embeddedKeys: trusted, now }),
    /missing built-in Pi target/
  );

  // 5. Mirror where SHA256SUMS omits install.sh -> refused (must NOT silently skip!)
  const noSumScriptMirror = path.join(tmp, "mirror-no-script-sum");
  fs.cpSync(goodMirror, noSumScriptMirror, { recursive: true });
  const sumsNoScript = fs.readFileSync(path.join(noSumScriptMirror, "SHA256SUMS"), "utf8")
    .split("\n").filter(line => !line.endsWith("  install.sh")).join("\n");
  fs.writeFileSync(path.join(noSumScriptMirror, "SHA256SUMS"), sumsNoScript);
  await assert.rejects(
    exportBundle({ from: noSumScriptMirror, destDir: path.join(tmp, "bundle-no-script-sum"), embeddedKeys: trusted, now }),
    /SHA256SUMS is missing install\.sh/
  );

  // 6. Mid-export failure (last Pi archive missing after install.sh + 4 core + 3 Pi already written) -> cleans ALL partial writes!
  const midFailMirror = path.join(tmp, "mirror-mid-fail");
  fs.cpSync(goodMirror, midFailMirror, { recursive: true });
  fs.unlinkSync(path.join(midFailMirror, "orbit-swarm-pi-1.12.0-linux-x64.tar.gz"));
  const existingEmptyDir = path.join(tmp, "bundle-existing-empty");
  fs.mkdirSync(existingEmptyDir);
  await assert.rejects(
    exportBundle({ from: midFailMirror, destDir: existingEmptyDir, embeddedKeys: trusted, now }),
    /missing file/
  );
  assert.deepEqual(fs.readdirSync(existingEmptyDir), [], "existing destination dir must have zero partial files left behind");

  const newDestMidFail = path.join(tmp, "bundle-new-mid-fail");
  await assert.rejects(
    exportBundle({ from: midFailMirror, destDir: newDestMidFail, embeddedKeys: trusted, now }),
    /missing file/
  );
  assert.equal(fs.existsSync(newDestMidFail), false, "newly created destination dir must be cleaned up on mid-export failure");
});

// ---------------------------------------------------------------------------
// OPS-03: Safe Uninstall Default, Mandatory Git Audit, Multi-Board, Structured Inventory
// ---------------------------------------------------------------------------

test("OPS-03 swarm uninstall keeps board data by default, removes program files, and only deletes data with --remove-data", async t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const target = currentTarget();
  const { repo, fakeNode } = makeFixtureRepo(tmp, "0.2.2");
  const packed = packCore({ repoDir: repo, outDir: path.join(tmp, "stage"), version: "0.2.2", target, nodeBin: fakeNode, archives: false });
  const mirror = path.join(tmp, "mirror");
  signRelease({
    coreTrees: [packed.treeDir], outDir: mirror, privateKeyPem: key.private_pem,
    version: "0.2.2", xz: false, allowPartial: true
  });

  const userHome = path.join(tmp, "home");
  const swarmHome = path.join(userHome, ".orbit-swarm");
  const binDir = path.join(userHome, ".local/bin");
  execFileSync("sh", [
    path.join(CODE, "install.sh"), "--from", mirror, "--home", swarmHome, "--bin-dir", binDir, "--pubkey", key.pubkey_b64
  ], { env: { ...process.env, HOME: userHome, SWARM_NO_XZ: "1" }, stdio: "pipe" });

  const root = path.join(swarmHome, "data");
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  fs.writeFileSync(path.join(root, "state/board.db"), "my precious board data");
  registerRoot({ home: swarmHome, root, userHome, id: "work" });

  let credsRemoved = false;
  const res = await uninstallSwarm({
    home: swarmHome, userHome, yes: true,
    removeCredentials: async () => { credsRemoved = true; }
  });
  assert.equal(res.ok, true);
  assert.equal(res.inventory.willRemoveData, false);
  assert.equal(credsRemoved, false, "default uninstall must never remove credentials");
  assert.equal(fs.existsSync(path.join(binDir, "swarm")), false, "CLI link removed");
  assert.equal(fs.existsSync(path.join(swarmHome, "current")), false, "current symlink removed");
  assert.equal(fs.existsSync(path.join(swarmHome, "versions")), false, "versions dir removed");
  assert.equal(fs.existsSync(path.join(root, "state/board.db")), true, "default board data MUST be preserved");
  assert.equal(fs.readFileSync(path.join(root, "state/board.db"), "utf8"), "my precious board data");

  // Explicit --remove-data deletes board data and removes credentials
  const resDel = await uninstallSwarm({
    home: swarmHome, userHome, yes: true, removeData: true,
    removeCredentials: async () => { credsRemoved = true; }
  });
  assert.equal(resDel.ok, true);
  assert.equal(resDel.inventory.willRemoveData, true);
  assert.equal(credsRemoved, true);
  assert.equal(fs.existsSync(path.join(root, "state/board.db")), false);
  assert.equal(fs.existsSync(swarmHome), false);
});

test("OPS-03 auditGit ALWAYS runs pre-prompt and post-stop across all states (dirty, untracked, unpushed, local-only branch) with NO --force bypass", async t => {
  const tmp = makeTemp(t);
  const home = path.join(tmp, "swarm-home");
  const root = path.join(home, "data");
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  registerRoot({ home, root, userHome: tmp, id: "work" });

  // 1. Untracked file blocks even under default keep-data, --keep-data, and force:true, BEFORE confirm/stopBoard
  const wt1 = makeCleanWorktree(t, root, "wt/case-1");
  fs.writeFileSync(path.join(wt1.cwd, "untracked.txt"), "unsaved");
  let prompted = false, stopped = false;
  for (const extra of [{}, { keepData: true }, { removeData: true }, { force: true }, { keepData: true, force: true }]) {
    await assert.rejects(uninstallSwarm({
      home, userHome: tmp, ...extra,
      confirm: () => { prompted = true; return true; },
      stopBoard: () => { stopped = true; return { surviving: [] }; }
    }), err => err.exitCode === 4 && err.message.includes(wt1.cwd) && /uncommitted or untracked/.test(err.message));
  }
  assert.equal(prompted, false, "auditGit must block BEFORE confirmation prompt");
  assert.equal(stopped, false, "auditGit must block BEFORE stopping board");
  fs.rmSync(path.join(wt1.cwd, "untracked.txt"));

  // 2. Modified tracked file (dirty) blocks
  fs.writeFileSync(path.join(wt1.cwd, "README.md"), "modified locally\n");
  await assert.rejects(uninstallSwarm({ home, userHome: tmp, yes: true, force: true }), /uncommitted or untracked/);
  wt1.git("checkout", "--", "README.md");

  // 3. Unpushed commit blocks
  fs.writeFileSync(path.join(wt1.cwd, "README.md"), "committed not pushed\n");
  wt1.git("add", "README.md");
  wt1.git("commit", "-m", "local only commit");
  await assert.rejects(uninstallSwarm({ home, userHome: tmp, yes: true, force: true }), /commits without a remote copy/);
  wt1.git("push", "origin", "main");

  // 4. Local-only (unique) branch without remote upstream blocks even at same commit as origin/main
  wt1.git("branch", "local-only-branch");
  await assert.rejects(uninstallSwarm({ home, userHome: tmp, yes: true, force: true }), /branch has no upstream/);

  // 5. CLI --force never bypasses the unsaved git work audit
  await assert.rejects(
    dispatchProgram(["uninstall", "--force", "--yes"], { home, userHome: tmp }),
    err => err.exitCode === 4 && /branch has no upstream/.test(err.message)
  );
  wt1.git("branch", "-D", "local-only-branch");

  // 6. Clean pre-prompt -> dirtied during stopBoard -> post-stop audit catches it and aborts cleanly!
  let stopCalled = false;
  await assert.rejects(uninstallSwarm({
    home, userHome: tmp, yes: true,
    stopBoard: () => {
      stopCalled = true;
      wt1.git("branch", "mid-stop-branch");
      return { surviving: [] };
    }
  }), /worktrees changed|branch has no upstream/);
  assert.equal(stopCalled, true);
  assert.equal(fs.existsSync(path.join(home, "state/install.json")), true, "post-stop abort must leave installation intact");
  wt1.git("branch", "-D", "mid-stop-branch");

  // Once clean again, uninstall succeeds cleanly (keeping data by default)
  assert.deepEqual(auditGit(root), []);
  const okRes = await uninstallSwarm({ home, userHome: tmp, yes: true });
  assert.equal(okRes.ok, true);
  assert.equal(fs.existsSync(wt1.cwd), true);
});

test("OPS-03 multi-board uninstall audits all roots, handles all roots in one confirmed run, and produces structured inventory with keychain items", async t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const target = currentTarget();
  const { repo, fakeNode } = makeFixtureRepo(tmp, "0.2.3");
  const packed = packCore({ repoDir: repo, outDir: path.join(tmp, "stage"), version: "0.2.3", target, nodeBin: fakeNode, archives: false });
  const mirror = path.join(tmp, "mirror");
  signRelease({
    coreTrees: [packed.treeDir], outDir: mirror, privateKeyPem: key.private_pem,
    version: "0.2.3", xz: false, allowPartial: true
  });

  const userHome = path.join(tmp, "home");
  const swarmHome = path.join(userHome, ".orbit-swarm");
  const binDir = path.join(userHome, ".local/bin");
  execFileSync("sh", [
    path.join(CODE, "install.sh"), "--from", mirror, "--home", swarmHome, "--bin-dir", binDir, "--pubkey", key.pubkey_b64
  ], { env: { ...process.env, HOME: userHome, SWARM_NO_XZ: "1" }, stdio: "pipe" });

  const rootA = path.join(swarmHome, "data");
  const rootB = path.join(tmp, "second-board");
  fs.mkdirSync(path.join(rootA, "state"), { recursive: true });
  fs.mkdirSync(path.join(rootB, "state"), { recursive: true });
  registerRoot({ home: swarmHome, root: rootA, userHome, id: "board-a" });
  registerRoot({ home: swarmHome, root: rootB, userHome, id: "board-b" });

  // Plant keychain API key metadata on board-a and keychain device key in board-b's board.db
  writeJsonAtomic(path.join(rootA, "state/keys-meta.json"), {
    anthropic: { name: "anthropic", provider: "anthropic", store: "keychain", added: 1 }
  });
  const dbB = new DatabaseSync(path.join(rootB, "state/board.db"));
  dbB.exec("CREATE TABLE node_line (id INTEGER PRIMARY KEY, own TEXT)");
  const pinHex = "ab".repeat(32);
  dbB.prepare("INSERT INTO node_line(id, own) VALUES(1, ?)").run(JSON.stringify({ store: "keychain", pin: pinHex }));
  dbB.close();
  const expectedDeviceAccount = "device-" + Buffer.from(pinHex, "hex").toString("base64url");

  // Plant clean worktree on board-a and dirty worktree on board-b
  makeCleanWorktree(t, rootA, "wt/a-clean");
  const wtB = makeCleanWorktree(t, rootB, "wt/b-work");
  fs.writeFileSync(path.join(wtB.cwd, "unsaved.txt"), "dirty on board B");

  // Dirty second board MUST block multi-board uninstall before prompting
  await assert.rejects(
    uninstallSwarm({ home: swarmHome, userHome, yes: true }),
    err => err.exitCode === 4 && err.message.includes(wtB.cwd)
  );
  fs.rmSync(path.join(wtB.cwd, "unsaved.txt"));

  // Fake user services for both boards
  const unitA = path.join(tmp, "svc-a.service");
  const unitB = path.join(tmp, "svc-b.service");
  fs.writeFileSync(unitA, "[Unit]\nDescription=Board A\n");
  fs.writeFileSync(unitB, "[Unit]\nDescription=Board B\n");
  const serviceInspect = root => root === fs.realpathSync(rootA)
    ? { installed: true, userUnit: unitA, content: fs.readFileSync(unitA, "utf8") }
    : { installed: true, userUnit: unitB, content: fs.readFileSync(unitB, "utf8") };

  // Inspect structured inventory on cancel (confirm returns false -> nothing touched!)
  let preview = null;
  await assert.rejects(uninstallSwarm({
    home: swarmHome, userHome, serviceInspect,
    confirm: inv => { preview = inv; return false; }
  }), /uninstall cancelled/);

  assert.ok(preview, "confirm must receive structured inventory");
  assert.equal(preview.roots.length, 2);
  assert.equal(preview.willRemoveData, false);
  assert.ok(Array.isArray(preview.items) && preview.items.length > 0);
  for (const item of preview.items) {
    assert.equal(typeof item.path, "string");
    assert.equal(typeof item.kind, "string");
    assert.ok(item.action === "remove" || item.action === "keep", "invalid action: " + item.action);
    assert.equal(typeof item.reason, "string");
    assert.ok(item.reason.length > 0);
  }
  const byPath = p => preview.items.find(i => i.path === p);
  assert.equal(byPath(path.join(binDir, "swarm"))?.action, "remove");
  assert.equal(byPath(unitA)?.action, "remove");
  assert.equal(byPath(unitB)?.action, "remove");
  assert.equal(byPath(fs.realpathSync(rootA))?.action, "keep");
  assert.equal(byPath(fs.realpathSync(rootB))?.action, "keep");
  assert.equal(byPath("keychain:orbit-swarm/anthropic")?.kind, "keychain");
  assert.equal(byPath("keychain:orbit-swarm/anthropic")?.action, "keep");
  assert.equal(byPath(`keychain:orbit-swarm/${expectedDeviceAccount}`)?.kind, "keychain");
  assert.equal(byPath(`keychain:orbit-swarm/${expectedDeviceAccount}`)?.action, "keep");

  // Under --remove-data, preview marks boards, worktrees, and keychain items as "remove"
  let removePreview = null;
  await assert.rejects(uninstallSwarm({
    home: swarmHome, userHome, removeData: true, serviceInspect,
    confirm: inv => { removePreview = inv; return false; }
  }), /uninstall cancelled/);
  assert.equal(removePreview.items.find(i => i.path === fs.realpathSync(rootA))?.action, "remove");
  assert.equal(removePreview.items.find(i => i.path === fs.realpathSync(rootB))?.action, "remove");
  assert.equal(removePreview.items.find(i => i.path === "keychain:orbit-swarm/anthropic")?.action, "remove");
  assert.equal(removePreview.items.find(i => i.path === `keychain:orbit-swarm/${expectedDeviceAccount}`)?.action, "remove");

  // Confirmed single-run multi-board uninstall (default keeps both boards' data, stops both boards & services)
  const stoppedBoards = [];
  const stoppedServices = [];
  let confirmCount = 0;
  const done = await uninstallSwarm({
    home: swarmHome, userHome, serviceInspect,
    confirm: () => { confirmCount++; return true; },
    serviceControl: (_action, svc) => { stoppedServices.push(svc.userUnit); },
    stopBoard: root => { stoppedBoards.push(root); return { surviving: [] }; }
  });
  assert.equal(done.ok, true);
  assert.equal(confirmCount, 1, "multi-board uninstall asks exactly once");
  assert.deepEqual(stoppedServices.toSorted(), [unitA, unitB].toSorted());
  assert.deepEqual(stoppedBoards.toSorted(), [fs.realpathSync(rootA), fs.realpathSync(rootB)].toSorted());
  assert.equal(fs.existsSync(unitA), false);
  assert.equal(fs.existsSync(unitB), false);
  assert.equal(fs.existsSync(path.join(binDir, "swarm")), false);
  assert.equal(fs.existsSync(rootA), true, "board A data preserved by default");
  assert.equal(fs.existsSync(rootB), true, "board B data preserved by default");
  assert.equal(fs.existsSync(path.join(rootB, "state/board.db")), true);

  // Interactive CLI prompt formats structured inventory including keychain and defaults to No on empty reply
  registerRoot({ home: swarmHome, root: rootA, userHome, id: "board-a" });
  let shownPrompt = "";
  await assert.rejects(dispatchProgram(["uninstall"], {
    home: swarmHome, userHome, isTTY: true,
    ask: async prompt => { shownPrompt = prompt; return ""; }
  }), /uninstall cancelled/);
  assert.match(shownPrompt, /keychain:orbit-swarm\/anthropic/);
  assert.match(shownPrompt, /\[KEEP\]|\[保留\]/);
  assert.match(shownPrompt, /\[REMOVE\]|\[删除\]/);
});
