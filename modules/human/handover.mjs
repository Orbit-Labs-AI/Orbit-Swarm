import { access, administersWork, allows, fail, local, peerPerson, through } from "../../core/rights.mjs";
import { announce, save } from "./notice.mjs";
import { getNoticeType } from "./types.mjs";

const here = hub => hub.ledger?.name ?? "here";
const person = id => id === "user" ? local : { name: id, person: id, trust: "member" };

function inventory(hub, { person: from, zone, to }, caller) {
  const scope = access(hub, caller), w = through(hub, caller);
  if (!scope.human || caller.as || caller.name !== caller.person || !["terminal", "device"].includes(caller.proof))
    throw fail(403, "only a person can hand over work");
  if (["user", "guest", "lead"].includes(from) || !w.tables.person.get(from) &&
      !(administersWork(w, from) && hub.tables.person.get(from)?.state === "cut"))
    throw fail(404, "there is no such departing member");
  if (to && (to === from || to !== "user" && w.tables.person.get(to)?.state !== "open"))
    throw fail(400, "choose another active person");
  const recipient = to && access(hub, person(to));
  const items = [], sessions = new Set(w.tables.session.all("WHERE person=?", from).map(s => s.name));
  const add = (kind, id, place, row, reason, right = "work") => {
    if (zone && zone !== place || !allows(scope, "admin", place ?? "*")) return;
    const ref = kind + "/" + id;
    const item = { ref, kind, zone: place };
    if (reason) item.reason = reason;
    else {
      item.writer = hub.ledger?.writer(kind, row) ?? here(hub);
      if (recipient && !allows(recipient, right, place ?? "*")) item.wait = "recipient needs " + right;
    }
    items.push(item);
    return item;
  };
  for (const t of w.tables.task.all("WHERE era IS NULL AND state NOT IN ('done','dropped')")) {
    if (t.person !== from && t.owner !== from && !sessions.has(t.owner)) continue;
    const privateWork = t.private || t.spec?.private || t.spec?.conversation;
    const item = add("task", t.id, t.zone, t, privateWork ? "private work" : t.person && t.person !== from ? "different payer" : null);
    if (item && !item.reason && (["verify", "landing"].includes(t.state) ||
        t.owner && t.owner !== from && hub.tables.session.get(t.owner)?.ended == null))
      item.wait = "finish or stop the active assignment first";
  }
  for (const n of w.tables.notice.all("WHERE person=? AND era IS NULL AND state IN ('open','back','below')", from)) {
    const personal = !n.zone || n.state !== "open" || n.answers?.length || n.to.length !== 1 || n.to[0] !== from ||
      !["read", "review", "decide"].includes(n.form) || n.body.vote || n.body.passFrom ||
      getNoticeType(hub, n.type, n.v).take("to")?.includes("own");
    add("notice", n.id, n.zone, n, personal ? "requires a personal decision" : null);
  }
  for (const m of w.tables.message.all("WHERE state='planned' AND era IS NULL")) {
    if (m.sender !== from && !sessions.has(m.sender)) continue;
    const item = add("message", m.id, m.zone, m, !m.zone ? "private conversation" : null, "say");
    if (item && !item.reason) item.action = "cancel and reissue personally";
  }
  for (const s of w.tables.session.all("WHERE person=? AND ended IS NULL AND state!='closed'", from))
    add("agent", s.name, s.zone, s, "start an independent session");
  for (const g of w.tables.granted.all("WHERE person=?", from))
    add("granted", g.zone, g.zone, g, "rights require an explicit grant");
  const shares = allows(scope, "admin", "*") ? hub.tables.share : w.tables.share;
  for (const s of shares.all("WHERE [by]=? AND (until IS NULL OR until>?)", from, hub.now()))
    add("share", s.id, hub.tables.zone.get(s.whom)?.id ?? null, s, "sharing requires fresh consent");
  for (const f of w.tables.follow.all("WHERE reader=?", from)) {
    const place = /^A\d+$/.test(f.what) ? w.tables.artifact.get(+f.what.slice(1))?.zone : f.what.split(":")[0];
    add("follow", f.what.startsWith("A") ? f.what : place, place, f, "subscriptions stay personal");
  }
  return items;
}

function apply(hub, item, from, to, by) {
  const id = item.ref.slice(item.kind.length + 1);
  if (item.kind === "task") {
    const t = hub.tables.task.get(id);
    const reset = t.owner && t.owner !== from;
    hub.modules.task.move(hub, id, reset && t.state === "doing" ? "waiting" : t.state, by,
      { person: to, ...(t.owner && { owner: reset ? null : to }), ...(reset && { verifier: null, given: {} }) });
  } else if (item.kind === "notice") {
    const n = hub.tables.notice.get(+id);
    const updated = save(hub, n, { to: [to], person: to, seen: null, rev: n.rev + 1,
      trail: [...n.trail, { at: hub.now(), with: to, by, why: "handover" }] });
    announce(hub, "passed", updated, by, to);
  } else {
    hub.modules.message.drop(hub, +id, by, "cancelled at handover; reissue under the new sender");
    item.action = "cancelled";
  }
  hub.emit("member.handed", { class: "access", ref: item.ref, zone: item.zone, by, data: { from, to } });
}

async function commitPart(hub, args, caller, refs) {
  const selected = new Set(refs);
  const completed = hub.tx(() => {
    const result = [];
    for (const item of inventory(hub, args, caller)) {
      if (!selected.has(item.ref) || item.wait || item.reason || item.writer !== here(hub)) continue;
      apply(hub, item, args.person, args.to, caller.name);
      result.push(item);
    }
    return result;
  });
  await hub.flushed();
  return completed;
}

export function joinHandover(hub) {
  hub.peer?.handle("member.hand", async ({ args, refs, end, seen }, from) => {
    if (!args?.to || !Array.isArray(refs)) throw fail(403, "unverified handover");
    await hub.ledger.reached(seen);
    const actor = peerPerson(hub, from, end);
    const completed = await commitPart(hub, args, actor, refs);
    return { completed, n: hub.ledger.seq(here(hub)) };
  });
}

export async function hand(hub, args, caller) {
  const rows = inventory(hub, args, caller);
  if (!args.to) return { rows };
  const completed = [], pending = rows.filter(r => r.wait), nontransferable = rows.filter(r => r.reason);
  const groups = Map.groupBy(rows.filter(r => r.writer && !r.wait), r => r.writer);
  for (const [writer, items] of groups) {
    const refs = items.map(i => i.ref);
    let result;
    if (writer === here(hub)) result = await commitPart(hub, args, caller, refs);
    else if (hub.peer.ids().includes(writer)) {
      try {
        const part = await hub.peer.request(writer, "member.hand", { args, refs, end: caller.end, seen: hub.ledger.vector() });
        await hub.ledger.reached({ [writer]: part.n });
        result = part.completed;
      } catch (error) {
        if (error.name !== "TimeoutError" && !["away", "ECONNRESET", "EPIPE"].includes(error.code) && error.status !== 503 && hub.peer.ids().includes(writer)) throw error;
      }
    }
    const done = new Set(result?.map(r => r.ref));
    completed.push(...result ?? []);
    for (const item of items) if (!done.has(item.ref)) pending.push({ ...item, wait: result ? "work changed" : "writer away" });
  }
  return { completed, pending, nontransferable };
}
