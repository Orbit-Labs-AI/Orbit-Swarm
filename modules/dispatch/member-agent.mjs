import { deliver } from "../../core/mail.mjs";
import { digest } from "../../core/call.mjs";
import { mask } from "../../core/scrub.mjs";
import { acknowledgeHistory, pendingHistory, receiveHistory } from "../history/member.mjs";

const states = new Set(["starting", "working", "idle", "waiting", "blocked", "held", "lost", "closed"]);

export function controlOf(s) {
  const c = s?.noted?.control;
  if (!c) return null;
  return typeof c === "string" ? { key: c, action: s.held ? "hold" : "go", spec: {} } : c;
}
const natural = n => Number.isSafeInteger(n) && n >= 0;
const label = text => typeof text === "string" ? mask(text).slice(0, 400) : null;
const batch = 128;

// Send only numeric samples. The opaque key identifies an hourly row, never a task or account at home.
function pending(hub, s) {
  const usage = [];
  let left = batch;
  for (const row of hub.store.all(`SELECT hour,account,model,zone,task,role,json_array_length(samples) AS n
    FROM usage WHERE session=? AND samples IS NOT NULL ORDER BY hour`, s.name)) {
    const { hour, account, model, zone, task, role } = row;
    const key = digest([hour, account, model, zone, task, role]);
    const offset = s.noted?.sent?.[key] ?? 0;
    if (offset >= row.n) continue;
    if (!left) return { usage, more: true };
    const samples = hub.store.all(`SELECT j.value FROM usage u, json_each(u.samples) j
      WHERE u.hour=? AND u.session=? AND u.account=? AND u.model=? AND u.zone=? AND u.task=? AND u.role=?
      AND j.key>=? ORDER BY j.key LIMIT ?`, hour, s.name, account, model, zone, task, role, offset, left)
      .map(r => JSON.parse(r.value));
    usage.push({ key, hour, offset, samples });
    left -= samples.length;
    if (offset + samples.length < row.n) return { usage, more: true };
  }
  return { usage };
}

export function agentReports(hub, target, leases) {
  const profile = hub.tables.node_line?.get(1);
  if (profile?.state !== "open" || profile.server !== target) return [];
  const sessions = [];
  for (const { id } of leases) {
    const lease = hub.tables.lease.get(id);
    if (!lease.session || !lease.request.remote || lease.person !== profile.person || lease.trace !== target) continue;
    const s = hub.tables.session.get(lease.session);
    if (!s || s.person !== profile.person || !s.shift || s.state === "starting" ||
        !hub.store.value("SELECT 1 FROM shift WHERE session=? AND n=? AND lease=?", s.name, s.shift, id)) continue;
    const { name, shift, state, step, context, used, window, turns, ended, why } = s;
    sessions.push({ lease: id, name, shift, state, step: label(step), context, used, window, turns,
      ended: ended != null, why: label(why), controlled: s.noted?.controlled, ...pending(hub, s), ...pendingHistory(hub, lease) });
  }
  return sessions;
}

function samplesOf(hub, s, rows) {
  const samples = [], sent = {};
  if (!Array.isArray(rows) || rows.length > batch) throw Error("invalid agent usage");
  for (const { key, hour, offset, samples: entries } of rows) {
    if (typeof key !== "string" || !/^[\w-]{43}$/.test(key) || !natural(hour) || !natural(offset) ||
        !Array.isArray(entries) || entries.length + samples.length > batch) throw Error("invalid agent usage");
    let i = offset;
    for (const item of entries) {
      if (!Array.isArray(item)) throw Error("invalid agent sample");
      const [time, input, read, write, output, ms, nano, source, context, window, n = 1] = item;
      if (!natural(time) || time >= 3600000 || hour + time > hub.now() + 3600000 ||
          ![input, read, write, output, ms, context, window].every(v => v == null || natural(v)) ||
          !natural(n) || !n || nano != null && (typeof nano !== "string" || !natural(Number(nano)))) throw Error("invalid agent sample");
      samples.push({ id: "member/" + key + "/" + i++, at: hour + time, input, read, write, output, ms, context, window, n,
        cost: nano == null ? undefined : Number(nano) / 1e9, source: source === 1 ? "list" : source === 2 ? "actual" : "none" });
    }
    sent[key] = i;
  }
  if (samples.length) hub.modules.usage.book(hub, s, samples);
  return sent;
}

export function receiveAgents(hub, node, person, packet, granted, settled = []) {
  const acknowledgements = [];
  if (!person || !packet.sessions?.length) return acknowledgements;
  if (!Array.isArray(packet.sessions) || packet.sessions.length > packet.leases.length) throw Error("invalid agent report");
  const eligible = new Set(granted.map(l => l.id));
  const settledMap = new Map(settled.map(e => [e.id, e]));
  for (const entry of packet.sessions) {
    if (!eligible.delete(entry?.lease)) continue;
    const lease = hub.tables.lease.get(entry.lease);
    if (lease.node !== node || lease.person !== person || lease.session !== entry.name || lease.run != null ||
        !["held", "silent", "lapsed"].includes(lease.state) || lease.ended != null) continue;
    const s = hub.tables.session.get(lease.session);
    if (!s || s.end !== node || s.person !== person || s.ended || !natural(entry.shift) || !entry.shift ||
        entry.shift < s.shift || !states.has(entry.state)) continue;
    const { name } = s, { shift, state, turns, context, used, window } = entry;
    if (entry.ended != null && typeof entry.ended !== "boolean" || state === "closed" && !entry.ended ||
        ![turns, used, window].every(v => v == null || natural(v)) ||
        context != null && !Number.isFinite(context)) throw Error("invalid agent report");
    const sent = samplesOf(hub, s, entry.usage ?? []);
    acknowledgements.push({ name, lease: lease.id, sent, more: !!entry.more, ...receiveHistory(hub, lease, s, entry) });
    // The enclosing lease report already fences older (turn,n) pairs, including after a reconnect.
    const far = { lease: lease.id, turn: packet.turn, n: packet.n };
    const fields = { shift, opened: s.opened ?? hub.now(), turns, context, used, window,
      step: label(entry.step), noted: { ...s.noted, far } };
    const pending = controlOf(s);
    const pendingKey = pending?.key ?? null;
    const activeHalts = hub.modules.human?.halted?.(hub, s) ?? [];
    const mustHoldNow = Boolean(s.held) || activeHalts.some(h => h.now);
    const confirmed = Boolean(pendingKey && pendingKey === entry.controlled);
    const ending = Boolean(entry.ended || settledMap.has(lease.id));

    if (confirmed && (!mustHoldNow || state === "held")) fields.noted.control = null;
    else if (pending?.action === "hold" && pending.halt != null && !mustHoldNow) fields.noted.control = null;

    if (ending) {
      if (entry.more) fields.state = state;
    } else if (mustHoldNow) {
      if (state === "held") {
        fields.state = "held";
        if (s.held) fields.held = 1;
        else if (label(entry.why)) fields.why = label(entry.why);
      }
    } else if (!pendingKey || confirmed) {
      Object.assign(fields, { state, held: state === "held" ? 1 : null, why: label(entry.why) });
    }

    const updated = hub.modules.session.change(hub, name, fields);
    if (!ending) {
      if (mustHoldNow && state !== "held") {
        const hasLiveHold = !pending?.owed && Boolean(hub.work?.table?.first(
          "WHERE kind='dispatch.control' AND ref=? AND state IN ('open','begun') AND json_extract(data,'$.action')='hold' AND json_extract(data,'$.spec.key')=?",
          "session/" + name, pendingKey ?? ""
        ));
        if (!hasLiveHold) {
          const haltRow = !s.held ? activeHalts.find(h => h.now) : null;
          const why = s.held ? (s.why ?? pending?.spec?.why ?? "held") : (haltRow?.why || "halted");
          hub.modules.resource.controlAgent(hub, updated, "hold", { why }, haltRow ? { halt: haltRow.id } : {});
        }
      } else if (mustHoldNow && state === "held" && !s.held) {
        for (const h of activeHalts) if (h.now) hub.after(() => hub.modules.human?.confirmMemberHalt?.(hub, h.id, node));
      } else if (!updated.held && !updated.ended && !activeHalts.length && ["idle", "working"].includes(updated.state)) {
        hub.after(() => deliver(hub, name));
      }
    }
    if (ending && !entry.more) {
      const settledWhy = settledMap.get(lease.id)?.final?.why;
      hub.modules.session.close(hub, name, label(entry.why) ?? label(settledWhy) ?? "ended on member device");
    }
  }
  return acknowledgements;
}

export function acknowledgeAgents(hub, answer) {
  if (!answer?.sessions?.length && !answer?.ack?.length) return;
  hub.tx(() => {
    for (const { name, lease, sent, more, history } of answer.sessions ?? []) {
      const s = hub.tables.session.get(name);
      if (!s || hub.tables.lease.get(lease)?.session !== name) continue;
      const offsets = { ...s.noted?.sent };
      let changed = false;
      for (const [key, n] of Object.entries(sent)) {
        if (!/^[\w-]{43}$/.test(key) || !natural(n) || n <= (offsets[key] ?? 0)) continue;
        offsets[key] = n;
        changed = true;
      }
      if (changed) hub.tables.session.set(name, { noted: { ...s.noted, sent: offsets } });
      const delivered = acknowledgeHistory(hub, name, lease, history);
      if (more && (changed || delivered)) reportSoon(hub, { ref: "session/" + name });
    }
    for (const id of answer.ack ?? []) {
      const lease = hub.tables.lease.get(id);
      if (lease?.ended == null || !lease.request.remote || !hub.tables.history_remote) continue;
      hub.store.run("DELETE FROM history_remote WHERE lease=? AND actor=?", id, lease.session);
      hub.store.run("DELETE FROM history_outbox WHERE lease=? AND actor=?", id, lease.session);
    }
  });
}

export function reportSoon(hub, { ref }) {
  if (!hub.live.memberClient?.online || !ref?.startsWith("session/")) return;
  const key = "member session report";
  if (hub.dueAt(key) == null) hub.later(key, 100, async () => {
    try { await hub.live.memberClient?.syncState(); }
    catch (error) {
      // Reconnecting always sends a full report; an interrupted send needs no separate retry.
      const client = hub.live.memberClient;
      if (hub.closing || !client?.online) return;
      if (![401, 403, 421, 503].includes(error.status)) throw error;
      client.error = error;
    }
  });
}

export function away(hub, lease) {
  const s = lease.session && hub.tables.session.get(lease.session);
  if (s && s.end === lease.node && s.person === lease.person && !s.held && !s.ended)
    hub.modules.session.change(hub, s.name, { state: "waiting", why: "its machine is away" });
}
