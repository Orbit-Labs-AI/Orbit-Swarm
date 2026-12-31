import { bar, hush, standstill } from "./bar.js";
import { chapter } from "./chapter.js";
import { composeWindow, lastWritten, mayOrder, openCompose, openInline } from "./compose.js";
import { sureWindow } from "./deeds.js";
import { settleIn } from "./device.js";
import { rulesWindow } from "./rules.js";
import { sampleWindow } from "./sample.js";
import { screenWindow } from "./screen.js";
import { h, moveWith, render } from "./dom.js";
import { flow } from "./flow.js";
import { guarded } from "./guarded.js";
import { haltBand, mayStop } from "./halts.js";
import { icon } from "./icons.js";
import { keepKey } from "./legend.js";
import { openNotices } from "./mine.js";
import { isBeside, isPhone, mark, nextTo, scroller } from "./pane.js";
import { part } from "./part.js";
import { amounts, sum, within } from "./parted.js";
import { empty, isResting, zoneName } from "./parts.js";
import { hasCard, rail, turnCard } from "./rail.js";
import { refine, route } from "./route.js";
import { language, learn, look, move, moves, paintIn, speak, t, theme, translated, wear } from "./say.js";
import { openSearch, search } from "./search.js";
import { hasPage, pages, sheet } from "./sheet.js";
import { begin, isGuest, isPast, load, onChange, scope, state } from "./store.js";
import { explainAgain, explainAll } from "./tip.js";
import { listing } from "./words.js";

learn({
  "For you": "待你处理", Team: "团队", "Go to the contents": "跳到内容", Places: "导航", Overview: "总览", Tasks: "任务", Library: "资料库", Statistics: "统计",
  "What waits for your word": "等你答复或操作的事项", "Tasks that are not finished yet": "尚未完成的任务", "Messages between the sessions": "会话之间的消息", "Files that were kept": "已收入资料库的文件", "Who works here, and who is responsible for what": "谁在这里工作，各自负责什么", "Open troubles": "未解决的故障",
  "Put the card away": "收起侧栏卡片", "Show the card": "显示侧栏卡片", "Movement off": "关闭动效", "Movement on": "打开动效", English: "英文", Chinese: "中文", "Light theme": "浅色", "Dark theme": "深色", "Navy colors": "深蓝配色", "Classic colors": "经典配色",
});
/** All places of the board. A new one is a module with a view and a line here; each has one name at every width, and OF and IN say what the menu of the rail counts there. Each comes when it is opened: the sky alone is two fifths of all scripts. */
const PLACES = [
  { id: "overview", title: "Overview", view: part(() => import("./overview.js"), "overview"), of: "tasks", in: "open" },
  { id: "notices", title: "For you", view: part(() => import("./notices.js"), "notices"), tip: "What waits for your word", count: () => openNotices().length, alert: true, isPersonal: true },
  { id: "tasks", title: "Tasks", view: part(() => import("./tasks.js"), "tasks"), of: "tasks", in: "open", tip: "Tasks that are not finished yet", count: () => state.counts.tasks?.open },
  { id: "messages", title: "Messages", view: part(() => import("./messages.js"), "messages"), of: "messages", tip: "Messages between the sessions", count: () => state.counts.messages },
  { id: "library", title: "Library", view: part(() => import("./library.js"), "library"), of: "files", tip: "Files that were kept", count: () => state.counts.files },
  { id: "team", title: "Team", view: part(() => import("./team.js"), "team"), of: "sessions", in: "open", tip: "Who works here, and who is responsible for what", count: () => state.sessions.values().filter((one) => !one.ended && !isResting(one)).toArray().length },
  { id: "operations", title: "Operations", view: part(() => import("./operations.js"), "operations"), of: "log", tip: "Open troubles", count: () => sum(within(amounts("troubles", "open"))) },
  { id: "stats", title: "Statistics", view: part(() => import("./stats.js"), "stats") },
];
const places = () => PLACES.filter((p) => !p.isPersonal || (state.who?.person && !isGuest())), placeOf = (view) => places().find((p) => p.id === view) ?? PLACES[0];
/** What an address needs that hasn't come yet: its place, and the pages where something is open in it. */
const lacking = ({ view, params }) => [!params.full && placeOf(view).view, hasPage(params) && pages].filter((one) => one && !one.isHere());
for (const one of lacking(route())) void one.send(); // before anything is drawn, so that all of it comes at the same time
/** Whoever points at a link, or comes to it with the keys, is about to open it. */
for (const kind of ["pointerover", "focusin"]) addEventListener(kind, ({ target }) => { const { hash } = target.closest?.("a[href*='#/']") ?? {}; if (hash) for (const one of lacking(route(hash))) void one.send(); });
const app = document.getElementById("app");

/** The page changes as a whole, not one element after the other. Until the browser has its picture of what was, nothing else may draw. HOW tells the style sheet what changes. */
let isTurning = false;
function softly(change, how = "place") {
  if (!document.startViewTransition || !moves()) return change();
  isTurning = true;
  document.documentElement.dataset.turns = how;
  const turn = document.startViewTransition(() => { isTurning = false; change(); });
  turn.ready.catch(() => {}); // the browser may leave out the movement, when the next one begins or it is busy; the page has changed all the same, and what goes wrong in that comes with `finished`
  turn.finished.finally(() => { if (!isTurning) delete document.documentElement.dataset.turns; });
}
/** What belongs to the reader and not to the swarm: his language, his light, his colors, the card, and whether pictures move. ISASIDE is what a phone keeps behind More. */
function comforts() {
  const isChinese = language() === "zh", isDark = theme() === "dark", isNavy = look() === "navy";
  return [
    { name: isChinese ? "English" : "Chinese", sign: h("b", { "aria-hidden": "true" }, isChinese ? "EN" : "中"), act: () => softly(() => speak(isChinese ? "en" : "zh")), isAside: !isPast() && mayStop() }, // there the sign that stops everything needs its place
    { name: isDark ? "Light theme" : "Dark theme", sign: icon(isDark ? "sun" : "moon"), act: () => softly(() => paintIn(isDark ? "light" : "dark")) },
    { name: isNavy ? "Classic colors" : "Navy colors", sign: icon("colors"), act: () => softly(() => wear(isNavy ? "paper" : "navy")), isAside: true },
    { name: hasCard() ? "Put the card away" : "Show the card", sign: icon("stats"), act: turnCard, isOn: hasCard(), isAside: true },
    { name: moves() ? "Movement off" : "Movement on", sign: icon(moves() ? "moves" : "still"), act: () => move(!moves()), isOn: moves(), isAside: true }
  ];
}

/** Lists that measure themselves are drawn anew when their pane becomes narrower or wider. */
const watched = new WeakSet(), sizes = new ResizeObserver(() => redraw());
const watch = (node) => { if (!watched.has(node)) { watched.add(node); sizes.observe(node); } };

/** A link to something that is open brings its row into sight, as soon as the list has it. */
let planned = 0, sought = hasPage(route().params);
/** The page as it is now: the rail, and beside it the place with what was opened from it, or that alone where the place would lie. */
function draw() {
  planned = 0;
  if (isTurning) return;
  const { view, params } = route(), place = placeOf(view), isAlone = params.full === true && state.ready, isTwo = !isAlone && state.ready && hasPage(params);
  if (state.ready && whereAt() !== spokenAt) aloud = "";
  const shown = () => (state.ready ? place.view(params) : standstill() ?? empty("Loading."));
  const own = state.ready ? guarded("sheet", () => sheet(params, { home: place.title })) : null, halts = guarded("halts", haltBand);
  render(app, [
    h("button", { key: "skip", type: "button", class: "button strong skip", onclick: () => ["main :is(.row, .notice-row)[aria-current=true]", "main :is(.row, .notice-row, .node-name)", "main :is(button, a[href], input)"].map((one) => document.querySelector(one)).find(Boolean)?.focus() }, t("Go to the contents")),
    guarded("rail", () => rail(place, places(), comforts()), h("nav", { key: "nav", class: "rail", "aria-label": t("Places") })),
    isAlone ? h("div", { key: "alone", class: "alone" }, halts, own) : h("div", { key: "pane", class: "pane", tabindex: -1, drawn: watch }, halts, guarded(place.id, shown, h("main", { key: "main", class: place.id }))),
    isAlone ? null : own,
    guarded("search", search), guarded("chapter", chapter), guarded("compose", composeWindow), guarded("screen", screenWindow), guarded("sample", sampleWindow), guarded("rules", rulesWindow), guarded("sure", sureWindow), guarded("bar", bar),
    h("p", { key: "aloud", id: "aloud", class: "aloud", role: "status" }, aloud),
  ]);
  sayWhere();
  app.classList.toggle("two", isTwo);
  const row = mark();
  if (row && sought) row.scrollIntoView({ block: "nearest" });
  if (row) sought = false;
  explainAgain();
  keepKey();
  const waiting = places().some(({ isPersonal }) => isPersonal) ? openNotices().length : 0; // so that a tab in the background says it as well
  document.title = (waiting ? `(${waiting}) ` : "") + [t(place.title), scope().zone && zoneName(scope().zone), scope().period, translated(state.boardTitle) || "Swarm"].filter(Boolean).join(", ");
}
/** Said once to whoever doesn't see the page: which place or view stands there now, with the figures of its heading. What changes by itself isn't said, or he would never hear the end of it; so what was said goes again before it is out of date. */
let aloud = "", spokenAt, speaking = 0;
const SPOKEN = 5000;
const whereAt = () => language() + location.search + location.hash.replace(/([?&])open=[^&]*&?/, "$1");
function sayWhere() {
  const at = whereAt();
  if (at === spokenAt || !state.ready) return;
  spokenAt = at;
  aloud = "";
  clearTimeout(speaking);
  speaking = setTimeout(() => { aloud = listing(["main h1", "main [role=tab][aria-selected=true]", "main .headline p"].map((one) => document.querySelector(one)?.innerText.replace(/\s+/g, " ").trim())); redraw(); speaking = setTimeout(() => { aloud = ""; redraw(); }, SPOKEN); }, 700); // as soon as its rows have come
}
/** A page that nobody sees draws nothing; what has come meanwhile stands there with the first look at it. */
const redraw = () => { planned ||= document.hidden ? -1 : requestAnimationFrame(draw); };
document.addEventListener("visibilitychange", () => planned && !document.hidden && draw());
addEventListener("resize", redraw);
/** What a phone has opened over its places has no place on a wide page, and the other way round. */
matchMedia("(max-width: 759px)").addEventListener("change", () => { for (const open of document.querySelectorAll("[popover=auto]:popover-open")) open.hidePopover(); });

/** Empty ground lets a chain go wherever it lies on the page, not only within the picture. */
addEventListener("click", ({ target }) => {
  if (route().params.chain && !route().params.open && target.closest?.("main") && !target.closest(".graph, .chain-bar, a, button, input, select, textarea, label, summary, [popover]")) refine({ chain: undefined });
});
addEventListener("keydown", (event) => {
  const isTyping = event.target.matches?.("input, select, textarea"), isCommand = event.metaKey || event.ctrlKey;
  const isFree = !isTyping && !isCommand && !event.altKey && !document.querySelector("dialog[open]");
  if ((isCommand && event.key === "k") || (event.key === "/" && isFree)) { event.preventDefault(); openSearch(); }
  else if (event.key.toLowerCase() === "n" && isFree && mayOrder()) { event.preventDefault(); openCompose({ type: "order" }); }
  else if (event.key.toLowerCase() === "m" && isFree) { event.preventDefault(); if (route().view === "messages" && !route().params.full) openInline(); else openCompose({ type: lastWritten() }); }
  else if (event.key === "Escape" && isFree && !document.querySelector("[popover]:popover-open") && hush()) return;
  else if (isTyping || document.querySelector("dialog[open], [popover]:popover-open")) return;
  else if (!route().params.open) { if (event.key === "Escape" && route().params.chain) refine({ chain: undefined }); else if (isFree && event.target.closest?.(".node-name")) goOn(event, event.target); }
  else if (event.key === "Escape") refine({ open: undefined });
  else if (isFree && isBeside() && (event.target.closest?.(".node-name") || !event.target.closest?.(".sheet, nav, [role=group], [role=listbox]"))) goOn(event);
});
/** The arrow keys go through the list, and what is open follows; Enter leads into it. In a picture they go from one card to the next one also as long as nothing is open. */
function goOn(event, from = mark()) {
  if (from.matches?.(".node-name") && event.key === "Enter" && !route().params.open) return;
  const to = from && (event.key === "Enter" ? document.querySelector(".sheet .inside") : nextTo(from, event.key));
  if (!to) return;
  event.preventDefault();
  to.focus({ preventScroll: true });
  if (event.key === "Enter") return;
  to.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (route().params.open && to.hash) refine({ open: new URLSearchParams(to.hash.split("?")[1]).get("open") });
}

const scrolled = new Map(), PATIENCE = 350;
let last = route();
/** Another place comes with the scroll place it was left at. While something of it is still on its way the old one stays, for as long as nobody notices. */
const moved = () => {
  const before = last, own = (last = route()), missing = lacking(own), turn = () => turnTo(own, before);
  sought &&= own.params.open === before.params.open;
  if (!missing.length || !state.ready) return turn();
  void Promise.race([Promise.all(missing.map((one) => one.send())), new Promise((done) => setTimeout(done, PATIENCE))]).then(() => { if (last === own) turn(); });
};
function turnTo({ view, params }, before) {
  if (view !== before.view) {
    scrolled.set(before.view, scroller().scrollTop);
    return softly(() => { draw(); scroller().scrollTop = scrolled.get(view) ?? 0; });
  }
  if (hasPage(params) === hasPage(before.params) && params.full === before.params.full) return redraw();
  softly(draw);
}
/** A touch beside what is open puts it away, unless it opens something else. */
app.addEventListener("click", (event) => {
  if (route().params.open && !route().params.full && event.target.closest(".pane") && !event.target.closest("a, button, input, select, textarea, label, summary, canvas, .node, [role=button], [popover]")) refine({ open: undefined });
});
for (const kind of ["hashchange", "popstate", "route"]) addEventListener(kind, moved);
let shown = location.search;
/** Another cut through the swarm: what one saw stays until the new one is there. */
const rescoped = () => {
  if (shown !== location.search) { shown = location.search; load().then(() => { if (state.failed) { state.ready = false; redraw(); } }); }
  moved();
};
addEventListener("scope", rescoped);
addEventListener("popstate", rescoped);
history.scrollRestoration = "manual";
explainAll();
moveWith(flow);
/** Whoever has just signed in on a phone (enter.js) and asked for no place begins with what waits for him, and with the sky only when nothing does. */
let isNew = sessionStorage.getItem("swarm entered") !== null;
sessionStorage.removeItem("swarm entered");
onChange(() => { if (!isNew || !state.ready) return; isNew = false; if (isPhone() && !location.hash && openNotices().length > 0) location.replace("#/notices"); });
onChange(redraw);
setInterval(redraw, 30_000);
begin();
settleIn();
draw();
