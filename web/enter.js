/* The door: what somebody sees who has no login here, or whose link is used up, has ended or is an invitation. The hub names the case and the command that helps (core/browser.mjs), the words are here,
   and porch.js draws the night around the O. From outside one pastes a link; at home one enters a command. Afterwards he stands where he had wanted to go. */
import { h, render } from "./dom.js";
import { wipe } from "./keep.js";
import { night } from "./porch.js";
import { language, learn, t } from "./say.js";

learn({
  "Coding agents and people, at work on one project.": "让编程 Agent 和人一起做好一个项目。",
  "This link has been used already": "这条登录链接已经用过", "This link has run out": "这条登录链接已经过期", "This browser is signed out": "这个浏览器已退出登录", "You can look around as a guest": "你可以以访客身份查看", "You are invited": "你收到了一份邀请",
  "Opening the board": "正在打开看板", "The server does not answer": "服务器没有响应", "This demo has ended": "这次演示已经结束",
  "This browser isn't signed in yet.": "这个浏览器还没有登录。", "A link works once.": "每条链接只能用一次。", "A link is only good for a few minutes.": "登录链接只在几分钟内有效。", "Its login has ended or was taken back.": "它的登录已经到期或被收回。",
  "On the computer that runs Swarm, enter this command in a terminal. The board opens with a new link, at the page you wanted.": "在运行 Swarm 的电脑上打开终端，输入下面这条命令，看板会用一条新链接打开，并回到你刚才要看的页面。",
  "This board is private: whoever runs it gives you a link.": "这个看板不公开，登录链接由管理它的人提供。", "Whoever runs the board gives you a new one.": "新的链接由管理看板的人提供。", "You see what is open to everybody and can't change anything.": "你能看到对所有人开放的内容，但不能修改。",
  "Sign-in link": "登录链接", "Paste your link": "粘贴登录链接", "Sign in": "登录", "This is no sign-in link; one has /enter# in it.": "这不是登录链接，登录链接里有 /enter#。", "This link belongs to another board, {host}.": "这条链接属于另一个看板：{host}。",
  "If the board is yours, enter this command on the computer that runs it and scan the code with your phone.": "如果这是你自己的看板，请在运行它的电脑上输入下面这条命令，再用手机扫码。",
  "An invitation is accepted in a terminal, on the computer where your own agents work. It is good once.": "邀请要在终端里接受。请在你自己的 Agent 所在的电脑上输入下面这条命令，每份邀请只能用一次。", "Swarm isn't installed there yet?": "那台电脑上还没有安装 Swarm？",
  "The link stays good for a moment. Try again as soon as the server runs.": "链接暂时仍然有效，等服务器恢复后再试一次。",
  "The link stands in the terminal where the demo runs. It is good as long as the demo does, in every browser of this computer.": "登录链接就在运行演示的终端里。演示运行期间，这台电脑上的任何浏览器都能用它打开看板。",
  "This link belongs to another demo": "这条链接不属于当前的演示", "Each start of the demo has a board and a link of its own.": "每次演示都有自己的看板和链接。", "Enter this command in a terminal to begin a new one.": "在终端输入下面这条命令，可以重新开始。",
  Copy: "复制", Copied: "已复制", "Try again": "重试", "Look around": "进入看板", "What is Orbit Swarm?": "Orbit Swarm 是什么？"
});
const ABOUT = "https://github.com/Orbit-Labs-AI/Orbit-Swarm", LINK = "The link stands in the terminal where the demo runs. It is good as long as the demo does, in every browser of this computer.";
/** Each case: its title, or the name of the program, and what one should know. TAKES says that a new link helps. */
const CASES = {
  login: { says: ["This browser isn't signed in yet."], takes: true },
  used: { title: "This link has been used already", says: ["A link works once."], takes: true }, expired: { title: "This link has run out", says: ["A link is only good for a few minutes."], takes: true },
  revoked: { title: "This browser is signed out", says: ["Its login has ended or was taken back."], takes: true }, guest: { title: "You can look around as a guest", says: ["You see what is open to everybody and can't change anything."], takes: true },
  invite: { title: "You are invited", says: ["An invitation is accepted in a terminal, on the computer where your own agents work. It is good once."] },
  opening: { title: "Opening the board", says: [] }, away: { title: "The server does not answer", says: ["The link stays good for a moment. Try again as soon as the server runs."] },
  ended: { title: "This demo has ended", says: ["Each start of the demo has a board and a link of its own.", "Enter this command in a terminal to begin a new one."] }
};
/** A demo that runs needs no command for a new link: the one in its terminal is good all the time. */
const DEMO = { login: { says: [LINK] }, revoked: { title: CASES.revoked.title, says: [LINK] }, expired: { title: "This link belongs to another demo", says: ["Each start of the demo has a board and a link of its own.", LINK] } };

/** Where he wanted to go, kept for every tab of this browser, because the command opens a new one. After half an hour nobody waits for it any more. */
const WANTED = "swarm return", LASTS = 1_800_000, page = (hash) => (hash.startsWith("#/") ? hash : "");
function recall() {
  const [, at, to = ""] = /^(\d+) (.*)$/.exec(localStorage.getItem(WANTED) ?? "") ?? [];
  localStorage.removeItem(WANTED);
  return Date.now() - at < LASTS && /^[?#]/.test(to) ? to : "";
}

const root = document.documentElement, isDemo = () => root.dataset.command === "swarm demo", isOutside = () => root.dataset.command.endsWith("--phone");
const copy = (text) => async ({ currentTarget: button }) => {
  try { await navigator.clipboard.writeText(text); button.textContent = t("Copied"); } catch { getSelection().selectAllChildren(document.querySelector("#door code")); } // where the browser refuses, the command is marked and can be copied by hand
};
/** What was pasted is a link of this board, or only its code. It is opened like one that somebody has pressed. */
const pasted = (name) => (event) => {
  event.preventDefault();
  const [, host, code] = /^(?:https?:\/\/([^/]+)\/enter[^#]*#)?([\w-]{20,}(?:#\S*)?)$/.exec(event.currentTarget.elements.link.value.trim()) ?? [];
  if (code && (!host || host === location.host)) return location.assign("/enter#" + code);
  show(name, { wrong: code ? t("This link belongs to another board, {host}.", { host }) : t("This is no sign-in link; one has /enter# in it.") });
};
function show(name, { code, again, wrong } = {}) {
  const ofDemo = isDemo() && DEMO[name], { title, says, takes } = ofDemo || CASES[name], isField = takes && isOutside(), line = code ? "swarm join " + code : root.dataset.command;
  const button = (label, onclick, isStrong = true) => h("button", { type: "button", class: "button" + (isStrong ? " strong" : ""), onclick }, t(label)), text = (all, look) => h("p", { class: look }, language() === "zh" ? all.flatMap((one) => t(one).split(/(?<=[，。？])/)).map((one) => h("span", null, one)) : all.join(" ")); // Chinese knows no spaces: a line ends where a clause does
  const more = !isField ? takes && !ofDemo && name !== "guest" ? ["On the computer that runs Swarm, enter this command in a terminal. The board opens with a new link, at the page you wanted."] : [] : name === "guest" ? [] : [name === "login" ? "This board is private: whoever runs it gives you a link." : "Whoever runs the board gives you a new one."];
  document.title = title ? t(title) : "Orbit Swarm";
  render(document.getElementById("door"), [h("main", { key: name, "data-case": name },
    h("span", { class: "mark", "aria-hidden": "true" }), h("h1", null, title ? t(title) : "Orbit Swarm"), !title && h("p", { class: "lead" }, t("Coding agents and people, at work on one project.")),
    says.length > 0 && text(name === "login" && isField ? more : [...says, ...more]),
    name === "guest" && h("a", { class: "button strong", href: "/" + location.search + page(location.hash) }, t("Look around")),
    isField && h("form", { onsubmit: pasted(name) }, h("input", { name: "link", type: "text", inputmode: "url", enterkeyhint: "go", autocomplete: "off", autocapitalize: "off", spellcheck: "false", required: true, "aria-label": t("Sign-in link"), "aria-invalid": wrong ? "true" : null, placeholder: t("Paste your link") }), h("button", { class: "button" + (name === "guest" ? "" : " strong") }, t("Sign in"))),
    wrong && h("p", { class: "wrong", role: "alert" }, wrong), isField && text(["If the board is yours, enter this command on the computer that runs it and scan the code with your phone."], "own"),
    again ? button("Try again", again) : says.length > 0 && !ofDemo && h("div", { class: "command" }, h("code", null, line), button("Copy", copy(line), !isField)),
    name === "invite" ? h("a", { class: "about", href: ABOUT + "#install" }, t("Swarm isn't installed there yet?")) : isOutside() && h("a", { class: "about", href: ABOUT }, t("What is Orbit Swarm?"))), h("canvas", { key: "night", "aria-hidden": "true", drawn: night })]);
}
/** Changes a code for a login. A server that has just started asks for a moment of patience. */
async function enter(code, given, left = 8) {
  show("opening");
  const reply = await fetch("/enter", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) }).catch(() => undefined);
  if (reply?.ok) { const to = recall(); if (!given && !to) sessionStorage.setItem("swarm entered", "1"); return location.replace("/" + (given || to)); } // he named no place: the board chooses his first one (app.js)
  if (reply?.status === 503 && left) return void setTimeout(enter, 700, code, given, left - 1);
  if (!reply && isDemo()) return show("ended");
  if (!reply || reply.status >= 500) return show("away", { again: () => void enter(code, given) });
  const { case: name } = await reply.json().catch(() => ({})); // a door that is closed says so in words
  show(Object.hasOwn(CASES, name) ? name : "expired");
}
function open() {
  root.lang = (localStorage.getItem("swarm language") ?? root.lang).startsWith("zh") ? "zh-CN" : "en";
  for (const name of ["theme", "look"]) { const chosen = localStorage.getItem("swarm " + name); if (chosen) root.dataset[name] = chosen; }
  const { pathname, search, hash } = location, [code, to = ""] = pathname === "/enter" && !page(hash) ? hash.slice(1).split("#") : [], isCut = pathname === "/" && root.dataset.case === "revoked" && root.dataset.command.endsWith("--phone");
  if (isCut || code === "revoked") { // whoever holds this phone now finds nothing of the swarm on it, not even where its owner had been
    if (isCut) void wipe(); // the server has said so; an address alone must not cost anybody his words
    history.replaceState(null, "", "/");
    return show("revoked");
  }
  if (pathname === "/") localStorage.setItem(WANTED, Date.now() + " " + search + page(hash));
  if (!code) return show(root.dataset.case);
  history.replaceState(null, "", "/enter" + search); // it works once and has no place in the history
  if (code.startsWith("swarm1-")) show("invite", { code }); else void enter(code, search + page("#" + to));
}
if (document.getElementById("door")) {
  open();
  addEventListener("hashchange", open); // a new link in the same tab
  addEventListener("storage", ({ key, newValue }) => { if (key === WANTED && newValue === null && location.pathname === "/") location.reload(); }); // as soon as another tab has the login, this one goes on as well
}
