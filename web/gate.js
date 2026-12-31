/**
 * The one way from the page to the hub, and the one place that asks again. While the hub answers, questions go side by side. As soon as one gets no answer or hears that it is too much at once, all others wait behind one
 * that tries alone, after a pause that doubles each time and has some chance in it, so that a hundred pages don't come back in the same moment. When that one is answered the others follow, in groups that grow.
 */
const FIRST = 300, MOST = 60_000, MANY = 32;
/** Nobody answers, or what stands before the hub says that nobody does: a proxy (502 to 504), or the one that keeps a tunnel to it (520 to 530). */
export const isAway = (status) => !status || (status >= 502 && status <= 504) || (status >= 520 && status <= 530);
/** The pause after the Nth vain try, in ms. */
export const restAfter = (n, chance = Math.random()) => Math.min(MOST, FIRST * 2 ** (n - 1)) * (0.5 + chance);
/** The same while nobody answers and somebody looks at the page: one, two and four seconds, then eight and never more, which chance only makes shorter. */
export const returnsAfter = (n, chance = Math.random()) => Math.min(8000, 1000 * 2 ** (n - 1)) * (0.5 + chance / 2);

const queue = [], hearers = new Set();
let round = 0, vain = 0, opensAt = 0, width = MANY, out = 0, timer = 0, answered = 0, heardAt = 0, shut;
/** When somebody last got through. */
export const lastAnswer = () => heardAt;
/** Since when nobody gets through, and whether the hub itself wants to be left alone: {since, isBusy}. */
export const shutSince = () => shut;
/** How long nobody may ask yet, in ms. */
export const opensIn = () => Math.max(0, opensAt - Date.now());
/** Hears of each vain try, with its answer. */
export const onVain = (hear) => void hearers.add(hear);

function next() {
  clearTimeout(timer);
  const left = opensIn();
  if (left) { timer = setTimeout(next, left); timer?.unref?.(); }
  else while (queue.length && out < width) { out++; queue.shift()(); }
}
/** Somebody presses "Connect now", comes back to the page, or the device says that it has a line again: the next try goes at once, and waits for none that is still under way on the old one. */
export function knock() {
  vain = opensAt = out = 0;
  round++;
  next();
}
/**
 * Asks with SEND when it is its turn, and gives back the answer, {status, wait} with whatever else it holds. What was turned away goes to the end of the queue, TRIES times at most; what got no answer at all waits until
 * somebody answers again, unless it is in a hurry. If others were answered meanwhile it lies with this question ALONE, which then rests by itself, longer each time. An answer with ISOWN says something of this question
 * only, whatever its status, and a SEND that finds nothing left to ask gives none.
 */
export async function through(send, { isFirst = false, tries = 4, isHurried = false } = {}) {
  for (let n = 1, alone = 0, before = Infinity; ; n++) {
    await new Promise((go) => { queue[isFirst ? "unshift" : "push"](go); next(); });
    const own = round, began = Date.now(), reply = await send().catch((error) => ({ status: 0, error })), isVain = Boolean(reply) && (reply.status === 429 || isAway(reply.status)) && !reply.isOwn;
    if (own === round) { // of all that were on their way when the door shut, one alone counts
      out--;
      if (isVain) {
        round++;
        out = 0;
        width = 1;
        shut = { since: shut?.since ?? Date.now(), isBusy: reply.status === 429 || reply.wait > 0 };
        const isLooked = isAway(reply.status) && !document.hidden; // a try that hung for seconds has waited already
        opensAt = Math.max(Date.now() + (reply.wait ?? 0) * (1 + Math.random() / 4), isLooked ? began + returnsAfter(++vain) : Date.now() + restAfter(++vain));
        for (const hear of hearers) hear(reply.status);
      } else if (reply) {
        answered++;
        heardAt = Date.now();
        vain = 0;
        shut = undefined;
        width = Math.min(MANY, 2 * width);
      }
    }
    next();
    if (!isVain || (reply.status ? n >= tries : isHurried)) return reply;
    if (alone || answered > before) await new Promise((done) => setTimeout(done, restAfter(++alone)));
    before = answered;
  }
}

/** Loading the whole page again is a question, too. One that goes round in a circle has to stop: after three times in two minutes only a person begins it again. Says whether it goes. */
const LOADS = "swarm loads", CIRCLE = 3, SPAN = 120_000;
export function reload({ isWished = false } = {}) {
  const at = Date.now(), lately = JSON.parse(sessionStorage.getItem(LOADS) ?? "[]").filter((one) => at - one < SPAN);
  if (!isWished && lately.length >= CIRCLE) return false;
  sessionStorage.setItem(LOADS, JSON.stringify([...lately, at]));
  location.reload();
  return true;
}
