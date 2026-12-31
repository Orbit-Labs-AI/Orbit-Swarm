import { hash, randomUUID } from "node:crypto";
import path from "node:path";
import { defaultBackend } from "../../host/key.mjs";
import { generateVapidKeys, sendLocalNotice, sendWebPush } from "../../core/push.mjs";
import { post } from "../message.mjs";
import { chain } from "../zone.mjs";
import { activeDeputy, localHubId } from "./standing.mjs";
import { getNoticeType } from "./types.mjs";
import { eligible, habitsOf, hasCallAuthority, localDay, nextCallFor, planBell } from "./bell.mjs";

const MINUTE = 60_000;
const signingKeys = new WeakMap();

export function publicKey(hub) {
  return signingKeys.get(hub.reads)?.publicKey;
}

export async function startBells(hub) {
  if (hub.store.readOnly || !hub.owner) return;
  if (hub.store.file === ":memory:") signingKeys.set(hub.reads, generateVapidKeys());
  else {
    const keys = defaultBackend("file", { stateDir: path.dirname(hub.store.file) });
    const name = "bell:vapid:" + hash("sha256", path.basename(hub.store.file)).slice(0,24);
    let pair = await keys.get(name);
    if (!pair) {
      pair = generateVapidKeys();
      await keys.set(name, pair);
    }
    if (!pair.publicKey || !pair.privateKey) throw Error("the local notification key is invalid");
    signingKeys.set(hub.reads, pair);
  }
  hub.live.bells = true;
  for (const { person } of hub.store.all(`SELECT DISTINCT j.value AS person FROM notice n,json_each(n.[to]) j
    WHERE n.era IS NULL AND n.state='open'`)) planBell(hub, person);
}

export function stopBells(hub) {
  delete hub.live.bells;
  signingKeys.delete(hub.reads);
}

export function reconsider(hub, event) {
  if (!hub.live.bells || !event.ref?.startsWith("notice/")) return;
  const row = hub.tables.notice.get(Number(event.ref.slice(7)));
  if (!row) return;
  for (const person of row.to) planBell(hub, person);
}

export function replanOnSetting(hub, event) {
  if (!hub.live.bells || !["tz", "habits", "callAfter", "callsMost"].includes(event.data?.name)) return;
  for (const { person } of hub.store.all(`SELECT DISTINCT j.value AS person FROM notice n,json_each(n.[to]) j
    WHERE n.era IS NULL AND n.state='open'`)) planBell(hub, person);
}

function channels(hub, person, urgent) {
  const rows = hub.store.all("SELECT end,calls,push IS NOT NULL AS push FROM bell WHERE person=?", person);
  return rows.filter(d => (d.calls === "all" || urgent && d.calls === "urgent") &&
    (d.push || person === "user" && d.end === localHubId(hub)));
}

function recordCall(hub, n, person, at, escalate = false) {
  if (n.hub !== localHubId(hub)) {
    hub.emit("human.rang", { ref: "notice/" + n.id, zone: n.zone, by: "hub",
      data: { id: n.id, rev: n.rev, person, at, escalate } });
  } else if (!escalate) {
    if (n.called == null) hub.tables.notice.set(n.id, { called: at });
  } else {
    const ownerOnly = getNoticeType(hub, n.type, n.v).take("to")?.includes("own");
    const deputy = activeDeputy(hub, person, n.form, { zone: n.zone, ownerOnly, requiredRight: n.form === "allow" ? "lead" : "work" });
    if (!deputy || n.to.includes(deputy)) return;
    hub.tables.notice.set(n.id, { to: [...n.to, deputy], rev: n.rev + 1, answers: [], changed: at });
    planBell(hub, deputy);
  }
}

export const rang = {
  at: () => "each",
  run(hub, { origin, data: { id, rev, person, at, escalate } }) {
    const row = hub.tables.notice.get(id);
    if (row?.hub === localHubId(hub) && row.rev === rev && row.to.includes(person) && origin === hub.live.helm?.lead())
      recordCall(hub, row, person, at, escalate);
  }
};

function debit(hub, person, { now, callId = randomUUID(), forceUrgent = false }) {
  const plan = nextCallFor(hub, person, now);
  const urgent = forceUrgent || plan.urgent;
  if (!urgent) {
    if (!hasCallAuthority(hub)) return { called: false, reason: "no-lead-authority" };
    if (!plan.units.length) return { called: false, reason: "nothing-blocked" };
    if (plan.capped || plan.callAt > now) return { called: false, reason: plan.capped ? "daily-cap" : "not-due", nextAt: plan.callAt };
    const active = hub.tables.bell_state.get(person)?.page_active_at;
    if (active != null && now - active < 2 * MINUTE) return { called: false, reason: "active-page", fallbackAt: now + MINUTE };
  }
  if (!plan.notices.length) return { called: false, reason: "no-notices" };
  const devices = channels(hub, person, urgent);
  if (!devices.length) return { called: false, reason: "no-device" };
  if (hub.tables.bell_log.get(callId)) return { called: false, duplicate: true, callId };
  const day = localDay(now, habitsOf(hub, person).timezone), noticeIds = plan.notices.map(n => n.id);
  const wake = urgent ? now + Math.min(hub.setting("alarmAfter"), 30) * MINUTE : null;
  hub.tables.bell_log.add({ call_id: callId, person, local_day: day, urgent, at: now, notice_ids: noticeIds, wake });
  hub.store.run(`INSERT INTO bell_state(person,last_call,ordinary_since_look) VALUES(?,?,?)
    ON CONFLICT(person) DO UPDATE SET last_call=excluded.last_call,
      ordinary_since_look=ordinary_since_look+excluded.ordinary_since_look`, person, now, Number(!urgent));
  for (const n of plan.notices) {
    recordCall(hub, n, person, now);
    if (urgent) hub.store.run("INSERT OR REPLACE INTO bell_urgent(person,notice,rev) VALUES(?,?,?)", person, n.id, n.rev);
  }
  hub.count("human.called", 1, { zone: plan.notices[0]?.zone ?? undefined });
  hub.emit("notice.called", { ref: "person/" + person, by: "hub",
    data: { person, callId, localDay: day, n: noticeIds.length, urgent } });
  return { called: true, callId, urgent, localDay: day, noticeIds, devices };
}

function queue(hub, id, end, alarm = false) {
  hub.order("human.push", { key: JSON.stringify([id,end,alarm]), data: { id, end } });
}

export function ring(hub, { person }) {
  const now = hub.now();
  const call = debit(hub, person, { now });
  if (call.called) {
    for (const { end } of call.devices) queue(hub, call.callId, end);
    planBell(hub, person);
  } else hub.tables.bell_state.set(person, { wake: call.fallbackAt ?? call.nextAt ?? null });
}

async function deliver(hub, id, end, { pushFn = sendWebPush, localFn = sendLocalNotice, vapid } = {}) {
  const call = hub.tables.bell_log.get(id);
  if (!call || call.acked != null) return;
  const { person, urgent, notice_ids: ids } = call;
  const dev = hub.store.get("SELECT calls,words,push FROM bell WHERE person=? AND end=?", person, end);
  if (!dev || dev.calls === "none" || !urgent && dev.calls === "urgent") return;
  const registered = hub.tables.device.get(end);
  if (registered && (registered.state !== "open" || registered.person !== person ||
      registered.until != null && registered.until <= hub.now())) return;
  const notices = eligible(hub, person, hub.now(), ids);
  if (!notices.length) return;
  const count = notices.length, habits = habitsOf(hub, person);
  const isolated = notices.some(n => chain(n.zone).some(z => hub.tables.zone.get(z)?.isolated));
  const title = habits.language === "zh" ? `有 ${count} 件事等你处理` :
    count === 1 ? "1 thing waits for you" : `${count} things wait for you`;
  const first = dev.words && !isolated ? notices[0] : undefined; // a page that was called opens at the one whose title it showed
  const payload = { title, body: first?.title ?? "", ...(first && { notice: "N" + first.id }), count, tag: "swarm" };
  if (dev.push) {
    const result = await pushFn(JSON.parse(dev.push), { ...payload, callId: id, urgent: !!urgent },
      { vapid: vapid ?? signingKeys.get(hub.reads), topic: "swarm", urgent: !!urgent });
    if (result.dead) hub.store.run("UPDATE bell SET push=NULL WHERE person=? AND end=? AND push=?", person, end, dev.push);
    return { end, channel: "push", ...result };
  }
  if (person === "user" && end === localHubId(hub)) return { end, channel: "local", ...await localFn(payload) };
}

export const pushJob = {
  died: "leave", tries: [1,10], limit: 15000,
  async run(hub, { data: { id, end } }) {
    const result = await deliver(hub, id, end);
    if (result?.ok === false && !result.dead) {
      throw Object.assign(Error("the notification was refused"), { noEffect: true });
    }
  }
};

export async function dispatchCall(hub, person, opts = {}) {
  const result = hub.tx(() => debit(hub, person, { now: hub.now(), ...opts }));
  if (!result.called) return result;
  const { devices, ...call } = result, deliveries = [];
  for (const { end } of devices) {
    const delivered = await deliver(hub, call.callId, end, opts);
    if (delivered) deliveries.push(delivered);
  }
  const deadDevices = deliveries.filter(d => d.dead).map(d => d.end);
  return { ...call, deliveries, deadDevices, ...(deadDevices.length && { deadMessage: "your phone no longer takes calls" }) };
}

export function escalate(hub, row) {
  const { call_id: id, person, at } = row, now = hub.now();
  const notices = eligible(hub, person, now, row.notice_ids);
  const alarm = at + hub.setting("alarmAfter") * MINUTE, deputyAt = at + 30 * MINUTE;
  const patch = { wake: null };
  if (notices.length && row.acked == null) {
    if (!row.alarm_sent && now >= alarm) {
      for (const { end } of channels(hub, person, true)) queue(hub, id, end, true);
      const to = hub.setting("alarmTo");
      if (to) post(hub, { from: { name: "hub", role: "hub" }, to: [to], kind: "notice",
        text: "Swarm: an urgent notice is waiting for your attention." });
      patch.alarm_sent = now;
    }
    if (!row.escalated && now >= deputyAt) {
      for (const n of notices) recordCall(hub, n, person, now, true);
      patch.escalated = now;
    }
    patch.wake = [alarm,deputyAt].filter(t => t > now).sort((a,b) => a-b)[0] ?? null;
  }
  hub.tables.bell_log.set(id, patch);
}
