import { act, tryOut } from "./act.js";
import { whyNot } from "./bar.js";
import { deed, deeds } from "./deed.js";
import { DEEDS } from "./deeds.js";
import { h } from "./dom.js";
import { select, tabs, titled, zoneName } from "./parts.js";
import { choose } from "./route.js";
import { learn, t } from "./say.js";
import { changed, state } from "./store.js";
import { count, day, listing, some } from "./words.js";

learn({
  "Close off the history": "封存阶段", "What is finished goes into a chapter of its own with everything that belongs to it. Lists, search, statistics and agents then begin anew; the chapter stays readable and can be joined again at any time.": "已完成的任务连同消息、文件、会话、日志和用量将封存为独立阶段；列表、搜索、统计和Agent随之从新起点开始。封存阶段随时可查，也可重新并回。",
  "Name of the chapter": "阶段名称", "What it takes in": "封存范围", Everything: "全部", "Some zones": "部分分区", "One request": "一个需求", Request: "需求", "Goes into the chapter": "将封存", "stays open": "继续保留", "Close it off": "确认封存", Cancel: "取消", Close: "关闭", "Working out what belongs to it.": "正在统计封存范围。", "Nothing finished belongs to it yet.": "该范围内暂无已完成内容。", "Choose at least one zone.": "请至少选择一个分区。", "{n} open tasks stay": "{n}个未完成任务保留在当前阶段", "New ground": "新的起点", "New sessions read this first. It can stay empty.": "之后新开的会话会先读这段话，可以留空。", "until {day}": "截至{day}",
  "Join it to the present again": "并回当前", "Join “{name}” to the present again?": "确定将“{name}”并回当前？", "Its tasks, messages, files and sessions stand in every list, in search and in the statistics again, and agents read them again. You can close it off anew at any time.": "该阶段的任务、消息、文件和会话将重新出现在列表、搜索和统计中，并恢复为Agent可见。之后随时可再次封存。", "Comes back": "将并回", "Join it": "并回当前",
  "Close off": "封存", "Closing off": "正在封存", "Closed off “{name}”": "已封存“{name}”", Join: "并回", Joining: "正在并回", "“{name}” stands in the present again": "“{name}”已并回当前", "The server doesn't answer just now.": "服务器暂时没有回应。"
});
DEEDS["chapter.close"] = { sign: "cut", name: "Close off", doing: "Closing off", done: "Closed off “{name}”" };
DEEDS["chapter.reopen"] = { sign: "join", name: "Join", doing: "Joining", done: "“{name}” stands in the present again" };
const shown = { open: false, name: "", words: "", part: "all", zones: new Set(), request: "", found: null, error: "", asked: "", busy: false };
export function openChapter() {
  Object.assign(shown, { open: true, name: t("until {day}", { day: day(Date.now()) }), words: "", part: state.zone ? "zones" : "all", zones: new Set(state.zone ? [state.zone] : []), request: "", found: null, error: "", asked: "", busy: false });
  changed();
}
/** The chapter that somebody wants to join to the present again. */
const joined = { name: "", error: "", busy: false };
export function openJoin(name) {
  Object.assign(joined, { name, error: "", busy: false });
  changed();
}
const shut = () => { shown.open = false; joined.name = ""; changed(); };
const wish = () => ({ name: shown.name.trim(), ...(shown.part === "zones" ? { zone: [...shown.zones] } : shown.part === "request" ? { request: shown.request } : {}) });
const isWhole = () => shown.part === "all" || (shown.part === "zones" ? shown.zones.size > 0 : Boolean(shown.request));

const failed = ({ state: end, reply }) => ["refused", "unsure"].includes(end) && (reply?.status === 0 ? t("The server doesn't answer just now.") : whyNot({ error: reply?.error, reply }));

/** Says what a cut would take before anybody has to decide. The name is looked at when it is sent: it may still be half typed. */
async function preview() {
  const key = JSON.stringify({ ...wish(), name: "" });
  if (shown.asked === key || !isWhole()) return;
  Object.assign(shown, { asked: key, found: null, error: "" });
  const reply = await tryOut("chapter.close", { ...wish(), name: crypto.randomUUID() });
  if (shown.asked !== key) return;
  if (reply.status === 200) shown.found = reply;
  else shown.error = failed({ state: "refused", reply });
  changed();
}
/** Sends what the window ABOUT says; when it is done the window closes and the present is shown. */
async function go(about, verb, args) {
  if (about.busy) return;
  Object.assign(about, { busy: true, error: "" });
  changed();
  about.error = failed(await act(verb, args, { name: args.name, isTold: true })) || "";
  about.busy = false;
  if (!about.error) { shut(); choose({ period: null }); }
  changed();
}
const close = (event) => {
  event.preventDefault();
  const text = shown.words.trim();
  if (isWhole()) void go(shown, "chapter.close", { ...wish(), base: text ? { name: "ground.md", text } : undefined });
};
const join = (event) => { event.preventDefault(); void go(joined, "chapter.reopen", { name: joined.name }); };
const opened = (isOpen) => (node) => { if (isOpen && !node.open) node.showModal(); else if (!isOpen && node.open) node.close(); };
/** The heading takes the focus, so that neither the way out stands unfolded nor a phone opens its keys. */
const head = (title) => h("header", null, h("h2", { tabindex: -1, autofocus: true }, title), deeds(deed("close", "Close", shut)));

/** The windows in which the owner closes off a part of the history, and joins one to the present again. */
export const chapter = () => [cutting(), joining()];
function joining() {
  const { name, error, busy } = joined, p = state.periods.find((one) => one.name === name);
  return h("dialog", { key: "join", class: "window", "aria-label": t("Join it to the present again"), onclose: () => name && shut(), onclick: (event) => event.target.localName === "dialog" && shut(), drawn: opened(Boolean(name)) }, !name ? null : h("form", { onsubmit: join },
    head(t("Join “{name}” to the present again?", { name })),
    h("p", { class: "soft" }, t("Its tasks, messages, files and sessions stand in every list, in search and in the statistics again, and agents read them again. You can close it off anew at any time.")),
    h("div", { class: "takes", "aria-live": "polite" }, error ? h("p", { class: "wrong" }, error) : p ? [h("b", null, t("Comes back")), h("p", null, listing([some(p.tasks, "task"), some(p.messages, "message"), some(p.files ?? 0, "file"), some(p.sessions, "session")]))] : null),
    h("footer", null, h("button", { type: "button", class: "button quiet-one", onclick: shut }, t("Cancel")), h("button", { type: "submit", class: "button strong", disabled: busy, "aria-busy": String(busy) }, t("Join it")))));
}
function cutting() {
  const requests = [...state.tasks.values()].filter((one) => one.type === "request"), { found } = shown;
  if (shown.open) queueMicrotask(preview);
  return h("dialog", { key: "chapter", class: "window", "aria-label": t("Close off the history"), onclose: () => shown.open && shut(), onclick: (event) => event.target.localName === "dialog" && shut(), drawn: opened(shown.open) }, !shown.open ? null : h("form", { onsubmit: close },
    head(t("Close off the history")),
    h("p", { class: "soft" }, t("What is finished goes into a chapter of its own with everything that belongs to it. Lists, search, statistics and agents then begin anew; the chapter stays readable and can be joined again at any time.")),
    h("label", { class: "line" }, h("span", null, t("Name of the chapter")), h("input", { type: "text", required: true, maxlength: 60, value: shown.name, oninput: (event) => { shown.name = event.target.value; } })),
    h("div", { class: "line" }, h("span", null, t("What it takes in")), tabs("What it takes in", { all: "Everything", zones: "Some zones", ...(requests.length ? { request: "One request" } : {}) }, shown.part, (part) => { shown.part = part; changed(); })),
    shown.part === "zones" ? h("div", { class: "checks" }, [...state.zones.keys()].map((id) => h("label", { key: id }, h("input", { type: "checkbox", checked: shown.zones.has(id), onchange: (event) => { if (event.target.checked) shown.zones.add(id); else shown.zones.delete(id); changed(); } }), zoneName(id)))) : null,
    shown.part === "request" ? select("Request", { "": "Request", ...Object.fromEntries(requests.map((one) => [one.id, titled(one)])) }, shown.request, (id) => { shown.request = id; changed(); }) : null,
    h("label", { class: "line" }, h("span", null, t("New ground")), h("textarea", { rows: 3, maxlength: 20_000, value: shown.words, placeholder: t("New sessions read this first. It can stay empty."), oninput: (event) => { shown.words = event.target.value; } })),
    h("div", { class: "takes", "aria-live": "polite" }, shown.error ? h("p", { class: "wrong" }, shown.error) : !isWhole() ? h("p", { class: "soft" }, t(shown.part === "zones" ? "Choose at least one zone." : "Request")) : !found ? h("p", { class: "soft" }, t("Working out what belongs to it.")) : !(found.tasks || found.messages || found.sessions) ? h("p", { class: "soft" }, t("Nothing finished belongs to it yet.")) : [
      h("b", null, t("Goes into the chapter")), h("p", null, listing([some(found.tasks, "task"), some(found.messages, "message"), some(found.files ?? 0, "file"), some(found.sessions, "session")])), found.open ? h("p", { class: "soft" }, t("{n} open tasks stay", { n: count(found.open) })) : null]),
    h("footer", null, h("button", { type: "button", class: "button quiet-one", onclick: shut }, t("Cancel")), h("button", { type: "submit", class: "button strong", disabled: shown.busy || !isWhole() || !found, "aria-busy": String(shown.busy) }, t("Close it off")))));
}
