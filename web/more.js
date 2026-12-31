import { act, pending } from "./act.js";
import { h } from "./dom.js";
import { isWrong } from "./form.js";
import { icon } from "./icons.js";
import { decide, draftAt, write } from "./keep.js";
import { learn, t } from "./say.js";
import { changed } from "./store.js";

learn({ "Sending…": "正在发送…" });

/**
 * One line to say one thing more to something that is under way: a point to a request, a condition to a task. PLACE is where its draft lies, REF and NAME are what it goes to, HINT stands in the
 * empty line, LABEL on its button, and VERB with ARGS(words) is what it does. Enter sends, Shift and Enter begin a new line; what was refused stands below with the words still there.
 */
export function moreLine({ place, ref, name, hint, label, verb, args }) {
  const draft = draftAt(place, { data: {} }), busy = Boolean(pending(ref)), send = async (event) => {
    event.preventDefault();
    const words = draft.text.trim();
    if (!words || busy) return;
    const { state: how, reply } = await act(verb, args(words), { ref, name, draft, isTold: true });
    if (how === "refused") { draft.refused = reply.say; changed(); }
  };
  return h("form", { class: "compose more-of", key: "more", onsubmit: send }, draft.other && h("p", { class: "other" }, h("span", null, draft.other.text.slice(0, 80)), h("button", { type: "button", class: "button", onclick: () => { decide(draft, false); changed(); } }, t("Take those"))),
    h("div", { class: "more-line" }, icon("plus"), h("textarea", { rows: 1, value: draft.text, disabled: busy, placeholder: t(hint), "aria-label": t(hint), oninput: (event) => { draft.text = event.target.value; draft.refused = undefined; write(draft); changed(); }, onkeydown: (event) => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) void send(event); } }),
      h("button", { type: "submit", class: "button strong", disabled: busy || !draft.text.trim() }, t(busy ? "Sending…" : label))), isWrong(draft.refused));
}
