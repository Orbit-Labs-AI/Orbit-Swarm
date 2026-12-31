import { h } from "./dom.js";
import { sign } from "./icons.js";
import { amounts, partChoice, within, zoneChoice } from "./parted.js";
import { blank, byDay, empty, endless, group, hrefOf, lack, pick, time, zoneName } from "./parts.js";
import { plain } from "./plain.js";
import { learn, t, translated } from "./say.js";
import { find, fold, lookup, RUN, runOf, testCounts, titleOf } from "./tell.js";
import { slice, state, use } from "./store.js";
import { count, listing, machineName, some, span } from "./words.js";

learn({
  "No test run yet": "暂无测试运行", "Agents run them while they work, testers before they judge. Each run comes here with its result and its output.": "Agent 工作中运行，测试员评审前运行，结果和输出都会归入此处。",
  "No repository yet": "暂无代码库", "A repository belongs to a zone. Connect one in the terminal: swarm repo set core --path .": "代码库属于分区。在终端接入：swarm repo set core --path .", "Joined the main line": "合入主线", "Joining the main line": "正在合入", "Pull requests": "合并请求", Issues: "Issue", "Its checks pass": "检查通过", "Its checks fail": "检查未通过",
  "The main line": "主线", "Two checks in a row failed": "连续两次检查未通过", "Two failed checks on the same tip": "连续两次检查未通过", "Remote publication refused": "GitHub 拒绝了推送", "Exact candidate protection required": "不符合 GitHub 上的保护规则", "It and its copy on GitHub have gone different ways": "与 GitHub 上的副本已分叉", "Nothing joins for now: {why}": "暂停合入：{why}", "Nothing joins for now": "暂停合入", "it waits for another task that did not join": "所依赖的任务未能合入", "the checks could not run": "检查无法运行", "GitHub refused it": "GitHub 拒绝了推送", "the rules on GitHub don't allow it": "不符合 GitHub 上的保护规则", "{n} more that are over": "另有 {n} 个已结束", "Nothing is open.": "没有未结束的。", "On the main line": "已在主线", "{n} ahead": "领先 {n}", "{n} behind": "落后 {n}", "{n} not saved": "{n} 处未提交", "clashes with the main line": "与主线冲突", "clashes with the main line in {files}": "与主线冲突：{files}", Change: "改动", "{n} waiting to join": "{n} 批等待合入",
  Merged: "已合并", Draft: "草稿", Open: "未解决", "{n} checks fail": "{n} 项检查未通过", "approved by {n}": "{n} 人批准", "{n} want changes": "{n} 人要求修改", "Its checks are under way": "检查进行中", "Sent back": "退回", "Did not join": "未能合入", "{who}, outside": "外部，{who}",
});

/** One run of a command: which check, of what, how it ended and how long it took, and where when there are several machines. */
function runRow(r) {
  const { task, check, isTrial } = runOf(r), of = isTrial ? t("a trial of the check itself") : task && titleOf(task), name = check ? [check, of && !check.includes(of) && h("small", { class: "soft" }, of)] : of || r.command || t("Test");
  return h("a", { key: r.id, class: "row test", href: hrefOf("run/" + r.id) }, sign(["broken", "over", "lost"].includes(r.state) ? "bad" : ["waiting", "preparing"].includes(r.state) ? "waiting" : ["stopped", "unknown"].includes(r.state) ? "idle" : r.state), h("span", { class: "title" }, name),
    h("span", { class: "soft counts" }, testCounts(r) || t(RUN[r.state] ?? "Test")), h("span", { class: "soft took" }, r.seconds != null ? span(1000 * r.seconds) : ""), h("span", { class: "soft where" }, state.machines.size < 2 ? "" : r.machine === "pair" ? t("All machines") : machineName(r.machine)), time(r.at));
}
/** What was run to find out whether something holds. */
export const runs = ({ state: chosen }) => endless("runs", "runs", { ...slice(), state: chosen }, { row: runRow, cursor: (r) => r.id, wrap: byDay((r) => r.at), nothing: blank("No test run yet", "Agents run them while they work, testers before they judge. Each run comes here with its result and its output.") });
export function runsCuts({ state: chosen }) {
  const all = amounts("runs");
  return [partChoice("Result", within(all), "kind", chosen, pick("state"), (one) => t(RUN[one] ?? one)), zoneChoice(all)];
}

const raised = (text) => text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase()), fileOf = (path) => path.split("/").at(-1);
/** How a main line stands: its sign, what is said about it, and what the hub writes down as the reason. */
const TRUNK = { green: ["done", "Its checks pass"], red: ["bad", "Its checks fail"], diverged: ["bad", "It and its copy on GitHub have gone different ways"], held: ["held", "Nothing joins for now"] }, TOLD = { "Two failed checks on the same tip": "Two checks in a row failed" };
function trunkRow(r) {
  const [mark, says] = TRUNK[r.trunk_state] ?? TRUNK.green, why = r.trunk_why, isOwn = r.trunk_state === "held" && why; // a person has held it, in words of his own
  return h("div", { class: "row branch trunk", key: "trunk" }, sign(mark), h("span", { class: "title" }, t("The main line"), h("small", { class: "soft" }, " " + (r.base ?? ""))), h("span", { class: "state " + ({ bad: "bad", held: "warn" }[mark] ?? "soft") }, isOwn ? t("Nothing joins for now: {why}", { why }) : t(TOLD[why] ?? says)), r.updated ? time(r.updated) : null);
}
/** A branch by the work that it carries: who is on it, how far it is from the main line, and whether it clashes with it. */
function branchRow(b) {
  const task = lookup(b.task), title = task ? titleOf(task) : plain(b.name.split("/").at(-1).replaceAll("-", " "), find) || t("Change"), [first, ...more] = b.conflict ?? [];
  return h(task ? "a" : "div", { key: b.name, class: "row branch", href: task ? hrefOf("task/" + task.id) : null }, sign(b.conflict ? "bad" : task?.state ?? (b.ahead ? "idle" : "done")), h("span", { class: "title" }, raised(title)), h("span", { class: "soft who" }, task?.owner ?? ""),
    h("span", { class: "state " + (b.conflict ? "bad" : "soft"), tip: more.length ? b.conflict.join("\n") : undefined }, b.conflict ? first ? t("clashes with the main line in {files}", { files: listing([fileOf(first), more.length && "+" + count(more.length)]) }) : t("clashes with the main line") : listing([b.ahead > 0 ? t("{n} ahead", { n: count(b.ahead) }) : t("On the main line"), b.behind > 0 && t("{n} behind", { n: count(b.behind) })])), time(b.updated));
}
const LANDING = { landed: ["done", "Joined the main line"], failed: ["bad", "Did not join"], split: ["warn", "Sent back"], superseded: ["idle", "Sent back"] };
/** Why a batch did not join, in the words of the page for those of the hub (modules/repo/land.mjs). */
const REASONS = { conflict: "clashes with the main line", dependency: "it waits for another task that did not join", gate_blocked: "the checks could not run", "Remote publication refused": "GitHub refused it", "Exact candidate protection required": "the rules on GitHub don't allow it" };
/** What was joined together, or is just being: by its tasks, the one that failed first, and how long the checks took. */
function landingRow(l) {
  const [mark, how] = LANDING[l.state] ?? ["verify", "Joining the main line"], [first, ...more] = (l.tasks ?? []).toSorted((a, b) => (b === l.culprit) - (a === l.culprit)).map(lookup).filter(Boolean);
  return h(first ? "a" : "div", { key: l.id, class: "row landed", href: first ? hrefOf("task/" + first.id) : null }, sign(mark), h("span", { class: "title", tip: more.length ? more.map(titleOf).join("\n") : undefined }, first ? titleOf(first) : t(how), more.length ? h("small", { class: "soft" }, " +" + more.length) : null), h("span", { class: "soft where" }, l.repo ? zoneName(l.repo.split("/")[0]) : ""),
    h("span", { class: "state " + (mark === "bad" ? "bad" : "soft") }, listing([mark !== "done" && first && t(how), mark === "bad" && REASONS[l.why] && t(REASONS[l.why]), l.elapsed > 0 && span(l.elapsed)])), time(l.at));
}
const outside = (one, mark, words, ...facts) => { const isWeb = /^https?:\/\//.test(one.url); return h(isWeb ? "a" : "div", { key: one.id, class: "row pull", href: isWeb ? one.url : null, target: isWeb ? "_blank" : null, rel: isWeb ? "noreferrer" : null }, sign(mark), h("span", { class: "title" }, words, h("small", { class: "soft" }, " #" + (one.number ?? one.id))), facts, time(one.at)); };
export function pullRow(p) {
  const { ci, failed = 0 } = p.checks ?? {}, isOpen = isPending(p), mark = { merged: "done", closed: "closed", draft: "idle" }[p.state] ?? (failed ? "bad" : p.refused ? "warn" : "verify");
  const says = isOpen ? [failed > 0 ? t("{n} checks fail", { n: count(failed) }) : p.state === "draft" ? t("Draft") : t(ci ? "Its checks pass" : "Its checks are under way"), p.refused > 0 && t("{n} want changes", { n: count(p.refused) }), p.approved > 0 && t("approved by {n}", { n: count(p.approved) })] : [t(p.state === "merged" ? "Merged" : "Closed")];
  return outside(p, mark, raised(plain(p.title ?? "", find)) || t(p.held ? "Held back" : "Pull requests"), h("span", { class: "soft where" }, p.zone && zoneName(p.zone)), h("span", { class: "state " + (isOpen && failed ? "bad" : isOpen && p.refused ? "warn" : "soft") }, listing(says)));
}
const isPending = (one) => ["open", "draft"].includes(one.state);
const issueRow = (i) => outside(i, isPending(i) ? "ready" : "done", raised(translated(i.title) ?? "") || t("Held back"), h("span", { class: "soft where" }, i.zone && zoneName(i.zone)), h("span", { class: "soft state" }, i.author ? t("{who}, outside", { who: i.author }) : ""));
/** What still waits stands there; what is over, one touch away. */
function waiting(title, rows = [], row) {
  const [open, over] = [true, false].map((is) => rows.filter((one) => isPending(one) === is)), list = (some) => h("div", { class: "list" }, some.map(row));
  return rows.length > 0 && h("section", { key: title }, group(title, open.length ? count(open.length) : null), open.length ? list(open) : empty("Nothing is open."), over.length > 0 && fold(t("{n} more that are over", { n: count(over.length) }), list(over), { key: "over " + title, cls: "rest" }));
}

/** The repositories of the zones: whether each main line is sound, what lies beside it, what waits outside, and what joined last. */
export function repositories() {
  const own = slice(), { data: repos, ...wrong } = use("repos", "repos", { zone: own.zone }, { every: 20_000 }), { data: pulls } = use("pulls", "pulls", own, { every: 20_000 }), { data: issues } = use("issues", "issues", own, { every: 20_000 });
  if (!repos) return lack(wrong, "repos");
  if (!repos.length && !pulls?.length && !issues?.length) return blank("No repository yet", "A repository belongs to a zone. Connect one in the terminal: swarm repo set core --path .");
  return [
    repos.map((r) => { const branches = (r.branches ?? []).filter((b) => ["open", "handed", "landing"].includes(b.state)).sort((a, b) => Boolean(b.conflict) - Boolean(a.conflict)); return h("section", { key: r.id }, group(r.remote ?? zoneName(r.zone), listing([some(branches.length, "branch", "branches"), r.count > 0 && t("{n} waiting to join", { n: count(r.count) })])), h("div", { class: "list" }, trunkRow(r), branches.map(branchRow))); }),
    waiting("Pull requests", pulls, pullRow), waiting("Issues", issues, issueRow),
    h("section", { key: "landings" }, group("Joined the main line"), endless("landings", "landings", own, { row: landingRow, cursor: (l) => l.id, from: (l) => ({ page: l.id }), nothing: "Nothing here." })),
  ];
}
