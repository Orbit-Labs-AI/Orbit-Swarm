import { acknowledgeAgents, away } from "./member-agent.mjs";
import { fail } from "../../core/answer.mjs";
import { bootID } from "../../host/identity.mjs";
import { bind } from "./loan.mjs";
import { proposal, reserve, release, releaseClosed, dropLocalWait, reconsider } from "./lease.mjs";
import { book, renew, settle, stillAssigned } from "./purse.mjs";
import { here, same, state, received, applyDropShares } from "./report.mjs";

export const wireSQL = `
CREATE TABLE IF NOT EXISTS lease_fence (slot TEXT PRIMARY KEY, term INTEGER, number INTEGER, id TEXT);
CREATE TABLE IF NOT EXISTS lease_cancel (id TEXT PRIMARY KEY, epoch TEXT);
CREATE TABLE IF NOT EXISTS lease_report (node TEXT PRIMARY KEY, turn INTEGER, boot TEXT, n INTEGER, seen INTEGER);
CREATE TABLE IF NOT EXISTS lease_send (node TEXT PRIMARY KEY, n INTEGER);
CREATE TABLE IF NOT EXISTS lease_turn (n INTEGER NOT NULL);
INSERT INTO lease_turn SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM lease_turn);
CREATE TABLE IF NOT EXISTS slice (of TEXT, hub TEXT, amount TEXT, term INTEGER, until INTEGER, PRIMARY KEY(of, hub)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS share_revoked (resource TEXT NOT NULL, whom TEXT NOT NULL, at INTEGER NOT NULL, immediate INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(resource, whom)) WITHOUT ROWID;
`;

function selfNodes(hub) {
  const device = hub.live.node?.device ?? hub.tables.node_line?.get(1)?.device;
  return device ? [here(hub), device] : [here(hub)];
}

const valid = e => Array.isArray(e) && e.length === 2 && e.every(n => Number.isSafeInteger(n) && n >= 0);

export function pools(hub) {
  const entries = {};
  const accounts = hub.tables.resource.all("WHERE kind='account' AND node=? AND same IS NOT NULL", here(hub));
  if (!accounts.length) return entries;
  const active = hub.tables.lease.all("WHERE ended IS NULL AND node=? AND state!='waits'", here(hub));
  for (const r of accounts) {
    const jobs = Math.min(r.width?.places ?? 4, r.have.jobs, r.most?.jobs ?? Infinity);
    const busy = active.reduce((s, l) => s + (l.takes[r.id]?.jobs ?? 0), 0);
    const old = Object.hasOwn(entries, r.same) ? entries[r.same] : undefined;
    Object.defineProperty(entries, r.same, { enumerable: true, configurable: true,
      value: { jobs: Math.min(old?.jobs ?? Infinity, jobs), busy: (old?.busy ?? 0) + busy } });
  }
  return entries;
}

export function partition(hub, offers, plan) {
  const groups = new Set(offers.flatMap(o => Object.keys(o.pools ?? {})));
  if (!groups.size) return;
  const term = hub.live.helm?.term() ?? 0;
  const cycle = hub.store.value("UPDATE lease_counter SET n=n+1 RETURNING n");
  for (const ofPool of groups) {
    const users = offers.filter(o => Object.hasOwn(o.pools ?? {}, ofPool) || Object.hasOwn(o.share?.pools ?? {}, ofPool));
    const cap = Math.min(...users.map(o => o.pools?.[ofPool]?.jobs ?? Infinity));
    const held = o => Math.max(o.share?.pools?.[ofPool]?.jobs ?? 0, o.pools?.[ofPool]?.busy ?? 0);
    let free = Math.max(0, cap - users.reduce((n, o) => n + held(o), 0));
    let remaining = cap;
    for (const o of users) {
      const busy = o.pools?.[ofPool]?.busy ?? 0;
      const want = o.pools?.[ofPool] ? Math.min(remaining, o.n + busy, plan[o.id].slots) : 0;
      const jobs = Math.min(want, held(o) + free);
      free -= Math.max(0, jobs - held(o));
      remaining -= want;
      const pools = plan[o.id].pools ??= Object.create(null);
      pools[ofPool] = { jobs, term, cycle };
    }
  }
}

export function activate(hub) {
  const helm = hub.live.helm, share = helm?.state?.share;
  if (!share || !helm.lead()) return;
  const slices = Object.entries(share.pools ?? {}).map(([pool, grant]) => ["account:" + pool, grant]);
  if (share.day) {
    const { grants, ...day } = share.day;
    for (const [key, amount] of Object.entries(grants)) slices.push([key, { ...day, ...amount }]);
    hub.store.run("DELETE FROM slice WHERE [of] LIKE 'day:%' AND json_extract(amount,'$.until')<=?", hub.now());
  }
  for (const [of, grant] of slices) {
    if (grant.term !== helm.term()) continue;
    const id = here(hub);
    const previous = hub.store.get("SELECT amount,term FROM slice WHERE [of]=? AND hub=?", of, id);
    if (previous && previous.term === grant.term) {
      const saved = JSON.parse(previous.amount);
      if (saved.cycle >= grant.cycle) {
        if (saved.jobs > grant.jobs) hub.store.run("UPDATE slice SET amount=? WHERE [of]=? AND hub=?",
          JSON.stringify({ ...saved, jobs: grant.jobs }), of, id);
        continue;
      }
    }
    const until = hub.clock.steady() + 9000;
    hub.store.run("INSERT OR REPLACE INTO slice VALUES(?,?,?,?,?)", of, id, JSON.stringify(grant), grant.term, until);
  }
}

export function withSlice(hub, row) {
  if (!row?.same) return row;
  const helm = hub.live.helm;
  if (!helm?.lead()) return row;
  const slice = hub.store.get("SELECT amount,term,until FROM slice WHERE [of]=? AND hub=?", "account:" + row.same, here(hub));
  if (!slice || slice.term !== helm.term()) return row;
  const left = slice.until - hub.clock.steady();
  if (left <= 0) return row;
  return { ...row, slice: { ...JSON.parse(slice.amount), until: hub.now() + left } };
}

function grant(hub, data, from) {
  return hub.tx(() => {
    const { id, task, run, epoch, what } = data;
    if (hub.store.value("SELECT 1 FROM lease_cancel WHERE id=?", id)) return { id, epoch, ended: true, why: "withdrawn" };
    const existing = hub.tables.lease.get(id);
    if (!existing && data.kitApprovals && !hub.modules.context.approved(hub, data.person, data.kitApprovals))
      return { id, epoch, no: "Review the kit on this device before starting the agent." };
    const slot = JSON.stringify([data.zone, task, run, what, data.parent, data.seat]);
    if (!existing && (task || run != null)) {
      const last = hub.store.get("SELECT * FROM lease_fence WHERE slot=?", slot);
      if (last && (last.term > epoch[0] || last.term === epoch[0] && last.number >= epoch[1]))
        return { id, old: [last.term, last.number] };
    }
    const device = hub.live.node?.device ?? hub.tables.node_line?.get(1)?.device;
    const account = device && typeof data.account === "string" && data.account.startsWith(device + "/")
      ? data.account.slice(device.length + 1) : data.account;
    const reply = reserve(hub, { ...data, account, trace: from, on: here(hub), remote: true });
    if (!existing && (task || run != null) && (reply.held || reply.wait))
      hub.store.run("INSERT OR REPLACE INTO lease_fence VALUES(?,?,?,?)", slot, ...epoch, id);
    if (reply.start != null) reply.start = Math.max(0, reply.start - hub.now()) / 1000;
    return reply;
  });
}

export async function receive(hub, op, body, caller) {
  const from = typeof caller === "string" ? caller : caller?.end;
  if (!from || typeof caller !== "string" && caller.trust !== "swarm") throw Error("invalid lease authority");
  if (op === "state") {
    if (body.query) {
      if (hub.closing) fail("away", "the hub is closing");
      if (!hub.tables.resource.get(here(hub))) await hub.modules.resource.report(hub);
      if (hub.closing) fail("away", "the hub is closing");
      return state(hub, from);
    }
    if (body.ack) {
      // A task home can close the lease directly, without a final member report.
      hub.tx(() => {
        const ack = [];
        for (const id of body.ack) if (id.startsWith(from + ":")) {
          const result = hub.store.run("UPDATE lease SET acked=? WHERE id=? AND ended IS NOT NULL AND node=?",
            hub.now(), id, here(hub));
          if (result.changes) ack.push(id);
        }
        acknowledgeAgents(hub, { ack });
      });
      return { ok: true };
    }
    return received(hub, from, body);
  }
  if (op === "renew") return renew(hub, body, from);
  if (!body.id?.startsWith(from + ":") || !/^\d+$/.test(body.id.slice(from.length + 1)) ||
      !valid(body.epoch) || body.node && !selfNodes(hub).includes(body.node)) throw Error("invalid lease authority");
  if (op === "lease") {
    if (body.trace && body.trace !== from || body.requires?.length) throw Error("unsupported lease authority");
    return grant(hub, body, from);
  }
  if (op !== "release") throw Error("unknown lease operation");
  const row = hub.tables.lease.get(body.id);
  if (!row) {
    hub.store.run("INSERT OR IGNORE INTO lease_cancel VALUES(?,?)", body.id, JSON.stringify(body.epoch));
    return { ended: true };
  }
  if (row.node !== here(hub) || !same(row.epoch, body.epoch) || row.trace !== from) throw Error("invalid lease authority");
  if (row.ended != null) return row.final;
  const unused = row.run == null && !row.session && !row.task;
  if (row.state === "waits" || unused) await release(hub, row.id, { why: body.why ?? "withdrawn", clean: true });
  else {
    const claims = hub.store.all("SELECT pid, born, boot, [group], lease FROM shift WHERE lease=? AND pid IS NOT NULL", row.id);
    if (!claims.length) {
      if (!["run", "check", "land"].includes(row.what) || [...(hub.live.executions?.values() ?? [])].some(e => e.lease === row.id))
        return { wait: true };
      await release(hub, row.id, { why: body.why ?? "withdrawn", clean: true });
    } else await release(hub, row.id, { why: body.why ?? "withdrawn", claims });
  }
  return hub.tables.lease.get(row.id).final;
}

const ignoreOffline = (hub, node) => error => {
  if (hub.closing || error?.code === "away" || error?.name === "AbortError" || !hub.live.resourceCopies?.has(node)) return;
  throw error;
};

export function publishCopies(hub) {
  for (const node of hub.live.resourceCopies ?? []) hub.after(() => publish(hub, node).catch(ignoreOffline(hub, node)));
}

export async function publish(hub, target, followUp = false) {
  const report = state(hub, target);
  const answer = await send(hub, target, "state", report);
  acknowledgeAgents(hub, answer);
  const dropped = applyDropShares(hub, answer);
  if (answer.ack?.length) await receive(hub, "state", { ack: answer.ack }, target);
  for (const id of answer.end ?? []) {
    const lease = report.leases.find(l => l.id === id);
    if (lease) await receive(hub, "release", { id, epoch: lease.epoch }, target);
  }
  if (dropped && !followUp) await publish(hub, target, true);
  return answer;
}

export function purgeCutDevice(hub, node) {
  if (!node || hub.closing) return;
  hub.tx(() => {
    hub.live.remoteHarnesses?.delete(node);
    const liveLeases = hub.tables.lease.all("WHERE ended IS NULL");
    let touched = false;
    for (const r of hub.tables.resource.all("WHERE node=?", node)) {
      touched = true;
      if (hub.tables.share) hub.store.run("DELETE FROM share WHERE resource=?", r.id);
      const busy = liveLeases.some(l => l.node === node || Object.hasOwn(l.takes ?? {}, r.id));
      if (busy) {
        if (r.state !== "away") hub.tables.resource.set(r.id, { state: "away" });
      } else {
        hub.tables.resource.drop(r.id);
      }
      hub.emit("resource.away", { ref: "resource/" + r.id, by: "hub" });
    }
    if (touched) hub.touch("machine/" + node);
  });
}

function armSilence(hub, node, force = false, now = hub.now()) {
  const key = "lease.lapse/" + node;
  if (!force && hub.dueAt(key) != null) return;
  const since = hub.store.value("SELECT min(silentAt) FROM lease WHERE node=? AND state='silent' AND ended IS NULL", node);
  if (since == null) return;
  const lapse = hub.setting("lapse");
  hub.later(key, Math.max(0, lapse - Math.max(0, now - since)), () => hub.tx(() => {
    for (const row of hub.tables.lease.all("WHERE node=? AND state='silent' AND silentAt=? AND ended IS NULL", node, since)) {
      hub.tables.lease.set(row.id, { state: "lapsed" });
      away(hub, row);
      hub.count?.("lease.lapsed");
      hub.emit("lease.lapsed", { ref: "lease/" + row.id, by: "hub", zone: row.private ? null : row.zone,
        data: { lease: row.id, epoch: row.epoch, machine: node, since } });
    }
    armSilence(hub, node, true);
  }));
}

export function disconnected(hub, node) {
  if (hub.closing) return;
  const isCut = hub.tables.device?.get(node)?.state === "cut";
  hub.tx(() => {
    if (isCut) {
      purgeCutDevice(hub, node);
    } else {
      for (const r of hub.tables.resource.all("WHERE node=? AND state NOT IN ('off','away')", node)) {
        hub.tables.resource.set(r.id, { state: "away" });
        hub.emit("resource.away", { ref: "resource/" + r.id, by: "hub" });
      }
    }
    const now = hub.now();
    hub.store.run(`UPDATE lease SET state='silent', silentAt=coalesce(silentAt,?)
      WHERE node=? AND state IN ('held','silent') AND ended IS NULL`, now, node);
    armSilence(hub, node, false, now);
  });
}

async function restore(hub, node) {
  const full = await send(hub, node, "state", { query: true }, hub.signal);
  const replies = received(hub, node, full);
  if (replies.stale) return;
  if (replies.ack.length) await send(hub, node, "state", { ack: replies.ack }, hub.signal);
  for (const id of replies.again) {
    const row = hub.tables.lease.get(id);
    if (!row || !stillAssigned(hub, row)) continue;
    const { request, what, person, epoch, task, run, zone, parent, trace, session, allot, private: confidential } = row;
    const packet = { ...request, id, node, what, person, epoch, task, run, zone, parent, trace, session, allot,
      private: !!confidential, minutes: request.limit == null ? undefined : request.limit / 60000 };
    const answer = await retry(hub, node, packet, hub.signal);
    if (answer.held || answer.wait) {
      if (!same(answer.epoch, row.epoch)) throw Error("stale recovery reply");
      hub.store.run("UPDATE lease SET state=?,ports=?,silentAt=NULL WHERE id=? AND ended IS NULL",
        answer.held ? "held" : "waits", JSON.stringify(answer.ports ?? null), id);
    }
  }
  for (const id of replies.end) {
    const entry = full.leases.find(l => l.id === id);
    if (entry) await send(hub, node, "release", { id, node, epoch: entry.epoch, why: "stale" }, hub.signal);
  }
}

export function join(hub) {
  if (hub.peer?.on) {
    const copies = hub.live.resourceCopies = new Set();
    const online = node => {
      copies.add(node);
      hub.after(() => restore(hub, node).catch(ignoreOffline(hub, node)));
    };
    const offline = node => {
      copies.delete(node);
      disconnected(hub, node);
    };
    hub.peer.on("copyReady", online);
    hub.peer.on("offline", offline);
    hub.signal.addEventListener("abort", () => {
      hub.peer.off("offline", offline);
      hub.peer.off("copyReady", online);
      copies.clear();
    }, { once: true });
  }
  for (const op of ["lease", "renew", "release", "state"])
    hub.peer?.handle?.(op, (body, from) => receive(hub, op, body, from));
}

export function start(hub) {
  hub.live.resourceBoot = bootID();
  hub.live.resourceTurn = hub.store.value("UPDATE lease_turn SET n=n+1 RETURNING n");
  hub.store.run("DELETE FROM slice WHERE hub=?", here(hub));
  const node = here(hub);
  hub.tx(() => {
    for (const r of hub.tables.resource.all("WHERE node!=? AND state NOT IN ('off','away')", node))
      hub.tables.resource.set(r.id, { state: "away" });
    for (const remote of hub.store.all("SELECT DISTINCT node FROM lease WHERE node!=? AND state IN ('held','silent') AND ended IS NULL", node))
      disconnected(hub, remote.node);
    for (const r of hub.tables.lease.all("WHERE node=? AND ended IS NULL", node)) {
      if (r.boot && r.boot !== hub.live.resourceBoot)
        hub.tables.lease.set(r.id, { state: "ended", why: "boot", ended: hub.now(), final: { ended: true, why: "boot" } });
      else if (r.state === "waits" && dropLocalWait(hub, r))
        continue;
      else if (r.state === "waits" && typeof r.request.queue === "number")
        hub.at("lease.wait/" + r.id, r.asked + r.request.queue, () => hub.tx(() => reconsider(hub)));
      else releaseClosed(hub, r);
    }
    reconsider(hub);
  });
}

async function send(hub, node, op, body, signal) {
  signal?.throwIfAborted();
  if (hub.peer?.request && !hub.live.memberLines?.has(node)) return hub.peer.request(node, op, body, 8000);
  if (!hub.ask) throw Error("no line to machine " + node);
  for await (const response of await hub.ask(node, op, body, { signal })) return response;
  throw Error("no answer to " + op);
}

async function retry(hub, node, request, signal) {
  const delays = [5000, 10000, 15000];
  let failure;
  for (let i = 0; i <= delays.length; i++) {
    try { return await send(hub, node, "lease", request, signal); }
    catch (error) {
      if (!["ECONNRESET", "ETIMEDOUT", "EPIPE", "ECONNREFUSED"].includes(error.code) && error.name !== "TimeoutError") throw error;
      failure = error;
    }
    if (i === delays.length) break;
    const key = "lease.retry/" + request.id;
    const delay = Promise.withResolvers();
    const stop = () => delay.reject(signal.reason);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", stop, { once: true });
    hub.later(key, delays[i], delay.resolve);
    try { await delay.promise; }
    finally {
      hub.later(key);
      signal?.removeEventListener("abort", stop);
    }
  }
  const packet = await send(hub, node, "state", { query: true }, signal);
  const result = received(hub, node, packet);
  if (result.again?.includes(request.id)) return send(hub, node, "lease", request, signal);
  const row = hub.tables.lease.get(request.id);
  if (row.state === "held") return { id: row.id, held: true, epoch: row.epoch, ports: row.ports, amounts: row.takes[node] };
  if (row.state === "waits") return { wait: true };
  if (row.final) return row.final;
  throw failure;
}

async function awaitGrant(hub, ticket, reply, signal) {
  const { id } = ticket, grants = hub.live.grants ??= new Map();
  if (grants.has(id)) throw Error("lease already awaited");
  const row = hub.tables.lease.get(id);
  if (row.state === "held" || row.ended != null) return row;
  hub.tables.lease.set(id, { state: "waits", start: reply.start == null ? null : hub.now() + reply.start * 1000 });
  const pending = Promise.withResolvers(), stop = () => pending.reject(signal.reason);
  signal?.throwIfAborted();
  grants.set(id, pending);
  signal?.addEventListener("abort", stop, { once: true });
  try { return await pending.promise; }
  finally { grants.delete(id); signal?.removeEventListener("abort", stop); }
}

export async function endRemote(hub, { id, node, epoch }, why) {
  const final = await send(hub, node, "release", { id, node, epoch, why });
  if (!final?.ended) throw Error("waiting for remote cleanup");
  hub.tx(() => {
    const old = hub.tables.lease.get(id);
    if (old.ended == null) hub.tables.lease.set(id, { state: "ended", ended: hub.now(), why: final.why, final,
      used: settle(hub, old, final.used) });
  });
  await send(hub, node, "state", { ack: [id] });
}

export async function remote(hub, node, raw, signal) {
  if (!hub.peer?.request && !hub.ask) throw Error("no line to machine " + node);
  const origin = here(hub);
  const ticket = hub.tx(() => {
    const { row, digest, id } = proposal(hub, node, { ...raw, trace: origin });
    const resources = new Map(Object.keys(row.takes).map(k => [k, hub.tables.resource.get(k)]).filter(([, r]) => r));
    if (row.private && resources.get(node)?.person !== row.person)
      fail("right", node + " is not lent for private work.");
    if (resources.size && !bind(hub, row, resources)) fail("right", node + " is not lent for this work");
    const existing = hub.tables.lease.get(id);
    if (existing) {
      if (existing.digest !== digest || existing.ended != null) throw Error("inactive or different lease");
      return existing;
    }
    const asked = hub.now(), allot = book(hub, { ...row, id, asked });
    if (!allot) throw Error("budget exhausted");
    const ticket = { id, ...row, digest, allot, asked, ahead: asked, state: "asked" };
    hub.tables.lease.add(ticket);
    return ticket;
  });
  const { id, epoch, allot } = ticket;
  const refs = { id, node, epoch };
  const request = { ...raw, ...refs, trace: origin, allot };
  let reply;
  try {
    reply = await retry(hub, node, request, signal);
    if (reply.wait) {
      const row = await awaitGrant(hub, ticket, reply, signal);
      reply = row.final ?? { id, epoch, held: row.state === "held", ports: row.ports, amounts: row.takes[node] };
    }
  } catch (error) {
    if (signal?.aborted) {
      const final = await send(hub, node, "release", { ...refs, why: "withdrawn" });
      if (final.ended) hub.tables.lease.set(id, { state: "ended", ended: hub.now(), why: "withdrawn", final });
    }
    throw error;
  }
  if (reply.held && (reply.id !== id || !same(reply.epoch, epoch))) throw Error("stale lease response");
  if (!reply.held) {
    hub.tables.lease.set(id, { state: "ended", ended: hub.now(), why: reply.no ?? reply.why ?? "old", final: reply });
    throw Error(reply.no ?? reply.why ?? "stale lease");
  }
  hub.tables.lease.set(id, { state: "held", began: hub.now(), ports: reply.ports });
  const end = ({ why } = {}) => endRemote(hub, refs, why);
  if (signal?.aborted) { await end({ why: "withdrawn" }); signal.throwIfAborted(); }
  return { lease: id, epoch, machine: node, amounts: reply.amounts, ports: reply.ports, allot, release: end };
}
