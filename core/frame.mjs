import { AsyncLocalStorage } from "node:async_hooks";
import { setImmediate as yieldTurn } from "node:timers/promises";
import pkg from "../package.json" with { type: "json" };
import { fail } from "./answer.mjs";
import { clock } from "./text.mjs";
import { declare } from "./usage.mjs";
import { table, validate } from "./table.mjs";

export const MODULE_FILE = Symbol("orbit.module.file");

const kernelEvents = {
  "hub.started": { keep: "year" }, "hub.fault": { keep: "year" }, "hub.disk": { keep: "year" },
  "hub.loop": { keep: "year" }, "hub.clock": { keep: "month" }, "hub.away": { keep: "month" },
  "hub.slow": { keep: "month" }, "hub.heavy": { keep: "month" }, "log.short": { keep: "year" }
};

const rights = new Set(["see", "say", "work", "lead", "admin", "own"]);
const contributions = new Set(["ask", "answer", "say", "send", "write", "task.add", "task.take",
  "task.hand", "task.pass", "task.fail", "history.publish"]);
function operations(m, field, extra) {
  const shared = field === "verbs" && Object.values(m.tables ?? {}).some(table => table.writer);
  return Object.entries(m[field] ?? {}).map(([name, given]) => {
    const where = m.name + " " + field + "." + name;
    if (!rights.has(given.right)) throw Error(where + " needs a right");
    try {
      if (field === "verbs" && contributions.has(name)) given = { ...given, args: given.args + " --history:json" };
      const parts = declare(given.args, { extra });
      if (shared && given.at == null) throw Error("a shared write must name its writer with at");
      return [name, { ...given, name, module: m.name, parts }];
    } catch (error) {
      throw Error(where + ": " + error.message, { cause: error });
    }
  });
}

const moving = {
  message: new Set(["session.*", "post.held", "post.ended", "guard.freed"]),
  dispatch: new Set(["task.*", "zone.*", "board.join", "board.cut", "setting.changed"])
};

function checkEvents(m, kinds, producer) {
  const check = (step, kind, pattern = true) => {
    if (step === "on" && pattern && moving[m.name]?.has(kind) &&
        !producer(kind === "setting.changed" ? "log" : kind.split(".")[0])?.events) return;
    if (!kinds.has(kind) && !(pattern && kind.endsWith("*") && [...kinds].some(k => k.startsWith(kind.slice(0, -1)))))
      throw Error(m.name + " " + step + ": nobody declares the event " + kind);
  };
  for (const name of Object.keys(m.on ?? {})) check("on", name);
  for (const [name, spec] of Object.entries(m.follow ?? {})) for (const kind of spec.kinds ?? []) check(name, kind);
  function inspect(step, fn) {
    if (typeof fn !== "function") return;
    for (const hit of fn.toString().matchAll(/\.emit\s*\(\s*(["'])([^"']+)\1\s*[,)]/g)) check(step, hit[2], false);
  }
  for (const hook of ["start", "stop", "types"]) inspect(hook, m[hook]);
  for (const group of ["verbs", "on", "due", "watch", "jobs", "follow", "fills", "retries"]) {
    for (const [name, spec] of Object.entries(m[group] ?? {})) {
      if (typeof spec === "function") inspect(name, spec);
      else for (const fn of Object.values(spec)) inspect(name, fn);
    }
  }
}

function plan(hub, modules) {
  const extra = new Set(hub.handles.keys()), kinds = new Set([...Object.keys(kernelEvents), ...hub.kinds?.keys() ?? []]);
  const byName = new Map(), issues = new Map(), order = [], owners = new Map();
  function claim(m) {
    for (const field of ["tables", "handles", "settings", "rows", "jobs", "due", "watch", "follow", "reads", "verbs", "books", "figures", "retries"]) {
      for (const name of Object.keys(m[field] ?? {})) {
        const key = field + "." + name;
        if (owners.has(key)) {
          const why = key + " is declared by " + owners.get(key) + " and by " + m.name;
          if (field === "reads" || field === "verbs") throw Error(why);
          issues.set(m.name, why);
        } else owners.set(key, m.name);
      }
    }
    for (const check of m.doctor ?? []) {
      const id = check?.id;
      if (!id) continue;
      const key = "doctor." + id;
      if (owners.has(key)) issues.set(m.name, key + " is declared by " + owners.get(key) + " and by " + m.name);
      else owners.set(key, m.name);
    }
  }
  for (const m of Object.values(hub.modules)) claim(m);
  for (const m of modules) {
    if (!m.name || Object.hasOwn(Object.prototype, m.name)) throw Error("a module needs a name");
    if (Object.hasOwn(hub.modules, m.name) && hub.modules[m.name] === m) continue;
    if (byName.has(m.name) || Object.hasOwn(hub.modules, m.name)) throw Error("two modules named " + m.name);
    byName.set(m.name, m);
    claim(m);
    for (const name of Object.keys(m.handles ?? {})) extra.add(name);
    for (const [kind, event] of Object.entries(m.events ?? {})) {
      if (kinds.has(kind)) issues.set(m.name, kind + " is declared twice");
      if (kind.includes("*")) throw Error(m.name + " must declare one event, not " + kind);
      if (!["ever", "year", "month", "day"].includes(event.keep))
        issues.set(m.name, kind + " must say how long to keep it");
      kinds.add(kind);
    }
    for (const [name, job] of Object.entries(m.jobs ?? {})) {
      if (!["look", "repeat", "leave"].includes(job.died))
        issues.set(m.name, "the job " + name + " must say what happens if the hub died while it ran");
    }
    for (const [name, w] of Object.entries(m.watch ?? {})) {
      if (w?.every != null) {
        if (!(typeof w.every === "number" && Number.isFinite(w.every) && w.every > 0) || typeof w.look !== "function")
          issues.set(m.name, "the watch " + name + " needs a positive every interval and a look function");
        if (w.maxLag != null && !(typeof w.maxLag === "number" && Number.isFinite(w.maxLag) && w.maxLag > 0))
          issues.set(m.name, "the watch " + name + " needs a positive maxLag");
        if (w.patience != null && !(Number.isInteger(w.patience) && w.patience >= 1))
          issues.set(m.name, "the watch " + name + " needs a positive integer patience");
      }
    }
    for (const [kind, spec] of Object.entries(m.retries ?? {})) {
      if (!Array.isArray(spec?.after) || !spec.after.length || spec.after.some(s => typeof s !== "number" || !Number.isFinite(s) || s < 0)
          || typeof spec.again !== "function"
          || (spec.then != null && !["repair", "coordinator", "person", "none"].includes(spec.then)))
        issues.set(m.name, "the retry " + kind + " needs after seconds, an again function, and a valid then");
    }
    for (const [kind, fn] of Object.entries(m.heals ?? {})) {
      if (typeof fn !== "function") issues.set(m.name, "the heal " + kind + " must be a function");
    }
    if (m.doctor != null) {
      if (!Array.isArray(m.doctor) || m.doctor.some(c => !c?.id || typeof c.id !== "string" || (typeof c.ask !== "function" && typeof c.run !== "function")))
        issues.set(m.name, "doctor checks must be entries with an id and an ask or run function");
    }
  }
  const visiting = new Set(), visited = new Set();
  function visit(m) {
    if (visited.has(m.name)) return;
    if (visiting.has(m.name)) {
      const path = [...visiting];
      for (const name of path.slice(path.indexOf(m.name))) issues.set(name, "a circle of needs at " + m.name);
      return;
    }
    visiting.add(m.name);
    for (const dep of m.needs ?? []) {
      if (byName.has(dep)) visit(byName.get(dep));
      else if (!Object.hasOwn(hub.modules, dep)) issues.set(m.name, "needs " + dep);
    }
    visiting.delete(m.name);
    visited.add(m.name);
    const verbs = operations(m, "verbs", extra), reads = operations(m, "reads", extra);
    checkEvents(m, kinds, name => byName.get(name) ?? hub.modules[name]);
    order.push({ m, verbs, reads, issue: issues.get(m.name) });
  }
  for (const m of byName.values()) visit(m);
  return order;
}

function rest(hub, m, why) {
  hub.resting.set(m.name, why);
  (hub.restingAt ??= new Map()).set(m.name, hub.now?.() ?? Date.now());
  if (m.must) hub.rest = true;
}

function blocked(hub, m) {
  const dependency = m.needs?.find(name => hub.resting.has(name));
  if (dependency) return "needs " + dependency;
}

const caller = new AsyncLocalStorage();

// A scheduler turn serves its own subscribers, not the module that caused the commit.
export const scheduled = run => caller.exit(run);

// Guard, rights and storage key their resources by the original Hub. Scope only the registry.
function registry(modules) {
  return new Proxy(modules, {
    get(target, key, receiver) {
      const current = caller.getStore();
      if (current?.registry === receiver && typeof key === "string" && Object.hasOwn(target, key)) {
        const m = current.module;
        if (key !== m.name && !m.needs?.includes(key)) {
          return new Proxy(target[key], {
            get(owner, field) {
              const value = Reflect.get(owner, field);
              if (typeof value === "function") throw Error(m.name + " must declare needs: " + key);
              return value;
            }
          });
        }
      }
      return Reflect.get(target, key, receiver);
    }
  });
}

// A service reached through a callback (for example a guard keeper) is not a dependency of its caller.
export function invocation(hub, module, fn) {
  const direct = module.name !== "extension" && /\bmodules\b/.test(Function.prototype.toString.call(fn));
  const context = direct ? { registry: hub.modules, module } : undefined;
  return task => caller.run(context, task);
}

function register(hub, field, entries) {
  for (const [key, value] of entries) {
    if (field !== "verbs" && field !== "reads") { hub[field].set(key, value); continue; }
    const scope = fn => {
      const invoke = invocation(hub, hub.modules[value.module], fn);
      return (...args) => {
        const resting = hub.resting.get(value.module), manual = !resting && hub.tables.rest?.get(value.module);
        if (resting || manual) {
          const at = manual ? manual.at : (hub.restingAt?.get(value.module) ?? hub.now?.() ?? Date.now());
          const why = manual ? manual.why : resting;
          const next = "swarm extension show " + value.module;
          const zh = hub.settings.has("userLanguage") && hub.setting("userLanguage") === "zh";
          fail(manual ? "state" : "broken", zh ? "{name} 自 {since} 起已暂停（{why}）：{next}" : "{name} rests since {since} ({why}): {next}",
            { name: value.module, since: clock(at), why, next }, { next });
        }
        return invoke(() => fn(...args));
      };
    };
    hub[field].set(key, { ...value, run: scope(value.run), ...(value.validate && { validate: scope(value.validate) }) });
  }
}

export function declared(modules, options = {}) {
  const hub = { modules: {}, handles: new Map(), verbs: new Map(), reads: new Map() };
  const order = plan(hub, modules);
  validate(hub, order);
  for (const { m, verbs, reads } of order) {
    hub.modules[m.name] = m;
    for (const [name, fn] of verbs) hub.verbs.set(name, fn);
    for (const [name, fn] of reads) hub.reads.set(name, fn);
    for (const [kind, handle] of Object.entries(m.handles ?? {})) hub.handles.set(kind, handle);
  }
  return table(hub, { visible: () => true, ...options });
}

export function use(hub, modules) {
  const order = plan(hub, modules);
  validate(hub, order);
  if (!hub.resting) {
    hub.modules = registry(hub.modules);
    hub.resting = new Map();
  }
  for (const [name, spec] of Object.entries(kernelEvents)) hub.kinds.set(name, spec);
  for (const { m, verbs, reads, issue } of order) {
    hub.modules[m.name] = m;
    register(hub, "verbs", verbs);
    register(hub, "reads", reads);
    const why = issue ?? blocked(hub, m);
    if (why) { rest(hub, m, why); continue; }
    try {
      hub.register(m);
      for (const key of ["handles", "rows", "settings"]) register(hub, key, Object.entries(m[key] ?? {}));
    } catch (error) {
      rest(hub, m, error.message);
    }
  }
  return hub;
}

async function run(hub, m, method, ms, state) {
  let timer;
  const invoke = invocation(hub, m, m[method]);
  const call = Promise.resolve().then(() => invoke(() => m[method](hub)));
  const tracked = method === "start" && state ? { settled: false, timedOut: false, promise: call } : null;
  if (tracked) {
    state.inFlight.set(m.name, tracked);
    call.then(
      () => {
        tracked.settled = true;
        if (state.inFlight.get(m.name) === tracked) state.inFlight.delete(m.name);
        if (!tracked.timedOut) return;
        const after = () => {
          if (!hub.closing && !hub.rest && !hub.tables.rest?.get(m.name) && state.pending.has(m.name)) {
            scheduleRetry(hub, state);
          }
        };
        if (m.stop) close(hub, m).then(after, after);
        else after();
      },
      error => {
        tracked.settled = true;
        if (state.inFlight.get(m.name) === tracked) state.inFlight.delete(m.name);
        if (!tracked.timedOut) return;
        const after = () => {
          if (!hub.closing && !hub.rest && !hub.tables.rest?.get(m.name) && state.pending.has(m.name)) {
            if (isPassingError(error)) scheduleRetry(hub, state);
            else state.pending.delete(m.name);
          }
        };
        if (m.stop) close(hub, m).then(after, after);
        else after();
      }
    );
  }
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (tracked && !tracked.settled) tracked.timedOut = true;
        reject(Object.assign(Error(m.name + " " + method + " took more than " + ms + " ms"), { code: "time" }));
      }, ms);
    });
    await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function fill(hub, m, first) {
  if (!m.fills) return;
  const numbers = Object.keys(m.fills).map(Number).sort((a, b) => a - b);
  const lastRequired = numbers.findLast(n => m.fills[n].first) ?? 0;
  const mark = hub.store.get("SELECT n, after FROM made WHERE module=?", m.name);
  for (const n of numbers) {
    if ((n <= lastRequired) !== first || mark && (mark.n > n || mark.n === n && mark.after == null)) continue;
    const invoke = invocation(hub, m, m.fills[n].run);
    let cursor = mark?.n === n ? mark.after : null;
    do {
      if (hub.closing) return;
      cursor = hub.tx(() => {
        const next = invoke(() => m.fills[n].run(hub, cursor === null ? undefined : JSON.parse(cursor)));
        if (typeof next?.then === "function") throw Error("a fill cannot wait");
        const after = next == null ? null : JSON.stringify(next);
        if (after !== null && after === cursor) throw Error("a fill must advance its cursor");
        hub.store.run(`INSERT INTO made(module,n,after,version,at) VALUES(?,?,?,?,?)
          ON CONFLICT(module) DO UPDATE SET n=excluded.n, after=excluded.after, version=excluded.version, at=excluded.at`,
          m.name, n, after, pkg.version, hub.now());
        return after;
      });
      if (cursor !== null) await yieldTurn();
    } while (cursor !== null);
  }
}

const TRANSIENT_CODES = new Set([
  "away", "time", "much", "again", "maybe", "ERR_SCRIPT_EXECUTION_TIMEOUT",
  "ETIMEDOUT", "EAGAIN", "EBUSY", "EMFILE", "ENFILE",
  "ECONNRESET", "ECONNREFUSED", "EPIPE", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "EADDRINUSE"
]);
const START_RETRY_DELAYS = [1000, 3000, 9000];
const MAX_START_FAILURES = 3;

function isPassingError(error) {
  if (!error || error instanceof SyntaxError || error instanceof TypeError || error instanceof ReferenceError || error instanceof RangeError) return false;
  if (error.transient === true || error.retryable === true) return true;
  if (TRANSIENT_CODES.has(error.code)) return true;
  if (error.errcode === 5 || error.errcode === 6) return true;
  return typeof error.message === "string" && /took more than \d+ ms|time limit|timed out|database is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(error.message);
}

async function each(hub, phase, task, state, only, stepKey = phase) {
  for (const m of Object.values(hub.modules)) {
    if (hub.rest || hub.closing) return;
    if (only && !only.has(m.name)) continue;
    if (state?.done.get(m.name)?.has(stepKey)) continue;
    if (hub.resting.has(m.name) || hub.tables.rest?.get(m.name)) continue;
    const why = blocked(hub, m);
    if (why) {
      rest(hub, m, why);
      if (state) {
        const dep = why.slice(6);
        if (state.pending.has(dep) || state.blocked.has(dep)) state.blocked.add(m.name);
      }
      continue;
    }
    try {
      await task(m);
      if (state) {
        let phases = state.done.get(m.name);
        if (!phases) state.done.set(m.name, phases = new Set());
        phases.add(stepKey);
        state.pending.delete(m.name);
        state.blocked.delete(m.name);
      }
    } catch (error) {
      rest(hub, m, error.message);
      hub.fault(phase + " " + m.name, error);
      if (phase === "starting" && m.stop) await close(hub, m);
      if (state && !hub.rest && !hub.closing && isPassingError(error)) {
        const prev = state.pending.get(m.name);
        const tries = prev && prev.why === error.message ? prev.tries + 1 : 1;
        const total = (prev?.total ?? 0) + 1;
        if (tries < MAX_START_FAILURES && total < 5) {
          state.pending.set(m.name, { tries, total, why: error.message });
        } else {
          state.pending.delete(m.name);
          hub.log?.("startup retry stopped for " + m.name + " after " + tries + " failures: " + error.message);
        }
      } else if (state) {
        state.pending.delete(m.name);
      }
    }
  }
}

export async function registerTypes(hub, state, only) {
  await each(hub, "types", m => typeof m.types === "function" && m.types(hub), state, only);
  await each(hub, "ready", m => m.name === "type" && m.ready?.(hub), state, only);
}

const running = new WeakMap();

async function runStartup(hub, state, only) {
  await registerTypes(hub, state, only);
  await each(hub, "filling", m => fill(hub, m, true), state, only, "filling:first");
  await each(hub, "starting", async m => {
    if (!m.start || state?.inFlight.has(m.name)) return;
    await run(hub, m, "start", 10000, state);
    if (!m.stop) return;
    if (hub.closing) await close(hub, m);
    else state.started.push(m);
  }, state, only);
  await each(hub, "filling", m => fill(hub, m, false), state, only, "filling:rest");
}

function scheduleRetry(hub, state) {
  if (hub.closing || hub.rest || state.timer || !state.pending.size) return;
  const ready = [...state.pending.entries()].filter(([name]) => !state.inFlight.has(name));
  if (!ready.length) return;
  const maxTries = Math.max(...ready.map(([, p]) => p.tries));
  const ms = START_RETRY_DELAYS[Math.min(maxTries - 1, START_RETRY_DELAYS.length - 1)];
  state.timer = setTimeout(() => {
    state.timer = null;
    state.retrying = retryPending(hub, state).finally(() => { state.retrying = null; });
  }, ms);
  state.timer.unref?.();
}

async function retryPending(hub, state) {
  if (hub.closing || hub.rest || !state.pending.size) return;
  const candidates = new Set();
  for (const m of Object.values(hub.modules)) {
    if (hub.tables.rest?.get(m.name)) {
      state.pending.delete(m.name);
      state.blocked.delete(m.name);
      continue;
    }
    if (state.inFlight.has(m.name)) continue;
    if (state.pending.has(m.name) || (state.blocked.has(m.name) && m.needs?.every(dep => candidates.has(dep) || !hub.resting.has(dep)))) {
      candidates.add(m.name);
    }
  }
  if (!candidates.size) return;
  for (const name of candidates) {
    hub.resting.delete(name);
    hub.restingAt?.delete(name);
    state.blocked.delete(name);
  }
  await runStartup(hub, state, candidates);
  const recovered = [...candidates].filter(name => !hub.resting.has(name));
  if (recovered.length && !hub.closing && !hub.rest) {
    hub.reactions?.settle?.();
    hub.work?.kick?.();
    hub.clock?.rearm?.();
  }
  if (state.pending.size) scheduleRetry(hub, state);
}

export async function start(hub) {
  if (hub.store.readOnly || hub.rest || running.has(hub)) return;
  const state = { started: [], done: new Map(), pending: new Map(), blocked: new Set(), inFlight: new Map(), timer: null, retrying: null };
  running.set(hub, state);
  await runStartup(hub, state);
  if (state.pending.size) scheduleRetry(hub, state);
}

async function close(hub, m) {
  try { await run(hub, m, "stop", 2000); }
  catch (error) { hub.fault("closing " + m.name, error); }
}

export async function stop(hub) {
  const state = running.get(hub);
  running.delete(hub);
  if (!state) return;
  if (state.timer) { clearTimeout(state.timer); state.timer = null; }
  await state.retrying;
  for (const m of state.started.reverse()) await close(hub, m);
}
