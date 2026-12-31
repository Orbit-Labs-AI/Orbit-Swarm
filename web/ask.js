/* What an agent wants to do when it asks for permission, and what it may do from then on without asking. The hub keeps both on the machine of the agent only; a notice carries no more than a digest. */
import { may } from "./act.js";
import { DEEDS, press } from "./deeds.js";
import { h } from "./dom.js";
import { zoneName } from "./parts.js";
import { learn, t } from "./say.js";
import { changed, forget, isUnder, use } from "./store.js";

learn({
  Where: "位置", "What happens": "影响", Scope: "生效范围",
  "Publishes this package publicly to the npm registry; others can see it and unpublishing is restricted.": "向公共 npm 仓库公开发布此包；发布后他人可见，撤回受限。",
  "Publishes this package to the npm registry.": "向 npm 仓库发布此包。",
  "Overwrites commits on the remote branch; earlier history there may be lost.": "强行覆盖远程分支上的提交，原有历史可能丢失。",
  "Pushes commits to the remote repository; others sharing that branch will see them.": "将提交推送到远程仓库，共用该分支的人会看到这些更改。",
  "Sends data or changes a remote service outside this machine.": "会访问或更改本机之外的远程服务。",
  "Deletes files on this machine directly, without moving them to the trash.": "会直接删除本机文件，不经过废纸篓。",
  "Changes a file on this machine.": "会修改本机上的文件。",
  "Runs on this machine in the directory shown above.": "仅在本机上述目录内执行。",
  "Runs on this machine.": "仅在本机执行。",
  "Allow for this session covers only this exact command in this session.": "“本次会话内允许”仅对当前会话里这条完全相同的命令生效。",
  "Allow for this session covers only this exact operation in this session.": "“本次会话内允许”仅对当前会话里这次完全相同的操作生效。",
  "Run {what}": "执行 {what}", "Run a long command that begins with “{what}”": "执行一条较长的命令，开头是“{what}”", "Use {tool}": "使用 {tool}", Tool: "工具", Settings: "设置", File: "文件", Content: "内容", "Old text": "原文", "New text": "新内容", Address: "地址", "In its own words": "它的说明", "May write below": "可写入的目录", empty: "空",
  "in this session": "本次会话内", "everybody in {zone}": "{zone}的所有会话", "Take it back": "收回", "Taking it back": "正在收回"
});
DEEDS["permit.drop"] = { sign: "withdraw", name: "Take it back", doing: "Taking it back" };

/** The fields of a tool in the words of the page. Any other keeps the name that its tool gives it. */
const FIELDS = { file_path: "File", path: "File", notebook_path: "File", content: "Content", old_string: "Old text", new_string: "New text", url: "Address", description: "In its own words", grantRoot: "May write below", options: "Settings" }, THINGS = ["file_path", "path", "notebook_path", "url"];
/** The fields with which a tool is called. A command line is a text and has none. */
function fieldsIn(detail) {
  if (!detail?.startsWith("{")) return null;
  try { return JSON.parse(detail); } catch { return null; }
}
const asLine = (words) => words.map((one) => (/\s/.test(one) ? JSON.stringify(one) : one)).join(" "), lastOf = (path) => path.split("/").at(-1);
/**
 * What an agent asks to do: in a TITLE, word for word in ROWS [name, value, isCode], and which CHOICES the hub takes for it. Every program asks in its own form: with a command in its parts or as one line,
 * with the fields of one of its tools, or in words alone.
 */
/** Plain consequence of what an agent wants to run, so a person approves outcomes rather than shell flags. */
function effectOf(line, dir, rest) {
  if (line) {
    const text = String(line);
    if (/\b(?:npm|pnpm|yarn)\s+publish\b/.test(text)) return t(/--access(?:=|\s+)public\b/.test(text) ? "Publishes this package publicly to the npm registry; others can see it and unpublishing is restricted." : "Publishes this package to the npm registry.");
    if (/\bgit\s+push\b/.test(text)) return t(/(?:^|\s)(?:-f|--force(?:-with-lease)?)\b/.test(text) ? "Overwrites commits on the remote branch; earlier history there may be lost." : "Pushes commits to the remote repository; others sharing that branch will see them.");
    if (/\b(?:gh\s+(?:pr|release|issue)|curl|wget|ssh|scp|rsync)\b/.test(text)) return t("Sends data or changes a remote service outside this machine.");
    if (/\brm\s+[^\n]*-[a-z]*[rf]/i.test(text)) return t("Deletes files on this machine directly, without moving them to the trash.");
    return t(dir ? "Runs on this machine in the directory shown above." : "Runs on this machine.");
  }
  if (typeof rest?.url === "string") return t("Sends data or changes a remote service outside this machine.");
  if (typeof (rest?.file_path ?? rest?.path ?? rest?.notebook_path) === "string") return t("Changes a file on this machine.");
  return undefined;
}

function described({ tool, detail, what = "", choices }) {
  const fields = fieldsIn(detail), said = /\s|\p{Script=Han}/u.test(what) ? what : undefined; // a single word is only the name of the tool again, but a Chinese sentence has no spaces
  const { tool: _, executable, argv = [], shell, command, workspace, cwd, options, ...rest } = fields ?? {}, isParts = typeof executable === "string", line = isParts ? asLine([executable, ...argv]) : fields ? command : detail, brief = String((isParts ? asLine([lastOf(executable), ...argv]) : line) ?? "").replace(/\s+/g, " ");
  const more = Object.entries({ ...rest, ...(Object.keys(options ?? {}).length > 0 && { options }) }).map(([name, value]) => [FIELDS[name] ?? name, value === "" ? t("empty") : typeof value === "string" ? value : JSON.stringify(value), value !== ""]), thing = THINGS.map((name) => rest[name]).find((one) => typeof one === "string");
  const dir = workspace ?? cwd, isBare = !line && !more.length && !said, effect = !isBare ? effectOf(line, dir, rest) : undefined;
  const scope = choices?.includes("session") ? t(line ? "Allow for this session covers only this exact command in this session." : "Allow for this session covers only this exact operation in this session.") : undefined;
  return {
    title: brief ? (brief.length > 72 ? t("Run a long command that begins with “{what}”", { what: brief.slice(0, 48).replace(/\s\S*$/, "").replace(/[\s&|;]+$/, "") }) : t("Run {what}", { what: brief })) : thing ? tool + " " + lastOf(thing) : said ?? t("Use {tool}", { tool }), brief, choices,
    rows: [line ? ["Command", String(line), true] : ["Tool", tool], ["Where", dir], effect ? ["What happens", effect] : [], scope ? ["Scope", scope] : [], ...more, brief || thing ? ["In its own words", said] : []], isBare
  };
}

/** What the agent of the notice N asks for: undefined until it is known, null when this machine doesn't have it. */
export function askOf(n) {
  const isOver = ["settled", "gone"].includes(n.state), { data, asking } = use(isOver ? "all asks" : "asks", "asks", { all: isOver || undefined }, { every: 5000, since: n.at }), row = data?.find((one) => one.session === n.data.agent && one.id === n.data.ask);
  return row ? described(row) : data && !asking ? null : undefined;
}

/** What the session S does without asking, because somebody allowed it for good, each with the way back. */
export function allowedFor(s) {
  const rows = may("permit.drop", s.zone) && !s.ended ? (use("permits", "permits", {}, { every: 10_000 }).data ?? []).filter((one) => (one.session ? one.session === s.name : isUnder(s.zone, one.zone))) : [];
  return rows.map(({ id, tool, pattern, session, zone }) => {
    const { brief, rows: words } = described({ tool, detail: pattern }), goBack = () => void press("permit.drop", { id }, { ref: "permit/" + id, name: brief, zone }).then(() => { forget("permits"); changed(); });
    return h("li", { key: id }, h("code", { tip: words.slice(0, 2).map(([, value]) => value).filter(Boolean).join(", ") }, brief), h("small", null, session ? t("in this session") : t("everybody in {zone}", { zone: zoneName(zone) })), h("button", { type: "button", class: "word", onclick: goBack }, t("Take it back")));
  });
}
