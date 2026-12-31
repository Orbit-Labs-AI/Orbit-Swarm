import { deed } from "./deed.js";
import { h } from "./dom.js";
import { family, MODELS, sign, SIGNS } from "./icons.js";
import { learn, t } from "./say.js";
import { changed } from "./store.js";

learn({ "What the signs mean": "图例", States: "状态", Stars: "恒星", Planets: "行星", Models: "模型", "Another model": "其他模型", Lines: "线条", Bars: "条形", Movement: "动态", Marks: "标记", Forms: "形态", Fields: "色块", "This page shows no signs now.": "当前页面暂无标识。" });
const GROUPS = { form: "Forms", star: "Stars", planet: "Planets", state: "States", model: "Models", line: "Lines", bar: "Bars", field: "Fields", light: "Movement", mark: "Marks" };
/** Every sign that a page can show, by its kind and name: how it is drawn, what it is called, what it means. */
export const signs = new Map();
/**
 * Adds the signs of a module: explain({ "line/needs": { draw: () => h("svg", …), name: "Comes first", says: "…" } }). What is drawn on the page carries the same
 * name as data-sign, a canvas all of its names with spaces between them; the key then shows exactly what one sees, drawn as it is drawn there. A mark that is a
 * word itself has a `look`, the class of that word, in place of a drawing: its name then stands there once, as it looks on the page.
 */
export const explain = (more) => { for (const [id, one] of Object.entries(more)) signs.set(id, one); };
explain(Object.fromEntries(Object.entries(SIGNS).map(([state, { name, says }]) => ["state/" + state, { draw: () => sign(state), name, says }])));
explain({ ...Object.fromEntries(Object.entries(MODELS).map(([key, { name }]) => ["model/" + key, { draw: () => family(key), name }])), "model/other": { draw: () => family("other"), name: "Another model" } });

/** What an element needs that shows the sign ID: its name for the key, and its sentence for whoever rests on it. */
export const signed = (id) => { const { says } = signs.get(id) ?? {}; return { "data-sign": id, tip: says && t(says) }; };

/** The names of all signs that stand on the page now, in the order in which they were explained. */
function onPage(root) {
  const seen = new Set([...root.querySelectorAll("[data-sign]")].filter((node) => !node.closest(".key") && node.checkVisibility()).flatMap((node) => node.dataset.sign.split(" ")));
  return [...signs].filter(([id]) => seen.has(id));
}
let opened = "", told = "";
const namesOf = (list) => list.map(([name]) => name).join(" ");
/** After each drawing: a sign that came with it stands in the open key with the next one. */
export function keepKey() {
  const root = opened && document.getElementById(opened)?.root, place = root && document.querySelector(root);
  if (place && namesOf(onPage(place)) !== told) changed();
}
/** The key of a place: what its signs, colors, shapes and lines mean, no more and no less than one sees there. ROOT is what it explains. */
export function legend(root = "main") {
  const id = "key-" + root.replace(/\W/g, ""), place = opened === id && document.querySelector(root), all = place ? onPage(place) : [], found = Map.groupBy(all, ([name]) => name.split("/")[0]);
  if (place) told = namesOf(all);
  return [deed("help", "What the signs mean", undefined, { popovertarget: id, "aria-haspopup": "dialog" }),
    h("div", { id, key: id, class: "menu key", popover: "auto", role: "dialog", tabindex: -1, autofocus: true, "aria-label": t("What the signs mean"), drawn: (node) => { node.root = root; }, ontoggle: (event) => { opened = event.newState === "open" ? id : ""; changed(); } },
      h("div", null, found.size ? [...found].map(([group, list]) => h("section", { key: group }, h("h3", null, t(GROUPS[group] ?? group)), h("dl", null, list.map(([, { draw, look, name, says }]) => [h("dt", { inert: true }, draw?.()), h("dd", null, h("b", { class: look }, t(name)), says ? h("span", null, t(says)) : null)]))))
        : h("p", null, t("This page shows no signs now."))))];
}
