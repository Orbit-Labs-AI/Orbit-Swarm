import { diagnose } from "./diagnosis.mjs";
import { binding, storeOf, transport } from "./workplace.mjs";
import { quarantine } from "./bundle.mjs";
import { inLine } from "./provenance.mjs";
import { undo } from "./land.mjs";

function historyOf(hub, config, good, bad) {
  if (!good) return [];
  const rows = hub.tables.landing.all("WHERE repo=? AND trunk=? AND state='landed' ORDER BY id DESC LIMIT 256", config.id, config.base);
  const history = [];
  let commit = bad.commit;
  for (const row of rows) {
    if (commit === good.commit) break;
    if (row.actual !== commit) return [];
    const proof = hub.tables.proof.get(row.proof);
    history.unshift({ id: row.id, base: row.tip, commit, bundle: row.landed_bundle,
      verified: Boolean(row.landed_bundle && proof?.state === "met" && proof.subject?.commit === row.made) });
    commit = row.tip;
  }
  return history;
}

async function investigate(hub, config, check, good, bad, reverse) {
  const store = storeOf(hub, config), history = historyOf(hub, config, good, bad);
  const still = () => {
    const repo = binding(hub, { zone: config.zone, repo: config.id }), current = hub.tables.checks.get(check.id);
    return !hub.closing && repo.trunk_state === "red" && repo.trunk_tip === bad.commit && repo.auto?.digest === check.digest &&
      current?.state === "on" && current.digest === check.digest && current.allowed?.digest === config.auto.approval;
  };
  const outcome = await diagnose({ config: config.auto, check, history, good, bad }, {
    async run(commit) {
      if (!still() || !hub.modules.run.job) return;
      const run = await hub.modules.run.job(hub, { ...check, check: check.id, times: 1, about: "check/" + check.id,
        subject: { kind: "tree", repo: config.id, commit } }, { signal: hub.signal });
      return { run: run.id, seed: run.seed, commit: run.commit, envd: run.envd, digest: check.digest,
        result: run.state === "passed" ? "pass" : run.state === "failed" ? "fail" : "unknown", took: run.took };
    },
    async inverse(row) {
      if (!still() || !await inLine(store.dir, bad.commit, row.base, row.commit)) return {};
      await quarantine(store, row, transport(hub, config), incoming => inLine(incoming.dir, row.commit, row.base, row.commit)
        .then(valid => { if (!valid) throw new Error("Unconfirmed rollback interval"); }));
      return undo(store, bad.commit, [{ landed_base: row.base, landed_commit: row.commit }]);
    },
    async queue(row, probe) {
      if (!still() || !hub.tables.repo.get(config.id).auto?.revert) throw new Error("Automatic revert is no longer authorized");
      return reverse(hub, { zone: config.zone, repo: config.id, commits: [row.commit], by: "hub", why: "Confirmed trunk regression",
        expected: bad.commit, prepared: probe, checks: ["check: " + check.name] });
    },
  });
  hub.tx(() => hub.emit("repo.diagnosed", { zone: config.zone, ref: "repo/" + config.id, by: "hub", data: outcome }));
}

export function behind(hub, event, observe, reverse) {
  const p = hub.tables.proof.get(Number(event.ref.slice(6)));
  if (!["behind", "scheduled", "look"].includes(p?.kind) || !p.about?.startsWith("check/") || !["met", "unmet"].includes(p.state)) return;
  const config = hub.tables.repo.get(p.subject.repo), id = Number(p.about.slice(6));
  if (!config || config.zone !== p.zone || config.trunk_tip !== p.subject.commit) return;
  const check = hub.tables.checks.get(id);
  const v = hub.tables.verdict.first("WHERE proof=? AND [check]=? AND took IS NULL AND void IS NULL ORDER BY id DESC", p.id, id);
  if (!check || check.state !== "on" || check.zone !== p.zone || !v?.run || v.digest !== check.digest || !v.envd || !check.allowed) return;
  if (p.kind === "look" && (p.person !== check.person || check.turn === "ask")) return;
  const run = hub.tables.run.get(v.run), tip = config.trunk_tip;
  if (!run || run.commit !== tip || run.envd !== v.envd || run.took || v.result !== (p.state === "met" ? "pass" : "fail")) return;
  const sample = { commit: tip, run: v.run, seed: run.seed, envd: v.envd, digest: v.digest, result: v.result };
  const previous = config.health?.failures?.find(row => row.check === id)?.sample;
  if (previous && (previous.run === sample.run || previous.seed != null && previous.seed === sample.seed)) return;
  const observed = { kind: p.state, check: id, proof: p.id, sample, tip };
  const effects = observe(hub, config, observed);
  if (effects.some(e => e.kind === "confirm") && !check.needs?.dollars && check.state === "on") {
    hub.modules.check.startProof(hub, { ...p, kind: "behind", trigger: "confirm/" + tip + "/" + v.run, by: "hub" });
  }
  if (effects.some(e => e.kind === "fix") && config.auto?.check === id) {
    hub.after(() => investigate(hub, config, check, config.health?.good?.[id], sample, reverse));
  }
}
