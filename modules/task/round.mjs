import { hash } from "node:crypto";
import { compile } from "../../core/rule.mjs";
import { fitsEvent } from "../../core/hub.mjs";
import { conditionDigests } from "../check/sheet.mjs";

export const term = (hub, task) => hub.live.helm?.fence?.(task.zone) ?? 0;
export function nextEpoch(hub, task) {
  const home = term(hub, task), [previous, count] = task.epoch ?? [0, 0];
  if (home < previous) throw new Error("this task needs a newer home");
  return [home, home === previous ? count + 1 : 1];
}

export function current(hub, task, { round, epoch, proof, digest } = {}, slot) {
  if (round != null && round !== (task.round ?? 1)) return false;
  if (proof != null && task.spec?.proof !== null && task.spec?.proof !== proof) return false;
  if (digest != null && task.spec?.sheet?.digest !== digest) return false;
  const [home, count] = (slot ? task.given?.[slot] : proof != null ? task.spec?.proofEpoch : task.epoch) ?? [];
  return epoch == null || home === term(hub, task) && epoch[0] === home && epoch[1] === count;
}

export function judgementCounts(data) {
  if (data.judged) return data.judged;
  const checked = Object.values(data.facts ?? {}).filter(f => typeof f?.is === "boolean");
  return [checked.filter(f => f.is).length, checked.length];
}

// A large round refers to its durable proof, retaining only task-specific overrides.
export function roundEvent(hub, data) {
  if (!data.facts.proof || fitsEvent(data)) return data;
  const proof = hub.tables.proof.get(data.facts.proof);
  if (!proof?.facts) return data;
  const { digests, ...facts } = data.facts;
  for (const [key, value] of Object.entries(facts)) {
    if (key !== "proof" && JSON.stringify(value) === JSON.stringify(proof.facts[key])) delete facts[key];
  }
  const compact = { ...data, facts, judged: judgementCounts(data) };
  if (JSON.stringify(data.lacked) === JSON.stringify(proof.lacked ?? [])) delete compact.lacked;
  return compact;
}

function expandRound(hub, data) {
  if (!data.judged) return data;
  const proof = hub.tables.proof.get(data.facts.proof);
  if (!proof?.facts) return data;
  const { last, rounds, ...facts } = proof.facts;
  return { ...data, lacked: data.lacked ?? proof.lacked ?? [], facts: { ...facts, ...data.facts, digests: conditionDigests(proof.sheet) } };
}

export function roundsOf(hub, task, first = 1) {
  const where = "WHERE ref = ? AND kind = 'task.round' AND era IS ? AND json_extract(data,'$.n') >= ? ORDER BY seq";
  const rows = "access" in hub
    ? hub.events.all(where, "task/" + task.id, task.era, first)
    : hub.history(where, "task/" + task.id, task.era, first);
  return rows.map(e => expandRound(hub, e.data));
}

export function target(hub, task) {
  for (let id = task?.parent; id;) {
    const parent = hub.tables.task.get(id);
    if (!parent || parent.kind !== "module") return;
    const { until, best, hands, else: otherwise } = parent.spec.limits ?? {};
    if (parent.spec.splitOf || hands?.count > 1 || until || best || otherwise && otherwise !== "hold") return parent;
    id = parent.parent;
  }
}

export function reset(task) {
  return { round: (task.round ?? 1) + 1, tries: 0, met: null, score: null, waits: null, lacks: null, given: {},
    verifier: null, back: null, spec: { ...task.spec, proof: undefined, selected: undefined, apart: undefined, recheck: undefined } };
}

function ranking(task, facts, previous) {
  const { best, else: otherwise } = task.spec?.limits ?? {};
  if (facts.met !== true || !best && otherwise !== "accept" && !task.spec?.rival) return;
  const value = Number.isFinite(facts.best) ? facts.best : best ? compile(best, { gives: "number" }).run({
    ...task.spec.data, round: (task.tries ?? 0) + 1, last: previous.at(-1)?.facts ?? null, rounds: previous.map(r => r.facts), ...facts
  }) : facts.score;
  return Number.isFinite(value) ? value : null;
}

export function faultSignature(facts, lacked, output = facts.output) {
  if (facts.met !== false) return;
  const reasons = [lacked ?? []].flat().map(String).sort();
  if (!output && !reasons.length) return;
  const normalize = text => String(text).replace(/(?:[A-Za-z]:)?[\\/][^\s]*/g, " ")
    .replace(/\d{1,4}(?:[-:.]\d+)+/g, "#").replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  return hash("sha256", JSON.stringify([reasons, normalize(output ?? "")]));
}

export function outcome(task, how, facts, previous, most) {
  const limits = task.spec?.limits ?? {}, tries = (task.tries ?? 0) + 1;
  const best = ranking(task, facts, previous);
  const entry = { n: task.round ?? 1, epoch: task.epoch, met: facts.met ?? null, score: facts.score ?? null,
    facts, best, commit: task.spec?.commit, bundle: task.bundle, who: task.owner,
    why: how === "again" ? facts.met ? "until" : "fault" : null };
  if (how === "undecided" || best === null || how === "enough" && facts.met !== true)
    return { entry, next: "held" };
  if (how === "again") {
    if (tries < (limits.most ?? most)) return { entry, next: "again" };
    if (limits.else !== "accept") return { entry, next: limits.else === "drop" ? "dropped" : "held" };
  }
  if (!limits.best && limits.else !== "accept" && !task.spec?.rival)
    return { entry, next: "deliver", selected: entry };
  const selected = [...previous, entry].filter(r => r.met && Number.isFinite(r.best))
    .reduce((a, b) => !a || b.best > a.best ? b : a, undefined);
  return { entry, next: selected ? "deliver" : "held", selected };
}
