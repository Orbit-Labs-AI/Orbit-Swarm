import { hash } from "node:crypto";
import * as loan from "./loan.mjs";
import { account } from "./pace.mjs";
import { gateClaimProbe } from "../trouble/gate.mjs";
import { book, settle, transientBudgetWait } from "./purse.mjs";
import { capacityOf, estimate, fits, next } from "./queue.mjs";

const minute = 60_000;
const physical = ["cores", "memory", "disk", "gpu", "ports"];
const jobs = new Set(["run", "check", "land"]);
const local = hub => hub.modules.resource.here(hub);
const waiting = hub => hub.live.claims ??= new Map();
const active = hub => hub.tables.lease.all("WHERE node=? AND ended IS NULL ORDER BY asked,id", local(hub));
const measurement = r => JSON.stringify([r.profile ?? r.check ?? r.digest, r.envd ?? r.env]);
const vector = takes => Object.fromEntries(Object.entries(takes).flatMap(([id, amounts]) =>
  Object.entries(amounts).map(([k, v]) => [id + ":" + k, v])));

function answer(row) {
  const base = { id: row.id, epoch: row.epoch, allot: row.allot };
  if (row.ended != null) return { ...base, ...row.final };
  if (row.state === "waits") return { ...base, wait: true, start: row.start };
  return { ...base, held: true, ports: row.ports, amounts: row.takes[row.node], machine: row.node };
}

function positive(value, key) {
  if (!Number.isFinite(value) || value < 0 || (["jobs", "ports"].includes(key) && !Number.isSafeInteger(value)))
    throw Error("invalid amount: " + key);
  return value;
}

function terms(node, raw) {
  const r = { ...raw.needs, ...raw };
  const what = r.what ?? "run";
  if (!r.person) throw Error("the claim needs a person");
  const minutes = r.minutes ?? (jobs.has(what) ? 10 : undefined);
  const limit = minutes == null ? null : positive(minutes * minute, "minutes");
  if (limit === 0) throw Error("give a positive time limit");
  const machine = what === "ask" ? {} : { cores: r.cores ?? (what === "land" ? 2 : 1), memory: r.memory ?? 2 };
  for (const k of physical) if (r[k] != null) machine[k] = positive(r[k], k);
  const takes = { [node]: machine };
  for (const [name, value] of Object.entries(r.things ?? {})) {
    const id = r.zone && !name.includes("/") ? r.zone + "/" + name : name;
    if (Object.hasOwn(takes, id) || id === "__proto__") throw Error("invalid thing: " + name);
    takes[id] = { jobs: positive(value, "jobs") };
  }
  for (const name of [r.account, r.sandbox, r.localModel]) if (name) {
    const id = name.includes("/") ? name : node + "/" + name;
    if (Object.hasOwn(takes, id)) throw Error("duplicate resource: " + id);
    takes[id] = { jobs: positive(r.jobs ?? 1, "jobs") };
  }
  const queue = r.queue ?? (jobs.has(what) || what === "helper" ? true : what === "ask" ? 30_000 : false);
  if (typeof queue !== "boolean") positive(queue, "queue");
  const request = { ...machine, what, person: r.person, priority: r.priority, jobs: r.jobs ?? 1, queue, limit, alone: !!r.alone, on: r.on, has: r.has, walls: r.walls,
    things: r.things, account: r.account, sandbox: r.sandbox, localModel: r.localModel, remote: !!r.remote, byHand: !!r.byHand || undefined,
    agent: r.agent, preference: r.preference, profile: r.profile, noPredict: r.noPredict || undefined,
    check: r.check, env: r.env, envd: r.envd, digest: r.digest, paid: !!r.paid, expected: r.expected, turn: r.turn, peers: r.peers };
  return { node, what, takes, request, person: r.person, zone: r.zone, task: r.task, run: r.run,
    private: !!r.private, session: r.session, parent: r.parent, trace: r.trace, epoch: r.epoch ?? [1, 1] };
}

function supply(hub, { waking = false } = {}) {
  const rows = hub.tables.resource.all("WHERE node = ?", local(hub)).map(r => hub.modules.resource.effective(hub, r));
  const available = {}, maximum = {};
  for (const row of rows) {
    const { most, free } = capacityOf(row);
    if (row.kind === "account") {
      const cap = account(row, hub.now(), { what: "lead", waking });
      free.jobs = Math.min(free.jobs, cap.places);
      if (row.same) available["pool/" + row.same] = { jobs: cap.places };
      if (row.providerGate) available[row.providerGate.pool] = { jobs: row.providerGate.jobs };
    }
    available[row.id] = free;
    maximum[row.id] = most;
  }
  for (const share of hub.tables.share.all()) available["share/" + share.id] = share.most;
  return { rows: new Map(rows.map(r => [r.id, r])), capacity: vector(available), maximum: vector(maximum) };
}

export function personUsingUntil(hub, row, now = hub.now(), excludeId = "") {
  if (row?.kind !== "machine" || !row.load?.there) return null;
  const recent = hub.store.value(`SELECT max(began) FROM lease WHERE node=? AND began>? AND id!=?
    AND what NOT IN ('run','check','land','ask')`, row.node, now - minute, excludeId);
  return recent != null ? recent + minute : null;
}

function invalid(hub, lease, { rows, maximum }, now, { waking = false } = {}) {
  const { request, node, person } = lease;
  if (request.on && ![request.on].flat().includes(node)) return "no such machine";
  if (lease.share && loan.ended(hub, lease)) return "share ended";
  for (const id of Object.keys(lease.takes)) {
    const row = rows.get(id);
    const own = row && (request.remote
      ? (row.node === local(hub) ? hub.modules.resource.isOwner(hub, person, true) : row.person === person)
      : (row.person === person || row.node === local(hub) && hub.modules.resource.isOwner(hub, person, false)));
    if (!row || !own && !lease.share?.[id] && !(row.kind === "thing" && row.zone === lease.zone && row.zone))
      return "no such resource";
    if (row.state !== "ready") return id + " is " + row.state;
    if (row.kind === "account") {
      const allowance = account(row, now, { priority: request.priority, what: request.what,
        headStart: hub.setting("headStart"), keepBack: hub.setting("keepBack"), waking });
      if (allowance.places < lease.takes[id].jobs) return "the account is not available";
    }
    if (row.kind === "machine") {
      const agent = !jobs.has(request.what) && request.what !== "ask";
      if (!agent && row.load?.battery != null && request.cores > 1) return "only one core on battery";
      if (agent && row.load?.battery < .4) return "battery is low";
      if (agent && !request.byHand && personUsingUntil(hub, row, now, lease.id) != null)
        return "a person is using the machine";
    }
    if (row.off?.at != null && (row.off.draining || now + (request.limit ?? (request.expected?.hours ?? Infinity) * 7_200_000) > row.off.at))
      return id + " is due to go off";
  }
  if (!fits(vector(lease.takes), maximum)) return "the request exceeds the resource limit";
  if (request.has?.some(key => !rows.get(node).has.includes(key))) return "machine lacks a required capability";
}

function ports([first, last], n, runs) {
  const used = new Set(runs.flatMap(r => r.ports ?? [])), free = [];
  for (let p = first; p <= last && free.length < n; p++) if (!used.has(p)) free.push(p);
  if (free.length < n) throw Error("not enough free ports");
  return free;
}

function notify(hub, row) {
  const waiter = waiting(hub).get(row.id);
  if (row.trace && row.trace !== local(hub) && row.id.startsWith(row.trace + ":") &&
      (hub.peer?.request || hub.live.memberClient?.connectedTo(row.trace)))
    hub.after(() => hub.modules.resource.publish(hub, row.trace));
  if (waiter) hub.after(() => waiter.resolve(answer(hub.tables.lease.get(row.id))));
  hub.later("lease.wait/" + row.id);
}

function finish(hub, row, why, used) {
  const ended = hub.now(), final = { ended: true, why, used };
  if (row.state === "waits") final.no = why;
  else if (row.share) loan.update(hub, row, 1);
  hub.tables.lease.set(row.id, { state: "ended", ended, why, final, used });
  notify(hub, row);
}

export function releaseClosed(hub, lease) {
  if (!lease.session || lease.request.remote || lease.run != null || !["held", "waits"].includes(lease.state)) return;
  const s = hub.tables.session.get(lease.session);
  if (s?.ended == null || s.origin !== "hub" || s.machine !== lease.node) return;
  if (lease.state === "held") {
    const shift = hub.store.get("SELECT ended,released FROM shift WHERE session=? AND lease=? ORDER BY n DESC LIMIT 1", s.name, lease.id);
    if (shift ? shift.ended == null || shift.released == null : s.shift) return;
  }
  finish(hub, lease, "session closed", settle(hub, lease, lease.used));
}

export function cancelWaiting(hub, session, why = "session closed") {
  return hub.tx(() => {
    const rows = hub.tables.lease.all("WHERE node=? AND session=? AND state='waits' AND ended IS NULL AND run IS NULL", local(hub), session);
    let ended = 0;
    for (const row of rows) {
      if (row.request?.remote) continue;
      finish(hub, row, why, settle(hub, row));
      ended++;
    }
    if (ended) reconsider(hub);
    return ended;
  });
}

export function dropLocalWait(hub, lease, why = "hub restarted") {
  if (lease.state !== "waits" || lease.ended != null) return false;
  if (lease.request?.remote || (lease.trace && lease.trace !== lease.node)) return false;
  if (waiting(hub).has(lease.id)) return false;
  finish(hub, lease, why, settle(hub, lease));
  return true;
}

function slot(hub, row) {
  const { request: r, id, ahead, start, until: latest } = row;
  const request = vector(row.takes);
  for (const [key, amounts] of Object.entries(row.takes)) {
    if (!amounts.jobs) continue;
    const resource = hub.modules.resource.effective(hub, hub.tables.resource.get(key));
    const same = resource?.same;
    if (resource?.providerGate) {
      const name = resource.providerGate.pool + ":jobs";
      request[name] = (request[name] ?? 0) + amounts.jobs;
    }
    if (same) request["pool/" + same + ":jobs"] = (request["pool/" + same + ":jobs"] ?? 0) + amounts.jobs;
  }
  for (const [key, id] of Object.entries(row.share ?? {})) {
    const cap = hub.tables.share.get(id)?.most;
    const capped = cap ? Object.fromEntries(Object.entries(row.takes[key]).filter(([k]) => Object.hasOwn(cap, k))) : row.takes[key];
    Object.assign(request, vector({ ["share/" + id]: capped }));
  }
  const entry = { id, ahead, start, latest, request, alone: r.alone, limit: r.limit, memKey: row.node + ":memory" };
  if (row.state === "waits" && !r.noPredict && (r.profile || r.check || r.digest)) {
    if (r.predicted != null) entry.predicted = r.predicted;
    else {
      const peaks = hub.store.all("SELECT memory FROM peak WHERE what=? ORDER BY n", measurement(r));
      if (peaks.length >= 5) entry.predicted = estimate(r.memory, peaks.map(p => p.memory));
    }
  }
  return entry;
}

export function reconsider(hub) {
  const now = hub.now(), all = active(hub);
  const runs = all.filter(r => r.state !== "waits"), waits = all.filter(r => r.state === "waits");
  if (!waits.length) return;
  const room = supply(hub), candidates = [], byId = new Map();
  for (const row of waits) {
    const lapse = typeof row.request.queue === "number" && row.asked + row.request.queue <= now;
    const refusal = lapse ? "timeout" : invalid(hub, row, room, now);
    if (refusal === "the account is not available" && row.request.queue) {
      for (const id of Object.keys(row.takes)) {
        const entry = room.rows.get(id);
        if (entry?.kind !== "account") continue;
        const { until } = account(entry, now, row.request);
        if (Number.isFinite(until) && until > now)
          hub.at("lease.reset/" + id, until, () => hub.tx(() => reconsider(hub)));
      }
      continue;
    }
    if (refusal === "a person is using the machine") {
      const until = personUsingUntil(hub, room.rows.get(row.node), now, row.id);
      if (until != null && until > now) {
        if (row.request.queue) {
          hub.tables.lease.set(row.id, { why: refusal });
          hub.at("lease.there/" + row.node, until, () => hub.tx(() => reconsider(hub)));
          continue;
        }
        hub.at("lease.there/" + row.node, until, () => hub.modules.dispatch?.soon?.(hub));
      }
    }
    if (refusal) { finish(hub, row, refusal); continue; }
    if (row.allot == null && !book(hub, row)) {
      if (transientBudgetWait(hub, row)) continue;
      finish(hub, row, "budget exhausted");
      continue;
    }
    candidates.push(slot(hub, row));
    byId.set(row.id, row);
  }
  const occupied = runs.map(r => slot(hub, r));
  while (candidates.length) {
    const { head, start, grant, blocked, backfilled } = next(candidates, room.capacity, occupied, now);
    if (start != null && head.start == null) {
      head.start = start;
      hub.tables.lease.set(head.id, { start });
    }
    if (blocked) hub.tables.lease.set(head.id, { why: "waiting for confirmed cleanup" });
    if (!grant) break;
    const row = byId.get(grant.id), machine = room.rows.get(row.node);
    let bookedAllot = row.allot;
    if (bookedAllot == null) {
      bookedAllot = book(hub, row);
      if (!bookedAllot) {
        if (!transientBudgetWait(hub, row)) finish(hub, row, "budget exhausted");
        else hub.tables.lease.set(row.id, { why: "waiting for budget" });
        candidates.splice(candidates.indexOf(grant), 1);
        continue;
      }
      row.allot = bookedAllot;
    }
    const assigned = ports(machine.have.ports, row.request.ports ?? 0, runs);
    const until = grant.limit == null ? null : now + grant.limit;
    const patch = { state: "held", ports: assigned, began: now, until, why: null, ...(bookedAllot !== undefined && { allot: bookedAllot }) };
    if (backfilled && grant.predicted != null) {
      row.takes = { ...row.takes, [row.node]: { ...row.takes[row.node], memory: grant.predicted } };
      row.request = { ...row.request, backfilled: true };
      patch.takes = row.takes;
      patch.request = row.request;
      grant.request = { ...grant.request, [grant.memKey]: grant.predicted };
    }
    hub.tables.lease.set(row.id, patch);
    runs.push({ ...row, ports: assigned, until });
    occupied.push({ ...grant, latest: until });
    candidates.splice(candidates.indexOf(grant), 1);
    for (const id of Object.keys(row.takes)) {
      const entry = room.rows.get(id);
      if (entry.kind === "account") {
        const acct = entry.id.slice(entry.node.length + 1);
        const prov = acct.replace(/-\d+$/, "");
        for (const target of [`account/${acct}`, `provider/${prov}@${entry.node}`]) {
          const g = hub.tables.gate?.get(target);
          if (g?.mode === "trying" && !g.probe) {
            const claim = gateClaimProbe(g, { probeId: "lease-" + row.id, now });
            if (claim.claimed) hub.tables.gate.put(claim.row);
          }
        }
      }
      if (entry.kind === "account" && entry.width?.reopened != null && now < entry.width.reopened + minute) {
        const next = now + 15_000;
        hub.tables.resource.set(id, { width: { ...entry.width, next } });
        room.capacity[id + ":jobs"] = 0;
        hub.at("lease.reset/" + id, next, () => hub.tx(() => {
          reconsider(hub);
          hub.emit("resource.free", { ref: "resource/" + entry.node, by: "hub" });
        }));
      }
    }
    loan.update(hub, row, -1);
    hub.count("lease.held", 1, { zone: row.request?.zone ?? undefined });
    notify(hub, row);
  }
  if (candidates.length) {
    const need = Math.max(4, candidates.length);
    hub.after(() => { if (!hub.closing) hub.modules.dispatch?.reclaimIdle?.(hub, need); });
  }
}

export function proposal(hub, node, raw) {
  const row = terms(node, raw);
  const digest = hash("sha256", JSON.stringify(row, (_, v) => v && Object.getPrototypeOf(v) === Object.prototype
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));
  let id = raw.id;
  if (id == null) {
    do id = local(hub) + ":" + hub.store.value("UPDATE lease_counter SET n=n+1 RETURNING n");
    while (hub.tables.lease.get(id));
  }
  return { row, id, digest };
}

export function reserve(hub, raw) {
  return hub.tx(() => {
    const { row, id, digest } = proposal(hub, local(hub), raw);
    const table = hub.tables.lease;
    const old = table.get(id);
    if (old) {
      if (old.digest !== digest) throw Error("different request for lease " + id);
      return answer(old);
    }
    const asked = hub.now(), ahead = asked - ({ land: 10, check: 5 }[row.what] ?? 0) * minute;
    if (!row.request.noPredict && row.request.memory > 0 && (row.request.profile || row.request.check || row.request.digest)) {
      const peaks = hub.store.all("SELECT memory FROM peak WHERE what=? ORDER BY n", measurement(row.request));
      if (peaks.length >= 5) row.request = { ...row.request, predicted: estimate(row.request.memory, peaks.map(p => p.memory)) };
    }
    const permitted = loan.bind(hub, row, supply(hub).rows);
    const allot = permitted && book(hub, { ...row, id, asked });
    const waitBudget = Boolean(permitted && !allot && row.request.queue && transientBudgetWait(hub, { ...row, id, asked }));
    table.add({ id, ...row, allot: allot || null, digest, asked, ahead, boot: hub.live.resourceBoot, state: "waits",
      ...(waitBudget && { why: "waiting for budget" }) });
    if (!allot && !waitBudget) finish(hub, table.get(id), permitted ? "budget exhausted" : "not lent");
    hub.count("lease.asked", 1, { zone: row.request?.zone ?? undefined });
    reconsider(hub);
    const pending = table.get(id);
    if (pending.state === "waits") {
      if (!row.request.queue) finish(hub, pending, "full");
      else {
        hub.count("lease.waited", 1, { zone: row.request?.zone ?? undefined });
        if (typeof row.request.queue === "number")
          hub.later("lease.wait/" + id, row.request.queue, () => hub.tx(() => reconsider(hub)));
      }
    }
    return answer(table.get(id));
  });
}

export function rest(hub, id) {
  return hub.tx(() => {
    const row = hub.tables.lease.get(id);
    if (row?.state !== "held" || row.why === "rest") return false;
    if (jobs.has(row.what)) return false;
    let resting = false;
    const cpu = row.takes[row.node]?.cores;
    if (cpu) {
      loan.update(hub, { ...row, takes: { [row.node]: { cores: cpu } } }, 1, row.node);
      row.takes[row.node].cores = 0;
      resting = true;
    }
    for (const [key, taken] of Object.entries(row.takes)) {
      if (hub.tables.resource.get(key)?.kind !== "account" || !taken.jobs) continue;
      loan.update(hub, row, 1, key);
      taken.jobs = 0;
      resting = true;
    }
    if (!resting) return false;
    hub.tables.lease.set(id, { takes: row.takes, why: "rest" });
    reconsider(hub);
    hub.emit("resource.free", { ref: "resource/" + row.node, by: "hub" });
    return true;
  });
}

export function wake(hub, id) {
  return hub.tx(() => {
    const row = hub.tables.lease.get(id);
    if (row?.state !== "held" || row.why !== "rest") return false;
    const room = supply(hub, { waking: true }), now = hub.now();
    const delta = Object.fromEntries(Object.keys(row.takes).map(key => [key, {}]));
    if (row.request.cores) {
      row.takes[row.node].cores = row.request.cores;
      delta[row.node].cores = row.request.cores;
    }
    for (const [key, taken] of Object.entries(row.takes)) {
      if (room.rows.get(key)?.kind === "account") {
        taken.jobs = row.request.jobs;
        delta[key].jobs = row.request.jobs;
      }
    }
    if (invalid(hub, row, room, now, { waking: true })) return false;
    const others = active(hub).filter(r => r.id !== id);
    const waits = others.filter(r => r.state === "waits").map(r => slot(hub, r));
    const runs = others.filter(r => r.state !== "waits").map(r => slot(hub, r));
    const waking = { ...slot(hub, { ...row, takes: delta }), start: null, ahead: -Infinity };
    if (next([...waits, waking], room.capacity, runs, now).grant !== waking) return false;
    for (const key of Object.keys(row.takes)) if (room.rows.get(key)?.kind === "account") loan.update(hub, row, -1, key);
    if (row.request.cores) loan.update(hub, { ...row, takes: { [row.node]: { cores: row.request.cores } } }, -1, row.node);
    hub.tables.lease.set(id, { takes: row.takes, why: null });
    return true;
  });
}

export async function sweep(hub, id, claims) {
  if (!claims?.length) throw Error("cannot confirm cleanup for lease " + id);
  const host = await import("../../host/process.mjs");
  return host.sweep({ lease: id, claims });
}

function measure(hub, request, peak) {
  if (!(request.profile || request.check || request.digest) || !(peak?.memory > 0 && Number.isFinite(peak.memory))) return;
  const what = measurement(request);
  const n = hub.store.value("SELECT coalesce(max(n),0)+1 FROM peak WHERE what=?", what);
  hub.store.run("INSERT INTO peak(what,n,memory,cores,disk,minutes) VALUES(?,?,?,?,?,?)",
    what, n, peak.memory, peak.cores ?? null, peak.disk ?? null, peak.minutes ?? null);
  hub.store.run("DELETE FROM peak WHERE what=? AND n<=?", what, n - 20);
}

export async function release(hub, id, { why = "done", used, peak, clean, claims } = {}) {
  const row = hub.tables.lease.get(id);
  if (!row || row.ended != null) return false;
  if (row.state === "held" && clean !== true) {
    const sweeps = hub.live.sweeps ??= new Map();
    if (!sweeps.has(id)) sweeps.set(id, Promise.resolve(hub.modules.resource.sweep(hub, id, claims)).finally(() => sweeps.delete(id)));
    const reply = await sweeps.get(id);
    if (reply?.gone !== true || reply.uncertain?.length) throw Error("cleanup not confirmed for " + id);
  }
  return hub.tx(() => {
    const latest = hub.tables.lease.get(id);
    if (latest.ended != null) return false;
    finish(hub, latest, why, settle(hub, latest, used));
    measure(hub, latest.request, peak);
    reconsider(hub);
    for (const key of Object.keys(latest.takes)) hub.modules.resource.update(hub, key);
    hub.emit("resource.free", { ref: "resource/" + latest.node, by: "hub" });
    return true;
  });
}

export async function claim(hub, input, { signal } = {}) {
  signal?.throwIfAborted();
  const rawTarget = input.on ?? input.needs?.on;
  const target = Array.isArray(rawTarget) ? (rawTarget.length === 1 ? rawTarget[0] : undefined) : rawTarget;
  if (target && !["any", "here", local(hub)].includes(target))
    return hub.modules.resource.remote(hub, target, input, signal);
  if (!hub.tables.resource.get(local(hub))) await hub.modules.resource.report(hub);
  signal?.throwIfAborted();
  let result = reserve(hub, input);
  const { id } = result;
  if (result.wait) {
    const pending = waiting(hub);
    if (pending.has(id)) throw Error("lease already awaited");
    const waiter = Promise.withResolvers();
    pending.set(id, waiter);
    const abort = () => waiter.reject(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      result = await waiter.promise;
      signal?.throwIfAborted();
    } catch (error) {
      await release(hub, id, { why: "withdrawn", clean: true });
      throw error;
    } finally {
      pending.delete(id);
      signal?.removeEventListener("abort", abort);
    }
  }
  if (!result.held) throw Object.assign(Error(result.no ?? result.why), { code: "LEASE_UNAVAILABLE" });
  return { lease: id, epoch: result.epoch, machine: result.machine, amounts: result.amounts,
    ports: result.ports, allot: result.allot, release: end => release(hub, id, end) };
}
