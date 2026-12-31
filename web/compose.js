import { act, may, mayAct, tryOut, verbs } from "./act.js";
import { tell } from "./bar.js";
import { choice } from "./choice.js";
import { deed, deeds } from "./deed.js";
import { keptAs, sentences } from "./deeds.js";
import { h } from "./dom.js";
import { addressField, control, field, filled, firstWrong, isGiven, isWrong, readersOf, refField, show } from "./form.js";
import { icon } from "./icons.js";
import { decide, draftAt, write } from "./keep.js";
import { kindAt, kinds, nameOfKind, saysOfKind, writtenFields } from "./kinds.js";
import { hrefOf, taskName, zoneName } from "./parts.js";
import { learn, t } from "./say.js";
import { changed, isPast, isUnder, scope, state, taskAt } from "./store.js";
import { bring, isTooLarge, placeOf } from "./upload.js";
import { count, listing, money, size } from "./words.js";

learn({
  Scheduled: "已安排", New: "新建", To: "收件人", Text: "内容", Ends: "结束", "at the latest": "最迟", Send: "发送", "Send to {n}": "发送给 {n} 位收件人", "Sending…": "正在发送…", "The swarm decides": "由 Swarm 决定", "Hand it in": "提交需求", "Settle it": "发布决定", Attach: "附件", "At a time or again": "定时或重复", More: "更多", Close: "关闭",
  "What the swarm should do. A pasted list becomes one point for each line.": "描述需要 Swarm 完成的事项。粘贴清单时，每一行会成为一条需求。", "What you want to say": "写下内容", "What do you want to know?": "写下问题", "What is it about?": "写下要讨论的事", "What holds from now on?": "写下已经确定的事",
  "Write something first.": "请先填写内容。", "Say whom it is for.": "请选择收件人。", "Your own": "自定义", "Kinds of your own": "自定义类型", "Write a message": "写消息", "Write a message or hand in a request": "写消息或提出需求",
  "Goes out": "发出", Again: "重复", "at once": "立即", "at a time": "指定时间", "when a task is done": "某个任务完成后", once: "不重复", "until this task is done": "直到此任务完成", "times at most": "次为上限", "every 30 min": "每 30 分钟", "every 2 h": "每 2 小时", "every day": "每天",
  "It ends early when the missing votes can't change the outcome.": "剩余票数无法改变结果时提前结束。", "A single no stops it; silence counts as no.": "一人不批准即停止；未答复视为不批准。", "Whoever is late is skipped and named in the result.": "超时的站点会被跳过，并在结果中注明。",
  "It wakes {n} at rest.": "会唤醒 {n} 个空闲的 Agent。", "Reading it costs about {cost}.": "全部读完约需 {cost}。", "Reading it takes about {n} tokens.": "全部读完约需 {n} Token。",
  "{n} points": "{n} 条需求", "It becomes {n} points": "将拆成 {n} 条", "Show me the plan before anything begins": "先让我确认计划再开始", "At most": "费用上限", "Wanted by": "希望完成时间", "Request handed in": "需求已提交", "Sent to {n}": "已发送给 {n} 位收件人", Sent: "已发送", "Look at it": "查看",
  "Another window has other words here: “{text}”": "另一个窗口在这里写了不同的内容：“{text}”", "Take those": "使用那份", "Keep mine": "保留当前内容", "Bringing {name}": "正在上传{name}", "{name} did not arrive: {why}": "{name}上传失败：{why}", "is too large": "文件过大", "no answer": "没有回应",
  "Keep it in": "保存到", "Choose a zone": "选择分区", "Choose a zone.": "请选择分区。",
  "Add task": "添加任务", "Task created": "任务已创建", "Task title": "任务标题", Title: "标题",
  "This text is too long for a message. It can go along as a file.": "内容超过消息上限，可以改为附件发送。", "Send it as a file": "改为附件", "The form did not come: {why}": "表单加载失败：{why}", "Enter for a new line, {key} to send": "Enter 换行，{key}发送"
});

const LONGEST = 4000, LAST = "swarm kind";
/** Which of the choices of a single message a person sees at once, and which only when he asks for them. */
const TIMING = ["at", "when", "every", "until", "most"], ENDS = ["need", "due"];
const HINTS = { order: "What the swarm should do. A pasted list becomes one point for each line.", question: "What do you want to know?", vote: "What do you want to know?", decision: "What holds from now on?" };
const ENDINGS = { vote: "It ends early when the missing votes can't change the outcome.", approval: "A single no stops it; silence counts as no.", relay: "Whoever is late is skipped and named in the result." };

/** What the window or the place above the messages has open, apart from the words themselves: those are the draft. */
const shown = { window: undefined, inline: false };
const about = { error: undefined, busy: false, isTimed: false, isMore: false, trial: undefined, asked: undefined };
export const lastWritten = () => localStorage.getItem(LAST) ?? "note";
export const draftOf = (place) => draftAt(place, { type: place === "new" ? undefined : "note", to: undefined, data: {} });
const reset = () => Object.assign(about, { error: undefined, busy: false, isTimed: false, isMore: false, trial: undefined, asked: undefined });

/** Whether this reader may ask for something: the owner anywhere, a member where he may work. */
export const mayOrder = () => !isPast() && (Boolean(state.owner) || may("order", scope().zone));
/** Opens the window for something new: a request, or a message to somebody. What stands there already is kept; only what is given takes its place. */
export function openCompose({ type, to, zone = scope().zone, task, file, request } = {}) {
  if (isPast()) return;
  const draft = draftOf(request ? "request/" + request : "new");
  draft.type = type ?? draft.type ?? lastWritten();
  if (to) draft.to = to;
  draft.data = { ...draft.data, ...(zone && { zone }), ...(task && { task }), ...(request && { request }), ...(file && { file: [...(draft.data.file ?? []), { value: file, name: file }] }) };
  reset();
  shown.window = draft.place;
  changed();
}
const shut = () => { shown.window = undefined; shown.inline = false; reset(); changed(); };

const put = (draft, change) => { Object.assign(draft, change); about.error = undefined; write(draft); consider(draft); changed(); };
const set = (draft, name, value) => put(draft, { data: { ...draft.data, [name]: value } });

/** The zone that a draft is about, if any. A type that holds in a single zone ("core:release") is written there. */
const zoneOf = ({ type, data }) => { const [, own] = /^(?:task\/)?([^:]+):/.exec(type ?? "") ?? []; return own && !isUnder(data.zone, own) ? own : data.zone; };
/** Whom it goes to: as somebody has said, or else as its type says, whose "here" is the zone of the draft. */
const readersOfDraft = (draft, kind) => draft.to ?? (kind.form?.options?.find(({ name }) => name === "to")?.value ?? []).map((one) => (zoneOf(draft) ? one.replace(/^@here\b/, "@" + zoneOf(draft)) : one));
/** What goes to the hub: the verb with its arguments, made of the draft and of what its type says. Only what was given goes along. */
export function callOfDraft(draft, kind = kindAt(draft.type)) {
  const { options = [] } = kind.form ?? {}, { data } = draft, to = readersOfDraft(draft, kind), fields = writtenFields(kind, data), text = draft.text.trim(), taken = verbs.get(kind.verb)?.args.map(({ name }) => name), files = (data.file ?? []).filter((one) => one.value).map((one) => one.value), of = (name) => (isGiven(data[name]) ? { [name]: data[name] } : {});
  const zone = zoneOf(draft) ?? (verbs.has(kind.verb) && !may(kind.verb, "*") ? placeFor(draft, kind.verb) : ""), common = { text, ...(files.length && { file: files }), ...(zone && { zone }), ...of("task") };
  if (kind.id === "order") return ["order", { ...common, ...of("request"), ...(data.look && { look: true }), ...of("budget"), ...filled([{ name: "due", kind: "time" }], data) }];
  const single = filled(options.filter(({ name }) => !taken || taken.includes(name)), data), own = filled(fields, data), rule = (name, task) => (task ? { [name]: task + ".state == 'done'" } : {}); // a type of one's own may have fields of these names
  if (kind.isTask) {
    const line = Object.entries(own).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`);
    return ["task.add", { title: text, zone, type: kind.taskType, ...(line.length && { line }) }];
  }
  if (kind.verb === "decide") return ["decide", { ...common, zone: undefined, to }];
  return ["send", { type: draft.type, ...common, to, ...single, ...rule("when", data.afterTask), ...rule("until", data.untilTask), ...(Object.keys(own).length && { data: own }) }];
}
/** Before the page knows the fields of a type, a draft that has them would go out without them. */
const isKnown = (kind) => Boolean(kind.id === "order" || kind.form || kind.error);
/** What still misses, {name, say}, before anything goes to the hub. */
function missing(draft, kind) {
  if (!draft.text.trim()) return { name: "text", say: t("Write something first.") };
  if (kind.id === "order") return undefined;
  if (kind.isTask) {
    if (!zoneOf(draft)) return { name: "zone", say: t("Choose a zone.") };
    return firstWrong(writtenFields(kind, draft.data), draft.data);
  }
  if (!readersOfDraft(draft, kind).length) return { name: "to", say: t("Say whom it is for.") };
  return firstWrong([...writtenFields(kind, draft.data), ...(kind.form?.options ?? []).filter(({ name }) => isGiven(draft.data[name]))], draft.data);
}

/** While somebody writes, the hub says what would come of it: how many read it, whom it wakes, which points a list has. Nothing is written for that. */
let resting = 0;
function consider(draft) {
  clearTimeout(resting);
  resting = setTimeout(async () => {
    const kind = kindAt(draft.type), [verb, args] = kind.id && draft.text.trim() ? callOfDraft(draft, kind) : [];
    if (!verb || !verbs.get(verb)?.preview || (verb === "send" && !args.to.length)) { about.trial = undefined; return changed(); }
    const asked = (about.asked = {}), reply = await tryOut(verb, args);
    if (about.asked !== asked) return;
    about.trial = reply.status === 200 ? reply : undefined;
    // who can't be reached, or can't open what goes along, is said before he sends it; a file that will move to its readers is no reason yet
    if (reply.error === "right" && (reply.option !== "file" || (draft.data.file ?? []).every((one) => !one.source || one.shelf === shelfOf(draft)))) about.error = { name: reply.option ?? "to", say: reply.say };
    changed();
  }, 600);
}

async function submit(event, draft) {
  event.preventDefault();
  const kind = kindAt(draft.type), lack = missing(draft, kind);
  if (about.busy || !isKnown(kind)) return;
  if (lack) { about.error = lack; show(draft.place, lack.name); return changed(); }
  about.busy = true;
  changed();
  try { await moveFiles(draft); } catch (error) { Object.assign(about, { busy: false, error: { name: "file", say: error.message } }); return changed(); }
  const [verb, args] = callOfDraft(draft, kind);
  const { state: how, reply = {} } = await act(verb, args, { draft, name: draft.text.trim().split("\n")[0].slice(0, 80), isTold: true });
  about.busy = false;
  if (how === "refused") { about.error = { name: reply.option ?? "text", say: reply.say, isLarge: reply.error === "large" }; show(draft.place, about.error.name); return changed(); }
  if (how === "cut") return; // this device keeps nothing any more, and the page is about to go
  if (kind.id !== "order" && !kind.isTask) localStorage.setItem(LAST, draft.type);
  shut();
  if (how === "kept" || how === "unsure") return;
  const kept = keptAs({ state: how, reply });
  if (kept) return tell(...kept);
  const words = kind.id === "order" ? "Request handed in" : kind.isTask ? "Task created" : reply.state === "planned" ? "Scheduled" : reply.readers > 1 ? "Sent to {n}" : "Sent";
  tell(t(words, { n: count(reply.readers) }), reply.id !== undefined && { name: "Look at it", href: hrefOf((kind.id === "order" || kind.isTask ? "task/" : "message/") + reply.id) });
}

/** The zone where an address is at home, as far as the page knows. */
const homeOf = (address) => { const [name] = address.replace(/^@/, "").split("/"), [, n] = /^T(\d+)$/.exec(name) ?? []; return n ? taskAt(Number(n))?.zone : state.sessions.get(name)?.zone ?? (state.zones.has(name) ? name : undefined); };
/** Where VERB is done for this draft: in the zone that it is about or where all its readers are. Otherwise in none, for the whole swarm; whoever has no right there does it in the first zone that lets him. */
function placeFor(draft, verb) {
  const about = zoneOf(draft), zones = new Set(about ? [about] : readersOfDraft(draft, kindAt(draft.type)).map(homeOf)), [own] = zones;
  if (zones.size === 1 && own && may(verb, own)) return own;
  return may(verb, "*") ? "" : Object.keys(state.who?.rights ?? {}).find((zone) => zone !== "*" && may(verb, zone)) ?? "";
}
/** What goes along lies with the work of its readers, or on the shelf of the whole swarm, which every agent of the owner may read. */
const shelfOf = (draft) => placeFor(draft, "write");
/** Makes an entry of the library out of what was brought, and says how a message names it. */
async function shelve({ name, source }, shelf) {
  const { state: how, reply } = await act("write", { where: placeOf(source, shelf || undefined), source, title: name }, { name, isTold: true });
  if (how === "refused" || !reply) throw new Error(reply?.say ?? t("no answer"));
  return { source, shelf, value: "A" + reply.id + "@" + reply.version };
}
/** Whoever is chosen after a file was brought has to be able to open it: it moves to where he is. */
async function moveFiles(draft) {
  const shelf = shelfOf(draft), files = [];
  for (const one of draft.data.file ?? []) files.push(one.source && one.shelf !== shelf ? { ...one, ...(await shelve(one, shelf)) } : one);
  if (files.some((one, i) => one !== draft.data.file[i])) { draft.data = { ...draft.data, file: files }; write(draft); }
}

/** Brings files to the hub at once, so that nobody waits for them when he sends. */
async function attach(draft, files) {
  for (const file of files) {
    const one = { name: file.name, bytes: file.size };
    set(draft, "file", [...(draft.data.file ?? []), one]);
    const end = (change) => set(draft, "file", (draft.data.file ?? []).map((other) => (other === one ? { ...one, ...change } : other)));
    if (isTooLarge(file)) { end({ why: t("is too large") }); continue; }
    try {
      end(await shelve({ name: file.name, source: await bring(file) }, shelfOf(draft)));
    } catch (error) { end({ why: error.message }); }
  }
}
/** What is too long for a message goes along as a file, and its first line stays as the message. */
function asFile(draft) {
  const [first] = draft.text.trim().split("\n"), file = new File([draft.text], "text.md", { type: "text/markdown" });
  put(draft, { text: first.slice(0, 200) });
  void attach(draft, [file]);
}

/** The first line: what it is going to be. Own types stand behind one button, because there may be many. */
function kindLine(draft, all, shut) {
  const own = all.filter((one) => one.isOwn), mine = own.find((one) => one.id === draft.type), pick = (id) => put(draft, { type: id });
  const line = h("div", { class: "kinds", key: "kinds", role: "radiogroup", "aria-label": t("New"), drawn: (node) => { if (node.chosen === draft.type) return; node.chosen = draft.type; node.querySelector("[aria-checked=true]")?.scrollIntoView({ block: "nearest", inline: "center" }); } },
    all.filter((one) => !one.isOwn).map((one) => h("button", { key: one.id, type: "button", role: "radio", "aria-checked": String(one.id === draft.type), onclick: () => pick(one.id) }, nameOfKind(one))),
    own.length > 0 && choice("Kinds of your own", { "": { name: "Your own", note: count(own.length) }, ...Object.fromEntries(own.map((one) => [one.id, { name: nameOfKind(one), note: one.scope && zoneName(one.scope) }])) }, mine?.id ?? "", (id) => id && pick(id)));
  return h("div", { class: "kind-line", key: "kind-line" }, line, shut && deeds(deed("close", "Close", shut)));
}

/** When it closes: after how many answers, and at the latest. Both stand in one line, because they say one thing. */
function endsLine(draft, kind, readers) {
  const all = [...(kind.form?.fields ?? []), ...(kind.form?.options ?? [])], need = all.find(({ name }) => name === "need"), due = all.find(({ name }) => name === "due"), change = (name, value) => set(draft, name, value), errorAt = (name) => (about.error?.name === name ? about.error.say : undefined);
  if (!need && !due) return null;
  const note = ENDINGS[kind.id] && h("span", { class: "soft" }, t(ENDINGS[kind.id])), second = need && due ? h("span", { class: "with", key: "due" }, h("span", { class: "soft" }, t("at the latest")), control(due, draft.data, change, { scope: draft.place }), isWrong(errorAt("due"))) : null;
  return field(need ?? due, draft.data, change, { scope: draft.place, readers, error: errorAt((need ?? due).name), name: t("Ends"), beside: [second, note] });
}
/** Later, again, or after something else: in words, with a task where the hub wants a rule. */
function timing(draft) {
  const { data } = draft, when = isGiven(data.at) ? "at" : data.goes === "when" || isGiven(data.afterTask) ? "when" : data.goes === "at" ? "at" : "", every = data.every ? String(data.every) : "", id = draft.place, change = (more) => put(draft, { data: { ...data, ...more } });
  return [
    h("div", { class: "field", key: "goes", "data-field": "at" }, h("span", { class: "field-name" }, t("Goes out")), h("div", { class: "field-room" }, choice("Goes out", { "": "at once", at: "at a time", when: "when a task is done" }, when, (goes) => change({ goes, at: undefined, afterTask: undefined })),
      when === "at" && h("input", { id: id + "-at", type: "datetime-local", class: "line when", "aria-label": t("Goes out"), value: data.at ?? "", oninput: (event) => change({ at: event.target.value }) }),
      when === "when" && refField(id + "-when", data.afterTask, (value) => change({ afterTask: value }), { kinds: ["task"], label: t("when a task is done") }))),
    h("div", { class: "field", key: "again", "data-field": "every" }, h("span", { class: "field-name" }, t("Again")), h("div", { class: "field-room" }, choice("Again", { "": "once", "30m": "every 30 min", "2h": "every 2 h", "1d": "every day" }, every, (value) => change({ every: value || undefined })),
      every && [h("span", { class: "soft", key: "until" }, t("until this task is done")), refField(id + "-until", data.untilTask, (value) => change({ untilTask: value }), { kinds: ["task"], label: t("until this task is done") }), h("input", { key: "most", id: id + "-most", type: "number", min: 1, max: 1000, class: "line short", "aria-label": t("times at most"), placeholder: "24", value: data.most ?? "", oninput: (event) => change({ most: event.target.value ? Number(event.target.value) : undefined }) }), h("span", { class: "soft", key: "times" }, t("times at most"))])),
  ];
}
/** Where a request goes: the swarm decides, unless somebody knows better. Whoever may hand it in only here and there sees which place it is, because there nobody else decides. */
function whereField(draft) {
  const isFree = may("order", "*"), all = state.zones.values().filter((one) => one.state !== "closed" && may("order", one.id)).map(({ id }) => [id, { name: zoneName(id) }]).toArray().sort(([, a], [, b]) => a.name.localeCompare(b.name));
  if (!all.length) return null;
  return h("div", { class: "field", key: "zone", "data-field": "zone" }, h("span", { class: "field-name" }, t("Zone")), h("div", { class: "field-room" }, choice("Zone", { ...(isFree && { "": "The swarm decides" }), ...Object.fromEntries(all) }, zoneOf(draft) ?? (isFree ? "" : placeFor(draft, "order")), (zone) => set(draft, "zone", zone || undefined))));
}
/** The points that a pasted list has, as the hub reads them, so that somebody sees at once whether it understood him. */
const points = (list) => h("div", { class: "field", key: "points" }, h("span", { class: "field-name" }, t("It becomes {n} points", { n: count(list.length) })), h("ol", { class: "points-read" }, list.slice(0, 40).map((one) => h("li", { key: one.n, style: "--deep: " + (String(one.n).split(".").length - 1) }, h("b", null, one.n), h("span", null, one.words ?? one.text)))));

/** One form for whatever a person writes to the swarm. PLACE names the draft; whoever opens it sees what he had written there. */
export function composer(place, { isWindow, shut } = {}) {
  const draft = draftOf(place);
  draft.type ??= lastWritten();
  const all = kinds(), kind = kindAt(draft.type), { data } = draft, isOrder = kind.id === "order", isTask = Boolean(kind.isTask), isMore = place.startsWith("request/"), fields = writtenFields(kind, data), { error, trial } = about, errorAt = (name) => (error?.name === name ? error.say : undefined), change = (name, value) => set(draft, name, value);
  const to = isOrder || isTask ? [] : readersOfDraft(draft, kind), readers = trial?.readers ?? (to.length === 1 ? readersOf(to[0]) : undefined), own = fields.filter(({ name }) => !ENDS.includes(name)), first = own.filter((one) => one.must || isGiven(data[one.name])), rest = own.filter((one) => !first.includes(one)), isLong = draft.text.length > LONGEST && !isOrder && !isTask, files = data.file ?? [], known = new Set([...own, ...fields].map(({ name }) => name));
  const told = error && !["text", "to", ...(isTask ? ["zone"] : [])].includes(error.name) && !known.has(error.name) && !ENDS.includes(error.name) ? error.say : undefined;
  const cost = trial && !isOrder && !isTask ? [trial.wakes > 0 && t("It wakes {n} at rest.", { n: count(trial.wakes) }), trial.cost > 0 ? t("Reading it costs about {cost}.", { cost: money(trial.cost) }) : trial.tokens > 0 && t("Reading it takes about {n} tokens.", { n: count(trial.tokens) })].filter(Boolean) : [];
  const name = isOrder ? "Hand it in" : isTask ? "Add task" : kind.verb === "decide" ? "Settle it" : readers > 1 ? t("Send to {n}", { n: count(readers) }) : "Send";
  const keys = (event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing) void submit(event, draft); };
  const picker = h("input", { key: "files", type: "file", multiple: true, hidden: true, onchange: (event) => { void attach(draft, [...event.target.files]); event.target.value = ""; } });
  return h("form", { key: "compose " + place, class: "compose", onsubmit: (event) => submit(event, draft), onkeydown: keys, ondragover: (event) => event.preventDefault(), ondrop: (event) => { if (!event.dataTransfer.files.length) return; event.preventDefault(); void attach(draft, [...event.dataTransfer.files]); } },
    draft.other && h("p", { class: "other", key: "other", role: "status" }, h("span", null, t("Another window has other words here: “{text}”", { text: draft.other.text.slice(0, 80) })), h("button", { type: "button", class: "button", onclick: () => { decide(draft, false); changed(); } }, t("Take those")), h("button", { type: "button", class: "button", onclick: () => { decide(draft, true); changed(); } }, t("Keep mine"))),
    !isMore && kindLine(draft, all, shut), !isMore && h("p", { class: "says", key: "says" }, sentences(saysOfKind(all.find((one) => one.id === draft.type) ?? kind))),
    isTask && [whereField(draft), isWrong(errorAt("zone"))],
    !isOrder && !isTask && h("div", { class: "field" + (errorAt("to") ? " wrong" : ""), key: "to", "data-field": "to" }, h("label", { class: "field-name", for: place + "-to" }, t("To")), h("div", { class: "field-room" }, addressField(place + "-to", to, (all) => put(draft, { to: all }), { label: t("To") }), isWrong(errorAt("to")))),
    h("div", { class: "field" + (isOrder ? " whole" : "") + (errorAt("text") ? " wrong" : ""), key: "text", "data-field": "text" }, isOrder ? null : h("label", { class: "field-name", for: place + "-text" }, t(isTask ? "Title" : "Text")), h("div", { class: "field-room" },
      h("textarea", { key: "in", id: place + "-text", rows: isOrder ? 5 : isTask ? 1 : 2, placeholder: t(isTask ? "Task title" : HINTS[kind.id] ?? "What you want to say"), "aria-label": t(isTask ? "Title" : "Text"), value: draft.text, oninput: (event) => put(draft, { text: event.target.value }),
        onpaste: (event) => { const all = [...event.clipboardData.files]; if (all.length) { event.preventDefault(); void attach(draft, all); } }, drawn: (node) => { if (isWindow && !node.wasHere) { node.wasHere = true; requestAnimationFrame(() => { node.focus(); node.setSelectionRange(node.value.length, node.value.length); }); } } }),
      isWrong(errorAt("text")), (isLong || error?.isLarge) && h("p", { class: "field-wrong", key: "long" }, t("This text is too long for a message. It can go along as a file."), " ", h("button", { type: "button", class: "button", onclick: () => asFile(draft) }, t("Send it as a file"))))),
    isOrder && trial?.points?.length > 1 && points(trial.points),
    (about.isMore ? [...first, ...rest] : first).map((one) => field(one, data, change, { scope: place, readers, error: errorAt(one.name) })), !isOrder && endsLine(draft, kind, readers),
    about.isTimed && !isOrder && kind.verb === "send" && timing(draft),
    isOrder && !isMore && about.isMore && [whereField(draft), field({ name: "due", kind: "time", zh: "希望完成时间" }, data, change, { scope: place, name: t("Wanted by") }), h("label", { class: "tick", key: "look" }, h("input", { type: "checkbox", drawn: (node) => { node.checked = Boolean(data.look); }, onchange: (event) => change("look", event.target.checked) }), h("span", null, t("Show me the plan before anything begins")))],
    files.length > 0 && h("ul", { class: "brought", key: "files" }, files.map((one, i) => h("li", { key: i + one.name, class: one.why ? "wrong" : null, "aria-busy": !one.value && !one.why ? "true" : null }, icon("read"), h("span", null, one.why ? t("{name} did not arrive: {why}", { name: one.name, why: one.why }) : one.name), one.bytes ? h("small", null, size(one.bytes)) : null, h("button", { type: "button", class: "quiet", "aria-label": t("Remove {name}", { name: one.name }), onclick: () => change("file", files.toSpliced(i, 1)) }, icon("close"))))),
    kind.error && h("p", { class: "field-wrong", key: "gone", role: "alert" }, t("The form did not come: {why}", { why: kind.error })), told && h("p", { class: "field-wrong", key: "told", role: "alert" }, told),
    error?.name === "file" && files.some((one) => one.source) && h("div", { class: "field", key: "shelf" }, h("span", { class: "field-name" }, t("Keep it in")), h("div", { class: "field-room" }, choice("Keep it in", { "": "Choose a zone", ...Object.fromEntries([...state.zones.keys()].filter((zone) => may("write", zone)).map((zone) => [zone, { name: zoneName(zone) }])) }, data.zone ?? "", (zone) => change("zone", zone || undefined)))),
    h("footer", { key: "foot" }, h("button", { type: "submit", class: "button strong", disabled: about.busy || !isKnown(kind) || files.some((one) => !one.value && !one.why), "aria-busy": about.busy ? "true" : null, tip: t("Enter for a new line, {key} to send", { key: /Mac|iPhone/.test(navigator.platform) ? "⌘Enter" : "Ctrl+Enter" }) }, t(about.busy ? "Sending…" : name)),
      picker, h("button", { type: "button", class: "button quiet-one", onclick: (event) => event.currentTarget.parentNode.querySelector("input[type=file]").click() }, t("Attach")),
      !isOrder && !isTask && kind.verb === "send" && h("button", { type: "button", class: "button quiet-one", "aria-pressed": String(about.isTimed), onclick: () => { about.isTimed = !about.isTimed; changed(); } }, t("At a time or again")),
      (rest.length > 0 || (isOrder && !isMore)) && h("button", { type: "button", class: "button quiet-one", "aria-pressed": String(about.isMore), onclick: () => { about.isMore = !about.isMore; changed(); } }, t("More")),
      cost.length > 0 && h("p", { class: "soft" }, sentences(cost))));
}

export function openInline() { shown.inline = true; changed(); requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById("new-text")?.focus())); }
/** Above the messages: one line as long as nobody writes, then the whole form in its place. */
export function composeLine() {
  if (!mayAct() || (verbs.size && !may("send", scope().zone))) return null; // it stands there before the commands are known, so that the list below it doesn't jump
  const draft = draftOf("new");
  if (!shown.inline || shown.window) return h("button", { type: "button", class: "compose-line", key: "compose", onclick: () => { if (draft.type === "order") draft.type = undefined; openInline(); } }, h("span", null, draft.text.trim() || t("Write a message")), h("kbd", null, "M"));
  return h("section", { class: "compose-place", key: "compose" }, composer("new", { shut: () => { shown.inline = false; reset(); changed(); } }));
}
/** The window for something new, from every page. */
export function composeWindow() {
  const place = shown.window, draft = place && draftOf(place), head = draft?.type === "order" ? t("New request") : t("New"), title = !place ? "" : place.startsWith("request/") ? taskName(place.slice(8)) : listing([head, zoneOf(draft) && zoneName(zoneOf(draft)), draft.data.task && taskName(draft.data.task)]);
  return h("dialog", { key: "compose", class: "window wide", "aria-label": title, onclose: () => shown.window && shut(), onclick: (event) => { if (event.target.localName === "dialog") shut(); }, drawn: (node) => { if (place && !node.open) node.showModal(); else if (!place && node.open) node.close(); } },
    place && [h("header", { key: "head" }, h("h2", null, title), deeds(deed("close", "Close", shut))), composer(place, { isWindow: true })]);
}
