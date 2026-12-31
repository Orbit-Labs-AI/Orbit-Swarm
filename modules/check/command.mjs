import { digest, leaves } from "./sheet.mjs";
import { candidate, scopeOf } from "./keep.mjs";
import { firstFails } from "./honest.mjs";
import { approved } from "./registry.mjs";
import { median, retry as compareFailure } from "./steady.mjs";
import { compile } from "../../core/rule.mjs";

export function order(hub, p, names) {
  for (const c of leaves(p.sheet)) {
    if (!c.command || !names.includes(c.name)) continue;
    const data = { proof: p.id, name: c.name, digest: c.digest };
    hub.order("check.sample", { ref: "proof/" + p.id, key: digest(data), data });
  }
}

function booked(hub, p, name, slot, id) {
  hub.tx(() => {
    const row = hub.tables.proof.get(p.id);
    if (row.ended != null) throw Error("Proof closed");
    const runs = row.sheet.runs ?? {};
    (runs[name] ??= {})[slot] = id;
    hub.tables.proof.set(row.id, { sheet: { ...row.sheet, runs } });
  });
}

const pending = new WeakMap();
function active(hub) {
  if (!pending.has(hub)) pending.set(hub, new Set());
  return pending.get(hub);
}

const open = (hub, data) => hub.tables.proof.get(data.proof)?.ended == null;
export function abandon(hub, proof) {
  hub.after(() => {
    for (const entry of active(hub)) {
      if (entry.data.proof !== proof && !entry.waiters.some(w => w.proof === proof)) continue;
      if (open(hub, entry.data) || entry.waiters.some(w => open(hub, w))) continue;
      entry.cancel.abort(Error("No proof needs this command"));
      entry.resolve(-1);
      active(hub).delete(entry);
    }
  });
}

const keyOf = ({ proof, name, digest: sum }, slot, retry = 0) =>
  digest(retry ? { proof, name, slot, retry, digest: sum } : { proof, name, slot, digest: sum });
const condition = (p, data) => p && leaves(p.sheet).find(c => c.name === data.name && c.digest === data.digest);
const isPaid = c => (c.needs?.dollars ?? 0) > 0 || (c.dollars ?? 0) > 0 || !!c.paid;
const isOwn = c => /(?:^|:)(?:here|work)(?:@|$)/.test(c.env ?? "");

function result(c, rows) {
  const facts = { ...rows[0].facts };
  if (rows.length > 1) for (const k of Object.keys(facts)) {
    const values = rows.map(r => r.facts?.[k]);
    if (values.every(Number.isFinite)) facts[k] = median(values);
  }
  const why = rows.find(r => r.state !== "passed")?.why;
  const holds = c.rule ? compile(c.rule).run(facts) : true;
  const state = rows.some(r => r.state === "failed") || holds === false ? "fail" :
    rows.every(r => r.state === "passed") && holds === true ? "pass" : "unknown";
  return { result: state, facts, why };
}

export async function sample(hub, job, signal = hub.signal, retry = 0, completed) {
  const { proof, name } = job.data;
  const p = hub.tables.proof.get(proof);
  if (!p || p.ended != null) return { result: "unknown", why: "closed" };
  const c = condition(p, job.data);
  if (!c) return { result: "unknown", why: "stale" };
  if (!approved(hub, p, c)) return { result: "unknown", why: "The check needs current approval" };
  const entry = { ...Promise.withResolvers(), data: job.data, cancel: new AbortController(), waiters: [] };
  active(hub).add(entry);
  signal = signal ? AbortSignal.any([signal, entry.cancel.signal]) : entry.cancel.signal;
  let input, envd, own = isOwn(c);
  const run = async (subject, slot) => {
    if (!approved(hub, p, c)) throw Error("The check needs current approval");
    if (completed?.has(slot)) return completed.get(slot);
    const args = { ...c, rule: undefined, proof, origin: p.origin, zone: p.zone, person: p.person, about: p.about, subject, epoch: p.epoch,
      key: keyOf(job.data, slot, retry) };
    if (!p.sheet.trigger && c.times === 1 && slot === 0 && !["probe", "trial"].includes(p.kind))
      args.seed = parseInt(digest({ digest: c.digest, zone: p.zone, person: p.person, about: p.about }).slice(-8), 16);
    return hub.modules.run.job(hub, args, {
      signal, onBooked: id => booked(hub, p, name, slot, id),
      async prepared(prep) {
        if (!approved(hub, p, c)) throw Error("The check needs current approval");
        if (slot !== 0 || own) return;
        envd = prep.envd;
        input = scopeOf(p, c, prep);
        if (!input) return;
        const v = candidate(hub, c, input, envd);
        if (v) return { took: v.id };
        const key = digest({ input, digest: c.digest });
        const leader = [...active(hub)].find(row => row.key === key);
        if (leader) {
          booked(hub, p, name, slot, leader.run);
          leader.waiters.push(job.data);
          const took = await leader.promise;
          return { took };
        }
        entry.key = key;
        entry.run = prep.run;
      }
    });
  };
  if (c.first && (!c.check || p.subject.base)) {
    const first = await firstFails(hub, p, c, run);
    if (first !== "pass") return { result: first, why: "first fails" };
  }
  const restored = p.sheet.inspection?.restored;
  if (restored && c.needs?.dollars > 0) return { result: "unknown", why: "Approval needed for the control" };
  const before = restored && await run({ ...p.subject, commit: restored, tree: undefined, change: undefined }, "approved");
  const rows = [];
  for (let slot = 0; slot < c.times; ++slot) {
    signal.throwIfAborted();
    const row = await run(p.subject, slot);
    if (row.took) return { took: row.took, input, envd };
    rows.push(row);
  }
  const after = answer(c, rows, { own, input, envd });
  if (before) {
    const check = result(c, [before]);
    after.facts.approved = check.facts;
    if (check.result !== "pass" && after.result !== "fail") return { ...after, result: check.result, why: "Approved test files" };
  }
  if (needsControl(p, c, after)) {
    const point = row => ({ run: row.id, commit: row.commit, digest: c.digest, envd: row.envd, seed: row.seed,
      result: result(c, [row]).result });
    const tip = p.subject.base;
    const first = { ...point(rows[0]), result: after.result };
    const comparison = {};
    const prior = hub.tables.verdict.all(`WHERE digest=? AND zone=? AND envd=? AND result='pass' AND took IS NULL AND own=0
      AND void IS NULL AND (until IS NULL OR until>?) ORDER BY id DESC LIMIT 100`, c.digest, p.zone, first.envd, hub.now());
    const controls = prior.flatMap(v => {
      const row = hub.tables.run.get(v.run);
      return row?.commit === tip && row.repo === p.subject.repo && row.person === p.person && row.state === "passed"
        ? [{ ...v, commit: tip, seed: row.seed }] : [];
    });
    const outcome = await compareFailure(c, [first], controls, tip, async commit => {
      signal.throwIfAborted();
      const subject = commit === tip ? { kind: "tree", repo: p.subject.repo, commit } : p.subject;
      return point(await run(subject, commit === tip ? "control" : "repeat"));
    }, comparison);
    after.facts.comparison = comparison;
    if (outcome !== "real" && outcome !== "made shaky") return { ...after, result: "unknown", why: outcome };
  }
  return after;
}

function needsControl(p, c, after) {
  return after.result === "fail" && !after.own && !isPaid(c) && p.kind === "real" && p.subject.kind === "tree" &&
    p.subject.base && p.subject.base !== p.subject.commit && after.envd;
}

function answer(c, rows, { own, input, envd }) {
  const first = rows[0];
  return { ...result(c, rows), own, input: input ?? first.input, envd: envd ?? first.envd, run: first.id,
    seconds: rows.reduce((sum, row) => sum + (row.seconds ?? 0), 0), origin: first.origin };
}

function matchesBooking(p, c, data, slot, row, retry) {
  if (!row || row.ended == null || row.zone !== p.zone || row.person !== p.person || row.command !== c.command ||
      row.proof !== p.id || row.key !== keyOf(data, slot, retry) && !(retry && row.key === keyOf(data, slot))) return false;
  if ((typeof slot === "number" || slot === "repeat") && p.subject.commit && row.commit !== p.subject.commit) return false;
  if (slot === "control" && row.commit !== p.subject.base) return false;
  if (slot === "approved" && p.sheet.inspection?.restored && row.commit !== p.sheet.inspection.restored) return false;
  return true;
}

function recover(hub, job, signal) {
  const { data } = job, p = hub.tables.proof.get(data.proof), c = condition(p, data);
  const missing = { result: "unknown", why: "No complete matching booking" };
  if (!c || p.ended != null) return missing;
  const retry = p.sheet.restarted?.[c.name] ?? 0;
  const entries = Object.entries(p.sheet.runs?.[c.name] ?? {}).map(([k, id]) => [/^\d+$/.test(k) ? Number(k) : k, id]);
  const bookedRows = entries.map(([slot, id]) => [slot, hub.tables.run.get(id)]);
  if (!bookedRows.every(([slot, row]) => matchesBooking(p, c, data, slot, row, retry))) return missing;
  const completed = new Map(bookedRows.filter(([, row]) => row.state !== "lost"));
  if (retry === 0 && !isPaid(c) && !isOwn(c) && approved(hub, p, c)) {
    const orphan = !bookedRows.length ? hub.tables.run.first("WHERE proof=? AND key=?", p.id, keyOf(data, 0, 0)) : null;
    const lost = bookedRows.some(([, row]) => row?.state === "lost") ||
      (!bookedRows.length && (!orphan || matchesBooking(p, c, data, 0, orphan, 0) && orphan.state === "lost"));
    if (lost) {
      hub.tx(() => {
        const current = hub.tables.proof.get(p.id);
        if (!current || current.ended != null) return;
        hub.tables.proof.set(p.id, { sheet: { ...current.sheet, restarted: { ...current.sheet.restarted, [c.name]: 1 } } });
      });
      return sample(hub, job, signal, 1, completed);
    }
  }
  if (c.first || p.sheet.inspection?.restored) return missing;
  const rows = [];
  for (let slot = 0; slot < c.times; slot++) {
    const row = completed.get(slot);
    if (!row) return missing;
    rows.push(row);
  }
  const after = answer(c, rows, { own: isOwn(c) });
  return needsControl(p, c, after) ? sample(hub, job, signal, retry, completed) : after;
}

export function finish(hub, job, answer) {
  const entry = [...active(hub)].find(e => e.data.proof === job.data.proof && e.data.name === job.data.name);
  const data = open(hub, job.data) ? job.data : entry?.waiters.find(w => open(hub, w));
  const id = data && save(hub, data, answer);
  if (entry) hub.after(() => {
    active(hub).delete(entry);
    entry.resolve(id || -1);
  });
}

function save(hub, data, answer) {
  const { proof, name } = data;
  const p = hub.tables.proof.get(proof), c = condition(p, data);
  if (!c || p.ended != null || hub.tables.verdict.first("WHERE proof=? AND name=? AND how='command'", proof, name)) return;
  if (answer.took) {
    const source = candidate(hub, c, answer.input, answer.envd);
    answer = source?.id === answer.took ? { ...answer, at: source.at, result: source.result, run: source.run, facts: source.facts,
      saw: source.saw, until: source.until, value: source.value, why: source.why } : { result: "unknown", why: "expired" };
    if (answer.run) booked(hub, p, name, 0, answer.run);
  }
  if (answer.origin === 0) hub.tables.proof.set(proof, { origin: 0 });
  const id = hub.modules.check.record(hub, p, c, { ...answer, how: "command", by: "hub" });
  hub.modules.check.decide(hub, p.id);
  return id;
}

export const jobs = {
  "check.sample": { run: sample, done: finish, died: "look", look: recover, unsure: true, tries: [], limit: "24h",
    failed(hub, job, error) { finish(hub, job, { result: "unknown", why: error.message }); } }
};
