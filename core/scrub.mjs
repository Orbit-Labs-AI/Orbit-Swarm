import { StringDecoder } from "node:string_decoder";
export {
  buildReport, classifyErrorTemplate, extractSite, floorPow2, isRegisteredStep, parseFrame,
  reportSignature, REPORT_REGISTRY, sanitizeStack, twoSigDigits, validateReport
} from "./report.mjs";

const PATTERNS = [
  {
    kind: "private-key",
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    replace: () => "<secret private-key>"
  },
  {
    kind: "aws-key",
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replace: () => "<secret aws-key>"
  },
  {
    kind: "api-key",
    re: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    replace: () => "<secret api-key>"
  },
  {
    kind: "token",
    re: /\b(?:sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[0-9A-Za-z-]{10,}|npm_[A-Za-z0-9]{12,}|pypi-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{12,}|(?:rk|pk)_live_[A-Za-z0-9]{12,})\b/g,
    replace: () => "<secret token>"
  },
  {
    kind: "jwt",
    re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: () => "<secret jwt>"
  },
  {
    kind: "url-password",
    re: /((?:https?|wss?|postgres(?:ql)?|mysql|redis|amqp|mongodb(?:\+srv)?):\/\/[^/\s:@]+:)(?!<secret\b)([^@\s/]+)(@)/gi,
    replace: (_m, pre, _secret, at) => pre + "<secret password>" + at
  },
  {
    kind: "bearer",
    re: /(\b(?:(?:proxy-)?authorization["']?\s*[:=]\s*["']?)?(?:bearer|basic)\s+)(?!<secret\b)([A-Za-z0-9._~+\/=-]{8,})/gi,
    replace: (_m, pre) => pre + "<secret token>"
  },
  {
    kind: "query-secret",
    re: /([?&](?:api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|token|secret|password|passwd|sig|signature|auth)=)(?!<secret\b)([^&\s#"'<>]{6,})/gi,
    replace: (_m, pre) => pre + "<secret>"
  },
  {
    kind: "field-secret",
    re: /((?:(?:\b(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|auth[-_ ]?token|client[-_ ]?secret|private[-_ ]?key|secret[-_ ]?key|session[-_ ]?token|x-api-key|set-cookie|cookie|authorization|password|passwd|secret|token))|(?:密钥|私钥|访问令牌|口令|密码))["']?\s*[:：=]\s*["']?)(?!<secret\b)([^\s"',;}\]\)\u3002\uff0c\uff1b\uff1a\uff01\uff1f]+)/gi,
    skip: (m) => (/^token["']?\s*[:：=]\s*["']?$/i.test(m[1]) && /^\d[\d,_]*$/.test(m[2])) || (/^[a-z]+:$/i.test(m[1]) && m[2].startsWith("/")),
    replace: (m, pre, val) => ((/^token["']?\s*[:：=]\s*["']?$/i.test(pre) && /^\d[\d,_]*$/.test(val)) || (/^[a-z]+:$/i.test(pre) && val.startsWith("/")) ? m : pre + "<secret>")
  }
];

const SENSITIVE_KEY = /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|client[-_]?secret|private[-_]?key|secret[-_]?key|session[-_]?token|x-api-key|set-cookie|cookie|authorization|proxy-authorization|password|passwd|secret|token|credentials?)$/i;

const isWrapChar = ch => ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";
const isPercentWrap = s => /^(?:0[9aAdD]|20|0[bBcC])$/.test(s);
function skipWrappedText(text, i, limit) {
  const start = i;
  while (i < text.length && i - start < limit) {
    const ch = text[i];
    if (isWrapChar(ch)) { i++; continue; }
    if (ch === "\\") {
      let k = i;
      while (text[k] === "\\") k++;
      const c = text[k];
      if (c === "n" || c === "r" || c === "t" || c === "f" || c === "b") { i = k + 1; continue; }
      if (c === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(k + 1, k + 5))) {
        const code = parseInt(text.slice(k + 1, k + 5), 16);
        if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) { i = k + 5; continue; }
      }
    }
    if (ch === "%" && isPercentWrap(text.slice(i + 1, i + 3))) { i += 3; continue; }
    break;
  }
  return i > start ? i : start;
}
function matchWrappedText(text, start, needle, maxExtra) {
  if (text[start] !== needle[0]) return 0;
  let i = start + 1, j = 1, extra = 0;
  while (j < needle.length) {
    if (i >= text.length) return 0;
    if (text[i] === needle[j]) { i++; j++; continue; }
    const skipped = skipWrappedText(text, i, maxExtra - extra);
    if (skipped === i) return 0;
    extra += skipped - i;
    i = skipped;
    if (i >= text.length || text[i] !== needle[j]) return 0;
    i++;
    j++;
  }
  return i - start;
}
const wrapExtra = needle => Math.min(16384, Math.max(512, needle.length * 2));
function findKnownIn(text, needle, from) {
  let best = null;
  const exact = text.indexOf(needle, from);
  if (exact >= 0) best = { index: exact, length: needle.length };
  if (needle.length < 8) return best;
  const maxExtra = wrapExtra(needle);
  let pos = from;
  while (pos < text.length) {
    const idx = text.indexOf(needle[0], pos);
    if (idx < 0 || best && idx > best.index) break;
    if (text.length - idx < needle.length) break;
    const len = matchWrappedText(text, idx, needle, maxExtra);
    if (len > 0 && (!best || idx < best.index || len > best.length)) best = { index: idx, length: len };
    pos = idx + 1;
  }
  return best;
}
function replaceKnownIn(text, needle, replacement) {
  let out = "", at = 0;
  for (;;) {
    const found = findKnownIn(text, needle, at);
    if (!found) return out + text.slice(at);
    out += text.slice(at, found.index) + replacement;
    at = found.index + found.length;
    if (at >= text.length) return out + text.slice(at);
  }
}

const known = new Map();
let cache;
const labelOf = name => String(name ?? "").trim().replace(/[^A-Za-z0-9_.-]+/g, "_")
  .replace(/^_+|_+$/g, "").slice(0, 48) || "VALUE";
const entries = () => cache ??= [...known].map(([secret, owners]) => [secret, [...owners].at(-1).label])
  .sort(([a], [b]) => b.length - a.length);

export function mask(text) {
  if (text == null) return text;
  let out = String(text);
  for (const [secret, label] of entries()) {
    if (out.length < secret.length) continue;
    if (secret.length >= 8) out = replaceKnownIn(out, secret, `<secret ${label}>`);
    else if (out.includes(secret)) out = out.replaceAll(secret, `<secret ${label}>`);
  }
  for (const { re, replace } of PATTERNS) out = out.replace(re, replace);
  return out;
}

function release(matches) {
  for (const [secret, owners] of known) {
    for (const owner of owners) if (matches(owner)) owners.delete(owner);
    if (!owners.size) known.delete(secret);
  }
  cache = null;
}

mask.also = (name, value) => {
  if (typeof value !== "string" || value.length < 4) return () => {};
  const owner = { label: labelOf(name) };
  const forms = new Set([value]);
  if (value.length >= 6) {
    const bytes = Buffer.from(value), hex = bytes.toString("hex"), b64 = bytes.toString("base64"), b64url = bytes.toString("base64url");
    const encoded = form => [encodeURIComponent(form), encodeURIComponent(form).replace(/%[A-F0-9]{2}/g, part => part.toLowerCase())];
    for (const form of [
      encodeURIComponent(value.toWellFormed()),
      JSON.stringify(value).slice(1, -1),
      b64, b64url, hex, hex.toUpperCase(), ...encoded(b64), ...encoded(b64url)
    ]) forms.add(form);
  }
  for (const form of forms) known.set(form, (known.get(form) ?? new Set()).add(owner));
  cache = null;
  return () => release(item => item === owner);
};
mask.forget = name => release(item => item.label === labelOf(name));
mask.clear = () => { known.clear(); cache = null; };

mask.find = text => {
  if (typeof text !== "string" || !text) return [];
  const hits = [], covered = new Uint8Array(text.length);
  const add = (index, length, kind, name) => {
    if (covered.subarray(index, index + length).includes(1)) return;
    covered.fill(1, index, index + length);
    hits.push({ kind, ...name && { name }, index, length });
  };
  for (const [secret, name] of entries()) {
    if (secret.length < 8) {
      for (let i = text.indexOf(secret); i >= 0; i = text.indexOf(secret, i + secret.length)) add(i, secret.length, "known", name);
      continue;
    }
    for (let pos = 0; pos <= text.length - secret.length;) {
      const found = findKnownIn(text, secret, pos);
      if (!found) break;
      add(found.index, found.length, "known", name);
      pos = found.index + Math.max(1, found.length);
    }
  }
  for (const { kind, re, skip } of PATTERNS)
    for (const m of text.matchAll(re)) if (!skip?.(m)) add(m.index, m[0].length, kind);
  let i = 0, line = 1, start = 0;
  for (const hit of hits.sort((a, b) => a.index - b.index)) {
    for (; i < hit.index; i++) if (text[i] === "\n") { line++; start = i + 1; }
    hit.line = line;
    hit.column = hit.index - start + 1;
  }
  return hits;
};

mask.deep = function deep(value, seen = new WeakSet()) {
  if (typeof value === "string") return mask(value);
  if (value == null || typeof value !== "object") return value;
  if (seen.has(value)) return "<circular>";
  seen.add(value);
  if (value instanceof Error)
    return { name: mask(value.name), code: mask(value.code), message: mask(value.message), stack: mask(value.stack) };
  if (Array.isArray(value)) return value.map(x => deep(x, seen));
  return Object.fromEntries(Object.entries(value).map(([k, v]) =>
    [k, SENSITIVE_KEY.test(k) && ["number", "string"].includes(typeof v) ? "<secret>" : deep(v, seen)]));
};

const prefix = /(?:bearer|basic|authorization|password|passwd|secret|token|cookie|key)[:=]?\s*$/i;
const endPem = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;
mask.stream = ({ holdback = 256, pemMax = 16384 } = {}) => {
  const decoder = new StringDecoder("utf8");
  let buffer = "", discard;
  return {
    push(chunk) {
      if (chunk == null) return "";
      buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
      if (discard) {
        const end = discard.exec(buffer);
        if (!end) { buffer = discard === endPem ? buffer.slice(-96) : ""; return ""; }
        buffer = buffer.slice(end.index + end[0].length);
        discard = null;
      }
      const keep = Math.max(holdback, 64, (entries()[0]?.[0].length ?? 0) + 16);
      if (buffer.length < keep * 2) return "";
      const limit = buffer.length - keep;
      let cut = limit;
      while (cut > 0 && (!/\s/.test(buffer[cut-1]) || prefix.test(buffer.slice(Math.max(0, cut - 40), cut)))) cut--;
      if (!cut) cut = limit;
      const crossing = mask.find(buffer).find(hit => hit.index < cut && hit.index + hit.length > cut);
      if (crossing) {
        cut = crossing.index;
        if (!cut) {
          if (crossing.length < buffer.length || crossing.kind === "known") cut = crossing.length;
          else if (buffer.length < pemMax) return "";
          else {
            // Once a long value is redacted, suppress all later chunks up to its actual terminator.
            const pem = crossing.kind === "private-key";
            discard = pem ? endPem.test(buffer) ? null : endPem : /(?=[\s"',;])/;
            const out = mask(buffer);
            buffer = discard === endPem ? buffer.slice(-96) : "";
            return out;
          }
        }
      }
      const out = mask(buffer.slice(0, cut));
      buffer = buffer.slice(cut);
      return out;
    },
    flush() {
      const out = discard ? "" : mask(buffer + decoder.end());
      buffer = "";
      discard = null;
      return out;
    }
  };
};

export function boundEvidence(text, { head = 16 * 1024, tail = 48 * 1024 } = {}) {
  if (text == null) return { text: null, truncated: false, bytes: 0, originalBytes: 0, masked: null };
  const masked = mask(text), originalBytes = Buffer.byteLength(masked), limit = head + tail;
  if (originalBytes <= limit) return { text: masked, truncated: false, bytes: originalBytes, originalBytes, masked };
  const bytes = Buffer.from(masked), separator = "\n… (truncated) …\n";
  let end = head;
  while (end && (bytes[end] & 0xc0) === 0x80) end--;
  let begin = bytes.length - Math.max(0, limit - end - Buffer.byteLength(separator));
  while ((bytes[begin] & 0xc0) === 0x80) begin++;
  const out = bytes.toString("utf8", 0, end) + separator + bytes.toString("utf8", begin);
  return { text: out, truncated: true, bytes: Buffer.byteLength(out), originalBytes, masked };
}

export function reportSecretSeen(hub, { where = "output", ref = null, zone = null, by = "hub", file = null, pushed = false } = {}) {
  if (!hub || hub.closing || hub.store?.readOnly || hub.rest) return null;
  const target = "secret/" + (where || "detected");
  const safeFile = file ? mask(String(file)) : null;
  try {
    return hub.emit("access.secret", {
      ref: ref ?? target, zone, by, level: 3,
      class: "access", code: "secret.seen", thing: target,
      text: `A secret was detected in ${where}${safeFile ? ` (${safeFile})` : ""} and redacted.`,
      data: { where, file: safeFile, pushed: Boolean(pushed), code: "secret.seen" }
    });
  } catch { return null; }
}
