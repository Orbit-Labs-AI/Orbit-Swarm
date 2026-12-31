import { may, mayAct } from "./act.js";
import { deed } from "./deed.js";
import { DEEDS, does, press, WHY } from "./deeds.js";
import { haltDeed } from "./halts.js";
import { zoneName } from "./parts.js";
import { learn, t } from "./say.js";
import { state } from "./store.js";
import { some } from "./words.js";

learn({
  "Open a zone": "开设分区", "Opening the zone": "正在开设分区", "The zone is open": "分区已开设", "Its name": "名称", "Short name": "短名", "Small Latin letters and digits; agents address the zone by it": "小写字母和数字，Agent 用它来称呼这个分区", "What it is responsible for": "负责什么", "Lies in": "属于", "nothing larger": "不属于其他分区",
  "Only those who are named know that it exists": "只有被点名的人知道它存在", "Change it": "修改", Save: "保存", "Changing the zone": "正在修改分区", "“{name}” is changed": "已修改“{name}”", Coordinator: "协调员", "Close it": "关闭", "Closing the zone": "正在关闭分区", "Closed “{name}”": "已关闭“{name}”",
  "Nothing new comes into it. Its messages, files and finished tasks can still be read.": "不再接收新的内容，已有的消息、资料和完成的任务仍可阅读。", "{tasks} will be dropped": "{tasks}会被取消", "{agents} will end": "{agents}会结束", "{zones} below it will close as well": "下级的{zones}也会关闭",
});
DEEDS["zone.open"] = { sign: "plus", name: "Open a zone", yes: "Open a zone", doing: "Opening the zone", done: "The zone is open", tells: true };
DEEDS["zone.set"] = { sign: "tune", name: "Change it", yes: "Save", doing: "Changing the zone", done: "“{name}” is changed", tells: true };
DEEDS["zone.close"] = { sign: "end", name: "Close it", yes: "Close it", doing: "Closing the zone", done: "Closed “{name}”", tells: true, sure: "Nothing new comes into it. Its messages, files and finished tasks can still be read.", needs: [{ ...WHY, about: undefined }] };

const TITLE = () => ({ name: "title", title: t("Its name"), kind: "text", max: 60, must: true }), GOAL = () => ({ name: "goal", title: t("What it is responsible for"), kind: "text", max: 300 });
/** A new zone: what it is called, what for, and in which other one it lies. Whoever may not open one at the top begins in a zone in which he works. */
export function openZone() {
  const all = [...state.zones.values()].filter((one) => one.state !== "closed" && may("zone.open", one.id)), atTop = may("member.grant", "*") || may("zone.close", "*");
  if (!mayAct() || !(atTop || all.length)) return null;
  const needs = [TITLE(), { name: "short", title: t("Short name"), kind: "text", max: 30, must: true, about: "Small Latin letters and digits; agents address the zone by it" }, GOAL(),
    all.length > 0 && { name: "under", title: t("Lies in"), kind: "one", choices: [...(atTop ? [""] : []), ...all.map(({ id }) => id)], names: Object.fromEntries([["", t("nothing larger")], ...all.map(({ id }) => [id, zoneName(id)])]), starts: atTop ? "" : all[0].id }, atTop && { name: "isolated", title: "", kind: "flag", about: "Only those who are named know that it exists" }].filter(Boolean);
  return deed("plus", "Open a zone", () => void press("zone.open", ({ short, under, ...given }) => ({ ...given, id: (under ? under + "." : "") + short }), { ref: "zones", title: t("Open a zone"), needs }));
}
/** What whoever leads a zone does with it. Closing says what goes with it: unfinished tasks, agents, and the zones that lie in it. */
export function zoneDeeds(zone, { chief, agents = 0, parts = 0 } = {}) {
  const on = { zone: zone.id, ref: "zone/" + zone.id, name: zoneName(zone.id) }, open = zone.all?.open ?? 0;
  return [
    does("zone.set", { id: zone.id }, { ...on, needs: [{ ...TITLE(), value: zone.title }, { ...GOAL(), value: zone.goal }, { name: "chief", title: t("Coordinator"), kind: "agent", zone: zone.id, not: [chief] }] }),
    haltDeed(zone.id),
    does("zone.close", { id: zone.id, ...((open || parts) && { anyway: true }) }, { ...on, facts: [open > 0 && t("{tasks} will be dropped", { tasks: some(open, "task") }), agents > 0 && t("{agents} will end", { agents: some(agents, "agent") }), parts > 0 && t("{zones} below it will close as well", { zones: some(parts, "zone") })].filter(Boolean) })
  ].filter(Boolean);
}
