import { root } from "./kernel.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { controlUserService, inspect, off, on, renderPlist, renderSystemd, service, show } from "../core/service.mjs";

describe("K2 OS startup services (macOS launchd & Linux systemd in temp HOME)", () => {
  test("macOS user LaunchAgent writes valid plist into temp HOME and removes cleanly without touching real HOME", () => {
    const fakeHome = fs.mkdtempSync(path.join(root, "home-mac-"));
    const fakeRoot = path.join(fakeHome, "board");
    const opts = { platform: "darwin", home: fakeHome, root: fakeRoot, defaultRoot: fakeRoot, port: 4724, user: "alice" };

    const before = show(opts);
    assert.equal(before.installed, false);
    assert.equal(before.userUnit, path.join(fakeHome, "Library/LaunchAgents/dev.orbit-labs.swarm.plist"));

    const added = on(opts);
    assert.equal(added.installed, true);
    assert.ok(fs.existsSync(added.file));
    assert.match(added.content, /<key>RunAtLoad<\/key>\s*<true\/>/);
    assert.match(added.content, /<key>SuccessfulExit<\/key>\s*<false\/>/);
    assert.match(added.content, /<key>ThrottleInterval<\/key>\s*<integer>5<\/integer>/);
    assert.match(added.content, /<key>NumberOfFiles<\/key>\s*<integer>16384<\/integer>/);
    assert.match(added.content, /<key>SWARM_SERVICE<\/key>\s*<string>1<\/string>/);
    assert.doesNotMatch(added.content, /<key>UserName<\/key>/);

    // On macOS validate XML structure with plutil -lint.
    if (process.platform === "darwin") {
      execFileSync("/usr/bin/plutil", ["-lint", added.file], { stdio: "pipe" });
    }

    const during = inspect(opts);
    assert.equal(during.installed, true);
    assert.equal(during.bootCommands.length, 2);
    assert.equal(during.stopCommands.length, 2);

    const removed = off(opts);
    assert.equal(removed.removed, true);
    assert.equal(fs.existsSync(added.file), false);
  });

  test("macOS --boot stages non-root LaunchDaemon in state/ and prints exact two sudo commands without running sudo", () => {
    const fakeHome = fs.mkdtempSync(path.join(root, "home-mac-boot-"));
    const fakeRoot = path.join(fakeHome, "board");
    const opts = { platform: "darwin", home: fakeHome, root: fakeRoot, defaultRoot: fakeRoot, port: 4724, user: "alice", boot: true };

    const res = on(opts);
    assert.equal(res.boot, true);
    assert.ok(res.file.startsWith(path.join(fakeRoot, "state")));
    assert.ok(fs.existsSync(res.file));
    assert.match(res.content, /<key>UserName<\/key>\s*<string>alice<\/string>/);
    assert.equal(res.commands.length, 2);
    assert.match(res.commands[0], /^sudo cp /);
    assert.match(res.commands[1], /^sudo launchctl bootstrap system /);

    if (process.platform === "darwin") {
      execFileSync("/usr/bin/plutil", ["-lint", res.file], { stdio: "pipe" });
    }

    // Boot service must refuse root user.
    assert.throws(() => on({ ...opts, user: "root" }), /non-root/);
  });

  test("Linux user and --boot systemd units enforce KillMode=process, Restart=on-failure, LimitNOFILE and OOMScoreAdjust", () => {
    const fakeHome = fs.mkdtempSync(path.join(root, "home-linux-"));
    const fakeRoot = path.join(fakeHome, "board");
    const base = { platform: "linux", home: fakeHome, root: fakeRoot, defaultRoot: fakeRoot, port: 4725, user: "bob" };

    const stubBin = path.join(fakeHome, ".orbit-swarm", "current", "bin", "swarm");
    fs.mkdirSync(path.dirname(stubBin), { recursive: true });
    fs.writeFileSync(stubBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

    const userRes = on(base);
    assert.equal(userRes.file, path.join(fakeHome, ".config/systemd/user/orbit-swarm.service"));
    assert.ok(fs.existsSync(userRes.file));
    assert.match(userRes.content, /^\[Unit\][\s\S]*StartLimitIntervalSec=60[\s\S]*StartLimitBurst=10[\s\S]*\[Service\]/m);
    assert.match(userRes.content, new RegExp("^WorkingDirectory=" + fakeRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "m"));
    assert.match(userRes.content, /^KillMode=process$/m);
    assert.match(userRes.content, /^Restart=on-failure$/m);
    assert.match(userRes.content, /^RestartSec=2$/m);
    assert.match(userRes.content, /^StartLimitBurst=10$/m);
    assert.match(userRes.content, /^LimitNOFILE=16384$/m);
    assert.match(userRes.content, /SWARM_SERVICE=1/);
    assert.match(userRes.lingerHint, /loginctl enable-linger bob/);

    if (process.platform === "linux") {
      try {
        execFileSync("systemd-analyze", ["--user", "verify", userRes.file], { stdio: "pipe" });
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
    }

    const bootRes = on({ ...base, boot: true });
    assert.ok(bootRes.file.startsWith(path.join(fakeRoot, "state")));
    assert.match(bootRes.content, /^User=bob$/m);
    assert.match(bootRes.content, /^KillMode=process$/m);
    assert.match(bootRes.content, /^OOMScoreAdjust=-500$/m);
    assert.equal(bootRes.commands.length, 2);
    assert.match(bootRes.commands[0], /^sudo cp .* \/etc\/systemd\/system\/orbit-swarm\.service$/);
    assert.match(bootRes.commands[1], /^sudo systemctl enable --now orbit-swarm\.service$/);
    assert.throws(() => on({ ...base, boot: true, user: "root" }), /non-root/);

    const removed = off(base);
    assert.equal(removed.removed, true);
    assert.equal(fs.existsSync(userRes.file), false);
  });

  test("side-by-side boards receive distinct service labels and XML/systemd escaping prevents injection", () => {
    const fakeHome = fs.mkdtempSync(path.join(root, "home-multi-"));
    const boardA = path.join(fakeHome, "board-a");
    const boardB = path.join(fakeHome, "board-b & <test>");
    const a = service.inspect({ platform: "darwin", home: fakeHome, root: boardA, defaultRoot: boardA });
    const b = service.inspect({ platform: "darwin", home: fakeHome, root: boardB, defaultRoot: boardA });
    assert.notEqual(a.label, b.label);
    assert.notEqual(a.userUnit, b.userUnit);

    const plist = renderPlist({ label: b.label, root: boardB, port: 4725 });
    assert.match(plist, /board-b &amp; &lt;test&gt;/);
    assert.throws(() => renderSystemd({ unitName: "orbit-swarm.service", root: "/tmp/bad\nExecStart=/bin/sh", port: 4725 }), /newlines/);
  });

  test("K2 a failed service stop leaves its unit for diagnosis", () => {
    const home = fs.mkdtempSync(path.join(root, "service-stop-"));
    const options = { platform: "linux", home, root: path.join(home, "work") };
    const unit = on(options);
    const exec = (_, args) => { if (args.includes("disable")) throw Error("manager refused the stop"); };
    assert.throws(() => off({ ...options, apply: true, exec }), /manager refused/);
    assert.equal(fs.readFileSync(unit.file, "utf8"), unit.content);
  });

  test("stable current/bin/swarm launcher and production control runner invoke launchctl/systemctl via recording exec", () => {
    const fakeHome = fs.mkdtempSync(path.join(root, "home-ctrl-"));
    const swarmHome = path.join(fakeHome, ".orbit-swarm");
    const fakeRoot = path.join(swarmHome, "data");

    // macOS recording runner
    const macCalls = [];
    const macExec = (cmd, args) => macCalls.push([cmd, ...args]);
    const macOpts = { platform: "darwin", home: fakeHome, root: fakeRoot, defaultRoot: fakeRoot, swarmHome, apply: true, exec: macExec, uid: 501 };
    const macOn = on(macOpts);
    assert.ok(macOn.content.includes(path.join(swarmHome, "current/bin/swarm")));
    assert.ok(macCalls.some(c => c[0] === "launchctl" && c[1] === "bootstrap" && c[2] === "gui/501"));
    off(macOpts);
    assert.ok(macCalls.some(c => c[0] === "launchctl" && c[1] === "bootout" && c[2] === "gui/501/dev.orbit-labs.swarm"));

    // Linux recording runner
    const linCalls = [];
    const linExec = (cmd, args) => linCalls.push([cmd, ...args]);
    const linOpts = { platform: "linux", home: fakeHome, root: fakeRoot, defaultRoot: fakeRoot, swarmHome, apply: true, exec: linExec };
    const linOn = on(linOpts);
    assert.ok(linOn.content.includes(path.join(swarmHome, "current/bin/swarm")));
    assert.ok(linCalls.some(c => c[0] === "systemctl" && c[2] === "enable" && c[3] === "--now"));
    off(linOpts);
    assert.ok(linCalls.some(c => c[0] === "systemctl" && c[2] === "disable" && c[3] === "--now"));
  });

  test("custom --label names LaunchAgent and systemd units safely and rejects traversal", () => {
    const fakeHome = fs.mkdtempSync(path.join(root, "home-label-"));
    const fakeRoot = path.join(fakeHome, "board");
    const macOpts = { platform: "darwin", home: fakeHome, root: fakeRoot, defaultRoot: fakeRoot, port: 4730, user: "alice", label: "org.example.swarm-receiver" };
    const added = on(macOpts);
    assert.equal(added.label, "org.example.swarm-receiver");
    assert.equal(added.file, path.join(fakeHome, "Library/LaunchAgents/org.example.swarm-receiver.plist"));
    assert.match(added.content, /<key>Label<\/key><string>org\.example\.swarm-receiver<\/string>/);
    assert.match(added.content, /<key>SWARM_PORT<\/key><string>4730<\/string>/);
    if (process.platform === "darwin") {
      execFileSync("/usr/bin/plutil", ["-lint", added.file], { stdio: "pipe" });
    }
    assert.equal(off(macOpts).removed, true);
    const linOpts = { platform: "linux", home: fakeHome, root: fakeRoot, defaultRoot: fakeRoot, port: 4740, user: "alice", label: "org.example.swarm" };
    assert.equal(inspect(linOpts).unitName, "org.example.swarm.service");
    for (const bad of ["../escape", "a/b", "org.example.plist", "has space", ""]) {
      if (bad) assert.throws(() => inspect({ ...macOpts, label: bad }), /invalid service label/);
    }
  });
});
