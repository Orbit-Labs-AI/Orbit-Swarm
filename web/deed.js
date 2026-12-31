import { h } from "./dom.js";
import { icon } from "./icons.js";
import { t } from "./say.js";

/**
 * A side action: its sign alone until the pointer or the keyboard comes near, then the button itself grows and shows its name beside the sign. The deed that a place is for keeps its words and is a .button.
 */
export const deed = (name, label, act, { href, pressed, ...more } = {}) =>
  h(href ? "a" : "button", { key: "deed " + label, class: "deed", type: href ? null : "button", href, onclick: act, "aria-pressed": pressed === undefined ? null : String(pressed), ...more }, icon(name), h("span", null, t(label)));
export const deeds = (...list) => h("div", { class: "deeds", key: "deeds", role: "group" }, list);
