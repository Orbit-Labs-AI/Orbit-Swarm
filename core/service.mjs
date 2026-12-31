import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_ROOT, HOME, PORT, ROOT } from "./paths.mjs";
import { writeAtomic } from "./snapshot.mjs";

function xmlEscape(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function shellQuote(value) {
  const str = String(value);
  return /^[\w@%+=:,./-]+$/.test(str) ? str : "'" + str.replaceAll("'", "'\\''") + "'";
}


export function validateServiceLabel(label) {
  const value = String(label ?? "").trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,127}$/i.test(value) || value.includes("..") || /\.(?:plist|service)$/i.test(value)) {
    throw Error("invalid service label: use letters, digits, dots, underscores, or hyphens");
  }
  return value;
}

export function instanceIdentity({ root = ROOT, defaultRoot = DEFAULT_ROOT, instance, label } = {}) {
  if (label != null && String(label).trim() !== "") {
    const custom = validateServiceLabel(label);
    return { suffix: "", label: custom, unitName: custom + ".service" };
  }
  const absolute = path.resolve(root);
  const tag = instance && String(instance).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
  const suffix = !instance && absolute === path.resolve(defaultRoot) ? "" : tag || hash("sha256", absolute).slice(0, 8);
  return { suffix, label: "dev.orbit-labs.swarm" + (suffix && "." + suffix),
    unitName: "orbit-swarm" + (suffix && "-" + suffix) + ".service" };
}

export function stableLauncher(swarmHome, home = HOME) {
  return path.join(swarmHome || path.join(home, ".orbit-swarm"), "current/bin/swarm");
}

function defaultSwarmHome(options) {
  if (options.swarmHome) return options.swarmHome;
  if (options.home) return path.join(options.home, ".orbit-swarm");
  return process.env.SWARM_HOME || path.join(HOME, ".orbit-swarm");
}

function configuration(options) {
  const { root = ROOT, port = PORT, boot, user, launcher } = options;
  const swarmHome = defaultSwarmHome(options);
  if (boot && (!/^[a-z_][a-z0-9_.-]{0,63}$/i.test(user ?? "") || user === "root")) {
    throw Error("boot service must specify a valid non-root user");
  }
  const bin = launcher || stableLauncher(swarmHome);
  const env = { SWARM_HOME: swarmHome, SWARM_ROOT: root, SWARM_PORT: String(port), SWARM_SERVICE: "1" };
  if ([root, bin, ...Object.values(env)].some(value => /[\r\n\0]/.test(value))) throw Error("service values must not contain newlines");
  if (!path.isAbsolute(root) || !path.isAbsolute(bin)) throw Error("service paths must be absolute");
  return { root, env, bin };
}

export function renderPlist(options) {
  const { root, env, bin } = configuration(options);
  const field = (key, value) => `<key>${key}</key><string>${xmlEscape(value)}</string>`;
  const log = name => path.join(root, "state/logs/service." + name + ".log");
  env.PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  ${field("Label", options.label)}
  ${options.boot ? field("UserName", options.user) : ""}
  <key>ProgramArguments</key><array><string>${xmlEscape(bin)}</string><string>keep</string></array>
  ${field("WorkingDirectory", root)}
  <key>EnvironmentVariables</key><dict>
    ${Object.entries(env).map(([k,v]) => field(k, v)).join("\n    ")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>SoftResourceLimits</key><dict><key>NumberOfFiles</key><integer>16384</integer></dict>
  ${field("StandardOutPath", log("out"))}
  ${field("StandardErrorPath", log("err"))}
</dict></plist>
`;
}

export function renderSystemd(options) {
  const { root, bin, env } = configuration(options);
  const quote = value => JSON.stringify(value.replaceAll("%", "%%"));
  return [
    "[Unit]", `Description=Orbit Swarm Keeper (${options.unitName})`, "After=network-online.target",
    "Wants=network-online.target", "StartLimitIntervalSec=60", "StartLimitBurst=10", "",
    "[Service]", "Type=simple", ...(options.boot ? ["User=" + options.user, "OOMScoreAdjust=-500"] : []),
    "WorkingDirectory=" + root.replaceAll("%", "%%"), "ExecStart=" + quote(bin.replaceAll("$", () => "$$")) + " keep",
    ...Object.entries(env).map(([k, v]) => "Environment=" + quote(k + "=" + v)),
    "KillMode=process", "Restart=on-failure", "RestartSec=2", "LimitNOFILE=16384", "",
    "[Install]", "WantedBy=" + (options.boot ? "multi-user" : "default") + ".target", ""
  ].join("\n");
}

export function inspect(options = {}) {
  const { platform = process.platform, home = HOME, root = ROOT, port = PORT, user, launcher } = options;
  const swarmHome = defaultSwarmHome(options);
  if (!["darwin", "linux"].includes(platform)) throw Error("unsupported service platform: " + platform);
  const mac = platform === "darwin", names = instanceIdentity(options);
  const owner = user ?? os.userInfo().username, label = names.label;
  const unitName = mac ? label + ".plist" : names.unitName;
  const userUnit = path.join(home, mac ? "Library/LaunchAgents" : ".config/systemd/user", unitName);
  const bootUnit = path.join(mac ? "/Library/LaunchDaemons" : "/etc/systemd/system", unitName);
  const stagedBootUnit = path.join(root, "state", unitName.replace(/\.(plist|service)$/, ".boot.$1"));
  const bootCommands = ["sudo cp " + shellQuote(stagedBootUnit) + " " + shellQuote(bootUnit),
    mac ? "sudo launchctl bootstrap system " + shellQuote(bootUnit) : "sudo systemctl enable --now " + unitName];
  const stopCommands = [mac ? "sudo launchctl bootout system/" + label : "sudo systemctl disable --now " + unitName,
    "sudo rm -f " + shellQuote(bootUnit)];
  return { platform, home, root, port, owner, swarmHome, label, unitName, userUnit, bootUnit, stagedBootUnit,
    bootCommands, stopCommands, launcher: launcher || stableLauncher(swarmHome),
    installed: fs.existsSync(userUnit), bootInstalled: fs.existsSync(bootUnit), stagedBootExists: fs.existsSync(stagedBootUnit),
    lingerHint: mac ? null : "loginctl enable-linger " + shellQuote(owner) };
}

export function controlUserService(action, info, { exec = execFileSync, uid = process.getuid() } = {}) {
  const run = (name, ...args) => exec(name, args, { stdio: "pipe", timeout: 10000 });
  const loaded = action === "on";
  if (!loaded && action !== "off") throw Error("unsupported control action " + action);
  if (info.platform === "darwin") {
    const domain = "gui/" + uid;
    if (info.installed) {
      try { run("launchctl", "bootout", domain + "/" + info.label); }
      catch (error) {
        if (!/could not find service|no such process/i.test(String(error.stderr))) throw error;
      }
    }
    if (loaded) run("launchctl", "bootstrap", domain, info.userUnit);
    return { loaded, domain };
  }
  if (info.platform !== "linux") throw Error("unsupported service platform");
  if (!loaded && info.installed) run("systemctl", "--user", "disable", "--now", info.unitName);
  run("systemctl", "--user", "daemon-reload");
  if (loaded) run("systemctl", "--user", "enable", "--now", info.unitName);
  return { loaded };
}

function render(info, boot) {
  const renderer = info.platform === "darwin" ? renderPlist : renderSystemd;
  return renderer({ ...info, boot, user: info.owner });
}

export function show(options = {}) {
  const info = inspect(options);
  const status = yes => yes ? "present" : "not installed";
  const say = [`service (${info.platform}): ${info.unitName}`,
    `user unit: ${info.userUnit} (${status(info.installed)})`, `boot unit: ${info.bootUnit} (${status(info.bootInstalled)})`,
    ...(info.lingerHint ? ["headless user boot: " + info.lingerHint] : [])].join("\n");
  return { ...info, content: render(info, options.boot), say, next: [info.installed ? "swarm service off" : "swarm service on"] };
}

function change(action, options) {
  const info = inspect(options), boot = Boolean(options.boot), enable = action === "on";
  const file = boot ? info.stagedBootUnit : info.userUnit;
  const content = enable && render(info, boot);
  const run = options.runControl ?? (options.apply && controlUserService);
  const removed = fs.existsSync(file);
  if (enable) {
    if (!boot) {
      for (const dir of [info.root, path.join(info.root, "state"), path.join(info.root, "state/logs")]) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.chmodSync(dir, 0o700);
      }
    }
    writeAtomic(file, content, 0o644);
    if (run && !boot) fs.rmSync(path.join(info.root, "state/hub.down"), { force: true });
  }
  const control = !boot && run ? run(action, info, options) : null;
  if (!enable) fs.rmSync(file, { force: true });
  if (boot) {
    const commands = enable ? info.bootCommands : info.stopCommands;
    const label = enable ? "Wrote non-root boot unit to " + file
      : removed ? "Removed staged boot unit " + file : "No staged boot unit found.";
    const instructions = enable ? "Inspect it, then run these two commands to enable boot startup:"
      : "If installed at system level, run these two commands to remove it:";
    return { ...info, boot, commands, next: commands, ...(enable ? { file, content } : { removed }),
      say: [label, instructions, ...commands.map(s => "  " + s)].join("\n") };
  }
  if (!enable) return { ...info, boot, installed: false, removed, control,
    say: removed ? "Removed user service unit " + file : "No user service unit at " + file,
    next: info.bootInstalled ? info.stopCommands : ["swarm service on"] };
  const activate = info.platform === "darwin" ? "launchctl bootstrap gui/$(id -u) " + shellQuote(file)
    : "systemctl --user daemon-reload && systemctl --user enable --now " + shellQuote(info.unitName);
  const say = ["Wrote user service unit to " + file,
    ...(info.lingerHint ? ["For headless boot without login: " + info.lingerHint] : []), "Activate with: " + activate].join("\n");
  return { ...info, boot, installed: true, file, control, content, say, next: [activate] };
}

export const on = (options = {}) => change("on", options);
export const off = (options = {}) => change("off", options);
export const service = { inspect, show, on, off, renderPlist, renderSystemd, instanceIdentity, stableLauncher, controlUserService };
