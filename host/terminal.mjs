import { execFile, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { CODE, SWARM_HOME } from "../core/paths.mjs";
import { alive, identity, signal, UncertainIdentity } from "./identity.mjs";

const execute = promisify(execFile);

async function cpuTime(claim) {
  if (!alive(claim)) return null;
  const { stdout } = await execute("/bin/ps", ["-axo", "pgid=,time="], { timeout: 1500, maxBuffer: 8 << 20 });
  let total = 0, found = false;
  for (const row of stdout.trim().split("\n")) {
    const [group, time] = row.trim().split(/\s+/);
    if (Number(group) !== claim.group) continue;
    const [clock, days = 0] = time.split("-").reverse();
    total += Number(days) * 86400 + clock.split(":").reduce((n, part) => n * 60 + Number(part), 0);
    found = true;
  }
  return found && Number.isFinite(total) && alive(claim) ? total * 1000 : null;
}

export function validateDimensions(cols, rows) {
  const valid = n => Number.isInteger(n) && n > 0 && n <= 1000;
  if (!valid(Number(cols)) || !valid(Number(rows))) {
    throw Object.assign(new Error("invalid terminal dimensions (expected integers 1..1000)"), { status: 400 });
  }
  return { cols: Number(cols), rows: Number(rows) };
}

export function findPtyHelper({ binPath, home = SWARM_HOME } = {}) {
  const candidates = [binPath, process.env.SWARM_PTY_BIN, path.join(home, "current/bin/swarm-pty"), path.join(CODE, "bin/swarm-pty")];
  for (const file of candidates.filter(Boolean)) {
    const info = fs.statSync(file, { throwIfNoEntry: false });
    if (info?.isFile() && info.mode & 0o111) return path.resolve(file);
  }
  return null;
}

export function compilePtyHelper(destPath, { sourcePath = path.join(CODE, "host/pty.c"), strip = false } = {}) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  execFileSync("cc", ["-O2", "-Wall", "-Wextra", "-o", destPath, sourcePath, "-lutil"], { stdio: "pipe", timeout: 20_000 });
  if (strip) {
    try { execFileSync("strip", [destPath], { stdio: "pipe", timeout: 5000 }); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      process.emitWarning("strip is unavailable; keeping debug symbols in swarm-pty");
    }
  }
  fs.chmodSync(destPath, 0o755);
  return destPath;
}

// fd 3 belongs only to the helper. The new session waits behind its gate until registration succeeds.
function control(child) {
  const pipe = child.stdio[3];
  const lines = createInterface({ input: pipe });
  const hello = Promise.withResolvers(), exit = Promise.withResolvers();
  let report;
  lines.on("line", line => {
    try {
      const message = JSON.parse(line);
      if ("pid" in message) hello.resolve(message);
      else if ("exit" in message || "signal" in message) report = message;
    } catch (error) { hello.reject(error); }
  });
  lines.once("close", () => hello.reject(new Error("swarm-pty closed control pipe before reporting pid")));
  function finish(value) {
    lines.close();
    exit.resolve(report ?? value);
  }
  child.once("exit", (code, signal) => finish({ exit: code, signal }));
  child.once("error", error => {
    hello.reject(error);
    finish({ exit: 1, error: error.message });
  });
  const send = data => pipe.writable && pipe.write(JSON.stringify(data) + "\n");
  async function stop() {
    pipe.end();
    child.stdin.end();
    using kill = setTimeout(() => child.kill("SIGKILL"), 1500);
    await exit.promise;
  }
  return { hello, send, stop, exited: exit.promise };
}

async function groupGone(claim, timeout, isAlive) {
  const deadline = performance.now() + timeout;
  for (;;) {
    try { if (!isAlive(claim)) return true; }
    catch (error) {
      // Darwin can return EPERM between leader exit and waitpid.
      if (!(error instanceof UncertainIdentity) && error.code !== "EPERM") throw error;
    }
    if (performance.now() >= deadline) return !isAlive(claim);
    await new Promise(resolve => setTimeout(resolve, 35));
  }
}

export async function openTerminal({
  argv, cwd = process.cwd(), env = process.env, cols = 80, rows = 24, binPath, home,
  onRegister, handshakeTimeoutMs = 5000, escalationMs = 10_000,
  verifyIdentity = identity, isAlive = alive, sendSignal = signal
} = {}) {
  if (!Array.isArray(argv) || !argv.length) throw Object.assign(new Error("missing command for terminal"), { status: 400 });
  let size = validateDimensions(cols, rows);
  const helper = findPtyHelper({ binPath, home });
  if (!helper) throw Object.assign(
    new Error("browser terminal unavailable: bin/swarm-pty is absent; use 'swarm attach' or 'swarm top' instead"),
    { code: "PTY_UNAVAILABLE", status: 503 }
  );
  const child = spawn(helper, [String(size.cols), String(size.rows), "--", ...argv], {
    cwd, env, stdio: ["pipe", "pipe", "pipe", "pipe"]
  });
  const ctl = control(child);
  let claim;
  try {
    using timer = setTimeout(() => ctl.hello.reject(new Error("swarm-pty control handshake timed out")), handshakeTimeoutMs);
    const { pid, pgid } = await ctl.hello.promise;
    const current = verifyIdentity(pid);
    if (!current || pgid !== pid || current.group !== pid) throw new Error("swarm-pty reported process failed birth/group identity check");
    claim = { ...current, pgid };
    if (onRegister && !(await onRegister(claim))?.go) {
      throw Object.assign(new Error("native interface launch refused"), { status: 409 });
    }
    ctl.send({ go: true });
  } catch (error) {
    await ctl.stop();
    throw error;
  }

  async function stop(grace) {
    try {
      if (isAlive(claim)) {
        sendSignal(claim, "SIGHUP");
        child.stdin.end();
        if (!await groupGone(claim, grace, isAlive) && isAlive(claim)) {
          sendSignal(claim, "SIGKILL");
          if (!await groupGone(claim, 2500, isAlive)) throw new UncertainIdentity();
        }
      }
    } finally { await ctl.stop(); }
    if (isAlive(claim)) throw new UncertainIdentity();
    return { ok: true, claim, report: await ctl.exited };
  }
  let closing;
  return {
    claim, cpu: () => cpuTime(claim), helperPid: child.pid, stdout: child.stdout, stderr: child.stderr, exited: ctl.exited,
    get cols() { return size.cols; },
    get rows() { return size.rows; },
    get closed() { return child.exitCode != null || child.signalCode != null; },
    write(data) { return child.stdin.writable && child.stdin.write(data); },
    resize(cols, rows) {
      size = validateDimensions(cols, rows);
      return ctl.send(size);
    },
    killAndWaitExit(options = {}) { return closing ??= stop(options.escalationMs ?? escalationMs); }
  };
}
