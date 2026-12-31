import { assertHumanProof } from "./proof.mjs";
import { pointsOf } from "./progress.mjs";
import { syncRequestReview } from "./order.mjs";
import { raiseNotice } from "./raise.mjs";
import { expireNotices, expireOne, readRow, save } from "./notice.mjs";
import { fail, getNoticeType } from "./types.mjs";
import { endStanding, localHubId } from "./standing.mjs";
import { noticeHome } from "./conditions.mjs";

function ask(hub, event) {
  const { kind, ref, data } = event;
  const task = hub.tables.task.get(ref.slice(5));
  if (!task || task.era || ["done", "dropped"].includes(task.state)) return;
  if (kind === "task.held" && (data.from !== "verify" || task.spec?.closed !== task.round)) return;
  const { id, zone } = task, zh = hub.setting("userLanguage") === "zh";
  const request = task.request && hub.tables.task.get(task.request);
  const orderer = task.spec?.orderer ?? request?.spec?.orderer ?? task.person;
  const common = { zone, orderer, about: [ref], eventSeq: event.seq };
  if (kind === "plan.loaded") {
    const source = "plan/" + id;
    if (event.seq != null && hub.tables.notice.first(
      "WHERE hub=? AND source=? AND era IS NULL AND state IN ('below','open','back') AND json_extract(body,'$.eventSeq')=?",
      localHubId(hub), source, event.seq
    )) return;
    expireNotices(hub, source, "The plan changed.");
    const pinnedPoints = pointsOf(hub, id).filter(p => p.mark && p.agreed == null);
    if (!task.spec?.look && !pinnedPoints.length) return;
    const parts = hub.tables.task.all("WHERE request=? AND era IS NULL ORDER BY number LIMIT 100", id);
    const pendingZones = task.spec?.pendingZones ?? [];
    const openedZones = Array.isArray(data?.zones) ? data.zones : [];
    const zoneLine = pendingZones.length
      ? (zh ? "批准后将新建分区：" : "Zones to open on approval: ") + pendingZones.map(z => z.title ? `${z.id} (${z.title})` : z.id).join(", ")
      : openedZones.length
        ? (zh ? "已新建分区：" : "Zones opened: ") + openedZones.join(", ")
        : "";
    const detail = [zoneLine, ...parts.map(p => "T" + p.number + " " + p.title)].filter(Boolean).join("\n");
    const options = [
      { key: "agree", text: zh ? "同意计划" : "Approve the plan", then: zh ? "开始安排工作。" : "Start the planned work." },
      { key: "change", text: zh ? "修改计划" : "Request changes", then: zh ? "请计划员修订。" : "Ask the planner to revise it." }
    ];
    raiseNotice(hub, { ...common, type: "plan", by: event.by, source, data: { request: id }, pinnedPoints, detail, options });
  } else if ((kind === "task.stuck" || kind === "task.held") && task.state === "held") {
    raiseNotice(hub, { ...common, type: "stuck", source: "stuck/" + id, data: { task: id, reason: data.how ?? data.what } });
  } else if (kind === "task.spent") {
    const estimate = data.estimate > 0 ? data.estimate : undefined;
    if (data.stage !== "full") {
      const pct = Math.round((data.share ?? 0) * 100);
      const title = data.stage === "forecast"
        ? (zh ? `${task.title} 预计将超出预算` : `${task.title} is projected to exceed its budget`)
        : (zh ? `${task.title} 已用 ${pct}% 预算` : `${task.title} reached ${pct}% of its budget`);
      const why = zh ? "预算接近上限，工作照常继续。" : "Spending is approaching the limit; work continues.";
      const parts = [];
      if (data.limit?.cost != null) parts.push(`$${Number(data.cost ?? 0).toFixed(2)} / $${data.limit.cost}`);
      if (data.limit?.tokens != null) parts.push(`${data.tokens ?? 0} / ${data.limit.tokens} ${zh ? "Token" : "tokens"}`);
      if (data.limit?.hours != null) parts.push(`${Number(data.hours ?? 0).toFixed(2)} / ${data.limit.hours} ${zh ? "小时" : "h"}`);
      const detail = (parts.length ? (zh ? "当前用量：" : "Current usage: ") + parts.join(zh ? "，" : ", ") + (zh ? "。" : ".") : "")
        + (estimate ? (zh ? `预计还需 $${estimate.toFixed(2)}。` : ` Estimated remaining: $${estimate.toFixed(2)}.`) : "");
      raiseNotice(hub, { ...common, type: "news", source: "spend-near/" + id, title, why, detail: detail || why, data: { file: "task/" + id } });
      return;
    }
    expireNotices(hub, "spend-near/" + id, "Budget limit reached.");
    const detail = estimate ? (zh ? "预计还需要 $" : "Estimated additional cost: $") + estimate
      : (zh ? "如需追加美元预算，请在 more 后写明金额。" : "To add a dollar budget, give the amount after more.");
    raiseNotice(hub, { ...common, type: "spend", source: "spend/" + id, detail, data: { task: id, spent: data.cost, estimate } });
  }
}

function memberChanged(hub, { data }) {
  if (!data?.who) return;
  for (const n of hub.tables.notice.all(
    "WHERE hub=? AND type='access' AND source=? AND era IS NULL AND state IN ('below','open','back')",
    localHubId(hub), "person/" + data.who
  )) {
    const cur = n.zone ? hub.store.get("SELECT level FROM granted WHERE person=? AND zone=?", data.who, n.zone) : null;
    if (!cur || cur.level >= (n.data?.level ?? Infinity)) expireOne(hub, n, "settled itself");
  }
}

function device(hub, { kind, data, by, zone, seq }) {
  const { end } = data;
  if (kind === "member.cut" && !end && !data.invitation) {
    endStanding(hub, data.who, by);
    expireNotices(hub, "person/" + data.who, "member cut");
    for (const n of hub.tables.notice.all(
      "WHERE hub=? AND type='device' AND state IN ('below','open','back') AND era IS NULL AND source LIKE ?",
      localHubId(hub), "device/" + data.who + ".%"
    )) {
      save(hub, n, { state: "settled", settled: hub.now(), queued: null, how: "device", did: { action: "member.cut" } });
      hub.emit("notice.settled", { ref: "notice/" + n.id, by, zone: n.zone, data: { type: n.type, to: n.to, action: "member.cut", how: "device", by } });
    }
  }
  if (!end) return;
  const source = "device/" + end;
  if (kind === "member.waits") {
    if (hub.ledger && hub.live.helm.lead() !== localHubId(hub)) return;
    const row = hub.tables.device.get(end);
    if (row?.state !== "waits" || row.until <= hub.now()) return;
    raiseNotice(hub, { type: "device", source, data: { end, name: data.who }, owner: by, zone, due: row.until, eventSeq: seq });
    return;
  }
  const n = hub.tables.notice.first("WHERE hub=? AND source=? AND state='open'", localHubId(hub), source);
  if (!n) return;
  const action = kind === "member.joined" ? "member.allow" : "member.cut";
  save(hub, n, { state: "settled", settled: hub.now(), queued: null, how: "device", did: { action } });
  hub.emit("notice.settled", { ref: "notice/" + n.id, by, zone, data: { action, how: "device", by } });
}

export function pendingPart(hub, n) {
  if (!n.source?.startsWith("kit/")) return;
  const session = hub.tables.session.get(n.source.slice(4));
  if (!session || session.ended || session.state === "closed") return;
  return hub.modules.context.of(hub, session).waits.find(w => w.name === n.data.name && w.digest === n.data.digest);
}

function kitChanged(hub, { data, seq }) {
  const session = hub.tables.session.get(data.session);
  if (!session || session.ended || session.kit !== data.digest) return;
  const source = "kit/" + session.name;
  if (seq != null && hub.tables.notice.first(
    "WHERE hub=? AND source=? AND era IS NULL AND state IN ('below','open','back') AND json_extract(body,'$.eventSeq')=?",
    localHubId(hub), source, seq
  )) return;
  expireNotices(hub, source, "The kit changed.");
  if (!data.waits.length) return;
  for (const { name, digest, from, secrets } of hub.modules.context.of(hub, session).waits) {
    if (secrets.length) continue;
    raiseNotice(hub, { type: "load", source, zone: session.zone, owner: session.person ?? "user",
      data: { name, digest, from }, detail: name + " · " + digest, eventSeq: seq });
  }
}

function requestOfEvent(hub, event) {
  if (event?.data?.request) return event.data.request;
  if (!event?.ref?.startsWith("task/")) return null;
  let cur = hub.tables.task.get(event.ref.slice(5));
  if (!cur) return null;
  if (cur.kind === "request") return cur.id;
  if (cur.request) return cur.request;
  for (let i = 0; i < 8 && cur?.parent; i++) {
    cur = hub.tables.task.get(cur.parent);
    if (cur?.kind === "request") return cur.id;
  }
  return null;
}

function syncReview(hub, event) {
  const reqId = requestOfEvent(hub, event);
  if (reqId) syncRequestReview(hub, reqId);
}

const withReview = fn => (hub, event) => { fn(hub, event); syncReview(hub, event); };
const enrollment = { at: () => "each", run: device };
export const sources = {
  "kit.changed": kitChanged,
  "kit.allowed"(hub, { data }) { expireNotices(hub, "load:" + data.digest, "The local kit decision changed."); },
  "task.held": withReview(ask), "task.stuck": ask, "task.spent": ask, "plan.loaded": withReview(ask),
  "task.done": syncReview, "task.dropped": syncReview, "task.changed": syncReview,
  "task.waiting": syncReview, "task.ready": syncReview, "task.doing": syncReview,
  "task.verify": syncReview, "task.landing": syncReview,
  "point.added": syncReview, "point.changed": syncReview, "point.dropped": syncReview,
  "point.reopened": syncReview, "point.marked": syncReview, "point.agreed": syncReview,
  "repo.reverted": syncReview,
  "member.waits": enrollment, "member.joined": enrollment, "member.cut": enrollment,
  "member.changed": { at: () => "each", run: memberChanged }
};

export function settlementHome(hub, args, caller) {
  return readRow(hub, args.id)?.type === "device" ? localHubId(hub) : noticeHome(hub, args, caller);
}

// The code goes only to admission. It must not enter notice answers, jobs, or the offline queue.
export async function admission(hub, { id, answer, rev }, caller) {
  const n = readRow(hub, id);
  if (n?.type !== "device") return;
  assertHumanProof(caller, getNoticeType(hub, n.type, n.v));
  if (caller.dry || n.state !== "open" || rev != null && n.rev !== rev || !n.to.includes(caller.person))
    throw fail("state", "Read the current device request before confirming it.");
  const who = n.data.end;
  const code = /^(?:yes\s+)?(\d{3} ?\d{3})$/.exec(answer?.trim())?.[1].replace(" ", "");
  if (!code && answer !== "no") throw fail("usage", "Enter the six digits on the other device or answer no.");
  const action = code ? "member.allow" : "member.cut";
  const result = await hub.do(action, { args: code ? { who, code } : { who, why: "Device refused" } }, caller);
  if (result.allowed === false) throw fail("state", "The code did not match. Check the other device.");
  return { id: n.id, state: "settled", did: { action }, say: code ? "The device joined." : "The device was refused." };
}
