import { choice, place } from "./choice.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { titled, zoneName } from "./parts.js";
import { addressee } from "./said.js";
import { language, learn, t, translated } from "./say.js";
import { changed, now, state, taskKnown, use } from "./store.js";
import { msOf } from "./wire.js";
import { clock, count, listing, SESSION, span as spanOf } from "./words.js";

learn({
  "Ends after": "结束于", "At the latest": "最迟", Choices: "选项", "Rounds at most": "最多轮数", "What it is about": "涉及内容", "Recommended choice": "推荐的选项", "Why you recommend it": "推荐理由", "Answer you suggest": "建议的答复", "Time for each station": "每站时限",
  "Goes out at": "发出时间", "Again after": "重复间隔", "Times at most": "最多次数", "Asks once more after": "再次提醒", Choice: "选择", "I have nothing to add": "我谈完了",
  "how many answers close it": "收到多少答复后结束", "key of a proposed choice": "从上面的选项中选一个", "why the sender recommends that choice": "说明推荐这一项的理由", "suggested answer to a free-text question": "先写出你倾向的答复，对方可以直接采纳", "what can be chosen": "收件人可以选择的内容", "what it is about": "相关的任务、消息或资料",
  "one answer": "一个答复", "half of the answers": "半数答复", "half of the answers, {n}": "半数答复，{n} 个", "all answers": "全部答复", "all answers, {n}": "全部答复，{n} 个", "{n} answers": "{n} 个答复", "a number of its own": "自定数量", "a span of its own": "自定时长",
  "in {span}, {clock}": "{span}后，{clock}", "Add one": "再加一项", "Add one, {n} at most": "再加一项，最多 {n} 项", "Remove {name}": "移除{name}", "Choose an agent": "选择 Agent", "Look for a task, a message or a file": "搜索任务、消息或资料", "a person, a zone, a role or a task": "输入人员、分区、角色或任务",
  "Nothing is called like this.": "没有匹配的结果。", "The hub checks this field.": "由服务器检查。", "Type to find the other {n}.": "还有 {n} 个，继续输入以筛选。",
  "whoever leads {zone}": "{zone}的负责人", "Add the choices first.": "请先添加选项。", "This has to be filled in.": "此项必填。", "At least {n}.": "至少 {n}。", "At most {n}.": "最多 {n}。", "At least {n} of them.": "至少 {n} 项。", "Write a span such as 45m, 3h or 2d.": "请填写时长，例如 45m、3h 或 2d。", "This is no number.": "请填写数字。", "None of the choices.": "不在可选项中。", "Both times are needed.": "请填写开始和结束时间。", from: "从", to: "到",
  "# reader": "{n} 人", "# readers": "{n} 人"
});

/** What the fields of the built-in types are called for a person. A type of one's own brings names of its own. */
const NAMES = { need: "Ends after", due: "At the latest", options: "Choices", rounds: "Rounds at most", subject: "What it is about", recommend: "Recommended choice", because: "Why you recommend it", propose: "Answer you suggest", wait: "Time for each station", at: "Goes out at", every: "Again after", most: "Times at most", remind: "Asks once more after", choice: "Choice", done: "I have nothing to add" };
export const fieldName = (field) => field.title ?? ((language() === "zh" && field.zh) || (NAMES[field.name] ? t(NAMES[field.name]) : field.name.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase())));
const aboutOf = (field) => (field.about ? translated(field.about) : undefined);

/** The date and time of a field with the offset of this place, so that every machine means the same moment. */
export function withOffset(local) {
  const at = new Date(local), minutes = -at.getTimezoneOffset(), two = (n) => String(Math.trunc(Math.abs(n))).padStart(2, "0");
  return local + (minutes < 0 ? "-" : "+") + two(minutes / 60) + ":" + two(minutes % 60);
}
const isGiven = (value) => value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && !value.length);

/**
 * What is wrong with VALUE for FIELD, in one sentence, or nothing. It keeps to the same limits as the hub (modules/type/fields.mjs), so that a mistake shows before anything is sent; the hub
 * checks again and has the last word, also about the kinds that nobody knows here. DATA are the other fields: some choose from them.
 */
export function wrong(field, value, data = {}) {
  if (!isGiven(value)) return field.must && !isGiven(field.value) ? t("This has to be filled in.") : undefined;
  const { kind, min, max } = field, size = { text: () => [...value].length, one: () => [...value].length, list: () => value.length, number: () => Number(value), span: () => msOf(value), count: () => (/^\d+$/.test(value) ? Number(value) : undefined) }[kind]?.();
  if (kind === "span" && Number.isNaN(size)) return t("Write a span such as 45m, 3h or 2d.");
  if ((kind === "number" && !Number.isFinite(size)) || (kind === "count" && !/^(all|[1-9]\d*|(100|[1-9]\d?)%)$/.test(value))) return t("This is no number.");
  const shown = (n) => (kind === "span" ? spanOf(n) : count(n));
  if (size < min) return t(kind === "list" ? "At least {n} of them." : "At least {n}.", { n: shown(min) });
  if (size > max) return t("At most {n}.", { n: shown(max) });
  if (kind === "hours" && !/^\d\d:\d\d-\d\d:\d\d$/.test(value)) return t("Both times are needed.");
  const choices = field.of ? data[field.of] ?? [] : field.choices;
  if (choices && ["one", "text"].includes(kind) && !choices.includes(value)) return t("None of the choices.");
  if (kind === "list" && choices && value.some((one) => !choices.includes(one))) return t("None of the choices.");
  if (kind === "list" && field.each) return value.map((one) => wrong({ kind: field.each.type, ...field.each }, one, data)).find(Boolean);
  return undefined;
}
/** The first wrong field of a form, {name, say}, those first that have to be filled in. */
export const firstWrong = (fields, data) => fields.map((field) => ({ name: field.name, say: wrong(field, data[field.name], data) })).find(({ say }) => say);
/** What is sent of DATA: only what was given and differs from the preset, each in the form in which the hub reads it. */
export function filled(fields, data) {
  const given = {};
  for (const field of fields) {
    const value = data[field.name];
    if (field.none && value === "" && isGiven(field.value)) given[field.name] = field.none; // what was emptied has a word of its own at the hub
    if (!isGiven(value) || JSON.stringify(value) === JSON.stringify(field.value)) continue;
    given[field.name] = field.kind === "number" ? Number(value) : field.kind === "time" && /T\d\d:\d\d(:\d\d)?$/.test(value) ? withOffset(value) : field.kind === "count" && /^\d+$/.test(value) ? Number(value) : value;
  }
  return given;
}

/* What somebody has typed into a field that isn't its value yet, and what a list below it offers. The page is drawn anew all the time, and this stays. */
const typed = new Map();
const wordsAt = (id) => typed.get(id) ?? typed.set(id, { words: "", at: 0, open: false }).get(id);
const focus = (event) => { if (event.target === event.currentTarget) event.currentTarget.querySelector("input")?.focus(); };
const chip = (key, name, drop) => h("span", { class: "chip", key: "chip " + key }, h("span", null, name), h("button", { type: "button", "aria-label": t("Remove {name}", { name }), onclick: drop }, icon("close")));

/** Things that somebody picks: those he has as chips, and a field that finds more. ROWS are {value, name, note, sign, says}; without them the field takes whatever is typed, one with each Enter. */
function picker(id, { label, picked, hint, rows, pick, drop, most = Infinity, isLong, describedby, more }) {
  const own = wordsAt(id), isFull = picked.length >= most, offered = rows ?? [], at = Math.min(own.at, Math.max(0, offered.length - 1)), list = id + "-list";
  const take = (value) => { if (!isGiven(value)) return; Object.assign(own, { words: "", at: 0, open: Boolean(rows) && picked.length + 1 < most }); pick(value); };
  const key = (event) => {
    const { key } = event;
    if (event.isComposing || event.keyCode === 229) return;
    if (key === "Backspace" && !own.words && picked.length) { drop(picked.length - 1); return; }
    if (rows && (key === "ArrowDown" || key === "ArrowUp")) { event.preventDefault(); Object.assign(own, { open: true, at: (at + (key === "ArrowDown" ? 1 : offered.length - 1)) % Math.max(1, offered.length) }); changed(); }
    else if (rows && key === "Escape" && own.open) { event.stopPropagation(); event.preventDefault(); own.open = false; changed(); }
    else if (key === "Enter" && !event.metaKey && !event.ctrlKey && (own.words.trim() || (rows && own.open && offered.length))) { event.preventDefault(); event.stopPropagation(); if (!rows) take(own.words.trim()); else if (offered[at]) take(offered[at].value); }
  };
  return h("div", { class: "picker", onclick: focus },
    picked.map((one, i) => chip(one.value, one.name, () => drop(i))),
    isFull ? null : h("input", { key: "find", id, type: "text", autocomplete: "off", spellcheck: "false", placeholder: hint, "aria-label": label, "aria-describedby": describedby, value: own.words, ...(rows && { role: "combobox", "aria-expanded": String(own.open), "aria-controls": list, "aria-activedescendant": own.open && offered.length ? list + "-" + at : null }),
      oninput: (event) => { Object.assign(own, { words: event.target.value, at: 0, open: Boolean(rows) }); if (!rows && /\n/.test(own.words)) for (const line of own.words.split("\n")) take(line.trim()); changed(); },
      onpaste: (event) => { const all = event.clipboardData.getData("text").split(/\r?\n/).map((one) => one.trim()).filter(Boolean); if (rows || all.length < 2) return; event.preventDefault(); for (const one of all.slice(0, most - picked.length)) pick(one); },
      onfocus: () => { if (rows) { own.open = true; changed(); } }, onblur: () => { own.open = false; if (!rows && own.words.trim()) take(own.words.trim()); changed(); }, onkeydown: key }),
    rows && !isFull ? h("div", { key: "list", id: list, class: "menu options found", popover: "manual", role: "listbox", "aria-label": label, drawn: (node) => { const isOpen = own.open && node.isConnected; if (isOpen) { if (!node.matches(":popover-open")) node.showPopover(); place(node, node.parentNode); node.style.minWidth = ""; } else if (node.matches(":popover-open")) node.hidePopover(); } },
      offered.map((one, i) => h("button", { key: one.value, id: list + "-" + i, type: "button", role: "option", tabindex: -1, "aria-selected": String(i === at), onpointerdown: (event) => { event.preventDefault(); take(one.value); }, onclick: (event) => event.detail === 0 && take(one.value) },
        h("span", null, one.name, one.says ? h("span", { class: "soft" }, " " + one.says) : null), one.note !== undefined ? h("small", null, one.note) : null)),
      offered.length ? (more > 0 ? h("p", { key: "more" }, t("Type to find the other {n}.", { n: count(more) })) : null) : h("p", { key: "none" }, t(isLong ? "Loading." : "Nothing is called like this."))) : null);
}

/** Whom one may write to, with how many read it: whole zones first, then who leads one, then its roles, then single agents. What was typed is looked for in the address and in what it is called. */
const isZone = (address) => state.zones.has(address.slice(1)), rankOf = ({ address }) => (address.endsWith("*") ? 0 : isZone(address) ? 1 : address.includes("/") ? 2 : 3);
export const callOf = (address) => "@" + (isZone(address) ? t("whoever leads {zone}", { zone: zoneName(address.slice(1)) }) : addressee(address));
const SHOWN = 40;
/** Readers of what is addressed to all of LIST together, as far as one knows without the hub: only a single address says it for sure. */
export const readersOf = (address) => use("addresses", "addresses", {}, { every: 15_000 }).data?.find?.((one) => one.address === address)?.readers;
export function addressField(id, list, set, { most = 32, describedby, label } = {}) {
  const own = wordsAt(id), words = own.words.trim().toLowerCase().replace(/^@/, ""), { data } = use("addresses", "addresses", {}, { every: 15_000 }), all = (data?.rows ?? data ?? []).filter((one) => !list.includes(one.address)).map((one) => ({ ...one, name: callOf(one.address) }));
  const found = all.filter((one) => !words || [one.address, one.name, one.title ?? ""].some((text) => text.toLowerCase().includes(words))).sort((a, b) => rankOf(a) - rankOf(b) || a.name.localeCompare(b.name));
  return picker(id, { label, describedby, most, isLong: !data, hint: list.length ? "" : t("a person, a zone, a role or a task"), picked: list.map((address) => { const n = readersOf(address); return { value: address, name: n > 1 ? listing([callOf(address), count(n)]) : callOf(address) }; }),
    rows: found.slice(0, SHOWN).map((one) => ({ value: one.address, name: one.name, says: rankOf(one) < 3 ? "" : titled(one), note: one.readers > 1 ? count(one.readers) : undefined })), more: found.length - SHOWN, pick: (address) => set([...list, address]), drop: (i) => set(list.toSpliced(i, 1)) });
}

const LETTER = { task: "T", message: "#", file: "A", artifact: "A", run: "R", check: "C" };
/** One task, message or file, found by its words or its number. A file is pinned to the version that somebody has seen. */
export function refField(id, value, set, { kinds, label, describedby } = {}) {
  const own = wordsAt(id), words = own.words.trim(), { data } = words.length > 1 ? use("find " + id, "search", { q: words, limit: 12 }, { every: 5000 }) : {}, known = typeof value === "string" && /^T\d+$/.test(value) ? taskKnown(value) : undefined;
  const rows = (data?.rows ?? data ?? []).filter((one) => !kinds || kinds.includes(one.kind === "artifact" ? "file" : one.kind)).map((one) => { const n = one.n ?? one.id, ref = one.ref?.includes("/") || !LETTER[one.kind] ? one.ref ?? String(n) : LETTER[one.kind] + n + (one.version ? "@" + one.version : ""); return { value: ref, name: titled(one, ref), note: ref }; });
  return picker(id, { label, describedby, most: 1, isLong: words.length > 1 && !data, hint: t("Look for a task, a message or a file"), picked: isGiven(value) ? [{ value, name: known ? titled(known, value) : value }] : [], rows: words.length > 1 ? rows : [], pick: set, drop: () => set(undefined) });
}

const inputId = (scope, field) => scope + "-" + field.name;
const line = (field, value, set, { scope, describedby, ...more }) => h("input", { key: "in", id: inputId(scope, field), class: "line", type: "text", value: value ?? "", maxlength: field.max, "aria-describedby": describedby, oninput: (event) => set(event.target.value), ...more });
/** A press on what is chosen takes it back, but for a field that needs an answer. */
const segments = (choices, value, set, { label, names = {}, isNeeded }) => h("div", { class: "segments", role: "radiogroup", "aria-label": label }, choices.map((one) => h("button", { key: one, type: "button", role: "radio", "aria-checked": String(one === value), onclick: () => set(one === value && !isNeeded ? undefined : one) }, h("span", null, t(names[one] ?? one)))));
const SPANS = ["10m", "30m", "2h", "1d"], UNITS = [["d", 86_400_000], ["h", 3_600_000], ["m", 60_000], ["s", 1000]];
/** A span as somebody types it: "90m", "4h". The hub gives it in milliseconds. */
const shortest = (ms) => { const [unit, size] = UNITS.find(([, size]) => ms >= size && ms % size === 0) ?? ["ms", 1]; return ms / size + unit; };
/** A few usual values, and one of one's own beside them. */
function usual(field, value, set, { scope, label, describedby }, known, isUsual) {
  const id = inputId(scope, field), own = wordsAt(id), isOwn = own.open || (isGiven(value) && !isUsual), choices = { ...(field.empty && { "": field.empty }), ...known };
  return h("span", { class: "usual" }, choice(label, { ...choices, own: field.kind === "span" ? "a span of its own" : "a number of its own" }, isOwn ? "own" : String(value ?? ""), (one) => { own.open = one === "own"; set(one === "own" ? undefined : one); }),
    isOwn ? h("input", { key: "own", id, class: "line short", type: "text", inputmode: field.kind === "span" ? null : "numeric", "aria-label": label, "aria-describedby": describedby, placeholder: field.kind === "span" ? "45m" : "3", value: value ?? "", drawn: (node) => { if (own.open && !node.wasHere) { node.wasHere = true; node.focus(); } }, oninput: (event) => set(event.target.value.trim()) }) : null);
}

/** Who can take work on: whoever is idle comes first and whoever is stopped by something last, among the others those of the same zone first. */
const able = ({ zone, not = [] }) => state.sessions.values().filter((one) => !one.ended && !["lead", "coord"].includes(one.role) && !not.includes(one.name)).toArray().sort((a, b) => (b.state === "idle") - (a.state === "idle") || (b.state === "working") - (a.state === "working") || (b.zone === zone) - (a.zone === zone) || (a.name < b.name ? -1 : 1));
/** How each kind of a field is filled in. A kind that nobody knows here is a line of text that the hub checks, so a new kind never breaks a form. */
const CONTROLS = {
  text: (field, value, set, more) => (field.of ? CONTROLS.one(field, value, set, more) : field.max > 120
    ? h("textarea", { key: "in", id: inputId(more.scope, field), rows: 2, value: value ?? "", maxlength: field.max, "aria-describedby": more.describedby, oninput: (event) => set(event.target.value) }) : line(field, value, set, more)),
  number: (field, value, set, more) => line(field, value, set, { ...more, type: "number", class: "line short", min: field.min, max: field.max, maxlength: null, step: "any" }),
  flag: (field, value, set, more) => h("label", { class: "tick" }, h("input", { id: inputId(more.scope, field), type: "checkbox", "aria-describedby": more.describedby, drawn: (node) => { node.checked = Boolean(value); }, onchange: (event) => set(event.target.checked) }), h("span", null, aboutOf(field) ?? fieldName(field))),
  one: (field, value, set, more) => { const choices = (field.of ? more.data[field.of] : typeof field.choices === "function" ? field.choices(more.data) : field.choices) ?? [], { names } = field; return !choices.length ? h("small", { key: "in" }, t("Add the choices first.")) : choices.length <= 5 ? segments(choices, value, set, { ...more, names, isNeeded: field.must }) : choice(more.label, Object.fromEntries(choices.map((one) => [one, names?.[one] ?? one])), value ?? "", set); },
  list: (field, value = [], set, more) => (field.each?.type === "address" ? addressField(inputId(more.scope, field), value, set, { ...more, most: field.max }) : picker(inputId(more.scope, field), { ...more, most: field.max, picked: value.map((one) => ({ value: one, name: one })), hint: t(field.max ? "Add one, {n} at most" : "Add one", { n: field.max }), pick: (one) => { if (!value.includes(one)) set((value = [...value, one])); }, drop: (i) => set(value.toSpliced(i, 1)) })),
  count: (field, value, set, more) => { const all = more.readers, half = all && Math.ceil(all / 2), names = { 1: "one answer", "50%": half ? t("half of the answers, {n}", { n: half }) : "half of the answers", all: all ? t("all answers, {n}", { n: all }) : "all answers" }; return usual(field, value, set, more, names, String(value) in names); },
  time: (field, value, set, more) => line(field, value?.slice?.(0, 16), set, { ...more, type: "datetime-local", class: "line when", maxlength: null, min: new Date(now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) }),
  hours: (field, value, set, more) => {
    const [from = "", to = ""] = value?.split("-") ?? [], put = (...both) => set(both.some(Boolean) ? both.join("-") : ""), at = (id, name, own, change) => h("input", { key: name, id, type: "time", class: "line hour", "aria-label": more.label + ", " + t(name), "aria-describedby": more.describedby, value: own, oninput: (event) => change(event.target.value) });
    return h("span", { class: "usual" }, at(inputId(more.scope, field), "from", from, (one) => put(one, to)), "–", at(inputId(more.scope, field) + "-to", "to", to, (one) => put(from, one)), h("small", null, aboutOf(field)));
  },
  span: (field, value, set, more) => {
    const own = msOf(value), preset = msOf(field.value), all = SPANS.some((one) => msOf(one) === preset) || !(preset > 0) ? SPANS : [...SPANS, shortest(preset)].sort((a, b) => msOf(a) - msOf(b));
    const usuals = all.filter((one) => !(msOf(one) < field.min || msOf(one) > field.max)), known = usuals.find((one) => msOf(one) === own), names = Object.fromEntries(usuals.map((one) => [one, field.name === "due" ? t("in {span}, {clock}", { span: spanOf(msOf(one)), clock: clock(now() + msOf(one)) }) : spanOf(msOf(one))]));
    return usual(field, known ?? (typeof value === "number" ? shortest(value) : value), set, more, names, Boolean(known));
  },
  ref: (field, value, set, more) => refField(inputId(more.scope, field), value, set, { ...more, kinds: field.kinds }),
  person: (field, value, set, more) => choice(more.label, Object.fromEntries((use("people", "people", {}, { every: 60_000 }).data?.rows ?? []).filter((one) => one.name !== state.who?.person).map((one) => [one.name, { name: one.title ?? one.name }])), value ?? "", set),
  agent: (field, value, set, more) => choice(more.label, { "": { name: "Choose an agent" }, ...Object.fromEntries(able(field).map((one) => [one.name, { name: one.name, note: SESSION[one.state] ?? "" }])) }, value ?? "", set),
  address: (field, value, set, more) => addressField(inputId(more.scope, field), value ? [value] : [], ([one]) => set(one), { ...more, most: 1 })
};
/** What fills in one field: with its value, or its preset as long as nobody has chosen another one. */
export const control = (one, data, set, { scope = "field", readers, error, name = fieldName(one) } = {}) => (CONTROLS[one.kind] ?? line)(one, data[one.name] ?? one.value, (next) => set(one.name, next), { scope, data, readers, label: name, describedby: error ? inputId(scope, one) + "-wrong" : undefined });
export const isWrong = (error, id) => (error ? h("p", { class: "field-wrong", key: "wrong", id, role: "alert" }, error) : null);
/** The same with its name before it. ERROR stands below and says what would be right, BESIDE is what belongs into the same line. A field may warn of what somebody has chosen. */
export function field(one, data, set, { beside, ...more } = {}) {
  const { scope = "field", error, name = fieldName(one) } = more, id = inputId(scope, one), warning = one.warns?.(data[one.name] ?? one.value);
  return h("div", { class: "field" + (error ? " wrong" : ""), key: "field " + one.name, "data-field": one.name }, h("label", { class: "field-name", for: id, tip: one.kind === "flag" ? undefined : aboutOf(one) }, name),
    h("div", { class: "field-room" }, control(one, data, set, more), beside, Object.hasOwn(CONTROLS, one.kind) ? null : h("small", null, t("The hub checks this field.")), warning && h("p", { class: "field-warns", key: "warns", role: "status" }, t(warning)), isWrong(error, id + "-wrong")));
}
/** Puts the cursor where something is wrong. */
export const show = (scope, name) => requestAnimationFrame(() => { const node = document.querySelector(`[data-field="${CSS.escape(name)}"]`); (document.getElementById(scope + "-" + name) ?? node?.querySelector("input, textarea, button"))?.focus(); node?.scrollIntoView({ block: "nearest" }); });
export { isGiven };
