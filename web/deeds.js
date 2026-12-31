import { act, may, mayAct, pending, tryOut, verbs } from "./act.js";
import { tell } from "./bar.js";
import { deed, deeds } from "./deed.js";
import { h } from "./dom.js";
import { field, filled, firstWrong, show } from "./form.js";
import { icon } from "./icons.js";
import { hrefOf } from "./parts.js";
import { learn, t } from "./say.js";
import { changed } from "./store.js";

learn({
  "Switch on": "开启", "Switching on": "正在开启", "Telemetry is on": "遥测已开启", "Switch off": "停用", "Switching off": "正在停用", "Telemetry is off, and what was not sent yet is gone": "遥测已停用，未上传的内容已丢弃",
  Pause: "暂停", Pausing: "正在暂停", "Paused “{name}”": "已暂停“{name}”", "Go on": "继续", "Going on": "正在继续", "“{name}” goes on": "“{name}”已继续", Why: "原因",
  Cancel: "取消", "{act} “{name}”": "{act}“{name}”", "Whoever works on it reads this.": "负责的人会看到这段话。",
  "{what}: {how}": "{what}：{how}", "A check has to let it through first": "通过检查后才会生效", "A check has to let it through first ({ref})": "通过检查后才会生效（{ref}）", "Its machine can't be reached now. The server keeps it and passes it on": "对方的机器暂时联系不上，服务器已保管，接通后自动执行", "Its machine can't be reached now. The server keeps it as no. {n} and passes it on": "对方的机器暂时联系不上，服务器已保管（第 {n} 号），接通后自动执行", "Look at it": "查看"
});

/**
 * How the page speaks of a verb: on its button, while it is under way, and once it is done to something with a name. SIGN is its picture. What nothing takes back says in `sure` what follows from
 * it, and `yes` is the button that does it: such a thing is asked once. `wish` says it with the name where that doesn't stand at the end. What changes nothing where it was pressed `tells` in the bar that it is done. `needs` are the fields that only a person can fill in, a reason above all; they stand in the same window. Each page adds
 * the verbs that it has buttons for.
 */
export const WHY = { name: "why", kind: "text", max: 200, must: true, zh: "原因", about: "Whoever works on it reads this." };
export const DEEDS = {
  "task.hold": { sign: "pause", name: "Pause", doing: "Pausing", done: "Paused “{name}”", needs: [WHY] },
  "task.free": { sign: "play", name: "Go on", doing: "Going on", done: "“{name}” goes on" },
  "telemetry.on": { name: "Switch on", doing: "Switching on", done: "Telemetry is on" },
  "telemetry.off": { name: "Switch off", doing: "Switching off", done: "Telemetry is off, and what was not sent yet is gone" }
};
/** A name that has quotation marks of its own stands within others. */
const within = (name) => name.replace(/“([^“”]*)”/g, "‘$1’");
/** DEEDS may know a verb under several names, one for each wish that it serves: {verb: "task.set"}. An act remembers AS which it was pressed. */
const deedOf = ({ verb, as = verb }) => DEEDS[as];
export const doing = (one) => t(deedOf(one)?.doing ?? one.verb);
/** An act in words: what somebody wants, "Pause “Undo a deletion”", and what has happened, "Paused “Undo a deletion”". */
export const wishOf = ({ verb, as, name }) => { const deed = deedOf({ verb, as }); if (name && deed?.wish) return t(deed.wish, { name: within(name) }); const act = t(deed?.name ?? verbs.get(verb)?.say ?? verb); return name ? t("{act} “{name}”", { act, name: within(name) }) : act; };
export const doneWith = (one) => { const { done } = deedOf(one) ?? {}; return done && (one.name || !done.includes("{name}")) ? t(done, { name: within(one.name ?? "") }) : wishOf(one); };

/** The question before something that nobody can take back, or that needs a word of a person, and who waits for its answer: false, or what was filled in. */
let question;
/** Of its fields, VALUE is what the hub has already and isn't sent when it stays; STARTS is what the page proposes, and goes along like everything that is filled in. */
export const sure = (about) => new Promise((done) => { question?.done(false); const { needs = [] } = about; question = { ...about, needs, data: Object.fromEntries(needs.filter(({ starts }) => starts !== undefined).map(({ name, starts }) => [name, starts])), done }; changed(); });
function answer(is) {
  const q = question;
  if (!q) return;
  if (is) { const lack = firstWrong(q.needs, q.data); if (lack) { q.error = lack; show("sure", lack.name); return changed(); } }
  question = undefined;
  changed();
  q.done(is && filled(q.needs, q.data));
}
for (const kind of ["hashchange", "popstate"]) addEventListener(kind, () => answer(false)); // whoever goes to another page has left the question behind
export function sureWindow() {
  const q = question, set = (name, value) => { q.data = { ...q.data, [name]: value }; q.error = undefined; changed(); };
  return h("dialog", { key: "sure", class: "window sure", "aria-labelledby": "sure-heading", oncancel: () => answer(false), onclose: () => answer(false), onclick: (event) => { if (event.target.localName === "dialog") answer(false); },
    drawn: (node) => { if (q && !node.open) { node.showModal(); if (q.needs.length) show("sure", q.needs[0].name); } else if (!q && node.open) node.close(); } },
    q && h("form", { class: "compose", onsubmit: (event) => { event.preventDefault(); answer(true); } }, h("h2", { id: "sure-heading", tabindex: -1, autofocus: !q.needs.length }, q.title),
      q.text && h("p", null, q.text), q.facts?.length > 0 && h("ul", { class: "facts-of" }, q.facts.map((fact) => h("li", { key: fact }, fact))),
      q.needs.map((one) => field(one, q.data, set, { scope: "sure", error: q.error?.name === one.name ? q.error.say : undefined })),
      h("footer", null, h("button", { type: "submit", class: "button strong" }, q.yes), q.instead && h("button", { type: "button", class: "button", onclick: () => { answer(false); q.instead.act(); } }, q.instead.name),
        h("button", { type: "button", class: "button quiet-one", onclick: () => answer(false) }, t("Cancel")))));
}

/** What the hub keeps instead of doing it at once, in words and with the way to it: a check has to let it through first, or its machine can't be reached now. It isn't sent again from here. A message that is held back has its page already. */
export function keptAs({ state: how, reply = {} }) {
  const { guard, id, queued, case: ref } = reply, isHeld = guard?.action === "hold";
  if (isHeld || reply.held) return [ref ? t("A check has to let it through first ({ref})", { ref }) : t("A check has to let it through first"), isHeld ? { name: "Look at it", href: hrefOf("message/" + id) } : may("guard.pass") ? { name: "Look at it", href: location.search + "#/messages?show=held" } : {}];
  return how === "given" ? [queued ? t("Its machine can't be reached now. The server keeps it as no. {n} and passes it on", { n: queued }) : t("Its machine can't be reached now. The server keeps it and passes it on"), {}] : undefined;
}

/** Does what a button says. What can't be taken back is asked first, with what follows from it, and what needs a reason gets it here. ARGS may be a function that makes them from what was filled in. */
export async function press(verb, args, { facts, preview, instead, needs, title, yes = DEEDS[verb]?.yes ?? DEEDS[verb]?.name, follows = DEEDS[verb]?.sure, ...about } = {}) {
  const fields = needs ?? DEEDS[verb]?.needs ?? [], { verb: own = verb } = DEEDS[verb] ?? {};
  const asking = !follows && !fields.length ? undefined : sure({ title: title ?? wishOf({ verb, name: about.name }), text: follows && t(follows), facts: facts ? [...facts] : [], instead, needs: fields, yes: t(yes) });
  if (asking && preview && question) {
    const mine = question, sample = preview === true ? (typeof args === "function" ? undefined : args) : preview;
    if (sample !== undefined) void tryOut(own, sample).then((reply) => {
      if (question !== mine || reply?.status !== 200) return;
      const extra = Array.isArray(reply.facts) ? reply.facts : reply.summary ? [reply.summary] : [];
      const seen = new Set(mine.facts ?? []), added = extra.filter((line) => line && !seen.has(line));
      if (added.length) { mine.facts = [...(mine.facts ?? []), ...added]; changed(); }
    }).catch(() => {});
  }
  const given = asking ? await asking : {};
  if (!given) return undefined;
  const one = await act(own, typeof args === "function" ? await args(given) : { ...args, ...given }, { ...about, ...(own !== verb && { as: verb }) });
  const kept = keptAs(one);
  if (kept) tell(t("{what}: {how}", { what: wishOf(one), how: kept[0] }), kept[1]);
  else if (DEEDS[verb]?.tells && ["done", "sent"].includes(one.state)) tell(doneWith(one));
  return one;
}
/**
 * The button for VERB, or nothing where the reader may not do it. While the act is under way the same button says so and does nothing. As `word` it is a button with words, otherwise a side
 * action whose name unfolds.
 */
export function does(verb, args, { zone, word, strong, quiet, label, busy = DEEDS[verb].doing, ...about } = {}) {
  const { sign, name, verb: own_ = verb } = DEEDS[verb], under = pending(about.ref ?? about.on?.ref);
  if (!mayAct() || !may(own_, zone)) return null;
  const own = (under?.as ?? under?.verb) === verb, more = { disabled: Boolean(under), "aria-busy": own ? "true" : null }, go = () => void press(verb, args, about);
  if (!word) return deed(sign, own ? busy : label ?? name, go, more);
  return h("button", { key: "does " + verb, type: "button", class: "button" + (strong ? " strong" : quiet ? " quiet-one" : ""), onclick: go, ...more }, sign && !strong && !quiet ? icon(sign) : null, h("span", null, t(own ? busy : label ?? name)));
}
/** Sentences one after the other, with a blank after each that ends as English does. */
export const sentences = (list) => list.filter(Boolean).reduce((all, one) => all + (/[\x21-\x7e]$/.test(all) ? " " : "") + one, "");
export { deeds };
