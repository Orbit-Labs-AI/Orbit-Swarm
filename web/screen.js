import { mayAct } from "./act.js";
import { isPhone } from "./pane.js";
import { deed, deeds } from "./deed.js";
import { sure } from "./deeds.js";
import { h } from "./dom.js";
import { learn, t } from "./say.js";
import { changed, state } from "./store.js";
import { some } from "./words.js";

learn({
  "Its own terminal": "Agent 自己的终端", "It is in the middle of a step.": "它正在执行一个步骤。", "Wait for the end of the step": "等这一步结束", "Interrupt it now": "现在打断", "The terminal opens as soon as the step is over.": "这一步结束后，终端会自动打开。", "Opening the terminal": "正在打开终端",
  "Until you leave, it gets no work from the hub; then it goes on from here.": "在你离开之前，调度服务不会给它派工作；离开后它从这里继续。", "The line is cut; connecting again.": "连接已断开，正在重连。", "The terminal is closed. The agent goes on from here.": "终端已关闭，Agent 从这里继续。", "Leave the terminal": "离开终端", Close: "关闭",
  "Paste {lines}?": "粘贴 {lines}？", "# line": "{n}行", "Each line could be run at once.": "每一行都可能立即执行。", Paste: "粘贴", "The server doesn't answer just now.": "服务器暂时没有回应。", "This installation has no terminal for the page. In a terminal, “{command}” does the same.": "这个安装缺少网页终端组件。在终端中运行“{command}”即可达到同样效果。", "Another window has it open.": "它已在另一个窗口中打开。"
});

/**
 * The own terminal of an agent, for whoever sits at its machine: he visits it, and for that time the hub leaves the conversation to him. What he types goes there as it is and is never sent
 * twice; what comes back is drawn by xterm.js, the one foreign file of this page, and may do nothing but be seen: no clipboard, no title, no links.
 */
const HOMES = ["localhost", "127.0.0.1"], SILENT = [0, 1, 2, 7, 8, 9, 22, 50, 52, 99, 133, 633, 777, 1337], CHUNK = 64 * 1024, bytes = new TextEncoder();
/** Whether the reader is on a phone viewport or touch-only coarse pointer device. */
export const isPhoneDevice = () => isPhone() || Boolean(globalThis.matchMedia?.("(pointer: coarse) and (hover: none)")?.matches);
/** Whether the owner sits at the machine of the hub itself. */
export const isHome = () => Boolean(state.owner) && HOMES.includes(location.hostname);
export const mayVisit = (s) => mayAct() && isHome() && !isPhoneDevice() && s.origin === "hub" && (!s.machine || s.machine === "here" || s.machine === state.machine) && !["visited", "starting"].includes(s.state);

/** The visit under way: STEP says how far it is ("asks", "waits", "opens", "open", "lost", "over"), ID its number at the hub. */
let visit, count = 0;
const isAtWork = (name) => state.sessions.get(name)?.state === "working";
const turn = (own, step, error) => { Object.assign(own, { step, error }); if (visit === own) changed(); };
/** A page that is loaded anew goes back into the visit it had, as long as the hub keeps that. */
const KEPT = "swarm visit", kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "null");
let isLookedFor = Boolean(kept);
function comeBack() {
  if (!isLookedFor || !state.ready || visit) return;
  isLookedFor = false;
  if (state.sessions.get(kept.name)?.state === "visited") visit = { ...kept, no: ++count, stop: new AbortController(), step: "opens" };
  else sessionStorage.removeItem(KEPT);
}
export function openScreen({ name }) {
  if (visit || isPhoneDevice()) return;
  visit = { name, no: ++count, stop: new AbortController(), step: isAtWork(name) ? "asks" : "opens" };
  changed();
}

async function call(method, address, body, signal) {
  try {
    const response = await fetch(address, { method, signal, headers: { "Content-Type": "application/json", "X-Swarm-Token": state.answerToken }, body: body && JSON.stringify(body) });
    return { status: response.status, ...(await response.json().catch(() => ({}))) };
  } catch { return { status: 0 }; }
}
const send = (own, data) => { if (own.step === "open" && own.line.readyState === WebSocket.OPEN) for (let at = 0; at < data.length; at += CHUNK) own.line.send(data.subarray(at, at + CHUNK)); };

/** As many columns and rows as have room, measured like the add-on of xterm.js for that: this version offers no other way. */
function fit(own) {
  const { width, height } = own.term?._core._renderService?.dimensions.css.cell ?? {}, room = own.room?.getBoundingClientRect();
  if (!width || !room?.width) return;
  const cols = Math.max(20, Math.floor((room.width - 14) / width)), rows = Math.max(5, Math.floor(room.height / height));
  if (cols === own.term.cols && rows === own.term.rows) return;
  own.term.resize(cols, rows);
  if (own.step === "open") own.line.send(JSON.stringify({ cols, rows }));
}
async function paste(own, event) {
  const text = (event.clipboardData?.getData("text/plain") ?? "").replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ""), lines = text.trim().split(/\r\n?|\n/); // what leaves the clipboard could end the brackets around a paste
  event.preventDefault();
  event.stopPropagation();
  if (own.step !== "open") return;
  if (lines.length === 1 && !/[\r\n]$/.test(text)) return own.term.paste(text);
  if (await sure({ title: t("Paste {lines}?", { lines: some(lines.length, "line") }), text: t("Each line could be run at once."), facts: lines.slice(0, 8), yes: t("Paste") })) own.term.paste(text);
  own.term.focus();
}
/** The rules of xterm.js come with it, and only then. */
const styled = () => document.getElementById("xterm") ?? new Promise((done) => document.head.append(Object.assign(document.createElement("link"), { id: "xterm", rel: "stylesheet", href: new URL("./xterm.css", import.meta.url), onload: done, onerror: done })));
/** The room stands: the terminal is made in it, and the visit begins with the size it has. */
async function begin(own, room) {
  if (own.room) return;
  own.room = room;
  const [{ Terminal }] = await Promise.all([import("./xterm.js"), styled()]), look = getComputedStyle(room);
  if (visit !== own) return;
  const term = (own.term = new Terminal({ fontFamily: look.fontFamily, fontSize: 13, lineHeight: 1.2, scrollback: 5000, cursorBlink: true, linkHandler: { activate() {} }, theme: { background: look.backgroundColor, foreground: look.color, cursor: look.caretColor } }));
  for (const code of SILENT) term.parser.registerOscHandler(code, () => true);
  term.open(room);
  room.addEventListener("paste", (event) => void paste(own, event), true);
  term.onData((text) => send(own, bytes.encode(text)));
  term.onBinary((text) => send(own, Uint8Array.from(text, (one) => one.charCodeAt(0))));
  fit(own);
  own.sizes = new ResizeObserver(() => fit(own));
  own.sizes.observe(room);
  const found = await call("POST", "/api/screen", own.id ? { id: own.id } : { name: own.name, cols: term.cols, rows: term.rows, now: own.now }, own.stop.signal);
  if (visit !== own) { if (found.id) void call("DELETE", "/api/screen/" + found.id); return; }
  if (found.status === 503) own.isLacking = true;
  if (!found.id) return turn(own, "over", own.isLacking ? t("This installation has no terminal for the page. In a terminal, “{command}” does the same.", { command: "swarm attach " + own.name }) : found.say ?? found.error ?? t("The server doesn't answer just now."));
  own.id = found.id;
  sessionStorage.setItem(KEPT, JSON.stringify({ name: own.name, id: own.id }));
  connect(own, found);
}
function connect(own, { ws, token }) {
  const line = (own.line = new WebSocket(location.origin.replace(/^http/, "ws") + ws));
  line.binaryType = "arraybuffer";
  line.onopen = () => line.send(JSON.stringify({ token }));
  line.onmessage = ({ data }) => {
    if (typeof data !== "string") return own.term.write(new Uint8Array(data));
    if (JSON.parse(data).gap) own.term.reset(); // something was lost while nobody listened; the program draws its screen anew
    turn(own, "open");
    own.term.focus();
  };
  line.onclose = ({ code }) => { if (visit === own && own.line === line && own.step !== "over") void (code === 1000 ? turn(own, "over") : again(own)); };
}
/** The hub keeps a visit for a minute when its line is cut: the same one goes on with a new token. */
async function again(own) {
  turn(own, "lost");
  for (const wait of [300, 1500, 4000, 10_000, 20_000]) {
    await new Promise((done) => setTimeout(done, wait));
    if (visit !== own) return;
    const found = await call("POST", "/api/screen", { id: own.id }, own.stop.signal);
    if (visit !== own) return;
    if (found.token) return connect(own, found);
    if (found.status === 409) return turn(own, "over", t("Another window has it open."));
    if (found.status) return turn(own, "over");
  }
  turn(own, "over", t("The server doesn't answer just now."));
}
function leave() {
  const own = visit;
  visit = undefined;
  sessionStorage.removeItem(KEPT);
  own.stop.abort();
  own.sizes?.disconnect();
  own.line?.close();
  own.term?.dispose();
  if (own.id && own.step !== "over") void call("DELETE", "/api/screen/" + own.id);
  changed();
}

/** The window of the visit, over everything else. Escape belongs to the program in it, so only the button leaves. */
export function screenWindow() {
  comeBack();
  const own = visit;
  if (own?.step === "waits" && !isAtWork(own.name)) queueMicrotask(() => turn(own, "opens"));
  const says = own && { asks: "It is in the middle of a step.", waits: "The terminal opens as soon as the step is over.", opens: "Opening the terminal", open: "Until you leave, it gets no work from the hub; then it goes on from here.", lost: "The line is cut; connecting again.", over: "The terminal is closed. The agent goes on from here." }[own.step];
  return h("dialog", { key: "screen", class: "window screen", closedby: "none", "aria-labelledby": "screen-title", oncancel: (event) => event.preventDefault(), onclose: () => visit && leave(), drawn: (node) => { if (own && !node.open) node.showModal(); else if (!own && node.open) node.close(); } },
    own && [h("header", { key: "head" }, h("h2", { id: "screen-title", tabindex: -1, autofocus: true }, own.name), h("p", { class: "soft", role: "status" }, own.error ?? t(says)), deeds(deed("close", own.step === "over" ? "Close" : "Leave the terminal", leave))),
      own.isLacking ? null : ["asks", "waits"].includes(own.step) || (own.step === "over" && !own.id) ? h("footer", { key: "asks" }, own.step === "asks" && h("button", { type: "button", class: "button strong", onclick: () => turn(own, "waits") }, t("Wait for the end of the step")), own.step === "over" ? h("button", { type: "button", class: "button strong", onclick: () => { leave(); openScreen(own); } }, t("Try again")) : h("button", { type: "button", class: "button", onclick: () => { own.now = true; turn(own, "opens"); } }, t("Interrupt it now")))
        : h("div", { key: "room " + own.no, memo: own.no, class: "screen-room", drawn: (node) => void begin(own, node) })]);
}
