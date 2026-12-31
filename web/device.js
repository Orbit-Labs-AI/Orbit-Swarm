import { act, may, mayAct } from "./act.js";
import { isWriting, tell } from "./bar.js";
import { DEEDS, press } from "./deeds.js";
import { h } from "./dom.js";
import { language, learn, t } from "./say.js";
import { isHome } from "./screen.js";
import { ask, changed, state } from "./store.js";

learn({
  "Shall it call you when something holds up work?": "有事项挡住工作时，要通知你吗？", "You hear of it although this page is closed: how many things wait, and the title of the first.": "即使页面已关闭也会收到，内容是等待的数量和第一条的标题。", "Call me": "通知我", "No, thanks": "不用",
  "When it calls you": "通知设置", "On this device": "这台设备", "What holds up work": "所有挡住工作的事项", "Only urgent": "仅紧急事项", Nothing: "不通知", "Quiet hours": "免打扰时段", "Only what is urgent comes through. Empty: no quiet hours.": "期间只有紧急事项会通知；留空表示不设免打扰。",
  "Show the title of the first thing": "显示第一条的标题", Save: "保存", "Saving…": "正在保存…", "Saved when it calls you": "已保存通知设置", "Install as an app": "安装为应用", "When you save this, the browser asks once whether this page may call you.": "保存后，浏览器会询问一次是否允许此页面发送通知。",
  "This browser doesn't let the page call you. Allow it in the settings of the browser first.": "浏览器未允许此页面发送通知，请先在浏览器设置中允许。", "On an iPhone, add the page to the home screen first; then it can call you.": "在 iPhone 上，请先将页面添加到主屏幕，之后才能收到通知。", "This browser can't call you.": "此浏览器无法接收通知。"
});
DEEDS["bell.set"] = { sign: "notices", name: "When it calls you", yes: "Save", doing: "Saving…", done: "Saved when it calls you", tells: true };

/**
 * What the page asks of the device it stands on: to open without a line, to be installed like a program, and to call when something holds up work although nobody looks. The worker beside the
 * page (sw.js) keeps the program and an empty shell, never a row or a title.
 */
const worker = navigator.serviceWorker, NO = "swarm calls";
let place, offer;
export function settleIn() {
  if (!worker) return;
  worker.addEventListener("message", ({ data, ports }) => {
    if (data?.type === "swarm-draft-check") ports[0]?.postMessage({ dirty: isWriting() });
    else if (data?.type === "swarm-activated" && !import.meta.url.includes(data.version)) { state.isOld = true; changed(); } // the bar loads the new version as soon as nobody is writing
    else if (data?.type === "swarm-open") location.hash = data.hash;
  });
  const takeOver = () => place.waiting?.postMessage({ type: "swarm-try-activate" });
  worker.register("/sw.js").then((found) => {
    place = found;
    takeOver();
    found.addEventListener("updatefound", () => found.installing?.addEventListener("statechange", takeOver));
    changed();
  }, (error) => console.error("worker", error));
}
/** What has called him is over as soon as he looks here. */
document.addEventListener("visibilitychange", async () => { if (!document.hidden && place?.getNotifications) for (const note of await place.getNotifications({ tag: "swarm" })) note.close(); });
addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); offer = event; changed(); });
addEventListener("appinstalled", () => { offer = undefined; changed(); });

const bytesOf = (text) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (one) => one.charCodeAt(0));
const canCall = () => Boolean(globalThis.Notification && place?.pushManager);
/** Why this device can't be called, in one sentence; nothing where it can. The machine of the hub shows a notice of its own when the browser does not. */
const whyNot = () => (canCall() ? Notification.permission === "denied" && !isHome() && "This browser doesn't let the page call you. Allow it in the settings of the browser first." : !isHome() && (/iPhone|iPad/.test(navigator.userAgent) ? "On an iPhone, add the page to the home screen first; then it can call you." : "This browser can't call you."));
/** The address at which this device can be called. The browser asks him itself; whoever says no there isn't asked again. */
async function subscribe(key) {
  if (!canCall() || (await Notification.requestPermission()) !== "granted") return undefined;
  const there = await place.pushManager.getSubscription();
  return (there ?? await place.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytesOf(key) })).toJSON();
}

/** What the hub knows of his devices and hours. */
let known, isAsking = false;
function bell() {
  if (!known && !isAsking) { isAsking = true; ask("bell", {}, { fresh: true }).then((found) => { known = found; }, (error) => { known = {}; console.error("bell", error); }).then(() => { isAsking = false; changed(); }); }
  return known;
}
const ownOf = ({ devices = [], end }) => devices.find((one) => one.end === end);
/** When this device calls: one that lost its address doesn't call either, whatever stands there. */
const levelOf = (found) => { const own = ownOf(found); return own && (own.hasPush || isHome()) ? own.calls : "none"; };
/** What goes along with each setting: the address of this device while it calls, the language of what it says and where its hours are counted. */
async function settings(found, given) {
  const calls = given.calls ?? levelOf(found);
  known = undefined;
  if (calls === "none") await (await place?.pushManager?.getSubscription())?.unsubscribe();
  const push = calls === "none" ? undefined : await subscribe(found.key);
  if (calls !== "none" && !push && !isHome()) { tell(t(whyNot() || "This browser can't call you.")); delete given.calls; }
  return { ...given, ...(push && { push }), ...(given.words !== undefined && { words: given.words ? "yes" : "no" }), language: language(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
}

/** Asked once on each device, at the first thing that HOLDS up work: before that nobody knows why a page should call him. */
export function callLine(holds) {
  if (!holds || !mayAct() || !may("bell.set") || localStorage.getItem(NO) || whyNot()) return null;
  const found = bell(), say = (is) => async () => { localStorage.setItem(NO, "answered"); changed(); if (is) await act("bell.set", await settings(found, { calls: "all" })); };
  return found?.key && !ownOf(found) && h("section", { class: "calls", key: "calls" }, h("p", null, h("b", null, t("Shall it call you when something holds up work?")), h("span", { class: "soft" }, t("You hear of it although this page is closed: how many things wait, and the title of the first."))),
    h("div", { class: "calls-deeds" }, h("button", { type: "button", class: "button strong", onclick: say(true) }, t("Call me")), h("button", { type: "button", class: "button quiet-one", onclick: say(false) }, t("No, thanks"))));
}

const LEVELS = { all: "What holds up work", urgent: "Only urgent", none: "Nothing" };
/** When and how this device calls him. */
export async function openBell() {
  known = undefined;
  const found = await ask("bell", {}, { fresh: true }), why = whyNot();
  await press("bell.set", (given) => settings(found, given), {
    follows: why || (canCall() && Notification.permission === "default" ? "When you save this, the browser asks once whether this page may call you." : null), instead: offer && { name: t("Install as an app"), act: () => void offer.prompt() }, needs: [
      !why && { name: "calls", title: t("On this device"), kind: "one", choices: Object.keys(LEVELS), names: LEVELS, value: levelOf(found) },
      { name: "quiet", title: t("Quiet hours"), kind: "hours", value: found.habits?.quiet?.join("-") ?? "", none: "none", about: "Only what is urgent comes through. Empty: no quiet hours." },
      !why && { name: "words", title: "", kind: "flag", value: ownOf(found)?.words ?? true, about: "Show the title of the first thing" }
    ].filter(Boolean)
  });
}
