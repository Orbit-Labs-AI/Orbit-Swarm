import { act, may } from "./act.js";
import { deed, deeds } from "./deed.js";
import { DEEDS, press, WHY } from "./deeds.js";
import { h } from "./dom.js";
import { control } from "./form.js";
import { isPhone } from "./pane.js";
import { empty } from "./parts.js";
import { language, learn, t } from "./say.js";
import { ask, changed } from "./store.js";
import { go } from "./tell.js";
import { count, listing, percent, some } from "./words.js";

learn({
  "Rules of the check": "检查规则", "A text is stopped when a rule finds its words close together and its score reaches the limit; for texts from outside that limit is the lowest.": "一段文字里同时出现某条规则的词语，且分数达到界限，就会被拦下；来自外部的内容界限最低。", Score: "分数", "a fixed form": "固定格式", "stopped {n}, {share} rightly": "拦下 {n} 次，{share}拦对", "Rule in use": "启用这条规则", "What it looks for": "识别的词语",
  "Try it": "试一试", "Trying it": "正在试算", "# change": "{n} 处改动", "# changes": "{n} 处改动", "Drop the changes": "放弃改动", "Turn it on": "启用", "Turn it on all the same": "仍然启用", "Turning it on": "正在启用", "The new rules hold": "新规则已启用",
  "Compared over {texts}: nothing would change.": "对比了{texts}，结果没有变化。", "Compared over {texts}": "对比了{texts}", "# text": "{n} 段内容", "# texts": "{n} 段内容", "Would be stopped as well": "会多拦下", "Would go through now": "会改为放行",
  "It would let through {n} that were rightly stopped.": "有 {n} 条本来拦对的内容会被放行。", "It would stop {n} that are harmless.": "会误拦 {n} 条无害的内容。", "It can't be turned on: {why}": "暂时不能启用：{why}", "It holds for every text from now on, on every machine. You can go back to the earlier rules at any time.": "从现在起对所有机器上的每段内容生效，之后随时可以改回。", "An administrator turns it on.": "由管理员启用。", "View only on phone.": "手机上仅可查看，不能修改。"
});
DEEDS["guard.use"] = { sign: "tick", name: "Turn it on", doing: "Turning it on", done: "The new rules hold", needs: [{ ...WHY, about: undefined }], sure: "It holds for every text from now on, on every machine. You can go back to the earlier rules at any time.", tells: true };

/** The rules as they are in force, what somebody has changed on them, and what a trial has found: {rows, set, patch, families, scores, off, words, trial}. Nothing holds before it was tried and turned on. */
let shown;
export async function openRules() {
  shown = {};
  changed();
  try { shown = { ...(await ask("guard.rules", {}, { fresh: true })), scores: {}, off: {}, words: {} }; } catch (error) { shown = { error: error.message }; }
  changed();
}
const shut = () => { shown = undefined; changed(); }, change = (what, name, value) => { shown[what] = { ...shown[what], [name]: value }; shown.trial = undefined; changed(); };
const wordsOf = (family) => shown.words[family] ?? shown.families[family] ?? [], isOff = (rule) => shown.off[rule.id] ?? rule.off, scoreOf = (rule) => shown.scores[rule.id] ?? rule.score;
/** What differs from the rules in force, as {rules, families}: only that goes to the hub, on top of what they change already. */
function changes({ rows, families, scores, off, words }) {
  const rules = rows.filter((one) => (off[one.id] ?? one.off) !== one.off || (scores[one.id] ?? one.score) !== one.score), changed = Object.keys(words).filter((name) => JSON.stringify([...words[name]].sort()) !== JSON.stringify([...families[name]].sort()));
  return { rules, families: changed, n: rules.length + changed.length };
}
/** The whole set as the hub reads it. Exported for its test: a rule that is off has no other change, and a word that somebody takes away is written with a minus. */
export function patchOf(own) {
  const { patch, families, scores, off, words } = own, made = changes(own), rules = new Map((patch.rules ?? []).map((one) => [one.id, one])), dead = new Set(patch.off ?? []), lists = { ...patch.families };
  for (const { id, score, ...rule } of made.rules) {
    if (off[id] ?? rule.off) dead.add(id); else dead.delete(id);
    if (scores[id] !== undefined && scores[id] !== score) rules.set(id, { ...rules.get(id), id, score: scores[id] });
  }
  for (const id of dead) rules.delete(id);
  for (const name of made.families) {
    const added = words[name].filter((word) => !families[name].includes(word)), gone = families[name].filter((word) => !words[name].includes(word)), before = (patch.families?.[name] ?? []).filter((word) => !gone.includes(word) && !added.includes(word.replace(/^-/, "")));
    lists[name] = [...before, ...added, ...gone.map((word) => "-" + word)];
  }
  return { ...patch, ...(rules.size && { rules: [...rules.values()] }), ...(!rules.size && patch.rules && { rules: [] }), ...((dead.size || patch.off) && { off: [...dead] }), ...(Object.keys(lists).length && { families: lists }) };
}
async function tryIt() {
  const own = shown;
  Object.assign(own, { isTrying: true, error: undefined });
  changed();
  const { reply } = await act("guard.try", { file: { name: "rules.json", text: JSON.stringify(patchOf(own)) } }, { ref: "guard/rules", isTold: true });
  Object.assign(own, reply?.set ? { trial: reply } : { error: reply?.say }, { isTrying: false });
  changed();
}
const isWorse = ({ attacks, harmless }) => attacks.lost.length > 0 || harmless.lost.length > harmless.won.length;
async function turnOn() {
  const { trial } = shown, one = await press("guard.use", { set: trial.set, ...(isWorse(trial) && { anyway: true }) }, { ref: "guard/rules" });
  if (["done", "sent"].includes(one?.state)) shut();
}

/** Two words of each group, in the language of the page: enough to know a rule by. */
const HAN = /\p{Script=Han}/u, isOurs = (word) => HAN.test(word) === (language() === "zh");
const looksFor = ({ near, match }) => (match ? t("a fixed form") : (near ?? []).map((family) => listing(wordsOf(family).filter((word) => !word.startsWith("/") && isOurs(word)).slice(0, 2).map((word) => word.replace(/\*$/, "")))).filter(Boolean).join(" + "));
function row(rule) {
  const isOpen = shown.open === rule.id, dead = isOff(rule), readOnly = isPhone();
  return h("li", { key: rule.id, class: "rule" + (dead ? " off" : "") }, h("input", { type: "checkbox", "aria-label": t("Rule in use"), tip: t("Rule in use"), disabled: readOnly, drawn: (node) => { node.checked = !dead; }, onchange: (event) => !readOnly && change("off", rule.id, !event.target.checked) }),
    h("button", { type: "button", class: "rule-words", "aria-expanded": rule.near ? String(isOpen) : null, disabled: !rule.near, onclick: () => { shown.open = isOpen ? undefined : rule.id; changed(); } }, looksFor(rule)),
    h("small", null, rule.n > 0 && rule.wrong !== undefined ? t("stopped {n}, {share} rightly", { n: count(rule.n), share: percent(1 - rule.wrong) }) : null),
    h("input", { type: "number", class: "line short", min: 0.05, max: 0.95, step: 0.05, "aria-label": t("Score"), tip: t("Score"), disabled: dead || readOnly, value: scoreOf(rule), oninput: (event) => { if (readOnly) return; const n = Number(event.target.value); if (n >= 0.05 && n <= 0.95) change("scores", rule.id, n); } }),
    isOpen && h("div", { class: "rule-open", key: "open" }, rule.near.map((family) => h("div", { key: family }, readOnly ? h("p", { class: "soft" }, wordsOf(family).join(", ")) : control({ name: family, kind: "list", max: 400 }, { [family]: wordsOf(family) }, (name, value) => change("words", name, value), { scope: "rules", name: t("What it looks for") })))));
}
const things = (title, list) => list.length > 0 && h("div", { key: title }, h("b", null, title, " ", count(list.length)), h("p", null, list.slice(0, 12).map((thing) => { const [kind, id] = thing.split(":"); return h("span", { key: thing, class: "one-of" }, go(kind + "/" + id, "#" + id)); })));
function found(trial) {
  const texts = some(trial.texts, "text"), { more, fewer } = trial.held, isSame = !more.length && !fewer.length;
  return h("div", { class: "trial", key: "trial", role: "status" }, h("p", null, t(isSame ? "Compared over {texts}: nothing would change." : "Compared over {texts}", { texts })), things(t("Would be stopped as well"), more), things(t("Would go through now"), fewer),
    trial.attacks.lost.length > 0 && h("p", { class: "field-warns" }, t("It would let through {n} that were rightly stopped.", { n: count(trial.attacks.lost.length) })), trial.harmless.lost.length > trial.harmless.won.length && h("p", { class: "field-warns" }, t("It would stop {n} that are harmless.", { n: count(trial.harmless.lost.length) })),
    !trial.ready && h("p", { class: "field-wrong" }, t("It can't be turned on: {why}", { why: listing(trial.why) })));
}

export function rulesWindow() {
  const own = shown, { n } = own?.rows ? changes(own) : { n: 0 }, groups = own?.rows && Map.groupBy(own.rows, (one) => one.class);
  return h("dialog", { key: "rules", class: "window wide rules", "aria-labelledby": "rules-title", onclose: () => shown && shut(), onclick: (event) => { if (event.target.localName === "dialog") shut(); }, drawn: (node) => { if (own && !node.open) node.showModal(); else if (!own && node.open) node.close(); } },
    own && [h("header", { key: "head" }, h("h2", { id: "rules-title", tabindex: -1, autofocus: true }, t("Rules of the check")), deeds(deed("close", "Close", shut))),
      !own.rows ? empty(own.error ?? "Loading.") : h("div", { key: "list", class: "rule-list" }, h("p", { class: "soft" }, t("A text is stopped when a rule finds its words close together and its score reaches the limit; for texts from outside that limit is the lowest.")),
        groups.entries().map(([kind, rules]) => h("section", { key: kind }, h("h3", null, (language() === "zh" && rules[0].zh) || rules[0].about), h("ul", null, rules.map(row)))).toArray()),
      own.rows && h("footer", { key: "foot" }, own.trial && found(own.trial), own.error && h("p", { class: "field-wrong" }, own.error),
        isPhone() ? h("p", { class: "soft", key: "phone-ro" }, t("View only on phone.")) : h("div", { class: "case-deeds" }, own.trial?.ready ? (may("guard.use", "*") ? h("button", { key: "use", type: "button", class: "button strong", onclick: () => void turnOn() }, t(isWorse(own.trial) ? "Turn it on all the same" : "Turn it on")) : h("span", { key: "whose", class: "soft" }, t("An administrator turns it on.")))
          : h("button", { key: "try", type: "button", class: "button strong", disabled: !n || own.isTrying, "aria-busy": own.isTrying ? "true" : null, onclick: () => void tryIt() }, t(own.isTrying ? "Trying it" : "Try it")),
        n > 0 && [h("span", { key: "n", class: "soft" }, some(n, "change")), h("button", { key: "drop", type: "button", class: "button quiet-one", onclick: () => { Object.assign(own, { scores: {}, off: {}, words: {}, trial: undefined }); changed(); } }, t("Drop the changes"))]))]);
}
