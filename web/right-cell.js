import { act, may, pending } from "./act.js";
import { entered, openAt, option, walk } from "./choice.js";
import { DEEDS, sure } from "./deeds.js";
import { h } from "./dom.js";
import { explain } from "./legend.js";
import { isPhone } from "./pane.js";
import { zoneName } from "./parts.js";
import { ADDS, allows, change, NAMES, RIGHTS, rightIn } from "./rights.js";
import { language, learn, t } from "./say.js";
import { changed, state, zoneAt } from "./store.js";
import { day, listing } from "./words.js";

learn({
  "The board's owner": "看板所有者",
  You: "你", Guests: "访客", "the whole swarm": "整个 Swarm", Right: "权限", inherited: "沿用上级", "ends {when}": "{when}到期",
  "Each right holds those before it; the more bars, the more somebody may do.": "每一级包含前面的各级；横杠越多，能做的越多。",
  "{who} in {zone}": "{who}在{zone}", "The zone above gives “{right}”. Less than that can only be set there.": "上级分区已给“{right}”，要更低只能在上级改。", "Change the right of {who} in {zone}": "更改{who}在{zone}的权限",
  "Change the right": "更改权限", "Changing the right": "正在更改权限", "Changed the right: {name}": "已更改权限：{name}", "From “{was}” to “{will}”.": "从“{was}”改为“{will}”。",
  "{who} can no longer {what}.": "{who}不能再{what}。", "{who} no longer knows that it exists.": "{who}不再知道有这个分区。", "{zones} change along with it.": "{zones}随之改变。", "{zones} and {n} more": "{zones}等 {n} 个分区",
  "This is your own right: somebody else who manages has to give it back.": "这是你自己的权限，之后要由别的管理者恢复。",
});
DEEDS["member.grant"] = DEEDS["member.deny"] = { sign: "lock", name: "Change the right", doing: "Changing the right", done: "Changed the right: {name}" };

export const bars = (level) => h("span", { class: "right-bars", "data-sign": "bar/right", "aria-hidden": true }, [1, 2, 3, 4, 5].map((n) => h("i", { class: n <= level ? "on" : null })));
explain({ "bar/right": { name: "Right", says: "Each right holds those before it; the more bars, the more somebody may do.", draw: () => bars(3) } });

export const nameOf = ({ id, title, isMe }) => (isMe ? t("You") : id === "guest" ? t("Guests") : title && title !== id ? title : id === "user" ? t("The board's owner") : id);
export const placeName = (zone) => (zone === "*" ? t("the whole swarm") : zoneName(zone));
const inPlace = ({ person, zone }) => ({ who: nameOf(person), zone: placeName(zone) });

const SHOWN = 4;
/** What somebody gets by a change and what he loses, each in a sentence, and where else it holds. */
export function consequences({ person, zone }, right) {
  const { was, will, along } = change(zone, right, person.grants, [...state.zones.keys()], zoneAt), who = nameOf(person), rank = [5, 4, 3, 2, 1], names = along.slice(0, SHOWN).map(zoneName).join(language() === "zh" ? "、" : ", ");
  return { was, will, facts: [
    ...rank.toReversed().filter((n) => n > was && n <= will).map((n) => t("{who} can then {what}.", { who, what: t(ADDS[n]) })), ...(will ? rank.filter((n) => n > will && n <= was).map((n) => t("{who} can no longer {what}.", { who, what: t(ADDS[n]) })) : [t("{who} no longer knows that it exists.", { who })]),
    along.length > 0 && t("{zones} change along with it.", { zones: along.length > SHOWN ? t("{zones} and {n} more", { zones: names, n: language() === "zh" ? along.length : along.length - SHOWN }) : names }),
    person.isMe && will < was && t("This is your own right: somebody else who manages has to give it back.")].filter(Boolean) };
}

/** One list serves all cells: it opens at the one that was pressed. */
let asked;
async function choose(right) {
  const { person, zone } = asked, { was, will, facts } = consequences(asked, right);
  document.getElementById("right-of").hidePopover();
  if (was === will && !person.grants.some((one) => one.zone === zone)) return;
  if (!(await sure({ title: t("Change the right of {who} in {zone}", inPlace({ person, zone })), text: t("From “{was}” to “{will}”.", { was: t(NAMES[was]), will: t(NAMES[will]) }), facts, yes: t("Change the right") }))) return;
  const args = { person: person.id, ...(zone === "*" ? { all: true } : { zone: [zone] }) };
  await act(right === "none" ? "member.deny" : "member.grant", right === "none" ? args : { ...args, right }, { ref: "person/" + person.id, name: t("{who} in {zone}", inPlace({ person, zone })) });
}
export function rightMenu() {
  const { level, from } = asked ? rightIn(asked.zone, asked.person.grants, zoneAt) : {}, most = asked?.person.id === "guest" ? 1 : 5;
  return h("div", { id: "right-of", key: "right-of", class: "menu options told", popover: "auto", role: "listbox", "aria-label": t("Right"), ontoggle: entered, onkeydown: walk }, asked && [
    h("header", { class: "whom", key: "whom" }, h("b", null, t("{who} in {zone}", inPlace(asked))), from > 0 ? h("small", null, t("The zone above gives “{right}”. Less than that can only be set there.", { right: t(NAMES[from]) })) : null),
    RIGHTS.slice(0, most + 1).map((right, i) => option({ name: t(NAMES[i]), says: allows(i) }, i === level, { key: right, disabled: i < from, onclick: () => void choose(right) }))]);
}
/** What PERSON may do in the zone ID: five bars and its name, and where it comes from. Whoever may change it presses on it, though not on a phone, where one reads rights and doesn't set them. */
export function rightCell(person, id) {
  const { level, from, isEverywhere } = rightIn(id, person.grants, zoneAt), isUnderWay = pending("person/" + person.id)?.args.zone?.includes(id), until = person.grants.find((one) => one.zone === id)?.until, isOpenToGuests = person.id !== "guest" || !zoneAt(id)?.isolated;
  const words = [level ? bars(level) : null, h("span", null, isUnderWay ? t("Changing the right") : t(NAMES[level])), level && level === from && !isEverywhere ? h("small", null, t("inherited")) : until ? h("small", null, t("ends {when}", { when: day(until) })) : null];
  if (person.id === "user" || isPhone() || !isOpenToGuests || !may("member.grant", id)) return h("span", { class: level ? "right" : "right none" }, words);
  return h("button", { type: "button", class: level ? "right" : "right none", "aria-haspopup": "listbox", "aria-label": listing([t("Change the right of {who} in {zone}", inPlace({ person, zone: id })), t(NAMES[level])]), disabled: isUnderWay, onclick: (event) => { asked = { person, zone: id }; openAt("right-of", event.currentTarget); changed(); } }, words);
}
