import { fact } from "./shape.mjs";
import { hash } from "node:crypto";

export const lines = (...messages) => messages.map(message => JSON.stringify(message));
export const words = parts => typeof parts === "string" ? parts : (parts ?? []).filter(p => p.type === "text").map(p => p.text).join("\n");
export const modelId = s => s.model?.startsWith(s.account + "/") ? s.model.slice(s.account.length + 1) : s.model;
export const parts = list => list?.map(p => p.text).join("\n\n") || undefined;
export const serverMap = servers => Object.fromEntries((servers ?? []).map(({ name, command, args, env, url, headers }) =>
  [name, url ? { type: "http", url, headers } : { command, args, env }]));

export function observed(wire, text) {
  const match = wire.history?.find(item => text.length >= item.size &&
    hash("sha256", text.slice(-item.size), "hex") === item.digest);
  if (!match) return;
  wire.history = wire.history.filter(item => item.request !== match.request);
  return match.request;
}

export function receipt(wire, text, facts) {
  const request = observed(wire, text);
  if (request) facts.push(fact("observed", { request }));
  const ids = wire.sent.filter(id => text.includes("[#" + id + "]"));
  if (!ids.length) return;
  wire.sent = wire.sent.filter(id => !ids.includes(id));
  facts.push(fact("heard", { ids }));
}

export function parseResetTime(text) {
  if (typeof text !== "string") return null;
  const m = /resets?\s+(?:at\s+)?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))/i.exec(text);
  if (!m) return null;
  const ts = Date.parse(m[1]);
  return Number.isFinite(ts) ? ts : null;
}

const FAULT_TYPES = new Set(["login", "allowance", "pay", "network", "busy", "provider", "protocol", "program"]);

export function fault(error, until, sent) {
  const text = error?.message ?? (typeof error === "string" ? error : null);
  if (until == null) until = parseResetTime(text);
  const rawCode = error?.code ?? error?.codexErrorInfo;
  const hint = error?.data?.class;
  const value = [rawCode, text].join(" ");
  const isForbidden = /\b403\b|forbidden|not.available.in.your.(?:region|country)|region.(?:blocked|unsupported)|organization.policy/i.test(value);
  const isModelGone = /model.not.found|model_not_found|model.*(?:deprecated|decommissioned|retired|does.not.exist|no.longer.available)|unknown.model/i.test(value);
  const isSlow = /first.token|no.output|stream.*timed?.?out|response.*timed?.?out|provider.*slow|ETIMEDOUT/i.test(value);
  const isStartFailed = /ENOENT|EPIPE|failed.to.start|cannot.spawn|spawn.*(?:error|failed)/i.test(value);
  const type = FAULT_TYPES.has(hint) ? hint :
    error?.code === -32000 || isForbidden || /unauthorized|not.logged.in|authenticat|sign.in|invalid.api.key|\b401\b/i.test(value) ? "login" :
    /usage.limit|quota|allowance|weekly.limit|exhausted/i.test(value) ? "allowance" :
    /credit|payment|budget|billing|\b402\b/i.test(value) ? "pay" :
    isModelGone || isSlow ? "provider" :
    /ECONN|ENOTFOUND|network|timed?.?out/i.test(value) ? "network" :
    /rate.?limit|overloaded|too.many.requests|temporarily.unavailable|capacity|\bbusy\b|\b429\b|\b503\b|\b529\b/i.test(value) ? "busy" :
    /\b5\d\d\b|provider|internal.server/i.test(value) ? "provider" :
    /protocol|invalid.request|method.not.found|parse.error/i.test(value) ? "protocol" :
    "program";
  const code =
    type === "login" ? (isForbidden ? "forbidden" : "signed.out") :
    type === "allowance" ? "empty" :
    type === "pay" ? "credit.empty" :
    type === "busy" ? "overloaded" :
    type === "provider" ? (isModelGone ? "model.gone" : isSlow ? "slow" : "failing") :
    type === "network" ? "line.broken" :
    type === "protocol" ? "format.new" :
    type === "program" ? (isStartFailed ? "start.failed" : "ended") :
    rawCode;
  return fact("fault", { class: type, code, thing: error?.thing, until, sent, text });
}

export function failed(error, until) {
  const text = error?.message ?? (typeof error === "string" ? error : null);
  const code = JSON.stringify(error);
  const how = /unauthorized|not.logged.in|authentication|invalid.api.key|\b401\b/i.test(code) ? "signin" :
    /rate.?limit|usage.?limit|quota|\b429\b/i.test(code) ? "limit" : /context.?window|length|max_tokens/i.test(code) ? "length" :
    /refused|permission.denied/i.test(code) ? "refused" : "failed";
  return fact("ended", { how, text, until: how === "limit" ? until : null });
}

export function responses(out) {
  return out.split("\n").filter(line => line.startsWith("{")).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}
