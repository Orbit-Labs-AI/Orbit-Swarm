import { act, administers, may } from "./act.js";
import { answerForm, askerOf, draftOf, headingOf, lateForm, saidAs, saidIn, silence } from "./answer.js";
import { askOf } from "./ask.js";
import { awaySummary } from "./away.js";
import { deed } from "./deed.js";
import { callLine, openBell } from "./device.js";
import { DEEDS, does } from "./deeds.js";
import { enclosed } from "./enclosed.js";
import { h } from "./dom.js";
import { write } from "./keep.js";
import { isInUse } from "./flow.js";
import { guarded } from "./guarded.js";
import { icon, sign } from "./icons.js";
import { wordsOfHub } from "./hub-words.js";
import { explain } from "./legend.js";
import { markdown } from "./markdown.js";
import { holds, isMine, openNotices, pressing } from "./mine.js";
import { blank, byDay, empty, endless, hrefOf, opening, zoneName } from "./parts.js";
import { room } from "./pane.js";
import { requestList } from "./points.js";
import { refine, route } from "./route.js";
import { learn, t, translated } from "./say.js";
import { watch } from "./seen.js";
import { changed, isPast, now, scope, state, taskAt, use } from "./store.js";
import { fold, go, nameOf, titleOf } from "./tell.js";
import { ago, clock, count, exact, listing, machineName, ROLE, some, when } from "./words.js";

learn({
  "For you": "待你处理", "To decide": "待决定", "For reading": "供你阅读", "Your requests": "我的需求", Settled: "已处理", "To read": "阅读", Requests: "需求", Urgent: "紧急", "urgent: {why}": "紧急：{why}",
  "{things} wait for you": "{things}等你答复", "{things} waits for you": "{things}等你答复", "{n} of them hold up {tasks}": "其中 {n} 件挡住{tasks}", "it holds up {tasks}": "挡住{tasks}", "one of them holds up {tasks}": "其中 1 件挡住{tasks}", "# thing": "{n} 件", "# things": "{n} 件", "Nothing waits for you": "没有等你处理的事项", "holds up {tasks}": "挡住{tasks}",
  "What only you can decide, accept or do; whatever holds up work stands first.": "只有你能决定、验收或操作的事项，挡住任务的排在前面。", "Worth knowing. Nobody waits for an answer.": "值得了解的内容，不需要答复。", "What you asked for, and how far each point of it is.": "你提出的需求及每一条的进展。", "What was decided, by you or without you, by day.": "按日查看已经作出的决定，包括没有等你答复就处理的。",
  "Your decision": "需要决定", "Your yes or no": "需要许可", "Your review": "请验收", "Your hands": "需要操作", "To know": "供你阅读", "A choice, or an answer in your own words.": "选择一项，或直接写下答复。", "Exactly one thing that runs only with your yes.": "只有你同意才会执行的一件事。", "A finished request that you accept or send back.": "一项完成的需求，等你通过或退回。", "Something that only you can do by hand.": "只有你本人能完成的操作。",
  "asked by {who}": "{who}提出", "It holds up": "它挡住的任务", "Behind them wait {tasks} more": "它们后面还有{tasks}在等", "Technical details": "技术细节", "Use my words": "改用我写的", "Send it to {who}": "发给{who}", "About “{title}”: {text}": "关于“{title}”：{text}", "Sent your words to {name}": "已将你写的内容发给{name}", "Send them your words": "发送你写的内容", "Sending…": "正在发送…", "{who} has answered: {answer}": "{who}已答复：{answer}",
  "Goes out in a moment: {answer}": "即将生效：{answer}", "Take it back": "收回", "Taking it back": "正在收回", "You asked {who} back: {question}": "你向{who}反问：{question}", "It comes back as soon as {who} has answered.": "{who}答复后会重新出现在这里。", "Put off until {when}": "已推迟到{when}",
  "With {who}, who leads this zone": "正由负责人{who}处理", "You decided at {when}": "你于{when}决定", "{who} decided at {when}": "{who}于{when}决定", "Taken as recommended, because no answer came by {when}": "{when}前没有答复，已按推荐处理", "Answered by a rule of yours at {when}": "{when}按你设定的规则处理", "{who} answered for you at {when}": "{who}于{when}代你答复", "Settled by {who} below you at {when}": "由负责人{who}于{when}处理",
  "Left to {who}, at {when}": "{when}交给{who}决定", "It settled itself at {when}": "{when}已自行解决", "Withdrawn at {when}": "已于{when}撤回", "Now ready: {tasks}": "已可开始：{tasks}", "On its way to {machine}": "正在送往{machine}", "Put it right": "更正", "What you say now replaces the first answer. Whoever has begun already hears of it before the next step.": "新的答复会取代之前的答复；已经开始的 Agent 会在下一步之前收到。", "That wasn't me": "不是我答的", "Taking the answer away": "正在撤销答复", "The answer is taken away, and the agents that gained by it stop until somebody has looked.": "答复会被撤销，因此受益的 Agent 会停下，等待核查。",
  "See what is sent": "查看发送内容", "Choose an entry to read.": "请选择一条查看。", "Nothing to read": "没有需要阅读的内容", "What somebody thinks you should know comes here; whatever stays unread for two weeks goes into the summary.": "其他人认为你应该了解的内容会出现在这里，两周未读则移入汇总。", "Nothing is settled yet": "暂无已处理事项", "Your answers stand here, and so does whatever was decided without you.": "你的答复，以及没有等你就作出的决定，都会显示在这里。",
  "An agent that can't go on without you asks here, with the choices and what follows from each.": "Agent 没有你就无法继续时会在这里提问，并列出选项和各自的后果。", "{n} new": "{n}条新内容", "Look at {what}": "查看{what}", "the file": "文件", "You have read it, {when}": "你于{when}看过", "Not agreed: one said no, at {when}": "{when}有人不同意，未获通过", "It stands in the library as a decision": "已作为决定存入资料库", "It is about": "相关任务", "You can answer as soon as there is a line again.": "连接恢复后即可答复。"
});
DEEDS["notice.undo"] = { sign: "withdraw", name: "Take it back", doing: "Taking it back" };
DEEDS["notice.notyou"] = { sign: "lock", name: "That wasn't me", doing: "Taking the answer away", sure: "The answer is taken away, and the agents that gained by it stop until somebody has looked." };

DEEDS["notice.tell"] = { verb: "send", sign: "messages", name: "Send them your words", doing: "Sending…", done: "Sent your words to {name}", tells: true };

/** The five forms of a notice: what he has to do with it, and by which sign one knows it. */
const FORM = {
  decide: { name: "Your decision", icon: "decide", says: "A choice, or an answer in your own words." }, allow: { name: "Your yes or no", icon: "lock", says: "Exactly one thing that runs only with your yes." }, review: { name: "Your review", icon: "review", says: "A finished request that you accept or send back." },
  act: { name: "Your hands", icon: "act", says: "Something that only you can do by hand." }, read: { name: "To know", icon: "read", says: "Worth knowing. Nobody waits for an answer." }
};
const markOf = (n) => (["settled", "gone"].includes(n.state) ? "settled" : n.form);
explain(Object.fromEntries([...Object.entries(FORM), ["settled", { name: "Settled", icon: "tick", says: "What was decided, by you or without you, by day." }]].map(([id, { name, icon: shape, says }]) => ["mark/notice-" + id, { draw: () => icon(shape), name, says }])));

const VIEWS = {
  wait: { name: "To decide", short: "To decide", tip: "What only you can decide, accept or do; whatever holds up work stands first.", isIn: (n) => n.form !== "read" && ["open", "back"].includes(n.state) && isMine(n) },
  read: { name: "For reading", short: "To read", tip: "Worth knowing. Nobody waits for an answer.", isIn: (n) => n.form === "read" && n.state === "open" && isMine(n) },
  mine: { name: "Your requests", short: "Requests", tip: "What you asked for, and how far each point of it is." }, done: { name: "Settled", short: "Settled", tip: "What was decided, by you or without you, by day." }
};
const isNarrow = () => room() <= 815, chosenOf = (n, answer) => listing([saidAs(n, answer?.choice), answer?.text]);
const isMyWord = (answer) => answer?.by === state.who?.person;
/** An answer that has taken effect is put right by whoever gave it, or by somebody who may change anything there, as long as the hub still leaves something to choose. */
const mayCorrect = (n) => may("settle", n.zone) && (n.options?.length > 0 || n.may?.length !== 0) &&
  (administers(n.zone) || (n.answers ?? []).some((a) => isMyWord(a) && a.rev === n.rev && a.how !== "silence"));

/** What came of it: who decided when, his words, and what that has set going. */
function outcome(n) {
  const answer = n.answers?.at(-1), at = when(n.settled ?? n.changed, now()), who = nameOf(answer?.by ?? n.by), mine = isMyWord(answer), did = n.did ?? {};
  const told = n.state === "gone" ? t("It settled itself at {when}", { when: at }) : n.how === "seen" ? t("You have read it, {when}", { when: at }) : n.how === "vetoed" ? t("Not agreed: one said no, at {when}", { when: at }) : n.how === "silence" ? t("Taken as recommended, because no answer came by {when}", { when: at }) : n.how === "standing" ? t("Answered by a rule of yours at {when}", { when: at }) : n.how === "deputy" ? t("{who} answered for you at {when}", { who, when: at }) : n.how === "below" ? t("Settled by {who} below you at {when}", { who, when: at }) : n.how === "yours" ? t("Left to {who}, at {when}", { who: nameOf(n.by), when: at }) : t(mine ? "You decided at {when}" : "{who} decided at {when}", { who, when: at });
  const on = { ref: "notice/" + n.id, name: headingOf(n), zone: n.zone, word: true }, isOpenAgain = again === n.id, away = [...new Set((did.pending ?? []).map(({ to }) => to))];
  return h("div", { class: "outcome", key: "outcome" }, h("p", { class: "soft" }, told), answer && h("p", { class: "outcome-words" }, chosenOf(n, answer)),
    did.ready?.length > 0 && h("p", null, t("Now ready: {tasks}", { tasks: "" }), did.ready.map((id) => h("span", { key: id, class: "one-of" }, go("task/" + id, titleOf(taskAt(id)))))), away.map((to) => h("p", { key: to, class: "soft" }, t("On its way to {machine}", { machine: machineName(to) }))),
    did.entry && h("p", { key: "entry", class: "soft" }, go("artifact/" + String(did.entry).replace(/^A/, ""), t("It stands in the library as a decision"))),
    n.state === "settled" && !isPast() && !isOpenAgain && h("div", { class: "outcome-deeds" }, n.form !== "read" && mayCorrect(n) && h("button", { type: "button", class: "button", onclick: () => { again = n.id; changed(); } }, t("Put it right")), mine && does("notice.notyou", { id: "N" + n.id }, on)),
    isOpenAgain && [h("p", { class: "soft", key: "replaces" }, t("What you say now replaces the first answer. Whoever has begun already hears of it before the next step.")), answerForm({ ...n, state: "open", isAgain: true, sent: () => { again = undefined; } })]);
}
let again;

/** Between an answer and its effect lie some seconds in which whoever gave it can take it back, on whichever device he is. */
let ends;
const given = (n, answer) => (isMyWord(n.queued) ? t("Goes out in a moment: {answer}", { answer }) : t("{who} has answered: {answer}", { who: nameOf(n.queued.by), answer }));
function going(n) {
  if (ends !== n.queued.due) { ends = n.queued.due; setTimeout(changed, Math.max(0, n.queued.due - now()) + 50); }
  return h("div", { class: "going", key: "going", role: "status", "data-undo": "notice/" + n.id, style: "--left: " + Math.max(0, n.queued.due - now()) + "ms" }, h("p", null, given(n, chosenOf(n, n.queued) || nameOf(n.by))), isMyWord(n.queued) && does("notice.undo", { id: "N" + n.id }, { ref: "notice/" + n.id, zone: n.zone, word: true }));
}

/** Somebody answered while he was still writing: his words stay in their field. They take the place of that answer where he may change it, and go to whoever gave it where he may not. */
function unsaid(n) {
  const draft = draftOf(n), text = draft.text.trim(), answer = n.queued ?? n.answers?.at(-1), who = answer?.by, on = { ref: "notice/" + n.id, zone: n.zone };
  if (!draft.at || !text || !answer || text === answer.text || again === n.id) return null;
  const replace = async () => {
    if (n.queued) await act("notice.undo", { id: "N" + n.id }, { ...on, name: headingOf(n) });
    else { const next = draftOf({ ...n, isAgain: true }); Object.assign(next, { text: draft.text, data: { ...next.data, choice: draft.data.choice, isOwn: true } }); write(next); again = n.id; }
    changed();
  };
  const tell = () => void act("send", { type: "note", to: ["@" + who], text: t("About “{title}”: {text}", { title: headingOf(n), text }), zone: n.zone }, { ...on, as: "notice.tell", name: nameOf(who), draft });
  const mayReplace = n.queued ? isMyWord(n.queued) : mayCorrect(n), mayTell = !isMyWord(answer) && !administers(n.zone) && who !== "hub" && may("send", n.zone); // whoever may change it waits for the end of those seconds
  return lateForm(n, draft, mayReplace ? { name: t("Use my words"), run: () => void replace() } : mayTell ? { name: t("Send it to {who}", { who: nameOf(who) }), run: tell } : undefined);
}

/** The tasks that a notice speaks of, each with how it stands. */
const tasksOf = (ids) => h("ul", { class: "crew" }, ids.slice(0, 12).map((id) => { const one = taskAt(id); return h("li", { key: id }, h("span", { class: "actor" }, sign(one?.state ?? "waiting"), go("task/" + (one?.id ?? id), titleOf(one))), h("small", null, one?.zone && zoneName(one.zone))); }));
/** One notice as he reads it: what is to be decided, why now, the choices with what follows from each, and which tasks wait for it. All of that stands above everything technical. In its own row of
    a narrow list ISINLINE, and its heading and its facts stand above it already. */
function reader(n, isInline = false) {
  const { data } = use("notice", "notice", { id: "N" + n.id, period: scope().period }), full = data?.id === n.id ? { ...n, ...data, state: n.state, rev: n.rev, queued: n.queued, rest: n.rest } : n, { blocks, talk, files, link, detail } = full, isOver = ["settled", "gone"].includes(n.state), asked = talk?.findLast(({ kind }) => kind === "question"), host = link && !link.startsWith("#") ? new URL(link, location.href).host : undefined;
  const who = askerOf(n), role = n.role && ROLE[n.role], held = blocks?.tasks ?? [], about = [...new Set([...(n.about ?? []).filter((ref) => ref.startsWith("task/")).map((ref) => ref.slice(5)), n.data?.task].filter((id) => id && !id.includes("/") && !held.includes(id)))];
  return h("article", { class: "reader", key: "reader " + n.id, "aria-label": headingOf(n), drawn: isOver ? undefined : watch("notice.seen", "N" + n.id) },
    !isInline && h("header", { class: "reader-facts" }, h("b", null, t(isOver ? "Settled" : FORM[n.form]?.name ?? "To know")), n.zone && h("span", null, zoneName(n.zone)), who && h("span", null, t("asked by {who}", { who: role ? listing([nameOf(who), role]) : nameOf(who) })), h("time", { tip: exact(n.at) }, ago(n.at, now()))),
    !isInline && h("h2", null, headingOf(n)), n.urgent && !isOver && h("p", { class: "urgent" }, typeof n.urgent === "string" ? t("urgent: {why}", { why: translated(n.urgent) }) : t("Urgent")), n.why && n.type !== "permission" && h("p", null, saidIn(n, "why")), full.text && h("div", { class: "prose" }, markdown(translated(full.text))),
    files?.map((ref) => enclosed(String(ref))), link && h("p", null, h("a", { class: "button", href: link, target: host ? "_blank" : null, rel: "noreferrer" }, icon("widen"), t("Look at {what}", { what: host ?? t("the file") }))),
    n.type === "telemetry" && !isOver && !isPast() && h("div", { class: "outcome-deeds", key: "telemetry" }, h("a", { class: "button", href: location.search + "#/operations?show=server" }, t("See what is sent")), does("telemetry.off", {}, { word: true, ref: "telemetry" })),
    isOver ? outcome(full) : n.queued ? going(full) : n.state === "back" ? h("div", { class: "outcome", key: "back" }, asked && h("p", null, t("You asked {who} back: {question}", { who: nameOf(n.by), question: asked.text })), h("p", { class: "soft" }, t("It comes back as soon as {who} has answered.", { who: nameOf(n.by) }))) : n.rest > now() ? h("p", { class: "soft", key: "rest" }, t("Put off until {when}", { when: when(n.rest, now()) })) : isPast() ? silence(n) : answerForm({ ...full, sent: () => goOn(n) }) ?? (!state.live && h("p", { class: "soft", key: "later" }, t("You can answer as soon as there is a line again."))),
    (isOver || n.queued) && !isPast() && unsaid(full),
    about.length > 0 && h("section", { key: "about", class: "holds" }, h("h3", null, t("It is about")), tasksOf(about)),
    held.length > 0 && !isOver && h("section", { key: "blocks", class: "holds" }, h("h3", null, t("It holds up"), h("small", null, count(held.length))), tasksOf(held),
      blocks.behind > 0 && h("p", { class: "soft" }, t("Behind them wait {tasks} more", { tasks: some(blocks.behind, "task") }))),
    hasExtraDetail(n, detail) && fold([icon("up"), t("Technical details")], h("div", { class: "prose" }, markdown(n.by === "hub" && !detail.includes("\n") && !/^command:/.test(detail) ? wordsOfHub(detail) : detail)), { key: "detail", cls: "rest" }));
}

/** Whether technical details add anything beyond what a permission card already shows above the buttons. */
function hasExtraDetail(n, detail) {
  if (!detail?.trim()) return false;
  if (n.type !== "permission") return true;
  const shown = (askOf(n)?.rows ?? []).map(([, value]) => String(value ?? "").trim()).filter(Boolean);
  if (!shown.length) return true;
  const rest = detail.replace(/\s+/g, " ").trim();
  const stripped = shown.reduce((s, val) => s.replaceAll(val.replace(/\s+/g, " ").trim(), ""), rest)
    .replace(/(?:命令|目录|位置|工具|command|folder|directory|cwd|workspace|where|tool)\s*[:：]/gi, "").replace(/[\s,，;；·|`*]+/g, "");
  return stripped.length > 0;
}

const select = (n) => { again = undefined; refine({ item: String(n.id) }); };
/** What he has answered lies behind him: the next one that waits stands there at once, and the bar below still takes the answer back. After the last one he sees what came of it. */
function goOn(n) {
  const rest = openNotices().filter(({ id }) => id !== n.id), at = visible?.ids.indexOf(n.id) ?? -1, next = rest.find(({ id }) => visible?.ids.indexOf(id) > at) ?? rest[0];
  if (isNarrow()) refine({ item: "" }); else if (next) select(next);
}
/** An answer among other facts: its last full stop would stand before a comma. */
const inRow = (n, answer) => chosenOf(n, answer).replace(/[。.]$/, "");
/** An entry of the list: its title, and below it what presses, whose it is and since when. */
function line(n, isChosen, i, rows) {
  const isOver = ["settled", "gone"].includes(n.state), { icon: shape, name } = isOver ? { icon: "tick", name: "Settled" } : FORM[n.form] ?? FORM.read, waits = holds(n), at = isOver ? n.settled ?? n.changed : n.at;
  // the list is one stop for the Tab key: the arrows go through it, and Enter leads into what is open beside it
  const onkeydown = (event) => { if (["Enter", "ArrowRight"].includes(event.key) && isChosen && !isNarrow()) { event.preventDefault(); return document.querySelector(".reader :is(input:checked, input, textarea, button)")?.focus(); } const next = rows[i + ({ ArrowDown: 1, ArrowUp: -1 }[event.key] ?? 0)]; if (!next || next === n) return; event.preventDefault(); select(next); requestAnimationFrame(() => document.querySelector(".notice-row[aria-current]")?.focus()); };
  return [h("button", { key: n.id, class: "notice-row", type: "button", "aria-current": isChosen ? "true" : null, tabindex: isChosen || isNarrow() ? 0 : -1, onclick: () => (isChosen && isNarrow() ? refine({ item: "" }) : select(n)), onkeydown },
    h("span", { class: "form", "data-sign": "mark/notice-" + markOf(n), tip: t(name) }, icon(shape)), h("b", null, headingOf(n)),
    h("span", { class: "soft" }, !isOver && (n.urgent || waits > 0) && h("em", { class: "urgent" }, listing([n.urgent && t("Urgent"), waits > 0 && t("holds up {tasks}", { tasks: some(waits, "task") })])), n.queued ? given(n, inRow(n, n.queued)) : listing([isOver && inRow(n, n.answers?.at(-1)), n.state === "back" && t("Ask back"), n.type === "permission" ? nameOf(askerOf(n)) : !isOver && !waits && n.zone && zoneName(n.zone), isOver ? clock(at) : ago(at, now())]))),
  isChosen && isNarrow() && reader(n, true)];
}

let visible;
/** What waits for him, one thing after the other: the list at the left, the one he looks at beside it. While he reads, nothing moves away under his eyes. */
export function notices({ tab, item } = {}) {
  if (!state.notices) return [];
  const waiting = openNotices(), buckets = { wait: state.notices.filter(VIEWS.wait.isIn).sort(pressing), read: state.notices.filter(VIEWS.read.isIn).sort((a, b) => b.at - a.at) }, first = buckets.wait.length || !buckets.read.length ? "wait" : "read", view = Object.hasOwn(VIEWS, tab ?? "") ? tab : first, blocked = waiting.filter((n) => holds(n) > 0), held = blocked.reduce((n, one) => n + holds(one), 0);
  const requests = state.tasks.values().filter((one) => one.type === "request" && !["done", "dropped"].includes(one.state)).toArray(), sizes = { wait: waiting.length, read: buckets.read.length, mine: requests.length }, short = isNarrow();
  let news, rows = buckets[view];
  const key = JSON.stringify([scope().period, view]), isBusy = visible?.key === key && visible.node?.isConnected && (isInUse(visible.node) || document.activeElement?.matches(".reader textarea"));
  if (rows && isBusy && visible.ids.length) { // what comes in while somebody reads waits above the list
    const byId = new Map(rows.map((n) => [n.id, n])), before = visible.ids.map((id) => byId.get(id)).filter(Boolean);
    if (before.length && before.length < rows.length) news = h("button", { type: "button", class: "button", onclick: () => { visible = undefined; changed(); } }, t("{n} new", { n: rows.length - before.length }));
    if (before.length) rows = before;
  }
  // somebody else settled what he is looking at: it stays where it stood, with what came of it, until he chooses another
  const over = item && rows && !rows.some((n) => String(n.id) === item) && state.notices.find((n) => String(n.id) === item && ["settled", "gone"].includes(n.state));
  if (over) rows = rows.toSpliced(Math.max(0, visible?.ids.indexOf(over.id) ?? 0), 0, over);
  const choices = Object.fromEntries(Object.entries(VIEWS).map(([id, { name, short: own, tip }]) => [id, { name: short ? own : name, note: sizes[id] === undefined ? undefined : count(sizes[id]), tip }]));
  const facts = waiting.length > 0 && listing([t(waiting.length === 1 ? "{things} waits for you" : "{things} wait for you", { things: some(waiting.length, "thing") }), held > 0 && (waiting.length === 1 ? t("it holds up {tasks}", { tasks: some(held, "task") }) : t(blocked.length === 1 ? "one of them holds up {tasks}" : "{n} of them hold up {tasks}", { n: count(blocked.length), tasks: some(held, "task") }))]);
  const book = (list, chosen, children) => h("div", { class: "notice-book" + (chosen || !isNarrow() ? "" : " list-only") }, children, !isNarrow() && (chosen ? guarded("notice " + chosen.id, () => reader(chosen)) : h("div", { class: "reader" }, empty("Choose an entry to read."))));
  return [
    opening("For you", (view === first && awaySummary()) || [facts], { views: ["For you", choices, view, (id) => refine({ tab: id, item: undefined })], side: [news, may("bell.set") && deed("notices", "When it calls you", () => void openBell())] }),
    view === "mine" ? requestList(requests) : view === "done" ? settled(item, book) : rows.length ? (() => {
      const chosen = rows.find((n) => String(n.id) === item) ?? (isNarrow() ? undefined : rows[0]);
      return book(rows, chosen, h("section", { class: "notice-list", key, flows: true, "aria-label": t(VIEWS[view].name), drawn: (node) => { visible = { node, key, ids: rows.map((n) => n.id) }; } }, rows.map((n, i) => guarded("notice " + n.id + " in the list", () => line(n, n === chosen, i, rows))), view === first && callLine(held > 0)));
    })() : view === "read" ? blank("Nothing to read", "What somebody thinks you should know comes here; whatever stays unread for two weeks goes into the summary.") : blank("Nothing waits for you", "An agent that can't go on without you asks here, with the choices and what follows from each.")
  ];
}
/** What is over, by day, as far back as somebody scrolls. HOW cuts it down to what was decided without him. */
function settled(item, book) {
  const { how } = route().params, seen = [], list = endless("settled notices", "notices", { state: "settled,gone", ...(how && { how }), period: scope().period }, { row: (n, i, all) => { seen.push(n); return h("div", { key: n.id }, line(n, String(n.id) === item, i, all)); }, cursor: (n) => n.id, wrap: byDay((n) => n.settled ?? n.changed), nothing: blank("Nothing is settled yet", "Your answers stand here, and so does whatever was decided without you.") });
  const chosen = seen.find((n) => String(n.id) === item) ?? (isNarrow() ? undefined : seen[0]);
  return seen.length ? book(seen, chosen, h("section", { class: "notice-list", key: "settled" }, list)) : list;
}
