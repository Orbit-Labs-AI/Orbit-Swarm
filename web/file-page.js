import { deed } from "./deed.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { markdown } from "./markdown.js";
import { fileDeeds } from "./file-acts.js";
import { empty, zoneName } from "./parts.js";
import { plain, readable } from "./plain.js";
import { learn, t } from "./say.js";
import { changed, present, state } from "./store.js";
import { paperTitle } from "./task-page.js";
import { actor, find, fold, go, lookup, nameOf, titleOf } from "./tell.js";
import { judging, restoring, settling } from "./settle.js";
import { changesOf, clash, lookAt, lookLine, lookOf, readerList, versionList, waitsBeside } from "./versions.js";
import { typeName } from "./types.js";
import { count, FILE, listing, when } from "./words.js";

learn({
  Contents: "目录", "Brief of {who} for {task}": "{who}的任务说明：{task}", "Brief of {who}": "{who}的任务说明", "Brief for {task}": "任务说明：{task}", "Verdict of {who} on {task}": "{who}的测试结论：{task}", "Handover of {who}": "{who}的交接", Log: "日志",
  "Open the original": "打开原件", "Show the original text": "显示原文", "Show it for reading": "显示阅读版", "Its text is not public.": "正文未公开。", "The picture lies on the machine that made it.": "图片保存在生成它的机器上。", "It has no text.": "暂无正文。", File: "文件", "Held back": "未公开", Code: "代码", "# line": "{n}行"
});

const NAMED = { brief: ["Brief of {who} for {task}", "Brief of {who}", "Brief for {task}"], verdict: ["Verdict of {who} on {task}"], handover: [null, "Handover of {who}"] };
/** Whether the title of a file names the task that it is about. */
export const namesTask = (a) => Boolean(a.task && a.session && NAMED[a.kind]?.[0]);
/** The name that the page makes for a file: a part of a kit goes by its own, a brief by whose it is and what for. */
function madeTitle(a) {
  const [, part] = /^[^:]*:\/kit\/\w+\/([^/]+?)(?:\.\w+)?(?:\/SKILL\.md)?$/i.exec(a.place ?? "") ?? [];
  if (part) return part;
  const task = a.task && lookup(a.task), values = { who: a.session, task: task && titleOf(task) }, [both, ownOnly, taskOnly] = NAMED[a.kind] ?? [], key = values.who && values.task ? both ?? ownOnly : values.who ? ownOnly : values.task && taskOnly;
  return key ? t(key, values) : undefined;
}
/** What a file is called: by the name that the page makes, a report by the first thing it says, everything else by its own title. */
export const fileTitle = (a) => madeTitle(a) ?? paperTitle(a);
/** Where it lies: its zone, and its folder and name where somebody gave it one. */
function placeOf({ zone, place }) {
  const [, folders] = /^[^:]*:\/(.+)$/.exec(place ?? "") ?? [], own = zone ? zoneName(zone) : "";
  return !folders || folders.startsWith("files/") ? own : [own || t("Whole swarm"), ...folders.split("/")].join(" / ");
}

/** Which files are shown as they were written, with every path and number that only agents need. */
const raw = new Set();
const headings = nodes => nodes.filter(node => /^h[2-4]$/.test(node.tag));
const words = node => typeof node === "string" ? node : node.children.map(words).join("");

/** The list beside a long text says where one is. */
function follow(node) {
  if (node.isFollowed) return;
  node.isFollowed = true;
  const pane = node.closest(".inside"), look = () => {
    const top = pane.getBoundingClientRect().top + 90, all = [...node.querySelectorAll("[id^=part-]")], now = all.findLast(one => one.getBoundingClientRect().top <= top) ?? all[0];
    for (const button of node.querySelectorAll(".contents button")) button.toggleAttribute("aria-current", button.dataset.part === now?.id);
  };
  pane.addEventListener("scroll", () => requestAnimationFrame(look), { passive: true });
  look();
}

/** The text for reading, and in it, where it stands, each of the PLACES that two people changed: SHOW draws one. What a file says of itself before its text, and its title, stand elsewhere. */
function toRead(source, title, places, show) {
  const lines = source.split("\n"), said = (text, isFirst) => markdown(readable(isFirst ? text.replace(/^\uFEFF?---\r?\n[^]*?\r?\n---\r?\n\s*/, "") : text, find).replace(isFirst ? /^\s*#{1,2}\s+(.+)\n/ : /(?!)/, (line, head) => plain(head) === title ? "" : line)), nodes = [];
  let at = 0;
  for (const place of places) { nodes.push(...said(lines.slice(at, place.line - 1).join("\n") + "\n", !at), show(place)); at = place.line - 1 + (place.lines ?? 0); }
  return [...nodes, ...said(lines.slice(at).join("\n"), !at)];
}

export function filePage(a, id = String(a.id)) {
  const look = lookOf(id), { waits, data: other, error } = lookAt(a, look), { versions = [], readers = [] } = a, places = (!look.shown && waits && other?.places) || [];
  const isRaw = raw.has(a.id), isLog = a.kind === "run" || /\.(?:log|jsonl?)$/.test(a.path ?? ""), [own] = a.outline ?? [], title = own?.level === 1 && a.place?.endsWith("/" + a.title) ? plain(own.name) : fileTitle(a), task = a.task && lookup(a.task), source = look.shown ? other?.text : places.length ? other.text : a.text ?? "";
  const nodes = !source || look.against ? [] : isLog || isRaw ? [h("pre", { class: "wrapped" }, h("code", null, source))] : toRead(source, title, places, place => clash(place, a, waits, settling(a, waits, other, place))), parts = headings(nodes), many = parts.length > 3 && source.length > 5000, least = Math.min(...parts.map(node => Number(node.tag[1])));
  parts.forEach((node, i) => { node.props = { ...node.props, id: "part-" + i }; });
  const body = nodes.map((node, i) => node.tag === "pre" && !isLog && !isRaw && words(node).split("\n").length > 14 ? fold([t("Code"), " ", h("small", null, words(node).split("\n").length)], node, { key: "code " + i, cls: "rest" }) : node);
  const jump = i => document.getElementById(i)?.scrollIntoView({ behavior: "smooth", block: "start" }), contents = () => parts.map((node, i) => h("li", { key: i, style: `--deep: ${Number(node.tag[1]) - least}` }, h("button", { type: "button", "data-part": "part-" + i, onclick: () => jump("part-" + i) }, words(node))));
  const text = error ? empty(t("This did not come: {why}", { why: error })) : look.shown && !other ? empty("Loading.") : look.against ? changesOf(other) : !source ? empty(look.shown ? "Its text is not kept any more." : a.kind === "picture" ? "The picture lies on the machine that made it." : a.held || !state.owner ? "Its text is not public." : "It has no text.") : h("div", { class: "prose" }, body);
  const section = (name, sign, note, content) => h("section", { key: name }, h("header", { class: "group" }, icon(sign), h("h2", null, t(name)), note === undefined ? null : h("span", { class: "soft" }, count(note))), content);
  const beside = [many && section("Contents", "list", undefined, h("ol", { class: "contents" }, contents())), versions.length > 1 && section("Versions", "clock", versions.length, versionList(a, look)), readers.length > 0 && section("Who uses it", "people", readers.length, readerList(a))].filter(Boolean), head = versions.find(v => v.n === (a.head ?? a.version));
  return {
    facts: [listing([a.kind === "run" ? t("Log") : FILE[a.kind] ?? typeName("context", a.kind), placeOf(a)]), versions.length > 1 ? h("span", null, t("Version {n}", { n: a.head ?? a.version })) : null, h("span", null, listing([versions.length > 1 && head && nameOf(head.by), when(a.at, present())])),
      waits ? h("button", { type: "button", class: "warn", onclick: () => jump(places.length ? "clash-" + places[0].line : "versions") }, waitsBeside(waits)) : null], title,
    tools: [look.shown ? null : fileDeeds(a, title, { isMade: Boolean(madeTitle(a)) }), source && !isLog && !look.against ? deed("source", isRaw ? "Show it for reading" : "Show the original text", () => { if (isRaw) raw.delete(a.id); else raw.add(a.id); changed(); }, { pressed: isRaw }) : null],
    body: [
      h("p", { class: "byline", key: "by" }, a.session && a.kind !== "brief" && versions.length < 2 ? actor(a.session) : null, task && !NAMED[a.kind] ? go("task/" + a.task, titleOf(task)) : null,
        /^https?:\/\//.test(a.url) && h("a", { href: a.url, target: "_blank", rel: "noreferrer", class: "ref" }, t("Open the original"))),
      look.shown ? lookLine(a, look, !look.against && versions.some(v => v.n === look.shown && !["beside", "declined"].includes(v.state)) && look.shown !== (a.head ?? a.version) ? restoring(a, look.shown) : null) : judging(a, waits),
      h("div", { key: "paper " + a.id, class: "file-page" + (beside.length ? " sided" : ""), drawn: many ? follow : null },
        h("div", { class: "paper" }, many && fold(t("Contents"), h("ol", { class: "contents" }, contents()), { cls: "rest contents-fold" }), text), beside.length ? h("div", { class: "file-side" }, beside) : null)
    ]
  };
}
