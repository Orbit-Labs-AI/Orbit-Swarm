import { access, allows, deviceWrite, fail, levels, local, need, through, zonePeople } from "../../core/rights.mjs";
import { cut } from "./admission.mjs";

function visible(hub, caller, { file, task }) {
  if (!file && !task) return true;
  const w = through(hub, caller);
  if (task) return !!w.tables.task.get(task);
  try { return !!w.handles.get("file").find(w, file, caller); }
  catch (error) {
    if ([403, 404].includes(error.status)) return false;
    throw error;
  }
}

export function audience(hub, viewer, target) {
  const { zone } = target;
  need(hub, viewer, "lead", zone);
  const show = access(hub, viewer), rows = [];
  for (const { person, caller, scope, sources } of zonePeople(hub, zone)) {
    if (!visible(hub, caller, target)) continue;
    const right = scope.all ? "owner" : levels[zone === "*" ? scope.global : scope.reach.get(zone)];
    const row = { person, right };
    const via = zone === "*" ? "*" : sources.get(zone);
    if (via && allows(show, "admin", via)) {
      const grant = hub.tables.granted.first("WHERE person=? AND zone=?", person, via);
      if (grant) Object.assign(row, { via, by: grant.by, at: grant.at, until: grant.until });
    }
    rows.push(row);
  }
  return { zone, rows };
}

export function who(w, { what }, caller) {
  let target;
  if (w.tables.zone.get(what)) target = { zone: what };
  else if (w.tables.task?.get(what)) target = { task: what, zone: w.tables.task.get(what).zone };
  else {
    const file = w.handles.get("file").find(w, what, caller);
    if (!file) throw fail(404, "there is no such item");
    target = { file: what, zone: file.zone ?? "*" };
  }
  return w.access ? w.audience(target) : audience(w, caller, target);
}

export function history(w, { zone, since, until, limit = 50 }) {
  const conditions = ["class='access'"], values = [];
  for (const [field, value] of [["zone=?", zone], ["at>=?", since], ["at<?", until]]) {
    if (value != null) { conditions.push(field); values.push(value); }
  }
  const events = w.events.all("WHERE " + conditions.join(" AND ") + " ORDER BY seq DESC LIMIT ?", ...values, Math.max(0, Math.min(limit, 1000)));
  return { rows: events.map(({ at, kind, by, ref, zone, data }) => ({ at, kind, by, ref, zone, data })) };
}

const day = 86400000;
const today = now => Math.floor(now / day) * day;

function storeUse(hub, records) {
  return deviceWrite(hub, () => {
    for (const { person, zone, end, at, seen } of records) {
      if (end) hub.store.run(`UPDATE device SET seen=? WHERE id=? AND person=? AND kind='node' AND state='open'
        AND at=? AND coalesce(CAST(seen AS INTEGER),at)<?`, seen, end, person, at, today(seen));
      else hub.store.run(`UPDATE granted SET seen=? WHERE person=? AND zone=? AND at=?
        AND (until IS NULL OR until>?) AND (seen IS NULL OR CAST(seen AS INTEGER)<?)`, seen, person, zone, at, seen, today(seen));
    }
  });
}

export function joinActivity(hub) {
  hub.peer?.handle("member.seen", (records, from) => {
    if (!hub.peer.copies().includes(from)) throw fail(403, "this entrance is closed");
    return storeUse(hub, records);
  });
}

export function used(hub, { caller, sources }, place) {
  const { person, end } = caller;
  if (!person || caller.as || caller.dry || hub.rest || hub.store.readOnly || hub.live.node || !end && !sources) return;
  const seen = hub.now(), start = today(seen);
  function schedule(key, record) {
    const pending = hub.live.memberActivity ??= new Map();
    if (!pending.size) hub.at("member activity", seen + 200, () => flushActivity(hub));
    pending.set(key, { ...record, person, seen });
  }
  if (end) {
    const d = hub.tables.device.get(end);
    if (d?.kind === "node" && Number(d.seen ?? d.at) < start) schedule("end:" + end, { end, at: d.at });
  }
  for (const id of [place].flat()) {
    const zone = id === "*" ? "*" : sources?.get(id);
    if (!zone) continue;
    const grant = hub.store.get("SELECT at,seen FROM granted WHERE person=? AND zone=?", person, zone);
    if (grant && (grant.seen == null || Number(grant.seen) < start)) schedule(person + ":" + zone, { zone, at: grant.at });
  }
}

async function flushActivity(hub) {
  const pending = hub.live.memberActivity;
  if (!pending?.size || hub.closing) return;
  const records = [...pending.values()];
  try {
    const leader = hub.live.helm?.lead();
    if (hub.live.helm && !leader) return;
    if (leader && leader !== hub.ledger.id) await hub.peer.request(leader, "member.seen", records, 5000);
    else await storeUse(hub, records);
    const sent = new Set(records);
    for (const [key, record] of pending) if (sent.has(record)) pending.delete(key);
  } catch (error) {
    if (hub.closing) return;
    if (!["away", "cut", "maybe"].includes(error?.code) && error?.status !== 503) {
      hub.fault("recording member activity", error);
    }
  } finally {
    if (pending.size && !hub.closing) hub.at("member activity", hub.now() + 60000, () => flushActivity(hub));
  }
}

export function scheduleReview(hub, initial = true) {
  if (hub.closing || hub.rest || hub.live.node) return;
  const now = hub.now(), rest = hub.setting("deviceRest") * day;
  const last = hub.store.value("SELECT min(coalesce(CAST(seen AS INTEGER),at)) FROM device WHERE state='open' AND kind='node'");
  const next = today(now) + day;
  const due = last == null || !initial && last + rest <= now ? next : Math.min(next, last + rest);
  hub.at("member review", due, async () => {
    try { await review(hub); }
    finally { scheduleReview(hub, false); }
  });
}

async function review(hub) {
  const now = hub.now();
  for (const end of hub.live.memberLines?.keys() ?? []) {
    const row = hub.tables.device.get(end);
    if (row?.state === "open") used(hub, { caller: { end, person: row.person } });
  }
  await flushActivity(hub);
  if (hub.ledger && hub.live.helm?.lead() !== hub.ledger.id) return;
  const cutoff = now - hub.setting("deviceRest") * day;
  const idle = () => hub.tables.device.all("WHERE state='open' AND kind='node' AND coalesce(CAST(seen AS INTEGER),at)<=?", cutoff);
  if (idle().length) await deviceWrite(hub, () => {
    for (const row of idle()) cut(hub, { who: row.id, why: "inactive device" }, local);
  });
  const month = new Date(now).toISOString().slice(0, 7);
  const unused = hub.store.all(`SELECT person,zone FROM granted WHERE person!='lead' AND (until IS NULL OR until>?)
    AND coalesce(CAST(seen AS INTEGER),at)<=? ORDER BY zone,person`, now, now - 90 * day);
  for (const [zone, rows] of Map.groupBy(unused, row => row.zone)) {
    const cause = "unused-grants:" + month + ":" + zone;
    if (hub.tables.notice.first("WHERE cause=?", cause)) continue;
    const names = rows.map(row => row.person).join(", "), zh = hub.setting("userLanguage") === "zh";
    hub.tx(() => hub.modules.human.raise(hub, { type: "news", source: "zone/" + zone, cause, requiredRight: "admin",
      zone: zone === "*" ? null : zone, title: zh ? names + " 已有 90 天未使用授权。" : names + ": no grant use for 90 days.",
      why: zh ? "请用 swarm member list 复查授权。" : "Review these grants with swarm member list." }));
  }
}
