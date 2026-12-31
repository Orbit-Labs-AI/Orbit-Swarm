import { DEEDS, does } from "./deeds.js";
import { h } from "./dom.js";
import { sign } from "./icons.js";
import { hrefOf, lack } from "./parts.js";
import { language, learn, t } from "./say.js";
import { present, state, use } from "./store.js";
import { ago, count, listing, machineName, span } from "./words.js";

learn({
  Starts: "启动", "Gets messages": "收到消息", "Uses tools": "使用工具", Stops: "可中途停止", Ends: "结束", "Goes on later": "可恢复会话", Remembers: "跨会话记忆", "not tried": "没试过", "It does this: tried {when}": "试过，可以：{when}", "It failed at this: tried {when}": "试过，未通过：{when}", "Not tried yet": "还没有试过",
  "Signed in": "已登录", "Not signed in": "没有登录", "Not installed": "没有安装", "Being tried": "正在试", "Its last trial failed": "上次试用未通过", "Its protocol has changed, so it is tried again": "协议有变，需要重新试用", "Starts; a trial with a model is still open": "能启动，还没有用模型试过", "Switched off": "已停用",
  "No harness is connected yet": "还没有接入 Harness", "swarm connect finds what is installed on this machine and shows how to sign in.": "swarm connect 会找出本机已安装的 Harness，并说明如何登录。", "{n} accounts": "{n} 个账户", "1 account": "1 个账户",
  Sessions: "会话",
});
learn({
  "Try it": "试一试", Trying: "正在试", "Tried {name}": "已试过{name}", "Try {name}?": "试一下 {name}？", "A trial runs a few short turns with this harness and uses a little of its allowance.": "会用这个 Harness 运行几轮很短的对话，消耗少量额度。",
  "Sign in": "登录", "Sign in to {name}": "登录 {name}", "Run this in the terminal of this machine. It opens the page on which you sign in: {command}": "在这台机器的终端运行这条命令，它会打开登录页面：{command}", "I have signed in": "已登录", "Looking again": "正在检查", "Looked at {name} again": "已重新检查 {name}",
});
Object.assign(DEEDS, {
  "harness.try": { name: "Try it", doing: "Trying", done: "Tried {name}", sure: "A trial runs a few short turns with this harness and uses a little of its allowance." },
  "harness.check": { name: "Sign in", doing: "Looking again", done: "Looked at {name} again" },
});
const STEPS = { start: "Starts", message: "Gets messages", tool: "Uses tools", stop: "Stops", end: "Ends", resume: "Goes on later", recall: "Remembers" };
const WHY = { "not signed in": ["Not signed in", "bad"], "not installed": ["Not installed", "soft"], "protocol changed": ["Its protocol has changed, so it is tried again", "warn"], "model trial needs consent": ["Starts; a trial with a model is still open", "soft"], "trial failed": ["Its last trial failed", "bad"] };
/** How a harness stands, in a few words, and with what it works. */
function standing(one) {
  if (one.use === false && one.state === "good") return [t("Switched off"), "soft"];
  const [says, tone] = WHY[one.why] ?? { good: ["", "soft"], bad: ["Its last trial failed", "bad"], trying: ["Being tried", "soft"], gone: ["Not installed", "soft"] }[one.state] ?? ["Not tried yet", "soft"], n = Array.isArray(one.accounts) ? one.accounts.length : one.accounts;
  return [listing([says && t(says), tone !== "bad" && n > 0 && (n === 1 ? t("1 account") : t("{n} accounts", { n: count(n) })), tone !== "bad" && one.models?.slice(0, 4).join(language() === "zh" ? "、" : ", ")]), tone];
}
function trialOf(one, step) {
  const done = one.tried?.find((other) => other.step === step), tried = one.checked ? ago(one.checked, present()) : "";
  return done ? h("span", { tip: listing([t(done.ok ? "It does this: tried {when}" : "It failed at this: tried {when}", { when: tried }), done.ms && span(done.ms)]) }, sign(done.ok ? "passed" : "bad")) : h("small", { class: "soft" }, t("not tried"));
}
/** What one can do about a harness: sign in where that is missing, with the steps that the hub has laid out for it, otherwise try what it can do. Only this machine can be asked to. */
function helpFor(one) {
  if ((one.machine ?? "here") !== "here" || one.why === "not installed" || one.state === "trying") return null;
  const name = one.name ?? one.id, about = { word: true, ref: "harness/" + one.id, name }, asked = one.why === "not signed in" && (state.notices ?? []).find((n) => n.type === "signin" && n.state === "open" && n.data?.command?.split(" ")[0] === one.id);
  if (asked) return h("a", { class: "button strong", href: hrefOf("notice/" + asked.id) }, t("Sign in"));
  if (one.why === "not signed in") return does("harness.check", { id: one.id }, { ...about, strong: true, title: t("Sign in to {name}", { name }), follows: t("Run this in the terminal of this machine. It opens the page on which you sign in: {command}", { command: "swarm connect " + one.id }), yes: "I have signed in" });
  return does("harness.try", { id: one.id, spend: true }, { ...about, quiet: one.tried?.length > 0, title: t("Try {name}?", { name }) });
}
/** Every harness on every machine: whether it is signed in, how many sessions it holds, and what it could do when it was tried. */
function harnesses(list) {
  const isMany = new Set(list.map((one) => one.machine ?? "here")).size > 1, open = state.sessions.values().filter((s) => !s.ended).toArray(), sessions = ({ id, machine = "here" }) => open.filter((s) => s.harness === id && (s.machine ?? "here") === machine).length;
  return h("div", { class: "wide-table trials" }, h("table", null, h("thead", null, h("tr", null, h("th", { scope: "col" }), h("th", { scope: "col" }, t("Sessions")), Object.values(STEPS).map((name) => h("th", { key: name, scope: "col" }, t(name))), h("th", { key: "help" }))),
    h("tbody", null, list.map((one) => { const [says, tone] = standing(one); return h("tr", { key: (one.machine ?? "") + one.id }, h("th", { scope: "row" }, one.name ?? one.id, one.version ? h("span", { class: "soft" }, " " + one.version) : null, h("small", { class: tone }, listing([isMany && machineName(one.machine), says]))), h("td", { "data-of": t("Sessions") }, h("b", null, count(sessions(one)))), Object.entries(STEPS).map(([step, name]) => h("td", { key: step, "data-of": t(name) }, trialOf(one, step))), h("td", { key: "help", class: "act" }, helpFor(one))); }))));
}

/** What the swarm works with: every harness that is installed on its machines, and what each could do when it was tried. */
export function connect() {
  const { data, ...wrong } = use("harnesses", "harnesses", {}, { every: 15_000 });
  return !data ? lack(wrong, "harnesses") : data.length ? harnesses(data) : h("div", { class: "empty" }, h("b", null, t("No harness is connected yet")), h("p", null, t("swarm connect finds what is installed on this machine and shows how to sign in.")));
}
