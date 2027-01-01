import { agentReports, receiveAgents } from "./member-agent.mjs";
import { bootID } from "../../host/identity.mjs";
import { may, through } from "../../core/rights.mjs";
import { adapter, effectiveGood, offers } from "../../harness/index.mjs";
import { closing, withdraw } from "./loan.mjs";
import { reconsider } from "./lease.mjs";
import { settle, stillAssigned } from "./purse.mjs";

const plainObj = v => v && typeof v === "object" && !Array.isArray(v);
const badKey = k => k === "__proto__" || k === "constructor" || k === "prototype";
const validPorts = v => Array.isArray(v) && v.length === 2 && Number.isSafeInteger(v[0]) && Number.isSafeInteger(v[1]) && v[0] >= 0 && v[0] <= v[1];
function validAmounts(obj, allowPorts = false) {
  if (!plainObj(obj)) return false;
  for (const [k, v] of Object.entries(obj)) {
    if (badKey(k)) return false;
    if (allowPorts && k === "ports") { if (!validPorts(v)) return false; continue; }
    if (!Number.isFinite(v) || v < 0) return false;
  }
  return true;
}
function validWindows(list) {
  if (!Array.isArray(list) || list.length > 32) return false;
  return list.every(w => plainObj(w) &&
    (w.name == null || typeof w.name === "string") &&
    Number.isFinite(w.span) && w.span > 0 &&
    Number.isFinite(w.used) && w.used >= 0 &&
    (w.resets == null || Number.isFinite(w.resets)));
}
const resourceStates = new Set(["ready", "full", "shut", "off"]);
const shareKeys = ["cores", "memory", "jobs", "disk", "gpu", "ports"];
function mapResourceId(id, node) {
  if (typeof id !== "string" || !id || id.length > 200) return null;
  if (id === "here" || id === node) return node;
  if (id.startsWith("here/")) return node + id.slice(4);
  if (id.startsWith(node + "/")) return id;
  return null;
}

export const here = hub => hub.modules.resource.here(hub);
export const same = (a, b) => a?.length === 2 && b?.length === 2 && a[0] === b[0] && a[1] === b[1];

export function reconcile(leases, report, prior) {
  const out = { end: [], again: [], ack: [], settle: [], updates: [] };
  if (prior && (report.turn < prior.turn || report.turn === prior.turn &&
      (report.boot !== prior.boot || report.n <= prior.n))) return { ...out, stale: true };
  if (!report.full && (!prior || prior.turn !== report.turn || report.n !== prior.n + 1)) return { ...out, full: true };
  const missing = new Map(leases.map(r => [r.id, r]));
  for (const entry of report.leases) {
    const local = missing.get(entry.id);
    if (!local || !same(entry.epoch, local.epoch)) { out.end.push(entry.id); continue; }
    missing.delete(entry.id);
    if (entry.final) {
      if (local.ended == null) out.settle.push(entry);
      out.ack.push(entry.id);
    } else if (local.ended != null) out.end.push(entry.id);
    else if (entry.state === "held" || entry.state === "waits") out.updates.push(entry);
  }
  if (report.full) for (const r of missing.values()) if (r.ended == null) out.again.push(r.id);
  return out;
}

export function state(hub, target, turn) {
  turn ??= hub.live.resourceTurn ?? (hub.tables.node_line ? hub.store.value("SELECT turn FROM node_identity WHERE id=1") : null) ?? 1;
  const n = hub.store.value(`INSERT INTO lease_send VALUES(?,1)
    ON CONFLICT(node) DO UPDATE SET n=n+1 RETURNING n`, target);
  const node = here(hub), prefix = target + ":";
  const leases = hub.tables.lease.all("WHERE node=? AND (ended IS NULL OR acked IS NULL) AND substr(id,1,?)=?",
    node, prefix.length, prefix).map(r => ({ id: r.id, state: r.state, epoch: r.epoch, final: r.final,
      start: r.start == null ? null : Math.max(0, r.start - hub.now()) / 1000, ports: r.ports }));
  const localHarnesses = hub.tables.harness?.all("WHERE use=1 AND (state='good' OR good IS NOT NULL)") ?? [];
  for (const offer of offers(hub, { reports: localHarnesses })) hub.modules.resource.provide(hub, offer);
  const localResources = hub.tables.resource.all("WHERE node=?", node);
  const resources = localResources.map(({ id, kind, zone, same, have, has, free, most, load, windows, width, state, why, off, n: rn, seen }) =>
    ({ id, kind, zone, same, have, has, free, most, load, windows, width, state, why, off, n: rn, seen }));
  const resourceIds = new Set(localResources.map(r => r.id));
  const stopped = hub.store.all("SELECT resource,whom,at FROM share_revoked WHERE immediate=1").filter(s => resourceIds.has(s.resource));
  const shares = hub.tables.share ? hub.tables.share.all("ORDER BY id")
    .filter(s => resourceIds.has(s.resource))
    .map(({ resource, whom, most, available, hours, until, spent, at }) =>
      ({ resource, whom, most, available, hours, until, spent, at })) : [];
  const harness = localHarnesses
    .map(h => ({ h, eff: effectiveGood(h) }))
    .filter(({ eff }) => Boolean(eff))
    .map(({ h, eff }) => {
      let can;
      try { can = adapter(hub, h.id).can; } catch { can = {}; }
      const tried = (h.proof?.steps ?? []).map(({ step, ok, skipped, ms }) => ({
        step, ok: Boolean(ok), ...(skipped && { skipped: true }), ...(Number.isFinite(ms) && { ms })
      }));
      return { id: h.id, version: eff.version, state: "good", good: { version: eff.version },
        accounts: h.accounts ?? [], models: h.models ?? [], most: h.most ?? null, can,
        ...(Number.isFinite(h.checked) && { checked: h.checked }), ...(tried.length && { tried }) };
    });
  const sessions = agentReports(hub, target, leases);
  for (const agent of sessions) if (agent.more) {
    const lease = leases.find(l => l.id === agent.lease);
    if (lease.final) Object.assign(lease, { state: "held", final: null });
  }
  return { n, full: true, turn, boot: hub.live.resourceBoot ?? bootID(), leases, resources, shares, harness, stopped,
    ...(sessions.length && { sessions }) };
}

export function receiveState(hub, body, caller) {
  const device = caller?.end && hub.tables.device.get(caller.end);
  if (!["member", "swarm"].includes(caller?.trust) || !device || device.person !== caller.person ||
      device.kind !== "node" || device.state !== "open" || device.until != null && device.until <= hub.now() ||
      body?.full !== true || body.query != null || body.ack != null ||
      body.node != null && body.node !== caller.end || !Array.isArray(body.leases))
    throw Error("invalid device report");
  return received(hub, caller.end, body, caller.person);
}

function applyResources(hub, node, packet, person) {
  if (packet.resources === undefined) return false;
  if (!Array.isArray(packet.resources) || packet.resources.length > 256) throw Error("invalid resource report");
  const seenIds = new Set(), now = hub.now(), ownerName = person ?? "user";
  let touched = false;
  for (const r of packet.resources) {
    if (!plainObj(r) || typeof r.kind !== "string" || !r.kind || r.kind.length > 64 || !validAmounts(r.have, true))
      throw Error("invalid resource report");
    if (r.free != null && !validAmounts(r.free) || r.most != null && !validAmounts(r.most))
      throw Error("invalid resource report");
    if (r.windows != null && !validWindows(r.windows))
      throw Error("invalid resource report");
    if (r.load != null && (!plainObj(r.load) || r.load.measured != null && !validAmounts(r.load.measured)))
      throw Error("invalid resource report");
    const id = mapResourceId(r.id, node);
    if (!id || seenIds.has(id)) throw Error("invalid resource report");
    if (r.state != null && !resourceStates.has(r.state)) throw Error("invalid resource report");
    const existing = hub.tables.resource.get(id);
    if (existing && (existing.node !== node || (person && existing.person !== person)))
      throw Error("invalid resource report");
    seenIds.add(id);
    const state = r.state ?? "ready";
    hub.tables.resource.put({
      id, kind: r.kind, person: ownerName, node, via: here(hub), zone: null,
      same: typeof r.same === "string" ? r.same : null,
      have: r.have,
      has: Array.isArray(r.has) ? r.has.filter(x => typeof x === "string") : [],
      free: plainObj(r.free) ? r.free : null,
      most: plainObj(r.most) ? r.most : {},
      load: plainObj(r.load) ? r.load : null,
      windows: r.windows ?? null,
      width: plainObj(r.width) ? r.width : null,
      state, why: typeof r.why === "string" ? r.why : null,
      off: plainObj(r.off) ? r.off : null,
      n: packet.n, seen: now
    });
    if (!existing || existing.state === "away") hub.emit("resource.here", { ref: "resource/" + id, by: "hub" });
    touched = true;
  }
  const existingRows = hub.tables.resource.all("WHERE node=?", node).filter(r => !person || r.person === person);
  for (const old of existingRows) {
    if (seenIds.has(old.id)) continue;
    const busy = hub.tables.lease.all("WHERE node=? AND ended IS NULL", node).some(l => Object.hasOwn(l.takes, old.id));
    if (!busy && (!hub.tables.share || !hub.tables.share.count("resource=?", old.id))) {
      hub.tables.resource.drop(old.id);
      hub.emit("resource.away", { ref: "resource/" + old.id, by: "hub" });
    } else if (old.state !== "away") {
      hub.tables.resource.set(old.id, { state: "away" });
      hub.emit("resource.away", { ref: "resource/" + old.id, by: "hub" });
    }
    touched = true;
  }
  return touched;
}

function applyShares(hub, node, packet, person) {
  const dropShares = [];
  if (packet.shares === undefined || !hub.tables.share) return { touched: false, dropShares };
  if (!Array.isArray(packet.shares) || packet.shares.length > 256) throw Error("invalid resource report");
  const now = hub.now(), ownerName = person ?? "user", accepted = new Set();
  const who = person ? { name: person, person, trust: "member", end: node } : null;
  const visiblePerson = who ? through(hub, who).tables.person : hub.tables.person;
  let touched = false;
  if (packet.stopped !== undefined && (!Array.isArray(packet.stopped) || packet.stopped.length > 256)) throw Error("invalid resource report");
  for (const stop of packet.stopped ?? []) {
    if (!plainObj(stop) || typeof stop.whom !== "string" || !Number.isFinite(stop.at)) throw Error("invalid resource report");
    const id = mapResourceId(stop.resource, node), resource = id && hub.tables.resource.get(id);
    if (!resource || resource.node !== node || person && resource.person !== person) throw Error("invalid resource report");
    const old = hub.tables.share.first("WHERE resource=? AND whom=? AND at<=?", id, stop.whom, stop.at);
    if (old) {
      withdraw(hub, old, true);
      touched = true;
    }
    dropShares.push({ resource: stop.resource, whom: stop.whom, at: stop.at, ack: true });
  }
  for (const s of packet.shares) {
    if (!plainObj(s) || typeof s.whom !== "string" || !s.whom || !plainObj(s.most)) throw Error("invalid resource report");
    const id = mapResourceId(s.resource, node);
    const target = id && hub.tables.resource.get(id);
    if (!target || target.node !== node || (person && target.person !== person)) throw Error("invalid resource report");
    const rev = hub.store.get("SELECT at,immediate FROM share_revoked WHERE resource=? AND whom=?", id, s.whom);
    if (rev && rev.at >= (s.at ?? 0)) { dropShares.push({ resource: s.resource, whom: s.whom, at: rev.at, now: !!rev.immediate }); continue; }
    const entries = Object.entries(s.most);
    if (!entries.length || entries.some(([k, v]) => k === "__proto__" || k === "constructor" || !Number.isFinite(v) || v < 0 ||
        shareKeys.includes(k) && Number.isFinite(target.have?.[k]) && v > target.have[k]) ||
        !entries.some(([, v]) => v > 0) ||
        target.kind === "account" && (!(s.most.tokens > 0) || !(s.most.jobs > 0)))
      throw Error("invalid resource report");
    if (s.hours != null) {
      if (typeof s.hours !== "string") throw Error("invalid resource report");
      closing(s.hours, now);
    }
    if (s.until != null) {
      if (!Number.isFinite(s.until)) throw Error("invalid resource report");
      if (s.until <= now) continue;
    }
    if (s.whom !== "*") {
      if (s.whom.startsWith("@")) {
        const p = s.whom.slice(1);
        if (p !== "user" && !visiblePerson?.get(p)) continue;
      } else {
        if (!hub.tables.zone?.get(s.whom) || (who && !may(hub, who, "see", s.whom))) continue;
      }
    }
    const available = Object.fromEntries(entries.map(([k, v]) => {
      const cur = plainObj(s.available) && Number.isFinite(s.available[k]) ? s.available[k] : v;
      return [k, Math.max(0, Math.min(v, cur))];
    }));
    const existing = hub.tables.share.first("WHERE resource=? AND whom=?", id, s.whom);
    if (existing) {
      hub.tables.share.set(existing.id, { most: s.most, available, hours: s.hours ?? null,
        until: s.until ?? null, spent: plainObj(s.spent) ? s.spent : existing.spent, by: ownerName,
        at: Number.isFinite(s.at) ? s.at : existing.at });
    } else {
      const key = hub.tables.share.add({ resource: id, whom: s.whom, most: s.most, available,
        hours: s.hours ?? null, until: s.until ?? null, spent: plainObj(s.spent) ? s.spent : null,
        by: ownerName, at: Number.isFinite(s.at) ? s.at : now });
      if (hub.kinds.has("share.added"))
        hub.emit("share.added", { by: ownerName, ref: "share/" + key, data: { resource: id, whom: s.whom, most: s.most, until: s.until ?? null } });
    }
    accepted.add(id + "\0" + s.whom);
    touched = true;
  }
  const nodeRes = new Set(hub.tables.resource.all("WHERE node=?", node).filter(r => !person || r.person === person).map(r => r.id));
  const reportedKeys = new Set(packet.shares.map(s => mapResourceId(s.resource, node) + "\0" + s.whom));
  for (const rev of hub.store.all("SELECT resource,whom FROM share_revoked")) {
    if (nodeRes.has(rev.resource) && !reportedKeys.has(rev.resource + "\0" + rev.whom))
      hub.store.run("DELETE FROM share_revoked WHERE resource=? AND whom=?", rev.resource, rev.whom);
  }
  for (const old of hub.tables.share.all()) {
    if (!nodeRes.has(old.resource) || accepted.has(old.resource + "\0" + old.whom)) continue;
    withdraw(hub, old, false);
    touched = true;
  }
  return { touched, dropShares };
}

function applyHarnesses(hub, node, packet, person) {
  if (packet.harness === undefined) return;
  if (!Array.isArray(packet.harness) || packet.harness.length > 64) throw Error("invalid resource report");
  const ownerName = person ?? "user";
  const rows = [];
  for (const h of packet.harness) {
    if (!plainObj(h) || typeof h.id !== "string" || !h.id || h.state !== "good" || typeof h.version !== "string" || !h.version ||
        !plainObj(h.good) || h.good.version !== h.version || !Array.isArray(h.accounts) || !Array.isArray(h.models))
      throw Error("invalid resource report");
    const accounts = h.accounts.map(a => {
      if (typeof a === "string" && a.length > 0) return a;
      if (plainObj(a) && typeof a.id === "string" && a.id.length > 0 &&
          (a.until == null || Number.isFinite(a.until)) && (a.same == null || typeof a.same === "string"))
        return { id: a.id, ...(a.until != null && { until: a.until }), ...(a.same != null && { same: a.same }) };
      throw Error("invalid resource report");
    });
    const models = h.models.map(m => {
      if (typeof m === "string" && m.length > 0) return m;
      if (plainObj(m) && typeof m.id === "string" && m.id.length > 0 &&
          (m.family == null || typeof m.family === "string") &&
          (m.account == null || typeof m.account === "string") &&
          (m.name == null || typeof m.name === "string"))
        return { id: m.id, ...(m.family != null && { family: m.family }), ...(m.account != null && { account: m.account }),
          ...(m.name != null && { name: m.name }),
          ...(Number.isFinite(m.window) && { window: m.window }),
          ...(Array.isArray(m.levels) && m.levels.every(x => typeof x === "string") && { levels: m.levels }),
          ...(Number.isFinite(m.price) && { price: m.price }),
          ...(Number.isFinite(m.hour) && { hour: m.hour }) };
      throw Error("invalid resource report");
    });
    let can;
    if (h.can != null) {
      if (!plainObj(h.can) || (h.can.keeps != null && (!Array.isArray(h.can.keeps) || !h.can.keeps.every(k => typeof k === "string"))))
        throw Error("invalid resource report");
      can = h.can;
    }
    const tried = Array.isArray(h.tried) ? h.tried
      .filter(s => plainObj(s) && typeof s.step === "string" && typeof s.ok === "boolean")
      .slice(0, 16)
      .map(s => ({ step: s.step, ok: s.ok, ...(s.skipped && { skipped: true }), ...(Number.isFinite(s.ms) && { ms: s.ms }) })) : [];
    rows.push({ id: h.id, version: h.version, state: "good", good: { version: h.version }, use: 1,
      machine: node, person: ownerName, accounts, models,
      most: Number.isSafeInteger(h.most) ? h.most : null, can,
      ...(Number.isFinite(h.checked) && { checked: h.checked }), ...(tried.length && { tried }) });
  }
  const map = hub.live.remoteHarnesses ??= new Map();
  const changed = JSON.stringify(map.get(node) ?? null) !== JSON.stringify(rows);
  map.set(node, rows);
  return changed;
}

export function received(hub, node, packet, person) {
  if (!Number.isSafeInteger(packet.n) || !Number.isSafeInteger(packet.turn) || !packet.boot || !Array.isArray(packet.leases))
    throw Error("invalid resource report");
  return hub.tx(() => {
    const prior = hub.store.get("SELECT * FROM lease_report WHERE node=?", node);
    const allowed = l => !person || l.person === person || Boolean(l.share);
    const local = hub.tables.lease.all("WHERE node=? AND ended IS NULL", node).filter(allowed);
    for (const entry of packet.leases) if (entry.final) {
      const previous = hub.tables.lease.get(entry.id);
      if (previous?.node === node && previous.ended != null && allowed(previous)) local.push(previous);
    }
    const result = reconcile(local, packet, prior);
    if (result.full || result.stale) return result;
    const resChanged = applyResources(hub, node, packet, person);
    const { touched: shareChanged, dropShares } = applyShares(hub, node, packet, person);
    const harnessChanged = applyHarnesses(hub, node, packet, person);
    const settled = result.settle.filter(e => !e.final?.no && stillAssigned(hub, hub.tables.lease.get(e.id)));
    const granted = [...settled];
    for (const entry of result.updates) {
      hub.later("lease.giveAway/" + entry.id);
      const row = hub.tables.lease.get(entry.id);
      const wasLapsed = row.state === "lapsed";
      if (!stillAssigned(hub, row)) {
        result.end.push(row.id);
        continue;
      }
      const start = entry.start == null ? row.start : Math.min(row.start ?? Infinity, hub.now() + entry.start * 1000);
      hub.tables.lease.set(entry.id, { state: entry.state, ports: entry.ports, start, silentAt: null });
      if (wasLapsed && entry.state === "held" && row.task) {
        const task = hub.tables.task?.get(row.task);
        if (task?.lacks === "away" && (!hub.ledger || hub.ledger.owns("task", task)))
          hub.modules.task.waits(hub, task, null);
      }
      if (entry.state === "held") granted.push(entry);
    }
    const sessions = receiveAgents(hub, node, person, packet, granted, settled);
    for (const entry of result.settle) {
      hub.later("lease.giveAway/" + entry.id);
      const row = hub.tables.lease.get(entry.id);
      const used = settle(hub, row, entry.final.used);
      hub.tables.lease.set(entry.id, { state: "ended", used, ended: hub.now(), final: entry.final, why: entry.final.why });
    }
    if (resChanged || shareChanged) reconsider(hub);
    if (harnessChanged) hub.modules.dispatch?.soon?.(hub);
    hub.store.run("INSERT OR REPLACE INTO lease_report VALUES(?,?,?,?,?)", node, packet.turn, packet.boot, packet.n, hub.now());
    if (!hub.store.value("SELECT 1 FROM lease WHERE node=? AND state='silent' AND ended IS NULL LIMIT 1", node))
      hub.later("lease.lapse/" + node);
    for (const entry of [...result.settle, ...result.updates]) {
      if (entry.state === "waits") continue;
      const waiter = hub.live.grants?.get(entry.id);
      if (waiter) hub.after(() => result.end.includes(entry.id) ? waiter.reject(Error("stale lease")) : waiter.resolve(hub.tables.lease.get(entry.id)));
    }
    return { end: result.end, again: result.again, ack: result.ack, ...(dropShares.length && { dropShares }),
      ...(sessions.length && { sessions }) };
  });
}

export function applyDropShares(hub, answer) {
  if (!answer?.dropShares?.length || !hub.tables.share) return 0;
  let dropped = 0;
  hub.tx(() => {
    for (const d of answer.dropShares) {
      if (Number.isFinite(d.at)) hub.live.shareFloor = Math.max(hub.live.shareFloor ?? 0, d.at);
      const id = hub.modules.resource.localId(hub, d.resource);
      if (d.ack) {
        hub.store.run("DELETE FROM share_revoked WHERE resource=? AND whom=? AND at=? AND immediate=1", id, d.whom, d.at);
        continue;
      }
      const row = hub.tables.share.first("WHERE resource=? AND whom=?", id, d.whom);
      if (!row || row.at > d.at) continue;
      withdraw(hub, row, d.now === true);
      dropped++;
    }
    if (dropped) reconsider(hub);
  });
  return dropped;
}
