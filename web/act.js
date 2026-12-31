import { knock, opensIn, through } from "./gate.js";
import { refusal } from "./hub-words.js";
import { belongTo, box, discard, isAtRisk, isLasting, tidy } from "./keep.js";
import { LIMITS } from "./limits.js";
import { confirmation } from "./passkey.js";
import { language } from "./say.js";
import { answerOf, ask, changed, isGuest, isPast, leave, load, now, onChange, state } from "./store.js";
import { shaped } from "./wire.js";

/**
 * Whatever somebody does on the page goes one way: an act with a key of its own stands in the outbox, goes to the hub as one command, and ends when what came of it has come back with the
 * stream. Nothing on the page changes before that; it says "pausing" and never "paused" too early. An act without an answer is sent again under the same key, so it happens once.
 */
const DAY = 86_400_000, FIRST = 850, GROWS = 1.7, MOST = 15_000;
export const restAfter = (tries) => Math.min(MOST, Math.round(FIRST * GROWS ** Math.max(0, tries - 1)));

/** What becomes of an act with an answer of the hub, at the time AT. Without any answer the status is 0. All rows of the table in the book stand here, and nowhere else. */
export function follow(one, { status, error, case: way, wait = 0, seq = null, after = null }, at) {
  const { next: _, ...rest } = one;
  if (status === 200) return { ...rest, state: "sent", error: undefined, seq, after };
  if (status === 202) return { ...rest, state: "given" };
  if (error === "maybe") return { ...rest, state: "unsure", error };
  if (status === 401) return way === "revoked" ? { ...rest, state: "cut", error } : { ...rest, state: "kept", error };
  if (![0, 426, 429, 502, 503, 504].includes(status)) return { ...rest, state: "refused", error };
  if (at - one.at >= DAY) return { ...rest, state: "unsure", error: "late" };
  return { ...rest, state: "kept", error: status ? error : "line", next: at + Math.max(wait, restAfter(one.tries)) };
}
export const isAnswered = (one) => one.state === "sent" && one.seq !== undefined;
/** Whether the page shows by now what came of an act: by the number of its commit, by how far each machine was, or by the receipt of a narrower window. */
export function isCovered({ seq, after }, { seq: at, seen = {}, applied }) {
  if (typeof after === "string") return Boolean(applied?.has(after));
  if (after) return Object.entries(after).every(([hub, n]) => (seen[hub] ?? 0) >= n);
  return typeof seq !== "number" || at >= seq;
}

/** The functions that the hub offers this reader, by name: what a button may be made of, whether it can be taken back, what it needs. */
export const verbs = new Map();
let digest;
export async function learnVerbs() {
  const table = await ask("table", {}, { fresh: true });
  if (table.digest === digest) return;
  digest = table.digest;
  verbs.clear();
  for (const one of table.functions) if (one.kind === "verb") verbs.set(one.name, one);
  changed();
}
const LEVELS = ["", "see", "say", "work", "lead", "admin"];
/** Nobody acts as a guest or with the eyes of somebody else, nor in a closed chapter, which can only be joined to the present again. */
export const mayAct = (verb) => state.ready && (!isPast() || verb === "chapter.reopen") && !state.who?.as && !isGuest() && Boolean(state.who?.person ?? state.owner);
const levelIn = (zone, rights) => (zone ? rights[zone] ?? rights["*"] ?? 0 : Math.max(0, ...Object.values(rights))); // without a zone it is about to be chosen, and one that allows it is enough
/** Whether this reader leads ZONE: some verbs ask for more than their right when the thing is somebody else's. */
export const leads = (zone, verb) => mayAct(verb) && (!state.who?.rights || levelIn(zone, state.who.rights) >= LEVELS.indexOf("lead"));
/** Whether he may change what others have decided there. */
export const administers = (zone) => mayAct() && (!state.who?.rights || levelIn(zone, state.who.rights) >= LEVELS.indexOf("admin"));
/** Whether VERB may stand on a button for something in ZONE. The hub asks again; here it only saves a button that would be refused. */
export function may(verb, zone) {
  const about = verbs.get(verb), rights = state.who?.rights;
  if (!mayAct(verb) || !about) return false;
  const needed = LEVELS.indexOf(about.right);
  return !rights || needed < 0 || levelIn(zone, rights) >= needed;
}

/** The acts of this person that have no end yet, by key: the same as in the box on the disk. */
const acts = new Map();
let last = 0, timer = 0;
export const waiting = () => [...acts.values()];
/** The act that something is waiting for: its page says so beside the button. */
export const pending = (ref) => acts.values().filter((one) => one.ref === ref && ["sent", "kept"].includes(one.state)).toArray().at(-1);
const isOpen = (one) => ["sent", "kept"].includes(one.state) && !isAnswered(one);

/** What can still be taken back, and until when. */
export let offer;
export function forget(key) {
  if (offer?.key === key) offer = undefined;
  acts.delete(key);
  changed();
  return box.drop(key);
}
/** Keeps an act as it stands now. What the hub said to it is for this page alone: on the disk stands only the code. */
async function hold(one, reply) {
  acts.set(one.key, reply ? { ...one, reply } : one);
  changed();
  await box.put(one);
  return one;
}

/** Sends an act to the hub. No answer, or one that nobody can read, is no answer: status 0. */
async function post(one, assertion) {
  const { key, verb, args, on, dry } = one, words = JSON.stringify({ key, args, on, dry, form: { lang: language() } }), token = state.answerToken;
  const { status, body, wait } = await through(() => answerOf("/do/" + verb, { method: "POST", keepalive: words.length < 20_000, headers: { "Content-Type": "application/json", "X-Swarm-Token": token, ...(assertion && { "X-Swarm-Touch": assertion }) }, body: words }), { isFirst: true, tries: 1, isHurried: true });
  if (!status) return { status };
  if (status === 403 && !["right", "person"].includes(body.error)) { // the door knows this page no more: the hub has begun anew since it was opened
    await load();
    if (state.answerToken !== token) return post(one, assertion);
  }
  state.isOut = status === 401 && body.case !== "revoked";
  return { ...body, ...(status >= 400 && body.say && { say: refusal(body.say) }), status, wait: wait || undefined };
}

/** A question that no address has room for, such as what the hub says to a whole task book. */
export const askLong = (name, args) => post({ verb: name, args });
/** What an act would come to, without doing it: only for a verb that says it can be asked so. Nothing is kept, and nobody hears of it. */
export async function tryOut(verb, args) {
  if (!mayAct() || !verbs.get(verb)?.preview) return { status: 0 };
  return post({ key: crypto.randomUUID().replaceAll("-", ""), verb, args: shaped(verbs.get(verb), args, now()), dry: true });
}

/** One window sends at a time, and it looks into the box first: another one may have seen the act through already. */
const deliver = (key, assertion) => navigator.locks.request("swarm acts " + state.mine, async () => {
  const one = await box.get(key);
  if (!one || one.of !== state.mine) { acts.delete(key); return { state: "gone" }; }
  if (isAnswered(one)) return finish(one);
  if (!isOpen(one)) return hold(one);
  if (one.needsTouch && !assertion) return hold({ ...one, state: "kept", error: "touch", next: undefined }); // assertions live only in memory; never retry bare
  const before = (await box.all()).find((other) => one.ref && other.ref === one.ref && other.at < one.at && isOpen(other));
  if (before) return hold({ ...one, state: "kept", error: "order", next: undefined }); // two acts on one thing go in the order in which they were pressed
  if (now() - one.at >= DAY) return hold({ ...one, state: "unsure", error: "late", next: undefined });
  if (opensIn()) return hold({ ...one, state: "kept", error: "line", next: one.needsTouch ? undefined : now() + opensIn() }).finally(arm); // nobody gets through just now, so it waits where one can see it
  const trying = await hold({ ...one, state: "sent", tries: one.tries + 1, next: undefined }), reply = await post(trying, assertion), raw = follow(trying, reply, now());
  const next = raw.state === "kept" && raw.needsTouch ? { ...raw, next: undefined } : raw;
  if (next.state === "cut") { await leave(); return next; }
  if (next.state === "given") { await forget(key); discardWords(one); return { ...next, reply }; }
  if (reply.status === 426) state.isOld = true;
  await hold(next, reply);
  arm();
  if (!isAnswered(next)) return { ...next, reply };
  discardWords(one);
  const about = verbs.get(one.verb), back = verbs.get(about?.undo), until = reply.queued?.due ?? now() + LIMITS.undo; // an answer to a notice waits, and says until when; what holds at once has a verb that turns it round
  if (back && (reply.queued || back.name !== "notice.undo")) offer = { key, verb: one.verb, name: one.name, until, act: { verb: back.name, args: Object.fromEntries(back.args.filter(({ name }) => name in one.args).map(({ name }) => [name, one.args[name]])), more: { ref: one.ref, name: one.name } } };
  return { ...(await finish(next)), reply };
}).then((one) => { if (!isOpen(one)) for (const other of acts.values()) if (other.error === "order" && other.state === "kept" && !other.needsTouch) void deliver(other.key); return one; });
const discardWords = ({ place, written }) => place && discard(place, written);

/** An answered act ends as soon as the page has what came of it. Until then it isn't sent again, whatever happens. */
async function finish(one) {
  if (!isCovered(one, state)) return one;
  acts.delete(one.key);
  await box.drop(one.key);
  state.touched = Date.now(); // whatever was asked before is out of date, however rarely it is asked otherwise: one wants to see what one has just done
  changed();
  return { ...one, state: "done" };
}

/** Only an act that rests has a timer: the next one that is due. */
function arm() {
  clearTimeout(timer);
  const next = Math.min(...acts.values().filter((one) => one.state === "kept" && !one.needsTouch && one.next).map((one) => one.next));
  if (next < Infinity) timer = setTimeout(() => {
    const due = waiting().filter((one) => one.state === "kept" && !one.needsTouch && one.next <= now());
    if (!due.length) return arm(); // a timer may ring a moment before its time
    for (const one of due) void deliver(one.key).then(arm);
  }, Math.max(1, next - now()));
}

/**
 * Does VERB with ARGS. ON is the row as it was seen, {ref, changed}: with a verb that wants it, the hub refuses when somebody was faster. REF is what the page shows as being changed, NAME what
 * the person calls it, DRAFT the words that go with it. A form that shows a refusal beside its field says ISTOLD, so that the bar doesn't say it again. The answer is the act after its first try: "done", "sent" (the page is about to show it), "kept" (it goes on by itself), "given" (the
 * hub holds or queues it), "refused" or "unsure", with the REPLY of the hub.
 */
export async function act(verb, args, { on, ref = on?.ref, name, as, draft, isTold = false, touch = false } = {}) {
  if (!mayAct(verb)) throw new Error("nobody acts here");
  if (ref && offer?.act.more.ref === ref) offer = undefined; // what is done to it now can't be undone by taking back what came before
  last = Math.max(last + 1, now());
  const one = { key: crypto.randomUUID().replaceAll("-", ""), of: state.mine, verb, args: shaped(verbs.get(verb), args, last), on: verbs.get(verb)?.fresh ? on : undefined, ref, name, as, place: draft?.place, written: draft?.at, at: last, state: "sent", tries: 0, ...(touch && { needsTouch: true }) };
  const proof = touch ? await confirmation(one.args, post) : null;
  if (proof?.say) return { state: "refused", reply: proof };
  await hold(one);
  const next = await deliver(one.key, proof?.assertion);
  if (isTold && next.state === "refused") await forget(one.key);
  return next;
}
/** Runs a fresh in-memory passkey ceremony for a kept act that requires touch, then sends it under the same key. */
export async function confirmTouch(key) {
  const one = (await box.get(key)) ?? acts.get(key);
  if (!one || !isOpen(one)) return { state: "gone" };
  knock();
  const proof = await confirmation(one.args, post);
  if (proof?.say) return { ...(await hold({ ...one, state: "kept", error: "touch", next: undefined }, proof)), reply: proof };
  return deliver(key, proof?.assertion);
}
/** Takes the last act back, as an act of its own. */
export function takeBack() {
  const { verb, args, more } = offer.act;
  offer = undefined;
  changed();
  return act(verb, args, more);
}
export function withdraw() { offer = undefined; changed(); }
/** Somebody has looked: what was refused or unsure is settled, or it is done once more as a new act. */
export async function again(key) {
  const one = acts.get(key);
  await forget(key);
  return act(one.verb, one.args, { on: one.on, ref: one.ref, name: one.name });
}

/** The box of whoever looks now. What was under way when the page closed goes on; what somebody else has written here stays shut. */
async function resume() {
  acts.clear();
  offer = undefined;
  tidy();
  for (const one of await box.all()) { acts.set(one.key, one); last = Math.max(last, one.at); }
  if (acts.size) changed();
  for (const one of waiting()) if (isAnswered(one) || (isOpen(one) && !one.needsTouch)) await deliver(one.key); else if (isOpen(one) && one.needsTouch) await hold({ ...one, state: "kept", error: one.error ?? "touch", next: undefined });
}
let live = false, since = 0, table, mine;
const OUTAGE = 3000;
onChange(() => {
  if (!state.ready || !mayAct()) return;
  if (state.mine !== mine) { mine = state.mine; belongTo(mine); void resume(); }
  if (state.table && (state.table !== table || (state.live && !live && !verbs.size))) { table = state.table; learnVerbs().catch((error) => console.error("verbs", error)); }
  if (state.live !== live) { // after a real outage all that waits goes at once; a line that only blinks says nothing about an act, which then keeps its own pauses
    live = state.live;
    if (live && Date.now() - since > OUTAGE) for (const one of waiting()) if (one.state === "kept" && !one.needsTouch) void deliver(one.key);
    since = Date.now();
  }
  for (const one of waiting()) if (isAnswered(one) && isCovered(one, state)) void finish(one);
  missed();
});
/** A receipt can come before its answer or get lost with a line. Then the page asks for a picture that says whether it holds the act; the act itself is never sent for that. */
let asking = 0;
function missed() {
  if (asking || !state.live || !waiting().some((one) => isAnswered(one) && typeof one.after === "string")) return;
  asking = setTimeout(() => { asking = 0; const one = waiting().find((other) => isAnswered(other) && typeof other.after === "string"); if (one) void load({ after: one.after }); }, LIMITS.receipt);
}
addEventListener("online", () => { for (const one of waiting()) if (one.state === "kept" && !one.needsTouch) void deliver(one.key); });
addEventListener("beforeunload", (event) => { if (isAtRisk() || (!isLasting() && waiting().some(isOpen))) event.preventDefault(); });
