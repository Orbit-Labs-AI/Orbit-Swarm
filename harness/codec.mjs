import { createHash } from "node:crypto";
import fs from "node:fs";
import { fact } from "./shape.mjs";
import { fault as baseFault, parseResetTime } from "./wire.mjs";

export function stepHash(value) {
  if (value == null) return null;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text) return null;
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function hostOf(raw) {
  if (typeof raw !== "string") return null;
  const match = /https?:\/\/([^\s/"'<>)]+)/i.exec(raw);
  if (!match) return null;
  try { return new URL("https://" + match[1]).hostname.toLowerCase(); } catch { return null; }
}

/** Extracts external provenance for guard tracking (web:<host> or server:<name>). */
export function stepFrom(tool, args) {
  const name = String(tool ?? "");
  const mcpMatch = /^mcp__([^_]+(?:_[^_]+)*)__/.exec(name);
  if (mcpMatch) return "server:" + mcpMatch[1];
  if (name === "mcpToolCall" && args?.server) return "server:" + args.server;
  const lower = name.toLowerCase();
  if (lower.includes("webfetch") || lower.includes("fetch") || lower === "web" || lower.includes("url")) {
    const host = hostOf(args?.url ?? args?.uri ?? args?.href ?? (typeof args === "string" ? args : JSON.stringify(args ?? "")));
    return host ? "web:" + host : "web:fetch";
  }
  if (lower.includes("websearch") || lower === "search_web") return "web:search";
  return null;
}

export function isLengthError(error) {
  const code = String(error?.codexErrorInfo ?? error?.code ?? error?.api_error ?? "");
  const text = String(error?.message ?? (typeof error === "string" ? error : ""));
  return /contextWindowExceeded|context.?window|context.?length|max_tokens|prompt is too long/i.test(code + " " + text);
}

/** Distinguishes account allowance exhaustion from concurrency busy/429 and login/pay errors. */
export function classifyFault(error, until = null, sent = false, thing = null) {
  const text = error?.message ?? (typeof error === "string" ? error : null);
  if (until == null) until = parseResetTime(text);
  const code = error?.api_error ?? error?.codexErrorInfo ?? error?.code ?? null;
  const rateStatus = error?.rateLimitInfo?.status;
  const joined = [code, error?.api_error_type, error?.error, text].filter(Boolean).join(" ");
  if (rateStatus === "rejected" || /usage_limit_reached|usageLimitExceeded|weekly.?limit|daily.?limit|quota.?exceeded|allowance/i.test(joined)) {
    return fact("fault", { class: "allowance", code: code ? String(code) : null, thing, until, sent, text });
  }
  if (/overloaded|too_many_requests|rate_limit|concurrency|capacity|\b429\b/i.test(joined)) {
    return fact("fault", { class: "busy", code: code ? String(code) : null, thing, until, sent, text });
  }
  const f = baseFault({ ...(typeof error === "object" && error ? error : { message: text }), code, thing }, until, sent);
  return f;
}

export function accountHash(id) {
  if (!id) return null;
  return "k:" + createHash("sha256").update(String(id)).digest("hex").slice(0, 16);
}

export function* recorded(file, damaged) {
  for (let from = 0;;) {
    const slice = readJsonlSlice(file, from);
    if (slice.damaged) damaged?.(slice.damaged);
    yield* slice.entries;
    if (slice.next <= from) break;
    from = slice.next;
  }
}

/** Incremental byte-offset JSONL reader that keeps incomplete trailing lines and counts damaged lines. */
export function readJsonlSlice(file, from = 0, maxBytes = 8 << 20) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat || stat.size <= from) return { entries: [], damaged: 0, next: stat ? Math.min(stat.size, from) : from };
  const fd = fs.openSync(file, "r");
  try {
    const len = Math.min(stat.size - from, maxBytes);
    const buf = Buffer.allocUnsafe(len);
    const got = fs.readSync(fd, buf, 0, len, from);
    const end = buf.subarray(0, got).lastIndexOf(10) + 1;
    if (end <= 0) return { entries: [], damaged: 0, next: from };
    const entries = [];
    let damaged = 0;
    for (const line of buf.toString("utf8", 0, end).split("\n")) {
      if (!line) continue;
      try { entries.push(JSON.parse(line)); } catch { damaged++; }
    }
    return { entries, damaged, next: from + end };
  } finally {
    fs.closeSync(fd);
  }
}

export function cutOpenSteps(wire) {
  return (wire?.openSteps ?? []).map(id => fact("stepped", { id, ok: null, cut: true }));
}
