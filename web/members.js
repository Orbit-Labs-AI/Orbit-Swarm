import { act, may } from "./act.js";
import { DEEDS, does } from "./deeds.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { group, select, zoneName } from "./parts.js";
import { bars, nameOf, placeName } from "./right-cell.js";
import { allows, NAMES, RIGHTS, rightIn } from "./rights.js";
import { learn, t } from "./say.js";
import { choose } from "./route.js";
import { changed, isGuest, present, scope, state, use, zoneAt } from "./store.js";
import { ago, count, day, exact, listing, span, when } from "./words.js";

learn({
  "Devices of {who}": "{who}的设备", "Your devices": "你的设备", "No device yet.": "还没有设备。", "{who} joins with the code of an invitation.": "{who} 凭邀请中的代码加入。", "Runs agents": "可运行 Agent", Browser: "浏览器", Program: "程序", "Waits to be let in": "等待许可", "valid until {when}": "有效至{when}", "used {ago}": "{ago}使用过",
  Removing: "正在移除", "Removed {name}": "已移除{name}", "It is out at once, and only a new invitation lets it in again.": "它会立即断开，要再进来需要新的邀请。", "If you are looking at this page with it, the page closes.": "如果你正用它看这个页面，页面会随之关闭。",
  Remove: "移除", "Remove {who}": "移除{who}", "All devices of {who} are out at once, and the rights and open invitations go with them. Messages and finished work stay.": "{who}的所有设备立即断开，权限和未用的邀请一并失效；消息和完成的工作保留。",
  Withdraw: "撤回", "Withdraw the invitation for {who}?": "撤回给{who}的邀请？", "Nobody can come in with its code any more.": "邀请中的代码随即失效。",
  "Who wants to come in": "等人进来", "{who} wants to join with {device}": "{who}要用 {device} 加入", "Ask {who} for the six digits on the screen of that device.": "请向{who}核对那台设备屏幕上的六位数。", "{who} adds {device}": "{who}添加设备 {device}", "Whoever adds a device of his own lets it in himself, on a machine of his: {command}": "自己的设备由本人在自己的电脑上核对放行：{command}", "Six digits": "六位数", "Let in": "允许", "Letting in": "正在允许", "{name} is in": "{name}已加入", "These are not the digits on that screen. After three wrong tries the device has to be invited again.": "与那台设备上的数字不符；输错三次后要重新邀请。",
  "Invitation for {who}": "给{who}的邀请", "{rights}; not used yet, {left} left": "{rights}；还没有用过，剩 {left}", "Nobody waits.": "没有人在等。", "a new device": "新设备",
  "Your rights": "你的权限", "Ask for more": "申请权限", Asking: "正在申请", "Asked for more rights: {name}": "已申请{name}的权限", "Ask for more rights in {zone}": "申请{zone}的权限", "Whoever manages the zone decides. The answer comes to For you.": "由分区的管理者决定，答复会出现在“待你处理”。",
  "Choose a zone": "选择分区", "Choose the zone that the invitation is for.": "请先选择邀请对方进入的分区。", "Every zone, also those that open later. Only isolated ones stay hidden.": "所有分区，包括以后开设的；只有隔离的分区看不到。",
  Invite: "邀请", Inviting: "正在邀请", "Invited {name}": "已邀请{name}", "Invite somebody": "邀请成员", "Add a device": "添加设备", Name: "名字", "Small Latin letters and digits, as others will address them": "小写字母和数字，别人用它来称呼此人", "May do": "权限", "The invitation holds for": "邀请有效期", "1 day": "1天", "2 days": "2天", "7 days": "7天", "Reason, which {who} reads": "原因，{who}会看到",
  "The first device waits until you have compared six digits": "首台设备要等你核对六位数后才能进入", "Run this on the new device. It is shown only here and only once.": "在新设备上运行这条命令；它只在这里显示一次。", Copy: "复制", Copied: "已复制", Finish: "完成", "{who} is invited": "已邀请{who}", "The new device may come in": "新设备可以加入了",
  "Nobody can come in yet, because the entrance of this server is closed. Open it first, in the terminal: {command}": "服务器的公网入口还没有打开，现在谁也进不来。先在终端打开它：{command}",
  Devices: "设备", "on {n} devices": "{n} 台设备", "on 1 device": "1 台设备", "no device": "没有设备", "Not shown": "未显示", "View as {who}": "以{who}视角预览",
});
Object.assign(DEEDS, {
  "member.request": { name: "Ask for more", doing: "Asking", done: "Asked for more rights: {name}", tells: true, sure: "Whoever manages the zone decides. The answer comes to For you." },
  "member.cut": { name: "Remove", doing: "Removing", done: "Removed {name}", sure: "It is out at once, and only a new invitation lets it in again." },
  "member.allow": { sign: "tick", name: "Let in", doing: "Letting in", done: "{name} is in" },
  "member.invite": { sign: "plus", name: "Invite", doing: "Inviting", done: "Invited {name}" },
});

/** Where the reader gives rights: everywhere, or in the zones that he manages. Everybody else sees rights and doesn't invite. */
const managed = () => Object.entries(state.who?.rights ?? {}).filter(([, level]) => level >= 5).map(([zone]) => zone);
export const isManager = () => managed().length > 0 && may("member.grant", managed()[0]);
const isAdmin = () => isManager() && managed().includes("*");
/** Whoever works here by the leave of somebody else: he has devices and rights of his own to look at, however few people he sees. */
export const isMember = () => Boolean(state.who?.person) && state.who.person !== "user" && !isGuest();

/** Everybody whom the reader may see, he himself first, then by name, the guests last. The owner of the server may do everything and needs no grant for it. */
export function people() {
  const { data } = use("people", "people", {}), me = state.who?.person ?? (state.owner ? "user" : undefined), rows = data?.rows ?? [], now = present();
  const everything = () => [{ zone: "*", right: "admin" }, ...state.zones.values().filter((zone) => zone.isolated).map(({ id }) => ({ zone: id, right: "admin" }))];
  return [...(me && !rows.some((one) => one.id === me) ? [{ id: me, state: "open" }] : []), ...rows].filter((one) => one.state !== "cut")
    .map((one) => ({ ...one, grants: one.id === "user" ? everything() : Array.isArray(one.grants) ? one.grants.filter(({ until }) => !until || until > now) : null, isMe: one.id === me }))
    .sort((a, b) => b.isMe - a.isMe || (a.id === "guest") - (b.id === "guest") || nameOf(a).localeCompare(nameOf(b)));
}

let chosen;
/** The heads of the columns are the people: pressing one shows his devices below. */
export const personHead = (person) => h("button", { type: "button", class: "person-head", "aria-pressed": String(person.id === chosen), onclick: () => { chosen = chosen === person.id ? undefined : person.id; changed(); } }, nameOf(person));

const KIND = { node: "Runs agents", page: "Browser", program: "Program" }, SYSTEM = { darwin: "macOS", linux: "Linux", win32: "Windows" }, own = (id, person) => (id.startsWith(person + ".") ? id.slice(person.length + 1) : id);
/** Whoever is removed finds these words where the board stood. */
const reason = (who) => [{ name: "why", kind: "text", max: 200, title: t("Reason, which {who} reads", { who }) }];
function devices(person) {
  const { data } = use("person " + person.id, "person", { id: person.id }), list = data?.devices, rows = (list ?? []).filter((one) => one.state !== "cut"), who = nameOf(person);
  const facts = (one) => listing([t(one.state === "waits" ? "Waits to be let in" : KIND[one.kind] ?? one.kind), SYSTEM[one.system] ?? one.system, one.seen && t("used {ago}", { ago: ago(one.seen, present()) }), one.until && t("valid until {when}", { when: day(one.until) })]);
  return h("section", { key: "devices" }, group(person.isMe ? "Your devices" : t("Devices of {who}", { who }), rows.length ? count(rows.length) : null,
    person.isMe ? may("member.invite") && h("button", { type: "button", class: "button", onclick: () => openInvite(person) }, icon("plus"), h("span", null, t("Add a device")))
      : [isManager() && !state.who?.as ? h("button", { key: "preview", type: "button", class: "button", onclick: () => choose({ as: person.id }) }, h("span", null, t("View as {who}", { who }))) : null,
        person.id !== "guest" && isAdmin() ? does("member.cut", { who: person.id }, { word: true, ref: "person/" + person.id, name: who, label: t("Remove {who}", { who }), title: t("Remove {who}", { who }), follows: t("All devices of {who} are out at once, and the rights and open invitations go with them. Messages and finished work stay.", { who }), needs: reason(who) }) : null]),
    list == null ? h("p", { class: "soft", key: "hidden" }, t("Not shown"))
      : rows.length ? h("ul", { class: "member-rows" }, rows.map((one) => h("li", { key: one.id }, h("b", null, own(one.id, person.id)), h("small", null, facts(one)),
        person.isMe || isAdmin() ? does("member.cut", { who: one.id }, { word: true, ref: "device/" + one.id, name: own(one.id, person.id), facts: person.isMe ? [t("If you are looking at this page with it, the page closes.")] : undefined, needs: person.isMe ? undefined : reason(who) }) : null)))
      : h("p", { class: "soft" }, t("No device yet."), " ", person.isMe || person.id === "guest" ? null : t("{who} joins with the code of an invitation.", { who })));
}

const digits = new Map();
/** Who is invited and has not come yet, and which device waits until somebody has compared its six digits. */
function waiting(all) {
  const { data } = use("invites", "invites", {}), rows = data?.rows ?? [], known = new Map(all.map((one) => [one.id, nameOf(one)])), called = (one) => known.get(one.person) ?? one.person, says = (one) => (one.zones.length ? listing([one.zones.map(placeName).join(", "), t(NAMES[RIGHTS.indexOf(one.right)])]) : t("a new device"));
  async function letIn(event, { device, person }) {
    event.preventDefault();
    const one = digits.get(device), { reply } = await act("member.allow", { who: device, code: one.words }, { ref: "device/" + device, name: person, isTold: true });
    if (reply?.allowed === true || reply?.data?.allowed === true) digits.delete(device);
    else digits.set(device, { words: "", error: reply?.status === 200 ? t("These are not the digits on that screen. After three wrong tries the device has to be invited again.") : reply?.say });
    changed();
  }
  return h("section", { key: "waiting" }, group("Who wants to come in", rows.length ? count(rows.length) : null, h("button", { type: "button", class: "button", onclick: () => openInvite() }, icon("plus"), h("span", null, t("Invite")))),
    rows.length ? h("ul", { class: "member-rows" }, rows.map((one) => {
      const { words = "", error } = digits.get(one.device) ?? {};
      if (one.device && !one.zones.length) return h("li", { key: one.device }, h("b", null, t("{who} adds {device}", { who: called(one), device: own(one.device, one.person) })), h("small", null, t("Whoever adds a device of his own lets it in himself, on a machine of his: {command}", { command: h("code", null, "swarm member allow " + one.device + " CODE") })));
      return one.device ? h("li", { key: one.device }, h("b", null, t("{who} wants to join with {device}", { who: called(one), device: own(one.device, one.person) })), error ? h("small", { class: "error", role: "alert" }, error) : h("small", null, t("Ask {who} for the six digits on the screen of that device.", { who: called(one) })),
        h("form", { onsubmit: (event) => letIn(event, one) }, h("input", { type: "text", inputmode: "numeric", pattern: "[0-9]{6}", maxlength: 6, required: true, autocomplete: "off", "aria-label": t("Six digits"), placeholder: t("Six digits"), value: words, oninput: (event) => { digits.set(one.device, { words: event.target.value, error }); } }), h("button", { type: "submit", class: "button strong" }, t("Let in"))))
        : h("li", { key: one.person }, h("b", null, t("Invitation for {who}", { who: one.person })), h("small", null, t("{rights}; not used yet, {left} left", { rights: says(one), left: span(Math.max(0, one.until - present())) })),
          does("member.cut", { who: one.person }, { word: true, ref: "person/" + one.person, name: one.person, label: "Withdraw", title: t("Withdraw the invitation for {who}?", { who: one.person }), follows: t("Nobody can come in with its code any more."), yes: "Withdraw" }));
    })) : h("p", { class: "soft" }, t("Nobody waits.")));
}
/** What a member may do in each zone that he sees, and the way to ask for more: whoever manages the zone gets a question that he can answer with one press. */
function ownRights(me) {
  const rows = state.zones.values().filter((one) => one.state !== "closed").map(({ id }) => ({ id, level: rightIn(id, me.grants ?? [], zoneAt).level })).filter(({ level }) => level > 0).toArray();
  return h("section", { key: "own rights" }, group("Your rights", count(rows.length)), h("ul", { class: "member-rows" }, rows.map(({ id, level }) => { const zone = zoneName(id), more = RIGHTS.slice(level + 1); return h("li", { key: id }, h("b", null, zone), h("small", { class: "right-in" }, bars(level), listing([t(NAMES[level]), allows(level)])),
    more.length > 0 && does("member.request", { zone: id }, { word: true, zone: id, ref: "right/" + id, name: zone, title: t("Ask for more rights in {zone}", { zone }), needs: [{ name: "right", kind: "one", title: t("May do"), must: true, choices: more, names: Object.fromEntries(more.map((right) => [right, t(NAMES[RIGHTS.indexOf(right)])])), starts: more[0] }] })); })));
}
/** Below both tables: the devices of whoever is chosen, and beside them who wants to come in; for whoever invites nobody his own rights. */
export function besideRights(all) {
  const me = all.find(({ isMe }) => isMe), isOwn = isMember() && !isManager();
  return h("div", { class: "halves", key: "below" }, devices(all.find((one) => one.id === chosen) ?? (isOwn ? me : all.find((one) => !one.isMe && one.id !== "guest")) ?? all[0]), isManager() ? waiting(all) : isOwn && me ? ownRights(me) : null);
}

const CAME = { "member.invited": "{who} was invited by {by}", "member.waits": "{who} waits with {device}", "member.joined": "{who} came in with {device}", "member.cut": "{who} was cut off by {by}", "member.changed": "{by} changed what {who} may do in {zone}", "member.erased": "What was known of {who} was erased", "access.refused": "Somebody was refused" };
learn({ "Who came in when": "谁在什么时候进来", "{who} was invited by {by}": "{by}邀请了{who}", "{who} waits with {device}": "{who}用 {device} 等待许可", "{who} came in with {device}": "{who}用 {device} 加入", "{who} was cut off by {by}": "{by}移除了{who}", "{by} changed what {who} may do in {zone}": "{by}更改了{who}在{zone}的权限", "What was known of {who} was erased": "{who}的资料已清除", "Somebody was refused": "有一次访问被拒绝" });
/** Who was let in, changed or cut off, the newest first: only for whoever manages the whole swarm. */
export function came(all) {
  const { data } = isAdmin() ? use("who came in", "access", { limit: 60 }, { every: 15_000 }) : {}, rows = (data?.rows ?? []).filter((one) => CAME[one.kind]).slice(0, 12), known = new Map(all.map((one) => [one.id, nameOf(one)])), called = (id) => known.get(id) ?? id ?? t("The hub");
  return rows.length > 0 && h("section", { key: "came", class: "came" }, group("Who came in when"), h("ul", null, rows.map(({ at, kind, by, zone, data: { who, end, device = end } = {} }, i) => h("li", { key: at + kind + i }, h("time", { tip: exact(at) }, when(at, present())), h("span", null, t(CAME[kind], { who: called(who), by: called(by), zone: placeName(zone ?? "*"), device: device ? own(device, who) : t("a new device") }))))));
}

/** Everybody with what he may do and how he comes in. */
export const members = (all) => h("div", { class: "wide-table stacked", key: "members" }, h("table", null, h("thead", null, h("tr", null, ["Name", "May do", "Devices"].map((name) => h("th", { key: name, scope: "col" }, t(name))))), h("tbody", null, all.map((person) => {
  const grants = person.grants, by = Map.groupBy((grants ?? []).filter(({ zone }) => zone === "*" || person.id !== "user"), ({ right }) => right), n = person.deviceCount;
  return h("tr", { key: person.id, class: person.id === chosen ? "chosen" : null }, h("th", { scope: "row" }, personHead(person), person.id !== nameOf(person) && !person.isMe && person.id !== "guest" ? h("small", null, "@" + person.id) : null),
    h("td", null, grants == null ? h("span", { class: "soft" }, t("Not shown")) : by.size ? RIGHTS.toReversed().filter((right) => by.has(right)).map((right) => h("span", { key: right, class: "right-in" }, bars(RIGHTS.indexOf(right)), h("span", null, t(NAMES[RIGHTS.indexOf(right)])), h("small", null, listing(by.get(right).map(({ zone }) => placeName(zone)))))) : h("span", { class: "soft" }, t(NAMES[0]))),
    h("td", null, person.id === "guest" ? "" : n == null ? h("span", { class: "soft" }, t("Not shown")) : n ? t(n === 1 ? "on 1 device" : "on {n} devices", { n: count(n) }) : person.id === "user" ? t("This machine") : h("span", { class: "soft" }, t("no device"))));
}))));

/** Inviting somebody, or a device of one's own: a name, where, what may be done there, and for how long it holds. The code comes back once and stands nowhere else. */
const draft = { open: false }, managedZones = () => state.zones.values().filter((one) => one.state !== "closed" && may("member.grant", one.id)).map(({ id }) => id).toArray();
/** Nobody gets the whole swarm by not choosing: a zone is there beforehand only where one looks at it already, or where there is no other. */
function openInvite(self) {
  const zones = managedZones(), { zone } = scope();
  Object.assign(draft, { open: true, self: self?.id, name: self?.id ?? "", zone: zones.includes(zone) ? zone : zones.length === 1 ? zones[0] : "", right: "work", days: "2", confirm: true, code: undefined, error: undefined, busy: false, copied: false });
  changed();
  requestAnimationFrame(() => document.getElementById("invite")?.showModal());
}
const shut = () => { Object.assign(draft, { open: false, code: undefined }); changed(); };
async function send(event) {
  event.preventDefault();
  if (!draft.self && !draft.zone) { draft.error = t("Choose the zone that the invitation is for."); return changed(); }
  Object.assign(draft, { busy: true, error: undefined });
  changed();
  const { self, name, zone, right, days, confirm } = draft, { state: how, reply } = await act("member.invite", { name: name.trim(), ends: days + "d", confirm, ...(!self && { right, ...(zone === "*" ? { all: true } : { zone: [zone] }) }) }, { ref: "invite/" + name, name: self ? t("a new device") : name, isTold: true });
  const code = reply?.code ?? reply?.data?.code;
  Object.assign(draft, { busy: false, code, error: code ? undefined : reply?.say ?? how });
  changed();
}
export function inviteWindow() {
  const { open, self, name, zone, right, days, confirm, code, error, busy, copied } = draft, line = (label, field, more) => h("label", { class: "line" }, h("span", null, t(label)), field, more ? h("small", null, t(more)) : null), set = (key) => (value) => { draft[key] = value; changed(); };
  if (!open) return null;
  // Without an entrance there is no address that an invitation could lead to: that is said before somebody sends one
  const isShut = code ? !code.startsWith("swarm1-") : state.owner && use("health", "health").data?.public?.at === null, closed = isShut && h("p", { class: "note", role: "status" }, t("Nobody can come in yet, because the entrance of this server is closed. Open it first, in the terminal: {command}", { command: h("code", null, "swarm public on wss://swarm.example.org/line") }));
  const places = { ...(!zone && { "": "Choose a zone" }), ...Object.fromEntries(managedZones().map((id) => [id, { name: placeName(id) }])), ...(isAdmin() && { "*": { name: t("the whole swarm"), says: t("Every zone, also those that open later. Only isolated ones stay hidden.") } }) }, command = "swarm join " + code;
  return h("dialog", { id: "invite", key: "invite", class: "window", "aria-labelledby": "invite-title", onclose: shut, onclick: (event) => event.target.localName === "dialog" && event.target.close() }, code
    ? h("div", { class: "invited" }, h("h2", { id: "invite-title" }, self ? t("The new device may come in") : t("{who} is invited", { who: name })), closed || [h("p", null, t("Run this on the new device. It is shown only here and only once.")), h("code", null, command)],
      h("footer", null, closed ? null : h("button", { type: "button", class: "button strong", onclick: () => navigator.clipboard.writeText(command).then(() => set("copied")(true)) }, t(copied ? "Copied" : "Copy")), h("button", { type: "button", class: "button quiet-one", onclick: () => document.getElementById("invite").close() }, t("Finish"))))
    : h("form", { onsubmit: send }, h("h2", { id: "invite-title" }, t(self ? "Add a device" : "Invite somebody")),
      self ? null : line("Name", h("input", { type: "text", required: true, pattern: "[a-z][a-z0-9_\\-]*", maxlength: 64, autocomplete: "off", value: name, oninput: (event) => { draft.name = event.target.value; } }), "Small Latin letters and digits, as others will address them"),
      h("div", { class: "invite-choices" }, self ? null : [line("Zone", select("Zone", places, zone, set("zone"))), line("May do", select("May do", Object.fromEntries(RIGHTS.slice(1).map((one, i) => [one, { name: NAMES[i + 1], says: allows(i + 1) }])), right, set("right")))], line("The invitation holds for", select("The invitation holds for", { 1: "1 day", 2: "2 days", 7: "7 days" }, days, set("days")))),
      h("label", { class: "tick" }, h("input", { type: "checkbox", checked: confirm, onchange: (event) => set("confirm")(event.target.checked) }), h("span", null, t("The first device waits until you have compared six digits"))),
      closed, error ? h("p", { class: "error", role: "alert" }, error) : null, h("footer", null, h("button", { type: "submit", class: "button strong", disabled: busy || Boolean(closed), "aria-busy": String(busy) }, t(self ? "Add a device" : "Invite")), h("button", { type: "button", class: "button quiet-one", onclick: () => document.getElementById("invite").close() }, t("Cancel")))));
}
