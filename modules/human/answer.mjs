import { argumentsOf } from "../../core/usage.mjs";
import { challenge, confirmTouch } from "./passkey.mjs";
import { access, allows, localOwner } from "../../core/rights.mjs";
import { post } from "../message.mjs";
import { applyCorrection, applySourceAction, isStillCurrent, sendAnswerLetter, sourceFor } from "./notice-actions.mjs";
import { deliver } from "./conditions.mjs";
import { announceRaised, computeMay, currentNotice, expireOne, isDueSoonAuto, save, undoOf, withUndo } from "./notice.mjs";
import { assertHumanProof, echoTerminalAnswer } from "./proof.mjs";
import { createStanding } from "./standing.mjs";
import { fail, getNoticeType } from "./types.mjs";
import { canPersonAct, leaderAbove } from "./who.mjs";
import { parseAnswerInput } from "./words.mjs";

const MINUTE = 60_000;
const veto = new Set(["no", "drop", "stop", "cant", "refuse", "back"]);
function required(n) {
  const right = n.type === "access" || (n.type === "held" && !n.zone) || (n.type === "send" && n.source?.startsWith("report/"))
    ? "admin" : n.type === "access-reply" ? "see" : n.form === "allow" ? "lead" : "work";
  return { zone: n.zone, right };
}

function callerAuthority(caller) {
  return {
    ...(caller.role ? { role: caller.role } : {}),
    ...(caller.page ? { page: caller.page } : {}),
    ...(caller.surface ? { surface: caller.surface } : {}),
    ...(caller.external ? { external: true } : {}),
    ...(caller.remote ? { remote: true } : {}),
    ...(caller.outside ? { outside: true } : {}),
    ...(caller.viaHub ? { viaHub: caller.viaHub } : {})
  };
}

export function queuedCaller(q) {
  const trust = q.trust ?? undefined;
  const role = q.role ?? (q.by === "user" && trust !== "outside" ? "user" : "member");
  const end = q.end != null && q.end !== "terminal" ? q.end : undefined;
  return {
    name: q.by,
    person: q.by,
    role,
    proof: q.proof === "touch" ? "device" : (q.proof ?? null),
    ...(end !== undefined && { end }),
    ...(trust !== undefined && { trust }),
    ...(q.page != null && { page: q.page }),
    ...(q.surface != null && { surface: q.surface }),
    ...(q.external && { external: true }),
    ...(q.remote && { remote: true }),
    ...(q.outside && { outside: true }),
    ...(q.viaHub && { viaHub: q.viaHub }),
    final: true
  };
}

function stripTransient(a) {
  const { due: _d, role: _r, page: _p, surface: _s, external: _e, remote: _m, outside: _o, viaHub: _v, ...stored } = a;
  return stored;
}

function intendedChoice(n, type, given) {
  if (!given) return null;
  if (given.choice != null) return given.choice;
  const options = n.body?.options?.length ? n.body.options : (type.rules?.choices ?? []).map(key => ({ key }));
  return parseAnswerInput(given.answer, options).choice ?? null;
}

function authorize(hub, n, type, caller, instead, queued = false, given = null) {
  const touch = type.take("proof") === "touch";
  if (!touch && n.state === "below" && caller.name === n.lies && !instead) return;
  assertHumanProof(caller);
  if (touch && caller.proof !== "device") throw fail("person", `Confirm with your passkey on the signed-in page: swarm open N${n.id}`);
  const rootId = type.rootType ?? type.id;
  const choice = instead ? intendedChoice(n, type, given) : null;
  const revoking = Boolean(instead && n.state === "settled" && caller.proof === "terminal" &&
    ((rootId === "held" && choice === "drop") || (rootId === "permission" && choice === "no")));
  if (type.take("proof") === "device" && caller.proof !== "device" && !revoking) {
    throw fail("right", `This one is answered in the browser, where you are signed in: swarm open N${n.id}`);
  }
  const actor = caller.person ?? caller.name;
  const checked = Boolean(caller.page || caller.trust === "outside" || (queued && caller.end && caller.trust && caller.end !== "terminal"));
  const scope = checked ? access(hub, caller) : null;
  if (instead) {
    const voters = new Set(n.answers.filter(v => v.rev === n.rev && v.by !== "hub" && v.how !== "silence" &&
      canPersonAct(hub, v.by, required(n))).map(v => v.by));
    const isAdmin = scope
      ? allows(scope, "admin", n.zone ?? "*")
      : canPersonAct(hub, actor, { zone: n.zone, right: "admin" });
    if (!voters.has(actor) && !isAdmin) {
      throw fail("right", `only ${[...voters].join(", ") || "the original voters"} or an admin can correct N${n.id}`);
    }
  } else if (caller.role !== "user" && !n.to.includes(actor)) {
    throw fail("right", `${actor} can't settle N${n.id}: it lies with ${n.to.join(", ")}`);
  }
  const req = required(n);
  const hasRight = scope
    ? (req.zone
      ? allows(scope, req.right, req.zone)
      : allows(scope, req.right, "*") || (req.right !== "admin" && [...scope.reach.keys()].some(z => allows(scope, req.right, z))))
    : canPersonAct(hub, actor, req);
  if (!hasRight) {
    throw fail("right", `${actor} can't settle this: it needs ${req.right} on ${req.zone ?? "swarm"}`);
  }
  const trustChecked = checked || Boolean(caller.trust);
  if (trustChecked && rootId === "load" && (caller.trust !== "own" || caller.viaHub || !n.to.includes(actor))) {
    throw fail("right", "Review the current part locally with swarm kit allow.");
  }
  if (trustChecked && rootId === "permission" && sourceFor(hub, type, n)) {
    localOwner(caller);
  }
}

function sameAnswer(a, b) {
  return ["by","rev","choice","text","how","keep","place","ends","most","instead"].every(k => a[k] === b[k])
    && JSON.stringify(a.points) === JSON.stringify(b.points);
}

function sameVote(a, b) {
  return a.choice === b.choice && (a.choice != null || a.text === b.text);
}

function decline(hub, n, type, actor) {
  if (type.rootType !== "question" || n.body.vote || n.form !== "decide" || n.state !== "open") {
    throw fail("right", "only an ordinary question can be sent back with --notmine");
  }
  if (n.queued || undoOf(n).length) throw fail("clash", "an answer is pending; wait or undo it");
  const leader = leaderAbove(hub, n.by, n.zone, { isHalted: hub.modules.human.halted });
  const result = { id: n.id, state: "below", mark: "notmine", lies: leader?.name ?? null };
  save(hub, n, { state: result.state, lies: result.lies, mark: result.mark, body: { ...n.body, climbAt: null }, wake: null });
  hub.count("human.notmine", 1, { zone: n.zone ?? undefined });
  if (leader) post(hub, { from: { name: actor, role: "hub", zone: n.zone }, to: [n.by, leader.name],
    zone: n.zone, kind: "notice", text: `N${n.id} marked "not for me" by ${actor}: ${n.title}` });
  return result;
}

function answerOf(hub, n, type, given, caller, actor, rev) {
  const options = n.body.options?.length ? n.body.options : (type.rules.choices ?? []).map(key => ({ key }));
  const parsed = parseAnswerInput(given.answer, options), choice = given.choice ?? parsed.choice;
  const text = given.text?.trim() ?? parsed.text;
  if (text.length > 1200) throw fail("usage", "answer text must be at most 1200 characters");
  if (given.yours && n.form !== "decide") throw fail("usage", "--yours is only offered for decide questions, never allow or review");
  if (["allow","review"].includes(n.form) && !choice) {
    throw fail("usage", `${n.form} requires an explicit choice (${computeMay(n,type).join(", ")})`);
  }
  const retry = type.rootType === "permission" && choice === "retry" && n.body.permitExpired;
  if (choice && options.length && !options.some(o => o.key === choice) && !retry) {
    throw fail("usage", `unknown choice '${choice}' for N${n.id}`);
  }
  if (!given.yours && !choice && !text && n.form !== "read") throw fail("usage", "provide a choice or an answer");
  const below = n.state === "below" && caller.name === n.lies && !given.instead;
  const how = given.yours ? "yours" : below ? "below" : n.body.delegatedFrom?.[actor] ? "deputy" : choice ? "chosen" : "words";
  const now = hub.now();
  const seen = hub.store.value("SELECT min(at) FROM notice_seen WHERE notice=? AND person=?", n.id, actor);
  return {
    rev, choice: (given.yours ? n.body.recommend : choice) ?? null, text,
    points: given.point ? [given.point].flat() : undefined, how, by: actor, trust: caller.trust ?? null,
    end: caller.end ?? (caller.proof === "terminal" ? "terminal" : null), proof: below ? null : caller.proof ?? null,
    at: now, took: Math.max(0, now - (seen ?? now)), keep: given.keep, place: given.in,
    most: given.most, ends: given.ends, instead: Boolean(given.instead)
  };
}

function touchAnswer(hub, n, type, given, caller) {
  if (given.rev !== n.rev || !["open", "settled"].includes(n.state) || Boolean(given.instead) !== (n.state === "settled"))
    throw fail("clash", "Read this notice again before using your passkey.");
  if (given.keep || given.yours || given.notmine) throw fail("person", "Choose this answer yourself.");
  return answerOf(hub, n, type, given, caller, caller.person, n.rev);
}

export function beginTouch(hub, { id, operation }, caller) {
  const n = currentNotice(hub, id, caller), type = getNoticeType(hub, n.type, n.v);
  if (type.aside || type.take("proof") !== "touch" || !operation || n.queued || undoOf(n).some(v => v.by === (caller.person ?? caller.name)))
    throw fail("state", "Choose a current notice requiring a passkey.");
  const args = argumentsOf(hub.verbs.get("settle"), { args: operation }, hub.now());
  if (currentNotice(hub, args.id, caller).id !== n.id) throw fail("clash", "Read the notice again.");
  authorize(hub, n, type, caller, args.instead);
  return challenge(hub, n, touchAnswer(hub, n, type, args, caller), caller);
}

export function settleNotice(hub, ref, given, caller) {
  return hub.tx(() => {
    const n = currentNotice(hub, ref, caller), type = getNoticeType(hub, n.type, n.v);
    if (type.aside) throw fail("state", type.aside);
    authorize(hub, n, type, caller, given.instead, false, given);
    const actor = n.state === "below" ? caller.name : caller.person ?? caller.name;
    const rev = given.rev ?? hub.store.value("SELECT rev FROM notice_seen WHERE notice=? AND person=? AND end=?",
      n.id, actor, caller.end ?? "terminal");
    if (rev == null) throw fail("clash", `read N${n.id} first before answering`);
    if (rev !== n.rev) throw fail("clash", `N${n.id} has changed since you read it (${rev}, now ${n.rev}). Read it again`);
    const touch = type.take("proof") === "touch";
    if (given.notmine && !touch) return decline(hub, n, type, actor);
    const a = touch ? touchAnswer(hub, n, type, given, caller) : answerOf(hub, n, type, given, caller, actor, rev);
    if (touch) confirmTouch(hub, n, a, caller);
    const result = { id: n.id, state: n.state }, voices = type.take("voices") ?? 1;
    if (voices > 1) {
      const mine = undoOf(n).find(v => v.by === a.by && v.rev === a.rev);
      if (mine) {
        if (sameAnswer(mine, a)) return { ...result, queued: mine, pending: true };
        throw fail("clash", "an answer is pending; wait or undo it");
      }
    } else if (n.queued) {
      if (sameAnswer(n.queued, a)) return { ...result, queued: n.queued, pending: true };
      throw fail("clash", "an answer is pending; wait or undo it");
    }
    if (!given.instead && n.state === "settled" && n.answers.some(prev => sameAnswer(prev, a))) {
      return { ...result, did: n.did, answers: n.answers };
    }
    if (given.instead ? n.state !== "settled" : !["below","open"].includes(n.state)) {
      const prev = n.answers.at(-1);
      if (n.state === "settled" && prev) {
        throw fail("state", `${prev.by} settled N${n.id}: ${prev.choice ?? prev.text}. To change that: swarm settle N${n.id} … --instead`);
      }
      throw fail("state", `N${n.id} is not in the expected state (${n.state})`);
    }
    const page = given.defer || caller.csrf || caller.surface === "web" || caller.surface === "phone";
    if (!given.instead && n.form !== "read" && page) {
      const queued = { ...a, ...callerAuthority(caller), due: a.at + hub.setting("undoFor") * 1000 };
      if (voices > 1) save(hub, n, { body: withUndo({ ...n.body, returned: undefined }, [...undoOf(n), queued]) });
      else save(hub, n, { queued, body: { ...n.body, returned: undefined } });
      return { ...result, queued, pending: true };
    }
    return commitNotice(hub, n, a, caller);
  });
}

function release(hub, n, a, ordinal, did) {
  for (const { task: id } of hub.store.all("SELECT task FROM edge WHERE needs=?", "N" + n.id)) {
    const task = hub.tables.task.get(id);
    if (task && !["done", "dropped"].includes(task.state)) deliver(hub, n, a, ordinal, did, task);
  }
}

function finish(hub, n, a, type, caller, answers, how) {
  const did = { action: null, ready: [], pending: [], carried: [] };
  const action = how === "vetoed" ? { action: how } : applySourceAction(hub, n, a, type, caller, { did, ordinal: answers.length });
  did.action = action.action;
  save(hub, n, { state: "settled", queued: null, settled: hub.now(), how, answers, did, ...(n.body?.undo ? { body: withUndo(n.body, []) } : {}) });
  if (n.body.nextBatch) {
    const next = hub.tables.notice.get(n.body.nextBatch);
    if (next?.state === "queued") {
      if (action.action === "plan.changed" || how === "vetoed") expireOne(hub, next, "The plan needs revision.");
      else {
        const promoteNow = hub.now(), nextType = getNoticeType(hub, next.type, next.v);
        const live = next.lies ? leaderAbove(hub, next.by, next.zone, { isHalted: hub.modules.human.halted }) : null;
        const lies = live?.name ?? null, state = lies ? "below" : "open";
        const nextBody = { ...next.body };
        const due = nextBody.dueSpan != null ? promoteNow + nextBody.dueSpan : next.due;
        const autoClimb = nextBody.autoClimb ?? (nextBody.climbAt != null);
        delete nextBody.dueSpan;
        delete nextBody.autoClimb;
        nextBody.climbAt = lies && autoClimb ? promoteNow + hub.setting("climbAfter") * MINUTE : null;
        const trail = lies === next.lies ? next.trail : [...next.trail, { at: promoteNow, with: lies ?? next.person ?? "pending" }];
        const urgent = next.urgent || (isDueSoonAuto({ form: nextType.form, due, body: nextBody }, promoteNow) ? "due-1h" : null);
        announceRaised(hub, save(hub, next, { state, lies, due, urgent, body: nextBody, trail }), { name: "hub", role: "hub" });
      }
    }
  }
  release(hub, n, a, answers.length, did);
  if (type.is("question") && a.how !== "silence" && a.how !== "below" && a.proof)
    deliver(hub, n, a, answers.length, did);
  const letter = action.letter ?? sendAnswerLetter(hub, n, a, { ready: did.ready, entryId: did.entry?.slice(1) });
  if (letter != null) did.letter = letter;
  if (a.keep) did.standing = createStanding(hub, {
    person: a.by, type, mode: a.keep, place: a.place ?? n.zone, answer: a.choice ?? a.text, data: n.data,
    noticeId: n.id, most: a.most, ends: a.ends, end: a.end, proof: a.proof
  }, caller).id;
  hub.tables.notice.set(n.id, { did });
  hub.emit("notice.settled", {
    ref: "notice/" + n.id, zone: n.zone, by: a.by,
    ...(n.type === "access" && { class: "access" }),
    data: { type: n.type, to: n.to, how, choice: a.choice, by: a.by, with: n.by, did }
  });
  hub.count("human.settled." + how, 1, { zone: n.zone ?? undefined });
  if (a.proof === "terminal" && !["below","silence","standing"].includes(how)) echoTerminalAnswer(hub, n, a, caller);
  const targets = [...new Set(did.pending.map(p => p.to))];
  const statusLine = targets.length ? `Answer saved, on its way to ${targets.join(", ")}` : null;
  return { id: n.id, state: "settled", how, did, answers, standing: did.standing, statusLine };
}

/** Refusals that a person can understand. Anything else is a fault of the program and is reported as one. */
const REFUSED = new Set(["state", "usage", "clash", "right", "missing", "content", "person", "old", "again"]);
/** An answer that could not take effect goes back to whoever gave it, with the reason; the question stays open. */
function comeBack(hub, n, { by, choice, text }, why) {
  save(hub, n, { queued: null, body: { ...n.body, returned: { by, choice, text, why } } });
  return { id: n.id, state: n.state, cleared: true, reason: why };
}

export function commitNotice(hub, n, a, caller, { queued = false } = {}) {
  const type = getNoticeType(hub, n.type, n.v);
  if (type.aside) throw fail("state", type.aside);
  if (type.take("proof") === "touch" && a.proof !== "touch") throw fail("person", "Confirm this answer with a passkey.");
  if (queued || n.queued) {
    try {
      authorize(hub, n, type, caller, false, true);
      if (a.rev !== n.rev) throw fail("clash", "notice changed during undo");
    } catch (error) {
      if (!["right","person","clash"].includes(error.code)) throw error;
      return comeBack(hub, n, a, error.message);
    }
  }
  const stored = stripTransient(a);
  const answers = [...n.answers];
  const voices = type.take("voices") ?? 1;
  if (stored.instead) {
    const prior = answers.find(v => v.rev === n.rev && v.by === stored.by && v.instead);
    if (prior && !sameVote(prior, stored)) throw fail("clash", "this person has already voted");
    if (!prior) answers.push(stored);
    const eligible = answers.filter(v => v.rev === n.rev && v.instead && sameVote(v, stored) && v.how !== "silence" &&
      v.by !== "hub" && canPersonAct(hub, v.by, required(n)));
    const votes = new Set(eligible.map(v => v.by)).size;
    if (votes < voices) {
      save(hub, n, { queued: null, answers });
      return { id: n.id, state: n.state, corrected: false, votes, needed: voices, answers };
    }
    const correction = applyCorrection(hub, n, stored, type, caller);
    save(hub, n, { answers, did: { ...n.did, correction } });
    hub.emit("notice.corrected", { ref: "notice/" + n.id, zone: n.zone, by: stored.by,
      data: { how: stored.how, choice: stored.choice, by: stored.by, did: correction } });
    hub.count("human.corrected", 1, { zone: n.zone ?? undefined });
    let statusLine = null;
    if (correction?.withdrawn) {
      const w = correction.withdrawn;
      const zh = hub.setting("userLanguage") === "zh";
      const item = w.thing ? `${w.case} (${w.thing})` : w.case;
      const readers = w.readers?.length ? w.readers.join(", ") : (zh ? "无人读取" : "none");
      statusLine = zh ? `已撤回 ${item}；已读：${readers}` : `Withdrew ${item}; readers: ${readers}`;
    }
    return { id: n.id, state: "settled", corrected: true, did: correction, answers, ...(statusLine && { statusLine }) };
  }
  if (!isStillCurrent(hub, n, type)) return expireOne(hub, n, "source is no longer current");
  const prior = answers.find(v => v.by === stored.by && v.rev === n.rev && !v.instead);
  if (!prior) answers.push(stored);
  else if (!sameAnswer(prior, a)) throw fail("clash", "this person has already voted");
  const how = voices > 1 && veto.has(a.choice) ? "vetoed" : a.how;
  if (voices > 1 && how !== "vetoed") {
    const eligible = answers.filter(v => v.rev === n.rev && !v.instead && v.how !== "silence" && v.by !== "hub" &&
      sameVote(v, a) && canPersonAct(hub, v.by, required(n)));
    const votes = new Set(eligible.map(v => v.by)).size;
    if (votes < voices) {
      save(hub, n, { queued: null, answers });
      return { id: n.id, state: "open", votes, needed: voices, answers };
    }
  }
  try {
    return hub.isolate("notice.settle", undefined, () => finish(hub, n, a, type, caller, answers, how));
  } catch (error) {
    if (error.code === "state" && !isStillCurrent(hub, n, type)) return expireOne(hub, n, error.message);
    if ((queued || n.queued) && REFUSED.has(error.code)) return comeBack(hub, n, a, error.message);
    throw error;
  }
}
