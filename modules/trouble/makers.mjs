/** Makers intake endpoint (POST /report), independent rate limits, deduplication receipts and verified known.json lookup. */
import crypto from "node:crypto";
import { validateReport } from "../../core/scrub.mjs";
import { dbFileBytes } from "../stats/receiver.mjs";

export const INTAKE_MAX_BYTES = 256 * 1024;
export const INTAKE_PER_IP_DAY = 10;
export const INTAKE_GLOBAL_HOUR = 1000;
export const INTAKE_FIRST_SAMPLES = 5;
export const INTAKE_MAX_SAMPLES = 50;

export const MAKERS_SQL = `
CREATE TABLE IF NOT EXISTS intake_receipt (
  submission_id TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  sign TEXT NOT NULL,
  at INTEGER NOT NULL,
  answer TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS intake_group (
  sign TEXT PRIMARY KEY,
  zone TEXT NOT NULL DEFAULT 'reports',
  trust TEXT NOT NULL DEFAULT 'outside',
  count INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  impact INTEGER NOT NULL DEFAULT 1,
  triage TEXT NOT NULL DEFAULT 'pending'
);
CREATE TABLE IF NOT EXISTS intake_sample (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sign TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  version TEXT NOT NULL,
  system TEXT NOT NULL,
  body TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS intake_sample_sign ON intake_sample(sign, id);
DROP TABLE IF EXISTS intake_hit;
`;

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/** Extract client address honoring proxy headers ONLY when remoteAddress is in trustedProxies. */
export function clientAddress({ remoteAddress = "127.0.0.1", headers = {}, trustedProxies = [] } = {}) {
  const trusted = new Set(trustedProxies);
  if (trusted.has(remoteAddress)) {
    const cf = headers["cf-connecting-ip"] ?? headers["CF-Connecting-IP"];
    if (typeof cf === "string" && cf.trim()) return cf.trim();
    const xff = headers["x-forwarded-for"] ?? headers["X-Forwarded-For"];
    if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  }
  return remoteAddress;
}

export class MakersIntake {
  #ipHits = new Map();
  #globalHits = [];

  constructor(store) {
    this.store = store;
    store.declare(MAKERS_SQL);
  }

  #admit(ip, now) {
    const dayAgo = now - 86_400_000;
    const hourAgo = now - 3_600_000;
    let firstRecent = 0;
    while (firstRecent < this.#globalHits.length && this.#globalHits[firstRecent] < hourAgo) firstRecent++;
    if (firstRecent > 0) this.#globalHits.splice(0, firstRecent);
    if (this.#globalHits.length >= INTAKE_GLOBAL_HOUR) {
      return { status: 429, body: { error: "hourly aggregate report intake limit reached" } };
    }
    const entries = (this.#ipHits.get(ip) ?? []).filter(at => at >= dayAgo);
    if (entries.length >= INTAKE_PER_IP_DAY) {
      this.#ipHits.set(ip, entries);
      return { status: 429, body: { error: "per-address daily report intake limit reached" } };
    }
    entries.push(now);
    this.#ipHits.set(ip, entries);
    if (this.#ipHits.size > 4096) {
      for (const [key, list] of this.#ipHits) {
        if (!list.some(at => at >= dayAgo)) this.#ipHits.delete(key);
      }
    }
    this.#globalHits.push(now);
    return null;
  }

  /**
   * Handle an untrusted POST /report submission.
   * Enforces collect flag, 256 KiB byte limit, independent IP & global limits, strict schema validation,
   * atomic deduplication receipt, isolated `reports` intake grouping and sample caps (5 initial + new version/system <= 50).
   */
  accept({
    collectEnabled = false,
    rawBody,
    headers = {},
    remoteAddress = "127.0.0.1",
    trustedProxies = [],
    knownCauses = {},
    now = Date.now(),
    diskFull = false,
    maxDbBytes = null,
    dbBytes = null
  }) {
    if (!collectEnabled) return { status: 404, body: { error: "report collection is disabled" } };

    const bytes = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ""), "utf8");
    if (bytes.length > INTAKE_MAX_BYTES) {
      return { status: 413, body: { error: "report payload exceeds 256 KiB" } };
    }
    const usedBytes = dbBytes ?? dbFileBytes(this.store.file);
    if (diskFull || (maxDbBytes > 0 && usedBytes >= maxDbBytes)) {
      return { status: 507, body: { error: "collector disk limit reached" } };
    }

    const ip = clientAddress({ remoteAddress, headers, trustedProxies });
    const limited = this.#admit(ip, now);
    if (limited) return limited;

    let payload;
    try {
      payload = JSON.parse(bytes.toString("utf8"));
    } catch {
      return { status: 400, body: { error: "invalid JSON" } };
    }

    const check = validateReport(payload);
    if (!check.ok) {
      return { status: 400, body: { error: "invalid report", details: check.errors } };
    }

    const canonical = JSON.stringify(payload);
    const digest = sha256Hex(Buffer.from(canonical, "utf8"));

    return this.store.tx(() => {
      const prior = this.store.get("SELECT * FROM intake_receipt WHERE submission_id = ?", payload.id);
      if (prior) {
        if (prior.digest !== digest) {
          return { status: 409, body: { error: "submission id reused with different body" } };
        }
        return { status: 200, duplicate: true, body: JSON.parse(prior.answer) };
      }

      const knownEntry = knownCauses?.v === 1 && knownCauses?.causes
        ? lookupKnown(knownCauses, payload.sign, { verified: true })
        : (knownCauses[payload.sign] ?? null);
      const answer = {
        sign: payload.sign,
        known: Boolean(knownEntry),
        fixed: knownEntry?.fixed ?? null
      };

      this.store.run(
        "INSERT INTO intake_receipt (submission_id, digest, sign, at, answer) VALUES (?, ?, ?, ?, ?)",
        payload.id, digest, payload.sign, now, JSON.stringify(answer)
      );

      const group = this.store.get("SELECT * FROM intake_group WHERE sign = ?", payload.sign);
      if (group) {
        this.store.run(
          "UPDATE intake_group SET count = count + 1, last_at = ? WHERE sign = ?",
          now, payload.sign
        );
      } else {
        this.store.run(
          "INSERT INTO intake_group (sign, zone, trust, count, first_at, last_at, impact, triage) VALUES (?, 'reports', 'outside', 1, ?, ?, 1, 'pending')",
          payload.sign, now, now
        );
      }

      // Sample retention: first 5 complete reports + first of each new (version, system), capped at 50 total.
      const sampleCount = this.store.value("SELECT count(*) FROM intake_sample WHERE sign = ?", payload.sign);
      if (sampleCount < INTAKE_MAX_SAMPLES) {
        const seenCombo = this.store.value(
          "SELECT 1 FROM intake_sample WHERE sign = ? AND version = ? AND system = ? LIMIT 1",
          payload.sign, payload.version, payload.system
        );
        if (sampleCount < INTAKE_FIRST_SAMPLES || !seenCombo) {
          this.store.run(
            "INSERT INTO intake_sample (sign, submission_id, version, system, body, at) VALUES (?, ?, ?, ?, ?, ?)",
            payload.sign, payload.id, payload.version, payload.system, canonical, now
          );
        }
      }

      return { status: 200, duplicate: false, body: answer };
    });
  }

  /** Rank intake groups by distinct submissions over the last 7 days and human-assessed impact. */
  rank({ now = Date.now() } = {}) {
    const weekAgo = now - 7 * 86_400_000;
    const groups = this.store.all("SELECT * FROM intake_group");
    return groups.map(g => {
      const recent7d = this.store.value(
        "SELECT count(*) FROM intake_receipt WHERE sign = ? AND at >= ?",
        g.sign, weekAgo
      );
      return { ...g, recent7d, rankScore: recent7d * g.impact };
    }).sort((a, b) => b.rankScore - a.rankScore || b.count - a.count);
  }
}

/**
 * Look up a cause in `known.json`.
 * Only accepts a verified release index or signed release; an untrusted intake reply is never treated as trusted.
 */
export function lookupKnown(knownData, sign, { verified = false } = {}) {
  if (!verified || !knownData || knownData.v !== 1 || !knownData.causes || typeof knownData.causes !== "object") {
    return null;
  }
  const direct = knownData.causes[sign];
  if (direct) return { sign, ...direct, dataOnly: true };
  for (const [primary, entry] of Object.entries(knownData.causes)) {
    if (Array.isArray(entry.with) && entry.with.includes(sign)) {
      return { sign: primary, ...entry, dataOnly: true };
    }
  }
  return null;
}
