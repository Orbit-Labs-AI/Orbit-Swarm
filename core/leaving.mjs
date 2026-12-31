import os from "node:os";
import { scheduled } from "./frame.mjs";
import { mask } from "./scrub.mjs";
import { readings } from "./fold.mjs";
import { clean } from "./guard-text.mjs";

const HOMES = /(?:\/(?:home|Users)\/|[a-z]:[\\/]Users[\\/]|~\/)[^\s"'<>]+/gi;
const URLS = /https?:\/\/[^\s<>"']+/gi;
const OPAQUE = /(?:%[\da-f]{2}){8,}|[\da-f]{24,}|[A-Za-z0-9_+-]{24,}={0,2}/gi;
const ENCODED = /(?:%[\da-f]{2}|[a-z\d+._~\/-]){3,}={0,2}/gi;

function protectedNames(hub, people) {
  const names = new Map();
  function add(kind, ...words) {
    for (const word of words) if (typeof word === "string" && word) names.set(word.toLowerCase(), kind);
  }
  add("machine", os.hostname());
  for (const z of hub.tables.zone?.all() ?? []) if (people || z.isolated) add("zone", z.id, z.isolated ? z.title : null);
  for (const m of hub.tables.machine?.all() ?? []) add("machine", m.name, m.id, m.host, m.address);
  const tasks = hub.tables.task;
  if (tasks && (!tasks.columns || tasks.columns.includes("private"))) {
    for (const task of tasks.all("WHERE private=1")) add("task", task.id, task.title);
  }
  if (people) for (const table of ["person", "session"]) {
    for (const row of hub.tables[table]?.all() ?? []) add("person", row.name, row.id, row.title);
  }
  return names;
}

function opaqueURL(text) {
  for (const [url] of text.matchAll(URLS)) for (const [s] of url.matchAll(OPAQUE)) {
    if (s.startsWith("%") || /^[\da-f]+$/i.test(s) || /[A-Z0-9_+]/.test(s) || new Set(s).size >= 15) return true;
  }
  return false;
}

function* decode(word) {
  if (word.includes("%")) {
    yield word.replace(/(?:%[\da-f]{2})+/gi, part => Buffer.from(part.replaceAll("%", ""), "hex").toString());
    return;
  }
  if (/^(?:[\da-f]{2})+$/i.test(word)) yield Buffer.from(word, "hex").toString();
  const data = Buffer.from(word, "base64").toString();
  if (!/[\ufffd\x00-\x08]/.test(data)) yield data;
}

const refuse = say => ({ action: "refuse", text: "", say });

export function leaving(hub, { text, to, zone, task, by, file, origin, automated, people = false }) {
  const privacy = scheduled(() => hub.modules?.member?.private);
  if (typeof text !== "string" || (zone || task) && !privacy || scheduled(() => privacy?.(hub, { zone, task })))
    return refuse("Nothing from this private place can leave.");
  const marked = origin === 1 || by?.origin === 1 || by?.origin?.n || by?.origin?.incomplete;
  const agent = !by?.proof || by.name !== by.person;
  const checkURLs = marked || (automated ?? agent);
  const names = protectedNames(hub, people);
  const dictionary = names.size ? new RegExp("(?<![a-z0-9_])(?:" + [...names.keys()].sort((a, b) => b.length - a.length).map(RegExp.escape).join("|") + ")(?![a-z0-9_])", "gi") : null;
  const replaced = new Map();
  const kinds = new Set();
  function tag(kind, word) {
    kinds.add(kind);
    if (!replaced.has(word)) replaced.set(word, "<" + kind + "-" + (replaced.size + 1) + ">");
    return replaced.get(word);
  }
  const protect = value => {
    const masked = mask(value);
    if (masked !== value) kinds.add("secret");
    const out = masked.replace(HOMES, path => tag("path", path));
    return dictionary ? out.replace(dictionary, word => tag(names.get(word.toLowerCase()), word)) : out;
  };
  const plain = clean(text).text;
  if (checkURLs && opaqueURL(plain)) return refuse("An external address contains an opaque value.");
  let blocked = false;
  const safe = protect(plain).replace(ENCODED, word => {
    for (const decoded of decode(word)) {
      if (checkURLs && opaqueURL(decoded)) blocked = true;
      if (protect(decoded) !== decoded) return tag("private", word);
    }
    return word;
  });
  if (blocked) return refuse("An external address contains an opaque value.");
  if (safe === text) return { action: "pass", text, say: null };
  if (to === "push") {
    let line = 1;
    for (let i = 0; text[i] === safe[i]; i++) if (text[i] === "\n") line++;
    return refuse("line " + line + (file ? " of " + mask(file).split(/[\\/]/).pop() : "") + " looks private; nothing was pushed");
  }
  if (!kinds.size && plain !== text) kinds.add("hidden");
  const list = [...kinds];
  const say = list.length ? "Private details were replaced (" + list.join(", ") + ")." : "Private details were replaced.";
  return { action: "mask", text: safe, say, replaced: list };
}

export function translatable(hub, text) {
  if (typeof text !== "string" || leaving(hub, { text, to: "translation", people: true }).action !== "pass") return false;
  for (const [view] of readings(text)) {
    if (mask(view) !== view || /[\w.+-]+@[\w.-]+\.[a-z]{2,}|https?:\/\/|(?:\/Users|\/home|\/private|\/tmp|~)\/|(?:\d{1,3}\.){3}\d{1,3}/i.test(view)) return false;
  }
  return true;
}
