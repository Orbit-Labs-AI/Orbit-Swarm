import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const fail = text => { throw Object.assign(new Error("wall: " + text), { why: "wall" }); };
const real = file => fs.realpathSync(file);
const quote = value => JSON.stringify(value);

async function occupied(own) {
  const { stdout } = await promisify(execFile)("/usr/sbin/lsof", ["-nP", "-iTCP", "-iUDP", "-F", "Pn"],
    { timeout: 3000, maxBuffer: 16 << 20 });
  const ports = new Set();
  let protocol;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("P")) protocol = line.slice(1).toLowerCase();
    const port = /^n.*?:(\d+)(?:->|$)/.exec(line)?.[1];
    if (port && (protocol === "tcp" || protocol === "udp") && !own.includes(+port)) ports.add(protocol + ":" + port);
  }
  return [...ports].map(pair => {
    const [protocol, port] = pair.split(":");
    return '(deny network-outbound (remote ' + protocol + ' "localhost:' + port + '"))';
  });
}

async function mac({ writable, readable, sockets, denyRead = [], net, ports = [], proxyPort }) {
  const rules = [
    "(version 1)", "(allow default)", "(deny file-write*)",
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/ptmx") (regex #"^/dev/ttys[0-9]+$") (literal "/dev/stderr") (literal "/dev/stdout") (literal "/dev/fd/1") (literal "/dev/fd/2"))',
    '(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/tmp") (subpath "/private/var/folders"))',
    ...denyRead.map(file => "(deny file-read* (subpath " + quote(file) + "))"),
    '(allow file-read-metadata (subpath "/Users") (subpath "/private/tmp") (subpath "/private/var/folders"))',
    ...denyRead.map(file => "(allow file-read-metadata (subpath " + quote(file) + "))"),
    "(deny mach-lookup)",
    "(deny appleevent-send)",
    "(deny lsopen)",
    "(deny distributed-notification-post)",
    '(allow mach-lookup (global-name "com.apple.system.logger") (global-name "com.apple.system.notification_center") (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.opendirectoryd.membership") (global-name "com.apple.bsd.dirhelper"))',
    ...(net === "all" ? ['(allow mach-lookup (global-name "com.apple.dnssd.service") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.SystemConfiguration.DNSConfiguration") (global-name "com.apple.trustd.agent"))'] : []),
    ...(Array.isArray(net) ? ['(allow mach-lookup (global-name "com.apple.trustd.agent"))'] : []),
    ...writable.map(file => "(allow file-write* (subpath " + quote(file) + "))"),
    ...[...writable, ...readable].map(file => "(allow file-read* (subpath " + quote(file) + "))"),
    ...sockets.map(file => "(allow file-read* (literal " + quote(file) + "))"),
  ];
  if (net !== "all") {
    rules.push("(deny network*)");
    if (Array.isArray(net)) rules.push('(allow network-outbound (remote tcp "localhost:' + proxyPort + '"))');
    if (net === "local") rules.push(
      "(allow network-bind network-inbound)",
      '(allow network-outbound (remote tcp "localhost:*"))',
      '(allow network-outbound (remote udp "localhost:*"))',
      ...await occupied(ports));
  }
  rules.push("(deny network-outbound (remote unix-socket))");
  if (net === "all") rules.push('(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))');
  for (const file of writable) rules.push("(allow network* (remote unix-socket (subpath " + quote(file) + ")))");
  for (const file of sockets) rules.push("(allow network-outbound (remote unix-socket (path-literal " + quote(file) + ")))");
  const profile = rules.join("\n");
  return argv => ["/usr/bin/nice", "-n", "5", "/usr/bin/sandbox-exec", "-p", profile, ...argv];
}

const gib = memory => Math.floor(memory * 2 ** 30);

// A user scope can accept properties even when the controller was not delegated.
const scope = `set -eu
IFS=: read -r hierarchy controllers group < /proc/self/cgroup
test "$hierarchy" = 0
base=/sys/fs/cgroup$group
read -r memory < "$base/memory.max"
read -r swap < "$base/memory.swap.max"
read -r tasks < "$base/pids.max"
read -r quota period < "$base/cpu.max"
test "$memory" -le "$1"
test "$swap" -eq 0
test "$tasks" -le 512
test "$quota" -gt 0
test "$((quota * 100))" -le "$((period * $2))"
shift 2
exec "$@"`;

const SYSTEM_TREES = ["/usr", "/bin", "/sbin", "/lib", "/lib64"];
const linuxProbeCache = new Map();

function nodeRuntimeTree() {
  try {
    const exe = real(process.execPath);
    if (SYSTEM_TREES.some(root => exe === root || exe.startsWith(root + "/"))) return null;
    const binDir = path.dirname(exe);
    return path.basename(binDir) === "bin" ? path.dirname(binDir) : binDir;
  } catch { return null; }
}

function systemdUserEnv(baseEnv = process.env) {
  const extra = {};
  for (const k of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) {
    if (baseEnv?.[k]) extra[k] = baseEnv[k];
  }
  if (!extra.XDG_RUNTIME_DIR && !extra.DBUS_SESSION_BUS_ADDRESS && process.platform === "linux" && typeof process.getuid === "function") {
    const dir = "/run/user/" + process.getuid();
    if (fs.existsSync(path.join(dir, "bus"))) extra.XDG_RUNTIME_DIR = dir;
  }
  return extra;
}

export function wallEnv(argv, env, hostEnv = process.env) {
  if (argv?.[0] !== "systemd-run") return env;
  const user = systemdUserEnv(hostEnv);
  if (!user.XDG_RUNTIME_DIR && !user.DBUS_SESSION_BUS_ADDRESS) return env;
  const next = { ...env };
  for (const [k, v] of Object.entries(user)) if (!next[k]) next[k] = v;
  return next;
}

export async function probeLinuxWall({ bwrap = "bwrap", systemdRun = "systemd-run", env = process.env } = {}) {
  const probeEnv = { ...env, ...(!env?.XDG_RUNTIME_DIR && !env?.DBUS_SESSION_BUS_ADDRESS ? systemdUserEnv(env) : {}) };
  const key = JSON.stringify([bwrap, systemdRun, probeEnv.PATH ?? "", probeEnv.XDG_RUNTIME_DIR ?? "", probeEnv.DBUS_SESSION_BUS_ADDRESS ?? ""]);
  if (linuxProbeCache.has(key)) return linuxProbeCache.get(key);
  const exec = promisify(execFile);
  let result;
  try {
    await exec(bwrap, ["--version"], { timeout: 2000, env: probeEnv });
  } catch (err) {
    result = err.code === "ENOENT"
      ? { ok: false, code: "bwrap", why: "no bubblewrap (bwrap) on this machine; install bubblewrap or use a container environment" }
      : { ok: false, code: "bwrap", why: "bubblewrap (bwrap) failed: " + (err.stderr?.trim().split("\n")[0] || err.message) };
    linuxProbeCache.set(key, result);
    return result;
  }
  const probeArgs = [
    "--user", "--scope", "--quiet",
    "-p", "MemoryMax=" + gib(1), "-p", "MemorySwapMax=0", "-p", "CPUQuota=100%", "-p", "TasksMax=512",
    "/bin/sh", "-c", scope, "scope", String(gib(1)), "100",
    bwrap, "--die-with-parent", "--new-session", "--unshare-all", "--cap-drop", "ALL",
    "--unsetenv", "XDG_RUNTIME_DIR", "--unsetenv", "DBUS_SESSION_BUS_ADDRESS",
    "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
    "--ro-bind-try", "/usr", "/usr", "--ro-bind-try", "/bin", "/bin", "--ro-bind-try", "/sbin", "/sbin",
    "--ro-bind-try", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64",
    "--remount-ro", "/", "--", "/bin/sh", "-c", ":"
  ];
  try {
    await exec(systemdRun, probeArgs, { timeout: 3000, env: probeEnv });
    result = { ok: true };
  } catch (err) {
    const lines = (err.stderr || err.message || "").trim().split("\n").map(l => l.trim()).filter(Boolean);
    const bwrapLine = lines.find(l => /RTM_NEWADDR|uid map|unshare|Operation not permitted|Permission denied|userns|bwrap:/i.test(l));
    const detail = bwrapLine ?? lines[0] ?? "";
    if (err.code === "ENOENT") {
      result = { ok: false, code: "systemd", why: "systemd-run is unavailable on this machine; Linux isolation requires systemd user scopes or a container environment" };
    } else if (bwrapLine) {
      result = { ok: false, code: "apparmor", why: "bubblewrap cannot create an isolated namespace (" + detail + "); allow /usr/bin/bwrap userns (e.g. AppArmor profile on Ubuntu 24.04+) or use a container environment" };
    } else {
      result = { ok: false, code: "systemd", why: "systemd user scope with cgroup v2 delegation (cpu, memory, pids) is unavailable" + (detail ? ": " + detail : "") };
    }
  }
  linuxProbeCache.set(key, result);
  return result;
}

const APPARMOR_BWRAP_PROFILE = [
  "  sudo tee /etc/apparmor.d/bwrap > /dev/null <<'END'",
  "  abi <abi/4.0>,",
  "  include <tunables/global>",
  "  profile bwrap /usr/bin/bwrap flags=(unconfined) {",
  "    userns,",
  "    include if exists <local/bwrap>",
  "  }",
  "  END",
  "  sudo systemctl reload apparmor"
].join("\n");

export function linuxWallHint(probe, lang = "en") {
  const why = probe?.why ?? "Linux isolation is unavailable";
  const zh = lang === "zh";
  const apparmor = probe?.code === "apparmor" || /userns|apparmor|uid map|unshare|RTM_NEWADDR|Operation not permitted|Permission denied|bwrap:/i.test(why);
  if (apparmor) {
    return zh
      ? "Linux 隔离不可用：" + why + "\n在 Ubuntu 24.04+ 上，请为 /usr/bin/bwrap 添加 AppArmor 配置以放行 userns：\n" + APPARMOR_BWRAP_PROFILE
      : "Linux isolation unavailable: " + why + "\nOn Ubuntu 24.04+, allow /usr/bin/bwrap user namespaces in AppArmor:\n" + APPARMOR_BWRAP_PROFILE;
  }
  if (probe?.code === "bwrap" || /no bubblewrap/i.test(why)) {
    return zh
      ? "Linux 隔离不可用：" + why + "\n安装 bubblewrap：sudo apt install bubblewrap"
      : "Linux isolation unavailable: " + why + "\nInstall bubblewrap: sudo apt install bubblewrap";
  }
  return zh ? "Linux 隔离不可用：" + why : "Linux isolation unavailable: " + why;
}

const LINUX_UNSET = ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY",
  "XAUTHORITY", "SSH_AUTH_SOCK", "GPG_AGENT_INFO", "SESSION_MANAGER"];

function linux({ writable, readable, sockets, cwd, net, memory, cores, runtimeTree }) {
  const args = ["systemd-run", "--user", "--scope", "--quiet", "-p", "MemoryMax=" + gib(memory),
    "-p", "MemorySwapMax=0", "-p", "CPUQuota=" + Math.ceil(100 * cores) + "%", "-p", "TasksMax=512",
    "/bin/sh", "-c", scope, "scope", String(gib(memory)), String(Math.ceil(100 * cores)),
    "bwrap", "--die-with-parent", "--new-session", "--unshare-all", "--cap-drop", "ALL",
    ...LINUX_UNSET.flatMap(name => ["--unsetenv", name]),
    "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--dir", "/home", "--dir", "/root",
    "--dir", "/run", "--dir", "/var/tmp"];
  if (net === "all") args.push("--share-net");
  const systemFiles = [...SYSTEM_TREES, "/etc/ld.so.cache", "/etc/ssl/certs", "/etc/hosts", ...(net === "all" ? ["/etc/resolv.conf"] : [])];
  for (const file of systemFiles) {
    args.push("--ro-bind-try", file, file);
  }
  if (runtimeTree) args.push("--ro-bind-try", runtimeTree, runtimeTree);
  for (const file of [...readable, ...sockets]) args.push("--ro-bind", file, file);
  for (const file of writable) args.push("--bind", file, file);
  args.push("--remount-ro", "/", "--chdir", cwd, "--");
  return argv => [...args, ...argv];
}

function container({ image, writable, readable, sockets, cwd, net, memory, cores, name, network, runtime = "docker", processes = 512 }) {
  if (!/^[\w][\w./:-]*@sha256:[0-9a-f]{64}$/.test(image)) fail("expected a pinned image digest");
  if (runtime !== "docker" && runtime !== "podman") fail("unknown runtime");
  const args = [runtime, "run", "--rm", "--pull=never", "--read-only", "--tmpfs", "/tmp",
    "--network", net === "all" ? "bridge" : net === "local" && network ? network : "none",
    "--cpus", String(cores), "--memory", String(gib(memory)), "--memory-swap", String(gib(memory)),
    "--pids-limit", String(processes), "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--user", (process.getuid() || 65534) + ":" + (process.getgid() || 65534), "-w", cwd];
  if (name) args.push("--name", name, "--label", "swarm.run=" + name);
  for (const file of [...readable, ...sockets, ...writable]) {
    if (file.includes(",")) fail("invalid mount path");
    args.push("--mount", "type=bind,src=" + file + ",dst=" + file + (writable.includes(file) ? "" : ",readonly"));
  }
  return ([exe, ...tail], vars = {}) => [...args, ...Object.keys(vars).flatMap(key => ["--env", key]),
    ...exe ? ["--entrypoint", exe] : [], image, ...tail];
}

export function guarantees({ platform = process.platform, image, net = "none", shared, secrets = [], hard = [] }) {
  const native = platform === "darwin" && !image;
  const holds = { time: "kept", memory: native ? "watched" : "kept", processes: native ? "watched" : "kept",
    cores: native ? "asked" : "kept", left: native ? "watched" : "kept", files: "kept", read: "kept", write: "kept", disk: "watched",
    net: net === "all" ? "open" : native && net === "local" ? "watched" : "kept",
    inbound: net === "all" || native && net === "local" ? "open" : "kept" };
  const required = shared || secrets.length ? [...hard, "left", "files", "net", "inbound"] : hard;
  for (const what of required) if (holds[what] !== "kept") fail("cannot enforce " + what);
  return holds;
}

export async function wall(options) {
  const { platform = process.platform, place, temp, agent, door, store, reads, image, relay, shared,
    net = "none", read = [], write = [], memory, cores } = options;
  const native = platform === "darwin" && !image;
  if (!native && !image && platform !== "linux") fail("unsupported platform");
  if (door && !agent) fail("checks have no door");
  if (![cores, memory].every(n => Number.isFinite(n) && n > 0)) fail("missing resource limits");
  if (!["none", "local", "all"].includes(net) && !(Array.isArray(net) && net.length && (native ? Number.isInteger(options.proxyPort) && options.proxyPort > 0 && options.proxyPort < 65536 : relay))) fail("network policy unavailable");
  const holds = guarantees(options);
  const root = real(place);
  const writableList = options.readOnly ? [] : [root];
  if (options.home) writableList.push(real(options.home));
  if (temp) writableList.push(real(temp));
  if (agent && options.agentFolder) writableList.push(real(options.agentFolder));
  if (agent && !shared) for (const file of write) writableList.push(real(file));
  const writable = [...new Set(writableList)];
  const readableList = read.map(real);
  if (options.readOnly) readableList.push(root);
  if (store && !reads) readableList.push(real(store));
  const readable = [...new Set(readableList)].filter(file => !writable.includes(file));
  const sockets = [...new Set([door, relay].filter(Boolean).map(real))];
  const denyRead = [...new Set((options.denyRead ?? []).filter(Boolean).map(real))].filter(file => file !== path.parse(file).root);
  const cwd = real(options.cwd ?? place);
  if (cwd !== root && !cwd.startsWith(root + path.sep)) fail("cwd outside the place");
  if (!native && !image && platform === "linux" && options.platform == null && options.probe !== false) {
    const check = await probeLinuxWall({ env: options.env ?? process.env });
    if (!check.ok) fail(check.why);
  }
  const runtimeTree = !native && !image && platform === "linux" && options.platform == null ? nodeRuntimeTree() : null;
  const plan = { ...options, net, writable, readable, sockets, denyRead, cwd, runtimeTree };
  const wrap = native ? await mac(plan) : image ? container(plan) : linux(plan);
  return { wrap, holds };
}
