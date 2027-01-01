import { isAway, knock, lastAnswer, onVain, reload, restAfter, through } from "./gate.js";
import { onWiped, wipe } from "./keep.js";
import { LIMITS } from "./limits.js";
import { isOpen, isWork, OVER } from "./work.js";
export { isOpen, isWork };

/**
 * What the page knows: the first answer that came with it, and every change since. The tasks are the unfinished ones and whatever was finished while the page was open; of
 * all others it knows the totals (`counts`) and, as soon as one of them is spoken of, its name (taskAt).
 */
export const state = { zones: new Map(), tasks: new Map(), sessions: new Map(), messages: [], events: [], machines: new Map(), queue: [], names: {}, counts: {}, periods: [], seq: 0, ready: false, live: false, skew: 0 };

const listeners = new Set(), patched = new Set();
export const onChange = (listener) => void listeners.add(listener);
/** Hears every patch as it comes, for pictures that follow single changes. */
export const onPatch = (listener) => void patched.add(listener);
export const changed = () => { for (const listener of listeners) listener(); };

export const now = () => Date.now() + state.skew;
/** The time that the page looks at as its present: that of a past stretch is its end. */
export const present = () => state.range?.to ?? now();
export const isPast = () => Boolean(state.range?.to);
/** Whoever came without a login sees what is open to everybody, and does nothing. */
export const isGuest = () => state.who?.person === "guest";

/** What is looked at stands in the address, so that a link shows the same to somebody else. */
export function scope() {
  const args = new URLSearchParams(location.search);
  return { zone: args.get("zone") || undefined, machine: args.get("machine") || undefined, period: args.get("period") || undefined, as: args.get("as") || undefined };
}
/** The cut through everything that the page shows now, as every list on the server takes it. */
export const slice = () => scope();
const query = (args) => new URLSearchParams(Object.entries(args).filter(([, value]) => value !== undefined && value !== null && value !== "")).toString();

const HOUR = 3_600_000;
/** What is spoken of without being at hand, by its reference: {id, n, title, zh, state}. What the drawings of a moment miss is asked for in one question, and only once. */
const names = new Map(), missing = new Set(), asked = new Set();
function learnNames(found = {}) {
  for (const [ref, row] of Object.entries(found)) for (const key of row.n ? [ref, "task/" + row.id, "task/T" + row.n] : [ref]) { names.delete(key); names.set(key, row); } // what was spoken of last goes last
  for (const ref of names.keys()) { if (names.size <= LIMITS.known) break; if (!ref.startsWith("zone/")) { names.delete(ref); asked.delete(ref); } }
}
/** A task by its id or its number, if the page knows it. */
export function taskKnown(key) {
  const n = typeof key === "number" ? key : /^T\d+$/.test(key) ? Number(key.slice(1)) : undefined;
  return state.tasks.get(key) ?? names.get("task/" + (n === undefined ? key : "T" + n)) ?? (n === undefined ? undefined : state.tasks.values().find((one) => one.n === n));
}
/** The same for a reference that somebody reads: if nobody knows its name yet, it is asked for and there with one of the next drawings. */
export function taskAt(key) {
  const row = key ? taskKnown(key) : undefined, ref = "task/" + (typeof key === "number" ? "T" + key : key);
  if (key && !row && state.ready && !asked.has(ref)) {
    if (!missing.size) setTimeout(askNames, 30);
    asked.add(ref);
    missing.add(ref);
  }
  return row;
}
function askNames() {
  const refs = [...missing].slice(0, LIMITS.names);
  for (const ref of refs) missing.delete(ref);
  if (missing.size) setTimeout(askNames, 30);
  get("/api/names?" + query({ refs: refs.join(","), as: scope().as })).then((found) => { learnNames(found); changed(); }, () => { setTimeout(() => { for (const ref of refs) asked.delete(ref); }, restAfter(6)); });
}
/** A session by its name, whether open or named beside a first-screen row. */
export const sessionKnown = (name) => state.sessions.get(name) ?? names.get("session/" + name);
/** A zone by its id: also one that the present cut leaves out still has its name. */
export const zoneAt = (id) => state.zones.get(id) ?? names.get("zone/" + id);
export const zoneIds = () => new Set([...state.zones.keys(), ...[...names.keys()].filter((ref) => ref.startsWith("zone/")).map((ref) => ref.slice(5))]);

const translations = new Map();
export const translationOf = text => translations.get(text);
function remember(data) {
  for (const row of Array.isArray(data) ? data : [data]) {
    for (const pair of row?.translations ?? []) translations.set(pair.text, pair);
  }
}

const mineOf = ({ board, who }) => [board, who?.person ?? "user", who?.end, who?.as ?? ""].join("|");
/** Whether a new first picture covers less than what stands here: another reader, or a right that has ended or got smaller. Every zone that he sees is named in his rights. */
const isLess = (boot) => state.ready && (mineOf(boot) !== state.mine || Object.entries(state.who?.rights ?? {}).some(([zone, level]) => level > (boot.who?.rights?.[zone] ?? 0)));
/** What stands here is no longer the reader's to see. Rows, names, open windows, pictures and answers all come from there, so the page goes out of sight at once and hears nothing more. */
function goDark() {
  source?.close();
  for (const timer of [again, leaving]) clearTimeout(timer);
  document.documentElement.hidden = true;
  Object.assign(state, { ready: false, live: false, lost: undefined, trying: undefined });
}
function startAnew() {
  goDark();
  if (reload()) return;
  begunAnew(load); // it went round in a circle: the page stays, empty, and asks less and less often
  changed();
  requestAnimationFrame(() => { document.documentElement.hidden = false; });
}
function take(boot) {
  remember(boot);
  names.clear();
  asked.clear();
  learnNames(boot.names);
  word = Date.now();
  const by = (list, key) => new Map(list.map((row) => [row[key], row]));
  Object.assign(state, {
    zone: undefined, accounts: undefined, notices: undefined, answerToken: undefined, boardTitle: undefined, boardDescription: undefined, accessReviewPending: undefined, blockedBy: undefined, // what the whole or a stranger's page doesn't bring must not stay from the picture before
    ...boot, zones: by(boot.zones, "id"), tasks: by(boot.tasks, "id"), sessions: by(boot.sessions, "name"), machines: by(boot.machines, "id"), ready: true, failed: undefined, skew: boot.now - Date.now(),
    begun: boot.now, hour: Math.floor(boot.now / HOUR), applied: new Set(boot.applied), mine: mineOf(boot), isShut: false,
  });
}

/** The tasks that were finished in each of the last 24 hours of the clock, oldest first; of a closed chapter in each of its 24 equal parts. */
export function finishedHours() {
  const { counts } = state, passed = isPast() ? 0 : Math.floor(now() / HOUR) - state.hour;
  if (passed > 0) {
    counts.hours = [...counts.hours.slice(passed), ...Array(Math.min(passed, counts.hours.length)).fill(0)];
    state.hour += passed;
  }
  return counts.hours ?? [];
}
/** The totals follow each task that goes from one state into another. Where the page can't know in which one it stood, they are asked for again. */
let isCounting = false;
function recount(id, row) {
  const before = state.tasks.get(id), { tasks } = state.counts, from = before?.state, to = row?.state;
  if (!isWork(row ?? before ?? {}) || from === to) return;
  if (from === "done" || (!before && row.at < state.begun)) {
    if (!isCounting) setTimeout(countAgain, 500);
    isCounting = true;
    return;
  }
  const add = (name, n) => { tasks[name] = Math.max(0, (tasks[name] ?? 0) + n); if (!OVER.includes(name)) tasks.open = Math.max(0, tasks.open + n); };
  if (from) add(from, -1);
  if (to) add(to, 1);
  if (to === "done") finishedHours()[state.counts.hours.length - 1]++;
}
function countAgain() {
  isCounting = false;
  get("/api/counts?" + query(scope())).then((counts) => { Object.assign(state, { counts, hour: Math.floor(now() / HOUR) }); changed(); }, () => {});
}

/** Whether the zone ID is ZONE or lies below it; without a ZONE everything does. */
export const isUnder = (id, zone) => !zone || id === zone || Boolean(id?.startsWith(zone + ".")) || zoneAt(id)?.parent === zone;
/** Rows from outside the present cut are none of this view's business. */
const isInside = (id) => isUnder(id, state.zone);
export function fits(row, kind) {
  const { machine } = scope();
  return isInside(row.zone) && (!machine || (kind !== "task" || Boolean(row.owner)) && (row.machine ?? "here") === machine);
}
function apply(patch) {
  remember(patch);
  learnNames(patch.names);
  state.seq = patch.seq;
  state.skew = patch.now - Date.now();
  if (patch.heard) state.heard = patch.heard;
  if (patch.seen) state.seen = patch.seen;
  for (const receipt of patch.applied ?? []) state.applied.add(receipt);
  for (const [ref, row] of Object.entries(patch.rows)) {
    const at = ref.indexOf("/"), kind = ref.slice(0, at), id = ref.slice(at + 1);
    if (kind === "task" || kind === "zone" || kind === "session") {
      const all = state[kind + "s"], isHere = row && (kind === "zone" ? isInside(id) : fits(row, kind));
      if (kind === "task") recount(id, isHere ? row : undefined);
      if (isHere) all.set(id, row);
      else all.delete(id);
    } else if (kind === "message" && row && fits(row, kind)) {
      const place = state.messages.findIndex((m) => m.id === row.id);
      if (place >= 0) state.messages[place] = row;
      else if (state.messages.length < LIMITS.latest || row.id > state.messages.at(-1).id) { // an older one that has changed is no new one: its page and its list ask for it themselves
        state.messages = [row, ...state.messages].sort((a, b) => b.id - a.id).slice(0, LIMITS.latest);
        if (row.type !== "notice") state.counts.messages++;
      }
    } else if (kind === "notice" && state.notices) state.notices = [...(row ? [row] : []), ...state.notices.filter((n) => String(n.id) !== id)];
    else if (kind === "machine" && row) state.machines.set(id, row);
    else if (kind === "queue" && row) state.queue = row.list;
    else if (kind === "account" && row && state.accounts) state.accounts = state.accounts.map((a) => (a.account === id ? row : a));
  }
  const events = patch.events.filter((e) => isInside(e.zone));
  state.events = [...events.toReversed(), ...state.events].slice(0, LIMITS.latest);
  if (patch.events.some((e) => e.kind === "away.seen")) state.away = undefined; // he has put the summary away on another of his devices; nobody hears of anybody else's
  for (const e of events) { if (e.level === 2) state.counts.warnings++; if (e.level === 3) state.counts.errors++; if (e.kind === "artifact.kept") state.counts.files++; }
  // what somebody has set, such as the title of the board, and which machines are left after somebody was cut off, comes with the whole picture only, and so does how old a zone is whose machine has gone
  const homes = new Set(state.zones.values().map((zone) => "resource/" + zone.home));
  if (events.some((e) => ["setting.changed", "member.cut"].includes(e.kind)) || patch.events.some((e) => ["resource.away", "resource.here"].includes(e.kind) && homes.has(e.ref))) { clearTimeout(reset); reset = setTimeout(load, 300); }
  prune();
  for (const listener of patched) listener(patch);
}
let reset = 0;
/** A page that stays open for days keeps the tasks that were finished last; the older ones keep their name. */
function prune() {
  if (state.tasks.size <= 2 * LIMITS.tasks) return;
  const over = state.tasks.values().filter((one) => OVER.includes(one.state)).toArray().sort((a, b) => a.changed - b.changed);
  for (const { id, n, title, zh, state: own } of over.slice(0, state.tasks.size - LIMITS.tasks)) { learnNames({ ["task/" + id]: { id, n, title, zh, state: own } }); state.tasks.delete(id); }
}

/**
 * This device was cut off: nothing of the swarm stays on it, neither on its disk nor on any of its screens, nor in the address of the page. Whichever tab hears of it first tells the others. The door says what has
 * happened; the board of a colleague who had joined another one is his own and still opens, and there the empty page says it.
 */
let isLeaving;
export const leave = () => (isLeaving ??= (goDark(), wipe()).finally(() => { isLeaving = undefined; location.replace(state.line ? "/" : "/enter#revoked"); }));
onWiped(leave);

/** What keeps the page at the present, its line and now and then a whole picture, is begun anew here and nowhere else: at once the first time, then after pauses that grow until a line has HELD for a while. Whom nobody hears
 * waits at the gate, like every question of the page. A page that nobody sees begins nothing; it goes on in the moment in which somebody looks (awake). */
let source = null, again = 0, broken = 0, begun = 0, gone = 0, word = 0;
const HELD = 5000;
function begunAnew(how, { isUnheard = false } = {}) {
  clearTimeout(again);
  if (document.hidden) return;
  again = setTimeout(how, broken && !isUnheard ? restAfter(broken) : 0);
  if (!isUnheard) broken++;
}
/** The line is gone, and what stands here is of the last word that came. TRYING says since when somebody has looked at the page without one, and how many tries have FAILED since: only both together are a cut (cutSince, bar.js). */
function lose({ isVain = false } = {}) {
  state.live = false;
  state.lost ??= word || Date.now();
  state.trying ??= { since: Date.now(), failed: 0 };
  if (isVain) state.trying.failed++;
  changed();
}
/**
 * One line to the hub. What an older line still brings is thrown away; one that has missed two beats is dead, and one that brought something unreadable begins with a whole picture. Some networks hold back whatever streams
 * although they let questions through. So after a line that stayed DUMB the page only asks for what is new, which is answered and over; after two of them it goes on like that, and tries a line again every few minutes.
 * Where even that question is swallowed while ordinary answers still come, the page asks for whole pictures every few seconds instead, and tries a line again every few minutes.
 */
let dumb = 0, asks = false, pictures = false, rounds = 0;
const TAB = Math.random().toString(36).slice(2), ROUNDS = 30;
/** How long a try may stay without a greeting. One that hangs lies on a connection that the browser keeps although it is dead, and the next try gets another; every now and then one has time enough for a very slow network. */
const PATIENT = [3500, 3000, 4000, 8000, 12_000];
export function listen() {
  source?.close();
  clearTimeout(again);
  const isAsking = asks, at = (begun = Date.now());
  let line, quiet = 0, opened = 0, isGreeted = false, isHeard = false, end = () => {};
  const wait = (ms) => { clearTimeout(quiet); quiet = setTimeout(silent, ms); };
  const own = (source = { wait, close() { line?.close(); clearTimeout(quiet); end(); } });
  const cut = (how, tried) => {
    if (source !== own) return;
    own.close();
    source = null;
    if (opened && Date.now() - opened > HELD) broken = 0;
    lose(tried);
    begunAnew(how, tried);
  };
  const fail = (how, status) => { end({ status }); cut(how, { isUnheard: !status && !opened, isVain: !isGreeted }); };
  /** Nothing came of it. Where other questions were answered meanwhile nobody is cut off, and they don't wait behind this one; where not even the question for what is new gets through, a whole picture tests whether the hub still answers. */
  function silent() {
    const isAlone = lastAnswer() > at;
    if (isAlone) state.trying = undefined;
    dumb = isAsking || isHeard ? 0 : dumb + 1;
    asks = dumb > 0;
    pictures = isAsking && !isHeard;
    end({ status: 0, isOwn: isAlone });
    cut(isAsking ? load : listen, { isUnheard: !opened && !isAlone, isVain: !isGreeted && !isAlone });
  }
  /** All that was new has come, and the next question can wait. */
  function answered() {
    own.close();
    source = null;
    if (dumb > 1 && ++rounds % ROUNDS === 0) dumb = 1;
    asks = dumb > 1;
    again = setTimeout(listen, asks ? LIMITS.asks : 0);
  }
  const heard = (hear) => (event) => {
    if (source !== own) return;
    word = Date.now();
    wait(LIMITS.silence);
    try { hear?.(event); } catch (error) { console.error("stream", error); cut(load); }
  };
  const open = (done) => {
    if (source !== own) return done();
    end = done;
    line = new EventSource("/api/stream?" + query({ ...(isPast() ? { translations: 1 } : { since: state.seq }), as: scope().as, once: isAsking ? 1 : undefined, tab: TAB }));
    wait(PATIENT[(state.trying?.failed ?? 0) % PATIENT.length]);
    line.onopen = () => { if (source === own) { opened = Date.now(); done({ status: 200 }); } }; // somebody answers; whether anything gets through shows with the greeting
    line.onmessage = heard(({ data }) => { apply(JSON.parse(data)); changed(); });
    line.onerror = () => {
      if (line.readyState !== 2) return fail(listen, 0);
      if (isAsking) pictures = true;
      asks = ++dumb > 1;
      end(); // a browser doesn't tell with which answer a line was refused, so this neither opens the gate nor shuts it
      cut(load, { isVain: true }); // it isn't asked for again: the first picture says why
    };
    for (const [kind, hear] of Object.entries({
      hello: ({ data }) => { const { version, table } = JSON.parse(data); isGreeted = true; pictures = false; Object.assign(state, { table, isOld: Boolean(version) && !import.meta.url.includes(version), live: true, lost: undefined, trying: undefined }); for (const view of views.values()) view.rests = 0; changed(); },
      beat: () => { if (isAsking) return answered(); isHeard = true; dumb = 0; },
      soon: () => cut(listen, { isVain: !isGreeted }), // the hub goes and comes back, or could not send what it had
      again: () => cut(load),
      translations: ({ data }) => { for (const pair of JSON.parse(data)) translations.set(pair.text, pair); changed(); }
    })) line.addEventListener(kind, heard(hear));
  };
  void through(() => new Promise(open), { isFirst: (state.trying?.failed ?? 0) < 2, tries: 1, isHurried: true }); // twice it goes before all other questions; then what he has pressed may get through where the line doesn't, and shows as well that somebody answers
}
/** A question that got no answer at all says so sooner than the missing beat. The line is begun anew, and that shows whether there is one. */
onVain((status) => { if (!status && state.live && !isPast()) { lose(); if (!pictures) listen(); else if (!isLoading) void load(); } });
/** Somebody wants it now. */
export function connect() {
  broken = dumb = rounds = 0;
  asks = pictures = false;
  if (!state.ready) void load(); else if (!state.live) listen();
  knock();
}
/**
 * Somebody comes back to the page, or the device to a network. A phone has frozen the page meanwhile and ended its line, which is no cut: nothing counts as failed yet, and no pause is waited out. A line that has said nothing
 * for longer than a beat isn't waited for, a new one begins in this moment and with the last number that is known here; a younger one has until its next beat to show that it still stands.
 * ISELSEWHERE: the old way is gone for certain. ISBACK: he had been away; a click into a window that he had before his eyes changes nothing about how long he has been waiting.
 */
const ODD = 3000;
function awake({ isElsewhere = false, isBack = true } = {}) {
  if (document.hidden) return;
  const left = word + LIMITS.beat + ODD - Date.now();
  if (state.live && !isElsewhere && left > 0) return source?.wait(left);
  if (!isElsewhere && begun > gone && (state.ready ? source : isLoading)) return knock(); // a try of this visit is under way
  if (isBack) state.trying = undefined;
  lose();
  connect();
}
addEventListener("offline", () => { if (!state.ready || isPast()) return; source?.close(); source = null; pictures = false; lose(); begunAnew(listen); });
addEventListener("online", () => awake({ isElsewhere: true }));
addEventListener("pageshow", ({ persisted }) => { if (persisted) awake(); });
addEventListener("focus", () => awake({ isBack: false }));
/** A phone goes from one network to another without a word, where the browser doesn't tell; where it does, it also tells how fast the old one is. */
const network = navigator.connection;
let kind = network?.type;
network?.addEventListener("change", () => { const isElsewhere = network.type !== kind; kind = network.type; if (kind !== "none") awake({ isElsewhere, isBack: isElsewhere }); });
/** When this device had its last line. A page that opens without one has nothing else to say since when. */
const HEARD = "swarm heard";
export const lastHeard = () => Number(localStorage.getItem(HEARD)) || undefined;
/** A browser holds six lines to one address at most, so a page that nobody sees gives its line back and catches up when it is seen again. A phone soon lets it do nothing any more, so there it goes at once. */
let leaving = 0;
const onTouch = matchMedia("(pointer: coarse)");
const rest = () => { source?.close(); source = null; clearTimeout(again); state.live = false; };
document.addEventListener("visibilitychange", () => {
  clearTimeout(leaving);
  if (!document.hidden) return awake();
  gone = Date.now();
  if (state.ready && (state.live || state.lost)) localStorage.setItem(HEARD, state.live ? Date.now() : state.lost); // a page that is closed is hidden first; one that never had a line has none to tell of
  if (state.live) leaving = setTimeout(rest, onTouch.matches ? LIMITS.quiet / 5 : LIMITS.quiet); else rest();
});
document.addEventListener("freeze", () => { gone = Date.now(); rest(); });
document.addEventListener("resume", () => awake());

let isLoading = false, loading = 0;
/** The whole first picture for the present scope; AFTER is the receipt of an act, and the picture says whether it holds that. */
export async function load({ after, isRefused = false } = {}) {
  clearTimeout(again);
  const own = ++loading;
  begun = Date.now();
  isLoading = true;
  try {
    const first = await ask("boot", { ...scope(), after }, { fresh: true, isFirst: true, isHurried: true, tries: isRefused ? 4 : 1 });
    if (own !== loading) return;
    if (isLess(first)) return startAnew();
    take(first);
    if (document.hidden) rest();
    else if (pictures) {
      broken = 0;
      Object.assign(state, { live: true, lost: undefined, trying: undefined });
      for (const view of views.values()) view.rests = 0;
      const isProbe = ++rounds % ROUNDS === 0;
      if (isProbe) pictures = false;
      clearTimeout(again);
      again = setTimeout(isProbe ? listen : load, LIMITS.asks);
    } else listen();
  } catch (error) {
    if (own !== loading) return;
    const isShut = [403, 404].includes(error.status) && !error.line;
    if ((isShut || isRefused) && state.ready) return startAnew();
    Object.assign(state, { failed: error.message, isCut: isAway(error.status) || Boolean(error.line), isShut });
    if (!state.live || !source) lose({ isVain: true });
    const isUnheard = isAway(error.status) && !error.line;
    if (isUnheard) { dumb = 0; asks = pictures = false; }
    if (error.line?.state !== "cut") begunAnew(load, { isUnheard }); // it goes on asking, and fills itself as soon as somebody answers; who was cut off has nobody to ask
  } finally { if (own === loading) isLoading = false; }
  changed();
}
export function begin() {
  const text = document.getElementById("boot")?.textContent, first = text && JSON.parse(text);
  if (!first) return load();
  take(first);
  if (!document.hidden) listen(); // a tab opened in the background takes its line when somebody looks at it
}

/** The lists of what stands here, the whole or a zone in it: whoever may see that gets an answer, if only an empty one. DOUBTED are those that were refused all the same while the first picture says that he may. */
const listOf = (address) => { const [path, asked] = address.split("?"), zone = new URLSearchParams(asked).get("zone"); return state.ready && /^\/api\/(replay|log|messages|notices)$/.test(path) && (!zone || state.zones.has(zone)) ? path + " " + zone : undefined; };
const doubted = new Set();
/** Such a list is refused: perhaps the reader may no longer see what stands here. It goes out of sight at once and comes back only if the first picture says that he may; as long as nobody says so it stays away. */
async function refused() {
  document.documentElement.hidden = true;
  await load({ isRefused: true });
  if (state.ready) document.documentElement.hidden = false;
}
/** What the hub answers to a call: its status, its words, and for how long it wants to be left alone if it has too much to do at once. */
export async function answerOf(address, more) {
  const response = await fetch(address, { signal: AbortSignal.timeout(LIMITS.patience), ...more }), body = await response.json().catch(() => (response.ok ? undefined : {}));
  return { status: body ? response.status : 0, isOk: response.ok && Boolean(body), body, isOwn: Boolean(body?.line), wait: body?.wait ?? (Number(response.headers.get("Retry-After")) * 1000 || 0), table: /table="([^"]+)"/.exec(response.headers.get("swarm-version") ?? "")?.[1] };
}
async function get(address, how) {
  const { status, isOk, body, error, table } = await through(() => answerOf(address), how), list = listOf(address);
  if (isOk) { remember(body); if (table) state.table = table; state.isOut = false; doubted.delete(list); return body; }
  if (body?.line) { // the board of a colleague who has joined another one says how the line between the two stands
    state.line = body.line;
    if (body.line.state === "cut" && state.ready) await leave();
  }
  if ([403, 404].includes(status) && !body.line && list && !doubted.has(list)) { doubted.add(list); void refused(); }
  if (status === 401) { if (body.case === "revoked") await leave(); else { state.isOut = true; changed(); } }
  throw Object.assign(new Error(body?.say ?? error?.message ?? `the board answered ${status}`), { code: body?.error, status, line: body?.line });
}
/** The hub reads long answers one after the other. So what only accompanies a page waits with its question until nothing else is on its way, three seconds at most. */
let underWay = 0;
const later = new Set(), PAUSE = 60, PATIENCE = 3000;
const settle = () => { if (!underWay) for (const go of later) go(); };
const calm = () => new Promise((done) => {
  const go = () => { later.delete(go); clearTimeout(last); done(); }, last = setTimeout(go, PATIENCE);
  later.add(go);
  setTimeout(settle, PAUSE);
});
const answers = new Map();
/** Asks for a list or a thing. The same question gets the same answer until something has changed. */
export function ask(name, args = {}, { fresh = false, ...how } = {}) {
  const address = `/api/${name}?${query({ as: scope().as, ...args })}`, known = answers.get(address);
  if (!fresh && known && (known.seq === state.seq || isPast())) return known.answer;
  underWay++;
  const answer = get(address, how).finally(() => { underWay--; if (later.size) setTimeout(settle, PAUSE); });
  answers.set(address, { seq: state.seq, answer });
  answer.catch(() => answers.delete(address));
  if (answers.size > LIMITS.answers) answers.delete(answers.keys().next().value);
  return answer;
}

/**
 * An answer inside a view: what is known now, and a new drawing when more is. While the next answer is on its way the last one stays,
 * so that a list doesn't blink with every change. What stands ISASIDE, like a figure in the rail, lets everything else go first. An answer from before SINCE, a time of the hub, is old at once.
 * What was refused is asked for again by itself, but less and less often, or as soon as there is a new line.
 */
const views = new Map();
/** The next drawing asks anew: for an answer that did not come. */
export const forget = (key) => { views.delete(key); for (const other of [...views.keys()]) if (other.startsWith(key + ":")) views.delete(other); };
export function use(key, name, args = {}, { every = LIMITS.again, isAside = false, since = 0 } = {}) {
  const address = name + query(args), view = views.get(key) ?? { data: undefined };
  views.set(key, view);
  view.used = Date.now();
  if (views.size > LIMITS.views) for (const [other, { used, asking }] of views) if (!asking && view.used - used > 300_000) views.delete(other); // what no drawing has wanted for a while
  const isNew = view.address !== address, isChanged = !isPast() && (view.wrong > 0 || view.seq !== state.seq), isOld = isChanged && (view.wrong ? Date.now() >= view.rests : Date.now() - (view.at ?? 0) > every || view.at <= state.touched || view.at + state.skew < since);
  if (isNew || (isOld && !view.asking)) {
    const own = (view.asking = {});
    if (isNew) Object.assign(view, { address, data: undefined, error: undefined, wrong: 0 });
    Object.assign(view, { seq: state.seq, at: Date.now() });
    (isAside ? calm() : Promise.resolve()).then(() => ask(name, args, { fresh: !isNew })).then((data) => ({ data, error: undefined, status: undefined }), (error) => ({ error: error.message, status: error.status, ...([403, 404].includes(error.status) && { data: undefined }) })).then((found) => { // what is gone, or no longer his, doesn't stay from the answer before
      if (view.asking !== own) return;
      const wrong = found.error === undefined ? 0 : (view.wrong ?? 0) + 1;
      Object.assign(view, found, { asking: undefined, wrong, rests: Date.now() + restAfter(wrong + 3) });
      changed();
    });
  } else if (isChanged && !view.asking && !view.timer) {
    view.timer = setTimeout(() => { view.timer = undefined; changed(); }, view.wrong ? Math.max(every, view.rests - Date.now()) : every);
  }
  return view;
}
