import { entered } from "./choice.js";
import { deeds } from "./deed.js";
import { h } from "./dom.js";
import { isInUse } from "./flow.js";
import { guarded } from "./guarded.js";
import { refusal } from "./hub-words.js";
import { family, icon, MODELS, sign, signOf } from "./icons.js";
import { explain, legend } from "./legend.js";
import { inner, room, scroller } from "./pane.js";
import { wideOf } from "./pen.js";
import { actionOf, localTitle, plain, sentence } from "./plain.js";
import { refine, route } from "./route.js";
import { language, learn, moves, t, translated } from "./say.js";
import { LIMITS } from "./limits.js";
import { ask, changed, forget, present, state, taskAt, taskKnown, use, zoneAt } from "./store.js";
import { typeName } from "./types.js";
import { OVER } from "./work.js";
import { ago, count, dayName, effortName, exact, KIND, listing, machineName, ROLE, SESSION, some, TASK, when } from "./words.js";

learn({
  "{machine} can't be reached. What stands here is as old as its last word.": "联系不上 {machine}，这里显示的是它最后一次同步时的内容。",
  "Held back": "未公开", "Held back, {n} letters": "未公开，{n} 字", Fault: "缺陷", Answered: "已答复", "Open question": "待回答", "Whole swarm": "整个Swarm", "{share} of its context is used; at the line a fresh session takes over": "上下文已用{share}；到达竖线处将由新会话接替",
  Context: "上下文", "How much a session holds in mind; at the line a fresh one takes over": "会话当前上下文占用；到达竖线处将由新会话接替", "Something that did not work as it should": "未按预期工作的缺陷", "Goes before everything else": "最高优先级，优先执行", "How often the test sent it back": "测试后被退回的次数",
  "came back: {why}": "退回：{why}", "Nothing here.": "暂无内容。", "This did not come: {why}": "加载失败：{why}", "Asked: {text}": "提问：{text}", Task: "任务", "Try again": "重试", "{n} new": "{n}条新内容",
  "Not open to you": "没有对你开放", "Your rights on this board don't reach that far. Under Team you see what you may do, and can ask for more.": "你在这个看板上的权限看不到这部分内容。在“团队”里可以查看自己的权限，也可以申请更多。", "See your rights": "查看权限",
  "Test of {what}": "测试：{what}", "Brief of {what}": "{what}的任务说明", "Handover of {what}": "{what}的交接", "Coordinator of {what}": "{what}的协调员", Resolve: "修复", Lead: "主管", Filter: "筛选",
});
const said = (text) => (typeof text === "string" ? t(text) : text);
/** Only what is held back says so; a thing without a title says nothing. */
export const HELD = { get tag() { return "i"; }, props: {}, get children() { return [t("Held back")]; } };

const named = new Map(), MADE = /^(Test|Brief|Handover|Coordinator) of (.+)$/s;
/** A title without the paths and numbers that only agents need, and in his language where the hub made it up. */
export function nameOf(title, fallback = "") {
  if (!title) return fallback;
  const key = language() + title;
  if (!named.has(key)) {
    const [, made, what] = MADE.exec(title) ?? [];
    if (named.size > 4000) named.clear();
    named.set(key, made ? t(made + " of {what}", { what: nameOf(what, what) }) : plain(localTitle(title, t)));
  }
  return named.get(key) || fallback;
}
/** What a task, a request, a zone or a file is called in the language of the reader. Every row that has a title is named here, everywhere. */
export const titled = (row, fallback = "") => (language() === "zh" && row?.zh) || nameOf(translated(row?.title), fallback);

export const group = (title, note, ...right) => h("header", { class: "group" }, h("h2", null, said(title)), note !== undefined && note !== null ? h("span", { class: "soft" }, said(note)) : null, right);
/** Nothing to show in a list. What is only on its way says so after a moment, so that nothing blinks when it comes at once. */
export const empty = (text) => h("p", { class: text === "Loading." ? "empty later" : "empty" }, said(text));
/** Nothing to show in a whole place: what is, and what one can do. */
export const blank = (title, text, ...deeds) => h("div", { class: "empty large", key: "blank" }, h("b", null, said(title)), h("p", null, said(text)), deeds);
/** What stands where an answer should be: it is on its way, this reader may not see it, or it went wrong, and then KEY says which question is asked again. */
export function lack({ error, status }, key) {
  if (error === undefined) return empty("Loading.");
  if ([403, 404].includes(status) && !state.owner) return blank("Not open to you", "Your rights on this board don't reach that far. Under Team you see what you may do, and can ask for more.", h("a", { class: "button", href: location.search + "#/team?show=members" }, t("See your rights")));
  return [empty(t("This did not come: {why}", { why: refusal(error) })), key && h("button", { type: "button", class: "button", onclick: () => { forget(key); changed(); } }, h("span", null, t("Try again")))];
}
export const time = (at, tell = (at) => when(at, present())) => h("time", { tip: exact(at) }, tell(at));

/** What is chosen comes into sight by itself where a line is wider than the window, also when its counts come later, until somebody moves the line. */
const inSight = (chosen) => (node) => {
  if (node.chosen === chosen && node.scrollLeft !== node.stands) return;
  const button = node.querySelector("[aria-selected=true]");
  if (button && node.scrollWidth > node.clientWidth) node.scrollLeft = button.offsetLeft - (node.clientWidth - button.offsetWidth) / 2;
  Object.assign(node, { chosen, stands: node.scrollLeft });
};
function goAlong(event) {
  const all = [...event.currentTarget.children], at = all.indexOf(event.target.closest("[role=tab]")), to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[event.key];
  if (at < 0 || to === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  const next = all[(to + all.length) % all.length];
  next.focus();
  next.click();
}
/** Some names side by side of which one holds, {value: name} or {value: {name, note, sign, icon, tip}}. The Tab key comes to that one alone; the arrows, Home and End go along the line and choose. */
const along = (look, label, choices, chosen, choose) => {
  const all = Object.entries(choices), now = Object.hasOwn(choices, chosen) ? chosen : all[0]?.[0];
  return h("div", { class: look, role: "tablist", "aria-label": said(label), onkeydown: goAlong, drawn: inSight(chosen) }, all.map(([value, one]) => h("button", { key: value, type: "button", role: "tab", "aria-selected": String(value === chosen), tabindex: value === now ? 0 : -1, tip: one.tip && t(one.tip), onclick: () => choose(value) },
    one.sign ? sign(one.sign) : null, one.icon ? icon(one.icon) : null, h("span", null, said(one.name ?? one)), one.note !== undefined ? h("small", null, one.note) : null)));
};
/** One choice out of a few that all have room. */
export const tabs = (label, choices, chosen, choose) => along("tabs", label, choices, chosen, choose);
/** A place narrower than SLIM is one for a thumb. The line of a name leaves its facts at least FACTS, and one cut takes CUT at most (style.css); the choice of a time and a side action take about so much. */
const SLIM = 760, FACTS = 200, CUT = 168, TIMES = 290, DEED = 38, LARGE = 30 / 13, PLAIN = 15 / 13;
const flat = (list) => [list].flat(Infinity).filter(Boolean), isTabs = (one) => one.props.class === "tabs", isOn = (cut) => !isTabs(cut) && cut.children[0].props.class.endsWith(" on");
const wideAs = (choices) => Object.values(choices).reduce((sum, one) => sum + 24 + PLAIN * wideOf(String(said(one.name ?? one)), "medium") + (one.sign ? 22 : 0) + (one.note === undefined ? 0 : 8 + wideOf(String(one.note))), 0);
const wideOfCuts = (cuts) => cuts.reduce((sum, { children: [button] }) => sum + Math.min(CUT, button.children.reduce((own, one) => own + 8 + wideOf(one.children.join("")), 16)) + 4, 0);
/** What cuts a place down, side by side; or, FOLDED, one button that holds all of it and says how much is on. */
function wider(cuts, isFolded) {
  if (!cuts.length || !isFolded) return cuts.length ? h("div", { class: "wider", key: "wider" }, cuts) : null;
  const on = cuts.filter(isOn).length;
  return h("div", { class: "wider", key: "wider" }, h("button", { key: "opens", type: "button", class: on ? "button select on" : "button select", popovertarget: "cuts", "aria-haspopup": "dialog" }, h("span", null, t("Filter")), on ? h("small", null, count(on)) : null),
    h("div", { key: "cuts", id: "cuts", class: "menu cuts", popover: "auto", role: "dialog", "aria-label": t("Filter"), ontoggle: entered }, cuts));
}
/**
 * Every place begins with the same two lines, and right below them stands what one came for. The first has its name, the FACTS that one should know now (or one element that takes their room) and at its end what the
 * place is cut down to: the time, the kind, and last the cluster and the zone (CUTS). The second has its VIEWS [label, choices, chosen, choose] with how much each holds, HOW the present one is laid out, its SIDE
 * actions (deed.js) and the key to its signs. Where there is no room in the second line, how it is laid out goes to the first, and where there is none in the first, as on a phone, one button holds it all,
 * the time as well, and the facts show as much of themselves as fits beside the name.
 */
export function opening(title, facts, { cuts, views, how, side } = {}) {
  const name = said(title), all = flat(cuts), times = all.filter(isTabs), own = flat(how), acts = flat(side), wide = inner(), isSlim = room() < SLIM, told = Array.isArray(facts) ? facts.filter(Boolean) : facts, long = LARGE * wideOf(String(name), "bold");
  const isBelow = !isSlim && wideOfCuts(own) <= wide - wideAs(views?.[1] ?? {}) - DEED * (acts.length + 1) - 24, beside = [...(isBelow ? [] : own), ...all.filter((one) => !isTabs(one))];
  return [h("header", { class: isSlim && long > wide / 2 ? "headline long" : "headline", key: "head" }, h("h1", null, name), Array.isArray(told) ? told.length > 0 && h("p", null, told.map((fact) => h("span", null, said(fact)))) : told, !isSlim && times, wider(isSlim ? [...times, ...beside] : beside, isSlim || wideOfCuts(beside) > wide - long - FACTS - (times.length && TIMES))),
    views && h("div", { class: "views", key: "views" }, along("views-list", ...views), isBelow ? wider(own) : null, deeds(acts, legend()))];
}
/** One choice out of many opens as a list. */
export { choice as select } from "./choice.js";
/** Choices that belong to the present view stand in its address. */
export const pick = (key) => (value) => refine({ [key]: value || undefined });

export const link = (ref, text, more = {}) => h("a", { ...more, href: hrefOf(ref) }, text);
/** Everything that can be looked at closely opens beside the place where one is. */
export function hrefOf(ref) {
  const { view, params } = route(), [kind, ...rest] = ref.split("/"), args = new URLSearchParams({ ...params, open: `${kind}/${rest.join("/")}` });
  return `${location.search}#/${view}?${args}`;
}

export const taskName = (id) => { const one = taskAt(id); return titled(one, one ? `T${one.n}` : t("Task")); };
export const zoneName = (id) => (id ? titled(zoneAt(id), id) : t("Whole swarm"));
/** The machine of zone ID can't be reached: what stands here of it is as old as its last word. */
export const asOf = (id) => { const at = zoneAt(id)?.asOf; return at ? h("small", { key: "as of", class: "as-of", tip: t("{machine} can't be reached. What stands here is as old as its last word.", { machine: machineName(zoneAt(id).home) }) }, t("As of {clock}", { clock: when(at) })) : null; };
/** Somebody of the swarm by his name, with the shape of his model as long as he is there. */
export const worker = (name) => h("span", { class: "who" }, name ? family(state.sessions.get(name)?.model) : null, h("span", null, name ?? ""));
export const fill = (share, limit = 70) => share === undefined ? h("span", { class: "fill" }) : h("span", { class: `fill${share >= limit ? " near" : ""}`, tip: t("{share} of its context is used; at the line a fresh session takes over", { share: Math.round(share) + "%" }) }, h("small", null, t("Context")), h("i", { "data-sign": "bar/context", style: `--share: ${Math.min(100, share)}%; --limit: ${limit}%` }), `${Math.round(share)}%`);

explain({ "bar/context": { draw: () => h("span", { class: "fill" }, h("i", { style: "--share: 40%; --limit: 70%" })), name: "Context", says: "How much a session holds in mind; at the line a fresh one takes over" } });

/** What a stretch of a list has in common stands once above it. */
export const stretch = (name, { note, of, href } = {}) => h("h3", { class: "stretch", key: "stretch " + name }, of ? sign(of) : null, href ? h("a", { href }, name) : h("span", null, name), typeof note === "object" ? note : note !== undefined ? h("small", null, note) : null);
/** Puts the day above the rows that belong to it, unless all of them are of today. AT gives the time of what a row shows. */
export const byDay = (at) => (rows, source) => {
  const now = present(), days = source.map((one) => dayName(at(one), now));
  return days.every((one) => one === dayName(now, now)) ? rows : rows.flatMap((row, i) => (days[i] === days[i - 1] ? [row] : [stretch(days[i]), row]));
};

export const taskRow = (one, { zone = false, tell } = {}) =>
  h("a", { key: one.id, class: "row task", href: hrefOf("task/" + one.id) }, sign(one.state),
    h("span", { class: "title marked" }, h("span", { class: "words" }, one.title ? titled(one, KIND[one.type]) : HELD), one.type === "fix" ? h("em", { class: "mark bad", tip: t("Something that did not work as it should") }, KIND.fix) : null, one.priority === 0 ? h("em", { class: "mark warn", tip: t("Goes before everything else") }, t("At once")) : null, one.tries ? h("em", { class: "mark", tip: t("How often the test sent it back") }, some(one.tries, "return")) : null, (one.tags ?? []).filter((id) => id !== "bug" || one.type !== "fix").slice(0, 2).map((id) => h("em", { key: "tag " + id, class: "mark" }, typeName("tag", id)))),
    zone ? h("span", { class: "soft where" }, zoneName(one.zone)) : null, worker(one.owner), time(one.finished ?? one.changed, tell));

/** What somebody works on: his task by its name, otherwise what he was opened for. */
export const workOf = (s) => titled(taskAt(s.task)) || nameOf(s.title, s.name);
/** Somebody who has done what he was given and waits for more: he is still here, but not at work. The lead and the coordinators are never done. */
export const isResting = (s) => !s.ended && s.state === "idle" && !["lead", "coord"].includes(s.role) && (!s.task || OVER.includes(taskAt(s.task)?.state));
/** The posts that somebody holds now, {zone, role}, his main one first. Of whom the hub tells none, such as one that has ended, it is where his session began. */
export function postsOf({ zone, role, posts = [] }) {
  const held = posts.filter((one) => one.state === "held").sort((a, b) => Boolean(b.main) - Boolean(a.main));
  return held.length ? held.map((one) => ({ zone: one.zone, role: one.role })) : [{ zone, role }];
}
/** Who is at what: he himself first, the shape before his name being his model, then his task, and with ISPLACED where he belongs, each post by its zone; how full his context is and when he last moved. */
export const sessionRow = (s, { isPlaced = false } = {}) => {
  const posts = postsOf(s), roles = posts.map(({ zone, role }) => t("{role}, {zone}", { role: ROLE[role] ?? role, zone: zoneName(zone) }));
  return h("a", { key: s.name, class: "row session", href: hrefOf("session/" + s.name) }, signOf(s),
    h("span", { class: "title marked", tip: listing([MODELS[s.model]?.name ?? s.model, effortName(s.effort)]) }, family(s.model), h("b", null, s.name), ["waiting", "blocked", "lost"].includes(s.state) ? h("em", { class: `mark ${s.state === "waiting" ? "warn" : "bad"}` }, SESSION[s.state]) : null),
    h("span", { class: "work" }, s.held ? HELD : titled(taskAt(s.task)) || (["lead", "coord"].includes(s.role) ? ROLE[s.role] : workOf(s))), isPlaced ? h("span", { class: "soft where", tip: roles.join("\n") }, listing([...new Set(posts.map(({ zone }) => zone && zoneName(zone)))])) : null, fill(s.context, s.limit), s.ended ? time(s.ended) : time(s.moved ?? s.since, (at) => ago(at, present())));
};

/** A task that a text speaks of, by its number or its id. Only a number is surely one, so only then its name is asked for. */
export const find = (key) => (typeof key === "number" ? taskAt(key) : taskKnown(key));
/** An event as a person reads it: a task by its title and why it came back, everything else as its sentence. */
function telling(e) {
  if (e.held) return HELD;
  if (e.kind.startsWith("zone.")) return [zoneName(e.zone), h("span", { class: "soft" }, t(actionOf(e.kind)))];
  const task = e.ref?.startsWith("task/") && e.kind.startsWith("task.") && taskAt(e.ref.slice(5));
  if (!task?.title) return sentence(e, t);
  const why = / came back(?: from [\w-]+| \d+ times)?: (.*)$/s.exec(e.text ?? "")?.[1], state_ = e.kind.slice(5);
  return [titled(task), why ? h("span", { class: "soft" }, t("came back: {why}", { why: plain(why) })) : e.kind === "task.done" ? null : h("span", { class: "soft" }, TASK[state_] ?? state_)];
}
const LEVEL = ["", "", "warn", "bad"], LEADS = /^(task|session|message|artifact|run)\//;
export const eventRow = (e, { now = present(), tell = when } = {}) =>
  h(LEADS.test(e.ref) ? "a" : "div", { key: e.seq, class: "row event", href: LEADS.test(e.ref) ? hrefOf(e.ref) : null },
    h("time", { tip: exact(e.at) }, tell(e.at, now)), sign(LEVEL[e.level ?? 0] || e.kind.slice(e.kind.indexOf(".") + 1)), h("span", { class: "title" }, telling(e)));

/**
 * A list that goes on: the next part comes when its end comes into sight, and when it doesn't come that is said there. What is new joins at the top, what has changed changes in its place, and
 * what is gone goes. While somebody reads further down or has his pointer in the list, what is new waits above it and says how much it is. FROM says how the hub is asked for what comes after a row.
 */
const lists = new Map(), PART = LIMITS.part, partOf = (data) => (Array.isArray(data) ? { rows: data, more: data.length === PART } : { rows: data.rows, next: data.page ?? data.next, more: (data.page ?? data.next) != null });
export function endless(key, name, args, { row, cursor, from = (r) => ({ before: cursor(r) }), wrap = (rows) => rows, nothing = "Nothing here." }) {
  const { data, error, status, address } = use(key, name, { ...args, limit: PART });
  let list = lists.get(key);
  if (list?.address !== address) lists.set(key, (list = { address, rows: [], news: new Set(), waiting: [], more: true }));
  if (data && data !== list.head) {
    const { rows, next, more } = partOf(data), own = new Set(rows.map(cursor)), old = new Set(list.rows.map(cursor)), first = rows.findIndex((r) => old.has(cursor(r))), reach = more ? list.rows.findLastIndex((r) => own.has(cursor(r))) : list.rows.length - 1;
    if (!old.size || (first < 0 && more)) Object.assign(list, { waiting: rows, restart: { more, next } }); // it begins, or one was away for so long that nothing of it is known
    else { // above the first known row stands what is new; from there on the new part holds as far down as it goes, and what isn't in it any more is gone
      if (reach === list.rows.length - 1) Object.assign(list, { more, next });
      Object.assign(list, { waiting: first < 0 ? rows : rows.slice(0, first), rows: [...(first < 0 ? [] : rows.slice(first)), ...list.rows.slice(reach + 1)] });
    }
    list.head = data;
  }
  if (list.waiting.length && (!list.rows.length || !isInUse(list.node))) {
    list.news = new Set(list.rows.length ? list.waiting.map(cursor) : []);
    list.rows = list.restart ? list.waiting : [...list.waiting, ...list.rows];
    Object.assign(list, list.restart);
    Object.assign(list, { waiting: [], restart: undefined });
  } else if (list.waiting.length) list.again ??= setTimeout(() => { list.again = undefined; changed(); }, 700);
  const on = () => {
    if (list.asking || !list.more || list.failed) return;
    list.asking = true;
    ask(name, { ...args, ...(list.next === undefined ? from(list.rows.at(-1)) : { page: list.next }), limit: PART }).then((found) => { const { rows, next, more } = partOf(found); list.rows.push(...rows); Object.assign(list, { next, more }); }, (wrong) => { list.failed = wrong.message; })
      .then(() => { list.asking = false; changed(); });
  };
  const drawn = () => list.rows.map((r, i, all) => { const one = guarded(key + " " + cursor(r), () => row(r, i, all)); if (list.news.has(cursor(r))) one.props.class = (one.props.class ?? "") + " arrived"; return one; });
  const toTop = () => { const all = scroller(); all.scrollTo({ top: all.scrollTop + list.node.getBoundingClientRect().top - 140, behavior: moves() ? "smooth" : "instant" }); };
  return h("div", { class: "list", key, flows: true, drawn: (node) => { list.node = node; } }, list.waiting.length ? h("p", { class: "news", key: "news", role: "status" }, h("button", { type: "button", class: "button", onclick: toTop }, icon("up"), h("span", null, t("{n} new", { n: list.waiting.length === PART ? PART + "+" : list.waiting.length })))) : null,
    error ? lack({ error, status }, key)
      : list.rows.length ? wrap(drawn(), list.rows) : typeof nothing === "string" || !data ? empty(data ? nothing : "Loading.") : nothing,
    list.failed ? h("div", { class: "failed", key: "failed" }, t("This did not come: {why}", { why: list.failed }), h("button", { type: "button", class: "button", onclick: () => { list.failed = undefined; on(); changed(); } }, h("span", null, t("Try again"))))
      : list.more && list.rows.length ? h("div", { class: "more-below", key: "more", drawn: (node) => watchEnd(node, on) }) : null);
}
let sight = null;
const ends = new WeakMap();
function watchEnd(node, reached) {
  sight ??= new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) ends.get(e.target)?.(); }, { rootMargin: "900px", scrollMargin: "900px" });
  if (!ends.has(node)) sight.observe(node);
  else if (node.getBoundingClientRect().top < innerHeight + 900) queueMicrotask(reached);
  ends.set(node, reached);
}
