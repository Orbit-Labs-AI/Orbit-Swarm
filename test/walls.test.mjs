import "./home.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { probeLinuxWall, wall, wallEnv } from "../modules/env/walls.mjs";

async function listen(t, where) {
  const server = net.createServer(socket => socket.end());
  server.listen(where);
  t.after(() => server.close());
  await once(server, "listening");
  return server.address().port;
}

async function probe() {
  const { readFileSync, writeFileSync } = require("fs"), net = require("net");
  const [read, sibling, door, other, before, after] = process.argv.slice(1);
  const allows = fn => { try { fn(); return true; } catch (e) { if (!["ENOENT", "EACCES", "EPERM", "EROFS"].includes(e.code)) throw e; return false; } };
  const connects = where => new Promise(resolve => {
    const socket = net.connect(where);
    const done = result => { socket.destroy(); resolve(result); };
    socket.once("connect", () => done(true)).once("error", () => done(false)).setTimeout(1000, () => done(false));
  });
  writeFileSync("mine", "works");
  const tcp = port => connects({ port: +port, host: "127.0.0.1" });
  console.log(JSON.stringify([readFileSync(read, "utf8"), allows(() => writeFileSync(read, "no")),
    allows(() => readFileSync(sibling)), allows(() => writeFileSync(sibling, "no")),
    await connects(door), await connects(other), await tcp(before), await tcp(after),
    process.platform === "darwin" && await connects("/private/var/run/mDNSResponder")]));
}

const limits = { memory: 1, cores: 1 };
const image = "node@sha256:" + "3".repeat(64);

for (const mode of ["none", "local", "all"]) test("C10 only granted files, sockets and loopback work with " + mode, async t => {
  const container = process.env.SWARM_TEST_IMAGE;
  const mac = !container && process.platform === "darwin";
  if (mode === "all" && container) return t.skip("host loopback check outside container");
  if (!mac && !container) {
    const probe = await probeLinuxWall();
    if (!probe.ok) return t.skip(probe.why);
  }
  const baseParent = mac ? "/private/tmp" : !container && process.platform === "linux" ? "/var/tmp" : os.tmpdir();
  const base = fs.realpathSync(fs.mkdtempSync(path.join(baseParent, ".swarm-walls-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const place = base + "/place", read = base + "/read", sibling = base + "/private";
  const door = base + "/door", other = base + "/other";
  fs.mkdirSync(place);
  fs.writeFileSync(read, "yes");
  fs.writeFileSync(sibling, "no");
  await listen(t, door);
  await listen(t, other);
  const before = await listen(t, { port: 0, host: "127.0.0.1" });
  const options = { place, read: [read], net: mode, door, agent: true, image: container, ...limits };
  const boundary = await wall(options);
  const after = await listen(t, { port: 0, host: "127.0.0.1" });
  if (mac && mode === "local") assert.ok(boundary.wrap([]).at(-1).includes("localhost:" + before + '"'), "missing busy port in rules");
  const node = container ? "node" : process.execPath;
  const run = argv => {
    const [exe, ...args] = boundary.wrap([node, ...argv]);
    return promisify(execFile)(exe, args, {
      cwd: place, timeout: 6000,
      env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
    });
  };
  const { stdout } = await run(["-e", "(" + probe + ")()", read, sibling, door, other, String(before), String(after)]);
  assert.deepEqual(JSON.parse(stdout), ["yes", false, false, false, true, false, mode === "all", mac ? mode !== "none" : mode === "all", mac && mode === "all"]);
  assert.equal(fs.readFileSync(sibling, "utf8"), "no");
  assert.equal(fs.readFileSync(place + "/mine", "utf8"), "works");
  fs.mkdirSync(place + "/test");
  fs.mkdirSync(place + "/modules/task", { recursive: true });
  fs.copyFileSync("modules/task/graph.mjs", place + "/modules/task/graph.mjs");
  fs.writeFileSync(place + "/test/graph.test.mjs", fs.readFileSync("test/graph.test.mjs", "utf8").replace(/^import "\.\/home\.mjs";\n/, ""));
  assert.match((await run(["--test", "--test-reporter=tap", "test/graph.test.mjs"])).stdout, /# pass 3/);
  assert.equal(boundary.holds.left, mac ? "watched" : "kept");
  assert.equal(boundary.holds.inbound, mode === "all" || mac && mode !== "none" ? "open" : "kept");
});

test("C10 Linux refuses clearly when bubblewrap or systemd user scope is unavailable", { skip: process.platform !== "linux" }, async () => {
  const missing = await probeLinuxWall({ bwrap: "/nonexistent/bwrap", env: { PATH: "/nonexistent" } });
  assert.equal(missing.ok, false);
  assert.match(missing.why, /bubblewrap/i);
  await assert.rejects(
    wall({ place: os.tmpdir(), ...limits, env: { PATH: "/nonexistent" } }),
    err => err.why === "wall" && /bubblewrap/i.test(err.message)
  );
  const noBus = await probeLinuxWall({ env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: "/nonexistent/xdg", DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent/bus" } });
  if (fs.existsSync("/usr/bin/bwrap")) {
    assert.equal(noBus.ok, false);
    assert.match(noBus.why, /systemd|bubblewrap/i);
  }
});

test("C10 wallEnv passes systemd user bus vars only to systemd-run without mutating caller env", () => {
  const base = { PATH: "/usr/bin", HOME: "/tmp/h" };
  const host = { XDG_RUNTIME_DIR: "/run/user/1000", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" };
  assert.equal(wallEnv(["/usr/bin/sandbox-exec", "-p", "x"], base, host), base);
  const linuxEnv = wallEnv(["systemd-run", "--user", "--scope"], base, host);
  assert.deepEqual(linuxEnv, { ...base, ...host });
  assert.equal(base.XDG_RUNTIME_DIR, undefined);
});

test("C10 weak or unknown walls are refused before any project code runs", async () => {
  for (const extra of [{ shared: true }, { secrets: ["A"] }, { hard: ["memory"] }, { hard: ["unknown"] }, { net: ["example.invalid"] }, { door: "/tmp/x" }]) {
    await assert.rejects(wall({ platform: "darwin", place: os.tmpdir(), ...limits, ...extra }), /wall/);
  }
});

test("C10 a private Darwin temp place can resolve its own paths and write stderr", { skip: process.platform !== "darwin" }, async t => {
  const { stdout: root } = await promisify(execFile)("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"]);
  const place = fs.realpathSync(fs.mkdtempSync(path.join(root.trim(), "walls-")));
  t.after(() => fs.rmSync(place, { recursive: true }));
  const boundary = await wall({ place, ...limits });
  const [exe, ...args] = boundary.wrap(["/bin/sh", "-c", 'echo ok > /dev/stderr && exec "$1" -e \'console.log(require("fs").realpathSync("."))\'', "test", process.execPath]);
  const { stdout, stderr } = await promisify(execFile)(exe, args, { cwd: place, timeout: 4000 });
  assert.equal(stdout.trim(), place);
  assert.equal(stderr.trim(), "ok");
});

test("C10 shared Linux and container plans isolate processes and mount neither the host root nor a reads-restricted store", async () => {
  const plan = { place: fs.realpathSync("test"), platform: "linux", shared: true, reads: ["src"], store: fs.realpathSync("modules"), ...limits };
  const argv = (await wall(plan)).wrap(["true"]);
  assert.ok(argv.includes("--unshare-all") && !argv.includes("--share-net"));
  assert.ok(argv.includes("MemorySwapMax=0") && argv.includes("TasksMax=512"));
  assert.ok(!argv.some((a, i) => (a === "--bind" || a === "--ro-bind" || a === "--ro-bind-try") && argv[i + 1] === "/") && !argv.includes(plan.store));
  assert.ok(argv.some((a, i) => a === "--remount-ro" && argv[i + 1] === "/"));
  const docker = (await wall({ ...plan, image })).wrap(["true"], { CHECK: "value" });
  assert.equal(docker[docker.indexOf("--network") + 1], "none");
  assert.equal(docker[docker.indexOf("--memory-swap") + 1], docker[docker.indexOf("--memory") + 1]);
  assert.ok(docker.includes("--read-only") && docker.includes("CHECK") && !docker.includes("value"));
  assert.ok(docker.includes(image) && !docker.includes("/"));
  const service = (await wall({ ...plan, image, name: "service", net: "local", network: "inner" })).wrap([]);
  assert.equal(service[service.indexOf("--network") + 1], "inner");
  assert.ok(!service.includes("--entrypoint") && !service.includes(undefined));
  await assert.rejects(wall({ ...plan, image: "node:latest" }), /digest/);
});

test("C10 macOS Seatbelt denies clipboard, LaunchServices/browser, AppleEvents, and Keychain while allowing node/git", { skip: process.platform !== "darwin" }, async t => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join("/private/tmp", ".swarm-mac-wall-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const place = path.join(base, "work"), home = path.join(base, "home"), temp = path.join(base, "tmp");
  const secret = path.join(base, "place.json");
  fs.mkdirSync(place); fs.mkdirSync(home); fs.mkdirSync(temp);
  fs.writeFileSync(secret, JSON.stringify({ token: "secret-manifest" }));
  const boundary = await wall({ place, home, temp, denyRead: [base], net: "none", ...limits });
  const run = argv => {
    const [exe, ...args] = boundary.wrap(argv);
    return promisify(execFile)(exe, args, { cwd: place, timeout: 5000, env: { PATH: process.env.PATH, HOME: home, TMPDIR: temp } });
  };
  for (const argv of [
    ["/usr/bin/pbpaste"],
    ["/bin/sh", "-c", "echo denied | /usr/bin/pbcopy"],
    ["/usr/bin/open", "https://example.com"],
    ["/usr/bin/osascript", "-e", 'tell application "Finder" to get version'],
    ["/usr/bin/security", "list-keychains"],
  ]) {
    await assert.rejects(run(argv), "expected blocked: " + argv.join(" "));
  }
  const probe = await run([process.execPath, "-e", `
    const fs = require("fs");
    const blocked = fn => { try { fn(); return false; } catch (e) { return ["EPERM","EACCES","ENOENT"].includes(e.code); } };
    fs.writeFileSync("work.txt", "ok");
    fs.writeFileSync(process.env.HOME + "/h.txt", "ok");
    fs.writeFileSync(process.env.TMPDIR + "/t.txt", "ok");
    console.log(JSON.stringify({
      readManifest: blocked(() => fs.readFileSync(process.argv[1], "utf8")),
      writeManifest: blocked(() => fs.writeFileSync(process.argv[1], "tampered")),
    }));
  `, secret]);
  assert.deepEqual(JSON.parse(probe.stdout), { readManifest: true, writeManifest: true });
  assert.equal(JSON.parse(fs.readFileSync(secret, "utf8")).token, "secret-manifest");
  const gitVer = await run(["/usr/bin/git", "--version"]);
  assert.match(gitVer.stdout, /git version/);
});

test("C10 Linux wall unsets desktop/session variables, omits resolv.conf when offline, and deduplicates home/place mounts", async t => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "swarm-linux-plan-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const work = path.join(base, "work"), home = path.join(base, "home"), temp = path.join(base, "tmp");
  fs.mkdirSync(work); fs.mkdirSync(home); fs.mkdirSync(temp);
  const offline = (await wall({ platform: "linux", place: work, home, temp, net: "none", ...limits })).wrap(["true"]);
  for (const name of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "SSH_AUTH_SOCK", "GPG_AGENT_INFO", "SESSION_MANAGER"]) {
    assert.ok(offline.some((a, i) => a === "--unsetenv" && offline[i + 1] === name), "missing --unsetenv " + name);
  }
  assert.ok(!offline.includes("/etc/resolv.conf"), "offline Linux wall should omit /etc/resolv.conf");
  assert.ok(offline.some((a, i) => a === "--bind" && offline[i + 1] === work));
  assert.ok(offline.some((a, i) => a === "--bind" && offline[i + 1] === home));
  assert.ok(!offline.some((a, i) => a === "--bind" && offline[i + 1] === base), "parent folder must not be mounted");
  const online = (await wall({ platform: "linux", place: work, home, temp, net: "all", ...limits })).wrap(["true"]);
  assert.ok(online.includes("/etc/resolv.conf") && online.includes("--share-net"));
  const dedup = (await wall({ platform: "linux", place: home, home, temp, image, ...limits })).wrap(["true"]);
  const homeMounts = dedup.filter(a => a === "type=bind,src=" + home + ",dst=" + home);
  assert.equal(homeMounts.length, 1, "container mounts must be deduplicated");

  // wallEnv forwards systemd user-bus vars only when launching systemd-run (bwrap immediately unsets both inside)
  const src = { XDG_RUNTIME_DIR: "/run/user/1000", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus", SECRET: "nope" };
  const baseEnv = { PATH: "/usr/bin:/bin" };
  const forwarded = wallEnv(offline, baseEnv, src);
  assert.equal(forwarded.XDG_RUNTIME_DIR, "/run/user/1000");
  assert.equal(forwarded.DBUS_SESSION_BUS_ADDRESS, "unix:path=/run/user/1000/bus");
  assert.equal(forwarded.SECRET, undefined);
  assert.equal(baseEnv.XDG_RUNTIME_DIR, undefined, "wallEnv must not mutate caller env");
  assert.equal(wallEnv(["/usr/bin/sandbox-exec", "true"], baseEnv, src), baseEnv);
});

test("C10 sandbox never mounts agent-planted symlinks or macOS Keychain / gh config (#36804, #36818)", async t => {
  const { installation } = await import("../modules/session/runtime.mjs");
  const baseParent = process.platform === "darwin" ? "/private/tmp" : os.tmpdir();
  const base = fs.realpathSync(fs.mkdtempSync(path.join(baseParent, ".swarm-sym-wall-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const fakeHome = path.join(base, "home");
  const sshDir = path.join(fakeHome, ".ssh");
  const secretFile = path.join(sshDir, "authorized_keys");
  const outsideSecret = path.join(fakeHome, "secret.txt");
  const claudeCustom = path.join(fakeHome, ".claude-account2");
  const piDir = path.join(fakeHome, ".pi", "agent");
  const ghDir = path.join(fakeHome, ".config", "gh");
  for (const d of [sshDir, claudeCustom, piDir, ghDir, path.join(fakeHome, ".copilot")]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(secretFile, "ssh-ed25519 ORIGINAL\n");
  fs.writeFileSync(outsideSecret, "TOP-SECRET");
  // Simulate Shift 1 planting symlinks inside writable harness dirs
  fs.symlinkSync(sshDir, path.join(claudeCustom, "cache"));
  fs.symlinkSync(outsideSecret, path.join(claudeCustom, "leak"));
  fs.symlinkSync(outsideSecret, path.join(piDir, "leak"));

  const claudeApp = installation("claude", null, true, claudeCustom, { homeDir: fakeHome, hostHome: fakeHome, oauthEnv: () => ({}) });
  assert.ok(!claudeApp.read.includes(outsideSecret) && !claudeApp.write.includes(outsideSecret));
  assert.ok(!claudeApp.read.includes(sshDir) && !claudeApp.write.includes(sshDir));
  assert.equal(claudeApp.options.keychain, undefined);

  const piApp = installation("pi", null, true, piDir, { homeDir: fakeHome, hostHome: fakeHome });
  assert.ok(!piApp.read.includes(outsideSecret) && !piApp.write.includes(outsideSecret));

  const copilotApp = installation("copilot", null, true, null, { homeDir: fakeHome, hostHome: fakeHome });
  assert.equal(copilotApp.options.keychain, undefined);
  assert.ok(!copilotApp.read.includes(ghDir) && !copilotApp.write.includes(ghDir));

  if (process.platform === "darwin") {
    const place = path.join(base, "work"), tmp = path.join(base, "tmp");
    fs.mkdirSync(place); fs.mkdirSync(tmp);
    const boundary = await wall({ place, home: tmp, temp: tmp, agent: true, read: claudeApp.read, write: claudeApp.write, keychain: true, net: "none", ...limits });
    const wrapped = boundary.wrap(["/usr/bin/security", "list-keychains"]);
    const profile = wrapped[wrapped.indexOf("-p") + 1];
    assert.ok(!profile.includes("com.apple.SecurityServer"), "Seatbelt must never grant SecurityServer");
    assert.ok(!profile.includes("Library/Keychains"), "Seatbelt must never grant Library/Keychains");
    await assert.rejects(promisify(execFile)(wrapped[0], wrapped.slice(1), { cwd: place, timeout: 5000 }));
    const [exe, ...args] = boundary.wrap([process.execPath, "-e", `
      const fs = require("fs");
      const blocked = fn => { try { fn(); return false; } catch (e) { return ["EPERM","EACCES","ENOENT"].includes(e.code); } };
      console.log(JSON.stringify({
        readLeak: blocked(() => fs.readFileSync(process.argv[1], "utf8")),
        writeSsh: blocked(() => fs.writeFileSync(process.argv[2], "pwned")),
      }));
    `, path.join(claudeCustom, "leak"), path.join(claudeCustom, "cache", "authorized_keys")]);
    const { stdout } = await promisify(execFile)(exe, args, { cwd: place, timeout: 5000 });
    assert.deepEqual(JSON.parse(stdout), { readLeak: true, writeSsh: true });
    assert.equal(fs.readFileSync(secretFile, "utf8"), "ssh-ed25519 ORIGINAL\n");
  }
});

test("L4 J8.4 Linux demo preflight detects AppArmor bwrap userns denial immediately with actionable fix hint (EN and ZH)", async () => {
  const { linuxWallHint } = await import("../modules/env/walls.mjs");
  const { startDemo } = await import("../surface/demo.mjs");
  const { isProblem } = await import("../core/answer.mjs");

  const denied = { ok: false, code: "apparmor", why: "bubblewrap cannot create an isolated namespace (bwrap: setting up uid map: Permission denied); allow /usr/bin/bwrap userns" };
  const enHint = linuxWallHint(denied, "en");
  assert.match(enHint, /AppArmor/);
  assert.ok(enHint.includes("/etc/apparmor.d/bwrap"));
  assert.match(enHint, /userns,/);
  assert.match(enHint, /systemctl reload apparmor/);

  const zhHint = linuxWallHint(denied, "zh");
  assert.match(zhHint, /AppArmor/);
  assert.ok(zhHint.includes("/etc/apparmor.d/bwrap"));
  assert.match(zhHint, /userns,/);

  const t0 = performance.now();
  await assert.rejects(
    startDemo({ check: true, open: false, platform: "linux", language: "en", probeWall: async () => denied }),
    err => isProblem(err) && err.code === "state" && err.status === 409 && err.say.includes("/etc/apparmor.d/bwrap") && /AppArmor/.test(err.say)
  );
  assert.ok(performance.now() - t0 < 2000, "demo must fail fast instead of timing out after 30s");

  await assert.rejects(
    startDemo({ check: true, open: false, platform: "linux", language: "zh", probeWall: async () => denied }),
    err => isProblem(err) && err.code === "state" && err.say.includes("/etc/apparmor.d/bwrap")
  );

  const missing = { ok: false, code: "bwrap", why: "no bubblewrap (bwrap) on this machine; install bubblewrap or use a container environment" };
  assert.match(linuxWallHint(missing, "en"), /apt install bubblewrap/);
});
