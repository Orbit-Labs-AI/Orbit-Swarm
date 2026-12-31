const REST = 400, NEXT = 500, GAP = 9, EDGE = 8, TALL = 160, DEED = "a, button, input, select, textarea, summary, label";
let box = null, now = null, timer = 0, x = 0, y = 0, closed = -NEXT, under = null; // the last is what the pointer rests on

const isCut = (node) => {
  if (node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 2) return false;
  return getComputedStyle(node).animationName.split(", ").includes("tail");
};
const whole = (node) => ({ node, isCut: true, text: [...node.childNodes].map((part) => part.textContent.trim()).filter(Boolean).join("  ") });
/** What there is to say about a place of the page, from the inside out: its own sentence, or the whole of a text that had to be cut. */
export function about(target) {
  for (let node = target; node && node !== document.body; node = node.parentElement) {
    if (node.dataset?.tip) return { node, text: node.dataset.tip };
    if (isCut(node)) return whole(node);
  }
  return null;
}

/** The keyboard comes to a whole row or card: what had to be cut stands within it, before the sentence that the row itself has. */
function aboutKey(target) {
  const own = target.closest("[data-tip]"), said = own?.dataset.tip, cut = target.matches(DEED) && [target, ...target.querySelectorAll("*")].find(isCut);
  if (!cut) return own && { node: own, text: said };
  const found = whole(cut);
  return said ? { ...found, text: found.text + "\n" + said } : found;
}

/** Above what it explains, below where there is no room, never outside the window. Of something large only the place of the pointer counts. */
export function placeOf(at, own, pointer, window) {
  const isTall = at.bottom - at.top > TALL, top = isTall ? pointer.y - 12 : at.top, bottom = isTall ? pointer.y + 20 : at.bottom, above = top - GAP - own.height, middle = pointer.x === undefined ? (at.left + at.right) / 2 : Math.max(at.left, Math.min(at.right, pointer.x));
  return { left: Math.max(EDGE, Math.min(window.width - EDGE - own.width, middle - own.width / 2)), top: above >= EDGE ? above : Math.min(window.height - EDGE - own.height, bottom + GAP) };
}
function show() {
  if (!now?.node.isConnected) return leave();
  box ??= document.body.appendChild(Object.assign(document.createElement("div"), { className: "tooltip", popover: "manual", role: "tooltip" }));
  box.textContent = now.text;
  if (!box.matches(":popover-open")) box.showPopover();
  const { left, top } = placeOf(now.node.getBoundingClientRect(), box.getBoundingClientRect(), now.isKey ? {} : { x, y }, { width: innerWidth, height: innerHeight });
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
}
function leave() {
  clearTimeout(timer);
  now = null;
  if (box?.matches(":popover-open")) { box.hidePopover(); closed = performance.now(); }
}
function rest(found, isKey = false) {
  if (found?.node === now?.node && found?.text === now?.text) return;
  leave();
  if (!found) return;
  now = { ...found, isKey };
  timer = setTimeout(show, performance.now() - closed < NEXT ? 0 : REST);
}

/**
 * One small dark window for the whole page. What has a `tip` says in one sentence what it is as soon as the pointer or the keyboard rests on it, and at once
 * when another one has just closed. It lies above everything, never over what it explains, and is gone with the first scroll, press or Escape. A finger gets
 * it by touching something that does nothing else.
 */
export function explainAll() {
  const on = (kind, act, options) => document.addEventListener(kind, act, options);
  on("pointerover", (event) => { if (event.pointerType !== "touch") { [x, y] = [event.clientX, event.clientY]; under = event.target; rest(about(event.target)); } });
  on("pointermove", ({ target, pointerType, clientX, clientY }) => {
    const isOpen = box?.matches(":popover-open"), text = target.dataset?.tip;
    if (pointerType !== "touch") under = target;
    if (now && !isOpen) [x, y] = [clientX, clientY];
    // in a picture other things lie under the pointer without its leaving the canvas: each has its own sentence
    if (pointerType === "touch" || (now?.node === target ? now.isCut || text === now.text : !text)) return;
    [x, y] = [clientX, clientY];
    if (isOpen && text && now?.node === target) { now.text = text; show(); } else rest(text && { node: target, text });
  }, { passive: true });
  on("focusin", ({ target }) => { if (target.matches?.(":focus-visible")) rest(aboutKey(target), true); });
  on("click", (event) => { if (event.pointerType === "touch" && !event.target.closest(DEED)) { [x, y] = [event.clientX, event.clientY]; const found = about(event.target); leave(); if (found) { now = found; show(); } } });
  on("keydown", (event) => { if (event.key === "Escape") leave(); });
  const away = () => { under = null; leave(); };
  for (const kind of ["pointerdown", "focusout"]) on(kind, away);
  on("scroll", away, { capture: true, passive: true });
  document.documentElement.addEventListener("pointerleave", (event) => { if (event.pointerType !== "touch") away(); }); // a finger that is lifted leaves what it has asked for
}
/** Says at once what stands at NODE, where a finger has touched it. */
export function tellAt(node, { clientX, clientY }) {
  leave();
  [x, y] = [clientX, clientY];
  now = { node, text: node.dataset.tip };
  show();
}
/** After a drawing: what is gone needs no explanation, a number that has moved gets its new one, and what has got its sentence only now says it to whoever rests on it. */
export function explainAgain() {
  if (!now) { const text = under?.isConnected && under.dataset?.tip; if (text) rest({ node: under, text }); return; }
  if (!now.node.isConnected) leave();
  else if (!now.isCut && now.node.dataset.tip && now.node.dataset.tip !== now.text) { now.text = now.node.dataset.tip; if (box?.matches(":popover-open")) show(); }
}
