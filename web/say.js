import { changed, translationOf } from "./store.js";

const root = document.documentElement, chinese = new Map();
export const language = () => (root.lang.startsWith("zh") ? "zh" : "en");
/** The code speaks English; each module brings the Chinese for its own words: learn({ "{n} of {all} done": "已完成{n}/{all}项" }). */
export const learn = (words) => { for (const [text, said] of Object.entries(words)) chinese.set(text, said); };

learn({
  "The translator did not return a usable answer. The original text is still shown.": "翻译服务没有返回可用的译文，暂时显示原文。", ", ": "，", ".": "。"
});

const shapes = new Map();
/** The values with which the sentence KNOWN and its {names} make TEXT, if they do. */
export function valuesIn(known, text) {
  if (!shapes.has(known)) {
    const seen = new Set();
    shapes.set(known, new RegExp("^" + known.split(/\{(\w+)\}/).map((part, i) => i % 2 ? (seen.has(part) ? `\\k<${part}>` : (seen.add(part), `(?<${part}>.+?)`)) : part.replace(/[.*+?^$()|[\]\\]/g, "\\$&")).join("") + "$", "s"));
  }
  const { groups } = shapes.get(known).exec(text) ?? {};
  return groups && { ...groups };
}
/** Which sentence with {names} TEXT was made of, and its values: what another machine said in English can then be said in Chinese. */
let sentences = [], learned = 0;
export function heard(text) {
  const letters = one => one.replace(/\{\w+\}/g, "").length;
  if (learned !== chinese.size) { learned = chinese.size; sentences = [...chinese.keys()].filter(one => one.includes("{") && letters(one) > 11).sort((a, b) => letters(b) - letters(a)); }
  for (const known of sentences) {
    const values = valuesIn(known, text);
    if (values) return { say: known, values };
  }
}

/** The reader, the hub and the owner are "You", "The hub" and "The board's owner" where a sentence begins, and "you", "the hub" and "the board's owner" within it. */
export const amid = (before, value) => (/^(?:You|The (?:\w+|board's owner))$/.test(value) && /[^\s.!?:“]\s*$/.test(before) ? value[0].toLowerCase() + value.slice(1) : value);
/** TEXT in the language of the reader, with VALUES for its {names}. Elements among them stay elements: the answer is then a list. */
export function t(text, values) {
  const said = (language() === "zh" && chinese.get(text)) || text;
  if (!values) return said;
  const parts = said.split(/\{(\w+)\}/).map((part, i, all) => (i % 2 ? amid(all[i - 1], values[part] ?? "") : part));
  return parts.some((part) => typeof part === "object") ? parts : parts.join("");
}
/** Text supplied by the work, not a label and never a message. The original stands until its other language arrives. */
export const translated = text => typeof text === "string" ? translationOf(text)?.[language()] ?? t(text) : text;
/** The same for a word that somebody chose, such as an option of a vote: "Reader" may be a name there, whatever this page means by it. */
export const worded = text => translationOf(text)?.[language()] ?? text;

/** A list of names whose words are said in the language of the reader wherever they are read. */
export const spoken = (names) => new Proxy(names, { get: (all, key) => (typeof all[key] === "string" ? t(all[key]) : all[key]) });

export function speak(language) {
  localStorage.setItem("swarm language", language);
  root.lang = language === "zh" ? "zh-CN" : "en";
  changed();
}

const isStill = matchMedia("(prefers-reduced-motion: reduce)");
/** Whether pictures may move: as the reader chose it, otherwise as his system says. */
export const moves = () => (localStorage.getItem("swarm motion") ?? (isStill.matches ? "off" : "on")) === "on";
const moved = () => {
  if (moves()) delete root.dataset.still; else root.dataset.still = "";
  dispatchEvent(new Event("motion"));
  changed();
};
export function move(may) {
  localStorage.setItem("swarm motion", may ? "on" : "off");
  moved();
}
isStill.addEventListener("change", moved);

const night = matchMedia("(prefers-color-scheme: dark)");
/** What the system wants. It is kept because Chromium tells nobody that this has changed once somebody has asked `matches` in the same moment, as pictures do that are drawn all the time. */
let isNight = night.matches;
export const theme = () => root.dataset.theme ?? (isNight ? "dark" : "light");
const themed = () => { dispatchEvent(new Event("theme")); changed(); };
export function paintIn(theme) {
  localStorage.setItem("swarm theme", theme);
  root.dataset.theme = theme;
  themed();
}
/** The colors of the page: those of paper, or "navy" (type.css). */
export const look = () => root.dataset.look ?? "paper";
export function wear(look) {
  localStorage.setItem("swarm look", look);
  root.dataset.look = look;
  themed();
}
night.addEventListener("change", ({ matches }) => { isNight = matches; themed(); });
