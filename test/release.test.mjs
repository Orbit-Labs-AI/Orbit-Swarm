import "./home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  advanceTrust, atomicSwapSymlink, buildManifest, checkLicenses, compareSemver, currentTarget,
  DEFAULT_TRUSTED_KEYS, generateKeyPair, negotiateProtocol, parseManifest,
  parseSha256Sums, processLock, PROTOCOL, selectRelease, sha256, signBytes, verifyArchiveBytes,
  verifyIndex, verifyManifestTree, writeJsonAtomic
} from "../core/release.mjs";
import { compressTarGz, extractArchiveSafe, inspectTar, packTar } from "../core/tar.mjs";
import { packCore, packPi } from "../tools/pack.mjs";
import {
  decodeKeychainSecret, DEFAULT_KEYCHAIN_SERVICE, generateKeyPairInKeychain,
  readPrivateKeyFromKeychain, readPublicKeyFromKeychain, signRelease, signReleaseAsync
} from "../tools/sign.mjs";

function makeTemp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-rel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeRepo(dir, version = "0.1.2") {
  const repo = path.join(dir, "repo");
  fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
  fs.mkdirSync(path.join(repo, "core"), { recursive: true });
  fs.mkdirSync(path.join(repo, "web"), { recursive: true });
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "orbit-swarm", version, license: "MIT" }));
  fs.writeFileSync(path.join(repo, "LICENSE"), "MIT License\n");
  fs.writeFileSync(path.join(repo, "README.md"), "# Orbit Swarm\n");
  fs.writeFileSync(path.join(repo, "bin/swarm"), "#!/usr/bin/env node\nconsole.log('swarm ' + process.argv.slice(2).join(' '));\n", { mode: 0o755 });
  fs.writeFileSync(path.join(repo, "core/hub.mjs"), "export const v = 1;\n");
  fs.writeFileSync(path.join(repo, "web/index.html"), "<!doctype html>\n");
  const fakeNode = path.join(dir, "fake-node");
  fs.writeFileSync(fakeNode, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return { repo, fakeNode };
}

test("K9 G3 only the makers' release carries a receiver, and building it again drops that receiver", async t => {
  const dir = makeTemp(t), { repo, fakeNode } = makeFakeRepo(dir);
  for (const file of ["release.mjs", "snapshot.mjs", "tar.mjs"])
    fs.copyFileSync(new URL("../core/" + file, import.meta.url), path.join(repo, "core", file));
  fs.copyFileSync(new URL("../telemetry.json", import.meta.url), path.join(repo, "telemetry.json"));
  const pack = (repoDir, name, official) => packCore({ repoDir, official, nodeBin: fakeNode,
    outDir: path.join(dir, name), version: "0.1.4", archives: false }).treeDir;
  const app = path.join(pack(repo, "official", true), "app");
  const release = await import(path.join(app, "core/release.mjs"));
  assert.equal(release.MAKERS, "https://swarm-team.fhxgs.cc");
  assert.equal(JSON.parse(fs.readFileSync(path.join(app, "package.json"))).version, "0.1.4");
  const rebuilt = path.join(pack(app, "self"), "app");
  assert.equal((await import(path.join(rebuilt, "core/release.mjs"))).MAKERS, null);
  const { loadTelemetryManifest } = await import("../modules/stats/telemetry-wire.mjs");
  for (const dir of [app, rebuilt]) assert.ok(loadTelemetryManifest(path.join(dir, "telemetry.json")).activeCounters.has("fault.crash"));
  assert.equal((await import("../core/release.mjs")).MAKERS, null);
});

test("L3.1 a native system Node cannot stand in for a different target or a self-contained runtime", t => {
  const dir = makeTemp(t), { repo } = makeFakeRepo(dir);
  const other = currentTarget() === "darwin-arm64" ? "linux-x64" : "darwin-arm64";
  const pack = target => packCore({ repoDir: repo, outDir: path.join(dir, "stage"), target, archives: false });
  assert.throws(() => pack(other), /--node/);
  if (String(process.config.variables.node_shared) === "true") assert.throws(() => pack(currentTarget()), /--node/);
});

test("L3.1 reproducible packing produces byte-identical archives and identical MANIFEST hashes across two runs", t => {
  const tmp = makeTemp(t);
  const { repo, fakeNode } = makeFakeRepo(tmp, "0.1.2");
  const outA = path.join(tmp, "build-a");
  const outB = path.join(tmp, "build-b");

  const a = packCore({ repoDir: repo, outDir: outA, version: "0.1.2", target: "darwin-arm64", nodeBin: fakeNode, xz: true });
  const b = packCore({ repoDir: repo, outDir: outB, version: "0.1.2", target: "darwin-arm64", nodeBin: fakeNode, xz: true });

  assert.equal(a.manifest, b.manifest);
  assert.equal(sha256(fs.readFileSync(a.files.gz)), sha256(fs.readFileSync(b.files.gz)));
  assert.equal(sha256(fs.readFileSync(a.files.xz)), sha256(fs.readFileSync(b.files.xz)));

  const parsed = parseManifest(a.manifest);
  assert.equal(parsed.version, "0.1.2");
  assert.equal(parsed.target, "darwin-arm64");
  assert.ok(parsed.files.has("bin/swarm"));
  assert.equal(parsed.files.get("bin/swarm").mode, "0755");
  assert.equal(parsed.files.get("LICENSE").mode, "0644");
});

test("L3.1 release signing key uses macOS keychain via stdin without argv/disk leakage and matches install.sh pin", t => {
  assert.equal(DEFAULT_TRUSTED_KEYS.length, 1);
  assert.equal(DEFAULT_TRUSTED_KEYS[0].epoch, 1);
  const installSh = fs.readFileSync(new URL("../install.sh", import.meta.url), "utf8");
  const pinned = /^RELEASE_KEY="([^"]+)"$/m.exec(installSh)?.[1];
  assert.equal(pinned, DEFAULT_TRUSTED_KEYS[0].pubkey_b64);

  const calls = [], stored = new Map();
  const fakeExec = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, input: opts.input });
    assert.equal(cmd, "security");
    assert.ok(!args.some(a => a.includes("BEGIN PRIVATE KEY")), "private key must never appear in argv");
    if (args[0] === "-i") {
      const m = /^add-generic-password -U -s "([^"]+)" -a "([^"]+)" -X ([0-9a-f]+)\n$/i.exec(opts.input);
      assert.ok(m, "security -i must pass hex password via stdin");
      stored.set(m[1] + "/" + m[2], m[3]);
      return "";
    }
    if (args[0] === "find-generic-password") {
      const svc = args[args.indexOf("-s") + 1], acct = args[args.indexOf("-a") + 1];
      const hex = stored.get(svc + "/" + acct);
      if (!hex) throw Object.assign(new Error("not found"), { code: 44 });
      return hex + "\n"; // macOS security -w returns hex for multiline PEM secrets
    }
    throw new Error("unexpected security call: " + args.join(" "));
  };

  const gen = generateKeyPairInKeychain({ exec: fakeExec });
  assert.equal(gen.service, DEFAULT_KEYCHAIN_SERVICE);
  assert.equal(gen.account, "epoch-1");
  assert.equal(gen.key_epoch, 1);
  assert.equal(gen.private_pem, undefined);
  assert.equal(readPublicKeyFromKeychain({ exec: fakeExec }), gen.pubkey_b64);
  const pem = readPrivateKeyFromKeychain({ exec: fakeExec });
  assert.match(pem, /BEGIN PRIVATE KEY/);
  assert.equal(decodeKeychainSecret(Buffer.from(pem, "utf8").toString("hex")), pem);

  assert.throws(() => generateKeyPairInKeychain({ service: 'bad "svc"', exec: fakeExec }), /invalid keychain service/);
  assert.throws(() => readPrivateKeyFromKeychain({ account: "bad/acct", exec: fakeExec }), /invalid keychain account/);

  // Bundled Node LICENSE is copied into node/LICENSE when present alongside nodeBin
  const tmp = makeTemp(t);
  const { repo } = makeFakeRepo(tmp, "0.1.2");
  const nodeDist = path.join(tmp, "node-dist");
  fs.mkdirSync(path.join(nodeDist, "bin"), { recursive: true });
  fs.writeFileSync(path.join(nodeDist, "bin/node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(nodeDist, "LICENSE"), "Node.js MIT License\n");
  const packed = packCore({ repoDir: repo, outDir: path.join(tmp, "out"), version: "0.1.2", target: "darwin-arm64", nodeBin: path.join(nodeDist, "bin/node"), archives: false });
  const manifest = parseManifest(packed.manifest);
  assert.equal(manifest.files.get("node/LICENSE")?.mode, "0644");
  assert.equal(fs.readFileSync(path.join(packed.treeDir, "node/LICENSE"), "utf8"), "Node.js MIT License\n");
});

test("S143 a native core pack includes the built PTY helper in the manifest, never the C source", t => {
  const tmp = makeTemp(t);
  const { repo, fakeNode } = makeFakeRepo(tmp);
  fs.mkdirSync(path.join(repo, "host"));
  fs.copyFileSync(path.join(import.meta.dirname, "../host/pty.c"), path.join(repo, "host/pty.c"));
  const result = packCore({ repoDir: repo, outDir: tmp, nodeBin: fakeNode, archives: false });
  const { files } = parseManifest(result.manifest);
  assert.equal(files.get("bin/swarm-pty")?.mode, "0755");
  assert.equal(files.has("app/host/pty.c"), false);
  assert.equal(files.get("bin/swarm-pty").sha256, sha256(fs.readFileSync(path.join(result.treeDir, "bin/swarm-pty"))));
});

test("L3.1 check the whole batch against disk before signing any manifest", t => {
  const tmp = makeTemp(t);
  const { repo, fakeNode } = makeFakeRepo(tmp);
  const trees = ["darwin-arm64", "linux-x64"].map(target =>
    packCore({ repoDir: repo, outDir: tmp, target, nodeBin: fakeNode, archives: false }).treeDir);
  fs.appendFileSync(path.join(trees[1], "app/README.md"), "post-build change");
  const key = generateKeyPair();
  assert.throws(() => signRelease({
    coreTrees: trees, outDir: path.join(tmp, "signed"), version: "0.1.2", privateKeyPem: key.private_pem, xz: false, allowPartial: true
  }), /MANIFEST/);
  assert.equal(fs.existsSync(path.join(trees[0], "MANIFEST.sig")), false);
});

test("L3.1 offline signing verifies cleanly and rejects 1-byte tamper, foreign MANIFEST.sig, extra files, and mixed batches", t => {
  const tmp = makeTemp(t);
  const { repo, fakeNode } = makeFakeRepo(tmp, "0.1.2");
  const key1 = generateKeyPair();
  const foreign = generateKeyPair();
  const trusted = [{ epoch: 1, pubkey_b64: key1.pubkey_b64 }];

  const stage = path.join(tmp, "stage");
  const packed = packCore({ repoDir: repo, outDir: stage, version: "0.1.2", target: "darwin-arm64", nodeBin: fakeNode, archives: false });

  // Reject mixed batch
  const stageBad = path.join(tmp, "stage-bad");
  const packedOther = packCore({ repoDir: repo, outDir: stageBad, version: "0.1.3", target: "linux-x64", nodeBin: fakeNode, archives: false });
  assert.throws(() => signRelease({
    coreTrees: [packed.treeDir, packedOther.treeDir],
    outDir: path.join(tmp, "out-bad"),
    privateKeyPem: key1.private_pem,
    version: "0.1.2",
    xz: true,
    allowPartial: true
  }), /mixed release batch/);

  const signedDir = path.join(tmp, "signed");
  const res = signRelease({
    coreTrees: [packed.treeDir],
    outDir: signedDir,
    privateKeyPem: key1.private_pem,
    keyEpoch: 1,
    version: "0.1.2",
    publishedAt: "2026-12-31T05:00:00Z",
    xz: true,
    allowPartial: true
  });

  // Verify index & SHA256SUMS
  const verified = verifyIndex(res.rawIndex, res.indexSig, {}, { embeddedKeys: trusted, now: Date.parse("2026-12-31T06:00:00Z") });
  assert.equal(verified.warnings.length, 0);
  const sums = parseSha256Sums(res.shaSumsText);
  const spec = verified.index.releases["0.1.2"].targets["darwin-arm64"].xz;
  assert.equal(sums.get(spec.file), spec.sha256);

  // Verify archive bytes & extract safely
  const archiveBytes = fs.readFileSync(path.join(signedDir, spec.file));
  const archiveSig = fs.readFileSync(path.join(signedDir, spec.file + ".sig"));
  verifyArchiveBytes(archiveBytes, archiveSig, spec, trusted, 1);

  const extracted = path.join(tmp, "extracted");
  extractArchiveSafe(archiveBytes, "xz", extracted);
  verifyManifestTree(extracted, { trustedKeys: trusted, expectedVersion: "0.1.2", expectedTarget: "darwin-arm64" });

  // 1-byte tamper in archive -> refused
  const tampered = Buffer.from(archiveBytes);
  tampered[tampered.length - 1] ^= 0xff;
  assert.throws(() => verifyArchiveBytes(tampered, archiveSig, spec, trusted, 1), /SHA-256 mismatch/);

  // Missing/wrong archive signature -> refused
  const badSig = signBytes(archiveBytes, foreign.private_pem);
  assert.throws(() => verifyArchiveBytes(archiveBytes, badSig, spec, trusted, 1), /signature verification failed/);

  // Extra untracked file -> refused
  fs.writeFileSync(path.join(extracted, "app/injected.mjs"), "evil");
  assert.throws(() => verifyManifestTree(extracted, { trustedKeys: trusted }), /extra untracked file/);
  fs.rmSync(path.join(extracted, "app/injected.mjs"));

  // Foreign MANIFEST.sig -> refused
  const origSig = fs.readFileSync(path.join(extracted, "MANIFEST.sig"));
  fs.writeFileSync(path.join(extracted, "MANIFEST.sig"), signBytes(fs.readFileSync(path.join(extracted, "MANIFEST")), foreign.private_pem));
  assert.throws(() => verifyManifestTree(extracted, { trustedKeys: trusted }), /invalid MANIFEST\.sig/);
  fs.writeFileSync(path.join(extracted, "MANIFEST.sig"), origSig);
  verifyManifestTree(extracted, { trustedKeys: trusted });
  const sig = path.join(extracted, "MANIFEST.sig");
  const external = path.join(tmp, "signature");
  fs.renameSync(sig, external);
  fs.symlinkSync(external, sig);
  assert.throws(() => verifyManifestTree(extracted, { trustedKeys: trusted }), /MANIFEST.sig/);
});

test("S141 dual-key rotation, replay/downgrade rejection, equal-date digest check, 180-day warning, and withdrawal stop retention", t => {
  const tmp = makeTemp(t);
  const { repo, fakeNode } = makeFakeRepo(tmp, "0.1.0");
  const k1 = generateKeyPair();
  const k2 = generateKeyPair();
  const k3 = generateKeyPair();
  const embedded = [{ epoch: 1, pubkey_b64: k1.pubkey_b64 }];

  // Release 0.1.0 with epoch 1 advertising next_key epoch 2
  const p1 = packCore({ repoDir: repo, outDir: path.join(tmp, "s1"), version: "0.1.0", target: "darwin-arm64", nodeBin: fakeNode, archives: false });
  const r1 = signRelease({
    coreTrees: [p1.treeDir], outDir: path.join(tmp, "o1"),
    privateKeyPem: k1.private_pem, keyEpoch: 1, version: "0.1.0", minVersion: "0.1.0",
    publishedAt: "2026-10-01T00:00:00Z",
    nextKey: { epoch: 2, pubkey_b64: k2.pubkey_b64, valid_from: "2026-11-01T00:00:00Z" },
    yanked: [{ version: "0.0.9", why: "critical bug", stop: true }],
    xz: false, allowPartial: true
  });
  const v1 = verifyIndex(r1.rawIndex, r1.indexSig, {}, { embeddedKeys: embedded, now: Date.parse("2026-12-01T00:00:00Z") });
  let trust = advanceTrust({}, v1);
  assert.equal(trust.key_epoch, 1);
  assert.equal(trust.trusted_keys.length, 1);

  // Release 0.1.2 signed by rotated epoch 2 key succeeds once valid_from passed
  const p2 = packCore({ repoDir: repo, outDir: path.join(tmp, "s2"), version: "0.1.2", target: "darwin-arm64", keyEpoch: 2, nodeBin: fakeNode, archives: false });
  const r2 = signRelease({
    coreTrees: [p2.treeDir], outDir: path.join(tmp, "o2"),
    privateKeyPem: k2.private_pem, keyEpoch: 2, version: "0.1.2", minVersion: "0.1.1",
    publishedAt: "2026-12-01T00:00:00Z",
    // Attempt to weaken stop:true to stop:false on 0.0.9 must NOT weaken local stop
    yanked: [{ version: "0.0.9", why: "downgraded reason", stop: false }, { version: "0.1.1", why: "regressed", stop: false }],
    xz: false, allowPartial: true
  });
  const v2 = verifyIndex(r2.rawIndex, r2.indexSig, trust, { embeddedKeys: embedded, now: Date.parse("2026-12-15T00:00:00Z") });
  trust = advanceTrust(trust, v2);
  assert.equal(trust.key_epoch, 2);
  assert.equal(trust.yanked.find(y => y.version === "0.0.9").stop, true);

  // Replayed older index -> rejected
  assert.throws(() => verifyIndex(r1.rawIndex, r1.indexSig, trust, { embeddedKeys: embedded, now: Date.parse("2026-12-15T00:00:00Z") }), /decreased|replay/);

  // Equal published_at with different digest -> rejected
  const r2Alt = signRelease({
    coreTrees: [p2.treeDir], outDir: path.join(tmp, "o2-alt"),
    privateKeyPem: k2.private_pem, keyEpoch: 2, version: "0.1.2", minVersion: "0.1.1",
    publishedAt: "2026-12-01T00:00:00Z", notesUrl: "https://example.invalid/alt", xz: false, allowPartial: true
  });
  assert.throws(() => verifyIndex(r2Alt.rawIndex, r2Alt.indexSig, trust, { embeddedKeys: embedded, now: Date.parse("2026-12-15T00:00:00Z") }), /equal published_at/);

  // Untrusted epoch 3 -> rejected with intermediate release instruction
  const p3 = packCore({ repoDir: repo, outDir: path.join(tmp, "s3"), version: "0.1.3", target: "darwin-arm64", keyEpoch: 3, nodeBin: fakeNode, archives: false });
  const r3 = signRelease({
    coreTrees: [p3.treeDir], outDir: path.join(tmp, "o3"),
    privateKeyPem: k3.private_pem, keyEpoch: 3, version: "0.1.3", minVersion: "0.1.1",
    publishedAt: "2026-12-20T00:00:00Z", xz: false, allowPartial: true
  });
  assert.throws(() => verifyIndex(r3.rawIndex, r3.indexSig, trust, { embeddedKeys: embedded, now: Date.parse("2026-12-25T00:00:00Z") }), /intermediate release/);

  // Stale index (> 180 days) emits anti-freeze warning
  const vStale = verifyIndex(r2.rawIndex, r2.indexSig, trust, { embeddedKeys: embedded, now: Date.parse("2027-07-01T00:00:00Z") });
  assert.match(vStale.warnings[0], /180 days/);

  // Selection refuses withdrawn version, allows upgrading away from a withdrawn current version
  assert.throws(() => selectRelease(v2.index, trust, { to: "0.1.1", target: "darwin-arm64" }), /not found|withdrawn/);
  const rWithYanked = {
    ...v2.index,
    releases: { ...v2.index.releases, "0.1.1": v2.index.releases["0.1.2"] }
  };
  assert.throws(() => selectRelease(rWithYanked, trust, { to: "0.1.1", target: "darwin-arm64" }), /withdrawn/);
  const upAway = selectRelease(rWithYanked, trust, { currentVersion: "0.1.1", target: "darwin-arm64" });
  assert.equal(upAway.version, "0.1.2");

  // signRelease with previousIndex preserves prior min_version floor and merged yanked list
  const r2Next = signRelease({
    coreTrees: [p2.treeDir], outDir: path.join(tmp, "o2-next"),
    privateKeyPem: k2.private_pem, keyEpoch: 2, version: "0.1.2", minVersion: "0.1.0",
    publishedAt: "2026-12-02T00:00:00Z", previousIndex: r2.index, xz: false, allowPartial: true
  });
  assert.equal(r2Next.index.min_version, "0.1.1");
  assert.equal(r2Next.index.yanked.some(y => y.version === "0.0.9"), true);
});

test("tar archive inspector rejects traversal, absolute paths, duplicate names, devices, and escaping symlinks before writing", t => {
  const tmp = makeTemp(t);
  const makeRawHeader = (name, typeflag, linkname = "") => {
    const h = Buffer.alloc(512);
    h.write(name, 0, "utf8");
    h.write("0000644\0", 100, "ascii");
    h.write("0000000\0", 108, "ascii");
    h.write("0000000\0", 116, "ascii");
    h.write("00000000000\0", 124, "ascii");
    h.write("00000000000\0", 136, "ascii");
    h.fill(0x20, 148, 156);
    h.write(typeflag, 156, 1, "ascii");
    if (linkname) h.write(linkname, 157, "utf8");
    h.write("ustar\x0000", 257, "ascii");
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += h[i];
    h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
    return Buffer.concat([h, Buffer.alloc(1024)]);
  };

  assert.throws(() => inspectTar(makeRawHeader("/etc/passwd", "0")), /unsafe archive path/);
  assert.throws(() => inspectTar(makeRawHeader("../escape.txt", "0")), /unsafe archive path/);
  assert.throws(() => inspectTar(makeRawHeader("dev/null", "3")), /special device/);
  assert.throws(() => inspectTar(makeRawHeader("app/link", "2", "../../etc/passwd")), /escapes root/);
  assert.throws(() => inspectTar(makeRawHeader("app/hard", "1", "app/other")), /hard link/);

  // Duplicate names rejected
  const h1 = makeRawHeader("a.txt", "0").subarray(0, 512);
  const dupTar = Buffer.concat([h1, h1, Buffer.alloc(1024)]);
  assert.throws(() => inspectTar(dupTar), /duplicate entry/);

  // Long path (>100 chars) round-trips cleanly via PAX
  const longPath = "app/" + "segment-".repeat(15) + "file.mjs";
  const gz = compressTarGz(packTar([{ path: longPath, mode: 0o644, data: Buffer.from("ok\n") }]));
  const dst = path.join(tmp, "pax-out");
  extractArchiveSafe(gz, "gz", dst);
  assert.equal(fs.readFileSync(path.join(dst, longPath), "utf8"), "ok\n");
});

test("processLock serializes same-process and cross-process access on an empty file and releases cleanly on exit", t => {
  const tmp = makeTemp(t);
  const lockFile = path.join(tmp, "state/update.lock");
  const unlock = processLock(lockFile);
  assert.equal(typeof unlock, "function");
  assert.equal(processLock(lockFile), null);

  // Cross-process contention sees null
  const out = execFileSync(process.execPath, ["--input-type=module", "-e",
    `import { processLock } from ${JSON.stringify(path.resolve("core/release.mjs"))}; console.log(processLock(${JSON.stringify(lockFile)}) === null ? "BUSY" : "LOCKED");`
  ], { encoding: "utf8" }).trim();
  assert.equal(out, "BUSY");

  unlock();
  assert.equal(fs.statSync(lockFile).size, 0);
  const unlock2 = processLock(lockFile);
  assert.equal(typeof unlock2, "function");
  unlock2();

  // Atomic JSON & symlink swap
  const cfg = path.join(tmp, "state/install.json");
  writeJsonAtomic(cfg, { form: 1, channel: "stable" });
  assert.equal(fs.statSync(cfg).mode & 0o777, 0o600);
  const link = path.join(tmp, "current");
  atomicSwapSymlink(link, "versions/0.1.0");
  assert.equal(fs.readlinkSync(link), "versions/0.1.0");
  atomicSwapSymlink(link, "versions/0.1.2");
  assert.equal(fs.readlinkSync(link), "versions/0.1.2");
});

test("SPDX licence gate allows MIT/Apache/BSD/ISC and aborts on GPL/AGPL/SSPL or missing licence", t => {
  assert.equal(checkLicenses([
    { name: "@earendil-works/pi-coding-agent", version: "1.12.0", license: "MIT" },
    { name: "dep-a", version: "1.0.0", license: "Apache-2.0 OR MIT" },
    { name: "dep-b", version: "2.1.0", license: "BSD-3-Clause" }
  ]).ok, true);

  for (const bad of ["GPL-3.0-only", "AGPL-3.0", "SSPL-1.0", "LGPL-2.1", "", "UNLICENSED"]) {
    assert.throws(() => checkLicenses([{ name: "bad-pkg", version: "1.0.0", license: bad }]), /licence gate failed/);
  }

  // packPi includes node_modules runtime files in MANIFEST and enforces licence gate + external outDir
  const tmp = makeTemp(t);
  const piSrc = path.join(tmp, "pi-src");
  fs.mkdirSync(path.join(piSrc, "node_modules/good-pkg"), { recursive: true });
  fs.writeFileSync(path.join(piSrc, "node_modules/good-pkg/package.json"), JSON.stringify({ name: "good-pkg", version: "1.0.0", license: "MIT" }));
  fs.writeFileSync(path.join(piSrc, "node_modules/good-pkg/index.js"), "export default 23;\n");
  assert.throws(() => packPi({ piSourceDir: piSrc, outDir: path.join(piSrc, "dist"), piVersion: "1.12.0", target: "darwin-arm64", xz: false }), /outside piSourceDir/);
  const piPacked = packPi({ piSourceDir: piSrc, outDir: path.join(tmp, "pi-out"), piVersion: "1.12.0", target: "darwin-arm64", xz: false });
  assert.ok(fs.existsSync(path.join(piPacked.treeDir, "NOTICE")));
  assert.ok(parseManifest(piPacked.manifest).files.has("node_modules/good-pkg/index.js"));
  assert.equal(fs.readFileSync(path.join(piPacked.treeDir, "node_modules/good-pkg/index.js"), "utf8"), "export default 23;\n");
  fs.mkdirSync(path.join(piSrc, "node_modules/gpl-pkg"), { recursive: true });
  fs.writeFileSync(path.join(piSrc, "node_modules/gpl-pkg/package.json"), JSON.stringify({ name: "gpl-pkg", version: "1.0.0", license: "AGPL-3.0" }));
  assert.throws(() => packPi({ piSourceDir: piSrc, outDir: path.join(tmp, "pi-out2"), piVersion: "1.12.0", target: "darwin-arm64", xz: false }), /licence gate failed/);
});

test("S36 protocol range negotiation picks highest common minor and rejects major or disjoint mismatch with HTTP 426 / exit 8", () => {
  assert.deepEqual(negotiateProtocol(PROTOCOL, { major: 1, min: 1, max: 1 }), { ok: true, major: 1, minor: 1 });
  assert.deepEqual(negotiateProtocol({ major: 1, min: 1, max: 2 }, { major: 1, min: 0, max: 1 }), { ok: true, major: 1, minor: 1 });
  assert.deepEqual(negotiateProtocol({ major: 1, min: 1, max: 3 }, { major: 1, min: 2, max: 4 }), { ok: true, major: 1, minor: 3 });

  const majorDiff = negotiateProtocol({ major: 2, min: 0, max: 0 }, { major: 1, min: 1, max: 1 });
  assert.equal(majorDiff.ok, false);
  assert.equal(majorDiff.status, 426);
  assert.equal(majorDiff.exitCode, 8);
  assert.equal(majorDiff.upgrade, "client");

  const disjoint = negotiateProtocol({ major: 1, min: 1, max: 1 }, { major: 1, min: 2, max: 3 });
  assert.equal(disjoint.ok, false);
  assert.equal(disjoint.status, 426);
  assert.equal(disjoint.exitCode, 8);
  assert.equal(disjoint.upgrade, "server");


  // Fixed-seed randomized checks for semver total order and protocol negotiation symmetry
  let seed = 0x5eed1234;
  const rand = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  for (let i = 0; i < 120; i++) {
    const a = `${rand(4)}.${rand(5)}.${rand(5)}${rand(3) === 0 ? `-beta.${rand(4)}` : ""}`;
    const b = `${rand(4)}.${rand(5)}.${rand(5)}${rand(3) === 0 ? `-beta.${rand(4)}` : ""}`;
    assert.equal(compareSemver(a, b), -compareSemver(b, a));
    assert.equal(compareSemver(a, a), 0);

    const sMin = rand(5), sMax = sMin + rand(4);
    const cMin = rand(5), cMax = cMin + rand(4);
    const sMaj = 1 + rand(2), cMaj = 1 + rand(2);
    const res = negotiateProtocol({ major: sMaj, min: sMin, max: sMax }, { major: cMaj, min: cMin, max: cMax });
    const overlap = sMaj === cMaj && Math.max(sMin, cMin) <= Math.min(sMax, cMax);
    assert.equal(res.ok, overlap);
    if (overlap) assert.equal(res.minor, Math.min(sMax, cMax));
    else { assert.equal(res.status, 426); assert.equal(res.exitCode, 8); }
  }
});

test("release workflow builds all four targets twice, keeps signing keys out of CI, and uploads only to a draft release", () => {
  const workflowPath = path.resolve(import.meta.dirname, "../.github/workflows/release.yml");
  const yml = fs.readFileSync(workflowPath, "utf8");
  for (const target of ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"]) {
    assert.match(yml, new RegExp(target), "missing target " + target);
  }
  assert.match(yml, /dist-a[\s\S]*dist-b/, "must build twice for reproducibility");
  assert.match(yml, /cmp .*dist-a.*dist-b/, "must compare both builds byte-for-byte");
  assert.match(yml, /gh release create .*--draft/, "must upload as a GitHub draft release");
  assert.doesNotMatch(yml, /--draft=false|draft:\s*false|gh release publish|gh release edit[^\n]*--draft=false/i, "must never auto-publish");
  assert.doesNotMatch(yml, /SWARM_RELEASE_KEY|RELEASE_PRIVATE_KEY|SIGNING_KEY|secrets\./i, "must never pass signing secrets into CI");
  assert.doesNotMatch(yml, /^\s*node tools\/sign\.mjs/m, "CI must never run tools/sign.mjs");
  const uses = [...yml.matchAll(/uses:\s*([^\s#]+)/g)].map(m => m[1]);
  assert.ok(uses.length >= 4);
  for (const ref of uses) {
    assert.match(ref, /@[0-9a-f]{40}$/, "action must be pinned by 40-char commit SHA: " + ref);
  }
});

test("signReleaseAsync produces byte-identical archives, signatures, SHA256SUMS, and index across targets and pack --no-archives skips archives", async t => {
  const tmp = makeTemp(t);
  const { repo, fakeNode } = makeFakeRepo(tmp, "0.1.1-rc.1");
  const key = generateKeyPair();
  const built = "2026-12-31T16:00:00Z";
  const stageSync = path.join(tmp, "stage-sync");
  const stageAsync = path.join(tmp, "stage-async");
  const outSync = path.join(tmp, "out-sync");
  const outAsync = path.join(tmp, "out-async");

  const targets = ["darwin-arm64", "linux-arm64"];
  const syncTrees = targets.map(target => packCore({ repoDir: repo, outDir: stageSync, version: "0.1.1-rc.1", target, built, nodeBin: fakeNode, archives: false }).treeDir);
  const asyncTrees = targets.map(target => {
    execFileSync(process.execPath, [
      path.resolve(import.meta.dirname, "../tools/pack.mjs"),
      "--repo", repo, "--out", stageAsync, "--version", "0.1.1-rc.1",
      "--target", target, "--built", built, "--node", fakeNode, "--no-archives"
    ], { stdio: "pipe" });
    return path.join(stageAsync, `orbit-swarm-0.1.1-rc.1-${target}`);
  });
  assert.equal(fs.readdirSync(stageAsync).some(f => f.endsWith(".tar.gz") || f.endsWith(".tar.xz")), false, "--no-archives must not create tarballs");

  const syncRes = signRelease({
    coreTrees: syncTrees, outDir: outSync, privateKeyPem: key.private_pem,
    keyEpoch: 1, version: "0.1.1-rc.1", minVersion: "0.1.0", channel: "beta",
    publishedAt: built, xz: true, allowPartial: true
  });
  const asyncRes = await signReleaseAsync({
    coreTrees: asyncTrees, outDir: outAsync, privateKeyPem: key.private_pem,
    keyEpoch: 1, version: "0.1.1-rc.1", minVersion: "0.1.0", channel: "beta",
    publishedAt: built, xz: true, jobs: 2, allowPartial: true
  });

  assert.deepEqual(fs.readdirSync(outAsync).sort(), fs.readdirSync(outSync).sort());
  for (const name of fs.readdirSync(outSync)) {
    assert.deepEqual(fs.readFileSync(path.join(outAsync, name)), fs.readFileSync(path.join(outSync, name)), `mismatch for ${name}`);
  }
  assert.equal(asyncRes.shaSumsText, syncRes.shaSumsText);
});
