import { fail } from "../../core/answer.mjs";
import { local, may } from "../../core/rights.mjs";
import { digest, leaves } from "../check/sheet.mjs";
import { compile } from "../../core/rule.mjs";
import { taskType } from "./types.mjs";
import { roundsOf } from "./round.mjs";

export function facts(hub, id) {
  const t = hub.handles.get("task").find(hub, id), n = t.tries ?? 0;
  const rounds = n ? roundsOf(hub, t, t.round - n).map(r => r.facts) : [];
  return { ...t.spec?.data, round: n + 1, due: t.due, now: hub.now(), last: rounds.at(-1) ?? null, rounds };
}

export function retain(base, previous) {
  const additions = previous?.conditions.filter(c => c.from || c.system) ?? [];
  if (!additions.length) return base;
  const { digest: unused, ...body } = base;
  const names = new Set(body.conditions.map(c => c.name));
  for (const c of additions) if (names.has(c.name))
    fail("state", "a requested condition already uses " + c.name + "; use condition drop first");
  const next = { ...body, conditions: [...body.conditions, ...additions] };
  return { ...next, digest: digest(next) };
}

export function pin(hub, t, lines, caller) {
  const type = taskType(hub, t.type ?? t.kind, t.v ?? t.spec?.v, t.zone);
  const limits = t.spec?.limits ?? t;
  const best = limits.best ?? (limits.else === "accept" || limits.hands?.best ? "score" : null);
  const sheet = retain(hub.modules.check.sheet(hub, lines, { zone: t.zone, caller, type, self: type.take("judge") === "self",
    pass: t.pass ?? t.spec?.pass, until: limits.until, wants: best ? [best] : [] }), t.spec?.sheet);
  const names = new Set(sheet.conditions.map(c => c.name));
  for (const [key, rule] of [["pass", sheet.pass], ["until", sheet.until], ["best", best]]) if (rule) {
    const shape = (path, at) => {
      if (names.has(path[0])) return path.length === 1 ? "flag" : "any";
      if (/^[TMARCN]\d+$/.test(path[0])) return "any";
      return type.shape(path, at);
    };
    try { compile(rule, { shape, gives: key === "best" ? "number" : "flag" }); }
    catch (cause) { throw Object.assign(Error(key + ": " + cause.message), { field: key }); }
  }
  return sheet;
}

export function controls(hub, t, caller) {
  if (hub.modules.task.participants(hub, t.id).includes(caller.name)) return false;
  const session = hub.tables.session.get(caller.name);
  const who = caller.name === "user" && caller.role === "user" && !caller.person ? local : session && !caller.person
    ? { ...caller, person: session.person || "user", trust: session.trust ?? "swarm", end: session.end } : caller;
  const agent = session || who.agent || who.person && who.person !== who.name;
  if (agent && who.person === t.person) return false;
  if (!agent && who.name === t.person) return true;
  return may(hub, who, "lead", t.zone);
}

export function protect(hub, t, caller) {
  if (!controls(hub, t, caller)) fail("right", "only the submitter or an independent lead can change these conditions");
}

export function begin(hub, t, by) {
  const spec = t.spec, sheet = spec.sheet;
  if (!sheet?.conditions.length) return t;
  const subject = spec.subject ?? { kind: "entry", files: spec.files, place: "task/T" + t.number, version: t.round,
    lines: spec.said ? { result: spec.said.split("\n").length } : {}, digest: digest({ title: t.title, said: spec.said, commit: spec.commit }) };
  if (leaves(sheet).some(c => c.command && c.awaiting))
    fail("state", "a command needs approval before this proof can run");
  const epoch = t.epoch ?? [0, 0];
  const pending = { ...spec, subject, proof: null, proofEpoch: epoch };
  hub.tables.task.set(t.id, { spec: pending });
  const proof = hub.modules.check.startProof(hub, {
    about: "task/T" + t.number, round: t.round ?? 1, epoch, subject, sheet, kind: "real", person: t.person ?? t.by,
    zone: t.zone, by, private: spec.private, security: spec.tags?.includes("security"), level: t.class
  });
  const row = hub.tables.task.get(t.id);
  if (row.state === "verify" && row.round === t.round && row.spec.proof == null)
    hub.tables.task.set(t.id, { proof: "sheet", spec: { ...row.spec, proof } });
  return hub.tables.task.get(t.id);
}

function invitations(hub, task, caller) {
  const proof = hub.tables.proof.get(task.spec.proof);
  if (task.state !== "verify" || !proof || proof.ended != null || proof.round !== task.round ||
    proof.sheet.digest !== task.spec.sheet.digest) fail("state", "no active proof for this task");
  const pending = proof.asked.filter(a => a.agent === caller.name && a.how === "agent" && !a.void);
  const open = pending.flatMap(a => a.names.filter(name => !a.done.includes(name)));
  if (!open.length) fail("right", "only the assigned tester may judge these conditions");
  return { proof, open };
}

export async function prepareAnswers(hub, task, caller, passed, text, file) {
  const { proof, open } = invitations(hub, task, caller);
  const prepared = new Map();
  const worker = hub.tables.session.get(caller.name);
  const who = worker && !caller.person ? { ...caller, person: worker.person || "user", trust: worker.trust ?? "swarm", end: worker.end } : caller;
  for (const name of open) {
    const args = { what: "P" + proof.id, name, result: passed ? "pass" : "fail", text, saw: caller.saw ?? [], file };
    const signer = { ...who, intent: hub.modules.check.bind(hub, "check.judge", args, who) };
    prepared.set(name, { signer, args, result: await hub.modules.check.prepareJudgement(hub, args, signer) });
  }
  return prepared;
}

export function answer(hub, task, caller, passed, text) {
  const { proof, open } = invitations(hub, task, caller);
  for (const name of open) {
    const prepared = caller.prepared?.get(name);
    if (caller.prepared && !prepared) fail("state", "the invitation changed");
    const args = prepared?.args ?? { what: "P" + proof.id, name, result: passed ? "pass" : "fail", text, saw: caller.saw ?? [] };
    const intent = hub.modules.check.bind(hub, "check.judge", args, caller);
    const active = task.given?.verify;
    if (active && (intent.epoch?.[0] !== active[0] || intent.epoch?.[1] !== active[1])) fail("state", "this tester assignment has ended");
    hub.modules.check.judge(hub, args, prepared?.signer ?? { ...caller, intent }, prepared?.result);
    if (hub.tables.proof.get(proof.id).ended != null) break;
  }
  return hub.tables.task.get(task.id);
}

export function revise(hub, t, sheet, by) {
  const { move } = hub.modules.task;
  const stale = ["done", "landing", "verify"].includes(t.state);
  if (t.spec?.proof) hub.modules.check.stopProof(hub, t.spec.proof, "task sheet changed");
  const spec = { ...t.spec, sheet, proof: undefined, selected: undefined };
  if (t.state === "done") spec.recheck = true;
  if (!stale) {
    hub.tables.task.set(t.id, { spec, changed: hub.now() });
    hub.touch("task/" + t.id);
    return;
  }
  for (let id = t.parent; id;) {
    const parent = hub.tables.task.get(id);
    if (!parent || parent.state === "held" || parent.state === "dropped") break;
    if (["done", "landing", "verify"].includes(parent.state)) {
      if (parent.spec?.proof) hub.modules.check.stopProof(hub, parent.spec.proof, "child task sheet changed");
      const parentSpec = { ...parent.spec, proof: undefined, selected: undefined };
      const freshParent = parent.state === "done" || parent.spec?.closed === parent.round;
      move(hub, id, "doing", by, {
        spec: parentSpec,
        round: (parent.round ?? 1) + Number(freshParent),
        tries: freshParent ? 0 : parent.tries,
        met: null, score: null, verifier: null, given: {}
      });
    }
    id = parent.parent;
  }
  const fresh = t.state === "done" || t.spec.closed === t.round;
  const changed = move(hub, t.id, "verify", by, { spec, round: (t.round ?? 1) + Number(fresh),
    tries: fresh ? 0 : t.tries, met: null, score: null, verifier: null, given: {} });
  begin(hub, changed, t.owner ?? t.by);
}

export function want(hub, id, lines, by) {
  const caller = typeof by === "string" ? hub.tables.session.get(by) ?? { name: by } : by;
  const task = hub.modules.task.resolve(hub, id), control = controls(hub, task, caller);
  if (task.era || task.state === "dropped") fail("state", "the task is no longer open");
  const base = task.spec?.sheet ?? pin(hub, task, task.spec?.done ?? [], caller);
  const extra = hub.modules.check.sheet(hub, lines, { zone: task.zone, caller });
  const names = new Set(base.conditions.map(c => c.name));
  const conditions = [...base.conditions];
  for (const c of extra.conditions) {
    if (names.has(c.name)) fail("usage", "duplicate condition: " + c.name);
    if (!control && leaves({ conditions: [c] }).some(leaf => leaf.command || leaf.by === "self"))
      fail("right", "ask the submitter or an independent lead to approve this condition");
    conditions.push({ ...c, from: caller.name, ...(!control && { must: true, weight: 0, system: true }) });
    hub.emit("task.wanted", { ref: "task/" + task.id, zone: task.zone, by: caller.name,
      data: { name: c.name, text: c.text, from: caller.name } });
  }
  const { digest: prior, ...body } = base;
  const next = { ...body, conditions };
  revise(hub, task, { ...next, digest: digest(next) }, caller.name);
}

export function dropCondition(hub, t, name, why, caller) {
  protect(hub, t, caller);
  const base = t.spec.sheet ?? pin(hub, t, t.spec.done ?? [], caller);
  const conditions = base.conditions.filter(c => c.name !== name);
  if (conditions.length === base.conditions.length) fail("missing", "no such condition");
  if (!conditions.length) fail("state", "the task needs at least one condition");
  const { digest: prior, ...body } = base;
  const next = { ...body, conditions };
  revise(hub, t, { ...next, digest: digest(next) }, caller.name);
  hub.emit("task.changed", { ref: "task/" + t.id, zone: t.zone, by: caller.name, data: { what: why, title: t.title } });
}
