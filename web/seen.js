import { mayAct, verbs } from "./act.js";
import { through } from "./gate.js";
import { answerOf, isPast, state } from "./store.js";

/**
 * Whether somebody has read something is only said when he could: the page is in front and has the focus, half of it is in sight (of something long its end), nothing lies over it, and all of
 * that for one second. Whatever breaks it begins the second anew. What has only come onto a visible page counts as handed. Nobody reads with the eyes of somebody else or in the past.
 */
const REST = 1000, TOGETHER = 1000;
const seen = new Set(), handed = new Set(), waiting = new Map(), inSight = new Map(), nodes = new WeakMap(), all = new Set();
let timer = 0, sight;

export const isMine = (m) => { const me = state.who?.person; return Boolean(me) && (m.who?.some((one) => one.reader === me) ?? m.to?.some((to) => to === me || to === "@" + me)); };
const isLooking = () => !document.hidden && document.hasFocus() && !isPast() && mayAct();
/** Whether something else lies over a node where one would read it: a window, a list that is open, or the page of something else. */
function isCovered(node) {
  const { left, right, top, bottom } = node.getBoundingClientRect(), x = Math.min(innerWidth - 1, Math.max(0, (left + right) / 2)), y = Math.min(innerHeight - 1, Math.max(0, (Math.max(0, top) + Math.min(innerHeight, bottom)) / 2)), over = document.elementFromPoint(x, y);
  return !over || !(node.contains(over) || over.contains(node));
}
/** Many of them go together, once a second at most. It isn't an act of a person: when it gets lost, nobody has to hear of it, and the next look says it again. */
function send() {
  timer = 0;
  for (const [key, ids] of waiting) {
    const [verb, more] = key.split(" "), list = [...ids];
    waiting.delete(key);
    const body = JSON.stringify({ key: crypto.randomUUID().replaceAll("-", ""), args: { ids: list, ...(more && { [more]: true }) } });
    void through(() => answerOf("/do/" + verb, { method: "POST", headers: { "Content-Type": "application/json", "X-Swarm-Token": state.answerToken }, body }))
      .then(({ isOk }) => { if (!isOk) for (const id of list) (more ? handed : seen).delete(verb + " " + id); });
  }
}
function note(key, id) { waiting.set(key, (waiting.get(key) ?? new Set()).add(id)); timer ||= setTimeout(send, TOGETHER); }
function begin(node) {
  const { verb, id } = nodes.get(node) ?? {}, key = verb + " " + id;
  if (!verb || seen.has(key) || inSight.has(node)) return;
  inSight.set(node, setTimeout(() => { inSight.delete(node); if (!node.isConnected || !isLooking() || isCovered(node)) return; seen.add(key); note(verb, id); }, REST));
}
const stop = (node) => { clearTimeout(inSight.get(node)); inSight.delete(node); };
const stopAll = () => { for (const node of [...inSight.keys()]) stop(node); };
/** Lets go what has left the page: a list is drawn anew at each visit, and what is watched stays in memory. */
let most = 200;
function tidy() {
  for (const node of all) if (!node.isConnected) { all.delete(node); sight.unobserve(node); stop(node); }
  most = Math.max(200, 2 * all.size);
}
const beginAll = () => { tidy(); for (const node of all) if (nodes.get(node)?.isIn) begin(node); };
function changedSight(entries) {
  for (const { target, intersectionRatio, isIntersecting, boundingClientRect: box, rootBounds } of entries) {
    const one = nodes.get(target), key = one.verb + " " + one.id, isLong = rootBounds && box.height > rootBounds.height * 0.9;
    one.isIn = isIntersecting && (isLong ? box.bottom <= rootBounds.bottom + 4 : intersectionRatio >= 0.5);
    if (one.isIn && isLooking()) begin(target); else stop(target);
    if (one.isMail && isIntersecting && isLooking() && !handed.has(key)) { handed.add(key); note(one.verb + " handed", one.id); }
  }
}
/** Watches the node of something from now on and says with VERB that ID was read. */
export const watch = (verb, id, { isMail = false } = {}) => (node) => {
  if (seen.has(verb + " " + id) || !verbs.has(verb) || nodes.get(node)?.id === id) return;
  sight ??= new IntersectionObserver(changedSight, { threshold: [0, 0.5, 1] });
  nodes.set(node, { verb, id, isMail });
  all.add(node);
  sight.observe(node);
  if (all.size > most) tidy();
};
export const watched = (m) => watch("seen", m.id, { isMail: true });
for (const kind of ["blur", "pagehide"]) addEventListener(kind, stopAll);
document.addEventListener("visibilitychange", () => (document.hidden ? stopAll() : beginAll()));
addEventListener("focus", beginAll);
