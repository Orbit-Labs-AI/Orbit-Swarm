import { DEEDS, does } from "./deeds.js";
import { h } from "./dom.js";
import { mayStop, stopAll } from "./halts.js";
import { sign } from "./icons.js";
import { lack } from "./parts.js";
import { learn, t } from "./say.js";
import { present, state, use } from "./store.js";
import { ago, count, listing, span, when } from "./words.js";

learn({
  "Always on": "一直在线", Backup: "备份", "Disk space": "磁盘", "Public entrance": "公网入口", Version: "版本", "Regular work": "定期维护", Telemetry: "遥测", "{span}, {n} MB of memory": "{span}，服务占用 {n} MB 内存", "it answers slowly": "响应变慢", "read only until it is repaired": "修复前只读",
  "{when}, opened and read back": "{when}，已打开并读回", "{when}, not tried yet": "{when}，还没有试过恢复", "No backup yet": "还没有备份", "the last one is {span} old": "最近一次是 {span}前", encrypted: "已加密", "a second copy lies elsewhere": "另有一份在别处", "{n} kept": "保留 {n} 份",
  "The record takes {n}, {free} GB are free": "数据库 {n}，还剩 {free} GB", "full in {when} at this pace": "按现在的速度，{when} 会占满", "damaged: {what}": "已损坏：{what}", "Closed; only this machine can open the page": "没有开放，只有本机能打开网页", "tried from outside {when}": "{when}从外面试过", "it did not answer when tried from outside {when}": "{when}从外面试过，没有响应",
  "its certificate lasts {n} more days": "证书还有 {n} 天到期", "Overdue: {what}": "已逾期：{what}", "Everything done, next {when}": "全部完成，下一次 {when}", "Off. Nothing leaves this machine.": "已停用，任何数据都不会离开本机。", "Your system asks not to be tracked, so it stays off.": "系统设置了“请勿跟踪”，保持关闭。",
  "What would be sent": "开启后会发送什么", "What is sent": "发送什么", "What is sent next": "下一次发送的原文", "once a day, {size}": "每天一次，{size}", "Counts of use and kinds of faults, once a day. No text, title, name, path or key is in it, and every number is rounded to 1, 2, 4, 8 and so on. The exact words of each report stand here before it leaves.": "每天一次，只有用量计数和故障类别。不含正文、标题、名称、路径和密钥，数字只取 1、2、4、8 这样的整档。每次发送的原文都会先显示在这里。",
  "Numbers stand for steps such as 1, 2, 4 and 8: 16 means 16 to 31. No text, title, name, path or address is in it.": "数字只取 1、2、4、8 这样的整档，16 表示 16 到 31。没有正文、标题、名称、路径和地址。",
  "tidying the journal": "整理日志", "cleaning up": "清理", "the backup": "备份", "the check of the record": "数据库检查", "the nightly backup": "夜间备份", "the look at the memory": "内存检查", "the look at the entrance from outside": "公网入口检查",
});
learn({
  "Back up now": "现在备份", "Backing up": "正在备份", "The backup is done, and it was opened and read back": "备份完成，已打开并读回", "Close it": "关闭", Closing: "正在关闭", "The entrance is closed": "公网入口已关闭", "Everybody outside this machine loses the page at once: members, your phone and other machines.": "本机以外的人和设备会立即断开：成员、你的手机和其他机器。", "Close the public entrance?": "关闭公网入口？",
  "Switch on telemetry?": "开启遥测？", "Anonymous counts once a day": "每天发送一次匿名统计", "Anonymous counts once a day, the last {when}": "每天发送一次匿名统计，最近一次 {when}", "Anonymous counts once a day, the first not before {when}": "每天发送一次匿名统计，首次不早于 {when}",
  "SWARM_TELEMETRY=0 keeps it off on this server.": "这台服务器设置了 SWARM_TELEMETRY=0，保持关闭。", "The demo sends nothing.": "演示不发送任何数据。", "Nothing is sent from a test environment.": "测试环境不发送任何数据。", "A copy that you built yourself sends nothing.": "自行构建的版本不发送任何数据。", "The owner of the server decides for it; this device sends nothing.": "由服务器所有者决定，这台设备不发送任何数据。",
  "Telemetry receiver": "遥测接收", "Accepting anonymous daily counts": "正在接收每日匿名统计", "Fleet figures": "集群统计",
});
Object.assign(DEEDS, {
  "server.backup": { name: "Back up now", doing: "Backing up", done: "The backup is done, and it was opened and read back" },
  "public.off": { name: "Close it", doing: "Closing", done: "The entrance is closed", sure: "Everybody outside this machine loses the page at once: members, your phone and other machines." },
});
const WHAT = "Counts of use and kinds of faults, once a day. No text, title, name, path or key is in it, and every number is rounded to 1, 2, 4, 8 and so on. The exact words of each report stand here before it leaves.";
const by = (verb, more) => does(verb, {}, { word: true, quiet: true, ref: verb.split(".")[0], ...more });
const HOUR = 3_600_000, JOBS = { wal: "tidying the journal", clean: "cleaning up", backup: "the backup", check: "the check of the record", night: "the nightly backup", memory: "the look at the memory", "public-probe": "the look at the entrance from outside" };
const line = (key, mark, name, says, tone, act) => h("li", { key }, sign(mark), h("b", null, t(name)), h("span", { class: tone || "soft" }, says), act || null);

/** Why telemetry stays off where nobody has said no. */
const SILENT = { DO_NOT_TRACK: "Your system asks not to be tracked, so it stays off.", SWARM_TELEMETRY: "SWARM_TELEMETRY=0 keeps it off on this server.", demo: "The demo sends nothing.", ci: "Nothing is sent from a test environment.", selfbuilt: "A copy that you built yourself sends nothing.", member: "The owner of the server decides for it; this device sends nothing." };
/** Whether something is sent, since when or why not, and the switch, one press either way. */
function telemetry({ on, first, sent, doNotTrack, off = doNotTrack ? "DO_NOT_TRACK" : null }) {
  const last = sent?.[0]?.at, says = !on ? t(SILENT[off] ?? "Off. Nothing leaves this machine.") : last ? t("Anonymous counts once a day, the last {when}", { when: when(last, present()) }) : first > present() ? t("Anonymous counts once a day, the first not before {when}", { when: when(first, present()) }) : t("Anonymous counts once a day");
  return line("telemetry", on ? "passed" : "waiting", "Telemetry", says, "", on ? by("telemetry.off") : !Object.hasOwn(SILENT, off ?? "") && by("telemetry.on", { title: t("Switch on telemetry?"), follows: WHAT }));
}

function rows({ up, memory, loop, mode, version, backup, disk, database, public: open, housekeeping }, sends, kept) {
  const isSlow = loop?.lagP99Ms > 200, isRead = mode === "read" || database?.check !== "ok", old = backup?.ageHours > 30, address = open?.at?.replace(/^\w+:\/\//, "").replace(/\/.*$/, ""), late = housekeeping?.overdue ?? [], mb = (database?.mb ?? 0) + (database?.walMb ?? 0);
  return [
    line("up", isSlow || isRead ? "warn" : "passed", "Always on", listing([t("{span}, {n} MB of memory", { span: span(1000 * up), n: count(memory?.rss) }), isSlow && t("it answers slowly"), mode === "read" && t("read only until it is repaired")]), isSlow || isRead ? "warn" : "", mayStop() && h("button", { type: "button", class: "button quiet-one", onclick: stopAll }, t(DEEDS.halt.name))),
    line("backup", !backup?.lastAt || old ? "warn" : backup.tried ? "passed" : "waiting", "Backup", !backup?.lastAt ? t("No backup yet") : listing([t(backup.tried ? "{when}, opened and read back" : "{when}, not tried yet", { when: when(backup.lastAt, present()) }), old && t("the last one is {span} old", { span: span(HOUR * backup.ageHours) }), backup.encrypted && t("encrypted"), backup.second && t("a second copy lies elsewhere"), kept > 0 && t("{n} kept", { n: count(kept) })]), !backup?.lastAt || old ? "warn" : "", by("server.backup")),
    line("disk", database?.check && database.check !== "ok" ? "bad" : disk?.freeGb < 5 ? "warn" : "passed", "Disk space", database?.check && database.check !== "ok" ? t("damaged: {what}", { what: database.check }) : listing([t("The record takes {n}, {free} GB are free", { n: mb >= 1000 ? (mb / 1000).toFixed(1) + " GB" : count(mb) + " MB", free: count(disk?.freeGb) }), disk?.full && t("full in {when} at this pace", { when: disk.full })])),
    line("public", !address || open.seenAt == null ? "waiting" : open.ok ? "passed" : "warn", "Public entrance", !address ? t("Closed; only this machine can open the page") : listing([address, open.seenAt && t(open.ok ? "tried from outside {when}" : "it did not answer when tried from outside {when}", { when: ago(open.seenAt, present()) }), open.certDays != null && open.certDays < 21 && t("its certificate lasts {n} more days", { n: count(open.certDays) })]), address && !open.ok ? "warn" : "", address && by("public.off", { title: t("Close the public entrance?") })),
    late.length > 0 && line("late", "warn", "Regular work", t("Overdue: {what}", { what: listing(late.map((one) => t(JOBS[one.name ?? one] ?? one.name ?? one))) }), "warn"),
    line("version", "passed", "Version", version),
    telemetry(sends),
    state.collect && line("collect", "passed", "Telemetry receiver", t("Accepting anonymous daily counts"), "", h("a", { class: "button quiet-one", href: location.search + "#/stats?tab=fleet" }, t("Fleet figures"))),
  ];
}
const WIDE = 60;
/** JSON as one reads it: what fits stands on one line. */
export function laid(value, pad = "") {
  const flat = JSON.stringify(value, null, 1).replace(/\n\s*/g, " ");
  if (value === null || typeof value !== "object" || flat.length + pad.length <= WIDE) return flat;
  const deeper = pad + "  ", isList = Array.isArray(value), lines = [];
  for (const part of isList ? value.map((one) => laid(one, deeper)) : Object.entries(value).map(([key, one]) => JSON.stringify(key) + ": " + laid(one, deeper))) {
    const joined = lines.at(-1) + ", " + part;
    if (lines.length && !joined.includes("\n") && joined.length + deeper.length <= WIDE) lines[lines.length - 1] = joined; else lines.push(part);
  }
  return (isList ? "[" : "{") + "\n" + deeper + lines.join(",\n" + deeper) + "\n" + pad + (isList ? "]" : "}");
}
/** What one has to know to look after this machine, and word for word what telemetry sends. */
export function server() {
  const { data, ...wrong } = use("health", "health", {}, { every: 15_000 }), { data: sends = {} } = use("telemetry", "telemetry", {}, { every: 60_000 }), { data: backups } = use("backups", "backups", {}, { every: 60_000 });
  if (!data) return lack(wrong, "health");
  const { on, next, nextBytes } = sends, body = next && laid(typeof next === "string" ? JSON.parse(next) : next);
  return h("div", { class: "halves server", key: "server" }, h("ul", { class: "care" }, rows(data, sends, (backups?.rows ?? backups)?.length)),
    h("section", null, h("header", { class: "group" }, h("h2", null, t(body ? "What is sent next" : on ? "What is sent" : "What would be sent")), body && nextBytes ? h("span", { class: "soft" }, t("once a day, {size}", { size: (nextBytes / 1024).toFixed(1) + " KB" })) : null),
      body ? [h("pre", { class: "wrapped" }, h("code", null, body)), h("p", { class: "soft" }, t("Numbers stand for steps such as 1, 2, 4 and 8: 16 means 16 to 31. No text, title, name, path or address is in it."))]
        : h("p", { class: "soft" }, t(WHAT))));
}
