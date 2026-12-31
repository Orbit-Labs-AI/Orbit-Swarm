import { may, mayAct } from "./act.js";
import { openCompose } from "./compose.js";
import { deed } from "./deed.js";
import { DEEDS, does, press, WHY } from "./deeds.js";
import { holdDeed } from "./missed.js";
import { mayVisit, openScreen } from "./screen.js";
import { learn, t } from "./say.js";
import { use } from "./store.js";
import { lookup, titleOf } from "./tell.js";
import { some } from "./words.js";

learn({
  "Write to it": "发消息", "Pause “{name}”": "暂停“{name}”", "Interrupt the step under way as well": "同时打断正在执行的步骤", Adjust: "调整", Adjusting: "正在调整", "“{name}” works with the new settings from its next step": "“{name}”从下一步起使用新设置", "What it holds in mind stays.": "上下文会保留。",
  Effort: "思考强度", "What it may do": "可执行范围", "Only look": "只读", "Change files in its folder": "可修改工作目录", "Without limits": "不受限制", "Then it can do whatever you can do on this machine, with all your files and accounts.": "它能以你的身份操作这台机器，包括你的全部文件和账号。", End: "结束", Ending: "正在结束", "Ended “{name}”": "已结束“{name}”", "End it": "结束会话", "Pause instead": "改为暂停", "Open its terminal": "打开终端",
  "The session ends for good. What it knows beyond its files and messages is gone, and its work goes to another one.": "会话将永久结束。除文件和消息之外，它掌握的内容会丢失，工作会交给其他会话。", "It is working on {task}": "正在处理{task}", "# helper works for it": "{n} 个协助者正在为它工作", "# helpers work for it": "{n} 个协助者正在为它工作", "# test runs": "{n} 项测试正在运行", "# tests run": "{n} 项测试正在运行"
});
const REASON = { ...WHY, must: false, about: undefined };
DEEDS["agent.hold"] = { sign: "pause", name: "Pause", doing: "Pausing", done: "Paused “{name}”", needs: [REASON, { name: "now", title: "", kind: "flag", about: "Interrupt the step under way as well" }] };
DEEDS["agent.go"] = { sign: "play", name: "Go on", doing: "Going on", done: "“{name}” goes on" };
DEEDS["agent.set"] = { sign: "tune", name: "Adjust", doing: "Adjusting", done: "“{name}” works with the new settings from its next step", tells: true };
DEEDS["agent.close"] = { sign: "end", name: "End", yes: "End it", doing: "Ending", done: "Ended “{name}”", needs: [REASON], sure: "The session ends for good. What it knows beyond its files and messages is gone, and its work goes to another one." };

const TRUST = { look: "Only look", work: "Change files in its folder", all: "Without limits" };
/** The models that can go on with its conversation, how hard each can think, and what it may do. What stays as it is isn't sent. */
function settings(s) {
  const offers = (use("offers of " + s.harness, "offers", { harness: s.harness }, { every: 30_000 }).data ?? []), names = Object.fromEntries(offers.map(({ model, name }) => [model, name]));
  const levels = ({ model = s.model }) => [...new Set(offers.filter((one) => one.model === model).flatMap((one) => one.levels))];
  return [
    Object.keys(names).length > 1 && { name: "model", title: t("Model"), kind: "one", choices: Object.keys(names), names, value: s.model },
    levels({}).length > 0 && { name: "effort", title: t("Effort"), kind: "one", choices: levels, value: s.effort },
    s.trust && { name: "trust", title: t("What it may do"), kind: "one", choices: Object.keys(TRUST), names: TRUST, value: s.trust, warns: (trust) => trust === "all" && "Then it can do whatever you can do on this machine, with all your files and accounts." }
  ].filter(Boolean);
}
/** What stops with a session, told before anybody ends it. */
function stopsWith({ tasks = [], helpers = [], runs = [] }) {
  const helping = helpers.filter((one) => !one.ended).length, running = runs.filter((one) => one.state === "running").length;
  return [...tasks.filter((one) => one.state === "doing" && one.part !== "lead").map((one) => t("It is working on {task}", { task: "“" + titleOf(lookup(one.id) ?? one) + "”" })), helping > 0 && some(helping, "helper works for it", "helpers work for it"), running > 0 && some(running, "test runs", "tests run")].filter(Boolean);
}

/** What one can do with a session, beside its name: write to it, pause it, change its model, look over its shoulder, end it. Whoever opened a conversation himself ends it himself. */
export function sessionDeeds(s) {
  if (s.ended || !mayAct()) return null;
  const on = { ref: "session/" + s.name, name: s.name, zone: s.zone }, isOurs = s.origin === "hub" && s.state !== "visited", one = { names: [s.name] }, fields = isOurs ? settings(s) : [];
  return [
    may("send", s.zone) && deed("messages", "Write to it", () => openCompose({ type: "note", to: ["@" + s.name], zone: s.zone })),
    isOurs && does(s.state === "held" ? "agent.go" : "agent.hold", one, s.state === "held" ? on : { ...on, preview: one }),
    fields.length > 0 && does("agent.set", { name: s.name }, { ...on, needs: fields, follows: "What it holds in mind stays." }),
    mayVisit(s) && deed("terminal", "Open its terminal", () => openScreen(s)),
    holdDeed(s.name, s.zone),
    isOurs && does("agent.close", one, { ...on, preview: one, facts: stopsWith(s), instead: s.state === "held" ? undefined : { name: t("Pause instead"), act: () => void press("agent.hold", one, { ...on, preview: one }) } })
  ];
}
