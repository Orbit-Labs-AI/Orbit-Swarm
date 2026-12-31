/** Orders -> requests + numbered requirement points (H5 / S/human.md §4.8 & §4.9). */
import { createHash, randomUUID } from "node:crypto";
import { check as guardCheck } from "../../core/guard.mjs";
import { inline } from "../../core/object.mjs";
import { firstOf, short } from "../../core/text.mjs";
import { boundary, chiefOf, leadOf } from "../../core/address.mjs";
import { artifactOf } from "../context.mjs";
import { post } from "../message.mjs";
import { addTask, move, taskOf } from "../task.mjs";
import { budgetOf } from "../task/fields.mjs";
import { zoneOf } from "../zone.mjs";
import { appendPoints, isPerson, seedPoints } from "./point.mjs";
import { pointsOf, ready, TERMINAL_MARKS } from "./progress.mjs";
import { splitPoints } from "./split.mjs";
import { fail, parseSpan } from "./types.mjs";
import { expireNotices } from "./notice.mjs";
import { localHubId } from "./standing.mjs";
import { raiseNotice } from "./raise.mjs";
import { findTechnical } from "./words.mjs";

const DAY = 86_400_000;

const wordsSeg = new Intl.Segmenter(undefined, { granularity: "word" });

/** The number, dash or heading mark in front of a point. */
const MARK = /^(?:#{1,6}\s+|[-*•·–]\s+|[(（]?(?:\d{1,3}|[一二三四五六七八九十]{1,3})[.)）、．](?!\d)\s*)+/u;
/** What a request is called: its first sentence, or that of its first point. */
export function titleOfOrder(text) {
  const trimmed = String(text ?? "").trim().replace(MARK, "");
  if (!trimmed) return "";
  const [first] = firstOf(trimmed);
  if (first.length <= 90) return first;
  const end = wordsSeg.segment(first).containing(89)?.index;
  return (end ? first.slice(0, end).trimEnd() : [...first].slice(0, 80).join("")) + "…";
}

function runGuard(hub, text, caller) {
  const input = {
    where: "order",
    from: {
      name: caller.name ?? "user",
      person: caller.person ?? caller.name ?? "user",
      trust: caller.trust ?? "own",
      proof: caller.proof ?? null
    },
    text,
    self: true
  };
  return guardCheck(hub, input);
}

function currentTask(task) {
  if (task.era) throw fail("state", "choose work in the current chapter");
  return task;
}

function notifyReceiver(hub, task, receiver, body, fromName = "user") {
  post(hub, {
    from: { name: fromName, role: "hub", zone: task.zone },
    task: task.id,
    kind: "notice",
    urgent: true,
    to: [receiver.name],
    text: `T${task.number}: ${body}`
  });
}

function resolveFiles(hub, files) {
  const list = Array.isArray(files) ? files : files ? [files] : [];
  const resolved = [];
  for (const raw of list) {
    if (!raw) continue;
    const art = artifactOf(hub, String(raw));
    if (art.era) throw fail("state", "choose a file in the current chapter");
    resolved.push({ id: art.id, v: art.v ?? art.version ?? 1 });
  }
  return resolved;
}

function orderSignature({ submitter, zone, target, fileVersions, request, text, look, budget, due }) {
  return createHash("sha256").update(JSON.stringify({
    submitter,
    zone: zone ?? null,
    target: target ?? null,
    files: fileVersions,
    request: request ?? null,
    text,
    look: Boolean(look),
    budget: budget ?? null,
    due: due ?? null
  })).digest("hex");
}

function receiptOf(task, to = task.spec?.to, points = null, extra = {}) {
  const { replayed, joined, ...visible } = extra;
  const out = {
    id: task.id,
    n: task.number,
    to: to ?? task.spec?.to ?? "plan",
    ...(points ? { points: points.map(p => ({ n: p.n, v: p.v ?? 1, words: p.words })) } : {}),
    ...visible
  };
  if (replayed) Object.defineProperty(out, "replayed", { value: true, enumerable: false });
  if (joined) Object.defineProperty(out, "joined", { value: true, enumerable: false });
  return out;
}

function followOrder(hub, requestRef, text, key, caller, signature) {
  const task = currentTask(taskOf(hub, requestRef));
  if (task.kind !== "request") throw fail("usage", "choose a request to write to");
  if (task.state === "dropped") throw fail("state", "choose a request that has not been dropped");
  if (task.zone && hub.tables.zone.get(task.zone)?.state === "closed")
    throw fail("state", "no one is available for this request; give a new order");
  const actor = caller.person ?? caller.name;
  const spec = task.spec ?? {};
  const earlier = Array.isArray(spec.updates) ? spec.updates : [];
  const known = earlier.find(u => u.key === key);
  if (known) {
    if (known.by && known.by !== actor) throw fail("right", "this key belongs to another person's note");
    if (known.text !== text) throw fail("clash", "this key already identifies a different note");
    return receiptOf(task, known.to, null, { replayed: true });
  }

  const appended = appendPoints(hub, task.id, text, actor);
  const liveOf = row => {
    let cur = row;
    for (let i = 0; cur?.ended && cur.after && i < 16; i++) cur = hub.tables.session.get(cur.after);
    return cur && !cur.ended ? cur : null;
  };
  const assignedRows = [...new Set([task.owner, spec.recipient, spec.planner].filter(Boolean))]
    .map(name => hub.tables.session.get(name)).filter(Boolean);
  const liveAssigned = assignedRows.map(liveOf).find(Boolean) ?? null;
  const zoneChief = task.zone ? liveOf(chiefOf(hub, task.zone)) : null;
  const livePlanner = hub.tables.session.first(
    "WHERE task=? AND role='plan' AND ended IS NULL AND era IS NULL ORDER BY since DESC", task.id
  ) ?? (task.zone ? hub.tables.session.first(
    "WHERE zone=? AND role='plan' AND ended IS NULL AND era IS NULL ORDER BY since DESC", task.zone
  ) : null);
  const boardLead = (!task.zone || !boundary(hub, task.zone)) ? liveOf(leadOf(hub)) : null;
  const liveReceiver = liveAssigned
    ?? zoneChief
    ?? livePlanner
    ?? boardLead
    ?? null;
  const deadStanding = !liveReceiver
    ? assignedRows.find(r => r.role === "lead" || r.role === "coord") ?? null
    : null;
  const receiver = liveReceiver ?? deadStanding;
  const to = liveReceiver ? liveReceiver.role : deadStanding ? "queued" : "plan";
  const updates = [...earlier, { key, by: actor, text, to, points: appended.points.map(p => p.n), signature, at: hub.now() }];
  hub.modules.task.updateRequest(hub, task.number, updates, actor, { needsPlan: !liveReceiver });
  expireNotices(hub, "task/" + task.id, "The plan changed.");

  if (receiver) {
    const pointLines = appended.points.map(p => `${p.n}. ${p.words}`).join("\n");
    notifyReceiver(hub, task, receiver, `One more thing from ${actor}: ${text}${pointLines ? "\nNew points:\n" + pointLines : ""}`, actor);
  }
  hub.touch("task/" + task.id);
  return receiptOf(task, to, appended.points);
}

export function placeOrder(hub, opts = {}, caller = { name: "user", person: "user", role: "user", proof: "terminal", final: true }) {
  const prepared = prepareOrder(hub, opts, caller);
  return typeof prepared === "function" ? prepared() : prepared.then(save => save());
}

export function prepareOrder(hub, opts, caller) {
  if (!hub.owner) {
    throw fail("right", "only the local owner can place an order");
  }
  if (!caller || !isPerson(caller)) {
    throw fail("person", "only the owner or an authorized person can place an order");
  }
  const rawText = opts.text === "-" ? caller.stdin : opts.text;
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw fail("usage", "write an order describing what you want");
  }
  if (opts.key !== undefined && (typeof opts.key !== "string" || !/^[\w-]{1,90}$/.test(opts.key))) {
    throw fail("usage", "invalid request key");
  }

  const guarded = runGuard(hub, rawText, caller);
  if (guarded.action === "refuse") {
    throw fail("usage", guarded.say || "order text cannot be accepted");
  }
  if (guarded.action === "hold") {
    throw fail("content", guarded.say || "order text is held for review");
  }
  if (guarded.action === "mask" && !opts.confirmed) {
    return () => ({
      confirm: true,
      masked: true,
      sanitized: guarded.text,
      say: "A secret was removed from your order; confirm the sanitized copy before submitting."
    });
  }
  const text = guarded.action === "pass" ? rawText : guarded.text;

  if (opts.dry || caller.dry) {
    const split = splitPoints(text);
    return () => ({
      dry: true,
      preview: true,
      title: titleOfOrder(text),
      points: split.points,
      headings: split.headings,
      masked: guarded.action === "mask"
    });
  }

  const target = opts.task ? currentTask(taskOf(hub, opts.task)) : null;
  const zone = opts.zone ?? target?.zone ?? null;
  if (target?.zone && zone !== target.zone) throw fail("usage", "the task belongs to another zone");
  if (zone) zoneOf(hub, zone);
  const record = save => () => commitOrder(hub, opts, caller, text, zone, save);
  if (opts.request || Buffer.byteLength(text) <= inline) return record();
  const path = (zone ?? "swarm") + ":/orders/" + randomUUID() + ".md";
  return hub.modules.context.write(hub, { type: "doc", title: titleOfOrder(text), text, path }, { ...caller, commit: record });
}

function commitOrder(hub, opts, caller, text, zone, save) {
  const actor = caller.person ?? caller.name;
  const now = hub.now();
  const due = opts.due != null
    ? (typeof opts.due === "number" ? opts.due : now + parseSpan(opts.due))
    : null;
  const budget = opts.budget != null ? String(opts.budget).trim() : null;
  const parsedBudget = budget ? budgetOf(budget) : null;
  const look = Boolean(opts.look);

  return hub.tx(() => {
    const target = opts.task ? currentTask(taskOf(hub, opts.task)) : null;
    if (target?.zone && zone !== target.zone) {
      throw fail("usage", "the task belongs to another zone");
    }
    if (zone) zoneOf(hub, zone);

    const fileVersions = resolveFiles(hub, opts.file ?? opts.files);
    const sig = orderSignature({
      submitter: actor,
      zone,
      target: target?.id ?? null,
      fileVersions,
      request: opts.request ?? null,
      text,
      look,
      budget,
      due
    });
    const key = opts.key ?? sig;

    if (opts.request) {
      return followOrder(hub, opts.request, text, key, caller, sig);
    }

    // Check idempotent key replay first (even after completion, S/human.md §4.8 & P22).
    const byKey = hub.tables.task.first(
      "WHERE kind = 'request' AND era IS NULL AND json_extract(spec, '$.order') = ?",
      key
    );
    if (byKey) {
      const ownerOfReq = byKey.spec?.orderer ?? byKey.by;
      if (ownerOfReq !== actor) {
        throw fail("right", "this key belongs to another person's request");
      }
      if (byKey.spec?.signature !== sig) {
        throw fail("clash", "this key already identifies a different request");
      }
      return receiptOf(byKey, byKey.spec?.to, pointsOf(hub, byKey.id), {
        replayed: true,
        ...(byKey.spec?.wordsArtifact ? { wordsArtifact: byKey.spec.wordsArtifact } : {}),
        look: Boolean(byKey.spec?.look)
      });
    }

    // 24h dedup of identical active orders by the SAME authenticated submitter + params.
    const dup = hub.tables.task.first(
      `WHERE kind = 'request' AND era IS NULL AND state NOT IN ('done', 'dropped')
       AND created >= ? AND json_extract(spec, '$.signature') = ?`,
      now - DAY, sig
    );
    if (dup && (dup.spec?.orderer ?? dup.by) === actor) {
      return receiptOf(dup, dup.spec?.to, pointsOf(hub, dup.id), {
        joined: true,
        ...(dup.spec?.wordsArtifact ? { wordsArtifact: dup.spec.wordsArtifact } : {}),
        look: Boolean(dup.spec?.look)
      });
    }

    const entry = save?.();
    if (entry && (entry.state !== "head" || entry.version !== 1))
      throw fail("content", "The full order could not be saved. Review the text and try again.");
    const wordsArtifact = entry?.id;

    const receiver = zone ? chiefOf(hub, zone) : leadOf(hub);
    const note = [
      target && "About T" + target.number,
      ...fileVersions.map(f => "See library file A" + f.id)
    ].filter(Boolean).join(". ");

    const spec = {
      orderer: actor,
      words: wordsArtifact ? short(text, 2000) : text,
      ...(wordsArtifact ? { wordsArtifact, wordsBytes: Buffer.byteLength(text) } : {}),
      order: key,
      signature: sig,
      target: target?.id,
      file: fileVersions[0]?.id,
      files: fileVersions.length ? fileVersions : undefined,
      note: note || undefined,
      look,
      budget: budget || undefined,
      ...(parsedBudget ? { limits: { budget: parsedBudget } } : {}),
      recipient: receiver?.name,
      to: receiver?.role ?? "plan"
    };

    const row = addTask(hub, {
      kind: "request",
      title: titleOfOrder(text),
      zone,
      priority: 1,
      state: "doing",
      owner: receiver?.name ?? null,
      due: due ?? undefined,
      spec
    }, actor);

    const seeded = seedPoints(hub, row.id, text, actor);
    hub.count("human.ordered", 1, { zone: zone ?? undefined });
    hub.emit("request.taken", {
      ref: "task/" + row.id,
      zone,
      by: actor,
      data: { request: row.id, points: seeded.points.length, look }
    });

    if (!receiver) {
      hub.modules.task?.planOrder?.(hub, row);
    } else {
      const summary = [
        `Order from ${actor}. ${note}`.trim(),
        text.length <= 1900 ? text : short(text, 1800),
        `Points: ${seeded.points.length}. See swarm task show T${row.number} for the full order. Load the book with --request T${row.number}.`
      ].join("\n");
      notifyReceiver(hub, row, receiver, summary, actor);
    }

    return receiptOf(row, spec.to, seeded.points, {
      ...(wordsArtifact ? { wordsArtifact } : {}),
      look
    });
  });
}

/**
 * When a request's live points are all done/agreed, raise a pinned finished review notice (§4.9).
 * Pins exact point versions and result identities so any later change invalidates the stale batch.
 */
export function raiseFinishedReview(hub, requestRef) {
  const req = typeof requestRef === "string" ? hub.tables.task.get(requestRef) : requestRef;
  if (!req || req.kind !== "request") return null;
  const pts = pointsOf(hub, req.id);
  if (!pts.every(ready)) return null;

  const decidedWithout = hub.store.all(
    `SELECT id, title, how, answers FROM notice
     WHERE state = 'settled' AND how IN ('below', 'silence', 'standing', 'deputy')
     AND (zone IS ? OR about LIKE ?) ORDER BY settled DESC LIMIT 20`,
    req.zone ?? null, `%${req.id}%`
  ).map(n => ({
    id: n.id,
    title: n.title,
    how: n.how,
    choice: n.answers ? JSON.parse(n.answers).at(-1)?.choice ?? null : null
  }));

  const zh = hub.setting("userLanguage") === "zh";
  const title = zh ? req.zh ?? req.title : req.title;
  const readable = title && [...title].length <= 68 && !findTechnical(title) && (!zh || /\p{Script=Han}/u.test(title));
  const subject = readable ? title : zh ? "刚完成的工作" : "the completed work";
  return raiseNotice(hub, {
    type: "finished",
    source: "task/" + req.id,
    zone: req.zone ?? null,
    about: ["task/" + req.id],
    to: [req.spec?.orderer ?? req.by ?? "user"],
    title: zh ? "请验收" + subject : "Review " + subject,
    link: "#/tasks?open=" + encodeURIComponent("task/" + req.id),
    decidedWithout, pinnedPoints: pts,
    data: { request: req.id }
  }, { name: "hub", role: "hub" });
}

function hasPendingReviewPoint(pts) {
  return pts.some(p => p.accepted == null && !(TERMINAL_MARKS.has(p.mark) && p.agreed != null));
}

function pinnedMatchesLive(pinned, live) {
  if (!Array.isArray(pinned) || pinned.length !== live.length) return false;
  const byN = new Map(pinned.map(p => [p.n, p]));
  if (byN.size !== live.length) return false;
  for (const p of live) {
    const pin = byN.get(p.n);
    if (!pin || pin.v !== p.v) return false;
    if (["words", "mark", "result", "tasks", "see", "proof"].some(k =>
      k in pin && JSON.stringify(pin[k]) !== JSON.stringify(p[k]))) return false;
  }
  return true;
}

export function syncRequestReview(hub, requestRef) {
  const req = typeof requestRef === "string" ? hub.tables.task.get(requestRef) : requestRef;
  if (!req || req.kind !== "request" || req.era) return null;
  if (hub.ledger && !hub.ledger.owns("task", req)) return null;
  const source = "task/" + req.id;
  const open = hub.tables.notice.all(
    "WHERE state IN ('below','open','back') AND era IS NULL AND hub=? AND type='finished' AND source=?",
    localHubId(hub), source
  );
  if (req.state === "dropped") {
    if (open.length) expireNotices(hub, source, "The plan changed.");
    return null;
  }
  const pts = pointsOf(hub, req.id);
  if (!pts.length) {
    if (req.state === "done") return open[0] ?? raiseFinishedReview(hub, req);
    if (open.length) expireNotices(hub, source, "The plan changed.");
    return null;
  }
  const needsReview = pts.every(ready) && hasPendingReviewPoint(pts);
  if (!needsReview) {
    if (open.length) expireNotices(hub, source, "The plan changed.");
    return null;
  }
  if (open.length) {
    const current = open[0];
    if (pinnedMatchesLive(current.body?.pinnedPoints, pts)) return current;
    expireNotices(hub, source, "The plan changed.");
  }
  return raiseFinishedReview(hub, req);
}
