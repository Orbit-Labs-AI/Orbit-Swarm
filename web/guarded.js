import { h } from "./dom.js";
import { learn, t } from "./say.js";
import { changed } from "./store.js";

learn({ "This part can't be shown.": "这一部分暂时无法显示。", "Try again": "重试" });

/** What failed, by the name of its region. It rests until somebody asks for it, goes elsewhere, or a while has passed: whatever it stumbled over may have changed by then. */
const failed = new Map(), REST = 10_000;
const note = (name) => h("div", { class: "failed", key: "failed " + name, role: "status" }, h("p", null, t("This part can't be shown.")),
  h("button", { type: "button", class: "button", onclick: () => { failed.delete(name); changed(); } }, t("Try again")));

/**
 * Draws one region of the page. What goes wrong in it, while it is thought up or while it is put on the page, stays in it: one reads so where it would stand, and everything around it
 * goes on. FRAME is an element that the region fills, or what makes something else of the note than the note itself.
 */
export function guarded(name, draw, frame) {
  const rest = failed.get(name), fails = (error) => { failed.set(name, { at: Date.now(), hash: location.hash }); console.error(name, error); return note(name); };
  const instead = typeof frame === "function" ? frame : (note) => note;
  let own;
  if (rest?.hash === location.hash && Date.now() - rest.at < REST) own = instead(note(name));
  else try { own = draw(); } catch (error) { own = instead(fails(error)); }
  if (typeof frame === "object") return h(frame.tag, { ...frame.props, fails }, own);
  return typeof own?.tag === "string" ? { ...own, props: { ...own.props, fails } } : own;
}
