import crypto from "node:crypto";
import REGISTRY from "./report-registry.json" with { type: "json" };

export const REPORT_REGISTRY = Object.freeze(REGISTRY);
const SHIPPED_FILES = new Set(REGISTRY.files);
const longestPath = Math.max(...REGISTRY.files.map(file => file.length));
const REGISTERED_STEPS = new Set(REGISTRY.steps);
const ERROR_NAMES = new Set(REGISTRY.errorNames);
const ERROR_CODES = new Set(REGISTRY.errorCodes);
const ERROR_TEMPLATES = new Set(REGISTRY.errorTemplates);
const SYSTEMS = new Set(REGISTRY.systems);
const ENDS = new Set(REGISTRY.ends);
const HOWS = new Set(REGISTRY.hows);
const DB_CHECKS = new Set(REGISTRY.dbChecks);
const HANDLE_KINDS = new Set(REGISTRY.handleKinds);
const SETTINGS = new Set(REGISTRY.settings);

const REPORT_MAX_BYTES = 256 * 1024;

const outside = { outside: true, formatted: "<outside>" };
const lines = stack => Array.isArray(stack) ? stack : typeof stack === "string" ? stack.split("\n") : [];

function shippedPath(raw) {
  let file;
  try { file = decodeURIComponent(raw.replace(/^file:\/\//, "")).replaceAll("\\", "/"); }
  catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
  if (file.length > longestPath) file = file.slice(-longestPath - 1);
  for (let suffix = file; suffix; suffix = suffix.slice(suffix.indexOf("/") + 1)) {
    if (SHIPPED_FILES.has(suffix)) return suffix;
    if (!suffix.includes("/")) break;
  }
}

export function parseFrame(raw) {
  if (typeof raw !== "string") return null;
  const line = raw.trim();
  if (line === "<outside>") return outside;
  const compact = /^([A-Za-z0-9_./-]+):(\d+)(?:\s+([A-Za-z_$][A-Za-z0-9_$.#-]*))?$/.exec(line);
  const named = !compact && /^at\s+(?:async\s+)?([^\s(]+)\s+\((.+?):(\d+)(?::\d+)?\)$/.exec(line);
  const where = compact || (named ? named.slice(1) : /^at\s+(?:async\s+)?(.+?):(\d+)(?::\d+)?$/.exec(line));
  if (!where) return null;
  const file = shippedPath(where[1]), n = Number(where[2]);
  if (!file || !Number.isSafeInteger(n)) return outside;
  const label = compact ? compact[3] : named ? named[1].split(".").at(-1) : null;
  const fn = label && /^[A-Za-z_$][A-Za-z0-9_$.#-]{0,63}$/.test(label) ? label : "anonymous";
  return { outside: false, file, line: n, fn, site: file + "#" + fn, formatted: file + ":" + n + " " + fn };
}

function* frames(stack) {
  for (const line of lines(stack)) {
    const frame = parseFrame(line);
    if (frame) yield frame;
  }
}

export function sanitizeStack(stack, max = 20) {
  const out = [];
  for (const frame of frames(stack)) {
    if (out.length === max) break;
    if (!frame.outside || out.at(-1) !== "<outside>") out.push(frame.formatted);
  }
  return out;
}

export const extractSite = stack => frames(stack).find(f => !f.outside) ?? null;

export function reportSignature(errorName, errorCode, stack) {
  const name = ERROR_NAMES.has(errorName) ? errorName : "UnknownError";
  const code = ERROR_CODES.has(errorCode) ? errorCode : "";
  const sites = frames(stack).filter(f => !f.outside).take(3).map(f => f.site);
  return crypto.hash("sha256", JSON.stringify([name, code, ...sites]), "hex").slice(0, 12);
}

const TEMPLATE_RULES = [
  [/Cannot read properties of (?:undefined|null)|Cannot set properties of (?:undefined|null)/i, "property.unavailable"],
  [/is not a function/i, "not.function"],
  [/is not iterable/i, "not.iterable"],
  [/Unexpected token|is not valid JSON|JSON/i, "json.invalid"],
  [/SQLITE_BUSY|SQLITE_LOCKED|database is locked/i, "database.busy"],
  [/SQLITE_CORRUPT|database disk image is malformed/i, "database.corrupt"],
  [/SQLITE_CONSTRAINT|constraint failed/i, "database.constraint"],
  [/SQLITE_/i, "database.error"],
  [/ENOSPC|no space left on device|SQLITE_FULL/i, "disk.full"],
  [/ENOENT|no such file/i, "file.missing"],
  [/EACCES|EPERM|permission denied/i, "permission.denied"],
  [/EADDRINUSE|address already in use/i, "port.in.use"],
  [/EMFILE|ENFILE|too many open files/i, "too.many.files"],
  [/ECONNREFUSED|connection refused/i, "connection.refused"],
  [/ECONNRESET|socket hang up/i, "connection.reset"],
  [/ETIMEDOUT|timed? ?out|AbortError/i, "timeout"],
  [/heap out of memory|ENOMEM|out of memory/i, "out.of.memory"],
  [/ERR_ASSERTION|AssertionError/i, "assertion.failed"],
  [/ERR_INVALID_ARG/i, "invalid.argument"]
];

export function classifyErrorTemplate(error) {
  if (!error) return "unknown";
  if (ERROR_TEMPLATES.has(error.template)) return error.template;
  const probe = [error.name, error.code, error.message].filter(Boolean).join(" ");
  return TEMPLATE_RULES.find(([pattern]) => pattern.test(probe))?.[1] ?? "unknown";
}

export function twoSigDigits(n) {
  if (!Number.isFinite(n) || n <= 0) return 0;
  const rounded = Math.round(n);
  const step = 10 ** Math.max(0, Math.floor(Math.log10(rounded)) - 1);
  return Math.round(rounded / step) * step;
}

export const floorPow2 = n => Number.isFinite(n) && n >= 1 ? 2 ** Math.floor(Math.log2(Math.floor(n))) : 0;
export const isRegisteredStep = step => REGISTERED_STEPS.has(step);
const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const matches = pattern => value => typeof value === "string" && pattern.test(value);
const day = value => matches(/^\d{4}-\d{2}-\d{2}$/)(value) && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString().startsWith(value);
const after = item => typeof item === "string" && item.length <= 48 && (
  item.startsWith("update ") && semver.test(item.slice(7)) || item.startsWith("setting ") && SETTINGS.has(item.slice(8)));
const isObject = value => !!value && typeof value === "object" && !Array.isArray(value);
const list = (n, test) => value => Array.isArray(value) && value.length <= n && value.every(test);
const count = (max = 1_000_000) => n => Number.isInteger(n) && n >= 0 && n <= max && twoSigDigits(n) === n;
const sizeKeys = ["agents", "tasks", "hubs", "members"];
const size = n => Number.isInteger(n) && n >= 0 && n <= 2 ** 24 && n === floorPow2(n);
const numbers = (source, keys, round) => Object.fromEntries(keys.map(k => [k, round(Number(source[k] ?? 0))]));

export function buildReport(input = {}) {
  if (input.private || input.isolated || /^(private|isolated)(:|$)/.test(input.scope))
    throw Error("cannot build a crash report from private or isolated scope");
  const source = input.error ?? {}, stack = sanitizeStack(input.stack ?? source.stack);
  const error = { name: ERROR_NAMES.has(source.name) ? source.name : "UnknownError",
    code: ERROR_CODES.has(source.code) ? source.code : null, template: classifyErrorTemplate(source) };
  const system = (input.system ?? process.platform + "-" + process.arch).replace(/^darwin-/, "macos-");
  const report = {
    v: 1, id: input.id ?? crypto.randomBytes(16).toString("hex"), sign: reportSignature(error.name, error.code, stack),
    day: input.day ?? new Date(input.at ?? Date.now()).toISOString().slice(0, 10),
    version: String(input.version ?? "0.1.0"), system, node: String(input.node ?? process.versions.node).replace(/^v/, ""),
    end: ENDS.has(input.end) ? input.end : "error", error, stack,
    step: isRegisteredStep(input.step) ? input.step : null,
    steps: Array.isArray(input.steps) ? input.steps.filter(isRegisteredStep).slice(-32) : [],
    times: twoSigDigits(Math.max(1, Number(input.times ?? 1))), ...numbers(input, ["hours", "up"], twoSigDigits)
  };
  if (isObject(input.memory)) report.memory = numbers(input.memory, ["rss", "heap"], twoSigDigits);
  if (isObject(input.handles)) {
    const keys = Object.keys(input.handles).filter(k => HANDLE_KINDS.has(k)
      && Number.isFinite(input.handles[k]) && input.handles[k] >= 0);
    if (keys.length) report.handles = numbers(input.handles, keys, twoSigDigits);
  }
  if (isObject(input.database)) {
    const { megabytes, check, lost } = input.database;
    report.database = { megabytes: twoSigDigits(Number(megabytes)), check: DB_CHECKS.has(check) ? check : "unknown", lost: !!lost };
  }
  if (isObject(input.size) && !input.sizeMixedPrivate) report.size = numbers(input.size, sizeKeys, floorPow2);
  report.after = Array.isArray(input.after) ? input.after.filter(after).slice(0, 16) : [];
  if (input.how != null) report.how = input.how;
  const check = validateReport(report);
  if (!check.ok) throw Error("invalid report: " + check.errors.join("; "));
  return report;
}

const top = {
  v: v => v === 1, id: matches(/^[0-9a-f]{32}$/), sign: matches(/^[0-9a-f]{12}$/), day,
  version: v => matches(semver)(v) && v.length <= 32, system: v => SYSTEMS.has(v), node: matches(/^\d+\.\d+\.\d+$/),
  end: v => ENDS.has(v), error: isObject, stack: list(20, line => parseFrame(line)?.formatted === line),
  step: v => v === null || isRegisteredStep(v), steps: list(32, isRegisteredStep),
  times: v => v >= 1 && count()(v), hours: count(100000), up: count(100000),
  after: list(16, after), how: v => v === undefined || HOWS.has(v)
};
const nested = {
  error: { name: v => ERROR_NAMES.has(v), code: v => v === null || ERROR_CODES.has(v), template: v => ERROR_TEMPLATES.has(v) },
  memory: { rss: count(), heap: count() },
  database: { megabytes: count(10000000), check: v => DB_CHECKS.has(v), lost: v => typeof v === "boolean" },
  size: Object.fromEntries(sizeKeys.map(k => [k, size]))
};

export function validateReport(payload) {
  if (!isObject(payload)) return { ok: false, errors: ["payload must be a JSON object"] };
  if (Buffer.byteLength(JSON.stringify(payload)) > REPORT_MAX_BYTES)
    return { ok: false, errors: [`payload exceeds ${REPORT_MAX_BYTES} bytes`] };
  const errors = [];
  const check = (obj, fields, prefix = "") => {
    for (const key of Object.keys(obj)) {
      if (!Object.hasOwn(fields, key) && (prefix || !Object.hasOwn(nested, key) && key !== "handles"))
        errors.push("unknown field: " + prefix + key);
    }
    for (const [key, valid] of Object.entries(fields)) if (!valid(obj[key])) errors.push("invalid " + prefix + key);
  };
  check(payload, top);
  for (const [key, fields] of Object.entries(nested)) {
    if (payload[key] === undefined) continue;
    if (!isObject(payload[key])) errors.push("invalid " + key);
    else check(payload[key], fields, key + ".");
  }
  if (payload.handles !== undefined && (!isObject(payload.handles) ||
      Object.entries(payload.handles).some(([key, n]) => !HANDLE_KINDS.has(key) || !count()(n)))) errors.push("invalid handles");
  if (!errors.length && payload.sign !== reportSignature(payload.error.name, payload.error.code, payload.stack))
    errors.push("sign does not match canonical error and frames");
  return errors.length ? { ok: false, errors } : { ok: true, report: payload };
}
