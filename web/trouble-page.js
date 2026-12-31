import { steps } from "./axis.js";
import { DEEDS, does, WHY } from "./deeds.js";
import { h } from "./dom.js";
import { ofHub } from "./hub-words.js";
import "./log-words.js";
import { family, sign } from "./icons.js";
import { zoneName } from "./parts.js";
import { gist, plain } from "./plain.js";
import { language, learn, spoken, t } from "./say.js";
import { present, state } from "./store.js";
import { stretch } from "./hours.js";
import { actor, columns, find, fold, go, href, lookup, nameOf, prose, sums, testCounts, titleOf, whoIs } from "./tell.js";
import { track } from "./track.js";
import { exact, listing, machineName, ROLE, some as someOf, span, TASK, when } from "./words.js";

learn({
  Allowance: "额度", Network: "网络", Test: "测试", Open: "未解决", "Waiting for you": "等你处理", Solved: "已解决", "Looking for the cause": "排查", "Tried again": "重试", "Being repaired": "修复", "Waited for you": "等你处理",
  "Solved after": "解决用时", "Open for": "已持续", Seen: "出现", Repair: "修复任务", "How often the same thing happened": "同样的问题出现的次数", "How often the hub tried it again by itself": "调度服务自动重试的次数",
  "What was done": "处理过程", "What it holds up": "受影响的工作", "What was recorded": "原始记录", "It returned": "再次出现", "Last seen": "最近一次", "Behind another": "随另一故障处理", Watched: "观察中", Expected: "已公告", "Set aside": "已搁置",
  "Waited for another": "等另一故障", "Shortly before": "发生前不久", "Such a thing before": "以往同类故障", "{agents} and {tasks} stand still": "{agents}和{tasks}停着", "Answer it": "去答复", "The trouble behind it": "查看根源",
  "By itself": "自行恢复", "After trying again": "重试后恢复", "After a repair": "修复后恢复", "By a person": "由人处理", "A false alarm": "误报",
  "Try it again": "重试", "Trying again": "正在重试", "“{name}” is being tried again": "正在重试“{name}”", "Set it aside": "搁置", "Setting it aside": "正在搁置", "Set “{name}” aside": "已搁置“{name}”", "It was a false alarm": "是误报", "Nobody goes on with it. It stays in the record and opens again by itself when it happens twice as often or gets worse.": "不再继续处理，记录会保留。如果次数翻倍或情况恶化，会自动重新打开。",
  "Add what you know": "补充线索", "What do you know about “{name}”?": "关于“{name}”，你知道什么？", "Whoever repairs it reads this.": "负责修复的人会看到。", "What you know": "线索", "Added to “{name}”": "已添加到“{name}”", "Sending…": "正在发送…",
  "Report a trouble": "登记故障", Reporting: "正在登记", "The trouble is reported": "故障已登记", "What doesn't work": "哪里出了问题", "Kind of trouble": "故障类别", Zone: "分区", "Everything else has to wait for it": "其他工作都要等它",
});
const REASON = { ...WHY, about: undefined };
DEEDS["trouble.retry"] = { sign: "rounds", name: "Try it again", doing: "Trying again", done: "“{name}” is being tried again", tells: true };
DEEDS["trouble.note"] = { sign: "messages", name: "Add what you know", wish: "What do you know about “{name}”?", doing: "Sending…", done: "Added to “{name}”", tells: true, needs: [{ name: "text", kind: "text", max: 2000, must: true, get title() { return t("What you know"); }, about: "Whoever repairs it reads this." }] };
DEEDS["trouble.close"] = { sign: "end", name: "Set it aside", doing: "Setting it aside", done: "Set “{name}” aside", needs: [REASON, { name: "false", title: "", kind: "flag", about: "It was a false alarm" }], sure: "Nobody goes on with it. It stays in the record and opens again by itself when it happens twice as often or gets worse." };

export const CLASS = spoken({ provider: "Provider", allowance: "Allowance", refusal: "Refusal", crash: "Crash", hang: "No progress", network: "Network", test: "Test", repository: "Repository", machine: "Machine", hub: "Hub" });
export const STAND = spoken({ open: "Open", retrying: "Retrying", helped: "Repair assigned", human: "Waiting for you", behind: "Behind another", watched: "Watched", quiet: "Expected", left: "Set aside", solved: "Solved" });
/** Red is only what waits for a person; what the swarm is at by itself is a warning, and what nobody goes on with is over. */
export const signFor = ({ state }) => sign({ human: "bad", solved: "done", left: "closed", quiet: "closed" }[state] ?? "warn");
const HOW = { itself: "By itself", retry: "After trying again", repair: "After a repair", person: "By a person", false: "A false alarm" };
const times = n => language() === "zh" ? n + " 次" : String(n);
DEEDS["trouble.add"] = { sign: "plus", name: "Report a trouble", doing: "Reporting", done: "The trouble is reported", tells: true };
/** For what the swarm can't notice by itself. */
export const reports = () => does("trouble.add", {}, { zone: state.zone, needs: [{ name: "what", kind: "text", max: 500, must: true, title: t("What doesn't work") }, { name: "class", kind: "one", choices: Object.keys(CLASS), names: CLASS, starts: "hub", title: t("Kind of trouble") },
  state.zones.size > 1 && { name: "zone", kind: "one", choices: ["", ...state.zones.keys()], names: Object.fromEntries(["", ...state.zones.keys()].map(id => [id, zoneName(id)])), starts: state.zone ?? "", title: t("Zone") }, { name: "urgent", title: "", kind: "flag", about: "Everything else has to wait for it" }].filter(Boolean) });
/** What one can do about it: have it tried again, tell what one knows, or set it aside. */
function troubleDeeds(r) {
  const on = { ref: "trouble/" + r.id, name: failureOf(r), zone: r.zone }, id = { id: r.id };
  return r.state === "solved" ? undefined : [does("trouble.retry", id, on), does("trouble.note", id, on), r.state !== "left" && does("trouble.close", id, on)];
}

/** What failed, in as few words as say it: the check with its numbers, otherwise what was reported. */
export function failureOf(r) {
  const counts = testCounts(r), check = plain(r.check, find), task = state.tasks.get(r.task), what = (language() === "zh" && r.zh) || ofHub(r.title);
  if (counts) return listing([check || (task && titleOf(task)), counts]);
  const said = gist(ofHub(r.what), { find, room: 140 })[0], held = /“(.+)”/.exec(r.effect)?.[1];
  return check || (said && !/[“”]/.test(said) ? said.replace(/\.$/, "") : plain(r.session && held && what.endsWith(r.session) ? what.slice(0, -r.session.length) + held : what, find)) || t("Held back");
}

const PIECE = { open: ["Looking for the cause", "test"], retrying: ["Tried again", "work"], helped: ["Being repaired", "work"], human: ["Waited for you", "hold"], behind: ["Waited for another", "hold"], watched: ["Watched", "test"] };
/** What was going on about it from step to step, each as long as it lasted; what follows on the same is one piece. */
function course(r) {
  const all = r.steps ?? [], pieces = [];
  all.forEach((s, i) => {
    const [name, tone] = PIECE[s.state] ?? [], end = all[i + 1]?.at ?? r.solved ?? present(), last = pieces.at(-1);
    if (!name || end <= s.at) return;
    if (last?.stage === name) last.end = end; else pieces.push({ stage: name, tone, at: s.at, end });
  });
  return pieces.map(p => ({ ...p, ms: p.end - p.at, name: t(p.stage), says: span(p.end - p.at), told: listing([t(p.stage), stretch(p.at, p.end), span(p.end - p.at)]) }));
}

/** What the hub says about this trouble, without its name: that stands above already. */
function bare(text, r) {
  const said = plain(ofHub(text), find), own = [r.title, r.zh, ofHub(r.title)].filter(Boolean).map(one => plain(one, find));
  return said.replace(language() === "zh" ? /[为将把对]?“([^”]+)”的?/g : /“([^”]+)”/g, (all, name) => own.some(one => one.endsWith(name) || name.endsWith(one)) ? language() === "zh" ? "" : "it" : all).replace(/^\p{Ll}/u, letter => letter.toUpperCase());
}
/** What helped, where anybody has said it. */
const remedyOf = ({ remedy }) => remedy && !/^Recovered\.?$/.test(remedy) ? plain(ofHub(remedy), find) : "";
/** What was done about it, one row for each step. That it was noticed says the first one. */
function doneAbout(r, helper) {
  const rows = [{ key: "first", at: r.first, knot: sign("bad"), name: CLASS[r.class], tone: "bad", told: prose(ofHub(r.what), { room: 260 }) }], met = new Set([plain(ofHub(r.what), find)]);
  (r.steps ?? []).forEach((s, i) => {
    const isHub = !s.by || ["hub", "engine"].includes(s.by), said = bare(s.text, r);
    if (!said || met.has(said) || (s.state === "open" && i === 0) || s.state === "solved") return;
    met.add(said);
    rows.push({ key: "step-" + i, at: s.at, knot: isHub ? sign(s.state === "open" ? "warn" : "idle") : family(whoIs(s.by)?.model) ?? h("span", { class: "point" }), who: isHub ? undefined : nameOf(s.by),
      href: isHub ? undefined : href("session/" + s.by), name: t(s.state === "open" ? "It returned" : PIECE[s.state]?.[0] ?? STAND.left), tone: s.state === "open" ? "warn" : "", told: prose(said) });
  });
  const how = r.solved && t(HOW[r.how] ?? "Solved"), remedy = remedyOf(r);
  if (how) rows.push({ key: "solved", at: r.solved, knot: sign("done"), name: how, tone: "good", told: remedy ? prose(remedy) : "" });
  if (helper && !(r.steps ?? []).some(s => s.state === "helped" && s.text)) rows.push({ key: "repair", at: helper.started ?? helper.at, knot: family(whoIs(helper.owner)?.model) ?? sign(helper.state), href: href("task/" + helper.id), who: helper.owner && nameOf(helper.owner), name: t("Being repaired"), told: go("task/" + helper.id, titleOf(helper), "said") });
  return rows.sort((a, b) => a.at - b.at || (b.key === "first") - (a.key === "first")).map((row, i, all) => row.name === all[i - 1]?.name ? { ...row, name: "" } : row);
}

export function troublePage(r) {
  const helper = lookup(r.helper), task = lookup(r.task), end = r.solved ?? present(), solved = r.state === "solved", pieces = course(r), title = failureOf(r), { agents = 0, tasks: halted = 0 } = r.holds ?? {};
  const detail = (r.steps ?? []).findLast(s => s.detail)?.detail, next = !solved && plain(ofHub(r.state === "left" ? r.why : r.next), find), lanes = Object.values(PIECE).map(([name]) => name).filter((name, i, all) => all.indexOf(name) === i && pieces.some(p => p.stage === name));
  const who = ["user", "hub"].includes(r.session) ? undefined : r.session; // whoever only reports it isn't held up by it
  const further = r.state === "human" && r.notice ? h("a", { class: "ref", href: location.search + "#/notices?item=" + r.notice.replace(/^N/, "") }, t("Answer it")) : r.state === "behind" && r.behind ? go("trouble/" + r.behind, t("The trouble behind it")) : null;
  const one = (key, knot, content, more) => h("li", { key }, h("span", { class: "actor" }, knot, content, more && h("small", null, more)));
  return {
    facts: [signFor(r), listing([STAND[r.state], CLASS[r.class], r.zone && zoneName(r.zone)])], title, tools: troubleDeeds(r),
    body: [
      next || further ? h("p", { class: "standing", key: "next" }, next && h("span", null, next), further) : null,
      sums([[solved ? "Solved after" : "Open for", span(end - r.first), undefined, "clock"], r.count > 1 && ["Seen", times(r.count), t("How often the same thing happened"), "review"], r.tries > 0 && ["Tried again", times(r.tries), t("How often the hub tried it again by itself"), "rounds"],
        helper && ["Repair", TASK[helper.state], undefined, "tasks"], r.last !== r.first && ["Last seen", when(r.last, present()), exact(r.last), "steps"], state.machines.size > 1 && ["Machine", machineName(r.machine), undefined, "operations"]]),
      pieces.length > 1 && track({ id: "trouble/" + r.id, isMain: false, lanes, pieces: pieces.map((p, i) => ({ ...p, key: "piece " + i, kind: "work", lane: lanes.indexOf(p.stage), tone: { hold: "warn", test: "test" }[p.tone] ?? "ai" })), end: solved || r.state === "left" ? signFor(r) : undefined }),
      columns("trouble/" + r.id, [
        ["What was done", steps(doneAbout(r, helper)), 9, undefined, 0, "steps"],
        ["What it holds up", (task || who) && h("ul", { class: "crew names-only" }, task && one("task", sign(task.state), go("task/" + task.id, titleOf(task))), who && one("who", null, actor(who), ROLE[whoIs(who)?.role])), 3, agents + halted > 2 ? t("{agents} and {tasks} stand still", { agents: someOf(agents, "agent"), tasks: someOf(halted, "task") }) : undefined, 1, "after"],
        ["Shortly before", r.changed?.length > 0 && steps(r.changed.map((e, i) => ({ key: "before-" + i, at: e.at, knot: sign("idle"), name: "", told: plain(ofHub(e.say), find) }))), r.changed?.length, undefined, 1, "clock"],
        ["Such a thing before", r.like?.length > 0 && h("ul", { class: "crew names-only" }, r.like.map(({ id, solved: at, how, remedy }) => one(id, sign("done"), go("trouble/" + id, remedyOf({ remedy }) || t(HOW[how] ?? "Solved")), when(at, present())))), r.like?.length, undefined, 1, "rounds"]
      ]),
      detail ? fold(h("b", null, t("What was recorded")), h("pre", { class: "wrapped" }, detail), { key: "record", cls: "rest" }) : null
    ]
  };
}
