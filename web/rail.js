import { leads, waiting } from "./act.js";
import { cutSince } from "./bar.js";
import { openChapter, openJoin } from "./chapter.js";
import { entered, walk } from "./choice.js";
import { h } from "./dom.js";
import { guarded } from "./guarded.js";
import { mayStop, stop, stopName } from "./halts.js";
import { icon, sign } from "./icons.js";
import { mayOrder, openCompose } from "./compose.js";
import { isPhone } from "./pane.js";
import { amounts, partsBy } from "./parted.js";
import { choose, route } from "./route.js";
import { learn, moves, t } from "./say.js";
import { openSearch } from "./search.js";
import { changed, finishedHours, isPast, now, present, scope, slice, state, use } from "./store.js";
import { about, amount, clock, count, days, exact, listing, machineName, money, percent, some } from "./words.js";

learn({
  "Offline since {clock}": "{clock}起离线", "Time and machine": "时间与机器",   Search: "搜索", "New request": "新建需求", Time: "时间", Now: "现在", Past: "历史", Live: "实时", Offline: "已断开", Loading: "载入中", "As of {clock}": "截至{clock}", "It ended on {when}": "结束于{when}",
  "The page follows the swarm as it happens": "页面随Swarm实时更新", "Which stretch of time and which machine every page shows": "选择时间阶段和机器，所有页面随之切换",
  "Say what you need; the swarm plans it, does it and shows you the result": "描述需求，Swarm会规划、执行并交付结果。", "Tasks that are not finished yet": "尚未完成的任务",
  "{n} finished": "完成 {n}", "Finished from {from} to {to}: {n}": "{from}–{to} 完成 {n} 个", "Finished in the last 24 hours": "最近 24 小时完成的任务", "Finished in this chapter": "这个阶段完成的任务",
  "{n} tokens": "{n} Token", "Tokens of today": "今天的 Token 用量", "Tokens of this chapter": "这个阶段的 Token 用量", "{account}: {share} of its allowance is used, new at {when}": "{account} 的额度已用 {share}，{when} 重置", Allowance: "额度",
});
const HOUR = 3_600_000, NEAR = 0.9;

/** The public page lives on a machine of its own; when the line to the swarm breaks it says from when its data are. */
const STALE = 120_000;
function standing() {
  if (isPast()) return [sign("closed"), h("span", { tip: t("It ended on {when}", { when: exact(state.range.to) }) }, t("Past"))];
  if (state.heard && now() - state.heard > STALE) return [sign("warn"), t("As of {clock}", { clock: clock(state.heard) })];
  return cutSince() ? h("span", { class: "lost" }, sign("warn"), t("Offline")) : state.ready && (state.live || state.lost) ? h("span", { class: "live", tip: t("The page follows the swarm as it happens") }, t("Live")) : t("Loading");
}

/** The state of the whole on one card: the time one looks at, what was finished when, and what it took. Whoever wants the rail bare puts it away. */
const CARD = "swarm card";
export const hasCard = () => localStorage.getItem(CARD) !== "off";
export function turnCard() { localStorage.setItem(CARD, hasCard() ? "off" : "on"); changed(); }
function whole() {
  if (!hasCard()) return null;
  const { period, machine } = scope(), to = present(), bars = finishedHours(), [from, step] = isPast() ? [state.range.from, (to - state.range.from) / bars.length] : [(Math.floor(to / HOUR) + 1 - bars.length) * HOUR, HOUR], midnight = new Date(to).setHours(0, 0, 0, 0);
  const most = Math.max(1, ...bars), done = bars.reduce((sum, n) => sum + n, 0), figures = use("rail used", "figures", { names: state.owner ? "tokens,cost" : "tokens", ...slice(), since: isPast() ? state.range.from : midnight, until: isPast() ? state.range.to : undefined, step: "day" }, { every: 30_000, isAside: true }).data?.figures, [tokens, cost] = ["tokens", "cost"].map((name) => Number(figures?.find((one) => one.name === name)?.value ?? 0));
  const full = state.accounts?.filter((a) => !a.off).flatMap((a) => a.windows.map((w) => ({ ...w, account: a.account }))).sort((a, b) => b.used - a.used)[0];
  return h("section", { key: "whole", class: "rail-card" },
    h("div", { class: "rail-now" }, h("button", { type: "button", class: "rail-time", popovertarget: "scope", tip: t("Which stretch of time and which machine every page shows") }, h("b", null, period ?? standing()), h("small", null, period ? days(state.range.from, state.range.to) : machine ? machineName(machine) : "")),
      stopSign({ isNamed: true })),
    h("div", { class: "rail-bars", role: "img", "aria-label": listing([t(isPast() ? "Finished in this chapter" : "Finished in the last 24 hours"), count(done)]) }, bars.map((n, i) => h("i", { key: i, class: n ? null : "none", style: `--n: ${(n / most).toFixed(3)}`, tip: t("Finished from {from} to {to}: {n}", { from: clock(from + i * step), to: clock(from + (i + 1) * step), n }) }))),
    h("p", { class: "rail-sums" }, h("a", { href: location.search + "#/tasks?show=list&only=done", tip: t(isPast() ? "Finished in this chapter" : "Finished in the last 24 hours") }, t("{n} finished", { n: count(done) })),
      tokens ? h("a", { href: location.search + "#/stats?tab=tokens", tip: listing([t(isPast() ? "Tokens of this chapter" : "Tokens of today"), cost ? money(cost) : ""]) }, t("{n} tokens", { n: amount(tokens) })) : null),
    full && !isPast() ? h("a", { class: "rail-allowance" + (full.used >= NEAR ? " near" : ""), href: location.search + "#/operations?show=limits", tip: t("{account}: {share} of its allowance is used, new at {when}", { account: full.account, share: percent(full.used), when: full.resets ? clock(full.resets) : "" }) }, h("small", null, t("Allowance")), h("i", { style: "--share: " + percent(full.used) }), h("small", null, percent(full.used))) : null);
}

const shut = () => document.getElementById("scope").hidePopover();
let isMenuOpen = false;
/** Time and machine apply across the board. */
function scopeMenu({ zone, period, machine }, place) {
  const rows = isMenuOpen && place.of ? amounts(place.of, place.in) : [], sizes = (key, chosen) => { const parts = partsBy(rows.filter((r) => !chosen[1] || r[chosen[0]] === chosen[1]), key).filter((p) => p.value), most = Math.max(1, ...parts.map((p) => p.n)); return new Map(parts.map((p) => [p.value, { note: about(p.n), share: p.n / most }])); };
  const choice = (key, title, note, isChosen, change, { keep = false, share } = {}) => h("button", { key, type: "button", "aria-current": isChosen ? "true" : null, style: share === undefined ? null : "--share: " + share.toFixed(3), onclick: () => { shut(); choose(change, { keep }); } }, isChosen ? icon("tick") : h("span"), h("span", null, t(title)), h("small", null, note));
  const deed = (key, act, title, kind = "aside") => h("button", { type: "button", key, class: kind, onclick: () => { shut(); act(); } }, icon(key), h("span", null, t(title))), macs = sizes("machine", ["zone", zone]), ids = [...new Set([...state.machines.keys(), machine].filter(Boolean))];
  return h("div", { id: "scope", class: "menu", popover: "auto", key: "scope", ontoggle: (event) => { isMenuOpen = event.newState === "open"; entered(event); changed(); }, onkeydown: walk },
    h("p", null, t("Time")), choice("now", "Now", "", !period, { period: null }),
    state.periods.toReversed().map((p) => choice("p" + p.name, p.name, days(p.start, p.end), period === p.name, { period: p.name, zone: null })),
    period ? leads("*", "chapter.reopen") && deed("join", () => openJoin(period), "Join it to the present again") : leads(zone ?? "*") && deed("cut", openChapter, "Close off the history"), !period && mayStop() ? deed("pause", stop, stopName(), "aside in-card") : null,
    ids.length < 2 && !machine ? null : [h("p", { key: "machines" }, t("Machines")), choice("both", "All machines", "", !machine, { machine: null }, { keep: true })], (ids.length < 2 && !machine ? [] : ids).map((id) => choice("m" + id, machineName(id), macs.get(id)?.note ?? "", machine === id, { machine: id }, { keep: true, share: macs.get(id)?.share })));
}

/** What the reader sets for himself: a sign alone on the rail, where the small dark window says its name, and a line of the menu on a phone. */
const asSign = ({ name, sign: own, act, isOn, isAside }) => h("button", { type: "button", class: "quiet" + (isAside ? " only" : ""), "aria-label": t(name), "data-tip": t(name), "aria-pressed": isOn === undefined ? null : String(isOn), onclick: act }, own);
const asLine = ({ name, sign: own, act, isOn }) => h("button", { type: "button", role: isOn === undefined ? "menuitem" : "menuitemcheckbox", "aria-checked": isOn === undefined ? null : String(isOn), onclick: act }, own, h("span", null, t(name)));
/** So many places have room at the lower edge of a phone; the others wait behind More. */
const THUMB = 4;
/** To stop everything, or the zone that one looks at, takes two presses from every page. The button stands in the card with its name; where that isn't shown its sign stands beside what belongs to the reader (rail.css). */
const stopSign = ({ isNamed } = {}) => !isPast() && mayStop() && h("button", { key: "stop", type: "button", class: "quiet rail-stop", "aria-label": stopName(), tip: isNamed ? undefined : stopName(), onclick: () => void stop() }, icon("pause"), isNamed && h("span", null, stopName()));
/**
 * The rail: the one deed that counts, the places, and the swarm itself while it works: how far each zone is, and what one looks at. PLACE is
 * where one is, PLACES are all, COMFORTS what belongs to the reader. Where there is little room the places stay and the rest waits in a menu.
 */
export function rail(place, places, comforts) {
  const { zone, machine, period } = scope(), isBusy = state.live && state.sessions.values().some((s) => s.state === "working");
  const { of } = route().params, cut = cutSince(), held = cut ? waiting().filter((one) => one.state === "kept").length : 0, card = state.ready ? guarded("card", whole) : null;
  const path = id => location.search + "#/" + id + (of && ["tasks", "messages", "library", "team", "stats"].includes(id) ? "?of=" + encodeURIComponent(of) : "");
  return [
    h("p", { class: "brand" }, h("span", { class: "mark" + (isBusy && moves() ? " busy" : "") + (place.id === "overview" ? " rests" : ""), "aria-hidden": "true" }), h("b", null, "Swarm"), h("span", { class: "fresh" }, standing())),
    cut && h("p", { class: "cut-off", key: "cut", role: "status" }, sign("warn"), h("span", null, t("Offline since {clock}", { clock: clock(cut) })), h("span", { class: "brief", "aria-hidden": "true" }, clock(cut)), held > 0 && h("small", null, some(held, "act waits", "acts wait"))),
    h("button", { class: "scope", type: "button", popovertarget: "scope", "aria-label": listing([t("Time and machine"), period ?? t("Now"), machine && machineName(machine)]), tip: t("Which stretch of time and which machine every page shows") },
      h("span", null, period ?? t("Now"), machine && h("small", null, machineName(machine))), icon("scope")),
    scopeMenu({ zone, period, machine }, place),
    h("button", { type: "button", key: "search", class: "deed find", "aria-label": t("Search"), onclick: () => openSearch() }, icon("search"), h("span", null, t("Search"), h("kbd", null, "/"))),
    mayOrder() ? h("button", { type: "button", key: "order", class: "button strong new-request", "aria-label": t("New request"), tip: t("Say what you need; the swarm plans it, does it and shows you the result"), onclick: () => openCompose({ type: "order" }) }, icon("plus"), h("span", null, t("New request")), h("kbd", null, "N")) : null,
    h("div", { class: "places", key: "places" }, places.map(({ id, title, count: size, alert, tip }, i) => h("a", { key: id, class: "rail-row" + (alert && size() ? " alert" : "") + (i >= THUMB ? " beyond" : ""), href: path(id), "aria-current": place.id === id ? "page" : null }, icon(id), h("span", null, t(title)), h("small", { tip: tip && t(tip) }, about(size?.())))),
      h("button", { key: "more", type: "button", class: "rail-row more-places", popovertarget: "more-places", "aria-current": places.indexOf(place) >= THUMB ? "page" : null }, icon("more"), h("span", null, t("More")))),
    h("div", { id: "more-places", key: "more places", class: "menu", popover: "auto", role: "menu" }, places.slice(THUMB).map(({ id, title, count: size }) => h("a", { key: id, role: "menuitem", href: path(id), "aria-current": place.id === id ? "page" : null, onclick: () => document.getElementById("more-places").hidePopover() }, icon(id), h("span", null, t(title)), h("small", null, about(size?.())))),
      isPhone() ? [card, h("hr", { key: "line" }), comforts.filter(({ isAside }) => isAside).map(asLine)] : null),
    isPhone() ? null : card,
    h("div", { class: "comforts", key: "comforts" }, stopSign(), comforts.map(asSign))];
}
