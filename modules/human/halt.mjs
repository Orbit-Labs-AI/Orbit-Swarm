import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { readEmergencyHalt, writeEmergencyHalt as writeEmergencyHaltFile } from "../../core/halt-file.mjs";
import { local } from "../../core/rights.mjs";
import { languageOf } from "../../core/words.mjs";
import { cutFrozen, freeze, freezeManagedShifts, isManagedShift, thaw } from "../../host/freeze.mjs";
import { affecting, authorize, halted, index, normalizeScope, previewHalt, scopeChain, taskAt, zoneOfScope } from "./halt-scope.mjs";
import { isPerson } from "./point.mjs";
import { localHubId } from "./standing.mjs";
import { fail, parseSpan } from "./types.mjs";

function targetAt(hub, id) {
  const task = taskAt(hub, id);
  if (task) return { rev: task.changed, state: task.state, owner: task.owner, verifier: task.verifier, epoch: task.epoch };
  const session = hub.tables.session.get(id);
  if (session && session.ended == null) return { shift: session.shift, task: session.task, state: session.state };
}

function pin(hub, then, caller) {
  if (!then) return null;
  const target = then.target ?? then.args?.id ?? null;
  const assignment = then.assignment ?? (target && targetAt(hub, target));
  return {
    verb: then.verb, args: then.args ?? {}, target, assignment, rev: then.rev ?? assignment?.rev,
    at: then.at ?? hub.now() + hub.setting("undoFor") * 1000, key: then.key ?? randomUUID(),
    by: caller.person ?? caller.name, role: caller.role, proof: caller.proof, end: caller.end, trust: caller.trust
  };
}

function holdMemberAgents(hub, row) {
  if (!row.now || !hub.modules.resource?.controlAgent) return;
  const sessions = hub.tables.session.all("WHERE ended IS NULL AND origin='hub' AND [end] IS NOT NULL");
  for (const s of sessions) {
    if (!affecting(hub, s).some(h => h.id === row.id)) continue;
    const key = hub.modules.resource.controlAgent(hub, s, "hold", { why: row.why || "halted" }, { halt: row.id });
    if (key && !s.held) {
      const current = hub.tables.session.get(s.name);
      if (current && !current.held && !current.ended)
        hub.tables.session.set(s.name, { noted: { ...current.noted, haltedByHalt: true } });
    }
  }
}

export function confirmMemberHalt(hub, id, machine) {
  const h = index(hub).byId.get(id);
  const meta = h && hub.tables.halt_meta.get(id);
  if (!meta || meta.reached[machine]) return;
  const affected = hub.tables.session.all("WHERE ended IS NULL AND origin='hub' AND [end]=?", machine)
    .filter(s => affecting(hub, s).some(item => item.id === id));
  const pending = affected.some(s => {
    const ctrl = s.noted?.control;
    return s.state !== "held" && !(ctrl && typeof ctrl === "object" && ctrl.action === "hold" && ctrl.delivered);
  });
  if (pending) return;
  hub.tx(() => {
    if (!hub.tables.halt_meta.get(id)?.reached?.[machine])
      recordHaltReached(hub, id, machine, { working: 0, frozen: affected.length });
  });
}

function schedule(hub, row, opts = {}) {
  const { id, wake } = row;
  if (wake != null) hub.at("halt-wake/" + id, wake, () => tickHaltWake(hub, id));
  if (!row.now) {
    if (opts.peer) {
      const here = localHubId(hub);
      const working = hub.tables.session.all("WHERE ended IS NULL AND origin='hub'")
        .filter(s => (s.machine === here || s.machine === "here") && affecting(hub, s).some(h => h.id === id)).length;
      hub.tx(() => { row.reached = recordHaltReached(hub, id, here, { working, frozen: 0 }); });
    }
    return row;
  }
  holdMemberAgents(hub, row);
  if (opts.skipFreeze) return row;
  const frozen = freezeManagedShifts(hub, {
    filter: (_, session) => affecting(hub, session).some(h => h.id === id), freezeFn: opts.freezeFn ?? freeze
  });
  const frozenSet = new Set(Array.isArray(frozen.pids) ? frozen.pids : []);
  const rootPids = Array.isArray(frozen.roots) ? frozen.roots.filter(p => frozenSet.has(p)) : [];
  const stored = rootPids.length ? rootPids : [...frozenSet];
  hub.tx(() => {
    row.reached = recordHaltReached(hub, id, localHubId(hub), frozen);
    hub.tables.halt_meta.set(id, { frozen_pids: stored });
  });
  row.frozen = frozen.frozen;
  row.skipped = frozen.skipped;
  if (stored.length && !opts.noCutTimer) {
    hub.at("halt-cut/" + id, row.at + hub.setting("freezeFor") * 1000, async () => {
      if (!index(hub).byId.has(id)) return;
      const pids = hub.tables.halt_meta.get(id).frozen_pids;
      if (!pids.length) return;
      await (opts.cutFn ?? cutFrozen)(pids);
      hub.tables.halt_meta.set(id, { frozen_pids: [] });
    });
  }
  return row;
}

export function halt(hub, ref, opts = {}, caller = local) {
  const scope = normalizeScope(hub, ref);
  authorize(hub, scope, caller);
  if (opts.dry) return previewHalt(hub, scope, opts);
  const by = caller.person ?? caller.name, now = opts.now ?? scope === "*", why = opts.why?.trim() ?? "";
  const at = hub.now(), end = opts.until ?? opts.ends;
  const until = end == null ? null : typeof end === "number" ? end : at + parseSpan(end);
  if (until != null && until <= at) throw fail("usage", "the end of a halt must be in the future");
  const then = pin(hub, opts.then, caller);
  const wake = then && until ? Math.min(until, then.at) : then?.at ?? until;
  const result = hub.tx(() => {
    if (opts.key) {
      const id = hub.store.value("SELECT halt_id FROM halt_meta WHERE call_key=?", opts.key);
      if (id) {
        const original = hub.tables.halt.get(id);
        if (original.by !== by || original.scope !== scope) throw fail("clash", "this key belongs to another halt");
        return { ...original, now: Boolean(original.now), replayed: true };
      }
    }
    for (const h of index(hub).active.get(scope) ?? []) {
      if (h.by === by && h.why === why && h.now === now && h.until === until && !then && !h.then) {
        return { ...h, deduped: true };
      }
    }
    const row = { hub: localHubId(hub), by, person: Number(isPerson(caller)), scope, why, now, at, until, then, wake };
    const id = hub.tables.halt.add(row);
    row.id = id;
    hub.tables.halt_meta.add({ halt_id: id, call_key: opts.key, reached: {}, frozen_pids: [] });
    delete hub.live.halts;
    hub.count("human.halted." + (scope === "*" ? "all" : scope.split("/")[0]), 1, { zone: zoneOfScope(hub, scope) ?? undefined });
    hub.emit("halt.on", { ref: "halt/" + id, zone: zoneOfScope(hub, scope), by,
      data: { id, scope, why, now, then: then?.verb ?? null, until } });
    hub.after(() => schedule(hub, row, opts));
    return row;
  });
  if (result.now) {
    const view = caller.name === "user" || caller.role === "hub" ? hub : hub.through(caller);
    const reached = hub.tables.halt_meta.get(result.id)?.reached ?? {};
    result.unreached = [...destinations(view)(result)].filter(([machine, target]) =>
      !reached[machine] && !target.online)
      .map(([machine, { agents }]) => ({ machine, agents }));
  }
  return result;
}

export function receiveHalt(hub, { data: { id } }) {
  const row = hub.tables.halt.get(id);
  if (!row || row.hub === localHubId(hub) || !index(hub).byId.has(id) || hub.tables.halt_meta.get(id)) return;
  hub.tables.halt_meta.add({ halt_id: id, reached: {}, frozen_pids: [], then_done: 1 });
  hub.after(() => schedule(hub, { ...row, wake: row.until }, { peer: true }));
}

export function receiveHaltLift(hub, { data: { id, partial } }) {
  const row = hub.tables.halt.get(id);
  if (!row || row.hub === localHubId(hub)) return;
  delete hub.live.halts;
  if (!partial) {
    hub.at("halt-cut/" + id, null);
    hub.at("halt-wake/" + id, null);
  }
  const meta = hub.tables.halt_meta.get(id);
  if (!meta?.frozen_pids?.length) return;
  const { safe, keep } = splitFrozen(hub, meta.frozen_pids);
  const remaining = partial ? keep : [];
  hub.tables.halt_meta.set(id, { frozen_pids: remaining });
  if (!remaining.length) hub.at("halt-cut/" + id, null);
  if (safe.length) hub.after(() => thaw(safe));
}

export function acknowledgeHalt(hub, { by, at, data: { id, machine, working, frozen } }) {
  const meta = hub.tables.halt_meta.get(id);
  if (machine !== by || !meta || meta.reached[machine]) return;
  hub.tables.halt_meta.set(id, { reached: { ...meta.reached, [machine]: { at, working, frozen } } });
}

function recordHaltReached(hub, id, machine, { working, frozen }) {
  const reached = hub.tables.halt_meta.get(id).reached;
  reached[machine] = { at: hub.now(), working, frozen };
  hub.tables.halt_meta.set(id, { reached });
  hub.emit("halt.reached", { ref: "halt/" + id, by: machine, data: { id, machine, working, frozen } });
  return reached;
}

const pidOf = entry => typeof entry === "number" ? entry : entry?.pid;

function splitFrozen(hub, entries) {
  const hasShift = Boolean(hub.tables?.shift || (hub.store.tableInfo ? hub.store.tableInfo("shift").length : hub.store.value("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='shift'")));
  const safe = [], keep = [];
  for (const entry of entries ?? []) {
    const pid = pidOf(entry);
    if (!pid) continue;
    const shift = hasShift ? hub.store.get("SELECT session FROM shift WHERE pid=? AND ended IS NULL ORDER BY started DESC LIMIT 1", pid) : null;
    const session = shift && hub.tables.session.get(shift.session);
    if (!session || !halted(hub, session).length) safe.push(entry);
    else keep.push(entry);
  }
  return { safe, keep };
}

function resume(hub, pids, thawFn) {
  const { safe } = splitFrozen(hub, pids);
  return safe.length ? thawFn(safe).thawed : [];
}

function batches(hub) {
  const sessions = hub.store.all(`SELECT s.name FROM session s LEFT JOIN task t ON t.id=s.task
    WHERE s.ended IS NULL AND s.origin='hub' ORDER BY coalesce(t.priority,9),s.since`);
  const names = sessions.filter(s => !halted(hub, "agent/" + s.name).length).map(s => s.name);
  const batches = [];
  for (let i=0; i<names.length; i+=4) batches.push(names.slice(i,i+4));
  return batches;
}

export function lift(hub, target, caller = local, opts = {}) {
  const by = caller.person ?? caller.name, person = Number(isPerson(caller)), at = hub.now();
  const ids = opts.ids?.map(Number) ?? (/^\d+$/.test(target) ? [Number(target)] : null);
  const scope = ids ? null : normalizeScope(hub, target);
  if (scope) authorize(hub, scope, caller);
  return hub.tx(() => {
    const held = index(hub);
    const targets = ids ? ids.map(id => {
      const original = hub.tables.halt.get(id);
      if (!original || original.lifts != null) throw fail("missing", `there is no halt #${id}`);
      authorize(hub, original.scope, caller);
      return held.byId.get(id);
    }).filter(Boolean) : affecting(hub, scope).filter(h =>
      (!opts.seenIds || opts.seenIds.includes(h.id)) && (opts.maxId == null || h.id <= opts.maxId));
    const result = { lifted: [], thawed: [] };
    for (const h of targets) {
      if (h.person && !person && caller.role !== "hub") {
        throw fail("person", `${h.by} stopped ${h.scope} herself; only a person lets it go on`);
      }
      const part = scope ?? (opts.scope ? normalizeScope(hub, opts.scope) : h.scope);
      if (!scopeChain(hub, part).includes(h.scope)) throw fail("usage", "choose a scope under that halt");
      if (held.lifts.get(h.id)?.has(part)) continue;
      const liftId = hub.tables.halt.add({ hub: localHubId(hub), scope: part, lifts: h.id, why: opts.why ?? "lifted",
        by, person, at, now: 0 });
      const entry = { id: h.id, liftId, scope: part, partial: h.scope !== part, after: at - h.at };
      result.lifted.push(entry);
      if (!entry.partial) hub.at("halt-wake/" + h.id, null);
      hub.emit("halt.off", { ref: "halt/" + h.id, zone: zoneOfScope(hub, part), by, data: { ...entry, by } });
    }
    delete hub.live.halts;
    const toThaw = new Map();
    for (const entry of result.lifted) {
      const meta = hub.tables.halt_meta.get(entry.id);
      if (!meta?.frozen_pids?.length) {
        if (!entry.partial) hub.at("halt-cut/" + entry.id, null);
        continue;
      }
      const { safe, keep } = splitFrozen(hub, meta.frozen_pids);
      const remaining = entry.partial ? keep : [];
      hub.tables.halt_meta.set(entry.id, { frozen_pids: remaining });
      if (!remaining.length) hub.at("halt-cut/" + entry.id, null);
      for (const item of safe) toThaw.set(pidOf(item), item);
    }
    if (toThaw.size && !opts.skipThaw) {
      const list = [...toThaw.values()];
      hub.after(() => { result.thawed = (opts.thawFn ?? thaw)(list).thawed; });
    }
    if (scope === "*" || result.lifted.some(l => l.scope === "*")) result.resumeBatches = batches(hub);
    return result;
  });
}

function cancelled(hub, spec) {
  if (!spec.target) return;
  const current = targetAt(hub, spec.target), before = spec.assignment;
  if (!current) return "target-gone";
  if (["done","dropped"].includes(current.state)) return "target-finished";
  if (before && current.shift !== before.shift) return "shift-changed";
  if (before && (current.owner !== before.owner || current.verifier !== before.verifier || JSON.stringify(current.epoch) !== JSON.stringify(before.epoch))) return "reassigned";
  if (spec.rev != null && spec.rev !== current.rev) return "version-changed";
}

export async function tickHaltWake(hub, id, { runVerb } = {}) {
  const h = hub.tables.halt.get(id), now = hub.now();
  if (!h || h.lifts != null) return { action: "none", reason: "missing" };
  if (hub.store.value("SELECT 1 FROM halt WHERE lifts=? AND scope=? LIMIT 1", id, h.scope)) {
    return { action: "cancelled", reason: "lifted" };
  }
  if (h.until != null && h.until <= now) {
    delete hub.live.halts;
    const meta = hub.tables.halt_meta.get(id);
    if (meta?.frozen_pids?.length) {
      resume(hub, meta.frozen_pids, thaw);
      hub.tables.halt_meta.set(id, { frozen_pids: [] });
      hub.at("halt-cut/" + id, null);
    }
    hub.emit("halt.off", { ref: "halt/" + id, zone: zoneOfScope(hub, h.scope), by: "hub", data: { id, scope: h.scope, after: now - h.at, by: "expired" } });
    return { action: "expired", id };
  }
  const spec = h.then;
  if (!spec || spec.at > now) return { action: "waiting", id, wake: h.wake };
  if (h.until) hub.at("halt-wake/" + id, h.until, () => tickHaltWake(hub, id));
  const caller = { name: spec.by, person: spec.by, role: spec.role, proof: spec.proof, end: spec.end, trust: spec.trust };
  let reason = cancelled(hub, spec);
  try {
    authorize(hub, h.scope, caller);
  } catch (error) {
    if (error.code !== "right" && error.status !== 403) throw error;
    reason = "revoked";
  }
  if (!hub.store.run("UPDATE halt_meta SET then_done=1 WHERE halt_id=? AND then_done=0", id).changes) {
    return { action: "already-done", id };
  }
  if (reason) return { action: "cancelled", reason };
  if (runVerb) await runVerb(hub, spec.verb, spec.args, caller);
  else await hub.do(spec.verb, { args: spec.args, key: spec.key }, caller);
  return { action: "executed", id, verb: spec.verb, target: spec.target };
}

function destinations(hub) {
  const working = hub.tables.session.all("WHERE ended IS NULL AND origin='hub'");
  const links = hub.access ? hub.visibleLinks() : hub.modules.board?.links(hub) ?? [];
  const online = new Set(links.filter(l => l.online).map(l => l.id));
  return halt => {
    const targets = new Map();
    function add(machine, agent) {
      if (machine === "here" || machine === localHubId(hub)) return;
      if (!targets.has(machine)) targets.set(machine, { online: online.has(machine), agents: [] });
      if (agent) targets.get(machine).agents.push(agent);
    }
    if (halt.scope === "*") for (const link of links) add(link.id);
    for (const s of working) if (halt.scope === "*" || scopeChain(hub, s).includes(halt.scope)) add(s.machine, s.name);
    return targets;
  };
}

export function listHalts(hub, view, only) {
  const { byId, lifts } = index(hub), now = hub.now();
  if (!byId.size) return [];
  const targets = destinations(hub);
  const rows = only ? [byId.get(only)].filter(Boolean) : [...byId.values()];
  return rows.map(h => {
    const reached = hub.tables.halt_meta.get(h.id)?.reached ?? {}, unconfirmed = [];
    for (const [machine, { agents }] of targets(h)) {
      if (reached[machine]) continue;
      reached[machine] = null;
      if (now - h.at >= 5000) unconfirmed.push({ machine, since: null, agents: agents.length });
    }
    const { id, scope, why, by, person, at, until, then } = h;
    return { id, scope, why, by, person: Boolean(person), at, now: h.now, until, then,
      lifted: [...(lifts.get(id) ?? [])], reached, unconfirmed };
  });
}

export function showHalt(hub, id, view) {
  return listHalts(hub, view, Number(id))[0] ?? null;
}

export async function emergency({ stateDir, dbFile, why, once, json, signal }, request) {
  const key = once ? "once:" + once : randomUUID();
  const deadline = AbortSignal.timeout(1000);
  try {
    return await request({ signal: AbortSignal.any([signal, deadline]), key });
  } catch (error) {
    if (!deadline.aborted || signal.aborted) throw error;
    const { frozen, skipped, bornBetween } = writeEmergencyHalt({ stateDir, dbFile, key, why });
    const say = languageOf() === "zh"
      ? `调度服务没有响应，已记录本机暂停并冻结 ${frozen.length} 个进程；请用 swarm halt list 核对其他机器。`
      : `The hub did not answer. This machine recorded the halt and froze ${frozen.length} processes. Check other machines with swarm halt list.`;
    return json ? { emergency: true, frozen: frozen.length, skipped: skipped.length, bornBetween: bornBetween.length, say } : say;
  }
}

export const writeEmergencyHalt = (opts = {}) => writeEmergencyHaltFile({ freezeFn: freeze, isManagedShift, ...opts });
export { readEmergencyHalt };

export function importEmergencyHalt(hub, { stateDir = hub.stateDir } = {}) {
  const marker = readEmergencyHalt(stateDir);
  if (!marker) return null;
  const row = halt(hub, "*", { why: marker.why, now: true, key: marker.key }, local);
  hub.after(() => {
    if (readEmergencyHalt(stateDir)?.key === marker.key) fs.rmSync(path.join(stateDir, "HALT"), { force: true });
  });
  return row;
}

export function startHalts(hub) {
  const stateDir = hub.stateDir ?? (hub.store.file !== ":memory:" && path.dirname(hub.store.file));
  if (stateDir && hub.owner && !hub.store.readOnly) {
    const fault = error => hub.fault("emergency halt", error);
    hub.live.haltWatch = fs.watch(stateDir, { persistent: false }, (_, name) => {
      if (name !== "HALT" || hub.closing) return;
      try { importEmergencyHalt(hub, { stateDir }); } catch (error) { fault(error); }
    }).on("error", fault);
    importEmergencyHalt(hub, { stateDir });
  }
  const rows = hub.store.all(`SELECT h.id,h.wake,h.until,m.then_done FROM halt_live a
    CROSS JOIN halt h ON h.id=a.id JOIN halt_meta m ON m.halt_id=h.id WHERE h.wake IS NOT NULL`);
  for (const { id, wake, until, then_done } of rows) {
    const at = then_done ? until : wake;
    if (at != null) hub.at("halt-wake/" + id, at, () => tickHaltWake(hub, id));
  }
}
