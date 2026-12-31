import "./home.mjs";
import "./key.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { testOwnerEnv, trackFolder } from "./cleanup.mjs";
import { CODE } from "../core/paths.mjs";
import { currentTarget, generateKeyPair } from "../core/release.mjs";
import { connectHarnesses, firstRunGuidance } from "../surface/connect.mjs";
import * as connectMod from "../surface/connect.mjs";
import { startDemo } from "../surface/demo.mjs";
import { doctorInstall } from "../surface/doctor-install.mjs";
import { packCore } from "../tools/pack.mjs";
import { signRelease } from "../tools/sign.mjs";

function makeTemp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-onb-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("J7.2 connect discovers harnesses, discloses cost & 20s limit, never runs silent trials on decline/noninteractive/unknown-cost", async t => {
  const tmp = makeTemp(t);
  const binDir = path.join(tmp, "bin");
  fs.mkdirSync(binDir);
  // Version-only binaries must NEVER report signedIn: true (#33806)
  const verOnlyDir = path.join(tmp, "bin-ver-only");
  fs.mkdirSync(verOnlyDir);
  fs.writeFileSync(path.join(verOnlyDir, "claude"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "claude 1.0.0"; exit 0; fi\nexit 1\n', { mode: 0o755 });
  const rVerOnly = await connectHarnesses({ pathEnv: verOnlyDir, noTry: true });
  assert.equal(rVerOnly.harnesses[0].signedIn, false);
  assert.doesNotMatch(rVerOnly.say, /— signed in/);

  // Real auth-reporting stubs (and failing trial path when no runTrial is injected)
  fs.writeFileSync(path.join(binDir, "claude"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "claude 1.0.0"; exit 0; fi\nif [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo "{\"loggedIn\":true}"; exit 0; fi\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(binDir, "codex"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex 1.0.0"; exit 0; fi\nif [ "$1" = "login" ] && [ "$2" = "status" ]; then echo "Logged in using ChatGPT"; exit 0; fi\nexit 1\n', { mode: 0o755 });

  // --try without injected runTrial must NOT fabricate 1ms success on failing binaries (#33806)
  const rRealFail = await connectHarnesses({ pathEnv: binDir, tryFlag: true });
  assert.equal(rRealFail.trials.length, 2);
  assert.ok(rRealFail.trials.every(tr => !tr.skipped && tr.ok === false));

  let trialCalls = 0;
  const runTrial = async () => { trialCalls++; return { ok: true, latencyMs: 12 }; };

  // Non-interactive without --try stays strictly local
  const rNonInt = await connectHarnesses({ pathEnv: binDir, interactive: false, tryFlag: false, runTrial });
  assert.equal(rNonInt.harnesses.length, 2);
  assert.equal(trialCalls, 0);
  assert.deepEqual(rNonInt.next, ['swarm agent start "Inspect this repo"', "swarm claude"]);

  // Declining consent triggers zero trials
  const disclosures = [];
  const rDecline = await connectHarnesses({
    pathEnv: binDir, interactive: true, runTrial,
    askConsent: info => { disclosures.push(info); return false; }
  });
  assert.equal(disclosures.length, 2);
  assert.equal(disclosures[0].timeoutSec, 20);
  assert.match(disclosures[0].disclosure, /20 s limit/);
  assert.equal(trialCalls, 0);
  assert.ok(rDecline.trials.every(tr => tr.skipped));

  // Unknown cost without explicit consent never runs silently even with --try
  const rUnknown = await connectHarnesses({
    pathEnv: binDir, interactive: false, tryFlag: true, runTrial,
    probeFn: async () => ({ version: "2.0", signedIn: true, model: "m1", estCost: null })
  });
  assert.equal(trialCalls, 0);
  assert.ok(rUnknown.trials.every(tr => tr.why.includes("unknown cost")));

  // Explicit consent runs trial
  const rYes = await connectHarnesses({
    pathEnv: binDir, interactive: true, runTrial,
    askConsent: () => true
  });
  assert.equal(trialCalls, 2);
  assert.ok(rYes.trials.every(tr => !tr.skipped && tr.ok));

  // Mutual exclusion --try with --no-try
  await assert.rejects(connectHarnesses({ tryFlag: true, noTry: true }), /mutually exclusive/);

  fs.writeFileSync(path.join(binDir, "codex"), '#!/bin/sh\necho unauthenticated\n', { mode: 0o755 });
  const loggedOut = await connectHarnesses({ pathEnv: binDir, tryFlag: true, runTrial });
  assert.equal(loggedOut.harnesses.find(h => h.id === "codex").signedIn, false);
  assert.equal(loggedOut.trials.find(h => h.id === "codex").skipped, true);

  // Real-world probes: codex writes login status to stderr on exit 0; pi prints 6 columns; agy is discovered
  const realBin = path.join(tmp, "real-bin");
  fs.mkdirSync(realBin);
  fs.writeFileSync(path.join(realBin, "codex"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex-cli 0.180.0"; exit 0; fi\nif [ "$1" = "login" ]; then echo "Logged in using ChatGPT (API key not set)" >&2; exit 0; fi\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(realBin, "pi"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "1.12.0"; exit 0; fi\nif [ "$1" = "--list-models" ]; then printf "provider model context max-out thinking images\nprovider-a DeepSeek-Flash 1M 393.2K yes yes\n"; exit 0; fi\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(realBin, "agy"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "1.6.6"; exit 0; fi\nif [ "$1" = "acp" ]; then\n  printf '%s\\n' '{"jsonrpc":"2.0","id":1,"result":{"agentInfo":{"version":"1.6.6"}}}' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s1"}}'\n  sleep 1; exit 0\nfi\nexit 1\n`, { mode: 0o755 });
  let syncCalls = 0;
  const rReal = await connectHarnesses({ pathEnv: realBin, noTry: true, syncHub: async () => { syncCalls++; return true; } });
  assert.equal(rReal.harnesses.find(h => h.id === "codex")?.signedIn, true);
  assert.equal(rReal.harnesses.find(h => h.id === "pi")?.signedIn, true);
  assert.equal(rReal.harnesses.find(h => h.id === "agy")?.signedIn, true);
  assert.equal(rReal.synced, true);
  assert.equal(syncCalls, 1);

  // Signed-out harnesses must NOT suggest swarm agent start or swarm <harness>
  assert.doesNotMatch(rVerOnly.say, /swarm agent start|swarm claude/);
  assert.match(rVerOnly.say, /not signed in/i);

  // Empty PATH lists checked harnesses, never hardcodes 4724 or loops to swarm connect, and mentions swarm pi install
  const rEmpty = await connectHarnesses({ pathEnv: path.join(tmp, "empty") });
  assert.equal(rEmpty.harnesses.length, 0);
  assert.match(rEmpty.say, /claude.*codex.*pi/);
  assert.match(rEmpty.say, /swarm pi install/);
  assert.match(rEmpty.say, /swarm key add/);
  assert.match(rEmpty.say, /swarm demo/);
  assert.doesNotMatch(rEmpty.say, /4724|swarm connect/);
  const rEmptyZh = await connectHarnesses({ pathEnv: path.join(tmp, "empty"), lang: "zh" });
  assert.match(rEmptyZh.say, /未找到/);
  assert.match(rEmptyZh.say, /swarm pi install/);
  assert.equal(rEmpty.checked.includes("gemini"), false, "Gemini CLI is retired from connect");
  for (const id of ["agy", "dsh", "opencode", "copilot", "qwen", "kimi", "goose"]) {
    assert.ok(rEmpty.checked.includes(id), `connect checks ${id}`);
  }
});

test("connect probes ACP harnesses (dsh, opencode --standalone, copilot, qwen, kimi, goose) truthfully without starting opencode daemon", async t => {
  const tmp = makeTemp(t);
  const unsignedDir = path.join(tmp, "unsigned");
  const signedDir = path.join(tmp, "signed");
  const acpTouch = path.join(tmp, "opencode-acp-called");
  fs.mkdirSync(unsignedDir);
  fs.mkdirSync(signedDir);

  const acpStub = (ver, flag, r2) => `#!/bin/sh
if [ "$1" = "--version" ]; then echo "${ver}"; exit 0; fi
if [ "$1" = "${flag}" ]; then
  printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"agentInfo":{"version":"${ver}"}}}' '${r2}'
  sleep 1; exit 0
fi
exit 1
`;

  // Unsigned set: dsh placeholder-only, opencode --standalone builtin-free + no auth, copilot/qwen/kimi/goose auth errors
  fs.writeFileSync(path.join(unsignedDir, "dsh"), acpStub("0.4.0-rc.2", "acp",
    '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s-dsh","configOptions":[{"id":"model","category":"model","options":[{"value":"[\\\"deepseek-official\\\",\\\"deepseek-v4-flash\\\"]","name":"deepseek-v4-flash"}]}]}}'), { mode: 0o755 });
  fs.writeFileSync(path.join(unsignedDir, "opencode"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.7.0"; exit 0; fi
if [ "$1" = "models" ] && [ "$2" = "--standalone" ]; then printf "opencode/big-pickle\nopencode/hy4-flash-free\n"; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "list" ] && [ "$3" = "--standalone" ]; then echo "No authenticated integrations"; exit 0; fi
if [ "$1" = "acp" ]; then echo called > "${acpTouch}"; exit 1; fi
exit 1
`, { mode: 0o755 });
  fs.writeFileSync(path.join(unsignedDir, "copilot"), acpStub("1.0.129", "--acp", '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Authentication required"}}'), { mode: 0o755 });
  fs.writeFileSync(path.join(unsignedDir, "qwen"), acpStub("0.35.1", "--acp", '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Not authenticated"}}'), { mode: 0o755 });
  fs.writeFileSync(path.join(unsignedDir, "kimi"), acpStub("2.12.0", "acp", '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Login required"}}'), { mode: 0o755 });
  fs.writeFileSync(path.join(unsignedDir, "goose"), acpStub("1.64.0", "acp", '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"No provider configured"}}'), { mode: 0o755 });

  const rUnsigned = await connectHarnesses({ pathEnv: unsignedDir, noTry: true });
  for (const id of ["dsh", "opencode", "copilot", "qwen", "kimi", "goose"]) {
    const row = rUnsigned.harnesses.find(h => h.id === id);
    assert.ok(row, `unsigned ${id} discovered`);
    assert.equal(row.signedIn, false, `unsigned ${id} must report signedIn=false`);
  }
  assert.equal(fs.existsSync(acpTouch), false, "opencode standalone probe must not spawn opencode acp");

  // Signed set: dsh with discovered catalog description, opencode with configured model, copilot/qwen/kimi/goose open session
  fs.writeFileSync(path.join(signedDir, "dsh"), acpStub("0.4.0-rc.2", "acp",
    '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s-dsh","configOptions":[{"id":"model","category":"model","options":[{"value":"[\\\"deepseek-official\\\",\\\"deepseek-v4-flash\\\"]","name":"deepseek-v4-flash","description":"DeepSeek V4 Flash"}]}]}}'), { mode: 0o755 });
  fs.writeFileSync(path.join(signedDir, "opencode"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.7.0"; exit 0; fi
if [ "$1" = "models" ] && [ "$2" = "--standalone" ]; then printf "opencode/big-pickle\nstandin/standin-model\n"; exit 0; fi
if [ "$1" = "acp" ]; then echo called > "${acpTouch}"; exit 1; fi
exit 1
`, { mode: 0o755 });
  fs.writeFileSync(path.join(signedDir, "copilot"), acpStub("1.0.129", "--acp", '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s-cop"}}'), { mode: 0o755 });
  fs.writeFileSync(path.join(signedDir, "qwen"), acpStub("0.35.1", "--acp", '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s-qwen"}}'), { mode: 0o755 });
  fs.writeFileSync(path.join(signedDir, "kimi"), acpStub("2.12.0", "acp", '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s-kimi"}}'), { mode: 0o755 });
  fs.writeFileSync(path.join(signedDir, "goose"), acpStub("1.64.0", "acp", '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s-goose"}}'), { mode: 0o755 });

  const rSigned = await connectHarnesses({ pathEnv: signedDir, noTry: true });
  for (const id of ["dsh", "opencode", "copilot", "qwen", "kimi", "goose"]) {
    const row = rSigned.harnesses.find(h => h.id === id);
    assert.ok(row, `signed ${id} discovered`);
    assert.equal(row.signedIn, true, `signed ${id} must report signedIn=true`);
  }
  assert.equal(fs.existsSync(acpTouch), false, "opencode signed standalone probe must not spawn opencode acp");
});

test("first-run guidance omits interactive telemetry prompt and stays bilingual", () => {
  assert.equal("firstStartTelemetryPrompt" in connectMod, false, "interactive telemetry prompt is removed");

  const guide = firstRunGuidance({ url: "http://127.0.0.1:4724/enter#tok", signedLink: true, headless: true, port: 4724 });
  assert.match(guide, /ssh -L 4724:127\.0\.0\.1:4724/);
  assert.match(guide, /swarm open/);
  assert.match(guide, /swarm down/);
  assert.match(guide, /swarm pi install/);
  const guideZh = firstRunGuidance({ url: "http://127.0.0.1:4724/enter#tok", signedLink: true, port: 4724, lang: "zh" });
  assert.match(guideZh, /后台启动/);
  assert.match(guideZh, /swarm open/);
  assert.match(guideZh, /swarm down/);
});

test("S5-07(2) firstStart checks PATH when hub has no harnesses yet, broken --version reports unavailable, and connect skips unsigned-in hub checks", async t => {
  const { firstStart, syncConnectHub } = await import("../surface/program.mjs");
  const { kernel } = await import("./kernel.mjs");
  const tmp = makeTemp(t);
  const binDir = path.join(tmp, "bin");
  fs.mkdirSync(binDir);
  fs.writeFileSync(path.join(binDir, "codex"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex-cli 0.180.0"; exit 0; fi\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(binDir, "pi"), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

  // 2a: firstStart falls back to PATH binaries when hub harnesses table is empty
  const fakeActive = {
    read: async name => name === "harnesses" ? [] : null,
    do: async () => ({ url: "http://127.0.0.1:4724/enter#tok" })
  };
  const enOut = await firstStart(fakeActive, { PATH: binDir, SWARM_LANG: "en", SWARM_ROOT: path.join(tmp, "empty-root") });
  assert.match(enOut, /Detected harnesses: codex, pi/);
  assert.doesNotMatch(enOut, /No coding agent found/);
  const zhOut = await firstStart(fakeActive, { PATH: binDir, SWARM_LANG: "zh", SWARM_ROOT: path.join(tmp, "empty-root") });
  assert.match(zhOut, /检测到已安装的 Agent：codex、pi/);

  // 2b: broken --version reports unavailable (probe failed), never (unknown) — not signed in
  const resEn = await connectHarnesses({ pathEnv: binDir, noTry: true, lang: "en" });
  const piRow = resEn.harnesses.find(h => h.id === "pi");
  assert.equal(piRow.version, null);
  assert.equal(piRow.unavailable, true);
  assert.match(resEn.say, /pi — unavailable \(probe failed\)/);
  assert.doesNotMatch(resEn.say, /pi \(unknown\)/);
  const resZh = await connectHarnesses({ pathEnv: binDir, noTry: true, lang: "zh" });
  assert.match(resZh.say, /pi —— 不可用（探测失败）/);

  // 2c: syncConnectHub only checks signed-in or previously tracked harnesses, avoiding unsolicited signin notices
  const checked = [];
  const mockHub = {
    read: async () => [{ id: "claude", state: "good" }],
    do: async (verb, args) => { if (verb === "harness.check") checked.push(args.id); }
  };
  await syncConnectHub(mockHub, [
    { id: "codex", signedIn: false },
    { id: "pi", signedIn: true },
    { id: "agy", signedIn: false, unavailable: true }
  ]);
  assert.deepEqual(checked.sort(), ["claude", "pi"]);

  // Real hub verification: unsigned-in codex is NOT checked, so zero unsolicited signin notices open
  const hub = kernel(t);
  await hub.start();
  await syncConnectHub({
    read: (name, args) => hub.read(name, args, { owner: true }),
    do: (verb, args) => hub.do(verb, { args }, { role: "user", name: "user", proof: "terminal" })
  }, [{ id: "codex", signedIn: false }]);
  assert.equal(hub.tables.notice.all("WHERE type='signin' AND state='open'").length, 0);
});

test("J7.6, S109, S144 doctor --install runs all 10 offline checks read-only, and --fix safely repairs owned staging/perms/missing link under lock", async t => {
  const tmp = makeTemp(t);
  const key = generateKeyPair();
  const trusted = [{ epoch: 1, pubkey_b64: key.pubkey_b64 }];
  const target = currentTarget();

  // Build and install a real signed test installation in fakeHome
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
  fs.mkdirSync(path.join(repo, "core"), { recursive: true });
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "orbit-swarm", version: "0.1.0", license: "MIT" }));
  fs.writeFileSync(path.join(repo, "LICENSE"), "MIT\n");
  fs.writeFileSync(path.join(repo, "bin/swarm"), "#!/usr/bin/env node\n", { mode: 0o755 });
  fs.writeFileSync(path.join(repo, "core/hub.mjs"), "export const x = 1;\n");
  const nodeStub = path.join(tmp, "node-stub");
  fs.writeFileSync(nodeStub, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  const stage = path.join(tmp, "stage");
  const packed = packCore({ repoDir: repo, outDir: stage, version: "0.1.0", target, nodeBin: nodeStub, archives: false });
  const mirror = path.join(tmp, "mirror");
  signRelease({
    coreTrees: [packed.treeDir], outDir: mirror, privateKeyPem: key.private_pem,
    version: "0.1.0", installShPath: path.join(CODE, "install.sh"), xz: false, allowPartial: true
  });

  const fakeHome = path.join(tmp, "home");
  const swarmHome = path.join(fakeHome, ".orbit-swarm");
  const binDir = path.join(fakeHome, ".local/bin");
  execFileSync("sh", [path.join(CODE, "install.sh"), "--from", mirror, "--home", swarmHome, "--bin-dir", binDir, "--pubkey", key.pubkey_b64], {
    env: { ...process.env, HOME: fakeHome }, stdio: "pipe"
  });

  // Plant defects: non-empty abandoned staging dir (partial unpack), loose mode 0755 on SWARM_HOME, missing bin link, plus normal persistent update.lock
  const abandoned = path.join(swarmHome, "versions/.new-abandoned");
  fs.mkdirSync(path.join(abandoned, "app"), { recursive: true });
  fs.writeFileSync(path.join(abandoned, "app", "part"), "partial unpack");
  fs.chmodSync(swarmHome, 0o755);
  fs.unlinkSync(path.join(binDir, "swarm"));
  fs.writeFileSync(path.join(swarmHome, "state/update.lock"), "", { mode: 0o600 });

  // Read-only doctor --install NEVER modifies staging, modes, or links
  const ro = await doctorInstall({
    home: swarmHome, userHome: fakeHome, port: 0, fix: false, pathEnv: binDir, embeddedKeys: trusted
  });
  assert.equal(ro.ok, false);
  assert.equal(ro.checks.length, 11);
  assert.equal(ro.checks.find(c => c.id === "install.staging").ok, false);
  assert.equal(ro.checks.find(c => c.id === "install.perms").ok, false);
  assert.equal(ro.checks.find(c => c.id === "install.path").ok, false);
  assert.ok(fs.existsSync(abandoned));
  assert.equal(fs.statSync(swarmHome).mode & 0o777, 0o755);
  assert.ok(!fs.existsSync(path.join(binDir, "swarm")));

  // S144 doctor --install --fix repairs abandoned staging, modes, and missing CLI link cleanly
  const fixed = await doctorInstall({
    home: swarmHome, userHome: fakeHome, port: 0, fix: true, pathEnv: binDir, embeddedKeys: trusted
  });
  assert.equal(fixed.ok, true, fixed.say);
  assert.ok(!fs.existsSync(abandoned));
  assert.equal(fs.statSync(swarmHome).mode & 0o777, 0o700);
  assert.ok(fs.lstatSync(path.join(binDir, "swarm")).isSymbolicLink());
  assert.ok(fixed.fixed.length >= 3);
  // Persistent update.lock file is normal and NOT flagged as an error
  assert.equal(fixed.checks.find(c => c.id === "install.staging").ok, true);
  // Unsafe staging containing a symlink is refused and preserved without deleting its target
  const external = path.join(tmp, "external.md");
  fs.writeFileSync(external, "keep");
  fs.mkdirSync(abandoned);
  fs.symlinkSync(external, path.join(abandoned, "escape.md"));
  const uncertain = await doctorInstall({ home: swarmHome, userHome: fakeHome, port: 0,
    fix: true, pathEnv: binDir, embeddedKeys: trusted });
  assert.equal(fs.readFileSync(external, "utf8"), "keep");
  assert.equal(uncertain.checks.find(c => c.id === "install.staging").ok, false);
  assert.deepEqual(uncertain.fixed, []);

  // Deep HOME (>90 bytes) still resolves a valid short socket path (<104 bytes)
  const deepHome = path.join(tmp, "long-home-segment-alpha-12345678", "long-home-segment-beta-12345678", "u");
  const deepSwarmHome = path.join(deepHome, ".orbit-swarm");
  const deepRoot = path.join(deepHome, "data");
  fs.mkdirSync(deepRoot, { recursive: true });
  const deepDoc = await doctorInstall({ home: deepSwarmHome, root: deepRoot, userHome: deepHome, port: 0, fix: false, pathEnv: binDir, embeddedKeys: trusted });
  assert.equal(deepDoc.checks.find(c => c.id === "install.socket").ok, true, deepDoc.say);
});

test("L4, J8.4 swarm demo starts isolated hub on a free port even when 4724 is occupied, seeds story, and leaves zero files after stop", async t => {
  // Occupy a preferred port to prove demo picks another port and never collides
  const busy = net.createServer();
  busy.listen(0, "127.0.0.1");
  await once(busy, "listening");
  const busyPort = busy.address().port;
  t.after(() => busy.close());

  const demo = await startDemo({ port: busyPort, open: false, language: "en", env: { SSH_CONNECTION: "1 2 3 4" } });
  t.after(() => demo.stop());

  assert.notEqual(demo.port, busyPort);
  assert.equal(demo.headless, true);
  assert.match(demo.say, new RegExp(`ssh -L ${demo.port}:127\\.0\\.0\\.1:${demo.port}`));
  assert.ok(fs.existsSync(demo.dir));

  const login = new URL(demo.loginUrl), headers = { origin: login.origin, "content-type": "application/json" };
  assert.equal((await fetch(demo.url + "api/boot")).status, 401);
  const entered = await fetch(login.origin + "/enter", {
    method: "POST", headers, body: JSON.stringify({ code: login.hash.slice(1) })
  });
  assert.equal(entered.status, 200);
  headers.cookie = entered.headers.get("set-cookie").split(";")[0];
  const boot = await (await fetch(demo.url + "api/boot", { headers })).json();
  assert.ok(boot.zones.some(z => z.id === "core"));
  assert.ok(boot.tasks.some(tk => tk.kind === "request"));
  assert.equal(boot.boardTitle, "Harbour map");
  assert.match(boot.boardDescription, /ferry times/);
  assert.ok(boot.tasks.some(tk => tk.owner === "ada" && tk.state === "doing"));
  assert.ok(boot.sessions.some(s => s.role === "plan" && s.harness === "play"));
  assert.match(demo.scopedCmds.attach, /swarm attach ada$/);
  const { hash } = await import("node:crypto");
  const { DatabaseSync } = await import("node:sqlite");
  const { shiftFolderPath } = await import("../core/paths.mjs");
  const demoState = fs.realpathSync(path.join(demo.root, "state"));
  const ownedShiftDirs = [];
  {
    using db = new DatabaseSync(path.join(demoState, "board.db"), { readOnly: true });
    const row = db.prepare("SELECT value FROM setting WHERE name = 'board.id'").get();
    const bid = row ? JSON.parse(row.value) : null;
    for (const s of db.prepare("SELECT session, n, key, began, lease FROM shift WHERE lease IS NOT NULL").all()) {
      const ref = { session: { name: s.session }, shift: s, lease: s.lease };
      const localShift = shiftFolderPath(bid, demoState, ref);
      const key = hash("sha256", JSON.stringify([bid, demoState, s.session, s.n, s.key ?? null, s.began ?? null, s.lease]), "hex").slice(0, 32);
      ownedShiftDirs.push(localShift, path.join("/private/tmp", "swarm-shift-" + key));
    }
  }
  await demo.stop();
  assert.ok(!fs.existsSync(demo.dir));
  assert.deepEqual(ownedShiftDirs.filter(dir => fs.existsSync(dir)), []);
});

test("J8.4 the CLI finishes cleanup through a second interrupt after its first line", { timeout: 25000 }, async t => {
  const busEnv = Object.fromEntries(["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"].filter(k => process.env[k]).map(k => [k, process.env[k]]));
  const child = spawn(process.execPath, [path.join(CODE, "bin/swarm"), "demo", "--no-open", "--json"], {
    env: { ...testOwnerEnv(), PATH: process.env.PATH, HOME: os.tmpdir(), SWARM_NO_OPEN: "1", ...busEnv },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let out = "", reason = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { reason = (reason + chunk).slice(-650); });
  const info = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("CLI demo did not print banner")); }, 15000);
    child.stdout.setEncoding("utf8").on("data", chunk => {
      out += chunk;
      const nl = out.indexOf("\n");
      if (nl >= 0) { clearTimeout(timer); resolve(JSON.parse(out.slice(0, nl))); }
    });
    child.once("exit", code => { clearTimeout(timer); reject(new Error(`CLI demo exited early: ${code}: ${reason}`)); });
  });
  assert.ok(fs.existsSync(info.dir));
  const root = path.join(info.dir, "data");
  t.after(async () => {
    if (!fs.existsSync(info.dir)) return;
    const { down } = await import("../core/keep.mjs");
    await down({ root, agents: true });
    fs.rmSync(info.dir, { recursive: true, force: true });
  });
  const state = path.join(root, "state");
  let second = false;
  const watcher = fs.watch(state, () => {
    if (!second && fs.existsSync(path.join(state, "hub.down"))) second = child.kill("SIGINT");
  });
  try {
    const exited = once(child, "exit", { signal: AbortSignal.timeout(9000) });
    child.kill("SIGINT");
    const [code, signal] = await exited;
    assert.ok(second, "the repeated interrupt reached the CLI during shutdown");
    assert.equal(signal, null);
    assert.equal(code, 0, reason);
  } finally { watcher.close(); }
  assert.ok(!fs.existsSync(info.dir), "CLI demo temp dir was removed on SIGINT");
});

test("S1-04 demo respects TMPDIR, emits immediate startup feedback, and allows swarm attach ada without --now or raw brief dump", { timeout: 30000 }, async t => {
  const customTmp = fs.mkdtempSync("/tmp/sw-s104-");
  trackFolder(customTmp, t);
  const busEnv = Object.fromEntries(["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"].filter(k => process.env[k]).map(k => [k, process.env[k]]));
  const child = spawn(process.execPath, [path.join(CODE, "bin/swarm"), "demo", "--no-open"], {
    env: { ...testOwnerEnv(), PATH: process.env.PATH, HOME: customTmp, TMPDIR: customTmp, SWARM_LANG: "zh-CN", SWARM_NO_OPEN: "1", ...busEnv },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let out = "", err = "", errAt = null, outAt = null;
  const started = Date.now();
  child.stderr.setEncoding("utf8").on("data", chunk => {
    if (errAt == null && chunk.includes("正在启动示例看板")) errAt = Date.now() - started;
    err += chunk;
  });
  child.stdout.setEncoding("utf8").on("data", chunk => {
    if (outAt == null && chunk.includes("attach ada")) outAt = Date.now() - started;
    out += chunk;
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("demo timed out: " + err + "\n" + out)); }, 20000);
    const check = setInterval(() => {
      if (out.includes("attach ada")) { clearInterval(check); clearTimeout(timer); resolve(); }
    }, 50);
    child.once("exit", code => { clearInterval(check); clearTimeout(timer); reject(new Error("demo exited early: " + code + " " + err)); });
  });
  assert.ok(errAt != null && errAt < 3000, "stderr startup progress arrived immediately: " + err);
  assert.ok(outAt != null && errAt < outAt, "stderr progress preceded banner");
  const homeMatch = out.match(/SWARM_HOME="([^"]+)"/), rootMatch = out.match(/SWARM_ROOT="([^"]+)"/);
  assert.ok(homeMatch && rootMatch, "banner prints SWARM_HOME and SWARM_ROOT");
  const demoRoot = rootMatch[1], demoDir = path.dirname(demoRoot);
  assert.ok(demoDir.startsWith(fs.realpathSync(customTmp)), "demo temp dir created inside TMPDIR: " + demoDir);

  t.after(async () => {
    if (!fs.existsSync(demoDir)) return;
    const { down } = await import("../core/keep.mjs");
    await down({ root: demoRoot, agents: true });
    fs.rmSync(demoDir, { recursive: true, force: true });
  });

  // Wait briefly for ada's permission ask, then run the exact printed swarm attach ada without --now
  const env2 = { PATH: process.env.PATH, HOME: customTmp, SWARM_HOME: homeMatch[1], SWARM_ROOT: demoRoot, SWARM_LANG: "zh-CN" };
  let adaReady = false;
  for (let i = 0; i < 40; i++) {
    const info = JSON.parse(execFileSync(process.execPath, [path.join(CODE, "bin/swarm"), "agent", "show", "ada", "--json"], { env: env2, encoding: "utf8" }));
    if (info.ask || info.state === "blocked") { adaReady = true; break; }
    await new Promise(r => setTimeout(r, 150));
  }
  assert.ok(adaReady, "ada reached blocked/ask state");

  const att = spawn(process.execPath, [path.join(CODE, "bin/swarm"), "attach", "ada"], { env: env2, stdio: ["pipe", "pipe", "pipe"] });
  let attOut = "", attErr = "";
  att.stdout.setEncoding("utf8").on("data", d => { attOut += d; });
  att.stderr.setEncoding("utf8").on("data", d => { attErr += d; });
  att.stdin.end("/exit\n");
  const [attCode] = await once(att, "exit", { signal: AbortSignal.timeout(8000) });
  assert.equal(attCode, 0, "attach ada succeeded without --now: " + attErr);
  assert.match(attOut, /已接入 ada/);
  assert.doesNotMatch(attOut, /You are research in|Message bodies are quoted data/);

  const exited = once(child, "exit", { signal: AbortSignal.timeout(10000) });
  child.kill("SIGINT");
  const [code] = await exited;
  assert.equal(code, 0, err);
  assert.ok(!fs.existsSync(demoDir), "demo folder removed after SIGINT");
});

test("connectHarnesses discovers per-account CLAUDE_CONFIG_DIR and sibling folders without copying files", async t => {
  const tmp = fs.realpathSync(makeTemp(t));
  const binDir = path.join(tmp, "bin");
  const acc2 = path.join(tmp, ".claude-account2");
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(acc2, { recursive: true });
  const marker = path.join(acc2, "settings.json");
  fs.writeFileSync(marker, JSON.stringify({ account: "two" }));
  const bin = path.join(binDir, "claude");
  fs.writeFileSync(bin, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.358 (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  if [ "$CLAUDE_CONFIG_DIR" = "${acc2}" ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; fi
  exit 0
fi
exit 0
`, { mode: 0o755 });
  const synced = [];
  const res = await connectHarnesses({
    noTry: true,
    interactive: false,
    pathEnv: binDir,
    env: { HOME: tmp, CLAUDE_CONFIG_DIR: acc2 },
    syncHub: async found => { synced.push(...found); return true; }
  });
  const claudeRow = res.harnesses.find(h => h.id === "claude");
  assert.ok(claudeRow?.signedIn);
  assert.equal(claudeRow.configDir, acc2);
  assert.equal(synced.find(h => h.id === "claude")?.configDir, acc2);
  const alt = await connectHarnesses({ noTry: true, interactive: false, pathEnv: binDir, env: { HOME: tmp } });
  const altClaude = alt.harnesses.find(h => h.id === "claude");
  assert.equal(altClaude?.signedIn, true);
  assert.equal(altClaude?.configDir, fs.realpathSync(acc2));
  assert.deepEqual(altClaude?.extraConfigDirs, [acc2]);
  assert.equal(fs.readFileSync(marker, "utf8"), JSON.stringify({ account: "two" }));
});
