import { boundary, chiefOf, leadOf } from "../../core/address.mjs";
import { oneOf } from "../../core/text.mjs";

import { post, tell } from "../message.mjs";
import { addTask, clearStartFailures, move, taskOf } from "../task.mjs";
import { pin } from "../task/sheet.mjs";
import { splitPoints } from "./split.mjs";
import { covers, reviewBatch, tasksOfRequest, TERMINAL_MARKS } from "./progress.mjs";
import { workHome } from "./conditions.mjs";
import { fail } from "./types.mjs";
import { canPersonAct, leaderAbove } from "./who.mjs";

export const POINT_SQL = `
CREATE TABLE IF NOT EXISTS point (
  request TEXT NOT NULL, n TEXT NOT NULL, v INTEGER NOT NULL, words TEXT NOT NULL,
  "from" INTEGER, "to" INTEGER, under TEXT, reading TEXT,
  mark TEXT, why TEXT, instead TEXT, same TEXT,
  by TEXT NOT NULL, at INTEGER NOT NULL, agreed INTEGER, accepted INTEGER,
  PRIMARY KEY (request, n, v)
) WITHOUT ROWID;
`;

export function isPerson(caller) {
  if (!caller || caller.agent) return false;
  return caller.role === "user" || Boolean(caller.proof) || Boolean(caller.final);
}


function requestOf(hub, ref) {
  const task = taskOf(hub, ref);
  if (task.kind !== "request") throw fail("usage", `${ref} is not a request`);
  if (task.era) throw fail("state", "choose a request in the current chapter");
  return task;
}


function latest(hub, request, n, base) {
  const row = hub.tables.point.first("WHERE request=? AND n=? ORDER BY v DESC", request, String(n));
  if (!row) throw fail("usage", `there is no point ${n} on ${request}`);
  if (base != null && row.v !== base) throw fail("clash", `point ${n} has changed (expected version ${base}, now ${row.v}); read it again`);
  return row;
}

function announce(hub, kind, { request, n, v, mark }, by, zone, extra) {
  hub.emit("point." + kind, { ref: `point/${request}/${n}`, zone, by, data: { request, n, v, mark, ...extra } });
  hub.count("human.point." + (mark || "open"), 1, { zone: zone ?? undefined });
}

export function seedPoints(hub, request, text, by, { startIndex = 0 } = {}) {
  const { points, headings } = splitPoints(text);
  const at = hub.now();
  return hub.tx(() => ({
    headings,
    points: points.map(p => {
      const n = p.n.replace(/^\d+/, top => String(Number(top) + startIndex));
      const row = { request, n, v: 1, words: p.words, from: p.from, to: p.to, under: p.under ?? null, at };
      hub.tables.point.add({ ...row, by });
      return row;
    })
  }));
}

export function appendPoints(hub, request, text, by) {
  return hub.tx(() => {
    const startIndex = hub.store.value("SELECT max(CAST(n AS INTEGER)) FROM point WHERE request=?", request) ?? 0;
    const added = seedPoints(hub, request, text, by, { startIndex });
    for (const row of added.points) announce(hub, "added", row, by);
    return added;
  });
}

export function importBookPoints(hub, ref, points = [], by = "user", { agreed = false } = {}) {
  const req = typeof ref === "string" ? hub.tables.task.get(ref) : ref;
  const request = req?.id ?? ref, now = hub.now();
  return hub.tx(() => {
    const inserted = [];
    for (const p of points) {
      const n = String(p.n ?? "").trim(), words = String(p.words ?? p.text ?? "").trim();
      if (!n || !words) continue;
      const v = Number.isInteger(p.v) && p.v > 0 ? p.v : 1;
      const mark = TERMINAL_MARKS.has(p.mark) ? p.mark : null, why = p.why ?? p.reason ?? null;
      const { changes } = hub.store.run(`INSERT INTO point(request,n,v,words,"from","to",under,reading,
        mark,why,instead,same,[by],at,agreed,accepted) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(request,n,v) DO NOTHING`, request, n, v, words, p.from ?? null, p.to ?? null, p.under ?? null,
        p.reading ?? null, mark, why, p.instead ?? null, p.same ?? null, p.by ?? by, p.at ?? now,
        p.agreed ?? (agreed && mark ? now : null), p.accepted ?? null);
      if (!changes) {
        const existing = hub.store.get("SELECT mark, why, agreed, accepted FROM point WHERE request=? AND n=? AND v=?", request, n, v);
        if (existing && existing.agreed == null && existing.accepted == null &&
            ((existing.mark ?? null) !== mark || (existing.why ?? null) !== why)) {
          hub.store.run("UPDATE point SET mark=?, why=? WHERE request=? AND n=? AND v=?", mark, why, request, n, v);
        }
        continue;
      }
      const row = { request, n, v, words, mark, why, reason: why };
      announce(hub, "added", row, p.by ?? by, req?.zone);
      inserted.push(row);
    }
    return inserted;
  });
}

function checkOwner(hub, req, caller) {
  if (!isPerson(caller)) throw fail("person", "only the orderer or a person with lead right can change requirement points");
  const person = caller.person ?? caller.name;
  if (person === (req.spec?.orderer ?? req.by) || canPersonAct(hub, person, { zone: req.zone, right: "lead" })) return;
  throw fail("right", "only the orderer or a person with lead right can change requirement points");
}

function nextVersion(hub, cur, patch, by) {
  const row = { ...cur, v: cur.v + 1, by, at: hub.now(), accepted: null, ...patch };
  hub.tables.point.add(row);
  return row;
}

function update(hub, { request, n, base }, caller, run) {
  return hub.tx(() => {
    const req = requestOf(hub, request);
    checkOwner(hub, req, caller);
    if (!Number.isInteger(base)) throw fail("usage", "--base must be the point version you read");
    return run(req, latest(hub, req.id, n, base));
  });
}

function notifyOwner(hub, task, text) {
  const to = task.owner ?? leaderAbove(hub, "", task.zone)?.name;
  if (to) tell(hub, to, text, { zone: task.zone, task: task.id, urgent: true });
}

function assertNotAccepted(hub, req, cur, kind) {
  if (cur.accepted == null) return;
  const ref = "T" + req.number;
  if (kind === "drop") {
    const landed = tasksOfRequest(hub, req.id)
      .filter(t => t.state === "done" && covers(t).some(c => c.n === cur.n))
      .map(t => "T" + t.number);
    const revert = landed.length ? `, or revert landed work with swarm repo revert ${landed[0]}` : "";
    throw fail("state", `point ${cur.n} of ${ref} was already accepted; reopen it with swarm point reopen ${ref} ${cur.n} "…" --base ${cur.v}${revert}`);
  }
  if (kind === "mark") {
    throw fail("state", `point ${cur.n} of ${ref} was already accepted; reopen it with swarm point reopen ${ref} ${cur.n} "…" --base ${cur.v}`);
  }
  throw fail("state", `point ${cur.n} of ${ref} was already accepted; send it back for changes with swarm point reopen ${ref} ${cur.n} "…" --base ${cur.v}, or add a new point with swarm order "…" --request ${ref}`);
}

function liveOf(hub, row) {
  let cur = row;
  for (let i = 0; cur?.ended && cur.after && i < 16; i++) cur = hub.tables.session.get(cur.after);
  return cur && !cur.ended ? cur : null;
}

function plannerFor(hub, req) {
  const spec = req.spec ?? {};
  const assigned = [...new Set([req.owner, spec.recipient, spec.planner, ...(spec.participants ?? [])].filter(Boolean))]
    .map(name => hub.tables.session.get(name)).filter(Boolean);
  const liveAssigned = assigned.map(r => liveOf(hub, r)).find(Boolean) ?? null;
  const zoneChief = req.zone ? liveOf(hub, chiefOf(hub, req.zone)) : null;
  const livePlanner = hub.tables.session.first(
    "WHERE task=? AND role='plan' AND ended IS NULL AND era IS NULL ORDER BY since DESC", req.id
  ) ?? (req.zone ? hub.tables.session.first(
    "WHERE zone=? AND role='plan' AND ended IS NULL AND era IS NULL ORDER BY since DESC", req.zone
  ) : null);
  const boardLead = (!req.zone || !boundary(hub, req.zone)) ? liveOf(hub, leadOf(hub)) : null;
  return liveAssigned
    ?? zoneChief
    ?? livePlanner
    ?? boardLead
    ?? null;
}

function revise(hub, args, caller, drop) {
  const text = (drop ? args.why : args.words)?.trim();
  if (!text) throw fail("usage", drop ? "give a reason for dropping the point" : "provide the updated wording for the point");
  return update(hub, args, caller, (req, cur) => {
    assertNotAccepted(hub, req, cur, drop ? "drop" : "set");
    const patch = drop ? { mark: "no", why: text, agreed: hub.now() }
      : { words: text, from: null, to: null, reading: null, mark: null, why: null, instead: null, same: null, agreed: null };
    const row = nextVersion(hub, cur, patch, caller.name);
    const paused = [], pending = [], done = [];
    for (const t of tasksOfRequest(hub, req.id)) {
      const links = covers(t);
      if (!links.some(c => c.n === cur.n && (drop || c.v === cur.v))) continue;
      if (drop && links.some(c => c.n !== cur.n)) continue;
      if (t.state === "ready" || t.state === "waiting") {
        if (drop) {
          const dropAfter = hub.now() + hub.setting("undoFor") * 1000;
          hub.modules.task.pauseForPoint(hub, t.number, { dropAfter, dropBy: caller.name, dropReason: `point ${cur.n} dropped: ${text}` }, caller.name);
          armPointDrop(hub, t.id, dropAfter);
          pending.push(t.id);
        } else {
          hub.modules.task.pauseForPoint(hub, t.number, { heldBy: "hub", heldReason: `point ${cur.n} changed to v${row.v}` }, caller.name);
          paused.push(t.id);
        }
      } else if (["doing","verify","landing"].includes(t.state)) {
        if (drop) hub.modules.task.pauseForPoint(hub, t.number, {}, caller.name);
        notifyOwner(hub, t, drop ? `Point ${cur.n} was dropped (${text}); task paused.` : `Point ${cur.n} updated to v${row.v}: ${text}`);
        (drop ? paused : pending).push(t.id);
      } else if (t.state === "done") done.push(t.id);
    }
    if (!drop) {
      clearStartFailures(hub, req.id);
      const receiver = plannerFor(hub, req);
      const refs = done.map(id => "T" + (hub.tables.task.get(id)?.number ?? id)).join(", ");
      const note = done.length
        ? `T${req.number} point ${cur.n} updated to v${row.v}: ${text}. Finished tasks (${refs}) covered the earlier wording; review them against ${cur.n}@${row.v} or update the plan.`
        : null;
      if (receiver) {
        if (req.state === "done") move(hub, req.id, "doing", caller.name, { text: `Point ${cur.n} updated to v${row.v}` });
        if (note) tell(hub, receiver.name, note, { zone: req.zone, task: req.id, urgent: true });
      } else {
        const curReq = hub.tables.task.get(req.id);
        const { startFailures: _sf, ...cleanSpec } = curReq.spec ?? {};
        const planNotes = note ? [...(cleanSpec.planNotes ?? []), note] : cleanSpec.planNotes;
        const nextState = curReq.state === "done" ? "doing" : curReq.state;
        const deadOwner = curReq.owner && hub.tables.session.get(curReq.owner)?.ended != null;
        move(hub, req.id, nextState, caller.name, {
          ...(deadOwner || curReq.state === "done" ? { owner: null } : {}),
          text: `Point ${cur.n} updated to v${row.v}`,
          spec: { ...cleanSpec, needsPlan: true, ...(planNotes?.length && { planNotes }) }
        });
        if (nextState === curReq.state) {
          hub.emit("task.changed", { ref: "task/" + req.id, zone: req.zone, by: caller.name, data: { title: curReq.title, what: `point ${cur.n} updated to v${row.v}` } });
        }
      }
    }
    announce(hub, drop ? "dropped" : "changed", row, caller.name, req.zone);
    return { request: req.id, n: cur.n, v: row.v, paused, ...drop
      ? { mark: "no", why: text, dropScheduled: pending, revertOffered: done }
      : { words: text, notified: pending, judgeLater: done } };
  });
}

const pointSet = (h, args, caller) => revise(h, args, caller, false);
export const pointDrop = (h, args, caller) => revise(h, args, caller, true);

function armPointDrop(hub, id, due) {
  const finish = () => hub.tx(() => {
    const task = hub.tables.task.get(id);
    if (task?.state === "held" && !task.era && task.spec?.dropAfter === due) {
      move(hub, id, "dropped", task.spec.dropBy, { text: task.spec.dropReason });
    }
  });
  if (due <= hub.now()) finish();
  else hub.at("point-drop/" + id, due, finish);
}

export function startPoints(hub) {
  for (const row of hub.store.each(`SELECT id,spec->>'dropAfter' AS due FROM task
    WHERE state='held' AND era IS NULL AND json_extract(spec,'$.dropAfter') IS NOT NULL`)) {
    armPointDrop(hub, row.id, row.due);
  }
}

export function pointReopen(hub, args, caller) {
  const text = args.words?.trim();
  if (!text) throw fail("usage", "say what needs to be fixed on the point");
  return update(hub, args, caller, (req, cur) => {
    const words = cur.words + "\n" + text;
    const row = nextVersion(hub, cur, { words, from: null, to: null, mark: null, why: null,
      instead: null, same: null, agreed: null }, caller.name);
    const prior = tasksOfRequest(hub, req.id).find(t => t.owner && covers(t).some(c => c.n === cur.n));
    const author = prior && hub.tables.session.get(prior.owner);
    const conditionLine = `point_${String(cur.n).replace(/\W+/g, "_")}: Point ${cur.n} — ${text.replace(/\s+/g, " ")}`;
    const sheet = hub.modules.check ? pin(hub, { kind: "fix", zone: req.zone, spec: {} }, [conditionLine], caller) : undefined;
    const fix = addTask(hub, {
      kind: "fix", title: `Fix point ${cur.n}: ${text.slice(0,72)}`, why: text, zone: req.zone, parent: req.id, state: "ready",
      spec: { covers: [`${cur.n}@${row.v}`], done: [text], ...(sheet && { sheet }), reopenKey: `reopen:${req.id}:${cur.n}@${row.v}`,
        preferOwner: author && !author.ended ? author.name : undefined }
    }, caller.name);
    clearStartFailures(hub, req.id);
    if (req.state === "done") move(hub, req.id, "doing", caller.name, { text: `Point ${cur.n} reopened` });
    announce(hub, "reopened", row, caller.name, req.zone, { fix: fix.id });
    return { request: req.id, n: cur.n, v: row.v, words, fix: fix.id };
  });
}

function pointAdd(hub, { request, under, words }, caller) {
  const req = requestOf(hub, request);
  if (!words.trim()) throw fail("usage", "provide the wording for the sub-point");
  if (!isPerson(caller) && req.owner !== caller.name && req.spec?.planner !== caller.name) {
    throw fail("right", "only the assigned planner can add sub-points to this request");
  }
  return hub.tx(() => {
    const parent = latest(hub, req.id, under), prefix = parent.n + ".";
    const max = hub.store.value(`SELECT max(CAST(substr(n, ?) AS INTEGER)) FROM point
      WHERE request=? AND n>=? AND n<?`, prefix.length + 1, req.id, prefix, parent.n + "/") ?? 0;
    const row = { request: req.id, n: prefix + (max + 1), v: 1, words: words.trim(), under: parent.under };
    hub.tables.point.add({ ...row, by: caller.name, at: hub.now() });
    announce(hub, "added", row, caller.name, req.zone);
    return { ...row, under: parent.n };
  });
}

function pointMark(hub, { request, n, mark, why = null, instead = null, same = null, base }, caller) {
  const req = requestOf(hub, request);
  oneOf(mark, [...TERMINAL_MARKS, "none"], "mark");
  return hub.tx(() => {
    const cur = latest(hub, req.id, n, base);
    assertNotAccepted(hub, req, cur, "mark");
    if (mark === "same") {
      if (!same || same === cur.n) throw fail("usage", "mark 'same' requires --same naming another point of this request");
      latest(hub, req.id, same);
    }
    const binding = isPerson(caller) && (req.spec?.orderer ?? req.by) === (caller.person ?? caller.name);
    const patch = { mark: mark === "none" ? null : mark, why, instead, same, agreed: binding && mark !== "none" ? hub.now() : null };
    let row;
    if (cur.agreed != null) {
      if (!binding) throw fail("person", "only a person can change an agreed mark");
      row = nextVersion(hub, cur, patch, caller.name);
    } else {
      hub.store.run("UPDATE point SET mark=?,why=?,instead=?,same=?,agreed=? WHERE request=? AND n=? AND v=?",
        patch.mark, why, instead, same, patch.agreed, req.id, n, cur.v);
      row = { ...cur, ...patch };
    }
    if (mark === "impossible" && !binding) {
      for (const t of tasksOfRequest(hub, req.id)) {
        if (["ready","doing"].includes(t.state) && covers(t).some(c => c.n === cur.n)) hub.modules.task.pauseForPoint(hub, t.number, {}, caller.name);
      }
      const leader = leaderAbove(hub, caller.name, req.zone, { isHalted: hub.modules.human?.halted })?.name
        ?? (req.spec?.orderer && req.spec.orderer !== caller.name ? req.spec.orderer : (caller.name !== "user" ? "user" : null));
      if (leader) post(hub, { from: caller, to: [leader], task: req.id, kind: "question", urgent: true,
        propose: hub.setting("userLanguage") === "zh" ? (instead ? "改为：" + instead : "省略这一项。")
          : (instead ? "Do this instead: " + instead : "Leave this point out."),
        text: `Point ${cur.n} marked impossible: ${why ?? ""}${instead ? " Instead: " + instead : ""}` });
    }
    announce(hub, patch.agreed != null ? "agreed" : "marked", row, caller.name, req.zone);
    return { request: req.id, n: cur.n, v: row.v, ...patch, agreed: patch.agreed != null };
  });
}

export function pointAgree(hub, request, pinned, caller) {
  if (!isPerson(caller)) throw fail("person", "only a person can agree to point marks");
  return hub.tx(() => {
    const agreed = [];
    for (const pin of pinned) {
      const { n, v } = pin;
      const row = latest(hub, request, n, v);
      if (pin.mark !== row.mark || ["why","instead","same","words"].some(k => k in pin && pin[k] !== row[k])) {
        throw fail("clash", `point ${n} proposal changed since the plan was shown`);
      }
      if (!row.mark || row.agreed != null) continue;
      hub.store.run("UPDATE point SET agreed=? WHERE request=? AND n=? AND v=?", hub.now(), request, n, v);
      announce(hub, "agreed", row, caller.name);
      agreed.push({ n, v, mark: row.mark });
    }
    return agreed;
  });
}

export function pointAccept(hub, request, pinned, caller, excluding = new Set()) {
  if (!isPerson(caller)) throw fail("person", "only a person can accept finished points");
  return hub.tx(() => {
    const accepted = [];
    for (const { n, v } of reviewBatch(hub, request, pinned)) {
      if (excluding.has(n)) continue;
      hub.store.run("UPDATE point SET accepted=? WHERE request=? AND n=? AND v=?", hub.now(), request, n, v);
      accepted.push({ n, v });
    }
    if (accepted.length) hub.count("human.point.accepted", accepted.length, { zone: hub.tables.task?.get?.(request)?.zone ?? undefined });
    return accepted;
  });
}

export const pointVerbs = {
  "point.set": { at: workHome, later: true,
    right: "work", final: true,
    say: "rewrites the wording of a requirement point against its expected version",
    args: "<request:task> <n:text> <words:text...> --base!:int",
    eg: ['swarm point set T5 3 "Undo a deletion, also after a restart" --base 1'],
    run(hub, args, caller) {
      const r = pointSet(hub, args, caller);
      const doneRefs = r.judgeLater?.map(id => "T" + (hub.tables.task.get(id)?.number ?? id));
      const extra = doneRefs?.length ? ` (${doneRefs.join(", ")} already finished; review against ${r.n}@${r.v} or reload the plan)` : "";
      return `${r.request} point ${r.n}@${r.v} updated${extra}`;
    }
  },
  "point.drop": { at: workHome, later: true,
    right: "work", final: true,
    say: "strikes a requirement point with a reason against its expected version",
    args: "<request:task> <n:text> <why:text...> --base!:int",
    eg: ['swarm point drop T5 3 "No longer needed" --base 1'],
    run(hub, args, caller) {
      const r = pointDrop(hub, args, caller);
      const doneRefs = r.revertOffered?.map(id => "T" + (hub.tables.task.get(id)?.number ?? id));
      const extra = doneRefs?.length ? ` (landed work stayed: ${doneRefs.join(", ")}; revert with swarm repo revert ${doneRefs[0]})` : "";
      return `${r.request} point ${r.n}@${r.v} dropped${extra}`;
    }
  },
  "point.reopen": { at: workHome, later: true,
    right: "work", final: true,
    say: "sends a completed requirement point back with updated wording",
    args: "<request:task> <n:text> <words:text...> --base!:int",
    eg: ['swarm point reopen T5 3 "The button is too small on a phone" --base 1'],
    run(hub, args, caller) {
      const r = pointReopen(hub, args, caller);
      return `${r.request} point ${r.n}@${r.v} reopened (${r.fix})`;
    }
  },
  "point.add": { at: workHome, later: true,
    right: "work",
    say: "adds a finer sub-point under an existing point, by the assigned planner",
    args: "<request:task> <under:text> <words:text...>",
    eg: ['swarm point add T5 3 "Preserve undo history across restart"'],
    run(hub, args, caller) {
      const r = pointAdd(hub, args, caller);
      return `${r.request} point ${r.n} added`;
    }
  },
  "point.mark": { at: workHome, later: true,
    right: "work",
    say: "marks a point's disposition (proposed by work, binding by orderer)",
    about: { instead: "Alternative approach or replacement text", same: "Existing point number that this point duplicates" },
    args: "<request:task> <n:text> <mark:(later,already,no,same,note,impossible,none)> [why:text...] --instead:text --same:text --base!:int",
    eg: ['swarm point mark T5 3 impossible "No platform API" --instead "Daily import" --base 1'],
    run(hub, args, caller) {
      const r = pointMark(hub, args, caller);
      return `${r.request} point ${r.n}@${r.v} marked ${r.mark ?? "none"}${r.agreed ? " (agreed)" : " (proposed)"}`;
    }
  }
};
