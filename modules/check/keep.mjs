import { fail } from "../../core/answer.mjs";
import { digest } from "./sheet.mjs";

export function scopeOf(p, c, { envd, input, secret, net, reusable }) {
  if (reusable === false || p.sheet.inspection?.restored || !envd || !input || secret || !["none", "local"].includes(net) || c.times > 1 || c.state === "aside" ||
      /(?:^|:)here(?:@|$)/.test(c.env) || p.subject.kind === "world" || p.sheet.trigger != null ||
      ["trial", "probe"].includes(p.kind) || c.needs?.dollars > 0) return;
  const { zone, person, subject } = p;
  const scope = { zone, person, private: !!p.sheet.private, about: p.about, repo: subject.repo, kind: subject.kind, envd, input, net };
  if (subject.kind === "tree") {
    if (!c.reads?.length) scope.commit = subject.commit;
  } else scope.subject = subject;
  return digest(scope);
}

export function sameReview(before, after, had, has) {
  if (!had?.complete || !has?.complete || !had.cited || !has.cited || !Object.keys(had.cited).length) return false;
  if (before.kind !== "tree") return digest(before) === digest(after) && digest(had.cited) === digest(has.cited);
  return before.repo === after.repo && (before.commit === after.commit || !!before.change && before.change === after.change)
    && !!Object.keys(had.reviewed ?? {}).length && digest(had) === digest(has);
}

export function reusable(v, c, now) {
  return v.digest === c.digest && !v.void && !v.own && v.why !== "thin" && v.result !== "unknown" &&
    (v.until == null || v.until > now) && (!c.valid || v.at + c.valid > now);
}

export function candidate(hub, c, scope, envd) {
  if (!scope) return;
  const v = hub.tables.verdict.first("WHERE digest=? AND input=? AND envd=? AND result <> 'unknown' AND took IS NULL AND void IS NULL AND own=0 ORDER BY id DESC", c.digest, scope, envd);
  if (!v || !reusable(v, c, hub.now())) return;
  const files = (v.saw ?? []).filter(ref => ref.startsWith("sha256:")).map(ref => ref.slice(7));
  if (files.some(d => !/^[a-f0-9]{64}$/.test(d)) || files.length && hub.objects.missing(files).length) return;
  return v;
}

const day = 86400000;
export function expire(v, now, { active, counterexample, lastGood }) {
  if (active || !v.saw || now - v.at < day * (v.result === "pass" && !counterexample && !lastGood ? 14 : 365)) return;
  return { saw: null };
}

export function expiry(hub, row) {
  const v = hub.tables.verdict.get(row.id);
  if (!v || v.void || v.until == null || v.until > hub.now()) return;
  invalidate(hub, v.id, "expired");
}

export function invalidate(hub, id, why) {
  if (!why?.trim()) fail("usage", "Say why this verdict cannot count");
  const v = hub.tables.verdict.get(id);
  if (!v || v.void) return;
  const proofs = new Set();
  for (const item of [v, ...hub.tables.verdict.all("WHERE took=? AND void IS NULL", v.id)]) {
    hub.tables.verdict.set(item.id, { void: why });
    const p = item.proof && hub.tables.proof.get(item.proof);
    if (p && p.ended == null) proofs.add(item.proof);
  }
  for (const id of proofs) hub.modules.check.decide(hub, id);
}

export function detach(hub, v) {
  const p = v.proof && hub.tables.proof.get(v.proof);
  const active = p && p.ended == null;
  const check = v.check && hub.tables.checks.get(v.check);
  const lastGood = check && check.state !== "off" && hub.tables.verdict.first(
    "WHERE \"check\"=? AND result='pass' AND took IS NULL ORDER BY id DESC", check.id)?.id === v.id;
  const patch = expire(v, hub.now(), { active, lastGood, counterexample: !!v.saw?.counterexample });
  if (patch) hub.objects.free("verdict/" + v.id);
  const next = active ? hub.now() + day : Math.max(hub.now() + day, v.at + 365 * day);
  hub.tables.verdict.set(v.id, patch ? { ...patch, detach: null } : { detach: next });
}
