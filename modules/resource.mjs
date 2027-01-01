import { spawn } from "node:child_process";
import { deprecatedWhy, effectiveGood } from "../harness/index.mjs";
import { demoLook, sample } from "./machine.mjs";
import { board, get, list as listTypes } from "./type.mjs";
import { page, fail } from "../core/answer.mjs";
import { sets } from "../core/usage.mjs";
import { need } from "../core/rights.mjs";
import { effectivePlaces, gateView } from "./trouble/gate.mjs";
import { agentBudget, agentTerms, renew } from "./dispatch/purse.mjs";
import { budget } from "./dispatch/day.mjs";
import { announce, enable, update, pressure } from "./dispatch/care.mjs";
import { wireSQL, receive, join as joinWire, remote, start, publish, publishCopies, withSlice, disconnected, purgeCutDevice } from "./dispatch/wire.mjs";
import { agentWords, controlAgent, handAgent, joinAgent } from "./dispatch/agent.mjs";
const join = hub => { joinWire(hub); joinAgent(hub); };
import { acknowledgeAgents, reportSoon } from "./dispatch/member-agent.mjs";
import { receiveState, state, applyDropShares } from "./dispatch/report.mjs";
import { loan } from "./dispatch/loan.mjs";
import { samples, width } from "./dispatch/pace.mjs";
import { capacityOf, minus } from "./dispatch/queue.mjs";
import { claim, release, releaseClosed, cancelWaiting, reserve, reconsider, sweep, rest, wake } from "./dispatch/lease.mjs";
export { release, reserve, cancelWaiting, sweep, rest, wake };

export const here = hub => hub.ledger?.id ?? "here";
export const owner = hub => hub.person ?? "user";
export const isOwner = (hub, person, remote = false) => {
  const enrolled = hub.tables.node_line?.get(1)?.person;
  if (remote && enrolled) return person === enrolled;
  return person === owner(hub) || person != null && person === enrolled;
};
export function localId(hub, id) {
  const device = hub.live.node?.device ?? hub.tables.node_line?.get(1)?.device;
  if (!device || typeof id !== "string") return id;
  if (id === device) return here(hub);
  if (id.startsWith(device + "/")) return here(hub) + id.slice(device.length);
  return id;
}
export function remoteId(hub, id) {
  const device = hub.live.node?.device ?? hub.tables.node_line?.get(1)?.device;
  const node = here(hub);
  if (!device || typeof id !== "string") return id;
  if (id === node) return device;
  if (id.startsWith(node + "/")) return device + id.slice(node.length);
  return id;
}
const minute = 60_000;
export const playPlaces = () => process.env.SWARM_DEMO_CREW === "1" ? 14 : 8;

function accountWidth(old, row) {
  if (row.kind !== "account") return { have: row.have, width: old?.width ?? row.width };
  const target = row.have?.jobs ?? 4;
  const hardMost = row.hardMost;
  if (!old?.width) {
    const basePlaces = row.width?.places ?? target;
    const places = hardMost != null ? Math.min(basePlaces, hardMost) : basePlaces;
    return {
      have: { ...row.have, jobs: places },
      width: row.width ? { base: target, ...row.width, places } : { places, base: target }
    };
  }
  const backedOff = old.width.refused != null || old.width.ceiling != null || old.width.until != null;
  const prevBase = old.width.base ?? old.width.places;
  const lowered = prevBase != null && target < prevBase;
  let places = backedOff ? Math.min(old.width.places, target)
    : target > old.width.places ? target
    : lowered ? Math.min(old.width.places, target) : old.width.places;
  if (hardMost != null) places = Math.min(places, hardMost);
  const width = places === old.width.places && old.width.base === target
    ? old.width : { ...old.width, places, base: target };
  return { have: { ...row.have, jobs: places }, width };
}

export function amounts(text, resource, allowed) {
  const parsed = {};
  for (const pair of text.split(",")) {
    const parts = /^([a-zA-Z0-9_.-]+)=(\d+(?:\.\d+)?)([KMB%]?)$/.exec(pair.trim());
    if (!parts) fail("usage", "give a nonnegative amount, for example cores=4,memory=8");
    const [, name, n, unit] = parts;
    const window = resource.kind === "account" && (["week", "day", "5h"].includes(name) ||
      resource.windows?.some(w => w.name === name));
    if (!(allowed ?? Object.keys(resource.have)).includes(name) && !window)
      fail("usage", resource.id + " has no " + name + "; it has " + Object.keys(resource.have).join(", "));
    if (Array.isArray(resource.have[name]) || Object.hasOwn(parsed, name) || (unit === "%" && !window) || (unit && unit !== "%" && name !== "tokens"))
      fail("usage", "invalid amount for " + name);
    const value = Number(n) * ({ K: 1e3, M: 1e6, B: 1e9, "%": .01 }[unit] ?? 1);
    if (!Number.isFinite(value) || (window && value > 1) ||
        (["jobs", "tokens", "ports"].includes(name) && !Number.isSafeInteger(value)))
      fail("usage", "invalid amount for " + name);
    parsed[name] = value;
  }
  return parsed;
}

export function owned(hub, id, caller) {
  const person = caller.person ?? caller.name;
  const row = hub.tables.resource.get(id);
  if (caller.name !== person || person !== owner(hub) || !["user", "person"].includes(caller.role) ||
      !row || row.person !== person || row.node !== here(hub)) fail("right", "only the owner of this resource may change it");
  return row;
}

const personal = (_args, caller) => ({ person: caller.person });

function memberBudget(hub, { amount, off }, caller) {
  const person = caller.person ?? caller.name;
  if (!person || caller.name !== person || person === "guest" || caller.trust === "outside" || caller.as != null)
    fail("right", "only a person may manage their own daily budget");
  if (off && amount != null && amount !== "") fail("usage", "choose either an amount or --off");
  const board = hub.setting("dayBudget") || "";
  if (off || amount === "") {
    hub.tables.person_budget.drop(person);
    return { person, budget: "", ...(board && { board }) };
  }
  if (amount != null) {
    const trimmed = String(amount).trim();
    if (!trimmed) {
      hub.tables.person_budget.drop(person);
      return { person, budget: "", ...(board && { board }) };
    }
    budget(trimmed);
    hub.tables.person_budget.put({ person, budget: trimmed, at: hub.now() });
    return { person, budget: trimmed, ...(board && { board }) };
  }
  const current = hub.tables.person_budget.get(person)?.budget ?? "";
  return { person, budget: current, ...(board && { board }) };
}

function manageable(hub, id, caller) {
  const row = hub.tables.resource.get(id);
  if (row?.zone) {
    need(hub, caller, "lead", row.zone);
    return row;
  }
  return owned(hub, id, caller);
}

function set(hub, { id, most, keep, same }, caller) {
  const row = manageable(hub, id, caller), limits = { ...row.most, ...(most && amounts(most, row)) };
  if (!most && !keep && !same) fail("usage", "give --most, --keep or --same");
  if (keep) for (const [key, value] of Object.entries(amounts(keep, row))) {
    const total = row.have[key];
    if (!Number.isFinite(total) || value > total) fail("usage", "cannot keep that much " + key);
    limits[key] = Math.min(limits[key] ?? total, total - value);
  }
  if (same) {
    const other = hub.tables.resource.get(same);
    if (!other || other.person !== row.person) fail("missing", "no such resource");
    if (other.kind !== "account" || row.kind !== "account") fail("usage", "only accounts may be the same");
    const group = other.same ?? row.same ?? other.id;
    if (row.same && row.same !== group) hub.store.run("UPDATE resource SET same=? WHERE same=? AND person=? AND node=?", group, row.same, row.person, row.node);
    if (row.node === other.node) hub.tables.resource.set(other.id, { same: group });
    hub.tables.resource.set(id, { same: group });
  }
  hub.tables.resource.set(id, { most: limits });
  reconsider(hub);
  publishLocal(hub);
  hub.touch("resource/" + id);
  return { id, most: limits, say: "limits set for " + id };
}

function machineRow(id, look) {
  const have = { cores: look.cores, memory: look.memory, disk: look.totalDisk, ports: [42000, 42999] };
  const free = { cores: Math.max(0, look.cores * (1 - (look.cpu ?? 0) / 100)), memory: look.free, disk: look.disk };
  const others = look.others ?? {
    cores: Math.max(0, have.cores - free.cores - (look.measured?.cores ?? 0)),
    memory: Math.max(0, have.memory - free.memory - (look.measured?.memory ?? 0))
  };
  return { id, kind: "machine", have, free, has: look.has, load: { others,
    each: look.each ?? samples(look.agents ?? []), there: look.there ?? false,
    hot: look.hot, battery: look.battery, measured: look.measured } };
}

function span(name) {
  if (["week", "weekly"].includes(name)) return 168;
  if (["day", "daily"].includes(name)) return 24;
  const duration = /^(\d+)([dhm])$/.exec(name);
  return duration ? Number(duration[1]) * ({ d: 24, h: 1, m: 1 / 60 })[duration[2]] : null;
}

function publishLocal(hub) {
  publishCopies(hub);
  if (hub.live.memberClient?.online) hub.after(() => hub.live.memberClient?.syncState().catch(() => {}));
}

const clustered = hub => Boolean(hub.peer || hub.live.helm);
const resolvedSame = (hub, old, row) => {
  if (!clustered(hub) && old?.same && row._autoSame && old.same === row._autoSame) return null;
  return old?.same ?? row.same ?? null;
};

function autoSameMap(hub) {
  const map = new Map();
  for (const h of hub.tables.harness?.all() ?? []) {
    for (const entry of h.accounts ?? []) {
      if (entry && typeof entry === "object" && entry.id && entry.same) map.set(entry.id, entry.same);
    }
  }
  return map;
}

function clearStaleSoloSame(hub, node) {
  if (clustered(hub)) return;
  const autoSame = autoSameMap(hub);
  if (!autoSame.size) return;
  const prefix = node + "/";
  for (const old of hub.tables.resource.all("WHERE node=? AND kind='account' AND same IS NOT NULL", node)) {
    const acct = old.id.startsWith(prefix) ? old.id.slice(prefix.length) : null;
    if (acct && autoSame.get(acct) === old.same) hub.tables.resource.set(old.id, { same: null });
  }
}

function harnessSupplies(hub, node, machineHas) {
  const byId = new Map();
  const isCluster = clustered(hub);
  const demo = playPlaces();
  const autoSame = autoSameMap(hub);
  const rows = hub.modules.allowance?.accounts?.(hub, { owner: true }) ?? [];
  for (const { account, windows, until, off } of rows) {
    const h = account === "play" ? hub.tables.harness?.get("play") : null;
    const jobs = h?.most ?? (account === "play" && machineHas?.includes("play") ? demo : 4);
    const detected = autoSame.get(account);
    byId.set(node + "/" + account, {
      id: node + "/" + account, kind: "account", have: { jobs }, has: [account],
      ...(h?.most != null && { hardMost: h.most }),
      ...(detected && { _autoSame: detected }),
      state: off || until > hub.now() ? "shut" : "ready",
      windows: windows.map(({ window: name, used, resets, at, estimated }) => ({
        name, span: span(name), used, resets, at, ...(estimated && { estimated: true })
      }))
    });
  }
  const off = hub.setting?.("offAccounts") ?? [];
  const harnesses = hub.tables.harness?.all("WHERE use=1 AND (state='good' OR good IS NOT NULL)") ?? [];
  for (const h of harnesses) {
    if (!effectiveGood(h) || !h.about && deprecatedWhy(h.id)) continue;
    const jobs = h.most ?? (h.id === "play" && machineHas?.includes("play") ? demo : 4);
    const models = (h.models ?? []).map(m => typeof m === "string" ? { id: m } : m).filter(m => m?.id);
    for (const entry of h.accounts ?? []) {
      const account = typeof entry === "string" ? { id: entry } : entry;
      if (!account?.id) continue;
      const id = node + "/" + account.id;
      const prev = byId.get(id);
      const has = [...new Set([...(prev?.has ?? []), account.id, h.id, ...models.map(m => m.id)])];
      const hardMost = h.most != null && prev?.hardMost != null ? Math.min(h.most, prev.hardMost) : (h.most ?? prev?.hardMost ?? null);
      byId.set(id, {
        ...prev, id, kind: "account", have: { jobs }, has,
        ...(hardMost != null && { hardMost }),
        same: prev?.same ?? (isCluster ? account.same : null) ?? null,
        ...(account.same && { _autoSame: account.same }),
        state: prev?.state === "shut" || off.includes(account.id) ? "shut" : "ready"
      });
    }
    for (const m of models) {
      const id = node + "/model/" + m.id;
      if (byId.has(id)) continue;
      byId.set(id, {
        id, kind: "model", have: { jobs }, free: { jobs },
        has: [...new Set([h.id, m.family, m.id].filter(Boolean))], state: "ready"
      });
    }
  }
  return [...byId.values()];
}

function providers(hub, node, look) {
  const rows = harnessSupplies(hub, node, look?.has);
  const slots = Math.max(1, Math.floor(look?.cores ?? 4));
  rows.push({ id: node + "/sandbox/clean", kind: "sandbox", have: { jobs: slots }, free: { jobs: slots }, has: ["clean"], state: "ready" });
  if (look?.has?.includes("docker"))
    rows.push({ id: node + "/sandbox/container", kind: "sandbox", have: { jobs: slots }, free: { jobs: slots }, has: ["container", "docker"], state: "ready" });
  if (Number.isFinite(look?.totalDisk) && Number.isFinite(look?.disk))
    rows.push({ id: node + "/storage", kind: "storage", have: { disk: look.totalDisk }, free: { disk: look.disk }, has: ["disk"], state: look.disk < 1 ? "full" : "ready" });
  return rows;
}

export function syncSupplies(hub) {
  if (hub.closing || hub.live.successor || hub.ledger?.picture?.dirty) return;
  const node = here(hub), table = hub.tables.resource, machine = table.get(node);
  if (!machine) return;
  const person = owner(hub), seen = hub.now();
  const fresh = harnessSupplies(hub, node, machine.has);
  const keep = new Set(fresh.map(r => r.id));
  hub.tx(() => {
    const n = (machine.n ?? 0) + 1;
    for (const row of fresh) {
      const old = table.get(row.id);
      if (old && (old.kind !== row.kind || old.person !== person || old.node !== node)) continue;
      const sized = accountWidth(old, row);
      const { _autoSame, hardMost: _hm, ...clean } = row;
      table.put({ has: [], ...clean, node, person, n, seen,
        have: sized.have, width: sized.width,
        state: old?.state === "off" ? "off" : clean.state ?? "ready",
        most: old?.most ?? {}, same: resolvedSame(hub, old, row), off: old?.off ?? null, why: old?.why ?? null });
      if (!old || old.state === "away") hub.emit("resource.here", { ref: "resource/" + row.id, by: "hub" });
    }
    clearStaleSoloSame(hub, node);
    for (const old of table.all("WHERE node=? AND kind='model'", node)) {
      if (keep.has(old.id)) continue;
      const busy = hub.tables.lease.all("WHERE node=? AND ended IS NULL", node).some(l => Object.hasOwn(l.takes, old.id));
      if (!busy && !hub.tables.share?.count("resource=?", old.id)) {
        table.drop(old.id);
        hub.emit("resource.away", { ref: "resource/" + old.id, by: "hub" });
      }
    }
    reconsider(hub);
    publishLocal(hub);
  });
}

function accountFor(hub, offer) {
  const node = offer.machine ?? here(hub), id = node + "/" + offer.account;
  const current = hub.tables.resource.get(id);
  if (current) return current;
  const slots = playPlaces();
  const h = hub.tables.harness?.get(offer.harness);
  const jobs = h?.most ?? (offer.harness === "play" && hub.tables.resource.get(node)?.has?.includes("play") ? slots : 4);
  return { id, node, kind: "account", person: owner(hub),
    have: { jobs }, width: { places: jobs, base: jobs }, most: {}, has: [offer.harness, offer.model], state: "ready", seen: hub.now() };
}

function provide(hub, offer) {
  const row = accountFor(hub, offer);
  if (row.node === here(hub) && !hub.tables.resource.get(row.id)) hub.tables.resource.add(row);
}

export function observe(hub, account, event = {}) {
  const node = here(hub), table = hub.tables.resource, id = node + "/" + account;
  const old = table.get(id), row = providers(hub, node).find(r => r.id === id) ?? old;
  if (!row) return;
  if (event.seq != null && old?.width?.lastSeq === event.seq) return;
  const w = width(old?.width, hub.now(), event);
  if (event.seq != null) w.lastSeq = event.seq;
  if (event.reset) { delete w.until; delete w.pause; w.reopened = hub.now(); }
  table.put({ ...row, node, person: owner(hub), n: (old?.n ?? 0) + 1, seen: hub.now(),
    have: { ...row.have, jobs: w.places }, width: w, state: old?.state === "off" ? "off" : row.state });
  reconsider(hub);
}

const PROBE_STATES = new Set(["ready", "busy", "shut", "full", "away", "off"]);
const PROBE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/;
const PROBE_TIMEOUT_MS = 10_000;
const PROBE_MAX_OUT = 1 << 20;

function validProbeAmounts(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  const entries = Object.entries(obj);
  if (!entries.length) return false;
  return entries.every(([k, v]) => k && !["__proto__", "constructor", "prototype"].includes(k) && typeof v === "number" && Number.isFinite(v) && v >= 0);
}

function probeAllowed(hub, type) {
  if (!type.starts) return true;
  if (type.by === "program") return true;
  const localPerson = owner(hub);
  if (type.by === localPerson) return true;
  return Boolean(hub.modules.context?.allowed?.(hub, localPerson, type.starts, []));
}

function runProbeCommand(command, { timeoutMs = PROBE_TIMEOUT_MS, signal } = {}) {
  return new Promise(resolve => {
    const safeEnv = {};
    for (const k of ["PATH", "HOME", "LANG", "TZ", "TMPDIR"]) if (process.env[k]) safeEnv[k] = process.env[k];
    const isArr = Array.isArray(command);
    const file = isArr ? command[0] : (process.platform === "win32" ? "cmd.exe" : "/bin/sh");
    const args = isArr ? command.slice(1) : (process.platform === "win32" ? ["/c", command] : ["-c", command]);
    let child;
    try {
      child = spawn(file, args, { env: safeEnv, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    } catch (error) {
      return resolve({ ok: false, out: "", err: error.message, timedOut: false, overflow: false, code: 1 });
    }
    let out = "", err = "", timedOut = false, overflow = false, done = false;
    const stopChild = () => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        try { child.kill("SIGKILL"); } catch {}
      }
    };
    const finish = code => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ ok: code === 0 && !timedOut && !overflow, out, err, timedOut, overflow, code: code ?? 1 });
    };
    const onAbort = () => { timedOut = true; stopChild(); };
    const timer = setTimeout(() => { timedOut = true; stopChild(); }, timeoutMs);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.setEncoding("utf8").on("data", chunk => {
      if (out.length + chunk.length > PROBE_MAX_OUT) { overflow = true; stopChild(); return; }
      out += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", chunk => {
      if (err.length < 8192) err += chunk.slice(0, 8192 - err.length);
    });
    child.on("error", error => { err += error.message; finish(1); });
    child.on("close", code => finish(code));
  });
}

function parseProbeOutput(out) {
  const rows = [], seenIds = new Set();
  for (const raw of String(out ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const item = JSON.parse(line);
    if (!item || typeof item !== "object" || Array.isArray(item)) throw Error("probe line must be a JSON object");
    if (typeof item.id !== "string" || !PROBE_ID.test(item.id) || seenIds.has(item.id)) throw Error("invalid probe id");
    if (!validProbeAmounts(item.have)) throw Error("invalid probe have");
    if (item.free != null && !validProbeAmounts(item.free)) throw Error("invalid probe free");
    if (item.has != null && (!Array.isArray(item.has) || item.has.some(x => typeof x !== "string"))) throw Error("invalid probe has");
    if (item.state != null && !PROBE_STATES.has(item.state)) throw Error("invalid probe state");
    seenIds.add(item.id);
    rows.push({
      id: item.id,
      have: item.have,
      free: item.free ?? item.have,
      has: item.has ?? [],
      state: item.state ?? "ready",
      why: typeof item.why === "string" ? item.why : null
    });
  }
  return rows;
}

function zeroAmounts(have) {
  return Object.fromEntries(Object.keys(have ?? {}).map(k => [k, 0]));
}

export async function probeCustomResources(hub, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  resource.types(hub);
  if (hub.closing || hub.live.successor || hub.ledger?.picture?.dirty) return [];
  const probedTypes = listTypes(hub, "resource", { all: false })
    .filter(t => !t.aside && !t.abstract && t.rules?.probe?.value);
  if (!probedTypes.length) return [];
  const node = here(hub), person = owner(hub), table = hub.tables.resource, updated = [];
  for (const t of probedTypes) {
    if (hub.closing) break;
    const prevRows = table.all("WHERE node=? AND kind=?", node, t.id).filter(r => r.load?.probed);
    const shutAll = why => {
      if (!prevRows.length) return;
      const seen = hub.now();
      hub.tx(() => {
        for (const old of prevRows) {
          table.set(old.id, {
            state: old.state === "off" ? "off" : "shut",
            free: zeroAmounts(old.have),
            why,
            seen,
            n: (old.n ?? 0) + 1
          });
          updated.push(table.get(old.id));
        }
        reconsider(hub);
        publishLocal(hub);
      });
    };
    if (!probeAllowed(hub, t)) {
      shutAll("probe requires local consent");
      continue;
    }
    const res = await runProbeCommand(t.rules.probe.value, { timeoutMs, signal: hub.signal });
    if (hub.closing) break;
    let items;
    try {
      if (!res.ok) throw Error(res.timedOut ? "probe timed out" : "probe failed");
      items = parseProbeOutput(res.out);
    } catch (error) {
      shutAll(res.timedOut ? "probe timed out" : (error.message || "probe failed"));
      continue;
    }
    const seen = hub.now(), seenIds = new Set();
    hub.tx(() => {
      for (const item of items) {
        const id = node + "/" + item.id;
        const old = table.get(id);
        if (old && (old.kind !== t.id || old.person !== person || old.node !== node)) continue;
        seenIds.add(id);
        table.put({
          id, kind: t.id, zone: t.scope || null, node, person,
          have: item.have, free: item.free, has: item.has,
          most: old?.most ?? {},
          load: { probed: true, type: t.scope ? t.scope + ":" + t.id : t.id },
          state: old?.state === "off" ? "off" : item.state,
          why: old?.state === "off" ? old.why : item.why,
          off: old?.off ?? null,
          n: (old?.n ?? 0) + 1, seen
        });
        if (!old || old.state === "away" || old.state === "shut") {
          hub.emit("resource.here", { ref: "resource/" + id, by: "hub", zone: t.scope || null });
        }
        updated.push(table.get(id));
      }
      for (const old of prevRows) {
        if (seenIds.has(old.id)) continue;
        table.set(old.id, {
          state: old.state === "off" ? "off" : "shut",
          free: zeroAmounts(old.have),
          why: "probe omitted resource",
          seen,
          n: (old.n ?? 0) + 1
        });
        updated.push(table.get(old.id));
      }
      reconsider(hub);
      publishLocal(hub);
    });
  }
  return updated;
}

export async function report(hub, look, supplies) {
  resource.types(hub);
  look ??= demoLook(hub) ?? await sample(undefined, hub.setting("sampling") ? hub.setting("giveWay") : "never");
  if (hub.closing) return;
  const runProbes = supplies === undefined;
  const node = here(hub), person = owner(hub), seen = hub.now();
  supplies ??= providers(hub, node, look);
  const table = hub.tables.resource, machine = machineRow(node, look);
  const rows = hub.tx(() => {
    if (node !== "here") {
      for (const ghost of table.all("WHERE node='here'")) {
        const busy = hub.tables.lease.all("WHERE ended IS NULL").some(l => Object.hasOwn(l.takes, ghost.id));
        if (!busy && !hub.tables.share?.count("resource=?", ghost.id)) table.drop(ghost.id);
      }
    }
    const n = (table.get(node)?.n ?? 0) + 1;
    for (const row of [machine, ...supplies]) {
      const old = table.get(row.id);
      if (old && (old.kind !== row.kind || old.person !== person || old.node !== node))
        throw Error("resource identity changed: " + row.id);
      const sized = accountWidth(old, row);
      const { _autoSame, hardMost: _hm, ...clean } = row;
      table.put({ has: [], ...clean, node, person, n, seen,
        have: sized.have, width: sized.width,
        state: old?.state === "off" ? "off" : clean.state ?? "ready",
        most: old?.most ?? {}, same: resolvedSame(hub, old, row), off: old?.off ?? null, why: old?.why ?? clean.why ?? null });
      if (!old || old.state === "away") hub.emit("resource.here", { ref: "resource/" + row.id, by: "hub" });
    }
    clearStaleSoloSame(hub, node);
    reconsider(hub);
    pressure(hub, machine);
    publishLocal(hub);
    return table.all("WHERE node = ?", node);
  });
  if (runProbes) {
    await probeCustomResources(hub);
    return table.all("WHERE node = ?", node);
  }
  return rows;
}

export function changed(hub, look) {
  const old = hub.tables.resource.get(here(hub));
  if (!old || hub.now() - old.seen >= 45_000) return true;
  const { free, load } = machineRow(old.id, look);
  return load.there !== old.load.there || load.hot !== old.load.hot || load.battery !== old.load.battery ||
    Object.keys(free).some(key => Math.abs(free[key] - old.free[key]) >= .1 * old.have[key]);
}

export function effective(hub, resource) {
  if (resource?.kind !== "account") return resource;
  const r = withSlice(hub, resource);
  const account = r.id.slice(r.node.length + 1), provider = account.replace(/-\d+$/, "");
  const pool = "provider/" + provider + "@" + r.node;
  const gate = target => gateView(hub.store.get("SELECT mode,places,due FROM gate WHERE target=?", target));
  const shared = gate(pool), own = gate("account/" + account);
  if (!shared && !own) return r;
  const ceiling = Math.min(r.width?.ceiling ?? Infinity, effectivePlaces(own, r.have.jobs), effectivePlaces(shared, r.have.jobs));
  return { ...r, width: { ...r.width, ceiling }, providerGate: shared && { pool, jobs: effectivePlaces(shared, r.have.jobs) },
    gate: !ceiling && { ...(own ?? shared), target: own ? "account/" + account : pool } };
}

export function usable(hub, claim) {
  const live = hub.tables.lease.all("WHERE ended IS NULL AND state != 'waits'");
  const rows = [];
  for (const row of hub.tables.resource.all()) {
    if (hub.tables.device?.get(row.node)?.state === "cut") continue;
    const resource = effective(hub, row);
    const share = loan(hub, resource, claim);
    if (resource.person !== claim.person && !share) continue;
    let { most, free } = capacityOf(resource);
    for (const lease of live) if (lease.takes[resource.id]) free = minus(free, lease.takes[resource.id]);
    for (const [k, v] of Object.entries(free)) if (Number.isFinite(v) && v < 0) free[k] = 0;
    if (share) {
      const baseMost = most, baseFree = free;
      most = {}; free = {};
      for (const [k, n] of Object.entries(baseMost)) {
        const optIn = k === "gpu" || k === "jobs";
        most[k] = optIn ? 0 : n;
        if (Object.hasOwn(baseFree, k)) free[k] = optIn ? 0 : baseFree[k];
      }
      for (const [k, n] of Object.entries(share.most ?? {})) {
        most[k] = Object.hasOwn(baseMost, k) ? Math.min(baseMost[k], n) : n;
        const avail = Object.hasOwn(share.available ?? {}, k) ? share.available[k] : n;
        free[k] = Math.max(0, Math.min(most[k], Object.hasOwn(baseFree, k) ? Math.min(baseFree[k], avail) : avail));
      }
    }
    rows.push({ resource, free, most, share });
  }
  return rows;
}

const ownView = (hub, view) => hub.access?.caller.person ?? view?.person ?? (view?.owner ? owner(hub) : undefined);
export const cursor = row => Buffer.from(String(row.id)).toString("base64url");
export function filtered(records, args) {
  const wantType = args.type ? String(args.type).replace(/^(?:type\/)?resource\/:?/, "") : null;
  const rows = records.filter(r => (!args.machine || args.machine === r.node) &&
    (!wantType || wantType === (r.kind ?? r.mode) || args.type === (r.kind ?? r.mode)) &&
    (args.since == null || (r.seen ?? r.at) >= args.since) &&
    (args.until == null || (r.seen ?? r.at) < args.until) && !args.period);
  const next = args.page ? rows.findIndex(r => cursor(r) === args.page) : -1;
  if (args.page && next < 0) fail("usage", "no such page");
  return page(rows.slice(next + 1), { limit: args.limit, cursorAfter: cursor });
}

function projectMachineFree(hub, r) {
  if (r?.kind !== "machine" || !r.have || !r.free) return r;
  const leases = hub.tables.lease.all("WHERE ended IS NULL AND state != 'waits' AND node = ?", r.node);
  if (!leases.length) return r;
  const booked = {};
  for (const l of leases) {
    const takes = l.takes?.[r.id];
    if (!takes) continue;
    for (const [k, v] of Object.entries(takes)) {
      if (Number.isFinite(v) && v > 0) booked[k] = (booked[k] ?? 0) + v;
    }
  }
  if (!Object.keys(booked).length) return r;
  const free = { ...r.free };
  for (const [k, taken] of Object.entries(booked)) {
    if (!Number.isFinite(r.have[k])) continue;
    const base = Math.min(r.have[k], (r.free[k] ?? r.have[k]) + (r.load?.measured?.[k] ?? 0));
    free[k] = Number(Math.max(0, Math.min(r.have[k], base - taken)).toFixed(2));
  }
  return { ...r, free };
}

function list(hub, args, view) {
  const { person, free, zone } = args;
  const me = ownView(hub, view);
  const rows = [];
  for (const raw of hub.tables.resource.all()) {
    const r = projectMachineFree(hub, raw);
    if (args.id && args.id !== r.id || zone && r.zone && r.zone !== zone || person && person !== r.person || free && r.state !== "ready") continue;
    if (r.person === me) {
      const human = !hub.access || hub.access.human;
      rows.push(human ? { ...r, shares: hub.tables.share.all("WHERE resource=?", r.id) } : { ...r });
      continue;
    }
    if (!hub.access && view?.owner) {
      rows.push({ ...r, windows: undefined, shares: hub.tables.share.all("WHERE resource=?", r.id) });
      continue;
    }
    if (hub.access) {
      const lent = hub.tables.share.first("WHERE resource=? AND (until IS NULL OR until>?)", r.id, hub.now());
      if (lent) rows.push({ id: r.id, kind: r.kind, node: r.node, state: r.state, most: lent.most, free: lent.available });
      else if (r.zone) rows.push({ id: r.id, kind: r.kind, zone: r.zone, node: r.node, state: r.state, have: r.have, free: r.free, most: r.most, has: r.has });
    }
  }
  return filtered(rows, args);
}

const amountsText = values => Object.entries(values ?? {}).filter(([,v]) => Number.isFinite(v))
  .map(([key,v]) => key + "=" + Number(v.toFixed(2))).join(", ");

function leaseRow(l) {
  const taken = Object.values(l.takes ?? {}).map(amountsText).filter(Boolean).join("; ");
  return [l.id, l.what, l.node, l.state, l.task, l.run && "R" + l.run, taken,
    l.start && l.state === "waits" ? "by " + new Date(l.start).toISOString() : "", l.why].filter(Boolean);
}

function resourceWords(r) {
  return [[r.id, r.kind, r.state, r.why].filter(Boolean).join("  "),
    ...[["capacity", r.have], ["free", r.free], ["limits", r.most]]
      .filter(([, values]) => amountsText(values)).map(([label, values]) => label + ": " + amountsText(values)),
    ...[...r.leases ?? [], ...r.queue ?? []].map(l => leaseRow(l).join("  "))].join("\n");
}

function show(hub, { id }, view) {
  const row = projectMachineFree(hub, hub.tables.resource.get(id));
  const me = ownView(hub, view);
  if (row && row.person !== me && !(!hub.access && view?.owner)) {
    const loan = list(hub, { id }, view).rows.find(r => r.id === id);
    if (loan) return loan;
    fail("missing", "no such resource");
  }
  if (!row) fail("missing", "no such resource");
  const own = row.person === me && (!hub.access || hub.access.human);
  const day = own && row.kind === "machine" ? hub.store.all(
    "SELECT at,cpu,free,disk,working FROM sample WHERE machine=? AND era IS NULL AND at>=? ORDER BY at",
    row.node === here(hub) ? "here" : row.node, hub.now() - 1440 * minute) : [];
  const live = hub.tables.lease.all("WHERE ended IS NULL AND node=? ORDER BY ahead", row.node)
    .filter(r => Object.hasOwn(r.takes, id) && (own ? r.person === row.person : !r.private));
  return { ...row, ...(own ? {} : { windows: undefined }), day, leases: live.filter(r => r.state !== "waits"), queue: live.filter(r => r.state === "waits") };
}

function add(hub, { name, type = "thing", jobs, has = [], zone }, caller) {
  need(hub, caller, zone ? "lead" : "own", zone ?? { person: owner(hub) });
  if (!/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(name) || !(jobs > 0)) fail("usage", "give a name and a positive job count");
  resource.types(hub);
  const kind = get(hub, "resource", type, undefined, { zone }).id;
  if (["machine", "model", "account", "storage", "sandbox"].includes(kind)) fail("usage", "that resource must be measured");
  const id = zone ? zone + "/" + name : name;
  if (hub.tables.resource.get(id)) fail("clash", "resource already exists: " + id);
  hub.tables.resource.add({ id, kind, zone, node: here(hub), person: owner(hub), have: { jobs }, free: { jobs },
    most: {}, has, state: "ready", seen: hub.now() });
  hub.emit("resource.here", { by: caller.name, zone, ref: "resource/" + id });
  publishLocal(hub);
  return { id, say: "added " + id };
}

function drop(hub, { id }, caller) {
  const row = manageable(hub, id, caller);
  if (["machine","account","model","storage","sandbox"].includes(row.kind)) fail("usage", "switch measured resources off instead");
  if (hub.tables.lease.all("WHERE ended IS NULL").some(l => Object.hasOwn(l.takes, id))) fail("clash", "a lease still uses " + id);
  if (hub.tables.share.count("resource=?", id)) fail("clash", "stop lending it first");
  hub.tables.resource.drop(id);
  hub.emit("resource.away", { ref: "resource/" + id, by: caller.name, zone: row.zone });
  publishLocal(hub);
  return { id, say: "removed " + id };
}

const mine = "person IN (SELECT name FROM me)";
const personMine = "person = (SELECT actor_person FROM meta) AND (zone IS NULL OR zone IN (SELECT zone FROM reach))";
const zoneSeen = "zone IS NOT NULL AND zone IN (SELECT zone FROM reach)";
export const resource = {
  types(hub) {
    if (board(hub, "resource")) return;
    board(hub, "resource", { title: "Resources", zh: "资源", folder: new URL("../types/resource/", import.meta.url),
      keys: {
        amounts: { type: "list", order: "adds", about: "What may be taken",
          each: { type: "parts", parts: { name: { type: "text", must: true }, unit: { type: "text" }, returned: { type: "flag" } } } },
        probe: { type: "command", order: "fixed", starts: true, about: "Measure supply as JSON" }
      },
      facts: { free: { parts: "any" }, machine: "text" },
      uses: (w, id) => w.store.get("SELECT count(*) AS items,max(seen) AS last FROM resource WHERE kind=?", id)
    });
  },
  name: "resource", skill: "swarm-resource", needs: ["machine", "allowance", "task", "type"], playPlaces, report, probeCustomResources, syncSupplies, publishLocal, changed, here, owner, isOwner, localId, remoteId, observe, provide, accountFor, agentBudget, agentTerms, claim, reserve, release, cancelWaiting, sweep, rest, wake, usable, renew, receive, receiveState, disconnected, acknowledgeAgents, applyDropShares, join, remote, state, update, publish, effective,
  agentWords, controlAgent, handAgent,
  on: {
    "session.*": reportSoon,
    "share.*": (hub, e) => {
      if (hub.tables.resource.get(e.data.resource)?.node === here(hub)) publishCopies(hub);
    },
    "limit.observed": (hub, e) => observe(hub, e.ref.slice(8), { seq: e.seq }),
    "limit.empty": (hub, e) => observe(hub, e.ref.slice(8), { empty: true, resets: e.data.until, seq: e.seq }),
    "limit.back": (hub, e) => observe(hub, e.ref.slice(8), { reset: true, seq: e.seq }),
    "type.added": (hub, e) => { if (e.data?.board === "resource") hub.after(() => probeCustomResources(hub).catch(() => {})); },
    "type.allowed": (hub, e) => { if (e.data?.board === "resource") hub.after(() => probeCustomResources(hub).catch(() => {})); },
    "member.cut": { at: () => "each", run: (hub, e) => {
      if (e.data?.end) purgeCutDevice(hub, e.data.end);
      else if (e.data?.who && !e.data?.invitation) {
        for (const d of hub.tables.device?.all("WHERE person=? AND state='cut'", e.data.who) ?? []) purgeCutDevice(hub, d.id);
      }
    } }
  },
  async start(hub) {
    start(hub);
    await hub.modules.machine.monitor(hub, resource);
    for (const row of hub.tables.resource.all("WHERE off IS NOT NULL AND node=?", here(hub))) update(hub, row.id);
  },
  audits: {
    orphanLease: {
      find: (hub, limit) => hub.tables.lease.all(`WHERE node=? AND state IN ('held','waits') AND ended IS NULL AND run IS NULL
        AND session IN (SELECT name FROM session WHERE ended IS NOT NULL AND origin='hub' AND machine=?)
        LIMIT ?`, here(hub), here(hub), limit),
      mend(hub, [lease]) {
        releaseClosed(hub, lease);
        return hub.tables.lease.get(lease.id).state === "ended";
      }
    }
  },
  sql: wireSQL + `CREATE TABLE IF NOT EXISTS lease (id TEXT PRIMARY KEY, node TEXT NOT NULL, what TEXT NOT NULL, request TEXT NOT NULL, digest TEXT NOT NULL, takes TEXT NOT NULL, ports TEXT, allot TEXT, used TEXT,
  person TEXT NOT NULL, zone TEXT, private INTEGER NOT NULL DEFAULT 0, task TEXT, run INTEGER, session TEXT, parent TEXT, trace TEXT, share TEXT, epoch TEXT NOT NULL,
  state TEXT NOT NULL, ahead INTEGER NOT NULL, asked INTEGER NOT NULL, start INTEGER, began INTEGER, until INTEGER, ended INTEGER, why TEXT, boot TEXT, final TEXT, acked INTEGER, silentAt INTEGER) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS lease_open ON lease(node, state) WHERE ended IS NULL;
CREATE INDEX IF NOT EXISTS lease_task ON lease(task) WHERE task IS NOT NULL;
CREATE INDEX IF NOT EXISTS lease_unacked ON lease(node, id) WHERE final IS NOT NULL AND acked IS NULL;
CREATE TABLE IF NOT EXISTS peak (what TEXT NOT NULL, n INTEGER NOT NULL, memory REAL, cores REAL, disk REAL, minutes REAL, PRIMARY KEY (what, n)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS dispatch_pause(session TEXT PRIMARY KEY,lease TEXT,day INTEGER,reason TEXT,target TEXT,at INTEGER,resumed INTEGER);
CREATE TABLE IF NOT EXISTS lease_renew(id TEXT PRIMARY KEY, seq INTEGER NOT NULL, answer TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lease_counter (n INTEGER NOT NULL);
INSERT INTO lease_counter SELECT 0 WHERE NOT EXISTS(SELECT 1 FROM lease_counter);
CREATE TABLE IF NOT EXISTS resource (id TEXT PRIMARY KEY, kind TEXT NOT NULL, person TEXT NOT NULL, node TEXT NOT NULL, via TEXT, zone TEXT, same TEXT,
  have TEXT NOT NULL, has TEXT, free TEXT, most TEXT, load TEXT, windows TEXT, width TEXT, state TEXT NOT NULL, why TEXT, off TEXT,
  n INTEGER NOT NULL DEFAULT 0, seen INTEGER) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS person_budget (person TEXT PRIMARY KEY, budget TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;`,
  tables: {
    lease: { key: "id", json: ["request", "share", "final", "takes", "ports", "allot", "used", "epoch"],
      local: true, ref: row => "lease/" + row.id, sees: "person IN (SELECT name FROM me) OR (private = 0 AND zone IN (SELECT zone FROM reach))" },
    resource: { key: "id", json: ["have", "has", "free", "most", "load", "windows", "width", "off"],
      local: true, ref: row => "resource/" + row.id, sees: mine + " OR " + personMine + " OR id IN (SELECT resource FROM share) OR " + zoneSeen,
      hides: {
        ...Object.fromEntries("load windows width same".split(" ").map(k => [k, mine])),
        ...Object.fromEntries("have free most off why has seen n via".split(" ").map(k => [k, mine + " OR " + personMine + " OR " + zoneSeen]))
      } },
    person_budget: { key: "person", writer: "group", sees: mine }
  },
  handles: { resource: { find: (hub, id) => hub.tables.resource.get(id) ?? hub.tables.resource.get(localId(hub, id)), id: row => row.id, place: row => row.zone ?? undefined } },
  settings: {
    lapse: { value: 90_000, say: "milliseconds without a remote report before a lease lapses" },
    giveAway: { value: 15 * 60_000, say: "milliseconds of silence before a lapsed lease's work is given to somebody else" },
    dayBudget: { global: true, value: "", validate: budget, say: "daily allowance for each person, in dollars or tokens" }
  },
  events: { ...Object.fromEntries(["here","away","off","on","empty","free"].map(k => ["resource." + k,{ keep: "month", local: true }])),
    "lease.lapsed": { keep: "month" } },
  verbs: {
    "resource.off": { at: "here", right: "own", place: personal, about: { at: "When planned maintenance starts", for: "How long to keep the resource drained" }, args: "<id:resource> --at:time --for:span --now? [why:text...]",
      say: "drain a resource before planned maintenance", eg: ["swarm resource off here update"],
      run: (hub, args, caller) => announce(hub, manageable(hub, args.id, caller), args, caller.name) },
    "resource.on": { at: "here", right: "own", place: personal, args: "<id:resource>", say: "take new work again", eg: ["swarm resource on here"],
      run: (hub, { id }, caller) => enable(hub, manageable(hub, id, caller), caller.name) },
    "resource.add": { at: "here", right: "own", place: personal, about: { type: "Resource type", has: "Capability tags this resource provides" }, args: "<name:text> --type:type=thing --jobs:int=1 --has:text, --zone:zone",
      say: "count a limited resource", eg: ["swarm resource add staging --jobs 1"], run: add },
    "resource.drop": { at: "here", right: "own", place: personal, args: "<id:resource>", say: "remove an unused counted resource",
      eg: ["swarm resource drop bench"], run: drop },
    "resource.set": { at: "here", right: "own", place: personal, about: { most: "Maximum share the swarm may take (for example cores=4)", keep: "Reserve kept free for the host", same: "Account resource that shares the same underlying account" }, args: "<id:resource> --most:text --keep:text --same:resource",
      say: "limits what the swarm may take of a resource", eg: ["swarm resource set here --most cores=4"], run: set },
    "member.budget": { at: "lead", right: "own", place: personal,
      about: { amount: "Daily spending limit in dollars or tokens (for example $20 or 5M tokens)", off: "Clear your personal daily spending limit" },
      args: "[amount:text] --off?",
      say: "View, set or clear your own daily spending limit",
      eg: ["swarm member budget '$20'", "swarm member budget", "swarm member budget --off"],
      words(r, lang) {
        const zh = lang === "zh";
        const board = r?.board ? (zh ? `（看板每日上限：${r.board}。）` : ` (Board daily limit: ${r.board}.)`) : "";
        if (r?.budget) return zh ? `你的个人每日预算是 ${r.budget}。${board}` : `Your personal daily budget is ${r.budget}.${board}`;
        return zh ? `未设置个人每日预算。${board}` : `No personal daily budget is set.${board}`;
      },
      run: memberBudget }
  },
  reads: {
    leases: { command: "lease.list", right: "see", about: { on: "Filter leases by machine or resource ID" }, args: "FILTERS --task:task --on --state",
      say: "show current and settled leases", eg: ["swarm lease list --task T12"],
      row: leaseRow,
      run(w, args, view) {
        const me = ownView(w, view), { zone, on, machine, state, type, since, until, limit = 50 } = args;
        if (!me && !w.access) return { rows: [] };
        const id = args.task && w.modules.task.resolve(w, args.task).id;
        const conditions = [], values = [];
        function add(sql, ...args) { conditions.push(sql); values.push(...args); }
        if (id) add("task=?", id);
        if (zone) add("zone=?", zone);
        if (on) add("node=?", on);
        if (machine) add("node=?", machine);
        if (state) add("state=?", state);
        if (type) add("what=?", type);
        if (since != null) add("asked>=?", since);
        if (until != null) add("asked<?", until);
        if (args.period) add("task IN (SELECT id FROM task WHERE era=?)", args.period);
        if (!w.access) add(view.owner ? "(person=? OR private=0)" : "person=?", me);
        if (args.page) {
          const last = w.tables.lease.get(Buffer.from(args.page, "base64url").toString());
          if (!last || !w.access && last.person !== me && (last.private || !view.owner)) fail("usage", "no such page");
          add("(ended IS NOT NULL,-asked,id)>(?,?,?)", Number(last.ended != null), -last.asked, last.id);
        }
        const rest = (conditions.length ? "WHERE " + conditions.join(" AND ") : "") +
          " ORDER BY ended IS NOT NULL, asked DESC, id LIMIT ?";
        const rows = w.tables.lease.all(rest, ...values, Math.min(1001, limit + 1))
          .map(l => me === l.person ? l : { id: l.id, state: l.state, task: l.task, zone: l.zone, start: l.start });
        return page(rows, { limit, cursorAfter: cursor });
      } },
    resources: { command: "resource.list", right: "see", args: sets.FILTERS.replace("--type:type", "--type:text") + " --person:person --free?",
      say: "lists the resources you can use", eg: ["swarm resource list --free"], run: list, row: r => [r.id, r.kind, r.state] },
    resource: { command: "resource.show", right: "see", args: "<id:resource>",
      say: "shows capacity, limits and recent load", eg: ["swarm resource show here"], words: resourceWords, run: show }
  }
};
