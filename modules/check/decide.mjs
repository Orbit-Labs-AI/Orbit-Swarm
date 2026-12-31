import { estimate, extra } from "./worth.mjs";
import { compile } from "../../core/rule.mjs";
import { assess, leaves } from "./sheet.mjs";

export function requirements(c, policy) {
  if (c.by === "command") return { agents: 0, families: 0 };
  if (policy.trial) return { agents: 2, families: 2 };
  if (c.by === "person" || (policy.single && policy.security))
    return { agents: c.by === "person" ? c.judges ?? 0 : 0, families: 0, person: c.person ?? policy.person };
  return { agents: Math.max(policy.security ? 2 : 1, c.judges ?? 1), families: policy.security ? 2 : 1 };
}

export function eligible(v, policy) {
  if (v.how === "command" || v.how === "person") return true;
  if ((policy.participants ?? []).includes(v.by)) return false;
  if (v.how !== "agent") return false;
  if (policy.single) return !policy.security && (Boolean(v.family) || !policy.trial);
  const independent = Boolean(policy.security || policy.trial || ["open", "hard"].includes(policy.level));
  if (!v.family) return !independent;
  return !independent || !policy.authorFamilies?.includes(v.family);
}

function judgement(c, votes, policy) {
  if (c.command) {
    const v = votes.at(-1);
    if (!v) return { wait: "command" };
    return { ...v.facts, is: answer(v), value: v.value ?? v.facts?.value };
  }
  const need = requirements(c, policy);
  const agents = votes.filter(v => v.how === "agent"), families = new Set(agents.map(v => v.family).filter(Boolean));
  const sure = estimate(policy.prior, agents.filter(v => v.result === "pass").slice(0, need.agents).map(v => ({ family: v.family, ...policy.worth?.(v.class) })));
  need.agents += extra(policy.security ? "security" : policy.level, need.agents, sure);
  const people = votes.filter(v => v.how === "person" && v.by === need.person);
  const judged = [...agents, ...people], failures = judged.filter(v => v.result === "fail");
  const passes = judged.filter(v => v.result === "pass");
  const disagreement = failures.length && passes.length;
  if (policy.trial && disagreement && families.size >= 2) return { is: undefined };
  if (disagreement && judged.length >= 3 && passes.length > failures.length) {
    const lead = votes.find(v => v.how === "person" && v.by === policy.lead);
    return lead ? { is: answer(lead), value: lead.value } : { wait: "person", person: policy.lead, dispute: true };
  }
  if (agents.length < need.agents || need.families > 1 && families.size < need.families || disagreement && judged.length < 3) {
    const apart = new Set(need.families > 1 && families.size < need.families ? families : []);
    if (!policy.single && (policy.security || policy.trial || ["open", "hard"].includes(policy.level))) {
      for (const family of policy.authorFamilies ?? []) if (family) apart.add(family);
    }
    return { wait: "agent", apart: [...apart] };
  }
  if (need.person && !people.length) return { wait: "person", person: need.person };
  if (!judged.length || judged.some(v => v.result === "unknown")) return { is: undefined };
  const value = c.scale ? Math.min(...judged.map(v => v.value)) : undefined;
  return { is: !failures.length, value, sure: sure?.chance, samples: sure?.n };
}

const answer = v => v.result === "pass" ? true : v.result === "fail" ? false : undefined;

function fromVoidInvitation(p, v) {
  if (v.how === "command" || v.took || !Array.isArray(p?.asked) || !p.asked.length) return false;
  const invites = p.asked.filter(a => a.agent === v.by && (a.how ?? "agent") === v.how && a.names?.includes(v.name));
  if (!invites.some(a => Boolean(a.void) && a.void !== "sheet")) return false;
  return !invites.some(a => !a.void && (!Array.isArray(a.done) || a.done.includes(v.name)));
}

export function evaluate(p, verdicts, now, policy) {
  const answers = {}, waiting = { agent: [], person: [], command: [] }, current = new Map();
  for (const v of verdicts) {
    if (v.void || v.own || v.why === "thin" || (v.until != null && v.until <= now) || fromVoidInvitation(p, v) || !eligible(v, policy)) continue;
    if (!current.has(v.name)) current.set(v.name, new Map());
    current.get(v.name).set(v.how === "command" ? "hub" : v.by, v);
  }
  const only = p.sheet.only;
  const conditions = leaves(p.sheet).filter(c => !only || only.includes(c.name));
  for (const c of conditions) {
    const votes = [...current.get(c.name)?.values() ?? []].filter(v => v.digest === c.digest);
    const expired = c.command && !votes.length && verdicts.some(v => v.name === c.name && v.digest === c.digest && v.until != null && v.until <= now);
    const f = expired ? { is: undefined } : judgement(c, votes, { ...policy, person: p.person });
    answers[c.name] = f;
    if (f.wait) waiting[f.wait].push(c.name);
  }
  const selected = only ? { conditions: conditions.map(c => ({ ...c, must: true })), pass: "must" } : p.sheet;
  const facts = assess(selected, answers, { round: p.round, ...policy.extra });
  if (p.sheet.inspection?.problem) return { state: "undecided", facts: { ...facts, met: undefined }, names: ["inspection"], answers };
  const guards = conditions.filter(c => c.system).map(c => answers[c.name].is);
  if (guards.includes(false)) facts.met = false;
  else if (facts.met !== false && guards.includes(undefined)) facts.met = undefined;
  const result = (state, names = []) => ({ state, facts, names, answers });
  if (waiting.command.length) return result("running", waiting.command);
  if (policy.trial && waiting.agent.length) return result("asking", waiting.agent);
  if (facts.met === false) return result("unmet", conditions.filter(c => answers[c.name].is === false).map(c => c.name));
  const until = !only && p.sheet.until ? compile(p.sheet.until).run(facts, facts) : true;
  const ready = only || p.sheet.wants.every(expr => Number.isFinite(compile(expr).run(facts, facts)));
  const essential = conditions.some(c => c.must && answers[c.name].wait && (c.by === "person" || policy.security || c.judges > 1));
  if (facts.met === true && typeof until === "boolean" && ready && !essential) return result(until ? "met" : "unmet");
  const unanswered = waiting.agent.filter(n => p.asked?.filter(a => a.void === "silent" && a.sheet === p.sheet.digest &&
    a.names.includes(n) && !a.done.includes(n)).length >= 2);
  if (unanswered.length) return result("undecided", unanswered);
  if (waiting.agent.length) return result("asking", waiting.agent);
  if (waiting.person.length) return result("person", waiting.person);
  const missing = new Set(conditions.filter(c => answers[c.name].is == null).map(c => c.name));
  if (missing.size) return result("undecided", [...missing]);
  for (const expr of [selected.pass, selected.until, ...selected.wants ?? []]) {
    if (!expr) continue;
    const rule = compile(expr);
    if (rule.run(facts, facts) !== undefined) continue;
    for (const name of rule.names.keys()) if (compile(name).run(facts) === undefined) missing.add(name);
  }
  return result("undecided", [...missing]);
}
