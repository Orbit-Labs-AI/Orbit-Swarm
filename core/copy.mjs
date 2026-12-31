import { execFileSync, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { constants as fsConstants, copyFileSync, existsSync, renameSync, rmSync } from "node:fs";
import { link, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { cloneFence } from "./far.mjs";

const unsupported = new Set(["ENOTSUP", "ENOSYS", "EXDEV", "EINVAL", "ENOENT", "SLOW_CLONE"]);

async function snapshot(hub, file, clone, signal) {
  signal.throwIfAborted();
  const child = fork(new URL("./copy-child.mjs", import.meta.url), [], { silent: true, env: {}, execArgv: [] });
  const exit = once(child, "exit");
  const messages = on(child, "message", { signal, close: ["exit"] });
  async function next() {
    const { done, value } = await messages.next();
    if (done) throw Error("the copy process ended before it answered");
    const [result] = value;
    if (result.error) throw Object.assign(Error(result.error), { code: result.code });
    return result;
  }
  let unlock, timer;
  try {
    await next();
    let vector, head;
    if (clone) {
      unlock = await cloneFence(hub);
      signal.throwIfAborted();
      vector = (hub.ledger ?? hub.localLedger)?.vector() ?? {};
      head = hub.seq;
      const started = performance.now();
      try {
        const src = hub.store.file, wal = src + "-wal", hasWal = existsSync(wal);
        if (process.platform === "darwin") {
          const dir = path.dirname(file), base = path.basename(src);
          try {
            execFileSync("/bin/cp", ["-c", src, ...(hasWal ? [wal] : []), dir], { stdio: "ignore", timeout: 250 });
          } catch (cause) {
            throw Object.assign(Error("clone unsupported", { cause }), { code: "ENOTSUP" });
          }
          if (path.join(dir, base) !== file) renameSync(path.join(dir, base), file);
          if (hasWal && path.join(dir, base + "-wal") !== file + "-wal") renameSync(path.join(dir, base + "-wal"), file + "-wal");
        } else {
          const flags = fsConstants.COPYFILE_EXCL | fsConstants.COPYFILE_FICLONE_FORCE;
          copyFileSync(src, file, flags);
          if (hasWal) copyFileSync(wal, file + "-wal", flags);
        }
        if (performance.now() - started > 250) throw Object.assign(Error("slow clone"), { code: "SLOW_CLONE" });
      } catch (error) {
        rmSync(file, { force: true });
        rmSync(file + "-wal", { force: true });
        if (unsupported.has(error.code)) return;
        throw error;
      } finally {
        unlock();
        unlock = undefined;
      }
      child.send({ file, source: hub.store.file, root: hub.objects?.root, verifyOnly: true,
        columns: Object.values(hub.modules).flatMap(m => m.digests ?? []) });
    } else {
      if (hub.store.sync) await hub.store.flushed();
      signal.throwIfAborted();
      vector = (hub.ledger ?? hub.localLedger)?.vector() ?? {};
      head = hub.seq;
      child.send({ file, source: hub.store.file, root: hub.objects?.root, clone: false,
        columns: Object.values(hub.modules).flatMap(m => m.digests ?? []) });
    }
    const saved = await next();
    if (saved.head < head || Object.entries(vector).some(([name, n]) => !(saved.vector[name] >= n)))
      throw Error("the copy is behind the promised head");
    return saved;
  } finally {
    clearTimeout(timer);
    unlock?.();
    await messages.return();
    if (child.connected && child.exitCode == null && !child.signalCode) child.kill("SIGKILL");
    await exit;
  }
}

export async function copy(hub, folder, { signal, holder = "copy/" + randomUUID(), clone = true } = {}) {
  if (hub.store.file === ":memory:") throw Error("a copy needs a database file");
  signal = AbortSignal.any([signal, hub.signal, AbortSignal.timeout(300_000)].filter(Boolean));
  signal.throwIfAborted();
  const stage = await mkdtemp(path.join(folder, ".copy-")), file = path.join(folder, "board.db");
  const done = hub.objects?.hold();
  hub.objects?.activeCopies.add(holder);
  let pinned = false;
  const release = () => {
    if (pinned) hub.objects.free(holder);
    else hub.objects?.activeCopies.delete(holder);
    pinned = false;
  };
  try {
    let saved, temp = path.join(stage, "clone.db");
    if (clone) saved = await snapshot(hub, temp, true, signal);
    if (!saved) {
      temp = path.join(stage, "vacuum.db");
      saved = await snapshot(hub, temp, false, signal);
    }
    const { pins, ...info } = saved;
    for (let i = 0; i < pins.length; i += 128) {
      signal.throwIfAborted();
      pinned = true;
      hub.tx(() => { for (const digest of pins.slice(i, i + 128)) hub.objects.pin(digest, holder); });
      await setImmediate();
    }
    if (pinned && hub.store.sync) await hub.store.flushed();
    signal.throwIfAborted();
    await link(temp, file);
    return { ...info, file, method: temp.endsWith("clone.db") ? "clone" : "vacuum", release };
  } catch (error) {
    release();
    throw error;
  } finally {
    done?.();
    await rm(stage, { force: true, recursive: true });
  }
}
