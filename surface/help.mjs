import { canPreview } from "../core/table.mjs";
import { common } from "../core/usage.mjs";
import { ZH_RIGHT, zhOption, zhSay } from "./zh.mjs";

const spelling = name => name.replaceAll(".", " ");
const known = table => table.functions.filter(fn => !fn.quiet);
const display = fn => ["swarm", spelling(fn.name), fn.usage].filter(Boolean).join(" ");
const offered = fn => canPreview(fn) && !fn.offline;
const flags = usage => [...usage.matchAll(/(?:^|\s)--([a-z][\w-]*)/g)].map(m => m[1]);

function summary(functions) {
  const single = new Set(), groups = new Map();
  for (const { name } of functions) {
    const [first, ...rest] = name.split(".");
    if (!rest.length) { single.add(first); continue; }
    if (!groups.has(first)) groups.set(first, new Set());
    groups.get(first).add(rest.join(" "));
  }
  const lines = [...groups.keys()].sort().map(k => k.padEnd(10) + " " + [...groups.get(k)].sort().join(" "));
  const bare = [...single].filter(name => !groups.has(name));
  if (bare.length) lines.unshift(bare.sort().join(" "));
  const text = lines.join("\n");
  return text.length < 1950 ? text : lines.map(line => line.replace(/ +/g, " ")).join("\n");
}

function options(fn, shared = true) {
  const declared = fn.args?.filter(a => a.option).map(a => a.name) ?? [];
  const commonOptions = flags(common).filter(key => {
    if (key === "dry") return offered(fn);
    if (!shared) return false;
    if (key === "as") return fn.kind === "read" && !fn.offline;
    if (key === "once") return !fn.secret && (!fn.offline || fn.name === "batch");
    return true;
  });
  return [...new Set([...flags(fn.usage ?? ""), ...declared, ...commonOptions])];
}

/** The installed reference starts with the same generated overview, before the first command. */
export function overview(reference) {
  const first = reference.split("\n## ", 1)[0];
  const at = first.indexOf("    swarm COMMAND ");
  if (at < 0) throw Error("The installed command reference is incomplete.");
  return first.slice(at).replace(/^    /gm, "").trimEnd();
}

export function help(table, words = [], { names = false, shared = true, lang = "en" } = {}) {
  const zh = lang === "zh";
  const functions = known(table), name = words.join(".");
  const group = functions.filter(f => !name || f.name === name || f.name.startsWith(name + "."));
  if (names) return group.flatMap(fn => (fn.aka ?? []).map(other => spelling(other) + "  " + spelling(fn.name))).sort().join("\n");
  if (!name) {
    const interactive = functions.some(f => f.name === "enter")
      ? (zh ? "\n\n交互进入  claude codex pi  （查看帮助：swarm help codex）" : "\n\ninteractive  claude codex pi  (swarm help codex)")
      : "";
    return (zh ? "swarm 命令 [--json]\n\n" : "swarm COMMAND [--json]\n\n") + summary(functions) + interactive +
      (zh ? "\n\n查看分组：swarm help 分组名   查看命令：swarm help 命令名   查看指南：swarm guide" : "\n\nswarm help GROUP   swarm help COMMAND   swarm guide");
  }
  const fn = group.find(f => f.name === name) ?? functions.find(f => f.aka?.includes(name));
  if (!fn) {
    if (!group.length) {
      const say = zh ? `没有命令 ${spelling(name)}；请运行 swarm help 查看帮助` : "No command " + spelling(name) + "; try swarm help";
      throw Object.assign(Error(say), { error: "unknown", say });
    }
    const sayOf = f => zh ? zhSay(f) : f.say;
    const lines = group.map(f => display(f) + "\n    " + sayOf(f)).join("\n");
    if (lines.length < 1800) return lines;
    const short = group.map(f => spelling(f.name) + "  " + sayOf(f)).join("\n");
    return short.length < 1800 ? short : summary(group) + "\n\nswarm help " + spelling(name) + (zh ? " 命令名" : " COMMAND");
  }
  const lines = [display(fn), zh ? zhSay(fn) : fn.say, zh ? "权限：" + (ZH_RIGHT[fn.right] ?? fn.right) : "Right: " + fn.right];
  if (fn.final) lines.push(zh ? "需要本人确认。" : "Requires personal confirmation.");
  for (const arg of fn.args ?? []) if (!arg.option && fn.about?.[arg.name])
    lines.push("  " + arg.name + "  " + (zh ? zhOption(fn, arg.name, fn.about[arg.name]) : fn.about[arg.name]));
  for (const [propName, shape] of Object.entries(fn.schema?.properties ?? {}))
    if (shape.examples?.length) lines.push("  " + propName + ": " + shape.examples.join(", "));
  for (const key of options(fn, shared)) {
    const raw = fn.about?.[key] ?? table.words?.[key];
    const description = zh ? zhOption(fn, key, raw) : raw;
    lines.push("  --" + key + (description ? "  " + description : ""));
  }
  if (fn.eg?.length) lines.push("", ...fn.eg);
  if (fn.skill && !fn.eg?.some(e => e.includes("swarm guide " + fn.skill))) lines.push((zh ? "指南：" : "") + "swarm guide " + fn.skill);
  if (group.length > 1) lines.push("", summary(group.filter(f => f !== fn)));
  return lines.join("\n");
}

export function complete(table, words) {
  const prefix = words.at(-1) ?? "", before = words.slice(0, -1), functions = known(table);
  const choose = candidates => [...new Set(candidates.filter(word =>
    /^[a-zA-Z0-9@_./:-]+$/.test(word) && word.startsWith(prefix)))].sort();
  const matches = functions.map(f => f.name.split(".")).filter(parts => before.every((word, i) => parts[i] === word));
  const names = matches.map(parts => parts[before.length]).filter(Boolean);
  const fn = functions.filter(f => f.name.split(".").every((word, i) => before[i] === word))
    .sort((a, b) => b.name.length - a.name.length)[0];
  if (!fn) return choose(names);
  const previous = before.at(-1);
  if (previous?.startsWith("--")) {
    const key = previous.slice(2);
    const kind = fn.args?.find(a => a.name === key)?.kind;
    const values = fn.schema?.properties?.[key]?.enum ?? (/^\(.*\)$/.test(kind) ? kind.slice(1, -1).split(",") : []);
    if (values.length) return choose(values);
  }
  if (before.includes("--")) return [];
  const position = before.length - fn.name.split(".").length;
  const arg = fn.args?.filter(a => !a.option)[position];
  const raw = arg && fn.schema?.properties?.[arg.name]?.examples;
  const values = [];
  if (raw?.length) {
    const bareCounts = new Map();
    for (const v of raw) {
      values.push(v);
      const i = v.indexOf(":");
      if (i > 0) {
        const bare = v.slice(i + 1);
        bareCounts.set(bare, (bareCounts.get(bare) ?? 0) + 1);
      }
    }
    for (const [bare, n] of bareCounts) if (n === 1 && !raw.includes(bare)) values.push(bare);
  }
  return choose([...names, ...values, ...options(fn).map(k => "--" + k)]);
}

const scripts = {
  bash: [
    "# Source this file from ~/.bashrc",
    "_swarm() {",
    "  local word; COMPREPLY=()",
    '  while IFS= read -r word; do COMPREPLY+=("$word"); done < <(swarm --complete "${COMP_WORDS[@]:1:COMP_CWORD}")',
    "}", "complete -F _swarm swarm"
  ],
  zsh: [
    "# Source this file from ~/.zshrc",
    "_swarm() {",
    "  local -a items",
    '  items=("${(@f)$(swarm --complete "${words[@]:1:$((CURRENT-1))}")}")',
    "  compadd -- \"${items[@]}\"",
    "}", "compdef _swarm swarm"
  ],
  fish: [
    "# Save as ~/.config/fish/completions/swarm.fish",
    "function __swarm", "  set -l words (commandline -opc)",
    '  swarm --complete $words[2..-1] (commandline -ct | string collect --allow-empty)',
    "end", "complete -c swarm -f -a '(__swarm)'"
  ]
};

export function completion(shell) {
  if (!Object.hasOwn(scripts, shell)) throw Error("Choose bash, zsh or fish");
  return scripts[shell].join("\n");
}
