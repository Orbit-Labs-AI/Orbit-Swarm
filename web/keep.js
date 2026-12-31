/**
 * What the browser keeps, apart for each installation, person and device: words that aren't sent yet, and acts that have no end yet. Never a row, a text of somebody else, a secret
 * or a proof, because nobody could take those back from this disk. Where the browser keeps nothing (a private window, a full disk) all of it lives as long as the page, and
 * isLasting() says so.
 */
const DAY = 86_400_000, OLD = 30 * DAY, REST = 300, ACTS = "acts", DRAFT = "swarm draft ", WINDOW = crypto.randomUUID();
let whose = "", lasts = true;
export const isLasting = () => lasts;
/** Whose things these are. Those of somebody else are neither shown nor sent. */
export function belongTo(name) {
  if (whose === name) return;
  flush();
  drafts.clear();
  whose = name;
}

/* Drafts stand in localStorage, because that still writes in the moment in which a page closes. */
const drafts = new Map(), FIELDS = ["place", "type", "to", "text", "data", "on", "at", "window"];
const keyOf = (place) => DRAFT + whose + " " + place;
const isEmpty = ({ text, data }) => !text?.trim() && !Object.values(data ?? {}).some((value) => (Array.isArray(value) ? value.length : value));
function stored(place) {
  let found;
  try { found = JSON.parse(localStorage.getItem(keyOf(place)) ?? "null"); } catch { lasts = false; }
  return found && Date.now() - found.at < OLD ? found : undefined;
}
/** What somebody has written at PLACE ("new", "reply/58", "notice/12"), or PRESET. It is one object as long as the page lives: change it and say so with write(). */
export function draftAt(place, preset = {}) {
  if (!drafts.has(place)) { const found = stored(place); drafts.set(place, { place, text: "", data: {}, ...preset, ...found, before: found?.at }); }
  return drafts.get(place);
}
/** Keeps DRAFT a moment after the last letter. What another window has written there meanwhile isn't overwritten: it is offered as `other`. */
export function write(draft) {
  draft.at = Math.max(Date.now(), (draft.at ?? 0) + 1);
  clearTimeout(draft.timer);
  draft.timer = setTimeout(save, REST, draft);
}
function save(draft) {
  clearTimeout(draft.timer);
  draft.timer = undefined;
  if (drafts.get(draft.place) !== draft) return;
  const there = stored(draft.place), key = keyOf(draft.place);
  if (there && there.window !== WINDOW && there.at !== draft.before && there.text !== draft.text) { draft.other = there; return; }
  try {
    if (isEmpty(draft)) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(Object.fromEntries(FIELDS.map((name) => [name, name === "window" ? WINDOW : draft[name]]))));
    draft.before = draft.at;
    lasts = true;
  } catch { lasts = false; }
}
/** Which of two texts for one place holds: the one written here, or that of the other window. */
export function decide(draft, isHere) {
  const { other } = draft;
  draft.other = undefined;
  if (!other) return;
  draft.before = other.at;
  if (isHere) return save(draft);
  Object.assign(draft, other, { before: other.at });
}
/** Takes the words away that were sent, unless somebody has gone on writing since: AT is the time that they had then. */
export function discard(place, at) {
  const draft = drafts.get(place), there = stored(place);
  if (draft && (at === undefined || draft.at === at)) { clearTimeout(draft.timer); drafts.delete(place); }
  if (there && (at === undefined || there.at <= at) && (!draft || !drafts.has(place))) try { localStorage.removeItem(keyOf(place)); } catch { lasts = false; }
}
function flush() { for (const draft of drafts.values()) if (draft.timer) save(draft); }
/** Whether closing the page now would lose words. */
export const isAtRisk = () => !lasts && drafts.values().some((draft) => !isEmpty(draft));
addEventListener("pagehide", flush);
document.addEventListener("visibilitychange", () => document.hidden && flush());
/** Words that nobody has touched for a month go. */
export function tidy() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(DRAFT) && !(Date.now() - (JSON.parse(localStorage.getItem(key))?.at ?? 0) < OLD)) localStorage.removeItem(key);
  } catch { lasts = false; }
}

/* Acts stand in IndexedDB: it takes files along, and a second window sees what the first has done. */
const memory = new Map();
let opening;
const base = () => (opening ??= new Promise((done, wrong) => {
  const ask = indexedDB.open("swarm", 1);
  ask.onupgradeneeded = () => ask.result.createObjectStore(ACTS, { keyPath: "key" });
  ask.onsuccess = () => { ask.result.onversionchange = () => { ask.result.close(); opening = undefined; }; done(ask.result); };
  ask.onerror = () => wrong(ask.error);
}));
async function touch(mode, act) {
  const all = await base();
  return new Promise((done, wrong) => {
    const turn = all.transaction(ACTS, mode, { durability: "strict" }), ask = act(turn.objectStore(ACTS));
    turn.oncomplete = () => done(ask.result);
    turn.onerror = turn.onabort = () => wrong(turn.error ?? ask.error);
  });
}
/** Tries the disk first; what it refuses stays in the memory of the page. */
async function onDisk(mode, act, instead) {
  try { return await touch(mode, act); } catch { lasts = false; return instead(); }
}
export const box = {
  async put(one) { await onDisk("readwrite", (all) => all.put(one), () => memory.set(one.key, one)); return one; },
  get: async (key) => memory.get(key) ?? onDisk("readonly", (all) => all.get(key), () => undefined),
  async all() { return [...(await onDisk("readonly", (all) => all.getAll(), () => [])), ...memory.values()].filter((one) => one.of === whose).sort((a, b) => a.at - b.at); },
  async drop(key) { memory.delete(key); await onDisk("readwrite", (all) => all.delete(key), () => {}); }
};

/** How many acts lie here, whoever has begun them: all that a page can say of them before it knows who looks. */
export const leftOver = () => onDisk("readonly", (all) => all.count(), () => 0);

const WIPED = "swarm wiped";
/** Tells that another tab of this browser has wiped it: what stands on a screen here has no right to stay either. */
export const onWiped = (hear) => addEventListener("storage", ({ key, newValue }) => { if (key === WIPED && newValue) hear(); });
/** This device was cut off, or somebody signs out: nothing of the swarm stays on it, and nothing is left that closing the page could lose. */
export async function wipe() {
  drafts.clear();
  memory.clear();
  lasts = true;
  for (const all of [localStorage, globalThis.sessionStorage ?? {}]) for (const key of Object.keys(all)) if (key.startsWith("swarm ")) all.removeItem(key);
  try { localStorage.setItem(WIPED, "1"); localStorage.removeItem(WIPED); } catch { /* where nothing can be kept, no other tab has anything */ }
  if (globalThis.indexedDB) {
    (await opening?.catch(() => undefined))?.close();
    opening = undefined;
    await new Promise((done) => { const ask = indexedDB.deleteDatabase("swarm"); ask.onsuccess = ask.onerror = ask.onblocked = done; });
  }
  for (const one of (await navigator.serviceWorker?.getRegistrations?.()) ?? []) {
    for (const note of (await one.getNotifications?.()) ?? []) note.close();
    await one.unregister(); // before its cache goes, which it would fill again
  }
  if (globalThis.caches) for (const name of await caches.keys()) await caches.delete(name);
}
