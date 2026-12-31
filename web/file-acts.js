import { may, mayAct, pending } from "./act.js";
import { deed } from "./deed.js";
import { DEEDS, does, press, sure, WHY } from "./deeds.js";
import { h } from "./dom.js";
import { titled } from "./parts.js";
import { refine } from "./route.js";
import { learn, t } from "./say.js";
import { slice } from "./store.js";
import { typesOf } from "./types.js";
import { listing } from "./words.js";

learn({
  "Name and type": "名称与类型", Save: "保存", "Setting it": "正在修改", "“{name}” is changed": "已修改“{name}”", Title: "标题", "Short name": "短名", "Agents find it by this name, such as clash in core:clash": "Agent 用这个名字就能找到它，例如 core:clash 中的 clash", Type: "类型", "Look through it again at": "下次复查",
  "Remove it": "移除", Removing: "正在移除", "Removed “{name}”": "已移除“{name}”", "It leaves the lists and whatever agents are given. Its versions stay, and it can be brought back.": "它会从列表和给 Agent 的配置中消失，全部版本保留，可以恢复。",
  "Follow it": "关注", "Stop following it": "取消关注", "Changing that": "正在更改", "Changes of “{name}” are told together": "“{name}”有改动时会一并通知", "Bring it back": "恢复", "Brought back": "已恢复",
  "Add a type": "添加类型", "Adding it": "正在添加", "Added “{name}”": "已添加“{name}”", "“{name}” holds no type": "“{name}”里没有类型定义", "A type is a JSON file with its board, its id and what it is for. “swarm type show context/report --file” prints one.": "类型是一个 JSON 文件，写明所属的板、id 和用途。运行 swarm type show context/report --file 可看到示例。", "Choose another file": "选择其他文件",
  "Whoever may write in this place can use it at once; what is there already keeps its type.": "在这里有写入权限的人立即可以使用，已有内容的类型不变。", "Stop using it": "停用", "Stopping it": "正在停用", "“{name}” takes nothing new": "“{name}”不再接受新内容", "What already has this type stays as it is.": "已经使用这个类型的内容保持原样。"
});
DEEDS["file.set"] = { sign: "tune", name: "Name and type", yes: "Save", doing: "Setting it", done: "“{name}” is changed", tells: true };
DEEDS["file.drop"] = { sign: "bin", name: "Remove it", doing: "Removing", done: "Removed “{name}”", tells: true, needs: [{ ...WHY, about: undefined }], sure: "It leaves the lists and whatever agents are given. Its versions stay, and it can be brought back." };
DEEDS["file.follow"] = { sign: "notices", name: "Follow it", doing: "Changing that", done: "Changes of “{name}” are told together" };
DEEDS["type.add"] = { sign: "plus", name: "Add a type", yes: "Add a type", doing: "Adding it", done: "Added “{name}”", tells: true, sure: "Whoever may write in this place can use it at once; what is there already keeps its type." };
DEEDS["type.drop"] = { sign: "end", name: "Stop using it", doing: "Stopping it", done: "“{name}” takes nothing new", tells: true, needs: [{ ...WHY, about: undefined }], sure: "What already has this type stays as it is." };

const about = (a, name) => ({ zone: a.zone, ref: "artifact/" + a.id, name });
/** What one can do with a file beside reading it: hear of its changes, call it something else, take it away. NAME is what the page calls it; a name that ISMADE by the page stays, whatever its title is. */
export function fileDeeds(a, name, { isMade } = {}) {
  if (!mayAct() || a.era) return null;
  const on = about(a, name), what = "A" + a.id, types = typesOf("context").filter((one) => !one.abstract), gone = async (args) => { const { state: how } = (await press("file.drop", args, on)) ?? {}; if (["done", "sent"].includes(how)) refine({ open: undefined }); };
  return [
    does("file.follow", { what, stop: a.follows || undefined }, { ...on, label: a.follows ? "Stop following it" : undefined }),
    types.length > 0 && does("file.set", { what }, { ...on, needs: [...(isMade ? [] : [{ name: "title", title: t("Title"), kind: "text", max: 120, value: a.title }]), { name: "name", title: t("Short name"), kind: "text", max: 40, value: a.name, about: "Agents find it by this name, such as clash in core:clash" },
      { name: "type", title: t("Type"), kind: "one", choices: types.map(({ id }) => id), names: Object.fromEntries(types.map((one) => [one.id, titled(one, one.id)])), value: a.kind }, { name: "due", title: t("Look through it again at"), kind: "time" }] }),
    may("file.drop", a.zone) && deed("bin", "Remove it", () => void gone({ what }), { disabled: Boolean(pending(on.ref)) })
  ];
}
/** Brings a removed file back as it was, as a new version. */
export const restore = (a) => !may("write", a.zone) ? h("span") : h("button", { type: "button", class: "button quiet-one restore", disabled: Boolean(pending("artifact/" + a.id)), onclick: () => void press("write", { where: "A" + a.id, back: a.version, why: t("Brought back") }, about(a, a.title)) }, t("Bring it back"));

/** What a file says of the types in it, or nothing where there are none. */
function typesIn(text) {
  try { const own = JSON.parse(text), all = own.pack ? own.types : [own]; return Array.isArray(all) && all.length && all.every((one) => one?.id && one?.board) ? all : undefined; } catch { return undefined; }
}
async function load(file) {
  const text = await file.text(), all = typesIn(text);
  if (!all) return await sure({ title: t("“{name}” holds no type", { name: file.name }), text: t("A type is a JSON file with its board, its id and what it is for. “swarm type show context/report --file” prints one."), yes: t("Choose another file") }) && choose();
  return press("type.add", { file: { name: file.name, text }, zone: slice().zone }, { zone: slice().zone, name: listing(all.slice(0, 3).map((one) => titled(one, one.id))), facts: all.slice(0, 6).map((one) => listing([titled(one, one.id), one.about])) });
}
function choose() {
  const field = Object.assign(document.createElement("input"), { type: "file", accept: ".json" });
  field.onchange = () => { if (field.files[0]) void load(field.files[0]); };
  field.click();
}
/** A type of one's own, out of a file: what it is stands there before it counts. */
export const addType = () => mayAct() && may("type.add", slice().zone) && deed("plus", "Add a type", choose);
/** Only what somebody here has added can be taken out of use. */
export const dropType = (one, name) => one.own && does("type.drop", { type: one.name }, { zone: one.scope || undefined, ref: "type/" + one.name, name });
