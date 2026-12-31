import fs from "node:fs";
import path from "node:path";
import { randomBytes, randomInt } from "node:crypto";
import pkg from "../package.json" with { type: "json" };
import { CODE, pathsFor } from "../core/paths.mjs";
import { MAKERS, readJsonSafe } from "../core/release.mjs";
import { extractSite, sanitizeStack } from "../core/scrub.mjs";
import { chain } from "./zone/tree.mjs";
import { TelemetryReceiver, collectorDiskState } from "./stats/receiver.mjs";
export { TelemetryReceiver };
import { resolveScope } from "./stats/rights.mjs";
import {
  DAY_MS, MAX_TELEMETRY_BYTES, REPORTED_KEY,
  crashKey, formatUtcDay, isInternalKey, loadTelemetryManifest, lowerStep,
  normalizeCounterName, ownKey, parseCrashKey, parseOwnKey,
  resolveCustomTypeShape, utcDayFromMs, validateTelemetryPayload
} from "./stats/telemetry-wire.mjs";

export const TALLY_RETENTION_DAYS = 400;
export const SOURCE_ROTATION_DAYS = 90;
export const FIRST_SEND_DELAY_MS = 24 * 3_600_000;
export const RETRY_WINDOW_MS = 3_600_000;
export const MAX_SEND_ATTEMPTS = 3;
export const FLUSH_INTERVAL_MS = 60_000;

export const TELEMETRY_SQL = `
CREATE TABLE IF NOT EXISTS tally (
  day INTEGER, name TEXT, n INTEGER NOT NULL, PRIMARY KEY(day,name)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS telemetry_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS telemetry_local(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
INSERT OR IGNORE INTO telemetry_local SELECT key,value FROM telemetry_meta WHERE key!='consent';
DELETE FROM telemetry_meta WHERE key!='consent';
CREATE TABLE IF NOT EXISTS telemetry_pending(
  day INTEGER PRIMARY KEY, generation INTEGER NOT NULL, source TEXT NOT NULL, body TEXT NOT NULL,
  frozen_at INTEGER NOT NULL, send_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  first_attempt_at INTEGER, last_attempt_at INTEGER
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS telemetry_sent(
  day INTEGER PRIMARY KEY, at INTEGER NOT NULL, status INTEGER NOT NULL, bytes INTEGER NOT NULL
) WITHOUT ROWID;
`;

const DEFAULT_CONSENT = Object.freeze({ on: false, by: null, at: null, shown: null, generation: 0 });
const OFF_CODE = Object.freeze({
  "do-not-track": "DO_NOT_TRACK",
  "env-off": "SWARM_TELEMETRY",
  demo: "demo",
  trial: "demo",
  ci: "ci",
  test: "ci",
  "self-built": "selfbuilt",
  member: "member",
  off: "no"
});
const pendingBuffers = new WeakMap();
const ENV_FLAGS = ["DO_NOT_TRACK", "SWARM_TELEMETRY", "CI", "SWARM_DEMO", "NODE_TEST_CONTEXT", "SWARM_TEST"];

export function isDoNotTrack(env = process.env) {
  return String(env?.DO_NOT_TRACK ?? "").trim() === "1";
}

export function isTelemetryEnvOff(env = process.env) {
  return String(env?.SWARM_TELEMETRY ?? "").trim() === "0";
}

export function isCiEnv(env = process.env) {
  const value = String(env?.CI ?? "").trim().toLowerCase();
  return Boolean(value) && value !== "0" && value !== "false";
}

export function isDemoEnv(hub, env = process.env) {
  return String(env?.SWARM_DEMO ?? "").trim() === "1" || Boolean(hub?.live?.play);
}

export function isTestEnv(env = process.env) {
  return Boolean(env?.NODE_TEST_CONTEXT) || String(env?.SWARM_TEST ?? "").trim() === "1";
}

export function isTrialHub(hub) {
  return Boolean(hub?.trial || hub?.mode === "trial");
}

export function isMemberDevice(hub) {
  return Boolean(hub?.memberNode || hub?.live?.node || hub?.live?.memberClient || hub?.tables?.node_line?.get?.(1));
}

export function telemetryEndpointOf(hub, { endpoint, makers = MAKERS } = {}) {
  if (endpoint !== undefined) return endpoint;
  return hub?.live?.telemetryEndpoint ?? (makers ? makers + "/telemetry" : null);
}

export function hardOptOutReason(hub, { env = process.env } = {}) {
  if (isDoNotTrack(env)) return "do-not-track";
  if (isTelemetryEnvOff(env)) return "env-off";
  if (isMemberDevice(hub)) return "member";
  if (isTrialHub(hub)) return "trial";
  return null;
}

export function autoSuppressionReason(hub, { env = process.env, endpoint, makers = MAKERS } = {}) {
  const hard = hardOptOutReason(hub, { env });
  if (hard) return hard;
  if (isDemoEnv(hub, env)) return "demo";
  if (isCiEnv(env)) return "ci";
  if (isTestEnv(env)) return "test";
  if (!telemetryEndpointOf(hub, { endpoint, makers })) return "self-built";
  return null;
}

function mergeClientEnv(baseEnv, clientEnv) {
  if (!clientEnv || typeof clientEnv !== "object") return baseEnv;
  const merged = { ...baseEnv };
  if (isDoNotTrack(clientEnv)) merged.DO_NOT_TRACK = "1";
  if (isTelemetryEnvOff(clientEnv)) merged.SWARM_TELEMETRY = "0";
  if (isCiEnv(clientEnv)) merged.CI = String(clientEnv.CI).trim();
  if (String(clientEnv.SWARM_DEMO ?? "").trim() === "1") merged.SWARM_DEMO = "1";
  if (Boolean(clientEnv.NODE_TEST_CONTEXT)) merged.NODE_TEST_CONTEXT = String(clientEnv.NODE_TEST_CONTEXT);
  if (String(clientEnv.SWARM_TEST ?? "").trim() === "1") merged.SWARM_TEST = "1";
  return merged;
}

export function telemetryNoticeWords(lang = "en") {
  if (lang === "zh") {
    return {
      terminal: [
        "Orbit Swarm 每天发送一次匿名计数，帮助开发者了解哪些功能常用、哪些地方出错：只报次数，不含任何内容。",
        "查看下一份报告：swarm telemetry show",
        "随时关闭：swarm telemetry off"
      ].join("\n")
    };
  }
  return {
    terminal: [
      "Orbit Swarm sends anonymous counts once a day, so that its makers see what is used and what fails: how often, never what.",
      "See the next report: swarm telemetry show",
      "Turn it off: swarm telemetry off"
    ].join("\n")
  };
}

const metaTable = key => key === "consent" ? "telemetry_meta" : "telemetry_local";

function metaGet(store, key, fallback = null) {
  const raw = store.value("SELECT value FROM " + metaTable(key) + " WHERE key=?", key);
  if (raw === undefined) return fallback;
  return JSON.parse(raw);
}

function metaSet(store, key, value) {
  store.run(
    "INSERT INTO " + metaTable(key) + " (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    key, JSON.stringify(value)
  );
}

function normalizeConsent(raw) {
  if (!raw || typeof raw !== "object") return DEFAULT_CONSENT;
  const shown = raw.shown ?? raw.noticed ?? raw.at ?? null;
  if (raw.on === true) {
    return {
      on: true,
      by: raw.by ?? "user",
      at: raw.at ?? null,
      shown,
      generation: raw.generation || 1
    };
  }
  if (raw.by != null || raw.asked === true || raw.generation > 0) {
    return {
      on: false,
      by: raw.by ?? "declined",
      at: raw.at ?? null,
      shown,
      generation: raw.generation ?? 0
    };
  }
  return DEFAULT_CONSENT;
}

export function getConsent(hub) {
  return normalizeConsent(metaGet(hub.store, "consent", null));
}

function hasExplicitDecision(consent) {
  return Boolean(consent.by && consent.by !== "default");
}

function migrateLegacyDecline(hub) {
  const cur = getConsent(hub);
  if (cur.by != null || hub.store.readOnly || hub.replaying || isTrialHub(hub) || isMemberDevice(hub)) return cur;
  if (!hub.store.file || hub.store.file === ":memory:") return cur;
  const legacyFile = path.join(path.dirname(hub.store.file), "telemetry.json");
  let legacy;
  try { legacy = readJsonSafe(legacyFile); }
  catch { return cur; }
  if (legacy?.asked !== true || legacy.enabled !== false) return cur;
  if (hub.ledger && hub.live.helm?.lead() !== hub.ledger.name) {
    const at = Date.parse(legacy.at) || hub.now();
    return { on: false, by: "declined", at, shown: at, generation: 1 };
  }
  const at = Date.parse(legacy.at) || hub.now();
  const next = { on: false, asked: true, by: "declined", at, shown: at, generation: 1 };
  hub.tx(() => metaSet(hub.store, "consent", next));
  return normalizeConsent(next);
}

export function raiseTelemetryReadNotice(hub, { env, endpoint, makers = MAKERS, owner } = {}) {
  if (!hub.modules?.human?.raise || hub.store.readOnly || hub.replaying || isMemberDevice(hub)) return false;
  if (!hub.tables?.notice) return false;
  if (hub.ledger && hub.live.helm?.lead() !== hub.ledger.name) return false;
  const effectiveEnv = env ?? hub.live?.telemetryEnv ?? process.env;
  if (autoSuppressionReason(hub, { env: effectiveEnv, endpoint, makers })) return false;
  const cur = migrateLegacyDecline(hub);
  if (hasExplicitDecision(cur)) return false;
  const existing = hub.tables.notice.first("WHERE cause='telemetry:notice' AND era IS NULL");
  if (existing) return false;
  try {
    hub.modules.human.raise(hub, {
      type: "telemetry",
      source: "telemetry/notice",
      cause: "telemetry:notice",
      requiredRight: "admin",
      ...(owner ? { owner } : {})
    });
    return true;
  } catch {
    return false;
  }
}

function finishNoticeRecord(hub, { surface, useLang, effectiveEnv, endpoint, makers = MAKERS, now, next }) {
  raiseTelemetryReadNotice(hub, { env: effectiveEnv, endpoint, makers });
  recordUpdateOutcomes(hub, { env: effectiveEnv });
  armFreeze(hub);
  armSend(hub);
  return { shown: true, at: now, text: telemetryNoticeWords(useLang).terminal, consent: next };
}

function prepareNoticeRecord(hub, { surface = "terminal", lang, env, endpoint, makers = MAKERS, at } = {}) {
  const effectiveEnv = env ?? hub.live?.telemetryEnv ?? process.env;
  const suppressed = autoSuppressionReason(hub, { env: effectiveEnv, endpoint, makers });
  if (suppressed) return { done: { shown: false, reason: suppressed, consent: getConsent(hub) } };
  const cur = migrateLegacyDecline(hub);
  if (hasExplicitDecision(cur)) {
    return { done: { shown: false, reason: cur.on ? "already-on" : "declined", consent: cur } };
  }
  const useLang = lang ?? hub.setting?.("userLanguage") ?? "en";
  if (cur.by === "default" && cur.shown != null) {
    if (surface === "page") raiseTelemetryReadNotice(hub, { env: effectiveEnv, endpoint, makers });
    return { done: { shown: false, reason: "already-noticed", consent: cur } };
  }
  if (hub.store.readOnly) return { done: { shown: false, reason: "read-only", consent: cur } };
  if (hub.ledger && hub.live.helm?.lead() !== hub.ledger.name) {
    return { done: { shown: false, reason: "not-lead", consent: cur } };
  }
  const now = at ?? hub.now();
  const next = { on: true, by: "default", at: now, shown: now, generation: Math.max(1, cur.generation + 1) };
  return { surface, useLang, effectiveEnv, endpoint, makers, now, next };
}

export function recordTelemetryNotice(hub, options = {}) {
  const prep = prepareNoticeRecord(hub, options);
  if (prep.done) return prep.done;
  const { surface, useLang, effectiveEnv, endpoint, makers, now, next } = prep;
  hub.tx(() => {
    ensureFirstStarted(hub);
    metaSet(hub.store, "consent", next);
    metaSet(hub.store, "generation", next.generation);
    metaSet(hub.store, "notice_surface", { surface, at: now });
  });
  return finishNoticeRecord(hub, { surface, useLang, effectiveEnv, endpoint, makers, now, next });
}

export async function showTelemetryNotice(hub, options = {}) {
  const effectiveEnv = mergeClientEnv(hub.live?.telemetryEnv ?? process.env, options.env);
  const suppressed = autoSuppressionReason(hub, {
    env: effectiveEnv, endpoint: options.endpoint, makers: options.makers ?? MAKERS
  });
  if (suppressed) return { shown: false, reason: suppressed, consent: getConsent(hub) };
  const lead = hub.ledger && hub.live.helm?.lead();
  if (hub.ledger && lead && lead !== hub.ledger.name) {
    try {
      return await hub.peer.request(lead, "telemetry.notice", {
        surface: options.surface ?? "terminal",
        lang: options.lang,
        at: options.at
      }, 5000);
    } catch {
      return { shown: false, reason: "lead-unreachable", consent: getConsent(hub) };
    }
  }
  if (hub.ledger && hub.live.helm) {
    const prep = prepareNoticeRecord(hub, { ...options, env: effectiveEnv });
    if (prep.done) return prep.done;
    const { surface, useLang, endpoint, makers, now, next } = prep;
    await hub.live.helm.propose(() => {
      metaSet(hub.store, "consent", next);
    });
    hub.tx(() => {
      ensureFirstStarted(hub);
      metaSet(hub.store, "generation", next.generation);
      metaSet(hub.store, "notice_surface", { surface, at: now });
    });
    return finishNoticeRecord(hub, { surface, useLang, effectiveEnv, endpoint, makers, now, next });
  }
  return recordTelemetryNotice(hub, { ...options, env: effectiveEnv });
}

export function ensurePageNotice(hub, who, options = {}) {
  if (!who || who.as || who.agent || who.person === "guest" || hub.store.readOnly || isMemberDevice(hub)) {
    return { raised: false, reason: "ineligible", consent: getConsent(hub) };
  }
  try {
    if (!resolveScope(hub, who).admin) return { raised: false, reason: "not-admin", consent: getConsent(hub) };
  } catch {
    return { raised: false, reason: "not-admin", consent: getConsent(hub) };
  }
  const raised = raiseTelemetryReadNotice(hub, { ...options, owner: who.person });
  return { raised, consent: getConsent(hub) };
}

function ensureFirstStarted(hub) {
  const existing = metaGet(hub.store, "first_started", null);
  if (typeof existing === "number") return existing;
  const now = hub.now();
  metaSet(hub.store, "first_started", now);
  return now;
}

export function getOrRotateSource(hub, now = hub.now()) {
  const store = hub.store;
  const hasPending = Boolean(store.value("SELECT 1 FROM telemetry_pending LIMIT 1"));
  const cur = metaGet(store, "source", null);
  if (cur && (hasPending || now >= cur.since && now - cur.since < SOURCE_ROTATION_DAYS * DAY_MS)) return cur;
  const fresh = { id: randomBytes(4).toString("hex"), since: now };
  metaSet(store, "source", fresh);
  return fresh;
}

function getBuffer(hub) {
  if (!pendingBuffers.has(hub)) pendingBuffers.set(hub, new Map());
  return pendingBuffers.get(hub);
}

function consent(hub, caller, on) {
  const scope = resolveScope(hub, caller);
  if (!scope.human) throw Object.assign(Error("only a person with personal proof may change telemetry consent"), { code: "right" });
  if (!scope.admin) throw Object.assign(Error("telemetry settings need the right admin"), { code: "right" });
  if (!["terminal", "device"].includes(caller.proof)) {
    throw Object.assign(Error("telemetry consent requires personal proof"), { code: "right" });
  }
  const at = hub.now(), by = scope.person;
  return hub.tx(() => {
    const prior = getConsent(hub), generation = prior.generation + 1;
    if (on && prior.on && prior.by !== "default") return { ...prior, say: "telemetry is enabled" };
    const next = { on, by, at, shown: prior.shown ?? at, generation };
    if (on) ensureFirstStarted(hub);
    metaSet(hub.store, "consent", next);
    resetReports(hub, generation);
    hub.after(() => {
      try { hub.modules?.human?.settle?.(hub, "telemetry/notice", on ? "Telemetry was enabled." : "Telemetry was turned off."); } catch {}
    });
    hub.emit(on ? "telemetry.on" : "telemetry.off",
      { ref: "telemetry", by, at, level: 1, data: { day: formatUtcDay(utcDayFromMs(at)), generation } });
    return {
      ...next,
      say: on
        ? "telemetry enabled; first report leaves at least 24 hours from now"
        : "telemetry turned off and pending reports discarded"
    };
  });
}

export function telemetryOn(hub, caller, { env } = {}) {
  const effectiveEnv = env ?? hub.live?.telemetryEnv ?? process.env;
  if (isDoNotTrack(effectiveEnv)) throw Object.assign(Error("DO_NOT_TRACK=1 is set; telemetry cannot be enabled"), { code: "state" });
  if (isTelemetryEnvOff(effectiveEnv)) throw Object.assign(Error("SWARM_TELEMETRY=0 is set; telemetry cannot be enabled"), { code: "state" });
  return consent(hub, caller, true);
}

export function telemetryOff(hub, caller) {
  return consent(hub, caller, false);
}

function defaultBlocked(hub, consentState, { env, endpoint, makers = MAKERS }) {
  if (consentState.by !== "default") return false;
  return Boolean(autoSuppressionReason(hub, { env, endpoint, makers }));
}

export function countTelemetry(hub, name, n = 1, opts = {}) {
  if (!Number.isFinite(n) || n <= 0) return false;
  const effectiveEnv = opts.env ?? hub.live?.telemetryEnv ?? process.env;
  if (hardOptOutReason(hub, { env: effectiveEnv })) return false;
  if (hub.replaying || opts.remote) return false;
  if (opts.private === true || opts.scope === "unknown" || opts.unknownScope === true) return false;

  const consentState = getConsent(hub);
  if (!consentState.on || consentState.generation <= 0 || consentState.at == null) return false;
  if (defaultBlocked(hub, consentState, { env: effectiveEnv, endpoint: opts.endpoint, makers: opts.makers ?? MAKERS })) {
    return false;
  }

  const at = opts.at ?? hub.now();
  if (at < consentState.at) return false;
  const day = utcDayFromMs(at);
  if (day < utcDayFromMs(consentState.at)) return false;

  const zone = opts.zone ?? null;
  if (zone && chain(zone).some(id => !hub.store.value("SELECT 1 FROM zone WHERE id=? AND NOT isolated", id))) return false;

  const manifest = opts.manifest ?? loadTelemetryManifest();
  const canonical = isInternalKey(name) && opts.allowInternal ? name : normalizeCounterName(name, manifest);
  if (canonical === REPORTED_KEY) return false;

  const buf = getBuffer(hub);
  const key = day + "\0" + canonical;
  const existing = buf.get(key);
  const inc = Math.floor(n);
  if (inc <= 0) return false;
  if (existing && existing.generation === consentState.generation) existing.n += inc;
  else buf.set(key, { day, name: canonical, n: inc, generation: consentState.generation });

  if (opts.immediate) flushTelemetry(hub, { env: effectiveEnv });
  else if (hub.dueAt("telemetry flush") === undefined) {
    hub.later("telemetry flush", FLUSH_INTERVAL_MS, () => flushTelemetry(hub));
  }
  return true;
}

export function recordOwnTypeUse(hub, typeDef, lookup, opts = {}) {
  const manifest = opts.manifest ?? loadTelemetryManifest();
  const shape = resolveCustomTypeShape(typeDef, lookup, manifest);
  if (!shape) return false;
  return countTelemetry(hub, ownKey(shape), opts.n ?? 1, { ...opts, allowInternal: true });
}

export function recordCrash(hub, site, code, opts = {}) {
  const manifest = opts.manifest ?? loadTelemetryManifest();
  const version = opts.version ?? "0.1.0";
  const release = manifest.releases[version];
  if (!release || !Number.isSafeInteger(site) || !release.sites.has(site)) return false;
  if (!manifest.errorCodes.has(code)) return false;
  return countTelemetry(hub, crashKey(site, code), opts.n ?? 1, { ...opts, allowInternal: true });
}

function normalizeSiteFile(rawSite) {
  if (!rawSite) return "";
  let file = String(rawSite).trim().replace(/^file:\/\//, "");
  file = file.split(/[#:]/, 1)[0].replaceAll("\\", "/");
  const codeRoot = CODE.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
  if (file.startsWith(codeRoot)) return file.slice(codeRoot.length);
  const match = /(?:^|\/)((?:bin|core|harness|host|modules|privacy|surface)\/.+)$/.exec(file);
  return match ? match[1] : file;
}

export function recordCrashReport(hub, record, opts = {}) {
  const manifest = opts.manifest ?? loadTelemetryManifest();
  const version = manifest.releases[record?.version] ? record.version
    : (manifest.releases[pkg.version] ? pkg.version : Object.keys(manifest.releases)[0]);
  const release = manifest.releases[version];
  const rawSite = record?.error?.site ?? record?.site ?? "";
  const file = normalizeSiteFile(rawSite);
  let siteId = 103;
  if (release?.sites) {
    if (file) {
      let matched = null;
      const parentModule = /^modules\/([a-z0-9_-]+)\/.+\.mjs$/.exec(file)?.[1];
      const fallbackFile = parentModule ? `modules/${parentModule}.mjs` : null;
      for (const [id, relFile] of release.sites.entries()) {
        if (relFile === file) { matched = id; break; }
        if (fallbackFile && relFile === fallbackFile && matched == null) matched = id;
      }
      if (matched != null) siteId = matched;
    }
    if (!release.sites.has(siteId)) siteId = [...release.sites.keys()][0] ?? 103;
  }
  const candidates = [record?.error?.code, record?.end?.signal, record?.error?.name, "UnknownError"];
  const errorCode = candidates.find(c => typeof c === "string" && manifest.errorCodes.has(c)) ?? "UnknownError";
  return recordCrash(hub, siteId, errorCode, { ...opts, version, manifest });
}

export function recordError(hub, error, opts = {}) {
  if (!error) return false;
  const frame = typeof error.stack === "string" ? extractSite(sanitizeStack(error.stack)) : null;
  const site = frame?.file ?? opts.site ?? "";
  return recordCrashReport(hub, {
    site,
    error: { code: error.code, name: error.name }
  }, opts);
}

export function recordUpdateOutcomes(hub, { updateFile, env } = {}) {
  if (hub.store.readOnly || hub.replaying || isTrialHub(hub) || isMemberDevice(hub)) return 0;
  const effectiveEnv = env ?? hub.live?.telemetryEnv ?? process.env;
  if (hardOptOutReason(hub, { env: effectiveEnv })) return 0;
  const consentState = getConsent(hub);
  if (!consentState.on || consentState.at == null) return 0;
  if (defaultBlocked(hub, consentState, { env: effectiveEnv })) return 0;
  const file = updateFile ?? (hub.store.file && hub.store.file !== ":memory:" ? pathsFor().updateFile : null);
  if (!file) return 0;
  let update;
  try { update = readJsonSafe(file); }
  catch { return 0; }
  if (!update || typeof update !== "object") return 0;
  const seen = metaGet(hub.store, "update_seen", { change: null, state: null, bad: [] });
  const badSeen = new Set(Array.isArray(seen.bad) ? seen.bad : []);
  let recorded = 0;
  let countedRollbackForChange = false;
  const sameChange = update.change && update.change === seen.change;
  if (update.change && (!sameChange || update.state !== seen.state)) {
    if (update.state === "committed") {
      const at = Number.isFinite(update.healthy_at) ? update.healthy_at : hub.now();
      if (at >= consentState.at && countTelemetry(hub, "program.updated", 1, { at, env: effectiveEnv })) recorded++;
    } else if (update.state === "rolled_back" || update.state === "blocked") {
      const at = Number.isFinite(update.rolled_back_at) ? update.rolled_back_at : hub.now();
      if (at >= consentState.at && countTelemetry(hub, "program.back", 1, { at, env: effectiveEnv })) {
        recorded++;
        countedRollbackForChange = true;
      }
    }
  }
  const latestBad = Array.isArray(update.bad) ? update.bad : [];
  for (const item of latestBad) {
    if (!item || typeof item !== "object") continue;
    const key = `${item.version ?? ""}@${item.at ?? ""}`;
    if (badSeen.has(key)) continue;
    badSeen.add(key);
    const at = Number.isFinite(item.at) ? item.at : hub.now();
    if (countedRollbackForChange && item.version === update.to) continue;
    if (at >= consentState.at && countTelemetry(hub, "program.back", 1, { at, env: effectiveEnv })) recorded++;
  }
  const nextSeen = {
    change: update.change ?? seen.change,
    state: update.state ?? seen.state,
    bad: [...badSeen].slice(-64)
  };
  if (JSON.stringify(nextSeen) !== JSON.stringify(seen)) {
    hub.tx(() => metaSet(hub.store, "update_seen", nextSeen));
  }
  return recorded;
}

export function flushTelemetry(hub, { env } = {}) {
  const buf = getBuffer(hub);
  if (!buf.size) return 0;
  const effectiveEnv = env ?? hub.live?.telemetryEnv ?? process.env;
  if (hardOptOutReason(hub, { env: effectiveEnv })) { buf.clear(); return 0; }
  const consentState = getConsent(hub);
  if (!consentState.on || defaultBlocked(hub, consentState, { env: effectiveEnv })) { buf.clear(); return 0; }

  const entries = [...buf.values()].filter(e => e.generation === consentState.generation);
  if (!entries.length) return 0;

  const cutoff = utcDayFromMs(hub.now()) - TALLY_RETENTION_DAYS;
  hub.tx(() => {
    for (const e of entries) {
      hub.store.run(
        "INSERT INTO tally (day, name, n) VALUES (?, ?, ?) ON CONFLICT(day, name) DO UPDATE SET n = tally.n + excluded.n",
        e.day, e.name, e.n
      );
    }
    hub.store.run("DELETE FROM tally WHERE day < ?", cutoff);
  });
  buf.clear();
  armFreeze(hub);
  return entries.length;
}

function resetReports(hub, generation) {
  if (metaGet(hub.store, "generation") === generation) return;
  metaSet(hub.store, "generation", generation);
  hub.store.run("DELETE FROM telemetry_pending");
  hub.store.run("DELETE FROM tally");
  hub.after(() => {
    getBuffer(hub).clear();
    hub.later("telemetry flush");
    hub.at("telemetry freeze");
    hub.at("telemetry send");
  });
}

function armFreeze(hub) {
  const effectiveEnv = hub.live?.telemetryEnv ?? process.env;
  if (hub.closing || hardOptOutReason(hub, { env: effectiveEnv })) return;
  const consentState = getConsent(hub);
  if (!consentState.on || consentState.at == null || defaultBlocked(hub, consentState, { env: effectiveEnv })) return;
  const days = hub.store.all(`SELECT DISTINCT day FROM tally
    WHERE day>=? AND day NOT IN (SELECT day FROM telemetry_pending) AND day NOT IN (SELECT day FROM telemetry_sent)
    ORDER BY day`, utcDayFromMs(consentState.at));
  if (!days.length) return hub.at("telemetry freeze");
  hub.at("telemetry freeze", (days[0].day + 1) * DAY_MS, () => {
    const today = utcDayFromMs(hub.now());
    for (const { day } of days) {
      if (day >= today) break;
      freezePendingReport(hub, { day });
    }
    armFreeze(hub);
    armSend(hub);
  });
}

async function leadChoice(hub) {
  const helm = hub.live.helm;
  if (!helm || helm.lead() !== hub.ledger.name) return { reachable: false };
  await helm.barrier();
  const effectiveEnv = hub.live?.telemetryEnv ?? process.env;
  const { on, generation } = getConsent(hub);
  return {
    on: on && !hardOptOutReason(hub, { env: effectiveEnv }) && !isCiEnv(effectiveEnv) && !isDemoEnv(hub, effectiveEnv),
    generation
  };
}

async function checkLead({ hub }) {
  const lead = hub.live.helm?.lead();
  if (!lead) return { reachable: false };
  return lead === hub.ledger.name ? leadChoice(hub) : hub.peer.request(lead, "telemetry.consent", {}, 5000);
}

function armSend(hub, delay = 0) {
  const effectiveEnv = hub.live?.telemetryEnv ?? process.env;
  const endpoint = telemetryEndpointOf(hub);
  if (hub.closing || autoSuppressionReason(hub, { env: effectiveEnv, endpoint }) || !getConsent(hub).on) return;
  const row = hub.store.get("SELECT send_at,last_attempt_at FROM telemetry_pending ORDER BY day LIMIT 1");
  if (!row) return hub.at("telemetry send");
  const now = hub.now();
  const when = row.last_attempt_at > now ? now : Math.max(row.send_at, now + delay, (row.last_attempt_at ?? 0) + 60_000);
  hub.at("telemetry send", when, async () => {
    const answer = await deliverPendingReport(hub, {
      endpoint,
      env: effectiveEnv,
      transport: hub.live.sendTelemetry,
      allowHttpLocalhost: Boolean(hub.live.allowHttpLocalhost),
      leadConsent: hub.ledger ? checkLead : undefined
    });
    armSend(hub, answer.reason === "lead-unreachable" ? RETRY_WINDOW_MS : (answer.retryAfterMs ?? 0));
  });
}

export function freezePendingReport(hub, {
  day, now = hub.now(), version = pkg.version, system, manifest = loadTelemetryManifest(),
  env, randomMinute, endpoint, makers = MAKERS
} = {}) {
  const effectiveEnv = env ?? hub.live?.telemetryEnv ?? process.env;
  if (hardOptOutReason(hub, { env: effectiveEnv })) return null;
  const consentState = getConsent(hub), today = utcDayFromMs(now);
  day ??= today - 1;
  if (!consentState.on || consentState.at == null || day >= today || day < utcDayFromMs(consentState.at)) return null;
  if (defaultBlocked(hub, consentState, { env: effectiveEnv, endpoint, makers })) return null;
  flushTelemetry(hub, { env: effectiveEnv });
  const { store } = hub;
  const pending = () => store.get("SELECT * FROM telemetry_pending WHERE day=? AND generation=?", day, consentState.generation);
  const existing = pending();
  if (existing) return existing;
  if (store.value("SELECT 1 FROM telemetry_sent WHERE day=?", day)) return null;
  const rows = store.all("SELECT name,n FROM tally WHERE day=? AND n>0 ORDER BY name", day);
  if (!rows.length) return null;
  const countPairs = [], own = [], crash = [];
  // Tally keys already contain only the allowed shape, so bucket once after aggregation.
  for (const { name, n } of rows) {
    const shape = parseOwnKey(name), fault = parseCrashKey(name);
    if (shape) own.push({ ...shape, used: lowerStep(n) });
    else if (fault) crash.push({ ...fault, n: lowerStep(n) });
    else if (manifest.activeCounters.has(name)) countPairs.push([name, lowerStep(n)]);
  }
  countPairs.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const count = Object.fromEntries(countPairs.slice(0, 512).sort((a, b) => a[0].localeCompare(b[0])));
  own.sort((a, b) => b.used - a.used || a.board.localeCompare(b.board) || a.base.localeCompare(b.base) || a.fields.localeCompare(b.fields) || a.rules.localeCompare(b.rules));
  if (own.length > 128) own.length = 128;
  crash.sort((a, b) => b.n - a.n || a.site - b.site || a.code.localeCompare(b.code));
  if (crash.length > 128) crash.length = 128;
  crash.sort((a, b) => a.site - b.site || a.code.localeCompare(b.code));
  const people = store.value("SELECT count(*) FROM person WHERE state='open'");
  const sessions = store.get(`SELECT count(*) agents, count(DISTINCT machine) machines FROM session
    WHERE since<? AND (ended IS NULL OR ended>=?) AND held IS NOT 1
      AND NOT EXISTS (SELECT 1 FROM zone z WHERE isolated AND (z.id=session.zone OR session.zone GLOB z.id||'.*'))`,
    (day + 1) * DAY_MS, day * DAY_MS);
  const source = getOrRotateSource(hub, now).id;
  const payload = {
    v: manifest.v, source, day: formatUtcDay(day), version,
    system: system ?? (process.platform === "darwin" ? "macos" : process.platform) + "-" + process.arch,
    age: lowerStep(Math.max(0, Math.floor((now - ensureFirstStarted(hub)) / DAY_MS))),
    people: lowerStep(Math.max(1, people)), machines: lowerStep(Math.max(1, sessions.machines)),
    agents: lowerStep(sessions.agents), count, own, crash
  };
  const countKeysByAsc = Object.entries(count).sort((a, b) => a[1] - b[1] || b[0].localeCompare(a[0])).map(([k]) => k);
  while (Buffer.byteLength(JSON.stringify(payload), "utf8") > MAX_TELEMETRY_BYTES) {
    if (own.length) own.pop();
    else if (crash.length) crash.pop();
    else if (countKeysByAsc.length) delete count[countKeysByAsc.shift()];
    else break;
  }
  const check = validateTelemetryPayload(payload, { manifest, now, checkWindow: false });
  if (!check.ok) {
    hub.log?.(`telemetry freeze skipped for day ${formatUtcDay(day)}: ${check.error}`);
    return null;
  }
  const minute = Math.max(0, Math.min(1439, randomMinute ?? randomInt(1440)));
  const send = Math.max((day + 1) * DAY_MS + minute * 60_000, consentState.at + FIRST_SEND_DELAY_MS);
  hub.tx(() => store.run(`INSERT INTO telemetry_pending(day,generation,source,body,frozen_at,send_at)
    VALUES(?,?,?,?,?,?)`, day, consentState.generation, source, check.bytes, now, send));
  return pending();
}

export function telemetryShow(hub, caller = { owner: true }, { env, endpoint, makers = MAKERS } = {}) {
  if (!resolveScope(hub, caller).admin) throw Object.assign(Error("telemetry show needs the right admin"), { code: "right" });
  const effectiveEnv = env ?? hub.live?.telemetryEnv ?? process.env;
  const dnt = caller.doNotTrack === true || isDoNotTrack(effectiveEnv);
  const envOff = caller.telemetryOff === true || isTelemetryEnvOff(effectiveEnv);
  if (isMemberDevice(hub)) {
    return {
      ...DEFAULT_CONSENT, on: false, first: null, off: "member",
      doNotTrack: dnt, envOff, reason: "member", next: null, nextBytes: null, sent: []
    };
  }
  const consentState = getConsent(hub);
  const hard = dnt ? "do-not-track" : envOff ? "env-off" : hardOptOutReason(hub, { env: effectiveEnv });
  const auto = autoSuppressionReason(hub, { env: effectiveEnv, endpoint, makers });
  const on = Boolean(consentState.on && !hard && !(consentState.by === "default" && auto));
  const reason = on ? null
    : hard ?? (hasExplicitDecision(consentState) ? "off" : auto ?? "pending-notice");
  const off = on ? null : (OFF_CODE[reason] ?? null);
  const first = on && consentState.at != null ? consentState.at + FIRST_SEND_DELAY_MS : null;
  const nextBytes = on ? hub.store.value(
    "SELECT body FROM telemetry_pending WHERE generation=? ORDER BY day LIMIT 1", consentState.generation) ?? null : null;
  const sent = hub.store.all("SELECT day,at,status,bytes FROM telemetry_sent ORDER BY day DESC LIMIT 30")
    .map(row => ({ ...row, day: formatUtcDay(row.day) }));
  return {
    ...consentState,
    on,
    first,
    off,
    doNotTrack: dnt,
    envOff,
    reason,
    next: nextBytes && JSON.parse(nextBytes),
    nextBytes,
    sent
  };
}

async function post(endpoint, bytes, { allowHttpLocalhost }) {
  const url = new URL(endpoint);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(allowHttpLocalhost && local && url.protocol === "http:")) {
    throw Object.assign(Error("telemetry destination must use HTTPS"), { code: "right" });
  }
  const response = await fetch(url, {
    method: "POST", body: bytes, credentials: "omit", redirect: "manual",
    headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(10_000)
  });
  await response.body?.cancel();
  const rawRetry = response.headers?.get?.("retry-after");
  let retryAfterMs = 0;
  if (rawRetry) {
    const secs = Number(rawRetry);
    if (Number.isFinite(secs) && secs >= 0) retryAfterMs = Math.min(RETRY_WINDOW_MS, Math.round(secs * 1000));
    else {
      const ms = Date.parse(rawRetry);
      if (Number.isFinite(ms)) retryAfterMs = Math.max(0, Math.min(RETRY_WINDOW_MS, ms - Date.now()));
    }
  }
  return { status: response.status, retryAfterMs };
}

export async function deliverPendingReport(hub, {
  endpoint, now = hub.now(), env, leadConsent, transport = post,
  allowHttpLocalhost = false, respectSchedule = true
} = {}) {
  const skip = reason => ({ sent: false, reason });
  const effectiveEnv = env ?? hub.live?.telemetryEnv ?? process.env;
  if (hardOptOutReason(hub, { env: effectiveEnv }) || isDemoEnv(hub, effectiveEnv) || isCiEnv(effectiveEnv) || isTestEnv(effectiveEnv)) {
    return skip("suppressed");
  }
  if (!endpoint) return skip("no-endpoint");
  const { store } = hub;
  const row = store.get("SELECT * FROM telemetry_pending ORDER BY day LIMIT 1");
  if (!row) return skip("none");
  const { day, generation, source } = row;
  const discard = () => {
    const result = store.run("DELETE FROM telemetry_pending WHERE day=? AND generation=?", day, generation);
    if (result.changes) store.run("DELETE FROM tally WHERE day=?", day);
    return result;
  };
  if (leadConsent) {
    let lead;
    try { lead = await leadConsent({ generation, hub }); }
    catch { return skip("lead-unreachable"); }
    if (!lead || lead.reachable === false) return skip("lead-unreachable");
    if (!lead.on || lead.generation !== generation) {
      hub.tx(discard);
      return skip("revoked");
    }
  } else if (hub.ledger && hub.live.helm?.lead() !== hub.ledger.id) return skip("lead-unreachable");
  const consentState = getConsent(hub);
  if (!consentState.on || consentState.generation !== generation || hardOptOutReason(hub, { env: effectiveEnv })) {
    return skip("revoked");
  }
  if (row.attempts >= MAX_SEND_ATTEMPTS || row.first_attempt_at != null &&
      (now < row.last_attempt_at || now - row.first_attempt_at > RETRY_WINDOW_MS)) {
    hub.tx(discard);
    return skip("expired");
  }
  if (now < consentState.at + FIRST_SEND_DELAY_MS) return skip("before-24h");
  if (respectSchedule && now < row.send_at) return skip("scheduled-later");
  const bytes = Buffer.from(row.body);
  if (bytes.length > MAX_TELEMETRY_BYTES) {
    hub.tx(discard);
    return skip("too-large");
  }
  const checked = validateTelemetryPayload(bytes, { now, checkWindow: false });
  if (!checked.ok || checked.dayInt !== day || checked.payload.source !== source) {
    hub.tx(discard);
    return skip("invalid");
  }
  const claimed = hub.tx(() => store.run(`UPDATE telemetry_pending SET attempts=attempts+1,
    first_attempt_at=coalesce(first_attempt_at,?),last_attempt_at=? WHERE day=? AND generation=? AND attempts=?`,
    now, now, day, generation, row.attempts));
  if (!claimed.changes) return skip("superseded");
  const attempt = row.attempts + 1;
  let status, retryAfterMs = 0;
  try {
    const reply = await transport(endpoint, bytes, { day, source, attempt, allowHttpLocalhost });
    status = reply.status;
    retryAfterMs = Number.isFinite(reply.retryAfterMs) && reply.retryAfterMs > 0 ? Math.min(RETRY_WINDOW_MS, reply.retryAfterMs) : 0;
  } catch (error) {
    if (error.code === "right") throw error;
    status = 0;
  }
  const sent = status === 204;
  const retryableClient = status === 429 || status === 408;
  const reason = status >= 300 && status < 500 && !retryableClient ? "rejected" : attempt >= MAX_SEND_ATTEMPTS ? "exhausted" : "retry";
  const label = formatUtcDay(day);
  if (sent || reason !== "retry") hub.tx(() => {
    if (!discard().changes) return;
    store.run("INSERT INTO telemetry_sent(day,at,status,bytes) VALUES(?,?,?,?)", day, now, status, bytes.length);
    if (sent) hub.emit("telemetry.sent", { ref: "telemetry", by: "hub", at: now, level: 0, data: { day: label } });
  });
  else if (retryAfterMs > 0) hub.tx(() => {
    store.run("UPDATE telemetry_pending SET send_at=max(send_at,?) WHERE day=? AND generation=?", now + retryAfterMs, day, generation);
  });
  return sent ? { sent, status, day: label, bytes: bytes.length, attempt } : { sent, status, reason, attempt, ...(retryAfterMs > 0 && { retryAfterMs }) };
}

export const telemetryModule = {
  name: "telemetry", skill: "swarm-script",
  routes: {
    "POST /telemetry": {
      raw: true, gate: "collect", maximum: MAX_TELEMETRY_BYTES,
      run(hub, _headers, rawBody, remoteAddress) {
        const receiver = hub.live.telemetryReceiver ??= new TelemetryReceiver(hub.store);
        const { status, error } = receiver.accept({ collect: true, rawBody, remoteAddress, now: hub.now(), ...collectorDiskState(hub) });
        return { status, body: { error } };
      }
    },
    "POST /api/telemetry/notice": {
      right: "own",
      run(hub, args) {
        return showTelemetryNotice(hub, {
          surface: args?.surface ?? "terminal",
          lang: args?.lang,
          env: args?.env
        });
      }
    }
  },
  sql: TELEMETRY_SQL,
  tables: {
    tally: { key: "day", sees: "0" },
    telemetry_local: { key: "key", sees: "0" },
    telemetry_meta: { writer: "group", key: "key", sees: "key='consent' AND (SELECT admin_all FROM meta)" },
    telemetry_pending: { key: "day", sees: "(SELECT admin_all FROM meta)" },
    telemetry_sent: { key: "day", sees: "(SELECT admin_all FROM meta)" }
  },
  events: {
    "telemetry.on": { keep: "ever", data: "day:text" },
    "telemetry.off": { keep: "ever", data: "day:text" },
    "telemetry.sent": { keep: "year", data: "day:text" }
  },
  count: countTelemetry,
  recordOwnTypeUse,
  recordCrash,
  recordCrashReport,
  recordError,
  recordUpdateOutcomes,
  recordNotice: recordTelemetryNotice,
  showNotice: showTelemetryNotice,
  ensurePageNotice,
  flush: flushTelemetry,
  freeze: freezePendingReport,
  deliver: deliverPendingReport,
  join(hub) {
    hub.peer?.handle("telemetry.consent", (_args, from) => {
      if (!hub.live.helm.copies().includes(from)) return { reachable: false };
      return leadChoice(hub);
    });
    hub.peer?.handle("telemetry.notice", (args, from) => {
      if (!hub.live.helm.copies().includes(from)) return { shown: false, reason: "lead-unreachable" };
      return showTelemetryNotice(hub, { surface: args?.surface ?? "terminal", lang: args?.lang, at: args?.at });
    });
  },
  on: {
    "telemetry.on": { at: () => "each", run: hub => {
      resetReports(hub, getConsent(hub).generation);
      try { hub.modules?.human?.settle?.(hub, "telemetry/notice", "Telemetry was enabled."); } catch {}
    } },
    "telemetry.off": { at: () => "each", run: hub => {
      resetReports(hub, getConsent(hub).generation);
      try { hub.modules?.human?.settle?.(hub, "telemetry/notice", "Telemetry was turned off."); } catch {}
    } },
    "notice.settled": { at: () => "each", run: (hub, event) => {
      if (event.data?.how !== "seen" || !event.ref?.startsWith("notice/")) return;
      const id = Number(event.ref.slice(7));
      const n = Number.isInteger(id) ? hub.tables.notice?.get(id) : null;
      if (!n || n.type !== "telemetry") return;
      const at = n.seen ?? event.at ?? hub.now();
      if (hub.ledger) {
        if (hub.live.helm?.lead() !== hub.ledger.name) return;
        hub.after(() => { void showTelemetryNotice(hub, { surface: "page", at }); });
      } else {
        recordTelemetryNotice(hub, { surface: "page", at });
      }
    } }
  },
  start(hub) {
    ensureFirstStarted(hub);
    migrateLegacyDecline(hub);
    const consentState = getConsent(hub);
    if (consentState.generation && metaGet(hub.store, "generation") !== consentState.generation)
      hub.tx(() => resetReports(hub, consentState.generation));
    raiseTelemetryReadNotice(hub);
    recordUpdateOutcomes(hub);
    armFreeze(hub);
    armSend(hub);
  },
  stop(hub) {
    flushTelemetry(hub);
    hub.later("telemetry flush");
    hub.at("telemetry freeze");
    hub.at("telemetry send");
  },
  verbs: {
    "telemetry.on": { at: "lead",
      right: "admin", place: "*",
      say: "enables daily anonymous telemetry for the swarm; requires personal proof",
      args: "",
      eg: ["swarm telemetry on"],
      run(hub, _args, caller) { return telemetryOn(hub, caller); }
    },
    "telemetry.off": { at: "lead",
      right: "admin", place: "*",
      say: "turns off daily telemetry and discards pending sends and unsent counts",
      args: "",
      eg: ["swarm telemetry off"],
      run(hub, _args, caller) { return telemetryOff(hub, caller); }
    }
  },
  reads: {
    telemetry: {
      command: "telemetry.show",
      right: "admin", place: "*",
      say: "shows telemetry status, exact frozen next report if any, and recent outcomes",
      args: "",
      eg: ["swarm telemetry show"],
      words(t, lang) {
        const zh = lang === "zh";
        const reasonWords = {
          "do-not-track": zh ? "已关闭（受 DO_NOT_TRACK=1 限制）" : "off (DO_NOT_TRACK=1)",
          "env-off": zh ? "已关闭（受 SWARM_TELEMETRY=0 限制）" : "off (SWARM_TELEMETRY=0)",
          demo: zh ? "已关闭（演示模式）" : "off (demo)",
          ci: zh ? "已关闭（CI 环境）" : "off (CI)",
          trial: zh ? "已关闭（试运行）" : "off (trial)",
          test: zh ? "已关闭（测试环境）" : "off (test)",
          "self-built": zh ? "已关闭（自行构建版本）" : "off (self-built copy)",
          member: zh ? "已关闭（成员设备，由服务器管理员决定）" : "off (member device; controlled by the server)",
          "pending-notice": zh ? "已关闭（尚未显示首次告知）" : "off (waiting for first notice)"
        };
        const state = t.on
          ? (t.by === "default"
            ? (zh ? "已开启（默认；随时关闭：swarm telemetry off）" : "on (default; turn off: swarm telemetry off)")
            : (zh ? "已开启" : "on"))
          : (reasonWords[t.reason] ?? (t.doNotTrack ? reasonWords["do-not-track"] : t.envOff ? reasonWords["env-off"] : (zh ? "已关闭" : "off")));
        const lines = [(zh ? "遥测状态：" : "Telemetry: ") + state];
        if (t.next) {
          lines.push(zh
            ? `待发送日报：${t.next.day}（${t.nextBytes?.length ?? 0} 字节）`
            : `Next report: ${t.next.day} (${t.nextBytes?.length ?? 0} bytes)`);
          if (t.nextBytes) lines.push(t.nextBytes);
        } else {
          lines.push(zh ? "暂无待发送日报。" : "No pending report.");
        }
        if (t.sent?.length) {
          const last = t.sent[0];
          lines.push(zh
            ? `最近记录：${t.sent.length} 次，最近一次 ${last.day}（HTTP ${last.status}）`
            : `Recent sends: ${t.sent.length}, latest ${last.day} (HTTP ${last.status})`);
        }
        return lines.join("\n");
      },
      run(hub, _args, caller) { return telemetryShow(hub, caller); }
    }
  }
};
