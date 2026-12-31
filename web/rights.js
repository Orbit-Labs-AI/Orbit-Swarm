import { learn, t } from "./say.js";

learn({
  "sees nothing": "看不到", sees: "查看", "speaks up": "发言", works: "工作", leads: "主持", manages: "管理",
  "read its tasks, messages and files": "读任务、消息和资料", "write messages there and propose files": "在其中发消息、提出资料", "take tasks, change files and run checks": "接任务、改资料、运行检查", "assign and pause work and accept results": "分派和暂停工作、验收结果", "manage members, rights and isolation": "管理成员、权限和隔离",
  "Doesn't know that it exists.": "不知道它存在。", "Can {what}.": "能{what}。", "Can also {what}.": "还能{what}。", "{who} can then {what}.": "{who}可以{what}。"
});
/** The rights one after the other, each holding those before it; what each is called, and what it adds. */
export const RIGHTS = ["none", "see", "say", "work", "lead", "admin"];
export const NAMES = ["sees nothing", "sees", "speaks up", "works", "leads", "manages"];
export const ADDS = [, "read its tasks, messages and files", "write messages there and propose files", "take tasks, change files and run checks", "assign and pause work and accept results", "manage members, rights and isolation"];
export const allows = (level) => (level ? t(level > 1 ? "Can also {what}." : "Can {what}.", { what: t(ADDS[level]) }) : t("Doesn't know that it exists."));
const above = (id, zone) => zone?.parent ?? (id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : undefined);

/**
 * What GRANTS [{zone, right}] allow in the zone ID, as the hub reckons it: the highest right that was given for it or for a zone above it, up to and with the nearest isolated one; "*" counts
 * wherever nothing is isolated. The answer is {level, from, isEverywhere}: FROM is what comes from above, and nothing given for the zone itself can be less; what holds everywhere comes from no zone.
 */
export function rightIn(id, grants, zoneAt) {
  const given = new Map(grants.map(({ zone, right }) => [zone, RIGHTS.indexOf(right)])), own = given.get(id) ?? 0;
  let from = 0, at = id, isClosed = Boolean(zoneAt(id)?.isolated);
  while (!isClosed && (at = above(at, zoneAt(at)))) { from = Math.max(from, given.get(at) ?? 0); isClosed = Boolean(zoneAt(at)?.isolated); }
  const everywhere = !isClosed && id !== "*" ? given.get("*") ?? 0 : 0;
  return { level: Math.max(own, from, everywhere), from: Math.max(from, everywhere), isEverywhere: everywhere >= Math.max(own, from) };
}

/** What follows when RIGHT is given for the zone ID in place of what was given for it: the level there before and after, and which other ZONES change along with it. */
export function change(id, right, grants, zones, zoneAt) {
  const then = [...grants.filter((one) => one.zone !== id), ...(right === "none" ? [] : [{ zone: id, right }])], level = (at, all) => rightIn(at, all, zoneAt).level;
  return { was: level(id, grants), will: level(id, then), along: zones.filter((at) => at !== id && level(at, grants) !== level(at, then)) };
}
