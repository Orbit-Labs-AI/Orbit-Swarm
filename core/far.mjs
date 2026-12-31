import { Worker } from "node:worker_threads";
import { charge } from "./access.mjs";
import { MODULE_FILE } from "./frame.mjs";
import { stat } from "node:fs/promises";
import { fail, local, reading } from "./rights.mjs";

const MAX_WAL = 256 * 1024 * 1024;
const fault = () => fail(503, "the database reader stopped; try again");
const state = hub => hub.live.far ??= { queue: [], writes: 0, retiring: new Set() };

function retire(s, error) {
  const worker = s.worker;
  if (!worker) return;
  s.worker = null;
  const done = worker.terminate();
  s.retiring.add(done);
  done.then(() => s.retiring.delete(done));
  s.running?.end(error);
}

function start(hub, s) {
  const userFiles = Object.values(hub.modules).map(m => m[MODULE_FILE]).filter(Boolean);
  const workerData = { source: hub.store.source, modules: Object.keys(hub.modules), userFiles, id: hub.ledger?.id };
  const worker = new Worker(new URL("./far-thread.mjs", import.meta.url), { workerData });
  worker.on("message", ({ value, error }) => {
    if (worker === s.worker) s.running.end(error && Object.assign(Error(error.message), error), value);
  });
  worker.on("error", error => {
    if (worker === s.worker) retire(s, error);
  });
  worker.on("exit", () => {
    if (worker === s.worker) retire(s, fault());
  });
  return worker;
}

function pump(hub, s) {
  if (s.running || s.closed || !s.queue.length) return;
  const work = s.running = s.queue.shift();
  try {
    s.worker ??= start(hub, s);
    if (work.input.caller) hub.later("long read", 10_000, () => retire(s, fail(503, "the read took too long; try a smaller part")));
    s.worker.postMessage({ ...work.input, at: hub.now() });
  } catch (error) { work.end(error); }
}

function request(hub, input, signal) {
  const s = state(hub);
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    if (hub.closing || s.closed) throw fault();
    const work = {
      input,
      end(error, value) {
        signal?.removeEventListener("abort", cancel);
        if (s.running === work) {
          hub.later("long read");
          s.running = null;
        }
        if (error) reject(error);
        else resolve(value);
        pump(hub, s);
      }
    };
    const cancel = () => {
      if (s.running === work) retire(s, signal.reason);
      else {
        s.queue.splice(s.queue.indexOf(work), 1);
        work.end(signal.reason);
      }
    };
    signal?.addEventListener("abort", cancel, { once: true });
    s.queue.push(work);
    pump(hub, s);
  });
}

export async function far(hub, name, args = {}, caller = local, { signal } = {}) {
  charge(hub, caller);
  const authorized = reading(hub, caller);
  let result;
  // Only the admitting hub owns ephemeral page handles. Its ticket brackets the worker read.
  const { page, csrf, ...principal } = caller;
  try { result = await request(hub, { name, args, caller: principal }, signal); }
  catch (error) {
    if (!authorized()) throw fail(403, "access changed; ask again");
    throw error;
  }
  if (hub.store.sync) await hub.store.flushed();
  signal?.throwIfAborted();
  if (!authorized()) throw fail(403, "access changed; ask again");
  return result;
}

export function checkpoint(hub, mode = hub.store.needsCheckpoint ? "TRUNCATE" : "PASSIVE") {
  const s = state(hub);
  if (s.fence || s.cloning) return (s.fence ?? s.cloning).promise.then(() => checkpoint(hub, mode));
  if (s.checking) {
    if (mode === "TRUNCATE" && !s.truncating) return s.checking.then(() => checkpoint(hub, mode));
    return s.checking;
  }
  s.truncating = mode === "TRUNCATE";
  s.writes = 0;
  hub.later("check the log");
  s.checking = request(hub, { mode }).then(row => {
    // Only the board writer may take the reset lock. The worker already copied the dirty pages.
    if (s.truncating && !row.busy && row.log === row.checkpointed) row = hub.store.get("PRAGMA wal_checkpoint(TRUNCATE)");
    if (!row.busy && row.log === row.checkpointed && s.full) {
      s.full = false;
      hub.work?.resume();
    }
    return row;
  }).finally(() => { s.checking = null; });
  return s.checking;
}

async function maintain(hub, s) {
  try {
    const file = await stat(hub.store.file + "-wal");
    if (hub.closing || s.closed) return;
    const result = await checkpoint(hub);
    if (file.size > MAX_WAL && (result.busy || result.log !== result.checkpointed)) s.full = true;
  } catch (error) {
    if (!hub.closing && !s.closed) hub.log("checkpoint", error);
  } finally {
    if (s.full && !hub.closing && !s.closed) hub.later("check the log", 10_000, () => maintain(hub, s));
  }
}

export function noteWrite(hub) {
  if (hub.store.file === ":memory:" || hub.store.readOnly || hub.closing) return;
  const s = state(hub);
  if (++s.writes === 1) hub.later("check the log", 10_000, () => maintain(hub, s));
  if (s.writes === 100) void maintain(hub, s);
}

export async function cloneFence(hub) {
  const s = state(hub);
  if (s.fence || s.cloning) throw fail(503, "a database copy is in progress");
  const hold = s.cloning = Promise.withResolvers();
  const release = () => {
    if (s.cloning === hold) s.cloning = undefined;
    hold.resolve();
  };
  try {
    await s.checking;
    if (hub.store.sync) {
      for (let i = 0; i < 3; i++) {
        const gen = hub.store.generation;
        await hub.store.flushed();
        if (hub.store.generation === gen) break;
      }
    }
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

export async function fence(hub) {
  const s = state(hub);
  if (s.fence || s.cloning) throw fail(503, "a database copy is in progress");
  const hold = s.fence = Promise.withResolvers();
  const release = () => {
    s.fence = undefined;
    hold.resolve();
  };
  try {
    await s.checking;
    if (hub.store.sync) await hub.store.flushed();
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

export function writable(hub) {
  if (hub.live.far?.fence) throw Object.assign(fail(503, "a database copy is in progress"), { errcode: 5 });
  if (hub.live.far?.full) throw fail(503, "the database log is full; wait for the reader");
}

export async function closeFar(hub) {
  const s = hub.live.far;
  if (!s) return;
  s.closed = true;
  hub.later("check the log");
  for (const work of s.queue.splice(0)) work.end(fault());
  try {
    if (s.running?.input.mode) await s.checking;
  } finally {
    retire(s, fault());
    await Promise.all(s.retiring);
    delete hub.live.far;
  }
}
