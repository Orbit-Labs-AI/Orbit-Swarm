import { DEEDS, does, WHY } from "./deeds.js";
import { h } from "./dom.js";
import { sign } from "./icons.js";
import { empty, zoneName } from "./parts.js";
import { plain } from "./plain.js";
import { learn, t } from "./say.js";
import { present, state, use } from "./store.js";
import { actor, fold, go, RUN, runOf, some, sums, testCounts, titleOf } from "./tell.js";
import { count, listing, machineName, span, when } from "./words.js";

learn({
  "Its output": "输出", "Nothing was printed.": "没有输出。", "The output is not kept any more.": "输出已不再保留。", Command: "命令", Ran: "运行", Results: "结果", Memory: "内存", "The most it used, and how much it had asked for": "最多用到多少，以及申请了多少", Machine: "机器",
  "Time spent on preparing: {span}": "准备用时：{span}", "Stopped after its {n} minutes": "到 {n} 分钟上限后停止", "Ended with {code}": "退出码 {code}", "It used more than it had asked for": "用量超过了申请", "Only the first and the last part of the output were kept.": "只保留了输出的开头和结尾。",
  "What failed": "未通过的测试", "{n} earlier lines": "更早的 {n} 行", "Stop it": "停止", Stopping: "正在停止", "Stopped “{name}”": "已停止“{name}”", "Run it again": "再次运行", "Starting it": "正在启动", "“{name}” runs again": "“{name}”已再次开始运行",
});
DEEDS["run.stop"] = { sign: "end", name: "Stop it", doing: "Stopping", done: "Stopped “{name}”", needs: [{ ...WHY, about: undefined }] };
DEEDS["check.run"] = { sign: "rounds", name: "Run it again", doing: "Starting it", done: "“{name}” runs again", tells: true };
const LIVE = ["waiting", "preparing", "running"], LAST = 30, COLORS = /\x1b\[[\d;]*m/g;
/** Why a run has no result, in words. */
const endOf = (r) => ({ time: r.needs?.minutes && t("Stopped after its {n} minutes", { n: r.needs.minutes }), memory: t("It used more than it had asked for"), lost: t("Interrupted"), restart: t("Interrupted") })[r.why] ?? (r.why ? plain(r.why) : r.state === "failed" && r.code ? t("Ended with {code}", { code: r.code }) : undefined);

/** One run of a command: how it went, what it took, for whom, and what it printed. */
export function runPage(r) {
  const { task, check, isTrial } = runOf(r), { data, error } = r.log ? use("output of run " + r.id, "run", { id: r.id, log: 1, tail: 64000 }) : {}, isRunning = r.state === "running", output = data?.output?.replace(COLORS, ""), title = check || (task && titleOf(task)) || t("Test");
  const broken = r.failing ?? [], lines = output?.trimEnd().split("\n") ?? [], on = { ref: "run/" + r.id, name: title, zone: r.zone }, printed = (part) => h("pre", { class: "wrapped" }, h("code", null, part.join("\n")));
  return {
    facts: [sign(r.state === "broken" ? "bad" : r.state), listing([t(RUN[r.state] ?? "Test"), r.zone && zoneName(r.zone), when(r.at, present())])], title,
    tools: LIVE.includes(r.state) ? [does("run.stop", { id: "R" + r.id }, on)] : r.check ? [does("check.run", { what: ["C" + r.check], again: true }, on)] : undefined,
    body: [
      h("p", { class: "byline", key: "by" }, r.session ? actor(r.session) : null, task ? go("task/" + task.id, titleOf(task)) : isTrial ? h("span", null, t("a trial of the check itself")) : null),
      sums([r.passed != null && ["Results", testCounts(r), undefined, "tests"], isRunning ? ["Ran", span(present() - (r.began ?? r.at)), undefined, "clock"] : r.seconds != null && ["Ran", span(1000 * r.seconds), r.setup > 0 ? t("Time spent on preparing: {span}", { span: span(1000 * r.setup) }) : undefined, "clock"],
        r.peak > 0 && ["Memory", count(1024 * r.peak) + (r.needs?.memory ? " / " + count(1024 * r.needs.memory) : "") + " MB", t("The most it used, and how much it had asked for"), "library"], state.machines.size > 1 && ["Machine", machineName(r.machine), undefined, "operations"]]),
      endOf(r) && !isRunning && r.state !== "passed" && !broken.length ? h("p", { class: "standing", key: "why" }, h("span", null, endOf(r))) : null,
      broken.length ? h("section", { key: "failing" }, h("header", { class: "group" }, h("h2", null, t("What failed")), h("span", { class: "soft" }, count(broken.length))), h("ul", { class: "crew names-only" }, some(broken, (name) => h("li", { key: name }, h("span", { class: "actor" }, sign("failed"), h("span", null, name))), 12))) : null,
      r.command ? h("pre", { class: "wrapped command", key: "command", "aria-label": t("Command") }, h("code", null, r.command)) : null,
      r.log ? h("section", { key: "output" }, h("header", { class: "group" }, h("h2", null, t("Its output"))), error ? empty("The output is not kept any more.") : output === undefined ? empty("Loading.") : output.trim() ? [lines.length > 1.5 * LAST && fold(t("{n} earlier lines", { n: count(lines.length - LAST) }), printed(lines.slice(0, -LAST)), { key: "earlier", cls: "rest" }), printed(lines.length > 1.5 * LAST ? lines.slice(-LAST) : lines)] : empty("Nothing was printed."), r.cut ? h("p", { class: "soft" }, t("Only the first and the last part of the output were kept.")) : null) : null,
    ],
  };
}
