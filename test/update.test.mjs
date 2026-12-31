import "./home.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { testOwnerEnv, trackFolder } from "./cleanup.mjs";
import { CODE, pathsFor } from "../core/paths.mjs";
import {
  atomicSwapSymlink, buildManifest, CANONICAL_TARGETS, currentTarget, effectiveTrustedKeys, generateKeyPair, readJsonSafe, sha256, signBytes, writeJsonAtomic
} from "../core/release.mjs";
import { addKey } from "../host/key.mjs";
import {
  detachRoot, dispatchProgram, exportBundle, inspectService, reconcileUpdate, registerRoot, reportHubReady,
  reportWatchFailure, reportWatchProgress, rollbackUpdate, runService, uninstallSwarm, updateSwarm
} from "../surface/program.mjs";
import { archives, packCore, packPi } from "../tools/pack.mjs";
import { signRelease } from "../tools/sign.mjs";

function makeTemp(t, prefix = "swarm-up-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  trackFolder(dir, t);
  return dir;
}

function makeFixtureRepo(dir, version) {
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
  return repo;
}

function successfulTrial(_program, _copy, { reverseProgram }) {
  return { ok: true, seconds: 0.1, reverse: reverseProgram ? { ok: true } : undefined };
}

function buildSignedMirror(tmp, { key, versions, keyEpoch = 1, yanked = [], publishedBase = "2026-12-30T00:00:00Z", withPi = false, targets = null }) {
  const target = currentTarget();
  const targetList = targets ?? [target];
  const isComplete = withPi && CANONICAL_TARGETS.every(t => targetList.includes(t));
  const mirror = path.join(tmp, `mirror-${versions.at(-1)}`);
  let prevIdx = null;
  const nodeWrapper = path.join(tmp, "node-stub");
  if (!fs.existsSync(nodeWrapper)) {
    fs.writeFileSync(nodeWrapper, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  }
  const piSrc = path.join(tmp, "pi-src");
  if (withPi && !fs.existsSync(piSrc)) {
    fs.mkdirSync(path.join(piSrc, "node_modules/pi-core"), { recursive: true });
    fs.writeFileSync(path.join(piSrc, "node_modules/pi-core/package.json"), JSON.stringify({ name: "pi-core", version: "1.12.0", license: "MIT" }));
  }

  let res = null;
  versions.forEach((ver, idx) => {
    const repo = makeFixtureRepo(tmp, ver);
    const stage = path.join(tmp, `stage-${ver}`);
    const coreTrees = targetList.map(t => packCore({ repoDir: repo, outDir: stage, version: ver, target: t, keyEpoch, nodeBin: nodeWrapper, archives: false }).treeDir);
    const piTrees = withPi
      ? targetList.map(t => packPi({ piSourceDir: piSrc, outDir: stage, piVersion: "1.12.0", target: t, keyEpoch, archives: false }).treeDir)
      : [];
    const pubDate = new Date(Date.parse(publishedBase) + idx * 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    res = signRelease({
      coreTrees,
      piTrees,
      outDir: mirror,
      privateKeyPem: key.private_pem,
      keyEpoch,
      version: ver,
      minVersion: "0.1.0",
      publishedAt: pubDate,
      yanked,
      installShPath: path.join(CODE, "install.sh"),
      previousIndex: prevIdx,
      xz: true,
      allowPartial: !isComplete
    });
    prevIdx = res.index;
  });
  return { mirror, index: res.index, target };
}

test("S142 interrupted update owns only its recorded staging directory, not adjacent work", async t => {
  const paths = pathsFor({ home: makeTemp(t) });
  const staging = ".new-pQw123";
  const other = path.join(paths.versions, ".new-notes");
  fs.mkdirSync(other, { recursive: true });
  fs.mkdirSync(path.join(paths.versions, staging));
  writeJsonAtomic(paths.updateFile, { state: "verifying", staging, bad: [{ version: "0.2.0" }] });
  const state = await reconcileUpdate(paths);
  assert.equal(state.bad[0].version, "0.2.0");
  assert.ok(fs.existsSync(other));
  assert.ok(!fs.existsSync(path.join(paths.versions, staging)));
});

test("S142 recovery commits stopped boards, and a rollback waits for the running set to stop", async t => {
  const paths = pathsFor({ home: makeTemp(t) });
  const { current, updateFile } = paths;
  const board = { id: "work", path: paths.root, run: false };
  const journal = { from: "0.1.0", to: "0.1.1", state: "switching", boards: [board] };
  atomicSwapSymlink(current, "versions/0.1.1");
  writeJsonAtomic(updateFile, journal);
  assert.equal((await reconcileUpdate(paths)).state, "committed");
  board.run = true;
  writeJsonAtomic(updateFile, { ...journal, state: "rolling_back" });
  const order = [];
  const step = name => { order.push([name, fs.readlinkSync(current)]); return { ok: true }; };
  const dir = path.join(paths.versions, journal.from);
  fs.mkdirSync(dir, { recursive: true });
  const program = path.join(dir, "app");
  fs.writeFileSync(program, "original");
  const key = generateKeyPair();
  const manifest = buildManifest(dir, { version: journal.from, target: currentTarget() });
  fs.writeFileSync(path.join(dir, "MANIFEST"), manifest);
  fs.writeFileSync(path.join(dir, "MANIFEST.sig"), signBytes(manifest, key.private_pem));
  const options = {
    embeddedKeys: [{ epoch: 1, pubkey_b64: key.pubkey_b64 }],
    resumeBoards: () => step("start"), quiesceBoards: () => step("stop")
  };
  fs.writeFileSync(program, "modified");
  await assert.rejects(reconcileUpdate(paths, options), /mismatch/);
  assert.deepEqual(order, []);
  assert.equal(fs.readlinkSync(current), "versions/0.1.1");
  fs.writeFileSync(program, "original");
  const state = await reconcileUpdate(paths, options);
  assert.equal(state.state, "rolled_back");
  assert.deepEqual(order, [["stop", "versions/0.1.1"], ["start", "versions/0.1.0"]]);
});

test("S142 first watch failure creates the first crash record before any rejected releases", async t => {
  const home = makeTemp(t);
  const paths = pathsFor({ home });
  const boards = [{ id: "work", path: paths.root, run: true }];
  writeJsonAtomic(paths.updateFile, { state: "watching", change: "up", boards });
  const result = await reportWatchFailure({ home, boardId: "work", change: "up", monotonicMs: 1000 });
  assert.equal(result.crashes, 1);
  assert.deepEqual(readJsonSafe(paths.updateFile).boards[0].crashes, [1000]);
});

test("S141 interrupted switch never resumes a stopped target", async t => {
  const paths = pathsFor({ home: makeTemp(t) });
  const to = "0.1.2";
  const boards = [{ id: "work", path: paths.root, run: true }];
  writeJsonAtomic(paths.updateFile, { state: "switching", from: "0.1.1", to, boards });
  atomicSwapSymlink(paths.current, "versions/" + to);
  const trust = { yanked: [{ version: to, stop: true, why: "withdrawn" }] };
  const state = await reconcileUpdate(paths, { trust, resumeBoards: () => assert.fail("stopped release started") });
  assert.equal(state.state, "blocked");
});

test("J7.4 offline failures keep their own exit code through bin/swarm", t => {
  const home = makeTemp(t);
  const { root, updateFile } = pathsFor({ home });
  fs.mkdirSync(root);
  registerRoot({ home, root });
  const exit = (status, ...args) => assert.throws(() =>
    execFileSync(process.execPath, [path.join(CODE, "bin/swarm"), ...args, "--json"], {
      env: { HOME: home, SWARM_HOME: home, PATH: process.env.PATH },
      timeout: 4000, stdio: "pipe"
    }), { status });
  exit(1, "uninstall");
  exit(2, "uninstall", "--detac", "--yes");
  exit(3, "uninstall", "--detach", path.join(home, "other"));
  fs.rmdirSync(root);
  exit(4, "uninstall", "--detach", root, "--yes");
  writeJsonAtomic(updateFile, { state: "watching" });
  exit(5, "uninstall", "--yes");
});

test("J7.4 invalid uninstall arguments never fall through to removal", async t => {
  const home = makeTemp(t);
  registerRoot({ home });
  const { installFile } = pathsFor({ home });
  for (const args of [["--detac"], ["--detach="], ["--detach"], ["extra"]]) {
    await assert.rejects(dispatchProgram(["uninstall", "--yes", ...args], { home }), e => e.exitCode === 2);
    assert.ok(fs.existsSync(installFile));
  }
});

test("S141 bootstrapping pins the signer; a replacement key, rollback or withdrawal stops before fetching the archive", t => {
  const tmp = makeTemp(t), key = generateKeyPair(), version = "0.1.0";
  const { mirror, index, target } = buildSignedMirror(tmp, { key, versions: [version] });
  const home = path.join(tmp, "home"), file = path.join(home, "state/install.json");
  const install = (...args) => execFileSync("sh", [path.join(mirror, "install.sh"), "--from", mirror, "--home", home, "--no-link", ...args],
    { env: { ...process.env, SWARM_NO_XZ: "1", SWARM_PUBKEY: "" }, timeout: 5000, stdio: "pipe" });
  install();
  const prior = readJsonSafe(file);
  assert.equal(prior.trusted_keys[0].pubkey_b64, key.pubkey_b64);
  fs.unlinkSync(path.join(mirror, index.releases[version].targets[target].gz.file));
  for (const [update, reason] of [
    [{ trusted_keys: [{ epoch: 1, pubkey_b64: generateKeyPair().pubkey_b64 }] }, /trusted key/],
    [{ min_version: "0.2.0" }, /below minimum/],
    [{ yanked: [{ version }] }, /withdrawn/]
  ]) {
    writeJsonAtomic(file, { ...prior, ...update });
    assert.throws(() => install("--pubkey", key.pubkey_b64), reason);
  }
  assert.deepEqual(effectiveTrustedKeys({ trusted_keys: [{ epoch: 1, pubkey_b64: Buffer.alloc(32).toString("base64") }] }, []), []);
});

test("S141 installation rejects a signed archive that disagrees with its signed MANIFEST", t => {
  const tmp = makeTemp(t), key = generateKeyPair(), version = "0.1.0";
  const { mirror, index, target } = buildSignedMirror(tmp, { key, versions: [version] });
  const base = "orbit-swarm-" + version + "-" + target, tree = path.join(tmp, "stage-" + version, base);
  const home = path.join(tmp, "home"), file = path.join(tree, "app/README.md"), original = fs.readFileSync(file);
  function verify() {
    const [, name, data] = archives(tree, base, false).next().value;
    const archive = path.join(mirror, name);
    fs.writeFileSync(archive, data);
    fs.writeFileSync(archive + ".sig", signBytes(data, key.private_pem));
    index.releases[version].targets[target].gz = { file: name, bytes: data.length, sha256: sha256(data) };
    fs.writeFileSync(path.join(mirror, "SHA256SUMS"), sha256(data) + "  " + name + "\n");
    const json = path.join(mirror, "releases.json");
    writeJsonAtomic(json, index);
    fs.writeFileSync(json + ".sig", signBytes(fs.readFileSync(json), key.private_pem));
    assert.throws(() => execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--home", home,
      "--pubkey", key.pubkey_b64, "--no-link"], { stdio: "pipe", env: { ...process.env, SWARM_NO_XZ: "1" }, timeout: 5000 }), /MANIFEST/);
    assert.equal(fs.existsSync(path.join(home, "current")), false);
  }
  fs.writeFileSync(file, Buffer.alloc(original.length, 42));
  verify();
  fs.writeFileSync(file, original);
  fs.chmodSync(file, 0o755);
  verify();
  fs.chmodSync(file, 0o644);
  fs.writeFileSync(path.join(tree, "unlisted"), "extra");
  verify();
});

test("S141 first install respects the signed version floor and the staged release checksums", t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const { mirror } = buildSignedMirror(tmp, { key, versions: ["0.1.0", "0.1.2"] });
  const home = path.join(tmp, "home");
  const file = path.join(mirror, "releases.json");
  const index = readJsonSafe(file);
  index.min_version = "0.1.2";
  writeJsonAtomic(file, index);
  fs.writeFileSync(file + ".sig", signBytes(fs.readFileSync(file), key.private_pem));
  function install(version) {
    execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--home", home,
      "--version", version, "--pubkey", key.pubkey_b64, "--no-link"], { stdio: "pipe", timeout: 5000 });
  }
  assert.throws(() => install("0.1.0"), /below minimum/);
  fs.writeFileSync(path.join(mirror, "SHA256SUMS"), "");
  assert.throws(() => install("0.1.2"), /SHA256SUMS/);
  assert.equal(fs.existsSync(path.join(home, "current")), false);
});

test("J7.1 & J7.3 install.sh installs in temp HOME with xz and gzip fallback, preserves existing links and personal profiles, refuses version overwrite", t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const { mirror } = buildSignedMirror(tmp, { key, versions: ["0.1.0"] });
  const fakeHome = path.join(tmp, "home");
  fs.mkdirSync(path.join(fakeHome, ".claude"), { recursive: true });
  const zshrc = path.join(fakeHome, ".zshrc");
  const claudeCfg = path.join(fakeHome, ".claude/settings.json");
  fs.writeFileSync(zshrc, "# user shell profile\n");
  fs.writeFileSync(claudeCfg, "{\"theme\":\"dark\"}\n");
  const beforeZsh = sha256(fs.readFileSync(zshrc));
  const beforeClaude = sha256(fs.readFileSync(claudeCfg));

  const swarmHome = path.join(fakeHome, ".orbit-swarm");
  const binDir = path.join(fakeHome, ".local/bin");

  // Missing SWARM_PUBKEY on offline local dir must stop before unpacking
  assert.throws(() => execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--home", swarmHome, "--bin-dir", binDir], {
    env: { ...process.env, HOME: fakeHome, SWARM_PUBKEY: "" }, stdio: "pipe"
  }));

  // Clean offline install with pinned SWARM_PUBKEY (xz)
  const out = execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--home", swarmHome, "--bin-dir", binDir, "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome, PATH: "/usr/bin:/bin:/opt/homebrew/bin:" + path.dirname(process.execPath) },
    encoding: "utf8"
  });
  assert.match(out, /Orbit Swarm 0\.1\.0 installed \(xz, SHA-256 verified\)/);
  assert.match(out, /export PATH=/);
  assert.match(out, /Run: swarm/);
  assert.equal(fs.readlinkSync(path.join(binDir, "swarm")), path.join(swarmHome, "current/bin/swarm"));

  // Run installed launcher without needing system node on PATH (bundled node resolves via symlink)
  const runOut = execFileSync(path.join(binDir, "swarm"), [], { encoding: "utf8", env: { HOME: fakeHome, PATH: "/usr/bin:/bin" } });
  assert.match(runOut, /orbit-swarm 0\.1\.0/);

  // Same-version rerun succeeds cleanly (even against 0755 files unpacked by extractArchiveSafe/swarm update)
  fs.chmodSync(path.join(swarmHome, "versions/0.1.0/bin/swarm"), 0o755);
  fs.chmodSync(path.join(swarmHome, "versions/0.1.0/bin"), 0o755);
  execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--home", swarmHome, "--bin-dir", binDir, "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome }, stdio: "pipe"
  });

  const installed = path.join(swarmHome, "versions/0.1.0/app/core/hub.mjs");
  fs.appendFileSync(installed, "// local edit\n");
  assert.throws(() => execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror,
    "--home", swarmHome, "--bin-dir", binDir, "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome }, stdio: "pipe"
  }), /differs from verified/);
  assert.match(fs.readFileSync(installed, "utf8"), /local edit/);

  // Different version via install.sh is refused -> must use swarm update
  const { mirror: mirror2 } = buildSignedMirror(tmp, { key, versions: ["0.1.0", "0.1.2"] });
  assert.throws(() => execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror2, "--home", swarmHome, "--bin-dir", binDir, "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome }, stdio: "pipe"
  }), /swarm update/);

  // Gzip fallback (SWARM_NO_XZ=1) and preexisting conflicting bin link preserved
  const swarmHome2 = path.join(fakeHome, ".orbit-swarm-gz");
  const binDir2 = path.join(fakeHome, ".local/bin-conflict");
  fs.mkdirSync(binDir2, { recursive: true });
  fs.writeFileSync(path.join(binDir2, "swarm"), "#!/bin/sh\necho custom\n", { mode: 0o755 });
  const gzOut = execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--home", swarmHome2, "--bin-dir", binDir2, "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome, SWARM_NO_XZ: "1" }, encoding: "utf8"
  });
  assert.match(gzOut, /installed \(gz, SHA-256 verified\)/);
  assert.equal(fs.readFileSync(path.join(binDir2, "swarm"), "utf8"), "#!/bin/sh\necho custom\n");

  // J7.3 personal shell profile and harness configs untouched
  assert.equal(sha256(fs.readFileSync(zshrc)), beforeZsh);
  assert.equal(sha256(fs.readFileSync(claudeCfg)), beforeClaude);
});

test("S141 install.sh same-version rerun tolerates 0755 trees, advances verified trust state, and compares published_at as instants", t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair(), nextKey = generateKeyPair();
  const target = currentTarget();
  const repo = makeFixtureRepo(tmp, "0.1.0");
  const nodeWrapper = path.join(tmp, "node-stub");
  fs.writeFileSync(nodeWrapper, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  const packed = packCore({ repoDir: repo, outDir: path.join(tmp, "stage"), version: "0.1.0", target, keyEpoch: 1, nodeBin: nodeWrapper, archives: false });
  const mirror1 = path.join(tmp, "m1"), mirror2 = path.join(tmp, "m2"), mirrorOld = path.join(tmp, "m-old");
  signRelease({
    coreTrees: [packed.treeDir], outDir: mirror1, privateKeyPem: key.private_pem, keyEpoch: 1,
    version: "0.1.0", minVersion: "0.1.0", publishedAt: "2026-12-31T09:00:00Z", xz: false, allowPartial: true
  });
  const home = path.join(tmp, "swarm-home");
  const run = from => execFileSync("sh", [path.join(CODE, "install.sh"), "--from", from, "--home", home, "--pubkey", key.pubkey_b64, "--no-link"], {
    env: { ...process.env, SWARM_NO_XZ: "1" }, stdio: "pipe"
  });
  run(mirror1);
  // Simulate 0755 permissions from extractArchiveSafe / swarm update
  fs.chmodSync(path.join(home, "versions/0.1.0/bin"), 0o755);
  fs.chmodSync(path.join(home, "versions/0.1.0/bin/swarm"), 0o755);
  // Publish newer verified index with yanked entry and next_key
  signRelease({
    coreTrees: [packed.treeDir], outDir: mirror2, privateKeyPem: key.private_pem, keyEpoch: 1,
    version: "0.1.0", minVersion: "0.1.0", publishedAt: "2026-12-31T10:30:00Z",
    yanked: [{ version: "0.0.9", why: "old defect", stop: true }],
    nextKey: { epoch: 2, pubkey_b64: nextKey.pubkey_b64, valid_from: "2027-01-01T00:00:00Z" }, xz: false, allowPartial: true
  });
  run(mirror2);
  const state = JSON.parse(fs.readFileSync(path.join(home, "state/install.json"), "utf8"));
  assert.equal(state.published_at, "2026-12-31T10:30:00Z");
  assert.equal(state.yanked.length, 1);
  assert.equal(state.yanked[0].stop, true);
  assert.ok(state.trusted_keys.some(k => k.epoch === 2 && k.pubkey_b64 === nextKey.pubkey_b64));
  // Older instant with lexicographically greater timestamp string (11:00+02:00 === 09:00Z < 10:30Z) must be rejected
  signRelease({
    coreTrees: [packed.treeDir], outDir: mirrorOld, privateKeyPem: key.private_pem, keyEpoch: 1,
    version: "0.1.0", minVersion: "0.1.0", publishedAt: "2026-12-31T11:00:00+02:00", xz: false, allowPartial: true
  });
  assert.throws(() => run(mirrorOld), /older than or conflicts/);
});

test("S1-01 install.sh verifies Ed25519 signatures and parses releases.json on stock PATH without node or OpenSSL 3", t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair(), otherKey = generateKeyPair();
  const target = currentTarget();
  const repo = makeFixtureRepo(tmp, "0.1.0");
  const nodeWrapper = path.join(tmp, "node-stub");
  fs.writeFileSync(nodeWrapper, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  const packed = packCore({ repoDir: repo, outDir: path.join(tmp, "stage"), version: "0.1.0", target, keyEpoch: 1, nodeBin: nodeWrapper, archives: false });
  const mirror = path.join(tmp, "mirror");
  signRelease({
    coreTrees: [packed.treeDir], outDir: mirror, privateKeyPem: key.private_pem, keyEpoch: 1,
    version: "0.1.0", minVersion: "0.1.0", publishedAt: "2026-12-31T09:00:00Z", xz: false, allowPartial: true
  });
  const home = path.join(tmp, "home"), swarmHome = path.join(home, ".orbit-swarm"), binDir = path.join(home, ".local/bin");
  fs.mkdirSync(home, { recursive: true });
  const stockEnv = { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SWARM_NO_XZ: "1" };
  const runStock = (args = [], extra = {}) => execFileSync("/bin/sh", [
    path.join(CODE, "install.sh"), "--from", mirror, "--home", swarmHome, "--bin-dir", binDir, ...args
  ], { env: { ...stockEnv, ...extra }, encoding: "utf8", stdio: "pipe", timeout: 20000 });

  const out = runStock(["--pubkey", key.pubkey_b64]);
  assert.match(out, /installed \(gz, SHA-256 verified\)/);
  assert.match(out, /export PATH=/);
  assert.match(out, /Run: swarm demo/);
  assert.ok(fs.existsSync(path.join(swarmHome, "current/bin/swarm")));
  assert.equal(JSON.parse(fs.readFileSync(path.join(swarmHome, "state/install.json"), "utf8")).trusted_keys[0].pubkey_b64, key.pubkey_b64);

  // Wrong public key is rejected
  const badHome = path.join(tmp, "bad-home/.orbit-swarm");
  assert.throws(() => execFileSync("/bin/sh", [
    path.join(CODE, "install.sh"), "--from", mirror, "--home", badHome, "--no-link", "--pubkey", otherKey.pubkey_b64
  ], { env: stockEnv, stdio: "pipe", timeout: 15000 }), /signature check failed/);
  assert.equal(fs.existsSync(path.join(badHome, "current")), false);

  // Malleable non-canonical S >= L signature is rejected
  const sigFile = path.join(mirror, "releases.json.sig");
  const origSig = fs.readFileSync(sigFile);
  const L = (1n << 252n) + 27742317777372353535851937790883648493n;
  let S = 0n;
  for (let i = 31; i >= 0; i--) S = (S << 8n) | BigInt(origSig[32 + i]);
  const malSig = Buffer.from(origSig);
  let v = S + L;
  for (let i = 0; i < 32; i++) { malSig[32 + i] = Number(v & 0xffn); v >>= 8n; }
  fs.writeFileSync(sigFile, malSig);
  assert.throws(() => execFileSync("/bin/sh", [
    path.join(CODE, "install.sh"), "--from", mirror, "--home", badHome, "--no-link", "--pubkey", key.pubkey_b64
  ], { env: stockEnv, stdio: "pipe", timeout: 15000 }), /signature check failed/);
  fs.writeFileSync(sigFile, origSig);

  // Rollback instant check works in the Perl parse_index path too
  const mirrorOld = path.join(tmp, "mirror-old");
  signRelease({
    coreTrees: [packed.treeDir], outDir: mirrorOld, privateKeyPem: key.private_pem, keyEpoch: 1,
    version: "0.1.0", minVersion: "0.1.0", publishedAt: "2026-12-31T10:00:00+02:00", xz: false, allowPartial: true
  });
  assert.throws(() => execFileSync("/bin/sh", [
    path.join(CODE, "install.sh"), "--from", mirrorOld, "--home", swarmHome, "--no-link", "--pubkey", key.pubkey_b64
  ], { env: stockEnv, stdio: "pipe", timeout: 15000 }), /older than or conflicts/);
});

test("S141 release transport refuses plain HTTP, downgrade redirects, and oversized metadata before buffering it", async t => {
  const { releaseSource } = await import("../surface/bundle.mjs");
  const shell = fs.readFileSync(path.join(CODE, "install.sh"), "utf8");
  assert.match(shell, /curl .*--proto '=https' --proto-redir '=https'/);
  const urls = [];
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    urls.push(String(url));
    assert.equal(options.redirect, "manual");
    return Response.redirect("http://mirror.example.invalid/releases.json");
  });
  await assert.rejects(releaseSource({ from: "http://mirror.example.invalid" }), /HTTPS/);
  assert.equal(urls.length, 0);
  await assert.rejects(releaseSource({ from: "https://mirror.example.invalid" }), /HTTPS/);
  assert.ok(urls.every(url => url.startsWith("https://")));
  fetch.mock.mockImplementation(async () => new Response("data", { headers: { "content-length": "1000000000" } }));
  await assert.rejects(releaseSource({ from: "https://mirror.example.invalid" }), /too large/);
});

test("S140 offline bundle exports complete signed mirror (core + Pi + gz + xz + install.sh) and rejects non-empty dir", async t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const trusted = [{ epoch: 1, pubkey_b64: key.pubkey_b64 }];
  const { mirror } = buildSignedMirror(tmp, { key, versions: ["0.1.2"], withPi: true, targets: CANONICAL_TARGETS });

  const nonEmpty = path.join(tmp, "non-empty");
  fs.mkdirSync(nonEmpty);
  fs.writeFileSync(path.join(nonEmpty, "keep.txt"), "hi");
  await assert.rejects(exportBundle({ from: mirror, destDir: nonEmpty, embeddedKeys: trusted, now: Date.parse("2026-12-31T00:00:00Z") }), /empty directory/);

  const bundleDir = path.join(tmp, "bundle");
  const exported = await exportBundle({ from: mirror, destDir: bundleDir, embeddedKeys: trusted, now: Date.parse("2026-12-31T00:00:00Z") });
  assert.equal(exported.ok, true);
  assert.equal(exported.version, "0.1.2");
  assert.equal(exported.pi_version, "1.12.0");
  assert.ok(fs.existsSync(path.join(bundleDir, "install.sh")));
  assert.ok(fs.existsSync(path.join(bundleDir, "install.sh.sig")));
  assert.ok(fs.existsSync(path.join(bundleDir, "releases.json.sig")));
  assert.ok(fs.existsSync(path.join(bundleDir, "SHA256SUMS")));

  // Install offline directly from the exported bundle
  const fakeHome = path.join(tmp, "offline-home");
  const out = execFileSync("sh", [path.join(bundleDir, "install.sh"), "--from", bundleDir, "--home", path.join(fakeHome, ".orbit-swarm"), "--no-link", "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome }, encoding: "utf8"
  });
  assert.match(out, /Orbit Swarm 0\.1\.2 installed/);
});

test("L3, J7.5, S142 multi-board update, backup isolation, monotonic 10m watch, crash rollback, interrupted switch recovery, and delayed --back preserving post-switch writes", async t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const trusted = [{ epoch: 1, pubkey_b64: key.pubkey_b64 }];
  const { mirror, target } = buildSignedMirror(tmp, { key, versions: ["0.1.0", "0.1.2", "0.1.3"] });

  const fakeHome = path.join(tmp, "home");
  const swarmHome = path.join(fakeHome, ".orbit-swarm");
  execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--version", "0.1.0", "--home", swarmHome, "--no-link", "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome }, stdio: "pipe"
  });

  // Register two boards sharing this installation
  const rootA = path.join(swarmHome, "data");
  const rootB = path.join(tmp, "board-b");
  fs.mkdirSync(path.join(rootA, "state"), { recursive: true });
  fs.mkdirSync(path.join(rootB, "state"), { recursive: true });
  fs.writeFileSync(path.join(rootA, "state/marker.txt"), "initial-a");
  fs.writeFileSync(path.join(rootB, "state/marker.txt"), "initial-b");
  registerRoot({ home: swarmHome, root: rootA, userHome: fakeHome, id: "board-a" });
  registerRoot({ home: swarmHome, root: rootB, userHome: fakeHome, id: "board-b" });

  // Multiple boards require --all
  await assert.rejects(updateSwarm({
    home: swarmHome, userHome: fakeHome, from: mirror, to: "0.1.2", embeddedKeys: trusted
  }), /--all/);

  // Backup + separate trial copy: candidate writes to trial copy must never modify verified original
  const backupsMade = [];
  const makeBackup = async ({ root }) => {
    const dir = path.join(root, "state/backups/pre-update");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "snapshot.txt"), "original-unmodified");
    backupsMade.push(dir);
    return { dir, manifest: { tried: { ok: true } } };
  };

  // Failing reverse compatibility trial rejects irreversible upgrade before switching
  await assert.rejects(updateSwarm({
    home: swarmHome, userHome: fakeHome, from: mirror, to: "0.1.2", all: true, embeddedKeys: trusted,
    isBoardRunning: () => true,
    backup: makeBackup,
    trial: async (_program, copyDir, { phase, reverseProgram }) => {
      assert.equal(phase, "forward");
      assert.equal(reverseProgram, path.join(swarmHome, "versions", "0.1.0"));
      fs.writeFileSync(path.join(copyDir, "snapshot.txt"), "candidate-mutated-copy");
      return { ok: false, error: "irreversible migration: old version cannot read new task state" };
    }
  }), /irreversible migration/);
  // Verified original backup stayed untouched!
  for (const bDir of backupsMade) assert.equal(fs.readFileSync(path.join(bDir, "snapshot.txt"), "utf8"), "original-unmodified");
  assert.equal(path.basename(fs.readlinkSync(path.join(swarmHome, "current"))), "0.1.0");

  // Clear bad entry for 0.1.2 so we can test successful upgrade -> monotonic watch -> delayed rollback
  const paths = pathsFor({ home: swarmHome, userHome: fakeHome });
  const uAfterBad = readJsonSafe(paths.updateFile);
  assert.equal(uAfterBad.bad.some(b => b.version === "0.1.2"), true);
  writeJsonAtomic(paths.updateFile, { form: 1, state: "idle", bad: [] });

  let wallMs = Date.parse("2026-12-31T08:00:00Z");
  let monoMs = 1000;
  const clock = { now: () => wallMs, monotonicNow: () => monoMs };
  const quiesced = [], started = [];

  const sw = await updateSwarm({
    home: swarmHome, userHome: fakeHome, from: mirror, to: "0.1.2", all: true, changeId: "up-1",
    embeddedKeys: trusted, clock,
    isBoardRunning: () => true,
    backup: makeBackup,
    trial: successfulTrial,
    quiesceBoards: async list => { quiesced.push(list.map(b => b.id)); return { ok: true }; },
    startBoards: async (list, ver) => { started.push({ ids: list.map(b => b.id), ver }); }
  });
  assert.equal(sw.state, "watching");
  assert.equal(path.basename(fs.readlinkSync(paths.current)), "0.1.2");

  // Repeated change ID returns recorded progress idempotently
  const dup = await updateSwarm({
    home: swarmHome, userHome: fakeHome, from: mirror, to: "0.1.2", all: true, changeId: "up-1", embeddedKeys: trusted, clock
  });
  assert.equal(dup.idempotent, true);

  // Active watch blocks a concurrent second update
  await assert.rejects(updateSwarm({
    home: swarmHome, userHome: fakeHome, from: mirror, to: "0.1.3", all: true, embeddedKeys: trusted, clock
  }), /active update watch/);

  // Writes stay closed until ALL running boards report ready
  const rA = reportHubReady({ home: swarmHome, userHome: fakeHome, change: "up-1", boardId: "board-a", pid: 1001, born: 1, isReady: () => true });
  assert.equal(rA.writesOpen, false);
  const rB = reportHubReady({ home: swarmHome, userHome: fakeHome, change: "up-1", boardId: "board-b", pid: 1002, born: 2, isReady: () => true });
  assert.equal(rB.writesOpen, true);

  // Wall clock jump forward +1 hour cannot shorten 10-minute monotonic watch
  wallMs += 3600_000;
  const pHalf = reportWatchProgress({ home: swarmHome, userHome: fakeHome, change: "up-1", boardId: "board-a", deltaMonotonicMs: 300_000, clock });
  assert.equal(pHalf.state, "watching");
  reportWatchProgress({ home: swarmHome, userHome: fakeHome, change: "up-1", boardId: "board-a", deltaMonotonicMs: 300_000, clock });
  const pDone = reportWatchProgress({ home: swarmHome, userHome: fakeHome, change: "up-1", boardId: "board-b", deltaMonotonicMs: 600_000, clock });
  assert.equal(pDone.state, "committed");

  // Write post-switch work on 0.1.2, then perform delayed manual rollback (S142) -> post-switch writes preserved!
  fs.writeFileSync(path.join(rootA, "state/post-switch-work.txt"), "new task T99 written on 0.1.2");
  const back = await rollbackUpdate({
    backup: makeBackup,
    home: swarmHome, userHome: fakeHome, all: true, embeddedKeys: trusted, target, clock,
    isBoardRunning: () => true,
    trial: successfulTrial,
    quiesceBoards: async () => ({ ok: true }),
    startBoards: async () => {}
  });
  assert.equal(back.state, "rolled_back");
  assert.equal(path.basename(fs.readlinkSync(paths.current)), "0.1.0");
  assert.equal(fs.readFileSync(path.join(rootA, "state/post-switch-work.txt"), "utf8"), "new task T99 written on 0.1.2");

  // Upgrade to 0.1.3 then crash 3 times in 10 monotonic minutes -> coordinated group rollback once!
  const sw3 = await updateSwarm({
    home: swarmHome, userHome: fakeHome, from: mirror, to: "0.1.3", all: true, changeId: "up-2",
    embeddedKeys: trusted, clock, isBoardRunning: () => true, backup: makeBackup,
    trial: successfulTrial, quiesceBoards: async () => ({ ok: true }), startBoards: async () => {}
  });
  assert.equal(sw3.state, "watching");
  const c1 = await reportWatchFailure({ home: swarmHome, userHome: fakeHome, change: "up-2", boardId: "board-a", monotonicMs: 10_000, embeddedKeys: trusted, target, clock });
  assert.equal(c1.state, "watching");
  const c2 = await reportWatchFailure({ home: swarmHome, userHome: fakeHome, change: "up-2", boardId: "board-a", monotonicMs: 20_000, embeddedKeys: trusted, target, clock });
  assert.equal(c2.state, "watching");
  const c3 = await reportWatchFailure({ home: swarmHome, userHome: fakeHome, change: "up-2", boardId: "board-a", monotonicMs: 30_000, embeddedKeys: trusted, target, clock });
  assert.equal(c3.state, "rolled_back");
  assert.equal(path.basename(fs.readlinkSync(paths.current)), "0.1.0");
  // Late crash report from second board does not flip a second time
  const cLate = await reportWatchFailure({ home: swarmHome, userHome: fakeHome, change: "up-2", boardId: "board-b", monotonicMs: 31_000, embeddedKeys: trusted, target, clock });
  assert.equal(cLate.ignored, true);

  // Interrupted switch recovery on both sides of symlink rename
  writeJsonAtomic(paths.updateFile, {
    form: 1, change: "up-int", state: "switching", from: "0.1.0", to: "0.1.2",
    boards: [{ id: "board-a", path: rootA, run: true }], bad: [], prior: { form: 1, state: "idle" }
  });
  const recBefore = await reconcileUpdate(paths, { currentVersion: "0.1.0" });
  assert.equal(recBefore.state, "idle");

  writeJsonAtomic(paths.updateFile, {
    form: 1, change: "up-int2", state: "switching", from: "0.1.0", to: "0.1.2",
    boards: [{ id: "board-a", path: rootA, run: true }], bad: [], prior: null
  });
  atomicSwapSymlink(paths.current, "versions/0.1.2");
  const recAfter = await reconcileUpdate(paths, { currentVersion: "0.1.2" });
  assert.equal(recAfter.state, "watching");
});

test("S141 & S142 withdrawn previous release: upgrade away works, ordinary withdrawal notices/confirms, stop:true blocks execution", async t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const trusted = [{ epoch: 1, pubkey_b64: key.pubkey_b64 }];
  const { mirror: m1 } = buildSignedMirror(tmp, { key, versions: ["0.1.0"] });

  const fakeHome = path.join(tmp, "home");
  const swarmHome = path.join(fakeHome, ".orbit-swarm");
  execFileSync("sh", [path.join(CODE, "install.sh"), "--from", m1, "--home", swarmHome, "--no-link", "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome }, stdio: "pipe"
  });
  const rootA = path.join(swarmHome, "data");
  fs.mkdirSync(path.join(rootA, "state"), { recursive: true });
  registerRoot({ home: swarmHome, root: rootA, userHome: fakeHome, id: "work" });

  // Publish 0.1.2 marking 0.1.0 as withdrawn with stop:true
  const { mirror: m2, target } = buildSignedMirror(tmp, {
    key, versions: ["0.1.0", "0.1.2"],
    yanked: [{ version: "0.1.0", why: "critical corruption risk", stop: true }],
    publishedBase: "2026-12-31T01:00:00Z"
  });

  // Upgrading AWAY from stopped 0.1.0 succeeds and NEVER executes stopped old binary during reverse trial
  let reverseCalled = false;
  const sw = await updateSwarm({
    home: swarmHome, userHome: fakeHome, from: m2, to: "0.1.2", changeId: "up-away",
    embeddedKeys: trusted, isBoardRunning: () => true,
    backup: async ({ root }) => { const d = path.join(root, "state/backups/b1"); fs.mkdirSync(d, { recursive: true }); return { dir: d }; },
    trial: async (_p, _c, { reverseProgram }) => { reverseCalled = !!reverseProgram; return { ok: true }; },
    quiesceBoards: async () => ({ ok: true }),
    startBoards: async () => {}
  });
  assert.equal(sw.state, "watching");
  assert.equal(reverseCalled, false);

  // Automatic rollback on readiness timeout hits stop:true -> enters blocked, never switches back to stopped 0.1.0!
  const blocked = await reportWatchFailure({
    home: swarmHome, userHome: fakeHome, change: "up-away", boardId: "work",
    monotonicMs: 25_000, kind: "readiness_timeout", reason: "readiness exceeded 20s",
    embeddedKeys: trusted, target
  });
  assert.equal(blocked.state, "blocked");
  assert.equal(path.basename(fs.readlinkSync(path.join(swarmHome, "current"))), "0.1.2");

  // Manual rollback to stop:true version is refused while keeping healthy version untouched
  const paths = pathsFor({ home: swarmHome, userHome: fakeHome });
  const u = readJsonSafe(paths.updateFile);
  writeJsonAtomic(paths.updateFile, { ...u, state: "committed" });
  await assert.rejects(rollbackUpdate({ home: swarmHome, userHome: fakeHome, embeddedKeys: trusted, target }), /stopped version/);
  assert.equal(path.basename(fs.readlinkSync(paths.current)), "0.1.2");
});

test("J7.4 detach and inventory-based uninstall protect dirty git worktrees, concurrent changes, external roots, second board, boot unit, and replaced links", async t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const { mirror } = buildSignedMirror(tmp, { key, versions: ["0.1.0"] });
  const fakeHome = path.join(tmp, "home");
  const swarmHome = path.join(fakeHome, ".orbit-swarm");
  const binDir = path.join(fakeHome, ".local/bin");
  execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--home", swarmHome, "--bin-dir", binDir, "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome }, stdio: "pipe"
  });

  const rootA = path.join(swarmHome, "data");
  const rootB = path.join(tmp, "external-board");
  fs.mkdirSync(path.join(rootA, "state"), { recursive: true });
  fs.mkdirSync(path.join(rootB, "state"), { recursive: true });
  registerRoot({ home: swarmHome, root: rootA, userHome: fakeHome, id: "work" });
  registerRoot({ home: swarmHome, root: rootB, userHome: fakeHome, id: "ext" });

  // Detach rejects missing path without exact typed confirmation (even if caller passes anything else)
  const ghost = path.join(tmp, "ghost-board");
  fs.mkdirSync(ghost);
  registerRoot({ home: swarmHome, root: ghost, userHome: fakeHome, id: "ghost" });
  fs.rmSync(ghost, { recursive: true });
  assert.throws(() => detachRoot({ home: swarmHome, userHome: fakeHome, targetRoot: ghost }), /exact registered path/);
  const detGhost = detachRoot({ home: swarmHome, userHome: fakeHome, targetRoot: ghost, confirmPath: ghost });
  assert.equal(detGhost.ok, true);
  // Repeating detach returns exit 3 (never falls through to uninstall)
  assert.throws(() => detachRoot({ home: swarmHome, userHome: fakeHome, targetRoot: ghost }), err => err.exitCode === 3);

  // Detach ext board -> files stay untouched
  const detExt = detachRoot({ home: swarmHome, userHome: fakeHome, targetRoot: rootB });
  assert.equal(detExt.ok, true);
  assert.ok(fs.existsSync(rootB));

  // System --boot unit blocks uninstall with exact two sudo commands
  await assert.rejects(uninstallSwarm({
    home: swarmHome, userHome: fakeHome, yes: true,
    serviceInspect: () => ({ bootUnit: "/etc/systemd/system/orbit-swarm.service", stopCommands: ["sudo systemctl disable --now orbit-swarm.service", "sudo rm -f /etc/systemd/system/orbit-swarm.service"] })
  }), /sudo systemctl disable/);

  // Dirty git worktree ALWAYS blocks uninstall (even with keepData or force)
  const wt = path.join(rootA, "wt/task-1");
  fs.mkdirSync(wt, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: wt });
  fs.writeFileSync(path.join(wt, "dirty.txt"), "uncommitted");
  await assert.rejects(uninstallSwarm({ home: swarmHome, userHome: fakeHome, yes: true }), /unpreserved git work/);
  await assert.rejects(uninstallSwarm({ home: swarmHome, userHome: fakeHome, yes: true, keepData: true, force: true }), /unpreserved git work/);

  // Replace dirty worktree with a clean remote-backed checkout, then mutate mid-shutdown -> must abort
  fs.rmSync(wt, { recursive: true, force: true });
  const cleanWt = worktree(t, swarmHome, "wt/task-1");
  await assert.rejects(uninstallSwarm({
    home: swarmHome, userHome: fakeHome, yes: true, removeData: true,
    stopBoard: async () => { fs.writeFileSync(path.join(cleanWt.cwd, "late.txt"), "written mid-shutdown"); return { surviving: [] }; }
  }), /worktrees changed during shutdown/);
  fs.rmSync(path.join(cleanWt.cwd, "late.txt"), { force: true });

  // User-modified CLI link & user-added file are preserved while owned files and --remove-data board files are cleanly deleted
  const userNote = path.join(swarmHome, "my-notes.txt");
  fs.writeFileSync(userNote, "keep me");
  const stateUserNote = path.join(rootA, "state/custom-user-note.txt");
  fs.writeFileSync(stateUserNote, "keep inside state");
  const backupUserNote = path.join(rootA, "state/backups/my-export.txt");
  fs.mkdirSync(path.dirname(backupUserNote), { recursive: true });
  fs.writeFileSync(backupUserNote, "keep untracked backup export");
  const tmpUserNote = path.join(rootA, "tmp/user-scratch.txt");
  fs.mkdirSync(path.dirname(tmpUserNote), { recursive: true });
  fs.writeFileSync(tmpUserNote, "keep untracked tmp file");
  const swarmScratch = path.join(rootA, "tmp/trial-old-1");
  fs.mkdirSync(swarmScratch, { recursive: true });
  fs.writeFileSync(path.join(swarmScratch, "x"), "temp");
  const piHistory = path.join(swarmHome, "pi/home/conversations.jsonl");
  fs.mkdirSync(path.dirname(piHistory), { recursive: true });
  fs.writeFileSync(piHistory, '{"user":"preserved"}\n');
  fs.unlinkSync(path.join(binDir, "swarm"));
  fs.writeFileSync(path.join(binDir, "swarm"), "#!/bin/sh\necho mine\n", { mode: 0o755 });

  const done = await uninstallSwarm({ home: swarmHome, userHome: fakeHome, yes: true, removeData: true });
  assert.equal(done.ok, true);
  assert.ok(fs.existsSync(userNote));
  assert.ok(fs.existsSync(stateUserNote));
  assert.ok(fs.existsSync(backupUserNote));
  assert.ok(fs.existsSync(tmpUserNote));
  assert.ok(!fs.existsSync(swarmScratch));
  assert.ok(fs.existsSync(piHistory));
  assert.equal(fs.readFileSync(path.join(binDir, "swarm"), "utf8"), "#!/bin/sh\necho mine\n");
  assert.ok(!fs.existsSync(path.join(swarmHome, "versions")));
  assert.ok(!fs.existsSync(path.join(swarmHome, "current")));

  // Real bin/swarm entry dispatches offline program commands cleanly
  const verOut = execFileSync(process.execPath, [path.join(CODE, "bin/swarm"), "version", "--json"], {
    env: { ...process.env, HOME: fakeHome, SWARM_HOME: swarmHome }, encoding: "utf8"
  });
  assert.equal(JSON.parse(verOut).protocol[0], 1);
});

test("service CLI generates user units with KillMode=process on Linux and stages --boot templates without running sudo", async t => {
  const tmp = makeTemp(t);
  const fakeHome = path.join(tmp, "home");
  const swarmHome = path.join(fakeHome, ".orbit-swarm");
  const root = path.join(swarmHome, "data");

  const lin = await runService("on", { home: swarmHome, root, userHome: fakeHome, platform: "linux" });
  assert.match(fs.readFileSync(lin.file, "utf8"), /KillMode=process/);
  assert.match(fs.readFileSync(lin.file, "utf8"), /current\/bin\/swarm"?\s+"?(?:up|keep)/);

  const boot = await runService("on", { home: swarmHome, root, userHome: fakeHome, platform: "darwin", boot: true });
  assert.equal(boot.commands.length, 2);
  assert.ok(fs.existsSync(boot.file));
  assert.match(boot.commands[0], /^sudo (install|cp)/);
  assert.equal(inspectService({ home: swarmHome, root, userHome: fakeHome, platform: "linux" }).installed, true);
  await runService("off", { home: swarmHome, root, userHome: fakeHome, platform: "linux" });
  assert.equal(inspectService({ home: swarmHome, root, userHome: fakeHome, platform: "linux" }).installed, false);
});

test("foreground bin/swarm keep runs keeper+hub and stops cleanly on SIGTERM without installing any OS service (#33806)", async t => {
  const tmp = makeTemp(t);
  const swarmHome = path.join(tmp, "home");
  const swarmRoot = path.join(tmp, "board");
  fs.mkdirSync(swarmRoot, { recursive: true });

  const child = spawn(process.execPath, [path.join(CODE, "bin/swarm"), "keep"], {
    env: {
      ...testOwnerEnv(),
      PATH: process.env.PATH,
      HOME: tmp,
      SWARM_HOME: swarmHome,
      SWARM_ROOT: swarmRoot,
      SWARM_PORT: "0",
      SWARM_SERVICE: "1"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  t.after(() => { if (child.exitCode === null) try { child.kill("SIGKILL"); } catch {} });

  // Wait until keeper.json reports ready: true and a live hub pid
  const keeperFile = path.join(swarmRoot, "state", "keeper.json");
  let ready = null;
  for (let i = 0; i < 100; i++) {
    const k = readJsonSafe(keeperFile, null);
    if (k?.ready && k.pid === child.pid && k.hub) { ready = k; break; }
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(ready, "swarm keep started keeper and hub cleanly");

  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("swarm keep did not exit on SIGTERM")), 8000);
    child.once("exit", code => { clearTimeout(timer); resolve(code); });
    child.kill("SIGTERM");
  });
  assert.equal(exitCode, 0);
  // Hub child should also be gone
  let hubAlive = true;
  try { process.kill(ready.hub, 0); } catch { hubAlive = false; }
  assert.equal(hubAlive, false);
});

test("updateSwarm refuses switching running boards when board controls are null and default quiesce stops a live keeper process (#33806)", async t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const trusted = [{ epoch: 1, pubkey_b64: key.pubkey_b64 }];
  const { mirror } = buildSignedMirror(tmp, { key, versions: ["0.1.0", "0.1.2"] });
  const fakeHome = path.join(tmp, "home");
  const swarmHome = path.join(fakeHome, ".orbit-swarm");
  execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--version", "0.1.0", "--home", swarmHome, "--no-link", "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome }, stdio: "pipe"
  });
  const rootA = path.join(swarmHome, "data");
  fs.mkdirSync(path.join(rootA, "state"), { recursive: true });
  registerRoot({ home: swarmHome, root: rootA, userHome: fakeHome, id: "work" });

  // Passing explicit null controls refuses switch when a board is running
  await assert.rejects(updateSwarm({
    home: swarmHome, userHome: fakeHome, from: mirror, to: "0.1.2", embeddedKeys: trusted,
    isBoardRunning: () => true,
    backup: async ({ root }) => { const d = path.join(root, "state/backups/b0"); fs.mkdirSync(d, { recursive: true }); return { dir: d }; },
    trial: successfulTrial,
    quiesceBoards: null,
    startBoards: null
  }), /refusing to switch running boards/);
  assert.equal(path.basename(fs.readlinkSync(path.join(swarmHome, "current"))), "0.1.0");

  // Default quiesceBoards stops an actual running keeper PID holding this root's keeper.lock
  const lockChild = async lockFile => {
    const child = spawn(process.execPath, ["--input-type=module", "-e",
      'import { processLock } from "./core/release.mjs"; const u = processLock(process.argv[1]); if (!u) process.exit(2); console.log("locked"); setInterval(() => {}, 1000);',
      lockFile], { stdio: ["ignore", "pipe", "ignore"] });
    t.after(() => { if (child.exitCode === null) try { child.kill("SIGKILL"); } catch {} });
    await new Promise((resolve, reject) => {
      child.stdout.once("data", () => resolve());
      child.once("exit", code => reject(new Error("lock child exited " + code)));
    });
    return child;
  };
  const sleeper = await lockChild(path.join(rootA, "state", "keeper.lock"));
  fs.writeFileSync(path.join(rootA, "state", "keeper.json"), JSON.stringify({ pid: sleeper.pid, hub: null, ready: true }));
  const started = [];
  const sw = await updateSwarm({
    home: swarmHome, userHome: fakeHome, from: mirror, to: "0.1.2", embeddedKeys: trusted,
    backup: async ({ root }) => { const d = path.join(root, "state/backups/b1"); fs.mkdirSync(d, { recursive: true }); return { dir: d }; },
    trial: successfulTrial,
    startBoards: async (boards, ver) => { started.push({ ids: boards.map(b => b.id), ver }); }
  });
  assert.equal(sw.state, "watching");
  assert.deepEqual(started, [{ ids: ["work"], ver: "0.1.2" }]);
  let sleeperAlive = true;
  try { process.kill(sleeper.pid, 0); } catch { sleeperAlive = false; }
  assert.equal(sleeperAlive, false);
});

function worktree(t, home, where) {
  const cwd = path.join(home, "data", where);
  fs.mkdirSync(cwd, { recursive: true });
  const git = (...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "core.hooksPath=/dev/null", ...args], { cwd, stdio: "pipe", timeout: 3000 });
  git("init", "-b", "main");
  fs.writeFileSync(path.join(cwd, ".gitignore"), "dist/\n");
  git("add", ".gitignore");
  git("commit", "-m", "initial work");
  const remote = path.join(makeTemp(t), "remote.git");
  git("clone", "--bare", ".", remote);
  git("remote", "add", "origin", remote);
  git("fetch", "origin");
  git("branch", "--set-upstream-to", "origin/main");
  return { git, remote, cwd };
}

test("J7.4 uninstall keeps data by default and prunes clean managed worktrees and bare stores under --remove-data", async t => {
  const home = makeTemp(t);
  const { git, remote, cwd } = worktree(t, home, "wt/task-1");
  const place = worktree(t, home, "places/tool-1");
  const repo = path.join(home, "data/state/repos/repo-1.git");
  git("clone", "--bare", remote, repo);
  git("-C", repo, "fetch", "origin", "refs/heads/main:refs/remotes/origin/main");
  const kept = await uninstallSwarm({ home, yes: true });
  assert.equal(kept.inventory.willRemoveData, false);
  assert.equal(fs.existsSync(cwd), true);
  assert.equal(fs.existsSync(repo), true);
  assert.equal(fs.existsSync(place.cwd), true);
  await uninstallSwarm({ home, yes: true, removeData: true });
  assert.equal(fs.existsSync(cwd), false);
  assert.equal(fs.existsSync(repo), false);
  assert.equal(fs.existsSync(place.cwd), false);
});

test("J7.4 ignored output and remote-backed detached heads do not block uninstall", async t => {
  const home = makeTemp(t);
  const { cwd } = worktree(t, home, "wt/ignored");
  fs.mkdirSync(path.join(cwd, "dist"));
  fs.writeFileSync(path.join(cwd, "dist/build"), "generated");
  const { git } = worktree(t, home, "wt/detached");
  git("checkout", "--detach");
  git("branch", "-D", "main");
  const result = await uninstallSwarm({ home, yes: true, removeData: true });
  assert.equal(result.ok, true);
  assert.equal(fs.existsSync(path.join(home, "data/wt/detached")), false);
});

test("J7.4 inspect borrowed places before confirmation and after shutdown", async t => {
  const home = makeTemp(t);
  const { cwd } = worktree(t, home, "places/work-1");
  const note = path.join(cwd, "draft");
  fs.writeFileSync(note, "local work");
  await assert.rejects(uninstallSwarm({ home, yes: true }), /unpreserved git work/);
  await assert.rejects(uninstallSwarm({ home, yes: true, force: true }), /unpreserved git work/);
  fs.rmSync(note, { force: true });
  await assert.rejects(uninstallSwarm({ home, yes: true, stopBoard: () => {
    fs.writeFileSync(note, "new local work");
  } }), /worktrees changed/);
  assert.equal(fs.readFileSync(note, "utf8"), "new local work");
});

test("J7.4 CLI uninstall stops the registered board, not the board of the invoking shell", t => {
  const tmp = makeTemp(t, "ui-");
  const home = path.join(tmp, "h"), root = path.join(tmp, "b");
  const env = { ...testOwnerEnv(), HOME: tmp, SWARM_HOME: home, SWARM_PORT: "0", PATH: process.env.PATH };
  const run = (board, ...args) => execFileSync(process.execPath, [path.join(CODE, "bin/swarm"), ...args], {
    env: { ...env, SWARM_ROOT: board }, stdio: "pipe", timeout: 9000, encoding: "utf8"
  });
  fs.mkdirSync(root);
  registerRoot({ home, root });
  const { keeperFile } = pathsFor({ home, root });
  t.after(() => { if (readJsonSafe(keeperFile)?.pid) run(root, "down"); });
  run(root, "up");
  const { pid, hub } = readJsonSafe(keeperFile);
  const other = path.join(tmp, "other");
  const result = JSON.parse(run(other, "uninstall", "--yes", "--json"));
  assert.equal(result.inventory.willRemoveData, false);
  assert.equal(fs.existsSync(other), false);
  for (const id of [pid, hub]) assert.throws(() => process.kill(id, 0), { code: "ESRCH" });
});

test("J7.4 uninstall checks an inspected service against its rendered unit before stopping it", async t => {
  const userHome = path.join(makeTemp(t), "linked-home");
  fs.symlinkSync(makeTemp(t), userHome);
  const options = { home: path.join(userHome, "install"), userHome, platform: "darwin", boardId: "fixture" };
  const { file } = await runService("on", options);
  const calls = [];
  const serviceInspect = root => inspectService({ ...options, root });
  await uninstallSwarm({ ...options, serviceInspect, yes: true, serviceControl: action => calls.push(action) });
  assert.deepEqual(calls, ["off"]);
  assert.equal(fs.existsSync(file), false);
});

test("J7.4 a truncated crash record is preserved without interrupting the rest of uninstall", async t => {
  const home = makeTemp(t);
  const { state, boardDb } = pathsFor({ home });
  const file = path.join(state, "crash", "partial.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"error":');
  fs.writeFileSync(boardDb, "board");
  const result = await uninstallSwarm({ home, yes: true, removeData: true });
  assert.equal(fs.existsSync(boardDb), false);
  assert.equal(fs.readFileSync(file, "utf8"), '{"error":');
  assert.ok(result.preserved.some(entry => entry.path === fs.realpathSync(file)));
});

test("J7.4 unrecorded staging names do not make a user directory disposable", async t => {
  const home = makeTemp(t);
  const dir = path.join(home, "data/tmp/.new-notes");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "todo"), "keep");
  await uninstallSwarm({ home, yes: true, removeData: true });
  assert.equal(fs.readFileSync(path.join(dir, "todo"), "utf8"), "keep");
});

test("J7.4 replaced release parents and current links remain the user's, including same-content files", async t => {
  const tmp = makeTemp(t);
  const home = path.join(tmp, "install");
  const dir = path.join(home, "versions", "0.1.0");
  const other = path.join(tmp, "tools");
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "swarm"), "same bytes");
  fs.writeFileSync(path.join(dir, "MANIFEST"), buildManifest(dir, { version: "0.1.0", target: currentTarget() }));
  fs.renameSync(bin, other);
  fs.symlinkSync(other, bin);
  fs.symlinkSync(other, path.join(home, "current"));
  await uninstallSwarm({ home, yes: true });
  assert.equal(fs.readFileSync(path.join(other, "swarm"), "utf8"), "same bytes");
  assert.equal(fs.readlinkSync(path.join(home, "current")), other);
});

test("J7.4 changing the registered root during confirmation cancels the removal", async t => {
  const home = makeTemp(t);
  const { state, boardDb, installFile } = pathsFor({ home });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(boardDb, "my board");
  registerRoot({ home });
  await assert.rejects(uninstallSwarm({ home, confirm: () => {
    writeJsonAtomic(installFile, { roots: [] });
    return true;
  } }), /inventory changed/);
  assert.equal(fs.readFileSync(boardDb, "utf8"), "my board");
});

test("J7.4 uninstall deletes only MANIFEST-matching entries and preserves unlisted and modified files (#34157)", async t => {
  const tmp = makeTemp(t, "swarm-inv-");
  const home = path.join(tmp, "install");
  const verDir = path.join(home, "versions", "0.1.2");
  fs.mkdirSync(path.join(verDir, "bin"), { recursive: true });
  const unchanged = path.join(verDir, "README.md");
  const modified = path.join(verDir, "bin", "swarm");
  fs.writeFileSync(unchanged, "distributed readme\n");
  fs.writeFileSync(modified, "#!/bin/sh\necho stock\n", { mode: 0o755 });
  const manifest = buildManifest(verDir, { version: "0.1.2", target: currentTarget() });
  fs.writeFileSync(path.join(verDir, "MANIFEST"), manifest);
  const added = path.join(verDir, "my-install-notes.txt");
  fs.writeFileSync(added, "personal notes\n");
  fs.writeFileSync(modified, "#!/bin/sh\necho customized\n", { mode: 0o755 });

  const res = await uninstallSwarm({ home, userHome: tmp, yes: true, keepData: true });
  assert.equal(fs.existsSync(unchanged), false, "unmodified MANIFEST entry should be removed");
  assert.equal(fs.existsSync(added), true, "unlisted user note must stay");
  assert.equal(fs.existsSync(modified), true, "user-modified file must stay");
  assert.ok(res.preserved.some(p => p.path === added));
  assert.ok(res.preserved.some(p => p.path === modified));
});

test("J7.4 uninstall keeps the board recoverable when device credential records cannot be read", async t => {
  const tmp = makeTemp(t), home = path.join(tmp, "install"), state = path.join(home, "data/state");
  fs.mkdirSync(state, { recursive: true });
  const file = path.join(state, "board.db");
  fs.writeFileSync(file, "SQLite format 3\0incomplete");
  await assert.rejects(uninstallSwarm({ home, userHome: tmp, yes: true, removeData: true }), e =>
    e.exitCode === 5 && /device key/.test(e.message));
  assert.equal(fs.readFileSync(file, "utf8"), "SQLite format 3\0incomplete");
});

test("J7.4 uninstall removes board file-store keys via removeBoardKeys under --remove-data and preserves them by default and on --keep-data (#34298)", async t => {
  const tmp = makeTemp(t, "swarm-keys-");
  const home = path.join(tmp, "install");
  const root = path.join(home, "data");
  const stateDir = path.join(root, "state");
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  await addKey({
    root,
    stateDir,
    provider: "custom",
    name: "my-custom",
    value: "sk-test-secret-0123456789",
    url: "https://example.invalid/api",
    store: "file",
    unchecked: true
  });
  assert.equal(fs.existsSync(path.join(stateDir, "keys.json")), true);

  fs.mkdirSync(path.join(stateDir, "door"));
  for (const file of ["backup-keys.json", "witness-key.json", "door/hub.sock"])
    fs.writeFileSync(path.join(stateDir, file), "synthetic");

  // Default uninstall and --keep-data preserve board keys
  await uninstallSwarm({ home, userHome: tmp, yes: true });
  assert.equal(fs.existsSync(path.join(stateDir, "keys.json")), true);
  await uninstallSwarm({ home, userHome: tmp, yes: true, keepData: true });
  assert.equal(fs.existsSync(path.join(stateDir, "keys.json")), true);

  // Explicit --remove-data deletes board keys through removeBoardKeys
  const res = await uninstallSwarm({ home, userHome: tmp, yes: true, removeData: true });
  assert.equal(fs.existsSync(path.join(stateDir, "keys.json")), false);
  assert.equal(fs.existsSync(path.join(stateDir, "keys-meta.json")), false);
  assert.ok(res.removed.includes("key:my-custom"));
  for (const file of ["backup-keys.json", "witness-key.json", "door"])
    assert.equal(fs.existsSync(path.join(stateDir, file)), false, file);
});

test("S142 reportWatchFailure never terminates calling keeper, stops peer keeper before symlink swap, and restarts peer", async t => {
  const tmp = makeTemp(t, "swarm-selfrb-");
  const key = generateKeyPair();
  const trusted = [{ epoch: 1, pubkey_b64: key.pubkey_b64 }];
  const { mirror } = buildSignedMirror(tmp, { key, versions: ["0.1.0", "0.1.2"] });
  const fakeHome = path.join(tmp, "home");
  const swarmHome = path.join(fakeHome, ".orbit-swarm");
  const binDir = path.join(fakeHome, ".local/bin");
  execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--version", "0.1.0", "--home", swarmHome, "--bin-dir", binDir, "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome }, stdio: "pipe"
  });
  const rootA = path.join(swarmHome, "data");
  const rootB = path.join(tmp, "board-b");
  fs.mkdirSync(path.join(rootA, "state"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(rootB, "state"), { recursive: true, mode: 0o700 });
  registerRoot({ home: swarmHome, userHome: fakeHome, root: rootA, id: "board-a" });
  registerRoot({ home: swarmHome, userHome: fakeHome, root: rootB, id: "board-b" });

  // Place a fake launcher in versions/0.1.0/bin/swarm that marks restart of board-b
  const markerFile = path.join(tmp, "restarted.log");
  const ver010 = path.join(swarmHome, "versions", "0.1.0");
  // Move to 0.1.2 watching state via updateSwarm
  const sw = await updateSwarm({
    home: swarmHome, userHome: fakeHome, from: mirror, to: "0.1.2", all: true, embeddedKeys: trusted,
    isBoardRunning: async () => true,
    backup: async ({ root }) => { const d = path.join(root, "state/backups/b0"); fs.mkdirSync(d, { recursive: true }); return { dir: d }; },
    trial: successfulTrial,
    quiesceBoards: async () => ({ ok: true }),
    startBoards: async () => ({ ok: true })
  });
  assert.equal(sw.state, "watching");

  // board-a keeper is THIS process (must NOT be SIGTERM'd); board-b keeper is a real peer child process (MUST exit before swap)
  const { processLock } = await import("../core/release.mjs");
  const unlockA = processLock(path.join(rootA, "state", "keeper.lock"));
  assert.ok(unlockA);
  t.after(unlockA);
  const peer = spawn(process.execPath, ["--input-type=module", "-e",
    'import { processLock } from "./core/release.mjs"; const u = processLock(process.argv[1]); if (!u) process.exit(2); console.log("locked"); setInterval(() => {}, 1000);',
    path.join(rootB, "state", "keeper.lock")], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => { if (peer.exitCode === null) try { peer.kill("SIGKILL"); } catch {} });
  await new Promise((resolve, reject) => {
    peer.stdout.once("data", () => resolve());
    peer.once("exit", code => reject(new Error("peer lock child exited " + code)));
  });
  fs.writeFileSync(path.join(rootA, "state", "keeper.json"), JSON.stringify({ pid: process.pid, hub: null, ready: true }));
  fs.writeFileSync(path.join(rootB, "state", "keeper.json"), JSON.stringify({ pid: peer.pid, hub: null, ready: true }));

  const restarted = [];
  const rb = await reportWatchFailure({
    home: swarmHome, userHome: fakeHome, change: sw.change, boardId: "board-a",
    monotonicMs: 1000, kind: "readiness_timeout", reason: "timed out",
    embeddedKeys: trusted,
    startBoards: async (boards, ver) => { restarted.push({ ids: boards.map(b => b.id), ver }); }
  });
  assert.equal(rb.state, "rolled_back");
  assert.equal(rb.to, "0.1.0");
  assert.equal(path.basename(fs.readlinkSync(path.join(swarmHome, "current"))), "0.1.0");
  let peerAlive = true;
  try { process.kill(peer.pid, 0); } catch { peerAlive = false; }
  assert.equal(peerAlive, false, "peer keeper must have been stopped before symlink swap");
  assert.deepEqual(restarted, [{ ids: ["board-a", "board-b"], ver: "0.1.0" }]);
  assert.ok(fs.existsSync(ver010) && !fs.existsSync(markerFile));
});

test("packCore ships app/telemetry.json so crash reporting works inside packed releases", async t => {
  const { loadTelemetryManifest } = await import("../modules/stats/telemetry-wire.mjs");
  const tmp = makeTemp(t, "swarm-pack-tel-");
  const nodeBin = path.join(tmp, "node");
  fs.writeFileSync(nodeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const packed = packCore({ version: "0.1.0", outDir: path.join(tmp, "out"), nodeBin, archives: false });
  const manifestFile = path.join(packed.treeDir, "app", "telemetry.json");
  assert.ok(fs.existsSync(manifestFile), "app/telemetry.json must be packed into releases");
  const manifest = loadTelemetryManifest(manifestFile);
  assert.ok(manifest.errorCodes.size > 0);
});

test("S4-05 install.sh localizes usage, install output, PATH hint and errors under LANG=zh_CN.UTF-8", t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const { mirror } = buildSignedMirror(tmp, { key, versions: ["0.1.0"] });
  const fakeHome = path.join(tmp, "home");
  fs.mkdirSync(fakeHome, { recursive: true });
  const swarmHome = path.join(fakeHome, ".orbit-swarm");
  const binDir = path.join(fakeHome, ".local/bin");
  const zhEnv = { ...process.env, HOME: fakeHome, LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8", SWARM_LANG: "" };

  const helpOut = execFileSync("sh", [path.join(CODE, "install.sh"), "--help"], { env: zhEnv, encoding: "utf8" });
  assert.match(helpOut, /^用法：install\.sh/);

  assert.throws(() => execFileSync("sh", [path.join(CODE, "install.sh"), "--from", "http://example.invalid"], {
    env: zhEnv, stdio: "pipe", encoding: "utf8"
  }), /orbit-swarm 安装：请使用 HTTPS 地址或本地发布目录/);

  const out = execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--home", swarmHome, "--bin-dir", binDir, "--pubkey", key.pubkey_b64], {
    env: { ...zhEnv, PATH: "/usr/bin:/bin:/opt/homebrew/bin:" + path.dirname(process.execPath) },
    encoding: "utf8"
  });
  assert.match(out, /已安装 Orbit Swarm 0\.1\.0（(?:xz|gz)，SHA-256 已校验）/);
  assert.match(out, /路径：/);
  assert.match(out, /加入 PATH：export PATH=/);
  assert.match(out, /运行：swarm demo（或：swarm）/);
});

test("dispatchProgram update prints plain words in English and Chinese while preserving JSON", async t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const { mirror } = buildSignedMirror(tmp, { key, versions: ["0.1.0", "0.1.1"], withPi: true, targets: CANONICAL_TARGETS });
  const fakeHome = path.join(tmp, "home");
  fs.mkdirSync(fakeHome, { recursive: true });
  const swarmHome = path.join(fakeHome, ".orbit-swarm");
  execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--version", "0.1.0", "--home", swarmHome, "--no-link", "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome, PATH: "/usr/bin:/bin:/opt/homebrew/bin:" + path.dirname(process.execPath) },
    stdio: "pipe"
  });
  const enEnv = { HOME: fakeHome, SWARM_HOME: swarmHome, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", SWARM_LANG: "" };
  const zhEnv = { HOME: fakeHome, SWARM_HOME: swarmHome, LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8", SWARM_LANG: "" };

  const chkEn = await dispatchProgram(["update", "--check", "--from", mirror], { home: swarmHome, userHome: fakeHome, env: enEnv });
  assert.equal(chkEn.json.available, "0.1.1");
  assert.equal(chkEn.text.trim().startsWith("{"), false, "check output must be plain words, not JSON");
  assert.match(chkEn.text, /Orbit Swarm 0\.1\.1 is available \(installed 0\.1\.0, channel stable\)/);
  assert.match(chkEn.text, /Run swarm update to install\./);

  const chkZh = await dispatchProgram(["update", "--check", "--from", mirror], { home: swarmHome, userHome: fakeHome, env: zhEnv });
  assert.match(chkZh.text, /发现新版本 Orbit Swarm 0\.1\.1（当前 0\.1\.0，通道 stable）/);

  const up = await dispatchProgram(["update", "--from", mirror], { home: swarmHome, userHome: fakeHome, env: enEnv });
  assert.equal(up.json.to, "0.1.1");
  assert.equal(up.text.trim().startsWith("{"), false);
  assert.match(up.text, /Updated Orbit Swarm from 0\.1\.0 to 0\.1\.1\./);

  const sameZh = await dispatchProgram(["update", "--from", mirror], { home: swarmHome, userHome: fakeHome, env: zhEnv });
  assert.equal(sameZh.json.unchanged, true);
  assert.match(sameZh.text, /Orbit Swarm 0\.1\.1 已是最新版本。/);

  const backEn = await dispatchProgram(["update", "--back"], { home: swarmHome, userHome: fakeHome, env: enEnv });
  assert.equal(backEn.json.version, "0.1.0");
  assert.match(backEn.text, /Rolled back to Orbit Swarm 0\.1\.0\./);

  const bundleDir = path.join(tmp, "offline");
  const bunZh = await dispatchProgram(["update", "--bundle", bundleDir, "--from", mirror], { home: swarmHome, userHome: fakeHome, env: zhEnv });
  assert.equal(bunZh.json.version, "0.1.1");
  assert.match(bunZh.text, /已导出 Orbit Swarm 0\.1\.1 离线安装包/);
});

test("S140 S141 (#36888): swarm update refuses yanked releases and untrusted key_epoch with exit code 4", t => {
  const tmp = makeTemp(t);
  const key1 = generateKeyPair(), key2 = generateKeyPair();
  const { mirror: yankedMirror } = buildSignedMirror(tmp, {
    key: key1, versions: ["0.1.2"], keyEpoch: 1,
    yanked: [{ version: "0.1.2", why: "critical bug" }]
  });
  const u2 = path.join(tmp, "u2");
  fs.mkdirSync(u2, { recursive: true });
  const { mirror: untrustedMirror } = buildSignedMirror(u2, {
    key: key2, versions: ["0.1.3"], keyEpoch: 2
  });
  const swarmHome = path.join(tmp, "home");
  fs.mkdirSync(path.join(swarmHome, "versions/0.1.0"), { recursive: true });
  fs.mkdirSync(path.join(swarmHome, "state"), { recursive: true });
  fs.symlinkSync("versions/0.1.0", path.join(swarmHome, "current"));
  writeJsonAtomic(path.join(swarmHome, "state/install.json"), {
    form: 1, key_epoch: 1, min_version: "0.1.0", yanked: [], roots: [],
    trusted_keys: [{ epoch: 1, pubkey_b64: key1.pubkey_b64 }]
  });
  const env = { ...process.env, HOME: tmp, SWARM_HOME: swarmHome, SWARM_ROOT: path.join(tmp, "root"), LANG: "en_US.UTF-8", SWARM_LANG: "" };
  const run = (...args) => spawnSync(process.execPath, [path.join(CODE, "bin/swarm"), ...args], { env, encoding: "utf8", timeout: 10000 });

  // S140: yanked target version exits 4 (refusal), not 9 (defect)
  const yPlain = run("update", "--from", yankedMirror, "--to", "0.1.2");
  assert.equal(yPlain.status, 4);
  assert.match(yPlain.stderr, /version 0\.1\.2 is withdrawn: critical bug/);
  const yJson = run("update", "--from", yankedMirror, "--to", "0.1.2", "--json");
  assert.equal(yJson.status, 4);
  assert.deepEqual(JSON.parse(yJson.stderr), { error: "right", status: 403, say: "version 0.1.2 is withdrawn: critical bug" });

  // S141: untrusted key_epoch exits 4 (refusal), not 9 (defect)
  const ePlain = run("update", "--from", untrustedMirror);
  assert.equal(ePlain.status, 4);
  assert.match(ePlain.stderr, /untrusted key_epoch 2/);
  const eJson = run("update", "--from", untrustedMirror, "--json");
  assert.equal(eJson.status, 4);
  const parsed = JSON.parse(eJson.stderr);
  assert.equal(parsed.error, "right");
  assert.equal(parsed.status, 403);
  assert.match(parsed.say, /untrusted key_epoch 2/);
});

test("J7.5 registerRoot persists port, freeze records per-board ports, and startOtherBoards strips inherited SWARM_PORT", async t => {
  const { startOtherBoards } = await import("../core/keep-control.mjs");
  const tmp = makeTemp(t, "j75-port-");
  const home = path.join(tmp, "h");
  const b1 = path.join(tmp, "b1"), b2 = path.join(tmp, "b2"), b3 = path.join(tmp, "b3");
  for (const d of [b1, b2, b3]) fs.mkdirSync(path.join(d, "state"), { recursive: true });

  const key = generateKeyPair();
  const { mirror } = buildSignedMirror(tmp, { key, versions: ["0.1.0", "0.1.1"] });
  execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--version", "0.1.0", "--home", home, "--no-link", "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: tmp, PATH: "/usr/bin:/bin:/opt/homebrew/bin:" + path.dirname(process.execPath) },
    stdio: "pipe"
  });

  // registerRoot saves and updates per-board port in install.json.
  const r1 = registerRoot({ home, root: b1, userHome: tmp, port: 18961 });
  assert.equal(r1.port, 18961);
  assert.equal(registerRoot({ home, root: b1, userHome: tmp, port: 18965 }).port, 18965);
  registerRoot({ home, root: b2, userHome: tmp });
  writeJsonAtomic(path.join(b2, "state", "keeper.json"), { pid: 999999, port: 18966 });

  // updateSwarm freeze resolves port from keeper.json (b2) and install.json (b1) into update.json boards.
  const captured = [];
  const res = await updateSwarm({
    home, userHome: tmp, all: true, from: mirror, to: "0.1.1",
    isBoardRunning: async () => true,
    backup: async ({ root }) => {
      const dir = path.join(root, "state", "backups", "mock");
      fs.mkdirSync(dir, { recursive: true });
      return { ok: true, dir, manifest: { tried: { ok: true } } };
    },
    trial: successfulTrial,
    quiesceBoards: async () => ({ ok: true }),
    startBoards: async boards => { captured.push(...boards.map(b => ({ id: b.id, port: b.port }))); }
  });
  assert.equal(res.ok, true);
  assert.deepEqual(
    captured.sort((a, b) => a.id.localeCompare(b.id)),
    [{ id: "b1", port: 18965 }, { id: "b2", port: 18966 }]
  );

  // startOtherBoards must strip inherited SWARM_PORT so each board receives only its own port (or none).
  const outLog = path.join(tmp, "launched.ndjson");
  const launcherDir = path.join(home, "versions", "0.1.1", "bin");
  fs.mkdirSync(launcherDir, { recursive: true });
  fs.writeFileSync(path.join(launcherDir, "swarm"), `#!/usr/bin/env node
import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(outLog)}, JSON.stringify({
  root: process.env.SWARM_ROOT,
  port: process.env.SWARM_PORT ?? null
}) + "\\n");
`, { mode: 0o755 });

  const prevPort = process.env.SWARM_PORT;
  process.env.SWARM_PORT = "18965";
  t.after(() => { if (prevPort === undefined) delete process.env.SWARM_PORT; else process.env.SWARM_PORT = prevPort; });

  await startOtherBoards(
    [{ id: "b1", path: b1, run: true, port: 18965 }, { id: "b2", path: b2, run: true }, { id: "b3", path: b3, run: true }],
    "0.1.1", home, undefined
  );
  // Wait briefly for the detached probe launchers to write their env records.
  let rows = [];
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(outLog)) {
      rows = fs.readFileSync(outLog, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l));
      if (rows.length === 3) break;
    }
    await new Promise(r => setTimeout(r, 50));
  }
  assert.equal(rows.length, 3);
  const byRoot = Object.fromEntries(rows.map(r => [path.basename(r.root), r.port]));
  assert.deepEqual(byRoot, { b1: "18965", b2: "18966", b3: null });
});
