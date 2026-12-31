import { fail } from "../core/answer.mjs";
import { record } from "../core/guard.mjs";
import "./task/keeper.mjs";
import { nextFromFloor } from "../core/numbers.mjs";
/** Tasks own dependencies, state transitions, assignments and verdicts. A pack moves through review together. */
import { access, allows, local, may, stagedBriefCaller } from "../core/rights.mjs";
import { blocking, contextOf, graphOf, lookup, OVER, row, taskReads } from "./task/reads.mjs";
import { chief, leads, machineOf } from "../core/hub.mjs";
import { halt, lift } from "./human/halt.mjs";
import { halted, previewHalt } from "./human/halt-scope.mjs";
import { assertion } from "./log.mjs";
import { oneOf, short, some } from "../core/text.mjs";
import { familyOf, keyOf, resolveModel } from "./session/models.mjs";
import { tell } from "./message.mjs";
import { meets, order, rank, withinArea } from "./task/graph.mjs";
import { check, CLASSES, MAX_MODULE_DEPTH, parse, reasoned, report, SIZES } from "./task/plan.mjs";
import { get } from "./type.mjs";
import { checkOpenLimit, OPEN_TASK_LIMIT, taskDepth } from "./task/limits.mjs";
import { booked, budget, settle } from "./task/budget.mjs";
import { activity, pauseRestored, readyWhen } from "./task/watch.mjs";
import { current, faultSignature, nextEpoch, outcome, reset, roundEvent, roundsOf, target } from "./task/round.mjs";
import { connectEdges, reapplySplitEdges, reconcile } from "./task/edges.mjs";
import { rivals, splitHands } from "./task/hands.mjs";
import { checkReceipt, handover, keepLate, receive, save, saveBeforeTransfer, saveSession, withEvidence } from "./task/save.mjs";
import { apply, bookRow, compare, consumer, replaceLinks, versioned } from "./task/load.mjs";
import { blank, budgetOf, dueAt, readLine } from "./task/fields.mjs";
import { issueEvidence, rememberIssue } from "./repo/sync.mjs";
import { answer, begin, dropCondition, facts, pin, prepareAnswers, protect, revise, want } from "./task/sheet.mjs";
import { prepare, STATES, storeTags, tagRef, tagsOf, taskType, types } from "./task/types.mjs";
import { checkName, localZone, openZone, reopenAutoZone, within } from "./zone.mjs";

/**
 * waiting: something it needs isn't there yet; ready: anybody may begin; doing: it has an author; verify: somebody else tests it;
 * landing: it goes into the branch of its zone; done; held: a person or the lead has to decide; dropped.
 */
export { graphOf, OVER, STATES };
const RUNNING = ["doing", "verify", "landing"];
const PROOF = { build: "agent", fix: "agent", design: "agent", docs: "agent", research: "none", verify: "none", plan: "none", decision: "none", request: "none" };

function principal(hub, caller) {
  if (caller.person && ["outside", "member", "own", "swarm"].includes(caller.trust)) return caller;
  if (caller.name === "user" && caller.role === "user") return local;
  const session = hub.tables.session.get(caller.name);
  if (!session || caller.since !== session.since || caller.person && caller.person !== (session.person || "user")) return caller;
  return { ...caller, person: session.person || "user", trust: "swarm", end: session.end };
}


export function briefing(hub, work, session) {
  if (!work.length) return "";
  const staged = session.before && !hub.store.value("SELECT 1 FROM post WHERE session=? AND state='held' LIMIT 1", session.name)
    ? stagedBriefCaller(hub, session)
    : null;
  const caller = staged ?? principal(hub, session);
  return work.map(t => {
    const rendered = hub.reads.get("task").words(hub.read("task", { id: t.id }, caller));
    if (t.kind !== "request" && !t.spec?.sheet?.conditions?.length && !t.spec?.done?.length) {
      return rendered + `\nNo explicit Done when conditions; hand in with swarm task hand T${t.number} "..." once ready.`;
    }
    return rendered;
  }).join("\n\n---\n\n");
}

export function taskOf(hub, name) {
  const found = lookup(hub, name);
  if (!found) fail("missing", `there is no task ${name} (swarm task list)`);
  return found;
}
export const nameOf = t => `T${t.number} ${short(t.title, 90)}`;

export function participants(hub, id) {
  const task = hub.tables.task.get(id);
  if (!task) fail("missing", "This task is no longer available.");
  return [...new Set([...(task.spec?.participants ?? []), task.owner].filter(Boolean))];
}

export function normalizeFailureCause(raw) {
  return String(raw ?? "launch failed")
    .replace(/\b[a-z0-9._-]+-t\d+-[a-z0-9._-]+\b/gi, "<session>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\bT\d+\b/g, "<task>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160) || "launch failed";
}

export function clearStartFailures(hub, id) {
  const t = hub.tables.task.get(id);
  if (!t?.spec?.startFailures || !localZone(hub, t.zone)) return;
  const { startFailures: _sf, ...spec } = t.spec;
  hub.tables.task.set(id, { spec });
}

export function releaseAfterFailure(hub, id, { role = "work", cause, why, by = "hub" } = {}) {
  const t = hub.tables.task.get(id);
  if (!t || t.era || !localZone(hub, t.zone)) return;
  if (role === "work" && t.state !== "doing") return;
  if (role === "verify" && t.state !== "verify") return;
  const reason = String(why || cause || "launch failed").trim() || "launch failed";
  const key = normalizeFailureCause(cause || reason);
  const prev = t.spec?.startFailures;
  const count = prev?.cause === key ? (prev.count ?? 0) + 1 : 1;
  const startFailures = { cause: key, count, at: hub.now(), why: short(reason, 240), ...(count >= 3 ? { stopped: true } : {}) };
  if (count >= 3) {
    const waitText = `Stopped after ${count} start failures: ${short(reason, 180)}`;
    move(hub, t.id, "held", by, {
      owner: role === "work" ? null : t.owner,
      verifier: null,
      lacks: "start",
      waits: waitText,
      text: reason,
      level: 1,
      spec: { ...t.spec, startFailures }
    });
    if (!prev?.stopped) {
      hub.emit("task.stuck", {
        ref: "task/" + t.id,
        zone: t.zone,
        by,
        level: 1,
        data: { how: "start", what: reason, tries: count, title: t.title }
      });
    }
    return;
  }
  if (role === "work") {
    const keepDoing = t.kind === "request" && hub.tables.task.count("parent = ? AND era IS NULL", t.id) > 0;
    move(hub, t.id, keepDoing ? "doing" : "ready", by, {
      owner: null, verifier: null,
      spec: { ...t.spec, ...(keepDoing && { needsPlan: true }), startFailures }
    });
  } else {
    move(hub, t.id, t.state, by, { verifier: null, spec: { ...t.spec, startFailures } });
  }
}

export function move(hub, id, state, by, { text, story, pause, how, level = 0, class: faultClass, code: faultCode, thing: faultThing, ...change } = {}) {
  const task = hub.tables.task.get(id), at = hub.now();
  if (!localZone(hub, task.zone)) fail("usage", "only the home of a task can change it");
  if (task.state === state && !Object.keys(change).length) return task;
  if (task.lacks === "plan" && state !== "held" && state !== "dropped" && hub.tables.task.get(task.request)?.spec.look)
    fail("state", "Approve the plan before starting this task.");
  if (halted(hub, "task/" + id).length && (["held", "dropped"].includes(task.state) && !["held", "dropped"].includes(state) ||
      state !== task.state && ["doing", "verify", "landing", "done"].includes(state)))
    fail("state", "a person has paused this task; lift the pause before continuing");
  if (change.owner && change.owner !== task.owner && state === "doing" && !change.epoch) {
    checkWorker(hub, task, change.owner);
    change.epoch = nextEpoch(hub, task);
    change.given = { ...task.given, [task.kind === "request" ? "plan" : "work"]: change.epoch };
  }
  if (change.owner && change.owner !== task.owner)
    change.spec = { ...(change.spec ?? task.spec), participants: [...new Set([...participants(hub, id), change.owner])] };
  if (["done", "dropped", "held", "waiting", "ready"].includes(state) && state !== task.state) change.given = {};
  if (["landing", "done", "dropped"].includes(state)) {
    const base = change.spec ?? task.spec;
    if (base?.startFailures || base?.needsPlan || base?.planNotes) {
      const { startFailures: _sf, needsPlan: _np, planNotes: _pn, ...cleanSpec } = base;
      change.spec = cleanSpec;
    }
  }
  if (state === "held" && task.state !== state) change.back ??= task.state;
  if ((state !== task.state || change.owner && change.owner !== task.owner) && ["doing", "landing", "done", "dropped"].includes(state)) {
    if (change.waits === undefined) change.waits = null;
    if (change.lacks === undefined) change.lacks = null;
  }
  const ownerRow = change.owner ? hub.tables.session.get(change.owner) : null;
  hub.tables.task.set(id, {
    machine: change.owner ? (ownerRow?.origin === "program" ? hub.ledger?.id ?? "here" : machineOf(hub, change.owner)) : undefined,
    state, changed: at, ...(state === "doing" && !task.started && { started: at }), ...(OVER.includes(state) ? { finished: at } : { finished: null }), ...change
  });
  if (change.zone && change.zone !== task.zone) hub.store.run("UPDATE tagged SET zone=? WHERE task=?", change.zone, id);
  if (task.state !== state || change.zone && change.zone !== task.zone) {
    if (task.zone) hub.touch("zone/" + task.zone);
    if (change.zone && change.zone !== task.zone) hub.touch("zone/" + change.zone);
  }
  if (task.state !== state) {
    const who = story ? by : change.owner ?? by;
    const reason = text && (story || ["held", "dropped", "done"].includes(state));
    hub.emit("task." + state, { at, ref: "task/" + id, zone: task.zone, by, level,
      ...(faultClass && { class: faultClass }), ...(faultCode && { code: faultCode }), ...(faultThing && { thing: faultThing }),
      story: story ?? (reason && state === "done" ? "task.finished" : undefined),
      data: { from: task.state, title: task.title, who, ...(pause && { pause }), ...(how && { how }), ...(faultCode && { code: faultCode }), round: change.round ?? task.round, epoch: change.epoch ?? task.epoch, ...(["ready", "waiting"].includes(state) && { for: change.lacks ?? task.lacks ?? "place" }), ...(reason && { what: text, n: change.tries }) }, detail: reason ? text : undefined });
  }
  else hub.touch("task/" + id);
  if (task.state !== state) {
    const moved = hub.tables.task.get(id);
    const scope = taskScope(moved);
    if (state === "done") hub.count("task.done." + taskClass(moved.kind), 1, scope);
    if (state === "held") hub.count("task.held.other", 1, scope);
    if (state === "waiting") {
      const why = change.lacks ?? moved.lacks ?? "place";
      hub.count("task.waits." + (["held", "model", "need", "other", "person", "place", "plan"].includes(why) ? why : "other"), 1, scope);
    }
  }
  if (state === "done" && task.kind === "request") (hub.modules.human.syncRequestReview ?? hub.modules.human.raiseFinishedReview)(hub, task);
  return hub.tables.task.get(id);
}

const TASK_CLASSES = new Set(["build", "decision", "design", "docs", "fix", "module", "repair", "request", "research", "task", "test", "verify", "own"]);
const taskClass = kind => TASK_CLASSES.has(kind) ? kind : "own";
const taskScope = task => ({ zone: task?.zone, private: Boolean(task && (task.private || task.spec?.private)) });
const countTask = (hub, op, task) => hub.count("task." + op + "." + taskClass(task.kind), 1, taskScope(task));

const unmet = (hub, id, parts = true) => hub.store.all(`WITH RECURSIVE family(id) AS (
    SELECT ? UNION SELECT parent FROM task JOIN family USING(id) WHERE parent IS NOT NULL
  ), gates(needs) AS (
    SELECT needs FROM edge e JOIN family ON e.task = family.id WHERE ${blocking}
    UNION SELECT id FROM task WHERE parent = ? AND era IS NULL AND ?
  )
  SELECT needs, t.state FROM gates LEFT JOIN task t ON t.id = gates.needs JOIN task work ON work.id=?
  WHERE t.state IS NOT 'done' AND NOT (t.state IS 'landing' AND work.pack IS NOT NULL
    AND work.pack IS t.pack AND work.zone IS t.zone)`, id, id, +parts, id);

function enclosed(hub, task) {
  for (let id = task.parent; id;) {
    const parent = hub.tables.task.get(id);
    if (!parent || parent.era || ["held", "dropped"].includes(parent.state)) return false;
    if (["module", "request"].includes(parent.kind) && parent.state !== "doing") return false;
    id = parent.parent;
  }
  return true;
}

function weighTree(hub, root) {
  for (const { id } of hub.store.all(`WITH RECURSIVE parts(id) AS (
      SELECT ? UNION SELECT t.id FROM parts JOIN task t INDEXED BY task_parent ON t.parent = parts.id WHERE t.era IS NULL
    ) SELECT id FROM parts`, root)) weigh(hub, id);
}
function blockedByPause(hub, task) {
  if (halted(hub, "task/" + task.id).length) return true;
  return hub.store.all("SELECT needs FROM edge WHERE task=? AND state='valid'", task.id)
    .some(e => halted(hub, "task/" + e.needs).length);
}
function weighDependents(hub, id) {
  const seen = new Set([id]), queue = [id];
  while (queue.length) {
    const needs = queue.shift();
    for (const { task: next } of hub.store.all("SELECT task FROM edge WHERE needs=? AND state='valid'", needs)) {
      if (seen.has(next)) continue;
      seen.add(next);
      weigh(hub, next);
      queue.push(next);
    }
  }
}
function weigh(hub, id) {
  const task = hub.tables.task.get(id);
  if (!["waiting", "ready"].includes(task?.state) || !localZone(hub, task.zone) || halted(hub, "task/" + id).length) return;
  const module = task.kind === "module" && hub.tables.task.count("parent = ? AND era IS NULL", id);
  const state = !enclosed(hub, task) || blockedByPause(hub, task) || !readyWhen(hub, task, weighTree) || unmet(hub, id, !module).length ? "waiting" : module ? "doing" : "ready";
  if (state !== task.state) move(hub, id, state, "hub");
}

export function addTask(hub, given, by) {
  const { task } = hub.tables, at = hub.now();
  const { title, zone, kind = "build", needs = [], state, priority = 2, spec: original = {}, id: wanted, tags, deferZone, ...rest } = given;
  const { budget: requested, ...spec } = original;
  if (requested != null) spec.limits = { ...spec.limits, budget: typeof requested === "string" ? budgetOf(requested) : typeof requested === "number" ? { cost: requested } : requested };
  if (!title) fail("usage", "a task needs a title");
  if (!localZone(hub, zone)) fail("usage", "add the task at the home of its zone");
  const type = taskType(hub, kind, spec.v, zone);
  if (type.abstract) fail("usage", "choose a concrete task type");
  const data = type.fill(spec.data ?? {}, { now: at }), selected = tagsOf(hub, tags ?? spec.tags, zone);
  const parent = rest.parent && task.get(rest.parent), from = hub.tables.session.get(by);
  if (rest.model) {
    const resolved = resolveModel(hub, rest.model);
    if (!resolved) fail("state", `unknown model ${rest.model}`);
    rest.model = resolved;
  }
  if (rest.size) oneOf(rest.size, SIZES, "a size");
  if (rest.class) oneOf(rest.class, CLASSES, "a class");
  if (zone && kind !== "decision" && !deferZone) {
    if (hub.tables.zone.get(zone)) reopenAutoZone(hub, zone, by);
    else openZone(hub, zone, {}, by);
  }
  const several = spec.limits?.hands?.count > 1;
  const person = rest.person ?? parent?.person ?? (from || by === "hub" ? from?.person || "user" : by);
  if (kind !== "request") {
    const depth = (parent ? taskDepth(hub, parent.id) : 0) + 1 + (several ? 1 : 0);
    if (depth > MAX_MODULE_DEPTH)
      fail("usage", `tasks can be nested at most ${MAX_MODULE_DEPTH} levels deep`);
  }
  const closed = OVER.includes(state) || rest.era != null;
  const systemRepair = by === "hub" && (spec.trouble != null || spec.repair || spec.repairCheck != null);
  if (!closed && !systemRepair)
    checkOpenLimit(hub, person, new Map([[zone ?? "", 1 + (several ? spec.limits.hands.count : 0)]]));
  const number = hub.ledger?.numbers.next("task") ?? nextFromFloor(hub.store, "task", "number");
  const id = wanted && !task.get(wanted) ? wanted : wanted && zone && !task.get(`${zone}-${wanted}`) ? `${zone}-${wanted}` : `${zone ?? "swarm"}-${number}`;
  task.add({ id, number, zone, kind: several ? "module" : kind, machine: hub.ledger?.id ?? machineOf(hub, rest.owner ?? by),
    title: short(title, 200), state: state ?? "waiting", priority, by, created: at, changed: at,
    person,
    request: parent?.kind === "request" ? parent.id : parent?.request, trace: parent?.trace ?? id,
    epoch: [0, 0], given: {}, round: 1, ...rest, spec: { ...spec, v: type.v, data, tags: selected } });
  if (zone) hub.touch("zone/" + zone);
  if (selected.length) storeTags(hub, { id, zone }, selected);
  countTask(hub, "added", task.get(id));
  if (type.by !== "program" || type.scope) hub.countOwnType?.(type, (board, name) => get(hub, board, name), taskScope(task.get(id)));
  if (several) splitHands(hub, task.get(id), kind, by);
  for (const { needs: other, why } of needs) link(hub, id, other, why);
  hub.emit("task.added", { at, ref: "task/" + id, zone, by, data: { kind, title, ...(state !== "held" && !OVER.includes(state) && { for: rest.lacks ?? "place" }) } });
  if (!state) weighTree(hub, id);
  if (rest.parent && parent?.kind !== "module") weigh(hub, rest.parent);
  return task.get(id);
}

function link(hub, id, needs, why = "") {
  if (hub.tables.task.get(needs)?.era) fail("state", "that dependency belongs to a closed chapter");
  connectEdges(hub, [{ task: id, needs, why }]);
}

function inform(hub, task, by, what) {
  if (task.owner && task.owner !== by) tell(hub, task.owner, `${by} ${what} “${short(task.title)}” (T${task.number}).`, { urgent: true, task: task.id });
}

function editable(hub, id) {
  const t = taskOf(hub, id);
  if (t.era) fail("usage", `T${t.number} belongs to chapter ${t.era}`);
  if (!localZone(hub, t.zone)) fail("usage", "only the home of a task can change it");
  if (t.kind === "decision") fail("state", "use swarm settle for a decision");
  return t;
}

export function waitFor(hub, id, decision, by) {
  const t = editable(hub, id);
  const notice = /^N\d+$/.test(decision);
  if (notice ? OVER.includes(t.state) : !["ready", "waiting", "doing"].includes(t.state) || t.kind === "request")
    fail("usage", "choose work that can wait for this answer");
  link(hub, t.id, decision);
  if (!notice || t.state === "ready") move(hub, t.id, "waiting", by);
}

function inheritParts(tasks, parent) {
  const templates = new Map();
  for (const part of tasks) {
    const base = templates.get(part.parent) ?? parent;
    const limits = base.spec?.limits ?? base;
    const git = base.spec?.git ?? base;
    const repo = base.spec?.repo ?? base.repo;
    if (part.repo && part.repo !== (repo ?? "default")) fail("state", "a part must use the same repository");
    part.repo ??= repo;
    const areas = base.spec?.areas ?? base.areas;
    if (areas?.length) {
      if (!part.areas?.length) part.areas = [...areas];
      else if (part.areas.some(path => !areas.some(root => withinArea(root, path))))
        fail("right", "a part cannot expand its parent’s file scope; ask an independent lead to change the parent first");
    }
    if (base.spec?.private || base.private) {
      if (part.private === false) fail("state", "a part must stay private");
      part.private = true;
    }
    if (limits.who?.length) {
      if (part.who?.some(w => !limits.who.includes(w))) fail("usage", "a part cannot widen who may work");
      part.who ??= limits.who;
    }
    if (base.model && part.model && part.model !== base.model) fail("state", "a part must use the same model");
    part.model ??= base.model;
    for (const key of ["into", "pull", "merge", "before"]) if (git[key]) {
      if (part[key] && part[key] !== git[key]) fail("state", "a part cannot weaken " + key);
      part[key] = git[key];
    }
    const self = (base.spec?.sheet ?? base.sheet)?.conditions.some(c => c.by === "self") || base.proof === "none";
    if (!self && part.sheet?.conditions.some(c => c.by === "self")) fail("usage", "a part cannot introduce self judgement");
    templates.set(part.id, part);
  }
}

export function load(hub, text, caller, parent, version) {
  const by = caller.name;
  const scope = access(hub, caller);
  const plan = parse(text), found = check(plan, contextOf(hub, parent, { owner: scope.all, scope }));
  if (found.errors.length) fail("usage", report(found));
  const planning = parent?.kind === "request", splitting = parent && !planning;
  if (planning && version && parent.spec?.plan?.version === version.version && parent.spec.plan.path === version.path) {
    compare(hub, parent, found);
    return { request: parent, found, children: [] };
  }
  if (splitting && found.tasks.some(t => t.zone !== parent.zone)) fail("usage", "put the parts in the same zone as their parent");
  if (splitting) inheritParts(found.tasks, parent);
  const openedZones = [], deferredZones = [];
  if (!splitting) for (const { id, title, zh, goal, repo, base, checks, isolated } of plan.zones) {
    const zone = hub.tables.zone.get(id), scope = access(hub, caller);
    const place = zone ? id : id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : "*";
    if (repo != null || base != null || checks != null) {
      if (!allows(scope, "admin", place)) fail("right", "only an admin can configure a repository");
      const bound = hub.tables.repo.all("WHERE zone=?", id).find(r => [r.id, r.name, r.remote].includes(repo ?? "default"));
      if (!bound || base != null && base !== bound.base || checks != null)
        fail("usage", "configure the repository with swarm repo set and use its registered name and base in the book");
    }
    if (isolated != null && !allows(scope, "admin", place)) fail("right", "only an admin can change zone isolation");
    const isLead = allows(scope, "lead", place);
    const mayPlanOpen = Boolean(planning && scope.rootPlan?.task === parent.id && scope.rootPlan.canPlanZone(id));
    if (!isLead && !mayPlanOpen) {
      if (!zone || zone.state === "closed") fail("right", "only a lead can open a zone in a book");
      if (!allows(scope, "work", id)) fail("right", "work permission is required in each zone of the book");
      continue;
    }
    const isNewOrClosed = !zone || zone.state === "closed";
    if (isNewOrClosed && planning && parent.spec?.look) {
      if (!zone) checkName(hub, id, { caller });
      deferredZones.push({ id, title, zh, goal, isolated });
      continue;
    }
    if (isNewOrClosed || isLead) openZone(hub, id, { title, zh, goal, isolated }, by);
    if (isNewOrClosed) openedZones.push({ id, title, zh });
  }
  if (planning && (parent.era || parent.state === "dropped")) fail("usage", "this request is closed");
  if (planning) {
    const active = parent.state === "held" ? "held" : "doing";
    const { startFailures: _sf, needsPlan: _np, planNotes: _pn, ...parentSpec } = parent.spec ?? {};
    move(hub, parent.id, active, by, {
      owner: null, zh: parent.zh ?? (/\p{Script=Han}/u.test(parent.title) ? null : plan.zh), // whoever has asked in Chinese goes on reading his own words
      spec: { ...parentSpec, plan: version, planner: by, points: plan.points, note: plan.note.trim() || undefined,
        pendingZones: deferredZones.length ? deferredZones : undefined }
    });
  }
  const request = planning ? hub.tables.task.get(parent.id) : parent ?? addTask(hub, {
    kind: "request", title: plan.title, zh: plan.zh, state: "doing", zone: plan.zones[0]?.id,
    spec: { words: plan.words, points: plan.points, plan: version, note: plan.note.trim() || undefined }
  }, by);
  const applied = apply(hub, request, found, caller, {
    splitting, version, graph: graphOf, weigh, notify: inform,
    deferZones: new Set(deferredZones.map(z => z.id)),
    openedZones, pendingZones: deferredZones
  });
  return { ...applied, openedZones, pendingZones: deferredZones };
}

function dependencies(hub, input, caller) {
  const after = input.after.map(word => {
    const [id, why = ""] = reasoned(word), t = taskOf(hub, id);
    within(hub, caller, t.zone);
    if (t.era) fail("state", "that dependency belongs to a closed chapter");
    return { needs: t.id, why };
  });
  const makers = input.needs.length ? graphOf(hub, "state != 'dropped'") : [];
  const needs = [];
  for (const thing of input.needs) {
    const maker = makers.find(t => t.spec?.makes?.includes(thing));
    if (maker) {
      within(hub, caller, maker.zone);
      needs.push({ needs: maker.id, why: thing });
    } else if (!hub.tables.artifact.first("WHERE name=? AND era IS NULL AND gone IS NULL", thing))
      fail("state", "nobody makes " + thing);
  }
  return { after, needs };
}

function patchOf(lines, set, editing = false) {
  const patch = blank();
  let list;
  for (const [i, line] of lines.entries()) {
    const header = editing && /^(title|zone):\s*(.+)$/.exec(line);
    if (!header) list = readLine(patch, line, i + 1, list);
    else {
      const [, key, value] = header;
      if (patch.lines[key]) fail("usage", "the sheet gives " + key + " twice");
      patch.lines[key] = i + 1;
      patch[key] = value;
      list = null;
    }
  }
  for (const pair of set) {
    const at = pair.indexOf("="), key = pair.slice(0, at);
    if (at < 1) fail("usage", "give a field as name=value");
    if (Object.hasOwn(patch.lines, key)) fail("usage", "the sheet gives " + key + " twice");
    patch.data[key] = pair.slice(at + 1);
    patch.lines[key] = lines.length + 1;
  }
  return patch;
}

async function checkIssue(hub, { id, line = [], set = [] }, caller) {
  if (caller.dry || !line.length) return;
  const t = editable(hub, id);
  if (t.state !== "done") return;
  const patch = patchOf(line, set, true);
  if (!patch.issue) return;
  within(hub, caller, t.zone);
  protect(hub, t, caller);
  return issueEvidence(hub, t, patch.issue, patch.repo);
}

function editSheet(hub, task, lines, set, remove, caller, verified) {
  const patch = patchOf(lines, set, true), changed = new Set([...Object.keys(patch.lines), ...remove]);
  const editor = caller.name === task.owner;
  if ([...changed].some(k => !["title", "zh", "why", "zone", "pack", "after", "needs"].includes(k)
      && (!editor || !["note", "size", "makes"].includes(k)))) protect(hub, task, caller);
  const spec = { ...task.spec }, limits = { ...spec.limits }, git = { ...spec.git }, row = {};
  const typeChanged = changed.has("type");
  if (typeChanged && (task.started || !["waiting", "ready"].includes(task.state))) fail("usage", "choose the type before work starts");
  const type = taskType(hub, patch.type ?? task.kind, typeChanged ? undefined : spec.v, task.zone);
  if (typeChanged) {
    if (!patch.type || type.abstract || type.is("request")) fail("state", "select a concrete task type");
    row.kind = patch.type;
    spec.v = type.v;
  }
  const fields = { ...(typeChanged ? {} : spec.data), ...patch.data };
  for (const key of remove) {
    if (Object.hasOwn(patch.lines, key)) fail("usage", "cannot set and remove " + key);
    if (Object.hasOwn(type.fields, key)) delete fields[key];
  }
  spec.data = type.fill(fields, { now: hub.now() });
  for (const key of changed) {
    if (["type", "after", "needs"].includes(key) || Object.hasOwn(type.fields, key)) continue;
    const value = remove.includes(key) ? undefined : patch[key];
    if (["who", "hands", "budget", "when", "until", "best", "on", "has", "walls", "once", "most", "else", "env", "effort"].includes(key))
      limits[key] = ["most", "else", "env", "effort"].includes(key) ? type.take(key, value) : value;
    else if (["into", "pull", "merge", "before", "issue"].includes(key)) git[key] = value;
    else if (key === "with") git.with = value ? consumer(hub, task, value) : undefined;
    else if (key === "repo") spec.repo = value;
    else if (key === "person") { if (value !== task.person) fail("right", "person cannot be changed to another person"); }
    else if (["size", "class", "model", "priority", "why", "zh", "pack", "branch"].includes(key)) row[key] = value ?? (key === "priority" ? 2 : null);
    else if (key === "due") row.due = value ? dueAt(value, hub.now()) : null;
    else if (key === "tags") spec.tags = tagsOf(hub, value, patch.zone ?? task.zone);
    else if (["note", "goal", "makes", "areas", "kit", "private", "of", "options", "recommend", "silence", "pass"].includes(key)) spec[key] = value;
    else if (key === "done") {
      if (!value?.length) fail("usage", "use condition drop to remove a requirement");
      spec.done = [...(type.take("done") ?? []), ...value];
    } else if (key === "title" && value) row.title = short(value, 200);
    else if (key === "zone" && value) {
      within(hub, caller, value);
      const dest = hub.tables.zone.get(value);
      const internal = caller.role === "hub" && caller.name === "hub";
      if (!dest || dest.state !== "open" || !internal && !may(hub, principal(hub, caller), "work", value))
        fail("right", "choose an open zone where you have the work grant");
      if (!localZone(hub, value)) {
        if (task.state !== "ready" || task.owner || task.branch || task.pack || changed.has("after") || changed.has("needs"))
          fail("state", "move only a ready task without an owner, pack or branch; change dependencies separately");
        if (!internal) fail("state", "choose a zone on this home machine; only the dispatcher can transfer work between homes");
        row.machine = hub.live.helm.homeOf("zone/" + value);
      }
      if (value !== task.zone && !OVER.includes(task.state))
        checkOpenLimit(hub, task.person ?? "user", new Map([[value, 1]]), { zoneOnly: true });
      row.zone = value;
    }
    else fail("usage", "unknown or structural task line: " + key);
  }
  if (row.model) {
    const resolved = resolveModel(hub, row.model);
    if (!resolved) fail("state", "unknown model " + row.model);
    row.model = resolved;
  }
  if (RUNNING.includes(task.state) && (changed.has("areas") || row.zone)) {
    const zones = new Map(hub.tables.zone.all().map(z => [z.id, z]));
    const active = graphOf(hub, "state IN ('doing','verify','landing')").filter(t => t.owner !== task.owner || !task.owner);
    if (collision(zones, { ...task, ...row, areas: spec.areas }, active)) fail("state", "another author is already changing these files");
  }
  if (changed.has("after") || changed.has("needs")) {
    const links = dependencies(hub, patch, caller);
    spec.links = replaceLinks(hub, task, Object.fromEntries(Object.entries(links).filter(([key]) => changed.has(key))));
    if (changed.has("needs")) spec.needs = patch.needs;
    connectEdges(hub, Object.values(spec.links).flat().map(edge => ({ task: task.id, ...edge })));
  }
  if (changed.has("budget")) delete spec.budgetNotice;
  delete spec.startFailures;
  Object.assign(spec, { limits, git });
  const update = { ...task, ...row, spec };
  if (typeChanged || ["until", "best", "pass", "else", "done"].some(k => changed.has(k))) {
    spec.sheet = pin(hub, update, spec.done ?? [], caller);
  }
  hub.tables.task.set(task.id, { ...row, spec, changed: hub.now() });
  if (row.zone && row.zone !== task.zone) {
    if (task.zone) hub.touch("zone/" + task.zone);
    hub.touch("zone/" + row.zone);
  }
  if (changed.has("tags") || row.zone) storeTags(hub, update, spec.tags ?? []);
  if (verified) rememberIssue(hub, hub.tables.repo.get(verified.repo), task, patch.issue, verified);
  const directives = ["repo", "branch", "into", "pull", "merge", "before", "issue", "with"].filter(k => changed.has(k));
  if (directives.length && hub.modules.repo.configured(hub, task))
    hub.modules.repo.want(hub, task.id, Object.fromEntries(directives.map(k => [k, remove.includes(k) ? null : patch[k]])), caller, task);
  if (changed.has("budget") && task.lacks === "budget" && task.state === "held" && budget(hub, task.id).ok) {
    if (!halted(hub, "task/" + task.id).length && enclosed(hub, task)) go(hub, task.number, caller.name);
  }
  if (spec.sheet?.digest !== task.spec?.sheet?.digest && ["done", "verify", "landing"].includes(task.state))
    revise(hub, update, spec.sheet, caller.name);
  inform(hub, task, caller.name, "changed");
  if (task.state === "doing" && (changed.has("after") || changed.has("needs")) && unmet(hub, task.id, false).length)
    move(hub, task.id, "waiting", caller.name, { owner: null, verifier: null });
  weighTree(hub, task.id);
  hub.emit("task.changed", { ref: "task/" + task.id, zone: task.zone, by: caller.name,
    data: { title: task.title, what: [...changed].join(", ") } });
}


/** Landing members keep their branch and evidence. Only the remaining work changes hands. */
export const packKey = t => t.pack ? `${t.zone}/${t.pack}` : t.id;
export const packOf = (hub, task) => !task.pack ? [task]
  : (order(graphOf(hub, "zone IS ? AND pack = ? AND state NOT IN ('done', 'dropped', 'landing')", task.zone, task.pack)).sorted ?? []);

function collision(zones, task, active) {
  const place = t => zones.get(t.zone)?.project?.repo ?? t.zone;
  return active.find(r => r.id !== task.id && r.id !== task.parent &&
    !(r.state === "landing" && task.pack && task.pack === r.pack && task.zone === r.zone) &&
    !(task.spec?.rival && r.spec?.rival && task.parent === r.parent) && place(r) === place(task) && meets(task, r));
}

/**
 * What may begin now, the most pressing first: packs of which every task is ready or needs only others of the same pack, whose files
 * nobody else is changing. Tasks of one pack count once.
 */
export function startable(hub) {
  const open = graphOf(hub, "state NOT IN ('done', 'dropped') AND kind NOT IN ('request', 'decision')");
  const zones = new Map(hub.tables.zone.all().map(z => [z.id, z]));
  const running = open.filter(t => RUNNING.includes(t.state));
  const hasAsked = Boolean(hub.store.value("SELECT 1 FROM edge WHERE state = 'asked' LIMIT 1"));
  const hasChildren = new Set();
  for (const t of open) if (t.parent) hasChildren.add(t.parent);
  const packs = Map.groupBy(open.filter(t => t.state !== "landing"), packKey), found = [];
  for (const members of packs.values()) {
    if (zones.get(members[0].zone)?.state !== "open") continue;
    if (!members.every(t => ["ready", "waiting"].includes(t.state) && !blockedByPause(hub, t) && (!t.parent || enclosed(hub, t)) && readyWhen(hub, t))) continue;
    if (!members.every(t => (!hasAsked && !t.parent && !hasChildren.has(t.id) && !t.needs?.length) ||
        unmet(hub, t.id).every(({ needs }) => members.some(m => m.id === needs)))) continue;
    if (running.length && members.some(t => collision(zones, t, running))) continue;
    if (members.length === 1) {
      const only = members[0];
      found.push({ ...only, members: [only.id], priority: only.priority ?? 2 });
    } else {
      const first = rank(members, open)[0];
      found.push({ ...first, members: (order(members).sorted ?? members).map(t => t.id), priority: Math.min(...members.map(t => t.priority ?? 2)) });
    }
  }
  return rank(found, open);
}

export function group(hub, ids, pack) {
  for (const id of ids) hub.tables.task.set(id, { pack });
}

function waits(hub, task, reason) {
  const waits = reason?.say ?? null, lacks = reason?.for ?? null;
  if (task && typeof task === "object" && "waits" in task && "lacks" in task &&
      (task.waits ?? null) === waits && (task.lacks ?? null) === lacks) return;
  const t = taskOf(hub, typeof task === "string" ? task : task.id);
  if (t.waits === waits && t.lacks === lacks) return;
  if (!localZone(hub, t.zone)) fail("usage", "only the home of a task can change it");
  hub.tables.task.set(t.id, { waits, lacks, changed: hub.now() });
  hub.emit("task.waits", { ref: "task/" + t.id, zone: t.zone, by: "hub", data: { from: t.lacks, for: lacks } });
}

function give(hub, claim, offer) {
  const t = taskOf(hub, claim.task?.id ?? claim.task);
  if (halted(hub, "task/" + t.id).length) fail("state", "a person has paused this task; lift the pause before continuing");
  const slot = claim.what === "repair" ? "work" : claim.what;
  oneOf(slot, ["work", "verify", "plan", "land"], "a task assignment");
  const agent = offer.session?.name ?? offer.session ?? claim.session;
  const state = slot === "verify" ? "verify" : slot === "land" ? "landing" : "doing";
  if (t.state !== (state === "doing" ? "ready" : state)) fail("state", "the task is not ready for this assignment");
  if (claim.person && t.person && claim.person !== t.person) fail("state", "the task belongs to a different person");
  if (state === "doing" && (!enclosed(hub, t) || !readyWhen(hub, t) || unmet(hub, t.id).length)) fail("state", "a prerequisite is not ready");
  if (slot === "verify") checkIndependent(hub, t, agent);
  if (state === "doing" && agent) checkWorker(hub, t, agent);
  const epoch = nextEpoch(hub, t);
  const given = { ...(t.epoch?.[0] === epoch[0] && t.given), [slot]: epoch };
  move(hub, t.id, state, "hub", { epoch, given, waits: null, lacks: null,
    ...(state === "doing" && agent && { owner: agent, verifier: null, branch: offer.branch }), ...(slot === "verify" && agent && { verifier: agent }) });
  return epoch;
}

function releaseSlot(hub, id, slot, why) {
  const t = taskOf(hub, id);
  if (!localZone(hub, t.zone)) fail("usage", "only the home of a task can change it");
  const given = { ...t.given };
  delete given[slot];
  if (slot === "verify") {
    hub.tables.task.set(t.id, { verifier: null, given, waits: null, lacks: null, changed: hub.now() });
    hub.emit("task.verify", { ref: "task/" + t.id, zone: t.zone, by: "hub", data: { title: t.title, why } });
  } else if (slot === "land") {
    hub.tables.task.set(t.id, { given, waits: null, lacks: null, changed: hub.now() });
    hub.emit("task.landing", { ref: "task/" + t.id, zone: t.zone, by: "hub", data: { title: t.title, why } });
  }
}

function checkIndependent(hub, t, agent) {
  if (!agent) return;
  if (participants(hub, t.id).includes(agent)) fail("state", "nobody proves his own work");
  const session = hub.tables.session?.get(agent);
  if (!session || !hub.modules.post?.independent) return;
  const ind = hub.modules.post.independent(hub, t, session);
  const m = /^submission author @(\S+) has ambiguous lineage$/.exec(ind.why ?? "");
  if (!ind.ok && !/submission authorship is unknown/.test(ind.why) && !(m && !hub.tables.session.get(m[1]))) fail("state", ind.why || "nobody proves his own work");
}

function checkWorker(hub, task, name) {
  const worker = hub.tables.session.get(name), who = task.spec?.limits?.who;
  const apart = task.spec?.apart;
  if (apart?.must && (!worker?.model || apart.families.includes(worker.family ?? familyOf(worker.model))))
    fail("state", "this task needs a different model family");
  if (who?.length && !who.some(a => a === "@" + name || worker && a === "@" + worker.zone + "/" + worker.role))
    fail("usage", "T" + task.number + " is for " + who.join(", ") + "; you are " + name);
}

function appendCondition(hub, id, sentence, by) {
  const t = editable(hub, id);
  if (t.state === "dropped") fail("state", "this task was dropped");
  const prefix = /^n\d+:/.exec(sentence)?.[0];
  if (!prefix) fail("usage", "name the notice before its answer");
  // An answer is prose, never a check command, scale or modifier on the condition.
  const line = sentence.trim().replace(/\s+/g, " ").replace(/\)$/, ").");
  if (/^n\d+:\s*(?:`|check:|rubric:)/.test(line)) fail("usage", "describe the decision in words");
  const done = [...(t.spec.done ?? [])], index = done.findIndex(s => s.startsWith(prefix));
  if (done[index] === line) return;
  done[index < 0 ? done.length : index] = line;
  const next = { ...t, spec: { ...t.spec, done } };
  revise(hub, next, pin(hub, next, done, { name: by }), by);
}

function approvePlan(hub, id, by) {
  const request = editable(hub, id);
  if (request.kind !== "request" || OVER.includes(request.state)) fail("state", "Choose an open request to approve.");
  if (!request.spec.look) return [];
  for (const z of request.spec.pendingZones ?? []) {
    openZone(hub, z.id, { title: z.title, zh: z.zh, goal: z.goal, isolated: z.isolated }, by);
  }
  move(hub, request.id, request.state, by, { spec: { ...request.spec, look: false, pendingZones: undefined } });
  const released = [];
  for (const part of hub.tables.task.all("WHERE request=? AND era IS NULL AND state='held' AND lacks='plan' ORDER BY number", request.id)) {
    const paused = part.held || halted(hub, "task/" + part.id).length;
    move(hub, part.id, paused ? "held" : "waiting", by, { lacks: null });
    if (!paused) released.push(part.id);
  }
  weighTree(hub, request.id);
  return released;
}

function updateRequest(hub, id, updates, by, { needsPlan } = {}) {
  const t = editable(hub, id);
  if (t.kind !== "request" || t.state === "dropped") fail("state", "choose a request that has not been dropped");
  const { startFailures: _sf, ...cleanSpec } = t.spec ?? {};
  const nextState = t.state === "done" ? "doing" : t.state;
  const deadOwner = t.owner && hub.tables.session.get(t.owner)?.ended != null;
  const spec = { ...cleanSpec, updates, ...(needsPlan ? { needsPlan: true } : {}) };
  const row = move(hub, t.id, nextState, by, { ...(needsPlan && (deadOwner || t.state === "done") ? { owner: null } : {}), spec });
  if (needsPlan && nextState === t.state) {
    hub.emit("task.changed", { ref: "task/" + t.id, zone: t.zone, by, data: { title: t.title, what: "order updated" } });
  }
  return row;
}

function pauseForPoint(hub, id, change, by) {
  const t = editable(hub, id);
  return move(hub, t.id, "held", by, { spec: { ...t.spec, ...change } });
}

function extendBudget(hub, id, amount, caller) {
  const t = editable(hub, id), limit = t.spec.limits?.budget;
  if (!Number.isFinite(amount) || amount <= 0) fail("usage", "give a positive amount to add to this budget");
  if (!limit?.cost || OVER.includes(t.state)) fail("state", "choose an open task with a spending limit");
  const caps = ["$" + (limit.cost + amount)];
  if (limit.tokens) caps.push(limit.tokens + " tokens");
  if (limit.hours) caps.push(limit.hours + " h");
  editSheet(hub, t, ["budget: " + caps.join(", ")], [], [], caller);
}

function pausable(hub, id, caller) {
  const t = editable(hub, id), scope = access(hub, caller);
  if (!allows(scope, "lead", t.zone) && !allows(scope, "own", t) && t.owner !== caller.name)
    fail("right", "only the owner or a lead can pause or release this task");
  if (t.held) fail("state", "The guard has withheld this task. Review its case first.");
  if (t.state === "dropped") fail("state", "this task was dropped");
  return { t, human: scope.human };
}

function liftPauses(hub, task, caller) {
  const scope = "task/" + task.id, pauses = halted(hub, scope).filter(h => h.scope === scope);
  if (!pauses.length) return false;
  if (pauses.some(h => h.person) && !access(hub, caller).human) fail("person", "only a person can lift a person's halt");
  lift(hub, scope, caller, { ids: pauses.map(h => h.id) });
  return true;
}

function cancelPausedVerification(hub, t, verifier) {
  if (!t.spec?.proof) return;
  const proof = hub.tables.proof.get(t.spec.proof);
  if (!proof || proof.ended != null) return;
  let cancelled = false;
  for (const request of proof.asked) {
    if (request.void || request.how === "person") continue;
    const closed = hub.tables.session.get(request.agent)?.ended != null;
    if (request.agent === verifier || closed) {
      hub.modules.check.cancel(hub, proof.id, request.invite, "The paused verification needs a new assignment.");
      cancelled = true;
    }
  }
  if (!cancelled && proof.state === "asking") hub.modules.check.decide(hub, proof.id);
}

function resumePaused(hub, t, caller) {
  if (t.state === "doing") {
    const ownerRow = t.owner && hub.tables.session.get(t.owner);
    if (ownerRow && !ownerRow.ended && !ownerRow.after && enclosed(hub, t) && !unmet(hub, t.id).length) {
      const epoch = nextEpoch(hub, t);
      move(hub, t.id, "doing", caller.name, { epoch, given: { ...t.given, work: epoch } });
      hub.emit("task.changed", { ref: "task/" + t.id, zone: t.zone, by: caller.name, data: { title: t.title, what: "resumed", epoch } });
    }
  } else if (t.state === "verify") {
    const verifier = t.verifier;
    move(hub, t.id, "verify", caller.name, { verifier: null, back: null, waits: null, lacks: null });
    cancelPausedVerification(hub, t, verifier);
  }
}

export function go(hub, id, by) {
  const t = taskOf(hub, id);
  const plan = t.kind === "request";
  if (t.state !== "held" && !(plan && t.state === "waiting")) return;
  const again = t.spec?.closed === t.round;
  const reassign = plan && t.state === "held" && (t.owner || t.back === "ready");
  const resume = plan ? reassign ? "ready" : "doing" : t.back;
  const ownerRow = t.owner && hub.tables.session.get(t.owner);
  const keepOwner = !again && !plan && resume === "doing" && Boolean(ownerRow && !ownerRow.ended && !ownerRow.after)
    && enclosed(hub, t) && !unmet(hub, t.id).length;
  const state = again ? "waiting" : keepOwner ? "doing" : !plan && resume === "doing" ? "waiting" : resume ?? "waiting";
  const { startFailures: _sf, ...cleanSpec } = t.spec ?? {};
  const change = again ? { ...reset(t), ...(t.spec?.startFailures && { spec: { ...reset(t).spec, startFailures: undefined } }) }
    : { back: null, waits: null, lacks: null, ...(t.spec?.startFailures && { spec: cleanSpec }) };
  if (keepOwner) {
    const epoch = nextEpoch(hub, t);
    change.epoch = epoch;
    change.given = { ...t.given, work: epoch };
  }
  if (state === "waiting" || reassign) change.owner = null;
  if (state === "waiting" || state === "verify") change.verifier = null;
  move(hub, t.id, state, by, change);
  if (state === "verify") cancelPausedVerification(hub, t, t.verifier);
  if (again && t.kind === "module") repeatParts(hub, t.id);
  else weighTree(hub, t.id);
}

// History is evaluation input. Persisting it in every round would grow the next event exponentially.
export function close(hub, id, how, { last, rounds, ...facts }, why, result = {}) {
  const t = taskOf(hub, id), n = t.round ?? 1;
  const meta = { round: facts.round, epoch: facts.epoch, proof: facts.proof, digest: facts.sheetDigest, ...result };
  if (t.state !== "verify" || t.spec?.closed === n || !current(hub, t, meta)) return t;
  oneOf(how, ["enough", "again", "undecided"], "a judgement");
  const previous = t.tries ? roundsOf(hub, t, n - t.tries) : [];
  const { entry, next, selected } = outcome(t, how, facts, previous, hub.setting("tries"));
  const failure = faultSignature(facts, why, result.output);
  const prior = previous.findLast(r => r.why === "fault");
  const repeated = failure && failure === prior?.failure;
  const ended = hub.now(), at = t.spec?.began ?? t.started ?? t.created;
  const by = result.by ?? "hub";
  const data = { ...entry, failure, title: t.title, say: "Round {n} of “{title}” ended.", at, ended, lacked: why ?? [], seconds: (ended - at) / 1000, cost: facts.cost ?? 0 };
  const pass = hub.emit("task.round", { ref: "task/" + t.id, zone: t.zone, by: "hub", data: roundEvent(hub, data) });
  const spec = { ...t.spec, closed: n, proof: undefined };
  const tries = (t.tries ?? 0) + Number(how === "again");
  const change = { spec, verifier: null, tries, met: facts.met ?? null, score: facts.score ?? null };
  if (next === "deliver") {
    Object.assign(spec, { commit: selected.commit, selected: selected.n });
    if (selected.n !== n && selected.facts.proof) spec.subject = hub.tables.proof.get(selected.facts.proof)?.subject;
    if (t.spec.rival) spec.candidate = { best: selected.best, order: pass.seq };
    const state = delivery(hub, t, spec);
    spec.recheck = undefined;
    if (state === "held") return move(hub, t.id, state, by, { ...change, text: "The selected submission is no longer available." });
    return move(hub, t.id, state, by,
      { ...change, tries: t.tries, verifier: t.verifier, text: spec.verdict?.text, met: true, score: selected.score, bundle: selected.bundle, story: "task.accepted" });
  }
  const text = Array.isArray(why) ? why.join("; ") : why;
  if (next === "again") {
    spec.began = ended;
    spec.recheck = undefined;
    const owner = t.owner && hub.tables.session.get(t.owner);
    const repeat = hub.tables.task.count("parent = ? AND era IS NULL", t.id);
    if (repeated) {
      const family = owner?.family ?? familyOf(owner?.model);
      hub.emit("task.stuck", { ref: "task/" + t.id, by: "hub", zone: t.zone, level: 1,
        data: { how: "same", title: t.title, rounds: [prior.n, n] } });
      if (t.model || spec.apart || !family)
        return move(hub, t.id, "held", by, { ...change, text: t.model ? "the fixed model cannot be replaced" : "the same fault returned" });
      spec.apart = { families: [family], must: true, rounds: [prior.n, n] };
    }
    const continuing = !repeat && !repeated && !result.repair && owner && owner.ended == null && !owner.after &&
      (t.spec.subject?.kind !== "tree" || t.given?.work);
    const row = startRound(hub, t, change, by, text, continuing, repeat);
    if ((repeat || continuing) && facts.proof && owner && !owner.ended) {
      const details = (result.failed ?? []).map(f => {
        const counts = [
          f.passed != null && f.passed + " passed",
          f.failed != null && f.failed + " failed",
          f.skipped != null && f.skipped + " skipped"
        ].filter(Boolean).join(", ");
        const head = [f.name, f.run && ("R" + f.run), counts, !counts && f.why].filter(Boolean).join(" · ");
        const excerpt = f.detail ? String(f.detail).trim().slice(-1200) : "";
        return excerpt ? head + "\n" + excerpt : head;
      });
      const body = details.length ? details.join("\n\n")
        : typeof result.output === "string" && result.output.trim() ? result.output.trim().slice(-1200) : "";
      tell(hub, owner.name, "T" + t.number + " came back: " + (text || "another round is needed") + "\n" + nameOf(t) + (body ? "\n\n" + body : ""), { task: t.id, urgent: true });
    }
    return row;
  }
  const reported = hub.tables.trouble.count("task = ? AND solved IS NULL AND era IS NULL AND class IN ('test', 'repository')", t.id);
  const undecided = how === "undecided" && !tries;
  const exhausted = next === "held" && how === "again";
  return move(hub, t.id, next, by, {
    ...change, ...(how === "undecided" && { how }),
    ...(exhausted && { class: "test", code: "tries.used", thing: "task/" + t.id }),
    level: reported || next !== "held" || undecided ? 1 : 2,
    text, story: undecided ? undefined : "task.repeated"
  });
}

function startRound(hub, t, change, by, text, continuing, repeat = false) {
  const active = repeat || continuing;
  const epoch = continuing ? nextEpoch(hub, t) : t.epoch;
  const row = move(hub, t.id, active ? "doing" : "ready", by, {
    ...change, owner: active ? t.owner : null, epoch, given: continuing ? { work: epoch } : {},
    round: (t.round ?? 1) + 1, text, story: "task.returned"
  });
  if (repeat) repeatParts(hub, t.id);
  // A returned pack must be assignable as a whole, without a stale author on the same branch.
  if (t.pack) for (const part of packOf(hub, t)) {
    if (part.id === t.id || part.state !== "doing" || active && part.owner === row.owner) continue;
    inform(hub, part, by, "returned the pack containing");
    move(hub, part.id, "waiting", by, { owner: null, verifier: null });
    weigh(hub, part.id);
  }
  if (active) return row;
  weigh(hub, t.id);
  return hub.tables.task.get(t.id);
}

function repeatParts(hub, parent) {
  for (const t of hub.tables.task.all("WHERE parent = ? AND era IS NULL AND state != 'dropped'", parent)) {
    if (t.spec?.limits?.once) continue;
    move(hub, t.id, "waiting", "hub", { ...reset(t), owner: null });
    repeatParts(hub, t.id);
  }
  weighTree(hub, parent);
}

function staleReadings(hub, caller) {
  return hub.modules.context?.stale?.(hub, caller) ?? [];
}

export function handIn(hub, id, by, { note, commit, learned, used, wrong, receipt, files } = {}) {
  const task = hub.tables.task.get(id), proof = task.proof ?? hub.setting("proof")[task.kind] ?? "agent";
  if (receipt?.replaces) {
    hub.modules.check.stopProof(hub, receipt.replaces, "submission replaced");
    hub.tables.task.set(id, { verifier: null, epoch: nextEpoch(hub, task), given: { work: task.given.work } });
  } else if (task.state !== "doing") fail("usage", `T${task.number} is ${task.state}: there is nothing to hand in`);
  const spec = { ...task.spec, ...hub.modules.context.heard(hub, task, { learned, used, wrong }, by), files, said: note, commit: commit ?? task.spec?.commit };
  if (receipt) {
    spec.subject = receipt.subject;
    hub.tables.task.set(id, { bundle: receipt.hand.bundle });
  }
  if (spec.sheet?.conditions.length) {
    const row = move(hub, id, "verify", by, { spec: { ...spec, subject: receipt?.subject }, proof: "sheet", text: note, story: note ? "task.handed" : undefined });
    return begin(hub, row, by);
  }
  const state = proof === "none" ? landsOf(hub, task) ? "landing" : "done" : "verify";
  return move(hub, id, state, by, { spec, proof, text: note, story: note ? "task.handed" : undefined });
}
/** A task with a branch is done only when its zone has it. */
const landsOf = (hub, task) => Boolean(task.branch && hub.modules.repo.configured(hub, task));

function delivery(hub, task, spec) {
  return !task.spec.recheck && landsOf(hub, task) ? hub.modules.repo.selectHead(hub, task, spec) : "done";
}

export function judge(hub, id, passed, by, text) {
  const task = hub.tables.task.get(id);
  if (task.state !== "verify") fail("state", `T${task.number} is ${task.state}, not in verify (task pass/fail applies only while state is verify)`);
  checkIndependent(hub, task, by.name);
  if (task.spec?.proof) return answer(hub, task, by, passed, text);
  if (!leads(by) && task.verifier !== by.name) fail("right", `only the assigned tester can give a verdict on T${task.number}`);
  const spec = { ...task.spec, verdict: { passed, by: by.name, text: short(text, 800), at: hub.now() } };
  if (passed) {
    hub.tables.task.set(id, { spec });
    return close(hub, id, "enough", { met: true, score: 1 }, [], { by: by.name });
  }
  return sendBack(hub, task, by.name, text, spec);
}

export function sendBack(hub, given, by, text, spec) {
  const tasks = Array.isArray(given) ? given : [given];
  const repair = tasks.map(t => hub.modules.trouble.repairFor(hub, t.id)).find(r => r && r.helper !== r.task);
  const returned = tasks.map(task => {
    if (task.state === "landing") {
      if (task.spec?.closed === task.round) {
        const owner = task.owner && hub.tables.session.get(task.owner);
        const next = reset(task);
        next.spec.began = hub.now();
        return startRound(hub, task, next, by, text, !repair && owner && owner.ended == null && !owner.after);
      }
      move(hub, task.id, "verify", by);
    }
    if (spec) hub.tables.task.set(task.id, { spec });
    return close(hub, task.number, "again", { met: false, score: 0 }, [text], { by, repair });
  });
  const affected = repair ? tasks : returned.filter(t => t.state === "doing");
  for (const [owner, parts] of Map.groupBy(affected, t => t.owner)) {
    if (!owner || hub.tables.session.get(owner)?.ended) continue;
    const list = parts.map(t => "T" + t.number).join(", ");
    const reason = assertion(text) ?? short(text, 1800);
    const message = repair ? `A repair agent has taken over ${list}. Leave those files to the repair agent.`
      : `${list} came back from ${by}: ${reason}\nCorrect and hand in each returned task: swarm task hand T${parts[0].number} "what you changed"`;
    tell(hub, owner, message, { urgent: true, task: parts[0].id });
  }
  return returned[0];
}


function planHome(hub, { book, request }, caller) {
  const target = request ?? caller.task;
  if (target && taskOf(hub, target).kind === "request") return taskHome(hub, { id: target });
  const zone = parse(book.text).zones[0]?.id;
  return zone ? hub.live.helm.homeOf("zone/" + zone) : hub.ledger.id;
}

function taskHome(hub, { id, file }, caller, remote) {
  const home = hub.live.helm.homeOf("task/" + taskOf(hub, id).id);
  if ((remote || home !== hub.ledger.id) && file && file !== "-") fail("state", "use stdin for a plan or add files on the task’s home machine");
  return home;
}


function reopen(hub, id, by, why) {
  const t = editable(hub, id);
  if (![...OVER, "held"].includes(t.state)) fail("state", "this task is already open");
  if (OVER.includes(t.state)) {
    const byPerson = new Map();
    const record = row => {
      const who = row.person ?? "user";
      let zones = byPerson.get(who);
      if (!zones) byPerson.set(who, zones = new Map());
      zones.set(row.zone ?? "", (zones.get(row.zone ?? "") ?? 0) + 1);
    };
    record(t);
    for (let p = t.parent && hub.tables.task.get(t.parent); p && OVER.includes(p.state); p = p.parent && hub.tables.task.get(p.parent))
      record(p);
    for (const [who, zones] of byPerson) checkOpenLimit(hub, who, zones);
  }
  inform(hub, t, by, "reopened because " + short(why) + ":");
  const cleared = reset(t);
  if (cleared.spec?.startFailures) cleared.spec = { ...cleared.spec, startFailures: undefined };
  move(hub, t.id, "waiting", by, { ...cleared, owner: null, text: why });
  for (let p = t.parent && hub.tables.task.get(t.parent); p; p = p.parent && hub.tables.task.get(p.parent)) {
    if (OVER.includes(p.state)) {
      move(hub, p.id, p.kind === "request" ? "doing" : "waiting", by, { owner: null });
    } else if (["verify", "landing"].includes(p.state)) {
      if (p.spec?.proof) hub.modules.check.stopProof(hub, p.spec.proof, "child task reopened");
      const pSpec = { ...p.spec, proof: undefined, selected: undefined };
      const freshParent = p.spec?.closed === p.round;
      move(hub, p.id, "doing", by, {
        spec: pSpec,
        round: (p.round ?? 1) + Number(freshParent),
        tries: freshParent ? 0 : p.tries,
        met: null, score: null, verifier: null, given: {}
      });
    } else break;
  }
  weigh(hub, t.id);
}

function wake(hub, id, onlyTask) {
  const rows = hub.store.all(`SELECT e.task,t.zone FROM edge e JOIN task t ON t.id=e.task
    WHERE e.needs=? AND e.state='valid'${onlyTask ? " AND e.task=?" : ""}`, id, ...onlyTask ? [onlyTask] : []);
  for (const { task, zone } of rows) {
    if (!localZone(hub, zone)) continue;
    if (/^N\d+$/.test(id)) hub.store.run("DELETE FROM edge WHERE task=? AND needs=?", task, id);
    weighTree(hub, task);
  }
}

const taskHomeZone = (_hub, row) => row.zone ?? "";
const visibleEdge = table => `EXISTS(SELECT 1 FROM task t WHERE t.id=${table}.task)
  AND EXISTS(SELECT 1 FROM task t WHERE t.id=${table}.needs)`;

function screened(hub, caller, task) {
  for (const result of Object.values(caller.checked ?? {}).flat()) record(hub, result, { thing: "task:" + task.id });
}

function keptPart(hub, parent, caller, children, keep) {
  const chosen = keep ? taskOf(hub, keep).id : startable(hub).find(w => children.includes(w.id))?.id;
  if (!children.includes(chosen)) fail("usage", "choose one of the ready parts to keep");
  const part = taskOf(hub, chosen);
  if (parent.owner !== caller.name || !landsOf(hub, parent)) return part;
  return hub.modules.repo.keepPart(hub, parent, part, nextEpoch(hub, part)) ?? part;
}

export function assignments(assign, finishTake) {
  return {
    "task.take": { right: "work", at: taskHome, waits: true, preview: true,
      was: [{ name: "task.claim", since: "0.1", until: "0.3", at: "2026-12-31", sunset: "2027-04-01" }],
      say: "take a ready task and its whole pack", args: "<id:task>", eg: ["swarm task take T14"],
      async run(hub, { id }, caller) {
        const taken = caller.commit(() => {
          const task = editable(hub, id);
          within(hub, caller, task.zone);
          if (task.state !== "verify") checkWorker(hub, task, caller.name);
          return assign(hub, task, caller.name, caller, { syncPlace: !caller.dry });
        });
        return finishTake ? finishTake(hub, taken, caller) : taken;
      }
    },
    "task.give": { right: "lead", also: { to: "say" }, at: taskHome, waits: true, preview: true,
      say: "pass a task and its pack to another session", args: "<id:task> <to:agent>", eg: ["swarm task give T12 @ben"],
      async run(hub, { id, to }, caller) {
        const t = editable(hub, id);
        if (caller.dry) {
          const p = previewHalt(hub, "task/" + t.id, { now: false });
          const facts = [...p.facts, `handing ${t.id} to ${to} saves current work and transfers ownership`];
          return { preview: true, scope: p.scope, facts, summary: facts.join("; "), say: facts.join("; ") };
        }
        await saveBeforeTransfer(hub, t, to);
        return caller.commit(() => assign(hub, editable(hub, id), to, caller, { transfer: true }));
      }
    },
    "task.split": { right: "work", at: taskHome, screen: "book",
      say: "split your work from a task book and keep the first ready part or --keep ID", about: { keep: "Subtask ID from the book to keep assigned to you" }, args: "<id:task> <book:local> --keep:text", eg: ["swarm task split T12 parts.md"],
      run(hub, { id, book: file, keep }, caller) {
        const t = editable(hub, id);
        within(hub, caller, t.zone);
        if (!["doing", "ready"].includes(t.state)) fail("state", "split a ready or running task");
        if (t.owner && t.owner !== caller.name && !chief(caller)) fail("state", "only the author can split this work");
        const text = file?.text;
        if (typeof text !== "string") fail("usage", "send a task book via stdin or a prepared local file");
        const { children } = load(hub, text, principal(hub, caller), t);
        screened(hub, caller, t);
        inform(hub, t, caller.name, "split");
        move(hub, t.id, "doing", caller.name, { kind: "module", owner: null, pack: null,
          spec: { ...t.spec, splitOf: t.kind, participants: participants(hub, t.id) } });
        return assign(hub, keptPart(hub, t, caller, children, keep), caller.name, caller);
      }
    }
  };
}

export const task = {
  audits: {
    endedWorker: {
      sql: `SELECT t.id,t.zone,t.owner,t.epoch FROM task t JOIN session s ON s.name=t.owner
        WHERE t.state='doing' AND t.era IS NULL AND s.ended IS NOT NULL AND s.after IS NULL
          AND t.kind NOT IN ('request','module') AND t.lacks IS NOT 'plan'`,
      mend(hub, [t]) {
        const worker = hub.tables.session.get(t.owner);
        if (worker?.ended == null || worker.after || hub.modules.post.pendingSuccessor(hub, worker)) return false;
        if (!localZone(hub, t.zone) || !hub.store.value("SELECT 1 FROM task WHERE id=? AND owner=? AND epoch IS ? AND state='doing'", t.id, t.owner, t.epoch)) return false;
        move(hub, t.id, "ready", "hub", { owner: null, verifier: null });
      }
    }
  },
  name: "task", skill: "swarm-task", needs: ["type", "zone", "log", "check", "context", "message", "post"],
  events: Object.fromEntries([
    ...STATES.map(state => "task." + state), "task.added", "task.changed", "task.orphaned", "task.round",
    "task.saved", "task.spent", "task.late", "task.stuck", "task.waits", "task.wanted", "plan.loaded",
    "edge.asked", "edge.marked", "edge.decided", "edge.valid", "edge.refused"
  ].map(name => [name, { keep: name === "task.round" ? "ever" : "year" }])),
  handles: { task: { form: /^(?:T[1-9]\d*|[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*-[1-9]\d*)$/, show: "task.show", find: lookup, id: t => t.id, place: t => t.zone } },
  resolve: taskOf, move, add: addTask, participants, target, types, reopen, wake, close, give, releaseSlot, sendBack, waits, go, startable, budget, settle, booked, want, facts, handover, save, saveSession,
  waitFor, accept, extendBudget, appendCondition, updateRequest, pauseForPoint, approvePlan, releaseAfterFailure, clearStartFailures,
  planOrder(hub, request) {
    return move(hub, request.id, "ready", "hub", { owner: null });
  },
  setBranch(hub, id, branch) {
    if (id && branch && !hub.tables.task.get(id)?.branch) hub.tables.task.set(id, { branch });
  },
  sql: `CREATE TABLE IF NOT EXISTS task (
    id TEXT PRIMARY KEY, number INTEGER NOT NULL UNIQUE, zone TEXT, kind TEXT NOT NULL, title TEXT, zh TEXT, state TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 2,
    pack TEXT, parent TEXT, owner TEXT, verifier TEXT, size TEXT, class TEXT, model TEXT, proof TEXT, why TEXT, branch TEXT, tries INTEGER,
    spec TEXT, by TEXT, created INTEGER NOT NULL, changed INTEGER NOT NULL, started INTEGER, finished INTEGER, held INTEGER, machine TEXT NOT NULL DEFAULT 'here', era TEXT,
    person TEXT, private INTEGER, key TEXT, request TEXT, epoch TEXT, given TEXT, origin INTEGER, trace TEXT, round INTEGER,
    score REAL, met INTEGER, due INTEGER, back TEXT, waits TEXT, lacks TEXT, bundle TEXT, saved TEXT
  );
  CREATE INDEX IF NOT EXISTS task_request ON task(request);
  CREATE INDEX IF NOT EXISTS task_order ON task(json_extract(spec, '$.order')) WHERE kind='request' AND era IS NULL;
  CREATE INDEX IF NOT EXISTS task_signature ON task(json_extract(spec, '$.signature'), created) WHERE kind='request' AND era IS NULL;
  CREATE INDEX IF NOT EXISTS request_changed ON task(changed DESC) WHERE kind='request' AND era IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS task_key ON task(request, key) WHERE key IS NOT NULL;
  CREATE INDEX IF NOT EXISTS task_open ON task(priority, number) WHERE state NOT IN ('done','dropped');
  CREATE INDEX IF NOT EXISTS task_open_person ON task(coalesce(person, 'user'), zone) WHERE era IS NULL AND state NOT IN ('done','dropped');
  CREATE INDEX IF NOT EXISTS task_state ON task(state);
  CREATE INDEX IF NOT EXISTS task_over ON task(era, coalesce(finished, changed) DESC, number DESC) WHERE state IN ('done', 'dropped');
  CREATE INDEX IF NOT EXISTS task_repair ON task(json_extract(spec, '$.trouble'));
  CREATE INDEX IF NOT EXISTS task_examples ON task(kind, class, finished DESC, number DESC) WHERE state='done';
  CREATE INDEX IF NOT EXISTS task_used ON task(zone, json_extract(spec, '$.used')) WHERE state='done' AND era IS NULL;
  CREATE INDEX IF NOT EXISTS task_era ON task(era, number);
  CREATE INDEX IF NOT EXISTS task_zone ON task(zone, state);
  CREATE INDEX IF NOT EXISTS task_parent ON task(parent);
  CREATE INDEX IF NOT EXISTS task_pack ON task(pack);
  CREATE TABLE IF NOT EXISTS edge (task TEXT NOT NULL, needs TEXT NOT NULL, why TEXT, state TEXT NOT NULL DEFAULT 'valid', request TEXT, PRIMARY KEY (task, needs)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS edge_need (needs TEXT NOT NULL, task TEXT NOT NULL, zone TEXT NOT NULL, at INTEGER NOT NULL, request TEXT, PRIMARY KEY (needs,task)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS edge_ok (task TEXT NOT NULL, needs TEXT NOT NULL, decided TEXT NOT NULL, at INTEGER NOT NULL, request TEXT, PRIMARY KEY (task,needs)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS tagged (tag TEXT NOT NULL, task TEXT NOT NULL, zone TEXT, PRIMARY KEY (tag,task)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS task_tags ON tagged(task);
  CREATE INDEX IF NOT EXISTS edge_needs ON edge(needs);`,
  tables: {
    task: { json: ["spec", "given", "epoch"], sees: "zone IN (SELECT zone FROM reach) OR (zone IS NULL AND id = (SELECT plan_task FROM meta))", writer: "zone", home: taskHomeZone },
    tagged: { writer: "zone", home: taskHomeZone, sees: "EXISTS(SELECT 1 FROM task t WHERE t.id=tagged.task)" },
    edge: { writer: "zone", sees: visibleEdge("edge"), home: (hub, edge) => hub.tables.task.get(edge.task)?.zone ?? "" },
    edge_need: { writer: "zone", home: taskHomeZone, sees: visibleEdge("edge_need") },
    edge_ok: { writer: "group", sees: visibleEdge("edge_ok") }
  },
  settings: {
    proof: { global: true, value: PROOF, say: "who proves a finished task of each kind: agent (an independent tester), checks (its commands alone) or none" },
    tries: { global: true, value: 3, say: "how often a task may come back before it is held for somebody to think again" },
    openTasks: {
      global: true, zoned: true, value: OPEN_TASK_LIMIT,
      validate(n) {
        if (!Number.isInteger(n) || n < 1) fail("usage", "openTasks takes a positive whole number");
      },
      say: "maximum open tasks per person, board-wide or in a zone"
    }
  },
  verbs: {
    "plan.load": { skill: "swarm-plan", at: planHome,
      right: "work", waits: true, screen: "book", say: "apply a task book or the difference from its active version",
      place: ({ book }) => book.text == null ? undefined : parse(book.text).zones.map(zone => zone.id),
      about: { request: "Request task this plan belongs to" },
      args: "<book:local> --request:task --base:int", eg: ["swarm plan load book.md --request T5"],
      more(result, args) {
        const text = typeof result === "string" ? result : result?.say;
        const ref = /^T(\d+)\b/.exec(text ?? "")?.[0]
          ?? (typeof args?.request === "string" && /^T\d+$/i.test(args.request) ? args.request.toUpperCase() : null);
        return ref ? `swarm task list --module ${ref}` : "swarm task list";
      },
      async run(hub, { book, request: wanted, base }, caller) {
        const { name } = caller;
        const text = book?.text;
        if (typeof text !== "string") fail("usage", "send the book as UTF-8 text through stdin or a prepared local file");
        const own = caller.task && hub.tables.task.get(caller.task);
        const lookup = () => {
          const t = wanted ? taskOf(hub, wanted) : own?.kind === "request" ? taskOf(hub, own.id) : undefined;
          if (t) {
            if (t.kind !== "request") fail("usage", "choose a request to plan");
            within(hub, caller, t.zone);
            if (!chief(caller) && !allows(access(hub, caller), "lead", t.zone) && t.owner && t.owner !== name && t.id !== own?.id)
              fail("right", "this request belongs to another planner");
          }
          return t;
        };
        const initial = lookup();
        const activate = version => {
          const parent = lookup();
          const { request, found, children = [], openedZones = [], pendingZones = [] } = load(hub, text, who, parent, version);
          screened(hub, caller, request);
          const impossible = [];
          for (const id of children) {
            const child = hub.tables.task.get(id);
            const why = hub.live.diagnose?.task?.(hub, child);
            if (why?.lasting) impossible.push({ id: child.id, n: child.number, waits: why.say, lacks: why.for });
          }
          if (!leads(caller)) tell(hub, "lead", `${name} loaded T${request.number} “${short(request.title)}” with ${some(found.tasks.length, "task")}.`);
          const zoneNote = openedZones.length ? "\nOpened zones: " + openedZones.map(z => z.id).join(", ") + "."
            : pendingZones.length ? "\nZones to open on approval: " + pendingZones.map(z => z.id).join(", ") + "." : "";
          const warn = impossible.length ? "\n" + impossible.map(x => `T${x.n}: ${x.waits}`).join("\n") : "";
          const planNote = version?.version ? `\nPlan saved: ${version.path}@${version.version} (reload with --base ${version.version}; history: swarm file log ${version.path})` : "";
          const say = `T${request.number} ${request.title}\n${report(found)}${zoneNote}${planNote}${warn}`;
          return caller.json ? { id: request.id, version: version?.version, diff: found.diff,
            ...(openedZones.length && { openedZones: openedZones.map(z => z.id) }),
            ...(pendingZones.length && { pendingZones: pendingZones.map(z => z.id) }),
            ...(impossible.length && { impossible }), say } : say;
        };
        const who = caller.name === "user" && caller.role === "user" && !caller.person ? { ...local, ...caller }
          : caller.since != null && !caller.person ? { ...caller, person: "user", trust: "swarm" } : caller;
        if (initial?.zone || initial?.spec?.plan || who.person === who.name && who.name === "user") {
          const number = initial?.number ?? (hub.store.value("SELECT max(number) FROM task") ?? 0) + 1;
          const zone = initial?.zone ?? parse(text).zones[0]?.id;
          const target = initial ?? { id: zone + "-" + number, number, zone };
          if (!initial && (hub.ledger || !zone)) fail("usage", "create a request before loading a linked book");
          return versioned(hub, target, text, base, who, version => {
            if (!initial && (hub.store.value("SELECT max(number) FROM task") ?? 0) + 1 !== number)
              fail("usage", "another task was created; retry the book");
            return activate(version);
          });
        }
        if (base != null || initial?.spec?.plan) fail("usage", "a versioned request is required for --base");
        return caller.commit(() => activate());
      }
    },
    "task.add": {
      right: "work", at: "zone", boards: { type: "task", tags: tagRef },
      say: "adds one task: new work, a fault, a second thought",
      about: { type: "Task type", line: "Task book field line (for example 'needs: T1')" },
      args: "<title:text...> --zone!:zone --type:type --tags:type, --done:text* --set:text* --line:text* --parent:task",
      eg: ["swarm task add \"Import loses the last line\" --zone core --type fix --tags bug"],
      run(hub, { title, zone, type, tags, line = [], set = [], done, parent }, caller) {
        within(hub, caller, zone);
        const patch = patchOf(line, set);
        if (type && patch.type || tags && patch.tags || done && patch.done.length) fail("usage", "give each field once");
        const input = { ...patch, title, zone, type: type ?? patch.type ?? "build", tags: tags ?? patch.tags,
          done: done ?? patch.done, things: patch.needs };
        if (input.person != null && input.person !== (caller.person ?? caller.name))
          fail("right", "a task can only be assigned to your own person");
        prepare(hub, input, message => { fail("usage", message); });
        if (input.type === "decision") fail("state", "use swarm need for a decision");
        if (input.done.length) input.sheet = pin(hub, input, input.done, caller);
        const whole = parent && editable(hub, parent);
        if (whole) {
          within(hub, caller, whole.zone);
          if (whole.zone !== zone) fail("usage", "put a part in its parent's zone");
          inheritParts([input], whole);
        }
        const links = dependencies(hub, input, caller);
        const fields = bookRow(input, hub.now());
        if (input.with) fields.spec.git.with = consumer(hub, { ...fields, parent: whole?.id }, input.with);
        const added = addTask(hub, { ...fields, pack: input.pack, parent: whole?.id, needs: Object.values(links).flat(),
          spec: { ...fields.spec, links, from: caller.task } }, caller.name);
        screened(hub, caller, added);
        const why = hub.live.diagnose?.task?.(hub, added);
        const impossible = Boolean(why?.lasting);
        const baseSay = `T${added.number} ${added.id} is ${added.state}`;
        return { id: added.id, n: added.number, state: added.state,
          ...(impossible && { impossible: true, waits: why.say, lacks: why.for }),
          say: impossible ? `${baseSay}: ${why.say}` : baseSay };
      }
    },
    "condition.add": { right: "work", at: taskHome,
      say: "ask for one more condition", args: "<id:task> <condition:text...>", eg: ["swarm condition add T12 \"The page works at 360 px\""],
      run(hub, { id, condition }, caller) {
        const t = taskOf(hub, id);
        within(hub, caller, t.zone);
        want(hub, t.id, [condition], caller);
        screened(hub, caller, t);
      }
    },
    "condition.drop": { right: "work", at: taskHome,
      say: "remove a condition with a reason", args: "<id:task> <name:text> <why:text...>", eg: ["swarm condition drop T12 clear \"moved to T14\""],
      run(hub, { id, name, why }, caller) {
        const t = taskOf(hub, id);
        within(hub, caller, t.zone);
        dropCondition(hub, t, name, why, caller);
        screened(hub, caller, t);
      }
    },
    "task.set": { right: "work", at: taskHome, validate: checkIssue,
      say: "changes lines of a task, written as in the book",
      about: { line: "Task book field line to set (for example 'most: 5')" },
      args: "<id:task> --line:text* --set:text* --remove:text,",
      eg: ["swarm task set T12 --line 'most: 5'"],
      run(hub, { id, line = [], set = [], remove = [] }, caller, verified) {
        const t = editable(hub, id);
        within(hub, caller, t.zone);
        if (!line.length && !set.length && !remove.length) fail("usage", "supply a line, field value or field to remove");
        editSheet(hub, t, line, set, remove, caller, verified);
        screened(hub, caller, t);
      }
    },
    "task.reopen": { right: "work", at: taskHome,
      say: "return finished work to the queue and tell its author why", args: "<id:task> <why:text...>", eg: ["swarm task reopen T9 \"fails on empty files\""],
      run(hub, { id, why }, caller) {
        const t = editable(hub, id);
        within(hub, caller, t.zone);
        reopen(hub, t.id, caller.name, why);
      }
    },
    "task.hand": { right: "work", at: taskHome, waits: true, tool: true,
      say: "hand in committed work for verification",
      args: "<id:task> [note:text...] --commit:text --file:local* --learned:text --used:file* --wrong:file*", eg: ["swarm task hand T12 \"Reads a line of every kind\""],
      async run(hub, args, caller) {
        const { id, note, file = [], learned, used } = args;
        const t = editable(hub, id);
        const former = participants(hub, t.id).includes(caller.name) ||
          Boolean(hub.tables.place.first("WHERE task=? AND session=? AND role='work' ORDER BY created DESC", t.id, caller.name));
        const staleHand = Boolean(args.hand && args.hand.task === t.id && !current(hub, t, args.hand, "work"));
        const reassigned = former && (t.owner ? t.owner !== caller.name : ["ready", "done", "landing", "dropped"].includes(t.state));
        if (reassigned || staleHand) return keepLate(hub, t, args, caller);
        if (t.owner && t.owner !== caller.name && !leads(caller)) fail("right", "this task belongs to another author");
        const receipt = await receive(hub, t, args, caller);
        return withEvidence(hub, t, file, caller, files => {
          checkReceipt(hub, t.id, caller.name, receipt);
          const latest = editable(hub, id);
          if (latest.owner !== t.owner || latest.round !== t.round || latest.spec?.sheet?.digest !== t.spec?.sheet?.digest)
            fail("state", "the task changed during hand-in");
          const after = handIn(hub, t.id, caller.name, { note, commit: receipt?.hand.commit ?? args.commit, learned, used, wrong: args.wrong, receipt, files });
          const stale = staleReadings(hub, caller);
          const say = `T${t.number} is ${after.state === "verify" ? "handed in; somebody else tests it now, and you hear of the result" : after.state}`;
          if (!stale.length) return say;
          const changed = stale.map(s => `A${s.id} (${s.path}: read @${s.read}, now @${s.version})`).join(", ");
          return { say: `${say}\nChanged since you read them: ${changed}`, stale };
        });
      }
    },
    "task.pass": { right: "work", at: taskHome, waits: true,
      say: "your verdict as its tester: it does what it has to; say what you ran",
      args: "<id:task> <text:text...> --file:local* --saw:text*", eg: ["swarm task pass T9 \"Tried empty, one line and 1 GB\" --saw result:1"],
      run: async (hub, { id, text, file, saw }, caller) => verdict(hub, id, true, text, file, { ...caller, saw })
    },
    "task.fail": { right: "work", at: taskHome, waits: true,
      say: "your verdict as its tester: what is wrong, how you saw it, what you expected",
      args: "<id:task> <text:text...> --file:local*", eg: ["swarm task fail T9 \"Loses the last line\""],
      run: async (hub, { id, text, file }, caller) => verdict(hub, id, false, text, file, caller)
    },
    "task.accept": { right: "lead", at: taskHome,
      say: "record an exception without overriding a person or a landing check", args: "<id:task> <why:text...>", eg: ["swarm task accept T9 \"good enough for the demo\""],
      run: (hub, { id, why }, caller) => accept(hub, editable(hub, id), caller, why)
    },
    "task.hold": { right: "work", undo: "task.free", at: taskHome, preview: true,
      say: "pause the task until it is freed", args: "<id:task> [why:text...]", eg: ["swarm task hold T12"],
      run(hub, { id, why }, caller) {
        const { t, human } = pausable(hub, id, caller);
        if (caller.dry) {
          const p = previewHalt(hub, "task/" + t.id, { now: false });
          const facts = [...p.facts, `pausing ${t.id} holds current work until resumed`];
          return { preview: true, scope: p.scope, facts, summary: facts.join("; "), say: facts.join("; ") };
        }
        if (human) {
          halt(hub, "task/" + t.id, { why }, caller);
          hub.touch("task/" + t.id);
          weighDependents(hub, t.id);
          inform(hub, t, caller.name, "paused");
          return;
        }
        inform(hub, t, caller.name, "paused");
        const pause = t.state === "doing" ? t.owner : t.state === "verify" ? t.verifier : null;
        move(hub, t.id, "held", caller.name, { level: 1, text: why, pause });
      }
    },
    "task.free": { right: "work", at: taskHome,
      say: "resume a paused task or start a new round after a failed check",
      args: "<id:task>", eg: ["swarm task free T11"],
      run(hub, { id }, caller) {
        const { t } = pausable(hub, id, caller);
        const lifted = liftPauses(hub, t, caller);
        if (!lifted && t.state !== "held") fail("state", "this task is not paused");
        if (t.state === "held" || t.kind === "request" && t.state === "waiting") go(hub, t.number, caller.name);
        else {
          resumePaused(hub, t, caller);
          hub.touch("task/" + t.id);
          weighTree(hub, t.id);
          complete(hub, t.id);
          weighDependents(hub, t.id);
          if (t.state === "landing") hub.modules.repo?.retry?.(hub, t);
        }
        inform(hub, t, caller.name, "released");
      }
    },
    "task.drop": { right: "work", undo: "task.free", at: taskHome, preview: true,
      say: "it will not be done", about: { defer: "Pause first and drop after the undo window" }, args: "<id:task> <why:text...> --defer?", eg: ["swarm task drop T14 \"nobody needs it\""],
      run(hub, { id, why, defer }, caller) {
        const task = editable(hub, id);
        within(hub, caller, task.zone);
        protect(hub, task, caller);
        if (caller.dry) {
          const p = previewHalt(hub, "task/" + task.id, { now: false });
          const waitSec = hub.setting("undoFor");
          const outcome = defer ? `pauses ${task.id} first and drops it after ${waitSec} s unless undone` : `stops ${task.id} and marks it dropped`;
          const facts = [...p.facts, outcome];
          return { preview: true, scope: p.scope, facts, summary: facts.join("; "), say: facts.join("; ") };
        }
        if (defer) {
          const pause = access(hub, caller).human && (task.state === "doing" ? task.owner : task.state === "verify" ? task.verifier : null);
          if (task.state !== "held") {
            inform(hub, task, caller.name, "paused");
            move(hub, task.id, "held", caller.name, { level: 1, text: why, pause });
          }
          const due = hub.now() + hub.setting("undoFor") * 1000;
          const h = halt(hub, "task/" + task.id, {
            why, now: false,
            then: { verb: "task.drop", args: { id: "T" + task.number, why }, at: due }
          }, caller);
          return { id: task.id, n: task.number, state: "held", haltId: h.id, deferred: true, queued: { due } };
        }
        liftPauses(hub, task, caller);
        move(hub, task.id, "dropped", caller.name, { level: 1, text: why });
      } }
  },
  rows: { task: row },
  reads: taskReads(startable),
  start(hub) {
    if (hub.live.helm) hub.after(() => reconcile(hub));
    hub.tx(() => pauseRestored(hub));
    for (const { id } of hub.store.all("SELECT id FROM task WHERE state='doing' AND owner IS NOT NULL AND era IS NULL")) activity(hub, id);
    hub.tx(() => {
      for (const { id } of hub.store.all("SELECT id FROM task WHERE kind='module' AND state='doing' AND json_extract(spec,'$.limits.hands.best')"))
        rivals(hub, id);
      for (const { id, zone } of hub.store.all("SELECT id, zone FROM task WHERE state = 'doing' AND owner IS NULL AND kind NOT IN ('request','module')"))
        if (localZone(hub, zone)) move(hub, id, "waiting", "hub");
      for (const { id } of hub.store.all("SELECT id FROM task WHERE state IN ('ready', 'waiting')")) weigh(hub, id);
      for (const { id } of hub.store.all("SELECT id FROM task WHERE kind IN ('module','request') AND state = 'doing' AND era IS NULL")) complete(hub, id);
    });
  },
  on: {
    "edge.*": { at: () => "each", run(hub, { kind, ref }) {
      if (["edge.valid", "edge.refused"].includes(kind)) hub.tx(() => weighTree(hub, ref.slice(5)));
      if (hub.live.helm) hub.after(() => reconcile(hub));
    } },
    "zone.moved": { at: () => "each", run(hub, event) {
      if (hub.live.helm) {
        reapplySplitEdges(hub, { movedZone: event.zone });
        hub.after(() => reconcile(hub));
      }
    } },
    "task.*": { at: () => "each", run(hub, { ref, kind, data }) {
      if (ref?.startsWith("task/") && kind !== "task.stuck") hub.after(() => activity(hub, ref.slice(5)));
      if (["task.doing", "task.done", "task.held", "task.dropped"].includes(kind)) {
        const part = hub.tables.task.get(ref.slice(5));
        if (part?.spec?.rival && localZone(hub, part.zone)) hub.tx(() => rivals(hub, part.parent));
      }
      if (["task.doing", "task.held", "task.waiting", "task.dropped"].includes(kind)) {
        const parent = ref.slice(5);
        hub.tx(() => {
          for (const { id } of hub.store.all("SELECT id FROM task WHERE parent = ? AND era IS NULL", parent)) weighTree(hub, id);
          if (kind === "task.doing" && hub.tables.task.get(parent)?.kind === "module") complete(hub, parent);
        });
      }
      if (kind === "task.changed") {
        const t = hub.tables.task.get(ref.slice(5));
        if (t && (t.parent || t.request)) hub.tx(() => {
          complete(hub, t.parent);
          if (t.request && t.request !== t.parent) complete(hub, t.request);
        });
        return;
      }
      if (!["task.done", "task.landing"].includes(kind) && !["done", "landing"].includes(data?.from)) return;
      const id = ref.slice(5), t = hub.tables.task.get(id);
      hub.tx(() => {
        wake(hub, id);
        if (kind === "task.done") {
          complete(hub, t.parent);
          if (t.request && t.request !== t.parent) complete(hub, t.request);
        }
      });
    } },
    "plan.loaded": { at: () => "each", run(hub, { ref }) {
      if (ref?.startsWith("task/")) hub.tx(() => complete(hub, ref.slice(5)));
    } },
    "session.failed": { at: () => "each", run(hub, { ref, data }) {
      const name = ref.slice(8), s = hub.tables.session.get(name);
      if (data?.successor || s?.after || (s && hub.modules.post?.pendingSuccessor?.(hub, s))) return;
      const why = data?.why || s?.why || "session failed";
      hub.tx(() => {
        for (const t of hub.tables.task.all("WHERE owner = ? AND state = 'doing' AND era IS NULL", name)) {
          releaseAfterFailure(hub, t.id, { role: "work", cause: why, why, by: "hub" });
        }
        for (const t of hub.tables.task.all("WHERE verifier = ? AND state = 'verify' AND era IS NULL", name)) {
          releaseAfterFailure(hub, t.id, { role: "verify", cause: why, why, by: "hub" });
        }
      });
    } },
    "task.dropped": { at: () => "each", run(hub, { ref, by }) {
      const id = ref.slice(5), t = hub.tables.task.get(id);
      const waits = hub.store.all("SELECT t.number FROM edge e JOIN task t ON t.id = e.task WHERE e.needs = ? AND t.state = 'waiting'", id);
      if (waits.length && localZone(hub, t.zone)) hub.emit("task.orphaned", { ref, zone: t.zone, by, level: 2, data: { title: t.title, n: waits.length },
        detail: "Change the dependencies of " + waits.map(w => "T" + w.number).join(", ") + " before they can continue." });
      complete(hub, t.parent);
      if (t.request && t.request !== t.parent) complete(hub, t.request);
    } }
  }
};

function complete(hub, parent) {
  const t = parent && hub.tables.task.get(parent);
  if (!t || t.era || t.spec?.limits?.hands?.best || !localZone(hub, t.zone) || OVER.includes(t.state) || halted(hub, "task/" + parent).length
      || !hub.tables.task.count("parent = ?", parent)
      || hub.tables.task.count("parent = ? AND state NOT IN ('done', 'dropped')", parent)) return;
  if (t.kind === "request" && hub.tables.point.count("request=?", t.id)) {
    const key = "task.points/" + t.id;
    if (!hub.modules.human.isRequestReadyForReview(hub, t.id)) {
      const refs = hub.modules.human.points(hub, t.id).map(p => "point/" + t.id + "/" + p.n);
      hub.care(key, refs, () => hub.tx(() => complete(hub, t.id)));
      return;
    }
    hub.care(key, []);
  }
  if (!hub.tables.task.count("parent = ? AND state = 'done'", parent))
    return move(hub, parent, "held", "hub", { level: 1, text: "all parts were dropped" });
  if (t.kind === "module") {
    if (t.state !== "doing") return;
    const { repo } = hub.modules;
    const submission = t.spec.staged && repo.moduleHead(hub, t, t.spec);
    if (submission === null) return move(hub, parent, "held", "hub", { text: "The module branch is no longer available." });
    if (t.spec?.sheet?.conditions.length) {
      const subject = submission ? t.spec.subject : target(hub, t)?.spec.subject ?? repo.subject(hub, t.zone, t.spec.repo);
      return begin(hub, move(hub, parent, "verify", "hub", {
        ...submission, proof: "sheet", spec: { ...t.spec, subject, commit: subject?.commit }
      }), t.owner ?? t.by);
    }
    if (submission) return move(hub, parent, "landing", "hub", submission);
  }
  move(hub, parent, "done", "hub", { level: 1, story: "task.completed" });
}

function accept(hub, t, caller, why) {
  within(hub, caller, t.zone);
  if (halted(hub, "task/" + t.id).length) fail("state", "a person has paused this task; lift the pause before continuing");
  if (t.state === "done") return;
  if (t.state === "dropped" || t.state === "landing") fail("state", "cannot accept this state");
  protect(hub, t, caller);
  const proof = t.spec?.proof;
  const decisions = proof ? hub.modules.check.facts(hub, proof) : {};
  const open = (t.spec?.sheet?.conditions ?? []).filter(c => decisions[c.name]?.is !== true);
  if (open.some(c => c.by === "person" || c.sheet?.conditions.some(p => p.by === "person")))
    fail("usage", "only a person may decide a human condition");
  if (t.spec?.tags?.includes("security") && open.length) fail("usage", "security conditions need independent review");
  if (hub.tables.task.count("parent=? AND era IS NULL AND state NOT IN ('done','dropped')", t.id))
    fail("state", "finish the parts before accepting a module");
  if (landsOf(hub, t) && (!t.spec?.commit || t.spec?.subject?.kind !== "tree")) fail("state", "hand in the committed work first");
  if (proof) hub.modules.check.stopProof(hub, proof, why);
  const exception = { by: caller.name, why, open: open.map(c => c.name), at: hub.now() };
  const state = delivery(hub, t, t.spec);
  if (state === "held") fail("state", "The selected submission is no longer available.");
  inform(hub, t, caller.name, "accepted");
  move(hub, t.id, state, caller.name, { text: why, spec: { ...t.spec, exception, recheck: undefined } });
}

async function verdict(hub, id, passed, text, files = [], caller) {
  const t = taskOf(hub, id);
  const prepared = t.spec?.proof && (t.spec.subject?.kind === "tree" || files.length || t.origin != null)
    ? await prepareAnswers(hub, t, caller, passed, text, files) : undefined;
  return withEvidence(hub, t, prepared ? [] : files, caller, () => {
    const latest = taskOf(hub, id);
    if (latest.spec?.proof !== t.spec?.proof || latest.round !== t.round) fail("state", "the judgement changed");
    const after = judge(hub, t.id, passed, { ...caller, prepared }, text);
    return `T${t.number} is ${after.state}`;
  });
}
