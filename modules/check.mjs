import { randomUUID } from "node:crypto";
import { fail } from "../core/answer.mjs";
import { participants as participantsOf, taskOf } from "./task.mjs";
import { facts as taskFacts } from "./task/sheet.mjs";
import { sessionFamily } from "./session/models.mjs";
import { compile } from "../core/rule.mjs";
import { verbs, touched, checkOf, retire, awaiting, code, approved, missingSecrets, zoneHome } from "./check/registry.mjs";
import { planting, probe } from "./check/plant.mjs";
import { inspect, inspection } from "./check/honest.mjs";
import { actions, again, closed, measurements, moved, reads, taskFor, tick, trial } from "./check/turn.mjs";
import { isDeepStrictEqual } from "node:util";
import { sql, tables, handles, events, types } from "./check/store.mjs";
import { conditionDigests, digest, leaves, sheet } from "./check/sheet.mjs";
import { eligible, evaluate } from "./check/decide.mjs";
import { abandoned, assessPass, learn, revised, worth } from "./check/worth.mjs";
import { abandon, jobs, order } from "./check/command.mjs";
import { detach, expiry, invalidate } from "./check/keep.mjs";
import { evidence, holdEvidence, reuseReviews } from "./check/evidence.mjs";
import { need } from "../core/rights.mjs";
import { clean } from "../core/origin.mjs";
import { changed, disagreement } from "./check/rubric.mjs";
import { hasSecret } from "./repo/gate.mjs";

export { sheet };
const unavailable = () => fail("state", "No current invitation");
const minute = 60000;
const taskId = about => about?.startsWith("task/") ? about.slice(5) : undefined;
const number = what => Number(String(what).replace(/^P/, ""));
const fetch = (hub, id) => hub.tables.proof.get(number(id)) ?? unavailable();
const answers = (hub, p) => hub.tables.verdict.all("WHERE proof = ? ORDER BY id", p.id);
const emit = (hub, p, kind, data, by = "hub", extra = {}) => hub.emit(kind, { ref: "proof/" + p.id, ...extra,
  ...(p.sheet.private ? { zone: null, by: p.person, data: { ...data, zone: p.zone } } : { zone: p.zone, by, data }) });

function policy(hub, p) {
  const id = taskId(p.about), task = id && taskOf(hub, id);
  const participants = new Set(p.sheet.participants);
  if (task) {
    const adjacent = hub.store.all(`SELECT needs AS id FROM edge WHERE task=? AND state='valid'
      UNION SELECT task AS id FROM edge WHERE needs=? AND state='valid'`, task.id, task.id);
    for (const row of [task, ...adjacent]) {
      if (!hub.tables.task.get(row.id)) continue;
      for (const who of participantsOf(hub, row.id)) participants.add(who);
    }
  }
  const authorFamilies = new Set(p.sheet.authorFamilies);
  for (const who of participants) {
    const family = sessionFamily(hub.tables.session?.get(who));
    if (family) authorFamilies.add(family);
  }
  return { participants: [...participants], authorFamilies: [...authorFamilies], level: task?.class ?? p.sheet.level,
    trial: p.kind === "trial" && p.about?.startsWith("file/"),
    security: task?.tags?.includes("security") || p.sheet.security, single: p.sheet.single, person: p.person, lead: p.sheet.lead ?? p.person,
    extra: task ? taskFacts(hub, task.id) : undefined,
    prior: p.sheet.prior, worth: group => worth(hub, group, p.zone) };
}

function progress(hub, p) {
  return evaluate(p, answers(hub, p), hub.now(), policy(hub, p));
}

export function facts(hub, proof) {
  const p = fetch(hub, proof);
  return p.ended == null ? progress(hub, p).facts : p.facts;
}

export function start(hub, request) {
  return hub.tx(() => {
    const { zone, person, by, about, round = 1, epoch, subject, sheet: source, kind, only, trigger } = request;
    if (!Number.isInteger(round) || round < 1 || round > 100) fail("usage", "Give a round from 1 to 100");
    if (!zone || !person || !subject?.kind || !kind || !source?.digest) fail("usage", "Incomplete proof request");
    const all = leaves(source);
    if (all.some(c => c.command && c.awaiting)) fail("state", "A command needs approval");
    if (only != null && (kind !== "land" || !Array.isArray(only) || !only.length || only.some(name => !all.some(c => c.name === name))))
      fail("usage", "Invalid condition selection");
    const key = digest({ zone, person, about, round, epoch, kind, subject, sheet: source.digest, only, trigger });
    const previous = hub.tables.proof.first("WHERE key = ?", key);
    if (previous) return previous.id;
    const task = taskId(about) && taskOf(hub, taskId(about));
    const participants = [...new Set([...(request.participants ?? []), ...(by ? [by] : [])])];
    const s = { ...source, only, participants, private: Boolean(task?.private || task?.spec?.private || request.private), authorFamilies: request.authorFamilies,
      security: request.security, code: request.code, level: request.level, prior: request.prior, lead: request.lead, single: request.single, trigger };
    if (task && kind === "real") s.gates = awaiting(hub, task);
    const conditions = only ? all.filter(c => only.includes(c.name)) : leaves(s);
    if (subject.kind === "world" && conditions.some(c => !c.valid)) fail("usage", "A world check needs valid SPAN");
    const id = hub.tables.proof.add({ at: hub.now(), key, zone, person, by, about, round, epoch, subject,
      input: subject.kind === "world" ? null : digest(subject), sheet: s, kind, state: "running", asked: [], planted: request.planted, origin: subject.origin });
    const p = fetch(hub, id), commands = conditions.filter(c => c.command).length;
    emit(hub, p, "proof.asked", { about, round, kind: kind === "probe" ? "real" : kind, commands, sentences: conditions.length - commands });
    if (commands !== conditions.length) reuseReviews(hub, p, conditions, policy(hub, p));
    if (!inspect(hub, p)) decide(hub, id);
    return id;
  });
}

function ask(hub, p, step) {
  const person = step.state === "person";
  const previous = p.asked.filter(a => !a.void);
  const names = step.names.filter(name => !previous.some(a => a.names.includes(name) && !a.done?.includes(name)));
  if (!names.length) return;
  if (p.kind === "probe" && p.planted) {
    if (p.asked.length) return stop(hub, p.id, "inconclusive");
    return invite(hub, p.id, p.planted.assignment);
  }
  const rule = policy(hub, p);
  const apart = new Set(names.flatMap(name => step.answers[name].apart ?? []));
  if (!rule.single && (rule.security || rule.trial || taskId(p.about) || ["open", "hard"].includes(rule.level))) for (const family of rule.authorFamilies) apart.add(family);
  const exclude = [...new Set([...rule.participants, ...p.asked.map(a => a.agent)])];
  const data = { proof: p.id, about: p.about, person: p.person, names, apart: [...apart], exclude, security: !!rule.security,
    kind: person ? "person" : "agent", private: p.sheet.private };
  if (person) {
    for (const who of new Set(names.map(name => step.answers[name].person))) {
      if (!who) continue;
      invite(hub, p.id, { agent: who, human: true, epoch: p.epoch, names: names.filter(name => step.answers[name].person === who) });
    }
  }
  emit(hub, p, "proof.needed", data);
}

export function decide(hub, id, missingJudge) {
  return hub.tx(() => {
    const p = fetch(hub, id);
    if (p.ended != null || p.sheet.inspection?.waiting) return;
    const task = p.kind === "real" && taskId(p.about);
    const current = task && taskOf(hub, task).spec?.proof;
    if (current && current !== p.id) return stop(hub, p.id, "A newer proof is attached to the task.");
    const step = progress(hub, p);
    if (missingJudge && step.state === "asking") {
      step.state = "undecided";
      step.facts = { ...step.facts, met: undefined, missingJudge };
    }
    const { state, facts, names } = step;
    if (state === "running") return order(hub, p, names);
    if (state === "asking" || state === "person") {
      hub.tables.proof.set(p.id, { state, facts });
      return ask(hub, p, step);
    }
    const now = hub.now(), lacked = names.length ? names : null, verdicts = answers(hub, p);
    hub.tables.proof.set(p.id, { state, facts, ended: now, met: facts.met ?? null, score: facts.score ?? null, lacked, due: null });
    emit(hub, p, "proof." + state, { about: p.about, round: p.round, score: facts.score, lacked, why: missingJudge,
      seconds: (now - p.at) / 1000, cost: verdicts.reduce((sum, v) => sum + (v.cost ?? 0), 0), ...(state === "undecided" && { code: "undecided" }) },
      "hub", state === "undecided" ? { class: "test", code: "undecided", thing: "proof/" + p.id } : {});
    learn(hub, p, state);
    if (p.about?.startsWith("check/")) {
      hub.touch(p.about);
      closed(hub, p, verdicts.at(-1));
    }
    if (p.kind !== "real" || !p.about) return;
    const [part, ...rest] = p.about.split("/");
    // A failing control leaves regression attribution undecided. An inline goal still failed on both attempts.
    let round = step, observed = verdicts;
    const unmet = v => v.how === "command" && !v.check && v.result === "unknown" && v.why === "trunk red";
    if (task && !missingJudge && state === "undecided" && verdicts.some(unmet)) {
      observed = verdicts.map(v => unmet(v) ? { ...v, result: "fail" } : v);
      const measured = evaluate(p, observed, now, policy(hub, p));
      if (measured.state === "unmet" && measured.facts.met === false) round = measured;
    }
    const best = p.sheet.wants[0] && compile(p.sheet.wants[0]).run(round.facts, round.facts);
    const digests = conditionDigests(p.sheet);
    const failed = round.facts.met === false ? observed.filter(v => !v.void && v.result === "fail" && round.names.includes(v.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(v => {
        const runRow = v.run ? hub.tables.run.get(v.run) : null;
        const detail = v.run
          ? hub.store.value("SELECT detail FROM event WHERE ref=? AND kind IN ('run.failed','run.over','run.lost','run.unknown') ORDER BY seq DESC LIMIT 1", "run/" + v.run)
          : v.text;
        return {
          name: v.name,
          run: v.run ?? null,
          passed: runRow?.passed ?? v.facts?.passed ?? null,
          failed: runRow?.failed ?? v.facts?.failed ?? null,
          skipped: runRow?.skipped ?? v.facts?.skipped ?? null,
          why: v.why ?? runRow?.why ?? null,
          detail: detail || v.text || null
        };
      }) : [];
    const output = round.facts.met === false && failed.map(f => f.detail).join("\n");
    hub.modules[part]?.close?.(hub, rest.join("/"), { met: "enough", unmet: "again", undecided: "undecided" }[round.state],
      { ...round.facts, best, round: p.round, epoch: p.epoch, proof: p.id, sheetDigest: p.sheet.digest, digests }, round.names.length ? round.names : null, { output, failed });
  });
}

function saveInvitations(hub, id, asked) {
  const times = asked.filter(a => !a.void && a.due != null && a.names?.some(n => !a.done?.includes(n))).map(a => a.due);
  hub.tables.proof.set(id, { asked, due: times.length ? Math.min(...times) : null });
}

function tester(hub, row) {
  const p = fetch(hub, row.id), now = hub.now();
  if (p.state !== "asking" || p.due == null || p.due > now || row.due !== p.due) return;
  for (const a of p.asked) {
    if (a.void || a.due == null || a.due > now || a.names.every(name => a.done.includes(name))) continue;
    if (a.reminded) a.void = "silent";
    else {
      hub.modules.message.tell(hub, a.agent, "Please finish judging P" + p.id, { zone: p.zone });
      a.reminded = true;
      a.due = now + 10 * minute;
    }
  }
  saveInvitations(hub, p.id, p.asked);
  decide(hub, p.id);
}

export function invite(hub, id, assignment) {
  const p = fetch(hub, id), rule = policy(hub, p);
  if (p.ended != null || !assignment.agent || p.sheet.private && !assignment.human && assignment.person !== p.person) unavailable();
  if (assignment.sameFamily && !rule.single) {
    hub.tables.proof.set(p.id, { sheet: { ...p.sheet, single: true } });
    if (rule.security) return decide(hub, id);
    rule.single = true;
  }
  const step = progress(hub, fetch(hub, id)), { agent, family, epoch, human } = assignment;
  const how = human ? "person" : "agent";
  const tid = taskId(p.about), task = tid && taskOf(hub, tid), candidate = !human && hub.tables.session?.get(agent);
  if (!human && !family && candidate?.origin !== "own") unavailable();
  if (!eligible({ by: agent, family, how }, rule) || !human && step.state !== "asking" || human && step.state !== "person") unavailable();
  if (task && candidate && hub.modules.post?.independent) {
    const ind = hub.modules.post.independent(hub, task, candidate);
    const m = /^submission author @(\S+) has ambiguous lineage$/.exec(ind.why ?? "");
  if (!ind.ok && !/submission authorship is unknown/.test(ind.why) && !(m && !hub.tables.session.get(m[1]))) unavailable();
  }
  const conditions = leaves(p.sheet);
  const names = step.names.filter(name => (!assignment.names || assignment.names.includes(name)) &&
    (!human || step.answers[name].person === agent) &&
    (!step.answers[name].apart?.length || Boolean(family) && !step.answers[name].apart.includes(family)) &&
    !p.asked.some(a => !a.void && a.agent === agent && a.names.includes(name) && (!human || !a.done.includes(name))));
  if (!names.length) unavailable();
  const digests = names.map(name => conditions.find(c => c.name === name).digest);
  const invitation = { names, digests, agent, how, family, class: assignment.class, epoch, round: p.round, proof: p.id,
    sheet: p.sheet.digest, invite: randomUUID(), at: hub.now(), done: [], sameFamily: rule.single };
  if (!human) invitation.due = invitation.at + Math.max(30 * minute, (assignment.usual ?? 0) * 2);
  saveInvitations(hub, p.id, [...p.asked, invitation]);
  return invitation;
}

export function cancel(hub, id, invite, why, { quiet = false } = {}) {
  const p = fetch(hub, id);
  const target = p.asked.find(a => a.invite === invite && !a.void);
  if (p.ended != null || !target) return;
  const asked = p.asked.map(a => a.invite === invite ? { ...a, void: why } : a);
  saveInvitations(hub, p.id, asked);
  if (target.done?.length) {
    const stillActive = name => asked.some(a => !a.void && a.agent === target.agent && (a.how ?? "agent") === (target.how ?? "agent") && a.done?.includes(name));
    for (const v of answers(hub, p)) {
      if (v.void || v.took || v.by !== target.agent || v.how !== (target.how ?? "agent")) continue;
      if (!target.done.includes(v.name) || stillActive(v.name)) continue;
      hub.tables.verdict.set(v.id, { void: why });
    }
  }
  if (!quiet) decide(hub, id);
}

export function bind(hub, verb, { what, name }, caller) {
  const task = taskFor(hub, what);
  const candidates = task ? hub.tables.proof.all("WHERE about = ? AND ended IS NULL", "task/T" + task.number) : [fetch(hub, what)];
  const matches = [];
  for (const p of candidates) if (p.ended == null) for (const a of p.asked) {
    if (a.agent !== caller.name || a.void || a.sheet !== p.sheet.digest || !a.names.includes(name) || a.done.includes(name)) continue;
    if (a.how === "person" && (caller.person !== a.agent || caller.agent || caller.name !== caller.person)) continue;
    matches.push({ proof: p.id, round: p.round, epoch: a.epoch, sheet: a.sheet,
      digest: a.digests[a.names.indexOf(name)], name, judge: caller.name, invite: a.invite });
  }
  if (matches.length !== 1) unavailable();
  return matches[0];
}

export function record(hub, p, c, verdict) {
  if (c.check && verdict.run && !verdict.took && verdict.how === "command") verdict = measurements(hub, c, verdict);
  const at = verdict.at ?? hub.now();
  const until = Math.min(verdict.until ?? Infinity, c.valid ? at + c.valid : Infinity);
  const detach = verdict.saw?.length ? at + 86400000 * (verdict.result === "pass" ? 14 : 365) : null;
  const id = hub.tables.verdict.add({ at, detach, proof: p.id, name: c.name, zone: p.zone, digest: c.digest, input: p.input,
    change: p.subject.change, check: c.check, ...verdict, until: Number.isFinite(until) ? until : null });
  if (verdict.how === "agent" && !verdict.took && verdict.why !== "thin") disagreement(hub, p, c);
  if (verdict.facts?.review && verdict.why !== "thin") holdEvidence(hub, verdict, id);
  const { result, how, own, value, took, by } = verdict;
  emit(hub, p, "check.judged", { name: c.name, result, how, own, value, took }, by);
  const scope = { zone: p.zone, private: Boolean(p.sheet?.private || c.private) };
  hub.count("check.judged." + (result === "pass" ? "pass" : result === "fail" ? "fail" : "other"), 1, scope);
  if (how === "command") {
    const read = c.reader?.base ?? c.read ?? "exit";
    hub.count("check.read." + (["cover", "dafny", "exit", "json", "junit", "lean", "own", "smt", "tests", "tla"].includes(read) ? read : "own"), 1, scope);
  }
  return id;
}

export async function prepareJudgement(hub, args, caller) {
  const intent = bind(hub, "check.judge", args, caller);
  if (!isDeepStrictEqual(intent, caller.intent)) unavailable();
  const p = fetch(hub, intent.proof);
  need(hub, caller, "work", p.zone);
  if (args.result !== "pass") return { intent };
  const checked = await evidence(hub, p, args, caller);
  const clear = p.origin != null && await clean(hub, caller, { ref: "proof/" + p.id, zone: p.zone, by: p.by, person: p.person });
  return { intent, checked, clear, origin: p.origin };
}

async function submit(hub, args, caller) {
  const prepared = await prepareJudgement(hub, args, caller);
  return caller.commit(() => judge(hub, args, caller, prepared));
}

export function judge(hub, args, caller, prepared) {
  return hub.tx(() => {
    const intent = bind(hub, "check.judge", args, caller);
    if (!isDeepStrictEqual(intent, caller.intent)) unavailable();
    if (prepared && !isDeepStrictEqual(prepared.intent, intent)) unavailable();
    const { name, result, text, value } = args;
    const saw = prepared?.checked?.refs ?? args.saw ?? [];
    const p = fetch(hub, intent.proof), a = p.asked.find(row => row.invite === intent.invite);
    if (prepared) need(hub, caller, "work", p.zone);
    const c = leaves(p.sheet).find(row => row.name === name);
    if (!c || c.digest !== intent.digest || !eligible({ ...a, by: a.agent }, policy(hub, p))) unavailable();
    if (!text?.trim() || !["pass", "fail", "unknown"].includes(result)) fail("usage", "Say what you checked");
    if (c.scale && result !== "unknown" && (!Number.isInteger(value) || value < 0 || value > c.scale || (value >= c.least) !== (result === "pass")))
      fail("usage", "Give a grade consistent with the threshold");
    if ((!c.scale || result === "unknown") && value != null) fail("usage", "Only a known graded result takes a value");
    const doubtful = result === "pass" && assessPass(hub, p, a, text, saw, prepared?.checked);
    if (result === "pass" && !doubtful && prepared?.clear && p.origin === prepared.origin) hub.tables.proof.set(p.id, { origin: null });
    if (doubtful) emit(hub, p, "judge.thin", { class: a.class, name });
    const review = !doubtful && prepared?.checked?.review;
    const reproCmd = result === "fail" && args.show?.trim() ? args.show.trim() : null;
    const details = review ? { review } : reproCmd ? { show: reproCmd } : null;
    const id = record(hub, p, c, { how: a.how, by: a.agent, family: a.family, class: a.class, result, why: doubtful ? "thin" : null,
      text, value, saw, facts: details });
    let reproJob = false;
    if (reproCmd && reproCmd.length <= 500 && !/[\r\n]/.test(reproCmd) && !hasSecret(reproCmd) && hub.modules.run?.job && hub.modules.env?.environment) {
      const envRef = c.env ?? leaves(p.sheet).find(row => row.env)?.env ?? "clean";
      try {
        const envSpec = hub.modules.env.environment(hub, envRef, p.zone);
        const unpaid = !envSpec.secrets?.length && envSpec.base !== "here" && (envSpec.net === "none" || envSpec.net === "local");
        const withinBudget = !hub.modules.resource?.agentBudget?.(hub, { role: "verify", zone: p.zone, person: p.person ?? caller?.person ?? "user" }, {});
        if (unpaid && withinBudget && p.subject) {
          hub.order("check.repro", {
            key: "verdict/" + id, ref: "proof/" + p.id,
            data: {
              verdict: id, proof: p.id, name: c.name, command: reproCmd, env: envRef,
              zone: p.zone, person: p.person ?? caller?.person ?? "user",
              subject: p.subject, about: "verdict/" + id
            }
          });
          reproJob = true;
        }
      } catch {}
    }
    a.done.push(name);
    saveInvitations(hub, p.id, p.asked);
    decide(hub, p.id);
    if (!doubtful && hub.setting("probe")) hub.after(() => probe(hub, p, a, result));
    return { id, ...(reproJob && { repro: "verdict/" + id }) };
  });
}

export function stop(hub, id, why) {
  const p = fetch(hub, id);
  if (p.ended != null) return;
  hub.tables.proof.set(p.id, { state: "void", ended: hub.now(), due: null, lacked: [why] });
  abandon(hub, p.id);
}

export function want(hub, id, lines, by) {
  return hub.tx(() => {
    const p = fetch(hub, id), more = sheet(hub, lines, { zone: p.zone, caller: by });
    if (leaves(more).some(c => c.command && (!c.check || c.awaiting))) fail("state", "A new command needs approval");
    const { digest: old, runs, ...s } = p.sheet;
    if (s.conditions.some(c => more.conditions.some(a => c.name === a.name))) fail("clash", "Duplicate condition");
    s.conditions = [...s.conditions, ...more.conditions.map(c => ({ ...c, system: true, must: true, weight: 0 }))];
    if (s.conditions.length > 30 || leaves(s).length > 200) fail("usage", "A sheet can have 30 conditions, 200 with rubrics opened");
    s.digest = digest(s);
    if (p.ended != null) {
      const subject = p.subject.kind === "tree" ? hub.modules.repo.subject(hub, p.zone, p.subject.repo) : p.subject;
      if (!subject) fail("state", "No current subject");
      return start(hub, { ...s, ...p, subject, sheet: s, by, trigger: old });
    }
    hub.tables.proof.set(p.id, { sheet: { ...s, runs }, asked: p.asked.map(a => ({ ...a, void: "sheet" })), due: null });
    decide(hub, p.id);
    return p.id;
  });
}

const reproduction = {
  died: "repeat", limit: "5m", tries: [], most: 2,
  async run(hub, { data }, signal) {
    const v = hub.tables.verdict.get(data.verdict);
    if (!v) return {};
    const run = await hub.modules.run.job(hub, {
      command: data.command, env: data.env, read: "command",
      zone: data.zone, person: data.person, subject: data.subject,
      about: data.about, proof: data.proof, times: 1, origin: 0,
      needs: { minutes: 2 }, key: "repro/" + data.verdict
    }, { signal });
    const latest = hub.tables.verdict.get(data.verdict);
    if (latest) {
      const output = run?.out != null ? String(run.out).slice(0, 1000) : (run?.facts?.tail ?? null);
      hub.tables.verdict.set(data.verdict, {
        run: run?.id ?? latest.run,
        facts: {
          ...(latest.facts ?? {}),
          show: data.command,
          repro: { run: run?.id ?? null, state: run?.state ?? "unknown", code: run?.code ?? null, ...(output != null && { output }) }
        }
      });
      const p = hub.tables.proof.get(data.proof);
      const tid = p && taskId(p.about);
      const task = tid && taskOf(hub, tid);
      if (task?.owner && run?.id != null && !hub.tables.session.get(task.owner)?.ended) {
        const snippet = output ? "\n" + output.slice(0, 400) : "";
        hub.modules.message?.tell?.(hub, task.owner,
          `Repro R${run.id} (${run.state ?? "unknown"}) for ${data.name} on T${task.number}: ${data.command}${snippet}`,
          { zone: data.zone, task: task.id });
      }
    }
    return { run: run?.id ?? null, state: run?.state ?? "unknown" };
  }
};

export const check = {
  name: "check", approved, skill: "swarm-verify", needs: ["type", "context", "post"], sql, tables, handles, events, types, sheet, jobs: { ...jobs, "check.plant": planting, "check.inspect": inspection, "check.code": code, "check.repro": reproduction }, record, reads, startProof: start, want, stopProof: stop, facts, invite, cancel, bind, judge, decide,
  on: {
    "context.changed": { run: changed }, "repo.reverted": { run: revised },
    "repo.landed": { run: moved }, "repo.moved": { run: moved },
    "check.allowed": { at: event => "zone/" + event.zone, run(hub, event) {
      const c = checkOf(hub, event.data.check);
      if (c.state !== "ahead" && (c.state === "new" || c.pending?.allowed) && !missingSecrets(hub, c).length) {
        try { trial(hub, c); }
        catch (error) { if (error.error !== "state" || error.message !== "No repository for this check") throw error; }
      }
    } },
    "secret.allowed": { run(hub, event) {
      if (hub.live?.node) return;
      for (const use of event.data?.uses ?? []) {
        const m = /^check\/C?(\d+)$/.exec(use.for ?? "");
        if (!m) continue;
        const c = hub.tables.checks.get(Number(m[1]));
        if (!c || c.zone !== use.zone || c.state === "ahead" || c.state === "off") continue;
        if (c.state !== "new" && !c.pending?.allowed) continue;
        if (missingSecrets(hub, c).length) continue;
        try { trial(hub, c, undefined, "secret/" + (event.data?.at ?? hub.now())); }
        catch (error) { if (error.error !== "state" || error.message !== "No repository for this check") throw error; }
      }
    } }
  },
  watch: { "check.abandoned": { open: "SELECT id FROM task WHERE state='dropped' AND era IS NULL", look: abandoned } },
  due: {
    "check.tester": { table: "proof", at: "due", open: "state='asking' AND due IS NOT NULL", run: tester },
    "check.expiry": { table: "verdict", at: "until", open: "until IS NOT NULL AND void IS NULL", run: expiry },
    "check.detach": { table: "verdict", at: "detach", open: "detach IS NOT NULL", run: detach },
    "check.every": { table: "checks", at: "next", open: "state IN ('on','aside') AND every IS NOT NULL", run: tick },
    "check.aside": { table: "checks", at: "until", open: "state='aside'", run: retire }
  },
  settings: { probe: { global: true, value: 0, say: "Offer one known fault per this many judgements; zero turns it off" } },
  touched, again, worth, prepareJudgement, invalidate,
  verbs: { ...verbs, ...actions, "check.judge": { right: "work", at(hub, { what }) {
    const task = taskFor(hub, what);
    return zoneHome(hub, task ? task.zone : fetch(hub, what).zone);
  }, args: "<what:task|proof> <name:text> <result:(pass,fail,unknown)> <text:text...> --value:num --saw:text* --show:text --file:local*",
    say: "Record a verdict on an invited condition", eg: ["swarm check judge P8 clear pass 'Tested undo' --saw R3"], bind: (hub, args, caller) => bind(hub, "check.judge", args, caller), waits: true, run: submit } }
};
