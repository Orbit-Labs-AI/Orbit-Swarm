/* How a message is told, wherever one meets it: who says it, to whom, and in which words. Every list and every page takes them from here, so that the same message reads the same everywhere. */
import { h } from "./dom.js";
import { wordsOfHub } from "./hub-words.js";
import { find, HELD, hrefOf, taskName, zoneName } from "./parts.js";
import { plain } from "./plain.js";
import { learn, t } from "./say.js";
import { state, zoneAt } from "./store.js";
import { nameOf } from "./tell.js";
import { count, listing, ROLE } from "./words.js";

learn({ everybody: "所有人", "The user": "你", "the board's owner": "看板所有者", you: "你", "The hub": "调度服务", "all of {zone}": "{zone}全体", "{role}, {zone}": "{zone}的{role}" });

const OFFICES = { all: "everybody", lead: "Lead", user: "the board's owner", hub: "The hub" };
/** Whom an address means: a person or an agent by his name, a zone and a task by what they are called, a role by the zone that it serves. HERE is the zone from where it was written. */
export function addressee(address, here) {
  const [, kind, place, role] = /^@?(?:(zone|task|item):)?([^/]*)(?:\/(.*))?$/.exec(address);
  if (kind ? kind !== "zone" : /^T\d+$/.test(place)) return taskName(place);
  const isZone = kind === "zone" || place === "here" || place === "*" || zoneAt(place), zone = place === "*" ? t("Whole swarm") : zoneName(place === "here" ? here : place);
  if (role && isZone) return role === "*" ? t("all of {zone}", { zone }) : t("{role}, {zone}", { role: ROLE[role] ?? role, zone });
  return isZone ? zone : place === state.who?.person ? t("you") : Object.hasOwn(OFFICES, place) ? t(OFFICES[place]) : role ? place + "/" + role : place;
}
/** Whom a message is for, in one line, the first MOST of them by name. */
export const receivers = (m, most = 4) => listing([...m.to.slice(0, most).map((to) => addressee(to, m.zone)), m.to.length > most && "+" + count(m.to.length - most)]);
/** Whom a message speaks to, as one would write it, the first MOST of them: each with an @. */
export const mention = (m, most = 4) => h("span", { class: "at" }, m.to.slice(0, most).map((to) => "@" + addressee(to, m.zone)).join(" "), m.to.length > most ? " +" + count(m.to.length - most) : "");

/** What a message says; those it is addressed to stand beside its sender already. */
const spoken = new Map();
export function wordsOf(m) {
  const { id, text } = m;
  if (!text) return undefined;
  if (!m.isLost && (m.from === "hub" || m.type === "notice")) return wordsOfHub(text);
  const known = spoken.get(id);
  if (known?.text === text) return known.words;
  let isWhole = true;
  const words = plain(text.replace(/^(?:@(?:(?:zone|task|item):)?[\w.*:-]+(?:\/[\w.*-]+)?[\s,:，：]+)+/, ""), (key) => { const task = find(key); isWhole &&= Boolean(task) || typeof key !== "number"; return task; });
  if (spoken.size > 2000) spoken.clear();
  if (isWhole) spoken.set(id, { text, words }); // the name of a task that it speaks of may still be on its way
  return words;
}
/** A message beside the picture: who says it, its number and when; and in two lines to whom and what. */
export const saidRow = (m, { now, tell }) => h("a", { key: m.key ?? m.id, class: "row said" + (m.type === "question" && !m.answered ? " question" : ""), href: hrefOf("message/" + m.id) },
  h("b", null, nameOf(m.from)), h("small", { class: "facts" }, h("span", { class: "no" }, "#" + m.id), h("time", null, tell(m.at, now))),
  h("p", null, mention(m, 2), " ", m.isComing ? null : wordsOf(m) ?? HELD));
