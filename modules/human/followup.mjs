import { post } from "../message.mjs";
import { commitNotice, queuedCaller } from "./answer.mjs";
import { recordPersonLook } from "./bell.mjs";
import { announce, currentNotice, expireOne, readRow, save, undoOf, withUndo } from "./notice.mjs";
import { isStillCurrent, sourceFor } from "./notice-actions.mjs";
import { assertHumanProof } from "./proof.mjs";
import { isCompleteStructuredPermission, isStandingLifted, localHubId } from "./standing.mjs";
import { fail, getNoticeType, parseSpan } from "./types.mjs";
import { canPersonAct, canSeeNotice, leaderAbove } from "./who.mjs";

const MINUTE = 60_000, DAY = 86_400_000;

function asked(n, caller) {
  assertHumanProof(caller);
  const actor = caller.person ?? caller.name;
  if (caller.role !== "user" && !n.to.includes(actor)) throw fail("right", `only the person asked may change N${n.id}`);
  return actor;
}

function pending(hub, id, caller, run) {
  return hub.tx(() => {
    const n = currentNotice(hub, id, caller);
    if (n.queued || undoOf(n).length) throw fail("clash", "an answer is pending; wait or undo it");
    return run(n, hub.now());
  });
}

export function noticeUndo(hub, ref, caller) {
  return hub.tx(() => {
    const n = currentNotice(hub, ref, caller);
    if (n.state === "settled") throw fail("state", `this took effect at ${new Date(n.settled).toISOString()} and can only be corrected: --instead`);
    const who = asked(n, caller), undo = undoOf(n);
    if (n.queued) {
      if (who !== n.queued.by) throw fail("right", "only whoever sent the pending answer can undo it");
      if (n.queued.due <= hub.now()) throw fail("state", "the undo window has passed; correct it with --instead");
      save(hub, n, { queued: null });
      return { id: n.id, undone: true, state: n.state };
    }
    if (!undo.length) throw fail("state", "no pending answer to undo");
    const mine = undo.find(v => v.by === who);
    if (!mine) throw fail("right", "only whoever sent the pending answer can undo it");
    if (mine.due <= hub.now()) throw fail("state", "the undo window has passed; correct it with --instead");
    save(hub, n, { body: withUndo(n.body, undo.filter(v => v !== mine)) });
    return { id: n.id, undone: true, state: n.state };
  });
}

export function noticeLater(hub, ref, when, caller) {
  return pending(hub, ref, caller, (n, now) => {
    asked(n, caller);
    if (n.state !== "open") throw fail("state", "only an open notice can be deferred");
    const rest = typeof when === "number" ? when : now + parseSpan(when);
    if (!Number.isSafeInteger(rest) || rest <= now) throw fail("usage", "defer time must be in the future");
    save(hub, n, { rest });
    return { id: n.id, state: n.state, rest };
  });
}

export function noticeBack(hub, ref, question, caller) {
  return pending(hub, ref, caller, (n, now) => {
    const by = asked(n, caller), text = question.trim();
    if (!text) throw fail("usage", "write the follow-up question");
    if (n.state !== "open") throw fail("state", "only an open notice can be sent back with a question");
    const talk = [...(n.body.talk ?? []), { at: now, by, text, kind: "question" }];
    const pausedRemaining = n.due == null ? null : Math.max(0, n.due - now);
    save(hub, n, { state: "back", due: null, wake: null, body: { ...n.body, talk, pausedRemaining } });
    post(hub, { from: { name: by, role: "user", zone: n.zone }, to: [n.by], zone: n.zone,
      kind: "question", urgent: true, text: `Follow-up on N${n.id} (${n.title}): ${text}` });
    announce(hub, "back", n, by, n.by);
    hub.count("human.back", 1, { zone: n.zone ?? undefined });
    return { id: n.id, state: "back", pausedRemaining };
  });
}

export function resumeFromBack(hub, ref, text, caller) {
  return pending(hub, ref, caller, (n, now) => {
    if (n.state !== "back") throw fail("state", "notice is not waiting on a follow-up answer");
    const talk = [...n.body.talk, { at: now, by: caller.name, text: text.trim(), kind: "answer" }];
    const due = n.body.pausedRemaining == null ? null : now + n.body.pausedRemaining;
    save(hub, n, { state: "open", due, body: { ...n.body, talk, pausedRemaining: null } });
    return { id: n.id, state: "open", due };
  });
}

export function noticePass(hub, ref, { to, why, recommend }, caller) {
  return pending(hub, ref, caller, (n, now) => {
    const body = { ...n.body }, trail = [...n.trail];
    if (n.state === "below" && !to) {
      if (!["hub","user"].includes(caller.role) && caller.name !== n.lies) {
        throw fail("right", `only ${n.lies} can pass N${n.id} up`);
      }
      if (why || recommend) body.second = { by: caller.name, recommend: recommend ?? body.recommend, because: why };
      const next = trail.length < 2 && leaderAbove(hub, caller.name, n.zone, {
        skip: new Set(trail.map(t => t.with)), isHalted: hub.modules.human.halted
      });
      const lies = next?.name ?? null, state = lies ? "below" : "open";
      body.climbAt = lies ? now + hub.setting("climbAfter") * MINUTE : null;
      trail.push({ at: now, with: lies ?? n.to[0] ?? "person", why });
      const row = save(hub, n, { state, lies, body, trail });
      announce(hub, "passed", row, caller.name, lies ?? n.to[0]);
      return { id: n.id, state, ...lies ? { lies } : { to: n.to } };
    }
    if (n.state !== "open") throw fail("state", "only an open notice can be passed to another person");
    const actor = asked(n, caller), target = to?.trim().replace(/^@/, "");
    if (!target) throw fail("usage", "specify a person to pass the notice to");
    const rule = getNoticeType(hub, n.type, n.v).take("to");
    if (rule?.length === 1 && rule[0] === "own") throw fail("right", "an owner-only decision cannot be passed to someone else");
    const right = n.form === "allow" ? "lead" : "work";
    if (!canPersonAct(hub, target, { zone: n.zone, right })) throw fail("right", `${target} cannot see this zone or lacks ${right} right`);
    const passReturnAt = now + Math.min(DAY, n.due > now ? Math.floor((n.due - now) / 2) : Infinity);
    Object.assign(body, { passReturnAt, passFrom: actor, passTo: target });
    trail.push({ at: now, with: target, why });
    const row = save(hub, n, { to: [target], person: target, body, trail });
    announce(hub, "passed", row, actor, target);
    return { id: n.id, state: "open", to: row.to, rev: row.rev, passReturnAt };
  });
}

export function noticeDrop(hub, ref, why, caller) {
  return hub.tx(() => {
    const n = currentNotice(hub, ref, caller);
    if (!["below","open","back"].includes(n.state)) throw fail("state", "notice is already closed");
    if (caller.name !== n.by && !["lead","user","hub"].includes(caller.role)) {
      throw fail("right", "only the asker or a leader can withdraw this notice");
    }
    return expireOne(hub, n, why.trim() || "withdrawn");
  });
}

export function noticeSeen(hub, ids, caller) {
  assertHumanProof(caller);
  const person = caller.person ?? caller.name, end = caller.end ?? "terminal", at = hub.now();
  return hub.tx(() => {
    const marked = [];
    for (const id of [ids].flat()) {
      const n = readRow(hub, id);
      if (!n || n.era || !canSeeNotice(hub, n, caller)) continue;
      hub.store.run(`INSERT INTO notice_seen(notice,person,end,rev,at) VALUES (?,?,?,?,?)
        ON CONFLICT(notice,person,end) DO UPDATE SET rev=excluded.rev, at=excluded.at`, n.id, person, end, n.rev, at);
      if (n.form === "read" && n.state === "open" && n.to.includes(person)) {
        save(hub, n, { seen: n.seen ?? at, state: "settled", settled: at, how: "seen" });
        hub.count("human.settled.seen", 1, { zone: n.zone ?? undefined });
        hub.emit("notice.settled", { ref: "notice/" + n.id, zone: n.zone, by: person, data: { type: n.type, to: n.to, how: "seen", by: person } });
      } else if (n.seen == null) hub.tables.notice.set(n.id, { seen: at });
      marked.push({ id: n.id, rev: n.rev });
    }
    if (marked.length) recordPersonLook(hub, person, { at, pageActive: Boolean(caller.csrf || ["web","phone"].includes(caller.surface)) });
    return { marked, at };
  });
}

function armDeputy(hub, rule) {
  if (!rule?.deputy) return;
  const key = "human/away/" + rule.id;
  if (isStandingLifted(hub, rule.id) || rule.until <= hub.now()) {
    hub.at(key, null);
    returnDelegatedNotices(hub, rule.person);
  } else hub.at(key, rule.until, () => returnDelegatedNotices(hub, rule.person));
}

export function resumeDeputies(hub) {
  for (const row of hub.tables.standing.all("WHERE deputy IS NOT NULL AND until>?", hub.now())) armDeputy(hub, row);
  for (const { person } of hub.store.all(`SELECT DISTINCT d.value AS person FROM notice n,json_each(n.body,'$.delegatedFrom') d
    WHERE n.hub=? AND n.state='open' AND n.era IS NULL AND NOT EXISTS(
      SELECT 1 FROM standing s WHERE s.deputy=d.key AND s.person=d.value AND s.until>?
      AND NOT EXISTS(SELECT 1 FROM standing t WHERE t.lifts=s.id))`, localHubId(hub), hub.now())) returnDelegatedNotices(hub, person);
}

export const deputyChanged = { at: () => "each", run(hub, { data }) { armDeputy(hub, hub.tables.standing.get(data.id)); } };

export function returnDelegatedNotices(hub, person) {
  return hub.tx(() => {
    const delegated = hub.tables.notice.all(`WHERE state='open' AND era IS NULL AND
      hub=? AND EXISTS(SELECT 1 FROM json_each(body,'$.delegatedFrom') WHERE value=?)`, localHubId(hub), person);
    for (const n of delegated) {
      const map = n.body.delegatedFrom;
      const to = [...new Set(n.to.map(name => map[name] === person ? person : name))];
      for (const name of Object.keys(map)) if (map[name] === person) delete map[name];
      const body = { ...n.body, delegatedFrom: Object.keys(map).length ? map : undefined };
      save(hub, n, { to, person: to[0], body });
    }
    return delegated.length;
  });
}

function silence(hub, n, now) {
  const type = getNoticeType(hub, n.type, n.v), root = type.rootType ?? type.id;
  if (root === "question" && !n.body.vote && !n.body.sleepGrace && now - n.due > 2 * MINUTE) {
    return save(hub, n, { due: now + 10 * MINUTE, body: { ...n.body, sleepGrace: true } });
  }
  if (root === "permission") {
    sourceFor(hub, type, n)?.timeout?.(hub, n);
    if (!isStillCurrent(hub, n, type) || !isCompleteStructuredPermission(n.data)) {
      return expireOne(hub, n, "permission timed out; command did not run");
    }
    return save(hub, n, { due: null, body: { ...n.body, permitExpired: true, note: "The command did not run." } });
  }
  if (root === "device") return expireOne(hub, n, "Device confirmation expired.");
  if (type.take("proof") === "touch") return save(hub, n, { due: null, wake: null });
  if (n.form === "read") return save(hub, n, { state: "settled", settled: now, how: "silence" });
  const choice = n.body.silence;
  if (choice === "drop") return expireOne(hub, n, "dropped on silence");
  if (choice !== "no" && !(n.form === "decide" && choice === n.body.recommend)) return save(hub, n, { wake: null });
  return commitNotice(hub, n, { rev: n.rev, choice, text: choice === "no" ? "timed out" : "",
    how: "silence", by: "hub", end: "hub", proof: null, at: now, took: 0 }, { name: "hub", role: "hub" });
}

export function tickNoticeWake(hub, id) {
  return hub.tx(() => {
    let n = readRow(hub, id);
    const now = hub.now();
    if (!n || n.era || n.wake == null || n.wake > now) return;
    if (n.queued) {
      const result = commitNotice(hub, n, n.queued, queuedCaller(n.queued), { queued: true });
      if (!result.cleared && !result.needed) return result;
      n = readRow(hub, id);
    }
    for (const vote of undoOf(n).filter(v => v.due <= now)) {
      const current = readRow(hub, id);
      if (!current || current.era || !["below","open","back"].includes(current.state)) break;
      const rest = undoOf(current).filter(v => v.by !== vote.by);
      const body = withUndo(current.body, rest);
      save(hub, current, { body });
      const result = commitNotice(hub, { ...current, body }, vote, queuedCaller(vote), { queued: true });
      n = readRow(hub, id);
      if (!result.cleared && !result.needed) return result;
    }
    if (n.state === "below" && n.body.climbAt && n.body.climbAt <= now) {
      noticePass(hub, n.id, {}, { name: n.lies ?? "hub", role: "hub" });
      n = readRow(hub, id);
    }
    if (n.rest && n.rest <= now) n = save(hub, n, { rest: null });
    if (n.body.passReturnAt && n.body.passReturnAt <= now) {
      const seen = hub.store.value("SELECT 1 FROM notice_seen WHERE notice=? AND person=? AND rev=?", n.id, n.body.passTo, n.rev);
      const back = !seen && n.body.passFrom;
      const audience = back ? { to: [...new Set([back, ...n.to])] } : {};
      n = save(hub, n, { ...audience, body: { ...n.body, passReturnAt: null } });
    }
    if (n.state !== "back" && n.due && n.due <= now && !undoOf(n).length) return silence(hub, n, now);
  });
}
