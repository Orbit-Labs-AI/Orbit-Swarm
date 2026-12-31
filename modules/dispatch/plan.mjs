import { access, allows } from "../../core/rights.mjs";
import { localParts } from "../../core/clock.mjs";
import { localZone } from "../zone.mjs";
import { forecast as replay } from "./forecast.mjs";
import { learn } from "./aim.mjs";
import { sayReason } from "./who.mjs";

export function past(hub) {
  return hub.store.all(`SELECT t.kind,t.class,t.zone,t.size,t.number,s.model,
    (SELECT sum(cost) FROM usage WHERE task=t.id AND session=t.owner) AS dollars,
    (SELECT sum(input+output) FROM usage WHERE task=t.id AND session=t.owner) AS tokens,(t.finished-t.started)/3600000.0 AS hours,
    t.tries=0 AND coalesce(json_extract(t.spec, '$.verdict.passed'),1) AS first, t.finished AS at
    FROM task t JOIN session s ON s.name=t.owner
    WHERE t.finished>t.started AND t.state='done'
    ORDER BY t.finished DESC LIMIT 2000`).reverse();
}

export function history(hub) {
  const rows = past(hub), byClass = Map.groupBy(rows, r => r.class);
  const learned = new Map();
  const forTask = t => {
    if (!learned.has(t.class)) learned.set(t.class, learn(byClass.get(t.class) ?? []));
    return learned.get(t.class);
  };
  const alarms = [];
  for (const cls of byClass.keys()) {
    for (const alarm of forTask({ class: cls }).alarms) alarms.push({ ...alarm, class: cls ?? null });
  }
  return { duration: t => forTask(t).duration(t), estimate: (t, o, p) => forTask(t).estimate(t, o, p), alarms };
}

export function forecast(hub, plan) {
  return replay({ past: past(hub), now: hub.now(), places: hub.setting("most"), dollar: hub.setting("dollar"), ...plan });
}

export function usual(hub, query) {
  const rows = past(hub).filter(r => (!query.model || r.model === query.model) &&
    (!query.class || r.class === query.class) && (!query.size || r.size === query.size) && (!query.type || r.kind === query.type));
  const median = key => {
    const values = rows.map(r => r[key]).filter(Number.isFinite).sort((a, b) => a - b);
    return values[values.length >> 1];
  };
  return { hours: median("hours") ?? learn([]).duration(query), dollars: median("dollars"),
    tokens: median("tokens"), n: rows.length };
}

function recipientsOf(hub, task) {
  const submitter = task.person || "user";
  if (task.private || task.spec?.private) return [submitter];
  const to = [];
  if (hub.owner) to.push("user");
  for (const p of hub.tables.person?.all("WHERE state='open'") ?? []) {
    if (p.until != null && p.until <= hub.now()) continue;
    if (allows(access(hub, { name: p.id, person: p.id }), "lead", task.zone)) to.push(p.id);
  }
  if (!to.includes(submitter)) to.push(submitter);
  return to;
}

function todayOf(hub) {
  const { year, month, day } = localParts(hub.now(), hub.setting("tz"));
  return [year, String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
}

function boardRecipients(hub, task) {
  const submitter = task.person || "user";
  if (task.private || task.spec?.private) return [submitter];
  const to = [];
  if (hub.owner) to.push("user");
  if (!to.includes(submitter)) to.push(submitter);
  return to;
}

function waitingSummary(tasks, zh) {
  const sorted = tasks.toSorted((a, b) => a.number - b.number);
  const first = sorted.slice(0, 3).map(t => "T" + t.number).join(", ");
  const more = sorted.length - 3;
  if (zh) return more > 0 ? `${first} 等 ${sorted.length} 项任务正在等待。` : `${first} 正在等待。`;
  return more > 0 ? `${first} and ${more} more wait.` : sorted.length === 1 ? `${first} waits.` : `${first} wait.`;
}

const MAX_SHARED_ABOUT = 100;

function blockSpec(hub, task, failure, recipCache) {
  if (!failure) return null;
  const person = task.person || "user", priv = Boolean(task.private || task.spec?.private);
  const isStranded = Boolean(failure.for === "away" && failure.machine && hub.tables.resource.get(failure.machine)?.state === "away");
  if (failure.for === "price") {
    const model = failure.model || "any";
    const key = priv ? `dispatch:price:${person}:${model}:priv:${task.id}` : `dispatch:price:${person}:${model}`;
    return { key, kind: "price", person, priv, model: failure.model ?? null, failure, to: boardRecipients(hub, task) };
  }
  if (failure.for === "day") {
    const key = priv ? `dispatch:day:${person}:priv:${task.id}` : `dispatch:day:${person}`;
    return { key, kind: "day", person, priv, failure, to: boardRecipients(hub, task) };
  }
  if (isStranded) {
    const key = priv ? `dispatch:away:${failure.machine}:priv:${task.id}` : `dispatch:away:${failure.machine}`;
    const rKey = (priv ? "1" : "0") + "\0" + (task.zone ?? "") + "\0" + person;
    let to = recipCache?.get(rKey);
    if (!to) { to = recipientsOf(hub, task); recipCache?.set(rKey, to); }
    return { key, kind: "away", person, priv, machine: failure.machine, failure, to };
  }
  if (failure.lasting) {
    if (failure.for === "signin") {
      const key = priv ? `dispatch:signin:${person}:priv:${task.id}` : `dispatch:signin:${person}`;
      return { key, kind: "signin", person, priv, failure, to: boardRecipients(hub, task) };
    }
    const key = priv ? `dispatch:impossible:${task.id}`
      : `dispatch:impossible:${task.zone || "global"}:${person}:${failure.for}:${failure.say}`;
    const rKey = (priv ? "1" : "0") + "\0" + (task.zone ?? "") + "\0" + person;
    let to = recipCache?.get(rKey);
    if (!to) { to = recipientsOf(hub, task); recipCache?.set(rKey, to); }
    return { key, kind: "impossible", person, priv, failure, to };
  }
  return null;
}

function noticeCopy(hub, group) {
  const zh = hub.setting("userLanguage") === "zh";
  const wait = waitingSummary(group.tasks, zh);
  const { failure } = group;
  if (group.kind === "price") {
    const model = group.model;
    const day = todayOf(hub);
    const cmd = `swarm price set ${model ?? "<model>"} --input 1 --read 0.1 --write 1 --output 2 --since ${day}`;
    const title = zh
      ? (model ? `工作已暂停：模型 ${model} 缺少单价` : "工作已暂停：先前用量缺少单价")
      : (model ? `Work paused: set a price for ${model}` : "Work paused: earlier usage is unpriced");
    const why = zh
      ? `已启用每日预算，但${model ? `模型 ${model}` : "先前用量"}没有单价记录。${wait}请运行 ${cmd} 设置单价。`
      : `${failure.say} ${wait} Run: ${cmd}`;
    return { title, why, detail: why };
  }
  if (group.kind === "day") {
    const raiseCmd = failure.personal ? "swarm member budget '$40'" : "swarm set dayBudget '$40'";
    const zeroRaiseCmd = failure.personal ? "swarm member budget '$20'" : "swarm set dayBudget '$20'";
    const clearCmd = failure.personal ? "swarm member budget --off" : "swarm set dayBudget";
    const title = zh
      ? (failure.zero ? "工作已暂停：每日预算为 0" : "工作已暂停：今日预算已用完")
      : (failure.zero ? "Work paused: day budget is 0" : "Work paused: day budget is used up");
    const why = zh
      ? (failure.zero
        ? `每日预算上限为 0，任务无法开始。${wait}请运行 ${zeroRaiseCmd} 提高上限，或运行 ${clearCmd} 取消每日上限。`
        : `今日预算已用完，任务会等到次日零点恢复。${wait}如需继续，请运行 ${raiseCmd} 提高上限。`)
      : (failure.zero
        ? `${failure.say}. ${wait}`
        : `${failure.say}. ${wait} Raise it with ${raiseCmd} or wait until midnight.`);
    return { title, why, detail: why };
  }
  if (group.kind === "away") {
    const title = zh ? `工作已暂停：${group.machine} 已离线` : `Work paused: ${group.machine} is offline`;
    const why = zh ? `${group.machine} 当前离线。${wait}待机器恢复在线后工作会自动继续。` : `${failure.say}. ${wait}`;
    return { title, why, detail: why };
  }
  if (group.kind === "signin") {
    const other = group.person && group.person !== "user" ? group.person : null;
    const title = zh
      ? (other ? `工作已暂停：${other} 尚未登录任何 Agent 程序` : "工作已暂停：尚未登录任何 Agent 程序")
      : (other ? `Work paused: no agent program is signed in for ${other}` : "Work paused: no agent program is signed in");
    const why = zh
      ? (other
        ? `${other} 尚未连接可用的 Agent 程序。${wait}请由 ${other} 运行 swarm connect 登录并试用。`
        : `尚未连接可用的 Agent 程序。${wait}请运行 swarm connect 登录并试用。`)
      : `${failure.say} ${wait}`;
    return { title, why, detail: why };
  }
  const single = group.tasks.length === 1;
  const reasonText = sayReason(failure, zh ? "zh" : "en");
  const title = single
    ? (zh ? `T${group.tasks[0].number} 无法开始：${reasonText}` : `T${group.tasks[0].number} cannot run: ${reasonText}`)
    : (zh ? `${group.tasks.length} 项任务无法开始：${reasonText}` : `${group.tasks.length} tasks cannot run: ${reasonText}`);
  const why = zh ? `${reasonText}。${wait}` : `${reasonText}. ${wait}`;
  return { title, why, detail: why };
}

const ownNotice = (hub, row) => Boolean(row) && (!hub.ledger || hub.ledger.owns("notice", row));

export function clearExplain(hub, id, why = "task closed") {
  hub.live.impossible?.delete(id);
  hub.live.stranded?.delete(id);
  hub.modules.human?.settle?.(hub, "impossible/" + id, why);
  hub.modules.human?.settle?.(hub, "away/" + id, why);
  hub.modules.human?.settle?.(hub, "dispatch:impossible:" + id, why);
  if (!hub.tables.notice || !hub.modules.human?.settle) return;
  const here = hub.ledger?.id ?? "here", ref = "task/" + id;
  for (const n of hub.tables.notice.all("WHERE hub=? AND source LIKE 'dispatch:%' AND era IS NULL AND state IN ('below','open','back')", here)) {
    if (!ownNotice(hub, n) || !Array.isArray(n.about) || !n.about.includes(ref)) continue;
    const rest = n.about.filter(x => x !== ref);
    if (!rest.length) hub.modules.human.settle(hub, n.source, why);
    else hub.tables.notice.set(n.id, { about: rest, changed: hub.now() });
  }
}

export function explain(hub, task, failure, { notify = true } = {}) {
  const impossible = hub.live.impossible ??= new Set();
  const isImpossible = Boolean(failure?.lasting);
  if (impossible.has(task.id) !== isImpossible) {
    if (isImpossible) impossible.add(task.id);
    else impossible.delete(task.id);
    hub.emit(isImpossible ? "dispatch.impossible" : "dispatch.possible", {
      ref: "task/" + task.id, by: "hub", zone: task.zone, level: isImpossible ? 1 : 0,
      data: { for: failure?.for, say: failure?.say }
    });
  }
  if (notify) {
    const spec = blockSpec(hub, task, failure);
    if (spec) syncBlockNotices(hub, [{ task, failure }], { scoped: false });
  }
  hub.modules.task.waits(hub, task, failure);
}

/** Synchronize one For you notice per shared blocking cause (never one per task), settling causes that cleared. */
export function syncBlockNotices(hub, entries = [], { scoped = true } = {}) {
  if (!hub.modules.human?.raise || !hub.tables.notice) return;
  const here = hub.ledger?.id ?? "here";
  const groups = new Map(), recipCache = new Map();
  for (const { task, failure } of entries) {
    const spec = blockSpec(hub, task, failure, recipCache);
    if (!spec) continue;
    let group = groups.get(spec.key);
    if (!group) {
      group = { ...spec, tasks: [], zones: new Set(), to: new Set() };
      groups.set(spec.key, group);
    }
    group.tasks.push(task);
    if (task.zone) group.zones.add(task.zone);
    for (const who of spec.to) group.to.add(who);
  }
  for (const [key, group] of groups) {
    const about = group.tasks.length <= MAX_SHARED_ABOUT
      ? group.tasks.map(t => "task/" + t.id)
      : group.tasks.toSorted((a, b) => a.number - b.number).slice(0, MAX_SHARED_ABOUT).map(t => "task/" + t.id);
    const { title, why, detail } = noticeCopy(hub, group);
    const existing = hub.tables.notice.first(
      "WHERE hub=? AND cause=? AND era IS NULL AND state IN ('below','open','back')", here, key
    );
    if (existing) {
      if (!ownNotice(hub, existing)) continue;
      const mergedAbout = [...new Set([...(existing.about ?? []), ...about])].slice(0, MAX_SHARED_ABOUT);
      const aboutChanged = mergedAbout.length !== (existing.about?.length ?? 0) ||
        mergedAbout.some((v, i) => v !== existing.about[i]);
      if (existing.title !== title || existing.why !== why || aboutChanged) {
        hub.tables.notice.set(existing.id, { title, why, detail, about: mergedAbout, changed: hub.now() });
      }
      continue;
    }
    const zone = group.zones.size === 1 ? [...group.zones][0] : null;
    hub.modules.human.raise(hub, {
      type: "news", source: key, cause: key, zone,
      to: [...group.to], orderer: group.person,
      requiredRight: "see", about, title, why, detail
    });
  }
  if (!scoped) return;
  for (const n of hub.tables.notice.all("WHERE hub=? AND source LIKE 'dispatch:%' AND era IS NULL AND state IN ('below','open','back')", here)) {
    if (!ownNotice(hub, n) || groups.has(n.cause)) continue;
    if (n.zone && !localZone(hub, n.zone)) continue;
    hub.modules.human.settle(hub, n.cause, "work can run again");
  }
}
