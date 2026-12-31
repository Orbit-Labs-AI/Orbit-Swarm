import { act, may, pending } from "./act.js";
import { deed } from "./deed.js";
import { DEEDS, does, press, WHY } from "./deeds.js";
import { h } from "./dom.js";
import { learn, t } from "./say.js";
import { changed } from "./store.js";
import { joinedNote, showing, waitsBeside } from "./versions.js";

learn({
  "Keep both": "两段都留", "Use version {n}": "用第 {n} 版", "Write it yourself": "自己写", "Your wording": "你的写法", "Take this wording": "用这段", "Join both versions": "合并两版", "1 place is left to choose": "还有 1 处要选", "{n} places are left to choose": "还有 {n} 处要选", "Every place is chosen": "每处都选好了",
  "Write a new version": "写新版本", "Writing the new version": "正在写新版本", "{name} has a new version": "“{name}”有了新版本", "Bring version {n} back": "恢复第 {n} 版",
  "Put it in force": "采用", "Putting it in force": "正在采用", "Now in force: {name}": "已采用：{name}", Decline: "不采用", Declining: "正在退回", "Declined: {name}": "未采用：{name}", "Its author reads this.": "作者会看到这段话。",
});
Object.assign(DEEDS, {
  write: { name: "Write a new version", doing: "Writing the new version", done: "{name} has a new version" },
  "file.accept": { sign: "tick", name: "Put it in force", doing: "Putting it in force", done: "Now in force: {name}" },
  "file.decline": { sign: "withdraw", name: "Decline", doing: "Declining", done: "Declined: {name}", needs: [{ ...WHY, about: "Its author reads this." }] },
});

const isRow = (text) => /^\s*(?:[-*+]|\d+[.)]|\|)\s?/.test(text);
/** The words for a PLACE where two people disagreed: those of the version in force, those of the other one, both below each other, or WORDS of one's own. */
export function wordsFor({ mine, theirs, ends: [here, there] }, { take, words }) {
  const left = mine + (here ? "\n" : ""), right = theirs + (there ? "\n" : "");
  if (take === "mine") return left;
  if (take === "theirs") return right;
  if (take === "own") return words && words + (here || there ? "\n" : "");
  const between = !mine || !theirs || isRow(mine) && isRow(theirs) ? "" : here ? "\n" : /[。！？；]$/.test(mine) ? "" : " "; // paragraphs have a line between them, rows of a list have none, sentences a blank
  return left + (left && !here && there ? "\n" : "") + between + right;
}
/** TEXT, which has the words of the version in force at each of PLACES, with what was CHOSEN {line: {take, words}} in their stead. */
export function settled(text, places, chosen) {
  let from = 0;
  return places.map((place) => { const before = text.slice(from, place.at); from = place.at + place.size; return before + wordsFor(place, chosen.get(place.line)); }).join("") + text.slice(from);
}

/** What was chosen so far, by the file and the two versions that are to be joined: with a newer version one begins anew. */
const all = new Map(), headOf = (a) => a.head ?? a.version, keyOf = (a, waits) => a.id + "@" + headOf(a) + "~" + waits.n, refOf = (a) => "artifact/" + a.id;
const join = (a, waits, { text, places }, chosen) => act("write", { where: "A" + a.id, text: settled(text, places, chosen), base: [headOf(a), waits.n] }, { ref: refOf(a), name: a.title });

/** What one can do about a PLACE, below its two wordings. A single place is settled by one press; of several each is chosen first, then both versions are joined. */
export function settling(a, waits, other, place) {
  const key = keyOf(a, waits), chosen = all.get(key) ?? new Map(), now = chosen.get(place.line), { places } = other, left = places.filter(({ line }) => !chosen.has(line) || chosen.get(line).isOpen).length, isLast = place === places.at(-1), isOnly = places.length === 1, under = pending(refOf(a));
  const note = isLast ? joinedNote(other.joined) : "";
  if (!may("file.accept", a.zone)) return h("p", { class: "clash-foot" }, note);
  const choose = (one) => { all.set(key, new Map([...chosen, [place.line, one]])); changed(); if (isOnly && !one.isOpen) void join(a, waits, other, all.get(key)); };
  const button = (take, name, isFirst) => h("button", { key: take, type: "button", class: "button" + (isOnly && isFirst ? " strong" : "") + (take === "own" ? " quiet-one" : ""), "aria-pressed": isOnly ? null : String(now?.take === take), disabled: Boolean(under), onclick: () => choose(take === "own" ? { take, words: now?.words ?? place.mine, isOpen: true } : { take }) }, name);
  const isWhole = place.size === other.text.length;
  const cancel = () => { all.set(key, new Map([...chosen].filter(([line]) => line !== place.line))); changed(); };
  if (now?.isOpen) return h("form", { key: "own", class: "clash-own", onsubmit: (event) => { event.preventDefault(); choose({ take: "own", words: now.words }); } }, h("textarea", { "aria-label": t("Your wording"), rows: Math.min(12, now.words.split("\n").length + 1), oninput: (event) => { now.words = event.target.value; }, drawn: (node) => { if (!node.isOpened) { node.isOpened = true; node.value = now.words; node.focus(); } } }), h("div", { class: "clash-foot" }, h("button", { type: "submit", class: "button strong", disabled: Boolean(under) }, t("Take this wording")), h("button", { type: "button", class: "button quiet-one", onclick: cancel }, t("Cancel"))));
  return [
    h("div", { key: "foot", class: "clash-foot" }, isWhole ? null : button("both", t("Keep both"), true), button("mine", t("Use version {n}", { n: headOf(a) }), isWhole), button("theirs", t("Use version {n}", { n: waits.n })), button("own", t("Write it yourself")), h("small", null, under ? t("Writing the new version") : note)),
    isLast && !isOnly ? h("div", { key: "join", class: "clash-foot join" }, h("button", { type: "button", class: "button strong", disabled: left > 0 || Boolean(under), onclick: () => void join(a, waits, other, chosen) }, t("Join both versions")), h("small", null, left ? t(left === 1 ? "1 place is left to choose" : "{n} places are left to choose", { n: left }) : t("Every place is chosen"))) : null,
  ];
}

/** A version that waits for a second look, or that came back from elsewhere: what it changed, and whether it counts from now on. Two wordings of one place are settled where they stand. */
export function judging(a, waits) {
  if (!waits || waits.cause === "clash") return null;
  const about = { zone: a.zone, word: true, ref: refOf(a), name: a.title }, what = "A" + a.id + "@" + waits.n;
  return h("div", { class: "look-line", key: "judge" }, h("span", null, waitsBeside(waits)), h("div", { class: "deeds" }, waits.base ? deed("review", "What changed in it", showing(a.id, waits.n, waits.base)) : null), does("file.accept", { what }, { ...about, strong: true }), does("file.decline", { what }, about));
}

/** Brings an older version back as a new one; the page then shows what is in force. */
export const restoring = (a, n) => !may("file.accept", a.zone) ? null : h("button", { key: "restore", type: "button", class: "button", disabled: Boolean(pending(refOf(a))), onclick: async () => { const { state } = (await press("write", { where: "A" + a.id, back: n, why: t("Version {n} again", { n }) }, { ref: refOf(a), name: a.title })) ?? {}; if (["done", "sent"].includes(state)) showing(a.id)(); } }, t("Bring version {n} back", { n }));
