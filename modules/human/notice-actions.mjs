import { pendingPart } from "./sources.mjs";
import { boundary, canReceive, heir } from "../../core/address.mjs";
import { post } from "../message.mjs";
import { move } from "../task.mjs";
import { pointAccept, pointAgree, pointReopen } from "./point.mjs";
import { isRequestReadyForReview, pointsOf } from "./progress.mjs";
import { dropStanding, isCompleteStructuredPermission, listStanding, localHubId } from "./standing.mjs";
import { access, allows, levels } from "../../core/rights.mjs";
import { setGrant } from "../member/admission.mjs";
import { fail } from "./types.mjs";

import { deliver, followsSentence, writer } from "./conditions.mjs";

export function registerNoticeSource(hub, type, hooks) {
  (hub.live.noticeSources ??= new Map()).set(type, hooks);
}

export function sourceFor(hub, type, notice) {
  const sources = hub.live.noticeSources;
  const kind = notice?.source?.split("/", 1)[0];
  return sources?.get(type.id + ":" + kind) ?? sources?.get(type.id) ??
    (type.rootType === "send" ? undefined : sources?.get(type.rootType));
}

export function isStillCurrent(hub, n, type) {
  const rootId = type.rootType ?? type.id;
  const custom = sourceFor(hub, type, n)?.still;
  if (custom) return Boolean(custom(hub, n));

  const data = n.data ?? {};
  switch (rootId) {
    case "load": return !n.source || !!pendingPart(hub, n);
    case "device": {
      const device = hub.tables.device.get(data.end);
      return !n.source || device?.state === "waits" && device.until > hub.now();
    }
    case "access": {
      if (!n.source) return true;
      const person = hub.tables.person.get(data.who);
      if (person?.state !== "open" || !n.zone || !hub.tables.zone.get(n.zone)) return false;
      const cur = hub.store.get("SELECT level, until, at FROM granted WHERE person=? AND zone=?", data.who, n.zone);
      const nowSnap = cur ? `${cur.level}:${cur.until ?? ""}:${cur.at}` : "none";
      if (data.prior && data.prior !== nowSnap) return false;
      return !cur || cur.level < data.level;
    }
    case "permission": {
      if (data.sessionLive === false) return false;
      const s = data.agent && hub.tables.session.get(data.agent);
      if (s && (s.ended != null || s.state === "closed")) return false;
      return true;
    }
    case "stuck":
    case "spend": {
      const t = data.task && hub.tables.task.get(data.task);
      if (!t) return n.source?.startsWith("message/") ?? false;
      return !["done", "dropped"].includes(t.state);
    }
    case "plan": {
      const req = data.request && hub.tables.task.get(data.request);
      return !!req && req.state !== "dropped" && (!n.source || req.spec.look || n.body?.pinnedPoints?.length > 0);
    }
    case "finished": {
      const req = data.request && hub.tables.task.get(data.request);
      if (!req || req.era || req.state === "dropped") return false;
      const pinned = n.body?.pinnedPoints;
      if (Array.isArray(pinned) && pinned.length > 0) {
        if (!isRequestReadyForReview(hub, req.id)) return false;
        const live = pointsOf(hub, req.id, { details: false });
        if (live.length !== pinned.length) return false;
        const byN = new Map(live.map(p => [p.n, p]));
        return pinned.every(p => byN.get(p.n)?.v === p.v);
      }
      if (n.source && hub.tables.point.count("request=?", req.id) > 0) {
        return isRequestReadyForReview(hub, req.id);
      }
      return true;
    }
    case "repair": {
      const tr = data.id && hub.tables.trouble.get(Number(data.id));
      if (tr && tr.state === "solved") return false;
      return true;
    }
    case "question": {
      if (n.source?.startsWith("task/")) {
        const t = hub.tables.task.get(n.source.slice(5));
        if (t && (t.state === "done" || t.state === "dropped")) return false;
      }
      if (n.source?.startsWith("message/")) {
        const m = hub.tables.message.get(Number(n.source.slice(8)));
        if (m && m.answered != null) return false;
      }
      return true;
    }
    default:
      return true;
  }
}

function answeringPerson(hub, a, caller) {
  const verifiedProof = caller?.proof ?? a.proof ?? null;
  const trust = caller?.trust ?? a.trust ?? (a.by === "user" && verifiedProof ? "own" : "member");
  const isLocalOwner = a.by === "user" && trust === "own" && Boolean(verifiedProof);
  const rawEnd = caller?.end ?? a.end;
  return {
    ...(caller ?? {}),
    name: a.by,
    person: a.by,
    role: caller?.role ?? (a.by === "user" && trust !== "outside" ? "user" : "member"),
    trust,
    end: rawEnd && rawEnd !== "terminal" ? rawEnd : undefined,
    owner: caller?.owner ?? isLocalOwner,
    proof: verifiedProof,
    final: Boolean(verifiedProof)
  };
}

function carryTask(hub, n, a, task, ctx) {
  if (!task || !ctx?.did || writer(hub, task.zone) === localHubId(hub)) return false;
  deliver(hub, n, a, ctx.ordinal, ctx.did, task, "source");
  return true;
}

export function applySourceAction(hub, n, a, type, caller, ctx) {
  const rootId = type.rootType ?? type.id;
  const custom = sourceFor(hub, type, n)?.answers;
  if (custom) {
    const fn = custom[a.choice] ?? custom.default;
    if (fn) return fn(hub, n, a, caller) ?? {};
  }

  const data = n.data ?? {};
  const actor = answeringPerson(hub, a, caller);
  const result = { action: null, pending: [] };

  switch (rootId) {
    case "question": {
      if (n.source?.startsWith("task/")) {
        const tid = n.source.slice(5);
        const task = hub.tables.task.get(tid);
        if (task && task.state !== "done" && task.state !== "dropped") {
          if (!carryTask(hub, n, a, task, ctx)) {
            move(hub, tid, "done", a.by, { spec: { ...task.spec, answer: a.text || a.choice, chosen: a.choice } });
          }
        }
      }

      result.action = "question.answered";
      break;
    }
    case "plan": {
      const reqId = data.request;
      if (a.choice === "agree" || a.choice === "yes") {
        const req = reqId && hub.tables.task.get(reqId);
        if (!carryTask(hub, n, a, req, ctx)) {
          const pinned = n.body?.pinnedPoints ?? [];
          if (pinned.length) pointAgree(hub, reqId, pinned, actor);
          if (!n.body.nextBatch && req.spec.look) {
            hub.modules.task.approvePlan(hub, req.number, a.by);
            if (req.state === "waiting") hub.modules.task.go(hub, req.number, a.by);
          }
        }
        result.action = "plan.agreed";
      } else {
        result.action = "plan.changed";
      }
      break;
    }
    case "stuck": {
      const tid = data.task;
      const task = tid && hub.tables.task.get(tid);
      if (!task && n.source?.startsWith("message/")) {
        result.action = "message.stuck";
        break;
      }
      if (!task || task.state === "done" || task.state === "dropped") {
        throw fail("state", `task ${tid} is no longer stuck`);
      }
      if (a.choice === "change" && !a.text) throw fail("usage", "Describe the changed condition.");
      if ((a.choice === "again" || a.choice === "change") && hub.modules.human.halted(hub, "task/" + tid).length)
        throw fail("state", "a person has paused this task; lift the pause before continuing");
      if (carryTask(hub, n, a, task, ctx)) {
        result.action = "task.pending";
        break;
      }
      if (a.choice === "again") {
        hub.modules.task.go(hub, task.number, a.by);
        result.action = "task.go";
      } else if (a.choice === "accept") {
        hub.modules.task.accept(hub, task, actor, a.text || "Accepted by the reviewer");
        result.action = "task.accept";
      } else if (a.choice === "change") {
        hub.modules.task.appendCondition(hub, task.number, followsSentence(n, a), a.by);
        hub.modules.task.go(hub, task.number, a.by);
        result.action = "task.want";
      } else if (a.choice === "drop") {
        move(hub, tid, "dropped", a.by, { text: a.text || "Dropped from stuck notice" });
        result.action = "task.drop";
      }
      break;
    }
    case "permission": {
      const s = data.agent && hub.tables.session.get(data.agent);
      if (s && (s.ended != null || s.state === "closed")) {
        throw fail("state", `${data.agent} has ended; there is nothing left to allow`);
      }
      if (data.sessionLive === false) {
        throw fail("state", `${data.agent} has ended; there is nothing left to allow`);
      }
      if (n.body?.permitExpired && a.choice !== "retry" && a.choice !== "no") {
        throw fail("state", "original permission ask expired; only explicit retry or no is allowed");
      }
      if (a.choice === "retry" && !isCompleteStructuredPermission(data)) {
        throw fail("state", "incomplete or unidentifiable operation cannot receive a retry permit");
      }
      const allow = ["once", "session", "retry"].includes(a.choice);
      result.action = allow ? "agent.allow" : "agent.refuse";
      break;
    }
    case "held": {
      if (a.choice === "pass") {
        hub.modules.guard.pass(hub, data.case, actor);
        result.action = "guard.pass";
      } else {
        hub.modules.guard.drop(hub, data.case, actor);
        result.action = "guard.drop";
      }
      break;
    }
    case "spend": {
      const tid = data.task;
      const task = tid && hub.tables.task.get(tid);
      if (!task || task.state === "done" || task.state === "dropped") {
        throw fail("state", `task ${tid} is no longer open`);
      }
      if (carryTask(hub, n, a, task, ctx)) {
        result.action = "task.pending";
        break;
      }
      if (a.choice === "more") {
        const amount = a.text ? /^\$?(\d+(?:\.\d+)?)$/.exec(a.text.trim())?.[1] : data.estimate;
        hub.modules.task.extendBudget(hub, task.number, Number(amount), actor);
        if (task.lacks === "budget" && !hub.modules.human.halted(hub, "task/" + task.id).length)
          hub.modules.task.go(hub, task.number, a.by);
        result.action = "task.set";
      } else if (a.choice === "enough") {
        hub.modules.task.accept(hub, task, actor, a.text || "Accepted at the budget limit");
        result.action = "task.accept";
      } else if (a.choice === "stop") {
        move(hub, tid, "dropped", a.by, { text: "Stopped at budget limit" });
        result.action = "task.drop";
      }
      break;
    }
    case "device": throw fail("usage", "Confirm the waiting device with its six digits using swarm member allow.");
    case "access": {
      const notifyRequester = granted => {
        const requester = hub.tables.person.get(data.who);
        if (requester?.state !== "open" || !n.zone) return;
        hub.modules.human?.raise?.(hub, {
          type: "access-reply",
          zone: null,
          by: "hub",
          to: [data.who],
          requiredRight: "see",
          source: "access-reply/" + n.id,
          data: {
            request: String(n.id),
            who: data.who,
            right: data.right,
            place: n.zone,
            decision: a.choice,
            outcome_en: granted ? "granted" : "refused",
            outcome_zh: granted ? "已获批准" : "未获批准",
            verb_zh: granted ? "已批准" : "未批准",
            by: a.by,
            note: a.text ? " " + a.text : ""
          }
        });
      };
      if (a.choice === "refuse") {
        notifyRequester(false);
        result.action = "member.refuse";
        break;
      }
      const person = hub.tables.person.get(data.who);
      if (person?.state !== "open") throw fail("state", `${data.who} is no longer an active member`);
      if (!n.zone || !hub.tables.zone.get(n.zone)) throw fail("state", `zone ${n.zone} is no longer open`);
      const cur = hub.store.get("SELECT level, until, at FROM granted WHERE person=? AND zone=?", data.who, n.zone);
      const nowSnap = cur ? `${cur.level}:${cur.until ?? ""}:${cur.at}` : "none";
      if (data.prior && data.prior !== nowSnap) {
        throw fail("clash", `${data.who}'s access in ${n.zone} has changed since this request`);
      }
      const actorScope = access(hub, actor);
      const actorLevel = actorScope.all ? levels.length - 1 : Math.max(actorScope.global ?? 0, actorScope.reach.get(n.zone) ?? 0);
      if (!allows(actorScope, "admin", n.zone) || actorLevel < data.level) {
        throw fail("right", `${a.by} cannot grant ${data.right} in ${n.zone}`);
      }
      setGrant(hub, data.who, n.zone, data.level, null, a.by);
      notifyRequester(true);
      result.action = "member.grant";
      break;
    }
    case "access-reply": {
      result.action = "access-reply.seen";
      break;
    }
    case "load": {
      if (a.how === "silence") return { action: "kit.refuse" };
      const part = pendingPart(hub, n);
      if (!part || part.secrets.length || actor.trust !== "own" || actor.viaHub || !n.to.includes(a.by))
        throw fail("right", "Review the current part locally with swarm kit allow.");
      const intent = { ...part, no: a.choice !== "yes" };
      const approval = hub.modules.context.preview(hub, actor, intent);
      const answer = hub.modules.context.consent(hub, actor, { ...intent, ...approval });
      hub.emit("kit.allowed", { by: actor.name, data: answer });
      result.action = answer.no ? "kit.refuse" : "kit.allow";
      break;
    }
    case "send": {
      if (type.id === "send") throw fail("state", "This request has no current preview. Review it again before sending.");
      result.action = a.choice === "yes" ? "notice.approved" : "notice.refused";
      break;
    }
    case "finished": {
      const reqId = data.request;
      const req = reqId && hub.tables.task.get(reqId);
      const pinned = n.body.pinnedPoints;
      if (a.choice === "accept") {
        if (!carryTask(hub, n, a, req, ctx)) {
          pointAccept(hub, reqId, pinned, actor);
          hub.emit("request.accepted", { ref: "task/" + reqId, zone: n.zone, by: a.by, data: { points: pinned.length } });
        }
        result.action = "request.accepted";
      } else if (a.choice === "back") {
        const sentBack = Array.isArray(a.points) ? a.points : [];
        if (!sentBack.length) throw fail("usage", "specify at least one --point 'N=reason' to send back");
        const requests = new Map();
        for (const line of sentBack) {
          const eq = line.indexOf("="), n = line.slice(0, eq).trim(), words = line.slice(eq + 1).trim();
          if (eq <= 0 || !words || requests.has(n)) throw fail("usage", "use --point 'N=what to fix' once per point");
          const pin = pinned.find(p => p.n === n);
          if (!pin) throw fail("clash", `point ${n} is not in the reviewed batch`);
          requests.set(n, { request: reqId, n, words, base: pin.v });
        }
        if (!carryTask(hub, n, a, req, ctx)) {
          pointAccept(hub, reqId, pinned, actor, requests);
          result.fixes = [...requests.values()].map(change => pointReopen(hub, change, actor).fix);
        }
        result.action = "point.reopen";
      }
      break;
    }
    case "signin": {
      result.action = a.choice === "done" ? "harness.check" : "account.skip";
      break;
    }
    case "repair": {
      result.action = a.choice === "done" ? "trouble.retry" : "trouble.cant";
      break;
    }
    case "step": {
      result.action = a.choice === "done" ? "step.done" : "step.cant";
      break;
    }
    case "news": {
      result.action = "news.seen";
      break;
    }
  }
  return result;
}

export function sendAnswerLetter(hub, n, a, { ready = [], entryId = null } = {}) {
  if (n.form === "read" || n.type === "access") return null;
  let recipient = n.by;
  const session = recipient && hub.tables.session.get(recipient);
  if (!session || session.ended != null || session.after) {
    const fallback = session ? heir(hub, session) : null;
    recipient = fallback?.name ?? (n.zone ? hub.tables.zone.get(n.zone)?.chief : null) ?? "lead";
  }
  if (boundary(hub, n.zone) && !canReceive(hub, recipient, n.zone)) return null;

  let reId = null, wantsChoice = false;
  if (typeof n.source === "string" && n.source.startsWith("message/")) {
    const candidate = Number(n.source.slice(8));
    const srcMsg = Number.isInteger(candidate) ? hub.tables.message.get(candidate) : null;
    if (srcMsg && !["held", "planned", "dropped"].includes(srcMsg.state)) {
      reId = candidate;
      const srcType = hub.modules.type?.get?.(hub, "message", srcMsg.kind, srcMsg.v, { zone: srcMsg.zone ?? undefined });
      wantsChoice = Boolean(srcType?.take?.("reply")?.choice);
    }
  }

  const opts = n.body?.options ?? [];
  const chosenOpt = opts.find(o => o.key === a.choice);
  const zh = hub.setting("userLanguage") === "zh";
  let text;
  if (reId != null) {
    if (a.how === "yours") {
      text = a.text || (zh ? "你来定。" : "You decide.");
    } else {
      const parts = [];
      if (chosenOpt?.text) parts.push(chosenOpt.text);
      else if (a.choice && !a.text) parts.push(a.choice);
      if (a.text && a.text !== chosenOpt?.text) parts.push(a.text);
      text = parts.join("\n") || String(a.choice ?? "");
    }
  } else if (zh) {
    const lines = [];
    const head = `来自 ${a.by === "hub" ? "调度服务" : a.by}，答复 N${n.id}${ready.length ? "，关于 " + ready.join(" 和 ") : ""}`;
    if (a.how === "yours") {
      lines.push(head, "你来定。");
    } else {
      lines.push(head);
      if (chosenOpt) lines.push(chosenOpt.text);
      if (a.text) lines.push(a.text);
      if (a.choice && opts.length) {
        const entry = entryId && `存于 A${entryId}。`, holds = ready.length ? `它现在是 ${ready.join(" 和 ")} 的条件 n${n.id}${entry ? "，并" + entry : "。"}` : entry ? "它" + entry : "";
        lines.push(`已选：${a.choice}（候选：${opts.map(o => o.key).join("、")}）。${holds}`);
      }
    }
    text = lines.join("\n");
  } else {
    const lines = [];
    if (a.how === "yours") {
      lines.push(`from ${a.by}, answer to N${n.id}${ready.length ? ", for " + ready.join(" and ") : ""}`);
      lines.push("| You decide.");
    } else {
      lines.push(`from ${a.by}, answer to N${n.id}${ready.length ? ", for " + ready.join(" and ") : ""}`);
      if (chosenOpt) lines.push(`| ${chosenOpt.text}`);
      if (a.text) lines.push(`| ${a.text}`);
      if (a.choice && opts.length) {
        const entry = entryId && `stands in A${entryId}.`, holds = ready.length ? ` It is condition n${n.id} of ${ready.join(" and ")} now${entry ? ", and " + entry : "."}` : entry ? " It " + entry : "";
        lines.push(`Chosen: ${a.choice}, of ${opts.map(o => o.key).join(" and ")}.${holds}`);
      }
    }
    text = lines.join("\n");
  }

  const msg = post(hub, {
    from: { name: a.by, role: reId != null ? "user" : "hub", zone: n.zone, end: a.end },
    to: [recipient],
    zone: n.zone,
    kind: reId != null ? "answer" : "notice",
    ...(reId != null ? { re: reId, choice: opts.length && wantsChoice ? a.choice : undefined } : {}),
    urgent: true,
    text
  });
  return msg?.id ?? null;
}

export function applyCorrection(hub, n, a, type, caller) {
  const rootId = type.rootType ?? type.id;
  const now = hub.now();
  const did = n.did ??= { pending: [], carried: [], ready: [] };
  const ordinal = (n.answers?.length ?? 0) + 1;
  const report = { effects: [], fixes: [], notified: [], revokedStanding: [] };
  const sentence = followsSentence(n, a);

  // 1. Tasks waiting on / released by this notice
  const aboutTasks = (n.about ?? []).filter(r => typeof r === "string" && r.startsWith("task/")).map(r => r.slice(5));
  const edgeTasks = hub.store.all("SELECT task FROM edge WHERE needs = ?", "N" + n.id).map(r => r.task);
  const taskIds = [...new Set([...aboutTasks, ...edgeTasks])];

  for (const tid of taskIds) {
    const t = hub.tables.task.get(tid);
    if (!t || t.state === "dropped") continue;
    if (t.state !== "done") deliver(hub, n, a, ordinal, did, t);
    if (t.state === "ready" || t.state === "waiting") {
      report.effects.push({ task: tid, state: "condition-replaced" });
    } else if (["doing", "verify", "landing", "held"].includes(t.state)) {
      if (t.owner) {
        post(hub, {
          from: { name: a.by, role: "hub", zone: t.zone },
          to: [t.owner],
          task: t.id,
          kind: "notice",
          urgent: true,
          text: `Correction to N${n.id}: ${sentence}. Report what turning round costs before continuing.`
        });
        report.notified.push(t.owner);
      }
      report.effects.push({ task: tid, state: "agent-notified" });
    } else if (t.state === "done") {
      const res = deliver(hub, n, a, ordinal, did, t, "fix");
      if (res.fix) {
        report.fixes.push(res.fix);
        report.effects.push({ task: tid, state: "fix-proposed", fix: res.fix, revertAvailable: true });
      } else {
        report.effects.push({ task: tid, state: "fix-pending", to: res.to, revertAvailable: true });
      }
    }
  }

  // 2. Permission was used -> report what ran & revoke session/standing permits immediately
  if (rootId === "permission") {
    const data = n.data ?? {};
    const ended = sourceFor(hub, type, n)?.revoke?.(hub, n, caller) ?? false;
    for (const rule of listStanding(hub, a.by)) {
      if (rule.notice === n.id || (rule.type === "permission" && rule.match?.digest === data.digest)) {
        dropStanding(hub, { id: rule.id, why: `corrected N${n.id}` }, { name: a.by, role: "user", proof: a.proof, final: true });
        report.revokedStanding.push(rule.id);
      }
    }
    report.effects.push({ type: "permission", ran: data.executable ?? data.tool, at: n.settled, sessionPermitEnded: ended });
  }

  // 3. Held text went out -> withdraw & trace readers
  if (rootId === "held") {
    if (a.choice !== "drop") throw fail("state", "only withdrawing a released item (drop) is allowed when correcting a held notice");
    if (n.answers?.at(-1)?.choice !== "pass") throw fail("state", "only a released item can be withdrawn");
    const { withdraw } = hub.modules.guard;
    if (!withdraw) throw fail("broken", "the guard cannot withdraw this text");
    const caseId = n.data.case;
    const holdId = typeof caseId === "string" && /^G\d+$/.test(caseId) ? Number(caseId.slice(1)) : null;
    const hold = holdId != null ? hub.tables.hold?.get(holdId) : null;
    const readers = withdraw(hub, caseId, answeringPerson(hub, a, caller));
    report.effects.push({ type: "held", withdrawn: true, readers });
    report.withdrawn = {
      case: caseId,
      ...(hold?.thing ? { thing: hold.thing } : {}),
      ...(n.data?.summary ? { summary: n.data.summary } : {}),
      readers
    };
  }

  // 4. Request was accepted -> open again
  if (rootId === "finished" && n.data?.request) {
    const req = hub.tables.task.get(n.data.request);
    if (req) {
      const res = deliver(hub, n, a, ordinal, did, req, "reopen");
      report.effects.push({ type: "finished", request: n.data.request, reopened: !res.pending, ...(res.pending ? { pending: true, to: res.to } : {}) });
    }
  }

  // Deliver correction letter
  const letterId = sendAnswerLetter(hub, n, a, { ready: taskIds });
  report.letter = letterId;
  report.at = now;
  return report;
}
