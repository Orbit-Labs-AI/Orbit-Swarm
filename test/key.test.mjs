import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { testOwnerEnv } from "./cleanup.mjs";
import { errorBody, exitCode, isProblem } from "../core/answer.mjs";
import { zhError } from "../surface/zh.mjs";
import {
  addKey,
  dropKey,
  fileKeyStore,
  getKey,
  keyEnvFor,
  keyExpiryState,
  linuxSecretService,
  listKeys,
  macosKeychain,
  readSecretFromStream,
  removeBoardKeys,
  jsonMetaStore,
  validateKey,
  validateValue
} from "../host/key.mjs";
import { ask, selectAskAdapter } from "../harness/ask.mjs";

test("S119 a multiline value is rejected as a caller error before any store sees it", () => {
  assert.throws(() => validateValue("line one\nline two"), error => error.code === "usage" && /SSH agent/.test(error.message));
});

test("J6.1 blank values and control characters are usage errors before storage or network validation", async t => {
  const dir = makeTempDir(t);
  const backend = memoryKeychain();
  let fetched = 0;
  const spyFetch = async () => { fetched++; return { ok: true, status: 200, headers: new Headers() }; };
  for (const bad of ["", "   \n", "\t\n", "sk-\x01bad", "sk-\x07bell", "sk-\x1besc", "sk-\x7fdel", "a\rb"]) {
    assert.throws(() => validateValue(bad), { error: "usage", status: 400 });
    await assert.rejects(
      addKey({ provider: "jev", name: "k", value: bad, unchecked: true, stateDir: dir, backend, fetchImpl: spyFetch }),
      { error: "usage", status: 400 }
    );
    await assert.rejects(
      addKey({ provider: "openai", name: "k", value: bad, stateDir: dir, backend, fetchImpl: spyFetch }),
      { error: "usage", status: 400 }
    );
  }
  assert.equal(fetched, 0);
  assert.equal(listKeys({ stateDir: dir }).length, 0);
});

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-key-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function memoryKeychain() {
  const map = new Map();
  return {
    kind: "keychain",
    async set(k, v) { map.set(k, v); },
    async get(k) { return map.get(k); },
    async drop(k) { return map.delete(k); }
  };
}

test("J6.2 validate before storage: 401 refused without storing, valid key stored, marker absent from metadata/list", async t => {
  const dir = makeTempDir(t);
  const file = path.join(dir, "keys-meta.json");
  const meta = jsonMetaStore(file);
  const backend = memoryKeychain();
  const marker = "sk-synthetic-marker-9f8e7d6c";

  const seenUrls = [];
  const failFetch = async (url, init) => {
    seenUrls.push({ url, headers: init.headers });
    return { ok: false, status: 401, headers: new Headers() };
  };
  await assert.rejects(
    addKey({ provider: "anthropic", name: "work", value: marker, metadataStore: meta, backend, fetchImpl: failFetch }),
    { error: "auth", status: 401, message: /the provider refused this key \(401\); nothing was stored/ }
  );
  assert.equal(await getKey("work", { metadataStore: meta, backend }), undefined);
  assert.equal(listKeys({ metadataStore: meta }).length, 0);

  const okFetch = async (url, init) => {
    assert.equal(url, "https://api.anthropic.com/v1/models");
    assert.equal(init.headers["x-api-key"], marker);
    return { ok: true, status: 200, headers: new Headers() };
  };
  const added = await addKey({ provider: "anthropic", name: "work", value: marker, now: 1000, metadataStore: meta, backend, fetchImpl: okFetch });
  assert.equal(added.name, "work");
  assert.equal(added.checked, 1000);
  assert.equal(added.service, false);
  assert.equal(JSON.stringify(added).includes(marker), false);

  const listed = listKeys({ metadataStore: meta, now: 5000 });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].ageMs, 4000);
  assert.equal(JSON.stringify(listed).includes(marker), false);

  assert.equal(fs.readFileSync(file, "utf8").includes(marker), false);
  assert.equal(await getKey("work", { metadataStore: meta, backend }), marker);

  const dropped = await dropKey("work", { metadataStore: meta, backend });
  assert.equal(dropped.removed, true);
  assert.equal(await getKey("work", { metadataStore: meta, backend }), undefined);
});

test("J6.2 custom service lacking /v1/models requires explicit --unchecked, standard provider cannot skip", async t => {
  const dir = makeTempDir(t);
  const backend = memoryKeychain();
  const marker = "jev-secret-value-42";
  const missingEndpoint = async () => ({ ok: false, status: 404, headers: new Headers() });

  await assert.rejects(
    addKey({ provider: "jev", name: "jev", url: "https://jev.example.test", value: marker, stateDir: dir, backend, fetchImpl: missingEndpoint }),
    { error: "usage", status: 400, message: /--unchecked/ }
  );
  await assert.rejects(
    addKey({ provider: "openai", name: "oai", value: marker, unchecked: true, stateDir: dir, backend, fetchImpl: missingEndpoint }),
    { error: "usage", status: 400, message: /only for custom services/ }
  );
  const stored = await addKey({
    provider: "jev",
    name: "jev",
    url: "https://jev.example.test",
    value: marker,
    unchecked: true,
    stateDir: dir,
    backend,
    fetchImpl: missingEndpoint
  });
  assert.equal(stored.checked, null);
  assert.equal(stored.service, true);
  assert.equal(await getKey("jev", { stateDir: dir, backend }), marker);
});

test("J6.2 interrupted file writes cannot collide with the next key or metadata update", async t => {
  const dir = makeTempDir(t);
  t.mock.method(Date, "now", () => 123);
  for (const name of ["keys.json", "keys-meta.json"]) {
    const file = path.join(dir, name);
    fs.writeFileSync(file + ".tmp." + process.pid + ".123", "left by a previous write");
  }
  const keys = fileKeyStore(path.join(dir, "keys.json")), meta = jsonMetaStore(path.join(dir, "keys-meta.json"));
  await keys.set("sample", "test");
  meta.put({ name: "sample", checked: 123 });
  assert.equal(await keys.get("sample"), "test");
  assert.equal(meta.get("sample").checked, 123);
});

test("J6.2 unavailable keychain never falls back silently; explicit --store file uses mode 0600", async t => {
  const dir = makeTempDir(t);
  const marker = "sk-file-mode-test-77";
  const lockedRun = async () => {
    const err = new Error("User interaction is not allowed (keychain locked)");
    throw err;
  };
  const kc = macosKeychain(lockedRun);
  await assert.rejects(
    addKey({
      provider: "jev",
      name: "svc",
      value: marker,
      unchecked: true,
      store: "keychain",
      stateDir: dir,
      backend: kc
    }),
    /the system's keychain is locked or missing; add --store file/
  );
  assert.equal(fs.existsSync(path.join(dir, "keys.json")), false);

  const fileStore = fileKeyStore(path.join(dir, "keys.json"));
  await addKey({
    provider: "jev",
    name: "svc",
    value: marker,
    unchecked: true,
    store: "file",
    stateDir: dir,
    backend: fileStore
  });
  const mode = fs.statSync(path.join(dir, "keys.json")).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.equal(await getKey("svc", { stateDir: dir, backend: fileStore }), marker);

  // Overly permissive key file is rejected as a clean state refusal (HTTP 409 / CLI exit 5), never broken exit 9.
  fs.chmodSync(path.join(dir, "keys.json"), 0o644);
  for (const op of [() => fileStore.get("svc"), () => fileStore.set("svc", marker), () => fileStore.drop("svc")]) {
    await assert.rejects(op, err => {
      assert.equal(isProblem(err), true);
      assert.equal(err.error, "state");
      assert.equal(err.status, 409);
      assert.equal(exitCode(errorBody(err)), 5);
      assert.match(err.message, /permissions are too open/);
      assert.deepEqual(err.next, ["swarm doctor --install --fix"]);
      assert.match(zhError(errorBody(err)), /0600/);
      return true;
    });
  }
});

test("J6.2 keychain backends pass secrets strictly on stdin, never in argv", async () => {
  const calls = [];
  const spy = async (cmd, args, opts) => {
    calls.push({ cmd, args, input: opts?.input });
    return { out: "", err: "" };
  };
  const secret = "sk-never-in-argv-secret";
  await macosKeychain(spy).set("work", secret);
  await linuxSecretService(spy).set("work", secret);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.args.join(" ").includes(secret), false);
    assert.ok(call.input && call.input.length > 0);
  }
  assert.equal(await readSecretFromStream(Readable.from([secret + "\n"])), secret);

  const missingLogin = async () => {
    const err = new Error('secret-tool: Object does not exist at path "/org/freedesktop/secrets/collection/login"');
    err.code = 1;
    throw err;
  };
  await assert.rejects(linuxSecretService(missingLogin).set("work", secret), err => err.code === "KEYCHAIN_UNAVAILABLE");
});

test("S37 key expiry warns at 3 days and stops scheduling within 1 hour", () => {
  const now = 1_700_000_000_000;
  assert.deepEqual(keyExpiryState({ until: null }, now).usable, true);
  assert.deepEqual(keyExpiryState({ until: now + 5 * 86400_000 }, now), { status: "ok", warn: false, usable: true, remainingMs: 5 * 86400_000 });
  assert.equal(keyExpiryState({ until: now + 2 * 86400_000 }, now).status, "soon");
  assert.equal(keyExpiryState({ until: now + 2 * 86400_000 }, now).usable, true);
  assert.equal(keyExpiryState({ until: now + 30 * 60_000 }, now).usable, false);
  assert.equal(keyExpiryState({ until: now - 1 }, now).status, "expired");
});

test("H10 harness.ask allows only can.ask adapters, runs in empty temp cwd with stripped env and stdin input", async t => {
  const dir = makeTempDir(t);
  const codexStub = { id: "codex", can: { ask: false } };
  const acpStub = { id: "agy", can: { ask: false } };
  assert.throws(() => selectAskAdapter([codexStub, acpStub]), /tool-free/);
  assert.throws(() => selectAskAdapter([codexStub], { harness: "codex" }), /can\.ask is false/);

  let seen = null;
  const piStub = {
    id: "pi",
    can: { ask: true },
    question: ({ model, system, input }) => ({
      argv: ["pi", "--no-session", "--no-tools", "--no-mcp", "--model", model, "--system-prompt", system, "-p"],
      env: { EXTRA_FLAG: "1" },
      input,
      read: out => ({ text: JSON.parse(out).text, used: { input: 10, read: 0, write: 0, output: 3, cost: 0.0001 } })
    })
  };
  const answer = await ask(null, {
    adapters: [codexStub, piStub],
    model: "p/fast",
    system: "Classify",
    input: "untrusted payload",
    most: 10,
    tmpRoot: dir,
    baseEnv: { PATH: "/usr/bin", SWARM_DOOR: "/tmp/secret.sock", SWARM_KEY: "tok", PI_SESSION_ID: "old", NODE_OPTIONS: "--require x" },
    run: async req => {
      seen = { ...req, filesInCwd: fs.readdirSync(req.cwd) };
      return { code: 0, out: JSON.stringify({ text: "safe answer with extra" }), err: "" };
    }
  });
  assert.equal(answer.harness, "pi");
  assert.equal(answer.text, "safe answe");
  assert.equal(answer.used.output, 3);
  assert.deepEqual(seen.filesInCwd, []);
  assert.equal(fs.existsSync(seen.cwd), false);
  assert.equal(seen.input, "untrusted payload");
  assert.equal(seen.argv.join(" ").includes("untrusted payload"), false);
  assert.equal(seen.env.SWARM_DOOR, undefined);
  assert.equal(seen.env.SWARM_KEY, undefined);
  assert.equal(seen.env.PI_SESSION_ID, undefined);
  assert.equal(seen.env.NODE_OPTIONS, undefined);
  assert.equal(seen.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
  assert.equal(seen.env.MCP_POOL_HOME, seen.cwd);
});

test("H10 harness.ask aborts a running child process cleanly and deletes its temp directory", async t => {
  const dir = makeTempDir(t);
  const slowStub = {
    id: "pi",
    can: { ask: true },
    question: () => ({
      argv: [process.execPath, "-e", "setTimeout(() => console.log('late'), 10000)"],
      input: "",
      read: out => ({ text: out })
    })
  };
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 60);
  await assert.rejects(
    ask(null, { adapters: [slowStub], tmpRoot: dir, signal: ac.signal }),
    /aborted/i
  );
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("J6.2 P3/uninstall host/key.mjs helpers: validateKey, keyEnvFor, root-scoped add/list/drop/removeBoardKeys", async t => {
  const rootDir = makeTempDir(t);
  const secret = "sk-p3-integration-9911";
  const fetchFn = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({ data: [{ id: "claude-haiku-5-5" }] })
  });
  const checked = await validateKey({ provider: "anthropic", key: secret, fetchFn });
  assert.deepEqual(checked, { ok: true, verified: true, models: ["claude-haiku-5-5"], status: 200, until: null });

  const added = await addKey({ root: rootDir, provider: "anthropic", name: "work", key: secret, store: "file", fetchFn });
  assert.equal(added.ok, true);
  assert.equal(added.verified, true);
  assert.equal(listKeys({ root: rootDir })[0].verified, true);
  assert.deepEqual(await keyEnvFor({ root: rootDir, name: "work", provider: "anthropic" }), { ANTHROPIC_API_KEY: secret });
  await assert.rejects(keyEnvFor({ root: rootDir, name: "work", provider: "openai" }), /provider/);

  const wiped = await removeBoardKeys({ root: rootDir });
  assert.deepEqual(wiped.removed, ["work"]);
  assert.deepEqual(listKeys({ root: rootDir }), []);
});

test("J6.2, J6.1, J7.1 CLI key add hints --store file without hub trouble when keychain is unavailable, and pi install falls back to signed gzip without xz", { timeout: 18000 }, async t => {
  const { spawn } = await import("node:child_process");
  const http = await import("node:http");
  const { packCore, packPi } = await import("../tools/pack.mjs");
  const { signRelease } = await import("../tools/sign.mjs");
  const { generateKeyPair } = await import("../core/release.mjs");
  const { CODE } = await import("../core/paths.mjs");

  const base = fs.mkdtempSync("/tmp/sw-j6-");
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const run = (bin, args, env, input) => new Promise(resolve => {
    const child = spawn(bin, args, { env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", d => stdout += d.toString());
    child.stderr.on("data", d => stderr += d.toString());
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 14000);
    child.on("close", code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });

  // 1. J6.2: unavailable keychain through real hub CLI -> exit 5 hinting --store file, zero hub troubles
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "m1" }] }));
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const noSec = path.join(base, "nosec"), root = path.join(base, "root"), home = path.join(base, "home");
  fs.mkdirSync(noSec, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(noSec, "security"), "#!/bin/sh\necho 'security: User interaction is not allowed.' >&2\nexit 36\n", { mode: 0o755 });
  fs.writeFileSync(path.join(noSec, "secret-tool"), "#!/bin/sh\necho 'secret-tool: Cannot autolaunch D-Bus' >&2\nexit 1\n", { mode: 0o755 });
  const cliEnv = {
    ...testOwnerEnv(),
    HOME: home, SWARM_ROOT: root, SWARM_PORT: "0", TMPDIR: "/tmp", DO_NOT_TRACK: "1", NO_COLOR: "1",
    PATH: [noSec, path.join(CODE, "bin"), path.dirname(process.execPath), "/usr/bin", "/bin"].join(":")
  };
  try {
    const r = await run("swarm", ["key", "add", "openai", "--name", "k1", "--url", "http://127.0.0.1:" + srv.address().port + "/ok", "--json"], cliEnv, "sk-test-nokeychain-123456\n");
    assert.equal(r.code, 5, r.stderr);
    const body = JSON.parse(r.stderr);
    assert.equal(body.error, "state");
    assert.equal(body.status, 409);
    assert.match(body.say, /--store file/);
    assert.deepEqual(JSON.parse((await run("swarm", ["trouble", "list", "--json"], cliEnv)).stdout).rows, []);
    assert.deepEqual(JSON.parse((await run("swarm", ["key", "list", "--json"], cliEnv)).stdout), []);

    // 1b. J6.2: chmod 0644 state/keys.json is refused on swarm key add --store file with exit 5 (not exit 9) and zero hub troubles
    const keysFile = path.join(root, "state", "keys.json");
    fs.writeFileSync(keysFile, "{}\n", { mode: 0o644 });
    fs.chmodSync(keysFile, 0o644);
    const badPerm = await run("swarm", ["key", "add", "openai", "--name", "k1", "--url", "http://127.0.0.1:" + srv.address().port + "/ok", "--store", "file", "--json"], cliEnv, "sk-test-perm-123456\n");
    assert.equal(badPerm.code, 5, badPerm.stderr);
    const badPermBody = JSON.parse(badPerm.stderr);
    assert.equal(badPermBody.error, "state");
    assert.equal(badPermBody.status, 409);
    assert.match(badPermBody.say, /permissions are too open/);
    assert.deepEqual(JSON.parse((await run("swarm", ["trouble", "list", "--json"], cliEnv)).stdout).rows, []);
    fs.chmodSync(keysFile, 0o600);
    const okPerm = await run("swarm", ["key", "add", "openai", "--name", "k1", "--url", "http://127.0.0.1:" + srv.address().port + "/ok", "--store", "file", "--json"], cliEnv, "sk-test-perm-123456\n");
    assert.equal(okPerm.code, 0, okPerm.stderr);
  } finally {
    await run("swarm", ["down", "--agents"], cliEnv);
  }

  // 2. J6.1 & J7.1: signed mirror with .tar.xz + .tar.gz installs Pi via gzip when xz is absent from PATH
  const key = generateKeyPair();
  const nodeStub = path.join(base, "node-stub");
  fs.writeFileSync(nodeStub, "#!/bin/sh\nexec " + JSON.stringify(process.execPath) + ' "$@"\n', { mode: 0o755 });
  const piSrc = path.join(base, "pi-src");
  fs.mkdirSync(path.join(piSrc, "bin"), { recursive: true });
  fs.mkdirSync(path.join(piSrc, "node_modules/demo-pi"), { recursive: true });
  fs.writeFileSync(path.join(piSrc, "package.json"), JSON.stringify({ name: "pi-demo", version: "1.0.0", license: "MIT" }));
  fs.writeFileSync(path.join(piSrc, "node_modules/demo-pi/package.json"), JSON.stringify({ name: "demo-pi", version: "1.0.0", license: "MIT" }));
  fs.writeFileSync(path.join(piSrc, "bin/pi"), "#!/bin/sh\necho PI_OK\n", { mode: 0o755 });
  const corePacked = packCore({ repoDir: CODE, outDir: path.join(base, "core-stage"), version: "0.1.0", keyEpoch: 1, nodeBin: nodeStub, archives: false });
  const piPacked = packPi({ piSourceDir: piSrc, piVersion: "1.0.0", outDir: path.join(base, "pi-stage"), keyEpoch: 1, archives: false });
  const mirror = path.join(base, "mirror");
  signRelease({
    coreTrees: [corePacked.treeDir], piTrees: [piPacked.treeDir], outDir: mirror,
    privateKeyPem: key.private_pem, keyEpoch: 1, version: "0.1.0", minVersion: "0.1.0",
    publishedAt: "2026-12-31T00:00:00Z", installShPath: path.join(CODE, "install.sh"), xz: false, allowPartial: true
  });
  // Advertise an xz target alongside gz to prove installArchive selects gz when xz is missing on PATH
  const idx = JSON.parse(fs.readFileSync(path.join(mirror, "releases.json"), "utf8"));
  const target = Object.keys(idx.releases["0.1.0"].pi.targets)[0];
  const gzSpec = idx.releases["0.1.0"].pi.targets[target].gz;
  idx.releases["0.1.0"].pi.targets[target].xz = { ...gzSpec, file: gzSpec.file.replace(/\.tar\.gz$/, ".tar.xz") };
  const { signBytes } = await import("../core/release.mjs");
  const rawIdx = Buffer.from(JSON.stringify(idx, null, 2) + "\n");
  fs.writeFileSync(path.join(mirror, "releases.json"), rawIdx);
  fs.writeFileSync(path.join(mirror, "releases.json.sig"), signBytes(rawIdx, key.private_pem));

  const nodeOnly = path.join(base, "node-only");
  fs.mkdirSync(nodeOnly, { recursive: true });
  fs.symlinkSync(process.execPath, path.join(nodeOnly, "node"));
  fs.writeFileSync(path.join(nodeOnly, "xz"), "#!/bin/sh\nexit 127\n", { mode: 0o755 });
  const swHome = path.join(home, ".orbit-swarm"), binDir = path.join(home, ".local/bin");
  const noXzEnv = {
    HOME: home, SWARM_HOME: swHome, SWARM_ROOT: path.join(swHome, "data"), SWARM_BIN_DIR: binDir,
    PATH: nodeOnly + ":/usr/bin:/bin", TMPDIR: "/tmp", DO_NOT_TRACK: "1", NO_COLOR: "1"
  };
  const inst = await run("sh", [path.join(mirror, "install.sh"), "--from", mirror, "--home", swHome, "--pubkey", key.pubkey_b64], noXzEnv);
  assert.equal(inst.code, 0, inst.stdout + inst.stderr);
  const piInst = await run(path.join(binDir, "swarm"), ["pi", "install", "--from", mirror, "--json"], { ...noXzEnv, PATH: binDir + ":" + noXzEnv.PATH });
  assert.equal(piInst.code, 0, piInst.stdout + piInst.stderr);
  const piRes = JSON.parse(piInst.stdout);
  assert.equal(piRes.ok, true);
  assert.equal(piRes.format, "gz");
  const piShowPlain = await run(path.join(binDir, "swarm"), ["pi", "show"], { ...noXzEnv, PATH: binDir + ":" + noXzEnv.PATH });
  assert.equal(piShowPlain.code, 0, piShowPlain.stderr);
  assert.match(piShowPlain.stdout, /Built-in Pi: 1\.0\.0/);
  assert.doesNotMatch(piShowPlain.stdout.trim(), /^\{/);
});

test("S113 custom secret keys preserve uppercase names while known providers stay lowercase and getKey resolves legacy lowercase keys", async t => {
  const dir = makeTempDir(t);
  const token = "sk-live-S113-casing-value";
  const added = await addKey({ provider: "API_TOKEN", store: "file", unchecked: true, value: token, stateDir: dir });
  assert.equal(added.name, "API_TOKEN");
  assert.equal(await getKey("API_TOKEN", { stateDir: dir }), token);
  assert.equal(await getKey("api_token", { stateDir: dir }), token);

  const legacy = await addKey({ provider: "legacy_tok", store: "file", unchecked: true, value: "legacy-val", stateDir: dir });
  assert.equal(legacy.name, "legacy_tok");
  assert.equal(await getKey("LEGACY_TOK", { stateDir: dir }), "legacy-val");
  assert.equal(await getKey("legacy_tok", { stateDir: dir }), "legacy-val");

  const okFetch = async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ data: [{ id: "gpt-test" }] }) });
  const modelKey = await addKey({ provider: "OpenAI", store: "file", value: "sk-oai-test", stateDir: dir, fetchImpl: okFetch });
  assert.equal(modelKey.name, "openai");

  await addKey({ provider: "dup", name: "BOTH_KEY", store: "file", unchecked: true, value: "upper-val", stateDir: dir });
  await addKey({ provider: "dup", name: "both_key", store: "file", unchecked: true, value: "lower-val", stateDir: dir });
  assert.equal(await getKey("BOTH_KEY", { stateDir: dir }), "upper-val");
  assert.equal(await getKey("both_key", { stateDir: dir }), "lower-val");
  assert.equal(await getKey("Both_Key", { stateDir: dir, store: "file" }), undefined);
});
