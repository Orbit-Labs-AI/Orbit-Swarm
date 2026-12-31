import { leads, may, mayAct } from "./act.js";
import { callOf } from "./form.js";
import { DEEDS, does, press, WHY } from "./deeds.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { taskName, zoneName } from "./parts.js";
import { learn, t, translated } from "./say.js";
import { ask, changed, isPast, onPatch, scope, state } from "./store.js";
import { nameOf } from "./tell.js";
import { count, listing, machineName, some, when } from "./words.js";

learn({
  "Stop everything": "全部停止", Stopping: "正在停止", "Everything stands still": "已全部停止", "{what} stands still": "{what}已停止", "Everything is being stopped": "正在全部停止", "{what} is being stopped": "正在停止{what}", "{machine}: not reached": "{machine}：联系不上", "Going on": "正在继续", "Let it go on": "恢复", "Freeze the step under way as well": "同时冻结正在执行的步骤",
  "Nobody begins anything new, running steps end or freeze, and nothing lands. You can still read, answer and change plans. Lifting it lets everybody go on where he stopped.": "不再开始新的工作，正在执行的步骤会结束或冻结，也不再合入。期间仍可阅读、答复和修改计划；恢复后，所有 Agent 从停下的地方继续。",
  "since {when}, by {who}": "{when}起，由{who}发起", "{machine}: {n} at work, {frozen} frozen": "{machine}：{n} 个收尾中，{frozen} 个已冻结", "{n} at work, {frozen} frozen": "{n} 个收尾中，{frozen} 个已冻结", "{machine} stands still": "{machine}已停止", "{machine}: not reached, {agents} may still be at work": "{machine}：联系不上，可能仍有{agents}在工作", "until {when}": "{when}自动恢复",
  "Stop {zone}": "停止{zone}", "Stop “{name}”": "停止“{name}”", "Stop it": "停止", "“{name}” stands still": "“{name}”已停止", "“{name}” goes on": "“{name}”已继续",
  "Nobody in this zone or below it begins anything new, running steps end or freeze, and nothing of it lands. All other zones go on. Lifting it lets everybody go on where he stopped.": "这个分区和它的下级不再开始新的工作，正在执行的步骤会结束或冻结，成果也不再合入；其他分区照常工作。恢复后从停下的地方继续。",
});
DEEDS.halt = { sign: "pause", name: "Stop everything", doing: "Stopping", done: "Everything stands still", yes: "Stop everything", needs: [{ ...WHY, must: false, about: undefined }, { name: "now", title: "", kind: "flag", starts: true, about: "Freeze the step under way as well" }],
  sure: "Nobody begins anything new, running steps end or freeze, and nothing lands. You can still read, answer and change plans. Lifting it lets everybody go on where he stopped." };

DEEDS["halt.zone"] = { ...DEEDS.halt, verb: "halt", name: "Stop it", yes: "Stop it", wish: "Stop “{name}”", done: "“{name}” stands still", sure: "Nobody in this zone or below it begins anything new, running steps end or freeze, and nothing of it lands. All other zones go on. Lifting it lets everybody go on where he stopped." };
DEEDS["halt.off"] = { verb: "halt", sign: "play", name: "Let it go on", doing: "Going on", done: "“{name}” goes on" };

/**
 * What the button on every page stops: the zone that one looks at, or else everything. The whole is for whoever answers for it, a zone for whoever leads it; it takes two presses, and a reason only if he has the time.
 * A task and an agent have a button of their own, beside their names.
 */
const mayHalt = (zone) => mayAct() && may("halt", zone) && leads(zone, "halt");
const aim = () => { const { zone } = scope(); return zone && mayHalt(zone) ? zone : mayHalt("*") ? "*" : undefined; };
export const mayStop = () => aim() !== undefined;
export const stopName = () => (aim() === "*" ? t("Stop everything") : t("Stop {zone}", { zone: zoneName(aim()) }));
export const stopAll = () => press("halt", {}, { ref: "halt/*", preview: { what: "*" } });
export const stop = () => (aim() === "*" ? stopAll() : press("halt.zone", { what: aim() }, { ref: "halt/zone/" + aim(), name: zoneName(aim()), preview: { what: aim() } }));
/** The same beside the name of a zone: it stops, or goes on where it stands still. */
export function haltDeed(zone) {
  const halt = known?.find((one) => one.scope === "zone/" + zone), on = { zone, ref: "halt/zone/" + zone, name: zoneName(zone) };
  return mayHalt(zone) && (halt ? does("halt.off", { off: true, id: halt.id }, on) : does("halt.zone", { what: zone }, { ...on, preview: { what: zone } }));
}
const what = (scope) => { const [kind, id] = scope.split("/"); return scope === "*" ? undefined : kind === "zone" ? zoneName(id) : kind === "task" ? taskName(id) : callOf("@" + id).slice(1); };
/** What each machine says of a halt. One that hasn't answered counts as at work, and says how many agents that may be. */
export function machinesOf({ reached = {}, unconfirmed = [] }) {
  const lost = new Map(unconfirmed.map((one) => [one.machine, one])), name = machineName, all = Object.entries(reached), left = (id) => lost.get(id).agents;
  if (all.length === 1 && all[0][1]) { const [[, { working, frozen }]] = all; return working > 0 || frozen > 0 ? [t("{n} at work, {frozen} frozen", { n: count(working), frozen: count(frozen) })] : []; } // whoever has one machine hears nothing of machines
  return all.map(([id, one]) => one ? (one.working > 0 || one.frozen > 0 ? t("{machine}: {n} at work, {frozen} frozen", { machine: name(id), n: count(one.working), frozen: count(one.frozen) }) : t("{machine} stands still", { machine: name(id) })) : lost.has(id) ? t(left(id) ? "{machine}: not reached, {agents} may still be at work" : "{machine}: not reached", { machine: name(id), agents: some(left(id), "agent") }) : undefined).filter(Boolean);
}
/** Nobody says that all stands still before every machine has. */
export function titleOf({ scope, reached = {} }) {
  const isUnderWay = Object.values(reached).some((one) => !one), own = what(scope);
  return own ? t(isUnderWay ? "{what} is being stopped" : "{what} stands still", { what: own }) : t(isUnderWay ? "Everything is being stopped" : "Everything stands still");
}
const row = (halt) => {
  const isAll = halt.scope === "*";
  return h("div", { key: halt.id, class: "halt" }, icon("pause"), h("p", null, h("b", null, titleOf(halt)), h("span", null, listing([translated(halt.why), t("since {when}, by {who}", { when: when(halt.at), who: nameOf(halt.by) }), halt.until && t("until {when}", { when: when(halt.until) })])), h("span", null, listing(machinesOf(halt)))),
    does("halt", { off: true, id: halt.id }, { zone: isAll ? "*" : halt.scope.split("/")[1], word: true, label: "Let it go on", busy: "Going on", ref: "halt/" + halt.id, needs: [], follows: null }));
};
/** What stands still is asked for once, and again when the hub says that something was stopped, has confirmed it or goes on, also while an answer is on its way: that one may be older. */
const REST = 1000;
let known, isAsking = false, isOld = true, seen = 0, timer = 0;
async function look() {
  isAsking = true;
  isOld = false;
  seen = state.seq;
  try { const data = await ask("halts", {}, { fresh: true }); known = data.rows ?? data; } catch (error) { known ??= []; console.error("halts", error); }
  isAsking = false;
  changed();
}
onPatch(({ events }) => { if (events.some(({ kind }) => kind.startsWith("halt."))) isOld = true; });
/** Over every page as long as something large stands still, so that nobody wonders why nothing moves. Halts of single tasks and agents stand on their own pages. */
export function haltBand() {
  if (isPast() || !mayAct()) return null;
  if (isOld && !isAsking) void look();
  else if (known?.length && seen !== state.seq) timer ||= setTimeout(() => { timer = 0; isOld = true; changed(); }, REST); // while something stands still little happens, and each change may be the one that lets it go on
  const list = (known ?? []).filter((one) => one.scope === "*" || one.scope.startsWith("zone/"));
  return list.length ? h("div", { class: "halts", key: "halts", role: "status" }, list.map(row)) : null;
}
