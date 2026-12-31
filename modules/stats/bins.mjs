/** Order-independent log-scale latency histograms and clamped context-fill bins encoded as unsigned LEB128. */

const G = 2 ** (1 / 8);
const INV_ONE_PLUS_G = 2 / (1 + G);

/** Maps a non-negative integer millisecond observation to its histogram step. */
export function stepOfMs(value) {
  const v = Math.trunc(Number(value));
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (v === 1) return 1;
  // Exact powers of two avoid floating-point drift at bin edges.
  if (v <= 0x100000000 && (v & (v - 1)) === 0) return 1 + 8 * Math.round(Math.log2(v));
  const l = Math.log2(v);
  let i = 1 + Math.ceil(8 * l);
  // Guard boundary precision against 2^((i-2)/8) < v <= 2^((i-1)/8).
  while (i > 2 && v <= Math.pow(2, (i - 2) / 8)) i--;
  while (v > Math.pow(2, (i - 1) / 8)) i++;
  return i;
}

/** Representative millisecond value for a histogram step, bounded within (g-1)/(g+1) (~4.33%) relative error. */
export function valueOfStep(step) {
  if (step <= 0) return 0;
  if (step === 1) return 1;
  return INV_ONE_PLUS_G * Math.pow(G, step - 1);
}

/** Clamped integer percentage bin in 0..100 for a non-negative context and positive window. */
export function percentBin(context, window) {
  if (context == null || window == null) return null;
  if (typeof context === "bigint" || typeof window === "bigint") {
    const c = BigInt(context), w = BigInt(window);
    if (c < 0n || w <= 0n) return null;
    if (c === 0n) return 0;
    const pct = (100n * c + w - 1n) / w;
    return pct >= 100n ? 100 : Number(pct);
  }
  const c = Number(context), w = Number(window);
  if (!Number.isFinite(c) || !Number.isFinite(w) || c < 0 || w <= 0) return null;
  if (c === 0) return 0;
  if (Number.isSafeInteger(c) && Number.isSafeInteger(w)) {
    const pct = (100n * BigInt(c) + BigInt(w) - 1n) / BigInt(w);
    return pct >= 100n ? 100 : Number(pct);
  }
  const pct = Math.ceil((100 * c) / w);
  return pct >= 100 ? 100 : pct;
}

function writeVarint(out, n) {
  let v = BigInt(n);
  if (v < 0n) throw new RangeError("LEB128 requires non-negative integers");
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) byte |= 0x80;
    out.push(byte);
  } while (v !== 0n);
}

function readVarint(buf, offset) {
  let value = 0n, shift = 0n, pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value, next: pos };
    shift += 7n;
    if (shift > 63n) throw new RangeError("varint exceeds 64 bits");
  }
  throw new RangeError("truncated LEB128 varint");
}

/** Encodes a Map<step, count> or iterable of [step, count] pairs as canonical unsigned LEB128 delta pairs. */
export function encodeBins(entries) {
  const map = new Map();
  if (entries) {
    for (const [rawStep, rawCount] of entries) {
      const step = Number(rawStep), count = BigInt(rawCount);
      if (!Number.isSafeInteger(step) || step < 0) throw new RangeError(`invalid bin step: ${rawStep}`);
      if (count < 0n) throw new RangeError(`negative bin count: ${rawCount}`);
      if (count === 0n) continue;
      map.set(step, (map.get(step) ?? 0n) + count);
    }
  }
  if (!map.size) return Buffer.alloc(0);
  const steps = [...map.keys()].sort((a, b) => a - b);
  const bytes = [];
  let prev = 0;
  for (const step of steps) {
    writeVarint(bytes, step - prev);
    writeVarint(bytes, map.get(step));
    prev = step;
  }
  return Buffer.from(bytes);
}

/** Decodes canonical unsigned LEB128 delta pairs into a Map<number, bigint>. */
export function decodeBins(buffer) {
  const map = new Map();
  if (!buffer || buffer.length === 0) return map;
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let pos = 0, prev = 0, first = true;
  while (pos < buf.length) {
    const d = readVarint(buf, pos);
    pos = d.next;
    const c = readVarint(buf, pos);
    pos = c.next;
    const delta = Number(d.value);
    if (!first && delta === 0) throw new RangeError("duplicate step in bins");
    if (c.value === 0n) throw new RangeError("zero count in bins");
    const step = prev + delta;
    map.set(step, c.value);
    prev = step;
    first = false;
  }
  return map;
}

/** Builds encoded latency bins from integer millisecond observations. */
export function binsFromMs(values) {
  const map = new Map();
  for (const v of values) {
    if (v == null) continue;
    const step = stepOfMs(v);
    map.set(step, (map.get(step) ?? 0n) + 1n);
  }
  return encodeBins(map);
}

/** Builds encoded percentage bins from [context, window] pairs, skipping null/invalid observations. */
export function binsFromFill(pairs) {
  const map = new Map();
  for (const [context, window] of pairs) {
    const bin = percentBin(context, window);
    if (bin === null) continue;
    map.set(bin, (map.get(bin) ?? 0n) + 1n);
  }
  return encodeBins(map);
}

/** Merges any sequence of encoded buffers or Maps into a single canonical Buffer. Order-independent. */
export function mergeBins(list) {
  const merged = new Map();
  for (const item of list) {
    if (!item) continue;
    const map = item instanceof Map ? item : decodeBins(item);
    for (const [step, count] of map) {
      const c = BigInt(count);
      if (c > 0n) merged.set(step, (merged.get(step) ?? 0n) + c);
    }
  }
  return encodeBins(merged);
}

export function totalOfBins(bins) {
  const map = bins instanceof Map ? bins : decodeBins(bins);
  let total = 0n;
  for (const c of map.values()) total += BigInt(c);
  return total;
}

/** Returns the p-quantile (0 <= p <= 1) of latency bins using representative step values, or null if empty. */
export function quantileOfBins(bins, p) {
  const map = bins instanceof Map ? bins : decodeBins(bins);
  if (!map.size) return null;
  const steps = [...map.keys()].sort((a, b) => a - b);
  const total = totalOfBins(map);
  if (total === 0n) return null;
  const target = p <= 0 ? 1n : p >= 1 ? total : BigInt(Math.max(1, Math.ceil(p * Number(total))));
  let acc = 0n;
  for (const step of steps) {
    acc += BigInt(map.get(step));
    if (acc >= target) return valueOfStep(step);
  }
  return valueOfStep(steps.at(-1));
}

/** Summarizes context percentage bins: count strictly above threshold (0..99) and ten-band distribution. */
export function summarizeFillBins(bins, thresholdPct = 70) {
  const map = bins instanceof Map ? bins : decodeBins(bins);
  const bands = Array(10).fill(0);
  let total = 0n, over = 0n;
  const limit = thresholdPct <= 1 ? Math.round(thresholdPct * 100) : Math.trunc(thresholdPct);
  for (const [bin, raw] of map) {
    const count = BigInt(raw);
    total += count;
    if (bin > limit) over += count;
    // Zero belongs in the first band; 1..10 -> 0, 11..20 -> 1, ..., 91..100 -> 9.
    const band = bin <= 10 ? 0 : Math.min(9, Math.floor((bin - 1) / 10));
    bands[band] += Number(count);
  }
  return {
    n: Number(total),
    over: Number(over),
    edges: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    counts: bands
  };
}
