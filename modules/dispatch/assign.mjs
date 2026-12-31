import { randomUUID } from "node:crypto";
import { fail } from "../../core/answer.mjs";
import { may } from "../../core/rights.mjs";
import { sendAgent } from "./agent.mjs";
import { short, some } from "../../core/text.mjs";
import { pending as retryPending } from "../trouble.mjs";
import { tell } from "../message.mjs";
import { localZone, within } from "../zone.mjs";
import { nextEpoch } from "../task/round.mjs";
import { allot, budgetWait, expected, scope } from "./purse.mjs";
import { history } from "./plan.mjs";
import { change, open } from "../session.mjs";
import { sessionFamily, keyOf, resolveModel, MODELS } from "../session/models.mjs";
import { briefing, group, judge, move, nameOf, packOf, participants, startable } from "../task.mjs";
import { modelLimit, hold, chosen, candidates, select, launchOffer, full, roleOf, branchOf, personOf, rateOf } from "./choice.mjs";

function baseRoleOf(hub, role) {
  return hub.modules.post?.baseRole?.(hub, role) ?? role;
}

function canVerifyRole(hub, s, zone) {
  if (!s) return false;
  const held = hub.tables.post?.all("WHERE session=? AND state='held' AND (until IS NULL OR until>?)", s.name, hub.now()) ?? [];
  if (held.length) return held.some(p => p.zone === zone && baseRoleOf(hub, p.role) === "verify");
  return s.zone === zone && baseRoleOf(hub, s.role) === "verify";
}

function isVerifyOnly(hub, s) {
  if (!s) return false;
  const held = hub.tables.post?.all("WHERE session=? AND state='held' AND (until IS NULL OR until>?)", s.name, hub.now()) ?? [];
  if (held.length) return held.every(p => baseRoleOf(hub, p.role) === "verify");
  return baseRoleOf(hub, s.role) === "verify";
}

function hasOpenProofInvite(hub, name) {
  if (!hub.tables.proof) return false;
  return hub.tables.proof.all("WHERE state='asking' AND ended IS NULL").some(p =>
    p.asked?.some(a => !a.void && a.agent === name && a.names?.some(n => !a.done?.includes(n))));
}

function independentOk(hub, task, s) {
  if (!task || !hub.modules.post?.independent) return true;
  const ind = hub.modules.post.independent(hub, task, s);
  const m = /^submission author @(\S+) has ambiguous lineage$/.exec(ind.why ?? "");
  return Boolean(ind.ok || /submission authorship is unknown/.test(ind.why ?? "") || (m && !hub.tables.session.get(m[1])));
}

function canVerify(hub, s, zone, { person, isPrivate = false, task, proof, exclude = [] } = {}) {
  if (!s || s.ended != null || s.after || s.era || !localZone(hub, zone)) return false;
  try { within(hub, s, zone); } catch { return false; }
  if (!canVerifyRole(hub, s, zone)) return false;
  if ((isPrivate || s.person) && person !== (s.person || "user")) return false;
  if (exclude.includes(s.name)) return false;
  if (task && !independentOk(hub, task, s)) return false;
  if (proof) {
    if (proof.ended != null || proof.state !== "asking") return false;
    if (proof.asked?.some(a => !a.void && a.agent === s.name && a.names?.every(n => a.done?.includes(n)))) return false;
  }
  const fam = sessionFamily(s);
  if (!fam) {
    if (s.origin !== "own") return false;
    const isSecurity = Boolean(task?.tags?.includes("security") || proof?.sheet?.security);
    const isTrial = Boolean(proof?.kind === "trial" && proof?.about?.startsWith("file/"));
    const level = task?.class ?? proof?.sheet?.level;
    if (isSecurity || isTrial || ["open", "hard"].includes(level)) return false;
  }
  return true;
}

function idleOwnVerifiers(hub, p, d, zone, task) {
  const rows = hub.tables.session.all("WHERE era IS NULL AND ended IS NULL AND after IS NULL AND origin='own' AND state IN ('idle','working') ORDER BY since, name");
  const apart = [], same = [];
  for (const s of rows) {
    if (hub.tables.task.count("era IS NULL AND ((owner=? AND state='doing') OR (verifier=? AND state='verify'))", s.name, s.name)) continue;
    if (hasOpenProofInvite(hub, s.name)) continue;
    if (!canVerify(hub, s, zone, { person: p.person, isPrivate: Boolean(d.private || p.sheet.private), task, proof: p, exclude: d.exclude })) continue;
    const fam = sessionFamily(s);
    if (d.apart?.length && (!fam || d.apart.includes(fam))) same.push(s);
    else apart.push(s);
  }
  return { apart, same };
}

export function releaseIdleOwnVerifiers(hub, taskId) {
  const rows = taskId
    ? hub.tables.session.all("WHERE era IS NULL AND ended IS NULL AND after IS NULL AND origin='own' AND state='working' AND task=?", taskId)
    : hub.tables.session.all("WHERE era IS NULL AND ended IS NULL AND after IS NULL AND origin='own' AND state='working'");
  for (const s of rows) {
    if (!isVerifyOnly(hub, s)) continue;
    if (hub.tables.task.count("era IS NULL AND ((owner=? AND state='doing') OR (verifier=? AND state='verify'))", s.name, s.name)) continue;
    if (hasOpenProofInvite(hub, s.name)) continue;
    change(hub, s.name, { state: "idle", task: null });
  }
}

function idleIn(hub, task, key) {
  return hub.tables.session.all(`AS s WHERE era IS NULL AND ended IS NULL AND after IS NULL AND state = 'idle' AND zone IS ? AND role = ? AND context < ?
    AND NOT EXISTS (SELECT 1 FROM task WHERE task.id = s.task AND era IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM lease WHERE session = s.name AND ended IS NULL) ORDER BY context`,
    task.zone, roleOf(hub, task), hub.setting("reuseBelow"))
    .find(s => s.model === key && !s.branch && !hub.tables.task.count("(owner = ? OR verifier = ?) AND state NOT IN ('done', 'dropped', 'held')", s.name, s.name));
}

function handOver(hub, pack, author, branch, by) {
  const old = new Set(pack.map(t => t.owner).filter(name => name && name !== author.name));
  for (const t of pack) {
    if (t.state === "ready" && pack.length === 1) {
      hub.modules.task.give(hub, { task: t.id, what: t.kind === "request" ? "plan" : "work", person: t.person }, { session: author.name, branch });
    } else move(hub, t.id, "doing", by, { owner: author.name, branch, verifier: null });
  }
  for (const name of old) {
    tell(hub, name, `${author.name} is taking over ${nameOf(pack[0])}. Pass on your progress and leave the files to them.`, { urgent: true });
    const prev = hub.tables.session.get(name);
    if (prev && prev.origin !== "program" && pack.some(t => t.id === prev.task)) change(hub, name, { task: null });
  }
}

/** Takes and transfers run in the same transaction as the readiness check. */
export async function finishTake(hub, taken, caller) {
  if (!taken || typeof taken === "string") return taken;
  let checkout = taken.checkout;
  if (taken.placeSpec && !hub.closing && hub.modules.repo?.configured?.(hub, taken.first)) {
    const place = await hub.modules.repo.place(hub, taken.placeSpec);
    if (place?.cwd && !hub.closing && hub.tables.session.get(caller.name)?.branch === taken.branch) {
      checkout = place.cwd;
      hub.tx(() => change(hub, caller.name, { cwd: place.cwd }));
    }
  }
  const lines = [taken.summary];
  if (taken.tasks.length > 1) {
    for (const t of taken.tasks) {
      const areas = t.areas?.length ? ` (${t.areas.join(", ")})` : "";
      lines.push(`- ${t.id}: ${t.title}${areas}`);
    }
  }
  if (checkout || taken.branch) {
    lines.push(`Checkout: ${checkout ?? "(none)"}${taken.branch ? ` (branch ${taken.branch})` : ""}`);
  }
  const nextCmd = taken.verify ? `swarm proof show ${taken.id}` : `swarm task show ${taken.id}`;
  return {
    id: taken.id,
    tasks: taken.tasks,
    ...(taken.branch && { branch: taken.branch }),
    ...(checkout && { checkout }),
    say: lines.join("\n"),
    next: [nextCmd]
  };
}

export function assign(hub, task, name, caller, { transfer, opening, syncPlace } = {}) {
  if (hub.modules.human?.halted?.(hub, "task/" + task.id)?.length)
    fail("state", "a person has paused this task; lift the pause before continuing");
  const s = hub.tables.session.get(name);
  if (!s || s.ended || s.after || s.era) {
    const canGive = may(hub, caller, "lead", task.zone);
    fail("missing", canGive
      ? `no open session ${name}; use swarm agent list, then swarm task give T${task.number} @name`
      : `no open session ${name}; ask a zone lead to assign T${task.number} to an agent`);
  }
  const memberEnd = s.end && hub.tables.device.get(s.end)?.person === (s.person || "user");
  if (!localZone(hub, task.zone) || hub.live.helm && s.origin !== "program" && s.machine !== hub.ledger.id && !memberEnd) fail("usage", "choose a worker at the home of the task");
  within(hub, caller, task.zone);
  within(hub, s, task.zone);
  if (task.state === "verify") {
    const members = packOf(hub, task);
    if (members.some(t => hub.modules.human?.halted?.(hub, "task/" + t.id)?.length))
      fail("state", "a person has paused a task in this pack; lift the pause before continuing");
    if (members.some(t => t.state === "doing")) fail("state", "finish the rest of this pack before verifying");
    const pack = members.filter(t => t.state === "verify");
    if (pack.some(t => (t.private || s.person) && personOf(hub, t) !== (s.person || "user"))) fail("right", "this task needs a different worker");
    if (pack.some(t => t.proof === "checks")) fail("state", "automated checks verify this task");
    if (pack.some(t => t.proof === "human")) fail("person", "a person must judge this task");
    if (!transfer && !opening) {
      if (pack.some(t => participants(hub, t.id).includes(name))) fail("state", "nobody proves his own work");
      if (!canVerifyRole(hub, s, task.zone)) fail("right", "only verify sessions take tasks in verification; enter a verify session or ask a zone lead to assign it");
      const taken = pack.find(t => t.verifier && t.verifier !== name && !hub.tables.session.get(t.verifier)?.ended);
      if (taken) fail("state", `T${taken.number} is already assigned to ${taken.verifier}`);
    }
    for (const t of pack) {
      const proof = t.spec?.proof && hub.tables.proof.get(t.spec.proof);
      if (proof && proof.ended == null) {
        if (proof.state === "person") fail("person", "a person must judge this task");
        if (proof.state === "running") fail("state", "automated checks are still running");
      }
      if (t.tags?.includes("security") || proof?.sheet?.security) {
        if (participants(hub, t.id).includes(name)) fail("state", "nobody proves his own work");
        const fam = sessionFamily(s);
        const authorFamilies = new Set(participants(hub, t.id).map(who => sessionFamily(hub.tables.session?.get(who))).filter(Boolean));
        for (const f of proof?.sheet?.authorFamilies ?? []) if (f) authorFamilies.add(f);
        if (!fam || authorFamilies.has(fam)) fail("state", "this task needs a different model family");
      }
      if (transfer && t.verifier && t.verifier !== name && proof && proof.ended == null) {
        for (const a of proof.asked) if (!a.void && a.agent === t.verifier && a.names.some(n => !a.done?.includes(n))) hub.modules.check.cancel(hub, proof.id, a.invite, "reassigned");
      }
      const epoch = hub.modules.task.give(hub, { task: t.id, what: "verify", person: t.person }, { session: name });
      if (t.waits || t.lacks) hub.modules.task.waits(hub, t, null);
      if (proof && proof.ended == null && proof.state === "asking" &&
          !proof.asked.some(a => !a.void && a.agent === name && a.names.some(n => !a.done.includes(n)))) {
        hub.modules.check.invite(hub, proof.id, {
          agent: name, person: s.person ?? proof.person, family: sessionFamily(s),
          class: s.model ? s.model + (s.effort ? ":" + s.effort : "") : undefined, epoch
        });
        hub.live.waitingProofs?.delete(proof.id);
      }
    }
    const branch = task.branch ?? pack.find(t => t.branch)?.branch;
    if (s.origin !== "program") change(hub, name, { task: task.id, zone: s.zone ?? task.zone, branch: branch ?? null, title: task.title, state: s.state === "idle" ? "working" : s.state });
    const summary = `${name} took verification of ${pack.map(t => "T" + t.number).join(", ")}: ${short(task.title)}`;
    const needsPlace = s.origin !== "program" && !opening && branch && (branch !== s.branch || !s.cwd);
    const placeSpec = needsPlace ? { ...s, task: task.id, session: s.name, role: "verify", branch, zone: task.zone, cwd: null,
      ...(task.spec?.subject?.commit && { commit: task.spec.subject.commit }) } : null;
    if (syncPlace) {
      return {
        id: "T" + task.number, verify: true, first: task, branch, summary, placeSpec,
        checkout: !placeSpec && s.cwd ? s.cwd : undefined,
        tasks: pack.map(t => ({ id: "T" + t.number, key: t.id, title: t.title, areas: t.spec?.areas ?? [] }))
      };
    }
    if (placeSpec) hub.after(async () => {
      if (!hub.modules.repo.configured(hub, task)) return;
      const place = await hub.modules.repo.place(hub, placeSpec);
      if (hub.closing || hub.tables.session.get(name)?.branch !== branch) return;
      change(hub, name, { cwd: place.cwd });
      tell(hub, name, `${summary}. Your checkout is ${place.cwd}. Use swarm proof show T${task.number}.`, { task: task.id, urgent: true });
    });
    else if (!opening && caller.name !== name) tell(hub, name, `${summary}. Use swarm proof show T${task.number}.`, { task: task.id, urgent: true });
    return summary;
  }
  const running = transfer && task.state === "doing";
  const first = running ? task : startable(hub).find(t => t.members.includes(task.id));
  if (!first) fail("state", `T${task.number} is not ready or another author has its files`);
  if (!transfer && !opening) {
    if (isVerifyOnly(hub, s)) fail("right", "verify sessions only take tasks in verification; use swarm next to find verification work");
    for (const [who, offer] of hub.live.offers ?? []) {
      if (who !== name && offer.ids?.has(task.id) && offer.until > hub.clock.steady()) fail("clash", "offered to another worker");
    }
    if (!permitted(hub, name, task, s.zone)) fail("right", "this task needs a different worker");
  }
  const pack = packOf(hub, first);
  if (running && pack.some(t => t.state !== "doing")) fail("state", "finish the verification before passing this pack on");
  if (running) {
    for (const row of hub.tables.lease.all("WHERE task=? AND ended IS NULL", first.id)) {
      if (row.request?.manual) hub.tables.lease.set(row.id, { session: s.name });
    }
  } else {
    const claim = { what: first.kind === "request" ? "plan" : "work", task: first.id, zone: first.zone,
      person: personOf(hub, first), priority: first.priority, session: s.name, account: s.account };
    const levels = scope(hub, claim);
    if (levels.length) {
      const est = s.origin === "program" && !s.model
        ? { dollars: 0, hours: 0, tokens: 0 }
        : expected(history(hub).estimate(first, {
          model: keyOf(s.model) ?? s.model, harness: s.harness, account: s.account,
          family: sessionFamily(s), price: rateOf(hub, s.model, keyOf(s.model))
        }));
      const delta = allot(levels, est, claim);
      if (!delta) fail("state", budgetWait(hub, claim, levels, [est]).say);
      const here = hub.modules.resource.here(hub);
      const leaseId = here + ":claim:" + randomUUID();
      if (!hub.modules.task.budget(hub, first.id, { lease: leaseId, allot: delta }).ok)
        fail("state", budgetWait(hub, claim, levels, []).say); // the line of the task itself, whatever the day allows
      const now = hub.now();
      hub.tables.lease.add({
        id: leaseId, node: here, what: claim.what, request: { ...claim, manual: true }, digest: leaseId,
        takes: {}, allot: delta, used: {}, person: claim.person, zone: first.zone, private: Number(Boolean(first.private || first.spec?.private)),
        task: first.id, session: s.name, epoch: nextEpoch(hub, first), state: "held", ahead: now, asked: now, began: now, boot: hub.live.resourceBoot
      });
    }
  }
  const branch = branchOf(hub, first);
  if (caller?.name && caller.name !== "hub") for (const t of pack) hub.modules.task?.clearStartFailures?.(hub, t.id);
  handOver(hub, pack, s, branch, caller.name);
  for (const [who, offer] of hub.live.offers ?? []) if (offer.ids?.has(task.id)) release(hub, who);
  if (s.origin !== "program") change(hub, name, { task: first.id, zone: s.zone ?? first.zone, branch: branch ?? null, title: first.title, state: s.state === "idle" ? "working" : s.state });
  const summary = `${name} took ${pack.map(t => "T" + t.number).join(", ")}: ${short(first.title)}`;
  if (running) hub.emit("task.changed", { ref: "task/" + task.id, zone: task.zone, by: caller.name, data: { title: task.title, what: summary } });
  const needsPlace = s.origin !== "program" && !opening && branch && (branch !== s.branch || !s.cwd);
  const placeSpec = needsPlace ? { ...s, task: first.id, session: s.name, role: "work", branch, zone: first.zone, cwd: null } : null;
  if (syncPlace) {
    return {
      id: "T" + first.number, verify: false, first, branch, summary, placeSpec,
      checkout: !placeSpec && s.cwd ? s.cwd : undefined,
      tasks: pack.map(t => ({ id: "T" + t.number, key: t.id, title: t.title, areas: t.spec?.areas ?? [] }))
    };
  }
  if (placeSpec) hub.after(async () => {
    if (!hub.modules.repo.configured(hub, first)) return;
    const place = await hub.modules.repo.place(hub, placeSpec);
    if (hub.closing || hub.tables.session.get(name)?.branch !== branch) return;
    change(hub, name, { cwd: place.cwd });
    tell(hub, name, `${summary}. Your checkout is ${place.cwd}. Use swarm task show T${first.number}.`, { task: first.id, urgent: true });
  });
  else if (!opening && caller.name !== name) tell(hub, name, `${summary}. Use swarm task show T${first.number}.`, { task: first.id, urgent: true });
  return summary;
}

export function begin(hub, pick, request) {
  const { task: first, offer } = pick;
  const remote = offer.machine && offer.machine !== hub.modules.resource.here(hub);
  if (remote && hub.tables.device.get(offer.machine)?.person !== request.person)
    return "An interactive agent needs its submitter’s own device. Use a shared machine for runs and checks.";
  const { model, ranking } = offer, launch = remote ? { machine: offer.machine, offer } : launchOffer(hub, offer);
  const dynamicPack = pick.task.bundle?.length > 1 ? "auto-" + first.id : null;
  if (dynamicPack) group(hub, pick.task.bundle, dynamicPack);
  const target = dynamicPack ? hub.tables.task.get(first.id) : first;
  const pack = packOf(hub, target);
  const role = roleOf(hub, target), branch = branchOf(hub, target);
  const old = remote || branch || role === "plan" ? undefined : idleIn(hub, target, model);
  const measured = hub.tables.resource.get(hub.modules.resource.here(hub));
  const input = { ...request, account: offer.account, preference: offer.by, epoch: nextEpoch(hub, target), expected: expected(pick) };
  const lease = !remote && measured ? hub.modules.resource.reserve(hub, input) : null;
  if (!remote && measured && !lease.held) return lease.no ?? "waiting for resources";
  const s = old ?? open(hub, { role, zone: first.zone, task: first.id, ...launch, branch,
    person: request.person, effort: request.agent.effort, lease: lease?.id, epoch: lease?.epoch, slot: request.what });
  handOver(hub, pack, s, branch, "hub");
  if (remote) sendAgent(hub, s, input, pack.map(t => t.id));
  if (lease) hub.tables.lease.set(lease.id, { session: s.name });
  if (MODELS[model]) chosen(hub, first, model, ranking);
  hub.emit("dispatch.chosen", { ref: "task/" + first.id, zone: first.zone, by: "hub",
    data: { what: request.what, offer: model, hours: pick.hours, pass: pick.pass, dollars: pick.cost, n: pick.n,
      preference: offer.by, preferenceAt: offer.preferenceAt, extraDollars: pick.extraDollars } });
  if (old) {
    change(hub, old.name, { task: first.id, title: first.title, state: "working" });
    const text = briefing(hub, pack, s);
    const lessons = hub.modules.learn.brief(hub, first.zone);
    hub.after(() => hub.hand(old, ["Your next piece:", lessons, text].filter(Boolean).join("\n\n")));
  }
}

function allowsReview(hub, task, claim, offer) {
  if (modelLimit(hub.setting("mostOf"), offer) <= 0 || hub.setting("offAccounts").includes(offer.account)) return false;
  const work = { ...task, ...claim, type: "verify", tags: task?.spec?.tags ?? [] };
  return !hub.modules.share.preference(hub, work, offer).forbidden;
}

export function needed(hub, { data: d, zone }) {
  const pending = hub.live.waitingProofs ??= new Map();
  pending.delete(d.proof);
  if (d.kind !== "agent") return;
  const p = hub.tables.proof.get(d.proof);
  if (!p || p.ended != null || p.state !== "asking" || p.person !== d.person) return;
  if (d.private) zone = d.zone ?? p.zone;
  if (zone !== p.zone || !localZone(hub, zone)) return;
  const names = d.names.filter(n => !p.asked.some(a => !a.void && a.names.includes(n) && !a.done.includes(n)));
  if (!names.length) return;
  pending.set(d.proof, { data: d, zone });
  if (!hub.setting("dispatch")) return;
  const bound = p.kind === "real" && p.about?.startsWith("task/");
  const task = bound ? hub.handles.get("task").find(hub, p.about.slice(5)) : undefined;
  if (bound && task && !task.era && task.state === "held" && task.back === "verify" && task.round === p.round &&
      task.zone === zone && (!task.person || task.person === p.person) && (!task.spec?.proof || task.spec.proof === p.id)) {
    pending.delete(d.proof);
    return;
  }
  if (bound && (!task || task.era || task.state !== "verify" || task.round !== p.round || task.zone !== zone ||
      task.person && task.person !== p.person || task.spec?.proof && task.spec.proof !== p.id)) {
    pending.delete(d.proof);
    hub.modules.check.stopProof(hub, p.id, "The task no longer needs this proof.");
    return;
  }
  const node = hub.modules.resource.here(hub);
  const claim = { person: p.person, zone, private: d.private, what: "verify", trace: "proof/" + p.id,
    task: task?.id,
    epoch: p.epoch, agent: { apart: { names: d.exclude, must: true, families: d.apart } } };
  const member = p.person !== hub.modules.resource.owner(hub);
  if (hold(hub, claim)) return;
  const inviteOwn = (s, sameFamily) => {
    const epoch = task ? hub.modules.task.give(hub, claim, { session: s.name }) : p.epoch;
    if (task && (task.waits || task.lacks)) hub.modules.task.waits(hub, task, null);
    const branch = task?.branch ?? null;
    change(hub, s.name, { task: task?.id ?? s.task, zone: s.zone ?? zone, branch: branch ?? s.branch ?? null, title: "Verify P" + p.id, state: "working" });
    hub.modules.check.invite(hub, p.id, { names, agent: s.name, person: s.person ?? p.person,
      family: sessionFamily(s), class: s.model ? s.model + (s.effort ? ":" + s.effort : "") : undefined, epoch, sameFamily });
    const label = task ? `P${p.id} for T${task.number}` : `P${p.id}`;
    const needsPlace = Boolean(task && branch && (branch !== s.branch || !s.cwd));
    if (needsPlace) {
      const placeSpec = { ...s, task: task.id, session: s.name, role: "verify", branch, zone, cwd: null,
        ...(task.spec?.subject?.commit && { commit: task.spec.subject.commit }) };
      hub.after(async () => {
        if (hub.closing) return;
        if (hub.modules.repo?.configured?.(hub, task)) {
          const place = await hub.modules.repo.place(hub, placeSpec);
          if (hub.closing || hub.tables.session.get(s.name)?.branch !== branch) return;
          change(hub, s.name, { cwd: place.cwd });
          tell(hub, s.name, `Invited to verify ${label}: ${names.join(", ")}. Your checkout is ${place.cwd}. Use swarm proof show P${p.id}.`, { task: task.id, urgent: true });
          return;
        }
        tell(hub, s.name, `Invited to verify ${label}: ${names.join(", ")}. Use swarm proof show P${p.id}.`, { task: task.id, urgent: true });
      });
    } else {
      tell(hub, s.name, `Invited to verify ${label}: ${names.join(", ")}. Use swarm proof show P${p.id}.`, { ...(task && { task: task.id }), urgent: true });
    }
    pending.delete(d.proof);
    return true;
  };
  const manual = idleOwnVerifiers(hub, p, d, zone, task);
  if (manual.apart.length) return inviteOwn(manual.apart[0], false);
  if (!member && full(hub)) {
    if (manual.same.length && !d.security && !(p.kind === "trial" && p.about?.startsWith("file/")))
      return inviteOwn(manual.same[0], true);
    return;
  }
  const machines = member ? hub.tables.resource.all("WHERE kind='machine' AND person=?", p.person)
    .filter(r => { const d = hub.tables.device.get(r.node); return d?.person === p.person && d.state !== "cut"; }) : [];
  const eligible = new Set(member ? machines.map(m => m.node) : [node]);
  if (task) claim.epoch = nextEpoch(hub, task);
  const estimates = history(hub), levels = scope(hub, claim);
  const sample = { ...task, kind: "verify", id: p.id, epoch: claim.epoch };
  const available = candidates(hub, "verify", undefined, p.person, zone, undefined, eligible);
  if (!available.length && machines.some(m => m.state === "away")) return;
  const settled = levels.filter(level => !level.slice).map(level => ({ ...level, reserved: {} }));
  const pool = available.filter(o => {
    if (!allowsReview(hub, task, claim, o)) return false;
    if (!levels.length) return true;
    const cost = expected(estimates.estimate(sample, o));
    o.waitBudget = !allot(levels, cost, claim);
    return !o.waitBudget || allot(settled, cost, claim);
  });
  const apart = pool.filter(o => !d.apart.includes(o.family));
  if (!apart.length && manual.same.length && !d.security && !(p.kind === "trial" && p.about?.startsWith("file/")))
    return inviteOwn(manual.same[0], true);
  const single = !apart.length && pool.length > 0;
  if (!pool.length || single && p.kind === "trial" && p.about?.startsWith("file/")) {
    if (bound && task && task.state === "verify" && !pool.length) {
      const lacks = !available.length ? "signin" : "policy";
      const waits = !available.length
        ? "Waiting for a verifier: connect a model (swarm connect) or enter a tester (swarm enter --role verify --zone " + zone + ")."
        : "No verifier fits the model rules and budget.";
      if (task.waits !== waits || task.lacks !== lacks) hub.modules.task.waits(hub, task, { for: lacks, say: waits });
      return;
    }
    pending.delete(d.proof);
    hub.modules.check.decide(hub, p.id, !available.length ? "harness" : !pool.length ? "policy" : "family");
    return;
  }
  if (single && d.security) {
    pending.delete(d.proof);
    hub.modules.check.invite(hub, p.id, { names, agent: p.person, sameFamily: true, person: p.person, epoch: p.epoch });
    return;
  }
  const offers = (single ? pool : apart).filter(o => !o.waitBudget &&
    (!member || machines.some(m => m.node === o.machine && m.state === "ready")));
  const offer = select(hub, null, { role: "verify", offers });
  if (!offer || !member && !hub.tables.resource.get(node)) return;
  const launch = member ? { machine: offer.machine, offer } : launchOffer(hub, offer);
  const input = { ...claim, proof: p.id, account: offer.account, expected: expected(estimates.estimate(sample, offer)) };
  const lease = member ? null : hub.modules.resource.reserve(hub, input);
  if (!member && !lease.held) return;
  const s = open(hub, { role: "verify", task: claim.task, proof: p.id, zone, person: p.person, ...launch,
    epoch: lease?.epoch ?? claim.epoch, slot: "verify", lease: lease?.id, title: "Verify P" + p.id, text: "Check P" + p.id + ": " + names.join(", ") });
  const epoch = claim.task ? hub.modules.task.give(hub, claim, { session: s.name }) : lease?.epoch ?? claim.epoch;
  if (task && (task.waits || task.lacks)) hub.modules.task.waits(hub, task, null);
  if (member) sendAgent(hub, s, input, claim.task ? [claim.task] : []);
  else hub.tables.lease.set(lease.id, { session: s.name });
  hub.modules.check.invite(hub, p.id, { names, agent: s.name, person: p.person,
    family: offer.family, class: s.model + ":" + s.effort, epoch, sameFamily: single });
  pending.delete(d.proof);
  return true;
}

export function prove(hub, first) {
  const members = packOf(hub, first);
  if (members.some(t => t.state === "doing")) return "the rest of its pack";
  const pack = members.filter(t => t.state === "verify" && !t.verifier && t.proof === "agent");
  const author = first.owner && hub.tables.session.get(first.owner);
  const offers = candidates(hub, "verify", null, first.person, first.zone).filter(o =>
    pack.every(task => allowsReview(hub, task, { what: "verify", person: personOf(hub, task) }, o)));
  const offer = select(hub, null, { role: "verify", apart: sessionFamily(author), offers });
  if (!offer) return "no model has room for a test";
  const remote = Boolean(offer.machine && offer.machine !== hub.modules.resource.here(hub));
  if (remote && hub.tables.device.get(offer.machine)?.person !== personOf(hub, first))
    return "An interactive agent needs its submitter’s own device. Use a shared machine for runs and checks.";
  const launch = remote ? { machine: offer.machine, offer } : launchOffer(hub, offer);
  const s = open(hub, { role: "verify", zone: first.zone, task: first.id, person: personOf(hub, first), ...launch, branch: first.branch, title: "Test of " + short(first.title, 100) });
  let epoch;
  for (const t of pack) {
    const e = hub.modules.task.give(hub, { task: t.id, what: "verify", person: t.person }, { session: s.name });
    if (t.id === first.id) epoch = e;
  }
  if (remote) sendAgent(hub, s, { what: "verify", zone: first.zone, person: personOf(hub, first), task: first.id, epoch }, pack.map(t => t.id));
}

export function release(hub, name) {
  const offer = hub.live.offers?.get(name);
  if (!offer) return;
  hub.live.offers.delete(name);
  hub.later("next " + name);
  offer.finish("nothing ready");
  if (!hub.closing) hub.modules.dispatch.soon(hub);
}

function permitted(hub, name, task, zone) {
  if (!localZone(hub, task.zone)) return false;
  const worker = hub.tables.session.get(name);
  if (!worker || worker.ended != null || worker.after || worker.era) return false;
  if (isVerifyOnly(hub, worker)) return false;
  const held = hub.tables.post.all("WHERE session=? AND state='held' AND (until IS NULL OR until>?)", name, hub.now());
  if (held.length) {
    if (!held.some(p => p.zone === task.zone)) return false;
  } else if (zone && task.zone !== zone) return false;
  const postAddrs = new Set(held.length ? held.map(p => "@" + p.zone + "/" + p.role) : ["@" + worker.zone + "/" + worker.role]);
  return packOf(hub, task).every(t => {
    const limits = t.spec?.limits ?? {};
    return (!t.private && !worker.person || personOf(hub, t) === (worker.person || "user")) &&
      (!t.model || (resolveModel(hub, t.model) ?? t.model) === (resolveModel(hub, worker.model) ?? worker.model)) &&
      (!limits.effort || worker.effort === limits.effort) &&
      (!limits.who?.length || limits.who.includes("@" + name) || limits.who.some(w => postAddrs.has(w))) &&
      (!t.spec?.apart?.must || Boolean(sessionFamily(worker)) && !t.spec.apart.families.includes(sessionFamily(worker)));
  });
}

function verifiable(hub, name, zone) {
  const worker = hub.tables.session.get(name);
  if (!worker || worker.ended != null || worker.after || worker.era) return [];
  const rows = hub.tables.task.all("WHERE era IS NULL AND state='verify' AND verifier IS NULL AND proof IN ('agent','sheet') ORDER BY priority, number");
  const seen = new Set(), out = [];
  for (const t of rows) {
    const key = t.pack ? t.zone + "/" + t.pack : t.id;
    if (seen.has(key)) continue;
    seen.add(key);
    const members = packOf(hub, t);
    if (members.some(m => m.state === "doing")) continue;
    const pack = members.filter(m => m.state === "verify");
    if (!pack.length || pack.some(m => m.verifier && !hub.tables.session.get(m.verifier)?.ended)) continue;
    if (pack.some(m => m.proof === "checks" || m.proof === "human")) continue;
    const ok = pack.every(m => {
      const proof = m.spec?.proof ? hub.tables.proof.get(m.spec.proof) : undefined;
      if (m.proof === "sheet" && (!proof || proof.ended != null || proof.state !== "asking")) return false;
      return canVerify(hub, worker, m.zone, {
        person: personOf(hub, m), isPrivate: Boolean(m.private || m.spec?.private),
        task: m, proof, exclude: proof?.sheet?.participants ?? []
      }) && (!zone || hub.tables.post?.count("session=? AND state='held' AND (until IS NULL OR until>?)", name, hub.now()) || m.zone === zone);
    });
    if (ok) out.push({ ...t, members: pack.map(m => m.id), verify: true });
  }
  return out;
}

export function offerReady(hub, list) {
  const offers = hub.live.offers;
  if (!offers?.size) return;
  list ??= startable(hub);
  const eligibleFor = (name, zone) => {
    const worker = hub.tables.session.get(name);
    if (isVerifyOnly(hub, worker)) return verifiable(hub, name, zone);
    return list.filter(t => permitted(hub, name, t, zone));
  };
  const reserved = new Set();
  for (const [name, offer] of offers) {
    if (!offer.ids) continue;
    const eligible = new Set(eligibleFor(name, offer.zone).flatMap(t => t.members));
    for (const id of offer.ids) if (!eligible.has(id)) offer.ids.delete(id);
    if (!offer.ids.size || offer.until <= hub.clock.steady()) release(hub, name);
    else for (const id of offer.ids) reserved.add(id);
  }
  for (const [name, offer] of offers) {
    if (offer.ids) continue;
    const choices = eligibleFor(name, offer.zone).filter(t => !t.members.some(id => reserved.has(id))).slice(0, 3);
    if (!choices.length) continue;
    offer.ids = new Set(choices.flatMap(t => t.members));
    for (const id of offer.ids) reserved.add(id);
    const span = hub.setting("takeFor") * 1000;
    offer.until = hub.clock.steady() + span;
    hub.later("next " + name, span, () => release(hub, name));
    offer.finish(choices.map(t => {
      if (t.verify) {
        const proofLabel = t.spec?.proof ? ` (P${t.spec.proof})` : "";
        return `${nameOf(t)} — priority ${t.priority}, waiting for verification${proofLabel}. Take it with swarm task take T${t.number}`;
      }
      const n = hub.store.value("SELECT count(*) FROM edge JOIN task ON id = task WHERE needs = ? AND edge.state = 'valid' AND era IS NULL AND task.state = 'waiting'", t.id);
      const why = n ? `unblocks ${some(n, "task")}` : t.members.length > 1 ? `pack of ${t.members.length}` : "its files are free";
      return `${nameOf(t)} — priority ${t.priority}, ${why}. Take it with swarm task take T${t.number}`;
    }).join("\n"));
  }
}

export async function next(hub, { timeout }, { name, signal }) {
  const s = hub.tables.session.get(name);
  if (!s || s.ended || s.after || s.era) fail("state", "ask for work from an open session");
  if (hub.tables.task.count("era IS NULL AND ((owner = ? AND state = 'doing') OR (verifier = ? AND state = 'verify'))", name, name))
    fail("state", "hand in your current work before asking for more");
  const offers = hub.live.offers ??= new Map();
  release(hub, name);
  return new Promise(resolve => {
    const cancel = () => release(hub, name);
    const finish = text => { signal?.removeEventListener("abort", cancel); resolve(text); };
    offers.set(name, { zone: s.zone, finish });
    if (signal?.aborted) return cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    hub.later("next " + name, timeout * 1000, cancel);
    offerReady(hub);
  });
}

export async function verify(hub, t) {
  if (!localZone(hub, t.zone) || t.proof !== "checks" || t.verifier || t.state !== "verify" || retryPending(hub, t.id)) return;
  const checks = t.spec?.checks ?? [];
  const cwd = t.owner && hub.tables.session.get(t.owner)?.cwd;
  const reports = [];
  let passed = false;
  for (const command of checks) {
    const run = await hub.modules.run.job(hub, { command, task: t.id, person: personOf(hub, t), zone: t.zone,
      session: "hub", cwd, needs: { minutes: 20 }, read: "exit" });
    if (!run || hub.closing) return;
    passed = run.state === "passed";
    reports.push(command + ": " + run.summary + (passed ? "" : "\n" + run.output.trimEnd().split("\n").slice(-25).join("\n")));
    if (!passed) break;
  }
  if (!hub.closing && hub.tables.task.get(t.id)?.state === "verify" && !retryPending(hub, t.id))
    hub.tx(() => judge(hub, t.id, passed, { name: "checks", role: "hub" }, reports.join("\n") || "no check was specified"));
}
