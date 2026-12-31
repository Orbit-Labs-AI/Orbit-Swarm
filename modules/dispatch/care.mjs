import { fail } from "../../core/answer.mjs";
import { graphOf } from "../task.mjs";
import { graph, pulls, weight } from "./aim.mjs";
import { history } from "./plan.mjs";
import { CODES } from "../trouble/codes.mjs";
import { dayOf } from "../../core/clock.mjs";

const minute = 60_000;

export function faultEvents(kind) {
  const codes = Object.values(CODES).filter(c => c.class === kind).map(c => c.code);
  return Object.fromEntries(["fault", ...codes].map(code => [kind + "." + code, { keep: "month" }]));
}

export function activity({ idle, battery, charging, hot }, policy) {
  const laptop = battery != null;
  const there = policy !== "never" && (policy === "always" || laptop) && idle < 300;
  return { there, battery: laptop && !charging ? battery : undefined, hot: !!hot };
}

export function aside(rows, urgent) {
  if (urgent.priority !== 0) return;
  let best;
  for (const r of rows) {
    if (r.person !== urgent.person || r.priority < 2 || r.stepped || r.compatible === false) continue;
    if (!best || r.pull < best.pull) best = r;
  }
  return best;
}

const open = (hub, resource) => hub.tables.lease.all("WHERE ended IS NULL AND state IN ('held','silent','lapsed')")
  .filter(r => Object.hasOwn(r.takes, resource));

function times(hub, id, off) {
  for (const [key, at] of [["drain", off?.at == null ? null : off.at - 10 * minute], ["off", off?.at], ["on", off?.until]]) {
    hub.at("resource." + key + "/" + id, at > hub.now() ? at : undefined, () => update(hub, id));
  }
}

function on(hub, row, by) {
  hub.tables.resource.set(row.id, { state: "ready", off: null, why: null });
  times(hub, row.id, null);
  hub.emit("resource.on", { ref: "resource/" + row.id, by });
  hub.modules.resource?.publishLocal?.(hub);
  return { id: row.id, say: row.id + " is taking work" };
}

export function announce(hub, row, { at, for: duration, now, why }, by) {
  if (now && at != null) fail("usage", "choose either --at or --now");
  if (duration != null && duration <= 0) fail("usage", "give a positive duration");
  const start = now ? hub.now() : at;
  if (start != null && start < hub.now() - 1000) fail("usage", "maintenance time is in the past");
  const off = { at: start, until: duration == null ? null : (start ?? hub.now()) + duration };
  hub.tables.resource.set(row.id, { off, why, state: start > hub.now() ? row.state : "off" });
  hub.emit("resource.off", { ref: "resource/" + row.id, by, data: { ...off, why } });
  update(hub, row.id);
  hub.modules.resource?.publishLocal?.(hub);
  return { id: row.id, say: row.id + (start > hub.now() ? " will stop taking work" : " is draining") };
}

export function enable(hub, row, by) {
  return on(hub, row, by);
}

export function update(hub, id) {
  return hub.tx(() => {
    const row = hub.tables.resource.get(id), off = row?.off;
    if (!off) return;
    const now = hub.now();
    if (off.until != null && off.until <= now) return on(hub, row, "hub");
    const leases = open(hub, id);
    if (off.at != null && now >= off.at - 10 * minute && !off.draining) {
      for (const lease of leases) if (lease.session && !lease.run)
        pause(hub, lease, "maintenance", { at: off.at });
      off.draining = true;
    }
    if (off.at != null && now >= off.at && !off.stopped) {
      for (const lease of leases) {
        if (lease.session && !lease.run) {
          const s = hub.tables.session.get(lease.session);
          const task = lease.task && hub.tables.task.get(lease.task);
          if (task && task.owner === lease.session && task.state === "doing" && hub.modules.repo?.configured?.(hub, task)) {
            hub.order("dispatch.save", { key: lease.id, ref: "task/" + task.id,
              data: { name: lease.session, task: task.id, lease: lease.id, force: true, close: true } });
          } else {
            if (s && s.origin === "hub" && !s.ended) hub.modules.session.close(hub, s.name, "maintenance");
            if (!hub.store.value("SELECT 1 FROM shift WHERE lease=? AND ended IS NULL", lease.id))
              hub.after(() => hub.modules.resource.release(hub, lease.id, { clean: true, why: "off" }));
          }
        }
      }
      off.stopped = true;
    }
    if (!leases.length && !off.empty && (off.draining || off.stopped || off.at == null)) {
      hub.emit("resource.empty", { ref: "resource/" + id, by: "hub", data: { at: off.at, until: off.until } });
      off.empty = true;
    }
    hub.tables.resource.set(id, { off, state: off.stopped || off.at == null ? "off" : row.state });
    times(hub, id, off);
  });
}

export function pause(hub, lease, why, detail = {}) {
  const s = hub.tables.session.get(lease.session);
  if (!s || s.origin !== "hub" || s.ended != null || ["held", "visited"].includes(s.state)) return false;
  const day = dayOf(hub).since;
  if (why === "urgent" && hub.store.value("SELECT 1 FROM dispatch_pause WHERE session=? AND day=?", s.name, day)) return false;
  hub.store.run("INSERT OR REPLACE INTO dispatch_pause(session,lease,day,reason,target,at) VALUES(?,?,?,?,?,?)",
    s.name, lease.id, day, why, detail.to ?? null, hub.now());
  hub.modules.session.hold(hub, s.name, why);
  if (why === "urgent") hub.emit("dispatch.aside", { ref: "session/" + s.name, by: "hub", zone: s.zone, data: { for: detail.task } });
  return true;
}

export function pressure(hub, machine) {
  const ratio = machine.free.memory / machine.have.memory, battery = machine.load.battery < .2;
  if (ratio >= .15) hub.live.shedding = false;
  if (ratio < .08) hub.live.shedding = true;
  if (!battery && (!hub.live.shedding || hub.clock.steady() < hub.live.nextPause)) return;
  const work = open(hub, machine.id).filter(r => r.session && !r.run);
  if (!battery) work.sort((a,b) => (b.request.priority ?? 2) - (a.request.priority ?? 2));
  for (const row of work) {
    if (pause(hub, row, battery ? "battery" : "memory") && !battery) {
      hub.live.nextPause = hub.clock.steady() + minute;
      break;
    }
  }
}

export function giveWay(hub, task, request) {
  if (!hub.setting("stepAside") || task.priority !== 0) return;
  if (hub.store.value("SELECT 1 FROM dispatch_pause WHERE reason='urgent' AND resumed IS NULL LIMIT 1")) return;
  const day = dayOf(hub).since;
  const open = graphOf(hub, "state NOT IN ('done','dropped')");
  let pullOf = weight;
  try {
    const { duration } = history(hub);
    pullOf = pulls(graph(open), duration, hub.now());
  } catch (err) {
    if (!/dependency cycle/i.test(err?.message ?? "")) throw err;
  }
  const rows = [];
  for (const row of hub.tables.lease.all("WHERE state='held' AND what='work' AND session IS NOT NULL")) {
    const t = hub.tables.task.get(row.task);
    if (!t || row.person !== request.person || row.why === "rest") continue;
    const s = hub.tables.session.get(row.session);
    if (!s || s.state === "blocked" || s.ask) continue;
    if (request.agent.model && request.agent.model !== s.model) continue;
    const stepped = hub.store.value("SELECT 1 FROM dispatch_pause WHERE session=? AND day=?", row.session, day);
    rows.push({ ...row, priority: t.priority, pull: pullOf(t), stepped });
  }
  const candidate = aside(rows, { ...request, priority: request.priority ?? task.priority });
  if (candidate) return pause(hub, candidate, "urgent", { task: task.id });
}

export function move(hub, lease, to, why) {
  const row = hub.tables.lease.get(lease);
  if (!row?.session || row.state !== "held") fail("missing", "no active work to move");
  if (!["maintenance", "revoked", "account", "person"].includes(why)) fail("usage", "no reason to move active work");
  return hub.tx(() => pause(hub, row, why, { to }));
}

export function reclaimIdle(hub, count = 1, { harness, includeAsleep = false } = {}) {
  const whereHarness = harness ? " AND harness = ?" : "";
  const candidates = hub.tables.session.all(`WHERE era IS NULL AND ended IS NULL AND after IS NULL
    AND origin = 'hub' AND state = 'idle' AND held IS NULL AND task IS NOT NULL${whereHarness} ORDER BY moved ASC, since ASC`,
    ...(harness ? [harness] : []));
  let freed = 0;
  for (const s of candidates) {
    if (freed >= count) break;
    if (hub.modules.post.chiefRoleOf(hub, s.role)) continue;
    if (hub.tables.session.count("parent = ? AND ended IS NULL AND after IS NULL", s.name)) continue;
    if (hub.tables.task.count("(owner = ? OR verifier = ?) AND state NOT IN ('done', 'dropped', 'held')", s.name, s.name)) continue;
    if (s.role === "plan" && s.task && !["done", "dropped"].includes(hub.tables.task.get(s.task)?.state)) continue;
    if (hub.store.value("SELECT 1 FROM unread WHERE reader = ? LIMIT 1", s.name)) continue;
    if (hub.store.value("SELECT 1 FROM receipt r JOIN message m ON m.id = r.message WHERE r.reader = ? AND m.state = 'open' LIMIT 1", s.name)) continue;
    if (hub.store.value("SELECT 1 FROM message WHERE sender = ? AND state = 'open' LIMIT 1", s.name)) continue;
    const leases = hub.tables.lease.all("WHERE session=? AND ended IS NULL AND run IS NULL", s.name);
    if (!includeAsleep && !leases.length && !hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", s.name)) continue;
    hub.modules.session.close(hub, s.name, "its work is done");
    for (const l of leases) {
      if (!hub.store.value("SELECT 1 FROM shift WHERE lease=? AND ended IS NULL", l.id))
        hub.after(() => hub.modules.resource.release(hub, l.id, { clean: true, why: "reclaimed" }).catch(() => {}));
    }
    freed++;
  }
  return freed;
}

export function idle(hub, event) {
  const name = event.ref.slice(8);
  hub.later("lease.rest/" + name);
  if (hub.tables.session.get(name)?.state === "idle") {
    for (const row of hub.tables.lease.all("WHERE session=? AND state='held' AND run IS NULL", name))
      hub.modules.resource.rest(hub, row.id);
  }
}

export function restAfterWait(hub, event) {
  const session = event.ref.slice(8);
  hub.later("lease.rest/" + session, 2 * minute, () => {
    if (hub.tables.session.get(session)?.state !== "waiting") return;
    for (const row of hub.tables.lease.all("WHERE session=? AND state='held' AND run IS NULL", session))
      hub.modules.resource.rest(hub, row.id);
  });
}

export function working(hub, event) {
  const name = event.ref.slice(8);
  hub.later("lease.rest/" + name);
  for (const row of hub.tables.lease.all("WHERE session=? AND state='held' AND why='rest'", name))
    if (!hub.modules.resource.wake(hub, row.id)) pause(hub, row, "place");
}

export function asleep(hub, event) {
  const name = event.ref.slice(8);
  hub.later("lease.rest/" + name);
  const item = hub.store.get("SELECT lease FROM dispatch_pause WHERE session=? AND resumed IS NULL", name);
  if (!item) return;
  const lease = hub.tables.lease.get(item.lease), task = lease?.task && hub.tables.task.get(lease.task);
  if (task && task.owner === name && task.state === "doing" && hub.modules.repo.configured(hub, task)) {
    hub.order("dispatch.save", { key: item.lease, ref: "task/" + task.id, data: { name, task: task.id, lease: item.lease } });
  }
}

export async function save(hub, { data: { name, task, lease, force, close } }) {
  if (!force && !hub.store.value("SELECT 1 FROM dispatch_pause WHERE session=? AND lease=? AND resumed IS NULL", name, lease)) return;
  try {
    const result = await hub.modules.task.save(hub, task, name);
    if (!result.delivered && !close) throw Error(result.why);
    return { bundle: result.bundle };
  } finally {
    if (close) {
      const s = hub.tables.session.get(name);
      if (s && s.origin === "hub" && !s.ended) hub.modules.session.close(hub, name, "maintenance");
      if (lease && !hub.store.value("SELECT 1 FROM shift WHERE lease=? AND ended IS NULL", lease))
        await hub.modules.resource.release(hub, lease, { clean: true, why: "off" }).catch(() => {});
    }
  }
}

export function resume(hub) {
  for (const item of hub.store.all("SELECT * FROM dispatch_pause WHERE resumed IS NULL ORDER BY at")) {
    const lease = hub.tables.lease.get(item.lease), s = hub.tables.session.get(item.session);
    if (!s?.account || s.ended || s.state !== "held" || !lease || lease.ended == null) continue;
    const target = item.target ?? lease.node;
    if (target !== hub.modules.resource.here(hub)) continue;
    if (hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", item.session)) continue;
    if (lease.task && hub.modules.repo.configured(hub, hub.tables.task.get(lease.task)) &&
        !hub.modules.task.handover?.(hub, lease.task)) continue;
    const seat = hub.modules.resource.reserve(hub, { ...lease.request, on: target, task: lease.task, epoch: lease.epoch,
      zone: s.zone, session: s.name, person: lease.person, account: s.account.split("/")[0], queue: false });
    if (!seat.held) continue;
    hub.modules.session.go(hub, s.name, "Continue your previous work.");
    hub.store.run("UPDATE dispatch_pause SET resumed=? WHERE session=?", hub.now(), s.name);
    return true;
  }
  return false;
}
