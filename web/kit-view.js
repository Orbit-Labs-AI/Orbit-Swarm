import { h } from "./dom.js";
import { sign } from "./icons.js";
import { markdown } from "./markdown.js";
import { blank, empty, hrefOf, lack, stretch, titled, zoneName } from "./parts.js";
import { learn, t, translated } from "./say.js";
import { slice, use } from "./store.js";
import { count, listing, percent, ROLE, some } from "./words.js";

learn({
  "used {n}": "用过{n}", Instructions: "指令", Tools: "工具", Skills: "Skills", "System prompt": "系统提示", "MCP servers": "MCP 服务", Plugins: "插件", "Left out": "没有给出", "always read": "始终阅读", "read when needed": "需要时阅读",
  "comes with the program": "程序自带", "in place of what the program brings": "替换了程序自带的", "in place of the one of {place}": "替换了{place}的", "taken out by {place}": "被{place}去掉", "waits until somebody allows it on this machine": "等人在这台机器上允许", "runs code": "会运行代码", "Nothing is given here.": "这里没有配置。",
  "Read files": "阅读文件", "Change files": "修改文件", "Run commands": "运行命令", "Search the web": "查网页", "Use a browser": "操作浏览器", "Start helpers": "启动帮手", "All commands of the swarm": "Swarm 的全部命令",
  "No skill of its own yet": "还没有自己的 Skill", "A skill is written once and read by whoever needs it. Agents propose one when a lesson has helped three times; those that come with the program stand under “What agents are given”.": "Skill 写一次，需要的 Agent 自己去读。一条经验帮上三次忙之后，Agent 会提议把它写成 Skill；程序自带的在“给 Agent 的配置”里。",
  "passed first time": "一次通过", "{before} before, {now} now": "之前{before}，现在{now}", "It helps": "有用", "It makes things worse": "帮倒忙", "No difference yet": "暂无差别", "too early to say": "用得还少，暂无结论", "not used yet": "还没有用过",
});

const TOOLS = { read: "Read files", edit: "Change files", shell: "Run commands", web: "Search the web", browser: "Use a browser", agents: "Start helpers", swarm: "All commands of the swarm" };
export const toolName = (id) => (TOOLS[id] ? t(TOOLS[id]) : id);

/** Where a part comes from, "core:/kit/instruction/proof.md@4", in words: the program, the whole swarm or a zone, and the entry that one can open there. */
export function originOf(from = "") {
  const [, place = "", path] = /^([^:]*):(\/.*?)(?:@\d+)?$/.exec(from) ?? [];
  return place === "program" ? { isProgram: true, name: t("comes with the program") } : { name: zoneName(place === "swarm" ? "" : place), href: path && hrefOf("artifact/" + (place || "swarm") + ":" + path) };
}
const replacing = (from) => { const one = originOf(from); return one.isProgram ? t("in place of what the program brings") : t("in place of the one of {place}", { place: one.name }); };
/** The first sentence of a text says what it is for; headings only name it. */
const firstOf = (text = "") => text.split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith("#"))?.split(/(?<=[.!?。！？])\s*(?=\S)/)[0] ?? "";
/** One part of a kit: its name, what it is for, and whose it is. An instruction opens in place; what lies in the library opens there. */
function part(one, state) {
  const { isProgram, name, href } = originOf(one.from), words = translated(one.description) || firstOf(one.text) || one.command || "";
  const line = [state && sign(state), h("b", null, one.name), h("span", null, words, one.runs ? h("em", { class: "mark" }, t("runs code")) : null), h("small", { class: isProgram ? null : "own" }, name, one.replaces ? h("span", null, replacing(one.replaces)) : null)];
  return href ? h("a", { key: one.name, class: "kit-part", href }, line) : one.text ? h("details", { key: one.name, class: "fold" }, h("summary", { class: "kit-part" }, line), h("div", { class: "fold-body prose" }, markdown(one.text))) : h("div", { key: one.name, class: "kit-part" }, line);
}
const KINDS = [["prompt", "System prompt", "always read"], ["instructions", "Instructions", "always read"], ["skills", "Skills", "read when needed"], ["servers", "MCP servers"], ["plugins", "Plugins"]];
export const ROLES = Object.fromEntries(["build", "verify", "coord", "lead", "design", "docs", "research", "plan", "fix", "reader"].map((id) => [id, { get name() { return ROLE[id]; } }]));

/** What an agent with a ROLE in the chosen zone is given, the nearest level winning, and from which level each part comes. */
export function kit({ role = "build" }) {
  const { data, ...wrong } = use("kit", "kit", { zone: slice().zone, role }, { every: 15_000 });
  if (!data) return lack(wrong, "kit");
  const { tools = {}, away = [], waits = [] } = data, block = (name, note, list) => list.length > 0 && h("section", { key: name }, stretch(t(name), { note: listing([count(list.length), note && t(note)]) }), list);
  const may = tools.allow ?? [], left = [...away.map(({ name, by }) => h("p", { key: name, class: "kit-part" }, h("b", null, name.split("/").at(-1)), h("span", null, t("taken out by {place}", { place: originOf(by).name })))), ...waits.map((one) => part({ ...one, description: t("waits until somebody allows it on this machine") }, "held"))];
  const lists = KINDS.map(([key, name, note]) => block(name, note, (data[key] ?? []).map((one) => part(one)))), all = [lists.slice(0, 2), may.length > 0 && h("section", { key: "tools" }, stretch(t("Tools"), { note: count(may.length) }), h("p", { class: "kit-tools" }, may.map((id) => h("span", { key: id }, toolName(id))))), lists.slice(2), block("Left out", undefined, left)].flat().filter(Boolean);
  return all.length ? h("div", { class: "kit", key: "kit" }, all) : empty("Nothing is given here.");
}

const JUDGED = { better: ["passed", "It helps"], worse: ["bad", "It makes things worse"], same: ["idle", "No difference yet"], early: ["idle", "too early to say"] };
/** How many of a hundred passed at once, before it and since: two short bars on one scale. */
const compared = ({ first, before }) => h("div", { class: "two-shares", tip: t("passed first time") }, [["was", before.first], ["now", first]].map(([key, share]) => h("i", { key, class: key, style: "--share: " + (100 * share).toFixed(0) + "%" })), h("small", null, t("{before} before, {now} now", { before: percent(before.first), now: percent(first) })));
/** The skills that this swarm has written for itself: how often each was used, and whether tasks pass sooner since. */
export function skills() {
  const { data, ...wrong } = use("skills", "skills", { zone: slice().zone, limit: 200 }, { every: 15_000 });
  if (!data) return lack(wrong, "skills");
  if (!data.length) return blank("No skill of its own yet", "A skill is written once and read by whoever needs it. Agents propose one when a lesson has helped three times; those that come with the program stand under “What agents are given”.");
  return h("div", { class: "kit", key: "skills" }, data.map((one) => {
    const [state, says] = JUDGED[one.verdict] ?? [undefined, one.uses ? "too early to say" : "not used yet"], isTold = one.first != null && one.before?.first != null && one.verdict !== "early";
    return h("a", { key: one.id, class: "kit-part skill", href: hrefOf("artifact/" + one.id) }, h("b", null, one.name ?? titled(one, "A" + one.id)), h("span", null, translated(one.data?.description ?? one.description ?? one.lead) || titled(one)), h("small", { class: "verdict" }, state ? sign(state) : null, t(says)), isTold ? compared(one) : h("i"),
      h("small", null, one.uses > 0 ? t("used {n}", { n: some(one.uses, "time") }) : ""), h("small", { class: one.zone ? "own" : null }, zoneName(one.zone)));
  }));
}
export const countSkills = () => use("skills", "skills", { zone: slice().zone, limit: 200 }, { every: 15_000 }).data?.length;
