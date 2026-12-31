import { h } from "./dom.js";
import { icon } from "./icons.js";
import { learn, t } from "./say.js";

learn({ "{label}: {name}": "{label}：{name}", "Look for": "筛选", "Nothing fits.": "无匹配选项。" });
const said = (text) => (typeof text === "string" ? t(text) : text);
const MANY = 12, EDGE = 8, GAP = 6;
let typed = { id: "", words: "" };

/** A list opens at its button, on one edge with it: under it or, where there is no room, above, to the right or, where it would leave the window, to the left. */
export function place(list, button) {
  const at = button.getBoundingClientRect(), own = list.getBoundingClientRect(), wide = Math.max(own.width, at.width), last = innerWidth - EDGE - wide, below = innerHeight - at.bottom - GAP - EDGE, above = at.top - GAP - EDGE, isUp = own.height > below && above > below;
  list.style.minWidth = `${at.width}px`;
  list.style.maxHeight = `${Math.max(160, isUp ? above : below)}px`;
  list.style.left = `${Math.max(EDGE, Math.min(last, at.left > last ? at.right - wide : at.left))}px`;
  list.style.top = isUp ? "auto" : `${at.bottom + GAP}px`;
  list.style.bottom = isUp ? `${innerHeight - at.top + GAP}px` : "auto";
}
const anchors = new WeakMap(), optionsOf = (list) => [...list.querySelectorAll("button:not(:disabled)")].filter((one) => one.checkVisibility()), buttonOf = (list) => anchors.get(list) ?? [...document.querySelectorAll(`[popovertarget="${list.id}"]`)].find((one) => one.checkVisibility());
/** Arrows, Home and End walk through the list, a letter leads to the next name that begins with it, and closing gives the focus back. */
export function walk(event) {
  const list = event.currentTarget, all = optionsOf(list), at = all.indexOf(document.activeElement), isTyping = event.target.localName === "input";
  const to = { ArrowDown: at + 1, ArrowUp: at < 0 ? all.length - 1 : at - 1, Home: isTyping ? undefined : 0, End: isTyping ? undefined : all.length - 1 }[event.key]
    ?? (!isTyping && /^\S$/u.test(event.key) && !event.metaKey && !event.ctrlKey ? [...all.slice(at + 1), ...all.slice(0, at + 1)].map((one) => all.indexOf(one)).find((i) => all[i].textContent.trim().toLowerCase().startsWith(event.key.toLowerCase())) : undefined);
  if (to !== undefined && all.length) { event.preventDefault(); all[(to + all.length) % all.length].focus(); }
  if (event.key === "Enter" && isTyping && all[0]) { event.preventDefault(); all[0].click(); }
}

/** A list that opens stands at its button and takes the focus to its chosen entry; it gives the focus back when it closes. */
export function entered({ target: list, newState }) {
  const button = buttonOf(list), isOpen = newState === "open";
  if (isOpen) place(list, button);
  button?.setAttribute("aria-expanded", String(isOpen));
  if (!isOpen) { if (list.contains(document.activeElement) || document.activeElement === document.body) button?.focus(); return; }
  const chosen = optionsOf(list).find((one) => one.matches("[aria-selected=true], [aria-current=true]"));
  (list.querySelector("input") ?? chosen ?? optionsOf(list)[0])?.focus();
  chosen?.scrollIntoView({ block: "nearest" });
}

/** Opens the list ID at any BUTTON: for one list that serves many, such as the cells of a table. Its contents come with the next drawing, so it is placed after that. */
export function openAt(id, button) {
  const list = document.getElementById(id);
  anchors.set(list, button);
  requestAnimationFrame(() => requestAnimationFrame(() => list.showPopover()));
}

/** One line of a list: a tick where it is chosen, its name with what it says below that, as DEEP as it lies in others, and a short fact at the right edge, before it a meter where it has a SHARE. */
export const option = ({ name, says, note, deep, share }, isChosen, more) => h("button", { type: "button", role: "option", "aria-selected": String(isChosen), tabindex: -1, style: share === undefined ? null : `--share: ${share.toFixed(3)}`, ...more },
  isChosen ? icon("tick") : h("span", { class: "icon" }), h("span", { style: deep ? "--deep: " + deep : null }, name, says ? h("small", null, says) : null), note !== undefined ? h("small", null, note) : null);

/**
 * One choice out of many: a button that says what is chosen, and a list that opens from it. CHOICES are {value: name} or {value: {name,
 * note}}, the note being a count or a short fact at the right edge. A long list can be narrowed by typing. Where "" stands for everything,
 * the button is lit as long as something else is chosen, so that nobody overlooks what he doesn't see. Choices with a `group` {name, says} stand below its
 * name; `says` stands below the name of one, `shown` is what the button says instead of the name, `deep` how far it lies in those above it, `share` how much of the largest one it is. ABOUT explains above the list what one chooses here, TIP on the button in one sentence.
 * SAYS stands on the button, without a light, where the page itself tells what is chosen.
 */
export function choice(label, choices, chosen, choose, { about, tip, says } = {}) {
  const id = "pick-" + label.replace(/\W+/g, "-").toLowerCase(), all = Object.entries(choices).map(([value, one]) => ({ value, name: said(one?.name ?? one), shown: one?.shown, note: one?.note, says: one?.says, group: one?.group, deep: one?.deep, share: one?.share })), now = all.find((one) => one.value === (chosen ?? "")) ?? all[0];
  const words = typed.id === id ? typed.words.toLowerCase() : "", list = words ? all.filter((one) => String(one.name).toLowerCase().includes(words)) : all;
  const opened = (event) => {
    if (event.newState !== "open" && typed.id === id) { typed = { id: "", words: "" }; dispatchEvent(new Event("route")); }
    entered(event);
  };
  return h("span", { class: "choice", key: id },
    h("button", { type: "button", class: now?.value && all[0].value === "" && !says ? "button select on" : "button select", popovertarget: id, "aria-haspopup": "listbox", "aria-label": t("{label}: {name}", { label: said(label), name: now?.name ?? "" }), tip }, says ? null : h("em", null, said(label)), h("span", null, says ?? now?.shown ?? now?.name), now?.note !== undefined && !now.shown && !says ? h("small", null, now.note) : null),
    h("div", { id, class: about ? "menu options told" : "menu options", popover: "auto", role: "listbox", "aria-label": said(label), ontoggle: opened, onkeydown: walk }, about,
      all.length > MANY ? h("label", { class: "narrow", key: "narrow" }, icon("search"), h("input", { type: "search", placeholder: t("Look for"), "aria-label": t("Look for"), value: words, autocomplete: "off", spellcheck: "false", oninput: (event) => { typed = { id, words: event.target.value }; dispatchEvent(new Event("route")); } })) : null,
      list.map((one, i) => [one.group && one.group !== list[i - 1]?.group && h("p", { key: "of " + one.group.name, class: "kind-of" }, h("b", null, said(one.group.name)), h("span", null, said(one.group.says))), option(words ? { ...one, deep: 0 } : one, one === now, { key: "is " + one.value, onclick: () => { document.getElementById(id).hidePopover(); choose(one.value); } })]),
      list.length ? null : h("p", null, t("Nothing fits."))));
}
