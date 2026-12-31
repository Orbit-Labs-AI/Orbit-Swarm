/** Exact integer nanodollar arithmetic (BigInt) with signed 64-bit bounds and ties-to-even rounding. */

import { HOUR } from "./time.mjs";

export const I64_MIN = -(1n << 63n);
export const I64_MAX = (1n << 63n) - 1n;
export const NANO = 1_000_000_000n;

export function assertI64(value, label = "money") {
  if (typeof value !== "bigint") throw new TypeError(`${label} must be a BigInt`);
  if (value < I64_MIN || value > I64_MAX) throw new RangeError(`${label} exceeds 64-bit signed integer range`);
  return value;
}

export function addNano(a, b) {
  return assertI64(BigInt(a) + BigInt(b));
}

export function chargeBetween(row, since, until) {
  if (row.hour >= since && (row.hour + HOUR <= until || !row.samples)) {
    return { tokens: row.input + row.read + row.write + row.output, turns: row.turns,
      nano: BigInt(row.nano), unpriced: row.unpriced };
  }
  let tokens = 0, turns = 0, nano = 0n, unpriced = 0;
  for (const [offset, input, read, write, output, , cost, , , , n = 1] of row.samples ? JSON.parse(row.samples) : []) {
    const at = row.hour + offset;
    if (at < since || at >= until) continue;
    turns += n;
    tokens += input + read + write + output;
    if (cost == null) unpriced += n;
    else nano = addNano(nano, cost);
  }
  return { tokens, turns, nano, unpriced };
}

/** Splits a decimal string (including scientific notation) into sign, integer digits and fractional digits without floats. */
function splitDecimal(raw) {
  const text = typeof raw === "number" ? (Number.isFinite(raw) ? String(raw) : "") : String(raw ?? "").trim();
  const m = /^([+-])?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!m) throw new RangeError(`invalid decimal money value: ${raw}`);
  const neg = m[1] === "-";
  let digits = m[2] + (m[3] ?? "");
  let exp = (m[4] ? Number(m[4]) : 0) - (m[3]?.length ?? 0);
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 100) throw new RangeError(`decimal exponent out of range: ${raw}`);
  return { neg, digits, exp };
}

/** Rounds a non-negative decimal (digits * 10^shift) to nearest integer, ties to even. */
function roundDecimalTiesToEven(digits, shift) {
  if (shift >= 0) return BigInt(digits) * (10n ** BigInt(shift));
  const drop = -shift;
  if (drop > digits.length) {
    // Strictly less than 0.5 unless drop == digits.length + 1? No: value < 0.1.
    return 0n;
  }
  const split = digits.length - drop;
  const intPart = split > 0 ? BigInt(digits.slice(0, split)) : 0n;
  const frac = digits.slice(split);
  const first = frac[0];
  if (first < "5") return intPart;
  if (first > "5") return intPart + 1n;
  for (let i = 1; i < frac.length; i++) if (frac[i] !== "0") return intPart + 1n;
  // Exact tie: round to even.
  return (intPart & 1n) === 1n ? intPart + 1n : intPart;
}

/** Parses a dollar amount once at ingestion into exact nanodollars (BigInt), ties to even. */
export function dollarsToNano(value, { allowNegative = false } = {}) {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") {
    if (!allowNegative && value < 0n) throw new RangeError("cost cannot be negative");
    return assertI64(value);
  }
  const { neg, digits, exp } = splitDecimal(value);
  const magnitude = roundDecimalTiesToEven(digits, exp + 9);
  if (neg && magnitude > 0n && !allowNegative) throw new RangeError(`cost cannot be negative: ${value}`);
  return assertI64(neg && magnitude > 0n ? -magnitude : magnitude);
}

/** Parses a non-negative rate per million tokens (up to 3 decimals) into exact nanodollars per single token. */
export function parsePricePerMillion(value) {
  if (value === null || value === undefined) return null;
  const { neg, digits, exp } = splitDecimal(value);
  // $1 per 1,000,000 tokens = 1,000 nanodollars per token -> shift by +3.
  const shift = exp + 3;
  if (shift < 0) {
    const tail = digits.slice(Math.max(0, digits.length + shift));
    if (/[1-9]/.test(tail)) throw new RangeError(`price per million tokens allows at most 3 decimals: ${value}`);
  }
  const magnitude = shift >= 0
    ? BigInt(digits) * (10n ** BigInt(shift))
    : (digits.length + shift > 0 ? BigInt(digits.slice(0, digits.length + shift)) : 0n);
  if (neg && magnitude > 0n) throw new RangeError(`price cannot be negative: ${value}`);
  return assertI64(magnitude, "price");
}

/** Formats nanodollars as an exact fixed 9-decimal dollar string. Never converts via float. */
export function formatNano(nano) {
  if (nano === null || nano === undefined) return null;
  const v = assertI64(BigInt(nano));
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const whole = abs / NANO;
  const frac = String(abs % NANO).padStart(9, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

/** Divides a nanodollar BigInt by a positive integer count, rounding ties to even, returning nanodollars. */
export function divideNano(nano, count) {
  if (nano == null) return null;
  const n = BigInt(count);
  if (n <= 0n) return null;
  const v = assertI64(BigInt(nano));
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const q = abs / n;
  const r = abs % n;
  const twice = r * 2n;
  let rounded = q;
  if (twice > n || (twice === n && (q & 1n) === 1n)) rounded = q + 1n;
  return assertI64(neg && rounded > 0n ? -rounded : rounded);
}

/** Computes turn cost in nanodollars from token counts and a price schedule row (supporting long-context tiers). */
export function priceTurn(turn, schedule) {
  if (!schedule) return null;
  let rates = schedule;
  const above = Array.isArray(schedule.above) ? schedule.above : (typeof schedule.above === "string" ? JSON.parse(schedule.above) : null);
  if (above?.length) {
    const ctx = turn.context ?? (turn.input != null && turn.read != null && turn.write != null
      ? Number(turn.input) + Number(turn.read) + Number(turn.write) : null);
    if (ctx == null) return null;
    let chosen = null;
    for (const tier of above) {
      if (ctx > tier.context && (!chosen || tier.context > chosen.context)) chosen = tier;
    }
    if (chosen) rates = { ...schedule, ...chosen };
  }
  const fields = ["input", "read", "write", "output"];
  let total = 0n;
  for (const field of fields) {
    const rate = rates[field];
    if (rate == null) return null;
    const rateBig = BigInt(rate);
    const tok = turn[field];
    if (tok == null) {
      if (rateBig !== 0n) return null;
      continue;
    }
    const tokBig = BigInt(tok);
    if (tokBig < 0n) throw new RangeError(`negative token count for ${field}`);
    total = assertI64(total + tokBig * rateBig);
  }
  return total;
}
