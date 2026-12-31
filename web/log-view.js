import "./log-words.js";
import { h } from "./dom.js";
import { sign } from "./icons.js";
import { blank, empty, endless, hrefOf, stretch, time, zoneName } from "./parts.js";
import { actionOf, filled, gist, plain, routine, sentence, valuesOf } from "./plain.js";
import { refine } from "./route.js";
import { learn, t, translated } from "./say.js";
import { find, lookup, nameOf, titleOf } from "./tell.js";
import { mention, wordsOf } from "./said.js";
import { CLASS, failureOf, signFor, STAND } from "./trouble-page.js";
import { ofHub } from "./hub-words.js";
import { present, slice, use } from "./store.js";
import { ago, clock, count, day, exact, listing, some, span, when } from "./words.js";

learn({
  Unassigned: "无人接手", "holds {what}": "挡住{what}", "{state}, {who}": "{state} · {who}", "open {span}": "已持续 {span}",
  "# agent": "{n}个Agent",
});

const waiting = answer => empty(answer.error || answer.data === null ? "Details unavailable" : "Loading.");
const linked = event => event.target.closest("a, button") || getSelection()?.toString();

/** Strip a redundant leading class prefix inside the Troubles list so each row leads with what actually broke. */
function briefFailure(r) {
  const main = failureOf(r);
  const stripped = main.replace(/^(?:检查未通过|更改未能合入|模型服务没有响应|网络连接中断|智能体停滞|工作意外中断|机器资源不足|模型拒绝执行|额度即将或已经用尽|调度服务发生故障|存储数据异常|访问安全异常|A check did not hold|A check failed|Could not land|Provider error)\s*[:：]\s*/i, "");
  return stripped || main;
}
/** A trouble in one line: what failed, what it holds up or where, who handles it, and since when. */
function issue(r) {
  const main = briefFailure(r), task = lookup(r.task), title = task && titleOf(task), helper = lookup(r.helper), fixer = helper?.owner || r.helperOwner;
  const held = listing([r.holds?.tasks > 0 && some(r.holds.tasks, "task"), r.holds?.agents > 0 && some(r.holds.agents, "agent")]);
  const holdsText = held ? t("holds {what}", { what: held }) : title && !main.includes(title) ? title : r.zone && zoneName(r.zone);
  const isUnowned = !fixer && !r.helper && r.state === "open";
  const standText = isUnowned ? t("Unassigned") : fixer && r.state === "helped" ? t("{state}, {who}", { state: STAND[r.state], who: fixer }) : STAND[r.state];
  const standTip = listing([fixer && (helper?.started ? t("{name} since {when}", { name: fixer, when: when(helper.started, present()) }) : fixer), plain(ofHub(r.next), find)]);
  const since = r.state === "solved" ? time(r.first) : time(r.first, (at) => (present() - at >= 60_000 ? t("open {span}", { span: span(present() - at) }) : ago(at, present())));
  return h("a", { key: r.id, class: "row issue " + r.state + (isUnowned ? " unowned" : ""), href: hrefOf("trouble/" + r.id) }, signFor(r),
    h("span", { class: "title marked" }, h("span", { class: "words" }, main), r.count > 1 ? h("em", { class: "mark" }, "×" + count(r.count)) : null),
    h("span", { class: "soft where", tip: r.zone && holdsText !== zoneName(r.zone) ? zoneName(r.zone) : undefined }, holdsText),
    h("span", { class: "stand", tip: standTip || undefined }, standText), since);
}

export function troubles(params) {
  const all = params.state === "all";
  return endless("troubles", "troubles", { ...slice(), state: all ? "all" : "open", class: params.class }, {
    row: issue, cursor: r => r.id, nothing: all ? "No trouble recorded." : "No open trouble.",
    wrap: (rows, source) => { const [open, solved] = [r => r.state !== "solved", r => r.state === "solved"].map(fits => rows.filter((_, i) => fits(source[i]))); return [...open, ...solved]; }
  });
}

/**
 * What the log is about, for people: an area gathers the kinds of events that belong together, by the first word of their names, and says what one line of it is marked with.
 * What stands in none of them is the server's own.
 */
export const AREAS = {
  task: { name: "Tasks", line: "Task", of: "task plan edge dispatch point request" }, team: { name: "Team", line: "Team", of: "session post kit zone" }, message: { name: "Messages", line: "Message", of: "message advice decision guard origin" },
  notice: { name: "Notices", line: "Notice", of: "notice standing halt" }, context: { name: "Library", line: "File", of: "context artifact skill type" }, run: { name: "Tests", line: "Test", of: "run check proof judge" },
  repo: { name: "Repository", line: "Repository", of: "repo pull issue review landing" }, resource: { name: "Resources", line: "Resource", of: "resource machine limit lease share prefer" },
  trouble: { name: "Troubles", line: "Trouble", of: "trouble" }, hub: { name: "Server", line: "Server", of: "hub backup store log extension telemetry stats price alert translation setting board" },
};
const areas = new Map(Object.entries(AREAS).flatMap(([id, { of }]) => of.split(" ").map((first) => [first, id])));
export const areaOf = (kind) => areas.get(kind.split(".")[0]) ?? "hub";
export const LEVELS = { 0: "All events", 1: "Notices and above", 2: "Warnings and errors", 3: "Errors" };

/** One fact as a sentence, with the thing that it is about and whoever did it as links, and what didn't fit into the line. */
/** The sentences are the page's own, their values are of the work: these come in the language of the reader as soon as they are translated. */
const say = (text, values) => values ? t(text, values) : translated(text);
function telling(row) {
  if (row.held) return [t("Held back")];
  const { message } = row, words = message && wordsOf({ ...message, id: row.ref.slice(8) });
  if (words) return [h("span", { class: "told" }, h("a", { class: "about", href: hrefOf(message.from in OFFICE ? row.ref : "session/" + message.from) }, nameOf(message.from)), " ", mention(message, 2), " ", typeof words === "string" ? words.replace(/…$/, "") : words)];
  const { by } = row, data = row.data ?? {}, [kind, id] = (data.about ?? (data.request ? "task/" + data.request : row.ref))?.split("/") ?? [], thing = kind === "task" && lookup(id), about = (ref, name) => h("a", { class: "about", href: hrefOf(ref) }, name);
  const values = data.say && valuesOf(data, say), title = values && (thing ? titleOf(thing) : plain(values.title, find));
  if (values?.what) values.what = gist(values.what, { find, room: 150 })[0].replace(/[.。]$/, "");
  const template = values && filled(data.say, values);
  if (template) {
    if (values.title) values.title = ["task", "artifact", "trouble", "message", "run"].includes(kind) && title ? about(kind + "/" + id, title) : title;
    if (values.no) values.no = about("message/" + values.no, values.no);
    if (values.where) values.where = t(values.where);
    if (typeof values.at === "number") values.at = when(values.at, present());
    if (values.who && by && !["hub", "engine", "user", "checks"].includes(by)) values.who = about("session/" + (kind === "session" ? id : by), values.who);
    return [t(template, values)];
  }
  const [lead, rest] = status(row) ? [""] : gist(sentence(row, say, find) === t(actionOf(row.kind)) ? "" : row.text, { find, room: 190 }), own = sentence(row, say, find), archived = own && lead && !plain(row.text, find).startsWith(own.slice(0, 24));
  if (archived || !lead) return [thing && !own.includes(titleOf(thing)) ? [h("a", { class: "about", href: hrefOf(row.ref) }, titleOf(thing)), " ", t(actionOf(row.kind))] : own, archived ? row.text : undefined];
  return [[by && !["hub", "engine"].includes(by) && [h("a", { class: "about", href: hrefOf("session/" + by) }, by), " "], thing && [h("a", { class: "about", href: hrefOf(row.ref) }, titleOf(thing)), " "], lead], rest || undefined];
}
/** Who writes without being a session of his own. */
const OFFICE = { hub: 1, engine: 1, user: 1, checks: 1 };
const status = row => !row.text || (row.kind.startsWith("repo.") && /^[\w./-]+$/.test(row.text));

/** Where a row stands in the log: its number, and for a member of the swarm a mark that only the hub can read. */
const placeOf = row => row.seq ?? row.pos;
function eventLine(row, selected) {
  const own = placeOf(row), open = selected === String(own), tone = row.level >= 3 ? "bad" : row.level === 2 ? "warn" : "", name = tone && row.class ? CLASS[row.class] : t(AREAS[areaOf(row.kind)].line), no = /^message\/(\d+)$/.exec(row.ref ?? "")?.[1];
  const [lead, rest] = telling(row), longer = !no && Boolean(row.more || rest), turn = () => refine({ event: open ? undefined : own });
  return h("div", { key: "line " + own, class: `log-line ${tone}${longer ? " longer" : ""}`, onclick: longer ? event => !linked(event) && turn() : null },
    h("time", { tip: exact(row.at) }, clock(row.at)), h(longer ? "button" : "span", { class: "log-kind", ...(longer && { type: "button", "aria-expanded": String(open), tip: t("The whole text"), onclick: turn }) }, tone && sign(tone), no ? h("a", { href: hrefOf(row.ref) }, name + " #" + no) : name), h("p", null, lead), h("small", { class: "log-zone" }, row.zone && zoneName(row.zone)),
    open && longer ? whole(row, rest) : null);
}
/** What was recorded, in full and in its place. */
function whole(row, rest) {
  const answer = row.more && use("event", "event", { seq: placeOf(row) });
  if (answer && !answer.data) return h("div", { class: "log-whole", key: "whole" }, waiting(answer));
  const words = answer?.data?.detail ?? rest;
  return h("div", { class: "log-whole", key: "whole" }, words ? h("pre", { class: "wrapped" }, words) : t("No details recorded"));
}

const ROUTINE = { "session.working": "turn", "session.starting": "session opened", "session.opened": "session opened", "session.closed": "session closed", "session.gone": "session closed", "task.added": "task added", "task.ready": "task ready", "task.doing": "task begun", "task.verify": "task handed in", "task.landing": "task joining",
  "task.done": "task finished", "zone.opened": "zone opened", "zone.closed": "zone closed",
  "guard.held": "check of a message", "guard.joined": "check of a message", "guard.requested": "check of a message", "message.closed": "conversation ended", "advice.question": "open question", "kit.changed": "new set-up", "proof.asked": "judgement", "check.judged": "judgement",
  "repo.place": "workspace", "session.asleep": "agent asleep", "session.back": "agent back", "machine.cleaned": "clean-up", "hub.backup": "clean-up", "backup.made": "clean-up", "store.checked": "clean-up", "stats.closed": "clean-up", "telemetry.sent": "clean-up", "limit.sample": "measurement", "limit.observed": "measurement", "resource.here": "measurement" };
const PLURAL = { "check of a message": "checks of messages", "open question": "open questions", "new set-up": "new set-ups" };
/** What only tidied up or measured is told to nobody who didn't ask for just that. */
const TIDY = ["clean-up", "measurement"], silence = 600_000;
/** The facts of the log one below the other. What goes on all the time stands counted in one quiet line at the head of its hour, and opens there; a long silence and a new day are said. */
function logLines(rows, data, isAll) {
  const output = [];
  let today = day(present()), hour;
  data.forEach((e, i) => {
    const gap = data[i - 1]?.at - e.at, from = new Date(e.at).setMinutes(0, 0, 0);
    if (day(e.at) !== today) { today = day(e.at); output.push(stretch(today)); }
    if (gap >= silence) output.push(h("p", { class: "silence", key: "gap " + placeOf(e) }, t("No recorded events for {duration}", { duration: span(gap) })));
    if (hour?.from !== from) output.push(hour = { from, counts: new Map(), rows: [] });
    const name = routine(e) && ROUTINE[e.kind];
    if (!routine(e)) output.push(rows[i]); else if (!isAll || !TIDY.includes(name)) { hour.rows.push(rows[i]); if (name) hour.counts.set(name, (hour.counts.get(name) ?? 0) + 1); }
  });
  return output.map(one => !one?.counts ? one : one.counts.size > 0 && h("details", { key: "hour " + one.from, class: "fold routine" }, h("summary", null, h("time", null, clock(one.from) + "–" + clock(one.from + 3_600_000)),
    h("span", null, listing([...one.counts].sort((a, b) => b[1] - a[1]).map(([name, n]) => some(n, name, PLURAL[name] ?? (name.includes(" ") ? name.replace(" ", "s ") : name + "s")))))), h("div", { class: "fold-body" }, one.rows)));
}

export function log({ area, level = "0", event }) {
  return endless("log", "log", { ...slice(), kind: AREAS[area]?.of.replaceAll(" ", ","), level }, { row: e => eventLine(e, event), cursor: placeOf, from: e => ({ page: placeOf(e) }), wrap: (rows, data) => logLines(rows, data, !area), nothing: area || Number(level) || slice().zone ? "Nothing of this kind happened." : blank("Nothing has happened yet", "Whatever the swarm does from now on is written down here, one line for each fact.") });
}
