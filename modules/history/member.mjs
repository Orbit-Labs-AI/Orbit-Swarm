import { hash } from "node:crypto";
import { digest } from "../../core/call.mjs";
import { control } from "./archive.mjs";
import { augment, checkDelivery, execution, prepared, saveStage, summary } from "./execution.mjs";

const batch = 64;
const opaque = value => typeof value === "string" && /^[\w-]{43}$/.test(value);

// Select on the task home. A member receives only the input text and an opaque request.
export function delivery(hub, session, lease, text, ids, nonce) {
  const row = { n: session.shift || 1, task: lease.task ?? session.task,
    lease: lease.id, epoch: lease.epoch, slot: lease.what };
  const act = augment(hub, session, row, { do: "say", text, ids }, nonce);
  if (!act.manifest) return { text };
  const { request } = act.manifest;
  return { text: act.text, request, manifest: act.manifest };
}

export function bindDelivery(hub, delivery, lease) {
  const m = delivery.manifest;
  if (!m) return;
  m.binding.lease = digest(lease.id);
  hub.tx(() => {
    checkDelivery(hub, m, true);
    saveStage(hub, m, "prepared");
  });
}

// Invoked only by an authenticated order after the lease and session checks.
export function registerDelivery(hub, lease, request, text) {
  if (!request || !hub.tables.history_remote) return;
  if (!opaque(request) || typeof text !== "string" || !text.endsWith("[orbit-input " + request + "]"))
    throw Error("invalid shared input order");
  const row = { id: request, actor: lease.session, lease: lease.id,
    digest: hash("sha256", text, "hex"), size: text.length };
  const prior = hub.tables.history_remote.get(request);
  if (prior && digest(prior) !== digest(row)) throw Error("conflicting shared input order");
  if (!prior) hub.tables.history_remote.add(row);
}

export function pendingHistory(hub, lease) {
  if (!hub.tables.history_outbox) return {};
  const rows = hub.store.all(`SELECT id,shift,request,facts FROM history_outbox
    WHERE lease=? AND actor=? ORDER BY n LIMIT ?`, lease.id, lease.session, batch + 1);
  if (!rows.length) return {};
  const history = rows.slice(0, batch).map(({ facts, ...r }) => ({ ...r, fact: JSON.parse(facts) }));
  return { history, ...(rows.length > batch && { more: true }) };
}

// The report envelope authenticates the device, person, lease, assignment and current shift.
// Attribute facts from the home record, never from a member-supplied actor or task.
export function receiveHistory(hub, lease, session, entry) {
  if (entry.history == null) return {};
  if (!Array.isArray(entry.history) || entry.history.length > batch) throw Error("invalid history batch");
  const history = [], seen = new Set();
  for (const row of entry.history) {
    if (!opaque(row?.id) || !opaque(row.request) || seen.has(row.id) ||
        !Number.isSafeInteger(row.shift) || row.shift < 1 || row.shift > entry.shift ||
        !row.fact || typeof row.fact !== "object") throw Error("invalid member history evidence");
    const { id, request, shift, fact } = row;
    seen.add(id);
    history.push(id);
    if (!control(hub)?.active) continue;
    const m = prepared(hub, session.name, request);
    if (!m || m.binding.lease !== digest(lease.id) || m.binding.task !== (lease.task ?? session.task) ||
        digest(m.binding.epoch) !== digest(lease.epoch) || m.binding.slot !== (lease.what === "repair" ? "work" : lease.what)) continue;
    const actual = session.name + "/" + shift;
    if (actual !== m.binding.shift) {
      if (shift !== Number(m.binding.shift.split("/").at(-1)) + 1) continue;
      m.binding = { ...m.binding, shift: actual, stream: digest([session.name, session.harness, shift]) };
    }
    if (["sent", "observed", "unknown"].includes(fact.stage)) saveStage(hub, m, fact.stage);
    else {
      const event = summary(fact);
      if (!event) throw Error("invalid member history fact");
      if (opaque(fact.local)) event.data.local = fact.local;
      execution(hub, session, m.binding, event, digest([lease.node, lease.id, session.name, shift, id]));
    }
  }
  return { history };
}

export function acknowledgeHistory(hub, name, lease, ids) {
  if (!ids?.length) return false;
  if (!Array.isArray(ids) || ids.length > batch || !ids.every(opaque)) throw Error("invalid history receipt");
  return hub.store.run(`DELETE FROM history_outbox WHERE actor=? AND lease=?
    AND id IN (SELECT value FROM json_each(?))`, name, lease, JSON.stringify(ids)).changes > 0;
}
