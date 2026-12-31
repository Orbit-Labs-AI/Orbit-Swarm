const day = 86400000;

export function observe(check, sample) {
  if (check.digest !== sample.digest || !check.allowed || ["ahead", "off"].includes(check.state)) return {};
  const { at, run, seed, input, envd, result, flip } = sample;
  const history = check.history ?? [];
  const independent = !!run && seed != null && !sample.took && !history.some(v => v.run === run || v.seed === seed);
  if (!independent) return {};
  const point = { at, run, seed, input, envd, result, flip: !!flip };
  const next = [...history.slice(-19), point];
  const patch = { runs: check.runs + 1, history: next };
  if (check.state === "on") {
    const incidents = (check.incidents ?? []).filter(t => at - t <= 7 * day);
    if (flip) incidents.push(at);
    const flips = next.filter(v => v.flip).length;
    Object.assign(patch, { incidents, flips });
    if (incidents.length >= 3 || next.length >= 10 && 5 * flips > next.length)
      Object.assign(patch, { state: "aside", until: at + 30 * day, history: [] });
  } else {
    const n = check.state === "new" ? 3 : 20;
    const enough = next.length >= n && next.slice(-n).every(v => v.result === "pass" && v.envd && v.envd === envd &&
      (check.state !== "new" || v.input && input === v.input));
    if (enough) Object.assign(patch, { state: "on", until: null, history: [], flips: 0, incidents: [] });
  }
  return patch;
}

function independent(rows, base, commit) {
  const runs = new Set(), seeds = new Set();
  return rows.filter(v => {
    if (!v.run || v.seed == null || v.took || v.void || v.own || v.digest !== base.digest ||
      v.envd !== base.envd || v.commit !== commit || !["pass", "fail"].includes(v.result) ||
      runs.has(v.run) || seeds.has(v.seed)) return false;
    runs.add(v.run); seeds.add(v.seed);
    return true;
  });
}

// Accumulate exact hypergeometric weights by the ratio of adjacent terms.
export function fisher(a, n, b, m) {
  const k = a + b, low = Math.max(0, k - m), high = Math.min(k, n);
  let log = 0, peak = 0, sum = 0, tail = 0;
  for (let i = low; i <= high; ++i) {
    if (log > peak) {
      const ratio = Math.exp(peak - log);
      sum *= ratio; tail *= ratio; peak = log;
    }
    const weight = Math.exp(log - peak);
    sum += weight;
    if (i >= a) tail += weight;
    log += Math.log((n - i) * (k - i) / ((i + 1) * (m - k + i + 1)));
  }
  return tail / sum;
}

export function compare(joined, tip, shaky = false, evidence) {
  const first = joined[0];
  if (!first?.envd || first.result !== "fail") return "undecided";
  const candidate = independent(joined, first, first.commit);
  const control = independent(tip, first, tip[0]?.commit);
  const red = rows => rows.filter(row => row.result === "fail").length;
  const a = red(candidate), b = red(control);
  if (evidence) Object.assign(evidence, { branch: { failed: a, total: candidate.length }, trunk: { failed: b, total: control.length } });
  if (candidate.length < 2 || !control.length) return "undecided";
  if (a === candidate.length) return control.at(-1).result === "fail" ? "trunk red" : "real";
  if (control.length < 10) return "undecided";
  if (fisher(a, candidate.length, b, control.length) < 0.05) return "made shaky";
  return shaky ? "shaky" : "undecided";
}

export async function retry(check, joined, tip, commit, execute, evidence) {
  if (!joined.length || check.needs?.dollars > 0 || joined[0].result !== "fail") return "undecided";
  let branch = joined;
  if (joined.length === 1) branch = [...joined, await execute(joined[0].commit)];
  const controls = tip.filter(v => v.commit === commit && v.envd === joined[0].envd && v.digest === check.digest && !v.took);
  if (branch[1].result === "fail" && !controls.some(v => v.result === "pass")) controls.push(await execute(commit));
  return compare(branch, controls, check.state === "aside" || check.incidents?.length > 0, evidence);
}

export function median(values) {
  const a = values.toSorted((a, b) => a - b), mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

export function figures(samples, machineClass) {
  const rows = samples.filter(s => s.result === "pass" && !s.took && s.machineClass === machineClass).slice(-10);
  const was = {}, noise = {};
  for (const key of Object.keys(rows.at(-1)?.facts ?? {})) {
    const values = rows.map(r => r.facts?.[key]).filter(Number.isFinite);
    if (values.length < 5) continue;
    was[key] = median(values);
    if (was[key]) noise[key] = 1.48 * median(values.map(v => Math.abs(v - was[key]))) / was[key];
  }
  return { was, noise };
}
