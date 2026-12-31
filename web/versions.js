import { deed } from "./deed.js";
import { h } from "./dom.js";
import { empty } from "./parts.js";
import { refine } from "./route.js";
import { learn, t, translated } from "./say.js";
import { present, use } from "./store.js";
import { actor, nameOf, some } from "./tell.js";
import { count, exact, listing, when } from "./words.js";

learn({
  Versions: "版本", "Who uses it": "谁在用", "Version {n}": "第 {n} 版", "read version {n}": "已读第 {n} 版", "still on version {n}": "还在用第 {n} 版", "based on version {n}": "基于第 {n} 版", "in force": "现在生效",
  "First version": "第一版", Changed: "有改动", "Joins versions {n} and {other}": "合并第 {n} 和第 {other} 版", "Version {n} again": "恢复第 {n} 版", "waits for a choice": "等人选", "waits for a second look": "等待复核", declined: "未采用", "went into version {n}": "已并入第 {n} 版",
  "Version {n} stands beside it, waiting for a choice": "第 {n} 版并列，等人选", "Version {n} waits for a second look": "第 {n} 版等待复核", "Version {n} came back late and waits for a choice": "第 {n} 版来得太晚，等人选",
  "This is version {n}, not the one in force.": "这是第 {n} 版，不是现在生效的一版。", "Changes from version {from} to version {to}": "第 {from} 版到第 {to} 版的改动", "Back to the version in force": "回到现在生效的一版", "What changed since": "与现在生效的比较", "What changed in it": "这一版改了什么", "These two versions say the same.": "两版内容相同。",
  "They can only be compared by hand: too much is different.": "差别太大，只能人工比较。", "{n} added": "增加{n}行", "{n} removed": "删去{n}行", "Its text is not kept any more.": "这一版的正文已不再保留。",
  "(nothing)": "（空）", "{n} other changes joined by themselves": "其余{n}处已自动合并", "{n} other change joined by itself": "其余{n}处已自动合并",
});

/** What one looks at in a file is part of its reference: artifact/12 as it is in force, 12@7 an older version, 12@9~7 what version 9 changed since version 7. */
export function lookOf(id) {
  const [, file, shown, against] = /^([^@]+)(?:@(\d+)(?:~(\d+))?)?$/.exec(id) ?? [, id];
  return { file, shown: shown && Number(shown), against: against && Number(against) };
}
export const showing = (file, shown, against) => () => refine({ open: "artifact/" + file + (shown ? "@" + shown + (against ? "~" + against : "") : "") });

/** What became of a version, in a few words: why it was written, and otherwise how it came about. */
function saidOf(v, isFirst) {
  if (v.other && v.base && v.state !== "beside") return t("Joins versions {n} and {other}", { n: Math.min(v.base, v.other), other: Math.max(v.base, v.other) });
  return translated(v.why) || t(isFirst ? "First version" : "Changed");
}
const WAITS = { clash: "Version {n} stands beside it, waiting for a choice", review: "Version {n} waits for a second look" };
/** The version that waits beside the one in force, and what for. */
export const besideOf = ({ versions = [] }) => versions.find((v) => v.state === "beside");
export const waitsBeside = (v) => t(WAITS[v.cause] ?? "Version {n} came back late and waits for a choice", { n: v.n });
const fateOf = (v) => v.state === "beside" ? t(v.cause === "review" ? "waits for a second look" : "waits for a choice") : v.state === "declined" ? t("declined") : v.state === "taken" && v.went ? t("went into version {n}", { n: v.went }) : "";

/** Every version by its number, what it did and whose it is; the one that is shown is marked, one that waits says so. */
export function versionList(a, { shown, against }) {
  const { versions = [], id } = a, first = versions.at(-1)?.n, now = shown ?? a.head ?? a.version;
  return h("ol", { class: "versions" }, some(versions, (v) => h("li", { key: v.n }, h("button", { type: "button", "aria-current": v.n === now || v.n === against ? "true" : null, class: v.state === "beside" ? "waits" : v.state === "declined" ? "declined" : null, tip: listing([exact(v.at), v.said]), onclick: showing(id, v.n === (a.head ?? a.version) ? undefined : v.n) },
    h("b", null, v.n), h("span", null, saidOf(v, v.n === first)), h("small", null, listing([nameOf(v.by), when(v.at, present()), fateOf(v)])))), 6));
}
/** Who read which version last: whoever still goes by an older one stands out. */
export const readerList = ({ readers = [], ...a }) => h("ul", { class: "crew readers" }, some(readers.toSorted((x, y) => x.n - y.n), ({ name, n }) => h("li", { key: name }, h("span", { class: "actor" }, actor(name)), h("small", { class: n < (a.head ?? a.version) ? "warn" : null }, t(n < (a.head ?? a.version) ? "still on version {n}" : "read version {n}", { n }))), 8));

/** The line above a text that isn't the one in force: what one sees, and the ways on from it. */
export function lookLine(a, { shown, against }, deeds) {
  const head = a.head ?? a.version, own = a.versions?.find((v) => v.n === shown), before = own?.base ?? (shown > 1 ? shown - 1 : undefined);
  if (!shown) return null;
  return h("div", { class: "look-line", key: "look" }, h("span", null, against ? t("Changes from version {from} to version {to}", { from: against, to: shown }) : t("This is version {n}, not the one in force.", { n: shown })),
    h("div", { class: "deeds" }, !against && before ? deed("review", "What changed in it", showing(a.id, shown, before)) : null, !against && shown !== head ? deed("compare", "What changed since", showing(a.id, head, shown)) : null, deed("back", "Back to the version in force", showing(a.id))), deeds);
}

/** The words in which two wordings differ: what both begin and end with stays plain. */
export function marks(own, other) {
  const [a, b] = [own, other].map((text) => text.match(/\p{Script=Han}|[^\s\p{Script=Han}]+|\s+/gu) ?? []);
  let from = 0, end = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from++;
  while (end < a.length - from && end < b.length - from && a.at(-1 - end) === b.at(-1 - end)) end++;
  const [before, middle, after] = [a.slice(0, from), a.slice(from, a.length - end), a.slice(a.length - end)].map((part) => part.join(""));
  return middle.trim() ? [before, h("mark", null, middle), after] : [own];
}

/** What changed between two versions, part by part: what went and what came below each other, each with its mark. */
export function changesOf({ hunks, plus = 0, minus = 0 }) {
  if (!hunks) return empty("They can only be compared by hand: too much is different.");
  if (!hunks.length) return empty("These two versions say the same.");
  return h("div", { class: "changes", key: "changes" }, h("p", { class: "soft" }, listing([plus > 0 && t("{n} added", { n: count(plus) }), minus > 0 && t("{n} removed", { n: count(minus) })])),
    hunks.map((hunk, i) => h("div", { key: i, class: "hunk" }, hunk.part ? h("h3", null, hunk.part) : null, h("div", { class: "change" }, hunk.rows.map(([mark, text], at) => {
      const beside = mark === "-" ? hunk.rows[at + 1] : mark === "+" ? hunk.rows[at - 1] : undefined, isPair = beside && beside[0] !== mark && beside[0] !== " ";
      return h("p", { key: at, class: { "-": "gone", "+": "came" }[mark] ?? null }, h("i", { "aria-hidden": "true" }, mark === "-" ? "−" : mark), h("span", null, isPair ? marks(text, beside[1]) : text || " "));
    })))));
}

/** One place that two people changed: both wordings side by side, each with whose it is; what differs is marked. What one can do about it stands below them. */
export const clash = (place, a, other, choice) => h("div", { class: "clash", key: "clash " + place.line, id: "clash-" + place.line },
  h("div", { class: "clash-sides" }, [[place.mine, place.theirs, a.versions.find((v) => v.n === (a.head ?? a.version)), t("in force")], [place.theirs, place.mine, other, other.base && t("based on version {n}", { n: other.base })]].map(([own, against, v, how], i) =>
    h("div", { key: i }, h("p", { class: "clash-head" }, h("b", null, t("Version {n}", { n: v.n })), h("small", null, listing([nameOf(v.by), how]))), own.trim() ? own.trim().split(/\n{2,}/).map((part, at) => h("p", { key: at }, marks(part, against.trim().split(/\n{2,}/)[at] ?? ""))) : h("p", { class: "soft" }, t("(nothing)"))))), choice);
export const joinedNote = (n) => (n > 0 ? t(n === 1 ? "{n} other change joined by itself" : "{n} other changes joined by themselves", { n: count(n) }) : "");

/** The text that a look needs beside the one in force: an older version, a comparison, or the two that wait for a choice. */
export function lookAt(a, { shown, against }) {
  const waits = !shown && a.beside > 0 && besideOf(a), args = shown ? { version: shown, diff: against } : waits?.cause === "clash" || waits?.cause === "returned" ? { merge: waits.n } : undefined;
  return args ? { waits, ...use("look at file " + a.id, "artifact", { id: a.id, ...args }, { every: 60_000 }) } : { waits };
}
