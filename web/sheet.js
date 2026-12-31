import { deed, deeds } from "./deed.js";
import { h } from "./dom.js";
import { guarded } from "./guarded.js";
import { icon } from "./icons.js";
import { legend } from "./legend.js";
import { isBeside } from "./pane.js";
import { part } from "./part.js";
import { refine } from "./route.js";
import { learn, t } from "./say.js";
import { changed, forget, scope, use } from "./store.js";
import { lookOf } from "./versions.js";
import { meet, whole } from "./tell.js";

learn({
  Details: "详情", Close: "关闭", "Open as a page": "独立页面打开", Print: "打印", "Nothing here": "这里没有内容", "It can't be loaded now": "暂时无法载入", "It can't be shown": "暂时无法显示", "Try again": "重试", Back: "返回", "Back to {title}": "返回：{title}", "Runs tests": "正在运行测试", "Writes a message": "正在写消息", "Joins its work with that of others": "正在合入更改", "Saves its work": "正在提交改动",
  Reads: "正在阅读", "Writes to a file": "正在修改文件", "Looks at the result": "正在查看效果", "Waits for a result": "正在等待结果", "Works on a step": "正在处理"
});

/** Whatever opens from a list, and how it is asked for. How it is told is a part of its own. */
export const PAGES = {
  task: { ask: id => ["task", { id, rounds: "all" }] }, session: { ask: id => ["session", { id }] }, message: { ask: id => ["messages", { thread: id }], reading: true },
  artifact: { ask: id => ["artifact", { id: lookOf(id).file }], reading: true }, trouble: { ask: id => ["trouble", { id }] }, run: { ask: id => ["run", { id }], reading: true }
};
export const pages = part(() => import("./pages.js"), "page");

/** The way through things that opened from each other, so that each has a way back. Whatever comes from a list begins a new one. */
let trail = [], isOnward = false;
function follow(ref, title) {
  const open = ref.replace(/@.*$/, ""), at = trail.findLastIndex(one => one.open === open); // the versions of a file are one page
  if (at >= 0) trail.length = at + 1; else trail = isOnward ? [...trail, { open }] : [{ open }];
  isOnward = false;
  trail.at(-1).title = title;
  return trail.at(-2);
}
const partsOf = open => { const at = open?.indexOf("/") ?? -1; return at < 0 ? [] : [open.slice(0, at), open.slice(at + 1)]; };
export const hasPage = ({ open }) => Object.hasOwn(PAGES, partsOf(open)[0] ?? "");

/** While the next one is on its way the last one stays, for as long as nobody notices. */
const PATIENCE = 350;
let shown = { open: "", since: 0 };

/** Whoever closes it stands again on the link with which he had opened it, or on the one like it when the list was drawn anew. */
let opener;
function giveBack(open, until = performance.now() + 1500) {
  if (document.activeElement !== document.body || performance.now() > until) return;
  const all = [...document.querySelectorAll("main a[href*='open=']")].filter((a) => new URLSearchParams(a.hash.split("?")[1]).get("open") === open);
  if (!all.length) return void requestAnimationFrame(() => giveBack(open, until)); // the place comes back a moment after the page of one thing has gone
  (all.find((a) => a === opener) ?? all.find((a) => a.className === opener?.className) ?? all[0]).focus({ preventScroll: true });
}

/** What was opened, looked at closely. HOME is the place it was opened from; where that has no room beside it, the way back leads there. */
export function sheet({ open, full }, { home } = {}) {
  const [kind, id] = partsOf(open);
  if (hasPage({ open }) && !shown.open) opener = document.activeElement;
  if (!hasPage({ open })) { const { open: last } = shown; if (last) queueMicrotask(() => giveBack(last)); trail = []; shown = { open: "", since: 0 }; return null; }
  const isPage = full === true, [name, args] = PAGES[kind].ask(id), { data, error, status } = use("sheet", name, { period: scope().period, ...args });
  if (shown.open !== open) shown = { open, since: performance.now(), before: shown.tree };
  if ((data === undefined || !pages.isHere()) && !error && shown.before && performance.now() - shown.since < PATIENCE) { if (data !== undefined) void pages.send(); shown.timer ??= setTimeout(changed, PATIENCE); return shown.before; }
  if (data) meet(data.people);
  const told = (words, body) => ({ facts: t("Details"), title: t(words), body }), isGone = [403, 404].includes(status) || (data === null && !error);
  const back = () => h("p", null, h("button", { type: "button", class: "button", onclick: () => (isGone ? refine({ open: undefined }) : (forget("sheet"), changed())) }, isGone ? t("Back to {title}", { title: t(home) }) : t("Try again")));
  const { facts, title, body, tools } = data ? guarded("page " + open, () => { const page = pages(kind, data, id); return pages.isHere() ? page : told("Loading."); }, (note) => told("It can't be shown", note)) : error || data === null ? told(isGone ? "Nothing here" : "It can't be loaded now", back()) : told("Loading."), before = follow(open, title);
  return (shown.tree = h(isPage ? "main" : "aside", {
    class: "sheet story" + (isPage ? " page" : "") + (PAGES[kind].reading ? " reading" : ""), key: "sheet", "aria-label": t("Details"), tabindex: -1, onclick: event => { isOnward = Boolean(event.target.closest("a[href*='open=']")); },
    drawn: node => { if (node.shows !== open) { node.shows = open; if (!isBeside() || document.activeElement === document.body) node.focus({ preventScroll: true }); } }
  },
  h("header", { key: "head" },
    h("p", { class: "story-facts" }, before ? deed("back", "Back", () => history.back(), { tip: t("Back to {title}", { title: before.title }) }) : isPage || !home ? null : h("button", { type: "button", class: "way-home", onclick: () => refine({ open: undefined }) }, icon("back"), h("span", null, t(home))), h("span", { class: "facts-line" }, facts)),
    tools && h("div", { class: "acts" }, deeds(tools)),
    h("div", { class: "story-tools" }, deeds(legend(".sheet.story"), isPage ? deed("print", "Print", () => window.print(), { class: "deed prints" }) : deed("widen", "Open as a page", undefined, { href: whole(open) }), deed("close", "Close", () => refine({ open: undefined }), { class: "deed shuts" }))),
    h("h2", null, title)), guarded("inside " + open, () => body, h("div", { class: "inside", key: "inside " + open, tabindex: -1 }))));
}
