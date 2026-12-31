import { family } from "./mark.mjs";

// Empty origin is reserved for local events made before a ledger exists. Only those use local sequence numbers.
export function recordSpans(hub, row) {
  const { name, zones, part, cut } = row;
  const keys = part === "all" ? ["", ...zones] : Array.isArray(part) ? zones
    : family(hub.store, part, name).map(t => "task/" + t.id);
  hub.cut(name, keys, hub.ledger || hub.localLedger ? cut : { ...cut, "": hub.seq });
}

function interval(zone, origin, after, through) {
  if (!Number.isSafeInteger(after) || !Number.isSafeInteger(through) || after < 0 || through < after)
    throw Error("invalid chapter range");
  return { origin: origin || null, zone: zone || null, after, through };
}

export function eventSpans(hub, chapter = null, zone) {
  const db = hub.store;
  if (chapter != null) {
    const where = zone === undefined ? "" : " AND zone=?";
    return db.all(`SELECT zone,origin,after,last FROM span WHERE chapter=?${where} AND last>after`,
      chapter, ...where ? [zone ?? ""] : []).map(r => interval(r.zone, r.origin, r.after, r.last));
  }
  const ledger = hub.ledger ?? hub.localLedger;
  const heads = ledger ? ledger.vector() : { "": hub.seq };
  const zones = zone === undefined ? ["", ...db.all("SELECT id FROM zone").map(z => z.id)] : [zone ?? ""];
  const spans = [];
  for (const id of zones) for (const [origin, through] of Object.entries(heads)) {
    let after = 0;
    for (const r of db.all("SELECT after,last FROM span WHERE zone=? AND origin=? ORDER BY last", id, origin)) {
      if (r.after > after) spans.push(interval(id, origin, after, Math.min(through, r.after)));
      after = Math.max(after, r.last);
      if (after >= through) break;
    }
    if (after < through) spans.push(interval(id, origin, after, through));
  }
  return spans;
}
