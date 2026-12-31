import { act } from "./act.js";
import { deed, deeds } from "./deed.js";
import { h } from "./dom.js";
import { enclosed } from "./enclosed.js";
import { empty, zoneName } from "./parts.js";
import { receivers } from "./said.js";
import { learn, t } from "./say.js";
import { ask, changed, scope, taskAt, use } from "./store.js";
import { actor, go, prose, titleOf } from "./tell.js";
import { typeName } from "./types.js";
import { clock, count, day, listing } from "./words.js";

learn({
  "Check what went through": "抽查已放行的内容", "Rightly let through": "放行得对", "Should have been stopped": "应当拦下", Skip: "跳过", "What is wrong with it?": "哪里有问题？", "Mark it": "标记", "Nothing to check": "没有可抽查的内容", "Texts that went through come here, half of them from near the limit of the check.": "已放行的内容会在这里抽查，其中一半接近拦截界限。",
  "{fine} rightly let through, {missed} should have been stopped": "{fine}条放行得对，{missed}条应当拦下", "The check goes by this from now on.": "检查会据此改进。"
});

/**
 * One text after the other that the check let through, judged with three keys: rightly, wrongly, skip. The hub takes half of them from near the limit of the check, where an answer says most about
 * where that limit belongs. Each answer goes out at once; whoever closes the window has lost nothing.
 */
let shown;
export async function openSample() {
  shown = { at: 0, fine: 0, missed: 0 };
  changed();
  try { shown.list = await ask("guard.sample", { zone: scope().zone, limit: 20 }, { fresh: true }); } catch (error) { shown.error = error.message; }
  changed();
}
const shut = () => { shown = undefined; changed(); };
const next = () => { Object.assign(shown, { at: shown.at + 1, asks: false, why: "" }); changed(); };
function fine() { const { thing } = shown.list[shown.at]; shown.fine++; void act("guard.fine", { id: [thing] }, { ref: "text/" + thing }); next(); }
function miss(event) {
  event?.preventDefault();
  const why = shown.why?.trim(), { thing } = shown.list[shown.at];
  if (!why) { shown.asks = true; changed(); return requestAnimationFrame(() => document.getElementById("sample-why")?.focus()); }
  shown.missed++;
  void act("guard.miss", { id: thing, why }, { ref: "text/" + thing });
  next();
}
const KEYS = { 1: fine, 2: miss, 3: next };
/** What the check has read of a THING, "message:58", "task:core-12" or "file:core:/plans/log.md@5": the words of a message, the title of a task, the beginning of a file. */
function text({ thing, zone }) {
  const [, kind, id] = /^(\w+):(.*)$/.exec(thing), { data: m } = kind === "message" ? use("sample " + id, "message", { n: id }, { every: 60_000 }) : {};
  if (kind === "file") return h("div", { class: "sample-text", key: thing }, enclosed(id) ?? empty("Loading."));
  if (kind !== "message") return h("div", { class: "sample-text", key: thing }, h("p", { class: "soft" }, listing([t(kind === "task" ? "Task" : "Type"), zone && zoneName(zone)])), h("p", null, kind === "task" ? go("task/" + id, titleOf(taskAt(id))) : id));
  return h("div", { class: "sample-text", key: thing }, !m ? empty("Loading.") : [h("p", { class: "soft" }, actor(m.from, { isMarked: false }), " → ", receivers(m), " ", h("small", null, typeName("message", m.type)), " ", h("time", null, listing([day(m.at), clock(m.at)]))), prose(m.text, { room: 1600 })]);
}

export function sampleWindow() {
  const own = shown, one = own?.list?.[own.at], isOver = own?.list && !one;
  return h("dialog", { key: "sample", class: "window wide sample", "aria-labelledby": "sample-title", onclose: () => shown && shut(), onclick: (event) => { if (event.target.localName === "dialog") shut(); },
    onkeydown: (event) => { if (one && !own.asks && !event.metaKey && !event.ctrlKey && !event.altKey && KEYS[event.key]) { event.preventDefault(); KEYS[event.key](); } },
    drawn: (node) => { if (own && !node.open) node.showModal(); else if (!own && node.open) node.close(); } },
    own && [h("header", { key: "head" }, h("h2", { id: "sample-title", tabindex: -1, autofocus: true }, t("Check what went through")), one && h("span", { class: "soft" }, count(own.at + 1) + " / " + count(own.list.length)), deeds(deed("close", "Close", shut))),
      own.error ? empty(own.error) : !own.list ? empty("Loading.") : isOver ? h("div", { class: "sample-over", key: "over" }, h("p", null, own.list.length ? t("{fine} rightly let through, {missed} should have been stopped", { fine: count(own.fine), missed: count(own.missed) }) : t("Nothing to check")), h("p", { class: "soft" }, t(own.list.length ? "The check goes by this from now on." : "Texts that went through come here, half of them from near the limit of the check.")))
        : [text(one), h("form", { key: "foot", class: "sample-deeds", onsubmit: miss },
          own.asks ? [h("input", { key: "why", id: "sample-why", class: "line", type: "text", maxlength: 200, value: own.why ?? "", placeholder: t("What is wrong with it?"), "aria-label": t("What is wrong with it?"), oninput: (event) => { own.why = event.target.value; changed(); }, onkeydown: (event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); own.asks = false; changed(); } } }), h("button", { key: "mark", type: "submit", class: "button strong", disabled: !own.why?.trim() }, t("Mark it"))]
            : [["Rightly let through", fine], ["Should have been stopped", miss], ["Skip", next]].map(([name, does], i) => h("button", { key: name, type: "button", class: "button" + (i === 2 ? " quiet-one" : ""), onclick: () => does() }, t(name), h("kbd", null, i + 1))))]]);
}
