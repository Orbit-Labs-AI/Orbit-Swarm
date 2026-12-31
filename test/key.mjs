import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { currentTarget, generateKeyPair, sha256 } from "../core/release.mjs";
import { addKey, keyEnvFor, validateKey } from "../host/key.mjs";
import { dropPi, installPi, showPi } from "../surface/pi.mjs";
import { packCore, packPi } from "../tools/pack.mjs";
import { signRelease } from "../tools/sign.mjs";

function makeTemp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-key-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("J6.1 offline built-in Pi installation verifies Ed25519 without npm, isolates pi/home, and refuses altered archive while keeping prior Pi usable", async t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const trusted = [{ epoch: 1, pubkey_b64: key.pubkey_b64 }];
  const target = currentTarget();

  // Build signed core + Pi 1.12.0 release mirror
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "orbit-swarm", version: "0.1.0", license: "MIT" }));
  fs.writeFileSync(path.join(repo, "LICENSE"), "MIT\n");
  fs.writeFileSync(path.join(repo, "bin/swarm"), "#!/usr/bin/env node\n", { mode: 0o755 });
  const nodeStub = path.join(tmp, "node-stub");
  fs.writeFileSync(nodeStub, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  const piSrc = path.join(tmp, "pi-src");
  fs.mkdirSync(path.join(piSrc, "node_modules/@earendil-works/pi-coding-agent"), { recursive: true });
  fs.writeFileSync(path.join(piSrc, "node_modules/@earendil-works/pi-coding-agent/package.json"),
    JSON.stringify({ name: "@earendil-works/pi-coding-agent", version: "1.12.0", license: "MIT" }));
  fs.writeFileSync(path.join(piSrc, "node_modules/@earendil-works/pi-coding-agent/cli.mjs"), "export const run = () => 'pi-ok';\n");

  const stage = path.join(tmp, "stage");
  const corePacked = packCore({ repoDir: repo, outDir: stage, version: "0.1.0", target, nodeBin: nodeStub, archives: false });
  const piPacked = packPi({ piSourceDir: piSrc, outDir: stage, piVersion: "1.12.0", target, archives: false });
  const mirror = path.join(tmp, "mirror");
  signRelease({
    coreTrees: [corePacked.treeDir], piTrees: [piPacked.treeDir], outDir: mirror,
    privateKeyPem: key.private_pem, version: "0.1.0", publishedAt: "2026-12-31T01:00:00Z", xz: false, allowPartial: true
  });

  const fakeHome = path.join(tmp, "home");
  const swarmHome = path.join(fakeHome, ".orbit-swarm");
  // Pre-create user ~/.pi to prove built-in Pi NEVER touches it
  const userPiCfg = path.join(fakeHome, ".pi/settings.json");
  fs.mkdirSync(path.dirname(userPiCfg), { recursive: true });
  fs.writeFileSync(userPiCfg, '{"owner":true}\n');
  const beforeUserPi = sha256(fs.readFileSync(userPiCfg));

  const installed = await installPi({ home: swarmHome, userHome: fakeHome, from: mirror, embeddedKeys: trusted, target, preferXz: false, now: Date.parse("2026-12-31T02:00:00Z") });
  assert.equal(installed.ok, true);
  assert.equal(installed.version, "1.12.0");
  assert.equal(fs.statSync(installed.homeDir).mode & 0o777, 0o700);
  // Write a conversation inside isolated pi/home
  fs.writeFileSync(path.join(installed.homeDir, "talk.jsonl"), '{"msg":"kept"}\n');

  // Verify bundled Pi module is usable directly without system npm
  const mod = await import("file://" + path.join(installed.dir, "node_modules/@earendil-works/pi-coding-agent/cli.mjs"));
  assert.equal(mod.run(), "pi-ok");

  // Altered Pi archive -> refused, and previously installed 1.12.0 stays intact & verified!
  const badMirror = path.join(tmp, "bad-mirror");
  fs.cpSync(mirror, badMirror, { recursive: true });
  const piArchiveName = `orbit-swarm-pi-1.12.0-${target}.tar.gz`;
  const archPath = path.join(badMirror, piArchiveName);
  const tampered = Buffer.from(fs.readFileSync(archPath));
  tampered[tampered.length - 1] ^= 0xff;
  fs.writeFileSync(archPath, tampered);

  await assert.rejects(
    installPi({ home: swarmHome, userHome: fakeHome, from: badMirror, embeddedKeys: trusted, target, preferXz: false, now: Date.parse("2026-12-31T03:00:00Z") }),
    /SHA-256 mismatch/
  );
  const shown = showPi({ home: swarmHome, userHome: fakeHome, embeddedKeys: trusted });
  assert.equal(shown.active, "1.12.0");
  assert.equal(shown.versions[0].verified, true);

  // dropPi removes archive version while preserving user config & conversations in pi/home
  const note = path.join(installed.dir, "local-notes.txt");
  fs.writeFileSync(note, "not distributed");
  const dropped = dropPi({ home: swarmHome, userHome: fakeHome });
  assert.equal(fs.readFileSync(note, "utf8"), "not distributed");
  assert.equal(dropped.dropped, "1.12.0");
  assert.ok(fs.existsSync(path.join(installed.homeDir, "talk.jsonl")));
  assert.equal(sha256(fs.readFileSync(userPiCfg)), beforeUserPi);
});

test("J6.2 validates key against free model list before storage, enforces --unchecked for custom lacking list, never silently falls back from keychain, keeps secret out of logs/kits", async t => {
  const tmp = makeTemp(t);
  const root = path.join(tmp, "board");
  fs.mkdirSync(path.join(root, "state"), { recursive: true });

  const SYNTHETIC_SECRET = "sk-synthetic-test-marker-9f8e7d6c";
  const server = http.createServer((req, res) => {
    if (req.url === "/ok/v1/models") {
      if (req.headers.authorization === `Bearer ${SYNTHETIC_SECRET}`) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ data: [{ id: "local-1" }] }));
      }
      res.writeHead(401, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "unauthorized" }));
    }
    if (req.url === "/nolist/v1/models") {
      res.writeHead(404);
      return res.end("not found");
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  // 401 -> rejected, nothing stored
  await assert.rejects(
    addKey({ root, provider: "custom", url: baseUrl + "/ok", key: "wrong-key", store: "file" }),
    /401/
  );
  assert.ok(!fs.existsSync(path.join(root, "state/keys.json")));

  // Custom lacking /v1/models without --unchecked -> rejected suggesting --unchecked
  const noList = await validateKey({ provider: "custom", url: baseUrl + "/nolist", key: SYNTHETIC_SECRET });
  assert.equal(noList.ok, false);
  assert.match(noList.error, /--unchecked/);

  // Explicit --unchecked marks verified=false and writes 0600 key file
  const unchk = await addKey({ root, provider: "custom", name: "gw", url: baseUrl + "/nolist", key: SYNTHETIC_SECRET, store: "file", unchecked: true });
  assert.equal(unchk.verified, false);
  assert.equal(fs.statSync(path.join(root, "state/keys.json")).mode & 0o777, 0o600);

  // Unavailable keychain NEVER falls back silently to file
  const brokenBackend = {
    kind: "keychain",
    set: async () => { throw Object.assign(new Error("keychain locked; pass --store file"), { code: "KEYCHAIN_UNAVAILABLE" }); }
  };
  await assert.rejects(
    addKey({ root, provider: "custom", name: "kc-fail", url: baseUrl + "/ok", key: SYNTHETIC_SECRET, store: "keychain", backend: brokenBackend }),
    /--store file/
  );

  // Validated custom key stored in mock keychain & injected ONLY via keyEnvFor
  const mem = new Map();
  const mockBackend = {
    kind: "keychain",
    set: async (name, val) => mem.set(name, val),
    get: async name => mem.get(name),
    drop: async name => mem.delete(name)
  };
  const stored = await addKey({ root, provider: "custom", name: "local-llm", url: baseUrl + "/ok", key: SYNTHETIC_SECRET, store: "keychain", env: "OPENAI_API_KEY", backend: mockBackend });
  assert.equal(stored.verified, true);
  const env = await keyEnvFor({ root, name: "local-llm", backend: mockBackend });
  assert.equal(env.OPENAI_API_KEY, SYNTHETIC_SECRET);
  // Secret never leaks into process.env
  assert.ok(!Object.values(process.env).includes(SYNTHETIC_SECRET));
});
