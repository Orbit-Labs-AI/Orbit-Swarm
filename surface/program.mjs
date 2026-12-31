import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { exitCode, fail } from "../core/answer.mjs";
import { checkStop, CODE, pathsFor, PORT, portFromEnv, SOCKET, STATE } from "../core/paths.mjs";
import { PROTOCOL, readJsonSafe } from "../core/release.mjs";
import { service } from "../core/service.mjs";
import { languageOf } from "../core/words.mjs";
import { canonicalPath, currentVersion, failure } from "./installation.mjs";
import { parse } from "./line.mjs";
import { detachRoot, uninstallSwarm } from "./uninstall.mjs";
import { updateSwarm } from "./update.mjs";

export { exportBundle } from "./bundle.mjs";
export { registerRoot } from "./installation.mjs";
export { reconcileUpdate, reportHubReady, reportWatchFailure, reportWatchProgress } from "./switch.mjs";
export { rollbackUpdate, updateSwarm } from "./update.mjs";
export { detachRoot, uninstallSwarm };

function serviceOptions({ home, root, userHome, platform, boardId, boot, loadUnit, control, label, port }) {
  const paths = pathsFor({ home, root, userHome });
  return {
    root: canonicalPath(paths.root), defaultRoot: canonicalPath(path.join(paths.home, "data")),
    home: path.resolve(userHome ?? path.dirname(paths.home)), swarmHome: paths.home, platform, boot,
    ...(port != null && Number.isInteger(port) ? { port } : {}),
    ...(label ? { label } : {}),
    instance: boardId === "default" || boardId === "work" ? undefined : boardId,
    runControl: loadUnit ? (verb, info) => loadUnit(verb, info.userUnit) : control ? service.controlUserService : undefined
  };
}

export const inspectService = options => service.show(serviceOptions(options));

export async function runService(action = "show", options = {}) {
  const opts = serviceOptions(options);
  if (action === "show") return { ok: true, ...service.show(opts) };
  if (!["on", "off"].includes(action)) throw failure(`unknown service action: ${action} (use show, on, or off)`, 2);
  return { ok: true, mode: opts.boot ? "boot" : "user", ...service[action](opts) };
}

export function versionInfo(options = {}) {
  const paths = pathsFor(options);
  const pkg = readJsonSafe(path.join(CODE, "package.json"));
  return {
    version: currentVersion(paths) ?? pkg.version, package: pkg.version,
    protocol: [PROTOCOL.major, PROTOCOL.min, PROTOCOL.max], node: process.version,
    channel: readJsonSafe(paths.installFile)?.channel ?? "stable"
  };
}

export const OFFLINE_COMMANDS = {
  join: {
    offline: true, say: "Join a trusted server with a one-time invitation and this device’s own key",
    args: "<code> --name --store:(keychain,file)=keychain", right: "own", eg: ["swarm join CODE --name laptop"]
  },
  version: {
    offline: true, say: "installed version, protocol range, Node version and active channel",
    args: "", right: "see", eg: ["swarm version"]
  },
  update: {
    offline: true, say: "check, stage, verify, trial, switch, roll back or export offline bundle",
    about: {
      to: "Target release version to install",
      from: "Release URL or local mirror directory",
      back: "Roll back to the previously installed version",
      check: "Check whether an update is available without installing",
      all: "Switch all registered boards together"
    },
    args: "--to --channel:(stable,beta) --from:text --back:flag --check:flag --bundle:local --all:flag",
    right: "own", eg: ["swarm update --check", "swarm update --back", "swarm update --bundle ./mirror"]
  },
  uninstall: {
    offline: true, say: "cleanly uninstall owned files or detach a stopped board registration",
    about: {
      "confirm-path": "The exact board path to detach",
      "keep-data": "Keep board data (default)",
      "remove-data": "Also delete board data, worktrees and keychain entries",
      force: "Deprecated; does not bypass the unsaved git work audit"
    },
    args: "--detach:text --confirm-path:text --keep-data:flag --remove-data:flag --force:flag --yes:flag",
    right: "own", eg: ["swarm uninstall", "swarm uninstall --remove-data", "swarm uninstall --detach /path/to/board"]
  },
  service: {
    offline: true, say: "manage user startup service or prepare --boot system commands",
    about: { boot: "Print system boot service commands", control: "Apply the change to the running service", label: "Custom service label (such as org.example.swarm)" },
    args: "[action:(on,off,show)=show] --boot:flag --control? --label:text",
    right: "own", eg: ["swarm service show", "swarm service on", "swarm service on --boot"]
  },
  pi: {
    offline: true, say: "install, inspect, or drop the signed built-in Pi archive",
    about: { from: "Release URL or local mirror directory to install Pi from" },
    args: "<action:(install,show,drop)> --from:text",
    right: "own", eg: ["swarm pi install", "swarm pi show", "swarm pi drop"]
  },
  connect: {
    offline: true, say: "discover local harnesses, run cost-disclosed trial with consent, print next commands",
    about: { try: "Run a live trial call with consent (use --no-try to inspect only)", dir: "Configuration folder as <harness>=<folder> (e.g. claude=/path)" },
    args: "--try? --dir:text",
    right: "own", eg: ["swarm connect", "swarm connect --no-try"]
  },
  demo: {
    offline: true, say: "start an isolated zero-account demo swarm in a temporary folder",
    about: {
      port: "Local port for the demo board (picks a free port if omitted)",
      open: "Open the demo board in your browser (use --no-open to skip)",
      check: "Run the scripted end-to-end demo check without keeping the board open",
      keep: "Keep the temporary demo folder after exit instead of deleting it"
    },
    args: "--port:int --open? --check:flag --keep:flag",
    right: "own", eg: ["swarm demo", "swarm demo --no-open", "swarm demo --check"]
  },
  doctor: {
    offline: true, say: "check this computer, installation, server, board, and backups",
    about: {
      install: "Check only the offline installation files, permissions, and PATH",
      fix: "Apply safe automatic repairs (permissions, missing CLI link, stale backup)",
      drill: "Enable monthly fault drills on an isolated example; --no-drill turns them off",
      agent: "Prepare a masked offline diagnosis case for a registered harness"
    },
    args: "--install:flag --fix:flag --agent:text --drill:flag",
    right: "own", eg: ["swarm doctor", "swarm doctor --install", "swarm doctor --install --fix"]
  },
  top: {
    offline: true, say: "event-driven ANSI terminal dashboard over Unix socket stream",
    args: "--zone:zone --tab:(agents,tasks,mail)=agents",
    right: "see", eg: ["swarm top", "swarm top --zone core --tab tasks"]
  }
};

const table = { functions: Object.entries(OFFLINE_COMMANDS).map(([name, spec]) => ({ name, ...spec })) };
const reply = (json, text = JSON.stringify(json)) => ({ handled: true, exitCode: json?.ok === false ? 1 : 0, json, text });

function formatUpdateReply(data, opts, zh) {
  const lines = [];
  if (opts.bundle) {
    lines.push(zh
      ? `已导出 Orbit Swarm ${data.version} 离线安装包（共 ${data.files} 个文件，平台：${(data.targets ?? []).join("、")}），目录：${data.dir}。`
      : `Exported offline bundle for Orbit Swarm ${data.version} (${data.files} files; targets: ${(data.targets ?? []).join(", ")}) to ${data.dir}.`);
  } else if (opts.check) {
    if (data.upToDate) {
      lines.push(zh
        ? `Orbit Swarm ${data.current} 已是最新版本（通道 ${data.channel}）。`
        : `Orbit Swarm ${data.current} is up to date (channel ${data.channel}).`);
    } else {
      lines.push(zh
        ? `发现新版本 Orbit Swarm ${data.available}（当前 ${data.current}，通道 ${data.channel}）。`
        : `Orbit Swarm ${data.available} is available (installed ${data.current}, channel ${data.channel}).`);
      lines.push(zh ? "运行 swarm update 进行安装。" : "Run swarm update to install.");
      if (data.notes_url) lines.push((zh ? "发布说明：" : "Release notes: ") + data.notes_url);
    }
  } else if (opts.back) {
    lines.push(zh
      ? `已回退到 Orbit Swarm ${data.version}，更新后写入的内容均已保留。`
      : `Rolled back to Orbit Swarm ${data.version}. Work written since the update was kept.`);
  } else if (data.unchanged) {
    lines.push(zh
      ? `Orbit Swarm ${data.version} 已是最新版本。`
      : `Orbit Swarm ${data.version} is already up to date.`);
  } else if (data.idempotent) {
    lines.push(zh
      ? `从 ${data.from} 到 ${data.to} 的更新已处于 ${data.state} 状态。`
      : `Update from ${data.from} to ${data.to} is already ${data.state}.`);
  } else if (data.state === "watching") {
    lines.push(zh
      ? `已将 Orbit Swarm 从 ${data.from} 切换到 ${data.to}。正在观察运行中的看板 10 分钟，如出现故障将自动换回 ${data.from}。`
      : `Updated Orbit Swarm from ${data.from} to ${data.to}. Watching the running board for 10 minutes; if it falters, ${data.from} returns automatically.`);
  } else {
    lines.push(zh
      ? `已将 Orbit Swarm 从 ${data.from} 更新到 ${data.to}。`
      : `Updated Orbit Swarm from ${data.from} to ${data.to}.`);
  }
  for (const warning of data.warnings ?? []) lines.push((zh ? "注意：" : "Note: ") + warning);
  return lines.join("\n");
}

async function question(message) {
  using tty = createInterface({ input: process.stdin, output: process.stderr });
  return (await tty.question(message)).trim();
}

export async function showTerminalTelemetryNotice(env = process.env) {
  try {
    const { knock } = await import("../core/keep-control.mjs");
    const { socket } = pathsFor({ home: env.SWARM_HOME, root: env.SWARM_ROOT ?? env.ORBIT_SWARM_ROOT, userHome: env.HOME });
    const clientEnv = {};
    for (const key of ["DO_NOT_TRACK", "SWARM_TELEMETRY", "CI", "SWARM_DEMO", "NODE_TEST_CONTEXT", "SWARM_TEST"]) {
      if (env[key] != null && String(env[key]).trim() !== "") clientEnv[key] = env[key];
    }
    const reply = await knock("/api/telemetry/notice", { surface: "terminal", lang: languageOf(env), env: clientEnv },
      { socket, signal: AbortSignal.timeout(2000) });
    if (reply?.status !== 200) return null;
    const data = JSON.parse(reply.text);
    return data?.shown && data.text ? data.text : null;
  } catch {
    return null;
  }
}

export async function syncConnectHub(active, found = []) {
  for (const h of found ?? []) {
    if (h.configDir) await active.do("harness.set", { id: h.id, dir: h.configDir });
  }
  const existing = await Promise.resolve().then(() => active.read("harnesses", { all: true })).catch(() => []);
  const tracked = new Set((existing ?? []).filter(h => ["good", "trying", "bad"].includes(h.state)).map(h => h.id));
  const ids = new Set([
    ...found.filter(h => h.signedIn).map(h => h.id),
    ...[...tracked].filter(id => found.some(h => h.id === id) || (existing ?? []).some(h => h.id === id && h.state === "good"))
  ]);
  for (const id of ids) await active.do("harness.check", { id });
  return true;
}

export async function firstStart(active, env) {
  const { firstRunGuidance, installedHarnesses } = await import("./connect.mjs");
  const [hubHarnesses, opened, notice] = await Promise.all([
    active.read("harnesses"),
    active.do("open", { browser: false }).catch(() => null),
    showTerminalTelemetryNotice(env)
  ]);
  const harnesses = hubHarnesses?.length ? hubHarnesses : installedHarnesses({ pathEnv: env.PATH });
  const url = opened?.url ?? (PORT ? "http://127.0.0.1:" + PORT + "/" : "");
  const port = opened?.url ? Number(new URL(opened.url).port || PORT) : PORT;
  const guidance = firstRunGuidance({ url, signedLink: Boolean(opened?.url), port, harnesses,
    headless: !!env.SSH_CONNECTION || !!env.SSH_TTY, lang: languageOf(env) });
  return notice ? guidance + "\n\n" + notice : guidance;
}

export async function archive(active, { source, ref, destination, yes, interactive, signal, state = STATE, action = destination ? "server.export" : "server.fetch", confirm, digest, lang = languageOf(process.env) }) {
  const zh = lang === "zh";
  if (action === "server.export" && !yes) {
    const warning = zh ? "将来的擦除操作无法触及此归档。" : "Future erasures cannot reach this archive.";
    if (!interactive || !/^y(es)?$/i.test(await question(warning + (zh ? " 确认导出看板？[y/N] " : " Export the board? [y/N] "))))
      fail("usage", zh ? warning + " 如需确认，请运行 swarm server export <目录> --yes。" : warning + " To confirm, run swarm server export <directory> --yes.");
  }
  const { copyInto, validateExportDestination } = await import("../core/export.mjs");
  if (action === "server.fetch" && path.basename(source) === source) {
    const { listBackups } = await import("../core/backup.mjs");
    const known = listBackups(state, { limit: Infinity }).map(row => row.id);
    if (!known.includes(source)) fail("missing", known.length
      ? "Choose a backup from swarm server backups: " + known.slice(0, 6).join(", ")
      : "No verified local backups. Supply a backup directory.");
    source = path.join(state, "backups", source);
  }
  const local = destination ? validateExportDestination(destination) : fs.realpathSync(source);
  const key = "archive-" + crypto.randomUUID(), dir = path.join(state, key);
  fs.mkdirSync(dir, { mode: 0o700 });
  try {
    if (action === "server.inherit") {
      const file = path.join(local, "history.json");
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 32 * 1024 * 1024) fail("usage", "Choose a handover package.");
      fs.writeFileSync(path.join(dir, "history.json"), fs.readFileSync(file), { mode: 0o600, flag: "wx" });
    } else if (source) fs.writeFileSync(path.join(dir, "source"), local, { mode: 0o600 });
    const args = action === "server.handoff" ? (confirm ? { confirm } : {}) : action === "server.inherit" ? { digest }
      : destination ? { yes: true } : { backup: { name: "archive", text: key }, ref };
    const result = await active.do(action, args, { key, signal, idle: 300000 });
    if (destination && !result.preview) await copyInto(path.join(dir, "archive"), local);
    return result;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function demo(opts, ctx, env) {
  const { startDemo, waitForDemo } = await import("./demo.mjs");
  const stopped = Promise.withResolvers(), signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  let data;
  for (const signal of signals) process.on(signal, stopped.resolve);
  if (!ctx.json && !ctx.noWait) {
    process.stderr.write(languageOf(env) === "zh" ? "正在启动示例看板……\n" : "Starting demo board...\n");
  }
  try {
    data = await startDemo({ ...opts, env });
    const { url, loginUrl, dir, port, checkResult } = data;
    const info = { url, loginUrl, dir, port };
    if (opts.check || ctx.noWait) {
      const result = opts.check ? reply(checkResult, checkResult.say) : reply(info, data.say);
      return { ...result, demo: data };
    }
    console.log(ctx.json ? JSON.stringify(info) : data.say);
    await waitForDemo(data, stopped.promise);
    return { handled: true, exitCode: 0 };
  } finally {
    try {
      if (!ctx.noWait) await data?.stop();
    } finally {
      for (const signal of signals) process.off(signal, stopped.resolve);
    }
  }
}

export async function dispatchProgram(argv, ctx = {}) {
  const [cmd] = argv;
  if (!Object.hasOwn(OFFLINE_COMMANDS, cmd)) return { handled: false };
  let opts;
  try {
    opts = parse(table, argv).args;
  } catch (error) {
    if (error.error) error.exitCode = exitCode(error);
    throw error;
  }
  for (const [name, value] of Object.entries(opts)) {
    if (typeof value === "string" && !value.trim()) throw failure(`--${name} needs a value`, 2);
  }
  const env = ctx.env ?? process.env;
  const zh = languageOf(env) === "zh";
  const home = ctx.home ?? env.SWARM_HOME;
  const root = ctx.root ?? env.SWARM_ROOT;
  const userHome = ctx.userHome ?? env.HOME;
  const local = { home, root, userHome };
  const interactive = !!ctx.isTTY && !ctx.json;
  const ask = ctx.ask ?? question;
  const confirm = async prompt => interactive && /^y(es)?$/i.test(await ask(prompt + " [y/N] "));
  if (cmd === "join") {
    const { joinServer } = await import("./join.mjs");
    const result = await joinServer(pathsFor(local).boardDb, opts);
    const text = zh
      ? (result.waits
        ? `等待确认：${result.waits}\n请将这 6 位数字交给邀请人（或在已登录的本机设备上）运行 swarm member allow 确认。\n请运行 swarm up 启动看板，确认后将自动连接。`
        : result.state === "waits"
          ? "本设备正在等待确认。请运行 swarm up 启动看板，确认后将自动连接。"
          : `已作为 ${result.device} 加入。请运行 swarm up 启动。`)
      : (result.waits
        ? `Waiting for confirmation: ${result.waits}\nGive these six digits to your inviter (or confirm on your own signed-in device) with swarm member allow.\nStart the board with swarm up; it will connect once confirmed.`
        : result.state === "waits"
          ? "This device is waiting for confirmation. Start with swarm up; it will connect once confirmed."
          : "Joined as " + result.device + ". Start with swarm up.");
    return reply(result, text);
  }
  if (cmd === "version") {
    const data = versionInfo(local);
    const [major, min, max] = data.protocol;
    return reply(data, zh
      ? `orbit-swarm ${data.version}（Node ${data.node}，协议 ${major}/${min}-${max}，通道 ${data.channel}）`
      : `orbit-swarm ${data.version} (node ${data.node}, protocol ${major}/${min}-${max}, channel ${data.channel})`);
  }
  if (cmd === "service") {
    const port = env.SWARM_PORT != null && env.SWARM_PORT !== "" ? Number(env.SWARM_PORT) : undefined;
    const data = await runService(opts.action, { ...local, boot: opts.boot, control: opts.control !== false, label: opts.label, port });
    return reply(data, data.commands?.join("\n") ?? data.file ?? (zh
      ? `已安装自启动服务：${data.installed ? "是" : "否"}（${data.userUnit}）`
      : `installed: ${data.installed} (${data.userUnit})`));
  }
  if (cmd === "update") {
    const confirmWithdrawn = ({ version, why }) => confirm(zh ? `确认回退到已撤回的版本 ${version}（${why}）？` : `Roll back to withdrawn version ${version} (${why})?`);
    const data = await updateSwarm({ ...local, ...opts, confirmWithdrawn });
    return reply(data, formatUpdateReply(data, opts, zh));
  }
  if (cmd === "uninstall") {
    const serviceInspect = root => inspectService({ ...local, root });
    if (opts.detach !== undefined) {
      const targetRoot = opts.detach;
      let confirmPath = opts["confirm-path"];
      if (interactive && !fs.existsSync(targetRoot)) {
        confirmPath = await ask(zh ? `请输入已注册路径以解除 ${targetRoot} 的注册：` : `Type the registered path to detach ${targetRoot}: `);
      }
      const data = detachRoot({ home, userHome, targetRoot, confirmPath, serviceInspect });
      return reply(data, zh ? `已解除看板注册：${data.detached}` : `detached ${data.detached}`);
    }
    if (opts["confirm-path"]) throw failure("--confirm-path requires --detach", 2);
    const { runningAgents, down } = await import("../core/keep.mjs");
    const formatInventory = inv => {
      const lines = [];
      lines.push(zh
        ? `卸载盘点（${inv.roots.length} 块看板，运行中 Agent ${inv.agents.length} 个，钥匙串条目 ${inv.keychain.length} 个）：`
        : `Uninstall inventory (${inv.roots.length} board(s), ${inv.agents.length} running agent(s), ${inv.keychain.length} keychain entry/entries):`);
      for (const item of inv.items ?? []) {
        const tag = item.action === "remove" ? (zh ? "删除" : "REMOVE") : (zh ? "保留" : "KEEP");
        lines.push(`  [${tag}] (${item.kind}) ${item.path} — ${item.reason}`);
      }
      lines.push(zh ? "确认卸载 Orbit Swarm？" : "Uninstall Orbit Swarm?");
      return lines.join("\n");
    };
    const data = await uninstallSwarm({
      home, userHome, keepData: opts["keep-data"], removeData: opts["remove-data"],
      yes: opts.yes, serviceInspect, serviceControl: service.controlUserService,
      listAgents: runningAgents, stopBoard: root => down({ root, agents: true }),
      confirm: inventory => confirm(formatInventory(inventory))
    });
    return reply(data, zh ? `已移除 ${data.removed.length} 项，保留 ${data.preserved.length} 项` : `removed ${data.removed.length} items; preserved ${data.preserved.length}`);
  }
  if (cmd === "pi") {
    const { dropPi, installPi, showPi } = await import("./pi.mjs");
    const run = { install: installPi, drop: dropPi, show: showPi }[opts.action];
    const data = await run({ ...local, from: opts.from });
    const zh = languageOf(env) === "zh";
    let text;
    if (opts.action === "show") {
      if (!data.active && !data.versions.length) {
        text = zh ? "尚未安装内置 Pi。\n安装命令：swarm pi install" : "Built-in Pi is not installed.\nInstall it with: swarm pi install";
      } else {
        const rows = data.versions.map(v => `  ${v.version} (${v.verified ? (zh ? "已校验" : "verified") : (v.error || (zh ? "校验失败" : "unverified"))})`);
        text = [
          (zh ? "内置 Pi：" : "Built-in Pi: ") + (data.active ?? (zh ? "无当前版本" : "none active")),
          (zh ? "目录：" : "Home: ") + data.homeDir,
          ...(rows.length ? [zh ? "已安装版本：" : "Installed versions:", ...rows] : [])
        ].join("\n");
      }
    } else if (opts.action === "install") {
      text = zh
        ? `已安装内置 Pi ${data.version}（${data.format}）。\n目录：${data.homeDir}\n下一步：swarm key add anthropic`
        : `Installed built-in Pi ${data.version} (${data.format}).\nHome: ${data.homeDir}\nNext: swarm key add anthropic`;
    } else {
      text = zh
        ? `已卸载内置 Pi ${data.dropped}，保留目录：${data.preservedHome}`
        : `Removed built-in Pi ${data.dropped}. Preserved home: ${data.preservedHome}`;
    }
    return reply(data, text);
  }
  if (cmd === "connect") {
    const { connectHarnesses } = await import("./connect.mjs");
    const p = pathsFor(local);
    const syncHub = fs.existsSync(p.socket) ? async found => {
      const { connect } = await import("./client.mjs");
      using active = await connect({ door: p.socket, signal: AbortSignal.timeout(15000) });
      return syncConnectHub(active, found);
    } : null;
    const data = await connectHarnesses({
      tryFlag: opts.try, noTry: opts.try === false, interactive, pathEnv: env.PATH, env, dir: opts.dir,
      askConsent: interactive ? ({ disclosure }) => confirm(disclosure) : null,
      syncHub, lang: languageOf(env)
    });
    return reply(data, data.say);
  }
  if (cmd === "doctor" && opts.drill !== undefined) {
    if (opts.agent || opts.install || opts.fix) fail("usage", "Run swarm doctor --drill separately.");
    const p = pathsFor(local);
    if (!fs.existsSync(p.socket)) {
      if (!opts.drill) fail("usage", "Turning off monthly drills requires a running hub.");
      const { runOfflineDrill } = await import("../bin/doctor.mjs");
      const data = await runOfflineDrill({ signal: AbortSignal.timeout(35000), lang: languageOf(env) });
      return { ...reply(data, data.say), exitCode: data.ok === false ? 2 : 0 };
    }
    const { connect } = await import("./client.mjs");
    using active = await connect({ door: p.socket, signal: AbortSignal.timeout(35000) });
    const data = await active.do("server.drill", opts.drill ? { on: true, now: true } : { on: false });
    return { ...reply(data, data.say), exitCode: data.ok === false ? 2 : 0 };
  }
  if (cmd === "doctor" && !opts.install) {
    const { diagnose, formatDoctorText } = await import("../bin/doctor.mjs");
    const data = await diagnose(pathsFor(local), { ...opts, port: portFromEnv(env),
      containmentAvailable: ctx.containmentAvailable, scratchRoot: ctx.scratchRoot });
    return { ...reply(data, formatDoctorText(data, { lang: languageOf(env) })), exitCode: data.exitCode };
  }
  if (cmd === "doctor") {
    if (opts.agent) throw failure("Use --agent for board diagnosis, not with --install.", 2);
    const { doctorInstall } = await import("./doctor-install.mjs");
    const data = await doctorInstall({ ...local, port: portFromEnv(env), fix: opts.fix, pathEnv: env.PATH, lang: languageOf(env) });
    return reply(data, data.say);
  }
  if (cmd === "demo") return demo(opts, ctx, env);
  if (cmd === "top") {
    const { runTop } = await import("./top.mjs");
    const { socket, hubDown } = pathsFor(local);
    checkStop(hubDown);
    const { socketListening, startKeeper } = await import("../core/keep-control.mjs");
    if (!await socketListening(socket)) {
      if (SOCKET !== socket) throw failure("Start the selected board with swarm up before opening top.", 5);
      await startKeeper();
    }
    const top = await runTop({ ...opts, socket, env, stdin: ctx.stdin, stdout: ctx.stdout });
    await top.done;
    return { handled: true, exitCode: 0 };
  }
  return { handled: false };
}
