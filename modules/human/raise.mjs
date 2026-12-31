import { taskOf } from "../task.mjs";
import { announce, announceRaised, currentNotice, isDueSoonAuto, nextWake, openNoticeOverload, save } from "./notice.mjs";
import { isStillCurrent } from "./notice-actions.mjs";
import { commitNotice } from "./answer.mjs";
import { pointsOf } from "./progress.mjs";
import { activeDeputy, evaluateStanding, localHubId, permissionDigest, shouldOfferStanding } from "./standing.mjs";
import { fail, getNoticeType, parseSpan, renderTemplate, validateNoticeData } from "./types.mjs";
import { QUESTIONS_PER_NOTICE, normalizeSpaces, normalizeSteps, replaceSessionNames, validateQuestion, worthPerson } from "./words.mjs";
import { checkAskQuota, eligibleRecipients, leaderAbove } from "./who.mjs";

const MINUTE = 60_000, DAY = 86_400_000;
const manual = (input, caller) => input.manual || !["hub","user"].includes(caller.role);

function defaultCause(type, data, { about, title, zone, source }) {
  const tmpl = type.take("cause");
  if (tmpl) {
    return renderTemplate(tmpl, {
      ...data,
      about: about?.[0] ?? source ?? zone ?? "general",
      title: normalizeSpaces(title ?? "").toLowerCase(),
      zone: zone ?? "global"
    }, { encode: true });
  }
  return `${type.id}:${encodeURIComponent(source ?? title ?? "item")}`;
}

function revise(hub, input, caller) {
  const n = currentNotice(hub, input.update, caller);
  if (!["below","open","back"].includes(n.state)) throw fail("state", "choose an open notice to update");
  if (n.by !== caller.name && !["lead","hub","user"].includes(caller.role)) {
    throw fail("right", "only whoever asked or a leader can update this notice");
  }
  if (n.queued || n.body?.undo?.length) throw fail("clash", "an answer is pending; wait or undo it");
  if (input.form && input.form !== n.form) throw fail("usage", "keep the kind of the original question");
  const patch = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
  const merged = { ...n.body, title: n.title, why: n.why, detail: n.detail, due: n.due, ...patch };
  const validated = manual(input, caller) ? validateQuestion(merged, {
    form: n.form, vote: n.body.vote, lang: hub.setting("userLanguage"), recipient: n.to[0], sessions: hub.tables.session
  }) : merged;
  const { title, why, detail } = validated, body = { ...n.body };
  for (const k of ["options","recommend","because","propose","silence","link","files","steps","parts"]) {
    if (validated[k] !== undefined) body[k] = k === "steps" ? normalizeSteps(validated[k]) : validated[k];
  }
  const now = hub.now();
  const due = input.due === undefined ? n.due
    : validated.due == null ? null
    : typeof input.due === "number" && input.due > now ? validated.due
    : now + parseSpan(validated.due);
  const urgent = input.urgent !== undefined ? (input.urgent ? String(input.urgent) : null)
    : n.urgent && n.urgent !== "due-1h" ? n.urgent
    : isDueSoonAuto({ form: n.form, due, body }, now) ? "due-1h" : null;
  const data = getNoticeType(hub, n.type, n.v).rootType === "question" ? { ...n.data, title } : n.data;
  const row = save(hub, n, { title, why, body, data, detail, answers: [], rev: n.rev + 1, due, urgent });
  announce(hub, "changed", row, caller.name);
  return { id: row.id, rev: row.rev, state: row.state, updated: true };
}

function payload(hub, type, input) {
  const data = { ...input.data };
  if (type.rootType === "permission") {
    if (data.exact !== true) data.digest ??= permissionDigest(data);
    if (data.options && typeof data.options === "object") data.options = JSON.stringify(data.options);
  }
  if (type.rootType === "question") {
    data.title ??= input.title ?? null;
    data.about ??= input.about[0] ?? null;
  }
  if (type.rootType === "stuck" && !data.task) {
    const msg = input.source?.startsWith("message/") && hub.tables.message.get(Number(input.source.slice(8)));
    data.task = msg?.task || input.source || data.reader || "work";
  }
  return validateNoticeData(type, data);
}

function priorAnswer(hub, cause) {
  const prior = hub.tables.notice.first(`WHERE cause=? AND era IS NULL AND state='settled'
    AND settled>=? ORDER BY settled DESC`, cause, hub.now() - 30 * DAY);
  if (!prior) return;
  const a = prior.answers.at(-1);
  return { id: prior.id, by: a?.by ?? "a person", choice: a?.choice, summary: a?.text || a?.choice };
}

function waitFor(hub, tasks, id, by) {
  for (const task of tasks) {
    const row = hub.tables.task.get(task);
    if (!row || ["done", "dropped"].includes(row.state)) continue;
    hub.modules.task.waitFor(hub, row.number, "N" + id, by);
  }
}

function standing(hub, n, type, requiredRight, issuerCheck) {
  if (type.take("proof") === "touch") return;
  const { id, data, zone, person, rev } = n;
  const match = evaluateStanding(hub, { type, person, zone, data, options: n.body.options, noticeId: id, rev, requiredRight, issuerCheck });
  if (match.ask) {
    const { hub: issuer, id: rule } = match.ask;
    hub.order("human.grant", { key: JSON.stringify([id, rev, rule]), data: { id, rev, issuer, rule, requiredRight } });
    return;
  }
  if (match.offline) {
    n.body.offlineNote = match.note;
    hub.tables.notice.set(id, { body: n.body });
  }
  if (!match.matched) return;
  const { rule, answer } = match;
  const row = save(hub, n, { standing: rule.id });
  const auto = { rev, choice: answer, text: "", how: "standing", by: person,
    end: rule.end ?? "standing", proof: rule.proof, at: n.at, took: 0 };
  const result = commitNotice(hub, row, auto, { name: person, person, role: "person", proof: auto.proof, final: true });
  return { id, state: result.state, how: auto.how, choice: answer, standing: rule.id, joined: false, did: result.did };
}

function pending(hub, { id, rev }) {
  const row = hub.tables.notice.get(id);
  return row?.state === "open" && !row.queued && !row.era && row.rev === rev && row;
}

export function joinGrants(hub) {
  if (!hub.peer) return;
  hub.peer.handle("human.grant", async (request, from) => {
    const { seen, term, rule, requiredRight } = request;
    await hub.ledger.reached(seen, { ms: 3000 });
    const row = pending(hub, request);
    if (!row || row.hub !== from || term !== hub.live.helm.term() || !hub.live.helm.lead() ||
        hub.tables.standing.get(rule)?.hub !== localHubId(hub)) return false;
    const type = getNoticeType(hub, row.type, row.v);
    const claim = evaluateStanding(hub, { type, only: rule, person: row.person, zone: row.zone,
      data: row.data, options: row.body.options, noticeId: row.id, rev: row.rev, requiredRight });
    return claim.matched;
  });
}

export const grantJob = {
  died: "repeat", tries: [],
  async run(hub, { data }) {
    if (!pending(hub, data)) return;
    const term = hub.live.helm.term();
    const granted = await hub.peer.request(data.issuer, "human.grant", { ...data, term, seen: hub.ledger.vector() }, 5000);
    return { term, granted };
  },
  done(hub, { data }, result) {
    const row = pending(hub, data);
    if (!row || !result?.granted || result.term !== hub.live.helm.term() || !hub.live.helm.lead() || !hub.peer.links.has(data.issuer)) return;
    const type = getNoticeType(hub, row.type, row.v);
    standing(hub, row, type, data.requiredRight, rule => ({ online: true, granted: rule.id === data.rule && rule.hub === data.issuer }));
  },
  failed(hub, { data }) {
    const row = pending(hub, data);
    if (row) standing(hub, row, getNoticeType(hub, row.type, row.v), data.requiredRight, () => ({ online: false }));
  }
};

function raise(hub, input, caller, batch) {
  if (input.update != null) return revise(hub, input, caller);
  const now = hub.now(), here = localHubId(hub), fromAgent = manual(input, caller);
  const zone = input.zone ?? caller.zone ?? null, source = input.source ?? null;
  const type = getNoticeType(hub, input.type ?? ({ act: "step", read: "news" }[input.form] ?? "question"), undefined, { zone: zone ?? undefined });
  if (fromAgent && !type.agent) {
    throw fail("right", `only the hub may raise ${type.id} notices; use swarm need decide, act or read`);
  }
  if (input.form && input.type && type.form !== input.form) {
    const hint = ["decide", "act", "read"].includes(type.form) ? `: swarm need ${type.form}` : "";
    throw fail("usage", `${type.id} asks to ${type.form}${hint}`);
  }
  if (fromAgent && ["act","read"].includes(type.form) && !["lead","coord","user"].includes(caller.role)) {
    throw fail("right", `need ${type.form} requires lead right`);
  }
  const tasks = [input.for ?? []].flat().map(id => id.replace(/^task\//, ""));
  const about = [...new Set([...[input.about ?? []].flat(), ...tasks.map(id => "task/" + id)])];
  const data = payload(hub, type, { ...input, about });
  const draft = { type: type.id, form: type.form, source, data, zone, about };
  if (!isStillCurrent(hub, input.pinnedPoints ? { ...draft, body: { pinnedPoints: input.pinnedPoints } } : draft, type)) return { id: null, state: "gone", dropped: true, reason: "source is no longer valid" };

  const lang = hub.setting("userLanguage"), sessions = hub.tables.session, says = type.take("says");
  const words = says?.[lang] ?? says?.en;
  function sentence(field, fallback) {
    if (field === "why" && input.why == null && type.id === "signin") {
      const count = Number(data.tasks ?? data.weight);
      if (!(count > 0)) return lang === "zh" ? "该账户当前未登录。请登录以启用，或选择跳过。" : "This account is signed out. Sign in to use it, or choose Skip.";
      if (count === 1) return lang === "zh" ? "有 1 个任务在等这个账户。" : "1 task waits for this account.";
    }
    const text = input[field] ?? (words ? renderTemplate(words[field], { ...data, zone: zone ?? "", place: data.place ?? zone ?? "" }) : fallback);
    return fromAgent ? replaceSessionNames(text, sessions, lang) : text;
  }
  const title = sentence("title", type.title), why = sentence("why", type.about);
  const base = input.cause ?? defaultCause(type, data, { ...draft, title });
  const cause = batch ? base + ":batch:" + batch.index + "/" + batch.total : base;
  const group = type.take("group") ? renderTemplate(type.take("group"), { ...data, zone: zone ?? "global" }) : type.id;
  const exactOpen = hub.tables.notice.first(`WHERE hub=? AND cause=? AND era IS NULL AND state IN ('below','open','back')`,
    here, cause);
  const inhibitedBy = !exactOpen && type.id !== "signin" && data.account && hub.tables.notice.first(
    `WHERE hub=? AND type='signin' AND state IN ('below','open','back') AND era IS NULL AND data->>'account'=?`, here, data.account);
  const priorSettled = fromAgent && priorAnswer(hub, cause);
  const requiredRight = input.requiredRight ?? (type.form === "allow" ? "lead" : "work");
  const { recipients: to, delegatedFrom, pendingReason } = eligibleRecipients(hub, type, {
    to: input.to == null ? undefined : [input.to].flat(), zone, orderer: input.orderer,
    owner: input.owner, requiredRight, deputyLookup: activeDeputy
  });
  const person = to[0] ?? null;
  const leader = fromAgent && !input.vote && type.take("proof") !== "touch" && type.take("climbs") &&
    leaderAbove(hub, caller.name, zone, { isHalted: hub.modules.human.halted });
  const quota = batch?.index > 1 ? batch.shared.quota : fromAgent && checkAskQuota(hub, { zone, asker: caller.name, now });
  if (batch?.index === 1) batch.shared.quota = quota;
  const decision = worthPerson({
    type, fromAgent, inhibitedBy, exactOpen, priorSettled, again: input.again,
    hasLeaderAbove: Boolean(leader), askerLeadsSwarm: ["lead","user"].includes(caller.role),
    quotaExceeded: quota && !quota.autoClimb, zoneClimbsManualOnly: quota?.reason === "notmine-throttle",
    isVoteAsPerson: Boolean(input.vote), questionInput: { ...input, title, why, for: tasks },
    questionContext: { lang, recipient: person ?? "user", sessions }
  });
  if (decision.action === "refuse") throw fail(decision.code ?? "usage", decision.say);
  if (decision.action === "join") {
    const target = exactOpen ?? inhibitedBy;
    if (input.eventSeq != null && target.body?.eventSeq === input.eventSeq) {
      return { id: target.id, state: target.state, joined: false, count: target.count };
    }
    const count = target.count + 1;
    const nextBody = input.eventSeq != null ? { ...target.body, eventSeq: input.eventSeq } : target.body;
    save(hub, target, { count, about: [...new Set([...target.about, ...about])], ...(input.eventSeq != null && { body: nextBody }) });
    waitFor(hub, tasks, target.id, caller.name);
    hub.count("human.joined", 1, { zone: target.zone ?? zone ?? undefined });
    return { id: target.id, state: target.state, joined: true, inhibited: Boolean(decision.inhibited), count };
  }

  const q = decision.validated ?? input;
  const options = q.options ?? (Array.isArray(data.options) ? data.options.map(o => ({
    key: o.key ?? o, text: o.text ?? o.key ?? o, then: o.then ?? ""
  })) : []);
  const body = {
    options, recommend: q.recommend ?? data.recommend, because: q.because ?? data.because,
    propose: q.propose ?? data.propose, parts: q.parts, silence: q.silence ?? type.take("silence") ?? "wait",
    files: q.files ?? [], link: q.link, steps: normalizeSteps(q.steps), ask: data.ask, decidedWithout: input.decidedWithout,
    ...(input.repair && { repair: input.repair }),
    vote: input.vote || undefined, prior: priorSettled ? { ...priorSettled, again: input.again } : undefined,
    pendingReason: pendingReason ?? undefined, delegatedFrom: delegatedFrom.size ? Object.fromEntries(delegatedFrom) : undefined,
    ...(input.eventSeq != null && { eventSeq: input.eventSeq })
  };
  if (type.rootType === "plan") body.pinnedPoints = input.pinnedPoints ?? pointsOf(hub, data.request).filter(p => p.mark && p.agreed == null);
  if (type.rootType === "finished") body.pinnedPoints = input.pinnedPoints ?? pointsOf(hub, data.request);
  if (type.take("proof") !== "touch" && person && shouldOfferStanding(hub, { person, type, data })) body.suggestStanding = true;
  const state = batch?.index > 1 ? "queued" : decision.action;
  const lies = decision.action === "below" ? leader.name : null;
  const suffix = !batch ? "" : lang === "zh" ? `（第 ${batch.index} 批，共 ${batch.total} 批）` : ` (${batch.index} of ${batch.total})`;
  if (lies && decision.autoClimb && state !== "queued") body.climbAt = now + hub.setting("climbAfter") * MINUTE;
  if (state === "queued" && lies) body.autoClimb = Boolean(decision.autoClimb);
  const rawDue = q.due ?? input.due ?? type.take("due");
  let due = rawDue == null ? null : typeof input.due === "number" && input.due > now ? rawDue : now + parseSpan(rawDue);
  if (type.rootType === "permission") due ??= now + hub.setting("permitAfter") * MINUTE;
  if (state === "queued" && due != null) {
    body.dueSpan = Math.max(0, due - now);
    due = null;
  }
  const row = {
    ...draft, v: type.v, rev: 1, state, hub: here, to, lies, person, by: fromAgent ? caller.name : input.by ?? caller.name, cause, group, count: 1,
    title: (q.title ?? title) + suffix, why: q.why ?? why, body, detail: q.detail, urgent: input.urgent ? String(input.urgent) :
      isDueSoonAuto({ form: type.form, due, body }, now) ? "due-1h" : null,
    due, at: now, changed: now, answers: [], trail: [{ at: now, with: lies ?? person ?? "pending" }]
  };
  row.wake = nextWake(row);
  const id = hub.tables.notice.add(row);
  row.id = id;
  waitFor(hub, tasks, id, caller.name);
  hub.count("human.raised." + type.form, 1, { zone: zone ?? undefined });
  if (input.urgent) hub.count("human.urgent", 1, { zone: zone ?? undefined });
  if (state === "queued") return { id, state };
  if (state === "open" && person && !batch && !q.parts) {
    const answered = standing(hub, row, type, requiredRight, input.issuerCheck);
    if (answered) return answered;
  }
  announceRaised(hub, row, caller);
  let overload;
  if (!cause.startsWith("overload:") && ["below", "open", "back"].includes(state)) {
    const noted = hub.live.overloadNoted ??= new Map();
    for (const recipient of to) {
      const hit = openNoticeOverload(hub, recipient);
      if (!hit) continue;
      overload ??= hit;
      const prev = noted.get(recipient);
      if (!prev || prev.cause !== hit.cause || hit.open >= prev.open + 100) {
        noted.set(recipient, { cause: hit.cause, open: hit.open });
        hub.emit("notice.overload", { ref: "person/" + recipient, zone: row.zone, by: "hub", data: hit });
        const existing = hub.tables.notice.first(
          "WHERE hub=? AND cause=? AND era IS NULL AND state IN ('below','open','back')",
          here, "overload:" + recipient
        );
        const ovTitle = lang === "zh"
          ? `未了结事项达到 ${hit.open} 件（最多：${hit.cause}）`
          : `${hit.open} open notices (most repeated: ${hit.cause})`;
        const ovWhy = lang === "zh"
          ? `${recipient} 现有 ${hit.open} 件未了结事项，重复最多的原因是 ${hit.cause}（${hit.count} 件），说明归并没有起作用。`
          : `${recipient} has ${hit.open} open notices; the most repeated cause is ${hit.cause} (${hit.count}), which means grouping is not merging them.`;
        if (existing) {
          save(hub, existing, { title: ovTitle, why: ovWhy, count: hit.open, data: { ...existing.data, cause: hit.cause, count: hit.count, open: hit.open } });
        } else {
          const newsType = getNoticeType(hub, "news");
          const ovId = hub.tables.notice.add({
            type: "news", form: "read", source: "overload:" + recipient, data: { file: hit.cause, cause: hit.cause, count: hit.count, open: hit.open },
            zone: null, about: [], v: newsType.v, rev: 1, state: "open", hub: here, to: [recipient], lies: null, person: recipient,
            by: "hub", cause: "overload:" + recipient, group: "overload", count: hit.open, title: ovTitle, why: ovWhy,
            body: { options: [], silence: "wait", files: [] }, detail: null, urgent: null, due: null, at: now, changed: now,
            answers: [], trail: [{ at: now, with: recipient }], wake: null
          });
          announce(hub, "raised", hub.tables.notice.get(ovId), "hub");
        }
      }
    }
  }
  return { id, state, lies, to, rev: 1, joined: false, offlineNote: body.offlineNote, ...(overload && { overload }) };
}

export function raiseNotice(hub, input, caller = { name: "hub", role: "hub" }) {
  if (typeof input === "string") {
    const task = taskOf(hub, input), { options, recommend, because, propose, silence, due } = task.spec;
    return raiseNotice(hub, {
      type: "question", source: "task/" + task.id, zone: task.zone, for: [task.id], title: task.title,
      why: task.why || (hub.setting("userLanguage") === "zh" ? "这项待定决策已就绪，可以做出决定。" : "This planned decision is ready to be settled."), options, recommend, because, propose, silence, due
    }, { name: task.by ?? "hub", role: "hub", zone: task.zone });
  }
  return hub.tx(() => {
    const field = input.type === "plan" ? "pinnedPoints" : "parts";
    const items = input[field];
    if (!Array.isArray(items) || items.length <= QUESTIONS_PER_NOTICE) return raise(hub, input, caller);
    if (input.update) throw fail("usage", "ask a new set of questions instead of replacing one batch");
    const total = Math.ceil(items.length / QUESTIONS_PER_NOTICE), ids = [], shared = {};
    let first, previous;
    for (let i = 0; i < total; i++) {
      const start = i * QUESTIONS_PER_NOTICE;
      const result = raise(hub, { ...input, [field]: items.slice(start, start + QUESTIONS_PER_NOTICE) }, caller, { index: i + 1, total, shared });
      if (!result.id || result.joined) {
        if (previous) throw fail("clash", "a batch is already waiting");
        return result;
      }
      first ??= result;
      if (previous) save(hub, previous, { body: { ...previous.body, nextBatch: result.id } });
      previous = hub.tables.notice.get(result.id);
      ids.push(result.id);
    }
    return { ...first, ids };
  });
}
