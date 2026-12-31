import { localZone } from "../zone.mjs";
import { packOf } from "../task.mjs";
import { usual } from "./plan.mjs";
import { stillAssigned } from "./purse.mjs";
import { moment } from "./who.mjs";

const HOUR = 3_600_000;

function urgentOrDue(hub, task, waitMs) {
  if (task.priority === 0) return true;
  if (task.due == null) return false;
  const now = hub.now();
  if (task.due <= now + waitMs) return true;
  const hours = usual(hub, { type: task.kind, size: task.size, class: task.class }).hours ?? 0;
  return task.due <= now + waitMs + Math.max(0, hours) * HOUR;
}

/** Releases a lapsed lease's task or run so another machine can take it; the lease stays open until final settlement. */
export function giveBackLease(hub, leaseId) {
  const row = hub.tables.lease.get(leaseId);
  if (!row || row.state !== "lapsed" || row.ended != null || !stillAssigned(hub, row)) return false;
  if (row.run != null) return Boolean(hub.modules.run?.requeueLapsed?.(hub, row));
  if (!row.task) return false;
  const task = hub.tables.task.get(row.task);
  if (!task || task.era || !localZone(hub, task.zone)) return false;
  const slot = row.what === "repair" ? "work" : row.what;
  if (slot === "work" || slot === "plan") {
    if (task.state !== "doing") return false;
    const pack = packOf(hub, task).filter(t => t.state === "doing" && t.owner === task.owner && localZone(hub, t.zone));
    const targets = pack.length ? pack : [task];
    for (const t of targets) {
      hub.modules.task.move(hub, t.id, "ready", "hub", {
        owner: null, verifier: null, waits: null, lacks: null,
        text: `${row.node} stayed silent; task returned for reassignment`
      });
    }
    const session = row.session && hub.tables.session.get(row.session);
    if (session && !session.ended && session.origin !== "program" && targets.some(t => t.id === session.task) &&
        (!hub.ledger || hub.ledger.writer("session", session) === hub.ledger.id)) {
      hub.modules.session.change(hub, session.name, { task: null });
    }
    return true;
  }
  if (slot === "verify") {
    if (task.state !== "verify") return false;
    const proof = task.spec?.proof && hub.tables.proof.get(task.spec.proof);
    if (proof && proof.ended == null) {
      for (const a of proof.asked) {
        if (!a.void && a.agent === row.session) hub.modules.check.cancel(hub, proof.id, a.invite, "machine silent");
      }
    }
    const pack = packOf(hub, task).filter(t => t.state === "verify" && t.verifier === task.verifier && localZone(hub, t.zone));
    const targets = pack.length ? pack : [task];
    for (const t of targets) hub.modules.task.releaseSlot(hub, t.id, "verify", "machine silent");
    return true;
  }
  if (slot === "land") {
    if (task.state !== "landing") return false;
    hub.modules.task.releaseSlot(hub, task.id, "land", "landing lease lapsed");
    return true;
  }
  return false;
}

export function onLeaseLapsed(hub, event) {
  const leaseId = event.data?.lease ?? event.ref?.slice("lease/".length);
  const row = leaseId && hub.tables.lease.get(leaseId);
  if (!row || row.state !== "lapsed" || row.ended != null || !stillAssigned(hub, row)) return;
  if (row.run != null) {
    hub.modules.run?.requeueLapsed?.(hub, row);
    return;
  }
  if (!row.task) return;
  const task = hub.tables.task.get(row.task);
  if (!task || task.era || !localZone(hub, task.zone)) return;
  const lapseMs = hub.setting("lapse");
  const giveAwayMs = hub.setting("giveAway");
  const now = hub.now();
  const since = row.silentAt ?? event.data?.since ?? (now - lapseMs);
  const until = since + giveAwayMs;
  const waitMs = Math.max(0, Math.min(giveAwayMs - lapseMs, until - now));
  if (waitMs === 0 || urgentOrDue(hub, task, waitMs)) {
    if (giveBackLease(hub, row.id)) hub.modules.dispatch?.soon?.(hub);
    return;
  }
  const tz = hub.setting("tz");
  const say = `${row.node} has been away since ${moment(since, tz)}; its work is waited for until ${moment(until, tz)}`;
  hub.modules.task.waits(hub, task, { for: "away", say });
  const key = "lease.giveAway/" + row.id;
  if (hub.dueAt(key) != null) return;
  hub.later(key, waitMs, () => {
    let moved = false;
    hub.tx(() => { moved = giveBackLease(hub, row.id); });
    if (moved) hub.modules.dispatch?.soon?.(hub);
  });
}

export function armLapsedLeases(hub) {
  const local = hub.modules.resource?.here?.(hub);
  for (const row of hub.tables.lease.all("WHERE state='lapsed' AND ended IS NULL")) {
    if (row.node === local || !stillAssigned(hub, row)) continue;
    onLeaseLapsed(hub, { ref: "lease/" + row.id, data: { lease: row.id, epoch: row.epoch, machine: row.node } });
  }
}
