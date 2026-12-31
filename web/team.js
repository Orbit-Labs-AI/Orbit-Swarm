import { may } from "./act.js";
import { h } from "./dom.js";
import { family, icon, MODELS } from "./icons.js";
import { signed } from "./legend.js";
import { amounts, clusterChoice, partChoice, sum, within, zoneChoice } from "./parted.js";
import { actor, fold } from "./tell.js";
import { asOf, blank, empty, endless, isResting, lack, opening, pick, postsOf, select, sessionRow, titled, zoneName } from "./parts.js";
import { isPhone, room } from "./pane.js";
import { cutTo } from "./route.js";
import { besideRights, came, inviteWindow, isManager, isMember, members, people, personHead } from "./members.js";
import { nameOf, rightCell, rightMenu } from "./right-cell.js";
import { progress } from "./scale.js";
import { learn, t } from "./say.js";
import { isPast, isUnder, now, slice, state, taskAt, use } from "./store.js";
import { BUSY } from "./work.js";
import { openZone, zoneDeeds } from "./zone-acts.js";
import { count, ROLE, some } from "./words.js";

learn({
  Team: "团队", Role: "角色", "Team of {zone}": "{zone}的团队", Agents: "Agent", Who: "范围", Present: "当前会话", "Present and past": "全部会话", Model: "模型", "All models": "全部模型", "Nobody is at work": "暂无当前会话", "No session yet": "暂无会话", "{agents} in {zones}": "{agents}在{zones}工作", "{n} at rest": "{n} 个空闲", "{n} have done their work and wait for more": "另有 {n} 个已完成手上的任务，等待新任务", "Nobody is at it just now": "目前没有人在工作", "{agents} worked in {zones}": "{agents}曾在{zones}工作",
  "Sessions open by themselves as soon as a task is ready. Those that have ended stand under Present and past.": "任务就绪后会话自动开启；已结束的会话位于“全部会话”。", "Sessions open by themselves as soon as a task is ready.": "任务就绪后自动开启会话。",
  Unfinished: "未完成", "Zones and rights": "分区与权限", "Members and devices": "成员与设备", "How far": "进度", "Open its tasks": "查看它的任务", "Only those who are named know that it exists": "只有被点名的人知道它存在", "the lead": "主管", "A zone without a coordinator is looked after by the lead": "没有协调员的分区由主管照看", "No zone yet": "暂无分区", "The lead opens zones as soon as there is work for them.": "有了工作，主管会开设分区。", "# agent": "{n}个Agent", "# member": "{n}位成员", "{members} and guests": "{members}和访客", Everywhere: "所有分区", "All members with their rights": "全部成员和权限", "Seeing, speaking, working, leading and managing each hold what comes before. A right in a zone holds in the zones below it, except in isolated ones.": "查看、发言、工作、主持、管理依次包含前一级。给上级分区的权限对下级也有效，隔离的分区除外。", "What somebody may do here holds in all zones, except in isolated ones": "在这里给的权限对所有分区有效，隔离的分区除外",
  "A zone is a team of agents and the area it is responsible for. What lies further in is a part of the zone above it.": "分区是一组 Agent 和他们负责的一块工作。缩进的分区属于它上面的那一个。",
});

const modelName = (key) => MODELS[key]?.name ?? key, modelOf = (id) => Object.keys(MODELS).find((key) => key === id || MODELS[key].id === id) ?? id;
/** The models that have worked here, whoever is gone among them: those that the record has a use of. A list offers what is there, not what the program knows. */
function modelsUsed() {
  const { data } = use("models that worked", "figures", { names: "tokens", by: "model", ...slice(), since: state.range?.from, until: state.range?.to ?? now(), step: "day" }, { every: 60_000 });
  return [...new Set((data?.split?.keys ?? []).filter((key) => key !== "other").map(modelOf))];
}
/** Whether a task is part of a cluster: a request or a module with all that lies below it, or one kind of work. */
const serves = (id, of) => { if (of.startsWith("kind:")) return taskAt(id)?.type === of.slice(5); for (let one = taskAt(id); one; one = taskAt(one.parent)) if (one.id === of || one.parent === of) return true; return false; };
/** Everybody who works here now. Whoever has done what he was given stands folded away below the others, so that one sees who is at it. */
function atWork({ of, role, model }) {
  const isPlaced = !slice().zone, found = state.sessions.values().filter((s) => !s.ended && (!role || s.role === role) && (!model || s.model === model) && (!of || serves(s.task, of))).toArray().sort((a, b) => b.since - a.since || (a.name < b.name ? 1 : -1));
  const [busy, resting] = [false, true].map((is) => found.filter((s) => isResting(s) === is)), list = (rows) => h("div", { class: "list", flows: true }, rows.map((s) => sessionRow(s, { isPlaced })));
  if (!found.length) return blank("Nobody is at work", "Sessions open by themselves as soon as a task is ready. Those that have ended stand under Present and past.");
  return h("div", { key: "at work" }, busy.length ? list(busy) : empty("Nobody is at it just now"), resting.length > 0 && fold(t("{n} have done their work and wait for more", { n: count(resting.length) }), list(resting), { key: "resting", cls: "rest" }));
}
/** Everybody who works here or did, with his conversation. */
function agents({ of, role = "", model = "", who = isPast() ? "all" : "open" }) {
  const isPresent = who === "open", all = amounts("sessions", isPresent ? "open" : undefined, { cluster: of }), models = isPresent ? [...new Set(state.sessions.values().filter((s) => !s.ended && s.model).map((s) => s.model))] : modelsUsed(), offered = [...new Set([...models, model])].filter(Boolean);
  return { cuts: [partChoice("Role", within(all), "kind", role, pick("role"), (k) => ROLE[k]), offered.length > 1 || model ? select("Model", { "": { name: "All models", shown: t("All {n}", { n: count(offered.length) }) }, ...Object.fromEntries(offered.map((key) => [key, modelName(key)]).sort(([, a], [, b]) => a.localeCompare(b))) }, model, pick("model")) : null, isPast() ? null : select("Who", { open: "Present", all: "Present and past" }, who, pick("who")), clusterChoice(of), zoneChoice(all)],
    list: isPresent ? atWork({ of, role, model }) : endless("sessions", "sessions", { ...slice(), cluster: of, role, model }, { row: (s) => sessionRow(s.ended ? s : state.sessions.get(s.name) ?? s, { isPlaced: !slice().zone }), cursor: (s) => s.since + "|" + s.name,
      nothing: blank("No session yet", "Sessions open by themselves as soon as a task is ready.") }) };
}

/** How many people stand beside the zones at most, and how wide a column of rights and those before them are. Whoever has no room there stands with all others in the third view. */
const COLUMNS = 5, NARROW = 900, OWN = 116, ACTS = 148, BEFORE = { true: 380, false: 480 };
const SHOWN = 8, depthOf = ({ id }) => id.split(".").length - 1;
/** Who holds which post now: an agent can work in several zones, in each with a role of its own, and stands in each of them. */
const holding = () => state.sessions.values().filter((s) => !s.ended).flatMap((s) => postsOf(s).map((post) => ({ ...s, ...post }))).toArray();
/** The zones as the tree that they are: who coordinates each, who works there now, and how far it is with all that lies below it. Of a closed chapter: how many agents it had and what became of its work. */
function zones(rows, all) {
  const isNow = !isPast(), wide = room(), isNarrow = wide < NARROW, some_ = isNow && all.length > 1 ? all.filter((person) => !(isNarrow && person.isMe && person.id === "user")) : [], shown = isPhone() ? some_ : some_.slice(0, Math.max(1, Math.min(COLUMNS, Math.floor((wide - BEFORE[isNarrow] - ACTS) / OWN)))), more = some_.length - shown.length, hasAgents = !isNarrow || isPhone() || !shown.length, there = Map.groupBy(isNow ? holding() : [], (s) => s.zone ?? ""), busy = amounts("tasks").filter((one) => BUSY.includes(one.state));
  const row = (zone) => {
    const { open = 0, done = 0, agents: all = 0 } = zone.all ?? {}, own = there.get(zone.id) ?? [], coord = own.find((s) => s.role === "coord"), working = own.filter((s) => s !== coord);
    return h("tr", { key: zone.id }, h("th", { scope: "row", style: `--deep: ${depthOf(zone)}` }, h("a", { href: cutTo({ zone: zone.id }, "tasks"), tip: t("Open its tasks") }, zoneName(zone.id)), asOf(zone.id), zone.isolated ? h("span", { tip: t("Only those who are named know that it exists") }, icon("lock")) : null, zone.goal ? h("small", null, titled({ title: zone.goal })) : null),
      isNow && h("td", { "data-of": t("Coordinator") }, coord ? actor(coord.name, { isMarked: false }) : h("span", { class: "soft", tip: t("A zone without a coordinator is looked after by the lead") }, t("the lead"))),
      hasAgents && h("td", { "data-of": t("Agents") }, isNow ? h("span", { class: "shapes" }, working.slice(0, SHOWN).map((s) => h("span", { key: s.name }, family(s.model))), working.length > SHOWN ? h("small", null, "+" + (working.length - SHOWN)) : null) : h("b", null, count(all))),
      h("td", { class: "n", "data-of": t("Unfinished") }, open ? h("b", null, count(open)) : h("span", { class: "soft" }, "0")), shown.length ? shown.map((person) => h("td", { key: "right " + person.id, "data-of": nameOf(person) }, rightCell(person, zone.id))).concat(more ? h("td", { key: "more" }) : []) : h("td", null, h("span", { class: "far-it-is", ...signed("bar/progress") }, progress(done, sum(busy.filter((one) => isUnder(one.zone, zone.id))), open + done, 112), h("small", null, count(done) + " / " + count(open + done)))), acts && h("td", { key: "acts", class: "act" }, h("div", { class: "deeds" }, zoneDeeds(zone, { chief: coord?.name, agents: isNow ? workingIn(zone.id) : 0, parts: rows.filter(({ id }) => id !== zone.id && isUnder(id, zone.id)).length }))));
  }, acts = isNow && rows.some(({ id }) => may("zone.set", id) || may("zone.close", id)), workingIn = (id) => [...there].reduce((n, [zone, own]) => n + (isUnder(zone, id) ? own.length : 0), 0);
  /** A right that holds everywhere has a line of its own as soon as somebody beside the owner has one; otherwise there is nothing to see there. */
  const everywhere = shown.some((person) => person.id !== "user" && person.grants.some(({ zone }) => zone === "*")) && h("tr", { key: "*" }, h("th", { scope: "row", colspan: hasAgents ? 4 : 3 }, h("span", { tip: t("What somebody may do here holds in all zones, except in isolated ones") }, t("Everywhere"))), shown.map((person) => h("td", { key: "right " + person.id, "data-of": nameOf(person) }, rightCell(person, "*"))));
  return h("div", { class: "wide-table zones stacked", key: "zones" }, h("table", null, h("thead", null, h("tr", null, ["Zone", isNow && "Coordinator", hasAgents && "Agents", "Unfinished", !shown.length && "How far"].filter(Boolean).map((name) => h("th", { key: name, scope: "col" }, t(name))), shown.map((person) => h("th", { key: "of " + person.id, scope: "col" }, personHead(person))), more ? h("th", { key: "more", scope: "col" }, h("button", { type: "button", class: "person-head", tip: t("All members with their rights"), onclick: () => pick("show")("members") }, "+" + more)) : null, acts ? h("th", { key: "acts" }) : null)), h("tbody", null, everywhere, rows.toSorted((a, b) => (a.id < b.id ? -1 : 1)).map(row))),
    h("p", { class: "soft" }, t(shown.length ? "Seeing, speaking, working, leading and managing each hold what comes before. A right in a zone holds in the zones below it, except in isolated ones." : "A zone is a team of agents and the area it is responsible for. What lies further in is a part of the zone above it.")), shown.length ? rightMenu() : null);
}

/** Who works here and who is responsible for what; of a closed chapter who did and was. */
export function team({ show = "agents", ...params }) {
  const isNow = !isPast(), { data, ...wrong } = use("zones of the team", "zones", slice()), rows = (data ?? []).filter((zone) => !isNow || zone.state !== "closed"), all = isNow ? people() : [], isAgents = !["zones", "members"].includes(show), isShared = all.length > 1, members_ = all.filter(({ id }) => id !== "guest").length, there = within(amounts("sessions", isNow ? "open" : undefined)), n = sum(there), resting = isNow ? state.sessions.values().filter(isResting).toArray().length : 0, { list, cuts } = isAgents ? agents(params) : {};
  return [
    opening(state.zone ? t("Team of {zone}", { zone: zoneName(state.zone) }) : "Team", [n > 0 && t(isNow ? "{agents} in {zones}" : "{agents} worked in {zones}", { agents: some(n - resting, "agent"), zones: some(new Set(there.map((one) => one.zone).filter(Boolean)).size, "zone") }), resting > 0 && t("{n} at rest", { n: count(resting) }), isShared && (members_ < all.length ? t("{members} and guests", { members: some(members_, "member") }) : some(members_, "member"))],
      { views: ["Team", { agents: { name: "Agents", note: count(n - resting) }, zones: { name: isShared ? "Zones and rights" : "Zones", note: data ? count(rows.length) : undefined }, ...((isShared || (isNow && (isManager() || isMember()))) && { members: { name: "Members and devices", note: count(all.length) } }) }, isAgents ? "agents" : show, pick("show")], side: show === "zones" && isNow ? openZone() : null, cuts }),
    isAgents ? list : show === "members" ? all.length > 0 && members(all) : !data ? lack(wrong, "zones of the team") : rows.length ? zones(rows, all) : blank("No zone yet", "The lead opens zones as soon as there is work for them."),
    isShared || show === "members" ? !isAgents && besideRights(all) : null, show === "members" ? came(all) : null, inviteWindow(),
  ];
}
