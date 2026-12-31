import { deed } from "./deed.js";
import { h } from "./dom.js";
import { family, icon, sign } from "./icons.js";
import { find, select, titled, zoneName } from "./parts.js";
import { plain } from "./plain.js";
import { open as show } from "./route.js";
import { learn, t } from "./say.js";
import { ask, changed, present, slice, state } from "./store.js";
import { nameOf } from "./tell.js";
import { exact, listing, when } from "./words.js";

const KINDS = { "": "Everything", task: "Tasks", message: "Messages", artifact: "Files", session: "Sessions" }, NAME = { task: "Task", message: "Message", artifact: "File", session: "Session", person: "Member" };
learn({ Everything: "全部", Tasks: "任务", Files: "文件", Sessions: "会话", Task: "任务", Message: "消息", File: "文件", Session: "会话", Member: "成员", Kind: "类型", Search: "搜索", Close: "关闭", "Search everything": "全局搜索", "Words to look for": "输入关键词", "The search did not answer: {why}": "搜索未响应：{why}", "Nothing has \"{words}\".": "未找到“{words}”。", "Tasks, messages, files and sessions, the best match first.": "按相关度排序显示任务、消息、文件和会话。" });
const REST = 90;
/** A task with its state, a session with its model, as everywhere. */
const signFor = ({ kind, ref }) => { const id = ref.slice(ref.indexOf("/") + 1); return kind === "person" ? icon("people") : kind === "task" ? sign(state.tasks.get(id)?.state ?? "done") : (kind === "session" && family(state.sessions.get(id)?.model)) || h("i"); };
let isOpen = false, words = "", kind = "", rows = [], at = 0, asked = "", error = "", timer = 0, turn = 0;

export function openSearch() {
  isOpen = true;
  changed();
}
const shut = () => { isOpen = false; changed(); };

/** The other people of the board whom Q names. The index of the hub knows only what they have written. */
async function peopleCalled(q) {
  const { rows: all = [] } = await ask("people").catch(() => ({})), wanted = q.replace(/^@/, "").toLowerCase(); // whoever may not see them finds none
  return all.filter(({ id, title }) => id !== (state.who?.person ?? "user") && [id, title].some((one) => one?.toLowerCase().includes(wanted))).map(({ id, title }) => ({ ref: "person/" + id, kind: "person", name: title ?? id }));
}
async function look() {
  const own = ++turn, q = words.trim();
  if (!q) { rows = []; asked = ""; return changed(); }
  try {
    const [people, found] = await Promise.all([kind ? [] : peopleCalled(q), ask("search", { ...slice(), q, kind })]);
    if (own !== turn) return;
    [rows, asked, error, at] = [[...people, ...found], q, "", 0];
  } catch (fault) { if (own === turn) error = fault.message; }
  changed();
}
const typed = (value) => { words = value; clearTimeout(timer); timer = setTimeout(look, REST); };
function choose(row) {
  shut();
  if (row.kind === "person") location.hash = "#/team?show=members"; else show(row.ref);
}
function key(event) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (step && rows.length) { event.preventDefault(); at = (at + step + rows.length) % rows.length; changed(); document.querySelector(`#found-${at}`)?.scrollIntoView({ block: "nearest" }); }
  if (event.key === "Enter" && rows[at]) { event.preventDefault(); choose(rows[at]); }
  if (event.key === "Escape") { event.preventDefault(); shut(); }
}

/** What a person calls it; an agent by its own name with what it was opened for. */
const nameIn = ({ kind, title, name, zh }) => titled({ title: name ?? title, zh }, t(NAME[kind]));
/** A message is found by its words and stands there with them, everything else by its name. */
const headOf = (row) => (row.kind === "message" && row.passage ? plain(row.passage, find) : nameIn(row));
/** Who and where; and the words in which it was found, where the name doesn't have them. What the index knows of a session is nothing to read. */
function restOf(row) {
  const { kind, zone, title, passage } = row, who = kind === "message" ? nameOf(title.replace(/^#\d+ /, "")) : kind === "task" ? state.tasks.get(row.ref.slice(5))?.owner : undefined;
  const words = asked.toLowerCase().split(/\s+/).filter(Boolean), isInName = words.every((word) => headOf(row).toLowerCase().includes(word)), quote = !["message", "session"].includes(kind) && !isInName && passage && plain(passage, find);
  return [listing([who, zone && zoneName(zone)]), quote && [" “", marked(quote), "”"]];
}
/** The words that were looked for stand out in what was found. */
function marked(text) {
  const wanted = asked.toLowerCase().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!wanted.length || !text) return text;
  return text.split(new RegExp(`(${wanted.join("|")})`, "gi")).map((part, i) => (i % 2 ? h("mark", null, part) : part));
}

/** One window for everything: it opens over the place where one is and gives it back unchanged. */
export function search() {
  return h("dialog", {
    key: "search", class: "search", "aria-label": t("Search"), onclose: () => isOpen && shut(), onclick: (event) => event.target.localName === "dialog" && shut(),
    drawn: (node) => { if (isOpen && !node.open) { node.showModal(); node.querySelector("input").select(); } else if (!isOpen && node.open) node.close(); },
  }, !isOpen ? null : [
    h("div", { class: "asking", onkeydown: key }, icon("search"),
      h("input", { type: "search", "aria-label": t("Search everything"), placeholder: t("Words to look for"), value: words, autocomplete: "off", spellcheck: "false", enterkeyhint: "go", role: "combobox", "aria-expanded": String(rows.length > 0), "aria-controls": "found", "aria-activedescendant": rows.length ? `found-${at}` : null, oninput: (event) => typed(event.target.value) }),
      select("Kind", KINDS, kind, (value) => { kind = value; look(); }), deed("close", "Close", shut)),
    h("div", { class: "found", id: "found", role: "listbox" }, error ? h("p", { class: "empty" }, t("The search did not answer: {why}", { why: error }))
      : rows.length ? rows.map((row, i) => h("button", { key: row.ref, id: `found-${i}`, type: "button", role: "option", "aria-selected": String(i === at), onclick: () => choose(row), onpointermove: () => { if (at !== i) { at = i; changed(); } } },
        signFor(row), h("b", null, marked(headOf(row))), h("small", null, t(NAME[row.kind])), row.at ? h("time", { tip: exact(row.at) }, when(row.at, present())) : h("i"), h("span", { class: "passage" }, restOf(row))))
      : h("p", { class: "empty" }, asked ? t("Nothing has \"{words}\".", { words: asked }) : t("Tasks, messages, files and sessions, the best match first."))),
  ]);
}
