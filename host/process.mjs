import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { Socket } from "node:net";
import path from "node:path";
import { identity, alive, signal, UncertainIdentity } from "./identity.mjs";
export { alive, signal };

const script = path.join(import.meta.dirname, "agent.sh");
const { O_WRONLY, O_NONBLOCK, O_NOFOLLOW } = fs.constants;
const pipe = folder => fs.openSync(path.join(folder, "in"), O_WRONLY | O_NONBLOCK | O_NOFOLLOW);
const opening = new Map(), writing = new Map(), children = new Map();

export function start(options) {
  const folder = path.resolve(options.folder);
  const pending = opening.get(folder);
  if (pending) {
    if (pending.key !== options.key) return Promise.reject(new Error("conflicting launch"));
    return pending.promise;
  }
  const promise = launch(options).finally(() => opening.delete(folder));
  opening.set(folder, { key: options.key, promise });
  return promise;
}

async function launch({ folder, cwd, argv, env, eof, register, exited }) {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = path.join(folder, "in");
  execFileSync("mkfifo", ["-m", "600", file]);
  for (const name of ["out", "err"]) fs.closeSync(fs.openSync(path.join(folder, name), "wx", 0o600));
  const child = spawn("/bin/sh", [script, folder, eof ? "yes" : "no", ...argv], {
    cwd, env, detached: true, stdio: ["ignore", "pipe", "ignore", "ignore", "pipe"]
  });
  await once(child, "spawn");
  const gate = child.stdio[4];
  const done = once(child, "exit");
  let claim, released = false, timer;
  try {
    claim = identity(child.pid);
    if (!claim || !alive(claim) || !await register(claim) || !alive(claim)) throw new Error("agent has no launch permission");
    const ready = Promise.race([once(child.stdout, "data"), once(child.stdout, "end")]);
    children.set(claim.pid, child);
    child.once("exit", (code, sig) => {
      children.delete(claim.pid);
      if (sig != null) {
        try {
          if (exitCode(folder) == null) {
            const inner = Number(fs.readFileSync(path.join(folder, "pid"), "utf8").trim());
            if (inner > 1 && identity(inner)?.group === claim.group) process.kill(-claim.group, "SIGKILL");
          }
        } catch {}
      }
      exited?.(claim);
    });
    released = true;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("agent host did not start")), 10_000);
      gate.once("error", reject);
    });
    gate.end("go\n");
    const [id] = await Promise.race([ready, deadline]);
    if (Number(id) !== child.pid) throw new Error("could not start the agent");
    child.unref();
    return claim;
  } catch (error) {
    gate.destroy();
    if (released && child.exitCode == null && child.signalCode == null) await terminate(claim, folder);
    await done;
    throw error;
  } finally { clearTimeout(timer); }
}

export async function send(folder, lines, eof = false) {
  if (lines.some(line => typeof line !== "string" || line.includes("\n"))) throw new Error("invalid protocol line");
  const run = () => write(folder, lines, eof);
  const pending = writing.has(folder) ? writing.get(folder).then(run) : run();
  writing.set(folder, pending);
  return pending.finally(() => { if (writing.get(folder) === pending) writing.delete(folder); });
}

async function write(folder, lines, eof) {
  const data = lines.join("\n") + "\n";
  const socket = new Socket({ fd: pipe(folder), readable: false, writable: true });
  socket.setTimeout(10_000, () => socket.destroy(new Error("the agent stopped reading")));
  try {
    socket.end(eof ? Buffer.byteLength(data) + "\n" + data : data);
    await once(socket, "finish");
  } finally { socket.destroy(); }
}

function exitCode(folder) {
  let value;
  try { value = fs.readFileSync(path.join(folder, "end"), "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  if (!/^\d{1,3}\n$/.test(value)) throw new Error("invalid exit code");
  return Number(value);
}

export function read(folder, offset, format = "jsonl", closed = false) {
  const code = exitCode(folder) ?? (closed ? -1 : null);
  const fd = fs.openSync(path.join(folder, "out"), "r");
  const batch = { lines: [], offset, bad: 0, gone: null };
  try {
    const size = fs.fstatSync(fd).size;
    if (size < offset) throw new Error("agent output was truncated");
    const bytes = Buffer.allocUnsafe(Math.min(size - offset, 8 << 20));
    const n = fs.readSync(fd, bytes, 0, bytes.length, offset);
    const end = bytes.subarray(0, n).lastIndexOf(10) + 1;
    if (end === 0 && n === 8 << 20) throw new Error("agent line exceeds 8 MiB");
    batch.offset += end;
    for (const line of bytes.toString("utf8", 0, end).split("\n")) {
      if (!line) continue;
      if (format === "jsonl") {
        try { JSON.parse(line); } catch { batch.bad++; continue; }
      }
      batch.lines.push(line);
    }
    if (code != null && offset + n === size) {
      if (n !== end) {
        if (format === "text") batch.lines.push(bytes.toString("utf8", end, n));
        else batch.bad++;
      }
      batch.offset = size;
      batch.gone = code;
    }
    batch.more = batch.offset < fs.fstatSync(fd).size && (batch.offset > offset || offset + n < size);
    return batch;
  } finally { fs.closeSync(fd); }
}

async function terminate(claim, folder, ops) {
  const isAlive = ops?.alive ?? alive, sendSignal = ops?.signal ?? signal;
  try { if (!isAlive(claim)) return; }
  catch (error) { if (error.code !== "EPERM") throw error; }
  const child = children.get(claim.pid);
  const watch = !child && folder ? fs.watch(folder) : null;
  let timer, check, recheck, tries = 0;
  try {
    await new Promise((resolve, reject) => {
      const retry = error => {
        if (error.code === "EPERM" && ++tries <= 10) {
          clearTimeout(recheck);
          recheck = setTimeout(() => { recheck = undefined; check(); }, 50);
        } else if (error instanceof UncertainIdentity && ++tries <= 15) {
          clearTimeout(recheck);
          recheck = setTimeout(() => { recheck = undefined; check(); }, 100);
        } else if (error instanceof UncertainIdentity) {
          recheck ??= setTimeout(checkGone, 100);
        } else reject(error);
      };
      check = () => {
        try { if (!isAlive(claim)) resolve(); }
        catch (error) { retry(error); }
      };
      // Darwin can return EPERM for a group between leader exit and waitpid.
      child?.ref();
      child?.once("exit", check);
      watch?.on("error", reject).on("change", () => setImmediate(check));
      timer = setTimeout(() => {
        try {
          if (!sendSignal(claim, "SIGKILL")) resolve();
          else timer = setTimeout(checkGone, 500);
        } catch (error) {
          if (error.code === "EPERM") retry(error);
          else reject(error);
        }
      }, 5000);
      function checkGone() {
        recheck = undefined;
        try { if (isAlive(claim)) reject(new UncertainIdentity()); else resolve(); }
        catch (error) {
          if (error.code === "EPERM" && ++tries <= 10) recheck = setTimeout(checkGone, 50);
          else reject(error);
        }
      }
      try {
        if (!sendSignal(claim, "SIGTERM")) resolve();
        // An orphan has neither a child exit event nor a watched folder to report a prompt exit.
        else if (!child && !watch) recheck = setTimeout(() => { recheck = undefined; check(); }, 100);
      } catch (error) {
        if (error.code === "EPERM") retry(error);
        else reject(error);
      }
    });
  } finally {
    clearTimeout(timer);
    clearTimeout(recheck);
    child?.off("exit", check).unref();
    watch?.close();
  }
}

export const stop = (folder, claim, ops) => terminate(claim, folder, ops);

export async function sweep({ shift, lease = shift?.lease, claims = shift && [shift] }) {
  if (!lease || !claims?.length) throw new Error("missing process ownership");
  const stopAll = list => Promise.all(list.map(async claim => {
    if (!Number.isSafeInteger(claim.pid)) throw new Error("missing process ownership");
    if (claim.lease !== lease) return claim.pid;
    try { await terminate(claim); }
    catch (error) {
      if (!(error instanceof UncertainIdentity)) throw error;
      return claim.pid;
    }
    return null;
  }));
  const singles = claims.filter(c => c.single), leaders = claims.filter(c => !c.single);
  const results = [
    ...(singles.length ? await stopAll(singles) : []),
    ...(leaders.length ? await stopAll(leaders) : []),
  ];
  const uncertain = results.filter(pid => pid !== null);
  return { gone: !uncertain.length, uncertain };
}
