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


const known = new Map();
let cache;
const labelOf = name => String(name ?? "").trim().replace(/[^A-Za-z0-9_.-]+/g, "_")
  .replace(/^_+|_+$/g, "").slice(0, 48) || "VALUE";
const entries = () => cache ??= [...known].map(([secret, owners]) => [secret, [...owners].at(-1).label])
  .sort(([a], [b]) => b.length - a.length);

export function mask(text) {
  if (text == null) return text;
  let out = String(text);
  for (const [secret, label] of entries()) if (out.includes(secret)) out = out.replaceAll(secret, `<secret ${label}>`);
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
    const bytes = Buffer.from(value), hex = bytes.toString("hex");
    for (const form of [
      encodeURIComponent(value.toWellFormed()),
      JSON.stringify(value).slice(1, -1),
      bytes.toString("base64"),
      bytes.toString("base64url"),
      hex,
      hex.toUpperCase()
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
    for (let i = text.indexOf(secret); i >= 0; i = text.indexOf(secret, i + secret.length))
      add(i, secret.length, "known", name);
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
