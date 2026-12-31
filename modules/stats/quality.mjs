/** Honest small-sample intervals, deterministic bootstrap, standardized model mix, forgetting and exact binomial tails. */

export const Z95 = 1.959963984540054;

/** 95% Wilson score interval for g successes in n trials. Under minN cases returns null estimate and bounds. */
export function wilson(good, n, { minN = 5, z = Z95 } = {}) {
  if (!Number.isFinite(n) || n <= 0) return { value: null, low: null, high: null, n: 0 };
  if (n < minN) return { value: null, low: null, high: null, n };
  const p = Math.min(1, Math.max(0, good / n));
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return {
    value: p,
    low: Math.max(0, center - half),
    high: Math.min(1, center + half),
    n
  };
}

/** Deterministic PRNG (Mulberry32) for reproducible bootstrap draws. */
export function rng(seed = 0x9e3779b9) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sortedQuantile(sorted, p) {
  const n = sorted.length;
  if (!n) return null;
  if (n === 1) return sorted[0];
  const idx = (n - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** Fixed-seed 400-draw percentile bootstrap 95% interval from minN (default 8) observations. */
export function bootstrapInterval(values, statFn, { draws = 400, minN = 8, seed = 0x5eed1234, other } = {}) {
  if (values.length < minN || other && other.length < minN) return { low: null, high: null };
  const next = rng(seed);
  function sampler(data) {
    const sample = new Array(data.length);
    return () => {
      for (let i = 0; i < data.length; i++) sample[i] = data[Math.floor(next() * data.length)];
      return sample;
    };
  }
  const first = sampler(values), second = other && sampler(other), stats = [];
  for (let d = 0; d < draws; d++) {
    const s = statFn(first(), second && second());
    if (s != null && Number.isFinite(s)) stats.push(s);
  }
  if (!stats.length) return { low: null, high: null };
  stats.sort((a, b) => a - b);
  return { low: sortedQuantile(stats, 0.025), high: sortedQuantile(stats, 0.975) };
}

/** Standardized model rate at the common mix of types (only types with >= minTypeN results, coverage >= minCoverage). */
export function standardizedRate(byType, mixCounts, { minTypeN = 5, minCoverage = 0.5 } = {}) {
  let mixTotal = 0;
  for (const c of Object.values(mixCounts)) mixTotal += c;
  if (mixTotal <= 0) return { value: null, low: null, high: null, coverage: 0, types: [] };
  const eligible = [];
  let coverage = 0;
  for (const [type, mixCount] of Object.entries(mixCounts)) {
    if (mixCount <= 0) continue;
    const cell = byType[type];
    if (!cell || cell.n < minTypeN) continue;
    const q = mixCount / mixTotal;
    eligible.push({ type, q, good: cell.good, n: cell.n });
    coverage += q;
  }
  if (!eligible.length || coverage < minCoverage - 1e-12) {
    return { value: null, low: null, high: null, coverage, types: eligible.map(e => e.type) };
  }
  let value = 0, loVar = 0, hiVar = 0;
  for (const e of eligible) {
    const w = e.q / coverage;
    const ci = wilson(e.good, e.n, { minN: 1 });
    value += w * ci.value;
    loVar += (w * (ci.value - ci.low)) ** 2;
    hiVar += (w * (ci.high - ci.value)) ** 2;
  }
  return {
    value,
    low: Math.max(0, value - Math.sqrt(loVar)),
    high: Math.min(1, value + Math.sqrt(hiVar)),
    coverage,
    types: eligible.map(e => e.type)
  };
}

/**
 * 95% Newcombe-Wilson interval for standardized rate difference (after - before) over shared eligible types.
 * Returns sure = true only if coverage >= minCoverage and the interval excludes 0.
 */
export function compareAtCommonMix(beforeByType, afterByType, mixCounts, { minTypeN = 5, minCoverage = 0.5 } = {}) {
  let mixTotal = 0;
  for (const c of Object.values(mixCounts)) mixTotal += c;
  if (mixTotal <= 0) return { before: null, after: null, value: null, low: null, high: null, sure: false, coverage: 0 };
  const shared = [];
  let coverage = 0;
  for (const [type, mixCount] of Object.entries(mixCounts)) {
    if (mixCount <= 0) continue;
    const a = beforeByType[type], b = afterByType[type];
    if (!a || !b || a.n < minTypeN || b.n < minTypeN) continue;
    const q = mixCount / mixTotal;
    shared.push({ type, q, a, b });
    coverage += q;
  }
  if (!shared.length || coverage < minCoverage - 1e-12) {
    return { before: null, after: null, value: null, low: null, high: null, sure: false, coverage };
  }
  let before = 0, after = 0, loVar = 0, hiVar = 0;
  for (const { q, a, b } of shared) {
    const w = q / coverage;
    const ca = wilson(a.good, a.n, { minN: 1 });
    const cb = wilson(b.good, b.n, { minN: 1 });
    before += w * ca.value;
    after += w * cb.value;
    // Stratified Newcombe-Wilson variance for (b - a).
    loVar += (w * w) * ((cb.value - cb.low) ** 2 + (ca.high - ca.value) ** 2);
    hiVar += (w * w) * ((cb.high - cb.value) ** 2 + (ca.value - ca.low) ** 2);
  }
  const diff = after - before;
  const low = Math.max(-1, diff - Math.sqrt(loVar));
  const high = Math.min(1, diff + Math.sqrt(hiVar));
  return { before, after, value: diff, low, high, sure: low > 0 || high < 0, coverage };
}

/** Exponential forgetting over ordered judged outcomes (oldest first or newest last): half weight after 30 later results. */
export function forgottenCounts(outcomes, halfLife = 30) {
  const n = outcomes.length;
  let good = 0, bad = 0;
  const decay = Math.pow(0.5, 1 / halfLife);
  let weight = 1;
  for (let i = n - 1; i >= 0; i--) {
    if (outcomes[i]) good += weight;
    else bad += weight;
    weight *= decay;
  }
  return { good, bad, last: outcomes.slice(-8).map(v => (v ? 1 : 0)) };
}

/** Picks the smallest lookback window from 1, 3, 6, 12, 24 h and 7 d where >= half of slots have >= 10 observations. */
const LOOKBACKS = [1, 3, 6, 12, 24, 168].map(h => h * 3_600_000);
export function chooseOver(slots, times) {
  const numSlots = Math.max(0, slots.length - 1);
  if (!numSlots) return LOOKBACKS[0];
  const sorted = [...times].sort((a, b) => a - b);
  const countIn = (from, to) => {
    // Binary search [from, to)
    let lo = 0, hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < from) lo = mid + 1; else hi = mid; }
    const start = lo;
    hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < to) lo = mid + 1; else hi = mid; }
    return lo - start;
  };
  for (const over of LOOKBACKS) {
    let enough = 0;
    for (let i = 0; i < numSlots; i++) {
      const end = slots[i + 1];
      if (countIn(end - over, end) >= 10) enough++;
    }
    if (enough * 2 >= numSlots) return over;
  }
  return LOOKBACKS.at(-1);
}

// Lanczos approximation for ln(Gamma(z)), accurate to ~15 digits.
const LANCZOS = [
  676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012,
  9.9843695780195716e-6, 1.5056327351493116e-7
];
function logGamma(z) {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  z -= 1;
  let x = 0.99999999999980993;
  for (let i = 0; i < LANCZOS.length; i++) x += LANCZOS[i] / (z + i + 1);
  const t = z + LANCZOS.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

function logChoose(n, k) {
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

/** Exact upper tail Pr[Bin(n, p) >= k] computed in log space to avoid overflow/underflow. */
export function binomialTail(n, p, k) {
  if (k <= 0) return 1;
  if (k > n || n <= 0) return 0;
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const logP = Math.log(p), logQ = Math.log1p(-p);
  const terms = [];
  let maxLog = -Infinity;
  // Cap iteration if upper tail becomes negligible beyond machine epsilon.
  for (let i = k; i <= n; i++) {
    const lp = logChoose(n, i) + i * logP + (n - i) * logQ;
    if (lp > maxLog) maxLog = lp;
    terms.push(lp);
    if (i > k + 50 && lp < maxLog - 50) break;
  }
  let sum = 0;
  for (const lp of terms) sum += Math.exp(lp - maxLog);
  return Math.min(1, Math.exp(maxLog) * sum);
}

/** Unusual fault detector (§4.13): k of n active sources vs 4 prior weeks (a of b). */
export function isOddFault(k, n, a, b, threshold = 1e-5) {
  if (n <= 0 || b <= 0) return { odd: false, p0: null, pValue: null };
  const p0 = (a + 1) / (b + 2);
  if (k < 3 || k / n <= 2 * p0) return { odd: false, p0, pValue: binomialTail(n, p0, k) };
  const pValue = binomialTail(n, p0, k);
  return { odd: pValue < threshold, p0, pValue };
}
