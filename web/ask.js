/* What an agent wants to do when it asks for permission, and what it may do from then on without asking. The hub keeps both on the machine of the agent only; a notice carries no more than a digest. */
import { may } from "./act.js";
import { DEEDS, press } from "./deeds.js";
import { h } from "./dom.js";
import { zoneName } from "./parts.js";
import { learn, t } from "./say.js";
import { changed, forget, isUnder, use } from "./store.js";

learn({
  Where: "位置", "Run {what}": "执行 {what}", "Run a long command that begins with “{what}”": "执行一条较长的命令，开头是“{what}”", "Use {tool}": "使用 {tool}", Tool: "工具", Settings: "设置", File: "文件", Content: "内容", "Old text": "原文", "New text": "新内容", Address: "地址", "In its own words": "它的说明", "May write below": "可写入的目录", empty: "空",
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
function described({ tool, detail, what = "", choices }) {
  const fields = fieldsIn(detail), said = /\s|\p{Script=Han}/u.test(what) ? what : undefined; // a single word is only the name of the tool again, but a Chinese sentence has no spaces
  const { tool: _, executable, argv = [], shell, command, workspace, cwd, options, ...rest } = fields ?? {}, isParts = typeof executable === "string", line = isParts ? asLine([executable, ...argv]) : fields ? command : detail, brief = String((isParts ? asLine([lastOf(executable), ...argv]) : line) ?? "").replace(/\s+/g, " ");
  const more = Object.entries({ ...rest, ...(Object.keys(options ?? {}).length > 0 && { options }) }).map(([name, value]) => [FIELDS[name] ?? name, value === "" ? t("empty") : typeof value === "string" ? value : JSON.stringify(value), value !== ""]), thing = THINGS.map((name) => rest[name]).find((one) => typeof one === "string");
  return {
    title: brief ? (brief.length > 72 ? t("Run a long command that begins with “{what}”", { what: brief.slice(0, 48).replace(/\s\S*$/, "").replace(/[\s&|;]+$/, "") }) : t("Run {what}", { what: brief })) : thing ? tool + " " + lastOf(thing) : said ?? t("Use {tool}", { tool }), brief, choices,
    rows: [line ? ["Command", String(line), true] : ["Tool", tool], ["Where", workspace ?? cwd], ...more, brief || thing ? ["In its own words", said] : []], isBare: !line && !more.length && !said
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
