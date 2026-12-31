function cheap(check) {
  return check?.state === "on" && check.turn === "behind" && check.allowed?.digest &&
    (check.needs?.dollars ?? 0) === 0 && !check.paid && !check.cost && check.needs.minutes > 0 && check.needs.minutes <= 1;
}

export function repeats(g) {
  if (!Number.isFinite(g) || g <= 0 || g > 1) throw new Error("Give a positive detection bound no greater than one");
  return g === 1 ? 1 : Math.ceil(Math.log(0.05) / Math.log1p(-g));
}

export function policy(check, args) {
  if (!cheap(check)) throw new Error("Choose an approved, free behind check with a limit of one minute or less");
  if (!Number.isSafeInteger(args.probes) || args.probes < repeats(args.detection) || args.probes > 512) {
    throw new Error("Give a sufficient, bounded probe budget");
  }
  return { check: check.id, digest: check.digest, approval: check.allowed.digest, detection: args.detection,
    probes: args.probes, revert: Boolean(args["auto-revert"]) };
}

const hold = why => ({ action: "repair", why });
const fresh = (sample, digest, envd) => sample?.run && !sample.took && sample.digest === digest &&
  sample.envd === envd && ["pass", "fail"].includes(sample.result);

export async function diagnose({ check, history, good, bad, config }, io) {
  if (!config) return { action: "off" };
  if (!cheap(check) || check.id !== config.check || check.digest !== config.digest || check.allowed.digest !== config.approval) {
    return hold("check changed or no longer cheap");
  }
  if (!good?.envd || !fresh(good, check.digest, good.envd) || good.result !== "pass" ||
      !fresh(bad, check.digest, good.envd) || bad.result !== "fail" || bad.run === good.run) return hold("incomparable endpoints");
  if (!history.length || history.at(-1).commit !== bad.commit || history.some((row, i) =>
    !row.verified || row.base !== (i ? history[i - 1].commit : good.commit))) return hold("external or unknown changes");
  const r = repeats(config.detection);
  const worst = r * (Math.ceil(Math.log2(history.length)) + 2 + Number(config.revert));
  if (worst > config.probes) return hold("insufficient probe budget");
  const runs = new Set([good.run, bad.run]), seeds = new Set([good.seed, bad.seed].filter(s => s != null));

  // The miss bound applies to each point separately. Mixed independent outcomes do not justify a rollback.
  async function point(commit) {
    let value;
    for (let i = 0; i < r; i++) {
      const sample = await io.run(commit);
      if (!fresh(sample, check.digest, good.envd) || sample.commit !== commit || runs.has(sample.run) ||
        sample.seed != null && seeds.has(sample.seed) || value && value !== sample.result) return;
      value = sample.result;
      runs.add(sample.run);
      if (sample.seed != null) seeds.add(sample.seed);
    }
    return value;
  }
  const at = i => i ? history[i - 1].commit : good.commit;
  let lo = 0, hi = history.length;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    const value = await point(at(mid));
    if (!value) return hold("ambiguous midpoint");
    if (value === "pass") lo = mid;
    else hi = mid;
  }
  if (await point(at(lo)) !== "pass" || await point(at(hi)) !== "fail") return hold("transition not reproducible");
  const candidate = history[hi - 1];
  if (!config.revert) return { action: "report", landing: candidate.id };
  const probe = await io.inverse(candidate);
  if (probe.conflict || !probe.commit || await point(probe.commit) !== "pass") return hold("undo did not pass independently");
  const task = await io.queue(candidate, probe);
  return { action: "queued", landing: candidate.id, task };
}
