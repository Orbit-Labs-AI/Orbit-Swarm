import { askLong, leads, may, mayAct } from "./act.js";
import { openCompose } from "./compose.js";
import { deed } from "./deed.js";
import { DEEDS, does, press, sure, WHY } from "./deeds.js";
import { refusal } from "./hub-words.js";
import { moreLine } from "./more.js";
import { learn, t } from "./say.js";
import { state } from "./store.js";
import { titleOf } from "./tell.js";
import { count, listing, some } from "./words.js";
import { OVER } from "./work.js";

learn({
  "Write about it": "就此发消息", "Do it sooner": "提前", "Moving it up": "正在提前", "“{name}” comes sooner now": "“{name}”已提前", "Accept it as it is": "按现状验收", Accepting: "正在验收", "Accepted “{name}”": "已验收“{name}”", "It counts as done without the rest of its proof, and whatever waits for it can begin.": "即使还有验证未完成也视为完成，等它的任务可以开始。",
  "Don't do it": "取消任务", Dropping: "正在取消", "“{name}” pauses now; it drops in 8 s": "已暂停“{name}”，8 秒后取消", "Pauses current work first, then drops the task after 8 s unless undone, reassigned, or edited. What has landed stays.": "先暂停当前工作，8 秒后才正式取消；期间可撤销，或改派、修改版本后自动取消。已合入的内容保留。", "Open it again": "重新打开", Opening: "正在重新打开", "Opened “{name}” again": "已重新打开“{name}”",
  "It goes back into the queue with your words, and its author hears of them.": "任务会带着你的说明回到队列，并告知原来的开发者。", "What is missing": "缺少什么", "One more thing that has to hold before it is done": "再加一项完成条件", "Add it": "添加"
});
const REASON = { ...WHY, about: undefined };
DEEDS["task.set"] = { sign: "up", name: "Do it sooner", doing: "Moving it up", done: "“{name}” comes sooner now", tells: true };
DEEDS["task.accept"] = { sign: "tick", name: "Accept it as it is", doing: "Accepting", done: "Accepted “{name}”", needs: [REASON], sure: "It counts as done without the rest of its proof, and whatever waits for it can begin." };
DEEDS["task.give"] = { sign: "people", name: "Give it to another agent", doing: "Handing it over", done: "“{name}” has another agent now", tells: true };
DEEDS["task.test"] = { verb: "task.give", sign: "review", name: "Choose who tests it", doing: "Handing it over", done: "“{name}” has a tester now", tells: true };
DEEDS["plan.load"] = { sign: "list", name: "Load a task book", doing: "Loading the task book", done: "The task book of “{name}” is loaded", tells: true, yes: "Load it", sure: "Its tasks begin as soon as nothing holds them up. The plan can still be changed." };
DEEDS["task.drop"] = { sign: "end", name: "Don't do it", doing: "Dropping", done: "“{name}” pauses now; it drops in 8 s", needs: [REASON], sure: "Pauses current work first, then drops the task after 8 s unless undone, reassigned, or edited. What has landed stays." };
DEEDS["task.reopen"] = { sign: "withdraw", name: "Open it again", doing: "Opening", done: "Opened “{name}” again", needs: [{ ...REASON, zh: "缺少什么", title: undefined }], sure: "It goes back into the queue with your words, and its author hears of them." };
DEEDS["condition.add"] = { sign: "plus", name: "Add it", doing: "Sending…", done: "Added to “{name}”" };
learn({
  "Added to “{name}”": "已添加到“{name}”", "Give it to another agent": "改派", "Handing it over": "正在改派", "“{name}” has another agent now": "已改派“{name}”", "Choose who tests it": "指定测试员", "“{name}” has a tester now": "“{name}”已有测试员", "Whoever works on it now is asked to pass on the progress and to leave the files.": "正在处理它的 Agent 会交接进展，并停止修改相关文件。",
  "Load a task book": "载入任务书", "Loading the task book": "正在载入任务书", "The task book of “{name}” is loaded": "已为“{name}”载入任务书", "Load it": "载入", "Its tasks begin as soon as nothing holds them up. The plan can still be changed.": "没有前置的任务会立即开始，之后仍可修改计划。",
  "“{name}” can't be loaded yet": "“{name}”还不能载入", "Choose another file": "选择其他文件", "at most {n} at the same time": "最多同时进行 {n} 个"
});

const isOver = (task) => OVER.includes(task.state), isWork = (task) => !["request", "decision"].includes(task.type), isOne = (task) => isWork(task) && task.type !== "module"; // a module is held, accepted and dropped like a task, but nobody takes it or moves it up
const of = (task) => ({ ref: "task/" + task.id, name: titleOf(task), zone: task.zone }), no = (task) => ({ id: "T" + task.n });
/** Whoever leads there or pays for a task stops it and lets it go on; the hub refuses anybody else. */
export const mayPause = (task) => leads(task.zone) || (task.person ?? "user") === state.who?.person;
/** What helps at once when a task was stopped: the word beside the reason. */
export const goesOn = (task) => mayPause(task) && does("task.free", no(task), { ...of(task), word: true });
/** What one can do with a task, beside its name: speak about it, stop it and let it go on, have it done sooner, accept it with what there is, drop it, open it again. A request is changed point by point instead. */
export function taskDeeds(task) {
  if (!mayAct() || !task.n) return null;
  const on = of(task), id = no(task), live = !isOver(task) && isWork(task), decides = leads(task.zone) || (task.by && task.by === state.who?.person); // whoever asked for it, or leads there
  return [
    may("send", task.zone) && isWork(task) && deed("messages", "Write about it", () => openCompose({ type: "note", to: ["@T" + task.n], task: "T" + task.n, zone: task.zone })),
    live && mayPause(task) && does(task.state === "held" || task.paused ? "task.free" : "task.hold", id, task.state === "held" || task.paused ? on : { ...on, preview: id }),
    live && isOne(task) && decides && task.priority > 0 && ["waiting", "ready", "held"].includes(task.state) && does("task.set", { ...id, line: ["priority: " + (task.priority - 1)] }, on),
    live && isOne(task) && leads(task.zone) && ["ready", "doing", "verify"].includes(task.state) && does(task.state === "verify" ? "task.test" : "task.give", ({ to }) => ({ ...id, to: "@" + to }), { ...on, preview: task.owner ? { ...id, to: "@" + task.owner } : undefined, needs: [{ name: "to", kind: "agent", must: true, zh: task.state === "verify" ? "由谁测试" : "交给谁", zone: task.zone, not: [task.owner, task.verifier] }], follows: (task.state === "doing" || task.verifier) && "Whoever works on it now is asked to pass on the progress and to leave the files." }),
    live && ["verify", "held"].includes(task.state) && does("task.accept", id, on),
    task.type === "request" && !isOver(task) && !task.spec?.plan && may("plan.load", task.zone) && deed("list", "Load a task book", () => pickBook(task)),
    !isOver(task) && decides && does("task.drop", { ...id, defer: true }, { ...on, preview: { ...id, why: "preview", defer: true } }),
    isOver(task) && isWork(task) && does("task.reopen", id, on)
  ];
}
/** A plan that somebody has written himself. The hub reads it first: what is wrong with it, or what would begin, stands there before anything is loaded. */
async function loadBook(task, file) {
  const book = { name: file.name, text: await file.text() }, request = "T" + task.n, found = await askLong("plan.check", { book, request }), { facts, errors = [], advice = [] } = found;
  if (!facts || errors.length) return await sure({ title: t("“{name}” can't be loaded yet", { name: file.name }), facts: (errors.length ? errors.map(refusal) : [found.say ?? t("no answer")]).slice(0, 8), yes: t("Choose another file") }) && pickBook(task);
  return press("plan.load", { book, request }, { ...of(task), facts: [listing([some(facts.tasks, "task"), some(facts.steps, "step"), t("at most {n} at the same time", { n: count(facts.atOnce) })]), ...advice.slice(0, 5).map(refusal)] });
}
function pickBook(task) {
  const field = Object.assign(document.createElement("input"), { type: "file", accept: ".md,.markdown,.txt" });
  field.onchange = () => { if (field.files[0]) void loadBook(task, field.files[0]); };
  field.click();
}
/** One more condition to a task that is planned or under way; its author hears of it before the next step. */
export const oneMore = (task) => !isOver(task) && isWork(task) && may("condition.add", task.zone) && moreLine({ place: "condition/" + task.id, ref: "task/" + task.id, name: titleOf(task), hint: "One more thing that has to hold before it is done", label: "Add it", verb: "condition.add", args: (condition) => ({ ...no(task), condition }) });
