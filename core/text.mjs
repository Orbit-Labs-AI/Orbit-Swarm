/** Shared command grammar and formatting for terminal output. */
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

export const short = (text, most = 120) => {
  const line = String(text ?? "").replace(/\s+/g, " ").trim();
  return line.length > most ? line.slice(0, most - 1).trimEnd() + "…" : line;
};
const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });
/** The first sentence of TEXT and what follows it. The dot of a number or of a file name ends none. */
export function firstOf(text) {
  const { segment = "" } = sentences.segment(text).containing(0) ?? {};
  return [segment.trim(), text.slice(segment.length).trim()];
}
const two = n => String(n).padStart(2, "0");
export function clock(at, now = Date.now()) {
  const d = new Date(at), time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return d.toDateString() === new Date(now).toDateString() ? time : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${time}`;
}
export function span(ms) {
  if (ms < MINUTE) return `${Math.max(0, Math.round(ms / 1000))} s`;
  if (ms < HOUR) return `${Math.round(ms / MINUTE)} min`;
  if (ms < DAY) return `${(ms / HOUR).toFixed(1).replace(/\.0$/, "")} h`;
  return `${(ms / DAY).toFixed(1).replace(/\.0$/, "")} days`;
}
export const some = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
export const amount = n => n >= 1e9 ? (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e4 ? Math.round(n / 1e3) + "K" : String(Math.round(n));
export const money = n => "$" + (n >= 100 ? Math.round(n).toLocaleString("en-US") : n.toFixed(2));

export function split(argv) {
  const words = [], options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!/^--[a-z]/.test(arg)) { words.push(arg); continue; }
    const [, name, , joined] = /^--([a-z][\w-]*)(=([\s\S]*))?$/.exec(arg) ?? [];
    if (!name) throw new Error(`what is ${arg}?`);
    const next = argv[i + 1], value = joined ?? (next === undefined || /^--[a-z]/.test(next) ? true : argv[++i]);
    options[name] = name in options ? [options[name], value].flat() : value;
  }
  return { words, options };
}

import { declare as parseUsage } from "./usage.mjs";
export { values } from "./usage.mjs";
export const declare = usage => parseUsage(usage, { old: true });

export { take } from "./value.mjs";

export const oneOf = (value, choices, what) => {
  if (!choices.includes(value)) throw Object.assign(new Error(`${what} is one of ${choices.join(", ")}, not ${value}`), { code: "usage" });
  return value;
};
