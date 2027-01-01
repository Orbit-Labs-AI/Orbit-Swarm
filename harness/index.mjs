import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fail } from "../core/answer.mjs";
import { localOwner } from "../core/rights.mjs";
import { keyExpiryState } from "../host/key.mjs";
import { acp } from "./acp.mjs";
import { claude } from "./claude.mjs";
import { codex } from "./codex.mjs";
import { pi } from "./pi.mjs";
import { play } from "./play.mjs";
import descriptions from "./acp.json" with { type: "json" };
import models from "./models.json" with { type: "json" };

export { models };
export const CONFIG_ENV = Object.freeze({ claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME", pi: "PI_CODING_AGENT_DIR" });
export function configEnv(id, dir, base = process.env) {
  const key = CONFIG_ENV[id];
  if (!key || !dir) return base;
  return { ...base, [key]: dir };
}
export const harnessSQL = `
CREATE TABLE IF NOT EXISTS harness (
  id TEXT PRIMARY KEY, path TEXT, dir TEXT, version TEXT, state TEXT NOT NULL DEFAULT 'new', good TEXT, proof TEXT, accounts TEXT, models TEXT,
  use INTEGER NOT NULL DEFAULT 1, most INTEGER, trust TEXT, home INTEGER NOT NULL DEFAULT 1, about TEXT, why TEXT, checked INTEGER
);`;

export const DEPRECATED_HARNESSES = Object.freeze({
  gemini: "Gemini CLI is no longer supported; use Antigravity (agy) instead."
});

const builtIn = new Map([play, codex, claude, pi, ...descriptions.map(acp)].map(a => [a.id, a]));
const description = (hub, id) => descriptions.find(d => d.id === id) ?? hub.tables.harness.get(id)?.about;

export function deprecatedWhy(id) {
  return Object.hasOwn(DEPRECATED_HARNESSES, id) ? DEPRECATED_HARNESSES[id] : null;
}

export function adapter(hub, id) {
  if (builtIn.has(id)) return builtIn.get(id);
  const d = description(hub, id);
  if (d) return acp(d);
  const retired = deprecatedWhy(id);
  if (retired) fail("state", retired);
  fail("missing", "unknown harness");
}

export function add(hub, d, caller) {
  localOwner(caller);
  const simple = s => typeof s === "string" && /^[a-z0-9][a-z0-9._-]*$/i.test(s);
  const argv = a => Array.isArray(a) && a.every(s => typeof s === "string" && !s.includes("\0"));
  const invalid = field => fail("content", "invalid or missing ACP field: {field}", { field });
  if (d?.v !== 1) invalid("v");
  if (d.speaks !== "acp") invalid("speaks");
  if (!simple(d.id)) invalid("id");
  const retired = deprecatedWhy(d.id);
  if (retired) fail("state", retired);
  const cleanPath = s => typeof s === "string" && path.isAbsolute(s) && !/[\0\s;&|`$<>()'"\\]/.test(s) && !s.split(path.sep).includes("..");
  if (!simple(d.program) && !cleanPath(d.program)) invalid("program");
  if (typeof d.name !== "string" || !d.name.trim()) invalid("name");
  if (!argv(d.start)) invalid("start");
  if (d.screen != null && !argv(d.screen)) invalid("screen");
  if (d.keeps != null && (!Array.isArray(d.keeps) || !d.keeps.every(k => ["look", "asks", "tools.deny", "alone"].includes(k)))) invalid("keeps");
  if (!["turn", "total"].includes(d.usage ?? "turn")) invalid("usage");
  if (builtIn.has(d.id) || hub.tables.harness.get(d.id)) fail("clash", "harness already registered");
  hub.tables.harness.add({ id: d.id, about: d });
  return { id: d.id };
}

export function drop(hub, id, caller) {
  localOwner(caller);
  if (builtIn.has(id)) fail("state", "only an added harness can be removed");
  const row = hub.tables.harness.get(id);
  if (!row?.about && !(row && deprecatedWhy(id))) fail("missing", "no such harness");
  if (hub.store.value("SELECT 1 FROM shift WHERE harness=? AND ended IS NULL", id)) fail("state", "harness is in use");
  hub.tables.harness.drop(id);
  hub.modules.resource?.syncSupplies?.(hub);
}

export function settings(hub, id, opts, caller) {
  localOwner(caller);
  const retired = !builtIn.has(id) && !description(hub, id) ? deprecatedWhy(id) : null;
  if (retired) {
    const existing = hub.tables.harness.get(id);
    const disableOnly = existing && opts.use === "no" &&
      opts.home == null && opts.path == null && opts.dir == null && opts.most == null && opts.trust == null;
    if (disableOnly) {
      hub.tables.harness.put({ id, use: 0, state: "bad", why: retired });
      hub.modules.resource?.syncSupplies?.(hub);
      return { id };
    }
  }
  adapter(hub, id);
  const row = { id };
  for (const key of ["home", "use"]) if (opts[key] != null) {
    if (!["yes", "no"].includes(opts[key])) fail("usage", "choose yes or no");
    row[key] = Number(opts[key] === "yes");
  }
  if (opts.path != null) {
    if (!path.isAbsolute(opts.path)) fail("usage", "an absolute path is required");
    Object.assign(row, { path: opts.path, state: "new", proof: null, version: null });
  }
  if (opts.dir != null) {
    if (opts.dir === "" || opts.dir === "default") {
      Object.assign(row, { dir: null, state: "new", proof: null, version: null, accounts: [] });
    } else {
      if (!path.isAbsolute(opts.dir)) fail("usage", "an absolute folder path is required");
      const st = fs.statSync(opts.dir, { throwIfNoEntry: false });
      if (!st?.isDirectory()) fail("missing", "configuration folder does not exist");
      Object.assign(row, { dir: fs.realpathSync(opts.dir), state: "new", proof: null, version: null, accounts: [] });
    }
  }
  if (opts.most != null) {
    if (!Number.isSafeInteger(opts.most) || opts.most < 1) fail("usage", "--most requires a positive session limit");
    row.most = opts.most;
  }
  if (opts.trust != null) {
    if (!["look", "work", "all"].includes(opts.trust)) fail("usage", "unknown trust level");
    row.trust = opts.trust;
  }
  hub.tables.harness.put(row);
  hub.modules.resource?.syncSupplies?.(hub);
  if (opts.most != null) {
    const openCount = hub.tables.session?.count("era IS NULL AND ended IS NULL AND after IS NULL AND origin='hub' AND harness=?", id) ?? 0;
    if (openCount > opts.most) hub.modules.dispatch?.reclaimIdle?.(hub, openCount - opts.most, { harness: id, includeAsleep: true });
  }
  return { id };
}

function resolveBin(program) {
  if (!program || typeof program !== "string") return null;
  if (path.isAbsolute(program)) return fs.statSync(program, { throwIfNoEntry: false })?.isFile() ? program : null;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, program);
    try {
      if (fs.statSync(candidate).isFile()) { fs.accessSync(candidate, fs.constants.X_OK); return candidate; }
    } catch {}
  }
  return null;
}

export function effectiveGood(row) {
  if (!row?.use) return null;
  if (row.state === "good" && row.good?.version === row.version) {
    return { path: row.path ?? null, version: row.version, fallback: false };
  }
  if (row.state !== "good" && row.good?.path && row.good?.version &&
      row.good.path !== row.path && fs.existsSync(row.good.path)) {
    return { path: row.good.path, version: row.good.version, fallback: true };
  }
  return null;
}

export function list(hub, { all = false } = {}, view = {}) {
  const table = hub.tables.harness;
  const ids = new Set([...builtIn.keys(), ...table.all().map(row => row.id)]);
  const rows = [];
  for (const id of ids) {
    const row = table.get(id);
    if (id === "play" && row?.checked == null) continue;
    if (!all && (!row || row.state === "gone")) continue;
    const retired = !builtIn.has(id) && !description(hub, id) ? deprecatedWhy(id) : null;
    if (retired) {
      rows.push({ id, name: id === "gemini" ? "Gemini CLI" : id, can: {}, state: "bad", version: row?.version ?? null,
        why: retired, use: false, speaks: undefined, install: undefined, machine: hub.ledger?.id ?? "here",
        checked: row?.checked ?? null, accounts: 0, models: [], tried: [], live: false, experimental: false, deprecated: true });
      continue;
    }
    const d = description(hub, id), a = adapter(hub, id), eff = effectiveGood(row);
    rows.push({ id, name: a.name, can: a.can, state: row?.state ?? "new", version: row?.version,
      why: row?.why, use: !!row?.use, speaks: d?.speaks, install: all ? d?.install : undefined,
      ...(eff?.fallback && { fallback: { version: eff.version, path: eff.path } }),
      machine: hub.ledger?.id ?? "here", checked: row?.checked ?? null,
      ...(view.owner && row?.dir ? { dir: row.dir } : {}),
      accounts: (row?.accounts ?? []).filter(account => (account.person ?? "user") ===
        (view.person ?? (view.owner ? "user" : null))).length,
      models: (row?.models ?? []).map(model => model.name ?? model.id ?? model),
      tried: (row?.proof?.steps ?? []).map(({ step, ok, skipped, why, ms }) => ({ step, ok, ...(skipped && { skipped }), ...(why && { why }), ms: ms ?? null })),
      live: !!row?.proof?.live, experimental: !!d?.experimental && !row?.proof?.live });
  }
  const localNode = hub.ledger?.id ?? "here";
  const viewerPerson = view.person ?? (view.owner ? "user" : null);
  for (const [node, remoteList] of hub.live?.remoteHarnesses ?? []) {
    if (!node || node === localNode || hub.tables.device?.get(node)?.state === "cut") continue;
    for (const r of remoteList ?? []) {
      const ownerName = r.person ?? "user";
      if (!view.owner && ownerName !== viewerPerson) continue;
      const d = description(hub, r.id);
      const a = builtIn.has(r.id) ? builtIn.get(r.id) : (d ? acp(d) : null);
      rows.push({
        id: r.id, name: a?.name ?? r.id, can: r.can ?? a?.can ?? {}, state: r.state ?? "good", version: r.version ?? null,
        why: null, use: r.use !== 0, speaks: d?.speaks, machine: node, checked: r.checked ?? null,
        accounts: (r.accounts ?? []).filter(account => (account.person ?? ownerName) === viewerPerson).length,
        models: (r.models ?? []).map(model => model.name ?? model.id ?? model),
        tried: r.tried ?? [], live: true, experimental: false
      });
    }
  }
  return rows;
}

function probeProcess([program, ...args], { input, until, ms = 15000, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { timeout: Math.min(ms, 15000), killSignal: "SIGKILL", ...(env && { env }) });
    let out = "", err = "", done = false, from = 0;
    child.on("error", reject);
    child.on("close", code => resolve({ code: done ? 0 : code ?? 1, out, err }));
    child.stderr.setEncoding("utf8").on("data", s => { if (err.length < 8192) err += s; });
    child.stdout.setEncoding("utf8").on("data", s => {
      if (done) return;
      out += s;
      if (out.length > 4 << 20) { child.kill("SIGKILL"); reject(Error("probe output limit")); return; }
      if (!until) return;
      let end;
      while ((end = out.indexOf("\n", from)) >= 0) {
        const line = out.slice(from, end);
        from = end + 1;
        let value;
        try { value = JSON.parse(line); } catch { continue; }
        if (until(value)) { done = true; child.stdin.end(); child.kill("SIGTERM"); break; }
      }
    });
    child.stdin.on("error", error => { if (error.code !== "EPIPE") reject(error); });
    if (until) { if (input) child.stdin.write(input); }
    else child.stdin.end(input);
  });
}

export async function check(hub, id, { probe } = {}) {
  const { harness } = hub.tables, before = harness.get(id);
  if (!probe && !builtIn.has(id) && !description(hub, id)) {
    const retired = deprecatedWhy(id);
    if (retired) {
      if (before) harness.put({ id, version: null, accounts: [], models: [], checked: hub.now(), state: "bad", use: 0, proof: null, why: retired });
      hub.modules.resource?.syncSupplies?.(hub);
      return { id, state: "bad", version: null, why: retired };
    }
  }
  const runProbe = probe ?? adapter(hub, id).probe;
  const env = configEnv(id, before?.dir);
  const run = ([command, ...args], options) => probeProcess([before?.path ?? command, ...args], { ...options, env });
  let found;
  try { found = await runProbe(run); }
  catch (error) {
    if (error.code !== "ENOENT") {
      hub.count("fault.harness");
      throw error;
    }
    found = { why: "not installed" };
  }
  const { version, accounts, models, signed, why } = found;
  const current = harness.get(id);
  if (before?.path !== current?.path || before?.dir !== current?.dir || before?.about && !current) return;
  const changed = current?.version !== version;
  const state = !version ? "gone" : signed === "no" ? "bad" : changed ? "new" :
    current?.why === "not signed in" ? current.good?.version === version ? "good" : "new" : current?.state ?? "new";
  harness.put({ id, version: version ?? null, accounts: accounts ?? [], models: models ?? [], checked: hub.now(), state,
    proof: changed ? null : current?.proof, why: signed === "no" ? "not signed in" : why ?? null });
  const machine = hub.ledger?.id ?? "here";
  if (version && signed === "no" && current?.use !== 0) {
    const tasks = hub.store.value("SELECT count(*) FROM task WHERE era IS NULL AND state IN ('ready','waiting','held') AND lacks='signin'") ?? 0;
    hub.modules.human.raise(hub, { type: "signin", source: "harness/" + id,
      data: { account: id, machine, command: "swarm harness check " + id, tasks } });
  } else hub.modules.human.settle(hub, "signin:" + id + "@" + machine);
  hub.modules.resource?.syncSupplies?.(hub);
  return { id, state, version };
}

export function signinSource(hub) {
  hub.modules.human.registerSource(hub, "signin", {
    still(hub, { data }) {
      const row = hub.tables.harness.get(data.account);
      return data.machine === (hub.ledger?.id ?? "here") && row?.use === 1 && row.why === "not signed in";
    },
    answers: {
      done(hub, { data }) {
        hub.after(() => check(hub, data.account));
        return { action: "harness.check" };
      },
      skip(hub, { data }) {
        hub.tables.harness.set(data.account, { use: 0 });
        return { action: "account.skip" };
      }
    }
  });
}

const REQUIRED_TRIAL_STEPS = new Set(["start", "message", "end"]);

export async function trial(hub, id, { run, spend }) {
  const table = hub.tables.harness, row = table.get(id);
  if (!row?.version) fail("state", "check the installed harness first");
  const same = () => {
    const current = table.get(id);
    return current?.version === row.version && current.path === row.path && current.state === "trying";
  };
  if (row.state === "trying") fail("state", "trial in progress");
  table.set(id, { state: "trying" });
  const steps = [];
  let stopped = false;
  try {
    for (const step of spend ? ["start", "message", "tool", "stop", "end", "resume", "recall"] : ["start", "end"]) {
      if (stopped && step !== "end") continue;
      const started = hub.now();
      let result;
      try { result = await run(step); }
      catch (error) {
        if (["much", "missing"].includes(error?.error)) throw error;
        result = { ok: false, why: error?.say ?? error?.message ?? String(error), ms: hub.now() - started };
      }
      const entry = {
        step, ok: Boolean(result.ok),
        ...(result.skipped && { skipped: true }),
        ...(result.why && { why: result.why }),
        ms: result.ms, cost: result.cost
      };
      steps.push(entry);
      if (!same()) return { state: "changed", steps };
      if (!entry.ok && !entry.skipped) stopped = true;
    }
    const failed = steps.find(s => !s.ok && !s.skipped);
    const bad = steps.find(s => !s.ok && !s.skipped && REQUIRED_TRIAL_STEPS.has(s.step));
    const goodPath = row.path ?? resolveBin(adapter(hub, id).program);
    const keepGood = !spend && !failed && row.state === "good" && row.good?.version === row.version &&
      (row.good?.path === row.path || row.good?.path === goodPath);
    const state = bad ? "bad" : failed ? "new" : spend || keepGood ? "good" : "new";
    table.set(id, { state, proof: keepGood ? row.proof : { steps, live: spend && state === "good" },
      good: state === "good" ? { version: row.version, path: goodPath } : row.good,
      why: failed ? (failed.why ?? failed.step) : state === "good" ? null : "model trial needs consent" });
    if (failed) hub.count("fault.harness");
    hub.modules.resource?.syncSupplies?.(hub);
    return { state, steps, ...(failed && { exit: 1 }) };
  } catch (error) {
    if (!["much", "missing"].includes(error?.error)) hub.count("fault.harness");
    if (same()) table.set(id, ["much", "missing"].includes(error?.error) ? { state: row.state } :
      { state: "bad", proof: { steps }, why: "trial failed" });
    throw error;
  }
}

export function unrecognized(hub, id, odd, count) {
  if (count < 100 || odd * 100 <= count || hub.tables.harness.get(id)?.state !== "good") return false;
  hub.tables.harness.set(id, { state: "trying", why: "protocol changed" });
  hub.count("fault.harness");
  hub.later?.("harness.canary/" + id, 0, () => {
    if (!hub.closing) check(hub, id).catch(() => {});
  });
  return true;
}

const tailOf = id => String(id ?? "").split("/").at(-1).toLowerCase();
const byModel = new Map(Object.entries(models).flatMap(([key, m]) => [key, m.id, m.name].filter(Boolean).map(id => [tailOf(id), key])));
export const keyOf = name => byModel.get(tailOf(name));

export function resolveModel(hub, name) {
  if (!name) return undefined;
  const known = keyOf(name);
  if (known) return known;
  const wanted = String(name).trim().toLowerCase(), wantedTail = tailOf(name);
  const rows = [
    ...(hub?.tables?.harness?.all?.() ?? []),
    ...[...(hub?.live?.remoteHarnesses?.values?.() ?? [])].flat()
  ];
  for (const row of rows) {
    for (const m of row?.models ?? []) {
      const id = typeof m === "string" ? m : m?.id;
      const label = typeof m === "object" ? m?.name : undefined;
      if (!id) continue;
      if (id.toLowerCase() === wanted || tailOf(id) === wantedTail || label?.toLowerCase() === wanted)
        return keyOf(id) ?? id;
    }
  }
  const trimmed = String(name).trim();
  if (/^[a-z0-9][a-z0-9_.:/-]*$/i.test(trimmed) && inferFamily(trimmed)) return trimmed;
  return undefined;
}

function matches(query, id, account, name) {
  if (!query || query === id || (name && query === name)) return true;
  if (query.includes("/") && query.split("/")[0] !== account) return false;
  return tailOf(query) === tailOf(id) || (name && tailOf(query) === tailOf(name)) || keyOf(id) && keyOf(id) === keyOf(query);
}
export function inferFamily(id) {
  if (!id) return undefined;
  const tail = tailOf(id);
  if (tail === "play-review") return "play-review";
  if (tail === "play") return "play";
  const known = models[keyOf(id)];
  if (known?.family) return known.family;
  if (tail.includes("claude")) return "claude";
  if (/^(gpt-|o[134](?:-|$)|codex)/.test(tail)) return "gpt";
  if (tail.includes("gemini")) return "gemini";
  if (tail.includes("deepseek")) return "deepseek";
  if (tail.includes("minimax")) return "minimax";
  if (tail.includes("kimi") || /^k\d/.test(tail)) return "kimi";
  return undefined;
}
export function credentials(until, now) {
  const { usable, warn } = keyExpiryState({ until }, now);
  return !usable ? "wait" : warn ? "warn" : "ready";
}

export function offers(hub, { harness, model, needs = [], not = [], apart, person, zone, reports, machines, trial = false, native = false, includeUntried = false } = {}) {
  const rows = trial || native ? [hub.tables.harness.get(harness)] : reports ?? [
    ...hub.tables.harness.all(includeUntried ? "WHERE use=1 AND (state IN ('good','new') OR good IS NOT NULL)" : "WHERE use=1 AND (state='good' OR good IS NOT NULL)"),
    ...[...(hub.live.remoteHarnesses?.values() ?? [])].flat()
  ];
  const choices = [], off = hub.setting("offAccounts");
  for (const row of rows) {
    if (!row?.use || harness && harness !== row.id) continue;
    const eff = effectiveGood(row), ready = Boolean(eff);
    if (native) {
      if (!row.version || !["new", "good"].includes(row.state)) continue;
    } else if (trial) {
      if (row.state !== "trying") continue;
    } else if (includeUntried) {
      if (!row.version || !["new", "good"].includes(row.state)) continue;
    } else if (!ready) continue;
    const machine = row.machine ?? hub.ledger?.id ?? "here";
    const localWho = hub.tables.node_line?.get(1)?.person || "user";
    const owner = row.person ?? localWho;
    if (machines ? !machines.has(machine) : owner !== (person ?? localWho)) continue;
    if (row.zones && !row.zones.includes(zone)) continue;
    let can = row.can;
    if (!can) {
      if (!builtIn.has(row.id) && !description(hub, row.id)) continue;
      can = adapter(hub, row.id).can;
    }
    if (!needs.every(k => can.keeps?.includes(k))) continue;
    for (const entry of row.accounts ?? []) {
      const account = typeof entry === "string" ? { id: entry } : entry;
      if (!account.id || off.includes(account.id) || credentials(account.until, hub.now()) === "wait" || not.includes(account.id)) continue;
      const reported = row.models?.length ? row.models : trial ? [{ id: model }] : [];
      for (const m of reported) {
        const id = typeof m === "string" ? m : m.id;
        const provider = m.account ?? (row.id === "pi" && id?.includes("/") ? id.split("/")[0] : null);
        if ((!id && !trial) || provider && provider !== account.id || !matches(model, id, account.id, m.name)) continue;
        const data = models[keyOf(id)] ?? {}, family = m.family ?? inferFamily(id);
        if (apart && [apart].flat().includes(family)) continue;
        choices.push({ harness: row.id, machine: row.machine ?? hub.ledger?.id ?? "here", can, keeps: can.keeps,
          account: account.id, same: account.same ?? null, model: id, name: m.name ?? data.name ?? id,
          family, window: m.window ?? data.window ?? 200_000,
          levels: m.levels ?? data.levels ?? (data.level ? [data.level] : []),
          price: m.price ?? null, hour: m.hour ?? null, room: row.most ?? null, sessions: row.sessions ?? [],
          ...(includeUntried && { ready }) });
      }
    }
  }
  return choices;
}
