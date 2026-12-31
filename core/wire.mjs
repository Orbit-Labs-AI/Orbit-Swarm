import { fail } from "./answer.mjs";
import { compareSemver, negotiateProtocol, parseSemver, PROTOCOL } from "./release.mjs";
import pkg from "../package.json" with { type: "json" };

export function versionHeader(digest = "", selected = PROTOCOL.max) {
  const { major, min, max } = PROTOCOL;
  return '"' + pkg.version + '";protocol="' + major + "." + selected + '";min=' + min + ";max=" + max + ';table="' + digest + '"';
}

export function negotiate(header) {
  const match = /^"[\w.+-]+";protocol="(\d+)\.(\d+)"(?:;min=(\d+);max=(\d+))?(?:;table="[\w.:-]*")?$/.exec(header);
  const range = match && { major: +match[1], min: +(match[3] ?? match[2]), max: +(match[4] ?? match[2]) };
  const result = range && negotiateProtocol(PROTOCOL, range);
  if (result?.ok) return result.minor;
  const say = result?.error ?? "invalid Swarm-Version; update the client";
  throw Object.assign(Error(say), { error: "old", say, status: 426 });
}

const full = version => /^\d+\.\d+$/.test(version) ? version + ".0" : version;
const days = 90 * 86400000;
function deadline(entry) {
  const start = Date.parse(entry.at);
  return Math.max(start + days, Date.parse(entry.sunset) || 0);
}

export function renameState(entry, version, now) {
  if (!entry.until || !entry.at || !(now >= deadline(entry))) return "works";
  const end = parseSemver(full(entry.until));
  const since = entry.since && parseSemver(full(entry.since));
  const minor = since?.major === end.major ? Math.max(end.minor, since.minor + 2) : end.minor;
  const boundary = n => end.major + "." + (minor + n) + ".0";
  if (compareSemver(full(version), boundary(0)) < 0) return "works";
  return compareSemver(full(version), boundary(2)) < 0 ? "suggest" : "gone";
}

export function spellings(fn, name, form, args) {
  const seen = new Set();
  if (name !== fn.name && name !== fn.read) seen.add(name);
  if (form?.alias) {
    if (typeof form.alias !== "string" || !/^[a-z][a-z0-9:.-]*(?: [a-z][a-z0-9.-]*)?$/.test(form.alias)) fail("usage", "invalid command spelling");
    seen.add(form.alias.replace(" ", "."));
  }
  if (form?.old != null) {
    if (!Array.isArray(form.old) || form.old.some(word => !fn.was?.some(old => old.name === word))) fail("usage", "invalid former name");
    for (const word of form.old) seen.add(word);
  }
  for (const old of fn.was ?? []) {
    if (old.name.startsWith("--") && old.to?.startsWith("--")) {
      const from = old.name.slice(2), to = old.to.slice(2);
      if (!Object.hasOwn(args, from)) continue;
      if (Object.hasOwn(args, to)) fail("usage", old.to + " can stand there once");
      args[to] = args[from];
      delete args[from];
      seen.add(old.name);
    }
    if (old.option && old.to) {
      const key = old.option.replace(/^--/, "");
      if (!Object.hasOwn(args, key)) continue;
      const replace = value => {
        if (value !== old.name) return value;
        seen.add(old.name);
        return old.to;
      };
      args[key] = Array.isArray(args[key]) ? args[key].map(replace) : replace(args[key]);
    }
  }
  return seen;
}

export function deprecation(fn, name, version, now, lang) {
  const entry = fn.was?.find(old => old.name === name);
  if (!entry) return;
  const state = renameState(entry, version, now);
  const command = fn.name.replace(".", " ");
  if (fn.final || state !== "works") {
    const say = "unknown command" + (state === "gone" ? "" : "; use swarm " + command);
    throw Object.assign(Error(say), { error: "unknown", status: 404, say,
      ...(state !== "gone" && { next: ["swarm " + command] }) });
  }
  const headers = {};
  if (Number.isFinite(deadline(entry))) {
    headers.Deprecation = "@" + Math.floor(Date.parse(entry.at) / 1000);
    headers.Sunset = new Date(deadline(entry)).toUTCString();
  }
  const from = name.replace(".", " "), to = entry.to ?? command;
  return { say: lang === "zh" ? `${from} 的正式命令为 ${to}` : from + " is called " + to, headers };
}
