import { h } from "./dom.js";
import { deed } from "./deed.js";
import { addType, dropType, restore } from "./file-acts.js";
import { fileTitle, namesTask } from "./file-page.js";
import { icon } from "./icons.js";
import { countSkills, kit, ROLES, skills } from "./kit-view.js";
import { explain, signed } from "./legend.js";
import { amounts, clusterChoice, partChoice, sum, within, zoneChoice } from "./parted.js";
import { room } from "./pane.js";
import { blank, byDay, empty, endless, HELD, hrefOf, opening, pick, select, stretch, taskName, time, titled, zoneName } from "./parts.js";
import { choose, refine } from "./route.js";
import { learn, t } from "./say.js";
import { isUnder, slice, state, use, zoneAt, zoneIds } from "./store.js";
import { tellsOf, typeName, typesOf } from "./types.js";
import { clock, count, FILE, listing, size, some } from "./words.js";

learn({ "Library of {zone}": "{zone}的资料", What: "内容", Files: "文件", "Types and tags": "类型与标签", "What agents are given": "给 Agent 的配置", Role: "角色", Skills: "技能", "Instructions, tools and skills of a role in a zone, and from which level each comes": "某个分区、某个角色会拿到的指令、工具和技能，以及各自来自哪一级", "What agents have written down for each other, and whether it helps": "Agent 写给彼此的做法，以及是否有用",
  "Files that were removed": "已移除的文件", "Nothing was removed": "没有移除过文件", "What is removed keeps its versions and can be brought back.": "移除的文件保留全部版本，可以恢复。", "Nothing lies here yet": "暂无文件", "Briefs, reports, handovers and test logs come by themselves.": "任务说明、报告、交接和测试日志将自动归入此处。", Folders: "资料夹", "All files": "全部资料",
  "{n} with two versions side by side": "{n}份有两个并列的版本", "two versions": "两个版本", "It was changed in two places at once. Both versions are kept until one is chosen.": "两处同时修改了它，选定之前两个版本都会保留。", "Show only these": "只看这些", "Show all files again": "显示全部资料", "used {n}": "用过{n}", "not used yet": "还没有用过", "No type is known here.": "暂无类型。", "What a message, a task or a file can be, what each is for and how it differs from its neighbours.": "消息、任务和资料有哪些类型，各自的用途，以及和相近类型的区别。",
  Checks: "检查", Environments: "运行环境", Notices: "通知", Resources: "资源", Figures: "指标", Roles: "角色", Tags: "标签", Tasks: "任务" });

explain({ "mark/beside": { look: "mark warn", name: "two versions", says: "It was changed in two places at once. Both versions are kept until one is chosen." } });
const kindName = (kind) => FILE[kind] ?? typeName("context", kind);
/** A file by its kind, its title and what it belongs to. What was removed has no page: it can only be brought back. */
const fileRow = (a, isGone) =>
  h(isGone ? "div" : "a", { key: a.id, class: "row file", href: isGone ? null : hrefOf("artifact/" + a.id) }, h("span", { class: "soft kind first" }, kindName(a.kind)), h("span", { class: "title marked" }, h("span", { class: "words" }, a.title ? fileTitle(a) : HELD), a.name ? h("em", { class: "mark" }, a.name) : null, a.beside > 0 ? h("em", { class: "mark warn", ...signed("mark/beside") }, t("two versions")) : null),
    namesTask(a) ? null : h("span", { class: "soft where" }, a.task ? taskName(a.task) : a.session ?? ""), isGone ? restore(a) : time(a.at, clock));

/** Where the list has the folders beside it. */
const BESIDE = 1000;
/** One folder for each zone, below the one that holds it. */
function folders(rows) {
  const { zone, machine } = slice(), mine = rows.filter((r) => !machine || r.machine === machine), n = (id) => sum(mine.filter((r) => isUnder(r.zone, id))), ids = [...zoneIds()].filter((id) => n(id) > 0 || id === zone).sort();
  const one = (key, name, n, isChosen, act, deep, isolated) => h("li", { key, style: `--deep: ${deep}` }, h("button", { type: "button", "aria-current": isChosen ? "true" : null, onclick: act }, h("span", null, name), isolated ? icon("lock") : null, h("small", null, count(n))));
  return h("nav", { class: "folders", key: "folders", "aria-label": t("Folders") }, h("ul", null, one("all", t("All files"), sum(mine), !zone, () => choose({ zone: undefined }, { keep: true }), 0),
    ids.map((id) => one(id, zoneName(id), n(id), id === zone, () => choose({ zone: id }, { keep: true }), id.split(".").length - 1, zoneAt(id)?.isolated))));
}
function files({ of, kind = "", beside, dropped }, all) {
  const list = endless("files", "artifacts", { ...slice(), cluster: of, kind, beside, dropped }, { row: (a) => fileRow(a, dropped), cursor: (a) => a.at + "." + a.id, wrap: byDay((a) => a.at), nothing: dropped ? blank("Nothing was removed", "What is removed keeps its versions and can be brought back.") : blank("Nothing lies here yet", "Briefs, reports, handovers and test logs come by themselves.") });
  return room() >= BESIDE ? h("div", { class: "with-folders", key: "with folders" }, folders(all), list) : list;
}

const BOARDS = { message: "Messages", task: "Tasks", context: "Files", tag: "Tags", role: "Roles", check: "Checks", env: "Environments", notice: "Notices", resource: "Resources", figure: "Figures" };
/** Every type of every board: what it is for, how it differs from its neighbours, and how often it was used. */
function types(rows, board) {
  const own = rows.filter((one) => !board || one.board === board);
  if (!own.length) return empty(rows.length ? "No type is known here." : "Loading.");
  const line = (one) => { const name = titled(one, one.id), [about, differs] = tellsOf(one); return h("div", { key: one.name ?? one.id, class: "type" }, h("dt", null, h("b", null, name), h("small", null, one.id)), h("dd", null, h("p", null, about), differs ? h("p", { class: "soft" }, differs) : null), h("dd", { class: "soft" }, one.used?.n == null ? "" : t(one.used.n ? "used {n}" : "not used yet", { n: some(one.used.n, "time") }), dropType(one, name))); };
  return h("div", { class: "types", key: "types" }, Object.keys(BOARDS).filter((id) => own.some((one) => one.board === id)).map((id) => h("section", { key: id }, stretch(t(BOARDS[id]), { note: count(own.filter((one) => one.board === id).length) }), h("dl", null, own.filter((one) => one.board === id).map(line)))));
}

/** Whatever is known: the files of every zone, what agents are given out of them, what they have written down for each other, and the types that messages, tasks and files can have. */
export function library(params) {
  const { of, kind = "", beside, dropped, role = "build" } = params, all = amounts("files", undefined, { cluster: of }), own = within(all), rows = typesOf(), boards = [...Map.groupBy(rows, (one) => one.board)].map(([board, list]) => ({ kind: board, n: list.length }));
  const shelves = use("shelves", "shelves", { zone: slice().zone }).data ?? [], bytes = sum(shelves, "bytes"), clashes = sum(shelves, "beside");
  const SHOWS = {
    files: { name: "Files", note: count(sum(own)), draw: () => files(params, all), cuts: () => [partChoice("Kind", own, "kind", kind, pick("kind"), kindName), clusterChoice(of), room() >= BESIDE ? null : zoneChoice(all)], side: deed("bin", "Files that were removed", () => refine({ dropped: dropped ? undefined : 1, beside: undefined, open: undefined }), { pressed: Boolean(dropped) }) },
    kit: { name: "What agents are given", tip: "Instructions, tools and skills of a role in a zone, and from which level each comes", draw: () => kit({ role }), cuts: () => [select("Role", ROLES, role, pick("role")), zoneChoice()] },
    skills: { name: "Skills", note: countSkills() || undefined, tip: "What agents have written down for each other, and whether it helps", draw: skills, cuts: () => zoneChoice() },
    types: { name: "Types and tags", note: rows.length ? count(rows.length) : undefined, tip: "What a message, a task or a file can be, what each is for and how it differs from its neighbours.", draw: () => types(rows, kind), cuts: () => partChoice("Kind", boards, "kind", kind, pick("kind"), (id) => t(BOARDS[id] ?? id)), side: addType() }
  }, show = Object.hasOwn(SHOWS, params.show) ? params.show : "files", { draw, cuts, side } = SHOWS[show];
  return [
    opening(state.zone && show === "files" ? t("Library of {zone}", { zone: zoneName(state.zone) }) : "Library", [sum(own) > 0 && listing([some(sum(own), "file"), bytes > 0 && size(bytes)]), clashes > 0 && show === "files" && h("button", { type: "button", class: "warn", "aria-pressed": String(Boolean(beside)), tip: t(beside ? "Show all files again" : "Show only these"), onclick: () => refine({ beside: beside ? undefined : 1, dropped: undefined }) }, t("{n} with two versions side by side", { n: count(clashes) }))],
      { views: ["What", SHOWS, show, (value) => refine({ show: value, kind: undefined, beside: undefined, dropped: undefined })], side, cuts: cuts() }),
    draw(),
  ];
}
