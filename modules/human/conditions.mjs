import { may } from "../../core/rights.mjs";
import { zoneOfScope } from "./halt-scope.mjs";
import { isDeepStrictEqual } from "node:util";
import { localHubId } from "./standing.mjs";
import { fail, getNoticeType } from "./types.mjs";
import { canPersonAct } from "./who.mjs";
import { pin } from "../task/sheet.mjs";
import { readRow, showNotice } from "./notice.mjs";
import { applySourceAction } from "./notice-actions.mjs";

export function followsSentence(n, a) {
  const parts = [];
  if (a.how === "yours") {
    parts.push("You decide within the question and write one line explaining your choice.");
  } else {
    const opt = (n.body?.options ?? []).find(o => o.key === a.choice);
    if (opt) parts.push(opt.text);
    else if (a.choice) parts.push(a.choice);
    if (a.text) parts.push(a.text);
  }
  return `n${n.id}: Follows N${n.id}: ${parts.join("; ") || "settled"}`;
}

function recordDecisionEntry(hub, n, a) {
  const opts = n.body?.options ?? [];
  const chosenOpt = opts.find(o => o.key === a.choice);
  const summary = [chosenOpt?.text ?? a.choice, a.text].filter(Boolean).join(" — ");
  const body = `decided: N${n.id}\nquestion: ${n.title}\nanswer: ${summary}\nby: ${a.by}\n`;
  const title = hub.setting("userLanguage") === "zh" ? `决定 N${n.id}：${n.title}` : `Decision N${n.id}: ${n.title}`;
  const row = hub.modules.context.keep(hub, { kind: "decision", zone: n.zone, title,
    text: body, place: (n.zone ?? "swarm") + ":/decisions/N" + n.id + ".md" }, a.by);
  return row.id;
}

export const writer = (hub, zone) => hub.ledger ? hub.ledger.writer("task", { zone }) : localHubId(hub);

export function noticeHome(hub, { id, ids }, caller) {
  if (ids) {
    const homes = new Set(ids.map(id => noticeHome(hub, { id }, caller)));
    if (homes.size > 1) throw fail("usage", "Mark notices from one machine at a time.");
    return [...homes][0];
  }
  const n = readRow(hub, id);
  if (!n || caller.trust && !showNotice(hub, id, caller)) return localHubId(hub);
  if (!caller.intent?.carry) return n.hub;
  const effect = n.did?.pending?.find(p => p.key === caller.intent.carry);
  if (!effect) throw fail("state", "The decision has no such pending action.");
  return writer(hub, effect.zone);
}

export function workHome(hub, args, caller) {
  if (args.update) return noticeHome(hub, { id: args.update }, caller);
  const ref = args.request ?? args.task ?? args.for?.[0];
  const zone = ref ? hub.modules.task.resolve(hub, ref).zone : args.zone;
  if (zone && caller.trust && !may(hub, caller, "see", zone)) return localHubId(hub);
  return writer(hub, zone ?? null);
}

export function haltHome(hub, args, caller) {
  if (!args.off || !args.id) return localHubId(hub);
  const row = hub.tables.halt.get(args.id);
  if (!row || caller.trust && !may(hub, caller, "see", zoneOfScope(hub, row.scope) ?? "*")) return localHubId(hub);
  return row.hub;
}

export const withdrawn = {
  at: () => "each",
  run(hub, { origin, ref }) {
    const n = hub.tables.notice.get(Number(ref.slice(7)));
    if (n?.state === "gone" && n.hub === origin && origin !== localHubId(hub)) hub.modules.task.wake(hub, "N" + n.id);
  }
};

function apply(hub, n, a, task, action, caller) {
  if (action === "source") {
    const res = applySourceAction(hub, n, a, getNoticeType(hub, n.type, n.v), caller);
    return { action: res.action, ...(res.fixes ? { fixes: res.fixes } : {}) };
  }
  if (action === "fix") {
    const sentence = followsSentence(n, a);
    const sheet = hub.modules.check
      ? pin(hub, { kind: "fix", zone: task.zone, spec: {} }, [sentence.replace(/\s+/g, " ")], caller ?? { name: a.by })
      : undefined;
    const fix = hub.modules.task.add(hub, {
      kind: "fix",
      title: `Follow correction N${n.id} on ${task.title}`.slice(0, 88),
      why: sentence,
      zone: task.zone,
      parent: task.parent,
      state: "ready",
      spec: { done: [sentence], ...(sheet && { sheet }), correctsNotice: n.id, revertsTask: task.id }
    }, a.by);
    return { fix: fix.id };
  }
  if (action === "reopen") {
    if (task.state === "done") hub.modules.task.move(hub, task.id, "doing", a.by, { text: `Acceptance of N${n.id} corrected` });
    hub.store.run("UPDATE point SET accepted = NULL WHERE request = ?", task.id);
    return { reopened: task.id };
  }
  if (!task) return { entry: "A" + recordDecisionEntry(hub, n, a) };
  hub.modules.task.appendCondition(hub, task.number, followsSentence(n, a), a.by);
  hub.modules.task.wake(hub, "N" + n.id, task.id);
  return task.state === "waiting" && hub.tables.task.get(task.id).state === "ready" ? { ready: task.id } : {};
}

export function deliver(hub, n, a, ordinal, did, task, action) {
  did.pending ??= [];
  did.carried ??= [];
  did.ready ??= [];
  const zone = task ? task.zone : n.zone;
  const to = writer(hub, zone);
  if (to === localHubId(hub)) {
    const result = apply(hub, n, a, task, action);
    if (result.ready) did.ready.push(result.ready);
    if (result.entry) did.entry = result.entry;
    return result;
  }
  const key = JSON.stringify(["notice", n.id, ordinal, to, task?.id ?? null, ...(action ? [action] : [])]);
  did.pending.push({ key, to, zone, ordinal, ...(action && { action }), ...(task && { task: task.id, changed: task.changed, owner: task.owner, epoch: task.epoch }) });
  hub.order("human.carry", { key, by: a.by, data: { id: n.id, key } });
  return { pending: key, to };
}

export function receive(hub, id, caller) {
  const n = readRow(hub, id);
  const item = n.did?.pending.find(p => p.key === caller.intent.carry);
  const a = item && n.answers[item.ordinal - 1];
  if (!a || n.state !== "settled" || n.hub !== caller.viaHub || caller.name !== a.by || item.ordinal !== n.answers.length ||
      !canPersonAct(hub, a.by, { zone: item.zone })) throw fail("right", "This decision no longer authorizes the change.");
  const task = item.task && hub.tables.task.get(item.task);
  const stale = item.action === "fix"
    ? (!task || task.era || task.zone !== item.zone)
    : (!task || task.era || task.zone !== item.zone || task.changed !== item.changed || task.owner !== item.owner ||
      !isDeepStrictEqual(task.epoch, item.epoch) || (!a.instead && !item.action && !hub.store.value("SELECT 1 FROM edge WHERE task=? AND needs=? AND state='valid'", item.task, "N" + n.id)));
  if (item.task && stale)
    throw fail("state", "The waiting task changed. Check it before applying this answer.");
  const result = apply(hub, n, a, task, item.action, caller);
  hub.emit("human.carried", { ref: "notice/" + n.id, by: a.by, zone: item.zone, data: { id: n.id, key: item.key, ...result } });
  return result;
}

function acknowledge(hub, { id, key, ready, entry, fix, reopened }, origin, error) {
  const n = hub.tables.notice.get(id);
  const item = n?.did?.pending.find(p => p.key === key);
  if (!item || n.hub !== localHubId(hub) || origin && origin !== writer(hub, item.zone)) return;
  const did = n.did;
  did.pending = did.pending.filter(p => p.key !== key);
  if (error) (did.failed ??= []).push({ key, to: item.to, why: error.message });
  else {
    did.carried.push({ key, to: item.to, at: hub.now(), ...(fix && { fix }), ...(reopened && { reopened }) });
    if (ready) (did.ready ??= []).push(ready);
    if (entry) did.entry = entry;
    if (fix && did.correction) (did.correction.fixes ??= []).push(fix);
  }
  hub.tables.notice.set(id, { did });
  hub.touch("notice/" + id);
}

export const carried = { at: () => "each", run(hub, { origin, data }) { acknowledge(hub, data, origin); } };

export const carry = {
  died: "repeat",
  run(hub, { data: { id, key } }) {
    const n = hub.tables.notice.get(id);
    const item = n.did.pending.find(p => p.key === key);
    if (!item) return;
    const { by: name, end } = n.answers[item.ordinal - 1];
    const intent = { carry: key };
    return hub.ledger.calls.send(item.to, { ...hub.peer.own.generation, seen: hub.ledger.vector(), who: name,
      caller: { name, person: name, role: name === "user" ? "user" : "member", intent },
      device: end && end !== "terminal" ? end : localHubId(hub), key, base: intent, verb: "settle", args: { args: { id: "N" + id } } });
  },
  done(hub, { data }, result) { if (result?.data) acknowledge(hub, { ...data, ...result.data }); },
  failed(hub, { data }, error) { acknowledge(hub, data, null, error); }
};
