import { dayOf } from "../../core/clock.mjs";
import { fail } from "../../core/answer.mjs";
import { here, isOwner } from "../resource.mjs";
const owns = (hub, resource, claim) => {
  const person = typeof claim === "string" ? claim : claim.person;
  const remote = typeof claim === "object" && Boolean(claim.request?.remote ?? claim.remote);
  if (remote) return resource.node === here(hub) ? isOwner(hub, person, true) : resource.person === person;
  return resource.person === person || resource.node === here(hub) && isOwner(hub, person, false);
};
export function withdraw(hub, row, now, why = "dropped") {
  hub.tables.share.drop(row.id);
  hub.later("share/" + row.id);
  if (hub.kinds.has("share." + why))
    hub.emit("share." + why, { ref: "share/" + row.id, by: row.by, data: { resource: row.resource, whom: row.whom, now } });
}

export function closing(hours, now) {
  if (!hours) return Infinity;
  const m = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(hours);
  if (!m) fail("usage", "give hours such as 20:00-08:00");
  const start = +m[1] * 60 + +m[2], end = +m[3] * 60 + +m[4];
  const d = new Date(now), minute = d.getHours() * 60 + d.getMinutes();
  if (start < end ? minute < start || minute >= end : minute < start && minute >= end) return 0;
  if (minute >= end) d.setDate(d.getDate() + 1);
  return d.setHours(+m[3], +m[4], 0, 0);
}

function available(hub, row, request = {}) {
  const until = Math.min(row.until ?? Infinity, closing(row.hours, hub.now()));
  const span = request.limit ?? (request.expected?.hours ?? 0) * 7_200_000;
  return hub.now() < until && hub.now() + span <= until;
}

export function loan(hub, resource, claim) {
  if (!resource || claim.private || owns(hub, resource, claim)) return;
  const entries = hub.tables.share.all("WHERE resource=? ORDER BY id DESC", resource.id);
  for (const whom of ["@" + claim.person, claim.zone, "*"]) {
    const found = entries.find(s => s.whom === whom && available(hub, s, claim.request ?? claim));
    if (found) return found;
  }
}

export function bind(hub, row, resources) {
  const selected = {};
  for (const id of Object.keys(row.takes)) {
    const resource = resources.get(id);
    if (!resource || owns(hub, resource, row) || resource.zone && resource.zone === row.zone && resource.kind === "thing") continue;
    const match = loan(hub, resource, row);
    if (!match) return false;
    const wall = row.request.walls;
    if (["work", "plan", "repair", "verify"].includes(row.what)) {
      row.request.walls = wall == null ? "clean" : Array.isArray(wall) ? wall.find(w => ["clean", "container"].includes(w)) : wall;
    }
    if (!["clean", "container"].includes(row.request.walls)) return false;
    if (row.share && row.share[id] !== match.id) return false;
    if (Object.entries(row.takes[id]).some(([key, n]) =>
        (Object.hasOwn(match.most, key) || key === "gpu" || key === "jobs") && n > (match.most[key] ?? 0))) return false;
    selected[id] = match.id;
  }
  row.share = Object.keys(selected).length ? selected : null;
  return true;
}

export function ended(hub, row) {
  return Object.values(row.share ?? {}).some(id => {
    const share = hub.tables.share.get(id);
    return !share || !available(hub, share);
  });
}

export const inDay = "coalesce(json_extract(used,'$.day.at'),asked)>=? AND coalesce(json_extract(used,'$.day.at'),asked)<?";

export function limits(hub, row) {
  const scopes = [];
  if (!row.share) return scopes;
  const { since, until } = dayOf(hub);
  for (const [key, id] of Object.entries(row.share ?? {})) {
    const share = hub.tables.share.get(id);
    if (!share) continue;
    const { dollars, tokens } = share.most;
    if (tokens == null && dollars == null) continue;
    const reserved = { dollars: 0, tokens: 0 }, spent = { ...reserved };
    for (const r of hub.tables.lease.all(`WHERE share IS NOT NULL AND ${inDay}`, since, until)) {
      if (r.share?.[key] !== id) continue;
      for (const k of ["dollars","tokens"]) {
        const used = r.used?.[k] ?? 0;
        spent[k] += used - (r.used?.day?.[k] ?? 0);
        if (r.ended == null) reserved[k] += Math.max(0, (r.allot?.[k] ?? 0) - used);
      }
    }
    scopes.push({ share: true, limit: { dollars, tokens }, spent, reserved });
  }
  return scopes;
}

export function update(hub, row, sign, only) {
  for (const [key, id] of Object.entries(row.share ?? {})) {
    if (only && key !== only) continue;
    const share = hub.tables.share.get(id);
    if (!share) continue;
    const left = { ...share.available };
    for (const [k, value] of Object.entries(row.takes[key]))
      if (Object.hasOwn(share.most, k)) left[k] = (left[k] ?? 0) + sign * value;
    hub.tables.share.set(id, { available: left });
  }
}
